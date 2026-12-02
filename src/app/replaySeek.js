import {
  SECTOR_CHECKPOINT_BYTES,
  base64ToCheckpointBytes,
  checkpointBytesToBase64,
  decodeSectorCheckpoint,
} from '../core/sectorCheckpoint.js';
import { SESSION_EVENT, syncLegacySessionFlags } from '../core/sessionFsm.js';

const DEFAULT_CHUNK_BUDGET_MS = 10;
const DEFAULT_MAX_TICKS_PER_CHUNK = 360;

/**
 * In-memory store for compact 192-byte sector-boundary checkpoints (S1/S2/S3).
 * Chooses the minimal fast-forward start point (current tick, nearest boundary <= target, or tick 0).
 */
export function createCheckpointStore() {
  const byLevel = new Map();

  function clear() {
    byLevel.clear();
  }

  function set(level, bytes, { maxTick = Infinity, minLevel = 1 } = {}) {
    if (!bytes || bytes.byteLength !== SECTOR_CHECKPOINT_BYTES) return null;
    const snap = decodeSectorCheckpoint(bytes);
    const lvl = level || snap.level;
    if (lvl < 1 || lvl > 3 || lvl !== snap.level || lvl < minLevel || snap.tick > maxTick) {
      return null;
    }
    const copy = new Uint8Array(bytes);
    const entry = { level: lvl, tick: snap.tick, bytes: copy };
    byLevel.set(lvl, entry);
    return entry;
  }

  function get(level) {
    return byLevel.get(level) || null;
  }

  function list() {
    return Array.from(byLevel.values())
      .sort((a, b) => a.tick - b.tick)
      .map((e) => ({ level: e.level, tick: e.tick, bytes: e.bytes.byteLength }));
  }

  function findBestForTick(targetTick, currentTick) {
    let best = null;
    for (const entry of byLevel.values()) {
      if (entry.tick <= targetTick && (!best || entry.tick > best.tick)) best = entry;
    }
    if (targetTick >= currentTick) {
      if (best && best.tick > currentTick) return { kind: 'checkpoint', entry: best };
      return { kind: 'current', tick: currentTick };
    }
    if (best) return { kind: 'checkpoint', entry: best };
    return { kind: 'restart', tick: 0 };
  }

  function exportBase64Map() {
    if (byLevel.size === 0) return null;
    const out = {};
    for (const [lvl, entry] of byLevel.entries()) {
      out[String(lvl)] = checkpointBytesToBase64(entry.bytes);
    }
    return out;
  }

  function importBase64Map(map, opts = {}) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return 0;
    let count = 0;
    for (const k of Object.keys(map)) {
      if (!/^[1-3]$/.test(k)) continue;
      const b64 = map[k];
      if (typeof b64 !== 'string' || b64.length === 0) continue;
      try {
        const bytes = base64ToCheckpointBytes(b64);
        if (set(Number(k), bytes, opts)) count++;
      } catch {
        // Ignore corrupt/incompatible checkpoint entries gracefully; will recapture on demand.
      }
    }
    return count;
  }

  return {
    clear,
    set,
    get,
    has: (level) => byLevel.has(level),
    list,
    findBestForTick,
    exportBase64Map,
    importBase64Map,
  };
}

