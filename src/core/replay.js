/**
 * Pure deterministic input replay player, independent human-constraint auditor,
 * and IBR2 / keyframe helpers.
 */
import { IBR2_MAX_TICKS, LIVE_FLAG, dequantizeAxis, quantizeAxis } from './replayFormat.js';
import { applyCanonicalReplayFrame } from './tickInputQueue.js';

export const REPLAY_SCHEMA = 'iron-bastion.replay.v1';

export const REPLAY_FLAG = Object.freeze({
  FIRE: 1,
  BOOST: 2,
  BRAKE: 4,
  LOCK: 8,
  ROLL_L: 16,
  ROLL_R: 32,
  BOMB: 64,
});

const KNOWN_FLAG_MASK =
  REPLAY_FLAG.FIRE |
  REPLAY_FLAG.BOOST |
  REPLAY_FLAG.BRAKE |
  REPLAY_FLAG.LOCK |
  REPLAY_FLAG.ROLL_L |
  REPLAY_FLAG.ROLL_R |
  REPLAY_FLAG.BOMB;

const PULSE_MASK = REPLAY_FLAG.ROLL_L | REPLAY_FLAG.ROLL_R | REPLAY_FLAG.BOMB;
const HELD_MASK = REPLAY_FLAG.FIRE | REPLAY_FLAG.BOOST | REPLAY_FLAG.BRAKE | REPLAY_FLAG.LOCK;

export const DEFAULT_HUMAN_PROFILE = Object.freeze({
  reactionMs: 200,
  maxStickRate: 6.0,
  maxReversalHz: 3.5,
  minLockHoldSec: 0.25,
  minRollGapSec: 0.6,
  fixedDt: 1 / 60,
});

function clampStickQ(v) {
  const q = Math.round(v * 100);
  return q < -100 ? -100 : q > 100 ? 100 : q;
}

function sampleSegment(events, idx, tick, out) {
  const curr = events[idx];
  const next = idx + 1 < events.length ? events[idx + 1] : null;
  if (!next || next[0] <= curr[0]) {
    out.sx = curr[1] / 100;
    out.sy = curr[2] / 100;
    out.flags = curr[3];
    out.isKeyframe = tick === curr[0];
    return;
  }
  const u = (tick - curr[0]) / (next[0] - curr[0]);
  out.sx = (curr[1] + (next[1] - curr[1]) * u) / 100;
  out.sy = (curr[2] + (next[2] - curr[2]) * u) / 100;
  out.flags = curr[3];
  out.isKeyframe = tick === curr[0];
}

function applyDiscreteActions(flags, isKeyframe, state, sim, prevLock) {
  const lockNow = Boolean(flags & REPLAY_FLAG.LOCK);
  if (lockNow && !prevLock) {
    state.rmbHeld = true;
    state.rmbHoldTime = 0;
  } else if (!lockNow && prevLock) {
    sim.releaseHomingLock();
  }
  if (isKeyframe) {
    if (flags & REPLAY_FLAG.ROLL_L) sim.triggerBarrelRoll(1);
    else if (flags & REPLAY_FLAG.ROLL_R) sim.triggerBarrelRoll(-1);
    if (flags & REPLAY_FLAG.BOMB) sim.triggerNovaBomb();
  }
  return lockNow;
}

function formatPlayerStatus(tick, totalTicks, done) {
  return {
    tick,
    totalTicks,
    done,
    progress: totalTicks > 0 ? Math.min(1, tick / totalTicks) : 1,
  };
}

/**
 * Creates a zero-allocation 60Hz tick player for an `iron-bastion.replay.v1` payload.
 * Injects legal player inputs (`padX/Y`, `padBoost/Brake`, `fireHeld`, lock, roll, bomb)
 * immediately prior to `sim.stepPhysics(FIXED_DT)`.
 */
