// @ts-check
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { ARENA_CLEAR_HALF_X } from '../core/bossApproach.js';
import { CORRIDOR_MIN_Z, CORRIDOR_SPAN } from '../core/worldSpecs.js';

export const GI_BIN_MAGIC = 0x49474249;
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
export const GI_VOLUME_LAYERS = GI_FACE_COUNT * GI_GRID_NZ;
export const GI_SLICE_LUT_SIZE = 256;
export const GI_SLICE_LUT_U16 = GI_SLICE_LUT_SIZE * 4;
export const GI_VOLUME_U16 = GI_GRID_NX * GI_GRID_NY * GI_VOLUME_LAYERS * 4;
export const GI_SECTOR_VRAM_KIB = ((GI_VOLUME_U16 + GI_SLICE_LUT_U16) * 2) / 1024;
export const GI_PREBAKED_URL = 'assets/gi/sectors.gi.bin';
const GI_MAX_SECTORS = 64;

export const GI_BAKE_PARAMS = Object.freeze({
  rays: 64,
  bounceHemiMix: 0.35,
  bounceGiMix: 0.65,
  surfaceBounceScale: 0.55,
  emissiveMaxDist: 34.0,
  emissiveNeeMaxSolidAngle: 0.65,
  emissiveNeeGain: 2.2,
  primarySolidOnly: true,
});

const giProf = (
  outerMult,
  capHalfW,
  axisFollow,
  y0,
  y1Frac,
  underDeckMargin,
  yTop,
  baseW,
  edgeSig,
  edgeAmp,
  midAmp,
  maxW
) =>
  Object.freeze({
    outerMult,
    capHalfW,
    axisFollow,
    y0,
    y1Frac,
    underDeckMargin,
    yTop,
    zCfg: Object.freeze({ baseW, edgeSig, edgeAmp, midAmp, maxW }),
  });

export const SECTOR_GI_PROFILES = Object.freeze({
  oilrig: giProf(1.48, 24.0, 0.5, 4.5, 0.58, 1.4, 20.5, 0.55, 4.8, 9.5, 2.8, 9.0),
  bridge: giProf(1.38, 24.5, 1.0, 4.5, 0.58, 2.0, 18.5, 0.18, 3.2, 6.5, 2.8, 9.0),
  junglearch: giProf(1.32, 22.0, 1.0, 4.5, 0.65, 1.4, 18.5, 0.55, 3.2, 6.5, 2.8, 9.0),
});

export const LEVEL_GI_PROFILE_KEYS = Object.freeze({ 1: 'oilrig', 2: 'bridge', 3: 'junglearch' });
export const getGiProfileForLevel = (level) => SECTOR_GI_PROFILES[LEVEL_GI_PROFILE_KEYS[level] || 'bridge'];
export const normalizeGiRegimeId = (r) =>
  r === GI_REGIME_ARENA || r === 'arena' ? GI_REGIME_ARENA : GI_REGIME_CORRIDOR;
export const giRegimeKey = (level, regime = 'corridor') =>
  `${level}:${GI_REGIME_NAMES[normalizeGiRegimeId(regime)]}`;

const fnvInt = (h, v) => Math.imul((h ^ (v | 0)) >>> 0, 16777619) >>> 0;
const fnvNum = (h, v) => fnvInt(h, Math.round(Number(v) * 1000));
const fnvStr = (h, s) => {
  for (let i = 0; i < s.length; i++) h = fnvInt(h, s.charCodeAt(i));
  return h;
};
const computePayloadFnv1a = (u8, start = GI_BIN_HEADER_BYTES) => {
  let h = 2166136261 >>> 0;
  for (let i = start; i < u8.length; i++) h = fnvInt(h, u8[i]);
  return h;
};

