import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SUN_DIR } from '../src/core/math.js';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { createSectorController } from '../src/gameplay/sector.js';
import { CORRIDOR_MAX_Z, CORRIDOR_MIN_Z } from '../src/core/worldSpecs.js';
import {
  extractVisibilityScene,
  isStrictOpaqueOccluderMaterial,
} from '../src/graphics/visibilitySceneExtractor.js';
import {
  VIS_CLASS,
  buildCameraPoseFromLookAt,
  buildCameraVolumePoses,
  buildPhotoOrbitPoses,
  chooseSampleCount,
  classifyEntity,
  computeWasteScore,
  evaluateEntityPvs,
  evaluateScenePvs,
  halton,
  isPointInCameraFrustum,
  projectToCamera,
  sampleEntitySurface,
} from '../src/core/visibilityPvs.js';

function makeBoxEntityMesh(w, h, d, x, y, z, mat) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(x, y, z);
  mesh.updateMatrixWorld(true);
  return mesh;
}

function makeRig() {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  const root = new THREE.Group();
  const sceneryList = spawnCorridorScenery(root, mats);
  const canyonSceneryList = spawnCanyonScenery(root, mats);
  const jungleSceneryList = spawnJungleScenery(root, mats);
  const bosses = {
    1: createIronBastionBoss(mats),
    2: createCanyonGoliathBoss(mats),
    3: createAmazonBoaBoss(mats),
  };
  const state = {
    level: 1,
    plateauY: 0,
    targetBiomeMix: 0,
    targetJungleMix: 0,
    biomeMix: 0,
    jungleMix: 0,
    bossApproachActive: false,
    worldSpeed: 40,
    worldScrollZ: 0,
    fsm: { activePhase: 1, current: GAME_STATE.CORRIDOR_PLAY },
  };
  const kin = {
    shipPos: new THREE.Vector3(0, 6.5, 0),
    shipPrevPos: new THREE.Vector3(0, 6.5, 0),
    shipVel: new THREE.Vector3(),
  };
  const sector = createSectorController({
    state,
    kin,
    fsm: { dispatch() {} },
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    outbox: { emit() {} },
    physicsEngine: { resolveObstacleCollision() {} },
    spawnEnemy() {},
    spawnRing() {},
    damagePlayer: Object.assign(() => {}, { setNextMeta() {} }),
  });
  return { mats, state, bosses, sector, sceneryList, canyonSceneryList, jungleSceneryList };
}

test('QMC Halton, camera pose builders, and adaptive sample count behave deterministically', () => {
  assert.equal(halton(-5, 2), 0.5);
  assert.equal(halton(0, 2), 0.5);
  assert.equal(halton(1, 2), 0.25);
  assert.equal(halton(2, 2), 0.75);
  assert.equal(halton(0, 3), 1 / 3);

  const straightDown = buildCameraPoseFromLookAt(0, 10, 0, 0, 0, 0, 24, 16 / 9);
  assert.ok(Math.abs(straightDown.fwd[1] + 1) < 1e-6);
  const degenerate = buildCameraPoseFromLookAt(0, 0, 0, 0, 0, 0, 24, 16 / 9);
  assert.deepEqual(degenerate.fwd, [0, 0, -1]);

  const corrPoses = buildCameraVolumePoses({ level: 1, regime: 'corridor', floorY: 0, count: 8 });
  assert.equal(corrPoses.length, 8);
  const bossNoReveal = buildCameraVolumePoses({
    level: 2,
    regime: 'boss',
    floorY: 0,
    count: 8,
    includeReveal: false,
  });
  assert.equal(bossNoReveal.length, 8);
  const bossWithReveal = buildCameraVolumePoses({
    level: 3,
    regime: 'boss',
    floorY: 0,
    count: 16,
    includeReveal: true,
  });
  assert.equal(bossWithReveal.length, 16);

  const photoPoses = buildPhotoOrbitPoses({ floorY: 14, targetZ: -10, count: 6 });
  assert.equal(photoPoses.length, 6);
  assert.ok(photoPoses.every((p) => p.pos[1] >= 16.0));

  assert.equal(chooseSampleCount(0), 64);
  assert.equal(chooseSampleCount(100000), 256);
});

