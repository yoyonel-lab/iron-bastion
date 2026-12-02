import { deflateRawSync, gzipSync } from 'node:zlib';
import {
  IBR2_BYTES_PER_TICK,
  IBR2_HEADER_BYTES,
  IBR2_MAX_DECOMPRESSED_BYTES,
  IBR2_MAX_IMPORT_BYTES,
  IBR2_MAX_META_BYTES,
  IBR2_MAX_TICKS,
  LIVE_FLAG,
  computeCrc32,
  decodeReplayBinary,
  dequantizeAxis,
  dequantizeUnit,
} from '../../src/core/replayFormat.js';
import { base64ToCheckpointBytes, decodeSectorCheckpoint } from '../../src/core/sectorCheckpoint.js';

export const SPARK_CHARS = '▁▂▃▄▅▆▇█';

export const SECTOR_NAMES = Object.freeze({
  1: 'S1 Orbital',
  2: 'S2 Canyon',
  3: 'S3 Amazon',
});

export const ARWING_PART_SPECS = Object.freeze([
  Object.freeze({ id: 'core', label: 'core', maxHp: 100 }),
  Object.freeze({ id: 'gdiff_l', label: 'L-inner', maxHp: 54 }),
  Object.freeze({ id: 'gdiff_r', label: 'R-inner', maxHp: 54 }),
  Object.freeze({ id: 'wing_inner_l', label: 'L-outer', maxHp: 38 }),
  Object.freeze({ id: 'wing_inner_r', label: 'R-outer', maxHp: 38 }),
  Object.freeze({ id: 'wing_tip_l', label: 'L-tip', maxHp: 22 }),
  Object.freeze({ id: 'wing_tip_r', label: 'R-tip', maxHp: 22 }),
]);

