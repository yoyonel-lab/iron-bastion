// @ts-check
/**
 * Zero-dependency SSOT for pre-baked procedural texture specs (`assets/textures/proc/`).
 * Shared by `bootPrefetch.js` (zero Three.js), `proceduralTexturePrebake.js`, and `scripts/bake_procedural_textures.mjs`.
 * All packs are encoded 100% WebP `-lossless -exact -z 9` for bit-exact parity (including alpha-data ORMH/foam & GGX normals).
 */
import { resolveProceduralTextureSize } from '../core/gpuBudgets.js';
import { SETTINGS_STORAGE_KEY } from '../core/storageKeys.js';

/** Base relative URL for pre-baked `.ibtx` procedural texture packs. */
export const PROC_TEX_BASE_URL = 'assets/textures/proc/';
/** Supported pre-baked procedural texture resolutions in px. */
export const PROC_TEX_SIZES = Object.freeze([256, 128]);
/** Binary `.ibtx` container format version checked by encoder/decoder. */
export const PROC_TEX_PIPELINE_VERSION = 1;

/**
 * Each entry defines one pre-baked lossless WebP texture packed into `w<wave>-<size>.ibtx`:
 * - `key`: property name on the `textures` object returned by `buildTextures()`
 * - `wave`: 1 (boot critical) or 2 (deferred Sector 3)
 * - `encoding`: `'lossless'` (`cwebp -lossless -exact -z 9`)
 * - `srgb`: true for color albedo maps
 * - `flipY`: true when the legacy `DataTexture` set `flipY = true` (handled via `imageOrientation: 'flipY'` in `createImageBitmap`)
 * - `repeat`: UV repeat scalar (default 1)
 * - `channel`: UV channel override when set (`0` for ORMH maps)
 * - `heightKey`: optional R8 height map property derived from the ORMH alpha channel
 * - `aliasKey`: optional property alias pointing to the same `THREE.Texture`
 * - `fixedSize`: optional fixed output dimension (e.g. `128` for `radome`)
 */
export const PROC_TEX_SPECS = Object.freeze([
  // Wave 1 — Boot critical
  Object.freeze({
    key: 'arwingWhiteOrmhMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
    channel: 0,
  }),
  Object.freeze({
    key: 'arwingWhiteNormalMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
  }),
  Object.freeze({
    key: 'arwingBlueOrmhMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
    channel: 0,
  }),
  Object.freeze({
    key: 'arwingBlueNormalMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
  }),
  Object.freeze({
    key: 'venomOrmhMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
    channel: 0,
  }),
  Object.freeze({
    key: 'armorMap',
    wave: 1,
    encoding: 'lossless',
    srgb: true,
    flipY: true,
    repeat: 2,
  }),
  Object.freeze({
    key: 'armorNormalMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 2,
  }),
  Object.freeze({
    key: 'armorOrmhMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 2,
    channel: 0,
    heightKey: 'armorHeightMap',
    aliasKey: 'armorRoughMap',
  }),
  Object.freeze({
    key: 'radomeMap',
    wave: 1,
    encoding: 'lossless',
    srgb: true,
    flipY: false,
    repeat: 1,
    fixedSize: 128,
  }),
  Object.freeze({
    key: 'radomeNormalMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
    fixedSize: 128,
  }),
  Object.freeze({
    key: 'radomeOrmhMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
    channel: 0,
    fixedSize: 128,
  }),
  Object.freeze({
    key: 'rockMap',
    wave: 1,
    encoding: 'lossless',
    srgb: true,
    flipY: true,
    repeat: 1,
  }),
  Object.freeze({
    key: 'rockNormalMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
  }),
  Object.freeze({
    key: 'rockOrmhMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
    channel: 0,
    heightKey: 'rockHeightMap',
  }),
  Object.freeze({
    key: 'oceanNormalMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
  }),
  Object.freeze({
    key: 'oceanFoamMap',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
  }),
  // Wave 2 — Deferred Sector 3
  Object.freeze({
    key: 'foliageMap',
    wave: 2,
    encoding: 'lossless',
    srgb: true,
    flipY: true,
    repeat: 2,
  }),
  Object.freeze({
    key: 'foliageNormalMap',
    wave: 2,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 2,
  }),
  Object.freeze({
    key: 'foliageOrmhMap',
    wave: 2,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 2,
    channel: 0,
    heightKey: 'foliageHeightMap',
  }),
  Object.freeze({
    key: 'barkMap',
    wave: 2,
    encoding: 'lossless',
    srgb: true,
    flipY: true,
    repeat: 1,
  }),
  Object.freeze({
    key: 'barkOrmhMap',
    wave: 2,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
    channel: 0,
    heightKey: 'barkHeightMap',
  }),
  Object.freeze({
    key: 'boaScaleMap',
    wave: 2,
    encoding: 'lossless',
    srgb: true,
    flipY: true,
    repeat: 2,
  }),
  Object.freeze({
    key: 'boaScaleNormalMap',
    wave: 2,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 2,
  }),
  Object.freeze({
    key: 'boaScaleOrmhMap',
    wave: 2,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 2,
    channel: 0,
    heightKey: 'boaScaleHeightMap',
  }),
]);

