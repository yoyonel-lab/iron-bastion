// @ts-check
/**
 * Deterministic simulation-side scoring specification and pure state helpers (SSOT, zero deps, 0-alloc hot path).
 * @module core/scoringSpec
 */

/** Score awarded per destroyed boss shield generator / reactor coil (multiplied by combo tier). */
export const SCORE_SHIELD_GEN = 1200;
/** Score awarded per destroyed boss barbette turret (multiplied by combo tier). */
export const SCORE_BARBETTE = 600;
/** Flat score awarded on boss victory (never multiplied by combo). */
export const BOSS_VICTORY_SCORE = 5000;
/** Flat sector-end bonus awarded when zero shield damage was taken and sector score meets threshold. */
export const NO_HIT_BONUS_PTS = 2000;
/** Minimum score gained within the sector required to qualify for the No-Hit bonus. */
export const NO_HIT_MIN_SCORE = 500;
/** Flat bonus awarded per barrel-roll deflected enemy or boss projectile (never multiplied). */
export const DEFLECT_BONUS_PTS = 150;
/** Active combo timer extension in seconds granted on non-boss projectile deflect (anti-milking). */
export const DEFLECT_COMBO_EXTEND_SEC = 1.5;
/** Flat sector-end bonus awarded per unused Nova Bomb remaining at boss defeat. */
export const UNUSED_BOMB_BONUS_PTS = 500;
/** Combo decay window duration in seconds. */
export const COMBO_WINDOW_SEC = 3.5;
/** Consecutive kills required per combo multiplier tier increment. */
export const COMBO_KILLS_PER_TIER = 3;
/** Maximum integer combo multiplier tier (`×1`..`×4`). */
export const COMBO_MAX_MULT = 4;

/** Frozen tuning snapshot of all authoritative scoring constants. */
export const SCORING_TUNING_TABLE = Object.freeze({
  SCORE_SHIELD_GEN,
  SCORE_BARBETTE,
  BOSS_VICTORY_SCORE,
  NO_HIT_BONUS_PTS,
  NO_HIT_MIN_SCORE,
  DEFLECT_BONUS_PTS,
  DEFLECT_COMBO_EXTEND_SEC,
  UNUSED_BOMB_BONUS_PTS,
  COMBO_WINDOW_SEC,
  COMBO_KILLS_PER_TIER,
  COMBO_MAX_MULT,
});

/**
 * Computes the integer combo multiplier (`1..COMBO_MAX_MULT`) for a kill streak count.
 * `+1` tier every `COMBO_KILLS_PER_TIER` kills (`0..2 → ×1`, `3..5 → ×2`, `6..8 → ×3`, `9+ → ×4`).
 * @param {number} comboKills Active combo kill streak count.
 * @returns {number}
 */
export function computeComboMult(comboKills) {
  return Math.min(COMBO_MAX_MULT, 1 + Math.floor(Math.max(0, comboKills | 0) / COMBO_KILLS_PER_TIER));
}

/**
 * Advances combo decay timer by `dt` seconds; resets streak and multiplier when expired.
 * @param {Record<string, any>} state Mutable simulation state.
 * @param {number} dt Positive simulation delta time in seconds.
 * @returns {void}
 */
export function stepComboTimer(state, dt) {
  const step = dt > 0 ? dt : 0;
  const next = Math.max(0, (state.comboTimer || 0) - step);
  state.comboTimer = next;
  if (next === 0) {
    state.comboKills = 0;
    state.comboMult = 1;
  }
}

/**
 * Resets per-sector combo and no-hit tracking state while anchoring `sectorStartScore`.
 * @param {Record<string, any>} state Mutable simulation state.
 * @returns {void}
 */
export function resetSectorScoring(state) {
  state.comboKills = 0;
  state.comboMult = 1;
  state.comboTimer = 0;
  state.sectorDamageTaken = 0;
  state.sectorStartScore = state.score || 0;
}

/**
 * Advances combo streak, refreshes decay timer, multiplies `basePts` by the new tier, and records bonus stats.
 * @param {Record<string, any>} state Mutable simulation state.
 * @param {number} basePts Unmultiplied base score value for the destroyed target.
 * @returns {number} Total multiplied score awarded.
 */
export function awardComboKill(state, basePts) {
  const kills = (state.comboTimer > 0 ? state.comboKills || 0 : 0) + 1;
  state.comboKills = kills;
  state.comboTimer = COMBO_WINDOW_SEC;
  const mult = computeComboMult(kills);
  state.comboMult = mult;
  if (mult > (state.bestCombo || 1)) state.bestCombo = mult;
  const base = Math.max(0, Math.round(basePts));
  const awarded = base * mult;
  state.score = (state.score || 0) + awarded;
  if (state.runStats) state.runStats.comboBonusPts = (state.runStats.comboBonusPts || 0) + (awarded - base);
  return awarded;
}

/**
 * Awards flat barrel-roll deflect bonus (`+150`, unmultiplied).
 * Anti-milking rule: extends active combo timer ONLY for non-boss projectiles.
 * @param {Record<string, any>} state Mutable simulation state.
 * @param {boolean} isBossBolt True when deflecting a boss bolt/projectile.
 * @returns {number} Flat deflect score awarded (`DEFLECT_BONUS_PTS`).
 */
export function awardDeflect(state, isBossBolt) {
  state.score = (state.score || 0) + DEFLECT_BONUS_PTS;
  const stats = state.runStats;
  if (stats) {
    stats.deflects = (stats.deflects || 0) + 1;
    if (isBossBolt) stats.bossDeflects = (stats.bossDeflects || 0) + 1;
    stats.deflectBonusPts = (stats.deflectBonusPts || 0) + DEFLECT_BONUS_PTS;
  }
  if (!isBossBolt && (state.comboKills || 0) > 0 && (state.comboTimer || 0) > 0) {
    state.comboTimer = Math.min(COMBO_WINDOW_SEC, state.comboTimer + DEFLECT_COMBO_EXTEND_SEC);
  }
  return DEFLECT_BONUS_PTS;
}

/**
 * Awards unmultiplied end-of-sector bonuses (No-Hit + unused Nova Bombs) and updates `runStats`.
 * @param {Record<string, any>} state Mutable simulation state.
 * @returns {{ noHitBonus: number, unusedBombBonus: number, totalBonus: number }}
 */
export function awardSectorEndBonuses(state) {
  const sectorDelta = Math.max(0, (state.score || 0) - (state.sectorStartScore || 0));
  const noHitBonus =
    (state.sectorDamageTaken || 0) === 0 && sectorDelta >= NO_HIT_MIN_SCORE ? NO_HIT_BONUS_PTS : 0;
  const unusedBombBonus = Math.max(0, Math.floor(state.bombs || 0)) * UNUSED_BOMB_BONUS_PTS;
  const totalBonus = noHitBonus + unusedBombBonus;
  state.score = (state.score || 0) + totalBonus;
  const stats = state.runStats;
  if (stats) {
    stats.noHitBonusPts = (stats.noHitBonusPts || 0) + noHitBonus;
    stats.unusedBombBonusPts = (stats.unusedBombBonusPts || 0) + unusedBombBonus;
  }
  return { noHitBonus, unusedBombBonus, totalBonus };
}
