// @ts-check
import {
  SECTOR_CHECKPOINT_BYTES,
  base64ToCheckpointBytes,
  checkpointBytesToBase64,
  decodeSectorCheckpoint,
} from '../core/sectorCheckpoint.js';
import { SESSION_EVENT, syncLegacySessionFlags } from '../core/sessionFsm.js';

/** Default per-frame CPU budget for time-sliced replay seeking (ms). */
const DEFAULT_CHUNK_BUDGET_MS = 10;
/** Hard cap on simulation ticks simulated per yield slice during seek. */
const DEFAULT_MAX_TICKS_PER_CHUNK = 360;
/** Lowest campaign sector index supported by checkpoint seek. */
const MIN_SECTOR_LEVEL = 1;
/** Highest campaign sector index supported by checkpoint seek. */
const MAX_SECTOR_LEVEL = 99;

/**
 * @typedef {Object} CheckpointEntry
 * @property {number} level Sector index (`1..3`).
 * @property {number} tick Simulation tick recorded at sector entry.
 * @property {Uint8Array} bytes Binary sector checkpoint payload (`SECTOR_CHECKPOINT_BYTES`).
 */

/**
 * Creates a bounded per-sector (`1..3`) checkpoint store used for instant backward/forward
 * replay seeking without re-simulating earlier sectors from tick 0.
 *
 * @returns {{
 *   clear: () => void,
 *   set: (level: number, bytes: Uint8Array, opts?: { maxTick?: number, minLevel?: number }) => CheckpointEntry | null,
 *   get: (lvl: number) => CheckpointEntry | null,
 *   has: (lvl: number) => boolean,
 *   list: () => Array<{ level: number, tick: number, bytes: number }>,
 *   findBestForTick: (targetTick: number, currentTick: number) => { kind: 'checkpoint', entry: CheckpointEntry } | { kind: 'current' | 'restart', tick: number },
 *   exportBase64Map: () => Record<string, string> | null,
 *   importBase64Map: (map: Record<string, string> | null | undefined, opts?: { maxTick?: number, minLevel?: number }) => number
 * }} Checkpoint store controller.
 */
export function createCheckpointStore() {
  /** @type {Map<number, CheckpointEntry>} */
  const byLevel = new Map();
  function set(level, bytes, { maxTick = Infinity, minLevel = MIN_SECTOR_LEVEL } = {}) {
    if (!bytes || bytes.byteLength !== SECTOR_CHECKPOINT_BYTES) return null;
    const snap = decodeSectorCheckpoint(bytes);
    const lvl = level || snap.level;
    if (
      lvl < MIN_SECTOR_LEVEL ||
      lvl > MAX_SECTOR_LEVEL ||
      lvl !== snap.level ||
      lvl < minLevel ||
      snap.tick > maxTick
    )
      return null;
    const entry = { level: lvl, tick: snap.tick, bytes: new Uint8Array(bytes) };
    byLevel.set(lvl, entry);
    return entry;
  }
  /**
   * @param {number} targetTick
   * @param {number} currentTick
   * @returns {{ kind: 'checkpoint', entry: CheckpointEntry } | { kind: 'current' | 'restart', tick: number }}
   */
  function findBestForTick(targetTick, currentTick) {
    /** @type {CheckpointEntry | null} */
    let best = null;
    for (const e of byLevel.values()) if (e.tick <= targetTick && (!best || e.tick > best.tick)) best = e;
    if (targetTick >= currentTick)
      return best && best.tick > currentTick
        ? { kind: 'checkpoint', entry: best }
        : { kind: 'current', tick: currentTick };
    return best ? { kind: 'checkpoint', entry: best } : { kind: 'restart', tick: 0 };
  }
  function importBase64Map(map, opts = {}) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return 0;
    let count = 0;
    for (const k of Object.keys(map)) {
      if (!/^(?:[1-9]|[1-9]\d)$/.test(k) || typeof map[k] !== 'string' || !map[k].length) continue;
      try {
        if (set(Number(k), base64ToCheckpointBytes(map[k]), opts)) count++;
      } catch {}
    }
    return count;
  }
  return {
    clear: () => byLevel.clear(),
    set,
    get: (lvl) => byLevel.get(lvl) || null,
    has: (lvl) => byLevel.has(lvl),
    list: () =>
      Array.from(byLevel.values())
        .sort((a, b) => a.tick - b.tick)
        .map((e) => ({ level: e.level, tick: e.tick, bytes: e.bytes.byteLength })),
    findBestForTick,
    exportBase64Map: () => {
      if (!byLevel.size) return null;
      /** @type {Record<string, string>} */
      const out = {};
      for (const [lvl, e] of byLevel.entries()) out[String(lvl)] = checkpointBytesToBase64(e.bytes);
      return out;
    },
    importBase64Map,
  };
}

