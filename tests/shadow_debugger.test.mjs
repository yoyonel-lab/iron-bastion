import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { createDebugClock, DEBUG_SCENE_PRESETS } from '../src/app/debugClock.js';
import { createShadowDebugger } from '../src/graphics/shadowDebugger.js';
import { createDepthPipOverlay, createMicroPatchOverlay } from '../src/graphics/shadowLixelViz.js';
import { createShadowInspectorPanel } from '../src/ui/shadowInspectorPanel.js';
import { bindInputHandlers } from '../src/input/keyboardMouse.js';
import { SHARED_STATIC_SHADOW_UNIFORMS, createStaticShadowSystem } from '../src/graphics/staticShadows.js';
import { SHARED_HORIZON_UNIFORMS, createMaterialLibrary } from '../src/graphics/materials.js';
import { buildTextures } from '../src/graphics/textures.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createContactAoSystem } from '../src/graphics/contactAo.js';
import { createWaterVfx } from '../src/graphics/waterVfx.js';

createDomMock();

function makeMockRenderer() {
  let renderCalls = 0;
  let activeTarget = null;
  let scissorTest = false;
  return {
    autoClear: true,
    info: { memory: { textures: 12, geometries: 40 } },
    getRenderTarget: () => activeTarget,
    setRenderTarget(rt) {
      activeTarget = rt;
    },
    getSize(out) {
      return out.set(1280, 720);
    },
    getScissorTest: () => scissorTest,
    setScissorTest(v) {
      scissorTest = Boolean(v);
    },
    setViewport() {},
    setScissor() {},
    clear() {},
    render() {
      renderCalls++;
    },
    getCalls: () => renderCalls,
  };
}

