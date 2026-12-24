#!/usr/bin/env node
// @ts-check
/**
 * Phase 0.5 Spike Go/No-Go Empirical Gate (`#226`):
 * Verifies Blender 5.3.0 re-exported `.glb` files (`arwing_mk4.glb`, `radar_bastion.glb`) against:
 *  1. Lazy `GLTFLoader` parse + in-place shader/attribute preservation (`aPartId`, `aAoOcc`, `aAoUv`).
 *  2. Multi-OBB hitbox fitting (`computeArwingHitboxParts` / `fitMultiObbFromTriangles`).
 *  3. Real Rust BVH AO baker (`tools/target/release/ib-ao-baker`) via `ao_ibao_encoder.mjs`.
 *  4. Exact raw & Brotli-11 wire budgets (`GLTFLoader` + `.glb` assets).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { GLTFLoader } from '../vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { fitMultiObbFromTriangles } from '../src/core/obbFitter.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { computeArwingHitboxParts } from '../src/entities/arwingHitboxes.js';
import { applyEntityGlbOverride, collectEntityMeshTargets } from '../src/entities/meshOverrideLoader.js';
import { createRadarBastion } from '../src/entities/scenery.js';
import { unwrapAoAtlasGeometries } from '../src/graphics/aoAtlasUnwrapper.js';
import { BAKED_AO_MODEL_PARAMS } from '../src/graphics/aoBaker.js';
import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';
import { encodeIbaoBatch } from './lib/ao_ibao_encoder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const LIVE_DIR = path.join(REPO_ROOT, '.cache/studio/live');
const RUST_BAKER_BIN = path.join(REPO_ROOT, 'tools/target/release/ib-ao-baker');

function brotliKB(buf) {
  const br = zlib.brotliCompressSync(buf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  });
  return +(br.length / 1024).toFixed(2);
}

async function parseGlbFile(filePath) {
  const buf = fs.readFileSync(filePath);
  const loader = new GLTFLoader();
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const gltf = await new Promise((resolve, reject) => loader.parse(ab, '', resolve, reject));
  return { gltf, rawBytes: buf.length, rawKB: +(buf.length / 1024).toFixed(2), brKB: brotliKB(buf) };
}

function runRustAoBakeProbe(entityId, geos, size = 128, nRays = 32) {
  if (!fs.existsSync(RUST_BAKER_BIN)) {
    return { ok: false, error: 'ib-ao-baker binary missing (build via `task ao:bake`)' };
  }
  const cloned = geos.map((g) => g.clone());
  const unwrapped = unwrapAoAtlasGeometries(cloned, { size, gutterPx: 2 });
  const defaults = { ...BAKED_AO_MODEL_PARAMS, dilatePasses: 2 };
  const geoToBvh = new Uint32Array(cloned.length);
  const reqBuf = encodeIbaoBatch(
    [
      {
        id: entityId,
        size,
        members: [
          {
            entityId,
            packSize: size,
            dstX0: 0,
            dstY0: 0,
            nRays,
            maxDist: 4.5,
            groundPlane: null,
            bvhCount: 1,
            geoToBvh,
            tris: unwrapped.tris,
            extraTris: [],
            charts: unwrapped.charts,
            placed: unwrapped.placed,
            ppm: unwrapped.ppm,
          },
        ],
      },
    ],
    defaults,
    { rawOnly: true }
  );
  const probeOut = path.join(REPO_ROOT, '.cache/studio/ao_probe');
  fs.mkdirSync(probeOut, { recursive: true });
  const outWebp = path.join(probeOut, `${entityId}_ao.webp`);
  if (fs.existsSync(outWebp)) fs.unlinkSync(outWebp);
  const t0 = performance.now();
  execFileSync(RUST_BAKER_BIN, ['--in', '-', '--out-dir', probeOut, '--webp'], {
    input: reqBuf,
    maxBuffer: 64 * 1024 * 1024,
  });
  const elapsedMs = +(performance.now() - t0).toFixed(1);
  const outBuf = fs.existsSync(outWebp) ? fs.readFileSync(outWebp) : Buffer.alloc(0);
  const webpMagicOk =
    outBuf.length > 100 &&
    outBuf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    outBuf.subarray(8, 12).toString('ascii') === 'WEBP';
  for (const g of cloned) g.dispose();
  return {
    ok: webpMagicOk,
    triCount: unwrapped.tris.length,
    chartCount: unwrapped.charts.length,
    webpBytes: outBuf.length,
    webpMagicOk,
    elapsedMs,
  };
}

function collectGeoTriangles(geos) {
  const tris = [];
  for (const g of geos) {
    const pos = g.attributes.position;
    if (!pos) continue;
    for (let i = 0; i + 2 < pos.count; i += 3) {
      tris.push([
        [pos.getX(i), pos.getY(i), pos.getZ(i)],
        [pos.getX(i + 1), pos.getY(i + 1), pos.getZ(i + 1)],
        [pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2)],
      ]);
    }
  }
  return tris;
}

function measureMaxHitboxDelta(baseHitboxes, glbHitboxes) {
  let maxDelta = 0;
  for (let i = 0; i < Math.min(baseHitboxes.length, glbHitboxes.length); i++) {
    for (const k of ['cx', 'cy', 'cz', 'hx', 'hy', 'hz']) {
      maxDelta = Math.max(maxDelta, Math.abs(baseHitboxes[i][k] - glbHitboxes[i][k]));
    }
  }
  return maxDelta;
}

async function verifyArwingSpike(arwingGlbPath) {
  const arwingBase = createArwingRig({}, { preset: 'HIGH' });
  const baseHitboxes = computeArwingHitboxParts(arwingBase);
  const parsed = await parseGlbFile(arwingGlbPath);
  const targets = collectEntityMeshTargets({ arwing: arwingBase }, 'arwing_mk4');
  const swap = applyEntityGlbOverride(targets, parsed.gltf.scene);
  const glbHitboxes = computeArwingHitboxParts(arwingBase);
  const maxHitboxDelta = measureMaxHitboxDelta(baseHitboxes, glbHitboxes);
  const aoMeshes = [...targets.entries()]
    .filter(([k, list]) => k !== 'arwing_hdrCyanMat' && list[0]?.geometry)
    .map(([, list]) => list[0].geometry);
  const attrsPreserved = aoMeshes.every((g) =>
    Boolean(
      g.attributes.position && g.attributes.normal && g.attributes.uv && g.attributes.aAoUv && g.attributes.aPartId
    )
  );
  const singleGroupInvariant = aoMeshes.every((g) => (g.groups?.length || 0) === 0);
  const rustAoBake = runRustAoBakeProbe('spike_arwing_mk4', aoMeshes, 128, 32);
  return {
    ok:
      swap.swapped >= 6 &&
      attrsPreserved &&
      singleGroupInvariant &&
      baseHitboxes.length === glbHitboxes.length &&
      maxHitboxDelta < 0.05 &&
      rustAoBake.ok === true,
    glbRawKB: parsed.rawKB,
    glbBrKB: parsed.brKB,
    swappedMeshes: swap.swapped,
    totalTris: swap.totalTriangles,
    attrsPreserved,
    singleGroupInvariant,
    hitboxCountBase: baseHitboxes.length,
    hitboxCountGlb: glbHitboxes.length,
    maxHitboxDeltaM: +maxHitboxDelta.toFixed(5),
    rustAoBake,
  };
}

async function verifyBastionSpike(bastionGlbPath) {
  const mats = createMaterialLibrary(createNullTextures());
  const bastion = createRadarBastion(mats);
  const parsed = await parseGlbFile(bastionGlbPath);
  const targets = collectEntityMeshTargets({ sceneryList: [{ kind: 'bastion', mesh: bastion }] }, 'radar_bastion');
  const countMeshes = () =>
    bastion.children[0]?.children?.filter((c) => /** @type {any} */ (c).isMesh).length || 0;
  const before = countMeshes();
  const swap = applyEntityGlbOverride(targets, parsed.gltf.scene);
  const after = countMeshes();
  const allGeos = [...targets.values()].map((l) => l[0]?.geometry).filter(Boolean);
  const aoGeos = [...targets.entries()]
    .filter(([k, l]) => k !== 'bastion_dish' && l[0]?.geometry)
    .map(([, l]) => l[0].geometry);
  const uv2Preserved = aoGeos.every((g) =>
    Boolean(g.attributes.position && g.attributes.uv && g.attributes.aAoUv)
  );
  const singleGroupInvariant = allGeos.every((g) => (g.groups?.length || 0) === 0);
  const obbs = fitMultiObbFromTriangles(collectGeoTriangles(allGeos), { maxBoxes: 3 });
  const rustAoBake = runRustAoBakeProbe('spike_radar_bastion', aoGeos, 128, 32);
  return {
    ok:
      swap.swapped === 3 &&
      uv2Preserved &&
      before === after &&
      singleGroupInvariant &&
      obbs.length > 0 &&
      rustAoBake.ok === true,
    glbRawKB: parsed.rawKB,
    glbBrKB: parsed.brKB,
    swappedMeshes: swap.swapped,
    totalTris: swap.totalTriangles,
    uv2Preserved,
    meshObjectDelta: after - before,
    singleGroupInvariant,
    obbCount: obbs.length,
    rustAoBake,
  };
}

async function main() {
  const arwingGlbPath = path.join(LIVE_DIR, 'arwing_mk4.glb');
  const bastionGlbPath = path.join(LIVE_DIR, 'radar_bastion.glb');
  for (const p of [arwingGlbPath, bastionGlbPath]) {
    if (!fs.existsSync(p)) throw new Error(`Missing exported GLB: ${p} — run \`task blender:export:spike\``);
  }
  const loaderBuf = fs.readFileSync(path.join(REPO_ROOT, 'vendor/three/examples/jsm/loaders/GLTFLoader.js'));
  const gltfLoader = { rawKB: +(loaderBuf.length / 1024).toFixed(2), brKB: brotliKB(loaderBuf) };
  const arwing = await verifyArwingSpike(arwingGlbPath);
  const bastion = await verifyBastionSpike(bastionGlbPath);
  const report = { ok: arwing.ok && bastion.ok, gltfLoader, arwing_mk4: arwing, radar_bastion: bastion };
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}

main().catch((err) => {
  console.error('[verify_phase05_spike] FAIL:', err);
  process.exit(1);
});
