#!/usr/bin/env node
/**
 * Offline Per-Pixel BVH Raytraced AO Atlas Baker (`task ao:bake` / `task ao:bake:check`).
 * Unwraps hero scenery/entity geometries via `aoAtlasUnwrapper.js`, raytraces 64 cosine-weighted
 * hemisphere rays/texel against the exact Triangle BVH, applies within-chart denoise + edge dilation,
 * and writes grayscale WebP atlases (`assets/ao/<id>_ao.webp`) + SSOT freshness `manifest.json`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';
import { AO_ATLAS_LAYOUT, AO_ENTITY_LAYOUT, BAKED_AO_MIP_LEVELS } from '../src/core/aoAtlasLayout.js';
import {
  unwrapAoAtlasGeometries,
  hashAoAtlasGeometry,
  extractAtlasTriangles,
} from '../src/graphics/aoAtlasUnwrapper.js';
import { encodeAoUv2Binary, decodeAoUv2Binary } from '../src/graphics/aoUv2Binary.js';
import { encodeAoBentBinary, decodeAoBentBinary, encodeOctahedralI16 } from '../src/graphics/aoBentBinary.js';
import { encodeIbaoBatch, resolveMemberBvhMapping } from './lib/ao_ibao_encoder.mjs';
import { BAKED_AO_MODEL_PARAMS, buildCosineHemisphereDirs, evalBakedAoFromSums } from '../src/graphics/aoBaker.js';
import {
  createRadarBastion,
  getOilRigBakedAoGeometries,
  getSeaStackBakedAoGeometries,
} from '../src/entities/scenery.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { getIronBastionBakedAoGeometries } from '../src/entities/IronBastionBoss.js';
import { getS1EnemyBakedAoGeometries, getS2EnemyBakedAoGeometries } from '../src/entities/enemies.js';
import {
  getCanyonCliffBakedAoGeometries,
  getDesertButteBakedAoGeometries,
  getRiverBoulderBakedAoGeometries,
  getCanyonBridgeBakedAoGeometries,
} from '../src/entities/canyonScenery.js';
import { getCanyonGoliathBakedAoGeometries } from '../src/entities/CanyonGoliathBoss.js';
import {
  getJungleBankBakedAoGeometries,
  getFloodedSnagsBakedAoGeometries,
  getJungleIsletBakedAoGeometries,
  getRiversideCarbetBakedAoGeometries,
  getRiverRaftBakedAoGeometries,
  getJungleArchBakedAoGeometries,
  getWaterfallPlateauBakedAoGeometries,
} from '../src/entities/jungleScenery.js';
import { getAmazonBoaBakedAoGeometries } from '../src/entities/AmazonBoaBoss.js';
import { getS3EnemyBakedAoGeometries } from '../src/entities/amazonEnemies.js';
import { buildTriangleBvh, raycastBvh, TRI_FLAG_SOLID } from '../src/core/triangleBvh.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDirArg = process.argv.find((a) => a.startsWith('--out-dir='))?.slice(10);
const RAW_ONLY = Boolean(workerData?.rawOnly) || process.argv.includes('--raw');
const OUT_DIR = workerData?.outDir || (outDirArg ? path.resolve(outDirArg) : path.join(REPO_ROOT, 'assets', 'ao'));
const MANIFEST_PATH = path.join(OUT_DIR, 'manifest.json');
const UV2_BIN_FILE = 'uv2.bin';
const UV2_BIN_PATH = path.join(OUT_DIR, UV2_BIN_FILE);
const BENT_BIN_FILE = 'bent.bin';
const BENT_BIN_PATH = path.join(OUT_DIR, BENT_BIN_FILE);

/** Bump whenever sampling/curve/denoise/dilation/unwrapper algorithm changes so `ao:bake:check` catches stale atlases. */
const BAKE_PIPELINE_VERSION = 6;
const AO_BAKE_DEFAULTS = Object.freeze({
  ...BAKED_AO_MODEL_PARAMS,
  dilatePasses: 4,
  mipLevels: BAKED_AO_MIP_LEVELS,
});

