#!/usr/bin/env node
// @ts-check
/**
 * Phase 1 Offline Studio Mesh Compiler (`#227`):
 * Batch-validates Blender-exported `.glb` assets across all 31 registered entities against:
 *  1. Real `GLTFLoader` parse + in-place `collectEntityMeshTargets` / `applyEntityGlbOverride` / `restoreProceduralEntity` parity.
 *  2. Multi-OBB hitbox fitting (`obbFitter.js` + `computeArwingHitboxParts`).
 *  3. Strict Rust BVH AO baker (`tools/target/release/ib-ao-baker`, `RIFF....WEBP` magic required, zero silent skip).
 *  4. Mesh topology ratchet (`src/core/meshTopology.js`: zero regression vs procedural geometry).
 *  5. Raw / Brotli-11 wire sizes, GPU vertex buffer VRAM audit, and `.blend` Git weight ceiling (`<= 8.0 MB`).
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import * as THREE from 'three';
import { analyzeMeshTopology } from '../src/core/meshTopology.js';
import { fitMultiObbFromTriangles } from '../src/core/obbFitter.js';
import { STUDIO_ENTITY_SPECS } from '../src/core/studioContracts.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { computeArwingHitboxParts } from '../src/entities/arwingHitboxes.js';
import {
  createCanyonBridge,
  createCanyonCliff,
  createDesertButte,
  createRiverBoulder,
} from '../src/entities/canyonScenery.js';
import {
  createCaymanMesh,
  createCrawlerMesh,
  createFrigateMesh,
  createGunshipMesh,
  createHydroSkimmerMesh,
  createInterceptorMesh,
  createPiranhaMesh,
  createWaspMesh,
  createXFoilMesh,
} from '../src/entities/enemies.js';
import {
  createBossWaterfallBackdrop,
  createFloatingLilyPatch,
  createFloodedSnags,
  createJungleArch,
  createJungleBank,
  createJungleIslet,
  createJungleTreehouse,
  createRiverRaft,
  createRiversideCarbet,
  createWaterfallPlateau,
} from '../src/entities/jungleScenery.js';
import {
  applyEntityGlbOverride,
  collectEntityMeshTargets,
  restoreProceduralEntity,
} from '../src/entities/meshOverrideLoader.js';
import { createGRing, createOffshoreOilRig, createRadarBastion, createSeaStack } from '../src/entities/scenery.js';
import { unwrapAoAtlasGeometries } from '../src/graphics/aoAtlasUnwrapper.js';
import { BAKED_AO_MODEL_PARAMS } from '../src/graphics/aoBaker.js';
import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';
import { GLTFLoader } from '../vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { encodeIbaoBatch } from './lib/ao_ibao_encoder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_LIVE_DIR = path.join(REPO_ROOT, '.cache/studio/live');
const DEFAULT_BLEND_DIR = path.join(REPO_ROOT, 'assets-src/blender');
const DEFAULT_AO_OUT = path.join(REPO_ROOT, '.cache/studio/ao_compile');
const DEFAULT_REPORT = path.join(REPO_ROOT, '.cache/studio/compile_report.json');
const DEFAULT_PROD_MESH_DIR = path.join(REPO_ROOT, 'assets/studio/meshes');
const RUST_BAKER_BIN = path.join(REPO_ROOT, 'tools/target/release/ib-ao-baker');

export const STUDIO_COMPILE_BUDGETS = Object.freeze({
  entityGlbBrotliMaxKB: 450,
  blendTotalMaxMB: 8.0,
});

function ensureHeadlessDom() {
  if (typeof globalThis.document !== 'undefined') return;
  const noop = () => {};
  const ctx = new Proxy(
    {
      canvas: { width: 64, height: 64 },
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      measureText: () => ({ width: 8 }),
    },
    { get: (t, k) => (k in t ? t[k] : noop) }
  );
  /** @type {any} */ (globalThis).document = {
    createElement: () => ({ width: 64, height: 64, getContext: () => ctx }),
  };
}

function brotliKB(buf) {
  const br = zlib.brotliCompressSync(buf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  });
  return +(br.length / 1024).toFixed(2);
}

