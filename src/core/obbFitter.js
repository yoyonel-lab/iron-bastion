/**
 * Pure geometric Oriented Bounding Box (OBB) & Multi-OBB Tree fitter for Iron Bastion.
 *
 * Literature basis:
 * - Andrew's Monotone Chain 2D Convex Hull (`O(n log n)`)
 * - Toussaint (1983) Exact Minimum-Area Bounding Rectangle via hull-edge projection
 * - Gottschalk, Lin, Manocha (1996) OBBTree recursive volume-reducing binary splitting
 * - Local XY cross-section roll/cant & dihedral extraction
 *
 * Pure JS in `src/core/` (zero Three.js/DOM/GPU imports) — shared by `src/entities/`,
 * `src/physics/`, `scripts/`, and `tests/`.
 */

const EPS = 1e-9;

function cross2D(o, a, b) {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

/** Computes CCW 2D convex hull of `[u, v]` pairs via Andrew's Monotone Chain. */
export function convexHull2D(points) {
  if (!points || points.length <= 1) return points ? points.slice() : [];
  const sorted = points.slice().sort((a, b) => (Math.abs(a[0] - b[0]) > EPS ? a[0] - b[0] : a[1] - b[1]));

  const lower = [];
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** Computes polygon area of a CCW 2D convex hull via shoelace formula. */
export function polygonArea2D(hull) {
  if (!hull || hull.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) * 0.5;
}

function projectHullOnAngle(hull, cosA, sinA) {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < hull.length; i++) {
    const x = hull[i][0];
    const y = hull[i][1];
    const u = x * cosA + y * sinA;
    const v = -x * sinA + y * cosA;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  return { minU, maxU, minV, maxV };
}

/**
 * Exact minimum-area bounding rectangle of a 2D point set (Toussaint 1983).
 * Returns `{ centerU, centerV, halfU, halfV, angle, area, hullArea, fillRatio }`.
 */
export function minAreaRect2D(points) {
  const hull = convexHull2D(points);
  if (hull.length === 0) {
    return { centerU: 0, centerV: 0, halfU: 0, halfV: 0, angle: 0, area: 0, hullArea: 0, fillRatio: 1 };
  }
  if (hull.length === 1) {
    return {
      centerU: hull[0][0],
      centerV: hull[0][1],
      halfU: 0,
      halfV: 0,
      angle: 0,
      area: 0,
      hullArea: 0,
      fillRatio: 1,
    };
  }
  const hullArea = polygonArea2D(hull);
  let bestArea = Infinity;
  let best = null;

  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < EPS) continue;
    const cosA = dx / len;
    const sinA = dy / len;
    const proj = projectHullOnAngle(hull, cosA, sinA);
    const w = proj.maxU - proj.minU;
    const h = proj.maxV - proj.minV;
    const area = w * h;
    if (area < bestArea - 1e-7) {
      bestArea = area;
      best = { cosA, sinA, ...proj, w, h, area };
    }
  }
  const cu = (best.minU + best.maxU) * 0.5;
  const cv = (best.minV + best.maxV) * 0.5;
  return {
    centerU: cu * best.cosA - cv * best.sinA,
    centerV: cu * best.sinA + cv * best.cosA,
    halfU: best.w * 0.5,
    halfV: best.h * 0.5,
    angle: Math.atan2(best.sinA, best.cosA),
    area: best.area,
    hullArea,
    fillRatio: best.area > EPS ? hullArea / best.area : 1,
  };
}

function canonicalizePlanarRect(rect) {
  let ang = rect.angle;
  let hu = rect.halfU;
  let hv = rect.halfV;
  while (ang > Math.PI * 0.5) ang -= Math.PI;
  while (ang < -Math.PI * 0.5) ang += Math.PI;
  if (Math.abs(ang) > Math.PI * 0.25) {
    ang = ang > 0 ? ang - Math.PI * 0.5 : ang + Math.PI * 0.5;
    const tmp = hu;
    hu = hv;
    hv = tmp;
  }
  return { centerU: rect.centerU, centerV: rect.centerV, halfU: hu, halfV: hv, angle: ang };
}

