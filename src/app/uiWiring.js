// @ts-check
import { createLazyShipPreview } from './lazyBootAdapters.js';
import {
  bindViewportEvents,
  createComms,
  createOverlayControllers,
  fitCanvasToViewport,
  initBootVersionChrome,
  wireMobileAndControlsOverlays,
} from './uiOverlaysWiring.js';

/** Re-exported comms and viewport layout primitives used by `main.js`. */
export { createComms, fitCanvasToViewport };
import { createUiShell } from '../ui/uiShell.js';
import { initSettingsAndProfiler, mountSettingsDom } from '../ui/settingsPanel.js';
import { createPauseMenuController } from '../ui/pauseMenu.js';
import { createHudController } from '../ui/hud.js';
import { createStartScreenController } from '../ui/startScreen.js';

/** Comms voice frequency (Hz) for critical shield warnings. */
const CRITICAL_SHIELD_TONE_HZ = 380;
/** Comms voice frequency (Hz) for critical airframe hull warnings. */
const CRITICAL_HULL_TONE_HZ = 410;
/** Comms toast display duration for critical hull/shield alerts (s). */
const CRITICAL_COMMS_DURATION_SEC = 5.0;

/**
 * Mounts the settings DOM template and initializes the asynchronous version badge.
 *
 * @returns {ReturnType<typeof initBootVersionChrome>} Synchronous build-version getter.
 */
export function initBootUiChrome() {
  mountSettingsDom();
  return initBootVersionChrome();
}

/**
 * Initializes the settings & HUD profiler panel and binds viewport resize handlers
 * so FBO dimensions, AA debug uniforms, and paused renders stay in sync.
 *
 * @param {Record<string, any>} bootRefs Boot references (`gfx`, `settingsStore`, `commandBus`, `refs`).
 * @param {Record<string, any>} [deps] Optional factory overrides for unit tests.
 * @returns {any} Initialized settings panel controller.
 */
export function mountBootSettingsPanel({ gfx, settingsStore, commandBus, refs }, deps = {}) {
  const initSp = deps.initSettingsAndProfiler || initSettingsAndProfiler;
  const bindVp = deps.bindViewportEvents || bindViewportEvents;
  const spCfg = {
    ...gfx,
    settingsStore,
    commandBus,
    setWaterDebug: gfx.setWaterDebugMode,
    getWaterDebug: gfx.getWaterDebugMode,
  };
  refs.settingsPanel = initSp(
    Object.assign(spCfg, {
      setAaDebug: gfx.setAaDebugMode,
      getAaDebug: gfx.getAaDebugMode,
      getEffectiveMsaa: gfx.postfx.getEffectiveMsaa,
      getBloomMode: gfx.postfx.getBloomMode,
      onSettingsOpen: () => refs.telemetry?.noteUiOpen?.('settings'),
    })
  );
  bindVp({
    onResize: () => {
      gfx.postfx.resizeRenderer();
      gfx.setAaDebugMode(gfx.getAaDebugMode());
      refs.loop?.requestPausedRender?.();
    },
  });
  return refs.settingsPanel;
}

/**
 * Creates overlay controllers (end screen, sector banner, photo overlay) and mounts the root UI shell
 * with modal/inspector state predicates for Escape unwind and keyboard isolation.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {() => boolean} hasSavedReplay Callback checking if a local replay exists.
 * @param {Record<string, any>} [deps] Optional factory overrides for unit tests.
 * @returns {{ endScreen: any, sectorBanner: any, photoOverlay: any, uiShell: any }} Created UI controllers and shell.
 */
