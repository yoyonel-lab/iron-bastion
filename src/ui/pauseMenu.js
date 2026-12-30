// @ts-check
import { blurActiveControl } from '../core/keyBindings.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { SESSION_EVENT, SESSION_STATE, getSessionCaps, syncLegacySessionFlags } from '../core/sessionFsm.js';
import { isAzertyLocale, detectAzertyLayout } from '../core/keyboardLayout.js';
import { formatPauseStatusChip } from './statusStrings.js';
import {
  navigateDialogKey,
  stepDialogGamepad,
  activateDialogControl,
  getVisibleDialogControls,
} from './menuNav.js';

/** Ordered list of Screen 06 Pause/Settings tab identifiers. */
export const PAUSE_TABS = Object.freeze(['graphics', 'controls', 'audio', 'ship', 'system']);

/**
 * Screen 06 — Pause & Tabbed Settings Modal Controller.
 * @param {object} opts Controller dependencies.
 * @param {any} opts.state Mutable simulation state.
 * @param {any} [opts.sessionFsm=null] Optional session FSM (`LIVE_PLAY`/`LIVE_PAUSED`/replay).
 * @param {any} [opts.sound=null] Optional audio controller.
 * @param {Document} [opts.doc=globalThis.document] DOM document.
 * @param {Window} [opts.win=globalThis.window] Window host.
 * @param {() => void} [opts.onPauseEnter] Hook invoked when entering pause mode.
 * @param {() => void} [opts.onPauseExit] Hook invoked when leaving pause mode.
 * @param {() => void} [opts.onRestartSector] Hook invoked on Restart Sector click.
 * @param {() => void} [opts.onAbortMission] Hook invoked on confirmed Abort/Exit Replay.
 * @param {() => void} [opts.onToggleFullscreen] Hook invoked on Fullscreen button or `F11`.
 * @param {() => void} [opts.onOpenSettings] Hook invoked whenever the modal opens.
 * @param {(open: boolean, activeTab: string) => void} [opts.onTabChange] Hook invoked on tab switch or modal close.
 * @returns {object} Pause/Settings modal controller API.
 */
