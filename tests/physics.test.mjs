import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createDomMock } from './helpers/mocks.mjs';
import { FIXED_DT } from '../src/core/math.js';
import { createWorldArenas } from '../src/core/arena.js';
import { createGameState } from '../src/gameplay/state.js';
import { createSimulation } from '../src/gameplay/physics.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';

function makeDeps(haptics) {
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
  };
  const arenas = createWorldArenas(group, { venomMap: tex, armorMap: tex });
  const sceneryList = spawnCorridorScenery(group, mats);
  const { state, kin, keys } = createGameState();
  const arwing = { hexMat: { opacity: 0 } };
  const boss = createIronBastionBoss(mats);
  const camera = new THREE.PerspectiveCamera();
  const orbitControls = { enabled: false };
  const sound = {
    init() {},
    playUiClick() {},
    playBoost() {},
    playBrake() {},
    setThrust() {},
    updateBGM() {},
    playLaser() {},
    playHomingRelease() {},
    playEnemyFire() {},
    playExplosion() {},
    playLockChirp() {},
    playHit() {},
    playNovaBomb() {},
    playDeflect() {},
    playDamage() {},
    playLowShieldAlert() {},
    playRingChime() {},
    playDopplerFlyby() {},
    playFanfare() {},
  };
  const comms = { pushComms() {}, updateComms() {} };
  const sim = createSimulation({
    state,
    kin,
    keys,
    arwing,
    boss,
    arenas,
    sceneryList,
    camera,
    sound,
    comms,
    orbitControls,
    ...(haptics ? { haptics } : {}),
  });
  return { sim, state, kin, keys, arenas, boss, sceneryList };
}

function makeHaptics() {
  const counts = { damage: 0, explosion: 0, bomb: 0, lock: 0, roll: 0 };
  return {
    counts,
    supported: true,
    damage: () => counts.damage++,
    explosion: () => counts.explosion++,
    bomb: () => counts.bomb++,
    lock: () => counts.lock++,
    roll: () => counts.roll++,
  };
}

test('touch stick steers the ship and autoFire shoots without fireHeld', () => {
  const { sim, state, kin, arenas } = makeDeps();
  sim.startMission(false);
  state.touchX = 1;
  state.touchY = 1;
  state.autoFire = true;
  const x0 = kin.shipPos.x;
  const y0 = kin.shipPos.y;
  for (let i = 0; i < 20; i++) sim.stepPhysics(FIXED_DT);
  assert.ok(kin.shipPos.x > x0 + 1);
  assert.ok(kin.shipPos.y > y0 + 1);
  assert.equal(state.fireHeld, false);
  assert.ok(arenas.getStats().projActive > 0);
});

test('gamepad axes steer when no keyboard or touch input is present', () => {
  const { sim, state, kin } = makeDeps();
  sim.startMission(false);
  state.padX = -1;
  const x0 = kin.shipPos.x;
  for (let i = 0; i < 20; i++) sim.stepPhysics(FIXED_DT);
  assert.ok(kin.shipPos.x < x0 - 1);
});

test('haptics fire on damage, Nova Bomb, big explosion and homing lock', () => {
  const haptics = makeHaptics();
  const { sim, state, kin, arenas } = makeDeps(haptics);
  sim.startMission(false);

  state.invulnTimer = 0;
  state.rollTimer = 0;
  const e = arenas.acquireEnemy('xfoil');
  e.currPos.copy(kin.shipPos);
  e.baseX = kin.shipPos.x;
  e.baseY = kin.shipPos.y;
  sim.stepPhysics(FIXED_DT);
  assert.ok(haptics.counts.damage >= 1);

  sim.triggerNovaBomb();
  assert.equal(haptics.counts.bomb, 1);
  assert.ok(haptics.counts.explosion >= 1);

  const target = arenas.acquireEnemy('xfoil');
  target.currPos.set(kin.shipPos.x, kin.shipPos.y, -30);
  target.baseX = kin.shipPos.x;
  target.baseY = kin.shipPos.y;
  state.rmbHeld = true;
  state.rmbHoldTime = 0.3;
  sim.stepPhysics(FIXED_DT);
  sim.stepPhysics(FIXED_DT);
  assert.equal(haptics.counts.lock, 1);
});

