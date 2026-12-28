// @ts-check
/**
 * Compact binary codec (`IBUV` v1) & runtime cache for precomputed Baked AO UV2 buffers (`aAoUv`).
 * Zero Three.js / DOM dependencies: shared by runtime boot, offline baker, and CI verification.
 */
import { DEFAULT_PREBAKED_TIMEOUT_MS } from '../core/time.js';

/** Little-endian magic number `'IBUV'` (`0x56554249`). */
export const AO_UV2_MAGIC = 0x56554249; // 'IBUV' little-endian
/** Binary format version for `IBUV` UV2 archives. */
export const AO_UV2_VERSION = 1;
/** Default runtime asset URL for precomputed Baked AO UV2 buffers. */
export const AO_UV2_URL = 'assets/ao/uv2.bin';

const HEADER_BYTES = 12;
const MIN_ENTRY_BYTES = 12;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Rounds a byte offset up to the next 4-byte boundary. @param {number} n @returns {number} */
export const align4 = (n) => (n + 3) & ~3;
/** Parses a geometry FNV-1a hash (hex string or uint32) into an unsigned 32-bit integer. @param {string | number} h @returns {number} */
export const parseGeomHashU32 = (h) =>
  typeof h === 'number' ? h >>> 0 : typeof h === 'string' ? Number.parseInt(h, 16) >>> 0 : 0;
/** Formats an unsigned 32-bit geometry hash as `0x` zero-padded hex. @param {number} u32 @returns {string} */
export const formatGeomHashHex = (u32) => `0x${(u32 >>> 0).toString(16).padStart(8, '0')}`;

/**
 * Validates and slices an `IBUV`/`IBBN` binary header into `{ buf, view, u8, count, textDecoder }`.
 * @param {ArrayBuffer | ArrayBufferView} buffer
 * @param {number} magic
 * @param {number} expectedVer
 * @param {string} tag
 * @param {string} fmt
 */
export function parseAoBinHeader(buffer, magic, expectedVer, tag, fmt) {
  if (!buffer || buffer.byteLength < HEADER_BYTES) throw new Error(`[${tag}] Buffer too small for ${fmt} header`);
  const buf = ArrayBuffer.isView(buffer)
    ? buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    : buffer;
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  if (view.getUint32(0, true) !== magic) throw new Error(`[${tag}] Invalid ${fmt} magic`);
  const version = view.getUint32(4, true);
  if (version !== expectedVer) throw new Error(`[${tag}] Unsupported ${fmt} version ${version}`);
  const count = view.getUint32(8, true);
  if (count * MIN_ENTRY_BYTES > buf.byteLength - HEADER_BYTES)
    throw new Error(`[${tag}] Invalid entity count ${count} for buffer size ${buf.byteLength}`);
  return { buf, view, u8, count, textDecoder };
}

function measureEntryBytes(entry, idBytes) {
  const geoCount = entry.uvArrays.length;
  let totalFloats = 0;
  for (let i = 0; i < geoCount; i++) totalFloats += entry.uvArrays[i].length;
  const metaSize = 2 + idBytes.length + 4 + 4 + 2 + geoCount * 4;
  return align4(metaSize) + totalFloats * 4;
}

/**
 * @typedef {Object} AoUv2Entry
 * @property {string} entityId - Unique entity/atlas identifier.
 * @property {string | number} geomHash - FNV-1a geometry hash (`0x...` hex or uint32).
 * @property {number} ppm - Packed texels per meter.
 * @property {Uint32Array} [vertCounts] - Vertex counts per geometry slot.
 * @property {Float32Array[]} uvArrays - Packed UV2 coordinates `[u, v, ...]` per geometry slot.
 */

/**
 * Encodes precomputed per-entity Float32 UV2 buffers into a deterministic `IBUV` v1 ArrayBuffer.
 * @param {AoUv2Entry[]} entries - Ordered entity UV2 entries.
 * @returns {ArrayBuffer} 4-byte aligned `IBUV` binary buffer.
 */
export function encodeAoUv2Binary(entries) {
  const encodedIds = entries.map((e) => textEncoder.encode(e.entityId));
  let totalBytes = HEADER_BYTES;
  for (let i = 0; i < entries.length; i++) {
    totalBytes = align4(totalBytes);
    totalBytes += measureEntryBytes(entries[i], encodedIds[i]);
  }
  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  view.setUint32(0, AO_UV2_MAGIC, true);
  view.setUint32(4, AO_UV2_VERSION, true);
  view.setUint32(8, entries.length, true);

  let off = HEADER_BYTES;
  for (let i = 0; i < entries.length; i++) {
    off = align4(off);
    const e = entries[i];
    const idBytes = encodedIds[i];
    view.setUint16(off, idBytes.length, true);
    off += 2;
    u8.set(idBytes, off);
    off += idBytes.length;
    view.setUint32(off, parseGeomHashU32(e.geomHash), true);
    off += 4;
    view.setFloat32(off, e.ppm, true);
    off += 4;
    view.setUint16(off, e.uvArrays.length, true);
    off += 2;
    for (let g = 0; g < e.uvArrays.length; g++) {
      view.setUint32(off, e.uvArrays[g].length >>> 1, true);
      off += 4;
    }
    off = align4(off);
    for (let g = 0; g < e.uvArrays.length; g++) {
      const src = e.uvArrays[g];
      new Float32Array(buf, off, src.length).set(src);
      off += src.length * 4;
    }
  }
  return buf;
}

function ensureAoUv2Bounds(offset, need, total) {
  if (offset + need > total) throw new Error('[aoUv2Binary] Truncated IBUV data');
}

