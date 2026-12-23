// @ts-check
import { NOOP_HAPTICS } from './haptics.js';
import { getStateCaps } from '../core/gameFsm.js';

/**
 * Input-source agnostic gameplay actions shared by keyboard, mouse, touch and gamepad.
 */

/** Input buffer window (s) before roll cooldown expires so early roll presses execute on expiry. */
export const ROLL_BUFFER_SEC = 0.12;
/** Maximum interval (s) between two bank taps in the same direction to trigger a barrel roll. */
export const ROLL_DOUBLE_TAP_WINDOW_SEC = 0.28;

/** Fallback barrel-roll duration (s) when ship damage perf profile is absent. */
const DEFAULT_ROLL_DURATION_SEC = 0.42;
/** Fallback barrel-roll cooldown (s) when ship damage perf profile is absent. */
const DEFAULT_ROLL_COOLDOWN_SEC = 0.14;
/** Fallback lateral impulse (units/s) imparted at barrel-roll start. */
const DEFAULT_ROLL_IMPULSE = 14.5;
/** UI click tone frequency (Hz) when cycling Photo Mode target. */
const PHOTO_NEXT_TARGET_CLICK_HZ = 980;
/** UI click tone frequency (Hz) when resetting Photo Mode camera view. */
const PHOTO_RESET_VIEW_CLICK_HZ = 820;

/**
 * Dispatches `cmd` on `bus` if a handler is registered, otherwise invokes `fallback`.
 * @template T
 * @param {{ hasHandler?: (cmd: number) => boolean, dispatch: (cmd: number, payload?: any) => T } | null | undefined} bus
 * @param {number} cmd Command enum value.
 * @param {any} payload Command payload.
 * @param {() => T} fallback Fallback callback when bus has no handler.
 * @returns {T}
 */
export const dispatchOr = (bus, cmd, payload, fallback) =>
  bus?.hasHandler?.(cmd) ? bus.dispatch(cmd, payload) : fallback();

const resolveRollDir = (codeOrDir) =>
  typeof codeOrDir === 'number' ? (codeOrDir >= 0 ? 1 : -1) : codeOrDir === 'KeyQ' ? 1 : -1;

/**
 * Triggers or buffers a barrel roll in `code` direction (`+1` / `'KeyQ'` = left, `-1` / `'KeyE'` = right).
 * @param {string | number} code Key code or signed direction (`>= 0` left, `< 0` right).
 * @param {any} state Mutable simulation state.
 * @param {{ shipVel: { x: number } }} kin Ship kinematics state.
 * @param {{ playBarrelRoll: () => void }} sound Audio facade.
 * @param {import('./haptics.js').HapticsFacade} [haptics=NOOP_HAPTICS] Haptics facade.
 * @returns {void}
 */
export function triggerBarrelRoll(code, state, kin, sound, haptics = NOOP_HAPTICS) {
  if (!getStateCaps(state.fsm.current).canRoll) return;
  const dir = resolveRollDir(code);
  if (state.rollTimer > 0 || state.rollCooldown > 0) {
    state.rollBufferTimer = ROLL_BUFFER_SEC;
    state.rollBufferDir = dir;
    return;
  }
  const perf = state.shipDamage?.perf;
  const dur = perf?.rollDuration ?? DEFAULT_ROLL_DURATION_SEC;
  state.rollBufferTimer = 0;
  state.rollDir = dir;
  state.rollDuration = state.rollTimer = dur;
  state.rollCooldown = perf?.rollCooldown ?? DEFAULT_ROLL_COOLDOWN_SEC;
  kin.shipVel.x += -dir * (perf?.rollImpulse ?? DEFAULT_ROLL_IMPULSE);
  sound.playBarrelRoll();
  haptics.roll();
}

