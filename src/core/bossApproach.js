// @ts-check
import { clamp } from './math.js';

export const ANCHORED_BOSS_APPROACH_DIST = 288;
export const BOSS_REVEAL_BRAKE_DUR = 2.0;
export const ARENA_CLEAR_HALF_X = 42;
export const BOA_REVEAL_OFFSET = Object.freeze({ y: -24, z: -110 });

export const isAnchoredBossLevel = (level) => level === 1 || level === 2;
export const hasAnchoredApproach = (level) => level === 1 || level === 2 || level === 3;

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
