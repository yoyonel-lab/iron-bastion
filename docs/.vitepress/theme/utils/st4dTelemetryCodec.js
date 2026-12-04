/**
 * Compact binary container (`ST4T` v1) for ST4D headless telemetry (`docs/public/data/st4d.telemetry.bin`).
 * Pure zero-dependency module (browser + Node).
 *
 * Layout (little-endian, gzipped on disk):
 *   [0..15]  16-byte header:
 *     0..3   Magic 'ST4T' (0x54345453)
 *     4      version (Uint8 = 1)
 *     5..7   reserved (0)
 *     8..11  headerJsonLen (Uint32 LE)
 *     12..15 payloadCrc32 (Uint32 LE, IEEE 802.3 CRC32 over [16..end])
 *   [16 .. 16+headerJsonLen-1]  UTF-8 JSON header (schema, kindList, obsKindList, runs meta + events)
 *   [+totalFrames*2]            Uint16 LE frame lengths across all runs
 *   [+totalNums*4]              4 transposed byte planes of Int32 (Math.round(val * 100), exact 0.01 precision)
 */

export const ST4T_MAGIC = 0x54345453; // 'ST4T' LE
export const ST4T_VERSION = 1;
export const ST4T_HEADER_BYTES = 16;
export const ST4T_MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024;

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
      throw new Error(`ST4T payload exceeds safety limit (${maxBytes} bytes)`);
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

/** Encodes a `st4d.telemetry.v2` object into uncompressed binary `ST4T` v1 bytes. */
export function encodeSt4dTelemetryBinary(telemetry) {
  const runs = Array.isArray(telemetry?.runs) ? telemetry.runs : [];
  let totalFrames = 0;
  let totalNums = 0;
  const runMetas = runs.map((r) => {
    const frames = Array.isArray(r.frames) ? r.frames : [];
    totalFrames += frames.length;
    for (let i = 0; i < frames.length; i++) totalNums += frames[i].length;
    return {
      level: r.level,
      label: r.label,
      simulatedUntil: r.simulatedUntil,
      events: r.events || [],
      frameCount: frames.length,
    };
  });

  const headerObj = {
    schema: telemetry.schema || 'st4d.telemetry.v2',
    method: telemetry.method || '',
    fixedDt: telemetry.fixedDt ?? 1 / 60,
    stride: telemetry.stride ?? 3,
    sampleHz: telemetry.sampleHz ?? 20,
    seeds: telemetry.seeds || {},
    kindList: telemetry.kindList || [],
    obsKindList: telemetry.obsKindList || [],
    runs: runMetas,
  };
  const headerBytes = _enc.encode(JSON.stringify(headerObj));
  const totalBytes = ST4T_HEADER_BYTES + headerBytes.byteLength + totalFrames * 2 + totalNums * 4;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  let off = ST4T_HEADER_BYTES;
  out.set(headerBytes, off);
  off += headerBytes.byteLength;

  let fi = 0;
  for (let ri = 0; ri < runs.length; ri++) {
    const frames = runs[ri].frames || [];
    for (let j = 0; j < frames.length; j++) {
      view.setUint16(off + fi * 2, frames[j].length, true);
      fi++;
    }
  }
  off += totalFrames * 2;

  const p0 = off;
  const p1 = off + totalNums;
  const p2 = off + totalNums * 2;
  const p3 = off + totalNums * 3;
  let idx = 0;
  for (let ri = 0; ri < runs.length; ri++) {
    const frames = runs[ri].frames || [];
    for (let j = 0; j < frames.length; j++) {
      const f = frames[j];
      for (let k = 0; k < f.length; k++) {
        const q = Math.round(f[k] * 100) | 0;
        out[p0 + idx] = q & 0xff;
        out[p1 + idx] = (q >>> 8) & 0xff;
        out[p2 + idx] = (q >>> 16) & 0xff;
        out[p3 + idx] = (q >>> 24) & 0xff;
        idx++;
      }
    }
  }

  const checksum = crc32(out, ST4T_HEADER_BYTES, totalBytes);
  view.setUint32(0, ST4T_MAGIC, true);
  view.setUint8(4, ST4T_VERSION);
  view.setUint8(5, 0);
  view.setUint16(6, 0, true);
  view.setUint32(8, headerBytes.byteLength, true);
  view.setUint32(12, checksum, true);
  return out;
}

/** Decodes uncompressed `ST4T` v1 binary bytes back into the exact `st4d.telemetry.v2` JS object. */
export function decodeSt4dTelemetryBinary(input) {
  const bytes = toU8(input);
  if (bytes.byteLength < ST4T_HEADER_BYTES) throw new Error('ST4T payload truncated');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== ST4T_MAGIC) throw new Error('Invalid ST4T magic');
  const ver = view.getUint8(4);
  if (ver !== ST4T_VERSION) throw new Error(`Unsupported ST4T version: ${ver}`);
  const headerJsonLen = view.getUint32(8, true);
  const expectedCrc = view.getUint32(12, true);
  if (ST4T_HEADER_BYTES + headerJsonLen > bytes.byteLength) throw new Error('ST4T header overflow');
  if (crc32(bytes, ST4T_HEADER_BYTES, bytes.byteLength) !== expectedCrc) {
    throw new Error('ST4T CRC32 mismatch');
  }

  const header = JSON.parse(_dec.decode(bytes.subarray(ST4T_HEADER_BYTES, ST4T_HEADER_BYTES + headerJsonLen)));
  let off = ST4T_HEADER_BYTES + headerJsonLen;

  let totalFrames = 0;
  for (let ri = 0; ri < header.runs.length; ri++) totalFrames += header.runs[ri].frameCount | 0;
  const frameLengths = new Uint16Array(totalFrames);
  let totalNums = 0;
  for (let i = 0; i < totalFrames; i++) {
    const len = view.getUint16(off + i * 2, true);
    frameLengths[i] = len;
    totalNums += len;
  }
  off += totalFrames * 2;
  if (off + totalNums * 4 !== bytes.byteLength) throw new Error('ST4T payload length mismatch');

  const p0 = off;
  const p1 = off + totalNums;
  const p2 = off + totalNums * 2;
  const p3 = off + totalNums * 3;
  let fi = 0;
  let idx = 0;
  const runs = header.runs.map((rm) => {
    const frames = new Array(rm.frameCount);
    for (let j = 0; j < rm.frameCount; j++) {
      const len = frameLengths[fi++];
      const arr = new Array(len);
      for (let k = 0; k < len; k++) {
        const q = bytes[p0 + idx] | (bytes[p1 + idx] << 8) | (bytes[p2 + idx] << 16) | (bytes[p3 + idx] << 24) | 0;
        arr[k] = q / 100;
        idx++;
      }
      frames[j] = arr;
    }
    return {
      level: rm.level,
      label: rm.label,
      frames,
      events: rm.events,
      simulatedUntil: rm.simulatedUntil,
    };
  });

  return {
    schema: header.schema,
    method: header.method,
    fixedDt: header.fixedDt,
    stride: header.stride,
    sampleHz: header.sampleHz,
    seeds: header.seeds,
    kindList: header.kindList,
    obsKindList: header.obsKindList,
    runs,
  };
}

/** Auto-decompresses (gzip or raw) and decodes `ST4T` binary bytes asynchronously (browser + Node). */
export async function decompressSt4dTelemetryBinary(input, { maxBytes = ST4T_MAX_DECOMPRESSED_BYTES } = {}) {
  const raw = await gunzipWeb(toU8(input), maxBytes);
  return decodeSt4dTelemetryBinary(raw);
}
