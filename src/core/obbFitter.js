// @ts-check
/**
 * Axis-percentile outlier trimming configuration (fractions in `[0, 0.5)`) applied before fitting.
 * @typedef {Object} ObbTrimOptions
 * @property {number} [xLow=0]
 * @property {number} [xHigh=0]
 * @property {number} [yLow=0]
 * @property {number} [yHigh=0]
 * @property {number} [zLow=0]
 * @property {number} [zHigh=0]
 */

/**
 * 2D minimum-area bounding rectangle returned by {@link minAreaRect2D}.
 * @typedef {Object} MinAreaRect2D
 * @property {number} centerU Rectangle center X in input 2D space.
 * @property {number} centerV Rectangle center Y in input 2D space.
 * @property {number} halfU Half-extent along local U axis.
 * @property {number} halfV Half-extent along local V axis.
 * @property {number} angle Orientation angle in radians (`atan2(sinA, cosA)`).
 * @property {number} area Bounding rectangle area (`4 * halfU * halfV`).
 * @property {number} hullArea Convex hull area.
 * @property {number} fillRatio `hullArea / area` in `(0, 1]`, or `1` if degenerate.
 */

/**
 * 3D Oriented Bounding Box (yaw-then-roll Euler `'YXZ'` with `rx = 0`), rounded to 3 decimal places.
 * @typedef {Object} ObbBox
 * @property {number} cx Center X (meters).
 * @property {number} cy Center Y (meters).
 * @property {number} cz Center Z (meters).
 * @property {number} hx Half-extent along local X (`>= minHalf`, meters).
 * @property {number} hy Half-extent along local Y (`>= minHalf`, meters).
 * @property {number} hz Half-extent along local Z (`>= minHalf`, meters).
 * @property {number} rx Pitch angle in radians (always `0`).
 * @property {number} ry Yaw angle in radians.
 * @property {number} rz Roll angle in radians.
 * @property {number} fillRatio XZ hull-to-box fill ratio in `[0, 1]`.
 * @property {number} xzArea Footprint area `4 * hx * hz` (m^2).
 * @property {number} volume Bounding volume `8 * hx * hy * hz` (m^3).
 */

/**
 * Options for {@link fitObbFromPoints}.
 * @typedef {Object} FitObbOptions
 * @property {boolean} [fitYaw=true] Fit yaw (`ry`) via rotating calipers on XZ projection.
 * @property {boolean} [fitRoll=false] Fit roll (`rz`) in the yaw-aligned XY plane.
 * @property {number | null} [fixedRy=null] Override yaw (radians) when finite.
 * @property {number | null} [fixedRz=null] Override roll (radians) when finite.
 * @property {number} [minHalf=0.04] Minimum half-extent floor (meters).
 * @property {number} [pad=0] Uniform padding added to half-extents (meters).
 * @property {ObbTrimOptions | null} [trim=null] Optional quantile outlier trimming.
 */

/**
 * Options for multi-OBB partitioning ({@link fitMultiObbFromPoints} and {@link fitMultiObbFromTriangles}).
 * @typedef {FitObbOptions & { maxBoxes?: number, splitAxis?: number, orientedSplit?: boolean, targetFillRatio?: number, minGain?: number, overlap?: number, splitSamples?: number }} FitMultiObbOptions
 */

/**
 * 3D triangle represented as three `[x, y, z]` vertex tuples.
 * @typedef {[[number, number, number], [number, number, number], [number, number, number]]} Triangle3D
 */

const EPS = 1e-9;
const cross2D = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const round3 = (v) => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
};

/**
 * Computes the counter-clockwise 2D convex hull of `[x, y]` tuples using Andrew's monotone chain.
 * Collinear interior points are pruned (`cross2D <= 0`).
 * @param {Array<[number, number]>} points
 * @returns {Array<[number, number]>}
 */
