// @ts-check
/**
 * GPU Toroidal Clipmap (Height / Normal / Contact AO) for Sector 04 volcanic terrain.
 * Preserves <= 3.0 m/texel near-field detail from 1x (2800x2400 m) through 5x+ (14000x12000 m)
 * using three stacked DataArrayTexture slices: Ring 0 (near), Ring 1 (mid, 2x), Ring 2 (static macro).
 * CPU SSOT uses pure integer hashing and C2 quintic value noise (0 ULP cross-device, zero trig).
 * @module graphics/s4TerrainClipmap
 */
import * as THREE from 'three';
import { DEFAULT_S4_TERRAIN_BOUNDS } from './s4TerrainQuadtree.js';

export const S4_CLIPMAP_BASE_TEXEL_M = 3000 / 1024;
export const S4_CLIPMAP_BLEND_START = 0.85;
export const S4_CLIPMAP_BLEND_END = 0.98;

const BASE_HALF_DIAG = Math.hypot(DEFAULT_S4_TERRAIN_BOUNDS.halfX, DEFAULT_S4_TERRAIN_BOUNDS.halfZ);
const DEFAULT_SEED = 20260417;
const DEFAULT_DETAIL_AMP = 8.5;
const AO_CELL_M = 32;
const MAX_INCREMENTAL_STRIP = 64;
const INV_U32 = 1 / 4294967296;
const OCTAVE_WAVELENGTHS = [56.0, 26.0, 12.0];
const OCTAVE_AMPS = [0.58, 0.28, 0.14];
const OCTAVE_SEEDS = [0, 1013, 2027];

const _evalScratch = { y: 0, nx: 0, ny: 1, nz: 0 };

/** @param {number} n @param {number} m */
function posMod(n, m) {
  return ((n % m) + m) % m;
}

