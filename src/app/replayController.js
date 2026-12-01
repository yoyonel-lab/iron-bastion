import { REPLAY_SCHEMA, createReplayPlayer } from '../core/replay.js';
import { clearDeterministicRng, installDeterministicRng } from '../core/rng.js';

const SAFE_REPLAY_PATH = /^[a-zA-Z0-9_./-]+\.json$/;
const FIXED_DT = 1 / 60;

export function isSafeReplayPath(urlPath) {
  if (typeof urlPath !== 'string' || urlPath.length === 0) return false;
  if (urlPath.includes('..') || urlPath.startsWith('/') || urlPath.includes('://')) return false;
  return SAFE_REPLAY_PATH.test(urlPath);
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
  flushOutbox = () => {},
  clearOutbox = () => sim?.outbox?.clear?.(),
  onCutSeeked = () => {},
  setBeforePhysicsStep = () => {},
  onReplayChange = () => {},
  fetchImpl = typeof fetch === 'function' ? (...a) => fetch(...a) : null,
}) {
  const replayCache = new Map();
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
  let savedAutoFire = null;
  let pauseOnFinish = false;
  let onFinishCb = null;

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

  function fastForwardSilent(targetTick) {
    if (!player || targetTick <= 0) return;
    const limit = Math.min(targetTick | 0, replayData?.totalTicks || targetTick);
    for (let i = 0; i < limit; i++) {
      if (syncedTicks > 0 && scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
      const ok = player.applyTick(keys, state, sim);
      syncedTicks++;
      sim.savePrevState?.();
      sim.stepPhysics(FIXED_DT);
      clearOutbox();
      if (!ok) break;
    }
    sim.savePrevState?.();
    if (scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
    onCutSeeked();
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

  function finishReplay() {
    finalActual = snapshotActual();
    pendingSnapshot = false;
    active = false;
    setBeforePhysicsStep(null);
    if (pauseOnFinish) {
      state.debugClockPaused = true;
    } else {
      restoreAutoFire();
    }
    const status = getStatus();
    onReplayChange({ active: false, finished: true, replayUrl: currentReplayUrl, attractMode: attract });
    onFinishCb?.(status);
  }

  function handleReplayEnd() {
    if (loopReplay && replayData) {
      reloadCurrentCut();
      return;
    }
    active = false;
    pendingSnapshot = true;
    if (!pauseOnFinish) restoreAutoFire();
  }

  function onBeforePhysicsStep() {
    if (pendingSnapshot) {
      finishReplay();
      return;
    }
    if (!active || !player) return;
    if (cutEndTick > 0 && player.getStatus().tick >= cutEndTick) {
      handleReplayEnd();
      return;
    }
    if (syncedTicks > 0 && scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
    const keepGoing = player.applyTick(keys, state, sim);
    syncedTicks++;
    if (!keepGoing) handleReplayEnd();
  }

  function loadReplay(
    data,
    {
      attractMode = false,
      loop = false,
      replayUrl = null,
      startTick = 0,
      endTick = 0,
      pauseOnFinish: shouldPause = false,
      onFinish = null,
    } = {}
  ) {
    if (!data || data.schema !== REPLAY_SCHEMA || !Array.isArray(data.events) || data.events.length === 0) {
      throw new Error('Invalid iron-bastion replay payload');
    }
    if (savedAutoFire === null) savedAutoFire = Boolean(state.autoFire);
    replayData = data;
    currentReplayUrl =
      replayUrl ?? (data.mode && data.mode !== 'user_session' ? `replays/${data.mode}.replay.json` : null);
    player = createReplayPlayer(data);
    syncedTicks = 0;
    attract = Boolean(attractMode);
    loopReplay = Boolean(loop);
    pauseOnFinish = Boolean(shouldPause);
    onFinishCb = typeof onFinish === 'function' ? onFinish : null;
    cutStartTick = Math.max(0, startTick | 0);
    cutEndTick = endTick > cutStartTick ? endTick | 0 : 0;
    state.attractMode = attract;
    pendingSnapshot = false;
    finalActual = null;
    installDeterministicRng(state, data.seed ?? 0xc0ffee);
    const launch = startMissionImpl || sim.startMission;
    launch({ startLevel: data.startLevel || 1 });
    state.autoFire = false;
    state.touchX = 0;
    state.touchY = 0;
    state.mouseAim = false;
    if (cutStartTick > 0) {
      clearOutbox();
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
      mode: data.mode || 'custom',
      seed: data.seed ?? 0xc0ffee,
      totalTicks: data.totalTicks,
      startTick: cutStartTick,
      endTick: cutEndTick,
      attractMode: attract,
    };
  }

  function stopReplay() {
    active = false;
    attract = false;
    loopReplay = false;
    pauseOnFinish = false;
    onFinishCb = null;
    cutStartTick = 0;
    cutEndTick = 0;
    state.attractMode = false;
    state.padX = 0;
    state.padY = 0;
    state.padBoost = 0;
    state.padBrake = 0;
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
    const data = await res.json();
    if (useCache) replayCache.set(urlPath, data);
    return data;
  }

  async function loadReplayFromUrl(urlPath, opts = {}) {
    const data = await fetchReplayCached(urlPath, false);
    return loadReplay(data, { ...opts, replayUrl: urlPath });
  }

  async function playReplayCut(urlPath, { startTick = 0, endTick = 0, loop = true, attractMode = false } = {}) {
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
      mode: replayData?.mode || null,
      seed: replayData?.seed ?? null,
      cutStartTick,
      cutEndTick,
      ...pStatus,
      expected: replayData?.expected || null,
      actual: finalActual || snapshotActual(),
    };
  }

  function setLoop(enabled) {
    loopReplay = Boolean(enabled);
  }

  return {
    loadReplay,
    loadReplayFromUrl,
    playReplayCut,
    stopReplay,
    setLoop,
    onBeforePhysicsStep,
    getStatus,
    isActive: () => active,
    isAttractMode: () => attract,
  };
}
