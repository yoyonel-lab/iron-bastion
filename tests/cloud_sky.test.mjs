import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { flushMicrotasks } from './helpers/asyncWait.mjs';
import {
  CLOUD_MODE,
  CLOUD_MODE_SPECS,
  OCEAN_CLOUD_SHADOW_SPEC,
  PRESET_DEFAULT_CLOUD_MODE,
  resolveCloudMode,
  resolveCloudBudget,
  resolveWaterShadowStrength,
} from '../src/core/cloudBudgets.js';
import { SHARED_WATER_UNIFORMS, syncWaterSwellSettings } from '../src/graphics/waterShaders.js';
import {
  SHARED_CLOUD_UNIFORMS,
  OCEAN_CLOUD_SHADOW_FRAG_PARS,
  CLOUD_PANO_SKY_GLSL,
  bindOceanCloudShadowUniforms,
  createVolumetricCloudSystem,
} from '../src/graphics/cloudSky.js';

test('cloudBudgets: resolveCloudMode clamps explicit modes and falls back to preset defaults', () => {
  assert.equal(resolveCloudMode(null), CLOUD_MODE.PANO_HIGH);
  assert.equal(resolveCloudMode({ cloudMode: 0 }), CLOUD_MODE.LEGACY_2D);
  assert.equal(resolveCloudMode({ cloudMode: '3' }), CLOUD_MODE.PANO_ULTRA);
  assert.equal(resolveCloudMode({ cloudMode: 99 }), CLOUD_MODE.PANO_ULTRA);
  assert.equal(resolveCloudMode({ cloudMode: -5 }), CLOUD_MODE.LEGACY_2D);
  assert.equal(resolveCloudMode({ preset: 'MOBILE' }), PRESET_DEFAULT_CLOUD_MODE.MOBILE);
  assert.equal(resolveCloudMode({ preset: 'PERFORMANCE' }), PRESET_DEFAULT_CLOUD_MODE.PERFORMANCE);
  assert.equal(resolveCloudMode({ preset: 'BALANCED' }), PRESET_DEFAULT_CLOUD_MODE.BALANCED);
  assert.equal(resolveCloudMode({ preset: 'HIGH' }), PRESET_DEFAULT_CLOUD_MODE.HIGH);
  assert.equal(resolveCloudMode({ preset: 'ULTRA' }), PRESET_DEFAULT_CLOUD_MODE.ULTRA);
  assert.equal(resolveCloudMode({ preset: 'UNKNOWN' }), CLOUD_MODE.PANO_HIGH);
});

test('cloudBudgets: resolveCloudBudget enforces TBDR mobile lite tier and respects Legacy 2D off', () => {
  const legacy = resolveCloudBudget({ cloudMode: 0 });
  assert.equal(legacy.enabled, false);
  assert.equal(legacy.panoUrl, '');
  assert.equal(legacy.oceanShadows, false);

  const high = resolveCloudBudget({ preset: 'HIGH', cloudMode: 2 }, { architecture: 'imr', id: 'DGPU_DESKTOP' });
  assert.equal(high, CLOUD_MODE_SPECS[CLOUD_MODE.PANO_HIGH]);
  assert.equal(high.panoUrl, 'assets/clouds/sky-clouds-pano.webp');
  assert.equal(high.anisotropy, 2);
  assert.equal(high.fineCirrus, false);
  assert.equal(high.silverLiningBoost, 1.0);
  assert.ok(high.vramEstimateBytes > 5_000_000);

  const ultra = resolveCloudBudget({ preset: 'ULTRA', cloudMode: 3 }, { architecture: 'imr', id: 'DGPU_DESKTOP' });
  assert.equal(ultra, CLOUD_MODE_SPECS[CLOUD_MODE.PANO_ULTRA]);
  assert.equal(ultra.anisotropy, 4);
  assert.equal(ultra.fineCirrus, true);
  assert.equal(ultra.silverLiningBoost, 1.28);

  const tbdrMobile = resolveCloudBudget(
    { preset: 'MOBILE', cloudMode: 2 },
    { architecture: 'tbdr', id: 'TBDR_MOBILE' }
  );
  assert.equal(tbdrMobile, CLOUD_MODE_SPECS[CLOUD_MODE.PANO_LITE]);
  assert.equal(tbdrMobile.panoUrl, 'assets/clouds/sky-clouds-pano-lite.webp');
  assert.equal(tbdrMobile.anisotropy, 1);
  assert.ok(tbdrMobile.vramEstimateBytes > 1_000_000 && tbdrMobile.vramEstimateBytes < 2_000_000);
});

