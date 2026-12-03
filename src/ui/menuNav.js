/**
 * Pure 100% keyboard navigation helpers for Start Screen, Pause/Settings Modal,
 * and Mission Report screens (2D spatial grid, row-by-row modal navigation,
 * horizontal segmented groups, tab cycling, focus trapping, and smooth scroll).
 */

export const START_NAV_ROWS = Object.freeze([
  ['bf-bgm-chip', 'bf-sfx-chip', 'bf-settings-chip', 'bf-input-chip'],
  ['btn-play'],
  ['btn-start-level1', 'btn-start-level2', 'btn-start-level3'],
  ['btn-start-boss2', 'btn-start-boss3', 'btn-start-boss'],
  ['btn-watch-last-replay', 'btn-import-replay', 'btn-my-replays'],
]);

export const START_ALL_IDS = Object.freeze(START_NAV_ROWS.flat());

function isVisibleControl(el) {
  if (!el || el.disabled || el.style?.display === 'none') return false;
  if (el.classList?.contains?.('is-hidden') || el.classList?.contains?.('sr-control')) return false;
  if (el.closest?.('.is-hidden')) return false;
  const details = el.closest?.('details:not([open])');
  if (details && el.tagName?.toUpperCase?.() !== 'SUMMARY') return false;
  return true;
}

function getVisibleStartRows(doc) {
  const rows = [];
  for (let r = 0; r < START_NAV_ROWS.length; r++) {
    const items = [];
    for (let c = 0; c < START_NAV_ROWS[r].length; c++) {
      const el = doc?.getElementById?.(START_NAV_ROWS[r][c]);
      if (isVisibleControl(el)) items.push(el);
    }
    if (items.length > 0) rows.push(items);
  }
  return rows;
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
  const next = idx === -1 ? (dir > 0 ? 0 : flat.length - 1) : (idx + dir + flat.length) % flat.length;
  return focusControl(flat[next], sound);
}

const ARROW_CODES = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