test('surface sampling handles empty, zero-area degenerate, and valid area-weighted triangles', () => {
  const empty = sampleEntitySurface(null, 0, 0, 16);
  assert.equal(empty.count, 0);
  assert.equal(empty.totalArea, 0);

  const zeroAreaTris = {
    v0: new Float32Array([0, 0, 0]),
    v1: new Float32Array([0, 0, 0]),
    v2: new Float32Array([0, 0, 0]),
    norm: new Float32Array([0, 1, 0]),
    count: 1,
  };
  const deg = sampleEntitySurface(zeroAreaTris, 0, 1, 16);
  assert.equal(deg.count, 0);

  const validTris = {
    v0: new Float32Array([0, 0, 0, 2, 0, 0]),
    v1: new Float32Array([2, 0, 0, 2, 2, 0]),
    v2: new Float32Array([0, 2, 0, 0, 2, 0]),
    norm: new Float32Array([0, 0, 1, 0, 0, 1]),
    count: 2,
  };
  const sampled = sampleEntitySurface(validTris, 0, 2, 32);
  assert.equal(sampled.count, 32);
  assert.ok(Math.abs(sampled.totalArea - 4.0) < 1e-5);
  assert.equal(sampled.pos.length, 32 * 3);
  assert.equal(sampled.norm.length, 32 * 3);
});

test('projectToCamera and isPointInCameraFrustum reject behind-camera, FOV-out, and beyond-far points', () => {
  const cam = buildCameraPoseFromLookAt(0, 6, 15, 0, 6, -50, 20, 16 / 9, 0.5, 200);
  const inside = projectToCamera(0, 6, -20, cam);
  assert.equal(inside.inFrustum, true);
  assert.equal(isPointInCameraFrustum(0, 6, -20, cam), true);

  const behind = projectToCamera(0, 6, 25, cam);
  assert.equal(behind.inFrustum, false);
  assert.equal(isPointInCameraFrustum(0, 6, 25, cam), false);

  const outX = projectToCamera(200, 6, -10, cam);
  assert.equal(outX.inFrustum, false);
  assert.equal(isPointInCameraFrustum(200, 6, -10, cam), false);

  const outY = projectToCamera(0, 200, -10, cam);
  assert.equal(outY.inFrustum, false);
  assert.equal(isPointInCameraFrustum(0, 200, -10, cam), false);

  const beyondFar = projectToCamera(0, 6, -300, cam);
  assert.equal(beyondFar.inFrustum, false);
  assert.equal(isPointInCameraFrustum(0, 6, -300, cam), false);
});

test('computeWasteScore and classifyEntity cover all 5 visibility classes cleanly', () => {
  assert.equal(computeWasteScore(1000, 0, 0, 0), 1000);
  assert.equal(computeWasteScore(1000, 0, 0.8, 0), 600);
  assert.equal(computeWasteScore(1000, 0.5, 0.2, 0.4), 500);

  assert.equal(
    classifyEntity({ pvsPrimary: 0, pvsShadow: 0, pvsRefl: 0, pvsPhoto: 0, tris: 500 }),
    VIS_CLASS.DEAD
  );
  assert.equal(
    classifyEntity({ pvsPrimary: 0, pvsShadow: 0, pvsRefl: 0, pvsPhoto: 0.4, tris: 500 }),
    VIS_CLASS.PHOTO_ONLY
  );
  assert.equal(
    classifyEntity({ pvsPrimary: 0, pvsShadow: 0.25, pvsRefl: 0, pvsPhoto: 0, tris: 500 }),
    VIS_CLASS.SECONDARY
  );
  assert.equal(
    classifyEntity({ pvsPrimary: 0, pvsShadow: 0, pvsRefl: 0.3, pvsPhoto: 0, tris: 500 }),
    VIS_CLASS.SECONDARY
  );
  assert.equal(
    classifyEntity({ pvsPrimary: 0.01, pvsShadow: 0, pvsRefl: 0, pvsPhoto: 0, tris: 3000 }),
    VIS_CLASS.LOW_ROI
  );
  assert.equal(
    classifyEntity({ pvsPrimary: 0.5, pvsShadow: 0, pvsRefl: 0, pvsPhoto: 0, tris: 3000, meanScreenPct: 0.1 }),
    VIS_CLASS.LOW_ROI
  );
  assert.equal(
    classifyEntity({ pvsPrimary: 0.5, pvsShadow: 0, pvsRefl: 0, pvsPhoto: 0, tris: 3000, meanScreenPct: 1.5 }),
    VIS_CLASS.HERO
  );
});

