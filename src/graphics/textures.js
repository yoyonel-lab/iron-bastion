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
  ctx.fillStyle = '#f3f6fb';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle two-tone ceramic armor plates
  ctx.fillStyle = '#e5ebf4';
  for (let y = 0; y < 512; y += 128) {
    for (let x = 0; x < 512; x += 128) {
      ctx.fillRect(x + 6, y + 6, 52, 116);
      ctx.fillRect(x + 66, y + 18, 54, 44);
    }
  }

  // Crisp aerospace panel seams
  ctx.strokeStyle = 'rgba(42, 56, 82, 0.36)';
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

  // Angled technical access hatches
  ctx.strokeStyle = 'rgba(52, 68, 96, 0.28)';
  ctx.lineWidth = 1.5;
  for (let y = 16; y < 512; y += 128) {
    for (let x = 16; x < 512; x += 128) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 36, y);
      ctx.lineTo(x + 48, y + 14);
      ctx.lineTo(x + 48, y + 42);
      ctx.lineTo(x, y + 42);
      ctx.closePath();
      ctx.stroke();
    }
  }

  // Micro fastener rivets
  ctx.fillStyle = 'rgba(34, 48, 72, 0.34)';
  for (let y = 8; y < 512; y += 32) {
    for (let x = 8; x < 512; x += 32) ctx.fillRect(x, y, 2, 2);
  }
  return makeCanvasTexture(c, true);
}

function buildArwingBlueMap() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 256, 256);
  grad.addColorStop(0, '#1044e8');
  grad.addColorStop(0.5, '#0b34c4');
  grad.addColorStop(1, '#072499');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Anodized cobalt G-Diffuser panel ribs
  ctx.fillStyle = 'rgba(42, 108, 255, 0.28)';
  for (let i = 8; i < 256; i += 64) {
    ctx.fillRect(i, 6, 24, 244);
  }
  ctx.strokeStyle = 'rgba(4, 12, 46, 0.65)';
  ctx.lineWidth = 2.5;
  for (let i = 0; i <= 256; i += 32) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 256);
    ctx.stroke();
  }
  for (let y = 0; y <= 256; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }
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

function evalOceanWaveHeight(u, v) {
  const tau = Math.PI * 2;
  const w1 = Math.sin((u * 3 + v * 2) * tau);
  const w2 = Math.sin((u * -2 + v * 5 + 0.17) * tau);
  const w3 = Math.sin((u * 6 + v * -3 + 0.41) * tau);
  const w4 = Math.sin((u * 4 + v * 7 + 0.63) * tau);
  const crest1 = Math.pow(0.5 + 0.5 * w1, 1.45) - 0.42;
  const crest2 = Math.pow(0.5 + 0.5 * w2, 1.35) - 0.44;
  const swell = crest1 * 0.34 + crest2 * 0.28 + w3 * 0.14 + w4 * 0.09;
  const chop = tileFbm2D(u, v, 12, 4) - 0.5;
  const fine = tileFbm2D(u + 0.37, v + 0.61, 24, 2) - 0.5;
  return clamp(0.5 + swell * 0.44 + chop * 0.72 + fine * 0.24, 0, 1);
}

function buildOceanNormalMap(sz) {
  const waveHeight = new Float32Array(sz * sz);
  for (let y = 0; y < sz; y++) {
    const v = y / sz;
    for (let x = 0; x < sz; x++) {
      waveHeight[y * sz + x] = evalOceanWaveHeight(x / sz, v);
    }
  }
  return createSobelTextures(waveHeight, sz, 2.75).normalMap;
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
  let f1 = 9.0;
  let f2 = 9.0;
  for (let oy = -1; oy <= 1; oy++) {
    const cy = (((iy + oy) % cells) + cells) % cells;
    for (let ox = -1; ox <= 1; ox++) {
      const cx = (((ix + ox) % cells) + cells) % cells;
      const off = (cy * cells + cx) * 2;
      const dx = ox + pts[off] - fx;
      const dy = oy + pts[off + 1] - fy;
      const d = Math.hypot(dx, dy);
      if (d < f1) {
        f2 = f1;
        f1 = d;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }
  return clamp(1.0 - (f2 - f1) * 3.1, 0, 1);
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
      const r = Math.hypot(dx, dy);
      const radial = clamp(1.0 - r * r, 0, 1);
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

function buildFoliageMaps(sz) {
  const foliageHeight = new Float32Array(sz * sz);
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
      foliageHeight[y * sz + x] = h;

      const idx = (y * sz + x) * 4;
      img.data[idx] = clamp(Math.round(132 + h * 92 + leafB * 28), 0, 255);
      img.data[idx + 1] = clamp(Math.round(158 + h * 88 + macro * 20), 0, 255);
      img.data[idx + 2] = clamp(Math.round(118 + h * 76), 0, 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const sobel = createSobelTextures(foliageHeight, sz, 3.0);
  return {
    foliageMap: makeCanvasTexture(c, true, 2),
    foliageNormalMap: sobel.normalMap,
    foliageHeightMap: sobel.heightMap,
  };
}

function buildBarkMap(sz) {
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
      const idx = (y * sz + x) * 4;
      img.data[idx] = clamp(Math.round(126 + h * 78), 0, 255);
      img.data[idx + 1] = clamp(Math.round(118 + h * 72), 0, 255);
      img.data[idx + 2] = clamp(Math.round(104 + h * 66), 0, 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeCanvasTexture(c, true);
}

function buildBoaScaleMaps(sz) {
  const scaleHeight = new Float32Array(sz * sz);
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
      scaleHeight[y * sz + x] = h;

      const idx = (y * sz + x) * 4;
      img.data[idx] = clamp(Math.round(135 + h * 115), 0, 255);
      img.data[idx + 1] = clamp(Math.round(148 + h * 105), 0, 255);
      img.data[idx + 2] = clamp(Math.round(125 + h * 95), 0, 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const sobel = createSobelTextures(scaleHeight, sz, 2.8);
  sobel.normalMap.repeat.set(2, 2);
  sobel.heightMap.repeat.set(2, 2);
  return {
    boaScaleMap: makeCanvasTexture(c, true, 2),
    boaScaleNormalMap: sobel.normalMap,
    boaScaleHeightMap: sobel.heightMap,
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

/** Procedural Canvas2D PBR textures + Sobel normal/height/roughness maps. */
export function buildTextures() {
  const sz = 256;
  return {
    arwingWhiteMap: buildArwingWhiteMap(),
    arwingBlueMap: buildArwingBlueMap(),
    ...buildArmorMaps(sz),
    ...buildRockMaps(sz),
    oceanNormalMap: buildOceanNormalMap(sz),
    oceanFoamMap: buildOceanFoamMap(sz),
    venomMap: buildVenomMap(),
    ...buildFoliageMaps(sz),
    barkMap: buildBarkMap(sz),
    ...buildBoaScaleMaps(sz),
  };
}
