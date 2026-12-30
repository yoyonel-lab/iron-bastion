// @ts-check
/**
 * Reactive UI-layer sector catalog (S1–S3 built-in fallback + dynamic S4+ discovery
 * from `assets/studio/levels/index.json`). Imports zero modules from `src/gameplay/`.
 */

/**
 * @typedef {Object} SectorCatalogEntry
 * @property {number} id
 * @property {string} key
 * @property {string} name
 * @property {string} cardTitle
 * @property {string} title
 * @property {string} shortLabel
 * @property {string} biome
 * @property {string} bossArchetype
 * @property {string} bossName
 * @property {number} diff
 * @property {string} previewSrc
 * @property {string} previewAlt
 * @property {boolean} builtin
 */

/**
 * @typedef {Object} RawSectorIndexRow
 * @property {unknown} [id]
 * @property {unknown} [key]
 * @property {unknown} [name]
 * @property {unknown} [biome]
 * @property {unknown} [bossArchetype]
 * @property {unknown} [builtin]
 */

/** @type {Record<string, Readonly<{ code: string, preview: string, diff: number }>>} */
const BIOME_DEFAULTS = Object.freeze({
  ocean: Object.freeze({ code: 'OCEAN', preview: 'sector-01-corridor.webp', diff: 2 }),
  canyon: Object.freeze({ code: 'CANYON', preview: 'sector-02-canyon.webp', diff: 3 }),
  jungle: Object.freeze({ code: 'AMAZON', preview: 'sector-03-amazon.webp', diff: 4 }),
});

/** @type {Record<string, string>} */
const BOSS_LABELS = Object.freeze({
  iron_bastion: 'IRON BASTION',
  canyon_goliath: 'GOLIATH',
  mecha_boa: 'MECHA-BOA',
});

/**
 * @param {[number, string, string, string, string, string, number, string, string]} tuple
 * @returns {Readonly<SectorCatalogEntry>}
 */
const mkSec = ([id, cardTitle, title, shortSuffix, biome, bossArchetype, diff, preview, alt]) =>
  Object.freeze({
    id,
    key: `s${id}`,
    name: `SECTOR 0${id} // ${title}`,
    cardTitle,
    title,
    shortLabel: `SEC-0${id} · ${shortSuffix}`,
    biome,
    bossArchetype,
    bossName: BOSS_LABELS[bossArchetype],
    diff,
    previewSrc: `assets/previews/${preview}`,
    previewAlt: alt,
    builtin: true,
  });

/** Immutable built-in S1–S3 fallback catalog. */
export const DEFAULT_SECTOR_CATALOG = Object.freeze(
  [
    [
      1,
      'CORRIDOR',
      'THE CORRIDOR',
      'CORRIDOR',
      'ocean',
      'iron_bastion',
      2,
      'sector-01-corridor.webp',
      'Sector 01 Offshore Corridor preview',
    ],
    [
      2,
      'RED CANYON',
      'RED CANYON',
      'CANYON',
      'canyon',
      'canyon_goliath',
      3,
      'sector-02-canyon.webp',
      'Sector 02 Red Canyon preview',
    ],
    [
      3,
      'GUIANA AMAZON',
      'GUIANA AMAZON',
      'AMAZON',
      'jungle',
      'mecha_boa',
      4,
      'sector-03-amazon.webp',
      'Sector 03 Guiana Amazon preview',
    ],
  ].map(mkSec)
);

/** @type {SectorCatalogEntry[]} */
let currentCatalog = DEFAULT_SECTOR_CATALOG.map((e) => ({ ...e }));
/** @type {Set<(entries: SectorCatalogEntry[]) => void>} */
const subscribers = new Set();

function pad2(n) {
  return String(Math.max(1, Number(n) || 1)).padStart(2, '0');
}

