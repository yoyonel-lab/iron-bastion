import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { ARENA_CLEAR_HALF_X } from '../core/bossApproach.js';
import { CORRIDOR_MIN_Z, CORRIDOR_SPAN } from '../entities/scenery.js';

export const GI_BIN_MAGIC = 0x49474249; // 'IBGI' LE
export const GI_BIN_VERSION = 2;
export const GI_REGIME_CORRIDOR = 0;
export const GI_REGIME_ARENA = 1;
export const GI_REGIME_NAMES = Object.freeze(['corridor', 'arena']);
export const GI_BIN_HEADER_BYTES = 24;
export const GI_BIN_ENTRY_BYTES = 80;
export const GI_GRID_NX = 5;
export const GI_GRID_NY = 4;
export const GI_GRID_NZ = 32;
export const GI_FACE_COUNT = 6;
export const GI_VOLUME_LAYERS = GI_FACE_COUNT * GI_GRID_NZ; // 192
export const GI_SLICE_LUT_SIZE = 256;
export const GI_SLICE_LUT_U16 = GI_SLICE_LUT_SIZE * 4; // 1024 uint16 (2048 B)
export const GI_VOLUME_U16 = GI_GRID_NX * GI_GRID_NY * GI_VOLUME_LAYERS * 4; // 15360 uint16 (30720 B)
export const GI_SECTOR_VRAM_KIB = ((GI_VOLUME_U16 + GI_SLICE_LUT_U16) * 2) / 1024; // 32 KiB
export const GI_PREBAKED_URL = 'assets/gi/sectors.gi.bin';
const GI_MAX_SECTORS = 64;

/**
 * SSOT offline bake parameters hashed into `computeGiSourceHash` so any radiometric or ray
 * budget change immediately invalidates stale `assets/gi/sectors.gi.bin` in `task gi:bake:check`.
 */
export const GI_BAKE_PARAMS = Object.freeze({
  rays: 64,
  bounceHemiMix: 0.35,
  bounceGiMix: 0.65,
  surfaceBounceScale: 0.55,
  emissiveMaxDist: 34.0,
  emissiveNeeMaxSolidAngle: 0.65,
  // Intentional artistic boost (+120%) for compact HDR beacons via deterministic BVH-shadowed NEE
  emissiveNeeGain: 2.2,
  // Primary rays intersect solid occluders only; HDR emissives enter exclusively via NEE (no double-count fireflies)
  primarySolidOnly: true,
});

/** Validated curvilinear 5×4×32 placement profiles (`C8`) per portal class. */
export const SECTOR_GI_PROFILES = Object.freeze({
  oilrig: Object.freeze({
    outerMult: 1.48,
    capHalfW: 24.0,
    axisFollow: 0.5,
    y0: 4.5,
    y1Frac: 0.58,
    underDeckMargin: 1.4,
    yTop: 20.5,
    zCfg: Object.freeze({ baseW: 0.55, edgeSig: 4.8, edgeAmp: 9.5, midAmp: 2.8, maxW: 9.0 }),
  }),
  bridge: Object.freeze({
    outerMult: 1.38,
    capHalfW: 24.5,
    axisFollow: 1.0,
    y0: 4.5,
    y1Frac: 0.58,
    underDeckMargin: 2.0,
    yTop: 18.5,
    zCfg: Object.freeze({ baseW: 0.18, edgeSig: 3.2, edgeAmp: 6.5, midAmp: 2.8, maxW: 9.0 }),
  }),
  junglearch: Object.freeze({
    outerMult: 1.32,
    capHalfW: 22.0,
    axisFollow: 1.0,
    y0: 4.5,
    y1Frac: 0.65,
    underDeckMargin: 1.4,
    yTop: 18.5,
    zCfg: Object.freeze({ baseW: 0.55, edgeSig: 3.2, edgeAmp: 6.5, midAmp: 2.8, maxW: 9.0 }),
  }),
});

