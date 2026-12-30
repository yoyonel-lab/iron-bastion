// @ts-check
import { isCoarsePointer } from '../core/device.js';
import { GAME_EVENT, GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { SESSION_EVENT, SESSION_STATE } from '../core/sessionFsm.js';
import { CMD } from '../core/commandBus.js';
import { V2_RAIL_DEMO_LEVEL_ID } from '../core/v2RailBridge.js';
import {
  MIN_INTERRUPTED_UPLOAD_TICKS,
  PERIODIC_CHECKPOINT_INTERVAL_TICKS,
  createPeriodicCheckpointTracker,
  decompressReplayBinary,
  hasSavedLocalReplay,
  parseCloudReplayParam,
} from '../core/replayFormat.js';
import { createGameLoop } from './loop.js';
import { createReplayController } from './replayController.js';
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

const clearVeil = (b) => {
  b?.setTransitionVeil?.(0, '#ffffff');
  b?.hideBanner?.();
};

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

/**
 * Lazily imports `replaySession.js`, builds a `createReplayBarAdapter`, and mounts the replay bar.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {any} replayRecorder Replay recorder instance.
 * @param {'ibr2' | 'json'} initialKind Active replay backend kind.
 * @returns {Promise<void>}
 */
export async function mountReplayBarAdapter(b, replayRecorder, initialKind) {
  const { createReplayBarAdapter } = await import('./replaySession.js');
  const o = {
    initialKind,
    replay: b.refs.replay,
    replayRecorder,
    state: b.state,
    sessionFsm: b.sessionFsm,
    photo: b.refs.photo,
    sim: b.sim,
    audio: b.audio,
    getLoopRef: () => b.refs.loop,
    clearVeil: () => clearVeil(b.sectorBanner),
    onStepSync: (/** @type {any} */ st) => b.refs.uiShell?.photoOverlay?.setReplayStepState?.(st),
    onLoopSeekFailed: () => b.refs.replayBar?.showNotice?.('LOOP SEEK FAILED', 2200),
    ensureLevelRegistered: (/** @type {number} */ id) =>
      id === V2_RAIL_DEMO_LEVEL_ID ? ensureV2DemoLevelRegistered() : null,
  };
  const ctrl = createReplayBarAdapter(o);
  await b.mountReplayBar(() => ctrl.restart(), ctrl);
}

/**
 * Executes an IBR2 replay bootstrap runner (cloud or `'last'`), mounting the replay bar on success,
 * starting the game loop (unless `captureMode`), and falling back to the start menu on failure.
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
  let started = false;
  try {
    const res = await runner();
    started = Boolean(res?.ok);
    if (!started) console.warn(warnMsg, res?.error || '');
  } catch (err) {
    console.error(errMsg, err);
  }
  if (started && !captureMode) await mountReplayBarAdapter(b, replayRecorder, 'ibr2');
  if (!captureMode) b.refs.loop.start();
  if (!started) b.splash.revealStartMenu();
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
 * Bootstraps direct replay launch from `?replay=<cloudId|last|url>`, dismissing the splash,
 * ensuring the recorder and audio scores are loaded, and mounting the replay bar.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {string} replayUrl Query parameter value from `?replay=`.
 * @param {boolean} captureMode Whether headless screenshot capture mode is active.
 * @returns {Promise<void>}
 */
export async function launchReplayMode(b, replayUrl, captureMode) {
  b.splash.dismissImmediate();
  const rec = (await b.refs.ensureReplayRecorder?.()) || b.refs.replayRecorder;
  await b.exposeDebugApi();
  await b.audio?.ensureAllScores?.();
  const cloudId = parseCloudReplayParam(replayUrl);
  if (cloudId) {
    const scope = b.urlParams?.get?.('scope') === 'admin' ? 'admin' : 'player';
    const run = () =>
      b.refs.replay.loadCloudReplay(cloudId, {
        replayCloud: b.replayCloud,
        replayRecorder: rec,
        scope,
        fixedVisualStep: false,
      });
    return launchIbr2Bootstrap(
      b,
      rec,
      captureMode,
      run,
      'Cloud replay unavailable or unauthorized:',
      'Cloud replay bootstrap failed:'
    );
  }
  if (replayUrl === 'last') {
    const run = async () => {
      const summary = await rec?.readLastReplaySummary?.().catch(() => null);
      if (summary?.sector_id === V2_RAIL_DEMO_LEVEL_ID) await ensureV2DemoLevelRegistered();
      return rec?.replayLastRun?.({ fixedVisualStep: false });
    };
    return launchIbr2Bootstrap(
      b,
      rec,
      captureMode,
      run,
      'No saved local replay found yet. Play a run with `task play` first.',
      'Last replay bootstrap failed:'
    );
  }
  try {
    await b.refs.replay.loadReplayFromUrl(replayUrl);
    if (!captureMode) await mountReplayBarAdapter(b, rec, 'json');
  } catch (err) {
    console.error('Replay bootstrap failed:', err);
    b.splash.revealStartMenu();
  }
  if (!captureMode) b.refs.loop.start();
}

/**
 * Lazily registers and launches the playable `schemaVersion: 2` 3D Bishop rail & reconvergent fork
 * sandbox (`?demo=v2-rail3d`, `task play:v2`) without adding a single byte to S1-S3 static boot.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {boolean} captureMode Whether headless capture mode is active.
 * @returns {Promise<void>}
 */
export async function launchV2RailDemoMode(b, captureMode) {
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
 * Selects and launches the initial boot mode (`?demo=v2-rail3d`, `?reveal=`, `?replay=`, `?capture=1`,
 * or live title + attract-mode demo), staggers deferred shadow/reflection passes, reveals the start menu,
 * and kicks off wave-2 shader precompilation.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @returns {Promise<void>}
 */
export async function launchInitialMode(b) {
  const { urlParams, splash, gfx, settings, refs } = b;
  const captureMode = urlParams.get('capture') === '1';
  const replayUrl = urlParams.get('replay');
  const revealParam = urlParams.get('reveal');
  if (urlParams.get('demo') === 'v2-rail3d') return launchV2RailDemoMode(b, captureMode);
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
  const modal = createModal({
    sound: audio,
    listReplays: (/** @type {any} */ o) => replayCloud.listMyReplays(o),
    getLocalReplay: () => refs.replayRecorder?.readLastReplaySummary?.() ?? null,
    flushOutbox: (/** @type {any} */ o) => replayCloud.flushOutbox(o),
    isCloudEnabled: () => settings.replayCloud !== false,
    onPlayReplay: (/** @type {any} */ row) => {
      if (row.local) return (modal.close({ restoreFocus: false }), commandBus.dispatch(CMD.REPLAY_WATCH_LAST));
      const pendingBytes = row.pending ? replayCloud.readPendingOutboxBytes(row.run_id) : null;
      commandBus.dispatch(CMD.REPLAY_PLAY_CLOUD, { id: row.id, pendingBytes });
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
    onDeleteReplay: async (/** @type {any} */ row) => {
      const ls = await refs.replayRecorder?.readLastReplaySummary?.().catch(() => null);
      const same =
        ls &&
        ((row.run_id && ls.run_id === row.run_id) ||
          (ls.seed > 0 &&
            ls.seed === row.seed &&
            ls.total_ticks === row.total_ticks &&
            ls.score === row.score &&
            ls.sector_id === row.sector_id));
      if (row.local || same) (refs.replayRecorder?.clearLastReplay?.(), refs.uiShell.syncReplayButtons?.());
      if (row.pending) return (replayCloud.removePendingOutbox(row.run_id), { ok: true, localOnly: true });
      return row.local ? { ok: true, localOnly: true } : replayCloud.deleteReplay(row.id);
    },
    onOpenImport: () => (modal.close({ restoreFocus: false }), refs.uiShell.openImportPicker?.()),
    onCountChange: (/** @type {number} */ c) => refs.uiShell.syncCloudBadge?.(c),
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
  const { state, audio, settingsStore, commandBus, refs } = b;
  return async (onRestart, controller = null) => {
    b.disposeReplayBar();
    const { createReplayBar } = await loadBar();
    const barCfg = { state, audio, settingsStore, onRestart, controller, doc: window.document };
    refs.replayBarAdapter = controller;
    refs.replayBar = createReplayBar(
      Object.assign(barCfg, {
        getLoopRef: () => refs.loop,
        onExit: () => commandBus.dispatch(CMD.REPLAY_EXIT),
        onPhoto: () => commandBus.dispatch(CMD.PHOTO_TOGGLE),
        onOpenAllSettings: () => {
          if (state.session?.current === SESSION_STATE.REPLAY_SEEKING) return;
          if (!commandBus.dispatch(CMD.PAUSE_TOGGLE, true)) commandBus.dispatch(CMD.SETTINGS_TOGGLE, true);
        },
        onToggleAnalysis: () => commandBus.dispatch(CMD.DEBUG_TOGGLE_ANALYSIS),
        isAnalysisOpen: () => Boolean(refs.uiShell?.isAnalysisOpen?.()),
        onToggleProfiler: () => commandBus.dispatch(CMD.DEBUG_TOGGLE_PROFILER),
        isProfilerOpen: () => Boolean(refs.uiShell?.isProfilerOpen?.()),
      })
    );
    refs.uiShell?.attachReplayBar?.(refs.replayBar);
    return refs.replayBar;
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
    if (!refs.replayRecorder?.isRecording?.()) return false;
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
      r.st4d?.update(z);
      r.shadowDebugger?.update();
      r.shadowInspector?.renderTelemetry();
      r.giInspector?.update();
      r.giInspectorPanel?.renderTelemetry();
      r.analysis?.render();
      r.reveal?.render();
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
      if (!seekOpts?.preservePhotoCamera)
        refs.photo.exitPhotoMode({ restoreCamera: false, flushResume: false, syncSession: false });
      else if (state.fsm?.current === GAME_STATE.PAUSED_PHOTO) sim.fsm.dispatch(GAME_EVENT.RESUME_PHOTO);
    },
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
      sectorBanner.setDamageVignette(0);
      gfx.setExposurePulse(0);
      gfx.setDesaturate(0);
      world.arenas?.resetPyroContinuous?.();
      refs.loop.renderCurrentFrame?.();
    },
  });
  refs.ensureLevelRegistered = (/** @type {number} */ id) =>
    id === V2_RAIL_DEMO_LEVEL_ID ? ensureV2DemoLevelRegistered() : null;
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
