import { clamp } from './math.js';

const _boundsScratch = { center: 0, halfWidth: 15.5 };

/**
 * Canonical SSOT Amazonian river channel geometry matching `oceanMat` GLSL in `src/graphics/environment.js`.
 * Writes `{ center, halfWidth }` into `out` with zero heap allocation when reused.
 */
export function getAmazonRiverBounds(zWorld, out = _boundsScratch) {
  out.center = Math.sin(zWorld * 0.014) * 7.5 + Math.cos(zWorld * 0.031) * 3.5;
  out.halfWidth = 15.5 + 2.2 * Math.sin(zWorld * 0.043);
  return out;
}

/**
 * Returns a smooth [0..1] open-water factor at world coordinates `(x, zWorld)` for the active biome:
 * - Sector 01 (Ocean) & Sector 02 (Red Canyon river): 1.0 across the flight corridor
 * - Sector 03 (Guiana Amazon): 1.0 inside the winding river channel, smooth ramp to 0.0 across muddy banks
 */
export function getWaterSurfaceFactor(x, zWorld, level = 1, jungleMix = 0) {
  const jMix = level === 3 ? Math.max(jungleMix, 1) : clamp(jungleMix, 0, 1);
  if (jMix <= 0.001) return 1;
  const { center, halfWidth } = getAmazonRiverBounds(zWorld, _boundsScratch);
  const bankDist = Math.abs(x - center);
  const lo = halfWidth - 1.4;
  const hi = halfWidth + 1.2;
  const t = clamp((bankDist - lo) / (hi - lo), 0, 1);
  const smoothLand = t * t * (3 - 2 * t);
  const riverFactor = 1 - smoothLand;
  return 1 - jMix + jMix * riverFactor;
}

/**
 * Boolean water-surface hit test (used by simulation splash triggers and low-altitude wake emitters).
 */
export function isOverWater(x, zWorld, level = 1, jungleMix = 0, margin = 0.6) {
  if (level !== 3 && jungleMix <= 0.35) return true;
  const { center, halfWidth } = getAmazonRiverBounds(zWorld, _boundsScratch);
  return Math.abs(x - center) <= halfWidth - margin;
}