export const LEVEL_GI_PROFILE_KEYS = Object.freeze({
  1: 'oilrig',
  2: 'bridge',
  3: 'junglearch',
});

/** Resolves the SSOT curvilinear probe profile for a sector level (even when arena has 0 portals). */
export function getGiProfileForLevel(level) {
  return SECTOR_GI_PROFILES[LEVEL_GI_PROFILE_KEYS[level] || 'bridge'];
}

/** Normalizes a GI regime identifier (`0 | 'corridor'` -> `0`, `1 | 'arena'` -> `1`). */
export function normalizeGiRegimeId(regime) {
  return regime === GI_REGIME_ARENA || regime === 'arena' ? GI_REGIME_ARENA : GI_REGIME_CORRIDOR;
}

/** Builds a stable map key for `(level, regime)` prebaked GI variants. */
export function giRegimeKey(level, regime = 'corridor') {
  return `${level}:${GI_REGIME_NAMES[normalizeGiRegimeId(regime)]}`;
}

function fnvMixInt(h, v) {
  let x = (h ^ (v | 0)) >>> 0;
  x = Math.imul(x, 16777619) >>> 0;
  return x;
}

function fnvMixStr(h, s) {
  let x = h;
  for (let i = 0; i < s.length; i++) x = fnvMixInt(x, s.charCodeAt(i));
  return x;
}

function fnvMixNum(h, v) {
  return fnvMixInt(h, Math.round(Number(v) * 1000));
}

function mixBakeConfigHash(h, bakeParams, profiles) {
  let x = fnvMixInt(h, bakeParams.rays);
  x = fnvMixNum(x, bakeParams.bounceHemiMix);
  x = fnvMixNum(x, bakeParams.bounceGiMix);
  x = fnvMixNum(x, bakeParams.surfaceBounceScale);
  x = fnvMixNum(x, bakeParams.emissiveMaxDist);
  x = fnvMixNum(x, bakeParams.emissiveNeeMaxSolidAngle);
  x = fnvMixNum(x, bakeParams.emissiveNeeGain);
  x = fnvMixInt(x, bakeParams.primarySolidOnly ? 1 : 0);
  for (const key of Object.keys(profiles).sort()) {
    const p = profiles[key];
    x = fnvMixStr(x, key);
    x = fnvMixNum(x, p.outerMult);
    x = fnvMixNum(x, p.capHalfW);
    x = fnvMixNum(x, p.axisFollow);
    x = fnvMixNum(x, p.y0);
    x = fnvMixNum(x, p.y1Frac);
    x = fnvMixNum(x, p.underDeckMargin);
    x = fnvMixNum(x, p.yTop);
    const zc = p.zCfg || {};
    x = fnvMixNum(x, zc.baseW ?? 0);
    x = fnvMixNum(x, zc.edgeSig ?? 0);
    x = fnvMixNum(x, zc.edgeAmp ?? 0);
    x = fnvMixNum(x, zc.midAmp ?? 0);
    x = fnvMixNum(x, zc.maxW ?? 0);
  }
  return x >>> 0;
}

