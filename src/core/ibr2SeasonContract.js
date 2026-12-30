// @ts-check
/**
 * Deterministic `IBR2` season compatibility hashes, 3-level trust contract, and certification badges.
 * Parity-locked with `api/src/replay_validator.php` (`ib_replay_canonical_seasons` / `ib_evaluate_replay_trust_level`).
 * @module core/ibr2SeasonContract
 */
import { getBuiltinLevel } from './levelsBuiltin.js';
import { IBR2_MAX_SECTOR_ID, SIM_COMPAT_VERSION } from './replayFormat.js';
import { SCORING_TUNING_TABLE } from './scoringSpec.js';

export { IBR2_MAX_SECTOR_ID };

/** Three-tier server trust classification for stored `IBR2` replays. */
export const IBR2_TRUST_LEVEL = Object.freeze({
  ARCHIVE_GHOST: 'archive_ghost',
  RANKED_ELIGIBLE: 'ranked_eligible',
  CERTIFIED_TOP_N: 'certified_top_n',
});

/** User-facing certification badge labels distinguishing unverified vs re-simulated Top-N runs. */
export const IBR2_CERT_BADGE = Object.freeze({
  PROVISIONAL: 'provisoire / non certifié',
  CERTIFIED: 'certifié',
});

/**
 * Serializes a JSON-compatible value deterministically with recursively sorted object keys
 * and zero whitespace so hashes remain invariant across key insertion orders.
 * @param {any} value Value to canonicalize.
 * @returns {string}
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/**
 * Computes a deterministic unsigned 32-bit FNV-1a hash formatted as lowercase 8-char hex.
 * Compatibility stamp only — NOT a cryptographic proof.
 * @param {string} str UTF-8 input string.
 * @returns {string} Lowercase 8-character hexadecimal hash.
 */
export function fnv1a32Hex(str) {
  const bytes = new TextEncoder().encode(String(str ?? ''));
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h = Math.imul(h ^ bytes[i], 0x01000193) >>> 0;
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Deterministic FNV-1a 8-char hex hash of the frozen `SCORING_TUNING_TABLE`. */
export const SCORING_TUNING_HASH = fnv1a32Hex(canonicalJson(SCORING_TUNING_TABLE));

/** Active leaderboard season identifier derived from `SIM_COMPAT_VERSION` and `SCORING_TUNING_HASH`. */
export const IBR2_ACTIVE_SEASON = `s${SIM_COMPAT_VERSION}-${SCORING_TUNING_HASH}`;

/**
 * Computes the canonical `levelHash` for a builtin sector ID (`1..3`) or returns `lvlDef.levelHash`
 * verbatim for compiled `schemaVersion: 2` levels.
 * @param {Record<string, any> | null | undefined} lvlDef Loaded level definition (optional).
 * @param {number} sectorId 1-based sector ID.
 * @returns {string}
 */
export function resolveCanonicalLevelHash(lvlDef, sectorId) {
  if (lvlDef && typeof lvlDef.levelHash === 'string' && lvlDef.levelHash.trim()) {
    return lvlDef.levelHash.trim();
  }
  const canonical = CANONICAL_SECTOR_LEVEL_HASHES[sectorId];
  if (canonical) return canonical;
  if (lvlDef && typeof lvlDef === 'object') return fnv1a32Hex(canonicalJson(lvlDef));
  return '';
}

/** Frozen canonical FNV-1a 8-char hex `levelHash` values for builtin sectors `1..3`. */
export const CANONICAL_SECTOR_LEVEL_HASHES = Object.freeze({
  1: fnv1a32Hex(canonicalJson(getBuiltinLevel(1))),
  2: fnv1a32Hex(canonicalJson(getBuiltinLevel(2))),
  3: fnv1a32Hex(canonicalJson(getBuiltinLevel(3))),
});

/** Frozen canonical season definition mirrored verbatim in `api/src/replay_validator.php`. */
export const IBR2_CANONICAL_SEASON = Object.freeze({
  season: IBR2_ACTIVE_SEASON,
  simVersion: SIM_COMPAT_VERSION,
  tuningHash: SCORING_TUNING_HASH,
  levelHashes: CANONICAL_SECTOR_LEVEL_HASHES,
});

/**
 * Stamps `tuningHash`, `season`, and `levelHash` onto an `IBR2` metadata object while preserving
 * compiled v2 `lvlDef.levelHash` values verbatim when present.
 * @param {Record<string, any>} meta Target mutable metadata object.
 * @param {Record<string, any> | null | undefined} lvlDef Level definition for `sectorId`.
 * @param {number} sectorId 1-based start sector ID.
 * @returns {Record<string, any>}
 */
export function stampReplaySeasonMeta(meta, lvlDef, sectorId) {
  if (!meta.tuningHash) meta.tuningHash = SCORING_TUNING_HASH;
  if (!meta.season) meta.season = IBR2_ACTIVE_SEASON;
  if (!meta.levelHash) {
    const h = resolveCanonicalLevelHash(lvlDef, sectorId);
    if (h) meta.levelHash = h;
  }
  return meta;
}
