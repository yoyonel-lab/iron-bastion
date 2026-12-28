// @ts-check
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { BAKED_AO_MIP_LEVELS } from '../core/aoAtlasLayout.js';

const RING_DIRS = [1, 0, -1, 0, 0, 1, 0, -1, 1, 1, -1, 1, 1, -1, -1, -1];
/** Default radial contact AO decal texture resolution (`px`). */
const DEFAULT_CONTACT_AO_SIZE_PX = 64;
const toByte = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0);
function buildTapOffsets(radius) {
  const [r, rd] = [Math.max(1, Math.round(radius)), Math.max(1, Math.round(radius * 0.7071))];
  const [dx, dy] = [new Int32Array(8), new Int32Array(8)];
  for (let i = 0; i < 8; i++) {
    const [rx, ry] = [RING_DIRS[i * 2], RING_DIRS[i * 2 + 1]];
    const step = rx && ry ? rd : r;
    [dx[i], dy[i]] = [rx * step, ry * step];
  }
  return [dx, dy];
}
const wrapIdx = (v, sz, mask, isPow2) => (isPow2 ? v & mask : (v + sz) % sz);
function sampleRing(hf, sz, mask, isPow2, x, h, dx, rows) {
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    const dh = hf[rows[i] + wrapIdx(x + dx[i], sz, mask, isPow2)] - h;
    if (dh > 0) sum += dh;
  }
  return sum * 0.125;
}
/**
 * Computes two-ring horizon-based ambient occlusion over a square heightfield.
 * @param {Float32Array | number[]} hf - Normalized heightfield values in `[0, 1]`.
 * @param {number} size - Grid width/height in texels.
 * @param {{ innerRadius?: number, outerRadius?: number, strength?: number, minAo?: number, bias?: number }} [opts]
 * @returns {Float32Array} Ambient occlusion values in `[minAo, 1]`.
 */
export function computeHeightFieldAO(hf, size, opts = {}) {
  const { innerRadius = 2, outerRadius = 5, strength = 2.6, minAo = 0.28, bias = 0.02 } = opts;
  const ao = new Float32Array(size * size);
  const [[inDx, inDy], [outDx, outDy]] = [buildTapOffsets(innerRadius), buildTapOffsets(outerRadius)];
  const [inRows, outRows] = [new Int32Array(8), new Int32Array(8)];
  const [isPow2, mask] = [(size & (size - 1)) === 0, size - 1];
  const fillRows = (rows, y, dy) => {
    for (let i = 0; i < 8; i++) rows[i] = wrapIdx(y + dy[i], size, mask, isPow2) * size;
  };
  for (let y = 0; y < size; y++) {
    fillRows(inRows, y, inDy);
    fillRows(outRows, y, outDy);
    const rowOff = y * size;
    for (let x = 0; x < size; x++) {
      const idx = rowOff + x;
      const h = hf[idx];
      const occ =
        sampleRing(hf, size, mask, isPow2, x, h, inDx, inRows) * 0.62 +
        sampleRing(hf, size, mask, isPow2, x, h, outDx, outRows) * 0.38 -
        bias;
      ao[idx] = occ > 0 ? clamp(1 - occ * strength, minAo, 1) : 1;
    }
  }
  return ao;
}
const makeDataTex = (data, size, wrap, repeat = 1) => {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  Object.assign(tex, {
    wrapS: wrap,
    wrapT: wrap,
    magFilter: THREE.LinearFilter,
    minFilter: THREE.LinearMipmapLinearFilter,
    generateMipmaps: true,
    needsUpdate: true,
  });
  if (repeat !== 1) tex.repeat.set(repeat, repeat);
  return tex;
};
/**
 * Packs AO (`R`), roughness (`G`), metalness (`B`), and height (`A`) fields into a repeating `RGBA8` `DataTexture`.
 * @param {Float32Array | number[]} aoField - Ambient occlusion field in `[0, 1]`.
 * @param {Float32Array | number[] | null} roughField - Optional roughness field in `[0, 1]`.
 * @param {Float32Array | number[] | null} heightField - Optional height field in `[0, 1]`.
 * @param {number} size - Texture width/height in texels.
 * @param {{ repeat?: number, defaultRoughness?: number, metalnessByte?: number }} [opts]
 * @returns {THREE.DataTexture} Mipmapped `RGBA8` ORMH texture (`channel = 0`).
 */
