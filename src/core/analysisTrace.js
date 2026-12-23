// @ts-check
/** Zero-allocation SF6 Live Analysis Overlay trace (`IBT1`), Input History & Frame Meter ring buffers. */
import { REPLAY_FLAG } from './replay.js';
import { computeCrc32, gunzipBytes, gzipBytes, toUint8View } from './replayFormat.js';

/** JSON schema identifier embedded in decoded `IBT1` trace objects. */
export const TRACE_SCHEMA = 'iron-bastion.trace.v1';

/** 32-bit little-endian file magic (`"IBT1"` = `0x31544249`). */
export const IBT1_MAGIC = 0x31544249;

/** Binary format major version for `IBT1` traces. */
export const IBT1_VERSION = 1;

/** Fixed `IBT1` binary header size in bytes (magic, version, reserved, seed, totalTicks, count, CRC32). */
export const IBT1_HEADER_BYTES = 24;

/** Maximum allowed decision entries in a single `IBT1` payload (anti-OOM guard). */
export const IBT1_MAX_ENTRIES = 500000;

/** Maximum decompressed `IBT1` payload size in bytes (`8 MiB`, gzip-bomb cap). */
export const IBT1_MAX_DECOMPRESSED_BYTES = 8 * 1024 * 1024;
const IBT1_BYTES_PER_ENTRY = 14;
const _enc = new TextEncoder();
const _dec = new TextDecoder('utf-8', { fatal: true });
const SAFE_TRACE_PATH = /^[a-zA-Z0-9_./-]+\.trace\.bin$/;

/** Ordered AI/pilot decision branch labels indexed by `DECISION_BRANCH` (`0..7`). */
export const BRANCH_NAMES = Object.freeze([
  'HUMAN',
  'RING',
  'ENEMY',
  'CRUISE',
  'BOSS_BARB',
  'BOSS_GEN',
  'BOSS_CORE',
  'TRANSITION',
]);

/** Maps each {@link BRANCH_NAMES} key to its `uint8` branch ID (`0..7`). */
export const DECISION_BRANCH = Object.freeze(Object.fromEntries(BRANCH_NAMES.map((k, i) => [k, i])));

/** 7-bit decision modifier bitmask packed into byte `6` of each `IBT1` entry. */
export const DECISION_FLAG = Object.freeze({
  AVOID_OBS: 1,
  DODGE_BOLT: 2,
  DODGE_BEAM: 4,
  DODGE_BOA: 8,
  GUARD_CORE: 16,
  VANTAGE_OFFSET: 32,
  MOTOR_CLAMP: 64,
});

/** Frame Meter state tags (`0..9`) stored in the `Uint8Array` ring buffer of {@link createAnalysisBuffer}. */
export const FRAME_TAG = Object.freeze({
  IDLE: 0,
  CORRIDOR: 1,
  BOSS_A: 2,
  BOSS_B: 3,
  ROLL: 4,
  LOCK: 5,
  INVULN: 6,
  AVOID: 7,
  GUARD_CORE: 8,
  TRANSITION: 9,
});

/**
 * Quantizes a 2D analog stick vector `(sx, sy)` into an 8-way directional code (`1..8` CCW from +X),
 * returning `0` (neutral) when magnitude is strictly below `deadzone`.
 * @param {number} sx Horizontal stick axis in `[-1, 1]`.
 * @param {number} sy Vertical stick axis in `[-1, 1]`.
 * @param {number} [deadzone=0.16] Radial deadzone threshold.
 * @returns {number} Integer in `0..8`.
 */
export function quantize8Dir(sx, sy, deadzone = 0.16) {
  if (Math.hypot(sx, sy) < deadzone) return 0;
  return (((Math.round((Math.atan2(sy, sx) * 4) / Math.PI) % 8) + 8) % 8) + 1;
}

/**
 * Validates that `urlPath` is a relative `.trace.bin` path with no traversal (`..`), leading `/`, or URL scheme (`://`).
 * @param {unknown} urlPath Candidate trace file path.
 * @returns {boolean}
 */
