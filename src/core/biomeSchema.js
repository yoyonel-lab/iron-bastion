// @ts-check
/**
 * JSON-First Biome Schema v1 (SSOT) — strictly lazy (`isDynamicEntry: true`, `0 B` boot static).
 * @module core/biomeSchema
 */
export const BIOME_SCHEMA_VERSION = 1;
export const BIOME_KEY_RE = /^[a-z][a-z0-9_-]{1,23}$/;
export const BUILTIN_BIOME_KEYS = Object.freeze(['ocean', 'canyon', 'amazon']);
export const LAND_WATER_MODES = Object.freeze(['open', 'analytical_river', 'lut']);
export const LAND_WATER_LUT_SPEC = Object.freeze({
  defaultWidth: 128,
  defaultHeight: 256,
  maxWidth: 256,
  maxHeight: 512,
  minX: -120,
  maxX: 120,
  minZ: -310,
  spanZ: 360,
});
export const BIOME_LIMITS = Object.freeze({
  maxNameLen: 64,
  maxUrlLen: 256,
  maxSurfaceOverrides: 32,
  maxLutBytes: 131072,
  maxPatchKeys: 48,
});

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isFin = (v) => typeof v === 'number' && Number.isFinite(v);
const isHex = (v) => Number.isInteger(v) && v >= 0 && v <= 0xffffff;
const isRgb = (v, m = 2.5) => Array.isArray(v) && v.length === 3 && v.every((c) => isFin(c) && c >= 0 && c <= m);
const isUrl = (u) =>
  typeof u === 'string' &&
  u.length > 0 &&
  u.length <= 256 &&
  !u.includes('..') &&
  !u.includes('\\') &&
  /^(?:assets\/|\/live-assets\/)[a-zA-Z0-9._/-]+$/.test(u);

/** Resolves a sector id, alias (`jungle`, `s1..s3`), or key to a canonical biome key. */
export function resolveBiomeKey(k) {
  if (k === 1 || k === 's1') return 'ocean';
  if (k === 2 || k === 's2') return 'canyon';
  if (k === 3 || k === 's3' || k === 'jungle') return 'amazon';
  const s = typeof k === 'string' ? k.trim().toLowerCase() : '';
  return s === 'jungle' ? 'amazon' : s || 'ocean';
}

const chk = (o, pfx, sp, errs) => {
  if (!isObj(o)) return void errs.push(pfx);
  for (const e of sp.split(' ')) {
    const [k, t, a, b] = e.split(':');
    const v = o[k];
    if (!(t === 'h' ? isHex(v) : t === 'c' ? isRgb(v, a ? +a : 2.5) : isFin(v) && v >= +a && v <= +b))
      errs.push(`${pfx}.${k}`);
  }
};

const B_S = 'zenith:c:2 mid:c:2 horizon:c:2 mieColor:c:2 mieG:n:0:0.999 mieScale:n:0:4 mieHaloScale:n:0:4';

function checkHeaderAndLighting(d, errs) {
  if (d.schemaVersion !== 1) errs.push('schemaVersion');
  if (!Number.isInteger(d.index) || d.index < 0 || d.index > 31) errs.push('index');
  if (typeof d.key !== 'string' || !BIOME_KEY_RE.test(d.key)) errs.push('key');
  if (typeof d.name !== 'string' || !d.name.trim() || d.name.length > 64) errs.push('name');
  chk(
    d.lighting,
    'lighting',
    'fog:h sun:h hemiSky:h hemiGround:h pmremGround:h sunIntensity:n:0:12 hemiIntensity:n:0:6 fogNear:n:1:600 fogFar:n:2:1200',
    errs
  );
  if (isObj(d.lighting) && d.lighting.fogFar <= d.lighting.fogNear) errs.push('lighting.fogFar');
}

function checkSkyAndClouds(d, errs) {
  if (!isObj(d.sky)) errs.push('sky');
  else {
    chk(d.sky.pano, 'sky.pano', B_S, errs);
    if (d.sky.proc) chk(d.sky.proc, 'sky.proc', B_S, errs);
    chk(d.sky, 'sky', 'nadir:c:2 sunTint:c:2 coronaTint:c:2', errs);
    if (d.sky.horizonPanoUrl != null && !isUrl(d.sky.horizonPanoUrl)) errs.push('sky.horizonPanoUrl');
  }
  chk(
    d.clouds,
    'clouds',
    'procLow:c procHigh:c panoShadow:c panoMid:c panoLit:c panoSilver:c panoHorizon:c cirrusTint:c cirrusAlpha:n:0:1.5 shadowAltitude:n:10:500',
    errs
  );
  if (isObj(d.clouds) && d.clouds.panoUrl != null && !isUrl(d.clouds.panoUrl)) errs.push('clouds.panoUrl');
}

