// @ts-check
import { DEFAULT_KEY_BINDINGS, isBindableKeyCode } from './keyBindings.js';

export { DEFAULT_KEY_BINDINGS, isBindableKeyCode };

/**
 * @typedef {Object} KeyBindingSpec
 * @property {import('./keyBindings.js').KeyBindingAction} action Binding action identifier.
 * @property {string} label Full human-readable action label for the controls modal.
 * @property {string} shortLabel Compact uppercase label for badges/HUD.
 * @property {string} defaultCode Default physical `KeyboardEvent.code`.
 */

/**
 * @typedef {Object} KeyBindingConflicts
 * @property {boolean} hasConflicts True when two or more actions share the same key code.
 * @property {Record<string, string[]>} byCode Map from colliding `KeyboardEvent.code` to conflicting action names.
 * @property {Record<string, string[]>} byAction Map from each colliding action to the other actions sharing its key.
 */

/**
 * @typedef {Object} ControlKeyBadges
 * @property {string[]} steer Key badge chips for steering.
 * @property {string} steerText Formatted steering summary text.
 * @property {string[]} roll Key badge chips for barrel roll / bank.
 * @property {string} rollText Formatted roll summary text.
 * @property {string[]} fireRef Key badge chips for firing/locking in the reference modal.
 * @property {string[]} fireStart Key badge chips for firing/locking on the start screen.
 * @property {string[]} boost Key badge chips for boost and air brake.
 * @property {string[]} novaRef Key badge chips for Nova Bomb / comms in the reference modal.
 * @property {string[]} novaStart Key badge chips for Nova Bomb on the start screen.
 * @property {string[]} photoRef Key badge chips for Photo Mode / pause in the reference modal.
 * @property {string[]} photoStart Key badge chips for Photo Mode / Share on the start screen.
 */

/**
 * Ordered UI metadata descriptors for all 14 rebindable keyboard actions.
 * @type {readonly KeyBindingSpec[]}
 */
export const KEY_BINDING_SPECS = Object.freeze([
  Object.freeze({ action: 'steerUp', label: 'Steer Up', shortLabel: 'UP', defaultCode: 'KeyW' }),
  Object.freeze({ action: 'steerDown', label: 'Steer Down', shortLabel: 'DOWN', defaultCode: 'KeyS' }),
  Object.freeze({ action: 'steerLeft', label: 'Steer Left', shortLabel: 'LEFT', defaultCode: 'KeyA' }),
  Object.freeze({ action: 'steerRight', label: 'Steer Right', shortLabel: 'RIGHT', defaultCode: 'KeyD' }),
  Object.freeze({ action: 'fire', label: 'Fire Lasers', shortLabel: 'FIRE', defaultCode: 'KeyJ' }),
  Object.freeze({ action: 'lock', label: 'Homing Lock', shortLabel: 'LOCK', defaultCode: 'KeyK' }),
  Object.freeze({ action: 'bankLeft', label: 'Bank / Roll Left', shortLabel: 'BANK L', defaultCode: 'KeyQ' }),
  Object.freeze({ action: 'bankRight', label: 'Bank / Roll Right', shortLabel: 'BANK R', defaultCode: 'KeyE' }),
  Object.freeze({ action: 'boost', label: 'Boost Thrusters', shortLabel: 'BOOST', defaultCode: 'Space' }),
  Object.freeze({ action: 'brake', label: 'Air Brake', shortLabel: 'BRAKE', defaultCode: 'KeyC' }),
  Object.freeze({ action: 'nova', label: 'Nova Bomb', shortLabel: 'NOVA', defaultCode: 'KeyB' }),
  Object.freeze({ action: 'photo', label: 'Photo Mode', shortLabel: 'PHOTO', defaultCode: 'KeyP' }),
  Object.freeze({ action: 'comms', label: 'Dismiss Comms', shortLabel: 'COMMS', defaultCode: 'KeyX' }),
  Object.freeze({ action: 'pause', label: 'Pause Menu', shortLabel: 'PAUSE', defaultCode: 'Escape' }),
]);

const AZERTY_CODE_LABELS = Object.freeze({
  KeyW: 'Z',
  KeyA: 'Q',
  KeyQ: 'A',
  KeyZ: 'W',
  KeyM: ',',
  Semicolon: 'M',
  Comma: ';',
  Period: ':',
  Slash: '!',
});

