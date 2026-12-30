// @ts-check
import { SESSION_EVENT, SESSION_STATE, createSessionFsm } from '../core/sessionFsm.js';
import { createOutbox } from '../core/outbox.js';
import { recordMissionOutcome } from '../core/playerProgress.js';
import { buildChallengeUrl } from '../core/replayFormat.js';
import { createAppController } from './appController.js';
import { createProfilerProvider } from './profilerProvider.js';
import { createOutboxConsumer } from './outboxConsumer.js';
import { createLazyReplaySessionActions } from './lazyBootAdapters.js';
import { createStageReadinessController } from './stageReadiness.js';
import { clearVeil, createHaptics, createInputQueueAndClearer, wirePhotoAndInputs } from './inputWiring.js';

/** Re-exported haptics factory for `main.js` boot wiring. */
export { createHaptics };
import { createGameState } from '../gameplay/state.js';
import { createSimulation } from '../gameplay/physics.js';
import { getBiomeForLevel, resolveLevelFromHash } from '../gameplay/levelLoader.js';

/** Fixed-capacity ring buffer size for simulation-to-presentation outbox events. */
const DEFAULT_OUTBOX_CAPACITY = 256;
/** Default corridor fog-near distance restored when returning to title idle (m). */
const DEFAULT_FOG_NEAR = 95;

/**
 * Creates mutable gameplay state, input queue, session FSM (owning photo/pause/veil transitions),
 * and the pure physics/gameplay simulation instance.
 *
 * @param {{ gfx: Record<string, any>, world: Record<string, any>, settings: Record<string, any>, refs: Record<string, any> }} cfg Runtime dependencies.
 * @returns {{ state: any, kin: any, keys: any, tickInputQueue: any, clearInputs: (keys: any, state: any) => void, disposeReplayBar: () => void, sessionFsm: any, sim: any }} Core runtime simulation objects.
 */
export function createRuntimeSimulation({ gfx, world, settings, refs }) {
  const { state, kin, keys } = createGameState();
  const { tickInputQueue, clearInputs } = createInputQueueAndClearer();
  const disposeReplayBar = () => {
    refs._barSeq = (refs._barSeq || 0) + 1;
    refs.replayBar?.dispose?.();
    refs.replayBar = null;
    refs.replayBarAdapter = null;
    refs.uiShell?.attachReplayBar?.(null);
  };
  const sessionFsm = createSessionFsm({
    state,
    initial: SESSION_STATE.TITLE_IDLE,
    onExit: (from, to, _ev, payload) => {
      if (
        from === SESSION_STATE.PHOTO_INSPECT &&
        to !== SESSION_STATE.PHOTO_INSPECT &&
        !(to === SESSION_STATE.REPLAY_SEEKING && payload?.preservePhotoCamera)
      )
        refs.photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
      if (from === SESSION_STATE.LIVE_PAUSED && to !== SESSION_STATE.LIVE_PAUSED)
        refs.pauseMenu?.closeModal?.({ restoreFocus: false });
    },
    onEnter: (to) => {
      if (to === SESSION_STATE.PHOTO_INSPECT) clearVeil(refs.sectorBanner);
      else if (to === SESSION_STATE.TITLE_IDLE) {
        gfx.setDesaturate(0);
        gfx.setExposurePulse(0);
        gfx.setFogNear(DEFAULT_FOG_NEAR);
        refs.sectorBanner?.setTransitionVeil?.(0, '#ffffff');
        refs.sectorBanner?.setDamageVignette?.(0);
      }
    },
  });
  const onEnsureSectorHydrated = (lvl) => {
    if (lvl >= 2) {
      gfx.hydrateDeferredEnv?.();
      world.hydrateSector?.(lvl);
    }
  };
  const simCfg = {
    state,
    kin,
    keys,
    ...world,
    onEnsureSectorHydrated,
    camera: gfx.camera,
    orbitControls: gfx.orbitControls,
  };
  const sim = createSimulation(Object.assign(simCfg, { outbox: createOutbox(DEFAULT_OUTBOX_CAPACITY), settings }));
  return { state, kin, keys, tickInputQueue, clearInputs, disposeReplayBar, sessionFsm, sim };
}

