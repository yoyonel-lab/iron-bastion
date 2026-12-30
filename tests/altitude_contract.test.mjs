// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  DEFAULT_WATERFALL_TRANSITION_SPAN_M,
  createAltitudeFrame,
  syncAltitudeFrame,
  evalFloorYAtZ,
  evalSmoothFloorYAtZ,
  resolveAltitudeFrame,
  resolveRenderFloorY,
  computePlanarReflectionTransition,
  INACTIVE_TRANSITION_Z,
} from '../src/core/altitudeContract.js';
import {
  SHARED_ALTITUDE_UNIFORMS,
  SHARED_WATERLINE_UNIFORMS,
  SHARED_RIVER_MIST_UNIFORMS,
  syncWaterlineUniforms,
  syncRiverMistUniforms,
} from '../src/graphics/surfaceFxShader.js';
import { createBiomeVistaRings } from '../src/graphics/backdrop.js';
import { createEnvironment } from '../src/graphics/environment.js';
import { bindParallaxAtlas, clearParallaxAtlas } from '../src/graphics/parallaxState.js';
import { createWaterReflectionSystem, SHARED_WATER_REFL_UNIFORMS } from '../src/graphics/waterReflections.js';
import { createOceanEnvironment } from '../src/graphics/environmentWater.js';
import { createShipReflectionSystem } from '../src/graphics/shipReflections.js';
import { createBossShadowPass } from '../src/graphics/bossShadows.js';
import { updateSpeedLines } from '../src/graphics/arwingVisuals.js';
import { createContactAoSystem } from '../src/graphics/contactAo.js';
import { createWaterVfx } from '../src/graphics/waterVfx.js';
import { createPrecomputedGiSystem, SHARED_GI_UNIFORMS } from '../src/graphics/giSystem.js';
import { createDomMock } from './helpers/mocks.mjs';
import { buildTextures } from '../src/graphics/textures.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { createSectorController } from '../src/gameplay/sector.js';
import { finalizeScenery } from '../src/app/sectorLifecycle.js';
import { updateSceneryVisuals } from '../src/graphics/sceneVisualSystems.js';
import { GAME_STATE } from '../src/core/gameFsm.js';

test('1. createAltitudeFrame and basic properties', () => {
  const frame = createAltitudeFrame();
  assert.equal(frame.renderFloorY, 0);
  assert.equal(frame.isDualTierActive, false);
  assert.equal(typeof frame.evalFloorYAtZ, 'function');
  assert.equal(typeof frame.evalSmoothFloorYAtZ, 'function');
});

test('2. syncAltitudeFrame with phase 1 waterfall and alpha interpolation', () => {
  const frame = createAltitudeFrame();
  const state = {
    plateauY: 14.2,
    prevPlateauY: 0,
    fsm: { activePhase: 1 },
  };
  const activeScenery = {
    waterfallRig: {
      prevPos: { z: -100 },
      currPos: { z: -80 },
      mesh: { userData: { plateauHeight: 14.2 } },
    },
  };

  // alpha = 0.0
  syncAltitudeFrame(frame, state, activeScenery, 0.0);
  assert.equal(frame.renderFloorY, 0);
  assert.equal(frame.transitionZWorld, -100);

  // alpha = 0.5
  syncAltitudeFrame(frame, state, activeScenery, 0.5);
  assert.equal(frame.renderFloorY, 7.1);
  assert.equal(frame.transitionZWorld, -90);

  // alpha = 1.0
  syncAltitudeFrame(frame, state, activeScenery, 1.0);
  assert.equal(frame.renderFloorY, 14.2);
  assert.equal(frame.transitionZWorld, -80);
});

test('3. evalFloorYAtZ and evalSmoothFloorYAtZ spatial continuity', () => {
  const frame = createAltitudeFrame();
  frame.upperFloorY = 14.2;
  frame.lowerFloorY = 0;
  frame.transitionZWorld = -50;
  frame.transitionSpanM = 22;

  // Discrete evaluation
  assert.equal(evalFloorYAtZ(frame, -40), 14.2);
  assert.equal(evalFloorYAtZ(frame, -60), 0);

  // Smooth C1 evaluation across [wfZ - span, wfZ] => [-72, -50]
  assert.equal(evalSmoothFloorYAtZ(frame, -40), 14.2); // above lip
  assert.equal(evalSmoothFloorYAtZ(frame, -72), 0); // below chute base
  const midSmooth = evalSmoothFloorYAtZ(frame, -61);
  assert.ok(midSmooth > 0 && midSmooth < 14.2);
});

