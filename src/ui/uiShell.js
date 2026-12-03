import { blurActiveControl } from '../core/settings.js';
import { CMD } from '../core/commandBus.js';
import { detectAzertyLayout } from '../core/keyboardLayout.js';
import { getGamepadGlyphs } from '../core/gamepadProfile.js';
import { bindReplayFileInput, triggerBinaryDownload } from './replayFileIo.js';

export const START_BTNS = Object.freeze([
  'btn-play',
  'btn-start-level1',
  'btn-start-level2',
  'btn-start-level3',
  'btn-start-boss2',
  'btn-start-boss3',
  'btn-start-boss',
  'btn-watch-last-replay',
  'btn-import-replay',
  'btn-my-replays',
]);

export const END_BTNS = Object.freeze([
  'btn-retry-sector',
  'btn-replay',
  'btn-mission-select',
  'btn-next-sector',
  'btn-end-watch-replay',
  'btn-end-save-ibr2',
  'btn-end-import-ibr2',
  'btn-end-my-replays',
]);
export const PAUSE_BTNS = Object.freeze([
  'btn-pause-resume',
  'btn-pause-restart',
  'btn-pause-abort',
  'btn-pause-fullscreen',
]);

const SCOPE_BTNS = Object.freeze({
  start: START_BTNS,
  end: END_BTNS,
  pause: PAUSE_BTNS,
});

const START_BTN_OPTIONS = Object.freeze([
  ['btn-play', false],
  ['btn-start-level1', false],
  ['btn-start-boss', true],
  ['btn-start-level2', Object.freeze({ startLevel: 2 })],
  ['btn-start-boss2', Object.freeze({ startLevel: 2, jumpToBoss: true })],
  ['btn-start-level3', Object.freeze({ startLevel: 3 })],
  ['btn-start-boss3', Object.freeze({ startLevel: 3, jumpToBoss: true })],
  ['btn-replay', false],
]);

function isFocusableVisible(el) {
  if (!el || el.style?.display === 'none') return false;
  return !el.classList?.contains?.('is-hidden');
}

function applyControlsKeyLabels(doc, isAzerty) {
  const steerEl = doc?.getElementById?.('ctrl-steer-kbd');
  const rollEl = doc?.getElementById?.('ctrl-roll-kbd');
  if (steerEl) steerEl.textContent = isAzerty ? 'ZQSD (AZERTY) / ARROWS' : 'WASD / ZQSD / ARROWS';
  if (rollEl) {
    rollEl.textContent = isAzerty
      ? 'A / E (AZERTY) [Hold / 2\u00d7]'
      : 'Q / E (QWERTY) \u00b7 A / E (AZERTY) [Hold / 2\u00d7]';
  }
}

function setPillText(doc, id, text) {
  const el = doc?.getElementById?.(id);
  if (el) el.textContent = text;
}

/**
 * Unified DOM UI Shell:
 * - Exclusive DOM owner for menu/HUD button bindings, focus cycling, HUD status pills,
 *   AZERTY control labels, and top-level debug body classes.
 * - Emits all user interactions into `commandBus` without importing simulation or engines.
 */
