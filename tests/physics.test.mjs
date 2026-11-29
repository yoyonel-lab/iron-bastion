import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createDomMock } from './helpers/mocks.mjs';
import { FIXED_DT } from '../src/core/math.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';
import { createGameState } from '../src/gameplay/state.js';
import { createSimulation } from '../src/gameplay/physics.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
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
  const canyonBoss = createCanyonGoliathBoss(mats);
  const camera = new THREE.PerspectiveCamera();
  const orbitControls = { enabled: false };
  const sim = createSimulation({
    state,
    kin,
    keys,
    arwing,
    boss,
    canyonBoss,
    arenas,
    sceneryList,
    camera,
    orbitControls,
  });
  const consumer = createOutboxConsumer({ ...(haptics ? { haptics } : {}) });
  const flush = () => consumer.flush(sim.outbox);
  return { sim, flush, state, kin, keys, arenas, boss, canyonBoss, sceneryList };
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
  sim.skipTransition();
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
  const { sim, flush, state, kin, arenas } = makeDeps(haptics);
  sim.startMission(false);
  sim.skipTransition();
  flush();

  state.invulnTimer = 0;
  state.phaseInvulnTimer = 0;
  state.rollTimer = 0;
  const e = arenas.acquireEnemy('xfoil');
  e.currPos.copy(kin.shipPos);
  e.baseX = kin.shipPos.x;
  e.baseY = kin.shipPos.y;
  sim.stepPhysics(FIXED_DT);
  flush();
  assert.ok(haptics.counts.damage >= 1);

  sim.triggerNovaBomb();
  flush();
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
  flush();
  assert.equal(haptics.counts.lock, 1);
});

