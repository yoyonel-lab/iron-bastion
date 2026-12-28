// @ts-check
import { isCoarsePointer } from '../core/device.js';
import { getStateCaps } from '../core/gameFsm.js';
import { SESSION_EVENT } from '../core/sessionFsm.js';
import { CMD } from '../core/commandBus.js';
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
import { scheduleSecondaryPrecompile } from './sectorLifecycle.js';
import { clearVeil } from './inputWiring.js';
import * as levelLoader from '../gameplay/levelLoader.js';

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
let _v2RegP = null;
/** @type {'json' | 'mirror' | null} */
let _lastS4Source = null;

/** Returns the source used by the latest Sector 04 registration (`'json'`, `'mirror'`, or `null`). */
export const getLastS4LoadSource = () => _lastS4Source;

/**
 * Lazily ensures Sector 04 (`schemaVersion: 2`) is registered, preferring
 * `assets/studio/levels/sector_04.json` over HTTP and falling back to `buildV2RailDemoLevel()`
 * when offline or running headless without `fetch`.
 * Single-flight when called with default arguments; clears on settlement/rejection.
 *
 * @param {{ fetchImpl?: typeof fetch, loaderMod?: any }} [opts] Optional DI overrides for tests.
 * @returns {Promise<number>} Registered Sector 04 level ID (`4`).
 */