export function createReplayPlayer(replayData) {
  const events = replayData.events;
  const totalTicks = replayData.totalTicks;
  const sample = { sx: 0, sy: 0, flags: 0, isKeyframe: false };
  let idx = 0;
  let tick = 0;
  let prevLock = false;
  let done = events.length === 0 || totalTicks <= 0;

  function reset() {
    idx = 0;
    tick = 0;
    prevLock = false;
    done = events.length === 0 || totalTicks <= 0;
  }

  function seekCursor(nextTick, nextPrevLock = false) {
    const clamped = Math.max(0, Math.min(nextTick | 0, totalTicks));
    tick = clamped;
    prevLock = Boolean(nextPrevLock);
    done = events.length === 0 || tick >= totalTicks;
    if (events.length === 0 || tick <= events[0][0]) {
      idx = 0;
      return;
    }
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
    if (keys && keys.size > 0) keys.clear();
    while (idx + 1 < events.length && events[idx + 1][0] <= tick) idx++;
    if (tick < events[0][0]) {
      sample.sx = 0;
      sample.sy = 0;
      sample.flags = 0;
      sample.isKeyframe = false;
    } else {
      sampleSegment(events, idx, tick, sample);
    }

    state.padX = sample.sx;
    state.padY = sample.sy;
    state.padBoost = sample.flags & REPLAY_FLAG.BOOST ? 1 : 0;
    state.padBrake = sample.flags & REPLAY_FLAG.BRAKE ? 1 : 0;
    state.touchX = 0;
    state.touchY = 0;
    state.mouseAim = false;
    state.autoFire = false;
    const fireOn = Boolean(sample.flags & REPLAY_FLAG.FIRE);
    state.fireHeld = fireOn;
    if (!fireOn) state.fireHoldTime = 0;

    prevLock = applyDiscreteActions(sample.flags, sample.isKeyframe, state, sim, prevLock);
    tick++;
    if (tick >= totalTicks) {
      done = true;
      state.padX = 0;
      state.padY = 0;
      state.padBoost = 0;
      state.padBrake = 0;
      state.fireHeld = false;
      state.fireHoldTime = 0;
      if (prevLock) {
        sim.releaseHomingLock();
        prevLock = false;
      }
      return false;
    }
    return true;
  }

  return {
    applyTick,
    reset,
    seekCursor,
    getPrevLock: () => prevLock,
    getStatus: () => formatPlayerStatus(tick, totalTicks, done),
  };
}

function clearPlaybackInputs(state, sim, prevLock) {
  if (state.tickInput) {
    state.tickInput.active = false;
    state.tickInput.sx = 0;
    state.tickInput.sy = 0;
    state.tickInput.bank = 0;
    state.tickInput.boost = 0;
    state.tickInput.brake = 0;
  }
  state.padX = 0;
  state.padY = 0;
  state.padBoost = 0;
  state.padBrake = 0;
  state.fireHeld = false;
  state.fireHoldTime = 0;
  if (prevLock) sim.releaseHomingLock?.();
}

/**
 * Zero-allocation 60Hz tick player driving decoded binary `IBR2` SoA columns through the
 * canonical `applyCanonicalReplayFrame` path (bit-for-bit identical to live IBR2 replay).
 */
export function createIbr2Player(decoded) {
  const totalTicks = decoded?.totalTicks ?? 0;
  const { sx, sy, boost, brake, flags } = decoded || {};
  let tick = 0;
  let prevLock = false;
  let done = totalTicks <= 0 || !sx || !sy || !boost || !brake || !flags;

  function reset() {
    tick = 0;
    prevLock = false;
    done = totalTicks <= 0 || !sx || !sy || !boost || !brake || !flags;
  }

  function seekCursor(nextTick, nextPrevLock = false) {
    tick = Math.max(0, Math.min(nextTick | 0, totalTicks));
    prevLock = Boolean(nextPrevLock);
    done = totalTicks <= 0 || tick >= totalTicks;
  }

  function applyTick(keys, state, sim) {
    if (done) return false;
    if (keys && keys.size > 0) keys.clear();
    state.padX = 0;
    state.padY = 0;
    state.padBoost = 0;
    state.padBrake = 0;
    state.touchX = 0;
    state.touchY = 0;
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
    tick++;
    if (tick >= totalTicks) {
      done = true;
      clearPlaybackInputs(state, sim, prevLock);
      prevLock = false;
      return false;
    }
    return true;
  }

  return {
    applyTick,
    reset,
    seekCursor,
    getPrevLock: () => prevLock,
    getStatus: () => formatPlayerStatus(tick, totalTicks, done),
  };
}

