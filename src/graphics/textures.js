import * as THREE from 'three';
import { clamp, tileFbm2D } from '../core/math.js';
import { computeHeightFieldAO, packOrmhTexture, buildRadialContactAoTexture } from './aoTextures.js';

export function createSobelTextures(heightField, size, strength = 2.4, { includeHeight = true } = {}) {
  const normData = new Uint8Array(size * size * 4);
  const heightData = includeHeight ? new Uint8Array(size * size * 4) : null;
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
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + 1.0);

      const idx = (y * size + x) * 4;
      normData[idx] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
      normData[idx + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
      normData[idx + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      normData[idx + 3] = 255;

      if (heightData) {
        const hc = clamp(Math.round(c * 255), 0, 255);
        heightData[idx] = hc;
        heightData[idx + 1] = hc;
        heightData[idx + 2] = hc;
        heightData[idx + 3] = 255;
      }
    }
  }

  const normalMap = new THREE.DataTexture(normData, size, size, THREE.RGBAFormat);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.magFilter = THREE.LinearFilter;
  normalMap.minFilter = THREE.LinearMipmapLinearFilter;
  normalMap.generateMipmaps = true;
  normalMap.needsUpdate = true;

  if (!heightData) return { normalMap, heightMap: null };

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

function evalArwingWhitePanelHeight(x, y) {
  const px128 = x % 128;
  const py64 = y % 64;
  let seam = 1.0;
  if (px128 === 0 || py64 === 0) seam = 0.42;
  else if (px128 === 1 || py64 === 1) seam = 0.78;

  const px = x % 128;
  const py = y % 128;
  const inHatchX = px >= 24 && px <= 62;
  const inHatchY = py >= 18 && py <= 46;
  const onHatchEdge = ((px === 24 || px === 62) && inHatchY) || ((py === 18 || py === 46) && inHatchX);
  const hatch = onHatchEdge ? 0.58 : 1.0;

  return clamp(seam * hatch, 0, 1);
}

function buildArwingWhiteOrmhMap(sz = 256) {
  const hField = new Float32Array(sz * sz);
  const rField = new Float32Array(sz * sz);
  const panelBiases = [0.8, 0.9, 0.85, 0.94];
  for (let y = 0; y < sz; y++) {
    const py = (y >> 6) & 1;
    for (let x = 0; x < sz; x++) {
      const h = evalArwingWhitePanelHeight(x, y);
      const idx = y * sz + x;
      hField[idx] = h;
      const panelBias = panelBiases[((x >> 7) & 1) | (py << 1)];
      rField[idx] = clamp(panelBias + (1 - h) * 0.34, 0.78, 1.0);
    }
  }
  const aoField = computeHeightFieldAO(hField, sz, {
    innerRadius: 1,
    outerRadius: 2,
    strength: 1.35,
    minAo: 0.52,
    bias: 0.01,
  });
  return packOrmhTexture(aoField, rField, hField, sz);
}

function buildArwingWhiteMaps() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const ctx = c.getContext('2d');
  // Neutral grayscale ceramic composite detail map so material.color tints any livery cleanly
  const bg = ctx.createLinearGradient(0, 0, 512, 512);
  bg.addColorStop(0, '#ffffff');
  bg.addColorStop(0.5, '#f4f4f4');
  bg.addColorStop(1, '#eaeaea');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 512);

  // Subtle elongated tonal composite panels (neutral grayscale)
  ctx.fillStyle = 'rgba(180, 180, 180, 0.22)';
  ctx.fillRect(14, 14, 228, 112);
  ctx.fillRect(268, 140, 230, 118);
  ctx.fillRect(24, 280, 210, 198);
  ctx.fillRect(262, 310, 232, 168);

  // Ultra-fine aerospace panel seams (wide spacing, low contrast)
  ctx.strokeStyle = 'rgba(40, 40, 40, 0.16)';
  ctx.lineWidth = 1.2;
  for (let i = 0; i <= 512; i += 256) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 512);
    ctx.stroke();
  }
  for (let y = 0; y <= 512; y += 128) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }

  // Subtle chamfered maintenance hatch accents
  ctx.strokeStyle = 'rgba(48, 48, 48, 0.18)';
  ctx.lineWidth = 1.0;
  for (const [hx, hy] of [
    [48, 36],
    [304, 164],
    [72, 320],
    [320, 352],
  ]) {
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(hx + 62, hy);
    ctx.lineTo(hx + 76, hy + 16);
    ctx.lineTo(hx + 76, hy + 54);
    ctx.lineTo(hx, hy + 54);
    ctx.closePath();
    ctx.stroke();
  }

  return {
    arwingWhiteMap: makeCanvasTexture(c, true),
    arwingWhiteOrmhMap: buildArwingWhiteOrmhMap(256),
  };
}

