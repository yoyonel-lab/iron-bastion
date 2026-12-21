import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { ArenaPool } from '../src/core/arena.js';
import {
  PYRO_OCTAGON_RADIUS,
  PYRO_PALETTE,
  SHARED_BLAST_WAVE_STATE,
  SHARED_EXPLO_LIGHT_UNIFORMS,
  SHARED_SHIP_EXPLO_LIGHT_UNIFORMS,
  bindExploLightUniforms,
  createPyroOctagonGeometry,
  createPyroCloudTexture,
  createPyroFlowTexture,
  createPyroNoiseR8Texture,
  createPyroTextures,
  createPyroBatches,
  emitPyroSmoke,
  emitPyroSparks,
  pushPyroFlame,
  resetPyroContinuous,
  resolvePyroQuality,
  setPyroPreset,
  setPyroSmokeBrightness,
  setPyroSmokeOpacity,
  stepPyroContinuous,
  syncPyroBatches,
  uploadInstancedAttrRange,
} from '../src/graphics/pyroVfx.js';
import {
  GPU_OCEAN_GRID_TIERS,
  GPU_PYRO_BUDGETS,
  GPU_STAGE_BUDGETS,
  resolveOceanGridTier,
  resolvePyroBudget,
} from '../src/core/gpuBudgets.js';
import { estimateTextureBytes } from '../src/graphics/vramAudit.js';
import { applyInterpolatedTransforms } from '../src/graphics/GraphicEngine.js';
import { createGameState } from '../src/gameplay/state.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createCombatSystem } from '../src/gameplay/combatSystem.js';
import { SIM_EVENT, createOutbox } from '../src/core/outbox.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';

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

