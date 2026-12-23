// @ts-check
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { BOSS_BEAM_SPEC, GRING_SPEC } from '../core/worldSpecs.js';
import { SHIP_HITBOX_PARTS } from './entityHitboxes.js';
import { emitSceneryHitboxes } from './sceneryHitboxSpecs.js';

/**
 * @typedef {Object} OOBBox
 * @property {THREE.Vector3} center World-space center.
 * @property {THREE.Quaternion} quat World orientation quaternion.
 * @property {THREE.Vector3[]} axes Orthonormal local axes `[X, Y, Z]`.
 * @property {number[]} half Half-extents `[hx, hy, hz]` (units).
 *
 * @typedef {Object} AABox
 * @property {number} cx Center X (units).
 * @property {number} cy Center Y (units).
 * @property {number} cz Center Z (units).
 * @property {number} hx Half-extent X (units).
 * @property {number} hy Half-extent Y (units).
 * @property {number} hz Half-extent Z (units).
 *
 * @typedef {Object} SatMtv
 * @property {number} bestScore Best SAT axis score (penetration + edge bias).
 * @property {number} minPen Minimum penetration depth tracked during OBB-AABB checks (units).
 * @property {number} pen Resolved penetration depth (units).
 * @property {number} nx Separation normal X.
 * @property {number} ny Separation normal Y.
 * @property {number} nz Separation normal Z.
 * @property {boolean} isEdge True if winning axis is a cross-product edge axis.
 *
 * @typedef {Object} ShipCompoundPart
 * @property {string} id Part identifier.
 * @property {string} group Structural group name.
 * @property {boolean} critical Critical core flag.
 * @property {number} damageScale Damage multiplier for this part.
 * @property {boolean} active Whether the part is currently attached and collidable.
 * @property {import('./entityHitboxes.js').ShipHitboxPartSpec} spec Static spec reference.
 * @property {THREE.Quaternion} localQuat Precomputed local rotation quaternion.
 * @property {OOBBox} localObb Ship-local oriented bounding box.
 * @property {OOBBox} obb World-space oriented bounding box.
 *
 * @typedef {Object} ShipCompoundObb
 * @property {OOBBox} broad World-space broadphase OBB enclosing all active parts.
 * @property {AABox} broadLocal Ship-local broadphase bounds enclosing all active parts.
 * @property {ShipCompoundPart[]} parts Compiled sub-part OBBs.
 */

/**
 * Fallback monolithic Arwing MK-IV hitbox dimensions (units) in ship-local space.
 * @type {Readonly<AABox>}
 */
export const SHIP_HITBOX = Object.freeze({ cx: 0, cy: 0.51, cz: -0.74, hx: 2.75, hy: 0.9, hz: 3.37 });

/**
 * Canonical combat collision radii and beam extents (units) derived from SSOT world specs.
 * @type {Readonly<{ enemyBoltRadius: number, playerBoltEnemyMargin: number, ringCollectRadius: number, ringHalfZ: number, beamLength: number, beamRadiusStandard: number, beamRadiusSerpentine: number }>}
 */
export const COMBAT_HITBOX = Object.freeze({
  enemyBoltRadius: 0.45,
  playerBoltEnemyMargin: 1.15,
  ringCollectRadius: GRING_SPEC.outerRadius,
  ringHalfZ: GRING_SPEC.halfZ,
  beamLength: BOSS_BEAM_SPEC.length,
  beamRadiusStandard: BOSS_BEAM_SPEC.goliath.hitRadius,
  beamRadiusSerpentine: BOSS_BEAM_SPEC.boa.hitRadius,
});

const SAT_EPS = 1e-6;
const CROSS_LEN_SQ_MIN = 1e-8;
const EDGE_BIAS = 1e-4;
/** Minimum half-extent (units) assigned to `broad` when all compound ship parts are inactive. */
const MIN_EMPTY_BROAD_HALF = 0.01;
/** Ray direction magnitude epsilon along an OBB axis for slab intersection. */
const RAY_DIR_EPS = 1e-8;
/** Minimum squared segment length (units^2) before treating segment as degenerate point. */
const SEG_LEN_SQ_MIN = 1e-10;
/** Yaw angle threshold (rad) below which a yaw-rotated box uses the fast AABB path. */
const YAW_ZERO_EPS = 1e-4;