test('4. out-of-frustum, dual-tier, Phase 2, null/NaN edge cases', () => {
  const frame = createAltitudeFrame();

  // Phase 2 (waterfall ignored)
  syncAltitudeFrame(
    frame,
    { plateauY: 14, prevPlateauY: 14, fsm: { activePhase: 2 } },
    {
      waterfallRig: { currPos: { z: -50 } },
    },
    1
  );
  assert.equal(frame.isDualTierActive, false);
  assert.equal(frame.transitionZWorld, INACTIVE_TRANSITION_Z);

  // Out-of-frustum upper-only (wfZ = -500, far upstream)
  syncAltitudeFrame(
    frame,
    { plateauY: 14, prevPlateauY: 14, fsm: { activePhase: 1 } },
    {
      waterfallRig: { currPos: { z: -500 } },
    },
    1
  );
  assert.equal(frame.isDualTierActive, false);
  assert.equal(frame.minFloorY, 14);

  // Out-of-frustum lower-only (wfZ = 100, far downstream)
  syncAltitudeFrame(
    frame,
    { plateauY: 14, prevPlateauY: 14, fsm: { activePhase: 1 } },
    {
      waterfallRig: { currPos: { z: 100 } },
    },
    1
  );
  assert.equal(frame.isDualTierActive, false);
  assert.equal(frame.minFloorY, 0);

  // Null/NaN & method/fallback branch coverage (>= 80% branches on altitudeContract.js)
  const resolvedNull = resolveAltitudeFrame(null, 0.5);
  assert.equal(resolvedNull.renderFloorY, 0);
  assert.equal(resolveAltitudeFrame(5.5).renderFloorY, 5.5);
  assert.equal(resolveAltitudeFrame(frame), frame);
  assert.equal(resolveAltitudeFrame({ altitudeFrame: frame }), frame);
  assert.equal(resolveAltitudeFrame({ plateauY: 10, prevPlateauY: 4 }, 0.5).renderFloorY, 7);
  assert.equal(resolveRenderFloorY(NaN, 0.5), 0);
  assert.equal(resolveRenderFloorY(null, 0.5), 0);
  assert.equal(resolveRenderFloorY(3.25), 3.25);
  assert.equal(resolveRenderFloorY(frame), frame.renderFloorY);
  assert.equal(resolveRenderFloorY({ altitudeFrame: frame }), frame.renderFloorY);
  assert.equal(resolveRenderFloorY({ plateauY: NaN, prevPlateauY: 5 }, 0.5), 2.5);
  assert.equal(evalFloorYAtZ(null, 0), 0);
  assert.equal(evalSmoothFloorYAtZ(null, 0), 0);
  assert.equal(frame.evalFloorYAtZ(-10), 0);
  assert.equal(frame.evalSmoothFloorYAtZ(-10), 0);
  const dual = createAltitudeFrame();
  dual.upperFloorY = 14;
  dual.lowerFloorY = 0;
  dual.transitionZWorld = -20;
  dual.transitionSpanM = 0;
  assert.ok(dual.evalSmoothFloorYAtZ(-31) > 0 && dual.evalSmoothFloorYAtZ(-31) < 14);
  assert.equal(dual.evalFloorYAtZ(NaN), dual.renderFloorY);
  assert.equal(dual.evalSmoothFloorYAtZ(NaN), dual.renderFloorY);
  // Non-finite waterfallRig.currPos.z falls back to finite prevPos.z or disables dual-tier cleanly (zero NaN leak)
  syncAltitudeFrame(
    dual,
    { plateauY: 7, prevPlateauY: 7, fsm: { activePhase: 1 } },
    { waterfallRig: { prevPos: { z: -40 }, currPos: { z: NaN } } },
    0.5
  );
  assert.equal(dual.transitionZWorld, -40);
  syncAltitudeFrame(
    dual,
    { plateauY: 7, prevPlateauY: 7, fsm: { activePhase: 1 } },
    { waterfallRig: { prevPos: { z: NaN }, currPos: { z: NaN } } },
    0.5
  );
  assert.equal(dual.isDualTierActive, false);
  assert.equal(dual.transitionZWorld, INACTIVE_TRANSITION_Z);
  assert.equal(syncAltitudeFrame(dual, { plateauY: 4 }, null, NaN).renderFloorY, 4);
});

test('5. 0-GC reference reuse across sync and computePlanarReflectionTransition', () => {
  const frame = createAltitudeFrame();
  const outObj = { planeY: 0, fadeWeight: 1 };
  const res1 = computePlanarReflectionTransition(frame, outObj);
  assert.equal(res1, outObj);

  const synced = syncAltitudeFrame(frame, { plateauY: 7.95, prevPlateauY: 7.95 }, null, 1);
  assert.equal(synced, frame);
});

test('6. computePlanarReflectionTransition interpolation', () => {
  const frame = createAltitudeFrame();
  frame.upperFloorY = 14;
  frame.lowerFloorY = 0;
  frame.renderFloorY = 7; // mid

  const out = { planeY: 0, fadeWeight: 0 };
  computePlanarReflectionTransition(frame, out);
  assert.equal(out.planeY, 14);
  assert.equal(out.fadeWeight, 0);

  frame.renderFloorY = 14;
  computePlanarReflectionTransition(frame, out);
  assert.equal(out.planeY, 14);
  assert.equal(out.fadeWeight, 1);

  frame.renderFloorY = 0;
  computePlanarReflectionTransition(frame, out);
  assert.equal(out.planeY, 0);
  assert.equal(out.fadeWeight, 1);
});

