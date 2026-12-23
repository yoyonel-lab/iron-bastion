// @ts-check
import { DEFAULT_KEY_BINDINGS, formatKeyCode } from '../core/keyboardLayout.js';
import { getGamepadGlyphs } from '../core/gamepadProfile.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Creates an SVG namespaced element (falling back to `doc.createElement` in headless mocks), sets attributes, and optional text.
 * @param {Document} doc DOM document.
 * @param {string} tag SVG element tag name.
 * @param {Record<string, string|number>|null} [attrs=null] Optional attribute map.
 * @param {string | number} [text=''] Optional `textContent`.
 * @returns {SVGElement}
 */
export function mkSvg(doc, tag, attrs = null, text = '') {
  const n = /** @type {SVGElement} */ (
    typeof doc.createElementNS === 'function' ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag)
  );
  if (attrs) for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text) n.textContent = /** @type {string} */ (text);
  return n;
}

const mk = (doc, tag, cls = '', text = '', attrs = null) => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  if (attrs) for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};

const shortKey = (code, isAzerty) => {
  const raw = formatKeyCode(code, isAzerty);
  return raw.length > 5 ? raw.slice(0, 5) : raw;
};

/* ───────────────────────────────────────────────────────────────────────────
 * Shared DualShock / Xbox CAD Gamepad Diagram (T8 #92 SSOT + Star Wing links)
 * ─────────────────────────────────────────────────────────────────────────── */

/** @type {ReadonlyArray<[string, Record<string, string|number>]>} */
const PAD_SVG_SHAPES = Object.freeze([
  ['path', { d: 'M242 54 C244 43 272 43 276 54 Z', class: 'pad-trig', 'data-action': 'brake' }],
  ['path', { d: 'M404 54 C408 43 436 43 438 54 Z', class: 'pad-trig', 'data-action': 'boost' }],
  ['path', { d: 'M234 61 C238 52 276 52 282 59 L280 65 L234 65 Z', class: 'pad-bumper', 'data-action': 'roll' }],
  ['path', { d: 'M398 59 C404 52 442 52 446 61 L446 65 L400 65 Z', class: 'pad-bumper', 'data-action': 'roll' }],
  [
    'path',
    {
      d: 'M280 60 H400 C432 60 452 72 460 100 L474 156 C480 182 464 202 442 200 C426 198 416 184 408 164 L396 144 C388 156 362 158 352 146 H328 C318 158 292 156 284 144 L272 164 C264 184 254 198 238 200 C216 202 200 182 206 156 L220 100 C228 72 248 60 280 60 Z',
      class: 'pad-body',
    },
  ],
  ['path', { d: 'M206 168 C218 180 242 184 260 176', class: 'pad-seam' }],
  ['path', { d: 'M474 168 C462 180 438 184 420 176', class: 'pad-seam' }],
  [
    'path',
    {
      d: 'M292 60 V102 C292 106 296 109 300 109 H380 C384 109 388 106 388 102 V60',
      class: 'pad-touchpad',
      'data-action': 'photo',
    },
  ],
  ['rect', { x: 296, y: 63, width: 88, height: 42, rx: 4, class: 'pad-seam', 'data-action': 'photo' }],
  ['rect', { x: 277, y: 68, width: 8, height: 15, rx: 4, class: 'pad-meta', 'data-action': 'photo' }],
  ['rect', { x: 395, y: 68, width: 8, height: 15, rx: 4, class: 'pad-meta', 'data-action': 'pause' }],
  ['circle', { cx: 254, cy: 96, r: 23, class: 'pad-well', 'data-action': 'steer' }],
  [
    'path',
    {
      d: 'M249 79 H259 V91 H271 V101 H259 V113 H249 V101 H237 V91 H249 Z',
      class: 'pad-dpad',
      'data-action': 'steer',
    },
  ],
  ['circle', { cx: 426, cy: 96, r: 23, class: 'pad-well' }],
  ['circle', { cx: 426, cy: 79, r: 7.5, class: 'pad-face', 'data-action': 'comms' }],
  ['circle', { cx: 443, cy: 96, r: 7.5, class: 'pad-face pad-face-amber', 'data-action': 'nova' }],
  ['circle', { cx: 426, cy: 113, r: 7.5, class: 'pad-face pad-face-cy', 'data-action': 'fire' }],
  ['circle', { cx: 409, cy: 96, r: 7.5, class: 'pad-face', 'data-action': 'lock' }],
  ['circle', { cx: 300, cy: 132, r: 20, class: 'pad-well', 'data-action': 'steer' }],
  ['circle', { cx: 300, cy: 132, r: 15, class: 'pad-stick', 'data-action': 'steer' }],
  ['circle', { cx: 300, cy: 132, r: 9.5, class: 'pad-seam', 'data-action': 'steer' }],
  ['circle', { cx: 380, cy: 132, r: 20, class: 'pad-well', 'data-action': 'photo' }],
  ['circle', { cx: 380, cy: 132, r: 15, class: 'pad-stick pad-stick-dim', 'data-action': 'photo' }],
  ['circle', { cx: 380, cy: 132, r: 9.5, class: 'pad-seam', 'data-action': 'photo' }],
  ['circle', { cx: 334, cy: 118, r: 1.2, class: 'pad-dot' }],
  ['circle', { cx: 340, cy: 118, r: 1.2, class: 'pad-dot' }],
  ['circle', { cx: 346, cy: 118, r: 1.2, class: 'pad-dot' }],
  ['circle', { cx: 337, cy: 122, r: 1.2, class: 'pad-dot' }],
  ['circle', { cx: 343, cy: 122, r: 1.2, class: 'pad-dot' }],
  ['circle', { cx: 340, cy: 134, r: 5.5, class: 'pad-meta' }],
]);