function computePayloadFnv1a(u8, startOffset = GI_BIN_HEADER_BYTES) {
  let h = 2166136261 >>> 0;
  for (let i = startOffset; i < u8.length; i++) {
    h = Math.imul((h ^ u8[i]) >>> 0, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * Computes a deterministic FNV-1a 32-bit fingerprint of canonical scenery slot placements,
 * curvilinear placement profiles, and offline bake parameters so `task gi:bake:check` & unit tests
 * detect stale `assets/gi/sectors.gi.bin` immediately on either geometry or baker changes.
 */
export function computeGiSourceHash(sectorSpecs, bakeParams = GI_BAKE_PARAMS, profiles = SECTOR_GI_PROFILES) {
  let h = 2166136261 >>> 0;
  h = fnvMixInt(h, GI_BIN_VERSION);
  h = fnvMixNum(h, ARENA_CLEAR_HALF_X);
  h = mixBakeConfigHash(h, bakeParams, profiles);
  for (const spec of sectorSpecs) {
    h = fnvMixInt(h, spec.level);
    h = fnvMixInt(h, Math.round((spec.floorY || 0) * 100));
    const list = spec.sceneryList || [];
    h = fnvMixInt(h, list.length);
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s || s.kind === 'waterfall') continue;
      h = fnvMixStr(h, String(s.kind || ''));
      const p = s.currPos || s.mesh?.position;
      if (p) {
        h = fnvMixInt(h, Math.round(p.x * 100));
        h = fnvMixInt(h, Math.round((p.y - (spec.floorY || 0)) * 100));
        h = fnvMixInt(h, Math.round(p.z * 100));
      }
    }
  }
  return h >>> 0;
}

/** Packs `5×4×32` 6-face Ambient Cubes (`Float32Array`) into `5×4×192 RGBA16F` half-float `Uint16Array`. */
export function packGiVolumeHalfFloat(cubes) {
  const out = new Uint16Array(GI_VOLUME_U16);
  const oneHalf = THREE.DataUtils.toHalfFloat(1.0);
  for (let face = 0; face < GI_FACE_COUNT; face++) {
    for (let iz = 0; iz < GI_GRID_NZ; iz++) {
      const layer = face * GI_GRID_NZ + iz;
      for (let iy = 0; iy < GI_GRID_NY; iy++) {
        for (let ix = 0; ix < GI_GRID_NX; ix++) {
          const pi = (iz * GI_GRID_NX + ix) * GI_GRID_NY + iy;
          const src = pi * 18 + face * 3;
          const dst = ((layer * GI_GRID_NY + iy) * GI_GRID_NX + ix) * 4;
          out[dst] = THREE.DataUtils.toHalfFloat(clamp(cubes[src], 0, 65000));
          out[dst + 1] = THREE.DataUtils.toHalfFloat(clamp(cubes[src + 1], 0, 65000));
          out[dst + 2] = THREE.DataUtils.toHalfFloat(clamp(cubes[src + 2], 0, 65000));
          out[dst + 3] = oneHalf;
        }
      }
    }
  }
  return out;
}

/** Unpacks a `5×4×192 RGBA16F` half-float `Uint16Array` back into `640 × 18` `Float32Array` Ambient Cubes. */
export function unpackGiVolumeHalfFloatToCubes(volHalf) {
  const out = new Float32Array(GI_GRID_NX * GI_GRID_NY * GI_GRID_NZ * GI_FACE_COUNT * 3);
  if (!volHalf) return out;
  for (let face = 0; face < GI_FACE_COUNT; face++) {
    for (let iz = 0; iz < GI_GRID_NZ; iz++) {
      const layer = face * GI_GRID_NZ + iz;
      for (let iy = 0; iy < GI_GRID_NY; iy++) {
        for (let ix = 0; ix < GI_GRID_NX; ix++) {
          const pi = (iz * GI_GRID_NX + ix) * GI_GRID_NY + iy;
          const dst = pi * 18 + face * 3;
          const src = ((layer * GI_GRID_NY + iy) * GI_GRID_NX + ix) * 4;
          out[dst] = THREE.DataUtils.fromHalfFloat(volHalf[src]);
          out[dst + 1] = THREE.DataUtils.fromHalfFloat(volHalf[src + 1]);
          out[dst + 2] = THREE.DataUtils.fromHalfFloat(volHalf[src + 2]);
        }
      }
    }
  }
  return out;
}

/** Packs `256×1 RGBA` `uGiSliceLut` (`Float32Array`) into `RGBA16F` half-float `Uint16Array`. */
export function packGiSliceLutHalfFloat(sliceLutData) {
  const out = new Uint16Array(GI_SLICE_LUT_U16);
  for (let i = 0; i < out.length; i++) {
    out[i] = THREE.DataUtils.toHalfFloat(clamp(sliceLutData[i], -65000, 65000));
  }
  return out;
}

/**
 * Encodes prebaked sectors (1-bounce + 2-bounce `RGBA16F` volumes + `uGiSliceLut` + profiles +
 * canonical phase anchor coordinates) into a zero-copy GPU-ready `IBGI` v1 binary buffer.
 */
export function encodePrebakedGiBinary(sectors, sourceHash = 0) {
  const count = sectors.length;
  const lutBytes = GI_SLICE_LUT_U16 * 2;
  const volBytes = GI_VOLUME_U16 * 2;
  const perSectorBytes = lutBytes + volBytes * 2;
  const headerAndTable = GI_BIN_HEADER_BYTES + count * GI_BIN_ENTRY_BYTES;
  const totalBytes = headerAndTable + count * perSectorBytes;

  const buf = new ArrayBuffer(totalBytes);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);

  dv.setUint32(0, GI_BIN_MAGIC, true);
  dv.setUint32(4, GI_BIN_VERSION, true);
  dv.setUint32(8, count, true);
  dv.setUint32(12, 2, true); // 1-bounce + 2-bounce
  dv.setUint32(16, 0, true);
  dv.setUint32(20, sourceHash >>> 0, true);

  let dataCursor = headerAndTable;
  for (let i = 0; i < count; i++) {
    const s = sectors[i];
    const base = GI_BIN_HEADER_BYTES + i * GI_BIN_ENTRY_BYTES;
    const lutOff = dataCursor;
    const v1Off = lutOff + lutBytes;
    const v2Off = v1Off + volBytes;
    dataCursor = v2Off + volBytes;

    dv.setUint32(base + 0, s.level >>> 0, true);
    dv.setFloat32(base + 4, s.floorY || 0, true);
    dv.setFloat32(base + 8, s.profile.y0, true);
    dv.setFloat32(base + 12, s.profile.y1Frac, true);
    dv.setFloat32(base + 16, s.profile.underDeckMargin, true);
    dv.setFloat32(base + 20, s.profile.yTop, true);
    dv.setFloat32(base + 24, s.bakedAnchorZ || 0, true);
    dv.setFloat32(base + 28, s.bakedAnchorAltZ || 0, true);
    dv.setUint32(base + 32, s.stats.probeCount >>> 0, true);
    dv.setUint32(base + 36, s.stats.relocatedCount >>> 0, true);
    dv.setUint32(base + 40, s.stats.backfaceBadCount >>> 0, true);
    dv.setUint32(base + 44, s.stats.solidTriCount >>> 0, true);
    dv.setUint32(base + 48, s.stats.emissiveEmitterCount >>> 0, true);
    dv.setUint32(base + 52, lutOff >>> 0, true);
    dv.setUint32(base + 56, v1Off >>> 0, true);
    dv.setUint32(base + 60, v2Off >>> 0, true);
    dv.setUint32(base + 64, normalizeGiRegimeId(s.regime) >>> 0, true);

    u8.set(new Uint8Array(s.sliceLutHalf.buffer, s.sliceLutHalf.byteOffset, lutBytes), lutOff);
    u8.set(new Uint8Array(s.vol1bHalf.buffer, s.vol1bHalf.byteOffset, volBytes), v1Off);
    u8.set(new Uint8Array(s.vol2bHalf.buffer, s.vol2bHalf.byteOffset, volBytes), v2Off);
  }
  dv.setUint32(16, computePayloadFnv1a(u8, GI_BIN_HEADER_BYTES), true);
  return u8;
}

