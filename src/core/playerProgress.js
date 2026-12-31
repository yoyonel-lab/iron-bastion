// @ts-check
/**
 * Persistent local player records, cosmetic unlock rules (6 liveries + 3 PBR finishes + 6 mastery medals),
 * and non-destructive migration from `LEGACY_PROGRESS_STORAGE_KEY` (`iron_bastion_progress_v1`).
 * @module core/playerProgress
 */
import { LEGACY_PROGRESS_STORAGE_KEY, RECORDS_STORAGE_KEY, UNLOCKS_STORAGE_KEY } from './storageKeys.js';
import { ARWING_FINISH_KEYS, ARWING_LIVERY_KEYS } from './arwingLiveries.js';

/** Schema version for persisted player records (`iron_bastion_records_v1`). */
export const RECORDS_SCHEMA_VERSION = 1;

/** Feature flag gating Arwing livery & PBR finish locks in live UI (disabled for now; unlock engine preserved). */
export const COSMETIC_LOCKS_ENABLED = false;

/** Feature flag gating Ghost Challenge UI entrypoints (disabled pending #333 overhaul; engine & Fresnel mesh preserved). */
export const GHOST_CHALLENGE_ENABLED = false;

/** Ordered valid sector identifiers (`1..4`). */
export const SECTOR_IDS = Object.freeze([1, 2, 3, 4]);

/** Strictly ordered mission rank precedence (`S > A > B > C`). */
export const RANK_ORDER = Object.freeze({ C: 1, B: 2, A: 3, S: 4 });

/** Default unlocked livery keys (available from first boot). */
export const DEFAULT_UNLOCKED_LIVERIES = Object.freeze(['CORNERIA']);

/** Default unlocked PBR finish keys (available from first boot). */
export const DEFAULT_UNLOCKED_FINISHES = Object.freeze(['SATIN']);

const VALID_LIVERIES = new Set(ARWING_LIVERY_KEYS);
const VALID_FINISHES = new Set(ARWING_FINISH_KEYS);

const isValidSector = (id) => Number.isInteger(id) && id >= 1 && id <= 4;
const nonNegInt = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const sanitizeRank = (r) => (typeof r === 'string' && Object.hasOwn(RANK_ORDER, r) ? r : null);

/**
 * Returns the higher rank between `a` and `b` according to `RANK_ORDER`.
 * @param {string|null|undefined} a First rank candidate.
 * @param {string|null|undefined} b Second rank candidate.
 * @returns {string|null}
 */
export function pickHigherRank(a, b) {
  const ra = sanitizeRank(a);
  const rb = sanitizeRank(b);
  if (!ra) return rb;
  if (!rb) return ra;
  return RANK_ORDER[rb] > RANK_ORDER[ra] ? rb : ra;
}

/**
 * Checks whether any sector or campaign record has reached at least `minRank`.
 * @param {any} records Sanitized player records object.
 * @param {'C'|'B'|'A'|'S'} minRank Minimum required rank letter.
 * @returns {boolean}
 */
function hasMinRank(records, minRank) {
  const need = RANK_ORDER[minRank];
  const campRank = sanitizeRank(records?.campaign?.bestRank);
  if (campRank && RANK_ORDER[campRank] >= need) return true;
  for (const id of SECTOR_IDS) {
    const r = sanitizeRank(records?.sectors?.[id]?.bestRank);
    if (r && RANK_ORDER[r] >= need) return true;
  }
  return false;
}

const hasCoreCampaignClear = (r) =>
  (r?.sectors?.[1]?.clears || 0) >= 1 &&
  (r?.sectors?.[2]?.clears || 0) >= 1 &&
  (r?.sectors?.[3]?.clears || 0) >= 1;

/** Frozen unlock rules for the 5 initially locked Arwing liveries. */
export const LIVERY_UNLOCK_RULES = Object.freeze({
  STEALTH: Object.freeze({
    label: 'Stealth Carbon',
    hint: 'Clear Sector 01',
    check: (r) => (r?.sectors?.[1]?.clears || 0) >= 1,
  }),
  STAR_WOLF: Object.freeze({
    label: 'Star Wolf',
    hint: 'Rank A+ or 10 deflects',
    check: (r) => hasMinRank(r, 'A') || (r?.totals?.deflects || 0) >= 10,
  }),
  EMERALD_VIPER: Object.freeze({
    label: 'Emerald Viper',
    hint: 'Clear Sector 02',
    check: (r) => (r?.sectors?.[2]?.clears || 0) >= 1,
  }),
  CRIMSON_ACE: Object.freeze({
    label: 'Crimson Ace',
    hint: 'No-Hit sector or Clear S03',
    check: (r) => (r?.totals?.noHitSectors || 0) >= 1 || (r?.sectors?.[3]?.clears || 0) >= 1,
  }),
  VALKYRIE: Object.freeze({
    label: 'Valkyrie Gold',
    hint: 'Rank S or Clear S01–S03',
    check: (r) => hasMinRank(r, 'S') || hasCoreCampaignClear(r),
  }),
});