test('cloudSky: GLSL snippets and ocean shadow uniform binding expose exact shader contracts', () => {
  const uniforms = {};
  bindOceanCloudShadowUniforms(uniforms);
  assert.equal(uniforms.uCloudShadowStrength, SHARED_CLOUD_UNIFORMS.uCloudShadowStrength);
  assert.match(OCEAN_CLOUD_SHADOW_FRAG_PARS, /evalOceanCloudShadow/);
  assert.match(OCEAN_CLOUD_SHADOW_FRAG_PARS, /p\.y -= scrollZ;/);
  assert.doesNotMatch(OCEAN_CLOUD_SHADOW_FRAG_PARS, /scrollZ \* 0\./);
  assert.match(OCEAN_CLOUD_SHADOW_FRAG_PARS, /const float CLOUD_TWO_PI =/);
  assert.match(OCEAN_CLOUD_SHADOW_FRAG_PARS, /mod\(p\.y \* 0\.024, CLOUD_TWO_PI\)/);
  assert.match(CLOUD_PANO_SKY_GLSL, /sampleCloudPanoBand/);
  assert.match(CLOUD_PANO_SKY_GLSL, /textureGrad\(/);
  assert.match(CLOUD_PANO_SKY_GLSL, /gradeCloudPanoRgb/);
  assert.match(CLOUD_PANO_SKY_GLSL, /evalHighCirrusCeiling/);
  assert.match(CLOUD_PANO_SKY_GLSL, /uCloudMode > 2\.5/);
});

test('cloudSky: createVolumetricCloudSystem handles headless Node boot, TextureLoader lifecycle, races, errors, and dispose', async () => {
  // 1. Headless (no global Image): graceful no-op texture load
  const headless = createVolumetricCloudSystem({ settings: { preset: 'HIGH', cloudMode: 2 } });
  assert.equal(await headless.waitReady(), false);
  assert.deepEqual(headless.getRenderTargets(), []);
  assert.equal(headless.getSunCloudTransmittance(), 1.0);
  headless.update();
  headless.resetHistory();
  headless.dispose();

  // 2. Simulated browser TextureLoader with async callbacks (success, stale race, error)
  const origImage = globalThis.Image;
  const origLoad = THREE.TextureLoader.prototype.load;
  const pendingLoads = [];
  let disposedCount = 0;

  globalThis.Image = class FakeImage {};
  THREE.TextureLoader.prototype.load = function fakeLoad(url, onLoad, _onProgress, onError) {
    const tex = new THREE.Texture();
    const origDispose = tex.dispose.bind(tex);
    tex.dispose = () => {
      disposedCount++;
      origDispose();
    };
    pendingLoads.push({ url, tex, onLoad, onError });
    return tex;
  };

  try {
    const sys = createVolumetricCloudSystem({
      settings: { preset: 'HIGH', cloudMode: 2 },
      maxAnisotropy: 8,
      resolvePanoUrl: (u) => `/base/${u}`,
    });
    assert.equal(pendingLoads.length, 1);
    assert.equal(pendingLoads[0].url, '/base/assets/clouds/sky-clouds-pano.webp');

    // Trigger normal load completion
    pendingLoads[0].onLoad(pendingLoads[0].tex);
    assert.equal(await sys.waitReady(), true);
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudPanoReady.value, 1.0);
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudPano.value, pendingLoads[0].tex);
    assert.equal(pendingLoads[0].tex.name, 'sky_clouds_pano_2048');
    assert.equal(pendingLoads[0].tex.wrapS, THREE.RepeatWrapping);
    assert.equal(pendingLoads[0].tex.wrapT, THREE.ClampToEdgeWrapping);
    assert.equal(pendingLoads[0].tex.anisotropy, 2);
    assert.equal(sys.getStats().panoReady, true);
    assert.equal(sys.getStats().anisotropy, 2);
    assert.ok(sys.getStats().vramEstimateBytes > 5_000_000);

    // Re-syncing identical URL to ULTRA updates anisotropy live (2 -> 4) without reloading texture
    sys.syncSettings({ preset: 'ULTRA', cloudMode: 3 });
    assert.equal(pendingLoads.length, 1);
    assert.equal(pendingLoads[0].tex.anisotropy, 4);
    assert.equal(sys.getStats().anisotropy, 4);

    // Switch to MOBILE lite URL -> disposes previous texture and loads lite WebP
    sys.syncSettings({ preset: 'MOBILE', cloudMode: 1 });
    assert.equal(pendingLoads.length, 2);
    assert.equal(pendingLoads[1].url, '/base/assets/clouds/sky-clouds-pano-lite.webp');
    const staleLoad = pendingLoads[1];

    // Switch to Legacy 2D (off) BEFORE lite finishes loading -> stale callback must dispose & return false
    sys.syncSettings({ preset: 'HIGH', cloudMode: 0 });
    assert.equal(sys.getStats().enabled, false);
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudPanoReady.value, 0.0);
    staleLoad.onLoad(staleLoad.tex);
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudPanoReady.value, 0.0);

    // Re-enable and simulate load error
    sys.syncSettings({ preset: 'MOBILE', cloudMode: 1 });
    assert.equal(pendingLoads.length, 3);
    pendingLoads[2].onError(new Error('network fail'));
    assert.equal(await sys.waitReady(), false);

    // Load lite cleanly to verify lite texture naming
    sys.syncSettings({ preset: 'HIGH', cloudMode: 0 });
    sys.syncSettings({ preset: 'MOBILE', cloudMode: 1 });
    pendingLoads[3].onLoad(pendingLoads[3].tex);
    assert.equal(await sys.waitReady(), true);
    assert.equal(pendingLoads[3].tex.name, 'sky_clouds_pano_1024');

    sys.dispose();
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudPano.value, null);
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudPanoReady.value, 0.0);
    assert.ok(disposedCount >= 4, `expected >= 4 disposes, got ${disposedCount}`);
  } finally {
    THREE.TextureLoader.prototype.load = origLoad;
    if (origImage === undefined) delete globalThis.Image;
    else globalThis.Image = origImage;
  }
});

