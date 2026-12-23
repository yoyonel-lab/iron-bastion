// @ts-check
import { DEFAULT_KEY_BINDINGS } from '../core/keyboardLayout.js';
import { getGamepadGlyphs } from '../core/gamepadProfile.js';
import {
  buildGamepadSvg,
  buildKeyboardMouseSvg,
  buildManeuverSpecs,
  buildTouchSvg,
  populateTouchSvg,
  renderGamepadCompatGrid,
  syncGamepadSvg,
  syncKeyboardMouseSvg,
} from './controlsDiagrams.js';

/** Ordered list of input modality tabs in the Controls Showcase modal. */
export const SHOWCASE_TABS = Object.freeze(['keyboard', 'gamepad', 'touch']);

/**
 * Resolves the initial Controls Showcase tab from active input mode flags.
 * @param {object} [opts] Active device flags.
 * @param {boolean} [opts.isTouch=false] True when touch mode is active.
 * @param {boolean} [opts.isGamepad=false] True when a gamepad is active.
 * @returns {'touch'|'gamepad'|'keyboard'}
 */
export function resolveDefaultShowcaseTab({ isTouch = false, isGamepad = false } = {}) {
  if (isTouch) return 'touch';
  if (isGamepad) return 'gamepad';
  return 'keyboard';
}

/** @type {Record<string, string>} */
const ARROW_STEER = Object.freeze({
  ArrowUp: 'steerUp',
  ArrowDown: 'steerDown',
  ArrowLeft: 'steerLeft',
  ArrowRight: 'steerRight',
});

const mk = (doc, tag, cls = '', text = '', attrs = null) => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  if (attrs) for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};

/**
 * Checks whether a focusable element inside the showcase modal is visible and enabled.
 * @param {any} el Candidate DOM element.
 * @returns {boolean}
 */
export const isVisibleFocusEl = (el) =>
  Boolean(
    el &&
    !el.disabled &&
    el.style?.display !== 'none' &&
    !el.classList?.contains?.('is-hidden') &&
    !el.closest?.('.is-hidden')
  );

/**
 * Maps a `KeyboardEvent.code` to a showcase flight action using arrow fallback + active `keyBindings`.
 * @param {string|null|undefined} code KeyboardEvent `code`.
 * @param {Record<string, string>|null|undefined} bindings Active key binding map.
 * @returns {string|null} Flight action key or `null` if unbound.
 */
export function resolveKeyAction(code, bindings) {
  if (!code) return null;
  if (code in ARROW_STEER) return ARROW_STEER[code];
  const b = { ...DEFAULT_KEY_BINDINGS, ...(bindings || {}) };
  for (const act of [
    'steerUp',
    'steerDown',
    'steerLeft',
    'steerRight',
    'fire',
    'lock',
    'bankLeft',
    'bankRight',
    'boost',
    'brake',
    'nova',
    'photo',
    'comms',
  ]) {
    if (b[act] === code) return act;
  }
  return null;
}

const formatAxis = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
/** @type {ReadonlyArray<[(i: any, s: any) => boolean, (i: any, s: any) => string]>} */
const HUD_RULES = [
  [(i, s) => s?.rollTimer > 0, (_i, s) => `BARREL ROLL ${s.rollDir > 0 ? 'RIGHT' : 'LEFT'} · 360° DEFLECT`],
  [(_i, s) => s?.novaTimer > 0, () => 'NOVA BOMB · SHOCKWAVE DETONATED'],
  [(i) => i.boost > 0.1, (i) => `BOOST THRUSTERS · ${Math.round(i.boost * 100)}%`],
  [(i) => i.brake > 0.1, (i) => `AIR BRAKE · ${Math.round(i.brake * 100)}%`],
  [(i) => i.bank !== 0, (i) => `WING BANK · ${i.bank > 0 ? '+81° RIGHT' : '-81° LEFT'}`],
  [(i) => i.lock, (_i, s) => `HOMING LOCK · ${Math.round((s?.lockCharge || 0) * 100)}%`],
  [(i) => i.fire, () => 'TWIN LASERS · FIRING'],
  [
    (i) => Math.abs(i.steerX) > 0.08 || Math.abs(i.steerY) > 0.08,
    (i) => `FLIGHT STEER · X ${formatAxis(i.steerX)}  Y ${formatAxis(i.steerY)}`,
  ],
];