/** Formats a simulation tick into `mm:ss.cc`. */
export function formatTimestamp(tick, tickHz = 60) {
  const hz = tickHz > 0 ? tickHz : 60;
  const secTotal = Math.max(0, Number(tick) || 0) / hz;
  const mins = Math.floor(secTotal / 60);
  const secs = Math.floor(secTotal % 60);
  const cs = Math.floor((secTotal - Math.floor(secTotal)) * 100 + 1e-6);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(Math.min(99, cs)).padStart(2, '0')}`;
}

/** Formats an unsigned 32-bit integer as `0x00000000`. */
export function formatHex32(value) {
  return `0x${((Number(value) || 0) >>> 0).toString(16).padStart(8, '0')}`;
}

function hexByte(b) {
  return (b & 0xff).toString(16).padStart(2, '0');
}

/** Decodes active `LIVE_FLAG` bit names from a 16-bit flags word. */
export function decodeLiveFlagNames(mask) {
  const names = [];
  for (const [name, bit] of Object.entries(LIVE_FLAG)) {
    if ((mask & bit) !== 0) names.push(name);
  }
  return names;
}

/** Returns exact raw SoA byte offsets, hex bytes, and decoded values for a single tick (zero I/O). */
export function inspectTickBinary(raw, decoded, tick) {
  const n = decoded?.totalTicks ?? 0;
  if (!decoded || n === 0) return null;
  const t = Math.max(0, Math.min(n - 1, Math.floor(Number(tick) || 0)));
  const tickHz = decoded.tickHz || 60;
  const flagWord = decoded.flags[t] & 0xffff;
  const sxQ = decoded.sx[t];
  const syQ = decoded.sy[t];
  const prevSxQ = t > 0 ? decoded.sx[t - 1] : 0;
  const prevSyQ = t > 0 ? decoded.sy[t - 1] : 0;
  const sxDelta = ((sxQ & 0xffff) - (prevSxQ & 0xffff)) & 0xffff;
  const syDelta = ((syQ & 0xffff) - (prevSyQ & 0xffff)) & 0xffff;

  let metaLen = 0;
  if (raw && raw.byteLength >= IBR2_HEADER_BYTES) {
    metaLen = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(20, true);
  }
  const soaStart = IBR2_HEADER_BYTES + metaLen;
  const planeSpec = [
    { name: 'sx_hi', offset: soaStart + t, byte: sxDelta >>> 8 },
    { name: 'sx_lo', offset: soaStart + n + t, byte: sxDelta & 0xff },
    { name: 'sy_hi', offset: soaStart + 2 * n + t, byte: syDelta >>> 8 },
    { name: 'sy_lo', offset: soaStart + 3 * n + t, byte: syDelta & 0xff },
    { name: 'boost', offset: soaStart + 4 * n + t, byte: decoded.boost[t] },
    { name: 'brake', offset: soaStart + 5 * n + t, byte: decoded.brake[t] },
    { name: 'flg_hi', offset: soaStart + 6 * n + t, byte: flagWord >>> 8 },
    { name: 'flg_lo', offset: soaStart + 7 * n + t, byte: flagWord & 0xff },
  ];
  const planes = planeSpec.map((pl) => {
    const rawVal = raw && pl.offset < raw.byteLength ? raw[pl.offset] : pl.byte;
    return {
      name: pl.name,
      offset: pl.offset,
      offsetHex: `0x${pl.offset.toString(16).padStart(4, '0')}`,
      byte: rawVal,
      hex: hexByte(rawVal),
    };
  });

  return {
    tick: t,
    timestamp: formatTimestamp(t, tickHz),
    soaStart,
    steerX: dequantizeAxis(sxQ),
    steerY: dequantizeAxis(syQ),
    sxQ,
    syQ,
    sxDeltaHex: `0x${sxDelta.toString(16).padStart(4, '0')}`,
    syDeltaHex: `0x${syDelta.toString(16).padStart(4, '0')}`,
    boost: dequantizeUnit(decoded.boost[t]),
    brake: dequantizeUnit(decoded.brake[t]),
    flags: flagWord,
    flagsHex: `0x${flagWord.toString(16).padStart(4, '0')}`,
    flagNames: decodeLiveFlagNames(flagWord),
    planes,
  };
}

function reduceBucket(values, start, end, mode) {
  if (mode === 'max') {
    let hi = -Infinity;
    for (let i = start; i < end; i++) {
      if (values[i] > hi) hi = values[i];
    }
    return hi;
  }
  let sum = 0;
  for (let i = start; i < end; i++) sum += values[i];
  return sum / (end - start);
}

/** Renders a numeric series into a multi-bucket Unicode sparkline (`▁▂▃▄▅▆▇█`). */
export function buildSparkline(values, buckets = 48, { min = 0, max = 1, mode = 'avg' } = {}) {
  const len = values?.length ?? 0;
  if (len === 0 || buckets <= 0) return '';
  const count = Math.min(buckets, len);
  const span = max - min;
  const maxIdx = SPARK_CHARS.length - 1;
  let out = '';
  for (let b = 0; b < count; b++) {
    const start = Math.floor((b * len) / count);
    const end = Math.max(start + 1, Math.floor(((b + 1) * len) / count));
    const v = reduceBucket(values, start, end, mode);
    const norm = span === 0 ? 0 : Math.max(0, Math.min(1, (v - min) / span));
    out += SPARK_CHARS[Math.round(norm * maxIdx)];
  }
  return out;
}

function verifyRawPayloadCrc(raw, totalTicks) {
  if (!raw || raw.byteLength < IBR2_HEADER_BYTES) {
    return {
      verified: false,
      valid: true,
      expected: null,
      actual: null,
      hex: null,
      metaBytes: null,
      rawBytes: IBR2_HEADER_BYTES + totalTicks * IBR2_BYTES_PER_TICK,
    };
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const metaBytes = view.getUint32(20, true);
  const expected = view.getUint32(24, true);
  const actual = computeCrc32(raw, IBR2_HEADER_BYTES, raw.byteLength);
  return {
    verified: true,
    valid: actual === expected,
    expected,
    actual,
    hex: formatHex32(expected),
    metaBytes,
    rawBytes: raw.byteLength,
  };
}

function extractStreams(decoded) {
  const n = decoded.totalTicks;
  const steerX = new Float32Array(n);
  const steerY = new Float32Array(n);
  const boost = new Float32Array(n);
  const brake = new Float32Array(n);
  const fire = new Float32Array(n);
  const lock = new Float32Array(n);
  const combat = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    steerX[i] = dequantizeAxis(decoded.sx[i]);
    steerY[i] = dequantizeAxis(decoded.sy[i]);
    boost[i] = dequantizeUnit(decoded.boost[i]);
    brake[i] = dequantizeUnit(decoded.brake[i]);
    const f = decoded.flags[i];
    const isFire = (f & (LIVE_FLAG.FIRE | LIVE_FLAG.AUTO_FIRE)) !== 0 ? 1 : 0;
    const isLock = (f & LIVE_FLAG.LOCK) !== 0 ? 1 : 0;
    fire[i] = isFire;
    lock[i] = isLock;
    combat[i] = isFire || isLock ? 1 : 0;
  }
  return { steerX, steerY, boost, brake, fire, lock, combat };
}

function summarizeAxisRange(arr) {
  if (arr.length === 0) return { min: 0, max: 0, rms: 0 };
  let min = Infinity;
  let max = -Infinity;
  let sq = 0;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v < min) min = v;
    if (v > max) max = v;
    sq += v * v;
  }
  return { min, max, rms: Math.sqrt(sq / arr.length) };
}

function computeStickMetrics(steerX, steerY, tickHz) {
  const n = steerX.length;
  let peakSpeedX = 0;
  let peakSpeedY = 0;
  let peakSpeed = 0;
  let peakSpeedTick = 0;

  for (let i = 1; i < n; i++) {
    const dx = Math.abs(steerX[i] - steerX[i - 1]) * tickHz;
    const dy = Math.abs(steerY[i] - steerY[i - 1]) * tickHz;
    const speed = Math.hypot(dx, dy);
    if (dx > peakSpeedX) peakSpeedX = dx;
    if (dy > peakSpeedY) peakSpeedY = dy;
    if (speed > peakSpeed) {
      peakSpeed = speed;
      peakSpeedTick = i;
    }
  }
  return {
    steerX: summarizeAxisRange(steerX),
    steerY: summarizeAxisRange(steerY),
    peakSpeedX,
    peakSpeedY,
    peakSpeed,
    peakSpeedTick,
  };
}

function createEventRecord(tick, tickHz, type, label, detail = '', order = 10) {
  return { tick, timestamp: formatTimestamp(tick, tickHz), type, label, detail, order };
}

function recordPulseEvents(tick, f, prevF, tickHz, counts, events) {
  const rising = f & ~prevF;
  if ((rising & LIVE_FLAG.BOMB) !== 0) {
    counts.bombs++;
    events.push(createEventRecord(tick, tickHz, 'BOMB', 'Nova Bomb', `#${counts.bombs}`, 20));
  }
  if ((rising & LIVE_FLAG.ROLL_L) !== 0) {
    counts.rollL++;
    events.push(createEventRecord(tick, tickHz, 'ROLL_L', 'Barrel Roll L', `#${counts.rollL}`, 21));
  }
  if ((rising & LIVE_FLAG.ROLL_R) !== 0) {
    counts.rollR++;
    events.push(createEventRecord(tick, tickHz, 'ROLL_R', 'Barrel Roll R', `#${counts.rollR}`, 22));
  }
  if ((rising & LIVE_FLAG.RETRY_SECTOR) !== 0) {
    counts.retrySector++;
    events.push(createEventRecord(tick, tickHz, 'RETRY_SECTOR', 'Retry secteur', `#${counts.retrySector}`, 15));
  }
  if ((rising & LIVE_FLAG.SKIP_TRANSITION) !== 0) {
    counts.skipTransition++;
    events.push(
      createEventRecord(tick, tickHz, 'SKIP_TRANSITION', 'Skip transition', `#${counts.skipTransition}`, 16)
    );
  }
  if ((rising & LIVE_FLAG.BOSS_DEBUG_JUMP) !== 0) {
    counts.bossDebugJump++;
    events.push(
      createEventRecord(tick, tickHz, 'BOSS_DEBUG_JUMP', 'Boss debug jump', `#${counts.bossDebugJump}`, 17)
    );
  }
}

