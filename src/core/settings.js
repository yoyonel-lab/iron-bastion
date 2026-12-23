// @ts-check
import { isCoarsePointer } from './device.js';
import { ARWING_LIVERIES, ARWING_FINISHES, normalizeHexColor } from './arwingLiveries.js';
import { OCEAN_CLOUD_SHADOW_SPEC, resolveCloudMode, resolveWaterShadowStrength } from './cloudBudgets.js';
import { DEFAULT_KEY_BINDINGS, isBindableKeyCode, sanitizeKeyBindings, blurActiveControl } from './keyBindings.js';
import {
  STORAGE_KEY,
  PRESETS,
  UI_THEME_VERSION,
  FPS_CAP_OPTIONS,
  sanitizeFpsCap,
  UI_SCALE_OPTIONS,
  sanitizeUiScale,
  CONTROL_TUNING_DEFAULTS,
  UI_THEME_PRESETS,
  deriveReplaySurfaceAlphas,
  resolveSunMode,
  resolveBloomMode,
  shouldUseFastBloom,
} from './settingsSpecs.js';

export {
  DEFAULT_KEY_BINDINGS,
  isBindableKeyCode,
  sanitizeKeyBindings,
  blurActiveControl,
  STORAGE_KEY,
  PRESETS,
  UI_THEME_VERSION,
  FPS_CAP_OPTIONS,
  sanitizeFpsCap,
  UI_SCALE_OPTIONS,
  sanitizeUiScale,
  CONTROL_TUNING_DEFAULTS,
  UI_THEME_PRESETS,
  deriveReplaySurfaceAlphas,
  resolveSunMode,
  resolveBloomMode,
  shouldUseFastBloom,
};

/**
 * Baseline default settings object merging `PRESETS.HIGH`, `UI_THEME_PRESETS.GLASS`,
 * `ARWING_LIVERIES.CORNERIA` (with UI `label` stripped), audio, touch, and control tuning defaults.
 * @type {Record<string, any>}
 */
export const defaultSettings = Object.assign(
  { preset: 'HIGH' },
  PRESETS.HIGH,
  UI_THEME_PRESETS.GLASS,
  ARWING_LIVERIES.CORNERIA,
  {
    smokeBrightness: 0.4,
    smokeOpacity: 1.0,
    waterSwellHeight: 1.0,
    waterSwellSpeed: 1.0,
    waterSwellFoam: 1.0,
    waterShadowStrength: OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault,
  },
  {
    volMaster: 0.8,
    volSfx: 0.85,
    volBgm: 0.65,
    volComms: 0.9,
    sfxSubGain: 0.95,
    sfxReverbMix: 0.22,
    sfxDelayMix: 0.14,
    audioSpatial: true,
    audioDucking: true,
    bgmOrchestral: true,
    audioMaxVoices: 32,
  },
  {
    touchScale: 1.0,
    touchOpacity: 0.75,
    touchLeftHanded: false,
    haptics: true,
    autoFire: true,
    ...CONTROL_TUNING_DEFAULTS,
    keyBindings: { ...DEFAULT_KEY_BINDINGS },
    hudStyle: 'GLASS',
    uiThemeVersion: UI_THEME_VERSION,
    shipLivery: 'CORNERIA',
    showFps: true,
    fpsCap: 0,
    reduceMotion: false,
    uiScale: 1.0,
    telemetry: true,
    replayCloud: true,
  }
);
delete defaultSettings.label;

const clampInt = (raw, lo, hi, fb) => {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
};
const clampNum = (raw, lo, hi, fb) => {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
};

