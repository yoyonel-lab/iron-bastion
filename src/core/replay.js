// @ts-check
import { IBR2_MAX_TICKS, LIVE_FLAG, dequantizeAxis, quantizeAxis } from './replayFormat.js';
import { applyCanonicalReplayFrame } from './tickInputQueue.js';

/** Schema identifier for JSON v1 keyframe-compressed replay payloads. */
export const REPLAY_SCHEMA = 'iron-bastion.replay.v1';

/** 7-bit action bitmask stored per keyframe in JSON v1 replays and live analysis traces (`0x7f`). */
export const REPLAY_FLAG = Object.freeze({
  FIRE: 1,
  BOOST: 2,
  BRAKE: 4,
  LOCK: 8,
  ROLL_L: 16,
  ROLL_R: 32,
  BOMB: 64,
});
const REPLAY_FLAG_MASK = 0x7f;
const PULSE_MASK = REPLAY_FLAG.ROLL_L | REPLAY_FLAG.ROLL_R | REPLAY_FLAG.BOMB;
const HELD_MASK = REPLAY_FLAG.FIRE | REPLAY_FLAG.BOOST | REPLAY_FLAG.BRAKE | REPLAY_FLAG.LOCK;
const FLAG_MAP = [
  [REPLAY_FLAG.FIRE, LIVE_FLAG.FIRE],
  [REPLAY_FLAG.LOCK, LIVE_FLAG.LOCK],
  [REPLAY_FLAG.ROLL_L, LIVE_FLAG.ROLL_L],
  [REPLAY_FLAG.ROLL_R, LIVE_FLAG.ROLL_R],
  [REPLAY_FLAG.BOMB, LIVE_FLAG.BOMB],
];

/**
 * Default biomechanical plausibility thresholds enforced by {@link validateHumanReplay}.
 * `maxStickRate` is in normalized stick units/s (`+0.05` tolerance), `maxReversalHz` is axis sign flips per 1 s window,
 * `minLockHoldSec`/`minRollGapSec` are in seconds, and `fixedDt` assumes 60 Hz (`1 / 60` s).
 */
export const DEFAULT_HUMAN_PROFILE = Object.freeze({
  reactionMs: 200,
  maxStickRate: 6.0,
  maxReversalHz: 3.5,
  minLockHoldSec: 0.25,
  minRollGapSec: 0.6,
  fixedDt: 1 / 60,
});

const clampStickQ = (v) => Math.max(-100, Math.min(100, Math.round(v * 100)));
const fmtStatus = (tick, totalTicks, done) => ({
  tick,
  totalTicks,
  done,
  progress: totalTicks > 0 ? Math.min(1, tick / totalTicks) : 1,
});

function sampleSegment(events, idx, tick, out) {
  const c = events[idx];
  const n = idx + 1 < events.length ? events[idx + 1] : null;
  const u = n && n[0] > c[0] ? (tick - c[0]) / (n[0] - c[0]) : 0;
  out.sx = (c[1] + (n && u ? (n[1] - c[1]) * u : 0)) / 100;
  out.sy = (c[2] + (n && u ? (n[2] - c[2]) * u : 0)) / 100;
  out.flags = c[3];
  out.isKeyframe = tick === c[0];
}

function clearPlaybackInputs(state, sim, prevLock) {
  if (state.tickInput) {
    state.tickInput.active = false;
    state.tickInput.sx =
      state.tickInput.sy =
      state.tickInput.bank =
      state.tickInput.boost =
      state.tickInput.brake =
        0;
  }
  state.padX = state.padY = state.padBoost = state.padBrake = state.fireHoldTime = 0;
  state.fireHeld = false;
  if (prevLock) sim.releaseHomingLock?.();
}

function applyDiscrete(flags, isKeyframe, state, sim, prevLock) {
  const lockNow = Boolean(flags & REPLAY_FLAG.LOCK);
  if (lockNow && !prevLock) {
    state.rmbHeld = true;
    state.rmbHoldTime = 0;
  } else if (!lockNow && prevLock) sim.releaseHomingLock();
  if (isKeyframe) {
    if (flags & REPLAY_FLAG.ROLL_L) sim.triggerBarrelRoll(1);
    else if (flags & REPLAY_FLAG.ROLL_R) sim.triggerBarrelRoll(-1);
    if (flags & REPLAY_FLAG.BOMB) sim.triggerNovaBomb();
  }
  return lockNow;
}

