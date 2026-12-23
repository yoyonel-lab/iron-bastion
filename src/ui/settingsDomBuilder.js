// @ts-check
import { ARWING_LIVERIES, SHIP_TACTICAL_SWATCHES } from '../core/arwingLiveries.js';
import { KEY_BINDING_SPECS, formatKeyCode } from '../core/keyboardLayout.js';
import { buildGamepadSvg, renderGamepadCompatGrid } from './controlsDiagrams.js';
import {
  FLIGHT_REF_SPECS,
  LIVERY_SHORT_NAMES,
  SETTINGS_SECTIONS,
  SHIP_COLOR_ZONES,
  SHIP_HSL_SLIDERS,
} from './settingsSchema.js';

const PERCENT_SCALE = 100;

const mk = (doc, tag, cls = '', text = '', attrs = null) => {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, String(v));
  return n;
};

const parseKv = (str) =>
  str
    ? Object.fromEntries(
        str
          .split(';')
          .filter(Boolean)
          .map((p) => {
            const i = p.indexOf('=');
            return i >= 0 ? [p.slice(0, i), p.slice(i + 1)] : [p, true];
          })
      )
    : {};

const mkRow = (doc, title, desc, ctrl, { last = false, forId = null, cls = '', descId = null } = {}) => {
  const row = mk(doc, 'div', `p-row${cls ? ` ${cls}` : ''}${last ? ' p-row-last' : ''}`);
  const pk = mk(doc, 'div', 'p-k');
  pk.appendChild(mk(doc, forId ? 'label' : 'span', 'lbl', title, forId ? { for: forId } : null));
  if (desc) pk.appendChild(mk(doc, 'p', '', desc, descId ? { id: descId } : null));
  row.append(pk, ctrl);
  return row;
};

const mkToggle = (doc, aria, attrs = {}) =>
  mk(doc, 'button', 'toggle on', '', {
    type: 'button',
    role: 'switch',
    'aria-checked': 'true',
    'aria-label': aria,
    ...attrs,
  });

const ROW_RENDERERS = {
  sl(doc, [, slug, title, rng, desc = '', last]) {
    const [min, max, step, value, initLbl] = rng.split(',');
    const id = `set-${slug}`;
    const w = mk(doc, 'div', 'd1-slider', '', { 'data-slider': id });
    for (const c of ['track', 'fill', 'knob']) w.appendChild(mk(doc, 'span', c, '', { 'aria-hidden': 'true' }));
    w.append(
      mk(doc, 'input', '', '', { id, type: 'range', min, max, step, value, 'aria-valuetext': initLbl }),
      mk(doc, 'span', 'pct mono', initLbl, { id: `val-${slug}` })
    );
    return mkRow(doc, title, desc, w, { forId: id, last: last === 'last' });
  },
  sel(doc, [, slug, title, opts, init, last]) {
    const [selVal, initLbl] = init.split(',');
    const id = `set-${slug}`;
    const w = mk(doc, 'div', 'p-ctrl-inline');
    const sel = mk(doc, 'select', 'd1-select', '', { id });
    for (const part of opts.split(';')) {
      const idx = part.indexOf(':');
      const v = part.slice(0, idx);
      const o = mk(doc, 'option', '', part.slice(idx + 1), { value: v });
      if (v === selVal) o.setAttribute('selected', '');
      sel.appendChild(o);
    }
    w.append(sel, mk(doc, 'span', 'mono p-val', initLbl, { id: `val-${slug}` }));
    return mkRow(doc, title, '', w, { forId: id, last: last === 'last' });
  },
  tog(doc, [, title, aria, attrStr, desc = '', extraStr]) {
    const ex = parseKv(extraStr);
    return mkRow(doc, title, desc, mkToggle(doc, aria, parseKv(attrStr)), {
      last: Boolean(ex.last),
      descId: ex.descId || null,
    });
  },
  seg(doc, [, title, aria, items, attrStr, desc = '', extraStr]) {
    const ex = parseKv(extraStr);
    const attrName = ex.attr || 'data-val';
    const btnCls = ex.btnCls || '';
    const g = mk(doc, 'div', 'seg', '', { role: 'group', 'aria-label': aria, ...parseKv(attrStr) });
    for (const raw of items.split(';')) {
      const on = raw.endsWith('*');
      const clean = on ? raw.slice(0, -1) : raw;
      const i = clean.indexOf(':');
      const [val, lbl] = i >= 0 ? [clean.slice(0, i), clean.slice(i + 1)] : [clean, clean];
      const cls = `${btnCls}${on ? (btnCls ? ' active on' : 'on') : ''}`;
      g.appendChild(mk(doc, 'button', cls, lbl, { type: 'button', [attrName]: val }));
    }
    return mkRow(doc, title, desc, g, { cls: ex.cls || '' });
  },
  btns(doc, [, title, desc, btnList, wrapCls]) {
    const btns = btnList.split(';').map((b) => {
      const [id, cls, lbl, tip] = b.split(',');
      return mk(doc, 'button', cls, lbl, { type: 'button', id, title: tip });
    });
    if (wrapCls === 'single') return mkRow(doc, title, desc, btns[0]);
    const w = mk(doc, 'div', wrapCls);
    for (const b of btns) w.appendChild(b);
    return mkRow(doc, title, desc, w);
  },
};

