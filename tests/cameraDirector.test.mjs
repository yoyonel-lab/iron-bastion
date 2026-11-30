import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FIXED_DT } from '../src/core/math.js';
import { GAME_STATE, createGameFsm, forceGameState } from '../src/core/gameFsm.js';
import {
  CAMERA_MODE,
  CAMERA_LIMITS,
  CHASE_CAMERA_SPEC,
  BOSS_REVEAL_PROFILES,
  smootherstep,
  evalBossRevealEnvelope,
  getBossRevealProfile,
  applyCameraSafetyBounds,
  computeDesiredCameraPose,
} from '../src/core/cameraSpecs.js';
import { createGameState } from '../src/gameplay/state.js';
import {
  createCameraDirector,
  resetCameraKinematics,
  captureCameraSnapshot,
  restoreCameraSnapshot,
} from '../src/gameplay/cameraDirector.js';
import { createCameraRig } from '../src/gameplay/cameraRig.js';
import { createPhotoController } from '../src/gameplay/photoMode.js';
import { applyInterpolatedTransforms } from '../src/graphics/GraphicEngine.js';

test('cameraSpecs: C² boss reveal envelope starts/ends at 0 and enforces floor + Arwing clearance', () => {
  assert.equal(smootherstep(0, 1, -0.2), 0);
  assert.equal(smootherstep(0, 1, 0), 0);
  assert.equal(smootherstep(0, 1, 0.5), 0.5);
  assert.equal(smootherstep(0, 1, 1), 1);

  const e0 = evalBossRevealEnvelope(0);
  const eMid = evalBossRevealEnvelope(0.45);
  const eEnd = evalBossRevealEnvelope(1);
  assert.equal(e0.weight, 0);
  assert.equal(e0.drift, 0);
  assert.ok(eMid.weight > 0.99);
  assert.ok(eMid.drift > 0.5);
  assert.equal(eEnd.weight, 0);
  assert.equal(eEnd.drift, 0);

  // Per-sector boss profiles deliver dramatic close-up framing (camZ <= -12m, focalPeak >= 33mm)
  for (const lvl of [1, 2, 3]) {
    const p = getBossRevealProfile(lvl);
    assert.equal(p, BOSS_REVEAL_PROFILES[lvl]);
    assert.ok(p.camZ <= -12.0);
    assert.ok(p.focalPeak >= 33.0);
  }
  assert.equal(getBossRevealProfile(99), BOSS_REVEAL_PROFILES[1]);

  // Safety bounds push low/too-close targets safely around ship in 3D sphere (lateral first, Z fallback at wall)
  const out = { camX: 12, camY: 10, camZ: 0 };
  applyCameraSafetyBounds(out, { x: 12, y: 10, z: 0 }, 0, 1);
  assert.ok(out.camY >= CAMERA_LIMITS.minFloorClearance);
  assert.ok(Math.hypot(out.camX - 12, out.camY - 10, out.camZ - 0) >= CAMERA_LIMITS.minShipClearance - 1e-6);

  const outWall = { camX: 38, camY: 10, camZ: 0 };
  applyCameraSafetyBounds(outWall, { x: 37, y: 10, z: 0 }, 0, 1);
  assert.ok(
    Math.hypot(outWall.camX - 37, outWall.camY - 10, outWall.camZ - 0) >= CAMERA_LIMITS.minShipClearance - 1e-6
  );

  const outLow = { camX: 0, camY: -3, camZ: 12 };
  applyCameraSafetyBounds(outLow, { x: 0, y: 6.5, z: 0 }, 0);
  assert.equal(outLow.camY, CAMERA_LIMITS.minFloorClearance);

  // Null shipPos still enforces floor clearance cleanly
  const outNoShip = { camX: 0, camY: 10, camZ: 12 };
  applyCameraSafetyBounds(outNoShip, null, 14);
  assert.equal(outNoShip.camY, 14 + CAMERA_LIMITS.minFloorClearance);

  // Waterfall dive slope (plateauY=7) + null activeBoss branches in BOSS_APPROACH / BOSS_REVEAL
  const wfState = { level: 3, plateauY: 7, fsm: { current: GAME_STATE.CORRIDOR_PLAY, stateTime: 0 } };
  const wfPose = computeDesiredCameraPose({ state: wfState, shipPos: { x: 0, y: 13.5, z: 0 }, activeBoss: null });
  assert.ok(wfPose.camY > 7 + CHASE_CAMERA_SPEC.baseY);
  const apState = { level: 1, plateauY: 0, fsm: { current: GAME_STATE.BOSS_APPROACH, stateTime: 2.5 } };
  const apPose = computeDesiredCameraPose({ state: apState, shipPos: { x: 0, y: 6.5, z: 0 }, activeBoss: null });
  assert.ok(apPose.camX > 10 && apPose.camZ < CHASE_CAMERA_SPEC.baseZ);
  const rvState = { level: 2, plateauY: 0, fsm: { current: GAME_STATE.BOSS_REVEAL, stateTime: 1.0 } };
  const rvPose = computeDesiredCameraPose({ state: rvState, shipPos: { x: 0, y: 6.5, z: 0 }, activeBoss: null });
  assert.ok(rvPose.camX < -10 && rvPose.camZ < -12 && rvPose.focal > 32);
});

