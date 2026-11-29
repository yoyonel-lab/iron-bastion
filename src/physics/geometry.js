import * as THREE from 'three';
import { clamp } from '../core/math.js';
import {
  CORRIDOR_BOUND_X,
  CORRIDOR_MAX_REACH_Y,
  CORRIDOR_MIN_REACH_Y,
  CORRIDOR_REACH_X,
  ENEMY_HITBOXES,
  HIT_ZONE_ROLE,
  HIT_ZONE_SPEC,
  OBSTACLE_CLASS,
  OBSTACLE_CLASS_SPEC,
  SHIP_HITBOX_PARTS,
  computeEnemyWingFlap,
  emitSceneryHitboxes,
  forEachBossHitbox,
  forEachEnemyHitbox,
  getEnemyBroadphaseRadius,
  getEnemyHitboxProfile,
  getObstacleClassSpec,
  hasReachableObstacleHitbox,
  isObstacleBoxReachable,
} from './entityHitboxes.js';

export {
  CORRIDOR_BOUND_X,
  CORRIDOR_MAX_REACH_Y,
  CORRIDOR_MIN_REACH_Y,
  CORRIDOR_REACH_X,
  ENEMY_HITBOXES,
  HIT_ZONE_ROLE,
  HIT_ZONE_SPEC,
  OBSTACLE_CLASS,
  OBSTACLE_CLASS_SPEC,
  SHIP_HITBOX_PARTS,
  computeEnemyWingFlap,
  forEachBossHitbox,
  forEachEnemyHitbox,
  getEnemyBroadphaseRadius,
  getEnemyHitboxProfile,
  getObstacleClassSpec,
  isObstacleBoxReachable,
};

/**
 * Arwing MK-IV solid airframe bounding box in world coordinates (matching
 * `createArwingRig()` scaled by `0.68`, excluding thruster exhaust plumes,
 * wingtip contrails, and targeting reticles).
 */
export const SHIP_HITBOX = Object.freeze({
  cx: 0,
  cy: 0.37,
  cz: -0.92,
  hx: 3.64,
  hy: 0.76,
  hz: 2.92,
});

/** Canonical collision box parameters for static corridor scenery obstacles. */
export const OBSTACLE_HITBOX = Object.freeze({
  oilrig: Object.freeze({
    deckHalfX: 13.0,
    deckHalfZ: 9.5,
    deckHeight: 3.0,
    deckDamage: 16,
    legHalfXZ: 1.15,
    legDamage: 18,
  }),
  bridge: Object.freeze({
    deckHalfX: 26.0,
    deckHeight: 1.5,
    deckDamage: 16,
    pierHalfXZ: 2.05,
    pierDamage: 18,
    pylonHalfXZ: 0.72,
    pylonHalfY: 2.5,
    pylonOffsetY: 3.4,
  }),
  junglearch: Object.freeze({
    deckHalfX: 26.0,
    deckHeight: 2.1,
    deckDamage: 16,
    pierHalfXZ: 2.55,
    pierDamage: 18,
  }),
  butte: Object.freeze({
    ledgeHalfY: 1.5,
    ledgeRadiusMul: 1.12,
    midRadiusMul: 0.78,
    topRadiusMul: 0.44,
    damage: 18,
  }),
  boulder: Object.freeze({
    centerY: 1.15,
    halfX: 3.1,
    halfY: 1.35,
    halfZ: 2.75,
    damage: 14,
  }),
  raft: Object.freeze({
    centerY: 1.25,
    halfX: 1.8,
    halfY: 1.22,
    halfZ: 3.55,
    damage: 8,
  }),
  pirogue: Object.freeze({
    centerY: 0.9,
    halfX: 0.88,
    halfY: 0.85,
    halfZ: 3.95,
    damage: 7,
  }),
  snag: Object.freeze({
    mainHalfXZ: 0.65,
    sideHalfXZ: 0.45,
    sideOffsetX: 2.1,
    sideOffsetZ: -1.4,
    damage: 12,
  }),
  islet: Object.freeze({
    moundHalfXZ: 4.6,
    moundHalfY: 1.6,
    trunkHalfXZ: 0.55,
    trunkHalfY: 2.7,
    trunkCenterY: 5.9,
    crownHalfXZ: 3.2,
    crownHalfY: 1.1,
    crownCenterY: 9.7,
    damage: 16,
    trunkDamage: 12,
    crownDamage: 4,
  }),
  carbet: Object.freeze({
    hutOffsetX: -0.65,
    hutCenterY: 3.0,
    hutHalfX: 2.55,
    hutHalfY: 2.95,
    hutHalfZ: 3.25,
    jettyOffsetX: 3.3,
    jettyCenterY: 2.0,
    jettyHalfX: 1.85,
    jettyHalfY: 1.85,
    jettyHalfZ: 2.05,
    damage: 13,
    jettyDamage: 10,
  }),
  waterfall: Object.freeze({
    wallCenterX: 22.0,
    wallCenterY: 7.0,
    wallOffsetZ: -8.5,
    wallHalfX: 4.0,
    wallHalfY: 7.2,
    wallHalfZ: 11.0,
    damage: 18,
  }),
});

