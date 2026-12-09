/**
 * Canonical registry and universal loader (Browser fetch + Node fs) for Standard MIDI BGM assets.
 *
 * - Browser: fetches `assets/bgm/<key>.mid` (reusing `window.__PHASE1_MIDI_PROMISE__` from `bootPrefetch.js`).
 * - Node >= 24 (tests, ST4D, headless replays): reads via `process.getBuiltinModule('node:fs')` with
 *   zero static Node imports so Rolldown browser bundles stay 100% browser-clean.
 * - `BGM_TIMING_META`: 6-line static timing table guarantees exact `loopDurSec` at tick 0 even before
 *   async `.mid` fetch resolves (determinism lock for IBR2 replays).
 */
import { parseMidiScore } from './midiParser.js';

export const BGM_SCORE_KEYS = Object.freeze(['phase1', 'boss1', 'level2', 'boss2', 'level3', 'boss3']);

export const BGM_SCORE_SPECS = Object.freeze({
  phase1: Object.freeze({
    key: 'phase1',
    id: 'sector1_corridor',
    label: 'Sector 01 — Corridor',
    url: 'assets/bgm/phase1.mid',
    prefetchKey: '__PHASE1_MIDI_PROMISE__',
    ppq: 256,
    bpm: 162,
    totalTicks: 100609,
  }),
  boss1: Object.freeze({
    key: 'boss1',
    id: 'sector1_boss',
    label: 'Sector 01 — Boss Iron Bastion',
    url: 'assets/bgm/boss1.mid',
    prefetchKey: null,
    ppq: 192,
    bpm: 160,
    totalTicks: 54528,
  }),
  level2: Object.freeze({
    key: 'level2',
    id: 'sector2_corridor',
    label: 'Sector 02 — Corridor Red Canyon',
    url: 'assets/bgm/level2.mid',
    prefetchKey: null,
    ppq: 120,
    bpm: 128,
    totalTicks: 37450,
  }),
  boss2: Object.freeze({
    key: 'boss2',
    id: 'sector2_boss',
    label: 'Sector 02 — Boss Canyon Goliath',
    url: 'assets/bgm/boss2.mid',
    prefetchKey: null,
    ppq: 120,
    bpm: 88,
    totalTicks: 15360,
  }),
  level3: Object.freeze({
    key: 'level3',
    id: 'sector3_corridor',
    label: 'Sector 03 — Corridor Guiana Amazon',
    url: 'assets/bgm/level3.mid',
    prefetchKey: null,
    ppq: 120,
    bpm: 116,
    totalTicks: 7680,
  }),
  boss3: Object.freeze({
    key: 'boss3',
    id: 'sector3_boss',
    label: 'Sector 03 — Boss Mecha-Boa',
    url: 'assets/bgm/boss3.mid',
    prefetchKey: null,
    ppq: 120,
    bpm: 152,
    totalTicks: 7680,
  }),
});

export const BGM_TIMING_META = Object.freeze(
  Object.fromEntries(
    BGM_SCORE_KEYS.map((key) => {
      const s = BGM_SCORE_SPECS[key];
      return [key, Object.freeze({ ppq: s.ppq, bpm: s.bpm, totalTicks: s.totalTicks })];
    })
  )
);

function getNodeFs() {
  return typeof globalThis.process?.getBuiltinModule === 'function'
    ? globalThis.process.getBuiltinModule('node:fs')
    : null;
}

function resolveNodeMidiUrl(relUrl) {
  return new URL(`../../${relUrl}`, import.meta.url);
}

/**
 * Synchronously reads and parses a MIDI score when running in Node.js (returns `null` in browsers).
 * Keeps headless simulation/unit tests synchronous without bundling any JS score data.
 */
export function readMidiScoreSyncNode(key) {
  const spec = BGM_SCORE_SPECS[key];
  if (!spec) return null;
  const fs = getNodeFs();
  if (!fs) return null;
  const buf = fs.readFileSync(resolveNodeMidiUrl(spec.url));
  return parseMidiScore(buf);
}

/**
 * Fetches raw `.mid` bytes for a BGM score key (Browser fetch / bootPrefetch, or Node fs fallback).
 * @param {string} key
 * @param {typeof fetch} [fetchImpl]
 * @param {string|null} [urlOverride]
 * @returns {Promise<ArrayBuffer|Uint8Array>}
 */
export async function fetchMidiScoreBytes(key, fetchImpl = globalThis.fetch, urlOverride = null) {
  const spec = BGM_SCORE_SPECS[key];
  if (!spec) throw new Error(`Unknown BGM score key: ${key}`);

  const win = globalThis.window;
  if (!urlOverride && spec.prefetchKey && win && win[spec.prefetchKey]) {
    const prefetched = await win[spec.prefetchKey].catch(() => null);
    win[spec.prefetchKey] = null;
    if (prefetched && prefetched.byteLength > 0) return prefetched;
  }

  const fs = getNodeFs();
  if (fs && !urlOverride) {
    return fs.promises.readFile(resolveNodeMidiUrl(spec.url));
  }

  const targetUrl = urlOverride || spec.url;
  if (typeof fetchImpl !== 'function') {
    throw new Error(`No fetch implementation available for ${targetUrl}`);
  }
  const res = await fetchImpl(targetUrl);
  if (!res || !res.ok) {
    throw new Error(`Failed to fetch ${targetUrl} (HTTP ${res?.status ?? 'ERR'})`);
  }
  return res.arrayBuffer();
}

/**
 * Loads and parses a Standard MIDI BGM score asynchronously.
 * @param {string} key
 * @param {typeof fetch} [fetchImpl]
 * @param {string|null} [urlOverride]
 */
export async function loadMidiScore(key, fetchImpl = globalThis.fetch, urlOverride = null) {
  const bytes = await fetchMidiScoreBytes(key, fetchImpl, urlOverride);
  return parseMidiScore(bytes);
}