/** Per-entity BVH raytrace baker registry (grouped into 11 sector atlases via `AO_ATLAS_LAYOUT`). */
const ENTITY_BAKE_LIST = [
  {
    id: 's1_radar_bastion',
    size: 256,
    nRays: 64,
    maxDist: 6.5,
    gutterPx: 3,
    groundPlane: { y: 0, strength: 0.35 },
    buildGeos(mats) {
      const b = createRadarBastion(mats);
      const children = b.userData.lod0Root.children;
      const hull = children.find((c) => c.material === mats.radarBastionMat || c.material === mats.oilRigMat);
      const radome = children.find((c) => c.material === mats.radomeMat);
      return [hull.geometry, radome.geometry];
    },
  },
  {
    id: 's1_oil_rig',
    size: 256,
    nRays: 64,
    maxDist: 7.5,
    gutterPx: 3,
    groundPlane: { y: 0, strength: 0.38 },
    buildGeos() {
      return [getOilRigBakedAoGeometries().hullGeo];
    },
    buildOccluders() {
      return [getOilRigBakedAoGeometries().derrickGeo];
    },
  },
  {
    id: 'arwing_mk4',
    size: 256,
    nRays: 64,
    maxDist: 3.2,
    gutterPx: 2,
    groundPlane: null,
    buildGeos() {
      return createArwingRig({}).getBakedAoGeometries();
    },
  },
  {
    id: 's1_sea_stacks',
    size: 256,
    nRays: 64,
    maxDist: 6.0,
    gutterPx: 3,
    groundPlane: { y: 0, strength: 0.48 },
    separateBvhPerGeo: true,
    buildGeos() {
      return getSeaStackBakedAoGeometries();
    },
  },
  {
    id: 's1_boss_iron_bastion',
    size: 256,
    nRays: 64,
    maxDist: 7.5,
    gutterPx: 3,
    groundPlane: { y: 0, strength: 0.42 },
    // Destructible barbettes, shield-gen rotors & sliding core shutters are intentionally excluded from occluders
    // so destroying/opening them in combat does not leave permanent ghost footprints on static deck/pedestals.
    buildGeos() {
      return getIronBastionBakedAoGeometries();
    },
  },
  {
    id: 's1_enemy_xfoil',
    size: 128,
    nRays: 64,
    maxDist: 2.6,
    gutterPx: 2,
    groundPlane: null,
    buildGeos() {
      return getS1EnemyBakedAoGeometries({}).xfoil;
    },
  },
  {
    id: 's1_enemy_skimmer',
    size: 128,
    nRays: 64,
    maxDist: 2.8,
    gutterPx: 2,
    groundPlane: null,
    buildGeos() {
      return getS1EnemyBakedAoGeometries({}).skimmer;
    },
  },
  {
    id: 's1_enemy_frigate',
    size: 128,
    nRays: 64,
    maxDist: 4.5,
    gutterPx: 2,
    groundPlane: null,
    buildGeos() {
      return getS1EnemyBakedAoGeometries({}).frigate;
    },
  },
  {
    id: 's2_canyon_cliff',
    size: 256,
    nRays: 64,
    maxDist: 6.5,
    gutterPx: 3,
    groundPlane: { y: 0, strength: 0.45 },
    separateBvhPerGeo: true,
    buildGeos: () => getCanyonCliffBakedAoGeometries(),
  },
  {
    id: 's2_desert_butte',
    size: 256,
    nRays: 64,
    maxDist: 6.0,
    gutterPx: 3,
    groundPlane: { y: 0, strength: 0.45 },
    separateBvhPerGeo: true,
    buildGeos: () => getDesertButteBakedAoGeometries(),
  },
  {
    id: 's2_river_boulder',
    size: 128,
    nRays: 64,
    maxDist: 3.5,
    gutterPx: 2,
    groundPlane: { y: 0, strength: 0.48 },
    buildGeos: () => getRiverBoulderBakedAoGeometries(),
  },
  {
    id: 's2_canyon_bridge',
    size: 256,
    nRays: 64,
    maxDist: 7.5,
    gutterPx: 3,
    groundPlane: { y: 0, strength: 0.4 },
    buildGeos: () => getCanyonBridgeBakedAoGeometries(),
  },
  {
    id: 's2_boss_canyon_goliath',
    size: 256,
    nRays: 64,
    maxDist: 7.5,
    gutterPx: 3,
    groundPlane: null,
    buildGeos: () => getCanyonGoliathBakedAoGeometries(),
  },
  {
    id: 's2_enemy_crawler',
    size: 128,
    nRays: 64,
    maxDist: 2.8,
    gutterPx: 2,
    groundPlane: null,
    buildGeos: () => getS2EnemyBakedAoGeometries({}).crawler,
  },
  {
    id: 's2_enemy_gunship',
    size: 128,
    nRays: 64,
    maxDist: 3.8,
    gutterPx: 2,
    groundPlane: null,
    buildGeos: () => getS2EnemyBakedAoGeometries({}).gunship,
  },
  {
    id: 's2_enemy_interceptor',
    size: 128,
    nRays: 64,
    maxDist: 2.4,
    gutterPx: 2,
    groundPlane: null,
    buildGeos: () => getS2EnemyBakedAoGeometries({}).interceptor,
  },
  {
    id: 's3_jungle_bank',
    size: 256,
    nRays: 64,
    maxDist: 6.5,
    gutterPx: 2,
    groundPlane: { y: 0, strength: 0.44 },
    bvhGroups: [
      [0, 1, 2, 3, 4, 5],
      [6, 7, 8, 9, 10, 11],
    ],
    buildGeos: () => getJungleBankBakedAoGeometries(),
  },
  {
    id: 's3_flooded_snags',
    size: 128,
    nRays: 64,
    maxDist: 3.5,
    gutterPx: 2,
    groundPlane: { y: 0, strength: 0.45 },
    buildGeos: () => getFloodedSnagsBakedAoGeometries(),
  },
  {
    id: 's3_jungle_islet',
    size: 256,
    nRays: 64,
    maxDist: 5.5,
    gutterPx: 3,
    groundPlane: { y: 0, strength: 0.44 },
    buildGeos: () => getJungleIsletBakedAoGeometries(),
  },
  {
    id: 's3_riverside_carbet',
    size: 256,
    nRays: 64,
    maxDist: 5.0,
    gutterPx: 3,
    groundPlane: { y: 0, strength: 0.44 },
    buildGeos: () => getRiversideCarbetBakedAoGeometries(),
  },
  {
    id: 's3_river_raft',
    size: 128,
    nRays: 64,
    maxDist: 3.2,
    gutterPx: 2,
    groundPlane: { y: 0, strength: 0.4 },
    bvhGroups: [
      [0, 1, 2],
      [3, 4, 5, 6],
    ],
    buildGeos: () => getRiverRaftBakedAoGeometries(),
  },
  {
    id: 's3_jungle_arch',
    size: 256,
    nRays: 64,
    maxDist: 7.0,
    gutterPx: 3,
    groundPlane: { y: 0, strength: 0.46 },
    buildGeos: () => getJungleArchBakedAoGeometries(),
  },
  {
    id: 's3_waterfall_plateau',
    size: 256,
    nRays: 64,
    maxDist: 7.5,
    gutterPx: 3,
    groundPlane: { y: 0, strength: 0.44 },
    buildGeos: () => getWaterfallPlateauBakedAoGeometries(),
  },
  {
    id: 's3_boss_amazon_boa',
    size: 256,
    nRays: 64,
    maxDist: 5.5,
    gutterPx: 3,
    groundPlane: null,
    bvhGroups: [
      [0, 1, 2, 3, 4],
      [5, 6, 7],
    ],
    buildGeos: () => getAmazonBoaBakedAoGeometries(),
  },
  {
    id: 's3_enemy_toucan',
    size: 128,
    nRays: 64,
    maxDist: 2.6,
    gutterPx: 2,
    groundPlane: null,
    buildGeos: () => getS3EnemyBakedAoGeometries({}).toucan,
  },
  {
    id: 's3_enemy_macaw',
    size: 128,
    nRays: 64,
    maxDist: 2.6,
    gutterPx: 2,
    groundPlane: null,
    buildGeos: () => getS3EnemyBakedAoGeometries({}).macaw,
  },
  {
    id: 's3_enemy_caiman',
    size: 128,
    nRays: 64,
    maxDist: 2.8,
    gutterPx: 2,
    groundPlane: null,
    buildGeos: () => getS3EnemyBakedAoGeometries({}).caiman,
  },
  {
    id: 's3_enemy_spider',
    size: 128,
    nRays: 64,
    maxDist: 3.2,
    gutterPx: 2,
    groundPlane: null,
    buildGeos: () => getS3EnemyBakedAoGeometries({}).spider,
  },
];

const ENTITY_BAKE_BY_ID = new Map(ENTITY_BAKE_LIST.map((e) => [e.id, e]));

const AO_ATLAS_SPECS = AO_ATLAS_LAYOUT.map((atlas) => ({
  ...atlas,
  members: atlas.members.map((m) => {
    const entitySpec = ENTITY_BAKE_BY_ID.get(m.entityId);
    if (!entitySpec) throw new Error(`[ao:bake] Missing entity baker spec for '${m.entityId}'`);
    return { ...entitySpec, entityId: m.entityId, subRect: m.subRect, gutterPx: m.gutterPx };
  }),
}));

function computeVramR8Bytes(size, mipmaps) {
  if (!mipmaps) return size * size;
  let [bytes, s, lvl] = [0, size, 0];
  while (lvl < BAKED_AO_MIP_LEVELS && s >= 1) {
    bytes += s * s;
    if (s === 1) break;
    s = Math.max(1, s >> 1);
    lvl++;
  }
  return bytes;
}

