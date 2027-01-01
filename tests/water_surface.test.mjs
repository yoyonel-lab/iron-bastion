import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock, createAudioContextMock } from './helpers/mocks.mjs';
import { assertSameRef } from './helpers/assertSameRef.mjs';
import {
  WATER_SWELL_SPEC,
  computeSplashProfile,
  computeWakeSpeedProfile,
  evalSplashLiveEnvelope,
  evalWaterSwellFade,
  getAmazonRiverBounds,
  getWaterSurfaceFactor,
  isOverWater,
  sampleWaterSwell,
} from '../src/core/waterSurface.js';
import { createOutbox, SIM_EVENT } from '../src/core/outbox.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';
import { createAudioEngine } from '../src/audio/AudioEngine.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';
import { buildTextures } from '../src/graphics/textures.js';
import { createEnvironment, buildOceanSurfaceGeometry, syncOceanMeshDetail } from '../src/graphics/environment.js';
import { applyInterpolatedTransforms } from '../src/graphics/GraphicEngine.js';
import {
  SHARED_WATER_UNIFORMS,
  WATER_SWELL_GLSL,
  WATER_SWELL_TIME_WRAP,
  advanceWaterSwellTime,
  syncWaterShaderUniforms,
  syncWaterSwellSettings,
  createWaterCollarMaterial,
  createWakeRibbonMaterial,
} from '../src/graphics/waterShaders.js';
import { createFootprintCollarGeometry, createRadialCollarGeometry } from '../src/graphics/waterCollar.js';
import { createWaterVfx } from '../src/graphics/waterVfx.js';
import { createWaterFootprintDebug, computeDebrisFootprintXZ } from '../src/graphics/waterFootprintDebug.js';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { createBossSystem } from '../src/gameplay/bossSystem.js';
import { resetBoaDeathState, stepBoaDeathCollapse } from '../src/physics/boaKinematics.js';

createDomMock();

function makeMockRenderer() {
  const vec4 = new THREE.Vector4();
  return {
    coordinateSystem: THREE.WebGLCoordinateSystem,
    capabilities: { isWebGL2: true, maxTextureSize: 4096 },
    extensions: { has: () => true, get: () => ({}) },
    state: { buffers: { depth: { setMask() {} }, color: { setMask() {} } } },
    getRenderTarget: () => null,
    setRenderTarget() {},
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getClearColor: (c) => c.set(0, 0, 0),
    getClearAlpha: () => 1,
    setClearColor() {},
    clear() {},
    compile() {},
    render() {},
    getViewport: (v) => v.copy(vec4),
    setViewport() {},
    getScissor: (v) => v.copy(vec4),
    setScissor() {},
    getScissorTest: () => false,
    setScissorTest() {},
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    outputColorSpace: THREE.SRGBColorSpace,
    shadowMap: { enabled: false, autoUpdate: true },
    xr: { enabled: false },
  };
}

test('waterSurface SSOT matches Amazon river geometry and masks S1/S2 vs S3 banks', () => {
  const out = { center: 0, halfWidth: 0 };
  const b0 = getAmazonRiverBounds(0, out);
  assert.equal(b0, out);
  assert.ok(Math.abs(b0.center - 3.5) < 1e-6);
  assert.ok(Math.abs(b0.halfWidth - 15.5) < 1e-6);

  const b1 = getAmazonRiverBounds(120);
  assert.ok(b1.halfWidth >= 13.2 && b1.halfWidth <= 17.8);

  // S1 Ocean & S2 Canyon are always open water across flight corridor
  assert.equal(getWaterSurfaceFactor(24, -80, 1, 0), 1);
  assert.equal(getWaterSurfaceFactor(-24, -80, 2, 0), 1);
  assert.equal(isOverWater(24, -80, 1, 0), true);
  assert.equal(isOverWater(-24, -80, 2, 0), true);

  // S3 Amazon river center is water, deep forest banks are land
  const z = -150;
  const { center, halfWidth } = getAmazonRiverBounds(z);
  assert.equal(getWaterSurfaceFactor(center, z, 3, 1), 1);
  assert.equal(isOverWater(center, z, 3, 1), true);
  assert.equal(getWaterSurfaceFactor(center + halfWidth + 6, z, 3, 1), 0);
  assert.equal(isOverWater(center + halfWidth + 6, z, 3, 1), false);

  // Smooth transition on bank rim and partial jungleMix crossfade
  const rim = getWaterSurfaceFactor(center + halfWidth, z, 3, 1);
  assert.ok(rim > 0 && rim < 1);
  const crossfade = getWaterSurfaceFactor(center + halfWidth + 10, z, 1, 0.5);
  assert.ok(Math.abs(crossfade - 0.5) < 1e-6);
});

test('buildTextures builds seamless RGBA8 oceanFoamMap (Worley lace + froth + swell + mist)', () => {
  const textures = buildTextures();
  const foam = textures.oceanFoamMap;
  assert.ok(foam instanceof THREE.DataTexture);
  assert.equal(foam.image.width, 256);
  assert.equal(foam.image.height, 256);
  assert.equal(foam.generateMipmaps, true);
  assert.equal(foam.wrapS, THREE.RepeatWrapping);
  assert.equal(foam.wrapT, THREE.RepeatWrapping);

  const data = foam.image.data;
  const mins = [255, 255, 255, 255];
  const maxs = [0, 0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 4; c++) {
      if (data[i + c] < mins[c]) mins[c] = data[i + c];
      if (data[i + c] > maxs[c]) maxs[c] = data[i + c];
    }
  }
  // All 4 channels must have real dynamic range (no dead/flat channels)
  for (let c = 0; c < 4; c++) {
    assert.ok(maxs[c] - mins[c] > 100, `Channel ${c} dynamic range too small: ${mins[c]}..${maxs[c]}`);
  }
  // Alpha radial mist puff is bright at center (128,128) and zero at corners (0,0)
  const cornerAlpha = data[3];
  const centerAlpha = data[(128 * 256 + 128) * 4 + 3];
  assert.equal(cornerAlpha, 0);
  assert.ok(centerAlpha > 150);
});

test('createEnvironment binds ocean-ggx-v4-refl surface shader and oceanNormalMap across presets', () => {
  const textures = buildTextures();
  const envMobile = createEnvironment(new THREE.Scene(), makeMockRenderer(), textures, {
    ibl: 0.45,
    preset: 'MOBILE',
  });
  assert.equal(envMobile.oceanMat.customProgramCacheKey(), 'ocean-ggx-v4-refl');
  assertSameRef(envMobile.oceanUniforms.uWaveNorm.value, textures.oceanNormalMap);

  const envHigh = createEnvironment(new THREE.Scene(), makeMockRenderer(), textures, {
    ibl: 0.62,
    preset: 'HIGH',
  });
  assert.equal(envHigh.oceanMat.customProgramCacheKey(), 'ocean-ggx-v4-refl');
  assertSameRef(envHigh.oceanUniforms.uWaveNorm.value, textures.oceanNormalMap);
});

