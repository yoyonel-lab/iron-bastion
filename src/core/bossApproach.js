import { clamp } from './math.js';

/**
 * Single Source of Truth (SSOT) kinematics for continuous player approach toward
 * stationary/moored Phase 2 bosses (Sector 1 Iron Bastion & Sector 2 Canyon Goliath).
 *
 * Total world-scroll travel across `BOSS_APPROACH` (3.0s @ 72 u/s = 216m) plus
 * smooth deceleration during `BOSS_REVEAL` (2.0s braking 72 -> 0 u/s = 72m) = 288m.
 * At t=0 of `BOSS_APPROACH`, Iron Bastion's bow starts at z = -321.9m and Canyon
 * Goliath's front jaws start at z = -337.5m — 100% beyond the 306m IGN horizon dissolve.
 */
export const ANCHORED_BOSS_APPROACH_DIST = 288;
export const BOSS_REVEAL_BRAKE_DUR = 2.0;
export const ARENA_CLEAR_HALF_X = 42;
/** SSOT emergence offset for S3 Mecha-Boa bursting from beneath the Guiana lagoon during `BOSS_REVEAL`. */
export const BOA_REVEAL_OFFSET = Object.freeze({ y: -24, z: -110 });

/** Returns true for sectors where the boss hull waits anchored in its arena (S1 & S2). */
export function isAnchoredBossLevel(level) {
  return level === 1 || level === 2;
}

/** Returns true for sectors using continuous anchored arena approach + C1 Hermite braking (S1, S2, S3). */
export function hasAnchoredApproach(level) {
  return level === 1 || level === 2 || level === 3;
}

/**
 * Evaluates a C1-continuous cubic Hermite braking curve over `u in [0, 1]` from
 * `(dist=0, speed=entrySpeed)` to `(dist=remDist, speed=0)` in `brakeDur` seconds.
 * Zero per-tick allocations (writes into `out`).
 */
export function computeAnchoredBrakeProgress(u, remDist, entrySpeed, brakeDur, out) {
  const distTotal = Math.max(0, remDist || 0);
  const dur = Math.max(0, brakeDur || 0);
  if (distTotal <= 0 || dur <= 0) {
    out.dist = distTotal;
    out.speed = 0;
    return out;
  }
  const t = clamp(u, 0, 1);
  if (t >= 1) {
    out.dist = distTotal;
    out.speed = 0;
    return out;
  }
  const maxV0 = (2.5 * distTotal) / dur;
  const v0 = clamp(entrySpeed || 0, 0, maxV0);
  const m0 = v0 * dur;
  const t2 = t * t;
  const t3 = t2 * t;
  out.dist = distTotal * (3 * t2 - 2 * t3) + m0 * (t3 - 2 * t2 + t);
  out.speed = Math.max(0, (6 * distTotal * (t - t2) + m0 * (3 * t2 - 4 * t + 1)) / dur);
  return out;
}
