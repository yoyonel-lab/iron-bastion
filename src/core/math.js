// @ts-check
import * as THREE from 'three';

/** Fixed simulation step duration (seconds) corresponding to a 60 Hz deterministic tick. */
export const FIXED_DT = 1 / 60;
/** Normalized world-space unit vector pointing toward the directional sun light. */
export const SUN_DIR = new THREE.Vector3(-0.58, 0.3184, -0.79).normalize();

/**
 * Clamps `v` into the closed interval `[lo, hi]`.
 * @param {number} v
 * @param {number} lo
 * @param {number} hi
 * @returns {number}
 */
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Linearly interpolates between `a` and `b` by parameter `t` (unclamped).
 * @param {number} a
 * @param {number} b
 * @param {number} t
 * @returns {number}
 */
export const lerp = (a, b, t) => a + (b - a) * t;

/**
 * Cubic Hermite smoothstep in `[0, 1]` over `[e0, e1]`. Caller must ensure `e0 < e1` (no zero-span guard).
 * @param {number} e0 Lower edge.
 * @param {number} e1 Upper edge (strictly greater than `e0`).
 * @param {number} x Input value.
 * @returns {number}
 */
export const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Symmetric cubic ease-in-out curve mapping `[0, 1]` -> `[0, 1]`.
 * @param {number} t Normalized progress in `[0, 1]`.
 * @returns {number}
 */
export const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/**
 * Advances an analytical critically damped spring (`zeta = 1`) toward `target` over `dt` seconds.
 * Allocates a 2-element `[nextVal, nextVel]` tuple; avoid in tight per-particle loops if GC matters.
 * @param {number} val Current value.
 * @param {number} vel Current velocity (units/s).
 * @param {number} target Equilibrium target value.
 * @param {number} omega Natural angular frequency (rad/s).
 * @param {number} dt Time step (seconds).
 * @returns {[number, number]} `[nextVal, nextVel]`.
 */
export function stepCriticallyDampedSpring(val, vel, target, omega, dt) {
  const exp = Math.exp(-omega * dt);
  const diff = val - target;
  const temp = (vel + omega * diff) * dt;
  return [target + (diff + temp) * exp, (vel - omega * temp) * exp];
}

/**
 * Deterministic 1D sine hash returning a pseudo-random float in `[0, 1)`.
 * @param {number} n Integer or float seed coordinate.
 * @returns {number}
 */