function validateIbgiSliceBounds(off, byteLen, totalLen, headerAndTable, label) {
  if ((off & 1) !== 0 || off < headerAndTable || off + byteLen > totalLen) {
    throw new Error(`Invalid IBGI ${label} slice bounds: offset=${off} len=${byteLen} total=${totalLen}`);
  }
}

function parseIbgiSectorEntry(dv, buf, byteOffset, byteLength, headerAndTable, index) {
  const base = GI_BIN_HEADER_BYTES + index * GI_BIN_ENTRY_BYTES;
  const level = dv.getUint32(base + 0, true);
  const lutOff = dv.getUint32(base + 52, true);
  const v1Off = dv.getUint32(base + 56, true);
  const v2Off = dv.getUint32(base + 60, true);
  const regimeId = normalizeGiRegimeId(dv.getUint32(base + 64, true));
  validateIbgiSliceBounds(lutOff, GI_SLICE_LUT_U16 * 2, byteLength, headerAndTable, 'lut');
  validateIbgiSliceBounds(v1Off, GI_VOLUME_U16 * 2, byteLength, headerAndTable, 'vol1b');
  validateIbgiSliceBounds(v2Off, GI_VOLUME_U16 * 2, byteLength, headerAndTable, 'vol2b');
  return {
    level,
    regime: GI_REGIME_NAMES[regimeId],
    floorY: dv.getFloat32(base + 4, true),
    profile: {
      y0: dv.getFloat32(base + 8, true),
      y1Frac: dv.getFloat32(base + 12, true),
      underDeckMargin: dv.getFloat32(base + 16, true),
      yTop: dv.getFloat32(base + 20, true),
    },
    bakedAnchorZ: dv.getFloat32(base + 24, true),
    bakedAnchorAltZ: dv.getFloat32(base + 28, true),
    stats: {
      probeCount: dv.getUint32(base + 32, true),
      relocatedCount: dv.getUint32(base + 36, true),
      backfaceBadCount: dv.getUint32(base + 40, true),
      solidTriCount: dv.getUint32(base + 44, true),
      emissiveEmitterCount: dv.getUint32(base + 48, true),
      vramKib: GI_SECTOR_VRAM_KIB,
    },
    sliceLutHalf: new Uint16Array(buf, byteOffset + lutOff, GI_SLICE_LUT_U16),
    vol1bHalf: new Uint16Array(buf, byteOffset + v1Off, GI_VOLUME_U16),
    vol2bHalf: new Uint16Array(buf, byteOffset + v2Off, GI_VOLUME_U16),
  };
}