function updateLockState(tick, f, tickHz, lockState, counts, events) {
  const resetMask = LIVE_FLAG.CANCEL_INPUTS | LIVE_FLAG.RETRY_SECTOR | LIVE_FLAG.BOSS_DEBUG_JUMP;
  if ((f & resetMask) !== 0) {
    lockState.active = false;
    lockState.startTick = -1;
  }
  const lockNow = (f & LIVE_FLAG.LOCK) !== 0;
  if (lockNow && !lockState.active) {
    lockState.startTick = tick;
  } else if (!lockNow && lockState.active) {
    counts.lockReleases++;
    const holdTicks = Math.max(1, tick - lockState.startTick);
    const holdSec = (holdTicks / tickHz).toFixed(2);
    events.push(createEventRecord(tick, tickHz, 'LOCK_RELEASE', 'Lock-on release', `charge ${holdSec}s`, 25));
  }
  lockState.active = lockNow;
}

function accumulateTickActivity(f, boostVal, brakeVal, active) {
  if ((f & LIVE_FLAG.FIRE) !== 0) active.fire++;
  if ((f & LIVE_FLAG.AUTO_FIRE) !== 0) active.autoFire++;
  if ((f & LIVE_FLAG.LOCK) !== 0) active.lock++;
  if (boostVal > 0) active.boost++;
  if (brakeVal > 0) active.brake++;
  if ((f & LIVE_FLAG.BANK_L) !== 0) active.bankL++;
  if ((f & LIVE_FLAG.BANK_R) !== 0) active.bankR++;
  if ((f & LIVE_FLAG.CANCEL_INPUTS) !== 0) active.cancel++;
}