/** @type {ReadonlyArray<[string, number, number, string, string, string, string, string, string?]>} */
const PAD_SVG_CALLOUTS = Object.freeze([
  [
    'M174 34 H259 V47',
    166,
    37,
    'end',
    'L1 / L2  (LB / LT)',
    'Bank·Roll · Brake (binary DS2)',
    'pad-k-amber',
    'brake',
  ],
  ['M174 71 H277', 166, 70, 'end', 'SHARE  (VIEW)', 'Photo Mode · Hide UI', '', 'photo'],
  ['M174 98 H237', 166, 101, 'end', 'D-PAD', 'Menu & Backup Steer', '', 'steer'],
  ['M174 132 H290', 166, 135, 'end', 'L-STICK / L3', 'Flight Steer (DZ 18%)', 'pad-k-cy', 'steer', 'dz'],
  ['M340 34 V74', 340, 17, 'middle', 'TOUCHPAD', 'Photo Mode · Hide HUD', '', 'photo'],
  [
    'M506 34 H421 V47',
    514,
    37,
    'start',
    'R1 / R2  (RB / RT)',
    'Bank·Roll · Boost (binary DS2)',
    'pad-k-amber',
    'boost',
  ],
  ['M506 71 H403', 514, 70, 'start', 'OPTIONS  (MENU)', 'Pause · Resume · Retry', '', 'pause'],
  ['M506 98 H448', 514, 101, 'start', '× ○ □ △  (A B X Y)', 'Fire · Bomb · Lock · Comms', 'pad-k-cy', 'fire'],
  ['M506 132 H390', 514, 135, 'start', 'R-STICK / R3', 'Photo Orbit · Reset View', '', 'photo'],
]);

/** Native vs USB Adapter gamepad compatibility matrix cards (T8 SSOT). */
export const PAD_COMPAT_CARDS = Object.freeze([
  {
    cls: 'pad-compat-card is-native',
    title: 'NATIVE · DS4 / DUALSENSE / XBOX',
    rows: [
      ['ok', '✓', 'Auto glyphs (× ○ □ △ / A B X Y)'],
      ['ok', '✓', 'Analog L2/R2 boost & brake'],
      ['ok', '✓', 'Dual-rumble haptics active'],
    ],
  },
  {
    cls: 'pad-compat-card is-adapter',
    title: 'USB ADAPTER · DS2 / DS3 / GENERIC',
    rows: [
      ['warn', '⚠', 'Xbox glyphs shown (cosmetic)'],
      ['warn', '⚠', 'L2/R2 often binary (on/off)'],
      ['off', '✕', 'No rumble · SELECT/START OK'],
    ],
  },
]);

/**
 * Renders the two-card Native vs USB Adapter gamepad compatibility grid.
 * @param {Document} doc DOM document.
 * @returns {HTMLDivElement}
 */
export function renderGamepadCompatGrid(doc) {
  const grid = mk(doc, 'div', 'pad-compat-grid');
  for (const cardSpec of PAD_COMPAT_CARDS) {
    const card = mk(doc, 'div', cardSpec.cls);
    card.appendChild(mk(doc, 'div', 'pad-compat-title', cardSpec.title));
    const ul = mk(doc, 'ul', 'pad-compat-list');
    for (const [tone, icon, label] of cardSpec.rows) {
      const li = mk(doc, 'li');
      li.append(mk(doc, 'span', `pad-st is-${tone}`, icon, { 'aria-hidden': 'true' }), mk(doc, 'span', '', label));
      ul.appendChild(li);
    }
    card.appendChild(ul);
    grid.appendChild(card);
  }
  return grid;
}

