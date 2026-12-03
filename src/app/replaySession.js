import { SESSION_EVENT, SESSION_STATE } from '../core/sessionFsm.js';

function readIbr2Timeline(replayRecorder, state) {
  const st = replayRecorder.getStatus();
  const cps = st.checkpoints || [];
  const startLvl = st.startLevel || 1;
  const maxCpLvl = cps.reduce((m, c) => (c.level > m ? c.level : m), startLvl);
  const maxLevel = st.totalTicks >= 3600 ? 3 : Math.max(maxCpLvl, state.level || startLvl);
  return {
    tick: st.tick || 0,
    totalTicks: st.totalTicks || 0,
    level: state.level || startLvl,
    startLevel: startLvl,
    maxLevel,
    seeking: Boolean(st.seeking),
    ended: Boolean(st.ended || st.mode === 'replay_done'),
    canExportIbr2: Boolean(st.totalTicks > 0),
    checkpoints: cps,
    simCompat: st.simCompat || null,
  };
}

function readJsonTimeline(replay, state) {
  const st = replay.getStatus();
  const startLvl = st.startLevel || 1;
  const maxLevel = st.stopAfterLevel || (st.mode === 'campaign' ? 3 : startLvl);
  return {
    tick: st.tick || 0,
    totalTicks: st.totalTicks || 0,
    level: state.level || startLvl,
    startLevel: startLvl,
    maxLevel,
    seeking: Boolean(st.seeking),
    ended: Boolean(st.ended || (!st.active && st.done)),
    canExportIbr2: false,
    checkpoints: st.checkpoints || [],
  };
}

/**
 * Unified media-player adapter bridging both JSON v1 (`replayController`) and IBR2 (`replayRecorder`)
 * backends into `replayBar.js` under `AppSessionFSM` governance.
 */
export function createReplayBarAdapter({
  initialKind,
  replay,
  replayRecorder,
  state,
  sessionFsm = null,
  photo = null,
  onExitPhoto = null,
}) {
  let kind = initialKind;

  const ensurePhotoExited = () => {
    onExitPhoto?.();
    photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
  };

  const seekToTick = (tick, opts) => {
    ensurePhotoExited();
    return kind === 'ibr2' ? replayRecorder.seekToTick(tick, opts) : replay.seekToTick(tick, opts);
  };

  const seekToSector = (lvl, opts) => {
    ensurePhotoExited();
    return kind === 'ibr2' ? replayRecorder.seekToSector(lvl, opts) : replay.seekToSector(lvl, opts);
  };

  const restart = () => {
    ensurePhotoExited();
    state.debugClockPaused = false;
    sessionFsm?.dispatch?.(SESSION_EVENT.RESTART_REPLAY);
    return seekToTick(0);
  };

  const setPaused = (paused) => {
    if (!sessionFsm) return;
    if (paused) {
      sessionFsm.dispatch(SESSION_EVENT.PAUSE);
      return;
    }
    if (sessionFsm.getState() === SESSION_STATE.REPLAY_ENDED) {
      restart();
      return;
    }
    sessionFsm.dispatch(SESSION_EVENT.PLAY);
  };

  return {
    getKind: () => kind,
    getTimelineState: () =>
      kind === 'ibr2' ? readIbr2Timeline(replayRecorder, state) : readJsonTimeline(replay, state),
    setPaused,
    restart,
    seekToTick,
    seekToSector,
    exportIbr2: async () => {
      if (kind !== 'ibr2') return null;
      const st = replayRecorder.getStatus();
      const bytes = await replayRecorder.exportCompressed().catch(() => replayRecorder.exportBinary());
      return { bytes, filename: `iron-bastion-${st.seed || 0}-${st.totalTicks || 0}t.ibr2` };
    },
    importIbr2: async (bytes) => {
      // Transactional validate-before-mutate: never exit Photo or stop active replay on corrupt bytes.
      const validated = replayRecorder.decodeReplayBytes ? await replayRecorder.decodeReplayBytes(bytes) : bytes;
      ensurePhotoExited();
      if (replay?.isActive?.()) replay.stopReplay({ preserveSession: true });
      await replayRecorder.startReplayFromBytes(validated, { fixedVisualStep: false });
      kind = 'ibr2';
    },
  };
}

/**
 * Product-level replay menu & lifecycle actions (Watch Last, Save/Import .IBR2, Stop/Exit)
 * enforcing clean Photo/Pause/Attract teardown before switching modes.
 */
