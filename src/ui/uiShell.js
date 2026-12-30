// @ts-check
import { DEFAULT_KEY_BINDINGS, blurActiveControl } from '../core/keyBindings.js';
import { CMD } from '../core/commandBus.js';
import { buildControlKeyBadges, detectAzertyLayout, isAzertyLocale } from '../core/keyboardLayout.js';
import { getGamepadGlyphs } from '../core/gamepadProfile.js';
import { bindReplayFileInput, triggerBinaryDownload } from './replayFileIo.js';

/** Focusable Start Screen button IDs for legacy linear focus cycling. */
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
/** Focusable End Screen button IDs for focus cycling. */
export const END_BTNS = Object.freeze([
  'btn-retry-sector',
  'btn-replay',
  'btn-mission-select',
  'btn-next-sector',
  'btn-end-watch-replay',
  'btn-end-save-ibr2',
  'btn-end-challenge-ghost',
  'btn-end-copy-challenge',
  'btn-end-import-ibr2',
  'btn-end-my-replays',
]);
/** Focusable Pause Modal footer button IDs. */
export const PAUSE_BTNS = Object.freeze([
  'btn-pause-resume',
  'btn-pause-restart',
  'btn-pause-abort',
  'btn-pause-fullscreen',
]);
const SCOPE_BTNS = Object.freeze({ start: START_BTNS, end: END_BTNS, pause: PAUSE_BTNS });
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
const DIRECT_CMD_CLICKS = Object.freeze([
  ['btn-photo-hud', CMD.PHOTO_TOGGLE],
  ['btn-st4d-debug', CMD.DEBUG_TOGGLE_ST4D],
  ['btn-analysis', CMD.DEBUG_TOGGLE_ANALYSIS],
  ['btn-retry-sector', CMD.MISSION_RETRY],
  ['btn-mission-select', CMD.MISSION_ABORT],
  ['input-mode-pill', CMD.INPUT_TOGGLE_MOUSE_AIM],
  ['bgm-pill', CMD.AUDIO_TOGGLE_BGM],
  ['sfx-pill', CMD.AUDIO_TOGGLE_MUTE],
  ['comms-box', CMD.COMMS_DISMISS],
  ['btn-watch-last-replay', CMD.REPLAY_WATCH_LAST],
  ['btn-end-watch-replay', CMD.REPLAY_WATCH_LAST],
  ['btn-end-save-ibr2', CMD.REPLAY_SAVE_IBR2],
  ['btn-end-challenge-ghost', CMD.REPLAY_CHALLENGE_GHOST],
  ['btn-end-copy-challenge', CMD.REPLAY_COPY_CHALLENGE],
  ['btn-my-replays', CMD.REPLAY_OPEN_HISTORY],
  ['btn-end-my-replays', CMD.REPLAY_OPEN_HISTORY],
]);

const isFocusableVisible = (el) =>
  Boolean(el && el.style?.display !== 'none' && !el.classList?.contains?.('is-hidden'));
const setPillText = (doc, id, text) => {
  const el = doc?.getElementById?.(id);
  if (el) el.textContent = text;
};
const setKbdBadges = (doc, id, items, fallbackText = items.join(' · ')) => {
  const el = doc?.getElementById?.(id);
  if (!el) return;
  if (typeof doc.createElement === 'function' && typeof el.replaceChildren === 'function') {
    el.replaceChildren(
      ...items.map((t) => {
        const k = doc.createElement('kbd');
        k.textContent = t;
        return k;
      })
    );
  } else {
    el.textContent = fallbackText;
  }
};

function applyControlsKeyLabels(doc, isAzerty, keyBindings = DEFAULT_KEY_BINDINGS) {
  const b = buildControlKeyBadges(keyBindings, isAzerty);
  setKbdBadges(doc, 'ctrl-steer-kbd', b.steer, b.steerText);
  setKbdBadges(doc, 'ctrl-fire-kbd', b.fireRef);
  setKbdBadges(doc, 'ctrl-roll-kbd', b.roll, b.rollText);
  setKbdBadges(doc, 'ctrl-boost-kbd', b.boost);
  setKbdBadges(doc, 'ctrl-nova-kbd', b.novaRef);
  setKbdBadges(doc, 'ctrl-photo-kbd', b.photoRef);
}

