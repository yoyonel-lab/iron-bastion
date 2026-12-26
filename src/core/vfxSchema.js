// @ts-check
/**
 * JSON-First FX & Post-FX Schema v1 (SSOT) — dev/CI only (`0 B` in production `dist/`).
 * @module core/vfxSchema
 */

export const VFX_SCHEMA_VERSION = 1;
export const POSTFX_PROFILE_KEY_RE = /^[a-z][a-z0-9_-]{1,31}$/;
export const ENERGY_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{1,31}$/;
export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const PYRO_PALETTE_KEYS = Object.freeze(['kerosene', 'nova_cyan', 'boss_crimson']);
export const SANDBOX_EFFECT_KEYS = Object.freeze([
  'fireball',
  'blast_wave',
  'roll_warp',
  'boss_beam',
  'water_splash',
]);
export const FXAA_MODES = Object.freeze(['off', 'on', 'edge', 'split']);
export const VFX_LIMITS = Object.freeze({
  maxProfiles: 16,
  maxEnergyKeys: 48,
  maxHdrChannel: 12.0,
  minTimeScale: 0.1,
  maxTimeScale: 1.0,
});

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isFin = (v) => typeof v === 'number' && Number.isFinite(v);
const isRgb = (v, max = 2.0) =>
  Array.isArray(v) && v.length === 3 && v.every((c) => isFin(c) && c >= 0 && c <= max);

const chk = (obj, pfx, spec, errs) => {
  if (!isObj(obj)) return void errs.push(pfx);
  for (const entry of spec.split(' ')) {
    const [k, t, a, b] = entry.split(':');
    const v = obj[k];
    const ok = t === 'c' ? isRgb(v, a ? +a : 2.0) : isFin(v) && v >= +a && v <= +b;
    if (!ok) errs.push(`${pfx}.${k}`);
  }
};

/** Validates a single Post-FX profile object against schema bounds. */
export function validatePostfxProfile(raw, pfx = 'profile') {
  const errs = [];
  if (!isObj(raw)) return { ok: false, errors: [pfx], value: null };
  if (typeof raw.label !== 'string' || !raw.label.trim() || raw.label.length > 48) errs.push(`${pfx}.label`);
  if (!isFin(raw.exposure) || raw.exposure < 0.2 || raw.exposure > 3.0) errs.push(`${pfx}.exposure`);
  chk(
    raw.bloom,
    `${pfx}.bloom`,
    'kawaseGain:n:0:4 kawaseThreshold:n:0.1:4 kawaseWideWeight:n:0:3 fastBloomMul:n:0:6 unrealRadius:n:0:2 unrealThreshold:n:0.1:4',
    errs
  );
  chk(raw.grading, `${pfx}.grading`, 'coolTint:c:2 warmTint:c:2 contrast:n:0:1 desaturate:n:0:1', errs);
  chk(raw.lens, `${pfx}.lens`, 'vignette:n:0:1 ca:n:0:0.02 grain:n:0:0.25', errs);
  chk(raw.sunFlare, `${pfx}.sunFlare`, 'oceanTint:c:2 canyonTint:c:2 amazonTint:c:2 intensity:n:0:3', errs);
  chk(raw.warps, `${pfx}.warps`, 'rollStrength:n:0:3 rcsStrength:n:0:3 blastWaveStrength:n:0:3', errs);
  return errs.length ? { ok: false, errors: errs, value: null } : { ok: true, errors: [], value: raw };
}

