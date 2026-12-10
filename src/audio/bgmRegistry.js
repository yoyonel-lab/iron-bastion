/** Canonical registry and universal loader (Browser fetch + Node fs) for Standard MIDI BGM assets. */
import { parseMidiScore } from './midiParser.js';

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

export const BGM_SCORE_KEYS = Object.freeze(SCORE_ROWS.map((r) => r[0]));
export const BGM_SCORE_SPECS = Object.freeze(
  Object.fromEntries(
    SCORE_ROWS.map(([key, id, label, url, prefetchKey, ppq, bpm, totalTicks]) => [
      key,
      Object.freeze({ key, id, label, url, prefetchKey, ppq, bpm, totalTicks }),
    ])
  )
);
export const BGM_TIMING_META = Object.freeze(
  Object.fromEntries(
    SCORE_ROWS.map(([k, , , , , ppq, bpm, totalTicks]) => [k, Object.freeze({ ppq, bpm, totalTicks })])
  )
);

const getNodeFs = () =>
  typeof globalThis.process?.getBuiltinModule === 'function'
    ? globalThis.process.getBuiltinModule('node:fs')
    : null;

export async function fetchAudioAssetBytes(relUrl, prefetchKey, fetchImpl = globalThis.fetch, urlOverride = null) {
  const win = globalThis.window;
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

export function readMidiScoreSyncNode(key) {
  const spec = BGM_SCORE_SPECS[key];
  const fs = spec && getNodeFs();
  return fs ? parseMidiScore(fs.readFileSync(new URL(`../../${spec.url}`, import.meta.url))) : null;
}

export async function fetchMidiScoreBytes(key, fetchImpl = globalThis.fetch, urlOverride = null) {
  const spec = BGM_SCORE_SPECS[key];
  if (!spec) throw new Error(`Unknown BGM score key: ${key}`);
  return fetchAudioAssetBytes(spec.url, spec.prefetchKey, fetchImpl, urlOverride);
}

export const loadMidiScore = async (key, fetchImpl = globalThis.fetch, urlOverride = null) =>
  parseMidiScore(await fetchMidiScoreBytes(key, fetchImpl, urlOverride));