/**
 * Builds the DualShock/Xbox CAD technical SVG diagram with dynamic face-button glyphs and deadzone readout.
 * @param {Document} doc DOM document.
 * @param {object} [opts] Diagram options.
 * @param {string} [opts.dzId='pad-svg-dz-label'] ID assigned to the stick deadzone label `<text>` element.
 * @param {string} [opts.family='playstation'] Gamepad glyph family (`'xbox'` | `'playstation'`).
 * @param {number} [opts.stickDeadzone=0.18] Radial stick deadzone (`0..1`).
 * @returns {SVGElement}
 */
export function buildGamepadSvg(
  doc,
  { dzId = 'pad-svg-dz-label', family = 'playstation', stickDeadzone = 0.18 } = {}
) {
  const svg = mkSvg(doc, 'svg', {
    viewBox: '0 0 680 212',
    class: 'pad-diagram-svg',
    role: 'img',
    'aria-label': 'DualShock and Xbox controller technical button layout',
  });
  for (const [tag, attrs] of PAD_SVG_SHAPES) svg.appendChild(mkSvg(doc, tag, attrs));
  const g = getGamepadGlyphs(family);
  for (const [x, y, role, glyph] of [
    [426, 82, 'alt', g.alt],
    [443, 99, 'bomb', g.bomb],
    [409, 99, 'lock', g.lock],
    [426, 116, 'fire', g.fire],
  ]) {
    svg.appendChild(
      mkSvg(doc, 'text', { x, y, 'text-anchor': 'middle', class: 'pad-glyph', 'data-pad-glyph': role }, glyph)
    );
  }
  const dzPct = Math.round((stickDeadzone ?? 0.18) * 100);
  for (const [d, x, y, anchor, keyTxt, actTxt, cls, action, kind] of PAD_SVG_CALLOUTS) {
    const grp = mkSvg(doc, 'g', { class: 'cad-callout', 'data-action': action });
    grp.appendChild(mkSvg(doc, 'path', { d, class: 'pad-leader' }));
    grp.appendChild(mkSvg(doc, 'text', { x, y, 'text-anchor': anchor, class: `pad-k ${cls}`.trim() }, keyTxt));
    const actAttrs = { x, y: anchor === 'middle' ? y + 11 : y + 13, 'text-anchor': anchor, class: 'pad-act' };
    if (kind === 'dz') {
      if (dzId) actAttrs.id = dzId;
      actAttrs['data-pad-dz'] = '1';
    }
    grp.appendChild(mkSvg(doc, 'text', actAttrs, kind === 'dz' ? `Flight Steer (DZ ${dzPct}%)` : actTxt));
    svg.appendChild(grp);
  }
  return svg;
}

/**
 * Updates face-button glyphs and stick deadzone percentage inside an existing Gamepad CAD SVG.
 * @param {SVGElement|null|undefined} svg Target gamepad SVG element.
 * @param {object} [opts] Sync options.
 * @param {string} [opts.family='xbox'] Active gamepad family.
 * @param {number} [opts.stickDeadzone=0.18] Radial stick deadzone (`0..1`).
 * @returns {void}
 */
export function syncGamepadSvg(svg, { family = 'xbox', stickDeadzone = 0.18 } = {}) {
  if (!svg?.querySelectorAll) return;
  const g = getGamepadGlyphs(family);
  /** @type {Record<string, string>} */
  const map = { fire: g.fire, bomb: g.bomb, lock: g.lock, alt: g.alt };
  for (const el of svg.querySelectorAll('[data-pad-glyph]')) {
    const role = el.getAttribute('data-pad-glyph');
    if (role && map[role]) el.textContent = map[role];
  }
  const dzEl = svg.querySelector('[data-pad-dz]');
  if (dzEl) dzEl.textContent = `Flight Steer (DZ ${Math.round((stickDeadzone ?? 0.18) * 100)}%)`;
}

/* ───────────────────────────────────────────────────────────────────────────
 * Keyboard & Mouse CAD Blueprint SVG (live T5 #89 bindings + AZERTY/QWERTY)
 * ─────────────────────────────────────────────────────────────────────────── */

/** @type {ReadonlyArray<[number, number, number, number, string, string|null, string, string?]>} */
const KBD_KEYCAPS = Object.freeze([
  // [x, y, w, h, action, bindKey, accentCls]
  [36, 46, 36, 22, 'pause', 'pause', ''],
  [92, 74, 34, 26, 'roll', 'bankLeft', 'cad-key-amber'],
  [130, 74, 34, 26, 'steer', 'steerUp', 'cad-key-cy'],
  [168, 74, 34, 26, 'roll', 'bankRight', 'cad-key-amber'],
  [92, 104, 34, 26, 'steer', 'steerLeft', 'cad-key-cy'],
  [130, 104, 34, 26, 'steer', 'steerDown', 'cad-key-cy'],
  [168, 104, 34, 26, 'steer', 'steerRight', 'cad-key-cy'],
  [130, 134, 34, 24, 'comms', 'comms', ''],
  [168, 134, 34, 24, 'brake', 'brake', 'cad-key-amber'],
  [206, 134, 34, 24, 'nova', 'nova', 'cad-key-amber'],
  [104, 162, 132, 24, 'boost', 'boost', 'cad-key-amber'],
  [256, 74, 34, 26, 'photo', 'photo', ''],
  [256, 104, 34, 26, 'fire', 'fire', 'cad-key-cy'],
  [294, 104, 34, 26, 'lock', 'lock', 'cad-key-cy'],
  // Arrow backup cluster
  [370, 132, 26, 22, 'steer', null, 'cad-key-dim', '↑'],
  [342, 158, 26, 22, 'steer', null, 'cad-key-dim', '←'],
  [370, 158, 26, 22, 'steer', null, 'cad-key-dim', '↓'],
  [398, 158, 26, 22, 'steer', null, 'cad-key-dim', '→'],
]);