const defaultYield = () =>
  // sleep-allow: frame-yield
  new Promise((r) =>
    typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => r()) : setTimeout(r, 0)
  );

function runChunkSlice(o) {
  const t0 = performance.now();
  let ticks = 0;
  while (ticks < o.maxTicksPerChunk && o.getCurrentTick() < o.targetTick) {
    if (o.stopWhen?.()) break;
    const keep = o.stepOneTick();
    ticks++;
    if (!keep || (o.budgetMs > 0 && performance.now() - t0 >= o.budgetMs)) break;
  }
  return ticks;
}

/**
 * Creates a frame-budgeted async replay seeker that locks simulation/audio during seeking,
 * yields between slices to keep UI responsive, and cancels superseded seek jobs cleanly.
 *
 * @param {Record<string, any>} cfg State, simulation, scene, session FSM, and audio/loop callbacks.
 * @returns {{ run: (opts: Record<string, any>) => Promise<Record<string, any>>, cancel: (opts?: { keepAlive?: boolean } | null) => void, isSeeking: () => boolean }} Chunked seeker handle.
 */
export function createChunkedSeeker(cfg) {
  const { state, sim, scene = null, sessionFsm = null, onBeforeSeek = null, onBeforeSlice = null } = cfg;
  const {
    setSilentSeek = () => {},
    onAudioResync = () => {},
    onCutSeeked = () => {},
    getLoopRef = () => null,
  } = cfg;
  let activeJobId = 0;
  let seeking = false;
  /** @type {boolean | null} */
  let savedUserPaused = null;
  /** @type {boolean | null} */
  let savedDebugPaused = null;
  let savedFromEnded = false;

  function beginSeekLock(keepPaused = false, seekOpts = undefined) {
    onBeforeSeek?.(seekOpts);
    if (!seeking) {
      const fromEnded = state.session?.current === 'REPLAY_ENDED' || Boolean(seekOpts?.wasEnded);
      savedFromEnded = fromEnded;
      savedUserPaused = keepPaused ? true : Boolean(state.userPaused);
      savedDebugPaused = fromEnded ? false : Boolean(state.debugClockPaused);
    } else if (keepPaused) {
      savedUserPaused = true;
    }
    seeking = true;
    sessionFsm?.dispatch?.(SESSION_EVENT.BEGIN_SEEK, {
      keepPaused,
      preservePhotoCamera: Boolean(seekOpts?.preservePhotoCamera),
    });
    state.debugClockPaused = true;
    setSilentSeek(true);
  }

  function finishSeekLock(restorePaused, forcePlay, atEnd = false) {
    setSilentSeek(false);
    seeking = false;
    const nextUserPaused = forcePlay ? false : Boolean(savedUserPaused);
    if (sessionFsm)
      sessionFsm.dispatch(SESSION_EVENT.SEEK_DONE, { atEnd: Boolean(atEnd), paused: nextUserPaused });
    else if (restorePaused && savedUserPaused !== null)
      syncLegacySessionFlags(state, { userPaused: nextUserPaused });
    if (restorePaused && savedDebugPaused !== null)
      state.debugClockPaused = atEnd ? true : forcePlay ? false : savedDebugPaused;
    savedUserPaused = savedDebugPaused = null;
    savedFromEnded = false;
  }

  function finishAndSync(forcePlay, atEnd) {
    sim.savePrevState?.();
    scene?.updateMatrixWorld?.(true);
    finishSeekLock(true, forcePlay, atEnd);
    onAudioResync?.(state.simTime);
    onCutSeeked?.();
    getLoopRef?.()?.flushResumeClock?.();
  }

  async function run(o) {
    const {
      targetTick,
      stopWhen = null,
      getCurrentTick,
      stepOneTick,
      prepareStart,
      isAtEnd = null,
      onProgress = null,
    } = o;
    const {
      budgetMs = DEFAULT_CHUNK_BUDGET_MS,
      maxTicksPerChunk = DEFAULT_MAX_TICKS_PER_CHUNK,
      yieldFrame = null,
      resumeIfEnded = false,
      keepPaused = false,
    } = o;
    const jobId = ++activeJobId;
    const startMs = performance.now();
    const yieldFn = typeof yieldFrame === 'function' ? yieldFrame : defaultYield;
    let ticksSimulated = 0;
    const canceled = (cp) => ({
      ok: false,
      canceled: true,
      tick: getCurrentTick(),
      targetTick,
      usedCheckpointLevel: cp,
      ticksSimulated,
    });
    const holdPaused = Boolean(keepPaused);
    beginSeekLock(holdPaused || (!resumeIfEnded && Boolean(state.userPaused)), {
      preservePhotoCamera: Boolean(o.preservePhotoCamera),
      wasEnded: Boolean(o.wasEnded),
    });
    try {
      const usedCp = prepareStart?.()?.usedCheckpointLevel ?? null;
      while (getCurrentTick() < targetTick) {
        if (jobId !== activeJobId) return canceled(usedCp);
        if (stopWhen?.()) break;
        onBeforeSlice?.();
        const stepped = runChunkSlice({
          targetTick,
          stopWhen,
          getCurrentTick,
          stepOneTick,
          budgetMs,
          maxTicksPerChunk,
        });
        ticksSimulated += stepped;
        onProgress?.({ tick: getCurrentTick(), targetTick, ticksSimulated });
        if (!stepped || getCurrentTick() >= targetTick || stopWhen?.()) break;
        await yieldFn();
      }
      if (jobId !== activeJobId) return canceled(usedCp);
      const curTick = getCurrentTick();
      finishAndSync(!holdPaused && resumeIfEnded, Boolean(isAtEnd?.(curTick)));
      return {
        ok: true,
        canceled: false,
        tick: curTick,
        targetTick,
        usedCheckpointLevel: usedCp,
        ticksSimulated,
        elapsedMs: +(performance.now() - startMs).toFixed(2),
      };
    } catch (err) {
      if (jobId === activeJobId) (finishSeekLock(true, false, false), onAudioResync?.(state.simTime));
      throw err;
    }
  }

  return {
    run,
    cancel: (opts = null) => {
      activeJobId++;
      if (!seeking) return;
      if (opts?.keepAlive) {
        if (savedFromEnded) savedUserPaused = true;
        finishAndSync(false, false);
      } else finishSeekLock(true, false, false);
    },
    isSeeking: () => seeking,
  };
}

