// @ts-check
/**
 * Packed SOA triangle soup consumed by {@link buildTriangleBvh}.
 * Vertex, normal, and flag buffers are indexed per triangle (`0 .. count - 1`).
 * @typedef {Object} TriangleSoup
 * @property {number} count Number of triangles.
 * @property {Float32Array} v0 Vertex 0 XYZ positions (`length >= count * 3`).
 * @property {Float32Array} v1 Vertex 1 XYZ positions (`length >= count * 3`).
 * @property {Float32Array} v2 Vertex 2 XYZ positions (`length >= count * 3`).
 * @property {Float32Array} [norm] Optional unit face normals XYZ (`length >= count * 3`).
 * @property {Uint8Array} [flags] Optional per-triangle bitmask ({@link TRI_FLAG_SOLID}, {@link TRI_FLAG_EMISSIVE}).
 */

/**
 * Full triangle soup carrying precomputed face normals and solid/emissive flags for ray/nearest queries.
 * @typedef {TriangleSoup & { norm: Float32Array, flags: Uint8Array }} QueryableTriangleSoup
 */

/**
 * Flat typed-array AABB BVH structure built by {@link buildTriangleBvh}.
 * @template {TriangleSoup} [T=TriangleSoup]
 * @typedef {Object} TriangleBvh
 * @property {T} tris Source triangle soup reference.
 * @property {Int32Array} order Reordered triangle indices (`length === tris.count`).
 * @property {number} nodeCount Total allocated BVH nodes (`0` when empty).
 * @property {Float32Array} bounds Flat node AABBs `[minX, minY, minZ, maxX, maxY, maxZ]` (`6` floats/node).
 * @property {Int32Array} leftOrStart Left child node index (internal) or start offset into `order` (leaf).
 * @property {Int32Array} rightOrCount Right child node index (internal) or triangle count (leaf).
 * @property {Uint8Array} isLeaf `1` for leaf nodes, `0` for internal nodes.
 */

/**
 * BVH guaranteed at type level to carry face normals and solid/emissive flags for ray/nearest queries.
 * @typedef {TriangleBvh<QueryableTriangleSoup>} QueryableTriangleBvh
 */

/**
 * Closest ray-triangle intersection record returned by {@link raycastBvh}.
 * @typedef {Object} RayHit
 * @property {number} t Parametric distance along `(dx, dy, dz)` (meters when direction is unit-length).
 * @property {number} triIdx Index into `bvh.tris` buffers.
 * @property {number} nx Face normal X.
 * @property {number} ny Face normal Y.
 * @property {number} nz Face normal Z.
 * @property {boolean} backface `true` if `dot(rayDir, faceNormal) > 0`.
 */

/**
 * Nearest-point surface query result returned by {@link nearestTriangleBvh}.
 * @typedef {Object} NearestHit
 * @property {number} dist Euclidean distance from query point to closest triangle point (meters).
 * @property {number} triIdx Index into `bvh.tris` buffers.
 * @property {number} cx Closest point X (meters).
 * @property {number} cy Closest point Y (meters).
 * @property {number} cz Closest point Z (meters).
 * @property {number} nx Face normal X.
 * @property {number} ny Face normal Y.
 * @property {number} nz Face normal Z.
 */

/** Triangle flag bit indicating an opaque/solid occluder included in `solidOnly` queries. */
export const TRI_FLAG_SOLID = 1;
/** Triangle flag bit indicating an emissive surface. */
export const TRI_FLAG_EMISSIVE = 2;

const EPS = 1e-7;
const RAY_STACK_CAPACITY = 96;
const RAY_MIN_T = 1e-4;
// Keep /* @__PURE__ */ on top-level `new TypedArray(CONST)` (and lazy-chunk `Object.freeze(...)`) so Rolldown preserves chunking.
const _rayStack = /* @__PURE__ */ new Int32Array(RAY_STACK_CAPACITY);
const invDir = (d) => (Math.abs(d) > 1e-12 ? 1 / d : 1e12);

