// @ts-check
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

export function isBindableKeyCode(code, action = '') {
  if (typeof code !== 'string' || !VALID_KEY_CODE_RE.test(code)) return false;
  if (code === 'Escape') return action === 'pause';
  return !RESERVED_KEY_CODES.has(code);
}

export function sanitizeKeyBindings(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const out = {};
  for (let i = 0; i < KEY_BINDING_KEYS.length; i++) {
    const action = KEY_BINDING_KEYS[i];
    const candidate = src ? src[action] : null;
    out[action] = isBindableKeyCode(candidate, action) ? candidate : DEFAULT_KEY_BINDINGS[action];
  }
  return out;
}

export const blurActiveControl = () => {
  if (document.activeElement && document.activeElement !== document.body)
    /** @type {HTMLElement} */ (document.activeElement).blur();
};
