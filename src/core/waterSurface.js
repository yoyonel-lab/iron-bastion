// @ts-check
import { clamp } from './math.js';

const TWO_PI = Math.PI * 2;
const WAKE_MIN_SPEED = 4;
const wave = (dx, dz, k, amp1, amp2, speed, horizRatio) =>
  Object.freeze({ dx, dz, k, amp1, amp2, speed, horizRatio });

/**
 * Shared CPU/shader ocean swell specification (4 directional wave harmonics, radial fade distances in meters).
 * @readonly
 */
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

/**
 * Evaluates the smooth radial ocean swell attenuation mask in `[0, 1]` around `(0, focusZ)`,
 * fading to `0` at `fadeEndMeters` and suppressed linearly by `jungleMix`.
 * @param {number} wx World X coordinate (meters).
 * @param {number} [wzLocal=0] Camera-local Z coordinate (meters).
 * @param {number} [jungleMix=0] Sector-3 jungle blend factor in `[0, 1]`.
 * @returns {number}
 */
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

/**
 * Samples the 4-wave ocean swell displacement (`dx, dy, dz` in meters), surface slopes (`slopeX, slopeZ`),
 * and normalized whitecap crest intensity (`crest` in `[0, 1]`).
 * Defaults `out` to a shared module scratch object (0-GC, non-reentrant across back-to-back calls).
 * @param {number} wx World X coordinate (meters).
 * @param {number} wzWorld World Z coordinate including scroll (meters).
 * @param {number} [swellTime=0] Elapsed swell clock (seconds).
 * @param {number} [biomeMix=0] Sector-1/2 wave amplitude interpolation factor in `[0, 1]`.
 * @param {number} [jungleMix=0] Sector-3 jungle suppression factor in `[0, 1]`.
 * @param {number} [wzLocal=0] Unscrolled local Z coordinate (meters).
 * @param {{ dx: number, dy: number, dz: number, slopeX: number, slopeZ: number, crest: number }} [out] Mutable output struct.
 * @param {number} [heightScale=1.0] Amplitude scale clamped to `[0, 2.5]`.
 * @returns {{ dx: number, dy: number, dz: number, slopeX: number, slopeZ: number, crest: number }}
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

/**
 * Sector-3 Amazon river meandering centerline frequencies (rad/m) and half-width parameters (meters).
 * @readonly
 */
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
 * Evaluates the Amazon river centerline X (`center`) and `halfWidth` (meters) at world `zWorld`.
 * Defaults `out` to a shared module scratch object (0-GC, non-reentrant).
 * @param {number} zWorld World Z coordinate (meters).
 * @param {{ center: number, halfWidth: number }} [out] Mutable output struct.
 * @returns {{ center: number, halfWidth: number }}
 */
export function getAmazonRiverBounds(zWorld, out = _boundsScratch) {
  const R = AMAZON_RIVER_SPEC;
  out.center = Math.sin(zWorld * R.sinFreq) * R.sinAmp + Math.cos(zWorld * R.cosFreq) * R.cosAmp;
  out.halfWidth = R.baseHalfW + R.widthAmp * Math.sin(zWorld * R.widthFreq);
  return out;
}

