import { SESSION_EVENT, SESSION_STATE, createSessionFsm } from '../core/sessionFsm.js';
import { createOutbox } from '../core/outbox.js';
import { createTickInputQueue } from '../core/tickInputQueue.js';
import { createAppController } from './appController.js';
import { createProfilerProvider } from './profilerProvider.js';
import { createOutboxConsumer } from './outboxConsumer.js';
import { createLazyReplaySessionActions } from './lazyBootAdapters.js';
import { createGameState } from '../gameplay/state.js';
import { createPhotoController } from '../gameplay/photoMode.js';
import { createSimulation } from '../gameplay/physics.js';
import { bindInputHandlers, clearTransientInputs } from '../input/keyboardMouse.js';
import { createHaptics } from '../input/haptics.js';
import { createTouchControls } from '../input/touchControls.js';
import { createGamepadController } from '../input/gamepad.js';

export { createHaptics };

const clearVeil = (b) => {
  b?.setTransitionVeil?.(0, '#ffffff');
  b?.hideBanner?.();
};

export function createRuntimeSimulation({ gfx, world, settings, refs }) {
  const { state, kin, keys } = createGameState();
  const tickInputQueue = createTickInputQueue();
  const clearInputs = (k, s) => clearTransientInputs(k, s, tickInputQueue);
  const disposeReplayBar = () => {
    refs.replayBar?.dispose?.();
    refs.replayBar = null;
    refs.uiShell?.attachReplayBar?.(null);
  };
  const sessionFsm = createSessionFsm({
    state,
    initial: SESSION_STATE.TITLE_IDLE,
    onExit: (from, to) => {
      if (from === SESSION_STATE.PHOTO_INSPECT && to !== SESSION_STATE.PHOTO_INSPECT)
        refs.photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
      if (from === SESSION_STATE.LIVE_PAUSED && to !== SESSION_STATE.LIVE_PAUSED)
        refs.pauseMenu?.closeModal?.({ restoreFocus: false });
    },
    onEnter: (to) => {
      if (to === SESSION_STATE.PHOTO_INSPECT) clearVeil(refs.sectorBanner);
      else if (to === SESSION_STATE.TITLE_IDLE) {
        gfx.setDesaturate(0);
        gfx.setExposurePulse(0);
        gfx.setFogNear(95);
        refs.sectorBanner?.setTransitionVeil?.(0, '#ffffff');
        refs.sectorBanner?.setDamageVignette?.(0);
      }
    },
  });
  const simCfg = { state, kin, keys, ...world, camera: gfx.camera, orbitControls: gfx.orbitControls };
  const sim = createSimulation(Object.assign(simCfg, { outbox: createOutbox(256), settings }));
  return { state, kin, keys, tickInputQueue, clearInputs, disposeReplayBar, sessionFsm, sim };
}

