// @ts-check
import { createLiveAnnouncer } from './a11yAnnouncer.js';

/** Minimum replay playback multiplier (`0.25x`). */
export const REPLAY_SPEED_MIN = 0.25;
/** Maximum replay playback multiplier (`4x`). */
export const REPLAY_SPEED_MAX = 4;
/** Replay speed fine-tuning step (`0.05x`). */
export const REPLAY_SPEED_STEP = 0.05;
/** Quick speed preset multipliers. */
export const REPLAY_SPEED_PRESETS = Object.freeze([0.25, 0.5, 1, 1.5, 2, 4]);

/** Minimum replay deck background opacity (`0`). */
export const REPLAY_OPACITY_MIN = 0;
/** Maximum replay deck background opacity (`0.95`). */
export const REPLAY_OPACITY_MAX = 0.95;
/** Replay background opacity fine-tuning step (`0.05`). */
export const REPLAY_OPACITY_STEP = 0.05;
/** Quick replay opacity preset chips. */
export const REPLAY_OPACITY_PRESETS = Object.freeze([
  Object.freeze({ value: 0.1, label: '10%', caption: 'Clear' }),
  Object.freeze({ value: 0.2, label: '20%', caption: 'Glass' }),
  Object.freeze({ value: 0.45, label: '45%', caption: 'Mid' }),
  Object.freeze({ value: 0.8, label: '80%', caption: 'Solid' }),
]);

const snap20 = (raw, min, max, fb) => {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(Math.max(min, Math.min(max, n)) * 20) / 20 : fb;
};
/**
 * Clamps and quantizes replay playback speed to `0.05` increments within `[0.25, 4]`.
 * @param {unknown} raw Raw speed value.
 * @returns {number}
 */
export const clampReplaySpeed = (raw) => snap20(raw, REPLAY_SPEED_MIN, REPLAY_SPEED_MAX, 1);
/**
 * Clamps and quantizes replay deck background opacity to `0.05` increments within `[0, 0.95]`.
 * @param {unknown} raw Raw opacity value.
 * @param {number} [fallback=0.25] Fallback opacity when `raw` is non-finite.
 * @returns {number}
 */
export const clampReplayOpacity = (raw, fallback = 0.25) =>
  snap20(raw, REPLAY_OPACITY_MIN, REPLAY_OPACITY_MAX, fallback);
/**
 * Formats speed readout with two decimals (e.g. `'1.00x'`).
 * @param {number} speed Speed multiplier.
 * @returns {string}
 */
export const formatReplaySpeedReadout = (speed) => `${clampReplaySpeed(speed).toFixed(2)}x`;
/**
 * Formats compact replay speed pill badge (e.g. `'1x'`, `'1.5x'`, `'0.25x'`).
 * @param {number} speed Speed multiplier.
 * @returns {string}
 */
export const formatReplaySpeedBadge = (speed) =>
  `${clampReplaySpeed(speed)
    .toFixed(2)
    .replace(/\.?0+$/, '')}x`;
/**
 * Formats main menu row summary (`'Normal'` near `1x`, otherwise compact speed badge).
 * @param {number} speed Speed multiplier.
 * @returns {string}
 */
export const formatReplaySpeedSummary = (speed) =>
  Math.abs(clampReplaySpeed(speed) - 1) < 0.005 ? 'Normal' : formatReplaySpeedBadge(speed);

const mk = (doc, tag, id, classes = [], text = '') => {
  const n = doc.createElement(tag);
  if (id) n.id = id;
  if (classes.length) n.classList?.add?.(...classes);
  if (text) n.textContent = text;
  return n;
};

const mkBtn = (doc, id, classes, text, aria, onClick) => {
  const b = mk(doc, 'button', id, classes, text);
  b.type = 'button';
  if (aria) b.setAttribute?.('aria-label', aria);
  b.addEventListener('click', () => {
    b.blur?.();
    onClick();
  });
  return b;
};