test('7. surfaceFxShader: continuous waterline/riverMist across 7m (zero binary snap) & spatial uWaterAltProfile', () => {
  const prevWl = SHARED_WATERLINE_UNIFORMS.uWaterlineParams.value.clone();
  const prevRm = SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.clone();
  const prevAlt = SHARED_ALTITUDE_UNIFORMS.uWaterAltProfile.value.clone();
  try {
    // IEEE-754 float32 GLSL smoothstep(edge0, edge1, x) guard: edge0 < edge1 strictly holds on flat frames
    assert.ok(
      Math.fround(INACTIVE_TRANSITION_Z - DEFAULT_WATERFALL_TRANSITION_SPAN_M) <
        Math.fround(INACTIVE_TRANSITION_Z),
      'INACTIVE_TRANSITION_Z must preserve distinct float32 smoothstep edges (no GLSL UB)'
    );
    const frame = createAltitudeFrame();
    syncAltitudeFrame(
      frame,
      { prevPlateauY: 7.95, plateauY: 6.8, fsm: { activePhase: 1 } },
      { waterfallRig: { prevPos: { z: 8 }, currPos: { z: 9.2 }, mesh: { userData: { plateauHeight: 14 } } } },
      0.5
    );
    syncWaterlineUniforms(frame);
    syncRiverMistUniforms(1.0, frame);

    assert.ok(Math.abs(SHARED_WATERLINE_UNIFORMS.uWaterlineParams.value.x - 7.375) < 1e-6);
    assert.ok(Math.abs(SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.y - 7.375) < 1e-6);
    assert.equal(SHARED_ALTITUDE_UNIFORMS.uWaterAltProfile.value.x, 14);
    assert.equal(SHARED_ALTITUDE_UNIFORMS.uWaterAltProfile.value.y, 0);
    assert.ok(Math.abs(SHARED_ALTITUDE_UNIFORMS.uWaterAltProfile.value.z - 8.6) < 1e-6);
    // Zero 14m snap across 7.05 -> 6.95
    syncWaterlineUniforms(7.05);
    const yHi = SHARED_WATERLINE_UNIFORMS.uWaterlineParams.value.x;
    syncWaterlineUniforms(6.95);
    const yLo = SHARED_WATERLINE_UNIFORMS.uWaterlineParams.value.x;
    assert.ok(Math.abs(yHi - yLo) < 0.15, `expected smooth delta across 7m, got ${yHi} -> ${yLo}`);
  } finally {
    SHARED_WATERLINE_UNIFORMS.uWaterlineParams.value.copy(prevWl);
    SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.copy(prevRm);
    SHARED_ALTITUDE_UNIFORMS.uWaterAltProfile.value.copy(prevAlt);
  }
});

test('7b. waterReflections.update & S3 environmentWater shader smoothly crossfade uWaterReflParams.x across drop', () => {
  const prevMeta = SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta.value.clone();
  const prevParams = SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.clone();
  const renderer = {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    clear: () => {},
    render: () => {},
    autoClear: true,
  };
  const wr = createWaterReflectionSystem({ renderer, settings: { waterReflectionMode: 2 } });
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 500);
  camera.position.set(0, 22, 10);
  camera.lookAt(0, 14, -40);
  const frame = createAltitudeFrame();
  try {
    syncAltitudeFrame(
      frame,
      { prevPlateauY: 14, plateauY: 14, fsm: { activePhase: 1 } },
      { waterfallRig: { currPos: { z: -10 }, mesh: { userData: { plateauHeight: 14 } } } },
      1
    );
    wr.update({
      camera,
      state: { level: 3, plateauY: 14, fsm: { current: GAME_STATE.CORRIDOR_PLAY } },
      altitudeFrame: frame,
      forceRender: true,
    });
    assert.equal(SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta.value.x, 14);
    assert.equal(SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.x, 1);

    syncAltitudeFrame(
      frame,
      { prevPlateauY: 10, plateauY: 10, fsm: { activePhase: 1 } },
      { waterfallRig: { currPos: { z: 2 }, mesh: { userData: { plateauHeight: 14 } } } },
      1
    );
    wr.update({
      camera,
      state: { level: 3, plateauY: 10, fsm: { current: GAME_STATE.CORRIDOR_PLAY } },
      altitudeFrame: frame,
      forceRender: true,
    });
    const midWeight = SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.x;
    assert.ok(
      midWeight > 0.05 && midWeight < 0.95,
      `expected smooth fadeWeight in (0.05, 0.95), got ${midWeight}`
    );

    syncAltitudeFrame(
      frame,
      { prevPlateauY: 7, plateauY: 7, fsm: { activePhase: 1 } },
      { waterfallRig: { currPos: { z: 9 }, mesh: { userData: { plateauHeight: 14 } } } },
      1
    );
    wr.update({
      camera,
      state: { level: 3, plateauY: 7, fsm: { current: GAME_STATE.CORRIDOR_PLAY } },
      altitudeFrame: frame,
      forceRender: true,
    });
    assert.equal(SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.x, 0);
    assert.equal(SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.y, 0);

    const oceanScene = new THREE.Scene();
    const { oceanMat } = createOceanEnvironment(oceanScene, {}, { preset: 'HIGH' });
    const mockShader = {
      uniforms: {},
      vertexShader: '#include <common>\n#include <begin_vertex>\n#include <worldpos_vertex>',
      fragmentShader:
        '#include <common>\n#include <lights_physical_fragment>\n#include <aomap_fragment>\n#include <dithering_fragment>',
    };
    oceanMat.onBeforeCompile(mockShader);
    assert.ok(
      mockShader.fragmentShader.includes('pR.edge*0.88*uWaterReflParams.x') &&
        mockShader.fragmentShader.includes('pR.objMask*pR.edge*uWaterReflParams.x'),
      'S3 river planar reflection must scale by uWaterReflParams.x for smooth waterfall crossfade'
    );
    oceanMat.dispose();
  } finally {
    wr.dispose();
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta.value.copy(prevMeta);
    SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.copy(prevParams);
  }
});

