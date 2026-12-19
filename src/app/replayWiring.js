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

export { hasSavedLocalReplay };

const ATTRACT_REPLAY_URL = 'replays/campaign.ibr2';
const clearVeil = (b) => {
  b?.setTransitionVeil?.(0, '#ffffff');
  b?.hideBanner?.();
};

export async function resolveAttractReplayData() {
  try {
    const raw = window.__CAMPAIGN_REPLAY_PROMISE__
      ? await window.__CAMPAIGN_REPLAY_PROMISE__
      : await fetch(ATTRACT_REPLAY_URL).then((r) => (r.ok ? r.arrayBuffer() : null));
    return raw ? await decompressReplayBinary(raw) : null;
  } catch {
    return null;
  }
}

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
    const run = () => rec?.replayLastRun?.({ fixedVisualStep: false });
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

export async function launchInitialMode(b) {
  const { urlParams, splash, gfx, settings, refs } = b;
  const captureMode = urlParams.get('capture') === '1';
  const replayUrl = urlParams.get('replay');
  const revealParam = urlParams.get('reveal');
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
    splash.setStage(92, 'Starting live campaign demo…', 'attractLoadStartMs');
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
  gfx.staticShadows?.setDeferredBake?.(1);
  if (settings?.preset === 'MOBILE' || gfx.gpuProfile?.isMobile) {
    gfx.waterReflections?.setDeferredRender?.(2);
    gfx.shipReflections?.setDeferredCapture?.(3);
  }
  refs.loop.start();
  await splash.yieldToPaint();
  splash.setStage(100, 'Ready for launch', 'firstFrameReadyMs');
  splash.revealStartMenu();
  b.exposeDebugApi({ preloaded: debugDeps });
  scheduleSecondaryPrecompile(b);
}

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

export function buildReplaysModal(b, replayMenuActions, createModal = createLazyReplaysModal) {
  const { audio, replayCloud, commandBus, settings, refs } = b;
  const modal = createModal({
    sound: audio,
    listReplays: (o) => replayCloud.listMyReplays(o),
    getLocalReplay: () => refs.replayRecorder?.readLastReplaySummary?.() ?? null,
    flushOutbox: (o) => replayCloud.flushOutbox(o),
    isCloudEnabled: () => settings.replayCloud !== false,
    onPlayReplay: (row) => {
      if (row.local) return (modal.close({ restoreFocus: false }), commandBus.dispatch(CMD.REPLAY_WATCH_LAST));
      const pendingBytes = row.pending ? replayCloud.readPendingOutboxBytes(row.run_id) : null;
      commandBus.dispatch(CMD.REPLAY_PLAY_CLOUD, { id: row.id, pendingBytes });
    },
    onDownloadReplay: (row) => {
      if (row.local) return commandBus.dispatch(CMD.REPLAY_SAVE_IBR2);
      const pb = row.pending ? replayCloud.readPendingOutboxBytes(row.run_id) : null;
      replayMenuActions.downloadCloudRow(row, pb).catch(() => {});
    },
    onAutoSyncLocal: async () => {
      const payload = await refs.replayRecorder?.readLastReplayForUpload?.();
      return payload ? replayCloud.uploadNow({ ...payload, bypassAutoCheck: true }) : { ok: false };
    },
    onDeleteReplay: async (row) => {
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
    onCountChange: (c) => refs.uiShell.syncCloudBadge?.(c),
  });
  return modal;
}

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
      onSyncStatusChange: (st) => {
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
    pollInputs: (dt) => (refs.gamepad.poll(dt), refs.photo.stepKeyboardOrbit(keys, dt)),
    onPhysicsTick: () => (
      refs.dbg.refs.analysis?.recordTick(),
      refs.dbg.refs.debugClock?.recordFrame(),
      maybePeriodicCheckpoint()
    ),
    onAfterPhysics: (dt) => {
      outboxConsumer.flush(sim.outbox);
      if (!state.attractMode) comms.updateComms(dt);
      refs.dbg.refs.reveal?.tick(dt);
    },
    onAfterInterpolate: (z) => {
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
    onPostRender: (rend) => (
      refs.dbg.refs.shadowDebugger?.renderOverlay(rend),
      gfx.shipReflections?.renderDebugOverlay?.(rend)
    ),
    onFrameTelemetry: (rawDtMs, stats) => refs.telemetry?.recordFrame(rawDtMs, stats),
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
    setSilentSeek: (a) => audio.setSilentSeek(a),
    onAudioResync: (t) => audio.resyncBgm(t),
    getBgmLogicalSnapshot: () => audio.getBgmLogicalSnapshot(),
    restoreBgmLogicalSnapshot: (s, t) => audio.restoreBgmLogicalSnapshot(s, t),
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
    setBeforePhysicsStep: (fn) => refs.loop.setBeforePhysicsStep?.(fn),
    onReplayChange: ({ active, replayUrl }) => {
      if (active) refs.replayRecorder?.stop?.();
      refs.dbg.refs.analysis?.reset();
      if (refs.dbg.refs.analysis?.isEnabled() && active && replayUrl)
        refs.dbg.refs.analysis.loadTraceForReplayUrl(replayUrl);
    },
  });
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
