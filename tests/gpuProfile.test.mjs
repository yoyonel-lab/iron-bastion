import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GPU_PROFILE,
  GPU_PROFILE_POLICIES,
  detectGpuProfile,
  normalizeGpuProfileOverride,
  resolveSupportedMsaaSamples,
  resolveEffectiveMsaaSamples,
  shouldFallbackFxaaForMsaa,
  resolveDrsResCeiling,
  resolveAnisotropyForProfile,
  parseAaUrlOverride,
  probeWebGLGpuProfile,
  formatGpuRendererShort,
  evaluateGpuSettingsAdvice,
} from '../src/core/gpuProfile.js';
import {
  PRESETS,
  STORAGE_KEY,
  FPS_CAP_OPTIONS,
  sanitizeFpsCap,
  resolveBloomMode,
  hasSavedSettings,
  buildOptimalSettingsForGpuProfile,
} from '../src/core/settings.js';
import {
  GPU_TEXTURE_SIZE_TIERS,
  resolveProceduralTextureSize,
  resolveRockTextureSize,
  DRS_MSAA_SCALE_BUCKETS,
  quantizeMsaaDrsScale,
} from '../src/core/gpuBudgets.js';
import { createSettingsStore } from '../src/core/settingsStore.js';

test('classifies ARM Mali-G610 MC4 as TBDR_MOBILE', () => {
  const p = detectGpuProfile({
    renderer: 'ANGLE (ARM, Mali-G610 MC4, OpenGL ES 3.2)',
    maxSamples: 4,
    samplesRGBA16F: [4],
    hasMultisampledRTT: false,
    hasTimerQuery: false,
    isCoarsePointer: true,
  });
  assert.equal(p.id, GPU_PROFILE.TBDR_MOBILE);
  assert.equal(p.architecture, 'tbdr');
  assert.equal(p.family, 'mali');
  assert.equal(p.source, 'renderer');
  assert.equal(p.policy.bloomPolicy, 'kawase-non-ultra');
  assert.equal(p.policy.maxAnisotropy, 1);
  assert.equal(p.policy.allowHdrMsaaWithoutRTT, false);
});

test('classifies Adreno, PowerVR, and iOS Apple GPU as TBDR_MOBILE', () => {
  assert.equal(
    detectGpuProfile({ renderer: 'ANGLE (Qualcomm, Adreno (TM) 740, OpenGL ES 3.2)' }).family,
    'adreno'
  );
  assert.equal(detectGpuProfile({ renderer: 'PowerVR Rogue GE8320' }).family, 'powervr');
  assert.equal(detectGpuProfile({ renderer: 'Apple GPU' }).id, GPU_PROFILE.TBDR_MOBILE);
});

test('classifies Intel Iris Xe as IGPU_DESKTOP with IMR architecture', () => {
  const p = detectGpuProfile({
    renderer: 'ANGLE (Intel, Vulkan 1.4.305 (Intel(R) Iris(R) Xe Graphics (RPL-U) (0x0000A7A1)), Mesa)',
    maxSamples: 16,
    samplesRGBA16F: [16, 8, 4, 2],
    hasMultisampledRTT: false,
    hasTimerQuery: true,
    isCoarsePointer: false,
  });
  assert.equal(p.id, GPU_PROFILE.IGPU_DESKTOP);
  assert.equal(p.architecture, 'imr');
  assert.equal(p.family, 'intel-igpu');
  assert.equal(p.policy.maxAnisotropy, 8);
  assert.equal(p.policy.preferredHighAa.msaa, 0);
  assert.equal(p.policy.preferredHighAa.fxaa, true);
});

