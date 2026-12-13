import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESETS,
  UI_THEME_PRESETS,
  UI_THEME_VERSION,
  defaultSettings,
  loadSettings,
  saveSettings,
  blurActiveControl,
  shouldEnableShadows,
  resolveBloomMode,
  shouldUseFastBloom,
  resolveSunMode,
  prefersReducedMotion,
  UI_SCALE_OPTIONS,
  sanitizeUiScale,
  CONTROL_TUNING_DEFAULTS,
  DEFAULT_KEY_BINDINGS,
  isBindableKeyCode,
  sanitizeKeyBindings,
} from '../src/core/settings.js';

test('PRESETS and loadSettings / saveSettings round-trip', () => {
  assert.equal(PRESETS.HIGH.dprCap, '1.35');
  assert.equal(PRESETS.HIGH.bloomDiv, 4);
  assert.equal(PRESETS.BALANCED.bloomDiv, 8);
  assert.equal(defaultSettings.preset, 'HIGH');
  assert.equal(defaultSettings.fpsFloor, 60);
  for (const p of Object.values(PRESETS)) {
    assert.equal(p.fpsFloor, 60);
    assert.ok(p.staticShadowMode >= 1);
    assert.ok(p.staticShadowStrength > 0.5 && p.staticShadowStrength <= 1);
    assert.ok(p.giMode >= 1 && p.giMode <= 2);
    assert.ok(p.giQuality >= 1 && p.giQuality <= 2);
    assert.equal(p.giIntensity, 1.0);
  }
  assert.equal(PRESETS.MOBILE.giQuality, 1);
  assert.equal(PRESETS.BALANCED.giQuality, 1);
  assert.equal(PRESETS.HIGH.giQuality, 1);
  assert.equal(PRESETS.ULTRA.giQuality, 2);
  assert.equal(PRESETS.MOBILE.staticShadowMode, 1);
  assert.equal(PRESETS.HIGH.staticShadowMode, 2);
  // Native Three.js per-frame shadowMap is disabled everywhere in favor of 0-DC periodic static shadows
  assert.equal(shouldEnableShadows({ preset: 'HIGH' }, { matchMedia: () => ({ matches: false }) }), false);
  assert.equal(shouldEnableShadows({ preset: 'ULTRA' }, { matchMedia: () => ({ matches: false }) }), false);
  assert.equal(shouldEnableShadows({ preset: 'BALANCED' }, { matchMedia: () => ({ matches: false }) }), false);
  assert.equal(shouldEnableShadows({ preset: 'HIGH' }, { matchMedia: () => ({ matches: true }) }), false);

  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
  };

  saveSettings({ ...defaultSettings, volMaster: 0.42 });
  const loaded = loadSettings();
  assert.equal(loaded.volMaster, 0.42);
  assert.equal(loaded.preset, 'HIGH');
});

test('blurActiveControl blurs non-body activeElement safely', () => {
  let blurred = false;
  const body = {};
  globalThis.document = {
    body,
    activeElement: {
      blur: () => {
        blurred = true;
      },
    },
  };
  blurActiveControl();
  assert.equal(blurred, true);
});