function mapReplayFlagsToLive(rf) {
  let lf = 0;
  if ((rf & REPLAY_FLAG.FIRE) !== 0) lf |= LIVE_FLAG.FIRE;
  if ((rf & REPLAY_FLAG.LOCK) !== 0) lf |= LIVE_FLAG.LOCK;
  if ((rf & REPLAY_FLAG.ROLL_L) !== 0) lf |= LIVE_FLAG.ROLL_L;
  if ((rf & REPLAY_FLAG.ROLL_R) !== 0) lf |= LIVE_FLAG.ROLL_R;
  if ((rf & REPLAY_FLAG.BOMB) !== 0) lf |= LIVE_FLAG.BOMB;
  return lf;
}

/** Converts legacy per-tick `{ sx, sy, flags }` frames (REPLAY_FLAG) into IBR2 SoA typed arrays. */
export function replayFramesToIbr2Columns(frames) {
  const n = Array.isArray(frames) ? frames.length : 0;
  const sx = new Int16Array(n);
  const sy = new Int16Array(n);
  const boost = new Uint8Array(n);
  const brake = new Uint8Array(n);
  const flags = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const f = frames[i];
    const rf = f?.flags || 0;
    sx[i] = quantizeAxis(f?.sx || 0);
    sy[i] = quantizeAxis(f?.sy || 0);
    boost[i] = (rf & REPLAY_FLAG.BOOST) !== 0 ? 255 : 0;
    brake[i] = (rf & REPLAY_FLAG.BRAKE) !== 0 ? 255 : 0;
    flags[i] = mapReplayFlagsToLive(rf);
  }
  return { totalTicks: n, sx, sy, boost, brake, flags };
}

function validateStructure(replayData, violations) {
  if (!replayData || replayData.schema !== REPLAY_SCHEMA) {
    violations.push('invalid_schema');
    return false;
  }
  if (!Array.isArray(replayData.events) || replayData.events.length === 0) {
    violations.push('empty_events');
    return false;
  }
  if (!Number.isInteger(replayData.totalTicks) || replayData.totalTicks <= 0) {
    violations.push('invalid_total_ticks');
    return false;
  }
  let prevTick = -1;
  for (let i = 0; i < replayData.events.length; i++) {
    const ev = replayData.events[i];
    if (!Array.isArray(ev) || ev.length !== 4) {
      violations.push(`malformed_event_${i}`);
      return false;
    }
    const [t, sxQ, syQ, flags] = ev;
    if (!Number.isInteger(t) || t <= prevTick || t >= replayData.totalTicks) {
      violations.push(`non_monotonic_tick_${i}`);
      return false;
    }
    if (sxQ < -100 || sxQ > 100 || syQ < -100 || syQ > 100) {
      violations.push(`stick_out_of_range_${i}`);
      return false;
    }
    if ((flags & ~KNOWN_FLAG_MASK) !== 0) {
      violations.push(`unknown_flags_${i}`);
      return false;
    }
    prevTick = t;
  }
  return true;
}

function recordAxisReversal(axisState, delta, tick) {
  if (Math.abs(delta) <= 1e-4) return;
  const dir = delta > 0 ? 1 : -1;
  if (axisState.dir !== 0 && dir !== axisState.dir) axisState.reversals.push(tick);
  axisState.dir = dir;
}

function computePeakWindowHz(ticks, windowTicks) {
  let maxCount = 0;
  let left = 0;
  for (let right = 0; right < ticks.length; right++) {
    while (ticks[right] - ticks[left] >= windowTicks) left++;
    const count = right - left + 1;
    if (count > maxCount) maxCount = count;
  }
  return maxCount;
}