function computeTriBounds(v0, v1, v2, count) {
  const f = () => new Float32Array(count);
  const tb = {
    minX: f(),
    minY: f(),
    minZ: f(),
    maxX: f(),
    maxY: f(),
    maxZ: f(),
    centX: f(),
    centY: f(),
    centZ: f(),
  };
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    const [ax, ay, az] = [v0[o], v0[o + 1], v0[o + 2]];
    const [bx, by, bz] = [v1[o], v1[o + 1], v1[o + 2]];
    const [cx, cy, cz] = [v2[o], v2[o + 1], v2[o + 2]];
    tb.minX[i] = Math.min(ax, bx, cx);
    tb.minY[i] = Math.min(ay, by, cy);
    tb.minZ[i] = Math.min(az, bz, cz);
    tb.maxX[i] = Math.max(ax, bx, cx);
    tb.maxY[i] = Math.max(ay, by, cy);
    tb.maxZ[i] = Math.max(az, bz, cz);
    tb.centX[i] = (ax + bx + cx) * (1 / 3);
    tb.centY[i] = (ay + by + cy) * (1 / 3);
    tb.centZ[i] = (az + bz + cz) * (1 / 3);
  }
  return tb;
}

function computeRangeBounds(order, start, end, tb, out) {
  let bMinX = Infinity,
    bMinY = Infinity,
    bMinZ = Infinity,
    bMaxX = -Infinity,
    bMaxY = -Infinity,
    bMaxZ = -Infinity;
  let cMinX = Infinity,
    cMinY = Infinity,
    cMinZ = Infinity,
    cMaxX = -Infinity,
    cMaxY = -Infinity,
    cMaxZ = -Infinity;
  for (let i = start; i < end; i++) {
    const t = order[i];
    bMinX = Math.min(bMinX, tb.minX[t]);
    bMinY = Math.min(bMinY, tb.minY[t]);
    bMinZ = Math.min(bMinZ, tb.minZ[t]);
    bMaxX = Math.max(bMaxX, tb.maxX[t]);
    bMaxY = Math.max(bMaxY, tb.maxY[t]);
    bMaxZ = Math.max(bMaxZ, tb.maxZ[t]);
    cMinX = Math.min(cMinX, tb.centX[t]);
    cMinY = Math.min(cMinY, tb.centY[t]);
    cMinZ = Math.min(cMinZ, tb.centZ[t]);
    cMaxX = Math.max(cMaxX, tb.centX[t]);
    cMaxY = Math.max(cMaxY, tb.centY[t]);
    cMaxZ = Math.max(cMaxZ, tb.centZ[t]);
  }
  Object.assign(out, { bMinX, bMinY, bMinZ, bMaxX, bMaxY, bMaxZ, cMinX, cMinY, cMinZ, cMaxX, cMaxY, cMaxZ });
}

function partitionRange(order, start, end, centArr, splitPos) {
  let i = start;
  let j = end - 1;
  while (i <= j) {
    if (centArr[order[i]] < splitPos) i++;
    else {
      [order[i], order[j]] = [order[j], order[i]];
      j--;
    }
  }
  return i;
}

/**
 * Builds a flat typed-array AABB BVH over `tris` using longest-centroid-extent midpoint partitioning.
 * Leaf triangle order is stored indirectly in `order`; source buffers in `tris` are never mutated.
 * @template {TriangleSoup} T
 * @param {T} tris Source SOA triangle soup.
 * @param {{ maxLeafTris?: number }} [options={}]
 * @returns {TriangleBvh<T>}
 */
