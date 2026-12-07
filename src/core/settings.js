import { isCoarsePointer } from './device.js';
import { ARWING_LIVERIES, ARWING_FINISHES, normalizeHexColor } from './arwingLiveries.js';
import { resolveCloudMode } from './cloudBudgets.js';

export const STORAGE_KEY = 'iron_bastion_v6_settings';

export const PRESETS = {
  ULTRA: {
    resScale: 125,
    dprCap: '1.75',
    directBackbuffer: false,
    msaa: 4,
    fxaa: false,
    specularAA: true,
    pomMode: 1,
    aoMode: 2,
    aoIntensity: 1.0,
    giMode: 2,
    giQuality: 2,
    giIntensity: 1.0,
    staticShadowMode: 2,
    staticShadowStrength: 0.74,
    waterReflectionMode: 2,
    shipReflectionMode: 4,
    sunMode: 2,
    cloudMode: 3,
    bloomStr: 0.28,
    bloomDiv: 2,
    exposure: 1.0,
    grain: 0.048,
    ca: 0.0012,
    ibl: 0.65,
    fpsFloor: 60,
    sfxReverbMix: 0.22,
    audioMaxVoices: 32,
  },
  HIGH: {
    resScale: 100,
    dprCap: '1.35',
    directBackbuffer: false,
    msaa: 0,
    fxaa: true,
    specularAA: true,
    pomMode: 1,
    aoMode: 2,
    aoIntensity: 1.0,
    giMode: 2,
    giQuality: 1,
    giIntensity: 1.0,
    staticShadowMode: 2,
    staticShadowStrength: 0.72,
    waterReflectionMode: 2,
    shipReflectionMode: 3,
    sunMode: 2,
    cloudMode: 2,
    bloomStr: 0.26,
    bloomDiv: 4,
    exposure: 1.0,
    grain: 0.048,
    ca: 0.0012,
    ibl: 0.62,
    fpsFloor: 60,
    sfxReverbMix: 0.22,
    audioMaxVoices: 32,
  },
  BALANCED: {
    resScale: 90,
    dprCap: '1.25',
    directBackbuffer: false,
    msaa: 0,
    fxaa: true,
    specularAA: true,
    pomMode: 1,
    aoMode: 2,
    aoIntensity: 1.0,
    giMode: 1,
    giQuality: 1,
    giIntensity: 1.0,
    staticShadowMode: 2,
    staticShadowStrength: 0.72,
    waterReflectionMode: 1,
    shipReflectionMode: 2,
    sunMode: 1,
    cloudMode: 2,
    bloomStr: 0.22,
    bloomDiv: 8,
    exposure: 1.0,
    grain: 0.04,
    ca: 0.001,
    ibl: 0.56,
    fpsFloor: 60,
    sfxReverbMix: 0.22,
    audioMaxVoices: 32,
  },
  PERFORMANCE: {
    resScale: 75,
    dprCap: '1.0',
    directBackbuffer: false,
    msaa: 0,
    fxaa: true,
    specularAA: true,
    pomMode: 0,
    aoMode: 2,
    aoIntensity: 1.0,
    giMode: 1,
    giQuality: 1,
    giIntensity: 1.0,
    staticShadowMode: 1,
    staticShadowStrength: 0.68,
    waterReflectionMode: 0,
    shipReflectionMode: 1,
    sunMode: 1,
    cloudMode: 1,
    bloomStr: 0.16,
    bloomDiv: 4,
    exposure: 1.0,
    grain: 0.025,
    ca: 0.0006,
    ibl: 0.45,
    fpsFloor: 60,
    sfxReverbMix: 0.18,
    audioMaxVoices: 24,
  },
  MOBILE: {
    resScale: 65,
    dprCap: '1.0',
    directBackbuffer: false,
    msaa: 0,
    fxaa: false,
    specularAA: true,
    pomMode: 0,
    aoMode: 2,
    aoIntensity: 1.0,
    giMode: 1,
    giQuality: 1,
    giIntensity: 1.0,
    staticShadowMode: 1,
    staticShadowStrength: 0.68,
    waterReflectionMode: 0,
    shipReflectionMode: 1,
    sunMode: 1,
    cloudMode: 1,
    bloomStr: 0.16,
    bloomDiv: 8,
    exposure: 1.0,
    grain: 0,
    ca: 0,
    ibl: 0.45,
    fpsFloor: 60,
    sfxReverbMix: 0,
    audioMaxVoices: 16,
  },
  LEGACY: {
    resScale: 70,
    drsMinScale: 55,
    dprCap: '1.0',
    directBackbuffer: false,
    msaa: 0,
    fxaa: true,
    specularAA: true,
    pomMode: 0,
    aoMode: 2,
    aoIntensity: 1.0,
    giMode: 1,
    giQuality: 1,
    giIntensity: 1.0,
    staticShadowMode: 1,
    staticShadowStrength: 0.68,
    waterReflectionMode: 1,
    shipReflectionMode: 1,
    sunMode: 1,
    cloudMode: 1,
    bloomStr: 0.22,
    bloomDiv: 4,
    exposure: 1.0,
    grain: 0,
    ca: 0,
    ibl: 0.45,
    fpsFloor: 40,
    sfxReverbMix: 0,
    sfxDelayMix: 0,
    audioMaxVoices: 16,
  },
};

