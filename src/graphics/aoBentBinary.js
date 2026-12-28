// @ts-check
/**
 * Compact binary codec (`IBBN` v1) & runtime cache for precomputed Baked Bent Normals (`aBentOct`, SNorm16x2).
 * Zero Three.js / DOM dependencies: shared by runtime boot, offline baker, and CI verification.
 */
import {
  align4,
  createPrecomputedBinaryCache,
  formatGeomHashHex,
  parseAoBinHeader,
  parseGeomHashU32,
} from './aoUv2Binary.js';

/** Little-endian magic number `'IBBN'` (`0x4e424249`). */
export const AO_BENT_MAGIC = 0x4e424249; // 'IBBN' little-endian
/** Binary format version for `IBBN` bent-normal archives. */
export const AO_BENT_VERSION = 1;
/** Default runtime asset URL for precomputed Baked Bent Normals. */
export const AO_BENT_URL = 'assets/ao/bent.bin';

const HEADER_BYTES = 12;
const textEncoder = new TextEncoder();

/**
 * @typedef {Object} AoBentEntry
 * @property {string} entityId - Unique entity/atlas identifier.
 * @property {string | number} geomHash - FNV-1a geometry hash (`0x...` hex or uint32).
 * @property {Uint32Array} [vertCounts] - Vertex counts per geometry slot.
 * @property {Int16Array[]} bentArrays - SNorm16x2 octahedral bent normals `[ix, iy, ...]` per geometry slot.
 */

/**
 * Encodes a 3D unit vector into signed-normalized 16-bit octahedral coordinates (reserving `(0,0)` as unbound sentinel).
 * Writes in-place into `outArr` when provided, and always returns `[ix, iy]`.
 * @param {number} nx - Normal X component.
 * @param {number} ny - Normal Y component.
 * @param {number} nz - Normal Z component.
 * @param {Int16Array | number[] | null} [outArr=null] - Optional destination typed array.
 * @param {number} [outOffset=0] - Destination index offset in `outArr`.
 * @returns {[number, number]} Quantized signed 16-bit octahedral coordinates in `[-32767, 32767]`.
 */
export function encodeOctahedralI16(nx, ny, nz, outArr = null, outOffset = 0) {
  const l1 = Math.abs(nx) + Math.abs(ny) + Math.abs(nz);
  if (l1 <= 1e-8) {
    if (outArr) {
      outArr[outOffset] = 1;
      outArr[outOffset + 1] = 0;
    }
    return [1, 0];
  }
  let x = nx / l1;
  let y = ny / l1;
  if (nz < 0) {
    const sx = x >= 0 ? 1 : -1;
    const sy = y >= 0 ? 1 : -1;
    const ox = (1 - Math.abs(y)) * sx;
    const oy = (1 - Math.abs(x)) * sy;
    x = ox;
    y = oy;
  }
  let ix = Math.max(-32767, Math.min(32767, Math.round(x * 32767)));
  const iy = Math.max(-32767, Math.min(32767, Math.round(y * 32767)));
  if (ix === 0 && iy === 0) ix = 1;
  if (outArr) {
    outArr[outOffset] = ix;
    outArr[outOffset + 1] = iy;
  }
  return [ix, iy];
}

/**
 * Decodes signed-normalized 16-bit octahedral coordinates back into a unit 3D vector.
 * @param {number} ix - Quantized octahedral X in `[-32767, 32767]`.
 * @param {number} iy - Quantized octahedral Y in `[-32767, 32767]`.
 * @returns {[number, number, number]} Normalized 3D direction `[nx, ny, nz]`.
 */
export function decodeOctahedralI16(ix, iy) {
  const x = ix / 32767;
  const y = iy / 32767;
  const z = 1 - Math.abs(x) - Math.abs(y);
  const t = Math.max(-z, 0);
  const vx = x + (x >= 0 ? -t : t);
  const vy = y + (y >= 0 ? -t : t);
  const len = Math.hypot(vx, vy, z) || 1;
  return [vx / len, vy / len, z / len];
}

function measureEntryBytes(entry, idBytes) {
  const geoCount = entry.bentArrays.length;
  let totalShorts = 0;
  for (let i = 0; i < geoCount; i++) totalShorts += entry.bentArrays[i].length;
  const metaSize = 2 + idBytes.length + 4 + 2 + geoCount * 4;
  return align4(metaSize) + align4(totalShorts * 2);
}

/**
 * Encodes precomputed per-entity Int16 octahedral bent normals into a deterministic `IBBN` v1 ArrayBuffer.
 * @param {AoBentEntry[]} entries - Ordered entity bent-normal entries.
 * @returns {ArrayBuffer} 4-byte aligned `IBBN` binary buffer.
 */