test('waterShaders builds polar collar geometry, instanced surf shader, wake ribbon shader, and syncs shared uniforms', () => {
  const geo = createRadialCollarGeometry(4, 9, 16, 2);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  assert.equal(pos.count, 17 * 3);
  assert.equal(uv.getY(0), 0);
  assert.equal(uv.getY(pos.count - 1), 1);
  assert.ok(Math.abs(Math.hypot(pos.getX(0), pos.getY(0)) - 4) < 1e-4);
  assert.ok(Math.abs(Math.hypot(pos.getX(pos.count - 1), pos.getY(pos.count - 1)) - 9) < 1e-4);

  const fog = new THREE.Fog(0xc49470, 80, 300);
  syncWaterShaderUniforms(12.5, 420.0, fog);
  assert.equal(SHARED_WATER_UNIFORMS.uTime.value, 12.5);
  assert.equal(SHARED_WATER_UNIFORMS.uScrollZ.value, 420.0);
  assert.equal(SHARED_WATER_UNIFORMS.uFogNear.value, 80);
  assert.equal(SHARED_WATER_UNIFORMS.uFogFar.value, 300);
  assert.ok(SHARED_WATER_UNIFORMS.uFogColor.value.r > 0.5);

  const collarMat = createWaterCollarMaterial({ foamTex: new THREE.DataTexture(new Uint8Array(16), 2, 2) });
  assert.equal(collarMat.isShaderMaterial, true);
  assert.equal(collarMat.uniforms.uTime, SHARED_WATER_UNIFORMS.uTime);
  assert.ok(collarMat.vertexShader.includes('USE_INSTANCING'));
  assert.ok(collarMat.fragmentShader.includes('horizonIgn'));

  const wakeMat = createWakeRibbonMaterial({ foamTex: new THREE.DataTexture(new Uint8Array(16), 2, 2) });
  assert.equal(wakeMat.isShaderMaterial, true);
  assert.equal(wakeMat.customProgramCacheKey(), 'water-wake-ribbon-v1');
  assert.ok(wakeMat.fragmentShader.includes('horizonIgn'));

  // Default fallback branches
  syncWaterShaderUniforms(1.0, 2.0, null);
  assert.equal(createWaterCollarMaterial().uniforms.uFoamTex.value, null);
  assert.equal(createWakeRibbonMaterial().uniforms.uFoamTex.value, null);

  // Contour-hugging footprint collar (indexed, non-indexed, open-gap interpolation & empty fallbacks)
  const rectBox = new THREE.BoxGeometry(6, 4, 14);
  const rectCollar = createFootprintCollarGeometry(rectBox, {
    waterY: 0.08,
    innerInset: 0.4,
    outerBand: 2.0,
    radialSegs: 24,
    ringSegs: 2,
  });
  const rPos = rectCollar.attributes.position;
  assert.equal(rPos.count, 25 * 3);
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < rPos.count; i++) {
    maxX = Math.max(maxX, Math.abs(rPos.getX(i)));
    maxY = Math.max(maxY, Math.abs(rPos.getY(i)));
  }
  assert.ok(maxY > maxX + 2.5, `expected footprint collar to elongate along Z/Y_local (${maxY} vs ${maxX})`);

  const nonIdxBox = rectBox.toNonIndexed();
  const nonIdxCollar = createFootprintCollarGeometry(nonIdxBox);
  assert.equal(nonIdxCollar.attributes.position.count, 33 * 3);

  // Open single-quad wall leaves ray gaps -> exercises neighbor interpolation & fallbackR branches
  const openWall = new THREE.BufferGeometry();
  openWall.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-2, -1, -3, 2, -1, -3, 2, 2, -3, -2, -1, -3, 2, 2, -3, -2, 2, -3], 3)
  );
  const gapCollar = createFootprintCollarGeometry(openWall, { radialSegs: 16, fallbackR: 2.5 });
  assert.equal(gapCollar.attributes.position.count, 17 * 3);

  // Above-water / nullish geometry falls back cleanly to createRadialCollarGeometry
  const dryBox = new THREE.BoxGeometry(4, 2, 4).translate(0, 12, 0);
  const dryCollar = createFootprintCollarGeometry(dryBox, { fallbackR: 3, outerBand: 2, radialSegs: 16 });
  assert.equal(dryCollar.attributes.position.count, 17 * 3);
  const nullCollar = createFootprintCollarGeometry(null, { fallbackR: 3, outerBand: 2, radialSegs: 16 });
  assert.equal(nullCollar.attributes.position.count, 17 * 3);
  rectBox.dispose();
  nonIdxBox.dispose();
  openWall.dispose();
  dryBox.dispose();
});

test('createWaterVfx drives symmetric V-wake, banked asymmetry, wing-loss anchors, S3 bank masking, photo freeze, and 0 draw calls at altitude', () => {
  const scene = new THREE.Scene();
  const textures = { oceanFoamMap: new THREE.DataTexture(new Uint8Array(16), 2, 2) };
  const vfx = createWaterVfx(scene, textures, { preset: 'HIGH' });
  assert.equal(vfx.compileTargets.length, 5);
  assert.equal(vfx.wakeMesh.visible, false);
  assert.equal(vfx.enemyWakeInst.visible, false);
  assert.equal(vfx.mistInst.visible, false);
  assert.equal(vfx.splashColInst.visible, false);
  assert.equal(vfx.splashRingInst.visible, false);

  const arwing = {
    shipRoot: new THREE.Object3D(),
    attitudePivot: new THREE.Object3D(),
    rollSpinPivot: new THREE.Object3D(),
  };
  arwing.shipRoot.position.set(0, 2.3, 0);

  const state = {
    level: 1,
    biomeMix: 0,
    jungleMix: 0,
    worldSpeed: 72,
    plateauY: 0,
    fsm: { current: GAME_STATE.CORRIDOR },
    shipDamage: null,
  };

  // 1. Low-altitude level flight -> strong symmetric V-wake + spray puffs emitted
  for (let i = 0; i < 12; i++) {
    vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: i * 1.2 });
  }
  const sLow = vfx.getStats();
  assert.equal(sLow.wakeVisible, true);
  assert.ok(sLow.intensityL > 0.85 && sLow.intensityR > 0.85);
  assert.ok(Math.abs(sLow.intensityL - sLow.intensityR) < 0.05);
  assert.ok(sLow.mistActive > 0);
  assert.equal(vfx.mistInst.visible, true);

  // 2. Banked left -> left wingtip dips lower than right wingtip -> intensityL > intensityR
  arwing.shipRoot.position.set(0, 4.2, 0);
  arwing.attitudePivot.quaternion.setFromEuler(new THREE.Euler(0, 0, 0.55));
  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 15 });
  const sBank = vfx.getStats();
  assert.ok(sBank.altL < sBank.altR, `Expected altL (${sBank.altL}) < altR (${sBank.altR})`);
  assert.ok(sBank.intensityL > sBank.intensityR);

  // 3. Detached wingtip & inner wing shift anchor inward cleanly
  arwing.attitudePivot.quaternion.identity();
  arwing.shipRoot.position.set(0, 2.4, 0);
  state.shipDamage = {
    parts: {
      wing_tip_l: { detached: true },
      wing_inner_l: { detached: false },
      wing_tip_r: { detached: true },
      wing_inner_r: { detached: true },
    },
  };
  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 16 });
  const sDmg = vfx.getStats();
  assert.ok(Math.abs(sDmg.tipL[0]) < 2.6 && Math.abs(sDmg.tipL[0]) > 1.7);
  assert.ok(Math.abs(sDmg.tipR[0]) < 1.2);

  // 4. Photo mode freezes mist count and does not advance particle ages
  state.fsm.current = GAME_STATE.PAUSED_PHOTO;
  const beforeFreeze = vfx.getStats().mistActive;
  vfx.update({ dt: 0.05, state, arwing, renderScrollZ: 16 });
  assert.equal(vfx.getStats().mistActive, beforeFreeze);

  // 5. High altitude (> 7.8u) extinguishes wake and drains mist back to 0 draw calls
  state.fsm.current = GAME_STATE.CORRIDOR;
  arwing.shipRoot.position.set(0, 14.0, 0);
  for (let i = 0; i < 65; i++) {
    vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 18 + i * 1.2 });
  }
  const sHigh = vfx.getStats();
  assert.equal(sHigh.wakeVisible, false);
  assert.equal(sHigh.intensityL, 0);
  assert.equal(sHigh.intensityR, 0);
  assert.equal(sHigh.mistActive, 0);
  assert.equal(vfx.mistInst.visible, false);

  // 6. Sector 03 Amazon: level switch resets pool; dry bank suppresses wake, river enables wake
  state.level = 3;
  state.jungleMix = 1;
  state.shipDamage = null;
  arwing.shipRoot.position.set(24.0, 2.3, 0);
  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 0 });
  assert.equal(vfx.getStats().wakeVisible, false);

  const riverCenter = getAmazonRiverBounds(0).center;
  arwing.shipRoot.position.set(riverCenter, 2.3, 0);
  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 1.2 });
  assert.equal(vfx.getStats().wakeVisible, true);

  // 7. Mobile preset + null guard + explicit reset
  const mobileVfx = createWaterVfx(scene, null, { preset: 'MOBILE' });
  mobileVfx.update({ dt: 1 / 60, state: null, arwing: null });
  mobileVfx.spawnMistPuff({ x: 0, y: 1, z: 0, vx: 1, vy: 2, vz: 3 });
  mobileVfx.update({ dt: 0, state, arwing, renderScrollZ: 1.2 });
  assert.ok(mobileVfx.getStats().mistActive >= 1);
  mobileVfx.reset();
  assert.equal(mobileVfx.getStats().mistActive, 0);
});

