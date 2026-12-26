// @ts-check
/**
 * Dev-only Studio WebSocket `biome.patch` validator (`0 B` in production `dist/`).
 * Imported exclusively by `scripts/studio_bridge.mjs` and `src/app/studioLiveBridge.js`.
 * @module core/studioBiomePatch
 */
import {
  BIOME_KEY_RE,
  BIOME_LIMITS,
  LAND_WATER_LUT_SPEC,
  resolveBiomeKey,
  validateBiomeDefinition,
} from './biomeSchema.js';
import { getBiomeSpec, bumpBiomeRegistryVersion } from './biomeRegistry.js';

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isFin = (v) => typeof v === 'number' && Number.isFinite(v);
const isHex = (v) => Number.isInteger(v) && v >= 0 && v <= 0xffffff;
const isRgb = (v, m = 2.5) => Array.isArray(v) && v.length === 3 && v.every((c) => isFin(c) && c >= 0 && c <= m);
const isVec3 = (v) => {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(isFin)) return false;
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 0.05 && l < 100;
};
const isUrl = (u) =>
  typeof u === 'string' &&
  u.length > 0 &&
  u.length <= 256 &&
  !u.includes('..') &&
  !u.includes('\\') &&
  /^(?:assets\/|\/live-assets\/)[a-zA-Z0-9._/-]+$/.test(u);

const okVal = (v, kind, a, b) =>
  kind === 'h'
    ? isHex(v)
    : kind === 'c'
      ? isRgb(v, a ?? 2.5)
      : kind === 'n'
        ? isFin(v) && v >= a && v <= b
        : kind === 'v'
          ? v === null || isVec3(v)
          : v === null || isUrl(v);

const parseSpec = (s) =>
  s
    .trim()
    .split(/\s+/)
    .map((e) => {
      const p = e.split(':');
      return [p[0], p[1], p[2] !== undefined ? +p[2] : undefined, p[3] !== undefined ? +p[3] : undefined];
    });

const PATCH_S = {
  lighting: parseSpec(
    'fog:h sun:h hemiSky:h hemiGround:h pmremGround:h sunIntensity:n:0:12 hemiIntensity:n:0:6 fogNear:n:1:600 fogFar:n:5:1200 sunDir:v'
  ),
  sky: parseSpec(
    'zenith:c mid:c horizon:c nadir:c sunTint:c coronaTint:c mieColor:c mieG:n:0:0.99 mieScale:n:0:4 mieHaloScale:n:0:4 horizonPanoUrl:u'
  ),
  clouds: parseSpec(
    'procLow:c procHigh:c panoShadow:c panoMid:c panoLit:c panoSilver:c panoHorizon:c cirrusTint:c cirrusAlpha:n:0:1.5 shadowAltitude:n:10:500 panoUrl:u'
  ),
  water: parseSpec(
    'baseColor:h mistColor:h riverTint:c swellCrestTint:c sparkleTint:c sssTint:c reflTint:c riverMix:n:0:1 normalAmp:n:0:2 swellActive:n:0:1 swellHeight:n:0:2 swellFoam:n:0:2 swellSlopeMul:n:0:4 sssScale:n:0:2 mistDensity:n:0:1'
  ),
};

function validateSectionPatch(sec, sp, val) {
  if (!isObj(val)) return { ok: false, value: null, error: `invalid_${sec}_patch` };
  const dst = {};
  for (const [k, kind, a, b] of sp) {
    if (val[k] === undefined) continue;
    const v = val[k];
    if (!okVal(v, kind, a, b)) return { ok: false, value: null, error: `invalid_${sec}_${k}` };
    dst[k] = Array.isArray(v) ? [...v] : v;
  }
  return { ok: true, value: dst, error: null };
}