const _qComb = new THREE.Quaternion();
const _qPart = new THREE.Quaternion();
const _vLoc = new THREE.Vector3();
const _ePart = new THREE.Euler(0, 0, 0, 'YXZ');
const _tmpExt = [0, 0, 0];
const _satD = { x: 0, y: 0, z: 0 };

const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const setAxes = (axes, q) => {
  axes[0].set(1, 0, 0).applyQuaternion(q);
  axes[1].set(0, 1, 0).applyQuaternion(q);
  axes[2].set(0, 0, 1).applyQuaternion(q);
};

/**
 * Allocates an axis-aligned oriented bounding box initialized at the origin.
 * @param {number} [hx=SHIP_HITBOX.hx] Half-extent X (units).
 * @param {number} [hy=SHIP_HITBOX.hy] Half-extent Y (units).
 * @param {number} [hz=SHIP_HITBOX.hz] Half-extent Z (units).
 * @returns {OOBBox}
 */
export const createOOBBox = (hx = SHIP_HITBOX.hx, hy = SHIP_HITBOX.hy, hz = SHIP_HITBOX.hz) => ({
  center: v3(),
  quat: new THREE.Quaternion(),
  axes: [v3(1, 0, 0), v3(0, 1, 0), v3(0, 0, 1)],
  half: [hx, hy, hz],
});

/**
 * Allocates a single monolithic OBB sized to {@link SHIP_HITBOX}.
 * @returns {OOBBox}
 */
export const createShipObb = () => createOOBBox(SHIP_HITBOX.hx, SHIP_HITBOX.hy, SHIP_HITBOX.hz);

/**
 * Allocates a center/half-extents axis-aligned box record.
 * @param {number} [cx=0]
 * @param {number} [cy=0]
 * @param {number} [cz=0]
 * @param {number} [hx=0.5]
 * @param {number} [hy=0.5]
 * @param {number} [hz=0.5]
 * @returns {AABox}
 */
export const createAABox = (cx = 0, cy = 0, cz = 0, hx = 0.5, hy = 0.5, hz = 0.5) => ({ cx, cy, cz, hx, hy, hz });

/**
 * Projects an OBB onto world X/Y/Z axes to compute its tight AABB half-extents (zero allocations).
 * @param {OOBBox} obb Source OBB.
 * @param {number[]} out Output 3-element `[ex, ey, ez]` buffer.
 * @returns {number[]} The `out` buffer.
 */
export function computeOobAabbExtents({ axes: [u0, u1, u2], half: [hx, hy, hz] }, out) {
  out[0] = Math.abs(u0.x) * hx + Math.abs(u1.x) * hy + Math.abs(u2.x) * hz;
  out[1] = Math.abs(u0.y) * hx + Math.abs(u1.y) * hy + Math.abs(u2.y) * hz;
  out[2] = Math.abs(u0.z) * hx + Math.abs(u1.z) * hy + Math.abs(u2.z) * hz;
  return out;
}

/**
 * Recomputes `c.broadLocal` and `c.broad.half` to enclose all currently active compound parts.
 * Uses module scratch `_tmpExt` (non-reentrant).
 * @param {ShipCompoundObb} c Compound ship OBB.
 * @returns {ShipCompoundObb} The mutated compound OBB.
 */
export function recomputeShipBroadBounds(c) {
  let [minX, minY, minZ, maxX, maxY, maxZ, any] = [
    Infinity,
    Infinity,
    Infinity,
    -Infinity,
    -Infinity,
    -Infinity,
    false,
  ];
  for (const p of c.parts) {
    if (!p.active) continue;
    any = true;
    const s = p.spec;
    computeOobAabbExtents(p.localObb, _tmpExt);
    minX = Math.min(minX, s.cx - _tmpExt[0]);
    maxX = Math.max(maxX, s.cx + _tmpExt[0]);
    minY = Math.min(minY, s.cy - _tmpExt[1]);
    maxY = Math.max(maxY, s.cy + _tmpExt[1]);
    minZ = Math.min(minZ, s.cz - _tmpExt[2]);
    maxZ = Math.max(maxZ, s.cz + _tmpExt[2]);
  }
  const b = c.broadLocal;
  b.cx = any ? (minX + maxX) * 0.5 : SHIP_HITBOX.cx;
  b.cy = any ? (minY + maxY) * 0.5 : SHIP_HITBOX.cy;
  b.cz = any ? (minZ + maxZ) * 0.5 : SHIP_HITBOX.cz;
  c.broad.half[0] = b.hx = any ? (maxX - minX) * 0.5 : MIN_EMPTY_BROAD_HALF;
  c.broad.half[1] = b.hy = any ? (maxY - minY) * 0.5 : MIN_EMPTY_BROAD_HALF;
  c.broad.half[2] = b.hz = any ? (maxZ - minZ) * 0.5 : MIN_EMPTY_BROAD_HALF;
  return c;
}
function compileShipPart(spec) {
  const localQuat = new THREE.Quaternion().setFromEuler(_ePart.set(spec.rx, spec.ry, spec.rz, 'YXZ'));
  const localObb = updateOOBBoxFromQuat(
    createOOBBox(spec.hx, spec.hy, spec.hz),
    v3(spec.cx, spec.cy, spec.cz),
    localQuat
  );
  const { id, group, critical, damageScale, hx, hy, hz } = spec;
  return {
    id,
    group,
    critical,
    damageScale,
    active: true,
    spec,
    localQuat,
    localObb,
    obb: createOOBBox(hx, hy, hz),
  };
}

