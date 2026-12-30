// @ts-check
/** Compact versioned binary replay format (`IBR2` — Iron Bastion Replay v2, see docs/specs/ibr2.ksy). */
import { LAST_REPLAY_STORAGE_KEY } from './storageKeys.js';

/** Re-exported `localStorage` key storing the most recent base64-gzipped `IBR2` run. */
export { LAST_REPLAY_STORAGE_KEY };

/** 32-bit little-endian `IBR2` file magic (`"IBR2"` = `0x32524249`). */
export const IBR2_MAGIC = 0x32524249;

/** Binary format version (`2`). */
export const IBR2_VERSION = 2;

/** Simulation determinism compatibility version bumped whenever 60 Hz physics/AI changes break replay parity. */
export const SIM_COMPAT_VERSION = 2;

/** Canonical simulation and replay tick rate in Hz (`60`). */
export const IBR2_TICK_HZ = 60;

/** Fixed `IBR2` header size in bytes (`32` B little-endian). */
export const IBR2_HEADER_BYTES = 32;

/** Uncompressed per-tick column footprint (`8` B: `sx` 2B + `sy` 2B + `boost` 1B + `brake` 1B + `flags` 2B). */
export const IBR2_BYTES_PER_TICK = 8;

/** Maximum UTF-8 JSON metadata block size (`16 KiB`). */
export const IBR2_MAX_META_BYTES = 16384;

/** Maximum replay length in ticks (`432,000` ticks = 2 hours at 60 Hz). */
export const IBR2_MAX_TICKS = 60 * 60 * 60 * 2;

/** Safety cap on decompressed `IBR2` payload bytes (`16 MiB`, anti-gzip-bomb limit). */
export const IBR2_MAX_DECOMPRESSED_BYTES = 16 * 1024 * 1024;

/** Maximum accepted raw/base64-imported replay file size (`4 MiB`). */
export const IBR2_MAX_IMPORT_BYTES = 4 * 1024 * 1024;

/** Maximum gzipped payload size allowed for cloud replay uploads (`512 KiB`). */
export const IBR2_MAX_CLOUD_UPLOAD_BYTES = 512 * 1024;

/** Maximum supported 1-based v1 sector ID in `IBR2` header byte `6` (`S1..S4`). */
export const IBR2_MAX_SECTOR_ID = 4;

/** Maximum allowed JSON nesting depth when sanitizing `IBR2` metadata. */
export const IBR2_MAX_META_DEPTH = 6;

/** Maximum keys per object or elements per array when sanitizing `IBR2` metadata. */
export const IBR2_MAX_META_KEYS = 64;

/** Minimum recorded ticks (`300` = 5 s at 60 Hz) before an interrupted run qualifies for cloud upload. */
export const MIN_INTERRUPTED_UPLOAD_TICKS = 300;

/** Maximum raw byte budget (`56 KiB`) for `fetch(..., { keepalive: true })` / `sendBeacon` unload uploads (under 64 KiB browser cap). */
export const KEEPALIVE_MAX_RAW_BYTES = 56 * 1024;

/** Default periodic local checkpoint interval in ticks (`1200` = 20 s at 60 Hz). */
export const PERIODIC_CHECKPOINT_INTERVAL_TICKS = 1200;

/** Signed 16-bit symmetric fixed-point scale (`32767`) for stick axes `[-1, 1]` (`-32768` unused). */
export const AXIS_SCALE = 32767;

/** Unsigned 8-bit fixed-point scale (`255`) for normalized `[0, 1]` analog triggers (`boost`/`brake`). */
export const UNIT_SCALE = 255;

const CLOUD_REPLAY_ID_RE = /^[a-f0-9]{16,32}$/;
const DANGEROUS_META_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const _enc = new TextEncoder();
const _dec = new TextDecoder('utf-8', { fatal: true });

/** Header flag bits stored in byte `5` of the `IBR2` header. */
export const IBR2_HEADER_FLAG = Object.freeze({
  MOBILE_DEBRIS: 1 << 0,
  JUMP_TO_BOSS: 1 << 1,
  FIXED_VISUAL_STEP: 1 << 2,
});

/** Valid bitmask (`0x7`) for {@link IBR2_HEADER_FLAG}. */
export const IBR2_HEADER_FLAG_MASK = 0x7;

/**
 * 12-bit per-tick command bitmask stored in the `flags` `Uint16` column of `IBR2` replays.
 * Bits `6`, `9`, and `10` are lifecycle/bypass flags scanned by {@link scanReplayLifecycleFlags}.
 */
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

