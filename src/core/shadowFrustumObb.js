// @ts-check
import * as THREE from 'three';

/**
 * 2D point in light-plane `(u, v)` coordinates (meters).
 * @typedef {{ u: number, v: number }} LightPoint2D
 */

/**
 * Orthonormal directional-light basis vectors in world space.
 * @typedef {{ uRight: THREE.Vector3, vUp: THREE.Vector3, zBack: THREE.Vector3 }} LightBasis
 */

/**
 * Oriented 2D bounding box in rotated light-plane UV space returned by {@link computeMinAreaObb2D}.
 * @typedef {Object} LightObb2D
 * @property {number} angle Rotation angle in radians in the `(u, v)` light plane.
 * @property {number} uMin Minimum rotated U coordinate (meters).
 * @property {number} uMax Maximum rotated U coordinate (meters).
 * @property {number} vMin Minimum rotated V coordinate (meters).
 * @property {number} vMax Maximum rotated V coordinate (meters).
 * @property {number} spanU Extent along rotated U (`>= 1e-4`, meters).
 * @property {number} spanV Extent along rotated V (`>= 1e-4`, meters).
 * @property {number} axisAlignedArea Unrotated (`angle = 0`) AABB area in `(u, v)` (m^2).
 * @property {number} obbArea Selected oriented rectangle area `spanU * spanV` (m^2).
 */

const MIN_SPAN = 1e-4;
const cross2D = (o, a, b) => (a.u - o.u) * (b.v - o.v) - (a.v - o.v) * (b.u - o.u);

/**
 * Computes the counter-clockwise 2D convex hull of `{ u, v }` light-plane points via Andrew's monotone chain.
 * Collapses degenerate coincident inputs (`>= 3` points) to a single-element `[pts[0]]` array.
 * @param {LightPoint2D[]} points
 * @returns {LightPoint2D[]}
 */
export function computeConvexHull2D(points) {
  if (!Array.isArray(points) || points.length <= 2) return points ? points.slice() : [];
  const pts = points.map((p) => ({ u: p.u, v: p.v })).sort((a, b) => (a.u !== b.u ? a.u - b.u : a.v - b.v));
  const lower = [];
  for (let i = 0; i < pts.length; i++) {
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], pts[i]) <= 0)
      lower.pop();
    lower.push(pts[i]);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], pts[i]) <= 0)
      upper.pop();
    upper.push(pts[i]);
  }
  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  return hull.length ? hull : [pts[0]];
}

function projectHullOnAngle(hull, angle) {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  let uMin = Infinity,
    uMax = -Infinity,
    vMin = Infinity,
    vMax = -Infinity;
  for (let i = 0; i < hull.length; i++) {
    const u = hull[i].u * c + hull[i].v * s;
    const v = -hull[i].u * s + hull[i].v * c;
    uMin = Math.min(uMin, u);
    uMax = Math.max(uMax, u);
    vMin = Math.min(vMin, v);
    vMax = Math.max(vMax, v);
  }
  const spanU = Math.max(MIN_SPAN, uMax - uMin);
  const spanV = Math.max(MIN_SPAN, vMax - vMin);
  return { angle, uMin, uMax, vMin, vMax, spanU, spanV, area: spanU * spanV };
}

function scoreBox(box, targetAspect) {
  const texU = box.spanU / Math.max(0.1, targetAspect);
  return box.area * (0.75 + 0.25 * (Math.max(texU, box.spanV) / Math.max(MIN_SPAN, Math.min(texU, box.spanV))));
}

/**
 * Finds the minimum aspect-weighted oriented 2D bounding box in light UV space using rotating calipers.
 * Weights `area` by `(0.75 + 0.25 * maxAspectRatio)` relative to `targetAspect` (`width / height`)
 * to prevent extreme texel stretching on square/rectangular shadow maps.
 * @param {LightPoint2D[]} points Light-plane projected vertices.
 * @param {number} [targetAspect=1.0] Shadow-map width-to-height aspect ratio.
 * @returns {LightObb2D}
 */