test('classifies discrete NVIDIA/AMD/Arc and Apple M-Pro/Max as DGPU_DESKTOP', () => {
  assert.equal(
    detectGpuProfile({ renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)' }).id,
    GPU_PROFILE.DGPU_DESKTOP
  );
  assert.equal(detectGpuProfile({ renderer: 'AMD Radeon RX 7800 XT' }).id, GPU_PROFILE.DGPU_DESKTOP);
  assert.equal(detectGpuProfile({ renderer: 'Intel(R) Arc(TM) A770 Graphics' }).family, 'intel-arc');
  const applePro = detectGpuProfile({ renderer: 'Apple M3 Pro' });
  assert.equal(applePro.id, GPU_PROFILE.DGPU_DESKTOP);
  assert.equal(applePro.architecture, 'tbdr');
  const appleBase = detectGpuProfile({ renderer: 'Apple M2' });
  assert.equal(appleBase.id, GPU_PROFILE.IGPU_DESKTOP);
  assert.equal(appleBase.architecture, 'tbdr');
});

test('classifies SwiftShader and llvmpipe as SOFTWARE', () => {
  const p = detectGpuProfile({ renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))' });
  assert.equal(p.id, GPU_PROFILE.SOFTWARE);
  assert.equal(p.architecture, 'software');
  assert.equal(p.policy.bloomPolicy, 'fast');
});

test('falls back cleanly under Brave Shields renderer masking', () => {
  const braveMobile = detectGpuProfile({
    renderer: 'Brave',
    maxSamples: 4,
    hasTimerQuery: false,
    isCoarsePointer: true,
  });
  assert.equal(braveMobile.id, GPU_PROFILE.TBDR_MOBILE);
  assert.equal(braveMobile.source, 'heuristic');
  assert.equal(braveMobile.family, 'masked-mobile');

  const braveDesktop = detectGpuProfile({
    renderer: 'Brave',
    maxSamples: 16,
    hasTimerQuery: true,
    isCoarsePointer: false,
  });
  assert.equal(braveDesktop.id, GPU_PROFILE.IGPU_DESKTOP);
  assert.equal(braveDesktop.source, 'heuristic');
});

test('honors explicit override aliases and ignores auto/invalid', () => {
  assert.equal(normalizeGpuProfileOverride('auto'), null);
  assert.equal(normalizeGpuProfileOverride('unknown'), null);
  assert.equal(normalizeGpuProfileOverride(null), null);
  assert.equal(normalizeGpuProfileOverride('mali'), GPU_PROFILE.TBDR_MOBILE);
  assert.equal(normalizeGpuProfileOverride('iris'), GPU_PROFILE.IGPU_DESKTOP);
  assert.equal(normalizeGpuProfileOverride('dgpu'), GPU_PROFILE.DGPU_DESKTOP);
  const forced = detectGpuProfile({ renderer: 'NVIDIA RTX 4090', override: 'tbdr' });
  assert.equal(forced.id, GPU_PROFILE.TBDR_MOBILE);
  assert.equal(forced.source, 'override');
});

test('snaps requested MSAA samples to natively supported RGBA16F sample counts', () => {
  const mali = detectGpuProfile({ renderer: 'Mali-G610 MC4', samplesRGBA16F: [4] });
  const iris = detectGpuProfile({ renderer: 'Intel Iris Xe', samplesRGBA16F: [16, 8, 4, 2] });
  assert.equal(resolveSupportedMsaaSamples(0, mali), 0);
  assert.equal(resolveSupportedMsaaSamples(2, mali), 4);
  assert.equal(resolveSupportedMsaaSamples(8, mali), 4);
  assert.equal(resolveSupportedMsaaSamples(2, iris), 2);
  assert.equal(resolveSupportedMsaaSamples(4, iris), 4);
  assert.equal(resolveSupportedMsaaSamples(2, null), 2);
});

test('computes anisotropy caps per GPU profile and preset', () => {
  const mali = detectGpuProfile({ renderer: 'Mali-G610 MC4' });
  assert.equal(resolveAnisotropyForProfile({ policy: GPU_PROFILE_POLICIES.TBDR_MOBILE }, 16), 1);
  assert.equal(resolveAnisotropyForProfile(mali, 16, 'MOBILE'), 1);
  assert.equal(resolveAnisotropyForProfile(mali, 16, 'PERFORMANCE'), 1);
  assert.equal(resolveAnisotropyForProfile(mali, 16, 'BALANCED'), 1);
  assert.equal(resolveAnisotropyForProfile(mali, 16, 'HIGH'), 4);
  assert.equal(resolveAnisotropyForProfile(mali, 16, 'ultra'), 4);
  assert.equal(resolveAnisotropyForProfile(mali, 2, 'ULTRA'), 2);
  assert.equal(resolveAnisotropyForProfile({ policy: GPU_PROFILE_POLICIES.IGPU_DESKTOP }, 16), 8);
  assert.equal(resolveAnisotropyForProfile({ policy: GPU_PROFILE_POLICIES.DGPU_DESKTOP }, 16), 16);
  assert.equal(resolveAnisotropyForProfile({ policy: GPU_PROFILE_POLICIES.DGPU_DESKTOP }, 4), 4);
});

test('parses ?aa= URL overrides cleanly', () => {
  assert.deepEqual(parseAaUrlOverride('off'), { msaa: 0, fxaa: false, specularAA: false });
  assert.deepEqual(parseAaUrlOverride('spec'), { msaa: 0, fxaa: false, specularAA: true });
  assert.deepEqual(parseAaUrlOverride('fxaa'), { msaa: 0, fxaa: true, specularAA: true });
  assert.deepEqual(parseAaUrlOverride('msaa2'), { msaa: 2, fxaa: false, specularAA: true });
  assert.deepEqual(parseAaUrlOverride('msaa4'), { msaa: 4, fxaa: false, specularAA: true });
  assert.equal(parseAaUrlOverride('invalid'), null);
  assert.equal(parseAaUrlOverride(null), null);
});

test('probes a mocked WebGL2 context and URL override safely', () => {
  const mockGl = {
    RENDERBUFFER: 0x8d41,
    RGBA16F: 0x881a,
    SAMPLES: 0x80a9,
    MAX_SAMPLES: 0x8d57,
    RENDERER: 0x1f01,
    getExtension: (name) =>
      name === 'WEBGL_debug_renderer_info'
        ? { UNMASKED_RENDERER_WEBGL: 0x9246 }
        : name === 'EXT_disjoint_timer_query_webgl2'
          ? {}
          : null,
    getParameter: (p) => (p === 0x9246 ? 'Intel(R) Iris(R) Xe Graphics' : p === 0x8d57 ? 16 : ''),
    getInternalformatParameter: () => new Int32Array([16, 8, 4, 2]),
  };
  const desktopWin = { location: { search: '' }, matchMedia: () => ({ matches: false }) };
  const p = probeWebGLGpuProfile(mockGl, desktopWin, {});
  assert.equal(p.id, GPU_PROFILE.IGPU_DESKTOP);
  assert.deepEqual(p.samplesRGBA16F, [16, 8, 4, 2]);
  assert.equal(p.hasTimerQuery, true);

  const pOverride = probeWebGLGpuProfile(
    mockGl,
    { location: { search: '?gpuProfile=tbdr' }, matchMedia: () => ({ matches: false }) },
    {}
  );
  assert.equal(pOverride.id, GPU_PROFILE.TBDR_MOBILE);
  assert.equal(pOverride.source, 'override');

  const pNull = probeWebGLGpuProfile(null, desktopWin, {});
  assert.equal(pNull.id, GPU_PROFILE.IGPU_DESKTOP);

  // Gecko/Firefox/Floorp: read gl.RENDERER directly without touching deprecated WEBGL_debug_renderer_info
  let debugExtQueried = false;
  const geckoGl = {
    RENDERER: 0x1f01,
    MAX_SAMPLES: 0x8d57,
    getExtension: (name) => {
      if (name === 'WEBGL_debug_renderer_info') debugExtQueried = true;
      return null;
    },
    getParameter: (p) => (p === 0x1f01 ? 'Intel HD Graphics, or similar' : 4),
  };
  const pGecko = probeWebGLGpuProfile(geckoGl, desktopWin, {
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:153.0) Gecko/20100101 Firefox/153.0',
  });
  assert.equal(debugExtQueried, false, 'Gecko must not query deprecated WEBGL_debug_renderer_info');
  assert.equal(pGecko.renderer, 'Intel HD Graphics, or similar');
  assert.equal(pGecko.id, GPU_PROFILE.IGPU_DESKTOP);
});

