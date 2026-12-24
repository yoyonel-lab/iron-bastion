// @ts-check
/**
 * Compact binary codec (`IBUV` v1) & runtime cache for precomputed Baked AO UV2 buffers (`aAoUv`).
 * Zero Three.js / DOM dependencies: shared by runtime boot, offline baker, and CI verification.
 */

/** Little-endian magic number `'IBUV'` (`0x56554249`). */
export const AO_UV2_MAGIC = 0x56554249; // 'IBUV' little-endian
/** Binary format version for `IBUV` UV2 archives. */
export const AO_UV2_VERSION = 1;
/** Default runtime asset URL for precomputed Baked AO UV2 buffers. */
export const AO_UV2_URL = 'assets/ao/uv2.bin';

const HEADER_BYTES = 12;
const MIN_ENTRY_BYTES = 12;
/** Default boot race timeout (`ms`) before falling back to runtime unwrap. */
const DEFAULT_PREBAKED_TIMEOUT_MS = 1200;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let precomputedMap = null;
let inFlightPromise = null;
let warnedLoadFailure = false;

const align4 = (n) => (n + 3) & ~3;

const parseGeomHashU32 = (h) => {
  if (typeof h === 'number') return h >>> 0;
  if (typeof h === 'string') return Number.parseInt(h, 16) >>> 0;
  return 0;
};

const formatGeomHashHex = (u32) => `0x${(u32 >>> 0).toString(16).padStart(8, '0')}`;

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
  if (!buffer || buffer.byteLength < HEADER_BYTES) {
    throw new Error('[aoUv2Binary] Buffer too small for IBUV header');
  }
  const buf = ArrayBuffer.isView(buffer)
    ? buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    : buffer;
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  if (view.getUint32(0, true) !== AO_UV2_MAGIC) throw new Error('[aoUv2Binary] Invalid IBUV magic');
  const version = view.getUint32(4, true);
  if (version !== AO_UV2_VERSION) throw new Error(`[aoUv2Binary] Unsupported IBUV version ${version}`);
  const count = view.getUint32(8, true);
  if (count * MIN_ENTRY_BYTES > buf.byteLength - HEADER_BYTES) {
    throw new Error(`[aoUv2Binary] Invalid entity count ${count} for buffer size ${buf.byteLength}`);
  }

  const map = new Map();
  let off = HEADER_BYTES;
  for (let i = 0; i < count; i++) off = decodeAoUv2Entry(view, u8, buf, off, map);
  return map;
}

/**
 * Installs (or clears when non-Map) the in-memory precomputed UV2 cache.
 * @param {Map<string, AoUv2Entry> | null} map - Decoded `IBUV` map.
 * @returns {void}
 */
export const setPrecomputedAoUv2Map = (map) => {
  precomputedMap = map instanceof Map ? map : null;
};

/**
 * Resets the precomputed UV2 map, in-flight fetch promise, and warning flag.
 * @returns {void}
 */
export const clearPrecomputedAoUv2Map = () => {
  precomputedMap = null;
  inFlightPromise = null;
  warnedLoadFailure = false;
};

/**
 * Retrieves a cached precomputed UV2 entry by `entityId`, or `null` if unavailable.
 * @param {string | null | undefined} entityId - Entity/atlas identifier.
 * @returns {AoUv2Entry | null} Cached entry or `null`.
 */
export const getPrecomputedAoUv2 = (entityId) =>
  entityId && precomputedMap ? precomputedMap.get(entityId) || null : null;

/**
 * Loads & installs the precomputed `assets/ao/uv2.bin` cache (deduplicated).
 * Races against `timeoutMs` so slow networks fall back to 1B (`hintPpm`) without blocking boot,
 * while still installing the decoded map if the fetch completes later for S2/S3.
 * @param {string} [url=AO_UV2_URL] - Binary asset URL.
 * @param {typeof fetch} [fetchImpl=globalThis.fetch] - Fetch implementation (injectable for tests).
 * @param {{ timeoutMs?: number }} [opts] - Race timeout in milliseconds (`<= 0` awaits unbounded).
 * @returns {Promise<Map<string, AoUv2Entry> | null>} Decoded cache map or `null` on timeout/failure.
 */
export async function loadPrecomputedAoUv2(
  url = AO_UV2_URL,
  fetchImpl = globalThis.fetch,
  { timeoutMs = DEFAULT_PREBAKED_TIMEOUT_MS } = {}
) {
  if (precomputedMap) return precomputedMap;
  if (!inFlightPromise) {
    inFlightPromise = (async () => {
      try {
        const win = /** @type {import('../core/types.js').WindowExtended | undefined} */ (globalThis.window);
        const raw = win?.__AO_UV2_PROMISE__
          ? await win.__AO_UV2_PROMISE__
          : typeof fetchImpl === 'function'
            ? await fetchImpl(url).then((r) => (r?.ok ? r.arrayBuffer() : null))
            : null;
        if (!raw) return null;
        precomputedMap = decodeAoUv2Binary(raw);
        return precomputedMap;
      } catch (err) {
        if (!warnedLoadFailure) {
          warnedLoadFailure = true;
          console.warn(
            '[aoUv2Binary] Precomputed UV2 load failed, falling back to runtime unwrap:',
            err?.message || err
          );
        }
        return null;
      } finally {
        inFlightPromise = null;
      }
    })();
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return inFlightPromise;
  let timer = null;
  try {
    return await Promise.race([
      inFlightPromise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
        /** @type {any} */ (timer)?.unref?.();
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
