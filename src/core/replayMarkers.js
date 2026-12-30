// @ts-check
import { LIVE_FLAG } from './replayFormat.js';

/** Maximum number of event markers serialized in `IBR2` `meta.events` (matches `IBR2_MAX_META_KEYS`). */
export const MAX_REPLAY_META_EVENTS = 64;
/** Hard upper bound on merged timeline marker pins rendered on the scrubber. */
export const MAX_TIMELINE_MARKERS = 256;
/** Minimum span in ticks between A and B loop points (`6` ticks = `0.1 s` at 60 Hz). */
export const MIN_LOOP_SPAN_TICKS = 6;

/** Canonical replay timeline marker kinds. */
export const REPLAY_MARKER_KIND = Object.freeze({
  SECTOR: 'sector',
  BOSS: 'boss',
  BOMB: 'bomb',
  HIT: 'hit',
  DEATH: 'death',
  RETRY: 'retry',
});

const ALLOWED_KINDS = new Set(Object.values(REPLAY_MARKER_KIND));
const FLAG_DEBOUNCE_TICKS = 6;
const META_DEDUP_TICKS = 4;
const MERGE_DEDUP_TICKS = 5;
const HIT_DEBOUNCE_TICKS = 180;
const CRIT_SHIELD_DROP = 15;
const CRIT_SHIELD_LOW = 30;
const MAX_LEVEL_NUM = 99;
const BOSS_FSM_STATES = new Set(['BOSS_APPROACH', 'BOSS_COMBAT']);
const DEATH_FSM_STATES = new Set(['DYING_DETONATE', 'GAME_OVER']);

const clampMaxTick = (totalTicks) => (Number.isFinite(totalTicks) && totalTicks > 0 ? Math.trunc(totalTicks) : 0);

function formatMmSs(ticks, tickHz) {
  const hz = Number.isFinite(tickHz) && tickHz > 0 ? tickHz : 60;
  const totalSec = Math.max(0, Math.floor((Number(ticks) || 0) / hz));
  return `${String(Math.floor(totalSec / 60)).padStart(2, '0')}:${String(totalSec % 60).padStart(2, '0')}`;
}

function normalizeMarkerEntry(raw, maxTick) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.k !== 'string' || !ALLOWED_KINDS.has(raw.k)) return null;
  if (!Number.isFinite(raw.t) || !Number.isInteger(raw.t)) return null;
  const t = Math.max(0, Math.min(maxTick, raw.t));
  if (Number.isFinite(raw.l) && Number.isInteger(raw.l)) {
    return { t, k: raw.k, l: Math.max(1, Math.min(MAX_LEVEL_NUM, raw.l)) };
  }
  return { t, k: raw.k };
}

function dedupeSortedMarkers(sorted, windowTicks, limit = Infinity) {
  /** @type {Array<{ t: number, k: string, l?: number }>} */
  const out = [];
  /** @type {Map<string, { t: number, k: string, l?: number }>} */
  const lastByKind = new Map();
  for (let i = 0; i < sorted.length; i++) {
    const m = sorted[i];
    const prev = lastByKind.get(m.k);
    if (prev && m.t - prev.t <= windowTicks) {
      if (prev.l === undefined && m.l !== undefined) prev.l = m.l;
      continue;
    }
    if (out.length >= limit) break;
    const copy = m.l !== undefined ? { t: m.t, k: m.k, l: m.l } : { t: m.t, k: m.k };
    out.push(copy);
    lastByKind.set(m.k, copy);
  }
  return out;
}

function appendCheckpointMarkers(markers, checkpoints, maxTick) {
  if (!Array.isArray(checkpoints)) return;
  for (let i = 0; i < checkpoints.length; i++) {
    const cp = checkpoints[i];
    if (!cp || !Number.isInteger(cp.level) || !Number.isInteger(cp.tick)) continue;
    if (cp.level >= 2 && cp.tick > 0 && cp.tick <= maxTick) {
      markers.push({ t: cp.tick, k: REPLAY_MARKER_KIND.SECTOR, l: Math.min(MAX_LEVEL_NUM, cp.level) });
    }
  }
}

function scanRisingFlags(markers, flagsCol, maxTick) {
  if (!flagsCol || maxTick <= 0) return;
  const n = Math.min(flagsCol.length || 0, maxTick);
  let prevBomb = false;
  let prevRetry = false;
  let lastBomb = -FLAG_DEBOUNCE_TICKS;
  let lastRetry = -FLAG_DEBOUNCE_TICKS;
  for (let i = 0; i < n; i++) {
    const f = flagsCol[i] | 0;
    const bomb = (f & LIVE_FLAG.BOMB) !== 0;
    if (bomb && !prevBomb && i - lastBomb >= FLAG_DEBOUNCE_TICKS) {
      markers.push({ t: i, k: REPLAY_MARKER_KIND.BOMB });
      lastBomb = i;
    }
    prevBomb = bomb;
    const retry = (f & LIVE_FLAG.RETRY_SECTOR) !== 0;
    if (retry && !prevRetry && i - lastRetry >= FLAG_DEBOUNCE_TICKS) {
      markers.push({ t: i, k: REPLAY_MARKER_KIND.RETRY });
      lastRetry = i;
    }
    prevRetry = retry;
  }
}