function scanCombatAndEvents(decoded, tickHz) {
  const n = decoded.totalTicks;
  const active = { fire: 0, autoFire: 0, lock: 0, boost: 0, brake: 0, bankL: 0, bankR: 0, cancel: 0 };
  const counts = {
    rollL: 0,
    rollR: 0,
    bombs: 0,
    lockReleases: 0,
    retrySector: 0,
    skipTransition: 0,
    bossDebugJump: 0,
  };
  const lockState = { active: false, startTick: -1 };
  const events = [];
  let prevF = 0;

  for (let i = 0; i < n; i++) {
    const f = decoded.flags[i];
    accumulateTickActivity(f, decoded.boost[i], decoded.brake[i], active);
    recordPulseEvents(i, f, prevF, tickHz, counts, events);
    updateLockState(i, f, tickHz, lockState, counts, events);
    prevF = f;
  }

  const pct = (v) => (n > 0 ? (v / n) * 100 : 0);
  return {
    percentages: {
      firePct: pct(active.fire),
      autoFirePct: pct(active.autoFire),
      lockPct: pct(active.lock),
      boostPct: pct(active.boost),
      brakePct: pct(active.brake),
      bankLPct: pct(active.bankL),
      bankRPct: pct(active.bankR),
      cancelInputsPct: pct(active.cancel),
    },
    counts: { ...counts, rollsTotal: counts.rollL + counts.rollR },
    events,
  };
}

export const CHECKPOINT_HEX_BLOCKS = Object.freeze([
  Object.freeze({ name: 'Header & PRNG', start: 0, end: 24 }),
  Object.freeze({ name: 'Float64 Bit-Exact', start: 24, end: 88 }),
  Object.freeze({ name: 'Float32 & BGM', start: 88, end: 160 }),
  Object.freeze({ name: 'HP, Stats & Timers', start: 160, end: 192 }),
]);

/** Splits a raw 192-byte checkpoint buffer into its 4 normative Kaitai blocks as hex rows (16 B/row). */
export function formatCheckpointHexBlocks(bytes) {
  if (!bytes || bytes.byteLength === 0) return [];
  return CHECKPOINT_HEX_BLOCKS.map((blk) => {
    const rows = [];
    const end = Math.min(bytes.byteLength, blk.end);
    for (let off = blk.start; off < end; off += 16) {
      const rowEnd = Math.min(end, off + 16);
      const parts = [];
      for (let i = off; i < rowEnd; i++) parts.push(hexByte(bytes[i]));
      rows.push({
        offsetHex: `0x${off.toString(16).padStart(2, '0')}`,
        hex: parts.join(' '),
      });
    }
    return {
      name: blk.name,
      startHex: `0x${blk.start.toString(16).padStart(2, '0')}`,
      endHex: `0x${(end - 1).toString(16).padStart(2, '0')}`,
      size: Math.max(0, end - blk.start),
      rows,
    };
  });
}

