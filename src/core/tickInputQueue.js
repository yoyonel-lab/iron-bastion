import { getStateCaps } from './gameFsm.js';
import {
  LIVE_FLAG,
  LIVE_FLAG_MASK,
  dequantizeAxis,
  dequantizeUnit,
  quantizeAxis,
  quantizeUnit,
} from './replayFormat.js';

export const INPUT_SOURCE = Object.freeze({
  KB: 1 << 0,
  MOUSE: 1 << 1,
  TOUCH: 1 << 2,
  PAD: 1 << 3,
});

const ROLL_DOUBLE_TAP_WINDOW_SEC = 0.28;

function clearTransientCombatState(state) {
  state.fireHeld = false;
  state.fireHoldTime = 0;
  state.rmbHeld = false;
  state.rmbHoldTime = 0;
  state.rollBufferTimer = 0;
  state.bankTapTimer = 0;
  state.bankTapDir = 0;
  state.lockedTarget = null;
  state.lockedTargetGen = 0;
}

function applyReplayLifecycleFlags(flags, state, sim, prevLock) {
  let nextPrevLock = prevLock;
  if ((flags & LIVE_FLAG.CANCEL_INPUTS) !== 0) {
    clearTransientCombatState(state);
    nextPrevLock = false;
  }
  if ((flags & LIVE_FLAG.RETRY_SECTOR) !== 0) {
    sim.retrySector?.({ fromReplay: true });
    nextPrevLock = false;
  }
  if ((flags & LIVE_FLAG.BOSS_DEBUG_JUMP) !== 0) {
    sim.enterPhase2Boss?.();
    nextPrevLock = false;
  }
  if ((flags & LIVE_FLAG.SKIP_TRANSITION) !== 0) {
    sim.skipTransition?.();
  }
  return nextPrevLock;
}

/**
 * Applies a canonical quantized tick frame to `state` and `sim` in a single shared order
 * used identically by binary replay playback.
 */
export function applyCanonicalReplayFrame(sxQ, syQ, boostQ, brakeQ, rawFlags, state, sim, prevLock) {
  const flags = (rawFlags | 0) & LIVE_FLAG_MASK;
  const bank = (flags & LIVE_FLAG.BANK_L) !== 0 ? 1 : (flags & LIVE_FLAG.BANK_R) !== 0 ? -1 : 0;
  if (state.tickInput) {
    state.tickInput.active = true;
    state.tickInput.sx = dequantizeAxis(sxQ);
    state.tickInput.sy = dequantizeAxis(syQ);
    state.tickInput.bank = bank;
    state.tickInput.boost = dequantizeUnit(boostQ);
    state.tickInput.brake = dequantizeUnit(brakeQ);
  }
  state.autoFire = (flags & LIVE_FLAG.AUTO_FIRE) !== 0;

  const lockBefore = applyReplayLifecycleFlags(flags, state, sim, prevLock);

  const fireOn = (flags & LIVE_FLAG.FIRE) !== 0;
  state.fireHeld = fireOn;
  if (!fireOn) state.fireHoldTime = 0;

  const lockNow = (flags & LIVE_FLAG.LOCK) !== 0;
  if (lockNow && !lockBefore) {
    state.rmbHeld = true;
    state.rmbHoldTime = 0;
  } else if (!lockNow && lockBefore) {
    sim.releaseHomingLock?.();
  }

  if ((flags & LIVE_FLAG.ROLL_L) !== 0) sim.triggerBarrelRoll?.(1);
  else if ((flags & LIVE_FLAG.ROLL_R) !== 0) sim.triggerBarrelRoll?.(-1);
  if ((flags & LIVE_FLAG.BOMB) !== 0) sim.triggerNovaBomb?.();

  return lockNow;
}

function clearLockState(state) {
  state.rmbHeld = false;
  state.rmbHoldTime = 0;
  state.lockedTarget = null;
  state.lockedTargetGen = 0;
}

function resolveBankTapDir(state, dir, canRoll) {
  if (!canRoll || dir === 0) return 0;
  if (state.bankTapTimer > 0 && state.bankTapDir === dir) {
    state.bankTapTimer = 0;
    state.bankTapDir = 0;
    return dir;
  }
  state.bankTapDir = dir;
  state.bankTapTimer = ROLL_DOUBLE_TAP_WINDOW_SEC;
  return 0;
}