function sanitizeAllSettings(s) {
  const pa = PRESETS[s.preset] || defaultSettings;
  Object.assign(s, {
    giMode: clampInt(s.giMode, 0, 2, defaultSettings.giMode),
    giQuality: clampInt(s.giQuality, 1, 2, defaultSettings.giQuality),
    giIntensity: clampNum(s.giIntensity, 0, 2.0, defaultSettings.giIntensity),
    sunMode: resolveSunMode(s),
    cloudMode: resolveCloudMode(s),
    waterShadowStrength: resolveWaterShadowStrength(s),
    shipReflectionMode: clampInt(
      s.shipReflectionMode,
      0,
      4,
      pa.shipReflectionMode ?? defaultSettings.shipReflectionMode
    ),
    fxaa: typeof s.fxaa === 'boolean' ? s.fxaa : Boolean(pa.fxaa),
    specularAA: typeof s.specularAA === 'boolean' ? s.specularAA : pa.specularAA !== false,
    hudStyle: ['MINIMAL', 'GLASS', 'SOLID', 'CUSTOM'].includes(s.hudStyle) ? s.hudStyle : defaultSettings.hudStyle,
    uiBlur: s.uiBlur !== false,
    showFps: s.showFps !== false,
    fpsCap: sanitizeFpsCap(s.fpsCap),
    reduceMotion: Boolean(s.reduceMotion),
    uiScale: sanitizeUiScale(s.uiScale),
    replayCloud: s.replayCloud !== false,
    uiThemeVersion: UI_THEME_VERSION,
    gamepadStickDeadzone: clampNum(
      s.gamepadStickDeadzone,
      0.05,
      0.35,
      CONTROL_TUNING_DEFAULTS.gamepadStickDeadzone
    ),
    gamepadTriggerDeadzone: clampNum(
      s.gamepadTriggerDeadzone,
      0.02,
      0.3,
      CONTROL_TUNING_DEFAULTS.gamepadTriggerDeadzone
    ),
    gamepadSensitivity: clampNum(s.gamepadSensitivity, 0.5, 1.6, CONTROL_TUNING_DEFAULTS.gamepadSensitivity),
    gamepadCurve: clampNum(s.gamepadCurve, 0.8, 2.2, CONTROL_TUNING_DEFAULTS.gamepadCurve),
    keyBindings: sanitizeKeyBindings(s.keyBindings),
  });
  s.hudBgOpacity = clampNum(s.hudBgOpacity, 0, 1, defaultSettings.hudBgOpacity);
  s.uiModalOpacity = clampNum(s.uiModalOpacity, 0.35, 1, defaultSettings.uiModalOpacity);
  s.replayBgOpacity = clampNum(
    s.replayBgOpacity,
    0,
    0.95,
    UI_THEME_PRESETS[s.hudStyle]?.replayBgOpacity ?? defaultSettings.replayBgOpacity
  );
  const key = typeof s.shipLivery === 'string' ? s.shipLivery : '';
  if (key !== 'CUSTOM' && !Object.hasOwn(ARWING_LIVERIES, key)) s.shipLivery = 'CORNERIA';
  const base = Object.hasOwn(ARWING_LIVERIES, s.shipLivery)
    ? ARWING_LIVERIES[s.shipLivery]
    : ARWING_LIVERIES.CORNERIA;
  for (const k of ['shipPrimary', 'shipSecondary', 'shipAccent', 'shipTrim', 'shipCanopy'])
    s[k] = normalizeHexColor(s[k], base[k]);
  if (typeof s.shipFinish !== 'string' || !Object.hasOwn(ARWING_FINISHES, s.shipFinish))
    s.shipFinish = base.shipFinish;
  return s;
}

/**
 * Checks whether serialized settings exist in `storage` under `STORAGE_KEY`, safely ignoring Storage errors.
 * @param {Pick<Storage, 'getItem'> | null | undefined} [storage=globalThis.localStorage] Web Storage backend.
 * @returns {boolean} True when a non-empty settings entry is stored.
 */
export function hasSavedSettings(storage = globalThis.localStorage) {
  try {
    return Boolean(storage?.getItem?.(STORAGE_KEY));
  } catch {
    return false;
  }
}

/**
 * Builds a hardware-optimal partial settings patch from `gpuProfile.policy.defaultPreset`.
 * Pins `resCeiling` and `gpuProfileId`, applies `SOFTWARE` `preferredHighAa`, and selects `MINIMAL` HUD on `TBDR_MOBILE`.
 * @param {import('./types.js').GpuProfile | null | undefined} gpuProfile Detected hardware GPU profile.
 * @returns {Record<string, any>} Partial settings object suitable for merging or patching.
 */