function buildCheckpointDomainEntry(sectorNum, cp, tickHz, rawBytes = null) {
  const parts = ARWING_PART_SPECS.map((spec, idx) => ({
    id: spec.id,
    label: spec.label,
    hp: cp.shipPartHp[idx],
    maxHp: spec.maxHp,
    detached: (cp.shipDetachedMask & (1 << idx)) !== 0,
  }));
  const rs = cp.runStats;
  const xfadeRemSec = cp.bgm.xfadeUntilSimTime > cp.simTime ? cp.bgm.xfadeUntilSimTime - cp.simTime : 0;
  const entry = {
    sector: sectorNum,
    level: cp.level,
    sectorName: SECTOR_NAMES[cp.level] || `S${cp.level}`,
    tick: cp.tick,
    timestamp: formatTimestamp(cp.tick, tickHz),
    fsmState: cp.fsmState,
    score: cp.score,
    shield: cp.shield,
    minShield: rs.minShield,
    boost: cp.boost,
    bombs: cp.bombs,
    weaponTier: cp.weaponTier,
    parts,
    detachedMask: cp.shipDetachedMask,
    detachedParts: parts.filter((p) => p.detached).map((p) => p.label),
    runStats: {
      ...rs,
      killPct: rs.enemiesSpawned > 0 ? (rs.enemiesKilled / rs.enemiesSpawned) * 100 : 0,
      ringPct: rs.ringsSpawned > 0 ? (rs.ringsCollected / rs.ringsSpawned) * 100 : 0,
    },
    bgm: {
      trackKey: cp.bgm.trackKey,
      playing: cp.bgm.playing,
      isBoss: cp.bgm.isBoss,
      simTime: cp.simTime,
      trackStartSimTime: cp.bgm.trackStartSimTime,
      xfadeDurMs: Math.round((cp.bgm.xfadeDurSec || 0) * 1000),
      xfadeRemSec,
    },
    prng: {
      rngState: cp.rngState,
      rngHex: formatHex32(cp.rngState),
      vfxRngState: cp.vfxRngState,
      vfxRngHex: formatHex32(cp.vfxRngState),
    },
    kinematics: {
      simTime: cp.simTime,
      worldScrollZ: cp.worldScrollZ,
      worldSpeed: cp.worldSpeed,
      shipPosX: cp.shipPosX,
      shipPosY: cp.shipPosY,
      biomeMix: cp.biomeMix,
      jungleMix: cp.jungleMix,
    },
  };
  if (rawBytes) {
    Object.defineProperty(entry, 'hexBlocks', {
      value: () => formatCheckpointHexBlocks(rawBytes),
      enumerable: false,
    });
  }
  return entry;
}

/** Decodes all inline 192 B base64 checkpoints from `decoded.meta.sectorCheckpoints`. */
export function decodeInlineCheckpoints(decoded, tickHz = 60) {
  const cpMap = decoded?.meta?.sectorCheckpoints;
  if (!cpMap || typeof cpMap !== 'object') return [];
  const entries = Object.entries(cpMap).sort((a, b) => Number(a[0]) - Number(b[0]));
  return entries.map(([key, b64]) => {
    const sectorNum = Number(key);
    try {
      const bytes = base64ToCheckpointBytes(b64);
      const cp = decodeSectorCheckpoint(bytes);
      return buildCheckpointDomainEntry(sectorNum, cp, tickHz, bytes);
    } catch (err) {
      return { sector: sectorNum, error: err?.message || String(err) };
    }
  });
}

function mergeTimelineEvents(inputEvents, checkpoints, startLevel, tickHz) {
  const all = [...inputEvents];
  let prevSector = startLevel;
  for (const cp of checkpoints) {
    if (cp.error) continue;
    const fromSec = cp.level > 1 ? cp.level - 1 : prevSector;
    const label = `Secteur S${fromSec} -> S${cp.level}`;
    const detail = `score=${cp.score} shield=${Math.round(cp.shield)} (${cp.sectorName})`;
    all.push(createEventRecord(cp.tick, tickHz, 'SECTOR_BOUNDARY', label, detail, 5));
    prevSector = cp.level;
  }
  all.sort((a, b) => a.tick - b.tick || a.order - b.order);
  return all.map(({ tick, timestamp, type, label, detail }) => ({ tick, timestamp, type, label, detail }));
}

