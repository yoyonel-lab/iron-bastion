/**
 * Flat typed-array Bounding Volume Hierarchy (BVH) over static 3D triangles.
 * Pure foundational math module (`src/core/`, zero Three.js rendering dependency):
 * - Möller–Trumbore ray-triangle intersection with exact geometric backface detection
 * - Fast early-out shadow / occlusion ray traversal (`anyHitBvh`)
 * - Exact 3D point-to-triangle distance (Ericson Voronoi regions) with BVH branch-and-bound pruning
 */

export const TRI_FLAG_SOLID = 1;
export const TRI_FLAG_EMISSIVE = 2;

const EPS = 1e-7;

function computeTriBounds(v0, v1, v2, count) {
  const minX = new Float32Array(count);
  const minY = new Float32Array(count);
  const minZ = new Float32Array(count);
  const maxX = new Float32Array(count);
  const maxY = new Float32Array(count);
  const maxZ = new Float32Array(count);
  const centX = new Float32Array(count);
  const centY = new Float32Array(count);
  const centZ = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const o = i * 3;
    const ax = v0[o];
    const ay = v0[o + 1];
    const az = v0[o + 2];
    const bx = v1[o];
    const by = v1[o + 1];
    const bz = v1[o + 2];
    const cx = v2[o];
    const cy = v2[o + 1];
    const cz = v2[o + 2];

    minX[i] = Math.min(ax, bx, cx);
    minY[i] = Math.min(ay, by, cy);
    minZ[i] = Math.min(az, bz, cz);
    maxX[i] = Math.max(ax, bx, cx);
    maxY[i] = Math.max(ay, by, cy);
    maxZ[i] = Math.max(az, bz, cz);
    centX[i] = (ax + bx + cx) * (1 / 3);
    centY[i] = (ay + by + cy) * (1 / 3);
    centZ[i] = (az + bz + cz) * (1 / 3);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ, centX, centY, centZ };
}

function computeRangeBounds(order, start, end, tb, out) {
  let bMinX = Infinity;
  let bMinY = Infinity;
  let bMinZ = Infinity;
  let bMaxX = -Infinity;
  let bMaxY = -Infinity;
  let bMaxZ = -Infinity;
  let cMinX = Infinity;
  let cMinY = Infinity;
  let cMinZ = Infinity;
  let cMaxX = -Infinity;
  let cMaxY = -Infinity;
  let cMaxZ = -Infinity;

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
  out.bMinX = bMinX;
  out.bMinY = bMinY;
  out.bMinZ = bMinZ;
  out.bMaxX = bMaxX;
  out.bMaxY = bMaxY;
  out.bMaxZ = bMaxZ;
  out.cMinX = cMinX;
  out.cMinY = cMinY;
  out.cMinZ = cMinZ;
  out.cMaxX = cMaxX;
  out.cMaxY = cMaxY;
  out.cMaxZ = cMaxZ;
}

function partitionRange(order, start, end, centArr, splitPos) {
  let i = start;
  let j = end - 1;
  while (i <= j) {
    if (centArr[order[i]] < splitPos) {
      i++;
    } else {
      const tmp = order[i];
      order[i] = order[j];
      order[j] = tmp;
      j--;
    }
  }
  return i;
}

function pickSplitAxis(rb) {
  const ex = rb.cMaxX - rb.cMinX;
  const ey = rb.cMaxY - rb.cMinY;
  const ez = rb.cMaxZ - rb.cMinZ;
  if (ex >= ey && ex >= ez) return { axis: 0, extent: ex, mid: 0.5 * (rb.cMinX + rb.cMaxX) };
  if (ey >= ez) return { axis: 1, extent: ey, mid: 0.5 * (rb.cMinY + rb.cMaxY) };
  return { axis: 2, extent: ez, mid: 0.5 * (rb.cMinZ + rb.cMaxZ) };
}

/**
 * Builds a flat-array BVH over triangle geometry buffers.
 * `tris`: `{ count, v0, v1, v2, norm, albedo, emissive, metalness, flags, kindId, matId }`.
 */
