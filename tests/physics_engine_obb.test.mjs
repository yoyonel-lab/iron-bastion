import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  createAABox,
  createOOBBox,
  createShipObb,
  updateOOBBoxFromQuat,
  updateShipObbFromQuats,
  computeOobAabbExtents,
  obbIntersectsAabb,
  obbIntersectsObb,
  aabbIntersectsAabb,
  obbIntersectsSphere,
  obbIntersectsSegment,
  segmentIntersectsSphere,
  forEachObstacleHitbox,
} from '../src/physics/geometry.js';
import { SHIP_HITBOX_PARTS } from '../src/physics/entityHitboxes.js';
import {
  CORRIDOR_MAX_REACH_Y,
  isObstacleReachable,
  isObstacleBoxReachable,
} from '../src/physics/sceneryHitboxSpecs.js';
import { createPhysicsEngine } from '../src/physics/PhysicsEngine.js';
import { createGameState } from '../src/gameplay/state.js';

test('obbIntersectsAabb eliminates near-parallel SAT cross-axis phantom inflation', () => {
  const obb = createShipObb();
  // Near-axis-aligned angles where lenSq of cross product is ~1e-10..1e-6
  for (const angle of [0, 1e-6, 1e-5, 1e-4, 1e-3]) {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(angle, angle * 0.5, angle * 0.25));
    updateOOBBoxFromQuat(obb, new THREE.Vector3(0, 0, 0), q, 0, 0, 0);
    // Box placed 0.02u outside Z face -> MUST NOT intersect
    const zGap = obb.half[2] + 1.0 + 0.02;
    assert.equal(
      obbIntersectsAabb(obb, 0, 0, zGap, 1.0, 1.0, 1.0),
      false,
      `near-axis angle=${angle} must not falsely inflate Z hitbox`
    );
    // Box placed 0.02u outside X face -> MUST NOT intersect
    const xGap = obb.half[0] + 1.0 + 0.02;
    assert.equal(
      obbIntersectsAabb(obb, xGap, 0, 0, 1.0, 1.0, 1.0),
      false,
      `near-axis angle=${angle} must not falsely inflate X hitbox`
    );
  }
});

test('obbIntersectsAabb computes exact normalized MTV pushing OBB cleanly out of overlap', () => {
  const obb = createOOBBox(2.0, 1.0, 1.0);
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.35);
  updateOOBBoxFromQuat(obb, new THREE.Vector3(2.2, 0.4, 0), q);
  const mtv = { bestScore: Infinity, minPen: 0, pen: 0, nx: 0, ny: 0, nz: 0, isEdge: false };

  assert.equal(obbIntersectsAabb(obb, 4.0, 0.4, 0, 1.0, 1.0, 1.0, mtv), true);
  assert.ok(mtv.pen > 0);
  const normLen = Math.hypot(mtv.nx, mtv.ny, mtv.nz);
  assert.ok(Math.abs(normLen - 1) < 1e-5, 'MTV normal must be unit length');

  // Applying MTV + tiny skin separates OBB cleanly
  obb.center.x += mtv.nx * (mtv.pen + 1e-3);
  obb.center.y += mtv.ny * (mtv.pen + 1e-3);
  obb.center.z += mtv.nz * (mtv.pen + 1e-3);
  assert.equal(obbIntersectsAabb(obb, 4.0, 0.4, 0, 1.0, 1.0, 1.0), false);
});

test('obbIntersectsObb, aabbIntersectsAabb, sphere, segment, and extents work uniformly', () => {
  const a = createOOBBox(2, 1, 1);
  const b = createOOBBox(1, 2, 1);
  updateOOBBoxFromQuat(
    a,
    new THREE.Vector3(0, 0, 0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0.4, 0.1))
  );
  updateOOBBoxFromQuat(
    b,
    new THREE.Vector3(1.8, 0.2, 0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.3, 0.2, 0.5))
  );

  const mtv = {};
  assert.equal(obbIntersectsObb(a, b, mtv), true);
  assert.ok(mtv.pen > 0);
  a.center.x += mtv.nx * (mtv.pen + 1e-3);
  a.center.y += mtv.ny * (mtv.pen + 1e-3);
  a.center.z += mtv.nz * (mtv.pen + 1e-3);
  assert.equal(obbIntersectsObb(a, b), false);

  const ext = [0, 0, 0];
  computeOobAabbExtents(a, ext);
  assert.ok(ext[0] >= 2 && ext[1] >= 1 && ext[2] >= 1);

  const boxA = createAABox(0, 0, 0, 1, 1, 1);
  const boxB = createAABox(1.5, 0, 0, 1, 1, 1);
  const boxC = createAABox(0, 1.6, 0, 1, 1, 1);
  const boxD = createAABox(0, 0, 1.7, 1, 1, 1);
  const boxFar = createAABox(5, 0, 0, 1, 1, 1);
  assert.equal(aabbIntersectsAabb(boxA, boxFar), false);
  assert.equal(aabbIntersectsAabb(boxA, boxB, mtv), true);
  assert.equal(mtv.nx, -1);
  assert.equal(aabbIntersectsAabb(boxA, boxC, mtv), true);
  assert.equal(mtv.ny, -1);
  assert.equal(aabbIntersectsAabb(boxA, boxD, mtv), true);
  assert.equal(mtv.nz, -1);

  const obbS = createOOBBox(2, 1, 1);
  updateOOBBoxFromQuat(obbS, new THREE.Vector3(0, 0, 0), null);
  assert.equal(obbIntersectsSphere(obbS, 2.5, 0, 0, 0.6), true);
  assert.equal(obbIntersectsSphere(obbS, 2.8, 0, 0, 0.6), false);

  // Fast bolt swept segment crossing OBB without tunneling
  assert.equal(obbIntersectsSegment(obbS, 0, 0, -10, 0, 0, 10, 0.2), true);
  assert.equal(obbIntersectsSegment(obbS, 5, 0, -10, 5, 0, 10, 0.2), false);
  assert.equal(obbIntersectsSegment(obbS, 0, 5, 0, 0, 5, 0, 0.2), false);

  const shipObb = createShipObb();
  const qAtt = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, 0.2, 0));
  const qRoll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.5);
  updateShipObbFromQuats(shipObb, new THREE.Vector3(0, 5, 0), null, null);
  updateShipObbFromQuats(shipObb, new THREE.Vector3(0, 5, 0), qAtt, null);
  updateShipObbFromQuats(shipObb, new THREE.Vector3(0, 5, 0), null, qRoll);
  assert.ok(Math.abs(shipObb.quat.length() - 1) < 1e-6);

  assert.equal(segmentIntersectsSphere(0, 0, -5, 0, 0, 5, 0, 0, 0, 0.5), true);
  assert.equal(segmentIntersectsSphere(0, 0, -5, 0, 0, -5, 0, 0, 0, 0.5), false);
});

