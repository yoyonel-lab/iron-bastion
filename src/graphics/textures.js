import * as THREE from 'three';
import { clamp, buildTileFbm2DField } from '../core/math.js';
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

/** Builds a mipmapped RGBA8 DataTexture with `flipY = true` to match CanvasTexture UV orientation 1:1. */
function makePixelDataTexture(data, sz, srgb = true, repeat = 1) {
  const tex = new THREE.DataTexture(data, sz, sz, THREE.RGBAFormat);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = true;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  if (repeat !== 1) tex.repeat.set(repeat, repeat);
  tex.needsUpdate = true;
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
  const coordScale = 256 / sz;
  for (let y = 0; y < sz; y++) {
    const sy = Math.round(y * coordScale);
    const py = (sy >> 6) & 1;
    for (let x = 0; x < sz; x++) {
      const sx = Math.round(x * coordScale);
      const h = evalArwingWhitePanelHeight(sx, sy);
      const idx = y * sz + x;
      hField[idx] = h;
      const panelBias = panelBiases[((sx >> 7) & 1) | (py << 1)];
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

function buildArwingWhiteMaps(sz = 256) {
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
    arwingWhiteOrmhMap: buildArwingWhiteOrmhMap(sz),
  };
}

function buildArwingBlueMaps(ormhSz = 256) {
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

  const sz = ormhSz;
  const coordScale = 256 / sz;
  const hField = new Float32Array(sz * sz);
  const rField = new Float32Array(sz * sz);
  for (let y = 0; y < sz; y++) {
    const py64 = Math.round(y * coordScale) % 64;
    for (let x = 0; x < sz; x++) {
      const sx = Math.round(x * coordScale);
      const px32 = sx % 32;
      const px64 = sx % 64;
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
    outerRadius: Math.max(2, Math.round(4 / coordScale)),
    strength: 3.1,
    minAo: 0.22,
    bias: 0.01,
  });

  return {
    arwingBlueMap: makeCanvasTexture(c, true),
    arwingBlueOrmhMap: packOrmhTexture(aoField, rField, hField, sz),
  };
}

function writeArmorRow(y, sz, fbm8_4, armorHeight, armorRough, armData) {
  const py = y & 63;
  const rowOff = y * sz;
  const pySeam = py < 2;
  const pyBevel = py < 5;
  const pyRivet = py === 9 || py === 55;
  for (let x = 0; x < sz; x++) {
    const tIdx = rowOff + x;
    const n = fbm8_4[tIdx];
    const px = x & 63;
    const seam = px < 2 || pySeam ? 0.0 : 1.0;
    const bevel = px < 5 || pyBevel ? 0.85 : 1.0;
    const isRivet = (px === 9 || px === 55) && pyRivet;
    const h = clamp(seam * bevel * (0.58 + 0.34 * n) * (isRivet ? 1.18 : 1.0), 0, 1);
    armorHeight[tIdx] = h;
    armorRough[tIdx] = clamp(0.46 + (1 - h) * 0.42, 80 / 255, 240 / 255);

    const cVal = clamp(Math.round((74 + n * 38) * (0.45 + 0.55 * seam) * (isRivet ? 1.15 : 1)), 0, 225);
    const idx = tIdx * 4;
    armData[idx] = cVal;
    armData[idx + 1] = Math.round(cVal * 1.04);
    armData[idx + 2] = Math.round(cVal * 1.12);
    armData[idx + 3] = 255;
  }
}

function buildArmorMaps(sz) {
  const armorHeight = new Float32Array(sz * sz);
  const armorRough = new Float32Array(sz * sz);
  const armData = new Uint8Array(sz * sz * 4);
  const fbm8_4 = buildTileFbm2DField(sz, 8, 4);

  for (let y = 0; y < sz; y++) {
    writeArmorRow(y, sz, fbm8_4, armorHeight, armorRough, armData);
  }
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
    armorMap: makePixelDataTexture(armData, sz, true, 2),
    armorOrmhMap,
    armorRoughMap: armorOrmhMap,
    armorNormalMap: armorSobel.normalMap,
    armorHeightMap: armorOrmhMap,
  };
}

function buildRockMaps(sz, fbm6_3) {
  const rockHeight = new Float32Array(sz * sz);
  const rockRough = new Float32Array(sz * sz);
  const rkData = new Uint8Array(sz * sz * 4);
  const fbm10_4 = buildTileFbm2DField(sz, 10, 4);
  const invSz = 1 / sz;
  for (let y = 0; y < sz; y++) {
    const vPhase = y * invSz * Math.PI * 16;
    const rowOff = y * sz;
    for (let x = 0; x < sz; x++) {
      const tIdx = rowOff + x;
      const strata = Math.sin(vPhase + fbm6_3[tIdx] * 3.5) * 0.5 + 0.5;
      const h = clamp(0.38 * strata + 0.62 * fbm10_4[tIdx], 0, 1);
      rockHeight[tIdx] = h;
      rockRough[tIdx] = clamp(0.78 + (1 - h) * 0.2, 0.72, 0.98);
      const idx = tIdx * 4;
      rkData[idx] = Math.round(72 + h * 68);
      rkData[idx + 1] = Math.round(78 + h * 64);
      rkData[idx + 2] = Math.round(86 + h * 58);
      rkData[idx + 3] = 255;
    }
  }
  const rockSobel = createSobelTextures(rockHeight, sz, 3.2, { includeHeight: false });
  const rockAo = computeHeightFieldAO(rockHeight, sz, {
    innerRadius: 2,
    outerRadius: 6,
    strength: 4.2,
    minAo: 0.16,
  });
  const rockOrmhMap = packOrmhTexture(rockAo, rockRough, rockHeight, sz);
  return {
    rockMap: makePixelDataTexture(rkData, sz, true),
    rockNormalMap: rockSobel.normalMap,
    rockOrmhMap,
    rockHeightMap: rockOrmhMap,
  };
}

function buildOceanNormalMap(sz) {
  const waveHeight = new Float32Array(sz * sz);
  const chopField = buildTileFbm2DField(sz, 12, 4);
  const invSz = 1 / sz;
  const twoPi = Math.PI * 2;
  for (let y = 0; y < sz; y++) {
    const v = y * invSz;
    const rowOff = y * sz;
    for (let x = 0; x < sz; x++) {
      const u = x * invSz;
      const tIdx = rowOff + x;
      const swell = Math.sin((u * 4 + v * 2) * twoPi) * 0.25 + Math.sin((u * 2 - v * 6) * twoPi) * 0.22;
      waveHeight[tIdx] = clamp(0.5 + swell * 0.35 + (chopField[tIdx] - 0.5) * 0.85, 0, 1);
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
function buildOceanFoamMap(sz, fbm6_2, fbm6_3) {
  const data = new Uint8Array(sz * sz * 4);
  const ptsCoarse = buildPeriodicCellPoints(10, 1.3);
  const ptsFine = buildPeriodicCellPoints(20, 4.7);
  const fbm16_4 = buildTileFbm2DField(sz, 16, 4);
  const fbmPuff = buildTileFbm2DField(sz, 6, 3, 0.19, 0.31);
  const invSz = 1 / sz;
  const twoPi = Math.PI * 2;
  for (let y = 0; y < sz; y++) {
    const v = y * invSz;
    const dy = (v - 0.5) * 2;
    const dy2 = dy * dy;
    const rowOff = y * sz;
    for (let x = 0; x < sz; x++) {
      const u = x * invSz;
      const dx = (u - 0.5) * 2;
      const tIdx = rowOff + x;
      const warp = (fbm6_2[tIdx] - 0.5) * 0.055;
      const cellA = sampleTileableWorleyEdge((u + warp + 1) % 1, (v - warp + 1) % 1, 10, ptsCoarse);
      const cellB = sampleTileableWorleyEdge((u - warp * 0.8 + 1) % 1, (v + warp * 0.8 + 1) % 1, 20, ptsFine);
      const lace = clamp(Math.pow(cellA * 0.68 + cellB * 0.42, 1.35), 0, 1);
      const froth = clamp(fbm16_4[tIdx] * 0.72 + cellB * 0.38, 0, 1);
      const swell = clamp(fbm6_3[tIdx] * 0.68 + (Math.sin((u * 2 + v * 3) * twoPi) * 0.5 + 0.5) * 0.32, 0, 1);
      const r2 = dx * dx + dy2;
      const radial = clamp(1.0 - r2, 0, 1);
      const puffNoise = 0.58 + 0.42 * fbmPuff[tIdx];
      const mist = clamp(radial * radial * puffNoise * 1.25, 0, 1);

      const idx = tIdx * 4;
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

function buildVenomMaps(sz = 256) {
  const coordScale = 256 / sz;
  const c = document.createElement('canvas');
  c.width = c.height = sz;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#1b202b';
  ctx.fillRect(0, 0, sz, sz);
  ctx.strokeStyle = 'rgba(72, 200, 255, 0.28)';
  ctx.lineWidth = Math.max(1, 2 / coordScale);
  const step = Math.max(8, Math.round(32 / coordScale));
  const pad = Math.max(1, Math.round(3 / coordScale));
  for (let y = 0; y < sz; y += step) {
    for (let x = 0; x < sz; x += step) ctx.strokeRect(x + pad, y + pad, step - pad * 2, step - pad * 2);
  }

  const hField = new Float32Array(sz * sz);
  const rField = new Float32Array(sz * sz);
  for (let y = 0; y < sz; y++) {
    const py = Math.round(y * coordScale) % 32;
    for (let x = 0; x < sz; x++) {
      const px = Math.round(x * coordScale) % 32;
      const groove = px < 2 || py < 2 || px === 3 || py === 3 || px === 29 || py === 29 ? 0.18 : 0.92;
      const idx = y * sz + x;
      hField[idx] = groove;
      rField[idx] = clamp(0.32 + (1 - groove) * 0.45, 0.26, 0.85);
    }
  }
  const aoField = computeHeightFieldAO(hField, sz, {
    innerRadius: 1,
    outerRadius: Math.max(2, Math.round(3 / coordScale)),
    strength: 2.2,
    minAo: 0.34,
    bias: 0.01,
  });

  return {
    venomMap: makeCanvasTexture(c, true),
    venomOrmhMap: packOrmhTexture(aoField, rField, hField, sz),
  };
}

function buildFoliageMaps(sz, fbm6_3) {
  const foliageHeight = new Float32Array(sz * sz);
  const foliageRough = new Float32Array(sz * sz);
  const data = new Uint8Array(sz * sz * 4);
  const invSz = 1 / sz;

  for (let y = 0; y < sz; y++) {
    const v = y * invSz;
    const rowOff = y * sz;
    for (let x = 0; x < sz; x++) {
      const u = x * invSz;
      const tIdx = rowOff + x;
      const macro = fbm6_3[tIdx];
      const leafA = Math.abs(Math.sin(u * Math.PI * 14 + macro * 2.4) * Math.cos(v * Math.PI * 14 - macro * 2.1));
      const leafB = Math.abs(Math.sin((u + v) * Math.PI * 18) * Math.cos((u - v) * Math.PI * 18));
      const h = clamp(0.45 * macro + 0.35 * leafA + 0.2 * leafB, 0, 1);
      foliageHeight[tIdx] = h;
      foliageRough[tIdx] = clamp(0.74 + (1 - h) * 0.24, 0.68, 0.96);

      const idx = tIdx * 4;
      data[idx] = clamp(Math.round(132 + h * 92 + leafB * 28), 0, 255);
      data[idx + 1] = clamp(Math.round(158 + h * 88 + macro * 20), 0, 255);
      data[idx + 2] = clamp(Math.round(118 + h * 76), 0, 255);
      data[idx + 3] = 255;
    }
  }
  const sobel = createSobelTextures(foliageHeight, sz, 3.0, { includeHeight: false });
  const foliageAo = computeHeightFieldAO(foliageHeight, sz, {
    innerRadius: 2,
    outerRadius: 6,
    strength: 4.0,
    minAo: 0.18,
  });
  const foliageOrmhMap = packOrmhTexture(foliageAo, foliageRough, foliageHeight, sz, { repeat: 2 });
  return {
    foliageMap: makePixelDataTexture(data, sz, true, 2),
    foliageNormalMap: sobel.normalMap,
    foliageOrmhMap,
    foliageHeightMap: foliageOrmhMap,
  };
}

function buildBarkMaps(sz) {
  const barkHeight = new Float32Array(sz * sz);
  const barkRough = new Float32Array(sz * sz);
  const data = new Uint8Array(sz * sz * 4);
  const fbm8_3 = buildTileFbm2DField(sz, 8, 3);
  const invSz = 1 / sz;

  for (let y = 0; y < sz; y++) {
    const rowOff = y * sz;
    for (let x = 0; x < sz; x++) {
      const u = x * invSz;
      const tIdx = rowOff + x;
      const n = fbm8_3[tIdx];
      const fiber = Math.sin(u * Math.PI * 32 + n * 4.2) * 0.5 + 0.5;
      const h = clamp(0.55 * fiber + 0.45 * n, 0, 1);
      barkHeight[tIdx] = h;
      barkRough[tIdx] = clamp(0.82 + (1 - h) * 0.16, 0.78, 0.98);
      const idx = tIdx * 4;
      data[idx] = clamp(Math.round(126 + h * 78), 0, 255);
      data[idx + 1] = clamp(Math.round(118 + h * 72), 0, 255);
      data[idx + 2] = clamp(Math.round(104 + h * 66), 0, 255);
      data[idx + 3] = 255;
    }
  }
  const barkAo = computeHeightFieldAO(barkHeight, sz, {
    innerRadius: 2,
    outerRadius: 5,
    strength: 2.9,
    minAo: 0.3,
  });
  return {
    barkMap: makePixelDataTexture(data, sz, true),
    barkOrmhMap: packOrmhTexture(barkAo, barkRough, barkHeight, sz),
  };
}

function buildBoaScaleMaps(sz, fbm6_2) {
  const scaleHeight = new Float32Array(sz * sz);
  const scaleRough = new Float32Array(sz * sz);
  const data = new Uint8Array(sz * sz * 4);
  const invSz = 1 / sz;

  for (let y = 0; y < sz; y++) {
    const v = y * invSz;
    const row = Math.floor(v * 12);
    const fv = v * 12 - row;
    const dy = Math.abs(fv - 0.5) * 2.0;
    const shift = (row % 2) * 0.5;
    const rowOff = y * sz;
    for (let x = 0; x < sz; x++) {
      const u = x * invSz;
      const su = u * 12 + shift;
      const fu = su - Math.floor(su);
      const dx = Math.abs(fu - 0.5) * 2.0;
      const edge = clamp(1.0 - (dx * 0.85 + dy * 0.72), 0, 1);
      const seam = dx > 0.86 || dy > 0.86 ? 0.35 : 1.0;
      const tIdx = rowOff + x;
      const h = clamp(seam * (0.35 + 0.55 * Math.sqrt(edge) + 0.1 * fbm6_2[tIdx]), 0, 1);
      scaleHeight[tIdx] = h;
      scaleRough[tIdx] = clamp(0.28 + (1 - h) * 0.45, 0.24, 0.84);

      const idx = tIdx * 4;
      data[idx] = clamp(Math.round(135 + h * 115), 0, 255);
      data[idx + 1] = clamp(Math.round(148 + h * 105), 0, 255);
      data[idx + 2] = clamp(Math.round(125 + h * 95), 0, 255);
      data[idx + 3] = 255;
    }
  }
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
    boaScaleMap: makePixelDataTexture(data, sz, true, 2),
    boaScaleNormalMap: sobel.normalMap,
    boaScaleOrmhMap,
    boaScaleHeightMap: boaScaleOrmhMap,
  };
}

/** Applies hardware anisotropic filtering uniformly across all procedural PBR textures. */
export function applyTextureAnisotropy(textures, anisotropy = 1) {
  if (!textures) return;
  const level = Math.max(1, Math.round(anisotropy));
  textures._meta?.setAnisotropy?.(level);
  for (const tex of Object.values(textures)) {
    if (!tex || !tex.isTexture) continue;
    tex.anisotropy = level;
    tex.needsUpdate = true;
  }
}

/** Procedural PBR textures + Sobel normal maps + channel-packed ORMH (AO/Rough/Mask/Height) maps. */
export function buildTextures({ size = 256, deferSector3 = false } = {}) {
  const sz = size;
  const fbm6_2 = buildTileFbm2DField(sz, 6, 2);
  const fbm6_3 = buildTileFbm2DField(sz, 6, 3);
  const textures = {
    ...buildArwingWhiteMaps(sz),
    ...buildArwingBlueMaps(sz),
    ...buildArmorMaps(sz),
    ...buildRockMaps(sz, fbm6_3),
    oceanNormalMap: buildOceanNormalMap(sz),
    oceanFoamMap: buildOceanFoamMap(sz, fbm6_2, fbm6_3),
    ...buildVenomMaps(sz),
    contactAoMap: buildRadialContactAoTexture(64),
  };
  let s3Step = deferSector3 ? 0 : 3;
  let lastAnisotropy = 1;
  const s3Builders = [
    () => buildFoliageMaps(sz, fbm6_3),
    () => buildBarkMaps(sz),
    () => buildBoaScaleMaps(sz, fbm6_2),
  ];
  const runS3Step = () => {
    if (s3Step >= s3Builders.length) return { hydrated: false, done: true };
    const maps = s3Builders[s3Step++]();
    if (lastAnisotropy > 1) applyTextureAnisotropy(maps, lastAnisotropy);
    Object.assign(textures, maps);
    return { hydrated: true, done: s3Step >= s3Builders.length };
  };
  if (!deferSector3) {
    Object.assign(textures, s3Builders[0](), s3Builders[1](), s3Builders[2]());
  }
  textures._meta = {
    size: sz,
    get s3Hydrated() {
      return s3Step >= s3Builders.length;
    },
    setAnisotropy(level) {
      lastAnisotropy = level;
    },
    hydrateSector3Step: runS3Step,
    hydrateSector3() {
      let any = false;
      while (s3Step < s3Builders.length) {
        if (runS3Step().hydrated) any = true;
      }
      return any;
    },
  };
  return textures;
}

/** Hydrates one deferred Sector 3 procedural texture group (`foliage`, `bark`, or `boaScale`) per call. */
export function hydrateDeferredTextureStep(textures) {
  return textures?._meta?.hydrateSector3Step?.() || { hydrated: false, done: true };
}

/** Hydrates all remaining deferred Sector 3 procedural textures (`foliage`, `bark`, `boaScale`) idempotently. */
export function hydrateDeferredTextures(textures) {
  return Boolean(textures?._meta?.hydrateSector3?.());
}