/** Normalized combat & trigger hitbox constants used across PhysicsEngine. */
export const COMBAT_HITBOX = Object.freeze({
  shipCoreRadius: 1.45,
  enemyBoltRadius: 0.45,
  playerBoltEnemyMargin: 1.15,
  ringCollectRadius: 3.6,
  bossShieldGenRadius: 4.6,
  bossCoreRadius: 4.8,
  bossBarbetteRadius: 2.6,
  beamRadiusStandard: 3.0,
  beamRadiusSerpentine: Math.sqrt(7.5),
  beamHitRadiusSqStandard: 9.0,
  beamHitRadiusSqSerpentine: 7.5,
});

const SAT_EPS = 1e-6;
const CROSS_LEN_SQ_MIN = 1e-8;
const EDGE_BIAS = 1e-4;

const _qCombined = new THREE.Quaternion();
const _qPartWorld = new THREE.Quaternion();
const _vLocalCenter = new THREE.Vector3();
const _eulerPart = new THREE.Euler(0, 0, 0, 'YXZ');
const _tmpExt = [0, 0, 0];

/** Allocates a reusable Oriented Bounding Box (OOBBox) struct. */
export function createOOBBox(hx = SHIP_HITBOX.hx, hy = SHIP_HITBOX.hy, hz = SHIP_HITBOX.hz) {
  return {
    center: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    axes: [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)],
    half: [hx, hy, hz],
  };
}

/** Allocates a reusable OOBBox sized for the player Arwing airframe. */
export function createShipObb() {
  return createOOBBox(SHIP_HITBOX.hx, SHIP_HITBOX.hy, SHIP_HITBOX.hz);
}

/** Recomputes the local broadphase AABB of a compound ship airframe from its currently active sub-OBBs. */
export function recomputeShipBroadBounds(compound) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let anyActive = false;

  for (let i = 0; i < compound.parts.length; i++) {
    const p = compound.parts[i];
    if (!p.active) continue;
    anyActive = true;
    const s = p.spec;
    computeOobAabbExtents(p.localObb, _tmpExt);
    minX = Math.min(minX, s.cx - _tmpExt[0]);
    maxX = Math.max(maxX, s.cx + _tmpExt[0]);
    minY = Math.min(minY, s.cy - _tmpExt[1]);
    maxY = Math.max(maxY, s.cy + _tmpExt[1]);
    minZ = Math.min(minZ, s.cz - _tmpExt[2]);
    maxZ = Math.max(maxZ, s.cz + _tmpExt[2]);
  }

  const b = compound.broadLocal;
  b.cx = anyActive ? (minX + maxX) * 0.5 : SHIP_HITBOX.cx;
  b.cy = anyActive ? (minY + maxY) * 0.5 : SHIP_HITBOX.cy;
  b.cz = anyActive ? (minZ + maxZ) * 0.5 : SHIP_HITBOX.cz;
  b.hx = anyActive ? (maxX - minX) * 0.5 : 0.01;
  b.hy = anyActive ? (maxY - minY) * 0.5 : 0.01;
  b.hz = anyActive ? (maxZ - minZ) * 0.5 : 0.01;
  compound.broad.half[0] = b.hx;
  compound.broad.half[1] = b.hy;
  compound.broad.half[2] = b.hz;
  return compound;
}