const LOCAL_STORAGE_QUOTA_CHARS = 5 * 1024 * 1024;
const SOA_PLANE_NAMES = Object.freeze(['sx_hi', 'sx_lo', 'sy_hi', 'sy_lo', 'boost', 'brake', 'flg_hi', 'flg_lo']);

function computeByteHistogram(slice) {
  const counts = new Uint32Array(256);
  const len = slice.byteLength;
  let runs = len > 0 ? 1 : 0;
  for (let i = 0; i < len; i++) {
    const b = slice[i];
    counts[b]++;
    if (i > 0 && b !== slice[i - 1]) runs++;
  }
  let entropy = 0;
  let uniqueBytes = 0;
  const freqList = [];
  for (let b = 0; b < 256; b++) {
    const c = counts[b];
    if (c === 0) continue;
    uniqueBytes++;
    const p = c / len;
    entropy -= p * Math.log2(p);
    freqList.push({ byte: b, hex: hexByte(b), count: c, pct: p * 100 });
  }
  freqList.sort((a, b) => b.count - a.count || a.byte - b.byte);
  return {
    entropy,
    uniqueBytes,
    zeroPct: len > 0 ? (counts[0] / len) * 100 : 0,
    avgRunLen: runs > 0 ? len / runs : 0,
    topBytes: freqList.slice(0, 5),
  };
}

function analyzeByteSlice(name, offset, slice) {
  const len = slice.byteLength;
  const deflateBytes = len > 0 ? deflateRawSync(slice).byteLength : 0;
  const hist = computeByteHistogram(slice);
  const sampleLen = Math.min(16, len);
  const sampleParts = [];
  for (let i = 0; i < sampleLen; i++) sampleParts.push(hexByte(slice[i]));
  return {
    name,
    offset,
    endOffset: Math.max(offset, offset + len - 1),
    offsetHex: `0x${offset.toString(16).padStart(4, '0')}`,
    endOffsetHex: `0x${Math.max(offset, offset + len - 1)
      .toString(16)
      .padStart(4, '0')}`,
    rawBytes: len,
    deflateBytes,
    ratio: deflateBytes > 0 ? len / deflateBytes : 1,
    entropy: hist.entropy,
    shannonBytes: (len * hist.entropy) / 8,
    zeroPct: hist.zeroPct,
    avgRunLen: hist.avgRunLen,
    uniqueBytes: hist.uniqueBytes,
    topBytes: hist.topBytes,
    sampleHex: sampleParts.join(' '),
  };
}

function buildNaiveAosPayload(raw, decoded, soaStart) {
  const out = new Uint8Array(raw.byteLength);
  out.set(raw.subarray(0, soaStart), 0);
  const n = decoded.totalTicks;
  let off = soaStart;
  for (let i = 0; i < n; i++) {
    const sx = decoded.sx[i] & 0xffff;
    const sy = decoded.sy[i] & 0xffff;
    const flg = decoded.flags[i] & 0xffff;
    out[off++] = sx >>> 8;
    out[off++] = sx & 0xff;
    out[off++] = sy >>> 8;
    out[off++] = sy & 0xff;
    out[off++] = decoded.boost[i];
    out[off++] = decoded.brake[i];
    out[off++] = flg >>> 8;
    out[off++] = flg & 0xff;
  }
  return out;
}