/**
 * Formats the live test-flight telemetry HUD status line from merged inputs and simulation snapshot.
 * @param {any} input Merged flight input state.
 * @param {any} sim Test-flight simulation snapshot.
 * @returns {string}
 */
export function formatTelemetryHud(input, sim) {
  for (let idx = 0; idx < HUD_RULES.length; idx++) {
    if (HUD_RULES[idx][0](input, sim)) return HUD_RULES[idx][1](input, sim);
  }
  return 'LIVE TEST READY · PRESS FLIGHT CONTROLS OR CLICK ANY MANEUVER';
}

/**
 * Collects the set of active maneuver IDs (`steer`, `roll`, `boost`, `brake`, `fire`, `lock`, `nova`, `comms`) for SVG/row highlighting.
 * @param {any} inp Merged flight input state.
 * @param {any} sim Test-flight simulation snapshot.
 * @returns {Set<string>}
 */
export function collectActiveActions(inp, sim) {
  const set = new Set();
  if (Math.abs(inp.steerX) > 0.08 || Math.abs(inp.steerY) > 0.08) set.add('steer');
  if (inp.bank !== 0 || sim?.rollTimer > 0) set.add('roll');
  if (inp.boost > 0.1) set.add('boost');
  if (inp.brake > 0.1) set.add('brake');
  if (inp.fire) set.add('fire');
  if (inp.lock || sim?.homingWave > 0.2) set.add('lock');
  if (inp.nova || sim?.novaTimer > 0) set.add('nova');
  if (inp.comms || sim?.commsPulse > 0) set.add('comms');
  return set;
}

/**
 * Sums three input axes and clamps to `[-1, 1]`.
 * @param {number} a Keyboard axis.
 * @param {number} b Gamepad axis.
 * @param {number} c Touch/mouse axis.
 * @returns {number}
 */
export function mergeAxis(a, b, c) {
  const v = a + b + c;
  return v < -1 ? -1 : v > 1 ? 1 : v;
}

/**
 * Creates the DOM view renderer and SVG/canvas/grid interaction bindings for the Controls Showcase modal.
 * @param {object} opts View dependencies and callbacks.
 * @returns {object} Showcase view controller.
 */