/** @param {number} edge0 @param {number} edge1 @param {number} x */
function smoothstep(edge0, edge1, x) {
  const t = (x - edge0) / (edge1 - edge0);
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/** @param {number} t */
function quintic(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** @param {number} ix @param {number} iz @param {number} seed */
function hash2i(ix, iz, seed) {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * INV_U32;
}

/** @param {number} x @param {number} z @param {number} seed */
function valueNoise2(x, z, seed) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = quintic(x - ix);
  const fz = quintic(z - iz);
  const v00 = hash2i(ix, iz, seed);
  const v10 = hash2i(ix + 1, iz, seed);
  const v01 = hash2i(ix, iz + 1, seed);
  const v11 = hash2i(ix + 1, iz + 1, seed);
  const a = v00 + (v10 - v00) * fx;
  const b = v01 + (v11 - v01) * fx;
  return (a + (b - a) * fz) * 2 - 1;
}

/**
 * Computes terrain scale factor relative to the canonical 1x island (`2800x2400 m`).
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} bounds
 */
function computeScale(bounds) {
  return Math.max(1, Math.hypot(bounds.halfX, bounds.halfZ) / BASE_HALF_DIAG);
}

/**
 * Resolves the Sector 04 toroidal clipmap specification from world bounds, preset, and GPU profile.
 * Returns `enabled: false` at canonical 1x scale so baseline rendering and VRAM remain untouched.
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 * @param {string} [preset='HIGH']
 * @param {{ id?: string } | null} [gpuProfile=null]
 */
export function resolveS4ClipmapSpec(bounds = DEFAULT_S4_TERRAIN_BOUNDS, preset = 'HIGH', gpuProfile = null) {
  const scale = computeScale(bounds);
  if (scale <= 1.001) {
    const baseTexel = bounds.sizeX / 1023;
    return {
      enabled: false,
      scale: 1,
      ringSize: 1024,
      ringCount: 1,
      l0TexelM: baseTexel,
      l1TexelM: baseTexel,
      macroTexelM: baseTexel,
      l0SpanM: bounds.sizeX,
      l1SpanM: bounds.sizeX,
      frustumBiasRatio: 0,
      estimatedVramBytes: 0,
    };
  }
  const isMobile = String(preset || '').toUpperCase() === 'MOBILE' || gpuProfile?.id === 'TBDR_MOBILE';
  const ringSize = isMobile ? 512 : 1024;
  const l0TexelM = S4_CLIPMAP_BASE_TEXEL_M;
  const l1TexelM = l0TexelM * 2;
  const pxCount = ringSize * ringSize;
  return {
    enabled: true,
    scale,
    ringSize,
    ringCount: 3,
    l0TexelM,
    l1TexelM,
    macroTexelM: bounds.sizeX / Math.max(1, ringSize - 1),
    l0SpanM: ringSize * l0TexelM,
    l1SpanM: ringSize * l1TexelM,
    frustumBiasRatio: isMobile ? 0.35 : 0.0,
    estimatedVramBytes: pxCount * 3 * 2 + pxCount * 3 * 2 + pxCount,
  };
}

/**
 * Deterministic volcanic micro-detail displacement (0 ULP, pure integer hash + C2 quintic noise).
 * Keeps shoreline waterline exact (`<= 1.2 m`) and smoothly attenuates octaves below `2.5 * nyquistTexelM`.
 * @param {number} x
 * @param {number} z
 * @param {number} baseElev
 * @param {number} detailAmp
 * @param {number} nyquistTexelM
 * @param {number} [seed=20260417]
 */
export function evalS4MicroDetailHeight(x, z, baseElev, detailAmp, nyquistTexelM, seed = DEFAULT_SEED) {
  if (detailAmp <= 0 || baseElev <= 1.2) return 0;
  const shoreRamp = smoothstep(1.2, 12.0, baseElev);
  if (shoreRamp <= 0) return 0;
  const nyq = nyquistTexelM > 0 ? nyquistTexelM : 0;
  let sum = 0;
  for (let i = 0; i < 3; i++) {
    const wl = OCTAVE_WAVELENGTHS[i];
    const atten = nyq > 0 ? smoothstep(2.5 * nyq, 4.0 * nyq, wl) : 1;
    if (atten <= 0) continue;
    const invWl = 1 / wl;
    const n = valueNoise2(x * invWl, z * invWl, seed + OCTAVE_SEEDS[i]);
    const ridged = 1 - Math.abs(n);
    sum += OCTAVE_AMPS[i] * atten * (n * 0.55 + (ridged * ridged * 2 - 1) * 0.45);
  }
  return detailAmp * shoreRamp * sum;
}

/**
 * Samples clamped height from the macro Float32 grid (no bounds null check).
 * @param {Float32Array} grid
 * @param {number} gridSize
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} bounds
 * @param {number} x
 * @param {number} z
 */
function sampleGridClamped(grid, gridSize, bounds, x, z) {
  const maxIdx = gridSize - 1;
  const uRaw = (x + bounds.halfX) / bounds.sizeX;
  const vRaw = (z + bounds.halfZ) / bounds.sizeZ;
  const u = uRaw < 0 ? 0 : uRaw > 1 ? 1 : uRaw;
  const v = vRaw < 0 ? 0 : vRaw > 1 ? 1 : vRaw;
  const fx = u * maxIdx;
  const fz = v * maxIdx;
  const i0 = Math.min(maxIdx - 1, Math.floor(fx));
  const j0 = Math.min(maxIdx - 1, Math.floor(fz));
  const tx = fx - i0;
  const tz = fz - j0;
  const row0 = j0 * gridSize;
  const row1 = row0 + gridSize;
  const h00 = grid[row0 + i0];
  const h10 = grid[row0 + i0 + 1];
  const h01 = grid[row1 + i0];
  const h11 = grid[row1 + i0 + 1];
  return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
}

/**
 * Creates a CPU SSOT height and normal sampler matching `createHeightSampler` at 1x
 * and adding deterministic micro-detail ridges at scaled worlds (`detailAmp > 0`).
 * @param {Float32Array} heightGrid
 * @param {number} gridSize
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 * @param {{ detailAmp?: number, seed?: number, nyquistTexelM?: number }} [opts]
 */
export function createS4ClipmapHeightSampler(heightGrid, gridSize, bounds = DEFAULT_S4_TERRAIN_BOUNDS, opts = {}) {
  const scale = computeScale(bounds);
  const detailAmp = opts.detailAmp ?? (scale > 1.001 ? DEFAULT_DETAIL_AMP : 0);
  const seed = opts.seed ?? DEFAULT_SEED;
  const defaultNyq = opts.nyquistTexelM ?? S4_CLIPMAP_BASE_TEXEL_M;
  const maxIdx = gridSize - 1;
  const dxM = bounds.sizeX / maxIdx;
  const dzM = bounds.sizeZ / maxIdx;

  const at = (ix, iz) => {
    const cx = ix < 0 ? 0 : ix > maxIdx ? maxIdx : ix;
    const cz = iz < 0 ? 0 : iz > maxIdx ? maxIdx : iz;
    return heightGrid[cz * gridSize + cx];
  };

  /** @param {number} x @param {number} z @param {number} nyq */
  const sampleWithDetail = (x, z, nyq) => {
    const baseY = sampleGridClamped(heightGrid, gridSize, bounds, x, z);
    if (detailAmp <= 0) return baseY;
    return baseY + evalS4MicroDetailHeight(x, z, baseY, detailAmp, nyq, seed);
  };

  /**
   * Zero-GC height + normal evaluation using Float32 central differences.
   * @param {number} x
   * @param {number} z
   * @param {number} nyquistTexelM
   * @param {{ y: number, nx: number, ny: number, nz: number }} out
   */
  function evalHeightAndNormal(x, z, nyquistTexelM, out) {
    const nyq = nyquistTexelM > 0 ? nyquistTexelM : defaultNyq;
    const step = Math.max(1.2, nyq * 0.5);
    const yc = sampleWithDetail(x, z, nyq);
    const hx0 = sampleWithDetail(x - step, z, nyq);
    const hx1 = sampleWithDetail(x + step, z, nyq);
    const hz0 = sampleWithDetail(x, z - step, nyq);
    const hz1 = sampleWithDetail(x, z + step, nyq);
    const dx = Math.fround((hx1 - hx0) / (2 * step));
    const dz = Math.fround((hz1 - hz0) / (2 * step));
    const invLen = Math.fround(1 / Math.sqrt(dx * dx + dz * dz + 1));
    out.y = Math.fround(yc);
    out.nx = Math.fround(-dx * invLen);
    out.ny = invLen;
    out.nz = Math.fround(-dz * invLen);
    return out;
  }

  /** @param {number} x @param {number} z */
  function sampleHeight(x, z) {
    const u = (x + bounds.halfX) / bounds.sizeX;
    const v = (z + bounds.halfZ) / bounds.sizeZ;
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    if (detailAmp <= 0) {
      const fx = u * maxIdx;
      const fz = v * maxIdx;
      const i0 = Math.min(maxIdx - 1, Math.floor(fx));
      const j0 = Math.min(maxIdx - 1, Math.floor(fz));
      const tx = fx - i0;
      const tz = fz - j0;
      const h00 = at(i0, j0);
      const h10 = at(i0 + 1, j0);
      const h01 = at(i0, j0 + 1);
      const h11 = at(i0 + 1, j0 + 1);
      const y = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
      const dhdx = (at(i0 + 1, j0) - at(i0 - 1, j0)) / (2 * dxM);
      const dhdz = (at(i0, j0 + 1) - at(i0, j0 - 1)) / (2 * dzM);
      return { y, ny: 1 / Math.sqrt(dhdx * dhdx + dhdz * dhdz + 1) };
    }
    const res = evalHeightAndNormal(x, z, defaultNyq, _evalScratch);
    return { y: res.y, ny: res.ny };
  }

  return { sampleHeight, evalHeightAndNormal };
}

/** @param {number} cx @param {number} cz */
function aoCellKey(cx, cz) {
  return ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
}

/**
 * Builds an O(1) spatial hash grid over contact AO entries (`aoRadius = r * 0.92`).
 * @param {Array<{ x: number, y?: number, z: number, r: number }>} aoEntries
 */
function buildAoSpatialIndex(aoEntries) {
  /** @type {Map<number, number[]>} */
  const cells = new Map();
  if (!aoEntries?.length) return cells;
  for (let i = 0; i < aoEntries.length; i++) {
    const ao = aoEntries[i];
    const rr = ao.r * 0.92;
    if (rr <= 0) continue;
    const cx0 = Math.floor((ao.x - rr) / AO_CELL_M);
    const cx1 = Math.floor((ao.x + rr) / AO_CELL_M);
    const cz0 = Math.floor((ao.z - rr) / AO_CELL_M);
    const cz1 = Math.floor((ao.z + rr) / AO_CELL_M);
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const key = aoCellKey(cx, cz);
        let bucket = cells.get(key);
        if (!bucket) {
          bucket = [];
          cells.set(key, bucket);
        }
        bucket.push(i);
      }
    }
  }
  return cells;
}

