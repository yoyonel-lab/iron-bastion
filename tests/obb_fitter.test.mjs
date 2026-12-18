import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  convexHull2D,
  polygonArea2D,
  minAreaRect2D,
  fitObbFromPoints,
  fitMultiObbFromPoints,
  fitMultiObbFromTriangles,
  mirrorObbX,
} from '../src/core/obbFitter.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import {
  computeArwingHitboxParts,
  computeBroadphaseFromParts,
  extractArwingPartTriangles,
} from '../src/entities/arwingHitboxes.js';
import { computeAllEnemyHitboxProfiles } from '../src/entities/enemyHitboxes.js';
import { computeAllSceneryHitboxProfiles } from '../src/entities/sceneryHitboxes.js';
import { attachBossAutoHitboxes } from '../src/entities/bossHitboxes.js';
import { SHIP_HITBOX, createShipCompoundObb, setShipCompoundSpecs } from '../src/physics/geometry.js';
import { BOSS_AUTO_HITBOXES, SHIP_HITBOX_PARTS } from '../src/physics/entityHitboxes.js';
import { ENEMY_HITBOXES } from '../src/physics/enemyHitboxes.js';
import { SCENERY_HITBOX_PROFILES, SCENERY_BROADPHASE } from '../src/physics/sceneryHitboxSpecs.js';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';

test('obbFitter: convexHull2D, polygonArea2D, and Rotating Calipers minAreaRect2D recover rotated rectangle', () => {
  assert.deepEqual(convexHull2D([]), []);
  assert.deepEqual(convexHull2D([[1, 2]]), [[1, 2]]);
  assert.equal(
    polygonArea2D([
      [0, 0],
      [1, 0],
    ]),
    0
  );

  // Build a 4x1 rectangle rotated by 30 deg with interior noise points
  const ang = Math.PI / 6;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const raw = [];
  for (const [u, v] of [
    [-2, -0.5],
    [2, -0.5],
    [2, 0.5],
    [-2, 0.5],
    [0, 0],
    [0.5, 0.1],
    [-0.8, -0.2],
  ]) {
    raw.push([u * c - v * s + 3, u * s + v * c - 1]);
  }
  const hull = convexHull2D(raw);
  assert.equal(hull.length, 4);
  assert.ok(Math.abs(polygonArea2D(hull) - 4.0) < 1e-6);

  const rect = minAreaRect2D(raw);
  assert.ok(Math.abs(rect.area - 4.0) < 1e-5);
  assert.ok(Math.abs(rect.centerU - 3.0) < 1e-5);
  assert.ok(Math.abs(rect.centerV + 1.0) < 1e-5);
  assert.ok(rect.fillRatio > 0.999);

  // Degenerate inputs handled cleanly
  assert.equal(minAreaRect2D([]).area, 0);
  assert.equal(minAreaRect2D([[5, 6]]).centerU, 5);
});

test('obbFitter: fitObbFromPoints & fitMultiObbFromPoints split L-shape / swept trapezoid with lower volume', () => {
  const emptyObb = fitObbFromPoints([]);
  assert.ok(emptyObb.hx > 0 && emptyObb.volume === 0);

  // Build an L-shaped 3D point cloud (low single-box fillRatio)
  const pts = [];
  for (let x = 0; x <= 2.0; x += 0.2) {
    for (let z = 0; z <= 0.4; z += 0.2) pts.push([x, 0, z], [x, 0.2, z]);
  }
  for (let x = 0; x <= 0.4; x += 0.2) {
    for (let z = 0.4; z <= 2.0; z += 0.2) pts.push([x, 0, z], [x, 0.2, z]);
  }
  const single = fitObbFromPoints(pts, { fitYaw: true, fitRoll: true });
  const multi = fitMultiObbFromPoints(pts, {
    fitYaw: true,
    fitRoll: true,
    maxBoxes: 2,
    orientedSplit: true,
    targetFillRatio: 0.9,
    minGain: 0.08,
    trim: { xLow: 0, xHigh: 0 },
  });
  assert.equal(multi.length, 2);
  const multiVol = multi.reduce((acc, b) => acc + b.volume, 0);
  assert.ok(multiVol < single.volume * 0.85, `expected split volume ${multiVol} < single ${single.volume}`);

  const mirrored = mirrorObbX({ cx: 1.5, cy: 0.2, cz: 0.8, hx: 0.5, hy: 0.1, hz: 0.4, rx: 0, ry: -0.4, rz: 0.15 });
  assert.equal(mirrored.cx, -1.5);
  assert.equal(mirrored.ry, 0.4);
  assert.equal(mirrored.rz, -0.15);
});