export function hash1D(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Evaluates 1D gradient noise approximately in `[-1, 1]`.
 * @param {number} x Sample coordinate.
 * @returns {number}
 */
export function perlin1D(x) {
  const i = Math.floor(x),
    f = x - i;
  return lerp((hash1D(i) * 2 - 1) * f, (hash1D(i + 1) * 2 - 1) * (f - 1), f * f * (3 - 2 * f)) * 2.0;
}

const TILE_LUT_FAST_LIMIT = 256;
const _tileHashCache = new Map();
const _tileHashFast = [];

function getTileHashLut(period) {
  let lut = period < TILE_LUT_FAST_LIMIT ? _tileHashFast[period] : _tileHashCache.get(period);
  if (lut) return lut;
  lut = new Float32Array(period * period);
  for (let b = 0; b < period; b++) {
    for (let a = 0, row = b * period; a < period; a++) {
      const s = Math.sin(a * 127.1 + b * 269.5) * 43758.5453;
      lut[row + a] = s - Math.floor(s);
    }
  }
  if (period < TILE_LUT_FAST_LIMIT) _tileHashFast[period] = lut;
  else _tileHashCache.set(period, lut);
  return lut;
}

const wrapIdx = (fl, period, isPow2) => (isPow2 ? fl & (period - 1) : ((fl % period) + period) % period);

/**
 * Evaluates seamless periodic 2D value noise in `[0, 1)` wrapping at `period` along both axes.
 * Caches a `period * period` `Float32Array` lattice LUT per period.
 * @param {number} x X coordinate in lattice space.
 * @param {number} y Y coordinate in lattice space.
 * @param {number} period Positive integer repeat period (`>= 1`).
 * @returns {number}
 */
export function tileNoise2D(x, y, period) {
  const flX = Math.floor(x),
    flY = Math.floor(y),
    pow2 = (period & (period - 1)) === 0;
  const xi = wrapIdx(flX, period, pow2),
    yi = wrapIdx(flY, period, pow2);
  const x1 = xi + 1 === period ? 0 : xi + 1,
    y1 = yi + 1 === period ? 0 : yi + 1;
  const fx = x - flX,
    fy = y - flY;
  const ux = fx * fx * (3 - 2 * fx),
    uy = fy * fy * (3 - 2 * fy);
  const lut = getTileHashLut(period);
  const r0 = yi * period,
    r1 = y1 * period;
  const n0 = lut[r0 + xi] + (lut[r0 + x1] - lut[r0 + xi]) * ux;
  const n1 = lut[r1 + xi] + (lut[r1 + x1] - lut[r1 + xi]) * ux;
  return n0 + (n1 - n0) * uy;
}

/**
 * Evaluates normalized seamless 2D fractional Brownian motion in `[0, 1)` over `[0, 1]` UV coordinates.
 * @param {number} u Normalized horizontal UV coordinate.
 * @param {number} v Normalized vertical UV coordinate.
 * @param {number} baseFreq Positive integer base lattice frequency (doubles each octave).
 * @param {number} [octaves=4] Number of octaves (`>= 1`).
 * @returns {number}
 */
export function tileFbm2D(u, v, baseFreq, octaves = 4) {
  let sum = 0,
    amp = 0.5,
    freq = baseFreq,
    norm = 0;
  for (let i = 0; i < octaves; i++, norm += amp, amp *= 0.5, freq *= 2)
    sum += amp * tileNoise2D(u * freq, v * freq, freq);
  return sum / norm;
}

function buildTileAxisLut(size, period, offset) {
  const i0 = new Int32Array(size),
    i1 = new Int32Array(size),
    u = new Float32Array(size);
  const pow2 = (period & (period - 1)) === 0,
    inv = 1 / size;
  for (let k = 0; k < size; k++) {
    const c = (k * inv + offset) * period,
      fl = Math.floor(c),
      f = c - fl;
    const p0 = wrapIdx(fl, period, pow2);
    i0[k] = p0;
    i1[k] = p0 + 1 === period ? 0 : p0 + 1;
    u[k] = f * f * (3 - 2 * f);
  }
  return { i0, i1, u };
}

/**
 * Precomputes a row-major `size * size` tileable 2D FBM field using separable 1D axis lookup tables.
 * @param {number} size Square grid resolution in pixels.
 * @param {number} baseFreq Positive integer base lattice frequency (doubles each octave).
 * @param {number} [octaves=4] Number of FBM octaves (`>= 1`).
 * @param {number} [uOff=0] Normalized U offset applied before wrapping.
 * @param {number} [vOff=0] Normalized V offset applied before wrapping.
 * @returns {Float32Array} Row-major `size * size` scalar field with values in `[0, 1)`.
 */
export function buildTileFbm2DField(size, baseFreq, octaves = 4, uOff = 0, vOff = 0) {
  const out = new Float32Array(size * size);
  let amp = 0.5 / (1 - Math.pow(0.5, octaves));
  let freq = baseFreq;
  for (let o = 0; o < octaves; o++, amp *= 0.5, freq *= 2) {
    const lut = getTileHashLut(freq);
    const xTab = buildTileAxisLut(size, freq, uOff);
    const yTab = buildTileAxisLut(size, freq, vOff);
    for (let y = 0; y < size; y++) {
      const r0 = yTab.i0[y] * freq,
        r1 = yTab.i1[y] * freq,
        uy = yTab.u[y],
        outRow = y * size;
      for (let x = 0; x < size; x++) {
        const a0 = xTab.i0[x],
          a1 = xTab.i1[x],
          ux = xTab.u[x];
        const n0 = lut[r0 + a0] + (lut[r0 + a1] - lut[r0 + a0]) * ux;
        const n1 = lut[r1 + a0] + (lut[r1 + a1] - lut[r1 + a0]) * ux;
        out[outRow + x] += amp * (n0 + (n1 - n0) * uy);
      }
    }
  }
  return out;
}
