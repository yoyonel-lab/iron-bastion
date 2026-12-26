// @ts-check
/**
 * Dev-only Studio WebSocket FX/Post-FX validators (`0 B` in production `dist/`).
 * Imported exclusively by `scripts/studio_bridge.mjs` and `src/app/studioLiveBridge.js`.
 * @module core/studioVfxPatch
 */
import {
  ENERGY_KEY_RE,
  FORBIDDEN_KEYS,
  FXAA_MODES,
  POSTFX_PROFILE_KEY_RE,
  PYRO_PALETTE_KEYS,
  SANDBOX_EFFECT_KEYS,
  VFX_LIMITS,
} from './vfxSchema.js';

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isFin = (v) => typeof v === 'number' && Number.isFinite(v);
const isRgb = (v, m = 2.0) => Array.isArray(v) && v.length === 3 && v.every((c) => isFin(c) && c >= 0 && c <= m);

const parseSpec = (s) =>
  s
    .trim()
    .split(/\s+/)
    .map((e) => {
      const [k, kind, a, b] = e.split(':');
      return [k, kind, a !== undefined ? +a : undefined, b !== undefined ? +b : undefined];
    });

const POSTFX_SECTIONS = {
  bloom: parseSpec(
    'kawaseGain:n:0:4 kawaseThreshold:n:0.1:4 kawaseWideWeight:n:0:3 fastBloomMul:n:0:6 unrealRadius:n:0:2 unrealThreshold:n:0.1:4'
  ),
  grading: parseSpec('coolTint:c:2 warmTint:c:2 contrast:n:0:1 desaturate:n:0:1'),
  lens: parseSpec('vignette:n:0:1 ca:n:0:0.02 grain:n:0:0.25'),
  sunFlare: parseSpec('oceanTint:c:2 canyonTint:c:2 amazonTint:c:2 intensity:n:0:3'),
  warps: parseSpec('rollStrength:n:0:3 rcsStrength:n:0:3 blastWaveStrength:n:0:3'),
};

const WATER_SPEC = parseSpec(
  'maxWakeAltitudeM:n:1:25 peakWakeAltitudeM:n:0.2:10 minWakeIntensity:n:0.001:0.2 splashColLifeBase:n:0.1:2.5 splashRingLifeBase:n:0.2:3 sprayGravity:n:2:60 mistAlphaMax:n:0.05:1'
);

const PYRO_SPEC = parseSpec('smokeBrightness:n:0.05:0.95 smokeOpacity:n:0.25:1.4');

function parseSection(raw, spec, prefix) {
  if (!isObj(raw)) return { ok: false, error: `invalid_${prefix}`, value: null };
  const out = {};
  for (const [k, kind, a, b] of spec) {
    if (raw[k] === undefined) continue;
    const v = raw[k];
    const ok = kind === 'c' ? isRgb(v, a ?? 2.0) : isFin(v) && v >= a && v <= b;
    if (!ok) return { ok: false, error: `invalid_${prefix}_${k}`, value: null };
    out[k] = Array.isArray(v) ? [v[0], v[1], v[2]] : v;
  }
  return { ok: true, error: null, value: out };
}

function validatePostfxPatch(raw) {
  if (!isObj(raw)) return { ok: false, error: 'invalid_postfx', value: null };
  const out = {};
  if (raw.exposure !== undefined) {
    if (!isFin(raw.exposure) || raw.exposure < 0.2 || raw.exposure > 3.0)
      return { ok: false, error: 'invalid_postfx_exposure', value: null };
    out.exposure = raw.exposure;
  }
  for (const [sec, spec] of Object.entries(POSTFX_SECTIONS)) {
    if (raw[sec] === undefined) continue;
    const r = parseSection(raw[sec], spec, `postfx_${sec}`);
    if (!r.ok) return r;
    if (Object.keys(r.value).length) out[sec] = r.value;
  }
  return { ok: true, error: null, value: out };
}

function validateFactionEnergyPatch(raw) {
  if (!isObj(raw)) return { ok: false, error: 'invalid_factionEnergy', value: null };
  const entries = Object.entries(raw);
  if (entries.length > VFX_LIMITS.maxEnergyKeys) return { ok: false, error: 'too_many_energy_keys', value: null };
  const out = {};
  for (const [k, v] of entries) {
    if (FORBIDDEN_KEYS.has(k) || !ENERGY_KEY_RE.test(k) || !isRgb(v, VFX_LIMITS.maxHdrChannel)) {
      return { ok: false, error: `invalid_energy_${k}`, value: null };
    }
    out[k] = [v[0], v[1], v[2]];
  }
  return { ok: true, error: null, value: out };
}

function validateSinglePyroPalette(pk, pv) {
  if (!PYRO_PALETTE_KEYS.includes(pk) || !isObj(pv))
    return { ok: false, error: `invalid_pyro_palette_${pk}`, value: null };
  const dst = {};
  for (const ch of ['core', 'shock', 'lightRgb']) {
    if (pv[ch] === undefined) continue;
    if (!isRgb(pv[ch], VFX_LIMITS.maxHdrChannel))
      return { ok: false, error: `invalid_pyro_${pk}_${ch}`, value: null };
    dst[ch] = [pv[ch][0], pv[ch][1], pv[ch][2]];
  }
  return { ok: true, error: null, value: dst };
}