const COMMON_CODE_LABELS = Object.freeze({
  Space: 'SPACE',
  Escape: 'ESC',
  Enter: 'ENTER',
  Tab: 'TAB',
  Backspace: 'BKSP',
  Delete: 'DEL',
  Insert: 'INS',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  ShiftLeft: 'L-SHIFT',
  ShiftRight: 'R-SHIFT',
  ControlLeft: 'L-CTRL',
  ControlRight: 'R-CTRL',
  AltLeft: 'L-ALT',
  AltRight: 'R-ALT',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
  PageUp: 'PGUP',
  PageDown: 'PGDN',
  Home: 'HOME',
  End: 'END',
  NumpadAdd: 'NUM +',
  NumpadSubtract: 'NUM -',
  NumpadMultiply: 'NUM *',
  NumpadDivide: 'NUM /',
  NumpadEnter: 'NUM ENT',
  NumpadDecimal: 'NUM .',
});

/**
 * Formats a physical `KeyboardEvent.code` into a short display keycap label.
 * Remaps letter/punctuation positions to AZERTY keycaps when `isAzerty` is `true`.
 * @param {unknown} code Physical `KeyboardEvent.code` (e.g. `'KeyW'`, `'Space'`, `'ArrowUp'`).
 * @param {boolean} [isAzerty=false] Whether to apply French AZERTY keycap remapping.
 * @returns {string} Compact display key label, or `'—'` for empty/non-string inputs.
 */
export function formatKeyCode(code, isAzerty = false) {
  if (typeof code !== 'string' || !code) return '—';
  if (isAzerty && Object.hasOwn(AZERTY_CODE_LABELS, code)) return AZERTY_CODE_LABELS[code];
  if (Object.hasOwn(COMMON_CODE_LABELS, code)) return COMMON_CODE_LABELS[code];
  if (code.startsWith('Key') && code.length === 4) return code[3].toUpperCase();
  if (code.startsWith('Digit') && code.length === 6) return code[5];
  if (code.startsWith('Numpad') && code.length === 7) return `NUM ${code[6]}`;
  return code.toUpperCase();
}

/**
 * Detects duplicate `KeyboardEvent.code` assignments across all 14 `KEY_BINDING_SPECS` actions.
 * @param {Partial<import('./keyBindings.js').KeyBindingMap> | null | undefined} bindings Active key bindings map.
 * @returns {KeyBindingConflicts} Conflict flag and lookup maps indexed by code and by action.
 */
export function detectKeyBindingConflicts(bindings) {
  const src = bindings || DEFAULT_KEY_BINDINGS;
  const groups = new Map();
  for (let i = 0; i < KEY_BINDING_SPECS.length; i++) {
    const { action, defaultCode } = KEY_BINDING_SPECS[i];
    const code = src[action] || defaultCode;
    let list = groups.get(code);
    if (!list) {
      list = [];
      groups.set(code, list);
    }
    list.push(action);
  }
  const byCode = Object.create(null);
  const byAction = Object.create(null);
  let hasConflicts = false;
  for (const [code, actions] of groups.entries()) {
    if (actions.length < 2) continue;
    hasConflicts = true;
    byCode[code] = actions;
    for (let i = 0; i < actions.length; i++) byAction[actions[i]] = actions.filter((a) => a !== actions[i]);
  }
  return { hasConflicts, byCode, byAction };
}

/**
 * Checks whether all 14 actions in `bindings` match their default `KeyboardEvent.code`.
 * @param {Partial<import('./keyBindings.js').KeyBindingMap> | null | undefined} bindings Active key bindings map (nullish counts as default).
 * @returns {boolean} True if no action diverges from `KEY_BINDING_SPECS` defaults.
 */
export function isDefaultKeyBindings(bindings) {
  if (!bindings) return true;
  for (let i = 0; i < KEY_BINDING_SPECS.length; i++) {
    const { action, defaultCode } = KEY_BINDING_SPECS[i];
    if ((bindings[action] || defaultCode) !== defaultCode) return false;
  }
  return true;
}

function isSteerDefault(b) {
  return (
    b.steerUp === DEFAULT_KEY_BINDINGS.steerUp &&
    b.steerDown === DEFAULT_KEY_BINDINGS.steerDown &&
    b.steerLeft === DEFAULT_KEY_BINDINGS.steerLeft &&
    b.steerRight === DEFAULT_KEY_BINDINGS.steerRight
  );
}

function buildSteerBadge(b, isAzerty, fmt) {
  if (isSteerDefault(b)) {
    return {
      steer: isAzerty ? ['ZQSD', 'ARROWS'] : ['WASD', 'ZQSD', 'ARROWS'],
      steerText: isAzerty ? 'ZQSD (AZERTY) / ARROWS' : 'WASD / ZQSD / ARROWS',
    };
  }
  const quad = [fmt(b.steerUp), fmt(b.steerLeft), fmt(b.steerDown), fmt(b.steerRight)];
  const steer = quad.every((k) => k.length === 1) ? [quad.join(''), 'ARROWS'] : quad;
  return { steer, steerText: steer.join(' / ') };
}