test('PhysicsEngine resolves obstacle collisions via MTV without multi-tick sticking or floor tunneling', () => {
  const { state, kin } = createGameState();
  const phys = createPhysicsEngine({ state, kin });

  const rig = {
    kind: 'oilrig',
    prevPos: new THREE.Vector3(0, 0, -9.9),
    currPos: new THREE.Vector3(0, 0, -9.9),
    mesh: {
      scale: new THREE.Vector3(1.32, 1.32, 1.32),
      userData: { deckY: 16.104, legSpanX: 13.86, legSpanZ: 9.9 },
    },
  };

  // Wingtip overlap on right front oilrig upper shaft (y = 6.0)
  kin.shipPos.set(11.0, 6.0, 0);
  kin.shipPrevPos.copy(kin.shipPos);
  let hits = 0;
  assert.equal(
    phys.resolveObstacleCollision(rig, () => hits++),
    true
  );
  assert.equal(hits, 1);
  assert.ok(kin.shipVel.x <= -26, 'expected leftward rebound velocity');
  assert.ok(kin.shipPos.x < 11.0, 'expected MTV separation pushing ship leftward outside leg shaft');

  // Second tick at separated position must NOT re-collide
  kin.shipPrevPos.copy(kin.shipPos);
  assert.equal(
    phys.resolveObstacleCollision(rig, () => hits++),
    false
  );
  assert.equal(hits, 1);

  // Head-on Z impact against bridge deck pushes cleanly vertically (not through ground)
  const bridge = {
    kind: 'bridge',
    prevPos: new THREE.Vector3(0, 0, -6.0),
    currPos: new THREE.Vector3(0, 0, -1.0),
    mesh: {
      scale: new THREE.Vector3(1, 1, 1),
      userData: { deckY: 14.5, deckHalfZ: 3.6, pierSpanX: 17.5 },
    },
  };
  kin.shipPos.set(0, 15.8, 0);
  kin.shipPrevPos.copy(kin.shipPos);
  kin.shipVel.set(0, 0, 0);
  assert.equal(
    phys.resolveObstacleCollision(bridge, () => hits++),
    true
  );
  assert.ok(kin.shipPos.y > 16.0 && kin.shipVel.y >= 18, 'expected upward deck separation & rebound');

  // Non-continuous teleport path still checks and resolves at currPos
  rig.prevPos.set(0, 0, -300);
  rig.currPos.set(0, 0, -9.9);
  kin.shipPos.set(11.0, 6.0, 0);
  assert.equal(
    phys.resolveObstacleCollision(rig, () => hits++),
    true
  );

  // Zero-length boss beam direction guard
  assert.equal(
    phys.intersectsBossBeamPlayer(new THREE.Vector3(0, 5, 0), new THREE.Vector3(0, 5, 0), false),
    false
  );
});

test('Lot 1: Sectors 1, 2, and 3 corridor scenery props emit solid collidable hitboxes (including yawed OBBs)', () => {
  const { state, kin } = createGameState();
  const phys = createPhysicsEngine({ state, kin });

  const makeProp = (kind, x, y, z, scale, rotY, userData) => ({
    kind,
    prevPos: new THREE.Vector3(x, y, z),
    currPos: new THREE.Vector3(x, y, z),
    mesh: {
      scale: new THREE.Vector3(scale, scale, scale),
      rotation: new THREE.Euler(0, rotY, 0),
      userData,
    },
  });

  const cases = [
    [
      'butte',
      makeProp('butte', 22, 0, 0, 1.38, 0, { type: 'butte', radius: 4.0, height: 23 }),
      [16.5, 6.0, 0],
      [0, 6.5, 0],
    ],
    ['boulder', makeProp('boulder', 12, 0, 0, 1.45, 0, { type: 'boulder' }), [10.0, 2.5, 0], [10.0, 9.0, 0]],
    [
      'raft',
      makeProp('raft', 8, 14, 0, 1.32, 0.35, { type: 'raft', isPirogue: false }),
      [8.0, 16.2, 0],
      [8.0, 22.0, 0],
    ],
    [
      'pirogue',
      makeProp('raft', -8, 14, 0, 1.32, -0.3, { type: 'raft', isPirogue: true }),
      [-8.0, 16.2, 0],
      [-8.0, 22.0, 0],
    ],
    ['snag', makeProp('snag', 14, 14, 0, 1.16, 0.7, { type: 'snag', height: 14 }), [14.0, 20.0, 0], [0, 20.0, 0]],
    [
      'islet',
      makeProp('islet', 16, 14, 0, 1.18, 0, { type: 'islet', height: 11.2 }),
      [16.0, 16.5, 0],
      [0, 20.0, 0],
    ],
    [
      'carbet',
      makeProp('carbet', -21, 14, 0, 1.2, 0.22, { type: 'carbet', height: 6.0 }),
      [-17.5, 16.5, 0],
      [0, 20.0, 0],
    ],
    [
      'waterfall',
      makeProp('waterfall', 0, 0, 8.5, 1, 0, { type: 'waterfall', plateauHeight: 14 }),
      [20.0, 6.5, 0],
      [0, 6.5, 0],
    ],
  ];

  for (const [label, prop, hitXYZ, clearXYZ] of cases) {
    state.plateauY = prop.currPos.y;
    kin.currAttitudeQuat.identity();
    kin.currRollQuat.identity();
    kin.shipVel.set(0, 0, 0);

    // Clear position must NOT hit
    kin.shipPos.set(...clearXYZ);
    kin.shipPrevPos.copy(kin.shipPos);
    let dmgSum = 0;
    assert.equal(
      phys.resolveObstacleCollision(prop, (d) => {
        dmgSum += d;
      }),
      false,
      `${label} should be clear at ${clearXYZ}`
    );

    // Overlapping position MUST hit & deal positive damage
    kin.shipPos.set(...hitXYZ);
    kin.shipPrevPos.copy(kin.shipPos);
    assert.equal(
      phys.resolveObstacleCollision(prop, (d) => {
        dmgSum += d;
      }),
      true,
      `${label} should collide at ${hitXYZ}`
    );
    assert.ok(dmgSum > 0, `${label} should deal damage`);
  }
});