test('resolveBloomMode honors gpuProfile bloomPolicy', () => {
  const desktopWin = { matchMedia: () => ({ matches: false }) };
  const tbdr = detectGpuProfile({ renderer: 'Mali-G610 MC4' });
  const iris = detectGpuProfile({ renderer: 'Intel Iris Xe' });
  const dgpu = detectGpuProfile({ renderer: 'NVIDIA GeForce RTX 4070' });
  const sw = detectGpuProfile({ renderer: 'SwiftShader' });
  assert.equal(resolveBloomMode({ ...PRESETS.HIGH, preset: 'HIGH' }, desktopWin, tbdr), 'kawase');
  assert.equal(resolveBloomMode({ ...PRESETS.ULTRA, preset: 'ULTRA' }, desktopWin, tbdr), 'unreal');
  assert.equal(resolveBloomMode({ ...PRESETS.HIGH, preset: 'HIGH' }, desktopWin, iris), 'kawase');
  assert.equal(resolveBloomMode({ ...PRESETS.ULTRA, preset: 'ULTRA' }, desktopWin, iris), 'unreal');
  assert.equal(resolveBloomMode({ ...PRESETS.HIGH, preset: 'HIGH' }, desktopWin, dgpu), 'unreal');
  assert.equal(resolveBloomMode({ ...PRESETS.HIGH, preset: 'HIGH' }, desktopWin, sw), 'fast');
});

