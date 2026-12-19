import { clamp } from '../core/math.js';
import { DEFAULT_KEY_BINDINGS } from '../core/keyBindings.js';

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
 * Writes into `out` (zero allocation).
 */
export function computeStick(dx, dy, radius, deadzone = 0.14, out = _stickOut, curve = 1.25, sensitivity = 1.0) {
  const r = Math.max(1e-6, radius);
  const dz = clamp(Number.isFinite(deadzone) ? deadzone : 0.14, 0, 0.95);
  const exp = clamp(Number.isFinite(curve) ? curve : 1.25, 0.5, 3.0);
  const sens = clamp(Number.isFinite(sensitivity) ? sensitivity : 1.0, 0.25, 2.5);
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
 */
export function resolveRawBankInput(keys, state, bindings = state?.keyBindings) {
  const k = bankAxis(keys, bindings);
  if (k !== 0) return k;
  if (state.touchBank) return state.touchBank > 0 ? 1 : -1;
  if (state.padBank) return state.padBank > 0 ? 1 : -1;
  return 0;
}

export function resolveBankInput(keys, state, bindings = state?.keyBindings) {
  if (state.tickInput?.active) return state.tickInput.bank;
  return resolveRawBankInput(keys, state, bindings);
}

export function resolveRawBoostInput(keys, state, bindings = state?.keyBindings) {
  return hasBoundKey(keys, bindings, 'boost') ? 1 : state.padBoost || 0;
}

export function resolveBoostInput(keys, state, bindings = state?.keyBindings) {
  if (state.tickInput?.active) return state.tickInput.boost;
  return resolveRawBoostInput(keys, state, bindings);
}

export function resolveRawBrakeInput(keys, state, bindings = state?.keyBindings) {
  return hasBoundKey(keys, bindings, 'brake') ? 1 : state.padBrake || 0;
}

export function resolveBrakeInput(keys, state, bindings = state?.keyBindings) {
  if (state.tickInput?.active) return state.tickInput.brake;
  return resolveRawBrakeInput(keys, state, bindings);
}

/**
 * Arbitrates steering sources with a strict priority: keyboard > touch stick > gamepad > mouse aim.
 * Returns a shared scratch object { x, y } in [-1, 1].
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
    x = clamp(state.mouseX * 1.35, -1, 1);
    y = clamp(state.mouseY * 1.35, -1, 1);
  }
  _steer.x = x;
  _steer.y = y;
  return _steer;
}

export function resolveSteerInput(keys, state, bindings = state?.keyBindings) {
  if (state.tickInput?.active) {
    _steer.x = state.tickInput.sx;
    _steer.y = state.tickInput.sy;
    return _steer;
  }
  return resolveRawSteerInput(keys, state, bindings);
}