function compileShipPart(spec) {
  _eulerPart.set(spec.rx, spec.ry, spec.rz, 'YXZ');
  const localQuat = new THREE.Quaternion().setFromEuler(_eulerPart);
  const localObb = createOOBBox(spec.hx, spec.hy, spec.hz);
  updateOOBBoxFromQuat(localObb, new THREE.Vector3(spec.cx, spec.cy, spec.cz), localQuat);
  return {
    id: spec.id,
    group: spec.group,
    critical: spec.critical,
    damageScale: spec.damageScale,
    active: true,
    spec,
    localQuat,
    localObb,
    obb: createOOBBox(spec.hx, spec.hy, spec.hz),
  };
}

/** Allocates a reusable multi-OBB compound Arwing airframe with dynamic broadphase envelope (0 runtime alloc). */
export function createShipCompoundObb(specs = SHIP_HITBOX_PARTS) {
  const src = Array.isArray(specs) && specs.length > 0 ? specs : SHIP_HITBOX_PARTS;
  const parts = src.map(compileShipPart);
  const compound = {
    broad: createShipObb(),
    broadLocal: {
      cx: SHIP_HITBOX.cx,
      cy: SHIP_HITBOX.cy,
      cz: SHIP_HITBOX.cz,
      hx: SHIP_HITBOX.hx,
      hy: SHIP_HITBOX.hy,
      hz: SHIP_HITBOX.hz,
    },
    parts,
  };
  return recomputeShipBroadBounds(compound);
}

/** Dynamically replaces a compound Arwing airframe's OBB parts (e.g. after geometry change) and updates broadphase. */
export function setShipCompoundSpecs(compound, specs) {
  if (!compound || !Array.isArray(specs) || specs.length === 0) return compound;
  compound.parts.length = 0;
  for (let i = 0; i < specs.length; i++) compound.parts.push(compileShipPart(specs[i]));
  return recomputeShipBroadBounds(compound);
}

/** Enables or disables one or more compound Arwing parts by `id` or `group`, shrinking broadphase immediately. */
export function setShipCompoundPartActive(compound, idOrGroup, active) {
  const next = Boolean(active);
  let changed = false;
  for (let i = 0; i < compound.parts.length; i++) {
    const p = compound.parts[i];
    if ((p.id === idOrGroup || p.group === idOrGroup) && p.active !== next) {
      p.active = next;
      changed = true;
    }
  }
  if (changed) recomputeShipBroadBounds(compound);
  return changed;
}

/** Restores all compound Arwing sub-OBBs to active state. */
export function resetShipCompoundParts(compound) {
  for (let i = 0; i < compound.parts.length; i++) compound.parts[i].active = true;
  return recomputeShipBroadBounds(compound);
}

/** Allocates a reusable Axis-Aligned Bounding Box (AABox) struct. */
export function createAABox(cx = 0, cy = 0, cz = 0, hx = 0.5, hy = 0.5, hz = 0.5) {
  return { cx, cy, cz, hx, hy, hz };
}

/** Updates an OOBBox from world position, orientation quaternion, and optional local offset. */
export function updateOOBBoxFromQuat(out, pos, quat, cx = 0, cy = 0, cz = 0) {
  if (quat) out.quat.copy(quat).normalize();
  else out.quat.identity();

  if (cx !== 0 || cy !== 0 || cz !== 0) {
    _vLocalCenter.set(cx, cy, cz).applyQuaternion(out.quat);
    out.center.copy(pos).add(_vLocalCenter);
  } else {
    out.center.copy(pos);
  }
  out.axes[0].set(1, 0, 0).applyQuaternion(out.quat);
  out.axes[1].set(0, 1, 0).applyQuaternion(out.quat);
  out.axes[2].set(0, 0, 1).applyQuaternion(out.quat);
  return out;
}

function combineShipQuats(attQuat, rollQuat) {
  if (attQuat && rollQuat) _qCombined.copy(attQuat).multiply(rollQuat).normalize();
  else if (attQuat) _qCombined.copy(attQuat).normalize();
  else if (rollQuat) _qCombined.copy(rollQuat).normalize();
  else _qCombined.identity();
  return _qCombined;
}

