// @ts-check
export const STORAGE_KEY = 'iron_bastion_v6_settings';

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

export const PRESETS = {
  ULTRA: mkPreset([125, '1.75', 4, false, 1, 2, 2, 2, 0.74, 2, 4, 2, 3, 0.28, 2, 0.048, 0.0012, 0.65, 0.22, 32]),
  HIGH: mkPreset([100, '1.35', 0, true, 1, 2, 1, 2, 0.72, 2, 3, 2, 2, 0.26, 4, 0.048, 0.0012, 0.62, 0.22, 32]),
  BALANCED: mkPreset([90, '1.25', 0, true, 1, 1, 1, 2, 0.72, 1, 2, 1, 2, 0.22, 8, 0.04, 0.001, 0.56, 0.22, 32]),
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

export const UI_THEME_VERSION = 3;
export const FPS_CAP_OPTIONS = Object.freeze([0, 60, 90, 120]);
export const sanitizeFpsCap = (raw) => {
  const n = Number.parseInt(raw, 10);
  return FPS_CAP_OPTIONS.includes(n) ? n : 0;
};
export const UI_SCALE_OPTIONS = Object.freeze([0.9, 1.0, 1.1]);
export const sanitizeUiScale = (raw) => {
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? (UI_SCALE_OPTIONS.find((v) => Math.abs(v - n) < 0.01) ?? 1.0) : 1.0;
};

export const CONTROL_TUNING_DEFAULTS = Object.freeze({
  gamepadStickDeadzone: 0.18,
  gamepadTriggerDeadzone: 0.08,
  gamepadSensitivity: 1.0,
  gamepadCurve: 1.25,
});

export const UI_THEME_PRESETS = Object.freeze({
  MINIMAL: { hudBgOpacity: 0.15, uiModalOpacity: 0.68, replayBgOpacity: 0.2, uiBlur: false },
  GLASS: { hudBgOpacity: 0.25, uiModalOpacity: 0.78, replayBgOpacity: 0.25, uiBlur: true },
  SOLID: { hudBgOpacity: 0.9, uiModalOpacity: 0.96, replayBgOpacity: 0.75, uiBlur: true },
});

export function deriveReplaySurfaceAlphas(opacity) {
  const bg = Math.max(0, Math.min(0.95, Number.isFinite(Number(opacity)) ? Number(opacity) : 0.25));
  return {
    bg: bg.toFixed(2),
    btn: Math.min(0.86, Math.max(0.14, bg * 1.15)).toFixed(2),
    popover: Math.min(0.92, Math.max(0.54, bg + 0.34)).toFixed(2),
  };
}

export function resolveSunMode(s) {
  if (!s) return PRESETS.HIGH.sunMode;
  const raw = Number.parseInt(s.sunMode, 10);
  if (Number.isFinite(raw)) return Math.max(0, Math.min(2, raw));
  if (PRESETS[s.preset]?.sunMode !== undefined) return PRESETS[s.preset].sunMode;
  if (s.preset === 'CUSTOM')
    return (Number.parseInt(s.bloomDiv, 10) || 2) <= 4 && (s.bloomStr || 0) > 0.001 ? 2 : 1;
  return PRESETS.HIGH.sunMode;
}

export function resolveBloomMode(settings, win = globalThis.window, gpuProfile = null) {
  if (!settings || (settings.bloomStr ?? 0) <= 0.001) return 'off';
  if (['unreal', 'kawase', 'fast', 'off'].includes(settings.bloomMode)) return settings.bloomMode;
  if ((Number.parseInt(settings.bloomDiv, 10) || 2) >= 8) return 'fast';
  const policy = gpuProfile?.policy?.bloomPolicy;
  if (policy === 'fast' || policy === 'unreal') return policy;
  if (policy === 'kawase-non-ultra') return settings.preset === 'ULTRA' ? 'unreal' : 'kawase';
  const coarse = Boolean(win?.matchMedia?.('(pointer: coarse)')?.matches);
  return coarse && settings.preset !== 'ULTRA' ? 'kawase' : 'unreal';
}

export const shouldUseFastBloom = (s, win = globalThis.window) => resolveBloomMode(s, win) === 'fast';
