// @ts-check
import { SETTINGS_STORAGE_KEY } from './storageKeys.js';

/**
 * `localStorage` persistence key for serialized user settings (`v6` schema).
 * @type {string}
 */
export const STORAGE_KEY = SETTINGS_STORAGE_KEY;

/** Minimum bloom strength threshold below which bloom/sun-flare treats bloom as inactive. */
const BLOOM_ACTIVE_EPSILON = 0.001;

const PRESET_COLS =
  'resScale dprCap msaa fxaa pomMode giMode giQuality staticShadowMode staticShadowStrength waterReflectionMode shipReflectionMode sunMode cloudMode bloomStr bloomDiv grain ca ibl sfxReverbMix audioMaxVoices'.split(
    ' '
  );
const PRESET_FIXED = {
  specularAA: true,
  aoMode: 2,
  aoIntensity: 1.0,
  giIntensity: 1.0,
  exposure: 1.0,
  fpsFloor: 60,
};
const mkPreset = (vals) =>
  Object.assign({}, PRESET_FIXED, Object.fromEntries(PRESET_COLS.map((k, i) => [k, vals[i]])));

/**
 * Quality preset definitions (`ULTRA`, `HIGH`, `BALANCED`, `PERFORMANCE`, `MOBILE`) specifying
 * resolution scale, DPR cap string, MSAA/FXAA, GI/AO/shadow/reflection/cloud tiers, post-FX, and audio limits.
 * @type {Record<import('./types.js').QualityPreset, Record<string, any>>}
 */
export const PRESETS = {
  ULTRA: mkPreset([125, '1.75', 4, false, 0, 2, 2, 2, 0.74, 2, 4, 2, 3, 0.28, 2, 0.048, 0.0012, 0.65, 0.22, 32]),
  HIGH: mkPreset([100, '1.35', 0, true, 0, 2, 1, 2, 0.72, 2, 3, 2, 2, 0.26, 4, 0.048, 0.0012, 0.62, 0.22, 32]),
  BALANCED: mkPreset([90, '1.25', 0, true, 0, 1, 1, 2, 0.72, 1, 2, 1, 2, 0.22, 8, 0.04, 0.001, 0.56, 0.22, 32]),
  PERFORMANCE: mkPreset([
    75,
    '1.0',
    0,
    true,
    0,
    1,
    1,
    1,
    0.68,
    0,
    1,
    1,
    1,
    0.16,
    4,
    0.025,
    0.0006,
    0.45,
    0.18,
    24,
  ]),
  MOBILE: mkPreset([65, '1.0', 0, false, 0, 1, 1, 1, 0.68, 0, 1, 1, 1, 0.16, 8, 0, 0, 0.45, 0, 16]),
};

/**
 * Monotonic UI theme schema version governing automatic HUD migrations in `loadSettings`.
 * @type {number}
 */
export const UI_THEME_VERSION = 3;

/**
 * Allowed FPS cap values (`0` = uncapped native display refresh, `60`, `90`, `120` FPS).
 * @type {readonly number[]}
 */
export const FPS_CAP_OPTIONS = Object.freeze([0, 60, 90, 120]);

/**
 * Parses and validates an FPS cap setting against `FPS_CAP_OPTIONS`, falling back to `0` (uncapped).
 * @param {unknown} raw Raw numeric or string FPS cap value.
 * @returns {number} Validated cap (`0`, `60`, `90`, or `120`).
 */
export const sanitizeFpsCap = (raw) => {
  const n = Number.parseInt(/** @type {string} */ (raw), 10);
  return FPS_CAP_OPTIONS.includes(n) ? n : 0;
};

/**
 * Allowed HUD interface scale multipliers (`0.9`, `1.0`, `1.1`).
 * @type {readonly number[]}
 */
export const UI_SCALE_OPTIONS = Object.freeze([0.9, 1.0, 1.1]);

/**
 * Parses and snaps a UI scale multiplier to the closest `UI_SCALE_OPTIONS` value within `±0.01`,
 * defaulting to `1.0`.
 * @param {unknown} raw Raw numeric or string UI scale multiplier.
 * @returns {number} Snapped scale multiplier (`0.9`, `1.0`, or `1.1`).
 */
export const sanitizeUiScale = (raw) => {
  const n = Number.parseFloat(/** @type {string} */ (raw));
  return Number.isFinite(n) ? (UI_SCALE_OPTIONS.find((v) => Math.abs(v - n) < 0.01) ?? 1.0) : 1.0;
};

/**
 * Default gamepad deadzone, sensitivity, and stick response-curve exponent values.
 */
export const CONTROL_TUNING_DEFAULTS = Object.freeze({
  gamepadStickDeadzone: 0.18,
  gamepadTriggerDeadzone: 0.08,
  gamepadSensitivity: 1.0,
  gamepadCurve: 1.25,
});