/**
 * Single-pass `< 1 ms` scanner extracting Nova Bomb, Retry, and Sector checkpoint markers
 * from an `IBR2` `flags` column.
 *
 * @param {ArrayLike<number> | null | undefined} flagsCol Per-tick `LIVE_FLAG` bitmask column.
 * @param {number} totalTicks Total replay duration in ticks.
 * @param {Array<{ level: number, tick: number }>} [checkpoints=[]] Known sector checkpoints.
 * @returns {Array<{ t: number, k: string, l?: number }>} Sorted timeline markers.
 */
export function scanIbr2FlagMarkers(flagsCol, totalTicks, checkpoints = []) {
  const maxTick = clampMaxTick(totalTicks);
  /** @type {Array<{ t: number, k: string, l?: number }>} */
  const markers = [];
  scanRisingFlags(markers, flagsCol, maxTick);
  appendCheckpointMarkers(markers, checkpoints, maxTick);
  return markers.sort((a, b) => a.t - b.t);
}

/**
 * Validates, clamps, deduplicates, sorts, and caps `meta.events` safely without throwing.
 *
 * @param {unknown} rawEvents Untrusted `meta.events` array.
 * @param {number} totalTicks Total replay duration in ticks.
 * @returns {Array<{ t: number, k: string, l?: number }>} Sanitized events capped at `MAX_REPLAY_META_EVENTS`.
 */
export function sanitizeReplayEvents(rawEvents, totalTicks) {
  if (!Array.isArray(rawEvents)) return [];
  const maxTick = clampMaxTick(totalTicks);
  /** @type {Array<{ t: number, k: string, l?: number }>} */
  const valid = [];
  for (let i = 0; i < rawEvents.length; i++) {
    const norm = normalizeMarkerEntry(rawEvents[i], maxTick);
    if (norm) valid.push(norm);
  }
  valid.sort((a, b) => a.t - b.t);
  return dedupeSortedMarkers(valid, META_DEDUP_TICKS, MAX_REPLAY_META_EVENTS);
}

/**
 * Merges multiple marker arrays (`[flagMarkers, metaMarkers, liveMarkers]`),
 * deduplicates same-kind entries within `5` ticks (preserving optional `l`), and sorts ascending.
 *
 * @param {Array<Array<any> | null | undefined>} sources Marker source arrays.
 * @param {number} totalTicks Total replay duration in ticks.
 * @returns {Array<{ t: number, k: string, l?: number }>} Merged compact markers array.
 */
export function mergeReplayMarkers(sources, totalTicks) {
  if (!Array.isArray(sources)) return [];
  const maxTick = clampMaxTick(totalTicks);
  /** @type {Array<{ t: number, k: string, l?: number }>} */
  const flat = [];
  for (let s = 0; s < sources.length; s++) {
    const list = sources[s];
    if (!Array.isArray(list)) continue;
    for (let i = 0; i < list.length; i++) {
      const norm = normalizeMarkerEntry(list[i], maxTick);
      if (norm) flat.push(norm);
    }
  }
  flat.sort((a, b) => a.t - b.t);
  return dedupeSortedMarkers(flat, MERGE_DEDUP_TICKS, MAX_TIMELINE_MARKERS);
}

const MARKER_PREFIX = Object.freeze({
  sector: 'S',
  boss: 'BOSS S',
  bomb: 'NOVA BOMB',
  hit: 'CRIT HIT',
  death: 'DEATH',
  retry: 'RETRY',
});

/**
 * Formats a human-readable tooltip/aria label for a replay timeline marker.
 *
 * @param {{ t: number, k: string, l?: number }} marker Marker entry.
 * @param {number} [tickHz=60] Simulation tick rate in Hz.
 * @returns {string} Formatted label (e.g. `BOSS S1 · 00:48`).
 */
export function formatMarkerLabel(marker, tickHz = 60) {
  const time = formatMmSs(marker?.t ?? 0, tickHz);
  const k = marker?.k;
  const pfx = MARKER_PREFIX[k];
  if (!pfx) return time;
  const lvl = Number.isInteger(marker?.l) ? marker.l : 1;
  return `${k === 'sector' || k === 'boss' ? pfx + lvl : pfx} · ${time}`;
}

/**
 * Creates a strictly read-only live event observer recording key sortie moments
 * (`sector`, `boss`, `hit`, `death`) without mutating simulation state or RNG.
 *
 * @returns {{ reset: () => void, truncateAfter: (tick: number) => void, observe: (tick: number, state: any) => void, getVersion: () => number, getEvents: () => Array<{ t: number, k: string, l?: number }> }}
 */
