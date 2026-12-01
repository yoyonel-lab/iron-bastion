import { NOOP_HAPTICS } from './haptics.js';
import { getStateCaps } from '../core/gameFsm.js';
import { REPLAY_FLAG } from '../core/replay.js';

/**
 * Input-source agnostic gameplay actions shared by keyboard, mouse, touch and gamepad.
 * Each helper only mutates the shared game state or delegates to simulation / photo controllers.
 */

export const ROLL_BUFFER_SEC = 0.12;
export const ROLL_DOUBLE_TAP_WINDOW_SEC = 0.28;

function resolveRollDir(codeOrDir) {
  if (typeof codeOrDir === 'number') return codeOrDir >= 0 ? 1 : -1;
  return codeOrDir === 'KeyQ' ? 1 : -1;
}

export function triggerBarrelRoll(code, state, kin, sound, haptics = NOOP_HAPTICS) {
  if (!getStateCaps(state.fsm.current).canRoll) return;
  const dir = resolveRollDir(code);
  if (state.rollTimer > 0 || state.rollCooldown > 0) {
    state.rollBufferTimer = ROLL_BUFFER_SEC;
    state.rollBufferDir = dir;
    return;
  }
  const perf = state.shipDamage?.perf;
  const rollDuration = perf?.rollDuration ?? 0.42;
  const rollCooldown = perf?.rollCooldown ?? 0.14;
  const rollImpulse = perf?.rollImpulse ?? 14.5;
  state.rollBufferTimer = 0;
  state.rollDir = dir;
  state.rollDuration = rollDuration;
  state.rollTimer = rollDuration;
  state.rollCooldown = rollCooldown;
  kin.shipVel.x += -state.rollDir * rollImpulse;
  state.replayPulseMask = (state.replayPulseMask || 0) | (dir >= 0 ? REPLAY_FLAG.ROLL_L : REPLAY_FLAG.ROLL_R);
  sound.playBarrelRoll();
  haptics.roll();
}

/**
 * Handles a fresh (non-repeat) wing-bank press (`KeyQ`/`LB` = left `+1`, `KeyE`/`RB` = right `-1`).
 * Single tap arms the double-tap window while the held key tilts the wings; a second tap in the
 * same direction within `ROLL_DOUBLE_TAP_WINDOW_SEC` fires a Barrel Roll.
 */
export function pressBankButton(codeOrDir, state, kin, sound, haptics = NOOP_HAPTICS) {
  if (!getStateCaps(state.fsm.current).canRoll) return false;
  const dir = resolveRollDir(codeOrDir);
  if (state.bankTapTimer > 0 && state.bankTapDir === dir) {
    state.bankTapTimer = 0;
    state.bankTapDir = 0;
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
  if (getStateCaps(state.fsm.current).canLock && tgt && tgt.alive && (tgt.genId || 0) === state.lockedTargetGen) {
    sim.spawnHomingBolt(tgt);
  }
  state.rmbHeld = false;
  state.rmbHoldTime = 0;
  state.lockedTarget = null;
  state.lockedTargetGen = 0;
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
  if (typeof photoOrCallback?.togglePhotoUi === 'function') {
    return photoOrCallback.togglePhotoUi();
  }
  state.photoUiHidden = !state.photoUiHidden;
  if (typeof photoOrCallback === 'function') photoOrCallback(state.photoUiHidden);
  return state.photoUiHidden;
}