export const UI_THEME_VERSION = 3;

export const UI_THEME_PRESETS = Object.freeze({
  MINIMAL: { hudBgOpacity: 0.15, uiModalOpacity: 0.68, replayBgOpacity: 0.2, uiBlur: false },
  GLASS: { hudBgOpacity: 0.25, uiModalOpacity: 0.78, replayBgOpacity: 0.25, uiBlur: true },
  SOLID: { hudBgOpacity: 0.9, uiModalOpacity: 0.96, replayBgOpacity: 0.75, uiBlur: true },
});

/** Single-source derivation of replay deck surface alphas from `replayBgOpacity`. */
export function deriveReplaySurfaceAlphas(opacity) {
  const bg = Math.max(0, Math.min(0.95, Number.isFinite(Number(opacity)) ? Number(opacity) : 0.25));
  return {
    bg: bg.toFixed(2),
    btn: Math.min(0.86, Math.max(0.14, bg * 1.15)).toFixed(2),
    popover: Math.min(0.92, Math.max(0.54, bg + 0.34)).toFixed(2),
  };
}

export const defaultSettings = {
  preset: 'HIGH',
  ...PRESETS.HIGH,
  smokeBrightness: 0.4,
  smokeOpacity: 1.0,
  volMaster: 0.8,
  volSfx: 0.85,
  volBgm: 0.65,
  volComms: 0.9,
  sfxSubGain: 0.95,
  sfxReverbMix: 0.22,
  sfxDelayMix: 0.14,
  audioSpatial: true,
  audioDucking: true,
  audioMaxVoices: 32,
  touchScale: 1.0,
  touchOpacity: 0.75,
  touchLeftHanded: false,
  haptics: true,
  autoFire: true,
  hudStyle: 'GLASS',
  ...UI_THEME_PRESETS.GLASS,
  uiThemeVersion: UI_THEME_VERSION,
  shipLivery: 'CORNERIA',
  shipPrimary: ARWING_LIVERIES.CORNERIA.shipPrimary,
  shipSecondary: ARWING_LIVERIES.CORNERIA.shipSecondary,
  shipAccent: ARWING_LIVERIES.CORNERIA.shipAccent,
  shipTrim: ARWING_LIVERIES.CORNERIA.shipTrim,
  shipCanopy: ARWING_LIVERIES.CORNERIA.shipCanopy,
  shipFinish: ARWING_LIVERIES.CORNERIA.shipFinish,
  showFps: true,
  telemetry: true,
  replayCloud: true,
};

export function resolveSunMode(settings) {
  if (!settings) return defaultSettings.sunMode;
  const raw = Number.parseInt(settings.sunMode, 10);
  if (Number.isFinite(raw)) return Math.max(0, Math.min(2, raw));
  const presetDefault = PRESETS[settings.preset]?.sunMode;
  if (presetDefault !== undefined) return presetDefault;
  if (settings.preset === 'CUSTOM') {
    return (Number.parseInt(settings.bloomDiv, 10) || 2) <= 4 && (settings.bloomStr || 0) > 0.001 ? 2 : 1;
  }
  return defaultSettings.sunMode;
}

