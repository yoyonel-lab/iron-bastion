// @ts-check
import { DEFAULT_KEY_BINDINGS, detectAzertyLayout, isAzertyLocale } from '../core/keyboardLayout.js';
import { blurActiveControl } from '../core/keyBindings.js';
import {
  SHOWCASE_TABS,
  collectActiveActions,
  createShowcaseView,
  formatTelemetryHud,
  mergeAxis,
  resolveDefaultShowcaseTab,
  resolveKeyAction,
} from './controlsShowcaseRender.js';

/** Re-exported tab constants and default-tab resolver from `controlsShowcaseRender.js`. */
export { SHOWCASE_TABS, resolveDefaultShowcaseTab };

/** @type {Record<string, number>} */
const DIGIT_TAB_INDEX = Object.freeze({ Digit1: 0, Digit2: 1, Digit3: 2 });
const ROLL_DOUBLE_TAP_MS = 280;

/**
 * Star Wing-inspired Interactive Controls Showcase & Live 3D Arwing Test-Flight Modal.
 * @param {object} [opts] Modal dependencies.
 * @param {Document} [opts.doc=globalThis.document] DOM document.
 * @param {Navigator} [opts.nav=globalThis.navigator] Navigator host.
 * @param {any} [opts.sound=null] UI audio feedback player.
 * @param {any} [opts.testStage=null] Lazy 3D Arwing test-flight stage.
 * @param {() => Record<string, any>} [opts.getSettings] Settings reader callback.
 * @param {() => boolean} [opts.isTouchEnabled] Touch mode predicate.
 * @param {() => boolean} [opts.isGamepadActive] Gamepad active predicate.
 * @param {() => string} [opts.getGamepadFamily] Gamepad family getter.
 * @param {() => boolean} [opts.getGamepadGeneric] Generic USB adapter predicate.
 * @param {() => void} [opts.onOpenRemap] Callback invoked when user clicks Remap button.
 * @param {() => void} [opts.onClose] Callback invoked when modal closes.
 * @returns {object} Controls showcase modal controller API.
 */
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
  onClose = () => {},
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
  /** @type {HTMLElement|null} */
  let returnFocusEl = null;
  let isAzerty = isAzertyLocale(nav);
  let keyBindings = { ...DEFAULT_KEY_BINDINGS, ...(getSettings()?.keyBindings || {}) };
  /** @type {string} */
  let gamepadFamily = getGamepadFamily() || 'xbox';
  let gamepadGeneric = Boolean(getGamepadGeneric());
  let hoverAction = null;
  let lastLiveKey = '';
  let boundStage = testStage;
  let navFocusArmed = false;
  let backdropPointerDown = false;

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

  /** @returns {HTMLElement[]} */
  const getTabButtons = () =>
    elOverlay?.querySelectorAll
      ? /** @type {HTMLElement[]} */ ([...elOverlay.querySelectorAll('.cs-tab[data-cs-tab]')])
      : [];
  const getActivePanel = () => $(`cs-panel-${activeTab}`);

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

  function toggleTestCamera() {
    const mode = boundStage?.toggleCamera?.() || 'chase';
    if (elBtnCam) elBtnCam.textContent = mode === 'hero' ? 'CAM: HERO' : 'CAM: CHASE';
    sound?.playUiClick?.(820);
    return mode;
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

  const view = createShowcaseView({
    doc,
    elOverlay,
    elCallout,
    elStatusChip,
    sound,
    getCtx,
    getActiveTab: () => activeTab,
    getActivePanel,
    isOpen: () => open,
    selectTab: (t, o) => selectTab(t, o),
    onTriggerDemo: (a) => boundStage?.triggerDemo?.(a),
    onHighlightAction: (a) => setHighlightedAction(a),
    mouseState,
    touchState,
    onTouchAction: applyTouchCadAction,
    onClearTouch: clearTouchState,
    onPendingNova: () => {
      pendingNova = true;
    },
  });

  function setHighlightedAction(action) {
    hoverAction = action || null;
    view.applyHighlightSet(hoverAction ? new Set([hoverAction]) : new Set());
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
    view.applyHighlightSet(nextSet);
  }

  function selectTab(tabId, { focusTab = false } = {}) {
    if (!SHOWCASE_TABS.includes(tabId)) return activeTab;
    activeTab = tabId;
    view.ensureGridFresh(tabId);
    view.applyTabSelectionDom(tabId, getTabButtons(), elBody, focusTab);
    view.syncModeChip();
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
    view.mountDiagrams();
    if (!open) returnFocusEl = /** @type {HTMLElement|null} */ (doc?.activeElement || null);
    open = true;
    resetLiveInputs();
    const targetTab =
      tab && SHOWCASE_TABS.includes(tab)
        ? tab
        : resolveDefaultShowcaseTab({ isTouch: isTouchEnabled(), isGamepad: isGamepadActive() });
    view.syncAllViews(hoverAction);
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
    onClose();
    setHighlightedAction(null);
    elOverlay.classList.remove('active');
    elOverlay.setAttribute('aria-hidden', 'true');
    if (restoreFocus && returnFocusEl && returnFocusEl !== doc?.body && returnFocusEl.isConnected !== false) {
      returnFocusEl.focus?.();
    } else if (doc?.activeElement && doc.activeElement !== doc.body) {
      /** @type {HTMLElement} */ (doc.activeElement).blur?.();
    } else {
      blurActiveControl();
    }
    returnFocusEl = null;
    sound?.playUiClick?.(560);
    return true;
  }

  const getControls = () => view.getFocusableControls(getTabButtons(), [elBtnCam, elBtnRemap, elBtnClose]);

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
    const controls = getControls();
    if (controls.length === 0) return false;
    navFocusArmed = true;
    const active = doc?.activeElement;
    if (active?.classList?.contains?.('cs-tab') && dx !== 0) {
      cycleTab(dx > 0 ? 1 : -1, { focusTab: true });
      return true;
    }
    const idx = controls.indexOf(active);
    if (idx === -1) return Boolean(view.focusControl(controls[0]));
    const stride = dy !== 0 && active?.classList?.contains?.('cs-maneuver-row') ? 2 : 1;
    const step = (dy !== 0 ? dy : dx) > 0 ? stride : -stride;
    return Boolean(view.focusControl(controls[(idx + step + controls.length) % controls.length]));
  }

  function activateGamepad() {
    if (!open || !navFocusArmed) return false;
    const el = /** @type {HTMLElement|null} */ (doc?.activeElement || null);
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
      return view.handleTabOrEdgeKey(code, Boolean(e.shiftKey), getTabButtons(), [
        elBtnCam,
        elBtnRemap,
        elBtnClose,
      ]);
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
    view.syncAllViews(hoverAction);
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
      view.syncAllViews(hoverAction);
    },
    syncGamepadProfile: (family = 'xbox', isGeneric = false) => {
      gamepadFamily = family || 'xbox';
      gamepadGeneric = Boolean(isGeneric);
      view.syncAllViews(hoverAction);
    },
    syncSettings: (settings) => {
      if (settings?.keyBindings) keyBindings = { ...DEFAULT_KEY_BINDINGS, ...settings.keyBindings };
      view.syncAllViews(hoverAction);
    },
    setHighlightedAction,
  };
}