export function wrapSimLifecycle(b) {
  const { sim, gfx, world, state, sessionFsm, audio, refs } = b;
  const resetLive = () => {
    refs.photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
    refs.pauseMenu?.closeModal?.({ restoreFocus: false });
    state.debugClockPaused = false;
    state.debugSpeedMul = 1;
    audio.setSilentSeek(false);
    audio.setPauseDuck(false);
    audio.setSimSpeed(1);
  };
  const devOf = (t) => (t ? 'touch' : refs.gamepad.isActive() ? 'gamepad' : 'kb_mouse');
  for (const [fn, lvl] of [
    ['enterLevel2', 2],
    ['enterLevel3', 3],
  ]) {
    const raw = sim[fn];
    sim[fn] = (...args) => (
      gfx.hydrateDeferredEnv?.(),
      world.hydrateSector?.(lvl),
      gfx.syncBakedAoSector?.(lvl, false),
      raw(...args)
    );
  }
  const rawStartMission = sim.startMission;
  sim.startMission = (opts) => {
    b.checkpointActiveRun?.(b, { schedule: true });
    const lvl = Number(opts?.startLevel) || 1;
    if (lvl >= 2) (gfx.hydrateDeferredEnv?.(), world.hydrateSector?.(lvl));
    gfx.syncBakedAoSector?.(lvl, false);
    resetLive();
    b.disposeReplayBar();
    if (refs.replay.isActive()) refs.replay.stopReplay({ preserveSession: true });
    const st = gfx.staticShadows?.getStats?.();
    if (!(lvl === 1 && !opts?.startBoss && st?.activeLevel === 1 && st?.activePhase === 1 && st?.bakesTotal > 0))
      gfx.staticShadows?.resetState?.();
    sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
    const isTouch = Boolean(refs.touch.isEnabled?.());
    refs.telemetry?.noteRunStart?.({ retry: false, isTouch });
    refs.replayRecorder?.beginHumanRun?.(opts, { inputDevice: devOf(isTouch) });
    return rawStartMission(opts);
  };
  const rawRetry = sim.retrySector;
  if (typeof rawRetry === 'function') {
    sim.retrySector = (opts = null) => {
      if (opts?.fromReplay) return rawRetry();
      const wasRep = Boolean(
        refs.replayBar ||
        refs.replay.isActive() ||
        refs.replayRecorder?.isReplaying?.() ||
        refs.replayRecorder?.getStatus?.().mode === 'replay_done'
      );
      resetLive();
      if (wasRep) {
        b.disposeReplayBar();
        if (refs.replay.isActive()) refs.replay.stopReplay({ preserveSession: true });
        refs.replayRecorder?.stop?.();
      }
      sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
      const isTouch = Boolean(refs.touch.isEnabled?.());
      refs.telemetry?.noteRunStart?.({ retry: !wasRep, isTouch });
      if (wasRep)
        refs.replayRecorder?.beginHumanRun?.(
          { startLevel: state.checkpoint?.level || state.level || 1 },
          { inputDevice: devOf(isTouch) }
        );
      const res = rawRetry();
      if (!wasRep) {
        refs.replayRecorder?.noteRetrySector?.();
        b.checkpointActiveRun?.(b, { keepalive: false });
      }
      return res;
    };
  }
  return rawStartMission;
}

