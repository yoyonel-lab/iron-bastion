import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock, createAudioContextMock } from './helpers/mocks.mjs';
import { buildTextures } from '../src/graphics/textures.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import {
  createJungleBank,
  createFloodedSnags,
  createJungleIslet,
  createRiversideCarbet,
  createRiverRaft,
  createJungleArch,
  createWaterfallPlateau,
  createBossWaterfallBackdrop,
  spawnJungleScenery,
} from '../src/entities/jungleScenery.js';
import { createWaspMesh, createPiranhaMesh, createCaymanMesh } from '../src/entities/enemies.js';
import { createAmazonBoaBoss, stepBoaKinematics } from '../src/entities/AmazonBoaBoss.js';
import {
  fireEnemyAttack,
  getEnemyMaxHp,
  getEnemyStartY,
  getSurfaceEnemyY,
  isSurfaceEnemy,
  spawnLevel3Wave,
  stepEnemyMotion,
} from '../src/gameplay/patterns.js';
import { LEVEL3_BGM_SCORE, BOSS3_BGM_SCORE } from '../src/audio/level3BgmData.js';
import { createWorldArenas } from '../src/core/arena.js';
import { createGameState } from '../src/gameplay/state.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createSimulation } from '../src/gameplay/physics.js';
import { createHudController } from '../src/ui/hud.js';
import { createPhotoController } from '../src/gameplay/photoMode.js';
import { defaultSettings } from '../src/core/settings.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';

function makeMats() {
  createDomMock();
  const tex = buildTextures();
  return { tex, mats: createMaterialLibrary(tex, { value: 0.016 }) };
}

function makeStubSound() {
  return {
    init() {},
    resetBgm() {},
    silenceEngine() {},
    playUiClick() {},
    playLaser() {},
    playHomingRelease() {},
    playEnemyFire() {},
    playExplosion() {},
    playDeflect() {},
    playDamage() {},
    playBoost() {},
    playBrake() {},
    setThrust() {},
    updateBGM() {},
    playLowShieldAlert() {},
    playLockChirp() {},
    playRingChime() {},
    playHit() {},
    playNovaBomb() {},
    playDopplerFlyby() {},
    playFanfare() {},
    playBossBeamCharge() {},
    playBossBeamFire() {},
  };
}

test('jungleScenery builds Guiana banks, carbets, river rafts, snags, islets, mossy arches, and waterfall plateau', () => {
  const { mats } = makeMats();
  assert.ok(mats.jungleEarthMat);
  assert.ok(mats.jungleGrassMat);
  assert.ok(mats.woodPlankMat);
  assert.ok(mats.thatchRoofMat);
  const bank = createJungleBank(mats, 0);
  const outerBank = createJungleBank(mats, 1, true);
  assert.equal(outerBank.userData.type, 'junglebank');
  const carbet = createRiversideCarbet(mats, 0);
  const raft = createRiverRaft(mats, 0);
  const pirogue = createRiverRaft(mats, 1);
  const snags = createFloodedSnags(mats, 1);
  const islet = createJungleIslet(mats, 2);
  const arch = createJungleArch(mats);
  const waterfall = createWaterfallPlateau(mats);
  const backdrop = createBossWaterfallBackdrop(mats);

  assert.equal(bank.userData.type, 'junglebank');
  assert.equal(carbet.userData.type, 'carbet');
  assert.equal(raft.userData.type, 'raft');
  assert.equal(raft.userData.isPirogue, false);
  assert.equal(pirogue.userData.type, 'raft');
  assert.equal(pirogue.userData.isPirogue, true);
  assert.equal(snags.userData.type, 'snag');
  assert.equal(islet.userData.type, 'islet');
  assert.equal(arch.userData.type, 'junglearch');
  assert.equal(waterfall.userData.type, 'waterfall');
  assert.equal(waterfall.userData.plateauHeight, 14.0);
  assert.equal(backdrop.userData.type, 'bossbackdrop');

  const group = new THREE.Group();
  const list = spawnJungleScenery(group, mats);
  assert.equal(list.length, 61);
  assert.ok(list.some((s) => s.kind === 'carbet'));
  assert.ok(list.some((s) => s.kind === 'raft'));
  assert.ok(list.waterfallRig);
  assert.ok(list.bossBackdrop);
  assert.ok(list.every((s) => s.mesh.visible === false));
});