export function buildTriangleBvh(tris, { maxLeafTris = 6 } = {}) {
  const count = tris.count | 0;
  const order = new Int32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;

  if (count === 0) {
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

    const sp = pickSplitAxis(rb);
    const centArr = sp.axis === 0 ? tb.centX : sp.axis === 1 ? tb.centY : tb.centZ;
    let mid = sp.extent > 1e-6 ? partitionRange(order, start, end, centArr, sp.mid) : (start + end) >> 1;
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

function rayAabbNear(bounds, bo, ox, oy, oz, invX, invY, invZ, maxT) {
  const tx1 = (bounds[bo] - ox) * invX;
  const tx2 = (bounds[bo + 3] - ox) * invX;
  let tmin = tx1 < tx2 ? tx1 : tx2;
  let tmax = tx1 < tx2 ? tx2 : tx1;

  const ty1 = (bounds[bo + 1] - oy) * invY;
  const ty2 = (bounds[bo + 4] - oy) * invY;
  const tyn = ty1 < ty2 ? ty1 : ty2;
  const tyx = ty1 < ty2 ? ty2 : ty1;
  if (tyn > tmin) tmin = tyn;
  if (tyx < tmax) tmax = tyx;

  const tz1 = (bounds[bo + 2] - oz) * invZ;
  const tz2 = (bounds[bo + 5] - oz) * invZ;
  const tzn = tz1 < tz2 ? tz1 : tz2;
  const tzx = tz1 < tz2 ? tz2 : tz1;
  if (tzn > tmin) tmin = tzn;
  if (tzx < tmax) tmax = tzx;

  return tmax >= Math.max(0.0, tmin) && tmin <= maxT ? tmin : Infinity;
}

function rayTriangleT(tris, triIdx, ox, oy, oz, dx, dy, dz, maxT) {
  const o = triIdx * 3;
  const ax = tris.v0[o];
  const ay = tris.v0[o + 1];
  const az = tris.v0[o + 2];
  const e1x = tris.v1[o] - ax;
  const e1y = tris.v1[o + 1] - ay;
  const e1z = tris.v1[o + 2] - az;
  const e2x = tris.v2[o] - ax;
  const e2y = tris.v2[o + 1] - ay;
  const e2z = tris.v2[o + 2] - az;

  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (det > -EPS && det < EPS) return -1;

  const invDet = 1 / det;
  const tx = ox - ax;
  const ty = oy - ay;
  const tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < 0 || u > 1) return -1;

  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < 0 || u + v > 1) return -1;

  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > 1e-4 && t < maxT ? t : -1;
}

function pushOrderedChildren(bvh, node, ox, oy, oz, invX, invY, invZ, maxT, stack, sp) {
  const l = bvh.leftOrStart[node];
  const r = bvh.rightOrCount[node];
  const dl = rayAabbNear(bvh.bounds, l * 6, ox, oy, oz, invX, invY, invZ, maxT);
  const dr = rayAabbNear(bvh.bounds, r * 6, ox, oy, oz, invX, invY, invZ, maxT);
  if (dl < dr) {
    if (dr < Infinity) stack[sp++] = r;
    if (dl < Infinity) stack[sp++] = l;
  } else {
    if (dl < Infinity) stack[sp++] = l;
    if (dr < Infinity) stack[sp++] = r;
  }
  return sp;
}

const _rayStack = new Int32Array(96);

function testLeafRaycast(bvh, node, ox, oy, oz, dx, dy, dz, solidOnly, st) {
  const { tris, order, leftOrStart, rightOrCount } = bvh;
  const flags = tris.flags;
  const start = leftOrStart[node];
  const end = start + rightOrCount[node];
  for (let i = start; i < end; i++) {
    const ti = order[i];
    if (solidOnly && !(flags[ti] & TRI_FLAG_SOLID)) continue;
    const t = rayTriangleT(tris, ti, ox, oy, oz, dx, dy, dz, st.bestT);
    if (t > 0) {
      st.bestT = t;
      st.bestTri = ti;
    }
  }
}

function testLeafAnyHit(bvh, node, ox, oy, oz, dx, dy, dz, maxT, solidOnly) {
  const { tris, order, leftOrStart, rightOrCount } = bvh;
  const flags = tris.flags;
  const start = leftOrStart[node];
  const end = start + rightOrCount[node];
  for (let i = start; i < end; i++) {
    const ti = order[i];
    if (solidOnly && !(flags[ti] & TRI_FLAG_SOLID)) continue;
    if (rayTriangleT(tris, ti, ox, oy, oz, dx, dy, dz, maxT) > 0) return true;
  }
  return false;
}

function invDirComponent(d) {
  return Math.abs(d) > 1e-12 ? 1 / d : 1e12;
}