test('createWaterVfx Lot 4 splashes: column + ring + ballistic mist reuse, scrolling, photo freeze, and 0 draw calls after expiry', () => {
  const scene = new THREE.Scene();
  const textures = { oceanFoamMap: new THREE.DataTexture(new Uint8Array(16), 2, 2) };
  const vfx = createWaterVfx(scene, textures, { preset: 'HIGH' });
  const arwing = {
    shipRoot: new THREE.Object3D(),
    attitudePivot: new THREE.Object3D(),
    rollSpinPivot: new THREE.Object3D(),
  };
  arwing.shipRoot.position.set(0, 14, 0);
  const state = {
    level: 1,
    biomeMix: 0,
    jungleMix: 0,
    worldSpeed: 72,
    plateauY: 0,
    fsm: { current: GAME_STATE.CORRIDOR },
    shipDamage: null,
  };

  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 10 });
  vfx.spawnSplash(-4.0, 0, -28.0, 1.8, 0);
  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 11.2 });

  const sMid = vfx.getStats();
  assert.equal(sMid.splashActive, 1);
  assert.equal(sMid.splashTotal, 1);
  assert.equal(vfx.splashColInst.visible, true);
  assert.equal(vfx.splashRingInst.visible, true);
  assert.ok(sMid.mistActive >= 5, `Expected ballistic droplets in mist pool, got ${sMid.mistActive}`);

  // Photo mode freezes splash & ring counts
  state.fsm.current = GAME_STATE.PAUSED_PHOTO;
  for (let i = 0; i < 40; i++) vfx.update({ dt: 0.05, state, arwing, renderScrollZ: 11.2 });
  assert.equal(vfx.getStats().splashActive, 1);

  // Resume until column expires (> 0.85s) while ring persists (< 1.25s)
  state.fsm.current = GAME_STATE.CORRIDOR;
  for (let i = 0; i < 55; i++) vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 11.2 + i * 0.2 });
  assert.equal(vfx.splashColInst.visible, false);
  assert.equal(vfx.splashRingInst.visible, true);

  // Advance past ring lifetime (1.25s) -> returns cleanly to 0 draw calls
  for (let i = 0; i < 35; i++) vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 22.2 + i * 0.2 });
  const sDone = vfx.getStats();
  assert.equal(sDone.splashActive, 0);
  assert.equal(sDone.mistActive, 0);
  assert.equal(vfx.splashColInst.visible, false);
  assert.equal(vfx.splashRingInst.visible, false);
  assert.equal(vfx.mistInst.visible, false);

  // Mobile preset caps ballistic droplets to 3 and reset clears immediately
  const mobileVfx = createWaterVfx(scene, textures, { preset: 'MOBILE' });
  mobileVfx.spawnSplash(2, 0, -18, 1.2, 1.4, 1.0, 0);
  mobileVfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 0 });
  assert.equal(mobileVfx.getStats().mistActive, 3);
  mobileVfx.reset();
  assert.equal(mobileVfx.getStats().splashActive, 0);
});

test('computeSplashProfile scales footprint & height by real object radius and fall speed; wake scales strictly with forward speed (0 in Boss Phase 2)', () => {
  const debrisSlow = { ...computeSplashProfile(0.6, 8, 0.85) };
  const debrisFast = { ...computeSplashProfile(0.6, 32, 0.85) };
  const fighter = { ...computeSplashProfile(2.2, 18, 0.96) };
  const player = { ...computeSplashProfile(3.15, 22, 1.3) };
  const boss = { ...computeSplashProfile(14.5, 22, 1.18) };

  assert.ok(debrisFast.height > debrisSlow.height, 'Faster fall must erupt taller splash');
  assert.ok(debrisFast.width < fighter.width && fighter.width < player.width && player.width < boss.width);
  assert.ok(fighter.height < player.height && player.height < boss.height);
  assert.ok(debrisSlow.width < 1.0 && boss.width > 12.0, 'True wide dynamic range from debris to boss');

  // Shared live envelope SSOT (rise -> peak -> gravity slump -> expiry)
  const envPeak = { ...evalSplashLiveEnvelope(0.22, 0.85, 1.3, 2.5, 5.0) };
  const envLate = { ...evalSplashLiveEnvelope(0.7, 0.85, 1.3, 2.5, 5.0) };
  const envDead = { ...evalSplashLiveEnvelope(1.5, 0.85, 1.3, 2.5, 5.0) };
  assert.equal(envPeak.colAlive, true);
  assert.ok(envPeak.colHeight > envLate.colHeight && envLate.colRadius > envPeak.colRadius);
  assert.ok(envLate.ringRadius > envPeak.ringRadius);
  assert.equal(envDead.colAlive, false);
  assert.equal(envDead.ringAlive, false);
  assert.equal(envDead.colHeight, 0);
  assert.equal(envDead.ringRadius, 0);

  const stop = { ...computeWakeSpeedProfile(0) };
  const brake = { ...computeWakeSpeedProfile(34) };
  const cruise = { ...computeWakeSpeedProfile(72) };
  const boost = { ...computeWakeSpeedProfile(126) };
  assert.equal(stop.intensity, 0);
  assert.equal(stop.widthMul, 0);
  assert.equal(stop.heightMul, 0);
  assert.ok(brake.widthMul < cruise.widthMul && cruise.widthMul < boost.widthMul);
  assert.ok(brake.heightMul < cruise.heightMul && cruise.heightMul < boost.heightMul);
  assert.ok(brake.lengthMul < cruise.lengthMul && cruise.lengthMul < boost.lengthMul);

  const scene = new THREE.Scene();
  const textures = { oceanFoamMap: new THREE.DataTexture(new Uint8Array(16), 2, 2) };
  const vfx = createWaterVfx(scene, textures, { preset: 'HIGH' });
  const arwing = {
    shipRoot: new THREE.Object3D(),
    attitudePivot: new THREE.Object3D(),
    rollSpinPivot: new THREE.Object3D(),
  };
  arwing.shipRoot.position.set(0, 2.3, 0);
  const state = {
    level: 1,
    biomeMix: 0,
    jungleMix: 0,
    worldSpeed: 0,
    plateauY: 0,
    fsm: { current: GAME_STATE.CORRIDOR },
    shipDamage: null,
  };

  // Stationary in corridor -> 0 wake
  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 0 });
  assert.equal(vfx.getStats().wakeVisible, false);
  assert.equal(vfx.getStats().speedRatio, 0);

  // Brake -> Cruise -> Boost monotonic wake scaling
  state.worldSpeed = 34;
  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 0.5 });
  const sBrake = vfx.getStats();
  state.worldSpeed = 72;
  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 1.7 });
  const sCruise = vfx.getStats();
  state.worldSpeed = 126;
  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 3.8 });
  const sBoost = vfx.getStats();
  assert.equal(sBrake.wakeVisible, true);
  assert.ok(sBrake.wakeWidthMul < sCruise.wakeWidthMul && sCruise.wakeWidthMul < sBoost.wakeWidthMul);
  assert.ok(sBrake.wakeHeightMul < sCruise.wakeHeightMul && sCruise.wakeHeightMul < sBoost.wakeHeightMul);

  // Boss Phase 2 hover -> 0 forward water speed -> wake extinguished immediately
  state.fsm.current = GAME_STATE.BOSS_COMBAT;
  state.worldSpeed = 72;
  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 3.8 });
  assert.equal(vfx.getStats().wakeVisible, false);
  assert.equal(vfx.getStats().speedRatio, 0);
});