/**
 * HUD surface opacity and backdrop-blur presets (`MINIMAL`, `GLASS`, `SOLID`).
 */
export const UI_THEME_PRESETS = Object.freeze({
  MINIMAL: { hudBgOpacity: 0.15, uiModalOpacity: 0.68, replayBgOpacity: 0.2, uiBlur: false },
  GLASS: { hudBgOpacity: 0.25, uiModalOpacity: 0.78, replayBgOpacity: 0.25, uiBlur: true },
  SOLID: { hudBgOpacity: 0.9, uiModalOpacity: 0.96, replayBgOpacity: 0.75, uiBlur: true },
});

/**
 * Derives normalized 2-decimal CSS alpha strings (`bg`, `btn`, `popover`) for the replay transport bar
 * from `opacity` (clamped to `[0, 0.95]`, default `0.25`).
 * @param {unknown} opacity Base replay background opacity `[0, 0.95]`.
 * @returns {{ bg: string, btn: string, popover: string }} CSS alpha strings formatted to 2 decimal places.
 */
export function deriveReplaySurfaceAlphas(opacity) {
  const bg = Math.max(0, Math.min(0.95, Number.isFinite(Number(opacity)) ? Number(opacity) : 0.25));
  return {
    bg: bg.toFixed(2),
    btn: Math.min(0.86, Math.max(0.14, bg * 1.15)).toFixed(2),
    popover: Math.min(0.92, Math.max(0.54, bg + 0.34)).toFixed(2),
  };
}

/**
 * Resolves the sun/flare rendering quality tier (`0`..`2`) from `s.sunMode`, preset default,
 * or a `CUSTOM` bloom heuristic (`bloomDiv <= 4 && bloomStr > 0.001` -> `2`, else `1`).
 * @param {Record<string, any> | null | undefined} s Settings object.
 * @returns {number} Clamped sun mode integer in `[0, 2]`.
 */
export function resolveSunMode(s) {
  if (!s) return PRESETS.HIGH.sunMode;
  const raw = Number.parseInt(s.sunMode, 10);
  if (Number.isFinite(raw)) return Math.max(0, Math.min(2, raw));
  if (PRESETS[s.preset]?.sunMode !== undefined) return PRESETS[s.preset].sunMode;
  if (s.preset === 'CUSTOM')
    return (Number.parseInt(s.bloomDiv, 10) || 2) <= 4 && (s.bloomStr || 0) > BLOOM_ACTIVE_EPSILON ? 2 : 1;
  return PRESETS.HIGH.sunMode;
}

/**
 * Resolves the active bloom post-processing pipeline (`'off'`, `'fast'`, `'kawase'`, or `'unreal'`)
 * from bloom strength, explicit `settings.bloomMode`, `bloomDiv >= 8`, GPU policy, or coarse-pointer fallback.
 * @param {Record<string, any> | null | undefined} settings User settings object.
 * @param {Window & typeof globalThis} [win=globalThis.window] Browser window for coarse-pointer fallback check.
 * @param {import('./types.js').GpuProfile | null} [gpuProfile=null] Detected hardware GPU profile.
 * @returns {'off' | 'fast' | 'kawase' | 'unreal'} Resolved bloom pipeline identifier.
 */
export function resolveBloomMode(settings, win = globalThis.window, gpuProfile = null) {
  if (!settings || (settings.bloomStr ?? 0) <= BLOOM_ACTIVE_EPSILON) return 'off';
  if (['unreal', 'kawase', 'fast', 'off'].includes(settings.bloomMode)) return settings.bloomMode;
  if ((Number.parseInt(settings.bloomDiv, 10) || 2) >= 8) return 'fast';
  const policy = gpuProfile?.policy?.bloomPolicy;
  if (policy === 'fast' || policy === 'unreal') return policy;
  if (policy === 'kawase-non-ultra') return settings.preset === 'ULTRA' ? 'unreal' : 'kawase';
  const coarse = Boolean(win?.matchMedia?.('(pointer: coarse)')?.matches);
  return coarse && settings.preset !== 'ULTRA' ? 'kawase' : 'unreal';
}

/**
 * Returns `true` when `resolveBloomMode(s, win)` resolves to the 0-RT `'fast'` bloom pipeline.
 * @param {Record<string, any> | null | undefined} s User settings object.
 * @param {Window & typeof globalThis} [win=globalThis.window] Browser window for coarse-pointer fallback.
 * @returns {boolean} True when fast 0-RT bloom is active.
 */
export const shouldUseFastBloom = (s, win = globalThis.window) => resolveBloomMode(s, win) === 'fast';