function estimateGeoVramBytes(geos) {
  let bytes = 0;
  for (const g of geos) {
    for (const attr of Object.values(g.attributes || {})) {
      bytes += attr?.array?.byteLength || 0;
    }
    if (g.index?.array) bytes += g.index.array.byteLength;
  }
  return bytes;
}

function collectGeoTriangles(geos) {
  const tris = [];
  for (const g of geos) {
    const pos = g.attributes?.position;
    if (!pos) continue;
    const idx = g.index;
    if (idx) {
      for (let i = 0; i + 2 < idx.count; i += 3) {
        const [a, b, c] = [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)];
        tris.push([
          [pos.getX(a), pos.getY(a), pos.getZ(a)],
          [pos.getX(b), pos.getY(b), pos.getZ(b)],
          [pos.getX(c), pos.getY(c), pos.getZ(c)],
        ]);
      }
    } else {
      for (let i = 0; i + 2 < pos.count; i += 3) {
        tris.push([
          [pos.getX(i), pos.getY(i), pos.getZ(i)],
          [pos.getX(i + 1), pos.getY(i + 1), pos.getZ(i + 1)],
          [pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2)],
        ]);
      }
    }
  }
  return tris;
}

async function parseGlbFile(filePath) {
  const buf = fs.readFileSync(filePath);
  const loader = new GLTFLoader();
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const gltf = await new Promise((resolve, reject) => loader.parse(ab, '', resolve, reject));
  return { gltf, rawKB: +(buf.length / 1024).toFixed(2), brKB: brotliKB(buf) };
}

function buildMockApiForEntity(entityId, tex, mats) {
  const spec = /** @type {any} */ (STUDIO_ENTITY_SPECS[entityId]);
  if (entityId === 'arwing_mk4') {
    const arwing = createArwingRig({}, { preset: 'HIGH' });
    return { api: { arwing }, arwing };
  }
  const enemyFactories = {
    xfoil: () => createXFoilMesh(tex),
    frigate: () => createFrigateMesh(tex),
    skimmer: () => createHydroSkimmerMesh(tex),
    crawler: () => createCrawlerMesh(tex),
    interceptor: () => createInterceptorMesh(tex),
    gunship: () => createGunshipMesh(tex),
    wasp: () => createWaspMesh(tex, 0),
    piranha: () => createPiranhaMesh(tex),
    cayman: () => createCaymanMesh(tex),
  };
  if (spec.category === 'enemies') {
    const mesh = enemyFactories[spec.enemyKind]();
    return {
      api: { arenas: { enemyPools: { [spec.enemyKind]: { slots: [{ kind: spec.enemyKind, mesh }] } } } },
    };
  }
  if (spec.category === 'bosses') {
    const boss =
      entityId === 'iron_bastion'
        ? createIronBastionBoss(mats)
        : entityId === 'canyon_goliath'
          ? createCanyonGoliathBoss(mats)
          : createAmazonBoaBoss(mats);
    return { api: { [spec.bossKey]: boss } };
  }
  if (spec.ringPool) {
    return {
      api: {
        arenas: { ringPools: { standard: { slots: [{ mesh: createGRing(false) }] }, upgrade: { slots: [] } } },
      },
    };
  }
  if (spec.sceneryProp === 'bossBackdrop') {
    /** @type {any} */
    const list = [];
    list.bossBackdrop = createBossWaterfallBackdrop(mats);
    return { api: { [spec.sceneryListKey]: list } };
  }
  if (entityId === 'oilrig') {
    const rig = createOffshoreOilRig(mats, 0);
    const { lod0Root, flareFlame, strobe, puffs } = rig.userData;
    lod0Root.remove(flareFlame, strobe, puffs[0].parent);
    const parts = [];
    rig.traverse((o) => {
      const m = /** @type {any} */ (o);
      if (m.isMesh) parts.push({ inst: new THREE.InstancedMesh(m.geometry, m.material, 2) });
    });
    /** @type {any} */
    const list = [{ kind: 'oilrig', mesh: rig }];
    list.lodSys = { batches: [{ mode: 'instanced', slots: list, parts }] };
    return { api: { sceneryList: list } };
  }
  const sceneryFactories = {
    radar_bastion: () => createRadarBastion(mats),
    sea_stack: () => createSeaStack(mats, true, 0),
    canyon_cliff: () => createCanyonCliff(mats, 0),
    canyon_butte: () => createDesertButte(mats, true),
    canyon_bridge: () => createCanyonBridge(mats),
    canyon_boulder: () => createRiverBoulder(mats),
    jungle_bank: () => createJungleBank(mats, 0, false),
    jungle_islet: () => createJungleIslet(mats, 0),
    jungle_carbet: () => createRiversideCarbet(mats, 0),
    jungle_raft: () => createRiverRaft(mats, 0),
    jungle_snags: () => createFloodedSnags(mats, 0),
    jungle_treehouse: () => createJungleTreehouse(mats),
    jungle_lily: () => createFloatingLilyPatch(mats, 0),
    jungle_arch: () => createJungleArch(mats),
    waterfall: () => createWaterfallPlateau(mats),
  };
  const mesh = sceneryFactories[entityId]();
  const listKey = spec.sceneryListKey || 'sceneryList';
  return { api: { [listKey]: [{ kind: spec.sceneryKind, mesh }] } };
}