test('Lot 1b: Obstacle classes differentiate damage, rebound, severity, and dynamic prop recoil (raft vs carbet vs oilrig)', () => {
  const { state, kin } = createGameState();
  const phys = createPhysicsEngine({ state, kin });

  const makeProp = (kind, x, y, z, scale, rotY, userData) => ({
    kind,
    prevPos: new THREE.Vector3(x, y, z),
    currPos: new THREE.Vector3(x, y, z),
    mesh: {
      scale: new THREE.Vector3(scale, scale, scale),
      rotation: new THREE.Euler(0, rotY, 0),
      userData,
    },
  });

  // 1. Heavy steel structure (oilrig): full rebound, high severity, static reaction
  const rig = makeProp('oilrig', 0, 0, -9.9, 1.32, 0, { deckY: 16.104, legSpanX: 13.86, legSpanZ: 9.9 });
  kin.shipPos.set(11.0, 6.0, 0);
  kin.shipPrevPos.copy(kin.shipPos);
  kin.shipVel.set(0, 0, 0);
  let rigHit = null;
  phys.resolveObstacleCollision(rig, (_d, hit) => {
    rigHit = { ...hit };
  });
  const rigRebound = Math.abs(kin.shipVel.x);
  assert.equal(rigHit.obsClass, 'heavy_structure');
  assert.equal(rigHit.spec.dynamicReaction, 'static');
  assert.equal(rigHit.spec.partDamageSeverity, 1.0);
  assert.equal(rig.physActive, undefined);

  // 2. Floating vessel (raft): gentler damage & rebound, low severity, buoyant push impulse on raft
  const raft = makeProp('raft', 8.0, 14.0, 0, 1.32, 0.25, { type: 'raft', isPirogue: false });
  state.plateauY = 14.0;
  kin.shipPos.set(6.5, 16.0, 0);
  kin.shipPrevPos.copy(kin.shipPos);
  kin.shipVel.set(0, 0, 0);
  let raftHit = null;
  phys.resolveObstacleCollision(raft, (_d, hit) => {
    raftHit = { ...hit };
  });
  const raftRebound = Math.hypot(kin.shipVel.x, kin.shipVel.y);
  assert.equal(raftHit.obsClass, 'floating_vessel');
  assert.equal(raftHit.spec.dynamicReaction, 'buoyant_push');
  assert.ok(raftHit.dmg < rigHit.dmg, 'floating raft must deal less damage than steel oilrig');
  assert.ok(raftRebound < rigRebound * 0.7, 'floating raft rebound must be noticeably softer than steel oilrig');
  assert.ok(raftHit.spec.partDamageSeverity < 0.4, 'floating raft must carry low wing-shear severity');
  assert.equal(raft.physActive, true);
  assert.ok(raft.physVelX > 0 && Math.abs(raft.physTiltZ) > 0, 'raft must receive buoyant push & wobble');

  // 3. Timber structure (carbet): moderate severity, recoil sway without translating hut
  const carbet = makeProp('carbet', -21.0, 14.0, 0, 1.2, 0.22, { type: 'carbet', height: 6.0 });
  kin.shipPos.set(-17.5, 16.5, 0);
  kin.shipPrevPos.copy(kin.shipPos);
  kin.shipVel.set(0, 0, 0);
  let carbetHit = null;
  phys.resolveObstacleCollision(carbet, (_d, hit) => {
    carbetHit = { ...hit };
  });
  assert.equal(carbetHit.obsClass, 'timber_structure');
  assert.equal(carbetHit.spec.dynamicReaction, 'sway');
  assert.equal(carbet.physActive, true);
  assert.equal(carbet.physVelX || 0, 0, 'rooted carbet sways without sliding');
  assert.ok(Math.abs(carbet.physTiltZ) > 0);

  // 4. Foliage canopy (islet palm crown): minimal brush damage & minimal severity
  const islet = makeProp('islet', 16.0, 14.0, 0, 1.18, 0, { type: 'islet', height: 11.2 });
  kin.shipPos.set(16.0, 14.0 + 11.5, 0);
  kin.shipPrevPos.copy(kin.shipPos);
  kin.shipVel.set(0, 0, 0);
  let crownHit = null;
  phys.resolveObstacleCollision(islet, (_d, hit) => {
    crownHit = { ...hit };
  });
  assert.equal(crownHit.obsClass, 'foliage_canopy');
  assert.ok(crownHit.dmg <= 5 && crownHit.spec.partDamageSeverity <= 0.1);
});

test('Lot 1b: Dynamic obstacle reaction damps cleanly across simulation ticks & resets on wrap', async () => {
  const { createHeadlessGame } = await import('../scripts/st4d/bootstrap.mjs');
  const { applyInterpolatedTransforms } = await import('../src/graphics/GraphicEngine.js');
  const g = createHeadlessGame({ seed: 0x33 });
  g.sim.startMission({ startLevel: 3 });
  g.sim.skipTransition();
  g.state.phaseInvulnTimer = 0;

  const raft = g.jungleSceneryList.find((s) => s.kind === 'raft');
  const carbet = g.jungleSceneryList.find((s) => s.kind === 'carbet');
  assert.ok(raft && carbet);

  // Trigger live raft impact inside simulation
  raft.currPos.set(6.5, 14.0, 0);
  raft.prevPos.copy(raft.currPos);
  raft.mesh.visible = true;
  g.kin.shipPos.set(6.5, 16.2, 0);
  g.kin.shipPrevPos.copy(g.kin.shipPos);
  g.sim.stepPhysics(1 / 60);
  assert.equal(raft.physActive, true);

  // Trigger sway on carbet & run interpolation + damping until settled
  carbet.physActive = true;
  carbet.physTiltX = 0.12;
  carbet.physTiltZ = -0.15;
  carbet.mesh.visible = true;
  applyInterpolatedTransforms({
    alpha: 0.5,
    liveTime: 1.0,
    state: g.state,
    kin: g.kin,
    arwing: g.arwing,
    camera: g.camera,
    orbitControls: g.orbitControls,
    sceneryList: g.sceneryList,
    canyonSceneryList: g.canyonSceneryList,
    jungleSceneryList: g.jungleSceneryList,
    speedLines: null,
    arenas: g.arenas,
  });
  assert.notEqual(carbet.mesh.rotation.z, 0);

  for (let i = 0; i < 180; i++) g.sim.stepPhysics(1 / 60);
  assert.equal(carbet.physActive, false);
  applyInterpolatedTransforms({
    alpha: 0.5,
    liveTime: 2.0,
    state: g.state,
    kin: g.kin,
    arwing: g.arwing,
    camera: g.camera,
    orbitControls: g.orbitControls,
    sceneryList: g.sceneryList,
    canyonSceneryList: g.canyonSceneryList,
    jungleSceneryList: g.jungleSceneryList,
    speedLines: null,
    arenas: g.arenas,
  });
  assert.equal(carbet.mesh.rotation.z, 0);
});

