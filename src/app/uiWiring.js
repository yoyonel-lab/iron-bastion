import { createLazyShipPreview } from './lazyBootAdapters.js';
import {
  bindViewportEvents,
  createComms,
  createOverlayControllers,
  fitCanvasToViewport,
  initBootVersionChrome,
  wireMobileAndControlsOverlays,
} from './uiOverlaysWiring.js';

export { createComms, fitCanvasToViewport };
import { createUiShell } from '../ui/uiShell.js';
import { initSettingsAndProfiler, mountSettingsDom } from '../ui/settingsPanel.js';
import { createPauseMenuController } from '../ui/pauseMenu.js';
import { createHudController } from '../ui/hud.js';
import { createStartScreenController } from '../ui/startScreen.js';

export function initBootUiChrome() {
  mountSettingsDom();
  return initBootVersionChrome();
}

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
          k === 'shield' ? 380 : 410,
          5.0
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

export function wirePauseAndBg(b, replayMenuActions, mobileShell, shipPreview, deps = {}) {
  const { state, keys, sim, sessionFsm, audio, replayCloud, clearInputs, refs } = b;
  const pauseMenu = (deps.createPauseMenuController || createPauseMenuController)({
    state,
    sessionFsm,
    sound: audio,
    onPauseEnter: () => {
      if (refs.replayRecorder?.isRecording?.()) refs.replayRecorder.saveLastReplay().catch(() => {});
      clearInputs(keys, state);
      refs.loop?.requestPausedRender?.();
    },
    onPauseExit: () => (
      clearInputs(keys, state),
      refs.loop.flushResumeClock(),
      refs.loop?.requestPausedRender?.()
    ),
    onRestartSector: () => {
      clearInputs(keys, state);
      sim.retrySector ? sim.retrySector() : sim.startMission({ startLevel: state.level || 1 });
      refs.loop.flushResumeClock();
    },
    onAbortMission: () => {
      if (refs.replayRecorder?.isRecording?.()) {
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
    if (!refs.replayRecorder?.isRecording?.()) return;
    refs.replayRecorder.saveLastReplay({ syncOnly: true });
    b.checkpointActiveRun?.(b, { keepalive });
  };
  window.addEventListener('pagehide', () => persistOnBg(true));
  window.document?.addEventListener?.(
    'visibilitychange',
    () => window.document.visibilityState === 'hidden' && persistOnBg(false)
  );
  return pauseMenu;
}
