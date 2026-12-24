// @ts-check
import { clamp } from './math.js';

/** Forward world-scroll distance (meters) traversed during an anchored boss approach sequence. */
export const ANCHORED_BOSS_APPROACH_DIST = 288;
/** Duration (seconds) of the cubic Hermite deceleration ramp during boss reveal. */
export const BOSS_REVEAL_BRAKE_DUR = 2.0;
/** Lateral half-width (meters) cleared of corridor scenery around boss combat arenas. */
export const ARENA_CLEAR_HALF_X = 42;
/** Initial spawn offset (meters, world Y/Z) for the S3 Mecha-Boa reveal sequence. */
export const BOA_REVEAL_OFFSET = Object.freeze({ y: -24, z: -110 });

/**
 * Returns `true` for sectors where boss combat remains anchored in world space (S1 Iron Bastion, S2 Canyon Goliath, or any custom non-boa sector).
 * @param {number} level 1-based sector/level index.
 * @param {string | null} [bossArchetype=null] Optional boss archetype override.
 * @returns {boolean}
 */
export const isAnchoredBossLevel = (level, bossArchetype = null) =>
  bossArchetype ? bossArchetype !== 'mecha_boa' : level === 1 || level === 2;

/**
 * Returns `true` for sectors that execute the anchored approach kinematics phase (`level >= 1`).
 * @param {number} level 1-based sector/level index.
 * @returns {boolean}
 */
export const hasAnchoredApproach = (level) => Number.isInteger(level) && level >= 1;

/**
 * Evaluates a zero-GC cubic Hermite braking curve from `entrySpeed` down to `0` m/s over `brakeDur`.
 * Clamps entry tangent `m0` to `<= 2.5 * remDist` so velocity stays non-negative across `[0, 1]`.
 * @param {number} u Normalized reveal progress in `[0, 1]`.
 * @param {number} remDist Remaining distance (meters) to cover before stopping.
 * @param {number} entrySpeed Initial forward speed (m/s) at `u = 0`.
 * @param {number} brakeDur Total deceleration duration (seconds).
 * @param {{ dist: number, speed: number }} out Mutable output object populated with traveled `dist` (m) and `speed` (m/s).
 * @returns {{ dist: number, speed: number }} The mutated `out` object.
 */
export function computeAnchoredBrakeProgress(u, remDist, entrySpeed, brakeDur, out) {
  const distTotal = Math.max(0, remDist || 0);
  const dur = Math.max(0, brakeDur || 0);
  const t = clamp(u, 0, 1);
  if (distTotal <= 0 || dur <= 0 || t >= 1) {
    out.dist = distTotal;
    out.speed = 0;
    return out;
  }
  const m0 = clamp(entrySpeed || 0, 0, (2.5 * distTotal) / dur) * dur;
  const t2 = t * t;
  const t3 = t2 * t;
  out.dist = distTotal * (3 * t2 - 2 * t3) + m0 * (t3 - 2 * t2 + t);
  out.speed = Math.max(0, (6 * distTotal * (t - t2) + m0 * (3 * t2 - 4 * t + 1)) / dur);
  return out;
}