function buildRollText(b, roll, isAzerty) {
  const isDef = b.bankLeft === DEFAULT_KEY_BINDINGS.bankLeft && b.bankRight === DEFAULT_KEY_BINDINGS.bankRight;
  if (!isDef) return `${roll[0]} / ${roll[1]} [Hold / 2\u00d7]`;
  return isAzerty ? 'A / E (AZERTY) [Hold / 2\u00d7]' : 'Q / E (QWERTY) \u00b7 A / E (AZERTY) [Hold / 2\u00d7]';
}

/**
 * Builds formatted keycap badge arrays and summary strings for HUD, Start Screen, and Controls Reference.
 * @param {Partial<import('./keyBindings.js').KeyBindingMap>} [bindings=DEFAULT_KEY_BINDINGS] Active key bindings map.
 * @param {boolean} [isAzerty=false] Whether to display AZERTY keycap labels.
 * @returns {ControlKeyBadges} Formatted control badge chips and text lines.
 */
export function buildControlKeyBadges(bindings = DEFAULT_KEY_BINDINGS, isAzerty = false) {
  const b = { ...DEFAULT_KEY_BINDINGS, ...(bindings || {}) };
  const fmt = (code) => formatKeyCode(code, isAzerty);
  const { steer, steerText } = buildSteerBadge(b, isAzerty, fmt);
  const fireLbl = fmt(b.fire);
  const lockLbl = fmt(b.lock);
  const roll = [fmt(b.bankLeft), fmt(b.bankRight), '×2'];
  const boost = [fmt(b.boost), fmt(b.brake)];
  const novaLbl = fmt(b.nova);
  const commsLbl = fmt(b.comms);
  const photoLbl = fmt(b.photo);
  const pauseLbl = fmt(b.pause);
  const fireDef = b.fire === DEFAULT_KEY_BINDINGS.fire && b.lock === DEFAULT_KEY_BINDINGS.lock;
  const novaDef = b.nova === DEFAULT_KEY_BINDINGS.nova;
  return {
    steer,
    steerText,
    roll,
    rollText: buildRollText(b, roll, isAzerty),
    fireRef: fireDef ? ['LMB', fireLbl, 'RMB hold'] : ['LMB', fireLbl, lockLbl, 'RMB hold'],
    fireStart: fireDef ? ['LMB', 'J', 'F', 'RMB hold'] : ['LMB', fireLbl, lockLbl, 'RMB hold'],
    boost,
    novaRef: novaDef ? [novaLbl, 'L', commsLbl] : [novaLbl, commsLbl],
    novaStart: novaDef ? [novaLbl, 'L'] : [novaLbl],
    photoRef: [photoLbl, pauseLbl],
    photoStart: [photoLbl, 'SHARE'],
  };
}

/**
 * Synchronous heuristic checking whether `nav.language` uses a French locale (`'fr*'`).
 * @param {import('./types.js').NavigatorExtended} [nav=globalThis.navigator] Navigator instance.
 * @returns {boolean} True when browser language starts with `'fr'`.
 */
export const isAzertyLocale = (nav = globalThis.navigator) =>
  Boolean(nav?.language?.toLowerCase?.().startsWith('fr'));

/**
 * Probes the Keyboard Layout Map API (`KeyW === 'z'` or `KeyQ === 'a'`) to detect an AZERTY
 * physical layout, falling back to `isAzertyLocale(nav)` when unsupported or rejected.
 * @param {import('./types.js').NavigatorExtended} [nav] Navigator with optional `keyboard.getLayoutMap`.
 * @param {(isAzerty: boolean) => void} [onDetected] Callback invoked when layout detection completes.
 * @returns {Promise<boolean>} Resolves to `true` when an AZERTY layout is detected.
 */
export function detectAzertyLayout(nav = globalThis.navigator, onDetected = () => {}) {
  const kbd = nav?.keyboard;
  if (typeof kbd?.getLayoutMap === 'function') {
    return kbd
      .getLayoutMap()
      .then((m) => {
        const az = m?.get?.('KeyW') === 'z' || m?.get?.('KeyQ') === 'a';
        onDetected(az);
        return az;
      })
      .catch(() => {
        const fb = isAzertyLocale(nav);
        onDetected(fb);
        return fb;
      });
  }
  const fb = isAzertyLocale(nav);
  if (fb) onDetected(true);
  return Promise.resolve(fb);
}
