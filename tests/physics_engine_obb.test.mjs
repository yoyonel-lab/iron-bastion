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
