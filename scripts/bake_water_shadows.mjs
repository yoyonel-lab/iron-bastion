#!/usr/bin/env node
/**
 * Offline Multi-Threaded BVH R8 Water Soft Shadow Baker (`task bake:water-shadows`).
 * Reuses scripts/lib/bvhShadowRt.mjs (worker_threads + SharedArrayBuffer) with solar-disc
 * contact-hardening sampling (default 32 rays, 1.5 deg angular radius) to bake 1024x2048 R8
 * periodic Phase 1 (corridor) + Phase 2 (arena) water shadow maps for S1/S2/S3 into
 * assets/shadows/s{1,2,3}_p{1,2}_water_shadow.webp + assets/shadows/water_shadows.json.
 */
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as THREE from 'three';

import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { extractSectorTriangleScene, wrapCorridorZ } from '../src/graphics/giSceneExtractor.js';
import { pickPhaseAnchorPair } from '../src/graphics/staticShadows.js';
import { WATER_SHADOW_SPEC, getWaterShadowAssetKey } from '../src/graphics/waterSoftShadows.js';
import {
  SUN_SHADOW_DIR,
  packBvhToSharedBuffers,
  bakeWaterSoftShadowParallel,
  encodePngRgb,
} from './lib/bvhShadowRt.mjs';
import { decodeLandWaterLut, sampleLandWaterLut } from '../src/core/waterSurface.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT_DIR = path.join(ROOT, WATER_SHADOW_SPEC.assetDir);
const MANIFEST_PATH = path.join(OUT_DIR, 'water_shadows.json');

const cliArgs = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith('--'))
    .map((a) => {
      const [k, v] = a.slice(2).split('=');
      return [k, v === undefined ? true : v];
    })
);

const CHECK_ONLY = Boolean(cliArgs.check);
const RAYS = Math.max(
  4,
  Number.parseInt(cliArgs.rays || String(WATER_SHADOW_SPEC.rays), 10) || WATER_SHADOW_SPEC.rays
);
const SUN_RADIUS_DEG = Number.parseFloat(
  cliArgs['sun-radius-deg'] || String(WATER_SHADOW_SPEC.sunAngularRadiusDeg)
);
const parsedWorkers = Number.parseInt(cliArgs.workers ?? '', 10);
const WORKERS = Math.max(1, Number.isFinite(parsedWorkers) ? parsedWorkers : Math.min(os.cpus().length, 10));
// S2 canyon cliffs reach ~52m height; at 18 deg sun elevation shadow Z-reach is ~129m -> 175m guarantees <1/255 seam error
const GHOST_MARGIN = 175;
const RT_LIB_PATH = path.join(HERE, 'lib/bvhShadowRt.mjs');
const LOSSLESS = Boolean(cliArgs.lossless);
const QUALITY = Math.max(50, Math.min(100, Number.parseInt(cliArgs.quality || '95', 10) || 95));

function buildCanonicalSectors() {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  return [
    { level: 1, floorY: 0, sceneryList: spawnCorridorScenery(new THREE.Group(), mats) },
    { level: 2, floorY: 0, sceneryList: spawnCanyonScenery(new THREE.Group(), mats) },
    { level: 3, floorY: 14, sceneryList: spawnJungleScenery(new THREE.Group(), mats) },
  ];
}

function encodeR8ToWebp(r8, width, height, outPath) {
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, o = 0; i < r8.length; i++, o += 3) {
    const v = r8[i];
    rgb[o] = v;
    rgb[o + 1] = v;
    rgb[o + 2] = v;
  }
  const tmpPng = path.join(os.tmpdir(), `ib-water-shadow-${process.pid}-${path.basename(outPath)}.png`);
  try {
    fs.writeFileSync(tmpPng, encodePngRgb(rgb, width, height));
    const cwebpArgs = LOSSLESS
      ? ['-quiet', '-lossless', '-z', '6', tmpPng, '-o', outPath]
      : ['-quiet', '-q', String(QUALITY), '-m', '6', tmpPng, '-o', outPath];
    execFileSync('cwebp', cwebpArgs, { stdio: 'inherit' });
  } finally {
    if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng);
  }
  return fs.statSync(outPath).size;
}

const EXPECTED_KEYS = ['s1_p1', 's1_p2', 's2_p1', 's2_p2', 's3_p1', 's3_p2'];

