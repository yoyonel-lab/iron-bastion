import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock, createAudioContextMock } from './helpers/mocks.mjs';
import { FIXED_DT } from '../src/core/math.js';
import { defaultSettings } from '../src/core/settings.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createGameState } from '../src/gameplay/state.js';
import { createSimulation } from '../src/gameplay/physics.js';
import { createTransitionDirector } from '../src/gameplay/transitionDirector.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';
import { createPhotoController } from '../src/gameplay/photoMode.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';

function makeTransitionSim() {
  createDomMock();
  const group = new THREE.Group();
  const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const mat = new THREE.MeshBasicMaterial();
  const mats = {
    darkDeckMat: mat,
    reliefArmorMat: mat,
    yellowModuleMat: mat,
    reliefRockMat: mat,
    foamCollarMat: mat,
    hdrFlareMat: mat,
    hdrStrobeMat: mat,
    canyonCliffMat: mat,
    canyonMesaMat: mat,
    canyonBridgeMat: mat,
    canyonRiverMat: mat,
  };
  const arenas = createWorldArenas(group, { venomMap: tex, armorMap: tex });
  const sceneryList = spawnCorridorScenery(group, mats);
  const canyonSceneryList = spawnCanyonScenery(group, mats);
  const { state, kin, keys } = createGameState();
  const arwing = { hexMat: { opacity: 0 }, shipRoot: new THREE.Group() };
  const boss = createIronBastionBoss(mats);
  const canyonBoss = createCanyonGoliathBoss(mats);
  const camera = new THREE.PerspectiveCamera();
  camera.setFocalLength(20);
  const orbitControls = { enabled: false, target: new THREE.Vector3(), update() {} };

  const audioCalls = [];
  const pulses = [];
  const fogNears = [];
  const sim = createSimulation({
    state,
    kin,
    keys,
    arwing,
    boss,
    canyonBoss,
    arenas,
    sceneryList,
    canyonSceneryList,
    camera,
    orbitControls,
  });
  const consumer = createOutboxConsumer({
    sound: {
      playFanfare: (v) => audioCalls.push(['fanfare', v]),
      crossfadeBgm: (d) => audioCalls.push(['crossfade', d]),
      playStinger: (k) => audioCalls.push(['stinger', k]),
    },
    onExposurePulse: (d) => pulses.push(d),
    onFogNear: (n) => fogNears.push(n),
  });
  const stepAndFlush = (dt = FIXED_DT) => {
    sim.stepPhysics(dt);
    consumer.flush(sim.outbox);
  };
  const flush = () => consumer.flush(sim.outbox);
  return {
    sim,
    flush,
    stepAndFlush,
    state,
    kin,
    arenas,
    boss,
    canyonBoss,
    camera,
    orbitControls,
    arwing,
    sceneryList,
    audioCalls,
    pulses,
    fogNears,
  };
}

test('bossApproach drains waves via flee, runs ORBIT_BOSS warp-in, and skip() reaches identical armed state', () => {
  const {
    sim,
    stepAndFlush,
    flush,
    state,
    arenas,
    boss,
    camera,
    orbitControls,
    arwing,
    sceneryList,
    audioCalls,
    fogNears,
  } = makeTransitionSim();
  const photo = createPhotoController({
    state,
    kin: { focal: 20 },
    arwing,
    boss,
    enemies: arenas.allEnemySlots,
    sceneryList,
    camera,
    orbitControls,
  });

  sim.startMission(false);
  sim.skipTransition();
  flush();
  assert.equal(state.transition.active, false);

  const e = arenas.acquireEnemy('xfoil');
  e.currPos.set(0, 8, -50);
  state.phaseTimer = state.phase1Duration - 3.0;
  stepAndFlush();
  stepAndFlush();

  assert.equal(state.transition.active, true);
  assert.equal(state.transition.seqId, 'bossApproach');
  assert.equal(e.fleeing, true);
  assert.ok(audioCalls.some(([k, v]) => k === 'stinger' && v === 'approach'));
  assert.ok(fogNears.some((n) => n < 95));

  // Photo mode is blocked while cinematic transition runs
  photo.togglePhotoMode();
  assert.equal(state.simPaused, false);

  // Advance into warp-in orbit window (t > 2.2s)
  for (let i = 0; i < 150; i++) stepAndFlush();
  assert.equal(state.phase, 2);
  assert.equal(boss.root.visible, true);
  assert.equal(state.cinematicCam, 'ORBIT_BOSS');
  assert.ok(audioCalls.some(([k]) => k === 'crossfade'));

  // Skip to completion and verify clean armed state
  sim.skipTransition();
  flush();
  assert.equal(state.transition.active, false);
  assert.equal(state.cinematicCam, 'CHASE');
  assert.equal(state.bossRevealT, 1);
  assert.equal(boss.root.scale.x, 1);
  assert.equal(state.invulnTimer, 1.2);
});

