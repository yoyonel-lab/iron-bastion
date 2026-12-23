// @ts-check
import { clamp } from '../core/math.js';
import { DEFAULT_KEY_BINDINGS } from '../core/keyBindings.js';

/** Minimum stick radius (px or normalized units) preventing division by zero. */
const MIN_STICK_RADIUS = 1e-6;
/** Default radial dead-zone fraction when caller omits or passes non-finite `deadzone`. */
const DEFAULT_STICK_DEADZONE = 0.14;
/** Maximum allowed radial dead-zone clamp to preserve usable travel. */
const MAX_STICK_DEADZONE = 0.95;
/** Default power-law response exponent for stick deflection. */
const DEFAULT_STICK_CURVE = 1.25;
/** Clamped range `[min, max]` for stick response exponent. */
const MIN_STICK_CURVE = 0.5;
const MAX_STICK_CURVE = 3.0;
/** Default stick sensitivity gain. */
const DEFAULT_STICK_SENSITIVITY = 1.0;
/** Clamped range `[min, max]` for stick sensitivity gain. */
const MIN_STICK_SENSITIVITY = 0.25;
const MAX_STICK_SENSITIVITY = 2.5;
/** Gain applied to normalized mouse coordinates when mouse-aim fallback is active. */
const MOUSE_AIM_GAIN = 1.35;

/**
 * @typedef {Object} StickSample
 * @property {number} knobX Clamped visual knob offset X (same units as `radius`).
 * @property {number} knobY Clamped visual knob offset Y (same units as `radius`).
 * @property {number} x Normalized horizontal axis in `[-1, 1]` (`+1` = right).
 * @property {number} y Normalized vertical axis in `[-1, 1]` (`+1` = up).
 *
 * @typedef {Object} SteerVector
 * @property {number} x Normalized horizontal steer in `[-1, 1]`.
 * @property {number} y Normalized vertical steer in `[-1, 1]`.
 */

const _steer = { x: 0, y: 0 };
const _stickOut = { knobX: 0, knobY: 0, x: 0, y: 0 };
const BINDING_ACTIONS = Object.freeze(Object.keys(DEFAULT_KEY_BINDINGS));

function isCodeClaimed(bindings, code, ignoreAction = '') {
  if (!bindings) return false;
  for (let i = 0; i < BINDING_ACTIONS.length; i++) {
    const a = BINDING_ACTIONS[i];
    if (a !== ignoreAction && bindings[a] === code) return true;
  }
  return false;
}

function hasBoundKey(keys, bindings, action, arrowFallback = '') {
  const code = bindings?.[action] || DEFAULT_KEY_BINDINGS[action];
  if (keys.has(code)) return true;
  return Boolean(arrowFallback && !isCodeClaimed(bindings, arrowFallback, action) && keys.has(arrowFallback));
}

/**
 * Radial dead-zone + response curve + sensitivity for any 2D stick (virtual joystick or gamepad axes).
 * Input is in screen/axis convention (y grows downward); output y is flipped so +1 = up.
 * Writes into `out` (zero allocation; non-reentrant if using default shared `_stickOut`).
 * @param {number} dx Horizontal deflection from center.
 * @param {number} dy Vertical deflection from center (downward positive).
 * @param {number} radius Maximum stick radius.
 * @param {number} [deadzone=0.14] Radial dead-zone fraction in `[0, 0.95]`.
 * @param {StickSample} [out=_stickOut] Output sample buffer.
 * @param {number} [curve=1.25] Response exponent in `[0.5, 3.0]`.
 * @param {number} [sensitivity=1.0] Output multiplier in `[0.25, 2.5]`.
 * @returns {StickSample}
 */
export function computeStick(
  dx,
  dy,
  radius,
  deadzone = DEFAULT_STICK_DEADZONE,
  out = _stickOut,
  curve = DEFAULT_STICK_CURVE,
  sensitivity = DEFAULT_STICK_SENSITIVITY
) {
  const r = Math.max(MIN_STICK_RADIUS, radius);
  const dz = clamp(Number.isFinite(deadzone) ? deadzone : DEFAULT_STICK_DEADZONE, 0, MAX_STICK_DEADZONE);
  const exp = clamp(Number.isFinite(curve) ? curve : DEFAULT_STICK_CURVE, MIN_STICK_CURVE, MAX_STICK_CURVE);
  const sens = clamp(
    Number.isFinite(sensitivity) ? sensitivity : DEFAULT_STICK_SENSITIVITY,
    MIN_STICK_SENSITIVITY,
    MAX_STICK_SENSITIVITY
  );
  const len = Math.hypot(dx, dy);
  const clampedLen = Math.min(len, r);
  const nx = len > 0 ? dx / len : 0;
  const ny = len > 0 ? dy / len : 0;
  const mag = clampedLen / r;
  const scaled = mag < dz ? 0 : (mag - dz) / (1 - dz);
  const curved = clamp(Math.pow(scaled, exp) * sens, 0, 1);
  out.knobX = nx * clampedLen;
  out.knobY = ny * clampedLen;
  // "+ 0" normalises negative zero so consumers never observe -0.
  out.x = nx * curved + 0;
  out.y = -ny * curved + 0;
  return out;
}

const axisX = (k, b) =>
  (hasBoundKey(k, b, 'steerRight', 'ArrowRight') ? 1 : 0) - (hasBoundKey(k, b, 'steerLeft', 'ArrowLeft') ? 1 : 0);
const axisY = (k, b) =>
  (hasBoundKey(k, b, 'steerUp', 'ArrowUp') ? 1 : 0) - (hasBoundKey(k, b, 'steerDown', 'ArrowDown') ? 1 : 0);