test('8. backdrop vista-ring-amazon stays world-anchored on lowerFloorY (0 drift during S3 drop)', () => {
  const scene = new THREE.Scene();
  const rings = createBiomeVistaRings(scene);
  const frame = createAltitudeFrame();
  for (const py of [14, 7.95, 6.8, 0]) {
    syncAltitudeFrame(
      frame,
      { prevPlateauY: py, plateauY: py, fsm: { activePhase: 1 } },
      { waterfallRig: { currPos: { z: -20 }, mesh: { userData: { plateauHeight: 14 } } } },
      1
    );
    rings.update(0, 1, frame);
    assert.equal(rings.rings[2].position.y, 0, `vista-ring-amazon must stay anchored at 0 when plateauY=${py}`);
  }
});

test('9. shipReflections: smooth descent across 7m avoids 6-face snap recapture; teleport triggers recapture', () => {
  const renderCalls = [];
  const renderer = {
    getRenderTarget: () => null,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    setRenderTarget: () => {},
    clear: () => {},
    render: () => renderCalls.push(1),
    autoClear: true,
    xr: { enabled: false },
  };
  const waterReflections = {
    prepareExternalProxyScene: () => ({
      scene: new THREE.Scene(),
      drawCalls: 1,
      triangles: 12,
      restore: () => {},
    }),
  };
  const shipRoot = new THREE.Group();
  shipRoot.position.set(0, 16, 0);
  const arwing = { shipRoot, setEnvMap: () => {} };
  const shipRefl = createShipReflectionSystem({
    renderer,
    waterReflections,
    settings: { shipReflectionMode: 4 },
  });
  const state = {
    level: 3,
    plateauY: 14,
    prevPlateauY: 14,
    simTime: 0.1,
    fsm: { current: GAME_STATE.CORRIDOR_PLAY },
  };
  shipRefl.update({ state, arwing, forceFull: true });
  assert.equal(renderCalls.length, 6, 'initial forceFull renders 6 faces');

  // Smooth descent crossing 7m (steps of <= 1.2m): amortized 1 face/update, zero 6-face snap!
  for (const py of [12.5, 10.5, 8.5, 7.95, 6.8, 5.2, 3.0, 0.0]) {
    renderCalls.length = 0;
    state.plateauY = py;
    shipRefl.update({ state, arwing });
    assert.ok(
      renderCalls.length <= 1,
      `smooth step to ${py}m must not trigger 6-face snap (got ${renderCalls.length})`
    );
  }

  // Abrupt teleport 0 -> 14m (> 6m): triggers full 6-face recapture
  renderCalls.length = 0;
  state.plateauY = 14;
  shipRefl.update({ state, arwing });
  assert.equal(renderCalls.length, 6, 'teleport 0 -> 14m triggers 6-face recapture');
  shipRefl.dispose();
});

