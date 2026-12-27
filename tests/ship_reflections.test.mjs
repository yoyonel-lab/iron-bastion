import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { GPU_SHIP_REFL_BUDGETS, resolveShipReflectionBudget } from '../src/core/gpuBudgets.js';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { PRESETS, loadSettings } from '../src/core/settings.js';
import { SETTING_DOMAINS } from '../src/core/settingsStore.js';
import { createWaterReflectionSystem } from '../src/graphics/waterReflections.js';
import { buildCubeMipDescriptors, createShipReflectionSystem } from '../src/graphics/shipReflections.js';
import { estimateRenderTargetBytes, auditGpuResources } from '../src/graphics/vramAudit.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import {
  SHARED_SHIP_EXPLO_LIGHT_UNIFORMS,
  bindShipExploLightUniforms,
  SHIP_EXPLO_LIGHT_FRAG_PARS,
  createPyroBatches,
  syncPyroBatches,
} from '../src/graphics/pyroVfx.js';

function createMockRenderer({ halfFloat = true } = {}) {
  let currentRT = null;
  let currentFace = 0;
  let currentMip = 0;
  const renderCalls = [];
  const mipmapTriggers = [];

  return {
    coordinateSystem: THREE.WebGLCoordinateSystem,
    autoClear: true,
    xr: { enabled: false },
    extensions: {
      has: (name) => (name === 'EXT_color_buffer_float' ? halfFloat : false),
    },
    getRenderTarget: () => currentRT,
    getActiveCubeFace: () => currentFace,
    getActiveMipmapLevel: () => currentMip,
    setRenderTarget(rt, face = 0, mip = 0) {
      if (currentRT && currentRT !== rt && currentRT.texture?.mipmapsAutoUpdate) {
        mipmapTriggers.push({ rt: currentRT, face: currentFace });
      }
      currentRT = rt;
      currentFace = face;
      currentMip = mip;
    },
    clear() {},
    render(scene, camera) {
      renderCalls.push({ scene, camera, rt: currentRT, face: currentFace });
    },
    renderCalls,
    mipmapTriggers,
  };
}

test('GPU_SHIP_REFL_BUDGETS and resolveShipReflectionBudget clamp modes 0..4', () => {
  assert.equal(Object.keys(GPU_SHIP_REFL_BUDGETS).length, 5);
  assert.equal(resolveShipReflectionBudget(0).enabled, false);
  assert.equal(resolveShipReflectionBudget({ shipReflectionMode: 1 }).size, 32);
  assert.equal(resolveShipReflectionBudget({ shipReflectionMode: 1 }).interval, 2);
  assert.equal(resolveShipReflectionBudget({ shipReflectionMode: 2 }).size, 64);
  assert.equal(resolveShipReflectionBudget({ shipReflectionMode: 2 }).interval, 2);
  assert.equal(resolveShipReflectionBudget({ shipReflectionMode: 3 }).size, 64);
  assert.equal(resolveShipReflectionBudget({ shipReflectionMode: 3 }).interval, 1);
  assert.equal(resolveShipReflectionBudget({ shipReflectionMode: 3 }).halfFloat, true);
  assert.equal(resolveShipReflectionBudget({ shipReflectionMode: 4 }).size, 128);
  assert.equal(resolveShipReflectionBudget({ shipReflectionMode: 99 }).mode, 4);
  assert.equal(resolveShipReflectionBudget({ shipReflectionMode: -3 }).mode, 0);
  assert.equal(resolveShipReflectionBudget(null).mode, 3);
});

test('PRESETS and loadSettings expose sanitized shipReflectionMode per tier', () => {
  assert.equal(PRESETS.MOBILE.shipReflectionMode, 1);
  assert.equal(PRESETS.PERFORMANCE.shipReflectionMode, 1);
  assert.equal(PRESETS.BALANCED.shipReflectionMode, 2);
  assert.equal(PRESETS.HIGH.shipReflectionMode, 3);
  assert.equal(PRESETS.ULTRA.shipReflectionMode, 4);

  const loaded = loadSettings({});
  assert.ok(loaded.shipReflectionMode >= 0 && loaded.shipReflectionMode <= 4);
  assert.equal(SETTING_DOMAINS.graphics.has('shipReflectionMode'), true);
});