test('Lot Pyro-2 continuous sparks, smoke trails & procedural flames run 0-GC within preset budgets', () => {
  assert.equal(resolvePyroBudget('ULTRA'), GPU_PYRO_BUDGETS.ULTRA);
  assert.equal(resolvePyroBudget('MOBILE').maxSparks, 72);
  assert.equal(resolvePyroBudget('MOBILE').maxRenderedPuffs, 160);
  assert.equal(resolvePyroBudget('HIGH').maxRenderedPuffs, 320);

  const group = new THREE.Group();
  const pyro = createPyroBatches(group, { maxFireballs: 4, maxPuffsPerFireball: 6 });
  assert.equal(pyro.fbInsts.length, 3, 'fbInsts stays length 3 for backward contract');
  assert.equal(pyro.pyroExtraInsts.length, 2, 'spark + flame batches exposed cleanly');
  assert.equal(pyro.fbSparkBatch.inst.material.customProgramCacheKey(), 'pyro-unified-v1');
  assert.equal(pyro.fbFlameBatch.inst.material.customProgramCacheKey(), 'pyro-unified-v1');

  const emptyPool = new ArenaPool(4, () => ({ group: new THREE.Object3D(), puffs: [] }));
  const colors = {
    fbCore: new THREE.Color(1, 1, 1),
    fbShock: new THREE.Color(1, 1, 1),
    ricCore: new THREE.Color(1, 1, 1),
    ricShock: new THREE.Color(1, 1, 1),
  };

  // Emit hot sparks, cold steel sparks, continuous smoke trails, and procedural flames
  emitPyroSparks(pyro, new THREE.Vector3(0, 6, -12), 10, { hot: true, speed: 18, life: 0.5 });
  emitPyroSparks(pyro, new THREE.Vector3(1, 6, -12), 6, { hot: false, speed: 24, life: 0.4 });
  emitPyroSmoke(pyro, new THREE.Vector3(-2, 5, -18), { size: 1.4, life: 1.2, heat: 0.25 });
  emitPyroSmoke(pyro, new THREE.Vector3(-2, 7, -14), { size: 1.2, life: 1.2, heat: 0.15 });
  pushPyroFlame(pyro, new THREE.Vector3(-9, 14, -20), { width: 1.5, height: 4.2, phase: 1.1 });

  stepPyroContinuous(pyro, 0.04, 40, 0);
  assert.equal(pyro.continuous.activeSparkCount, 16);
  assert.equal(pyro.continuous.activeTrailCount, 2);

  syncPyroBatches(pyro, emptyPool, colors, { position: new THREE.Vector3(0, 8, 12) }, 0, 'HIGH');
  assert.equal(pyro.fbSparkBatch.inst.count, 16, 'all active sparks uploaded');
  assert.equal(pyro.fbFlameBatch.inst.count, 1, 'per-frame flame uploaded');
  assert.equal(pyro.continuous.flameCount, 0, 'per-frame flame buffer resets after upload');
  assert.equal(pyro.fbPuffBatch.inst.count, 2, 'continuous smoke merges into fbPuffBatch (+0 DC)');

  // Sparks submerged below waterY extinguish immediately
  emitPyroSparks(pyro, new THREE.Vector3(0, -1, -10), 4, { hot: true, life: 1.0, jitter: 0 });
  stepPyroContinuous(pyro, 0.016, 30, 0);
  assert.equal(pyro.continuous.activeSparkCount, 16, 'underwater sparks extinguished');

  // Reset clears all active Lot Pyro-2 state
  resetPyroContinuous(pyro);
  assert.equal(pyro.continuous.activeSparkCount, 0);
  assert.equal(pyro.continuous.activeTrailCount, 0);
  syncPyroBatches(pyro, emptyPool, colors, null, 0, 'MOBILE');
  assert.equal(pyro.fbSparkBatch.inst.count, 0);
  assert.equal(pyro.fbFlameBatch.inst.count, 0);

  // Edge branches: null guards, dt <= 0, inheritVel, smoke expiry, flame cap enforcement
  resetPyroContinuous(null);
  emitPyroSparks(pyro, null, 5);
  emitPyroSparks(pyro, new THREE.Vector3(), 0);
  emitPyroSmoke(pyro, null);
  pushPyroFlame(pyro, null);
  stepPyroContinuous(pyro, 0, 30, 0);
  emitPyroSparks(pyro, new THREE.Vector3(0, 8, -10), 4, {
    inheritVel: new THREE.Vector3(2, 1, -5),
    jitter: 0.2,
    spread: 0.8,
  });
  emitPyroSmoke(pyro, new THREE.Vector3(0, 6, -12), {
    vx: 1,
    vy: 2,
    vz: -1,
    life: 0.08,
    jitter: 0.2,
    spread: 1.0,
    growRate: 1.5,
    alphaMul: 0.5,
    erosionScale: 0.88,
  });
  // Step past smoke life so trail expiry branch runs
  stepPyroContinuous(pyro, 0.05, 30, 0);
  stepPyroContinuous(pyro, 0.05, 30, 0);
  assert.equal(pyro.continuous.activeTrailCount, 0, 'expired trail puffs deactivated cleanly');
  // Fill flames past MOBILE cap (24) to exercise cap guard
  for (let i = 0; i < 30; i++) {
    pushPyroFlame(pyro, new THREE.Vector3(i, 4, -15), {
      width: 1.2,
      height: 3.0,
      phase: i * 0.2,
      intensity: 1.1,
      tiltX: 0.2,
      tiltZ: 0.1,
      heatTint: 0.9,
      alphaMul: 0.85,
    });
  }
  assert.equal(pyro.continuous.flameCount, 24, 'MOBILE caps per-frame flames to 24');
  // Test default options fallback paths & live smokeBrightness override
  emitPyroSparks(pyro, new THREE.Vector3(0, 5, -10), 2);
  emitPyroSmoke(pyro, new THREE.Vector3(0, 5, -10));
  pushPyroFlame(pyro, new THREE.Vector3(0, 5, -10));
  syncPyroBatches(pyro, emptyPool, colors, null, 0, 'HIGH', 0.52);
  assert.ok(Math.abs(pyro.fbPuffBatch.uniforms.uSmokeTint.value.x - 0.52) < 1e-5);
  syncPyroBatches(pyro, emptyPool, colors, null, 0, 'HIGH', Number.NaN);
  assert.ok(Math.abs(pyro.fbPuffBatch.uniforms.uSmokeTint.value.x - 0.4) < 1e-5);
});