function validateIbgiHeaderAndChecksum(dv, buf, byteOffset, byteLength) {
  const magic = dv.getUint32(0, true);
  const version = dv.getUint32(4, true);
  if (magic !== GI_BIN_MAGIC || version !== GI_BIN_VERSION) {
    throw new Error(`Invalid IBGI header: magic=0x${magic.toString(16)} version=${version}`);
  }
  const count = dv.getUint32(8, true);
  const headerAndTable = GI_BIN_HEADER_BYTES + count * GI_BIN_ENTRY_BYTES;
  if (count === 0 || count > GI_MAX_SECTORS || headerAndTable > byteLength) {
    throw new Error(`Invalid IBGI sector table: count=${count} total=${byteLength}`);
  }
  const storedChecksum = dv.getUint32(16, true);
  if (storedChecksum !== 0) {
    const actualChecksum = computePayloadFnv1a(new Uint8Array(buf, byteOffset, byteLength), GI_BIN_HEADER_BYTES);
    if (actualChecksum !== storedChecksum) {
      throw new Error(
        `Invalid IBGI payload checksum: expected=0x${storedChecksum.toString(16)} actual=0x${actualChecksum.toString(16)}`
      );
    }
  }
  return { version, count, headerAndTable, sourceHash: dv.getUint32(20, true) };
}