/**
 * Zero-allocation tick-boundary input queue decoupling asynchronous DOM, pointer, touch,
 * and gamepad events from 60Hz fixed-timestep physics (`executeSingleTick()`).
 *
 * Guarantees bit-for-bit parity between live human play and IBR2 binary replay via:
 *  - quantize-on-ingest for analog axes (`Int16` steer, `Uint8` boost/brake) into `state.tickInput`
 *  - deterministic tick-boundary consumption of discrete combat edges & pulses
 */
export function createTickInputQueue() {
  let fireMask = 0;
  let lockMask = 0;
  let prevLockActive = false;
  let pendingLockBegin = false;
  let pendingLockRelease = false;
  let pendingRmbShortTapCheck = false;
  let bankTapCount = 0;
  let bankTapDir0 = 0;
  let bankTapDir1 = 0;
  let pendingRollDir = 0;
  let pendingBomb = false;
  let pendingSkip = false;
  let pendingRetry = false;
  let pendingRetryAlreadyApplied = false;
  let pendingBossJump = false;
  let pendingInputCancel = false;

  function setFire(sourceBit, on) {
    if (on) fireMask |= sourceBit;
    else fireMask &= ~sourceBit;
  }

  function beginLock(sourceBit) {
    const wasOff = lockMask === 0;
    lockMask |= sourceBit;
    if (wasOff) pendingLockBegin = true;
  }

  function releaseLock(sourceBit, { bombOnShortTap = false } = {}) {
    const hadSource = (lockMask & sourceBit) !== 0;
    lockMask &= ~sourceBit;
    if (hadSource && lockMask === 0) {
      pendingLockRelease = true;
      if (bombOnShortTap) pendingRmbShortTapCheck = true;
    }
  }

  function queueBankTap(dir) {
    const d = dir >= 0 ? 1 : -1;
    if (bankTapCount === 0) {
      bankTapDir0 = d;
      bankTapCount = 1;
    } else if (bankTapCount === 1) {
      bankTapDir1 = d;
      bankTapCount = 2;
    } else {
      bankTapDir1 = d;
    }
  }

  function queueBarrelRoll(dir) {
    pendingRollDir = dir >= 0 ? 1 : -1;
  }

  function queueNovaBomb() {
    pendingBomb = true;
  }

  function queueSkipTransition() {
    pendingSkip = true;
  }

  function queueRetrySector() {
    pendingRetry = true;
  }

  function markRetryAlreadyApplied() {
    pendingRetryAlreadyApplied = true;
  }

  function queueBossDebugJump() {
    pendingBossJump = true;
  }

  function clear({ recordCancel = false } = {}) {
    fireMask = 0;
    lockMask = 0;
    prevLockActive = false;
    pendingLockBegin = false;
    pendingLockRelease = false;
    pendingRmbShortTapCheck = false;
    bankTapCount = 0;
    bankTapDir0 = 0;
    bankTapDir1 = 0;
    pendingRollDir = 0;
    pendingBomb = false;
    pendingSkip = false;
    pendingRetry = false;
    pendingRetryAlreadyApplied = false;
    pendingBossJump = false;
    pendingInputCancel = Boolean(recordCancel);
  }

  function consumeLockTransitions(state, sim) {
    let shortTapBomb = false;
    const lockNow = lockMask !== 0;

    if (pendingLockRelease) {
      if (pendingRmbShortTapCheck) {
        const threshold = Math.min(0.22, state.shipDamage?.perf?.lockChargeSec ?? 0.22);
        const charged = state.rmbHeld && (state.rmbHoldTime >= threshold || Boolean(state.lockedTarget));
        if (charged) {
          sim.releaseHomingLock?.();
        } else {
          clearLockState(state);
          shortTapBomb = true;
        }
      } else {
        sim.releaseHomingLock?.();
      }
      prevLockActive = false;
    }

    if (lockNow && (!prevLockActive || pendingLockBegin)) {
      state.rmbHeld = true;
      state.rmbHoldTime = 0;
      prevLockActive = true;
    } else if (!lockNow && prevLockActive) {
      sim.releaseHomingLock?.();
      prevLockActive = false;
    }

    pendingLockBegin = false;
    pendingLockRelease = false;
    pendingRmbShortTapCheck = false;
    return { lockActive: prevLockActive, shortTapBomb };
  }

  function consumeRollRequests(state, canRoll) {
    let rollDir = pendingRollDir;
    if (bankTapCount >= 1) {
      const r0 = resolveBankTapDir(state, bankTapDir0, canRoll);
      if (r0 !== 0) rollDir = r0;
    }
    if (bankTapCount >= 2) {
      const r1 = resolveBankTapDir(state, bankTapDir1, canRoll);
      if (r1 !== 0) rollDir = r1;
    }
    bankTapCount = 0;
    bankTapDir0 = 0;
    bankTapDir1 = 0;
    pendingRollDir = 0;
    return rollDir;
  }

  function consumeLifecyclePulses(sim) {
    let flags = 0;
    if (pendingInputCancel) {
      pendingInputCancel = false;
      flags |= LIVE_FLAG.CANCEL_INPUTS;
    }
    if (pendingRetry) {
      pendingRetry = false;
      pendingRetryAlreadyApplied = false;
      sim.retrySector?.();
      prevLockActive = false;
      flags |= LIVE_FLAG.RETRY_SECTOR;
    } else if (pendingRetryAlreadyApplied) {
      pendingRetryAlreadyApplied = false;
      prevLockActive = false;
      flags |= LIVE_FLAG.RETRY_SECTOR;
    }
    if (pendingBossJump) {
      pendingBossJump = false;
      sim.enterPhase2Boss?.();
      prevLockActive = false;
      flags |= LIVE_FLAG.BOSS_DEBUG_JUMP;
    }
    return flags;
  }

  function consumeCombatPulses(state, sim, caps) {
    let flags = 0;
    if (pendingSkip) {
      pendingSkip = false;
      if (caps.canSkipTransition) {
        sim.skipTransition?.();
        flags |= LIVE_FLAG.SKIP_TRANSITION;
      }
    }
    const fireOn = fireMask !== 0;
    state.fireHeld = fireOn;
    if (!fireOn) state.fireHoldTime = 0;
    if (fireOn) flags |= LIVE_FLAG.FIRE;

    const { lockActive, shortTapBomb } = consumeLockTransitions(state, sim);
    if (lockActive) flags |= LIVE_FLAG.LOCK;

    const rollDir = consumeRollRequests(state, Boolean(caps.canRoll));
    if (rollDir > 0) {
      sim.triggerBarrelRoll?.(1);
      flags |= LIVE_FLAG.ROLL_L;
    } else if (rollDir < 0) {
      sim.triggerBarrelRoll?.(-1);
      flags |= LIVE_FLAG.ROLL_R;
    }
    const bombRequested = pendingBomb || shortTapBomb;
    pendingBomb = false;
    if (bombRequested) {
      sim.triggerNovaBomb?.();
      flags |= LIVE_FLAG.BOMB;
    }
    return flags;
  }

  /**
   * Consumes all queued asynchronous inputs at the exact start of a 60Hz simulation tick,
   * quantizes analog axes into `state.tickInput`, executes canonical actions on `sim`,
   * and writes the exact IBR2 sample `{ sxQ, syQ, boostQ, brakeQ, flags }` into `out`.
   */
  function commitLiveTick({ steerX = 0, steerY = 0, bank = 0, boost = 0, brake = 0, state, sim, out = null }) {
    const sxQ = quantizeAxis(steerX);
    const syQ = quantizeAxis(steerY);
    const boostQ = quantizeUnit(boost);
    const brakeQ = quantizeUnit(brake);
    const normBank = bank > 0 ? 1 : bank < 0 ? -1 : 0;

    if (state.tickInput) {
      state.tickInput.active = true;
      state.tickInput.sx = dequantizeAxis(sxQ);
      state.tickInput.sy = dequantizeAxis(syQ);
      state.tickInput.bank = normBank;
      state.tickInput.boost = dequantizeUnit(boostQ);
      state.tickInput.brake = dequantizeUnit(brakeQ);
    }

    let flags = normBank > 0 ? LIVE_FLAG.BANK_L : normBank < 0 ? LIVE_FLAG.BANK_R : 0;
    if (state.autoFire) flags |= LIVE_FLAG.AUTO_FIRE;
    flags |= consumeLifecyclePulses(sim);
    flags |= consumeCombatPulses(state, sim, getStateCaps(state.fsm?.current));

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
    setFire,
    beginLock,
    releaseLock,
    queueBankTap,
    queueBarrelRoll,
    queueNovaBomb,
    queueSkipTransition,
    queueRetrySector,
    markRetryAlreadyApplied,
    queueBossDebugJump,
    clear,
    commitLiveTick,
    getPendingState: () => ({
      fireMask,
      lockMask,
      bankTapCount,
      pendingRollDir,
      pendingBomb,
      pendingSkip,
      pendingRetry,
    }),
  };
}
