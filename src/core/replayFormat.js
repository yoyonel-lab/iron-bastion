/**
 * Compact versioned binary replay format (`IBR2` — Iron Bastion Replay v2).
 * Pure foundational module (zero DOM, zero Three.js, zero external dependencies).
 *
 * Layout (little-endian, Structure-of-Arrays for high DEFLATE/gzip compression):
 *   [0..31]  32-byte fixed header:
 *     0..3   Magic ASCII 'IBR2' (0x49, 0x42, 0x52, 0x32)
 *     4      version (Uint8 = 2)
 *     5      headerFlags (Uint8: bit0=mobileDebris, bit1=jumpToBoss, bit2=fixedVisualStep)
 *     6      startLevel (Uint8: 1..3)
 *     7      tickHz (Uint8: 60)
 *     8..11  seed (Uint32 LE)
 *     12..15 totalTicks (Uint32 LE)
 *     16..19 buildHash (Uint32 LE, FNV-1a 32-bit of commitShort or 0)
 *     20..23 metaLen (Uint32 LE, UTF-8 JSON length, <= 16384)
 *     24..27 payloadCrc32 (Uint32 LE, IEEE 802.3 CRC32 over [meta + SoA payload])
 *     28..31 reserved (Uint32 LE = 0)
 *   [32 .. 32+metaLen-1]   Optional UTF-8 JSON metadata
 *   [32+metaLen .. end]    SoA byte-plane columns (8 bytes/tick, see docs/specs/ibr2.ksy):
 *     sx_delta_hi/lo  2x Uint8Array(N)  16-bit mod delta of Int16 [-32767..32767] -> steerX in [-1, 1]
 *     sy_delta_hi/lo  2x Uint8Array(N)  16-bit mod delta of Int16 [-32767..32767] -> steerY in [-1, 1]
 *     boost           Uint8Array(N)     [0..255] -> boost in [0, 1]
 *     brake           Uint8Array(N)     [0..255] -> brake in [0, 1]
 *     flags_hi/lo     2x Uint8Array(N)  raw 16-bit LIVE_FLAG bitmask split hi/lo (non-delta)
 */

export const IBR2_MAGIC = 0x32524249; // 'IBR2' in little-endian Uint32
export const IBR2_VERSION = 2;
export const SIM_COMPAT_VERSION = 1;
export const IBR2_TICK_HZ = 60;
export const IBR2_HEADER_BYTES = 32;
export const IBR2_BYTES_PER_TICK = 8;
export const IBR2_MAX_META_BYTES = 16384;
export const IBR2_MAX_TICKS = 60 * 60 * 60 * 2; // 2h @ 60Hz (432,000 ticks)
export const IBR2_MAX_DECOMPRESSED_BYTES = 16 * 1024 * 1024; // 16 MiB anti-zip-bomb guard
export const IBR2_MAX_IMPORT_BYTES = 4 * 1024 * 1024; // 4 MiB (> max legal 3.31 MiB raw IBR2)
export const IBR2_MAX_CLOUD_UPLOAD_BYTES = 512 * 1024; // 512 KiB server upload cap (ADR-0012)
export const IBR2_MAX_META_DEPTH = 6;
export const IBR2_MAX_META_KEYS = 64;
export const LAST_REPLAY_STORAGE_KEY = 'iron_bastion_last_replay_ibr2';

const CLOUD_REPLAY_ID_RE = /^[a-f0-9]{16,32}$/;

/** Parses `?replay=cloud:<hex_id>` strictly without accepting traversal or arbitrary URLs. */
export function parseCloudReplayParam(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.toLowerCase().startsWith('cloud:')) return null;
  const id = trimmed.slice(6).trim().toLowerCase();
  return CLOUD_REPLAY_ID_RE.test(id) ? id : null;
}

/** Compares a replay's `simVersion` against current `SIM_COMPAT_VERSION` (ADR-0012 Option 4B). */
export function checkSimVersionCompat(simVersion, current = SIM_COMPAT_VERSION) {
  const cur = Number.isInteger(current) && current > 0 ? current : SIM_COMPAT_VERSION;
  const parsed = Number.parseInt(simVersion, 10);
  const replayVer = Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
  const compatible = replayVer === cur;
  return {
    compatible,
    replaySimVersion: replayVer,
    currentSimVersion: cur,
    badge: compatible ? `SIM v${replayVer}` : `SIM v${replayVer} ⚠`,
    warning: compatible ? '' : `SIM v${replayVer} ≠ v${cur} — DESYNC POSSIBLE`,
  };
}