/** Valid 12-bit mask (`0xfff`) for {@link LIVE_FLAG}. */
export const LIVE_FLAG_MASK = 0xfff;

const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/**
 * Parses a `?replay=cloud:<hexId>` query value and returns the lowercase 16–32 char hex ID, or `null` if invalid.
 * @param {unknown} raw Raw `replay` URL parameter value.
 * @returns {string | null}
 */
export function parseCloudReplayParam(raw) {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  if (!t.toLowerCase().startsWith('cloud:')) return null;
  const id = t.slice(6).trim().toLowerCase();
  return CLOUD_REPLAY_ID_RE.test(id) ? id : null;
}

/**
 * Parses a bare `?replay=<hexId>` challenge query value (16–32 lowercase hex chars) and returns the ID, or `null`.
 * Strictly disjoint from {@link parseCloudReplayParam} (`cloud:<hexId>` stays in playback mode).
 * @param {unknown} raw Raw `replay` URL parameter value.
 * @returns {string | null}
 */
export function parseChallengeReplayParam(raw) {
  if (typeof raw !== 'string') return null;
  const id = raw.trim().toLowerCase();
  return CLOUD_REPLAY_ID_RE.test(id) ? id : null;
}

/**
 * Builds a shareable Ghost Challenge URL (`?replay=<hexId>` or `?replay=last&mode=ghost`).
 * @param {unknown} replayId Cloud hex ID or `'last'` / empty.
 * @param {Pick<Location, 'origin'|'pathname'>|null|undefined} [loc=globalThis.location] Browser location.
 * @returns {string}
 */
export function buildChallengeUrl(replayId, loc = globalThis.location) {
  const origin = loc?.origin || '';
  const pathname = loc?.pathname || '/';
  const validHex = parseChallengeReplayParam(replayId);
  const query = validHex ? `?replay=${validHex}` : '?replay=last&mode=ghost';
  return `${origin}${pathname}${query}`;
}

/**
 * Evaluates whether a replay's `simVersion` matches `current` simulation physics/AI compatibility.
 * @param {any} simVersion Replay `simVersion` (numeric or string, invalid/missing defaults to `1`).
 * @param {number} [current=SIM_COMPAT_VERSION] Active runtime compatibility version.
 * @returns {{ compatible: boolean, replaySimVersion: number, currentSimVersion: number, badge: string, warning: string }}
 */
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

/**
 * Safely checks whether a non-empty local `IBR2` replay is stored in `localStorage` (swallows storage security errors).
 * @param {Pick<Storage, 'getItem'> | null | undefined} [storage] Storage object (defaults to `globalThis.localStorage`).
 * @returns {boolean}
 */
export function hasSavedLocalReplay(storage = globalThis.localStorage) {
  try {
    return Boolean(storage?.getItem?.(LAST_REPLAY_STORAGE_KEY));
  } catch {
    return false;
  }
}

/**
 * Creates a periodic tick tracker that fires once every `intervalTicks` recorded ticks and resets automatically on rewind.
 * @param {number} [intervalTicks=PERIODIC_CHECKPOINT_INTERVAL_TICKS] Minimum tick delta between checkpoints (`>= 1`).
 * @returns {{ shouldCheckpoint: (recordedTicks: number) => boolean, reset: () => void }}
 */
export function createPeriodicCheckpointTracker(intervalTicks = PERIODIC_CHECKPOINT_INTERVAL_TICKS) {
  const step = Math.max(1, intervalTicks | 0);
  let lastCpTicks = 0;
  return {
    shouldCheckpoint(recordedTicks) {
      const t = recordedTicks | 0;
      if (t < lastCpTicks) lastCpTicks = 0;
      if (t - lastCpTicks < step) return false;
      lastCpTicks = t;
      return true;
    },
    reset() {
      lastCpTicks = 0;
    },
  };
}

/**
 * Computes standard IEEE 802.3 CRC-32 (`0xedb88320` reflected polynomial) over `bytes[start..end)`.
 * @param {Uint8Array} bytes Input byte buffer.
 * @param {number} [start=0] Inclusive start offset.
 * @param {number} [end=bytes.length] Exclusive end offset.
 * @returns {number} Unsigned 32-bit CRC.
 */
