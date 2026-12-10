import { NOOP_HAPTICS } from './haptics.js';
import { getStateCaps } from '../core/gameFsm.js';

/** Input-source agnostic gameplay actions shared by keyboard, mouse, touch and gamepad. */
export const ROLL_BUFFER_SEC = 0.12;
export const ROLL_DOUBLE_TAP_WINDOW_SEC = 0.28;

export const dispatchOr = (bus, cmd, payload, fallback) =>
  bus?.hasHandler?.(cmd) ? bus.dispatch(cmd, payload) : fallback();

const resolveRollDir = (codeOrDir) =>
  typeof codeOrDir === 'number' ? (codeOrDir >= 0 ? 1 : -1) : codeOrDir === 'KeyQ' ? 1 : -1;

export function triggerBarrelRoll(code, state, kin, sound, haptics = NOOP_HAPTICS) {
  if (!getStateCaps(state.fsm.current).canRoll) return;
  const dir = resolveRollDir(code);
  if (state.rollTimer > 0 || state.rollCooldown > 0) {
    state.rollBufferTimer = ROLL_BUFFER_SEC;
    state.rollBufferDir = dir;
    return;
  }
  const perf = state.shipDamage?.perf;
  const dur = perf?.rollDuration ?? 0.42;
  state.rollBufferTimer = 0;
  state.rollDir = dir;
  state.rollDuration = state.rollTimer = dur;
  state.rollCooldown = perf?.rollCooldown ?? 0.14;
  kin.shipVel.x += -dir * (perf?.rollImpulse ?? 14.5);
  sound.playBarrelRoll();
  haptics.roll();
}

export function pressBankButton(codeOrDir, state, kin, sound, haptics = NOOP_HAPTICS) {
  if (!getStateCaps(state.fsm.current).canRoll) return false;
  const dir = resolveRollDir(codeOrDir);
  if (state.bankTapTimer > 0 && state.bankTapDir === dir) {
    state.bankTapTimer = state.bankTapDir = 0;
    triggerBarrelRoll(dir, state, kin, sound, haptics);
    return true;
  }
  state.bankTapDir = dir;
  state.bankTapTimer = ROLL_DOUBLE_TAP_WINDOW_SEC;
  return false;
}

export function beginLock(state) {
  state.rmbHeld = true;
  state.rmbHoldTime = 0;
}

export function releaseHomingLock(state, sim) {
  const tgt = state.lockedTarget;
  if (getStateCaps(state.fsm.current).canLock && tgt?.alive && (tgt.genId || 0) === state.lockedTargetGen)
    sim.spawnHomingBolt(tgt);
  state.rmbHeld = false;
  state.rmbHoldTime = state.lockedTargetGen = 0;
  state.lockedTarget = null;
}

export function setFire(state, on) {
  state.fireHeld = on;
  if (!on) state.fireHoldTime = 0;
}

export function setVirtualKey(keys, code, down) {
  if (down) keys.add(code);
  else keys.delete(code);
}

export function photoNextTarget(state, photo, sound) {
  state.photoTargetIndex++;
  sound.playUiClick(980);
  photo.focusPhotoSubject(true);
}

export function photoResetView(photo, sound) {
  sound.playUiClick(820);
  photo.focusPhotoSubject(true);
}

export function photoToggleUi(state, photoOrCallback = null) {
  if (typeof photoOrCallback?.togglePhotoUi === 'function') return photoOrCallback.togglePhotoUi();
  state.photoUiHidden = !state.photoUiHidden;
  if (typeof photoOrCallback === 'function') photoOrCallback(state.photoUiHidden);
  return state.photoUiHidden;
}
