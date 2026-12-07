import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultSettings, UI_THEME_PRESETS } from '../src/core/settings.js';
import { createSettingsStore, SETTING_DOMAINS } from '../src/core/settingsStore.js';
import { createDynamicResScaler } from '../src/app/dynamicResScaler.js';
import { applyGraphicSettings } from '../src/graphics/GraphicEngine.js';
import { createAudioEngine } from '../src/audio/AudioEngine.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';
import { createAudioContextMock } from './helpers/mocks.mjs';

test('createSettingsStore preserves live settings reference and routes notifications by domain', () => {
  const settings = { ...defaultSettings };
  let persisted = 0;
  const store = createSettingsStore(settings, {
    persist: () => {
      persisted++;
    },
  });
  assert.equal(store.settings, settings);
  assert.equal(store.get(), settings);
  assert.ok(SETTING_DOMAINS.graphics.has('resScale'));
  assert.ok(SETTING_DOMAINS.audio.has('volMaster'));

  const hits = { graphics: 0, audio: 0, controls: 0, ui: 0, all: 0, rebuilds: 0 };
  const unsubGfx = store.subscribe('graphics', (_cfg, meta) => {
    hits.graphics++;
    if (meta.rebuildTarget) hits.rebuilds++;
  });
  store.subscribe('audio', () => hits.audio++);
  store.subscribe('controls', () => hits.controls++);
  store.subscribe('ui', () => hits.ui++);
  store.subscribe('all', () => hits.all++);
  // Invalid domain / listener no-ops safely
  assert.equal(typeof store.subscribe('unknown', () => {}), 'function');
  assert.equal(typeof store.subscribe('ui', null), 'function');

  // Audio-only patch: zero graphics/controls/ui notifications
  store.patch({ volMaster: 0.5 });
  assert.equal(settings.volMaster, 0.5);
  assert.equal(hits.audio, 1);
  assert.equal(hits.graphics, 0);
  assert.equal(hits.controls, 0);
  assert.equal(hits.ui, 0);
  assert.equal(hits.all, 1);

  // Graphics patch with resScale updates resCeiling unless preserveCeiling=true
  store.patch({ resScale: 85 }, { markCustom: true });
  assert.equal(settings.resScale, 85);
  assert.equal(settings.resCeiling, 85);
  assert.equal(settings.preset, 'CUSTOM');
  assert.equal(hits.graphics, 1);
  assert.equal(hits.audio, 1);

  store.patch({ resScale: 75 }, { preserveCeiling: true });
  assert.equal(settings.resScale, 75);
  assert.equal(settings.resCeiling, 85);

  // MSAA change automatically flags rebuildTarget=true
  store.patch({ msaa: 4 }, { markCustom: true });
  assert.equal(hits.rebuilds, 1);

  // applyPreset switches back from MSAA 4 -> 0 (rebuildTarget=true) and notifies graphics + audio
  assert.equal(store.applyPreset('MOBILE'), true);
  assert.equal(store.applyPreset('NON_EXISTENT'), false);
  assert.equal(settings.preset, 'MOBILE');
  assert.equal(settings.resCeiling, settings.resScale);
  assert.equal(hits.rebuilds, 2);
  assert.equal(hits.audio, 2);

  // applyThemePreset notifies ui only (not graphics/audio/controls)
  const gfxBeforeTheme = hits.graphics;
  store.applyThemePreset('SOLID');
  assert.equal(settings.hudStyle, 'SOLID');
  assert.equal(settings.hudBgOpacity, UI_THEME_PRESETS.SOLID.hudBgOpacity);
  assert.equal(hits.ui, 1);
  assert.equal(hits.graphics, gfxBeforeTheme);

  store.applyThemePreset('CUSTOM');
  assert.equal(settings.hudStyle, 'CUSTOM');

  // patch empty / null no-ops
  const persistedBefore = persisted;
  store.patch(null);
  store.patch({});
  assert.equal(persisted, persistedBefore);

  // commit() notifies all domains (used by window.__IRON_BASTION__.applySettings)
  store.commit({ rebuildTarget: true });
  assert.equal(hits.rebuilds, 3);
  assert.equal(hits.controls, 1);

  // Unsubscribe removes listener cleanly
  const gfxBeforeUnsub = hits.graphics;
  unsubGfx();
  unsubGfx(); // idempotent
  store.patch({ exposure: 1.1 });
  assert.equal(hits.graphics, gfxBeforeUnsub);
});