function stepActionMetrics(sample, tick, dt, tracker) {
  const lockNow = Boolean(sample.flags & REPLAY_FLAG.LOCK);
  if (lockNow && !tracker.lockOn) {
    tracker.lockOn = true;
    tracker.lockStartTick = tick;
  } else if (!lockNow && tracker.lockOn) {
    const dur = (tick - tracker.lockStartTick) * dt;
    if (dur < tracker.minLockHoldSec) tracker.minLockHoldSec = dur;
    tracker.lockCount++;
    tracker.lockOn = false;
  }
  if (!sample.isKeyframe) return;
  if (sample.flags & (REPLAY_FLAG.ROLL_L | REPLAY_FLAG.ROLL_R)) {
    if (tracker.lastRollTick >= 0) {
      const gap = (tick - tracker.lastRollTick) * dt;
      if (gap < tracker.minRollGapSec) tracker.minRollGapSec = gap;
    }
    tracker.lastRollTick = tick;
    tracker.rollCount++;
  }
  if (sample.flags & REPLAY_FLAG.BOMB) tracker.bombsUsed++;
}

function sampleAtTick(events, idx, tick, out) {
  while (idx + 1 < events.length && events[idx + 1][0] <= tick) idx++;
  if (tick < events[0][0]) {
    out.sx = 0;
    out.sy = 0;
    out.flags = 0;
    out.isKeyframe = false;
  } else {
    sampleSegment(events, idx, tick, out);
  }
  return idx;
}

function collectHumanViolations(profile, peakStickRate, peakReversalHz, tracker, violations) {
  if (peakStickRate > profile.maxStickRate + 0.05) {
    violations.push(`stick_rate_exceeded:${peakStickRate.toFixed(2)}`);
  }
  if (peakReversalHz > profile.maxReversalHz) violations.push(`reversal_hz_exceeded:${peakReversalHz}`);
  if (tracker.lockCount > 0 && tracker.minLockHoldSec < profile.minLockHoldSec - 1e-4) {
    violations.push(`lock_hold_short:${tracker.minLockHoldSec.toFixed(3)}`);
  }
  if (tracker.rollCount > 1 && tracker.minRollGapSec < profile.minRollGapSec - 1e-4) {
    violations.push(`roll_gap_short:${tracker.minRollGapSec.toFixed(3)}`);
  }
}

function validateIbr2Structure(replayData, violations) {
  const n = replayData.totalTicks;
  if (!Number.isInteger(n) || n <= 0 || n > IBR2_MAX_TICKS) {
    violations.push('invalid_total_ticks');
    return false;
  }
  const { sx, sy, boost, brake, flags } = replayData;
  if (!sx || !sy || !boost || !brake || !flags || sx.length < n || sy.length < n || flags.length < n) {
    violations.push('missing_ibr2_columns');
    return false;
  }
  return true;
}

function liveFlagsToAuditFlags(lf) {
  let rf = 0;
  if ((lf & LIVE_FLAG.FIRE) !== 0) rf |= REPLAY_FLAG.FIRE;
  if ((lf & LIVE_FLAG.LOCK) !== 0) rf |= REPLAY_FLAG.LOCK;
  if ((lf & LIVE_FLAG.ROLL_L) !== 0) rf |= REPLAY_FLAG.ROLL_L;
  if ((lf & LIVE_FLAG.ROLL_R) !== 0) rf |= REPLAY_FLAG.ROLL_R;
  if ((lf & LIVE_FLAG.BOMB) !== 0) rf |= REPLAY_FLAG.BOMB;
  return rf;
}

function sampleIbr2AtTick(replayData, tick, out) {
  out.sx = dequantizeAxis(replayData.sx[tick]);
  out.sy = dequantizeAxis(replayData.sy[tick]);
  out.flags = liveFlagsToAuditFlags(replayData.flags[tick]);
  out.isKeyframe = true;
}

