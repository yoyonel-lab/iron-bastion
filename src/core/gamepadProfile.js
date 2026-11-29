/**
 * Single Source of Truth (SSOT) W3C Standard Gamepad & DualShock 4 / DualSense / Xbox profile.
 * Pure foundational module (zero DOM, zero Three.js) importable by input, ui, core, and app layers.
 */

/** Standard Gamepad API button indices (W3C Standard + DualShock 4/5 touchpad click at index 17). */
export const PAD = Object.freeze({
  A: 0,
  B: 1,
  X: 2,
  Y: 3,
  LB: 4,
  RB: 5,
  LT: 6,
  RT: 7,
  SELECT: 8,
  START: 9,
  L3: 10,
  R3: 11,
  UP: 12,
  DOWN: 13,
  LEFT: 14,
  RIGHT: 15,
  HOME: 16,
  TOUCHPAD: 17,
});

export const PAD_BUTTON_COUNT = 18;

const XBOX_ID_RE = /xbox|xinput|045e|microsoft/i;
const PLAYSTATION_ID_RE = /dualshock|dualsense|playstation|ps4|ps5|054c|sony|wireless controller/i;

/** Detects controller glyph family from `Gamepad.id`. Defaults to `'xbox'` for generic standard pads. */
export function detectGamepadFamily(padId = '') {
  if (typeof padId !== 'string') return 'xbox';
  if (XBOX_ID_RE.test(padId)) return 'xbox';
  if (PLAYSTATION_ID_RE.test(padId)) return 'playstation';
  return 'xbox';
}

export const GAMEPAD_GLYPHS = Object.freeze({
  playstation: Object.freeze({
    family: 'playstation',
    chipLabel: 'DUALSHOCK',
    confirm: '\u00d7',
    cancel: '\u25cb',
    fire: '\u00d7',
    bomb: '\u25cb',
    lock: '\u25a1',
    alt: '\u25b3',
    lb: 'L1',
    rb: 'R1',
    lt: 'L2',
    rt: 'R2',
    start: 'OPTIONS',
    select: 'SHARE',
    l3: 'L3',
    r3: 'R3',
    briefingFaces: '\u00d7 \u25cb \u25a1 \u25b3',
    briefingShoulders: 'L1 R1 L2 R2',
    briefingMeta: 'SHARE / OPTIONS',
  }),
  xbox: Object.freeze({
    family: 'xbox',
    chipLabel: 'GAMEPAD',
    confirm: 'A',
    cancel: 'B',
    fire: 'A',
    bomb: 'B',
    lock: 'X',
    alt: 'Y',
    lb: 'LB',
    rb: 'RB',
    lt: 'LT',
    rt: 'RT',
    start: 'MENU',
    select: 'VIEW',
    l3: 'LS',
    r3: 'RS',
    briefingFaces: 'A B X Y',
    briefingShoulders: 'LB RB LT RT',
    briefingMeta: 'VIEW / MENU',
  }),
});

/** Resolves the glyph dictionary for a given family name (`'playstation'` | `'xbox'`). */
export function getGamepadGlyphs(family = 'xbox') {
  return GAMEPAD_GLYPHS[family] || GAMEPAD_GLYPHS.xbox;
}
