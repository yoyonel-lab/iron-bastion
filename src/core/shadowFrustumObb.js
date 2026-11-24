import * as THREE from 'three';

function cross2D(o, a, b) {
  return (a.u - o.u) * (b.v - o.v) - (a.v - o.v) * (b.u - o.u);
}

/**
 * Andrew's monotone chain 2D Convex Hull in light-plane `(u, v)` coordinates.
 * Returns hull vertices in counter-clockwise order.
 */
export function computeConvexHull2D(points) {
  if (!Array.isArray(points) || points.length <= 2) return points ? points.slice() : [];
  const pts = points.map((p) => ({ u: p.u, v: p.v })).sort((a, b) => (a.u !== b.u ? a.u - b.u : a.v - b.v));

  const lower = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  return hull.length > 0 ? hull : [pts[0]];
}

function projectHullOnAngle(hull, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (let i = 0; i < hull.length; i++) {
    const u = hull[i].u * c + hull[i].v * s;
    const v = -hull[i].u * s + hull[i].v * c;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  const spanU = Math.max(1e-4, uMax - uMin);
  const spanV = Math.max(1e-4, vMax - vMin);
  return { angle, uMin, uMax, vMin, vMax, spanU, spanV, area: spanU * spanV };
}

function scoreBoxForAspect(box, targetAspect) {
  // Penalize aspect mismatch slightly only via effective max texel size so non-square shadow maps
  // (e.g. 1024x2048, aspect=0.5) align their longer axis with the hull's longer span.
  const texU = box.spanU / Math.max(0.1, targetAspect);
  const texV = box.spanV;
  return box.area * (0.75 + 0.25 * (Math.max(texU, texV) / Math.max(1e-4, Math.min(texU, texV))));
}

/**
 * Minimum-area 2D Oriented Bounding Box via Convex Hull + Rotating Calipers in light space `(u, v)`.
 * Evaluates every hull edge angle (plus 90 deg swap for non-square targetAspect) to maximize
 * effective shadow texel density for static one-shot frustums.
 */
export function computeMinAreaObb2D(points, targetAspect = 1.0) {
  const hull = computeConvexHull2D(points);
  const aa = projectHullOnAngle(hull, 0);
  if (hull.length < 3) {
    return { ...aa, axisAlignedArea: aa.area, obbArea: aa.area };
  }

  let best = aa;
  let bestScore = scoreBoxForAspect(aa, targetAspect);
  const swap90 = projectHullOnAngle(hull, Math.PI * 0.5);
  const swapScore = scoreBoxForAspect(swap90, targetAspect);
  if (swapScore < bestScore) {
    best = swap90;
    bestScore = swapScore;
  }

  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const du = b.u - a.u;
    const dv = b.v - a.v;
    if (du * du + dv * dv < 1e-8) continue;
    const edgeAngle = Math.atan2(dv, du);
    for (let k = 0; k < 2; k++) {
      const cand = projectHullOnAngle(hull, edgeAngle + k * (Math.PI * 0.5));
      const sc = scoreBoxForAspect(cand, targetAspect);
      if (sc < bestScore) {
        best = cand;
        bestScore = sc;
      }
    }
  }

  return {
    angle: best.angle,
    uMin: best.uMin,
    uMax: best.uMax,
    vMin: best.vMin,
    vMax: best.vMax,
    spanU: best.spanU,
    spanV: best.spanV,
    axisAlignedArea: aa.area,
    obbArea: best.area,
  };
}

/** Rotates an orthonormal light basis `(uRight, vUp, zBack)` in-plane around `zBack` by `angleRad`. */
export function rotateLightBasis(basis, angleRad) {
  if (!angleRad || Math.abs(angleRad) < 1e-6) {
    return { uRight: basis.uRight.clone(), vUp: basis.vUp.clone(), zBack: basis.zBack.clone() };
  }
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const uRight = new THREE.Vector3().addScaledVector(basis.uRight, c).addScaledVector(basis.vUp, s).normalize();
  const vUp = new THREE.Vector3().addScaledVector(basis.uRight, -s).addScaledVector(basis.vUp, c).normalize();
  return { uRight, vUp, zBack: basis.zBack.clone() };
}
