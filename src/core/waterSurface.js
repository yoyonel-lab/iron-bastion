import { clamp } from './math.js';

const TWO_PI = Math.PI * 2;

/**
 * Canonical SSOT 4-component Gerstner swell spectrum shared between JS surface-craft buoyancy
 * (`GraphicEngine.js`) and GLSL water shaders (`environment.js`, `waterShaders.js`, `waterVfx.js`,
 * `waterPenetration.js`). Active in S1 Ocean (`biomeMix = 0`) and S2 Red Canyon rapids
 * (`biomeMix = 1`); strictly zeroed in S3 Guiana Amazon (`jungleMix = 1`).
 *
 * CRITICAL INVARIANT: wave directions `(dx, dz)`, wavenumbers `k`, and angular speeds `speed`
 * are strictly CONSTANT across biomes (only amplitudes blend with `biomeMix`) so `d(phase)/d(biomeMix) == 0`,
 * eliminating high-frequency phase-whipping vibrations during S1 -> S2 transitions at large `scrollZ`/`t`.
 */
export const WATER_SWELL_SPEC = Object.freeze({
  fadeStartMeters: 145.0,
  fadeEndMeters: 275.0,
  focusZ: -25.0,
  crestNorm: 0.072,
  waves: Object.freeze([
    Object.freeze({
      dx: 0.34,
      dz: 0.9404,
      k: 0.142,
      amp1: 0.24,
      amp2: 0.08,
      speed: 1.85,
      horizRatio: 1.25,
    }),
    Object.freeze({
      dx: -0.72,
      dz: 0.694,
      k: 0.235,
      amp1: 0.14,
      amp2: 0.055,
      speed: 2.35,
      horizRatio: 1.22,
    }),
    Object.freeze({
      dx: 0.24,
      dz: 0.9708,
      k: 0.425,
      amp1: 0.07,
      amp2: 0.085,
      speed: 3.25,
      horizRatio: 1.15,
    }),
    Object.freeze({
      dx: -0.52,
      dz: 0.8542,
      k: 0.67,
      amp1: 0.04,
      amp2: 0.05,
      speed: 3.95,
      horizRatio: 1.08,
    }),
  ]),
});

const _swellScratch = { dx: 0, dy: 0, dz: 0, slopeX: 0, slopeZ: 0, crest: 0 };

/** Smooth distance & biome attenuation mask (`0` in S3 Amazon or beyond horizon fade). */
export function evalWaterSwellFade(wx, wzLocal = 0, jungleMix = 0) {
  const jMask = clamp(1 - (jungleMix || 0), 0, 1);
  if (jMask <= 0.0001) return 0;
  const dist = Math.hypot(wx, wzLocal - WATER_SWELL_SPEC.focusZ);
  const t = clamp(
    (dist - WATER_SWELL_SPEC.fadeStartMeters) /
      (WATER_SWELL_SPEC.fadeEndMeters - WATER_SWELL_SPEC.fadeStartMeters),
    0,
    1
  );
  return jMask * (1 - t * t * (3 - 2 * t));
}

function wrapPhaseRad(v) {
  const r = v % TWO_PI;
  return r < 0 ? r + TWO_PI : r;
}

/**
 * Evaluates exact 3D Gerstner swell offset `(dx, dy, dz)`, analytical height slope
 * `(slopeX = dH/dx, slopeZ = dH/dz)`, and constructive crest steepness `crest [0..1]`
 * with zero heap allocation when `out` is reused.
 */
export function sampleWaterSwell(
  wx,
  wzWorld,
  swellTime = 0,
  biomeMix = 0,
  jungleMix = 0,
  wzLocal = 0,
  out = _swellScratch,
  heightScale = 1.0
) {
  const hScale = clamp(Number.isFinite(heightScale) ? heightScale : 1.0, 0, 2.5);
  const fade = evalWaterSwellFade(wx, wzLocal, jungleMix) * hScale;
  if (fade <= 0.0001) {
    out.dx = 0;
    out.dy = 0;
    out.dz = 0;
    out.slopeX = 0;
    out.slopeZ = 0;
    out.crest = 0;
    return out;
  }

  const bMix = clamp(biomeMix || 0, 0, 1);
  const scrollZ = wzLocal - wzWorld;
  let dx = 0;
  let dy = 0;
  let dz = 0;
  let slopeX = 0;
  let slopeZ = 0;
  let crestRaw = 0;
  const waves = WATER_SWELL_SPEC.waves;

  for (let i = 0; i < waves.length; i++) {
    const w = waves[i];
    const amp = (w.amp1 + (w.amp2 - w.amp1) * bMix) * fade;
    const scrollPhase = wrapPhaseRad(w.k * w.dz * scrollZ);
    const timePhase = wrapPhaseRad(w.speed * swellTime);
    const phase = w.k * (w.dx * wx + w.dz * wzLocal) - scrollPhase - timePhase;
    const s = Math.sin(phase);
    const c = Math.cos(phase);
    const hAmp = amp * w.horizRatio;
    dx += w.dx * hAmp * c;
    dy += amp * s;
    dz += w.dz * hAmp * c;
    const ka = w.k * amp;
    slopeX += w.dx * ka * c;
    slopeZ += w.dz * ka * c;
    crestRaw += s * ka * (i >= 2 ? 1.0 : 0.25);
  }

  out.dx = dx;
  out.dy = dy;
  out.dz = dz;
  out.slopeX = slopeX;
  out.slopeZ = slopeZ;
  out.crest = clamp((crestRaw / WATER_SWELL_SPEC.crestNorm - 0.18) / 0.62, 0, 1);
  return out;
}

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