/**
 * Shared tick-seek and sector-seek operations parameterized over `replayController` or `replayRecorder`.
 * Uses `checkpoints.findBestForTick` to jump from the closest checkpoint or restart from tick 0.
 *
 * @param {Record<string, any>} cfg Seeker, checkpoint store, and controller-specific step/reset hooks.
 * @returns {{ seekToTick: (targetTick: number, opts?: Record<string, any>) => Promise<Record<string, any>>, seekToSector: (targetLevel: number, opts?: Record<string, any>) => Promise<Record<string, any>> }} Shared seek operations.
 */
export function createReplaySeekOps(cfg) {
  const { state, sim, checkpoints, seeker, notReadyReason, isReady, isEnded, getCurrentTick, getMaxTicks } = cfg;
  const { getStartLevel, stepOneTick, onReactivate, resetToZero, restoreEntry, onAfterTickSeek = null } = cfg;

  /**
   * @param {Record<string, any>} opts
   * @param {Record<string, any>} extra
   * @returns {Record<string, any>}
   */
  const baseOpts = (opts, extra) => ({
    getCurrentTick,
    stepOneTick,
    onProgress: opts.onProgress || null,
    budgetMs: opts.budgetMs,
    maxTicksPerChunk: opts.maxTicksPerChunk,
    yieldFrame: opts.yieldFrame,
    keepPaused: Boolean(opts.keepPaused),
    preservePhotoCamera: Boolean(opts.preservePhotoCamera),
    ...extra,
  });

  async function seekToTick(targetTick, opts = {}) {
    if (!isReady()) return { ok: false, reason: notReadyReason };
    const maxTicks = getMaxTicks();
    const clamped = Math.max(0, Math.min(targetTick | 0, maxTicks));
    const useCp = opts.useCheckpoints !== false && typeof sim.restoreSectorCheckpoint === 'function';
    const plan = useCp ? checkpoints.findBestForTick(clamped, getCurrentTick()) : { kind: 'restart', tick: 0 };
    const wasEnded = isEnded();
    const keepPaused = Boolean(opts.keepPaused);
    onReactivate(clamped, maxTicks);
    const res = await seeker.run(
      baseOpts(opts, {
        targetTick: clamped,
        wasEnded,
        isAtEnd: (cur) => cur >= maxTicks,
        prepareStart: () => {
          if (plan.kind === 'checkpoint')
            return (restoreEntry(plan.entry), { usedCheckpointLevel: plan.entry.level });
          if (plan.kind === 'restart') resetToZero();
          return { usedCheckpointLevel: null };
        },
        resumeIfEnded: !keepPaused && wasEnded && !state.userPaused,
      })
    );
    onAfterTickSeek?.(res, maxTicks);
    return res;
  }

  function prepSectorStart(lvl, baseLvl, useCp) {
    if (useCp) {
      for (let l = lvl - 1; l > baseLvl; l--) {
        if (!checkpoints.has(l)) continue;
        const cp = checkpoints.get(l);
        if ((state.level || 1) >= lvl || getCurrentTick() < cp.tick)
          return (restoreEntry(cp), { usedCheckpointLevel: cp.level });
        return { usedCheckpointLevel: null };
      }
    }
    if ((state.level || 1) >= lvl) resetToZero();
    return { usedCheckpointLevel: null };
  }

  async function seekToSector(targetLevel, opts = {}) {
    if (!isReady()) return { ok: false, reason: notReadyReason };
    const lvl = Math.max(MIN_SECTOR_LEVEL, Math.min(MAX_SECTOR_LEVEL, targetLevel | 0));
    const baseLvl = getStartLevel();
    if (lvl <= baseLvl) return seekToTick(0, opts);
    const useCp = opts.useCheckpoints !== false && typeof sim.restoreSectorCheckpoint === 'function';
    if (useCp && checkpoints.has(lvl)) return seekToTick(checkpoints.get(lvl).tick, opts);
    const wasEnded = isEnded();
    onReactivate(0, getMaxTicks());
    return seeker.run(
      baseOpts(opts, {
        targetTick: getMaxTicks(),
        wasEnded,
        stopWhen: () => (state.level || 1) >= lvl,
        prepareStart: () => prepSectorStart(lvl, baseLvl, useCp),
        resumeIfEnded: !opts.keepPaused && wasEnded && !state.userPaused,
      })
    );
  }

  return { seekToTick, seekToSector };
}
