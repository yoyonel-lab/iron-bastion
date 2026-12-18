import * as THREE from 'three';
import { clamp, buildTileFbm2DField } from '../core/math.js';
import { AO_ATLAS_LAYOUT, getSectorAoAtlases } from './aoAtlasLayout.js';
import {
  computeHeightFieldAO,
  packOrmhTexture,
  packHeightR8Texture,
  extractHeightR8FromTexture,
  extractRedR8FromTexture,
  bindBakedAoAtlasToMaterials,
  buildRadialContactAoTexture,
} from './aoTextures.js';

const u8 = (v) => clamp(Math.round(v), 0, 255);
const mkAoOpts = (innerRadius, outerRadius, strength, minAo, bias) =>
  bias === undefined
    ? { innerRadius, outerRadius, strength, minAo }
    : { innerRadius, outerRadius, strength, minAo, bias };

function makeDataTex(data, size, { srgb = false, flipY = false, repeat = 1, mipmaps = true } = {}) {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  if (flipY) tex.flipY = true;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  if (mipmaps) tex.generateMipmaps = true;
  if (repeat !== 1) tex.repeat.set(repeat, repeat);
  tex.needsUpdate = true;
  return tex;
}

function putRgba(d, o, r, g, b, a = 255) {
  d[o] = r;
  d[o + 1] = g;
  d[o + 2] = b;
  d[o + 3] = a;
}