function round3(v) {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function quantileRange(sortedVals, trimLow, trimHigh) {
  const n = sortedVals.length;
  if (n === 0) return [0, 0];
  const i0 = Math.min(n - 1, Math.max(0, Math.floor(n * trimLow)));
  const i1 = Math.min(n - 1, Math.max(i0, Math.ceil(n * (1 - trimHigh)) - 1));
  return [sortedVals[i0], sortedVals[i1]];
}

function filterOutlierPoints(points, trim) {
  if (!trim || points.length < 8) return points;
  const { zLow = 0, zHigh = 0, xLow = 0, xHigh = 0, yLow = 0, yHigh = 0 } = trim;
  if (!(zLow || zHigh || xLow || xHigh || yLow || yHigh)) return points;
  const xs = points.map((p) => p[0]).sort((a, b) => a - b);
  const ys = points.map((p) => p[1]).sort((a, b) => a - b);
  const zs = points.map((p) => p[2]).sort((a, b) => a - b);
  const [minX, maxX] = quantileRange(xs, xLow, xHigh);
  const [minY, maxY] = quantileRange(ys, yLow, yHigh);
  const [minZ, maxZ] = quantileRange(zs, zLow, zHigh);
  const kept = points.filter(
    (p) => p[0] >= minX && p[0] <= maxX && p[1] >= minY && p[1] <= maxY && p[2] >= minZ && p[2] <= maxZ
  );
  return kept.length >= 4 ? kept : points;
}

function buildYawRollBasis(ry, rz) {
  // Exact match for Three.js Euler(0, ry, rz, 'YXZ'): R = Ry(ry) * Rz(rz)
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  return {
    ax: [cy * cz, sz, -sy * cz],
    ay: [-cy * sz, cz, sy * sz],
    az: [sy, 0, cy],
  };
}

function projectPointsOnBasis(points, basis) {
  const { ax, ay, az } = basis;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const [px, py, pz] = points[i];
    const lx = px * ax[0] + py * ax[1] + pz * ax[2];
    const ly = px * ay[0] + py * ay[1] + pz * ay[2];
    const lz = px * az[0] + py * az[1] + pz * az[2];
    if (lx < minX) minX = lx;
    if (lx > maxX) maxX = lx;
    if (ly < minY) minY = ly;
    if (ly > maxY) maxY = ly;
    if (lz < minZ) minZ = lz;
    if (lz > maxZ) maxZ = lz;
  }
  const mx = (minX + maxX) * 0.5;
  const my = (minY + maxY) * 0.5;
  const mz = (minZ + maxZ) * 0.5;
  return {
    cx: mx * ax[0] + my * ay[0] + mz * az[0],
    cy: mx * ax[1] + my * ay[1] + mz * az[1],
    cz: mx * ax[2] + my * ay[2] + mz * az[2],
    hx: (maxX - minX) * 0.5,
    hy: (maxY - minY) * 0.5,
    hz: (maxZ - minZ) * 0.5,
  };
}

function computeRollAngle(points, ry, fixedRz, fitRoll) {
  if (Number.isFinite(fixedRz)) return fixedRz;
  if (!fitRoll) return 0;
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const xy = points.map(([x, y, z]) => [x * cy - z * sy, y]);
  return canonicalizePlanarRect(minAreaRect2D(xy)).angle;
}

/**
 * Fits a tight single OBB to 3D `[x, y, z]` points in Three.js `'YXZ'` Euler convention.
 */
export function fitObbFromPoints(points, options = {}) {
  const {
    fitYaw = true,
    fitRoll = false,
    fixedRy = null,
    fixedRz = null,
    minHalf = 0.04,
    pad = 0,
    trim = null,
  } = options;
  const pts = trim ? filterOutlierPoints(points, trim) : points;
  if (!pts || pts.length === 0) {
    return {
      cx: 0,
      cy: 0,
      cz: 0,
      hx: minHalf,
      hy: minHalf,
      hz: minHalf,
      rx: 0,
      ry: 0,
      rz: 0,
      fillRatio: 1,
      xzArea: 0,
      volume: 0,
    };
  }

  const xz = pts.map((p) => [p[0], p[2]]);
  const hullAreaXZ = polygonArea2D(convexHull2D(xz));
  let ry = Number.isFinite(fixedRy) ? fixedRy : 0;
  if (fitYaw && !Number.isFinite(fixedRy)) {
    const canon = canonicalizePlanarRect(minAreaRect2D(xz));
    // Ry(ry) * (1,0,0) = (cos(ry), 0, -sin(ry)) => ry = -angleXZ
    ry = -canon.angle;
  }

  const rz = computeRollAngle(pts, ry, fixedRz, fitRoll);
  const basis = buildYawRollBasis(ry, rz);
  const box = projectPointsOnBasis(pts, basis);
  const hx = Math.max(minHalf, box.hx + pad);
  const hy = Math.max(minHalf, box.hy + pad);
  const hz = Math.max(minHalf, box.hz + pad);
  const xzArea = 4 * hx * hz;
  const fillRatio = xzArea > EPS ? Math.min(1, hullAreaXZ / xzArea) : 1;
  return {
    cx: round3(box.cx),
    cy: round3(box.cy),
    cz: round3(box.cz),
    hx: round3(hx),
    hy: round3(hy),
    hz: round3(hz),
    rx: 0,
    ry: round3(ry),
    rz: round3(rz),
    fillRatio: round3(fillRatio),
    xzArea: round3(xzArea),
    volume: round3(8 * hx * hy * hz),
  };
}

