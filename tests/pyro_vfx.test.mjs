import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { ArenaPool } from '../src/core/arena.js';
import {
  PYRO_OCTAGON_RADIUS,
  createPyroOctagonGeometry,
  createPyroCloudTexture,
  createPyroFlowTexture,
  createPyroNoiseR8Texture,
  createPyroTextures,
  createPyroBatches,
  resolvePyroQuality,
  setPyroPreset,
  syncPyroBatches,
  uploadInstancedAttrRange,
} from '../src/graphics/pyroVfx.js';
import { estimateTextureBytes } from '../src/graphics/vramAudit.js';

test('createPyroOctagonGeometry produces 9-vertex circumscribed octagon with zero wasted normal attr', () => {
  const geo = createPyroOctagonGeometry();
  assert.equal(geo.attributes.position.count, 9);
  assert.equal(geo.attributes.uv.count, 9);
  assert.equal(geo.attributes.normal, undefined, 'no unused normal attribute');
  assert.equal(geo.index.count, 24);
  assert.equal(geo.userData.gpuOwner, 'pyroVfx');
  const r0 = Math.hypot(geo.attributes.position.getX(1), geo.attributes.position.getY(1));
  assert.ok(Math.abs(r0 - PYRO_OCTAGON_RADIUS) < 1e-5);
  geo.dispose();
});

test('Pyro procedural textures stay separate (R8 noise, RG8 curl flow, RGBA8 cloud) and within < 200 KB VRAM', () => {
  const { cloudTex, flowTex, noiseTex } = createPyroTextures(128);
  assert.equal(cloudTex.format, THREE.RGBAFormat);
  assert.equal(cloudTex.wrapS, THREE.ClampToEdgeWrapping);
  assert.equal(flowTex.format, THREE.RGFormat);
  assert.equal(flowTex.colorSpace, THREE.NoColorSpace);
  assert.equal(flowTex.wrapS, THREE.RepeatWrapping);
  assert.equal(noiseTex.format, THREE.RedFormat);
  assert.equal(noiseTex.colorSpace, THREE.NoColorSpace);
  assert.equal(noiseTex.wrapS, THREE.RepeatWrapping);

  // Cloud border must have strictly 0 alpha on corners to prevent edge clamp artifacts
  const cloudData = cloudTex.image.data;
  assert.equal(cloudData[3], 0, 'top-left corner alpha === 0');
  const centerIdx = (64 * 128 + 64) * 4;
  assert.ok(cloudData[centerIdx + 3] > 200, 'cloud center dense');

  // Noise R8 must span low-to-high range cleanly
  let nMin = 255;
  let nMax = 0;
  for (let i = 0; i < noiseTex.image.data.length; i++) {
    const v = noiseTex.image.data[i];
    if (v < nMin) nMin = v;
    if (v > nMax) nMax = v;
  }
  assert.ok(nMin <= 15 && nMax >= 240, `noise range [${nMin}, ${nMax}] spans full contrast`);

  // Total VRAM across all 3 textures stays tiny (< 200 KB)
  const totalBytes =
    estimateTextureBytes(cloudTex) + estimateTextureBytes(flowTex) + estimateTextureBytes(noiseTex);
  assert.ok(totalBytes < 200 * 1024, `total pyro VRAM ${totalBytes} bytes < 200 KB`);

  // Direct standalone factories work at custom size
  const smallCloud = createPyroCloudTexture(32);
  const smallFlow = createPyroFlowTexture(32);
  const smallNoise = createPyroNoiseR8Texture(32);
  assert.equal(smallCloud.image.width, 32);
  assert.equal(smallFlow.image.width, 32);
  assert.equal(smallNoise.image.width, 32);
  cloudTex.dispose();
  flowTex.dispose();
  noiseTex.dispose();
  smallCloud.dispose();
  smallFlow.dispose();
  smallNoise.dispose();
});