/** Updates a reusable ship OBB from world position and attitude/roll quaternions. */
export function updateShipObbFromQuats(out, pos, attQuat, rollQuat) {
  const q = combineShipQuats(attQuat, rollQuat);
  return updateOOBBoxFromQuat(out, pos, q, SHIP_HITBOX.cx, SHIP_HITBOX.cy, SHIP_HITBOX.cz);
}

/** Updates the compound Arwing broadphase OBB and all active sub-OBBs in zero allocations. */
export function updateShipCompoundFromQuats(compound, pos, attQuat, rollQuat) {
  const qShip = combineShipQuats(attQuat, rollQuat);
  const bl = compound.broadLocal;
  updateOOBBoxFromQuat(compound.broad, pos, qShip, bl.cx, bl.cy, bl.cz);

  for (let i = 0; i < compound.parts.length; i++) {
    const p = compound.parts[i];
    if (!p.active) continue;
    const s = p.spec;
    _vLocalCenter.set(s.cx, s.cy, s.cz).applyQuaternion(qShip);
    p.obb.center.copy(pos).add(_vLocalCenter);
    _qPartWorld.copy(qShip).multiply(p.localQuat).normalize();
    p.obb.quat.copy(_qPartWorld);
    p.obb.axes[0].set(1, 0, 0).applyQuaternion(_qPartWorld);
    p.obb.axes[1].set(0, 1, 0).applyQuaternion(_qPartWorld);
    p.obb.axes[2].set(0, 0, 1).applyQuaternion(_qPartWorld);
  }
  return compound;
}

/** Computes world-space half-extents [ex, ey, ez] of the tight enclosing AABB of an OOBBox. */
export function computeOobAabbExtents(obb, outHalf) {
  const [u0, u1, u2] = obb.axes;
  const [hx, hy, hz] = obb.half;
  outHalf[0] = Math.abs(u0.x) * hx + Math.abs(u1.x) * hy + Math.abs(u2.x) * hz;
  outHalf[1] = Math.abs(u0.y) * hx + Math.abs(u1.y) * hy + Math.abs(u2.y) * hz;
  outHalf[2] = Math.abs(u0.z) * hx + Math.abs(u1.z) * hy + Math.abs(u2.z) * hz;
  return outHalf;
}

function testNormalizedAxis(d, obb, bhx, bhy, bhz, ax, ay, az, isEdge, state) {
  const proj = d.x * ax + d.y * ay + d.z * az;
  const dist = Math.abs(proj);
  const [u0, u1, u2] = obb.axes;
  const [hx, hy, hz] = obb.half;
  const rShip =
    Math.abs(u0.x * ax + u0.y * ay + u0.z * az) * hx +
    Math.abs(u1.x * ax + u1.y * ay + u1.z * az) * hy +
    Math.abs(u2.x * ax + u2.y * ay + u2.z * az) * hz;
  const rBox = Math.abs(ax) * bhx + Math.abs(ay) * bhy + Math.abs(az) * bhz;
  const overlap = rShip + rBox - dist;
  if (overlap < -SAT_EPS) return false;
  if (state) {
    const biased = isEdge ? overlap + EDGE_BIAS : overlap;
    if (biased < state.bestScore) {
      state.bestScore = biased;
      state.minPen = overlap > 0 ? overlap : 0;
      const sign = proj >= 0 ? -1 : 1;
      state.nx = ax * sign;
      state.ny = ay * sign;
      state.nz = az * sign;
      state.isEdge = isEdge;
    }
  }
  return true;
}

function testCrossAxis(d, obb, bhx, bhy, bhz, lx, ly, lz, state) {
  const lenSq = lx * lx + ly * ly + lz * lz;
  if (lenSq < CROSS_LEN_SQ_MIN) return true;
  if (!state) {
    const dist = Math.abs(d.x * lx + d.y * ly + d.z * lz);
    const [u0, u1, u2] = obb.axes;
    const [hx, hy, hz] = obb.half;
    const rSum =
      Math.abs(u0.x * lx + u0.y * ly + u0.z * lz) * hx +
      Math.abs(u1.x * lx + u1.y * ly + u1.z * lz) * hy +
      Math.abs(u2.x * lx + u2.y * ly + u2.z * lz) * hz +
      Math.abs(lx) * bhx +
      Math.abs(ly) * bhy +
      Math.abs(lz) * bhz;
    if (dist <= rSum) return true;
    return dist - rSum <= SAT_EPS * Math.sqrt(lenSq);
  }
  const invLen = 1 / Math.sqrt(lenSq);
  return testNormalizedAxis(d, obb, bhx, bhy, bhz, lx * invLen, ly * invLen, lz * invLen, true, state);
}