test('strict occluder gate excludes alpha-cutout, parallax curtains, mist/basic/shader, and doubleSided backface-only dead traps', () => {
  const opaqueMat = new THREE.MeshStandardMaterial({ color: 0x888888 });
  const alphaCutoutMat = new THREE.MeshStandardMaterial({ alphaTest: 0.44, side: THREE.DoubleSide });
  const transparentMat = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 });
  const basicMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const shaderMat = new THREE.ShaderMaterial();

  const opaqueMesh = makeBoxEntityMesh(2, 2, 2, 0, 4, -20, opaqueMat);
  const foliageMesh = makeBoxEntityMesh(2, 2, 2, 0, 4, -24, alphaCutoutMat);
  const curtainMesh = makeBoxEntityMesh(2, 2, 2, 0, 4, -28, opaqueMat);
  curtainMesh.userData.isParallaxCurtain = true;
  const noShadowMesh = makeBoxEntityMesh(2, 2, 2, 0, 4, -32, opaqueMat);
  noShadowMesh.userData.shadowCaster = false;
  const waterMesh = makeBoxEntityMesh(2, 2, 2, 0, 4, -36, transparentMat);
  const basicMesh = makeBoxEntityMesh(2, 2, 2, 0, 4, -40, [basicMat]);
  const shaderMesh = makeBoxEntityMesh(2, 2, 2, 0, 4, -44, shaderMat);
  const degGeo = new THREE.BufferGeometry();
  const degMesh = new THREE.Mesh(degGeo, opaqueMat);

  assert.equal(isStrictOpaqueOccluderMaterial(opaqueMesh), true);
  assert.equal(isStrictOpaqueOccluderMaterial(foliageMesh), false);
  assert.equal(isStrictOpaqueOccluderMaterial(curtainMesh), false);
  assert.equal(isStrictOpaqueOccluderMaterial(noShadowMesh), false);
  assert.equal(isStrictOpaqueOccluderMaterial(waterMesh), false);
  assert.equal(isStrictOpaqueOccluderMaterial(basicMesh), false);
  assert.equal(isStrictOpaqueOccluderMaterial(shaderMesh), false);
  assert.equal(isStrictOpaqueOccluderMaterial(degMesh), false);

  // Extract non-occluder scene with InstancedMesh + negative scale + doubleSided foliage card
  const instGeo = new THREE.BoxGeometry(2, 2, 0.2);
  const instMesh = new THREE.InstancedMesh(instGeo, alphaCutoutMat, 1);
  instMesh.setMatrixAt(0, new THREE.Matrix4().makeScale(-1, 1, 1).setPosition(0, 6, -30));
  instMesh.instanceMatrix.needsUpdate = true;

  // Non-indexed quad facing away (-Z) with DoubleSide -> still visible from +Z camera
  const quadGeo = new THREE.BufferGeometry();
  quadGeo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-2, 4, -25, 2, 4, -25, 2, 8, -25, -2, 4, -25, 2, 8, -25, -2, 8, -25], 3)
  );
  const doubleSidedCard = new THREE.Mesh(quadGeo, alphaCutoutMat);

  const extracted = extractVisibilityScene([], {
    level: 3,
    regime: 'boss',
    floorY: 0,
    includeBackdrop: false,
    extraEntities: [
      { entityId: 'inst_foliage', kind: 'foliage', object3D: instMesh, isOccluder: true },
      { entityId: 'card_backface', kind: 'foliage', object3D: doubleSidedCard, isOccluder: true },
      { entityId: 'curtain', kind: 'curtain', object3D: curtainMesh, isOccluder: true },
    ],
  });
  assert.equal(extracted.stats.occluderTriangles, 0, 'Non-occluders must NEVER enter occluderBvh');
  assert.equal(extracted.stats.nonOccluderEntities, 3);

  const cam = buildCameraPoseFromLookAt(0, 6, 15, 0, 6, -40, 20, 16 / 9);
  const pvs = evaluateScenePvs(extracted, {
    camPoses: [cam],
    photoPoses: [],
    sampleCount: 32,
  });
  const cardRes = pvs.entities.find((e) => e.entityId === 'card_backface');
  assert.ok(cardRes && cardRes.pvsPrimary > 0.8, 'DoubleSided target facing away must NOT be marked DEAD');
  assert.notEqual(cardRes.classification, VIS_CLASS.DEAD);
});