/**
 * Builds a compiled compound OBB airframe from part specs (defaults to {@link SHIP_HITBOX_PARTS}).
 * @param {readonly import('./entityHitboxes.js').ShipHitboxPartSpec[]} [specs=SHIP_HITBOX_PARTS]
 * @returns {ShipCompoundObb}
 */
export function createShipCompoundObb(specs = SHIP_HITBOX_PARTS) {
  const src = Array.isArray(specs) && specs.length > 0 ? specs : SHIP_HITBOX_PARTS;
  return recomputeShipBroadBounds({
    broad: createShipObb(),
    broadLocal: { ...SHIP_HITBOX },
    parts: src.map(compileShipPart),
  });
}

/**
 * Replaces the active part specs on an existing compound OBB and refreshes broad bounds.
 * @param {ShipCompoundObb} c Target compound OBB.
 * @param {readonly import('./entityHitboxes.js').ShipHitboxPartSpec[]} specs New part specs.
 * @returns {ShipCompoundObb}
 */
export function setShipCompoundSpecs(c, specs) {
  if (!c || !Array.isArray(specs) || !specs.length) return c;
  c.parts.length = 0;
  for (const s of specs) c.parts.push(compileShipPart(s));
  return recomputeShipBroadBounds(c);
}

/**
 * Toggles collision participation for parts matching `idOrGroup` and updates broad bounds if changed.
 * @param {ShipCompoundObb} c Target compound OBB.
 * @param {string} idOrGroup Part `id` or structural `group` name.
 * @param {boolean} active New active state.
 * @returns {boolean} True if any part state changed.
 */
export function setShipCompoundPartActive(c, idOrGroup, active) {
  const next = Boolean(active);
  let changed = false;
  for (const p of c.parts) {
    if ((p.id === idOrGroup || p.group === idOrGroup) && p.active !== next) ((p.active = next), (changed = true));
  }
  if (changed) recomputeShipBroadBounds(c);
  return changed;
}

/**
 * Re-enables every part in a compound ship OBB and recomputes broadphase bounds.
 * @param {ShipCompoundObb} c Target compound OBB.
 * @returns {ShipCompoundObb}
 */
export function resetShipCompoundParts(c) {
  for (const p of c.parts) p.active = true;
  return recomputeShipBroadBounds(c);
}

/**
 * Updates an OBB's world center, normalized quaternion, and orthonormal axes (zero allocations).
 * @param {OOBBox} out Target OBB.
 * @param {THREE.Vector3} pos World origin position.
 * @param {THREE.Quaternion | null | undefined} quat World rotation quaternion.
 * @param {number} [cx=0] Local offset X (units).
 * @param {number} [cy=0] Local offset Y (units).
 * @param {number} [cz=0] Local offset Z (units).
 * @returns {OOBBox}
 */
export function updateOOBBoxFromQuat(out, pos, quat, cx = 0, cy = 0, cz = 0) {
  if (quat) out.quat.copy(quat).normalize();
  else out.quat.identity();
  if (cx || cy || cz) out.center.copy(pos).add(_vLoc.set(cx, cy, cz).applyQuaternion(out.quat));
  else out.center.copy(pos);
  setAxes(out.axes, out.quat);
  return out;
}
function combineShipQuats(att, roll) {
  if (att && roll) return _qComb.copy(att).multiply(roll).normalize();
  return att ? _qComb.copy(att).normalize() : roll ? _qComb.copy(roll).normalize() : _qComb.identity();
}

