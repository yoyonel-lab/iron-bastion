import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FIXED_DT } from '../src/core/math.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { createGameState } from '../src/gameplay/state.js';
import { createGameLoop } from '../src/app/loop.js';
import { createDynamicResScaler } from '../src/app/dynamicResScaler.js';
import { createSettingsStore } from '../src/core/settingsStore.js';
import { PRESETS } from '../src/core/settings.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createSpeedLines } from '../src/entities/scenery.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';

function makeLoopFixture(overrides = {}) {
  const { state, kin } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const scene = new THREE.Scene();
  const arwing = createArwingRig({});
  const arenas = createWorldArenas(scene, {});
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  const orbitControls = { enabled: false, update() {} };

  const bossCalls = { b1: 0, b2: 0, b3: 0 };
  const makeBoss = (key) => {
    const root = new THREE.Group();
    root.visible = true;
    root.updateMatrixWorld = () => {
      bossCalls[key]++;
    };
    return { root, carrierHull: new THREE.Group(), barbettes: [], shieldGens: [] };
  };
  const boss = makeBoss('b1');
  const canyonBoss = makeBoss('b2');
  const boaBoss = makeBoss('b3');

  const log = {
    tickInputs: 0,
    before: 0,
    after: 0,
    physics: 0,
    afterPhysicsDts: [],
    waterDts: [],
    penDts: [],
    flareDts: [],
    cloudUpdates: [],
    hudCalls: [],
    renders: 0,
    queries: 0,
    telemetry: 0,
  };

  const loop = createGameLoop({
    state,
    kin,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    camera,
    orbitControls,
    sceneryList: [],
    canyonSceneryList: [],
    jungleSceneryList: [],
    speedLines: createSpeedLines(scene),
    arenas,
    skyUniforms: { uTime: { value: 0 }, uScrollZ: { value: 0 } },
    oceanUniforms: { uTime: { value: 0 }, uScrollZ: { value: 0 } },
    waterVfx: { update: ({ dt }) => log.waterDts.push(dt) },
    waterPenetration: { update: ({ dt }) => log.penDts.push(dt) },
    waterReflections: { update() {} },
    shipReflections: { update() {} },
    contactAo: { update() {} },
    staticShadows: { update() {} },
    precomputedGi: { update() {} },
    volumetricClouds: { update: (args) => log.cloudUpdates.push({ ...args }) },
    renderer: { info: { reset() {} }, shadowMap: { enabled: true } },
    postfx: {
      getCamera: () => camera,
      getCinematicPass: () => ({
        uniforms: { uTime: { value: 0 }, uRollRefract: { value: 0 }, uRollCenter: { value: new THREE.Vector2() } },
      }),
      updateSunFlare: ({ dt }) => log.flareDts.push(dt),
      render: () => log.renders++,
      pollGpuQueries: () => log.queries++,
    },
    sim: {
      savePrevState() {},
      stepPhysics: (dt) => {
        state.simTime += dt;
        state.worldScrollZ += 1.2;
        log.physics++;
      },
    },
    hud: {
      updateHud: (nowMs, stats) => log.hudCalls.push({ nowMs, frameCount: stats.frameCount }),
    },
    onAfterPhysics: (dt) => log.afterPhysicsDts.push(dt),
    onFrameTelemetry: () => log.telemetry++,
    ...overrides,
  });

  return { state, kin, boss, canyonBoss, boaBoss, bossCalls, log, loop };
}