test('Level 3 enemies (wasp, piranha, cayman), patterns, and Mecha-Boa Boss build & animate cleanly', () => {
  const { tex, mats } = makeMats();
  const toucan = createWaspMesh(tex, 0);
  const macaw = createWaspMesh(tex, 1);
  const caiman = createPiranhaMesh(tex);
  const spider = createCaymanMesh(tex);

  assert.equal(toucan.children.length, 4);
  assert.equal(macaw.children.length, 6);
  assert.equal(caiman.children.length, 5);
  assert.equal(spider.children.length, 4);

  assert.equal(getEnemyMaxHp('wasp'), 24);
  assert.equal(getEnemyMaxHp('piranha'), 44);
  assert.equal(getEnemyMaxHp('cayman'), 80);
  assert.equal(isSurfaceEnemy('piranha'), true);
  assert.equal(getSurfaceEnemyY('piranha', 14), 14.65);
  assert.equal(getEnemyStartY('piranha', 8, 14), 14.65);

  const fired = [];
  const spawnBolt = (pos, dir, speed) => fired.push({ pos: pos.clone(), dir: dir.clone(), speed });
  fireEnemyAttack(
    { kind: 'cayman', currPos: new THREE.Vector3(0, 10, -60), fireTimer: 0 },
    new THREE.Vector3(0, 6, 0),
    spawnBolt
  );
  assert.equal(fired.length, 3);

  const spawned = [];
  const commsLog = [];
  const comms = { pushComms: (spk, msg) => commsLog.push({ spk, msg }) };
  for (let w = 0; w <= 6; w++) {
    spawnLevel3Wave(w, (kind, x, y, z, off, pat) => spawned.push({ kind, y, pat }), comms, 14.0);
  }
  assert.ok(spawned.some((s) => s.kind === 'wasp' && s.y > 14));
  assert.ok(spawned.some((s) => s.kind === 'piranha' && s.y === 14.65));
  assert.ok(spawned.some((s) => s.kind === 'cayman' && s.pat === 'strafe'));
  assert.equal(commsLog.length, 2);

  // Jungle enemy motion advances cleanly toward player cockpit
  const farWasp = {
    kind: 'wasp',
    pattern: 'weave',
    patternOffset: 0,
    age: 0.1,
    floorY: 0,
    currPos: new THREE.Vector3(0, 8, -110),
  };
  stepEnemyMotion(farWasp, 0.5);
  assert.ok(farWasp.currPos.z > -90);

  const boa = createAmazonBoaBoss(mats);
  assert.equal(boa.spineSegments.length, 16);
  assert.equal(boa.shieldGens.length, 4);
  assert.equal(boa.barbettes.length, 4);
  assert.equal(boa.eyeBeams.length, 2);
  assert.equal(boa.isSerpentine, true);

  const seg0Before = boa.spineSegments[0].group.position.clone();
  stepBoaKinematics(boa, 1.25, new THREE.Vector3(4, 8, 0));
  assert.notEqual(boa.spineSegments[0].group.position.distanceTo(seg0Before), 0);

  boa.subPhase = 'B';
  stepBoaKinematics(boa, 2.0, new THREE.Vector3(-4, 10, 0), 0);
  assert.ok(boa.lowerJaw.rotation.x > 0.5);
});

function verifyBoaCombatAndBeams(sim, boaBoss, kin, state) {
  let sawTwinEyeBeams = false;
  let sawWindup = false;
  let sawLunge = false;
  let sawBite = false;
  let sawConstrict = false;
  for (let i = 0; i < 420; i++) {
    sim.stepPhysics(1 / 60);
    if (boaBoss.beamState === 'FIRE' && boaBoss.eyeBeams.every((b) => b.visible)) sawTwinEyeBeams = true;
    if (boaBoss.atkState === 'WINDUP') sawWindup = true;
    if (boaBoss.atkState === 'LUNGE') {
      sawLunge = true;
      if (boaBoss.headGroup.position.z > 51 && !sawBite) {
        const hw = new THREE.Vector3();
        boaBoss.headGroup.getWorldPosition(hw);
        kin.shipPos.set(hw.x, hw.y, 0);
        state.invulnTimer = 0;
        boaBoss.bodyHitCooldown = 0;
        const beforeBite = state.shield;
        sim.stepPhysics(1 / 60);
        sawBite = state.shield < beforeBite;
        kin.shipPos.set(0, 7, 0);
      }
    }
    if (boaBoss.atkState === 'CONSTRICT') sawConstrict = true;
  }
  assert.ok(sawTwinEyeBeams && sawWindup && sawLunge && sawBite && sawConstrict);
}

