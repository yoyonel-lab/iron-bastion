import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock, createAudioContextMock, withSeededRandom } from './helpers/mocks.mjs';
import { buildTextures } from '../src/graphics/textures.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import {
  createJungleBank,
  createJungleFoliageWall,
  createJungleFoliageCanopy,
  createJungleFoliageReflectionProxy,
  createFloodedSnags,
  createJungleIslet,
  createRiversideCarbet,
  createRiverRaft,
  createJungleArch,
  createJungleTreehouse,
  createFloatingLilyPatch,
  createWaterfallPlateau,
  createBossWaterfallBackdrop,
  S3_HERO_LAYOUT,
  spawnJungleScenery,
} from '../src/entities/jungleScenery.js';
import { buildBossMistSpecs, buildBossTepuiRockGeos } from '../src/entities/jungleWaterfall.js';
import { WATERFALL_ALPHA_FLOOR } from '../src/graphics/waterfallState.js';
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
import { readMidiScoreSyncNode } from '../src/audio/bgmRegistry.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createGameState } from '../src/gameplay/state.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createSimulation } from '../src/gameplay/physics.js';
import { applyInterpolatedTransforms } from '../src/graphics/GraphicEngine.js';
import { createHudController } from '../src/ui/hud.js';
import { createPhotoController } from '../src/gameplay/photoMode.js';
import { defaultSettings } from '../src/core/settings.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';

function makeMats() {
  createDomMock();
  const tex = buildTextures();
  return { tex, mats: createMaterialLibrary(tex, { value: 0.016 }) };
}

