import * as THREE from 'three';
import { clamp, tileFbm2D } from '../core/math.js';

export function createSobelTextures(heightField, size, strength = 2.4) {
  const normData = new Uint8Array(size * size * 4);
  const heightData = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;

      const tl = heightField[ym * size + xm];
      const t = heightField[ym * size + x];
      const tr = heightField[ym * size + xp];
      const l = heightField[y * size + xm];
      const c = heightField[y * size + x];
      const r = heightField[y * size + xp];
      const bl = heightField[yp * size + xm];
      const b = heightField[yp * size + x];
      const br = heightField[yp * size + xp];

      const dx = tr + 2 * r + br - (tl + 2 * l + bl);
      const dy = bl + 2 * b + br - (tl + 2 * t + tr);
      const nx = -dx * strength;
      const ny = -dy * strength;
      const invLen = 1.0 / Math.hypot(nx, ny, 1.0);

      const idx = (y * size + x) * 4;
      normData[idx] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
      normData[idx + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
      normData[idx + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      normData[idx + 3] = 255;

      const hc = clamp(Math.round(c * 255), 0, 255);
      heightData[idx] = hc;
      heightData[idx + 1] = hc;
      heightData[idx + 2] = hc;
      heightData[idx + 3] = 255;
    }
  }

  const normalMap = new THREE.DataTexture(normData, size, size, THREE.RGBAFormat);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.magFilter = THREE.LinearFilter;
  normalMap.minFilter = THREE.LinearMipmapLinearFilter;
  normalMap.generateMipmaps = true;
  normalMap.needsUpdate = true;

  const heightMap = new THREE.DataTexture(heightData, size, size, THREE.RGBAFormat);
  heightMap.wrapS = heightMap.wrapT = THREE.RepeatWrapping;
  heightMap.magFilter = THREE.LinearFilter;
  heightMap.minFilter = THREE.LinearFilter;
  heightMap.needsUpdate = true;

  return { normalMap, heightMap };
}

function makeCanvasTexture(canvas, srgb = true, repeat = 1) {
  const tex = new THREE.CanvasTexture(canvas);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  if (repeat !== 1) tex.repeat.set(repeat, repeat);
  return tex;
}

function buildArwingWhiteMap() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#dde3ec';
  ctx.fillRect(0, 0, 512, 512);
  ctx.strokeStyle = 'rgba(42, 56, 78, 0.42)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 512; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(512, i);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(180, 195, 215, 0.32)';
  for (let y = 0; y < 512; y += 128) {
    for (let x = 0; x < 512; x += 128) ctx.fillRect(x + 4, y + 4, 56, 56);
  }
  ctx.fillStyle = '#c8343c';
  ctx.fillRect(0, 224, 512, 18);
  ctx.fillStyle = '#1d2b44';
  ctx.font = 'bold 28px monospace';
  ctx.fillText('STAR FOX', 165, 208);
  ctx.fillStyle = 'rgba(30, 42, 62, 0.38)';
  for (let y = 10; y < 512; y += 32) {
    for (let x = 10; x < 512; x += 32) ctx.fillRect(x, y, 2, 2);
  }
  return makeCanvasTexture(c, true);
}

function buildArwingBlueMap() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#3154e0';
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = 'rgba(12, 24, 70, 0.45)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 256; i += 64) ctx.strokeRect(i + 2, 2, 60, 252);
  ctx.fillStyle = '#dceaff';
  ctx.font = 'bold 42px monospace';
  ctx.fillText('04', 94, 140);
  return makeCanvasTexture(c, true);
}

function writeArmorTexel(x, y, sz, armorHeight, armData, rghData) {
  const n = tileFbm2D(x / sz, y / sz, 8, 4);
  const px = x % 64;
  const py = y % 64;
  const seam = px < 2 || py < 2 ? 0.0 : 1.0;
  const bevel = px < 5 || py < 5 ? 0.85 : 1.0;
  const rivet = (px === 9 || px === 55) && (py === 9 || py === 55) ? 1.18 : 1.0;
  const h = clamp(seam * bevel * (0.58 + 0.34 * n) * rivet, 0, 1);
  armorHeight[y * sz + x] = h;

  const cVal = clamp(Math.round((74 + n * 38) * (0.45 + 0.55 * seam) * (rivet > 1 ? 1.15 : 1)), 0, 225);
  const idx = (y * sz + x) * 4;
  armData[idx] = cVal;
  armData[idx + 1] = Math.round(cVal * 1.04);
  armData[idx + 2] = Math.round(cVal * 1.12);
  armData[idx + 3] = 255;

  const rough = clamp(Math.round((0.46 + (1 - h) * 0.42) * 255), 80, 240);
  rghData[idx] = rough;
  rghData[idx + 1] = rough;
  rghData[idx + 2] = rough;
  rghData[idx + 3] = 255;
}