/**
 * Updates a monolithic ship OBB from attitude and barrel-roll quaternions (zero allocations).
 * @param {OOBBox} out Target ship OBB.
 * @param {THREE.Vector3} pos Ship world position.
 * @param {THREE.Quaternion | null | undefined} att Ship attitude quaternion.
 * @param {THREE.Quaternion | null | undefined} roll Ship roll-spin quaternion.
 * @returns {OOBBox}
 */
export const updateShipObbFromQuats = (out, pos, att, roll) =>
  updateOOBBoxFromQuat(out, pos, combineShipQuats(att, roll), SHIP_HITBOX.cx, SHIP_HITBOX.cy, SHIP_HITBOX.cz);

/**
 * Updates the broadphase OBB and all active sub-part OBBs of a compound ship airframe (zero allocations).
 * @param {ShipCompoundObb} c Compound ship OBB.
 * @param {THREE.Vector3} pos Ship world position.
 * @param {THREE.Quaternion | null | undefined} att Ship attitude quaternion.
 * @param {THREE.Quaternion | null | undefined} roll Ship roll-spin quaternion.
 * @returns {ShipCompoundObb}
 */
export function updateShipCompoundFromQuats(c, pos, att, roll) {
  const qShip = combineShipQuats(att, roll);
  const bl = c.broadLocal;
  updateOOBBoxFromQuat(c.broad, pos, qShip, bl.cx, bl.cy, bl.cz);
  for (const p of c.parts) {
    if (!p.active) continue;
    const s = p.spec;
    p.obb.center.copy(pos).add(_vLoc.set(s.cx, s.cy, s.cz).applyQuaternion(qShip));
    p.obb.quat.copy(_qPart.copy(qShip).multiply(p.localQuat).normalize());
    setAxes(p.obb.axes, _qPart);
  }
  return c;
}
const obbRad = ({ axes: [u0, u1, u2], half: [hx, hy, hz] }, ax, ay, az) =>
  Math.abs(u0.x * ax + u0.y * ay + u0.z * az) * hx +
  Math.abs(u1.x * ax + u1.y * ay + u1.z * az) * hy +
  Math.abs(u2.x * ax + u2.y * ay + u2.z * az) * hz;
function applySatAxis(d, rSum, ax, ay, az, isEdge, st, isAabb) {
  const proj = d.x * ax + d.y * ay + d.z * az;
  const ov = rSum - Math.abs(proj);
  if (ov < -SAT_EPS) return false;
  if (st) {
    const score = isEdge ? ov + EDGE_BIAS : ov;
    if (score < st.bestScore) {
      const s = proj >= 0 ? -1 : 1;
      st.bestScore = score;
      st.pen = ov > 0 ? ov : 0;
      if (isAabb) ((st.minPen = st.pen), (st.isEdge = isEdge));
      st.nx = ax * s;
      st.ny = ay * s;
      st.nz = az * s;
    }
  }
  return true;
}
const testAabbAxis = (d, obb, bhx, bhy, bhz, ax, ay, az, isEdge, st) =>
  applySatAxis(
    d,
    obbRad(obb, ax, ay, az) + Math.abs(ax) * bhx + Math.abs(ay) * bhy + Math.abs(az) * bhz,
    ax,
    ay,
    az,
    isEdge,
    st,
    true
  );
