/**
 * Zero-dependency SSOT for pre-baked procedural texture specs (`assets/textures/proc/`).
 * Shared by `bootPrefetch.js` (zero Three.js), `proceduralTexturePrebake.js`, and `scripts/bake_procedural_textures.mjs`.
 */

export const PROC_TEX_BASE_URL = 'assets/textures/proc/';
export const PROC_TEX_SIZES = Object.freeze([256, 128]);
export const PROC_TEX_PIPELINE_VERSION = 1;

/**
 * Each entry defines one pre-baked WebP texture:
 * - `key`: property name on the `textures` object returned by `buildTextures()`
 * - `file`: filename inside `assets/textures/proc/<size>/`
 * - `wave`: 1 (boot critical) or 2 (deferred Sector 3)
 * - `encoding`: `'lossless'` (`cwebp -lossless -exact -z 9`, mandatory for ORMH & oceanFoam alpha-data maps) or `'q92'` (`cwebp -q 92 -m 6` for opaque albedo/normal maps)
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
    file: 'arwing_white_ormh.webp',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
    channel: 0,
  }),
  Object.freeze({
    key: 'arwingBlueOrmhMap',
    file: 'arwing_blue_ormh.webp',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
    channel: 0,
  }),
  Object.freeze({
    key: 'venomOrmhMap',
    file: 'venom_ormh.webp',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
    channel: 0,
  }),
  Object.freeze({
    key: 'armorMap',
    file: 'armor_albedo.webp',
    wave: 1,
    encoding: 'lossless',
    srgb: true,
    flipY: true,
    repeat: 2,
  }),
  Object.freeze({
    key: 'armorNormalMap',
    file: 'armor_normal.webp',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 2,
  }),
  Object.freeze({
    key: 'armorOrmhMap',
    file: 'armor_ormh.webp',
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
    file: 'radome_albedo.webp',
    wave: 1,
    encoding: 'lossless',
    srgb: true,
    flipY: false,
    repeat: 1,
    fixedSize: 128,
  }),
  Object.freeze({
    key: 'radomeNormalMap',
    file: 'radome_normal.webp',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
    fixedSize: 128,
  }),
  Object.freeze({
    key: 'radomeOrmhMap',
    file: 'radome_ormh.webp',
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
    file: 'rock_albedo.webp',
    wave: 1,
    encoding: 'lossless',
    srgb: true,
    flipY: true,
    repeat: 1,
  }),
  Object.freeze({
    key: 'rockNormalMap',
    file: 'rock_normal.webp',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
  }),
  Object.freeze({
    key: 'rockOrmhMap',
    file: 'rock_ormh.webp',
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
    file: 'ocean_normal.webp',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
  }),
  Object.freeze({
    key: 'oceanFoamMap',
    file: 'ocean_foam.webp',
    wave: 1,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
  }),
  // Wave 2 — Deferred Sector 3
  Object.freeze({
    key: 'foliageMap',
    file: 'foliage_albedo.webp',
    wave: 2,
    encoding: 'lossless',
    srgb: true,
    flipY: true,
    repeat: 2,
  }),
  Object.freeze({
    key: 'foliageNormalMap',
    file: 'foliage_normal.webp',
    wave: 2,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 1,
  }),
  Object.freeze({
    key: 'foliageOrmhMap',
    file: 'foliage_ormh.webp',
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
    file: 'bark_albedo.webp',
    wave: 2,
    encoding: 'lossless',
    srgb: true,
    flipY: true,
    repeat: 1,
  }),
  Object.freeze({
    key: 'barkOrmhMap',
    file: 'bark_ormh.webp',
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
    file: 'boa_scale_albedo.webp',
    wave: 2,
    encoding: 'lossless',
    srgb: true,
    flipY: true,
    repeat: 2,
  }),
  Object.freeze({
    key: 'boaScaleNormalMap',
    file: 'boa_scale_normal.webp',
    wave: 2,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 2,
  }),
  Object.freeze({
    key: 'boaScaleOrmhMap',
    file: 'boa_scale_ormh.webp',
    wave: 2,
    encoding: 'lossless',
    srgb: false,
    flipY: false,
    repeat: 2,
    channel: 0,
    heightKey: 'boaScaleHeightMap',
  }),
]);

export const getProcTexSpecsForWave = (wave) => PROC_TEX_SPECS.filter((s) => s.wave === wave);

export const buildProcTexUrl = (spec, size, baseUrl = PROC_TEX_BASE_URL) => `${baseUrl}${size}/${spec.file}`;

export const buildProcTexPackUrl = (wave, size, baseUrl = PROC_TEX_BASE_URL) => `${baseUrl}w${wave}-${size}.ibtx`;

const IBTX_MAGIC = [0x49, 0x42, 0x54, 0x58]; // "IBTX"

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

const MOBILE_COMPACT_PRESETS = new Set(['MOBILE', 'PERFORMANCE', 'PERF', 'BALANCED']);

export function resolvePrefetchProcTexSize(win = globalThis.window, storageKey = 'iron_bastion_v6_settings') {
  if (!win) return 256;
  const urlPreset = new URLSearchParams(win.location?.search || '').get('preset');
  const isCoarse = Boolean(win.matchMedia?.('(pointer: coarse)')?.matches);
  let preset = urlPreset ? String(urlPreset).toUpperCase() : '';
  if (!preset) {
    try {
      const raw = win.localStorage?.getItem?.(storageKey);
      if (raw) preset = String(JSON.parse(raw)?.preset || '').toUpperCase();
    } catch {
      preset = '';
    }
  }
  if (preset === 'MOBILE') return 128;
  if (isCoarse && (!preset || MOBILE_COMPACT_PRESETS.has(preset))) return 128;
  return 256;
}