export function buildTriangleBvh(tris, { maxLeafTris = 6 } = {}) {
  const count = tris.count | 0;
  const order = Int32Array.from({ length: count }, (_, i) => i);
  if (!count) {
    return {
      tris,
      order,
      nodeCount: 0,
      bounds: new Float32Array(0),
      leftOrStart: new Int32Array(0),
      rightOrCount: new Int32Array(0),
      isLeaf: new Uint8Array(0),
    };
  }
  const maxNodes = Math.max(1, count * 2);
  const bounds = new Float32Array(maxNodes * 6);
  const leftOrStart = new Int32Array(maxNodes);
  const rightOrCount = new Int32Array(maxNodes);
  const isLeaf = new Uint8Array(maxNodes);
  const tb = computeTriBounds(tris.v0, tris.v1, tris.v2, count);
  const rb = {};
  let nodeCount = 0;

  function buildNode(start, end) {
    const idx = nodeCount++;
    computeRangeBounds(order, start, end, tb, rb);
    const bo = idx * 6;
    bounds[bo] = rb.bMinX;
    bounds[bo + 1] = rb.bMinY;
    bounds[bo + 2] = rb.bMinZ;
    bounds[bo + 3] = rb.bMaxX;
    bounds[bo + 4] = rb.bMaxY;
    bounds[bo + 5] = rb.bMaxZ;
    const n = end - start;
    if (n <= maxLeafTris) {
      isLeaf[idx] = 1;
      leftOrStart[idx] = start;
      rightOrCount[idx] = n;
      return idx;
    }
    const [ex, ey, ez] = [rb.cMaxX - rb.cMinX, rb.cMaxY - rb.cMinY, rb.cMaxZ - rb.cMinZ];
    const [extent, midPos, centArr] =
      ex >= ey && ex >= ez
        ? [ex, 0.5 * (rb.cMinX + rb.cMaxX), tb.centX]
        : ey >= ez
          ? [ey, 0.5 * (rb.cMinY + rb.cMaxY), tb.centY]
          : [ez, 0.5 * (rb.cMinZ + rb.cMaxZ), tb.centZ];
    let mid = extent > 1e-6 ? partitionRange(order, start, end, centArr, midPos) : (start + end) >> 1;
    if (mid <= start || mid >= end) mid = (start + end) >> 1;
    isLeaf[idx] = 0;
    leftOrStart[idx] = buildNode(start, mid);
    rightOrCount[idx] = buildNode(mid, end);
    return idx;
  }

  buildNode(0, count);
  return {
    tris,
    order,
    nodeCount,
    bounds: bounds.subarray(0, nodeCount * 6),
    leftOrStart: leftOrStart.subarray(0, nodeCount),
    rightOrCount: rightOrCount.subarray(0, nodeCount),
    isLeaf: isLeaf.subarray(0, nodeCount),
  };
}

function rayAabbNear(b, bo, ox, oy, oz, ix, iy, iz, maxT) {
  const tx1 = (b[bo] - ox) * ix,
    tx2 = (b[bo + 3] - ox) * ix;
  const ty1 = (b[bo + 1] - oy) * iy,
    ty2 = (b[bo + 4] - oy) * iy;
  const tz1 = (b[bo + 2] - oz) * iz,
    tz2 = (b[bo + 5] - oz) * iz;
  const tmin = Math.max(Math.min(tx1, tx2), Math.min(ty1, ty2), Math.min(tz1, tz2));
  const tmax = Math.min(Math.max(tx1, tx2), Math.max(ty1, ty2), Math.max(tz1, tz2));
  return tmax >= Math.max(0, tmin) && tmin <= maxT ? tmin : Infinity;
}

function rayTriangleT(tris, triIdx, ox, oy, oz, dx, dy, dz, maxT) {
  const o = triIdx * 3;
  const ax = tris.v0[o],
    ay = tris.v0[o + 1],
    az = tris.v0[o + 2];
  const e1x = tris.v1[o] - ax,
    e1y = tris.v1[o + 1] - ay,
    e1z = tris.v1[o + 2] - az;
  const e2x = tris.v2[o] - ax,
    e2y = tris.v2[o + 1] - ay,
    e2z = tris.v2[o + 2] - az;
  const px = dy * e2z - dz * e2y,
    py = dz * e2x - dx * e2z,
    pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (det > -EPS && det < EPS) return -1;
  const invDet = 1 / det;
  const tx = ox - ax,
    ty = oy - ay,
    tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < 0 || u > 1) return -1;
  const qx = ty * e1z - tz * e1y,
    qy = tz * e1x - tx * e1z,
    qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < 0 || u + v > 1) return -1;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > RAY_MIN_T && t < maxT ? t : -1;
}

function pushPairOrdered(l, r, dl, dr, limit, stack, sp) {
  if (dl < dr) {
    if (dr < limit) stack[sp++] = r;
    if (dl < limit) stack[sp++] = l;
  } else {
    if (dl < limit) stack[sp++] = l;
    if (dr < limit) stack[sp++] = r;
  }
  return sp;
}

function pushRayChildren(bvh, node, ox, oy, oz, ix, iy, iz, maxT, stack, sp) {
  const l = bvh.leftOrStart[node],
    r = bvh.rightOrCount[node];
  return pushPairOrdered(
    l,
    r,
    rayAabbNear(bvh.bounds, l * 6, ox, oy, oz, ix, iy, iz, maxT),
    rayAabbNear(bvh.bounds, r * 6, ox, oy, oz, ix, iy, iz, maxT),
    Infinity,
    stack,
    sp
  );
}