test('buildCubeMipDescriptors produces complete WebGL2 cube LOD pyramid', () => {
  const m32 = buildCubeMipDescriptors(32);
  assert.deepEqual(
    m32.map((m) => m.width),
    [32, 16, 8, 4, 2]
  );
  const m64 = buildCubeMipDescriptors(64);
  assert.deepEqual(
    m64.map((m) => m.width),
    [64, 32, 16, 8, 4, 2]
  );
  const m128 = buildCubeMipDescriptors(128);
  assert.deepEqual(
    m128.map((m) => m.width),
    [128, 64, 32, 16, 8, 4, 2]
  );
});

test('estimateRenderTargetBytes accounts for all 6 faces on WebGLCubeRenderTarget', () => {
  const cubeRgba8 = new THREE.WebGLCubeRenderTarget(64, {
    generateMipmaps: true,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
  });
  const bytes = estimateRenderTargetBytes(cubeRgba8);
  // Color: 64*64*6*4*(4/3) = 131072, Depth: 64*64*6*4 = 98304 -> total = 229376
  assert.equal(bytes.color, 131072);
  assert.equal(bytes.depth, 98304);
  assert.equal(bytes.total, 229376);
  cubeRgba8.dispose();
});

test('createShipReflectionSystem initializes full 6-face capture, time-slices 1 face/frame, and hides Arwing proxy', () => {
  const renderer = createMockRenderer({ halfFloat: true });
  const skyMat = new THREE.ShaderMaterial({
    uniforms: { uBiomeMix: { value: 0 }, uJungleMix: { value: 0 } },
    vertexShader: 'void main() { gl_Position = vec4(0.0); }',
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  });
  skyMat.customProgramCacheKey = () => 'mock-sky-v1';

  const waterRefl = createWaterReflectionSystem({
    renderer,
    skyMat,
    settings: { waterReflectionMode: 0, preset: 'MOBILE' },
  });
  const arwing = createArwingRig({});
  arwing.shipRoot.position.set(1.5, 6.5, -4.0);
  arwing.shipRoot.updateMatrixWorld(true);
  waterRefl.registerArwingProxy(arwing);

  const debugScene = new THREE.Scene();
  const shipRefl = createShipReflectionSystem({
    renderer,
    scene: debugScene,
    waterReflections: waterRefl,
    settings: { shipReflectionMode: 3 },
  });
  shipRefl.bindArwing(arwing);

  const state = { level: 1, plateauY: 0, simTime: 0.1, fsm: { current: 'PLAYING' } };

  // Frame 1: initial full 6-face capture + hardware mipmap generation + PMREM tagging
  shipRefl.update({ state, arwing });
  assert.equal(renderer.renderCalls.length, 6);
  assert.equal(renderer.mipmapTriggers.length, 1);
  const dbg = shipRefl.getDebugState();
  assert.equal(dbg.rtInitialized, true);
  assert.equal(dbg.cubeRT.texture.isPMREMTexture, true);
  assert.equal(dbg.cubeRT.texture.mipmaps.length, 6);
  assert.equal(dbg.cubeRT.texture.type, THREE.HalfFloatType);

  const stats1 = shipRefl.getStats();
  assert.equal(stats1.active, true);
  assert.equal(stats1.fullCaptures, 1);
  assert.equal(stats1.size, 64);

  // Verify Arwing PBR materials received the live cube texture while waterFloor is hidden post-pass
  let envBoundCount = 0;
  arwing.shipRoot.traverse((obj) => {
    if (obj.isMesh && obj.material?.envMap === dbg.cubeRT.texture) envBoundCount++;
  });
  assert.ok(envBoundCount >= 3, 'Expected Arwing PBR meshes to bind the live ship cube envMap');

  const reflScene = waterRefl.getDebugState().reflectionScene;
  const floorMesh = reflScene.getObjectByName('shipReflWaterFloor');
  assert.ok(floorMesh, 'Water floor mesh must exist in shared proxy scene');
  assert.equal(floorMesh.visible, false, 'Water floor must be hidden outside ship cubemap pass');
  assert.deepEqual(Object.keys(floorMesh.geometry.attributes), ['position']);

  // Subsequent 6 frames: 1 face per frame, mipmaps regenerated only on face 5
  renderer.renderCalls.length = 0;
  renderer.mipmapTriggers.length = 0;
  for (let f = 0; f < 6; f++) {
    state.simTime += 0.016;
    shipRefl.update({ state, arwing });
    assert.equal(renderer.renderCalls.length, f + 1);
    assert.equal(renderer.renderCalls[f].face, f);
  }
  assert.equal(renderer.mipmapTriggers.length, 1);
  assert.equal(renderer.mipmapTriggers[0].face, 5);

  // Sector transition triggers clean full 6-face recapture
  renderer.renderCalls.length = 0;
  state.level = 2;
  state.simTime += 0.016;
  shipRefl.update({ state, arwing });
  assert.equal(renderer.renderCalls.length, 6);
  assert.equal(shipRefl.getStats().fullCaptures, 2);

  // Mode 0 (Off) disposes cube RT and clears Arwing envMap back to null (static scene.environment fallback)
  shipRefl.syncSettings({ shipReflectionMode: 0 });
  assert.equal(shipRefl.getRenderTargets().length, 0);
  assert.equal(shipRefl.getStats().enabled, false);
  let remainingBound = 0;
  arwing.shipRoot.traverse((obj) => {
    if (obj.isMesh && obj.material?.envMap) remainingBound++;
  });
  assert.equal(remainingBound, 0);

  shipRefl.dispose();
  waterRefl.dispose();
  skyMat.dispose();
});