test('10. bossShadows: updateHeroFocus & fadeOutHeroFocus apply full 3D (dx, dy, dz) translation', () => {
  const uniforms = {
    uBossShadowMatrix: { value: new THREE.Matrix4() },
    uBossShadowMap: { value: null },
    uBossShadowTexelSize: { value: new THREE.Vector2(1, 1) },
    uBossShadowParams: { value: new THREE.Vector3() },
  };
  const depthMat = new THREE.MeshBasicMaterial();
  const renderer = {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    getScissorTest: () => false,
    setScissorTest: () => {},
    clear: () => {},
    render: () => {},
    autoClear: true,
  };
  const basis = {
    uRight: new THREE.Vector3(1, 0, 0),
    vUp: new THREE.Vector3(0, 1, 0),
    zBack: new THREE.Vector3(0, 0, 1),
  };
  const pass = createBossShadowPass({
    renderer,
    depthMat,
    basis,
    fallbackTex: new THREE.DataTexture(new Uint8Array(4), 1, 1),
    uniforms,
    createRenderTarget: (w, h) => ({
      width: w,
      height: h,
      depthTexture: new THREE.DataTexture(new Uint8Array(4), 1, 1),
      dispose: () => {},
    }),
  });
  const heroSlot = { kind: 'bridge' };
  const geo = new THREE.BoxGeometry(4, 4, 4);
  const inst = new THREE.InstancedMesh(geo, depthMat, 1);
  inst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(10, 14, -50));
  const heroBatch = {
    inst,
    slotInstIdx: new Map([[heroSlot, 0]]),
    slotBakeX: new Map([[heroSlot, 10]]),
    slotBakeY: new Map([[heroSlot, 14]]),
    slotBakeZ: new Map([[heroSlot, -50]]),
  };
  const shadowScene = new THREE.Scene();

  // Bake at (10, 14, -50) -> zero delta
  pass.updateHeroFocus({
    enabled: true,
    mapSize: 256,
    heroSlot,
    heroBatch,
    shadowScene,
    level: 3,
    plateauY: 0,
    currentX: 10,
    currentY: 14,
    currentZ: -50,
    bakedKeyTag: 'k1',
    instant: true,
  });
  const baseMat = uniforms.uBossShadowMatrix.value.clone();
  const pBase = new THREE.Vector3(10, 14, -50).applyMatrix4(baseMat);

  // Move slot in 3D by (+5, -4, +12) -> point moved by (+5, -4, +12) must project to identical NDC!
  pass.updateHeroFocus({
    enabled: true,
    mapSize: 256,
    heroSlot,
    heroBatch,
    shadowScene,
    level: 3,
    plateauY: 0,
    currentX: 15,
    currentY: 10,
    currentZ: -38,
    bakedKeyTag: 'k1',
  });
  const pMoved = new THREE.Vector3(15, 10, -38).applyMatrix4(uniforms.uBossShadowMatrix.value);
  assert.ok(
    pMoved.distanceTo(pBase) < 1e-4,
    `3D hero translation must preserve shadow projection (err=${pMoved.distanceTo(pBase)})`
  );

  // fadeOutHeroFocus also applies 3D translation
  pass.fadeOutHeroFocus(-35, 17, 9);
  const pFade = new THREE.Vector3(17, 9, -35).applyMatrix4(uniforms.uBossShadowMatrix.value);
  assert.ok(pFade.distanceTo(pBase) < 1e-4, `fadeOutHeroFocus 3D shift err=${pFade.distanceTo(pBase)}`);
  pass.dispose();
  geo.dispose();
  depthMat.dispose();
});

test('11. speedLines, contactAo, waterVfx & giSystem consume interpolated renderFloorY & spatial evalFloorYAtZ', () => {
  const sl = {
    lines: { visible: false },
    mat: { opacity: 0 },
    uniforms: {
      uScrollPhase: { value: 0 },
      uStreakLenScale: { value: 1 },
      uYOff: { value: 0 },
      uOpacity: { value: 0 },
    },
  };
  const slState = {
    level: 3,
    worldSpeed: 72,
    worldScrollZ: 100,
    prevWorldScrollZ: 98,
    prevPlateauY: 14,
    plateauY: 12.8,
    fsm: { current: GAME_STATE.CORRIDOR_PLAY, activePhase: 1 },
  };
  updateSpeedLines(sl, slState, 1.0, 0.5, false);
  assert.ok(Math.abs(sl.uniforms.uYOff.value - 13.4) < 1e-6, 'speedLines uYOff must interpolate at alpha=0.5');

  // Dual-tier contactAo & waterVfx: camera on upper plateau (14m), enemy in lower basin (z = -80 < wfZ = -20, y = 2.5m)
  const frame = createAltitudeFrame();
  syncAltitudeFrame(
    frame,
    { prevPlateauY: 14, plateauY: 14, fsm: { activePhase: 1 } },
    { waterfallRig: { currPos: { z: -20 }, mesh: { userData: { plateauHeight: 14 } } } },
    1
  );
  const scene = new THREE.Scene();
  const ao = createContactAoSystem(scene, null, { aoMode: 2, aoIntensity: 1 });
  const enemySlot = {
    kind: 'skimmer',
    dying: false,
    baseScale: 1,
    floorY: 14, // intentionally stale scalar; dual-tier spatial evalFloorYAtZ(-80) === 0 must win!
    mesh: { visible: true, position: new THREE.Vector3(0, 2.5, -80) },
  };
  const arenas = { enemyPoolList: [{ activeCount: 1, activeIndices: [0], slots: [enemySlot] }] };
  ao.update({
    arwing: null,
    arenas,
    state: { level: 3, plateauY: 14, fsm: { current: GAME_STATE.CORRIDOR_PLAY, activePhase: 1 } },
    altitudeFrame: frame,
  });
  assert.equal(
    ao.getStats().enemyCount,
    1,
    'lower-basin enemy at y=2.5, z=-80 gets contact AO on y=0 despite plateauY=14'
  );

  const wvfx = createWaterVfx(scene, {}, { preset: 'HIGH' });
  const arwing = {
    shipRoot: { visible: true, position: new THREE.Vector3(0, 20, 0) },
    attitudePivot: { quaternion: new THREE.Quaternion() },
    rollSpinPivot: { quaternion: new THREE.Quaternion() },
  };
  wvfx.update({
    dt: 1 / 60,
    state: {
      level: 3,
      plateauY: 14,
      jungleMix: 1,
      worldSpeed: 72,
      fsm: { current: GAME_STATE.CORRIDOR_PLAY, activePhase: 1 },
    },
    altitudeFrame: frame,
    arwing,
    arenas,
    renderScrollZ: 0,
  });
  assert.equal(
    wvfx.getStats().enemyWakeActive,
    1,
    'lower-basin skimmer at y=2.5 emits water wake on y=0 despite plateauY=14'
  );

  // GI spatial profile activates on dual-tier and deactivates when flat
  const gi = createPrecomputedGiSystem({ settings: { giMode: 2, giIntensity: 1 } });
  gi.update({
    state: { level: 3, plateauY: 14, fsm: { current: GAME_STATE.CORRIDOR_PLAY, activePhase: 1 } },
    altitudeFrame: frame,
  });
  assert.ok(SHARED_GI_UNIFORMS.uGiAltProfile.value.w > 0, 'uGiAltProfile.w > 0 when dual-tier active');
  const flatFrame = createAltitudeFrame();
  syncAltitudeFrame(flatFrame, { plateauY: 0, prevPlateauY: 0, fsm: { activePhase: 1 } }, null, 1);
  gi.update({
    state: { level: 1, plateauY: 0, fsm: { current: GAME_STATE.CORRIDOR_PLAY, activePhase: 1 } },
    altitudeFrame: flatFrame,
  });
  assert.equal(SHARED_GI_UNIFORMS.uGiAltProfile.value.w, 0, 'uGiAltProfile.w === 0 when flat');
});