export function isSafeTracePath(urlPath) {
  return (
    typeof urlPath === 'string' &&
    urlPath.length > 0 &&
    !urlPath.includes('..') &&
    !urlPath.startsWith('/') &&
    !urlPath.includes('://') &&
    SAFE_TRACE_PATH.test(urlPath)
  );
}

/**
 * Derives a validated `.trace.bin` sidecar URL from a `.ibr2` replay URL, or returns `null` if unsafe/non-`.ibr2`.
 * @param {unknown} replayUrl Source `.ibr2` replay path.
 * @returns {string | null}
 */
export function deriveTraceUrl(replayUrl) {
  if (typeof replayUrl !== 'string' || !replayUrl.endsWith('.ibr2')) return null;
  const candidate = replayUrl.slice(0, -5) + '.trace.bin';
  return isSafeTracePath(candidate) ? candidate : null;
}

function buildTargetStringTable(entries) {
  const map = new Map();
  const list = [];
  const indices = new Uint16Array(entries.length);
  for (let i = 0; i < entries.length; i++) {
    const label = String(entries[i]?.[2] ?? '');
    let idx = map.get(label);
    if (idx === undefined) {
      idx = list.length;
      map.set(label, idx);
      list.push(_enc.encode(label));
    }
    indices[i] = idx;
  }
  return { list, indices };
}

/**
 * @typedef {Array<any>} DecisionTraceTuple
 * Compact 7-element tuple `[tick, branch, target, hp, aimX10, aimY10, reasons]`, where `aimX10`/`aimY10` are
 * quantized in tenths of world/stick units and `hp` is rounded integer (or `-1` if absent).
 */

/**
 * @typedef {Object} DecisionTracePayload
 * @property {string} [schema] Expected to match {@link TRACE_SCHEMA}.
 * @property {string} [format] `'IBT1'` when decoded from binary.
 * @property {string} [mode] Replay/bot mode label.
 * @property {number} [seed] Deterministic RNG seed (`uint32`).
 * @property {string} [strategy] Strategy identifier.
 * @property {number} [totalTicks] Total simulation ticks (`uint32`).
 * @property {DecisionTraceTuple[]} [entries] Monotonically ordered decision tuples.
 */

/**
 * Encodes a decision trace payload into the `IBT1` columnar binary format with a 24-byte LE header
 * (CRC32 over payload after header), deduplicated `uint8`-length target string table, and `14 B/entry`
 * planar arrays (delta `uint32` tick, `uint8` branch, `uint16` string index, 3×`int16` `hp`/`aimX10`/`aimY10`, `uint8` reasons).
 * @param {DecisionTracePayload | null | undefined} trace Trace payload to serialize.
 * @returns {Uint8Array}
 */