export function computeGiSourceHash(sectorSpecs, bp = GI_BAKE_PARAMS, profiles = SECTOR_GI_PROFILES) {
  let h = fnvNum(fnvInt(2166136261 >>> 0, GI_BIN_VERSION), ARENA_CLEAR_HALF_X);
  h = fnvInt(h, bp.rays);
  for (const v of [
    bp.bounceHemiMix,
    bp.bounceGiMix,
    bp.surfaceBounceScale,
    bp.emissiveMaxDist,
    bp.emissiveNeeMaxSolidAngle,
    bp.emissiveNeeGain,
  ]) {
    h = fnvNum(h, v);
  }
  h = fnvInt(h, bp.primarySolidOnly ? 1 : 0);
  for (const key of Object.keys(profiles).sort()) {
    const p = profiles[key];
    const zc = p.zCfg || {};
    h = fnvStr(h, key);
    for (const v of [
      p.outerMult,
      p.capHalfW,
      p.axisFollow,
      p.y0,
      p.y1Frac,
      p.underDeckMargin,
      p.yTop,
      zc.baseW ?? 0,
      zc.edgeSig ?? 0,
      zc.edgeAmp ?? 0,
      zc.midAmp ?? 0,
      zc.maxW ?? 0,
    ]) {
      h = fnvNum(h, v);
    }
  }
  for (const spec of sectorSpecs) {
    h = fnvInt(fnvInt(h, spec.level), Math.round((spec.floorY || 0) * 100));
    const list = spec.sceneryList || [];
    h = fnvInt(h, list.length);
    for (const s of list) {
      if (!s || s.kind === 'waterfall') continue;
      h = fnvStr(h, String(s.kind || ''));
      const p = s.currPos || s.mesh?.position;
      if (p) {
        h = fnvInt(
          fnvInt(fnvInt(h, Math.round(p.x * 100)), Math.round((p.y - (spec.floorY || 0)) * 100)),
          Math.round(p.z * 100)
        );
      }
    }
  }
  return h >>> 0;
}

function forEachGiCell(cb) {
  for (let face = 0; face < GI_FACE_COUNT; face++) {
    for (let iz = 0; iz < GI_GRID_NZ; iz++) {
      const layer = face * GI_GRID_NZ + iz;
      for (let iy = 0; iy < GI_GRID_NY; iy++) {
        for (let ix = 0; ix < GI_GRID_NX; ix++) {
          cb(
            ((iz * GI_GRID_NX + ix) * GI_GRID_NY + iy) * 18 + face * 3,
            ((layer * GI_GRID_NY + iy) * GI_GRID_NX + ix) * 4
          );
        }
      }
    }
  }
}

export function packGiVolumeHalfFloat(cubes) {
  const out = new Uint16Array(GI_VOLUME_U16);
  const oneHalf = THREE.DataUtils.toHalfFloat(1.0);
  forEachGiCell((src, dst) => {
    out[dst] = THREE.DataUtils.toHalfFloat(clamp(cubes[src], 0, 65000));
    out[dst + 1] = THREE.DataUtils.toHalfFloat(clamp(cubes[src + 1], 0, 65000));
    out[dst + 2] = THREE.DataUtils.toHalfFloat(clamp(cubes[src + 2], 0, 65000));
    out[dst + 3] = oneHalf;
  });
  return out;
}

export function unpackGiVolumeHalfFloatToCubes(volHalf) {
  const out = new Float32Array(GI_GRID_NX * GI_GRID_NY * GI_GRID_NZ * GI_FACE_COUNT * 3);
  if (!volHalf) return out;
  forEachGiCell((dst, src) => {
    out[dst] = THREE.DataUtils.fromHalfFloat(volHalf[src]);
    out[dst + 1] = THREE.DataUtils.fromHalfFloat(volHalf[src + 1]);
    out[dst + 2] = THREE.DataUtils.fromHalfFloat(volHalf[src + 2]);
  });
  return out;
}

export function packGiSliceLutHalfFloat(sliceLutData) {
  const out = new Uint16Array(GI_SLICE_LUT_U16);
  for (let i = 0; i < out.length; i++) out[i] = THREE.DataUtils.toHalfFloat(clamp(sliceLutData[i], -65000, 65000));
  return out;
}