/** Safely checks whether a saved local `.ibr2` replay exists in browser storage. */
export function hasSavedLocalReplay(storage = globalThis.localStorage) {
  try {
    return Boolean(storage?.getItem?.(LAST_REPLAY_STORAGE_KEY));
  } catch {
    return false;
  }
}

export const IBR2_HEADER_FLAG = Object.freeze({
  MOBILE_DEBRIS: 1 << 0,
  JUMP_TO_BOSS: 1 << 1,
  FIXED_VISUAL_STEP: 1 << 2,
});

export const IBR2_HEADER_FLAG_MASK = Object.values(IBR2_HEADER_FLAG).reduce((acc, bit) => acc | bit, 0);

export const LIVE_FLAG = Object.freeze({
  FIRE: 1 << 0,
  LOCK: 1 << 1,
  ROLL_L: 1 << 2,
  ROLL_R: 1 << 3,
  BOMB: 1 << 4,
  AUTO_FIRE: 1 << 5,
  SKIP_TRANSITION: 1 << 6,
  BANK_L: 1 << 7,
  BANK_R: 1 << 8,
  RETRY_SECTOR: 1 << 9,
  BOSS_DEBUG_JUMP: 1 << 10,
  CANCEL_INPUTS: 1 << 11,
});

export const LIVE_FLAG_MASK = Object.values(LIVE_FLAG).reduce((acc, bit) => acc | bit, 0);

export const AXIS_SCALE = 32767;
export const UNIT_SCALE = 255;

const DANGEROUS_META_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const _textEncoder = new TextEncoder();
const _textDecoder = new TextDecoder('utf-8', { fatal: true });

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

