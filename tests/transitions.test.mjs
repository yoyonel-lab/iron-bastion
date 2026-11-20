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
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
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
  const boaBoss = createAmazonBoaBoss(mats);
  const camera = new THREE.PerspectiveCamera();
  camera.setFocalLength(20);
  const orbitControls = { enabled: false, target: new THREE.Vector3(), update() {} };

  const audioCalls = [];
  const hapticCalls = [];
  const pulses = [];
  const desats = [];
  const fogNears = [];
  const sim = createSimulation({
    state,
    kin,
    keys,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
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
    haptics: {
      damage: () => hapticCalls.push('damage'),
      impact: () => hapticCalls.push('impact'),
      explosion: () => hapticCalls.push('explosion'),
      bomb: () => hapticCalls.push('bomb'),
      roll: () => hapticCalls.push('roll'),
      lock: () => hapticCalls.push('lock'),
    },
    onExposurePulse: (d) => pulses.push(d),
    onDesaturate: (d) => desats.push(d),
    onFogNear: (n) => fogNears.push(n),
  });
  const stepAndFlush = (dt = FIXED_DT) => {
    sim.savePrevState();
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
    boaBoss,
    camera,
    orbitControls,
    arwing,
    sceneryList,
    audioCalls,
    hapticCalls,
    pulses,
    desats,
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

test('playerDeath runs ballistic dive, detonation, diegetic end-screen, and retrySector restores checkpoint state', () => {
  const { sim, stepAndFlush, flush, state, arenas, kin, desats } = makeTransitionSim();
  sim.startMission({ startLevel: 2 });
  sim.skipTransition();
  flush();
  state.score = 1000;
  state.weaponTier = 3;
  state.bombs = 1;
  state.shield = 5;
  state.invulnTimer = 0;
  const startY = kin.shipPos.y;
  const startScroll = state.worldScrollZ;

  const e = arenas.acquireEnemy('xfoil');
  e.currPos.copy(kin.shipPos);
  e.baseX = kin.shipPos.x;
  e.baseY = kin.shipPos.y;
  stepAndFlush();
  assert.equal(state.ended, true);
  assert.equal(state.dying, true);
  assert.equal(state.shipDestroyed, false);
  assert.equal(state.transition.seqId, 'playerDeath');
  assert.equal(document.getElementById('end-screen').classList.contains('active'), false);
  assert.ok(arenas.fireballPool.activeCount >= 1);

  // Mid-dive: world keeps moving in slow-mo, ship dives downward with nose-down pitch
  for (let i = 0; i < 45; i++) stepAndFlush();
  assert.equal(state.dying, true);
  assert.ok(kin.shipPos.y < startY);
  assert.ok(kin.pitch < 0);
  assert.ok(state.worldScrollZ > startScroll);

  // Finish death sequence -> detonation hides ship, HUD hides, end-screen activates with retry guard
  for (let i = 0; i < 110; i++) stepAndFlush();
  assert.equal(state.dying, false);
  assert.equal(state.shipDestroyed, true);
  assert.equal(state.canRetrySector, true);
  assert.ok(desats.some((v) => v >= 0.5));
  assert.equal(document.getElementById('hud').classList.contains('visible'), false);
  assert.equal(document.getElementById('end-screen').classList.contains('active'), true);
  assert.equal(document.getElementById('end-screen').classList.contains('defeat'), true);
  assert.equal(document.getElementById('btn-retry-sector').style.display, '');

  // Ambient post-death steps decay anti-spam guard timer down to 0
  const scrollBeforeAmbient = state.worldScrollZ;
  for (let i = 0; i < 35; i++) stepAndFlush();
  assert.equal(state.endScreenGuardTimer, 0);
  assert.ok(state.worldScrollZ > scrollBeforeAmbient);

  sim.retrySector();
  flush();
  assert.equal(state.ended, false);
  assert.equal(state.dying, false);
  assert.equal(state.shipDestroyed, false);
  assert.equal(state.canRetrySector, false);
  assert.equal(state.level, 2);
  assert.equal(state.score, 850);
  assert.equal(state.weaponTier, 3);
  assert.equal(state.bombs, 2);
  assert.equal(state.invulnTimer, 2.0);
  assert.equal(desats[desats.length - 1], 0);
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

test('all impact sources trigger screen shake and haptics (scenery, enemy, projectile, boss & boa)', () => {
  const { sim, stepAndFlush, flush, state, kin, arenas, sceneryList, canyonBoss, boaBoss, hapticCalls } =
    makeTransitionSim();
  sim.startMission(false);
  sim.skipTransition();
  flush();

  // 1. Enemy projectile hit -> damage haptic + camera shake + ship jolt
  const bolt = arenas.projectilePool.acquire();
  bolt.fromPlayer = false;
  bolt.damage = 10;
  bolt.life = 2;
  bolt.vel.set(0, 0, 50);
  bolt.prevPos.copy(kin.shipPos);
  bolt.currPos.copy(kin.shipPos);
  stepAndFlush();
  assert.ok(hapticCalls.includes('damage'));
  assert.ok(state.trauma > 0);
  assert.ok(kin.camShake.lengthSq() > 0);
  assert.ok(kin.shipJolt.lengthSq() > 0);

  // 2. Enemy ram during i-frames still triggers impact haptic + trauma without double HP loss
  hapticCalls.length = 0;
  const shieldAfterBolt = state.shield;
  state.trauma = 0;
  const enemy = arenas.acquireEnemy('xfoil');
  enemy.currPos.copy(kin.shipPos);
  enemy.prevPos.copy(kin.shipPos);
  enemy.baseX = kin.shipPos.x;
  enemy.baseY = kin.shipPos.y;
  stepAndFlush();
  assert.equal(state.shield, shieldAfterBolt);
  assert.ok(hapticCalls.includes('impact'));
  assert.ok(state.trauma > 0);

  // 3. Scenery collision (oilrig leg) -> terrain impact haptic + shake
  hapticCalls.length = 0;
  state.invulnTimer = 0;
  state.terrainInvulnTimer = 0;
  state.trauma = 0;
  const rig = sceneryList.find((s) => s.kind === 'oilrig');
  rig.currPos.set(kin.shipPos.x - rig.mesh.userData.legSpanX, 0, -rig.mesh.userData.legSpanZ);
  rig.prevPos.copy(rig.currPos);
  stepAndFlush();
  assert.ok(hapticCalls.includes('impact'));
  assert.ok(state.trauma > 0);

  // Secondary terrain rebound while terrainInvulnTimer > 0 still gives impact shake + haptic
  hapticCalls.length = 0;
  state.trauma = 0;
  rig.currPos.set(kin.shipPos.x - rig.mesh.userData.legSpanX, 0, -rig.mesh.userData.legSpanZ);
  rig.prevPos.copy(rig.currPos);
  stepAndFlush();
  assert.ok(hapticCalls.includes('impact'));
  assert.ok(state.trauma > 0);

  // 4. Barrel roll deflect of projectile -> lock haptic + deflect micro-shake
  hapticCalls.length = 0;
  state.rollTimer = 0.25;
  state.invulnTimer = 0;
  state.trauma = 0;
  const bolt2 = arenas.projectilePool.acquire();
  bolt2.fromPlayer = false;
  bolt2.damage = 10;
  bolt2.life = 2;
  bolt2.vel.set(0, 0, 50);
  bolt2.prevPos.copy(kin.shipPos);
  bolt2.currPos.copy(kin.shipPos);
  stepAndFlush();
  assert.ok(hapticCalls.includes('lock'));
  assert.ok(state.trauma > 0);
  state.rollTimer = 0;

  // 5. Boss beam hit (Level 2 Goliath) -> boss_beam impact haptic + shake
  sim.enterPhase2Boss(2);
  canyonBoss.beamState = 'FIRE';
  canyonBoss.beamTimer = 0.5;
  canyonBoss.beamHitCooldown = 0;
  canyonBoss.beamOrigin.set(0, 8, -58);
  canyonBoss.beamTarget.copy(kin.shipPos);
  hapticCalls.length = 0;
  state.invulnTimer = 0;
  state.trauma = 0;
  stepAndFlush();
  assert.ok(hapticCalls.includes('impact'));
  assert.ok(state.trauma > 0);

  // 6. Mecha-Boa head lunge physical hit -> boss_physical impact haptic + knockback + shake
  sim.enterPhase2Boss(3);
  boaBoss.atkState = 'LUNGE';
  boaBoss.atkDur = 3.4;
  boaBoss.atkTimer = 3.4 * 0.55;
  boaBoss.strikeAimX = kin.shipPos.x;
  boaBoss.strikeAimY = kin.shipPos.y;
  boaBoss.bodyHitCooldown = 0;
  boaBoss.headGroup.position.set(kin.shipPos.x, kin.shipPos.y, 56.8);
  boaBoss.headGroup.updateMatrixWorld(true);
  hapticCalls.length = 0;
  state.invulnTimer = 0.3; // even during post-hit i-frames, physical lunge impact registers!
  state.trauma = 0;
  const velBefore = kin.shipVel.length();
  stepAndFlush();
  assert.ok(hapticCalls.includes('impact'));
  assert.ok(state.trauma > 0);
  assert.notEqual(kin.shipVel.length(), velBefore);
});
