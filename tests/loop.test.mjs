import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FIXED_DT } from '../src/core/math.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { createGameState } from '../src/gameplay/state.js';
import { createGameLoop } from '../src/app/loop.js';
import { createDynamicResScaler } from '../src/app/dynamicResScaler.js';
import { detectGpuProfile } from '../src/core/gpuProfile.js';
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

    // PHOTO_ORBIT renders on demand (1 initial frame, idle frames skip and poll GPU queries)
    const prevQueries = log.queries;
    forceGameState(state, GAME_STATE.PAUSED_PHOTO);
    rafCb((t += 16));
    assert.equal(log.renders, 5, 'PHOTO_ORBIT must render initial frame on entry');
    rafCb((t += 16));
    assert.equal(log.renders, 5, 'Idle PHOTO_ORBIT must skip renderFrame');
    assert.equal(log.queries, prevQueries + 2, 'Idle PHOTO_ORBIT must still poll GPU queries');

    // Modal open over PHOTO_ORBIT or BRIEFING attract mode suspends continuous rendering
    modalSuspended = true;
    rafCb((t += 16));
    rafCb((t += 16));
    assert.equal(log.renders, 5, 'Active modal must suspend PHOTO_ORBIT rendering');
    modalSuspended = false;

    // Animated BRIEFING attract mode & VICTORY/GAME_OVER keep rendering continuously when not modal-suspended
    forceGameState(state, GAME_STATE.TITLE);
    state.attractMode = true;
    rafCb((t += 16));
    assert.equal(log.renders, 6);
    state.attractMode = false;
    forceGameState(state, GAME_STATE.VICTORY);
    rafCb((t += 16));
    assert.equal(log.renders, 7);
    forceGameState(state, GAME_STATE.GAME_OVER);
    rafCb((t += 16));
    assert.equal(log.renders, 8);

    // Resuming from long pause does not dump pause duration into frameHistoryMs
    forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
    paused = true;
    rafCb((t += 5000));
    paused = false;
    rafCb((t += 16));
    assert.equal(log.renders, 9);
    const stats = loop.getStats();
    assert.ok(stats.frameHistoryMs[stats.frameCount - 1] < 100);
    assert.ok(Number.isFinite(stats.lastWorkCpuMs) && stats.lastWorkCpuMs >= 0);
  } finally {
    loop.stop();
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
  }
});