test('hasSavedSettings and buildOptimalSettingsForGpuProfile select platform defaults', () => {
  const emptyStorage = { getItem: () => null };
  const filledStorage = { getItem: (k) => (k === STORAGE_KEY ? '{}' : null) };
  assert.equal(hasSavedSettings(emptyStorage), false);
  assert.equal(hasSavedSettings(filledStorage), true);

  const tbdr = detectGpuProfile({ renderer: 'Mali-G610 MC4' });
  const iris = detectGpuProfile({ renderer: 'Intel Iris Xe' });
  const dgpu = detectGpuProfile({ renderer: 'NVIDIA GeForce RTX 4070' });
  const sw = detectGpuProfile({ renderer: 'SwiftShader' });

  const optTbdr = buildOptimalSettingsForGpuProfile(tbdr);
  assert.equal(optTbdr.preset, 'MOBILE');
  assert.equal(optTbdr.hudStyle, 'MINIMAL');
  assert.equal(optTbdr.gpuProfileId, GPU_PROFILE.TBDR_MOBILE);

  const optIris = buildOptimalSettingsForGpuProfile(iris);
  assert.equal(optIris.preset, 'HIGH');
  assert.equal(optIris.fxaa, true);
  assert.equal(optIris.msaa, 0);
  assert.equal(optIris.gpuProfileId, GPU_PROFILE.IGPU_DESKTOP);

  const optDgpu = buildOptimalSettingsForGpuProfile(dgpu);
  assert.equal(optDgpu.preset, 'ULTRA');
  assert.equal(optDgpu.msaa, 4);
  assert.equal(optDgpu.gpuProfileId, GPU_PROFILE.DGPU_DESKTOP);

  const optSw = buildOptimalSettingsForGpuProfile(sw);
  assert.equal(optSw.preset, 'PERFORMANCE');
  assert.equal(optSw.fxaa, false);
  assert.equal(optSw.msaa, 0);
  assert.equal(optSw.gpuProfileId, GPU_PROFILE.SOFTWARE);
});