/**
 * Handles a wing-bank tap and triggers a barrel roll if tapped twice within {@link ROLL_DOUBLE_TAP_WINDOW_SEC}.
 * @param {string | number} codeOrDir Key code or signed direction.
 * @param {any} state Mutable simulation state.
 * @param {{ shipVel: { x: number } }} kin Ship kinematics state.
 * @param {{ playBarrelRoll: () => void }} sound Audio facade.
 * @param {import('./haptics.js').HapticsFacade} [haptics=NOOP_HAPTICS] Haptics facade.
 * @returns {boolean} True if double-tap triggered a barrel roll.
 */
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

/**
 * Starts homing-missile lock charge on `state`.
 * @param {{ rmbHeld: boolean, rmbHoldTime: number }} state Mutable simulation state.
 * @returns {void}
 */
export function beginLock(state) {
  state.rmbHeld = true;
  state.rmbHoldTime = 0;
}

/**
 * Releases homing lock, spawning a homing bolt if a live matching-generation target is locked.
 * @param {any} state Mutable simulation state.
 * @param {{ spawnHomingBolt: (target: any) => void }} sim Simulation facade.
 * @returns {void}
 */
export function releaseHomingLock(state, sim) {
  const tgt = state.lockedTarget;
  if (getStateCaps(state.fsm.current).canLock && tgt?.alive && (tgt.genId || 0) === state.lockedTargetGen)
    sim.spawnHomingBolt(tgt);
  state.rmbHeld = false;
  state.rmbHoldTime = state.lockedTargetGen = 0;
  state.lockedTarget = null;
}

/**
 * Sets primary laser fire held state, resetting `fireHoldTime` on release.
 * @param {{ fireHeld: boolean, fireHoldTime: number }} state Mutable simulation state.
 * @param {boolean} on Whether fire is held.
 * @returns {void}
 */
export function setFire(state, on) {
  state.fireHeld = on;
  if (!on) state.fireHoldTime = 0;
}

/**
 * Inserts or removes a virtual key code in the held-keys set.
 * @param {Set<string>} keys Active key codes set.
 * @param {string} code DOM key code.
 * @param {boolean} down True to press, false to release.
 * @returns {void}
 */
export function setVirtualKey(keys, code, down) {
  if (down) keys.add(code);
  else keys.delete(code);
}

/**
 * Advances Photo Mode focus to the next subject with an audible UI click.
 * @param {{ photoTargetIndex: number }} state Mutable simulation state.
 * @param {{ focusPhotoSubject: (resetOrbit?: boolean) => void }} photo Photo Mode controller.
 * @param {{ playUiClick: (freqHz: number) => void }} sound Audio facade.
 * @returns {void}
 */
export function photoNextTarget(state, photo, sound) {
  state.photoTargetIndex++;
  sound.playUiClick(PHOTO_NEXT_TARGET_CLICK_HZ);
  photo.focusPhotoSubject(true);
}

/**
 * Resets Photo Mode camera orbit onto the active subject with an audible UI click.
 * @param {{ focusPhotoSubject: (resetOrbit?: boolean) => void }} photo Photo Mode controller.
 * @param {{ playUiClick: (freqHz: number) => void }} sound Audio facade.
 * @returns {void}
 */
export function photoResetView(photo, sound) {
  sound.playUiClick(PHOTO_RESET_VIEW_CLICK_HZ);
  photo.focusPhotoSubject(true);
}

/**
 * Toggles Photo Mode HUD chrome visibility via controller or direct state fallback.
 * @param {{ photoUiHidden: boolean }} state Mutable simulation state.
 * @param {{ togglePhotoUi?: () => boolean } | ((hidden: boolean) => void) | any} [photoOrCallback=null]
 * @returns {boolean} Resulting hidden state.
 */
export function photoToggleUi(state, photoOrCallback = null) {
  if (typeof photoOrCallback?.togglePhotoUi === 'function') return photoOrCallback.togglePhotoUi();
  state.photoUiHidden = !state.photoUiHidden;
  if (typeof photoOrCallback === 'function') photoOrCallback(state.photoUiHidden);
  return state.photoUiHidden;
}