export function createUiShell({
  commandBus,
  settingsPanel = null,
  pauseMenu = null,
  startScreen = null,
  endScreen = null,
  sectorBanner = null,
  photoOverlay = null,
  comms = null,
  isShadowInspectorOpen = () => false,
  isGiInspectorOpen = () => false,
  isAnalysisOpen = () => false,
  isSt4dOpen = () => false,
  isRevealOpen = () => false,
  exitReveal = () => {},
  doc = typeof document !== 'undefined' ? document : null,
  nav = globalThis.navigator,
} = {}) {
  let boundStartScreen = startScreen;
  let boundPauseMenu = pauseMenu;
  let boundReplayBar = null;
  let boundReplaysModal = null;

  function cycleFocus(scope, dir) {
    const ids = SCOPE_BTNS[scope];
    if (!ids || !doc?.getElementById) return null;
    const btns = ids.map((id) => doc.getElementById(id)).filter(isFocusableVisible);
    if (btns.length === 0) return null;
    const idx = btns.indexOf(doc.activeElement);
    const next = idx === -1 ? 0 : (idx + dir + btns.length) % btns.length;
    btns[next].focus?.();
    return btns[next];
  }

  function activateFocusedButton(scope) {
    const ids = SCOPE_BTNS[scope];
    if (!ids || !doc) return false;
    const activeEl = doc.activeElement;
    if (!activeEl || !ids.includes(activeEl.id) || !isFocusableVisible(activeEl)) return false;
    if (typeof activeEl.click === 'function') activeEl.click();
    return true;
  }

  function syncAudioPills({ bgmEnabled, muted }) {
    if (typeof bgmEnabled === 'boolean') setPillText(doc, 'bgm-pill', bgmEnabled ? 'BGM: ON' : 'BGM: OFF');
    if (typeof muted === 'boolean') setPillText(doc, 'sfx-pill', muted ? 'SFX: OFF' : 'SFX: ON');
    boundStartScreen?.syncAudioChips?.();
  }

  function syncInputModePill(mouseAim) {
    setPillText(doc, 'input-mode-pill', mouseAim ? 'MODE: MOUSE AIM' : 'MODE: KEYBOARD');
    boundStartScreen?.syncInputChip?.();
  }

  function syncGamepadProfile(family = 'xbox') {
    const refEl = doc?.getElementById?.('ctrl-gamepad-ref');
    if (refEl) {
      const g = getGamepadGlyphs(family);
      refEl.textContent = `${g.briefingFaces} · ${g.briefingShoulders} · ${g.briefingMeta}`;
    }
    boundStartScreen?.syncInputChip?.();
  }

  function setSt4dOpen(on) {
    doc?.body?.classList?.toggle('st4d-open', Boolean(on));
  }

  function bindClick(id, fn) {
    const el = doc?.getElementById?.(id);
    if (!el) return;
    el.addEventListener('click', () => {
      blurActiveControl();
      fn(el);
    });
  }

  function bindAllButtons() {
    if (!doc?.getElementById || !commandBus) return;
    for (let i = 0; i < START_BTN_OPTIONS.length; i++) {
      const [id, opts] = START_BTN_OPTIONS[i];
      bindClick(id, () => {
        const launchOpts = id === 'btn-play' ? (boundStartScreen?.getSelectedLaunchOpts?.() ?? opts) : opts;
        commandBus.dispatch(CMD.MISSION_START, launchOpts);
      });
    }
    bindClick('btn-photo-hud', () => commandBus.dispatch(CMD.PHOTO_TOGGLE));
    bindClick('btn-st4d-debug', () => commandBus.dispatch(CMD.DEBUG_TOGGLE_ST4D));
    bindClick('btn-analysis', () => commandBus.dispatch(CMD.DEBUG_TOGGLE_ANALYSIS));
    bindClick('btn-retry-sector', () => commandBus.dispatch(CMD.MISSION_RETRY));
    bindClick('btn-mission-select', () => commandBus.dispatch(CMD.MISSION_ABORT));
    bindClick('btn-next-sector', (el) => {
      const nextLvl = Number.parseInt(el.dataset?.nextLevel || '2', 10) || 2;
      commandBus.dispatch(CMD.MISSION_NEXT_SECTOR, nextLvl);
    });
    bindClick('input-mode-pill', () => commandBus.dispatch(CMD.INPUT_TOGGLE_MOUSE_AIM));
    bindClick('bgm-pill', () => commandBus.dispatch(CMD.AUDIO_TOGGLE_BGM));
    bindClick('sfx-pill', () => commandBus.dispatch(CMD.AUDIO_TOGGLE_MUTE));
    bindClick('comms-box', () => commandBus.dispatch(CMD.COMMS_DISMISS));

    bindClick('btn-watch-last-replay', () => commandBus.dispatch(CMD.REPLAY_WATCH_LAST));
    bindClick('btn-end-watch-replay', () => commandBus.dispatch(CMD.REPLAY_WATCH_LAST));
    bindClick('btn-end-save-ibr2', () => commandBus.dispatch(CMD.REPLAY_SAVE_IBR2));
    bindClick('btn-my-replays', () => commandBus.dispatch(CMD.REPLAY_OPEN_HISTORY));
    bindClick('btn-end-my-replays', () => commandBus.dispatch(CMD.REPLAY_OPEN_HISTORY));

    const openImportPicker = () => doc.getElementById('input-import-replay')?.click?.();
    bindClick('btn-import-replay', openImportPicker);
    bindClick('btn-end-import-ibr2', openImportPicker);
    bindReplayFileInput(doc.getElementById('input-import-replay'), {
      onBytes: (bytes, filename) => commandBus.dispatch(CMD.REPLAY_IMPORT_BYTES, { bytes, filename }),
      onError: () => boundStartScreen?.showReplayNotice?.('REPLAY IMPORT FAILED — COULD NOT READ FILE'),
    });
  }

  detectAzertyLayout(nav, (isAz) => applyControlsKeyLabels(doc, isAz));
  bindAllButtons();

  return {
    settingsPanel,
    endScreen,
    sectorBanner,
    photoOverlay,
    comms,
    attachStartScreen: (ctl) => {
      boundStartScreen = ctl;
    },
    attachPauseMenu: (menu) => {
      boundPauseMenu = menu;
      settingsPanel?.attachPauseMenu?.(menu);
    },
    attachReplayBar: (bar) => {
      boundReplayBar = bar || null;
    },
    attachReplaysModal: (modal) => {
      boundReplaysModal = modal || null;
    },
    openReplaysModal: () => Boolean(boundReplaysModal?.open?.()),
    closeReplaysModal: (opts) => Boolean(boundReplaysModal?.close?.(opts)),
    syncCloudStatus: (syncState) => {
      endScreen?.syncCloudStatus?.(syncState);
    },
    syncCloudBadge: (count) => {
      boundStartScreen?.syncCloudBadge?.(count);
    },
    get startScreen() {
      return boundStartScreen;
    },
    get pauseMenu() {
      return boundPauseMenu;
    },
    cycleFocus,
    activateFocusedButton,
    syncAudioPills,
    syncInputModePill,
    syncGamepadProfile,
    syncStartScreen: () => boundStartScreen?.syncAll?.(),
    syncReplayButtons: (forceHasReplay) => {
      boundStartScreen?.syncReplayButtons?.();
      endScreen?.syncReplayButtons?.(forceHasReplay);
    },
    showReplayNotice: (text) => boundStartScreen?.showReplayNotice?.(text),
    openImportPicker: () => doc?.getElementById?.('input-import-replay')?.click?.(),
    downloadReplayFile: (bytes, filename) => triggerBinaryDownload(doc, bytes, filename),
    setSt4dOpen,
    isProfilerOpen: () => Boolean(settingsPanel?.isProfilerOpen?.()),
    isSettingsOpen: () => Boolean(settingsPanel?.isSettingsOpen?.()),
    isPauseOpen: () => Boolean(boundPauseMenu?.isOpen?.()),
    isReplaysModalOpen: () => Boolean(boundReplaysModal?.isOpen?.()),
    isGamePaused: () => Boolean(boundPauseMenu?.isPaused?.()),
    isModalOpen: () =>
      Boolean(settingsPanel?.isSettingsOpen?.() || boundPauseMenu?.isOpen?.() || boundReplaysModal?.isOpen?.()),
    isShadowInspectorOpen: () => Boolean(isShadowInspectorOpen()),
    isGiInspectorOpen: () => Boolean(isGiInspectorOpen()),
    isAnalysisOpen: () => Boolean(isAnalysisOpen()),
    isSt4dOpen: () => Boolean(isSt4dOpen()),
    isRevealOpen: () => Boolean(isRevealOpen()),
    exitReveal: () => exitReveal(),
    handlePauseEscape: () => Boolean(boundPauseMenu?.handleEscape?.()),
    handleReplayEscape: () => Boolean(boundReplayBar?.handleEscape?.()),
    handleReplaysEscape: () => Boolean(boundReplaysModal?.handleEscape?.()),
    getSelectedMissionOpts: () => boundStartScreen?.getSelectedLaunchOpts?.() ?? false,
    handleDialogKeydown: (e) => {
      if (e?.code === 'Escape' && boundReplayBar?.handleEscape?.()) {
        e.preventDefault?.();
        return true;
      }
      if (boundReplaysModal?.isOpen?.()) return Boolean(boundReplaysModal.handleKeydown(e));
      return Boolean(boundPauseMenu?.handleDialogKeydown?.(e));
    },
    handleStartNavKey: (e) => Boolean(boundStartScreen?.handleStartNavKey?.(e)),
    navigateStartGamepad: (dx, dy) =>
      boundReplaysModal?.isOpen?.() ? null : (boundStartScreen?.navigateGamepad?.(dx, dy) ?? null),
    activateStartGamepad: () =>
      boundReplaysModal?.isOpen?.() ? false : Boolean(boundStartScreen?.activateGamepad?.()),
    navigatePauseGamepad: (dx, dy) => Boolean(boundPauseMenu?.navigateGamepad?.(dx, dy)),
    activatePauseGamepad: () => Boolean(boundPauseMenu?.activateGamepad?.()),
    backPauseGamepad: () => Boolean(boundPauseMenu?.backGamepad?.()),
    cyclePauseTab: (dir) => boundPauseMenu?.cycleTab?.(dir),
    dismissComms: () => Boolean(comms?.dismissComms?.()),
  };
}
