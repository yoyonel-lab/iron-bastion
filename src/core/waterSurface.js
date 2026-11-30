import { clamp } from './math.js';

const _boundsScratch = { center: 0, halfWidth: 15.5 };

/** Canonical Amazonian river meander & width coefficients (SSOT for JS physics, GI baker, and ocean GLSL). */
export const AMAZON_RIVER_SPEC = Object.freeze({
  sinFreq: 0.014,
  sinAmp: 7.5,
  cosFreq: 0.031,
  cosAmp: 3.5,
  baseHalfW: 15.5,
  widthAmp: 2.2,
  widthFreq: 0.043,
});

/**
 * Canonical SSOT Amazonian river channel geometry matching `oceanMat` GLSL in `src/graphics/environment.js`.
 * Writes `{ center, halfWidth }` into `out` with zero heap allocation when reused.
 */
export function getAmazonRiverBounds(zWorld, out = _boundsScratch) {
  out.center =
    Math.sin(zWorld * AMAZON_RIVER_SPEC.sinFreq) * AMAZON_RIVER_SPEC.sinAmp +
    Math.cos(zWorld * AMAZON_RIVER_SPEC.cosFreq) * AMAZON_RIVER_SPEC.cosAmp;
  out.halfWidth =
    AMAZON_RIVER_SPEC.baseHalfW + AMAZON_RIVER_SPEC.widthAmp * Math.sin(zWorld * AMAZON_RIVER_SPEC.widthFreq);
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

const _splashProfileScratch = { width: 1, height: 1 };

export const SPLASH_ENVELOPE = Object.freeze({
  colSpreadBase: 0.65,
  colSpreadGrow: 0.55,
  colSpreadPow: 0.58,
  colRisePeakU: 0.26,
  colFallStartU: 0.22,
  colFallPow: 1.65,
  colFallShrink: 0.78,
  colTipSagFrac: 0.26,
  ringR0: 0.78,
  ringGrow: 1.42,
  ringPow: 0.58,
});

/**
 * Physically-scaled water splash base radius (`width`, in world units) and visible peak height
 * (`height`, in world units) driven directly by the entering object's real footprint radius
 * (`objRadius = sqrt(objHx * objHz)`), vertical impact speed (`impactVy`), and mass/density factor.
 */
export function computeSplashProfile(
  objRadius = 1.5,
  impactVy = 16.0,
  densityMul = 1.0,
  out = _splashProfileScratch
) {
  const rObj = clamp(objRadius || 1.5, 0.2, 22.0);
  const speedNorm = clamp(Math.abs(impactVy) / 18.0, 0.35, 2.2);
  const dMul = clamp(densityMul || 1.0, 0.5, 1.8);
  out.width = clamp(rObj * (0.95 + 0.22 * speedNorm) * Math.pow(dMul, 0.45), 0.35, 18.0);
  out.height = clamp((0.65 + rObj * 1.45) * (0.52 + 0.55 * speedNorm) * dMul, 0.65, 26.0);
  return out;
}

const _liveEnvScratch = { colRadius: 0, colHeight: 0, ringRadius: 0, colAlive: false, ringAlive: false };

/**
 * Evaluates exact live visible splash column radius, tip height, and expanding foam ring radius
 * at elapsed `age` (shared SSOT between `waterVfx.js` shaders and `F4` debug gauges).
 */
export function evalSplashLiveEnvelope(age, colLife, ringLife, widthScale, heightScale, out = _liveEnvScratch) {
  const safeAge = Math.max(0, age || 0);
  const cLife = Math.max(0.1, colLife || 0.8);
  const rLife = Math.max(0.1, ringLife || 1.2);
  out.colAlive = safeAge < cLife;
  out.ringAlive = safeAge < rLife;
  if (out.colAlive) {
    const u = clamp(safeAge / cLife, 0, 1);
    const rise = Math.sin(Math.min(u / SPLASH_ENVELOPE.colRisePeakU, 1) * Math.PI * 0.5);
    const drop = Math.pow(
      Math.max(0, (u - SPLASH_ENVELOPE.colFallStartU) / (1 - SPLASH_ENVELOPE.colFallStartU)),
      SPLASH_ENVELOPE.colFallPow
    );
    const hFactor = Math.max(
      0.04,
      rise * (1 - drop * SPLASH_ENVELOPE.colFallShrink) - drop * SPLASH_ENVELOPE.colTipSagFrac
    );
    out.colHeight = hFactor * heightScale;
    out.colRadius =
      (SPLASH_ENVELOPE.colSpreadBase + Math.pow(u, SPLASH_ENVELOPE.colSpreadPow) * SPLASH_ENVELOPE.colSpreadGrow) *
      widthScale;
  } else {
    out.colHeight = 0;
    out.colRadius = 0;
  }
  if (out.ringAlive) {
    const ur = clamp(safeAge / rLife, 0, 1);
    out.ringRadius =
      (SPLASH_ENVELOPE.ringR0 + Math.pow(ur, SPLASH_ENVELOPE.ringPow) * SPLASH_ENVELOPE.ringGrow) * widthScale;
  } else {
    out.ringRadius = 0;
  }
  return out;
}

const _wakeSpeedScratch = { ratio: 0, intensity: 0, widthMul: 0, heightMul: 0, lengthMul: 0 };

/**
 * Speed-proportional Arwing wake & spray scaling:
 * - Zero (`0`) when stationary / boss hover (`forwardSpeed <= 4 u/s`)
 * - Smoothly scaled across Brake (`34 u/s`), Cruise (`72 u/s`), and Turbo Boost (`126 u/s`).
 */
export function computeWakeSpeedProfile(forwardSpeed = 0, out = _wakeSpeedScratch) {
  if (forwardSpeed <= 4) {
    out.ratio = 0;
    out.intensity = 0;
    out.widthMul = 0;
    out.heightMul = 0;
    out.lengthMul = 0;
    return out;
  }
  const s = clamp((forwardSpeed - 4) / (72 - 4), 0, 1.85);
  out.ratio = s;
  out.intensity = clamp(Math.pow(s, 0.85), 0, 1.35);
  out.widthMul = clamp(0.45 + 0.55 * s, 0, 1.48);
  out.heightMul = clamp(0.32 + 0.68 * s, 0, 1.62);
  out.lengthMul = clamp(0.42 + 0.58 * s, 0, 1.46);
  return out;
}
