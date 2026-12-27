// @ts-check
/** Pure 100% keyboard & gamepad navigation helpers for Start Screen, Pause/Settings Modal & Reports. */

/** 2D row layout of Start Screen interactive control IDs for arrow/gamepad navigation. */
export const START_NAV_ROWS = Object.freeze([
  ['bf-bgm-chip', 'bf-sfx-chip', 'bf-settings-chip', 'bf-input-chip'],
  ['btn-play'],
  ['btn-start-level1', 'btn-start-level2', 'btn-start-level3'],
  ['btn-start-boss2', 'btn-start-boss3', 'btn-start-boss'],
  ['btn-watch-last-replay', 'btn-import-replay', 'btn-my-replays', 'bf-controls-showcase'],
]);

/** Flattened tuple of all navigable Start Screen element IDs. */
export const START_ALL_IDS = Object.freeze(START_NAV_ROWS.flat());
const ARROW_CODES = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password']);
const GROUP_SEL =
  '.seg, .p-ctrl-inline, .debug-btn-row, .pause-foot, .livery-grid, .color-grid, .ship-cam-pills, .ship-hsl-swatches';

function isVisibleControl(el) {
  if (!el || el.disabled || el.style?.display === 'none') return false;
  if (
    el.classList?.contains?.('is-hidden') ||
    el.classList?.contains?.('sr-control') ||
    el.closest?.('.is-hidden')
  )
    return false;
  return !(el.closest?.('details:not([open])') && el.tagName?.toUpperCase?.() !== 'SUMMARY');
}

function getDynamicMissionRow(doc) {
  const rowEl = doc?.querySelector?.('.missions-row');
  if (!rowEl?.querySelectorAll) return null;
  const found = [...rowEl.querySelectorAll('button[data-sector]')].filter(isVisibleControl);
  return found.length > 0 ? found : null;
}

function getVisibleStartRows(doc) {
  return START_NAV_ROWS.map((row) => {
    if (row[0] === 'btn-start-level1') {
      const dyn = getDynamicMissionRow(doc);
      if (dyn) return dyn;
    }
    return row.map((id) => doc?.getElementById?.(id)).filter(isVisibleControl);
  }).filter((items) => items.length > 0);
}

/**
 * Returns `true` when `id` belongs to the static Start Screen grid or a dynamic sector card (`btn-start-level<N>`).
 * @param {string|null|undefined} id Element ID.
 * @param {Document|null} [doc] Optional DOM document for verifying dynamic sector buttons.
 * @returns {boolean}
 */
export function isStartControlId(id, doc = null) {
  if (!id) return false;
  if (START_ALL_IDS.includes(id)) return true;
  if (!/^btn-start-level\d+$/.test(id)) return false;
  if (doc && typeof doc.getElementById === 'function') {
    const el = doc.getElementById(id);
    return Boolean(el && (el.dataset?.sector || el.getAttribute?.('data-sector')));
  }
  return true;
}

function locateInGrid(rows, el) {
  for (let r = 0; r < rows.length; r++) {
    const c = rows[r].indexOf(el);
    if (c !== -1) return { r, c };
  }
  return null;
}

function focusControl(el, sound, freq = 660) {
  if (!el) return null;
  el.focus?.();
  el.scrollIntoView?.({ block: 'nearest' });
  sound?.playUiClick?.(freq);
  return el;
}

function stepStartLinear(rows, active, dir, sound) {
  const flat = rows.flat();
  if (flat.length === 0) return null;
  const idx = flat.indexOf(active);
  return focusControl(
    flat[idx === -1 ? (dir > 0 ? 0 : flat.length - 1) : (idx + dir + flat.length) % flat.length],
    sound
  );
}

