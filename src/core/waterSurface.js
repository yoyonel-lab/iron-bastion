// @ts-check
import { clamp } from './math.js';

const TWO_PI = Math.PI * 2;
const wave = (dx, dz, k, amp1, amp2, speed, horizRatio) =>
  Object.freeze({ dx, dz, k, amp1, amp2, speed, horizRatio });

export const WATER_SWELL_SPEC = Object.freeze({
  fadeStartMeters: 145.0,
  fadeEndMeters: 275.0,
  focusZ: -25.0,
  crestNorm: 0.072,
  waves: Object.freeze([
    wave(0.34, 0.9404, 0.142, 0.24, 0.08, 1.85, 1.25),
    wave(-0.72, 0.694, 0.235, 0.14, 0.055, 2.35, 1.22),
    wave(0.24, 0.9708, 0.425, 0.07, 0.085, 3.25, 1.15),
    wave(-0.52, 0.8542, 0.67, 0.04, 0.05, 3.95, 1.08),
  ]),
});

const _swellScratch = { dx: 0, dy: 0, dz: 0, slopeX: 0, slopeZ: 0, crest: 0 };
const wrapPhaseRad = (v) => {
  const r = v % TWO_PI;
  return r < 0 ? r + TWO_PI : r;
};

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
  const fade =
    evalWaterSwellFade(wx, wzLocal, jungleMix) * clamp(Number.isFinite(heightScale) ? heightScale : 1.0, 0, 2.5);
  if (fade <= 0.0001) {
    out.dx = out.dy = out.dz = out.slopeX = out.slopeZ = out.crest = 0;
    return out;
  }
  const bMix = clamp(biomeMix || 0, 0, 1);
  const scrollZ = wzLocal - wzWorld;
  let dx = 0,
    dy = 0,
    dz = 0,
    slopeX = 0,
    slopeZ = 0,
    crestRaw = 0;
  const waves = WATER_SWELL_SPEC.waves;
  for (let i = 0; i < waves.length; i++) {
    const w = waves[i];
    const amp = (w.amp1 + (w.amp2 - w.amp1) * bMix) * fade;
    const phase =
      w.k * (w.dx * wx + w.dz * wzLocal) - wrapPhaseRad(w.k * w.dz * scrollZ) - wrapPhaseRad(w.speed * swellTime);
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
export const AMAZON_RIVER_SPEC = Object.freeze({
  sinFreq: 0.014,
  sinAmp: 7.5,
  cosFreq: 0.031,
  cosAmp: 3.5,
  baseHalfW: 15.5,
  widthAmp: 2.2,
  widthFreq: 0.043,
});

export function getAmazonRiverBounds(zWorld, out = _boundsScratch) {
  const R = AMAZON_RIVER_SPEC;
  out.center = Math.sin(zWorld * R.sinFreq) * R.sinAmp + Math.cos(zWorld * R.cosFreq) * R.cosAmp;
  out.halfWidth = R.baseHalfW + R.widthAmp * Math.sin(zWorld * R.widthFreq);
  return out;
}

export function getWaterSurfaceFactor(x, zWorld, level = 1, jungleMix = 0) {
  const jMix = level === 3 ? Math.max(jungleMix, 1) : clamp(jungleMix, 0, 1);
  if (jMix <= 0.001) return 1;
  const { center, halfWidth } = getAmazonRiverBounds(zWorld, _boundsScratch);
  const t = clamp((Math.abs(x - center) - (halfWidth - 1.4)) / 2.6, 0, 1);
  return 1 - jMix + jMix * (1 - t * t * (3 - 2 * t));
}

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

export function computeSplashProfile(
  objRadius = 1.5,
  impactVy = 16.0,
  densityMul = 1.0,
  out = _splashProfileScratch
) {
  const rObj = clamp(objRadius || 1.5, 0.2, 22.0);
  const spd = clamp(Math.abs(impactVy) / 18.0, 0.35, 2.2);
  const dMul = clamp(densityMul || 1.0, 0.5, 1.8);
  out.width = clamp(rObj * (0.95 + 0.22 * spd) * Math.pow(dMul, 0.45), 0.35, 18.0);
  out.height = clamp((0.65 + rObj * 1.45) * (0.52 + 0.55 * spd) * dMul, 0.65, 26.0);
  return out;
}

const _liveEnvScratch = { colRadius: 0, colHeight: 0, ringRadius: 0, colAlive: false, ringAlive: false };

export function evalSplashLiveEnvelope(age, colLife, ringLife, widthScale, heightScale, out = _liveEnvScratch) {
  const safeAge = Math.max(0, age || 0);
  const cLife = Math.max(0.1, colLife || 0.8);
  const rLife = Math.max(0.1, ringLife || 1.2);
  const E = SPLASH_ENVELOPE;
  out.colAlive = safeAge < cLife;
  out.ringAlive = safeAge < rLife;
  if (out.colAlive) {
    const u = clamp(safeAge / cLife, 0, 1);
    const rise = Math.sin(Math.min(u / E.colRisePeakU, 1) * Math.PI * 0.5);
    const drop = Math.pow(Math.max(0, (u - E.colFallStartU) / (1 - E.colFallStartU)), E.colFallPow);
    out.colHeight = Math.max(0.04, rise * (1 - drop * E.colFallShrink) - drop * E.colTipSagFrac) * heightScale;
    out.colRadius = (E.colSpreadBase + Math.pow(u, E.colSpreadPow) * E.colSpreadGrow) * widthScale;
  } else out.colHeight = out.colRadius = 0;
  out.ringRadius = out.ringAlive
    ? (E.ringR0 + Math.pow(clamp(safeAge / rLife, 0, 1), E.ringPow) * E.ringGrow) * widthScale
    : 0;
  return out;
}

const _wakeSpeedScratch = { ratio: 0, intensity: 0, widthMul: 0, heightMul: 0, lengthMul: 0 };

export function computeWakeSpeedProfile(forwardSpeed = 0, out = _wakeSpeedScratch) {
  if (forwardSpeed <= 4) {
    out.ratio = out.intensity = out.widthMul = out.heightMul = out.lengthMul = 0;
    return out;
  }
  const s = clamp((forwardSpeed - 4) / 68, 0, 1.85);
  out.ratio = s;
  out.intensity = clamp(Math.pow(s, 0.85), 0, 1.35);
  out.widthMul = clamp(0.45 + 0.55 * s, 0, 1.48);
  out.heightMul = clamp(0.32 + 0.68 * s, 0, 1.62);
  out.lengthMul = clamp(0.42 + 0.58 * s, 0, 1.46);
  return out;
}