/**
 * Closest ray-triangle hit along `(ox, oy, oz) + t*(dx, dy, dz)` for `t in (1e-4, maxT)`.
 * Returns `null` on miss, or `{ t, triIdx, nx, ny, nz, backface }`.
 */
export function raycastBvh(bvh, ox, oy, oz, dx, dy, dz, maxT = 100.0, solidOnly = false) {
  if (!bvh || bvh.nodeCount === 0) return null;
  const invX = invDirComponent(dx);
  const invY = invDirComponent(dy);
  const invZ = invDirComponent(dz);
  if (rayAabbNear(bvh.bounds, 0, ox, oy, oz, invX, invY, invZ, maxT) === Infinity) return null;

  const st = { bestT: maxT, bestTri: -1 };
  let sp = 0;
  _rayStack[sp++] = 0;

  while (sp > 0) {
    const node = _rayStack[--sp];
    if (bvh.isLeaf[node]) {
      testLeafRaycast(bvh, node, ox, oy, oz, dx, dy, dz, solidOnly, st);
    } else {
      sp = pushOrderedChildren(bvh, node, ox, oy, oz, invX, invY, invZ, st.bestT, _rayStack, sp);
    }
  }

  if (st.bestTri < 0) return null;
  const no = st.bestTri * 3;
  const nx = bvh.tris.norm[no];
  const ny = bvh.tris.norm[no + 1];
  const nz = bvh.tris.norm[no + 2];
  return {
    t: st.bestT,
    triIdx: st.bestTri,
    nx,
    ny,
    nz,
    backface: dx * nx + dy * ny + dz * nz > 0,
  };
}

/**
 * Early-out occlusion ray test (returns `true` if any matching triangle is hit within `(1e-4, maxT)`).
 */
export function anyHitBvh(bvh, ox, oy, oz, dx, dy, dz, maxT = 100.0, solidOnly = true) {
  if (!bvh || bvh.nodeCount === 0) return false;
  const invX = invDirComponent(dx);
  const invY = invDirComponent(dy);
  const invZ = invDirComponent(dz);
  if (rayAabbNear(bvh.bounds, 0, ox, oy, oz, invX, invY, invZ, maxT) === Infinity) return false;

  let sp = 0;
  _rayStack[sp++] = 0;

  while (sp > 0) {
    const node = _rayStack[--sp];
    if (bvh.isLeaf[node]) {
      if (testLeafAnyHit(bvh, node, ox, oy, oz, dx, dy, dz, maxT, solidOnly)) return true;
    } else {
      sp = pushOrderedChildren(bvh, node, ox, oy, oz, invX, invY, invZ, maxT, _rayStack, sp);
    }
  }
  return false;
}

function pointAabbDistSq(bounds, bo, px, py, pz) {
  const dx = px < bounds[bo] ? bounds[bo] - px : px > bounds[bo + 3] ? px - bounds[bo + 3] : 0;
  const dy = py < bounds[bo + 1] ? bounds[bo + 1] - py : py > bounds[bo + 4] ? py - bounds[bo + 4] : 0;
  const dz = pz < bounds[bo + 2] ? bounds[bo + 2] - pz : pz > bounds[bo + 5] ? pz - bounds[bo + 5] : 0;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Exact closest point on triangle (A, B, C) to query point P (Christer Ericson, RTCD §5.1.5).
 * Writes closest point into `out` (`cx, cy, cz`) and returns squared distance.
 */
function closestPointOnTriSq(tris, triIdx, px, py, pz, out) {
  const o = triIdx * 3;
  const ax = tris.v0[o];
  const ay = tris.v0[o + 1];
  const az = tris.v0[o + 2];
  const abx = tris.v1[o] - ax;
  const aby = tris.v1[o + 1] - ay;
  const abz = tris.v1[o + 2] - az;
  const acx = tris.v2[o] - ax;
  const acy = tris.v2[o + 1] - ay;
  const acz = tris.v2[o + 2] - az;

  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    out.cx = ax;
    out.cy = ay;
    out.cz = az;
    return apx * apx + apy * apy + apz * apz;
  }

  const bpx = px - tris.v1[o];
  const bpy = py - tris.v1[o + 1];
  const bpz = pz - tris.v1[o + 2];
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    out.cx = tris.v1[o];
    out.cy = tris.v1[o + 1];
    out.cz = tris.v1[o + 2];
    return bpx * bpx + bpy * bpy + bpz * bpz;
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    out.cx = ax + v * abx;
    out.cy = ay + v * aby;
    out.cz = az + v * abz;
    const dx = px - out.cx;
    const dy = py - out.cy;
    const dz = pz - out.cz;
    return dx * dx + dy * dy + dz * dz;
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
  const cpx = px - tris.v2[o];
  const cpy = py - tris.v2[o + 1];
  const cpz = pz - tris.v2[o + 2];
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    out.cx = tris.v2[o];
    out.cy = tris.v2[o + 1];
    out.cz = tris.v2[o + 2];
    return cpx * cpx + cpy * cpy + cpz * cpz;
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    out.cx = ax + w * acx;
    out.cy = ay + w * acy;
    out.cz = az + w * acz;
    const dx = px - out.cx;
    const dy = py - out.cy;
    const dz = pz - out.cz;
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    out.cx = tris.v1[o] + w * (tris.v2[o] - tris.v1[o]);
    out.cy = tris.v1[o + 1] + w * (tris.v2[o + 1] - tris.v1[o + 1]);
    out.cz = tris.v1[o + 2] + w * (tris.v2[o + 2] - tris.v1[o + 2]);
    const dx = px - out.cx;
    const dy = py - out.cy;
    const dz = pz - out.cz;
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vcFrom(d1, d2, d3, d4));
  const v = vb * denom;
  const w = vcFrom(d1, d2, d3, d4) * denom;
  out.cx = ax + abx * v + acx * w;
  out.cy = ay + aby * v + acy * w;
  out.cz = az + abz * v + acz * w;
  const dx = px - out.cx;
  const dy = py - out.cy;
  const dz = pz - out.cz;
  return dx * dx + dy * dy + dz * dz;
}

