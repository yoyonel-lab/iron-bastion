// @ts-check
import { clamp, buildTileFbm2DField } from '../core/math.js';
import { buildRadialContactAoTexture } from './aoTextures.js';
import {
  buildArmorMaps,
  buildArwingBlueMaps,
  buildArwingWhiteMaps,
  buildRadomeMaps,
  buildRockMaps,
  buildSurfaceBundle,
  buildVenomMaps,
  createSobelTextures,
  makeDataTex,
  mkAoOpts,
  putRgba,
  u8,
} from './proceduralSurfaceMaps.js';

/** Re-exported Sobel height-to-normal generator from `proceduralSurfaceMaps.js`. */
export { createSobelTextures };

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

const hash01 = (v) => {
  const s = Math.sin(v) * 43758.5453123;
  return s - Math.floor(s);
};

function buildPeriodicCellPoints(cells, seed) {
  const pts = new Float32Array(cells * cells * 2);
  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const off = (cy * cells + cx) * 2;
      pts[off] = hash01(cx * 127.1 + cy * 311.7 + seed * 74.7);
      pts[off + 1] = hash01(cx * 269.5 + cy * 183.3 + seed * 19.1);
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

const s3Out = (p, b, norm = true) =>
  Object.assign(
    { [`${p}Map`]: b.map, [`${p}OrmhMap`]: b.ormhMap, [`${p}HeightMap`]: b.heightMap },
    norm ? { [`${p}NormalMap`]: b.normalMap } : null
  );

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
    2,
    mkAoOpts(2, 6, 4.0, 0.18)
  );
  return s3Out('foliage', b);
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
  return s3Out('bark', b, false);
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
  return s3Out('boaScale', b);
}

/**
 * Applies `anisotropy` to every texture in `textures` except baked AO maps (`userData.bakedAo` or `*_ao` names).
 * Also updates `textures._meta` so deferred Sector 3 textures receive the same anisotropy upon hydration.
 * @param {import('../core/types.js').TextureRegistry | null | undefined} textures
 * @param {number} [anisotropy=1] - Desired anisotropic filtering level (clamped to `>= 1`).
 * @returns {void}
 */
export function applyTextureAnisotropy(textures, anisotropy = 1) {
  if (!textures) return;
  const level = Math.max(1, Math.round(anisotropy));
  textures._meta?.setAnisotropy?.(level);
  for (const tex of Object.values(textures)) {
    if (!tex?.isTexture || tex.userData?.bakedAo || tex.name?.endsWith('_ao') || tex.anisotropy === level)
      continue;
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

const surfKeys = (p, extra = []) => [`${p}Map`, `${p}NormalMap`, `${p}OrmhMap`, `${p}HeightMap`, ...extra];
const ARMOR_KEYS = surfKeys('armor', ['armorRoughMap']);
const RADOME_KEYS = ['radomeMap', 'radomeNormalMap', 'radomeOrmhMap'];
const ROCK_KEYS = surfKeys('rock');
const FOLIAGE_KEYS = surfKeys('foliage');
const BARK_KEYS = ['barkMap', 'barkOrmhMap', 'barkHeightMap'];
const BOA_KEYS = surfKeys('boaScale');

/**
 * Builds the procedural texture registry (`Arwing`, `armor`, `radome`, `rock`, `ocean`, `venom`, `contactAoMap`,
 * plus Sector 3 `foliage`, `bark`, `boaScale`). Reuses matching `prebaked` `.ibtx` textures when `size` aligns,
 * and defers Sector 3 generation when `deferSector3` is `true` for fast boot.
 * @param {{
 *   size?: number,
 *   rockSize?: number,
 *   deferSector3?: boolean,
 *   prebaked?: Record<string, any> | null,
 * }} [opts]
 * @returns {import('../core/types.js').TextureRegistry}
 */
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
  const clearS3Staging = () => {
    s3Prebaked = fbm6_2 = fbm6_3 = null;
  };
  const runS3Step = () => {
    if (s3Step >= s3Builders.length) return { hydrated: false, done: true };
    const maps = s3Builders[s3Step++]();
    if (lastAniso > 1) applyTextureAnisotropy(maps, lastAniso);
    Object.assign(textures, maps);
    const done = s3Step >= s3Builders.length;
    if (done) clearS3Staging();
    return { hydrated: true, done };
  };
  if (!deferSector3) {
    Object.assign(textures, s3Builders[0](), s3Builders[1](), s3Builders[2]());
    clearS3Staging();
  }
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
      if (!maps) return;
      if (s3Step >= s3Builders.length) {
        for (const v of Object.values(maps)) {
          if (v?.isTexture) {
            v.image?.close?.();
            v.dispose?.();
          }
        }
        return;
      }
      if (!maps._prebakedSize || maps._prebakedSize === size) s3Prebaked = maps;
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

/**
 * Attaches pre-baked Sector 3 `.ibtx` textures onto an existing texture registry before deferred hydration runs.
 * @param {import('../core/types.js').TextureRegistry | null | undefined} t
 * @param {Record<string, any> | null | undefined} maps
 * @returns {void}
 */
export const attachPrebakedSector3Textures = (t, maps) => t?._meta?.setPrebakedSector3?.(maps);

/**
 * Hydrates a single deferred Sector 3 texture family (`foliage`, then `bark`, then `boaScale`) per step.
 * @param {import('../core/types.js').TextureRegistry | null | undefined} t
 * @returns {{ hydrated: boolean, done: boolean }}
 */
export const hydrateDeferredTextureStep = (t) =>
  t?._meta?.hydrateSector3Step?.() || { hydrated: false, done: true };

/**
 * Synchronously hydrates all remaining deferred Sector 3 procedural textures.
 * @param {import('../core/types.js').TextureRegistry | null | undefined} t
 * @returns {boolean} `true` if any Sector 3 texture group was hydrated.
 */
export const hydrateDeferredTextures = (t) => Boolean(t?._meta?.hydrateSector3?.());