function computeMemberParamsHash(atlasSpec, member) {
  const payload = JSON.stringify({
    v: BAKE_PIPELINE_VERSION,
    atlasSize: atlasSpec.size,
    subRect: member.subRect,
    nRays: member.nRays,
    maxDist: member.maxDist,
    gutterPx: member.gutterPx,
    groundPlane: member.groundPlane ?? null,
    defaults: AO_BAKE_DEFAULTS,
    ...(member.separateBvhPerGeo ? { separateBvhPerGeo: true } : {}),
    ...(member.bvhGroups ? { bvhGroups: member.bvhGroups } : {}),
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

function computeAtlasParamsHash(atlasSpec) {
  const payload = JSON.stringify({
    v: BAKE_PIPELINE_VERSION,
    id: atlasSpec.id,
    size: atlasSpec.size,
    mipmaps: atlasSpec.mipmaps,
    mipLevels: atlasSpec.mipmaps ? BAKED_AO_MIP_LEVELS : 1,
    members: atlasSpec.members.map((m) => ({
      id: m.entityId,
      subRect: m.subRect,
      h: computeMemberParamsHash(atlasSpec, m),
    })),
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

function computeAtlasGeomHash(memberHashes) {
  return `0x${crypto.createHash('sha256').update(memberHashes.join('|')).digest('hex').slice(0, 8)}`;
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function buildMeshBvh(tris) {
  const count = tris.length;
  const [v0, v1, v2, norm] = Array.from({ length: 4 }, () => new Float32Array(count * 3));
  const flags = new Uint8Array(count).fill(TRI_FLAG_SOLID);
  for (let i = 0; i < count; i++) {
    const [o, t] = [i * 3, tris[i]];
    [v0[o], v0[o + 1], v0[o + 2]] = [t.p[0].x, t.p[0].y, t.p[0].z];
    [v1[o], v1[o + 1], v1[o + 2]] = [t.p[1].x, t.p[1].y, t.p[1].z];
    [v2[o], v2[o + 1], v2[o + 2]] = [t.p[2].x, t.p[2].y, t.p[2].z];
    [norm[o], norm[o + 1], norm[o + 2]] = [t.fn.x, t.fn.y, t.fn.z];
  }
  return buildTriangleBvh({ count, v0, v1, v2, norm, flags });
}

const ign = (x, y) => {
  const v = 52.9829189 * ((0.06711056 * x + 0.00583715 * y) % 1);
  return v - Math.floor(v);
};

function traceGroundOcclusion(oy, dy, maxDist, groundPlane) {
  if (!groundPlane || dy >= -0.02 || oy <= groundPlane.y) return 0;
  const tGround = (groundPlane.y - oy) / dy;
  if (tGround >= maxDist) return 0;
  const fall = 1 - tGround / maxDist;
  return groundPlane.strength * fall * fall;
}

function traceTexelAo(bvh, tri, w0, w1, w2, ix, iy, ctx) {
  const { hemiDirs, nRays, maxDist, groundPlane } = ctx;
  const { contactDist, rayBias } = AO_BAKE_DEFAULTS;
  const wx = tri.p[0].x * w0 + tri.p[1].x * w1 + tri.p[2].x * w2;
  const wy = tri.p[0].y * w0 + tri.p[1].y * w1 + tri.p[2].y * w2;
  const wz = tri.p[0].z * w0 + tri.p[1].z * w1 + tri.p[2].z * w2;
  let nx = tri.n[0].x * w0 + tri.n[1].x * w1 + tri.n[2].x * w2;
  let ny = tri.n[0].y * w0 + tri.n[1].y * w1 + tri.n[2].y * w2;
  let nz = tri.n[0].z * w0 + tri.n[1].z * w1 + tri.n[2].z * w2;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  [nx, ny, nz] = [nx / nLen, ny / nLen, nz / nLen];

  const [upX, upY] = Math.abs(ny) < 0.9 ? [0, 1] : [1, 0];
  let [tx, ty, tz] = [upY * nz, -upX * nz, upX * ny - upY * nx];
  const tLen = Math.hypot(tx, ty, tz) || 1;
  [tx, ty, tz] = [tx / tLen, ty / tLen, tz / tLen];
  const [bx, by, bz] = [ny * tz - nz * ty, nz * tx - nx * tz, nx * ty - ny * tx];

  const rot = ign(ix, iy) * Math.PI * 2;
  const [cr, sr] = [Math.cos(rot), Math.sin(rot)];
  const [ox, oy, oz] = [wx + tri.fn.x * rayBias, wy + tri.fn.y * rayBias, wz + tri.fn.z * rayBias];

  let occBroad = 0;
  let occContact = 0;
  for (let r = 0; r < nRays; r++) {
    const [lx0, ly0, lz] = [hemiDirs[r * 3], hemiDirs[r * 3 + 1], hemiDirs[r * 3 + 2]];
    const [lx, ly] = [lx0 * cr - ly0 * sr, lx0 * sr + ly0 * cr];
    const [dx, dy, dz] = [tx * lx + bx * ly + nx * lz, ty * lx + by * ly + ny * lz, tz * lx + bz * ly + nz * lz];
    const hit = raycastBvh(bvh, ox, oy, oz, dx, dy, dz, maxDist, true);
    if (hit) {
      const fall = 1 - hit.t / maxDist;
      occBroad += fall * Math.sqrt(fall);
      if (hit.t < contactDist) {
        const tight = 1 - hit.t / contactDist;
        occContact += tight * tight;
      }
    } else {
      occBroad += traceGroundOcclusion(oy, dy, maxDist, groundPlane);
    }
  }
  return evalBakedAoFromSums(occBroad, occContact, ny, nRays, AO_BAKE_DEFAULTS).finalAo;
}

function denoisePixel(aoBuf, chartIdBuf, size, x, y, cid) {
  let [sum, wSum] = [aoBuf[y * size + x] * 2, 2];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const ni = (y + dy) * size + (x + dx);
      if (chartIdBuf[ni] !== cid) continue;
      const w = dx && dy ? 0.5 : 1.0;
      sum += aoBuf[ni] * w;
      wSum += w;
    }
  }
  return sum / wSum;
}

function denoiseWithinCharts(aoBuf, chartIdBuf, size) {
  const out = new Float32Array(aoBuf);
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const idx = y * size + x;
      const cid = chartIdBuf[idx];
      if (cid) out[idx] = denoisePixel(aoBuf, chartIdBuf, size, x, y, cid);
    }
  }
  return out;
}

function dilatePixel(cur, mask, size, x, y) {
  let [sum, cnt] = [0, 0];
  for (let dy = -1; dy <= 1; dy++) {
    const ny = y + dy;
    if (ny < 0 || ny >= size) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx;
      if (nx < 0 || nx >= size) continue;
      const ni = ny * size + nx;
      if (!mask[ni]) continue;
      sum += cur[ni];
      cnt++;
    }
  }
  return cnt > 0 ? sum / cnt : -1;
}

function runDilationPass(cur, mask, size) {
  const next = new Float32Array(cur);
  const nextMask = new Uint8Array(mask);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      if (mask[idx]) continue;
      const avg = dilatePixel(cur, mask, size, x, y);
      if (avg < 0) continue;
      next[idx] = avg;
      nextMask[idx] = 1;
    }
  }
  return [next, nextMask];
}