/** Parses an `IBGI` v2 `ArrayBuffer` into zero-copy `Uint16Array` GPU-ready sector & regime views (<0.2 ms). */
export function parsePrebakedGiBinary(input) {
  const buf = input instanceof ArrayBuffer ? input : input?.buffer;
  const byteOffset = input instanceof ArrayBuffer ? 0 : input?.byteOffset || 0;
  const byteLength = input instanceof ArrayBuffer ? input.byteLength : input?.byteLength || 0;
  if (!buf || byteLength < GI_BIN_HEADER_BYTES) {
    throw new Error('Invalid IBGI binary: buffer too small');
  }
  const dv = new DataView(buf, byteOffset, byteLength);
  const { version, count, headerAndTable, sourceHash } = validateIbgiHeaderAndChecksum(
    dv,
    buf,
    byteOffset,
    byteLength
  );
  const sectors = new Map();
  const variants = new Map();

  for (let i = 0; i < count; i++) {
    const entry = parseIbgiSectorEntry(dv, buf, byteOffset, byteLength, headerAndTable, i);
    variants.set(giRegimeKey(entry.level, entry.regime), entry);
    if (entry.regime === 'corridor' || !sectors.has(entry.level)) {
      sectors.set(entry.level, entry);
    }
  }
  for (const [lvl, corridorEntry] of sectors.entries()) {
    const arenaEntry = variants.get(giRegimeKey(lvl, 'arena')) || null;
    if (arenaEntry && arenaEntry !== corridorEntry) corridorEntry.arena = arenaEntry;
  }
  return { version, sourceHash, byteLength, sectors, variants };
}

/** Wraps canonical Z into `[CORRIDOR_MIN_Z, CORRIDOR_MAX_Z)` (`[-310, +45)`). */
export function wrapCorridorZ(z) {
  return ((((z - CORRIDOR_MIN_Z) % CORRIDOR_SPAN) + CORRIDOR_SPAN) % CORRIDOR_SPAN) + CORRIDOR_MIN_Z;
}

function sampleSliceLutHalf(lutHalf, zCanon) {
  const fBin = clamp((zCanon - CORRIDOR_MIN_Z) / CORRIDOR_SPAN, 0, 0.99999) * GI_SLICE_LUT_SIZE - 0.5;
  const i0 = Math.floor(fBin);
  const frac = fBin - i0;
  const i0w = ((i0 % GI_SLICE_LUT_SIZE) + GI_SLICE_LUT_SIZE) % GI_SLICE_LUT_SIZE;
  const i1w = (i0w + 1) % GI_SLICE_LUT_SIZE;
  const o0 = i0w * 4;
  const o1 = i1w * 4;
  const r0 = THREE.DataUtils.fromHalfFloat(lutHalf[o0]);
  const r1 = THREE.DataUtils.fromHalfFloat(lutHalf[o1]);
  let duZ = r1 - r0;
  if (duZ < -0.5) duZ += 1.0;
  else if (duZ > 0.5) duZ -= 1.0;
  const uZ = (((r0 + duZ * frac) % 1.0) + 1.0) % 1.0;
  const g0 = THREE.DataUtils.fromHalfFloat(lutHalf[o0 + 1]);
  const g1 = THREE.DataUtils.fromHalfFloat(lutHalf[o1 + 1]);
  const b0 = THREE.DataUtils.fromHalfFloat(lutHalf[o0 + 2]);
  const b1 = THREE.DataUtils.fromHalfFloat(lutHalf[o1 + 2]);
  const a0 = THREE.DataUtils.fromHalfFloat(lutHalf[o0 + 3]);
  const a1 = THREE.DataUtils.fromHalfFloat(lutHalf[o1 + 3]);
  return {
    uZ,
    cx: g0 + (g1 - g0) * frac,
    deckY: b0 + (b1 - b0) * frac,
    halfW: a0 + (a1 - a0) * frac,
  };
}

function evalYIndex(yRel, deckY, profile) {
  const y0 = profile.y0;
  const y1 = deckY * profile.y1Frac;
  const y2 = Math.max(y1 + 1.5, deckY - profile.underDeckMargin);
  const y3 = profile.yTop;
  if (yRel <= y0) return 0;
  if (yRel <= y1) return (yRel - y0) / Math.max(y1 - y0, 0.01);
  if (yRel <= y2) return 1 + (yRel - y1) / Math.max(y2 - y1, 0.01);
  if (yRel <= y3) return 2 + (yRel - y2) / Math.max(y3 - y2, 0.01);
  return 3;
}