export function encodeDecisionTraceBinary(trace) {
  const entries = Array.isArray(trace?.entries) ? trace.entries : [];
  const n = entries.length;
  if (n > IBT1_MAX_ENTRIES) throw new Error(`IBT1 entry count exceeds limit: ${n}`);

  const metaBytes = _enc.encode(JSON.stringify({ mode: trace?.mode || '', strategy: trace?.strategy || '' }));
  if (metaBytes.byteLength > 65535) throw new Error('IBT1 meta exceeds uint16 limit');
  const { list: strList, indices: targetIdx } = buildTargetStringTable(entries);
  if (strList.length > 65535) throw new Error('IBT1 string table exceeds uint16 limit');
  const strLens = strList.map((b) => {
    let e = Math.min(255, b.byteLength);
    if (b.byteLength > 255) while (e > 0 && (b[e] & 0xc0) === 0x80) e--;
    return e;
  });
  const strBytes = strLens.reduce((s, len) => s + 1 + len, 2);
  const totalBytes = IBT1_HEADER_BYTES + 2 + metaBytes.byteLength + strBytes + n * IBT1_BYTES_PER_ENTRY;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  let off = IBT1_HEADER_BYTES;

  view.setUint16(off, metaBytes.byteLength, true);
  out.set(metaBytes, (off += 2));
  view.setUint16((off += metaBytes.byteLength), strList.length, true);
  off += 2;
  for (let i = 0; i < strList.length; i++) {
    const len = strLens[i];
    out[off++] = len;
    out.set(strList[i].subarray(0, len), off);
    off += len;
  }

  let prevTick = 0;
  for (let i = 0; i < n; i++) {
    const t = Math.max(prevTick, entries[i][0] | 0);
    view.setUint32(off + i * 4, (t - prevTick) >>> 0, true);
    prevTick = t;
  }
  off += n * 4;
  for (let i = 0; i < n; i++) out[off + i] = entries[i][1] & 0xff;
  off += n;
  for (let i = 0; i < n; i++) view.setUint16(off + i * 2, targetIdx[i], true);
  off += n * 2;
  for (const col of [3, 4, 5]) {
    for (let i = 0; i < n; i++) view.setInt16(off + i * 2, entries[i][col] | 0, true);
    off += n * 2;
  }
  for (let i = 0; i < n; i++) out[off + i] = entries[i][6] & 0xff;

  view.setUint32(0, IBT1_MAGIC, true);
  view.setUint8(4, IBT1_VERSION);
  view.setUint8(5, 0);
  view.setUint16(6, 0, true);
  view.setUint32(8, (trace?.seed ?? 0) >>> 0, true);
  view.setUint32(12, (trace?.totalTicks ?? 0) >>> 0, true);
  view.setUint32(16, n >>> 0, true);
  view.setUint32(20, computeCrc32(out, IBT1_HEADER_BYTES, totalBytes), true);
  return out;
}

/**
 * Decodes and validates an uncompressed `IBT1` binary trace buffer (header magic/version, entry cap, CRC32, exact byte length).
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input Raw `IBT1` bytes.
 * @returns {DecisionTracePayload}
 */
export function decodeDecisionTraceBinary(input) {
  const bytes = toUint8View(input);
  if (bytes.byteLength < IBT1_HEADER_BYTES) throw new Error('IBT1 payload truncated (header)');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== IBT1_MAGIC) throw new Error('Invalid IBT1 magic');
  const version = view.getUint8(4);
  if (version !== IBT1_VERSION) throw new Error(`Unsupported IBT1 version: ${version}`);

  const seed = view.getUint32(8, true);
  const totalTicks = view.getUint32(12, true);
  const n = view.getUint32(16, true);
  if (n > IBT1_MAX_ENTRIES) throw new Error(`IBT1 entry count exceeds limit: ${n}`);
  if (computeCrc32(bytes, IBT1_HEADER_BYTES, bytes.byteLength) !== view.getUint32(20, true)) {
    throw new Error('IBT1 CRC32 mismatch');
  }

  let off = IBT1_HEADER_BYTES;
  const metaLen = view.getUint16(off, true);
  const meta = metaLen > 0 ? JSON.parse(_dec.decode(bytes.subarray((off += 2), off + metaLen))) : ((off += 2), {});
  const strCount = view.getUint16((off += metaLen), true);
  off += 2;
  const strings = Array.from({ length: strCount }, () => {
    const len = bytes[off++];
    const s = _dec.decode(bytes.subarray(off, off + len));
    off += len;
    return s;
  });
  if (bytes.byteLength !== off + n * IBT1_BYTES_PER_ENTRY) throw new Error('IBT1 length mismatch');

  const [tOff, bOff, sOff, hOff, xOff, yOff, rOff] = [
    off,
    off + n * 4,
    off + n * 5,
    off + n * 7,
    off + n * 9,
    off + n * 11,
    off + n * 13,
  ];
  const entries = new Array(n);
  let curTick = 0;
  for (let i = 0; i < n; i++) {
    curTick += view.getUint32(tOff + i * 4, true);
    entries[i] = [
      curTick,
      bytes[bOff + i],
      strings[view.getUint16(sOff + i * 2, true)] ?? '',
      view.getInt16(hOff + i * 2, true),
      view.getInt16(xOff + i * 2, true),
      view.getInt16(yOff + i * 2, true),
      bytes[rOff + i],
    ];
  }
  return {
    schema: TRACE_SCHEMA,
    format: 'IBT1',
    mode: meta.mode || '',
    seed,
    strategy: meta.strategy || '',
    totalTicks,
    entries,
  };
}