const _satDelta = { x: 0, y: 0, z: 0 };

function populateAxisMtv(outMtv, ox, oy, oz, dx, dy, dz) {
  outMtv.isEdge = false;
  if (ox <= oy && ox <= oz) {
    outMtv.bestScore = ox;
    outMtv.minPen = ox > 0 ? ox : 0;
    outMtv.pen = outMtv.minPen;
    outMtv.nx = dx >= 0 ? -1 : 1;
    outMtv.ny = 0;
    outMtv.nz = 0;
    return;
  }
  if (oy <= oz) {
    outMtv.bestScore = oy;
    outMtv.minPen = oy > 0 ? oy : 0;
    outMtv.pen = outMtv.minPen;
    outMtv.nx = 0;
    outMtv.ny = dy >= 0 ? -1 : 1;
    outMtv.nz = 0;
    return;
  }
  outMtv.bestScore = oz;
  outMtv.minPen = oz > 0 ? oz : 0;
  outMtv.pen = outMtv.minPen;
  outMtv.nx = 0;
  outMtv.ny = 0;
  outMtv.nz = dz >= 0 ? -1 : 1;
}

/**
 * Exact normalized 15-axis Separating Axis Theorem check between an OOBBox and world AABox.
 * Optionally populates `outMtv = { nx, ny, nz, pen, isEdge }` pushing the OOBBox out of the AABox.
 */
export function obbIntersectsAabb(obb, cx, cy, cz, bhx, bhy, bhz, outMtv = null) {
  const dx = cx - obb.center.x;
  const dy = cy - obb.center.y;
  const dz = cz - obb.center.z;
  const [u0, u1, u2] = obb.axes;
  const [hx, hy, hz] = obb.half;

  // World axes (also serves as O(1) enclosing-AABB broadphase reject)
  const ox = Math.abs(u0.x) * hx + Math.abs(u1.x) * hy + Math.abs(u2.x) * hz + bhx - Math.abs(dx);
  if (ox < -SAT_EPS) return false;
  const oy = Math.abs(u0.y) * hx + Math.abs(u1.y) * hy + Math.abs(u2.y) * hz + bhy - Math.abs(dy);
  if (oy < -SAT_EPS) return false;
  const oz = Math.abs(u0.z) * hx + Math.abs(u1.z) * hy + Math.abs(u2.z) * hz + bhz - Math.abs(dz);
  if (oz < -SAT_EPS) return false;

  _satDelta.x = dx;
  _satDelta.y = dy;
  _satDelta.z = dz;
  if (outMtv) populateAxisMtv(outMtv, ox, oy, oz, dx, dy, dz);

  for (let i = 0; i < 3; i++) {
    const u = obb.axes[i];
    if (!testNormalizedAxis(_satDelta, obb, bhx, bhy, bhz, u.x, u.y, u.z, false, outMtv)) return false;
    if (!testCrossAxis(_satDelta, obb, bhx, bhy, bhz, 0, -u.z, u.y, outMtv)) return false;
    if (!testCrossAxis(_satDelta, obb, bhx, bhy, bhz, u.z, 0, -u.x, outMtv)) return false;
    if (!testCrossAxis(_satDelta, obb, bhx, bhy, bhz, -u.y, u.x, 0, outMtv)) return false;
  }

  if (outMtv) outMtv.pen = outMtv.minPen;
  return true;
}