function readTriNormal(tris, ti, out) {
  const no = ti * 3;
  if (tris.norm) {
    out.nx = tris.norm[no];
    out.ny = tris.norm[no + 1];
    out.nz = tris.norm[no + 2];
    return;
  }
  const { v0, v1, v2 } = tris;
  const e1x = v1[no] - v0[no],
    e1y = v1[no + 1] - v0[no + 1],
    e1z = v1[no + 2] - v0[no + 2];
  const e2x = v2[no] - v0[no],
    e2y = v2[no + 1] - v0[no + 1],
    e2z = v2[no + 2] - v0[no + 2];
  const cx = e1y * e2z - e1z * e2y,
    cy = e1z * e2x - e1x * e2z,
    cz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(cx, cy, cz);
  const inv = len > EPS ? 1 / len : 0;
  out.nx = cx * inv;
  out.ny = cy * inv;
  out.nz = cz * inv;
}

const _normTmp = { nx: 0, ny: 0, nz: 0 };
const resolveSolidFlags = (tris, solidOnly) => (solidOnly ? tris.flags || null : null);

/**
 * Traces a ray against `bvh` and returns the closest hit in `(1e-4, maxT)` or `null` if none.
 * When `(dx, dy, dz)` is unit-length, `t` and `maxT` are Euclidean distances in meters.
 * Uses a shared module traversal stack (`96` entries max): non-reentrant.
 * Note: defaults `solidOnly = false` (unlike {@link anyHitBvh} and {@link nearestTriangleBvh}).
 * @param {QueryableTriangleBvh | null | undefined} bvh
 * @param {number} ox Ray origin X (meters).
 * @param {number} oy Ray origin Y (meters).
 * @param {number} oz Ray origin Z (meters).
 * @param {number} dx Ray direction X.
 * @param {number} dy Ray direction Y.
 * @param {number} dz Ray direction Z.
 * @param {number} [maxT=100.0] Exclusive upper parametric bound.
 * @param {boolean} [solidOnly=false] When `true`, skips triangles lacking {@link TRI_FLAG_SOLID}.
 * @returns {RayHit | null}
 */
export function raycastBvh(bvh, ox, oy, oz, dx, dy, dz, maxT = 100.0, solidOnly = false) {
  if (!bvh || !bvh.nodeCount) return null;
  const ix = invDir(dx),
    iy = invDir(dy),
    iz = invDir(dz);
  if (rayAabbNear(bvh.bounds, 0, ox, oy, oz, ix, iy, iz, maxT) === Infinity) return null;
  let bestT = maxT;
  let bestTri = -1;
  let sp = 0;
  _rayStack[sp++] = 0;
  const { tris, order, leftOrStart, rightOrCount, isLeaf } = bvh;
  const flags = resolveSolidFlags(tris, solidOnly);
  while (sp > 0) {
    const node = _rayStack[--sp];
    if (!isLeaf[node]) {
      sp = pushRayChildren(bvh, node, ox, oy, oz, ix, iy, iz, bestT, _rayStack, sp);
      continue;
    }
    for (let i = leftOrStart[node], end = i + rightOrCount[node]; i < end; i++) {
      const ti = order[i];
      if (flags && !(flags[ti] & TRI_FLAG_SOLID)) continue;
      const t = rayTriangleT(tris, ti, ox, oy, oz, dx, dy, dz, bestT);
      if (t > 0) {
        bestT = t;
        bestTri = ti;
      }
    }
  }
  if (bestTri < 0) return null;
  readTriNormal(tris, bestTri, _normTmp);
  const { nx, ny, nz } = _normTmp;
  return { t: bestT, triIdx: bestTri, nx, ny, nz, backface: dx * nx + dy * ny + dz * nz > 0 };
}

