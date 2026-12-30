// @ts-check
import { createIbr2Player } from '../core/replay.js';
import {
  IBR2_MAX_SECTOR_ID,
  IBR2_MAX_TICKS,
  checkSimVersionCompat,
  decodeReplayBinary,
  decompressReplayBinary,
  resolveReplayLevelId,
  resolveReplayStartLevel,
} from '../core/replayFormat.js';
import { getLevel } from '../gameplay/levelLoader.js';
import { clearDeterministicRng, installDeterministicRng } from '../core/rng.js';
import { SESSION_EVENT, syncLegacySessionFlags } from '../core/sessionFsm.js';
import { createCheckpointStore, createChunkedSeeker, createReplaySeekOps } from './replaySeek.js';

const SAFE_REPLAY_PATH = /^[a-zA-Z0-9][a-zA-Z0-9_./-]*\.ibr2$/;
/** Maximum allowed relative replay path length (chars). */
const MAX_REPLAY_PATH_LEN = 256;
/** Fixed 60 Hz simulation step duration (s). */
const FIXED_DT = 1 / 60;
/** Fallback PRNG seed when a replay payload omits `seed`. */
const DEFAULT_REPLAY_SEED = 0xc0ffee;

/**
 * Validates that a replay URL/path is a safe relative `.ibr2` asset path without
 * directory traversal (`..`), protocol schemes (`://`), or double slashes (`//`).
 *
 * @param {any} p Candidate replay path.
 * @returns {boolean} `true` if `p` is a safe relative `.ibr2` path.
 */
export const isSafeReplayPath = (p) =>
  typeof p === 'string' &&
  p.length > 0 &&
  p.length <= MAX_REPLAY_PATH_LEN &&
  !p.includes('..') &&
  !p.includes('//') &&
  !p.includes('://') &&
  SAFE_REPLAY_PATH.test(p);

function resolveIbr2Payload(payload) {
  if (!payload) throw new Error('Invalid iron-bastion IBR2 replay payload');
  const d = payload instanceof ArrayBuffer || ArrayBuffer.isView(payload) ? decodeReplayBinary(payload) : payload;
  if (d.format !== 'IBR2' || !d.sx || !d.sy || !d.boost || !d.brake || !d.flags)
    throw new Error('Invalid iron-bastion IBR2 replay payload');
  if (!Number.isInteger(d.totalTicks) || d.totalTicks < 0 || d.totalTicks > IBR2_MAX_TICKS)
    throw new Error(`Invalid replay totalTicks: ${d.totalTicks}`);
  const isV2 = d.meta?.levelSchemaVersion === 2;
  const lvl = isV2 ? resolveReplayLevelId(d) : (d.startLevel ?? 1);
  if (!Number.isInteger(lvl) || lvl < 1 || lvl > (isV2 || Boolean(getLevel(lvl)) ? 99 : IBR2_MAX_SECTOR_ID))
    throw new Error(`Invalid replay startLevel: ${lvl}`);
  return d;
}

/**
 * Creates the IBR2 replay playback controller driving attract-mode demos, benchmark cuts,
 * URL replays, cloud replay handoff, and checkpointed time-sliced seeking.
 *
 * @param {Record<string, any>} cfg Simulation, state, scene, session FSM, and audio/loop callbacks.
 * @returns {Record<string, any>} Replay playback controller API.
 */