function makeClockHarness() {
  const state = {
    level: 1,
    simTime: 0,
    phaseTimer: 0,
    worldScrollZ: 0,
    prevWorldScrollZ: 0,
    worldSpeed: 72,
    plateauY: 0,
    biomeMix: 0,
    jungleMix: 0,
    bossRevealT: 1,
    bossApproachActive: false,
    bossApproachTargetScrollZ: 0,
    bossRevealStartScrollZ: 0,
    timeScale: 1,
    invulnTimer: 0,
    phaseInvulnTimer: 0,
    fsm: { current: 'CORRIDOR_PLAY', prev: 'STAGE_INTRO', stateTime: 0, activePhase: 1 },
  };
  const kin = {
    shipPos: new THREE.Vector3(0, 6.5, 0),
    shipPrevPos: new THREE.Vector3(0, 6.5, 0),
    camPos: new THREE.Vector3(0, 8.8, 13.5),
    camPrevPos: new THREE.Vector3(0, 8.8, 13.5),
    camQuat: new THREE.Quaternion(),
    camPrevQuat: new THREE.Quaternion(),
  };

  const makeList = () => {
    const arr = [
      {
        currPos: new THREE.Vector3(-36, 0, -50),
        prevPos: new THREE.Vector3(-36, 0, -50),
        mesh: { position: new THREE.Vector3(-36, 0, -50), visible: true },
        approachCleared: false,
      },
    ];
    arr.waterfallRig = {
      currPos: new THREE.Vector3(0, 0, -900),
      prevPos: new THREE.Vector3(0, 0, -900),
      mesh: { position: new THREE.Vector3(0, 0, -900), visible: true },
    };
    arr.bossBackdrop = {
      visible: false,
      position: new THREE.Vector3(0, 0, -150),
      userData: { currZ: -150, prevZ: -150 },
    };
    arr.syncInstances = () => {};
    return arr;
  };
  const sceneryList = makeList();
  const canyonSceneryList = makeList();
  const jungleSceneryList = makeList();

  const makeBoss = (hasSpine = false) => {
    const root = new THREE.Group();
    const carrierHull = new THREE.Group();
    root.add(carrierHull);
    const b = { root, carrierHull, currRootZ: -60, prevRootZ: -60 };
    if (hasSpine) {
      b.headGroup = new THREE.Group();
      b.spineSegments = [{ group: new THREE.Group(), girth: 0.9 }];
      carrierHull.add(b.headGroup, b.spineSegments[0].group);
    }
    return b;
  };
  const boss = makeBoss(false);
  const canyonBoss = makeBoss(false);
  const boaBoss = makeBoss(true);

  let renders = 0;
  let clockRef = null;
  const resetToLevel = (lvl, phase, fsmName) => {
    state.level = lvl;
    state.simTime = 0;
    state.worldScrollZ = 0;
    state.prevWorldScrollZ = 0;
    state.fsm.activePhase = phase;
    state.fsm.current = fsmName;
    state.bossRevealT = fsmName === 'BOSS_REVEAL' ? 0 : 1;
    sceneryList[0].currPos.set(-36, 0, -50);
    canyonSceneryList[0].currPos.set(-36, 0, -50);
    jungleSceneryList[0].currPos.set(-36, 0, -50);
    boaBoss.root.visible = lvl === 3 && phase === 2;
  };
  const sim = {
    startMission: ({ startLevel = 1 }) => resetToLevel(startLevel, 1, 'CORRIDOR_PLAY'),
    startBossReveal: (lvl) => resetToLevel(lvl, 1, 'BOSS_APPROACH'),
    enterLevel2: () => resetToLevel(2, 1, 'CORRIDOR_PLAY'),
    enterLevel3: () => resetToLevel(3, 1, 'CORRIDOR_PLAY'),
    enterPhase2Boss: (lvl) => resetToLevel(lvl, 2, 'BOSS_COMBAT'),
  };
  const loop = {
    flushResumeClock() {},
    renderCurrentFrame() {
      renders++;
    },
    stepDeterministicFrame(ticks = 1, shouldRender = true) {
      for (let i = 0; i < ticks; i++) {
        state.prevWorldScrollZ = state.worldScrollZ;
        state.worldScrollZ += 1.2;
        state.simTime += 1 / 60;
        const activeList =
          state.level === 3 ? jungleSceneryList : state.level === 2 ? canyonSceneryList : sceneryList;
        activeList[0].prevPos.copy(activeList[0].currPos);
        activeList[0].currPos.z += 1.2;
        if (clockRef && !clockRef.getStatus().presetId) clockRef.recordFrame();
      }
      if (shouldRender) renders++;
    },
  };
  const staticShadows = {
    invalidated: 0,
    invalidate() {
      this.invalidated++;
    },
  };

  clockRef = createDebugClock({
    state,
    kin,
    sim,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    boss,
    canyonBoss,
    boaBoss,
    getLoopRef: () => loop,
    staticShadows,
  });

  return {
    clock: clockRef,
    state,
    kin,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    boaBoss,
    getRenders: () => renders,
  };
}

test('debugClock supports deterministic preset scrubbing (stepForward / seekToTick / stepBackward) with exact parity', () => {
  const { clock, state, canyonSceneryList } = makeClockHarness();
  assert.equal(clock.loadPreset('unknown_preset'), false);

  for (const p of DEBUG_SCENE_PRESETS) {
    assert.equal(clock.loadPreset(p.id, { startPaused: true, initialTick: 0 }), true);
    assert.equal(clock.getStatus().presetId, p.id);
    assert.equal(clock.getStatus().paused, true);
  }

  clock.loadPreset('s2_boss_entry', { startPaused: true, initialTick: 10 });
  const scrollAt10 = state.worldScrollZ;
  const zAt10 = canyonSceneryList[0].currPos.z;
  assert.equal(clock.getStatus().tick, 10);

  clock.stepForward(15);
  assert.equal(clock.getStatus().tick, 25);
  assert.ok(state.worldScrollZ > scrollAt10);

  clock.stepBackward(15);
  assert.equal(clock.getStatus().tick, 10);
  assert.ok(Math.abs(state.worldScrollZ - scrollAt10) < 1e-6);
  assert.ok(Math.abs(canyonSceneryList[0].currPos.z - zAt10) < 1e-6);

  clock.seekToTick(10); // no-op seek still renders
  clock.seekToTick(0);
  assert.equal(clock.getStatus().tick, 0);
  clock.recordFrame();
  assert.equal(clock.getStatus().tick, 1);

  assert.equal(clock.setSpeed(0.25), 0.25);
  assert.equal(state.debugSpeedMul, 0.25);
  assert.equal(clock.setSpeed('bad'), 1);
  clock.togglePause();
  assert.equal(clock.getStatus().paused, false);
});