test('createDynamicResScaler scales down under fpsFloor and recovers up to resCeiling', () => {
  const settings = { ...defaultSettings, preset: 'HIGH', fpsFloor: 60, resScale: 80, resCeiling: 90 };
  const store = createSettingsStore(settings, { persist: () => {} });
  let gfxCalls = 0;
  let audioCalls = 0;
  store.subscribe('graphics', () => gfxCalls++);
  store.subscribe('audio', () => audioCalls++);

  const scaler = createDynamicResScaler({ settingsStore: store });
  assert.equal(scaler.step(30, false), false);
  assert.equal(scaler.step(50, true), true);
  assert.equal(settings.resScale, 75);
  assert.equal(settings.resCeiling, 90);
  assert.equal(gfxCalls, 1);
  assert.equal(audioCalls, 0);

  // Cooldown suppresses immediate second step
  assert.equal(scaler.step(40, true), false);
  scaler.reset();
  assert.equal(scaler.step(120, true), true);
  assert.equal(settings.resScale, 80);

  // fpsFloor=0 disables scaling
  settings.fpsFloor = 0;
  scaler.reset();
  assert.equal(scaler.step(20, true), false);

  // Zero-reallocation onDynamicScale bypasses settingsStore.patch & persist completely
  let persistHits = 0;
  const zeroSettings = { ...defaultSettings, preset: 'HIGH', fpsFloor: 60, resScale: 100, resCeiling: 100 };
  const zeroStore = createSettingsStore(zeroSettings, { persist: () => persistHits++ });
  const scaledTo = [];
  const zeroScaler = createDynamicResScaler({
    settingsStore: zeroStore,
    onDynamicScale: (next) => scaledTo.push(next),
  });
  assert.equal(zeroScaler.step(48, true, 30), true);
  assert.equal(zeroSettings.resScale, 95);
  assert.deepEqual(scaledTo, [95]);
  assert.equal(persistHits, 0);
  zeroScaler.reset();
  // Does not scale back up if 1% Low is unhealthy
  assert.equal(zeroScaler.step(60, true, 25), false);
  // Scales back up smoothly when both avg FPS & 1% Low are healthy
  assert.equal(zeroScaler.step(60, true, 52), true);
  assert.equal(zeroSettings.resScale, 100);
  assert.equal(persistHits, 0);

  // LEGACY / directBackbuffer unlocks DRS floor down to 40% while standard presets stay clamped at 65%
  const legSettings = {
    ...defaultSettings,
    preset: 'LEGACY',
    directBackbuffer: true,
    fpsFloor: 60,
    resScale: 45,
    resCeiling: 50,
  };
  const legStore = createSettingsStore(legSettings, { persist: () => {} });
  const legScaler = createDynamicResScaler({ settingsStore: legStore, onDynamicScale: () => {} });
  assert.equal(legScaler.step(40, true, 25), true);
  assert.equal(legSettings.resScale, 40);
  legScaler.reset();
  assert.equal(legScaler.step(30, true, 20), false);
  assert.equal(legSettings.resScale, 40);

  // Explicit drsMinScale overrides default floor cleanly (e.g. MODE=1/2/3 comparison presets)
  legSettings.resScale = 55;
  legSettings.drsMinScale = 55;
  legScaler.reset();
  assert.equal(legScaler.step(30, true, 20), false);
  assert.equal(legSettings.resScale, 55);
});

