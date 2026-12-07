import { PRESETS, UI_THEME_PRESETS, buildOptimalSettingsForGpuProfile, saveSettings } from './settings.js';
import { ARWING_LIVERIES } from './arwingLiveries.js';

export const SETTING_DOMAINS = Object.freeze({
  graphics: Object.freeze(
    new Set([
      'preset',
      'resScale',
      'resCeiling',
      'dprCap',
      'directBackbuffer',
      'msaa',
      'fxaa',
      'specularAA',
      'pomMode',
      'aoMode',
      'aoIntensity',
      'giMode',
      'giQuality',
      'giIntensity',
      'staticShadowMode',
      'staticShadowStrength',
      'waterReflectionMode',
      'shipReflectionMode',
      'sunMode',
      'cloudMode',
      'bloomStr',
      'bloomDiv',
      'exposure',
      'smokeBrightness',
      'smokeOpacity',
      'grain',
      'ca',
      'ibl',
      'fpsFloor',
    ])
  ),
  audio: Object.freeze(
    new Set([
      'preset',
      'volMaster',
      'volSfx',
      'volBgm',
      'volComms',
      'sfxSubGain',
      'sfxReverbMix',
      'sfxDelayMix',
      'audioSpatial',
      'audioDucking',
      'audioMaxVoices',
    ])
  ),
  controls: Object.freeze(new Set(['touchScale', 'touchOpacity', 'touchLeftHanded', 'haptics', 'autoFire'])),
  ui: Object.freeze(
    new Set([
      'hudStyle',
      'hudBgOpacity',
      'uiModalOpacity',
      'replayBgOpacity',
      'uiBlur',
      'showFps',
      'telemetry',
      'replayCloud',
    ])
  ),
  ship: Object.freeze(
    new Set(['shipLivery', 'shipPrimary', 'shipSecondary', 'shipAccent', 'shipTrim', 'shipCanopy', 'shipFinish'])
  ),
});

const ALL_DOMAINS = Object.freeze(['graphics', 'audio', 'controls', 'ui', 'ship']);

function resolveDomainsForKeys(keys) {
  const out = new Set();
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    for (let d = 0; d < ALL_DOMAINS.length; d++) {
      const dom = ALL_DOMAINS[d];
      if (SETTING_DOMAINS[dom].has(k)) out.add(dom);
    }
  }
  return out;
}

/**
 * Domain-scoped reactive Settings Store (zero runtime deps, preserves live `settings`
 * reference for full compatibility with `window.__IRON_BASTION__.settings` & benchmarks).
 */
export function createSettingsStore(initialSettings, { persist = saveSettings } = {}) {
  const settings = initialSettings;
  const listeners = new Map([
    ['graphics', []],
    ['audio', []],
    ['controls', []],
    ['ui', []],
    ['ship', []],
    ['all', []],
  ]);

  function emitDomain(domain, meta) {
    const list = listeners.get(domain);
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      list[i](settings, meta);
    }
  }

  function notify(domainSet, meta) {
    for (let i = 0; i < ALL_DOMAINS.length; i++) {
      const dom = ALL_DOMAINS[i];
      if (domainSet.has(dom)) emitDomain(dom, meta);
    }
    emitDomain('all', meta);
  }

  function commit({ rebuildTarget = false, domains = null, changedKeys = null } = {}) {
    persist(settings);
    const domainSet = domains ? new Set(domains) : new Set(ALL_DOMAINS);
    notify(domainSet, {
      rebuildTarget: Boolean(rebuildTarget),
      domains: domainSet,
      changedKeys: changedKeys || [],
    });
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
    if (keys.length === 0) return settings;
    const prevMsaa = settings.msaa;
    const prevDirect = Boolean(settings.directBackbuffer);
    Object.assign(settings, partial);
    if (!preserveCeiling && Object.prototype.hasOwnProperty.call(partial, 'resScale')) {
      settings.resCeiling = settings.resScale;
    }
    if (markCustom) settings.preset = 'CUSTOM';
    if (markThemeCustom) settings.hudStyle = 'CUSTOM';
    if (markShipCustom) settings.shipLivery = 'CUSTOM';

    const domains = resolveDomainsForKeys(keys);
    if (markCustom) domains.add('graphics');
    if (markThemeCustom) domains.add('ui');
    if (markShipCustom) domains.add('ship');
    const needRebuild =
      Boolean(rebuildTarget) || settings.msaa !== prevMsaa || Boolean(settings.directBackbuffer) !== prevDirect;
    return commit({ rebuildTarget: needRebuild, domains, changedKeys: keys });
  }

  function applyPreset(presetName) {
    const p = PRESETS[presetName];
    if (!p) return false;
    const prevPreset = settings.preset;
    const prevMsaa = settings.msaa;
    const prevDirect = Boolean(settings.directBackbuffer);
    Object.assign(settings, p, { preset: presetName, resCeiling: p.resScale });
    const legacyToggled = (prevPreset === 'LEGACY') !== (settings.preset === 'LEGACY');
    commit({
      rebuildTarget:
        settings.msaa !== prevMsaa || Boolean(settings.directBackbuffer) !== prevDirect || legacyToggled,
      domains: ['graphics', 'audio'],
      changedKeys: ['preset', ...Object.keys(p)],
    });
    return true;
  }

  function applyGpuProfileDefaults(gpuProfile) {
    if (!gpuProfile) return false;
    const opt = buildOptimalSettingsForGpuProfile(gpuProfile);
    const prevPreset = settings.preset;
    const prevMsaa = settings.msaa;
    const prevDirect = Boolean(settings.directBackbuffer);
    Object.assign(settings, opt);
    const legacyToggled = (prevPreset === 'LEGACY') !== (settings.preset === 'LEGACY');
    commit({
      rebuildTarget:
        settings.msaa !== prevMsaa || Boolean(settings.directBackbuffer) !== prevDirect || legacyToggled,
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
    Object.assign(settings, {
      shipLivery: liveryKey,
      shipPrimary: liv.shipPrimary,
      shipSecondary: liv.shipSecondary,
      shipAccent: liv.shipAccent,
      shipTrim: liv.shipTrim,
      shipCanopy: liv.shipCanopy,
      shipFinish: liv.shipFinish,
    });
    commit({
      rebuildTarget: false,
      domains: ['ship'],
      changedKeys: [
        'shipLivery',
        'shipPrimary',
        'shipSecondary',
        'shipAccent',
        'shipTrim',
        'shipCanopy',
        'shipFinish',
      ],
    });
    return true;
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
    commit,
    subscribe,
  };
}