test('12. S3 gorgeBackdrop persists across full S3 corridor -> boss approach -> boss combat and stays hidden in S1/S2', () => {
  createDomMock();
  const mats = createMaterialLibrary(buildTextures());
  const worldPropsGroup = new THREE.Group();
  const s3List = spawnJungleScenery(worldPropsGroup, mats);
  const gorge = s3List.gorgeBackdrop;
  assert.ok(gorge, 'spawnJungleScenery exposes persistent gorgeBackdrop');
  assert.equal(gorge, s3List.bossBackdrop.userData.gorgeMesh, 'reuses boss gorgeMesh (0 extra VRAM)');
  assert.equal(
    gorge.parent,
    worldPropsGroup,
    'reparented on worldPropsGroup independent of bossBackdrop visibility'
  );
  assert.equal(gorge.position.z, -252);
  assert.equal(gorge.scale.x, 1.32);

  // finalizeScenery copies gorgeBackdrop metadata and hides until sector activation
  const targetList = [];
  finalizeScenery(targetList, s3List, null, 'sector3', 'scenery');
  assert.equal(targetList.gorgeBackdrop, gorge, 'finalizeScenery preserves gorgeBackdrop metadata');
  assert.equal(gorge.visible, false, 'finalizeScenery hides gorgeBackdrop until S3 active');

  // Sector visibility gating: hidden on S1/S2, visible on S3
  const state = { level: 1, fsm: { activePhase: 1 } };
  const ctrl = createSectorController({
    state,
    kin: {},
    fsm: state.fsm,
    sceneryList: [],
    canyonSceneryList: [],
    jungleSceneryList: targetList,
  });
  ctrl.syncSceneryVisibility();
  assert.equal(gorge.visible, false, 'S3 gorgeBackdrop hidden in Sector 1');
  state.level = 2;
  ctrl.syncSceneryVisibility();
  assert.equal(gorge.visible, false, 'S3 gorgeBackdrop hidden in Sector 2');
  state.level = 3;
  ctrl.syncSceneryVisibility();
  assert.equal(gorge.visible, true, 'S3 gorgeBackdrop visible throughout Sector 3');

  // Visual glide: Phase 1 corridor (-252 / 1.32) -> Boss Approach midpoint -> Boss Arena (-148 / 1.0)
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 500);
  const wCtx = { scrollZ: 0, biomeMix: 0, jungleMix: 1, swellTime: 0, swellHeight: 0 };
  s3List.bossBackdrop.visible = false;
  updateSceneryVisuals(targetList, 1, 1.0, cam, { fsm: { activePhase: 1 } }, null, 1 / 60, false, wCtx);
  assert.equal(gorge.visible, true);
  assert.equal(gorge.position.y, 0);
  assert.equal(gorge.position.z, -252);
  assert.equal(gorge.scale.x, 1.32);

  s3List.bossBackdrop.visible = true;
  s3List.bossBackdrop.position.z = -292; // p = 0.5 => smoothstep(0.5) = 0.5
  updateSceneryVisuals(targetList, 1, 1.5, cam, { fsm: { activePhase: 2 } }, null, 1 / 60, false, wCtx);
  assert.ok(Math.abs(gorge.position.z - -200) < 1e-4, `expected mid glide z=-200, got ${gorge.position.z}`);
  assert.ok(Math.abs(gorge.scale.x - 1.16) < 1e-4, `expected mid glide scale=1.16, got ${gorge.scale.x}`);

  s3List.bossBackdrop.position.z = -148;
  updateSceneryVisuals(targetList, 1, 2.0, cam, { fsm: { activePhase: 2 } }, null, 1 / 60, false, wCtx);
  assert.equal(gorge.position.z, -148);
  assert.equal(gorge.scale.x, 1.0);
});