test('Lot Pyro-3 palettes, ocean dynamic lights & Nova/Boss blast-wave distortion sync cleanly', () => {
  const group = new THREE.Group();
  const pyro = createPyroBatches(group, { maxFireballs: 4, maxPuffsPerFireball: 4 });
  const targetUniforms = {};
  bindExploLightUniforms(targetUniforms);
  bindExploLightUniforms(null);
  assert.equal(targetUniforms.uExploLightPosRad, SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightPosRad);

  const pool = new ArenaPool(4, () => ({
    group: new THREE.Object3D(),
    puffs: Array.from({ length: 4 }, () => ({ visible: true, position: new THREE.Vector3(), scale: 1 })),
    isRicochet: false,
    palette: 0,
    noShock: false,
    coreScale: 1,
    shockScale: 1,
    coreOpacity: 0.9,
    shockOpacity: 0.85,
    puffOpacity: 0.9,
    puffCount: 2,
    age: 0.1,
    life: 1.35,
  }));
  const colors = {
    fbCore: new THREE.Color(3.6, 2.2, 0.65),
    fbShock: new THREE.Color(3.2, 1.4, 0.35),
    ricCore: new THREE.Color(2.6, 3.1, 3.8),
    ricShock: new THREE.Color(1.1, 1.9, 3.0),
  };

  // Nova Bomb (scale 4.8, palette NOVA_CYAN) + Boss S3 (scale 2.2, palette BOSS_CRIMSON)
  const fNova = pool.acquire();
  fNova.group.visible = true;
  fNova.group.position.set(0, 5, -40);
  fNova.group.scale.setScalar(4.8);
  fNova.palette = PYRO_PALETTE.NOVA_CYAN;
  fNova.age = 0.12;

  const fBoa = pool.acquire();
  fBoa.group.visible = true;
  fBoa.group.position.set(6, 4, -22);
  fBoa.group.scale.setScalar(2.2);
  fBoa.palette = PYRO_PALETTE.BOSS_CRIMSON;
  fBoa.age = 0.18;

  syncPyroBatches(pyro, pool, colors, { position: new THREE.Vector3(0, 8, 12) }, 0, 'HIGH');
  // Nova is brighter (scale 4.8) -> slot 0 cyan ocean light + active blast wave
  assert.ok(SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightPosRad.value[0].w > 0);
  assert.ok(
    SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightCol.value[0].z > SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightCol.value[0].x,
    'Nova cyan light dominates blue channel'
  );
  assert.ok(
    SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightCol.value[1].x > SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightCol.value[1].y,
    'Boss S3 crimson light dominates red/magenta channels'
  );
  assert.equal(SHARED_BLAST_WAVE_STATE.active, true, 'Nova Bomb activates radial PostFX blast wave');
  assert.ok(SHARED_BLAST_WAVE_STATE.strength > 0.3);
  // Check modeFlag encoding in puff styleArr (2.0 = Nova Cyan, 3.0 = Boss Crimson)
  const flags = [0, 1, 2, 3].map((i) => pyro.fbPuffBatch.styleArr[i * 4 + 3]);
  assert.ok(flags.includes(2.0) && flags.includes(3.0));
  // Nova Bomb giant scale (4.8) is softly clamped so puff radius stays well below raw 4.8 * 1.22 (~5.86)
  const novaIdx = flags.indexOf(2.0);
  const novaRadius = pyro.fbPuffBatch.metaArr[novaIdx * 4];
  assert.ok(novaRadius > 4.2 && novaRadius < 5.2, `expected soft-clamped Nova radius, got ${novaRadius}`);

  // Dense multi-explosion bursts keep 2-phase flowmap stable on HIGH (zero mid-animation pop) & 1-phase on MOBILE
  const denseGroup = new THREE.Group();
  const densePyro = createPyroBatches(denseGroup, { maxFireballs: 24, maxPuffsPerFireball: 8 });
  const densePool = new ArenaPool(24, () => ({
    group: new THREE.Object3D(),
    puffs: Array.from({ length: 8 }, () => ({ visible: true, position: new THREE.Vector3(), scale: 1 })),
    isRicochet: false,
    palette: 0,
    noShock: true,
    coreScale: 1,
    shockScale: 1,
    coreOpacity: 0.5,
    shockOpacity: 0,
    puffOpacity: 0.9,
    puffCount: 8,
    age: 0.1,
    life: 1.0,
  }));
  for (let i = 0; i < 12; i++) {
    const item = densePool.acquire();
    item.group.visible = true;
    item.group.position.set(i * 2, 5, -20 - i);
  }
  syncPyroBatches(densePyro, densePool, colors, { position: new THREE.Vector3(0, 8, 12) }, 0, 'HIGH');
  assert.equal(densePyro.fbPuffBatch.inst.count, 96, 'HIGH renders full 12x8=96 burst puffs without truncation');
  assert.equal(densePyro.fbPuffBatch.uniforms.uFlowSinglePhase.value, 0.0, 'HIGH keeps stable 2-phase flowmap');
  syncPyroBatches(densePyro, densePool, colors, { position: new THREE.Vector3(0, 8, 12) }, 0, 'MOBILE');
  assert.equal(densePyro.fbPuffBatch.inst.count, 60, 'MOBILE scales per-explosion puffs (12x5=60)');
  assert.equal(densePyro.fbPuffBatch.uniforms.uFlowSinglePhase.value, 1.0, 'MOBILE uses 1-phase flowmap');
});