const renderRowStr = (doc, line) => {
  const parts = line.split('|');
  return ROW_RENDERERS[parts[0]](doc, parts);
};

function renderKeyRemap(doc) {
  const card = mk(doc, 'div', 'pause-remap-card', '', {
    id: 'ctrl-key-remap',
    'aria-label': 'Keyboard Remapping',
  });
  const head = mk(doc, 'div', 'pause-guide-head');
  const headRight = mk(doc, 'div', 'p-ctrl-inline');
  headRight.append(
    mk(doc, 'span', 'chip cy', 'QWERTY AUTO', { id: 'ctrl-kbd-layout-chip' }),
    mk(doc, 'button', 'chip bf-chip-btn', 'RESET KEYS', {
      type: 'button',
      id: 'btn-reset-keybindings',
      title: 'Restore default keyboard bindings (preserves AZERTY/QWERTY auto)',
    })
  );
  head.append(mk(doc, 'span', 'lbl small pause-ref-title', 'KEYBOARD BINDINGS (CLICK TO REMAP)'), headRight);
  const conflictBanner = mk(doc, 'div', 'remap-conflict-banner is-hidden', '', {
    id: 'ctrl-remap-conflict',
    role: 'alert',
  });
  const statusHint = mk(doc, 'div', 'remap-status is-hidden', '', {
    id: 'ctrl-remap-status',
    role: 'status',
    'aria-live': 'polite',
  });
  const grid = mk(doc, 'div', 'remap-grid');
  for (const spec of KEY_BINDING_SPECS) {
    const btn = mk(doc, 'button', 'remap-btn', '', {
      type: 'button',
      id: `btn-remap-${spec.action}`,
      'data-remap-action': spec.action,
      'aria-pressed': 'false',
      'aria-label': `${spec.label}: ${formatKeyCode(spec.defaultCode, false)}`,
    });
    btn.append(
      mk(doc, 'span', 'remap-act', spec.label),
      mk(doc, 'kbd', 'remap-kbd', formatKeyCode(spec.defaultCode, false))
    );
    grid.appendChild(btn);
  }
  card.append(head, conflictBanner, statusHint, grid);
  return card;
}

function renderFlightRef(doc) {
  const ref = mk(doc, 'div', 'pause-flight-ref', '', { 'aria-label': 'Flight Controls Reminder' });
  const grid = mk(doc, 'div', 'pause-ref-grid');
  for (const spec of FLIGHT_REF_SPECS) {
    const [k, kbds, id, wide] = spec.split('|');
    const row = mk(doc, 'div', wide ? 'pause-ref-wide' : '');
    const v = mk(doc, 'span', 'v', '', id ? { id } : null);
    for (const t of kbds.split(';')) v.appendChild(mk(doc, 'kbd', '', t));
    row.append(mk(doc, 'span', 'k', k), v);
    grid.appendChild(row);
  }
  ref.append(mk(doc, 'div', 'lbl small pause-ref-title', 'FLIGHT CONTROLS REMINDER'), grid);
  return ref;
}

function renderGamepadGuide(doc) {
  const wrap = mk(doc, 'div', 'pause-gamepad-guide', '', {
    id: 'ctrl-gamepad-guide',
    tabindex: '0',
    'aria-label': 'Gamepad Map and USB Adapters Compatibility',
  });
  const head = mk(doc, 'div', 'pause-guide-head');
  head.append(
    mk(doc, 'span', 'lbl small pause-ref-title', 'GAMEPAD MAP & ADAPTERS (DS2 / DS3 / DS4 / XBOX)'),
    mk(doc, 'span', 'chip amber is-hidden', 'GENERIC ADAPTER DETECTED', {
      id: 'ctrl-gamepad-adapter-hint',
      role: 'status',
    })
  );
  wrap.append(head, buildGamepadSvg(doc), renderGamepadCompatGrid(doc));
  return wrap;
}