function createFinePane(
  doc,
  {
    id,
    backId,
    title,
    readoutId,
    initReadout,
    decId,
    incId,
    sliderId,
    min,
    max,
    step,
    aria,
    presets,
    dataKey,
    titlePrefix,
    getVal,
    onChange,
    clampFn,
    onBack,
  }
) {
  const pane = mk(doc, 'div', id, ['replay-settings-pane', 'is-hidden']);
  const hdr = mkBtn(doc, backId, ['replay-sub-hdr'], '', `Back from ${title}`, onBack);
  hdr.appendChild(mk(doc, 'span', '', ['replay-sub-back-ico'], '‹'));
  hdr.appendChild(mk(doc, 'span', '', [], title));
  const readout = mk(doc, 'div', readoutId, ['replay-fine-readout'], initReadout);

  const row = mk(doc, 'div', '', ['replay-fine-row']);
  const dec = mkBtn(doc, decId, ['replay-step-btn'], '−', `Decrease ${aria}`, () =>
    onChange(clampFn(getVal() - step))
  );
  const slider = mk(doc, sliderId ? 'input' : 'input', sliderId, ['replay-fine-slider']);
  Object.assign(slider, { type: 'range', min: String(min), max: String(max), step: String(step) });
  slider.setAttribute?.('aria-label', aria);
  slider.setAttribute?.('aria-valuetext', initReadout);
  slider.addEventListener('input', () => onChange(clampFn(Number.parseFloat(slider.value))));
  const inc = mkBtn(doc, incId, ['replay-step-btn'], '+', `Increase ${aria}`, () =>
    onChange(clampFn(getVal() + step))
  );
  for (const c of [dec, slider, inc]) row.appendChild(c);

  const pillsRow = mk(doc, 'div', '', ['replay-preset-pills']);
  const btns = presets.map(({ value, label, caption, titleVal }) => {
    const wrap = mk(doc, 'div', '', ['replay-pill-col']);
    const b = mkBtn(doc, '', ['replay-pill'], label, `${titlePrefix} ${titleVal}`, () => onChange(value));
    b.dataset[dataKey] = String(value);
    b.title = `${titlePrefix} ${titleVal}`;
    wrap.appendChild(b);
    if (caption) wrap.appendChild(mk(doc, 'span', '', ['replay-pill-cap'], caption));
    pillsRow.appendChild(wrap);
    return b;
  });

  for (const c of [hdr, readout, row, pillsRow]) pane.appendChild(c);
  return { pane, hdr, readout, dec, slider, inc, btns, step, getVal, clampFn, onChange };
}

function makeMainRow(doc, { id, label, valId, onClick }) {
  const btn = mkBtn(doc, id, ['replay-menu-row'], '', '', onClick);
  btn.setAttribute?.('role', 'menuitem');
  const vWrap = mk(doc, 'span', '', ['replay-menu-v']);
  const valEl = mk(doc, 'span', valId);
  vWrap.appendChild(valEl);
  vWrap.appendChild(mk(doc, 'span', '', ['replay-menu-chev'], '›'));
  btn.appendChild(mk(doc, 'span', '', ['replay-menu-k'], label));
  btn.appendChild(vWrap);
  return { btn, valEl };
}

/**
 * YouTube-inspired floating Settings Popover mounted inside `#replay-playback-bar`.
 * @param {object} opts Popover callbacks and host.
 * @param {Document} [opts.doc=globalThis.document] DOM document.
 * @param {() => number} [opts.getSpeed] Speed getter.
 * @param {(speed: number) => void} [opts.onSpeedChange] Speed change handler.
 * @param {() => number} [opts.getOpacity] Opacity getter.
 * @param {(opacity: number) => void} [opts.onOpacityChange] Opacity change handler.
 * @param {(isOpen: boolean) => void} [opts.onOpenChange] Open-state listener.
 * @returns {object} Replay settings popover API.
 */
