import { createIbr2Player } from '../core/replay.js';
import {
  IBR2_MAX_TICKS,
  checkSimVersionCompat,
  decodeReplayBinary,
  decompressReplayBinary,
} from '../core/replayFormat.js';
import { clearDeterministicRng, installDeterministicRng } from '../core/rng.js';
import { SESSION_EVENT, syncLegacySessionFlags } from '../core/sessionFsm.js';
import { createCheckpointStore, createChunkedSeeker } from './replaySeek.js';

const SAFE_REPLAY_PATH = /^[a-zA-Z0-9][a-zA-Z0-9_./-]*\.ibr2$/;
const MAX_REPLAY_PATH_LEN = 256;
const FIXED_DT = 1 / 60;

export function isSafeReplayPath(urlPath) {
  if (typeof urlPath !== 'string' || urlPath.length === 0 || urlPath.length > MAX_REPLAY_PATH_LEN) {
    return false;
  }
  if (urlPath.includes('..') || urlPath.includes('//') || urlPath.includes('://')) return false;
  return SAFE_REPLAY_PATH.test(urlPath);
}

function resolveIbr2Payload(payload) {
  if (!payload) throw new Error('Invalid iron-bastion IBR2 replay payload');
  const data =
    payload instanceof ArrayBuffer || ArrayBuffer.isView(payload) ? decodeReplayBinary(payload) : payload;
  if (data.format !== 'IBR2' || !data.sx || !data.sy || !data.boost || !data.brake || !data.flags) {
    throw new Error('Invalid iron-bastion IBR2 replay payload');
  }
  if (!Number.isInteger(data.totalTicks) || data.totalTicks < 0 || data.totalTicks > IBR2_MAX_TICKS) {
    throw new Error(`Invalid replay totalTicks: ${data.totalTicks}`);
  }
  const lvl = data.startLevel ?? 1;
  if (!Number.isInteger(lvl) || lvl < 1 || lvl > 3) {
    throw new Error(`Invalid replay startLevel: ${lvl}`);
  }
  return data;
}

/**
 * Ingame programmatic replay controller coordinating deterministic PRNG seeding,
 * 60Hz tick-locked input injection, scene world-matrix sync, silent cut seeking
 * for realistic benchmark/profiling slices, and live parity reporting.
 * Zero overhead when inactive (`loop.setBeforePhysicsStep(null)`).
 */