function checkWaterDetails(w, errs) {
  const lw = w.landWater;
  if (!Array.isArray(w.swellWaveAmps) || w.swellWaveAmps.length !== 4) errs.push('water.swellWaveAmps');
  if (!isObj(w.optics) || !isFin(w.optics.roughness) || !isFin(w.optics.coherence) || !isFin(w.optics.distort))
    errs.push('water.optics');
  if (!isObj(w.mist) || !isFin(w.mist.density) || !isHex(w.mist.color)) errs.push('water.mist');
  if (!isObj(lw) || !LAND_WATER_MODES.includes(lw.mode)) errs.push('water.landWater');
  else if (
    lw.mode === 'lut' &&
    (!isObj(lw.lut) || lw.lut.width < 8 || lw.lut.height < 8 || lw.lut.width * lw.lut.height > 131072)
  )
    errs.push('water.landWater.lut');
}

function checkWaterAndPalette(d, errs) {
  chk(
    d.water,
    'water',
    'baseColor:h riverTint:c swellCrestTint:c sparkleTint:c sssTint:c reflTint:c riverMix:n:0:1 normalAmp:n:0:2 swellActive:n:0:1 swellSlopeMul:n:0:4',
    errs
  );
  if (isObj(d.water)) checkWaterDetails(d.water, errs);
  if (d.backdrop?.panoUrl != null && !isUrl(d.backdrop.panoUrl)) errs.push('backdrop.panoUrl');
  if (d.surfacePalette == null) return;
  if (!isObj(d.surfacePalette) || Object.keys(d.surfacePalette).length > 32)
    return void errs.push('surfacePalette');
  for (const [k, v] of Object.entries(d.surfacePalette))
    if (
      k === '__proto__' ||
      k === 'constructor' ||
      k === 'prototype' ||
      !/^[a-zA-Z0-9_]{1,40}$/.test(k) ||
      !isHex(v)
    )
      errs.push(`surfacePalette.${k}`);
}

function normalizeValidatedBiome(d) {
  const lw = d.water.landWater;
  return {
    ...d,
    name: d.name.trim(),
    lighting: { ...d.lighting, sunDir: d.lighting.sunDir || null },
    sky: {
      ...d.sky,
      proc: d.sky.proc || d.sky.pano,
      horizonStripIndex: d.sky.horizonStripIndex ?? Math.min(2, d.index),
      horizonPanoUrl: d.sky.horizonPanoUrl ?? null,
    },
    clouds: { ...d.clouds, panoUrl: d.clouds.panoUrl ?? null },
    water: {
      ...d.water,
      foam: d.water.foam || {
        threshold: 0.18,
        plumeTint: [0.09, 0.5, 0.6],
        plumeMix: 0.68,
        darkTint: [0.48, 0.66, 0.78],
        litTint: [0.98, 1.01, 1.03],
        laceTint: [0.7, 0.89, 0.96],
      },
      landWater: {
        mode: lw.mode,
        river: lw.river || null,
        lut: lw.lut ? { ...LAND_WATER_LUT_SPEC, ...lw.lut } : null,
        landDeep: lw.landDeep || [0.06, 0.2, 0.07],
        landMid: lw.landMid || [0.2, 0.4, 0.11],
        landBank: lw.landBank || [0.26, 0.46, 0.14],
        landSoil: lw.landSoil || [0.18, 0.14, 0.08],
      },
    },
    backdrop: {
      stripIndex: d.backdrop?.stripIndex ?? Math.min(2, d.index),
      panoUrl: d.backdrop?.panoUrl ?? d.sky.horizonPanoUrl ?? null,
      vistaRingIndex: d.backdrop?.vistaRingIndex ?? Math.min(2, d.index),
    },
    parallax: d.parallax || { enabled: false, sector: 0 },
    gi: d.gi || { skyGain: 1, groundGain: 1, sunGain: 1, bounceGain: 1 },
    surfacePalette: d.surfacePalette || {},
  };
}

/** Validates and normalizes a JSON-First Biome Definition v1 object. */
export function validateBiomeDefinition(raw) {
  if (!isObj(raw)) return { ok: false, value: null, errors: ['biome_not_object'] };
  const d = /** @type {Record<string, any>} */ (raw);
  const errs = [];
  checkHeaderAndLighting(d, errs);
  checkSkyAndClouds(d, errs);
  checkWaterAndPalette(d, errs);
  if (errs.length) return { ok: false, value: null, errors: errs };
  return { ok: true, errors: [], value: normalizeValidatedBiome(d) };
}