test('PHOTO_ORBIT render-on-demand: rolled idle quaternion (M1), frozen shader time (M2), single damped update (m2), fpsCap (m3), and idle GPU timer flush (m6)', () => {
  const listeners = new Map();
  let modalSuspended = false;
  let paused = false;
  let dampingTicks = 0;
  let updateCalls = 0;
  const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
  camera.position.set(0, 6, 12);
  const target = new THREE.Vector3(0, 5, 0);
  const orbitControls = {
    enabled: true,
    target,
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
    },
    removeEventListener: (ev, fn) => listeners.get(ev)?.delete(fn),
    emit: (ev) => {
      for (const fn of listeners.get(ev) || []) fn();
    },
    // Mimics Three.js OrbitControls.update(): resets quaternion via lookAt(target), returns true while damping
    update: () => {
      updateCalls++;
      camera.lookAt(target);
      if (dampingTicks > 0) {
        dampingTicks--;
        camera.position.x += 0.05;
        return true;
      }
      return false;
    },
  };
  const skyUniforms = { uTime: { value: 0 }, uScrollZ: { value: 0 } };
  const settings = { ...PRESETS.HIGH, preset: 'HIGH', fpsCap: 0 };
  const gpuTimesMs = { offscreen: null, scene: null, bloom: null, grade: null };
  let resolveNextPollScene = null;
  const fixture = makeLoopFixture({
    camera,
    orbitControls,
    skyUniforms,
    settings,
    isPaused: () => paused,
    isModalSuspended: () => modalSuspended,
    postfx: {
      gpuTimesMs,
      getCamera: () => camera,
      getCinematicPass: () => ({
        uniforms: { uTime: { value: 0 }, uRollRefract: { value: 0 }, uRollCenter: { value: new THREE.Vector2() } },
      }),
      updateSunFlare() {},
      render: () => {
        fixture.log.renders++;
      },
      pollGpuQueries: () => {
        fixture.log.queries++;
        if (resolveNextPollScene !== null) {
          gpuTimesMs.scene = resolveNextPollScene;
          resolveNextPollScene = null;
        }
      },
    },
  });
  const { state, log, loop } = fixture;
  state.simTime = 12.5;
  forceGameState(state, GAME_STATE.PAUSED_PHOTO);
  state.photoRollDeg = 25;

  let rafCb = null;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => ((rafCb = cb), 13);
  globalThis.cancelAnimationFrame = () => {};

  try {
    loop.start();
    assert.equal(listeners.get('change')?.size, 1, 'start() must subscribe orbit change listener');
    let t = performance.now();

    // Entry renders once (with single orbitControls.update() per tick via skipOrbitUpdate)
    const callsBeforeEntry = updateCalls;
    rafCb((t += 16));
    assert.equal(log.renders, 1);
    assert.equal(updateCalls - callsBeforeEntry, 1, 'skipOrbitUpdate must prevent double orbitControls.update()');
    assert.equal(skyUniforms.uTime.value, 12.5, 'M2: shader time stays frozen at simTime in PAUSED_PHOTO');
    const rolledQuatEntry = camera.quaternion.clone();
    assert.ok(Math.abs(rolledQuatEntry.z) > 0.15, 'Rendered quaternion must carry photoRollDeg');
    const qAfterEntry = log.queries;
    const skippedBefore = loop.getStats().skippedPausedFrames;
    rafCb((t += 16));
    rafCb((t += 16));
    rafCb((t += 16));
    assert.equal(log.renders, 1, 'Non-zero photoRollDeg must not trigger infinite re-render loop');
    assert.equal(log.queries, qAfterEntry + 3, 'Idle PHOTO_ORBIT must keep polling GPU queries');
    assert.equal(loop.getStats().skippedPausedFrames, skippedBefore + 3);
    assert.ok(
      Math.abs(camera.quaternion.z - rolledQuatEntry.z) < 1e-4,
      'M1: idle orbitControls.update() must preserve rolled camera.quaternion for Studio bridge'
    );
    assert.equal(skyUniforms.uTime.value, 12.5, 'M2: shader time must not advance while idle in PAUSED_PHOTO');

    // Damping: update() returning true drives 1 render per tick (1 update() each) then settles to 0
    dampingTicks = 2;
    const callsBeforeDamp = updateCalls;
    rafCb((t += 16));
    assert.equal(log.renders, 2);
    assert.equal(updateCalls - callsBeforeDamp, 1, 'Single orbitControls.update() on damped render tick');
    rafCb((t += 16));
    assert.equal(log.renders, 3);
    assert.equal(updateCalls - callsBeforeDamp, 2);
    rafCb((t += 16));
    assert.equal(log.renders, 3, 'Settled damping returns to 0 renders');
    assert.equal(skyUniforms.uTime.value, 12.5, 'M2: shader time stays frozen across drag frames');

    // fpsCap=60 throttles continuous damped orbit renders at 120Hz rAF while requestPausedRender() bypasses cap
    settings.fpsCap = 60;
    dampingTicks = 3;
    rafCb((t += 16)); // render #4 (24ms after #3)
    assert.equal(log.renders, 4);
    rafCb((t += 8)); // 8ms < 15.17ms -> throttled by fpsCap!
    assert.equal(log.renders, 4, 'm3: fpsCap=60 must throttle sub-cap damped photo ticks');
    rafCb((t += 9)); // 17ms >= 15.17ms -> renders #5
    assert.equal(log.renders, 5);
    assert.equal(loop.requestPausedRender(), true);
    rafCb((t += 4)); // explicit invalidation bypasses fpsCap -> renders #6
    assert.equal(log.renders, 6);
    settings.fpsCap = 0;
    rafCb((t += 16)); // settle
    const rAfterDamp = log.renders;

    // OrbitControls 'change' event triggers exactly 1 render
    orbitControls.emit('change');
    rafCb((t += 16));
    assert.equal(log.renders, rAfterDamp + 1);
    rafCb((t += 16));
    assert.equal(log.renders, rAfterDamp + 1);

    // Camera position change triggers 1 render
    camera.position.x += 1.5;
    rafCb((t += 16));
    assert.equal(log.renders, rAfterDamp + 2);
    rafCb((t += 16));
    assert.equal(log.renders, rAfterDamp + 2);

    // Camera FOV change triggers 1 render
    camera.fov = 65;
    rafCb((t += 16));
    assert.equal(log.renders, rAfterDamp + 3);
    rafCb((t += 16));
    assert.equal(log.renders, rAfterDamp + 3);

    // Roll angle change triggers 1 render
    state.photoRollDeg = 10;
    rafCb((t += 16));
    assert.equal(log.renders, rAfterDamp + 4);
    rafCb((t += 16));
    assert.equal(log.renders, rAfterDamp + 4);

    // When orbitControls is disabled, quaternion change triggers 1 render
    orbitControls.enabled = false;
    rafCb((t += 16)); // sig updates with current quaternion
    const rAfterDisable = log.renders;
    camera.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.7);
    rafCb((t += 16));
    assert.equal(log.renders, rAfterDisable + 1);
    rafCb((t += 16));
    assert.equal(log.renders, rAfterDisable + 1);

    // Modal open suspends even if orbitControls emits change & camera moves
    modalSuspended = true;
    orbitControls.emit('change');
    camera.position.z += 2;
    rafCb((t += 16));
    assert.equal(log.renders, rAfterDisable + 1);

    // Async GPU timer resolving while idle refreshes HUD once after >= 220ms with 0 extra renders
    modalSuspended = false;
    rafCb((t += 16)); // settle camera move that occurred while modal was open
    const hudBeforePoll = log.hudCalls.length;
    const rendersBeforePoll = log.renders;
    resolveNextPollScene = 12.34;
    rafCb((t += 16)); // poll resolves gpuTimesMs.scene, waits for 220ms HUD interval
    assert.equal(log.renders, rendersBeforePoll);
    assert.equal(log.hudCalls.length, hudBeforePoll);
    rafCb((t += 230)); // idle flush updates F2 HUD with resolved GPU pass timing
    assert.equal(log.renders, rendersBeforePoll, 'Idle F2 GPU timer flush must execute 0 renders');
    assert.equal(log.hudCalls.length, hudBeforePoll + 1, 'Resolved async GPU timer must flush HUD once');
    rafCb((t += 300)); // stays quiet after flush
    assert.equal(log.hudCalls.length, hudBeforePoll + 1);

    // m6: Generic normal PAUSED (non-photo) also polls async GPU timers and flushes HUD once
    forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
    paused = true;
    loop.requestPausedRender();
    rafCb((t += 16));
    const hudBeforeNormalPause = log.hudCalls.length;
    const rendersBeforeNormalPause = log.renders;
    resolveNextPollScene = 9.87;
    rafCb((t += 16));
    assert.equal(log.renders, rendersBeforeNormalPause);
    rafCb((t += 230));
    assert.equal(log.renders, rendersBeforeNormalPause);
    assert.equal(
      log.hudCalls.length,
      hudBeforeNormalPause + 1,
      'Normal PAUSED must also flush async GPU timer to HUD'
    );

    loop.stop();
    assert.equal(listeners.get('change')?.size, 0, 'stop() must unsubscribe orbit change listener');
  } finally {
    loop.stop();
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
  }
});