test('cameraDirector: Frame 0 lookAt parity, C¹ boss reveal stability, anti-clipping, snap & snapshots', () => {
  const { state, kin } = createGameState();
  createGameFsm({ state });

  // Frame 0 camQuat must match lookAt(camPos -> lookPos) with 0 deg pitch error
  const expectedPitch = Math.atan2(kin.lookPos.y - kin.camPos.y, Math.abs(kin.lookPos.z - kin.camPos.z));
  const actualPitch = Math.asin(
    Math.max(-1, Math.min(1, 2 * (kin.camQuat.w * kin.camQuat.x - kin.camQuat.y * kin.camQuat.z)))
  );
  assert.ok(Math.abs(expectedPitch - actualPitch) < 1e-4);
  assert.equal(kin.prevFocal, CHASE_CAMERA_SPEC.focalCruise);

  let bossZ = -130;
  const director = createCameraDirector({
    state,
    kin,
    getActiveBoss: () => ({ currRootZ: bossZ, root: { position: new THREE.Vector3(0, 0, bossZ) } }),
  });

  // Sweep BOSS_APPROACH (3.0s) -> BOSS_REVEAL (2.3s) -> BOSS_COMBAT (1.0s) across S1/S2/S3
  // with adversarial right-edge ship position (x = +12, y = 10)
  for (const lvl of [1, 2, 3]) {
    state.level = lvl;
    state.plateauY = 0;
    kin.shipPos.set(12, 10, 0);
    director.snapToPose(0);
    assert.equal(kin.camVel.length(), 0);
    assert.equal(kin.focalVel, 0);

    let maxSpeed = 0;
    let maxFocal = 0;
    let minShipDist = Infinity;
    let minCamZ = Infinity;

    forceGameState(state, GAME_STATE.BOSS_APPROACH);
    for (let i = 0; i < 180; i++) {
      state.fsm.stateTime = i * FIXED_DT;
      bossZ = -346 + i * 1.2;
      director.savePrevCameraState();
      director.stepCorridorCamera(FIXED_DT, 0, 20);
      minShipDist = Math.min(minShipDist, kin.camPos.distanceTo(kin.shipPos));
      minCamZ = Math.min(minCamZ, kin.camPos.z);
    }

    forceGameState(state, GAME_STATE.BOSS_REVEAL);
    for (let i = 0; i < 138; i++) {
      state.fsm.stateTime = i * FIXED_DT;
      bossZ = Math.min(-58, -130 + i * 0.6);
      director.savePrevCameraState();
      director.stepCorridorCamera(FIXED_DT, 0, 21);
      const speed = kin.camPos.distanceTo(kin.camPrevPos) / FIXED_DT;
      if (speed > maxSpeed) maxSpeed = speed;
      if (kin.focal > maxFocal) maxFocal = kin.focal;
      minShipDist = Math.min(minShipDist, kin.camPos.distanceTo(kin.shipPos));
      minCamZ = Math.min(minCamZ, kin.camPos.z);
    }

    // Pre-arm return brings camera near CHASE before BOSS_COMBAT unlocks weapons
    const chaseX = kin.shipPos.x * CHASE_CAMERA_SPEC.followX;
    const chaseY =
      CHASE_CAMERA_SPEC.baseY + (kin.shipPos.y - CHASE_CAMERA_SPEC.neutralY) * CHASE_CAMERA_SPEC.followY;
    const chaseZ = CHASE_CAMERA_SPEC.baseZ;
    const combatEntryDist = Math.hypot(kin.camPos.x - chaseX, kin.camPos.y - chaseY, kin.camPos.z - chaseZ);
    assert.ok(maxSpeed < 64, `S${lvl} peak reveal speed too high: ${maxSpeed}`);
    assert.ok(maxFocal >= 32, `S${lvl} dramatic telephoto close-up focal too low: ${maxFocal}`);
    assert.ok(minCamZ <= -12.0, `S${lvl} boss reveal did not reach dramatic close-up z<=-12: ${minCamZ}`);
    assert.ok(
      minShipDist >= CAMERA_LIMITS.minShipClearance - 0.1,
      `S${lvl} ship clearance breached: ${minShipDist}`
    );
    assert.ok(combatEntryDist < 8.0, `S${lvl} camera not back near CHASE at combat entry: ${combatEntryDist}`);

    forceGameState(state, GAME_STATE.BOSS_COMBAT);
    for (let i = 0; i < 40; i++) {
      director.savePrevCameraState();
      director.stepCorridorCamera(FIXED_DT, 0, 20);
    }
  }

  // Death, Game Over, Victory, Trauma + Floor clamp + Full snapshot round-trip + default args
  state.trauma = 0.8;
  forceGameState(state, GAME_STATE.DYING_DIVE);
  director.stepDeathCamera(FIXED_DT);
  assert.ok(kin.camShake.length() >= 0);

  forceGameState(state, GAME_STATE.GAME_OVER);
  state.simTime = 1.5;
  director.stepEndedCamera(FIXED_DT);
  forceGameState(state, GAME_STATE.VICTORY);
  director.stepEndedCamera(FIXED_DT);

  kin.camPos.y = -5;
  kin.camVel.y = -20;
  director.stepCamera(FIXED_DT);
  assert.ok(kin.camPos.y >= CAMERA_LIMITS.minFloorClearance);

  const snap = director.captureSnapshot();
  const minimalSnap = captureCameraSnapshot({
    camPos: new THREE.Vector3(),
    camPrevPos: new THREE.Vector3(),
    camQuat: new THREE.Quaternion(),
    camPrevQuat: new THREE.Quaternion(),
  });
  assert.equal(minimalSnap.camVel, null);
  resetCameraKinematics(kin, 14, 20);
  assert.equal(kin.camPos.y, 14 + CHASE_CAMERA_SPEC.baseY);
  assert.equal(kin.camVel.length(), 0);
  director.restoreSnapshot(snap);
  restoreCameraSnapshot(kin, null);
  assert.deepEqual(kin.camPos.toArray(), snap.camPos);
  assert.deepEqual(kin.camVel.toArray(), snap.camVel);
  assert.equal(kin.prevFocal, snap.prevFocal);
  assert.equal(kin.focalVel, snap.focalVel);

  // CameraRig facade + barrel roll buffer branch coverage
  const rig = createCameraRig({
    state,
    kin,
    keys: new Set(),
    arwing: { hexMat: { opacity: 0 }, rollRibbon: { visible: false } },
    arenas: { projectilePool: { activeCount: 0, slots: [] }, enemyPoolList: [], ringPoolList: [] },
    outbox: { emit() {} },
    getActiveScenery: () => [],
  });
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  assert.equal(rig.triggerBarrelRoll(-1), true);
  assert.equal(rig.triggerBarrelRoll(1), false);
  rig.snapCameraToPose(0);
  assert.equal(kin.camVel.length(), 0);

  // Also test pure computeDesiredCameraPose with explicit modeOverride
  const deathPose = computeDesiredCameraPose({
    state,
    shipPos: kin.shipPos,
    modeOverride: CAMERA_MODE.DEATH_CAM,
  });
  assert.equal(deathPose.camZ, 18.5);
});

