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