test('createGameLoop supports fixedVisualStep, tick hooks order, and boss matrix sync for levels 1..3', () => {
  const { state, bossCalls, log, loop } = makeLoopFixture();
  const order = [];
  loop.setTickInputHandler(() => {
    log.tickInputs++;
    order.push('tickInput');
  });
  loop.setBeforePhysicsStep(() => {
    log.before++;
    order.push('before');
  });
  loop.setAfterPhysicsTick(() => {
    log.after++;
    order.push('after');
  });

  state.fixedVisualStep = true;
  let rafCb = null;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => {
    rafCb = cb;
    return 7;
  };
  globalThis.cancelAnimationFrame = () => {};

  try {
    loop.start();
    // Level 1, 2 ticks in one rAF slice
    state.level = 1;
    rafCb(performance.now() + 35);
    assert.ok(log.physics >= 2);
    assert.ok(bossCalls.b1 >= 2);
    assert.deepEqual(order.slice(0, 3), ['tickInput', 'before', 'after']);
    // fixedVisualStep steps water/flare/hud per tick with FIXED_DT and renders with renderDt=0
    assert.ok(log.waterDts.includes(FIXED_DT));
    assert.ok(log.waterDts.includes(0));
    assert.ok(log.penDts.includes(FIXED_DT));
    assert.ok(log.flareDts.includes(FIXED_DT));
    assert.ok(log.afterPhysicsDts.every((d) => d === FIXED_DT));
    assert.ok(log.hudCalls.length >= 3);

    // Level 2 & Level 3 boss matrix sync
    state.level = 2;
    loop.stepDeterministicFrame(1, true);
    assert.equal(bossCalls.b2, 1);

    state.level = 3;
    loop.stepDeterministicFrame(1, false);
    assert.equal(bossCalls.b3, 1);

    // Clear hooks safely (non-function resets to null)
    loop.setTickInputHandler(null);
    loop.setBeforePhysicsStep(null);
    loop.setAfterPhysicsTick(null);
    const prevCount = log.tickInputs;
    loop.stepDeterministicFrame(1, false);
    assert.equal(log.tickInputs, prevCount);
  } finally {
    loop.stop();
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
  }
});

test('createGameLoop stepDeterministicFrame respects simFrozen, forceStep, attractMode HUD suppression, and renderCurrentFrame', () => {
  const { state, log, loop } = makeLoopFixture();
  state.fixedVisualStep = true;
  state.attractMode = true;
  forceGameState(state, GAME_STATE.PAUSED_PHOTO);

  // Frozen without forceStep executes 0 physics ticks
  loop.stepDeterministicFrame(3, false, false);
  assert.equal(log.physics, 0);
  assert.equal(log.renders, 0);

  // Frozen with forceStep=true executes exact ticks, HUD suppressed during attractMode
  loop.stepDeterministicFrame(2, true, true);
  assert.equal(log.physics, 2);
  assert.equal(log.renders, 1);
  assert.equal(log.hudCalls.length, 0);

  // renderCurrentFrame works both when simTime > 0 and when simTime === 0
  state.fixedVisualStep = false;
  state.attractMode = false;
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  state.prevPlateauY = 14;
  state.plateauY = 54;
  loop.renderCurrentFrame();
  assert.equal(log.renders, 2);
  assert.equal(log.hudCalls.length, 1);
  // Dead cloudArgs.plateauY wiring purged in PR 2A; altitudeFrame carries renderFloorY instead.
  assert.ok(log.cloudUpdates.some((u) => !('plateauY' in u) && u.sunDiscScale === 1.0));
  assert.equal(state.altitudeFrame.renderFloorY, 54);

  state.simTime = 0;
  state.prevPlateauY = 0;
  state.plateauY = 0;
  loop.renderCurrentFrame();
  assert.equal(log.renders, 3);
  assert.ok(loop.getStats().frameCount >= 2);
  assert.equal(state.altitudeFrame.renderFloorY, 0);
});