test('obbFitter: fitMultiObbFromTriangles handles empty input & Sutherland-Hodgman clips cleanly', () => {
  const empty = fitMultiObbFromTriangles([]);
  assert.equal(empty.length, 1);

  // Right trapezoid mesh in XZ extruded slightly in Y
  const tris = [
    [
      [0, 0, 0],
      [2, 0, 0.5],
      [2, 0, 1.0],
    ],
    [
      [0, 0, 0],
      [2, 0, 1.0],
      [0, 0, 2.0],
    ],
    [
      [0, 0.2, 0],
      [2, 0.2, 0.5],
      [2, 0.2, 1.0],
    ],
    [
      [0, 0.2, 0],
      [2, 0.2, 1.0],
      [0, 0.2, 2.0],
    ],
  ];
  const res = fitMultiObbFromTriangles(tris, {
    maxBoxes: 2,
    splitAxis: 0,
    targetFillRatio: 0.95,
    minGain: 0.05,
    trim: { xLow: 0.01, xHigh: 0.01 },
  });
  assert.ok(res.length >= 1 && res.length <= 2);
});

function isPointInAnyObb(pt, compiled, v) {
  for (const co of compiled) {
    v.set(pt[0], pt[1], pt[2]).sub(co.c).applyQuaternion(co.invQ);
    if (Math.abs(v.x) <= co.s.hx + 0.005 && Math.abs(v.y) <= co.s.hy + 0.005 && Math.abs(v.z) <= co.s.hz + 0.005) {
      return true;
    }
  }
  return false;
}

function measureContainment(trisByPart, specs) {
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const compiled = specs.map((s) => ({
    s,
    invQ: new THREE.Quaternion().setFromEuler(euler.set(s.rx, s.ry, s.rz, 'YXZ')).invert(),
    c: new THREE.Vector3(s.cx, s.cy, s.cz),
  }));
  const v = new THREE.Vector3();
  let total = 0;
  let inside = 0;
  for (const tris of Object.values(trisByPart)) {
    for (const tri of tris) {
      for (const pt of tri) {
        total++;
        if (isPointInAnyObb(pt, compiled, v)) inside++;
      }
    }
  }
  return inside / total;
}

test('arwingHitboxes: zero drift against SHIP_HITBOX_PARTS / SHIP_HITBOX and >=95% real vertex containment', () => {
  // Null rig & non-indexed geometry edge cases
  assert.equal(extractArwingPartTriangles(null).core.length, 0);
  const nonIdxGeo = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  const count = nonIdxGeo.attributes.position.count;
  nonIdxGeo.setAttribute('aPartId', new THREE.BufferAttribute(new Float32Array(count), 1));
  const dummyPivot = new THREE.Group();
  dummyPivot.add(new THREE.Mesh(nonIdxGeo, new THREE.MeshBasicMaterial()));
  assert.ok(computeArwingHitboxParts({ rollSpinPivot: dummyPivot }, 1.0).length >= 1);

  const rig = createArwingRig();
  const computedParts = computeArwingHitboxParts(rig, 0.68);
  const computedBroad = computeBroadphaseFromParts(computedParts);

  // Zero drift between real ArwingRig BufferGeometry and static headless SSOT
  assert.deepEqual(
    computedParts,
    SHIP_HITBOX_PARTS,
    'SHIP_HITBOX_PARTS drifted from ArwingRig geometry — run `task hitboxes:sync`'
  );
  assert.deepEqual(
    computedBroad,
    SHIP_HITBOX,
    'SHIP_HITBOX broadphase drifted from ArwingRig geometry — run `task hitboxes:sync`'
  );

  // Dynamic runtime swap via setShipCompoundSpecs works cleanly
  const compound = createShipCompoundObb();
  setShipCompoundSpecs(compound, computedParts);
  assert.equal(compound.parts.length, computedParts.length);

  // Empirical containment audit against every real Arwing vertex
  const trisByPart = extractArwingPartTriangles(rig, 0.68);
  const containment = measureContainment(trisByPart, computedParts);
  assert.ok(
    containment >= 0.95,
    `expected >= 95% Arwing vertex containment, got ${(containment * 100).toFixed(1)}%`
  );
});