export function createReplayController(cfg) {
  const noop = () => {};
  const {
    state,
    keys,
    sim,
    startMissionImpl = null,
    scene = null,
    sessionFsm = null,
    onBeforeSeek = null,
    onReplayEnded = null,
    flushOutbox = noop,
    flushSilentBgm = null,
    clearOutbox = () => sim?.outbox?.clear?.(),
    preloadAudioScores = null,
    setSilentSeek = noop,
    onAudioResync = noop,
    getBgmLogicalSnapshot = null,
    restoreBgmLogicalSnapshot = null,
    onCutSeeked = noop,
    getLoopRef = () => null,
    setBeforePhysicsStep = noop,
    onReplayChange = noop,
    ensureLevelRegistered = null,
  } = cfg;
  const fetchImpl =
    cfg.fetchImpl ??
    (typeof fetch === 'function' ? (/** @type {[RequestInfo | URL, RequestInit?]} */ ...a) => fetch(...a) : null);

  /** @type {Map<string, any>} */
  const replayCache = new Map();
  const checkpoints = createCheckpointStore();
  const seeker = createChunkedSeeker({
    state,
    sim,
    scene,
    sessionFsm,
    onBeforeSeek,
    onBeforeSlice: cfg.onBeforeSlice || null,
    setSilentSeek,
    onAudioResync,
    onCutSeeked,
    getLoopRef,
  });
  /** @type {Record<string, any>} */
  const c = {
    player: null,
    replayData: null,
    url: null,
    active: false,
    attract: false,
    loopReplay: false,
    cutStart: 0,
    cutEnd: 0,
    pendingSnap: false,
    finalActual: null,
    syncedTicks: 0,
    lastLvl: 1,
    savedAutoFire: null,
  };

  const snapshotActual = () => ({
    score: state.score,
    shield: Math.round(state.shield),
    fsm: state.fsm?.current || null,
    level: state.level,
    ...(state.runStats || {}),
  });
  const restoreAutoFire = () => {
    if (c.savedAutoFire !== null) {
      state.autoFire = c.savedAutoFire;
      c.savedAutoFire = null;
    }
  };
  const drainSilent = () => (flushSilentBgm ? flushSilentBgm() : clearOutbox());
  const syncMatrices = () =>
    typeof sim.syncActiveBossMatrices === 'function'
      ? sim.syncActiveBossMatrices()
      : scene?.updateMatrixWorld?.(true);
  const clearOverrides = () => {
    state.autoFire = state.mouseAim = false;
    state.touchX = state.touchY = 0;
    if (state.tickInput) state.tickInput.active = false;
  };

  function maybeCaptureSectorBoundary(completedTicks) {
    const curLvl = state.level || 1;
    if (curLvl <= c.lastLvl) return;
    c.lastLvl = curLvl;
    if (!sim.captureSectorCheckpoint || checkpoints.has(curLvl)) return;
    checkpoints.set(
      curLvl,
      sim.captureSectorCheckpoint({
        tick: completedTicks,
        replayPrevLock: c.player?.getPrevLock?.() ?? false,
        bgm: getBgmLogicalSnapshot?.() ?? null,
      })
    );
  }

  function resetToTickZero() {
    const startLvl = c.startLevel || c.replayData.startLevel || 1;
    c.player.reset();
    Object.assign(c, {
      syncedTicks: 0,
      lastLvl: startLvl,
      pendingSnap: false,
      finalActual: null,
    });
    installDeterministicRng(state, c.replayData.seed ?? DEFAULT_REPLAY_SEED);
    (startMissionImpl || sim.startMission)({ startLevel: startLvl });
    clearOverrides();
    drainSilent();
    scene?.updateMatrixWorld?.(true);
  }

  function restoreCheckpointEntry(entry) {
    const res = sim.restoreSectorCheckpoint(entry.bytes);
    c.player.seekCursor(res.tick, res.replayPrevLock);
    Object.assign(c, { syncedTicks: res.tick, lastLvl: res.level, pendingSnap: false, finalActual: null });
    clearOverrides();
    if (res.bgm && restoreBgmLogicalSnapshot) restoreBgmLogicalSnapshot(res.bgm, state.simTime);
    scene?.updateMatrixWorld?.(true);
  }

  function stepOneSilentTick() {
    const ok = c.player.applyTick(keys, state, sim);
    if (c.syncedTicks > 0) syncMatrices();
    c.syncedTicks++;
    sim.savePrevState?.();
    sim.stepPhysics(FIXED_DT);
    drainSilent();
    maybeCaptureSectorBoundary(c.player.getStatus().tick);
    return ok;
  }

  function handleBoundary() {
    if (c.loopReplay && c.replayData) {
      return loadReplay(c.replayData, {
        attractMode: c.attract,
        loop: true,
        replayUrl: c.url,
        startTick: c.cutStart,
        endTick: c.cutEnd,
      });
    }
    c.active = false;
    c.pendingSnap = true;
    restoreAutoFire();
  }

  function onBeforePhysicsStep() {
    if (seeker.isSeeking()) return;
    if (c.pendingSnap) {
      c.finalActual = snapshotActual();
      c.pendingSnap = c.active = false;
      setBeforePhysicsStep(null);
      restoreAutoFire();
      if (!c.attract) {
        sessionFsm?.dispatch?.(SESSION_EVENT.REACH_END);
        onReplayEnded?.();
      }
      return;
    }
    if (!c.active || !c.player) return;
    maybeCaptureSectorBoundary(c.player.getStatus().tick);
    if (c.cutEnd > 0 && c.player.getStatus().tick >= c.cutEnd) return handleBoundary();
    if (c.syncedTicks > 0) syncMatrices();
    const keep = c.player.applyTick(keys, state, sim);
    c.syncedTicks++;
    if (!keep) handleBoundary();
  }

  const { seekToTick, seekToSector } = createReplaySeekOps({
    state,
    sim,
    checkpoints,
    seeker,
    notReadyReason: 'not_loaded',
    isReady: () => Boolean(c.replayData && c.player),
    isEnded: () => !c.active,
    getCurrentTick: () => c.player?.getStatus?.().tick ?? 0,
    getMaxTicks: () => c.replayData.totalTicks,
    getStartLevel: () => c.startLevel || c.replayData.startLevel || 1,
    stepOneTick: stepOneSilentTick,
    resetToZero: resetToTickZero,
    restoreEntry: restoreCheckpointEntry,
    onReactivate: (clamped, maxTicks) => {
      if (clamped < maxTicks) {
        c.active = true;
        c.pendingSnap = false;
        c.finalActual = null;
        setBeforePhysicsStep(onBeforePhysicsStep);
      }
    },
  });

  function fastForwardSilent(targetTick) {
    if (!c.player || targetTick <= 0) return;
    const limit = Math.min(targetTick | 0, c.replayData?.totalTicks || targetTick);
    setSilentSeek(true);
    try {
      for (let i = 0; i < limit; i++) if (!stepOneSilentTick()) break;
    } finally {
      setSilentSeek(false);
    }
    sim.savePrevState?.();
    scene?.updateMatrixWorld?.(true);
    onAudioResync(state.simTime);
    onCutSeeked();
  }

  function loadReplay(
    payload,
    { attractMode = false, loop = false, replayUrl = null, startTick = 0, endTick = 0 } = {}
  ) {
    const data = resolveIbr2Payload(payload);
    const resolvedStart = resolveReplayStartLevel(data, getLevel);
    if (c.savedAutoFire === null) c.savedAutoFire = Boolean(state.autoFire);
    seeker.cancel();
    if (c.replayData !== data) {
      checkpoints.clear();
      checkpoints.importBase64Map(data.meta?.sectorCheckpoints, {
        maxTick: data.totalTicks,
        minLevel: resolvedStart,
      });
    }
    const mode = data.meta?.mode || data.mode || null;
    const cutStart = Math.max(0, startTick | 0);
    Object.assign(c, {
      replayData: data,
      url: replayUrl ?? (mode ? `replays/${mode}.ibr2` : null),
      player: createIbr2Player(data),
      syncedTicks: 0,
      startLevel: resolvedStart,
      lastLvl: resolvedStart,
      attract: Boolean(attractMode),
      loopReplay: Boolean(loop),
      cutStart,
      cutEnd: endTick > cutStart ? endTick | 0 : 0,
      pendingSnap: false,
      finalActual: null,
    });
    if (sessionFsm) sessionFsm.dispatch(c.attract ? SESSION_EVENT.START_ATTRACT : SESSION_EVENT.START_REPLAY);
    else syncLegacySessionFlags(state, { attractMode: c.attract });
    state.fxTs = undefined;
    installDeterministicRng(state, data.seed ?? DEFAULT_REPLAY_SEED);
    (startMissionImpl || sim.startMission)({ startLevel: resolvedStart });
    clearOverrides();
    if (cutStart > 0) {
      setSilentSeek(true);
      drainSilent();
      setSilentSeek(false);
      scene?.updateMatrixWorld?.(true);
      fastForwardSilent(cutStart);
    } else {
      flushOutbox();
      scene?.updateMatrixWorld?.(true);
    }
    c.active = true;
    setBeforePhysicsStep(onBeforePhysicsStep);
    onReplayChange({ active: true, replayUrl: c.url, attractMode: c.attract });
    return {
      ok: true,
      mode: mode || 'custom',
      seed: data.seed ?? DEFAULT_REPLAY_SEED,
      totalTicks: data.totalTicks,
      startTick: c.cutStart,
      endTick: c.cutEnd,
      attractMode: c.attract,
    };
  }

  function stopReplay({ preserveSession = false } = {}) {
    const wasAttract = c.attract;
    seeker.cancel();
    checkpoints.clear();
    Object.assign(c, {
      active: false,
      attract: false,
      loopReplay: false,
      cutStart: 0,
      cutEnd: 0,
      pendingSnap: false,
      finalActual: null,
      player: null,
      url: null,
      syncedTicks: 0,
    });
    if (sessionFsm) {
      if (!preserveSession) {
        if (wasAttract) sessionFsm.dispatch(SESSION_EVENT.STOP_ATTRACT);
        else if (sessionFsm.isReplaySession()) sessionFsm.dispatch(SESSION_EVENT.EXIT_REPLAY);
      }
    } else syncLegacySessionFlags(state, { attractMode: false });
    state.padX = state.padY = state.padBoost = state.padBrake = state.fireHoldTime = state.rmbHoldTime = 0;
    state.fireHeld = state.rmbHeld = false;
    const ti = state.tickInput;
    if (ti) ((ti.active = false), (ti.sx = ti.sy = ti.bank = ti.boost = ti.brake = 0));
    keys?.clear?.();
    setBeforePhysicsStep(null);
    clearDeterministicRng(state);
    restoreAutoFire();
    onReplayChange({ active: false, replayUrl: null, attractMode: false });
  }

  async function fetchCached(urlPath, useCache) {
    if (!isSafeReplayPath(urlPath)) throw new Error(`Unsafe replay path: ${urlPath}`);
    if (useCache && replayCache.has(urlPath)) return replayCache.get(urlPath);
    if (!fetchImpl) throw new Error('Fetch unavailable in current environment');
    const res = await fetchImpl(urlPath, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Failed to fetch replay ${urlPath} (HTTP ${res.status})`);
    const data = await decompressReplayBinary(await res.arrayBuffer());
    if (useCache) replayCache.set(urlPath, data);
    return data;
  }

  /**
   * @param {string} cloudId
   * @param {{ replayCloud?: any, replayRecorder?: any, scope?: string, fixedVisualStep?: boolean, bytesOverride?: any, decodedOverride?: any, headerSimVer?: number | null }} [opts]
   */
  async function loadCloudReplay(
    cloudId,
    {
      replayCloud,
      replayRecorder,
      scope = 'player',
      fixedVisualStep = false,
      bytesOverride = null,
      decodedOverride = null,
      headerSimVer: initSimVer = null,
    } = {}
  ) {
    if (!replayRecorder) return { ok: false, error: 'missing_recorder' };
    let bytes = bytesOverride;
    let headerSimVer = initSimVer;
    if (!bytes && !decodedOverride) {
      if (!replayCloud?.downloadReplay) return { ok: false, error: 'missing_cloud_client' };
      const dl = await replayCloud.downloadReplay(cloudId, { scope });
      if (!dl?.ok || !dl.bytes) return dl || { ok: false, error: 'download_failed' };
      bytes = dl.bytes;
      headerSimVer = dl.simVersion;
    }
    const decoded =
      decodedOverride ??
      (replayRecorder.decodeReplayBytes ? await replayRecorder.decodeReplayBytes(bytes) : bytes);
    if (decoded?.meta && headerSimVer && !decoded.meta.simVersion) decoded.meta.simVersion = headerSimVer;
    const lvlId = resolveReplayLevelId(decoded);
    if (lvlId && ensureLevelRegistered) await ensureLevelRegistered(lvlId);
    if (c.active) stopReplay({ preserveSession: true });
    const started = await replayRecorder.startReplayFromBytes(decoded, { fixedVisualStep });
    return {
      ...started,
      cloudId,
      simCompat: checkSimVersionCompat(decoded?.meta?.simVersion ?? headerSimVer ?? 1),
      decoded,
    };
  }

  function getStatus() {
    const pSt = c.player ? c.player.getStatus() : { tick: 0, totalTicks: 0, done: true, progress: 0 };
    const d = c.replayData;
    return {
      active: c.active,
      attractMode: c.attract,
      loaded: Boolean(d),
      replayUrl: c.url,
      mode: d?.meta?.mode || d?.mode || null,
      seed: d?.seed ?? null,
      cutStartTick: c.cutStart,
      cutEndTick: c.cutEnd,
      seeking: seeker.isSeeking(),
      ended: Boolean(d && !c.active && (pSt.done || c.pendingSnap || c.finalActual !== null)),
      checkpoints: checkpoints.list(),
      startLevel: c.startLevel || d?.startLevel || 1,
      stopAfterLevel: d?.meta?.stopAfterLevel || d?.stopAfterLevel || null,
      ...pSt,
      expected: d?.meta?.expected || d?.expected || null,
      actual: c.finalActual || snapshotActual(),
      simCompat: d ? checkSimVersionCompat(d.meta?.simVersion ?? 1) : null,
    };
  }

  const loadFromUrl = async (/** @type {string} */ u, useCache, opts) => {
    if (preloadAudioScores) await preloadAudioScores();
    const data = await fetchCached(u, useCache);
    const lvlId = resolveReplayLevelId(data);
    if (lvlId && ensureLevelRegistered) await ensureLevelRegistered(lvlId);
    return loadReplay(data, { ...opts, replayUrl: u });
  };

  return {
    loadReplay,
    loadReplayFromUrl: (/** @type {string} */ u, o = {}) => loadFromUrl(u, false, o),
    loadCloudReplay,
    playReplayCut: (
      /** @type {string} */ u,
      { startTick = 0, endTick = 0, loop = true, attractMode = false } = {}
    ) => loadFromUrl(u, true, { startTick, endTick, loop, attractMode }),
    seekToTick,
    seekToSector,
    cancelSeek: () => (seeker.isSeeking() ? (seeker.cancel({ keepAlive: true }), true) : false),
    getSectorCheckpoints: () => checkpoints.list(),
    isSeeking: () => seeker.isSeeking(),
    stopReplay,
    onBeforePhysicsStep,
    getStatus,
    getReplayData: () => c.replayData,
    isActive: () => c.active,
    isAttractMode: () => c.attract,
  };
}