/**
 * @typedef {Object} ReplayPlayer
 * @property {(keys: Set<string> | null | undefined, state: Record<string, any>, sim: Record<string, any>) => boolean} applyTick Advances playback by one 60 Hz tick; returns `false` once finished.
 * @property {(nextTick: number, nextPrevLock?: boolean) => void} seekCursor Repositions the playback cursor for checkpoint/scrubbed resume.
 * @property {() => boolean} getPrevLock Returns the previous tick's homing-lock state.
 * @property {() => { tick: number, totalTicks: number, done: boolean, progress: number }} getStatus Returns current playback progress (`progress` in `[0, 1]`).
 * @property {() => void} reset Rewinds playback to tick `0`.
 */

/**
 * Creates a playback controller for JSON `iron-bastion.replay.v1` keyframe timelines,
 * linearly interpolating stick axes `[-100, 100]` between keyframes and triggering rolls/bombs only on exact keyframe ticks.
 * @param {{ events: Array<[number, number, number, number]>, totalTicks: number }} replayData Validated JSON v1 replay payload.
 * @returns {ReplayPlayer}
 */
export function createReplayPlayer(replayData) {
  const { events, totalTicks } = replayData;
  const sample = { sx: 0, sy: 0, flags: 0, isKeyframe: false };
  let idx = 0;
  let tick = 0;
  let prevLock = false;
  let done = !events.length || totalTicks <= 0;

  function seekCursor(nextTick, nextPrevLock = false) {
    tick = Math.max(0, Math.min(nextTick | 0, totalTicks));
    prevLock = Boolean(nextPrevLock);
    done = !events.length || tick >= totalTicks;
    if (!events.length || tick <= events[0][0]) return void (idx = 0);
    let lo = 0;
    let hi = events.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (events[mid][0] <= tick) lo = mid;
      else hi = mid - 1;
    }
    idx = lo;
  }

  function applyTick(keys, state, sim) {
    if (done) return false;
    if (keys?.size > 0) keys.clear();
    while (idx + 1 < events.length && events[idx + 1][0] <= tick) idx++;
    if (tick < events[0][0]) {
      sample.sx = sample.sy = sample.flags = 0;
      sample.isKeyframe = false;
    } else sampleSegment(events, idx, tick, sample);
    state.padX = sample.sx;
    state.padY = sample.sy;
    state.padBoost = sample.flags & REPLAY_FLAG.BOOST ? 1 : 0;
    state.padBrake = sample.flags & REPLAY_FLAG.BRAKE ? 1 : 0;
    state.touchX = state.touchY = 0;
    state.mouseAim = state.autoFire = false;
    state.fireHeld = Boolean(sample.flags & REPLAY_FLAG.FIRE);
    if (!state.fireHeld) state.fireHoldTime = 0;
    prevLock = applyDiscrete(sample.flags, sample.isKeyframe, state, sim, prevLock);
    if (++tick >= totalTicks) {
      done = true;
      clearPlaybackInputs(state, sim, prevLock);
      prevLock = false;
      return false;
    }
    return true;
  }

  return {
    applyTick,
    seekCursor,
    getPrevLock: () => prevLock,
    getStatus: () => fmtStatus(tick, totalTicks, done),
    reset: () => {
      idx = tick = 0;
      prevLock = false;
      done = !events.length || totalTicks <= 0;
    },
  };
}

/**
 * Creates a per-tick playback controller for decoded binary `IBR2` columnar replays,
 * delegating each tick to {@link applyCanonicalReplayFrame}.
 * @param {{ totalTicks?: number, sx?: Int16Array, sy?: Int16Array, boost?: Uint8Array, brake?: Uint8Array, flags?: Uint16Array } | null | undefined} decoded Decoded `IBR2` payload.
 * @returns {ReplayPlayer}
 */