test('damage vignette fades even when the hit ends the mission', () => {
  const { sim, flush, state, kin, arenas } = makeDeps();
  sim.startMission(false);
  sim.skipTransition();
  flush();
  state.phaseInvulnTimer = 0;
  state.shield = 5;
  const e = arenas.acquireEnemy('xfoil');
  e.currPos.copy(kin.shipPos);
  e.baseX = kin.shipPos.x;
  e.baseY = kin.shipPos.y;
  sim.stepPhysics(FIXED_DT);
  flush();
  assert.equal(state.ended, true);
  assert.equal(document.getElementById('damage-vignette').style.opacity, '1');

  for (let i = 0; i < 12; i++) sim.stepPhysics(FIXED_DT);
  flush();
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
  assert.ok(kin.shipPos.x > 0 && kin.shipPos.x <= 26);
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
  state.phaseInvulnTimer = 0;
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

test('collisions & bossSystem handle partial enemy hits, shield gens, barbettes, core, and boss beam', () => {
  const { sim, state, kin, arenas, boss, canyonBoss } = makeDeps();
  sim.startMission(false);

  // Partial laser hit on frigate hull (hp > 0) + kill
  const f = arenas.acquireEnemy('frigate');
  f.pattern = 'hover_turret';
  f.currPos.set(0, 6.5, -25);
  f.baseX = 0;
  f.baseY = 6.5;
  f.hp = 50;
  const p = arenas.projectilePool.acquire();
  p.fromPlayer = true;
  p.damage = 12;
  p.life = 1;
  p.prevPos.copy(f.currPos);
  p.currPos.copy(f.currPos);
  p.vel.set(0, 0, 0);
  sim.stepPhysics(FIXED_DT);
  assert.equal(f.hp, 38);

  // Phase 2 boss projectile hits on shield gen, barbette, core, and miss fallback
  sim.enterPhase2Boss(1);
  boss.root.updateMatrixWorld(true);
  const pMiss = arenas.projectilePool.acquire();
  pMiss.fromPlayer = true;
  pMiss.damage = 12;
  pMiss.life = 1;
  pMiss.currPos.set(50, 50, -50);
  pMiss.vel.set(0, 0, 0);
  sim.stepPhysics(FIXED_DT);
  assert.equal(pMiss.alive, true);

  const gPos = new THREE.Vector3();
  boss.shieldGens[0].group.getWorldPosition(gPos);
  gPos.y += 2.0;
  const pGen = arenas.projectilePool.acquire();
  pGen.fromPlayer = true;
  pGen.damage = 12;
  pGen.life = 1;
  pGen.prevPos.copy(gPos);
  pGen.currPos.copy(gPos);
  pGen.vel.set(0, 0, 0);
  sim.stepPhysics(FIXED_DT);
  assert.ok(boss.shieldGens[0].hp < boss.shieldGens[0].maxHp);

  const bPos = new THREE.Vector3();
  boss.barbettes[0].group.getWorldPosition(bPos);
  boss.barbettes[0].hp = 10;
  const pBar = arenas.projectilePool.acquire();
  pBar.fromPlayer = true;
  pBar.damage = 15;
  pBar.life = 1;
  pBar.prevPos.copy(bPos);
  pBar.currPos.copy(bPos);
  pBar.vel.set(0, 0, 0);
  sim.stepPhysics(FIXED_DT);
  assert.equal(boss.barbettes[0].alive, false);

  boss.subPhase = 'B';
  boss.coreSphere.visible = true;
  boss.coreHp = 10;
  const cPos = new THREE.Vector3();
  boss.bridgeCoreGroup.getWorldPosition(cPos);
  const pCore = arenas.projectilePool.acquire();
  pCore.fromPlayer = true;
  pCore.damage = 15;
  pCore.life = 1;
  pCore.prevPos.copy(cPos);
  pCore.currPos.copy(cPos);
  pCore.vel.set(0, 0, 0);
  sim.stepPhysics(FIXED_DT);
  assert.equal(boss.subPhase, 'SINKING');

  // Aerial Canyon Goliath central beam CHARGE -> FIRE -> ray hit on player -> IDLE reset
  sim.enterPhase2Boss(2);
  canyonBoss.beamTimer = 0.01;
  canyonBoss.beamHitCooldown = 0;
  for (let i = 0; i < 180; i++) {
    canyonBoss.beamTarget.copy(kin.shipPos);
    sim.stepPhysics(FIXED_DT);
  }
  assert.ok(state.shield < 100 || state.ended);
});

test('C4: hit-flash pulse and barbette muzzle-ramp telegraph activate cleanly', () => {
  const { sim, arenas, boss, canyonBoss } = makeDeps();
  sim.startMission(false);

  const f = arenas.acquireEnemy('frigate');
  f.pattern = 'hover_turret';
  f.currPos.set(0, 6.5, -25);
  f.baseX = 0;
  f.baseY = 6.5;
  f.hp = 80;
  const p = arenas.projectilePool.acquire();
  p.fromPlayer = true;
  p.damage = 12;
  p.life = 1;
  p.prevPos.copy(f.currPos);
  p.currPos.copy(f.currPos);
  p.vel.set(0, 0, 0);
  sim.stepPhysics(FIXED_DT);
  assert.ok(f.hitFlash > 0);
  sim.stepPhysics(0.1);
  assert.equal(f.hitFlash, 0);

  // Barbette muzzle telegraph ramps visible before fireCooldown hits 0
  sim.enterPhase2Boss(1);
  boss.barbettes[0].fireCooldown = 0.3;
  sim.stepPhysics(FIXED_DT);
  assert.equal(boss.barbettes[0].muzzle.visible, true);
  assert.ok(boss.barbettes[0].muzzle.scale.x > 0.35);

  sim.enterPhase2Boss(2);
  canyonBoss.barbettes[0].fireCooldown = 0.25;
  sim.stepPhysics(FIXED_DT);
  assert.equal(canyonBoss.barbettes[0].muzzle.visible, true);
});

test('C5: roll input buffer executes upon cooldown expiry and analog padBoost modulates speed', () => {
  const rolls = [];
  let hRolls = 0;
  const { sim, flush, state } = makeDeps({
    roll: () => hRolls++,
    damage() {},
    explosion() {},
    bomb() {},
    lock() {},
  });
  sim.startMission(false);

  state.rollTimer = 0.02;
  state.rollCooldown = 0.02;
  state.rollBufferTimer = 0.12;
  state.rollBufferDir = -1;
  sim.stepPhysics(0.03);
  flush();
  assert.equal(state.rollDir, -1);
  assert.ok(state.rollTimer > 0.35);
  assert.equal(state.rollBufferTimer, 0);
  assert.equal(hRolls, 1);

  state.padBoost = 0.5;
  sim.stepPhysics(0.25);
  sim.stepPhysics(0.1);
  assert.ok(state.worldSpeed > 78 && state.worldSpeed < 105);
  state.boost = 1;
  sim.stepPhysics(0.1);
  state.boost = 100;
  state.padBoost = 0;
  state.padBrake = 0.5;
  sim.stepPhysics(0.35);
  sim.stepPhysics(0.1);
  assert.ok(state.worldSpeed < 70 && state.worldSpeed > 40);
  state.padBrake = 0;
  state.rollTimer = 0;
  state.rollCooldown = 0;
  assert.equal(sim.triggerBarrelRoll(-1), true);
  assert.equal(sim.triggerBarrelRoll(1), false);
  assert.equal(state.rollBufferDir, 1);
  sim.fsm.dispatch('OPEN_PAUSE');
  assert.equal(sim.triggerBarrelRoll(1), false);
  void rolls;
});

test('wing banking tilts ship to ~81 deg, boosts same-dir turn, and Barrel Roll deflects bolts but not boss_beam', () => {
  const { sim, state, kin, keys, arenas, canyonBoss } = makeDeps();
  sim.startMission(false);
  state.invulnTimer = 0;
  state.phaseInvulnTimer = 0;

  // Hold KeyQ -> banks left (~+1.42 rad) without rolling
  keys.add('KeyQ');
  for (let i = 0; i < 30; i++) sim.stepPhysics(FIXED_DT);
  assert.equal(state.rollTimer, 0);
  assert.ok(kin.bank > 1.25, `expected left bank > 1.25 rad, got ${kin.bank}`);

  // Same-direction KeyA + KeyQ turns faster than KeyA alone
  keys.add('KeyA');
  for (let i = 0; i < 15; i++) sim.stepPhysics(FIXED_DT);
  const bankedVx = Math.abs(kin.shipVel.x);
  keys.clear();
  for (let i = 0; i < 60; i++) sim.stepPhysics(FIXED_DT);
  keys.add('KeyA');
  for (let i = 0; i < 15; i++) sim.stepPhysics(FIXED_DT);
  const normalVx = Math.abs(kin.shipVel.x);
  keys.clear();
  assert.ok(bankedVx > normalVx * 1.15, `expected bankedVx (${bankedVx}) > normalVx (${normalVx}) * 1.15`);

  // Barrel roll deflects incoming enemy projectile with deflectFlash + ricochet
  state.shield = 100;
  state.rollTimer = 0.3;
  state.rollDir = 1;
  const p = arenas.projectilePool.acquire();
  p.currPos.set(kin.shipPos.x, kin.shipPos.y, kin.shipPos.z - 0.5);
  p.prevPos.set(kin.shipPos.x, kin.shipPos.y, kin.shipPos.z - 3.0);
  p.vel.set(0, 0, 120);
  p.fromPlayer = false;
  p.isRicochet = false;
  p.fromBoss = false;
  p.damage = 11;
  p.life = 2.0;
  sim.stepPhysics(FIXED_DT);
  assert.equal(state.shield, 100);
  assert.ok(state.rollDeflectFlash > 0);

  // Heavy boss_beam (Canyon Goliath) is NOT deflected by Barrel Roll (Star Fox faithful)
  sim.enterPhase2Boss(2);
  state.invulnTimer = 0;
  state.phaseInvulnTimer = 0;
  state.shield = 100;
  state.rollTimer = 0.3;
  canyonBoss.beamState = 'FIRE';
  canyonBoss.beamTimer = 0.9;
  canyonBoss.beamHitCooldown = 0;
  canyonBoss.beamTarget.copy(kin.shipPos);
  canyonBoss.root.updateMatrixWorld(true);
  sim.stepPhysics(FIXED_DT);
  assert.ok(state.shield < 100, `expected boss_beam to damage player during barrel roll, shield=${state.shield}`);
});