function splitByPlaneXZ(points, nx, nz, cutVal, overlap) {
  const left = [];
  const right = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const d = p[0] * nx + p[2] * nz;
    if (d <= cutVal + overlap) left.push(p);
    if (d >= cutVal - overlap) right.push(p);
  }
  return [left, right];
}

function candidateSplitDirections(splitAxis, orientedSplit) {
  if (!orientedSplit) {
    return splitAxis === 2 ? [[0, 1]] : [[1, 0]];
  }
  const dirs = [];
  for (let deg = 0; deg < 180; deg += 30) {
    const rad = (deg * Math.PI) / 180;
    dirs.push([Math.cos(rad), Math.sin(rad)]);
  }
  return dirs;
}

function computePointRangeOnDir(points, nx, nz) {
  let minD = Infinity;
  let maxD = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const val = points[i][0] * nx + points[i][2] * nz;
    if (val < minD) minD = val;
    if (val > maxD) maxD = val;
  }
  return [minD, maxD];
}

function scanPointSplitDir(pts, nx, nz, cleanOpts, cfg, bestScore) {
  const [minD, maxD] = computePointRangeOnDir(pts, nx, nz);
  if (maxD - minD < 0.25) return null;
  let best = null;
  let scoreCap = bestScore;
  for (let s = 1; s <= cfg.splitSamples; s++) {
    const cut = minD + (maxD - minD) * (0.2 + (0.6 * s) / (cfg.splitSamples + 1));
    const [aPts, bPts] = splitByPlaneXZ(pts, nx, nz, cut, cfg.overlap);
    if (aPts.length < 8 || bPts.length < 8) continue;
    const obbA = fitObbFromPoints(aPts, cleanOpts);
    const obbB = fitObbFromPoints(bPts, cleanOpts);
    const score = obbA.volume + obbB.volume;
    if (score < scoreCap - 1e-5) {
      scoreCap = score;
      best = { aPts, bPts, obbA, obbB, score };
    }
  }
  return best;
}

function findBestBinarySplit(pts, single, cleanOpts, cfg) {
  const dirs = candidateSplitDirections(cfg.splitAxis, cfg.orientedSplit);
  let best = null;
  let bestScore = single.volume * (1 - cfg.minGain);

  for (let d = 0; d < dirs.length; d++) {
    const cand = scanPointSplitDir(pts, dirs[d][0], dirs[d][1], cleanOpts, cfg, bestScore);
    if (cand) {
      bestScore = cand.score;
      best = cand;
    }
  }
  return best;
}

function pickWorstLeafIndex(leaves, targetFillRatio, minItems, itemsKey) {
  let pickIdx = -1;
  let worstWaste = 0;
  for (let i = 0; i < leaves.length; i++) {
    const leaf = leaves[i];
    if (leaf.obb.fillRatio >= targetFillRatio || leaf[itemsKey].length < minItems) continue;
    const waste = leaf.obb.volume * (1 - leaf.obb.fillRatio);
    if (waste > worstWaste) {
      worstWaste = waste;
      pickIdx = i;
    }
  }
  return pickIdx;
}

function sortLeavesByAxis(leaves, splitAxis) {
  leaves.sort((a, b) => {
    const av = splitAxis === 2 ? a.obb.cz : Math.abs(a.obb.cx);
    const bv = splitAxis === 2 ? b.obb.cz : Math.abs(b.obb.cx);
    return av - bv;
  });
  return leaves.map((l) => l.obb);
}

/**
 * Recursive OBBTree multi-box decomposition: splits point cloud up to `maxBoxes`
 * oriented boxes while single-box `fillRatio < targetFillRatio` and splitting yields
 * at least `minGain` total volume reduction.
 */