/** Validates a `postfx_profiles.json` file payload. */
export function validatePostfxProfilesFile(raw) {
  if (!isObj(raw)) return { ok: false, errors: ['root_not_object'], value: null };
  const errs = [];
  if (raw.schemaVersion !== VFX_SCHEMA_VERSION) errs.push('schemaVersion');
  if (!isObj(raw.profiles)) return { ok: false, errors: [...errs, 'profiles'], value: null };
  const keys = Object.keys(raw.profiles);
  if (!keys.length || keys.length > VFX_LIMITS.maxProfiles) errs.push('profiles.count');
  if (!raw.profiles.canonical) errs.push('profiles.canonical_missing');
  if (typeof raw.defaultProfile !== 'string' || !raw.profiles[raw.defaultProfile]) errs.push('defaultProfile');
  for (const k of keys) {
    if (FORBIDDEN_KEYS.has(k) || !POSTFX_PROFILE_KEY_RE.test(k)) errs.push(`profiles.${k}.key`);
    else {
      const r = validatePostfxProfile(raw.profiles[k], `profiles.${k}`);
      if (!r.ok) errs.push(...r.errors);
    }
  }
  return errs.length ? { ok: false, errors: errs, value: null } : { ok: true, errors: [], value: raw };
}

export const VFX_WATER_SPEC_STR =
  'maxWakeAltitudeM:n:1:25 peakWakeAltitudeM:n:0.2:10 minWakeIntensity:n:0.001:0.2 scrollResetDeltaM:n:10:200 splashColLifeBase:n:0.1:3 splashRingLifeBase:n:0.2:4 sprayGravity:n:2:60 mistAlphaMax:n:0.05:1';

function validateCatalogPyroAndWater(raw, errs) {
  chk(raw.pyro, 'pyro', 'octagonRadius:n:0.5:2 smokeBrightness:n:0.05:0.95 smokeOpacity:n:0.25:1.4', errs);
  if (!isObj(raw.pyro?.palettes)) errs.push('pyro.palettes');
  else {
    for (const pk of PYRO_PALETTE_KEYS) {
      chk(
        raw.pyro.palettes[pk],
        `pyro.palettes.${pk}`,
        `core:c:${VFX_LIMITS.maxHdrChannel} shock:c:${VFX_LIMITS.maxHdrChannel} lightRgb:c:${VFX_LIMITS.maxHdrChannel}`,
        errs
      );
    }
  }
  chk(raw.water, 'water', VFX_WATER_SPEC_STR, errs);
  if (isObj(raw.water) && raw.water.peakWakeAltitudeM >= raw.water.maxWakeAltitudeM) {
    errs.push('water.peakWakeAltitudeM');
  }
}

function validateCatalogEnergy(raw, errs) {
  if (!isObj(raw.factionEnergy)) return void errs.push('factionEnergy');
  const eKeys = Object.keys(raw.factionEnergy);
  if (!eKeys.length || eKeys.length > VFX_LIMITS.maxEnergyKeys) errs.push('factionEnergy.count');
  for (const k of eKeys) {
    if (
      FORBIDDEN_KEYS.has(k) ||
      !ENERGY_KEY_RE.test(k) ||
      !isRgb(raw.factionEnergy[k], VFX_LIMITS.maxHdrChannel)
    ) {
      errs.push(`factionEnergy.${k}`);
    }
  }
}

function validateCatalogTriggers(raw, errs) {
  if (!isObj(raw.sandboxTriggers)) return void errs.push('sandboxTriggers');
  for (const sk of SANDBOX_EFFECT_KEYS) {
    const tr = raw.sandboxTriggers[sk];
    if (!isObj(tr) || typeof tr.label !== 'string' || !tr.label.trim()) errs.push(`sandboxTriggers.${sk}`);
    else
      chk(tr, `sandboxTriggers.${sk}`, 'defaultScale:n:0.25:6 defaultPalette:n:0:2 defaultDuration:n:0.2:6', errs);
  }
}

/** Validates a `vfx_catalog.json` file payload. */
export function validateVfxCatalogFile(raw) {
  if (!isObj(raw)) return { ok: false, errors: ['root_not_object'], value: null };
  const errs = [];
  if (raw.schemaVersion !== VFX_SCHEMA_VERSION) errs.push('schemaVersion');
  validateCatalogEnergy(raw, errs);
  validateCatalogPyroAndWater(raw, errs);
  validateCatalogTriggers(raw, errs);
  return errs.length ? { ok: false, errors: errs, value: null } : { ok: true, errors: [], value: raw };
}