/** @type {ReadonlyArray<[string, number, number, string, string, string, string, string]>} */
const KBD_CALLOUTS = Object.freeze([
  ['M54 46 V22 H112', 118, 24, 'start', 'PAUSE', 'Menu · Esc', '', 'pause'],
  ['M147 74 V42 H214', 220, 44, 'start', 'FLIGHT STEER', '4-Way + Arrows', 'pad-k-cy', 'steer'],
  ['M273 74 V64 H316', 322, 66, 'start', 'PHOTO / FIRE', 'Orbit · Laser · Lock', 'pad-k-cy', 'fire'],
  ['M170 186 V201 H212', 218, 200, 'start', 'BOOST · BRAKE · NOVA', 'Thrusters & Bomb', 'pad-k-amber', 'boost'],
  ['M534 50 V22 H494', 488, 24, 'end', 'LMB · FIRE', 'Primary Lasers', 'pad-k-cy', 'fire'],
  ['M580 50 V22 H620', 626, 24, 'start', 'RMB HOLD', 'Homing Lock', 'pad-k-cy', 'lock'],
  ['M557 180 V201 H514', 508, 200, 'end', 'MOUSE AIM [M]', 'Reticle Steer', '', 'steer'],
]);

/**
 * Builds the Keyboard & Tactical Mouse CAD SVG blueprint bound to current keybindings and AZERTY/QWERTY layout.
 * @param {Document} doc DOM document.
 * @param {object} [opts] Blueprint options.
 * @param {Record<string, string>} [opts.keyBindings=DEFAULT_KEY_BINDINGS] Active keybindings.
 * @param {boolean} [opts.isAzerty=false] Whether AZERTY labels are active.
 * @param {boolean} [opts.mouseAim=false] Whether mouse reticle aim is enabled.
 * @returns {SVGElement}
 */
