import { createIbr2Player, createReplayPlayer } from '../core/replay.js';
import {
  IBR2_BYTES_PER_TICK,
  IBR2_MAX_IMPORT_BYTES,
  LAST_REPLAY_STORAGE_KEY,
  LIVE_FLAG,
  SIM_COMPAT_VERSION,
  base64ToBytes,
  bytesToBase64,
  checkSimVersionCompat,
  compressReplayBinary,
  decodeReplayBinary,
  decompressReplayBinary,
  dequantizeAxis,
  dequantizeUnit,
  encodeReplayBinary,
  generateRunId,
  hasSavedLocalReplay,
  quantizeAxis,
  quantizeUnit,
} from '../core/replayFormat.js';
import { generateRunSeed, installDeterministicRng } from '../core/rng.js';
import { SESSION_EVENT, syncLegacySessionFlags } from '../core/sessionFsm.js';
import { applyCanonicalReplayFrame, createTickInputQueue } from '../core/tickInputQueue.js';
import { summarizeTransitionAuditForMeta, verifyTransitionMetaConsistency } from '../core/transitionContract.js';
import {
  resolveRawBankInput,
  resolveRawBrakeInput,
  resolveRawBoostInput,
  resolveRawSteerInput,
} from '../input/steer.js';
import { createCheckpointStore, createChunkedSeeker, createReplaySeekOps } from './replaySeek.js';

export { LAST_REPLAY_STORAGE_KEY };

const FIXED_DT = 1 / 60;
const INITIAL_CAPACITY = 7200;

function decodeB64Strict(b64) {
  const bytes = base64ToBytes(b64, IBR2_MAX_IMPORT_BYTES);
  if (!bytes) throw new Error('Stored IBR2 base64 payload missing or exceeds safety limit');
  return bytes;
}

function createSoaStore(initialCap = INITIAL_CAPACITY) {
  let cap = Math.max(64, initialCap | 0);
  let len = 0;
  let sx = new Int16Array(cap);
  let sy = new Int16Array(cap);
  let boost = new Uint8Array(cap);
  let brake = new Uint8Array(cap);
  let flags = new Uint16Array(cap);
  const grow = (a, C) => {
    const n = new C(cap);
    n.set(a);
    return n;
  };
  return {
    push(vx, vy, vb, vbr, vf) {
      if (len >= cap) {
        cap *= 2;
        sx = grow(sx, Int16Array);
        sy = grow(sy, Int16Array);
        boost = grow(boost, Uint8Array);
        brake = grow(brake, Uint8Array);
        flags = grow(flags, Uint16Array);
      }
      sx[len] = vx;
      sy[len] = vy;
      boost[len] = vb;
      brake[len] = vbr;
      flags[len] = vf;
      len++;
    },
    reset: () => (len = 0),
    getLength: () => len,
    getCapacity: () => cap,
    snapshotViews: () => ({
      totalTicks: len,
      sx: sx.subarray(0, len),
      sy: sy.subarray(0, len),
      boost: boost.subarray(0, len),
      brake: brake.subarray(0, len),
      flags: flags.subarray(0, len),
    }),
  };
}

function decodeSyncOrDecoded(payload) {
  if (!payload) throw new Error('Missing replay payload');
  if (payload.format === 'IBR2' && payload.sx && payload.sy && payload.flags) return payload;
  if (payload instanceof ArrayBuffer || ArrayBuffer.isView(payload)) return decodeReplayBinary(payload);
  throw new Error('Unsupported replay payload (expected IBR2 decoded object or binary buffer)');
}

function buildLocalSummary(payload) {
  if (!payload || (payload.totalTicks ?? 0) <= 0) return null;
  const meta = payload.meta || {};
  const totalTicks = payload.totalTicks || 0;
  const runId = typeof meta.runId === 'string' ? meta.runId : '';
  const base = {
    id: runId || 'local:last',
    run_id: runId,
    local: true,
    seed: payload.seed || 0,
    sector_id: payload.startLevel || 1,
  };
  const stats = {
    total_ticks: totalTicks,
    duration_ms: Math.round((totalTicks * 1000) / (payload.tickHz || 60)),
    score: Number(meta.finalScore) || 0,
  };
  const ver = { outcome: String(meta.endFsm || 'LOCAL').toUpperCase(), sim_version: Number(meta.simVersion) || 1 };
  return Object.assign(base, stats, ver, {
    app_version: String(meta.buildVersion || ''),
    git_sha: String(meta.commitShort || ''),
    created_at: meta.recordedAt || '',
  });
}