const bankAxis = (k, b) => (hasBoundKey(k, b, 'bankLeft') ? 1 : 0) - (hasBoundKey(k, b, 'bankRight') ? 1 : 0);

/**
 * Arbitrates wing-bank tilt sources (`+1` = bank left / `KeyQ` / `LB`, `-1` = bank right / `KeyE` / `RB`)
 * with strict priority: keyboard > touch > gamepad. Returns `-1 | 0 | 1`.
 * @param {Set<string>} keys Held DOM key codes.
 * @param {any} state Input/simulation state.
 * @param {Record<string, string>} [bindings=state?.keyBindings] Active key bindings map.
 * @returns {-1 | 0 | 1}
 */
export function resolveRawBankInput(keys, state, bindings = state?.keyBindings) {
  const k = bankAxis(keys, bindings);
  if (k !== 0) return /** @type {-1 | 0 | 1} */ (k);
  if (state.touchBank) return state.touchBank > 0 ? 1 : -1;
  if (state.padBank) return state.padBank > 0 ? 1 : -1;
  return 0;
}

/**
 * Resolves active wing-bank input, preferring canonical `state.tickInput` during replay/tick playback.
 * @param {Set<string>} keys Held DOM key codes.
 * @param {any} state Input/simulation state.
 * @param {Record<string, string>} [bindings=state?.keyBindings] Active key bindings map.
 * @returns {number} `-1 | 0 | 1` bank axis.
 */
export function resolveBankInput(keys, state, bindings = state?.keyBindings) {
  if (state.tickInput?.active) return state.tickInput.bank;
  return resolveRawBankInput(keys, state, bindings);
}

/**
 * Arbitrates raw boost input (`[0, 1]`): keyboard/virtual key (`1`) takes priority over analog `state.padBoost`.
 * @param {Set<string>} keys Held DOM key codes.
 * @param {any} state Input/simulation state.
 * @param {Record<string, string>} [bindings=state?.keyBindings] Active key bindings map.
 * @returns {number} Boost magnitude in `[0, 1]`.
 */
export function resolveRawBoostInput(keys, state, bindings = state?.keyBindings) {
  return hasBoundKey(keys, bindings, 'boost') ? 1 : state.padBoost || 0;
}

/**
 * Resolves active boost input, preferring canonical `state.tickInput` during replay/tick playback.
 * @param {Set<string>} keys Held DOM key codes.
 * @param {any} state Input/simulation state.
 * @param {Record<string, string>} [bindings=state?.keyBindings] Active key bindings map.
 * @returns {number} Boost magnitude in `[0, 1]`.
 */
export function resolveBoostInput(keys, state, bindings = state?.keyBindings) {
  if (state.tickInput?.active) return state.tickInput.boost;
  return resolveRawBoostInput(keys, state, bindings);
}

/**
 * Arbitrates raw air-brake input (`[0, 1]`): keyboard/virtual key (`1`) takes priority over analog `state.padBrake`.
 * @param {Set<string>} keys Held DOM key codes.
 * @param {any} state Input/simulation state.
 * @param {Record<string, string>} [bindings=state?.keyBindings] Active key bindings map.
 * @returns {number} Brake magnitude in `[0, 1]`.
 */
export function resolveRawBrakeInput(keys, state, bindings = state?.keyBindings) {
  return hasBoundKey(keys, bindings, 'brake') ? 1 : state.padBrake || 0;
}

/**
 * Resolves active air-brake input, preferring canonical `state.tickInput` during replay/tick playback.
 * @param {Set<string>} keys Held DOM key codes.
 * @param {any} state Input/simulation state.
 * @param {Record<string, string>} [bindings=state?.keyBindings] Active key bindings map.
 * @returns {number} Brake magnitude in `[0, 1]`.
 */
export function resolveBrakeInput(keys, state, bindings = state?.keyBindings) {
  if (state.tickInput?.active) return state.tickInput.brake;
  return resolveRawBrakeInput(keys, state, bindings);
}

/**
 * Arbitrates steering sources with strict whole-vector priority: keyboard > touch stick > gamepad > mouse aim.
 * Returns a shared scratch object `{ x, y }` in `[-1, 1]` (zero allocation, non-reentrant).
 * @param {Set<string>} keys Held DOM key codes.
 * @param {any} state Input/simulation state.
 * @param {Record<string, string>} [bindings=state?.keyBindings] Active key bindings map.
 * @returns {SteerVector}
 */
export function resolveRawSteerInput(keys, state, bindings = state?.keyBindings) {
  let x = axisX(keys, bindings);
  let y = axisY(keys, bindings);
  if (x === 0 && y === 0) {
    x = state.touchX;
    y = state.touchY;
  }
  if (x === 0 && y === 0) {
    x = state.padX;
    y = state.padY;
  }
  if (x === 0 && y === 0 && state.mouseAim) {
    x = clamp(state.mouseX * MOUSE_AIM_GAIN, -1, 1);
    y = clamp(state.mouseY * MOUSE_AIM_GAIN, -1, 1);
  }
  _steer.x = x;
  _steer.y = y;
  return _steer;
}

/**
 * Resolves active steering vector `{ x, y }` in `[-1, 1]`, preferring `state.tickInput` when active.
 * Returns a shared scratch object (zero allocation, non-reentrant).
 * @param {Set<string>} keys Held DOM key codes.
 * @param {any} state Input/simulation state.
 * @param {Record<string, string>} [bindings=state?.keyBindings] Active key bindings map.
 * @returns {SteerVector}
 */
export function resolveSteerInput(keys, state, bindings = state?.keyBindings) {
  if (state.tickInput?.active) {
    _steer.x = state.tickInput.sx;
    _steer.y = state.tickInput.sy;
    return _steer;
  }
  return resolveRawSteerInput(keys, state, bindings);
}