export function createIbr2Player(decoded) {
  const totalTicks = decoded?.totalTicks ?? 0;
  const { sx, sy, boost, brake, flags } = decoded || {};
  const empty = totalTicks <= 0 || !sx || !sy || !boost || !brake || !flags;
  let tick = 0;
  let prevLock = false;
  let done = empty;

  function applyTick(keys, state, sim) {
    if (done) return false;
    if (keys?.size > 0) keys.clear();
    state.padX = state.padY = state.padBoost = state.padBrake = state.touchX = state.touchY = 0;
    state.mouseAim = false;
    prevLock = applyCanonicalReplayFrame(
      sx[tick],
      sy[tick],
      boost[tick],
      brake[tick],
      flags[tick],
      state,
      sim,
      prevLock
    );
    if (++tick >= totalTicks) {
      done = true;
      clearPlaybackInputs(state, sim, prevLock);
      prevLock = false;
      return false;
    }
    return true;
  }

  return {
    applyTick,
    getPrevLock: () => prevLock,
    getStatus: () => fmtStatus(tick, totalTicks, done),
    reset: () => {
      tick = 0;
      prevLock = false;
      done = empty;
    },
    seekCursor: (t, pl = false) => {
      tick = Math.max(0, Math.min(t | 0, totalTicks));
      prevLock = Boolean(pl);
      done = totalTicks <= 0 || tick >= totalTicks;
    },
  };
}

function remapFlags(bits, fromIdx, toIdx) {
  let out = 0;
  for (let i = 0; i < FLAG_MAP.length; i++) if ((bits & FLAG_MAP[i][fromIdx]) !== 0) out |= FLAG_MAP[i][toIdx];
  return out;
}

/**
 * Converts per-tick `{ sx, sy, flags }` frames (using {@link REPLAY_FLAG}) into quantized `IBR2` typed-array columns
 * (`Int16Array` axes scaled by `32767`, `Uint8Array` `0`/`255` boost/brake, `Uint16Array` {@link LIVE_FLAG} bits).
 * @param {Array<{ sx?: number, sy?: number, flags?: number }> | null | undefined} frames Per-tick recorded frames.
 * @returns {{ totalTicks: number, sx: Int16Array, sy: Int16Array, boost: Uint8Array, brake: Uint8Array, flags: Uint16Array }}
 */
export function replayFramesToIbr2Columns(frames) {
  const n = Array.isArray(frames) ? frames.length : 0;
  const sx = new Int16Array(n),
    sy = new Int16Array(n),
    boost = new Uint8Array(n),
    brake = new Uint8Array(n),
    flags = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const f = frames[i];
    const rf = f?.flags || 0;
    sx[i] = quantizeAxis(f?.sx || 0);
    sy[i] = quantizeAxis(f?.sy || 0);
    boost[i] = (rf & REPLAY_FLAG.BOOST) !== 0 ? 255 : 0;
    brake[i] = (rf & REPLAY_FLAG.BRAKE) !== 0 ? 255 : 0;
    flags[i] = remapFlags(rf, 0, 1);
  }
  return { totalTicks: n, sx, sy, boost, brake, flags };
}

function validateStructure(d, v) {
  const fail = (m) => (v.push(m), false);
  if (!d || d.schema !== REPLAY_SCHEMA) return fail('invalid_schema');
  if (!Array.isArray(d.events) || !d.events.length) return fail('empty_events');
  if (!Number.isInteger(d.totalTicks) || d.totalTicks <= 0) return fail('invalid_total_ticks');
  let prev = -1;
  for (let i = 0; i < d.events.length; i++) {
    const ev = d.events[i];
    if (!Array.isArray(ev) || ev.length !== 4) return fail(`malformed_event_${i}`);
    const [t, sxQ, syQ, flags] = ev;
    if (!Number.isInteger(t) || t <= prev || t >= d.totalTicks) return fail(`non_monotonic_tick_${i}`);
    if (sxQ < -100 || sxQ > 100 || syQ < -100 || syQ > 100) return fail(`stick_out_of_range_${i}`);
    if ((flags & ~REPLAY_FLAG_MASK) !== 0) return fail(`unknown_flags_${i}`);
    prev = t;
  }
  return true;
}