function sanitizeGiSettings(settings) {
  const rawMode = Number.parseInt(settings.giMode, 10);
  settings.giMode = Number.isFinite(rawMode) ? Math.max(0, Math.min(2, rawMode)) : defaultSettings.giMode;
  const rawQual = Number.parseInt(settings.giQuality, 10);
  settings.giQuality = Number.isFinite(rawQual) ? Math.max(1, Math.min(2, rawQual)) : defaultSettings.giQuality;
  const rawInt = Number(settings.giIntensity);
  settings.giIntensity = Number.isFinite(rawInt)
    ? Math.max(0, Math.min(2.0, rawInt))
    : defaultSettings.giIntensity;
  settings.sunMode = resolveSunMode(settings);
  settings.cloudMode = resolveCloudMode(settings);
  const presetAa = PRESETS[settings.preset] || defaultSettings;
  const rawShipRefl = Number.parseInt(settings.shipReflectionMode, 10);
  settings.shipReflectionMode = Number.isFinite(rawShipRefl)
    ? Math.max(0, Math.min(4, rawShipRefl))
    : (presetAa.shipReflectionMode ?? defaultSettings.shipReflectionMode);
  settings.directBackbuffer =
    typeof settings.directBackbuffer === 'boolean'
      ? settings.directBackbuffer
      : Boolean(presetAa.directBackbuffer);
  settings.fxaa = typeof settings.fxaa === 'boolean' ? settings.fxaa : Boolean(presetAa.fxaa);
  settings.specularAA =
    typeof settings.specularAA === 'boolean' ? settings.specularAA : presetAa.specularAA !== false;
  return settings;
}

function sanitizeUiThemeSettings(settings) {
  if (!['MINIMAL', 'GLASS', 'SOLID', 'CUSTOM'].includes(settings.hudStyle)) {
    settings.hudStyle = defaultSettings.hudStyle;
  }
  const hudOp = Number(settings.hudBgOpacity);
  settings.hudBgOpacity = Number.isFinite(hudOp) ? Math.max(0, Math.min(1, hudOp)) : defaultSettings.hudBgOpacity;
  const modOp = Number(settings.uiModalOpacity);
  settings.uiModalOpacity = Number.isFinite(modOp)
    ? Math.max(0.35, Math.min(1, modOp))
    : defaultSettings.uiModalOpacity;
  const repFallback = UI_THEME_PRESETS[settings.hudStyle]?.replayBgOpacity ?? defaultSettings.replayBgOpacity;
  const repOp = Number(settings.replayBgOpacity);
  settings.replayBgOpacity = Number.isFinite(repOp) ? Math.max(0, Math.min(0.95, repOp)) : repFallback;
  settings.uiBlur = settings.uiBlur !== false;
  settings.showFps = settings.showFps !== false;
  settings.replayCloud = settings.replayCloud !== false;
  settings.uiThemeVersion = UI_THEME_VERSION;
  return settings;
}

function migrateLegacyUiTheme(settings, parsed, win) {
  if ((Number(parsed?.uiThemeVersion) || 0) >= UI_THEME_VERSION) return settings;
  const coarse = isCoarsePointer(win);
  const style = parsed?.hudStyle;
  if (coarse && (!style || style === 'GLASS' || style === 'MINIMAL')) {
    Object.assign(settings, UI_THEME_PRESETS.MINIMAL, { hudStyle: 'MINIMAL' });
  } else if (!coarse && (!style || style === 'GLASS')) {
    Object.assign(settings, UI_THEME_PRESETS.GLASS, { hudStyle: 'GLASS' });
  }
  settings.showFps = true;
  settings.uiThemeVersion = UI_THEME_VERSION;
  return settings;
}

function sanitizeShipLiverySettings(settings) {
  const def = ARWING_LIVERIES.CORNERIA;
  const key = typeof settings.shipLivery === 'string' ? settings.shipLivery : '';
  if (key !== 'CUSTOM' && !Object.hasOwn(ARWING_LIVERIES, key)) settings.shipLivery = 'CORNERIA';
  const base = Object.hasOwn(ARWING_LIVERIES, settings.shipLivery) ? ARWING_LIVERIES[settings.shipLivery] : def;
  settings.shipPrimary = normalizeHexColor(settings.shipPrimary, base.shipPrimary);
  settings.shipSecondary = normalizeHexColor(settings.shipSecondary, base.shipSecondary);
  settings.shipAccent = normalizeHexColor(settings.shipAccent, base.shipAccent);
  settings.shipTrim = normalizeHexColor(settings.shipTrim, base.shipTrim);
  settings.shipCanopy = normalizeHexColor(settings.shipCanopy, base.shipCanopy);
  if (typeof settings.shipFinish !== 'string' || !Object.hasOwn(ARWING_FINISHES, settings.shipFinish)) {
    settings.shipFinish = base.shipFinish;
  }
  return settings;
}

