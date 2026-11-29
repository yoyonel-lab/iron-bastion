/**
 * Pure zero-allocation data structures for the SF6-style Live Analysis Overlay:
 * - Sidecar bot decision trace format (`iron-bastion.trace.v1`) & RLE compressor/cursor
 * - 60Hz Input History ring-buffer (frame-counted 8-way direction + button flags)
 * - 90-frame Frame Meter ring-buffer (FSM / combat / dodge / guard telemetry)
 */
import { REPLAY_FLAG } from './replay.js';

export const TRACE_SCHEMA = 'iron-bastion.trace.v1';

/** Canonical bot / live decision branch IDs (matches SVG graph node IDs). */
export const DECISION_BRANCH = Object.freeze({
  HUMAN: 0,
  RING: 1,
  ENEMY: 2,
  CRUISE: 3,
  BOSS_BARB: 4,
  BOSS_GEN: 5,
  BOSS_CORE: 6,
  TRANSITION: 7,
});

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

/** Bitmask for live tactical modifiers active on a given tick. */
export const DECISION_FLAG = Object.freeze({
  AVOID_OBS: 1,
  DODGE_BOLT: 2,
  DODGE_BEAM: 4,
  DODGE_BOA: 8,
  GUARD_CORE: 16,
  VANTAGE_OFFSET: 32,
  MOTOR_CLAMP: 64,
});

/** Single-byte Frame Meter category per 60Hz tick (color-coded strip). */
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

/** 8-way direction index: 0=N, 1=R, 2=UR, 3=U, 4=UL, 5=L, 6=DL, 7=D, 8=DR. */
export function quantize8Dir(sx, sy, deadzone = 0.16) {
  const mag = Math.hypot(sx, sy);
  if (mag < deadzone) return 0;
  const angle = Math.atan2(sy, sx);
  const octant = Math.round((angle * 4) / Math.PI);
  const norm = ((octant % 8) + 8) % 8;
  return norm + 1;
}

const SAFE_TRACE_PATH = /^[a-zA-Z0-9_./-]+\.trace\.json$/;

export function isSafeTracePath(urlPath) {
  if (typeof urlPath !== 'string' || urlPath.length === 0) return false;
  if (urlPath.includes('..') || urlPath.startsWith('/') || urlPath.includes('://')) return false;
  return SAFE_TRACE_PATH.test(urlPath);
}

/** Derives sidecar trace path from a replay URL (`foo.replay.json` -> `foo.trace.json`). */
export function deriveTraceUrl(replayUrl) {
  if (typeof replayUrl !== 'string' || !replayUrl.endsWith('.replay.json')) return null;
  const candidate = replayUrl.slice(0, -'.replay.json'.length) + '.trace.json';
  return isSafeTracePath(candidate) ? candidate : null;
}

function quantizeCoord(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 10);
}

function sameDecisionRow(a, b) {
  return (
    a[1] === b[1] &&
    a[2] === b[2] &&
    a[3] === b[3] &&
    a[6] === b[6] &&
    Math.abs(a[4] - b[4]) <= 10 &&
    Math.abs(a[5] - b[5]) <= 10
  );
}

/**
 * RLE-compresses per-tick bot decisions into compact keyframes:
 * `[tick, branchId, targetLabel, targetHp, aimX10, aimY10, reasonFlags]`.
 */
export function compressDecisionTrace(rawDecisions) {
  if (!Array.isArray(rawDecisions) || rawDecisions.length === 0) return [];
  const out = [];
  let prev = null;
  for (let tick = 0; tick < rawDecisions.length; tick++) {
    const d = rawDecisions[tick];
    if (!d) continue;
    const row = [
      tick,
      d.branch ?? DECISION_BRANCH.TRANSITION,
      d.target || '',
      Number.isFinite(d.hp) ? Math.round(d.hp) : -1,
      quantizeCoord(d.aimX ?? 0),
      quantizeCoord(d.aimY ?? 0),
      d.reasons ?? 0,
    ];
    if (!prev || !sameDecisionRow(prev, row)) {
      out.push(row);
      prev = row;
    }
  }
  return out;
}

/** Zero-allocation O(1) amortized reader over a `iron-bastion.trace.v1` payload. */
export function createDecisionTraceCursor(traceData) {
  const entries = traceData?.schema === TRACE_SCHEMA && Array.isArray(traceData.entries) ? traceData.entries : [];
  let idx = 0;
  const out = {
    tick: 0,
    branch: DECISION_BRANCH.HUMAN,
    target: '',
    hp: -1,
    aimX: 0,
    aimY: 0,
    reasons: 0,
  };

  function reset() {
    idx = 0;
  }

  function sampleAtTick(tick) {
    if (entries.length === 0) return null;
    if (tick < entries[idx][0]) idx = 0;
    while (idx + 1 < entries.length && entries[idx + 1][0] <= tick) idx++;
    if (tick < entries[idx][0]) return null;
    const row = entries[idx];
    out.tick = row[0];
    out.branch = row[1];
    out.target = row[2];
    out.hp = row[3];
    out.aimX = row[4] / 10;
    out.aimY = row[5] / 10;
    out.reasons = row[6];
    return out;
  }

  return { reset, sampleAtTick, getLength: () => entries.length };
}

function readKeyboardStick(keys) {
  if (!keys) return { sx: 0, sy: 0 };
  const left = keys.has('KeyA') || keys.has('ArrowLeft');
  const right = keys.has('KeyD') || keys.has('ArrowRight');
  const up = keys.has('KeyW') || keys.has('ArrowUp');
  const down = keys.has('KeyS') || keys.has('ArrowDown');
  return { sx: (right ? 1 : 0) - (left ? 1 : 0), sy: (up ? 1 : 0) - (down ? 1 : 0) };
}