function computeSourceHash(sectors, extractedByKey) {
  const h = crypto.createHash('sha256');
  h.update(
    JSON.stringify({
      w: WATER_SHADOW_SPEC.width,
      h: WATER_SHADOW_SPEC.height,
      minX: WATER_SHADOW_SPEC.minX,
      maxX: WATER_SHADOW_SPEC.maxX,
      minZ: WATER_SHADOW_SPEC.minZ,
      spanZ: WATER_SHADOW_SPEC.spanZ,
      rays: RAYS,
      sunRadiusDeg: SUN_RADIUS_DEG,
      sunDir: SUN_SHADOW_DIR,
      ghostMargin: GHOST_MARGIN,
    })
  );
  h.update(fs.readFileSync(RT_LIB_PATH));
  for (const s of sectors) {
    h.update(`S${s.level}:${s.floorY}:${s.sceneryList.length}`);
    for (const phase of [1, 2]) {
      const ext = extractedByKey.get(getWaterShadowAssetKey(s.level, phase));
      const { v0, v1, v2, flags } = ext.bvh.tris;
      h.update(`P${phase}:${ext.stats.solidTriangles}:`);
      h.update(new Uint8Array(v0.buffer, v0.byteOffset, v0.byteLength));
      h.update(new Uint8Array(v1.buffer, v1.byteOffset, v1.byteLength));
      h.update(new Uint8Array(v2.buffer, v2.byteOffset, v2.byteLength));
      h.update(new Uint8Array(flags.buffer, flags.byteOffset, flags.byteLength));
    }
  }
  return h.digest('hex').slice(0, 16);
}

function isValidWebpHeader(buf) {
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

function runCheckOnly(sourceHash) {
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error(`Missing water shadow manifest: ${MANIFEST_PATH}. Run 'task bake:water-shadows'.`);
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  if (manifest.sourceHash !== sourceHash) {
    console.error(
      `Stale water shadows: manifest hash=${manifest.sourceHash} !== expected=${sourceHash}. Run 'task bake:water-shadows'.`
    );
    process.exit(1);
  }
  const keys = Object.keys(manifest.maps || {});
  if (keys.length !== EXPECTED_KEYS.length || !EXPECTED_KEYS.every((k) => manifest.maps[k])) {
    console.error(`Manifest maps mismatch: expected ${EXPECTED_KEYS.join(',')}, got ${keys.join(',')}`);
    process.exit(1);
  }
  for (const key of EXPECTED_KEYS) {
    const entry = manifest.maps[key];
    const p = path.join(OUT_DIR, entry.file);
    if (!fs.existsSync(p)) {
      console.error(`Missing water shadow asset for ${key}: ${p}`);
      process.exit(1);
    }
    const buf = fs.readFileSync(p);
    const actualWebpSha = crypto.createHash('sha256').update(buf).digest('hex');
    if (buf.length !== entry.bytes || !isValidWebpHeader(buf) || actualWebpSha !== entry.webpSha256) {
      console.error(
        `Invalid or modified WebP asset for ${key}: ${p} (bytes=${buf.length}, expected=${entry.bytes})`
      );
      process.exit(1);
    }
  }
  console.log(`Water soft shadows OK (hash=${sourceHash}, ${EXPECTED_KEYS.length} maps, SHA-256 verified).`);
}

function summarizeR8Stats(r8, width, height) {
  let shadowed = 0;
  let penumbra = 0;
  for (let i = 0; i < r8.length; i++) {
    if (r8[i] < 250) shadowed++;
    if (r8[i] > 5 && r8[i] < 250) penumbra++;
  }
  let seamAbsSum = 0;
  const lastRow = (height - 1) * width;
  for (let x = 0; x < width; x++) seamAbsSum += Math.abs(r8[x] - r8[lastRow + x]);
  return {
    shadowPct: +((shadowed / r8.length) * 100).toFixed(2),
    penumbraPct: +((penumbra / r8.length) * 100).toFixed(2),
    seamMae: +(seamAbsSum / width).toFixed(2),
  };
}

/**
 * Loads an optional Blender-authored Land+Water R8 LUT from `assets/studio/biomes/<biomeKey>.json`
 * and applies it onto a baked water shadow R8 buffer (clamping land texels to 255 / unshadowed water mask).
 */
export function loadBiomeLandWaterLut(biomeKey, rootDir = ROOT) {
  const p = path.join(rootDir, 'assets/studio/biomes', `${biomeKey}.json`);
  if (!fs.existsSync(p)) return null;
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  const lutSpec = doc?.water?.landWater?.mode === 'lut' ? doc.water.landWater.lut : null;
  return lutSpec ? decodeLandWaterLut(lutSpec) : null;
}

export function maskWaterShadowWithLandLut(r8, width, height, spec, lut) {
  if (!lut) return 0;
  let masked = 0;
  for (let y = 0; y < height; y++) {
    const zWorld = spec.minZ + (y / Math.max(1, height - 1)) * spec.spanZ;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const wx = spec.minX + (x / Math.max(1, width - 1)) * (spec.maxX - spec.minX);
      if (sampleLandWaterLut(wx, zWorld, lut) < 0.5) {
        r8[row + x] = 255;
        masked += 1;
      }
    }
  }
  return masked;
}