export function hasSavedSettings(storage = globalThis.localStorage) {
  try {
    return Boolean(storage?.getItem?.(STORAGE_KEY));
  } catch (_) {
    return false;
  }
}

/**
 * Computes the optimal preset & AA settings for a detected `gpuProfile`.
 * Used on first launch (no saved localStorage), GPU architecture change, or explicit reset.
 */
export function buildOptimalSettingsForGpuProfile(gpuProfile) {
  const presetName = gpuProfile?.policy?.defaultPreset || 'HIGH';
  const preset = PRESETS[presetName] || PRESETS.HIGH;
  const out = {
    ...preset,
    preset: presetName,
    resCeiling: preset.resScale,
    gpuProfileId: gpuProfile?.id || null,
  };
  if (gpuProfile?.id === 'SOFTWARE' && gpuProfile.policy?.preferredHighAa) {
    Object.assign(out, gpuProfile.policy.preferredHighAa);
  }
  if (gpuProfile?.id === 'TBDR_MOBILE' || gpuProfile?.id === 'IGPU_LEGACY') {
    Object.assign(out, UI_THEME_PRESETS.MINIMAL, { hudStyle: 'MINIMAL' });
  }
  return out;
}
export function loadSettings(win = globalThis.window) {
  let settings = { ...defaultSettings };
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      const safeParsed = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      const presetKey = typeof safeParsed.preset === 'string' ? safeParsed.preset : '';
      const presetBase = Object.hasOwn(PRESETS, presetKey) ? PRESETS[presetKey] : {};
      settings = migrateLegacyUiTheme({ ...defaultSettings, ...presetBase, ...safeParsed }, safeParsed, win);
      if (safeParsed.replayBgOpacity === undefined && UI_THEME_PRESETS[settings.hudStyle]) {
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
  } catch (_) {}
  return sanitizeShipLiverySettings(sanitizeUiThemeSettings(sanitizeGiSettings(settings)));
}

/**
 * Native Three.js per-frame `renderer.shadowMap` is intentionally disabled everywhere:
 * corridor & arena cast shadows are handled by the 0-DC/frame periodic static shadow map
 * paired with 3-layer Contact AO, reclaiming 17–116 wasted draw calls/frame on desktop.
 */
export function shouldEnableShadows(_settings, _win = globalThis.window) {
  return false;
}

/**
 * Resolves the active bloom pipeline tier:
 * - `'off'`: bloom disabled (`bloomStr <= 0.001`)
 * - `'fast'`: 0-RT inline 4-tap glow (`bloomDiv >= 8`, e.g. MOBILE/BALANCED)
 * - `'kawase'`: 2-RT / 3-pass ARM Dual-Kawase 2-mip bloom fused into CinematicLensPass
 *   (coarse-pointer mobile TBDR non-ULTRA presets: restores wide silky laser/thruster halos
 *   at -82% RTs and -77% passes vs 11-RT UnrealBloomPass)
 * - `'unreal'`: desktop 11-RT 5-mip UnrealBloomPass (or mobile ULTRA)
 */
export function resolveBloomMode(settings, win = globalThis.window, gpuProfile = null) {
  if (!settings || (settings.bloomStr ?? 0) <= 0.001) return 'off';
  const forced = settings.bloomMode;
  if (forced === 'unreal' || forced === 'kawase' || forced === 'fast' || forced === 'off') return forced;
  const bDiv = Number.parseInt(settings.bloomDiv, 10) || 2;
  if (bDiv >= 8) return 'fast';
  if (settings.preset === 'LEGACY') return 'kawase';
  const policy = gpuProfile?.policy?.bloomPolicy;
  if (policy === 'off') return 'off';
  if (policy === 'fast') return 'fast';
  if (policy === 'kawase-non-ultra') return settings.preset === 'ULTRA' ? 'unreal' : 'kawase';
  if (policy === 'unreal') return 'unreal';
  if (isCoarsePointer(win) && settings.preset !== 'ULTRA') return 'kawase';
  return 'unreal';
}

export function shouldUseFastBloom(settings, win = globalThis.window) {
  return resolveBloomMode(settings, win) === 'fast';
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch (_) {}
}

export function blurActiveControl() {
  if (document.activeElement && document.activeElement !== document.body) {
    document.activeElement.blur();
  }
}
