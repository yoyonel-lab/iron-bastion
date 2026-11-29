import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAD,
  PAD_BUTTON_COUNT,
  GAMEPAD_GLYPHS,
  detectGamepadFamily,
  getGamepadGlyphs,
} from '../src/core/gamepadProfile.js';

test('detectGamepadFamily identifies DualShock 4, DualSense, Sony VID 054c, Xbox, and generic pads', () => {
  assert.equal(PAD_BUTTON_COUNT, 18);
  assert.equal(PAD.SELECT, 8);
  assert.equal(PAD.L3, 10);
  assert.equal(PAD.R3, 11);
  assert.equal(PAD.TOUCHPAD, 17);

  assert.equal(
    detectGamepadFamily('Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)'),
    'playstation'
  );
  assert.equal(detectGamepadFamily('Sony Interactive Entertainment DualSense Wireless Controller'), 'playstation');
  assert.equal(detectGamepadFamily('DUALSHOCK 4 USB Wireless Adaptor'), 'playstation');
  assert.equal(detectGamepadFamily('PS4 Controller'), 'playstation');
  assert.equal(detectGamepadFamily('Wireless Controller'), 'playstation');
  assert.equal(detectGamepadFamily('Xbox 360 Controller (XInput STANDARD GAMEPAD)'), 'xbox');
  assert.equal(detectGamepadFamily('Xbox Wireless Controller (XInput STANDARD GAMEPAD)'), 'xbox');
  assert.equal(detectGamepadFamily('Microsoft Xbox Series X Controller (Vendor: 045e Product: 0b12)'), 'xbox');
  assert.equal(detectGamepadFamily('Generic USB Gamepad'), 'xbox');
  assert.equal(detectGamepadFamily(''), 'xbox');
  assert.equal(detectGamepadFamily(null), 'xbox');
});

test('getGamepadGlyphs returns complete PlayStation and Xbox glyph sets with safe fallback', () => {
  const ps = getGamepadGlyphs('playstation');
  assert.equal(ps.chipLabel, 'DUALSHOCK');
  assert.equal(ps.fire, '×');
  assert.equal(ps.bomb, '○');
  assert.equal(ps.lock, '□');
  assert.equal(ps.alt, '△');
  assert.equal(ps.lb, 'L1');
  assert.equal(ps.rb, 'R1');
  assert.equal(ps.lt, 'L2');
  assert.equal(ps.rt, 'R2');
  assert.equal(ps.select, 'SHARE');
  assert.equal(ps.start, 'OPTIONS');

  const xb = getGamepadGlyphs('xbox');
  assert.equal(xb.chipLabel, 'GAMEPAD');
  assert.equal(xb.fire, 'A');
  assert.equal(xb.rt, 'RT');
  assert.equal(getGamepadGlyphs('unknown'), GAMEPAD_GLYPHS.xbox);
  assert.equal(getGamepadGlyphs(), GAMEPAD_GLYPHS.xbox);
});