/** Computes IEEE-802.3 CRC32 over a Uint8Array slice. */
export function computeCrc32(bytes, start = 0, end = bytes.length) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** FNV-1a 32-bit hash for compact build commit fingerprinting in the binary header. */
export function hashBuildTag(tag) {
  if (typeof tag !== 'string' || tag.length === 0) return 0;
  let h = 0x811c9dc5;
  for (let i = 0; i < tag.length; i++) {
    h ^= tag.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Quantizes a bipolar axis in [-1, 1] to Int16 [-32767, +32767]. */
export function quantizeAxis(v) {
  const clamped = v < -1 ? -1 : v > 1 ? 1 : v || 0;
  return Math.round(clamped * AXIS_SCALE);
}

/** Dequantizes an Int16 sample back to IEEE-754 float in [-1, 1] (normalized +0). */
export function dequantizeAxis(q) {
  const clamped = q < -AXIS_SCALE ? -AXIS_SCALE : q > AXIS_SCALE ? AXIS_SCALE : q | 0;
  return clamped / AXIS_SCALE + 0;
}

/** Quantizes a unipolar trigger/throttle in [0, 1] to Uint8 [0, 255]. */
export function quantizeUnit(v) {
  const clamped = v < 0 ? 0 : v > 1 ? 1 : v || 0;
  return Math.round(clamped * UNIT_SCALE);
}

/** Dequantizes a Uint8 sample back to IEEE-754 float in [0, 1]. */
export function dequantizeUnit(q) {
  const clamped = q < 0 ? 0 : q > UNIT_SCALE ? UNIT_SCALE : q | 0;
  return clamped / UNIT_SCALE;
}

/** Normalizes ArrayBuffer or ArrayBufferView into a tightly sliced Uint8Array view. */
export function toUint8View(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('Expected ArrayBuffer or TypedArray');
}

/** Returns true if bytes begin with the gzip 2-byte magic header (0x1f 0x8b). */
export function isGzipBytes(input) {
  const bytes = toUint8View(input);
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

function writeDeltaInt16Planes(out, offset, arr, count) {
  let prev = 0;
  const hiOff = offset;
  const loOff = offset + count;
  for (let i = 0; i < count; i++) {
    const cur = arr[i] & 0xffff;
    const diff = (cur - prev) & 0xffff;
    out[hiOff + i] = diff >>> 8;
    out[loOff + i] = diff & 0xff;
    prev = cur;
  }
  return offset + count * 2;
}

function readDeltaInt16Planes(bytes, offset, count) {
  const out = new Int16Array(count);
  let prev = 0;
  const hiOff = offset;
  const loOff = offset + count;
  for (let i = 0; i < count; i++) {
    const diff = (bytes[hiOff + i] << 8) | bytes[loOff + i];
    prev = (prev + diff) & 0xffff;
    out[i] = (prev << 16) >> 16;
  }
  return out;
}

function writeUint16Planes(out, offset, arr, count) {
  const hiOff = offset;
  const loOff = offset + count;
  for (let i = 0; i < count; i++) {
    const v = arr[i] & 0xffff;
    out[hiOff + i] = v >>> 8;
    out[loOff + i] = v & 0xff;
  }
  return offset + count * 2;
}

function readUint16Planes(bytes, offset, count) {
  const out = new Uint16Array(count);
  const hiOff = offset;
  const loOff = offset + count;
  for (let i = 0; i < count; i++) {
    out[i] = (bytes[hiOff + i] << 8) | bytes[loOff + i];
  }
  return out;
}

function encodeMetaBytes(meta) {
  if (!meta || typeof meta !== 'object') return new Uint8Array(0);
  const raw = _textEncoder.encode(JSON.stringify(meta));
  if (raw.byteLength > IBR2_MAX_META_BYTES) {
    throw new Error(`IBR2 metadata exceeds ${IBR2_MAX_META_BYTES} bytes`);
  }
  return raw;
}

function packHeaderFlags(rec) {
  let f = 0;
  if (rec.debrisBudgetMode === 'mobile') f |= IBR2_HEADER_FLAG.MOBILE_DEBRIS;
  if (rec.jumpToBoss) f |= IBR2_HEADER_FLAG.JUMP_TO_BOSS;
  if (rec.fixedVisualStep) f |= IBR2_HEADER_FLAG.FIXED_VISUAL_STEP;
  return f;
}

/**
 * Encodes a live 60Hz recording into a standalone IBR2 binary Uint8Array (with exact ArrayBuffer backing).
 */
export function encodeReplayBinary(recording) {
  if (!recording || typeof recording !== 'object') throw new Error('Invalid IBR2 recording payload');
  const totalTicks = recording.totalTicks ?? recording.sx?.length ?? 0;
  if (!Number.isInteger(totalTicks) || totalTicks < 0 || totalTicks > IBR2_MAX_TICKS) {
    throw new Error(`Invalid IBR2 totalTicks: ${totalTicks}`);
  }
  const { sx, sy, boost, brake, flags } = recording;
  if (
    !sx ||
    !sy ||
    !boost ||
    !brake ||
    !flags ||
    sx.length < totalTicks ||
    sy.length < totalTicks ||
    boost.length < totalTicks ||
    brake.length < totalTicks ||
    flags.length < totalTicks
  ) {
    throw new Error('IBR2 input columns missing or shorter than totalTicks');
  }

  const startLevel = recording.startLevel === 2 || recording.startLevel === 3 ? recording.startLevel : 1;
  const tickHz = Number.isInteger(recording.tickHz) && recording.tickHz > 0 ? recording.tickHz & 0xff : 60;
  const seed = (recording.seed ?? 1) >>> 0;
  const metaBytes = encodeMetaBytes(recording.meta);
  const buildHash = recording.buildHash ?? hashBuildTag(recording.meta?.commitShort || '');
  const totalBytes = IBR2_HEADER_BYTES + metaBytes.byteLength + totalTicks * IBR2_BYTES_PER_TICK;

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  let off = IBR2_HEADER_BYTES;
  if (metaBytes.byteLength > 0) {
    out.set(metaBytes, off);
    off += metaBytes.byteLength;
  }
  off = writeDeltaInt16Planes(out, off, sx, totalTicks);
  off = writeDeltaInt16Planes(out, off, sy, totalTicks);
  out.set(boost.subarray ? boost.subarray(0, totalTicks) : boost.slice(0, totalTicks), off);
  off += totalTicks;
  out.set(brake.subarray ? brake.subarray(0, totalTicks) : brake.slice(0, totalTicks), off);
  off += totalTicks;
  writeUint16Planes(out, off, flags, totalTicks);

  const crc32 = computeCrc32(out, IBR2_HEADER_BYTES, totalBytes);
  view.setUint32(0, IBR2_MAGIC, true);
  view.setUint8(4, IBR2_VERSION);
  view.setUint8(5, packHeaderFlags(recording));
  view.setUint8(6, startLevel);
  view.setUint8(7, tickHz);
  view.setUint32(8, seed, true);
  view.setUint32(12, totalTicks, true);
  view.setUint32(16, buildHash >>> 0, true);
  view.setUint32(20, metaBytes.byteLength, true);
  view.setUint32(24, crc32, true);
  view.setUint32(28, 0, true);

  return out;
}

function sanitizeMetaValue(val, depth) {
  if (depth > IBR2_MAX_META_DEPTH) throw new Error('IBR2 metadata nesting depth exceeded');
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) {
    if (val.length > IBR2_MAX_META_KEYS) throw new Error('IBR2 metadata array too large');
    return val.map((item) => sanitizeMetaValue(item, depth + 1));
  }
  const entries = Object.entries(val);
  if (entries.length > IBR2_MAX_META_KEYS) throw new Error('IBR2 metadata object has too many keys');
  const clean = {};
  for (let i = 0; i < entries.length; i++) {
    const [k, v] = entries[i];
    if (DANGEROUS_META_KEYS.has(k)) continue;
    clean[k] = sanitizeMetaValue(v, depth + 1);
  }
  return clean;
}

function parseMetaSlice(bytes, metaLen) {
  if (metaLen === 0) return {};
  const text = _textDecoder.decode(bytes.subarray(IBR2_HEADER_BYTES, IBR2_HEADER_BYTES + metaLen));
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid IBR2 metadata: expected JSON object');
  }
  return sanitizeMetaValue(parsed, 0);
}

/**
 * Decodes and strictly validates an uncompressed IBR2 binary payload (ArrayBuffer or Uint8Array).
 */
export function decodeReplayBinary(input) {
  const bytes = toUint8View(input);
  if (bytes.byteLength > IBR2_MAX_DECOMPRESSED_BYTES) {
    throw new Error(`IBR2 payload exceeds safety limit (${IBR2_MAX_DECOMPRESSED_BYTES} bytes)`);
  }
  if (bytes.byteLength < IBR2_HEADER_BYTES) throw new Error('IBR2 payload truncated (header)');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== IBR2_MAGIC) throw new Error('Invalid IBR2 magic');
  const version = view.getUint8(4);
  if (version !== IBR2_VERSION) throw new Error(`Unsupported IBR2 version: ${version}`);

  const headerFlags = view.getUint8(5);
  const startLevel = view.getUint8(6);
  const tickHz = view.getUint8(7);
  const seed = view.getUint32(8, true);
  const totalTicks = view.getUint32(12, true);
  const buildHash = view.getUint32(16, true);
  const metaLen = view.getUint32(20, true);
  const expectedCrc = view.getUint32(24, true);
  const reserved = view.getUint32(28, true);

  if ((headerFlags & ~IBR2_HEADER_FLAG_MASK) !== 0) {
    throw new Error(`Invalid IBR2 headerFlags: 0x${headerFlags.toString(16)}`);
  }
  if (reserved !== 0) throw new Error(`Invalid IBR2 reserved field: ${reserved}`);
  if (startLevel < 1 || startLevel > 3) throw new Error(`Invalid IBR2 startLevel: ${startLevel}`);
  if (tickHz !== IBR2_TICK_HZ) throw new Error(`Invalid IBR2 tickHz: ${tickHz}`);
  if (metaLen > IBR2_MAX_META_BYTES) throw new Error(`IBR2 metadata too large: ${metaLen}`);
  if (totalTicks > IBR2_MAX_TICKS) throw new Error(`IBR2 totalTicks out of bounds: ${totalTicks}`);

  const expectedLen = IBR2_HEADER_BYTES + metaLen + totalTicks * IBR2_BYTES_PER_TICK;
  if (bytes.byteLength !== expectedLen) {
    throw new Error(`IBR2 length mismatch: got ${bytes.byteLength}, expected ${expectedLen}`);
  }
  const actualCrc = computeCrc32(bytes, IBR2_HEADER_BYTES, bytes.byteLength);
  if (actualCrc !== expectedCrc) {
    throw new Error(
      `IBR2 CRC32 mismatch: got 0x${actualCrc.toString(16)}, expected 0x${expectedCrc.toString(16)}`
    );
  }

  const meta = parseMetaSlice(bytes, metaLen);
  let off = IBR2_HEADER_BYTES + metaLen;
  const sx = readDeltaInt16Planes(bytes, off, totalTicks);
  off += totalTicks * 2;
  const sy = readDeltaInt16Planes(bytes, off, totalTicks);
  off += totalTicks * 2;
  const boost = new Uint8Array(bytes.subarray(off, off + totalTicks));
  off += totalTicks;
  const brake = new Uint8Array(bytes.subarray(off, off + totalTicks));
  off += totalTicks;
  const flags = readUint16Planes(bytes, off, totalTicks);

  return {
    format: 'IBR2',
    version,
    seed,
    startLevel,
    tickHz,
    totalTicks,
    buildHash,
    debrisBudgetMode: (headerFlags & IBR2_HEADER_FLAG.MOBILE_DEBRIS) !== 0 ? 'mobile' : 'desktop',
    jumpToBoss: (headerFlags & IBR2_HEADER_FLAG.JUMP_TO_BOSS) !== 0,
    fixedVisualStep: (headerFlags & IBR2_HEADER_FLAG.FIXED_VISUAL_STEP) !== 0,
    meta,
    sx,
    sy,
    boost,
    brake,
    flags,
  };
}

