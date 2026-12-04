import { createIbr2Player, createReplayPlayer } from '../core/replay.js';
import {
  IBR2_BYTES_PER_TICK,
  IBR2_MAX_IMPORT_BYTES,
  LAST_REPLAY_STORAGE_KEY,
  LIVE_FLAG,
  SIM_COMPAT_VERSION,
  checkSimVersionCompat,
  compressReplayBinary,
  decodeReplayBinary,
  decompressReplayBinary,
  dequantizeAxis,
  dequantizeUnit,
  encodeReplayBinary,
  hasSavedLocalReplay,
  quantizeAxis,
  quantizeUnit,
} from '../core/replayFormat.js';
import { generateRunId } from './replayCloud.js';
import { generateRunSeed, installDeterministicRng } from '../core/rng.js';
import { SESSION_EVENT, syncLegacySessionFlags } from '../core/sessionFsm.js';
import { applyCanonicalReplayFrame, createTickInputQueue } from '../core/tickInputQueue.js';
import { resolveRawBankInput, resolveRawSteerInput } from '../input/steer.js';
import { createCheckpointStore, createChunkedSeeker } from './replaySeek.js';

export { LAST_REPLAY_STORAGE_KEY };

const FIXED_DT = 1 / 60;
const INITIAL_CAPACITY = 7200; // 2 minutes @ 60Hz (~57.6 KB)

function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.byteLength)));
  }
  return btoa(bin);
}

const MAX_STORAGE_B64_CHARS = Math.ceil((IBR2_MAX_IMPORT_BYTES * 4) / 3) + 16;