export function fitMultiObbFromPoints(points, options = {}) {
  const {
    maxBoxes = 2,
    splitAxis = 0,
    orientedSplit = false,
    targetFillRatio = 0.86,
    minGain = 0.08,
    overlap = 0.015,
    splitSamples = 7,
    ...singleOpts
  } = options;
  const pts = singleOpts.trim ? filterOutlierPoints(points, singleOpts.trim) : points;
  const cleanOpts = { ...singleOpts, trim: null };
  const single = fitObbFromPoints(pts, cleanOpts);
  if (maxBoxes <= 1 || pts.length < 16 || single.fillRatio >= targetFillRatio) {
    return [single];
  }

  const splitCfg = { splitAxis, orientedSplit, minGain, overlap, splitSamples };
  const leaves = [{ pts, obb: single }];

  while (leaves.length < maxBoxes) {
    const pickIdx = pickWorstLeafIndex(leaves, targetFillRatio, 16, 'pts');
    if (pickIdx < 0) break;
    const target = leaves[pickIdx];
    const best = findBestBinarySplit(target.pts, target.obb, cleanOpts, splitCfg);
    if (!best) break;
    leaves.splice(pickIdx, 1, { pts: best.aPts, obb: best.obbA }, { pts: best.bPts, obb: best.obbB });
  }
  return sortLeavesByAxis(leaves, splitAxis);
}

function pushClippedPoly(out, poly) {
  if (poly.length < 3) return;
  out.push([poly[0], poly[1], poly[2]]);
  if (poly.length === 4) out.push([poly[0], poly[2], poly[3]]);
}

function clipSingleTriangleXZ(tri, nx, nz, cutVal, left, right) {
  const eps = 1e-7;
  const ds = [
    tri[0][0] * nx + tri[0][2] * nz - cutVal,
    tri[1][0] * nx + tri[1][2] * nz - cutVal,
    tri[2][0] * nx + tri[2][2] * nz - cutVal,
  ];
  const lp = [];
  const rp = [];
  for (let i = 0; i < 3; i++) {
    const p = tri[i];
    const q = tri[(i + 1) % 3];
    const dp = ds[i];
    const dq = ds[(i + 1) % 3];
    if (dp <= eps) lp.push(p);
    if (dp >= -eps) rp.push(p);
    if ((dp < -eps && dq > eps) || (dp > eps && dq < -eps)) {
      const u = dp / (dp - dq);
      const inter = [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, p[2] + (q[2] - p[2]) * u];
      lp.push(inter);
      rp.push(inter);
    }
  }
  pushClippedPoly(left, lp);
  pushClippedPoly(right, rp);
}

function clipTrianglesByPlaneXZ(tris, nx, nz, cutVal) {
  const left = [];
  const right = [];
  for (let t = 0; t < tris.length; t++) {
    clipSingleTriangleXZ(tris[t], nx, nz, cutVal, left, right);
  }
  return [left, right];
}

function flattenTriangles(tris) {
  const pts = new Array(tris.length * 3);
  for (let i = 0; i < tris.length; i++) {
    pts[i * 3] = tris[i][0];
    pts[i * 3 + 1] = tris[i][1];
    pts[i * 3 + 2] = tris[i][2];
  }
  return pts;
}