test('PR #53 audit regressions: boss shieldGens fire, zero worldSpeed arena drift & blast splash cooldown reset', () => {
  const { state, kin } = createGameState();
  forceGameState(state, GAME_STATE.BOSS_PLAY);
  state.worldSpeed = 0;
  state.plateauY = 0;
  const arwing = createArwingRig();
  const group = new THREE.Group();
  const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const arenas = createWorldArenas(group, { venomMap: tex, armorMap: tex });

  let steppedSpeed = -1;
  let pushedFlames = 0;
  let emittedSmoke = 0;
  let emittedSparks = 0;
  const origStep = arenas.stepPyroContinuous;
  const origFlame = arenas.pushPyroFlame;
  const origSmoke = arenas.emitPyroSmoke;
  const origSparks = arenas.emitPyroSparks;
  arenas.stepPyroContinuous = (dt, spd, wy) => {
    steppedSpeed = spd;
    origStep(dt, spd, wy);
  };
  arenas.pushPyroFlame = (pos, opts) => {
    pushedFlames++;
    origFlame(pos, opts);
  };
  arenas.emitPyroSmoke = (pos, opts) => {
    emittedSmoke++;
    origSmoke(pos, opts);
  };
  arenas.emitPyroSparks = (pos, cnt, opts) => {
    emittedSparks += cnt;
    origSparks(pos, cnt, opts);
  };

  const bossRoot = new THREE.Group();
  bossRoot.visible = true;
  const genGroup = new THREE.Group();
  genGroup.position.set(4, 9, -40);
  bossRoot.add(genGroup);
  bossRoot.updateMatrixWorld(true);
  const mockBoss = { root: bossRoot, shieldGens: [{ alive: false, group: genGroup }] };

  const camera = new THREE.PerspectiveCamera();
  camera.setFocalLength(20);
  applyInterpolatedTransforms({
    alpha: 1,
    liveTime: 2.0,
    state,
    kin,
    arwing,
    boss: mockBoss,
    camera,
    orbitControls: { enabled: false, update() {} },
    sceneryList: [],
    speedLines: null,
    arenas,
    renderDt: 0.2,
  });

  assert.equal(steppedSpeed, 0, 'Boss arena worldSpeed=0 must not fallback to 30 u/s ghost drift');
  assert.equal(pushedFlames, 1, 'Destroyed boss shieldGen must emit continuous flame');
  assert.equal(emittedSmoke, 1, 'Destroyed boss shieldGen must emit continuous smoke');
  assert.ok(emittedSparks >= 3, 'Destroyed boss shieldGen must emit sparks');
  assert.equal(resolvePyroBudget('MOBILE').maxOceanLights, 1, 'MOBILE caps ocean lights to 1');
  assert.equal(resolvePyroBudget('HIGH').maxOceanLights, 2, 'HIGH allows 2 ocean lights');

  // Verify Oil Rig flame cull boundary (z=30 emitted vs z=35 culled behind camera)
  const makeRig = (z) => {
    const mesh = new THREE.Group();
    mesh.position.set(0, 0, z);
    const flareFlame = new THREE.Object3D();
    flareFlame.position.set(0, 8, 0);
    const strobe = new THREE.Object3D();
    mesh.add(flareFlame, strobe);
    mesh.userData = { flareFlame, strobe, puffs: [] };
    return {
      kind: 'oilrig',
      mesh,
      prevPos: new THREE.Vector3(0, 0, z),
      currPos: new THREE.Vector3(0, 0, z),
      active: true,
    };
  };
  const flamesBeforeRig = pushedFlames;
  applyInterpolatedTransforms({
    alpha: 1,
    liveTime: 2.1,
    state,
    kin,
    arwing,
    camera,
    orbitControls: { enabled: false, update() {} },
    sceneryList: [makeRig(30), makeRig(35)],
    speedLines: null,
    arenas,
    renderDt: 0.016,
  });
  assert.equal(pushedFlames - flamesBeforeRig, 1, 'Oil Rig emits flame at z=30 and culls behind camera at z=35');

  // Verify lastBlastSplashAt resets cleanly in resetInternalState() after simTime rewind (Retry / replay seek)
  const outbox = createOutbox(64);
  const countSplashes = () => {
    let n = 0;
    outbox.drain((ev) => {
      if (ev.type === SIM_EVENT.VFX_WATER_SPLASH) n++;
    });
    return n;
  };
  const combat = createCombatSystem({
    state,
    kin,
    fsm: state.fsm,
    arenas,
    outbox,
    physicsEngine: {},
    getActiveBoss: () => mockBoss,
  });
  state.level = 1;
  state.simTime = 42.0;
  combat.spawnFireball(new THREE.Vector3(0, 2.0, -25), 1.0, false, false);
  assert.equal(countSplashes(), 1, 'Initial low-altitude explosion emits water splash');

  // Rewind simTime to 0 as on Retry Sector / replay seek -> resetInternalState must clear cooldown
  state.simTime = 0.05;
  combat.resetInternalState();
  combat.spawnFireball(new THREE.Vector3(0, 2.0, -25), 1.0, false, false);
  assert.equal(countSplashes(), 1, 'resetInternalState clears lastBlastSplashAt so post-rewind splash fires');

  // Verify widened smokeBrightness (0.05 black -> 0.95 white) & live smokeOpacity (0.25 translucent -> 1.40 dense)
  const smokePyro = createPyroBatches(new THREE.Group(), { maxFireballs: 2, maxPuffsPerFireball: 4 });
  setPyroSmokeBrightness(smokePyro, 0.01);
  assert.ok(
    Math.abs(smokePyro.fbPuffBatch.uniforms.uSmokeTint.value.x - 0.05) < 1e-6,
    'brightness clamps at 0.05'
  );
  setPyroSmokeBrightness(smokePyro, 1.5);
  assert.ok(
    Math.abs(smokePyro.fbPuffBatch.uniforms.uSmokeTint.value.x - 0.95) < 1e-6,
    'brightness clamps at 0.95'
  );
  setPyroSmokeOpacity(smokePyro, 0.1);
  assert.ok(Math.abs(smokePyro.fbPuffBatch.uniforms.uSmokeOpacity.value - 0.25) < 1e-6, 'opacity clamps at 0.25');
  setPyroSmokeOpacity(smokePyro, 2.5);
  assert.ok(Math.abs(smokePyro.fbPuffBatch.uniforms.uSmokeOpacity.value - 1.4) < 1e-6, 'opacity clamps at 1.40');
  setPyroSmokeOpacity(smokePyro, Number.NaN);
  assert.equal(smokePyro.fbPuffBatch.uniforms.uSmokeOpacity.value, 1.0, 'NaN opacity falls back to 1.0');
  syncPyroBatches(
    smokePyro,
    arenas.fireballPool,
    {
      fbCore: new THREE.Color(),
      fbShock: new THREE.Color(),
      ricCore: new THREE.Color(),
      ricShock: new THREE.Color(),
    },
    camera,
    0,
    'HIGH',
    0.88,
    0.45
  );
  assert.ok(Math.abs(smokePyro.fbPuffBatch.uniforms.uSmokeTint.value.x - 0.88) < 1e-6);
  assert.ok(Math.abs(smokePyro.fbPuffBatch.uniforms.uSmokeOpacity.value - 0.45) < 1e-6);
});