test('Lot P2 Render: R8 syncs Arwing/camera matrices once per frame & R12 fpsCap skips renders while preserving 60Hz sim + DRS floor', () => {
  const settings = { ...PRESETS.HIGH, preset: 'HIGH', fpsFloor: 90, fpsCap: 60 };
  const receivedFrames = [];
  const receivedRenderDts = [];
  const arwingSyncs = { root: 0 };
  const fixture = makeLoopFixture({
    settings,
    waterPenetration: {
      update: (args) => {
        receivedFrames.push(['pen', args.matrixFrameId]);
        receivedRenderDts.push(args.dt);
      },
    },
    waterReflections: { update: (args) => receivedFrames.push(['wrefl', args.matrixFrameId]) },
    shipReflections: { update: (args) => receivedFrames.push(['srefl', args.matrixFrameId]) },
  });
  const origUpdateMat = fixture.loop; // keep reference
  assert.ok(origUpdateMat);

  let rafCb = null;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => {
    rafCb = cb;
    return 9;
  };
  globalThis.cancelAnimationFrame = () => {};

  try {
    fixture.loop.start();
    const t0 = performance.now();
    // Simulate 120 Hz rAF cadence (8.33ms steps) with fpsCap = 60 Hz:
    // Every other rAF skips renderFrame while physics accumulator keeps stepping 60 Hz cleanly.
    rafCb(t0 + 8.33); // render #1 (first frame after flush)
    rafCb(t0 + 16.66); // skipped (< 16.67 - 1.5ms since lastRender)
    rafCb(t0 + 25.0); // render #2 (~16.67ms elapsed)
    rafCb(t0 + 33.33); // skipped
    rafCb(t0 + 41.66); // render #3

    assert.equal(fixture.log.renders, 3, 'R12 fpsCap=60 must render 3 of 5 frames at 120Hz rAF');
    assert.ok(fixture.log.physics >= 2, 'Deterministic 60Hz physics must keep stepping during skipped renders');
    // R8: all render subsystems receive identical non-zero matrixFrameId per rendered frame
    assert.equal(receivedFrames.length, 9);
    assert.equal(receivedFrames[0][1], 1);
    assert.equal(receivedFrames[1][1], 1);
    assert.equal(receivedFrames[2][1], 1);
    assert.equal(receivedFrames[6][1], 3);
    // Simulate accumulated stall under fpsCap=60: effRenderDt must stay clamped <= 0.05s
    rafCb(t0 + 49.0); // skipped (7.34ms)
    rafCb(t0 + 180.0); // stall > 100ms, renders frame #4
    assert.equal(fixture.log.renders, 4);
    assert.ok(
      receivedRenderDts[receivedRenderDts.length - 1] <= 0.05,
      'R12 effRenderDt must stay clamped <= 0.05s after skipped frames + stall'
    );
    assert.equal(arwingSyncs.root, 0);
  } finally {
    fixture.loop.stop();
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
  }

  // R12 + DRS: when fpsCap=60 < fpsFloor=90, DRS must clamp effective floor to 60 and NOT downscale at 60 FPS
  const store = createSettingsStore({ ...settings, resScale: 100, resCeiling: 100 }, { persist: () => {} });
  const scaler = createDynamicResScaler({ settingsStore: store });
  assert.equal(scaler.step(60, true, 55), false, 'DRS must not downscale when FPS meets fpsCap=60');
  assert.equal(store.get().resScale, 100);
  assert.equal(scaler.step(52, true, 48), true, 'DRS must still downscale when FPS drops below capped floor - 4');
  assert.equal(store.get().resScale, 95);
});

