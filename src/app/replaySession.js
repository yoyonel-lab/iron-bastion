// @ts-check
import { GAME_EVENT, GAME_STATE } from '../core/gameFsm.js';
import { resolveReplayLevelId } from '../core/replayFormat.js';
import { SESSION_EVENT, SESSION_STATE, forceSessionState } from '../core/sessionFsm.js';
import { V2_RAIL_DEMO_LEVEL_ID } from '../core/v2RailBridge.js';

/** Minimum tick count heuristic indicating a full 3-sector campaign IBR2 replay (60s at 60 Hz). */
const CAMPAIGN_FULL_MIN_TICKS = 3600;

function readTimeline(kind, replay, replayRecorder, state) {
  const isIbr2 = kind === 'ibr2';
  const st = isIbr2 ? replayRecorder.getStatus() : replay.getStatus();
  const [cps, startLvl] = [st.checkpoints || [], st.startLevel || 1];
  const base = {
    tick: st.tick || 0,
    totalTicks: st.totalTicks || 0,
    level: state.level || startLvl,
    startLevel: startLvl,
    seeking: Boolean(st.seeking),
    checkpoints: cps,
  };
  if (isIbr2) {
    const maxCpLvl = cps.reduce(
      (/** @type {number} */ m, /** @type {any} */ c) => (c.level > m ? c.level : m),
      startLvl
    );
    return Object.assign(base, {
      maxLevel: st.totalTicks >= CAMPAIGN_FULL_MIN_TICKS ? 3 : Math.max(maxCpLvl, state.level || startLvl),
      ended: Boolean(st.ended || st.mode === 'replay_done'),
      canExportIbr2: Boolean(st.totalTicks > 0),
      simCompat: st.simCompat || null,
    });
  }
  return Object.assign(base, {
    maxLevel: st.stopAfterLevel || (st.mode === 'campaign' ? 3 : startLvl),
    ended: Boolean(st.ended || (!st.active && st.done)),
    canExportIbr2: false,
    simCompat: st.simCompat || null,
  });
}

/**
 * Creates a unified replay transport adapter for the bottom `replayBar` UI,
 * delegating timeline reads, play/pause, restart, seek, and `.ibr2` import/export
 * to either `replayRecorder` (`'ibr2'`) or `replayController` (`'json'`).
 *
 * @param {Record<string, any>} cfg Adapter configuration (`initialKind`, `replay`, `replayRecorder`, `state`, `sessionFsm`, `photo`, `onExitPhoto`, `ensureLevelRegistered`).
 * @returns {Record<string, any>} Replay bar controller adapter.
 */