export function createUiScreensAndShell(b, hasSavedReplay, deps = {}) {
  const { commandBus, comms, refs } = b;
  const { endScreen, sectorBanner, photoOverlay } = createOverlayControllers(b, hasSavedReplay, deps);
  const shellCfg = { commandBus, settingsPanel: refs.settingsPanel, endScreen, sectorBanner, photoOverlay, comms };
  const uiShell = (refs.uiShell = (deps.createUiShell || createUiShell)(
    Object.assign(shellCfg, {
      isShadowInspectorOpen: () => refs.dbg?.refs?.shadowInspector?.isOpen?.() ?? false,
      isGiInspectorOpen: () => refs.dbg?.refs?.giInspectorPanel?.isOpen?.() ?? false,
      isAnalysisOpen: () => refs.dbg?.refs?.analysis?.isEnabled?.() ?? false,
      isSt4dOpen: () => refs.dbg?.refs?.st4d?.isEnabled?.() ?? false,
      isRevealOpen: () => Boolean(refs.dbg?.refs?.reveal),
      exitReveal: () => {
        refs.dbg?.refs?.reveal?.destroy?.();
        if (refs.dbg?.refs) refs.dbg.refs.reveal = null;
        refs.appController?.returnToMissionSelect?.();
      },
    })
  ));
  return { endScreen, sectorBanner, photoOverlay, uiShell };
}

/**
 * Wires the flight HUD, start screen, replay history modal, mobile/controls overlays,
 * lazy ship-livery preview stage, and pause menu onto `uiShell` and `b.refs`.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {{ profilerProvider: any, hasSavedReplay: () => boolean, replayMenuActions: any, replaysModal: any }} uiCtx Runtime UI dependencies.
 * @param {Record<string, any>} [deps] Optional factory overrides for unit tests.
 */
export function createHudAndAttachUi(
  b,
  { profilerProvider, hasSavedReplay, replayMenuActions, replaysModal },
  deps = {}
) {
  const { state, gfx, world, settings, settingsStore, audio, comms, commandBus, refs } = b;
  const { uiShell, touch, gamepad } = refs;
  const hudCfg = { state, ...world, camera: gfx.camera, settings, profilerProvider };
  refs.hud = (deps.createHudController || createHudController)(
    Object.assign(hudCfg, {
      onFpsSample: (fps, canScale, low1) => b.dynamicResScaler.step(fps, canScale, low1),
      isProfilerOpen: () => uiShell.isProfilerOpen(),
      isGamepadActive: () => refs.gamepad.isActive(),
      getGamepadFamily: () => refs.gamepad.getFamily(),
      onCriticalChange: (a) => comms.setCriticalMode(a),
      onCriticalAlert: (k) =>
        comms.pushComms(
          k === 'shield' ? 'FOX // LEADER' : 'SLIPPY // TECH',
          k === 'shield'
            ? 'Your G-Diffuser is critical — break off and recharge!'
            : 'Airframe critical — fall back and hold air-brake!',
          '#ff4d5e',
          k === 'shield' ? CRITICAL_SHIELD_TONE_HZ : CRITICAL_HULL_TONE_HZ,
          CRITICAL_COMMS_DURATION_SEC
        ),
    })
  );

  const startCfg = { state, sound: audio, ui: uiShell, commandBus, hasSavedReplay };
  uiShell.attachStartScreen(
    createStartScreenController(
      Object.assign(startCfg, {
        isTouchEnabled: touch.isEnabled,
        isGamepadActive: gamepad.isActive,
        getGamepadFamily: gamepad.getFamily,
        getGamepadGeneric: gamepad.isGenericAdapter,
      })
    )
  );
  uiShell.syncKeyBindings?.(settings.keyBindings);
  uiShell.attachReplaysModal(replaysModal);
  const mobileShell = wireMobileAndControlsOverlays(b, uiShell, deps);

  const shipPreview = (deps.createLazyShipPreview || createLazyShipPreview)(() => ({
    ...refs.settingsPanel.getShipPreviewElements(),
    getSettings: () => settingsStore.get(),
    gpuProfile: gfx?.gpuProfile ?? null,
  }));
  refs.settingsPanel.bindShipPreviewControls((cam) => shipPreview.setPresetView(cam));
  settingsStore.subscribe('ship', (cfg) => shipPreview.syncLivery(cfg));
  refs.pauseMenu = wirePauseAndBg(b, replayMenuActions, mobileShell, shipPreview, deps);
  uiShell.attachPauseMenu(refs.pauseMenu);
  uiShell.attachShipPreview(shipPreview);
}