test('settingsStore.applyGpuProfileDefaults commits domains and rebuildTarget on MSAA change', () => {
  const settings = { ...PRESETS.HIGH, preset: 'HIGH' };
  const store = createSettingsStore(settings, { persist: () => {} });
  let lastMeta = null;
  store.subscribe('graphics', (_cfg, meta) => {
    lastMeta = meta;
  });
  const dgpu = detectGpuProfile({ renderer: 'NVIDIA GeForce RTX 4070' });
  assert.equal(store.applyGpuProfileDefaults(dgpu), true);
  assert.equal(settings.preset, 'ULTRA');
  assert.equal(settings.msaa, 4);
  assert.equal(settings.gpuProfileId, GPU_PROFILE.DGPU_DESKTOP);
  assert.equal(lastMeta.rebuildTarget, true);
  assert.equal(store.applyGpuProfileDefaults(null), false);
});

test('formatGpuRendererShort and evaluateGpuSettingsAdvice produce clear GPU diagnostics', () => {
  const iris = detectGpuProfile({
    renderer: 'ANGLE (Intel, Vulkan 1.4.305 (Intel(R) Iris(R) Xe Graphics (RPL-U) (0x0000A7A1)), Mesa)',
    samplesRGBA16F: [16, 8, 4, 2],
  });
  const mali = detectGpuProfile({
    renderer: 'ANGLE (ARM, Mali-G610 MC4, OpenGL ES 3.2)',
    samplesRGBA16F: [4],
  });
  assert.equal(formatGpuRendererShort(iris), 'Intel Iris Xe Graphics (RPL-U)');
  assert.equal(formatGpuRendererShort(mali), 'ARM Mali-G610 MC4');
  assert.match(
    formatGpuRendererShort(detectGpuProfile({ renderer: 'Brave', isCoarsePointer: true })),
    /Masked GPU/
  );

  const irisOk = evaluateGpuSettingsAdvice(PRESETS.HIGH, iris, { effectiveMsaa: 0, bloomMode: 'unreal' });
  assert.equal(irisOk.level, 'ok');
  assert.equal(irisOk.recommendedPreset, 'HIGH');
  assert.match(irisOk.summary, /Unreal 5-Mip/);

  const irisWarn = evaluateGpuSettingsAdvice(PRESETS.ULTRA, iris, { effectiveMsaa: 4, bloomMode: 'unreal' });
  assert.equal(irisWarn.level, 'warn');
  assert.match(irisWarn.message, /iGPU/);

  const maliWarn = evaluateGpuSettingsAdvice(PRESETS.ULTRA, mali, { effectiveMsaa: 4, bloomMode: 'unreal' });
  assert.equal(maliWarn.level, 'warn');
  assert.match(maliWarn.message, /TBDR/);

  const maliOk = evaluateGpuSettingsAdvice({ ...PRESETS.HIGH, preset: 'HIGH' }, mali, {
    effectiveMsaa: 0,
    bloomMode: 'kawase',
  });
  assert.equal(maliOk.level, 'ok');
  assert.equal(maliOk.recommendedPreset, 'MOBILE');
  assert.match(maliOk.summary, /Kawase 2-RT/);
  assert.match(maliOk.summary, /Aniso: 4×/);

  const maliMobile = evaluateGpuSettingsAdvice({ ...PRESETS.MOBILE, preset: 'MOBILE' }, mali, {
    effectiveMsaa: 0,
    bloomMode: 'fast',
  });
  assert.match(maliMobile.summary, /Aniso: 1×/);
});