async function readStreamCapped(readable, maxBytes) {
  const reader = readable.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`IBR2 stream exceeded safety limit (${maxBytes} bytes)`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], pos);
    pos += chunks[i].byteLength;
  }
  return out;
}

async function pipeThroughCapped(stream, bytes, maxBytes) {
  const writer = stream.writable.getWriter();
  const readPromise = readStreamCapped(stream.readable, maxBytes);
  // Prevent unhandled write/close AbortError if the capped reader cancels early on zip-bomb guard.
  const writePromise = writer
    .write(bytes)
    .then(() => writer.close())
    .catch(() => {});
  const out = await readPromise;
  await writePromise;
  return out;
}

/** Compresses arbitrary raw bytes with native Web `CompressionStream('gzip')`. */
export async function gzipBytes(raw, { CompressionStreamCtor = globalThis.CompressionStream } = {}) {
  const bytes = toUint8View(raw);
  if (typeof CompressionStreamCtor !== 'function') {
    throw new Error('CompressionStream("gzip") unavailable in current runtime');
  }
  return pipeThroughCapped(new CompressionStreamCtor('gzip'), bytes, Math.max(bytes.byteLength + 4096, 65536));
}

/** Decompresses gzip bytes with capped anti-zip-bomb streaming (pass-through if not gzipped). */
export async function gunzipBytes(
  input,
  { DecompressionStreamCtor = globalThis.DecompressionStream, maxBytes = IBR2_MAX_DECOMPRESSED_BYTES } = {}
) {
  const bytes = toUint8View(input);
  if (bytes.byteLength > maxBytes) {
    throw new Error(`IBR2 compressed payload exceeds safety limit (${maxBytes} bytes)`);
  }
  if (!isGzipBytes(bytes)) return bytes;
  if (typeof DecompressionStreamCtor !== 'function') {
    throw new Error('DecompressionStream("gzip") unavailable in current runtime');
  }
  return pipeThroughCapped(new DecompressionStreamCtor('gzip'), bytes, maxBytes);
}