/**
 * Encodes `trace` as `IBT1` binary and compresses it with gzip.
 * @param {DecisionTracePayload | null | undefined} trace Trace payload to encode.
 * @param {{ CompressionStreamCtor?: typeof CompressionStream }} [opts] Optional `CompressionStream` override.
 * @returns {Promise<Uint8Array>}
 */
export async function compressDecisionTraceBinary(trace, opts) {
  return gzipBytes(encodeDecisionTraceBinary(trace), opts);
}

/**
 * Gunzips (if gzipped, capped at {@link IBT1_MAX_DECOMPRESSED_BYTES}) and decodes an `IBT1` decision trace.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input Raw or gzipped `IBT1` bytes.
 * @param {{ DecompressionStreamCtor?: typeof DecompressionStream, maxBytes?: number }} [opts] Optional decompression limits/stream override.
 * @returns {Promise<DecisionTracePayload>}
 */
export async function decompressDecisionTraceBinary(input, opts = {}) {
  return decodeDecisionTraceBinary(await gunzipBytes(input, { maxBytes: IBT1_MAX_DECOMPRESSED_BYTES, ...opts }));
}

/**
 * RLE-deduplicates per-tick decision records into sparse {@link DecisionTraceTuple} rows,
 * emitting a new row only when `branch`, `target`, `hp`, or `reasons` changes, or quantized `aimX`/`aimY` shifts by `> 1.0` (`> 10` tenths).
 * @param {Array<{ branch?: number, target?: string, hp?: number, aimX?: number, aimY?: number, reasons?: number } | null | undefined>} rawDecisions Per-tick decision array indexed by simulation tick.
 * @returns {DecisionTraceTuple[]}
 */
export function compressDecisionTrace(rawDecisions) {
  if (!Array.isArray(rawDecisions) || !rawDecisions.length) return [];
  /** @type {DecisionTraceTuple[]} */
  const out = [];
  /** @type {DecisionTraceTuple | null} */
  let prev = null;
  for (let tick = 0; tick < rawDecisions.length; tick++) {
    const d = rawDecisions[tick];
    if (!d) continue;
    /** @type {DecisionTraceTuple} */
    const row = [
      tick,
      d.branch ?? DECISION_BRANCH.TRANSITION,
      d.target || '',
      Number.isFinite(d.hp) ? Math.round(d.hp) : -1,
      Number.isFinite(d.aimX) ? Math.round(d.aimX * 10) : 0,
      Number.isFinite(d.aimY) ? Math.round(d.aimY * 10) : 0,
      d.reasons ?? 0,
    ];
    const same =
      prev &&
      prev[1] === row[1] &&
      prev[2] === row[2] &&
      prev[3] === row[3] &&
      prev[6] === row[6] &&
      Math.abs(prev[4] - row[4]) <= 10 &&
      Math.abs(prev[5] - row[5]) <= 10;
    if (!same) {
      out.push(row);
      prev = row;
    }
  }
  return out;
}

/**
 * @typedef {Object} DecisionTraceSample
 * @property {number} tick
 * @property {number} branch
 * @property {string} target
 * @property {number} hp
 * @property {number} aimX Unscaled aim X (`aimX10 / 10`).
 * @property {number} aimY Unscaled aim Y (`aimY10 / 10`).
 * @property {number} reasons `DECISION_FLAG` bitmask.
 */

/**
 * Creates a zero-allocation streaming cursor over decoded `IBT1` trace entries;
 * `sampleAtTick(tick)` reuses a single mutable {@link DecisionTraceSample} object and rewinds automatically on backward seeks.
 * @param {DecisionTracePayload | null | undefined} traceData Decoded trace object.
 * @returns {{ reset: () => void, getLength: () => number, sampleAtTick: (tick: number) => DecisionTraceSample | null }}
 */