function packDriverFlags(state, rollDir, bombPulse, bank) {
  let f = 0;
  if (state.fireHeld) f |= LIVE_FLAG.FIRE;
  if (state.rmbHeld) f |= LIVE_FLAG.LOCK;
  if (state.autoFire) f |= LIVE_FLAG.AUTO_FIRE;
  if (rollDir > 0) f |= LIVE_FLAG.ROLL_L;
  else if (rollDir < 0) f |= LIVE_FLAG.ROLL_R;
  if (bombPulse) f |= LIVE_FLAG.BOMB;
  if (bank > 0) f |= LIVE_FLAG.BANK_L;
  else if (bank < 0) f |= LIVE_FLAG.BANK_R;
  return f;
}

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
  const seekCfg = { state, sim, scene, sessionFsm, onBeforeSeek: cfg.onBeforeSeek || null, setSilentSeek };
  const seeker = createChunkedSeeker(
    Object.assign(seekCfg, { onAudioResync: cfg.onAudioResync || null, onCutSeeked, getLoopRef })
  );
  const _sample = { sxQ: 0, syQ: 0, boostQ: 0, brakeQ: 0, flags: 0 };
  const _commitArgs = { steerX: 0, steerY: 0, bank: 0, boost: 0, brake: 0, state, sim, out: _sample };
  const perf = { ticksMeasured: 0, totalCaptureMs: 0, maxCaptureMs: 0 };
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
    const m = {
      simVersion: SIM_COMPAT_VERSION,
      buildVersion: v?.version || 'dev',
      commitShort: v?.commitShort || '',
    };
    if (gp) m.gpuProfile = gp;
    if (r.currentRunId) m.runId = r.currentRunId;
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
    applyRuntimeFlags();
    state.autoFire = false;
    if (res.bgm && cfg.restoreBgmLogicalSnapshot) cfg.restoreBgmLogicalSnapshot(res.bgm, state.simTime);
    scene?.updateMatrixWorld?.(true);
  }

  function stepOneSilentReplayTick() {
    if (!r.replayData || r.tick >= r.replayData.totalTicks) return false;
    if (r.tick > 0)
      typeof sim.syncActiveBossMatrices === 'function'
        ? sim.syncActiveBossMatrices()
        : scene?.updateMatrixWorld?.(true);
    applyReplayTick();
    sim.savePrevState?.();
    sim.stepPhysics(FIXED_DT);
    drainSilentSeekTick();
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
    if (clearStore) store.reset();
    perf.ticksMeasured = perf.totalCaptureMs = perf.maxCaptureMs = 0;
    tickInputQueue.clear();
    clearTickInputOverride();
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

  function beginHumanRun(opts = false, extraMeta = {}) {
    const isObj = typeof opts === 'object' && opts !== null;
    const normLvl = isObj && (opts.startLevel === 2 || opts.startLevel === 3) ? opts.startLevel : 1;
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
    Object.assign(r, {
      seed: opts?.seed !== undefined ? opts.seed >>> 0 : generateRunSeed(),
      jumpToBoss: Boolean(isObj ? opts.jumpToBoss : opts),
      debrisBudgetMode: opts?.debrisBudgetMode || resolveDefaultDebrisMode(),
      fixedVisualStep: Boolean(opts?.fixedVisualStep ?? false),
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

  function startRecording(opts = {}) {
    resetCommon('record', true);
    const drv = opts.driveFromReplayData || null;
    r.currentRunId = opts.runId || generateRunId();
    r.driverIsIbr2 = Boolean(drv?.format === 'IBR2');
    Object.assign(r, {
      replayData: null,
      pauseAtTicks: opts.pauseAtTicks?.length ? new Set(opts.pauseAtTicks) : null,
      driver: drv ? (r.driverIsIbr2 ? createIbr2Player(drv) : createReplayPlayer(drv)) : null,
      seed: (opts.seed ?? drv?.seed ?? generateRunSeed()) >>> 0,
      startLevel: opts.startLevel ?? drv?.startLevel ?? 1,
      jumpToBoss: Boolean(opts.jumpToBoss ?? false),
      debrisBudgetMode: opts.debrisBudgetMode ?? resolveDefaultDebrisMode(),
      fixedVisualStep: opts.fixedVisualStep ?? Boolean(drv),
      totalTargetTicks: opts.totalTicks ?? drv?.totalTicks ?? 0,
      recordedMeta: buildMeta(opts.meta),
    });
    r.lastTrackedLevel = r.startLevel;
    return launchSession(SESSION_EVENT.LAUNCH_MISSION, Boolean(drv));
  }

  function startReplay(payload, opts = {}) {
    const decoded = decodeSyncOrDecoded(payload);
    resetCommon('replay', false);
    checkpoints.importBase64Map(decoded.meta?.sectorCheckpoints, {
      maxTick: decoded.totalTicks,
      minLevel: decoded.startLevel,
    });
    Object.assign(r, {
      driver: null,
      replayData: decoded,
      pauseAtTicks: opts.pauseAtTicks?.length ? new Set(opts.pauseAtTicks) : null,
      seed: decoded.seed,
      startLevel: decoded.startLevel,
      lastTrackedLevel: decoded.startLevel,
      jumpToBoss: decoded.jumpToBoss,
      debrisBudgetMode: opts.debrisBudgetMode ?? decoded.debrisBudgetMode,
      fixedVisualStep: opts.fixedVisualStep ?? decoded.fixedVisualStep,
      totalTargetTicks: opts.totalTicks ?? decoded.totalTicks,
    });
    return launchSession(SESSION_EVENT.START_REPLAY, true);
  }

  const decodeReplayBytes = async (bytes) =>
    bytes?.format === 'IBR2' && bytes.sx && bytes.sy && bytes.flags ? bytes : decompressReplayBinary(bytes);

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

  function exportRecording() {
    if (r.mode === 'record') maybeCaptureSectorBoundary(r.tick);
    const scp = checkpoints.exportBase64Map();
    const transitionAudit = summarizeTransitionAuditForMeta(sim?.getTransitionAudit?.() ?? null);
    const meta = {
      ...r.recordedMeta,
      simVersion: r.recordedMeta.simVersion ?? SIM_COMPAT_VERSION,
      finalScore: state.score,
      endFsm: state.fsm?.current || null,
    };
    if (r.currentRunId) meta.runId = r.currentRunId;
    if (transitionAudit) meta.transitionAudit = transitionAudit;
    if (scp) meta.sectorCheckpoints = scp;
    return {
      format: 'IBR2',
      seed: r.seed,
      startLevel: r.startLevel,
      jumpToBoss: r.jumpToBoss,
      debrisBudgetMode: r.debrisBudgetMode,
      fixedVisualStep: r.fixedVisualStep,
      tickHz: 60,
      meta,
      ...store.snapshotViews(),
    };
  }

  const snapshotRecordingCopy = () => {
    const rec = exportRecording();
    return {
      ...rec,
      meta: { ...rec.meta },
      sx: rec.sx.slice(),
      sy: rec.sy.slice(),
      boost: rec.boost.slice(),
      brake: rec.brake.slice(),
      flags: rec.flags.slice(),
    };
  };
  const exportCurrentPayload = () => {
    if (!isReplayMode()) return exportRecording();
    const scp = checkpoints.exportBase64Map();
    return { ...r.replayData, meta: { ...(r.replayData.meta || {}), ...(scp ? { sectorCheckpoints: scp } : {}) } };
  };
  const exportBinary = () => encodeReplayBinary(exportCurrentPayload());
  const exportCompressed = () => compressReplayBinary(exportCurrentPayload());

  function writeStorageBytes(storage, bytes) {
    try {
      storage.setItem(LAST_REPLAY_STORAGE_KEY, bytesToBase64(bytes));
      return { ok: true, bytes: bytes.byteLength, ticks: store.getLength() };
    } catch {
      return { ok: false, reason: 'storage_error' };
    }
  }

  function saveLastReplay({ storage = globalThis.localStorage, syncOnly = false } = {}) {
    if (!storage || !store.getLength())
      return syncOnly ? { ok: false, reason: 'empty' } : Promise.resolve({ ok: false, reason: 'empty' });
    if (syncOnly) return writeStorageBytes(storage, exportBinary());
    return exportCompressed()
      .then((gz) => writeStorageBytes(storage, gz))
      .catch(() => writeStorageBytes(storage, exportBinary()));
  }

  async function replayLastRun({ storage = globalThis.localStorage, ...opts } = {}) {
    if (!storage) return { ok: false, reason: 'no_storage' };
    const b64 = storage.getItem(LAST_REPLAY_STORAGE_KEY);
    return b64 ? startReplayFromBytes(decodeB64Strict(b64), opts) : { ok: false, reason: 'empty' };
  }

  async function replayCurrentOrLastRun({ storage = globalThis.localStorage, ...opts } = {}) {
    if (hasLiveRecording()) {
      if (cfg.preloadAudioScores) await cfg.preloadAudioScores();
      return startReplay(exportBinary(), opts);
    }
    return replayLastRun({ storage, ...opts });
  }

  async function exportLastReplayBytes({ storage = globalThis.localStorage } = {}) {
    if (isReplayMode() || store.getLength() > 0) {
      const ticks = isReplayMode() ? r.replayData.totalTicks || 0 : store.getLength();
      return {
        bytes: await exportCompressed().catch(() => exportBinary()),
        filename: `iron-bastion-${r.seed || 0}-${ticks}t.ibr2`,
      };
    }
    const b64 = storage?.getItem?.(LAST_REPLAY_STORAGE_KEY);
    if (!b64) return null;
    const rawBytes = decodeB64Strict(b64);
    const d = await decompressReplayBinary(rawBytes);
    return { bytes: rawBytes, filename: `iron-bastion-${d.seed || 0}-${d.totalTicks || 0}t.ibr2` };
  }

  async function readLastReplaySummary({ storage = globalThis.localStorage } = {}) {
    if (hasLiveRecording()) return buildLocalSummary(exportRecording());
    const b64 = storage?.getItem?.(LAST_REPLAY_STORAGE_KEY);
    if (b64)
      try {
        const s = buildLocalSummary(await decompressReplayBinary(decodeB64Strict(b64)));
        if (s) return s;
      } catch {}
    return isReplayMode() ? buildLocalSummary(r.replayData) : null;
  }

  async function readLastReplayForUpload({ storage = globalThis.localStorage } = {}) {
    if (hasLiveRecording())
      return { recording: snapshotRecordingCopy(), compressedBytes: null, runId: r.currentRunId || null };
    const b64 = storage?.getItem?.(LAST_REPLAY_STORAGE_KEY);
    if (!b64) return null;
    try {
      const raw = decodeB64Strict(b64);
      const dec = await decompressReplayBinary(raw);
      return {
        recording: dec,
        compressedBytes: raw.byteLength >= 2 && raw[0] === 0x1f && raw[1] === 0x8b ? raw : null,
        runId: dec?.meta?.runId || null,
      };
    } catch {
      return null;
    }
  }

  function clearLastReplay({ storage = globalThis.localStorage } = {}) {
    try {
      storage?.removeItem?.(LAST_REPLAY_STORAGE_KEY);
    } catch {}
    if (r.mode !== 'recording' && r.mode !== 'replay') {
      store.reset();
      r.currentRunId = null;
      if (r.mode === 'replay_done') ((r.replayData = null), (r.mode = 'idle'));
    }
  }

  function getStatus() {
    const mem = globalThis.performance?.memory;
    const recTicks = store.getLength();
    const simVer = isReplayMode() ? (r.replayData.meta?.simVersion ?? 1) : SIM_COMPAT_VERSION;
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
      avgCaptureUs: perf.ticksMeasured > 0 ? +((perf.totalCaptureMs * 1000) / perf.ticksMeasured).toFixed(2) : 0,
      heapUsedMb: mem ? +(mem.usedJSHeapSize / 1048576).toFixed(2) : null,
    };
    return out;
  }

  const hasRecordedRun = () => store.getLength() > 0 || isReplayMode();
  const api = {
    attachLoop,
    beginHumanRun,
    startRecording,
    startReplay,
    decodeReplayBytes,
    startReplayFromBytes,
    seekToTick,
    seekToSector,
  };
  Object.assign(api, {
    exportRecording,
    snapshotRecordingCopy,
    exportBinary,
    exportCompressed,
    exportLastReplayBytes,
    readLastReplaySummary,
  });
  Object.assign(api, {
    readLastReplayForUpload,
    clearLastReplay,
    saveLastReplay,
    replayLastRun,
    replayCurrentOrLastRun,
    hasRecordedRun,
    getRecordedTicks: () => (r.mode === 'record' ? store.getLength() : 0),
    getStatus,
  });
  return Object.assign(api, {
    getSectorCheckpoints: () => checkpoints.list(),
    isSeeking: () => seeker.isSeeking(),
    noteRetrySector: () => r.mode === 'record' && tickInputQueue.markRetryAlreadyApplied(),
    resumeFromPause: () => (
      (r.pendingPauseTick = null),
      (state.debugClockPaused = false),
      cfg.onAudioResync?.(state.simTime),
      getLoopRef?.()?.flushResumeClock?.()
    ),
    stop: () => {
      seeker.cancel();
      checkpoints.clear();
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
    hasLastReplay: (storage = globalThis.localStorage) => hasRecordedRun() || hasSavedLocalReplay(storage),
    setAfterTickCallback: (fn) => (r.afterTickCb = typeof fn === 'function' ? fn : null),
    isRecording: () => r.mode === 'record',
    isReplaying: () => r.mode === 'replay',
    getTickInputQueue: () => tickInputQueue,
  });
}