test('debugClock free-play 180-frame ring buffer records and rewinds state, scenery, and boss cleanly', () => {
  const { clock, state, jungleSceneryList, boaBoss } = makeClockHarness();
  clock.setActive(true);
  clock.clearPreset();
  state.level = 3;
  state.fsm.activePhase = 2;
  boaBoss.root.visible = true;
  boaBoss.root.position.set(1, 2, -60);

  assert.equal(clock.stepBackward(1), false); // empty ring

  clock.stepForward(5);
  assert.equal(clock.getStatus().ringLen, 5);
  const z5 = jungleSceneryList[0].currPos.z;

  clock.stepForward(3);
  assert.ok(jungleSceneryList[0].currPos.z > z5);

  assert.equal(clock.stepBackward(3), true);
  assert.equal(clock.getStatus().ringLen, 5);

  clock.setActive(false);
  assert.equal(clock.getStatus().active, false);
  assert.equal(clock.getStatus().ringLen, 0);
});

test('shadowDebugger & shadowLixelViz are lazy-allocated, switch 3rd cam, render PiP/Voxels/ROI64, and dispose cleanly', () => {
  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0 });
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 315);
  const s1 = spawnCorridorScenery(scene, mats);
  const s2 = spawnCanyonScenery(scene, mats);
  const s3 = spawnJungleScenery(scene, mats);
  const arwing = createArwingRig(textures);
  arwing.shipRoot.position.set(0, 4, 0);
  scene.add(arwing.shipRoot);
  const arenas = createWorldArenas(scene, textures);
  arenas.enemyPools.xfoil.slots[0].mesh.visible = true;
  arenas.ringPools.standard.slots[0].mesh.visible = true;
  arenas.debrisPool.slots[0].mesh.visible = true;
  const contactAo = createContactAoSystem(scene, textures.contactAoMap, { aoMode: 2, aoIntensity: 1.0 });
  const waterVfx = createWaterVfx(scene, textures);
  waterVfx.wakeMesh.visible = true;
  const oceanMat = new THREE.MeshStandardMaterial();
  const oceanMesh = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), oceanMat);
  scene.add(oceanMesh);
  const boss = createIronBastionBoss(mats);
  const canyonBoss = createCanyonGoliathBoss(mats);
  const boaBoss = createAmazonBoaBoss(mats);
  scene.add(boss.root, canyonBoss.root, boaBoss.root);

  const renderer = makeMockRenderer();
  const playerCam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 800);
  let activeCam = playerCam;
  const postfx = {
    setCamera: (c) => {
      activeCam = c;
    },
    getCamera: () => activeCam,
  };
  const settings = { preset: 'HIGH', staticShadowMode: 2, staticShadowStrength: 0.72 };
  const staticShadows = createStaticShadowSystem(renderer, settings);
  staticShadows.registerSectorCasters({
    level: 1,
    sceneryList: s1,
    extraStaticMeshes: [{ root: boss.carrierHull, sourceVisibility: boss.root, phase2Only: true }],
  });
  staticShadows.registerSectorCasters({ level: 2, sceneryList: s2 });
  staticShadows.registerSectorCasters({
    level: 3,
    sceneryList: s3,
    extraStaticMeshes: [
      { root: s3.bossBackdrop, sourceVisibility: s3.bossBackdrop, phase2Only: true, includeWhenScrolling: true },
    ],
  });

  const state = { level: 1, plateauY: 0, fsm: { activePhase: 1, current: 'CORRIDOR_PLAY' } };
  staticShadows.update({ state, boss, canyonBoss, boaBoss });

  // Live tuning API
  staticShadows.setTuning({ normalOffset: 0.42, depthBias: 0.002, pcfRadiusMul: 1.5, sunElevationDeg: 35 });
  assert.equal(staticShadows.getTuning().sunElevationDeg, 35);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.y, 1.5);
  staticShadows.resetTuning();
  assert.equal(staticShadows.getTuning().sunElevationDeg, 18);

  const dbg = createShadowDebugger({
    scene,
    renderer,
    playerCamera: playerCam,
    postfx,
    staticShadows,
    contactAo,
    oceanMat,
    waterVfx,
    arwing,
    arenas,
    boss,
    canyonBoss,
    boaBoss,
    sceneryList: s1,
    canyonSceneryList: s2,
    jungleSceneryList: s3,
    state,
  });

  // Zero allocation while disabled
  assert.equal(dbg.isEnabled(), false);
  assert.equal(dbg.isAllocated(), false);
  dbg.update();
  dbg.renderOverlay(renderer);
  assert.equal(dbg.isAllocated(), false);

  // Enable -> allocates lazily
  assert.equal(dbg.toggle(), true);
  assert.equal(dbg.isAllocated(), true);
  dbg.setOption('unknown_key', 123);
  assert.equal(dbg.getOptions().useThirdCam, false);
  dbg.update();
  dbg.renderOverlay(renderer);
  dbg.setOption('useThirdCam', true);
  assert.equal(activeCam, dbg.getDebugCamera());
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.z, 1.0);
  assert.equal(SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable.value, 1.0);
  assert.equal(state.debugThirdCamActive, true);
  assert.equal(scene.fog.far, 1600);
  s1.syncInstances?.({ phase: 1, scrolling: false, thirdCam: true });
  playerCam.aspect = 4 / 3;

  for (const preset of ['overview', 'side', 'light_eye', 'boss_focus']) {
    dbg.setOption('camPreset', preset);
    dbg.update();
  }

  // Level 2 Canyon Boss focus + Level 1 Boss focus
  state.level = 2;
  state.fsm.activePhase = 2;
  canyonBoss.root.visible = true;
  staticShadows.update({ state, boss, canyonBoss, boaBoss });
  dbg.setOption('camPreset', 'boss_focus');
  dbg.setOption('lixelSource', 'boss');
  dbg.update();

  state.level = 1;
  boss.root.visible = true;
  dbg.setOption('camPreset', 'boss_focus');
  dbg.update();

  // Test Fullscreen Micro-Patch Surface, 3D DDA (Atty 06), 3D+Recv, X-Ray, and Boss source
  state.level = 1;
  state.fsm.activePhase = 1;
  dbg.setOption('lixelSource', 'static');
  dbg.setOption('lixelSurfaceMode', 1);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.x, 1);
  dbg.setOption('microPatchMode', 1);
  dbg.setOption('microPatchGridDiv', 2);
  dbg.update();
  dbg.renderOverlay(renderer);
  dbg.setOption('microPatchMode', 2);
  dbg.setOption('microPatchXRay', true);
  dbg.setOption('hideOccluders', true);
  dbg.update();
  dbg.renderOverlay(renderer);
  dbg.setOption('microPatchMode', 3);
  dbg.update();
  dbg.renderOverlay(renderer);

  // Switch to S3 Boa Phase 2 so Boss Depth PiP & Boss Micro-Patch DDA (with Hide Occl) render too
  state.level = 3;
  state.fsm.activePhase = 2;
  boaBoss.root.visible = true;
  boaBoss.root.position.set(0, 6, -60);
  staticShadows.update({ state, boss, canyonBoss, boaBoss });
  dbg.setOption('lixelSource', 'boss');
  dbg.setOption('microPatchGridDiv', 8);
  dbg.setOption('camPreset', 'boss_focus');
  dbg.update();
  assert.equal(boaBoss.root.visible, false, 'Hide Occl must hide boss during main pass in 3D DDA');
  const callsBeforeOverlay = renderer.getCalls();
  dbg.renderOverlay(renderer);
  assert.equal(boaBoss.root.visible, true, 'renderOverlay must restore hidden boss before Player PiP');
  assert.ok(
    renderer.getCalls() > callsBeforeOverlay,
    'overlay must render Micro-Patch, Player PiP, and Depth PiPs'
  );

  // Role View (All / Occluders / Receivers) & exact live participation census across S1/S2/S3
  s3.waterfallRig.currPos.z = 80;
  s3.waterfallRig.mesh.visible = true;
  s3.bossBackdrop.visible = true;
  s3.bossBackdrop.position.z = -148;
  staticShadows.update({ state, boss, canyonBoss, boaBoss });
  contactAo.update({ arwing, arenas, boss, canyonBoss, boaBoss, state });
  const arwingBodyMesh = arwing.shipRoot.children.find((c) => c.isGroup)?.children?.[0];
  const origMat = arwingBodyMesh?.material;
  for (const mode of ['all', 'occluders', 'receivers']) {
    dbg.setOption('roleViewMode', mode);
    dbg.update();
    assert.ok(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.w > 0.5);
    if (mode === 'all') {
      // Exercise snapshotAndPauseOverrides / resumeOverrides while role overrides are active
      const liveRep = dbg.getParticipationReport();
      assert.ok(liveRep.totals.visibleDrawCalls > 0);
    }
    dbg.renderOverlay(renderer);
    if (origMat) assert.equal(arwingBodyMesh.material, origMat, 'renderOverlay must restore original materials');
  }
  const repS3 = dbg.getParticipationReport();
  assert.ok(repS3.passes.staticMap.drawCalls > 0);
  assert.equal(repS3.passes.bossMap.active, true);
  assert.equal(repS3.passes.contactAo.active, true);
  assert.ok(repS3.sceneByRole.ao_caster_recv.drawCalls > 0);
  assert.ok(repS3.sceneByRole.boss_caster_recv.drawCalls > 0);
  assert.ok(repS3.sceneByRole.receiver_only.drawCalls > 0);
  assert.ok(repS3.totals.visibleDrawCalls > 0);

  // S1 Phase 1 BOSS_APPROACH (S1 Approach Proxy + periodic ghosts) & Phase 2 BOSS_COMBAT (static boss hull)
  state.level = 1;
  state.bossApproachActive = true;
  state.fsm.activePhase = 2;
  state.fsm.current = 'BOSS_REVEAL';
  boss.root.visible = true;
  boss.root.position.z = -120;
  staticShadows.update({ state, boss, canyonBoss, boaBoss });
  const repS1Approach = dbg.getParticipationReport();
  assert.equal(repS1Approach.passes.bossMap.active, true);
  assert.ok(repS1Approach.passes.bossMap.label.includes('Approach'));

  state.bossApproachActive = false;
  state.fsm.current = 'BOSS_COMBAT';
  boss.root.position.z = -58;
  staticShadows.update({ state, boss, canyonBoss, boaBoss });
  const repS1 = dbg.getParticipationReport();
  assert.equal(repS1.passes.bossMap.active, false);
  assert.ok(repS1.sceneByRole.static_caster_recv.drawCalls > 0);

  // S2 Boss Goliath census (and inactive Contact AO branch)
  state.level = 2;
  canyonBoss.root.visible = true;
  staticShadows.update({ state, boss, canyonBoss, boaBoss });
  arwing.shipRoot.position.set(0, 99, 0);
  boss.root.visible = false;
  boaBoss.root.visible = false;
  canyonBoss.carrierHull.position.y = 99;
  arenas.enemyPools.xfoil.slots[0].mesh.visible = false;
  contactAo.update({ arwing, arenas, boss, canyonBoss, boaBoss, state });
  const repS2 = dbg.getParticipationReport();
  assert.equal(repS2.passes.bossMap.active, true);
  assert.ok(repS2.passes.bossMap.label.includes('Goliath'));
  assert.equal(repS2.passes.contactAo.active, false);

  dbg.setOption('roleViewMode', 'off');
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.w, 0.0);

  // Turning off microPatchMode releases lazy sceneDepthRT cleanly
  dbg.setOption('microPatchMode', 0);
  dbg.setOption('showFrustums', false);
  dbg.setOption('showPlayerPip', false);
  dbg.setOption('showDepthPip', false);
  dbg.update();
  dbg.renderOverlay(renderer);

  dbg.dispose();
  dbg.dispose(); // idempotent when already disposed
  assert.equal(dbg.isEnabled(), false);
  assert.equal(dbg.isAllocated(), false);
  assert.equal(activeCam, playerCam);
  assert.equal(SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt.value.x, 0);
  assert.equal(SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable.value, 0.0);
  assert.equal(state.debugThirdCamActive, false);
  assert.equal(scene.fog.far, 315);

  // Direct coverage for createMicroPatchOverlay resize, inactive boss guard, and releaseDepthRT
  const mp = createMicroPatchOverlay();
  assert.equal(mp.isDepthAllocated(), false);
  mp.render(renderer, {
    scene,
    activeCam: playerCam,
    mode: 0,
    source: 'static',
    debugState: staticShadows.getDebugState(),
    stats: staticShadows.getStats(),
  });
  assert.equal(mp.isDepthAllocated(), false);
  mp.render(renderer, {
    scene,
    activeCam: playerCam,
    mode: 2,
    source: 'boss',
    debugState: staticShadows.getDebugState(),
    stats: { bossShadowActive: false },
  });
  assert.equal(mp.isDepthAllocated(), false);
  let curW = 640;
  let curH = 360;
  const resizableRend = { ...renderer, getSize: (out) => out.set(curW, curH) };
  mp.render(resizableRend, {
    scene,
    activeCam: playerCam,
    mode: 1,
    source: 'static',
    debugState: staticShadows.getDebugState(),
    stats: staticShadows.getStats(),
    hideObjects: [null],
  });
  assert.equal(mp.isDepthAllocated(), true);
  curW = 800;
  curH = 450;
  mp.render(resizableRend, {
    scene,
    activeCam: playerCam,
    mode: 2,
    source: 'static',
    xray: true,
    debugState: staticShadows.getDebugState(),
    stats: staticShadows.getStats(),
    hideObjects: [],
  });
  mp.releaseDepthRT();
  assert.equal(mp.isDepthAllocated(), false);
  mp.dispose();
  staticShadows.dispose();
});