function assertClosed2Manifold(geo) {
  const posAttr = geo.attributes.position;
  const idxArr = geo.index ? geo.index.array : Array.from({ length: posAttr.count }, (_, i) => i);
  const weldMap = new Map();
  const weldedPos = [];
  const remap = new Int32Array(posAttr.count);
  for (let i = 0; i < posAttr.count; i++) {
    const [x, y, z] = [posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)];
    const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let wid = weldMap.get(key);
    if (wid === undefined) {
      wid = weldedPos.length;
      weldMap.set(key, wid);
      weldedPos.push([x, y, z]);
    }
    remap[i] = wid;
  }
  const dirEdges = new Map();
  const undirEdges = new Map();
  let signedVol6 = 0;
  for (let t = 0; t < idxArr.length; t += 3) {
    const [a, b, c] = [remap[idxArr[t]], remap[idxArr[t + 1]], remap[idxArr[t + 2]]];
    const [pa, pb, pc] = [weldedPos[a], weldedPos[b], weldedPos[c]];
    signedVol6 +=
      pa[0] * (pb[1] * pc[2] - pb[2] * pc[1]) +
      pa[1] * (pb[2] * pc[0] - pb[0] * pc[2]) +
      pa[2] * (pb[0] * pc[1] - pb[1] * pc[0]);
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      dirEdges.set(`${u}->${v}`, (dirEdges.get(`${u}->${v}`) || 0) + 1);
      const uk = u < v ? `${u}-${v}` : `${v}-${u}`;
      undirEdges.set(uk, (undirEdges.get(uk) || 0) + 1);
    }
  }
  const openUndir = [...undirEdges.values()].filter((n) => n === 1).length;
  const nonManifold = [...undirEdges.values()].filter((n) => n > 2).length;
  const windingConflicts = [...dirEdges.values()].filter((n) => n > 1).length;
  const missingTwins = [...dirEdges.keys()].filter((dk) => {
    const [u, v] = dk.split('->');
    return !dirEdges.has(`${v}->${u}`);
  }).length;
  assert.equal(openUndir + missingTwins, 0, 'Escarpment must have zero open boundary edges (dM = 0)');
  assert.equal(nonManifold, 0, 'Escarpment must have zero non-manifold edges');
  assert.equal(windingConflicts, 0, 'Escarpment must have consistent outward half-edge winding');
  assert.ok(signedVol6 / 6 > 1000, 'Escarpment must enclose positive outward signed volume');
  assert.equal(weldedPos.length - undirEdges.size + idxArr.length / 3, 2, 'Genus-0 closed 2-manifold (chi = 2)');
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
  for (let v = 0; v < 3; v++) {
    const foliageWall = createJungleFoliageWall(mats, v);
    const foliageCanopy = createJungleFoliageCanopy(mats, v);
    assert.equal(foliageWall.userData.type, 'junglebank');
    assert.equal(foliageWall.userData.height, 7.2);
    assert.equal(foliageWall.userData.shadowCaster, false);
    assert.equal(foliageCanopy.userData.height, 11.4);
    assert.equal(foliageCanopy.userData.shadowCaster, false);
    foliageWall.traverse((c) => {
      if (c.isMesh) assert.equal(c.geometry.attributes.uv2, undefined);
    });
    foliageCanopy.traverse((c) => {
      if (c.isMesh) assert.equal(c.geometry.attributes.uv2, undefined);
    });
  }
  const foliageProxy = createJungleFoliageReflectionProxy(mats);
  assert.ok(foliageProxy.children.length > 0);
  const folShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>\n#include <fog_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <aomap_fragment>\n#include <opaque_fragment>\n#include <fog_fragment>',
  };
  mats.jungleFoliageCardMat.onBeforeCompile(folShader);
  assert.ok(folShader.vertexShader.includes('uFoliageScrollZ') && folShader.vertexShader.includes('vLgWPos'));
  assert.ok(
    folShader.vertexShader.includes('(_fWp.z-uFoliageScrollZ)'),
    'ENG-8: foliage wind phase must stay world-locked against corridor scrollZ'
  );
  assert.ok(folShader.fragmentShader.includes('_fBack') && folShader.fragmentShader.includes('evalGiDebugColor'));
  assert.equal(mats.jungleFoliageCardMat.customProgramCacheKey(), 's3-foliage-cards-v2');
  const carbet = createRiversideCarbet(mats, 0);
  const raft = createRiverRaft(mats, 0);
  const pirogue = createRiverRaft(mats, 1);
  const snags = createFloodedSnags(mats, 1);
  const islet = createJungleIslet(mats, 2);
  const arch = createJungleArch(mats);
  const treehouse = createJungleTreehouse(mats);
  const lilies = createFloatingLilyPatch(mats, 0);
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
  assert.equal(treehouse.userData.type, 'junglebank');
  assert.equal(lilies.userData.type, 'lilies');
  assert.equal(waterfall.userData.type, 'waterfall');
  assert.equal(waterfall.userData.plateauHeight, 14.0);
  assert.equal(waterfall.userData.mistInst.isInstancedMesh, true);
  assert.equal(waterfall.userData.waterfallMat.customProgramCacheKey(), 's3-waterfall-chute-v2');
  assert.equal(waterfall.userData.mistMat.customProgramCacheKey(), 's3-waterfall-mist-v1');
  assert.ok(waterfall.userData.waterfallMat.fragmentShader.includes('fract(uTime'));
  assert.ok(waterfall.userData.waterfallMat.fragmentShader.includes(WATERFALL_ALPHA_FLOOR.toFixed(6)));
  assert.ok(waterfall.userData.waterfallMat.fragmentShader.includes('evalGiDebugColor'));
  assert.ok(waterfall.userData.mistMat.vertexShader.includes('fract(uTime'));
  assert.ok(waterfall.userData.mistMat.fragmentShader.includes('waterSoft'));
  assert.equal(backdrop.userData.type, 'bossbackdrop');
  assert.equal(backdrop.userData.mistInst.isInstancedMesh, true);
  assert.equal(backdrop.userData.mistInst.count, 22);
  assert.equal(backdrop.userData.mistInst.userData.reflectionExclude, true);
  assert.equal(backdrop.userData.gorgeMesh.name, 's3-gorge-backdrop-25d');
  assert.equal(backdrop.userData.gorgeMesh.userData.reflectionExclude, true);
  assert.equal(backdrop.userData.gorgeMesh.material.customProgramCacheKey(), 's3-gorge-backdrop-v1');
  assert.ok(backdrop.userData.gorgeMesh.material.fragmentShader.includes('evalGiDebugColor'));
  assert.equal(backdrop.userData.gorgeMesh.geometry.index.count / 3, 28);
  const { mainGeo, detailGeo } = buildBossTepuiRockGeos();
  assertClosed2Manifold(mainGeo);
  mainGeo.dispose();
  detailGeo.dispose();

  const mistSpecs = buildBossMistSpecs();
  assert.equal(mistSpecs.length, 22);
  for (const sp of mistSpecs.slice(0, 16)) {
    assert.ok(sp.x >= -21 && sp.x <= 21);
    assert.ok(sp.y >= 2.0 && sp.y <= 4.6);
    assert.ok(sp.z >= 13.8 && sp.z <= 18.2);
  }
  assert.ok(
    backdrop.children.some(
      (c) => c.isMesh && c.material === mats.jungleFoliageCardMat && c.userData.shadowCaster === false
    )
  );
  const mistShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <project_vertex>',
    fragmentShader: '#include <common>\n#include <dithering_fragment>',
  };
  mats.jungleMistMat.onBeforeCompile(mistShader);
  assert.ok(mistShader.fragmentShader.includes('mistSoft'));
  assert.ok(mats.jungleMistMat.customProgramCacheKey().includes('s3-jungle-mist-soft-v1'));

  const group = new THREE.Group();
  const list = spawnJungleScenery(group, mats);
  assert.equal(S3_HERO_LAYOUT.carbets.length, 6);
  assert.equal(S3_HERO_LAYOUT.treehouses.length, 3);
  assert.equal(S3_HERO_LAYOUT.arches.length, 2);
  assert.equal(S3_HERO_LAYOUT.treehouses[2].z, -312);
  assert.equal(S3_HERO_LAYOUT.treehouses[2].side, -1);
  assert.equal(list.length, 168);
  assert.ok(list.some((s) => s.kind === 'carbet'));
  assert.ok(list.some((s) => s.kind === 'raft'));
  assert.ok(list.some((s) => s.kind === 'lilies'));
  assert.ok(list.instancedMeshes.some((inst) => inst.material === mats.jungleFoliageCardMat));
  assert.ok(list.waterfallRig);
  assert.ok(list.bossBackdrop);
  assert.ok(list.instancedMeshes.length > 0);
  assert.ok(list.every((s) => s.mesh.visible === false));
  list[0].mesh.visible = true;
  list.syncInstances();
  assert.ok(list.instancedMeshes.some((inst) => inst.visible && inst.count === 1));
  list[0].mesh.visible = false;
  list.syncInstances();
});

