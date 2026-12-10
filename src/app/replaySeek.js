import {
  SECTOR_CHECKPOINT_BYTES,
  base64ToCheckpointBytes,
  checkpointBytesToBase64,
  decodeSectorCheckpoint,
} from '../core/sectorCheckpoint.js';
import { SESSION_EVENT, syncLegacySessionFlags } from '../core/sessionFsm.js';

const DEFAULT_CHUNK_BUDGET_MS = 10;
const DEFAULT_MAX_TICKS_PER_CHUNK = 360;

export function createCheckpointStore() {
  const byLevel = new Map();
  function set(level, bytes, { maxTick = Infinity, minLevel = 1 } = {}) {
    if (!bytes || bytes.byteLength !== SECTOR_CHECKPOINT_BYTES) return null;
    const snap = decodeSectorCheckpoint(bytes);
    const lvl = level || snap.level;
    if (lvl < 1 || lvl > 3 || lvl !== snap.level || lvl < minLevel || snap.tick > maxTick) return null;
    const entry = { level: lvl, tick: snap.tick, bytes: new Uint8Array(bytes) };
    byLevel.set(lvl, entry);
    return entry;
  }
  function findBestForTick(targetTick, currentTick) {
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
      if (!/^[1-3]$/.test(k) || typeof map[k] !== 'string' || !map[k].length) continue;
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
      const out = {};
      for (const [lvl, e] of byLevel.entries()) out[String(lvl)] = checkpointBytesToBase64(e.bytes);
      return out;
    },
    importBase64Map,
  };
}

const defaultYield = () =>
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

export function createChunkedSeeker(cfg) {
  const { state, sim, scene = null, sessionFsm = null, onBeforeSeek = null } = cfg;
  const {
    setSilentSeek = () => {},
    onAudioResync = () => {},
    onCutSeeked = () => {},
    getLoopRef = () => null,
  } = cfg;
  let activeJobId = 0,
    seeking = false,
    savedUserPaused = null,
    savedDebugPaused = null;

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
    if (sessionFsm)
      sessionFsm.dispatch(SESSION_EVENT.SEEK_DONE, { atEnd: Boolean(atEnd), paused: nextUserPaused });
    else if (restorePaused && savedUserPaused !== null)
      syncLegacySessionFlags(state, { userPaused: nextUserPaused });
    if (restorePaused && savedDebugPaused !== null)
      state.debugClockPaused = atEnd ? true : forcePlay ? false : savedDebugPaused;
    savedUserPaused = savedDebugPaused = null;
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
    beginSeekLock(!resumeIfEnded && Boolean(state.userPaused));
    try {
      const usedCp = prepareStart?.()?.usedCheckpointLevel ?? null;
      while (getCurrentTick() < targetTick) {
        if (jobId !== activeJobId) return canceled(usedCp);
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
        if (!stepped || getCurrentTick() >= targetTick || stopWhen?.()) break;
        await yieldFn();
      }
      if (jobId !== activeJobId) return canceled(usedCp);
      sim.savePrevState?.();
      scene?.updateMatrixWorld?.(true);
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
        usedCheckpointLevel: usedCp,
        ticksSimulated,
        elapsedMs: +(performance.now() - startMs).toFixed(2),
      };
    } catch (err) {
      if (jobId === activeJobId) finishSeekLock(true, false, false);
      throw err;
    }
  }

  return {
    run,
    cancel: () => {
      activeJobId++;
      if (seeking) finishSeekLock(true, false, false);
    },
    isSeeking: () => seeking,
  };
}

export function createReplaySeekOps(cfg) {
  const { state, sim, checkpoints, seeker, notReadyReason, isReady, isEnded, getCurrentTick, getMaxTicks } = cfg;
  const { getStartLevel, stepOneTick, onReactivate, resetToZero, restoreEntry, onAfterTickSeek = null } = cfg;

  const baseOpts = (opts, extra) => ({
    getCurrentTick,
    stepOneTick,
    onProgress: opts.onProgress || null,
    budgetMs: opts.budgetMs,
    maxTicksPerChunk: opts.maxTicksPerChunk,
    yieldFrame: opts.yieldFrame,
    ...extra,
  });

  async function seekToTick(targetTick, opts = {}) {
    if (!isReady()) return { ok: false, reason: notReadyReason };
    const maxTicks = getMaxTicks();
    const clamped = Math.max(0, Math.min(targetTick | 0, maxTicks));
    const useCp = opts.useCheckpoints !== false && typeof sim.restoreSectorCheckpoint === 'function';
    const plan = useCp ? checkpoints.findBestForTick(clamped, getCurrentTick()) : { kind: 'restart', tick: 0 };
    const wasEnded = isEnded();
    onReactivate(clamped, maxTicks);
    const res = await seeker.run(
      baseOpts(opts, {
        targetTick: clamped,
        isAtEnd: (cur) => cur >= maxTicks,
        prepareStart: () => {
          if (plan.kind === 'checkpoint')
            return (restoreEntry(plan.entry), { usedCheckpointLevel: plan.entry.level });
          if (plan.kind === 'restart') resetToZero();
          return { usedCheckpointLevel: null };
        },
        resumeIfEnded: wasEnded && !state.userPaused,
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
    const lvl = Math.max(1, Math.min(3, targetLevel | 0));
    const baseLvl = getStartLevel();
    if (lvl <= baseLvl) return seekToTick(0, opts);
    const useCp = opts.useCheckpoints !== false && typeof sim.restoreSectorCheckpoint === 'function';
    if (useCp && checkpoints.has(lvl)) return seekToTick(checkpoints.get(lvl).tick, opts);
    const wasEnded = isEnded();
    onReactivate(0, getMaxTicks());
    return seeker.run(
      baseOpts(opts, {
        targetTick: getMaxTicks(),
        stopWhen: () => (state.level || 1) >= lvl,
        prepareStart: () => prepSectorStart(lvl, baseLvl, useCp),
        resumeIfEnded: wasEnded && !state.userPaused,
      })
    );
  }

  return { seekToTick, seekToSector };
}
