// @ts-check
import { getStateCaps } from './gameFsm.js';
import {
  LIVE_FLAG,
  LIVE_FLAG_MASK,
  dequantizeAxis,
  dequantizeUnit,
  quantizeAxis,
  quantizeUnit,
} from './replayFormat.js';

/**
 * 4-bit device-source mask used by {@link createTickInputQueue} to reference-count concurrent
 * held inputs (fire/lock) across keyboard, mouse, touch, and gamepad without premature release.
 */
export const INPUT_SOURCE = Object.freeze({ KB: 1 << 0, MOUSE: 1 << 1, TOUCH: 1 << 2, PAD: 1 << 3 });
const ROLL_DOUBLE_TAP_WINDOW_SEC = 0.28;

function writeTickInput(state, sxQ, syQ, bank, boostQ, brakeQ) {
  const ti = state.tickInput;
  if (!ti) return;
  ti.active = true;
  ti.sx = dequantizeAxis(sxQ);
  ti.sy = dequantizeAxis(syQ);
  ti.bank = bank;
  ti.boost = dequantizeUnit(boostQ);
  ti.brake = dequantizeUnit(brakeQ);
}

function clearTransientCombatState(state) {
  state.fireHeld = state.rmbHeld = false;
  state.fireHoldTime =
    state.rmbHoldTime =
    state.rollBufferTimer =
    state.bankTapTimer =
    state.bankTapDir =
    state.lockedTargetGen =
      0;
  state.lockedTarget = null;
}

/**
 * Applies one quantized `IBR2` tick identically for deterministic replay playback and verification.
 * Writes `state.tickInput` (`sx`/`sy` in `[-1, 1]`, `boost`/`brake` in `[0, 1]`, `bank` in `{-1, 0, 1}`),
 * executes lifecycle/combat pulses from `rawFlags`, and returns the new `prevLock` state for the next tick.
 * @param {number} sxQ Quantized steering X (`int16` in `[-32767, 32767]`).
 * @param {number} syQ Quantized steering Y (`int16` in `[-32767, 32767]`).
 * @param {number} boostQ Quantized boost trigger (`uint8` in `[0, 255]`).
 * @param {number} brakeQ Quantized brake trigger (`uint8` in `[0, 255]`).
 * @param {number} rawFlags Raw 12-bit {@link LIVE_FLAG} bitmask.
 * @param {Record<string, any>} state Mutable simulation state.
 * @param {Record<string, any>} sim Simulation action callbacks (`retrySector`, `enterPhase2Boss`, `skipTransition`, `releaseHomingLock`, `triggerBarrelRoll`, `triggerNovaBomb`).
 * @param {boolean} prevLock Previous tick's homing-lock active state.
 * @returns {boolean} Updated `lockNow` state to pass as `prevLock` on the next tick.
 */
export function applyCanonicalReplayFrame(sxQ, syQ, boostQ, brakeQ, rawFlags, state, sim, prevLock) {
  const flags = (rawFlags | 0) & LIVE_FLAG_MASK;
  const bank = flags & LIVE_FLAG.BANK_L ? 1 : flags & LIVE_FLAG.BANK_R ? -1 : 0;
  writeTickInput(state, sxQ, syQ, bank, boostQ, brakeQ);
  state.autoFire = (flags & LIVE_FLAG.AUTO_FIRE) !== 0;

  let lockBefore = prevLock;
  if (flags & LIVE_FLAG.CANCEL_INPUTS) {
    clearTransientCombatState(state);
    lockBefore = false;
  }
  if (flags & LIVE_FLAG.RETRY_SECTOR) {
    sim.retrySector?.({ fromReplay: true });
    lockBefore = false;
  }
  if (flags & LIVE_FLAG.BOSS_DEBUG_JUMP) {
    sim.enterPhase2Boss?.();
    lockBefore = false;
  }
  if (flags & LIVE_FLAG.SKIP_TRANSITION) sim.skipTransition?.();

  state.fireHeld = (flags & LIVE_FLAG.FIRE) !== 0;
  if (!state.fireHeld) state.fireHoldTime = 0;

  const lockNow = (flags & LIVE_FLAG.LOCK) !== 0;
  if (lockNow && !lockBefore) {
    state.rmbHeld = true;
    state.rmbHoldTime = 0;
  } else if (!lockNow && lockBefore) sim.releaseHomingLock?.();

  if (flags & LIVE_FLAG.ROLL_L) sim.triggerBarrelRoll?.(1);
  else if (flags & LIVE_FLAG.ROLL_R) sim.triggerBarrelRoll?.(-1);
  if (flags & LIVE_FLAG.BOMB) sim.triggerNovaBomb?.();
  return lockNow;
}

function resolveBankTapDir(state, dir, canRoll) {
  if (!canRoll || dir === 0) return 0;
  if (state.bankTapTimer > 0 && state.bankTapDir === dir) {
    state.bankTapTimer = state.bankTapDir = 0;
    return dir;
  }
  state.bankTapDir = dir;
  state.bankTapTimer = ROLL_DOUBLE_TAP_WINDOW_SEC;
  return 0;
}

