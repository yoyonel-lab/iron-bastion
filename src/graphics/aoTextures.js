import * as THREE from 'three';
import { clamp } from '../core/math.js';

const RING_DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
];

function buildTapOffsets(radius) {
  const r = Math.max(1, Math.round(radius));
  const rd = Math.max(1, Math.round(radius * 0.7071));
  return RING_DIRS.map(([dx, dy]) => [dx * (dx && dy ? rd : r), dy * (dx && dy ? rd : r)]);
}

function sampleRingOcclusion(heightField, size, x, y, centerH, offsets) {
  let sum = 0;
  for (let i = 0; i < offsets.length; i++) {
    const sx = (x + offsets[i][0] + size) % size;
    const sy = (y + offsets[i][1] + size) % size;
    const dh = heightField[sy * size + sx] - centerH;
    if (dh > 0) sum += dh;
  }
  return sum / offsets.length;
}

/**
 * Computes a seamless tileable 2D multi-scale horizon/cavity Ambient Occlusion field [minAo..1]
 * from a normalized [0..1] procedural heightField using two concentric 8-tap rings.
 */
export function computeHeightFieldAO(
  heightField,
  size,
  { innerRadius = 2, outerRadius = 5, strength = 2.6, minAo = 0.28, bias = 0.02 } = {}
) {
  const ao = new Float32Array(size * size);
  const innerOff = buildTapOffsets(innerRadius);
  const outerOff = buildTapOffsets(outerRadius);

  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const idx = row + x;
      const h = heightField[idx];
      const occInner = sampleRingOcclusion(heightField, size, x, y, h, innerOff);
      const occOuter = sampleRingOcclusion(heightField, size, x, y, h, outerOff);
      const rawOcc = Math.max(0, occInner * 0.62 + occOuter * 0.38 - bias);
      ao[idx] = clamp(1.0 - rawOcc * strength, minAo, 1.0);
    }
  }
  return ao;
}

function toByte(v) {
  return clamp(Math.round(v * 255), 0, 255);
}

/**
 * Packs four material scalar fields into a single RGBA8 DataTexture (channel 0, mipmapped):
 * - R: Ambient Occlusion (Three.js native `aoMap` channel)
 * - G: Roughness (Three.js native `roughnessMap` channel)
 * - B: Cavity/Metalness mask (defaults to 255)
 * - A: Height (sampled via WebGL2 `textureLod(..., 0.0).a` in steep parallax relief mapping)
 */
export function packOrmhTexture(
  aoField,
  roughField,
  heightField,
  size,
  { repeat = 1, defaultRoughness = 0.72, metalnessByte = 255 } = {}
) {
  const count = size * size;
  const data = new Uint8Array(count * 4);
  const defR = toByte(defaultRoughness);

  for (let i = 0; i < count; i++) {
    const o = i * 4;
    data[o] = toByte(aoField[i]);
    data[o + 1] = roughField ? toByte(roughField[i]) : defR;
    data[o + 2] = metalnessByte;
    data[o + 3] = heightField ? toByte(heightField[i]) : 128;
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.channel = 0;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (repeat !== 1) tex.repeat.set(repeat, repeat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a compact 64x64 RGBA8 soft Gaussian radial contact-occlusion texture (4 KB)
 * used by the instanced world-space contact AO pool.
 */
export function buildRadialContactAoTexture(size = 64) {
  const data = new Uint8Array(size * size * 4);
  const invHalf = 2 / (size - 1);
  for (let y = 0; y < size; y++) {
    const dy = y * invHalf - 1;
    for (let x = 0; x < size; x++) {
      const dx = x * invHalf - 1;
      const r2 = dx * dx + dy * dy;
      const edgeFade = clamp(1 - r2, 0, 1);
      const gauss = Math.exp(-r2 * 2.65) * edgeFade * edgeFade;
      const a = toByte(gauss);
      const o = (y * size + x) * 4;
      data[o] = 255;
      data[o + 1] = 255;
      data[o + 2] = 255;
      data[o + 3] = a;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