test('Lot 4 outbox routes VFX_WATER_SPLASH (including attract mode) and AUDIO_WATER_SPLASH -> SoundEngine.playWaterSplash', () => {
  const origAC = globalThis.window.AudioContext;
  const MockAC = createAudioContextMock();
  globalThis.window.AudioContext = MockAC;
  try {
    const sound = new SoundEngine({
      preset: 'HIGH',
      volMaster: 1,
      volSfx: 1,
      volBgm: 0,
      volComms: 0,
      audioMaxVoices: 16,
      audioSpatial: true,
    });
    sound.init();
    const mockCtx = sound.ctx;
    const audioEngine = createAudioEngine(sound.settings, sound);
    const splashes = [];
    let attract = false;
    const consumer = createOutboxConsumer({
      audioEngine,
      isAttractMode: () => attract,
      onWaterSplash: (x, y, z, widthScale, heightScale, objHx, objHz, tag) =>
        splashes.push({ x, y, z, widthScale, heightScale, objHx, objHz, tag }),
    });

    const outbox = createOutbox(32);
    outbox.emit(SIM_EVENT.VFX_WATER_SPLASH, 5, 0, -30, 1.75, 'xfoil', '', '', 2.1, 2.6, 1.8);
    outbox.emit(SIM_EVENT.AUDIO_WATER_SPLASH, 0.25, 30, 1.75);
    // Second rapid audio splash within 0.08s should be throttled cleanly
    outbox.emit(SIM_EVENT.AUDIO_WATER_SPLASH, -0.25, 22, 1.2);
    consumer.flush(outbox);

    assert.equal(splashes.length, 1);
    assert.deepEqual(splashes[0], {
      x: 5,
      y: 0,
      z: -30,
      widthScale: 1.75,
      heightScale: 2.1,
      objHx: 2.6,
      objHz: 1.8,
      tag: 'xfoil',
    });
    assert.equal(sound.getStats().activeVoices, 1);

    // Attract mode delivers visual splash but suppresses audio
    attract = true;
    mockCtx.currentTime += 0.2;
    outbox.emit(SIM_EVENT.VFX_WATER_SPLASH, -3, 0, -24, 1.4);
    outbox.emit(SIM_EVENT.AUDIO_WATER_SPLASH, -0.1, 24, 1.4);
    consumer.flush(outbox);
    assert.equal(splashes.length, 2);
    assert.equal(sound.getStats().activeVoices, 1);

    // After throttle window, another audio splash spawns a new voice
    attract = false;
    mockCtx.currentTime += 0.2;
    sound.playWaterSplash(-0.4, 18, 2.2);
    assert.ok(sound.getStats().activeVoices >= 2);
  } finally {
    globalThis.window.AudioContext = origAC;
  }
});

test('createWaterFootprintDebug records physical entry footprints, draws F4 geometry, tracks scrollZ, and expires cleanly', () => {
  const dbg = createWaterFootprintDebug();
  const fp = { hx: 0, hz: 0 };

  // Debris geometry footprint (rotated vs unrotated + fallback)
  computeDebrisFootprintXZ(null, fp);
  assert.equal(fp.hx, 0.5);
  assert.equal(fp.hz, 0.5);

  const boxGeo = new THREE.BoxGeometry(2.0, 0.5, 4.0);
  const mesh = new THREE.Mesh(boxGeo);
  mesh.visible = true;
  mesh.position.set(2, 4, -18);
  const q90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI * 0.5);
  computeDebrisFootprintXZ({ mesh, scale: 1.0, currQuat: null }, fp);
  assert.ok(Math.abs(fp.hx - 1.0) < 1e-4 && Math.abs(fp.hz - 2.0) < 1e-4);
  computeDebrisFootprintXZ({ mesh, scale: 1.0, currQuat: q90 }, fp);
  assert.ok(Math.abs(fp.hx - 2.0) < 1e-4 && Math.abs(fp.hz - 1.0) < 1e-4);

  const state = { simTime: 10.1, worldScrollZ: 100.0 };
  dbg.record(3.0, 0.0, -22.0, 0.55, 0.57, 0.55, 0.8, 'debris', 100.0, 10.0);
  dbg.record(-4.0, 0.0, -30.0, 2.25, 2.41, 3.59, 2.77, 'arwing', 100.0, 10.1);
  // Out-of-range Z + default fallback args branch coverage
  dbg.record(0.0, 0.0, -260.0, 0, 0, 0, 0, '', 0, 10.1);
  dbg.record(6.0, 0.0, -40.0, 1.0, 1.0, 2.0, 2.0, '', 100.0, 10.1);

  const snap = dbg.getSnapshot(state);
  assert.equal(snap.length, 4);
  assert.equal(snap[0].tag, 'debris');
  assert.equal(snap[0].objWidth, 1.1);
  assert.equal(snap[1].tag, 'arwing');
  assert.equal(snap[1].objWidth, 7.18);

  const posArr = new Float32Array(24000 * 3);
  const colArr = new Float32Array(24000 * 3);
  const verts = { arr: posArr, count: 0, max: 24000 };
  const cols = { arr: colArr };
  let debrisBoxCalls = 0;
  const hiddenMesh = new THREE.Mesh(boxGeo);
  hiddenMesh.visible = false;
  const arenas = {
    debrisPool: {
      activeCount: 2,
      activeIndices: [0, 1],
      slots: [
        { mesh, scale: 1.0, currQuat: q90, currPos: mesh.position },
        { mesh: hiddenMesh, scale: 1.0, currQuat: null, currPos: hiddenMesh.position },
      ],
    },
  };
  state.simTime = 10.4;
  state.worldScrollZ = 108.0;
  dbg.render(verts, cols, arenas, state, () => {
    debrisBoxCalls++;
  });
  assert.equal(debrisBoxCalls, 1);
  assert.ok(verts.count > 100, `Expected footprint wire vertices, got ${verts.count}`);
  const pill = document.getElementById('st4d-debug-pill');
  assert.ok(pill.textContent.includes('SPLASH D'));

  // Scrolls forward with worldScrollZ
  const snapScrolled = dbg.getSnapshot(state);
  assert.equal(snapScrolled[0].z, -14.0);

  // Buffer overflow guard (max=4 vertices) doesn't throw or overrun
  const tinyVerts = { arr: new Float32Array(12), count: 0, max: 4 };
  dbg.render(tinyVerts, { arr: new Float32Array(12) }, null, state, null);
  assert.ok(tinyVerts.count <= 4);

  // Expiry past TTL + pill reset + null state fallback
  state.simTime = 14.0;
  dbg.render(verts, cols, null, state, null);
  assert.equal(dbg.getSnapshot(state).length, 0);
  assert.equal(pill.textContent, 'ST4D DEBUG: ON (F4)');
  assert.deepEqual(dbg.getSnapshot(null), []);

  dbg.record(0, 0, -20, 1.0, 1.0, 1.0, 1.0, 'test', 0, 14.0);
  dbg.clear();
  assert.equal(dbg.getSnapshot(state).length, 0);
});