export function createReplayBarAdapter({
  initialKind,
  replay,
  replayRecorder,
  state,
  sessionFsm = null,
  photo = null,
  sim = null,
  audio = null,
  getLoopRef = () => null,
  clearVeil = null,
  onStepSync = null,
  onExitPhoto = null,
  ensureLevelRegistered = null,
}) {
  let kind = initialKind;
  let photoStepBusy = false;
  let stepSeq = 0;
  const exitPhoto = () => (
    onExitPhoto?.(),
    photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false })
  );
  const seekToTick = (/** @type {number} */ tick, /** @type {Record<string, any>} */ opts) => (
    !opts?.preservePhotoCamera && (stepSeq++, exitPhoto()),
    kind === 'ibr2' ? replayRecorder.seekToTick(tick, opts) : replay.seekToTick(tick, opts)
  );
  const seekToSector = (/** @type {number} */ lvl, /** @type {Record<string, any>} */ opts) => (
    stepSeq++,
    exitPhoto(),
    kind === 'ibr2' ? replayRecorder.seekToSector(lvl, opts) : replay.seekToSector(lvl, opts)
  );
  const restart = () => (
    stepSeq++,
    exitPhoto(),
    (state.debugClockPaused = false),
    sessionFsm?.dispatch?.(SESSION_EVENT.RESTART_REPLAY),
    seekToTick(0, undefined)
  );
  const setPaused = (/** @type {boolean} */ paused) => {
    if (!sessionFsm) return;
    if (paused) return void sessionFsm.dispatch(SESSION_EVENT.PAUSE);
    if (sessionFsm.getState() === SESSION_STATE.REPLAY_ENDED) return void restart();
    sessionFsm.dispatch(SESSION_EVENT.PLAY);
  };
  const restorePhotoSession = (nextReturn) => {
    if (state.session?.current === SESSION_STATE.PHOTO_INSPECT) state.session.returnSession = nextReturn;
    else forceSessionState(state, SESSION_STATE.PHOTO_INSPECT, { returnSession: nextReturn });
  };
  function stepPhotoForward(tl) {
    if (tl.tick >= tl.totalTicks || tl.ended)
      return { ok: false, reason: 'at_end', tick: tl.tick, totalTicks: tl.totalTicks };
    const rig = photo.captureCameraRig();
    const prevReturn = state.session?.returnSession;
    const loop = getLoopRef?.();
    audio?.setSilentSeek?.(true);
    try {
      sim?.fsm?.dispatch?.(GAME_EVENT.RESUME_PHOTO);
      loop?.stepDeterministicFrame?.(1, false, false);
      clearVeil?.();
    } finally {
      sim?.fsm?.dispatch?.(GAME_EVENT.PAUSE_PHOTO);
      audio?.setSilentSeek?.(false);
    }
    const after = readTimeline(kind, replay, replayRecorder, state);
    restorePhotoSession(after.ended ? SESSION_STATE.REPLAY_ENDED : prevReturn || SESSION_STATE.REPLAY_PAUSED);
    photo.restoreCameraRig(rig);
    loop?.renderCurrentFrame?.();
    return { ok: true, tick: after.tick, totalTicks: after.totalTicks, ended: after.ended };
  }
  const hasExitedPhotoStep = (seq) =>
    seq !== stepSeq ||
    state.session?.current === SESSION_STATE.TITLE_IDLE ||
    state.session?.current === SESSION_STATE.REPLAY_SEEKING ||
    state.fsm?.current === GAME_STATE.TITLE;
  async function stepPhotoBackward(tl, seq) {
    if (tl.tick <= 0) return { ok: false, reason: 'at_start', tick: 0, totalTicks: tl.totalTicks };
    const rig = photo.captureCameraRig();
    const prevReturn = state.session?.returnSession;
    const loop = getLoopRef?.();
    if (sim?.fsm?.getState?.() === GAME_STATE.PAUSED_PHOTO) sim.fsm.dispatch(GAME_EVENT.RESUME_PHOTO);
    /** @type {Record<string, any>} */
    let seekRes;
    try {
      seekRes = await seekToTick(Math.max(0, tl.tick - 1), { keepPaused: true, preservePhotoCamera: true });
    } catch (err) {
      console.warn?.('[photo-step] backward seek failed:', err);
      seekRes = { ok: false, error: true };
    }
    if (hasExitedPhotoStep(seq))
      return { ok: false, canceled: true, tick: readTimeline(kind, replay, replayRecorder, state).tick };
    if (sim?.fsm?.getState?.() !== GAME_STATE.PAUSED_PHOTO) sim?.fsm?.dispatch?.(GAME_EVENT.PAUSE_PHOTO);
    const after = readTimeline(kind, replay, replayRecorder, state);
    const nextReturn =
      prevReturn === SESSION_STATE.REPLAY_ENDED
        ? SESSION_STATE.REPLAY_PAUSED
        : prevReturn || SESSION_STATE.REPLAY_PAUSED;
    forceSessionState(state, SESSION_STATE.PHOTO_INSPECT, { returnSession: nextReturn });
    photo.restoreCameraRig(rig);
    loop?.renderCurrentFrame?.();
    if (!seekRes?.ok || seekRes.canceled)
      return {
        ok: false,
        canceled: Boolean(seekRes?.canceled),
        error: Boolean(seekRes?.error),
        tick: after.tick,
        totalTicks: after.totalTicks,
      };
    return { ok: true, tick: after.tick, totalTicks: after.totalTicks, ended: after.ended };
  }
  async function stepPhotoFrame(/** @type {number} */ deltaTicks) {
    const dir = deltaTicks > 0 ? 1 : deltaTicks < 0 ? -1 : 0;
    if (photoStepBusy) return { ok: false, reason: 'busy' };
    if (!photo?.isActive?.() || !dir) return { ok: false, reason: 'inactive' };
    const seq = ++stepSeq;
    const tl = readTimeline(kind, replay, replayRecorder, state);
    photoStepBusy = true;
    onStepSync?.({ isReplay: true, tick: tl.tick, totalTicks: tl.totalTicks, busy: true });
    try {
      return dir > 0 ? stepPhotoForward(tl) : await stepPhotoBackward(tl, seq);
    } finally {
      photoStepBusy = false;
      if (seq === stepSeq && photo?.isActive?.() && state.session?.current === SESSION_STATE.PHOTO_INSPECT) {
        const cur = readTimeline(kind, replay, replayRecorder, state);
        onStepSync?.({ isReplay: true, tick: cur.tick, totalTicks: cur.totalTicks, busy: false });
      }
    }
  }
  return {
    getKind: () => kind,
    getTimelineState: () => readTimeline(kind, replay, replayRecorder, state),
    setPaused,
    restart,
    seekToTick,
    seekToSector,
    stepPhotoFrame,
    exportIbr2: async () => {
      if (kind !== 'ibr2') return null;
      const st = replayRecorder.getStatus();
      const bytes = await replayRecorder.exportCompressed().catch(() => replayRecorder.exportBinary());
      return { bytes, filename: `iron-bastion-${st.seed || 0}-${st.totalTicks || 0}t.ibr2` };
    },
    importIbr2: async (/** @type {any} */ bytes) => {
      const validated = replayRecorder.decodeReplayBytes ? await replayRecorder.decodeReplayBytes(bytes) : bytes;
      const lvlId = resolveReplayLevelId(validated);
      if (lvlId === V2_RAIL_DEMO_LEVEL_ID && ensureLevelRegistered) await ensureLevelRegistered(lvlId);
      stepSeq++;
      exitPhoto();
      if (replay?.isActive?.()) replay.stopReplay({ preserveSession: true });
      await replayRecorder.startReplayFromBytes(validated, { fixedVisualStep: false });
      kind = 'ibr2';
    },
  };
}