function testCrossAxis(d, obb, bhx, bhy, bhz, lx, ly, lz, st) {
  const lenSq = lx * lx + ly * ly + lz * lz;
  if (lenSq < CROSS_LEN_SQ_MIN) return true;
  if (!st) {
    const rSum = obbRad(obb, lx, ly, lz) + Math.abs(lx) * bhx + Math.abs(ly) * bhy + Math.abs(lz) * bhz;
    const dist = Math.abs(d.x * lx + d.y * ly + d.z * lz);
    return dist <= rSum || dist - rSum <= SAT_EPS * Math.sqrt(lenSq);
  }
  const inv = 1 / Math.sqrt(lenSq);
  return testAabbAxis(d, obb, bhx, bhy, bhz, lx * inv, ly * inv, lz * inv, true, st);
}
function setMtvAxis(m, ov, nx, ny, nz) {
  m.isEdge = false;
  m.bestScore = ov;
  m.minPen = m.pen = ov > 0 ? ov : 0;
  m.nx = nx;
  m.ny = ny;
  m.nz = nz;
}
function populateAxisMtv(m, ox, oy, oz, dx, dy, dz) {
  if (ox <= oy && ox <= oz) return setMtvAxis(m, ox, dx >= 0 ? -1 : 1, 0, 0);
  if (oy <= oz) return setMtvAxis(m, oy, 0, dy >= 0 ? -1 : 1, 0);
  setMtvAxis(m, oz, 0, 0, dz >= 0 ? -1 : 1);
}
/**
 * 15-axis SAT overlap test between an OBB and an AABB (zero allocations, non-reentrant).
 * Optionally populates `outMtv` with the Minimum Translation Vector pushing `obb` out of the AABB.
 * @param {OOBBox} obb Source OBB.
 * @param {number} cx AABB center X.
 * @param {number} cy AABB center Y.
 * @param {number} cz AABB center Z.
 * @param {number} bhx AABB half-extent X.
 * @param {number} bhy AABB half-extent Y.
 * @param {number} bhz AABB half-extent Z.
 * @param {SatMtv | null} [outMtv=null] Optional output MTV record.
 * @returns {boolean} True if overlapping.
 */
export function obbIntersectsAabb(obb, cx, cy, cz, bhx, bhy, bhz, outMtv = null) {
  const [dx, dy, dz] = [cx - obb.center.x, cy - obb.center.y, cz - obb.center.z];
  computeOobAabbExtents(obb, _tmpExt);
  const ox = _tmpExt[0] + bhx - Math.abs(dx);
  if (ox < -SAT_EPS) return false;
  const oy = _tmpExt[1] + bhy - Math.abs(dy);
  if (oy < -SAT_EPS) return false;
  const oz = _tmpExt[2] + bhz - Math.abs(dz);
  if (oz < -SAT_EPS) return false;
  ((_satD.x = dx), (_satD.y = dy), (_satD.z = dz));
  if (outMtv) populateAxisMtv(outMtv, ox, oy, oz, dx, dy, dz);
  for (let i = 0; i < 3; i++) {
    const u = obb.axes[i];
    if (
      !testAabbAxis(_satD, obb, bhx, bhy, bhz, u.x, u.y, u.z, false, outMtv) ||
      !testCrossAxis(_satD, obb, bhx, bhy, bhz, 0, -u.z, u.y, outMtv) ||
      !testCrossAxis(_satD, obb, bhx, bhy, bhz, u.z, 0, -u.x, outMtv) ||
      !testCrossAxis(_satD, obb, bhx, bhy, bhz, -u.y, u.x, 0, outMtv)
    )
      return false;
  }
  if (outMtv) outMtv.pen = outMtv.minPen;
  return true;
}
const testObbAxis = (d, a, b, ax, ay, az, isEdge, st) =>
  applySatAxis(d, obbRad(a, ax, ay, az) + obbRad(b, ax, ay, az), ax, ay, az, isEdge, st, false);

/**
 * 15-axis SAT overlap test between two OBBs (zero allocations, non-reentrant).
 * @param {OOBBox} obbA First OBB.
 * @param {OOBBox} obbB Second OBB.
 * @param {SatMtv | null} [outMtv=null] Optional MTV record pushing `obbA` out of `obbB`.
 * @returns {boolean} True if overlapping.
 */
export function obbIntersectsObb(obbA, obbB, outMtv = null) {
  _satD.x = obbB.center.x - obbA.center.x;
  _satD.y = obbB.center.y - obbA.center.y;
  _satD.z = obbB.center.z - obbA.center.z;
  const st = outMtv ? Object.assign(outMtv, { bestScore: Infinity, pen: 0, nx: 0, ny: 1, nz: 0 }) : null;
  for (let i = 0; i < 3; i++) {
    const [a, b] = [obbA.axes[i], obbB.axes[i]];
    if (
      !testObbAxis(_satD, obbA, obbB, a.x, a.y, a.z, false, st) ||
      !testObbAxis(_satD, obbA, obbB, b.x, b.y, b.z, false, st)
    )
      return false;
  }
  for (let i = 0; i < 3; i++) {
    const a = obbA.axes[i];
    for (let j = 0; j < 3; j++) {
      const b = obbB.axes[j];
      const [lx, ly, lz] = [a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x];
      const lenSq = lx * lx + ly * ly + lz * lz;
      if (lenSq < CROSS_LEN_SQ_MIN) continue;
      const inv = 1 / Math.sqrt(lenSq);
      if (!testObbAxis(_satD, obbA, obbB, lx * inv, ly * inv, lz * inv, true, st)) return false;
    }
  }
  return true;
}
/**
 * Overlap test between two AABBs, optionally computing the MTV pushing `a` out of `b`.
 * @param {AABox} a First AABB.
 * @param {AABox} b Second AABB.
 * @param {SatMtv | null} [outMtv=null] Optional output MTV record.
 * @returns {boolean} True if overlapping.
 */