/**
 * Unified DOM UI Shell: menu/HUD button bindings, focus cycling, HUD status pills & commandBus dispatch.
 * @param {object} [opts] Shell dependencies and lazy controller attachments.
 * @param {any} [opts.commandBus] Command dispatcher.
 * @param {any} [opts.settingsPanel=null] Settings/profiler controller.
 * @param {any} [opts.pauseMenu=null] Pause/Settings modal controller.
 * @param {any} [opts.startScreen=null] Start Screen controller.
 * @param {any} [opts.endScreen=null] End Screen controller.
 * @param {any} [opts.sectorBanner=null] Sector banner/transition veil controller.
 * @param {any} [opts.photoOverlay=null] Photo Mode overlay controller.
 * @param {any} [opts.comms=null] Radio comms controller.
 * @param {() => boolean} [opts.isShadowInspectorOpen] Shadow Inspector open predicate.
 * @param {() => boolean} [opts.isGiInspectorOpen] GI Inspector open predicate.
 * @param {() => boolean} [opts.isAnalysisOpen] F5 Analysis Overlay open predicate.
 * @param {() => boolean} [opts.isSt4dOpen] F4 ST4D Debug open predicate.
 * @param {() => boolean} [opts.isRevealOpen] Reveal Inspector open predicate.
 * @param {() => void} [opts.exitReveal] Exits Reveal Inspector.
 * @param {Document|null} [opts.doc] DOM document (defaults to global `document` when available).
 * @param {Navigator} [opts.nav=globalThis.navigator] Navigator host.
 * @returns {object} Unified UI Shell facade.
 */