/**
 * @typedef {Object} TickInputQuantizedOut
 * @property {number} sxQ
 * @property {number} syQ
 * @property {number} boostQ
 * @property {number} brakeQ
 * @property {number} flags `LIVE_FLAG` bitmask emitted for this tick.
 */

/**
 * @typedef {Object} TickInputQueue
 * @property {(bit: number, on: boolean) => number} setFire Sets or clears an {@link INPUT_SOURCE} bit for primary fire.
 * @property {(bit: number) => void} beginLock Activates an {@link INPUT_SOURCE} bit for homing lock-on.
 * @property {(bit: number, opts?: { bombOnShortTap?: boolean }) => void} releaseLock Releases a lock source; when the last source releases with `bombOnShortTap`, triggers a Nova Bomb if held under `min(0.22, lockChargeSec)` without a lock target.
 * @property {(dir: number) => void} queueBankTap Records a discrete bank tap (`>= 0` -> `+1`, `< 0` -> `-1`), triggering a barrel roll if tapped twice in the same direction within `0.28` s (up to 2 taps/tick).
 * @property {(dir: number) => number} queueBarrelRoll Queues an explicit barrel roll (`+1` left, `-1` right) for the next tick.
 * @property {() => boolean} queueNovaBomb Queues a Nova Bomb pulse for the next tick.
 * @property {() => boolean} queueSkipTransition Queues a transition-skip pulse (gated by `caps.canSkipTransition`).
 * @property {() => boolean} queueRetrySector Queues a sector-retry lifecycle pulse.
 * @property {() => boolean} markRetryAlreadyApplied Records `LIVE_FLAG.RETRY_SECTOR` in the replay stream without re-invoking `sim.retrySector()`.
 * @property {() => boolean} queueBossDebugJump Queues a boss phase-2 debug jump pulse.
 * @property {(opts?: { recordCancel?: boolean }) => void} clear Resets all pending input masks/pulses; optionally emits `LIVE_FLAG.CANCEL_INPUTS`.
 * @property {(opts: { steerX?: number, steerY?: number, bank?: number, boost?: number, brake?: number, state: Record<string, any>, sim: Record<string, any>, out?: TickInputQuantizedOut | null }) => number} commitLiveTick Quantizes live inputs, dispatches queued pulses onto `state`/`sim`, and returns the emitted {@link LIVE_FLAG} bitmask.
 * @property {() => { fireMask: number, lockMask: number, bankTapCount: number, pendingRollDir: number, pendingBomb: boolean, pendingSkip: boolean, pendingRetry: boolean }} getPendingState Inspects currently queued masks/pulses before commit.
 */

/**
 * Creates a deterministic per-tick input coalescing queue that buffers asynchronous DOM/gamepad events
 * between fixed 60 Hz simulation ticks and emits canonical quantized `IBR2` columns on `commitLiveTick`.
 * @returns {TickInputQueue}
 */