/**
 * Evaluates combined base mask alpha and contact AO byte for one Ring 0 texel.
 * @param {number} wx
 * @param {number} wz
 * @param {Uint8Array | Uint8ClampedArray | null | undefined} maskData
 * @param {number} maskWidth
 * @param {number} maskHeight
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} bounds
 * @param {Array<{ x: number, y?: number, z: number, r: number }>} aoEntries
 * @param {Map<number, number[]>} aoGrid
 */
function evalRing0AoByte(wx, wz, maskData, maskWidth, maskHeight, bounds, aoEntries, aoGrid) {
  let aoByte = 255;
  if (maskData && maskWidth > 0 && maskHeight > 0) {
    const u = (wx + bounds.halfX) / bounds.sizeX;
    const v = (wz + bounds.halfZ) / bounds.sizeZ;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
      const px = Math.min(maskWidth - 1, Math.round(u * (maskWidth - 1)));
      const pz = Math.min(maskHeight - 1, Math.round(v * (maskHeight - 1)));
      aoByte = maskData[(pz * maskWidth + px) * 4 + 3];
    }
  }
  const bucket =
    aoGrid.size > 0 ? aoGrid.get(aoCellKey(Math.floor(wx / AO_CELL_M), Math.floor(wz / AO_CELL_M))) : null;
  if (!bucket) return aoByte;
  for (let i = 0; i < bucket.length; i++) {
    const ao = aoEntries[bucket[i]];
    const rr = ao.r * 0.92;
    const dx = (wx - ao.x) / rr;
    const dz = (wz - ao.z) / rr;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < 1) {
      const falloff = (1 - d) * (1 - d);
      aoByte = Math.min(aoByte, Math.round(aoByte * (1 - 0.58 * falloff)));
    }
  }
  return aoByte;
}