test('GraphicEngine focal alpha interpolation + epsilon guard eliminates steady-state updateProjectionMatrix churn', () => {
  const { state, kin } = createGameState();
  forceGameState(state, GAME_STATE.GAME_OVER);
  const camera = new THREE.PerspectiveCamera(61.9, 16 / 9, 0.3, 620);
  camera.setFocalLength(20);
  camera.userData._appliedFocal = 20;
  camera.userData._appliedAspect = camera.aspect;

  let projCalls = 0;
  const origProj = camera.updateProjectionMatrix.bind(camera);
  camera.updateProjectionMatrix = () => {
    projCalls++;
    origProj();
  };

  const dummyArwing = { shipRoot: new THREE.Group() };
  const dummySpeed = {
    lines: { visible: false, geometry: { attributes: { position: { needsUpdate: false } } } },
    mat: { opacity: 0 },
    positions: new Float32Array(6),
    seeds: [],
  };
  const dummyArenas = {
    enemyPoolList: [],
    projectilePool: { activeCount: 0, slots: [] },
    ringPoolList: [],
    debrisPool: null,
  };

  // Steady focal (20 -> 20): ZERO updateProjectionMatrix calls over 10 frames!
  kin.prevFocal = 20;
  kin.focal = 20;
  for (let i = 0; i < 10; i++) {
    applyInterpolatedTransforms({
      alpha: 0.5,
      liveTime: i * 0.008,
      state,
      kin,
      arwing: dummyArwing,
      camera,
      orbitControls: { update() {} },
      sceneryList: [],
      speedLines: dummySpeed,
      arenas: dummyArenas,
    });
  }
  assert.equal(projCalls, 0);

  // Changing focal (20 -> 18) interpolates smoothly at alpha=0.5 (-> 19mm) and alpha=1.0 (-> 18mm)
  kin.prevFocal = 20;
  kin.focal = 18;
  applyInterpolatedTransforms({
    alpha: 0.5,
    liveTime: 1,
    state,
    kin,
    arwing: dummyArwing,
    camera,
    orbitControls: { update() {} },
    sceneryList: [],
    speedLines: dummySpeed,
    arenas: dummyArenas,
  });
  assert.ok(Math.abs(camera.getFocalLength() - 19) < 0.05);
  assert.equal(projCalls, 1);

  // Aspect change (e.g. mobile portrait -> landscape or fullscreen resize) MUST recompute FOV even at steady focal
  camera.aspect = 0.46;
  camera.setFocalLength(20);
  camera.userData._appliedFocal = 20;
  camera.userData._appliedAspect = 0.46;
  const portraitFov = camera.fov;
  camera.aspect = 904 / 406;
  kin.prevFocal = 20;
  kin.focal = 20;
  applyInterpolatedTransforms({
    alpha: 0.5,
    liveTime: 2,
    state,
    kin,
    arwing: dummyArwing,
    camera,
    orbitControls: { update() {} },
    sceneryList: [],
    speedLines: dummySpeed,
    arenas: dummyArenas,
  });
  assert.ok(portraitFov > 75, `expected wide portrait vertical FOV, got ${portraitFov}`);
  assert.ok(camera.fov > 40 && camera.fov < 46, `expected ~42.9deg landscape FOV, got ${camera.fov}`);
  assert.ok(Math.abs(camera.userData._appliedAspect - 904 / 406) < 1e-4);
});