test('C-06: maxOceanLights governs shared ocean/ship explosion lights independently of singlePhaseFlow', () => {
  for (const [name, budget] of Object.entries(GPU_PYRO_BUDGETS)) {
    assert.ok(
      budget.maxOceanLights === 1 || budget.maxOceanLights === 2,
      `${name} must declare maxOceanLights 1|2`
    );
  }

  const group = new THREE.Group();
  const pyro = createPyroBatches(group, { maxFireballs: 4, maxPuffsPerFireball: 4 });
  const makeFb = (z, scale) => ({
    group: Object.assign(new THREE.Object3D(), { visible: true }),
    puffs: [{ visible: true, position: new THREE.Vector3(), scale: 1, delay: 0 }],
    isRicochet: false,
    noShock: false,
    coreScale: scale,
    shockScale: scale * 1.4,
    coreOpacity: 0.9,
    shockOpacity: 0.5,
    puffOpacity: 0.8,
    puffCount: 1,
    age: 0.1,
    life: 1.0,
    zInit: z,
  });
  const pool = new ArenaPool(4, () => makeFb(-20, 2));
  const f1 = pool.acquire();
  f1.group.position.set(0, 4, -18);
  f1.coreScale = 3.2;
  const f2 = pool.acquire();
  f2.group.position.set(6, 5, -34);
  f2.coreScale = 2.4;

  const colors = {
    fbCore: new THREE.Color(1, 0.9, 0.6),
    fbShock: new THREE.Color(1, 0.5, 0.2),
    ricCore: new THREE.Color(1, 1, 1),
    ricShock: new THREE.Color(1, 1, 1),
  };
  const cam = new THREE.PerspectiveCamera();

  for (const preset of ['MOBILE', 'PERFORMANCE', 'BALANCED', 'HIGH', 'ULTRA']) {
    const budget = resolvePyroBudget(preset);
    syncPyroBatches(pyro, pool, colors, cam, 0, preset);
    const puffLights = pyro.fbPuffBatch.uniforms.uLightPosRad.value;
    const oceanLights = SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightPosRad.value;
    const shipLights = SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploPosRad.value;

    assert.ok(puffLights[0].w > 0 && puffLights[1].w > 0, `${preset}: puff lights keep top-2 explosions`);
    assert.ok(oceanLights[0].w > 0 && shipLights[0].w > 0, `${preset}: slot 0 active on ocean and ship`);
    if (budget.maxOceanLights === 1) {
      assert.equal(oceanLights[1].w, 0, `${preset}: ocean slot 1 capped to 0`);
      assert.equal(shipLights[1].w, 0, `${preset}: ship slot 1 capped to 0`);
    } else {
      assert.ok(oceanLights[1].w > 0, `${preset}: ocean slot 1 active`);
      assert.ok(shipLights[1].w > 0, `${preset}: ship slot 1 active`);
    }
  }
});

