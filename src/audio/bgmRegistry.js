// @ts-check
/** Canonical registry and universal loader (Browser fetch + Node fs) for Standard MIDI BGM assets. */
import { parseMidiScore } from './midiParser.js';

/**
 * @typedef {'phase1' | 'boss1' | 'level2' | 'boss2' | 'level3' | 'boss3'} BgmScoreKey
 * @typedef {[BgmScoreKey, string, string, string, string | null, number, number, number]} BgmScoreRow
 * @typedef {{
 *   key: BgmScoreKey,
 *   id: string,
 *   label: string,
 *   url: string,
 *   prefetchKey: string | null,
 *   ppq: number,
 *   bpm: number,
 *   totalTicks: number
 * }} BgmScoreSpec
 * @typedef {{ ppq: number, bpm: number, totalTicks: number }} BgmTimingMeta
 */

/** @type {readonly BgmScoreRow[]} */
const SCORE_ROWS = [
  [
    'phase1',
    'sector1_corridor',
    'Sector 01 — Corridor',
    'assets/bgm/level1.mid',
    '__PHASE1_MIDI_PROMISE__',
    256,
    162,
    100609,
  ],
  ['boss1', 'sector1_boss', 'Sector 01 — Boss Iron Bastion', 'assets/bgm/boss1.mid', null, 192, 160, 54528],
  [
    'level2',
    'sector2_corridor',
    'Sector 02 — Corridor Red Canyon',
    'assets/bgm/level2.mid',
    null,
    120,
    128,
    37450,
  ],
  ['boss2', 'sector2_boss', 'Sector 02 — Boss Canyon Goliath', 'assets/bgm/boss2.mid', null, 120, 88, 15360],
  [
    'level3',
    'sector3_corridor',
    'Sector 03 — Corridor Guiana Amazon',
    'assets/bgm/level3.mid',
    null,
    120,
    116,
    7680,
  ],
  ['boss3', 'sector3_boss', 'Sector 03 — Boss Mecha-Boa', 'assets/bgm/boss3.mid', null, 120, 152, 7680],
];

/** Ordered canonical BGM score keys across Sectors 1–3 (corridor & boss). @type {readonly BgmScoreKey[]} */
export const BGM_SCORE_KEYS = Object.freeze(SCORE_ROWS.map((r) => r[0]));

/** Metadata table keyed by {@link BgmScoreKey} with URL, boot-prefetch key, PPQ, BPM, and total ticks. @type {Readonly<Record<BgmScoreKey, Readonly<BgmScoreSpec>>>} */
export const BGM_SCORE_SPECS = Object.freeze(
  /** @type {Record<BgmScoreKey, Readonly<BgmScoreSpec>>} */ (
    Object.fromEntries(
      SCORE_ROWS.map(([key, id, label, url, prefetchKey, ppq, bpm, totalTicks]) => [
        key,
        Object.freeze({ key, id, label, url, prefetchKey, ppq, bpm, totalTicks }),
      ])
    )
  )
);

/** Compact timing metadata (`ppq`, `bpm`, `totalTicks`) keyed by {@link BgmScoreKey} for duration fallbacks before score hydration. @type {Readonly<Record<BgmScoreKey, Readonly<BgmTimingMeta>>>} */
export const BGM_TIMING_META = Object.freeze(
  /** @type {Record<BgmScoreKey, Readonly<BgmTimingMeta>>} */ (
    Object.fromEntries(
      SCORE_ROWS.map(([k, , , , , ppq, bpm, totalTicks]) => [k, Object.freeze({ ppq, bpm, totalTicks })])
    )
  )
);

const getNodeFs = () =>
  typeof (/** @type {any} */ (globalThis).process?.getBuiltinModule) === 'function'
    ? /** @type {any} */ (globalThis).process.getBuiltinModule('node:fs')
    : null;

/**
 * Load raw binary audio bytes from boot prefetch promise (Browser), local filesystem (Node), or `fetch`.
 * @param {string} relUrl Asset path relative to project root.
 * @param {string | null} prefetchKey Optional `window[prefetchKey]` promise populated in `<head>` boot prefetch.
 * @param {typeof globalThis.fetch} [fetchImpl] Fetch implementation used in Browser or overridden URL mode.
 * @param {string | null} [urlOverride] Optional explicit URL bypassing boot prefetch and Node `fs`.
 * @returns {Promise<ArrayBuffer | Uint8Array>} Raw asset bytes.
 */
export async function fetchAudioAssetBytes(relUrl, prefetchKey, fetchImpl = globalThis.fetch, urlOverride = null) {
  const win = /** @type {Record<string, any> | undefined} */ (/** @type {unknown} */ (globalThis.window));
  if (!urlOverride && prefetchKey && win?.[prefetchKey]) {
    const prefetched = await win[prefetchKey].catch(() => null);
    win[prefetchKey] = null;
    if (prefetched?.byteLength > 0) return prefetched;
  }
  const fs = getNodeFs();
  if (fs && !urlOverride) return fs.promises.readFile(new URL(`../../${relUrl}`, import.meta.url));
  const targetUrl = urlOverride || relUrl;
  if (typeof fetchImpl !== 'function') throw new Error(`No fetch implementation available for ${targetUrl}`);
  const res = await fetchImpl(targetUrl);
  if (!res?.ok) throw new Error(`Failed to fetch ${targetUrl} (HTTP ${res?.status ?? 'ERR'})`);
  return res.arrayBuffer();
}

/**
 * Synchronously read and parse a MIDI BGM score from disk under Node.js (`null` in browsers or unknown keys).
 * @param {BgmScoreKey | string} key Canonical score key.
 * @returns {import('./midiParser.js').MidiScore | null} Parsed MIDI score, or `null` outside Node.
 */
export function readMidiScoreSyncNode(key) {
  const spec = BGM_SCORE_SPECS[/** @type {BgmScoreKey} */ (key)];
  const fs = spec && getNodeFs();
  return fs ? parseMidiScore(fs.readFileSync(new URL(`../../${spec.url}`, import.meta.url))) : null;
}

/**
 * Fetch raw Standard MIDI bytes for a registered BGM score key.
 * @param {BgmScoreKey | string} key Canonical score key.
 * @param {typeof globalThis.fetch} [fetchImpl] Fetch implementation.
 * @param {string | null} [urlOverride] Optional explicit URL override.
 * @returns {Promise<ArrayBuffer | Uint8Array>} Raw SMF bytes.
 */
export async function fetchMidiScoreBytes(key, fetchImpl = globalThis.fetch, urlOverride = null) {
  const spec = BGM_SCORE_SPECS[/** @type {BgmScoreKey} */ (key)];
  if (!spec) throw new Error(`Unknown BGM score key: ${key}`);
  return fetchAudioAssetBytes(spec.url, spec.prefetchKey, fetchImpl, urlOverride);
}

/**
 * Fetch and parse a Standard MIDI BGM score into packed Iron Bastion track events.
 * @param {BgmScoreKey | string} key Canonical score key.
 * @param {typeof globalThis.fetch} [fetchImpl] Fetch implementation.
 * @param {string | null} [urlOverride] Optional explicit URL override.
 * @returns {Promise<import('./midiParser.js').MidiScore>} Parsed MIDI score.
 */
export const loadMidiScore = async (key, fetchImpl = globalThis.fetch, urlOverride = null) =>
  parseMidiScore(await fetchMidiScoreBytes(key, fetchImpl, urlOverride));