export function buildKeyboardMouseSvg(
  doc,
  { keyBindings = DEFAULT_KEY_BINDINGS, isAzerty = false, mouseAim = false } = {}
) {
  const b = { ...DEFAULT_KEY_BINDINGS, ...(keyBindings || {}) };
  const svg = mkSvg(doc, 'svg', {
    viewBox: '0 0 680 216',
    class: 'pad-diagram-svg cad-kbd-svg',
    role: 'img',
    'aria-label': 'Keyboard and Mouse flight controls technical schematic',
  });
  // Keyboard chassis
  svg.appendChild(mkSvg(doc, 'rect', { x: 24, y: 38, width: 412, height: 152, rx: 10, class: 'pad-body' }));
  svg.appendChild(mkSvg(doc, 'rect', { x: 30, y: 44, width: 400, height: 140, rx: 6, class: 'pad-seam' }));
  svg.appendChild(
    mkSvg(
      doc,
      'text',
      { x: 38, y: 120, 'text-anchor': 'start', class: 'cad-board-tag', 'data-kbd-layout-tag': '1' },
      isAzerty ? 'AZERTY' : 'QWERTY'
    )
  );
  // Keycaps
  for (const [x, y, w, h, action, bindKey, cls, staticLbl] of KBD_KEYCAPS) {
    const grp = mkSvg(doc, 'g', { class: 'cad-key-grp', 'data-action': action });
    grp.appendChild(mkSvg(doc, 'rect', { x, y, width: w, height: h, rx: 4, class: `cad-key ${cls}`.trim() }));
    const lbl = bindKey ? shortKey(b[bindKey], isAzerty) : staticLbl;
    const textAttrs = { x: x + w / 2, y: y + h / 2 + 3.5, 'text-anchor': 'middle', class: 'cad-key-txt' };
    if (bindKey) textAttrs['data-kbd-bind'] = bindKey;
    grp.appendChild(mkSvg(doc, 'text', textAttrs, lbl));
    svg.appendChild(grp);
  }
  // Tactical Mouse CAD shell
  const mGrp = mkSvg(doc, 'g', {
    class: `cad-mouse-grp${mouseAim ? ' is-mouse-aim' : ''}`,
    'data-mouse-shell': '1',
  });
  mGrp.appendChild(
    mkSvg(doc, 'rect', {
      x: 510,
      y: 48,
      width: 94,
      height: 132,
      rx: 38,
      class: 'pad-body',
      'data-action': 'steer',
    })
  );
  mGrp.appendChild(
    mkSvg(doc, 'path', {
      d: 'M512 96 V82 C512 60 528 50 555 50 V96 Z',
      class: 'cad-mouse-btn pad-face-cy',
      'data-action': 'fire',
    })
  );
  mGrp.appendChild(
    mkSvg(doc, 'path', {
      d: 'M559 50 C586 50 602 60 602 82 V96 H559 Z',
      class: 'cad-mouse-btn pad-face-amber',
      'data-action': 'lock',
    })
  );
  mGrp.appendChild(
    mkSvg(doc, 'rect', { x: 552, y: 66, width: 10, height: 22, rx: 5, class: 'pad-meta', 'data-action': 'steer' })
  );
  mGrp.appendChild(
    mkSvg(
      doc,
      'text',
      { x: 533, y: 80, 'text-anchor': 'middle', class: 'cad-key-txt', 'data-action': 'fire' },
      'LMB'
    )
  );
  mGrp.appendChild(
    mkSvg(
      doc,
      'text',
      { x: 581, y: 80, 'text-anchor': 'middle', class: 'cad-key-txt', 'data-action': 'lock' },
      'RMB'
    )
  );
  mGrp.appendChild(
    mkSvg(
      doc,
      'text',
      { x: 557, y: 142, 'text-anchor': 'middle', class: 'cad-board-tag', 'data-mouse-mode-tag': '1' },
      mouseAim ? 'AIM: ON' : 'AIM: KEY'
    )
  );
  svg.appendChild(mGrp);
  // Callouts
  for (const [d, x, y, anchor, keyTxt, actTxt, cls, action] of KBD_CALLOUTS) {
    const grp = mkSvg(doc, 'g', { class: 'cad-callout', 'data-action': action });
    grp.appendChild(mkSvg(doc, 'path', { d, class: 'pad-leader' }));
    grp.appendChild(mkSvg(doc, 'text', { x, y, 'text-anchor': anchor, class: `pad-k ${cls}`.trim() }, keyTxt));
    grp.appendChild(mkSvg(doc, 'text', { x, y: y + 11, 'text-anchor': anchor, class: 'pad-act' }, actTxt));
    svg.appendChild(grp);
  }
  return svg;
}

/**
 * Updates keycap labels, AZERTY/QWERTY board tag, and mouse aim status in an existing Keyboard/Mouse SVG.
 * @param {SVGElement|null|undefined} svg Target keyboard/mouse SVG element.
 * @param {object} [opts] Sync options.
 * @param {Record<string, string>} [opts.keyBindings=DEFAULT_KEY_BINDINGS] Active keybindings.
 * @param {boolean} [opts.isAzerty=false] Whether AZERTY labels are active.
 * @param {boolean} [opts.mouseAim=false] Whether mouse reticle aim is enabled.
 * @returns {void}
 */
export function syncKeyboardMouseSvg(
  svg,
  { keyBindings = DEFAULT_KEY_BINDINGS, isAzerty = false, mouseAim = false } = {}
) {
  if (!svg?.querySelectorAll) return;
  const b = { ...DEFAULT_KEY_BINDINGS, ...(keyBindings || {}) };
  for (const el of svg.querySelectorAll('[data-kbd-bind]')) {
    const k = el.getAttribute('data-kbd-bind');
    if (k && b[k]) el.textContent = shortKey(b[k], isAzerty);
  }
  const tag = svg.querySelector('[data-kbd-layout-tag]');
  if (tag) tag.textContent = isAzerty ? 'AZERTY' : 'QWERTY';
  const mTag = svg.querySelector('[data-mouse-mode-tag]');
  if (mTag) mTag.textContent = mouseAim ? 'AIM: ON' : 'AIM: KEY';
  svg.querySelector('[data-mouse-shell]')?.classList?.toggle?.('is-mouse-aim', Boolean(mouseAim));
}

/* ───────────────────────────────────────────────────────────────────────────
 * Landscape Smartphone Touch CAD Blueprint SVG (live handedness & auto-fire)
 * ─────────────────────────────────────────────────────────────────────────── */

/**
 * Builds the landscape smartphone touch cockpit SVG blueprint.
 * @param {Document} doc DOM document.
 * @param {object} [opts] Layout options.
 * @param {boolean} [opts.leftHanded=false] Mirrors virtual stick and action buttons when true.
 * @param {boolean} [opts.autoFire=true] Reflects auto-fire vs manual fire labels.
 * @returns {SVGElement}
 */