/**
 * Creates user-facing replay session actions wired to UI modals, end screen, and cloud client
 * (`watchLastReplay`, `saveReplayIbr2`, `importReplayBytes`, `playCloudReplay`, `downloadCloudReplay`, `exitReplay`).
 *
 * @param {Record<string, any>} cfg State, session FSM, audio, UI shell, and lazy getters.
 * @returns {Record<string, any>} Replay session actions controller.
 */
export function createReplaySessionActions(cfg) {
  const { state, sessionFsm = null, sim = null, audio, uiShell, photo = null, getReplay, getReplayRecorder } = cfg;
  const { getReplayCloud = () => null, getAppController, getLoopRef, mountReplayBar, disposeReplayBar } = cfg;
  const clearVeil = cfg.clearVeil || null;
  const ensureLevelRegistered = cfg.ensureLevelRegistered || null;

  async function ensureV2LevelIfNeeded(levelId) {
    if (levelId === V2_RAIL_DEMO_LEVEL_ID && ensureLevelRegistered) await ensureLevelRegistered(levelId);
  }

  async function prepAudioAndUi(stopOld = false) {
    photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
    uiShell?.pauseMenu?.closeModal?.({ restoreFocus: false });
    state.debugClockPaused = false;
    state.debugSpeedMul = 1;
    audio?.setSilentSeek?.(false);
    audio?.setPauseDuck?.(false);
    audio?.setSimSpeed?.(1);
    audio?.init?.();
    await audio?.ensureAllScores?.();
    if (stopOld && getReplay()?.isActive?.()) getReplay().stopReplay({ preserveSession: true });
  }

  async function startBarForKind(initialKind) {
    const ctrl = createReplayBarAdapter({
      initialKind,
      replay: getReplay(),
      replayRecorder: getReplayRecorder(),
      state,
      sessionFsm,
      photo,
      sim,
      audio,
      getLoopRef,
      clearVeil,
      onStepSync: (st) => uiShell?.photoOverlay?.setReplayStepState?.(st),
      ensureLevelRegistered,
    });
    await mountReplayBar(() => ctrl.restart(), ctrl);
    getLoopRef()?.flushResumeClock?.();
    return ctrl;
  }

  async function watchLastReplay() {
    const rec = getReplayRecorder();
    if (!rec) return { ok: false };
    try {
      await prepAudioAndUi(true);
      uiShell?.endScreen?.hide?.();
      const summary = await rec.readLastReplaySummary?.().catch(() => null);
      await ensureV2LevelIfNeeded(summary?.sector_id);
      const res = await rec.replayCurrentOrLastRun({ fixedVisualStep: false });
      if (!res?.ok)
        return (
          uiShell?.showReplayNotice?.('NO SAVED REPLAY FOUND — COMPLETE A SORTIE FIRST'),
          res || { ok: false }
        );
      await startBarForKind('ibr2');
      return res;
    } catch {
      return (uiShell?.showReplayNotice?.('SAVED REPLAY CORRUPTED — PLAY A NEW SORTIE'), { ok: false });
    }
  }

  async function saveReplayIbr2() {
    const res = await getReplayRecorder()?.exportLastReplayBytes?.();
    if (!res?.bytes) return { ok: false };
    uiShell?.downloadReplayFile?.(res.bytes, res.filename);
    return { ok: true, filename: res.filename, bytes: res.bytes.byteLength };
  }

  async function importReplayBytes(payload) {
    const [bytes, rec] = [payload?.bytes || payload, getReplayRecorder()];
    if (!bytes || !rec) return { ok: false };
    try {
      const validated = rec.decodeReplayBytes ? await rec.decodeReplayBytes(bytes) : bytes;
      await ensureV2LevelIfNeeded(resolveReplayLevelId(validated));
      await prepAudioAndUi(true);
      uiShell?.endScreen?.hide?.();
      const res = await rec.startReplayFromBytes(validated, { fixedVisualStep: false });
      await startBarForKind('ibr2');
      return res;
    } catch {
      return (uiShell?.showReplayNotice?.('INVALID .IBR2 REPLAY FILE'), { ok: false });
    }
  }

  function cleanupOnTitleReturn() {
    const [replay, rec] = [getReplay(), getReplayRecorder()];
    if (replay?.isActive?.()) replay.stopReplay({ preserveSession: true });
    if (rec?.isReplaying?.() || rec?.getStatus?.().mode === 'replay_done') rec.stop();
    disposeReplayBar();
  }

  async function playCloudReplay(payload) {
    const id = typeof payload === 'string' ? payload : payload?.id;
    const scope = typeof payload === 'object' && payload?.scope === 'admin' ? 'admin' : 'player';
    const bytesOverride = typeof payload === 'object' ? payload?.pendingBytes || null : null;
    const [replay, rec] = [getReplay(), getReplayRecorder()];
    if (!replay || !rec) return { ok: false, error: 'unavailable' };
    try {
      await prepAudioAndUi(false);
      const opts = {
        replayCloud: getReplayCloud?.(),
        replayRecorder: rec,
        scope,
        fixedVisualStep: false,
        bytesOverride,
      };
      const res = await replay.loadCloudReplay(id, opts);
      if (!res?.ok)
        return (uiShell?.showReplayNotice?.('CLOUD REPLAY UNAVAILABLE OR ACCESS DENIED'), res || { ok: false });
      uiShell?.closeReplaysModal?.({ restoreFocus: false });
      uiShell?.endScreen?.hide?.();
      await startBarForKind('ibr2');
      return res;
    } catch {
      return (uiShell?.showReplayNotice?.('CLOUD REPLAY CORRUPTED OR UNREADABLE'), { ok: false });
    }
  }

  async function downloadCloudReplay(id, { scope = 'player', pendingBytes = null, filename = null } = {}) {
    const outName = filename || `iron-bastion-${id}.ibr2`;
    if (pendingBytes) return (uiShell?.downloadReplayFile?.(pendingBytes, outName), { ok: true });
    const dl = await getReplayCloud?.()?.downloadReplay?.(id, { scope });
    if (!dl?.ok || !dl.bytes) return dl || { ok: false };
    uiShell?.downloadReplayFile?.(dl.bytes, filename || `iron-bastion-${dl.id || id}.ibr2`);
    return { ok: true, bytes: dl.bytes.byteLength };
  }

  return {
    startBarForKind,
    watchLastReplay,
    saveReplayIbr2,
    importReplayBytes,
    playCloudReplay,
    downloadCloudReplay,
    exitReplay: () => {
      photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
      cleanupOnTitleReturn();
      getAppController()?.returnToMissionSelect?.();
      uiShell?.syncReplayButtons?.();
    },
    cleanupOnTitleReturn,
  };
}