export function packOrmhTexture(aoField, roughField, heightField, size, opts = {}) {
  const { repeat = 1, defaultRoughness = 0.72, metalnessByte = 255 } = opts;
  const [count, data, defR] = [size * size, new Uint8Array(size * size * 4), toByte(defaultRoughness)];
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    data[o] = toByte(aoField[i]);
    data[o + 1] = roughField ? toByte(roughField[i]) : defR;
    data[o + 2] = metalnessByte;
    data[o + 3] = heightField ? toByte(heightField[i]) : 128;
  }
  return Object.assign(makeDataTex(data, size, THREE.RepeatWrapping, repeat), { channel: 0 });
}
/**
 * Builds a deterministic 2x2 box-filtered R8 mip chain capped at `maxLevels` (locks WebGL2 `texStorage2D` levels).
 * @param {Uint8Array} data - Base mip level 0 R8 bytes (`w * h`).
 * @param {number} w - Base width in texels.
 * @param {number} h - Base height in texels.
 * @param {number} [maxLevels=BAKED_AO_MIP_LEVELS] - Maximum mipmap levels to generate.
 * @returns {Array<{ data: Uint8Array, width: number, height: number }>} Mip chain from level 0 upward.
 */
export function buildCappedR8Mipmaps(data, w, h, maxLevels = BAKED_AO_MIP_LEVELS) {
  const cap = Math.max(1, Math.floor(maxLevels));
  const mips = [{ data, width: w, height: h }];
  let [cur, cw, ch] = [data, w, h];
  while (mips.length < cap && (cw > 1 || ch > 1)) {
    const [nw, nh] = [Math.max(1, cw >> 1), Math.max(1, ch >> 1)];
    const next = new Uint8Array(nw * nh);
    for (let y = 0; y < nh; y++) {
      const [y0, y1] = [y * 2, Math.min(ch - 1, y * 2 + 1)];
      const [r0, r1] = [y0 * cw, y1 * cw];
      const dstRow = y * nw;
      for (let x = 0; x < nw; x++) {
        const [x0, x1] = [x * 2, Math.min(cw - 1, x * 2 + 1)];
        next[dstRow + x] = (cur[r0 + x0] + cur[r0 + x1] + cur[r1 + x0] + cur[r1 + x1] + 2) >> 2;
      }
    }
    mips.push({ data: next, width: nw, height: nh });
    [cur, cw, ch] = [next, nw, nh];
  }
  return mips;
}

function makeR8DataTex(data, w, h, opts = {}) {
  const useMips = Boolean(opts.mipmaps);
  const cappedLevels =
    useMips && Number.isFinite(opts.mipLevels) && opts.mipLevels >= 2 ? Math.floor(opts.mipLevels) : 0;
  const tex = new THREE.DataTexture(data, w, h, THREE.RedFormat, THREE.UnsignedByteType);
  Object.assign(tex, {
    wrapS: opts.wrapS ?? THREE.RepeatWrapping,
    wrapT: opts.wrapT ?? THREE.RepeatWrapping,
    magFilter: THREE.LinearFilter,
    minFilter: useMips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
    generateMipmaps: useMips && cappedLevels === 0,
    unpackAlignment: 1,
    flipY: Boolean(opts.flipY),
    needsUpdate: true,
  });
  if (cappedLevels >= 2) {
    tex.mipmaps = buildCappedR8Mipmaps(data, w, h, cappedLevels);
  }
  const rep = opts.repeat;
  if (typeof rep === 'number') {
    if (rep !== 1) tex.repeat.set(rep, rep);
  } else if (rep && (rep.x !== 1 || rep.y !== 1)) {
    tex.repeat.copy(rep);
  }
  return tex;
}
/**
 * Packs a normalized scalar heightfield into a single-channel `R8` (`RedFormat`) `DataTexture` with capped mipmaps.
 * @param {Float32Array | number[] | null} heightField - Normalized height values in `[0, 1]` (fills `128` if null).
 * @param {number} size - Texture width/height in texels.
 * @param {{ flipY?: boolean, repeat?: number | THREE.Vector2, mipmaps?: boolean, mipLevels?: number }} [opts]
 * @returns {THREE.DataTexture} Single-channel R8 height texture.
 */