/** Performs pure in-memory binary & compression audit of an IBR2 payload (per-plane DEFLATE, Shannon H, SoA vs AoS A/B, SSOT limits). */
export function analyzeBinaryAnatomy(raw, decoded, { packedBytes = null, wasGzip = false } = {}) {
  if (!raw || raw.byteLength < IBR2_HEADER_BYTES || !decoded) return null;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const metaLen = view.getUint32(20, true);
  const soaStart = IBR2_HEADER_BYTES + metaLen;
  const n = decoded.totalTicks;

  const sections = [
    analyzeByteSlice('header', 0, raw.subarray(0, IBR2_HEADER_BYTES)),
    analyzeByteSlice('meta', IBR2_HEADER_BYTES, raw.subarray(IBR2_HEADER_BYTES, soaStart)),
  ];
  for (let k = 0; k < SOA_PLANE_NAMES.length; k++) {
    const start = soaStart + k * n;
    sections.push(analyzeByteSlice(SOA_PLANE_NAMES[k], start, raw.subarray(start, start + n)));
  }

  const totalDeflate = sections.reduce((acc, s) => acc + s.deflateBytes, 0);
  for (const s of sections) {
    s.deflateSharePct = totalDeflate > 0 ? (s.deflateBytes / totalDeflate) * 100 : 0;
  }

  const naiveAos = buildNaiveAosPayload(raw, decoded, soaStart);
  const soaGzipBytes = wasGzip && packedBytes ? packedBytes : gzipSync(raw).byteLength;
  const aosGzipBytes = gzipSync(naiveAos).byteLength;
  const soaColsDeflate = n > 0 ? deflateRawSync(raw.subarray(soaStart)).byteLength : 0;
  const aosColsDeflate = n > 0 ? deflateRawSync(naiveAos.subarray(soaStart)).byteLength : 0;
  const effectivePacked = packedBytes ?? soaGzipBytes;
  const localStorageChars = Math.ceil(effectivePacked / 3) * 4;

  return {
    sections,
    totalDeflateBytes: totalDeflate,
    soaVsAos: {
      soaGzipBytes,
      aosGzipBytes,
      fileGainRatio: soaGzipBytes > 0 ? aosGzipBytes / soaGzipBytes : 1,
      fileSavedPct: aosGzipBytes > 0 ? ((aosGzipBytes - soaGzipBytes) / aosGzipBytes) * 100 : 0,
      soaColsDeflate,
      aosColsDeflate,
      colsGainRatio: soaColsDeflate > 0 ? aosColsDeflate / soaColsDeflate : 1,
      colsSavedPct: aosColsDeflate > 0 ? ((aosColsDeflate - soaColsDeflate) / aosColsDeflate) * 100 : 0,
    },
    budgets: [
      {
        id: 'meta',
        label: 'metaLen',
        used: metaLen,
        max: IBR2_MAX_META_BYTES,
        unit: 'o',
        pct: (metaLen / IBR2_MAX_META_BYTES) * 100,
      },
      {
        id: 'ticks',
        label: 'totalTicks',
        used: n,
        max: IBR2_MAX_TICKS,
        unit: 't',
        pct: (n / IBR2_MAX_TICKS) * 100,
      },
      {
        id: 'raw',
        label: 'raw (anti-zip-bomb)',
        used: raw.byteLength,
        max: IBR2_MAX_DECOMPRESSED_BYTES,
        unit: 'o',
        pct: (raw.byteLength / IBR2_MAX_DECOMPRESSED_BYTES) * 100,
      },
      {
        id: 'import',
        label: 'packed (limite OOM)',
        used: effectivePacked,
        max: IBR2_MAX_IMPORT_BYTES,
        unit: 'o',
        pct: (effectivePacked / IBR2_MAX_IMPORT_BYTES) * 100,
      },
      {
        id: 'ls',
        label: 'localStorage b64',
        used: localStorageChars,
        max: LOCAL_STORAGE_QUOTA_CHARS,
        unit: 'ch',
        pct: (localStorageChars / LOCAL_STORAGE_QUOTA_CHARS) * 100,
      },
    ],
  };
}

function normalizeCandidate(input) {
  if (input instanceof Uint8Array) {
    const decoded = decodeReplayBinary(input);
    return {
      raw: input,
      decoded,
      packedBytes: input.byteLength,
      wasGzip: false,
      source: 'buffer',
      sourcePath: '',
    };
  }
  if (!input || !input.decoded) {
    throw new Error('analyzeIbr2Replay expects a decoded candidate or raw IBR2 Uint8Array');
  }
  return input;
}