function dilateGutters(buf, chartIdBuf, size, passes = 4) {
  let cur = buf;
  let mask = new Uint8Array(size * size);
  for (let i = 0; i < mask.length; i++) mask[i] = chartIdBuf[i] ? 1 : 0;
  for (let p = 0; p < passes; p++) [cur, mask] = runDilationPass(cur, mask, size);
  return cur;
}

function sampleTriPixel(tri, px, py, invDen, ix, iy, chId, ctx) {
  const { size, aoBuf, chartIdBuf, bvh } = ctx;
  const [sx, sy] = [ix + 0.5, iy + 0.5];
  let w0 = ((py[1] - py[2]) * (sx - px[2]) + (px[2] - px[1]) * (sy - py[2])) * invDen;
  let w1 = ((py[2] - py[0]) * (sx - px[2]) + (px[0] - px[2]) * (sy - py[2])) * invDen;
  let w2 = 1 - w0 - w1;
  if (w0 < -0.06 || w1 < -0.06 || w2 < -0.06) return 0;
  const idx = iy * size + ix;
  if (chartIdBuf[idx] !== 0 && (w0 < 0 || w1 < 0 || w2 < 0)) return 0;
  [w0, w1, w2] = [Math.max(0, w0), Math.max(0, w1), Math.max(0, w2)];
  const ws = w0 + w1 + w2 || 1;
  aoBuf[idx] = traceTexelAo(bvh, tri, w0 / ws, w1 / ws, w2 / ws, ix, iy, ctx);
  const isNew = chartIdBuf[idx] === 0 ? 1 : 0;
  chartIdBuf[idx] = chId;
  return isNew;
}

function rasterizeTriangleAo(tri, px, py, chId, ctx) {
  const { size } = ctx;
  const [x0, x1] = [
    Math.max(0, Math.floor(Math.min(...px)) - 1),
    Math.min(size - 1, Math.ceil(Math.max(...px)) + 1),
  ];
  const [y0, y1] = [
    Math.max(0, Math.floor(Math.min(...py)) - 1),
    Math.min(size - 1, Math.ceil(Math.max(...py)) + 1),
  ];
  const denom = (py[1] - py[2]) * (px[0] - px[2]) + (px[2] - px[1]) * (py[0] - py[2]);
  if (Math.abs(denom) < 1e-6) return 0;
  const invDen = 1 / denom;
  let added = 0;
  for (let iy = y0; iy <= y1; iy++) {
    for (let ix = x0; ix <= x1; ix++) added += sampleTriPixel(tri, px, py, invDen, ix, iy, chId, ctx);
  }
  return added;
}

function buildPerGeoBvhs(spec, geos, tris, extraOccluders) {
  if ((spec.separateBvhPerGeo || spec.bvhGroups) && extraOccluders.length) {
    throw new Error(`[ao:bake] spec '${spec.id}' cannot combine separateBvhPerGeo/bvhGroups with extraOccluders`);
  }
  if (spec.separateBvhPerGeo) return geos.map((_, gi) => buildMeshBvh(tris.filter((t) => t.gi === gi)));
  if (!spec.bvhGroups) return null;
  const out = new Array(geos.length);
  for (const grp of spec.bvhGroups) {
    const set = new Set(grp);
    const grpBvh = buildMeshBvh(tris.filter((t) => set.has(t.gi)));
    for (const gi of grp) out[gi] = grpBvh;
  }
  return out;
}

function bakeMember(atlasSpec, member, geos, extraOccluders = []) {
  const t0 = performance.now();
  const {
    tris,
    charts,
    placed,
    size: packSize,
    ppm,
    cmPerPx,
  } = unwrapAoAtlasGeometries(geos, {
    size: atlasSpec.size,
    gutterPx: member.gutterPx,
    subRect: member.subRect,
  });
  const geomHash = hashAoAtlasGeometry([...geos, ...extraOccluders], atlasSpec.size);
  const bvhTris = extraOccluders.length ? [...tris, ...extractAtlasTriangles(extraOccluders)] : tris;
  const perGeoBvhs = buildPerGeoBvhs(member, geos, tris, extraOccluders);
  const ctx = {
    size: packSize,
    aoBuf: new Float32Array(packSize * packSize).fill(-1),
    chartIdBuf: new Uint16Array(packSize * packSize),
    bvh: perGeoBvhs ? perGeoBvhs[0] : buildMeshBvh(bvhTris),
    hemiDirs: buildCosineHemisphereDirs(member.nRays),
    nRays: member.nRays,
    maxDist: member.maxDist,
    groundPlane: member.groundPlane ?? null,
  };
  let activePixels = 0;
  for (const ch of charts) {
    const box = placed.get(ch.id);
    for (let mi = 0; mi < ch.members.length; mi++) {
      const triIdx = ch.members[mi];
      const tri = tris[triIdx];
      if (perGeoBvhs) ctx.bvh = perGeoBvhs[tri.gi];
      const luv = ch.localUvs[mi];
      const px = [box.ox + luv[0][0] * ppm, box.ox + luv[1][0] * ppm, box.ox + luv[2][0] * ppm];
      const py = [box.oy + luv[0][1] * ppm, box.oy + luv[1][1] * ppm, box.oy + luv[2][1] * ppm];
      activePixels += rasterizeTriangleAo(tri, px, py, ch.id, ctx);
    }
  }
  const finalBuf = dilateGutters(
    denoiseWithinCharts(ctx.aoBuf, ctx.chartIdBuf, packSize),
    ctx.chartIdBuf,
    packSize,
    AO_BAKE_DEFAULTS.dilatePasses
  );
  const bytes = new Uint8Array(packSize * packSize);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = finalBuf[i] < 0 ? 255 : Math.max(0, Math.min(255, Math.round(finalBuf[i] * 255)));
  }
  return {
    bytes,
    packSize,
    activePixels,
    meta: {
      id: member.entityId,
      subRect: member.subRect,
      size: packSize,
      nRays: member.nRays,
      maxDist: member.maxDist,
      gutterPx: member.gutterPx,
      groundPlane: member.groundPlane ?? null,
      charts: charts.length,
      tris: tris.length,
      cmPerPx,
      fillPct: +((activePixels / (packSize * packSize)) * 100).toFixed(1),
      geomHash,
      paramsHash: computeMemberParamsHash(atlasSpec, member),
      bakeMs: +(performance.now() - t0).toFixed(1),
    },
  };
}