/**
 * Wraps `sim.startMission`, `sim.retrySector`, `sim.enterLevel2`, and `sim.enterLevel3` with
 * lazy sector hydration, baked-AO synchronization, shadow state resets, session FSM transitions,
 * and replay/telemetry recording lifecycle hooks.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @returns {(opts?: any) => any} Unwrapped `rawStartMission` for deterministic replay restarts.
 */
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
  const resolveAoSector = (lvl) => {
    if (lvl <= 3) return lvl;
    const biome = getBiomeForLevel(lvl);
    return biome === 'jungle' || biome === 'amazon' ? 3 : biome === 'canyon' ? 2 : 1;
  };
  if (typeof sim.enterSector === 'function') {
    const rawEnterSector = sim.enterSector;
    sim.enterSector = (lvl, ...args) => (
      gfx.hydrateDeferredEnv?.(),
      world.hydrateSector?.(lvl),
      gfx.syncBakedAoSector?.(resolveAoSector(lvl), false),
      rawEnterSector(lvl, ...args)
    );
  }
  const hasFlagParam = (k) => {
    const v = b.urlParams?.get?.(k);
    return Boolean(v && v !== '0');
  };
  const shouldBypassStagingHold = () =>
    Boolean(
      hasFlagParam('capture') ||
      hasFlagParam('replay') ||
      hasFlagParam('reveal') ||
      hasFlagParam('studio') ||
      hasFlagParam('demo') ||
      state.attractMode ||
      state.fixedVisualStep ||
      refs.replay.isActive() ||
      refs.replayRecorder?.isReplaying?.()
    );
  const rawStartMission = sim.startMission;
  sim.startMission = (opts) => {
    b.checkpointActiveRun?.(b, { schedule: true });
    const hashLvl = resolveLevelFromHash(typeof window !== 'undefined' ? window.location.hash : '').levelId;
    const lvl = Number(opts?.startLevel) || hashLvl || 1;
    if (lvl >= 2) (gfx.hydrateDeferredEnv?.(), world.hydrateSector?.(lvl));
    if (lvl === 3) void gfx.preloadS3BiomeFeatures?.();
    gfx.syncBakedAoSector?.(resolveAoSector(lvl), false);
    resetLive();
    state.takeoverMode = false;
    b.disposeReplayBar();
    if (!b._launchingGhost) refs.ghostChallenge?.stop?.();
    if (refs.replay.isActive()) refs.replay.stopReplay({ preserveSession: true });
    const st = gfx.staticShadows?.getStats?.();
    if (!(lvl === 1 && !opts?.startBoss && st?.activeLevel === 1 && st?.activePhase === 1 && st?.bakesTotal > 0))
      gfx.staticShadows?.resetState?.();
    sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
    const isTouch = Boolean(refs.touch.isEnabled?.());
    refs.telemetry?.noteRunStart?.({ retry: false, isTouch });
    refs.replayRecorder?.beginHumanRun?.(opts, { inputDevice: devOf(isTouch) });
    const res = rawStartMission(opts);
    refs.stageReadiness?.beginHold?.(resolveAoSector(lvl), { bypass: shouldBypassStagingHold() });
    return res;
  };
  const rawRetry = sim.retrySector;
  if (typeof rawRetry === 'function') {
    sim.retrySector = (opts = null) => {
      if (opts?.fromReplay) return rawRetry();
      const isTakeover = Boolean(state.takeoverMode);
      refs.ghostChallenge?.stop?.();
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
      if (isTakeover) state.takeoverMode = true;
      else if (wasRep)
        refs.replayRecorder?.beginHumanRun?.(
          { startLevel: state.checkpoint?.level || state.level || 1 },
          { inputDevice: devOf(isTouch) }
        );
      const res = rawRetry();
      if (isTakeover) state.takeoverMode = true;
      else if (!wasRep) {
        refs.replayRecorder?.noteRetrySector?.();
        b.checkpointActiveRun?.(b, { keepalive: false });
      }
      refs.stageReadiness?.beginHold?.(resolveAoSector(state.level || 1), { bypass: shouldBypassStagingHold() });
      return res;
    };
  }
  return rawStartMission;
}