/**
 * Independent post-hoc auditor proving a replay (IBR2 binary or legacy v1) obeys human motor
 * constraints (stick slew-rate, directional reversal Hz, lock hold duration, roll spacing).
 */
export function validateHumanReplay(replayData, profileOverride = null) {
  const violations = [];
  const isIbr2 = replayData?.format === 'IBR2';
  const valid = isIbr2 ? validateIbr2Structure(replayData, violations) : validateStructure(replayData, violations);
  if (!valid) {
    return { ok: false, violations, metrics: null };
  }
  const embeddedProfile = isIbr2 ? replayData.meta?.humanProfile : replayData.humanProfile;
  const profile = { ...DEFAULT_HUMAN_PROFILE, ...embeddedProfile, ...profileOverride };
  const dt = profile.fixedDt;
  const totalTicks = replayData.totalTicks;
  const sample = { sx: 0, sy: 0, flags: 0, isKeyframe: false };
  const axX = { dir: 0, reversals: [] };
  const axY = { dir: 0, reversals: [] };
  const tracker = {
    lockOn: false,
    lockStartTick: 0,
    lockCount: 0,
    minLockHoldSec: Infinity,
    lastRollTick: -1,
    rollCount: 0,
    minRollGapSec: Infinity,
    bombsUsed: 0,
  };

  let idx = 0;
  let prevSx = 0;
  let prevSy = 0;
  let peakStickRate = 0;

  for (let t = 0; t < totalTicks; t++) {
    if (isIbr2) sampleIbr2AtTick(replayData, t, sample);
    else idx = sampleAtTick(replayData.events, idx, t, sample);
    if (t > 0) {
      const dx = sample.sx - prevSx;
      const dy = sample.sy - prevSy;
      const rate = Math.hypot(dx, dy) / dt;
      if (rate > peakStickRate) peakStickRate = rate;
      recordAxisReversal(axX, dx, t);
      recordAxisReversal(axY, dy, t);
    }
    stepActionMetrics(sample, t, dt, tracker);
    prevSx = sample.sx;
    prevSy = sample.sy;
  }

  const windowTicks = Math.round(1 / dt);
  const peakReversalHz = Math.max(
    computePeakWindowHz(axX.reversals, windowTicks),
    computePeakWindowHz(axY.reversals, windowTicks)
  );
  collectHumanViolations(profile, peakStickRate, peakReversalHz, tracker, violations);

  return {
    ok: violations.length === 0,
    violations,
    metrics: {
      totalTicks,
      keyframes: isIbr2 ? totalTicks : replayData.events.length,
      peakStickRate: +peakStickRate.toFixed(3),
      peakReversalHz,
      lockCount: tracker.lockCount,
      minLockHoldSec: tracker.lockCount > 0 ? +tracker.minLockHoldSec.toFixed(3) : null,
      rollCount: tracker.rollCount,
      minRollGapSec: tracker.rollCount > 1 ? +tracker.minRollGapSec.toFixed(3) : null,
      bombsUsed: tracker.bombsUsed,
    },
  };
}

function maxSegmentError(quantized, i0, i1) {
  const a = quantized[i0];
  const b = quantized[i1];
  const span = b[0] - a[0];
  let worstErr = 0;
  let worstIdx = -1;
  for (let i = i0 + 1; i < i1; i++) {
    const p = quantized[i];
    const u = (p[0] - a[0]) / span;
    const ex = Math.abs(p[1] - (a[1] + (b[1] - a[1]) * u));
    const ey = Math.abs(p[2] - (a[2] + (b[2] - a[2]) * u));
    const err = ex > ey ? ex : ey;
    if (err > worstErr) {
      worstErr = err;
      worstIdx = i;
    }
  }
  return { worstErr, worstIdx };
}