export function wireGameplayAndInputs(b, { uiShell, endScreen, sectorBanner, photoOverlay, dbg }, deps = {}) {
  const { state, kin, keys, gfx, world, sim, settings, audio, comms, haptics } = b;
  const { commandBus, tickInputQueue, sessionFsm, clearInputs, replayCloud, refs } = b;
  const obCfg = { audioEngine: audio, comms, haptics, state, uiScreens: { endScreen, sectorBanner } };
  b.outboxConsumer = (deps.createOutboxConsumer || createOutboxConsumer)(
    Object.assign(obCfg, {
      getRunMetrics: () => refs.hud?.getRunMetrics?.() ?? null,
      isAttractMode: () => Boolean(state.attractMode),
      onExposurePulse: gfx.setExposurePulse,
      onDesaturate: gfx.setDesaturate,
      onFogNear: gfx.setFogNear,
      onWaterSplash: (x, y, z, ws, hs, hx, hz, tag) => {
        const sz = state.worldScrollZ || 0;
        gfx.waterVfx?.spawnSplash?.(x, y, z, ws, hs, state.biomeMix || 0, sz);
        gfx.waterPenetration?.registerSplashRipple?.(x, z - sz, ws);
        refs.dbg?.refs.st4d?.recordWaterEntry?.(x, y, z, ws, hs, hx, hz, tag);
      },
      onRingCollect: (x, y, z, u, r) => gfx.triggerRingCollect?.(x, y, z, u, r),
      onScorePop: (d, x, y, z) => refs.hud?.enqueueScorePop?.(d, x, y, z),
      onMissionEnd: (info) => {
        if (refs.replayRecorder?.isRecording?.()) {
          const snap = refs.replayRecorder.snapshotRecordingCopy();
          refs.replayRecorder
            .saveLastReplay()
            .then((r) => r?.ok && uiShell.syncReplayButtons?.(true))
            .catch(() => {});
          replayCloud.scheduleRunUpload({ recording: snap }).catch(() => {});
        }
        const isRep = Boolean(
          sessionFsm.isReplaySession() ||
          refs.replay.isActive() ||
          refs.replayRecorder?.isReplaying?.() ||
          refs.replayRecorder?.getStatus?.().mode === 'replay_done'
        );
        if (!isRep) uiShell.startScreen?.recordMissionEnd?.(info);
        uiShell.syncReplayButtons?.();
      },
      onMissionStart: () => {
        gfx.waterVfx?.reset?.();
        gfx.waterPenetration?.reset?.();
        gfx.ringCollectVfx?.clear?.();
        comms?.dismissComms?.();
        const tu = world.arwing?.triPlumeUniforms;
        if (tu) tu.uBoostMix.value = tu.uBrakeMix.value = tu.uHoverMix.value = 0;
      },
    })
  );

  const profilerProvider = (deps.createProfilerProvider || createProfilerProvider)({
    ...gfx,
    arenas: world.arenas,
    state,
    sound: audio,
    auditVram: () => dbg.auditVram(),
  });
  const photoCfg = { state, kin, fsm: sim.fsm, sessionFsm, ...world, enemies: world.arenas.allEnemySlots };
  const photo = (refs.photo = (deps.createPhotoController || createPhotoController)(
    Object.assign(photoCfg, {
      camera: gfx.camera,
      orbitControls: gfx.orbitControls,
      onResumeFlush: () => (audio.resyncBgm(state.simTime), refs.loop.flushResumeClock()),
      onBeforePhotoEnter: () => {
        clearInputs(keys, state);
        clearVeil(sectorBanner);
        audio.silenceEngine();
        audio.flushBgmVoices();
        dbg.refs.shadowDebugger?.setPhotoSuspend?.(true);
      },
      onPhotoEnter: () => {
        photoOverlay.syncHint({ isGamepad: refs.gamepad.isActive(), gamepadFamily: refs.gamepad.getFamily() });
        photoOverlay.setActive(true);
      },
      onPhotoExit: () => photoOverlay.setActive(false),
      onSubjectChange: (l) => photoOverlay.setSubject(l),
      onChromeToggle: (h) => photoOverlay.setChromeHidden(h),
      onAfterPhotoExit: () => dbg.refs.shadowDebugger?.setPhotoSuspend?.(false),
    })
  ));

  state.keyBindings = settings.keyBindings;
  refs.state = state;
  const inputBase = {
    state,
    kin,
    keys,
    settings,
    sound: audio,
    sim,
    photo,
    ui: uiShell,
    commandBus,
    tickInputQueue,
    haptics,
  };
  const touch = (refs.touch = (deps.createTouchControls || createTouchControls)({
    ...inputBase,
    onTouchWake: () => refs.gamepad.resetInputNotified(),
  }));
  refs.gamepad = (deps.createGamepadController || createGamepadController)({
    ...inputBase,
    onActivityChange: ({ active, family, genericAdapter, hasInput }) => {
      if (hasInput) {
        touch.setGamepadOverride(true);
        uiShell.setGamepadNav?.(true);
      } else if (!active) {
        uiShell.setGamepadNav?.(false);
      }
      uiShell.syncGamepadProfile(family, Boolean(active && genericAdapter));
      photoOverlay.syncHint({ isGamepad: active, gamepadFamily: family });
    },
  });
  bindInputHandlers({ ...inputBase, renderer: gfx.renderer });

  const actCfg = {
    state,
    sessionFsm,
    audio,
    uiShell,
    photo,
    mountReplayBar: b.mountReplayBar,
    disposeReplayBar: b.disposeReplayBar,
  };
  const replayMenuActions = (deps.createLazyReplaySessionActions || createLazyReplaySessionActions)(
    Object.assign(actCfg, {
      getReplay: () => refs.replay,
      getReplayRecorder: () => refs.replayRecorder,
      getReplayCloud: () => replayCloud,
      getAppController: () => refs.appController,
      getLoopRef: () => refs.loop,
    }),
    { ensureReplayRecorder: () => refs.ensureReplayRecorder?.() }
  );
  const appCfg = { commandBus, state, keys, sim, world, audio, photo, uiShell, sessionFsm, gfx, dbg };
  refs.appController = createAppController(
    Object.assign(appCfg, { replayActions: replayMenuActions, clearTransientInputs: clearInputs })
  );
  return { profilerProvider, replayMenuActions };
}