test('13. createEnvironment.updateBiome preserves full spatial AltitudeFrame for S3 vista/parallax/wildlife across waterfall drop', async () => {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x9ec8bc, 95, 315);
  const vec4 = new THREE.Vector4();
  const renderer = {
    coordinateSystem: THREE.WebGLCoordinateSystem,
    capabilities: { isWebGL2: true, maxTextureSize: 4096, getMaxAnisotropy: () => 4 },
    extensions: { has: () => true, get: () => ({}) },
    state: { buffers: { depth: { setMask() {} }, color: { setMask() {} } } },
    getContext: () => ({ getExtension: () => null }),
    getPixelRatio: () => 1,
    setPixelRatio() {},
    setSize() {},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getViewport: (v) => v.copy(vec4),
    setViewport: () => {},
    getScissor: (v) => v.copy(vec4),
    setScissor: () => {},
    getScissorTest: () => false,
    setScissorTest: () => {},
    getClearColor: (c) => c.set(0, 0, 0),
    getClearAlpha: () => 1,
    setClearColor: () => {},
    clear: () => {},
    render: () => {},
    compile: () => {},
    toneMapping: THREE.AgXToneMapping,
    toneMappingExposure: 1.0,
    outputColorSpace: THREE.SRGBColorSpace,
    shadowMap: { enabled: false, autoUpdate: true },
    xr: { enabled: false },
  };
  const textures = buildTextures();
  const env = createEnvironment(scene, renderer, textures, { preset: 'HIGH', ibl: 0.6 }, null, {
    initialBiome: 3,
    deferBiomeStrips: false,
  });
  await env.preloadS3BiomeFeatures();
  bindParallaxAtlas(3, new THREE.DataTexture(new Uint8Array(4), 1, 1));
  try {
    const frame = createAltitudeFrame();
    const wfScenery = {
      waterfallRig: { prevPos: { z: -42 }, currPos: { z: -40 }, mesh: { userData: { plateauHeight: 14 } } },
    };
    syncAltitudeFrame(frame, { prevPlateauY: 14, plateauY: 14, fsm: { activePhase: 1 } }, wfScenery, 1.0);
    env.updateBiome(0, 1, frame, 1);

    const amazonRing = env.vistaRings[2];
    assert.ok(amazonRing, 'vista-ring-amazon must exist');
    assert.equal(
      amazonRing.position.y,
      0,
      'vista-ring-amazon must stay anchored on lowerFloorY=0, not slide up to 14m'
    );

    const pMesh = scene.getObjectByName('biome-parallax-impostors');
    const bwMesh = scene.getObjectByName('biome-parallax-backwall');
    assert.ok(pMesh && bwMesh, 'S3 parallax curtains and backwall must be mounted');
    const bwAlt = /** @type {any} */ (bwMesh).material.uniforms.uAltParams.value;
    assert.equal(bwAlt.x, 14, 'parallax backwall upperFloorY must be 14m');
    assert.equal(bwAlt.y, 0, 'parallax backwall lowerFloorY must be 0m');
    assert.equal(bwAlt.z, -40, 'parallax backwall transitionZWorld must track waterfall Z (-40m)');

    // Mid-plunge frame (renderFloorY = 7m, waterfall lip at z = 6m): horizon still 0m, escarpment still (14, 0, 6)
    wfScenery.waterfallRig.prevPos.z = 4;
    wfScenery.waterfallRig.currPos.z = 8;
    syncAltitudeFrame(frame, { prevPlateauY: 8, plateauY: 6, fsm: { activePhase: 1 } }, wfScenery, 0.5);
    env.updateBiome(0, 1, frame, 1);
    assert.equal(amazonRing.position.y, 0, 'vista-ring-amazon must not drift to renderFloorY=7m mid-drop');
    assert.equal(bwAlt.x, 14);
    assert.equal(bwAlt.y, 0);
    assert.equal(bwAlt.z, 6);

    // v2 curved Bishop rail: anchors backdrop to waterFloorY (0) rather than fluctuating spline lowerFloorY (12)
    const v2Frame = createAltitudeFrame();
    v2Frame.corridorRail = { mock: true };
    v2Frame.waterFloorY = 0;
    v2Frame.lowerFloorY = 12;
    v2Frame.upperFloorY = 20;
    env.updateBiome(0, 1, v2Frame, 1);
    assert.equal(amazonRing.position.y, 0, 'v2 rail keeps vista-ring-amazon anchored on waterFloorY=0');
  } finally {
    clearParallaxAtlas(3);
    env.disposePmrem();
    env.parallaxCurtains.dispose();
    env.jungleWildlife.dispose();
  }
});

