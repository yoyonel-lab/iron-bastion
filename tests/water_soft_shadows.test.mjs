import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import fs from 'node:fs';
import path from 'node:path';
import { createDomMock } from './helpers/mocks.mjs';
import { buildTriangleBvh, TRI_FLAG_SOLID } from '../src/core/triangleBvh.js';
import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { pickPhaseAnchorPair, wrapCorridorZ } from '../src/graphics/staticShadows.js';
import { bakeWaterSoftShadowRows } from '../scripts/lib/bvhShadowRt.mjs';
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

test('Baker determinism, read-only manifest integrity & baker<->runtime anchor parity', () => {
  // 1. Read-only manifest & WebP integrity check (NEVER mutates repo assets)
  const manifestPath = path.resolve('assets/shadows/water_shadows.json');
  assert.ok(fs.existsSync(manifestPath), 'assets/shadows/water_shadows.json must exist');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.version, 1);
  assert.match(manifest.sourceHash, /^[0-9a-f]{16}$/);
  assert.equal(manifest.spec.width, WATER_SHADOW_SPEC.width);
  assert.equal(manifest.spec.height, WATER_SHADOW_SPEC.height);

  const keys = ['s1_p1', 's1_p2', 's2_p1', 's2_p2', 's3_p1', 's3_p2'];
  for (const k of keys) {
    const entry = manifest.maps?.[k];
    assert.ok(entry, `Manifest maps covers ${k}`);
    assert.match(entry.r8Sha256, /^[0-9a-f]{16}$/);
    assert.ok(Number.isFinite(entry.seamMae) && entry.seamMae <= 4.0, `Periodic Z-seam MAE <= 4.0 for ${k}`);
    const webpPath = path.resolve('assets/shadows', entry.file);
    assert.ok(fs.existsSync(webpPath), `WebP file exists for ${k}`);
    const buf = fs.readFileSync(webpPath);
    assert.equal(buf.length, entry.bytes);
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP');
  }

  // 2. Baker <-> Runtime anchor parity across S1/S2/S3 (proves zero scroll drift)
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  const sectors = [
    [1, spawnCorridorScenery(new THREE.Group(), mats)],
    [2, spawnCanyonScenery(new THREE.Group(), mats)],
    [3, spawnJungleScenery(new THREE.Group(), mats)],
  ];
  for (const [lvl, sceneryList] of sectors) {
    const [a1, a2] = pickPhaseAnchorPair(sceneryList);
    const expected = manifest.anchors?.[`S${lvl}`];
    assert.ok(expected, `Manifest anchors covers S${lvl}`);
    assert.ok(Math.abs(wrapCorridorZ(a1.currPos.z) - expected.anchorZ) < 1e-3);
    assert.ok(Math.abs(wrapCorridorZ(a2.currPos.z) - expected.anchorAltZ) < 1e-3);
  }

  // 3. Bit-exact determinism + soft penumbra check on synthetic BVH
  const tris = {
    count: 2,
    v0: new Float32Array([-2, 6, -2, -2, 6, -2]),
    v1: new Float32Array([2, 6, -2, 2, 6, 2]),
    v2: new Float32Array([2, 6, 2, -2, 6, 2]),
    norm: new Float32Array([0, 1, 0, 0, 1, 0]),
    flags: new Uint8Array([TRI_FLAG_SOLID, TRI_FLAG_SOLID]),
  };
  const bvhRaw = buildTriangleBvh(tris);
  const bvh = {
    nodeCount: bvhRaw.nodeCount,
    bounds: bvhRaw.bounds,
    order: bvhRaw.order,
    leftOrStart: bvhRaw.leftOrStart,
    rightOrCount: bvhRaw.rightOrCount,
    isLeaf: bvhRaw.isLeaf,
    v0: bvhRaw.tris.v0,
    v1: bvhRaw.tris.v1,
    v2: bvhRaw.tris.v2,
    flags: bvhRaw.tris.flags,
  };
  const spec = {
    width: 32,
    height: 32,
    minX: -12,
    maxX: 28,
    minZ: -12,
    spanZ: 40,
    waterY: 0,
    rays: 16,
    sunAngularRadiusDeg: 1.5,
  };
  const outA = new Uint8Array(32 * 32);
  const outB = new Uint8Array(32 * 32);
  bakeWaterSoftShadowRows(bvh, spec, 0, 32, outA);
  bakeWaterSoftShadowRows(bvh, spec, 0, 32, outB);
  assert.deepEqual(outA, outB, 'bakeWaterSoftShadowRows must be bit-identical across runs');
  assert.ok(outA.some((v) => v === 0) && outA.some((v) => v === 255) && outA.some((v) => v > 0 && v < 255));
});