export function computeCrc32(bytes, start = 0, end = bytes.length) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Computes a 32-bit FNV-1a hash of an ASCII build tag / commit short string (`0` if empty or non-string).
 * @param {unknown} tag Build tag or short commit SHA.
 * @returns {number} Unsigned 32-bit hash.
 */
export function hashBuildTag(tag) {
  if (typeof tag !== 'string' || !tag.length) return 0;
  let h = 0x811c9dc5;
  for (let i = 0; i < tag.length; i++) h = Math.imul(h ^ (tag.charCodeAt(i) & 0xff), 0x01000193) >>> 0;
  return h >>> 0;
}

const clampRange = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Quantizes a normalized signed axis value in `[-1, 1]` into symmetric `int16` range `[-32767, 32767]`.
 * Non-finite/falsy inputs coerce to `0` via `|| 0`.
 * @param {number} v Normalized axis value.
 * @returns {number}
 */
export const quantizeAxis = (v) => Math.round(clampRange(v || 0, -1, 1) * AXIS_SCALE);

/**
 * Dequantizes a signed 16-bit axis integer `[-32767, 32767]` back to `[-1, 1]` (normalizing `-0` to `+0`).
 * @param {number} q Quantized `int16` axis value.
 * @returns {number}
 */
export const dequantizeAxis = (q) => clampRange(q | 0, -AXIS_SCALE, AXIS_SCALE) / AXIS_SCALE + 0;

/**
 * Quantizes a normalized unsigned analog trigger `[0, 1]` into `[0, 255]`.
 * @param {number} v Normalized unit input.
 * @returns {number}
 */
export const quantizeUnit = (v) => Math.round(clampRange(v || 0, 0, 1) * UNIT_SCALE);

/**
 * Dequantizes an unsigned 8-bit trigger `[0, 255]` back to `[0, 1]`.
 * @param {number} q Quantized `uint8` value.
 * @returns {number}
 */
export const dequantizeUnit = (q) => clampRange(q | 0, 0, UNIT_SCALE) / UNIT_SCALE;

/**
 * Normalizes an `ArrayBuffer` or any `ArrayBufferView` into a zero-copy `Uint8Array` view.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input Binary buffer or typed-array view.
 * @returns {Uint8Array}
 */
export function toUint8View(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('Expected ArrayBuffer or TypedArray');
}

/**
 * Checks whether `input` starts with the two-byte gzip magic header (`0x1f 0x8b`).
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input Raw binary bytes.
 * @returns {boolean}
 */
export function isGzipBytes(input) {
  const b = toUint8View(input);
  return b.byteLength >= 2 && b[0] === 0x1f && b[1] === 0x8b;
}

function write16Planes(out, offset, arr, count, delta) {
  let prev = 0;
  for (let i = 0; i < count; i++) {
    const cur = arr[i] & 0xffff;
    const val = delta ? (cur - prev) & 0xffff : cur;
    out[offset + i] = val >>> 8;
    out[offset + count + i] = val & 0xff;
    prev = cur;
  }
  return offset + count * 2;
}

/**
 * @overload
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @param {number} count
 * @param {true} delta
 * @returns {Int16Array}
 */
/**
 * @overload
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @param {number} count
 * @param {false} delta
 * @returns {Uint16Array}
 */
/**
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @param {number} count
 * @param {boolean} delta
 * @returns {Int16Array | Uint16Array}
 */
function read16Planes(bytes, offset, count, delta) {
  const out = delta ? new Int16Array(count) : new Uint16Array(count);
  let prev = 0;
  for (let i = 0; i < count; i++) {
    const val = (bytes[offset + i] << 8) | bytes[offset + count + i];
    if (delta) {
      prev = (prev + val) & 0xffff;
      out[i] = (prev << 16) >> 16;
    } else {
      out[i] = val;
    }
  }
  return out;
}

function encodeMetaBytes(meta) {
  if (!meta || typeof meta !== 'object') return new Uint8Array(0);
  const raw = _enc.encode(JSON.stringify(meta));
  if (raw.byteLength > IBR2_MAX_META_BYTES) throw new Error(`IBR2 metadata exceeds ${IBR2_MAX_META_BYTES} bytes`);
  return raw;
}

