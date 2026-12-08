import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FIXED_DT } from '../src/core/math.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { createGameState } from '../src/gameplay/state.js';
import { createGameLoop } from '../src/app/loop.js';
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
  state.plateauY = 54;
  loop.renderCurrentFrame();
  assert.equal(log.renders, 2);
  assert.equal(log.hudCalls.length, 1);
  assert.ok(log.cloudUpdates.some((u) => u.plateauY === 54 && u.sunDiscScale === 1.0));

  state.simTime = 0;
  state.plateauY = 0;
  loop.renderCurrentFrame();
  assert.equal(log.renders, 3);
  assert.ok(loop.getStats().frameCount >= 2);
  assert.ok(log.cloudUpdates.some((u) => u.plateauY === 0));
});