export function createReplaySettingsMenu({
  doc = globalThis.document,
  getSpeed = () => 1,
  onSpeedChange = (_v) => {},
  getOpacity = () => 0.25,
  onOpacityChange = (_v) => {},
  onOpenChange = (_isOpen) => {},
}) {
  let open = false,
    view = 'main',
    lastSpd = Number.NaN,
    lastOp = Number.NaN;

  const popover = mk(doc, 'div', 'replay-settings-popover', ['replay-settings-popover', 'is-hidden']);
  popover.setAttribute?.('role', 'menu');
  popover.setAttribute?.('aria-label', 'Replay Player Settings');
  const announcer = createLiveAnnouncer(doc, { id: 'replay-live-announcer', host: popover });

  const mainPane = mk(doc, 'div', 'replay-settings-main', ['replay-settings-pane']);
  const speedRow = makeMainRow(doc, {
    id: 'replay-menu-speed',
    label: 'Playback speed',
    valId: 'replay-menu-speed-val',
    onClick: () => setView('speed'),
  });
  const opacityRow = makeMainRow(doc, {
    id: 'replay-menu-opacity',
    label: 'Background opacity',
    valId: 'replay-menu-opacity-val',
    onClick: () => setView('opacity'),
  });
  mainPane.appendChild(speedRow.btn);
  mainPane.appendChild(opacityRow.btn);

  const speedPane = createFinePane(doc, {
    id: 'replay-settings-speed',
    backId: 'replay-speed-back',
    title: 'Playback speed',
    readoutId: 'replay-speed-readout',
    initReadout: '1.00x',
    decId: 'replay-speed-dec',
    incId: 'replay-speed-inc',
    sliderId: 'replay-speed-slider',
    min: REPLAY_SPEED_MIN,
    max: REPLAY_SPEED_MAX,
    step: REPLAY_SPEED_STEP,
    aria: 'playback speed',
    presets: REPLAY_SPEED_PRESETS.map((s) => ({
      value: s,
      label: s === 1 ? '1.0' : String(s),
      caption: s === 1 ? 'Normal' : '',
      titleVal: `${s}x`,
    })),
    dataKey: 'speed',
    titlePrefix: 'Playback speed',
    getVal: getSpeed,
    onChange: (v) => {
      onSpeedChange(v);
      sync();
      announcer.announce(`Playback speed: ${formatReplaySpeedReadout(v)}`);
    },
    clampFn: clampReplaySpeed,
    onBack: () => setView('main'),
  });
  const opacityPane = createFinePane(doc, {
    id: 'replay-settings-opacity',
    backId: 'replay-opacity-back',
    title: 'Background opacity',
    readoutId: 'replay-opacity-readout',
    initReadout: '25%',
    decId: 'replay-opacity-dec',
    incId: 'replay-opacity-inc',
    sliderId: 'replay-opacity-slider',
    min: REPLAY_OPACITY_MIN,
    max: REPLAY_OPACITY_MAX,
    step: REPLAY_OPACITY_STEP,
    aria: 'replay background opacity',
    presets: REPLAY_OPACITY_PRESETS.map((p) => ({ ...p, titleVal: p.label })),
    dataKey: 'opacity',
    titlePrefix: 'Background opacity',
    getVal: getOpacity,
    onChange: (v) => {
      onOpacityChange(v);
      sync();
      announcer.announce(`Background opacity: ${Math.round(v * 100)}%`);
    },
    clampFn: clampReplayOpacity,
    onBack: () => setView('main'),
  });

  for (const p of [mainPane, speedPane.pane, opacityPane.pane]) popover.appendChild(p);

  const focusSafe = (el) => {
    if (!el) return null;
    el.focus?.();
    el.scrollIntoView?.({ block: 'nearest' });
    return el;
  };
  const getActiveFinePane = () => (view === 'speed' ? speedPane : view === 'opacity' ? opacityPane : null);
  const getPaneRows = () => {
    const p = getActiveFinePane();
    return p ? [[p.hdr], [p.dec, p.slider, p.inc], p.btns] : [[speedRow.btn], [opacityRow.btn]];
  };
  const defaultControlFor = (v, prevView = '') =>
    v === 'speed'
      ? speedPane.slider
      : v === 'opacity'
        ? opacityPane.slider
        : prevView === 'opacity'
          ? opacityRow.btn
          : speedRow.btn;

  function syncVisibility() {
    popover.classList?.toggle?.('is-hidden', !open);
    mainPane.classList?.toggle?.('is-hidden', view !== 'main');
    speedPane.pane.classList?.toggle?.('is-hidden', view !== 'speed');
    opacityPane.pane.classList?.toggle?.('is-hidden', view !== 'opacity');
  }
  function setView(nextView) {
    view = nextView === 'speed' || nextView === 'opacity' ? nextView : 'main';
    syncVisibility();
    sync();
  }
  function openMenu(nextView = 'main', { focus = false } = {}) {
    const prev = open;
    open = true;
    setView(nextView);
    if (focus) focusSafe(defaultControlFor(view));
    if (!prev) onOpenChange(true);
  }
  function closeMenu() {
    if (!open) return false;
    open = false;
    view = 'main';
    syncVisibility();
    onOpenChange(false);
    return true;
  }
  function toggleMenu(nextView = 'main') {
    if (open && view === nextView) return (closeMenu(), false);
    openMenu(nextView);
    return true;
  }
  function handleEscape() {
    if (!open) return false;
    if (view !== 'main') setView('main');
    else closeMenu();
    return true;
  }
  function locateInRows(rows, active) {
    for (let r = 0; r < rows.length; r++) {
      const c = rows[r].indexOf(active);
      if (c !== -1) return { r, c };
    }
    return null;
  }
  function pickVerticalTarget(nextRow, col, pane) {
    if (pane && nextRow.includes(pane.slider)) return pane.slider;
    if (pane && nextRow === pane.btns) return nextRow.find((b) => b.classList?.contains?.('on')) || nextRow[0];
    return nextRow[Math.min(col, nextRow.length - 1)];
  }
  function stepPopoverHorizontal(rows, pos, dx) {
    if (view === 'main') return dx > 0 ? activateGamepad() : false;
    const row = rows[pos.r];
    if (row.length <= 1) return false;
    focusSafe(row[(pos.c + (dx > 0 ? 1 : -1) + row.length) % row.length]);
    return true;
  }
  function navigateGamepad(dx, dy) {
    if (!open) return false;
    const active = doc?.activeElement || null;
    const pane = getActiveFinePane();
    if (pane && active === pane.slider && dx !== 0) {
      pane.onChange(pane.clampFn(pane.getVal() + (dx > 0 ? pane.step : -pane.step)));
      return true;
    }
    const rows = getPaneRows();
    const pos = locateInRows(rows, active);
    if (!pos) return Boolean(focusSafe(defaultControlFor(view)));
    if (dx !== 0) return stepPopoverHorizontal(rows, pos, dx);
    if (dy === 0) return false;
    const nextRow = rows[(pos.r + (dy > 0 ? 1 : -1) + rows.length) % rows.length];
    focusSafe(pickVerticalTarget(nextRow, pos.c, pane));
    return true;
  }
  function activateGamepad() {
    if (!open) return false;
    const active = /** @type {HTMLElement|null} */ (doc?.activeElement || null);
    const flat = getPaneRows().flat();
    if (!active || !flat.includes(active)) return Boolean(focusSafe(defaultControlFor(view)));
    if (active.tagName?.toUpperCase?.() === 'INPUT') return true;
    const prevView = view;
    active.click?.();
    if (open) focusSafe(view === prevView ? active : defaultControlFor(view, prevView));
    return true;
  }
  function backGamepad() {
    if (!open) return false;
    const prevView = view;
    const res = handleEscape();
    if (open) focusSafe(defaultControlFor(view, prevView));
    return res;
  }
  function sync() {
    const spd = clampReplaySpeed(getSpeed());
    const op = clampReplayOpacity(getOpacity());
    if (spd === lastSpd && op === lastOp) return;
    [lastSpd, lastOp] = [spd, op];
    const spdText = formatReplaySpeedReadout(spd);
    const opText = `${Math.round(op * 100)}%`;
    speedRow.valEl.textContent = formatReplaySpeedSummary(spd);
    opacityRow.valEl.textContent = opText;
    speedPane.readout.textContent = spdText;
    speedPane.slider.value = String(spd);
    speedPane.slider.setAttribute?.('aria-valuetext', spdText);
    speedPane.btns.forEach((b, i) => {
      const on = Math.abs(spd - REPLAY_SPEED_PRESETS[i]) < 0.005;
      b.classList?.toggle?.('on', on);
      b.setAttribute?.('aria-pressed', String(on));
    });
    opacityPane.readout.textContent = opText;
    opacityPane.slider.value = String(op);
    opacityPane.slider.setAttribute?.('aria-valuetext', opText);
    opacityPane.btns.forEach((b, i) => {
      const on = Math.abs(op - REPLAY_OPACITY_PRESETS[i].value) < 0.025;
      b.classList?.toggle?.('on', on);
      b.setAttribute?.('aria-pressed', String(on));
    });
  }

  syncVisibility();
  sync();
  return {
    element: popover,
    speedBtns: speedPane.btns,
    opacityBtns: opacityPane.btns,
    isOpen: () => open,
    getView: () => view,
    open: openMenu,
    close: closeMenu,
    toggle: toggleMenu,
    setView,
    handleEscape,
    navigateGamepad,
    activateGamepad,
    backGamepad,
    focusDefault: () => focusSafe(defaultControlFor(view)),
    sync,
  };
}