test('Lot 2: 8-OBB Arwing compound airframe eliminates front empty corners, reports hit part, and supports wing deactivation', () => {
  const { state, kin } = createGameState();
  const phys = createPhysicsEngine({ state, kin });
  kin.shipPos.set(0, 6.0, 0);
  kin.shipPrevPos.copy(kin.shipPos);
  kin.currAttitudeQuat.identity();
  kin.currRollQuat.identity();

  assert.equal(phys.shipParts.length, SHIP_HITBOX_PARTS.length);
  assert.ok(phys.shipParts.length >= 8);
  assert.ok(phys.shipParts.every((p) => p.active));

  // Bolt flying straight through empty air in front of right wing (x=+2.6, y=6.1, z=-2.6) MUST MISS
  const airBolt = {
    prevPos: new THREE.Vector3(2.6, 6.1, -3.5),
    currPos: new THREE.Vector3(2.6, 6.1, -2.0),
  };
  assert.equal(phys.intersectsEnemyBoltPlayer(airBolt), false, 'empty corner ahead of swept wing must miss');

  // Bolt hitting nose prow (x=0, y=6.05, z=-2.8) MUST HIT and identify 'nose'
  const noseBolt = {
    prevPos: new THREE.Vector3(0, 6.05, -3.5),
    currPos: new THREE.Vector3(0, 6.05, -2.2),
  };
  assert.equal(phys.intersectsEnemyBoltPlayer(noseBolt), true);
  assert.equal(phys.getLastHitPart().id, 'nose');
  assert.equal(phys.getLastHitPart().critical, true);

  // Bolt hitting outer right yellow wingtip spike MUST HIT and identify 'wing_tip_r'
  const tipSpec = SHIP_HITBOX_PARTS.find((p) => p.id === 'wing_tip_r');
  const tipBolt = {
    prevPos: new THREE.Vector3(2.6, 6.0 + tipSpec.cy, 2.25),
    currPos: new THREE.Vector3(2.6, 6.0 + tipSpec.cy, 2.5),
  };
  assert.equal(phys.intersectsEnemyBoltPlayer(tipBolt), true);
  assert.equal(phys.getLastHitPart().id, 'wing_tip_r');
  assert.equal(phys.getLastHitPart().group, 'right_wing_tip');

  // Disabling right wingtip removes collision there & shrinks broadphase X extent
  const broadHxBefore = phys.shipObb.half[0];
  assert.equal(phys.setShipPartActive('right_wing_tip', false), true);
  assert.equal(phys.setShipPartActive('right_wing_tip', false), false);
  assert.ok(phys.shipObb.half[0] < broadHxBefore, 'disabling right wingtip must shrink broadphase width');
  assert.equal(phys.intersectsEnemyBoltPlayer(tipBolt), false, 'detached wingtip must no longer register hits');

  // Disabling all parts cleanly falls back without NaN; reset restores all 8 parts
  for (const p of phys.shipParts) phys.setShipPartActive(p.id, false);
  assert.ok(phys.shipObb.half[0] > 0 && Number.isFinite(phys.shipObb.half[0]));
  phys.resetShipParts();
  assert.ok(phys.shipParts.every((p) => p.active));
  assert.equal(phys.intersectsEnemyBoltPlayer(tipBolt), true);
});