/**
 * Creates the pause menu controller and attaches `pagehide`/`visibilitychange` background
 * persistence hooks so in-progress recordings and replay outbox entries flush safely on tab hide.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {Record<string, any>} replayMenuActions Replay session actions controller.
 * @param {Record<string, any>} mobileShell Mobile shell controller.
 * @param {Record<string, any>} shipPreview Lazy ship preview stage handle.
 * @param {Record<string, any>} [deps] Optional factory overrides for unit tests.
 * @returns {any} Created pause menu controller.
 */
export function wirePauseAndBg(b, replayMenuActions, mobileShell, shipPreview, deps = {}) {
  const { state, keys, sim, sessionFsm, audio, replayCloud, clearInputs, refs } = b;
  const pauseMenu = (deps.createPauseMenuController || createPauseMenuController)({
    state,
    sessionFsm,
    sound: audio,
    onPauseEnter: () => {
      if (!state.takeoverMode && refs.replayRecorder?.isRecording?.())
        refs.replayRecorder.saveLastReplay().catch(() => {});
      clearInputs(keys, state);
      refs.loop?.requestPausedRender?.();
    },
    onPauseExit: () => (
      audio?.setPauseDuck?.(false),
      clearInputs(keys, state),
      refs.loop.flushResumeClock(),
      refs.loop?.requestPausedRender?.()
    ),
    onRestartSector: () => {
      clearInputs(keys, state);
      if (
        refs.replayBar ||
        refs.replay?.isActive?.() ||
        refs.replayRecorder?.isReplaying?.() ||
        sessionFsm?.isReplaySession?.()
      ) {
        refs.replayBar?.restart?.();
        return;
      }
      sim.retrySector ? sim.retrySector() : sim.startMission({ startLevel: state.level || 1 });
      refs.loop.flushResumeClock();
    },
    onAbortMission: () => {
      if (!state.takeoverMode && refs.replayRecorder?.isRecording?.()) {
        const snap = refs.replayRecorder.snapshotRecordingCopy?.();
        refs.replayRecorder.saveLastReplay({ syncOnly: true });
        if (snap?.totalTicks > 0) {
          snap.meta = { ...(snap.meta || {}), endFsm: 'ABORT' };
          replayCloud.scheduleRunUpload({ recording: snap }).catch(() => {});
        }
      }
      if (refs.replayBar || refs.replay.isActive() || refs.replayRecorder?.isReplaying?.())
        return replayMenuActions.exitReplay();
      refs.appController.returnToMissionSelect();
    },
    onToggleFullscreen: () => mobileShell.toggleFullscreen(),
    onOpenSettings: () => refs.telemetry?.noteUiOpen?.('settings'),
    onTabChange: (isOpen, tab) => {
      const wantShip = Boolean(isOpen && tab === 'ship');
      const wasShip = Boolean(shipPreview.isActive?.());
      shipPreview.setActive(wantShip);
      if (!isOpen || (wasShip && !wantShip)) refs.loop?.requestPausedRender?.();
      if (!isOpen || tab !== 'controls') refs.settingsPanel?.cancelKeyCapture?.();
      if (!isOpen || tab !== 'ship') refs.settingsPanel?.closeShipColorEditor?.({ restoreFocus: false });
    },
  });
  const persistOnBg = (keepalive = false) => {
    replayCloud.flushPendingSync({ keepalive });
    if (state.takeoverMode || !refs.replayRecorder?.isRecording?.()) return;
    refs.replayRecorder.saveLastReplay({ syncOnly: true });
    b.checkpointActiveRun?.(b, { keepalive });
  };
  const onHide = () => persistOnBg(true);
  const onVis = () => window.document?.visibilityState === 'hidden' && persistOnBg(false);
  window.addEventListener('pagehide', onHide);
  window.document?.addEventListener?.('visibilitychange', onVis);
  const prevDispose = pauseMenu?.dispose;
  if (pauseMenu && typeof pauseMenu === 'object')
    pauseMenu.dispose = () => (
      window.removeEventListener('pagehide', onHide),
      window.document?.removeEventListener?.('visibilitychange', onVis),
      prevDispose?.()
    );
  return pauseMenu;
}