/** Frozen unlock rules for the 2 initially locked PBR hull finishes. */
export const FINISH_UNLOCK_RULES = Object.freeze({
  MATTE: Object.freeze({
    label: 'Matte',
    hint: 'Clear any sector',
    check: (r) => (r?.totals?.clears || 0) >= 1,
  }),
  METALLIC: Object.freeze({
    label: 'Metallic',
    hint: 'Rank A+ or No-Bomb boss',
    check: (r) => hasMinRank(r, 'A') || (r?.totals?.noBombBosses || 0) >= 1,
  }),
});

/** Frozen catalog of the 6 Mastery Medals. */
export const MEDAL_CATALOG = Object.freeze([
  Object.freeze({
    id: 'FIRST_CLEAR',
    label: 'First Clear',
    hint: 'Clear any sector',
    check: (r) => (r?.totals?.clears || 0) >= 1,
  }),
  Object.freeze({
    id: 'CAMPAIGN_ACE',
    label: 'Campaign Ace',
    hint: 'Clear Sectors 01–03',
    check: (r) => hasCoreCampaignClear(r),
  }),
  Object.freeze({
    id: 'RANK_S_STAR_ACE',
    label: 'Star Ace',
    hint: 'Earn Rank S',
    check: (r) => hasMinRank(r, 'S'),
  }),
  Object.freeze({
    id: 'NO_HIT_PILOT',
    label: 'Untouchable',
    hint: 'No-Hit sector clear',
    check: (r) => (r?.totals?.noHitSectors || 0) >= 1,
  }),
  Object.freeze({
    id: 'NO_BOMB_BOSS',
    label: 'Pure Firepower',
    hint: 'Boss clear without Nova Bombs',
    check: (r) => (r?.totals?.noBombBosses || 0) >= 1,
  }),
  Object.freeze({
    id: 'DEFLECT_ACE',
    label: 'Deflect Ace',
    hint: 'Deflect 15 projectiles',
    check: (r) => (r?.totals?.deflects || 0) >= 15,
  }),
]);

const VALID_MEDALS = new Set(MEDAL_CATALOG.map((m) => m.id));

const emptySector = () => ({
  bestScore: 0,
  bestRank: null,
  bestCombo: 1,
  bestNoHit: false,
  clears: 0,
  deflects: 0,
  attempts: 0,
});

/** Creates a fresh `version: 1` empty player records snapshot. */
export function createEmptyRecords() {
  return {
    version: RECORDS_SCHEMA_VERSION,
    sectors: {
      1: emptySector(),
      2: emptySector(),
      3: emptySector(),
      4: emptySector(),
    },
    campaign: { bestScore: 0, bestRank: null, clears: 0, noHitClears: 0 },
    totals: { runs: 0, clears: 0, kills: 0, deflects: 0, noHitSectors: 0, noBombBosses: 0 },
    lastRun: null,
  };
}

/** Creates the default unlock state (`CORNERIA` livery, `SATIN` finish, 0 medals). */
export function createDefaultUnlocks() {
  return {
    version: RECORDS_SCHEMA_VERSION,
    liveries: [...DEFAULT_UNLOCKED_LIVERIES],
    finishes: [...DEFAULT_UNLOCKED_FINISHES],
    medals: [],
  };
}

function sanitizeSector(raw) {
  const s = raw && typeof raw === 'object' ? raw : null;
  if (!s) return emptySector();
  return {
    bestScore: nonNegInt(Number(s.bestScore)),
    bestRank: sanitizeRank(s.bestRank),
    bestCombo: Math.max(1, nonNegInt(Number(s.bestCombo))),
    bestNoHit: Boolean(s.bestNoHit),
    clears: nonNegInt(Number(s.clears)),
    deflects: nonNegInt(Number(s.deflects)),
    attempts: nonNegInt(Number(s.attempts)),
  };
}

function sanitizeLastRun(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const outcome = raw.outcome === 'victory' ? 'victory' : raw.outcome === 'defeat' ? 'defeat' : null;
  const level = Number(raw.level);
  if (!outcome || !isValidSector(level)) return null;
  return {
    outcome,
    level,
    score: nonNegInt(Number(raw.score)),
    rank: sanitizeRank(raw.rank),
  };
}

