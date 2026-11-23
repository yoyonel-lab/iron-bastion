import { REPLAY_SCHEMA, createReplayPlayer } from '../core/replay.js';
import { clearDeterministicRng, installDeterministicRng } from '../core/rng.js';

const SAFE_REPLAY_PATH = /^[a-zA-Z0-9_./-]+\.json$/;

export function isSafeReplayPath(urlPath) {
  if (typeof urlPath !== 'string' || urlPath.length === 0) return false;
  if (urlPath.includes('..') || urlPath.startsWith('/') || urlPath.includes('://')) return false;
  return SAFE_REPLAY_PATH.test(urlPath);
}

/**
 * Ingame programmatic replay controller coordinating deterministic PRNG seeding,
 * 60Hz tick-locked input injection, scene world-matrix sync, and live parity reporting.
 * Zero overhead when inactive (`loop.setBeforePhysicsStep(null)`).
 */
export function createReplayController({
  state,
  keys,
  sim,
  startMissionImpl = null,
  scene = null,
  flushOutbox = () => {},
  setBeforePhysicsStep = () => {},
  onReplayChange = () => {},
  fetchImpl = typeof fetch === 'function' ? (...a) => fetch(...a) : null,
}) {
  let player = null;
  let replayData = null;
  let currentReplayUrl = null;
  let active = false;
  let attract = false;
  let loopReplay = false;
  let pendingSnapshot = false;
  let finalActual = null;
  let syncedTicks = 0;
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

  function onBeforePhysicsStep() {
    if (pendingSnapshot) {
      finalActual = snapshotActual();
      pendingSnapshot = false;
      active = false;
      setBeforePhysicsStep(null);
      restoreAutoFire();
      return;
    }
    if (!active || !player) return;
    if (syncedTicks > 0 && scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
    const keepGoing = player.applyTick(keys, state, sim);
    syncedTicks++;
    if (!keepGoing) {
      if (loopReplay && replayData) {
        loadReplay(replayData, { attractMode: attract, loop: true });
        return;
      }
      active = false;
      pendingSnapshot = true;
      restoreAutoFire();
    }
  }

  function loadReplay(data, { attractMode = false, loop = false, replayUrl = null } = {}) {
    if (!data || data.schema !== REPLAY_SCHEMA || !Array.isArray(data.events) || data.events.length === 0) {
      throw new Error('Invalid iron-bastion replay payload');
    }
    if (savedAutoFire === null) savedAutoFire = Boolean(state.autoFire);
    replayData = data;
    currentReplayUrl = replayUrl ?? (data.mode ? `replays/${data.mode}.replay.json` : null);
    player = createReplayPlayer(data);
    syncedTicks = 0;
    attract = Boolean(attractMode);
    loopReplay = Boolean(loop);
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
    flushOutbox();
    if (scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
    active = true;
    setBeforePhysicsStep(onBeforePhysicsStep);
    onReplayChange({ active: true, replayUrl: currentReplayUrl, attractMode: attract });
    return {
      ok: true,
      mode: data.mode || 'custom',
      seed: data.seed ?? 0xc0ffee,
      totalTicks: data.totalTicks,
      attractMode: attract,
    };
  }

  function stopReplay() {
    active = false;
    attract = false;
    loopReplay = false;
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

  async function loadReplayFromUrl(urlPath, opts = {}) {
    if (!isSafeReplayPath(urlPath)) throw new Error(`Unsafe replay path: ${urlPath}`);
    if (!fetchImpl) throw new Error('Fetch unavailable in current environment');
    const res = await fetchImpl(urlPath, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Failed to fetch replay ${urlPath} (HTTP ${res.status})`);
    const data = await res.json();
    return loadReplay(data, { ...opts, replayUrl: urlPath });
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
      ...pStatus,
      expected: replayData?.expected || null,
      actual: finalActual || snapshotActual(),
    };
  }

  return {
    loadReplay,
    loadReplayFromUrl,
    stopReplay,
    onBeforePhysicsStep,
    getStatus,
    isActive: () => active,
    isAttractMode: () => attract,
  };
}