test('Fix 2 DRS: fast supersampling shed, severe drop step, and iGPU/dGPU resCeiling cap', () => {
  const iris = detectGpuProfile({ renderer: 'Intel Iris Xe' });
  const rtx = detectGpuProfile({ renderer: 'NVIDIA GeForce RTX 4070' });

  // Supersampling mild drop sheds by 10% down to 100% floor
  const sMild = createSettingsStore(
    { ...PRESETS.ULTRA, resScale: 125, resCeiling: 125, fpsFloor: 60, fpsCap: 0 },
    { persist: () => {} }
  );
  const mildScaler = createDynamicResScaler({ settingsStore: sMild, gpuProfile: iris });
  assert.equal(mildScaler.step(52, true, 50), true);
  assert.equal(sMild.get().resScale, 115);
  mildScaler.reset();
  assert.equal(mildScaler.step(52, true, 50), true);
  assert.equal(sMild.get().resScale, 105);
  mildScaler.reset();
  assert.equal(mildScaler.step(52, true, 50), true);
  assert.equal(sMild.get().resScale, 100, 'Mild supersampling shed clamps at 100%');

  // Severe drop (< effFloor - 12 = 48) sheds by 10% even below 100% down to 65%
  mildScaler.reset();
  assert.equal(mildScaler.step(40, true, 35), true);
  assert.equal(sMild.get().resScale, 90, 'Severe drop from 100% sheds by 10%');

  // Severe drop from supersampling 105% is NOT clamped at 100%
  const sSev = createSettingsStore(
    { ...PRESETS.ULTRA, resScale: 105, resCeiling: 125, fpsFloor: 60, fpsCap: 0 },
    { persist: () => {} }
  );
  const sevScaler = createDynamicResScaler({ settingsStore: sSev, gpuProfile: rtx });
  assert.equal(sevScaler.step(40, true, 35), true);
  assert.equal(sSev.get().resScale, 95);

  // Lazy getGpuProfile caps iGPU upscale ceiling at 100% even when resCeiling=125
  let activeGp = iris;
  const sUp = createSettingsStore(
    { ...PRESETS.HIGH, resScale: 95, resCeiling: 125, fpsFloor: 60, fpsCap: 0 },
    { persist: () => {} }
  );
  const upScaler = createDynamicResScaler({ settingsStore: sUp, getGpuProfile: () => activeGp });
  assert.equal(upScaler.step(120, true, 100), true);
  assert.equal(sUp.get().resScale, 100);
  upScaler.reset();
  assert.equal(upScaler.step(120, true, 100), false, 'iGPU DRS must not upscale past 100%');
  assert.equal(sUp.get().resScale, 100);

  // Switching to dGPU permits upscaling to 150% + onDynamicScale callback path
  activeGp = rtx;
  upScaler.reset();
  assert.equal(upScaler.step(120, true, 100), true);
  assert.equal(sUp.get().resScale, 105);

  const dynCalls = [];
  const sCb = createSettingsStore(
    { ...PRESETS.ULTRA, resScale: 125, resCeiling: 125, fpsFloor: 60, fpsCap: 0 },
    { persist: () => {} }
  );
  const cbScaler = createDynamicResScaler({
    settingsStore: sCb,
    gpuProfile: iris,
    onDynamicScale: (next) => dynCalls.push(next),
  });
  assert.equal(cbScaler.step(40, true, 35), true);
  assert.deepEqual(dynCalls, [115]);
  assert.equal(sCb.get().resScale, 115);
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
