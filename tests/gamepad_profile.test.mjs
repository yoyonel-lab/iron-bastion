import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAD,
  PAD_BUTTON_COUNT,
  GAMEPAD_GLYPHS,
  detectGamepadFamily,
  isGenericGamepadAdapter,
  detectGamepadProfile,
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

test('T8: isGenericGamepadAdapter and detectGamepadProfile flag legacy USB adapters without breaking DS4/Xbox', () => {
  assert.equal(isGenericGamepadAdapter('Twin USB Joystick'), true);
  assert.equal(isGenericGamepadAdapter('Generic USB Gamepad (Vendor: 0079 Product: 0006)'), true);
  assert.equal(isGenericGamepadAdapter('PS2 to USB Adapter'), true);
  assert.equal(isGenericGamepadAdapter('Xbox 360 Controller (XInput STANDARD GAMEPAD)'), false);
  assert.equal(
    isGenericGamepadAdapter('Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)'),
    false
  );
  assert.equal(isGenericGamepadAdapter('DUALSHOCK 4 USB Wireless Adaptor'), false);
  assert.equal(isGenericGamepadAdapter('Nintendo Switch Pro Controller (Vendor: 057e Product: 2009)'), false);
  assert.equal(isGenericGamepadAdapter('8BitDo Pro 2 (Vendor: 2dc8)'), false);
  assert.equal(isGenericGamepadAdapter(''), false);
  assert.equal(isGenericGamepadAdapter('   '), false);
  assert.equal(isGenericGamepadAdapter(null), false);

  assert.deepEqual(detectGamepadProfile('Twin USB Joystick'), { family: 'xbox', isGeneric: true });
  assert.deepEqual(detectGamepadProfile('PS4 Controller'), { family: 'playstation', isGeneric: false });
  assert.deepEqual(detectGamepadProfile('Xbox Wireless Controller'), { family: 'xbox', isGeneric: false });
});
