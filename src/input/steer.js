import { clamp } from '../core/math.js';

const _steer = { x: 0, y: 0 };
const _stickOut = { knobX: 0, knobY: 0, x: 0, y: 0 };

/**
 * Radial dead-zone + response curve for any 2D stick (virtual joystick or gamepad axes).
 * Input is in screen/axis convention (y grows downward); output y is flipped so +1 = up.
 * Writes into `out` (zero allocation).
 */
export function computeStick(dx, dy, radius, deadzone = 0.14, out = _stickOut) {
  const r = Math.max(1e-6, radius);
  const len = Math.hypot(dx, dy);
  const clampedLen = Math.min(len, r);
  const nx = len > 0 ? dx / len : 0;
  const ny = len > 0 ? dy / len : 0;
  const mag = clampedLen / r;
  const scaled = mag < deadzone ? 0 : (mag - deadzone) / (1 - deadzone);
  const curved = Math.pow(scaled, 1.25);
  out.knobX = nx * clampedLen;
  out.knobY = ny * clampedLen;
  // "+ 0" normalises negative zero so consumers never observe -0.
  out.x = nx * curved + 0;
  out.y = -ny * curved + 0;
  return out;
}

const axisX = (k) =>
  (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
const axisY = (k) => (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
const bankAxis = (k) => (k.has('KeyQ') ? 1 : 0) - (k.has('KeyE') ? 1 : 0);

/**
 * Arbitrates wing-bank tilt sources (`+1` = bank left / `KeyQ` / `LB`, `-1` = bank right / `KeyE` / `RB`)
 * with strict priority: keyboard > touch > gamepad. Returns `-1 | 0 | 1`.
 */
export function resolveRawBankInput(keys, state) {
  const k = bankAxis(keys);
  if (k !== 0) return k;
  if (state.touchBank) return state.touchBank > 0 ? 1 : -1;
  if (state.padBank) return state.padBank > 0 ? 1 : -1;
  return 0;
}

export function resolveBankInput(keys, state) {
  if (state.tickInput?.active) return state.tickInput.bank;
  return resolveRawBankInput(keys, state);
}

/**
 * Arbitrates steering sources with a strict priority: keyboard > touch stick > gamepad > mouse aim.
 * Returns a shared scratch object { x, y } in [-1, 1].
 */
export function resolveRawSteerInput(keys, state) {
  let x = axisX(keys);
  let y = axisY(keys);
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

export function resolveSteerInput(keys, state) {
  if (state.tickInput?.active) {
    _steer.x = state.tickInput.sx;
    _steer.y = state.tickInput.sy;
    return _steer;
  }
  return resolveRawSteerInput(keys, state);
}