export function buildTouchSvg(doc, { leftHanded = false, autoFire = true } = {}) {
  const svg = mkSvg(doc, 'svg', {
    viewBox: '0 0 680 212',
    class: 'pad-diagram-svg cad-touch-svg',
    role: 'img',
    'aria-label': 'Mobile touch controls landscape cockpit blueprint',
  });
  populateTouchSvg(svg, doc, { leftHanded, autoFire });
  return svg;
}

/**
 * Re-populates `svg` in-place with mirrored or standard touch cockpit controls and callouts.
 * @param {SVGElement|null|undefined} svg Target touch SVG element.
 * @param {Document} doc DOM document.
 * @param {object} [opts] Layout options.
 * @param {boolean} [opts.leftHanded=false] Mirrors virtual stick and action buttons when true.
 * @param {boolean} [opts.autoFire=true] Reflects auto-fire vs manual fire labels.
 * @returns {void}
 */
export function populateTouchSvg(svg, doc, { leftHanded = false, autoFire = true } = {}) {
  if (!svg) return;
  if (typeof svg.replaceChildren === 'function') svg.replaceChildren();
  else while (svg.firstChild) svg.removeChild(svg.firstChild);

  // Landscape phone bezel centered around x=340
  svg.appendChild(mkSvg(doc, 'rect', { x: 162, y: 24, width: 356, height: 164, rx: 20, class: 'pad-body' }));
  svg.appendChild(mkSvg(doc, 'rect', { x: 176, y: 34, width: 328, height: 144, rx: 10, class: 'pad-touchpad' }));
  // Arwing reticle watermark in center
  svg.appendChild(mkSvg(doc, 'polygon', { points: '340,86 358,112 340,105 322,112', class: 'pad-seam' }));
  svg.appendChild(mkSvg(doc, 'circle', { cx: 340, cy: 102, r: 22, class: 'pad-seam' }));
  svg.appendChild(
    mkSvg(
      doc,
      'text',
      { x: 340, y: 16, 'text-anchor': 'middle', class: 'cad-board-tag' },
      `${leftHanded ? 'LEFT-HANDED' : 'RIGHT-HANDED'} · ${autoFire ? 'AUTO-FIRE ON' : 'MANUAL FIRE'}`
    )
  );

  // Mirror X helper around phone center x=340
  const mx = (x) => (leftHanded ? 680 - x : x);
  const stickX = mx(234);
  const bankLX = mx(204);
  const bankRX = mx(264);
  const fireX = mx(452);
  const boostX = mx(404);
  const brakeX = mx(404);
  const bombX = mx(452);

  // Top corner PHOTO & PAUSE buttons
  const mkTouchBtn = (cx, cy, r, cls, lbl, action) => {
    const g = mkSvg(doc, 'g', { class: 'cad-touch-btn', 'data-action': action });
    g.appendChild(mkSvg(doc, 'circle', { cx, cy, r, class: cls }));
    g.appendChild(mkSvg(doc, 'text', { x: cx, y: cy + 3, 'text-anchor': 'middle', class: 'cad-key-txt' }, lbl));
    svg.appendChild(g);
  };
  const mkTouchPill = (cx, cy, w, h, cls, lbl, action) => {
    const g = mkSvg(doc, 'g', { class: 'cad-touch-btn', 'data-action': action });
    g.appendChild(mkSvg(doc, 'rect', { x: cx - w / 2, y: cy - h / 2, width: w, height: h, rx: 5, class: cls }));
    g.appendChild(mkSvg(doc, 'text', { x: cx, y: cy + 3, 'text-anchor': 'middle', class: 'cad-key-txt' }, lbl));
    svg.appendChild(g);
  };

  // Virtual thumbstick
  const stGrp = mkSvg(doc, 'g', { class: 'cad-touch-btn', 'data-action': 'steer' });
  stGrp.appendChild(mkSvg(doc, 'circle', { cx: stickX, cy: 112, r: 28, class: 'pad-well' }));
  stGrp.appendChild(mkSvg(doc, 'circle', { cx: stickX, cy: 112, r: 14, class: 'pad-stick' }));
  stGrp.appendChild(
    mkSvg(doc, 'text', { x: stickX, y: 115, 'text-anchor': 'middle', class: 'cad-key-txt' }, 'STK')
  );
  svg.appendChild(stGrp);

  // Bank L / R pills under stick
  mkTouchPill(bankLX, 158, 44, 18, 'pad-bumper', '◀ BNK', 'roll');
  mkTouchPill(bankRX, 158, 44, 18, 'pad-bumper', 'BNK ▶', 'roll');

  // Action cluster (FIRE, BOOST, BRAKE, BOMB)
  mkTouchBtn(fireX, 134, 24, 'pad-face pad-face-cy', autoFire ? 'LOCK' : 'FIRE', 'fire');
  mkTouchBtn(boostX, 102, 16, 'pad-trig', 'BST', 'boost');
  mkTouchBtn(brakeX, 148, 16, 'pad-face pad-face-amber', 'BRK', 'brake');
  mkTouchBtn(bombX, 86, 16, 'pad-face pad-face-amber', 'BMB', 'nova');

  // Top utility pills
  mkTouchPill(436, 48, 42, 16, 'pad-meta', 'PHOTO', 'photo');
  mkTouchPill(482, 48, 24, 16, 'pad-meta', 'II', 'pause');

  // Callout lines (left & right outer margins)
  const leftSide = leftHanded ? 'actions' : 'stick';
  /** @type {ReadonlyArray<[string, number, number, string, string, string, string, string]>} */
  const callouts =
    leftSide === 'stick'
      ? [
          ['M154 62 H234 V84', 146, 62, 'end', 'VIRTUAL STICK', 'Drag thumb to steer', 'pad-k-cy', 'steer'],
          ['M154 158 H182', 146, 158, 'end', 'BANK ◀ ▶ / ×2', 'Hold bank · 2× Barrel Roll', 'pad-k-amber', 'roll'],
          ['M526 48 H494', 534, 48, 'start', 'PHOTO / II PAUSE', 'Orbit drag · Pause Menu', '', 'pause'],
          ['M526 86 H468', 534, 86, 'start', 'NOVA BOMB', 'Screen-clearing blast', 'pad-k-amber', 'nova'],
          [
            'M526 134 H476',
            534,
            134,
            'start',
            autoFire ? 'AUTO / HOLD LOCK' : 'FIRE / HOLD LOCK',
            'Lasers & Homing',
            'pad-k-cy',
            'fire',
          ],
          [
            'M526 168 H404 V164',
            534,
            168,
            'start',
            'BOOST / BRAKE',
            'Speed surge & air brake',
            'pad-k-amber',
            'boost',
          ],
        ]
      : [
          ['M154 86 H212', 146, 86, 'end', 'NOVA BOMB', 'Screen-clearing blast', 'pad-k-amber', 'nova'],
          [
            'M154 134 H204',
            146,
            134,
            'end',
            autoFire ? 'AUTO / HOLD LOCK' : 'FIRE / HOLD LOCK',
            'Lasers & Homing',
            'pad-k-cy',
            'fire',
          ],
          [
            'M154 168 H276 V164',
            146,
            168,
            'end',
            'BOOST / BRAKE',
            'Speed surge & air brake',
            'pad-k-amber',
            'boost',
          ],
          ['M526 48 H494', 534, 48, 'start', 'PHOTO / II PAUSE', 'Orbit drag · Pause Menu', '', 'pause'],
          ['M526 112 H474', 534, 112, 'start', 'VIRTUAL STICK', 'Left-handed mirrored', 'pad-k-cy', 'steer'],
          [
            'M526 158 H498',
            534,
            158,
            'start',
            'BANK ◀ ▶ / ×2',
            'Hold bank · 2× Barrel Roll',
            'pad-k-amber',
            'roll',
          ],
        ];
  for (const [d, x, y, anchor, keyTxt, actTxt, cls, action] of callouts) {
    const grp = mkSvg(doc, 'g', { class: 'cad-callout', 'data-action': action });
    grp.appendChild(mkSvg(doc, 'path', { d, class: 'pad-leader' }));
    grp.appendChild(mkSvg(doc, 'text', { x, y, 'text-anchor': anchor, class: `pad-k ${cls}`.trim() }, keyTxt));
    grp.appendChild(mkSvg(doc, 'text', { x, y: y + 11, 'text-anchor': anchor, class: 'pad-act' }, actTxt));
    svg.appendChild(grp);
  }
}