function makeMockBoaBoss() {
  const root = new THREE.Group();
  root.position.set(0, 0, -60);
  const carrierHull = new THREE.Group();
  root.add(carrierHull);
  const headGroup = new THREE.Group();
  headGroup.position.set(2, 10, 12);
  const upperJaw = new THREE.Group();
  const lowerJaw = new THREE.Group();
  headGroup.add(upperJaw, lowerJaw);
  carrierHull.add(headGroup);
  const spineSegments = [];
  for (let i = 0; i < 16; i++) {
    const g = new THREE.Group();
    g.position.set(Math.sin(i * 0.4) * 5, Math.max(2.0, 9.5 - i * 0.35), 9 - i * 2.75);
    carrierHull.add(g);
    spineSegments.push({ group: g, girth: Math.max(0.3, 1.0 - i * 0.04) });
  }
  const coreSphere = new THREE.Object3D();
  const shutterL = new THREE.Object3D();
  const shutterR = new THREE.Object3D();
  return {
    root,
    carrierHull,
    headGroup,
    upperJaw,
    lowerJaw,
    spineSegments,
    shieldGens: [],
    barbettes: [],
    finTips: [],
    coreSphere,
    shutterL,
    shutterR,
    subPhase: 'A',
    sinkTimer: 0,
    atkState: 'CONSTRICT',
    atkTimer: 3.0,
    atkDur: 3.4,
    isAerial: true,
    isSerpentine: true,
  };
}

function makeMockGoliathBoss() {
  const root = new THREE.Group();
  root.position.set(0, 0, -60);
  const carrierHull = new THREE.Group();
  carrierHull.position.set(0, 9.8, 0);
  root.add(carrierHull);
  const coords = [
    [-9.5, 0],
    [9.5, 0],
    [0, 7.2],
    [0, -5.8],
  ];
  const shieldGens = coords.map(([x, y]) => {
    const group = new THREE.Group();
    group.position.set(x, y, 0);
    carrierHull.add(group);
    return { group, rotor: new THREE.Object3D(), dome: new THREE.Object3D(), alive: false, hp: 0, maxHp: 120 };
  });
  const finAngles = [Math.PI * 0.25, Math.PI * 0.75, -Math.PI * 0.25, -Math.PI * 0.75];
  const finTips = finAngles.map((ang) => {
    const tip = new THREE.Object3D();
    tip.position.set(Math.cos(ang) * 13.2, Math.sin(ang) * 13.2, -0.4);
    carrierHull.add(tip);
    return tip;
  });
  return {
    root,
    carrierHull,
    shieldGens,
    barbettes: [],
    finTips,
    coreSphere: new THREE.Object3D(),
    shutterL: new THREE.Object3D(),
    shutterR: new THREE.Object3D(),
    subPhase: 'SINKING',
    sinkTimer: 0,
    isAerial: true,
    isSerpentine: false,
  };
}

test('S2 Goliath death & S3 Boa reveal/combat/articulated death collapse emit physical water splashes', () => {
  const boa = makeMockBoaBoss();
  const goliath = makeMockGoliathBoss();
  let activeBoss = goliath;
  const state = {
    level: 2,
    phaseTimer: 0,
    bossRevealT: 0,
    bossApproachActive: false,
    fsm: { current: GAME_STATE.BOSS_DEFEATED },
    vfxRngState: 12345,
    rngState: 67890,
  };
  const kin = { shipPos: new THREE.Vector3(0, 8, 0), shipVel: new THREE.Vector3() };
  const outbox = createOutbox(256);
  const fireballs = [];
  const sys = createBossSystem({
    state,
    kin,
    outbox,
    physicsEngine: { intersectsBoaPhysicalPlayer: () => false, intersectsBossBeamPlayer: () => false },
    getActiveBoss: () => activeBoss,
    spawnEnemyBolt: () => {},
    spawnFireball: (pos) => fireballs.push(pos.clone()),
    damagePlayer: () => {},
  });

  // 1. S2 Goliath plunge into Red Canyon river emits pod + main hull splashes
  const goliathTags = [];
  for (let i = 0; i < 120; i++) {
    sys.stepPhase2Boss(1 / 60);
    outbox.drain((e) => {
      if (e.type === SIM_EVENT.VFX_WATER_SPLASH) goliathTags.push(e.s1);
    });
  }
  assert.ok(goliathTags.includes('goliath_pod'), `Expected goliath_pod splashes, got ${goliathTags}`);
  assert.ok(goliathTags.includes('boss_goliath'), `Expected boss_goliath hull splash, got ${goliathTags}`);
  assert.ok(fireballs.length > 0);

  // 2. S3 Boa reveal emergence from y=-24 produces multi-point head + coil cascading splashes
  activeBoss = boa;
  state.level = 3;
  state.fsm.current = GAME_STATE.BOSS_REVEAL;
  sys.resetBossSubparts(boa, 3);
  const revealTags = [];
  for (let i = 0; i <= 120; i++) {
    state.bossRevealT = i / 120;
    sys.stepPhase2Boss(1 / 60);
    outbox.drain((e) => {
      if (e.type === SIM_EVENT.VFX_WATER_SPLASH) revealTags.push(e.s1);
    });
  }
  assert.ok(revealTags.includes('boa_reveal_head'), `Expected boa_reveal_head splash, got ${revealTags}`);
  assert.ok(
    revealTags.filter((t) => t === 'boa_reveal_coil').length >= 3,
    `Expected >=3 cascading boa_reveal_coil splashes, got ${revealTags}`
  );

  // 3. S3 Boa articulated death collapse: zero rigid sideways hull tilt, jaw drops open, head & coils crash & splash
  state.fsm.current = GAME_STATE.BOSS_DEFEATED;
  boa.subPhase = 'SINKING';
  boa.sinkTimer = 0;
  const deathTags = [];
  for (let i = 0; i < 150; i++) {
    sys.stepPhase2Boss(1 / 60);
    outbox.drain((e) => {
      if (e.type === SIM_EVENT.VFX_WATER_SPLASH) deathTags.push(e.s1);
    });
  }
  assert.equal(boa.carrierHull.rotation.z, 0, 'Boa death must collapse articulated spine, not roll hull rigidly');
  assert.ok(boa.lowerJaw.rotation.x > 0.7, 'Dead Boa jaw should drop open');
  assert.ok(boa.headGroup.position.y < 0, 'Dead Boa head should plunge into lagoon');
  assert.ok(deathTags.includes('boa_death_head'), `Expected boa_death_head splash, got ${deathTags}`);
  assert.ok(
    deathTags.filter((t) => t === 'boa_death_coil').length >= 4,
    `Expected >=4 cascading boa_death_coil splashes, got ${deathTags}`
  );

  // Edge guards
  resetBoaDeathState(null);
  stepBoaDeathCollapse(null, 1 / 60);
  stepBoaDeathCollapse(boa, 0);
});