/** @param {THREE.DataArrayTexture} tex */
function configureClipmapArrayTexture(tex) {
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.unpackAlignment = 1;
  return tex;
}

/**
 * Splits a toroidal range `[startIdx, startIdx + count)` into at most 2 contiguous `[off, len]` spans.
 * @param {number} startIdx
 * @param {number} count
 * @param {number} ringSize
 * @param {Int32Array} out
 */
function splitWrappedRange(startIdx, count, ringSize, out) {
  const s0 = posMod(startIdx, ringSize);
  const len0 = Math.min(count, ringSize - s0);
  out[0] = s0;
  out[1] = len0;
  if (len0 < count) {
    out[2] = 0;
    out[3] = count - len0;
    return 2;
  }
  return 1;
}

/**
 * Packs a signed normal component `[-1, 1]` into an unsigned byte `[0, 255]`.
 * @param {number} n
 */
function packNormalByte(n) {
  const v = Math.round((n * 0.5 + 0.5) * 255);
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/**
 * Retrieves WebGL2 context and texture handle when already initialized by Three.js.
 * @param {any} renderer
 * @param {THREE.DataArrayTexture | null} tex
 */
function getWebGlTarget(renderer, tex) {
  if (!renderer || !tex) return null;
  const gl = typeof renderer.getContext === 'function' ? renderer.getContext() : null;
  const handle = renderer.properties?.get?.(tex)?.__webglTexture ?? null;
  if (!gl || !handle || typeof gl.texSubImage3D !== 'function') return null;
  return { gl, handle };
}

/**
 * Uploads a tightly packed sub-rectangle into a single slice of a WebGL2 `TEXTURE_2D_ARRAY`.
 * Saves and restores `UNPACK_ALIGNMENT` around the upload so odd-width strips never misalign.
 * @param {{ gl: any, handle: any }} target
 * @param {number} xOff
 * @param {number} yOff
 * @param {number} sliceIdx
 * @param {number} w
 * @param {number} h
 * @param {number} glFmt
 * @param {number} glType
 * @param {ArrayBufferView} data
 */
/** @param {any} gl @param {number} pname @param {any} value */
function setPixelStoreIfDefined(gl, pname, value) {
  if (pname) gl.pixelStorei(pname, value);
}

/** @param {any} gl @param {number} pname @param {any} fallback */
function readGlParam(gl, pname, fallback) {
  return pname && typeof gl.getParameter === 'function' ? gl.getParameter(pname) : fallback;
}

function uploadSubRect3D(target, xOff, yOff, sliceIdx, w, h, glFmt, glType, data) {
  const { gl, handle } = target;
  const hasGet = typeof gl.getParameter === 'function';
  const prevTex = readGlParam(gl, gl.TEXTURE_BINDING_2D_ARRAY, null);
  const prevAlign = readGlParam(gl, gl.UNPACK_ALIGNMENT, 4);
  const prevFlipY = readGlParam(gl, gl.UNPACK_FLIP_Y_WEBGL, false);
  const prevPremult = readGlParam(gl, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  const prevCs = readGlParam(gl, gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, 0);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, handle);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  setPixelStoreIfDefined(gl, gl.UNPACK_FLIP_Y_WEBGL, false);
  setPixelStoreIfDefined(gl, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  setPixelStoreIfDefined(gl, gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE ?? 0);
  gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, xOff, yOff, sliceIdx, w, h, 1, glFmt, glType, data);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, prevAlign ?? 4);
  if (prevFlipY) setPixelStoreIfDefined(gl, gl.UNPACK_FLIP_Y_WEBGL, prevFlipY);
  if (prevPremult) setPixelStoreIfDefined(gl, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, prevPremult);
  if (prevCs) setPixelStoreIfDefined(gl, gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, prevCs);
  if (hasGet) gl.bindTexture(gl.TEXTURE_2D_ARRAY, prevTex);
}