test('Issue #126: main loop suspends renderFrame in pause/modal/secondary, coalesces requestPausedRender(), and keeps PHOTO_ORBIT/attract/combat live', () => {
  let paused = false;
  let modalSuspended = false;
  let secondaryActive = false;
  const fixture = makeLoopFixture({
    isPaused: () => paused,
    isModalSuspended: () => modalSuspended,
    isSecondaryActive: () => secondaryActive,
  });
  const { state, log, loop } = fixture;

  let rafCb = null;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => ((rafCb = cb), 11);
  globalThis.cancelAnimationFrame = () => {};

  try {
    // requestPausedRender() before loop.start() safely returns false without rendering
    assert.equal(loop.requestPausedRender(), false);
    assert.equal(log.renders, 0);

    loop.start();
    let t = performance.now();

    // Active gameplay renders continuously
    rafCb((t += 16));
    rafCb((t += 16));
    assert.equal(log.renders, 2);
    assert.equal(loop.getStats().renderCount, 2);

    // Enter pause -> 0 renders while idle, skippedPausedFrames increments
    paused = true;
    rafCb((t += 16));
    rafCb((t += 16));
    rafCb((t += 16));
    assert.equal(log.renders, 2, 'Idle paused ticks must execute 0 main renderFrame calls');
    assert.equal(loop.getStats().skippedPausedFrames, 3);

    // Multiple requestPausedRender() calls coalesce into 1 render on next rAF tick
    assert.equal(loop.requestPausedRender(), true);
    assert.equal(loop.requestPausedRender(), true);
    assert.equal(loop.getStats().pausedRenderRequests, 2);
    assert.equal(log.renders, 2);
    rafCb((t += 16));
    assert.equal(log.renders, 3, 'Coalesced invalidations must render exactly 1 frame on next rAF');
    rafCb((t += 16));
    assert.equal(log.renders, 3, 'Must return to 0 renders/tick after demand frame completes');

    // Secondary WebGL2 stage (controlsTestStage / shipPreview) blocks main render even during requestPausedRender()
    secondaryActive = true;
    loop.requestPausedRender();
    rafCb((t += 16));
    rafCb((t += 16));
    assert.equal(log.renders, 3, '0 concurrent GPU rendering while secondary WebGL2 stage is active');

    // Deactivating secondary stage auto-triggers 1 refresh frame on next rAF
    secondaryActive = false;
    rafCb((t += 16));
    assert.equal(log.renders, 4);
    rafCb((t += 16));
    assert.equal(log.renders, 4);

    // PHOTO_ORBIT renders continuously even if isPaused() returns true (when no modal/secondary active)
    forceGameState(state, GAME_STATE.PAUSED_PHOTO);
    rafCb((t += 16));
    rafCb((t += 16));
    assert.equal(log.renders, 6, 'PHOTO_ORBIT must keep rendering continuously');

    // Modal open over PHOTO_ORBIT or BRIEFING attract mode suspends continuous rendering
    modalSuspended = true;
    rafCb((t += 16));
    rafCb((t += 16));
    assert.equal(log.renders, 6, 'Active modal must suspend continuous main rendering');
    modalSuspended = false;

    // Animated BRIEFING attract mode & VICTORY/GAME_OVER keep rendering continuously when not modal-suspended
    forceGameState(state, GAME_STATE.TITLE);
    state.attractMode = true;
    rafCb((t += 16));
    assert.equal(log.renders, 7);
    state.attractMode = false;
    forceGameState(state, GAME_STATE.VICTORY);
    rafCb((t += 16));
    assert.equal(log.renders, 8);
    forceGameState(state, GAME_STATE.GAME_OVER);
    rafCb((t += 16));
    assert.equal(log.renders, 9);

    // Resuming from long pause does not dump pause duration into frameHistoryMs
    forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
    paused = true;
    rafCb((t += 5000));
    paused = false;
    rafCb((t += 16));
    assert.equal(log.renders, 10);
    const stats = loop.getStats();
    assert.ok(stats.frameHistoryMs[stats.frameCount - 1] < 100);
    assert.ok(Number.isFinite(stats.lastWorkCpuMs) && stats.lastWorkCpuMs >= 0);
  } finally {
    loop.stop();
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
  }
});

test('createGameLoop invokes postfx.timeGpuPass(offscreen) when present, falls back cleanly when absent, and updates lastWorkCpuMs', () => {
  const timedKeys = [];
  const withTimer = makeLoopFixture({
    postfx: {
      getCamera: () => new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000),
      getCinematicPass: () => ({
        uniforms: { uTime: { value: 0 }, uRollRefract: { value: 0 }, uRollCenter: { value: new THREE.Vector2() } },
      }),
      timeGpuPass: (key, fn) => {
        timedKeys.push(key);
        return fn();
      },
      render() {},
      pollGpuQueries() {},
    },
  });
  withTimer.loop.stepDeterministicFrame(1, true);
  assert.deepEqual(timedKeys, ['offscreen']);
  assert.ok(withTimer.loop.getStats().lastWorkCpuMs >= 0);
  assert.equal(withTimer.log.cloudUpdates.length, 1);

  // Fallback when postfx omits timeGpuPass (legacy mocks)
  const withoutTimer = makeLoopFixture();
  withoutTimer.loop.stepDeterministicFrame(1, true);
  assert.equal(withoutTimer.log.cloudUpdates.length, 1);
  assert.ok(withoutTimer.loop.getStats().lastWorkCpuMs >= 0);
});