function decodeAoUv2Entry(view, u8, buf, startOff, map) {
  let off = align4(startOff);
  ensureAoUv2Bounds(off, 2, buf.byteLength);
  const idLen = view.getUint16(off, true);
  off += 2;
  ensureAoUv2Bounds(off, idLen + 10, buf.byteLength);
  const entityId = textDecoder.decode(u8.subarray(off, off + idLen));
  off += idLen;
  const geomHash = formatGeomHashHex(view.getUint32(off, true));
  const ppm = view.getFloat32(off + 4, true);
  const geoCount = view.getUint16(off + 8, true);
  off += 10;
  ensureAoUv2Bounds(off, geoCount * 4, buf.byteLength);
  const vertCounts = new Uint32Array(geoCount);
  for (let g = 0; g < geoCount; g++) vertCounts[g] = view.getUint32(off + g * 4, true);
  off = align4(off + geoCount * 4);
  const uvArrays = new Array(geoCount);
  for (let g = 0; g < geoCount; g++) {
    const floats = vertCounts[g] * 2;
    ensureAoUv2Bounds(off, floats * 4, buf.byteLength);
    uvArrays[g] = new Float32Array(buf, off, floats);
    off += floats * 4;
  }
  map.set(entityId, { entityId, geomHash, ppm, vertCounts, uvArrays });
  return off;
}

/**
 * Decodes an `IBUV` v1 ArrayBuffer into a Map keyed by `entityId` with zero-copy `Float32Array` views.
 * @param {ArrayBuffer | ArrayBufferView} buffer - Raw `IBUV` payload.
 * @returns {Map<string, AoUv2Entry>} Decoded entity UV2 map.
 */
export function decodeAoUv2Binary(buffer) {
  const { buf, view, u8, count } = parseAoBinHeader(buffer, AO_UV2_MAGIC, AO_UV2_VERSION, 'aoUv2Binary', 'IBUV');
  const map = new Map();
  let off = HEADER_BYTES;
  for (let i = 0; i < count; i++) off = decodeAoUv2Entry(view, u8, buf, off, map);
  return map;
}

/**
 * Creates a deduplicated, timeout-raced in-memory cache for precomputed binary AO tables (`IBUV`/`IBBN`).
 * @template T
 * @param {(buf: ArrayBuffer | ArrayBufferView) => Map<string, T>} decode
 * @param {string} winKey
 * @param {string} warnMsg
 * @param {string} defaultUrl
 */
export function createPrecomputedBinaryCache(decode, winKey, warnMsg, defaultUrl) {
  let map = null;
  let inflight = null;
  let warned = false;
  return {
    set: (m) => {
      map = m instanceof Map ? m : null;
    },
    clear: () => {
      map = inflight = null;
      warned = false;
    },
    get: (id) => (id && map ? map.get(id) || null : null),
    async load(url = defaultUrl, fetchImpl = globalThis.fetch, { timeoutMs = DEFAULT_PREBAKED_TIMEOUT_MS } = {}) {
      if (map) return map;
      if (!inflight) {
        inflight = (async () => {
          try {
            const win = /** @type {Record<string, any> | undefined} */ (globalThis.window);
            const pref = win?.[winKey];
            const raw = pref
              ? await pref.finally(() => delete win[winKey])
              : typeof fetchImpl === 'function'
                ? await fetchImpl(url).then((r) => (r?.ok ? r.arrayBuffer() : null))
                : null;
            return raw ? (map = decode(raw)) : null;
          } catch (err) {
            if (!warned) {
              warned = true;
              console.warn(warnMsg, err?.message || err);
            }
            return null;
          } finally {
            inflight = null;
          }
        })();
      }
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return inflight;
      let timer = null;
      try {
        return await Promise.race([
          inflight,
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(null), timeoutMs);
            /** @type {any} */ (timer)?.unref?.();
          }),
        ]);
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    },
  };
}

const uv2Cache = createPrecomputedBinaryCache(
  decodeAoUv2Binary,
  '__AO_UV2_PROMISE__',
  '[aoUv2Binary] Precomputed UV2 load failed, falling back to runtime unwrap:',
  AO_UV2_URL
);

/**
 * Installs (or clears when non-Map) the in-memory precomputed UV2 cache.
 * @param {Map<string, AoUv2Entry> | null} map - Decoded `IBUV` map.
 * @returns {void}
 */
export const setPrecomputedAoUv2Map = uv2Cache.set;

/**
 * Resets the precomputed UV2 map, in-flight fetch promise, and warning flag.
 * @returns {void}
 */
export const clearPrecomputedAoUv2Map = uv2Cache.clear;

/**
 * Retrieves a cached precomputed UV2 entry by `entityId`, or `null` if unavailable.
 * @param {string | null | undefined} entityId - Entity/atlas identifier.
 * @returns {AoUv2Entry | null} Cached entry or `null`.
 */
export const getPrecomputedAoUv2 = uv2Cache.get;

/**
 * Loads & installs the precomputed `assets/ao/uv2.bin` cache (deduplicated).
 * Races against `timeoutMs` so slow networks fall back to 1B (`hintPpm`) without blocking boot,
 * while still installing the decoded map if the fetch completes later for S2/S3.
 * @param {string} [url=AO_UV2_URL] - Binary asset URL.
 * @param {typeof fetch} [fetchImpl=globalThis.fetch] - Fetch implementation (injectable for tests).
 * @param {{ timeoutMs?: number }} [opts] - Race timeout in milliseconds (`<= 0` awaits unbounded).
 * @returns {Promise<Map<string, AoUv2Entry> | null>} Decoded cache map or `null` on timeout/failure.
 */
export const loadPrecomputedAoUv2 = uv2Cache.load;
