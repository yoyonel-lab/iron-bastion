import { createReplayPlayer } from '../core/replay.js';
import {
  IBR2_BYTES_PER_TICK,
  LIVE_FLAG,
  compressReplayBinary,
  decodeReplayBinary,
  decompressReplayBinary,
  dequantizeAxis,
  dequantizeUnit,
  encodeReplayBinary,
  quantizeAxis,
  quantizeUnit,
} from '../core/replayFormat.js';
import { generateRunSeed, installDeterministicRng } from '../core/rng.js';
import { applyCanonicalReplayFrame, createTickInputQueue } from '../core/tickInputQueue.js';
import { resolveRawBankInput, resolveRawSteerInput } from '../input/steer.js';

const INITIAL_CAPACITY = 7200; // 2 minutes @ 60Hz (~57.6 KB)
export const LAST_REPLAY_STORAGE_KEY = 'iron_bastion_last_replay_ibr2';

function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.byteLength)));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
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
  flushOutbox = () => {},
  preloadAudioScores = null,
  onAudioResync = null,
  onAfterTick = null,
  initialCapacity = INITIAL_CAPACITY,
}) {
  const store = createSoaStore(initialCapacity);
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
  let replayData = null;
  let replayPrevLock = false;
  let driver = null;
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
    return {
      buildVersion: v?.version || 'dev',
      commitShort: v?.commitShort || '',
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

    const steer = resolveRawSteerInput(keys, state);
    const bank = resolveRawBankInput(keys, state);
    const boost = keys.has('Space') ? 1 : state.padBoost || 0;
    const brake = keys.has('KeyC') ? 1 : state.padBrake || 0;

    const sxQ = quantizeAxis(steer.x);
    const syQ = quantizeAxis(steer.y);
    const boostQ = quantizeUnit(boost);
    const brakeQ = quantizeUnit(brake);
    writeQuantizedTickInput(state, sxQ, syQ, bank, boostQ, brakeQ);

    const flags = packDriverFlags(state, rollDir, bombPulse, bank);
    store.push(sxQ, syQ, boostQ, brakeQ, flags);
  }

  function commitHumanLiveTick(shouldRecord) {
    const steer = resolveRawSteerInput(keys, state);
    const bank = resolveRawBankInput(keys, state);
    const boost = keys.has('Space') ? 1 : state.padBoost || 0;
    const brake = keys.has('KeyC') ? 1 : state.padBrake || 0;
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

  function applyReplayTick() {
    if (!replayData || tick >= replayData.totalTicks) {
      mode = 'replay_done';
      state.debugClockPaused = true;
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

  function onTickInput() {
    if (mode === 'replay') {
      applyReplayTick();
      return;
    }
    if (isExternalReplayActive()) {
      clearTickInputOverride();
      return;
    }
    if (mode === 'record') {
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
    if (mode !== 'record' && mode !== 'replay') return;
    const t = tick;
    if (afterTickCb) afterTickCb(t, mode);
    tick++;
    if (pauseAtTicks?.has(t)) {
      pendingPauseTick = t;
      state.debugClockPaused = true;
    }
    if (totalTargetTicks > 0 && tick >= totalTargetTicks) {
      state.debugClockPaused = true;
      mode = mode === 'record' ? 'record_done' : 'replay_done';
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
    jumpToBoss = norm.jumpToBoss;
    debrisBudgetMode = opts?.debrisBudgetMode || resolveDefaultDebrisMode();
    fixedVisualStep = Boolean(opts?.fixedVisualStep ?? false);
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
    driver = drvData ? createReplayPlayer(drvData) : null;
    seed = (opts.seed ?? drvData?.seed ?? generateRunSeed()) >>> 0;
    startLevel = opts.startLevel ?? drvData?.startLevel ?? 1;
    jumpToBoss = Boolean(opts.jumpToBoss ?? false);
    debrisBudgetMode = opts.debrisBudgetMode ?? resolveDefaultDebrisMode();
    fixedVisualStep = opts.fixedVisualStep ?? Boolean(drvData);
    totalTargetTicks = opts.totalTicks ?? drvData?.totalTicks ?? 0;
    recordedMeta = buildMeta(opts.meta);

    state.attractMode = false;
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
    jumpToBoss = decoded.jumpToBoss;
    debrisBudgetMode = opts.debrisBudgetMode ?? decoded.debrisBudgetMode;
    fixedVisualStep = opts.fixedVisualStep ?? decoded.fixedVisualStep;
    totalTargetTicks = opts.totalTicks ?? decoded.totalTicks;

    state.attractMode = false;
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

  /** Async playback entry accepting raw IBR2 or gzip-compressed IBR2 bytes. */
  async function startReplayFromBytes(bytes, opts = {}) {
    if (preloadAudioScores) await preloadAudioScores();
    const decoded = await decompressReplayBinary(bytes);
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

  function stop() {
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
    const views = store.snapshotViews();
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
        finalScore: state.score,
        endFsm: state.fsm?.current || null,
      },
      ...views,
    };
  }

  function exportBinary() {
    return encodeReplayBinary(exportRecording());
  }

  function exportCompressed() {
    return compressReplayBinary(exportRecording());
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

  function setAfterTickCallback(fn) {
    afterTickCb = typeof fn === 'function' ? fn : null;
  }

  function getStatus() {
    const mem = globalThis.performance?.memory;
    const recordedTicks = store.getLength();
    return {
      mode,
      tick,
      totalTargetTicks,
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
    startReplayFromBytes,
    noteRetrySector,
    resumeFromPause,
    stop,
    exportRecording,
    exportBinary,
    exportCompressed,
    saveLastReplay,
    replayLastRun,
    setAfterTickCallback,
    getStatus,
    isRecording: () => mode === 'record',
    isReplaying: () => mode === 'replay',
    getTickInputQueue: () => tickInputQueue,
  };
}
