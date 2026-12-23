// @ts-check
import { buildOptimalSettingsForGpuProfile, saveSettings } from './settings.js';
import { DEFAULT_KEY_BINDINGS, sanitizeKeyBindings } from './keyBindings.js';
import { CONTROL_TUNING_DEFAULTS, PRESETS, UI_THEME_PRESETS } from './settingsSpecs.js';
import { ARWING_LIVERIES } from './arwingLiveries.js';

/**
 * @typedef {'graphics' | 'audio' | 'controls' | 'ui' | 'ship'} SettingDomain
 * @typedef {'graphics' | 'audio' | 'controls' | 'ui' | 'ship' | 'all'} SettingsSubscriptionTopic
 */

/**
 * @typedef {Object} SettingsCommitMeta
 * @property {boolean} rebuildTarget True when WebGL MSAA/render targets must be rebuilt.
 * @property {Set<string>} domains Set of `SettingDomain` names impacted by the change.
 * @property {string[]} changedKeys List of modified setting keys.
 */

/**
 * @typedef {(settings: Record<string, any>, meta: SettingsCommitMeta) => void} SettingsListener
 */

const keySet = (s) => Object.freeze(new Set(s.split(' ')));
const SHIP_KEYS = [
  'shipLivery',
  'shipPrimary',
  'shipSecondary',
  'shipAccent',
  'shipTrim',
  'shipCanopy',
  'shipFinish',
];

/**
 * Map of reactive notification domains (`graphics`, `audio`, `controls`, `ui`, `ship`) to frozen `Set`s of setting keys.
 * Note: `'preset'` appears in both `graphics` and `audio` because presets update reverb and voice caps.
 * @type {Readonly<Record<SettingDomain, Readonly<Set<string>>>>}
 */
export const SETTING_DOMAINS = Object.freeze({
  graphics: keySet(
    'preset resScale resCeiling dprCap msaa fxaa specularAA pomMode aoMode aoIntensity giMode giQuality giIntensity staticShadowMode staticShadowStrength waterReflectionMode waterSwellHeight waterSwellSpeed waterSwellFoam shipReflectionMode sunMode cloudMode waterShadowStrength bloomStr bloomDiv exposure smokeBrightness smokeOpacity grain ca ibl fpsFloor fpsCap'
  ),
  audio: keySet(
    'preset volMaster volSfx volBgm volComms sfxSubGain sfxReverbMix sfxDelayMix audioSpatial audioDucking bgmOrchestral audioMaxVoices'
  ),
  controls: keySet(
    'touchScale touchOpacity touchLeftHanded haptics autoFire gamepadStickDeadzone gamepadTriggerDeadzone gamepadSensitivity gamepadCurve keyBindings'
  ),
  ui: keySet(
    'hudStyle hudBgOpacity uiModalOpacity replayBgOpacity uiBlur reduceMotion uiScale showFps telemetry replayCloud'
  ),
  ship: Object.freeze(new Set(SHIP_KEYS)),
});

const ALL_DOMAINS = Object.freeze(['graphics', 'audio', 'controls', 'ui', 'ship']);

function resolveDomainsForKeys(keys) {
  const out = new Set();
  for (const k of keys) for (const d of ALL_DOMAINS) if (SETTING_DOMAINS[d].has(k)) out.add(d);
  return out;
}

/**
 * Creates a reactive settings store mutating `initialSettings` in-place, persisting changes via `persist`,
 * and notifying domain-scoped subscribers (`graphics`, `audio`, `controls`, `ui`, `ship`, or `all`).
 * @param {Record<string, any>} initialSettings Sanitized settings object owned by the store.
 * @param {{ persist?: (settings: Record<string, any>) => void }} [options] Optional persistence callback (defaults to `saveSettings`).
 */