test('Level 3 enemies (wasp, piranha, cayman), patterns, and Mecha-Boa Boss build & animate cleanly', () => {
  const { tex, mats } = makeMats();
  const toucan = createWaspMesh(tex, 0);
  const macaw = createWaspMesh(tex, 1);
  const caiman = createPiranhaMesh(tex);
  const spider = createCaymanMesh(tex);

  assert.equal(toucan.children.length, 1);
  assert.ok(toucan.userData.anim.wingL && toucan.userData.anim.wingR);
  assert.equal(macaw.children.length, 1);
  assert.ok(macaw.userData.anim.wingL && macaw.userData.anim.wingR);
  assert.equal(caiman.children.length, 1);
  assert.ok(caiman.userData.anim.jawPivot);
  assert.equal(spider.children.length, 1);
  assert.ok(spider.userData.anim.coreSpinner && spider.userData.anim.legsPivot);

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
  assert.equal(fired.length, 4);

  const spawned = [];
  const commsLog = [];
  const comms = { pushComms: (spk, msg) => commsLog.push({ spk, msg }) };
  for (let w = 0; w <= 6; w++) {
    spawnLevel3Wave(w, (kind, x, y, z, off, pat) => spawned.push({ kind, y, pat }), comms, 14.0);
  }
  assert.ok(spawned.some((s) => s.kind === 'wasp' && s.y > 14 && s.pat === 'canopy_dive'));
  assert.ok(spawned.some((s) => s.kind === 'wasp' && s.pat === 'macaw_flock'));
  assert.ok(spawned.some((s) => s.kind === 'piranha' && s.y === 14.35 && s.pat === 'caiman_stalk'));
  assert.ok(spawned.some((s) => s.kind === 'cayman' && s.pat === 'spider_pounce'));
  assert.equal(commsLog.length, 2);

  // Jungle enemy motion patterns match Amazonian fauna kinematics
  const diveBird = {
    kind: 'wasp',
    pattern: 'canopy_dive',
    patternOffset: 0,
    age: 0.4,
    floorY: 0,
    currPos: new THREE.Vector3(6, 17, -95),
  };
  stepEnemyMotion(diveBird, 0.25);
  assert.ok(diveBird.currPos.z > -95);
  assert.equal(diveBird.isDiving, true);
  assert.ok(diveBird.animPitch > 0);

  const flockBird = {
    kind: 'wasp',
    pattern: 'macaw_flock',
    patternOffset: 0.5,
    age: 0.5,
    floorY: 2,
    currPos: new THREE.Vector3(0, 13.5, -110),
  };
  stepEnemyMotion(flockBird, 0.2);
  assert.ok(flockBird.currPos.z > -110);

  const stealthCaiman = {
    kind: 'piranha',
    pattern: 'caiman_stalk',
    patternOffset: 0,
    age: 0.3,
    floorY: 4,
    currPos: new THREE.Vector3(-8, 4.35, -100),
  };
  stepEnemyMotion(stealthCaiman, 0.2);
  assert.ok(stealthCaiman.currPos.y < 5);

  const leapCaiman = {
    kind: 'piranha',
    pattern: 'caiman_stalk',
    patternOffset: 0,
    age: 1.5,
    floorY: 4,
    currPos: new THREE.Vector3(-4, 4.35, -38),
  };
  stepEnemyMotion(leapCaiman, 0.2);
  assert.ok(leapCaiman.currPos.y > 7);
  assert.ok(leapCaiman.caimanJaw > 0);
  assert.ok(leapCaiman.animPitch < 0);

  const spiderStance = {
    kind: 'cayman',
    pattern: 'spider_pounce',
    patternOffset: 0,
    age: 0.2,
    floorY: 0,
    currPos: new THREE.Vector3(-12, 10, -70),
  };
  stepEnemyMotion(spiderStance, 0.05);
  assert.equal(spiderStance.spiderLift, 0);

  const spiderLeap = {
    kind: 'cayman',
    pattern: 'spider_pounce',
    patternOffset: 0,
    age: 0.9,
    floorY: 0,
    currPos: new THREE.Vector3(-12, 10, -60),
  };
  stepEnemyMotion(spiderLeap, 0.1);
  assert.ok(spiderLeap.spiderLift > 0);

  const boa = createAmazonBoaBoss(mats);
  assert.equal(boa.spineSegments.length, 16);
  assert.equal(boa.spineInsts.length, 4);
  assert.equal(
    boa.spineInsts.every((inst) => inst.isInstancedMesh && inst.count === 16),
    true
  );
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
  for (let i = 0; i < 480; i++) {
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

test('Level 3 simulation handles Upper Plateau, Waterfall drop, Mecha-Boa Boss, HUD, Photo, and Audio', () =>
  withSeededRandom(0x1337c0de, () => {
    createDomMock();
    globalThis.window.AudioContext = createAudioContextMock();
    const sfx = new SoundEngine({ ...defaultSettings });
    sfx.init();
    sfx.setTrackState(0, { mute: false, gain: 0.9, pan: -0.2 }, 'level3');
    sfx.setTrackState(0, { mute: false, gain: 0.9, pan: 0.2 }, 'boss3');
    const level3Score = readMidiScoreSyncNode('level3');
    const boss3Score = readMidiScoreSyncNode('boss3');
    assert.ok(level3Score.tracks.some((t) => t.kind === 'marimba'));
    assert.ok(level3Score.tracks.some((t) => t.kind === 'pan_flute'));
    assert.ok(level3Score.tracks.some((t) => t.kind === 'bongo_hi'));
    assert.ok(boss3Score.tracks.some((t) => t.kind === 'marimba'));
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
    state.phaseInvulnTimer = 0;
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
    canyonBoss.subPhase = 'B';
    canyonBoss.coreHp = 10;
    state.bombs = 1;
    sim.triggerNovaBomb();
    sim.skipTransition();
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

    // Articulated Level 3 mech rigs animate cleanly in physics + interpolation
    const slotBird = arenas.acquireEnemy('wasp');
    slotBird.pattern = 'canopy_dive';
    slotBird.floorY = 14;
    slotBird.currPos.set(4, 24, -85);
    slotBird.prevPos.copy(slotBird.currPos);
    const slotBirdFlap = arenas.acquireEnemy('wasp');
    slotBirdFlap.isDiving = false;
    const slotCaiman = arenas.acquireEnemy('piranha');
    slotCaiman.pattern = 'caiman_stalk';
    slotCaiman.floorY = 14;
    slotCaiman.currPos.set(-4, 14.35, -38);
    slotCaiman.prevPos.copy(slotCaiman.currPos);
    const slotSpider = arenas.acquireEnemy('cayman');
    slotSpider.pattern = 'spider_pounce';
    slotSpider.floorY = 14;
    slotSpider.currPos.set(-10, 24, -70);
    slotSpider.prevPos.copy(slotSpider.currPos);
    sim.stepPhysics(1 / 60);
    slotBird.isDiving = true;
    slotCaiman.caimanJaw = 0.5;
    slotSpider.spiderLift = 1.4;
    applyInterpolatedTransforms({
      alpha: 0.5,
      liveTime: 1.5,
      state,
      kin,
      arwing,
      boss,
      canyonBoss,
      boaBoss,
      arenas,
      sceneryList,
      canyonSceneryList,
      jungleSceneryList,
      camera,
      speedLines: null,
      orbitControls,
    });
    assert.ok(slotBird.mesh.userData.anim.wingL.rotation.z !== 0);
    assert.ok(slotBirdFlap.mesh.userData.anim.wingL.rotation.z !== 0);
    assert.ok(slotCaiman.mesh.userData.anim.jawPivot.rotation.x < 0);
    assert.ok(slotSpider.mesh.userData.anim.coreSpinner.rotation.y > 0);
    arenas.enemyPools.wasp.releaseSlotIndex(slotBird.poolIdx);
    arenas.enemyPools.wasp.releaseSlotIndex(slotBirdFlap.poolIdx);
    arenas.enemyPools.piranha.releaseSlotIndex(slotCaiman.poolIdx);
    arenas.enemyPools.cayman.releaseSlotIndex(slotSpider.poolIdx);

    // Direct Level 3 Boss (Mecha-Boa): Twin Eye Beams + Snake Strike/Constrict AI
    sim.enterPhase2Boss(3);
    state.phaseInvulnTimer = 0;
    assert.equal(state.phase, 2);
    assert.equal(boaBoss.root.visible, true);
    assert.equal(jungleSceneryList.bossBackdrop.visible, true);
    verifyBoaCombatAndBeams(sim, boaBoss, kin, state);

    const photo = createPhotoController({
      state,
      kin,
      fsm: sim.fsm,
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
    const label = photo.focusPhotoSubject(false);
    assert.ok(label.includes('MECHA-BOA'));
    assert.equal(photo.getCurrentSubjectLabel(), label);
    photo.togglePhotoMode();

    // Defeating Mecha-Boa ends mission victoriously
    boaBoss.subPhase = 'B';
    boaBoss.coreHp = 10;
    state.bombs = 1;
    sim.triggerNovaBomb();
    sim.skipTransition();
    assert.equal(state.ended, true);
  }));