/* ───────────────────────────────────────────────────────────────────────────
 * Uniform 8-row Maneuver Legend Specs (constant height across all 3 tabs)
 * ─────────────────────────────────────────────────────────────────────────── */

/**
 * Returns the 8-row maneuver specification table for a showcase tab (`'keyboard' | 'gamepad' | 'touch'`).
 * @param {'keyboard'|'gamepad'|'touch'|string} tab Active controls tab.
 * @param {object} [ctx={}] Layout, bindings, gamepad, and touch settings context.
 * @returns {Array<{ action: string, title: string, keys: string[], detail: string }>}
 */
export function buildManeuverSpecs(tab, ctx = {}) {
  const b = { ...DEFAULT_KEY_BINDINGS, ...(ctx.keyBindings || {}) };
  const isAz = Boolean(ctx.isAzerty);
  const f = (code) => formatKeyCode(code, isAz);

  if (tab === 'gamepad') {
    const g = getGamepadGlyphs(ctx.gamepadFamily || 'xbox');
    const dz = Math.round((ctx.stickDeadzone ?? 0.18) * 100);
    return [
      {
        action: 'steer',
        title: 'FLIGHT STEER',
        keys: ['L-STICK', 'D-PAD'],
        detail: `Deadzone ${dz}% · analog pitch & yaw`,
      },
      { action: 'fire', title: 'TWIN LASERS', keys: [g.fire], detail: 'Rapid laser volley · menu confirm' },
      { action: 'lock', title: 'HOMING LOCK', keys: [g.lock], detail: 'Hold to lock target, release to fire' },
      {
        action: 'roll',
        title: 'BANK / BARREL ROLL',
        keys: [g.lb, g.rb, '×2'],
        detail: 'Hold to bank · double-tap deflects',
      },
      { action: 'boost', title: 'BOOST THRUSTERS', keys: [g.rt], detail: 'Analog surge · drains boost gauge' },
      { action: 'brake', title: 'AIR BRAKE', keys: [g.lt], detail: 'Tighten corridor turns & slow pass' },
      { action: 'nova', title: 'NOVA BOMB', keys: [g.bomb], detail: 'Detonates smart bomb · menu back' },
      {
        action: 'photo',
        title: 'PHOTO / PAUSE',
        keys: [g.select, g.start],
        detail: `Photo Orbit (R-Stick) · Pause (${g.alt} Comms)`,
      },
    ];
  }

  if (tab === 'touch') {
    const side = ctx.touchLeftHanded ? 'RIGHT THUMB' : 'LEFT THUMB';
    const fireKeys = ctx.autoFire ? ['AUTO', 'HOLD FIRE'] : ['FIRE', 'HOLD LOCK'];
    return [
      { action: 'steer', title: 'FLIGHT STEER', keys: [side], detail: 'Floating virtual stick inside steer zone' },
      {
        action: 'fire',
        title: 'TWIN LASERS',
        keys: fireKeys,
        detail: ctx.autoFire ? 'Auto-fire active · hold to charge lock' : 'Tap or hold FIRE button to shoot',
      },
      {
        action: 'lock',
        title: 'HOMING LOCK',
        keys: ['HOLD FIRE'],
        detail: 'Lock reticle onto enemy then release',
      },
      {
        action: 'roll',
        title: 'BANK / BARREL ROLL',
        keys: ['◀ BANK ▶', '×2 / SWIPE'],
        detail: 'Double-tap bank or quick swipe to roll',
      },
      {
        action: 'boost',
        title: 'BOOST THRUSTERS',
        keys: ['BOOST'],
        detail: 'Forward speed burst through tight rings',
      },
      { action: 'brake', title: 'AIR BRAKE', keys: ['BRAKE'], detail: 'Decelerate for precision boss targeting' },
      { action: 'nova', title: 'NOVA BOMB', keys: ['BOMB'], detail: 'Smart bomb shockwave · clears projectiles' },
      {
        action: 'photo',
        title: 'PHOTO / PAUSE',
        keys: ['PHOTO', 'II'],
        detail: '1-finger orbit drag · pinch zoom · pause',
      },
    ];
  }

  const steerKeys = [f(b.steerUp) + f(b.steerLeft) + f(b.steerDown) + f(b.steerRight), 'ARROWS'];
  if (ctx.mouseAim) steerKeys.push('MOUSE');
  return [
    { action: 'steer', title: 'FLIGHT STEER', keys: steerKeys, detail: '4-way flight · press M for Mouse Aim' },
    {
      action: 'fire',
      title: 'TWIN LASERS',
      keys: ['LMB', f(b.fire)],
      detail: 'Primary cannon · click or hold fire',
    },
    {
      action: 'lock',
      title: 'HOMING LOCK',
      keys: ['RMB HOLD', f(b.lock)],
      detail: 'Lock enemy lock-on & launch plasma',
    },
    {
      action: 'roll',
      title: 'BANK / BARREL ROLL',
      keys: [f(b.bankLeft), f(b.bankRight), '×2'],
      detail: 'Hold 90° bank · double-tap deflects lasers',
    },
    {
      action: 'boost',
      title: 'BOOST THRUSTERS',
      keys: [f(b.boost)],
      detail: 'Afterburner surge · consumes thruster bar',
    },
    { action: 'brake', title: 'AIR BRAKE', keys: [f(b.brake)], detail: 'Air-brake deceleration for tight gaps' },
    {
      action: 'nova',
      title: 'NOVA BOMB',
      keys: [f(b.nova), f(b.comms)],
      detail: 'Smart bomb detonation · dismiss comms',
    },
    {
      action: 'photo',
      title: 'PHOTO / PAUSE',
      keys: [f(b.photo), f(b.pause)],
      detail: 'Free camera orbit · tactical pause menu',
    },
  ];
}