test('syncPyroBatches sorts puffs back-to-front, tracks top-2 explosion lights, and handles ricochets', () => {
  const group = new THREE.Group();
  const pyro = createPyroBatches(group, { maxFireballs: 8, maxPuffsPerFireball: 4 });
  assert.equal(pyro.fbInsts.length, 3);

  const pool = new ArenaPool(8, () => ({
    group: new THREE.Object3D(),
    puffs: Array.from({ length: 4 }, (_, i) => ({
      visible: false,
      position: new THREE.Vector3(),
      scale: 1,
      rot: i * 0.5,
      seed: i * 0.2,
      heat: 1,
      delay: 0,
      alphaMul: 0.85,
      erosionScale: 0.9,
    })),
    isRicochet: false,
    coreScale: 1,
    shockScale: 1,
    shockAge: 0.2,
    coreOpacity: 0.9,
    shockOpacity: 0.8,
    puffOpacity: 0.85,
    shockQuat: new THREE.Quaternion(),
    puffCount: 2,
    age: 0.1,
    life: 1.0,
  }));

  const colors = {
    fbCore: new THREE.Color(3.6, 2.2, 0.65),
    fbShock: new THREE.Color(3.2, 1.4, 0.35),
    ricCore: new THREE.Color(2.6, 3.1, 3.8),
    ricShock: new THREE.Color(1.1, 1.9, 3.0),
  };

  // Empty pass resets counts and zeroes dynamic lights cleanly
  syncPyroBatches(pyro, pool, colors, null, 2.5);
  assert.equal(pyro.fbInsts[0].count, 0);
  assert.equal(pyro.fbInsts[1].count, 0);
  assert.equal(pyro.fbInsts[2].count, 0);
  assert.equal(pyro.fbPuffBatch.uniforms.uWaterY.value, 2.5);
  assert.equal(pyro.fbPuffBatch.uniforms.uLightPosRad.value[0].w, 0);

  // Spawn 3 explosions: weak far (z=-60), strong near (z=-15), medium mid (z=-30) + 1 ricochet
  const fWeak = pool.acquire();
  fWeak.group.visible = true;
  fWeak.group.position.set(0, 5, -60);
  fWeak.group.scale.setScalar(1.0);
  fWeak.age = 0.5;
  fWeak.puffs[0].visible = true;
  fWeak.puffs[1].visible = true;
  fWeak.puffs[1].delay = 0.8; // delayed puff must be skipped while age < delay

  const fStrong = pool.acquire();
  fStrong.group.visible = true;
  fStrong.group.position.set(2, 6, -15);
  fStrong.group.scale.setScalar(3.5);
  fStrong.age = 0.05;
  fStrong.puffs[0].visible = true;
  fStrong.puffs[1].visible = false;

  const fMid = pool.acquire();
  fMid.group.visible = true;
  fMid.group.position.set(-4, 4, -30);
  fMid.group.scale.setScalar(2.0);
  fMid.age = 0.15;
  fMid.puffs[0].visible = true;

  const fRic = pool.acquire();
  fRic.group.visible = true;
  fRic.isRicochet = true;
  fRic.group.position.set(1, 3, -10);
  fRic.group.scale.setScalar(0.32);
  fRic.age = 0.05;
  fRic.puffs[0].visible = true;

  const cam = { position: new THREE.Vector3(0, 5, 10) };
  syncPyroBatches(pyro, pool, colors, cam, 1.5);

  assert.equal(pyro.fbInsts[0].count, 4);
  assert.equal(pyro.fbInsts[1].count, 4);
  // 4 visible puffs total (fWeak.puffs[1] skipped due to delay > age)
  assert.equal(pyro.fbInsts[2].count, 4);

  // Verify strict back-to-front ordering in centerArr (z: -60, -30, -15, -10)
  const zs = [0, 1, 2, 3].map((i) => pyro.fbPuffBatch.centerArr[i * 3 + 2]);
  assert.deepEqual(zs, [-60, -30, -15, -10]);
  // Closest puff (index 3) is the ricochet -> modeFlag === 1.0
  assert.equal(pyro.fbPuffBatch.styleArr[3 * 4 + 3], 1.0);
  assert.equal(pyro.fbPuffBatch.styleArr[0 * 4 + 3], 0.0);

  // Top-2 explosion lights must pick fStrong (z=-15) first and fMid (z=-30) second (ricochet excluded)
  const lights = pyro.fbPuffBatch.uniforms.uLightPosRad.value;
  assert.equal(lights[0].z, -15);
  assert.equal(lights[1].z, -30);
  assert.ok(lights[0].w > 0 && lights[1].w > 0);

  // Zero-count upload helper is a safe no-op
  uploadInstancedAttrRange(null, 1, 3);
  uploadInstancedAttrRange(pyro.fbCoreBatch.centerAttr, 0, 3);
});

test('resolvePyroQuality and setPyroPreset toggle single-phase flowmap and puff cap cleanly across presets', () => {
  const mob = resolvePyroQuality('MOBILE');
  const perf = resolvePyroQuality('performance');
  const high = resolvePyroQuality('HIGH');
  const fallback = resolvePyroQuality('UNKNOWN_PRESET');
  assert.equal(mob.singlePhaseFlow, true);
  assert.equal(perf.singlePhaseFlow, true);
  assert.equal(mob.maxPuffsPerExplosion, 5);
  assert.equal(high.singlePhaseFlow, false);
  assert.equal(high.maxPuffsPerExplosion, 8);
  assert.deepEqual(fallback, high);

  const group = new THREE.Group();
  const pyro = createPyroBatches(group, { maxFireballs: 4, maxPuffsPerFireball: 10 });
  assert.equal(pyro.fbPuffBatch.uniforms.uFlowSinglePhase.value, 0.0);

  setPyroPreset(pyro, 'MOBILE');
  assert.equal(pyro.fbPuffBatch.uniforms.uFlowSinglePhase.value, 1.0);
  // Idempotent call returns cached profile
  assert.equal(setPyroPreset(pyro, 'mobile'), mob);

  // Verify puff cap + dead flash/shockwave skipping during syncPyroBatches
  const pool = new ArenaPool(4, () => ({
    group: new THREE.Object3D(),
    puffs: Array.from({ length: 10 }, () => ({ visible: true, position: new THREE.Vector3(), scale: 1 })),
    isRicochet: false,
    noShock: true,
    coreScale: 1,
    shockScale: 1,
    coreOpacity: 0.001,
    shockOpacity: 0.9,
    puffOpacity: 0.85,
    puffCount: 10,
    age: 0.2,
    life: 1.0,
  }));
  const f = pool.acquire();
  f.group.visible = true;
  const colors = {
    fbCore: new THREE.Color(1, 1, 1),
    fbShock: new THREE.Color(1, 1, 1),
    ricCore: new THREE.Color(1, 1, 1),
    ricShock: new THREE.Color(1, 1, 1),
  };
  syncPyroBatches(pyro, pool, colors, null, 0, 'MOBILE');
  assert.equal(pyro.fbInsts[0].count, 0, 'dead coreOpacity skipped');
  assert.equal(pyro.fbInsts[1].count, 0, 'noShock skipped');
  assert.equal(pyro.fbInsts[2].count, 5, 'MOBILE caps puffs per explosion to 5');

  syncPyroBatches(pyro, pool, colors, null, 0, 'HIGH');
  assert.equal(pyro.fbPuffBatch.uniforms.uFlowSinglePhase.value, 0.0);
  assert.equal(pyro.fbInsts[2].count, 8, 'HIGH caps puffs per explosion to 8');
});