test('bossVictory performs covered whiteout swap at 2.8s and sector banner reveal', () => {
  const { sim, stepAndFlush, flush, state, boss, audioCalls } = makeTransitionSim();
  sim.startMission(true);
  boss.subPhase = 'B';
  boss.coreHp = 10;
  state.bombs = 1;
  sim.triggerNovaBomb();
  flush();

  assert.equal(state.transition.active, true);
  assert.equal(state.transition.seqId, 'bossVictory');
  assert.ok(state.invulnTimer >= 50);

  // Advance 2.5s -> slow-mo & whiteout rising before swap
  for (let i = 0; i < 150; i++) stepAndFlush();
  assert.equal(state.level, 1);
  assert.ok(audioCalls.some(([k, v]) => k === 'stinger' && v === 'victory'));
  assert.ok(parseFloat(document.getElementById('transition-veil').style.opacity) > 0);

  // Cross 2.8s -> covered swap to Level 2 + sector banner + warpLinesBoost
  for (let i = 0; i < 24; i++) stepAndFlush();
  assert.equal(state.level, 2);
  assert.equal(state.phase, 1);
  assert.equal(document.getElementById('sector-banner').classList.contains('active'), true);
  assert.ok(state.warpLinesBoost > 0);

  sim.skipTransition();
  flush();
  assert.equal(state.warpLinesBoost, 0);
  assert.equal(document.getElementById('sector-banner').classList.contains('active'), false);
});

test('playerDeath delays end-screen for tumble and retrySector restores checkpoint state', () => {
  const { sim, stepAndFlush, flush, state, arenas, kin } = makeTransitionSim();
  sim.startMission({ startLevel: 2 });
  sim.skipTransition();
  flush();
  state.score = 1000;
  state.weaponTier = 3;
  state.bombs = 1;
  state.shield = 5;
  state.invulnTimer = 0;

  const e = arenas.acquireEnemy('xfoil');
  e.currPos.copy(kin.shipPos);
  e.baseX = kin.shipPos.x;
  e.baseY = kin.shipPos.y;
  stepAndFlush();
  assert.equal(state.ended, true);
  assert.equal(state.transition.seqId, 'playerDeath');
  assert.equal(document.getElementById('end-screen').classList.contains('active'), false);

  for (let i = 0; i < 95; i++) stepAndFlush();
  assert.equal(document.getElementById('end-screen').classList.contains('active'), true);
  assert.equal(document.getElementById('btn-retry-sector').style.display, '');

  sim.retrySector();
  flush();
  assert.equal(state.ended, false);
  assert.equal(state.level, 2);
  assert.equal(state.score, 850);
  assert.equal(state.weaponTier, 3);
  assert.equal(state.bombs, 2);
  assert.equal(state.invulnTimer, 2.0);
});

test('SoundEngine crossfadeBgm, playStinger, and duckForComms operate on persistent buses', () => {
  createDomMock();
  globalThis.window.AudioContext = createAudioContextMock();
  const sfx = new SoundEngine({ ...defaultSettings });
  sfx.init();
  sfx.updateBGM(true, false, 1);
  sfx.crossfadeBgm(0.8);
  assert.ok(sfx._bgmSwitchAt > sfx.ctx.currentTime);
  sfx.updateBGM(true, true, 1);
  sfx.ctx.currentTime += 0.5;
  sfx.updateBGM(true, true, 1);
  assert.equal(sfx._bgmSwitchAt, 0);
  assert.equal(sfx.activeScoreState, sfx.bossState);
  sfx.playStinger('approach');
  sfx.playStinger('victory');
  sfx.duckForComms();
  assert.ok(sfx.duckUntil > sfx.ctx.currentTime);
});

test('createTransitionDirector runs safely with default callbacks', () => {
  createDomMock();
  const { state, kin } = createGameState();
  const d = createTransitionDirector({ state, kin });
  d.start('bossApproach');
  d.skip();
  d.start('bossVictory');
  d.skip();
  d.start('playerDeath');
  d.skip();
  d.start('missionIntro');
  d.cancel();
  assert.equal(d.isActive(), false);
});