export function createTickInputQueue() {
  const q = {
    fireMask: 0,
    lockMask: 0,
    prevLockActive: false,
    lockBegin: false,
    lockRelease: false,
    shortTapCheck: false,
    bankTapCount: 0,
    bankTapDir0: 0,
    bankTapDir1: 0,
    rollDir: 0,
    bomb: false,
    skip: false,
    retry: false,
    retryApplied: false,
    bossJump: false,
    cancel: false,
  };

  function consumeLockTransitions(state, sim) {
    let shortTapBomb = false;
    const lockNow = q.lockMask !== 0;
    if (q.lockRelease) {
      if (q.shortTapCheck) {
        const thresh = Math.min(0.22, state.shipDamage?.perf?.lockChargeSec ?? 0.22);
        if (state.rmbHeld && (state.rmbHoldTime >= thresh || Boolean(state.lockedTarget)))
          sim.releaseHomingLock?.();
        else {
          state.rmbHeld = false;
          state.rmbHoldTime = state.lockedTargetGen = 0;
          state.lockedTarget = null;
          shortTapBomb = true;
        }
      } else sim.releaseHomingLock?.();
      q.prevLockActive = false;
    }
    if (lockNow && (!q.prevLockActive || q.lockBegin)) {
      state.rmbHeld = true;
      state.rmbHoldTime = 0;
      q.prevLockActive = true;
    } else if (!lockNow && q.prevLockActive) {
      sim.releaseHomingLock?.();
      q.prevLockActive = false;
    }
    q.lockBegin = q.lockRelease = q.shortTapCheck = false;
    return shortTapBomb;
  }

  function consumeLifecyclePulses(sim) {
    let flags = 0;
    if (q.cancel) {
      q.cancel = false;
      flags |= LIVE_FLAG.CANCEL_INPUTS;
    }
    if (q.retry) {
      q.retry = q.retryApplied = q.prevLockActive = false;
      sim.retrySector?.();
      flags |= LIVE_FLAG.RETRY_SECTOR;
    } else if (q.retryApplied) {
      q.retryApplied = q.prevLockActive = false;
      flags |= LIVE_FLAG.RETRY_SECTOR;
    }
    if (q.bossJump) {
      q.bossJump = q.prevLockActive = false;
      sim.enterPhase2Boss?.();
      flags |= LIVE_FLAG.BOSS_DEBUG_JUMP;
    }
    return flags;
  }

  function consumeCombatPulses(state, sim, caps) {
    let flags = 0;
    if (q.skip) {
      q.skip = false;
      if (caps.canSkipTransition) {
        sim.skipTransition?.();
        flags |= LIVE_FLAG.SKIP_TRANSITION;
      }
    }
    const fireOn = q.fireMask !== 0;
    state.fireHeld = fireOn;
    if (!fireOn) state.fireHoldTime = 0;
    if (fireOn) flags |= LIVE_FLAG.FIRE;

    const shortTapBomb = consumeLockTransitions(state, sim);
    if (q.prevLockActive) flags |= LIVE_FLAG.LOCK;

    let rollDir = q.rollDir;
    const canRoll = Boolean(caps.canRoll);
    if (q.bankTapCount >= 1) rollDir = resolveBankTapDir(state, q.bankTapDir0, canRoll) || rollDir;
    if (q.bankTapCount >= 2) rollDir = resolveBankTapDir(state, q.bankTapDir1, canRoll) || rollDir;
    q.bankTapCount = q.bankTapDir0 = q.bankTapDir1 = q.rollDir = 0;
    if (rollDir !== 0) {
      sim.triggerBarrelRoll?.(rollDir > 0 ? 1 : -1);
      flags |= rollDir > 0 ? LIVE_FLAG.ROLL_L : LIVE_FLAG.ROLL_R;
    }
    const bombReq = q.bomb || shortTapBomb;
    q.bomb = false;
    if (bombReq) {
      sim.triggerNovaBomb?.();
      flags |= LIVE_FLAG.BOMB;
    }
    return flags;
  }

  function commitLiveTick({ steerX = 0, steerY = 0, bank = 0, boost = 0, brake = 0, state, sim, out = null }) {
    const sxQ = quantizeAxis(steerX);
    const syQ = quantizeAxis(steerY);
    const boostQ = quantizeUnit(boost);
    const brakeQ = quantizeUnit(brake);
    const normBank = bank > 0 ? 1 : bank < 0 ? -1 : 0;
    writeTickInput(state, sxQ, syQ, normBank, boostQ, brakeQ);
    let flags = normBank > 0 ? LIVE_FLAG.BANK_L : normBank < 0 ? LIVE_FLAG.BANK_R : 0;
    if (state.autoFire) flags |= LIVE_FLAG.AUTO_FIRE;
    flags |= consumeLifecyclePulses(sim) | consumeCombatPulses(state, sim, getStateCaps(state.fsm?.current));
    if (out) {
      out.sxQ = sxQ;
      out.syQ = syQ;
      out.boostQ = boostQ;
      out.brakeQ = brakeQ;
      out.flags = flags;
    }
    return flags;
  }

  return {
    setFire: (bit, on) => (q.fireMask = on ? q.fireMask | bit : q.fireMask & ~bit),
    beginLock: (bit) => {
      if (!q.lockMask) q.lockBegin = true;
      q.lockMask |= bit;
    },
    releaseLock: (bit, { bombOnShortTap = false } = {}) => {
      const had = (q.lockMask & bit) !== 0;
      q.lockMask &= ~bit;
      if (had && !q.lockMask) {
        q.lockRelease = true;
        if (bombOnShortTap) q.shortTapCheck = true;
      }
    },
    queueBankTap: (dir) => {
      const d = dir >= 0 ? 1 : -1;
      if (q.bankTapCount === 0) {
        q.bankTapDir0 = d;
        q.bankTapCount = 1;
      } else {
        q.bankTapDir1 = d;
        q.bankTapCount = 2;
      }
    },
    queueBarrelRoll: (dir) => (q.rollDir = dir >= 0 ? 1 : -1),
    queueNovaBomb: () => (q.bomb = true),
    queueSkipTransition: () => (q.skip = true),
    queueRetrySector: () => (q.retry = true),
    markRetryAlreadyApplied: () => (q.retryApplied = true),
    queueBossDebugJump: () => (q.bossJump = true),
    clear: ({ recordCancel = false } = {}) => {
      q.fireMask = q.lockMask = q.bankTapCount = q.bankTapDir0 = q.bankTapDir1 = q.rollDir = 0;
      q.prevLockActive =
        q.lockBegin =
        q.lockRelease =
        q.shortTapCheck =
        q.bomb =
        q.skip =
        q.retry =
        q.retryApplied =
        q.bossJump =
          false;
      q.cancel = Boolean(recordCancel);
    },
    commitLiveTick,
    getPendingState: () => ({
      fireMask: q.fireMask,
      lockMask: q.lockMask,
      bankTapCount: q.bankTapCount,
      pendingRollDir: q.rollDir,
      pendingBomb: q.bomb,
      pendingSkip: q.skip,
      pendingRetry: q.retry,
    }),
  };
}