function sanitizeRecords(raw) {
  const out = createEmptyRecords();
  if (!raw || typeof raw !== 'object') return out;
  if (raw.sectors && typeof raw.sectors === 'object') {
    for (const id of SECTOR_IDS) {
      if (Object.hasOwn(raw.sectors, id)) out.sectors[id] = sanitizeSector(raw.sectors[id]);
    }
  }
  if (raw.campaign && typeof raw.campaign === 'object') {
    out.campaign.bestScore = nonNegInt(Number(raw.campaign.bestScore));
    out.campaign.bestRank = sanitizeRank(raw.campaign.bestRank);
    out.campaign.clears = nonNegInt(Number(raw.campaign.clears));
    out.campaign.noHitClears = nonNegInt(Number(raw.campaign.noHitClears));
  }
  if (raw.totals && typeof raw.totals === 'object') {
    for (const k of ['runs', 'clears', 'kills', 'deflects', 'noHitSectors', 'noBombBosses']) {
      out.totals[k] = nonNegInt(Number(raw.totals[k]));
    }
  }
  out.lastRun = sanitizeLastRun(raw.lastRun);
  return out;
}

/**
 * @param {unknown} arr
 * @param {Set<string>} allowSet
 * @param {readonly string[]} [defaults=[]]
 * @returns {string[]}
 */
function uniqueAllowed(arr, allowSet, defaults = []) {
  const seen = new Set(defaults);
  if (Array.isArray(arr)) {
    for (const item of arr) {
      if (typeof item === 'string' && allowSet.has(item)) seen.add(item);
    }
  }
  return [...seen];
}

function sanitizeUnlocks(raw) {
  const src = raw && typeof raw === 'object' ? raw : null;
  return {
    version: RECORDS_SCHEMA_VERSION,
    liveries: uniqueAllowed(src?.liveries, VALID_LIVERIES, DEFAULT_UNLOCKED_LIVERIES),
    finishes: uniqueAllowed(src?.finishes, VALID_FINISHES, DEFAULT_UNLOCKED_FINISHES),
    medals: uniqueAllowed(src?.medals, VALID_MEDALS),
  };
}

function migrateLegacyProgress(rawLegacy) {
  const out = createEmptyRecords();
  if (!rawLegacy || typeof rawLegacy !== 'object') return out;
  if (Array.isArray(rawLegacy.clearedSectors)) {
    const seen = new Set();
    for (const rawId of rawLegacy.clearedSectors) {
      const id = Number(rawId);
      if (isValidSector(id) && !seen.has(id)) {
        seen.add(id);
        out.sectors[id].clears = 1;
        out.totals.clears++;
      }
    }
  }
  const lr = sanitizeLastRun(rawLegacy.lastRun);
  if (lr) {
    out.lastRun = lr;
    out.totals.runs = 1;
    out.sectors[lr.level].attempts = 1;
    if (lr.outcome === 'victory') {
      out.sectors[lr.level].bestScore = Math.max(out.sectors[lr.level].bestScore, lr.score);
      if (out.sectors[lr.level].clears < 1) {
        out.sectors[lr.level].clears = 1;
        out.totals.clears++;
      }
    }
  }
  return out;
}

function readJsonSafe(storage, key) {
  try {
    const str = storage?.getItem?.(key);
    return typeof str === 'string' && str.length > 0 ? JSON.parse(str) : null;
  } catch {
    return null;
  }
}

/**
 * Loads player records from `localStorage`, migrating non-destructively from `LEGACY_PROGRESS_STORAGE_KEY`
 * when `RECORDS_STORAGE_KEY` is absent.
 * @param {Storage|null|undefined} [storage=globalThis.localStorage] Storage backend.
 */
export function loadPlayerRecords(storage = globalThis.localStorage) {
  let hasNew;
  try {
    hasNew = Boolean(storage?.getItem?.(RECORDS_STORAGE_KEY));
  } catch {
    return createEmptyRecords();
  }
  if (hasNew) {
    const parsed = readJsonSafe(storage, RECORDS_STORAGE_KEY);
    return parsed ? sanitizeRecords(parsed) : createEmptyRecords();
  }
  const legacy = readJsonSafe(storage, LEGACY_PROGRESS_STORAGE_KEY);
  return legacy ? migrateLegacyProgress(legacy) : createEmptyRecords();
}

/**
 * Sanitizes and persists player records to `RECORDS_STORAGE_KEY` (swallows quota/security errors).
 * @param {any} records Player records snapshot.
 * @param {Storage|null|undefined} [storage=globalThis.localStorage] Storage backend.
 */