function bakeAtlasSpec(atlasSpec, mats) {
  const t0 = performance.now();
  const size = atlasSpec.size;
  const outBytes = new Uint8Array(size * size).fill(255);
  const memberMetas = [];
  let [totalCharts, totalTris, totalActivePx, totalSlotPx] = [0, 0, 0, 0];
  for (const member of atlasSpec.members) {
    const geos = member.buildGeos(mats);
    const extra = member.buildOccluders?.(mats) || [];
    const res = bakeMember(atlasSpec, member, geos, extra);
    const [rx, ry] = member.subRect;
    const [dstX0, dstY0] = [Math.round(rx * size), Math.round(ry * size)];
    const ps = res.packSize;
    for (let y = 0; y < ps; y++) {
      outBytes.set(res.bytes.subarray(y * ps, (y + 1) * ps), (dstY0 + y) * size + dstX0);
    }
    const mClean = { ...res.meta };
    delete mClean.bakeMs;
    memberMetas.push(mClean);
    totalCharts += mClean.charts;
    totalTris += mClean.tris;
    totalActivePx += res.activePixels;
    totalSlotPx += ps * ps;
  }
  const avgCmPerPx = +(memberMetas.reduce((s, m) => s + m.cmPerPx, 0) / memberMetas.length).toFixed(1);
  return {
    bytes: outBytes,
    meta: {
      id: atlasSpec.id,
      file: `${atlasSpec.id}_ao.webp`,
      sector: atlasSpec.sector,
      size,
      mipmaps: atlasSpec.mipmaps,
      mipLevels: atlasSpec.mipmaps ? BAKED_AO_MIP_LEVELS : 1,
      charts: totalCharts,
      tris: totalTris,
      cmPerPx: avgCmPerPx,
      // Occupied-slot fill (totalActivePx / sum(member packSize²)); A/B avgFillPct averages per-member fillPct.
      fillPct: +((totalActivePx / Math.max(1, totalSlotPx)) * 100).toFixed(1),
      vramR8KB: +(computeVramR8Bytes(size, atlasSpec.mipmaps) / 1024).toFixed(1),
      geomHash: computeAtlasGeomHash(memberMetas.map((m) => m.geomHash)),
      paramsHash: computeAtlasParamsHash(atlasSpec),
      members: memberMetas,
      bakeMs: +(performance.now() - t0).toFixed(1),
    },
  };
}

const IB_AO_BAKER_BIN_DEFAULT = path.join(
  REPO_ROOT,
  'tools',
  'target',
  'release',
  process.platform === 'win32' ? 'ib-ao-baker.exe' : 'ib-ao-baker'
);

function resolveIbAoBakerBinary({ allowAutoBuild }) {
  const custom = process.env.IB_AO_BAKER_BIN;
  if (custom) {
    const resolved = path.resolve(custom);
    if (!fs.existsSync(resolved)) {
      throw new Error(`[ao:bake] IB_AO_BAKER_BIN not found: ${resolved}`);
    }
    return resolved;
  }
  if (fs.existsSync(IB_AO_BAKER_BIN_DEFAULT)) return IB_AO_BAKER_BIN_DEFAULT;
  if (!allowAutoBuild || process.env.IB_AO_BAKER_NO_BUILD === '1') return null;
  execFileSync(
    'cargo',
    ['build', '--manifest-path', path.join(REPO_ROOT, 'tools', 'Cargo.toml'), '--release', '-p', 'ib-ao-baker'],
    { stdio: 'inherit' }
  );
  if (!fs.existsSync(IB_AO_BAKER_BIN_DEFAULT)) {
    throw new Error(`[ao:bake] Failed to build ${IB_AO_BAKER_BIN_DEFAULT}`);
  }
  return IB_AO_BAKER_BIN_DEFAULT;
}

function prepareRustMemberJob(atlasSpec, member, mats) {
  const geos = member.buildGeos(mats);
  const extra = member.buildOccluders?.(mats) || [];
  const {
    tris,
    charts,
    placed,
    size: packSize,
    ppm,
    exactPpm,
    cmPerPx,
  } = unwrapAoAtlasGeometries(geos, {
    size: atlasSpec.size,
    gutterPx: member.gutterPx,
    subRect: member.subRect,
    skipUv2Cache: true,
  });
  const extraTris = extra.length ? extractAtlasTriangles(extra) : [];
  const { bvhCount, geoToBvh } = resolveMemberBvhMapping(member, geos.length, extraTris.length);
  const geomHash = hashAoAtlasGeometry([...geos, ...extra], atlasSpec.size);
  const [rx, ry] = member.subRect;
  return {
    entityId: member.entityId,
    packSize,
    dstX0: Math.round(rx * atlasSpec.size),
    dstY0: Math.round(ry * atlasSpec.size),
    nRays: member.nRays,
    maxDist: member.maxDist,
    groundPlane: member.groundPlane ?? null,
    bvhCount,
    geoToBvh,
    tris,
    extraTris,
    charts,
    placed,
    ppm,
    uv2Entry: {
      entityId: member.entityId,
      geomHash: hashAoAtlasGeometry(geos, atlasSpec.size),
      ppm: exactPpm,
      uvArrays: geos.map((e) => {
        const g = e?.geometry || e;
        return new Float32Array(g.attributes.aAoUv.array);
      }),
    },
    geos,
    metaBase: {
      id: member.entityId,
      subRect: member.subRect,
      size: packSize,
      nRays: member.nRays,
      maxDist: member.maxDist,
      gutterPx: member.gutterPx,
      groundPlane: member.groundPlane ?? null,
      charts: charts.length,
      tris: tris.length,
      cmPerPx,
      geomHash,
      paramsHash: computeMemberParamsHash(atlasSpec, member),
    },
  };
}

function buildRustAtlasMeta(atlasSpec, preparedAtlas, reportAtlas) {
  let [totalCharts, totalTris, totalActivePx, totalSlotPx] = [0, 0, 0, 0];
  const memberMetas = preparedAtlas.members.map((pm, idx) => {
    const activePixels = reportAtlas.members[idx]?.activePixels || 0;
    const ps = pm.packSize;
    totalCharts += pm.metaBase.charts;
    totalTris += pm.metaBase.tris;
    totalActivePx += activePixels;
    totalSlotPx += ps * ps;
    return {
      ...pm.metaBase,
      fillPct: +((activePixels / (ps * ps)) * 100).toFixed(1),
    };
  });
  const avgCmPerPx = +(memberMetas.reduce((s, m) => s + m.cmPerPx, 0) / memberMetas.length).toFixed(1);
  const outPath = path.join(OUT_DIR, reportAtlas.file);
  const meta = {
    id: atlasSpec.id,
    file: `${atlasSpec.id}_ao.webp`,
    sector: atlasSpec.sector,
    size: atlasSpec.size,
    mipmaps: atlasSpec.mipmaps,
    mipLevels: atlasSpec.mipmaps ? BAKED_AO_MIP_LEVELS : 1,
    charts: totalCharts,
    tris: totalTris,
    cmPerPx: avgCmPerPx,
    fillPct: +((totalActivePx / Math.max(1, totalSlotPx)) * 100).toFixed(1),
    vramR8KB: +(computeVramR8Bytes(atlasSpec.size, atlasSpec.mipmaps) / 1024).toFixed(1),
    geomHash: computeAtlasGeomHash(memberMetas.map((m) => m.geomHash)),
    paramsHash: computeAtlasParamsHash(atlasSpec),
    members: memberMetas,
  };
  if (RAW_ONLY) {
    meta.rawSha256 = sha256File(outPath);
  } else {
    meta.webpKB = +(fs.statSync(outPath).size / 1024).toFixed(1);
    meta.webpSha256 = sha256File(outPath);
  }
  return meta;
}