export function createDecisionTraceCursor(traceData) {
  const entries = traceData?.schema === TRACE_SCHEMA && Array.isArray(traceData.entries) ? traceData.entries : [];
  let idx = 0;
  const out = { tick: 0, branch: DECISION_BRANCH.HUMAN, target: '', hp: -1, aimX: 0, aimY: 0, reasons: 0 };
  return {
    reset: () => {
      idx = 0;
    },
    getLength: () => entries.length,
    sampleAtTick(tick) {
      if (!entries.length) return null;
      if (tick < entries[idx][0]) idx = 0;
      while (idx + 1 < entries.length && entries[idx + 1][0] <= tick) idx++;
      if (tick < entries[idx][0]) return null;
      const r = entries[idx];
      [out.tick, out.branch, out.target, out.hp, out.aimX, out.aimY, out.reasons] = [
        r[0],
        r[1],
        r[2],
        r[3],
        r[4] / 10,
        r[5] / 10,
        r[6],
      ];
      return out;
    },
  };
}

const keyAxis = (keys, posA, posB, negA, negB) =>
  keys ? (keys.has(posA) || keys.has(posB) ? 1 : 0) - (keys.has(negA) || keys.has(negB) ? 1 : 0) : 0;

/**
 * Samples the player's current live input snapshot (`sx`, `sy`, and {@link REPLAY_FLAG} bitmask)
 * with whole-vector priority fallback (`keyboard` -> `touch` -> `pad` -> `mouseAim * 1.35`).
 * @param {Record<string, any>} state Mutable game/input state.
 * @param {Set<string> | null | undefined} keys Currently pressed `KeyboardEvent.code` set.
 * @returns {{ sx: number, sy: number, flags: number }}
 */
export function sampleLiveInputState(state, keys) {
  let sx = keyAxis(keys, 'KeyD', 'ArrowRight', 'KeyA', 'ArrowLeft');
  let sy = keyAxis(keys, 'KeyW', 'ArrowUp', 'KeyS', 'ArrowDown');
  if (!sx && !sy) ((sx = state.touchX || 0), (sy = state.touchY || 0));
  if (!sx && !sy) ((sx = state.padX || 0), (sy = state.padY || 0));
  if (!sx && !sy && state.mouseAim) {
    sx = Math.max(-1, Math.min(1, (state.mouseX || 0) * 1.35));
    sy = Math.max(-1, Math.min(1, (state.mouseY || 0) * 1.35));
  }
  const flags =
    (state.fireHeld ? REPLAY_FLAG.FIRE : 0) |
    (state.padBoost > 0.25 || keys?.has('Space') ? REPLAY_FLAG.BOOST : 0) |
    (state.padBrake > 0.25 || keys?.has('KeyC') ? REPLAY_FLAG.BRAKE : 0) |
    (state.rmbHeld ? REPLAY_FLAG.LOCK : 0) |
    (state.rollTimer > 0 ? (state.rollDir >= 0 ? REPLAY_FLAG.ROLL_L : REPLAY_FLAG.ROLL_R) : 0);
  return { sx, sy, flags };
}

const AVOID_MASK = DECISION_FLAG.AVOID_OBS | DECISION_FLAG.DODGE_BEAM | DECISION_FLAG.DODGE_BOA;
const TRANS_STATES = new Set(['STAGE_INTRO', 'BOSS_APPROACH', 'BOSS_REVEAL', 'STAGE_WARP']);

/**
 * Classifies the active simulation tick into a single {@link FRAME_TAG} by priority
 * (`GUARD_CORE > ROLL > AVOID > LOCK > INVULN > BOSS_A/B > CORRIDOR > TRANSITION > IDLE`).
 * @param {Record<string, any>} state Simulation state (`fsm`, `rollTimer`, `lockedTarget`, timers).
 * @param {{ reasons?: number } | null | undefined} [decision] Optional sampled AI decision for the tick.
 * @returns {number} One of {@link FRAME_TAG}.
 */