test('createWaterVfx drives unified horizontal enemy V-wakes & stern spray for surface and low aerial craft with S3 bank masking', () => {
  const scene = new THREE.Scene();
  const textures = { oceanFoamMap: new THREE.DataTexture(new Uint8Array(16), 2, 2) };
  const vfx = createWaterVfx(scene, textures, { preset: 'HIGH' });
  const arwing = {
    shipRoot: new THREE.Object3D(),
    attitudePivot: new THREE.Object3D(),
    rollSpinPivot: new THREE.Object3D(),
  };
  // Keep Arwing high so all mist puffs come strictly from enemy wakes
  arwing.shipRoot.position.set(0, 18, 0);

  const makeEnemy = (kind, x, y, z, { dying = false, visible = true, vx = 0, scale = 1 } = {}) => {
    const mesh = new THREE.Object3D();
    mesh.position.set(x, y, z);
    mesh.visible = visible;
    return {
      kind,
      dying,
      baseScale: scale,
      mesh,
      prevPos: new THREE.Vector3(x - vx / 60, y, z),
      currPos: new THREE.Vector3(x, y, z),
    };
  };

  const slots = [
    makeEnemy('crawler', -6, 0.85, -40, { vx: 8 }), // surface active -> wake + spray
    makeEnemy('xfoil', 5, 2.8, -50), // low aerial -> wake + spray
    makeEnemy('xfoil', 10, 14.0, -50), // high aerial -> ignored
    makeEnemy('skimmer', 0, 0.55, -60, { dying: true }), // dying -> ignored
    makeEnemy('crawler', 0, 0.85, -220), // beyond range -> ignored
    makeEnemy('unknown_kind', 0, 0.5, -30), // unknown -> ignored
  ];
  const arenas = {
    enemyPoolList: [
      {
        activeCount: slots.length,
        activeIndices: slots.map((_, i) => i),
        slots,
      },
    ],
  };
  const state = {
    level: 2,
    biomeMix: 1,
    jungleMix: 0,
    worldSpeed: 72,
    plateauY: 0,
    fsm: { current: GAME_STATE.CORRIDOR },
  };

  for (let i = 0; i < 12; i++) {
    vfx.update({ dt: 1 / 60, state, arwing, arenas, renderScrollZ: i * 1.2 });
  }
  const sActive = vfx.getStats();
  assert.equal(sActive.enemyWakeActive, 2, 'Expected exactly crawler + low xfoil active wakes');
  assert.equal(vfx.enemyWakeInst.visible, true);
  assert.equal(vfx.enemyWakeInst.count, 2);
  assert.ok(sActive.mistActive > 0, 'Expected enemy stern spray puffs in mistInst');

  // S3 Guiana Amazon dry-bank masking: crawler/piranha at x=28 (on muddy jungle bank) produces 0 wake
  const bankSlot = makeEnemy('piranha', 28, 0.5, -45, { scale: 1.24 });
  const riverSlot = makeEnemy('piranha', 0, 0.5, -45, { scale: 1.24 });
  const s3Arenas = {
    enemyPoolList: [{ activeCount: 2, activeIndices: [0, 1], slots: [bankSlot, riverSlot] }],
  };
  state.level = 3;
  state.jungleMix = 1;
  vfx.update({ dt: 1 / 60, state, arwing, arenas: s3Arenas, renderScrollZ: 0 });
  assert.equal(vfx.getStats().enemyWakeActive, 1, 'Only river piranha should wake; bank piranha masked to 0');

  // Empty arena -> 0 draw calls
  vfx.update({
    dt: 1 / 60,
    state,
    arwing,
    arenas: { enemyPoolList: [{ activeCount: 0, activeIndices: [], slots: [] }] },
  });
  assert.equal(vfx.enemyWakeInst.visible, false);
  assert.equal(vfx.enemyWakeInst.count, 0);

  // MOBILE preset spray cap path
  const vfxMob = createWaterVfx(scene, textures, { preset: 'MOBILE' });
  state.level = 2;
  state.jungleMix = 0;
  for (let i = 0; i < 10; i++) {
    vfxMob.update({ dt: 1 / 60, state, arwing, arenas, renderScrollZ: i });
  }
  assert.equal(vfxMob.enemyWakeInst.count, 2);
});

test('S2 Canyon Goliath combat blade tips and bottom pod emit river splashes during approach and combat', () => {
  const goliath = makeMockGoliathBoss();
  goliath.subPhase = 'A';
  goliath.root.visible = true;
  goliath.baseRootZ = -60;
  goliath.root.position.set(0, 0, -60);
  const state = {
    level: 2,
    phaseTimer: 0,
    bossRevealT: 1,
    bossApproachActive: true,
    bossApproachTargetScrollZ: 1000,
    worldScrollZ: 1000,
    fsm: { current: GAME_STATE.BOSS_COMBAT },
    vfxRngState: 123,
    rngState: 456,
  };
  const kin = { shipPos: new THREE.Vector3(0, 8, 0), shipVel: new THREE.Vector3() };
  const outbox = createOutbox(256);
  const sys = createBossSystem({
    state,
    kin,
    outbox,
    physicsEngine: { intersectsBoaPhysicalPlayer: () => false, intersectsBossBeamPlayer: () => false },
    getActiveBoss: () => goliath,
    spawnEnemyBolt: () => {},
    spawnFireball: () => {},
    damagePlayer: () => {},
  });

  // Off-horizon approach guard (z < -240 -> 0 splashes)
  state.worldScrollZ = 600;
  sys.stepAnchoredBossApproach(1 / 60);
  let offHorizonCount = 0;
  outbox.drain((e) => {
    if (e.type === SIM_EVENT.VFX_WATER_SPLASH) offHorizonCount++;
  });
  assert.equal(offHorizonCount, 0);

  // Active combat oscillation: lower diagonal blades slice into Red Canyon river (y <= 1.0)
  state.bossApproachActive = false;
  state.worldScrollZ = 1000;
  goliath.root.position.z = -60;
  const combatTags = [];
  for (let i = 0; i < 240; i++) {
    sys.stepPhase2Boss(1 / 60);
    outbox.drain((e) => {
      if (e.type === SIM_EVENT.VFX_WATER_SPLASH) combatTags.push(e.s1);
    });
  }
  assert.ok(
    combatTags.filter((t) => t === 'goliath_blade').length >= 4,
    `Expected >=4 goliath_blade combat river splashes, got ${combatTags}`
  );
});

