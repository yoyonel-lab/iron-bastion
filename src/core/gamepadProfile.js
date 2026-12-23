// @ts-check
/**
 * @typedef {'xbox' | 'playstation'} GamepadFamily
 */

/**
 * @typedef {Object} GamepadProfile
 * @property {GamepadFamily} family Normalized button glyph family.
 * @property {boolean} isGeneric True when the controller appears to be a generic USB/HID adapter.
 */

/**
 * @typedef {Object} GamepadGlyphSet
 * @property {GamepadFamily} family Glyph family identifier.
 * @property {string} chipLabel Short HUD chip label (`'GAMEPAD'` or `'DUALSHOCK'`).
 * @property {string} confirm Primary confirm / fire glyph.
 * @property {string} cancel Secondary cancel / bomb glyph.
 * @property {string} fire Alias of `confirm` for laser fire.
 * @property {string} bomb Alias of `cancel` for Nova Bomb.
 * @property {string} lock Target-lock button glyph.
 * @property {string} alt Alternate face button glyph.
 * @property {string} lb Left bumper glyph.
 * @property {string} rb Right bumper glyph.
 * @property {string} lt Left trigger glyph.
 * @property {string} rt Right trigger glyph.
 * @property {string} start Start / Menu / Options button label.
 * @property {string} select Select / View / Share button label.
 * @property {string} l3 Left stick press label.
 * @property {string} r3 Right stick press label.
 * @property {string} briefingFaces Space-joined face button glyphs for briefing UI.
 * @property {string} briefingShoulders Space-joined shoulder/trigger glyphs for briefing UI.
 * @property {string} briefingMeta Formatted select/start pair for briefing UI.
 */

/**
 * W3C Standard Gamepad button index table (`0..17`):
 * `A`, `B`, `X`, `Y`, `LB`, `RB`, `LT`, `RT`, `SELECT`, `START`, `L3`, `R3`,
 * `UP`, `DOWN`, `LEFT`, `RIGHT`, `HOME`, `TOUCHPAD`.
 * @type {Readonly<Record<string, number>>}
 */
export const PAD = Object.freeze(
  Object.fromEntries(
    'A B X Y LB RB LT RT SELECT START L3 R3 UP DOWN LEFT RIGHT HOME TOUCHPAD'.split(' ').map((k, i) => [k, i])
  )
);

/** Total number of mapped standard gamepad buttons (`18`, matching `PAD` indices `0..17`). */
export const PAD_BUTTON_COUNT = 18;

const XBOX_ID_RE = /xbox|xinput|045e|microsoft/i;
const PLAYSTATION_ID_RE = /dualshock|dualsense|playstation|ps4|ps5|054c|sony|wireless controller/i;
const KNOWN_NATIVE_PAD_RE = /nintendo|switch|pro controller|057e|8bitdo|2dc8/i;

/**
 * Classifies a `Gamepad.id` string into `'playstation'` or `'xbox'` glyph families.
 * Non-string inputs and unrecognized/Nintendo controllers default to `'xbox'`.
 * @param {string} [padId=''] Raw `Gamepad.id` string from the Gamepad API.
 * @returns {GamepadFamily} Matched glyph family (`'playstation'` or `'xbox'`).
 */
export function detectGamepadFamily(padId = '') {
  if (typeof padId !== 'string' || XBOX_ID_RE.test(padId)) return 'xbox';
  return PLAYSTATION_ID_RE.test(padId) ? 'playstation' : 'xbox';
}

/**
 * Checks whether a non-empty `Gamepad.id` belongs to an unrecognized/generic USB adapter
 * (neither Xbox/XInput, PlayStation/DualSense, nor Nintendo/8BitDo native pads).
 * @param {string} [padId=''] Raw `Gamepad.id` string from the Gamepad API.
 * @returns {boolean} True when non-empty and unrecognized as a known native controller.
 */
export function isGenericGamepadAdapter(padId = '') {
  if (typeof padId !== 'string') return false;
  const trimmed = padId.trim();
  return (
    trimmed.length > 0 &&
    !XBOX_ID_RE.test(trimmed) &&
    !PLAYSTATION_ID_RE.test(trimmed) &&
    !KNOWN_NATIVE_PAD_RE.test(trimmed)
  );
}

/**
 * Combines glyph family classification and generic-adapter detection for a `Gamepad.id`.
 * @param {string} [padId=''] Raw `Gamepad.id` string from the Gamepad API.
 * @returns {GamepadProfile} Resolved family and generic-adapter flag.
 */
export const detectGamepadProfile = (padId = '') => ({
  family: detectGamepadFamily(padId),
  isGeneric: isGenericGamepadAdapter(padId),
});

const glyph = (family, chipLabel, confirm, cancel, lock, alt, lb, rb, lt, rt, start, select, l3, r3) =>
  Object.freeze({
    family,
    chipLabel,
    confirm,
    cancel,
    fire: confirm,
    bomb: cancel,
    lock,
    alt,
    lb,
    rb,
    lt,
    rt,
    start,
    select,
    l3,
    r3,
    briefingFaces: `${confirm} ${cancel} ${lock} ${alt}`,
    briefingShoulders: `${lb} ${rb} ${lt} ${rt}`,
    briefingMeta: `${select} / ${start}`,
  });

/**
 * Frozen button glyph tables keyed by `GamepadFamily` (`'playstation'` and `'xbox'`).
 * @type {Readonly<Record<GamepadFamily, GamepadGlyphSet>>}
 */
export const GAMEPAD_GLYPHS = Object.freeze({
  playstation: glyph(
    'playstation',
    'DUALSHOCK',
    '\u00d7',
    '\u25cb',
    '\u25a1',
    '\u25b3',
    'L1',
    'R1',
    'L2',
    'R2',
    'OPTIONS',
    'SHARE',
    'L3',
    'R3'
  ),
  xbox: glyph('xbox', 'GAMEPAD', 'A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'MENU', 'VIEW', 'LS', 'RS'),
});

/**
 * Returns the button glyph set for a gamepad family, defaulting to `'xbox'` on unknown values.
 * @param {GamepadFamily | string} [family='xbox'] Target glyph family.
 * @returns {GamepadGlyphSet} Frozen glyph table for HUD and briefing displays.
 */
export const getGamepadGlyphs = (family = 'xbox') => GAMEPAD_GLYPHS[family] || GAMEPAD_GLYPHS.xbox;