function testObbPairAxis(d, obbA, obbB, ax, ay, az, isEdge, state) {
  const proj = d.x * ax + d.y * ay + d.z * az;
  const dist = Math.abs(proj);
  const [a0, a1, a2] = obbA.axes;
  const [ahx, ahy, ahz] = obbA.half;
  const [b0, b1, b2] = obbB.axes;
  const [bhx, bhy, bhz] = obbB.half;
  const rA =
    Math.abs(a0.x * ax + a0.y * ay + a0.z * az) * ahx +
    Math.abs(a1.x * ax + a1.y * ay + a1.z * az) * ahy +
    Math.abs(a2.x * ax + a2.y * ay + a2.z * az) * ahz;
  const rB =
    Math.abs(b0.x * ax + b0.y * ay + b0.z * az) * bhx +
    Math.abs(b1.x * ax + b1.y * ay + b1.z * az) * bhy +
    Math.abs(b2.x * ax + b2.y * ay + b2.z * az) * bhz;
  const overlap = rA + rB - dist;
  if (overlap < -SAT_EPS) return false;
  if (state) {
    const biased = isEdge ? overlap + EDGE_BIAS : overlap;
    if (biased < state.bestScore) {
      state.bestScore = biased;
      state.pen = overlap > 0 ? overlap : 0;
      const sign = proj >= 0 ? -1 : 1;
      state.nx = ax * sign;
      state.ny = ay * sign;
      state.nz = az * sign;
    }
  }
  return true;
}

/** Exact normalized 15-axis SAT check between two OOBBoxes, with optional MTV pushing `obbA` out of `obbB`. */
export function obbIntersectsObb(obbA, obbB, outMtv = null) {
  _satDelta.x = obbB.center.x - obbA.center.x;
  _satDelta.y = obbB.center.y - obbA.center.y;
  _satDelta.z = obbB.center.z - obbA.center.z;

  const state = outMtv ? Object.assign(outMtv, { bestScore: Infinity, pen: 0, nx: 0, ny: 1, nz: 0 }) : null;
  for (let i = 0; i < 3; i++) {
    const a = obbA.axes[i];
    if (!testObbPairAxis(_satDelta, obbA, obbB, a.x, a.y, a.z, false, state)) return false;
    const b = obbB.axes[i];
    if (!testObbPairAxis(_satDelta, obbA, obbB, b.x, b.y, b.z, false, state)) return false;
  }

  for (let i = 0; i < 3; i++) {
    const a = obbA.axes[i];
    for (let j = 0; j < 3; j++) {
      const b = obbB.axes[j];
      const lx = a.y * b.z - a.z * b.y;
      const ly = a.z * b.x - a.x * b.z;
      const lz = a.x * b.y - a.y * b.x;
      const lenSq = lx * lx + ly * ly + lz * lz;
      if (lenSq < CROSS_LEN_SQ_MIN) continue;
      const invLen = 1 / Math.sqrt(lenSq);
      if (!testObbPairAxis(_satDelta, obbA, obbB, lx * invLen, ly * invLen, lz * invLen, true, state)) {
        return false;
      }
    }
  }
  return true;
}

/** Exact AABox vs AABox intersection test with optional MTV pushing `a` out of `b`. */
export function aabbIntersectsAabb(a, b, outMtv = null) {
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const dz = b.cz - a.cz;
  const ox = a.hx + b.hx - Math.abs(dx);
  if (ox < -SAT_EPS) return false;
  const oy = a.hy + b.hy - Math.abs(dy);
  if (oy < -SAT_EPS) return false;
  const oz = a.hz + b.hz - Math.abs(dz);
  if (oz < -SAT_EPS) return false;

  if (outMtv) populateAxisMtv(outMtv, ox, oy, oz, dx, dy, dz);
  return true;
}

/** Exact OOBBox vs Sphere intersection test via closest-point clamping in OBB local space. */
export function obbIntersectsSphere(obb, sx, sy, sz, radius) {
  const dx = sx - obb.center.x;
  const dy = sy - obb.center.y;
  const dz = sz - obb.center.z;
  const [u0, u1, u2] = obb.axes;
  const [hx, hy, hz] = obb.half;

  const lx = dx * u0.x + dy * u0.y + dz * u0.z;
  const ly = dx * u1.x + dy * u1.y + dz * u1.z;
  const lz = dx * u2.x + dy * u2.y + dz * u2.z;

  const rx = lx - clamp(lx, -hx, hx);
  const ry = ly - clamp(ly, -hy, hy);
  const rz = lz - clamp(lz, -hz, hz);
  return rx * rx + ry * ry + rz * rz <= radius * radius + SAT_EPS;
}