test('Gerstner water swell SSOT: S1 ocean & S2 rapids match analytical slopes, fade at horizon, and stay strictly zero in S3', () => {
  assert.equal(WATER_SWELL_SPEC.waves.length, 4);
  assert.equal(evalWaterSwellFade(0, -25, 0), 1);
  assert.equal(evalWaterSwellFade(0, -25, 1), 0);
  assert.equal(evalWaterSwellFade(300, -25, 0), 0);
  const midFade = evalWaterSwellFade(210, -25, 0);
  assert.ok(midFade > 0.2 && midFade < 0.8);

  // S1 ocean swell: non-zero bounded relief, zero-alloc out reuse, and exact finite-difference slope parity
  const out = { dx: 0, dy: 0, dz: 0, slopeX: 0, slopeZ: 0, crest: 0 };
  const s1 = sampleWaterSwell(4.2, -31.5, 3.7, 0, 0, -10, out, 1.0);
  assert.equal(s1, out);
  assert.ok(Math.abs(s1.dy) <= 0.55);
  const eps = 1e-4;
  const hXp = sampleWaterSwell(4.2 + eps, -31.5, 3.7, 0, 0, -10, {}, 1.0).dy;
  const hXm = sampleWaterSwell(4.2 - eps, -31.5, 3.7, 0, 0, -10, {}, 1.0).dy;
  const hZp = sampleWaterSwell(4.2, -31.5 + eps, 3.7, 0, 0, -10, {}, 1.0).dy;
  const hZm = sampleWaterSwell(4.2, -31.5 - eps, 3.7, 0, 0, -10, {}, 1.0).dy;
  assert.ok(Math.abs(s1.slopeX - (hXp - hXm) / (2 * eps)) < 1e-3);
  assert.ok(Math.abs(s1.slopeZ - (hZp - hZm) / (2 * eps)) < 1e-3);

  // S1 peak amplitude is softer (~0.30..0.52m) and strictly higher than S2 canyon rapids (~0.12..0.30m)
  let maxS1 = 0;
  let maxS2 = 0;
  let maxCrestS1 = 0;
  for (let i = 0; i < 64; i++) {
    const x = (i % 8) * 5 - 17;
    const z = Math.floor(i / 8) * 5 - 40;
    const a = sampleWaterSwell(x, z, 2.4, 0, 0, z, {}, 1.0);
    const b = sampleWaterSwell(x, z, 2.4, 1, 0, z, {}, 1.0);
    maxS1 = Math.max(maxS1, Math.abs(a.dy));
    maxS2 = Math.max(maxS2, Math.abs(b.dy));
    maxCrestS1 = Math.max(maxCrestS1, a.crest);
  }
  assert.ok(maxS1 > 0.25 && maxS1 <= 0.52, `Unexpected S1 max swell: ${maxS1}`);
  assert.ok(maxS2 > 0.12 && maxS2 < maxS1, `Expected S2 rapids (${maxS2}) < S1 ocean (${maxS1})`);
  assert.ok(maxCrestS1 > 0.35, `Expected constructive crest > 0.35, got ${maxCrestS1}`);

  // Regression lock (S2 intro high-frequency vibration): ramping biomeMix 0 -> 1 at large scrollZ & time
  // must stay monotonic/linear per step with zero phase whipping (d(phase)/d(biomeMix) === 0).
  let prevH = sampleWaterSwell(6.5, -8020.0, 120.0, 0, 0, -20, {}, 1.0).dy;
  let maxStepDelta = 0;
  for (let step = 1; step <= 50; step++) {
    const curH = sampleWaterSwell(6.5, -8020.0, 120.0, step / 50, 0, -20, {}, 1.0).dy;
    maxStepDelta = Math.max(maxStepDelta, Math.abs(curH - prevH));
    prevH = curH;
  }
  assert.ok(maxStepDelta < 0.015, `Expected smooth biomeMix ramp (<0.015m/step), got ${maxStepDelta}`);

  // heightScale = 0 flattens surface; heightScale = 2 doubles displacement cleanly
  const flat = sampleWaterSwell(4.2, -31.5, 3.7, 0, 0, -10, {}, 0);
  assert.equal(flat.dy, 0);
  const dbl = sampleWaterSwell(4.2, -31.5, 3.7, 0, 0, -10, {}, 2.0);
  assert.ok(Math.abs(dbl.dy - s1.dy * 2) < 1e-6);

  // syncWaterSwellSettings & advanceWaterSwellTime clamp cleanly and wrap smoothly
  syncWaterSwellSettings({ waterSwellHeight: 1.4, waterSwellFoam: 0.6 });
  assert.equal(SHARED_WATER_UNIFORMS.uSwellHeight.value, 1.4);
  assert.equal(SHARED_WATER_UNIFORMS.uSwellFoam.value, 0.6);
  syncWaterSwellSettings(null);
  assert.equal(SHARED_WATER_UNIFORMS.uSwellHeight.value, 1.0);
  assert.equal(SHARED_WATER_UNIFORMS.uSwellFoam.value, 1.0);
  SHARED_WATER_UNIFORMS.uSwellTime.value = WATER_SWELL_TIME_WRAP - 0.05;
  const wrapped = advanceWaterSwellTime(0.1, 1.5);
  assert.ok(wrapped >= 0 && wrapped < 1.0);
  // Regression lock (audit F1): wrapping at WATER_SWELL_TIME_WRAP (exact 40*PI*k common period)
  // must produce zero Gerstner phase discontinuity across S1 ocean & S2 canyon rapids
  for (const bMix of [0, 1]) {
    const beforeWrap = sampleWaterSwell(4.2, -31.5, WATER_SWELL_TIME_WRAP, bMix, 0, -10, {}, 1.0);
    const afterWrap = sampleWaterSwell(4.2, -31.5, 0, bMix, 0, -10, {}, 1.0);
    assert.ok(
      Math.abs(beforeWrap.dy - afterWrap.dy) < 1e-4,
      `Expected phase-continuous wrap (biomeMix=${bMix}), got dy delta ${Math.abs(beforeWrap.dy - afterWrap.dy)}`
    );
    assert.ok(Math.abs(beforeWrap.dx - afterWrap.dx) < 1e-4);
    assert.ok(Math.abs(beforeWrap.dz - afterWrap.dz) < 1e-4);
    assert.ok(Math.abs(beforeWrap.slopeX - afterWrap.slopeX) < 1e-4);
    assert.ok(Math.abs(beforeWrap.slopeZ - afterWrap.slopeZ) < 1e-4);
  }
  const frozen = advanceWaterSwellTime(0, 1.5);
  assert.equal(frozen, wrapped);
  SHARED_WATER_UNIFORMS.uSwellTime.value = 0;

  // S3 Amazon (jungleMix = 1): strictly zero across all components
  const s3 = sampleWaterSwell(4.2, -31.5, 3.7, 0, 1, -10, out, 1.0);
  assert.equal(s3.dx, 0);
  assert.equal(s3.dy, 0);
  assert.equal(s3.dz, 0);
  assert.equal(s3.slopeX, 0);
  assert.equal(s3.slopeZ, 0);
  assert.equal(s3.crest, 0);
});

test('buildOceanSurfaceGeometry creates corridor-dense graded grids across presets and syncOceanMeshDetail swaps cleanly', () => {
  const geoMob = buildOceanSurfaceGeometry('MOBILE');
  const geoBal = buildOceanSurfaceGeometry('BALANCED');
  const geoHigh = buildOceanSurfaceGeometry('HIGH');
  const geoTbdrUltra = buildOceanSurfaceGeometry('ULTRA', { id: 'TBDR_MOBILE' });
  assert.equal(geoMob.userData.swellTier, 'MOBILE');
  assert.equal(geoBal.userData.swellTier, 'MID');
  assert.equal(geoHigh.userData.swellTier, 'HIGH');
  assert.equal(geoTbdrUltra.userData.swellTier, 'MID');
  assert.equal(geoMob.attributes.position.count, 57 * 73);
  assert.equal(geoBal.attributes.position.count, 77 * 97);
  assert.equal(geoHigh.attributes.position.count, 97 * 121);
  assert.equal(geoTbdrUltra.attributes.position.count, 77 * 97);

  // Corridor cell width near x=0 is much finer than outer horizon cell width near x=460
  const pos = geoHigh.attributes.position;
  const centerIdx = 48;
  const centerStepX = Math.abs(pos.getX(centerIdx + 1) - pos.getX(centerIdx));
  const outerStepX = Math.abs(pos.getX(96) - pos.getX(95));
  assert.ok(centerStepX < 2.2, `Expected dense corridor cell < 2.2m, got ${centerStepX}`);
  assert.ok(outerStepX > 15, `Expected stretched horizon cell > 15m, got ${outerStepX}`);

  // syncOceanMeshDetail no-ops on same tier, swaps & disposes on tier change, respects lockedByStage, and guards null
  assert.equal(syncOceanMeshDetail(null, 'MOBILE'), false);
  const mesh = new THREE.Mesh(geoHigh, new THREE.MeshBasicMaterial());
  let disposed = false;
  geoHigh.dispose = () => {
    disposed = true;
  };
  assert.equal(syncOceanMeshDetail(mesh, 'ULTRA'), false);
  assert.equal(disposed, false);
  geoHigh.userData.lockedByStage = 's4-island';
  assert.equal(syncOceanMeshDetail(mesh, 'MOBILE'), false);
  assert.equal(disposed, false);
  assert.equal(mesh.geometry, geoHigh);
  delete geoHigh.userData.lockedByStage;
  assert.equal(syncOceanMeshDetail(mesh, 'MOBILE'), true);
  assert.equal(disposed, true);
  assert.equal(mesh.geometry.userData.swellTier, 'MOBILE');

  // Shared GLSL & uniform sync carry biomeMix/jungleMix cleanly
  assert.ok(WATER_SWELL_GLSL.includes('evalWaterSwell('));
  assert.ok(WATER_SWELL_GLSL.includes('evalWaterSwellHeight('));
  syncWaterShaderUniforms(5.0, 120.0, null, 0.75, 0.25);
  assert.equal(SHARED_WATER_UNIFORMS.uBiomeMix.value, 0.75);
  assert.equal(SHARED_WATER_UNIFORMS.uJungleMix.value, 0.25);
});