test('enemyHitboxes & sceneryHitboxes & bossHitboxes: zero drift vs SSOT and full dynamic boss derivation', () => {
  const enemies = computeAllEnemyHitboxProfiles();
  for (const key of Object.keys(enemies)) {
    assert.ok(ENEMY_HITBOXES[key], `missing ENEMY_HITBOXES[${key}]`);
    assert.equal(ENEMY_HITBOXES[key].broadRadius, enemies[key].broadRadius, `enemy broadRadius drift on ${key}`);
    assert.equal(ENEMY_HITBOXES[key].parts.length, enemies[key].parts.length, `enemy part count drift on ${key}`);
  }

  const scenery = computeAllSceneryHitboxProfiles();
  assert.deepEqual(
    scenery.profiles,
    SCENERY_HITBOX_PROFILES,
    'SCENERY_HITBOX_PROFILES drifted from 3D prototypes — run `task hitboxes:sync`'
  );
  assert.deepEqual(
    scenery.broadphase,
    SCENERY_BROADPHASE,
    'SCENERY_BROADPHASE drifted from 3D prototypes — run `task hitboxes:sync`'
  );

  // Boss auto-hitboxes cover all 3 bosses dynamically with zero drift vs precomputed SSOT
  assert.equal(attachBossAutoHitboxes(null), null);
  const g = createHeadlessGame({ seed: 0x42 });
  const bossEntries = [
    ['ironBastion', g.boss],
    ['canyonGoliath', g.canyonBoss],
    ['amazonBoa', g.boaBoss],
  ];
  for (const [key, b] of bossEntries) {
    assert.equal(b.autoHitboxes, BOSS_AUTO_HITBOXES[key], `${key} should attach precomputed BOSS_AUTO_HITBOXES`);
    const ah = attachBossAutoHitboxes(b);
    assert.ok(ah && ah.core && ah.shutterL && ah.shutterR);
    assert.ok(ah.shieldGens.length >= 3 && ah.barbettes.length >= 4);
    assert.deepEqual(
      ah,
      BOSS_AUTO_HITBOXES[key],
      `BOSS_AUTO_HITBOXES.${key} drifted — run \`task hitboxes:sync\``
    );
  }
  assert.ok(g.boss.autoHitboxes.armor.length >= 4);
  assert.ok(g.canyonBoss.autoHitboxes.armor.length >= 9);
  assert.ok(g.boaBoss.autoHitboxes.boaParts?.spineProto?.hx > 1.5);
});