test('damage vignette fades even when the hit ends the mission', () => {
  const { sim, state, kin, arenas } = makeDeps();
  sim.startMission(false);
  state.shield = 5;
  const e = arenas.acquireEnemy('xfoil');
  e.currPos.copy(kin.shipPos);
  e.baseX = kin.shipPos.x;
  e.baseY = kin.shipPos.y;
  sim.stepPhysics(FIXED_DT);
  assert.equal(state.ended, true);
  assert.equal(document.getElementById('damage-vignette').style.opacity, '1');

  for (let i = 0; i < 12; i++) sim.stepPhysics(FIXED_DT);
  assert.equal(document.getElementById('damage-vignette').style.opacity, '0');
});

test('startMission and stepPhysics advance corridor, boost, brake, ring collect, and clamp bounds', () => {
  const { sim, state, kin, keys, arenas } = makeDeps();
  sim.startMission(false);
  assert.equal(state.started, true);
  assert.equal(state.phase, 1);
  assert.equal(arenas.getStats().enemyActive, 2);
  assert.equal(arenas.getStats().ringActive, 1);

  keys.add('Space');
  keys.add('KeyD');
  state.fireHeld = true;
  state.rmbHeld = true;
  for (let i = 0; i < 65; i++) {
    sim.savePrevState();
    sim.stepPhysics(FIXED_DT);
  }
  assert.ok(state.worldSpeed > 90);
  assert.ok(kin.shipPos.x > 0 && kin.shipPos.x <= 18);
  assert.ok(arenas.getStats().projActive > 0);

  keys.delete('Space');
  keys.add('KeyC');
  for (let i = 0; i < 20; i++) sim.stepPhysics(FIXED_DT);
  assert.ok(state.worldSpeed < 100);
});

test('Phase 1 wave director, homing missile, barrel roll deflect, and rig collision', () => {
  const { sim, state, kin, arenas, sceneryList } = makeDeps();
  sim.startMission(false);

  // Advance through waves & rings
  state.phaseTimer = 18;
  state.waveCursor = 4;
  state.ringCursor = 2;
  for (let i = 0; i < 60; i++) sim.stepPhysics(FIXED_DT);
  assert.ok(state.waveCursor > 4);

  // Homing bolt against active enemy
  const e = arenas.acquireEnemy('xfoil');
  e.currPos.set(0, 6.5, -20);
  e.hp = 10;
  sim.spawnHomingBolt(e);
  for (let i = 0; i < 30; i++) sim.stepPhysics(FIXED_DT);
  assert.ok(state.score > 0);

  // Oil rig collision triggers damage -> defeat when shield hits 0
  const rig = sceneryList.find((s) => s.kind === 'oilrig');
  rig.currPos.set(0, 0, 0);
  kin.shipPos.set(0, rig.mesh.userData.deckY + 0.2, 0);
  state.shield = 10;
  state.invulnTimer = 0;
  sim.stepPhysics(FIXED_DT);
  assert.equal(state.ended, true);
});

test('enterPhase2Boss, Nova Bomb, Sub-phase A -> B -> Victory', () => {
  const { sim, state, boss } = makeDeps();
  sim.startMission(true);
  assert.equal(state.phase, 2);
  assert.equal(boss.root.visible, true);
  assert.equal(boss.subPhase, 'A');

  sim.triggerNovaBomb();
  sim.triggerNovaBomb();
  assert.equal(boss.shieldGens[0].alive, false);

  boss.shieldGens[1].hp = 10;
  boss.shieldGens[2].hp = 10;
  sim.triggerNovaBomb();
  boss.shieldGens[2].hp = 10;
  state.bombs = 1;
  sim.triggerNovaBomb();
  assert.equal(boss.subPhase, 'B');
  assert.equal(boss.coreSphere.visible, true);

  boss.coreHp = 20;
  state.bombs = 1;
  sim.triggerNovaBomb();
  assert.equal(boss.subPhase, 'SINKING');
  for (let i = 0; i < 180; i++) sim.stepPhysics(FIXED_DT);
  assert.equal(state.ended, true);
  assert.ok(state.score >= 5000);
});
