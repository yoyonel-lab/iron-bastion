import * as THREE from 'three';

export const FIXED_DT = 1 / 60;
export const SUN_DIR = new THREE.Vector3(-0.58, 0.19, -0.79).normalize();

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
export const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/**
 * Exact critically damped spring (zeta = 1.0, zero bounce/overshoot).
 * Returns [newValue, newVelocity].
 */
export function stepCriticallyDampedSpring(val, vel, target, omega, dt) {
  const exp = Math.exp(-omega * dt);
  const diff = val - target;
  const temp = (vel + omega * diff) * dt;
  const newVel = (vel - omega * temp) * exp;
  const newVal = target + (diff + temp) * exp;
  return [newVal, newVel];
}

export function hash1D(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/** Smooth 1D gradient noise for low-frequency explosion trauma decay. */
export function perlin1D(x) {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  const g0 = (hash1D(i) * 2 - 1) * f;
  const g1 = (hash1D(i + 1) * 2 - 1) * (f - 1);
  return lerp(g0, g1, u) * 2.0;
}

const _tileHashCache = new Map();
const _tileHashFast = [];

function getTileHashLut(period) {
  let lut = period < 256 ? _tileHashFast[period] : _tileHashCache.get(period);
  if (lut) return lut;
  lut = new Float32Array(period * period);
  for (let b = 0; b < period; b++) {
    const row = b * period;
    for (let a = 0; a < period; a++) {
      const s = Math.sin(a * 127.1 + b * 269.5) * 43758.5453;
      lut[row + a] = s - Math.floor(s);
    }
  }
  if (period < 256) _tileHashFast[period] = lut;
  else _tileHashCache.set(period, lut);
  return lut;
}

/** Seamless tileable 2D value noise for procedural PBR canvases (LUT-accelerated, ISO output). */
export function tileNoise2D(x, y, period) {
  const flX = Math.floor(x);
  const flY = Math.floor(y);
  const isPow2 = (period & (period - 1)) === 0;
  const xi = isPow2 ? flX & (period - 1) : ((flX % period) + period) % period;
  const yi = isPow2 ? flY & (period - 1) : ((flY % period) + period) % period;
  const x1 = xi + 1 === period ? 0 : xi + 1;
  const y1 = yi + 1 === period ? 0 : yi + 1;
  const fx = x - flX;
  const fy = y - flY;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const lut = getTileHashLut(period);
  const row0 = yi * period;
  const row1 = y1 * period;
  const n00 = lut[row0 + xi];
  const n10 = lut[row1 + xi];
  const n0 = n00 + (lut[row0 + x1] - n00) * ux;
  const n1 = n10 + (lut[row1 + x1] - n10) * ux;
  return n0 + (n1 - n0) * uy;
}

export function tileFbm2D(u, v, baseFreq, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let freq = baseFreq;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * tileNoise2D(u * freq, v * freq, freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}
