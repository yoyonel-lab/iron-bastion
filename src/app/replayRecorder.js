// @ts-check
import { createIbr2Player, createReplayPlayer } from '../core/replay.js';
import {
  IBR2_BYTES_PER_TICK,
  LAST_REPLAY_STORAGE_KEY,
  SIM_COMPAT_VERSION,
  checkSimVersionCompat,
  dequantizeAxis,
  dequantizeUnit,
  generateRunId,
  quantizeAxis,
  quantizeUnit,
  resolveReplayStartLevel,
} from '../core/replayFormat.js';
import { generateRunSeed, installDeterministicRng } from '../core/rng.js';
import { SESSION_EVENT, syncLegacySessionFlags } from '../core/sessionFsm.js';
import { applyCanonicalReplayFrame, createTickInputQueue } from '../core/tickInputQueue.js';
import { verifyTransitionMetaConsistency } from '../core/transitionContract.js';
import {
  resolveRawBankInput,
  resolveRawBrakeInput,
  resolveRawBoostInput,
  resolveRawSteerInput,
} from '../input/steer.js';
import { createCheckpointStore, createChunkedSeeker, createReplaySeekOps } from './replaySeek.js';
import { createLiveEventTracker } from '../core/replayMarkers.js';
import { stampReplaySeasonMeta } from '../core/ibr2SeasonContract.js';
import { getLevel } from '../gameplay/levelLoader.js';
import {
  INITIAL_CAPACITY,
  createReplayPersistenceOps,
  createSoaStore,
  decodeB64Strict,
  decodeReplayBytes,
  decodeSyncOrDecoded,
  packDriverFlags,
} from './replayEncoder.js';

/** Re-exported `localStorage` key for the latest saved IBR2 replay. */
export { LAST_REPLAY_STORAGE_KEY };

/** Fixed 60 Hz simulation step duration (s). */
const FIXED_DT = 1 / 60;
/** Microseconds per millisecond conversion factor for capture perf reporting. */
const US_PER_MS = 1000;
/** Bytes per mebibyte conversion divisor for optional `performance.memory` readout. */
const BYTES_PER_MIB = 1048576;

/**
 * Creates the canonical IBR2 replay recorder and player controller.
 * Captures quantized per-tick player inputs in a zero-GC SoA typed-array store,
 * records sector-entry checkpoints, and delegates persistence and time-sliced seek
 * to `replayEncoder.js` and `replaySeek.js`.
 *
 * @param {Record<string, any>} cfg Simulation, state, loop, session FSM, and persistence callbacks.
 * @returns {Record<string, any>} Replay recorder and playback controller API.
 */