function validatePyroPatch(raw) {
  const base = parseSection(raw, PYRO_SPEC, 'pyro');
  if (!base.ok || raw.palettes === undefined) return base;
  if (!isObj(raw.palettes)) return { ok: false, error: 'invalid_pyro_palettes', value: null };
  const pals = {};
  for (const [pk, pv] of Object.entries(raw.palettes)) {
    const r = validateSinglePyroPalette(pk, pv);
    if (!r.ok) return r;
    if (Object.keys(r.value).length) pals[pk] = r.value;
  }
  const out = base.value;
  if (Object.keys(pals).length) out.palettes = pals;
  return { ok: true, error: null, value: out };
}

/** @type {Array<[string, (v: any) => { ok: boolean, error: string | null, value: any }]>} */
const PATCH_SUB_VALIDATORS = [
  ['postfx', validatePostfxPatch],
  ['factionEnergy', validateFactionEnergyPatch],
  ['pyro', validatePyroPatch],
  ['water', (v) => parseSection(v, WATER_SPEC, 'water')],
];

/** Validates an incoming `fx.patch` WebSocket payload. */
export function validateFxPatchPayload(raw) {
  if (!isObj(raw)) return { ok: false, error: 'fx_patch_not_object', value: null };
  const out = {};
  if (raw.profile !== undefined && raw.profile !== '') {
    if (
      typeof raw.profile !== 'string' ||
      FORBIDDEN_KEYS.has(raw.profile) ||
      !POSTFX_PROFILE_KEY_RE.test(raw.profile)
    )
      return { ok: false, error: 'invalid_fx_profile', value: null };
    out.profile = raw.profile;
  }
  for (const [key, fn] of PATCH_SUB_VALIDATORS) {
    if (raw[key] === undefined) continue;
    const r = fn(raw[key]);
    if (!r.ok) return r;
    if (Object.keys(r.value).length) out[key] = r.value;
  }
  if (!Object.keys(out).length) return { ok: false, error: 'empty_fx_patch', value: null };
  return { ok: true, error: null, value: out };
}

const VALID_RESET_SCOPES = new Set(['all', 'postfx', 'factionEnergy', 'pyro', 'water', 'sandbox']);

/** Validates an incoming `fx.reset` WebSocket payload. */
export function validateFxResetPayload(raw) {
  if (raw == null) return { ok: true, error: null, value: { scope: 'all' } };
  if (!isObj(raw)) return { ok: false, error: 'fx_reset_not_object', value: null };
  const scope = raw.scope === undefined ? 'all' : String(raw.scope);
  if (!VALID_RESET_SCOPES.has(scope)) return { ok: false, error: 'invalid_fx_reset_scope', value: null };
  return { ok: true, error: null, value: { scope } };
}

/** Validates an incoming `fx.trigger` WebSocket payload. */
export function validateFxTriggerPayload(raw) {
  if (!isObj(raw)) return { ok: false, error: 'fx_trigger_not_object', value: null };
  const effect = typeof raw.effect === 'string' ? raw.effect.trim() : '';
  if (!SANDBOX_EFFECT_KEYS.includes(effect)) return { ok: false, error: 'invalid_fx_effect', value: null };
  const scale = raw.scale === undefined ? undefined : Number(raw.scale);
  if (scale !== undefined && (!isFin(scale) || scale < 0.25 || scale > 6.0))
    return { ok: false, error: 'invalid_fx_scale', value: null };
  const palette = raw.palette === undefined ? undefined : Number(raw.palette);
  if (palette !== undefined && (!Number.isInteger(palette) || palette < 0 || palette > 2))
    return { ok: false, error: 'invalid_fx_palette', value: null };
  const duration = raw.duration === undefined ? undefined : Number(raw.duration);
  if (duration !== undefined && (!isFin(duration) || duration < 0.2 || duration > 6.0))
    return { ok: false, error: 'invalid_fx_duration', value: null };
  return {
    ok: true,
    error: null,
    value: {
      effect,
      ...(scale !== undefined ? { scale } : {}),
      ...(palette !== undefined ? { palette } : {}),
      ...(duration !== undefined ? { duration } : {}),
    },
  };
}

/** Validates an incoming `fx.timeScale` WebSocket payload (`0.1..1.0`). */
export function validateFxTimeScalePayload(raw) {
  if (!isObj(raw)) return { ok: false, error: 'fx_timescale_not_object', value: null };
  const ts = raw.timeScale;
  if (!isFin(ts) || ts < VFX_LIMITS.minTimeScale || ts > VFX_LIMITS.maxTimeScale)
    return { ok: false, error: 'invalid_fx_timescale', value: null };
  return { ok: true, error: null, value: { timeScale: Math.round(ts * 1000) / 1000 } };
}

/** Validates an incoming `fx.fxaaSplit` WebSocket payload. */
export function validateFxFxaaSplitPayload(raw) {
  if (!isObj(raw)) return { ok: false, error: 'fx_fxaa_not_object', value: null };
  if (raw.mode !== undefined) {
    const mode = String(raw.mode).trim().toLowerCase();
    if (!FXAA_MODES.includes(mode)) return { ok: false, error: 'invalid_fxaa_mode', value: null };
    return { ok: true, error: null, value: { mode, enabled: mode === 'split' } };
  }
  if (typeof raw.enabled !== 'boolean') return { ok: false, error: 'invalid_fxaa_enabled', value: null };
  return { ok: true, error: null, value: { enabled: raw.enabled, mode: raw.enabled ? 'split' : 'on' } };
}