export function aabbIntersectsAabb(a, b, outMtv = null) {
  const [dx, dy, dz] = [b.cx - a.cx, b.cy - a.cy, b.cz - a.cz];
  const ox = a.hx + b.hx - Math.abs(dx);
  if (ox < -SAT_EPS) return false;
  const oy = a.hy + b.hy - Math.abs(dy);
  if (oy < -SAT_EPS) return false;
  const oz = a.hz + b.hz - Math.abs(dz);
  if (oz < -SAT_EPS) return false;
  if (outMtv) populateAxisMtv(outMtv, ox, oy, oz, dx, dy, dz);
  return true;
}

/**
 * Closest-point overlap test between an OBB and a sphere (zero allocations).
 * @param {OOBBox} obb Source OBB.
 * @param {number} sx Sphere center X.
 * @param {number} sy Sphere center Y.
 * @param {number} sz Sphere center Z.
 * @param {number} radius Sphere radius (units).
 * @returns {boolean} True if intersecting.
 */
export function obbIntersectsSphere({ center, axes: [u0, u1, u2], half: [hx, hy, hz] }, sx, sy, sz, radius) {
  const [dx, dy, dz] = [sx - center.x, sy - center.y, sz - center.z];
  const [lx, ly, lz] = [
    dx * u0.x + dy * u0.y + dz * u0.z,
    dx * u1.x + dy * u1.y + dz * u1.z,
    dx * u2.x + dy * u2.y + dz * u2.z,
  ];
  const [rx, ry, rz] = [lx - clamp(lx, -hx, hx), ly - clamp(ly, -hy, hy), lz - clamp(lz, -hz, hz)];
  return rx * rx + ry * ry + rz * rz <= radius * radius + SAT_EPS;
}

/**
 * Kayjiya-Kay slab intersection returning entry parameter `t in [0, 1]` along segment `[p0, p1]`
 * against an OBB inflated by `radius`, or `-1` on miss (zero allocations).
 * @param {OOBBox} obb Target OBB.
 * @param {number} p0x Segment start X.
 * @param {number} p0y Segment start Y.
 * @param {number} p0z Segment start Z.
 * @param {number} p1x Segment end X.
 * @param {number} p1y Segment end Y.
 * @param {number} p1z Segment end Z.
 * @param {number} [radius=0] Minkowski inflation radius (units).
 * @returns {number} Normalized entry `t in [0, 1]`, or `-1` if disjoint.
 */
export function obbIntersectsSegmentT(obb, p0x, p0y, p0z, p1x, p1y, p1z, radius = 0) {
  const [s0x, s0y, s0z, abx, aby, abz] = [
    p0x - obb.center.x,
    p0y - obb.center.y,
    p0z - obb.center.z,
    p1x - p0x,
    p1y - p0y,
    p1z - p0z,
  ];
  let [tMin, tMax] = [0, 1];
  for (let i = 0; i < 3; i++) {
    const [u, halfE] = [obb.axes[i], obb.half[i] + radius];
    const [orig, dir] = [s0x * u.x + s0y * u.y + s0z * u.z, abx * u.x + aby * u.y + abz * u.z];
    if (Math.abs(dir) < RAY_DIR_EPS) {
      if (orig < -halfE - SAT_EPS || orig > halfE + SAT_EPS) return -1;
      continue;
    }
    const [r1, r2] = [(-halfE - orig) / dir, (halfE - orig) / dir];
    tMin = Math.max(tMin, Math.min(r1, r2));
    tMax = Math.min(tMax, Math.max(r1, r2));
    if (tMin > tMax + SAT_EPS) return -1;
  }
  return tMin <= 1 + SAT_EPS && tMax >= -SAT_EPS ? clamp(tMin, 0, 1) : -1;
}