export function encodePrebakedGiBinary(sectors, sourceHash = 0) {
  const count = sectors.length;
  const lutBytes = GI_SLICE_LUT_U16 * 2;
  const volBytes = GI_VOLUME_U16 * 2;
  const headerAndTable = GI_BIN_HEADER_BYTES + count * GI_BIN_ENTRY_BYTES;
  const buf = new ArrayBuffer(headerAndTable + count * (lutBytes + volBytes * 2));
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  [GI_BIN_MAGIC, GI_BIN_VERSION, count, 2, 0, sourceHash >>> 0].forEach((v, i) => dv.setUint32(i * 4, v, true));

  let cur = headerAndTable;
  for (let i = 0; i < count; i++) {
    const s = sectors[i];
    const base = GI_BIN_HEADER_BYTES + i * GI_BIN_ENTRY_BYTES;
    const [lutOff, v1Off, v2Off] = [cur, cur + lutBytes, cur + lutBytes + volBytes];
    cur = v2Off + volBytes;
    dv.setUint32(base, s.level >>> 0, true);
    [
      s.floorY || 0,
      s.profile.y0,
      s.profile.y1Frac,
      s.profile.underDeckMargin,
      s.profile.yTop,
      s.bakedAnchorZ || 0,
      s.bakedAnchorAltZ || 0,
    ].forEach((v, j) => dv.setFloat32(base + 4 + j * 4, v, true));
    [
      s.stats.probeCount,
      s.stats.relocatedCount,
      s.stats.backfaceBadCount,
      s.stats.solidTriCount,
      s.stats.emissiveEmitterCount,
      lutOff,
      v1Off,
      v2Off,
      normalizeGiRegimeId(s.regime),
    ].forEach((v, j) => dv.setUint32(base + 32 + j * 4, v >>> 0, true));

    u8.set(new Uint8Array(s.sliceLutHalf.buffer, s.sliceLutHalf.byteOffset, lutBytes), lutOff);
    u8.set(new Uint8Array(s.vol1bHalf.buffer, s.vol1bHalf.byteOffset, volBytes), v1Off);
    u8.set(new Uint8Array(s.vol2bHalf.buffer, s.vol2bHalf.byteOffset, volBytes), v2Off);
  }
  dv.setUint32(16, computePayloadFnv1a(u8), true);
  return u8;
}

function validateSlice(off, len, total, minOff, label) {
  if ((off & 1) !== 0 || off < minOff || off + len > total) {
    throw new Error(`Invalid IBGI ${label} slice bounds: offset=${off} len=${len} total=${total}`);
  }
}

function parseIbgiSectorEntry(dv, buf, byteOffset, byteLength, headerAndTable, index) {
  const b = GI_BIN_HEADER_BYTES + index * GI_BIN_ENTRY_BYTES;
  const f32 = (o) => dv.getFloat32(b + o, true);
  const u32 = (o) => dv.getUint32(b + o, true);
  const [lutOff, v1Off, v2Off] = [u32(52), u32(56), u32(60)];
  validateSlice(lutOff, GI_SLICE_LUT_U16 * 2, byteLength, headerAndTable, 'lut');
  validateSlice(v1Off, GI_VOLUME_U16 * 2, byteLength, headerAndTable, 'vol1b');
  validateSlice(v2Off, GI_VOLUME_U16 * 2, byteLength, headerAndTable, 'vol2b');
  return {
    level: u32(0),
    regime: GI_REGIME_NAMES[normalizeGiRegimeId(u32(64))],
    floorY: f32(4),
    profile: { y0: f32(8), y1Frac: f32(12), underDeckMargin: f32(16), yTop: f32(20) },
    bakedAnchorZ: f32(24),
    bakedAnchorAltZ: f32(28),
    stats: {
      probeCount: u32(32),
      relocatedCount: u32(36),
      backfaceBadCount: u32(40),
      solidTriCount: u32(44),
      emissiveEmitterCount: u32(48),
      vramKib: GI_SECTOR_VRAM_KIB,
    },
    sliceLutHalf: new Uint16Array(buf, byteOffset + lutOff, GI_SLICE_LUT_U16),
    vol1bHalf: new Uint16Array(buf, byteOffset + v1Off, GI_VOLUME_U16),
    vol2bHalf: new Uint16Array(buf, byteOffset + v2Off, GI_VOLUME_U16),
  };
}