function vcFrom(d1, d2, d3, d4) {
  return d1 * d4 - d3 * d2;
}

function pushNearestChildren(bvh, node, px, py, pz, bestDistSq, stack, sp) {
  const l = bvh.leftOrStart[node];
  const r = bvh.rightOrCount[node];
  const dl = pointAabbDistSq(bvh.bounds, l * 6, px, py, pz);
  const dr = pointAabbDistSq(bvh.bounds, r * 6, px, py, pz);
  if (dl < dr) {
    if (dr < bestDistSq) stack[sp++] = r;
    if (dl < bestDistSq) stack[sp++] = l;
  } else {
    if (dl < bestDistSq) stack[sp++] = l;
    if (dr < bestDistSq) stack[sp++] = r;
  }
  return sp;
}

function testLeafNearest(bvh, node, px, py, pz, solidOnly, st) {
  const { tris, order, leftOrStart, rightOrCount } = bvh;
  const flags = tris.flags;
  const start = leftOrStart[node];
  const end = start + rightOrCount[node];
  for (let i = start; i < end; i++) {
    const ti = order[i];
    if (solidOnly && !(flags[ti] & TRI_FLAG_SOLID)) continue;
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
 * Exact minimum Euclidean distance from `(px, py, pz)` to the nearest matching triangle in `bvh`.
 * Returns `null` if no triangle lies within `maxDist`, else `{ dist, triIdx, cx, cy, cz, nx, ny, nz }`.
 */
export function nearestTriangleBvh(bvh, px, py, pz, maxDist = Infinity, solidOnly = true) {
  if (!bvh || bvh.nodeCount === 0) return null;
  const st = { bestDistSq: maxDist * maxDist, bestTri: -1, cx: 0, cy: 0, cz: 0, tmp: { cx: 0, cy: 0, cz: 0 } };
  if (pointAabbDistSq(bvh.bounds, 0, px, py, pz) >= st.bestDistSq) return null;

  let sp = 0;
  _rayStack[sp++] = 0;

  while (sp > 0) {
    const node = _rayStack[--sp];
    if (pointAabbDistSq(bvh.bounds, node * 6, px, py, pz) >= st.bestDistSq) continue;
    if (bvh.isLeaf[node]) {
      testLeafNearest(bvh, node, px, py, pz, solidOnly, st);
    } else {
      sp = pushNearestChildren(bvh, node, px, py, pz, st.bestDistSq, _rayStack, sp);
    }
  }

  if (st.bestTri < 0) return null;
  const no = st.bestTri * 3;
  return {
    dist: Math.sqrt(st.bestDistSq),
    triIdx: st.bestTri,
    cx: st.cx,
    cy: st.cy,
    cz: st.cz,
    nx: bvh.tris.norm[no],
    ny: bvh.tris.norm[no + 1],
    nz: bvh.tris.norm[no + 2],
  };
}