export function packHeightR8Texture(heightField, size, opts = {}) {
  const count = size * size;
  const data = new Uint8Array(count);
  if (heightField) for (let i = 0; i < count; i++) data[i] = toByte(heightField[i]);
  else data.fill(128);
  return makeR8DataTex(data, size, size, {
    flipY: opts.flipY,
    repeat: opts.repeat,
    mipmaps: opts.mipmaps ?? true,
    mipLevels: opts.mipLevels ?? 3,
  });
}
function readChannelBytes(src, count, ch) {
  const r8 = new Uint8Array(count);
  for (let i = 0; i < count; i++) r8[i] = src[i * 4 + ch];
  return r8;
}
let _r8Doc = null;
let _r8Canvas = null;
let _r8Ctx = null;
function getReadbackCtx(w, h) {
  if (typeof document === 'undefined') return null;
  if (_r8Doc !== document) {
    _r8Doc = document;
    _r8Canvas = document.createElement('canvas');
    _r8Ctx = null;
  }
  if (_r8Canvas.width !== w) _r8Canvas.width = w;
  if (_r8Canvas.height !== h) _r8Canvas.height = h;
  return (_r8Ctx ||= _r8Canvas.getContext?.('2d', { willReadFrequently: true }));
}
function readTexChannelR8(img, w, h, ch) {
  const count = w * h;
  if (img.data && img.data.length >= count * 4) return readChannelBytes(img.data, count, ch);
  const ctx = getReadbackCtx(w, h);
  if (!ctx || typeof ctx.drawImage !== 'function' || typeof ctx.getImageData !== 'function') return null;
  try {
    ctx.clearRect?.(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return readChannelBytes(ctx.getImageData(0, 0, w, h).data, count, ch);
  } catch {
    return null;
  } finally {
    if (_r8Canvas) _r8Canvas.width = _r8Canvas.height = 1;
  }
}
/**
 * Releases CPU staging buffers on a `DataTexture` after its next WebGL upload while preserving
 * `image.width`/`height` and mipmap dimensions for VRAM estimation. Released textures require
 * `rehydrateCpu` or reload before setting `needsUpdate = true`.
 * @template {THREE.Texture} T
 * @param {T} tex - Target texture (`isDataTexture` required).
 * @returns {T} The same texture instance.
 */
export function attachCpuReleaseOnUpload(tex) {
  const t = /** @type {any} */ (tex);
  if (t?.isDataTexture) {
    const prev = t.onUpdate;
    t.onUpdate = () => {
      if (t.image) t.image.data = null;
      if (t.mipmaps) for (const m of t.mipmaps) if (m) m.data = null;
      if (t.source) t.source.dataReady = false;
      t.onUpdate = prev || null;
      if (prev) prev(t);
    };
  }
  return tex;
}
function resolveExpectedMipLevels(w, h, mipLevels) {
  const capped = Number.isFinite(mipLevels) && mipLevels >= 2 ? Math.floor(mipLevels) : 0;
  return capped >= 2 ? Math.min(capped, 1 + Math.floor(Math.log2(Math.max(1, w, h)))) : 0;
}

const r8Opts = (tex, ex, mipmaps) => ({
  wrapS: ex.wrapS ?? tex.wrapS ?? THREE.RepeatWrapping,
  wrapT: ex.wrapT ?? tex.wrapT ?? THREE.RepeatWrapping,
  flipY: ex.flipY ?? tex.flipY,
  repeat: ex.repeat ?? tex.repeat,
  mipmaps,
  mipLevels: ex.mipLevels,
});

function ensureRedFormatMips(tex, extraOpts = {}) {
  if (!extraOpts.mipmaps) return tex;
  const img = tex.image;
  const w = img?.naturalWidth || img?.width || 0;
  const h = img?.naturalHeight || img?.height || 0;
  const expectedLevels = resolveExpectedMipLevels(w, h, extraOpts.mipLevels);
  const hasMips =
    tex.minFilter === THREE.LinearMipmapLinearFilter &&
    (expectedLevels === 0 ? Boolean(tex.generateMipmaps) : (tex.mipmaps?.length ?? 0) >= expectedLevels);
  if (hasMips || w <= 0 || h <= 0 || !img?.data || img.data.length < w * h) return tex;
  const bytes = img.data instanceof Uint8Array ? img.data : new Uint8Array(img.data);
  return makeR8DataTex(bytes, w, h, r8Opts(tex, extraOpts, true));
}

function extractChannelR8(tex, ch, extraOpts = {}) {
  if (!tex) return null;
  if (tex.format === THREE.RedFormat) return ensureRedFormatMips(tex, extraOpts);
  const img = tex.image;
  const w = img?.naturalWidth || img?.width || 0;
  const h = img?.naturalHeight || img?.height || 0;
  if (w <= 0 || h <= 0) return null;
  const r8 = readTexChannelR8(img, w, h, ch);
  if (!r8) return null;
  return makeR8DataTex(r8, w, h, r8Opts(tex, extraOpts, extraOpts.mipmaps));
}
/**
 * Extracts the alpha channel (index `3`) from an RGBA height/ORMH texture into a mipmapped `R8` `DataTexture`.
 * @param {THREE.Texture | null | undefined} tex - Source RGBA or R8 texture.
 * @returns {THREE.DataTexture | THREE.Texture | null} Extracted R8 height texture or `null` if unavailable.
 */
export const extractHeightR8FromTexture = (tex) => extractChannelR8(tex, 3, { mipmaps: true, mipLevels: 3 });

/**
 * Extracts the red channel (index `0`) from a baked AO texture into a clamped `R8` `DataTexture` (`flipY = true`, `unpackAlignment = 1`).
 * @param {THREE.Texture | null | undefined} tex - Source RGBA or R8 texture.
 * @param {{ mipmaps?: boolean, mipLevels?: number }} [opts] - Mipmap toggle and WebGL2 level cap.
 * @returns {THREE.DataTexture | THREE.Texture | null} Extracted R8 AO atlas or `null`.
 */
export const extractRedR8FromTexture = (tex, { mipmaps = true, mipLevels = BAKED_AO_MIP_LEVELS } = {}) =>
  extractChannelR8(tex, 0, {
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    flipY: true,
    mipmaps,
    mipLevels: mipmaps ? mipLevels : 0,
    repeat: 1,
  });

/**
 * Creates a `1x1` pure-white (`255`) `R8` fallback `DataTexture` (`ClampToEdgeWrapping`, no mipmaps).
 * @returns {THREE.DataTexture} 1x1 white R8 texture.
 */
export const createFallbackWhiteR8Texture = () =>
  makeR8DataTex(new Uint8Array([255]), 1, 1, {
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    mipmaps: false,
  });

/** Shared 1x1 white R8 fallback texture bound when no sector baked AO atlas is active. */
export const FALLBACK_BAKED_AO_R8 = createFallbackWhiteR8Texture();
FALLBACK_BAKED_AO_R8.userData.bakedAo = true;

function eachBakedAo(materialsList, fn) {
  let n = 0;
  for (const mat of materialsList || []) {
    const u = mat?.userData?.bakedAoUniforms;
    if (!u) continue;
    fn(u);
    n++;
  }
  return n;
}

/**
 * Binds (or unbinds when null) a shared R8 baked AO atlas across existing materials (`+0` shader, `+0` draw call).
 * @param {Array<THREE.Material | null | undefined> | null | undefined} materialsList - Target materials.
 * @param {THREE.Texture | null} atlasTex - Baked AO R8 atlas, or `null` to bind `FALLBACK_BAKED_AO_R8`.
 * @param {number} [weight] - Blend weight in `[0, 1]` (defaults to `1.0` when `atlasTex` is provided, `0.0` otherwise).
 * @returns {number} Number of materials updated.
 */
export function bindBakedAoAtlasToMaterials(materialsList, atlasTex, weight = atlasTex ? 1.0 : 0.0) {
  const tex = atlasTex || FALLBACK_BAKED_AO_R8;
  const w = atlasTex ? clamp(Number.isFinite(weight) ? weight : 1.0, 0, 1) : 0.0;
  return eachBakedAo(materialsList, (u) => {
    u.uBakedAoMap.value = tex;
    u.uBakedAoWeight.value = w;
  });
}

/**
 * Updates only `uBakedAoWeight` (clamped `[0, 1]`) across bound materials during render-only anti-pop-in ramp.
 * @param {Array<THREE.Material | null | undefined> | null | undefined} materialsList - Target materials.
 * @param {number} weight - Target blend weight in `[0, 1]`.
 * @returns {number} Number of materials updated.
 */
export function setBakedAoMaterialsWeight(materialsList, weight) {
  const w = clamp(Number.isFinite(weight) ? weight : 0.0, 0, 1);
  return eachBakedAo(materialsList, (u) => {
    u.uBakedAoWeight.value = w;
  });
}

/**
 * Dev/audit guard: verifies every mesh carrying `aAoUv` on a hydrated baked-AO material declares a matching `aoAtlasId`.
 * @param {THREE.Object3D | null | undefined} root - Scene or object subtree root to traverse.
 * @returns {string[]} List of human-readable mismatch diagnostics (empty when valid).
 */
export function validateBakedAoBindings(root) {
  const mismatches = [];
  if (typeof root?.traverse !== 'function') return mismatches;
  root.traverse((/** @type {any} */ obj) => {
    if (!obj.isMesh || !obj.geometry?.attributes?.aAoUv) return;
    const expected = obj.userData?.aoAtlasId || obj.geometry.userData?.aoAtlasId || null;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      const u = mat?.userData?.bakedAoUniforms;
      if (!u || u.uBakedAoWeight.value <= 0.0) continue;
      const actual = u.uBakedAoMap.value?.name || '<unnamed>';
      if (!expected) {
        mismatches.push(`${obj.name || obj.type}: aAoUv on '${actual}' without aoAtlasId`);
      } else if (actual !== expected) {
        mismatches.push(`${obj.name || obj.type}: '${actual}' != '${expected}'`);
      }
    }
  });
  return mismatches;
}
/**
 * Builds an `RGBA8` radial Gaussian-like contact AO decal texture (white RGB, soft falloff alpha).
 * @param {number} [size=DEFAULT_CONTACT_AO_SIZE_PX] - Square texture dimension in texels (`px`).
 * @returns {THREE.DataTexture} Clamped mipmapped contact AO texture.
 */
export function buildRadialContactAoTexture(size = DEFAULT_CONTACT_AO_SIZE_PX) {
  const [data, invHalf] = [new Uint8Array(size * size * 4), 2 / (size - 1)];
  for (let y = 0; y < size; y++) {
    const dy = y * invHalf - 1;
    for (let x = 0; x < size; x++) {
      const dx = x * invHalf - 1;
      const r2 = dx * dx + dy * dy;
      const ef = clamp(1 - r2, 0, 1);
      const o = (y * size + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = 255;
      data[o + 3] = toByte(Math.exp(-r2 * 2.65) * ef * ef);
    }
  }
  return makeDataTex(data, size, THREE.ClampToEdgeWrapping);
}