function buildArwingBlueMaps() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  // Neutral grayscale anodized metallic detail map so material.color tints any secondary livery hue cleanly
  const grad = ctx.createLinearGradient(0, 0, 256, 256);
  grad.addColorStop(0, '#f5f5f5');
  grad.addColorStop(0.5, '#dedede');
  grad.addColorStop(1, '#c8c8c8');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Subtle anodized metallic sheen bands
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.fillRect(16, 0, 52, 256);
  ctx.fillRect(144, 0, 44, 256);
  ctx.strokeStyle = 'rgba(20, 20, 20, 0.26)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i <= 256; i += 128) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 256);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(256, i);
    ctx.stroke();
  }

  const sz = 256;
  const hField = new Float32Array(sz * sz);
  const rField = new Float32Array(sz * sz);
  for (let y = 0; y < sz; y++) {
    const py64 = y % 64;
    for (let x = 0; x < sz; x++) {
      const px32 = x % 32;
      const px64 = x % 64;
      const seam = px32 <= 1 || py64 <= 1 ? 0.1 : 1.0;
      const rib = px64 >= 8 && px64 < 32 ? 1.0 : 0.76;
      const h = clamp(seam * rib, 0, 1);
      const idx = y * sz + x;
      hField[idx] = h;
      const bandBias = px64 >= 8 && px64 < 32 ? 0.76 : 0.92;
      rField[idx] = clamp(bandBias + (1 - h) * 0.36, 0.74, 1.0);
    }
  }
  const aoField = computeHeightFieldAO(hField, sz, {
    innerRadius: 1,
    outerRadius: 4,
    strength: 3.1,
    minAo: 0.22,
    bias: 0.01,
  });

  return {
    arwingBlueMap: makeCanvasTexture(c, true),
    arwingBlueOrmhMap: packOrmhTexture(aoField, rField, hField, sz),
  };
}

function writeArmorTexel(x, y, sz, armorHeight, armorRough, armData) {
  const n = tileFbm2D(x / sz, y / sz, 8, 4);
  const px = x % 64;
  const py = y % 64;
  const seam = px < 2 || py < 2 ? 0.0 : 1.0;
  const bevel = px < 5 || py < 5 ? 0.85 : 1.0;
  const rivet = (px === 9 || px === 55) && (py === 9 || py === 55) ? 1.18 : 1.0;
  const h = clamp(seam * bevel * (0.58 + 0.34 * n) * rivet, 0, 1);
  const tIdx = y * sz + x;
  armorHeight[tIdx] = h;
  armorRough[tIdx] = clamp(0.46 + (1 - h) * 0.42, 80 / 255, 240 / 255);

  const cVal = clamp(Math.round((74 + n * 38) * (0.45 + 0.55 * seam) * (rivet > 1 ? 1.15 : 1)), 0, 225);
  const idx = tIdx * 4;
  armData[idx] = cVal;
  armData[idx + 1] = Math.round(cVal * 1.04);
  armData[idx + 2] = Math.round(cVal * 1.12);
  armData[idx + 3] = 255;
}

function buildArmorMaps(sz) {
  const armorHeight = new Float32Array(sz * sz);
  const armorRough = new Float32Array(sz * sz);
  const armC = document.createElement('canvas');
  armC.width = armC.height = sz;
  const armCtx = armC.getContext('2d');
  const armImg = armCtx.createImageData(sz, sz);

  for (let y = 0; y < sz; y++) {
    for (let x = 0; x < sz; x++) {
      writeArmorTexel(x, y, sz, armorHeight, armorRough, armImg.data);
    }
  }
  armCtx.putImageData(armImg, 0, 0);
  const armorSobel = createSobelTextures(armorHeight, sz, 2.8, { includeHeight: false });
  armorSobel.normalMap.repeat.set(2, 2);

  const armorAo = computeHeightFieldAO(armorHeight, sz, {
    innerRadius: 2,
    outerRadius: 5,
    strength: 3.6,
    minAo: 0.18,
  });
  const armorOrmhMap = packOrmhTexture(armorAo, armorRough, armorHeight, sz, { repeat: 2 });

  return {
    armorMap: makeCanvasTexture(armC, true, 2),
    armorOrmhMap,
    armorRoughMap: armorOrmhMap,
    armorNormalMap: armorSobel.normalMap,
    armorHeightMap: armorOrmhMap,
  };
}