function validateIbgiHeader(dv, buf, byteOffset, byteLength) {
  const [magic, version, count, storedChecksum, sourceHash] = [
    dv.getUint32(0, true),
    dv.getUint32(4, true),
    dv.getUint32(8, true),
    dv.getUint32(16, true),
    dv.getUint32(20, true),
  ];
  if (magic !== GI_BIN_MAGIC || version !== GI_BIN_VERSION) {
    throw new Error(`Invalid IBGI header: magic=0x${magic.toString(16)} version=${version}`);
  }
  const headerAndTable = GI_BIN_HEADER_BYTES + count * GI_BIN_ENTRY_BYTES;
  if (count === 0 || count > GI_MAX_SECTORS || headerAndTable > byteLength) {
    throw new Error(`Invalid IBGI sector table: count=${count} total=${byteLength}`);
  }
  if (storedChecksum !== 0) {
    const actual = computePayloadFnv1a(new Uint8Array(buf, byteOffset, byteLength));
    if (actual !== storedChecksum) {
      throw new Error(
        `Invalid IBGI payload checksum: expected=0x${storedChecksum.toString(16)} actual=0x${actual.toString(16)}`
      );
    }
  }
  return { version, count, headerAndTable, sourceHash };
}

export function parsePrebakedGiBinary(input) {
  const isAB = input instanceof ArrayBuffer;
  const buf = isAB ? input : input?.buffer;
  const byteOffset = isAB ? 0 : input?.byteOffset || 0;
  const byteLength = isAB ? input.byteLength : input?.byteLength || 0;
  if (!buf || byteLength < GI_BIN_HEADER_BYTES) throw new Error('Invalid IBGI binary: buffer too small');
  const dv = new DataView(buf, byteOffset, byteLength);
  const { version, count, headerAndTable, sourceHash } = validateIbgiHeader(dv, buf, byteOffset, byteLength);
  const sectors = new Map();
  const variants = new Map();
  for (let i = 0; i < count; i++) {
    const e = parseIbgiSectorEntry(dv, buf, byteOffset, byteLength, headerAndTable, i);
    variants.set(giRegimeKey(e.level, e.regime), e);
    if (e.regime === 'corridor' || !sectors.has(e.level)) sectors.set(e.level, e);
  }
  for (const [lvl, cor] of sectors.entries()) {
    const arena = variants.get(giRegimeKey(lvl, 'arena')) || null;
    if (arena && arena !== cor) cor.arena = arena;
  }
  return { version, sourceHash, byteLength, sectors, variants };
}

export const wrapCorridorZ = (z) =>
  ((((z - CORRIDOR_MIN_Z) % CORRIDOR_SPAN) + CORRIDOR_SPAN) % CORRIDOR_SPAN) + CORRIDOR_MIN_Z;

function sampleSliceLutHalf(lutHalf, zCanon) {
  const fBin = clamp((zCanon - CORRIDOR_MIN_Z) / CORRIDOR_SPAN, 0, 0.99999) * GI_SLICE_LUT_SIZE - 0.5;
  const i0 = Math.floor(fBin);
  const frac = fBin - i0;
  const o0 = (((i0 % GI_SLICE_LUT_SIZE) + GI_SLICE_LUT_SIZE) % GI_SLICE_LUT_SIZE) * 4;
  const o1 = ((o0 / 4 + 1) % GI_SLICE_LUT_SIZE) * 4;
  const hf = THREE.DataUtils.fromHalfFloat;
  const lerpCh = (k) => hf(lutHalf[o0 + k]) + (hf(lutHalf[o1 + k]) - hf(lutHalf[o0 + k])) * frac;
  const r0 = hf(lutHalf[o0]);
  let duZ = hf(lutHalf[o1]) - r0;
  if (duZ < -0.5) duZ += 1.0;
  else if (duZ > 0.5) duZ -= 1.0;
  return { uZ: (((r0 + duZ * frac) % 1.0) + 1.0) % 1.0, cx: lerpCh(1), deckY: lerpCh(2), halfW: lerpCh(3) };
}