test('R4/R2 policy: coerces off-tile TBDR MSAA to 0 with FXAA fallback and exposes half-rate water policy', () => {
  const maliNoRtt = detectGpuProfile({
    renderer: 'ANGLE (ARM, Mali-G610 MC4, OpenGL ES 3.2)',
    samplesRGBA16F: [4],
    hasMultisampledRTT: false,
  });
  const maliWithRtt = detectGpuProfile({
    renderer: 'ANGLE (ARM, Mali-G610 MC4, OpenGL ES 3.2)',
    samplesRGBA16F: [4],
    hasMultisampledRTT: true,
  });
  const iris = detectGpuProfile({ renderer: 'Intel Iris Xe', samplesRGBA16F: [16, 8, 4, 2] });
  const rtx = detectGpuProfile({ renderer: 'NVIDIA RTX 4070', samplesRGBA16F: [8, 4, 2] });
  const sw = detectGpuProfile({ renderer: 'SwiftShader', samplesRGBA16F: [4] });

  assert.equal(resolveEffectiveMsaaSamples(PRESETS.ULTRA, maliNoRtt), 0);
  assert.equal(shouldFallbackFxaaForMsaa(PRESETS.ULTRA, maliNoRtt), true);
  assert.equal(resolveEffectiveMsaaSamples(PRESETS.ULTRA, maliWithRtt), 4);
  assert.equal(shouldFallbackFxaaForMsaa(PRESETS.ULTRA, maliWithRtt), false);
  assert.equal(resolveEffectiveMsaaSamples(PRESETS.ULTRA, rtx), 4);
  assert.equal(shouldFallbackFxaaForMsaa(PRESETS.ULTRA, rtx), false);
  assert.equal(resolveEffectiveMsaaSamples(PRESETS.ULTRA, sw), 0);
  assert.equal(shouldFallbackFxaaForMsaa(PRESETS.HIGH, maliNoRtt), false);
  assert.equal(resolveEffectiveMsaaSamples(PRESETS.HIGH, maliNoRtt), 0);

  assert.equal(maliNoRtt.policy.waterReflectionHalfRateNonUltra, true);
  assert.equal(iris.policy.waterReflectionHalfRateNonUltra, true);
  assert.equal(rtx.policy.waterReflectionHalfRateNonUltra, false);
  assert.equal(sw.policy.waterReflectionHalfRateNonUltra, false);
});

test('Lot P2 Render SSOT: R10a procedural texture tiers, R4b MSAA DRS buckets & R12 fpsCap sanitizer', () => {
  const mali = detectGpuProfile({ renderer: 'ANGLE (ARM, Mali-G610 MC4, OpenGL ES 3.2)' });
  const iris = detectGpuProfile({ renderer: 'Intel Iris Xe' });

  assert.equal(GPU_TEXTURE_SIZE_TIERS.compact, 128);
  assert.equal(resolveProceduralTextureSize({ preset: 'MOBILE' }, iris, false), 128);
  assert.equal(resolveProceduralTextureSize({ preset: 'PERFORMANCE' }, mali, false), 128);
  assert.equal(resolveProceduralTextureSize({ preset: 'BALANCED' }, mali, false), 128);
  assert.equal(resolveProceduralTextureSize({ preset: 'BALANCED' }, iris, true), 128);
  assert.equal(resolveProceduralTextureSize({ preset: 'HIGH' }, mali, true), 256);
  assert.equal(resolveProceduralTextureSize({ preset: 'ULTRA' }, mali, true), 256);
  assert.equal(resolveProceduralTextureSize({ preset: 'BALANCED' }, iris, false), 256);
  assert.equal(resolveRockTextureSize({ preset: 'HIGH' }, iris, false), 512);
  assert.equal(resolveRockTextureSize({ preset: 'ULTRA' }, iris, false), 512);
  assert.equal(resolveRockTextureSize({ preset: 'HIGH' }, mali, true), 256);
  assert.equal(resolveRockTextureSize({ preset: 'MOBILE' }, iris, false), 128);

  assert.deepEqual([...DRS_MSAA_SCALE_BUCKETS], [65, 80, 100, 125]);
  assert.equal(quantizeMsaaDrsScale(50), 65);
  assert.equal(quantizeMsaaDrsScale(75), 65);
  assert.equal(quantizeMsaaDrsScale(80), 80);
  assert.equal(quantizeMsaaDrsScale(95), 80);
  assert.equal(quantizeMsaaDrsScale(100), 100);
  assert.equal(quantizeMsaaDrsScale(120), 100);
  assert.equal(quantizeMsaaDrsScale(125), 125);

  assert.deepEqual([...FPS_CAP_OPTIONS], [0, 60, 90, 120]);
  assert.equal(sanitizeFpsCap(0), 0);
  assert.equal(sanitizeFpsCap('60'), 60);
  assert.equal(sanitizeFpsCap(90), 90);
  assert.equal(sanitizeFpsCap(120), 120);
  assert.equal(sanitizeFpsCap(75), 0);
  assert.equal(sanitizeFpsCap('bogus'), 0);
});