export function createSettingsStore(initialSettings, { persist = saveSettings } = {}) {
  const settings = initialSettings;
  const listeners = new Map([...ALL_DOMAINS, 'all'].map((d) => [d, []]));

  function emitDomain(domain, meta) {
    const list = listeners.get(domain);
    if (list) for (let i = 0; i < list.length; i++) list[i](settings, meta);
  }

  function commit({ rebuildTarget = false, domains = null, changedKeys = null } = {}) {
    persist(settings);
    const domainSet = new Set(domains || ALL_DOMAINS);
    const meta = { rebuildTarget: Boolean(rebuildTarget), domains: domainSet, changedKeys: changedKeys || [] };
    for (const d of ALL_DOMAINS) if (domainSet.has(d)) emitDomain(d, meta);
    emitDomain('all', meta);
    return settings;
  }

  function patch(
    partial,
    {
      markCustom = false,
      markThemeCustom = false,
      markShipCustom = false,
      rebuildTarget = false,
      preserveCeiling = false,
    } = {}
  ) {
    if (!partial || typeof partial !== 'object') return settings;
    const keys = Object.keys(partial);
    if (!keys.length) return settings;
    const prevMsaa = settings.msaa;
    Object.assign(settings, partial);
    if (Object.hasOwn(partial, 'keyBindings')) settings.keyBindings = sanitizeKeyBindings(partial.keyBindings);
    if (!preserveCeiling && Object.hasOwn(partial, 'resScale')) settings.resCeiling = settings.resScale;
    const domains = resolveDomainsForKeys(keys);
    if (markCustom) {
      settings.preset = 'CUSTOM';
      domains.add('graphics');
    }
    if (markThemeCustom) {
      settings.hudStyle = 'CUSTOM';
      domains.add('ui');
    }
    if (markShipCustom) {
      settings.shipLivery = 'CUSTOM';
      domains.add('ship');
    }
    return commit({
      rebuildTarget: Boolean(rebuildTarget) || settings.msaa !== prevMsaa,
      domains,
      changedKeys: keys,
    });
  }

  function applyPreset(presetName) {
    const p = PRESETS[presetName];
    if (!p) return false;
    const prevMsaa = settings.msaa;
    Object.assign(settings, p, { preset: presetName, resCeiling: p.resScale });
    commit({
      rebuildTarget: settings.msaa !== prevMsaa,
      domains: ['graphics', 'audio'],
      changedKeys: ['preset', ...Object.keys(p)],
    });
    return true;
  }

  function applyGpuProfileDefaults(gpuProfile) {
    if (!gpuProfile) return false;
    const opt = buildOptimalSettingsForGpuProfile(gpuProfile);
    const prevMsaa = settings.msaa;
    Object.assign(settings, opt);
    commit({
      rebuildTarget: settings.msaa !== prevMsaa,
      domains: ['graphics', 'audio', 'ui'],
      changedKeys: Object.keys(opt),
    });
    return true;
  }

  function applyThemePreset(styleKey) {
    const theme = UI_THEME_PRESETS[styleKey];
    settings.hudStyle = styleKey;
    if (theme) Object.assign(settings, theme);
    commit({
      rebuildTarget: false,
      domains: ['ui'],
      changedKeys: theme ? ['hudStyle', ...Object.keys(theme)] : ['hudStyle'],
    });
    return true;
  }

  function applyShipLiveryPreset(liveryKey) {
    const liv = ARWING_LIVERIES[liveryKey];
    if (!liv) return false;
    const { shipPrimary, shipSecondary, shipAccent, shipTrim, shipCanopy, shipFinish } = liv;
    Object.assign(settings, {
      shipLivery: liveryKey,
      shipPrimary,
      shipSecondary,
      shipAccent,
      shipTrim,
      shipCanopy,
      shipFinish,
    });
    commit({ rebuildTarget: false, domains: ['ship'], changedKeys: SHIP_KEYS });
    return true;
  }

  function resetKeyBindings() {
    settings.keyBindings = { ...DEFAULT_KEY_BINDINGS };
    commit({ rebuildTarget: false, domains: ['controls'], changedKeys: ['keyBindings'] });
    return settings.keyBindings;
  }

  function resetGamepadTuning() {
    Object.assign(settings, CONTROL_TUNING_DEFAULTS);
    commit({
      rebuildTarget: false,
      domains: ['controls'],
      changedKeys: Object.keys(CONTROL_TUNING_DEFAULTS),
    });
    return settings;
  }

  function subscribe(domain, fn) {
    const list = listeners.get(domain);
    if (!list || typeof fn !== 'function') return () => {};
    list.push(fn);
    return () => {
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    };
  }

  return {
    settings,
    get: () => settings,
    patch,
    applyPreset,
    applyGpuProfileDefaults,
    applyThemePreset,
    applyShipLiveryPreset,
    resetKeyBindings,
    resetGamepadTuning,
    commit,
    subscribe,
  };
}