async function bakeSectorPhase(sec, phase, ext) {
  const key = getWaterShadowAssetKey(sec.level, phase);
  const file = `${key}_water_shadow.webp`;
  const outPath = path.join(OUT_DIR, file);
  const packed = packBvhToSharedBuffers(ext.bvh);
  const { ms, r8 } = await bakeWaterSoftShadowParallel(
    packed,
    {
      width: WATER_SHADOW_SPEC.width,
      height: WATER_SHADOW_SPEC.height,
      minX: WATER_SHADOW_SPEC.minX,
      maxX: WATER_SHADOW_SPEC.maxX,
      minZ: WATER_SHADOW_SPEC.minZ,
      spanZ: WATER_SHADOW_SPEC.spanZ,
      waterY: 0,
      rays: RAYS,
      sunAngularRadiusDeg: SUN_RADIUS_DEG,
    },
    { workers: WORKERS }
  );
  const biomeLut = cliArgs.biome ? loadBiomeLandWaterLut(String(cliArgs.biome)) : null;
  if (biomeLut)
    maskWaterShadowWithLandLut(r8, WATER_SHADOW_SPEC.width, WATER_SHADOW_SPEC.height, WATER_SHADOW_SPEC, biomeLut);
  const bytes = encodeR8ToWebp(r8, WATER_SHADOW_SPEC.width, WATER_SHADOW_SPEC.height, outPath);
  const webpSha256 = crypto.createHash('sha256').update(fs.readFileSync(outPath)).digest('hex');
  const sha256 = crypto.createHash('sha256').update(r8).digest('hex').slice(0, 16);
  const { shadowPct, penumbraPct, seamMae } = summarizeR8Stats(
    r8,
    WATER_SHADOW_SPEC.width,
    WATER_SHADOW_SPEC.height
  );
  if (seamMae > 4.0) {
    throw new Error(`Periodic Z-seam discontinuity on ${key}: mean|row0-rowLast|=${seamMae} > 4.0`);
  }
  return {
    key,
    entry: {
      file,
      sector: sec.level,
      phase,
      bytes,
      webpSha256,
      r8Sha256: sha256,
      solidTris: ext.stats.solidTriangles,
      shadowPct,
      penumbraPct,
      seamMae,
    },
    row: {
      map: key,
      tris: ext.stats.solidTriangles,
      bakeMs: +ms.toFixed(0),
      webpKB: +(bytes / 1024).toFixed(1),
      shadowPct,
      penumbraPct,
      seamMae,
      sha: sha256.slice(0, 8),
    },
  };
}

async function main() {
  const tStart = performance.now();
  const sectors = buildCanonicalSectors();
  const extractedByKey = new Map();
  for (const sec of sectors) {
    for (const phase of [1, 2]) {
      extractedByKey.set(
        getWaterShadowAssetKey(sec.level, phase),
        extractSectorTriangleScene(sec.sceneryList, {
          level: sec.level,
          floorY: sec.floorY,
          arenaOnly: phase === 2,
          includeGhostWraps: true,
          ghostMargin: GHOST_MARGIN,
        })
      );
    }
  }
  const sourceHash = computeSourceHash(sectors, extractedByKey);
  if (CHECK_ONLY) return runCheckOnly(sourceHash);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const manifest = {
    version: 1,
    sourceHash,
    spec: {
      width: WATER_SHADOW_SPEC.width,
      height: WATER_SHADOW_SPEC.height,
      minX: WATER_SHADOW_SPEC.minX,
      maxX: WATER_SHADOW_SPEC.maxX,
      minZ: WATER_SHADOW_SPEC.minZ,
      spanZ: WATER_SHADOW_SPEC.spanZ,
      rays: RAYS,
      sunAngularRadiusDeg: SUN_RADIUS_DEG,
      encoding: LOSSLESS ? 'webp-lossless' : `webp-q${QUALITY}`,
    },
    anchors: {},
    maps: {},
  };

  const rows = [];
  for (const sec of sectors) {
    const [anchorSlot, anchorSlotAlt] = pickPhaseAnchorPair(sec.sceneryList);
    manifest.anchors[`S${sec.level}`] = {
      anchorZ: anchorSlot ? +wrapCorridorZ(anchorSlot.currPos.z).toFixed(4) : 0,
      anchorAltZ: anchorSlotAlt ? +wrapCorridorZ(anchorSlotAlt.currPos.z).toFixed(4) : 0,
    };
    for (const phase of [1, 2]) {
      const key = getWaterShadowAssetKey(sec.level, phase);
      const { entry, row } = await bakeSectorPhase(sec, phase, extractedByKey.get(key));
      manifest.maps[key] = entry;
      rows.push(row);
    }
  }

  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
  console.table(rows);
  const totalKB = Object.values(manifest.maps).reduce((a, m) => a + m.bytes, 0) / 1024;
  console.log(
    `Baked 6 R8 water shadow maps (${RAYS} rays, ${SUN_RADIUS_DEG} deg, ${WORKERS} workers) in ${((performance.now() - tStart) / 1000).toFixed(2)}s — total ${totalKB.toFixed(1)} KB.`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