test('Lot 3: Multi-zone enemy hitboxes (spider-robot cayman weakpoint/body/legs/gaps, wake exclusion, baseScale)', async () => {
  const { createHeadlessGame } = await import('../scripts/st4d/bootstrap.mjs');
  const { applyInterpolatedTransforms } = await import('../src/graphics/GraphicEngine.js');
  const { ENEMY_HITBOXES, forEachEnemyHitbox, getEnemyHitboxProfile } =
    await import('../src/physics/enemyHitboxes.js');
  const { state, kin } = createGameState();
  const phys = createPhysicsEngine({ state, kin });

  // 1. All 9 classes (+ Toucan/Macaw variants) declare valid non-empty multi-zone OBB profiles
  for (const key of Object.keys(ENEMY_HITBOXES)) {
    assert.ok(ENEMY_HITBOXES[key].parts.length >= 3, `${key} must declare >= 3 hit zones`);
    assert.ok(
      ENEMY_HITBOXES[key].parts.some((p) => p.role === 'weakpoint' && p.damageMul === 1.5),
      `${key} must declare a 1.5x weakpoint`
    );
  }

  // 2. Mecha-Mygale spider-robot (cayman, baseScale 1.22): core 1.5x, chassis 1.0x, leg 0.65x, empty arch under belly misses
  const spider = {
    kind: 'cayman',
    baseScale: 1.22,
    radius: 3.6,
    spiderLift: 0,
    currPos: new THREE.Vector3(0, 10, -40),
    prevPos: new THREE.Vector3(0, 10, -40),
    currQuat: new THREE.Quaternion(),
  };
  let partCount = 0;
  forEachEnemyHitbox(spider, () => {
    partCount++;
    return false;
  });
  assert.equal(partCount, 11, 'cayman spider must emit core + chassis + mandibles + 8 leg OBBs');

  const hit = {};
  // Shot directly at dorsal cyan plasma core (y = 10 + 1.46*1.22 = 11.78)
  const coreBolt = { prevPos: new THREE.Vector3(0, 11.8, -32), currPos: new THREE.Vector3(0, 11.8, -45) };
  assert.equal(phys.raycastPlayerBoltEnemy(coreBolt, spider, hit), true);
  assert.equal(hit.partId, 'core');
  assert.equal(hit.role, 'weakpoint');
  assert.equal(hit.damageMul, 1.5);

  // Shot directly at central armored chassis (y = 10.3, x = 0)
  const bodyBolt = { prevPos: new THREE.Vector3(0, 10.3, -32), currPos: new THREE.Vector3(0, 10.3, -45) };
  assert.equal(phys.raycastPlayerBoltEnemy(bodyBolt, spider, hit), true);
  assert.equal(hit.role, 'body');
  assert.equal(hit.damageMul, 1.0);

  // Shot hitting outer diagonal shin leg (cos(0.65)*3.35*1.22 ≈ 3.25, y ≈ 10 - 0.35*1.22 = 9.57, z ≈ -40 + sin(0.65)*3.35*1.22)
  const legX = Math.cos(0.65) * 3.35 * 1.22;
  const legZ = -40 + Math.sin(0.65) * 3.35 * 1.22;
  const legBolt = {
    prevPos: new THREE.Vector3(legX, 9.55, legZ + 5),
    currPos: new THREE.Vector3(legX, 9.55, legZ - 5),
  };
  assert.equal(phys.raycastPlayerBoltEnemy(legBolt, spider, hit), true);
  assert.equal(hit.role, 'limb');
  assert.equal(hit.damageMul, 0.65);

  // Shot passing straight through empty arch underneath spider belly (x = 0, y = 8.4 -> well below chassis bottom 9.24) MUST MISS
  const underBellyBolt = { prevPos: new THREE.Vector3(0, 8.4, -32), currPos: new THREE.Vector3(0, 8.4, -48) };
  assert.equal(
    phys.raycastPlayerBoltEnemy(underBellyBolt, spider, hit),
    false,
    'empty air under spider belly between legs must be shoot-through'
  );

  // Player nose flying straight through empty gap under spider belly MUST NOT ram
  spider.currPos.set(0, 8.0, 0);
  spider.prevPos.copy(spider.currPos);
  kin.shipPos.set(0, 5.6, 0);
  kin.shipPrevPos.copy(kin.shipPos);
  kin.currAttitudeQuat.identity();
  kin.currRollQuat.identity();
  assert.equal(phys.intersectsEnemyPlayer(spider), false, 'Arwing passing beneath spider belly must not collide');

  // Player clipping spider chassis MUST collide
  kin.shipPos.set(0, 7.8, 0);
  assert.equal(phys.intersectsEnemyPlayer(spider), true);

  // 3. Skimmer water wake (z > 2.2) MUST NOT register bolt hits
  const skimmer = {
    kind: 'skimmer',
    baseScale: 1,
    radius: 2.4,
    currPos: new THREE.Vector3(0, 1, -30),
    prevPos: new THREE.Vector3(0, 1, -30),
    currQuat: new THREE.Quaternion(),
  };
  const wakeBolt = { prevPos: new THREE.Vector3(1.4, 0.8, -26.8), currPos: new THREE.Vector3(1.4, 0.8, -27.2) };
  assert.equal(phys.raycastPlayerBoltEnemy(wakeBolt, skimmer, hit), false, 'skimmer water wake must not be solid');

  // 4. Amazon baseScale (1.22..1.26) preserved by GraphicEngine interpolation + Toucan/Macaw variant profiles
  const g = createHeadlessGame({ seed: 0x44 });
  g.sim.startMission({ startLevel: 3 });
  g.sim.skipTransition();
  const caymanSlot = g.arenas.enemyPools.cayman.acquire();
  caymanSlot.currPos.set(0, 18, -40);
  caymanSlot.prevPos.copy(caymanSlot.currPos);
  caymanSlot.hitFlash = 0;
  assert.ok(Math.abs(caymanSlot.baseScale - 1.22) < 1e-4);
  applyInterpolatedTransforms({
    alpha: 0.5,
    liveTime: 1.0,
    state: g.state,
    kin: g.kin,
    arwing: g.arwing,
    camera: g.camera,
    orbitControls: g.orbitControls,
    sceneryList: g.sceneryList,
    canyonSceneryList: g.canyonSceneryList,
    jungleSceneryList: g.jungleSceneryList,
    speedLines: null,
    arenas: g.arenas,
  });
  assert.ok(Math.abs(caymanSlot.mesh.scale.x - 1.22) < 1e-4, 'GraphicEngine must preserve Amazon baseScale');

  const wasp0 = g.arenas.enemyPools.wasp.slots[0];
  const wasp1 = g.arenas.enemyPools.wasp.slots[1];
  assert.equal(wasp0.variant, 0);
  assert.equal(wasp1.variant, 1);
  assert.notStrictEqual(getEnemyHitboxProfile(wasp0), getEnemyHitboxProfile(wasp1));

  // Bird animated wing-flap shifts wing OBB center vertically in sync with wingFlap
  const readWingY = (w, flap) => {
    let wingY = 0;
    forEachEnemyHitbox(
      { ...w, currPos: new THREE.Vector3(0, 10, -20), currQuat: new THREE.Quaternion(), wingFlap: flap },
      (obb, p) => {
        if (p.id === 'wing_r') wingY = obb.center.y;
        return false;
      }
    );
    return wingY;
  };
  const wingUpY = readWingY(wasp1, 0.48);
  const wingDownY = readWingY(wasp1, -0.48);
  assert.ok(
    wingUpY - wingDownY > 1.8,
    `flapping macaw wing OBB must move vertically (got ${(wingUpY - wingDownY).toFixed(2)}u)`
  );

  // 5. Edge/fallback coverage (spiderLift leg shift, null/unknown enemy profile, swept enemy ramming)
  const { getEnemyBroadphaseRadius } = await import('../src/physics/enemyHitboxes.js');
  spider.spiderLift = 1.0;
  let liftedLegCount = 0;
  forEachEnemyHitbox(spider, (_obb, part) => {
    if (part.spiderLeg) liftedLegCount++;
    return false;
  });
  assert.equal(liftedLegCount, 8);
  assert.equal(getEnemyHitboxProfile(null), null);
  assert.equal(getEnemyBroadphaseRadius({ kind: 'unknown_mock', radius: 3.1 }), 3.1);
  assert.equal(
    forEachEnemyHitbox({ kind: 'unknown_mock', currPos: new THREE.Vector3() }, () => true),
    false
  );
  assert.equal(
    forEachEnemyHitbox({ kind: 'xfoil', currPos: null }, () => true),
    false
  );
  const mockEnemy = {
    kind: 'unknown_mock',
    radius: 2.0,
    prevPos: new THREE.Vector3(0, 6.0, -2.0),
    currPos: new THREE.Vector3(0, 6.0, 0),
  };
  kin.shipPos.set(0, 6.0, 0);
  assert.equal(phys.intersectsEnemyPlayer(mockEnemy), true);
  assert.equal(
    phys.raycastPlayerBoltEnemy(
      { prevPos: new THREE.Vector3(0, 6.0, 5), currPos: new THREE.Vector3(0, 6.0, -5) },
      mockEnemy,
      hit
    ),
    true
  );
  assert.equal(hit.role, 'body');

  // 6. End-to-end collision damage multiplier check via collisionSystem (core deals 1.5x = 30 dmg)
  caymanSlot.pattern = 'hover_turret';
  caymanSlot.age = 0;
  caymanSlot.patternOffset = Math.PI / 2;
  caymanSlot.baseX = -9.5;
  caymanSlot.hp = 100;
  caymanSlot.currPos.set(0, 18, -40);
  caymanSlot.prevPos.copy(caymanSlot.currPos);
  caymanSlot.currQuat.identity();
  const pCore = g.arenas.projectilePool.acquire();
  pCore.fromPlayer = true;
  pCore.damage = 20;
  pCore.life = 1.0;
  pCore.prevPos.set(0, 18 + 1.52 * 1.22, -35);
  pCore.currPos.set(0, 18 + 1.52 * 1.22, -35);
  pCore.vel.set(0, 0, -450);
  g.sim.stepPhysics(1 / 60);
  assert.equal(caymanSlot.hp, 70, 'weakpoint hit must apply 1.5x damage multiplier (30 dmg)');
});