export function createReplayController({
  state,
  keys,
  sim,
  startMissionImpl = null,
  scene = null,
  sessionFsm = null,
  onBeforeSeek = null,
  onReplayEnded = null,
  flushOutbox = () => {},
  flushSilentBgm = null,
  clearOutbox = () => sim?.outbox?.clear?.(),
  preloadAudioScores = null,
  setSilentSeek = () => {},
  onAudioResync = () => {},
  getBgmLogicalSnapshot = null,
  restoreBgmLogicalSnapshot = null,
  onCutSeeked = () => {},
  getLoopRef = () => null,
  setBeforePhysicsStep = () => {},
  onReplayChange = () => {},
  fetchImpl = typeof fetch === 'function' ? (...a) => fetch(...a) : null,
}) {
  const replayCache = new Map();
  const checkpoints = createCheckpointStore();
  const seeker = createChunkedSeeker({
    state,
    sim,
    scene,
    sessionFsm,
    onBeforeSeek,
    setSilentSeek,
    onAudioResync,
    onCutSeeked,
    getLoopRef,
  });
  let player = null;
  let replayData = null;
  let currentReplayUrl = null;
  let active = false;
  let attract = false;
  let loopReplay = false;
  let cutStartTick = 0;
  let cutEndTick = 0;
  let pendingSnapshot = false;
  let finalActual = null;
  let syncedTicks = 0;
  let lastTrackedLevel = 1;
  let savedAutoFire = null;

  function snapshotActual() {
    return {
      score: state.score,
      shield: Math.round(state.shield),
      fsm: state.fsm?.current || null,
      level: state.level,
      ...(state.runStats || {}),
    };
  }

  function restoreAutoFire() {
    if (savedAutoFire !== null) {
      state.autoFire = savedAutoFire;
      savedAutoFire = null;
    }
  }

  function drainSilentSeekTick() {
    if (flushSilentBgm) flushSilentBgm();
    else clearOutbox();
  }

  function maybeCaptureSectorBoundary(completedTicks) {
    const curLvl = state.level || 1;
    if (curLvl <= lastTrackedLevel) return;
    lastTrackedLevel = curLvl;
    if (!sim.captureSectorCheckpoint || checkpoints.has(curLvl)) return;
    const bytes = sim.captureSectorCheckpoint({
      tick: completedTicks,
      replayPrevLock: player?.getPrevLock?.() ?? false,
      bgm: getBgmLogicalSnapshot?.() ?? null,
    });
    checkpoints.set(curLvl, bytes);
  }

  function clearInputOverrides() {
    state.autoFire = false;
    state.touchX = 0;
    state.touchY = 0;
    state.mouseAim = false;
    if (state.tickInput) state.tickInput.active = false;
  }

  function resetReplayFromTickZero(silentOutbox = true) {
    player.reset();
    syncedTicks = 0;
    lastTrackedLevel = replayData.startLevel || 1;
    pendingSnapshot = false;
    finalActual = null;
    installDeterministicRng(state, replayData.seed ?? 0xc0ffee);
    const launch = startMissionImpl || sim.startMission;
    launch({ startLevel: replayData.startLevel || 1 });
    clearInputOverrides();
    if (silentOutbox) {
      drainSilentSeekTick();
    } else {
      flushOutbox();
    }
    if (scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
  }

  function restoreCheckpointEntry(entry) {
    const restored = sim.restoreSectorCheckpoint(entry.bytes);
    player.seekCursor(restored.tick, restored.replayPrevLock);
    syncedTicks = restored.tick;
    lastTrackedLevel = restored.level;
    pendingSnapshot = false;
    finalActual = null;
    clearInputOverrides();
    if (restored.bgm && restoreBgmLogicalSnapshot) {
      restoreBgmLogicalSnapshot(restored.bgm, state.simTime);
    }
    if (scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
  }

  function syncReplayTickMatrices() {
    if (typeof sim.syncActiveBossMatrices === 'function') {
      sim.syncActiveBossMatrices();
    } else if (scene?.updateMatrixWorld) {
      scene.updateMatrixWorld(true);
    }
  }

  function stepOneSilentTick() {
    if (syncedTicks > 0) syncReplayTickMatrices();
    const ok = player.applyTick(keys, state, sim);
    syncedTicks++;
    sim.savePrevState?.();
    sim.stepPhysics(FIXED_DT);
    drainSilentSeekTick();
    maybeCaptureSectorBoundary(player.getStatus().tick);
    return ok;
  }

  function fastForwardSilent(targetTick) {
    if (!player || targetTick <= 0) return;
    const limit = Math.min(targetTick | 0, replayData?.totalTicks || targetTick);
    setSilentSeek(true);
    try {
      for (let i = 0; i < limit; i++) {
        if (!stepOneSilentTick()) break;
      }
    } finally {
      setSilentSeek(false);
    }
    sim.savePrevState?.();
    if (scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
    onAudioResync(state.simTime);
    onCutSeeked();
  }

  function reactivateIfIncomplete(targetTick) {
    if (!replayData || targetTick >= replayData.totalTicks) return;
    active = true;
    pendingSnapshot = false;
    finalActual = null;
    setBeforePhysicsStep(onBeforePhysicsStep);
  }

  async function seekToTick(targetTick, opts = {}) {
    if (!replayData || !player) return { ok: false, reason: 'not_loaded' };
    const clamped = Math.max(0, Math.min(targetTick | 0, replayData.totalTicks));
    const useCheckpoints = opts.useCheckpoints !== false && typeof sim.restoreSectorCheckpoint === 'function';
    const currentTick = player.getStatus().tick;
    const plan = useCheckpoints ? checkpoints.findBestForTick(clamped, currentTick) : { kind: 'restart', tick: 0 };
    const wasEnded = !active;
    reactivateIfIncomplete(clamped);

    return seeker.run({
      targetTick: clamped,
      getCurrentTick: () => player?.getStatus?.().tick ?? 0,
      stepOneTick: stepOneSilentTick,
      isAtEnd: (curTick) => Boolean(replayData && curTick >= replayData.totalTicks),
      prepareStart: () => {
        if (plan.kind === 'checkpoint') {
          restoreCheckpointEntry(plan.entry);
          return { usedCheckpointLevel: plan.entry.level };
        }
        if (plan.kind === 'restart') {
          resetReplayFromTickZero(true);
          return { usedCheckpointLevel: null };
        }
        return { usedCheckpointLevel: null };
      },
      onProgress: opts.onProgress || null,
      budgetMs: opts.budgetMs,
      maxTicksPerChunk: opts.maxTicksPerChunk,
      yieldFrame: opts.yieldFrame,
      resumeIfEnded: wasEnded && !state.userPaused,
    });
  }

  async function seekToSector(targetLevel, opts = {}) {
    if (!replayData || !player) return { ok: false, reason: 'not_loaded' };
    const lvl = Math.max(1, Math.min(3, targetLevel | 0));
    const baseLevel = replayData.startLevel || 1;
    if (lvl <= baseLevel) return seekToTick(0, opts);
    const useCheckpoints = opts.useCheckpoints !== false && typeof sim.restoreSectorCheckpoint === 'function';
    if (useCheckpoints && checkpoints.has(lvl)) {
      return seekToTick(checkpoints.get(lvl).tick, opts);
    }
    const wasEnded = !active;
    reactivateIfIncomplete(0);
    return seeker.run({
      targetTick: replayData.totalTicks,
      stopWhen: () => (state.level || 1) >= lvl,
      getCurrentTick: () => player?.getStatus?.().tick ?? 0,
      stepOneTick: stepOneSilentTick,
      prepareStart: () => {
        if (useCheckpoints) {
          for (let l = lvl - 1; l > baseLevel; l--) {
            if (checkpoints.has(l)) {
              const cp = checkpoints.get(l);
              if ((state.level || 1) >= lvl || player.getStatus().tick < cp.tick) {
                restoreCheckpointEntry(cp);
                return { usedCheckpointLevel: cp.level };
              }
              return { usedCheckpointLevel: null };
            }
          }
        }
        if ((state.level || 1) >= lvl) resetReplayFromTickZero(true);
        return { usedCheckpointLevel: null };
      },
      onProgress: opts.onProgress || null,
      budgetMs: opts.budgetMs,
      maxTicksPerChunk: opts.maxTicksPerChunk,
      yieldFrame: opts.yieldFrame,
      resumeIfEnded: wasEnded && !state.userPaused,
    });
  }

  function reloadCurrentCut() {
    loadReplay(replayData, {
      attractMode: attract,
      loop: true,
      replayUrl: currentReplayUrl,
      startTick: cutStartTick,
      endTick: cutEndTick,
    });
  }

  function completePendingEnd() {
    finalActual = snapshotActual();
    pendingSnapshot = false;
    active = false;
    setBeforePhysicsStep(null);
    restoreAutoFire();
    if (!attract) {
      sessionFsm?.dispatch?.(SESSION_EVENT.REACH_END);
      onReplayEnded?.();
    }
  }

  function handlePlaybackBoundary() {
    if (loopReplay && replayData) {
      reloadCurrentCut();
      return;
    }
    active = false;
    pendingSnapshot = true;
    restoreAutoFire();
  }

  function onBeforePhysicsStep() {
    if (seeker.isSeeking()) return;
    if (pendingSnapshot) {
      completePendingEnd();
      return;
    }
    if (!active || !player) return;
    maybeCaptureSectorBoundary(player.getStatus().tick);
    if (cutEndTick > 0 && player.getStatus().tick >= cutEndTick) {
      handlePlaybackBoundary();
      return;
    }
    if (syncedTicks > 0) syncReplayTickMatrices();
    const keepGoing = player.applyTick(keys, state, sim);
    syncedTicks++;
    if (!keepGoing) handlePlaybackBoundary();
  }

  function loadReplay(
    payload,
    { attractMode = false, loop = false, replayUrl = null, startTick = 0, endTick = 0 } = {}
  ) {
    const data = resolveIbr2Payload(payload);
    if (savedAutoFire === null) savedAutoFire = Boolean(state.autoFire);
    seeker.cancel();
    if (replayData !== data) {
      checkpoints.clear();
      checkpoints.importBase64Map(data.meta?.sectorCheckpoints, {
        maxTick: data.totalTicks,
        minLevel: data.startLevel || 1,
      });
    }
    replayData = data;
    const mode = data.meta?.mode || data.mode || null;
    currentReplayUrl = replayUrl ?? (mode ? `replays/${mode}.ibr2` : null);
    player = createIbr2Player(data);
    syncedTicks = 0;
    lastTrackedLevel = data.startLevel || 1;
    attract = Boolean(attractMode);
    loopReplay = Boolean(loop);
    cutStartTick = Math.max(0, startTick | 0);
    cutEndTick = endTick > cutStartTick ? endTick | 0 : 0;
    if (sessionFsm) {
      sessionFsm.dispatch(attract ? SESSION_EVENT.START_ATTRACT : SESSION_EVENT.START_REPLAY);
    } else {
      syncLegacySessionFlags(state, { attractMode: attract });
    }
    pendingSnapshot = false;
    finalActual = null;
    installDeterministicRng(state, data.seed ?? 0xc0ffee);
    const launch = startMissionImpl || sim.startMission;
    launch({ startLevel: data.startLevel || 1 });
    clearInputOverrides();
    if (cutStartTick > 0) {
      setSilentSeek(true);
      drainSilentSeekTick();
      setSilentSeek(false);
      if (scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
      fastForwardSilent(cutStartTick);
    } else {
      flushOutbox();
      if (scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
    }
    active = true;
    setBeforePhysicsStep(onBeforePhysicsStep);
    onReplayChange({ active: true, replayUrl: currentReplayUrl, attractMode: attract });
    return {
      ok: true,
      mode: mode || 'custom',
      seed: data.seed ?? 0xc0ffee,
      totalTicks: data.totalTicks,
      startTick: cutStartTick,
      endTick: cutEndTick,
      attractMode: attract,
    };
  }

  function stopReplay({ preserveSession = false } = {}) {
    const wasAttract = attract;
    seeker.cancel();
    checkpoints.clear();
    active = false;
    attract = false;
    loopReplay = false;
    cutStartTick = 0;
    cutEndTick = 0;
    if (sessionFsm) {
      if (!preserveSession) {
        if (wasAttract) sessionFsm.dispatch(SESSION_EVENT.STOP_ATTRACT);
        else if (sessionFsm.isReplaySession()) sessionFsm.dispatch(SESSION_EVENT.EXIT_REPLAY);
      }
    } else {
      syncLegacySessionFlags(state, { attractMode: false });
    }
    state.padX = 0;
    state.padY = 0;
    state.padBoost = 0;
    state.padBrake = 0;
    if (state.tickInput) {
      state.tickInput.active = false;
      state.tickInput.sx = 0;
      state.tickInput.sy = 0;
      state.tickInput.bank = 0;
      state.tickInput.boost = 0;
      state.tickInput.brake = 0;
    }
    state.fireHeld = false;
    state.fireHoldTime = 0;
    state.rmbHeld = false;
    state.rmbHoldTime = 0;
    if (keys?.clear) keys.clear();
    pendingSnapshot = false;
    finalActual = null;
    player = null;
    currentReplayUrl = null;
    syncedTicks = 0;
    setBeforePhysicsStep(null);
    clearDeterministicRng(state);
    restoreAutoFire();
    onReplayChange({ active: false, replayUrl: null, attractMode: false });
  }

  async function fetchReplayCached(urlPath, useCache = false) {
    if (!isSafeReplayPath(urlPath)) throw new Error(`Unsafe replay path: ${urlPath}`);
    if (useCache && replayCache.has(urlPath)) return replayCache.get(urlPath);
    if (!fetchImpl) throw new Error('Fetch unavailable in current environment');
    const res = await fetchImpl(urlPath, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Failed to fetch replay ${urlPath} (HTTP ${res.status})`);
    const buf = await res.arrayBuffer();
    const data = await decompressReplayBinary(buf);
    if (useCache) replayCache.set(urlPath, data);
    return data;
  }

  async function loadReplayFromUrl(urlPath, opts = {}) {
    if (preloadAudioScores) await preloadAudioScores();
    const data = await fetchReplayCached(urlPath, false);
    return loadReplay(data, { ...opts, replayUrl: urlPath });
  }

  async function playReplayCut(urlPath, { startTick = 0, endTick = 0, loop = true, attractMode = false } = {}) {
    if (preloadAudioScores) await preloadAudioScores();
    const data = await fetchReplayCached(urlPath, true);
    return loadReplay(data, { replayUrl: urlPath, startTick, endTick, loop, attractMode });
  }

  function getStatus() {
    const pStatus = player ? player.getStatus() : { tick: 0, totalTicks: 0, done: true, progress: 0 };
    return {
      active,
      attractMode: attract,
      loaded: Boolean(replayData),
      replayUrl: currentReplayUrl,
      mode: replayData?.meta?.mode || replayData?.mode || null,
      seed: replayData?.seed ?? null,
      cutStartTick,
      cutEndTick,
      seeking: seeker.isSeeking(),
      ended: Boolean(replayData && !active && (pStatus.done || pendingSnapshot || finalActual !== null)),
      checkpoints: checkpoints.list(),
      startLevel: replayData?.startLevel || 1,
      stopAfterLevel: replayData?.meta?.stopAfterLevel || replayData?.stopAfterLevel || null,
      ...pStatus,
      expected: replayData?.meta?.expected || replayData?.expected || null,
      actual: finalActual || snapshotActual(),
      simCompat: replayData ? checkSimVersionCompat(replayData.meta?.simVersion ?? 1) : null,
    };
  }

  async function loadCloudReplay(
    cloudId,
    { replayCloud, replayRecorder, scope = 'player', fixedVisualStep = false, bytesOverride = null } = {}
  ) {
    if (!replayRecorder) return { ok: false, error: 'missing_recorder' };
    let bytes = bytesOverride;
    let headerSimVersion = null;
    if (!bytes) {
      if (!replayCloud?.downloadReplay) return { ok: false, error: 'missing_cloud_client' };
      const dl = await replayCloud.downloadReplay(cloudId, { scope });
      if (!dl?.ok || !dl.bytes) return dl || { ok: false, error: 'download_failed' };
      bytes = dl.bytes;
      headerSimVersion = dl.simVersion;
    }
    const decoded = replayRecorder.decodeReplayBytes ? await replayRecorder.decodeReplayBytes(bytes) : bytes;
    if (decoded?.meta && headerSimVersion && !decoded.meta.simVersion) {
      decoded.meta.simVersion = headerSimVersion;
    }
    if (active) stopReplay({ preserveSession: true });
    const started = await replayRecorder.startReplayFromBytes(decoded, { fixedVisualStep });
    const simCompat = checkSimVersionCompat(decoded?.meta?.simVersion ?? headerSimVersion ?? 1);
    return { ...started, cloudId, simCompat, decoded };
  }

  return {
    loadReplay,
    loadReplayFromUrl,
    loadCloudReplay,
    playReplayCut,
    seekToTick,
    seekToSector,
    getSectorCheckpoints: () => checkpoints.list(),
    isSeeking: () => seeker.isSeeking(),
    stopReplay,
    onBeforePhysicsStep,
    getStatus,
    isActive: () => active,
    isAttractMode: () => attract,
  };
}