function defaultYieldFrame() {
  if (typeof requestAnimationFrame === 'function') {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function runChunkSlice({ targetTick, stopWhen, getCurrentTick, stepOneTick, budgetMs, maxTicksPerChunk }) {
  const t0 = performance.now();
  let ticks = 0;
  while (ticks < maxTicksPerChunk && getCurrentTick() < targetTick) {
    if (stopWhen && stopWhen()) break;
    const keep = stepOneTick();
    ticks++;
    if (!keep) break;
    if (budgetMs > 0 && performance.now() - t0 >= budgetMs) break;
  }
  return ticks;
}

/**
 * Shared chunked silent seek runner with cancellation tokens (rapid scrubber drags),
 * bounded frame budgets (0 UI freeze), and Suite 3 WebAudio resync hygiene.
 */
export function createChunkedSeeker({
  state,
  sim,
  scene = null,
  sessionFsm = null,
  onBeforeSeek = null,
  setSilentSeek = () => {},
  onAudioResync = () => {},
  onCutSeeked = () => {},
  getLoopRef = () => null,
}) {
  let activeJobId = 0;
  let seeking = false;
  let savedUserPaused = null;
  let savedDebugPaused = null;

  function beginSeekLock(keepPaused = false) {
    onBeforeSeek?.();
    if (!seeking) {
      savedUserPaused = Boolean(state.userPaused);
      savedDebugPaused = Boolean(state.debugClockPaused);
    }
    seeking = true;
    sessionFsm?.dispatch?.(SESSION_EVENT.BEGIN_SEEK, { keepPaused });
    state.debugClockPaused = true;
    setSilentSeek(true);
  }

  function finishSeekLock(restorePaused, forcePlay, atEnd = false) {
    setSilentSeek(false);
    seeking = false;
    const nextUserPaused = forcePlay ? false : Boolean(savedUserPaused);
    if (sessionFsm) {
      sessionFsm.dispatch(SESSION_EVENT.SEEK_DONE, { atEnd: Boolean(atEnd), paused: nextUserPaused });
    } else if (restorePaused && savedUserPaused !== null) {
      syncLegacySessionFlags(state, { userPaused: nextUserPaused });
    }
    if (restorePaused && savedDebugPaused !== null) {
      state.debugClockPaused = atEnd ? true : forcePlay ? false : savedDebugPaused;
    }
    savedUserPaused = null;
    savedDebugPaused = null;
  }

  function cancel() {
    activeJobId++;
    if (seeking) finishSeekLock(true, false, false);
  }

  function buildCanceledResult(tick, targetTick, usedCheckpointLevel, ticksSimulated) {
    return { ok: false, canceled: true, tick, targetTick, usedCheckpointLevel, ticksSimulated };
  }

  function finalizeCompletedSeek(
    getCurrentTick,
    isAtEnd,
    resumeIfEnded,
    targetTick,
    usedCheckpointLevel,
    ticksSimulated,
    startMs
  ) {
    sim.savePrevState?.();
    if (scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
    const curTick = getCurrentTick();
    finishSeekLock(true, resumeIfEnded, Boolean(isAtEnd?.(curTick)));
    onAudioResync?.(state.simTime);
    onCutSeeked?.();
    getLoopRef?.()?.flushResumeClock?.();
    return {
      ok: true,
      canceled: false,
      tick: curTick,
      targetTick,
      usedCheckpointLevel,
      ticksSimulated,
      elapsedMs: +(performance.now() - startMs).toFixed(2),
    };
  }

  async function run({
    targetTick,
    stopWhen = null,
    getCurrentTick,
    stepOneTick,
    prepareStart,
    isAtEnd = null,
    onProgress = null,
    budgetMs = DEFAULT_CHUNK_BUDGET_MS,
    maxTicksPerChunk = DEFAULT_MAX_TICKS_PER_CHUNK,
    yieldFrame = null,
    resumeIfEnded = false,
  }) {
    const jobId = ++activeJobId;
    const startMs = performance.now();
    const yieldFn = typeof yieldFrame === 'function' ? yieldFrame : defaultYieldFrame;
    let ticksSimulated = 0;
    let usedCheckpointLevel = null;

    beginSeekLock(!resumeIfEnded && Boolean(state.userPaused));
    try {
      const startInfo = prepareStart?.() || {};
      usedCheckpointLevel = startInfo.usedCheckpointLevel ?? null;
      while (getCurrentTick() < targetTick) {
        if (jobId !== activeJobId) {
          return buildCanceledResult(getCurrentTick(), targetTick, usedCheckpointLevel, ticksSimulated);
        }
        if (stopWhen?.()) break;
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
        if (stepped === 0 || getCurrentTick() >= targetTick || stopWhen?.()) break;
        await yieldFn();
      }
      if (jobId !== activeJobId) {
        return buildCanceledResult(getCurrentTick(), targetTick, usedCheckpointLevel, ticksSimulated);
      }
      return finalizeCompletedSeek(
        getCurrentTick,
        isAtEnd,
        resumeIfEnded,
        targetTick,
        usedCheckpointLevel,
        ticksSimulated,
        startMs
      );
    } catch (err) {
      if (jobId === activeJobId) finishSeekLock(true, false, false);
      throw err;
    }
  }

  return {
    run,
    cancel,
    isSeeking: () => seeking,
  };
}