function stepStartArrow(rows, pos, active, code, sound) {
  if (code === 'ArrowLeft' || code === 'ArrowRight') {
    const row = rows[pos.r];
    if (row.length === 1) return stepStartLinear(rows, active, code === 'ArrowRight' ? 1 : -1, sound);
    const nextCol = (pos.c + (code === 'ArrowRight' ? 1 : -1) + row.length) % row.length;
    return focusControl(row[nextCol], sound);
  }
  const nextRowIdx = (pos.r + (code === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
  const curRow = rows[pos.r];
  const nextRow = rows[nextRowIdx];
  const ratio = curRow.length > 1 ? pos.c / (curRow.length - 1) : 0;
  const mappedCol = Math.min(nextRow.length - 1, Math.round(ratio * (nextRow.length - 1)));
  return focusControl(nextRow[mappedCol], sound);
}

/**
 * Navigates the Screen 01 Briefing screen with 2D Arrow keys, Tab/Shift+Tab, Home/End.
 * Returns the newly focused element, or null if the key was not a navigation key.
 */
export function navigateStartGrid(doc, code, { shiftKey = false, sound = null } = {}) {
  const rows = getVisibleStartRows(doc);
  if (rows.length === 0) return null;
  const active = doc?.activeElement || null;

  if (code === 'Tab') return stepStartLinear(rows, active, shiftKey ? -1 : 1, sound);
  if (code === 'Home') return focusControl(rows[0][0], sound);
  if (code === 'End') {
    const lastRow = rows[rows.length - 1];
    return focusControl(lastRow[lastRow.length - 1], sound);
  }
  if (!ARROW_CODES.has(code)) return null;

  const pos = locateInGrid(rows, active);
  if (!pos) {
    const playEl = doc?.getElementById?.('btn-play');
    return focusControl(isVisibleControl(playEl) ? playEl : rows[0][0], sound);
  }
  return stepStartArrow(rows, pos, active, code, sound);
}

/** Returns all currently visible, enabled, non-collapsed focusable controls inside a dialog. */
export function getVisibleDialogControls(container, doc) {
  if (!container?.querySelectorAll) return [];
  const nodes = [...container.querySelectorAll('button, input, select, summary, [tabindex]:not([tabindex="-1"])')];
  const unlocked = Boolean(doc?.body?.classList?.contains?.('debug-unlocked'));
  return nodes.filter((el) => {
    if (!isVisibleControl(el)) return false;
    return unlocked || !el.closest?.('.debug-only');
  });
}

function resolveRowGroup(el) {
  if (el.classList?.contains?.('pause-tab')) return el.closest?.('.pause-tabs') || el;
  return (
    el.closest?.('.p-row') ||
    el.closest?.('.pause-foot') ||
    el.closest?.('.debug-btn-row') ||
    el.closest?.('summary') ||
    el
  );
}

function buildDialogRows(controls) {
  const rows = [];
  const seen = new Map();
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
  if (row.length === 1) return row[0];
  const activeSeg = row.find(
    (el) => el.classList?.contains?.('on') || el.getAttribute?.('aria-selected') === 'true'
  );
  if (activeSeg) return activeSeg;
  const idx = Math.min(row.length - 1, Math.round(colRatio * (row.length - 1)));
  return row[idx];
}

function isRangeOrSelect(el) {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase?.();
  return tag === 'SELECT' || (tag === 'INPUT' && el.type === 'range');
}

function handleDialogHorizontal(e, active, controls, cycleTab, sound) {
  const dir = e.code === 'ArrowRight' ? 1 : -1;
  if (active?.classList?.contains?.('pause-tab')) {
    e.preventDefault();
    cycleTab(dir);
    sound?.playUiClick?.(820);
    return true;
  }
  if (isRangeOrSelect(active)) return false;
  const group = active?.closest?.('.seg, .p-ctrl-inline, .debug-btn-row, .pause-foot');
  if (!group) return false;
  const siblings = controls.filter(
    (el) => el.closest?.('.seg, .p-ctrl-inline, .debug-btn-row, .pause-foot') === group
  );
  if (siblings.length <= 1) return false;
  const idx = siblings.indexOf(active);
  if (idx === -1) return false;
  e.preventDefault();
  focusControl(siblings[(idx + dir + siblings.length) % siblings.length], sound);
  return true;
}

function handleDialogVertical(e, active, controls, sound) {
  if (active?.tagName?.toUpperCase?.() === 'SELECT') return false;
  const rows = buildDialogRows(controls);
  if (rows.length === 0) return false;
  const pos = locateInGrid(rows, active);
  e.preventDefault();
  if (!pos) {
    focusControl(rows[0][0], sound);
    return true;
  }
  const dir = e.code === 'ArrowDown' ? 1 : -1;
  const nextRowIdx = (pos.r + dir + rows.length) % rows.length;
  const curRow = rows[pos.r];
  const colRatio = curRow.length > 1 ? pos.c / (curRow.length - 1) : 0;
  focusControl(pickRowTarget(rows[nextRowIdx], colRatio), sound);
  return true;
}

function handleDialogTabTrap(e, active, controls, sound) {
  const first = controls[0];
  const last = controls[controls.length - 1];
  if (e.shiftKey && (active === first || !controls.includes(active))) {
    e.preventDefault();
    focusControl(last, sound);
    return true;
  }
  if (!e.shiftKey && (active === last || !controls.includes(active))) {
    e.preventDefault();
    focusControl(first, sound);
    return true;
  }
  return false;
}

function resolveTabCycleDir(code, active, isAbortConfirming) {
  if (code === 'PageDown' || code === 'BracketRight' || (code === 'KeyE' && !isRangeOrSelect(active))) return 1;
  if (
    code === 'PageUp' ||
    code === 'BracketLeft' ||
    (code === 'KeyQ' && !isAbortConfirming && !isRangeOrSelect(active))
  ) {
    return -1;
  }
  return 0;
}

/**
 * Full keyboard navigation inside Pause / Settings dialog:
 * - Tab / Shift+Tab: strict focus trap skipping collapsed <details> & hidden tabs
 * - ArrowUp / ArrowDown: smooth row-by-row navigation across tabs, settings rows & footer
 * - ArrowLeft / ArrowRight: switches tabs, navigates segmented/footer button groups, native slider step
 * - PageUp / PageDown / BracketLeft / BracketRight / Q / E: fast tab switching from anywhere
 * - Home / End: jump to first / last control (except on range sliders)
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
  if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
    return handleDialogHorizontal(e, active, controls, cycleTab, sound);
  }
  if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
    return handleDialogVertical(e, active, controls, sound);
  }
  if ((e.code === 'Home' || e.code === 'End') && !isRangeOrSelect(active)) {
    e.preventDefault();
    focusControl(e.code === 'Home' ? controls[0] : controls[controls.length - 1], sound);
    return true;
  }
  return false;
}

function dispatchControlEvent(el, type) {
  if (typeof el?.dispatchEvent !== 'function') return;
  const ev = typeof Event === 'function' ? new Event(type, { bubbles: true }) : { type, target: el };
  el.dispatchEvent(ev);
}

function adjustRangeSlider(el, dir, sound) {
  const min = Number.parseFloat(el.min);
  const max = Number.parseFloat(el.max);
  const stepRaw = Number.parseFloat(el.step);
  const cur = Number.parseFloat(el.value);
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
  const curIdx = Number.isInteger(el.selectedIndex) && el.selectedIndex >= 0 ? el.selectedIndex : 0;
  const nextIdx = (curIdx + dir + len) % len;
  el.selectedIndex = nextIdx;
  if (el.options[nextIdx]?.value !== undefined) el.value = el.options[nextIdx].value;
  dispatchControlEvent(el, 'change');
  sound?.playUiClick?.(720);
  return true;
}

/** Adjusts a focused `<input type="range">` or `<select>` by `dir` (-1 | +1) for gamepad parity. */
export function adjustDialogControl(el, dir, sound = null) {
  if (!el || !dir) return false;
  const tag = el.tagName?.toUpperCase?.();
  if (tag === 'INPUT' && el.type === 'range') return adjustRangeSlider(el, dir, sound);
  if (tag === 'SELECT') return adjustSelectControl(el, dir, sound);
  return false;
}

/** Activates the focused control inside a dialog (button, toggle, summary, select) for gamepad A/×. */
export function activateDialogControl(el, sound = null) {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase?.();
  if (tag === 'SELECT') return adjustSelectControl(el, 1, sound);
  if (tag === 'SUMMARY') {
    const details = el.closest?.('details') || el.parentElement;
    if (details && typeof details.open === 'boolean') {
      details.open = !details.open;
      sound?.playUiClick?.(760);
      return true;
    }
  }
  if (typeof el.click === 'function') {
    el.click();
    sound?.playUiClick?.(780);
    return true;
  }
  return false;
}

function stepSelectRowVertical(dirY, active, controls, sound) {
  const rows = buildDialogRows(controls);
  const pos = locateInGrid(rows, active);
  const nextRowIdx = pos ? (pos.r + (dirY > 0 ? 1 : -1) + rows.length) % rows.length : 0;
  focusControl(pickRowTarget(rows[nextRowIdx], 0), sound);
  return true;
}

/** Full 2D gamepad navigation & inline control adjustment inside the Pause / Settings dialog. */
export function stepDialogGamepad(dirX, dirY, { container, doc, cycleTab, sound = null }) {
  const controls = getVisibleDialogControls(container, doc);
  if (controls.length === 0) return false;
  const active = doc?.activeElement || null;
  if (dirX !== 0) {
    if (adjustDialogControl(active, dirX, sound)) return true;
    const fakeEv = { code: dirX > 0 ? 'ArrowRight' : 'ArrowLeft', preventDefault() {} };
    if (handleDialogHorizontal(fakeEv, active, controls, cycleTab, sound)) return true;
  }
  if (dirY === 0) return false;
  if (active?.tagName?.toUpperCase?.() === 'SELECT') {
    return stepSelectRowVertical(dirY, active, controls, sound);
  }
  const fakeEv = { code: dirY > 0 ? 'ArrowDown' : 'ArrowUp', preventDefault() {} };
  return handleDialogVertical(fakeEv, active, controls, sound);
}