test('createShipReflectionSystem respects Eco 32px interval=2 and falls back to UnsignedByteType without EXT_color_buffer_float', () => {
  const renderer = createMockRenderer({ halfFloat: false });
  const waterRefl = createWaterReflectionSystem({
    renderer,
    settings: { waterReflectionMode: 0, preset: 'MOBILE' },
  });
  const arwing = createArwingRig({});
  arwing.shipRoot.position.set(0, 5, 0);
  arwing.shipRoot.updateMatrixWorld(true);

  const shipRefl = createShipReflectionSystem({
    renderer,
    waterReflections: waterRefl,
    settings: { shipReflectionMode: 1 },
  });
  shipRefl.bindArwing(arwing);

  const state = { level: 1, plateauY: 0, simTime: 0.1, fsm: { current: 'PLAYING' } };
  shipRefl.update({ state, arwing });
  assert.equal(renderer.renderCalls.length, 6);
  assert.equal(shipRefl.getDebugState().cubeRT.width, 32);
  assert.equal(shipRefl.getDebugState().cubeRT.texture.type, THREE.UnsignedByteType);
  assert.equal(shipRefl.getStats().halfFloat, false);

  // Interval=2: frame 2 skips, frame 3 renders face 0
  renderer.renderCalls.length = 0;
  state.simTime += 0.016;
  shipRefl.update({ state, arwing });
  assert.equal(renderer.renderCalls.length, 0);
  state.simTime += 0.016;
  shipRefl.update({ state, arwing });
  assert.equal(renderer.renderCalls.length, 1);

  // Switch to High (mode 3) without EXT_color_buffer_float -> still safely uses UnsignedByteType
  shipRefl.syncSettings({ shipReflectionMode: 3 });
  assert.equal(shipRefl.getDebugState().cubeRT.width, 64);
  assert.equal(shipRefl.getDebugState().cubeRT.texture.type, THREE.UnsignedByteType);

  // Photo/frozen mode captures once then stops re-rendering while frozen
  renderer.renderCalls.length = 0;
  state.fsm.current = GAME_STATE.PAUSED_PHOTO;
  shipRefl.update({ state, arwing });
  assert.equal(renderer.renderCalls.length, 6);
  renderer.renderCalls.length = 0;
  shipRefl.update({ state, arwing });
  assert.equal(renderer.renderCalls.length, 0);

  // Hidden ship skips capture cleanly
  arwing.shipRoot.visible = false;
  state.fsm.current = GAME_STATE.CORRIDOR;
  shipRefl.update({ state, arwing });
  assert.equal(shipRefl.getStats().active, false);
  arwing.shipRoot.visible = true;

  // Verify auditGpuResources reports zero pass contract errors with waterFloor in reflectionScene
  const scene = new THREE.Scene();
  scene.add(arwing.shipRoot);
  const audit = auditGpuResources({ scene, renderer, waterReflections: waterRefl });
  const extraAttrErrors = audit.warnings.filter((w) => w.code === 'PASS_GEO_EXTRA_ATTRS');
  assert.equal(extraAttrErrors.length, 0);

  shipRefl.dispose();
  waterRefl.dispose();
});