test('Lot 4: Unified SSOT Boss Hitboxes (Iron Bastion shutters/armor, Goliath -2.0 Z pods, Boa oriented jaws/spine + F4 parity)', async () => {
  const { createHeadlessGame } = await import('../scripts/st4d/bootstrap.mjs');
  const { forEachBossHitbox } = await import('../src/physics/entityHitboxes.js');
  const { createSt4dDebugOverlay } = await import('../src/graphics/st4dDebugOverlay.js');
  const { SIM_EVENT } = await import('../src/core/outbox.js');

  const g = createHeadlessGame({ seed: 0x77 });
  const phys = g.sim.physicsEngine;
  const hit = {};

  // 1. Iron Bastion (S1): closed shutters block core from front (ricochet), open shutters expose core, hull armor ricochets
  g.sim.startMission({ startLevel: 1 });
  g.sim.enterPhase2Boss(1);
  g.boss.root.updateMatrixWorld(true);
  let bastionCount = 0;
  forEachBossHitbox(g.boss, () => {
    bastionCount++;
    return false;
  });
  assert.ok(
    bastionCount >= 12,
    `Iron Bastion must declare gens+barbettes+shutters+hull+tower, got ${bastionCount}`
  );

  // Solid dreadnought hull shot -> armor hit (0 dmg + AUDIO_DEFLECT)
  const hullPos = new THREE.Vector3(0, 4.0, 0).applyMatrix4(g.boss.carrierHull.matrixWorld);
  const hullBolt = {
    prevPos: new THREE.Vector3(hullPos.x, hullPos.y, hullPos.z + 25),
    currPos: new THREE.Vector3(hullPos.x, hullPos.y, hullPos.z - 5),
  };
  assert.equal(phys.raycastPlayerBoltBoss(hullBolt, g.boss, hit), true);
  assert.equal(hit.role, 'armor');

  // Phase B core behind CLOSED shutters (shutterL/R at x=±1.2, z=-2.2) -> shutter occludes frontal bolt
  g.boss.subPhase = 'B';
  g.boss.shutterL.position.x = -1.2;
  g.boss.shutterR.position.x = 1.2;
  g.boss.root.updateMatrixWorld(true);
  const coreWorld = new THREE.Vector3();
  g.boss.bridgeCoreGroup.getWorldPosition(coreWorld);
  const frontDir = new THREE.Vector3(0, 0, -1).applyQuaternion(g.boss.root.quaternion);
  const blockedBolt = {
    prevPos: coreWorld.clone().addScaledVector(frontDir, 10),
    currPos: coreWorld.clone().addScaledVector(frontDir, -5),
  };
  assert.equal(phys.raycastPlayerBoltBoss(blockedBolt, g.boss, hit), true);
  assert.equal(hit.role, 'armor', 'closed bridge shutters must occlude frontal shot to core');

  // Opening shutters exposes core to the exact same frontal bolt!
  g.boss.shutterL.position.x = -3.4;
  g.boss.shutterR.position.x = 3.4;
  assert.equal(phys.raycastPlayerBoltBoss(blockedBolt, g.boss, hit), true);
  assert.equal(hit.kind, 'core', 'open shutters must allow frontal shot to strike bridge core');

  // End-to-end armor ricochet emits soft AUDIO_ARMOR_RICOCHET (ZERO AUDIO_EXPLOSION), spawns cold spark + bouncing tracer, and pulses reticle
  const coreBefore = g.boss.coreHp;
  g.boss.shutterL.position.x = -1.2;
  g.boss.shutterR.position.x = 1.2;
  const pDefl = g.arenas.projectilePool.acquire();
  pDefl.fromPlayer = true;
  pDefl.isRicochet = false;
  pDefl.damage = 25;
  pDefl.life = 1.0;
  pDefl.prevPos.copy(hullPos).add(new THREE.Vector3(0, 0, 12));
  pDefl.currPos.copy(hullPos).add(new THREE.Vector3(0, 0, 12));
  pDefl.vel.set(0, 0, -900);
  g.sim.outbox.clear();
  g.sim.stepPhysics(1 / 60);
  assert.equal(g.boss.coreHp, coreBefore);
  let sawArmorRicochet = false;
  let sawExplosion = false;
  g.sim.outbox.drain((ev) => {
    if (ev.type === SIM_EVENT.AUDIO_ARMOR_RICOCHET) sawArmorRicochet = true;
    if (ev.type === SIM_EVENT.AUDIO_EXPLOSION) sawExplosion = true;
  });
  assert.equal(sawArmorRicochet, true, 'solid boss armor impact must emit AUDIO_ARMOR_RICOCHET');
  assert.equal(sawExplosion, false, 'armor ricochet must NOT trigger loud AUDIO_EXPLOSION');
  assert.equal(g.state.reticleHitKind, 'armor', 'armor ricochet must flag reticle armor feedback');
  assert.ok(g.state.reticleHitTimer > 0, 'armor ricochet must arm reticle feedback timer');
  let ricochetSparks = 0;
  for (let i = 0; i < g.arenas.fireballPool.activeCount; i++) {
    if (g.arenas.fireballPool.slots[g.arenas.fireballPool.activeIndices[i]].isRicochet) ricochetSparks++;
  }
  assert.ok(ricochetSparks >= 1, 'armor ricochet must spawn cold steel-blue spark instance');
  let ricochetTracers = 0;
  for (let i = 0; i < g.arenas.projectilePool.activeCount; i++) {
    const bp = g.arenas.projectilePool.slots[g.arenas.projectilePool.activeIndices[i]];
    if (bp.isRicochet && bp.damage === 0 && bp.vel.z > 0) ricochetTracers++;
  }
  assert.ok(ricochetTracers >= 1, 'armor ricochet must spawn oblique bouncing tracer bolt');
  g.arenas.syncProjectileInstances();
  g.arenas.syncFireballInstances();
  assert.ok(g.arenas.boltVariants.ricochet.inst.count >= 1, 'ricochet bolt instanced batch must upload');
  g.sim.stepPhysics(1 / 60);

  // 2. Canyon Goliath (S2): rig faces player (+Z); pod dome at local z = -2.0 faces player; Phase B core exposed when shutters open
  g.sim.enterPhase2Boss(2);
  g.canyonBoss.root.updateMatrixWorld(true);
  const goliathCorePos = new THREE.Vector3();
  const goliathHullPos = new THREE.Vector3();
  g.canyonBoss.bridgeCoreGroup.getWorldPosition(goliathCorePos);
  g.canyonBoss.carrierHull.getWorldPosition(goliathHullPos);
  assert.ok(goliathCorePos.z > goliathHullPos.z + 4, 'Canyon Goliath front bridge core must face player (+Z)');

  const domePos = new THREE.Vector3();
  g.canyonBoss.shieldGens[0].dome.getWorldPosition(domePos);
  const podBolt = {
    prevPos: new THREE.Vector3(domePos.x, domePos.y, domePos.z + 8),
    currPos: new THREE.Vector3(domePos.x, domePos.y, domePos.z - 3),
  };
  assert.equal(phys.raycastPlayerBoltBoss(podBolt, g.canyonBoss, hit), true);
  assert.equal(hit.kind, 'shield_gen');
  assert.strictEqual(hit.targetRef, g.canyonBoss.shieldGens[0]);

  g.canyonBoss.subPhase = 'B';
  g.canyonBoss.shutterL.position.x = -1.2;
  g.canyonBoss.shutterR.position.x = 1.2;
  g.canyonBoss.root.updateMatrixWorld(true);
  const goliathCoreBolt = {
    prevPos: new THREE.Vector3(goliathCorePos.x, goliathCorePos.y, goliathCorePos.z + 10),
    currPos: new THREE.Vector3(goliathCorePos.x, goliathCorePos.y, goliathCorePos.z - 6),
  };
  assert.equal(phys.raycastPlayerBoltBoss(goliathCoreBolt, g.canyonBoss, hit), true);
  assert.equal(hit.role, 'armor', 'Canyon Goliath closed shutters must occlude frontal core shot');
  g.canyonBoss.shutterL.position.x = -3.4;
  g.canyonBoss.shutterR.position.x = 3.4;
  assert.equal(phys.raycastPlayerBoltBoss(goliathCoreBolt, g.canyonBoss, hit), true);
  assert.equal(hit.kind, 'core', 'Canyon Goliath open shutters must expose frontal core directly to player');

  const armPos = new THREE.Vector3(5.5, 0, 0).applyMatrix4(g.canyonBoss.hullRig.matrixWorld);
  const armBolt = {
    prevPos: new THREE.Vector3(armPos.x, armPos.y, armPos.z + 10),
    currPos: new THREE.Vector3(armPos.x, armPos.y, armPos.z - 5),
  };
  assert.equal(phys.raycastPlayerBoltBoss(armBolt, g.canyonBoss, hit), true);
  assert.equal(hit.role, 'armor', 'Canyon Goliath cross-arm must register as solid armor');

  // 3. Amazon Mecha-Boa (S3): oriented head/jaws + 16 spine OBBs drive BOTH laser ricochet AND physical player collision
  g.sim.enterPhase2Boss(3);
  g.boaBoss.root.updateMatrixWorld(true);
  let boaPhysCount = 0;
  forEachBossHitbox(g.boaBoss, (_obb, meta) => {
    if (meta.physical) boaPhysCount++;
    return false;
  });
  assert.equal(boaPhysCount, 19, 'Mecha-Boa must emit 3 head/jaw + 16 spine physical OBBs');

  // Rotate head 90deg sideways near player (root.z = -60, local z = +58 -> world z = -2): SSOT catches exact rotated jaw!
  g.boaBoss.headGroup.position.set(0, 8, 58);
  g.boaBoss.headGroup.rotation.set(0, Math.PI / 2, 0);
  g.boaBoss.root.updateMatrixWorld(true);
  const snoutWorld = new THREE.Vector3(0, 0.5, 3.2).applyMatrix4(g.boaBoss.upperJaw.matrixWorld);
  g.kin.shipPos.copy(snoutWorld);
  g.kin.shipPrevPos.copy(snoutWorld);
  g.kin.currAttitudeQuat.identity();
  g.kin.currRollQuat.identity();
  const physHit = {};
  assert.equal(phys.intersectsBoaPhysicalPlayer(g.boaBoss, physHit), true);
  assert.equal(physHit.kind, 'boa_head');

  // 4. F4 Debug Overlay renders boss hitboxes + active beams cleanly without errors across all 3 bosses
  const overlay = createSt4dDebugOverlay({
    scene: g.scene,
    state: g.state,
    kin: g.kin,
    physicsEngine: phys,
    arenas: g.arenas,
    sceneryList: g.sceneryList,
    canyonSceneryList: g.canyonSceneryList,
    jungleSceneryList: g.jungleSceneryList,
    boss: g.boss,
    canyonBoss: g.canyonBoss,
    boaBoss: g.boaBoss,
  });
  overlay.setEnabled(true);
  g.sim.enterPhase2Boss(2);
  g.canyonBoss.beamState = 'FIRE';
  g.canyonBoss.beamOrigin.set(0, 10, -60);
  g.canyonBoss.beamTarget.set(0, 6, 0);
  overlay.update();
  assert.ok(overlay.root.children[0].count >= 16, 'F4 overlay must render all Canyon Goliath SSOT OBBs');
  assert.ok(overlay.tubeMesh.geometry.drawRange.count > 0, 'F4 overlay must render active boss beam tube');

  g.canyonBoss.subPhase = 'B';
  g.canyonBoss.beamState = 'CHARGE';
  overlay.update();
  g.sim.enterPhase2Boss(3);
  g.boaBoss.headGroup.position.set(0, 8, 58);
  g.boaBoss.headGroup.rotation.set(0, 0, 0);
  g.boaBoss.root.updateMatrixWorld(true);
  g.boaBoss.beamState = 'FIRE';
  g.boaBoss.beamOrigins[0].set(-2, 8, -2);
  g.boaBoss.beamOrigins[1].set(2, 8, -2);
  g.boaBoss.beamTarget.set(0, 6, 10);
  g.kin.shipPos.set(0, 8, 1);
  overlay.update();
  assert.ok(overlay.root.children[0].count >= 25, 'F4 overlay must render all Mecha-Boa spine/jaw/gen OBBs');
});