/** Encodes a recording to IBR2 binary and compresses it with native Web `CompressionStream('gzip')`. */
export async function compressReplayBinary(
  recording,
  { CompressionStreamCtor = globalThis.CompressionStream } = {}
) {
  const raw = encodeReplayBinary(recording);
  return gzipBytes(raw, { CompressionStreamCtor });
}

export const MIN_INTERRUPTED_UPLOAD_TICKS = 600; // 10s @ 60 Hz minimum for background pagehide/hidden enqueue

function randomHexBytes(byteLen, cryptoObj = globalThis.crypto) {
  if (typeof cryptoObj?.getRandomValues === 'function') {
    const buf = new Uint8Array(byteLen);
    cryptoObj.getRandomValues(buf);
    let out = '';
    for (let i = 0; i < buf.length; i++) out += buf[i].toString(16).padStart(2, '0');
    return out;
  }
  let out = '';
  while (out.length < byteLen * 2) {
    out += Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, '0');
  }
  return out.slice(0, byteLen * 2);
}

/** Generates a safe server-compatible run identifier (`^[a-zA-Z0-9_-]{8,64}$`). */
export function generateRunId(cryptoObj = globalThis.crypto) {
  const ts = Date.now().toString(36);
  return `run_${ts}_${randomHexBytes(8, cryptoObj)}`.slice(0, 48);
}

/**
 * Decodes an IBR2 payload from either raw IBR2 bytes or gzip-compressed IBR2 bytes (auto-detected).
 */
export async function decompressReplayBinary(
  input,
  { DecompressionStreamCtor = globalThis.DecompressionStream, maxBytes = IBR2_MAX_DECOMPRESSED_BYTES } = {}
) {
  const raw = await gunzipBytes(input, { DecompressionStreamCtor, maxBytes });
  return decodeReplayBinary(raw);
}