export function convexHull2D(points) {
  if (!points || points.length <= 1) return points ? points.slice() : [];
  const sorted = points.slice().sort((a, b) => (Math.abs(a[0] - b[0]) > EPS ? a[0] - b[0] : a[1] - b[1]));
  const lower = [];
  for (let i = 0; i < sorted.length; i++) {
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], sorted[i]) <= 0)
      lower.pop();
    lower.push(sorted[i]);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], sorted[i]) <= 0)
      upper.pop();
    upper.push(sorted[i]);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Computes the unsigned area of a 2D polygon using the shoelace formula (`0` if fewer than 3 vertices).
 * @param {Array<[number, number]>} hull Ordered polygon vertices.
 * @returns {number}
 */
export function polygonArea2D(hull) {
  if (!hull || hull.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < hull.length; i++) {
    const [a, b] = [hull[i], hull[(i + 1) % hull.length]];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) * 0.5;
}

function projectHull(hull, cosA, sinA) {
  let minU = Infinity,
    maxU = -Infinity,
    minV = Infinity,
    maxV = -Infinity;
  for (let i = 0; i < hull.length; i++) {
    const [x, y] = hull[i];
    const [u, v] = [x * cosA + y * sinA, -x * sinA + y * cosA];
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
    minV = Math.min(minV, v);
    maxV = Math.max(maxV, v);
  }
  return { minU, maxU, minV, maxV };
}

/**
 * Finds the minimum-area oriented 2D bounding rectangle of `points` via rotating calipers over convex hull edges.
 * @param {Array<[number, number]>} points
 * @returns {MinAreaRect2D}
 */
export function minAreaRect2D(points) {
  const hull = convexHull2D(points);
  if (!hull.length)
    return { centerU: 0, centerV: 0, halfU: 0, halfV: 0, angle: 0, area: 0, hullArea: 0, fillRatio: 1 };
  if (hull.length === 1)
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
  const hullArea = polygonArea2D(hull);
  let bestArea = Infinity,
    best = null;
  for (let i = 0; i < hull.length; i++) {
    const [a, b] = [hull[i], hull[(i + 1) % hull.length]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < EPS) continue;
    const [cosA, sinA] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const proj = projectHull(hull, cosA, sinA);
    const [w, h] = [proj.maxU - proj.minU, proj.maxV - proj.minV];
    if (w * h < bestArea - 1e-7) {
      bestArea = w * h;
      best = { cosA, sinA, ...proj, w, h, area: w * h };
    }
  }
  if (!best) {
    const p = hull[0];
    return { centerU: p[0], centerV: p[1], halfU: 0, halfV: 0, angle: 0, area: 0, hullArea: 0, fillRatio: 1 };
  }
  const [cu, cv] = [(best.minU + best.maxU) * 0.5, (best.minV + best.maxV) * 0.5];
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

function canonAngle(rect) {
  let ang = rect.angle;
  while (ang > Math.PI * 0.5) ang -= Math.PI;
  while (ang < -Math.PI * 0.5) ang += Math.PI;
  return Math.abs(ang) > Math.PI * 0.25 ? (ang > 0 ? ang - Math.PI * 0.5 : ang + Math.PI * 0.5) : ang;
}

function quantileRange(vals, lo, hi) {
  const n = vals.length;
  if (!n) return [0, 0];
  const i0 = Math.min(n - 1, Math.max(0, Math.floor(n * lo)));
  return [vals[i0], vals[Math.min(n - 1, Math.max(i0, Math.ceil(n * (1 - hi)) - 1))]];
}

function filterOutlierPoints(points, trim) {
  if (!trim || points.length < 8) return points;
  const { zLow = 0, zHigh = 0, xLow = 0, xHigh = 0, yLow = 0, yHigh = 0 } = trim;
  if (!(zLow || zHigh || xLow || xHigh || yLow || yHigh)) return points;
  const [minX, maxX] = quantileRange(
    points.map((p) => p[0]).sort((a, b) => a - b),
    xLow,
    xHigh
  );
  const [minY, maxY] = quantileRange(
    points.map((p) => p[1]).sort((a, b) => a - b),
    yLow,
    yHigh
  );
  const [minZ, maxZ] = quantileRange(
    points.map((p) => p[2]).sort((a, b) => a - b),
    zLow,
    zHigh
  );
  const kept = points.filter(
    (p) => p[0] >= minX && p[0] <= maxX && p[1] >= minY && p[1] <= maxY && p[2] >= minZ && p[2] <= maxZ
  );
  return kept.length >= 4 ? kept : points;
}

function projectPointsOnBasis(points, ry, rz) {
  const [cy, sy, cz, sz] = [Math.cos(ry), Math.sin(ry), Math.cos(rz), Math.sin(rz)];
  const [ax, ay, az] = [
    [cy * cz, sz, -sy * cz],
    [-cy * sz, cz, sy * sz],
    [sy, 0, cy],
  ];
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const [px, py, pz] = points[i];
    const [lx, ly, lz] = [
      px * ax[0] + py * ax[1] + pz * ax[2],
      px * ay[0] + py * ay[1] + pz * ay[2],
      px * az[0] + py * az[1] + pz * az[2],
    ];
    minX = Math.min(minX, lx);
    maxX = Math.max(maxX, lx);
    minY = Math.min(minY, ly);
    maxY = Math.max(maxY, ly);
    minZ = Math.min(minZ, lz);
    maxZ = Math.max(maxZ, lz);
  }
  const [mx, my, mz] = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
  return {
    cx: mx * ax[0] + my * ay[0] + mz * az[0],
    cy: mx * ax[1] + my * ay[1] + mz * az[1],
    cz: mx * ax[2] + my * ay[2] + mz * az[2],
    hx: (maxX - minX) * 0.5,
    hy: (maxY - minY) * 0.5,
    hz: (maxZ - minZ) * 0.5,
  };
}