export function createLiveEventTracker() {
  /** @type {Array<{ t: number, k: string, l?: number }>} */
  let events = [];
  let version = 0;
  let initialized = false;
  let prevLevel = 0;
  let prevFsm = '';
  /** @type {number | null} */
  let prevShield = null;
  let prevDestroyed = false;
  let lastHitTick = -HIT_DEBOUNCE_TICKS;
  let bossEmittedLevel = 0;

  const push = (t, k, l) => {
    if (events.length < MAX_REPLAY_META_EVENTS) {
      events.push({ t, k, l });
      version++;
    }
  };

  function reset() {
    events = [];
    version++;
    initialized = false;
    prevLevel = 0;
    prevFsm = '';
    prevShield = null;
    prevDestroyed = false;
    lastHitTick = -HIT_DEBOUNCE_TICKS;
    bossEmittedLevel = 0;
  }

  function truncateAfter(tick) {
    const cutoff = Number.isFinite(tick) ? Math.max(0, Math.trunc(tick)) : 0;
    let kept = 0;
    let maxBossLvl = 0;
    let lastHit = -HIT_DEBOUNCE_TICKS;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.t <= cutoff) {
        events[kept++] = ev;
        if (ev.k === REPLAY_MARKER_KIND.BOSS && Number.isInteger(ev.l) && ev.l > maxBossLvl) maxBossLvl = ev.l;
        if (ev.k === REPLAY_MARKER_KIND.HIT && ev.t > lastHit) lastHit = ev.t;
      }
    }
    if (kept !== events.length) {
      events.length = kept;
      version++;
    }
    initialized = false;
    prevFsm = '';
    prevShield = null;
    prevDestroyed = false;
    bossEmittedLevel = maxBossLvl;
    lastHitTick = lastHit;
  }

  const isCritDrop = (prev, cur) =>
    cur !== null &&
    prev !== null &&
    (prev - cur >= CRIT_SHIELD_DROP || (prev >= CRIT_SHIELD_LOW && cur < CRIT_SHIELD_LOW));
  const isDeathEdge = (fsm, destroyed) =>
    (DEATH_FSM_STATES.has(fsm) && !DEATH_FSM_STATES.has(prevFsm)) || (destroyed && !prevDestroyed);

  function observe(tick, state) {
    if (!state || !Number.isInteger(tick) || tick < 0) return;
    const lvl = Number.isInteger(state.level) && state.level > 0 ? Math.min(MAX_LEVEL_NUM, state.level) : 1;
    const fsm = typeof state.fsm?.current === 'string' ? state.fsm.current : '';
    const shield = Number.isFinite(state.shield) ? state.shield : null;
    const destroyed = Boolean(state.shipDestroyed);

    if (initialized && lvl > prevLevel && tick > 0) push(tick, REPLAY_MARKER_KIND.SECTOR, lvl);
    if (BOSS_FSM_STATES.has(fsm) && fsm !== prevFsm && bossEmittedLevel !== lvl) {
      push(tick, REPLAY_MARKER_KIND.BOSS, lvl);
      bossEmittedLevel = lvl;
    }
    if (initialized && !destroyed && isCritDrop(prevShield, shield) && tick - lastHitTick >= HIT_DEBOUNCE_TICKS) {
      push(tick, REPLAY_MARKER_KIND.HIT, lvl);
      lastHitTick = tick;
    }
    if (initialized && isDeathEdge(fsm, destroyed)) push(tick, REPLAY_MARKER_KIND.DEATH, lvl);

    prevLevel = lvl;
    prevFsm = fsm;
    prevShield = shield;
    prevDestroyed = destroyed;
    initialized = true;
  }

  return {
    reset,
    truncateAfter,
    observe,
    getVersion: () => version,
    getEvents: () => events.map((e) => (e.l !== undefined ? { t: e.t, k: e.k, l: e.l } : { t: e.t, k: e.k })),
  };
}

/**
 * Clamps and normalizes optional A/B loop markers within `[0, totalTicks]`.
 * Swaps `A` and `B` when `B < A` and reports `hasRange` only when span `>= MIN_LOOP_SPAN_TICKS`.
 *
 * @param {number | null | undefined} loopA Candidate loop start tick.
 * @param {number | null | undefined} loopB Candidate loop end tick.
 * @param {number} totalTicks Total replay duration in ticks.
 * @returns {{ loopA: number | null, loopB: number | null, hasRange: boolean }}
 */
export function normalizeLoopRange(loopA, loopB, totalTicks) {
  const maxTick = clampMaxTick(totalTicks);
  let a = Number.isFinite(loopA) ? Math.max(0, Math.min(maxTick, Math.round(Number(loopA)))) : null;
  let b = Number.isFinite(loopB) ? Math.max(0, Math.min(maxTick, Math.round(Number(loopB)))) : null;
  if (a !== null && b !== null && b < a) {
    const tmp = a;
    a = b;
    b = tmp;
  }
  const hasRange = a !== null && b !== null && b - a >= MIN_LOOP_SPAN_TICKS;
  return { loopA: a, loopB: b, hasRange };
}
