// @ts-check
/**
 * Compact binary codec (`IBBN` v1) & runtime cache for precomputed Baked Bent Normals (`aBentOct`, SNorm16x2).
 * Zero Three.js / DOM dependencies: shared by runtime boot, offline baker, and CI verification.
 */

export const AO_BENT_MAGIC = 0x4e424249; // 'IBBN' little-endian
export const AO_BENT_VERSION = 1;
export const AO_BENT_URL = 'assets/ao/bent.bin';

const HEADER_BYTES = 12;
const MIN_ENTRY_BYTES = 12;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let precomputedBentMap = null;
let inFlightPromise = null;
let warnedLoadFailure = false;

const align4 = (n) => (n + 3) & ~3;

const parseGeomHashU32 = (h) => {
  if (typeof h === 'number') return h >>> 0;
  if (typeof h === 'string') return Number.parseInt(h, 16) >>> 0;
  return 0;
};

const formatGeomHashHex = (u32) => `0x${(u32 >>> 0).toString(16).padStart(8, '0')}`;

/** Encodes a 3D unit vector into signed-normalized 16-bit octahedral coordinates (reserving `(0,0)` as unbound sentinel). */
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

/** Decodes signed-normalized 16-bit octahedral coordinates back into a unit 3D vector. */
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

/** Encodes precomputed per-entity Int16 octahedral bent normals into a deterministic `IBBN` v1 ArrayBuffer. */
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

/** Decodes an `IBBN` v1 ArrayBuffer into a Map keyed by `entityId` with zero-copy Int16Array views. */
export function decodeAoBentBinary(buffer) {
  if (!buffer || buffer.byteLength < HEADER_BYTES) {
    throw new Error('[aoBentBinary] Buffer too small for IBBN header');
  }
  const buf = ArrayBuffer.isView(buffer)
    ? buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    : buffer;
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  if (view.getUint32(0, true) !== AO_BENT_MAGIC) throw new Error('[aoBentBinary] Invalid IBBN magic');
  const version = view.getUint32(4, true);
  if (version !== AO_BENT_VERSION) throw new Error(`[aoBentBinary] Unsupported IBBN version ${version}`);
  const count = view.getUint32(8, true);
  if (count * MIN_ENTRY_BYTES > buf.byteLength - HEADER_BYTES) {
    throw new Error(`[aoBentBinary] Invalid entity count ${count} for buffer size ${buf.byteLength}`);
  }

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

export const setPrecomputedAoBentMap = (map) => {
  precomputedBentMap = map instanceof Map ? map : null;
};

export const clearPrecomputedAoBentMap = () => {
  precomputedBentMap = null;
  inFlightPromise = null;
  warnedLoadFailure = false;
};

export const getPrecomputedAoBent = (entityId) =>
  entityId && precomputedBentMap ? precomputedBentMap.get(entityId) || null : null;

/**
 * Loads & installs the precomputed `assets/ao/bent.bin` cache (deduplicated).
 * Races against `timeoutMs` so slow networks fall back cleanly to geometric normals (`aBentOct` absent)
 * without blocking boot.
 */
export async function loadPrecomputedAoBent(
  url = AO_BENT_URL,
  fetchImpl = globalThis.fetch,
  { timeoutMs = 1200 } = {}
) {
  if (precomputedBentMap) return precomputedBentMap;
  if (!inFlightPromise) {
    inFlightPromise = (async () => {
      try {
        const win = /** @type {import('../core/types.js').WindowExtended | undefined} */ (globalThis.window);
        const raw = win?.__AO_BENT_PROMISE__
          ? await win.__AO_BENT_PROMISE__
          : typeof fetchImpl === 'function'
            ? await fetchImpl(url).then((r) => (r?.ok ? r.arrayBuffer() : null))
            : null;
        if (!raw) return null;
        precomputedBentMap = decodeAoBentBinary(raw);
        return precomputedBentMap;
      } catch (err) {
        if (!warnedLoadFailure) {
          warnedLoadFailure = true;
          console.warn(
            '[aoBentBinary] Precomputed Bent Normals load failed, falling back to geometric normals:',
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
