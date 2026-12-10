import * as THREE from 'three';
import { clamp } from '../core/math.js';

const RING_DIRS = [1, 0, -1, 0, 0, 1, 0, -1, 1, 1, -1, 1, 1, -1, -1, -1];
const toByte = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0);
function buildTapOffsets(radius) {
  const [r, rd] = [Math.max(1, Math.round(radius)), Math.max(1, Math.round(radius * 0.7071))];
  const [dx, dy] = [new Int32Array(8), new Int32Array(8)];
  for (let i = 0; i < 8; i++) {
    const [rx, ry] = [RING_DIRS[i * 2], RING_DIRS[i * 2 + 1]];
    const step = rx && ry ? rd : r;
    [dx[i], dy[i]] = [rx * step, ry * step];
  }
  return [dx, dy];
}
function sampleRing(hf, size, mask, isPow2, x, h, dx, rows) {
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    const dh = hf[rows[i] + (isPow2 ? (x + dx[i]) & mask : (x + dx[i] + size) % size)] - h;
    if (dh > 0) sum += dh;
  }
  return sum * 0.125;
}
export function computeHeightFieldAO(hf, size, opts = {}) {
  const { innerRadius = 2, outerRadius = 5, strength = 2.6, minAo = 0.28, bias = 0.02 } = opts;
  const ao = new Float32Array(size * size);
  const [[inDx, inDy], [outDx, outDy]] = [buildTapOffsets(innerRadius), buildTapOffsets(outerRadius)];
  const [inRows, outRows] = [new Int32Array(8), new Int32Array(8)];
  const [isPow2, mask] = [(size & (size - 1)) === 0, size - 1];
  const fillRows = (rows, y, dy) => {
    for (let i = 0; i < 8; i++) rows[i] = (isPow2 ? (y + dy[i]) & mask : (y + dy[i] + size) % size) * size;
  };
  for (let y = 0; y < size; y++) {
    fillRows(inRows, y, inDy);
    fillRows(outRows, y, outDy);
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const h = hf[idx];
      const occ =
        sampleRing(hf, size, mask, isPow2, x, h, inDx, inRows) * 0.62 +
        sampleRing(hf, size, mask, isPow2, x, h, outDx, outRows) * 0.38 -
        bias;
      ao[idx] = occ > 0 ? clamp(1 - occ * strength, minAo, 1) : 1;
    }
  }
  return ao;
}
const makeDataTex = (data, size, wrap, repeat = 1) => {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  Object.assign(tex, {
    wrapS: wrap,
    wrapT: wrap,
    magFilter: THREE.LinearFilter,
    minFilter: THREE.LinearMipmapLinearFilter,
  });
  Object.assign(tex, { generateMipmaps: true, needsUpdate: true });
  if (repeat !== 1) tex.repeat.set(repeat, repeat);
  return tex;
};
export function packOrmhTexture(aoField, roughField, heightField, size, opts = {}) {
  const { repeat = 1, defaultRoughness = 0.72, metalnessByte = 255 } = opts;
  const [count, data, defR] = [size * size, new Uint8Array(size * size * 4), toByte(defaultRoughness)];
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    data[o] = toByte(aoField[i]);
    data[o + 1] = roughField ? toByte(roughField[i]) : defR;
    data[o + 2] = metalnessByte;
    data[o + 3] = heightField ? toByte(heightField[i]) : 128;
  }
  return Object.assign(makeDataTex(data, size, THREE.RepeatWrapping, repeat), { channel: 0 });
}
export function buildRadialContactAoTexture(size = 64) {
  const [data, invHalf] = [new Uint8Array(size * size * 4), 2 / (size - 1)];
  for (let y = 0; y < size; y++) {
    const dy = y * invHalf - 1;
    for (let x = 0; x < size; x++) {
      const dx = x * invHalf - 1;
      const r2 = dx * dx + dy * dy;
      const ef = clamp(1 - r2, 0, 1);
      const o = (y * size + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = 255;
      data[o + 3] = toByte(Math.exp(-r2 * 2.65) * ef * ef);
    }
  }
  return makeDataTex(data, size, THREE.ClampToEdgeWrapping);
}