function summarizeTopology(geos) {
  let degenerateTris = 0;
  let nonManifoldEdges = 0;
  let invertedShells = 0;
  for (const g of geos) {
    const m = analyzeMeshTopology(g, { skipSelfIntersection: true });
    degenerateTris += m.degenerateTris;
    nonManifoldEdges += m.nonManifoldEdges;
    invertedShells += m.invertedShells;
  }
  return { degenerateTris, nonManifoldEdges, invertedShells };
}

function runBatchRustAoBake(aoEntries, outDir) {
  if (aoEntries.length === 0) return new Map();
  if (!fs.existsSync(RUST_BAKER_BIN)) {
    throw new Error(`Rust ib-ao-baker binary missing at ${RUST_BAKER_BIN} (run \`task ao:bake\`)`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const defaults = { ...BAKED_AO_MODEL_PARAMS, dilatePasses: 2 };
  const requests = [];
  const metaById = new Map();

  for (const { entityId, geos, packSize = 256 } of aoEntries) {
    const size = packSize;
    const cloned = geos.map((g) => g.clone());
    const unwrapped = unwrapAoAtlasGeometries(cloned, { size, gutterPx: 2 });
    const geoToBvh = new Uint32Array(cloned.length);
    requests.push({
      id: entityId,
      size,
      members: [
        {
          entityId,
          packSize: size,
          dstX0: 0,
          dstY0: 0,
          nRays: 32,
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
    });
    metaById.set(entityId, { triCount: unwrapped.tris.length, chartCount: unwrapped.charts.length });
    for (const g of cloned) g.dispose();
    const outWebp = path.join(outDir, `${entityId}_ao.webp`);
    if (fs.existsSync(outWebp)) fs.unlinkSync(outWebp);
  }

  const reqBuf = encodeIbaoBatch(requests, defaults, { rawOnly: true });
  const t0 = performance.now();
  execFileSync(RUST_BAKER_BIN, ['--in', '-', '--out-dir', outDir, '--webp'], {
    input: reqBuf,
    maxBuffer: 128 * 1024 * 1024,
  });
  const totalBakeMs = +(performance.now() - t0).toFixed(1);

  const results = new Map();
  for (const { entityId } of aoEntries) {
    const outWebp = path.join(outDir, `${entityId}_ao.webp`);
    const outBuf = fs.existsSync(outWebp) ? fs.readFileSync(outWebp) : Buffer.alloc(0);
    const webpMagicOk =
      outBuf.length > 100 &&
      outBuf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      outBuf.subarray(8, 12).toString('ascii') === 'WEBP';
    results.set(entityId, {
      ok: webpMagicOk,
      webpBytes: outBuf.length,
      webpMagicOk,
      totalBakeMs,
      ...metaById.get(entityId),
    });
  }
  return results;
}

function auditBlendLibrary(blendDir) {
  let totalBytes = 0;
  let blendCount = 0;
  const backups = [];
  if (fs.existsSync(blendDir)) {
    const walk = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.name.endsWith('.blend')) {
          blendCount += 1;
          totalBytes += fs.statSync(full).size;
        } else if (/\.blend\d+$/.test(ent.name)) {
          backups.push(path.relative(blendDir, full));
        }
      }
    };
    walk(blendDir);
  }
  const catalogExists = fs.existsSync(path.join(blendDir, 'blender_assets.cats.txt'));
  const totalMB = +(totalBytes / (1024 * 1024)).toFixed(2);
  return {
    ok: totalMB <= STUDIO_COMPILE_BUDGETS.blendTotalMaxMB && backups.length === 0 && catalogExists,
    blendCount,
    totalMB,
    budgetMB: STUDIO_COMPILE_BUDGETS.blendTotalMaxMB,
    backups,
    catalogExists,
  };
}

async function compileSingleEntity(entityId, { liveDir, tex, mats, aoQueue, failures }) {
  const spec = /** @type {any} */ (STUDIO_ENTITY_SPECS[entityId]);
  const glbPath = path.join(liveDir, `${entityId}.glb`);
  if (!fs.existsSync(glbPath)) {
    failures.push(`${entityId}: missing GLB at ${glbPath}`);
    return { entityId, ok: false, error: 'missing_glb' };
  }

  const parsed = await parseGlbFile(glbPath);
  const { api, arwing } = buildMockApiForEntity(entityId, tex, mats);
  const targets = collectEntityMeshTargets(api, entityId);
  const procTopo = summarizeTopology([...targets.values()].map((list) => list[0].geometry));

  const swap = applyEntityGlbOverride(targets, parsed.gltf.scene);
  const glbGeos = [...targets.values()].map((list) => list[0].geometry);
  const glbTopo = summarizeTopology(glbGeos);
  const vramKB = +(estimateGeoVramBytes(glbGeos) / 1024).toFixed(1);

  const obbParts =
    entityId === 'arwing_mk4' && arwing
      ? computeArwingHitboxParts(arwing)
      : fitMultiObbFromTriangles(collectGeoTriangles(glbGeos), {
          maxBoxes: 8,
          fitYaw: spec.category !== 'scenery',
        }).map((b, i) => ({
          id: `${entityId}_obb_${i}`,
          cx: +Number(b.cx ?? b.center?.[0] ?? 0).toFixed(3),
          cy: +Number(b.cy ?? b.center?.[1] ?? 0).toFixed(3),
          cz: +Number(b.cz ?? b.center?.[2] ?? 0).toFixed(3),
          hx: +Number(b.hx ?? b.half?.[0] ?? 0.5).toFixed(3),
          hy: +Number(b.hy ?? b.half?.[1] ?? 0.5).toFixed(3),
          hz: +Number(b.hz ?? b.half?.[2] ?? 0.5).toFixed(3),
          rx: +Number(b.rx ?? 0).toFixed(4),
          ry: +Number(b.ry ?? 0).toFixed(4),
          rz: +Number(b.rz ?? 0).toFixed(4),
        }));
  const obbCount = obbParts.length;

  if (spec.uv2Required !== false) {
    const aoGeos = glbGeos.filter((g) => Boolean(g.attributes?.aAoUv));
    const packSize = spec.category === 'enemies' ? 128 : 256;
    aoQueue.push({
      entityId,
      packSize,
      geos: aoGeos.length ? aoGeos.map((g) => g.clone()) : [glbGeos[0].clone()],
    });
  }

  const rollback = restoreProceduralEntity(targets);
  const restoredExact = [...targets.values()].every((list) =>
    list.every((m) => m.geometry === m.userData._proceduralGeo)
  );
  const topoOk =
    glbTopo.degenerateTris <= procTopo.degenerateTris &&
    glbTopo.nonManifoldEdges <= procTopo.nonManifoldEdges &&
    glbTopo.invertedShells <= procTopo.invertedShells;
  const budgetOk =
    parsed.brKB <= STUDIO_COMPILE_BUDGETS.entityGlbBrotliMaxKB && swap.totalTriangles <= spec.maxTris;
  const parityOk =
    swap.swapped === targets.size && swap.skipped === 0 && rollback.restored === targets.size && restoredExact;
  const obbOk = obbCount >= 1;

  recordEntityFailures(failures, {
    entityId,
    parityOk,
    obbOk,
    topoOk,
    budgetOk,
    swap,
    targetCount: targets.size,
    restoredExact,
    procTopo,
    glbTopo,
    brKB: parsed.brKB,
    maxTris: spec.maxTris,
  });

  return {
    entityId,
    category: spec.category,
    ok: parityOk && obbOk && topoOk && budgetOk,
    meshes: swap.swapped,
    totalTriangles: swap.totalTriangles,
    maxTris: spec.maxTris,
    rawKB: parsed.rawKB,
    brKB: parsed.brKB,
    vramKB,
    obbCount,
    obbParts,
    topoOk,
    parityOk,
  };
}

function recordEntityFailures(failures, c) {
  if (!c.parityOk) {
    failures.push(
      `${c.entityId}: swap/rollback parity failed (swapped=${c.swap.swapped}/${c.targetCount}, skipped=${c.swap.skipped}, restoredExact=${c.restoredExact})`
    );
  }
  if (!c.obbOk) failures.push(`${c.entityId}: OBB fitter returned 0 parts`);
  if (!c.topoOk) {
    failures.push(
      `${c.entityId}: topology regression (proc=${JSON.stringify(c.procTopo)} vs glb=${JSON.stringify(c.glbTopo)})`
    );
  }
  if (!c.budgetOk) {
    failures.push(`${c.entityId}: budget exceeded (br=${c.brKB}KB, tris=${c.swap.totalTriangles}/${c.maxTris})`);
  }
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Publishes validated `.glb` overrides into `assets/studio/meshes/` and writes `manifest.json`
 * enforcing cumulative Brotli budget (`<= entityGlbBrotliMaxKB`).
 */
export function publishProdMeshManifest(
  publishIds,
  { liveDir = DEFAULT_LIVE_DIR, prodMeshDir = DEFAULT_PROD_MESH_DIR } = {}
) {
  fs.mkdirSync(prodMeshDir, { recursive: true });
  const overrides = [];
  let totalBrKB = 0;

  for (const entityId of publishIds) {
    if (!Object.hasOwn(STUDIO_ENTITY_SPECS, entityId)) {
      throw new Error(`Unknown entityId for --publish: ${entityId}`);
    }
    const src = path.join(liveDir, `${entityId}.glb`);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing compiled GLB for --publish: ${src}`);
    }
    const buf = fs.readFileSync(src);
    const brKB = brotliKB(buf);
    totalBrKB = +(totalBrKB + brKB).toFixed(2);
    const file = `${entityId}.glb`;
    fs.copyFileSync(src, path.join(prodMeshDir, file));
    overrides.push({
      entityId,
      file,
      sha256: sha256Hex(buf),
      rawKB: +(buf.length / 1024).toFixed(2),
      brKB,
    });
  }
  if (totalBrKB > STUDIO_COMPILE_BUDGETS.entityGlbBrotliMaxKB) {
    throw new Error(
      `Published GLB cumulative Brotli ${totalBrKB} KB > budget ${STUDIO_COMPILE_BUDGETS.entityGlbBrotliMaxKB} KB`
    );
  }
  const manifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    totalBrKB,
    budgetBrKB: STUDIO_COMPILE_BUDGETS.entityGlbBrotliMaxKB,
    overrides,
  };
  const manifestPath = path.join(prodMeshDir, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { manifestPath, manifest };
}

function attachAoResults(entityReports, aoResults, failures) {
  for (const rep of entityReports) {
    const ao = aoResults.get(rep.entityId);
    if (!ao) continue;
    rep.aoBake = ao;
    if (!ao.ok) {
      rep.ok = false;
      failures.push(`${rep.entityId}: Rust ib-ao-baker failed WebP magic check`);
    }
  }
}

function summarizeCompileTotals(entityReports, aoResults) {
  const sum = (k) => entityReports.reduce((s, e) => s + (e[k] || 0), 0);
  return {
    entities: entityReports.length,
    passed: entityReports.filter((e) => e.ok).length,
    totalTriangles: sum('totalTriangles'),
    totalRawKB: +sum('rawKB').toFixed(1),
    totalBrKB: +sum('brKB').toFixed(1),
    totalVramKB: +sum('vramKB').toFixed(1),
    aoBakedEntities: aoResults.size,
  };
}

function maybePublishManifest(publishIds, liveDir, prodMeshDir, failures) {
  if (!Array.isArray(publishIds) || failures.length > 0) return null;
  try {
    return publishProdMeshManifest(publishIds, { liveDir, prodMeshDir });
  } catch (err) {
    failures.push(err?.message || String(err));
    return null;
  }
}

export async function compileStudioMeshes({
  entityIds = Object.keys(STUDIO_ENTITY_SPECS),
  liveDir = DEFAULT_LIVE_DIR,
  blendDir = DEFAULT_BLEND_DIR,
  aoOutDir = DEFAULT_AO_OUT,
  reportPath = DEFAULT_REPORT,
  publishIds = null,
  prodMeshDir = DEFAULT_PROD_MESH_DIR,
  syncHitboxes = false,
} = {}) {
  ensureHeadlessDom();
  const tex = createNullTextures();
  const mats = createMaterialLibrary(tex);
  const entityReports = [];
  const aoQueue = [];
  const failures = [];

  for (const entityId of entityIds) {
    entityReports.push(await compileSingleEntity(entityId, { liveDir, tex, mats, aoQueue, failures }));
  }

  let aoResults;
  try {
    aoResults = runBatchRustAoBake(aoQueue, aoOutDir);
  } finally {
    for (const item of aoQueue) {
      for (const g of item.geos) g.dispose();
    }
  }

  attachAoResults(entityReports, aoResults, failures);

  const blendAudit = auditBlendLibrary(blendDir);
  if (!blendAudit.ok) {
    failures.push(
      `blend library audit failed (totalMB=${blendAudit.totalMB}/${blendAudit.budgetMB}, backups=${blendAudit.backups.length}, catalog=${blendAudit.catalogExists})`
    );
  }

  const totals = summarizeCompileTotals(entityReports, aoResults);
  const publishedManifest = maybePublishManifest(publishIds, liveDir, prodMeshDir, failures);

  const report = {
    ok: failures.length === 0,
    totals,
    blendAudit,
    failures,
    entities: entityReports,
    ...(publishedManifest ? { prodManifest: publishedManifest.manifest } : {}),
  };
  if (reportPath) {
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  }
  if (syncHitboxes && failures.length === 0) {
    const syncArgs = [path.join(REPO_ROOT, 'scripts/sync_hitboxes.mjs'), '--studio-overrides'];
    if (reportPath) syncArgs.push('--obb-report', reportPath);
    execFileSync(process.execPath, syncArgs, { stdio: 'inherit' });
  }
  return report;
}

function resolveCliOpts(argv) {
  const getArg = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
  };
  const entArg = getArg('--entity');
  const catArg = getArg('--category');
  let entityIds = Object.keys(STUDIO_ENTITY_SPECS);
  if (entArg)
    entityIds = entArg
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  else if (catArg) {
    entityIds = Object.entries(STUDIO_ENTITY_SPECS)
      .filter(([, s]) => s.category === catArg)
      .map(([id]) => id);
  }
  const pubArg = getArg('--publish');
  const publishIds = pubArg
    ? pubArg === 'none'
      ? []
      : pubArg
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
    : null;
  if (publishIds && publishIds.length > 0 && !entArg && !catArg) entityIds = publishIds;
  return {
    entityIds,
    liveDir: getArg('--live-dir') ? path.resolve(/** @type {string} */ (getArg('--live-dir'))) : DEFAULT_LIVE_DIR,
    blendDir: getArg('--blend-dir')
      ? path.resolve(/** @type {string} */ (getArg('--blend-dir')))
      : DEFAULT_BLEND_DIR,
    publishIds,
    syncHitboxes: argv.includes('--sync-hitboxes'),
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const opts = resolveCliOpts(process.argv);
  const rep = await compileStudioMeshes(opts);
  const t = rep.totals;
  console.log(
    `[studio:compile] ${rep.ok ? 'PASS' : 'FAIL'} | ${t.passed}/${t.entities} entities | ${t.totalTriangles} tris | GLB raw=${t.totalRawKB}KB br=${t.totalBrKB}KB | VRAM=${t.totalVramKB}KB | Rust AO=${t.aoBakedEntities} WebPs | .blend=${rep.blendAudit.blendCount} files (${rep.blendAudit.totalMB}MB / ${rep.blendAudit.budgetMB}MB)`
  );
  if (!rep.ok) {
    for (const f of rep.failures) console.error(`  - ${f}`);
    process.exit(1);
  }
}
