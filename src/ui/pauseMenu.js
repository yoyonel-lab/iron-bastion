import { blurActiveControl } from '../core/settings.js';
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

export const PAUSE_TABS = Object.freeze(['graphics', 'controls', 'audio', 'ship', 'system']);

/**
 * Screen 06 — Pause & Tabbed Settings Modal Controller.
 * Owns pause freeze state (`dt = 0`), smooth BGM ducking to 30%, 4 tabs
 * (Graphics / Controls / Audio / System), inline Abort Mission confirmation (`[Q]`),
 * `?debug=1` / `Ctrl+Shift+D` debug gate, and `role="dialog"` focus trap.
 */
export function createPauseMenuController({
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
} = {}) {
  let open = false;
  let mode = 'pause';
  let pausedByModal = false;
  let activeTab = 'graphics';
  let abortConfirm = false;
  let debugUnlocked = Boolean(new URLSearchParams(win?.location?.search || '').get('debug') === '1');
  let returnFocusEl = null;
  let isAzerty = isAzertyLocale(win?.navigator);
  detectAzertyLayout(win?.navigator, (az) => {
    isAzerty = az;
    if (abortConfirm && elBtnAbort) elBtnAbort.textContent = az ? 'CONFIRM ABORT? [A]' : 'CONFIRM ABORT? [Q]';
  });

  const elOverlay = doc.getElementById('pause-screen');
  const elCard = doc.getElementById('settings-drawer');
  const elTitle = doc.getElementById('pause-title');
  const elChip = doc.getElementById('pause-mission-chip');
  const elEscHint = doc.getElementById('pause-esc-hint');
  const elBtnResume = doc.getElementById('btn-pause-resume');
  const elBtnRestart = doc.getElementById('btn-pause-restart');
  const elBtnAbort = doc.getElementById('btn-pause-abort');
  const elBtnAbortCancel = doc.getElementById('btn-pause-abort-cancel');
  const elBtnFs = doc.getElementById('btn-pause-fullscreen');
  const elDebugHint = doc.getElementById('sys-debug-hint');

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
    const keyHint = isAzerty ? '[A]' : '[Q]';
    return isReplay ? `CONFIRM EXIT? ${keyHint}` : `CONFIRM ABORT? ${keyHint}`;
  }

  function setAbortConfirm(next) {
    abortConfirm = Boolean(next);
    elBtnAbort.classList.toggle('is-confirming', abortConfirm);
    elBtnAbort.textContent = getAbortLabel(abortConfirm);
    elBtnAbortCancel.classList.toggle('is-hidden', !abortConfirm);
  }

  function syncStatusHeader() {
    const isPauseMode = mode === 'pause';
    const isReplay = Boolean(sessionFsm?.isReplaySession?.());
    elTitle.textContent = isPauseMode ? (isReplay ? 'REPLAY PAUSED' : 'PAUSED') : 'SETTINGS';
    elEscHint.textContent = isPauseMode ? 'ESC = RESUME' : 'ESC = CLOSE';
    elChip.textContent = isPauseMode
      ? formatPauseStatusChip({
          level: state.level || 1,
          phase: state.fsm.activePhase || state.phase || 1,
          simTime: state.simTime || 0,
          score: state.score || 0,
        })
      : 'PRE-FLIGHT CONFIGURATION';
    if (typeof elBtnResume.replaceChildren === 'function') {
      const kbd = doc.createElement('kbd');
      kbd.textContent = 'ESC';
      elBtnResume.replaceChildren(isPauseMode ? 'RESUME ' : 'CLOSE ', kbd);
    } else {
      elBtnResume.textContent = isPauseMode ? 'RESUME [ESC]' : 'CLOSE [ESC]';
    }
    elBtnRestart.classList.toggle('is-hidden', !isPauseMode);
    elBtnAbort.classList.toggle('is-hidden', !isPauseMode);
    if (!isPauseMode) setAbortConfirm(false);
    else elBtnAbort.textContent = getAbortLabel(abortConfirm);
  }

  function selectTab(tabId) {
    if (!PAUSE_TABS.includes(tabId)) return activeTab;
    activeTab = tabId;
    for (const tab of doc.querySelectorAll('.pause-tab')) {
      const on = tab.dataset.tab === tabId;
      tab.classList.toggle('on', on);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    for (const id of PAUSE_TABS) {
      doc.getElementById(`pause-tab-${id}`).classList.toggle('is-hidden', id !== tabId);
    }
    onTabChange(open, activeTab);
    return activeTab;
  }

  function cycleTab(dir) {
    const idx = PAUSE_TABS.indexOf(activeTab);
    const next = PAUSE_TABS[(idx + dir + PAUSE_TABS.length) % PAUSE_TABS.length];
    selectTab(next);
    doc.querySelector?.(`.pause-tab[data-tab="${next}"]`)?.focus();
    return next;
  }

  function canPauseCurrentState() {
    if (state.session && !getSessionCaps(state.session.current).canOpenPause) return false;
    const cur = state.fsm.current;
    if (state.attractMode || cur === GAME_STATE.TITLE || cur === GAME_STATE.PAUSED_PHOTO) return false;
    const caps = getStateCaps(cur);
    return Boolean(caps.started && !caps.ended);
  }

  function applyPauseState(paused) {
    if (sessionFsm) {
      if (paused) {
        pausedByModal = sessionFsm.dispatch(SESSION_EVENT.PAUSE);
      } else if (pausedByModal || sessionFsm.getState() === SESSION_STATE.LIVE_PAUSED) {
        sessionFsm.dispatch(SESSION_EVENT.RESUME);
        pausedByModal = false;
      }
      return;
    }
    pausedByModal = paused;
    syncLegacySessionFlags(state, { userPaused: paused });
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
    elBtnResume.focus();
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
    if (restoreFocus && returnFocusEl && returnFocusEl !== doc.body) {
      returnFocusEl.focus();
    } else {
      blurActiveControl();
    }
    returnFocusEl = null;
    return false;
  }

  function togglePause(force) {
    const wantOpen = typeof force === 'boolean' ? force : !open;
    if (!wantOpen) return closeModal();
    if (!canPauseCurrentState()) return false;
    return openModal('pause');
  }

  function toggleSettings(force) {
    const wantOpen = typeof force === 'boolean' ? force : !open;
    if (!wantOpen) return closeModal();
    return openModal(canPauseCurrentState() ? 'pause' : 'settings');
  }

  function confirmAbort() {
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
    for (const tab of doc.querySelectorAll('.pause-tab')) {
      tab.addEventListener('click', () => selectTab(tab.dataset.tab));
    }
    elBtnResume.addEventListener('click', () => closeModal());
    elBtnRestart.addEventListener('click', () => {
      closeModal({ restoreFocus: false });
      onRestartSector();
    });
    elBtnAbort.addEventListener('click', () => {
      if (!abortConfirm) {
        setAbortConfirm(true);
        return;
      }
      confirmAbort();
    });
    elBtnAbortCancel.addEventListener('click', () => {
      setAbortConfirm(false);
      elBtnAbort.focus();
    });
    elBtnFs.addEventListener('click', () => onToggleFullscreen());
    doc.getElementById('btn-rotate-pause')?.addEventListener('click', () => togglePause(true));
    elOverlay.addEventListener('click', (e) => {
      if (e.target === elOverlay) closeModal();
    });
  }

  function navigateGamepad(dx, dy) {
    if (!open) return false;
    return stepDialogGamepad(dx, dy, { container: elCard, doc, cycleTab, sound });
  }

  function activateGamepad() {
    if (!open) return false;
    const controls = getVisibleDialogControls(elCard, doc);
    const active = doc?.activeElement || null;
    if (!active || !controls.includes(active)) return false;
    return activateDialogControl(active, sound);
  }

  function backGamepad() {
    if (!open) return false;
    if (abortConfirm) {
      setAbortConfirm(false);
      elBtnAbort.focus?.();
      sound?.playUiClick?.(620);
      return true;
    }
    const tabPane = doc.getElementById?.(`pause-tab-${activeTab}`);
    const openDetails = tabPane?.querySelector?.('details.adv-details[open]');
    if (openDetails) {
      openDetails.open = false;
      openDetails.querySelector?.('summary')?.focus?.();
      sound?.playUiClick?.(620);
      return true;
    }
    closeModal();
    return true;
  }

  function handleEscape() {
    return backGamepad();
  }

  bindEvents();
  syncDebugGate();

  return {
    togglePause,
    toggleSettings,
    closeModal,
    selectTab,
    cycleTab,
    setDebugUnlocked,
    handleDialogKeydown,
    handleEscape,
    navigateGamepad,
    activateGamepad,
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