function computePointBoxBounds(pts) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [x, y, z] = pts[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

function filterTrianglesByBounds(tris, trim) {
  if (!trim || tris.length < 4) return tris;
  const keptPts = filterOutlierPoints(flattenTriangles(tris), trim);
  const b = computePointBoxBounds(keptPts);
  const filtered = tris.filter((tri) => {
    const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3;
    const cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
    const cz = (tri[0][2] + tri[1][2] + tri[2][2]) / 3;
    return cx >= b.minX && cx <= b.maxX && cy >= b.minY && cy <= b.maxY && cz >= b.minZ && cz <= b.maxZ;
  });
  return filtered.length >= 2 ? filtered : tris;
}

function scanTriangleSplitDir(tris, allPts, nx, nz, cleanOpts, cfg, bestScore) {
  const [minD, maxD] = computePointRangeOnDir(allPts, nx, nz);
  if (maxD - minD < 0.25) return null;
  let best = null;
  let scoreCap = bestScore;
  for (let s = 1; s <= cfg.splitSamples; s++) {
    const cut = minD + (maxD - minD) * (0.2 + (0.6 * s) / (cfg.splitSamples + 1));
    const [aTris, bTris] = clipTrianglesByPlaneXZ(tris, nx, nz, cut);
    if (aTris.length < 2 || bTris.length < 2) continue;
    const obbA = fitObbFromPoints(flattenTriangles(aTris), cleanOpts);
    const obbB = fitObbFromPoints(flattenTriangles(bTris), cleanOpts);
    const score = obbA.volume + obbB.volume;
    if (score < scoreCap - 1e-5) {
      scoreCap = score;
      best = { aTris, bTris, obbA, obbB, score };
    }
  }
  return best;
}

function findBestTriangleSplit(tris, single, cleanOpts, cfg) {
  const dirs = candidateSplitDirections(cfg.splitAxis, cfg.orientedSplit);
  const allPts = flattenTriangles(tris);
  let best = null;
  let bestScore = single.volume * (1 - cfg.minGain);

  for (let d = 0; d < dirs.length; d++) {
    const cand = scanTriangleSplitDir(tris, allPts, dirs[d][0], dirs[d][1], cleanOpts, cfg, bestScore);
    if (cand) {
      bestScore = cand.score;
      best = cand;
    }
  }
  return best;
}

/**
 * Exact Sutherland-Hodgman triangle-clipped OBBTree multi-box decomposition:
 * splits a triangle mesh (`[[p0,p1,p2], ...]`) with exact plane-triangle intersections,
 * guaranteeing zero inter-slice gaps and tight continuous bounds.
 */
export function fitMultiObbFromTriangles(triangles, options = {}) {
  const {
    maxBoxes = 2,
    splitAxis = 0,
    orientedSplit = false,
    targetFillRatio = 0.88,
    minGain = 0.06,
    splitSamples = 7,
    ...singleOpts
  } = options;
  const tris = singleOpts.trim ? filterTrianglesByBounds(triangles, singleOpts.trim) : triangles;
  const cleanOpts = { ...singleOpts, trim: null };
  if (!tris || tris.length === 0) return [fitObbFromPoints([], cleanOpts)];

  const single = fitObbFromPoints(flattenTriangles(tris), cleanOpts);
  if (maxBoxes <= 1 || tris.length < 4 || single.fillRatio >= targetFillRatio) {
    return [single];
  }

  const splitCfg = { splitAxis, orientedSplit, minGain, splitSamples };
  const leaves = [{ tris, obb: single }];

  while (leaves.length < maxBoxes) {
    const pickIdx = pickWorstLeafIndex(leaves, targetFillRatio, 4, 'tris');
    if (pickIdx < 0) break;
    const target = leaves[pickIdx];
    const best = findBestTriangleSplit(target.tris, target.obb, cleanOpts, splitCfg);
    if (!best) break;
    leaves.splice(pickIdx, 1, { tris: best.aTris, obb: best.obbA }, { tris: best.bTris, obb: best.obbB });
  }
  return sortLeavesByAxis(leaves, splitAxis);
}

/** Exact Sutherland-Hodgman split of triangles by horizontal plane `y = cutY`. Returns `[belowTris, aboveTris]`. */
export function clipTrianglesByPlaneY(tris, cutY) {
  const below = [];
  const above = [];
  const eps = 1e-7;
  for (let t = 0; t < tris.length; t++) {
    const tri = tris[t];
    const ds = [tri[0][1] - cutY, tri[1][1] - cutY, tri[2][1] - cutY];
    const bp = [];
    const ap = [];
    for (let i = 0; i < 3; i++) {
      const p = tri[i];
      const q = tri[(i + 1) % 3];
      const dp = ds[i];
      const dq = ds[(i + 1) % 3];
      if (dp <= eps) bp.push(p);
      if (dp >= -eps) ap.push(p);
      if ((dp < -eps && dq > eps) || (dp > eps && dq < -eps)) {
        const u = dp / (dp - dq);
        const inter = [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, p[2] + (q[2] - p[2]) * u];
        bp.push(inter);
        ap.push(inter);
      }
    }
    pushClippedPoly(below, bp);
    pushClippedPoly(above, ap);
  }
  return [below, above];
}

/**
 * Mirrors an OBB spec across the `X = 0` symmetry plane (`cx -> -cx`, `ry -> -ry`, `rz -> -rz`).
 */
export function mirrorObbX(obb) {
  return {
    ...obb,
    cx: round3(-obb.cx),
    ry: round3(-obb.ry),
    rz: round3(-obb.rz),
  };
}