/**
 * Boolean segment-vs-inflated-OBB intersection wrapper around {@link obbIntersectsSegmentT}.
 * @param {OOBBox} obb Target OBB.
 * @param {number} p0x Segment start X.
 * @param {number} p0y Segment start Y.
 * @param {number} p0z Segment start Z.
 * @param {number} p1x Segment end X.
 * @param {number} p1y Segment end Y.
 * @param {number} p1z Segment end Z.
 * @param {number} [r=0] Inflation radius (units).
 * @returns {boolean}
 */
export const obbIntersectsSegment = (obb, p0x, p0y, p0z, p1x, p1y, p1z, r = 0) =>
  obbIntersectsSegmentT(obb, p0x, p0y, p0z, p1x, p1y, p1z, r) >= 0;

/**
 * Swept-point / segment-vs-sphere distance test (zero allocations).
 * @param {number} p0x Segment start X.
 * @param {number} p0y Segment start Y.
 * @param {number} p0z Segment start Z.
 * @param {number} p1x Segment end X.
 * @param {number} p1y Segment end Y.
 * @param {number} p1z Segment end Z.
 * @param {number} cx Sphere center X.
 * @param {number} cy Sphere center Y.
 * @param {number} cz Sphere center Z.
 * @param {number} radius Sphere radius (units).
 * @returns {boolean} True if segment passes within `radius` of sphere center.
 */
export function segmentIntersectsSphere(p0x, p0y, p0z, p1x, p1y, p1z, cx, cy, cz, radius) {
  const [abx, aby, abz] = [p1x - p0x, p1y - p0y, p1z - p0z];
  const abLenSq = abx * abx + aby * aby + abz * abz;
  const t =
    abLenSq > SEG_LEN_SQ_MIN ? clamp(((cx - p0x) * abx + (cy - p0y) * aby + (cz - p0z) * abz) / abLenSq, 0, 1) : 0;
  const [dx, dy, dz] = [p0x + abx * t - cx, p0y + aby * t - cy, p0z + abz * t - cz];
  return dx * dx + dy * dy + dz * dz <= radius * radius + SAT_EPS;
}
const _yawObb = createOOBBox(1, 1, 1);

/**
 * Tests an OBB against a Y-axis-rotated box (`rotY` rad), taking the fast AABB path when `|rotY| < 1e-4`.
 * Uses module scratch `_yawObb` (non-reentrant).
 * @param {OOBBox} obb Target OBB.
 * @param {number} cx Box center X.
 * @param {number} cy Box center Y.
 * @param {number} cz Box center Z.
 * @param {number} hx Box half-extent X.
 * @param {number} hy Box half-extent Y.
 * @param {number} hz Box half-extent Z.
 * @param {number} [rotY=0] Yaw angle around +Y (rad).
 * @param {SatMtv | null} [outMtv=null] Optional MTV pushing `obb` out of the yaw box.
 * @returns {boolean} True if overlapping.
 */
export function obbIntersectsYawBox(obb, cx, cy, cz, hx, hy, hz, rotY = 0, outMtv = null) {
  if (!rotY || Math.abs(rotY) < YAW_ZERO_EPS) return obbIntersectsAabb(obb, cx, cy, cz, hx, hy, hz, outMtv);
  const [c, s] = [Math.cos(rotY), Math.sin(rotY)];
  _yawObb.center.set(cx, cy, cz);
  _yawObb.axes[0].set(c, 0, -s);
  _yawObb.axes[1].set(0, 1, 0);
  _yawObb.axes[2].set(s, 0, c);
  ((_yawObb.half[0] = hx), (_yawObb.half[1] = hy), (_yawObb.half[2] = hz));
  return obbIntersectsObb(obb, _yawObb, outMtv);
}

/**
 * Delegates world-space obstacle hitbox enumeration to {@link emitSceneryHitboxes}.
 * @param {import('./sceneryHitboxSpecs.js').SceneryPropLike} s Scenery prop.
 * @param {import('./sceneryHitboxSpecs.js').SceneryHitboxEmitFn} emit Box visitor callback.
 * @param {{ x: number, y: number, z: number }} [pos=s?.currPos] Optional world position override.
 * @returns {void}
 */
export const forEachObstacleHitbox = (s, emit, pos = s?.currPos) => emitSceneryHitboxes(s, emit, pos);
