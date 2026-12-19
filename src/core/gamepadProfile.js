// @ts-check
export const PAD = Object.freeze(
  Object.fromEntries(
    'A B X Y LB RB LT RT SELECT START L3 R3 UP DOWN LEFT RIGHT HOME TOUCHPAD'.split(' ').map((k, i) => [k, i])
  )
);
export const PAD_BUTTON_COUNT = 18;

const XBOX_ID_RE = /xbox|xinput|045e|microsoft/i;
const PLAYSTATION_ID_RE = /dualshock|dualsense|playstation|ps4|ps5|054c|sony|wireless controller/i;
const KNOWN_NATIVE_PAD_RE = /nintendo|switch|pro controller|057e|8bitdo|2dc8/i;

export function detectGamepadFamily(padId = '') {
  if (typeof padId !== 'string' || XBOX_ID_RE.test(padId)) return 'xbox';
  return PLAYSTATION_ID_RE.test(padId) ? 'playstation' : 'xbox';
}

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

export const getGamepadGlyphs = (family = 'xbox') => GAMEPAD_GLYPHS[family] || GAMEPAD_GLYPHS.xbox;