const BASE64_LUT_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function decodeBase64Bytes(b64) {
  if (typeof b64 !== 'string' || !b64.length || b64.length % 4 !== 0 || !BASE64_LUT_RE.test(b64)) return null;
  const NodeBuf = globalThis.Buffer;
  if (NodeBuf) {
    const b = NodeBuf.from(b64, 'base64');
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  }
  if (typeof atob !== 'function') return null;
  try {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** Decodes an R8 Land+Water LUT descriptor (`Uint8Array` or base64) into a normalized runtime LUT. */
export function decodeLandWaterLut(spec) {
  if (!spec || !Number.isInteger(spec.width) || !Number.isInteger(spec.height)) return null;
  const data =
    spec.data instanceof Uint8Array
      ? spec.data
      : typeof spec.dataBase64 === 'string'
        ? decodeBase64Bytes(spec.dataBase64)
        : null;
  if (!data || data.length < spec.width * spec.height) return null;
  const minX = Number.isFinite(spec.minX) ? spec.minX : -120;
  const maxX = Number.isFinite(spec.maxX) ? spec.maxX : 120;
  const minZ = Number.isFinite(spec.minZ) ? spec.minZ : -310;
  const spanZ = Number.isFinite(spec.spanZ) && spec.spanZ > 1 ? spec.spanZ : 360;
  return {
    width: spec.width,
    height: spec.height,
    minX,
    maxX,
    invSpanX: 1 / Math.max(1e-4, maxX - minX),
    minZ,
    spanZ,
    invSpanZ: 1 / spanZ,
    data,
  };
}

/** @type {ReturnType<typeof decodeLandWaterLut>} */
let activeLandWaterLut = null;
/** Installs or clears (`null`) the active runtime R8 Land+Water LUT. */
export const setActiveLandWaterLut = (s = null) =>
  (activeLandWaterLut = !s ? null : s.invSpanX !== undefined ? s : decodeLandWaterLut(s));
/** Returns the currently active R8 Land+Water LUT (`null` if analytical/open mode). */
export const getActiveLandWaterLut = () => activeLandWaterLut;

/** Bilinearly samples the R8 Land+Water LUT at `(x, zWorld)`, returning water coverage `[0..1]`. */
export function sampleLandWaterLut(x, zWorld, lut = activeLandWaterLut) {
  if (!lut) return 1;
  let v = ((zWorld - lut.minZ) * lut.invSpanZ) % 1;
  if (v < 0) v += 1;
  const fx = clamp((x - lut.minX) * lut.invSpanX, 0, 1) * (lut.width - 1);
  const fy = v * (lut.height - 1);
  const x0 = fx | 0,
    y0 = fy | 0;
  const x1 = x0 + 1 < lut.width ? x0 + 1 : x0;
  const y1 = y0 + 1 < lut.height ? y0 + 1 : 0;
  const tx = fx - x0,
    ty = fy - y0,
    d = lut.data,
    r0 = y0 * lut.width,
    r1 = y1 * lut.width;
  const a = d[r0 + x0] + (d[r0 + x1] - d[r0 + x0]) * tx;
  return (a + (d[r1 + x0] + (d[r1 + x1] - d[r1 + x0]) * tx - a) * ty) / 255;
}

/**
 * Returns `[0..1]` water coverage at `(x, zWorld)`: `1` in open ocean (S1/S2) or river channel,
 * smoothly blending to `0` on S3 jungle riverbanks (or sampling the active Blender Land+Water LUT when enabled).
 * @param {number} x World X coordinate (meters).
 * @param {number} zWorld World Z coordinate (meters).
 * @param {number} [level=1] 1-based sector index (`3` forces river mask).
 * @param {number} [jungleMix=0] Jungle biome transition blend in `[0, 1]`.
 * @returns {number}
 */
export function getWaterSurfaceFactor(x, zWorld, level = 1, jungleMix = 0) {
  if (activeLandWaterLut) return sampleLandWaterLut(x, zWorld, activeLandWaterLut);
  const jMix = level === 3 ? Math.max(jungleMix, 1) : clamp(jungleMix, 0, 1);
  if (jMix <= 0.001) return 1;
  const { center, halfWidth } = getAmazonRiverBounds(zWorld, _boundsScratch);
  const t = clamp((Math.abs(x - center) - (halfWidth - 1.4)) / 2.6, 0, 1);
  return 1 - jMix + jMix * (1 - t * t * (3 - 2 * t));
}

/**
 * Returns `true` if `(x, zWorld)` lies over open water (or inside the S3 river channel / active LUT water mask).
 * @param {number} x World X coordinate (meters).
 * @param {number} zWorld World Z coordinate (meters).
 * @param {number} [level=1] 1-based sector index.
 * @param {number} [jungleMix=0] Jungle biome blend in `[0, 1]`.
 * @param {number} [margin=0.6] Inward riverbank safety margin (meters).
 * @returns {boolean}
 */
export function isOverWater(x, zWorld, level = 1, jungleMix = 0, margin = 0.6) {
  if (activeLandWaterLut) {
    const thresh = clamp(0.5 + margin * 0.08, 0.5, 0.9);
    return sampleLandWaterLut(x, zWorld, activeLandWaterLut) >= thresh;
  }
  if (level !== 3 && jungleMix <= 0.35) return true;
  const { center, halfWidth } = getAmazonRiverBounds(zWorld, _boundsScratch);
  return Math.abs(x - center) <= halfWidth - margin;
}

const _splashProfileScratch = { width: 1, height: 1 };

/**
 * Dimensionless shape constants governing water-impact splash column and expanding surface ring curves.
 * @readonly
 */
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
 * Computes peak splash plume `{ width, height }` (meters) from impactor radius, vertical speed, and density.
 * Defaults `out` to a shared module scratch object (0-GC, non-reentrant).
 * @param {number} [objRadius=1.5] Impactor radius (meters, clamped `[0.2, 22.0]`).
 * @param {number} [impactVy=16.0] Vertical impact speed (m/s).
 * @param {number} [densityMul=1.0] Material/water density multiplier (clamped `[0.5, 1.8]`).
 * @param {{ width: number, height: number }} [out] Mutable output struct.
 * @returns {{ width: number, height: number }}
 */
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

/**
 * Evaluates instantaneous splash plume dimensions (`colRadius`, `colHeight`, `ringRadius` in meters)
 * and liveness flags at elapsed `age` (seconds).
 * Defaults `out` to a shared module scratch object (0-GC, non-reentrant).
 * @param {number} age Elapsed time since water impact (seconds).
 * @param {number} colLife Plume column lifetime (seconds, floored at `0.1`).
 * @param {number} ringLife Surface ring lifetime (seconds, floored at `0.1`).
 * @param {number} widthScale Peak plume width scale (meters).
 * @param {number} heightScale Peak plume height scale (meters).
 * @param {{ colRadius: number, colHeight: number, ringRadius: number, colAlive: boolean, ringAlive: boolean }} [out] Mutable output struct.
 * @returns {{ colRadius: number, colHeight: number, ringRadius: number, colAlive: boolean, ringAlive: boolean }}
 */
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

/**
 * Computes water-wake scaling factors from craft `forwardSpeed` (m/s), returning zeros at or below `4` m/s.
 * Defaults `out` to a shared module scratch object (0-GC, non-reentrant).
 * @param {number} [forwardSpeed=0] Forward airspeed over water (m/s).
 * @param {{ ratio: number, intensity: number, widthMul: number, heightMul: number, lengthMul: number }} [out] Mutable output struct.
 * @returns {{ ratio: number, intensity: number, widthMul: number, heightMul: number, lengthMul: number }}
 */
export function computeWakeSpeedProfile(forwardSpeed = 0, out = _wakeSpeedScratch) {
  if (forwardSpeed <= WAKE_MIN_SPEED) {
    out.ratio = out.intensity = out.widthMul = out.heightMul = out.lengthMul = 0;
    return out;
  }
  const s = clamp((forwardSpeed - WAKE_MIN_SPEED) / 68, 0, 1.85);
  out.ratio = s;
  out.intensity = clamp(Math.pow(s, 0.85), 0, 1.35);
  out.widthMul = clamp(0.45 + 0.55 * s, 0, 1.48);
  out.heightMul = clamp(0.32 + 0.68 * s, 0, 1.62);
  out.lengthMul = clamp(0.42 + 0.58 * s, 0, 1.46);
  return out;
}