test('CI Lock: bank scenery and out-of-corridor props are culled O(1) and emit zero wasted boxes', () => {
  const makeProp = (kind, x, scale, userData) => ({
    kind,
    prevPos: new THREE.Vector3(x, 0, 0),
    currPos: new THREE.Vector3(x, 0, 0),
    mesh: { scale: new THREE.Vector3(scale, scale, scale), rotation: new THREE.Euler(), userData },
  });

  const canyonCliff = makeProp('canyoncliff', 42, 1.45, { type: 'canyoncliff', height: 24 });
  const bankStack = makeProp('seastack', -18, 1.38, { type: 'seastack', radius: 4.8, height: 22 });
  const bankBastion = makeProp('bastion', 18, 1.35, { type: 'bastion' });
  const bankButte = makeProp('butte', 31, 1.38, { type: 'butte', radius: 5.0, height: 23 });
  const corridorButte = makeProp('butte', 22, 1.38, { type: 'butte', radius: 4.0, height: 23 });

  for (const prop of [canyonCliff, bankStack, bankBastion, bankButte]) {
    assert.equal(isObstacleReachable(prop), false, `${prop.kind}@${prop.currPos.x} must be pure visual framing`);
    assert.equal(isObstacleReachable(prop), false, 'cached O(1) repeat check must stay false');
    let count = 0;
    forEachObstacleHitbox(prop, () => count++);
    assert.equal(count, 0, `${prop.kind}@${prop.currPos.x} must emit 0 hitboxes`);
  }

  // Corridor butte emits reachable boxes capped to the playable ceiling (<= CORRIDOR_MAX_REACH_Y)
  assert.equal(isObstacleReachable(corridorButte), true);
  let slalomCount = 0;
  forEachObstacleHitbox(corridorButte, (cx, cy, _cz, hx, hy, hz, _dmg, rotY = 0) => {
    slalomCount++;
    assert.equal(isObstacleBoxReachable(cx, cy, hx, hy, hz, rotY, 0), true);
    assert.ok(
      cy + hy <= CORRIDOR_MAX_REACH_Y + 0.05,
      `corridor butte box top ${cy + hy} must not exceed corridor ceiling ${CORRIDOR_MAX_REACH_Y}`
    );
  });
  assert.ok(slalomCount >= 2);

  // Moving an outer bank butte into the corridor invalidates the O(1) cache automatically
  bankButte.currPos.x = 22;
  assert.equal(isObstacleReachable(bankButte), true, 'cache must invalidate when prop enters corridor');
});