/**
 * @typedef {Object} Ibr2Recording
 * @property {number} [totalTicks] Tick count (`<= IBR2_MAX_TICKS`); defaults to `sx.length`.
 * @property {number} [seed=1] Deterministic `uint32` RNG seed.
 * @property {number} [startLevel=1] Starting sector (`1`, `2`, or `3`).
 * @property {number} [tickHz=60] Simulation tick rate in Hz.
 * @property {number} [buildHash] 32-bit FNV-1a build tag hash; derived from `meta.commitShort` when omitted.
 * @property {'desktop' | 'mobile'} [debrisBudgetMode='desktop'] Active debris budget mode.
 * @property {boolean} [jumpToBoss=false] Whether Boss Direct Drop was enabled.
 * @property {boolean} [fixedVisualStep=false] Whether fixed visual step was active.
 * @property {Record<string, any>} [meta] Optional JSON metadata object (`<= 16 KiB` UTF-8).
 * @property {Int16Array} sx Quantized steering X column (`[-32767, 32767]`).
 * @property {Int16Array} sy Quantized steering Y column (`[-32767, 32767]`).
 * @property {Uint8Array} boost Quantized boost trigger `[0, 255]`.
 * @property {Uint8Array} brake Quantized brake trigger `[0, 255]`.
 * @property {Uint16Array} flags Per-tick {@link LIVE_FLAG} bitmask column.
 */

/**
 * Serializes an {@link Ibr2Recording} into an uncompressed `IBR2` binary buffer:
 * 32-byte LE header (CRC32 over bytes `[32..end)`), UTF-8 JSON `meta`, big-endian planar byte-split delta-coded
 * `sx`/`sy` `int16` streams, raw `uint8` `boost`/`brake`, and planar byte-split `flags` `uint16`.
 * @param {Ibr2Recording} rec Recording payload to encode.
 * @returns {Uint8Array}
 */
export function encodeReplayBinary(rec) {
  if (!rec || typeof rec !== 'object') throw new Error('Invalid IBR2 recording payload');
  const n = rec.totalTicks ?? rec.sx?.length ?? 0;
  if (!Number.isInteger(n) || n < 0 || n > IBR2_MAX_TICKS) throw new Error(`Invalid IBR2 totalTicks: ${n}`);
  const cols = [rec.sx, rec.sy, rec.boost, rec.brake, rec.flags];
  if (cols.some((c) => !c || c.length < n))
    throw new Error('IBR2 input columns missing or shorter than totalTicks');

  const metaBytes = encodeMetaBytes(rec.meta);
  const totalBytes = IBR2_HEADER_BYTES + metaBytes.byteLength + n * IBR2_BYTES_PER_TICK;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  let off = IBR2_HEADER_BYTES;
  if (metaBytes.byteLength) {
    out.set(metaBytes, off);
    off += metaBytes.byteLength;
  }
  off = write16Planes(out, off, rec.sx, n, true);
  off = write16Planes(out, off, rec.sy, n, true);
  const copyU8 = (arr) => {
    out.set(arr.subarray ? arr.subarray(0, n) : arr.slice(0, n), off);
    off += n;
  };
  copyU8(rec.boost);
  copyU8(rec.brake);
  write16Planes(out, off, rec.flags, n, false);

  const hf =
    (rec.debrisBudgetMode === 'mobile' ? IBR2_HEADER_FLAG.MOBILE_DEBRIS : 0) |
    (rec.jumpToBoss ? IBR2_HEADER_FLAG.JUMP_TO_BOSS : 0) |
    (rec.fixedVisualStep ? IBR2_HEADER_FLAG.FIXED_VISUAL_STEP : 0);
  view.setUint32(0, IBR2_MAGIC, true);
  view.setUint8(4, IBR2_VERSION);
  view.setUint8(5, hf);
  view.setUint8(
    6,
    Number.isInteger(rec.startLevel) && rec.startLevel >= 1 && rec.startLevel <= IBR2_MAX_SECTOR_ID
      ? rec.startLevel
      : 1
  );
  view.setUint8(7, Number.isInteger(rec.tickHz) && rec.tickHz > 0 ? rec.tickHz & 0xff : 60);
  view.setUint32(8, (rec.seed ?? 1) >>> 0, true);
  view.setUint32(12, n, true);
  view.setUint32(16, (rec.buildHash ?? hashBuildTag(rec.meta?.commitShort || '')) >>> 0, true);
  view.setUint32(20, metaBytes.byteLength, true);
  view.setUint32(24, computeCrc32(out, IBR2_HEADER_BYTES, totalBytes), true);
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
  for (const [k, v] of entries) if (!DANGEROUS_META_KEYS.has(k)) clean[k] = sanitizeMetaValue(v, depth + 1);
  return clean;
}