function validateIbr2Structure(d, v) {
  const n = d.totalTicks;
  if (!Number.isInteger(n) || n <= 0 || n > IBR2_MAX_TICKS) return (v.push('invalid_total_ticks'), false);
  const { sx, sy, boost, brake, flags } = d;
  return sx && sy && boost && brake && flags && sx.length >= n && sy.length >= n && flags.length >= n
    ? true
    : (v.push('missing_ibr2_columns'), false);
}

function recordAxisReversal(ax, delta, tick) {
  if (Math.abs(delta) <= 1e-4) return;
  const dir = delta > 0 ? 1 : -1;
  if (ax.dir !== 0 && dir !== ax.dir) ax.reversals.push(tick);
  ax.dir = dir;
}

function computePeakWindowHz(ticks, winTicks) {
  let maxC = 0;
  for (let l = 0, r = 0; r < ticks.length; r++) {
    while (ticks[r] - ticks[l] >= winTicks) l++;
    if (r - l + 1 > maxC) maxC = r - l + 1;
  }
  return maxC;
}

function stepActionMetrics(sample, tick, dt, tr) {
  const lockNow = Boolean(sample.flags & REPLAY_FLAG.LOCK);
  if (lockNow && !tr.lockOn) {
    tr.lockOn = true;
    tr.lockStartTick = tick;
  } else if (!lockNow && tr.lockOn) {
    tr.minLockHoldSec = Math.min(tr.minLockHoldSec, (tick - tr.lockStartTick) * dt);
    tr.lockCount++;
    tr.lockOn = false;
  }
  if (!sample.isKeyframe) return;
  if (sample.flags & (REPLAY_FLAG.ROLL_L | REPLAY_FLAG.ROLL_R)) {
    if (tr.lastRollTick >= 0) tr.minRollGapSec = Math.min(tr.minRollGapSec, (tick - tr.lastRollTick) * dt);
    tr.lastRollTick = tick;
    tr.rollCount++;
  }
  if (sample.flags & REPLAY_FLAG.BOMB) tr.bombsUsed++;
}

function sampleAuditTick(replayData, isIbr2, t, idx, out) {
  if (isIbr2) {
    out.sx = dequantizeAxis(replayData.sx[t]);
    out.sy = dequantizeAxis(replayData.sy[t]);
    out.flags = remapFlags(replayData.flags[t], 1, 0);
    out.isKeyframe = true;
    return idx;
  }
  const evs = replayData.events;
  while (idx + 1 < evs.length && evs[idx + 1][0] <= t) idx++;
  if (t < evs[0][0]) {
    out.sx = out.sy = out.flags = 0;
    out.isKeyframe = false;
  } else sampleSegment(evs, idx, t, out);
  return idx;
}

function collectViolations(profile, peakStickRate, peakReversalHz, tr, v) {
  if (peakStickRate > profile.maxStickRate + 0.05) v.push(`stick_rate_exceeded:${peakStickRate.toFixed(2)}`);
  if (peakReversalHz > profile.maxReversalHz) v.push(`reversal_hz_exceeded:${peakReversalHz}`);
  if (tr.lockCount > 0 && tr.minLockHoldSec < profile.minLockHoldSec - 1e-4)
    v.push(`lock_hold_short:${tr.minLockHoldSec.toFixed(3)}`);
  if (tr.rollCount > 1 && tr.minRollGapSec < profile.minRollGapSec - 1e-4)
    v.push(`roll_gap_short:${tr.minRollGapSec.toFixed(3)}`);
}

/**
 * @typedef {Object} HumanAuditMetrics
 * @property {number} totalTicks
 * @property {number} keyframes
 * @property {number} peakStickRate
 * @property {number} peakReversalHz
 * @property {number} lockCount
 * @property {number | null} minLockHoldSec
 * @property {number} rollCount
 * @property {number | null} minRollGapSec
 * @property {number} bombsUsed
 */

