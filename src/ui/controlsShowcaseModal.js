import { DEFAULT_KEY_BINDINGS, detectAzertyLayout, isAzertyLocale } from '../core/keyboardLayout.js';
import { getGamepadGlyphs } from '../core/gamepadProfile.js';
import { blurActiveControl } from '../core/settings.js';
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

export const SHOWCASE_TABS = Object.freeze(['keyboard', 'gamepad', 'touch']);

export function resolveDefaultShowcaseTab({ isTouch = false, isGamepad = false } = {}) {
  if (isTouch) return 'touch';
  if (isGamepad) return 'gamepad';
  return 'keyboard';
}

const DIGIT_TAB_INDEX = Object.freeze({ Digit1: 0, Digit2: 1, Digit3: 2 });
const ROLL_DOUBLE_TAP_MS = 280;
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

const isVisibleFocusEl = (el) =>
  Boolean(
    el &&
    !el.disabled &&
    el.style?.display !== 'none' &&
    !el.classList?.contains?.('is-hidden') &&
    !el.closest?.('.is-hidden')
  );

function resolveKeyAction(code, bindings) {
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

function formatTelemetryHud(input, sim) {
  for (let idx = 0; idx < HUD_RULES.length; idx++) {
    if (HUD_RULES[idx][0](input, sim)) return HUD_RULES[idx][1](input, sim);
  }
  return 'LIVE TEST READY · PRESS FLIGHT CONTROLS OR CLICK ANY MANEUVER';
}

function collectActiveActions(inp, sim) {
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

function mergeAxis(a, b, c) {
  const v = a + b + c;
  return v < -1 ? -1 : v > 1 ? 1 : v;
}

/** Star Wing-inspired Interactive Controls Showcase & Live 3D Arwing Test-Flight Modal. */
export function createControlsShowcaseModal({
  doc = globalThis.document,
  nav = globalThis.navigator,
  sound = null,
  testStage = null,
  getSettings = () => ({}),
  isTouchEnabled = () => Boolean(doc?.body?.classList?.contains?.('touch-mode')),
  isGamepadActive = () => false,
  getGamepadFamily = () => 'xbox',
  getGamepadGeneric = () => false,
  onOpenRemap = () => {},
} = {}) {
  const $ = (id) => doc?.getElementById?.(id);
  const elOverlay = $('controls-showcase-modal');
  const elBody = elOverlay?.querySelector?.('.cs-body') || null;
  const elCallout = $('cs-focus-callout');
  const elStatusChip = $('cs-mode-chip');
  const elTestHud = $('cs-test-hud');
  const elBtnCam = $('btn-showcase-cam');
  const elBtnRemap = $('btn-showcase-remap');
  const elBtnClose = $('btn-showcase-close');

  let open = false;
  let activeTab = 'keyboard';
  let returnFocusEl = null;
  let isAzerty = isAzertyLocale(nav);
  let keyBindings = { ...DEFAULT_KEY_BINDINGS, ...(getSettings()?.keyBindings || {}) };
  let gamepadFamily = getGamepadFamily() || 'xbox';
  let gamepadGeneric = Boolean(getGamepadGeneric());
  let hoverAction = null;
  let lastLiveKey = '';
  let kbdSvg = null;
  let padSvg = null;
  let touchSvg = null;
  let mounted = false;
  let boundStage = testStage;
  let navFocusArmed = false;
  let backdropPointerDown = false;
  const dirtyGrids = new Set(SHOWCASE_TABS);

  // Live flight test input state (Keyboard + Mouse + Gamepad + Touch CAD)
  const heldKeyActions = new Set();
  let lastBankTapDir = 0;
  let lastBankTapTs = 0;
  let pendingRollDir = 0;
  let pendingNova = false;
  let pendingComms = false;
  const mouseState = { x: 0, y: 0, fire: false, lock: false };
  const touchState = { x: 0, y: 0, bank: 0, boost: 0, brake: 0, fire: false, lock: false };
  const padState = { steerX: 0, steerY: 0, bank: 0, boost: 0, brake: 0, fire: false, lock: false };

  function resetLiveInputs() {
    heldKeyActions.clear();
    lastBankTapDir = 0;
    lastBankTapTs = 0;
    pendingRollDir = 0;
    pendingNova = false;
    pendingComms = false;
    mouseState.x = mouseState.y = 0;
    mouseState.fire = mouseState.lock = false;
    touchState.x = touchState.y = touchState.bank = touchState.boost = touchState.brake = 0;
    touchState.fire = touchState.lock = false;
    padState.steerX = padState.steerY = padState.bank = padState.boost = padState.brake = 0;
    padState.fire = padState.lock = false;
    lastLiveKey = '';
    navFocusArmed = false;
    backdropPointerDown = false;
  }

  const getCtx = () => {
    const s = getSettings() || {};
    return {
      keyBindings,
      isAzerty,
      mouseAim: Boolean(s.mouseAim),
      gamepadFamily,
      gamepadGeneric,
      stickDeadzone: s.gamepadStickDeadzone ?? 0.18,
      touchLeftHanded: Boolean(s.touchLeftHanded),
      autoFire: s.autoFire !== false,
    };
  };

  function getTabButtons() {
    return elOverlay?.querySelectorAll ? [...elOverlay.querySelectorAll('.cs-tab[data-cs-tab]')] : [];
  }

  function getActivePanel() {
    return $(`cs-panel-${activeTab}`);
  }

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
    const spec = buildManeuverSpecs(activeTab, getCtx()).find((m) => m.action === primary);
    elCallout.textContent = spec
      ? `${spec.title} · ${spec.keys.join(' / ')} — ${spec.detail}`
      : primary.toUpperCase();
  }

  function setHighlightedAction(action) {
    hoverAction = action || null;
    applyHighlightSet(hoverAction ? new Set([hoverAction]) : new Set());
  }

  function recordBankTap(dir) {
    const now = Date.now();
    if (dir !== 0 && dir === lastBankTapDir && now - lastBankTapTs <= ROLL_DOUBLE_TAP_MS) {
      pendingRollDir = dir;
      lastBankTapDir = 0;
      sound?.playUiClick?.(940);
      return true;
    }
    lastBankTapDir = dir;
    lastBankTapTs = now;
    return false;
  }

  function readMergedControls(includeMouseAim) {
    const kx = Number(heldKeyActions.has('steerRight')) - Number(heldKeyActions.has('steerLeft'));
    const ky = Number(heldKeyActions.has('steerUp')) - Number(heldKeyActions.has('steerDown'));
    const kBank = Number(heldKeyActions.has('bankRight')) - Number(heldKeyActions.has('bankLeft'));
    const mx = includeMouseAim ? mouseState.x : 0;
    const my = includeMouseAim ? mouseState.y : 0;
    return {
      steerX: mergeAxis(kx, padState.steerX, touchState.x || mx),
      steerY: mergeAxis(ky, padState.steerY, touchState.y || my),
      bank: kBank || padState.bank || touchState.bank,
      boost: Math.max(Number(heldKeyActions.has('boost')), padState.boost, touchState.boost),
      brake: Math.max(Number(heldKeyActions.has('brake')), padState.brake, touchState.brake),
      fire: heldKeyActions.has('fire') || mouseState.fire || padState.fire || touchState.fire,
      lock: heldKeyActions.has('lock') || mouseState.lock || padState.lock || touchState.lock,
    };
  }

  function sampleLiveFlightInput() {
    const base = readMergedControls(Boolean(getSettings()?.mouseAim));
    const out = { ...base, rollDir: pendingRollDir, nova: pendingNova, comms: pendingComms };
    pendingRollDir = 0;
    pendingNova = false;
    pendingComms = false;
    return out;
  }

  function syncLiveFeedback(sim) {
    const inp = { ...readMergedControls(false), nova: sim?.novaTimer > 0, comms: sim?.commsPulse > 0 };
    const liveSet = collectActiveActions(inp, sim);
    if (elTestHud) {
      const txt = formatTelemetryHud(inp, sim);
      if (elTestHud.textContent !== txt) elTestHud.textContent = txt;
    }
    const key = [...liveSet].sort().join(',');
    if (key === lastLiveKey) return;
    lastLiveKey = key;
    const nextSet = liveSet.size > 0 ? liveSet : hoverAction ? new Set([hoverAction]) : liveSet;
    applyHighlightSet(nextSet);
  }

  function applyTouchCadAction(action) {
    if (action === 'fire') touchState.fire = true;
    else if (action === 'boost') touchState.boost = 1;
    else if (action === 'brake') touchState.brake = 1;
    else if (action === 'roll' || action === 'roll-r') {
      touchState.bank = 1;
      recordBankTap(1);
    } else if (action === 'roll-l') {
      touchState.bank = -1;
      recordBankTap(-1);
    } else if (action === 'nova') pendingNova = true;
    else if (action === 'photo') toggleTestCamera();
  }

  function clearTouchState() {
    touchState.x = touchState.y = touchState.bank = touchState.boost = touchState.brake = 0;
    touchState.fire = touchState.lock = false;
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
      if (activeTab !== 'touch') selectTab('touch');
      if (a === 'steer') {
        draggingStick = true;
        stickOrigin = { x: e.clientX || 0, y: e.clientY || 0 };
      } else {
        applyTouchCadAction(a);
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
      clearTouchState();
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
        applyTouchCadAction(act);
      });
      const release = () => clearTouchState();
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
      if (a) setHighlightedAction(a);
    });
    svg.addEventListener('pointerleave', () => setHighlightedAction(null));
    svg.addEventListener('click', (e) => {
      const a = pick(e);
      if (!a) return;
      setHighlightedAction(a);
      boundStage?.triggerDemo?.(a);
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
      row.addEventListener('mouseenter', () => setHighlightedAction(spec.action));
      row.addEventListener('mouseleave', () => {
        if (doc?.activeElement !== row) setHighlightedAction(null);
      });
      row.addEventListener('focus', () => setHighlightedAction(spec.action));
      row.addEventListener('blur', () => setHighlightedAction(null));
      row.addEventListener('click', () => {
        setHighlightedAction(spec.action);
        boundStage?.triggerDemo?.(spec.action);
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
    if (activeTab === 'keyboard') {
      elStatusChip.textContent = `${ctx.isAzerty ? 'AZERTY' : 'QWERTY'} · ${ctx.mouseAim ? 'MOUSE AIM' : 'KEYBOARD'}`;
    } else if (activeTab === 'gamepad') {
      const g = getGamepadGlyphs(ctx.gamepadFamily);
      elStatusChip.textContent = ctx.gamepadGeneric ? `${g.chipLabel} · USB ADAPTER` : `${g.chipLabel} · NATIVE`;
    } else {
      elStatusChip.textContent = `${ctx.touchLeftHanded ? 'LEFT-HANDED' : 'RIGHT-HANDED'} · ${ctx.autoFire ? 'AUTO-FIRE' : 'MANUAL'}`;
    }
  }

  function toggleTestCamera() {
    const mode = boundStage?.toggleCamera?.() || 'chase';
    if (elBtnCam) elBtnCam.textContent = mode === 'hero' ? 'CAM: HERO' : 'CAM: CHASE';
    sound?.playUiClick?.(820);
    return mode;
  }

  function bindCanvasMouseTest() {
    const canvas = $('cs-test-canvas');
    if (!canvas?.addEventListener) return;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault?.());
    canvas.addEventListener('auxclick', (e) => {
      if (e.button === 1) e.preventDefault?.();
    });
    canvas.addEventListener('pointerdown', (e) => {
      if (!open) return;
      if (e.button === 1) e.preventDefault?.();
      if (e.pointerType !== 'touch' && activeTab !== 'keyboard') selectTab('keyboard');
      if (e.button === 2) mouseState.lock = true;
      else if (e.button === 1) pendingNova = true;
      else mouseState.fire = true;
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!open || !canvas.getBoundingClientRect) return;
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

  function syncAllViews() {
    if (!mounted) return;
    const ctx = getCtx();
    syncKeyboardMouseSvg(kbdSvg, ctx);
    syncGamepadSvg(padSvg, { family: ctx.gamepadFamily, stickDeadzone: ctx.stickDeadzone });
    if (touchSvg) populateTouchSvg(touchSvg, doc, { leftHanded: ctx.touchLeftHanded, autoFire: ctx.autoFire });
    $('cs-gamepad-adapter-hint')?.classList?.toggle?.('is-hidden', !ctx.gamepadGeneric);
    for (const tab of SHOWCASE_TABS) dirtyGrids.add(tab);
    renderManeuverGrid(activeTab);
    dirtyGrids.delete(activeTab);
    syncModeChip();
    if (hoverAction) setHighlightedAction(hoverAction);
  }

  function selectTab(tabId, { focusTab = false } = {}) {
    if (!SHOWCASE_TABS.includes(tabId)) return activeTab;
    activeTab = tabId;
    if (mounted && dirtyGrids.has(tabId)) {
      renderManeuverGrid(tabId);
      dirtyGrids.delete(tabId);
    }
    for (const btn of getTabButtons()) {
      const on = btn.dataset.csTab === tabId;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', String(on));
      btn.tabIndex = on ? 0 : -1;
      if (on && focusTab) btn.focus?.();
    }
    for (const id of SHOWCASE_TABS) $(`cs-panel-${id}`)?.classList?.toggle?.('is-hidden', id !== tabId);
    if (elBody && typeof elBody.scrollTop === 'number') elBody.scrollTop = 0;
    syncModeChip();
    setHighlightedAction(null);
    return activeTab;
  }

  function cycleTab(dir, opts = { focusTab: true }) {
    const idx = SHOWCASE_TABS.indexOf(activeTab);
    const next = SHOWCASE_TABS[(idx + (dir >= 0 ? 1 : -1) + SHOWCASE_TABS.length) % SHOWCASE_TABS.length];
    sound?.playUiClick?.(820);
    return selectTab(next, opts);
  }

  function wireStageHooks() {
    if (!boundStage) return;
    boundStage.setInputProvider?.(sampleLiveFlightInput);
    boundStage.setOnFrame?.(syncLiveFeedback);
  }

  function openModal({ tab = null } = {}) {
    if (!elOverlay) return false;
    mountDiagrams();
    if (!open) returnFocusEl = doc?.activeElement || null;
    open = true;
    resetLiveInputs();
    const targetTab =
      tab && SHOWCASE_TABS.includes(tab)
        ? tab
        : resolveDefaultShowcaseTab({ isTouch: isTouchEnabled(), isGamepad: isGamepadActive() });
    syncAllViews();
    selectTab(targetTab);
    elOverlay.classList.add('active');
    elOverlay.setAttribute('aria-hidden', 'false');
    wireStageHooks();
    boundStage?.setActive?.(true);
    const activeTabBtn = getTabButtons().find((b) => b.dataset.csTab === activeTab);
    (activeTabBtn || elBtnClose)?.focus?.();
    sound?.playUiClick?.(760);
    return true;
  }

  function closeModal({ restoreFocus = true } = {}) {
    if (!open || !elOverlay) return false;
    open = false;
    resetLiveInputs();
    boundStage?.setActive?.(false);
    setHighlightedAction(null);
    elOverlay.classList.remove('active');
    elOverlay.setAttribute('aria-hidden', 'true');
    if (restoreFocus && returnFocusEl && returnFocusEl !== doc?.body && returnFocusEl.isConnected !== false) {
      returnFocusEl.focus?.();
    } else if (doc?.activeElement && doc.activeElement !== doc.body) {
      doc.activeElement.blur?.();
    } else {
      blurActiveControl();
    }
    returnFocusEl = null;
    sound?.playUiClick?.(560);
    return true;
  }

  function getFocusableControls() {
    if (!elOverlay?.querySelectorAll) return [];
    const activeTabBtn = getTabButtons().find((b) => b.dataset.csTab === activeTab);
    const panelRows = [...(getActivePanel()?.querySelectorAll?.('.cs-maneuver-row') || [])].filter(
      isVisibleFocusEl
    );
    const extraBtns = [elBtnCam, elBtnRemap, elBtnClose].filter(isVisibleFocusEl);
    return [activeTabBtn, ...panelRows, ...extraBtns].filter(Boolean);
  }

  function focusEl(el, freq = 660) {
    if (!el) return null;
    el.focus?.();
    el.scrollIntoView?.({ block: 'nearest' });
    sound?.playUiClick?.(freq);
    return el;
  }

  function handleTabOrEdgeKey(code, shiftKey) {
    const controls = getFocusableControls();
    if (controls.length === 0) return true;
    if (code === 'Home' || code === 'End') {
      focusEl(code === 'Home' ? controls[0] : controls.at(-1));
      return true;
    }
    const idx = controls.indexOf(doc?.activeElement);
    const next = controls[idx === -1 ? 0 : (idx + (shiftKey ? -1 : 1) + controls.length) % controls.length];
    focusEl(next);
    return true;
  }

  function handleFlightKeyDown(action, repeat) {
    if (activeTab !== 'keyboard') selectTab('keyboard');
    heldKeyActions.add(action);
    if (!repeat) {
      if (action === 'bankLeft') recordBankTap(-1);
      else if (action === 'bankRight') recordBankTap(1);
      else if (action === 'nova') {
        pendingNova = true;
        sound?.playUiClick?.(520);
      } else if (action === 'photo') toggleTestCamera();
      else if (action === 'comms') {
        pendingComms = true;
        sound?.playUiClick?.(880);
      }
    }
    syncLiveFeedback(boundStage?.getSimSnapshot?.());
    return true;
  }

  function navigateGamepad(dx, dy) {
    if (!open) return false;
    const controls = getFocusableControls();
    if (controls.length === 0) return false;
    navFocusArmed = true;
    const active = doc?.activeElement;
    if (active?.classList?.contains?.('cs-tab') && dx !== 0) {
      cycleTab(dx > 0 ? 1 : -1, { focusTab: true });
      return true;
    }
    const idx = controls.indexOf(active);
    if (idx === -1) return Boolean(focusEl(controls[0]));
    const stride = dy !== 0 && active?.classList?.contains?.('cs-maneuver-row') ? 2 : 1;
    const step = (dy !== 0 ? dy : dx) > 0 ? stride : -stride;
    return Boolean(focusEl(controls[(idx + step + controls.length) % controls.length]));
  }

  function activateGamepad() {
    if (!open || !navFocusArmed) return false;
    const el = doc?.activeElement;
    if (!el || !elOverlay?.contains?.(el) || typeof el.click !== 'function') return false;
    el.click();
    return true;
  }

  function handleKeydown(e) {
    if (!open) return false;
    const code = e?.code;
    if (code === 'Escape') {
      e.preventDefault?.();
      closeModal({ restoreFocus: true });
      return true;
    }
    if ((code === 'ArrowLeft' || code === 'ArrowRight') && doc?.activeElement?.classList?.contains?.('cs-tab')) {
      e.preventDefault?.();
      cycleTab(code === 'ArrowRight' ? 1 : -1, { focusTab: true });
      return true;
    }
    if (code === 'PageUp' || code === 'BracketLeft') {
      e.preventDefault?.();
      cycleTab(-1, { focusTab: true });
      return true;
    }
    if (code === 'PageDown' || code === 'BracketRight') {
      e.preventDefault?.();
      cycleTab(1, { focusTab: true });
      return true;
    }
    if (code === 'Tab' || code === 'Home' || code === 'End') {
      e.preventDefault?.();
      return handleTabOrEdgeKey(code, Boolean(e.shiftKey));
    }
    const flightAct = resolveKeyAction(code, keyBindings);
    if (flightAct) {
      e.preventDefault?.();
      return handleFlightKeyDown(flightAct, Boolean(e.repeat));
    }
    if (code in DIGIT_TAB_INDEX) {
      e.preventDefault?.();
      selectTab(SHOWCASE_TABS[DIGIT_TAB_INDEX[code]], { focusTab: true });
      sound?.playUiClick?.(820);
      return true;
    }
    return false;
  }

  function handleKeyup(e) {
    if (!open) return false;
    const flightAct = resolveKeyAction(e?.code, keyBindings);
    if (!flightAct) return false;
    heldKeyActions.delete(flightAct);
    syncLiveFeedback(boundStage?.getSimSnapshot?.());
    return true;
  }

  function feedGamepadInput(sample) {
    if (!open || !sample) return false;
    const stickMoved = Math.abs(sample.steerX || 0) > 0.08 || Math.abs(sample.steerY || 0) > 0.08;
    if (stickMoved) navFocusArmed = false;
    const hasActivity =
      stickMoved ||
      Boolean(sample.bank) ||
      (sample.boost || 0) > 0.05 ||
      (sample.brake || 0) > 0.05 ||
      Boolean(sample.fire || sample.lock || sample.rollDir || sample.nova || sample.comms || sample.camToggle);
    if (hasActivity && activeTab !== 'gamepad') selectTab('gamepad');
    padState.steerX = sample.steerX || 0;
    padState.steerY = sample.steerY || 0;
    padState.bank = sample.bank || 0;
    padState.boost = sample.boost || 0;
    padState.brake = sample.brake || 0;
    padState.fire = Boolean(sample.fire);
    padState.lock = Boolean(sample.lock);
    if (sample.rollDir) pendingRollDir = sample.rollDir;
    if (sample.nova) pendingNova = true;
    if (sample.comms) pendingComms = true;
    if (sample.camToggle) toggleTestCamera();
    syncLiveFeedback(boundStage?.getSimSnapshot?.());
    return true;
  }

  if (elOverlay) {
    for (const btn of getTabButtons()) {
      btn.addEventListener('click', () => {
        selectTab(btn.dataset.csTab, { focusTab: true });
        sound?.playUiClick?.(820);
      });
    }
    elBtnCam?.addEventListener('click', () => toggleTestCamera());
    elBtnClose?.addEventListener('click', () => closeModal({ restoreFocus: true }));
    elBtnRemap?.addEventListener('click', () => {
      closeModal({ restoreFocus: false });
      onOpenRemap();
    });
    const backdrop = elOverlay.querySelector?.('.cs-backdrop');
    backdrop?.addEventListener('pointerdown', () => {
      backdropPointerDown = true;
    });
    backdrop?.addEventListener('click', () => {
      if (backdropPointerDown) closeModal({ restoreFocus: true });
      backdropPointerDown = false;
    });
  }

  detectAzertyLayout(nav, (az) => {
    isAzerty = az;
    syncAllViews();
  });

  return {
    open: openModal,
    close: closeModal,
    isOpen: () => open,
    getActiveTab: () => activeTab,
    selectTab,
    cycleTab,
    handleKeydown,
    handleKeyup,
    handleEscape: () => (open ? closeModal({ restoreFocus: true }) : false),
    navigateGamepad,
    activateGamepad,
    backGamepad: () => (open ? closeModal({ restoreFocus: true }) : false),
    feedGamepadInput,
    sampleLiveFlightInput,
    toggleTestCamera,
    getTestStageElements: () => ({ canvas: $('cs-test-canvas'), container: $('cs-test-wrap') }),
    attachTestStage: (stage) => {
      boundStage = stage || null;
      if (open) {
        wireStageHooks();
        boundStage?.setActive?.(true);
      }
    },
    syncKeyBindings: (bindings) => {
      keyBindings = { ...DEFAULT_KEY_BINDINGS, ...(bindings || {}) };
      syncAllViews();
    },
    syncGamepadProfile: (family = 'xbox', isGeneric = false) => {
      gamepadFamily = family || 'xbox';
      gamepadGeneric = Boolean(isGeneric);
      syncAllViews();
    },
    syncSettings: (settings) => {
      if (settings?.keyBindings) keyBindings = { ...DEFAULT_KEY_BINDINGS, ...settings.keyBindings };
      syncAllViews();
    },
    setHighlightedAction,
  };
}