/**
 * Filters `PROC_TEX_SPECS` to entries belonging to boot `wave` (`1` = boot critical, `2` = deferred S3).
 * @param {number} wave
 * @returns {Array<(typeof PROC_TEX_SPECS)[number]>}
 */
export const getProcTexSpecsForWave = (wave) => PROC_TEX_SPECS.filter((s) => s.wave === wave);

/**
 * Formats the `.ibtx` asset URL for `(wave, size, baseUrl)`.
 * @param {number} wave
 * @param {number} size - Texture size in px.
 * @param {string} [baseUrl=PROC_TEX_BASE_URL]
 * @returns {string}
 */
export const buildProcTexPackUrl = (wave, size, baseUrl = PROC_TEX_BASE_URL) => `${baseUrl}w${wave}-${size}.ibtx`;

const IBTX_MAGIC = [0x49, 0x42, 0x54, 0x58]; // "IBTX"

/**
 * Encodes `{ key, bytes }` entries into a little-endian `.ibtx` binary pack (`IBTX` magic + u16 version + u16 count).
 * @param {Array<{ key: string, bytes: Uint8Array }>} entries
 * @returns {Uint8Array}
 */
export function encodeIbtxPack(entries) {
  const enc = new TextEncoder();
  const encoded = entries.map(({ key, bytes }) => ({ keyBytes: enc.encode(key), bytes }));
  let total = 8;
  for (const e of encoded) total += 2 + e.keyBytes.byteLength + 4 + e.bytes.byteLength;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set(IBTX_MAGIC, 0);
  dv.setUint16(4, PROC_TEX_PIPELINE_VERSION, true);
  dv.setUint16(6, encoded.length, true);
  let off = 8;
  for (const e of encoded) {
    dv.setUint16(off, e.keyBytes.byteLength, true);
    off += 2;
    out.set(e.keyBytes, off);
    off += e.keyBytes.byteLength;
    dv.setUint32(off, e.bytes.byteLength, true);
    off += 4;
    out.set(e.bytes, off);
    off += e.bytes.byteLength;
  }
  return out;
}

/**
 * Decodes an `.ibtx` binary buffer into a `Map<key, Uint8Array>` of zero-copy slice views.
 * Returns `null` on invalid magic, version mismatch, or truncated payload bounds.
 * @param {ArrayBuffer | Uint8Array} raw
 * @returns {Map<string, Uint8Array> | null}
 */
export function decodeIbtxPack(raw) {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (bytes.byteLength < 8) return null;
  for (let i = 0; i < 4; i++) if (bytes[i] !== IBTX_MAGIC[i]) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(4, true) !== PROC_TEX_PIPELINE_VERSION) return null;
  const count = dv.getUint16(6, true);
  const dec = new TextDecoder();
  const map = new Map();
  let off = 8;
  for (let i = 0; i < count; i++) {
    if (off + 2 > bytes.byteLength) return null;
    const keyLen = dv.getUint16(off, true);
    off += 2;
    if (off + keyLen + 4 > bytes.byteLength) return null;
    const key = dec.decode(bytes.subarray(off, off + keyLen));
    off += keyLen;
    const byteLen = dv.getUint32(off, true);
    off += 4;
    if (off + byteLen > bytes.byteLength) return null;
    map.set(key, bytes.subarray(off, off + byteLen));
    off += byteLen;
  }
  return map;
}

/**
 * Single-SSOT prefetch size resolver delegating to `resolveProceduralTextureSize()` in `gpuBudgets.js`.
 * Note: runs in `<head>` before WebGL2 context exists (`gpuProfile = null`), so fine-pointer TBDR devices
 * may still fall back cleanly if `GraphicEngine` resolves `128` (logged via `prebakedSizeMismatch`).
 * @param {Window | null | undefined} [win=globalThis.window]
 * @param {string} [storageKey='iron_bastion_v6_settings']
 * @returns {number} Target procedural texture resolution in px (`128 | 256`).
 */
export function resolvePrefetchProcTexSize(win = globalThis.window, storageKey = SETTINGS_STORAGE_KEY) {
  if (!win) return 256;
  const isCoarse = Boolean(win.matchMedia?.('(pointer: coarse)')?.matches);
  let preset = '';
  try {
    const raw = win.localStorage?.getItem?.(storageKey);
    if (raw) preset = String(JSON.parse(raw)?.preset || '').toUpperCase();
  } catch {
    preset = '';
  }
  if (!preset && isCoarse) preset = 'MOBILE';
  return resolveProceduralTextureSize({ preset: preset || 'HIGH' }, null, isCoarse);
}
