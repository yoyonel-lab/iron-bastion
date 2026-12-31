// @ts-check
import { GAME_EVENT, GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { GHOST_CHALLENGE_ENABLED } from '../core/featureFlags.js';
import { clearDeterministicRng } from '../core/rng.js';
import {
  LAST_REPLAY_STORAGE_KEY,
  base64ToBytes,
  decompressReplayBinary,
  parseChallengeReplayParam,
  parseCloudReplayParam,
  resolveReplayLevelId,
} from '../core/replayFormat.js';
import {
  MIN_LOOP_SPAN_TICKS,
  createLiveEventTracker,
  mergeReplayMarkers,
  normalizeLoopRange,
  sanitizeReplayEvents,
  scanIbr2FlagMarkers,
} from '../core/replayMarkers.js';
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
  keys = null,
  clearInputs = null,
  disposeReplayBar = null,
  uiShell = null,
  getLoopRef = () => null,
  clearVeil = null,
  onStepSync = null,
  onExitPhoto = null,
  onLoopSeekFailed = null,
  ensureLevelRegistered = null,
}) {
  let kind = initialKind;
  let photoStepBusy = false;
  let stepSeq = 0;
  let loopEnd = false;
  /** @type {number | null} */
  let loopA = null;
  /** @type {number | null} */
  let loopB = null;
  let loopSeekInFlight = false;
  let loopSeekFailed = false;
  let loopSeekSeq = 0;
  let scrubbing = false;
  let loopHoldAboveB = false;
  const jsonLiveEvents = createLiveEventTracker();
  /** @type {any} */
  let cachedReplayRef = null;
  /** @type {any} */
  let cachedFlags = null;
  let cachedTotalTicks = -1;
  let cachedCpCount = -1;
  let cachedLiveVer = -1;
  /** @type {Array<any>} */
  let cachedFlagMarkers = [];
  /** @type {Array<any>} */
  let cachedMetaMarkers = [];
  /** @type {Array<any>} */
  let cachedMergedMarkers = [];

  const getActiveReplayData = () =>
    kind === 'ibr2' ? replayRecorder?.getReplayData?.() : replay?.getReplayData?.();
  const getLoopState = (totalTicks) => ({ loopEnd, ...normalizeLoopRange(loopA, loopB, totalTicks) });
  function resolveMarkers(tl) {
    const data = getActiveReplayData() || null;
    const total = Math.max(0, tl.totalTicks || 0);
    const cpCount = tl.checkpoints?.length || 0;
    const dataChanged = data !== cachedReplayRef;
    if (dataChanged) {
      jsonLiveEvents.reset();
      cachedReplayRef = data;
      cachedFlags = null;
      cachedLiveVer = -1;
    }
    if (kind !== 'ibr2' && !tl.seeking) jsonLiveEvents.observe(tl.tick || 0, state);
    const baseDirty =
      dataChanged || data?.flags !== cachedFlags || total !== cachedTotalTicks || cpCount !== cachedCpCount;
    if (baseDirty) {
      cachedFlags = data?.flags ?? null;
      cachedTotalTicks = total;
      cachedCpCount = cpCount;
      cachedFlagMarkers = scanIbr2FlagMarkers(cachedFlags, total, tl.checkpoints || []);
      cachedMetaMarkers = sanitizeReplayEvents(data?.meta?.events, total);
      cachedLiveVer = -1;
    }
    const live = kind === 'ibr2' ? replayRecorder?.getLiveEvents?.() || [] : jsonLiveEvents.getEvents();
    const liveVer =
      kind === 'ibr2' ? (replayRecorder?.getLiveEventsVersion?.() ?? live.length) : jsonLiveEvents.getVersion();
    if (baseDirty || liveVer !== cachedLiveVer) {
      cachedLiveVer = liveVer;
      cachedMergedMarkers = mergeReplayMarkers([cachedFlagMarkers, cachedMetaMarkers, live], total);
    }
    return cachedMergedMarkers;
  }
  const getTimelineWithExtras = () => {
    const tl = readTimeline(kind, replay, replayRecorder, state);
    return { ...tl, markers: resolveMarkers(tl), loop: getLoopState(tl.totalTicks) };
  };
  const setLoopEnd = (/** @type {boolean} */ next) => {
    loopEnd = Boolean(next);
    loopSeekFailed = false;
    return loopEnd;
  };
  const setLoopA = (/** @type {number} */ tick) => {
    const tl = readTimeline(kind, replay, replayRecorder, state);
    const total = Math.max(0, tl.totalTicks || 0);
    if (total <= 0) return { ok: false, reason: 'empty', ...getLoopState(total) };
    const raw = tick !== undefined ? tick : tl.tick || 0;
    const a = Math.max(0, Math.min(total, Math.round(Number(raw) || 0)));
    loopA = a;
    if (loopB !== null && loopB - a < MIN_LOOP_SPAN_TICKS) loopB = null;
    loopSeekFailed = false;
    loopHoldAboveB = false;
    return { ok: true, ...getLoopState(total) };
  };
  const setLoopB = (/** @type {number} */ tick) => {
    const tl = readTimeline(kind, replay, replayRecorder, state);
    const total = Math.max(0, tl.totalTicks || 0);
    if (total < MIN_LOOP_SPAN_TICKS) return { ok: false, reason: 'span_too_short', ...getLoopState(total) };
    const raw = tick !== undefined ? tick : tl.tick || 0;
    let b = Math.max(0, Math.min(total, Math.round(Number(raw) || 0)));
    let a = loopA === null ? 0 : Math.max(0, Math.min(total, loopA));
    if (b < a) [a, b] = [b, a];
    if (b - a < MIN_LOOP_SPAN_TICKS) return { ok: false, reason: 'span_too_short', ...getLoopState(total) };
    loopA = a;
    loopB = b;
    loopSeekFailed = false;
    loopHoldAboveB = false;
    return { ok: true, ...getLoopState(total) };
  };
  const clearLoopAB = () => {
    loopA = null;
    loopB = null;
    loopSeekFailed = false;
    loopHoldAboveB = false;
    return getLoopState(readTimeline(kind, replay, replayRecorder, state).totalTicks);
  };
  const runSeekToTick = (/** @type {number} */ tick, /** @type {Record<string, any>} */ opts) => {
    const ls = getLoopState(readTimeline(kind, replay, replayRecorder, state).totalTicks);
    loopHoldAboveB = Boolean(ls.hasRange && tick >= ls.loopB);
    if (!opts?.preservePhotoCamera) {
      stepSeq++;
      exitPhoto();
    }
    if (kind !== 'ibr2') jsonLiveEvents.reset();
    return kind === 'ibr2' ? replayRecorder.seekToTick(tick, opts) : replay.seekToTick(tick, opts);
  };
  const dispatchLoopSeek = (target, restartSession = false) => {
    const seq = ++loopSeekSeq;
    loopSeekInFlight = true;
    if (restartSession) {
      state.debugClockPaused = false;
      sessionFsm?.dispatch?.(SESSION_EVENT.RESTART_REPLAY);
    }
    Promise.resolve()
      .then(() => runSeekToTick(target, { keepPaused: false }))
      .then((res) => {
        if (seq === loopSeekSeq && res && res.ok === false && !res.canceled) {
          loopSeekFailed = true;
          console.warn?.('[replay-loop] seek rejected:', res.reason || 'failed');
          onLoopSeekFailed?.(res.reason || 'failed');
        }
      })
      .catch((err) => {
        if (seq === loopSeekSeq) {
          loopSeekFailed = true;
          console.warn?.('[replay-loop] seek failed:', err);
          onLoopSeekFailed?.(err);
        }
      })
      .finally(() => {
        if (seq === loopSeekSeq) loopSeekInFlight = false;
      });
    return true;
  };
  const isLoopSessionBlocked = () => {
    const curSess = state.session?.current;
    return Boolean(
      loopSeekInFlight ||
      loopSeekFailed ||
      photo?.isActive?.() ||
      curSess === SESSION_STATE.PHOTO_INSPECT ||
      curSess === SESSION_STATE.REPLAY_PAUSED ||
      curSess === SESSION_STATE.LIVE_PAUSED ||
      state.userPaused
    );
  };
  function checkLoopPlayback() {
    if (scrubbing || isLoopSessionBlocked()) return false;
    const tl = readTimeline(kind, replay, replayRecorder, state);
    if (tl.seeking || (tl.totalTicks || 0) <= 0 || (state.debugClockPaused && !tl.ended)) return false;
    const ls = getLoopState(tl.totalTicks);
    if (ls.hasRange) {
      if (tl.tick < ls.loopB) loopHoldAboveB = false;
      if (loopHoldAboveB && !tl.ended) return false;
      if (tl.tick >= ls.loopB || tl.ended) return dispatchLoopSeek(ls.loopA, Boolean(tl.ended));
    }
    if (!ls.hasRange && loopEnd && tl.ended) return dispatchLoopSeek(0, true);
    return false;
  }
  const exitPhoto = () => (
    onExitPhoto?.(),
    photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false })
  );
  const seekToTick = (/** @type {number} */ tick, /** @type {Record<string, any>} */ opts) => (
    (loopSeekFailed = false),
    runSeekToTick(tick, opts)
  );
  const seekToSector = (/** @type {number} */ lvl, /** @type {Record<string, any>} */ opts) => {
    const tl = readTimeline(kind, replay, replayRecorder, state);
    const cpTick = lvl === (tl.startLevel || 1) ? 0 : tl.checkpoints.find((c) => c.level === lvl)?.tick;
    const ls = getLoopState(tl.totalTicks);
    loopHoldAboveB = Boolean(ls.hasRange && cpTick !== undefined && cpTick >= ls.loopB);
    loopSeekFailed = false;
    stepSeq++;
    exitPhoto();
    if (kind !== 'ibr2') jsonLiveEvents.reset();
    return kind === 'ibr2' ? replayRecorder.seekToSector(lvl, opts) : replay.seekToSector(lvl, opts);
  };
  const restart = () => (
    (loopSeekFailed = false),
    (loopHoldAboveB = false),
    stepSeq++,
    exitPhoto(),
    kind !== 'ibr2' && jsonLiveEvents.reset(),
    (state.debugClockPaused = false),
    sessionFsm?.dispatch?.(SESSION_EVENT.RESTART_REPLAY),
    runSeekToTick(0, undefined)
  );
  const setPaused = (/** @type {boolean} */ paused) => {
    if (!paused) {
      loopSeekFailed = false;
      state.debugClockPaused = false;
    }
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
    const ls = getLoopState(after.totalTicks);
    if (ls.hasRange && after.tick >= ls.loopB) loopHoldAboveB = true;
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
  const canTakeover = () => {
    const tl = readTimeline(kind, replay, replayRecorder, state);
    const sess = state.session?.current;
    if (
      tl.seeking ||
      tl.ended ||
      (sess && sess !== SESSION_STATE.REPLAY_PLAY && sess !== SESSION_STATE.REPLAY_PAUSED) ||
      state.dying ||
      state.shipDestroyed
    )
      return false;
    if (!state.fsm?.current) return true;
    const caps = getStateCaps(state.fsm.current);
    return Boolean(caps.started && !caps.ended);
  };
  const resetTakeoverInputs = () => {
    if (clearInputs) return void clearInputs(keys, state);
    keys?.clear?.();
    state.fireHeld = state.rmbHeld = false;
    state.padX = state.padY = state.padBoost = state.padBrake = 0;
    if (state.tickInput) state.tickInput.active = false;
  };
  const takeover = () => {
    if (!canTakeover()) return { ok: false, reason: 'unavailable' };
    const tl = readTimeline(kind, replay, replayRecorder, state);
    const [tick, level] = [tl.tick || 0, state.level || 1];
    if (photo?.isActive?.()) photo.exitPhotoMode({ restoreCamera: true, flushResume: false, syncSession: false });
    if (replay?.isActive?.()) replay.stopReplay({ preserveSession: true });
    const recMode = replayRecorder?.getStatus?.()?.mode;
    if (
      replayRecorder?.isRecording?.() ||
      replayRecorder?.isReplaying?.() ||
      recMode === 'replay_done' ||
      recMode === 'record_ended'
    ) {
      replayRecorder.stop();
      replayRecorder.clearRecordedStore?.();
    }
    clearDeterministicRng(state);
    resetTakeoverInputs();
    state.debugClockPaused = false;
    state.debugSpeedMul = 1;
    audio?.setSilentSeek?.(false);
    audio?.setPauseDuck?.(false);
    audio?.setSimSpeed?.(1);
    state.takeoverMode = true;
    disposeReplayBar?.();
    sessionFsm?.dispatch?.(SESSION_EVENT.LAUNCH_MISSION);
    uiShell?.sectorBanner?.showMissionHud?.();
    audio?.resyncBgm?.(state.simTime);
    getLoopRef?.()?.flushResumeClock?.();
    return { ok: true, tick, level, takeoverMode: true };
  };
  return {
    getKind: () => kind,
    getTimelineState: getTimelineWithExtras,
    getLoopState: () => getLoopState(readTimeline(kind, replay, replayRecorder, state).totalTicks),
    setLoopEnd,
    setLoopA,
    setLoopB,
    clearLoopAB,
    setScrubbing: (/** @type {boolean} */ v) => {
      scrubbing = Boolean(v);
    },
    checkLoopPlayback,
    canTakeover,
    takeover,
    setPaused,
    restart,
    seekToTick,
    seekToSector,
    cancelSeek: () => Boolean(kind === 'ibr2' ? replayRecorder?.cancelSeek?.() : replay?.cancelSeek?.()),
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
      loopA = null;
      loopB = null;
      loopEnd = false;
      loopSeekFailed = false;
      loopHoldAboveB = false;
      loopSeekSeq++;
      loopSeekInFlight = false;
      jsonLiveEvents.reset();
      cachedReplayRef = null;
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
  const { keys = null, clearInputs = null } = cfg;
  const { getReplayCloud = () => null, getAppController, getLoopRef, mountReplayBar, disposeReplayBar } = cfg;
  const clearVeil = cfg.clearVeil || null;
  const ensureLevelRegistered = cfg.ensureLevelRegistered || null;
  const onStopGhost = cfg.onStopGhost || null;

  let cloudSwitchSeq = 0;
  const cancelPendingCloudSwitch = () => ++cloudSwitchSeq;

  async function ensureV2LevelIfNeeded(levelId) {
    if (levelId === V2_RAIL_DEMO_LEVEL_ID && ensureLevelRegistered) await ensureLevelRegistered(levelId);
  }

  async function prepAudioAndUi(stopOld = false) {
    onStopGhost?.();
    photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
    uiShell?.pauseMenu?.closeModal?.({ restoreFocus: false });
    state.takeoverMode = false;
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
      keys,
      clearInputs,
      disposeReplayBar,
      uiShell,
      getLoopRef,
      clearVeil,
      onStepSync: (st) => uiShell?.photoOverlay?.setReplayStepState?.(st),
      onLoopSeekFailed: () => uiShell?.showReplayNotice?.('LOOP SEEK FAILED'),
      ensureLevelRegistered,
    });
    await mountReplayBar(() => ctrl.restart(), ctrl);
    getLoopRef()?.flushResumeClock?.();
    return ctrl;
  }

  async function watchLastReplay() {
    cancelPendingCloudSwitch();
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
    cancelPendingCloudSwitch();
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
    cancelPendingCloudSwitch();
    onStopGhost?.();
    const [replay, rec] = [getReplay(), getReplayRecorder()];
    if (replay?.isActive?.()) replay.stopReplay({ preserveSession: true });
    if (rec?.isReplaying?.() || rec?.getStatus?.().mode === 'replay_done') rec.stop();
    disposeReplayBar();
  }

  const failCloudSwitch = (msg, res = { ok: false }) => {
    if (uiShell?.isReplaysModalOpen?.()) uiShell.closeReplaysModal?.({ restoreFocus: false, reason: 'cancel' });
    uiShell?.showReplayNotice?.(msg);
    return res;
  };

  async function resolveCloudPayload(id, scope, bytesOverride, rec, cloud) {
    let bytes = bytesOverride;
    let simVersion = null;
    if (!bytes && cloud?.downloadReplay) {
      const dl = await cloud.downloadReplay(id, { scope });
      if (!dl?.ok || !dl.bytes) return { ok: false, res: dl || { ok: false } };
      bytes = dl.bytes;
      simVersion = dl.simVersion ?? null;
    }
    const decoded = bytes && rec.decodeReplayBytes ? await rec.decodeReplayBytes(bytes) : null;
    return { ok: true, bytes, decoded, simVersion };
  }

  async function playCloudReplay(payload) {
    const id = typeof payload === 'string' ? payload : payload?.id;
    const scope = typeof payload === 'object' && payload?.scope === 'admin' ? 'admin' : 'player';
    const bytesOverride = typeof payload === 'object' ? payload?.pendingBytes || null : null;
    const [replay, rec] = [getReplay(), getReplayRecorder()];
    if (!replay || !rec) return { ok: false, error: 'unavailable' };
    const seq = ++cloudSwitchSeq;
    try {
      const cloud = getReplayCloud?.();
      const resolved = await resolveCloudPayload(id, scope, bytesOverride, rec, cloud);
      if (seq !== cloudSwitchSeq) return { ok: false, canceled: true };
      if (!resolved.ok) return failCloudSwitch('CLOUD REPLAY UNAVAILABLE OR ACCESS DENIED', resolved.res);
      await prepAudioAndUi(false);
      if (seq !== cloudSwitchSeq) return { ok: false, canceled: true };
      const opts = {
        replayCloud: cloud,
        replayRecorder: rec,
        scope,
        fixedVisualStep: false,
        bytesOverride: resolved.bytes,
        decodedOverride: resolved.decoded,
        headerSimVer: resolved.simVersion,
      };
      const res = await replay.loadCloudReplay(id, opts);
      if (seq !== cloudSwitchSeq) return { ok: false, canceled: true };
      if (!res?.ok) return failCloudSwitch('CLOUD REPLAY UNAVAILABLE OR ACCESS DENIED', res || { ok: false });
      uiShell?.closeReplaysModal?.({ restoreFocus: false });
      uiShell?.endScreen?.hide?.();
      await startBarForKind('ibr2');
      return res;
    } catch {
      if (seq !== cloudSwitchSeq) return { ok: false, canceled: true };
      return failCloudSwitch('CLOUD REPLAY CORRUPTED OR UNREADABLE', { ok: false });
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
    cancelPendingCloudSwitch,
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

/** @param {Record<string, any>} b @param {any} replayRecorder @param {'ibr2' | 'json'} initialKind @param {any} helpers */
export async function mountReplayBarAdapterImpl(b, replayRecorder, initialKind, helpers) {
  const ctrl = createReplayBarAdapter({
    initialKind,
    replay: b.refs.replay,
    replayRecorder,
    state: b.state,
    sessionFsm: b.sessionFsm,
    photo: b.refs.photo,
    sim: b.sim,
    audio: b.audio,
    getLoopRef: () => b.refs.loop,
    keys: b.keys,
    clearInputs: b.clearInputs,
    disposeReplayBar: b.disposeReplayBar,
    uiShell: b.refs.uiShell,
    clearVeil: () => helpers.clearVeil(b.sectorBanner),
    onStepSync: (/** @type {any} */ st) => b.refs.uiShell?.photoOverlay?.setReplayStepState?.(st),
    onLoopSeekFailed: () => b.refs.replayBar?.showNotice?.('LOOP SEEK FAILED', 2200),
    ensureLevelRegistered: helpers.ensureV2Lvl,
  });
  await b.mountReplayBar(() => ctrl.restart(), ctrl);
}

/** @param {Record<string, any>} b @param {any} rec @param {boolean} cap @param {() => Promise<any>} run @param {string} w @param {string} e @param {any} h */
export async function launchIbr2BootstrapImpl(b, rec, cap, run, w, e, h) {
  let started = false;
  try {
    const res = await run();
    started = Boolean(res?.ok);
    if (!started) console.warn(w, res?.error || '');
  } catch (err) {
    console.error(e, err);
  }
  if (started && !cap) await mountReplayBarAdapterImpl(b, rec, 'ibr2', h);
  if (!cap) b.refs.loop.start();
  if (!started) b.splash.revealStartMenu();
}

async function loadGhostReplayPayload(b, rec, replayUrl, remoteId, helpers) {
  if (remoteId) {
    const scope = b.urlParams?.get?.('scope') === 'admin' ? 'admin' : 'ghost';
    const dl = await b.replayCloud?.downloadReplay?.(remoteId, { scope });
    if (!dl?.ok || !dl.bytes) return null;
    return rec?.decodeReplayBytes ? rec.decodeReplayBytes(dl.bytes) : decompressReplayBinary(dl.bytes);
  }
  if (replayUrl === 'last') {
    const b64 = globalThis.localStorage?.getItem?.(LAST_REPLAY_STORAGE_KEY);
    const bytes = b64 ? base64ToBytes(b64) : null;
    return bytes ? decompressReplayBinary(bytes) : null;
  }
  if (helpers.isSafeReplayPath?.(replayUrl)) {
    const res = await fetch(replayUrl, { cache: 'no-store' });
    return res.ok ? decompressReplayBinary(await res.arrayBuffer()) : null;
  }
  return null;
}

async function launchGhostChallengeMode(b, rec, replayUrl, captureMode, remoteId, helpers) {
  try {
    const [{ createGhostChallengeController }, decoded] = await Promise.all([
      import('./ghostChallenge.js'),
      loadGhostReplayPayload(b, rec, replayUrl, remoteId, helpers),
    ]);
    if (!decoded || !(decoded.totalTicks > 0)) throw new Error('ghost_replay_unavailable');
    const lvlId = resolveReplayLevelId(decoded);
    if (lvlId === V2_RAIL_DEMO_LEVEL_ID) await helpers.ensureV2Lvl(V2_RAIL_DEMO_LEVEL_ID);
    b.refs.ghostChallenge?.stop?.();
    const ghost = (b.refs.ghostChallenge = createGhostChallengeController({
      scene: b.gfx?.scene || null,
      state: b.state,
      doc: typeof window !== 'undefined' ? window.document : null,
    }));
    const info = ghost.start(decoded, { replayId: remoteId || 'last' });
    b._launchingGhost = true;
    try {
      b.sim.startMission({ startLevel: info.startLevel || 1 });
    } finally {
      b._launchingGhost = false;
    }
    if (!captureMode) {
      b.refs.loop.start();
      helpers.scheduleSecondaryPrecompile?.(b);
    }
  } catch (err) {
    b.refs.ghostChallenge?.stop?.();
    console.warn('Ghost challenge replay unavailable:', err);
    b.refs.uiShell?.showReplayNotice?.('GHOST REPLAY UNAVAILABLE');
    b.splash.revealStartMenu();
    if (!captureMode) b.refs.loop.start();
  }
}

/** @param {Record<string, any>} b @param {string} replayUrl @param {boolean} captureMode @param {any} helpers */
export async function launchReplayModeImpl(b, replayUrl, captureMode, helpers) {
  b.splash.dismissImmediate();
  const rec = (await b.refs.ensureReplayRecorder?.()) || b.refs.replayRecorder;
  await b.exposeDebugApi();
  await b.audio?.ensureAllScores?.();
  const challengeId = parseChallengeReplayParam(replayUrl);
  const cloudId = parseCloudReplayParam(replayUrl);
  const ghostMode = b.urlParams?.get?.('mode') === 'ghost';
  if (challengeId || ghostMode) {
    const ghostEnabled = helpers?.ghostChallengeEnabled ?? GHOST_CHALLENGE_ENABLED;
    if (!ghostEnabled) {
      b.refs.uiShell?.showReplayNotice?.('GHOST CHALLENGE DISABLED');
      b.splash.revealStartMenu();
      if (!captureMode) b.refs.loop.start();
      return;
    }
    return launchGhostChallengeMode(b, rec, replayUrl, captureMode, challengeId || cloudId, helpers);
  }
  if (cloudId) {
    const scope = b.urlParams?.get?.('scope') === 'admin' ? 'admin' : 'player';
    return launchIbr2BootstrapImpl(
      b,
      rec,
      captureMode,
      () =>
        b.refs.replay.loadCloudReplay(cloudId, {
          replayCloud: b.replayCloud,
          replayRecorder: rec,
          scope,
          fixedVisualStep: false,
        }),
      'Cloud replay unavailable or unauthorized:',
      'Cloud replay bootstrap failed:',
      helpers
    );
  }
  if (replayUrl === 'last') {
    return launchIbr2BootstrapImpl(
      b,
      rec,
      captureMode,
      async () => {
        const s = await rec?.readLastReplaySummary?.().catch(() => null);
        if (s?.sector_id === V2_RAIL_DEMO_LEVEL_ID) await helpers.ensureV2Lvl(V2_RAIL_DEMO_LEVEL_ID);
        return rec?.replayLastRun?.({ fixedVisualStep: false });
      },
      'No saved local replay found yet. Play a run with `task play` first.',
      'Last replay bootstrap failed:',
      helpers
    );
  }
  try {
    await b.refs.replay.loadReplayFromUrl(replayUrl);
    if (!captureMode) await mountReplayBarAdapterImpl(b, rec, 'json', helpers);
  } catch (err) {
    console.error('Replay bootstrap failed:', err);
    b.splash.revealStartMenu();
  }
  if (!captureMode) b.refs.loop.start();
}

/** @param {Record<string, any>} b @param {() => Promise<any>} loadBar @param {() => void} onRestart @param {any} controller @param {any} cmd */
export async function mountReplayBarInstance(b, loadBar, onRestart, controller, cmd) {
  const { state, audio, settingsStore, commandBus, refs } = b;
  b.disposeReplayBar();
  const seq = (refs._barSeq = (refs._barSeq || 0) + 1);
  const { createReplayBar } = await loadBar();
  if (seq !== refs._barSeq) return refs.replayBar;
  refs.replayBarAdapter = controller;
  refs.replayBar = createReplayBar({
    state,
    audio,
    settingsStore,
    onRestart,
    controller,
    doc: globalThis.window?.document,
    getLoopRef: () => refs.loop,
    onExit: () => commandBus.dispatch(cmd.REPLAY_EXIT),
    onPhoto: () => commandBus.dispatch(cmd.PHOTO_TOGGLE),
    onOpenAllSettings: () => {
      if (state.session?.current === SESSION_STATE.REPLAY_SEEKING) return;
      if (!commandBus.dispatch(cmd.PAUSE_TOGGLE, true)) commandBus.dispatch(cmd.SETTINGS_TOGGLE, true);
    },
    onOpenMyReplays: () => {
      if (state.session?.current === SESSION_STATE.REPLAY_SEEKING) return;
      const wasPlaying =
        state.session?.current === SESSION_STATE.REPLAY_PLAY && !state.userPaused && !state.debugClockPaused;
      if (wasPlaying) {
        b.sessionFsm?.dispatch?.(SESSION_EVENT.PAUSE);
        audio?.silenceEngine?.();
        audio?.setPauseDuck?.(true);
        b._inlineReplayResume = true;
      } else b._inlineReplayResume = false;
      Promise.resolve(refs.uiShell?.openReplaysModal?.())
        .then((opened) => {
          if (!opened && wasPlaying && b._inlineReplayResume) b._resumeInlineReplay?.();
        })
        .catch(() => {});
    },
    onTakeover: () => controller?.takeover?.(),
    onToggleAnalysis: () => commandBus.dispatch(cmd.DEBUG_TOGGLE_ANALYSIS),
    isAnalysisOpen: () => Boolean(refs.uiShell?.isAnalysisOpen?.()),
    onToggleProfiler: () => commandBus.dispatch(cmd.DEBUG_TOGGLE_PROFILER),
    isProfilerOpen: () => Boolean(refs.uiShell?.isProfilerOpen?.()),
  });
  refs.uiShell?.attachReplayBar?.(refs.replayBar);
  return refs.replayBar;
}

/** @param {Record<string, any>} b @param {any} row */
export async function deleteModalReplayRow(b, row) {
  const { replayCloud, refs } = b;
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
}
