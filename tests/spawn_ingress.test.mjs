import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import {
  ENEMY_INGRESS_PROFILES,
  RING_INGRESS_PROFILE,
  computeEnemyIngress,
  computeRingIngress,
} from '../src/graphics/spawnIngress.js';
import { applyInterpolatedTransforms } from '../src/graphics/GraphicEngine.js';
import { createGameState } from '../src/gameplay/state.js';

const ALL_KINDS = [
  'xfoil',
  'skimmer',
  'frigate',
  'crawler',
  'gunship',
  'interceptor',
  'wasp',
  'piranha',
  'cayman',
];

test('ENEMY_INGRESS_PROFILES covers all 9 enemy classes and starts behind IGN cutoff (<= -306m)', () => {
  const out = { active: false, dx: 0, dy: 0, dz: 0, pitch: 0, scaleMul: 1 };
  for (const kind of ALL_KINDS) {
    const prof = ENEMY_INGRESS_PROFILES[kind];
    assert.ok(prof, `missing ingress profile for ${kind}`);
    assert.ok(prof.horizonZ <= -306, `${kind} horizonZ must start behind IGN dissolve cutoff`);
    assert.ok(prof.dur >= 0.5 && prof.dur <= 0.75, `${kind} duration out of reactive window`);

    const e = { kind, age: 0, spawnIngress: true, baseX: -12, hitFlash: 0, dying: false, fleeing: false };
    computeEnemyIngress(e, 0, -140, out);
    assert.equal(out.active, true);
    assert.ok(-140 + out.dz <= -306, `${kind} renderZ at age=0 must be <= -306m`);
    assert.equal(out.scaleMul, prof.startScale);

    // Strictly monotonic Z convergence over [0, dur]
    let prevDz = out.dz;
    for (let s = 1; s <= 10; s++) {
      const age = (prof.dur * s) / 10;
      computeEnemyIngress(e, age, -140, out);
      assert.ok(out.dz >= prevDz - 1e-9, `${kind} dz must converge monotonically`);
      prevDz = out.dz;
    }
    assert.equal(out.active, false);
    assert.equal(out.dz, 0);
    assert.equal(out.dy, 0);
    assert.equal(out.dx, 0);
    assert.equal(out.pitch, 0);
    assert.equal(out.scaleMul, 1);
  }
});

test('computeEnemyIngress handles initial S1 close spawn, spider side sign, unknown kind fallback, and combat guards', () => {
  const out = { active: false, dx: 0, dy: 0, dz: 0, pitch: 0, scaleMul: 1 };

  // Initial S1 X-Foil at z = -72 still starts behind IGN cutoff (-308m)
  computeEnemyIngress({ kind: 'xfoil', age: 0, spawnIngress: true, baseX: -7 }, 0, -72, out);
  assert.equal(out.active, true);
  assert.equal(-72 + out.dz, -308);

  // Entity already beyond horizon never pushed forward
  computeEnemyIngress({ kind: 'xfoil', age: 0, spawnIngress: true, baseX: 0 }, 0, -340, out);
  assert.equal(out.dz, 0);

  // Cayman lateral bank sign matches baseX
  computeEnemyIngress({ kind: 'cayman', age: 0, spawnIngress: true, baseX: -14 }, 0, -146, out);
  assert.ok(out.dx < 0);
  computeEnemyIngress({ kind: 'cayman', age: 0, spawnIngress: true, baseX: 14 }, 0, -146, out);
  assert.ok(out.dx > 0);

  // Unknown kind falls back safely to xfoil profile
  computeEnemyIngress({ kind: 'unknown_craft', age: 0, spawnIngress: true }, 0, -140, out);
  assert.equal(out.active, true);
  assert.equal(-140 + out.dz, ENEMY_INGRESS_PROFILES.xfoil.horizonZ);

  // Combat / unspawned / null guards immediately snap to exact physical pose
  const guards = [
    null,
    { kind: 'xfoil', age: 0, spawnIngress: false },
    { kind: 'xfoil', age: 0.1, spawnIngress: true, hitFlash: 0.08 },
    { kind: 'xfoil', age: 0.1, spawnIngress: true, dying: true },
    { kind: 'xfoil', age: 0.1, spawnIngress: true, fleeing: true },
  ];
  for (const g of guards) {
    computeEnemyIngress(g, 0.1, -140, out);
    assert.equal(out.active, false);
    assert.equal(out.dz, 0);
    assert.equal(out.scaleMul, 1);
  }
});