export function computeMinAreaObb2D(points, targetAspect = 1.0) {
  const hull = computeConvexHull2D(points);
  const aa = projectHullOnAngle(hull, 0);
  if (hull.length < 3) return { ...aa, axisAlignedArea: aa.area, obbArea: aa.area };
  let best = aa;
  let bestScore = scoreBox(aa, targetAspect);
  const tryAngle = (ang) => {
    const cand = projectHullOnAngle(hull, ang);
    const sc = scoreBox(cand, targetAspect);
    if (sc < bestScore) {
      best = cand;
      bestScore = sc;
    }
  };
  tryAngle(Math.PI * 0.5);
  for (let i = 0; i < hull.length; i++) {
    const [a, b] = [hull[i], hull[(i + 1) % hull.length]];
    const [du, dv] = [b.u - a.u, b.v - a.v];
    if (du * du + dv * dv < 1e-8) continue;
    const edgeAngle = Math.atan2(dv, du);
    tryAngle(edgeAngle);
    tryAngle(edgeAngle + Math.PI * 0.5);
  }
  const { angle, uMin, uMax, vMin, vMax, spanU, spanV, area } = best;
  return { angle, uMin, uMax, vMin, vMax, spanU, spanV, axisAlignedArea: aa.area, obbArea: area };
}

const _cornerVec = new THREE.Vector3();

/**
 * Rotates an orthonormal {@link LightBasis} around `zBack` by `angleRad` radians, returning new cloned vectors.
 * @param {LightBasis} basis Input light basis (`uRight`, `vUp`, `zBack`).
 * @param {number} angleRad Rotation angle in radians in the `(uRight, vUp)` plane.
 * @returns {LightBasis}
 */
export function rotateLightBasis(basis, angleRad) {
  if (!angleRad || Math.abs(angleRad) < 1e-6) {
    return { uRight: basis.uRight.clone(), vUp: basis.vUp.clone(), zBack: basis.zBack.clone() };
  }
  const [c, s] = [Math.cos(angleRad), Math.sin(angleRad)];
  return {
    uRight: new THREE.Vector3().addScaledVector(basis.uRight, c).addScaledVector(basis.vUp, s).normalize(),
    vUp: new THREE.Vector3().addScaledVector(basis.uRight, -s).addScaledVector(basis.vUp, c).normalize(),
    zBack: basis.zBack.clone(),
  };
}

/**
 * Projects the 8 corners of a local AABB (`box3`) transformed by `matWorld` onto `basis`.
 * Uses a module scratch vector (zero-GC, non-reentrant) and tracks peak world `maxY` (meters).
 * @param {THREE.Box3} box3 Local-space bounding box.
 * @param {THREE.Matrix4} matWorld Object-to-world transform matrix.
 * @param {LightBasis} basis Target directional-light basis.
 * @returns {{ uMin: number, uMax: number, vMin: number, vMax: number, zMin: number, zMax: number, maxY: number }}
 */
export function projectBoxCornersLight(box3, matWorld, basis) {
  const { min, max } = box3;
  let uMin = Infinity,
    uMax = -Infinity,
    vMin = Infinity,
    vMax = -Infinity,
    zMin = Infinity,
    zMax = -Infinity,
    maxY = -Infinity;
  for (let i = 0; i < 8; i++) {
    _cornerVec.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(matWorld);
    maxY = Math.max(maxY, _cornerVec.y);
    const u = _cornerVec.dot(basis.uRight);
    const v = _cornerVec.dot(basis.vUp);
    const z = _cornerVec.dot(basis.zBack);
    uMin = Math.min(uMin, u);
    uMax = Math.max(uMax, u);
    vMin = Math.min(vMin, v);
    vMax = Math.max(vMax, v);
    zMin = Math.min(zMin, z);
    zMax = Math.max(zMax, z);
  }
  return { uMin, uMax, vMin, vMax, zMin, zMax, maxY };
}