function simplifyChunk(quantized, i0, i1, tolQ, keep) {
  if (i1 <= i0 + 1) return;
  const { worstErr, worstIdx } = maxSegmentError(quantized, i0, i1);
  if (worstErr > tolQ && worstIdx > i0) {
    keep[worstIdx] = 1;
    simplifyChunk(quantized, i0, worstIdx, tolQ, keep);
    simplifyChunk(quantized, worstIdx, i1, tolQ, keep);
  }
}

function markMandatoryKeyframes(frames, q, keep) {
  const n = frames.length;
  for (let i = 0; i < n; i++) {
    const f = frames[i];
    const flags = f.flags || 0;
    q[i] = [i, clampStickQ(f.sx || 0), clampStickQ(f.sy || 0), flags];
    if ((flags & PULSE_MASK) !== 0) {
      keep[i] = 1;
      if (i + 1 < n) keep[i + 1] = 1;
    }
    if (i > 0 && (flags & HELD_MASK) !== (q[i - 1][3] & HELD_MASK)) {
      keep[i - 1] = 1;
      keep[i] = 1;
    }
  }
}

/**
 * Compresses a tick-by-tick input array `[{ sx, sy, flags }]` into compact
 * keyframes `[tick, sxQ, syQ, flags]` while preserving every flag transition and pulse verbatim.
 */
export function compressStickTimeline(frames, tolQ = 1) {
  if (!Array.isArray(frames) || frames.length === 0) return [];
  const n = frames.length;
  const q = new Array(n);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  markMandatoryKeyframes(frames, q, keep);

  let anchor = 0;
  for (let i = 1; i < n; i++) {
    if (!keep[i]) continue;
    const sameHeld = (q[anchor][3] & HELD_MASK) === (q[i][3] & HELD_MASK);
    if (sameHeld && (q[anchor][3] & PULSE_MASK) === 0) simplifyChunk(q, anchor, i, tolQ, keep);
    anchor = i;
  }

  const out = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(q[i]);
  }
  return out;
}

/** Formats a concise human-readable Markdown summary for a replay (IBR2 or legacy) & its run stats. */
export function formatReplaySummary(replayData, audit = null) {
  const meta = replayData?.meta || {};
  const exp = meta.expected || replayData?.expected || {};
  const mode = meta.mode || replayData?.mode || 'unknown';
  const dt = replayData?.tickHz ? 1 / replayData.tickHz : replayData?.fixedDt || 1 / 60;
  const sec = ((replayData.totalTicks || 0) * dt).toFixed(2);
  const unitLabel = replayData?.format === 'IBR2' ? `IBR2 binaire` : `${replayData.events?.length ?? 0} keyframes`;
  const lines = [
    `### Replay \`${mode}\` (seed \`${replayData.seed}\`)`,
    `- **Durée** : \`${sec} s\` (\`${replayData.totalTicks}\` ticks @ 60 Hz, \`${unitLabel}\`)`,
    `- **Score** : \`${exp.score ?? 0}\` | **Ennemis** : \`${exp.enemiesKilled ?? 0}/${exp.enemiesSpawned ?? 0}\` | **G-Rings** : \`${exp.ringsCollected ?? 0}/${exp.ringsSpawned ?? 0}\``,
    `- **Boss** : \`${exp.bossesDefeated ?? 0}\` vaincu(s) | **Générateurs** : \`${exp.gensDestroyed ?? 0}\` | **Barbettes** : \`${exp.barbettesDestroyed ?? 0}\``,
    `- **Survie** : \`${exp.deaths ?? 0}\` mort | **Bouclier min** : \`${exp.minShield ?? 100}%\` | **Nova Bombs** : \`${exp.bombsUsed ?? 0}\``,
  ];
  if (audit?.metrics) {
    const m = audit.metrics;
    lines.push(
      `- **Audit Humain** : \`${audit.ok ? 'PASS' : 'FAIL'}\` (slew max \`${m.peakStickRate}/s\`, inversions max \`${m.peakReversalHz} Hz\`, locks \`${m.lockCount}\`, rolls \`${m.rollCount}\`)`
    );
  }
  return lines.join('\n');
}