test('SSOT worldSpecs & Lots R1-R4 invariants: rotated muzzles, boss beams 130u, G-Ring 3.6u, enemy radius, auto boss shadow proxies', async () => {
  const { ARWING_ANCHORS, ARWING_SCALE, BOSS_BEAM_SPEC, CORRIDOR_BOUNDS, GRING_SPEC } =
    await import('../src/core/worldSpecs.js');
  const { COMBAT_HITBOX } = await import('../src/physics/geometry.js');
  const { getEnemyBroadphaseRadius } = await import('../src/physics/enemyHitboxes.js');
  const { buildShadowProxyFromAutoHitboxes } = await import('../src/graphics/bossShadows.js');
  const { AMAZON_RIVER_SPEC, getAmazonRiverBounds } = await import('../src/core/waterSurface.js');
  const { BIOME_LIGHTING_PALETTE } = await import('../src/graphics/palette.js');

  // P0-2: Boss beam length & radii unified across render & physics
  assert.equal(BOSS_BEAM_SPEC.length, 130);
  assert.equal(COMBAT_HITBOX.beamLength, 130);
  assert.equal(COMBAT_HITBOX.beamRadiusStandard, BOSS_BEAM_SPEC.goliath.hitRadius);
  assert.equal(COMBAT_HITBOX.beamRadiusSerpentine, BOSS_BEAM_SPEC.boa.hitRadius);
  assert.equal(COMBAT_HITBOX.ringCollectRadius, GRING_SPEC.outerRadius);
  assert.ok(CORRIDOR_BOUNDS.boundX === 26 && CORRIDOR_BOUNDS.plateauY === 14);
  assert.ok(ARWING_SCALE === 0.68 && ARWING_ANCHORS.muzzleWing[0] > 1.0);
  assert.ok(AMAZON_RIVER_SPEC.baseHalfW === 15.5 && getAmazonRiverBounds(0).halfWidth === 15.5);
  assert.ok(BIOME_LIGHTING_PALETTE[1].sun && BIOME_LIGHTING_PALETTE[3].hemiGround);

  // P0-1: Twin lasers rotate with ship roll/banking quaternion (90 deg roll -> vertical spread, not horizontal)
  const { GAME_EVENT } = await import('../src/core/gameFsm.js');
  const g = createHeadlessGame({ seed: 0x99 });
  g.sim.startMission(false);
  g.sim.fsm.dispatch(GAME_EVENT.INTRO_COMPLETE);
  g.state.weaponTier = 2;
  g.kin.shipPos.set(0, 10, 0);
  g.state.rollTimer = 0.25;
  g.state.rollDir = 1;
  g.kin.rollAngle = Math.PI / 2;
  g.state.fireHeld = true;
  g.state.fireCooldown = 0;
  g.sim.stepPhysics(1 / 60);
  const activeBolts = [];
  for (let i = 0; i < g.arenas.projectilePool.activeCount; i++) {
    const p = g.arenas.projectilePool.slots[g.arenas.projectilePool.activeIndices[i]];
    if (p.fromPlayer) activeBolts.push(p);
  }
  assert.equal(activeBolts.length, 2);
  const dy = Math.abs(activeBolts[0].currPos.y - activeBolts[1].currPos.y);
  const dx = Math.abs(activeBolts[0].currPos.x - activeBolts[1].currPos.x);
  const span = Math.hypot(dx, dy);
  const expectedSpan = 2 * ARWING_ANCHORS.muzzleWing[0] * ARWING_SCALE;
  assert.ok(
    dy > 1.2 && Math.abs(span - expectedSpan) < 0.05,
    `rolled T2 bolts must rotate rigidly (span=${span.toFixed(2)} vs ${expectedSpan.toFixed(2)}, dy=${dy.toFixed(2)})`
  );

  // P0-3: Enemy slot.radius matches getEnemyBroadphaseRadius across all 9 pools
  for (const pool of Object.values(g.arenas.enemyPools)) {
    for (const slot of pool.slots) {
      assert.equal(slot.radius, getEnemyBroadphaseRadius(slot), `slot.radius drift on ${slot.kind}`);
    }
  }

  // P1-4: Boss shadow proxy built from autoHitboxes covers real Bastion steel hull (> 18u wide, > 45u long)
  const bastionProxy = buildShadowProxyFromAutoHitboxes(g.boss.autoHitboxes, 'carrierHull', 0.9);
  assert.ok(bastionProxy && bastionProxy.boundingBox);
  const bSize = bastionProxy.boundingBox.getSize(new THREE.Vector3());
  assert.ok(
    bSize.x > 18 && bSize.z > 45,
    `Bastion auto shadow proxy too small: ${bSize.x.toFixed(1)}x${bSize.z.toFixed(1)}`
  );
  bastionProxy.dispose();
  assert.equal(buildShadowProxyFromAutoHitboxes(null, 'carrierHull'), null);
});