test('loadSettings picks the MOBILE preset on first launch with a coarse pointer', () => {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
  };
  const coarse = { matchMedia: () => ({ matches: true }) };
  const fine = { matchMedia: () => ({ matches: false }) };

  const mobile = loadSettings(coarse);
  assert.equal(mobile.preset, 'MOBILE');
  assert.equal(mobile.hudStyle, 'MINIMAL');
  assert.equal(mobile.hudBgOpacity, UI_THEME_PRESETS.MINIMAL.hudBgOpacity);
  assert.equal(mobile.uiModalOpacity, UI_THEME_PRESETS.MINIMAL.uiModalOpacity);
  assert.equal(mobile.uiBlur, false);
  assert.equal(mobile.showFps, true);
  assert.equal(mobile.dprCap, '1.0');
  assert.equal(mobile.pomMode, 0);
  assert.equal(mobile.fpsFloor, 60);
  assert.equal(mobile.autoFire, true);
  assert.equal(mobile.haptics, true);

  assert.equal(loadSettings(fine).preset, 'HIGH');
  assert.equal(loadSettings(fine).hudStyle, 'GLASS');
  assert.equal(loadSettings(fine).hudBgOpacity, UI_THEME_PRESETS.GLASS.hudBgOpacity);
  assert.equal(loadSettings(fine).showFps, true);

  // Returning pre-v2 coarse-pointer users migrate to translucent MINIMAL + showFps=true
  saveSettings({ preset: 'MOBILE', hudStyle: 'GLASS', hudBgOpacity: 0.85, showFps: false });
  const migratedMobile = loadSettings(coarse);
  assert.equal(migratedMobile.hudStyle, 'MINIMAL');
  assert.equal(migratedMobile.hudBgOpacity, UI_THEME_PRESETS.MINIMAL.hudBgOpacity);
  assert.equal(migratedMobile.uiThemeVersion, UI_THEME_VERSION);
  assert.equal(migratedMobile.showFps, true);

  // Returning pre-v2 desktop users migrate to lighter GLASS
  saveSettings({ preset: 'HIGH', hudStyle: 'GLASS', hudBgOpacity: 0.85, uiModalOpacity: 0.95 });
  const migratedDesktop = loadSettings(fine);
  assert.equal(migratedDesktop.hudStyle, 'GLASS');
  assert.equal(migratedDesktop.hudBgOpacity, UI_THEME_PRESETS.GLASS.hudBgOpacity);
  assert.equal(migratedDesktop.uiModalOpacity, UI_THEME_PRESETS.GLASS.uiModalOpacity);

  // Once on UI_THEME_VERSION, explicit user customizations persist across reloads
  saveSettings({
    ...defaultSettings,
    preset: 'ULTRA',
    touchLeftHanded: true,
    showFps: false,
    hudBgOpacity: 0.45,
    hudStyle: 'CUSTOM',
  });
  const saved = loadSettings(coarse);
  assert.equal(saved.preset, 'ULTRA');
  assert.equal(saved.touchLeftHanded, true);
  assert.equal(saved.showFps, false);
  assert.equal(saved.hudStyle, 'CUSTOM');
  assert.equal(saved.hudBgOpacity, 0.45);
});

test('default settings expose touch layout, haptics and auto-fire defaults', () => {
  assert.equal(defaultSettings.touchScale, 1.0);
  assert.equal(defaultSettings.touchOpacity, 0.75);
  assert.equal(defaultSettings.touchLeftHanded, false);
  assert.equal(defaultSettings.haptics, true);
  assert.equal(defaultSettings.autoFire, true);
  assert.ok(PRESETS.MOBILE);
});