test('shadow-only, reflection-only, and photo-only channels classify SECONDARY and PHOTO_ONLY accurately', () => {
  const opaqueMat = new THREE.MeshStandardMaterial({ color: 0x888888 });
  const cam = buildCameraPoseFromLookAt(0, 14, 15, 0, 2, -25, 20, 16 / 9, 0.3, 400);
  // Direct blocker wall between camera (0, 14, 15) and target at (0, 5, -22), stopping well above y=0 floor
  const blocker = makeBoxEntityMesh(12, 6, 1, 0, 11, 2, opaqueMat);
  // Target floating at y=5, z=-22: direct line to (0,14,15) passes through y~7.3 at z=2 (blocked!),
  // while shadow along -SUN_DIR lands forward/below on floor y=0 and is visible to cam!
  const sunX = SUN_DIR.x;
  const sunY = SUN_DIR.y;
  const sunZ = SUN_DIR.z;
  const targetShadow = makeBoxEntityMesh(3, 2, 3, sunX * 8, 5, -22 + sunZ * 8, opaqueMat);
  const shadowScene = extractVisibilityScene([], {
    level: 1,
    regime: 'boss',
    floorY: 0,
    includeBackdrop: false,
    extraEntities: [
      { entityId: 'wall_blocker', kind: 'wall', object3D: blocker, isOccluder: true },
      { entityId: 'shadow_caster', kind: 'pillar', object3D: targetShadow, isOccluder: true },
    ],
  });
  const shadowEnt = shadowScene.entities.find((e) => e.entityId === 'shadow_caster');
  const shadowPvs = evaluateEntityPvs(shadowEnt, shadowScene.targetTris, shadowScene.occluderBvh, {
    camPoses: [cam],
    photoPoses: [],
    floorY: 0,
    sunDir: [sunX, sunY, sunZ],
    enableReflection: false,
    sampleCount: 48,
  });
  assert.equal(shadowPvs.pvsPrimary, 0);
  assert.ok(shadowPvs.pvsShadow > 0, `Expected pvsShadow > 0, got ${shadowPvs.pvsShadow}`);
  assert.equal(shadowPvs.classification, VIS_CLASS.SECONDARY);

  // Reflection-only proof: low camera (0, 1.5, 15) looking at water plane y=0;
  // blocker at z=+3 (y=3.2..11.2) blocks 100% of direct rays (y>=4.1) to (0,9,-15),
  // while reflection bounce off y=0 (z≈+10.5) passes underneath at y<=2.94!
  const lowCam = buildCameraPoseFromLookAt(0, 1.5, 15, 0, 0.5, -15, 20, 16 / 9, 0.3, 400);
  const ceilingBlocker = makeBoxEntityMesh(20, 8, 1, 0, 7.2, 3, opaqueMat);
  const reflTarget = makeBoxEntityMesh(4, 2, 2, 0, 9, -15, opaqueMat);
  const reflScene = extractVisibilityScene([], {
    level: 1,
    regime: 'boss',
    floorY: 0,
    includeBackdrop: false,
    extraEntities: [
      { entityId: 'ceil_wall', kind: 'wall', object3D: ceilingBlocker, isOccluder: true },
      { entityId: 'refl_target', kind: 'pillar', object3D: reflTarget, isOccluder: true },
    ],
  });
  const reflEnt = reflScene.entities.find((e) => e.entityId === 'refl_target');
  const reflPvs = evaluateEntityPvs(reflEnt, reflScene.targetTris, reflScene.occluderBvh, {
    camPoses: [lowCam],
    photoPoses: [],
    floorY: 0,
    sunDir: [0, 0, 1], // disable sun channel
    enableReflection: true,
    sampleCount: 48,
  });
  assert.equal(reflPvs.pvsPrimary, 0);
  assert.equal(reflPvs.pvsShadow, 0);
  assert.ok(reflPvs.pvsRefl > 0, `Expected pvsRefl > 0, got ${reflPvs.pvsRefl}`);
  assert.equal(reflPvs.classification, VIS_CLASS.SECONDARY);

  // Photo-only proof: camera behind completely enclosed wall sees 0%, photo orbit sees target from side/behind
  const frontWall = makeBoxEntityMesh(60, 40, 2, 0, 10, -5, opaqueMat);
  const hiddenTarget = makeBoxEntityMesh(4, 4, 4, 0, 5, -25, opaqueMat);
  const photoScene = extractVisibilityScene([], {
    level: 1,
    regime: 'boss',
    floorY: 0,
    includeBackdrop: false,
    extraEntities: [
      { entityId: 'front_wall', kind: 'wall', object3D: frontWall, isOccluder: true },
      { entityId: 'photo_target', kind: 'pillar', object3D: hiddenTarget, isOccluder: true },
    ],
  });
  const photoEnt = photoScene.entities.find((e) => e.entityId === 'photo_target');
  const photoCam = buildCameraPoseFromLookAt(0, 8, -60, 0, 5, -25, 20, 16 / 9, 0.3, 400);
  const photoPvs = evaluateEntityPvs(photoEnt, photoScene.targetTris, photoScene.occluderBvh, {
    camPoses: [lowCam],
    photoPoses: [photoCam],
    floorY: 0,
    sunDir: [0, 0, 1],
    enableReflection: false,
    sampleCount: 32,
  });
  assert.equal(photoPvs.pvsPrimary, 0);
  assert.ok(photoPvs.pvsPhoto > 0);
  assert.equal(photoPvs.classification, VIS_CLASS.PHOTO_ONLY);
});

