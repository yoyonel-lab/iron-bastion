// @ts-check
/**
 * @typedef {'steerUp' | 'steerDown' | 'steerLeft' | 'steerRight' | 'fire' | 'lock' | 'bankLeft' | 'bankRight' | 'boost' | 'brake' | 'nova' | 'photo' | 'comms' | 'pause'} KeyBindingAction
 * @typedef {Record<KeyBindingAction, string>} KeyBindingMap
 */

/**
 * Default physical `KeyboardEvent.code` bindings (QWERTY reference layout) for all 14 actions.
 * @type {Readonly<KeyBindingMap>}
 */
export const DEFAULT_KEY_BINDINGS = Object.freeze({
  steerUp: 'KeyW',
  steerDown: 'KeyS',
  steerLeft: 'KeyA',
  steerRight: 'KeyD',
  fire: 'KeyJ',
  lock: 'KeyK',
  bankLeft: 'KeyQ',
  bankRight: 'KeyE',
  boost: 'Space',
  brake: 'KeyC',
  nova: 'KeyB',
  photo: 'KeyP',
  comms: 'KeyX',
  pause: 'Escape',
});

const KEY_BINDING_KEYS = Object.freeze(Object.keys(DEFAULT_KEY_BINDINGS));
const RESERVED_KEY_CODES = new Set([
  'Tab',
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'ContextMenu',
  'PrintScreen',
  'ScrollLock',
  'NumLock',
  'CapsLock',
  'Unidentified',
]);
const VALID_KEY_CODE_RE = /^[A-Za-z0-9]{1,24}$/;

/**
 * Validates whether a `KeyboardEvent.code` can be bound to a gameplay action.
 * Rejects non-alphanumeric/overlong codes and browser/OS reserved keys; `'Escape'` is
 * allowed exclusively for the `'pause'` action.
 * @param {unknown} code Candidate `KeyboardEvent.code` string.
 * @param {KeyBindingAction | string} [action=''] Target action identifier.
 * @returns {boolean} True if `code` is safe and permitted for `action`.
 */
export function isBindableKeyCode(code, action = '') {
  if (typeof code !== 'string' || !VALID_KEY_CODE_RE.test(code)) return false;
  if (code === 'Escape') return action === 'pause';
  return !RESERVED_KEY_CODES.has(code);
}

/**
 * Produces a complete, validated `KeyBindingMap` from an untrusted or partial input object.
 * Invalid or missing action entries fall back individually to `DEFAULT_KEY_BINDINGS`.
 * @param {unknown} raw Candidate bindings object (typically from `localStorage` or patch payload).
 * @returns {KeyBindingMap} Fresh object containing all 14 validated action key codes.
 */
export function sanitizeKeyBindings(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const out = {};
  for (let i = 0; i < KEY_BINDING_KEYS.length; i++) {
    const action = KEY_BINDING_KEYS[i];
    const candidate = src ? src[action] : null;
    out[action] = isBindableKeyCode(candidate, action) ? candidate : DEFAULT_KEY_BINDINGS[action];
  }
  return /** @type {KeyBindingMap} */ (out);
}

/**
 * Blurs the currently focused DOM control (unless focus is already on `document.body`)
 * so Space/Enter flight inputs do not re-activate focused buttons.
 * @returns {void}
 */
export const blurActiveControl = () => {
  if (typeof document === 'undefined') return;
  if (document.activeElement && document.activeElement !== document.body)
    /** @type {HTMLElement} */ (document.activeElement).blur();
};