function evalYIndex(yRel, deckY, p) {
  const y1 = deckY * p.y1Frac;
  const y2 = Math.max(y1 + 1.5, deckY - p.underDeckMargin);
  if (yRel <= p.y0) return 0;
  if (yRel <= y1) return (yRel - p.y0) / Math.max(y1 - p.y0, 0.01);
  if (yRel <= y2) return 1 + (yRel - y1) / Math.max(y2 - y1, 0.01);
  return yRel <= p.yTop ? 2 + (yRel - y2) / Math.max(p.yTop - y2, 0.01) : 3;
}

function sampleVolumeFaceHalf(volHalf, face, iz, fx, fy) {
  const ix0 = Math.min(GI_GRID_NX - 1, Math.floor(fx));
  const ix1 = Math.min(GI_GRID_NX - 1, ix0 + 1);
  const iy0 = Math.min(GI_GRID_NY - 1, Math.floor(fy));
  const iy1 = Math.min(GI_GRID_NY - 1, iy0 + 1);
  const [tx, ty] = [fx - ix0, fy - iy0];
  const layer = face * GI_GRID_NZ + iz;
  const at = (ix, iy) => ((layer * GI_GRID_NY + iy) * GI_GRID_NX + ix) * 4;
  const [p00, p10, p01, p11] = [at(ix0, iy0), at(ix1, iy0), at(ix0, iy1), at(ix1, iy1)];
  const [w00, w10, w01, w11] = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty];
  const hf = THREE.DataUtils.fromHalfFloat;
  return [0, 1, 2].map(
    (c) =>
      hf(volHalf[p00 + c]) * w00 +
      hf(volHalf[p10 + c]) * w10 +
      hf(volHalf[p01 + c]) * w01 +
      hf(volHalf[p11 + c]) * w11
  );
}

export function evalCpuCurvilinearGiHalf(sectorEntry, bounces, worldPos, worldNormal, scrollZ = 0, floorY = 0) {
  const volHalf = bounces >= 2 ? sectorEntry?.vol2bHalf : sectorEntry?.vol1bHalf;
  if (!sectorEntry?.sliceLutHalf || !volHalf) return [0, 0, 0];
  const sl = sampleSliceLutHalf(sectorEntry.sliceLutHalf, wrapCorridorZ(worldPos[2] - scrollZ));
  const fx = clamp((worldPos[0] - (sl.cx - sl.halfW)) / Math.max(2 * sl.halfW, 1.0), 0, 1) * (GI_GRID_NX - 1);
  const fy = evalYIndex(worldPos[1] - floorY, sl.deckY, sectorEntry.profile);
  const izF = (((sl.uZ * GI_GRID_NZ - 0.5) % GI_GRID_NZ) + GI_GRID_NZ) % GI_GRID_NZ;
  const iz0 = Math.floor(izF) & (GI_GRID_NZ - 1);
  const iz1 = (iz0 + 1) & (GI_GRID_NZ - 1);
  const fz = izF - Math.floor(izF);
  const len = Math.hypot(worldNormal[0], worldNormal[1], worldNormal[2]) || 1;
  const [nx, ny, nz] = [worldNormal[0] / len, worldNormal[1] / len, worldNormal[2] / len];
  const out = [0, 0, 0];
  for (const [face, w] of [
    [nx >= 0 ? 0 : 1, nx * nx],
    [ny >= 0 ? 2 : 3, ny * ny],
    [nz >= 0 ? 4 : 5, nz * nz],
  ]) {
    if (w <= 1e-6) continue;
    const c0 = sampleVolumeFaceHalf(volHalf, face, iz0, fx, fy);
    const c1 = sampleVolumeFaceHalf(volHalf, face, iz1, fx, fy);
    for (let k = 0; k < 3; k++) out[k] += (c0[k] + (c1[k] - c0[k]) * fz) * w;
  }
  return out;
}
