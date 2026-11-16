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
      const t  = heightField[ym * size + x];
      const tr = heightField[ym * size + xp];
      const l  = heightField[y * size + xm];
      const c  = heightField[y * size + x];
      const r  = heightField[y * size + xp];
      const bl = heightField[yp * size + xm];
      const b  = heightField[yp * size + x];
      const br = heightField[yp * size + xp];

      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      let nx = -dx * strength;
      let ny = -dy * strength;
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen; ny *= invLen; nz *= invLen;

      const idx = (y * size + x) * 4;
      normData[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      normData[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normData[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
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
  normalMap.needsUpdate = true;

  const heightMap = new THREE.DataTexture(heightData, size, size, THREE.RGBAFormat);
  heightMap.wrapS = heightMap.wrapT = THREE.RepeatWrapping;
  heightMap.needsUpdate = true;

  return { normalMap, heightMap };
}

/** Procedural Canvas2D PBR textures + Sobel normal/height/roughness maps. */
export function buildTextures() {
  const awC = document.createElement('canvas');
  awC.width = awC.height = 512;
  const awCtx = awC.getContext('2d');
  awCtx.fillStyle = '#dde3ec';
  awCtx.fillRect(0, 0, 512, 512);
  awCtx.strokeStyle = 'rgba(42, 56, 78, 0.42)';
  awCtx.lineWidth = 2;
  for (let i = 0; i <= 512; i += 64) {
    awCtx.beginPath(); awCtx.moveTo(i, 0); awCtx.lineTo(i, 512); awCtx.stroke();
    awCtx.beginPath(); awCtx.moveTo(0, i); awCtx.lineTo(512, i); awCtx.stroke();
  }
  awCtx.fillStyle = 'rgba(180, 195, 215, 0.32)';
  for (let y = 0; y < 512; y += 128) {
    for (let x = 0; x < 512; x += 128) {
      awCtx.fillRect(x + 4, y + 4, 56, 56);
    }
  }
  awCtx.fillStyle = '#c8343c';
  awCtx.fillRect(0, 224, 512, 18);
  awCtx.fillStyle = '#1d2b44';
  awCtx.font = 'bold 28px monospace';
  awCtx.fillText('STAR FOX', 165, 208);
  awCtx.fillStyle = 'rgba(30, 42, 62, 0.38)';
  for (let y = 10; y < 512; y += 32) {
    for (let x = 10; x < 512; x += 32) {
      awCtx.fillRect(x, y, 2, 2);
    }
  }
  const arwingWhiteMap = new THREE.CanvasTexture(awC);
  arwingWhiteMap.colorSpace = THREE.SRGBColorSpace;
  arwingWhiteMap.wrapS = arwingWhiteMap.wrapT = THREE.RepeatWrapping;

  const blC = document.createElement('canvas');
  blC.width = blC.height = 256;
  const blCtx = blC.getContext('2d');
  blCtx.fillStyle = '#3154e0';
  blCtx.fillRect(0, 0, 256, 256);
  blCtx.strokeStyle = 'rgba(12, 24, 70, 0.45)';
  blCtx.lineWidth = 2;
  for (let i = 0; i <= 256; i += 64) {
    blCtx.strokeRect(i + 2, 2, 60, 252);
  }
  blCtx.fillStyle = '#dceaff';
  blCtx.font = 'bold 42px monospace';
  blCtx.fillText('04', 94, 140);
  const arwingBlueMap = new THREE.CanvasTexture(blC);
  arwingBlueMap.colorSpace = THREE.SRGBColorSpace;
  arwingBlueMap.wrapS = arwingBlueMap.wrapT = THREE.RepeatWrapping;

  const sz = 256;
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
      const u = x / sz, v = y / sz;
      const n = tileFbm2D(u, v, 8, 4);
      const px = x % 64, py = y % 64;
      const seam = (px < 2 || py < 2) ? 0.0 : 1.0;
      const bevel = (px >= 2 && px < 5) || (py >= 2 && py < 5) ? 0.85 : 1.0;
      const rivet = ((px === 9 || px === 55) && (py === 9 || py === 55)) ? 1.18 : 1.0;
      const h = clamp(seam * bevel * (0.58 + 0.34 * n) * rivet, 0, 1);
      armorHeight[y * sz + x] = h;

      const base = 74 + n * 38;
      const cVal = clamp(Math.round(base * (0.45 + 0.55 * seam) * (rivet > 1 ? 1.15 : 1)), 0, 225);
      const idx = (y * sz + x) * 4;
      armImg.data[idx] = cVal;
      armImg.data[idx + 1] = Math.round(cVal * 1.04);
      armImg.data[idx + 2] = Math.round(cVal * 1.12);
      armImg.data[idx + 3] = 255;

      const rough = clamp(Math.round((0.46 + (1 - h) * 0.42) * 255), 80, 240);
      rghImg.data[idx] = rough;
      rghImg.data[idx + 1] = rough;
      rghImg.data[idx + 2] = rough;
      rghImg.data[idx + 3] = 255;
    }
  }
  armCtx.putImageData(armImg, 0, 0);
  rghCtx.putImageData(rghImg, 0, 0);
  const armorMap = new THREE.CanvasTexture(armC);
  armorMap.colorSpace = THREE.SRGBColorSpace;
  armorMap.wrapS = armorMap.wrapT = THREE.RepeatWrapping;
  armorMap.repeat.set(2, 2);

  const armorRoughMap = new THREE.CanvasTexture(rghC);
  armorRoughMap.wrapS = armorRoughMap.wrapT = THREE.RepeatWrapping;
  armorRoughMap.repeat.set(2, 2);
  const armorSobel = createSobelTextures(armorHeight, sz, 2.8);
  armorSobel.normalMap.repeat.set(2, 2);
  armorSobel.heightMap.repeat.set(2, 2);

  const rockHeight = new Float32Array(sz * sz);
  const rkC = document.createElement('canvas');
  rkC.width = rkC.height = sz;
  const rkCtx = rkC.getContext('2d');
  const rkImg = rkCtx.createImageData(sz, sz);
  for (let y = 0; y < sz; y++) {
    for (let x = 0; x < sz; x++) {
      const u = x / sz, v = y / sz;
      const strata = Math.sin(v * Math.PI * 16 + tileFbm2D(u, v, 6, 3) * 3.5) * 0.5 + 0.5;
      const crag = tileFbm2D(u, v, 10, 4);
      const h = clamp(0.38 * strata + 0.62 * crag, 0, 1);
      rockHeight[y * sz + x] = h;
      const idx = (y * sz + x) * 4;
      rkImg.data[idx] = Math.round(72 + h * 68);
      rkImg.data[idx + 1] = Math.round(78 + h * 64);
      rkImg.data[idx + 2] = Math.round(86 + h * 58);
      rkImg.data[idx + 3] = 255;
    }
  }
  rkCtx.putImageData(rkImg, 0, 0);
  const rockMap = new THREE.CanvasTexture(rkC);
  rockMap.colorSpace = THREE.SRGBColorSpace;
  rockMap.wrapS = rockMap.wrapT = THREE.RepeatWrapping;
  const rockSobel = createSobelTextures(rockHeight, sz, 3.2);

  const waveHeight = new Float32Array(sz * sz);
  for (let y = 0; y < sz; y++) {
    for (let x = 0; x < sz; x++) {
      const u = x / sz, v = y / sz;
      const swell = Math.sin((u * 4 + v * 2) * Math.PI * 2) * 0.25 + Math.sin((u * 2 - v * 6) * Math.PI * 2) * 0.22;
      const chop = tileFbm2D(u, v, 12, 4);
      waveHeight[y * sz + x] = clamp(0.5 + swell * 0.35 + (chop - 0.5) * 0.85, 0, 1);
    }
  }
  const oceanSobel = createSobelTextures(waveHeight, sz, 2.2);

  const vnC = document.createElement('canvas');
  vnC.width = vnC.height = 256;
  const vnCtx = vnC.getContext('2d');
  vnCtx.fillStyle = '#1b202b';
  vnCtx.fillRect(0, 0, 256, 256);
  vnCtx.strokeStyle = 'rgba(72, 200, 255, 0.28)';
  vnCtx.lineWidth = 2;
  for (let y = 0; y < 256; y += 32) {
    for (let x = 0; x < 256; x += 32) {
      vnCtx.strokeRect(x + 3, y + 3, 26, 26);
    }
  }
  const venomMap = new THREE.CanvasTexture(vnC);
  venomMap.colorSpace = THREE.SRGBColorSpace;
  venomMap.wrapS = venomMap.wrapT = THREE.RepeatWrapping;

  return {
    arwingWhiteMap,
    arwingBlueMap,
    armorMap,
    armorRoughMap,
    armorNormalMap: armorSobel.normalMap,
    armorHeightMap: armorSobel.heightMap,
    rockMap,
    rockNormalMap: rockSobel.normalMap,
    rockHeightMap: rockSobel.heightMap,
    oceanNormalMap: oceanSobel.normalMap,
    venomMap,
  };
}