function validateReplayHeader(bytes, view) {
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

  if ((headerFlags & ~IBR2_HEADER_FLAG_MASK) !== 0)
    throw new Error(`Invalid IBR2 headerFlags: 0x${headerFlags.toString(16)}`);
  if (reserved !== 0) throw new Error(`Invalid IBR2 reserved field: ${reserved}`);
  if (startLevel < 1 || startLevel > IBR2_MAX_SECTOR_ID) throw new Error(`Invalid IBR2 startLevel: ${startLevel}`);
  if (tickHz !== IBR2_TICK_HZ) throw new Error(`Invalid IBR2 tickHz: ${tickHz}`);
  if (metaLen > IBR2_MAX_META_BYTES) throw new Error(`IBR2 metadata too large: ${metaLen}`);
  if (totalTicks > IBR2_MAX_TICKS) throw new Error(`IBR2 totalTicks out of bounds: ${totalTicks}`);
  const expectedLen = IBR2_HEADER_BYTES + metaLen + totalTicks * IBR2_BYTES_PER_TICK;
  if (bytes.byteLength !== expectedLen)
    throw new Error(`IBR2 length mismatch: got ${bytes.byteLength}, expected ${expectedLen}`);
  const actualCrc = computeCrc32(bytes, IBR2_HEADER_BYTES, bytes.byteLength);
  if (actualCrc !== expectedCrc) {
    throw new Error(
      `IBR2 CRC32 mismatch: got 0x${actualCrc.toString(16)}, expected 0x${expectedCrc.toString(16)}`
    );
  }
  return { version, headerFlags, startLevel, tickHz, seed, totalTicks, buildHash, metaLen };
}

/**
 * Validates and decodes an uncompressed `IBR2` binary payload (header bounds, CRC32, exact length,
 * and prototype-pollution/depth-capped JSON metadata) into typed-array columns.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input Raw uncompressed `IBR2` buffer.
 * @returns {Ibr2Recording & { format: 'IBR2', version: number, seed: number, startLevel: number, tickHz: number, totalTicks: number, buildHash: number, debrisBudgetMode: 'desktop' | 'mobile', jumpToBoss: boolean, fixedVisualStep: boolean, meta: Record<string, any> }}
 */
export function decodeReplayBinary(input) {
  const bytes = toUint8View(input);
  if (bytes.byteLength > IBR2_MAX_DECOMPRESSED_BYTES) {
    throw new Error(`IBR2 payload exceeds safety limit (${IBR2_MAX_DECOMPRESSED_BYTES} bytes)`);
  }
  if (bytes.byteLength < IBR2_HEADER_BYTES) throw new Error('IBR2 payload truncated (header)');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const h = validateReplayHeader(bytes, view);

  let meta = {};
  if (h.metaLen > 0) {
    const parsed = JSON.parse(_dec.decode(bytes.subarray(IBR2_HEADER_BYTES, IBR2_HEADER_BYTES + h.metaLen)));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid IBR2 metadata: expected JSON object');
    }
    meta = sanitizeMetaValue(parsed, 0);
  }
  const n = h.totalTicks;
  let off = IBR2_HEADER_BYTES + h.metaLen;
  const sx = read16Planes(bytes, off, n, true);
  const sy = read16Planes(bytes, (off += n * 2), n, true);
  const boost = new Uint8Array(bytes.subarray((off += n * 2), off + n));
  const brake = new Uint8Array(bytes.subarray((off += n), off + n));
  const flags = read16Planes(bytes, off + n, n, false);

  return {
    format: 'IBR2',
    version: h.version,
    seed: h.seed,
    startLevel: h.startLevel,
    tickHz: h.tickHz,
    totalTicks: n,
    buildHash: h.buildHash,
    debrisBudgetMode: (h.headerFlags & IBR2_HEADER_FLAG.MOBILE_DEBRIS) !== 0 ? 'mobile' : 'desktop',
    jumpToBoss: (h.headerFlags & IBR2_HEADER_FLAG.JUMP_TO_BOSS) !== 0,
    fixedVisualStep: (h.headerFlags & IBR2_HEADER_FLAG.FIXED_VISUAL_STEP) !== 0,
    meta,
    sx,
    sy,
    boost,
    brake,
    flags,
  };
}