export function createSobelTextures(hF, size, strength = 2.4, { includeHeight = true } = {}) {
  const normData = new Uint8Array(size * size * 4);
  const hData = includeHeight ? new Uint8Array(size * size * 4) : null;
  const mask = size - 1;
  const wrap = (size & mask) === 0 ? (i) => i & mask : (i) => (i + size) % size;
  for (let y = 0; y < size; y++) {
    const ym = wrap(y - 1) * size;
    const yc = y * size;
    const yp = wrap(y + 1) * size;
    for (let x = 0; x < size; x++) {
      const xm = wrap(x - 1);
      const xp = wrap(x + 1);
      const nx =
        -(hF[ym + xp] + 2 * hF[yc + xp] + hF[yp + xp] - (hF[ym + xm] + 2 * hF[yc + xm] + hF[yp + xm])) * strength;
      const ny =
        -(hF[yp + xm] + 2 * hF[yp + x] + hF[yp + xp] - (hF[ym + xm] + 2 * hF[ym + x] + hF[ym + xp])) * strength;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      const idx = (yc + x) * 4;
      normData[idx] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      normData[idx + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      normData[idx + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      normData[idx + 3] = 255;
      if (hData) {
        const hc = u8(hF[yc + x] * 255);
        hData[idx] = hc;
        hData[idx + 1] = hc;
        hData[idx + 2] = hc;
        hData[idx + 3] = 255;
      }
    }
  }
  return {
    normalMap: makeDataTex(normData, size),
    heightMap: hData ? makeDataTex(hData, size, { mipmaps: false }) : null,
  };
}

function makeCanvasTexture(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function makeCanvas(sz, stops) {
  const c = document.createElement('canvas');
  c.width = c.height = sz;
  const ctx = c.getContext('2d');
  if (stops) {
    const g = ctx.createLinearGradient(0, 0, sz, sz);
    for (let i = 0; i < stops.length; i += 2) g.addColorStop(stops[i], stops[i + 1]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, sz, sz);
  }
  return [c, ctx];
}

function strokeLine(ctx, x0, y0, x1, y1) {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function buildOrmhField(sz, fillFn, aoOpts) {
  const hF = new Float32Array(sz * sz);
  const rF = new Float32Array(sz * sz);
  fillFn(hF, rF);
  return packOrmhTexture(computeHeightFieldAO(hF, sz, aoOpts), rF, hF, sz);
}

function buildSurfaceBundle(sz, fillFn, repeat, sobel, sobelRepeat, aoOpts) {
  const hF = new Float32Array(sz * sz);
  const rF = new Float32Array(sz * sz);
  const data = new Uint8Array(sz * sz * 4);
  fillFn(hF, rF, data);
  const normalMap = sobel ? createSobelTextures(hF, sz, sobel, { includeHeight: false }).normalMap : null;
  if (normalMap && sobelRepeat !== 1) normalMap.repeat.set(sobelRepeat, sobelRepeat);
  const ormhMap = packOrmhTexture(
    computeHeightFieldAO(hF, sz, aoOpts),
    rF,
    hF,
    sz,
    repeat !== 1 ? { repeat } : undefined
  );
  const heightMap = packHeightR8Texture(hF, sz, repeat !== 1 ? { repeat } : undefined);
  return { map: makeDataTex(data, sz, { srgb: true, flipY: true, repeat }), normalMap, ormhMap, heightMap };
}

function evalWhitePanelH(sx, sy) {
  const [px, py64, py128] = [sx % 128, sy % 64, sy % 128];
  const seam = px === 0 || py64 === 0 ? 0.22 : px === 1 || py64 === 1 ? 0.72 : 1.0;
  const onHatchEdge =
    ((px === 24 || px === 62) && py128 >= 18 && py128 <= 46) ||
    ((py128 === 18 || py128 === 46) && px >= 24 && px <= 62);
  const rivet = ((px === 6 || px === 121) && py64 % 16 === 8) || ((py64 === 6 || py64 === 57) && px % 24 === 12);
  return clamp(seam * (onHatchEdge ? 0.38 : 1.0) * (rivet ? 0.68 : 1.0), 0, 1);
}

const WHITE_PANELS = [14, 14, 228, 112, 268, 140, 230, 118, 24, 280, 210, 198, 262, 310, 232, 168];
const WHITE_HATCHES = [48, 36, 304, 164, 72, 320, 320, 352];
const HATCH_POLY = [62, 0, 76, 16, 76, 54, 0, 54];

function buildArwingWhiteMaps(sz = 256, prebaked = null) {
  const [c, ctx] = makeCanvas(512, [0, '#ffffff', 0.5, '#f4f4f4', 1, '#eaeaea']);
  ctx.fillStyle = 'rgba(180, 180, 180, 0.22)';
  for (let i = 0; i < WHITE_PANELS.length; i += 4)
    ctx.fillRect(WHITE_PANELS[i], WHITE_PANELS[i + 1], WHITE_PANELS[i + 2], WHITE_PANELS[i + 3]);
  ctx.strokeStyle = 'rgba(40, 40, 40, 0.16)';
  ctx.lineWidth = 1.2;
  for (let i = 0; i <= 512; i += 256) strokeLine(ctx, i, 0, i, 512);
  for (let y = 0; y <= 512; y += 128) strokeLine(ctx, 0, y, 512, y);
  ctx.strokeStyle = 'rgba(48, 48, 48, 0.18)';
  ctx.lineWidth = 1.0;
  for (let i = 0; i < WHITE_HATCHES.length; i += 2) {
    const [hx, hy] = [WHITE_HATCHES[i], WHITE_HATCHES[i + 1]];
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    for (let j = 0; j < HATCH_POLY.length; j += 2) ctx.lineTo(hx + HATCH_POLY[j], hy + HATCH_POLY[j + 1]);
    ctx.closePath();
    ctx.stroke();
  }
  if (prebaked?.arwingWhiteOrmhMap && prebaked?.arwingWhiteNormalMap) {
    return { arwingWhiteMap: makeCanvasTexture(c), ...prebaked };
  }
  const biases = [0.8, 0.9, 0.85, 0.94];
  const sc = 256 / sz;
  const hF = new Float32Array(sz * sz);
  const rF = new Float32Array(sz * sz);
  for (let y = 0; y < sz; y++) {
    const sy = Math.round(y * sc);
    const py = (sy >> 6) & 1;
    for (let x = 0; x < sz; x++) {
      const sx = Math.round(x * sc);
      const h = evalWhitePanelH(sx, sy);
      const idx = y * sz + x;
      hF[idx] = h;
      rF[idx] = clamp(biases[((sx >> 7) & 1) | (py << 1)] + (1 - h) * 0.34, 0.78, 1.0);
    }
  }
  const arwingWhiteOrmhMap = packOrmhTexture(
    computeHeightFieldAO(hF, sz, mkAoOpts(1, 2, 1.4, 0.5, 0.01)),
    rF,
    hF,
    sz
  );
  const arwingWhiteNormalMap = createSobelTextures(hF, sz, 2.5, { includeHeight: false }).normalMap;
  return { arwingWhiteMap: makeCanvasTexture(c), arwingWhiteOrmhMap, arwingWhiteNormalMap };
}

function evalBlueWingSample(sx, py64) {
  const px64 = sx % 64;
  const inRib = px64 >= 8 && px64 < 32;
  const seam = sx % 32 <= 1 || py64 <= 1 ? 0.16 : 1.0;
  const bolt = (px64 === 12 || px64 === 27) && py64 % 16 === 8 ? 0.65 : 1.0;
  const h = clamp(seam * (inRib ? 1.0 : 0.72) * bolt, 0, 1);
  return [h, clamp((inRib ? 0.74 : 0.92) + (1 - h) * 0.36, 0.72, 1.0)];
}

function buildArwingBlueMaps(sz = 256, prebaked = null) {
  const [c, ctx] = makeCanvas(256, [0, '#f5f5f5', 0.5, '#dedede', 1, '#c8c8c8']);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.fillRect(16, 0, 52, 256);
  ctx.fillRect(144, 0, 44, 256);
  ctx.strokeStyle = 'rgba(20, 20, 20, 0.26)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i <= 256; i += 128) {
    strokeLine(ctx, i, 0, i, 256);
    strokeLine(ctx, 0, i, 256, i);
  }
  if (prebaked?.arwingBlueOrmhMap && prebaked?.arwingBlueNormalMap) {
    return { arwingBlueMap: makeCanvasTexture(c), ...prebaked };
  }
  const sc = 256 / sz;
  const hF = new Float32Array(sz * sz);
  const rF = new Float32Array(sz * sz);
  for (let y = 0; y < sz; y++) {
    const py64 = Math.round(y * sc) % 64;
    for (let x = 0; x < sz; x++) {
      const idx = y * sz + x;
      const [h, r] = evalBlueWingSample(Math.round(x * sc), py64);
      hF[idx] = h;
      rF[idx] = r;
    }
  }
  const arwingBlueOrmhMap = packOrmhTexture(
    computeHeightFieldAO(hF, sz, mkAoOpts(1, Math.max(2, Math.round(4 / sc)), 3.1, 0.22, 0.01)),
    rF,
    hF,
    sz
  );
  const arwingBlueNormalMap = createSobelTextures(hF, sz, 2.6, { includeHeight: false }).normalMap;
  return { arwingBlueMap: makeCanvasTexture(c), arwingBlueOrmhMap, arwingBlueNormalMap };
}

function fillArmorRow(y, sz, fbm8_4, hF, rF, data) {
  const py = y & 63;
  const rowOff = y * sz;
  const pyRivet = py === 9 || py === 55;
  for (let x = 0; x < sz; x++) {
    const tIdx = rowOff + x;
    const n = fbm8_4[tIdx];
    const px = x & 63;
    const seam = px < 2 || py < 2 ? 0.0 : 1.0;
    const isRivet = (px === 9 || px === 55) && pyRivet;
    const h = clamp(seam * (px < 5 || py < 5 ? 0.85 : 1.0) * (0.58 + 0.34 * n) * (isRivet ? 1.18 : 1.0), 0, 1);
    hF[tIdx] = h;
    rF[tIdx] = clamp(0.46 + (1 - h) * 0.42, 80 / 255, 240 / 255);
    const cVal = clamp(Math.round((74 + n * 38) * (0.45 + 0.55 * seam) * (isRivet ? 1.15 : 1)), 0, 225);
    putRgba(data, tIdx * 4, cVal, Math.round(cVal * 1.04), Math.round(cVal * 1.12));
  }
}

function buildArmorMaps(sz) {
  const fbm8_4 = buildTileFbm2DField(sz, 8, 4);
  const b = buildSurfaceBundle(
    sz,
    (hF, rF, d) => {
      for (let y = 0; y < sz; y++) fillArmorRow(y, sz, fbm8_4, hF, rF, d);
    },
    2,
    2.8,
    2,
    mkAoOpts(2, 5, 3.6, 0.18)
  );
  return {
    armorMap: b.map,
    armorOrmhMap: b.ormhMap,
    armorRoughMap: b.ormhMap,
    armorNormalMap: b.normalMap,
    armorHeightMap: b.heightMap,
  };
}

function buildRadomeMaps(sz) {
  const s = Math.min(128, sz);
  const fbm = buildTileFbm2DField(s, 6, 3);
  const hF = new Float32Array(s * s);
  const rF = new Float32Array(s * s);
  const albedo = new Uint8Array(s * s * 4);
  const inv = 1 / s;
  const hTri = 0.8660254;
  for (let y = 0; y < s; y++) {
    const dv = (y + 0.5) * inv - 0.06;
    for (let x = 0; x < s; x++) {
      const u = (x + 0.5) * inv;
      const i = y * s + x;
      const dEdge = Math.min(
        Math.abs(dv),
        Math.abs(hTri * (u - 0.06) - 0.5 * dv),
        Math.abs(hTri * (0.94 - u) - 0.5 * dv)
      );
      const seam = dEdge < 0.017 ? 0.28 : dEdge < 0.052 ? 0.28 + ((dEdge - 0.017) / 0.035) * 0.65 : 0.93;
      const h = clamp(seam + Math.min(1, dEdge / 0.24) * 0.07 + (fbm[i] - 0.5) * 0.03, 0, 1);
      hF[i] = h;
      rF[i] = clamp(0.4 + (1 - h) * 0.36 + (fbm[i] - 0.5) * 0.05, 0.34, 0.84);
      const lum = u8((228 + h * 26) * (0.988 + (fbm[i] - 0.5) * 0.025));
      putRgba(albedo, i * 4, u8(lum * 0.99), u8(lum * 0.996), lum);
    }
  }
  const map = makeDataTex(albedo, s, { srgb: true });
  const { normalMap } = createSobelTextures(hF, s, 1.65, { includeHeight: false });
  const ormhMap = packOrmhTexture(computeHeightFieldAO(hF, s, mkAoOpts(1, 3, 2.0, 0.48)), rF, hF, s);
  return { radomeMap: map, radomeNormalMap: normalMap, radomeOrmhMap: ormhMap };
}

function buildRockMaps(sz, fbm6_3) {
  const fbm6 = fbm6_3?.length === sz * sz ? fbm6_3 : buildTileFbm2DField(sz, 6, 3);
  const fbm10_4 = buildTileFbm2DField(sz, 10, 4);
  const inv = 1 / sz;
  const b = buildSurfaceBundle(
    sz,
    (hF, rF, d) => {
      for (let y = 0; y < sz; y++) {
        const vp = y * inv * Math.PI * 16;
        for (let x = 0; x < sz; x++) {
          const i = y * sz + x;
          const h = clamp(0.38 * (Math.sin(vp + fbm6[i] * 3.5) * 0.5 + 0.5) + 0.62 * fbm10_4[i], 0, 1);
          hF[i] = h;
          rF[i] = clamp(0.78 + (1 - h) * 0.2, 0.72, 0.98);
          putRgba(d, i * 4, Math.round(72 + h * 68), Math.round(78 + h * 64), Math.round(86 + h * 58));
        }
      }
    },
    1,
    3.2,
    1,
    mkAoOpts(2, 6, 4.2, 0.16)
  );
  return { rockMap: b.map, rockNormalMap: b.normalMap, rockOrmhMap: b.ormhMap, rockHeightMap: b.heightMap };
}

function buildOceanNormalMap(sz) {
  const waveH = new Float32Array(sz * sz);
  const chop = buildTileFbm2DField(sz, 12, 4);
  const inv = 1 / sz;
  const twoPi = Math.PI * 2;
  for (let y = 0; y < sz; y++) {
    const v = y * inv;
    for (let x = 0; x < sz; x++) {
      const u = x * inv;
      const i = y * sz + x;
      const sw = Math.sin((u * 4 + v * 2) * twoPi) * 0.25 + Math.sin((u * 2 - v * 6) * twoPi) * 0.22;
      waveH[i] = clamp(0.5 + sw * 0.35 + (chop[i] - 0.5) * 0.85, 0, 1);
    }
  }
  return createSobelTextures(waveH, sz, 2.2, { includeHeight: false }).normalMap;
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
  let f1 = 81;
  let f2 = 81;
  for (let oy = -1; oy <= 1; oy++) {
    const rowOff = ((iy + oy + cells) % cells) * cells;
    for (let ox = -1; ox <= 1; ox++) {
      const off = (rowOff + ((ix + ox + cells) % cells)) * 2;
      const dx = ox + pts[off] - fx;
      const dy = oy + pts[off + 1] - fy;
      const d2 = dx * dx + dy * dy;
      if (d2 < f1) {
        f2 = f1;
        f1 = d2;
      } else if (d2 < f2) f2 = d2;
    }
  }
  return clamp(1 - (Math.sqrt(f2) - Math.sqrt(f1)) * 3.1, 0, 1);
}

function buildOceanFoamMap(sz, fbm6_2, fbm6_3) {
  const data = new Uint8Array(sz * sz * 4);
  const [ptsC, ptsF] = [buildPeriodicCellPoints(10, 1.3), buildPeriodicCellPoints(20, 4.7)];
  const [fbm16_4, fbmPuff] = [buildTileFbm2DField(sz, 16, 4), buildTileFbm2DField(sz, 6, 3, 0.19, 0.31)];
  const inv = 1 / sz;
  const twoPi = Math.PI * 2;
  for (let y = 0; y < sz; y++) {
    const v = y * inv;
    const dy2 = ((v - 0.5) * 2) ** 2;
    for (let x = 0; x < sz; x++) {
      const u = x * inv;
      const i = y * sz + x;
      const w = (fbm6_2[i] - 0.5) * 0.055;
      const cA = sampleTileableWorleyEdge((u + w + 1) % 1, (v - w + 1) % 1, 10, ptsC);
      const cB = sampleTileableWorleyEdge((u - w * 0.8 + 1) % 1, (v + w * 0.8 + 1) % 1, 20, ptsF);
      const rad = clamp(1 - (((u - 0.5) * 2) ** 2 + dy2), 0, 1);
      putRgba(
        data,
        i * 4,
        u8(Math.pow(cA * 0.68 + cB * 0.42, 1.35) * 255),
        u8((fbm16_4[i] * 0.72 + cB * 0.38) * 255),
        u8((fbm6_3[i] * 0.68 + (Math.sin((u * 2 + v * 3) * twoPi) * 0.5 + 0.5) * 0.32) * 255),
        u8(rad * rad * (0.58 + 0.42 * fbmPuff[i]) * 1.25 * 255)
      );
    }
  }
  return makeDataTex(data, sz);
}

function buildVenomMaps(sz = 256, prebakedOrmh = null) {
  const sc = 256 / sz;
  const [c, ctx] = makeCanvas(sz);
  ctx.fillStyle = '#1b202b';
  ctx.fillRect(0, 0, sz, sz);
  ctx.strokeStyle = 'rgba(72, 200, 255, 0.28)';
  ctx.lineWidth = Math.max(1, 2 / sc);
  const step = Math.max(8, Math.round(32 / sc));
  const pad = Math.max(1, Math.round(3 / sc));
  for (let y = 0; y < sz; y += step)
    for (let x = 0; x < sz; x += step) ctx.strokeRect(x + pad, y + pad, step - pad * 2, step - pad * 2);
  if (prebakedOrmh) return { venomMap: makeCanvasTexture(c), venomOrmhMap: prebakedOrmh };
  const venomOrmhMap = buildOrmhField(
    sz,
    (hF, rF) => {
      for (let y = 0; y < sz; y++) {
        const py = Math.round(y * sc) % 32;
        for (let x = 0; x < sz; x++) {
          const px = Math.round(x * sc) % 32;
          const g = px < 2 || py < 2 || px === 3 || py === 3 || px === 29 || py === 29 ? 0.18 : 0.92;
          const idx = y * sz + x;
          hF[idx] = g;
          rF[idx] = clamp(0.32 + (1 - g) * 0.45, 0.26, 0.85);
        }
      }
    },
    mkAoOpts(1, Math.max(2, Math.round(3 / sc)), 2.2, 0.34, 0.01)
  );
  return { venomMap: makeCanvasTexture(c), venomOrmhMap };
}

function buildFoliageMaps(sz, fbm6_3) {
  const inv = 1 / sz;
  const b = buildSurfaceBundle(
    sz,
    (hF, rF, d) => {
      for (let y = 0; y < sz; y++) {
        const v = y * inv;
        for (let x = 0; x < sz; x++) {
          const u = x * inv;
          const i = y * sz + x;
          const m = fbm6_3[i];
          const lA = Math.abs(Math.sin(u * Math.PI * 14 + m * 2.4) * Math.cos(v * Math.PI * 14 - m * 2.1));
          const lB = Math.abs(Math.sin((u + v) * Math.PI * 18) * Math.cos((u - v) * Math.PI * 18));
          const h = clamp(0.45 * m + 0.35 * lA + 0.2 * lB, 0, 1);
          hF[i] = h;
          rF[i] = clamp(0.86 + (1 - h) * 0.12, 0.84, 0.98);
          putRgba(d, i * 4, u8(132 + h * 92 + lB * 28), u8(158 + h * 88 + m * 20), u8(118 + h * 76));
        }
      }
    },
    2,
    3.0,
    1,
    mkAoOpts(2, 6, 4.0, 0.18)
  );
  return {
    foliageMap: b.map,
    foliageNormalMap: b.normalMap,
    foliageOrmhMap: b.ormhMap,
    foliageHeightMap: b.heightMap,
  };
}

function buildBarkMaps(sz) {
  const fbm8_3 = buildTileFbm2DField(sz, 8, 3);
  const inv = 1 / sz;
  const b = buildSurfaceBundle(
    sz,
    (hF, rF, d) => {
      for (let y = 0; y < sz; y++) {
        for (let x = 0; x < sz; x++) {
          const i = y * sz + x;
          const n = fbm8_3[i];
          const h = clamp(0.55 * (Math.sin(x * inv * Math.PI * 32 + n * 4.2) * 0.5 + 0.5) + 0.45 * n, 0, 1);
          hF[i] = h;
          rF[i] = clamp(0.82 + (1 - h) * 0.16, 0.78, 0.98);
          putRgba(d, i * 4, u8(126 + h * 78), u8(118 + h * 72), u8(104 + h * 66));
        }
      }
    },
    1,
    0,
    1,
    mkAoOpts(2, 5, 2.9, 0.3)
  );
  return { barkMap: b.map, barkOrmhMap: b.ormhMap, barkHeightMap: b.heightMap };
}

function buildBoaScaleMaps(sz, fbm6_2) {
  const inv = 1 / sz;
  const b = buildSurfaceBundle(
    sz,
    (hF, rF, d) => {
      for (let y = 0; y < sz; y++) {
        const v12 = y * inv * 12;
        const row = Math.floor(v12);
        const dy = Math.abs(v12 - row - 0.5) * 2;
        const shift = (row % 2) * 0.5;
        for (let x = 0; x < sz; x++) {
          const su = x * inv * 12 + shift;
          const dx = Math.abs(su - Math.floor(su) - 0.5) * 2;
          const i = y * sz + x;
          const h = clamp(
            (dx > 0.86 || dy > 0.86 ? 0.35 : 1) *
              (0.35 + 0.55 * Math.sqrt(clamp(1 - (dx * 0.85 + dy * 0.72), 0, 1)) + 0.1 * fbm6_2[i]),
            0,
            1
          );
          hF[i] = h;
          rF[i] = clamp(0.28 + (1 - h) * 0.45, 0.24, 0.84);
          putRgba(d, i * 4, u8(135 + h * 115), u8(148 + h * 105), u8(125 + h * 95));
        }
      }
    },
    2,
    2.8,
    2,
    mkAoOpts(2, 5, 2.7, 0.3)
  );
  return {
    boaScaleMap: b.map,
    boaScaleNormalMap: b.normalMap,
    boaScaleOrmhMap: b.ormhMap,
    boaScaleHeightMap: b.heightMap,
  };
}

export function applyTextureAnisotropy(textures, anisotropy = 1) {
  if (!textures) return;
  const level = Math.max(1, Math.round(anisotropy));
  textures._meta?.setAnisotropy?.(level);
  for (const tex of Object.values(textures)) {
    if (!tex?.isTexture) continue;
    tex.anisotropy = level;
    tex.needsUpdate = true;
  }
}

function pickPrebaked(src, keys) {
  if (!src) return null;
  for (const k of keys) if (!src[k]) return null;
  const out = {};
  for (const k of keys) out[k] = src[k];
  return out;
}

const ARMOR_KEYS = ['armorMap', 'armorOrmhMap', 'armorRoughMap', 'armorNormalMap', 'armorHeightMap'];
const RADOME_KEYS = ['radomeMap', 'radomeNormalMap', 'radomeOrmhMap'];
const ROCK_KEYS = ['rockMap', 'rockNormalMap', 'rockOrmhMap', 'rockHeightMap'];
const FOLIAGE_KEYS = ['foliageMap', 'foliageNormalMap', 'foliageOrmhMap', 'foliageHeightMap'];
const BARK_KEYS = ['barkMap', 'barkOrmhMap', 'barkHeightMap'];
const BOA_KEYS = ['boaScaleMap', 'boaScaleNormalMap', 'boaScaleOrmhMap', 'boaScaleHeightMap'];

export function buildTextures({ size = 256, rockSize = size, deferSector3 = false, prebaked = null } = {}) {
  const prebakedSizeMismatch = Boolean(prebaked?._prebakedSize && prebaked._prebakedSize !== size);
  const pb = prebaked && !prebakedSizeMismatch ? prebaked : null;
  const pbRock = rockSize === size ? pb : null;
  let fbm6_2 = null;
  let fbm6_3 = null;
  const getFbm6_2 = () => (fbm6_2 ||= buildTileFbm2DField(size, 6, 2));
  const getFbm6_3 = () => (fbm6_3 ||= buildTileFbm2DField(size, 6, 3));
  let s3Prebaked = pb;
  let w1Hits = 0;
  let s3Hits = 0;
  const hit = (val) => {
    if (val) w1Hits++;
    return val;
  };
  const s3Hit = (val) => {
    if (val) s3Hits++;
    return val;
  };

  const textures = {
    ...buildArwingWhiteMaps(size, hit(pickPrebaked(pb, ['arwingWhiteOrmhMap', 'arwingWhiteNormalMap']))),
    ...buildArwingBlueMaps(size, hit(pickPrebaked(pb, ['arwingBlueOrmhMap', 'arwingBlueNormalMap']))),
    ...(hit(pickPrebaked(pb, ARMOR_KEYS)) || buildArmorMaps(size)),
    ...(hit(pickPrebaked(pb, RADOME_KEYS)) || buildRadomeMaps(size)),
    ...(hit(pickPrebaked(pbRock, ROCK_KEYS)) || buildRockMaps(rockSize, rockSize === size ? getFbm6_3() : null)),
    oceanNormalMap: hit(pb?.oceanNormalMap) || buildOceanNormalMap(size),
    oceanFoamMap: hit(pb?.oceanFoamMap) || buildOceanFoamMap(size, getFbm6_2(), getFbm6_3()),
    ...buildVenomMaps(size, hit(pb?.venomOrmhMap || null)),
    contactAoMap: buildRadialContactAoTexture(64),
  };
  let s3Step = deferSector3 ? 0 : 3;
  let lastAniso = 1;
  const s3Builders = [
    () => s3Hit(pickPrebaked(s3Prebaked, FOLIAGE_KEYS)) || buildFoliageMaps(size, getFbm6_3()),
    () => s3Hit(pickPrebaked(s3Prebaked, BARK_KEYS)) || buildBarkMaps(size),
    () => s3Hit(pickPrebaked(s3Prebaked, BOA_KEYS)) || buildBoaScaleMaps(size, getFbm6_2()),
  ];
  const runS3Step = () => {
    if (s3Step >= s3Builders.length) return { hydrated: false, done: true };
    const maps = s3Builders[s3Step++]();
    if (lastAniso > 1) applyTextureAnisotropy(maps, lastAniso);
    Object.assign(textures, maps);
    return { hydrated: true, done: s3Step >= s3Builders.length };
  };
  if (!deferSector3) Object.assign(textures, s3Builders[0](), s3Builders[1](), s3Builders[2]());
  textures._meta = {
    size,
    prebakedWave1: w1Hits > 0,
    prebakedHitRate: w1Hits / 8,
    prebakedSizeMismatch,
    get prebakedS3HitRate() {
      return s3Hits / 3;
    },
    get s3Hydrated() {
      return s3Step >= s3Builders.length;
    },
    setPrebakedSector3: (maps) => {
      if (maps && (!maps._prebakedSize || maps._prebakedSize === size)) s3Prebaked = maps;
    },
    setAnisotropy: (level) => (lastAniso = level),
    hydrateSector3Step: runS3Step,
    hydrateSector3() {
      let any = false;
      while (s3Step < s3Builders.length) if (runS3Step().hydrated) any = true;
      return any;
    },
  };
  return textures;
}

export const attachPrebakedSector3Textures = (t, maps) => t?._meta?.setPrebakedSector3?.(maps);

export const hydrateDeferredTextureStep = (t) =>
  t?._meta?.hydrateSector3Step?.() || { hydrated: false, done: true };
export const hydrateDeferredTextures = (t) => Boolean(t?._meta?.hydrateSector3?.());

function loadWebpTexture(loader, url, { srgb = false, anisotropy = 1 } = {}) {
  return new Promise((resolve) => {
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.magFilter = THREE.LinearFilter;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.generateMipmaps = true;
        tex.anisotropy = Math.max(1, anisotropy);
        tex.needsUpdate = true;
        resolve(tex);
      },
      undefined,
      () => resolve(null)
    );
  });
}

async function hydratePbrTriple(
  textures,
  materials,
  { matKey, prefix, texKeys, aoIntensity, label },
  { useLite = false, urls = null, baseUrl = 'assets/textures/', anisotropy = 4, loader = null } = {}
) {
  const mat = materials?.[matKey];
  if ((!loader && typeof Image === 'undefined') || !mat) return false;
  const sfx = useLite ? '-lite' : '';
  const mapUrls = urls || {
    albedo: `${baseUrl}${prefix}_albedo${sfx}.webp`,
    normal: `${baseUrl}${prefix}_normal${sfx}.webp`,
    ormh: `${baseUrl}${prefix}_ormh-lite.webp`,
  };
  const texLoader = loader || new THREE.TextureLoader();
  const [albedo, normal, ormh] = await Promise.all([
    loadWebpTexture(texLoader, mapUrls.albedo, { srgb: true, anisotropy }),
    loadWebpTexture(texLoader, mapUrls.normal, { srgb: false, anisotropy }),
    loadWebpTexture(texLoader, mapUrls.ormh, { srgb: false, anisotropy }),
  ]);
  if (!albedo || !normal || !ormh) {
    console.warn('[textures] Photogrammetry PBR hydration failed; keeping procedural fallback', label, mapUrls);
    return false;
  }
  Object.assign(mat, {
    map: albedo,
    normalMap: normal,
    aoMap: ormh,
    roughnessMap: ormh,
    aoMapIntensity: aoIntensity,
  });
  mat.color.setHex(0xffffff);
  const heightSlot = texKeys[3] || null;
  if (mat.userData?.reliefHeightUniform || heightSlot) {
    const heightR8 = extractHeightR8FromTexture(ormh);
    if (mat.userData?.reliefHeightUniform && heightR8) mat.userData.reliefHeightUniform.value = heightR8;
    if (textures && heightSlot && heightR8) textures[heightSlot] = heightR8;
  }
  mat.needsUpdate = true;
  if (textures) {
    textures[texKeys[0]] = albedo;
    textures[texKeys[1]] = normal;
    textures[texKeys[2]] = ormh;
  }
  return true;
}

export const hydratePhotogrammetryRockTextures = (textures, materials, opts) =>
  hydratePbrTriple(
    textures,
    materials,
    {
      matKey: 'reliefRockMat',
      prefix: 'rock_s1',
      texKeys: ['rockS1AlbedoMap', 'rockS1NormalMap', 'rockS1OrmhMap', 'rockS1HeightMap'],
      aoIntensity: 0.72,
      label: 'rock',
    },
    opts
  );

export async function hydratePhotogrammetryOilRigTextures(textures, materials, opts) {
  const ok = await hydratePbrTriple(
    textures,
    materials,
    {
      matKey: 'oilRigMat',
      prefix: 'oilrig_s1',
      texKeys: ['oilRigS1AlbedoMap', 'oilRigS1NormalMap', 'oilRigS1OrmhMap', 'oilRigS1HeightMap'],
      aoIntensity: 0.65,
      label: 'oilrig',
    },
    opts
  );
  const src = materials?.oilRigMat;
  const bridgeStone = materials?.canyonBridgeStoneMat;
  const radarHull = materials?.radarBastionMat;
  if (ok && src && radarHull) {
    Object.assign(radarHull, {
      map: src.map,
      normalMap: src.normalMap,
      aoMap: src.aoMap,
      roughnessMap: src.roughnessMap,
      aoMapIntensity: 0.65,
    });
    radarHull.color.setHex(0xffffff);
    if (radarHull.userData?.reliefHeightUniform) {
      const rigHeightR8 = textures?.oilRigS1HeightMap || extractHeightR8FromTexture(src.aoMap);
      if (rigHeightR8) radarHull.userData.reliefHeightUniform.value = rigHeightR8;
    }
    radarHull.needsUpdate = true;
  }
  if (ok && src && bridgeStone) {
    Object.assign(bridgeStone, {
      map: src.map,
      normalMap: src.normalMap,
      aoMap: src.aoMap,
      roughnessMap: src.roughnessMap,
      aoMapIntensity: 0.72,
    });
    bridgeStone.color.setHex(0xffffff);
    if (bridgeStone.userData?.reliefHeightUniform) {
      const bridgeHeightR8 = textures?.oilRigS1HeightMap || extractHeightR8FromTexture(src.aoMap);
      if (bridgeHeightR8) bridgeStone.userData.reliefHeightUniform.value = bridgeHeightR8;
    }
    bridgeStone.needsUpdate = true;
  }
  return ok;
}

export async function hydratePhotogrammetryCanyonTextures(textures, materials, opts) {
  const ok = await hydratePbrTriple(
    textures,
    materials,
    {
      matKey: 'canyonRockMat',
      prefix: 'rock_s2',
      texKeys: ['rockS2AlbedoMap', 'rockS2NormalMap', 'rockS2OrmhMap', 'rockS2HeightMap'],
      aoIntensity: 0.78,
      label: 'canyon',
    },
    opts
  );
  const src = materials?.canyonRockMat;
  if (ok && src) {
    const sharedSpec = {
      map: src.map,
      normalMap: src.normalMap,
      aoMap: src.aoMap,
      roughnessMap: src.roughnessMap,
      aoMapIntensity: 0.78,
    };
    for (const key of ['canyonButteMat', 'canyonBoulderMat']) {
      const targetMat = materials?.[key];
      if (!targetMat) continue;
      Object.assign(targetMat, sharedSpec);
      targetMat.color.setHex(0xffffff);
      if (targetMat.userData?.reliefHeightUniform) {
        const heightR8 = textures?.rockS2HeightMap || extractHeightR8FromTexture(src.aoMap);
        if (heightR8) targetMat.userData.reliefHeightUniform.value = heightR8;
      }
      targetMat.needsUpdate = true;
    }
  }
  return ok;
}

function sharePhotogrammetrySet(materials, src, targetKeys, heightR8, aoIntensity) {
  const sharedSpec = {
    map: src.map,
    normalMap: src.normalMap,
    aoMap: src.aoMap,
    roughnessMap: src.roughnessMap,
    aoMapIntensity: aoIntensity,
  };
  for (const key of targetKeys) {
    const targetMat = materials?.[key];
    if (!targetMat) continue;
    Object.assign(targetMat, sharedSpec);
    targetMat.color.setHex(0xffffff);
    if (targetMat.userData?.reliefHeightUniform && heightR8) {
      targetMat.userData.reliefHeightUniform.value = heightR8;
    }
    targetMat.needsUpdate = true;
  }
}

export async function hydratePhotogrammetryBarkTextures(textures, materials, opts) {
  const ok = await hydratePbrTriple(
    textures,
    materials,
    {
      matKey: 'jungleSnagMat',
      prefix: 'bark_s3',
      texKeys: ['barkS3AlbedoMap', 'barkS3NormalMap', 'barkS3OrmhMap', 'barkS3HeightMap'],
      aoIntensity: 0.85,
      label: 'bark',
    },
    opts
  );
  const src = materials?.jungleSnagMat;
  if (ok && src) {
    const heightR8 = textures?.barkS3HeightMap || extractHeightR8FromTexture(src.aoMap);
    sharePhotogrammetrySet(
      materials,
      src,
      ['jungleTrunkMat', 'isletTrunkMat', 'carbetTrunkMat', 'raftTrunkMat'],
      heightR8,
      0.85
    );
  }
  return ok;
}

export async function hydratePhotogrammetryMossRockTextures(textures, materials, opts) {
  const ok = await hydratePbrTriple(
    textures,
    materials,
    {
      matKey: 'jungleMossRockMat',
      prefix: 'mossrock_s3',
      texKeys: ['mossRockS3AlbedoMap', 'mossRockS3NormalMap', 'mossRockS3OrmhMap', 'mossRockS3HeightMap'],
      aoIntensity: 0.85,
      label: 'mossrock',
    },
    opts
  );
  const src = materials?.jungleMossRockMat;
  if (ok && src) {
    const heightR8 = textures?.mossRockS3HeightMap || extractHeightR8FromTexture(src.aoMap);
    sharePhotogrammetrySet(materials, src, ['waterfallRockMat'], heightR8, 0.85);
  }
  return ok;
}

export const hydratePhotogrammetryBridgeStoneTextures = (textures, materials, opts) =>
  hydratePbrTriple(
    textures,
    materials,
    {
      matKey: 'canyonBridgeStoneMat',
      prefix: 'bridge_s2',
      texKeys: ['bridgeS2AlbedoMap', 'bridgeS2NormalMap', 'bridgeS2OrmhMap', 'bridgeS2HeightMap'],
      aoIntensity: 0.85,
      label: 'bridgeStone',
    },
    opts
  );

export async function hydrateGRingPbrTextures(textures, gringMats, opts) {
  if (!gringMats?.stdMat || !gringMats?.upgMat) return false;
  const [goldOk, silverOk] = await Promise.all([
    hydratePbrTriple(
      textures,
      gringMats,
      {
        matKey: 'stdMat',
        prefix: 'gring_gold',
        texKeys: ['gringGoldAlbedoMap', 'gringGoldNormalMap', 'gringGoldOrmhMap'],
        aoIntensity: 0.55,
        label: 'gring-gold',
      },
      opts
    ),
    hydratePbrTriple(
      textures,
      gringMats,
      {
        matKey: 'upgMat',
        prefix: 'gring_silver',
        texKeys: ['gringSilverAlbedoMap', 'gringSilverNormalMap', 'gringSilverOrmhMap'],
        aoIntensity: 0.55,
        label: 'gring-silver',
      },
      opts
    ),
  ]);
  if (goldOk) {
    gringMats.stdMat.color.setHex(0xffd866);
    gringMats.stdMat.emissiveIntensity = 0.04;
    gringMats.stdMat.roughness = 0.34;
    gringMats.stdMat.metalness = 0.98;
    gringMats.stdMat.envMapIntensity = 2.6;
    gringMats.stdMat.normalScale.set(0.22, 0.22);
  }
  if (silverOk) {
    gringMats.upgMat.color.setHex(0x9eeeff);
    gringMats.upgMat.emissiveIntensity = 0.05;
    gringMats.upgMat.roughness = 0.28;
    gringMats.upgMat.metalness = 0.96;
    gringMats.upgMat.envMapIntensity = 2.4;
    gringMats.upgMat.normalScale.set(0.38, 0.38);
  }
  return goldOk && silverOk;
}

export const BAKED_AO_SCENERY_SPECS = Object.freeze(
  AO_ATLAS_LAYOUT.filter((a) => a.sector > 0 && a.members.some((m) => m.matKeys?.length)).map((a) =>
    Object.freeze([a.id, a.texProp, Object.freeze(a.members.flatMap((m) => m.matKeys || [])), a.mipmaps])
  )
);

const buildSectorEnemySpecs = (sector) =>
  Object.freeze(
    getSectorAoAtlases(sector)
      .filter((a) => a.members.some((m) => m.enemyGroup))
      .map((a) =>
        Object.freeze([a.id, a.texProp, Object.freeze(a.members.map((m) => m.enemyGroup).filter(Boolean))])
      )
  );

export const BAKED_AO_ENEMY_SPECS = Object.freeze({
  1: buildSectorEnemySpecs(1),
  2: buildSectorEnemySpecs(2),
  3: buildSectorEnemySpecs(3),
});

const hydrateEnemySpecs = (
  specs,
  textures,
  enemyMats,
  { urls = null, baseUrl = 'assets/ao/', loader = null, onLoad = null } = {}
) =>
  hydrateAtlasEntries(
    specs.map(([id, texProp, groupKeys]) => {
      const keys = Array.isArray(groupKeys) ? groupKeys : [groupKeys];
      return {
        id,
        texProp,
        targets: keys.flatMap((gk) => enemyMats?.[gk] || []).filter(Boolean),
        url: urls?.[id] || `${baseUrl}${id}_ao.webp`,
        mipmaps: false,
      };
    }),
    textures,
    { loader, onLoad }
  );

/** Compact 128² enemy atlases disable mipmaps (bilinear only) to prevent mip 2-3 cross-chart bleeding and save 25% VRAM. */
export const hydrateS1EnemyBakedAoAtlases = (textures, enemyMats, opts) =>
  hydrateEnemySpecs(BAKED_AO_ENEMY_SPECS[1], textures, enemyMats, opts);

export const hydrateS2EnemyBakedAoAtlases = (textures, enemyMats, opts) =>
  hydrateEnemySpecs(BAKED_AO_ENEMY_SPECS[2], textures, enemyMats, opts);

export const hydrateS3EnemyBakedAoAtlases = (textures, enemyMats, opts) =>
  hydrateEnemySpecs(BAKED_AO_ENEMY_SPECS[3], textures, enemyMats, opts);

export async function loadBakedAoRawTexture(url, loader, { mipmaps = true } = {}) {
  if (!loader && typeof Image === 'undefined') return null;
  return loadWebpTexture(loader || new THREE.TextureLoader(), url, {
    srgb: false,
    anisotropy: mipmaps ? 4 : 1,
  });
}

export function finalizeBakedAoAtlasR8(raw, name = 'baked-ao-r8', { mipmaps = true } = {}) {
  if (!raw) return null;
  const r8 = extractRedR8FromTexture(raw, { mipmaps });
  if (r8 && r8 !== raw) raw.dispose?.();
  const atlas = r8 || raw;
  atlas.name = name;
  return atlas;
}

export async function loadBakedAoAtlasR8(url, loader, name = 'baked-ao-r8', { mipmaps = true } = {}) {
  const raw = await loadBakedAoRawTexture(url, loader, { mipmaps });
  return finalizeBakedAoAtlasR8(raw, name, { mipmaps });
}

const inFlightBakedAoLoads = new WeakMap();

async function hydrateSingleBakedAoAtlas({ id, texProp, targets, url, mipmaps = true, textures, loader, onLoad }) {
  if (!targets.length) return false;
  const existing = !loader ? textures?.[texProp] : null;
  if (existing?.isTexture && existing.name === `${id}_ao`) {
    bindBakedAoAtlasToMaterials(targets, existing);
    return true;
  }
  let inflightMap = textures ? inFlightBakedAoLoads.get(textures) : null;
  if (textures && !inflightMap) {
    inflightMap = new Map();
    inFlightBakedAoLoads.set(textures, inflightMap);
  }
  let loadPromise = inflightMap?.get(id);
  if (!loadPromise) {
    loadPromise = loadBakedAoAtlasR8(url, loader, `${id}_ao`, { mipmaps }).finally(() => {
      inflightMap?.delete(id);
    });
    inflightMap?.set(id, loadPromise);
  }
  const atlas = await loadPromise;
  if (!atlas) return false;
  bindBakedAoAtlasToMaterials(targets, atlas);
  if (textures) textures[texProp] = atlas;
  onLoad?.(atlas, id);
  return true;
}

async function hydrateAtlasEntries(entries, textures, { loader = null, onLoad = null } = {}) {
  const active = entries.filter((e) => e.targets.length > 0);
  if (!active.length) return false;
  const results = await Promise.all(
    active.map((e) => hydrateSingleBakedAoAtlas({ ...e, textures, loader, onLoad }))
  );
  return results.every(Boolean);
}

/**
 * Hydrates per-entity S1/S2/S3 R8 baked AO atlases in parallel.
 * Returns `true` only when every targeted atlas succeeds; on partial failure, atlases that succeeded remain bound.
 */
export async function hydrateBakedAoAtlases(
  textures,
  materials,
  { urls = null, baseUrl = 'assets/ao/', loader = null, onLoad = null } = {}
) {
  return hydrateAtlasEntries(
    BAKED_AO_SCENERY_SPECS.map(([id, texProp, matKeys, mipmaps]) => ({
      id,
      texProp,
      targets: matKeys.map((k) => materials?.[k]).filter(Boolean),
      url: urls?.[id] || `${baseUrl}${id}_ao.webp`,
      mipmaps,
    })),
    textures,
    { loader, onLoad }
  );
}

export async function hydrateArwingBakedAoAtlas(
  textures,
  arwing,
  { urls = null, baseUrl = 'assets/ao/', loader = null, onLoad = null } = {}
) {
  if (!arwing?.setBakedAoAtlas) return false;
  if (textures?.arwingAoMap) {
    arwing.setBakedAoAtlas(textures.arwingAoMap);
    return true;
  }
  const url = urls?.arwing_mk4 || `${baseUrl}arwing_mk4_ao.webp`;
  const atlas = await loadBakedAoAtlasR8(url, loader, 'arwing_mk4_ao');
  if (!atlas) return false;
  arwing.setBakedAoAtlas(atlas);
  if (textures) textures.arwingAoMap = atlas;
  onLoad?.(atlas, 'arwing_mk4');
  return true;
}

export async function hydrateArwingMechanicalPbr(
  textures,
  arwing,
  { useLite = false, baseUrl = 'assets/textures/', anisotropy = 4, loader = null, onLoad = null } = {}
) {
  if ((!loader && typeof Image === 'undefined') || !arwing?.setMechanicalPbr) return false;
  if (
    textures?.arwingFrameNormalMap &&
    textures?.arwingFrameOrmhMap &&
    textures?.arwingSlateNormalMap &&
    textures?.arwingSlateOrmhMap
  ) {
    arwing.setMechanicalPbr({
      frameNormal: textures.arwingFrameNormalMap,
      frameOrmh: textures.arwingFrameOrmhMap,
      slateNormal: textures.arwingSlateNormalMap,
      slateOrmh: textures.arwingSlateOrmhMap,
    });
    return true;
  }
  const sfx = useLite ? '-lite' : '';
  const texLoader = loader || new THREE.TextureLoader();
  const [frameNormal, frameOrmh, slateNormal, slateOrmh] = await Promise.all([
    loadWebpTexture(texLoader, `${baseUrl}arwing_frame_normal${sfx}.webp`, { srgb: false, anisotropy }),
    loadWebpTexture(texLoader, `${baseUrl}arwing_frame_ormh${sfx}.webp`, { srgb: false, anisotropy }),
    loadWebpTexture(texLoader, `${baseUrl}arwing_slate_normal${sfx}.webp`, { srgb: false, anisotropy }),
    loadWebpTexture(texLoader, `${baseUrl}arwing_slate_ormh${sfx}.webp`, { srgb: false, anisotropy }),
  ]);
  if (!frameNormal || !frameOrmh || !slateNormal || !slateOrmh) return false;
  for (const t of [frameNormal, frameOrmh, slateNormal, slateOrmh]) t.repeat.set(2, 2);
  arwing.setMechanicalPbr({ frameNormal, frameOrmh, slateNormal, slateOrmh });
  if (textures) {
    textures.arwingFrameNormalMap = frameNormal;
    textures.arwingFrameOrmhMap = frameOrmh;
    textures.arwingSlateNormalMap = slateNormal;
    textures.arwingSlateOrmhMap = slateOrmh;
  }
  for (const [k, t] of [
    ['arwing_frame_normal', frameNormal],
    ['arwing_frame_ormh', frameOrmh],
    ['arwing_slate_normal', slateNormal],
    ['arwing_slate_ormh', slateOrmh],
  ])
    onLoad?.(t, k);
  return true;
}