export function classifyFrameTag(state, decision) {
  const fsm = state.fsm?.current || '';
  if (decision && (decision.reasons & DECISION_FLAG.GUARD_CORE) !== 0) return FRAME_TAG.GUARD_CORE;
  if (state.rollTimer > 0) return FRAME_TAG.ROLL;
  if (decision && (decision.reasons & AVOID_MASK) !== 0) return FRAME_TAG.AVOID;
  if (state.rmbHeld || state.lockedTarget) return FRAME_TAG.LOCK;
  if (state.phaseInvulnTimer > 0 || state.invulnTimer > 0) return FRAME_TAG.INVULN;
  if (fsm === 'BOSS_COMBAT') return state.bossSubPhase === 'B' ? FRAME_TAG.BOSS_B : FRAME_TAG.BOSS_A;
  if (fsm === 'CORRIDOR_PLAY' || fsm === 'CORRIDOR') return FRAME_TAG.CORRIDOR;
  return TRANS_STATES.has(fsm) ? FRAME_TAG.TRANSITION : FRAME_TAG.IDLE;
}

/**
 * @typedef {Object} AnalysisBuffer
 * @property {() => void} reset Clears both ring buffers and zeroes counters in place.
 * @property {(sx: number, sy: number, flags: number, frameTag: number) => void} pushTick Appends one tick (coalescing identical `(dir, flags)` up to `99` frames).
 * @property {(cb: (slot: { dir: number, flags: number, frames: number }, index: number) => void) => void} forEachHistory Iterates Input History newest-to-oldest.
 * @property {(cb: (tag: number, index: number, capacity: number) => void) => void} forEachMeter Iterates Frame Meter oldest-to-newest.
 * @property {() => { sx: number, sy: number, dir: number, flags: number }} getLastInput Returns the reusable last-input snapshot.
 * @property {() => number} getHistoryCount
 * @property {() => number} getMeterCount
 * @property {() => number} getTotalTicks
 */

/**
 * Allocates fixed-capacity SF6-style Input History (`historyCap`) and Frame Meter (`meterCap`) ring buffers.
 * @param {number} [historyCap=20] Maximum coalesced input history entries.
 * @param {number} [meterCap=90] Frame Meter ring capacity in ticks (`90` = 1.5 s at 60 Hz).
 * @returns {AnalysisBuffer}
 */
export function createAnalysisBuffer(historyCap = 20, meterCap = 90) {
  const history = Array.from({ length: historyCap }, () => ({ dir: 0, flags: 0, frames: 0 }));
  const meter = new Uint8Array(meterCap);
  const lastInput = { sx: 0, sy: 0, dir: 0, flags: 0 };
  let histHead = -1,
    histCount = 0,
    meterHead = 0,
    meterCount = 0,
    totalTicks = 0;

  return {
    reset() {
      histHead = -1;
      histCount = meterHead = meterCount = totalTicks = 0;
      meter.fill(0);
      lastInput.sx = lastInput.sy = lastInput.dir = lastInput.flags = 0;
    },
    pushTick(sx, sy, flags, frameTag) {
      const dir = quantize8Dir(sx, sy);
      [lastInput.sx, lastInput.sy, lastInput.dir, lastInput.flags] = [sx, sy, dir, flags];
      totalTicks++;
      if (histCount > 0 && history[histHead].dir === dir && history[histHead].flags === flags) {
        if (history[histHead].frames < 99) history[histHead].frames++;
      } else {
        histHead = histCount > 0 ? (histHead + 1) % historyCap : 0;
        const slot = history[histHead];
        slot.dir = dir;
        slot.flags = flags;
        slot.frames = 1;
        if (histCount < historyCap) histCount++;
      }
      meter[meterHead] = frameTag;
      meterHead = (meterHead + 1) % meterCap;
      if (meterCount < meterCap) meterCount++;
    },
    forEachHistory(cb) {
      for (let i = 0; i < histCount; i++) cb(history[(histHead - i + historyCap) % historyCap], i);
    },
    forEachMeter(cb) {
      const start = meterCount < meterCap ? 0 : meterHead;
      for (let i = 0; i < meterCount; i++) cb(meter[(start + i) % meterCap], i, meterCap);
    },
    getLastInput: () => lastInput,
    getHistoryCount: () => histCount,
    getMeterCount: () => meterCount,
    getTotalTicks: () => totalTicks,
  };
}
