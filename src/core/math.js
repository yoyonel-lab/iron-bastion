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

/** Seamless tileable 2D value noise for procedural PBR canvases. */
export function tileNoise2D(x, y, period) {
  const xi = ((Math.floor(x) % period) + period) % period;
  const yi = ((Math.floor(y) % period) + period) % period;
  const x1 = (xi + 1) % period;
  const y1 = (yi + 1) % period;
  const fx = x - Math.floor(x);
  const fy = y - Math.floor(y);
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const h = (a, b) => {
    const s = Math.sin(a * 127.1 + b * 269.5) * 43758.5453;
    return s - Math.floor(s);
  };
  return lerp(lerp(h(xi, yi), h(x1, yi), ux), lerp(h(xi, y1), h(x1, y1), ux), uy);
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