test('applyGraphicSettings applies exposure, POM relief defines, uniforms, fast bloom, and composer rebuilds', () => {
  const mat = { userData: { reliefScaleUniform: true }, defines: {} };
  const plainMat = { userData: {} };
  const renderer = { toneMappingExposure: 1, shadowMap: { enabled: true } };
  const scene = {
    environmentIntensity: 0.62,
    traverse: (fn) => {
      fn({});
      fn({ material: plainMat });
      fn({ material: [mat] });
    },
  };
  const reliefSharedScale = { value: 0 };
  const skyUniforms = { uSunDiscScale: { value: 1 } };
  const oceanUniforms = { uWaterQuality: { value: 1 } };
  const sunLight = { castShadow: true };
  const bloomPass = { strength: 0, enabled: true };
  const cinematicPass = {
    uniforms: {
      uExposure: { value: 1 },
      uGrainIntensity: { value: 0 },
      uChromaticAberration: { value: 0 },
      uFastBloom: { value: 0 },
    },
  };
  let builds = 0;
  let resizes = 0;
  const postfx = {
    getBloomPass: () => bloomPass,
    getCinematicPass: () => cinematicPass,
    buildComposer: () => builds++,
    resizeRenderer: () => resizes++,
  };
  let synced = 0;

  const cfg = { ...defaultSettings, preset: 'MOBILE', pomMode: 1, bloomDiv: 8, bloomStr: 0.2, sunMode: 0 };
  applyGraphicSettings({
    settings: cfg,
    renderer,
    scene,
    reliefSharedScale,
    skyUniforms,
    oceanUniforms,
    postfx,
    sunLight,
    syncAo: () => synced++,
    syncPrecomputedGi: () => synced++,
    syncStaticShadows: () => synced++,
    syncWaterReflections: () => synced++,
    rebuildTarget: false,
  });

  assert.equal(mat.defines.USE_RELIEF, 1);
  assert.equal(mat.needsUpdate, true);
  assert.equal(reliefSharedScale.value, 0.016);
  assert.equal(skyUniforms.uSunDiscScale.value, 0);
  assert.equal(oceanUniforms.uWaterQuality.value, 0);
  assert.equal(bloomPass.enabled, false);
  assert.ok(cinematicPass.uniforms.uFastBloom.value > 0.3);
  assert.equal(sunLight.castShadow, false);
  assert.equal(renderer.shadowMap.enabled, false);
  assert.equal(synced, 4);
  assert.equal(resizes, 1);
  assert.equal(builds, 0);

  // Flip POM off, HIGH preset, rebuildTarget=true
  cfg.pomMode = 0;
  cfg.preset = 'HIGH';
  cfg.bloomDiv = 4;
  cfg.sunMode = 2;
  applyGraphicSettings({
    settings: cfg,
    renderer,
    scene,
    reliefSharedScale,
    skyUniforms,
    oceanUniforms,
    postfx,
    sunLight,
    rebuildTarget: true,
  });
  assert.equal(mat.defines.USE_RELIEF, undefined);
  assert.equal(reliefSharedScale.value, 0);
  assert.equal(skyUniforms.uSunDiscScale.value, 1);
  assert.equal(oceanUniforms.uWaterQuality.value, 1);
  assert.equal(bloomPass.enabled, true);
  assert.equal(cinematicPass.uniforms.uFastBloom.value, 0);
  assert.equal(builds, 1);
});

test('AudioEngine & SoundEngine expose setPauseDuck, applySettings, isBgmEnabled, isMuted, and getAudioState', () => {
  const prevAudio = globalThis.window?.AudioContext;
  const MockCtx = createAudioContextMock();
  globalThis.window = { ...(globalThis.window || {}), AudioContext: MockCtx };
  try {
    const sound = new SoundEngine({ ...defaultSettings });
    const audio = createAudioEngine(sound.settings, sound);

    assert.equal(audio.setPauseDuck(true), false); // uninitialized context
    assert.equal(audio.isBgmEnabled(), true);
    assert.equal(audio.isMuted(), false);
    assert.deepEqual(audio.getAudioState(), { bgmEnabled: true, muted: false });

    audio.init();
    assert.equal(audio.setPauseDuck(true), true);
    assert.equal(sound.bgmDuckGain.gain.value, 0.3);
    assert.equal(audio.setPauseDuck(false), true);
    assert.equal(sound.bgmDuckGain.gain.value, 1.0);

    audio.toggleBgm();
    audio.toggleMute();
    assert.deepEqual(audio.getAudioState(), { bgmEnabled: false, muted: true });
    audio.applySettings();
    audio.dispose();
  } finally {
    if (globalThis.window) globalThis.window.AudioContext = prevAudio;
  }
});