test('14. S3 waterfall spatial water splashes & mist droplets never float at plateauY (+14m) downstream of escarpment', async () => {
  const { createHeadlessGame } = await import('../scripts/st4d/bootstrap.mjs');
  const { SIM_EVENT } = await import('../src/core/outbox.js');
  const { GAME_EVENT } = await import('../src/core/gameFsm.js');
  const { evalWaterYAtZ } = await import('../src/core/altitudeContract.js');

  const g = createHeadlessGame({ seed: 42 });
  const af = createAltitudeFrame();
  g.sim.startMission({ startLevel: 3 });

  const floatingSplashes = [];
  let upstreamSplashCount = 0;
  let downstreamSplashCount = 0;
  for (let tick = 0; tick < 1350; tick++) {
    g.keys.Space = true;
    g.sim.stepPhysics(1 / 60);
    const wf = g.jungleSceneryList.waterfallRig;
    if (wf && wf.currPos.z > -130 && wf.currPos.z < 30 && tick % 20 === 0) {
      g.sim.triggerNovaBomb();
    }
    syncAltitudeFrame(af, g.state, g.jungleSceneryList);
    g.sim.outbox.drain((s) => {
      if (s.type !== SIM_EVENT.VFX_WATER_SPLASH) return;
      const trueWaterY = evalWaterYAtZ(af, s.c);
      if (wf && s.c >= wf.currPos.z + 2) upstreamSplashCount++;
      if (wf && s.c < wf.currPos.z - 2) downstreamSplashCount++;
      if (Math.abs(s.b - trueWaterY) > 0.25) {
        floatingSplashes.push({ tick, tag: s.s1, splashY: s.b, trueWaterY, z: s.c, wfZ: wf?.currPos.z });
      }
    });
  }
  assert.ok(
    upstreamSplashCount > 0,
    'Must exercise upstream upper-plateau splashes (+14m) before waterfall plunge'
  );
  assert.ok(
    downstreamSplashCount > 0,
    'Must exercise downstream lower-basin splashes (0m) during S3 waterfall approach'
  );
  assert.deepEqual(floatingSplashes, [], 'Zero VFX_WATER_SPLASH events may float above true spatial waterY');

  // Verify transitionDirector death-dive kinematics & splash downstream of escarpment while plateauY is still +14m
  g.sim.startMission({ startLevel: 3 });
  g.sim.skipTransition();
  g.jungleSceneryList.waterfallRig.currPos.z = 12;
  g.state.plateauY = 14;
  g.kin.shipPos.set(0, 2.2, -18);
  g.kin.shipVel.set(0, -16, 0);
  g.sim.fsm.dispatch(GAME_EVENT.SHIELD_DEPLETED);
  g.sim.outbox.drain(() => {});
  const deathSplashes = [];
  for (let i = 0; i < 60; i++) {
    g.sim.stepPhysics(1 / 30);
    g.sim.outbox.drain((s) => {
      if (s.type === SIM_EVENT.VFX_WATER_SPLASH && s.s1 === 'arwing') deathSplashes.push(s.b);
    });
  }
  assert.deepEqual(deathSplashes, [0], 'Downstream S3 death-dive splash must land at y=0, not plateauY (+14m)');

  // Also verify waterVfx.stepMistPool & Arwing wake during mid-waterfall plunge (wfZ = +10m, plateauY = 8m)
  const scene = new THREE.Scene();
  const wvfx = createWaterVfx(scene, {}, { preset: 'HIGH' });
  const frame = createAltitudeFrame();
  syncAltitudeFrame(
    frame,
    { prevPlateauY: 8, plateauY: 8, fsm: { activePhase: 1 } },
    { waterfallRig: { prevPos: { z: 10 }, currPos: { z: 10 }, mesh: { userData: { plateauHeight: 14 } } } },
    1
  );
  // Spawn a splash in the lower basin (z = -40 < wfZ = +10, y = 0) while camera plateauY is still 8m
  wvfx.spawnSplash(0, 0, -40, 2.0, 2.8, 0, 0);
  const arwing = {
    shipRoot: { visible: true, position: new THREE.Vector3(0, 9.2, 0) }, // z = 0 < wfZ = +10 -> true water is y = 0, alt = 9.2m!
    attitudePivot: { quaternion: new THREE.Quaternion() },
    rollSpinPivot: { quaternion: new THREE.Quaternion() },
  };
  wvfx.update({
    dt: 1 / 60,
    state: {
      level: 3,
      plateauY: 8,
      jungleMix: 1,
      worldSpeed: 72,
      fsm: { current: GAME_STATE.CORRIDOR_PLAY, activePhase: 1 },
    },
    altitudeFrame: frame,
    arwing,
    arenas: null,
    renderScrollZ: 0,
  });
  assert.equal(
    wvfx.wakeMesh.visible,
    false,
    'Arwing at y=9.2, z=0 downstream of wfZ=+10 must not draw mid-air wake at y=8'
  );
  assert.ok(wvfx.getStats().mistActive > 0, 'Splash must emit active mist droplets');
  const mistMat = new THREE.Matrix4();
  wvfx.mistInst.getMatrixAt(0, mistMat);
  const mistY = mistMat.elements[13];
  assert.ok(mistY >= 0.12 && mistY < 3.0, `Lower-basin splash droplets must stay near y=0, got y=${mistY}`);
});