function buildRockMaps(sz) {
  const rockHeight = new Float32Array(sz * sz);
  const rockRough = new Float32Array(sz * sz);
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
      const tIdx = y * sz + x;
      rockHeight[tIdx] = h;
      rockRough[tIdx] = clamp(0.78 + (1 - h) * 0.2, 0.72, 0.98);
      const idx = tIdx * 4;
      rkImg.data[idx] = Math.round(72 + h * 68);
      rkImg.data[idx + 1] = Math.round(78 + h * 64);
      rkImg.data[idx + 2] = Math.round(86 + h * 58);
      rkImg.data[idx + 3] = 255;
    }
  }
  rkCtx.putImageData(rkImg, 0, 0);
  const rockSobel = createSobelTextures(rockHeight, sz, 3.2, { includeHeight: false });
  const rockAo = computeHeightFieldAO(rockHeight, sz, {
    innerRadius: 2,
    outerRadius: 6,
    strength: 4.2,
    minAo: 0.16,
  });
  const rockOrmhMap = packOrmhTexture(rockAo, rockRough, rockHeight, sz);
  return {
    rockMap: makeCanvasTexture(rkC, true),
    rockNormalMap: rockSobel.normalMap,
    rockOrmhMap,
    rockHeightMap: rockOrmhMap,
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
  return createSobelTextures(waveHeight, sz, 2.2, { includeHeight: false }).normalMap;
}

function buildPeriodicCellPoints(cells, seed) {
  const pts = new Float32Array(cells * cells * 2);
  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const h1 = Math.sin(cx * 127.1 + cy * 311.7 + seed * 74.7) * 43758.5453123;
      const h2 = Math.sin(cx * 269.5 + cy * 183.3 + seed * 19.1) * 43758.5453123;
      const off = (cy * cells + cx) * 2;
      pts[off] = h1 - Math.floor(h1);
      pts[off + 1] = h2 - Math.floor(h2);
    }
  }
  return pts;
}

function sampleTileableWorleyEdge(u, v, cells, pts) {
  const gx = u * cells;
  const gy = v * cells;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = gx - ix;
  const fy = gy - iy;
  let f1Sq = 81.0;
  let f2Sq = 81.0;
  for (let oy = -1; oy <= 1; oy++) {
    let cy = iy + oy;
    if (cy < 0) cy += cells;
    else if (cy >= cells) cy -= cells;
    const rowOff = cy * cells;
    for (let ox = -1; ox <= 1; ox++) {
      let cx = ix + ox;
      if (cx < 0) cx += cells;
      else if (cx >= cells) cx -= cells;
      const off = (rowOff + cx) * 2;
      const dx = ox + pts[off] - fx;
      const dy = oy + pts[off + 1] - fy;
      const d2 = dx * dx + dy * dy;
      if (d2 < f1Sq) {
        f2Sq = f1Sq;
        f1Sq = d2;
      } else if (d2 < f2Sq) {
        f2Sq = d2;
      }
    }
  }
  return clamp(1.0 - (Math.sqrt(f2Sq) - Math.sqrt(f1Sq)) * 3.1, 0, 1);
}

/**
 * Builds a seamless 256x256 RGBA8 water-foam & spray atlas once at boot:
 * R = multi-scale Worley cellular sea-foam lace
 * G = fine aerated froth / bubble grain
 * B = broad swell crest mask for open-sea whitecaps
 * A = soft radial FBM mist/spray puff alpha (reused by wake & splash billboards)
 */