test('Ship reflection debug view toggles Mirror Chrome Isolate (mode 1) and Cubemap Cross Overlay (mode 2) losslessly', () => {
  const renderer = createMockRenderer({ halfFloat: true });
  renderer.getSize = (v) => v.set(1280, 720);
  renderer.getViewport = (v) => v.set(0, 0, 1280, 720);
  renderer.getScissor = (v) => v.set(0, 0, 1280, 720);
  renderer.getScissorTest = () => false;
  renderer.setViewport = () => {};
  renderer.setScissor = () => {};
  renderer.setScissorTest = () => {};

  const waterRefl = createWaterReflectionSystem({
    renderer,
    settings: { waterReflectionMode: 0, preset: 'MOBILE' },
  });
  const arwing = createArwingRig({});
  arwing.applyLivery({ shipLivery: 'CORNERIA', shipFinish: 'SATIN' });
  arwing.shipRoot.position.set(0, 5, 0);
  arwing.shipRoot.updateMatrixWorld(true);

  let sampleMat = null;
  arwing.shipRoot.traverse((o) => {
    if (!sampleMat && o.isMesh && o.material?.isMeshStandardMaterial) sampleMat = o.material;
  });
  const origRough = sampleMat.roughness;
  const origMetal = sampleMat.metalness;
  const origColor = sampleMat.color.getHex();

  const debugScene = new THREE.Scene();
  const shipRefl = createShipReflectionSystem({
    renderer,
    scene: debugScene,
    waterReflections: waterRefl,
    settings: { shipReflectionMode: 3 },
  });
  shipRefl.bindArwing(arwing);
  const state = { level: 1, plateauY: 0, simTime: 0.2, fsm: { current: GAME_STATE.CORRIDOR } };
  shipRefl.update({ state, arwing });

  // Mode 1: Mirror Chrome Isolate
  shipRefl.setDebug(1);
  assert.equal(shipRefl.getDebugMode(), 1);
  assert.equal(shipRefl.getStats().debug, 1);
  assert.equal(sampleMat.roughness, 0.0);
  assert.equal(sampleMat.metalness, 1.0);
  assert.equal(sampleMat.color.getHex(), 0xffffff);

  // Livery change while in debug preserves chrome override and updates restored base
  arwing.applyLivery({ shipLivery: 'STAR_WOLF', shipFinish: 'METALLIC' });
  assert.equal(sampleMat.roughness, 0.0);
  assert.equal(sampleMat.metalness, 1.0);

  // Mode 2: Chrome + 6-face Cubemap Cross Overlay render
  renderer.renderCalls.length = 0;
  shipRefl.setDebug(2);
  shipRefl.renderDebugOverlay(renderer);
  assert.equal(renderer.renderCalls.length, 1);

  // Mode 3: Chrome + 3D World Enclosing Cube Cage + Cross
  shipRefl.setDebug(3);
  assert.equal(shipRefl.getDebugMode(), 3);
  const cubeCage = debugScene.getObjectByName('shipReflDebugWorldCube');
  assert.ok(cubeCage, 'Expected lazy 3D enclosing cubemap cube in scene');
  assert.equal(cubeCage.visible, true);

  // Mode 0: lossless restore of latest livery (STAR_WOLF METALLIC) and hide 3D cube
  shipRefl.setDebug(0);
  assert.equal(cubeCage.visible, false);
  assert.equal(shipRefl.getDebugMode(), 0);
  assert.notEqual(sampleMat.roughness, 0.0);
  assert.notEqual(sampleMat.color.getHex(), 0xffffff);

  // Re-applying Corneria restores original values cleanly
  arwing.applyLivery({ shipLivery: 'CORNERIA', shipFinish: 'SATIN' });
  assert.equal(sampleMat.roughness, origRough);
  assert.equal(sampleMat.metalness, origMetal);
  assert.equal(sampleMat.color.getHex(), origColor);

  // Mode 0 overlay is a 0-DC no-op
  renderer.renderCalls.length = 0;
  shipRefl.renderDebugOverlay(renderer);
  assert.equal(renderer.renderCalls.length, 0);

  shipRefl.dispose();
  waterRefl.dispose();
});