/**
 * Fits a single yaw/roll-oriented 3D bounding box ({@link ObbBox}) to a point cloud.
 * Output coordinates and metrics are rounded to 3 decimal places (`mm` precision).
 * @param {Array<[number, number, number]>} points Input 3D vertices `[x, y, z]` (meters).
 * @param {FitObbOptions} [options={}]
 * @returns {ObbBox}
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
  if (!pts?.length)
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
  const xz = pts.map((p) => [p[0], p[2]]);
  const hullAreaXZ = polygonArea2D(convexHull2D(xz));
  const ry = Number.isFinite(fixedRy) ? fixedRy : fitYaw ? -canonAngle(minAreaRect2D(xz)) : 0;
  let rz = Number.isFinite(fixedRz) ? fixedRz : 0;
  if (!Number.isFinite(fixedRz) && fitRoll) {
    const [cy, sy] = [Math.cos(ry), Math.sin(ry)];
    rz = canonAngle(minAreaRect2D(pts.map(([x, y, z]) => [x * cy - z * sy, y])));
  }
  const box = projectPointsOnBasis(pts, ry, rz);
  const [hx, hy, hz] = [
    Math.max(minHalf, box.hx + pad),
    Math.max(minHalf, box.hy + pad),
    Math.max(minHalf, box.hz + pad),
  ];
  const xzArea = 4 * hx * hz;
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
    fillRatio: round3(xzArea > EPS ? Math.min(1, hullAreaXZ / xzArea) : 1),
    xzArea: round3(xzArea),
    volume: round3(8 * hx * hy * hz),
  };
}

function clipTriByDistances(tri, ds, left, right) {
  const eps = 1e-7;
  const lp = [],
    rp = [];
  for (let i = 0; i < 3; i++) {
    const [p, q, dp, dq] = [tri[i], tri[(i + 1) % 3], ds[i], ds[(i + 1) % 3]];
    if (dp <= eps) lp.push(p);
    if (dp >= -eps) rp.push(p);
    if ((dp < -eps && dq > eps) || (dp > eps && dq < -eps)) {
      const u = dp / (dp - dq);
      const inter = [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, p[2] + (q[2] - p[2]) * u];
      lp.push(inter);
      rp.push(inter);
    }
  }
  for (const [out, poly] of [
    [left, lp],
    [right, rp],
  ]) {
    if (poly.length >= 3) out.push([poly[0], poly[1], poly[2]]);
    if (poly.length === 4) out.push([poly[0], poly[2], poly[3]]);
  }
}

function clipTrianglesByPlaneXZ(tris, nx, nz, cutVal) {
  const left = [],
    right = [];
  for (const tr of tris)
    clipTriByDistances(
      tr,
      tr.map((v) => v[0] * nx + v[2] * nz - cutVal),
      left,
      right
    );
  return [left, right];
}

/**
 * Clips a 3D triangle list against the horizontal plane `y = cutY` into `[below, above]` triangle lists.
 * Quads produced by plane intersections are fan-triangulated into 2 triangles.
 * @param {Triangle3D[]} tris Input triangles.
 * @param {number} cutY Clipping plane height `Y` (meters).
 * @returns {[Triangle3D[], Triangle3D[]]} `[below, above]`.
 */