test('Boss S3 regression guard: entity behind bossBackdrop at z=-165 is detected as DEAD', () => {
  const { state, sector, jungleSceneryList } = makeRig();
  sector.resetAllCorridorScenery();
  sector.applyBiomeTargets(3, true);
  state.plateauY = 0;
  state.fsm.activePhase = 2;
  state.fsm.current = GAME_STATE.BOSS_COMBAT;
  sector.syncSceneryVisibility();
  sector.cullBossArenaScenery();
  assert.ok(jungleSceneryList.bossBackdrop);
  jungleSceneryList.bossBackdrop.visible = true;

  const syntheticBehindBackdrop = makeBoxEntityMesh(
    4,
    4,
    4,
    0,
    4,
    -165,
    new THREE.MeshStandardMaterial({ color: 0xaa3333 })
  );
  const extracted = extractVisibilityScene(jungleSceneryList, {
    level: 3,
    regime: 'boss',
    floorY: 0,
    visibleOnly: true,
    includeBackdrop: true,
    extraEntities: [
      {
        entityId: 'S3:boss:synthetic_dead_probe',
        kind: 'synthetic_probe',
        object3D: syntheticBehindBackdrop,
        isOccluder: true,
      },
    ],
    includeGhostWraps: false,
  });
  const pvs = evaluateScenePvs(extracted, { level: 3, regime: 'boss', floorY: 0 });
  const probe = pvs.entities.find((e) => e.entityId === 'S3:boss:synthetic_dead_probe');
  assert.ok(probe, 'Synthetic dead probe must be present in extracted S3 Boss entities');
  assert.equal(probe.pvsPrimary, 0);
  assert.equal(probe.pvsShadow, 0);
  assert.equal(probe.pvsRefl, 0);
  assert.equal(probe.classification, VIS_CLASS.DEAD);
  assert.equal(probe.wasteScore, probe.tris);
});