/** Resolves effective player/replay stick and button bitmask from live engine state + keys. */
export function sampleLiveInputState(state, keys) {
  const kbd = readKeyboardStick(keys);
  let sx = kbd.sx;
  let sy = kbd.sy;
  if (sx === 0 && sy === 0) {
    sx = state.touchX || 0;
    sy = state.touchY || 0;
  }
  if (sx === 0 && sy === 0) {
    sx = state.padX || 0;
    sy = state.padY || 0;
  }
  if (sx === 0 && sy === 0 && state.mouseAim) {
    sx = Math.max(-1, Math.min(1, (state.mouseX || 0) * 1.35));
    sy = Math.max(-1, Math.min(1, (state.mouseY || 0) * 1.35));
  }
  let flags = 0;
  if (state.fireHeld) flags |= REPLAY_FLAG.FIRE;
  if (state.padBoost > 0.25 || keys?.has('Space')) flags |= REPLAY_FLAG.BOOST;
  if (state.padBrake > 0.25 || keys?.has('KeyC')) flags |= REPLAY_FLAG.BRAKE;
  if (state.rmbHeld) flags |= REPLAY_FLAG.LOCK;
  if (state.rollTimer > 0) flags |= state.rollDir >= 0 ? REPLAY_FLAG.ROLL_L : REPLAY_FLAG.ROLL_R;
  return { sx, sy, flags };
}

/** Classifies a single 60Hz tick into a Frame Meter color tag. */
export function classifyFrameTag(state, decision) {
  const fsm = state.fsm?.current || '';
  if (decision && (decision.reasons & DECISION_FLAG.GUARD_CORE) !== 0) return FRAME_TAG.GUARD_CORE;
  if (state.rollTimer > 0) return FRAME_TAG.ROLL;
  if (
    decision &&
    (decision.reasons & (DECISION_FLAG.AVOID_OBS | DECISION_FLAG.DODGE_BEAM | DECISION_FLAG.DODGE_BOA)) !== 0
  ) {
    return FRAME_TAG.AVOID;
  }
  if (state.rmbHeld || state.lockedTarget) return FRAME_TAG.LOCK;
  if (state.phaseInvulnTimer > 0 || state.invulnTimer > 0) return FRAME_TAG.INVULN;
  if (fsm === 'BOSS_COMBAT') return state.bossSubPhase === 'B' ? FRAME_TAG.BOSS_B : FRAME_TAG.BOSS_A;
  if (fsm === 'CORRIDOR_PLAY' || fsm === 'CORRIDOR') return FRAME_TAG.CORRIDOR;
  if (fsm === 'STAGE_INTRO' || fsm === 'BOSS_APPROACH' || fsm === 'BOSS_REVEAL' || fsm === 'STAGE_WARP') {
    return FRAME_TAG.TRANSITION;
  }
  return FRAME_TAG.IDLE;
}

/**
 * Zero-GC fixed-capacity ring buffers for the SF6 Input History (20 rows)
 * and 90-frame Frame Meter strip.
 */
export function createAnalysisBuffer(historyCap = 20, meterCap = 90) {
  const history = Array.from({ length: historyCap }, () => ({ dir: 0, flags: 0, frames: 0 }));
  let histHead = -1;
  let histCount = 0;

  const meter = new Uint8Array(meterCap);
  let meterHead = 0;
  let meterCount = 0;
  let totalTicks = 0;
  const lastInput = { sx: 0, sy: 0, dir: 0, flags: 0 };

  function reset() {
    histHead = -1;
    histCount = 0;
    meterHead = 0;
    meterCount = 0;
    totalTicks = 0;
    meter.fill(0);
    lastInput.sx = 0;
    lastInput.sy = 0;
    lastInput.dir = 0;
    lastInput.flags = 0;
  }

  function pushTick(sx, sy, flags, frameTag) {
    const dir = quantize8Dir(sx, sy);
    lastInput.sx = sx;
    lastInput.sy = sy;
    lastInput.dir = dir;
    lastInput.flags = flags;
    totalTicks++;

    if (histCount > 0) {
      const cur = history[histHead];
      if (cur.dir === dir && cur.flags === flags) {
        if (cur.frames < 99) cur.frames++;
      } else {
        histHead = (histHead + 1) % historyCap;
        history[histHead].dir = dir;
        history[histHead].flags = flags;
        history[histHead].frames = 1;
        if (histCount < historyCap) histCount++;
      }
    } else {
      histHead = 0;
      history[0].dir = dir;
      history[0].flags = flags;
      history[0].frames = 1;
      histCount = 1;
    }

    meter[meterHead] = frameTag;
    meterHead = (meterHead + 1) % meterCap;
    if (meterCount < meterCap) meterCount++;
  }

  /** Iterates history entries from newest (index 0) to oldest without allocating. */
  function forEachHistory(cb) {
    for (let i = 0; i < histCount; i++) {
      const idx = (histHead - i + historyCap) % historyCap;
      cb(history[idx], i);
    }
  }

  /** Iterates Frame Meter tags from oldest (left) to newest (right) without allocating. */
  function forEachMeter(cb) {
    const start = meterCount < meterCap ? 0 : meterHead;
    for (let i = 0; i < meterCount; i++) {
      cb(meter[(start + i) % meterCap], i, meterCap);
    }
  }

  return {
    reset,
    pushTick,
    forEachHistory,
    forEachMeter,
    getLastInput: () => lastInput,
    getHistoryCount: () => histCount,
    getMeterCount: () => meterCount,
    getTotalTicks: () => totalTicks,
  };
}