function renderLiveries(doc) {
  const lGrid = mk(doc, 'div', 'livery-grid', '', { role: 'group', 'aria-label': 'Arwing Livery Preset' });
  for (const [key, liv] of Object.entries(ARWING_LIVERIES)) {
    const on = key === 'CORNERIA';
    const b = mk(doc, 'button', `livery-btn${on ? ' on' : ''}`, '', {
      type: 'button',
      'data-livery': key,
      'aria-pressed': String(on),
    });
    const sw = mk(doc, 'span', 'livery-swatches', '', { 'aria-hidden': 'true' });
    for (const hex of [liv.shipPrimary, liv.shipSecondary, liv.shipAccent]) {
      sw.appendChild(mk(doc, 'i', '', '', { style: `background: ${hex}` }));
    }
    b.append(sw, mk(doc, 'span', 'livery-name', LIVERY_SHORT_NAMES[key] || liv.label));
    lGrid.appendChild(b);
  }
  return mkRow(
    doc,
    'ARWING LIVERY PRESET',
    'Live paint scheme & material profile — 0 rebuild, instant preview',
    lGrid,
    { cls: 'p-row-col' }
  );
}

function renderShipColorEditor(doc) {
  const editor = mk(doc, 'div', 'ship-hsl-editor is-hidden', '', {
    id: 'ship-hsl-editor',
    role: 'region',
    'aria-label': 'HSL Color Editor',
    'aria-hidden': 'true',
  });
  const head = mk(doc, 'div', 'ship-hsl-head');
  head.append(
    mk(doc, 'span', 'ship-hsl-preview', '', { id: 'ship-hsl-preview', 'aria-hidden': 'true' }),
    mk(doc, 'span', 'ship-hsl-zone lbl small', 'PRIMARY HULL', { id: 'ship-hsl-zone' }),
    mk(doc, 'span', 'ship-hsl-hex mono', '#EEF3FA', { id: 'ship-hsl-hex' }),
    mk(doc, 'button', 'chip bf-chip-btn ship-hsl-close', 'DONE', {
      id: 'btn-ship-hsl-close',
      type: 'button',
      'aria-label': 'Close HSL Color Editor',
    })
  );
  const sliders = mk(doc, 'div', 'ship-hsl-sliders');
  for (const [ch, lbl, min, max, padStep, unit] of SHIP_HSL_SLIDERS) {
    const id = `set-ship-hsl-${ch}`;
    const row = mk(doc, 'div', 'ship-hsl-row');
    const slider = mk(doc, 'div', `d1-slider ship-hsl-slider ship-hsl-${ch}`, '', { 'data-slider': id });
    for (const c of ['track', 'fill', 'knob'])
      slider.appendChild(mk(doc, 'span', c, '', { 'aria-hidden': 'true' }));
    slider.append(
      mk(doc, 'input', '', '', {
        id,
        type: 'range',
        min,
        max,
        step: '1',
        value: '0',
        'data-pad-step': padStep,
        'data-hsl-ch': ch,
        'aria-label': lbl,
        'aria-valuetext': `0${unit}`,
      }),
      mk(doc, 'span', 'pct mono', `0${unit}`, { id: `val-ship-hsl-${ch}` })
    );
    row.append(mk(doc, 'label', 'ship-hsl-lbl lbl small', lbl, { for: id }), slider);
    sliders.appendChild(row);
  }
  const swatches = mk(doc, 'div', 'ship-hsl-swatches', '', {
    role: 'group',
    'aria-label': 'Tactical Paint Swatches',
  });
  for (const [hex, name] of SHIP_TACTICAL_SWATCHES) {
    const upper = hex.toUpperCase();
    swatches.appendChild(
      mk(doc, 'button', 'ship-hsl-swatch', '', {
        type: 'button',
        'data-ship-swatch': hex,
        'aria-label': `${name} (${upper})`,
        'aria-pressed': 'false',
        title: `${name} (${upper})`,
        style: `--swatch: ${hex}`,
      })
    );
  }
  editor.append(head, sliders, swatches);
  return editor;
}

function renderShipColors(doc) {
  const wrap = mk(doc, 'div', 'ship-paint-wrap');
  const cGrid = mk(doc, 'div', 'color-grid');
  for (const [slug, key, lbl, hex] of SHIP_COLOR_ZONES) {
    const id = `set-ship-${slug}`;
    const hexId = `hex-ship-${slug}`;
    const upper = hex.toUpperCase();
    const chip = mk(doc, 'div', 'color-chip');
    const meta = mk(doc, 'span', 'color-meta');
    meta.append(
      mk(doc, 'label', 'color-lbl', lbl, { for: hexId }),
      mk(doc, 'input', 'color-hex color-hex-input mono', '', {
        id: hexId,
        type: 'text',
        'data-ship-hex': key,
        value: upper,
        maxlength: '7',
        spellcheck: 'false',
        autocomplete: 'off',
        'aria-label': `${lbl} hex color`,
        'aria-invalid': 'false',
      }),
      mk(doc, 'span', 'sr-control', upper, { id: `val-ship-${slug}`, 'aria-hidden': 'true' })
    );
    chip.append(
      mk(doc, 'input', '', '', {
        id,
        type: 'color',
        'data-ship-color': key,
        'data-hsl-active': 'false',
        value: hex,
        'aria-label': `${lbl} color picker`,
        'aria-controls': 'ship-hsl-editor',
      }),
      meta
    );
    cGrid.appendChild(chip);
  }
  wrap.append(cGrid, renderShipColorEditor(doc));
  return mkRow(
    doc,
    'CUSTOM PAINT & CANOPY',
    'Pick, use A/Enter for HSL sliders & swatches, or type #RRGGBB — auto-switches to Custom',
    wrap,
    { cls: 'p-row-col', last: true }
  );
}