export function clipTrianglesByPlaneY(tris, cutY) {
  const below = [],
    above = [];
  for (const tr of tris)
    clipTriByDistances(
      tr,
      tr.map((v) => v[1] - cutY),
      below,
      above
    );
  return [below, above];
}

const flattenTriangles = (tris) => tris.flat();

function scanDirSplit(items, allPts, nx, nz, cleanOpts, cfg, splitFn, minHalf, toPts, scoreCap) {
  let minD = Infinity;
  let maxD = -Infinity;
  for (const p of allPts) {
    const v = p[0] * nx + p[2] * nz;
    minD = Math.min(minD, v);
    maxD = Math.max(maxD, v);
  }
  if (maxD - minD < 0.25) return null;
  let best = null;
  let cap = scoreCap;
  for (let s = 1; s <= cfg.splitSamples; s++) {
    const [a, b] = splitFn(items, nx, nz, minD + (maxD - minD) * (0.2 + (0.6 * s) / (cfg.splitSamples + 1)));
    if (a.length < minHalf || b.length < minHalf) continue;
    const [obbA, obbB] = [fitObbFromPoints(toPts(a), cleanOpts), fitObbFromPoints(toPts(b), cleanOpts)];
    const score = obbA.volume + obbB.volume;
    if (score < cap - 1e-5) {
      cap = score;
      best = { a, b, obbA, obbB, score };
    }
  }
  return best;
}

function findBestSplit(items, allPts, single, cleanOpts, cfg, splitFn, minHalf, toPts) {
  const dirs = cfg.orientedSplit
    ? Array.from({ length: 6 }, (_, i) => [Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6)])
    : cfg.splitAxis === 2
      ? [[0, 1]]
      : [[1, 0]];
  let best = null;
  let cap = single.volume * (1 - cfg.minGain);
  for (const [nx, nz] of dirs) {
    const cand = scanDirSplit(items, allPts, nx, nz, cleanOpts, cfg, splitFn, minHalf, toPts, cap);
    if (cand) {
      cap = cand.score;
      best = cand;
    }
  }
  return best;
}