export function createUiShell({
  commandBus = null,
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
  let boundStartScreen = startScreen,
    boundPauseMenu = pauseMenu,
    boundReplayBar = null,
    boundReplaysModal = null,
    boundControlsShowcase = null,
    boundShipPreview = null;
  let isAzerty = isAzertyLocale(nav);
  let currentKeyBindings = DEFAULT_KEY_BINDINGS;

  const setGamepadNav = (on) => doc?.body?.classList?.toggle?.('gamepad-nav', Boolean(on));

  function cycleFocus(scope, dir) {
    const ids = SCOPE_BTNS[scope];
    if (!ids || !doc?.getElementById) return null;
    const btns = ids.map((id) => doc.getElementById(id)).filter(isFocusableVisible);
    if (btns.length === 0) return null;
    setGamepadNav(true);
    const idx = btns.indexOf(doc.activeElement);
    const next = btns[idx === -1 ? 0 : (idx + dir + btns.length) % btns.length];
    next.focus?.();
    return next;
  }

  function activateFocusedButton(scope) {
    const ids = SCOPE_BTNS[scope];
    const activeEl = /** @type {HTMLElement|null} */ (doc?.activeElement || null);
    if (!ids || !activeEl || !ids.includes(activeEl.id) || !isFocusableVisible(activeEl)) return false;
    activeEl.click?.();
    return true;
  }

  const bindClick = (id, fn, { keepFocus = false } = {}) => {
    const el = doc?.getElementById?.(id);
    if (el)
      el.addEventListener('click', () => {
        if (!keepFocus) blurActiveControl();
        fn(el);
      });
  };

  if (doc?.getElementById && commandBus) {
    for (const [id, opts] of START_BTN_OPTIONS)
      bindClick(id, () =>
        commandBus.dispatch(
          CMD.MISSION_START,
          id === 'btn-play' ? (boundStartScreen?.getSelectedLaunchOpts?.() ?? opts) : opts
        )
      );
    for (const [id, cmd] of DIRECT_CMD_CLICKS)
      bindClick(id, () => commandBus.dispatch(cmd), {
        keepFocus:
          cmd === CMD.REPLAY_OPEN_HISTORY || id === 'input-mode-pill' || id === 'bgm-pill' || id === 'sfx-pill',
      });
    bindClick('btn-next-sector', (el) => {
      const nextLvl = Number.parseInt(el.dataset?.nextLevel || '2', 10);
      commandBus.dispatch(CMD.MISSION_NEXT_SECTOR, Number.isInteger(nextLvl) && nextLvl >= 2 ? nextLvl : 2);
    });
    const missionsRow = doc.querySelector?.('.missions-row');
    missionsRow?.addEventListener?.('click', (e) => {
      const btn = /** @type {Element|null} */ (e?.target)?.closest?.('button[data-sector]');
      if (!btn || /** @type {HTMLElement} */ (btn).dataset?.ibBound === '1') return;
      const lvl = Number.parseInt(btn.getAttribute?.('data-sector') || '', 10);
      if (Number.isInteger(lvl) && lvl >= 4) {
        blurActiveControl();
        commandBus.dispatch(CMD.MISSION_START, { startLevel: lvl });
      }
    });
    const openImportPicker = () => doc.getElementById('input-import-replay')?.click?.();
    bindClick('btn-import-replay', openImportPicker);
    bindClick('btn-end-import-ibr2', openImportPicker);
    bindReplayFileInput(/** @type {HTMLInputElement|null} */ (doc.getElementById('input-import-replay')), {
      onBytes: (bytes, filename) => commandBus.dispatch(CMD.REPLAY_IMPORT_BYTES, { bytes, filename }),
      onError: () => boundStartScreen?.showReplayNotice?.('REPLAY IMPORT FAILED — COULD NOT READ FILE'),
    });
  }

  detectAzertyLayout(nav, (isAz) => {
    isAzerty = isAz;
    applyControlsKeyLabels(doc, isAzerty, currentKeyBindings);
  });
  doc?.addEventListener?.('pointerdown', () => setGamepadNav(false), { passive: true });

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
    attachControlsShowcase: (modal) => {
      boundControlsShowcase = modal || null;
    },
    attachShipPreview: (preview) => {
      boundShipPreview = preview || null;
    },
    openReplaysModal: () => Boolean(boundReplaysModal?.open?.()),
    closeReplaysModal: (opts) => Boolean(boundReplaysModal?.close?.(opts)),
    openControlsShowcase: (opts) => Boolean(boundControlsShowcase?.open?.(opts)),
    closeControlsShowcase: (opts) => Boolean(boundControlsShowcase?.close?.(opts)),
    syncCloudStatus: (syncState) => endScreen?.syncCloudStatus?.(syncState),
    syncCloudBadge: (count) => boundStartScreen?.syncCloudBadge?.(count),
    get startScreen() {
      return boundStartScreen;
    },
    get pauseMenu() {
      return boundPauseMenu;
    },
    cycleFocus,
    activateFocusedButton,
    syncAudioPills: ({ bgmEnabled, muted }) => {
      if (typeof bgmEnabled === 'boolean') setPillText(doc, 'bgm-pill', bgmEnabled ? 'BGM: ON' : 'BGM: OFF');
      if (typeof muted === 'boolean') setPillText(doc, 'sfx-pill', muted ? 'SFX: OFF' : 'SFX: ON');
      boundStartScreen?.syncAudioChips?.();
    },
    syncInputModePill: (mouseAim) => {
      setPillText(doc, 'input-mode-pill', mouseAim ? 'MODE: MOUSE AIM' : 'MODE: KEYBOARD');
      boundStartScreen?.syncInputChip?.();
      boundControlsShowcase?.syncSettings?.({ mouseAim: Boolean(mouseAim) });
    },
    syncGamepadProfile: (family = 'xbox', isGeneric = false) => {
      const g = getGamepadGlyphs(family);
      setKbdBadges(doc, 'ctrl-gamepad-ref', [g.briefingFaces, g.briefingShoulders, g.briefingMeta]);
      doc?.getElementById?.('ctrl-gamepad-adapter-hint')?.classList?.toggle?.('is-hidden', !isGeneric);
      boundStartScreen?.syncInputChip?.();
      boundControlsShowcase?.syncGamepadProfile?.(family, isGeneric);
    },
    syncKeyBindings: (keyBindings) => {
      currentKeyBindings = keyBindings || DEFAULT_KEY_BINDINGS;
      applyControlsKeyLabels(doc, isAzerty, currentKeyBindings);
      boundStartScreen?.syncKeyBindings?.(currentKeyBindings);
      boundControlsShowcase?.syncKeyBindings?.(currentKeyBindings);
    },
    syncControlsSettings: (settings) => {
      boundControlsShowcase?.syncSettings?.(settings);
    },
    syncStartScreen: () => boundStartScreen?.syncAll?.(),
    refreshUnlocks: (nextUnlocks) => settingsPanel?.refreshUnlocks?.(nextUnlocks),
    syncReplayButtons: (forceHasReplay) => {
      boundStartScreen?.syncReplayButtons?.();
      endScreen?.syncReplayButtons?.(forceHasReplay);
    },
    showReplayNotice: (text) =>
      boundReplayBar && !boundReplayBar.isDisposed?.()
        ? boundReplayBar.showNotice?.(text, undefined, { wake: true })
        : boundStartScreen?.showReplayNotice?.(text),
    openImportPicker: () => doc?.getElementById?.('input-import-replay')?.click?.(),
    downloadReplayFile: (bytes, filename) => triggerBinaryDownload(doc, bytes, filename),
    setSt4dOpen: (on) => doc?.body?.classList?.toggle('st4d-open', Boolean(on)),
    isProfilerOpen: () => Boolean(settingsPanel?.isProfilerOpen?.()),
    isSettingsOpen: () => Boolean(settingsPanel?.isSettingsOpen?.()),
    isPauseOpen: () => Boolean(boundPauseMenu?.isOpen?.()),
    isReplayBarOpen: () => Boolean(boundReplayBar && !boundReplayBar.isDisposed?.()),
    isReplaySettingsOpen: () => Boolean(boundReplayBar?.isSettingsOpen?.()),
    isReplaysModalOpen: () => Boolean(boundReplaysModal?.isOpen?.()),
    isControlsShowcaseOpen: () => Boolean(boundControlsShowcase?.isOpen?.()),
    isGamePaused: () => Boolean(boundPauseMenu?.isPaused?.()),
    isModalOpen: () =>
      Boolean(
        boundControlsShowcase?.isOpen?.() ||
        settingsPanel?.isSettingsOpen?.() ||
        boundPauseMenu?.isOpen?.() ||
        boundReplaysModal?.isOpen?.()
      ),
    isSecondaryStageActive: () => Boolean(boundControlsShowcase?.isOpen?.() || boundShipPreview?.isActive?.()),
    isShadowInspectorOpen: () => Boolean(isShadowInspectorOpen()),
    isGiInspectorOpen: () => Boolean(isGiInspectorOpen()),
    isAnalysisOpen: () => Boolean(isAnalysisOpen()),
    isSt4dOpen: () => Boolean(isSt4dOpen()),
    isRevealOpen: () => Boolean(isRevealOpen()),
    exitReveal: () => exitReveal(),
    handlePauseEscape: () =>
      Boolean(
        settingsPanel?.cancelKeyCapture?.() ||
        settingsPanel?.closeShipColorEditor?.() ||
        boundPauseMenu?.handleEscape?.()
      ),
    handleReplayEscape: () => Boolean(boundReplayBar?.handleEscape?.()),
    handleReplaysEscape: () => Boolean(boundReplaysModal?.handleEscape?.()),
    handleControlsShowcaseEscape: () => Boolean(boundControlsShowcase?.handleEscape?.()),
    getSelectedMissionOpts: () => boundStartScreen?.getSelectedLaunchOpts?.() ?? false,
    handleDialogKeydown: (e) => {
      if (boundControlsShowcase?.isOpen?.()) return Boolean(boundControlsShowcase.handleKeydown(e));
      if (settingsPanel?.handleCaptureKeydown?.(e)) return true;
      if (e?.code === 'Escape' && boundReplayBar?.handleEscape?.()) {
        e.preventDefault?.();
        return true;
      }
      return boundReplaysModal?.isOpen?.()
        ? Boolean(boundReplaysModal.handleKeydown(e))
        : Boolean(boundPauseMenu?.handleDialogKeydown?.(e));
    },
    handleDialogKeyup: (e) =>
      boundControlsShowcase?.isOpen?.() ? Boolean(boundControlsShowcase.handleKeyup?.(e)) : false,
    handleStartNavKey: (e) => Boolean(boundStartScreen?.handleStartNavKey?.(e)),
    setGamepadNav,
    navigateStartGamepad: (dx, dy) =>
      boundReplaysModal?.isOpen?.()
        ? null
        : (setGamepadNav(true), boundStartScreen?.navigateGamepad?.(dx, dy) ?? null),
    activateStartGamepad: () =>
      boundReplaysModal?.isOpen?.() ? false : Boolean(boundStartScreen?.activateGamepad?.()),
    navigatePauseGamepad: (dx, dy) => (setGamepadNav(true), Boolean(boundPauseMenu?.navigateGamepad?.(dx, dy))),
    scrollMenuGamepad: (deltaPx) => {
      if (!Number.isFinite(deltaPx) || deltaPx === 0) return false;
      const target = boundControlsShowcase?.isOpen?.()
        ? doc?.querySelector?.('#controls-showcase-modal .cs-body')
        : boundReplaysModal?.isOpen?.()
          ? doc?.querySelector?.('.my-rep-body')
          : boundPauseMenu?.isOpen?.() || settingsPanel?.isSettingsOpen?.()
            ? doc?.querySelector?.('#settings-drawer .pause-body')
            : doc?.getElementById?.('start-screen')?.classList?.contains?.('active')
              ? doc.getElementById('start-screen')
              : null;
      if (!target || typeof target.scrollTop !== 'number') return false;
      target.scrollTop += deltaPx;
      return true;
    },
    orbitShipPreviewGamepad: (rx, ry, zoom, dt) => {
      if (
        !boundPauseMenu?.isOpen?.() ||
        boundPauseMenu?.getActiveTab?.() !== 'ship' ||
        !boundShipPreview?.isActive?.()
      )
        return false;
      const body = doc?.querySelector?.('#settings-drawer .pause-body');
      const wrapH = Number(doc?.getElementById?.('ship-preview-wrap')?.offsetHeight) || 0;
      const scrollThreshold = wrapH > 0 ? Math.max(72, Math.round(wrapH * 0.55)) : 100;
      const scrolledPastPreview =
        body &&
        typeof body.scrollTop === 'number' &&
        typeof body.scrollHeight === 'number' &&
        typeof body.clientHeight === 'number' &&
        body.scrollHeight > body.clientHeight + 4 &&
        body.scrollTop > scrollThreshold;
      const verticalDominant = Math.abs(rx) < 0.15 || (Math.abs(ry) > 0 && Math.abs(rx) <= Math.abs(ry) * 0.35);
      if (scrolledPastPreview && verticalDominant) return false;
      return Boolean(boundShipPreview.orbitGamepad?.(rx, ry, zoom, dt));
    },
    activatePauseGamepad: () => Boolean(boundPauseMenu?.activateGamepad?.()),
    backPauseGamepad: () =>
      Boolean(
        settingsPanel?.cancelKeyCapture?.() ||
        settingsPanel?.closeShipColorEditor?.() ||
        boundPauseMenu?.backGamepad?.()
      ),
    cyclePauseTab: (dir) => boundPauseMenu?.cycleTab?.(dir),
    toggleReplayPlayPause: () => Boolean(boundReplayBar?.togglePlayPause?.()),
    jumpReplaySector: (delta) => Boolean(boundReplayBar?.jumpSector?.(delta)),
    scrubReplayGamepad: (dir) => (setGamepadNav(true), Boolean(boundReplayBar?.scrubStep?.(dir))),
    seekReplaySeconds: (sec) => Boolean(boundReplayBar?.seekSeconds?.(sec)),
    stepReplayFrame: (delta) => Boolean(boundReplayBar?.stepFrame?.(delta)),
    toggleReplayCleanHud: (force) => Boolean(boundReplayBar?.toggleCleanHud?.(force)),
    handleReplayKeydown: (e) => Boolean(boundReplayBar?.handleKeydown?.(e)),
    toggleReplaySettings: (view = 'main') => (
      setGamepadNav(true),
      Boolean(boundReplayBar?.toggleSettingsGamepad?.(view))
    ),
    cancelReplaySeek: () => Boolean(boundReplayBar?.cancelSeek?.()),
    exitReplay: () =>
      boundReplayBar?.exit
        ? Boolean(boundReplayBar.exit())
        : Boolean(commandBus && (commandBus.dispatch(CMD.REPLAY_EXIT), true)),
    navigateReplayGamepad: (dx, dy) => (setGamepadNav(true), Boolean(boundReplayBar?.navigateGamepad?.(dx, dy))),
    activateReplayGamepad: () => Boolean(boundReplayBar?.activateGamepad?.()),
    backReplayGamepad: () => Boolean(boundReplayBar?.backGamepad?.()),
    navigateReplaysGamepad: (dx, dy) => (
      setGamepadNav(true),
      Boolean(boundReplaysModal?.navigateGamepad?.(dx, dy))
    ),
    activateReplaysGamepad: () => Boolean(boundReplaysModal?.activateGamepad?.()),
    backReplaysGamepad: () => Boolean(boundReplaysModal?.backGamepad?.()),
    cycleControlsShowcaseTab: (dir) => boundControlsShowcase?.cycleTab?.(dir),
    navigateControlsShowcaseGamepad: (dx, dy) => (
      setGamepadNav(true),
      Boolean(boundControlsShowcase?.navigateGamepad?.(dx, dy))
    ),
    activateControlsShowcaseGamepad: () => Boolean(boundControlsShowcase?.activateGamepad?.()),
    feedControlsShowcaseGamepad: (sample) => Boolean(boundControlsShowcase?.feedGamepadInput?.(sample)),
    backControlsShowcaseGamepad: () => Boolean(boundControlsShowcase?.backGamepad?.()),
    dismissComms: () => Boolean(comms?.dismissComms?.()),
  };
}