export function buildOptimalSettingsForGpuProfile(gpuProfile) {
  const presetName = gpuProfile?.policy?.defaultPreset || 'HIGH';
  const preset = PRESETS[presetName] || PRESETS.HIGH;
  const out = { ...preset, preset: presetName, resCeiling: preset.resScale, gpuProfileId: gpuProfile?.id || null };
  if (gpuProfile?.id === 'SOFTWARE' && gpuProfile.policy?.preferredHighAa)
    Object.assign(out, gpuProfile.policy.preferredHighAa);
  if (gpuProfile?.id === 'TBDR_MOBILE') Object.assign(out, UI_THEME_PRESETS.MINIMAL, { hudStyle: 'MINIMAL' });
  return out;
}

function migrateTheme(settings, safe, win) {
  if ((Number(safe.uiThemeVersion) || 0) >= UI_THEME_VERSION) return;
  const coarse = isCoarsePointer(win);
  const st = safe.hudStyle;
  if (coarse && (!st || st === 'GLASS' || st === 'MINIMAL'))
    Object.assign(settings, UI_THEME_PRESETS.MINIMAL, { hudStyle: 'MINIMAL' });
  else if (!coarse && (!st || st === 'GLASS'))
    Object.assign(settings, UI_THEME_PRESETS.GLASS, { hudStyle: 'GLASS' });
  settings.showFps = true;
  settings.uiThemeVersion = UI_THEME_VERSION;
}

/**
 * Queries the OS/browser `(prefers-reduced-motion: reduce)` media feature safely.
 * @param {Window & typeof globalThis} [win=globalThis.window] Browser window (returns `false` if unavailable).
 * @returns {boolean} True when reduced motion is requested.
 */
export const prefersReducedMotion = (win = globalThis.window) =>
  Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

/**
 * Loads, migrates (`uiThemeVersion`), and sanitizes persisted settings from `localStorage[STORAGE_KEY]`.
 * First-time coarse-pointer devices default to `MOBILE` + `MINIMAL`; inherits `prefersReducedMotion` if unset.
 * @param {Window & typeof globalThis} [win=globalThis.window] Browser window for pointer & media queries.
 * @returns {Record<string, any>} Fully sanitized settings object.
 */
export function loadSettings(win = globalThis.window) {
  /** @type {Record<string, any>} */
  let settings = { ...defaultSettings, keyBindings: { ...DEFAULT_KEY_BINDINGS } };
  let hasExplicitReduceMotion = false;
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      const safe = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      hasExplicitReduceMotion = typeof safe.reduceMotion === 'boolean';
      const presetBase =
        typeof safe.preset === 'string' && Object.hasOwn(PRESETS, safe.preset) ? PRESETS[safe.preset] : {};
      settings = { ...defaultSettings, ...presetBase, ...safe };
      migrateTheme(settings, safe, win);
      if (safe.replayBgOpacity === undefined && UI_THEME_PRESETS[settings.hudStyle]) {
        settings.replayBgOpacity = UI_THEME_PRESETS[settings.hudStyle].replayBgOpacity;
      }
    } else if (isCoarsePointer(win)) {
      settings = {
        ...defaultSettings,
        ...PRESETS.MOBILE,
        ...UI_THEME_PRESETS.MINIMAL,
        preset: 'MOBILE',
        hudStyle: 'MINIMAL',
      };
    }
  } catch {}
  if (!hasExplicitReduceMotion) settings.reduceMotion = prefersReducedMotion(win);
  return sanitizeAllSettings(settings);
}

/**
 * Serializes `s` to `localStorage[STORAGE_KEY]`, silently ignoring Storage quota or privacy-mode errors.
 * @param {Record<string, any>} s Settings object to persist.
 * @returns {void}
 */
export const saveSettings = (s) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {}
};