function runObbTree(items, single, cleanOpts, cfg, splitFn, minLeaf, minHalf, toPts) {
  const leaves = [{ items, obb: single }];
  while (leaves.length < cfg.maxBoxes) {
    let pickIdx = -1,
      worst = 0;
    leaves.forEach((l, i) => {
      if (
        l.obb.fillRatio < cfg.targetFillRatio &&
        l.items.length >= minLeaf &&
        l.obb.volume * (1 - l.obb.fillRatio) > worst
      ) {
        worst = l.obb.volume * (1 - l.obb.fillRatio);
        pickIdx = i;
      }
    });
    if (pickIdx < 0) break;
    const t = leaves[pickIdx];
    const best = findBestSplit(t.items, toPts(t.items), t.obb, cleanOpts, cfg, splitFn, minHalf, toPts);
    if (!best) break;
    leaves.splice(pickIdx, 1, { items: best.a, obb: best.obbA }, { items: best.b, obb: best.obbB });
  }
  return leaves
    .sort((a, b) => (cfg.splitAxis === 2 ? a.obb.cz - b.obb.cz : Math.abs(a.obb.cx) - Math.abs(b.obb.cx)))
    .map((l) => l.obb);
}

/**
 * Partitions a 3D point cloud into up to `maxBoxes` OBBs by greedily splitting the lowest-fill-ratio leaf
 * until `targetFillRatio` is reached or volume gain falls below `minGain`.
 * @param {Array<[number, number, number]>} points Input 3D points `[x, y, z]` (meters).
 * @param {FitMultiObbOptions} [options={}]
 * @returns {ObbBox[]} Sorted OBBs (along Z when `splitAxis === 2`, else by `|cx|`).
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
  if (maxBoxes <= 1 || pts.length < 16 || single.fillRatio >= targetFillRatio) return [single];
  const splitPts = (arr, nx, nz, cut) => {
    const l = [],
      r = [];
    for (const p of arr) {
      const d = p[0] * nx + p[2] * nz;
      if (d <= cut + overlap) l.push(p);
      if (d >= cut - overlap) r.push(p);
    }
    return [l, r];
  };
  return runObbTree(
    pts,
    single,
    cleanOpts,
    { maxBoxes, splitAxis, orientedSplit, targetFillRatio, minGain, splitSamples },
    splitPts,
    16,
    8,
    (x) => x
  );
}

function filterTrianglesByBounds(tris, trim) {
  if (!trim || tris.length < 4) return tris;
  const kept = filterOutlierPoints(flattenTriangles(tris), trim);
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (const [x, y, z] of kept) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const filtered = tris.filter((t) => {
    const [cx, cy, cz] = [
      (t[0][0] + t[1][0] + t[2][0]) / 3,
      (t[0][1] + t[1][1] + t[2][1]) / 3,
      (t[0][2] + t[1][2] + t[2][2]) / 3,
    ];
    return cx >= minX && cx <= maxX && cy >= minY && cy <= maxY && cz >= minZ && cz <= maxZ;
  });
  return filtered.length >= 2 ? filtered : tris;
}

/**
 * Partitions a 3D triangle soup into up to `maxBoxes` OBBs by clipping triangles across XZ split planes
 * until `targetFillRatio` is reached or volume gain falls below `minGain`.
 * @param {Triangle3D[]} triangles Input 3D triangles (meters).
 * @param {FitMultiObbOptions} [options={}]
 * @returns {ObbBox[]} Sorted OBBs (along Z when `splitAxis === 2`, else by `|cx|`).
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
  if (!tris?.length) return [fitObbFromPoints([], cleanOpts)];
  const single = fitObbFromPoints(flattenTriangles(tris), cleanOpts);
  if (maxBoxes <= 1 || tris.length < 4 || single.fillRatio >= targetFillRatio) return [single];
  return runObbTree(
    tris,
    single,
    cleanOpts,
    { maxBoxes, splitAxis, orientedSplit, targetFillRatio, minGain, splitSamples },
    clipTrianglesByPlaneXZ,
    4,
    2,
    flattenTriangles
  );
}

/**
 * Mirrors an {@link ObbBox} across the YZ symmetry plane (`x = 0`), negating `cx`, `ry`, and `rz`.
 * @param {ObbBox} obb
 * @returns {ObbBox}
 */
export const mirrorObbX = (obb) => ({ ...obb, cx: round3(-obb.cx), ry: round3(-obb.ry), rz: round3(-obb.rz) });