function runRustBake(binPath, specIndices, mats, explicitJobs) {
  const t0 = performance.now();
  const preparedAtlases = specIndices.map((idx) => {
    const atlasSpec = AO_ATLAS_SPECS[idx];
    return {
      atlasSpec,
      id: atlasSpec.id,
      size: atlasSpec.size,
      members: atlasSpec.members.map((m) => prepareRustMemberJob(atlasSpec, m, mats)),
    };
  });
  const payload = encodeIbaoBatch(preparedAtlases, AO_BAKE_DEFAULTS, { rawOnly: RAW_ONLY });
  const args = ['--in=-', `--out-dir=${OUT_DIR}`, RAW_ONLY ? '--raw' : '--webp'];
  if (explicitJobs !== null) args.push(`--jobs=${explicitJobs}`);
  const stdout = execFileSync(binPath, args, {
    input: payload,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const report = JSON.parse(stdout.trim());
  const perAtlasMs = +((performance.now() - t0) / Math.max(1, specIndices.length)).toFixed(1);
  const rows = preparedAtlases.map((pa, idx) => ({
    ...buildRustAtlasMeta(pa.atlasSpec, pa, report.atlases[idx]),
    bakeMs: perAtlasMs,
  }));
  const uv2Entries = preparedAtlases.flatMap((pa) => pa.members.map((pm) => pm.uv2Entry));
  const bentEntries = preparedAtlases.flatMap((pa, aIdx) =>
    pa.members.map((pm, mIdx) => buildBentEntryFromReport(pm, report.atlases[aIdx]?.members[mIdx]))
  );
  return { rows, jobsUsed: report.jobs, uv2Entries, bentEntries };
}

function buildBentEntryFromReport(pm, mReport) {
  const bentArrays = pm.geos.map((e) => {
    const g = e?.geometry || e;
    const norm = g?.attributes?.normal;
    const count = g?.attributes?.position?.count || 0;
    const arr = new Int16Array(count * 2);
    if (norm) {
      const na = norm.array;
      for (let i = 0; i < count; i++) {
        encodeOctahedralI16(na[i * 3], na[i * 3 + 1], na[i * 3 + 2], arr, i * 2);
      }
    }
    return arr;
  });
  if (mReport?.bentOctB64) {
    const raw = Buffer.from(mReport.bentOctB64, 'base64');
    const src = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1);
    for (let ti = 0; ti < pm.tris.length; ti++) {
      const tri = pm.tris[ti];
      const dst = bentArrays[tri.gi];
      if (!dst) continue;
      for (let k = 0; k < 3; k++) {
        const si = (ti * 3 + k) * 2;
        const di = (tri.vi + k) * 2;
        dst[di] = src[si];
        dst[di + 1] = src[si + 1];
      }
    }
  }
  return {
    entityId: pm.entityId,
    geomHash: pm.uv2Entry.geomHash,
    bentArrays,
  };
}

function verifyAtlasEntry(atlasSpec, manifest, mats) {
  const entry = manifest.atlases?.find((a) => a.id === atlasSpec.id);
  const filePath = path.join(OUT_DIR, `${atlasSpec.id}_ao.webp`);
  if (!entry || !fs.existsSync(filePath)) return `Missing baked AO atlas for ${atlasSpec.id}`;
  const memberHashes = [];
  for (const member of atlasSpec.members) {
    const geos = member.buildGeos(mats);
    const extra = member.buildOccluders?.(mats) || [];
    const expectedGeom = hashAoAtlasGeometry([...geos, ...extra], atlasSpec.size);
    const expectedParams = computeMemberParamsHash(atlasSpec, member);
    memberHashes.push(expectedGeom);
    const mEntry = entry.members?.find((m) => m.id === member.entityId);
    if (!mEntry) return `Missing member '${member.entityId}' in manifest entry '${atlasSpec.id}'`;
    if (mEntry.geomHash !== expectedGeom) {
      return `Geometry drift on ${atlasSpec.id}/${member.entityId}: manifest=${mEntry.geomHash}, live=${expectedGeom}`;
    }
    if (mEntry.paramsHash !== expectedParams) {
      return `Params drift on ${atlasSpec.id}/${member.entityId}: manifest=${mEntry.paramsHash}, live=${expectedParams}`;
    }
  }
  const expectedAtlasGeom = computeAtlasGeomHash(memberHashes);
  const expectedAtlasParams = computeAtlasParamsHash(atlasSpec);
  if (entry.geomHash !== expectedAtlasGeom || entry.size !== atlasSpec.size) {
    return `Atlas geometry/size drift on ${atlasSpec.id}: manifest=${entry.geomHash}/${entry.size}, live=${expectedAtlasGeom}/${atlasSpec.size}`;
  }
  if (entry.paramsHash !== expectedAtlasParams) {
    return `Atlas params drift on ${atlasSpec.id}: manifest=${entry.paramsHash}, live=${expectedAtlasParams}`;
  }
  const actualSha = sha256File(filePath);
  if (entry.webpSha256 !== actualSha) {
    return `WebP content checksum drift on ${atlasSpec.id}: manifest=${entry.webpSha256}, disk=${actualSha}`;
  }
  return null;
}

function bakeAndWriteSpec(atlasSpec, mats) {
  if (!RAW_ONLY) {
    throw new Error('[ao:bake] WebP encoding requires ib-ao-baker binary (Pillow removed)');
  }
  const { bytes, meta } = bakeAtlasSpec(atlasSpec, mats);
  const rawPath = path.join(OUT_DIR, `${atlasSpec.id}_ao.raw`);
  fs.writeFileSync(rawPath, Buffer.from(bytes));
  meta.rawSha256 = sha256File(rawPath);
  return meta;
}

function resolveSelectedIndices() {
  const onlyArg = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
  if (!onlyArg) return AO_ATLAS_SPECS.map((_, idx) => idx);
  const wanted = new Set(
    onlyArg
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const indices = AO_ATLAS_SPECS.map((s, idx) => (wanted.has(s.id) ? idx : -1)).filter((i) => i >= 0);
  if (indices.length !== wanted.size) throw new Error(`[ao:bake] Unknown spec id in --only=${onlyArg}`);
  return indices;
}

function parseExplicitJobs() {
  const arg = process.argv.find((a) => a.startsWith('--jobs='));
  const rawStr = arg ? arg.slice(7) : process.env.AO_BAKE_JOBS;
  if (rawStr === undefined || rawStr === '') return null;
  const raw = Number(rawStr);
  if (!Number.isFinite(raw) || raw < 1) {
    console.warn(`[ao:bake] invalid jobs value "${rawStr}", using default parallelism`);
    return null;
  }
  return Math.floor(raw);
}

function resolveJobCount(taskCount) {
  const explicit = parseExplicitJobs();
  const fallback = os.availableParallelism?.() || os.cpus().length || 1;
  return Math.max(1, Math.min(explicit ?? fallback, taskCount));
}

function runParallelBake(jobs, specIndices) {
  // Schedule 256² atlases before 128² (LPT greedy) so heavy bakes start at t=0 and never tail-block.
  const queue = specIndices
    .map((specIdx, outPos) => ({ specIdx, outPos, weight: AO_ATLAS_SPECS[specIdx].size }))
    .sort((a, b) => b.weight - a.weight);
  const rows = new Array(specIndices.length);
  const scriptUrl = new URL(import.meta.url);
  let cursor = 0;
  let remaining = queue.length;
  let settled = false;

  return new Promise((resolve, reject) => {
    const workers = [];
    const activeSpecByWorker = new Map();
    const shutdown = (err) => {
      if (settled) return;
      settled = true;
      for (const w of workers) w.terminate();
      if (err) reject(err);
      else resolve(rows);
    };
    const assignNext = (w) => {
      if (cursor >= queue.length) return;
      const item = queue[cursor++];
      activeSpecByWorker.set(w, item.specIdx);
      w.postMessage({ specIdx: item.specIdx, outPos: item.outPos });
    };
    for (let i = 0; i < jobs; i++) {
      const w = new Worker(scriptUrl, { workerData: { outDir: OUT_DIR, rawOnly: RAW_ONLY } });
      workers.push(w);
      w.on('message', ({ outPos, meta }) => {
        activeSpecByWorker.delete(w);
        rows[outPos] = meta;
        if (--remaining === 0) shutdown(null);
        else assignNext(w);
      });
      w.on('error', shutdown);
      w.on('exit', (code) => {
        if (!settled && remaining > 0) {
          const idx = activeSpecByWorker.get(w);
          const id = idx !== undefined ? AO_ATLAS_SPECS[idx]?.id : 'idle';
          shutdown(new Error(`[ao:bake] worker exited prematurely (code=${code}, spec=${id})`));
        }
      });
      assignNext(w);
    }
  });
}

function buildUv2Entries(mats) {
  const entries = [];
  for (const spec of AO_ATLAS_SPECS) {
    for (const member of spec.members) {
      const geos = member.buildGeos(mats);
      const res = unwrapAoAtlasGeometries(geos, {
        size: spec.size,
        gutterPx: member.gutterPx,
        subRect: member.subRect,
        skipUv2Cache: true,
      });
      const uvArrays = geos.map((e) => {
        const g = e?.geometry || e;
        return new Float32Array(g.attributes.aAoUv.array);
      });
      entries.push({
        entityId: member.entityId,
        geomHash: res.geomHash,
        ppm: res.exactPpm,
        uvArrays,
      });
    }
  }
  return entries;
}

function buildAndWriteUv2Binary(mats, prebuiltEntries = null) {
  const entries = prebuiltEntries || buildUv2Entries(mats);
  const buf = encodeAoUv2Binary(entries);
  fs.writeFileSync(UV2_BIN_PATH, Buffer.from(buf));
  return {
    uv2File: UV2_BIN_FILE,
    uv2Bytes: buf.byteLength,
    uv2Sha256: sha256File(UV2_BIN_PATH),
    entries,
  };
}

function verifyUv2Member(decoded, spec, member, mats) {
  const rec = decoded.get(member.entityId);
  if (!rec) return `UV2 binary missing entity '${member.entityId}'`;
  const geos = member.buildGeos(mats);
  const expectedHash = hashAoAtlasGeometry(geos, spec.size);
  if (rec.geomHash !== expectedHash) {
    return `UV2 binary geometry drift on ${member.entityId}: bin=${rec.geomHash}, live=${expectedHash}`;
  }
  if (rec.vertCounts.length !== geos.length) {
    return `UV2 binary geo count drift on ${member.entityId}: bin=${rec.vertCounts.length}, live=${geos.length}`;
  }
  for (let i = 0; i < geos.length; i++) {
    const g = geos[i]?.geometry || geos[i];
    const vc = g?.attributes?.position?.count || 0;
    if (rec.vertCounts[i] !== vc) {
      return `UV2 binary vertex count drift on ${member.entityId}[${i}]: bin=${rec.vertCounts[i]}, live=${vc}`;
    }
  }
  const layoutHint = AO_ENTITY_LAYOUT[member.entityId]?.hintPpm;
  if (Number.isFinite(layoutHint) && Math.abs(layoutHint - rec.ppm) > 1e-4) {
    return `AO_ENTITY_LAYOUT hintPpm drift on ${member.entityId}: layout=${layoutHint}, bin=${rec.ppm}`;
  }
  return null;
}

function verifyUv2Binary(manifest, mats) {
  if (!fs.existsSync(UV2_BIN_PATH)) return `Missing precomputed UV2 binary ${UV2_BIN_FILE}`;
  const actualSha = sha256File(UV2_BIN_PATH);
  if (manifest.uv2Sha256 !== actualSha) {
    return `UV2 binary checksum drift: manifest=${manifest.uv2Sha256}, disk=${actualSha}`;
  }
  const decoded = decodeAoUv2Binary(fs.readFileSync(UV2_BIN_PATH));
  if (decoded.size !== ENTITY_BAKE_LIST.length) {
    return `UV2 binary entity count drift: bin=${decoded.size}, live=${ENTITY_BAKE_LIST.length}`;
  }
  for (const spec of AO_ATLAS_SPECS) {
    for (const member of spec.members) {
      const err = verifyUv2Member(decoded, spec, member, mats);
      if (err) return err;
    }
  }
  return null;
}

function buildAndWriteBentBinary(entries) {
  const buf = encodeAoBentBinary(entries);
  fs.writeFileSync(BENT_BIN_PATH, Buffer.from(buf));
  return {
    bentFile: BENT_BIN_FILE,
    bentBytes: buf.byteLength,
    bentSha256: sha256File(BENT_BIN_PATH),
    entries,
  };
}

function verifyBentMember(decoded, spec, member, mats) {
  const rec = decoded.get(member.entityId);
  if (!rec) return `Bent binary missing entity '${member.entityId}'`;
  const geos = member.buildGeos(mats);
  const expectedHash = hashAoAtlasGeometry(geos, spec.size);
  if (rec.geomHash !== expectedHash) {
    return `Bent binary geometry drift on ${member.entityId}: bin=${rec.geomHash}, live=${expectedHash}`;
  }
  if (rec.vertCounts.length !== geos.length) {
    return `Bent binary geo count drift on ${member.entityId}: bin=${rec.vertCounts.length}, live=${geos.length}`;
  }
  for (let i = 0; i < geos.length; i++) {
    const g = geos[i]?.geometry || geos[i];
    const vc = g?.attributes?.position?.count || 0;
    if (rec.vertCounts[i] !== vc) {
      return `Bent binary vertex count drift on ${member.entityId}[${i}]: bin=${rec.vertCounts[i]}, live=${vc}`;
    }
  }
  return null;
}

function verifyBentBinary(manifest, mats) {
  if (!fs.existsSync(BENT_BIN_PATH)) return `Missing precomputed Bent binary ${BENT_BIN_FILE}`;
  const actualSha = sha256File(BENT_BIN_PATH);
  if (manifest.bentSha256 !== actualSha) {
    return `Bent binary checksum drift: manifest=${manifest.bentSha256}, disk=${actualSha}`;
  }
  const decoded = decodeAoBentBinary(fs.readFileSync(BENT_BIN_PATH));
  if (decoded.size !== ENTITY_BAKE_LIST.length) {
    return `Bent binary entity count drift: bin=${decoded.size}, live=${ENTITY_BAKE_LIST.length}`;
  }
  for (const spec of AO_ATLAS_SPECS) {
    for (const member of spec.members) {
      const err = verifyBentMember(decoded, spec, member, mats);
      if (err) return err;
    }
  }
  return null;
}

function runCheckMode(mats) {
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error('[ao:bake:check] Missing assets/ao/manifest.json — run `task ao:bake`');
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  if (manifest.pipelineVersion !== BAKE_PIPELINE_VERSION) {
    console.error(
      `[ao:bake:check] Pipeline version drift: manifest=${manifest.pipelineVersion}, live=${BAKE_PIPELINE_VERSION} — run \`task ao:bake\``
    );
    process.exit(1);
  }
  if ((manifest.atlases?.length || 0) !== AO_ATLAS_SPECS.length) {
    console.error(
      `[ao:bake:check] Atlas count drift: manifest=${manifest.atlases?.length || 0}, live=${AO_ATLAS_SPECS.length} — run \`task ao:bake\``
    );
    process.exit(1);
  }
  const expectedFiles = new Set(AO_ATLAS_SPECS.map((s) => `${s.id}_ao.webp`));
  const orphanWebps = fs.readdirSync(OUT_DIR).filter((f) => f.endsWith('_ao.webp') && !expectedFiles.has(f));
  if (orphanWebps.length) {
    console.error(`[ao:bake:check] Orphan WebP atlas(es) on disk: ${orphanWebps.join(', ')}`);
    process.exit(1);
  }
  for (const spec of AO_ATLAS_SPECS) {
    const err = verifyAtlasEntry(spec, manifest, mats);
    if (err) {
      console.error(`[ao:bake:check] ${err} — run \`task ao:bake\``);
      process.exit(1);
    }
  }
  const uv2Err = verifyUv2Binary(manifest, mats);
  if (uv2Err) {
    console.error(`[ao:bake:check] ${uv2Err} — run \`task ao:bake\``);
    process.exit(1);
  }
  const bentErr = verifyBentBinary(manifest, mats);
  if (bentErr) {
    console.error(`[ao:bake:check] ${bentErr} — run \`task ao:bake\``);
    process.exit(1);
  }
  console.log(
    `[ao:bake:check] OK (${AO_ATLAS_SPECS.length} atlases / ${ENTITY_BAKE_LIST.length} entities + ${UV2_BIN_FILE} + ${BENT_BIN_FILE} verified, pipeline v${BAKE_PIPELINE_VERSION}, 0 drift/orphans)`
  );
}

function runUv2OnlyMode() {
  const t0 = performance.now();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  const uv2 = buildAndWriteUv2Binary(mats);
  if (fs.existsSync(MANIFEST_PATH)) {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    manifest.uv2File = uv2.uv2File;
    manifest.uv2Bytes = uv2.uv2Bytes;
    manifest.uv2Sha256 = uv2.uv2Sha256;
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n');
  }
  console.log(
    `Baked ${UV2_BIN_FILE} (${uv2.entries.length} entities, ${(uv2.uv2Bytes / 1024).toFixed(1)} KB) in ${(performance.now() - t0).toFixed(1)}ms`
  );
  if (process.argv.includes('--print-ppm')) {
    for (const e of uv2.entries) console.log(`  '${e.entityId}': ${e.ppm},`);
  }
}

async function executeBakeAtlases(specIndices, explicitJobs) {
  const rustBin = resolveIbAoBakerBinary({
    allowAutoBuild: !RAW_ONLY || process.env.IB_AO_BAKER_AUTO_BUILD === '1',
  });
  if (rustBin) {
    const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
    const res = runRustBake(rustBin, specIndices, mats, explicitJobs);
    return {
      rows: res.rows,
      jobs: res.jobsUsed,
      prebuiltUv2: specIndices.length === AO_ATLAS_SPECS.length ? res.uv2Entries : null,
      prebuiltBent: specIndices.length === AO_ATLAS_SPECS.length ? res.bentEntries : null,
    };
  }
  if (!RAW_ONLY) {
    throw new Error('[ao:bake] ib-ao-baker binary unavailable; run `task tools:ao-baker:build`');
  }
  const jobs = resolveJobCount(specIndices.length);
  const rows =
    jobs <= 1
      ? specIndices.map((idx) =>
          bakeAndWriteSpec(AO_ATLAS_SPECS[idx], createMaterialLibrary(createNullTextures(), { value: 0 }))
        )
      : await runParallelBake(jobs, specIndices);
  return { rows, jobs, prebuiltUv2: null };
}

async function main() {
  if (process.argv.includes('--check')) {
    runCheckMode(createMaterialLibrary(createNullTextures(), { value: 0 }));
    return;
  }
  if (process.argv.includes('--uv2-only')) {
    runUv2OnlyMode();
    return;
  }
  const tStart = performance.now();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const specIndices = resolveSelectedIndices();
  const { rows, jobs, prebuiltUv2, prebuiltBent } = await executeBakeAtlases(specIndices, parseExplicitJobs());
  const uv2 = buildAndWriteUv2Binary(createMaterialLibrary(createNullTextures(), { value: 0 }), prebuiltUv2);
  const bent = prebuiltBent ? buildAndWriteBentBinary(prebuiltBent) : null;
  const manifestAtlases = rows.map(({ bakeMs: _ms, ...rest }) => rest);
  const manifestPayload = {
    version: 1,
    pipelineVersion: BAKE_PIPELINE_VERSION,
    uv2File: uv2.uv2File,
    uv2Bytes: uv2.uv2Bytes,
    uv2Sha256: uv2.uv2Sha256,
    ...(bent
      ? {
          bentFile: bent.bentFile,
          bentBytes: bent.bentBytes,
          bentSha256: bent.bentSha256,
        }
      : {}),
    atlases: manifestAtlases,
  };
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifestPayload, null, 2) + '\n');
  const wallSec = ((performance.now() - tStart) / 1000).toFixed(2);
  console.table(rows);
  console.log(
    `Baked ${rows.length} AO atlas(es) -> ${path.relative(REPO_ROOT, OUT_DIR) || OUT_DIR}/ in ${wallSec}s (${jobs} worker${jobs > 1 ? 's' : ''})`
  );
}

if (isMainThread) {
  main();
} else {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  parentPort.on('message', ({ specIdx, outPos }) => {
    parentPort.postMessage({ outPos, meta: bakeAndWriteSpec(AO_ATLAS_SPECS[specIdx], mats) });
  });
}