function base64ToBytes(b64) {
  if (typeof b64 !== 'string' || b64.length === 0 || b64.length > MAX_STORAGE_B64_CHARS) {
    throw new Error('Stored IBR2 base64 payload missing or exceeds safety limit');
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function createSoaStore(initialCap = INITIAL_CAPACITY) {
  let cap = Math.max(64, initialCap | 0);
  let len = 0;
  let sx = new Int16Array(cap);
  let sy = new Int16Array(cap);
  let boost = new Uint8Array(cap);
  let brake = new Uint8Array(cap);
  let flags = new Uint16Array(cap);

  function grow() {
    const nextCap = cap * 2;
    const nextSx = new Int16Array(nextCap);
    const nextSy = new Int16Array(nextCap);
    const nextBoost = new Uint8Array(nextCap);
    const nextBrake = new Uint8Array(nextCap);
    const nextFlags = new Uint16Array(nextCap);
    nextSx.set(sx);
    nextSy.set(sy);
    nextBoost.set(boost);
    nextBrake.set(brake);
    nextFlags.set(flags);
    cap = nextCap;
    sx = nextSx;
    sy = nextSy;
    boost = nextBoost;
    brake = nextBrake;
    flags = nextFlags;
  }

  function push(vx, vy, vb, vbr, vf) {
    if (len >= cap) grow();
    sx[len] = vx;
    sy[len] = vy;
    boost[len] = vb;
    brake[len] = vbr;
    flags[len] = vf;
    len++;
  }

  function reset() {
    len = 0;
  }

  function snapshotViews() {
    return {
      totalTicks: len,
      sx: sx.subarray(0, len),
      sy: sy.subarray(0, len),
      boost: boost.subarray(0, len),
      brake: brake.subarray(0, len),
      flags: flags.subarray(0, len),
    };
  }

  return {
    push,
    reset,
    snapshotViews,
    getLength: () => len,
    getCapacity: () => cap,
  };
}

function normalizeStartOpts(opts) {
  if (typeof opts === 'object' && opts !== null) {
    const lvl = opts.startLevel === 2 || opts.startLevel === 3 ? opts.startLevel : 1;
    return { startLevel: lvl, jumpToBoss: Boolean(opts.jumpToBoss) };
  }
  return { startLevel: 1, jumpToBoss: Boolean(opts) };
}

function decodeSyncOrDecoded(payload) {
  if (!payload) throw new Error('Missing replay payload');
  if (payload.format === 'IBR2' && payload.sx && payload.sy && payload.flags) return payload;
  if (payload instanceof ArrayBuffer || ArrayBuffer.isView(payload)) return decodeReplayBinary(payload);
  throw new Error('Unsupported replay payload (expected IBR2 decoded object or binary buffer)');
}

function packDriverFlags(state, rollDir, bombPulse, bank) {
  let flags = 0;
  if (state.fireHeld) flags |= LIVE_FLAG.FIRE;
  if (state.rmbHeld) flags |= LIVE_FLAG.LOCK;
  if (state.autoFire) flags |= LIVE_FLAG.AUTO_FIRE;
  if (rollDir > 0) flags |= LIVE_FLAG.ROLL_L;
  else if (rollDir < 0) flags |= LIVE_FLAG.ROLL_R;
  if (bombPulse) flags |= LIVE_FLAG.BOMB;
  if (bank > 0) flags |= LIVE_FLAG.BANK_L;
  else if (bank < 0) flags |= LIVE_FLAG.BANK_R;
  return flags;
}

function writeQuantizedTickInput(state, sxQ, syQ, bank, boostQ, brakeQ) {
  if (!state.tickInput) return;
  state.tickInput.active = true;
  state.tickInput.sx = dequantizeAxis(sxQ);
  state.tickInput.sy = dequantizeAxis(syQ);
  state.tickInput.bank = bank;
  state.tickInput.boost = dequantizeUnit(boostQ);
  state.tickInput.brake = dequantizeUnit(brakeQ);
}

/**
 * Production 60Hz live human session recorder & IBR2 binary replay engine.
 *
 * - Owns the tick-boundary consumption of `tickInputQueue` (`loop.setTickInputHandler`)
 *   so live human play (keyboard/mouse/touch/gamepad) executes all discrete combat actions
 *   strictly on tick boundaries with quantize-on-ingest analog precision.
 * - Zero per-tick heap allocations (amortized SoA TypedArray storage, 8 B/tick in RAM).
 * - Exports/imports compact versioned IBR2 binary + native Web `CompressionStream('gzip')`.
 */
export function createReplayRecorder({
  state,
  keys,
  sim,
  rawStartMission,
  tickInputQueue = createTickInputQueue(),
  getLoopRef = () => null,
  isExternalReplayActive = () => false,
  resolveDefaultDebrisMode = () => 'desktop',
  getVersionInfo = () => null,
  getGpuProfile = () => '',
  scene = null,
  sessionFsm = null,
  onBeforeSeek = null,
  onReplayEnded = null,
  flushOutbox = () => {},
  flushSilentBgm = null,
  clearOutbox = () => sim?.outbox?.clear?.(),
  preloadAudioScores = null,
  setSilentSeek = () => {},
  onAudioResync = null,
  getBgmLogicalSnapshot = null,
  restoreBgmLogicalSnapshot = null,
  onCutSeeked = () => {},
  onAfterTick = null,
  initialCapacity = INITIAL_CAPACITY,
}) {
  const store = createSoaStore(initialCapacity);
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
  const _sample = { sxQ: 0, syQ: 0, boostQ: 0, brakeQ: 0, flags: 0 };

  let mode = 'idle'; // 'idle' | 'record' | 'record_done' | 'replay' | 'replay_done'
  let tick = 0;
  let totalTargetTicks = 0;
  let seed = 1;
  let startLevel = 1;
  let jumpToBoss = false;
  let debrisBudgetMode = 'desktop';
  let fixedVisualStep = false;
  let recordedMeta = {};
  let currentRunId = '';
  let replayData = null;
  let replayPrevLock = false;
  let lastTrackedLevel = 1;
  let driver = null;
  let driverIsIbr2 = false;
  let pauseAtTicks = null;
  let pendingPauseTick = null;
  let afterTickCb = typeof onAfterTick === 'function' ? onAfterTick : null;

  const perf = { ticksMeasured: 0, totalCaptureMs: 0, maxCaptureMs: 0 };

  function resetPerf() {
    perf.ticksMeasured = 0;
    perf.totalCaptureMs = 0;
    perf.maxCaptureMs = 0;
  }

  function clearTickInputOverride() {
    if (state.tickInput) {
      state.tickInput.active = false;
      state.tickInput.sx = 0;
      state.tickInput.sy = 0;
      state.tickInput.bank = 0;
      state.tickInput.boost = 0;
      state.tickInput.brake = 0;
    }
  }

  function buildMeta(extra = {}) {
    const v = getVersionInfo?.();
    const gp = typeof getGpuProfile === 'function' ? String(getGpuProfile() || '') : '';
    return {
      simVersion: SIM_COMPAT_VERSION,
      buildVersion: v?.version || 'dev',
      commitShort: v?.commitShort || '',
      ...(gp ? { gpuProfile: gp } : {}),
      ...(currentRunId ? { runId: currentRunId } : {}),
      recordedAt: new Date().toISOString(),
      ...extra,
    };
  }

  function recordDriverTick() {
    const beforeRoll = state.rollTimer;
    const beforeBombs = state.bombs;
    const keep = driver.applyTick(keys, state, sim);
    const rollDir = state.rollTimer > 0 && beforeRoll <= 0 ? (state.rollDir >= 0 ? 1 : -1) : 0;
    const bombPulse = state.bombs < beforeBombs;
    if (!keep && totalTargetTicks === 0) totalTargetTicks = tick + 1;

    const useTick = driverIsIbr2 && Boolean(state.tickInput?.active);
    const steer = useTick ? { x: state.tickInput.sx, y: state.tickInput.sy } : resolveRawSteerInput(keys, state);
    const bank = useTick ? state.tickInput.bank || 0 : resolveRawBankInput(keys, state);
    const boost = useTick ? state.tickInput.boost || 0 : keys.has('Space') ? 1 : state.padBoost || 0;
    const brake = useTick ? state.tickInput.brake || 0 : keys.has('KeyC') ? 1 : state.padBrake || 0;

    const sxQ = quantizeAxis(steer.x);
    const syQ = quantizeAxis(steer.y);
    const boostQ = quantizeUnit(boost);
    const brakeQ = quantizeUnit(brake);
    writeQuantizedTickInput(state, sxQ, syQ, bank, boostQ, brakeQ);

    const flags = packDriverFlags(state, rollDir, bombPulse, bank);
    store.push(sxQ, syQ, boostQ, brakeQ, flags);
  }

  function commitHumanLiveTick(shouldRecord) {
    const useTick = driverIsIbr2 && Boolean(state.tickInput?.active);
    const steer = useTick ? { x: state.tickInput.sx, y: state.tickInput.sy } : resolveRawSteerInput(keys, state);
    const bank = useTick ? state.tickInput.bank || 0 : resolveRawBankInput(keys, state);
    const boost = useTick ? state.tickInput.boost || 0 : keys.has('Space') ? 1 : state.padBoost || 0;
    const brake = useTick ? state.tickInput.brake || 0 : keys.has('KeyC') ? 1 : state.padBrake || 0;
    tickInputQueue.commitLiveTick({
      steerX: steer.x,
      steerY: steer.y,
      bank,
      boost,
      brake,
      state,
      sim,
      out: _sample,
    });
    if (shouldRecord) {
      store.push(_sample.sxQ, _sample.syQ, _sample.boostQ, _sample.brakeQ, _sample.flags);
    }
  }

  function markReplayDone() {
    mode = 'replay_done';
    state.debugClockPaused = true;
    sessionFsm?.dispatch?.(SESSION_EVENT.REACH_END);
    onReplayEnded?.();
  }

  function applyReplayTick() {
    if (!replayData || tick >= replayData.totalTicks) {
      markReplayDone();
      return;
    }
    if (keys?.size > 0) keys.clear();
    replayPrevLock = applyCanonicalReplayFrame(
      replayData.sx[tick],
      replayData.sy[tick],
      replayData.boost[tick],
      replayData.brake[tick],
      replayData.flags[tick],
      state,
      sim,
      replayPrevLock
    );
  }

  function drainSilentSeekTick() {
    if (flushSilentBgm) flushSilentBgm();
    else clearOutbox();
  }

  function maybeCaptureSectorBoundary(completedTicks) {
    const curLvl = state.level || 1;
    if (curLvl <= lastTrackedLevel) return;
    lastTrackedLevel = curLvl;
    if (!sim?.captureSectorCheckpoint || checkpoints.has(curLvl)) return;
    const bytes = sim.captureSectorCheckpoint({
      tick: completedTicks,
      replayPrevLock: mode === 'replay' ? replayPrevLock : Boolean(state.rmbHeld),
      bgm: getBgmLogicalSnapshot?.() ?? null,
    });
    checkpoints.set(curLvl, bytes);
  }

  function clearAttractFlag() {
    if (!sessionFsm) syncLegacySessionFlags(state, { attractMode: false });
  }

  function resetReplayToTickZero() {
    tick = 0;
    replayPrevLock = false;
    lastTrackedLevel = startLevel;
    pendingPauseTick = null;
    tickInputQueue.clear();
    clearTickInputOverride();
    clearAttractFlag();
    state.debrisBudgetMode = debrisBudgetMode;
    state.fixedVisualStep = fixedVisualStep;
    installDeterministicRng(state, seed);
    rawStartMission({ startLevel, jumpToBoss });
    state.autoFire = false;
    drainSilentSeekTick();
    if (scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
  }

  function restoreCheckpointEntry(entry) {
    const restored = sim.restoreSectorCheckpoint(entry.bytes);
    tick = restored.tick;
    replayPrevLock = restored.replayPrevLock;
    lastTrackedLevel = restored.level;
    pendingPauseTick = null;
    tickInputQueue.clear();
    clearTickInputOverride();
    clearAttractFlag();
    state.debrisBudgetMode = debrisBudgetMode;
    state.fixedVisualStep = fixedVisualStep;
    state.autoFire = false;
    if (restored.bgm && restoreBgmLogicalSnapshot) {
      restoreBgmLogicalSnapshot(restored.bgm, state.simTime);
    }
    if (scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
  }

  function stepOneSilentReplayTick() {
    if (!replayData || tick >= replayData.totalTicks) return false;
    if (tick > 0) {
      if (typeof sim.syncActiveBossMatrices === 'function') sim.syncActiveBossMatrices();
      else if (scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
    }
    applyReplayTick();
    sim.savePrevState?.();
    sim.stepPhysics(FIXED_DT);
    drainSilentSeekTick();
    tick++;
    maybeCaptureSectorBoundary(tick);
    return tick < replayData.totalTicks;
  }

  function onTickInput() {
    if (seeker.isSeeking()) return;
    if (mode === 'replay') {
      maybeCaptureSectorBoundary(tick);
      applyReplayTick();
      return;
    }
    if (isExternalReplayActive()) {
      clearTickInputOverride();
      return;
    }
    if (mode === 'record') {
      maybeCaptureSectorBoundary(tick);
      const t0 = performance.now();
      if (driver) recordDriverTick();
      else commitHumanLiveTick(true);
      const dtMs = performance.now() - t0;
      perf.ticksMeasured++;
      perf.totalCaptureMs += dtMs;
      if (dtMs > perf.maxCaptureMs) perf.maxCaptureMs = dtMs;
      return;
    }
    if (state.started && !state.attractMode) {
      commitHumanLiveTick(false);
    } else {
      clearTickInputOverride();
    }
  }

  function onAfterPhysicsTick() {
    if (seeker.isSeeking() || (mode !== 'record' && mode !== 'replay')) return;
    const t = tick;
    if (afterTickCb) afterTickCb(t, mode);
    tick++;
    if (pauseAtTicks?.has(t)) {
      pendingPauseTick = t;
      state.debugClockPaused = true;
    }
    if (totalTargetTicks > 0 && tick >= totalTargetTicks) {
      if (mode === 'replay') {
        markReplayDone();
      } else {
        state.debugClockPaused = true;
        mode = 'record_done';
      }
    }
  }

  function attachLoop() {
    const loop = getLoopRef?.();
    loop?.setTickInputHandler?.(onTickInput);
    loop?.setAfterPhysicsTick?.(onAfterPhysicsTick);
  }

  /**
   * Automatically initializes deterministic RNG + live recording for a human `startMission` run.
   * Called by `src/main.js` before `rawStartMission(opts)`.
   */
  function beginHumanRun(opts = false, extraMeta = {}) {
    const norm = normalizeStartOpts(opts);
    seeker.cancel();
    checkpoints.clear();
    store.reset();
    resetPerf();
    tickInputQueue.clear();
    clearTickInputOverride();
    mode = 'record';
    tick = 0;
    totalTargetTicks = 0;
    driver = null;
    replayData = null;
    replayPrevLock = false;
    pauseAtTicks = null;
    pendingPauseTick = null;

    seed = opts?.seed !== undefined ? opts.seed >>> 0 : generateRunSeed();
    startLevel = norm.startLevel;
    lastTrackedLevel = startLevel;
    jumpToBoss = norm.jumpToBoss;
    debrisBudgetMode = opts?.debrisBudgetMode || resolveDefaultDebrisMode();
    fixedVisualStep = Boolean(opts?.fixedVisualStep ?? false);
    currentRunId = generateRunId();
    recordedMeta = buildMeta(extraMeta);

    state.debrisBudgetMode = debrisBudgetMode;
    state.fixedVisualStep = fixedVisualStep;
    state.debugClockPaused = false;
    installDeterministicRng(state, seed);
    attachLoop();
    return { seed, startLevel, jumpToBoss, debrisBudgetMode };
  }

  /**
   * Starts an explicit deterministic recording (human or driven from an ST4D replay).
   */
  function startRecording(opts = {}) {
    seeker.cancel();
    checkpoints.clear();
    store.reset();
    resetPerf();
    tickInputQueue.clear();
    clearTickInputOverride();
    mode = 'record';
    tick = 0;
    replayData = null;
    replayPrevLock = false;
    pendingPauseTick = null;
    pauseAtTicks = opts.pauseAtTicks?.length ? new Set(opts.pauseAtTicks) : null;

    const drvData = opts.driveFromReplayData || null;
    driverIsIbr2 = Boolean(drvData && drvData.format === 'IBR2');
    driver = drvData ? (driverIsIbr2 ? createIbr2Player(drvData) : createReplayPlayer(drvData)) : null;
    seed = (opts.seed ?? drvData?.seed ?? generateRunSeed()) >>> 0;
    startLevel = opts.startLevel ?? drvData?.startLevel ?? 1;
    lastTrackedLevel = startLevel;
    jumpToBoss = Boolean(opts.jumpToBoss ?? false);
    debrisBudgetMode = opts.debrisBudgetMode ?? resolveDefaultDebrisMode();
    fixedVisualStep = opts.fixedVisualStep ?? Boolean(drvData);
    totalTargetTicks = opts.totalTicks ?? drvData?.totalTicks ?? 0;
    currentRunId = opts.runId || generateRunId();
    recordedMeta = buildMeta(opts.meta);

    if (sessionFsm) sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
    else clearAttractFlag();
    state.debrisBudgetMode = debrisBudgetMode;
    state.fixedVisualStep = fixedVisualStep;
    state.debugClockPaused = false;
    installDeterministicRng(state, seed);
    rawStartMission({ startLevel, jumpToBoss });
    if (drvData) state.autoFire = false;
    flushOutbox();
    attachLoop();
    return { ok: true, mode, seed, startLevel, jumpToBoss, totalTargetTicks, debrisBudgetMode, fixedVisualStep };
  }

  /**
   * Starts bit-for-bit playback from a decoded IBR2 object or raw uncompressed IBR2 binary buffer.
   */
  function startReplay(payload, opts = {}) {
    const decoded = decodeSyncOrDecoded(payload);
    seeker.cancel();
    checkpoints.clear();
    checkpoints.importBase64Map(decoded.meta?.sectorCheckpoints, {
      maxTick: decoded.totalTicks,
      minLevel: decoded.startLevel,
    });
    resetPerf();
    tickInputQueue.clear();
    clearTickInputOverride();
    mode = 'replay';
    tick = 0;
    driver = null;
    replayData = decoded;
    replayPrevLock = false;
    pendingPauseTick = null;
    pauseAtTicks = opts.pauseAtTicks?.length ? new Set(opts.pauseAtTicks) : null;

    seed = decoded.seed;
    startLevel = decoded.startLevel;
    lastTrackedLevel = startLevel;
    jumpToBoss = decoded.jumpToBoss;
    debrisBudgetMode = opts.debrisBudgetMode ?? decoded.debrisBudgetMode;
    fixedVisualStep = opts.fixedVisualStep ?? decoded.fixedVisualStep;
    totalTargetTicks = opts.totalTicks ?? decoded.totalTicks;

    if (sessionFsm) sessionFsm.dispatch(SESSION_EVENT.START_REPLAY);
    else clearAttractFlag();
    state.debrisBudgetMode = debrisBudgetMode;
    state.fixedVisualStep = fixedVisualStep;
    state.debugClockPaused = false;
    installDeterministicRng(state, seed);
    rawStartMission({ startLevel, jumpToBoss });
    state.autoFire = false;
    flushOutbox();
    attachLoop();
    return { ok: true, mode, seed, startLevel, jumpToBoss, totalTargetTicks, debrisBudgetMode, fixedVisualStep };
  }

  /** Pure side-effect-free validation & decompression of raw or gzip IBR2 bytes. */
  async function decodeReplayBytes(bytes) {
    if (bytes?.format === 'IBR2' && bytes.sx && bytes.sy && bytes.flags) return bytes;
    return decompressReplayBinary(bytes);
  }

  /** Async playback entry accepting raw IBR2, gzip-compressed IBR2 bytes, or pre-decoded IBR2. */
  async function startReplayFromBytes(bytes, opts = {}) {
    const decoded = await decodeReplayBytes(bytes);
    if (preloadAudioScores) await preloadAudioScores();
    return startReplay(decoded, opts);
  }

  function noteRetrySector() {
    if (mode === 'record') tickInputQueue.markRetryAlreadyApplied();
  }

  function resumeFromPause() {
    pendingPauseTick = null;
    state.debugClockPaused = false;
    onAudioResync?.(state.simTime);
    getLoopRef?.()?.flushResumeClock?.();
  }

  async function seekToTick(targetTick, opts = {}) {
    if (!replayData || (mode !== 'replay' && mode !== 'replay_done')) {
      return { ok: false, reason: 'not_replaying' };
    }
    const maxTicks =
      totalTargetTicks > 0 ? Math.min(totalTargetTicks, replayData.totalTicks) : replayData.totalTicks;
    const clamped = Math.max(0, Math.min(targetTick | 0, maxTicks));
    const useCheckpoints = opts.useCheckpoints !== false && typeof sim.restoreSectorCheckpoint === 'function';
    const plan = useCheckpoints ? checkpoints.findBestForTick(clamped, tick) : { kind: 'restart', tick: 0 };
    const wasDone = mode === 'replay_done';
    if (clamped < maxTicks) {
      mode = 'replay';
      attachLoop();
    }
    const res = await seeker.run({
      targetTick: clamped,
      getCurrentTick: () => tick,
      stepOneTick: stepOneSilentReplayTick,
      isAtEnd: (curTick) => curTick >= maxTicks,
      prepareStart: () => {
        if (plan.kind === 'checkpoint') {
          restoreCheckpointEntry(plan.entry);
          return { usedCheckpointLevel: plan.entry.level };
        }
        if (plan.kind === 'restart') {
          resetReplayToTickZero();
          return { usedCheckpointLevel: null };
        }
        return { usedCheckpointLevel: null };
      },
      onProgress: opts.onProgress || null,
      budgetMs: opts.budgetMs,
      maxTicksPerChunk: opts.maxTicksPerChunk,
      yieldFrame: opts.yieldFrame,
      resumeIfEnded: wasDone && !state.userPaused,
    });
    if (res.ok && tick >= maxTicks) {
      markReplayDone();
    }
    return res;
  }

  async function seekToSector(targetLevel, opts = {}) {
    if (!replayData || (mode !== 'replay' && mode !== 'replay_done')) {
      return { ok: false, reason: 'not_replaying' };
    }
    const lvl = Math.max(1, Math.min(3, targetLevel | 0));
    if (lvl <= startLevel) return seekToTick(0, opts);
    const useCheckpoints = opts.useCheckpoints !== false && typeof sim.restoreSectorCheckpoint === 'function';
    if (useCheckpoints && checkpoints.has(lvl)) {
      return seekToTick(checkpoints.get(lvl).tick, opts);
    }
    const maxTicks =
      totalTargetTicks > 0 ? Math.min(totalTargetTicks, replayData.totalTicks) : replayData.totalTicks;
    const wasDone = mode === 'replay_done';
    mode = 'replay';
    attachLoop();
    return seeker.run({
      targetTick: maxTicks,
      stopWhen: () => (state.level || 1) >= lvl,
      getCurrentTick: () => tick,
      stepOneTick: stepOneSilentReplayTick,
      prepareStart: () => {
        if (useCheckpoints) {
          for (let l = lvl - 1; l > startLevel; l--) {
            if (checkpoints.has(l)) {
              const cp = checkpoints.get(l);
              if ((state.level || 1) >= lvl || tick < cp.tick) {
                restoreCheckpointEntry(cp);
                return { usedCheckpointLevel: cp.level };
              }
              return { usedCheckpointLevel: null };
            }
          }
        }
        if ((state.level || 1) >= lvl) resetReplayToTickZero();
        return { usedCheckpointLevel: null };
      },
      onProgress: opts.onProgress || null,
      budgetMs: opts.budgetMs,
      maxTicksPerChunk: opts.maxTicksPerChunk,
      yieldFrame: opts.yieldFrame,
      resumeIfEnded: wasDone && !state.userPaused,
    });
  }

  function stop() {
    seeker.cancel();
    checkpoints.clear();
    mode = 'idle';
    driver = null;
    replayData = null;
    replayPrevLock = false;
    pauseAtTicks = null;
    pendingPauseTick = null;
    state.debugClockPaused = false;
    state.fixedVisualStep = false;
    state.debrisBudgetMode = null;
    tickInputQueue.clear();
    clearTickInputOverride();
    onAudioResync?.(state.simTime);
  }

  function exportRecording() {
    if (mode === 'record') maybeCaptureSectorBoundary(tick);
    const views = store.snapshotViews();
    const sectorCheckpoints = checkpoints.exportBase64Map();
    return {
      format: 'IBR2',
      seed,
      startLevel,
      jumpToBoss,
      debrisBudgetMode,
      fixedVisualStep,
      tickHz: 60,
      meta: {
        ...recordedMeta,
        simVersion: recordedMeta.simVersion ?? SIM_COMPAT_VERSION,
        ...(currentRunId ? { runId: currentRunId } : {}),
        finalScore: state.score,
        endFsm: state.fsm?.current || null,
        ...(sectorCheckpoints ? { sectorCheckpoints } : {}),
      },
      ...views,
    };
  }

  /**
   * Produces an immutable TypedArray copy of the current recorded run in O(N) memcpy (<0.05ms)
   * so deferred async compression & cloud upload cannot race with a subsequent run reset.
   */
  function snapshotRecordingCopy() {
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
  }

  function exportCurrentPayload() {
    if (replayData && (mode === 'replay' || mode === 'replay_done')) {
      const sectorCheckpoints = checkpoints.exportBase64Map();
      return {
        ...replayData,
        meta: {
          ...(replayData.meta || {}),
          ...(sectorCheckpoints ? { sectorCheckpoints } : {}),
        },
      };
    }
    return exportRecording();
  }

  function exportBinary() {
    return encodeReplayBinary(exportCurrentPayload());
  }

  function exportCompressed() {
    return compressReplayBinary(exportCurrentPayload());
  }

  function writeStorageBytes(storage, bytes) {
    try {
      storage.setItem(LAST_REPLAY_STORAGE_KEY, bytesToBase64(bytes));
      return { ok: true, bytes: bytes.byteLength, ticks: store.getLength() };
    } catch {
      return { ok: false, reason: 'storage_error' };
    }
  }

  /** Persists the current recorded run to browser storage (sync raw on pagehide, gzip otherwise). */
  function saveLastReplay({ storage = globalThis.localStorage, syncOnly = false } = {}) {
    if (!storage || store.getLength() === 0) {
      return syncOnly ? { ok: false, reason: 'empty' } : Promise.resolve({ ok: false, reason: 'empty' });
    }
    if (syncOnly) return writeStorageBytes(storage, exportBinary());
    return exportCompressed()
      .then((gz) => writeStorageBytes(storage, gz))
      .catch(() => writeStorageBytes(storage, exportBinary()));
  }

  /** Loads and plays back the last persisted run from browser storage (`?replay=last`). */
  async function replayLastRun({ storage = globalThis.localStorage, ...opts } = {}) {
    if (!storage) return { ok: false, reason: 'no_storage' };
    const b64 = storage.getItem(LAST_REPLAY_STORAGE_KEY);
    if (!b64) return { ok: false, reason: 'empty' };
    return startReplayFromBytes(base64ToBytes(b64), opts);
  }

  /** Plays back the current in-memory recorded run if available, else the last stored `.ibr2` run. */
  async function replayCurrentOrLastRun({ storage = globalThis.localStorage, ...opts } = {}) {
    if (store.getLength() > 0 && mode !== 'replay' && mode !== 'replay_done') {
      if (preloadAudioScores) await preloadAudioScores();
      return startReplay(exportBinary(), opts);
    }
    return replayLastRun({ storage, ...opts });
  }

  /** Exports compressed `.ibr2` bytes + filename from current run or saved `localStorage` fallback. */
  async function exportLastReplayBytes({ storage = globalThis.localStorage } = {}) {
    if (replayData && (mode === 'replay' || mode === 'replay_done')) {
      const bytes = await exportCompressed().catch(() => exportBinary());
      return { bytes, filename: `iron-bastion-${seed || 0}-${replayData.totalTicks || 0}t.ibr2` };
    }
    if (store.getLength() > 0) {
      const bytes = await exportCompressed().catch(() => exportBinary());
      return { bytes, filename: `iron-bastion-${seed || 0}-${store.getLength()}t.ibr2` };
    }
    const b64 = storage?.getItem?.(LAST_REPLAY_STORAGE_KEY);
    if (!b64) return null;
    const rawBytes = base64ToBytes(b64);
    const decoded = await decompressReplayBinary(rawBytes);
    return { bytes: rawBytes, filename: `iron-bastion-${decoded.seed || 0}-${decoded.totalTicks || 0}t.ibr2` };
  }

  function buildLocalSummary(payload) {
    if (!payload || (payload.totalTicks ?? 0) <= 0) return null;
    const meta = payload.meta || {};
    const totalTicks = payload.totalTicks || 0;
    const tickHz = payload.tickHz || 60;
    const runId = typeof meta.runId === 'string' ? meta.runId : '';
    return {
      id: runId || 'local:last',
      run_id: runId,
      local: true,
      seed: payload.seed || 0,
      sector_id: payload.startLevel || 1,
      total_ticks: totalTicks,
      duration_ms: Math.round((totalTicks * 1000) / tickHz),
      score: Number(meta.finalScore) || 0,
      outcome: String(meta.endFsm || 'LOCAL').toUpperCase(),
      sim_version: Number(meta.simVersion) || 1,
      app_version: String(meta.buildVersion || ''),
      git_sha: String(meta.commitShort || ''),
      created_at: meta.recordedAt || '',
    };
  }

  /** Reads lightweight metadata of the current in-memory or `localStorage` last replay for My Replays listing. */
  async function readLastReplaySummary({ storage = globalThis.localStorage } = {}) {
    if (store.getLength() > 0 && mode !== 'replay' && mode !== 'replay_done') {
      return buildLocalSummary(exportRecording());
    }
    const b64 = storage?.getItem?.(LAST_REPLAY_STORAGE_KEY);
    if (b64) {
      try {
        const decoded = await decompressReplayBinary(base64ToBytes(b64));
        const summary = buildLocalSummary(decoded);
        if (summary) return summary;
      } catch {}
    }
    if (replayData && (mode === 'replay' || mode === 'replay_done')) {
      return buildLocalSummary(replayData);
    }
    return null;
  }

  /** Extracts recording/bytes payload from the local replay slot for manual cloud sync. */
  async function readLastReplayForUpload({ storage = globalThis.localStorage } = {}) {
    if (store.getLength() > 0 && mode !== 'replay' && mode !== 'replay_done') {
      return { recording: snapshotRecordingCopy(), compressedBytes: null, runId: currentRunId || null };
    }
    const b64 = storage?.getItem?.(LAST_REPLAY_STORAGE_KEY);
    if (!b64) return null;
    try {
      const rawBytes = base64ToBytes(b64);
      const decoded = await decompressReplayBinary(rawBytes);
      const isGzip = rawBytes.byteLength >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b;
      return {
        recording: decoded,
        compressedBytes: isGzip ? rawBytes : null,
        runId: decoded?.meta?.runId || null,
      };
    } catch {
      return null;
    }
  }

  function clearLastReplay({ storage = globalThis.localStorage } = {}) {
    try {
      storage?.removeItem?.(LAST_REPLAY_STORAGE_KEY);
    } catch {}
    if (mode !== 'recording' && mode !== 'replay') {
      store.reset();
      currentRunId = null;
      if (mode === 'replay_done') {
        replayData = null;
        mode = 'idle';
      }
    }
  }

  function hasRecordedRun() {
    return store.getLength() > 0 || Boolean(replayData && (mode === 'replay' || mode === 'replay_done'));
  }

  function hasLastReplay(storage = globalThis.localStorage) {
    return hasRecordedRun() || hasSavedLocalReplay(storage);
  }

  function setAfterTickCallback(fn) {
    afterTickCb = typeof fn === 'function' ? fn : null;
  }

  function getStatus() {
    const mem = globalThis.performance?.memory;
    const recordedTicks = store.getLength();
    const activeSimVer =
      replayData && (mode === 'replay' || mode === 'replay_done')
        ? (replayData.meta?.simVersion ?? 1)
        : SIM_COMPAT_VERSION;
    return {
      mode,
      runId: currentRunId,
      simVersion: activeSimVer,
      simCompat: checkSimVersionCompat(activeSimVer),
      tick,
      totalTargetTicks,
      totalTicks: replayData?.totalTicks ?? recordedTicks,
      seeking: seeker.isSeeking(),
      ended: mode === 'replay_done',
      checkpoints: checkpoints.list(),
      pendingPauseTick,
      seed,
      startLevel,
      jumpToBoss,
      debrisBudgetMode,
      fixedVisualStep,
      recordedTicks,
      bytesRaw: recordedTicks * IBR2_BYTES_PER_TICK,
      fsm: state.fsm?.current || null,
      level: state.level,
      phase: state.phase,
      score: state.score,
      perf: {
        ...perf,
        avgCaptureUs: perf.ticksMeasured > 0 ? +((perf.totalCaptureMs * 1000) / perf.ticksMeasured).toFixed(2) : 0,
        heapUsedMb: mem ? +(mem.usedJSHeapSize / (1024 * 1024)).toFixed(2) : null,
      },
    };
  }

  return {
    attachLoop,
    beginHumanRun,
    startRecording,
    startReplay,
    decodeReplayBytes,
    startReplayFromBytes,
    seekToTick,
    seekToSector,
    getSectorCheckpoints: () => checkpoints.list(),
    isSeeking: () => seeker.isSeeking(),
    noteRetrySector,
    resumeFromPause,
    stop,
    exportRecording,
    snapshotRecordingCopy,
    exportBinary,
    exportCompressed,
    exportLastReplayBytes,
    readLastReplaySummary,
    readLastReplayForUpload,
    clearLastReplay,
    saveLastReplay,
    replayLastRun,
    replayCurrentOrLastRun,
    hasRecordedRun,
    hasLastReplay,
    setAfterTickCallback,
    getStatus,
    isRecording: () => mode === 'record',
    isReplaying: () => mode === 'replay',
    getTickInputQueue: () => tickInputQueue,
  };
}