test('Armor ricochet audio throttling + GraphicEngine reticle feedback (hit vs armor)', async () => {
  const { SIM_EVENT } = await import('../src/core/outbox.js');
  const { SoundEngine } = await import('../src/audio/SoundEngine.js');
  const { createAudioEngine } = await import('../src/audio/AudioEngine.js');
  const { applyInterpolatedTransforms } = await import('../src/graphics/GraphicEngine.js');
  const { createHeadlessGame } = await import('../scripts/st4d/bootstrap.mjs');

  let modalCalls = 0;
  const sound = new SoundEngine();
  sound.ctx = { currentTime: 1.0 };
  sound.muted = false;
  sound._canSpawnVoice = () => true;
  sound._trackVoice = () => {};
  sound._createSpatialSink = () => ({ sink: {}, rootOut: null, wetOut: null });
  sound._playTransient = () => {};
  sound._playModalHit = (_s, _t, _f, gain) => {
    modalCalls++;
    assert.ok(gain < 0.08, 'armor ricochet gain must stay much softer than barrel-roll deflect');
  };

  const audio = createAudioEngine({}, sound);
  audio.processOutboxEvent({ type: SIM_EVENT.AUDIO_ARMOR_RICOCHET, a: 0.2, b: 40 });
  audio.processOutboxEvent({ type: SIM_EVENT.AUDIO_ARMOR_RICOCHET, a: 0.2, b: 40 }); // throttled (<85ms)
  assert.equal(modalCalls, 1, 'rapid armor ricochets within 85ms must throttle to 1 voice');
  sound.ctx.currentTime = 1.1;
  audio.processOutboxEvent({ type: SIM_EVENT.AUDIO_ARMOR_RICOCHET, a: -0.3, b: 50 });
  assert.equal(modalCalls, 2, 'armor ricochet plays again once 85ms cooldown expires');

  const g = createHeadlessGame({ seed: 99 });
  g.sim.startMission({ startLevel: 1 });
  g.sim.skipTransition();
  const baseArgs = {
    alpha: 1,
    liveTime: 1,
    state: g.state,
    kin: g.kin,
    arwing: g.arwing,
    camera: g.camera,
    orbitControls: g.orbitControls,
    sceneryList: g.sceneryList,
    arenas: g.arenas,
  };

  g.state.reticleHitKind = 'armor';
  g.state.reticleHitTimer = 0.12;
  applyInterpolatedTransforms(baseArgs);
  assert.ok(g.arwing.reticleNear.scale.x < 0.9, 'armor feedback must contract reticleNear');
  assert.ok(g.arwing.reticleNear.rotation.z > 0.2, 'armor feedback must twist reticleNear');

  g.state.reticleHitKind = 'hit';
  g.state.reticleHitTimer = 0.11;
  applyInterpolatedTransforms(baseArgs);
  assert.ok(g.arwing.reticleNear.scale.x > 1.05, 'damaging hit feedback must pop reticleNear');
  assert.equal(g.arwing.reticleNear.rotation.z, 0);

  g.state.reticleHitTimer = 0;
  applyInterpolatedTransforms(baseArgs);
  assert.equal(g.arwing.reticleNear.scale.x, 1);
});

test('Lot B (P1): syncBossMatrices / invalidateBossMatrices deduplicate per-tick boss updates without stale external reads', async () => {
  const { createHeadlessGame } = await import('../scripts/st4d/bootstrap.mjs');
  const { forEachBossHitbox, syncBossMatrices, invalidateBossMatrices } =
    await import('../src/physics/entityHitboxes.js');
  assert.equal(syncBossMatrices(null), false);
  invalidateBossMatrices(null);

  const g = createHeadlessGame({ seed: 77 });
  g.sim.enterPhase2Boss(3);
  let calls = 0;
  const origUpdate = g.boaBoss.root.updateMatrixWorld.bind(g.boaBoss.root);
  g.boaBoss.root.updateMatrixWorld = (force) => {
    calls++;
    return origUpdate(force);
  };

  // Outside stepPhysics: repeated forEachBossHitbox always syncs so manual caller mutations never read stale matrices
  invalidateBossMatrices(g.boaBoss);
  forEachBossHitbox(g.boaBoss, () => false);
  forEachBossHitbox(g.boaBoss, () => false);
  assert.equal(calls, 2, 'external forEachBossHitbox calls must always refresh world matrices');

  // Inside an active tick cache: first sync populates cache, subsequent queries reuse matrices until invalidated
  calls = 0;
  g.boaBoss._matrixCacheTickActive = true;
  assert.equal(syncBossMatrices(g.boaBoss), true);
  assert.equal(syncBossMatrices(g.boaBoss), false, 'second syncBossMatrices while clean must be a no-op');
  for (let i = 0; i < 15; i++) forEachBossHitbox(g.boaBoss, () => false);
  assert.equal(calls, 1, '15 boss hitbox queries during a clean tick must trigger only 1 updateMatrixWorld');

  invalidateBossMatrices(g.boaBoss);
  forEachBossHitbox(g.boaBoss, () => false);
  forEachBossHitbox(g.boaBoss, () => false);
  assert.equal(calls, 2, 'invalidation must trigger exactly 1 lazy refresh cached for subsequent queries');
  g.boaBoss._matrixCacheTickActive = false;
  invalidateBossMatrices(g.boaBoss);

  // Real stepPhysics tick on S3 Boa firing multiple bolts: <= 2 matrix updates per tick and cache flag cleared on exit
  calls = 0;
  g.keys.Space = true;
  for (let t = 0; t < 20; t++) {
    g.sim.syncActiveBossMatrices();
    g.sim.stepPhysics(1 / 60);
    g.sim.outbox.clear?.();
  }
  assert.equal(g.boaBoss._matrixCacheTickActive, false, 'tick cache guard must reset on stepPhysics exit');
  assert.ok(calls <= 40, `expected <= 2 updateMatrixWorld/tick over 20 S3 Boa combat ticks, got ${calls}`);
});

test('Lot P2 (P4/P5): scalar-keyed syncShipObb auto-invalidates on pose or part mutation with 0-ULP parity', () => {
  const { state, kin } = createGameState();
  const pe = createPhysicsEngine({ state, kin });

  kin.shipPos.set(3.5, 8.2, 0);
  kin.currAttitudeQuat.set(0, 0, 0, 1);
  kin.currRollQuat.set(0, 0, 0, 1);
  const first = pe.syncShipObb();
  const expectedX = pe.shipObb.center.x;
  const expectedY = pe.shipObb.center.y;

  // Repeated sync with identical pose hits cache without altering OBB state
  const second = pe.syncShipObb();
  assert.equal(second, first);
  assert.equal(second, pe.shipCompound);
  assert.equal(pe.shipObb.center.x, expectedX);
  assert.equal(pe.shipObb.center.y, expectedY);

  // Any scalar mutation auto-invalidates cache immediately (zero manual dirty calls required)
  kin.shipPos.x = -4.25;
  pe.syncShipObb();
  assert.ok(Math.abs(pe.shipObb.center.x - -4.25) < 1e-6);

  const prevAxis0Y = pe.shipObb.axes[0].y;
  kin.currRollQuat.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI * 0.5);
  pe.syncShipObb();
  assert.notEqual(pe.shipObb.axes[0].y, prevAxis0Y, 'roll quaternion change must auto-invalidate ship compound');

  // Part toggles / reset invalidate cache cleanly
  const partId = pe.shipParts[0].id;
  pe.setShipPartActive(partId, false);
  assert.equal(pe.shipParts.find((p) => p.id === partId)?.active, false);
  pe.resetShipParts();
  assert.equal(pe.shipParts.find((p) => p.id === partId)?.active, true);
});