export function createReplayRecorder(cfg) {
  const { state, keys, sim, rawStartMission, scene = null, sessionFsm = null } = cfg;
  const tickInputQueue = cfg.tickInputQueue || createTickInputQueue();
  const getLoopRef = cfg.getLoopRef || (() => null);
  const isExternalReplayActive = cfg.isExternalReplayActive || (() => false);
  const resolveDefaultDebrisMode = cfg.resolveDefaultDebrisMode || (() => 'desktop');
  const flushOutbox = cfg.flushOutbox || (() => {});
  const clearOutbox = cfg.clearOutbox || (() => sim?.outbox?.clear?.());
  const setSilentSeek = cfg.setSilentSeek || (() => {});
  const onCutSeeked = cfg.onCutSeeked || (() => {});

  const store = createSoaStore(cfg.initialCapacity ?? INITIAL_CAPACITY);
  const checkpoints = createCheckpointStore();
  const liveEvents = createLiveEventTracker();
  const seekCfg = {
    state,
    sim,
    scene,
    sessionFsm,
    onBeforeSeek: cfg.onBeforeSeek || null,
    onBeforeSlice: cfg.onBeforeSlice || null,
    setSilentSeek,
  };
  const seeker = createChunkedSeeker(
    Object.assign(seekCfg, { onAudioResync: cfg.onAudioResync || null, onCutSeeked, getLoopRef })
  );
  const _sample = { sxQ: 0, syQ: 0, boostQ: 0, brakeQ: 0, flags: 0 };
  const _commitArgs = { steerX: 0, steerY: 0, bank: 0, boost: 0, brake: 0, state, sim, out: _sample };
  const perf = { ticksMeasured: 0, totalCaptureMs: 0, maxCaptureMs: 0 };
  /** @type {Record<string, any>} */
  const r = { mode: 'idle', tick: 0, totalTargetTicks: 0, seed: 1, startLevel: 1, jumpToBoss: false };
  Object.assign(r, {
    debrisBudgetMode: 'desktop',
    fixedVisualStep: false,
    recordedMeta: {},
    currentRunId: '',
    replayData: null,
  });
  Object.assign(r, {
    replayPrevLock: false,
    lastTrackedLevel: 1,
    driver: null,
    driverIsIbr2: false,
    pauseAtTicks: null,
    pendingPauseTick: null,
  });
  r.afterTickCb = typeof cfg.onAfterTick === 'function' ? cfg.onAfterTick : null;

  const isReplayMode = () => Boolean(r.replayData && (r.mode === 'replay' || r.mode === 'replay_done'));
  const hasLiveRecording = () => store.getLength() > 0 && r.mode !== 'replay' && r.mode !== 'replay_done';
  const maxReplayTicks = () =>
    r.totalTargetTicks > 0 ? Math.min(r.totalTargetTicks, r.replayData.totalTicks) : r.replayData.totalTicks;
  const clearAttractFlag = () => !sessionFsm && syncLegacySessionFlags(state, { attractMode: false });
  const drainSilentSeekTick = () => (cfg.flushSilentBgm ? cfg.flushSilentBgm() : clearOutbox());

  function clearTickInputOverride() {
    const ti = state.tickInput;
    if (ti) ((ti.active = false), (ti.sx = ti.sy = ti.bank = ti.boost = ti.brake = 0));
  }

  function buildMeta(extra = {}) {
    const v = cfg.getVersionInfo?.();
    const gp = typeof cfg.getGpuProfile === 'function' ? String(cfg.getGpuProfile() || '') : '';
    const lvlDef = getLevel(r.startLevel);
    /** @type {Record<string, any>} */
    const m = {
      simVersion: SIM_COMPAT_VERSION,
      buildVersion: v?.version || 'dev',
      commitShort: v?.commitShort || '',
    };
    if (gp) m.gpuProfile = gp;
    if (r.currentRunId) m.runId = r.currentRunId;
    if (lvlDef?.schemaVersion === 2) {
      m.levelSchemaVersion = 2;
      m.levelId = lvlDef.id;
      if (lvlDef.levelHash) m.levelHash = lvlDef.levelHash;
    }
    stampReplaySeasonMeta(m, lvlDef, r.startLevel);
    return Object.assign(m, { recordedAt: new Date().toISOString() }, extra);
  }

  function readAxesIntoCommit() {
    if (r.driverIsIbr2 && state.tickInput?.active) {
      const ti = state.tickInput;
      Object.assign(_commitArgs, {
        steerX: ti.sx,
        steerY: ti.sy,
        bank: ti.bank || 0,
        boost: ti.boost || 0,
        brake: ti.brake || 0,
      });
    } else {
      const steer = resolveRawSteerInput(keys, state);
      const boost = resolveRawBoostInput(keys, state);
      const brake = resolveRawBrakeInput(keys, state);
      Object.assign(_commitArgs, {
        steerX: steer.x,
        steerY: steer.y,
        bank: resolveRawBankInput(keys, state),
        boost,
        brake,
      });
    }
  }

  function recordDriverTick() {
    const beforeRoll = state.rollTimer;
    const beforeBombs = state.bombs;
    const keep = r.driver.applyTick(keys, state, sim);
    const rollDir = state.rollTimer > 0 && beforeRoll <= 0 ? (state.rollDir >= 0 ? 1 : -1) : 0;
    const bombPulse = state.bombs < beforeBombs;
    if (!keep && r.totalTargetTicks === 0) r.totalTargetTicks = r.tick + 1;
    readAxesIntoCommit();
    const sxQ = quantizeAxis(_commitArgs.steerX);
    const syQ = quantizeAxis(_commitArgs.steerY);
    const boostQ = quantizeUnit(_commitArgs.boost);
    const brakeQ = quantizeUnit(_commitArgs.brake);
    const bank = _commitArgs.bank;
    if (state.tickInput) {
      const ti = { active: true, sx: dequantizeAxis(sxQ), sy: dequantizeAxis(syQ), bank };
      Object.assign(state.tickInput, ti, { boost: dequantizeUnit(boostQ), brake: dequantizeUnit(brakeQ) });
    }
    store.push(sxQ, syQ, boostQ, brakeQ, packDriverFlags(state, rollDir, bombPulse, bank));
  }

  /** @type {any} */
  let lastReplayTransitionAudit = null;

  function markReplayDone() {
    r.mode = 'replay_done';
    state.debugClockPaused = true;
    const liveAudit = sim?.getTransitionAudit?.() ?? null;
    if (liveAudit) {
      const metaCheck = verifyTransitionMetaConsistency(liveAudit, r.replayData?.meta?.transitionAudit);
      lastReplayTransitionAudit = { ...liveAudit, metaCheck };
    }
    sessionFsm?.dispatch?.(SESSION_EVENT.REACH_END);
    cfg.onReplayEnded?.();
  }

  function applyReplayTick() {
    if (!r.replayData || r.tick >= r.replayData.totalTicks) return markReplayDone();
    if (keys?.size > 0) keys.clear();
    const d = r.replayData;
    r.replayPrevLock = applyCanonicalReplayFrame(
      d.sx[r.tick],
      d.sy[r.tick],
      d.boost[r.tick],
      d.brake[r.tick],
      d.flags[r.tick],
      state,
      sim,
      r.replayPrevLock
    );
  }

  const CHECKPOINT_CAPTURE_STATES = new Set(['STAGE_INTRO', 'STAGE_WARP', 'CORRIDOR_PLAY', 'BOSS_COMBAT']);

  function maybeCaptureSectorBoundary(completedTicks) {
    const curLvl = state.level || 1;
    if (completedTicks === 0) {
      if (curLvl !== r.startLevel) r.startLevel = curLvl;
      if (state.fsm?.current === 'BOSS_APPROACH') r.jumpToBoss = true;
      r.lastTrackedLevel = curLvl;
      return;
    }
    if (curLvl <= r.lastTrackedLevel) return;
    if (!CHECKPOINT_CAPTURE_STATES.has(state.fsm?.current)) return;
    r.lastTrackedLevel = curLvl;
    if (!sim?.captureSectorCheckpoint || checkpoints.has(curLvl)) return;
    checkpoints.set(
      curLvl,
      sim.captureSectorCheckpoint({
        tick: completedTicks,
        replayPrevLock: r.mode === 'replay' ? r.replayPrevLock : Boolean(state.rmbHeld),
        bgm: cfg.getBgmLogicalSnapshot?.() ?? null,
      })
    );
  }

  function applyRuntimeFlags() {
    r.pendingPauseTick = null;
    tickInputQueue.clear();
    clearTickInputOverride();
    clearAttractFlag();
    state.debrisBudgetMode = r.debrisBudgetMode;
    state.fixedVisualStep = r.fixedVisualStep;
  }

  function resetReplayToTickZero() {
    r.tick = 0;
    r.replayPrevLock = false;
    r.lastTrackedLevel = r.startLevel;
    liveEvents.reset();
    applyRuntimeFlags();
    installDeterministicRng(state, r.seed);
    rawStartMission({ startLevel: r.startLevel, jumpToBoss: r.jumpToBoss });
    state.autoFire = false;
    drainSilentSeekTick();
    scene?.updateMatrixWorld?.(true);
  }

  function restoreCheckpointEntry(entry) {
    const res = sim.restoreSectorCheckpoint(entry.bytes);
    r.tick = res.tick;
    r.replayPrevLock = res.replayPrevLock;
    r.lastTrackedLevel = res.level;
    liveEvents.truncateAfter(res.tick);
    applyRuntimeFlags();
    state.autoFire = false;
    if (res.bgm && cfg.restoreBgmLogicalSnapshot) cfg.restoreBgmLogicalSnapshot(res.bgm, state.simTime);
    scene?.updateMatrixWorld?.(true);
  }

  function stepOneSilentReplayTick() {
    if (!r.replayData || r.tick >= r.replayData.totalTicks) return false;
    applyReplayTick();
    if (r.tick > 0)
      typeof sim.syncActiveBossMatrices === 'function'
        ? sim.syncActiveBossMatrices()
        : scene?.updateMatrixWorld?.(true);
    sim.savePrevState?.();
    sim.stepPhysics(FIXED_DT);
    drainSilentSeekTick();
    liveEvents.observe(r.tick, state);
    maybeCaptureSectorBoundary(++r.tick);
    return r.tick < r.replayData.totalTicks;
  }

  function onTickInput() {
    if (seeker.isSeeking()) return;
    if (r.mode === 'replay') return (maybeCaptureSectorBoundary(r.tick), applyReplayTick());
    if (isExternalReplayActive()) return clearTickInputOverride();
    if (r.mode === 'record') {
      maybeCaptureSectorBoundary(r.tick);
      const t0 = performance.now();
      if (r.driver) recordDriverTick();
      else {
        readAxesIntoCommit();
        tickInputQueue.commitLiveTick(_commitArgs);
        store.push(_sample.sxQ, _sample.syQ, _sample.boostQ, _sample.brakeQ, _sample.flags);
      }
      const dtMs = performance.now() - t0;
      perf.ticksMeasured++;
      perf.totalCaptureMs += dtMs;
      if (dtMs > perf.maxCaptureMs) perf.maxCaptureMs = dtMs;
      return;
    }
    if (state.started && !state.attractMode) (readAxesIntoCommit(), tickInputQueue.commitLiveTick(_commitArgs));
    else clearTickInputOverride();
  }

  function onAfterPhysicsTick() {
    if (seeker.isSeeking() || (r.mode !== 'record' && r.mode !== 'replay')) return;
    const t = r.tick;
    liveEvents.observe(t, state);
    r.afterTickCb?.(t, r.mode);
    r.tick++;
    if (r.pauseAtTicks?.has(t)) ((r.pendingPauseTick = t), (state.debugClockPaused = true));
    if (r.totalTargetTicks > 0 && r.tick >= r.totalTargetTicks) {
      if (r.mode === 'replay') markReplayDone();
      else ((state.debugClockPaused = true), (r.mode = 'record_done'));
    }
  }

  function attachLoop() {
    const loop = getLoopRef?.();
    loop?.setTickInputHandler?.(onTickInput);
    loop?.setAfterPhysicsTick?.(onAfterPhysicsTick);
  }

  function resetCommon(nextMode, clearStore) {
    seeker.cancel();
    checkpoints.clear();
    liveEvents.reset();
    if (clearStore) store.reset();
    perf.ticksMeasured = perf.totalCaptureMs = perf.maxCaptureMs = 0;
    tickInputQueue.clear();
    clearTickInputOverride();
    state.fxTs = undefined;
    Object.assign(r, { mode: nextMode, tick: 0, replayPrevLock: false, pendingPauseTick: null });
  }

  function launchSession(fsmEvent, disableAutoFire) {
    if (sessionFsm) sessionFsm.dispatch(fsmEvent);
    else clearAttractFlag();
    state.debrisBudgetMode = r.debrisBudgetMode;
    state.fixedVisualStep = r.fixedVisualStep;
    state.debugClockPaused = false;
    installDeterministicRng(state, r.seed);
    rawStartMission({ startLevel: r.startLevel, jumpToBoss: r.jumpToBoss });
    if (disableAutoFire) state.autoFire = false;
    flushOutbox();
    attachLoop();
    const { mode, seed, startLevel, jumpToBoss, totalTargetTicks, debrisBudgetMode, fixedVisualStep } = r;
    return { ok: true, mode, seed, startLevel, jumpToBoss, totalTargetTicks, debrisBudgetMode, fixedVisualStep };
  }

  /** @param {boolean | Record<string, any>} [opts] @param {Record<string, any>} [extraMeta] */
  function beginHumanRun(opts = false, extraMeta = {}) {
    const isObj = typeof opts === 'object' && opts !== null;
    const rawLvl = isObj ? opts.startLevel : 1;
    const normLvl =
      Number.isInteger(rawLvl) && rawLvl >= 1 && rawLvl <= 99 && (rawLvl <= 3 || Boolean(getLevel(rawLvl)))
        ? rawLvl
        : 1;
    resetCommon('record', true);
    r.currentRunId = generateRunId();
    Object.assign(r, {
      totalTargetTicks: 0,
      driver: null,
      replayData: null,
      pauseAtTicks: null,
      startLevel: normLvl,
      lastTrackedLevel: normLvl,
    });
    const optObj = isObj ? opts : null;
    Object.assign(r, {
      seed: optObj?.seed !== undefined ? optObj.seed >>> 0 : generateRunSeed(),
      jumpToBoss: Boolean(optObj ? optObj.jumpToBoss : opts),
      debrisBudgetMode: optObj?.debrisBudgetMode || resolveDefaultDebrisMode(),
      fixedVisualStep: Boolean(optObj?.fixedVisualStep ?? false),
      recordedMeta: buildMeta(extraMeta),
    });
    state.debrisBudgetMode = r.debrisBudgetMode;
    state.fixedVisualStep = r.fixedVisualStep;
    state.debugClockPaused = false;
    installDeterministicRng(state, r.seed);
    attachLoop();
    return {
      seed: r.seed,
      startLevel: r.startLevel,
      jumpToBoss: r.jumpToBoss,
      debrisBudgetMode: r.debrisBudgetMode,
    };
  }

  /** @param {Record<string, any>} [opts] */
  function startRecording(opts = {}) {
    resetCommon('record', true);
    const drv = opts.driveFromReplayData || null;
    r.currentRunId = opts.runId || generateRunId();
    r.driverIsIbr2 = Boolean(drv?.format === 'IBR2');
    const resolvedStart = opts.startLevel ?? (drv ? resolveReplayStartLevel(drv, getLevel) : 1);
    r.startLevel = resolvedStart;
    r.lastTrackedLevel = resolvedStart;
    Object.assign(r, {
      replayData: null,
      pauseAtTicks: opts.pauseAtTicks?.length ? new Set(opts.pauseAtTicks) : null,
      driver: drv ? (r.driverIsIbr2 ? createIbr2Player(drv) : createReplayPlayer(drv)) : null,
      seed: (opts.seed ?? drv?.seed ?? generateRunSeed()) >>> 0,
      jumpToBoss: Boolean(opts.jumpToBoss ?? false),
      debrisBudgetMode: opts.debrisBudgetMode ?? resolveDefaultDebrisMode(),
      fixedVisualStep: opts.fixedVisualStep ?? Boolean(drv),
      totalTargetTicks: opts.totalTicks ?? drv?.totalTicks ?? 0,
      recordedMeta: buildMeta(opts.meta),
    });
    return launchSession(SESSION_EVENT.LAUNCH_MISSION, Boolean(drv));
  }

  /** @param {any} payload @param {Record<string, any>} [opts] */
  function startReplay(payload, opts = {}) {
    const decoded = decodeSyncOrDecoded(payload);
    const resolvedStartLevel = resolveReplayStartLevel(decoded, getLevel);
    resetCommon('replay', false);
    checkpoints.importBase64Map(decoded.meta?.sectorCheckpoints, {
      maxTick: decoded.totalTicks,
      minLevel: resolvedStartLevel,
    });
    Object.assign(r, {
      driver: null,
      replayData: decoded,
      pauseAtTicks: opts.pauseAtTicks?.length ? new Set(opts.pauseAtTicks) : null,
      seed: decoded.seed,
      startLevel: resolvedStartLevel,
      lastTrackedLevel: resolvedStartLevel,
      jumpToBoss: decoded.jumpToBoss,
      debrisBudgetMode: opts.debrisBudgetMode ?? decoded.debrisBudgetMode,
      fixedVisualStep: opts.fixedVisualStep ?? decoded.fixedVisualStep,
      totalTargetTicks: opts.totalTicks ?? decoded.totalTicks,
    });
    return launchSession(SESSION_EVENT.START_REPLAY, true);
  }

  async function startReplayFromBytes(bytes, opts = {}) {
    const decoded = await decodeReplayBytes(bytes);
    if (cfg.preloadAudioScores) await cfg.preloadAudioScores();
    return startReplay(decoded, opts);
  }

  const seekOps = { state, sim, checkpoints, seeker, notReadyReason: 'not_replaying', isReady: isReplayMode };
  const { seekToTick, seekToSector } = createReplaySeekOps(
    Object.assign(seekOps, {
      isEnded: () => r.mode === 'replay_done',
      getCurrentTick: () => r.tick,
      getMaxTicks: maxReplayTicks,
      getStartLevel: () => r.startLevel,
      stepOneTick: stepOneSilentReplayTick,
      onReactivate: (clamped, maxTicks) => clamped < maxTicks && ((r.mode = 'replay'), attachLoop()),
      resetToZero: resetReplayToTickZero,
      restoreEntry: restoreCheckpointEntry,
      onAfterTickSeek: (res, maxTicks) => res.ok && r.tick >= maxTicks && markReplayDone(),
    })
  );

  const persist = createReplayPersistenceOps({
    r,
    state,
    sim,
    store,
    checkpoints,
    isReplayMode,
    hasLiveRecording,
    maybeCaptureSectorBoundary,
    getLiveEvents: () => liveEvents.getEvents(),
  });

  async function replayLastRun({ storage = globalThis.localStorage, ...opts } = {}) {
    if (!storage) return { ok: false, reason: 'no_storage' };
    const b64 = storage.getItem(LAST_REPLAY_STORAGE_KEY);
    return b64 ? startReplayFromBytes(decodeB64Strict(b64), opts) : { ok: false, reason: 'empty' };
  }

  async function replayCurrentOrLastRun({ storage = globalThis.localStorage, ...opts } = {}) {
    if (hasLiveRecording()) {
      if (cfg.preloadAudioScores) await cfg.preloadAudioScores();
      return startReplay(persist.exportBinary(), opts);
    }
    return replayLastRun({ storage, ...opts });
  }

  function getStatus() {
    const mem = /** @type {any} */ (globalThis.performance)?.memory;
    const recTicks = store.getLength();
    const simVer = isReplayMode() ? (r.replayData.meta?.simVersion ?? 1) : SIM_COMPAT_VERSION;
    /** @type {Record<string, any>} */
    const out = {
      mode: r.mode,
      runId: r.currentRunId,
      simVersion: simVer,
      simCompat: checkSimVersionCompat(simVer),
      tick: r.tick,
    };
    Object.assign(out, {
      totalTargetTicks: r.totalTargetTicks,
      totalTicks: r.replayData?.totalTicks ?? recTicks,
      seeking: seeker.isSeeking(),
    });
    Object.assign(out, {
      ended: r.mode === 'replay_done',
      checkpoints: checkpoints.list(),
      pendingPauseTick: r.pendingPauseTick,
      seed: r.seed,
    });
    Object.assign(out, {
      startLevel: r.startLevel,
      jumpToBoss: r.jumpToBoss,
      debrisBudgetMode: r.debrisBudgetMode,
      fixedVisualStep: r.fixedVisualStep,
    });
    Object.assign(out, {
      recordedTicks: recTicks,
      bytesRaw: recTicks * IBR2_BYTES_PER_TICK,
      fsm: state.fsm?.current || null,
      level: state.level,
      phase: state.phase,
      score: state.score,
      transitionAudit: sim?.getTransitionAudit?.() ?? null,
      lastReplayTransitionAudit,
    });
    out.perf = {
      ...perf,
      avgCaptureUs:
        perf.ticksMeasured > 0 ? +((perf.totalCaptureMs * US_PER_MS) / perf.ticksMeasured).toFixed(2) : 0,
      heapUsedMb: mem ? +(mem.usedJSHeapSize / BYTES_PER_MIB).toFixed(2) : null,
    };
    return out;
  }

  const api = {
    attachLoop,
    beginHumanRun,
    startRecording,
    startReplay,
    decodeReplayBytes,
    startReplayFromBytes,
    seekToTick,
    seekToSector,
    cancelSeek: () => {
      if (!seeker.isSeeking()) return false;
      seeker.cancel({ keepAlive: true });
      return true;
    },
    ...persist,
    replayLastRun,
    replayCurrentOrLastRun,
    getRecordedTicks: () => (r.mode === 'record' || r.mode === 'record_ended' ? store.getLength() : 0),
    getReplayData: () => r.replayData,
    getLiveEvents: () => liveEvents.getEvents(),
    getLiveEventsVersion: () => liveEvents.getVersion(),
    getStatus,
    getSectorCheckpoints: () => checkpoints.list(),
    isSeeking: () => seeker.isSeeking(),
    pauseRecordingAtMissionEnd: () => {
      if (r.mode === 'record' && !r.driver && !(r.totalTargetTicks > 0)) r.mode = 'record_ended';
    },
    clearRecordedStore: () => store.reset(),
    noteRetrySector: () =>
      (r.mode === 'record' || r.mode === 'record_ended') &&
      ((r.mode = 'record'), tickInputQueue.markRetryAlreadyApplied()),
    resumeFromPause: () => (
      (r.pendingPauseTick = null),
      (state.debugClockPaused = false),
      cfg.onAudioResync?.(state.simTime),
      getLoopRef?.()?.flushResumeClock?.()
    ),
    stop: () => {
      seeker.cancel();
      checkpoints.clear();
      liveEvents.reset();
      Object.assign(r, {
        mode: 'idle',
        driver: null,
        replayData: null,
        replayPrevLock: false,
        pauseAtTicks: null,
        pendingPauseTick: null,
      });
      state.debugClockPaused = state.fixedVisualStep = false;
      state.debrisBudgetMode = null;
      tickInputQueue.clear();
      clearTickInputOverride();
      cfg.onAudioResync?.(state.simTime);
    },
    setAfterTickCallback: (/** @type {((tick: number, mode: string) => void) | null} */ fn) =>
      (r.afterTickCb = typeof fn === 'function' ? fn : null),
    isRecording: () => r.mode === 'record',
    isReplaying: () => r.mode === 'replay',
    getTickInputQueue: () => tickInputQueue,
  };
  return api;
}