async function pipeThroughCapped(stream, bytes, maxBytes) {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const writeP = writer
    .write(bytes)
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
      throw new Error(`IBR2 stream exceeded safety limit (${maxBytes} bytes)`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  await writeP;
  return out;
}

/**
 * Compresses raw bytes with `CompressionStream('gzip')`, capping output at `max(byteLength + 4096, 65536)` bytes.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} raw Uncompressed input bytes.
 * @param {{ CompressionStreamCtor?: typeof CompressionStream }} [opts] Optional `CompressionStream` override.
 * @returns {Promise<Uint8Array>}
 */
export async function gzipBytes(raw, { CompressionStreamCtor = globalThis.CompressionStream } = {}) {
  const bytes = toUint8View(raw);
  if (typeof CompressionStreamCtor !== 'function')
    throw new Error('CompressionStream("gzip") unavailable in current runtime');
  return pipeThroughCapped(new CompressionStreamCtor('gzip'), bytes, Math.max(bytes.byteLength + 4096, 65536));
}

/**
 * Decompresses gzipped bytes via `DecompressionStream('gzip')` (or passes through uncompressed bytes)
 * while enforcing `maxBytes` as an anti-decompression-bomb safety limit.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input Raw or gzipped bytes.
 * @param {{ DecompressionStreamCtor?: typeof DecompressionStream, maxBytes?: number }} [opts] Stream override and output cap.
 * @returns {Promise<Uint8Array>}
 */
export async function gunzipBytes(
  input,
  { DecompressionStreamCtor = globalThis.DecompressionStream, maxBytes = IBR2_MAX_DECOMPRESSED_BYTES } = {}
) {
  const bytes = toUint8View(input);
  if (bytes.byteLength > maxBytes)
    throw new Error(`IBR2 compressed payload exceeds safety limit (${maxBytes} bytes)`);
  if (!isGzipBytes(bytes)) return bytes;
  if (typeof DecompressionStreamCtor !== 'function') {
    throw new Error('DecompressionStream("gzip") unavailable in current runtime');
  }
  return pipeThroughCapped(new DecompressionStreamCtor('gzip'), bytes, maxBytes);
}

/**
 * Encodes an `IBR2` recording via {@link encodeReplayBinary} and gzip-compresses the result.
 * @param {Ibr2Recording} recording Recording payload.
 * @param {{ CompressionStreamCtor?: typeof CompressionStream }} [opts] Optional `CompressionStream` override.
 * @returns {Promise<Uint8Array>}
 */
export async function compressReplayBinary(recording, opts) {
  return gzipBytes(encodeReplayBinary(recording), opts);
}

/**
 * Decompresses (if gzipped) and decodes an `IBR2` binary replay via {@link gunzipBytes} + {@link decodeReplayBinary}.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input Raw or gzipped `IBR2` payload.
 * @param {{ DecompressionStreamCtor?: typeof DecompressionStream, maxBytes?: number }} [opts] Optional decompression options.
 * @returns {Promise<ReturnType<typeof decodeReplayBinary>>}
 */
export async function decompressReplayBinary(input, opts) {
  return decodeReplayBinary(await gunzipBytes(input, opts));
}

/**
 * Encodes arbitrary binary bytes to a standard base64 string using 8 KiB chunks to avoid call-stack limits.
 * @param {Uint8Array} bytes Input bytes.
 * @returns {string}
 */
export function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + 8192, bytes.byteLength)));
  }
  return btoa(bin);
}

/**
 * Decodes a base64 string into a `Uint8Array`, enforcing `maxBytes` and returning `null` on invalid/oversized input.
 * @param {unknown} b64 Base64 string.
 * @param {number} [maxBytes=IBR2_MAX_IMPORT_BYTES] Maximum decoded byte length.
 * @returns {Uint8Array | null}
 */