export function savePlayerRecords(records, storage = globalThis.localStorage) {
  const clean = sanitizeRecords(records);
  try {
    storage?.setItem?.(RECORDS_STORAGE_KEY, JSON.stringify(clean));
  } catch {}
  return clean;
}

/**
 * Computes the monotonic union of existing unlocks and every rule satisfied by `records`.
 * @param {any} records Sanitized player records.
 * @param {any} [existingUnlocks=null] Previously persisted unlocks.
 */
export function evaluateUnlocks(records, existingUnlocks = null) {
  const rec = sanitizeRecords(records);
  const base = sanitizeUnlocks(existingUnlocks);
  const livSet = new Set(base.liveries);
  const finSet = new Set(base.finishes);
  const medSet = new Set(base.medals);
  for (const key of Object.keys(LIVERY_UNLOCK_RULES)) {
    if (LIVERY_UNLOCK_RULES[key].check(rec)) livSet.add(key);
  }
  for (const key of Object.keys(FINISH_UNLOCK_RULES)) {
    if (FINISH_UNLOCK_RULES[key].check(rec)) finSet.add(key);
  }
  for (const medal of MEDAL_CATALOG) {
    if (medal.check(rec)) medSet.add(medal.id);
  }
  return {
    version: RECORDS_SCHEMA_VERSION,
    liveries: [...livSet],
    finishes: [...finSet],
    medals: [...medSet],
  };
}

/**
 * Loads unlocks from `UNLOCKS_STORAGE_KEY` merged monotonically with `records` rules.
 * @param {Storage|null|undefined} [storage=globalThis.localStorage] Storage backend.
 * @param {any} [records=null] Optional pre-loaded records snapshot.
 */
export function loadPlayerUnlocks(storage = globalThis.localStorage, records = null) {
  const rec = records ? sanitizeRecords(records) : loadPlayerRecords(storage);
  const existing = readJsonSafe(storage, UNLOCKS_STORAGE_KEY);
  return evaluateUnlocks(rec, existing);
}

/**
 * Sanitizes and persists unlocks to `UNLOCKS_STORAGE_KEY` (swallows quota/security errors).
 * @param {any} unlocks Unlock state object.
 * @param {Storage|null|undefined} [storage=globalThis.localStorage] Storage backend.
 */
export function savePlayerUnlocks(unlocks, storage = globalThis.localStorage) {
  const clean = sanitizeUnlocks(unlocks);
  try {
    storage?.setItem?.(UNLOCKS_STORAGE_KEY, JSON.stringify(clean));
  } catch {}
  return clean;
}

/**
 * Returns `true` when the given livery key is unlocked (or when `bypassUnlocks` is true).
 * `'CORNERIA'` and `'CUSTOM'` are always unlocked; unknown keys return `false`.
 * @param {unknown} key Livery preset key.
 * @param {any} unlocks Unlock snapshot.
 * @param {{ bypassUnlocks?: boolean }} [opts] Optional Studio/Workbench bypass.
 */
export function isLiveryUnlocked(key, unlocks, opts = undefined) {
  if (typeof key !== 'string') return false;
  if (key === 'CUSTOM') return true;
  if (!VALID_LIVERIES.has(key)) return false;
  if (opts?.bypassUnlocks || DEFAULT_UNLOCKED_LIVERIES.includes(key)) return true;
  return Array.isArray(unlocks?.liveries) && unlocks.liveries.includes(key);
}

/**
 * Returns `true` when the given PBR finish key is unlocked (or when `bypassUnlocks` is true).
 * @param {unknown} key Finish preset key.
 * @param {any} unlocks Unlock snapshot.
 * @param {{ bypassUnlocks?: boolean }} [opts] Optional Studio/Workbench bypass.
 */
export function isFinishUnlocked(key, unlocks, opts = undefined) {
  if (typeof key !== 'string' || !VALID_FINISHES.has(key)) return false;
  if (opts?.bypassUnlocks || DEFAULT_UNLOCKED_FINISHES.includes(key)) return true;
  return Array.isArray(unlocks?.finishes) && unlocks.finishes.includes(key);
}

/** Returns the human-readable unlock hint for a livery preset, or `''` if default/unknown. */
export const getLiveryUnlockHint = (key) =>
  typeof key === 'string' && Object.hasOwn(LIVERY_UNLOCK_RULES, key) ? LIVERY_UNLOCK_RULES[key].hint : '';