test('computeRingIngress starts behind IGN cutoff, converges cleanly, and guards missing age', () => {
  const out = { active: false, dx: 0, dy: 0, dz: 0, pitch: 0, scaleMul: 1 };
  const r = { age: 0, spawnIngress: true, isUpgrade: true };
  computeRingIngress(r, 0, -155, out);
  assert.equal(out.active, true);
  assert.equal(-155 + out.dz, RING_INGRESS_PROFILE.horizonZ);
  assert.equal(out.scaleMul, RING_INGRESS_PROFILE.startScale);

  computeRingIngress(r, RING_INGRESS_PROFILE.dur * 0.5, -155, out);
  assert.equal(out.active, true);
  assert.ok(out.dz < 0 && out.dz > -40);

  computeRingIngress(r, RING_INGRESS_PROFILE.dur, -155, out);
  assert.equal(out.active, false);
  assert.equal(out.dz, 0);
  assert.equal(out.scaleMul, 1);

  computeRingIngress({ isUpgrade: false }, 0, -155, out);
  assert.equal(out.active, false);
  computeRingIngress(null, 0, -155, out);
  assert.equal(out.active, false);
});

test('GraphicEngine applyInterpolatedTransforms projects newborn enemy and G-Ring from horizon then settles to sim pose', () => {
  const { state, kin } = createGameState();
  const arwing = {
    shipRoot: new THREE.Group(),
    attitudePivot: new THREE.Group(),
    rollSpinPivot: new THREE.Group(),
    ailerons: [new THREE.Group(), new THREE.Group()],
    rudders: [new THREE.Group()],
    plumeGroup: new THREE.Group(),
    shockDiamond: new THREE.Group(),
    reticleNear: new THREE.Mesh(),
    reticleFar: new THREE.Mesh(),
  };
  const enemy = {
    kind: 'xfoil',
    age: 0.02,
    spawnIngress: true,
    baseX: -7,
    baseScale: 1,
    hitFlash: 0,
    dying: false,
    fleeing: false,
    prevPos: new THREE.Vector3(-7, 8, -135),
    currPos: new THREE.Vector3(-7, 8, -135),
    prevQuat: new THREE.Quaternion(),
    currQuat: new THREE.Quaternion(),
    mesh: new THREE.Group(),
  };
  const ring = {
    age: 0.02,
    spawnIngress: true,
    prevPos: new THREE.Vector3(0, 7, -155),
    currPos: new THREE.Vector3(0, 7, -155),
    mesh: new THREE.Group(),
  };
  const arenas = {
    enemyPoolList: [{ activeCount: 1, activeIndices: [0], slots: [enemy] }],
    projectilePool: { activeCount: 0, activeIndices: [], slots: [] },
    ringPoolList: [{ activeCount: 1, activeIndices: [0], slots: [ring] }],
  };
  const camera = new THREE.PerspectiveCamera();

  applyInterpolatedTransforms({
    alpha: 1,
    liveTime: 1,
    state,
    kin,
    arwing,
    camera,
    orbitControls: { update() {} },
    sceneryList: [],
    speedLines: null,
    arenas,
  });
  assert.ok(
    enemy.mesh.position.z < -280,
    `newborn enemy should render near horizon, got ${enemy.mesh.position.z}`
  );
  assert.ok(
    enemy.mesh.position.y > 18,
    `newborn aerial enemy should dive from above, got ${enemy.mesh.position.y}`
  );
  assert.ok(enemy.mesh.scale.x < 0.75);
  assert.ok(ring.mesh.position.z < -280, `newborn ring should render near horizon, got ${ring.mesh.position.z}`);
  assert.ok(ring.mesh.scale.x < 0.7);

  // After ingress completes, render pose matches simulation exactly
  enemy.age = 0.8;
  ring.age = 0.8;
  applyInterpolatedTransforms({
    alpha: 1,
    liveTime: 2,
    state,
    kin,
    arwing,
    camera,
    orbitControls: { update() {} },
    sceneryList: [],
    speedLines: null,
    arenas,
  });
  assert.equal(enemy.mesh.position.z, -135);
  assert.equal(enemy.mesh.position.y, 8);
  assert.equal(enemy.mesh.scale.x, 1);
  assert.equal(ring.mesh.position.z, -155);
  assert.equal(ring.mesh.scale.x, 1);
});
