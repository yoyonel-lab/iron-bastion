// @ts-check
import * as THREE from 'three';

export const FIXED_DT = 1 / 60;
export const SUN_DIR = new THREE.Vector3(-0.58, 0.3184, -0.79).normalize();

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
export const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function stepCriticallyDampedSpring(val, vel, target, omega, dt) {
  const exp = Math.exp(-omega * dt);
  const diff = val - target;
  const temp = (vel + omega * diff) * dt;
  return [target + (diff + temp) * exp, (vel - omega * temp) * exp];
}

export function hash1D(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

export function perlin1D(x) {
  const i = Math.floor(x),
    f = x - i;
  return lerp((hash1D(i) * 2 - 1) * f, (hash1D(i + 1) * 2 - 1) * (f - 1), f * f * (3 - 2 * f)) * 2.0;
}

const _tileHashCache = new Map();
const _tileHashFast = [];

function getTileHashLut(period) {
  let lut = period < 256 ? _tileHashFast[period] : _tileHashCache.get(period);
  if (lut) return lut;
  lut = new Float32Array(period * period);
  for (let b = 0; b < period; b++) {
    for (let a = 0, row = b * period; a < period; a++) {
      const s = Math.sin(a * 127.1 + b * 269.5) * 43758.5453;
      lut[row + a] = s - Math.floor(s);
    }
  }
  if (period < 256) _tileHashFast[period] = lut;
  else _tileHashCache.set(period, lut);
  return lut;
}

const wrapIdx = (fl, period, isPow2) => (isPow2 ? fl & (period - 1) : ((fl % period) + period) % period);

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