test('loadSettings clamps corrupted or out-of-range GI values from localStorage', () => {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
  };
  saveSettings({ ...defaultSettings, giMode: 99, giQuality: 99, giIntensity: 5.5, sunMode: 99 });
  const high = loadSettings();
  assert.equal(high.giMode, 2);
  assert.equal(high.giQuality, 2);
  assert.equal(high.giIntensity, 2.0);
  assert.equal(high.sunMode, 2);

  saveSettings({ ...defaultSettings, giMode: 'invalid', giQuality: -5, giIntensity: -3, sunMode: 'bad' });
  const bad = loadSettings();
  assert.equal(bad.giMode, defaultSettings.giMode);
  assert.equal(bad.giQuality, 1);
  assert.equal(bad.giIntensity, 0);
  assert.equal(bad.sunMode, defaultSettings.sunMode);

  saveSettings({ ...defaultSettings, giMode: 0, giQuality: 'NaN', giIntensity: 'NaN', sunMode: 0 });
  const zeroMode = loadSettings();
  assert.equal(zeroMode.giMode, 0);
  assert.equal(zeroMode.giQuality, defaultSettings.giQuality);
  assert.equal(zeroMode.sunMode, 0);
  assert.equal(PRESETS.MOBILE.sunMode, 1);
  assert.equal(PRESETS.HIGH.sunMode, 2);
  assert.equal(PRESETS.ULTRA.sunMode, 2);
  assert.equal(zeroMode.giIntensity, defaultSettings.giIntensity);

  // Returning MOBILE / BALANCED / PERFORMANCE users with pre-sunMode v6 localStorage keep preset sunMode=1
  for (const preset of ['MOBILE', 'BALANCED', 'PERFORMANCE']) {
    saveSettings({ preset, resScale: PRESETS[preset].resScale });
    const migrated = loadSettings();
    assert.equal(migrated.preset, preset);
    assert.equal(migrated.sunMode, 1);
  }
  assert.equal(resolveSunMode({ preset: 'MOBILE' }), 1);
  assert.equal(resolveSunMode({ preset: 'CUSTOM', bloomDiv: 4, bloomStr: 0.2 }), 2);
  assert.equal(resolveSunMode({ preset: 'CUSTOM', bloomDiv: 8, bloomStr: 0.2 }), 1);
  assert.equal(resolveSunMode(null), defaultSettings.sunMode);

  // Fused FXAA + Specular AA preset defaults & legacy migration
  assert.equal(PRESETS.ULTRA.fxaa, false);
  assert.equal(PRESETS.HIGH.fxaa, true);
  assert.equal(PRESETS.BALANCED.fxaa, true);
  assert.equal(PRESETS.PERFORMANCE.fxaa, true);
  assert.equal(PRESETS.MOBILE.fxaa, false);
  assert.equal(PRESETS.ULTRA.specularAA, true);
  assert.equal(PRESETS.MOBILE.specularAA, true);
  saveSettings({ preset: 'HIGH', fxaa: false, specularAA: false });
  const customAa = loadSettings();
  assert.equal(customAa.fxaa, false);
  assert.equal(customAa.specularAA, false);

  // 3-tier bloom routing: mobile HIGH/PERF -> Dual-Kawase 2-mip, BALANCED/MOBILE -> 0-RT fast, Desktop/ULTRA -> Unreal
  const coarseWin = { matchMedia: () => ({ matches: true }) };
  const fineWin = { matchMedia: () => ({ matches: false }) };
  assert.equal(resolveBloomMode({ preset: 'HIGH', bloomDiv: 4, bloomStr: 0.26 }, fineWin), 'unreal');
  assert.equal(resolveBloomMode({ preset: 'HIGH', bloomDiv: 4, bloomStr: 0.26 }, coarseWin), 'kawase');
  assert.equal(resolveBloomMode({ preset: 'ULTRA', bloomDiv: 2, bloomStr: 0.34 }, coarseWin), 'unreal');
  assert.equal(resolveBloomMode({ preset: 'BALANCED', bloomDiv: 8, bloomStr: 0.18 }, fineWin), 'fast');
  assert.equal(resolveBloomMode({ preset: 'HIGH', bloomDiv: 4, bloomStr: 0 }, fineWin), 'off');
  assert.equal(
    resolveBloomMode({ preset: 'HIGH', bloomDiv: 4, bloomStr: 0.26, bloomMode: 'kawase' }, fineWin),
    'kawase'
  );
  assert.equal(shouldUseFastBloom({ preset: 'BALANCED', bloomDiv: 8, bloomStr: 0.18 }, fineWin), true);
  assert.equal(shouldUseFastBloom({ preset: 'HIGH', bloomDiv: 4, bloomStr: 0.26 }, coarseWin), false);

  // Replay player background transparency defaults (translucent by default) & clamping [0, 0.95]
  assert.equal(UI_THEME_PRESETS.MINIMAL.replayBgOpacity, 0.2);
  assert.equal(UI_THEME_PRESETS.GLASS.replayBgOpacity, 0.25);
  assert.equal(UI_THEME_PRESETS.SOLID.replayBgOpacity, 0.75);
  saveSettings({ ...defaultSettings, replayBgOpacity: 99 });
  assert.equal(loadSettings(fineWin).replayBgOpacity, 0.95);
  saveSettings({ ...defaultSettings, replayBgOpacity: -3 });
  assert.equal(loadSettings(fineWin).replayBgOpacity, 0);
  saveSettings({ ...defaultSettings, hudStyle: 'MINIMAL', replayBgOpacity: undefined });
  assert.equal(loadSettings(coarseWin).replayBgOpacity, 0.2);

  // Pre-v3 SOLID & CUSTOM preserve user opacities across v2->v3 migration
  saveSettings({
    preset: 'HIGH',
    uiThemeVersion: 2,
    hudStyle: 'SOLID',
    hudBgOpacity: 0.9,
    uiModalOpacity: 0.96,
  });
  const solidMigrated = loadSettings(coarseWin);
  assert.equal(solidMigrated.hudStyle, 'SOLID');
  assert.equal(solidMigrated.hudBgOpacity, 0.9);
  assert.equal(solidMigrated.replayBgOpacity, UI_THEME_PRESETS.SOLID.replayBgOpacity);

  saveSettings({
    preset: 'HIGH',
    uiThemeVersion: 2,
    hudStyle: 'CUSTOM',
    hudBgOpacity: 0.4,
    uiModalOpacity: 0.7,
    replayBgOpacity: 0.35,
  });
  const customMigrated = loadSettings(coarseWin);
  assert.equal(customMigrated.hudStyle, 'CUSTOM');
  assert.equal(customMigrated.hudBgOpacity, 0.4);
  assert.equal(customMigrated.replayBgOpacity, 0.35);
});