/**
 * Fast occlusion check returning `true` as soon as any triangle intersects the ray segment `(1e-4, maxT)`.
 * Uses the shared module traversal stack (`96` entries max): non-reentrant.
 * @param {QueryableTriangleBvh | null | undefined} bvh
 * @param {number} ox Ray origin X (meters).
 * @param {number} oy Ray origin Y (meters).
 * @param {number} oz Ray origin Z (meters).
 * @param {number} dx Ray direction X.
 * @param {number} dy Ray direction Y.
 * @param {number} dz Ray direction Z.
 * @param {number} [maxT=100.0] Exclusive upper parametric bound.
 * @param {boolean} [solidOnly=true] When `true`, tests only triangles with {@link TRI_FLAG_SOLID}.
 * @returns {boolean}
 */
export function anyHitBvh(bvh, ox, oy, oz, dx, dy, dz, maxT = 100.0, solidOnly = true) {
  if (!bvh || !bvh.nodeCount) return false;
  const ix = invDir(dx),
    iy = invDir(dy),
    iz = invDir(dz);
  if (rayAabbNear(bvh.bounds, 0, ox, oy, oz, ix, iy, iz, maxT) === Infinity) return false;
  let sp = 0;
  _rayStack[sp++] = 0;
  const { tris, order, leftOrStart, rightOrCount, isLeaf } = bvh;
  const flags = resolveSolidFlags(tris, solidOnly);
  while (sp > 0) {
    const node = _rayStack[--sp];
    if (!isLeaf[node]) {
      sp = pushRayChildren(bvh, node, ox, oy, oz, ix, iy, iz, maxT, _rayStack, sp);
      continue;
    }
    for (let i = leftOrStart[node], end = i + rightOrCount[node]; i < end; i++) {
      const ti = order[i];
      if (flags && !(flags[ti] & TRI_FLAG_SOLID)) continue;
      if (rayTriangleT(tris, ti, ox, oy, oz, dx, dy, dz, maxT) > 0) return true;
    }
  }
  return false;
}

function pointAabbDistSq(b, bo, px, py, pz) {
  const dx = px < b[bo] ? b[bo] - px : px > b[bo + 3] ? px - b[bo + 3] : 0;
  const dy = py < b[bo + 1] ? b[bo + 1] - py : py > b[bo + 4] ? py - b[bo + 4] : 0;
  const dz = pz < b[bo + 2] ? b[bo + 2] - pz : pz > b[bo + 5] ? pz - b[bo + 5] : 0;
  return dx * dx + dy * dy + dz * dz;
}

function setOutDistSq(out, px, py, pz, cx, cy, cz) {
  out.cx = cx;
  out.cy = cy;
  out.cz = cz;
  return (px - cx) ** 2 + (py - cy) ** 2 + (pz - cz) ** 2;
}

function closestPointOnTriRestSq(
  tris,
  o,
  ax,
  ay,
  az,
  abx,
  aby,
  abz,
  acx,
  acy,
  acz,
  px,
  py,
  pz,
  d1,
  d2,
  d3,
  d4,
  out
) {
  const [cpx, cpy, cpz] = [px - tris.v2[o], py - tris.v2[o + 1], pz - tris.v2[o + 2]];
  const [d5, d6] = [abx * cpx + aby * cpy + abz * cpz, acx * cpx + acy * cpy + acz * cpz];
  if (d6 >= 0 && d5 <= d6) return setOutDistSq(out, px, py, pz, tris.v2[o], tris.v2[o + 1], tris.v2[o + 2]);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return setOutDistSq(out, px, py, pz, ax + w * acx, ay + w * acy, az + w * acz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return setOutDistSq(
      out,
      px,
      py,
      pz,
      tris.v1[o] + w * (tris.v2[o] - tris.v1[o]),
      tris.v1[o + 1] + w * (tris.v2[o + 1] - tris.v1[o + 1]),
      tris.v1[o + 2] + w * (tris.v2[o + 2] - tris.v1[o + 2])
    );
  }
  const vc = d1 * d4 - d3 * d2;
  const denom = 1 / (va + vb + vc);
  const [v, w] = [vb * denom, vc * denom];
  return setOutDistSq(out, px, py, pz, ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}

function closestPointOnTriSq(tris, triIdx, px, py, pz, out) {
  const o = triIdx * 3;
  const [ax, ay, az] = [tris.v0[o], tris.v0[o + 1], tris.v0[o + 2]];
  const [abx, aby, abz] = [tris.v1[o] - ax, tris.v1[o + 1] - ay, tris.v1[o + 2] - az];
  const [acx, acy, acz] = [tris.v2[o] - ax, tris.v2[o + 1] - ay, tris.v2[o + 2] - az];
  const [apx, apy, apz] = [px - ax, py - ay, pz - az];
  const [d1, d2] = [abx * apx + aby * apy + abz * apz, acx * apx + acy * apy + acz * apz];
  if (d1 <= 0 && d2 <= 0) return setOutDistSq(out, px, py, pz, ax, ay, az);
  const [bpx, bpy, bpz] = [px - tris.v1[o], py - tris.v1[o + 1], pz - tris.v1[o + 2]];
  const [d3, d4] = [abx * bpx + aby * bpy + abz * bpz, acx * bpx + acy * bpy + acz * bpz];
  if (d3 >= 0 && d4 <= d3) return setOutDistSq(out, px, py, pz, tris.v1[o], tris.v1[o + 1], tris.v1[o + 2]);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return setOutDistSq(out, px, py, pz, ax + v * abx, ay + v * aby, az + v * abz);
  }
  return closestPointOnTriRestSq(
    tris,
    o,
    ax,
    ay,
    az,
    abx,
    aby,
    abz,
    acx,
    acy,
    acz,
    px,
    py,
    pz,
    d1,
    d2,
    d3,
    d4,
    out
  );
}