test('Level 3 simulation handles Upper Plateau, Waterfall drop, Mecha-Boa Boss, HUD, Photo, and Audio', () => {
  createDomMock();
  globalThis.window.AudioContext = createAudioContextMock();
  const sfx = new SoundEngine({ ...defaultSettings });
  sfx.init();
  sfx.setTrackState(0, { mute: false, gain: 0.9, pan: -0.2 }, 'level3');
  sfx.setTrackState(0, { mute: false, gain: 0.9, pan: 0.2 }, 'boss3');
  assert.ok(LEVEL3_BGM_SCORE.tracks.some((t) => t.kind === 'marimba'));
  assert.ok(LEVEL3_BGM_SCORE.tracks.some((t) => t.kind === 'pan_flute'));
  assert.ok(LEVEL3_BGM_SCORE.tracks.some((t) => t.kind === 'bongo_hi'));
  assert.ok(BOSS3_BGM_SCORE.tracks.some((t) => t.kind === 'marimba'));
  for (let i = 0; i < 12; i++) {
    sfx.ctx.currentTime += 0.1;
    sfx.updateBGM(true, false, 3);
  }
  for (let i = 0; i < 12; i++) {
    sfx.ctx.currentTime += 0.1;
    sfx.updateBGM(true, true, 3);
  }

  const { tex, mats } = makeMats();
  const { state, kin, keys } = createGameState();
  const arwing = createArwingRig(tex);
  const boss = createIronBastionBoss(mats);
  const canyonBoss = createCanyonGoliathBoss(mats);
  const boaBoss = createAmazonBoaBoss(mats);
  const dyn = new THREE.Group();
  const arenas = createWorldArenas(dyn, tex);
  const worldGroup = new THREE.Group();
  const sceneryList = [];
  const canyonSceneryList = [];
  const jungleSceneryList = spawnJungleScenery(worldGroup, mats);
  const camera = new THREE.PerspectiveCamera(38, 1.77, 0.3, 620);
  const comms = { pushComms() {}, updateComms() {} };
  const orbitControls = { enabled: false, target: new THREE.Vector3(), update() {} };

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
    jungleSceneryList,
    camera,
    sound: makeStubSound(),
    comms,
    orbitControls,
  });

  sim.startMission({ startLevel: 3 });
  assert.equal(state.level, 3);
  assert.equal(state.jungleMix, 1);
  assert.equal(state.plateauY, 14.0);
  assert.ok(kin.shipPos.y > 18);
  assert.ok(jungleSceneryList.some((s) => s.mesh.visible));

  // Verify Level 3 squadron enemies in arenas advance across Z & fire live bolts
  const firstWasp = arenas.enemyPools.wasp.slots[arenas.enemyPools.wasp.activeIndices[0]];
  const startWaspZ = firstWasp.currPos.z;
  for (let i = 0; i < 150; i++) sim.stepPhysics(1 / 60);
  assert.ok(firstWasp.currPos.z > startWaspZ + 80 || !firstWasp.alive);
  assert.ok(arenas.enemyPools.piranha.activeCount > 0 || arenas.projectilePool.activeCount > 0);

  // Upper plateau arch collision at y = 14 + deckY
  const arch = jungleSceneryList.find((s) => s.kind === 'junglearch');
  arch.currPos.z = 0;
  kin.shipPos.set(0, arch.currPos.y + arch.mesh.userData.deckY, 0);
  state.invulnTimer = 0;
  const prevShield = state.shield;
  sim.stepPhysics(1 / 60);
  assert.ok(state.shield < prevShield);

  // Waterfall plunge drops plateauY smoothly from 14 -> 0
  const wf = jungleSceneryList.waterfallRig;
  wf.currPos.z = 12;
  sim.stepPhysics(1 / 60);
  assert.ok(state.plateauY < 14.0 && state.plateauY > 0);
  wf.currPos.z = 40;
  sim.stepPhysics(1 / 60);
  assert.equal(state.plateauY, 0);

  // Level 2 Boss defeat transitions into Level 3
  sim.enterPhase2Boss(2);
  canyonBoss.subPhase = 'SINKING';
  canyonBoss.sinkTimer = 2.85;
  sim.stepPhysics(1 / 60);
  assert.equal(state.level, 3);
  assert.equal(state.phase, 1);
  assert.equal(state.plateauY, 14.0);

  // HUD & Photo Mode Level 3 labels
  const hud = createHudController({
    state,
    boss,
    canyonBoss,
    boaBoss,
    arenas,
    camera,
    renderer: { info: { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } } },
    postfx: {
      getInternalSize: () => ({ width: 1280, height: 720 }),
      gpuTimesMs: { scene: null, bloom: null, grade: null },
    },
    settings: { ...defaultSettings },
    applySettingsToEngine() {},
    isProfilerOpen: () => false,
  });
  hud.updateHud(1000, {
    frameHistoryMs: new Float64Array(120),
    frameCount: 1,
    lastSimCpuMs: 1,
    lastPrepCpuMs: 1,
    lastSubCpuMs: 1,
  });
  assert.ok(document.getElementById('phase-tag').textContent.includes('GUIANA AMAZON'));

  // Direct Level 3 Boss (Mecha-Boa): Twin Eye Beams + Snake Strike/Constrict AI
  sim.enterPhase2Boss(3);
  assert.equal(state.phase, 2);
  assert.equal(boaBoss.root.visible, true);
  assert.equal(jungleSceneryList.bossBackdrop.visible, true);
  verifyBoaCombatAndBeams(sim, boaBoss, kin, state);

  const photo = createPhotoController({
    state,
    kin,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    enemies: arenas.allEnemySlots,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    camera,
    orbitControls,
    onResumeFlush() {},
  });
  photo.togglePhotoMode();
  state.photoTargetIndex = 3;
  photo.focusPhotoSubject(false);
  assert.ok(document.getElementById('photo-subject').textContent.includes('MECHA-BOA'));

  // Defeating Mecha-Boa ends mission victoriously
  boaBoss.subPhase = 'SINKING';
  boaBoss.sinkTimer = 2.85;
  sim.stepPhysics(1 / 60);
  assert.equal(state.ended, true);
});