test('applyInterpolatedTransforms applies visual Gerstner buoyancy to S1/S2 rafts and surface craft while leaving S3 untouched', () => {
  const raft = {
    kind: 'raft',
    mesh: new THREE.Object3D(),
    prevPos: new THREE.Vector3(3, 0, -18),
    currPos: new THREE.Vector3(3, 0, -18),
    physTiltX: 0,
    physTiltZ: 0,
    approachCleared: false,
  };
  const skimmer = {
    kind: 'skimmer',
    mesh: new THREE.Object3D(),
    prevPos: new THREE.Vector3(-4, 0.8, -22),
    currPos: new THREE.Vector3(-4, 0.8, -22),
    prevQuat: new THREE.Quaternion(),
    currQuat: new THREE.Quaternion(),
    age: 5.0,
    baseScale: 1,
    hitFlash: 0,
  };
  const piranha = {
    kind: 'piranha',
    mesh: new THREE.Object3D(),
    prevPos: new THREE.Vector3(2, 0.8, -20),
    currPos: new THREE.Vector3(2, 0.8, -20),
    prevQuat: new THREE.Quaternion(),
    currQuat: new THREE.Quaternion(),
    age: 5.0,
    baseScale: 1,
    hitFlash: 0,
  };
  const makeArgs = (level, biomeMix, jungleMix, enemySlot) => ({
    alpha: 1,
    liveTime: 4.2,
    state: {
      level,
      biomeMix,
      jungleMix,
      worldSpeed: 72,
      worldScrollZ: 120,
      prevWorldScrollZ: 120,
      plateauY: 0,
      fsm: { current: GAME_STATE.GAME_OVER, activePhase: 1 },
    },
    kin: {
      shipPos: new THREE.Vector3(0, 4, 0),
      shipPrevPos: new THREE.Vector3(0, 4, 0),
      shipVel: new THREE.Vector3(),
      prevAttitudeQuat: new THREE.Quaternion(),
      currAttitudeQuat: new THREE.Quaternion(),
      prevRollQuat: new THREE.Quaternion(),
      currRollQuat: new THREE.Quaternion(),
      bank: 0,
      bankVel: 0,
      yaw: 0,
      camPos: new THREE.Vector3(0, 7, 14),
      camPrevPos: new THREE.Vector3(0, 7, 14),
      camQuat: new THREE.Quaternion(),
      camPrevQuat: new THREE.Quaternion(),
      focal: 34,
    },
    arwing: {
      shipRoot: new THREE.Object3D(),
      attitudePivot: new THREE.Object3D(),
      rollSpinPivot: new THREE.Object3D(),
      ailerons: [new THREE.Object3D(), new THREE.Object3D()],
      rudders: [],
      visuals: {},
    },
    camera: new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 500),
    orbitControls: { update() {} },
    sceneryList: [raft],
    jungleSceneryList: [raft],
    speedLines: {
      lines: { visible: false, geometry: { attributes: { position: { needsUpdate: false } } } },
      mat: { opacity: 0 },
      positions: new Float32Array(0),
      seeds: [],
    },
    arenas: {
      enemyPoolList: [{ activeCount: 1, activeIndices: [0], slots: [enemySlot] }],
      projectilePool: { activeCount: 0, activeIndices: [], slots: [] },
      ringPoolList: [],
      debrisPool: { activeCount: 0, activeIndices: [], slots: [] },
    },
  });

  // S1 Ocean: visual heave + slope tilt applied without mutating sim currPos
  const expectedRaft = sampleWaterSwell(3, -18 - 120, 4.2, 0, 0, -18, {});
  const expectedSkim = sampleWaterSwell(-4, -22 - 120, 4.2, 0, 0, -22, {});
  applyInterpolatedTransforms(makeArgs(1, 0, 0, skimmer));
  assert.ok(Math.abs(raft.mesh.position.y - expectedRaft.dy * 0.9) < 1e-4);
  assert.equal(raft.currPos.y, 0);
  assert.ok(Math.abs(skimmer.mesh.position.y - (0.8 + expectedSkim.dy * 0.85)) < 1e-4);
  assert.equal(skimmer.currPos.y, 0.8);

  // S3 Amazon (jungleMix = 1): piranha keeps exact flat render y=0.8 (untouched)
  applyInterpolatedTransforms(makeArgs(3, 0, 1, piranha));
  assert.equal(piranha.mesh.position.y, 0.8);
});

test('waterVfx dual concurrent splashes preserve biomeMix without intra-sector ramping divergence', () => {
  const scene = new THREE.Scene();
  const textures = { oceanFoamMap: new THREE.DataTexture(new Uint8Array(16), 2, 2) };
  const vfx = createWaterVfx(scene, textures, { preset: 'HIGH' });
  const arwing = {
    shipRoot: new THREE.Object3D(),
    attitudePivot: new THREE.Object3D(),
    rollSpinPivot: new THREE.Object3D(),
  };
  arwing.shipRoot.position.set(0, 14, 0);
  const state = {
    level: 1,
    biomeMix: 0.15,
    jungleMix: 0,
    worldSpeed: 72,
    plateauY: 0,
    fsm: { current: GAME_STATE.CORRIDOR },
    shipDamage: null,
  };

  vfx.spawnSplash(0, 0, -10, 1.5, 2.0, 0.15, 0);
  vfx.spawnSplash(2, 0, -12, 1.5, 2.0, 0.85, 0);

  // Update with state.biomeMix = 0.55 (different from individual splash biomeMixes)
  state.biomeMix = 0.55;
  vfx.update({ dt: 1 / 60, state, arwing, renderScrollZ: 0 });

  const splashCol = vfx.splashColInst.geometry.attributes.aSplashBiome;
  const splashRing = vfx.splashRingInst.geometry.attributes.aRingMeta;

  assert.ok(splashCol);
  assert.ok(splashRing);

  assert.ok(Math.abs(splashCol.getX(0) - 0.15) < 1e-4);
  assert.ok(Math.abs(splashCol.getX(1) - 0.85) < 1e-4);

  assert.ok(Math.abs(splashRing.getW(0) - 0.15) < 1e-4);
  assert.ok(Math.abs(splashRing.getW(1) - 0.85) < 1e-4);
});