export function ensureV2DemoLevelRegistered({ fetchImpl = globalThis.fetch, loaderMod = null } = {}) {
  const shared = fetchImpl === globalThis.fetch && !loaderMod;
  if (shared && _v2RegP) return _v2RegP;
  const work = (async () => {
    void import('../ui/v2ForkHud.js').catch(() => {});
    const { S4_STUDIO_LEVEL_URL, V2_RAIL_DEMO_LEVEL_ID, buildV2RailDemoLevel } =
      await import('../core/v2DemoLevel.js');
    const loader = loaderMod || levelLoader;
    if (loader.getLevel(V2_RAIL_DEMO_LEVEL_ID)) return V2_RAIL_DEMO_LEVEL_ID;
    if (typeof fetchImpl === 'function') {
      try {
        if ((await loader.loadLevelFromUrl(S4_STUDIO_LEVEL_URL, fetchImpl))?.ok) {
          _lastS4Source = 'json';
          return V2_RAIL_DEMO_LEVEL_ID;
        }
        console.warn('S4 fallback:', 'non-ok');
      } catch (err) {
        console.warn('S4 fallback:', err?.message || 'offline');
      }
    }
    _lastS4Source = 'mirror';
    loader.registerLevel(buildV2RailDemoLevel(), (await loader.loadLevelSchema()).validateLevelDefinition);
    return V2_RAIL_DEMO_LEVEL_ID;
  })();
  if (!shared) return work;
  _v2RegP = work.finally(() => {
    _v2RegP = null;
  });
  return _v2RegP;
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
      const sum = await rec?.readLastReplaySummary?.().catch(() => null);
      if (sum?.sector_id === 4) await ensureV2DemoLevelRegistered();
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
 * Lazily imports and attaches `v2ForkBeacons` onto `b.gfx.scene` with bounded exponential backoff.
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {(() => Promise<any>) | null} [loadMod=null] Optional loader override for tests.
 * @returns {Promise<any> | null} In-flight import promise or `null` when cached/backing off.
 */
export function ensureV2ForkBeacons(b, loadMod = null) {
  const r = b.refs;
  if (r.v2ForkBeacons || r._v2FbP || Date.now() < r._v2FbNextAt) return null;
  return (r._v2FbP = (loadMod ? loadMod() : import('../graphics/v2ForkBeacons.js'))
    .then(({ createV2ForkBeacons }) => (r.v2ForkBeacons ??= createV2ForkBeacons(b.gfx?.scene)))
    .catch((e) => {
      r._v2FbNextAt = Date.now() + Math.min(3e4, 1e3 * 2 ** (r._v2FbF = (r._v2FbF || 0) + 1));
      r._v2FbP = null;
      console.warn(e);
    }));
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
  const rec = () => refs.replayRecorder;
  const closeM = () => modal.close({ restoreFocus: false });
  const pendingOf = (r) => (r.pending ? replayCloud.readPendingOutboxBytes(r.run_id) : null);
  const localOk = { ok: true, localOnly: true };
  const modal = createModal({
    sound: audio,
    listReplays: (/** @type {any} */ o) => replayCloud.listMyReplays(o),
    getLocalReplay: () => rec()?.readLastReplaySummary?.() ?? null,
    flushOutbox: (/** @type {any} */ o) => replayCloud.flushOutbox(o),
    isCloudEnabled: () => settings.replayCloud !== false,
    onPlayReplay: (/** @type {any} */ row) => {
      if (row.local) return (closeM(), commandBus.dispatch(CMD.REPLAY_WATCH_LAST));
      commandBus.dispatch(CMD.REPLAY_PLAY_CLOUD, { id: row.id, pendingBytes: pendingOf(row) });
    },
    onDownloadReplay: (/** @type {any} */ row) => {
      if (row.local) return commandBus.dispatch(CMD.REPLAY_SAVE_IBR2);
      replayMenuActions.downloadCloudRow(row, pendingOf(row)).catch(() => {});
    },
    onAutoSyncLocal: async () => {
      const payload = await rec()?.readLastReplayForUpload?.();
      return payload ? replayCloud.uploadNow({ ...payload, bypassAutoCheck: true }) : { ok: false };
    },
    onDeleteReplay: async (/** @type {any} */ row) => {
      const ls = await rec()
        ?.readLastReplaySummary?.()
        .catch(() => null);
      const same =
        ls &&
        ((row.run_id && ls.run_id === row.run_id) ||
          (ls.seed > 0 &&
            ls.seed === row.seed &&
            ls.total_ticks === row.total_ticks &&
            ls.score === row.score &&
            ls.sector_id === row.sector_id));
      if (row.local || same) (rec()?.clearLastReplay?.(), refs.uiShell.syncReplayButtons?.());
      if (row.pending) return (replayCloud.removePendingOutbox(row.run_id), localOk);
      return row.local ? localOk : replayCloud.deleteReplay(row.id);
    },
    onOpenImport: () => (closeM(), refs.uiShell.openImportPicker?.()),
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
    refs.replayBar = createReplayBar(
      Object.assign(barCfg, { getLoopRef: () => refs.loop, onExit: () => commandBus.dispatch(CMD.REPLAY_EXIT) })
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
  const {
    state,
    settings,
    settingsStore,
    gfx,
    audio,
    splash,
    urlParams,
    refs,
    getVersionInfo,
    telemetryMod,
    replayCloudMod,
  } = opts;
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
  const dr = () => refs.dbg.refs;
  const loopCfg = { state, kin, ...world, ...gfx, sim, hud: refs.hud, settings };
  Object.assign(loopCfg, {
    pollInputs: (/** @type {number} */ dt) => (refs.gamepad.poll(dt), refs.photo.stepKeyboardOrbit(keys, dt)),
    onPhysicsTick: () => (dr().analysis?.recordTick(), dr().debugClock?.recordFrame(), maybePeriodicCheckpoint()),
    onAfterPhysics: (/** @type {number} */ dt) => {
      outboxConsumer.flush(sim.outbox);
      if (!state.attractMode) comms.updateComms(dt);
      dr().reveal?.tick(dt);
    },
    onAfterInterpolate: (/** @type {number} */ z) => {
      const fb = refs.v2ForkBeacons;
      if (state.v2Rail && !fb) ensureV2ForkBeacons(b);
      else if (fb && (state.v2Rail || fb.group?.visible)) fb.update(state, kin, z, state.simTime || 0);
      const r = dr();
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
      dr().shadowDebugger?.renderOverlay(rend),
      gfx.shipReflections?.renderDebugOverlay?.(rend)
    ),
    onFrameTelemetry: (/** @type {number} */ rawDtMs, /** @type {any} */ stats) =>
      refs.telemetry?.recordFrame(rawDtMs, stats),
    isPaused: () => refs.pauseMenu.isPaused(),
    isModalSuspended: () => Boolean(refs.uiShell?.isModalOpen?.()),
    isSecondaryActive: () => Boolean(refs.uiShell?.isSecondaryStageActive?.()),
  });
  refs.loop = (deps.createGameLoop || createGameLoop)(loopCfg);
  gfx.setOnVisualInvalidate?.(() => refs.loop?.requestPausedRender?.());
  const shared = { state, keys, sim, scene: gfx.scene, sessionFsm, getLoopRef: () => refs.loop };
  Object.assign(shared, {
    onBeforeSeek: () => {
      world.ensureAllSectorsHydrated?.();
      refs.photo.exitPhotoMode({ restoreCamera: false, flushResume: false, syncSession: false });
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
  refs.replay = (deps.createReplayController || createReplayController)({
    ...shared,
    startMissionImpl: rawStartMission,
    setBeforePhysicsStep: (/** @type {any} */ fn) => refs.loop.setBeforePhysicsStep?.(fn),
    onReplayChange: (/** @type {{ active: boolean, replayUrl?: string | null }} */ { active, replayUrl }) => {
      if (active) refs.replayRecorder?.stop?.();
      dr().analysis?.reset();
      if (dr().analysis?.isEnabled() && active && replayUrl) dr().analysis.loadTraceForReplayUrl(replayUrl);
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