/**
 * Exact segment [p0, p1] vs expanded OOBBox slab intersection test (anti-tunneling).
 * Returns parametric entry `t` in `[0, 1]` on hit, or `-1` if separated.
 */
export function obbIntersectsSegmentT(obb, p0x, p0y, p0z, p1x, p1y, p1z, radius = 0) {
  const s0x = p0x - obb.center.x;
  const s0y = p0y - obb.center.y;
  const s0z = p0z - obb.center.z;
  const abx = p1x - p0x;
  const aby = p1y - p0y;
  const abz = p1z - p0z;

  let tMin = 0;
  let tMax = 1;
  for (let i = 0; i < 3; i++) {
    const u = obb.axes[i];
    const halfE = obb.half[i] + radius;
    const orig = s0x * u.x + s0y * u.y + s0z * u.z;
    const dir = abx * u.x + aby * u.y + abz * u.z;
    if (Math.abs(dir) < 1e-8) {
      if (orig < -halfE - SAT_EPS || orig > halfE + SAT_EPS) return -1;
      continue;
    }
    const invD = 1 / dir;
    const raw1 = (-halfE - orig) * invD;
    const raw2 = (halfE - orig) * invD;
    tMin = Math.max(tMin, Math.min(raw1, raw2));
    tMax = Math.min(tMax, Math.max(raw1, raw2));
    if (tMin > tMax + SAT_EPS) return -1;
  }
  if (tMin <= 1 + SAT_EPS && tMax >= -SAT_EPS) return clamp(tMin, 0, 1);
  return -1;
}

/** Exact segment [p0, p1] vs expanded OOBBox slab intersection test (anti-tunneling). */
export function obbIntersectsSegment(obb, p0x, p0y, p0z, p1x, p1y, p1z, radius = 0) {
  return obbIntersectsSegmentT(obb, p0x, p0y, p0z, p1x, p1y, p1z, radius) >= 0;
}

/** Exact segment [p0, p1] vs Sphere intersection test (zero tunneling for fast projectiles). */
export function segmentIntersectsSphere(p0x, p0y, p0z, p1x, p1y, p1z, cx, cy, cz, radius) {
  const abx = p1x - p0x;
  const aby = p1y - p0y;
  const abz = p1z - p0z;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  const acx = cx - p0x;
  const acy = cy - p0y;
  const acz = cz - p0z;
  const t = abLenSq > 1e-10 ? clamp((acx * abx + acy * aby + acz * abz) / abLenSq, 0, 1) : 0;
  const dx = p0x + abx * t - cx;
  const dy = p0y + aby * t - cy;
  const dz = p0z + abz * t - cz;
  return dx * dx + dy * dy + dz * dz <= radius * radius + SAT_EPS;
}

const _yawObb = createOOBBox(1, 1, 1);

/**
 * Exact OOBBox vs yaw-rotated box intersection check (zero allocation).
 * Fast-paths to `obbIntersectsAabb` when `|rotY| < 1e-4`, otherwise uses 15-axis OBB-OBB SAT.
 */
export function obbIntersectsYawBox(obb, cx, cy, cz, hx, hy, hz, rotY = 0, outMtv = null) {
  if (!rotY || Math.abs(rotY) < 1e-4) {
    return obbIntersectsAabb(obb, cx, cy, cz, hx, hy, hz, outMtv);
  }
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  _yawObb.center.set(cx, cy, cz);
  _yawObb.axes[0].set(c, 0, -s);
  _yawObb.axes[1].set(0, 1, 0);
  _yawObb.axes[2].set(s, 0, c);
  _yawObb.half[0] = hx;
  _yawObb.half[1] = hy;
  _yawObb.half[2] = hz;
  return obbIntersectsObb(obb, _yawObb, outMtv);
}

/** Emits each corridor-reachable solid world-space box of a scenery obstacle. */
export function forEachObstacleHitbox(s, emit, pos = s?.currPos) {
  emitSceneryHitboxes(s, emit, pos, OBSTACLE_HITBOX);
}

/** O(1) cached SSOT check: true iff scenery prop `s` intersects the reachable corridor Ω. */
export function isObstacleReachable(s) {
  return hasReachableObstacleHitbox(s, OBSTACLE_HITBOX);
}
