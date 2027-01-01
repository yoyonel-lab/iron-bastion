// @ts-check
import { isCoarsePointer } from '../core/device.js';
import { GAME_EVENT, GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { SESSION_EVENT, SESSION_STATE } from '../core/sessionFsm.js';
import { CMD } from '../core/commandBus.js';
import { V2_RAIL_DEMO_LEVEL_ID } from '../core/v2RailBridge.js';
import {
  MIN_INTERRUPTED_UPLOAD_TICKS,
  PERIODIC_CHECKPOINT_INTERVAL_TICKS,
  buildChallengeUrl,
  createPeriodicCheckpointTracker,
  decompressReplayBinary,
  hasSavedLocalReplay,
} from '../core/replayFormat.js';
import { createGameLoop } from './loop.js';
import { createReplayController, isSafeReplayPath } from './replayController.js';
import { createLazyReplayCloud, createLazyReplaysModal, createLazySessionTelemetry } from './lazyBootAdapters.js';
import { scheduleSecondaryPrecompile, scheduleSector3BackgroundWarmup } from './sectorLifecycle.js';

/** Re-exported predicate checking whether a local IBR2 replay is saved in `localStorage`. */
export { hasSavedLocalReplay };

const ATTRACT_REPLAY_URL = 'replays/campaign.ibr2';
/** Progress stage percentage when loading the attract-mode campaign demo (%). */
const ATTRACT_LOAD_STAGE_PCT = 92;
/** Progress stage percentage when first frame is ready and menu reveals (%). */
const LAUNCH_READY_STAGE_PCT = 100;
/** Staggered first-frame deferral counts on boot/mobile for shadows, water reflections, and ship reflections (frames). */
const BOOT_DEFER_SHADOW_FRAMES = 1;
const BOOT_DEFER_WATER_REFL_FRAMES = 2;
const BOOT_DEFER_SHIP_REFL_FRAMES = 3;
const DEFAULT_CORRIDOR_FOG_NEAR = 95;

const clearVeil = (b) => {
  b?.setTransitionVeil?.(0, '#ffffff');
  b?.hideBanner?.();
};
const ensureV2Lvl = (/** @type {number} */ id) =>
  id === V2_RAIL_DEMO_LEVEL_ID ? ensureV2DemoLevelRegistered() : null;

/**
 * Resolves and decompresses the attract-mode campaign replay, consuming any early
 * `<head>` `window.__CAMPAIGN_REPLAY_PROMISE__` prefetch or falling back to `fetch`.
 *
 * @returns {Promise<any | null>} Decoded IBR2 attract replay payload or `null` if unavailable.
 */
export async function resolveAttractReplayData() {
  try {
    const win = /** @type {any} */ (window);
    const prefetched = win.__CAMPAIGN_REPLAY_PROMISE__;
    const raw = prefetched
      ? await prefetched.finally(() => delete win.__CAMPAIGN_REPLAY_PROMISE__)
      : await fetch(ATTRACT_REPLAY_URL).then((r) => (r.ok ? r.arrayBuffer() : null));
    return raw ? await decompressReplayBinary(raw) : null;
  } catch {
    return null;
  }
}

const bootHelpers = { clearVeil, ensureV2Lvl, isSafeReplayPath, scheduleSecondaryPrecompile };

/**
 * Lazily imports `replaySession.js`, builds a `createReplayBarAdapter`, and mounts the replay bar.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {any} replayRecorder Replay recorder instance.
 * @param {'ibr2' | 'json'} initialKind Active replay backend kind.
 * @returns {Promise<void>}
 */
export async function mountReplayBarAdapter(b, replayRecorder, initialKind) {
  const { mountReplayBarAdapterImpl } = await import('./replaySession.js');
  return mountReplayBarAdapterImpl(b, replayRecorder, initialKind, bootHelpers);
}

/**
 * Executes an IBR2 replay bootstrap runner (cloud or `'last'`), mounting the replay bar on success.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {any} replayRecorder Replay recorder instance.
 * @param {boolean} captureMode Whether headless screenshot capture mode is active.
 * @param {() => Promise<any>} runner Async replay starter returning `{ ok, error }`.
 * @param {string} warnMsg Warning message logged when `runner` returns non-ok.
 * @param {string} errMsg Error message logged when `runner` throws.
 * @returns {Promise<void>}
 */
export async function launchIbr2Bootstrap(b, replayRecorder, captureMode, runner, warnMsg, errMsg) {
  const { launchIbr2BootstrapImpl } = await import('./replaySession.js');
  return launchIbr2BootstrapImpl(b, replayRecorder, captureMode, runner, warnMsg, errMsg, bootHelpers);
}

/** @type {Promise<number> | null} */
let v2DemoLevelPromise = null;

/**
 * Lazily imports and registers the built-in `schemaVersion: 2` demo level (single-flight).
 * Clears the cached promise on rejection so callers can retry cleanly.
 *
 * @returns {Promise<number>} Registered demo level ID.
 */
export function ensureV2DemoLevelRegistered() {
  v2DemoLevelPromise ??= Promise.all([
    import('../core/v2DemoLevel.js'),
    import('../core/levelSchema.js'),
    import('../gameplay/levelLoader.js'),
  ])
    .then(
      async ([
        { V2_RAIL_DEMO_LEVEL_ID, buildV2RailDemoLevel },
        { validateLevelDefinition },
        { ensureV2RuntimeLoaded, getLevel, registerLevel },
      ]) => {
        await ensureV2RuntimeLoaded();
        if (!getLevel(V2_RAIL_DEMO_LEVEL_ID)) {
          registerLevel(buildV2RailDemoLevel(), validateLevelDefinition);
        }
        return V2_RAIL_DEMO_LEVEL_ID;
      }
    )
    .catch((err) => {
      v2DemoLevelPromise = null;
      throw err;
    });
  return v2DemoLevelPromise;
}

/**
 * Bootstraps direct replay launch from `?replay=<cloudId|challengeId|last|url>`, dismissing the splash,
 * ensuring the recorder and audio scores are loaded, and launching either playback or Ghost Challenge mode.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {string} replayUrl Query parameter value from `?replay=`.
 * @param {boolean} captureMode Whether headless screenshot capture mode is active.
 * @returns {Promise<void>}
 */
export async function launchReplayMode(b, replayUrl, captureMode) {
  const { launchReplayModeImpl } = await import('./replaySession.js');
  return launchReplayModeImpl(b, replayUrl, captureMode, bootHelpers);
}

/**
 * Lazily registers and launches the playable `schemaVersion: 2` 3D Bishop rail & reconvergent fork
 * sandbox (`?demo=v2-rail3d`, `task play:v2`) without adding a single byte to S1-S3 static boot.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {boolean} captureMode Whether headless capture mode is active.
 * @returns {Promise<void>}
 */
async function launchV2RailDemoMode(b, captureMode) {
  b.splash.dismissImmediate();
  const demoLevelId = await ensureV2DemoLevelRegistered();
  await b.refs.ensureReplayRecorder?.();
  await b.exposeDebugApi();
  b.sim.startMission({ startLevel: demoLevelId, jumpToBoss: false });
  if (!captureMode) {
    b.refs.loop.start();
    scheduleSecondaryPrecompile(b);
  }
}

/**
 * Lazily registers and launches the playable Sector 04 Réunion Volcanic Island showcase
 * (`?demo=s4-island`, `task play:s4`) inside REAL S1 Ocean/Sky/Sun/Clouds WebGL2.
 * Zero bytes added to S1-S3 static boot.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {boolean} captureMode Whether headless capture mode is active.
 * @returns {Promise<void>}
 */
async function launchS4IslandDemoMode(b, captureMode) {
  b.splash.setStage?.(86, 'Loading Sector 04 Réunion…');
  const [
    { S4_ISLAND_DEMO_LEVEL_ID, buildS4IslandDemoLevel, resolveS4IslandScale },
    { validateLevelDefinition },
    { ensureV2RuntimeLoaded, getLevel, registerLevel },
    { createS4IslandStage },
    { createS4TimelineDock },
    { syncV2RailFrameForScroll },
  ] = await Promise.all([
    import('../core/s4IslandDemoLevel.js'),
    import('../core/levelSchema.js'),
    import('../gameplay/levelLoader.js'),
    import('../graphics/s4IslandStage.js'),
    import('../ui/s4TimelineDock.js'),
    import('../gameplay/v2RailRuntime.js'),
  ]);
  const s4Scale = resolveS4IslandScale(new URLSearchParams(window.location.search).get('s4Scale'));
  await ensureV2RuntimeLoaded();
  if (!getLevel(S4_ISLAND_DEMO_LEVEL_ID)) {
    registerLevel(buildS4IslandDemoLevel(s4Scale), validateLevelDefinition);
  }
  await b.refs.ensureReplayRecorder?.();
  await b.exposeDebugApi();
  if (!b.refs.s4IslandStage) {
    b.refs.s4IslandStage = await createS4IslandStage({
      renderer: b.gfx.renderer,
      scene: b.gfx.scene,
      camera: b.gfx.camera,
      skyDome: b.gfx.skyDome,
      vistaRings: b.gfx.vistaRings,
      oceanMesh: b.gfx.oceanMesh,
      oceanUniforms: b.gfx.oceanUniforms,
      skyUniforms: b.gfx.skyUniforms,
      textures: b.gfx.textures,
      sceneryList: b.world?.sceneryList,
      waterReflections: b.gfx.waterReflections,
      markStaticSubtreeDirty: b.gfx.markStaticSubtreeDirty,
      refreshActiveBiome: b.gfx.refreshActiveBiome,
      terrainScale: s4Scale,
      preset: b.settings?.preset,
      gpuProfile: b.gfx.postfx?.getGpuProfile?.(),
    });
  }
  b.sim.startMission({ startLevel: S4_ISLAND_DEMO_LEVEL_ID, jumpToBoss: false });
  b.refs.s4TimelineDock?.dispose?.();
  b.refs.s4TimelineDock = createS4TimelineDock({
    state: b.state,
    kin: b.kin,
    syncRailFrame: () => syncV2RailFrameForScroll(b.state, b.kin),
    stage: b.refs.s4IslandStage,
    getShaderTime: () => b.gfx.oceanUniforms?.uTime?.value ?? b.state.simTime ?? 0,
  });
  b.refs.s4IslandStage.update(b.state, b.gfx.oceanUniforms?.uTime?.value ?? 0, b.state.worldScrollZ ?? 0);
  b.refs.s4TimelineDock.render();
  if (!captureMode) {
    b.refs.loop.start();
    await b.splash.yieldToPaint?.();
    await b.splash.yieldToPaint?.();
    b.splash.setStage?.(LAUNCH_READY_STAGE_PCT, 'Ready for launch', 'firstFrameReadyMs');
    b.splash.dismissImmediate();
    scheduleSecondaryPrecompile(b);
  } else {
    b.splash.dismissImmediate();
  }
}

/**
 * Selects and launches the initial boot mode (`?demo=v2-rail3d`, `?demo=s4-island`, `?reveal=`, `?replay=`,
 * `?capture=1`, or live title + attract-mode demo), staggers deferred shadow/reflection passes, reveals the
 * start menu, and kicks off wave-2 shader precompilation.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @returns {Promise<void>}
 */
export async function launchInitialMode(b) {
  const { urlParams, splash, gfx, settings, refs } = b;
  const captureMode = urlParams.get('capture') === '1';
  const replayUrl = urlParams.get('replay');
  const revealParam = urlParams.get('reveal');
  const demoParam = urlParams.get('demo');
  if (demoParam === 'v2-rail3d') return launchV2RailDemoMode(b, captureMode);
  if (demoParam === 's4-island') return launchS4IslandDemoMode(b, captureMode);
  if (revealParam) {
    splash.dismissImmediate();
    await b.exposeDebugApi();
    b.sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
    await refs.dbg.startRevealMode(Number.parseInt(revealParam, 10) || 1, () =>
      refs.appController?.returnToMissionSelect?.()
    );
    if (!captureMode) refs.loop.start();
    return;
  }
  if (replayUrl) return launchReplayMode(b, replayUrl, captureMode);
  if (captureMode) {
    splash.dismissImmediate();
    return void (await b.exposeDebugApi());
  }
  if (urlParams.get('noattract') !== '1') {
    splash.setStage(ATTRACT_LOAD_STAGE_PCT, 'Starting live campaign demo…', 'attractLoadStartMs');
    const attractData = await (b.attractDataPromise || resolveAttractReplayData());
    if (attractData) {
      try {
        refs.replay.loadReplay(attractData, { attractMode: true, loop: true });
        splash.mark('attractLoadedMs');
      } catch (err) {
        console.warn('Attract replay unavailable:', err);
      }
    }
  }
  const debugDeps = await b.exposeDebugApi({ preloadOnly: true });
  gfx.staticShadows?.setDeferredBake?.(BOOT_DEFER_SHADOW_FRAMES);
  if (settings?.preset === 'MOBILE' || gfx.gpuProfile?.isMobile) {
    gfx.waterReflections?.setDeferredRender?.(BOOT_DEFER_WATER_REFL_FRAMES);
    gfx.shipReflections?.setDeferredCapture?.(BOOT_DEFER_SHIP_REFL_FRAMES);
  }
  refs.loop.start();
  await splash.yieldToPaint();
  splash.setStage(LAUNCH_READY_STAGE_PCT, 'Ready for launch', 'firstFrameReadyMs');
  splash.revealStartMenu();
  b.exposeDebugApi({ preloaded: debugDeps });
  scheduleSecondaryPrecompile(b);
}

/**
 * Snapshots an active human run above `MIN_INTERRUPTED_UPLOAD_TICKS` and queues or uploads it
 * marked `INTERRUPTED` via keepalive sync, async gzip checkpoint, or idle scheduled upload.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {{ keepalive?: boolean, schedule?: boolean, asyncGzip?: boolean }} [opts] Checkpoint transport mode.
 */
export function checkpointActiveRun(b, { keepalive = false, schedule = false, asyncGzip = false } = {}) {
  const { isActiveLiveRun, replayCloud, refs } = b;
  if (!isActiveLiveRun()) return;
  const snap = refs.replayRecorder?.snapshotRecordingCopy?.();
  if (!snap || snap.totalTicks < MIN_INTERRUPTED_UPLOAD_TICKS) return;
  snap.meta = { ...(snap.meta || {}), endFsm: 'INTERRUPTED' };
  if (schedule) replayCloud.scheduleRunUpload({ recording: snap }).catch(() => {});
  else if (asyncGzip)
    replayCloud.checkpointAsync({ recording: snap, minTicks: MIN_INTERRUPTED_UPLOAD_TICKS }).catch(() => {});
  else replayCloud.enqueueSync({ recording: snap, minTicks: MIN_INTERRUPTED_UPLOAD_TICKS, keepalive });
}

const resumeInlineReplay = (b) => {
  b._inlineReplayResume = false;
  if (b.sessionFsm?.getState?.() === SESSION_STATE.REPLAY_PAUSED) b.sessionFsm.dispatch(SESSION_EVENT.PLAY);
  b.audio?.setPauseDuck?.(false);
  b.refs.loop?.flushResumeClock?.();
  b.refs.replayBar?.wakeDeck?.();
};

/**
 * Builds the lazy My Replays history modal wired to local `replayRecorder` summaries,
 * `replayCloud` outbox/API actions, and `commandBus` playback/export commands.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {Record<string, any>} replayMenuActions Replay session actions controller.
 * @param {typeof createLazyReplaysModal} [createModal] Optional modal factory override for tests.
 * @returns {ReturnType<typeof createLazyReplaysModal>} Lazy replay history modal handle.
 */
export function buildReplaysModal(b, replayMenuActions, createModal = createLazyReplaysModal) {
  const { audio, replayCloud, commandBus, settings, refs } = b;
  b._resumeInlineReplay = () => resumeInlineReplay(b);
  const modal = createModal({
    sound: audio,
    listReplays: (/** @type {any} */ o) => replayCloud.listMyReplays(o),
    getLocalReplay: () => refs.replayRecorder?.readLastReplaySummary?.() ?? null,
    flushOutbox: (/** @type {any} */ o) => replayCloud.flushOutbox(o),
    isCloudEnabled: () => settings.replayCloud !== false,
    onPlayReplay: (/** @type {any} */ row) => {
      if (row.local) {
        b._inlineReplayResume = false;
        return (modal.close({ restoreFocus: false }), commandBus.dispatch(CMD.REPLAY_WATCH_LAST));
      }
      const pendingBytes = row.pending ? replayCloud.readPendingOutboxBytes(row.run_id) : null;
      return commandBus.dispatch(CMD.REPLAY_PLAY_CLOUD, { id: row.id, pendingBytes });
    },
    onGhostReplay: (/** @type {any} */ row) => {
      modal.close({ restoreFocus: false });
      if (typeof window !== 'undefined' && window.location?.assign) {
        window.location.assign(buildChallengeUrl(row?.id, window.location));
      }
    },
    onDownloadReplay: (/** @type {any} */ row) => {
      if (row.local) return commandBus.dispatch(CMD.REPLAY_SAVE_IBR2);
      const pb = row.pending ? replayCloud.readPendingOutboxBytes(row.run_id) : null;
      replayMenuActions.downloadCloudRow(row, pb).catch(() => {});
    },
    onAutoSyncLocal: async () => {
      const payload = await refs.replayRecorder?.readLastReplayForUpload?.();
      return payload ? replayCloud.uploadNow({ ...payload, bypassAutoCheck: true }) : { ok: false };
    },
    onDeleteReplay: (/** @type {any} */ row) =>
      import('./replaySession.js').then((m) => m.deleteModalReplayRow(b, row)),
    onOpenImport: () => {
      b._inlineReplayResume = false;
      audio?.setPauseDuck?.(false);
      modal.close({ restoreFocus: false });
      refs.uiShell.openImportPicker?.();
    },
    onCountChange: (/** @type {number} */ c) => refs.uiShell.syncCloudBadge?.(c),
    onClose: (/** @type {{ reason?: string }} */ { reason } = {}) => {
      if (reason === 'cancel') {
        replayMenuActions?.cancelPendingCloudSwitch?.();
        if (b._inlineReplayResume) resumeInlineReplay(b);
      } else b._inlineReplayResume = false;
    },
  });
  return modal;
}

/**
 * Returns an async mounter that disposes any existing replay bar, lazy-loads `ui/replayBar.js`,
 * and attaches the new bar onto `b.refs.uiShell`.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {() => Promise<any>} [loadBar] Optional dynamic import override for tests.
 * @returns {(onRestart: () => void, controller?: any) => Promise<any>} Async replay bar mounter.
 */
export function createReplayBarMounter(b, loadBar = () => import('../ui/replayBar.js')) {
  b._resumeInlineReplay ||= () => resumeInlineReplay(b);
  return async (onRestart, controller = null) => {
    const { mountReplayBarInstance } = await import('./replaySession.js');
    return mountReplayBarInstance(b, loadBar, onRestart, controller, CMD);
  };
}

/**
 * Instantiates the lazy `sessionTelemetry` and `replayCloud` adapters, linking cloud sync
 * status badges and subscribing to `settingsStore` UI changes to flush the outbox when enabled.
 *
 * @param {Record<string, any>} opts Boot state, settings, graphics, audio, splash, and preloaded modules.
 * @returns {{ isActiveLiveRun: () => boolean, replayCloud: ReturnType<typeof createLazyReplayCloud> }} Active-run predicate and lazy cloud client.
 */
export function createTelemetryAndCloud(opts) {
  const { state, settings, settingsStore, gfx, audio, splash, urlParams, refs, getVersionInfo } = opts;
  const { telemetryMod, replayCloudMod } = opts;
  const isActiveLiveRun = () => {
    if (state.takeoverMode || !refs.replayRecorder?.isRecording?.()) return false;
    const caps = getStateCaps(state.fsm?.current);
    return Boolean(caps.started && !caps.ended);
  };
  const telCfg = { state, settings, renderer: gfx.renderer, postfx: gfx.postfx, sound: audio, splash, urlParams };
  refs.telemetry = createLazySessionTelemetry(
    Object.assign(telCfg, { getVersionInfo }),
    telemetryMod ? { loadModule: () => telemetryMod } : undefined
  );
  const replayCloud = createLazyReplayCloud(
    {
      settings,
      urlParams,
      getUploadContext: () => refs.telemetry?.getUploadContext?.() ?? null,
      getActiveRunId: () => (isActiveLiveRun() ? refs.replayRecorder?.getStatus?.().runId || '' : ''),
      onSyncStatusChange: (/** @type {any} */ st) => {
        refs.uiShell?.syncCloudStatus?.(st);
        if (st.status === 'synced' || st.status === 'queued') {
          replayCloud
            .listMyReplays({ limit: 1 })
            .then((r) => {
              if (r?.ok) refs.uiShell?.syncCloudBadge?.(Math.max(r.total || 0, r.pending?.length || 0));
              else if (st.pending > 0) refs.uiShell?.syncCloudBadge?.(st.pending);
            })
            .catch(() => {});
        }
      },
    },
    replayCloudMod ? { loadModule: () => replayCloudMod } : undefined
  );
  settingsStore.subscribe('ui', (cfg) => cfg.replayCloud !== false && replayCloud.flushOutbox().catch(() => {}));
  return { isActiveLiveRun, replayCloud };
}

/**
 * Wires the main `createGameLoop`, `createReplayController`, periodic interrupted-run checkpointing,
 * and the lazy `ensureReplayRecorder` initializer onto `b.refs`.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {(opts?: any) => any} rawStartMission Unwrapped mission starter for deterministic replay resets.
 * @param {Record<string, any>} [deps] Optional factory overrides for unit tests.
 */
export function wireReplaysAndLoop(b, rawStartMission, deps = {}) {
  const { state, kin, keys, gfx, world, sim, settings, audio, sessionFsm, outboxConsumer, refs } = b;
  const { endScreen, sectorBanner, comms, tickInputQueue } = b;
  const cpTracker = createPeriodicCheckpointTracker(PERIODIC_CHECKPOINT_INTERVAL_TICKS);
  const maybePeriodicCheckpoint = () => {
    const t = refs.replayRecorder?.getRecordedTicks?.() || 0;
    if (cpTracker.shouldCheckpoint(t)) checkpointActiveRun(b, { asyncGzip: true });
  };
  const loopCfg = { state, kin, ...world, ...gfx, sim, hud: refs.hud, settings };
  Object.assign(loopCfg, {
    pollInputs: (/** @type {number} */ dt) => (refs.gamepad.poll(dt), refs.photo.stepKeyboardOrbit(keys, dt)),
    onPhysicsTick: () => (
      refs.dbg.refs.analysis?.recordTick(),
      refs.dbg.refs.debugClock?.recordFrame(),
      maybePeriodicCheckpoint()
    ),
    onAfterPhysics: (/** @type {number} */ dt) => {
      outboxConsumer.flush(sim.outbox);
      if (!state.attractMode) comms.updateComms(dt);
      refs.dbg.refs.reveal?.tick(dt);
    },
    onAfterInterpolate: (/** @type {number} */ z) => {
      const r = refs.dbg.refs;
      refs.s4IslandStage?.update(state, gfx.oceanUniforms?.uTime?.value ?? state.simTime ?? 0, z);
      refs.s4TimelineDock?.render?.();
      r.st4d?.update(z);
      r.shadowDebugger?.update();
      r.shadowInspector?.renderTelemetry();
      r.giInspector?.update();
      r.giInspectorPanel?.renderTelemetry();
      r.analysis?.render();
      r.reveal?.render();
      refs.ghostChallenge?.update?.(
        state.simTime,
        state.score,
        state.altitudeFrame?.renderFloorY ?? state.plateauY ?? 0
      );
      refs.replayBar?.render();
    },
    onPostRender: (/** @type {any} */ rend) => (
      refs.dbg.refs.shadowDebugger?.renderOverlay(rend),
      gfx.shipReflections?.renderDebugOverlay?.(rend)
    ),
    onFrameTelemetry: (/** @type {number} */ rawDtMs, /** @type {any} */ stats) =>
      refs.telemetry?.recordFrame(rawDtMs, stats),
    onStagingHoldStep: (/** @type {number} */ nowMs) => refs.stageReadiness?.stepHold?.(nowMs),
    onEnterSector2: () => scheduleSector3BackgroundWarmup(b, { delayMs: 2200 }),
    isPaused: () => refs.pauseMenu.isPaused(),
    isModalSuspended: () => Boolean(refs.uiShell?.isModalOpen?.()),
    isSecondaryActive: () => Boolean(refs.uiShell?.isSecondaryStageActive?.()),
  });
  refs.loop = (deps.createGameLoop || createGameLoop)(loopCfg);
  gfx.setOnVisualInvalidate?.(() => refs.loop?.requestPausedRender?.());
  const shared = { state, keys, sim, scene: gfx.scene, sessionFsm, getLoopRef: () => refs.loop };
  Object.assign(shared, {
    onBeforeSeek: (/** @type {any} */ seekOpts) => {
      refs.stageReadiness?.cancelHold?.();
      world.ensureAllSectorsHydrated?.();
      gfx.setFogNear(DEFAULT_CORRIDOR_FOG_NEAR);
      if (!seekOpts?.preservePhotoCamera)
        refs.photo.exitPhotoMode({ restoreCamera: false, flushResume: false, syncSession: false });
      else if (state.fsm?.current === GAME_STATE.PAUSED_PHOTO) sim.fsm.dispatch(GAME_EVENT.RESUME_PHOTO);
    },
    onBeforeSlice: () => refs.loop.restoreBossIngress?.(),
    onReplayEnded: () => refs.replayBar?.syncControls?.(),
    flushOutbox: () => outboxConsumer.flush(sim.outbox),
    flushSilentBgm: () => outboxConsumer.flushSilentBgm(sim.outbox),
    clearOutbox: () => sim.outbox?.clear?.(),
    preloadAudioScores: () => audio.ensureAllScores(),
    setSilentSeek: (/** @type {boolean} */ a) => audio.setSilentSeek(a),
    onAudioResync: (/** @type {number} */ t) => audio.resyncBgm(t),
    getBgmLogicalSnapshot: () => audio.getBgmLogicalSnapshot(),
    restoreBgmLogicalSnapshot: (/** @type {any} */ s, /** @type {number} */ t) =>
      audio.restoreBgmLogicalSnapshot(s, t),
    onCutSeeked: () => {
      endScreen.hide();
      clearVeil(sectorBanner);
      sectorBanner.showMissionHud();
      sectorBanner.setDamageVignette(0);
      gfx.setExposurePulse(0);
      gfx.setDesaturate(0);
      gfx.waterVfx?.reset();
      gfx.waterPenetration?.reset();
      gfx.ringCollectVfx?.clear();
      comms.dismissComms();
      refs.dbg.refs.analysis?.reset();
      world.arenas?.resetPyroContinuous?.();
      refs.loop.renderCurrentFrame?.();
    },
  });
  refs.ensureLevelRegistered = ensureV2Lvl;
  refs.replay = (deps.createReplayController || createReplayController)({
    ...shared,
    startMissionImpl: rawStartMission,
    ensureLevelRegistered: refs.ensureLevelRegistered,
    setBeforePhysicsStep: (/** @type {any} */ fn) => refs.loop.setBeforePhysicsStep?.(fn),
    onReplayChange: (/** @type {{ active: boolean, replayUrl?: string | null }} */ { active, replayUrl }) => {
      if (active) {
        refs.stageReadiness?.cancelHold?.();
        refs.replayRecorder?.stop?.();
      }
      refs.dbg.refs.analysis?.reset();
      if (refs.dbg.refs.analysis?.isEnabled() && active && replayUrl)
        refs.dbg.refs.analysis.loadTraceForReplayUrl(replayUrl);
    },
  });
  /** @type {Promise<any> | null} */
  let recPromise = null;
  refs.ensureReplayRecorder = () => {
    if (refs.replayRecorder) return Promise.resolve(refs.replayRecorder);
    return (recPromise ??= (b.replayRecorderMod || import('./replayRecorder.js')).then(
      ({ createReplayRecorder }) => {
        if (!refs.replayRecorder) {
          const recCfg = { ...shared, rawStartMission, tickInputQueue, getVersionInfo: b.getVersionInfo };
          refs.replayRecorder = createReplayRecorder(
            Object.assign(recCfg, {
              isExternalReplayActive: () => refs.replay.isActive(),
              resolveDefaultDebrisMode: () =>
                isCoarsePointer() || ['MOBILE', 'PERF', 'PERFORMANCE'].includes(settings?.preset)
                  ? 'mobile'
                  : 'desktop',
              getGpuProfile: () => gfx.getGpuProfile?.()?.id || '',
            })
          );
          refs.replayRecorder.attachLoop();
        }
        return refs.replayRecorder;
      }
    ));
  };
}
