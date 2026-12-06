import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  CLOUD_MODE,
  CLOUD_MODE_SPECS,
  PRESET_DEFAULT_CLOUD_MODE,
  resolveCloudMode,
  resolveCloudBudget,
} from '../src/core/cloudBudgets.js';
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

  const tbdrMobile = resolveCloudBudget(
    { preset: 'MOBILE', cloudMode: 2 },
    { architecture: 'tbdr', id: 'TBDR_MOBILE' }
  );
  assert.equal(tbdrMobile, CLOUD_MODE_SPECS[CLOUD_MODE.PANO_LITE]);
  assert.equal(tbdrMobile.panoUrl, 'assets/clouds/sky-clouds-pano-lite.webp');
});

test('cloudSky: GLSL snippets and ocean shadow uniform binding expose exact shader contracts', () => {
  const uniforms = {};
  bindOceanCloudShadowUniforms(uniforms);
  assert.equal(uniforms.uCloudShadowStrength, SHARED_CLOUD_UNIFORMS.uCloudShadowStrength);
  assert.match(OCEAN_CLOUD_SHADOW_FRAG_PARS, /evalOceanCloudShadow/);
  assert.match(CLOUD_PANO_SKY_GLSL, /sampleCloudPanoBand/);
  assert.match(CLOUD_PANO_SKY_GLSL, /textureGrad\(/);
  assert.match(CLOUD_PANO_SKY_GLSL, /gradeCloudPanoRgb/);
  assert.match(CLOUD_PANO_SKY_GLSL, /evalHighCirrusCeiling/);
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
    const sys = createVolumetricCloudSystem({ settings: { preset: 'HIGH', cloudMode: 2 } });
    assert.equal(pendingLoads.length, 1);
    assert.equal(pendingLoads[0].url, 'assets/clouds/sky-clouds-pano.webp');

    // Trigger normal load completion
    pendingLoads[0].onLoad(pendingLoads[0].tex);
    assert.equal(await sys.waitReady(), true);
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudPanoReady.value, 1.0);
    assert.equal(SHARED_CLOUD_UNIFORMS.uCloudPano.value, pendingLoads[0].tex);
    assert.equal(pendingLoads[0].tex.name, 'sky_clouds_pano_2048');
    assert.equal(pendingLoads[0].tex.wrapS, THREE.RepeatWrapping);
    assert.equal(pendingLoads[0].tex.wrapT, THREE.ClampToEdgeWrapping);
    assert.equal(sys.getStats().panoReady, true);

    // Re-syncing identical URL is a no-op (no duplicate TextureLoader fetch)
    sys.syncSettings({ preset: 'ULTRA', cloudMode: 3 });
    assert.equal(pendingLoads.length, 1);

    // Switch to MOBILE lite URL -> disposes previous texture and loads lite WebP
    sys.syncSettings({ preset: 'MOBILE', cloudMode: 1 });
    assert.equal(pendingLoads.length, 2);
    assert.equal(pendingLoads[1].url, 'assets/clouds/sky-clouds-pano-lite.webp');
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