function sampleVolumeFaceHalf(volHalf, face, iz, fx, fy) {
  const ix0 = Math.min(GI_GRID_NX - 1, Math.floor(fx));
  const ix1 = Math.min(GI_GRID_NX - 1, ix0 + 1);
  const tx = fx - ix0;
  const iy0 = Math.min(GI_GRID_NY - 1, Math.floor(fy));
  const iy1 = Math.min(GI_GRID_NY - 1, iy0 + 1);
  const ty = fy - iy0;
  const layer = face * GI_GRID_NZ + iz;
  const at = (ix, iy) => ((layer * GI_GRID_NY + iy) * GI_GRID_NX + ix) * 4;
  const p00 = at(ix0, iy0);
  const p10 = at(ix1, iy0);
  const p01 = at(ix0, iy1);
  const p11 = at(ix1, iy1);
  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;
  const rgb = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    rgb[c] =
      THREE.DataUtils.fromHalfFloat(volHalf[p00 + c]) * w00 +
      THREE.DataUtils.fromHalfFloat(volHalf[p10 + c]) * w10 +
      THREE.DataUtils.fromHalfFloat(volHalf[p01 + c]) * w01 +
      THREE.DataUtils.fromHalfFloat(volHalf[p11 + c]) * w11;
  }
  return rgb;
}

/**
 * Exact CPU mirror of GLSL `evalPrecomputedGi(worldPos, worldNormal)` reading directly from
 * the GPU-packed half-float `Uint16Array` volume & `uGiSliceLut` (used by `F7` live `ΔE` & tests).
 */
export function evalCpuCurvilinearGiHalf(sectorEntry, bounces, worldPos, worldNormal, scrollZ = 0, floorY = 0) {
  if (!sectorEntry?.sliceLutHalf) return [0, 0, 0];
  const volHalf = bounces >= 2 ? sectorEntry.vol2bHalf : sectorEntry.vol1bHalf;
  if (!volHalf) return [0, 0, 0];
  const zCanon = wrapCorridorZ(worldPos[2] - scrollZ);
  const sl = sampleSliceLutHalf(sectorEntry.sliceLutHalf, zCanon);
  const xNorm = clamp((worldPos[0] - (sl.cx - sl.halfW)) / Math.max(2 * sl.halfW, 1.0), 0, 1);
  const fx = xNorm * (GI_GRID_NX - 1);
  const fy = evalYIndex(worldPos[1] - floorY, sl.deckY, sectorEntry.profile);
  const izF = (((sl.uZ * GI_GRID_NZ - 0.5) % GI_GRID_NZ) + GI_GRID_NZ) % GI_GRID_NZ;
  const iz0 = Math.floor(izF) & (GI_GRID_NZ - 1);
  const iz1 = (iz0 + 1) & (GI_GRID_NZ - 1);
  const fz = izF - Math.floor(izF);

  const len = Math.hypot(worldNormal[0], worldNormal[1], worldNormal[2]) || 1;
  const nx = worldNormal[0] / len;
  const ny = worldNormal[1] / len;
  const nz = worldNormal[2] / len;
  const faces = [
    [nx >= 0 ? 0 : 1, nx * nx],
    [ny >= 0 ? 2 : 3, ny * ny],
    [nz >= 0 ? 4 : 5, nz * nz],
  ];

  const out = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const [face, w] = faces[k];
    if (w <= 1e-6) continue;
    const c0 = sampleVolumeFaceHalf(volHalf, face, iz0, fx, fy);
    const c1 = sampleVolumeFaceHalf(volHalf, face, iz1, fx, fy);
    out[0] += (c0[0] + (c1[0] - c0[0]) * fz) * w;
    out[1] += (c0[1] + (c1[1] - c0[1]) * fz) * w;
    out[2] += (c0[2] + (c1[2] - c0[2]) * fz) * w;
  }
  return out;
}