export function base64ToBytes(b64, maxBytes = IBR2_MAX_IMPORT_BYTES) {
  if (typeof b64 !== 'string' || !b64.length || b64.length > Math.ceil((maxBytes * 4) / 3) + 16) return null;
  try {
    const bin = atob(b64);
    if (bin.length > maxBytes) return null;
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * Generates `byteLen` random bytes formatted as lowercase hexadecimal (`2 * byteLen` chars),
 * using `crypto.getRandomValues` when available and falling back to `Math.random`.
 * @param {number} byteLen Number of random bytes to generate.
 * @param {{ getRandomValues?: (arr: any) => any } | null} [cryptoObj] Optional Web Crypto interface.
 * @returns {string}
 */
export function randomHex(byteLen, cryptoObj = globalThis.crypto) {
  if (typeof cryptoObj?.getRandomValues === 'function') {
    const buf = new Uint8Array(byteLen);
    cryptoObj.getRandomValues(buf);
    return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let out = '';
  while (out.length < byteLen * 2)
    out += Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, '0');
  return out.slice(0, byteLen * 2);
}

/**
 * Generates a unique run identifier (`run_<base36Timestamp>_<16HexChars>`, capped at 48 chars).
 * @param {{ getRandomValues?: (arr: any) => any } | null} [cryptoObj] Optional Web Crypto interface.
 * @returns {string}
 */
export function generateRunId(cryptoObj = globalThis.crypto) {
  return `run_${Date.now().toString(36)}_${randomHex(8, cryptoObj)}`.slice(0, 48);
}

/**
 * Pure static binary tick-flag scanner counting transition skip, debug jump, and retry ticks.
 * Matches server-side PHP `ib_scan_ibr2_lifecycle_flags()` bit-for-bit.
 * @param {ArrayLike<number> | null | undefined} flagsCol `IBR2` `flags` column (`Uint16Array`).
 * @param {number} [totalTicks] Number of ticks to scan (defaults to `flagsCol.length`).
 * @returns {{ skipTicks: number, debugJumpTicks: number, retryTicks: number }}
 */
export function scanReplayLifecycleFlags(flagsCol, totalTicks = flagsCol?.length ?? 0) {
  const n = Math.min(totalTicks | 0, flagsCol?.length ?? 0);
  let skipTicks = 0;
  let debugJumpTicks = 0;
  let retryTicks = 0;
  for (let i = 0; i < n; i++) {
    const f = flagsCol[i] | 0;
    if ((f & LIVE_FLAG.SKIP_TRANSITION) !== 0) skipTicks++;
    if ((f & LIVE_FLAG.BOSS_DEBUG_JUMP) !== 0) debugJumpTicks++;
    if ((f & LIVE_FLAG.RETRY_SECTOR) !== 0) retryTicks++;
  }
  return { skipTicks, debugJumpTicks, retryTicks };
}

/**
 * Resolves the target sector/level ID from a decoded IBR2 payload or summary.
 * For `levelSchemaVersion === 2`, returns explicit v2 metadata/startLevel without v1 fallback.
 * @param {Record<string, any> | null | undefined} d Decoded IBR2 replay payload.
 * @returns {number | undefined}
 */
export function resolveReplayLevelId(d) {
  if (d?.meta?.levelSchemaVersion === 2) {
    return d.meta.levelId ?? d.meta.sector_id ?? d.meta.startLevel ?? d.startLevel;
  }
  return d?.startLevel;
}

/**
 * Validates and resolves the authoritative `startLevel` for a decoded IBR2 replay across both
 * `replayRecorder` and `replayController` transports, enforcing registered `schemaVersion: 2`
 * presence and exact `levelHash` parity for v2 payloads.
 * @param {Record<string, any>} decoded Decoded IBR2 replay payload.
 * @param {(id: number) => Record<string, any> | null} getLevelFn Level registry lookup.
 * @returns {number}
 */
export function resolveReplayStartLevel(decoded, getLevelFn) {
  if (decoded?.meta?.levelSchemaVersion !== 2) {
    const lvl = decoded?.startLevel ?? 1;
    if (!Number.isInteger(lvl) || lvl < 1 || lvl > IBR2_MAX_SECTOR_ID)
      throw new Error(`Invalid replay startLevel: ${lvl}`);
    return lvl;
  }
  const metaLvl = resolveReplayLevelId(decoded);
  const lvlDef = Number.isInteger(metaLvl) && metaLvl >= 1 && metaLvl <= 99 ? getLevelFn?.(metaLvl) : null;
  if (!lvlDef || lvlDef.schemaVersion !== 2) {
    throw new Error(`Unregistered schemaVersion 2 level for IBR2 replay: ${metaLvl}`);
  }
  const wantHash = decoded.meta.levelHash;
  if (!lvlDef.levelHash || typeof wantHash !== 'string' || !wantHash || wantHash !== lvlDef.levelHash) {
    throw new Error(
      `IBR2 v2 levelHash mismatch: expected ${wantHash || '<missing>'}, got ${lvlDef.levelHash || '<uncompiled>'}`
    );
  }
  return metaLvl;
}