test('T4: reduceMotion pre-checks from prefers-reduced-motion media query and persists explicit user choice', () => {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
  };
  const rmWin = {
    matchMedia: (q) => ({ matches: q === '(prefers-reduced-motion: reduce)' }),
  };
  const normWin = { matchMedia: () => ({ matches: false }) };

  assert.equal(defaultSettings.reduceMotion, false);
  assert.equal(prefersReducedMotion(rmWin), true);
  assert.equal(prefersReducedMotion(normWin), false);
  assert.equal(prefersReducedMotion(null), false);

  // First launch pre-checks reduceMotion if OS requests it
  assert.equal(loadSettings(rmWin).reduceMotion, true);
  assert.equal(loadSettings(normWin).reduceMotion, false);

  // Explicit false overrides OS preference across reloads
  saveSettings({ ...defaultSettings, reduceMotion: false });
  assert.equal(loadSettings(rmWin).reduceMotion, false);

  // Explicit true persists even when OS does not request reduced motion
  saveSettings({ ...defaultSettings, reduceMotion: true });
  assert.equal(loadSettings(normWin).reduceMotion, true);

  // Legacy saved settings without reduceMotion inherit OS preference
  saveSettings({ preset: 'HIGH', uiThemeVersion: UI_THEME_VERSION });
  assert.equal(loadSettings(rmWin).reduceMotion, true);
});

test('T10: uiScale sanitizes to 0.9 / 1.0 / 1.1 and persists cleanly across reloads', () => {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
  };
  assert.deepEqual([...UI_SCALE_OPTIONS], [0.9, 1.0, 1.1]);
  assert.equal(defaultSettings.uiScale, 1.0);
  assert.equal(sanitizeUiScale(0.9), 0.9);
  assert.equal(sanitizeUiScale('1.1'), 1.1);
  assert.equal(sanitizeUiScale(1), 1.0);
  assert.equal(sanitizeUiScale(2.5), 1.0);
  assert.equal(sanitizeUiScale('bad'), 1.0);
  assert.equal(sanitizeUiScale(null), 1.0);

  saveSettings({ ...defaultSettings, uiScale: 1.1 });
  assert.equal(loadSettings().uiScale, 1.1);
  saveSettings({ ...defaultSettings, uiScale: 0.9 });
  assert.equal(loadSettings().uiScale, 0.9);
  saveSettings({ ...defaultSettings, uiScale: 99 });
  assert.equal(loadSettings().uiScale, 1.0);
});

