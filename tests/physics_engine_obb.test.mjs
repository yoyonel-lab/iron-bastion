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
} from '../src/physics/geometry.js';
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

  // Wingtip overlap on right front oilrig leg
  kin.shipPos.set(11.0, 6.0, 0);
  kin.shipPrevPos.copy(kin.shipPos);
  let hits = 0;
  assert.equal(
    phys.resolveObstacleCollision(rig, () => hits++),
    true
  );
  assert.equal(hits, 1);
  assert.ok(kin.shipVel.x <= -26, 'expected leftward rebound velocity');
  assert.ok(kin.shipPos.x + 3.59 <= 13.86 - 1.51, 'expected full MTV separation outside leg');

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
    ['bastion', makeProp('bastion', 30, 0, 0, 1.35, 0, { type: 'bastion' }), [23.5, 4.5, 0], [0, 6.5, 0]],
    [
      'seastack',
      makeProp('seastack', 28, 0, 0, 1.38, 0, { type: 'seastack', radius: 5.2, height: 14 }),
      [22.0, 4.0, 0],
      [0, 6.5, 0],
    ],
    [
      'butte',
      makeProp('butte', 22, 0, 0, 1.38, 0, { type: 'butte', radius: 4.0, height: 23 }),
      [16.5, 6.0, 0],
      [0, 6.5, 0],
    ],
    ['boulder', makeProp('boulder', 12, 0, 0, 1.45, 0, { type: 'boulder' }), [10.0, 2.5, 0], [10.0, 9.0, 0]],
    [
      'canyoncliff',
      makeProp('canyoncliff', 42, 0, 0, 1.45, 0, { type: 'canyoncliff', height: 24 }),
      [25.5, 6.0, 0],
      [0, 6.5, 0],
    ],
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

  assert.equal(phys.shipParts.length, 8);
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

  // Bolt hitting right yellow wingtip (x=+3.1, y=6.14, z=+1.25) MUST HIT and identify 'wing_tip_r'
  const tipBolt = {
    prevPos: new THREE.Vector3(3.1, 6.14, 0.8),
    currPos: new THREE.Vector3(3.1, 6.14, 1.6),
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