function scanNearestLeaf(bvh, node, px, py, pz, solidOnly, st) {
  const { tris, order, leftOrStart, rightOrCount } = bvh;
  const flags = resolveSolidFlags(tris, solidOnly);
  for (let i = leftOrStart[node], end = i + rightOrCount[node]; i < end; i++) {
    const ti = order[i];
    if (flags && !(flags[ti] & TRI_FLAG_SOLID)) continue;
    const dSq = closestPointOnTriSq(tris, ti, px, py, pz, st.tmp);
    if (dSq < st.bestDistSq) {
      st.bestDistSq = dSq;
      st.bestTri = ti;
      st.cx = st.tmp.cx;
      st.cy = st.tmp.cy;
      st.cz = st.tmp.cz;
    }
  }
}

/**
 * Finds the closest point on `bvh` within `maxDist` (exclusive) of `(px, py, pz)`.
 * Uses the shared module traversal stack (`96` entries max): non-reentrant.
 * @param {QueryableTriangleBvh | null | undefined} bvh
 * @param {number} px Query point X (meters).
 * @param {number} py Query point Y (meters).
 * @param {number} pz Query point Z (meters).
 * @param {number} [maxDist=Infinity] Maximum search radius (meters).
 * @param {boolean} [solidOnly=true] When `true`, tests only triangles with {@link TRI_FLAG_SOLID}.
 * @returns {NearestHit | null}
 */
export function nearestTriangleBvh(bvh, px, py, pz, maxDist = Infinity, solidOnly = true) {
  if (!bvh || !bvh.nodeCount) return null;
  const st = { bestDistSq: maxDist * maxDist, bestTri: -1, cx: 0, cy: 0, cz: 0, tmp: { cx: 0, cy: 0, cz: 0 } };
  if (pointAabbDistSq(bvh.bounds, 0, px, py, pz) >= st.bestDistSq) return null;
  let sp = 0;
  _rayStack[sp++] = 0;
  const { bounds, leftOrStart, rightOrCount, isLeaf, tris } = bvh;
  while (sp > 0) {
    const node = _rayStack[--sp];
    if (pointAabbDistSq(bounds, node * 6, px, py, pz) >= st.bestDistSq) continue;
    if (isLeaf[node]) scanNearestLeaf(bvh, node, px, py, pz, solidOnly, st);
    else {
      const l = leftOrStart[node],
        r = rightOrCount[node];
      sp = pushPairOrdered(
        l,
        r,
        pointAabbDistSq(bounds, l * 6, px, py, pz),
        pointAabbDistSq(bounds, r * 6, px, py, pz),
        st.bestDistSq,
        _rayStack,
        sp
      );
    }
  }
  if (st.bestTri < 0) return null;
  readTriNormal(tris, st.bestTri, _normTmp);
  return {
    dist: Math.sqrt(st.bestDistSq),
    triIdx: st.bestTri,
    cx: st.cx,
    cy: st.cy,
    cz: st.cz,
    nx: _normTmp.nx,
    ny: _normTmp.ny,
    nz: _normTmp.nz,
  };
}