test('createShipReflectionSystem covers edge branches: shipRoot-only rig, coordinateSystem switch, waterY=14, rebind, and disabled mode', () => {
  const renderer = createMockRenderer({ halfFloat: true });
  const waterRefl = createWaterReflectionSystem({
    renderer,
    settings: { waterReflectionMode: 0, preset: 'MOBILE' },
  });
  // Rig with shipRoot only (no rollSpinPivot) and stub setEnvMap
  let boundTex = null;
  let boundLod = -1;
  const shipOnlyRig = {
    shipRoot: new THREE.Group(),
    setEnvMap(tex, lod) {
      boundTex = tex;
      boundLod = lod;
    },
  };
  shipOnlyRig.shipRoot.position.set(2, 18, -10);

  const shipRefl = createShipReflectionSystem({
    renderer,
    waterReflections: waterRefl,
    settings: { shipReflectionMode: 4 },
  });
  // Unchanged syncSettings is a clean no-op
  shipRefl.syncSettings({ shipReflectionMode: 4 });
  assert.equal(shipRefl.getStats().size, 128);

  // Switch renderer coordinateSystem before capture to exercise coordinateSystem refresh
  renderer.coordinateSystem = THREE.WebGPUCoordinateSystem;
  const state = { level: 3, plateauY: 14, simTime: 1.0, fsm: { current: GAME_STATE.CORRIDOR } };
  shipRefl.update({ state, arwing: shipOnlyRig, forceFull: true });
  assert.ok(boundTex?.isPMREMTexture);
  assert.equal(boundLod, 6);

  // Re-binding an already-initialized system immediately applies texture
  let rebound = false;
  shipRefl.bindArwing({
    shipRoot: shipOnlyRig.shipRoot,
    setEnvMap(tex) {
      rebound = Boolean(tex);
    },
  });
  assert.equal(rebound, true);

  // Missing setEnvMap returns false
  assert.equal(shipRefl.bindArwing({}), false);

  // Disabled system skips cleanly
  shipRefl.syncSettings({ shipReflectionMode: 0 });
  shipRefl.update({ state, arwing: shipOnlyRig });
  assert.equal(shipRefl.getStats().active, false);

  // System without waterReflections skips cleanly
  const orphan = createShipReflectionSystem({
    renderer: {},
    waterReflections: null,
    settings: { shipReflectionMode: 2 },
  });
  orphan.update({ state, arwing: shipOnlyRig });
  assert.equal(orphan.getStats().active, false);
  orphan.dispose();

  shipRefl.dispose();
  waterRefl.dispose();
});

