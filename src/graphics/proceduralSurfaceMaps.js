// @ts-check
import * as THREE from 'three';
import { clamp, buildTileFbm2DField } from '../core/math.js';
import { computeHeightFieldAO, packOrmhTexture, packHeightR8Texture } from './aoTextures.js';

/**
 * Clamps and rounds `v` to an unsigned 8-bit integer `[0, 255]`.
 * @param {number} v
 * @returns {number}
 */
const u8 = (v) => clamp(Math.round(v), 0, 255);
/**
 * Builds a `computeHeightFieldAO` options object, omitting `bias` when undefined.
 * @param {number} innerRadius
 * @param {number} outerRadius
 * @param {number} strength
 * @param {number} minAo
 * @param {number} [bias]
 */
const mkAoOpts = (innerRadius, outerRadius, strength, minAo, bias) =>
  bias === undefined
    ? { innerRadius, outerRadius, strength, minAo }
    : { innerRadius, outerRadius, strength, minAo, bias };

/**
 * Wraps a square RGBA `Uint8Array` into a repeating `THREE.DataTexture`.
 * @param {Uint8Array} data
 * @param {number} size
 * @param {{ srgb?: boolean, flipY?: boolean, repeat?: number, mipmaps?: boolean }} [opts]
 * @returns {THREE.DataTexture}
 */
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

/**
 * Writes one RGBA byte tuple at offset `o` inside `d`.
 * @param {Uint8Array} d
 * @param {number} o
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @param {number} [a=255]
 */
function putRgba(d, o, r, g, b, a = 255) {
  d[o] = r;
  d[o + 1] = g;
  d[o + 2] = b;
  d[o + 3] = a;
}

/**
 * Generates a tileable tangent-space Sobel `normalMap` (and optional `heightMap`) from a `[0, 1]` height field.
 * Uses bitwise masking when `size` is a power of two for fast wrap-around sampling.
 * @param {Float32Array} hF - Normalized height field (`size * size`).
 * @param {number} size - Square texture dimension in px.
 * @param {number} [strength=2.4] - Sobel gradient slope multiplier.
 * @param {{ includeHeight?: boolean }} [opts]
 * @returns {{ normalMap: THREE.DataTexture, heightMap: THREE.DataTexture | null }}
 */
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

/**
 * @param {number} sz
 * @param {Array<number | string>} [stops]
 * @returns {[HTMLCanvasElement, CanvasRenderingContext2D]}
 */
function makeCanvas(sz, stops) {
  const c = document.createElement('canvas');
  c.width = c.height = sz;
  const ctx = c.getContext('2d');
  if (stops) {
    const g = ctx.createLinearGradient(0, 0, sz, sz);
    for (let i = 0; i < stops.length; i += 2)
      g.addColorStop(/** @type {number} */ (stops[i]), /** @type {string} */ (stops[i + 1]));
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

/**
 * Evaluates `fillFn` into albedo, optional Sobel normal, ORMH, and R8 height `DataTexture` maps.
 * @param {number} sz
 * @param {(hF: Float32Array, rF: Float32Array, data: Uint8Array) => void} fillFn
 * @param {number} repeat
 * @param {number} sobel
 * @param {number} sobelRepeat
 * @param {Parameters<typeof computeHeightFieldAO>[2]} aoOpts
 */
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

/**
 * Synthesizes procedural white Arwing hull maps (`arwingWhiteMap`, `arwingWhiteOrmhMap`, `arwingWhiteNormalMap`).
 * Reuses pre-baked ORMH/normal maps when supplied to skip CPU height-field AO & Sobel computation.
 * @param {number} [sz=256] - ORMH/normal map resolution in px (canvas albedo stays 512 px).
 * @param {{ arwingWhiteOrmhMap: THREE.Texture, arwingWhiteNormalMap: THREE.Texture } | null} [prebaked=null]
 * @returns {{ arwingWhiteMap: THREE.CanvasTexture, arwingWhiteOrmhMap: THREE.Texture, arwingWhiteNormalMap: THREE.Texture }}
 */
export function buildArwingWhiteMaps(sz = 256, prebaked = null) {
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

/**
 * Synthesizes procedural blue Arwing wing maps (`arwingBlueMap`, `arwingBlueOrmhMap`, `arwingBlueNormalMap`).
 * @param {number} [sz=256] - ORMH/normal map resolution in px.
 * @param {{ arwingBlueOrmhMap: THREE.Texture, arwingBlueNormalMap: THREE.Texture } | null} [prebaked=null]
 * @returns {{ arwingBlueMap: THREE.CanvasTexture, arwingBlueOrmhMap: THREE.Texture, arwingBlueNormalMap: THREE.Texture }}
 */
export function buildArwingBlueMaps(sz = 256, prebaked = null) {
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

/**
 * Synthesizes tileable metallic armor plate PBR maps (`map`, `ormh`, `rough`, `normal`, `height`) with `2x` repeat.
 * @param {number} sz - Square texture dimension in px.
 * @returns {{
 *   armorMap: THREE.DataTexture,
 *   armorOrmhMap: THREE.DataTexture,
 *   armorRoughMap: THREE.DataTexture,
 *   armorNormalMap: THREE.DataTexture | null,
 *   armorHeightMap: THREE.DataTexture,
 * }}
 */
export function buildArmorMaps(sz) {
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

/**
 * Synthesizes geodesic radome panel PBR maps (`radomeMap`, `radomeNormalMap`, `radomeOrmhMap`), capped at 128 px.
 * @param {number} sz - Requested square texture dimension in px (clamped to `<= 128`).
 * @returns {{ radomeMap: THREE.DataTexture, radomeNormalMap: THREE.DataTexture, radomeOrmhMap: THREE.DataTexture }}
 */
export function buildRadomeMaps(sz) {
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

/**
 * Synthesizes stratified cliff/rock PBR maps (`rockMap`, `rockNormalMap`, `rockOrmhMap`, `rockHeightMap`).
 * Reuses a precomputed `fbm6_3` tileable FBM field when its length matches `sz * sz`.
 * @param {number} sz - Square texture dimension in px.
 * @param {Float32Array | null} [fbm6_3] - Optional precomputed 6-cell 3-octave FBM field.
 * @returns {{
 *   rockMap: THREE.DataTexture,
 *   rockNormalMap: THREE.DataTexture | null,
 *   rockOrmhMap: THREE.DataTexture,
 *   rockHeightMap: THREE.DataTexture,
 * }}
 */
export function buildRockMaps(sz, fbm6_3) {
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

/**
 * Synthesizes Venom/enemy dark energy panel maps (`venomMap`, `venomOrmhMap`), reusing `prebakedOrmh` when provided.
 * @param {number} [sz=256] - Square texture dimension in px.
 * @param {THREE.Texture | null} [prebakedOrmh=null]
 * @returns {{ venomMap: THREE.CanvasTexture, venomOrmhMap: THREE.Texture }}
 */
export function buildVenomMaps(sz = 256, prebakedOrmh = null) {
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

/** Internal procedural surface map primitives shared with `proceduralTextures.js`. */
export { makeDataTex, putRgba, buildSurfaceBundle, mkAoOpts, u8 };