/** Returns the human-readable unlock hint for a PBR finish preset, or `''` if default/unknown. */
export const getFinishUnlockHint = (key) =>
  typeof key === 'string' && Object.hasOwn(FINISH_UNLOCK_RULES, key) ? FINISH_UNLOCK_RULES[key].hint : '';

function extractOutcomeStats(info) {
  const rawLvl = Number(info?.level);
  const level = isValidSector(rawLvl) ? rawLvl : 1;
  const victory = Boolean(info?.victory);
  const score = nonNegInt(Number(info?.score));
  const rank = victory ? sanitizeRank(info?.rank ?? info?.report?.rank?.letter) : null;
  const bestCombo = Math.max(1, nonNegInt(Number(info?.bestCombo)));
  const rs = info?.runStats;
  const kills = nonNegInt(Number(info?.kills ?? rs?.enemiesKilled));
  const deflects = nonNegInt(Number(info?.deflects ?? rs?.deflects));
  const noHit = Boolean(victory && (info?.noHit ?? (rs?.noHitBonusPts || 0) > 0));
  const noBombBoss = Boolean(
    victory && (info?.noBombBoss ?? (rs && (rs.bossesDefeated || 0) >= 1 && (rs.bombsUsed || 0) === 0))
  );
  const campaignComplete = Boolean(victory && info?.campaignComplete);
  return { level, victory, score, rank, bestCombo, kills, deflects, noHit, noBombBoss, campaignComplete };
}

function applyVictoryStats(records, sec, d) {
  sec.clears++;
  records.totals.clears++;
  if (d.rank) sec.bestRank = pickHigherRank(sec.bestRank, d.rank);
  if (d.noHit) {
    sec.bestNoHit = true;
    records.totals.noHitSectors++;
  }
  if (d.noBombBoss) records.totals.noBombBosses++;
  if (!d.campaignComplete) return;
  records.campaign.clears++;
  records.campaign.bestScore = Math.max(records.campaign.bestScore, d.score);
  if (d.rank) records.campaign.bestRank = pickHigherRank(records.campaign.bestRank, d.rank);
  if (d.noHit) records.campaign.noHitClears++;
}

/**
 * Records a completed mission outcome, updates sector/campaign/total records, evaluates monotonic
 * cosmetic/medal unlocks, persists both stores, and returns the exact newly unlocked delta.
 * @param {Record<string, any>} [info={}] Mission end summary.
 * @param {Storage|null|undefined} [storage=globalThis.localStorage] Storage backend.
 */
export function recordMissionOutcome(info = {}, storage = globalThis.localStorage) {
  const records = loadPlayerRecords(storage);
  const prevUnlocks = loadPlayerUnlocks(storage, records);
  const d = extractOutcomeStats(info);
  const sec = records.sectors[d.level];
  const prevScore = sec.bestScore;
  const prevRank = sec.bestRank;

  if (Array.isArray(info?.clearedIntermediateSectors)) {
    const seen = new Set();
    for (const rawMid of info.clearedIntermediateSectors) {
      const mid = Number(rawMid);
      if (!isValidSector(mid) || mid === d.level || seen.has(mid)) continue;
      seen.add(mid);
      records.sectors[mid].clears++;
      records.sectors[mid].attempts++;
      records.totals.clears++;
    }
  }

  sec.attempts++;
  sec.deflects += d.deflects;
  sec.bestCombo = Math.max(sec.bestCombo, d.bestCombo);
  records.totals.runs++;
  records.totals.kills += d.kills;
  records.totals.deflects += d.deflects;
  if (d.score > sec.bestScore) sec.bestScore = d.score;
  if (d.victory) applyVictoryStats(records, sec, d);
  records.lastRun = { outcome: d.victory ? 'victory' : 'defeat', level: d.level, score: d.score, rank: d.rank };

  const unlocks = evaluateUnlocks(records, prevUnlocks);
  savePlayerRecords(records, storage);
  savePlayerUnlocks(unlocks, storage);

  const prevLiv = new Set(prevUnlocks.liveries);
  const prevFin = new Set(prevUnlocks.finishes);
  const prevMed = new Set(prevUnlocks.medals);
  return {
    records,
    unlocks,
    newBestScore: d.score > prevScore,
    newBestRank: Boolean(d.victory && d.rank && RANK_ORDER[d.rank] > (RANK_ORDER[prevRank] || 0)),
    newlyUnlockedLiveries: unlocks.liveries.filter((k) => !prevLiv.has(k)),
    newlyUnlockedFinishes: unlocks.finishes.filter((k) => !prevFin.has(k)),
    newlyUnlockedMedals: unlocks.medals.filter((k) => !prevMed.has(k)),
  };
}