test('GPU_OCEAN_GRID_TIERS and GPU_STAGE_BUDGETS share SSOT ocean triangle budget', () => {
  assert.equal(GPU_OCEAN_GRID_TIERS.MOBILE.tris, 56 * 72 * 2);
  assert.equal(GPU_OCEAN_GRID_TIERS.MID.tris, 76 * 96 * 2);
  assert.equal(GPU_OCEAN_GRID_TIERS.HIGH.tris, 96 * 120 * 2);
  assert.equal(resolveOceanGridTier('MOBILE'), GPU_OCEAN_GRID_TIERS.MOBILE);
  assert.equal(resolveOceanGridTier('PERFORMANCE'), GPU_OCEAN_GRID_TIERS.MID);
  assert.equal(resolveOceanGridTier('BALANCED'), GPU_OCEAN_GRID_TIERS.MID);
  assert.equal(resolveOceanGridTier('HIGH', { id: 'TBDR_MOBILE' }), GPU_OCEAN_GRID_TIERS.MID);
  assert.equal(resolveOceanGridTier('HIGH'), GPU_OCEAN_GRID_TIERS.HIGH);
  assert.equal(resolveOceanGridTier('ULTRA'), GPU_OCEAN_GRID_TIERS.HIGH);
  assert.equal(resolveOceanGridTier(''), GPU_OCEAN_GRID_TIERS.HIGH);

  assert.equal(GPU_STAGE_BUDGETS.S1_CORRIDOR.maxTris, 30000 + GPU_OCEAN_GRID_TIERS.HIGH.tris);
  assert.equal(GPU_STAGE_BUDGETS.S1_BOSS.maxTris, 25000 + GPU_OCEAN_GRID_TIERS.HIGH.tris);
  for (const stage of ['S2_CANYON', 'S2_BOSS']) {
    assert.equal(GPU_STAGE_BUDGETS[stage].maxTris, 35000 + GPU_OCEAN_GRID_TIERS.HIGH.tris);
  }
  assert.equal(GPU_STAGE_BUDGETS.S3_BOSS.maxTris, 40000 + GPU_OCEAN_GRID_TIERS.HIGH.tris);
  assert.equal(GPU_STAGE_BUDGETS.S3_AMAZON.maxTris, 130000);
});