test('shadowInspectorPanel creates DOM lazily, wires controls/keys, renders telemetry, and disposes', () => {
  const { clock } = makeClockHarness();
  const opts = {
    useThirdCam: false,
    camPreset: 'overview',
    showPlayerPip: true,
    showFrustums: true,
    showDepthPip: true,
    depthTurbo: true,
    lixelSurfaceMode: 0,
    microPatchMode: 0,
    microPatchGridDiv: 8,
    microPatchXRay: false,
    hideOccluders: true,
    lixelSource: 'static',
    roleViewMode: 'off',
    shadowMaskOnly: false,
  };
  let dbgEnabled = false;
  const shadowDebugger = {
    setEnabled: (v) => {
      dbgEnabled = Boolean(v);
    },
    setOption: (k, v) => {
      opts[k] = v;
    },
    getOptions: () => ({ ...opts }),
    getParticipationReport: () => ({
      passes: {
        staticMap: {
          mode: 'periodic-355m',
          drawCalls: 4,
          instances: 28,
          ghosts: 6,
          triangles: 6340,
          items: [{ label: 'oilrig', count: 5 }],
        },
        bossMap: { active: true, label: 'S2 Goliath', drawCalls: 1, objects: 1, triangles: 180, mapSize: 512 },
        contactAo: { active: true, drawCalls: 1, slots: 3, maxSlots: 44, arwing: 1, enemies: 1, bosses: 1 },
      },
      sceneByRole: {
        static_caster_recv: { drawCalls: 4, instances: 22, triangles: 5100, labels: ['oilrig'] },
        boss_caster_recv: { drawCalls: 15, instances: 15, triangles: 1200, labels: ['Boss S2'] },
        ao_caster_recv: { drawCalls: 18, instances: 18, triangles: 2400, labels: ['Arwing'] },
        receiver_only: { drawCalls: 3, instances: 3, triangles: 400, labels: ['ocean/river'] },
        none: { drawCalls: 10, instances: 10, triangles: 300, labels: ['vfx/sky'] },
      },
      totals: { visibleDrawCalls: 50, occluderDrawCalls: 37, receiverDrawCalls: 40, excludedDrawCalls: 10 },
    }),
  };
  let tuning = { normalOffset: 0.34, depthBias: 0.00155, pcfRadiusMul: 1.0, sunElevationDeg: 26 };
  const staticShadows = {
    getStats: () => ({
      lastBakeMode: 'periodic-355m',
      bakesTotal: 1,
      scrollDeltaZ: 12.5,
      texelU: 0.096,
      texelV: 0.158,
      bossShadowActive: true,
      bossShadowMapSize: 512,
      bossShadowTriangles: 544,
    }),
    getTuning: () => ({ ...tuning }),
    setTuning: (p) => {
      tuning = { ...tuning, ...p };
    },
    resetTuning: () => {
      tuning = { normalOffset: 0.34, depthBias: 0.00155, pcfRadiusMul: 1.0, sunElevationDeg: 26 };
    },
  };
  const listeners = new Map();
  const mockWin = {
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    removeEventListener: (ev) => listeners.delete(ev),
  };

  const makeNode = (tag) => {
    const node = {
      tagName: tag.toUpperCase(),
      style: {},
      children: [],
      listeners: {},
      textContent: '',
      value: '',
      appendChild(ch) {
        this.children.push(ch);
        return ch;
      },
      addEventListener(ev, fn) {
        (this.listeners[ev] ||= []).push(fn);
      },
      remove() {},
      blur() {},
    };
    return node;
  };
  const mockDoc = {
    body: makeNode('body'),
    createElement: (tag) => makeNode(tag),
  };

  const panel = createShadowInspectorPanel({
    debugClock: clock,
    shadowDebugger,
    staticShadows,
    renderer: makeMockRenderer(),
    doc: mockDoc,
    win: mockWin,
  });

  assert.equal(panel.isOpen(), false);
  panel.renderTelemetry(); // no-op when closed
  assert.equal(panel.toggle(), true);
  assert.equal(dbgEnabled, true);

  // Keyboard shortcuts when open
  const kd = listeners.get('keydown');
  assert.ok(kd);
  kd({ code: 'Space', preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(clock.getStatus().paused, true);
  kd({ code: 'BracketRight', shiftKey: true, preventDefault() {}, stopImmediatePropagation() {} });
  kd({ code: 'BracketLeft', shiftKey: false, preventDefault() {}, stopImmediatePropagation() {} });

  // Click all buttons & trigger inputs inside panel DOM
  const rootEl = mockDoc.body.children.find((c) => c.id === 'shadow-inspector-panel');
  assert.ok(rootEl);
  const walk = (node) => {
    if (node.tagName === 'BUTTON') node.listeners?.click?.forEach((fn) => fn());
    if (node.tagName === 'INPUT') {
      node.value = String(Number(node.min || 0) + Number(node.step || 1));
      node.listeners?.input?.forEach((fn) => fn());
    }
    for (const ch of node.children || []) walk(ch);
  };
  const allText = [];
  const collectText = (node) => {
    if (node.textContent) allText.push(node.textContent);
    for (const ch of node.children || []) collectText(ch);
  };
  collectText(rootEl);
  assert.ok(
    allText.some((t) => t.includes('1.00x (~2.4tx)')),
    'Poisson Rad readout must include texel spread (~2.4tx at 1.00x)'
  );
  walk(rootEl);
  panel.renderTelemetry();

  panel.dispose();
  assert.equal(panel.isOpen(), false);
  assert.equal(dbgEnabled, false);

  // Fallback branches when staticShadows / participation report are absent
  const minimalPanel = createShadowInspectorPanel({
    debugClock: clock,
    shadowDebugger: {
      setEnabled() {},
      setOptions() {},
      getOptions: () => ({}),
      getStats: () => ({}),
      getState: () => ({}),
    },
    staticShadows: null,
    renderer: null,
    doc: mockDoc,
    win: mockWin,
  });
  minimalPanel.setOpen(true);
  minimalPanel.renderTelemetry();
  minimalPanel.dispose();
});

test('Space key with F6 Shadow Inspector open toggles Play/Pause and never triggers sim.skipTransition in BOSS_APPROACH', () => {
  const winListeners = [];
  const prevAdd = globalThis.window.addEventListener;
  globalThis.window.addEventListener = (ev, fn) => {
    if (ev === 'keydown') winListeners.push(fn);
  };
  let skipped = 0;
  const state = {
    fsm: { current: 'BOSS_APPROACH', activePhase: 1 },
    attractMode: false,
    mouseAim: true,
    endScreenGuardTimer: 0,
  };
  const keys = new Set();
  const sim = {
    skipTransition: () => {
      skipped++;
    },
    startMission: () => {},
    retrySector: () => {},
    enterPhase2Boss: () => {},
    triggerNovaBomb: () => {},
  };
  let inspectorOpen = true;
  bindInputHandlers({
    state,
    kin: {},
    keys,
    renderer: { domElement: { addEventListener() {} } },
    sound: { init() {}, toggleBgm: () => true, toggleMute: () => false, playUiClick() {} },
    sim,
    photo: { togglePhotoMode() {} },
    ui: {
      isSettingsOpen: () => false,
      isProfilerOpen: () => false,
      isShadowInspectorOpen: () => inspectorOpen,
      toggleShadowInspector: () => {},
    },
  });
  globalThis.window.addEventListener = prevAdd;

  // With F6 open, Space must NOT skip BOSS_APPROACH
  for (const fn of winListeners) fn({ code: 'Space', repeat: false, preventDefault() {} });
  assert.equal(skipped, 0);

  // With F6 closed, Policy 1A keeps Space locked against skipping BOSS_APPROACH
  inspectorOpen = false;
  keys.clear();
  for (const fn of winListeners) fn({ code: 'Space', repeat: false, preventDefault() {} });
  assert.equal(skipped, 0);
});

test('R2 F6 shadowLixelViz binds WebGLSampler (COMPARE_NONE/NEAREST) for raw depth reads and cleans up on dispose', () => {
  let [created, deleted] = [0, 0];
  const params = [];
  const binds = [];
  const gl = {
    TEXTURE_COMPARE_MODE: 0x884c,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NONE: 0,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    createSampler: () => ({ id: ++created }),
    deleteSampler: () => {
      deleted++;
    },
    samplerParameteri: (_s, p, v) => params.push([p, v]),
    bindSampler: (u, s) => binds.push([u, s ? s.id : null]),
  };
  const renderer = { ...makeMockRenderer(), getContext: () => gl };
  const depthTex = new THREE.DepthTexture(64, 64);
  depthTex.compareFunction = THREE.LessEqualCompare;
  const rt = new THREE.WebGLRenderTarget(64, 64, { count: 0, depthBuffer: true, depthTexture: depthTex });
  const debugState = {
    renderTarget: rt,
    bakedPeriodic: false,
    uniforms: SHARED_STATIC_SHADOW_UNIFORMS,
    boss: { renderTarget: rt },
  };

  const pip = createDepthPipOverlay();
  pip.render(renderer, {
    debugState,
    stats: { bossShadowActive: true },
    playerCam: new THREE.PerspectiveCamera(),
    turbo: true,
  });
  assert.equal(created, 1);
  assert.ok(params.some(([p, v]) => p === gl.TEXTURE_COMPARE_MODE && v === gl.NONE));
  assert.ok(params.some(([p, v]) => p === gl.TEXTURE_MIN_FILTER && v === gl.NEAREST));
  assert.deepEqual(binds.slice(0, 2), [
    [0, 1],
    [0, null],
  ]);

  const micro = createMicroPatchOverlay();
  micro.render(renderer, {
    scene: new THREE.Scene(),
    activeCam: new THREE.PerspectiveCamera(),
    mode: 2,
    source: 'static',
    debugState,
    stats: { bakesTotal: 1 },
  });
  assert.equal(created, 2);
  // Last 3 unbinds in finally must reset units 0..2 to null
  assert.deepEqual(binds.slice(-3), [
    [0, null],
    [1, null],
    [2, null],
  ]);

  pip.dispose();
  micro.dispose();
  rt.dispose();
  depthTex.dispose();
  assert.equal(deleted, 2);
});