test('Lot 1 culling verification: Boss S3 culls dead band z < -140 (direct + anchored) and achieves 0 DEAD entities', () => {
  const { state, bosses, sector, jungleSceneryList } = makeRig();
  sector.resetAllCorridorScenery();
  sector.applyBiomeTargets(3, true);
  state.plateauY = 0;
  state.fsm.activePhase = 2;
  state.fsm.current = GAME_STATE.BOSS_COMBAT;
  sector.syncSceneryVisibility();
  sector.cullBossArenaObstaclesOnly();
  const leakedAnchored = jungleSceneryList.filter((s) => s.mesh.visible && s.currPos.z < -140);
  assert.equal(
    leakedAnchored.length,
    0,
    `Visible S3 slots leaked behind bossBackdrop in anchored approach (z < -140): ${leakedAnchored.map((s) => `${s.kind}@${s.currPos.z}`)}`
  );

  sector.syncSceneryVisibility();
  sector.cullBossArenaScenery();
  if (jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = true;
  bosses[3].root.visible = true;

  const leakedBehindBackdrop = jungleSceneryList.filter((s) => s.mesh.visible && s.currPos.z < -140);
  assert.equal(
    leakedBehindBackdrop.length,
    0,
    `Visible S3 slots leaked behind bossBackdrop (z < -140): ${leakedBehindBackdrop.map((s) => `${s.kind}@${s.currPos.z}`)}`
  );

  const extracted = extractVisibilityScene(jungleSceneryList, {
    level: 3,
    regime: 'boss',
    floorY: 0,
    visibleOnly: true,
    includeBackdrop: true,
    includeBoss: bosses[3],
    includeGhostWraps: false,
  });
  const pvs = evaluateScenePvs(extracted, { level: 3, regime: 'boss', floorY: 0 });
  assert.equal(
    pvs.summary.deadEntities,
    0,
    `Expected 0 DEAD entities on S3 Boss after Lot 1 culling, got: ${JSON.stringify(
      pvs.entities.filter((e) => e.classification === VIS_CLASS.DEAD).map((e) => e.entityId)
    )}`
  );
});

test('CI Lock 6/6 regimes: S1-S3 Corridor & Boss achieve 0 DEAD entities and cover ghost wraps', () => {
  const { state, bosses, sector, sceneryList, canyonSceneryList, jungleSceneryList } = makeRig();
  const t0 = performance.now();
  const lists = { 1: sceneryList, 2: canyonSceneryList, 3: jungleSceneryList };
  const mat = new THREE.MeshStandardMaterial({ color: 0x777777 });
  const nearMin = makeBoxEntityMesh(2, 2, 2, 12, 4, CORRIDOR_MIN_Z + 5, mat);
  const nearMax = makeBoxEntityMesh(2, 2, 2, -12, 4, CORRIDOR_MAX_Z - 5, mat);

  for (const lvl of [1, 2, 3]) {
    const floorY = lvl === 3 ? 14 : 0;
    sector.resetAllCorridorScenery();
    sector.applyBiomeTargets(lvl, true);
    if (lvl === 3) sector.resetJungleCorridor(14.0);
    else state.plateauY = 0;
    state.fsm.activePhase = 1;
    state.fsm.current = GAME_STATE.CORRIDOR_PLAY;
    sector.syncSceneryVisibility();

    const corrExt = extractVisibilityScene(lists[lvl], {
      level: lvl,
      regime: 'corridor',
      floorY,
      visibleOnly: false,
      includeBackdrop: false,
      includeGhostWraps: true,
      extraEntities:
        lvl === 1
          ? [
              { entityId: 'ghost_min', kind: 'extra', object3D: nearMin, isOccluder: true },
              { entityId: 'ghost_max', kind: 'extra', object3D: nearMax, isOccluder: true },
            ]
          : [],
    });
    const corrRes = evaluateScenePvs(corrExt, {
      level: lvl,
      regime: 'corridor',
      floorY,
      sampleCount: lvl === 1 ? null : 48,
    });
    assert.ok(corrRes.summary.totalEntities > 0);
    assert.equal(
      corrRes.summary.deadEntities,
      0,
      `CI Lock failed: S${lvl} corridor has DEAD entities: ${JSON.stringify(
        corrRes.entities.filter((e) => e.classification === VIS_CLASS.DEAD).map((e) => e.entityId)
      )}`
    );

    sector.resetAllCorridorScenery();
    sector.applyBiomeTargets(lvl, true);
    state.plateauY = 0;
    state.fsm.activePhase = 2;
    state.fsm.current = GAME_STATE.BOSS_COMBAT;
    sector.syncSceneryVisibility();
    sector.cullBossArenaScenery();
    if (lvl === 3 && jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = true;
    bosses[lvl].root.visible = true;
    const bossExt = extractVisibilityScene(lists[lvl], {
      level: lvl,
      regime: 'boss',
      floorY: 0,
      visibleOnly: true,
      includeBackdrop: lvl === 3,
      includeBoss: bosses[lvl],
      includeGhostWraps: false,
    });
    const bossRes = evaluateScenePvs(bossExt, { level: lvl, regime: 'boss', floorY: 0 });
    assert.ok(bossRes.summary.totalEntities > 0);
    assert.equal(
      bossRes.summary.deadEntities,
      0,
      `CI Lock failed: S${lvl} boss has DEAD entities: ${JSON.stringify(
        bossRes.entities.filter((e) => e.classification === VIS_CLASS.DEAD).map((e) => e.entityId)
      )}`
    );
  }

  const elapsed = performance.now() - t0;
  // Uninstrumented standalone run is ~2s; allow wide headroom under V8 coverage + parallel CI workers.
  assert.ok(
    elapsed < 45000,
    `Expected S1-S3 6-regime PVS lock < 45000ms under coverage/CI, took ${elapsed.toFixed(1)}ms`
  );
});