/** Performs pure Iron Bastion domain analysis over an unpacked IBR2 replay candidate (zero I/O). */
export function analyzeIbr2Replay(input, { sparklineBuckets = 48 } = {}) {
  const candidate = normalizeCandidate(input);
  const d = candidate.decoded;
  const tickHz = d.tickHz || 60;
  const crc = verifyRawPayloadCrc(candidate.raw, d.totalTicks);
  const rawBytes = crc.rawBytes;
  const packedBytes = candidate.packedBytes ?? rawBytes;
  const soaBytes = d.totalTicks * IBR2_BYTES_PER_TICK;
  const metaBytes = crc.metaBytes ?? Math.max(0, rawBytes - IBR2_HEADER_BYTES - soaBytes);

  const streams = extractStreams(d);
  const stick = computeStickMetrics(streams.steerX, streams.steerY, tickHz);
  const combat = scanCombatAndEvents(d, tickHz);
  const checkpoints = decodeInlineCheckpoints(d, tickHz);
  const timeline = mergeTimelineEvents(combat.events, checkpoints, d.startLevel, tickHz);

  const result = {
    source: {
      kind: candidate.source || 'unknown',
      path: candidate.sourcePath || '',
    },
    header: {
      magic: d.format || 'IBR2',
      version: d.version,
      seed: d.seed,
      seedHex: formatHex32(d.seed),
      startLevel: d.startLevel,
      sectorName: SECTOR_NAMES[d.startLevel] || `S${d.startLevel}`,
      tickHz,
      totalTicks: d.totalTicks,
      durationSec: d.totalTicks / tickHz,
      duration: formatTimestamp(d.totalTicks, tickHz),
      buildHash: d.buildHash,
      buildHashHex: formatHex32(d.buildHash),
      debrisBudgetMode: d.debrisBudgetMode,
      jumpToBoss: Boolean(d.jumpToBoss),
      fixedVisualStep: Boolean(d.fixedVisualStep),
    },
    meta: {
      buildVersion: d.meta?.buildVersion ?? '?',
      commitShort: d.meta?.commitShort || 'dev',
      recordedAt: d.meta?.recordedAt ?? 'n/a',
      inputDevice: d.meta?.inputDevice ?? 'n/a',
      finalScore: d.meta?.finalScore ?? null,
      endFsm: d.meta?.endFsm ?? null,
    },
    storage: {
      packedBytes,
      rawBytes,
      headerBytes: IBR2_HEADER_BYTES,
      metaBytes,
      soaBytes,
      wasGzip: Boolean(candidate.wasGzip),
      compressionRatio: packedBytes > 0 ? rawBytes / packedBytes : 1,
      bytesPerTickPacked: d.totalTicks > 0 ? packedBytes / d.totalTicks : 0,
      bytesPerTickRaw: d.totalTicks > 0 ? rawBytes / d.totalTicks : 0,
      crc32: {
        verified: crc.verified,
        valid: crc.valid,
        hex: crc.hex,
      },
    },
    sparklines: {
      buckets: Math.min(sparklineBuckets, d.totalTicks),
      steerX: buildSparkline(streams.steerX, sparklineBuckets, { min: -1, max: 1, mode: 'avg' }),
      steerY: buildSparkline(streams.steerY, sparklineBuckets, { min: -1, max: 1, mode: 'avg' }),
      boost: buildSparkline(streams.boost, sparklineBuckets, { min: 0, max: 1, mode: 'max' }),
      brake: buildSparkline(streams.brake, sparklineBuckets, { min: 0, max: 1, mode: 'max' }),
      fire: buildSparkline(streams.fire, sparklineBuckets, { min: 0, max: 1, mode: 'avg' }),
      lock: buildSparkline(streams.lock, sparklineBuckets, { min: 0, max: 1, mode: 'avg' }),
      combat: buildSparkline(streams.combat, sparklineBuckets, { min: 0, max: 1, mode: 'avg' }),
    },
    telemetry: {
      ...combat.percentages,
      counts: combat.counts,
      stick,
      inputDevice: d.meta?.inputDevice ?? 'n/a',
      debrisBudgetMode: d.debrisBudgetMode,
    },
    timeline,
    checkpoints,
  };
  let cachedAnatomy = undefined;
  Object.defineProperty(result, 'inspectTick', {
    value: (tick) => inspectTickBinary(candidate.raw, d, tick),
    enumerable: false,
  });
  Object.defineProperty(result, 'getBinaryAnatomy', {
    value: () => {
      if (cachedAnatomy === undefined) {
        cachedAnatomy = analyzeBinaryAnatomy(candidate.raw, d, {
          packedBytes,
          wasGzip: Boolean(candidate.wasGzip),
        });
      }
      return cachedAnatomy;
    },
    enumerable: false,
  });
  return result;
}