export function createShowcaseView({
  doc,
  elOverlay,
  elCallout,
  elStatusChip,
  sound,
  getCtx,
  getActiveTab,
  getActivePanel,
  isOpen,
  selectTab,
  onTriggerDemo,
  onHighlightAction,
  mouseState,
  touchState,
  onTouchAction,
  onClearTouch,
  onPendingNova,
}) {
  const $ = (id) => doc?.getElementById?.(id);
  let kbdSvg = null;
  let padSvg = null;
  let touchSvg = null;
  let mounted = false;
  const dirtyGrids = new Set(SHOWCASE_TABS);

  function applyHighlightSet(actionsSet) {
    const panel = getActivePanel();
    if (panel?.querySelectorAll) {
      for (const el of panel.querySelectorAll('[data-action]')) {
        const a = el.getAttribute('data-action');
        el.classList?.toggle?.('is-hl', Boolean(a && actionsSet.has(a)));
      }
    }
    if (!elCallout) return;
    const primary = actionsSet.size > 0 ? [...actionsSet][0] : null;
    if (!primary) {
      elCallout.textContent =
        'LIVE TEST ACTIVE — FLY WITH KEYBOARD, MOUSE, GAMEPAD OR TOUCH · CLICK MANEUVER TO DEMO';
      return;
    }
    const spec = buildManeuverSpecs(getActiveTab(), getCtx()).find((m) => m.action === primary);
    elCallout.textContent = spec
      ? `${spec.title} · ${spec.keys.join(' / ')} — ${spec.detail}`
      : primary.toUpperCase();
  }

  function bindTouchSvgControls(svg, pick) {
    let draggingStick = false;
    let stickOrigin = null;
    let activePointerId = null;
    svg.addEventListener('pointerdown', (e) => {
      const a = pick(e);
      if (!a) return;
      e.preventDefault?.();
      if (e.pointerId !== undefined) {
        activePointerId = e.pointerId;
        svg.setPointerCapture?.(e.pointerId);
      }
      if (getActiveTab() !== 'touch') selectTab('touch');
      if (a === 'steer') {
        draggingStick = true;
        stickOrigin = { x: e.clientX || 0, y: e.clientY || 0 };
      } else {
        onTouchAction(a);
      }
    });
    svg.addEventListener('pointermove', (e) => {
      if (!draggingStick || !stickOrigin) return;
      touchState.x = Math.max(-1, Math.min(1, ((e.clientX || 0) - stickOrigin.x) / 36));
      touchState.y = Math.max(-1, Math.min(1, (stickOrigin.y - (e.clientY || 0)) / 36));
    });
    const endTouch = () => {
      if (activePointerId !== null) {
        svg.releasePointerCapture?.(activePointerId);
        activePointerId = null;
      }
      draggingStick = false;
      stickOrigin = null;
      onClearTouch();
    };
    svg.addEventListener('pointerup', endTouch);
    svg.addEventListener('pointercancel', endTouch);
    svg.addEventListener('lostpointercapture', endTouch);
  }

  function bindTouchPadBar() {
    const bar = $('cs-touch-test-bar');
    if (!bar?.querySelectorAll) return;
    for (const btn of bar.querySelectorAll('[data-touch-test]')) {
      const act = btn.getAttribute('data-touch-test');
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault?.();
        if (e.pointerId !== undefined) btn.setPointerCapture?.(e.pointerId);
        onTouchAction(act);
      });
      const release = () => onClearTouch();
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
    }
  }

  function bindSvgLinkage(svg, interactiveTouch = false) {
    if (!svg?.addEventListener) return;
    const pick = (e) => e?.target?.closest?.('[data-action]')?.getAttribute?.('data-action') || null;
    svg.addEventListener('pointerover', (e) => {
      const a = pick(e);
      if (a) onHighlightAction(a);
    });
    svg.addEventListener('pointerleave', () => onHighlightAction(null));
    svg.addEventListener('click', (e) => {
      const a = pick(e);
      if (!a) return;
      onHighlightAction(a);
      onTriggerDemo(a);
      getActivePanel()?.querySelector?.(`.cs-maneuver-row[data-action="${a}"]`)?.focus?.();
      sound?.playUiClick?.(720);
    });
    if (interactiveTouch) bindTouchSvgControls(svg, pick);
  }

  function renderManeuverGrid(tab) {
    const grid = $(`cs-grid-${tab}`);
    if (!grid || !doc?.createElement) return;
    const specs = buildManeuverSpecs(tab, getCtx());
    const rows = specs.map((spec) => {
      const row = mk(doc, 'button', 'cs-maneuver-row', '', {
        type: 'button',
        'data-action': spec.action,
        'aria-label': `${spec.title}: ${spec.keys.join(', ')} — ${spec.detail}`,
      });
      const head = mk(doc, 'div', 'cs-row-head');
      const kbds = mk(doc, 'span', 'cs-row-keys');
      for (const k of spec.keys) kbds.appendChild(mk(doc, 'kbd', '', k));
      head.append(mk(doc, 'span', 'cs-row-title', spec.title), kbds);
      row.append(head, mk(doc, 'span', 'cs-row-detail', spec.detail));
      row.addEventListener('mouseenter', () => onHighlightAction(spec.action));
      row.addEventListener('mouseleave', () => {
        if (doc?.activeElement !== row) onHighlightAction(null);
      });
      row.addEventListener('focus', () => onHighlightAction(spec.action));
      row.addEventListener('blur', () => onHighlightAction(null));
      row.addEventListener('click', () => {
        onHighlightAction(spec.action);
        onTriggerDemo(spec.action);
        sound?.playUiClick?.(760);
      });
      return row;
    });
    if (typeof grid.replaceChildren === 'function') grid.replaceChildren(...rows);
    else {
      while (grid.firstChild) grid.removeChild(grid.firstChild);
      for (const r of rows) grid.appendChild(r);
    }
  }

  function syncModeChip() {
    if (!elStatusChip) return;
    const ctx = getCtx();
    const tab = getActiveTab();
    if (tab === 'keyboard') {
      elStatusChip.textContent = `${ctx.isAzerty ? 'AZERTY' : 'QWERTY'} · ${ctx.mouseAim ? 'MOUSE AIM' : 'KEYBOARD'}`;
    } else if (tab === 'gamepad') {
      const g = getGamepadGlyphs(ctx.gamepadFamily);
      elStatusChip.textContent = ctx.gamepadGeneric ? `${g.chipLabel} · USB ADAPTER` : `${g.chipLabel} · NATIVE`;
    } else {
      elStatusChip.textContent = `${ctx.touchLeftHanded ? 'LEFT-HANDED' : 'RIGHT-HANDED'} · ${ctx.autoFire ? 'AUTO-FIRE' : 'MANUAL'}`;
    }
  }

  function bindCanvasMouseTest() {
    const canvas = $('cs-test-canvas');
    if (!canvas?.addEventListener) return;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault?.());
    canvas.addEventListener('auxclick', (e) => {
      if (e.button === 1) e.preventDefault?.();
    });
    canvas.addEventListener('pointerdown', (e) => {
      if (!isOpen()) return;
      if (e.button === 1) e.preventDefault?.();
      if (e.pointerType !== 'touch' && getActiveTab() !== 'keyboard') selectTab('keyboard');
      if (e.button === 2) mouseState.lock = true;
      else if (e.button === 1) onPendingNova();
      else mouseState.fire = true;
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!isOpen() || !canvas.getBoundingClientRect) return;
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      mouseState.x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
      mouseState.y = Math.max(-1, Math.min(1, -(((e.clientY - r.top) / r.height) * 2 - 1)));
    });
    const endBtn = (e) => {
      if (e?.button === 2) mouseState.lock = false;
      else if (e?.button === 0) mouseState.fire = false;
      else mouseState.fire = mouseState.lock = false;
    };
    canvas.addEventListener('pointerup', endBtn);
    canvas.addEventListener('pointerleave', () => {
      mouseState.fire = mouseState.lock = false;
      mouseState.x = mouseState.y = 0;
    });
  }

  function mountDiagrams() {
    if (mounted || !elOverlay || !doc?.createElement) return;
    mounted = true;
    const ctx = getCtx();
    const kbdHost = $('cs-stage-keyboard');
    if (kbdHost) {
      kbdSvg = buildKeyboardMouseSvg(doc, ctx);
      bindSvgLinkage(kbdSvg, false);
      kbdHost.replaceChildren(kbdSvg);
    }
    const padHost = $('cs-stage-gamepad');
    if (padHost) {
      padSvg = buildGamepadSvg(doc, {
        dzId: 'cs-pad-dz-label',
        family: ctx.gamepadFamily,
        stickDeadzone: ctx.stickDeadzone,
      });
      bindSvgLinkage(padSvg, false);
      padHost.replaceChildren(padSvg);
    }
    const padCompatHost = $('cs-pad-compat');
    if (padCompatHost) padCompatHost.replaceChildren(renderGamepadCompatGrid(doc));
    const touchHost = $('cs-stage-touch');
    if (touchHost) {
      touchSvg = buildTouchSvg(doc, { leftHanded: ctx.touchLeftHanded, autoFire: ctx.autoFire });
      bindSvgLinkage(touchSvg, true);
      touchHost.replaceChildren(touchSvg);
    }
    bindCanvasMouseTest();
    bindTouchPadBar();
    for (const tab of SHOWCASE_TABS) {
      renderManeuverGrid(tab);
      dirtyGrids.delete(tab);
    }
  }

  function syncAllViews(hoverAction) {
    if (!mounted) return;
    const ctx = getCtx();
    syncKeyboardMouseSvg(kbdSvg, ctx);
    syncGamepadSvg(padSvg, { family: ctx.gamepadFamily, stickDeadzone: ctx.stickDeadzone });
    if (touchSvg) populateTouchSvg(touchSvg, doc, { leftHanded: ctx.touchLeftHanded, autoFire: ctx.autoFire });
    $('cs-gamepad-adapter-hint')?.classList?.toggle?.('is-hidden', !ctx.gamepadGeneric);
    for (const tab of SHOWCASE_TABS) dirtyGrids.add(tab);
    const activeTab = getActiveTab();
    renderManeuverGrid(activeTab);
    dirtyGrids.delete(activeTab);
    syncModeChip();
    if (hoverAction) onHighlightAction(hoverAction);
  }

  function ensureGridFresh(tabId) {
    if (mounted && dirtyGrids.has(tabId)) {
      renderManeuverGrid(tabId);
      dirtyGrids.delete(tabId);
    }
  }

  function applyTabSelectionDom(tabId, tabButtons, elBody, focusTab) {
    for (const btn of tabButtons) {
      const on = btn.dataset.csTab === tabId;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', String(on));
      btn.tabIndex = on ? 0 : -1;
      if (on && focusTab) btn.focus?.();
    }
    for (const id of SHOWCASE_TABS) $(`cs-panel-${id}`)?.classList?.toggle?.('is-hidden', id !== tabId);
    if (elBody && typeof elBody.scrollTop === 'number') elBody.scrollTop = 0;
  }

  function getFocusableControls(tabButtons, extraBtns) {
    if (!elOverlay?.querySelectorAll) return [];
    const activeTabBtn = tabButtons.find((b) => b.dataset.csTab === getActiveTab());
    const panelRows = [...(getActivePanel()?.querySelectorAll?.('.cs-maneuver-row') || [])].filter(
      isVisibleFocusEl
    );
    return [activeTabBtn, ...panelRows, ...extraBtns.filter(isVisibleFocusEl)].filter(Boolean);
  }

  function focusControl(el, freq = 660) {
    if (!el) return null;
    el.focus?.();
    el.scrollIntoView?.({ block: 'nearest' });
    sound?.playUiClick?.(freq);
    return el;
  }

  function handleTabOrEdgeKey(code, shiftKey, tabButtons, extraBtns) {
    const controls = getFocusableControls(tabButtons, extraBtns);
    if (controls.length === 0) return true;
    if (code === 'Home' || code === 'End') {
      focusControl(code === 'Home' ? controls[0] : controls.at(-1));
      return true;
    }
    const idx = controls.indexOf(doc?.activeElement);
    const next = controls[idx === -1 ? 0 : (idx + (shiftKey ? -1 : 1) + controls.length) % controls.length];
    focusControl(next);
    return true;
  }

  return {
    mountDiagrams,
    syncAllViews,
    ensureGridFresh,
    syncModeChip,
    applyHighlightSet,
    applyTabSelectionDom,
    getFocusableControls,
    focusControl,
    handleTabOrEdgeKey,
  };
}