function stepStartArrow(rows, pos, active, code, sound) {
  if (code === 'ArrowLeft' || code === 'ArrowRight') {
    const row = rows[pos.r];
    if (row.length === 1) return stepStartLinear(rows, active, code === 'ArrowRight' ? 1 : -1, sound);
    return focusControl(row[(pos.c + (code === 'ArrowRight' ? 1 : -1) + row.length) % row.length], sound);
  }
  const curRow = rows[pos.r];
  const nextRow = rows[(pos.r + (code === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length];
  const ratio = curRow.length > 1 ? pos.c / (curRow.length - 1) : 0;
  return focusControl(nextRow[Math.min(nextRow.length - 1, Math.round(ratio * (nextRow.length - 1)))], sound);
}

/**
 * Handles 2D grid navigation (`Tab`, `Home`, `End`, and arrow keys) on the Start Screen.
 * @param {Document} doc DOM document.
 * @param {string} code KeyboardEvent `code`.
 * @param {object} [opts] Navigation options.
 * @param {boolean} [opts.shiftKey=false] Reverse `Tab` direction when true.
 * @param {any} [opts.sound=null] Optional UI sound player exposing `playUiClick`.
 * @returns {HTMLElement|null} Newly focused control, or `null` if key is unhandled/no visible targets.
 */
export function navigateStartGrid(doc, code, { shiftKey = false, sound = null } = {}) {
  const rows = getVisibleStartRows(doc);
  if (rows.length === 0) return null;
  const active = doc?.activeElement || null;
  if (code === 'Tab') return stepStartLinear(rows, active, shiftKey ? -1 : 1, sound);
  if (code === 'Home') return focusControl(rows[0][0], sound);
  if (code === 'End') return focusControl(rows.at(-1).at(-1), sound);
  if (!ARROW_CODES.has(code)) return null;
  const pos = locateInGrid(rows, active);
  if (!pos) {
    const playEl = doc?.getElementById?.('btn-play');
    return focusControl(isVisibleControl(playEl) ? playEl : rows[0][0], sound);
  }
  return stepStartArrow(rows, pos, active, code, sound);
}

/**
 * Collects visible, enabled, non-debug-gated controls inside a modal/drawer container.
 * @param {Element|null|undefined} container Dialog container element.
 * @param {Document} doc DOM document (checks `body.debug-unlocked`).
 * @returns {HTMLElement[]}
 */
export function getVisibleDialogControls(container, doc) {
  if (!container?.querySelectorAll) return [];
  const unlocked = Boolean(doc?.body?.classList?.contains?.('debug-unlocked'));
  return /** @type {HTMLElement[]} */ (
    [...container.querySelectorAll('button, input, select, summary, [tabindex]:not([tabindex="-1"])')].filter(
      (el) => isVisibleControl(el) && (unlocked || !el.closest?.('.debug-only'))
    )
  );
}

const resolveRowGroup = (el) =>
  el.classList?.contains?.('pause-tab')
    ? el.closest?.('.pause-tabs') || el
    : el.closest?.('.ship-cam-pills') ||
      el.closest?.('.ship-hsl-head') ||
      el.closest?.('.ship-hsl-row') ||
      el.closest?.('.ship-hsl-swatches') ||
      el.closest?.('.color-grid') ||
      el.closest?.('.p-row') ||
      el.closest?.('.pause-foot') ||
      el.closest?.('.debug-btn-row') ||
      el.closest?.('summary') ||
      el;

function buildDialogRows(controls) {
  const rows = [],
    seen = new Map();
  for (let i = 0; i < controls.length; i++) {
    const el = controls[i];
    const key = resolveRowGroup(el);
    let bucket = seen.get(key);
    if (!bucket) {
      bucket = [];
      seen.set(key, bucket);
      rows.push(bucket);
    }
    bucket.push(el);
  }
  return rows;
}

function pickRowTarget(row, colRatio) {
  const pool = row.some((el) => !isTextInput(el)) ? row.filter((el) => !isTextInput(el)) : row;
  if (pool.length === 1) return pool[0];
  return (
    pool.find(
      (el) =>
        el.classList?.contains?.('on') ||
        el.getAttribute?.('aria-selected') === 'true' ||
        el.dataset?.hslActive === 'true'
    ) || pool[Math.min(pool.length - 1, Math.round(colRatio * (pool.length - 1)))]
  );
}

const isRangeOrSelect = (el) => {
  const tag = el?.tagName?.toUpperCase?.();
  return tag === 'SELECT' || (tag === 'INPUT' && el.type === 'range');
};

const isTextInput = (el) => {
  const tag = el?.tagName?.toUpperCase?.();
  return tag === 'INPUT' && TEXT_INPUT_TYPES.has(String(el.type || 'text').toLowerCase());
};

function resolveHorizontalSiblings(groupItems, active, fromGamepad) {
  const nonText = groupItems.filter((el) => !isTextInput(el));
  if (!isTextInput(active)) return nonText.length > 0 ? nonText : groupItems;
  return fromGamepad ? groupItems : [];
}

function handleDialogHorizontal(e, active, controls, cycleTab, sound, { fromGamepad = false } = {}) {
  const dir = e.code === 'ArrowRight' ? 1 : -1;
  if (active?.classList?.contains?.('pause-tab')) {
    e.preventDefault();
    cycleTab(dir);
    sound?.playUiClick?.(820);
    return true;
  }
  if (isRangeOrSelect(active) || (isTextInput(active) && !fromGamepad)) return false;
  const group = active?.closest?.(GROUP_SEL);
  if (!group) return false;
  const groupItems = controls.filter((el) => el.closest?.(GROUP_SEL) === group);
  const siblings = resolveHorizontalSiblings(groupItems, active, fromGamepad);
  const idx = siblings.length > 1 ? siblings.indexOf(active) : -1;
  if (idx === -1) return false;
  let next = siblings[(idx + dir + siblings.length) % siblings.length];
  if (fromGamepad && isTextInput(next)) {
    const nonText = siblings.filter((el) => !isTextInput(el));
    if (nonText.length > 0) next = nonText[0];
  }
  e.preventDefault();
  focusControl(next, sound);
  return true;
}

function handleDialogVertical(e, active, controls, sound) {
  if (active?.tagName?.toUpperCase?.() === 'SELECT') return false;
  const rows = buildDialogRows(controls);
  if (rows.length === 0) return false;
  const pos = locateInGrid(rows, active);
  e.preventDefault();
  if (!pos) return Boolean(focusControl(rows[0][0], sound));
  const nextRow = rows[(pos.r + (e.code === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length];
  const curRow = rows[pos.r];
  focusControl(pickRowTarget(nextRow, curRow.length > 1 ? pos.c / (curRow.length - 1) : 0), sound);
  return true;
}

function handleDialogTabTrap(e, active, controls, sound) {
  const target = e.shiftKey
    ? active === controls[0] || !controls.includes(active)
      ? controls.at(-1)
      : null
    : active === controls.at(-1) || !controls.includes(active)
      ? controls[0]
      : null;
  if (!target) return false;
  e.preventDefault();
  focusControl(target, sound);
  return true;
}

function resolveTabCycleDir(code, active, isAbortConfirming) {
  if (isTextInput(active)) return 0;
  if (code === 'PageDown' || code === 'BracketRight' || (code === 'KeyE' && !isRangeOrSelect(active))) return 1;
  if (
    code === 'PageUp' ||
    code === 'BracketLeft' ||
    (code === 'KeyQ' && !isAbortConfirming && !isRangeOrSelect(active))
  )
    return -1;
  return 0;
}

/**
 * Handles keyboard navigation (`Tab` trap, `Q`/`E`/`PageUp`/`PageDown`/`[`/`]`, Arrows, `Home`/`End`) inside the Pause/Settings modal.
 * @param {KeyboardEvent} e Keydown event.
 * @param {object} opts Navigation context.
 * @param {Element|null|undefined} opts.container Modal root container.
 * @param {Document} opts.doc DOM document.
 * @param {(dir: number) => void} opts.cycleTab Callback to cycle modal tabs.
 * @param {boolean} [opts.isAbortConfirming=false] Preserves `Q` key for abort confirmation when true.
 * @param {any} [opts.sound=null] Optional UI audio feedback provider.
 * @returns {boolean} `true` if key was consumed.
 */
export function navigateDialogKey(e, { container, doc, cycleTab, isAbortConfirming = false, sound = null }) {
  const controls = getVisibleDialogControls(container, doc);
  if (controls.length === 0) return false;
  const active = doc?.activeElement || null;
  if (e.code === 'Tab') return handleDialogTabTrap(e, active, controls, sound);
  const tabDir = resolveTabCycleDir(e.code, active, isAbortConfirming);
  if (tabDir !== 0) {
    e.preventDefault();
    cycleTab(tabDir);
    sound?.playUiClick?.(820);
    return true;
  }
  if (e.code === 'ArrowLeft' || e.code === 'ArrowRight')
    return handleDialogHorizontal(e, active, controls, cycleTab, sound);
  if (e.code === 'ArrowUp' || e.code === 'ArrowDown') return handleDialogVertical(e, active, controls, sound);
  if ((e.code === 'Home' || e.code === 'End') && !isRangeOrSelect(active) && !isTextInput(active)) {
    e.preventDefault();
    focusControl(e.code === 'Home' ? controls[0] : controls.at(-1), sound);
    return true;
  }
  return false;
}

function dispatchControlEvent(el, type) {
  if (typeof el?.dispatchEvent !== 'function') return;
  el.dispatchEvent(typeof Event === 'function' ? new Event(type, { bubbles: true }) : { type, target: el });
}

function adjustRangeSlider(el, dir, sound) {
  const min = Number.parseFloat(el.min),
    max = Number.parseFloat(el.max),
    stepRaw = Number.parseFloat(el.dataset?.padStep || el.step),
    cur = Number.parseFloat(el.value);
  const lo = Number.isFinite(min) ? min : 0;
  const hi = Number.isFinite(max) ? max : 100;
  const step = Number.isFinite(stepRaw) && stepRaw > 0 ? stepRaw : (hi - lo) / 20 || 1;
  const next = Math.max(lo, Math.min(hi, (Number.isFinite(cur) ? cur : lo) + dir * step));
  const stepStr = String(step);
  const decimals = stepStr.includes('.') ? stepStr.split('.')[1].length : 0;
  const nextStr = decimals > 0 ? next.toFixed(decimals) : String(Math.round(next));
  if (String(el.value) === nextStr) return true;
  el.value = nextStr;
  dispatchControlEvent(el, 'input');
  sound?.playUiClick?.(dir > 0 ? 740 : 620);
  return true;
}

function adjustSelectControl(el, dir, sound) {
  const len = el.options?.length || 0;
  if (len === 0) return false;
  const nextIdx =
    ((Number.isInteger(el.selectedIndex) && el.selectedIndex >= 0 ? el.selectedIndex : 0) + dir + len) % len;
  el.selectedIndex = nextIdx;
  if (el.options[nextIdx]?.value !== undefined) el.value = el.options[nextIdx].value;
  dispatchControlEvent(el, 'change');
  sound?.playUiClick?.(720);
  return true;
}

/**
 * Nudges a focused `<input type="range">` or `<select>` control horizontally by `dir` (`-1` | `+1`).
 * @param {Element|null|undefined} el Focused dialog control.
 * @param {number} dir Step direction (`-1` or `+1`).
 * @param {any} [sound=null] Optional UI audio feedback provider.
 * @returns {boolean} `true` if adjusted.
 */
export function adjustDialogControl(el, dir, sound = null) {
  if (!el || !dir) return false;
  const tag = el.tagName?.toUpperCase?.();
  if (tag === 'INPUT' && /** @type {HTMLInputElement} */ (el).type === 'range')
    return adjustRangeSlider(el, dir, sound);
  return tag === 'SELECT' ? adjustSelectControl(el, dir, sound) : false;
}

/**
 * Activates a focused dialog control (cycles `<select>`, toggles `<details>`, or clicks button).
 * @param {Element|null|undefined} el Focused dialog control.
 * @param {any} [sound=null] Optional UI audio feedback provider.
 * @returns {boolean} `true` if activated.
 */
export function activateDialogControl(el, sound = null) {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase?.();
  if (tag === 'SELECT') return adjustSelectControl(el, 1, sound);
  if (tag === 'SUMMARY') {
    const details = /** @type {HTMLDetailsElement|null} */ (el.closest?.('details') || el.parentElement);
    if (details && typeof details.open === 'boolean') {
      details.open = !details.open;
      sound?.playUiClick?.(760);
      return true;
    }
  }
  if (typeof (/** @type {HTMLElement} */ (el).click) === 'function') {
    /** @type {HTMLElement} */ (el).click();
    sound?.playUiClick?.(780);
    return true;
  }
  return false;
}

function stepSelectRowVertical(dirY, active, controls, sound) {
  const rows = buildDialogRows(controls);
  const pos = locateInGrid(rows, active);
  focusControl(pickRowTarget(rows[pos ? (pos.r + (dirY > 0 ? 1 : -1) + rows.length) % rows.length : 0], 0), sound);
  return true;
}

/**
 * Drives 2D gamepad D-pad/stick navigation and range/select adjustments inside the Pause/Settings modal.
 * @param {number} dirX Horizontal step (`-1`, `0`, `+1`).
 * @param {number} dirY Vertical step (`-1`, `0`, `+1`).
 * @param {object} opts Navigation context.
 * @param {Element|null|undefined} opts.container Modal root container.
 * @param {Document} opts.doc DOM document.
 * @param {(dir: number) => void} opts.cycleTab Callback to cycle modal tabs.
 * @param {any} [opts.sound=null] Optional UI audio feedback provider.
 * @returns {boolean} `true` if gamepad step moved focus or adjusted a control.
 */
export function stepDialogGamepad(dirX, dirY, { container, doc, cycleTab, sound = null }) {
  const controls = getVisibleDialogControls(container, doc);
  if (controls.length === 0) return false;
  const active = doc?.activeElement || null;
  if (dirX !== 0) {
    if (adjustDialogControl(active, dirX, sound)) return true;
    const hEv = { code: dirX > 0 ? 'ArrowRight' : 'ArrowLeft', preventDefault() {} };
    if (handleDialogHorizontal(hEv, active, controls, cycleTab, sound, { fromGamepad: true })) return true;
  }
  if (dirY === 0) return false;
  if (active?.tagName?.toUpperCase?.() === 'SELECT') return stepSelectRowVertical(dirY, active, controls, sound);
  const vEv = { code: dirY > 0 ? 'ArrowDown' : 'ArrowUp', preventDefault() {} };
  return handleDialogVertical(vEv, active, controls, sound);
}
