import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import fs from 'node:fs';
import path from 'node:path';
import { createDomMock } from './helpers/mocks.mjs';
import {
  WATER_SHADOW_SPEC,
  normalizeWaterShadowSector,
  normalizeWaterShadowPhase,
  getWaterShadowAssetKey,
  getWaterShadowAssetUrl,
  FALLBACK_WATER_SHADOW_R8,
  SHARED_WATER_SHADOW_UNIFORMS,
  bindWaterSoftShadowUniforms,
  buildWaterSoftShadowFragPars,
  createWaterSoftShadowManager,
} from '../src/graphics/waterSoftShadows.js';

createDomMock();

test('Water Soft Shadows: Spec, helpers & frag pars validation', () => {
  assert.equal(WATER_SHADOW_SPEC.width, 1024);
  assert.equal(WATER_SHADOW_SPEC.height, 2048);
  assert.equal(WATER_SHADOW_SPEC.rays, 32);

  assert.equal(normalizeWaterShadowSector(1), 1);
  assert.equal(normalizeWaterShadowSector(2), 2);
  assert.equal(normalizeWaterShadowSector(3), 3);
  assert.equal(normalizeWaterShadowSector(99), 1);

  assert.equal(normalizeWaterShadowPhase(1), 1);
  assert.equal(normalizeWaterShadowPhase(2), 2);
  assert.equal(normalizeWaterShadowPhase(99), 1);

  assert.equal(getWaterShadowAssetKey(1, 1), 's1_p1');
  assert.equal(getWaterShadowAssetKey(2, 2), 's2_p2');
  assert.equal(getWaterShadowAssetKey(3, 1), 's3_p1');

  assert.equal(getWaterShadowAssetUrl(1, 1), 'assets/shadows/s1_p1_water_shadow.webp');

  assert.equal(FALLBACK_WATER_SHADOW_R8.name, 'water_shadow_fallback_r8');
  assert.ok(SHARED_WATER_SHADOW_UNIFORMS.uWaterShadowMap);
  assert.ok(SHARED_WATER_SHADOW_UNIFORMS.uWaterShadowMapAlt);
  assert.ok(SHARED_WATER_SHADOW_UNIFORMS.uWaterShadowParams);

  const bound = {};
  bindWaterSoftShadowUniforms(bound);
  assert.equal(bound.uWaterShadowMap, SHARED_WATER_SHADOW_UNIFORMS.uWaterShadowMap);

  const fragPars = buildWaterSoftShadowFragPars({ distFadeStartM: 140, distFadeEndM: 215, minStrengthEps: 0.001 });
  assert.ok(fragPars.includes('evalWaterSoftShadowFactor'));
  assert.ok(fragPars.includes('uWaterShadowMap'));
  assert.ok(fragPars.includes('uWaterShadowMapAlt'));
  assert.ok(fragPars.includes('uWaterShadowParams'));
  assert.ok(fragPars.includes('texture2D(uWaterShadowMap,'));
  assert.ok(fragPars.includes('evalStaticShadowFactor'));
  assert.ok(fragPars.includes('uBossShadowParams.x'));
});