const FORBIDDEN_PALETTE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function validateLutPatch(u) {
  if (
    !isObj(u) ||
    !Number.isInteger(u.width) ||
    !Number.isInteger(u.height) ||
    typeof u.dataBase64 !== 'string' ||
    u.width < 8 ||
    u.height < 8 ||
    u.width > LAND_WATER_LUT_SPEC.maxWidth ||
    u.height > LAND_WATER_LUT_SPEC.maxHeight ||
    u.width * u.height > BIOME_LIMITS.maxLutBytes
  )
    return { ok: false, value: null, error: 'invalid_water_landWaterLut' };
  const b64 = u.dataBase64;
  if (!b64.length || b64.length % 4 !== 0 || !BASE64_RE.test(b64))
    return { ok: false, value: null, error: 'invalid_water_landWaterLut_base64' };
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const decodedLen = (b64.length * 3) / 4 - pad;
  if (decodedLen < u.width * u.height || decodedLen > BIOME_LIMITS.maxLutBytes)
    return { ok: false, value: null, error: 'invalid_water_landWaterLut_size' };
  const minX = isFin(u.minX) ? u.minX : LAND_WATER_LUT_SPEC.minX;
  const maxX = isFin(u.maxX) ? u.maxX : LAND_WATER_LUT_SPEC.maxX;
  const minZ = isFin(u.minZ) ? u.minZ : LAND_WATER_LUT_SPEC.minZ;
  const spanZ = isFin(u.spanZ) ? u.spanZ : LAND_WATER_LUT_SPEC.spanZ;
  if (maxX <= minX || spanZ <= 1) return { ok: false, value: null, error: 'invalid_water_landWaterLut_bounds' };
  return {
    ok: true,
    error: null,
    value: { width: u.width, height: u.height, minX, maxX, minZ, spanZ, dataBase64: b64 },
  };
}

function validateSurfacePalettePatch(raw) {
  if (!isObj(raw) || Object.keys(raw).length > BIOME_LIMITS.maxSurfaceOverrides)
    return { ok: false, value: null, error: 'invalid_surfacePalette' };
  const sp = {};
  for (const [k, v] of Object.entries(raw)) {
    if (FORBIDDEN_PALETTE_KEYS.has(k) || !/^[a-zA-Z0-9_]{1,40}$/.test(k) || !isHex(v))
      return { ok: false, value: null, error: `invalid_surfacePalette_${k}` };
    sp[k] = v;
  }
  return { ok: true, value: sp, error: null };
}

function validatePatchSections(patch) {
  const out = {};
  for (const [sec, sp] of Object.entries(PATCH_S)) {
    if (patch[sec] === undefined) continue;
    const res = validateSectionPatch(sec, sp, patch[sec]);
    if (!res.ok) return res;
    out[sec] = res.value;
  }
  if (patch.water?.landWaterLut !== undefined) {
    const lutRes = validateLutPatch(patch.water.landWaterLut);
    if (!lutRes.ok) return lutRes;
    out.water = { ...(out.water || {}), landWaterLut: lutRes.value };
  }
  if (patch.surfacePalette !== undefined) {
    const spRes = validateSurfacePalettePatch(patch.surfacePalette);
    if (!spRes.ok) return spRes;
    out.surfacePalette = spRes.value;
  }
  return Object.keys(out).length
    ? { ok: true, value: out, error: null }
    : { ok: false, value: null, error: 'empty_biome_patch' };
}

function validateDisplayPatch(raw) {
  if (!isObj(raw)) return { ok: false, value: null, error: 'invalid_display_patch' };
  const out = {};
  if (raw.cloudMode !== undefined) {
    if (!Number.isInteger(raw.cloudMode) || raw.cloudMode < 0 || raw.cloudMode > 2)
      return { ok: false, value: null, error: 'invalid_display_cloudMode' };
    out.cloudMode = raw.cloudMode;
  }
  if (raw.shadowMode !== undefined) {
    if (!Number.isInteger(raw.shadowMode) || raw.shadowMode < 0 || raw.shadowMode > 2)
      return { ok: false, value: null, error: 'invalid_display_shadowMode' };
    out.shadowMode = raw.shadowMode;
  }
  if (raw.shadowStrength !== undefined) {
    if (!isFin(raw.shadowStrength) || raw.shadowStrength < 0 || raw.shadowStrength > 1)
      return { ok: false, value: null, error: 'invalid_display_shadowStrength' };
    out.shadowStrength = raw.shadowStrength;
  }
  return Object.keys(out).length
    ? { ok: true, value: out, error: null }
    : { ok: false, value: null, error: 'empty_display_patch' };
}

function parseOptionalDisplay(raw) {
  return raw === undefined ? { ok: true, value: null, error: null } : validateDisplayPatch(raw);
}