function splitSectorName(rawName, id) {
  const clean = String(rawName || '').trim();
  if (clean.includes('//')) {
    const parts = clean.split('//').map((s) => s.trim());
    return { code: parts[0] || `SECTOR ${pad2(id)}`, title: parts[1] || `SECTOR ${pad2(id)}` };
  }
  return { code: `SECTOR ${pad2(id)}`, title: clean || `SECTOR ${pad2(id)}` };
}

export const MAX_SECTOR_ID = 32;

/**
 * Returns `true` when `n` is an integer sector ID within `1..MAX_SECTOR_ID`.
 * @param {unknown} n Candidate sector ID.
 * @returns {boolean}
 */
export function isValidSectorId(n) {
  return Number.isInteger(n) && /** @type {number} */ (n) >= 1 && /** @type {number} */ (n) <= MAX_SECTOR_ID;
}

/**
 * Normalizes a parsed `assets/studio/levels/index.json` document into UI sector catalog entries.
 * @param {{ levels?: RawSectorIndexRow[] } | null | undefined} indexDoc Parsed JSON index document.
 * @returns {SectorCatalogEntry[]} Normalized sorted sector entries.
 */
export function normalizeIndexLevels(indexDoc) {
  const rawLevels = Array.isArray(indexDoc?.levels) ? indexDoc.levels : [];
  if (rawLevels.length === 0) return DEFAULT_SECTOR_CATALOG.map((e) => ({ ...e }));
  /** @type {Map<number, SectorCatalogEntry>} */
  const byId = new Map(DEFAULT_SECTOR_CATALOG.map((e) => [e.id, { ...e }]));
  for (const row of rawLevels) {
    const id = Number.parseInt(String(row?.id ?? ''), 10);
    if (!isValidSectorId(id)) continue;
    const base = byId.get(id);
    if (base && row.builtin) {
      byId.set(id, base);
      continue;
    }
    const biome = String(row.biome || 'canyon').toLowerCase();
    const biomeMeta = Object.hasOwn(BIOME_DEFAULTS, biome) ? BIOME_DEFAULTS[biome] : BIOME_DEFAULTS.canyon;
    const bossArchetype = String(row.bossArchetype || 'canyon_goliath');
    const { title } = splitSectorName(row.name, id);
    byId.set(id, {
      id,
      key: String(row.key || `s${id}`),
      name: String(row.name || `SECTOR ${pad2(id)} // ${title}`),
      cardTitle: title.toUpperCase(),
      title: title.toUpperCase(),
      shortLabel: `SEC-${pad2(id)} · ${title.toUpperCase()}`,
      biome,
      bossArchetype,
      bossName: Object.hasOwn(BOSS_LABELS, bossArchetype)
        ? BOSS_LABELS[bossArchetype]
        : String(bossArchetype).toUpperCase().replace(/_/g, ' '),
      diff: Math.min(4, Math.max(2, biomeMeta.diff)),
      previewSrc: `assets/previews/${biomeMeta.preview}`,
      previewAlt: `Sector ${pad2(id)} ${title} preview`,
      builtin: Boolean(row.builtin),
    });
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/**
 * Returns a snapshot array of the active sector catalog.
 * @returns {SectorCatalogEntry[]}
 */
export function getSectorCatalog() {
  return currentCatalog.map((e) => ({ ...e }));
}

/**
 * Replaces the active sector catalog and notifies all subscribers.
 * @param {readonly SectorCatalogEntry[]} entries Sector entries list.
 * @returns {SectorCatalogEntry[]}
 */
export function setSectorCatalog(entries) {
  const next = Array.isArray(entries) && entries.length > 0 ? entries : DEFAULT_SECTOR_CATALOG;
  currentCatalog = [...next].sort((a, b) => a.id - b.id).map((e) => ({ ...e }));
  const snap = getSectorCatalog();
  for (const fn of subscribers) fn(snap);
  return snap;
}

/**
 * Resets the reactive catalog back to built-in S1–S3 fallback entries.
 * @returns {SectorCatalogEntry[]}
 */
export function resetSectorCatalog() {
  return setSectorCatalog(DEFAULT_SECTOR_CATALOG);
}

/**
 * Subscribes to sector catalog changes.
 * @param {(entries: SectorCatalogEntry[]) => void} fn Listener callback.
 * @returns {() => void} Unsubscribe function.
 */
export function subscribeSectorCatalog(fn) {
  if (typeof fn !== 'function') return () => {};
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

/**
 * Fetches `assets/studio/levels/index.json` and updates the catalog store (fails soft to S1–S3).
 * @param {{ url?: string, fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<SectorCatalogEntry[]>}
 */
export async function fetchSectorCatalog({
  url = 'assets/studio/levels/index.json',
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof fetchImpl !== 'function') return getSectorCatalog();
  try {
    const resp = await fetchImpl(url, { cache: 'no-store' });
    if (!resp?.ok) return getSectorCatalog();
    const doc = await resp.json();
    return setSectorCatalog(normalizeIndexLevels(doc));
  } catch {
    return getSectorCatalog();
  }
}

/**
 * Finds a sector entry by numeric ID.
 * @param {number} id Sector level ID.
 * @returns {SectorCatalogEntry | null}
 */
export function resolveSectorEntry(id) {
  const num = Number(id);
  return currentCatalog.find((e) => e.id === num) || null;
}

/**
 * Resolves display title for a sector ID (e.g. `'THE CORRIDOR'`, `'STUDIO GAUNTLET'`).
 * @param {number} id Sector level ID.
 * @returns {string}
 */
export function resolveSectorTitle(id) {
  const entry = resolveSectorEntry(id);
  return entry ? entry.title : `SECTOR ${pad2(id)}`;
}

/**
 * Resolves compact replay/list label for a sector ID (e.g. `'SEC-04 · STUDIO GAUNTLET'`).
 * @param {number} id Sector level ID.
 * @returns {string}
 */
export function resolveSectorShortLabel(id) {
  const num = Number(id) || 1;
  const entry = resolveSectorEntry(num);
  return entry ? entry.shortLabel : `SEC-${pad2(num)}`;
}

/**
 * Resolves the next campaign sector after `levelId`, or `null` at end of catalog.
 * @param {number} levelId Completed sector ID.
 * @returns {{ level: number, label: string }|null}
 */
export function resolveNextSector(levelId) {
  const num = Number(levelId) || 1;
  const next = currentCatalog.find((e) => e.id > num);
  if (!next) return null;
  if (next.id === 2) return { level: 2, label: 'NEXT : SECTOR 02 — RED CANYON' };
  if (next.id === 3) return { level: 3, label: 'NEXT : SECTOR 03 — GUIANA AMAZON' };
  return { level: next.id, label: `NEXT : SECTOR ${pad2(next.id)}` };
}

/**
 * Derives a Start Screen briefing catalog entry for any dynamic S4+ sector.
 * @param {SectorCatalogEntry} entry Normalized sector catalog entry.
 */
export function buildSectorBriefingEntry(entry) {
  const code = `SECTOR ${pad2(entry.id)}`;
  const biomeCode = (BIOME_DEFAULTS[entry.biome]?.code || String(entry.biome || 'CUSTOM')).toUpperCase();
  const bossName = entry.bossName || 'DREADNOUGHT';
  return Object.freeze({
    id: `btn-start-level${entry.id}`,
    key: entry.id <= 3 ? String(entry.id) : '',
    eyebrow: `MISSION BRIEFING — ${code}`,
    title: entry.title,
    descSegments: Object.freeze([
      ['text', 'Custom Blender Studio sector over '],
      ['b', `${biomeCode} airspace`],
      ['text', ' — intercept enemy wings and defeat '],
      ['b', bossName],
      ['text', '.'],
    ]),
    previewSrc: entry.previewSrc,
    previewAlt: entry.previewAlt,
    previewCode: `SEC-${pad2(entry.id)} // ${biomeCode}`,
    previewThreat: `BOSS: ${bossName}`,
    launchOpts: Object.freeze({ startLevel: entry.id }),
    isBoss: false,
  });
}