/**
 * Validates structural integrity and biomechanical human plausibility for either JSON `replay.v1` or binary `IBR2` payloads.
 * @param {Record<string, any> | null | undefined} replayData JSON v1 or decoded `IBR2` replay object.
 * @param {Partial<typeof DEFAULT_HUMAN_PROFILE> | null} [profileOverride=null] Optional threshold overrides.
 * @returns {{ ok: boolean, violations: string[], metrics: HumanAuditMetrics | null }}
 */
export function validateHumanReplay(replayData, profileOverride = null) {
  const violations = [];
  const isIbr2 = replayData?.format === 'IBR2';
  if (!(isIbr2 ? validateIbr2Structure(replayData, violations) : validateStructure(replayData, violations))) {
    return { ok: false, violations, metrics: null };
  }
  const profile = {
    ...DEFAULT_HUMAN_PROFILE,
    ...(isIbr2 ? replayData.meta?.humanProfile : replayData.humanProfile),
    ...profileOverride,
  };
  const dt = profile.fixedDt;
  const totalTicks = replayData.totalTicks;
  const sample = { sx: 0, sy: 0, flags: 0, isKeyframe: false };
  const axX = { dir: 0, reversals: [] };
  const axY = { dir: 0, reversals: [] };
  const tr = {
    lockOn: false,
    lockStartTick: 0,
    lockCount: 0,
    minLockHoldSec: Infinity,
    lastRollTick: -1,
    rollCount: 0,
    minRollGapSec: Infinity,
    bombsUsed: 0,
  };
  let idx = 0,
    prevSx = 0,
    prevSy = 0,
    peakStickRate = 0;

  for (let t = 0; t < totalTicks; t++) {
    idx = sampleAuditTick(replayData, isIbr2, t, idx, sample);
    if (t > 0) {
      peakStickRate = Math.max(peakStickRate, Math.hypot(sample.sx - prevSx, sample.sy - prevSy) / dt);
      recordAxisReversal(axX, sample.sx - prevSx, t);
      recordAxisReversal(axY, sample.sy - prevSy, t);
    }
    stepActionMetrics(sample, t, dt, tr);
    prevSx = sample.sx;
    prevSy = sample.sy;
  }
  const win = Math.round(1 / dt);
  const peakReversalHz = Math.max(
    computePeakWindowHz(axX.reversals, win),
    computePeakWindowHz(axY.reversals, win)
  );
  collectViolations(profile, peakStickRate, peakReversalHz, tr, violations);
  return {
    ok: !violations.length,
    violations,
    metrics: {
      totalTicks,
      keyframes: isIbr2 ? totalTicks : replayData.events.length,
      peakStickRate: +peakStickRate.toFixed(3),
      peakReversalHz,
      lockCount: tr.lockCount,
      minLockHoldSec: tr.lockCount > 0 ? +tr.minLockHoldSec.toFixed(3) : null,
      rollCount: tr.rollCount,
      minRollGapSec: tr.rollCount > 1 ? +tr.minRollGapSec.toFixed(3) : null,
      bombsUsed: tr.bombsUsed,
    },
  };
}

function simplifyChunk(q, i0, i1, tolQ, keep) {
  if (i1 <= i0 + 1) return;
  const [a, b] = [q[i0], q[i1]];
  const span = b[0] - a[0];
  let worstErr = 0,
    worstIdx = -1;
  for (let i = i0 + 1; i < i1; i++) {
    const p = q[i];
    const u = (p[0] - a[0]) / span;
    const err = Math.max(Math.abs(p[1] - (a[1] + (b[1] - a[1]) * u)), Math.abs(p[2] - (a[2] + (b[2] - a[2]) * u)));
    if (err > worstErr) {
      worstErr = err;
      worstIdx = i;
    }
  }
  if (worstErr > tolQ && worstIdx > i0) {
    keep[worstIdx] = 1;
    simplifyChunk(q, i0, worstIdx, tolQ, keep);
    simplifyChunk(q, worstIdx, i1, tolQ, keep);
  }
}