test('cloudSky debug view modes (0..3), splitPx, and recalibrated ocean shadow strength', () => {
  const sys = createVolumetricCloudSystem({ settings: { preset: 'HIGH', cloudMode: 2 } });
  try {
    assert.equal(sys.getDebugMode(), 0);
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudShadowStrength.value, OCEAN_CLOUD_SHADOW_SPEC.defaultStrength);
    assert.equal(sys.getStats().oceanShadowStrength, OCEAN_CLOUD_SHADOW_SPEC.defaultStrength);
    assert.ok(
      OCEAN_CLOUD_SHADOW_SPEC.defaultStrength >= 0.2 && OCEAN_CLOUD_SHADOW_SPEC.defaultStrength <= 0.42,
      'Cloud shadow base strength must stay balanced on open water'
    );
    assert.ok(
      OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault >= 0.45 && OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault <= 0.75,
      'Unified WATER SHADOWS default must avoid harsh ink-black water'
    );

    sys.setDebugMode(2);
    assert.equal(sys.getDebugMode(), 2);
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudDebug.value, 2);
    assert.equal(sys.getStats().debugMode, 2);

    sys.setDebugMode(99);
    assert.equal(sys.getDebugMode(), 3);
    sys.setDebugMode(-5);
    assert.equal(sys.getDebugMode(), 0);

    sys.setDebugSplitPx(960);
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudDebugSplitPx.value, 960);
    sys.setDebugSplitPx(0);
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudDebugSplitPx.value, 960);

    sys.syncSettings({ preset: 'MOBILE', cloudMode: 1 });
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudShadowStrength.value, 0.0);
    assert.equal(sys.getStats().oceanShadowStrength, 0.0);

    // Unified WATER SHADOWS global attenuator (0.00..1.00, default 0.60)
    assert.equal(resolveWaterShadowStrength(null), OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault);
    assert.equal(resolveWaterShadowStrength({ waterShadowStrength: 0 }), 0.0);
    assert.equal(resolveWaterShadowStrength({ waterShadowStrength: 0.6 }), 0.6);
    assert.equal(resolveWaterShadowStrength({ waterShadowStrength: 5.0 }), 1.0);
    assert.equal(resolveWaterShadowStrength({ waterShadowStrength: -2.0 }), 0.0);
    assert.equal(
      resolveWaterShadowStrength({ waterShadowStrength: 'bad' }),
      OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault
    );
    assert.equal(
      resolveWaterShadowStrength({ waterShadowStrength: '' }),
      OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault
    );
    assert.equal(
      resolveWaterShadowStrength({ waterShadowStrength: '  ' }),
      OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault
    );

    sys.syncSettings({ preset: 'HIGH', cloudMode: 2, waterShadowStrength: 0.6 });
    assert.equal(sys.getStats().waterShadowStrength, 0.6);
    assert.equal(
      sys.getStats().effectiveOceanShadowStrength,
      +(OCEAN_CLOUD_SHADOW_SPEC.defaultStrength * 0.6).toFixed(3)
    );
    sys.syncSettings({ preset: 'HIGH', cloudMode: 2, waterShadowStrength: 0 });
    assert.equal(sys.getStats().effectiveOceanShadowStrength, 0);

    syncWaterSwellSettings({ waterShadowStrength: 0.0 });
    assert.equal(SHARED_WATER_UNIFORMS.uWaterShadowStrength.value, 0.0);
    syncWaterSwellSettings({ waterShadowStrength: 1.0 });
    assert.equal(SHARED_WATER_UNIFORMS.uWaterShadowStrength.value, 1.0);
    syncWaterSwellSettings({});
    assert.equal(SHARED_WATER_UNIFORMS.uWaterShadowStrength.value, OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault);
  } finally {
    sys.setDebugMode(0);
    sys.dispose();
  }
});

test('cloudSky consumes window.__CLOUD_PANO_PRELOAD__ image directly when URL matches', async () => {
  const prevWin = globalThis.window;
  const prevImage = globalThis.Image;
  const fakeImg = { width: 1024, height: 512 };
  globalThis.Image = function MockImage() {};
  globalThis.window = {
    __CLOUD_PANO_PRELOAD__: {
      url: 'assets/clouds/sky-clouds-pano.webp',
      promise: Promise.resolve(fakeImg),
    },
  };
  const sys = createVolumetricCloudSystem({ settings: { preset: 'HIGH', cloudMode: 2 } });
  try {
    await flushMicrotasks();
    assert.equal(sys.getStats().panoReady, true);
    assert.equal(globalThis.window.__CLOUD_PANO_PRELOAD__, null);
  } finally {
    sys.dispose();
    if (prevImage === undefined) delete globalThis.Image;
    else globalThis.Image = prevImage;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});