test('Fix 2 GPU supersampling guard: maxRecommendedResScale, resolveDrsResCeiling, and advice warning', () => {
  assert.equal(GPU_PROFILE_POLICIES.TBDR_MOBILE.maxRecommendedResScale, 100);
  assert.equal(GPU_PROFILE_POLICIES.IGPU_DESKTOP.maxRecommendedResScale, 100);
  assert.equal(GPU_PROFILE_POLICIES.DGPU_DESKTOP.maxRecommendedResScale, 150);
  assert.equal(GPU_PROFILE_POLICIES.SOFTWARE.maxRecommendedResScale, 100);

  const mali = detectGpuProfile({ renderer: 'Mali-G610 MC4' });
  const iris = detectGpuProfile({ renderer: 'Intel Iris Xe' });
  const rtx = detectGpuProfile({ renderer: 'NVIDIA GeForce RTX 4070' });
  const sw = detectGpuProfile({ renderer: 'SwiftShader' });

  // Caps to maxRecommendedResScale only when fpsFloor > 0
  assert.equal(resolveDrsResCeiling({ resCeiling: 125, resScale: 100, fpsFloor: 60 }, iris), 100);
  assert.equal(resolveDrsResCeiling({ resCeiling: 125, resScale: 100, fpsFloor: 60 }, mali), 100);
  assert.equal(resolveDrsResCeiling({ resCeiling: 125, resScale: 100, fpsFloor: 60 }, sw), 100);
  assert.equal(resolveDrsResCeiling({ resCeiling: 125, resScale: 100, fpsFloor: 60 }, rtx), 125);
  assert.equal(resolveDrsResCeiling({ resCeiling: 150, resScale: 100, fpsFloor: 60 }, rtx), 150);
  assert.equal(resolveDrsResCeiling({ resCeiling: 125, resScale: 100, fpsFloor: 0 }, iris), 125);
  assert.equal(resolveDrsResCeiling({ resScale: 120, fpsFloor: 60 }, iris), 100);
  assert.equal(resolveDrsResCeiling({ resCeiling: 85, fpsFloor: 60 }, iris), 85);
  assert.equal(resolveDrsResCeiling({ resCeiling: 125, fpsFloor: 60 }, null), 125);

  // Supersampling warning fires before AA-off check on capped profiles, not on dGPU at 125%
  const irisSs = evaluateGpuSettingsAdvice(
    { ...PRESETS.HIGH, msaa: 0, fxaa: false, specularAA: false, resScale: 125 },
    iris,
    { effectiveMsaa: 0, bloomMode: 'kawase' }
  );
  assert.equal(irisSs.level, 'warn');
  assert.equal(irisSs.message, 'Supersampling 125% coûteux sur Desktop iGPU (+56% pixels) — 100% recommandé');

  const irisSs110 = evaluateGpuSettingsAdvice({ ...PRESETS.HIGH, msaa: 0, resScale: 110 }, iris, {
    effectiveMsaa: 0,
    bloomMode: 'kawase',
  });
  assert.equal(irisSs110.level, 'warn');
  assert.equal(irisSs110.message, 'Supersampling 110% coûteux sur Desktop iGPU (+21% pixels) — 100% recommandé');

  const rtxSs = evaluateGpuSettingsAdvice({ ...PRESETS.ULTRA, resScale: 125 }, rtx, {
    effectiveMsaa: 4,
    bloomMode: 'unreal',
  });
  assert.equal(rtxSs.level, 'ok');

  const irisAaOff = evaluateGpuSettingsAdvice(
    { ...PRESETS.HIGH, msaa: 0, fxaa: false, specularAA: false, resScale: 100 },
    iris,
    { effectiveMsaa: 0, bloomMode: 'kawase' }
  );
  assert.equal(irisAaOff.level, 'warn');
  assert.match(irisAaOff.message, /Anti-aliasing/);
});
