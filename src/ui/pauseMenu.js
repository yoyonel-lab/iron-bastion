import { blurActiveControl } from '../core/settings.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { formatPauseStatusChip } from './statusStrings.js';

export const PAUSE_TABS = Object.freeze(['graphics', 'controls', 'audio', 'system']);

const PAUSE_BGM_DUCK_GAIN = 0.3;
const PAUSE_BGM_RAMP_TC = 0.14;
const RESUME_BGM_RAMP_TC = 0.12;

function rampBgmDuck(sound, targetGain, timeConstant) {
  const engine = sound?.sound || sound;
  const ctx = engine?.ctx;
  const gainParam = engine?.bgmDuckGain?.gain;
  if (!ctx || !gainParam) return false;
  const now = ctx.currentTime || 0;
  gainParam.cancelScheduledValues(now);
  gainParam.setTargetAtTime(targetGain, now, timeConstant);
  return true;
}

function getDialogFocusable(container, doc) {
  if (!container?.querySelectorAll) return [];
  const nodes = [...container.querySelectorAll('button, input, select, summary, [tabindex]:not([tabindex="-1"])')];
  const unlocked = doc.body.classList.contains('debug-unlocked');
  return nodes.filter((el) => {
    if (el.disabled || el.classList.contains('is-hidden') || el.classList.contains('sr-control')) return false;
    if (el.closest?.('.is-hidden')) return false;
    return unlocked || !el.closest?.('.debug-only');
  });
}

/**
 * Screen 06 — Pause & Tabbed Settings Modal Controller.
 * Owns pause freeze state (`dt = 0`), smooth BGM ducking to 30%, 4 tabs
 * (Graphics / Controls / Audio / System), inline Abort Mission confirmation (`[Q]`),
 * `?debug=1` / `Ctrl+Shift+D` debug gate, and `role="dialog"` focus trap.
 */
export function createPauseMenuController({
  state,
  sound = null,
  doc = globalThis.document,
  win = globalThis.window,
  onPauseEnter = () => {},
  onPauseExit = () => {},
  onRestartSector = () => {},
  onAbortMission = () => {},
  onToggleFullscreen = () => {},
  onOpenSettings = () => {},
} = {}) {
  let open = false;
  let mode = 'pause';
  let activeTab = 'graphics';
  let abortConfirm = false;
  let debugUnlocked = Boolean(new URLSearchParams(win?.location?.search || '').get('debug') === '1');
  let returnFocusEl = null;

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

  function setAbortConfirm(next) {
    abortConfirm = Boolean(next);
    elBtnAbort.classList.toggle('is-confirming', abortConfirm);
    elBtnAbort.textContent = abortConfirm ? 'CONFIRM ABORT? [Q]' : 'ABORT MISSION';
    elBtnAbortCancel.classList.toggle('is-hidden', !abortConfirm);
  }

  function syncStatusHeader() {
    const isPauseMode = mode === 'pause';
    elTitle.textContent = isPauseMode ? 'PAUSED' : 'SETTINGS';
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
    const cur = state.fsm.current;
    if (state.attractMode || cur === GAME_STATE.TITLE || cur === GAME_STATE.PAUSED_PHOTO) return false;
    const caps = getStateCaps(cur);
    return Boolean(caps.started && !caps.ended);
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
        state.userPaused = true;
        sound?.silenceEngine?.();
        rampBgmDuck(sound, PAUSE_BGM_DUCK_GAIN, PAUSE_BGM_RAMP_TC);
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
    if (wasPause) {
      state.userPaused = false;
      rampBgmDuck(sound, 1.0, RESUME_BGM_RAMP_TC);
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

  function handleFocusTrapKey(e) {
    if (e.code !== 'Tab') return false;
    const list = getDialogFocusable(elCard, doc);
    if (list.length === 0) return false;
    const first = list[0];
    const last = list[list.length - 1];
    if (e.shiftKey && doc.activeElement === first) {
      e.preventDefault();
      last.focus();
      return true;
    }
    if (!e.shiftKey && doc.activeElement === last) {
      e.preventDefault();
      first.focus();
      return true;
    }
    return false;
  }

  function handleTabArrowKey(e) {
    if (!doc.activeElement?.classList?.contains('pause-tab')) return false;
    if (e.code !== 'ArrowRight' && e.code !== 'ArrowLeft') return false;
    e.preventDefault();
    cycleTab(e.code === 'ArrowRight' ? 1 : -1);
    return true;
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
    return handleFocusTrapKey(e) || handleTabArrowKey(e);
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
    syncStatusHeader,
    isOpen: () => open,
    isPaused: () => open && mode === 'pause',
    getMode: () => mode,
    getActiveTab: () => activeTab,
    isAbortConfirming: () => abortConfirm,
    isDebugUnlocked: () => debugUnlocked,
  };
}