function buildArmorMaps(sz) {
  const armorHeight = new Float32Array(sz * sz);
  const armC = document.createElement('canvas');
  armC.width = armC.height = sz;
  const armCtx = armC.getContext('2d');
  const rghC = document.createElement('canvas');
  rghC.width = rghC.height = sz;
  const rghCtx = rghC.getContext('2d');
  const armImg = armCtx.createImageData(sz, sz);
  const rghImg = rghCtx.createImageData(sz, sz);

  for (let y = 0; y < sz; y++) {
    for (let x = 0; x < sz; x++) {
      writeArmorTexel(x, y, sz, armorHeight, armImg.data, rghImg.data);
    }
  }
  armCtx.putImageData(armImg, 0, 0);
  rghCtx.putImageData(rghImg, 0, 0);
  const armorSobel = createSobelTextures(armorHeight, sz, 2.8);
  armorSobel.normalMap.repeat.set(2, 2);
  armorSobel.heightMap.repeat.set(2, 2);

  return {
    armorMap: makeCanvasTexture(armC, true, 2),
    armorRoughMap: makeCanvasTexture(rghC, false, 2),
    armorNormalMap: armorSobel.normalMap,
    armorHeightMap: armorSobel.heightMap,
  };
}

function buildRockMaps(sz) {
  const rockHeight = new Float32Array(sz * sz);
  const rkC = document.createElement('canvas');
  rkC.width = rkC.height = sz;
  const rkCtx = rkC.getContext('2d');
  const rkImg = rkCtx.createImageData(sz, sz);
  for (let y = 0; y < sz; y++) {
    for (let x = 0; x < sz; x++) {
      const u = x / sz;
      const v = y / sz;
      const strata = Math.sin(v * Math.PI * 16 + tileFbm2D(u, v, 6, 3) * 3.5) * 0.5 + 0.5;
      const h = clamp(0.38 * strata + 0.62 * tileFbm2D(u, v, 10, 4), 0, 1);
      rockHeight[y * sz + x] = h;
      const idx = (y * sz + x) * 4;
      rkImg.data[idx] = Math.round(72 + h * 68);
      rkImg.data[idx + 1] = Math.round(78 + h * 64);
      rkImg.data[idx + 2] = Math.round(86 + h * 58);
      rkImg.data[idx + 3] = 255;
    }
  }
  rkCtx.putImageData(rkImg, 0, 0);
  const rockSobel = createSobelTextures(rockHeight, sz, 3.2);
  return {
    rockMap: makeCanvasTexture(rkC, true),
    rockNormalMap: rockSobel.normalMap,
    rockHeightMap: rockSobel.heightMap,
  };
}

function buildOceanNormalMap(sz) {
  const waveHeight = new Float32Array(sz * sz);
  for (let y = 0; y < sz; y++) {
    for (let x = 0; x < sz; x++) {
      const u = x / sz;
      const v = y / sz;
      const swell =
        Math.sin((u * 4 + v * 2) * Math.PI * 2) * 0.25 + Math.sin((u * 2 - v * 6) * Math.PI * 2) * 0.22;
      const chop = tileFbm2D(u, v, 12, 4);
      waveHeight[y * sz + x] = clamp(0.5 + swell * 0.35 + (chop - 0.5) * 0.85, 0, 1);
    }
  }
  return createSobelTextures(waveHeight, sz, 2.2).normalMap;
}

function buildVenomMap() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#1b202b';
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = 'rgba(72, 200, 255, 0.28)';
  ctx.lineWidth = 2;
  for (let y = 0; y < 256; y += 32) {
    for (let x = 0; x < 256; x += 32) ctx.strokeRect(x + 3, y + 3, 26, 26);
  }
  return makeCanvasTexture(c, true);
}

/** Procedural Canvas2D PBR textures + Sobel normal/height/roughness maps. */
export function buildTextures() {
  const sz = 256;
  return {
    arwingWhiteMap: buildArwingWhiteMap(),
    arwingBlueMap: buildArwingBlueMap(),
    ...buildArmorMaps(sz),
    ...buildRockMaps(sz),
    oceanNormalMap: buildOceanNormalMap(sz),
    venomMap: buildVenomMap(),
  };
}
