import { REPLAY_SCHEMA, REPLAY_FLAG } from './replay.js';

export const REPLAY_CHECKPOINT_INTERVAL_TICKS = 300;
export const REPLAY_HEARTBEAT_TICKS = 60;
export const DEFAULT_MAX_KEYFRAMES = 12000;
export const DEFAULT_MAX_MARKERS = 64;
export const DEFAULT_MAX_CHECKPOINTS = 120;

const PULSE_FLAGS = REPLAY_FLAG.ROLL_L | REPLAY_FLAG.ROLL_R | REPLAY_FLAG.BOMB;

function clampStickQ(v) {
  const q = Math.round((Number(v) || 0) * 100);
  if (q < -100) return -100;
  if (q > 100) return 100;
  return q;
}

function cleanDetail(str, maxLen = 80) {
  if (typeof str !== 'string' || !str) return '';
  return str
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Zero-allocation 60Hz deterministic gameplay input recorder.
 * Stores delta keyframes in pre-allocated TypedArrays (~84 KB fixed RAM for 12,000 keyframes),
 * plus bounded event markers and 5-second anti-drift checkpoints.
 * Produces an `iron-bastion.replay.v1`-compatible payload directly playable by `createReplayPlayer()`.
 */
export function createSessionRecorder({
  maxKeyframes = DEFAULT_MAX_KEYFRAMES,
  maxMarkers = DEFAULT_MAX_MARKERS,
  maxCheckpoints = DEFAULT_MAX_CHECKPOINTS,
} = {}) {
  const capKf = Math.max(64, maxKeyframes | 0);
  const capMarkers = Math.max(8, maxMarkers | 0);
  const capCp = Math.max(8, maxCheckpoints | 0);

  const kfTicks = new Uint32Array(capKf);
  const kfSx = new Int8Array(capKf);
  const kfSy = new Int8Array(capKf);
  const kfFlags = new Uint8Array(capKf);

  const markers = [];
  const checkpoints = [];

  let active = false;
  let tick = 0;
  let kfCount = 0;
  let lastKfTick = -999;
  let prevSx = 0;
  let prevSy = 0;
  let prevFlags = 0;
  let pendingPulses = 0;
  let hasErrorMarker = false;

  let seed = 0xc0ffee;
  let startLevel = 1;
  let runIndex = 0;
  let retry = false;
  let outcome = 'PARTIAL';

  function beginRun({
    seed: runSeed = 0xc0ffee,
    startLevel: lvl = 1,
    runIndex: idx = 0,
    retry: isRetry = false,
  } = {}) {
    active = true;
    tick = 0;
    kfCount = 0;
    lastKfTick = -999;
    prevSx = 0;
    prevSy = 0;
    prevFlags = 0;
    pendingPulses = 0;
    hasErrorMarker = false;
    markers.length = 0;
    checkpoints.length = 0;

    seed = runSeed >>> 0;
    startLevel = Math.max(1, lvl | 0);
    runIndex = Math.max(0, idx | 0);
    retry = Boolean(isRetry);
    outcome = 'PARTIAL';
  }

  function notePulse(flagBit) {
    if (!active) return;
    pendingPulses |= flagBit & PULSE_FLAGS;
  }

  function noteMarker(kind, detail = '') {
    if (!active) return;
    if (kind === 'js_error' || kind === 'webgl_lost') hasErrorMarker = true;
    if (markers.length >= capMarkers) return;
    markers.push([tick, cleanDetail(String(kind || 'event'), 24), cleanDetail(String(detail || ''), 80)]);
  }

  function recordTick({
    sx = 0,
    sy = 0,
    fire = false,
    boost = false,
    brake = false,
    lock = false,
    pulses = 0,
    worldScrollZ = 0,
    score = 0,
    shield = 0,
    fsm = '',
  } = {}) {
    if (!active) return;

    const sxQ = clampStickQ(sx);
    const syQ = clampStickQ(sy);
    const allPulses = (pendingPulses | pulses) & PULSE_FLAGS;
    pendingPulses = 0;

    let flags = allPulses;
    if (fire) flags |= REPLAY_FLAG.FIRE;
    if (boost) flags |= REPLAY_FLAG.BOOST;
    if (brake) flags |= REPLAY_FLAG.BRAKE;
    if (lock) flags |= REPLAY_FLAG.LOCK;

    const analogChanged = (Math.abs(sxQ - prevSx) >= 4 || Math.abs(syQ - prevSy) >= 4) && tick - lastKfTick >= 3;
    const changed =
      kfCount === 0 ||
      analogChanged ||
      flags !== prevFlags ||
      allPulses !== 0 ||
      tick - lastKfTick >= REPLAY_HEARTBEAT_TICKS;

    if (changed && kfCount < capKf) {
      kfTicks[kfCount] = tick;
      kfSx[kfCount] = sxQ;
      kfSy[kfCount] = syQ;
      kfFlags[kfCount] = flags;
      kfCount++;
      lastKfTick = tick;
      prevSx = sxQ;
      prevSy = syQ;
      prevFlags = flags & ~PULSE_FLAGS;
    }

    if (tick > 0 && tick % REPLAY_CHECKPOINT_INTERVAL_TICKS === 0 && checkpoints.length < capCp) {
      checkpoints.push([tick, Math.round(worldScrollZ), Math.round(score), Math.round(shield), String(fsm || '')]);
    }

    tick++;
  }

  function finishRun(finalOutcome = 'PARTIAL') {
    if (!active) return;
    outcome = cleanDetail(String(finalOutcome || 'PARTIAL'), 24) || 'PARTIAL';
    active = false;
  }

  function buildReplayPayload(meta = {}) {
    if (tick <= 0 || kfCount <= 0) return null;
    const events = new Array(kfCount);
    for (let i = 0; i < kfCount; i++) {
      events[i] = [kfTicks[i], kfSx[i], kfSy[i], kfFlags[i]];
    }
    return {
      schema: REPLAY_SCHEMA,
      mode: 'user_session',
      seed,
      startLevel,
      totalTicks: tick,
      events,
      meta: {
        runIndex,
        retry,
        outcome,
        hasError: hasErrorMarker,
        ...meta,
      },
      markers: markers.slice(),
      checkpoints: checkpoints.slice(),
    };
  }

  function getStats() {
    return {
      active,
      tick,
      kfCount,
      runIndex,
      seed,
      startLevel,
      outcome,
      hasErrorMarker,
      markerCount: markers.length,
      checkpointCount: checkpoints.length,
    };
  }

  return {
    beginRun,
    notePulse,
    noteMarker,
    recordTick,
    finishRun,
    buildReplayPayload,
    getStats,
  };
}