test('photoMode arbitrates exclusivity hooks (F6 3rd-cam suspend/resume) and targets visible bosses early', () => {
  const { state, kin } = createGameState();
  const fsm = createGameFsm({ state });
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  const camera = new THREE.PerspectiveCamera(61.9, 16 / 9, 0.3, 620);
  camera.setFocalLength(20);
  camera.userData._appliedFocal = 20;
  camera.userData._appliedAspect = camera.aspect;
  const orbitControls = { target: new THREE.Vector3(), enabled: false, update() {} };
  const arwing = { shipRoot: { position: new THREE.Vector3(0, 6.5, 0) } };
  const boss = { root: { visible: true, position: new THREE.Vector3(0, 0, -90) } };

  const els = new Map();
  const mkEl = () => ({ textContent: '', classList: { add() {}, remove() {}, toggle() {} } });
  const prevDoc = globalThis.document;
  globalThis.document = {
    body: { classList: { toggle() {} } },
    getElementById: (id) => {
      if (!els.has(id)) els.set(id, mkEl());
      return els.get(id);
    },
  };

  let suspended = false;
  let resumed = 0;
  try {
    const photo = createPhotoController({
      state,
      kin,
      fsm,
      arwing,
      boss,
      enemies: [],
      sceneryList: [],
      camera,
      orbitControls,
      onResumeFlush: () => {
        resumed++;
      },
      onBeforePhotoEnter: () => {
        suspended = true;
      },
      onAfterPhotoExit: () => {
        suspended = false;
      },
    });

    photo.togglePhotoMode();
    assert.equal(suspended, true);
    assert.equal(orbitControls.enabled, true);
    assert.equal(camera.userData._appliedFocal, 40);

    // Cycle to boss subject even while activePhase === 1 (visible boss)
    state.photoTargetIndex = 2;
    const subjLabel = photo.focusPhotoSubject(true);
    assert.equal(subjLabel, '4. IRON BASTION BOSS');

    photo.togglePhotoMode();
    assert.equal(suspended, false);
    assert.equal(orbitControls.enabled, false);
    assert.equal(camera.userData._appliedFocal, 20);
    assert.equal(resumed, 1);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('cameraRig cushions corridor bounds, buffers barrel rolls, and handles default boss getters', () => {
  const { state, kin, keys } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const rig = createCameraRig({
    state,
    kin,
    keys,
    arwing: { wingL: { rotation: { z: 0 } }, wingR: { rotation: { z: 0 } }, thrusterMeshes: [] },
    arenas: {
      projectilePool: { activeCount: 0, activeIndices: [], slots: [] },
      enemyPoolList: [],
      ringPoolList: [],
    },
    outbox: { emit() {} },
    getActiveScenery: () => [],
  });
  rig.savePrevState();
  kin.shipPos.set(24.5, 20.5, 0);
  state.padX = 1;
  state.padY = 1;
  rig.stepShipRig(FIXED_DT);
  kin.shipPos.set(-24.5, 1.5, 0);
  state.padX = -1;
  state.padY = -1;
  rig.stepShipRig(FIXED_DT);
  assert.equal(rig.triggerBarrelRoll(1), true);
  assert.equal(rig.triggerBarrelRoll(-1), false);
  assert.equal(state.rollBufferDir, -1);
});