/**
 * Creates a GPU toroidal clipmap managing Height (R16F), Normal (RG8), and Ring 0 Contact AO (R8).
 * @param {{
 *   heightGrid: Float32Array,
 *   gridSize: number,
 *   maskData?: Uint8Array | Uint8ClampedArray | null,
 *   maskWidth?: number,
 *   maskHeight?: number,
 *   aoEntries?: Array<{ x: number, y?: number, z: number, r: number }>,
 *   bounds?: { halfX: number, halfZ: number, sizeX: number, sizeZ: number },
 *   preset?: string,
 *   gpuProfile?: { id?: string } | null,
 *   seed?: number,
 * }} opts
 */
export function createS4TerrainClipmap(opts) {
  const {
    heightGrid,
    gridSize,
    maskData = null,
    maskWidth = 0,
    maskHeight = 0,
    aoEntries = [],
    bounds = DEFAULT_S4_TERRAIN_BOUNDS,
    preset = 'HIGH',
    gpuProfile = null,
    seed = DEFAULT_SEED,
  } = opts;

  const spec = resolveS4ClipmapSpec(bounds, preset, gpuProfile);
  const sampler = createS4ClipmapHeightSampler(heightGrid, gridSize, bounds, {
    seed,
    nyquistTexelM: spec.l0TexelM,
  });

  const uniforms = {
    uClipRing0: { value: new THREE.Vector4(0, 0, spec.l0SpanM, 1 / Math.max(1, spec.l0SpanM)) },
    uClipRing1: { value: new THREE.Vector4(0, 0, spec.l1SpanM, 1 / Math.max(1, spec.l1SpanM)) },
    uClipRingSize: { value: spec.ringSize },
    uClipEnabled: { value: spec.enabled ? 1.0 : 0.0 },
  };

  const stats = {
    fullRefills: 0,
    partialUpdates: 0,
    needsUpdateFullUploads: 0,
    lastUploadBytes: 0,
    totalUploadBytes: 0,
    updates: 0,
    ring0OriginX: 0,
    ring0OriginZ: 0,
    ring1OriginX: 0,
    ring1OriginZ: 0,
  };
  let warnedSubImageFallback = false;
  let gpuTexturesInitialized = false;

  if (!spec.enabled) {
    return {
      spec,
      sampler,
      heightTex: null,
      normalTex: null,
      aoTex: null,
      uniforms,
      update() {
        uniforms.uClipEnabled.value = 0.0;
        return stats;
      },
      getStats() {
        return { ...stats };
      },
      dispose() {},
      _debugCpuBuffers: null,
    };
  }

  const N = spec.ringSize;
  const slicePx = N * N;
  const heightData = new Uint16Array(slicePx * 3);
  const normalData = new Uint8Array(slicePx * 3 * 2);
  const aoData = new Uint8Array(slicePx);

  const heightTex = configureClipmapArrayTexture(new THREE.DataArrayTexture(heightData, N, N, 3));
  heightTex.format = THREE.RedFormat;
  heightTex.type = THREE.HalfFloatType;

  const normalTex = configureClipmapArrayTexture(new THREE.DataArrayTexture(normalData, N, N, 3));
  normalTex.format = THREE.RGFormat;
  normalTex.type = THREE.UnsignedByteType;

  const aoTex = configureClipmapArrayTexture(new THREE.DataArrayTexture(aoData, N, N, 1));
  aoTex.format = THREE.RedFormat;
  aoTex.type = THREE.UnsignedByteType;

  const aoGrid = buildAoSpatialIndex(aoEntries);
  const stripCap = Math.min(N, MAX_INCREMENTAL_STRIP);
  const colHeightScratch = new Uint16Array(stripCap * N);
  const colNormScratch = new Uint8Array(stripCap * N * 2);
  const colAoScratch = new Uint8Array(stripCap * N);
  const rowHeightScratch = new Uint16Array(N * stripCap);
  const rowNormScratch = new Uint8Array(N * stripCap * 2);
  const rowAoScratch = new Uint8Array(N * stripCap);
  const spanX = new Int32Array(4);
  const spanZ = new Int32Array(4);
  const halfN = N >> 1;

  const ringState = [
    { originIx: 0, originIz: 0, initialized: false, stepM: spec.l0TexelM, spanM: spec.l0SpanM },
    { originIx: 0, originIz: 0, initialized: false, stepM: spec.l1TexelM, spanM: spec.l1SpanM },
  ];

  // Populate static full-island macro slice (slice index 2) once at init.
  const macroBaseH = slicePx * 2;
  const macroBaseN = slicePx * 2 * 2;
  const macroDenom = Math.max(1, N - 1);
  const macroNyq = bounds.sizeX / macroDenom;
  for (let iz = 0; iz < N; iz++) {
    const wz = -bounds.halfZ + (iz / macroDenom) * bounds.sizeZ;
    const rowOff = iz * N;
    for (let ix = 0; ix < N; ix++) {
      const wx = -bounds.halfX + (ix / macroDenom) * bounds.sizeX;
      sampler.evalHeightAndNormal(wx, wz, macroNyq, _evalScratch);
      const px = rowOff + ix;
      heightData[macroBaseH + px] = THREE.DataUtils.toHalfFloat(_evalScratch.y);
      const nIdx = macroBaseN + px * 2;
      normalData[nIdx] = packNormalByte(_evalScratch.nx);
      normalData[nIdx + 1] = packNormalByte(_evalScratch.nz);
    }
  }
  heightTex.needsUpdate = true;
  normalTex.needsUpdate = true;
  aoTex.needsUpdate = true;

  /** @param {any} renderer @param {boolean} withAo */
  function resolveTargets(renderer, withAo) {
    const hTgt = getWebGlTarget(renderer, heightTex);
    const nTgt = getWebGlTarget(renderer, normalTex);
    const aTgt = withAo ? getWebGlTarget(renderer, aoTex) : null;
    return { hTgt, nTgt, aTgt, useSubImage: Boolean(hTgt && nTgt && (!withAo || aTgt)) };
  }

  /** @param {boolean} withAo */
  function markNeedsUpdate(withAo) {
    heightTex.needsUpdate = true;
    normalTex.needsUpdate = true;
    if (withAo) aoTex.needsUpdate = true;
  }

  /** @param {boolean} withAo @param {any} renderer */
  function recordNeedsUpdateFallback(withAo, renderer) {
    markNeedsUpdate(withAo);
    if (!renderer) return;
    stats.needsUpdateFullUploads++;
    if (!warnedSubImageFallback) {
      warnedSubImageFallback = true;
      console.warn('[s4TerrainClipmap] texSubImage3D handle unavailable; falling back to full needsUpdate upload');
    }
  }

  /** @param {any} tgts @param {number} tx0 @param {number} tz0 @param {number} ringIdx @param {number} w @param {number} h @param {Uint16Array} hBuf @param {Uint8Array} nBuf @param {Uint8Array | null} aBuf */
  function uploadSliceRect(tgts, tx0, tz0, ringIdx, w, h, hBuf, nBuf, aBuf) {
    uploadSubRect3D(tgts.hTgt, tx0, tz0, ringIdx, w, h, tgts.hTgt.gl.RED, tgts.hTgt.gl.HALF_FLOAT, hBuf);
    uploadSubRect3D(tgts.nTgt, tx0, tz0, ringIdx, w, h, tgts.nTgt.gl.RG, tgts.nTgt.gl.UNSIGNED_BYTE, nBuf);
    if (aBuf && tgts.aTgt) {
      uploadSubRect3D(tgts.aTgt, tx0, tz0, 0, w, h, tgts.aTgt.gl.RED, tgts.aTgt.gl.UNSIGNED_BYTE, aBuf);
    }
  }

  /**
   * World-anchored Toroidal Convention (A):
   * Texel for integer world sample `(wxIdx, wzIdx)` is ALWAYS stored at
   * `(posMod(wxIdx, N), posMod(wzIdx, N))`, independent of the current ring origin.
   * Paired GLSL lookup in `S4_CLIPMAP_COMMON_GLSL` (`s4IslandStage.js`) uses absolute UV
   * `fract(xz * invSpan + 0.5 / N)` with `RepeatWrapping` (NO origin subtraction!).
   * Validity requires `S4_CLIPMAP_BLEND_END < 1 - 2 / N` (enforced in unit tests for N=512, 1024).
   * @param {number} ringIdx @param {number} originIx @param {number} originIz @param {any} renderer
   */
  function refillFullSlice(ringIdx, originIx, originIz, renderer) {
    const stepM = ringState[ringIdx].stepM;
    const hBase = ringIdx * slicePx;
    const nBase = hBase * 2;
    const withAo = ringIdx === 0;
    for (let lz = 0; lz < N; lz++) {
      const wzIdx = originIz + lz;
      const wz = wzIdx * stepM;
      const tzOff = posMod(wzIdx, N) * N;
      for (let lx = 0; lx < N; lx++) {
        const wxIdx = originIx + lx;
        const wx = wxIdx * stepM;
        sampler.evalHeightAndNormal(wx, wz, stepM, _evalScratch);
        const dst = tzOff + posMod(wxIdx, N);
        heightData[hBase + dst] = THREE.DataUtils.toHalfFloat(_evalScratch.y);
        const nDst = nBase + dst * 2;
        normalData[nDst] = packNormalByte(_evalScratch.nx);
        normalData[nDst + 1] = packNormalByte(_evalScratch.nz);
        if (withAo) {
          aoData[dst] = evalRing0AoByte(wx, wz, maskData, maskWidth, maskHeight, bounds, aoEntries, aoGrid);
        }
      }
    }
    const tgts = resolveTargets(renderer, withAo);
    if (tgts.useSubImage) {
      uploadSliceRect(
        tgts,
        0,
        0,
        ringIdx,
        N,
        N,
        heightData.subarray(hBase, hBase + slicePx),
        normalData.subarray(nBase, nBase + slicePx * 2),
        withAo ? aoData : null
      );
    } else {
      markNeedsUpdate(withAo);
    }
    stats.fullRefills++;
    return slicePx * (withAo ? 5 : 4);
  }

  /**
   * Fills a contiguous wrapped sub-rectangle into shadow buffers and tightly packed scratch arrays.
   * @param {number} ringIdx
   * @param {number} xCursor
   * @param {number} zCursor
   * @param {number} tx0
   * @param {number} tz0
   * @param {number} subW
   * @param {number} subH
   * @param {Uint16Array} hScratch
   * @param {Uint8Array} nScratch
   * @param {Uint8Array} aScratch
   */
  function fillSubRect(ringIdx, xCursor, zCursor, tx0, tz0, subW, subH, hScratch, nScratch, aScratch) {
    const stepM = ringState[ringIdx].stepM;
    const hBase = ringIdx * slicePx;
    const nBase = hBase * 2;
    const withAo = ringIdx === 0;
    for (let row = 0; row < subH; row++) {
      const wz = (zCursor + row) * stepM;
      const texRowOff = (tz0 + row) * N + tx0;
      const scrRowOff = row * subW;
      for (let col = 0; col < subW; col++) {
        const wx = (xCursor + col) * stepM;
        sampler.evalHeightAndNormal(wx, wz, stepM, _evalScratch);
        const hVal = THREE.DataUtils.toHalfFloat(_evalScratch.y);
        const nxB = packNormalByte(_evalScratch.nx);
        const nzB = packNormalByte(_evalScratch.nz);
        const texIdx = texRowOff + col;
        const scrIdx = scrRowOff + col;
        heightData[hBase + texIdx] = hVal;
        normalData[nBase + texIdx * 2] = nxB;
        normalData[nBase + texIdx * 2 + 1] = nzB;
        hScratch[scrIdx] = hVal;
        nScratch[scrIdx * 2] = nxB;
        nScratch[scrIdx * 2 + 1] = nzB;
        if (withAo) {
          const aoB = evalRing0AoByte(wx, wz, maskData, maskWidth, maskHeight, bounds, aoEntries, aoGrid);
          aoData[texIdx] = aoB;
          aScratch[scrIdx] = aoB;
        }
      }
    }
  }

  /**
   * Evaluates and uploads a single unwrapped strip region into CPU shadow buffers and WebGL2 texture array.
   * @param {number} ringIdx
   * @param {number} worldX0
   * @param {number} worldZ0
   * @param {number} wCount
   * @param {number} hCount
   * @param {Uint16Array} hScratch
   * @param {Uint8Array} nScratch
   * @param {Uint8Array} aScratch
   * @param {any} renderer
   */
  function updateStripRegion(ringIdx, worldX0, worldZ0, wCount, hCount, hScratch, nScratch, aScratch, renderer) {
    const withAo = ringIdx === 0;
    const sxCount = splitWrappedRange(worldX0, wCount, N, spanX);
    const szCount = splitWrappedRange(worldZ0, hCount, N, spanZ);
    const tgts = resolveTargets(renderer, withAo);
    let uploadedBytes = 0;

    let zCursor = worldZ0;
    for (let zi = 0; zi < szCount; zi++) {
      const tz0 = spanZ[zi * 2];
      const subH = spanZ[zi * 2 + 1];
      let xCursor = worldX0;
      for (let xi = 0; xi < sxCount; xi++) {
        const tx0 = spanX[xi * 2];
        const subW = spanX[xi * 2 + 1];
        fillSubRect(ringIdx, xCursor, zCursor, tx0, tz0, subW, subH, hScratch, nScratch, aScratch);
        const px = subW * subH;
        if (tgts.useSubImage) {
          uploadSliceRect(
            tgts,
            tx0,
            tz0,
            ringIdx,
            subW,
            subH,
            hScratch.subarray(0, px),
            nScratch.subarray(0, px * 2),
            withAo ? aScratch.subarray(0, px) : null
          );
        }
        uploadedBytes += px * (withAo ? 5 : 4);
        xCursor += subW;
      }
      zCursor += subH;
    }
    if (!tgts.useSubImage) recordNeedsUpdateFallback(withAo, renderer);
    return uploadedBytes;
  }

  /** @param {number} ringIdx @param {number} newOriginIx @param {number} newOriginIz @param {any} renderer */
  function updateRing(ringIdx, newOriginIx, newOriginIz, renderer) {
    const state = ringState[ringIdx];
    const dx = newOriginIx - state.originIx;
    const dz = newOriginIz - state.originIz;
    if (!state.initialized || Math.abs(dx) >= stripCap || Math.abs(dz) >= stripCap) {
      const bytes = refillFullSlice(ringIdx, newOriginIx, newOriginIz, renderer);
      state.originIx = newOriginIx;
      state.originIz = newOriginIz;
      state.initialized = true;
      return bytes;
    }
    if (dx === 0 && dz === 0) return 0;

    let bytes = 0;
    const oldOriginIx = state.originIx;
    const oldOriginIz = state.originIz;
    if (dx !== 0) {
      const colStart = dx > 0 ? oldOriginIx + N : newOriginIx;
      bytes += updateStripRegion(
        ringIdx,
        colStart,
        newOriginIz,
        Math.abs(dx),
        N,
        colHeightScratch,
        colNormScratch,
        colAoScratch,
        renderer
      );
    }
    if (dz !== 0) {
      const rowStart = dz > 0 ? oldOriginIz + N : newOriginIz;
      const xStart = dx < 0 ? newOriginIx - dx : newOriginIx;
      const xWidth = N - Math.abs(dx);
      if (xWidth > 0) {
        bytes += updateStripRegion(
          ringIdx,
          xStart,
          rowStart,
          xWidth,
          Math.abs(dz),
          rowHeightScratch,
          rowNormScratch,
          rowAoScratch,
          renderer
        );
      }
    }
    state.originIx = newOriginIx;
    state.originIz = newOriginIz;
    stats.partialUpdates++;
    return bytes;
  }

  /**
   * Advances toroidal clipmap rings around `(camLocalX, camLocalZ)`.
   * @param {number} camLocalX
   * @param {number} camLocalZ
   * @param {any} [renderer=null]
   * @param {number} [forwardX=0]
   * @param {number} [forwardZ=0]
   */
  function update(camLocalX, camLocalZ, renderer = null, forwardX = 0, forwardZ = 0) {
    let dirX = 0;
    let dirZ = 0;
    if (spec.frustumBiasRatio > 0) {
      const fLen = Math.sqrt(forwardX * forwardX + forwardZ * forwardZ);
      if (fLen > 1e-5) {
        dirX = forwardX / fLen;
        dirZ = forwardZ / fLen;
      }
    }
    let frameBytes = 0;
    for (let k = 0; k < 2; k++) {
      const st = ringState[k];
      const bias = st.spanM * 0.5 * spec.frustumBiasRatio;
      const centerIx = Math.round((camLocalX + dirX * bias) / st.stepM);
      const centerIz = Math.round((camLocalZ + dirZ * bias) / st.stepM);
      frameBytes += updateRing(k, centerIx - halfN, centerIz - halfN, renderer);
    }
    // Eagerly allocate GPU DataArrayTextures right after initial refill so slow first frames
    // (e.g. CI SwiftShader or throttled mobile boot) never hit incremental updates before first draw.
    if (!gpuTexturesInitialized && typeof renderer?.initTexture === 'function') {
      renderer.initTexture(heightTex);
      renderer.initTexture(normalTex);
      renderer.initTexture(aoTex);
      gpuTexturesInitialized = true;
    }
    const r0x = ringState[0].originIx * ringState[0].stepM;
    const r0z = ringState[0].originIz * ringState[0].stepM;
    const r1x = ringState[1].originIx * ringState[1].stepM;
    const r1z = ringState[1].originIz * ringState[1].stepM;
    uniforms.uClipRing0.value.set(r0x, r0z, spec.l0SpanM, 1 / spec.l0SpanM);
    uniforms.uClipRing1.value.set(r1x, r1z, spec.l1SpanM, 1 / spec.l1SpanM);
    uniforms.uClipRingSize.value = N;
    uniforms.uClipEnabled.value = 1.0;

    stats.lastUploadBytes = frameBytes;
    stats.totalUploadBytes += frameBytes;
    stats.updates++;
    stats.ring0OriginX = r0x;
    stats.ring0OriginZ = r0z;
    stats.ring1OriginX = r1x;
    stats.ring1OriginZ = r1z;
    return stats;
  }

  function dispose() {
    heightTex.dispose();
    normalTex.dispose();
    aoTex.dispose();
  }

  return {
    spec,
    sampler,
    heightTex,
    normalTex,
    aoTex,
    uniforms,
    update,
    getStats() {
      return { ...stats };
    },
    dispose,
    _debugCpuBuffers: { heightData, normalData, aoData, ringState },
  };
}