/** Validates a `biome.patch` WebSocket payload (replace, reset, display, or partial live patch). */
export function validateBiomePatchPayload(payload) {
  if (!isObj(payload)) return { ok: false, value: null, error: 'biome_patch_not_object' };
  const p = /** @type {Record<string, any>} */ (payload);
  const syncSector =
    Number.isInteger(p.syncSector) && p.syncSector >= 1 && p.syncSector <= 3 ? p.syncSector : null;
  const biomeKey = resolveBiomeKey(p.biomeKey ?? p.biome ?? p.key ?? 'ocean');
  if (p.reset === true) return { ok: true, value: { biomeKey, mode: 'reset', syncSector }, error: null };
  if (!BIOME_KEY_RE.test(biomeKey)) return { ok: false, value: null, error: 'invalid_biome_key' };
  const dRes = parseOptionalDisplay(p.display);
  if (!dRes.ok) return dRes;
  if (p.biomeSpec) {
    const full = validateBiomeDefinition(p.biomeSpec);
    return full.ok
      ? {
          ok: true,
          value: {
            biomeKey: full.value.key,
            mode: 'replace',
            biomeSpec: full.value,
            syncSector,
            display: dRes.value,
          },
          error: null,
        }
      : { ok: false, value: null, error: `invalid_biome_spec:${full.errors.slice(0, 3).join(',')}` };
  }
  if (dRes.value && p.patch === undefined)
    return { ok: true, value: { biomeKey, mode: 'display', display: dRes.value, syncSector }, error: null };
  const patch = isObj(p.patch) ? p.patch : null;
  if (!patch || !Object.keys(patch).length || Object.keys(patch).length > BIOME_LIMITS.maxPatchKeys)
    return { ok: false, value: null, error: 'invalid_patch_size' };
  const secRes = validatePatchSections(patch);
  if (!secRes.ok) return secRes;
  return {
    ok: true,
    value: {
      biomeKey,
      mode: 'patch',
      patch: secRes.value,
      reBakePmrem: Boolean(p.reBakePmrem),
      syncSector,
      display: dRes.value,
    },
    error: null,
  };
}

const copyRgb = (dst, src) => {
  if (Array.isArray(dst) && Array.isArray(src)) ((dst[0] = src[0]), (dst[1] = src[1]), (dst[2] = src[2]));
};

function applySkyPatch(sky, sp) {
  for (const k of ['zenith', 'mid', 'horizon', 'mieColor'])
    if (sp[k]) (copyRgb(sky.pano[k], sp[k]), copyRgb(sky.proc[k], sp[k]));
  for (const k of ['mieG', 'mieScale', 'mieHaloScale']) if (sp[k] !== undefined) sky.pano[k] = sky.proc[k] = sp[k];
  for (const k of ['nadir', 'sunTint', 'coronaTint']) if (sp[k]) copyRgb(sky[k], sp[k]);
  if (sp.horizonPanoUrl !== undefined) sky.horizonPanoUrl = sp.horizonPanoUrl;
}

function applyWaterPatch(water, wp) {
  for (const [k, v] of Object.entries(wp)) {
    if (k === 'mistDensity') water.mist.density = v;
    else if (k === 'mistColor') water.mist.color = v;
    else if (k === 'landWaterLut') ((water.landWater.mode = 'lut'), (water.landWater.lut = { ...v }));
    else if (Array.isArray(v)) copyRgb(water[k], v);
    else if (k !== 'swellHeight' && k !== 'swellFoam') water[k] = v;
  }
}

function applyCloudsPatch(clouds, cp) {
  for (const [k, v] of Object.entries(cp))
    if (Array.isArray(v)) copyRgb(clouds[k], v);
    else clouds[k] = v;
}

/** Applies a validated partial biome patch in-place (dev-only Studio live-sync) and bumps registry version. */
export function applyBiomePatchToRegistry(biomeKey, patch) {
  const t = getBiomeSpec(biomeKey);
  if (!t || !patch) return null;
  if (patch.lighting) {
    Object.assign(t.lighting, patch.lighting);
    if (patch.lighting.sunDir !== undefined)
      t.lighting.sunDir = patch.lighting.sunDir ? patch.lighting.sunDir.slice() : null;
  }
  if (patch.sky) applySkyPatch(t.sky, patch.sky);
  if (patch.clouds) applyCloudsPatch(t.clouds, patch.clouds);
  if (patch.water) applyWaterPatch(t.water, patch.water);
  if (patch.surfacePalette) Object.assign(t.surfacePalette, patch.surfacePalette);
  bumpBiomeRegistryVersion();
  return t;
}