/**
 * Compresses per-tick frames into sparse `[tick, sxQ, syQ, flags]` keyframes (`sxQ`/`syQ` in `[-100, 100]`)
 * using Ramer-Douglas-Peucker simplification while pinning all discrete pulse ticks and held-flag edges.
 * @param {Array<{ sx?: number, sy?: number, flags?: number }> | null | undefined} frames Dense per-tick input frames.
 * @param {number} [tolQ=1] Maximum stick interpolation error in quantized units (`1` = `0.01` stick unit).
 * @returns {number[][]}
 */
export function compressStickTimeline(frames, tolQ = 1) {
  if (!Array.isArray(frames) || !frames.length) return [];
  const n = frames.length;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const q = frames.map((f, i) => [i, clampStickQ(f.sx || 0), clampStickQ(f.sy || 0), f.flags || 0]);
  for (let i = 0; i < n; i++) {
    const fl = q[i][3];
    if (fl & PULSE_MASK) keep[i] = keep[Math.min(i + 1, n - 1)] = 1;
    if (i > 0 && (fl & HELD_MASK) !== (q[i - 1][3] & HELD_MASK)) keep[i - 1] = keep[i] = 1;
  }
  for (let anchor = 0, i = 1; i < n; i++) {
    if (!keep[i]) continue;
    if ((q[anchor][3] & HELD_MASK) === (q[i][3] & HELD_MASK) && !(q[anchor][3] & PULSE_MASK)) {
      simplifyChunk(q, anchor, i, tolQ, keep);
    }
    anchor = i;
  }
  return q.filter((_, i) => keep[i]);
}

/**
 * Formats a Markdown summary block (French labels) describing replay mode, duration, score/combat stats, and optional human audit.
 * @param {Record<string, any>} replayData JSON v1 or decoded `IBR2` replay object.
 * @param {{ ok: boolean, metrics: HumanAuditMetrics | null } | null} [audit=null] Optional output of {@link validateHumanReplay}.
 * @returns {string}
 */
export function formatReplaySummary(replayData, audit = null) {
  const meta = replayData?.meta || {};
  const e = {
    score: 0,
    enemiesKilled: 0,
    enemiesSpawned: 0,
    ringsCollected: 0,
    ringsSpawned: 0,
    bossesDefeated: 0,
    gensDestroyed: 0,
    barbettesDestroyed: 0,
    deaths: 0,
    minShield: 100,
    bombsUsed: 0,
    ...(meta.expected || replayData?.expected),
  };
  const dt = replayData?.tickHz ? 1 / replayData.tickHz : replayData?.fixedDt || 1 / 60;
  const unit = replayData?.format === 'IBR2' ? 'IBR2 binaire' : `${replayData.events?.length ?? 0} keyframes`;
  const lines = [
    `### Replay \`${meta.mode || replayData?.mode || 'unknown'}\` (seed \`${replayData.seed}\`)`,
    `- **Durée** : \`${((replayData.totalTicks || 0) * dt).toFixed(2)} s\` (\`${replayData.totalTicks}\` ticks @ 60 Hz, \`${unit}\`)`,
    `- **Score** : \`${e.score}\` | **Ennemis** : \`${e.enemiesKilled}/${e.enemiesSpawned}\` | **G-Rings** : \`${e.ringsCollected}/${e.ringsSpawned}\``,
    `- **Boss** : \`${e.bossesDefeated}\` vaincu(s) | **Générateurs** : \`${e.gensDestroyed}\` | **Barbettes** : \`${e.barbettesDestroyed}\``,
    `- **Survie** : \`${e.deaths}\` mort | **Bouclier min** : \`${e.minShield}%\` | **Nova Bombs** : \`${e.bombsUsed}\``,
  ];
  if (audit?.metrics) {
    const m = audit.metrics;
    lines.push(
      `- **Audit Humain** : \`${audit.ok ? 'PASS' : 'FAIL'}\` (slew max \`${m.peakStickRate}/s\`, inversions max \`${m.peakReversalHz} Hz\`, locks \`${m.lockCount}\`, rolls \`${m.rollCount}\`)`
    );
  }
  return lines.join('\n');
}