function buildOceanFoamMap(sz) {
  const data = new Uint8Array(sz * sz * 4);
  const ptsCoarse = buildPeriodicCellPoints(10, 1.3);
  const ptsFine = buildPeriodicCellPoints(20, 4.7);
  for (let y = 0; y < sz; y++) {
    const v = y / sz;
    const dy = (v - 0.5) * 2;
    for (let x = 0; x < sz; x++) {
      const u = x / sz;
      const dx = (u - 0.5) * 2;
      const warp = (tileFbm2D(u, v, 6, 2) - 0.5) * 0.055;
      const cellA = sampleTileableWorleyEdge((u + warp + 1) % 1, (v - warp + 1) % 1, 10, ptsCoarse);
      const cellB = sampleTileableWorleyEdge((u - warp * 0.8 + 1) % 1, (v + warp * 0.8 + 1) % 1, 20, ptsFine);
      const lace = clamp(Math.pow(cellA * 0.68 + cellB * 0.42, 1.35), 0, 1);
      const froth = clamp(tileFbm2D(u, v, 16, 4) * 0.72 + cellB * 0.38, 0, 1);
      const swell = clamp(
        tileFbm2D(u, v, 6, 3) * 0.68 + (Math.sin((u * 2 + v * 3) * Math.PI * 2) * 0.5 + 0.5) * 0.32,
        0,
        1
      );
      const r2 = dx * dx + dy * dy;
      const radial = clamp(1.0 - r2, 0, 1);
      const puffNoise = 0.58 + 0.42 * tileFbm2D(u + 0.19, v + 0.31, 6, 3);
      const mist = clamp(radial * radial * puffNoise * 1.25, 0, 1);

      const idx = (y * sz + x) * 4;
      data[idx] = Math.round(lace * 255);
      data[idx + 1] = Math.round(froth * 255);
      data[idx + 2] = Math.round(swell * 255);
      data[idx + 3] = Math.round(mist * 255);
    }
  }
  const tex = new THREE.DataTexture(data, sz, sz, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

function buildVenomMaps() {
  const sz = 256;
  const c = document.createElement('canvas');
  c.width = c.height = sz;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#1b202b';
  ctx.fillRect(0, 0, sz, sz);
  ctx.strokeStyle = 'rgba(72, 200, 255, 0.28)';
  ctx.lineWidth = 2;
  for (let y = 0; y < sz; y += 32) {
    for (let x = 0; x < sz; x += 32) ctx.strokeRect(x + 3, y + 3, 26, 26);
  }

  const hField = new Float32Array(sz * sz);
  const rField = new Float32Array(sz * sz);
  for (let y = 0; y < sz; y++) {
    const py = y % 32;
    for (let x = 0; x < sz; x++) {
      const px = x % 32;
      const groove = px < 2 || py < 2 || px === 3 || py === 3 || px === 29 || py === 29 ? 0.18 : 0.92;
      const idx = y * sz + x;
      hField[idx] = groove;
      rField[idx] = clamp(0.32 + (1 - groove) * 0.45, 0.26, 0.85);
    }
  }
  const aoField = computeHeightFieldAO(hField, sz, {
    innerRadius: 1,
    outerRadius: 3,
    strength: 2.2,
    minAo: 0.34,
    bias: 0.01,
  });

  return {
    venomMap: makeCanvasTexture(c, true),
    venomOrmhMap: packOrmhTexture(aoField, rField, hField, sz),
  };
}

function buildFoliageMaps(sz) {
  const foliageHeight = new Float32Array(sz * sz);
  const foliageRough = new Float32Array(sz * sz);
  const c = document.createElement('canvas');
  c.width = c.height = sz;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(sz, sz);

  for (let y = 0; y < sz; y++) {
    const v = y / sz;
    for (let x = 0; x < sz; x++) {
      const u = x / sz;
      const macro = tileFbm2D(u, v, 6, 3);
      const leafA = Math.abs(Math.sin(u * Math.PI * 14 + macro * 2.4) * Math.cos(v * Math.PI * 14 - macro * 2.1));
      const leafB = Math.abs(Math.sin((u + v) * Math.PI * 18) * Math.cos((u - v) * Math.PI * 18));
      const h = clamp(0.45 * macro + 0.35 * leafA + 0.2 * leafB, 0, 1);
      const tIdx = y * sz + x;
      foliageHeight[tIdx] = h;
      foliageRough[tIdx] = clamp(0.74 + (1 - h) * 0.24, 0.68, 0.96);

      const idx = tIdx * 4;
      img.data[idx] = clamp(Math.round(132 + h * 92 + leafB * 28), 0, 255);
      img.data[idx + 1] = clamp(Math.round(158 + h * 88 + macro * 20), 0, 255);
      img.data[idx + 2] = clamp(Math.round(118 + h * 76), 0, 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const sobel = createSobelTextures(foliageHeight, sz, 3.0, { includeHeight: false });
  const foliageAo = computeHeightFieldAO(foliageHeight, sz, {
    innerRadius: 2,
    outerRadius: 6,
    strength: 4.0,
    minAo: 0.18,
  });
  const foliageOrmhMap = packOrmhTexture(foliageAo, foliageRough, foliageHeight, sz, { repeat: 2 });
  return {
    foliageMap: makeCanvasTexture(c, true, 2),
    foliageNormalMap: sobel.normalMap,
    foliageOrmhMap,
    foliageHeightMap: foliageOrmhMap,
  };
}

function buildBarkMaps(sz) {
  const barkHeight = new Float32Array(sz * sz);
  const barkRough = new Float32Array(sz * sz);
  const c = document.createElement('canvas');
  c.width = c.height = sz;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(sz, sz);

  for (let y = 0; y < sz; y++) {
    const v = y / sz;
    for (let x = 0; x < sz; x++) {
      const u = x / sz;
      const n = tileFbm2D(u, v, 8, 3);
      const fiber = Math.sin(u * Math.PI * 32 + n * 4.2) * 0.5 + 0.5;
      const h = clamp(0.55 * fiber + 0.45 * n, 0, 1);
      const tIdx = y * sz + x;
      barkHeight[tIdx] = h;
      barkRough[tIdx] = clamp(0.82 + (1 - h) * 0.16, 0.78, 0.98);
      const idx = tIdx * 4;
      img.data[idx] = clamp(Math.round(126 + h * 78), 0, 255);
      img.data[idx + 1] = clamp(Math.round(118 + h * 72), 0, 255);
      img.data[idx + 2] = clamp(Math.round(104 + h * 66), 0, 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const barkAo = computeHeightFieldAO(barkHeight, sz, {
    innerRadius: 2,
    outerRadius: 5,
    strength: 2.9,
    minAo: 0.3,
  });
  return {
    barkMap: makeCanvasTexture(c, true),
    barkOrmhMap: packOrmhTexture(barkAo, barkRough, barkHeight, sz),
  };
}

function buildBoaScaleMaps(sz) {
  const scaleHeight = new Float32Array(sz * sz);
  const scaleRough = new Float32Array(sz * sz);
  const c = document.createElement('canvas');
  c.width = c.height = sz;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(sz, sz);

  for (let y = 0; y < sz; y++) {
    const v = y / sz;
    const row = Math.floor(v * 12);
    const fv = v * 12 - row;
    for (let x = 0; x < sz; x++) {
      const u = x / sz;
      const shift = (row % 2) * 0.5;
      const su = u * 12 + shift;
      const fu = su - Math.floor(su);
      const dx = Math.abs(fu - 0.5) * 2.0;
      const dy = Math.abs(fv - 0.5) * 2.0;
      const edge = clamp(1.0 - (dx * 0.85 + dy * 0.72), 0, 1);
      const seam = dx > 0.86 || dy > 0.86 ? 0.35 : 1.0;
      const n = tileFbm2D(u, v, 6, 2);
      const h = clamp(seam * (0.35 + 0.55 * Math.sqrt(edge) + 0.1 * n), 0, 1);
      const tIdx = y * sz + x;
      scaleHeight[tIdx] = h;
      scaleRough[tIdx] = clamp(0.28 + (1 - h) * 0.45, 0.24, 0.84);

      const idx = tIdx * 4;
      img.data[idx] = clamp(Math.round(135 + h * 115), 0, 255);
      img.data[idx + 1] = clamp(Math.round(148 + h * 105), 0, 255);
      img.data[idx + 2] = clamp(Math.round(125 + h * 95), 0, 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const sobel = createSobelTextures(scaleHeight, sz, 2.8, { includeHeight: false });
  sobel.normalMap.repeat.set(2, 2);
  const boaAo = computeHeightFieldAO(scaleHeight, sz, {
    innerRadius: 2,
    outerRadius: 5,
    strength: 2.7,
    minAo: 0.3,
  });
  const boaScaleOrmhMap = packOrmhTexture(boaAo, scaleRough, scaleHeight, sz, { repeat: 2 });
  return {
    boaScaleMap: makeCanvasTexture(c, true, 2),
    boaScaleNormalMap: sobel.normalMap,
    boaScaleOrmhMap,
    boaScaleHeightMap: boaScaleOrmhMap,
  };
}

/** Applies hardware anisotropic filtering uniformly across all procedural PBR textures. */
export function applyTextureAnisotropy(textures, anisotropy = 1) {
  if (!textures) return;
  const level = Math.max(1, Math.round(anisotropy));
  for (const tex of Object.values(textures)) {
    if (!tex || !tex.isTexture) continue;
    tex.anisotropy = level;
    tex.needsUpdate = true;
  }
}

/** Procedural Canvas2D PBR textures + Sobel normal maps + channel-packed ORMH (AO/Rough/Mask/Height) maps. */
export function buildTextures({ size = 256 } = {}) {
  const sz = size;
  return {
    ...buildArwingWhiteMaps(),
    ...buildArwingBlueMaps(),
    ...buildArmorMaps(sz),
    ...buildRockMaps(sz),
    oceanNormalMap: buildOceanNormalMap(sz),
    oceanFoamMap: buildOceanFoamMap(sz),
    ...buildVenomMaps(),
    ...buildFoliageMaps(sz),
    ...buildBarkMaps(sz),
    ...buildBoaScaleMaps(sz),
    contactAoMap: buildRadialContactAoTexture(64),
  };
}
