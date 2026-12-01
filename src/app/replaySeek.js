import {
  SECTOR_CHECKPOINT_BYTES,
  base64ToCheckpointBytes,
  checkpointBytesToBase64,
  decodeSectorCheckpoint,
} from '../core/sectorCheckpoint.js';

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

  function set(level, bytes) {
    if (!bytes || bytes.byteLength !== SECTOR_CHECKPOINT_BYTES) return null;
    const snap = decodeSectorCheckpoint(bytes);
    const lvl = level || snap.level;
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

  function importBase64Map(map) {
    if (!map || typeof map !== 'object') return 0;
    let count = 0;
    for (const [k, b64] of Object.entries(map)) {
      if (typeof b64 !== 'string' || b64.length === 0) continue;
      try {
        const bytes = base64ToCheckpointBytes(b64);
        const lvl = Number(k) || 0;
        if (set(lvl, bytes)) count++;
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
  setSilentSeek = () => {},
  onAudioResync = () => {},
  onCutSeeked = () => {},
  getLoopRef = () => null,
}) {
  let activeJobId = 0;
  let seeking = false;
  let savedUserPaused = null;
  let savedDebugPaused = null;

  function beginSeekLock() {
    if (!seeking) {
      savedUserPaused = Boolean(state.userPaused);
      savedDebugPaused = Boolean(state.debugClockPaused);
    }
    seeking = true;
    state.debugClockPaused = true;
    setSilentSeek(true);
  }

  function finishSeekLock(restorePaused, forcePlay) {
    setSilentSeek(false);
    seeking = false;
    if (restorePaused && savedUserPaused !== null) {
      state.userPaused = forcePlay ? false : savedUserPaused;
      state.debugClockPaused = forcePlay ? false : savedDebugPaused;
    }
    savedUserPaused = null;
    savedDebugPaused = null;
  }

  function cancel() {
    activeJobId++;
    if (seeking) finishSeekLock(true, false);
  }

  async function run({
    targetTick,
    stopWhen = null,
    getCurrentTick,
    stepOneTick,
    prepareStart,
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

    beginSeekLock();
    try {
      const startInfo = prepareStart?.() || {};
      usedCheckpointLevel = startInfo.usedCheckpointLevel ?? null;
      while (getCurrentTick() < targetTick) {
        if (jobId !== activeJobId) {
          return {
            ok: false,
            canceled: true,
            tick: getCurrentTick(),
            targetTick,
            usedCheckpointLevel,
            ticksSimulated,
          };
        }
        if (stopWhen && stopWhen()) break;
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
        if (stepped === 0 || getCurrentTick() >= targetTick || (stopWhen && stopWhen())) break;
        await yieldFn();
      }
      if (jobId !== activeJobId) {
        return {
          ok: false,
          canceled: true,
          tick: getCurrentTick(),
          targetTick,
          usedCheckpointLevel,
          ticksSimulated,
        };
      }
      sim.savePrevState?.();
      if (scene?.updateMatrixWorld) scene.updateMatrixWorld(true);
      finishSeekLock(true, resumeIfEnded);
      onAudioResync?.(state.simTime);
      onCutSeeked?.();
      getLoopRef?.()?.flushResumeClock?.();
      return {
        ok: true,
        canceled: false,
        tick: getCurrentTick(),
        targetTick,
        usedCheckpointLevel,
        ticksSimulated,
        elapsedMs: +(performance.now() - startMs).toFixed(2),
      };
    } catch (err) {
      if (jobId === activeJobId) finishSeekLock(true, false);
      throw err;
    }
  }

  return {
    run,
    cancel,
    isSeeking: () => seeking,
  };
}
