/**
 * Compact gzipped binary container (`IBBH` v1) for archived multi-platform benchmark history
 * (`docs/public/data/benchmarks-history.bin`). Keeps 2.28 MB of benchmark JSON out of the
 * VitePress JS bundle while verifying integrity via Magic + IEEE-802.3 CRC32.
 *
 * Layout (little-endian, gzipped on disk):
 *   [0..11]  12-byte header:
 *     0..3   Magic 'IBBH' (0x48424249)
 *     4      version (Uint8 = 1)
 *     5..7   reserved (0)
 *     8..11  payloadCrc32 (Uint32 LE over [12..end])
 *   [12..end] UTF-8 minified JSON payload
 */

export const IBBH_MAGIC = 0x48424249; // 'IBBH' LE
export const IBBH_VERSION = 1;
export const IBBH_HEADER_BYTES = 12;
export const IBBH_MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024;

const _enc = new TextEncoder();
const _dec = new TextDecoder('utf-8', { fatal: true });

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function toU8(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('Expected ArrayBuffer or TypedArray');
}

function isGzip(u8) {
  return u8.byteLength >= 2 && u8[0] === 0x1f && u8[1] === 0x8b;
}

async function gunzipWeb(u8, maxBytes) {
  if (!isGzip(u8)) return u8;
  const ds = new globalThis.DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  const writeP = writer
    .write(u8)
    .then(() => writer.close())
    .catch(() => {});
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`IBBH payload exceeds safety limit (${maxBytes} bytes)`);
    }
    chunks.push(value);
  }
  await writeP;
  const out = new Uint8Array(total);
  let pos = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], pos);
    pos += chunks[i].byteLength;
  }
  return out;
}

/** Encodes a benchmarks-history report object into uncompressed binary `IBBH` v1 bytes. */
export function encodeBenchmarksHistoryBinary(report) {
  const payload = _enc.encode(JSON.stringify(report));
  const out = new Uint8Array(IBBH_HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer);
  out.set(payload, IBBH_HEADER_BYTES);
  const checksum = crc32(out, IBBH_HEADER_BYTES, out.byteLength);
  view.setUint32(0, IBBH_MAGIC, true);
  view.setUint8(4, IBBH_VERSION);
  view.setUint8(5, 0);
  view.setUint16(6, 0, true);
  view.setUint32(8, checksum, true);
  return out;
}

/** Decodes uncompressed `IBBH` v1 binary bytes back into the benchmarks-history report object. */
export function decodeBenchmarksHistoryBinary(input) {
  const bytes = toU8(input);
  if (bytes.byteLength < IBBH_HEADER_BYTES) throw new Error('IBBH payload truncated');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== IBBH_MAGIC) throw new Error('Invalid IBBH magic');
  const ver = view.getUint8(4);
  if (ver !== IBBH_VERSION) throw new Error(`Unsupported IBBH version: ${ver}`);
  const expectedCrc = view.getUint32(8, true);
  if (crc32(bytes, IBBH_HEADER_BYTES, bytes.byteLength) !== expectedCrc) {
    throw new Error('IBBH CRC32 mismatch');
  }
  return JSON.parse(_dec.decode(bytes.subarray(IBBH_HEADER_BYTES)));
}

/** Auto-decompresses (gzip or raw) and decodes `IBBH` binary bytes asynchronously (browser + Node). */
export async function decompressBenchmarksHistoryBinary(input, { maxBytes = IBBH_MAX_DECOMPRESSED_BYTES } = {}) {
  const raw = await gunzipWeb(toU8(input), maxBytes);
  return decodeBenchmarksHistoryBinary(raw);
}