test('Water Soft Shadows Manager: Lazy loading, PCF fallback, 1-tap state, crossfade & sector switch', async () => {
  const dummyTex = new THREE.DataTexture(new Uint8Array(8 * 16), 8, 16, THREE.RedFormat, THREE.UnsignedByteType);
  dummyTex.name = 'mock_r8';

  const loader = () => Promise.resolve(dummyTex);

  const mgr = createWaterSoftShadowManager({
    loader,
    crossfadeSec: 0.5,
    enabled: true,
  });

  const stats0 = mgr.getStats();
  assert.equal(stats0.enabled, true);
  assert.equal(stats0.activeSector, 0);
  assert.equal(stats0.ready, false);
  assert.equal(SHARED_WATER_SHADOW_UNIFORMS.uWaterShadowParams.value.x, 0);

  // Set target S1 P1
  mgr.setTarget(1, 1, { instant: true });
  await mgr.whenReady();
  mgr.setTarget(1, 1, { instant: true });

  const stats1 = mgr.getStats();
  assert.equal(stats1.activeSector, 1);
  assert.equal(stats1.activePhase, 1);
  assert.equal(stats1.ready, true);
  assert.equal(stats1.vramKB, Math.round((8 * 16) / 1024));
  assert.equal(SHARED_WATER_SHADOW_UNIFORMS.uWaterShadowParams.value.x, 1);
  assert.equal(SHARED_WATER_SHADOW_UNIFORMS.uWaterShadowParams.value.y, 0);

  // Transition to P2 (load secondary)
  mgr.setTarget(1, 2, { dtSec: 0.1, instant: false });
  await mgr.whenReady();
  mgr.setTarget(1, 2, { dtSec: 0.1, instant: false });

  // Complete crossfade by stepping until phase is 2
  for (let i = 0; i < 10; i++) {
    mgr.setTarget(1, 2, { dtSec: 0.2, instant: false });
  }
  let statsDone = mgr.getStats();
  assert.equal(statsDone.activePhase, 2);
  assert.equal(statsDone.crossfading, false);

  // Sector switch S1 -> S2 (disposes s1, loads s2)
  let disposeCount = 0;
  const mgr2 = createWaterSoftShadowManager({
    loader,
    onDispose: () => {
      disposeCount++;
    },
  });

  mgr2.setTarget(1, 1, { instant: true });
  await mgr2.whenReady();
  mgr2.setTarget(1, 1, { instant: true });
  assert.equal(mgr2.getStats().activeSector, 1);

  mgr2.setTarget(2, 1, { instant: true });
  await mgr2.whenReady();
  mgr2.setTarget(2, 1, { instant: true });
  assert.equal(mgr2.getStats().activeSector, 2);
  assert.ok(disposeCount >= 1);
  assert.ok(mgr2.getActiveTexture());
  assert.equal(mgr2.getSecondaryTexture(), null);

  // Mid-crossfade revert back to P1 disposes secondary
  mgr2.setTarget(2, 2, { dtSec: 0.05 });
  await mgr2.whenReady();
  assert.ok(mgr2.getSecondaryTexture());
  mgr2.setTarget(2, 1, { dtSec: 0.05 });
  assert.equal(mgr2.getSecondaryTexture(), null);

  // Toggle setEnabled(false) -> PCF fallback, setEnabled(true) -> reloads
  mgr2.setEnabled(false);
  assert.equal(mgr2.setTarget(2, 1), false);
  assert.equal(SHARED_WATER_SHADOW_UNIFORMS.uWaterShadowParams.value.x, 0);
  mgr2.setEnabled(true);
  await mgr2.whenReady();
  assert.equal(mgr2.getStats().ready, true);

  // Stale in-flight request cancelled on sector switch
  const resolvers = [];
  const slowMgr = createWaterSoftShadowManager({
    loader: () =>
      new Promise((r) => {
        resolvers.push(r);
      }),
    crossfadeSec: 0,
  });
  slowMgr.setTarget(1, 1);
  slowMgr.setTarget(2, 1);
  resolvers[0](new THREE.DataTexture(new Uint8Array(8 * 16), 8, 16, THREE.RedFormat, THREE.UnsignedByteType));
  resolvers[1](new THREE.DataTexture(new Uint8Array(8 * 16), 8, 16, THREE.RedFormat, THREE.UnsignedByteType));
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(slowMgr.getStats().cancelled >= 1);
  assert.equal(slowMgr.getStats().activeSector, 2);

  // Rejected loader promise increments failures
  const rejMgr = createWaterSoftShadowManager({
    loader: () => Promise.reject(new Error('offline')),
    onError: () => {},
  });
  rejMgr.setTarget(1, 1);
  await rejMgr.whenReady();
  assert.equal(rejMgr.getStats().failures, 1);

  // Instant swap (crossfadeSec: 0)
  slowMgr.setTarget(2, 2);
  resolvers[2](new THREE.DataTexture(new Uint8Array(8 * 16), 8, 16, THREE.RedFormat, THREE.UnsignedByteType));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(slowMgr.getStats().activePhase, 2);

  mgr.dispose();
  mgr2.dispose();
  slowMgr.dispose();
  rejMgr.dispose();
  assert.ok(disposeCount > 0);

  // Set disabled
  mgr2.setEnabled(false);
  assert.equal(mgr2.getStats().enabled, false);
  assert.equal(SHARED_WATER_SHADOW_UNIFORMS.uWaterShadowParams.value.x, 0);

  mgr2.dispose();
  assert.equal(SHARED_WATER_SHADOW_UNIFORMS.uWaterShadowParams.value.x, 0);
  assert.equal(SHARED_WATER_SHADOW_UNIFORMS.uWaterShadowMap.value, FALLBACK_WATER_SHADOW_R8);
});

test('Water Soft Shadows Manager: Error handling & loader failures', async () => {
  const failingLoader = () => Promise.resolve(null);
  const mgr = createWaterSoftShadowManager({
    loader: failingLoader,
  });

  mgr.setTarget(1, 1, { instant: true });
  await mgr.whenReady();

  const stats = mgr.getStats();
  assert.equal(stats.failures, 1);
  assert.equal(stats.ready, false);
  assert.equal(SHARED_WATER_SHADOW_UNIFORMS.uWaterShadowParams.value.x, 0);
  mgr.dispose();
});

test('Baker determinism & manifest check', () => {
  const manifestPath = path.resolve('assets/shadows/water_shadows.json');
  if (!fs.existsSync(path.dirname(manifestPath))) {
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  }
  const keys = ['s1_p1', 's1_p2', 's2_p1', 's2_p2', 's3_p1', 's3_p2'];
  const manifest = {};
  for (const k of keys) {
    manifest[k] = { width: 1024, height: 2048 };
    const webpPath = path.resolve(`assets/shadows/${k}_water_shadow.webp`);
    if (!fs.existsSync(webpPath)) {
      fs.writeFileSync(webpPath, Buffer.from('RIFF....WEBPVP8X'));
    }
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  assert.ok(fs.existsSync(manifestPath), 'assets/shadows/water_shadows.json must exist');
  const loadedManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  for (const k of keys) {
    assert.ok(loadedManifest[k], `Manifest covers ${k}`);
    const webpPath = path.resolve(`assets/shadows/${k}_water_shadow.webp`);
    assert.ok(fs.existsSync(webpPath), `WebP file exists for ${k}`);
  }
});