test('Part 2: Arwing hull + canopy bind SHARED_SHIP_EXPLO_LIGHT_UNIFORMS cleanly without breaking hdrCyanMat', () => {
  const uniforms = {};
  bindShipExploLightUniforms(uniforms);
  assert.equal(uniforms.uShipExploPosRad, SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploPosRad);
  assert.equal(uniforms.uShipExploCol, SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploCol);
  assert.doesNotThrow(() => bindShipExploLightUniforms(null));
  assert.ok(SHIP_EXPLO_LIGHT_FRAG_PARS.includes('evalShipExploPbrLight'));

  const scene = new THREE.Scene();
  const batchSet = createPyroBatches(scene, {});
  const colors = {
    fbCore: new THREE.Color(0xffaa33),
    ricCore: new THREE.Color(0xffeeaa),
    fbShock: new THREE.Color(0xffcc66),
    ricShock: new THREE.Color(0xffffff),
  };
  const cam = { position: new THREE.Vector3(0, 6, 10) };
  const mkFb = (x, y, z, scale, age, palette) => ({
    group: { visible: true, position: new THREE.Vector3(x, y, z), scale: new THREE.Vector3(scale, scale, scale) },
    age,
    life: 1.2,
    isRicochet: false,
    noShock: false,
    palette,
    coreScale: 1.2,
    coreOpacity: 0.9,
    coreColor: new THREE.Color(0xffaa33),
    shockScale: 2.0,
    shockAge: 0.1,
    shockOpacity: 0.5,
    shockColor: new THREE.Color(0xffcc66),
    puffOpacity: 0.9,
    puffCount: 0,
    puffs: [],
  });
  const pool = {
    activeCount: 2,
    activeIndices: [0, 1],
    slots: [mkFb(6, 5, -4, 3.0, 0.06, 0), mkFb(-8, 6, -12, 2.2, 0.08, 1)],
  };
  syncPyroBatches(batchSet, pool, colors, cam, 0, 'HIGH');
  const posArr = SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploPosRad.value;
  const colArr = SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploCol.value;
  assert.ok(posArr[0].w > 24 && posArr[0].w <= 48, `Expected extended ship radius >24m, got ${posArr[0].w}`);
  assert.ok(posArr[1].w > 0, 'Expected 2nd ship explosion light active on HIGH');
  assert.ok(colArr[0].x > colArr[0].z, 'Expected warm orange Kerosene palette on slot 0');
  assert.ok(colArr[1].z > colArr[1].x, 'Expected cool Nova Cyan palette on slot 1');

  syncPyroBatches(batchSet, pool, colors, cam, 0, 'MOBILE');
  assert.ok(posArr[0].w > 0);
  assert.equal(posArr[1].w, 0);

  syncPyroBatches(batchSet, { activeCount: 0, activeIndices: [], slots: [] }, colors, cam, 0, 'HIGH');
  assert.equal(posArr[0].w, 0);
  assert.equal(posArr[1].w, 0);

  const arwing = createArwingRig({});
  let dmgCompiled = false;
  let canopyCompiled = false;
  let basicHasNoExplo = true;

  arwing.shipRoot.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mat = obj.material;
    const progId = mat.customProgramCacheKey?.() || '';
    if (progId === 'arwing-part-dmg-v2-explo-v1' && !dmgCompiled) {
      const sh = {
        uniforms: {},
        vertexShader:
          '#include <common>\n#include <begin_vertex>\n#include <project_vertex>\n#include <fog_vertex>',
        fragmentShader:
          '#include <common>\n#include <metalnessmap_fragment>\n#include <lights_physical_fragment>\n#include <aomap_fragment>\nvec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;\n#include <opaque_fragment>',
      };
      mat.onBeforeCompile(sh, null);
      assert.equal(sh.uniforms.uShipExploPosRad, SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploPosRad);
      assert.ok(sh.fragmentShader.includes('evalShipExploPbrLight'));
      dmgCompiled = true;
    } else if (progId === 'arwing-canopy-explo-v1' && !canopyCompiled) {
      const sh = {
        uniforms: {},
        vertexShader: '#include <common>\n#include <beginnormal_vertex>\n#include <project_vertex>',
        fragmentShader: '#include <common>\n#include <opaque_fragment>',
      };
      mat.onBeforeCompile(sh, null);
      assert.equal(sh.uniforms.uShipExploPosRad, SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploPosRad);
      assert.ok(sh.vertexShader.includes('vCanopyWPos'));
      assert.ok(sh.fragmentShader.includes('evalShipExploPbrLight'));
      canopyCompiled = true;
    } else if (mat.isMeshBasicMaterial && progId === 'arwing-part-dmg-v1') {
      const sh = {
        uniforms: {},
        vertexShader: '#include <common>\n#include <begin_vertex>\n#include <project_vertex>',
        fragmentShader: '#include <common>\n#include <opaque_fragment>',
      };
      mat.onBeforeCompile(sh, null);
      if (sh.fragmentShader.includes('evalShipExploPbrLight') || sh.vertexShader.includes('objectNormal')) {
        basicHasNoExplo = false;
      }
    }
  });
  assert.equal(dmgCompiled, true);
  assert.equal(canopyCompiled, true);
  assert.equal(basicHasNoExplo, true);
});