function renderSpecialItem(doc, item) {
  if (item.details) {
    const d = mk(doc, 'details', 'adv-details');
    const g = mk(doc, 'div', 'adv-grid');
    for (const r of item.rows) g.appendChild(renderRowStr(doc, r));
    d.append(mk(doc, 'summary', 'adv-summary', item.details), g);
    return d;
  }
  if (item.setRow) {
    const row = mk(doc, 'div', 'set-row');
    row.append(
      mk(doc, 'label', 'set-label', item.setRow[0]),
      mkToggle(doc, item.setRow[0], { 'data-setting-bool': item.setRow[1] })
    );
    return row;
  }
  if (item.keyRemap) return renderKeyRemap(doc);
  if (item.flightRef) return renderFlightRef(doc);
  if (item.gamepadGuide) return renderGamepadGuide(doc);
  return item.liveries ? renderLiveries(doc) : renderShipColors(doc);
}

/**
 * Updates a paired input/select value element and its formatted readout label element.
 * @param {string} ctrlId Control element id.
 * @param {string} valId Readout element id.
 * @param {string|number} value Raw control value.
 * @param {string} label Formatted display label (also written to `aria-valuetext` when `isRange` is true).
 * @param {boolean} [isRange=false] Whether the control is a range slider needing `aria-valuetext`.
 * @returns {void}
 */
export function setControlPair(ctrlId, valId, value, label, isRange = false) {
  const ctrl = /** @type {HTMLInputElement|HTMLSelectElement|null} */ (document.getElementById(ctrlId));
  if (ctrl) {
    ctrl.value = String(value);
    if (isRange) ctrl.setAttribute?.('aria-valuetext', String(label));
  }
  const lbl = document.getElementById(valId);
  if (lbl) lbl.textContent = label;
}

/**
 * Resolves the `<label for="...">` text for a settings control, falling back to `fallback`.
 * @param {string} id Target control element id.
 * @param {string} fallback Fallback label string.
 * @returns {string}
 */
export function getControlLabel(id, fallback) {
  const lbl = typeof document.querySelector === 'function' ? document.querySelector(`label[for="${id}"]`) : null;
  return lbl?.textContent?.trim() || fallback;
}

/**
 * Synchronizes CSS `--slider-pct` fill variables across all `.d1-slider` wrappers.
 * @returns {void}
 */
export function syncD1Sliders() {
  for (const wrap of /** @type {Iterable<HTMLElement>} */ (document.querySelectorAll('.d1-slider'))) {
    const input = /** @type {HTMLInputElement|null} */ (wrap.querySelector('input[type="range"]'));
    if (!input) continue;
    const [min, max, val] = [
      Number.parseFloat(input.min),
      Number.parseFloat(input.max),
      Number.parseFloat(input.value),
    ];
    const pct = max > min ? Math.max(0, Math.min(PERCENT_SCALE, ((val - min) / (max - min)) * PERCENT_SCALE)) : 0;
    wrap.style.setProperty('--slider-pct', `${pct.toFixed(1)}%`);
  }
}

/**
 * Populates `[data-settings-mount]` slots in `index.html` in-place via pure DOM nodes.
 * @param {Document} [doc=globalThis.document] DOM document.
 * @returns {number} Number of mounted section slots.
 */
export function mountSettingsDom(doc = globalThis.document) {
  if (!doc?.querySelectorAll || typeof doc.createElement !== 'function') return 0;
  let mounted = 0;
  for (const slot of Array.from(
    /** @type {Iterable<HTMLElement>} */ (doc.querySelectorAll('[data-settings-mount]'))
  )) {
    const items = SETTINGS_SECTIONS[slot.dataset?.settingsMount];
    const parent = slot.parentNode;
    if (!items || !parent) continue;
    for (const item of items)
      parent.insertBefore(typeof item === 'string' ? renderRowStr(doc, item) : renderSpecialItem(doc, item), slot);
    parent.removeChild(slot);
    mounted++;
  }
  return mounted;
}