test('T5 (#89): controls domain defaults, silent legacy migration, deadzone/curve clamping & keyBindings sanitization', () => {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
  };
  assert.equal(defaultSettings.gamepadStickDeadzone, CONTROL_TUNING_DEFAULTS.gamepadStickDeadzone);
  assert.equal(defaultSettings.gamepadTriggerDeadzone, CONTROL_TUNING_DEFAULTS.gamepadTriggerDeadzone);
  assert.equal(defaultSettings.gamepadSensitivity, CONTROL_TUNING_DEFAULTS.gamepadSensitivity);
  assert.equal(defaultSettings.gamepadCurve, CONTROL_TUNING_DEFAULTS.gamepadCurve);
  assert.deepEqual(defaultSettings.keyBindings, DEFAULT_KEY_BINDINGS);

  // Silent migration from pre-T5 iron_bastion_v6_settings preserves existing settings & injects controls defaults
  saveSettings({ preset: 'BALANCED', volMaster: 0.42, uiThemeVersion: UI_THEME_VERSION });
  const migrated = loadSettings();
  assert.equal(migrated.preset, 'BALANCED');
  assert.equal(migrated.volMaster, 0.42);
  assert.equal(migrated.gamepadStickDeadzone, 0.18);
  assert.equal(migrated.gamepadTriggerDeadzone, 0.08);
  assert.equal(migrated.gamepadSensitivity, 1.0);
  assert.equal(migrated.gamepadCurve, 1.25);
  assert.deepEqual(migrated.keyBindings, DEFAULT_KEY_BINDINGS);

  // Clamping out-of-range / NaN tuning & rejecting reserved/malformed keycodes
  saveSettings({
    ...defaultSettings,
    gamepadStickDeadzone: 0.99,
    gamepadTriggerDeadzone: -5,
    gamepadSensitivity: 9,
    gamepadCurve: 'bad',
    keyBindings: {
      fire: 'KeyU',
      pause: 'Escape',
      boost: 'F3',
      lock: 'Escape',
      nova: '<script>',
      photo: 'MetaLeft',
      steerUp: 'KeyI',
    },
  });
  const loaded = loadSettings();
  assert.equal(loaded.gamepadStickDeadzone, 0.35);
  assert.equal(loaded.gamepadTriggerDeadzone, 0.02);
  assert.equal(loaded.gamepadSensitivity, 1.6);
  assert.equal(loaded.gamepadCurve, 1.25);
  assert.equal(loaded.keyBindings.fire, 'KeyU');
  assert.equal(loaded.keyBindings.steerUp, 'KeyI');
  assert.equal(loaded.keyBindings.pause, 'Escape');
  assert.equal(loaded.keyBindings.boost, DEFAULT_KEY_BINDINGS.boost);
  assert.equal(loaded.keyBindings.lock, DEFAULT_KEY_BINDINGS.lock);
  assert.equal(loaded.keyBindings.nova, DEFAULT_KEY_BINDINGS.nova);
  assert.equal(loaded.keyBindings.photo, DEFAULT_KEY_BINDINGS.photo);

  assert.equal(isBindableKeyCode('KeyU', 'fire'), true);
  assert.equal(isBindableKeyCode('Escape', 'pause'), true);
  assert.equal(isBindableKeyCode('Escape', 'fire'), false);
  assert.equal(isBindableKeyCode('F11', 'boost'), false);
  assert.equal(isBindableKeyCode('Tab', 'boost'), false);
  assert.equal(isBindableKeyCode('ShiftLeft', 'boost'), false);
  assert.equal(isBindableKeyCode('ControlLeft', 'brake'), false);
  assert.equal(isBindableKeyCode('AltLeft', 'fire'), false);
  assert.equal(isBindableKeyCode('', 'fire'), false);
  assert.deepEqual(sanitizeKeyBindings(null), DEFAULT_KEY_BINDINGS);
});