/**
 * Connects outbox event consumer, profiler provider, photo/input controllers,
 * lazy replay session actions, and the root `appController`.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {{ uiShell: any, endScreen: any, sectorBanner: any, photoOverlay: any, dbg: any }} uiRefs UI and debug controllers.
 * @param {Record<string, any>} [deps] Optional factory overrides for unit tests.
 * @returns {{ profilerProvider: ReturnType<typeof createProfilerProvider>, replayMenuActions: ReturnType<typeof createLazyReplaySessionActions> }} Profiler provider and replay menu actions.
 */
export function wireGameplayAndInputs(b, { uiShell, endScreen, sectorBanner, photoOverlay, dbg }, deps = {}) {
  const { state, keys, gfx, world, sim, audio, comms, haptics } = b;
  const { commandBus, sessionFsm, clearInputs, replayCloud, refs } = b;
  const isReplaySessionActive = () =>
    Boolean(
      sessionFsm.isReplaySession() ||
      refs.replay.isActive() ||
      refs.replayRecorder?.isReplaying?.() ||
      refs.replayRecorder?.getStatus?.().mode === 'replay_done'
    );
  let runStartLevel = 1;
  let pendingSaveLastReplay = Promise.resolve();
  /** @type {ReturnType<typeof setTimeout> | number} */
  let copyResetTimer = 0;
  const obCfg = { audioEngine: audio, comms, haptics, state, uiScreens: { endScreen, sectorBanner } };
  b.outboxConsumer = (deps.createOutboxConsumer || createOutboxConsumer)(
    Object.assign(obCfg, {
      getRunMetrics: () => refs.hud?.getRunMetrics?.() ?? null,
      isAttractMode: () => Boolean(state.attractMode),
      isReplayMode: isReplaySessionActive,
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
        if (!state.takeoverMode && refs.replayRecorder?.isRecording?.()) {
          refs.replayRecorder.pauseRecordingAtMissionEnd?.();
          const snap = refs.replayRecorder.snapshotRecordingCopy();
          pendingSaveLastReplay = refs.replayRecorder
            .saveLastReplay()
            .then((r) => r?.ok && uiShell.syncReplayButtons?.(true))
            .catch((err) => console.warn('Failed to save last replay:', err));
          replayCloud
            .scheduleRunUpload({ recording: snap })
            .catch((err) => console.warn('Failed to schedule cloud replay upload:', err));
        }
        const ghostResult = refs.ghostChallenge?.isActive?.() ? refs.ghostChallenge.getSummary(info.score) : null;
        let progressDelta = null;
        if (!state.takeoverMode && !isReplaySessionActive()) {
          const endLvl = Number(info.level) || state.level || 1;
          const clearedIntermediateSectors = [];
          for (let mid = runStartLevel; mid < endLvl; mid++) clearedIntermediateSectors.push(mid);
          progressDelta = recordMissionOutcome({
            victory: info.victory,
            level: endLvl,
            score: info.score,
            rank: info.report?.rank?.letter ?? null,
            bestCombo: state.bestCombo || 1,
            runStats: state.runStats || null,
            clearedIntermediateSectors,
            campaignComplete: Boolean(
              info.victory && runStartLevel === 1 && endLvl >= 3 && !info.report?.nextSector
            ),
          });
          uiShell.startScreen?.recordMissionEnd?.({
            ...info,
            records: progressDelta.records,
            unlocks: progressDelta.unlocks,
          });
          uiShell.refreshUnlocks?.(progressDelta.unlocks);
        }
        uiShell.syncReplayButtons?.();
        return { progressDelta, ghostResult };
      },
      onMissionStart: () => {
        runStartLevel = Number(state.level) || 1;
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
  const photo = wirePhotoAndInputs(b, { uiShell, sectorBanner, photoOverlay, dbg }, deps);
  refs.stageReadiness = createStageReadinessController({
    state,
    gfx,
    sectorBanner,
    getLoop: () => refs.loop,
    settings: b.settings,
  });

  const actCfg = {
    state,
    sessionFsm,
    sim,
    audio,
    uiShell,
    photo,
    keys,
    clearInputs,
    clearVeil: () => clearVeil(sectorBanner),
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
      ensureLevelRegistered: (id) => refs.ensureLevelRegistered?.(id),
      onStopGhost: () => refs.ghostChallenge?.stop?.(),
    }),
    { ensureReplayRecorder: () => refs.ensureReplayRecorder?.() }
  );
  const resolveChallengeUrl = (id) =>
    buildChallengeUrl(id, typeof window !== 'undefined' ? window.location : null);
  const appCfg = { commandBus, state, keys, sim, world, audio, photo, uiShell, sessionFsm, gfx, dbg };
  refs.appController = createAppController(
    Object.assign(appCfg, {
      replayActions: replayMenuActions,
      clearTransientInputs: clearInputs,
      onCancelStagingHold: () => refs.stageReadiness?.cancelHold?.(),
      onStopGhost: () => refs.ghostChallenge?.stop?.(),
      onChallengeGhost: async () => {
        await pendingSaveLastReplay;
        const target = refs.ghostChallenge?.getSummary?.()?.replayId;
        if (typeof window !== 'undefined' && window.location?.assign)
          window.location.assign(resolveChallengeUrl(target));
      },
      onCopyChallenge: async () => {
        const url = resolveChallengeUrl(refs.ghostChallenge?.getSummary?.()?.replayId);
        const btn = typeof document !== 'undefined' ? document.getElementById('btn-end-copy-challenge') : null;
        if (btn && !btn.dataset.origLabel) {
          btn.dataset.origLabel = btn.textContent || 'COPY CHALLENGE';
          btn.dataset.origAria = btn.getAttribute?.('aria-label') || btn.dataset.origLabel;
        }
        const writeFn = globalThis.navigator?.clipboard?.writeText;
        let copied = false;
        if (typeof writeFn === 'function') {
          try {
            await writeFn.call(globalThis.navigator.clipboard, url);
            copied = true;
          } catch (err) {
            console.warn('Clipboard copy failed:', err);
          }
        }
        if (btn) {
          if (copyResetTimer) globalThis.clearTimeout?.(copyResetTimer);
          const msg = copied ? 'CHALLENGE LINK COPIED' : 'COPY FAILED';
          btn.textContent = msg;
          btn.setAttribute?.('aria-label', msg);
          copyResetTimer = globalThis.setTimeout?.(() => {
            copyResetTimer = 0;
            btn.textContent = btn.dataset.origLabel || 'COPY CHALLENGE';
            btn.setAttribute?.('aria-label', btn.dataset.origAria || 'COPY CHALLENGE');
          }, 2200);
        }
        return { ok: copied, url };
      },
      onVisualChange: () => refs.loop?.requestPausedRender?.(),
      onPhotoCapture: () => {
        if (!photo?.isActive?.()) return false;
        const tl = refs.replayBarAdapter?.getTimelineState?.();
        const tick = tl?.tick ?? Math.round((state.simTime || 0) * 60);
        return photoOverlay?.capturePng?.({
          renderFrame: () => refs.loop?.renderCurrentFrame?.(),
          canvas: gfx.renderer?.domElement,
          level: state.level || 1,
          tick,
        });
      },
      onPhotoStepFrame: (delta) => refs.replayBarAdapter?.stepPhotoFrame?.(delta),
    })
  );
  return { profilerProvider, replayMenuActions };
}