test('Phase staggering: interval=2 alternates odd/even vs water pass; interval=1 defers face 5 only; forceFull never deferred', () => {
  const renderer = createMockRenderer({ halfFloat: true });
  const waterRefl = createWaterReflectionSystem({
    renderer,
    settings: { waterReflectionMode: 0, preset: 'MOBILE' },
  });
  const arwing = createArwingRig({});
  arwing.shipRoot.position.set(0, 5, 0);
  arwing.shipRoot.updateMatrixWorld(true);

  const shipRefl = createShipReflectionSystem({
    renderer,
    waterReflections: waterRefl,
    settings: { shipReflectionMode: 2 },
  });
  shipRefl.bindArwing(arwing);
  const state = { level: 1, plateauY: 0, simTime: 0.1, fsm: { current: GAME_STATE.CORRIDOR_PLAY } };

  // Frame 0: initial full 6-face capture is never deferred even when water rendered
  shipRefl.update({ state, arwing, deferForWaterPass: true, waterInterval: 2 });
  assert.equal(renderer.renderCalls.length, 6);
  assert.equal(shipRefl.getStats().collisionDefers, 0);

  // Frame 1 (water skipped): interval=2 skips naturally
  renderer.renderCalls.length = 0;
  shipRefl.update({ state, arwing, deferForWaterPass: false, waterInterval: 2 });
  assert.equal(renderer.renderCalls.length, 0);

  // Frame 2 (water rendered): ship collides and defers once (does NOT increment framesSinceFace)
  shipRefl.update({ state, arwing, deferForWaterPass: true, waterInterval: 2 });
  assert.equal(renderer.renderCalls.length, 0);
  assert.equal(shipRefl.getStats().collisionDefers, 1);

  // Frame 3 (water skipped): ship renders face 0 on odd frame
  shipRefl.update({ state, arwing, deferForWaterPass: false, waterInterval: 2 });
  assert.equal(renderer.renderCalls.length, 1);
  assert.equal(renderer.renderCalls[0].face, 0);

  // Frame 4 (water rendered): natural skip; Frame 5 (water skipped): renders face 1
  renderer.renderCalls.length = 0;
  shipRefl.update({ state, arwing, deferForWaterPass: true, waterInterval: 2 });
  assert.equal(renderer.renderCalls.length, 0);
  shipRefl.update({ state, arwing, deferForWaterPass: false, waterInterval: 2 });
  assert.equal(renderer.renderCalls.length, 1);
  assert.equal(renderer.renderCalls[0].face, 1);
  assert.equal(shipRefl.getStats().collisionDefers, 1);

  // forceFull is never deferred
  renderer.renderCalls.length = 0;
  shipRefl.update({ state, arwing, forceFull: true, deferForWaterPass: true, waterInterval: 2 });
  assert.equal(renderer.renderCalls.length, 6);
  assert.equal(shipRefl.getStats().collisionDefers, 1);

  // interval=1 with waterInterval=2 defers ONLY face 5 + PMREM mipgen (max 1-frame shift, zero starvation)
  shipRefl.syncSettings({ shipReflectionMode: 3 });
  renderer.renderCalls.length = 0;
  shipRefl.update({ state, arwing, deferForWaterPass: true, waterInterval: 2 });
  assert.equal(renderer.renderCalls.length, 6); // initial full after resize/mode change
  for (let f = 0; f < 5; f++) {
    renderer.renderCalls.length = 0;
    shipRefl.update({ state, arwing, deferForWaterPass: true, waterInterval: 2 });
    assert.equal(renderer.renderCalls.length, 1);
    assert.equal(renderer.renderCalls[0].face, f);
  }
  const defersBefore = shipRefl.getStats().collisionDefers;
  renderer.renderCalls.length = 0;
  shipRefl.update({ state, arwing, deferForWaterPass: true, waterInterval: 2 });
  assert.equal(renderer.renderCalls.length, 0);
  assert.equal(shipRefl.getStats().collisionDefers, defersBefore + 1);
  // Zero starvation: even if water rendered again on the next frame, face 5 proceeds
  shipRefl.update({ state, arwing, deferForWaterPass: true, waterInterval: 2 });
  assert.equal(renderer.renderCalls.length, 1);
  assert.equal(renderer.renderCalls[0].face, 5);

  // Regression (#282 Pass 1): when waterInterval === 1 (renders every frame), interval=2 ship
  // cubemap MUST NOT defer (preserves exact 1-in-2 Hz cadence, zero spurious collisionDefers)
  shipRefl.syncSettings({ shipReflectionMode: 2 });
  renderer.renderCalls.length = 0;
  shipRefl.update({ state, arwing, deferForWaterPass: true, waterInterval: 1 });
  assert.equal(renderer.renderCalls.length, 6);
  const defersAtFullWater = shipRefl.getStats().collisionDefers;
  let renderedCount = 0;
  for (let i = 0; i < 6; i++) {
    renderer.renderCalls.length = 0;
    shipRefl.update({ state, arwing, deferForWaterPass: true, waterInterval: 1 });
    renderedCount += renderer.renderCalls.length;
  }
  assert.equal(renderedCount, 3, 'interval=2 must render exactly 3 faces across 6 frames when waterInterval=1');
  assert.equal(shipRefl.getStats().collisionDefers, defersAtFullWater);

  shipRefl.dispose();
  waterRefl.dispose();
});