export function encodeAoBentBinary(entries) {
  const encodedIds = entries.map((e) => textEncoder.encode(e.entityId));
  let totalBytes = HEADER_BYTES;
  for (let i = 0; i < entries.length; i++) {
    totalBytes = align4(totalBytes);
    totalBytes += measureEntryBytes(entries[i], encodedIds[i]);
  }
  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  view.setUint32(0, AO_BENT_MAGIC, true);
  view.setUint32(4, AO_BENT_VERSION, true);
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
    view.setUint16(off, e.bentArrays.length, true);
    off += 2;
    for (let g = 0; g < e.bentArrays.length; g++) {
      view.setUint32(off, e.bentArrays[g].length >>> 1, true);
      off += 4;
    }
    off = align4(off);
    for (let g = 0; g < e.bentArrays.length; g++) {
      const src = e.bentArrays[g];
      new Int16Array(buf, off, src.length).set(src);
      off += align4(src.length * 2);
    }
  }
  return buf;
}

/**
 * Decodes an `IBBN` v1 ArrayBuffer into a Map keyed by `entityId` with zero-copy `Int16Array` views.
 * @param {ArrayBuffer | ArrayBufferView} buffer - Raw `IBBN` payload.
 * @returns {Map<string, AoBentEntry>} Decoded entity bent-normal map.
 */
export function decodeAoBentBinary(buffer) {
  const { buf, view, u8, count, textDecoder } = parseAoBinHeader(
    buffer,
    AO_BENT_MAGIC,
    AO_BENT_VERSION,
    'aoBentBinary',
    'IBBN'
  );
  const map = new Map();
  let off = HEADER_BYTES;
  for (let i = 0; i < count; i++) {
    off = align4(off);
    const idLen = view.getUint16(off, true);
    off += 2;
    const entityId = textDecoder.decode(u8.subarray(off, off + idLen));
    off += idLen;
    const geomHash = formatGeomHashHex(view.getUint32(off, true));
    off += 4;
    const geoCount = view.getUint16(off, true);
    off += 2;
    const vertCounts = new Uint32Array(geoCount);
    for (let g = 0; g < geoCount; g++) {
      vertCounts[g] = view.getUint32(off, true);
      off += 4;
    }
    off = align4(off);
    const bentArrays = new Array(geoCount);
    for (let g = 0; g < geoCount; g++) {
      const shorts = vertCounts[g] * 2;
      if (off + shorts * 2 > buf.byteLength) {
        throw new Error(`[aoBentBinary] Truncated IBBN data for '${entityId}'[${g}]`);
      }
      bentArrays[g] = new Int16Array(buf, off, shorts);
      off += align4(shorts * 2);
    }
    map.set(entityId, { entityId, geomHash, vertCounts, bentArrays });
  }
  return map;
}

const bentCache = createPrecomputedBinaryCache(
  decodeAoBentBinary,
  '__AO_BENT_PROMISE__',
  '[aoBentBinary] Precomputed Bent Normals load failed, falling back to geometric normals:',
  AO_BENT_URL
);

/**
 * Installs (or clears when non-Map) the in-memory precomputed bent-normal cache.
 * @param {Map<string, AoBentEntry> | null} map - Decoded `IBBN` map.
 * @returns {void}
 */
export const setPrecomputedAoBentMap = bentCache.set;

/**
 * Resets the precomputed bent-normal map, in-flight fetch promise, and warning flag.
 * @returns {void}
 */
export const clearPrecomputedAoBentMap = bentCache.clear;

/**
 * Retrieves a cached precomputed bent-normal entry by `entityId`, or `null` if unavailable.
 * @param {string | null | undefined} entityId - Entity/atlas identifier.
 * @returns {AoBentEntry | null} Cached entry or `null`.
 */
export const getPrecomputedAoBent = bentCache.get;

/**
 * Loads & installs the precomputed `assets/ao/bent.bin` cache (deduplicated).
 * Races against `timeoutMs` so slow networks fall back cleanly to geometric normals (`aBentOct` absent)
 * without blocking boot.
 * @param {string} [url=AO_BENT_URL] - Binary asset URL.
 * @param {typeof fetch} [fetchImpl=globalThis.fetch] - Fetch implementation (injectable for tests).
 * @param {{ timeoutMs?: number }} [opts] - Race timeout in milliseconds (`<= 0` awaits unbounded).
 * @returns {Promise<Map<string, AoBentEntry> | null>} Decoded cache map or `null` on timeout/failure.
 */
export const loadPrecomputedAoBent = bentCache.load;
