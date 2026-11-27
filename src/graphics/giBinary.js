import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { CORRIDOR_MIN_Z, CORRIDOR_SPAN } from '../entities/scenery.js';

export const GI_BIN_MAGIC = 0x49474249; // 'IBGI' LE
export const GI_BIN_VERSION = 1;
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
export const GI_PREBAKED_URL = 'assets/gi/sectors.gi.bin';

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

/**
 * Computes a deterministic FNV-1a 32-bit fingerprint of canonical scenery slot placements
 * so unit tests detect stale `assets/gi/sectors.gi.bin` immediately if any sector layout changes.
 */
export function computeGiSourceHash(sectorSpecs) {
  let h = 2166136261 >>> 0;
  h = fnvMixInt(h, GI_BIN_VERSION);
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

    u8.set(new Uint8Array(s.sliceLutHalf.buffer, s.sliceLutHalf.byteOffset, lutBytes), lutOff);
    u8.set(new Uint8Array(s.vol1bHalf.buffer, s.vol1bHalf.byteOffset, volBytes), v1Off);
    u8.set(new Uint8Array(s.vol2bHalf.buffer, s.vol2bHalf.byteOffset, volBytes), v2Off);
  }
  return u8;
}

/** Parses an `IBGI` v1 `ArrayBuffer` into zero-copy `Uint16Array` GPU-ready sector views (<0.1 ms). */
export function parsePrebakedGiBinary(input) {
  const buf = input instanceof ArrayBuffer ? input : input?.buffer;
  const byteOffset = input instanceof ArrayBuffer ? 0 : input?.byteOffset || 0;
  const byteLength = input instanceof ArrayBuffer ? input.byteLength : input?.byteLength || 0;
  if (!buf || byteLength < GI_BIN_HEADER_BYTES) {
    throw new Error('Invalid IBGI binary: buffer too small');
  }
  const dv = new DataView(buf, byteOffset, byteLength);
  const magic = dv.getUint32(0, true);
  const version = dv.getUint32(4, true);
  if (magic !== GI_BIN_MAGIC || version !== GI_BIN_VERSION) {
    throw new Error(`Invalid IBGI header: magic=0x${magic.toString(16)} version=${version}`);
  }
  const count = dv.getUint32(8, true);
  const sourceHash = dv.getUint32(20, true);
  const sectors = new Map();

  for (let i = 0; i < count; i++) {
    const base = GI_BIN_HEADER_BYTES + i * GI_BIN_ENTRY_BYTES;
    const level = dv.getUint32(base + 0, true);
    const lutOff = dv.getUint32(base + 52, true);
    const v1Off = dv.getUint32(base + 56, true);
    const v2Off = dv.getUint32(base + 60, true);
    sectors.set(level, {
      level,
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
        vramKib: 32,
      },
      sliceLutHalf: new Uint16Array(buf, byteOffset + lutOff, GI_SLICE_LUT_U16),
      vol1bHalf: new Uint16Array(buf, byteOffset + v1Off, GI_VOLUME_U16),
      vol2bHalf: new Uint16Array(buf, byteOffset + v2Off, GI_VOLUME_U16),
    });
  }
  return { version, sourceHash, byteLength, sectors };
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
