import { isCoarsePointer } from './device.js';
import { ARWING_LIVERIES, ARWING_FINISHES, normalizeHexColor } from './arwingLiveries.js';
import { OCEAN_CLOUD_SHADOW_SPEC, resolveCloudMode, resolveWaterShadowStrength } from './cloudBudgets.js';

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

export const DEFAULT_KEY_BINDINGS = Object.freeze({
  steerUp: 'KeyW',
  steerDown: 'KeyS',
  steerLeft: 'KeyA',
  steerRight: 'KeyD',
  fire: 'KeyJ',
  lock: 'KeyK',
  bankLeft: 'KeyQ',
  bankRight: 'KeyE',
  boost: 'Space',
  brake: 'KeyC',
  nova: 'KeyB',
  photo: 'KeyP',
  comms: 'KeyX',
  pause: 'Escape',
});

const KEY_BINDING_KEYS = Object.freeze(Object.keys(DEFAULT_KEY_BINDINGS));
const RESERVED_KEY_CODES = new Set([
  'Tab',
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'ContextMenu',
  'PrintScreen',
  'ScrollLock',
  'NumLock',
  'CapsLock',
  'Unidentified',
]);
const VALID_KEY_CODE_RE = /^[A-Za-z0-9]{1,24}$/;

export function isBindableKeyCode(code, action = '') {
  if (typeof code !== 'string' || !VALID_KEY_CODE_RE.test(code)) return false;
  if (code === 'Escape') return action === 'pause';
  return !RESERVED_KEY_CODES.has(code);
}

export function sanitizeKeyBindings(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const out = {};
  for (let i = 0; i < KEY_BINDING_KEYS.length; i++) {
    const action = KEY_BINDING_KEYS[i];
    const candidate = src ? src[action] : null;
    out[action] = isBindableKeyCode(candidate, action) ? candidate : DEFAULT_KEY_BINDINGS[action];
  }
  return out;
}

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

export function resolveSunMode(s) {
  if (!s) return defaultSettings.sunMode;
  const raw = Number.parseInt(s.sunMode, 10);
  if (Number.isFinite(raw)) return Math.max(0, Math.min(2, raw));
  if (PRESETS[s.preset]?.sunMode !== undefined) return PRESETS[s.preset].sunMode;
  if (s.preset === 'CUSTOM')
    return (Number.parseInt(s.bloomDiv, 10) || 2) <= 4 && (s.bloomStr || 0) > 0.001 ? 2 : 1;
  return defaultSettings.sunMode;
}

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

export function hasSavedSettings(storage = globalThis.localStorage) {
  try {
    return Boolean(storage?.getItem?.(STORAGE_KEY));
  } catch {
    return false;
  }
}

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

export const prefersReducedMotion = (win = globalThis.window) =>
  Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

export function loadSettings(win = globalThis.window) {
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

export const shouldEnableShadows = () => false;

export function resolveBloomMode(settings, win = globalThis.window, gpuProfile = null) {
  if (!settings || (settings.bloomStr ?? 0) <= 0.001) return 'off';
  if (['unreal', 'kawase', 'fast', 'off'].includes(settings.bloomMode)) return settings.bloomMode;
  if ((Number.parseInt(settings.bloomDiv, 10) || 2) >= 8) return 'fast';
  const policy = gpuProfile?.policy?.bloomPolicy;
  if (policy === 'fast' || policy === 'unreal') return policy;
  if (policy === 'kawase-non-ultra') return settings.preset === 'ULTRA' ? 'unreal' : 'kawase';
  return isCoarsePointer(win) && settings.preset !== 'ULTRA' ? 'kawase' : 'unreal';
}

export const shouldUseFastBloom = (s, win = globalThis.window) => resolveBloomMode(s, win) === 'fast';
export const saveSettings = (s) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {}
};
export const blurActiveControl = () => {
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
};