export function createReplaySessionActions({
  state,
  sessionFsm = null,
  audio,
  uiShell,
  photo = null,
  getReplay,
  getReplayRecorder,
  getReplayCloud = () => null,
  getAppController,
  getLoopRef,
  mountReplayBar,
  disposeReplayBar,
}) {
  const prepareForReplayLaunch = () => {
    photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
    uiShell?.pauseMenu?.closeModal?.({ restoreFocus: false });
    state.debugClockPaused = false;
    state.debugSpeedMul = 1;
    audio?.setSilentSeek?.(false);
    audio?.setPauseDuck?.(false);
    audio?.setSimSpeed?.(1);
  };

  const startBarForKind = async (initialKind) => {
    const replay = getReplay();
    const replayRecorder = getReplayRecorder();
    const controller = createReplayBarAdapter({
      initialKind,
      replay,
      replayRecorder,
      state,
      sessionFsm,
      photo,
    });
    await mountReplayBar(() => controller.restart(), controller);
    getLoopRef()?.flushResumeClock?.();
    return controller;
  };

  const watchLastReplay = async () => {
    const replay = getReplay();
    const replayRecorder = getReplayRecorder();
    if (!replayRecorder) return { ok: false };
    try {
      prepareForReplayLaunch();
      audio?.init?.();
      await audio?.ensureLevel2Scores?.();
      if (replay?.isActive?.()) replay.stopReplay({ preserveSession: true });
      uiShell?.endScreen?.hide?.();
      const res = await replayRecorder.replayCurrentOrLastRun({ fixedVisualStep: false });
      if (!res?.ok) {
        uiShell?.showReplayNotice?.('NO SAVED REPLAY FOUND — COMPLETE A SORTIE FIRST');
        return res || { ok: false };
      }
      await startBarForKind('ibr2');
      return res;
    } catch {
      uiShell?.showReplayNotice?.('SAVED REPLAY CORRUPTED — PLAY A NEW SORTIE');
      return { ok: false };
    }
  };

  const saveReplayIbr2 = async () => {
    const replayRecorder = getReplayRecorder();
    if (!replayRecorder) return { ok: false };
    const res = await replayRecorder.exportLastReplayBytes();
    if (!res?.bytes) return { ok: false };
    uiShell?.downloadReplayFile?.(res.bytes, res.filename);
    return { ok: true, filename: res.filename, bytes: res.bytes.byteLength };
  };

  const importReplayBytes = async (payload) => {
    const bytes = payload?.bytes || payload;
    const replay = getReplay();
    const replayRecorder = getReplayRecorder();
    if (!bytes || !replayRecorder) return { ok: false };
    try {
      // Transactional validate-before-mutate: corrupt/hostile files never tear down current UI or replay.
      const validated = replayRecorder.decodeReplayBytes ? await replayRecorder.decodeReplayBytes(bytes) : bytes;
      prepareForReplayLaunch();
      audio?.init?.();
      await audio?.ensureLevel2Scores?.();
      if (replay?.isActive?.()) replay.stopReplay({ preserveSession: true });
      uiShell?.endScreen?.hide?.();
      const res = await replayRecorder.startReplayFromBytes(validated, { fixedVisualStep: false });
      await startBarForKind('ibr2');
      return res;
    } catch {
      uiShell?.showReplayNotice?.('INVALID .IBR2 REPLAY FILE');
      return { ok: false };
    }
  };

  const cleanupOnTitleReturn = () => {
    const replay = getReplay();
    const replayRecorder = getReplayRecorder();
    if (replay?.isActive?.()) replay.stopReplay({ preserveSession: true });
    if (replayRecorder?.isReplaying?.() || replayRecorder?.getStatus?.().mode === 'replay_done') {
      replayRecorder.stop();
    }
    disposeReplayBar();
  };

  const exitReplay = () => {
    photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
    cleanupOnTitleReturn();
    getAppController()?.returnToMissionSelect?.();
    uiShell?.syncReplayButtons?.();
  };

  const playCloudReplay = async (payload) => {
    const id = typeof payload === 'string' ? payload : payload?.id;
    const scope = typeof payload === 'object' && payload?.scope === 'admin' ? 'admin' : 'player';
    const pendingBytes = typeof payload === 'object' ? payload?.pendingBytes || null : null;
    const replay = getReplay();
    const replayRecorder = getReplayRecorder();
    const replayCloud = getReplayCloud?.();
    if (!replay || !replayRecorder) return { ok: false, error: 'unavailable' };
    try {
      prepareForReplayLaunch();
      audio?.init?.();
      await audio?.ensureLevel2Scores?.();
      const res = await replay.loadCloudReplay(id, {
        replayCloud,
        replayRecorder,
        scope,
        fixedVisualStep: false,
        bytesOverride: pendingBytes,
      });
      if (!res?.ok) {
        uiShell?.showReplayNotice?.('CLOUD REPLAY UNAVAILABLE OR ACCESS DENIED');
        return res || { ok: false };
      }
      uiShell?.closeReplaysModal?.({ restoreFocus: false });
      uiShell?.endScreen?.hide?.();
      await startBarForKind('ibr2');
      return res;
    } catch {
      uiShell?.showReplayNotice?.('CLOUD REPLAY CORRUPTED OR UNREADABLE');
      return { ok: false };
    }
  };

  const downloadCloudReplay = async (id, { scope = 'player', pendingBytes = null, filename = null } = {}) => {
    const outName = filename || `iron-bastion-${id}.ibr2`;
    if (pendingBytes) {
      uiShell?.downloadReplayFile?.(pendingBytes, outName);
      return { ok: true };
    }
    const replayCloud = getReplayCloud?.();
    if (!replayCloud?.downloadReplay) return { ok: false };
    const dl = await replayCloud.downloadReplay(id, { scope });
    if (!dl?.ok || !dl.bytes) return dl || { ok: false };
    uiShell?.downloadReplayFile?.(dl.bytes, filename || `iron-bastion-${dl.id || id}.ibr2`);
    return { ok: true, bytes: dl.bytes.byteLength };
  };

  return {
    startBarForKind,
    watchLastReplay,
    saveReplayIbr2,
    importReplayBytes,
    playCloudReplay,
    downloadCloudReplay,
    exitReplay,
    cleanupOnTitleReturn,
  };
}