export function createPauseMenuController(
  {
    state,
    sessionFsm = null,
    sound = null,
    doc = globalThis.document,
    win = globalThis.window,
    onPauseEnter = () => {},
    onPauseExit = () => {},
    onRestartSector = () => {},
    onAbortMission = () => {},
    onToggleFullscreen = () => {},
    onOpenSettings = () => {},
    onTabChange = () => {},
  } = /** @type {any} */ ({})
) {
  const $ = (id) => doc.getElementById(id);
  let open = false,
    mode = 'pause',
    pausedByModal = false,
    activeTab = 'graphics',
    abortConfirm = false;
  let debugUnlocked = new URLSearchParams(win?.location?.search || '').get('debug') === '1';
  let returnFocusEl = null;
  let lastModifiedControl = null;
  let lastModifiedTab = null;
  let isAzerty = isAzertyLocale(win?.navigator);
  detectAzertyLayout(win?.navigator, (az) => {
    isAzerty = az;
    if (abortConfirm && elBtnAbort) elBtnAbort.textContent = az ? 'CONFIRM ABORT? [A]' : 'CONFIRM ABORT? [Q]';
  });

  const elOverlay = $('pause-screen'),
    elCard = $('settings-drawer'),
    elTitle = $('pause-title'),
    elChip = $('pause-mission-chip'),
    elEscHint = $('pause-esc-hint');
  const elBtnResume = $('btn-pause-resume'),
    elBtnRestart = $('btn-pause-restart'),
    elBtnAbort = $('btn-pause-abort'),
    elBtnAbortCancel = $('btn-pause-abort-cancel'),
    elBtnFs = $('btn-pause-fullscreen'),
    elDebugHint = $('sys-debug-hint');

  function syncDebugGate() {
    doc.body.classList.toggle('debug-unlocked', debugUnlocked);
    elDebugHint.classList.toggle('is-hidden', debugUnlocked);
  }

  function setDebugUnlocked(force) {
    debugUnlocked = typeof force === 'boolean' ? force : !debugUnlocked;
    syncDebugGate();
    return debugUnlocked;
  }

  function getAbortLabel(confirming) {
    const isReplay = Boolean(sessionFsm?.isReplaySession?.());
    if (!confirming) return isReplay ? 'EXIT REPLAY' : 'ABORT MISSION';
    return `${isReplay ? 'CONFIRM EXIT?' : 'CONFIRM ABORT?'} ${isAzerty ? '[A]' : '[Q]'}`;
  }

  function setAbortConfirm(next) {
    abortConfirm = Boolean(next);
    elBtnAbort.classList.toggle('is-confirming', abortConfirm);
    elBtnAbort.textContent = getAbortLabel(abortConfirm);
    elBtnAbortCancel.classList.toggle('is-hidden', !abortConfirm);
  }

  const resolveHeaderTitle = (isPauseMode, isReplay) => {
    if (!isPauseMode) return 'SETTINGS';
    if (isReplay) return 'REPLAY PAUSED';
    return state.takeoverMode ? 'PRACTICE PAUSED' : 'PAUSED';
  };

  function syncStatusHeader() {
    const isPauseMode = mode === 'pause';
    const isReplay = Boolean(sessionFsm?.isReplaySession?.());
    elTitle.textContent = resolveHeaderTitle(isPauseMode, isReplay);
    elEscHint.textContent = isPauseMode ? 'ESC = RESUME' : 'ESC = CLOSE';
    elChip.textContent = isPauseMode
      ? formatPauseStatusChip({
          level: state.level || 1,
          phase: state.fsm.activePhase || state.phase || 1,
          simTime: state.simTime || 0,
          score: state.score || 0,
          takeoverMode: Boolean(state.takeoverMode),
        })
      : 'PRE-FLIGHT CONFIGURATION';
    if (typeof elBtnResume.replaceChildren === 'function') {
      const kbd = doc.createElement('kbd');
      kbd.textContent = 'ESC';
      elBtnResume.replaceChildren(isPauseMode ? 'RESUME ' : 'CLOSE ', kbd);
    } else elBtnResume.textContent = isPauseMode ? 'RESUME [ESC]' : 'CLOSE [ESC]';
    elBtnRestart.classList.toggle('is-hidden', !isPauseMode);
    elBtnAbort.classList.toggle('is-hidden', !isPauseMode);
    if (!isPauseMode) setAbortConfirm(false);
    else {
      elBtnRestart.textContent = isReplay ? 'RESTART REPLAY' : 'RESTART SECTOR';
      elBtnAbort.textContent = getAbortLabel(abortConfirm);
    }
  }

  function selectTab(tabId) {
    if (!PAUSE_TABS.includes(tabId)) return activeTab;
    activeTab = tabId;
    for (const tab of /** @type {Iterable<HTMLElement>} */ (doc.querySelectorAll('.pause-tab'))) {
      const on = tab.dataset.tab === tabId;
      tab.classList.toggle('on', on);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    for (const id of PAUSE_TABS) $(`pause-tab-${id}`).classList.toggle('is-hidden', id !== tabId);
    onTabChange(open, activeTab);
    return activeTab;
  }

  function cycleTab(dir) {
    const next = PAUSE_TABS[(PAUSE_TABS.indexOf(activeTab) + dir + PAUSE_TABS.length) % PAUSE_TABS.length];
    selectTab(next);
    /** @type {HTMLElement|null} */ (doc.querySelector?.(`.pause-tab[data-tab="${next}"]`))?.focus();
    return next;
  }

  function canPauseCurrentState() {
    if (state.session && !getSessionCaps(state.session.current).canOpenPause) return false;
    const cur = state.fsm.current;
    if (state.attractMode || cur === GAME_STATE.TITLE || cur === GAME_STATE.PAUSED_PHOTO) return false;
    if (state.session?.current === SESSION_STATE.REPLAY_ENDED) return true;
    const caps = getStateCaps(cur);
    return Boolean(caps.started && !caps.ended);
  }

  function applyPauseState(paused) {
    if (sessionFsm) {
      if (paused) pausedByModal = sessionFsm.dispatch(SESSION_EVENT.PAUSE);
      else if (pausedByModal || sessionFsm.getState() === SESSION_STATE.LIVE_PAUSED) {
        sessionFsm.dispatch(SESSION_EVENT.RESUME);
        pausedByModal = false;
      }
      return;
    }
    pausedByModal = paused;
    syncLegacySessionFlags(state, { userPaused: paused });
  }

  function resolveTrackedSettingControl(target, eventType) {
    if (!open || mode !== 'pause' || !target) return null;
    const el = target.closest?.('input, select, button') || target;
    const tag = el?.tagName?.toUpperCase?.();
    if (eventType === 'click' ? tag !== 'BUTTON' : tag !== 'INPUT' && tag !== 'SELECT') return null;
    if (
      el.classList?.contains?.('pause-tab') ||
      el.classList?.contains?.('ship-cam-btn') ||
      el === elBtnResume ||
      el === elBtnRestart ||
      el === elBtnAbort ||
      el === elBtnAbortCancel ||
      el === elBtnFs ||
      el.closest?.('.pause-foot, .pause-head, .pause-tabs, .ship-hsl-editor')
    )
      return null;
    return el;
  }

  function recordModifiedControl(e) {
    const el = resolveTrackedSettingControl(e?.target, e?.type);
    if (!el) return;
    lastModifiedControl = el;
    const panelId = el.closest?.('.pause-tabpanel')?.id || '';
    const tab = panelId.startsWith('pause-tab-') ? panelId.slice('pause-tab-'.length) : activeTab;
    lastModifiedTab = PAUSE_TABS.includes(tab) ? tab : activeTab;
  }

  function resolveRestorableFocus() {
    if (mode !== 'pause' || !lastModifiedControl || lastModifiedTab !== activeTab) return null;
    const el = lastModifiedControl;
    if (el.isConnected === false || el.disabled) return null;
    if (!debugUnlocked && el.closest?.('.debug-only')) return null;
    const details = el.closest?.('details');
    if (details && details.open === false) details.open = true;
    if (el.classList?.contains?.('is-hidden') || el.closest?.('.is-hidden')) return null;
    return el;
  }

  function openModal(nextMode) {
    const wasOpen = open;
    mode = nextMode;
    open = true;
    setAbortConfirm(false);
    syncStatusHeader();
    selectTab(activeTab);
    syncDebugGate();
    if (!wasOpen) {
      returnFocusEl = doc.activeElement;
      if (mode === 'pause') {
        applyPauseState(true);
        sound?.silenceEngine?.();
        sound?.setPauseDuck?.(true);
        onPauseEnter();
      }
      onOpenSettings();
    }
    elOverlay.classList.add('active');
    elOverlay.setAttribute('aria-hidden', 'false');
    elCard.classList.add('open');
    doc.body.classList.toggle('game-paused', mode === 'pause');
    const restoreEl = resolveRestorableFocus();
    if (restoreEl) {
      restoreEl.focus?.();
      restoreEl.scrollIntoView?.({ block: 'nearest' });
    } else {
      elBtnResume.focus();
    }
    return true;
  }

  function closeModal({ restoreFocus = true } = {}) {
    if (!open) return false;
    const wasPause = mode === 'pause';
    open = false;
    setAbortConfirm(false);
    elOverlay.classList.remove('active');
    elOverlay.setAttribute('aria-hidden', 'true');
    elCard.classList.remove('open');
    doc.body.classList.remove('game-paused');
    onTabChange(false, activeTab);
    if (wasPause) {
      applyPauseState(false);
      sound?.setPauseDuck?.(false);
      onPauseExit();
    }
    if (restoreFocus && returnFocusEl && returnFocusEl !== doc.body)
      /** @type {HTMLElement} */ (returnFocusEl).focus();
    else blurActiveControl();
    returnFocusEl = null;
    return false;
  }

  const togglePause = (force) =>
    !(typeof force === 'boolean' ? force : !open)
      ? closeModal()
      : canPauseCurrentState()
        ? openModal('pause')
        : false;
  const toggleSettings = (force) => {
    const nextOpen = typeof force === 'boolean' ? force : !open;
    if (!nextOpen) return closeModal();
    if (state.session?.current === SESSION_STATE.REPLAY_SEEKING) return false;
    return openModal(canPauseCurrentState() ? 'pause' : 'settings');
  };

  function openSettingsTab(tabId = 'controls', focusId = null) {
    if (state.session?.current === SESSION_STATE.REPLAY_SEEKING) return false;
    if (PAUSE_TABS.includes(tabId)) activeTab = tabId;
    if (!open) openModal(canPauseCurrentState() ? 'pause' : 'settings');
    else selectTab(activeTab);
    const panel = $(`pause-tab-${activeTab}`);
    const preferred = /** @type {HTMLButtonElement|null} */ (focusId ? $(focusId) : null);
    const target =
      preferred && !preferred.disabled && !preferred.classList?.contains?.('is-hidden')
        ? preferred
        : getVisibleDialogControls(panel, doc)[0] || null;
    if (target) {
      target.focus?.();
      target.scrollIntoView?.({ block: 'nearest' });
    }
    return true;
  }

  function clearLastModified() {
    lastModifiedControl = null;
    lastModifiedTab = null;
  }

  function confirmAbort() {
    clearLastModified();
    closeModal({ restoreFocus: false });
    onAbortMission();
  }

  function handleDialogKeydown(e) {
    if (e.code === 'KeyD' && (e.ctrlKey || e.metaKey) && e.shiftKey) {
      e.preventDefault();
      setDebugUnlocked();
      return true;
    }
    if (!open) return false;
    if (e.code === 'F11') {
      e.preventDefault();
      onToggleFullscreen();
      return true;
    }
    if (e.code === 'KeyQ' && mode === 'pause' && abortConfirm) {
      e.preventDefault();
      confirmAbort();
      return true;
    }
    return navigateDialogKey(e, {
      container: elCard,
      doc,
      cycleTab,
      isAbortConfirming: mode === 'pause' && abortConfirm,
      sound,
    });
  }

  function bindEvents() {
    for (const tab of /** @type {Iterable<HTMLElement>} */ (doc.querySelectorAll('.pause-tab')))
      tab.addEventListener('click', () => selectTab(tab.dataset.tab));
    elBtnResume.addEventListener('click', () => closeModal());
    elBtnRestart.addEventListener('click', () => {
      clearLastModified();
      closeModal({ restoreFocus: false });
      onRestartSector();
    });
    elBtnAbort.addEventListener('click', () => (!abortConfirm ? setAbortConfirm(true) : confirmAbort()));
    elBtnAbortCancel.addEventListener('click', () => {
      setAbortConfirm(false);
      elBtnAbort.focus();
    });
    elBtnFs.addEventListener('click', () => onToggleFullscreen());
    $('btn-rotate-pause')?.addEventListener('click', () => togglePause(true));
    elOverlay.addEventListener('click', (e) => {
      if (e.target === elOverlay) closeModal();
    });
    for (const evt of ['input', 'change', 'click']) elCard.addEventListener(evt, recordModifiedControl);
  }

  function backGamepad() {
    if (!open) return false;
    if (abortConfirm) {
      setAbortConfirm(false);
      elBtnAbort.focus?.();
      sound?.playUiClick?.(620);
      return true;
    }
    const openDetails = /** @type {HTMLDetailsElement|null} */ (
      doc.getElementById?.(`pause-tab-${activeTab}`)?.querySelector?.('details.adv-details[open]')
    );
    if (openDetails) {
      openDetails.open = false;
      /** @type {HTMLElement|null} */ (openDetails.querySelector?.('summary'))?.focus?.();
      sound?.playUiClick?.(620);
      return true;
    }
    closeModal();
    return true;
  }

  bindEvents();
  syncDebugGate();

  return {
    togglePause,
    toggleSettings,
    openSettingsTab,
    closeModal,
    selectTab,
    cycleTab,
    setDebugUnlocked,
    handleDialogKeydown,
    handleEscape: backGamepad,
    navigateGamepad: (dx, dy) =>
      open ? stepDialogGamepad(dx, dy, { container: elCard, doc, cycleTab, sound }) : false,
    activateGamepad: () => {
      if (!open) return false;
      const active = /** @type {HTMLElement|null} */ (doc?.activeElement || null);
      return active && getVisibleDialogControls(elCard, doc).includes(active)
        ? activateDialogControl(active, sound)
        : false;
    },
    backGamepad,
    syncStatusHeader,
    isOpen: () => open,
    isPaused: () => open && mode === 'pause',
    getMode: () => mode,
    getActiveTab: () => activeTab,
    isAbortConfirming: () => abortConfirm,
    isDebugUnlocked: () => debugUnlocked,
  };
}
