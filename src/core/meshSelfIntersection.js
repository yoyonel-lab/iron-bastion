// @ts-check
/**
 * Stage 2 geometric self-intersection detector: dual-tree BVH triangle-triangle intersection
 * (exact Möller crossing + 2D SAT coplanar overlap) on spatially welded triangles.
 */
import { buildTriangleBvh } from './triangleBvh.js';

const CROSS_INTERVAL_EPS = 1e-5;
const COPLANAR_EDGE_EPS = 1e-5;

const cross2 = (pu, pv, qu, qv, ru, rv) => (qu - pu) * (rv - pv) - (qv - pv) * (ru - pu);

function edgeSeparates2D(pu, pv, qu, qv, b0u, b0v, b1u, b1v, b2u, b2v) {
  const thresh = Math.hypot(qu - pu, qv - pv) * COPLANAR_EDGE_EPS;
  return (
    cross2(pu, pv, qu, qv, b0u, b0v) <= thresh &&
    cross2(pu, pv, qu, qv, b1u, b1v) <= thresh &&
    cross2(pu, pv, qu, qv, b2u, b2v) <= thresh
  );
}

function coplanarTrisOverlap2D(pos, a0, a1, a2, b0, b1, b2, dropAxis) {
  const uOff = dropAxis === 0 ? 1 : dropAxis === 1 ? 2 : 0;
  const vOff = dropAxis === 0 ? 2 : dropAxis === 1 ? 0 : 1;
  let a0u = pos[a0 * 3 + uOff];
  let a0v = pos[a0 * 3 + vOff];
  let a1u = pos[a1 * 3 + uOff];
  let a1v = pos[a1 * 3 + vOff];
  let a2u = pos[a2 * 3 + uOff];
  let a2v = pos[a2 * 3 + vOff];
  if (cross2(a0u, a0v, a1u, a1v, a2u, a2v) < 0) {
    const tu = a1u;
    const tv = a1v;
    a1u = a2u;
    a1v = a2v;
    a2u = tu;
    a2v = tv;
  }
  let b0u = pos[b0 * 3 + uOff];
  let b0v = pos[b0 * 3 + vOff];
  let b1u = pos[b1 * 3 + uOff];
  let b1v = pos[b1 * 3 + vOff];
  let b2u = pos[b2 * 3 + uOff];
  let b2v = pos[b2 * 3 + vOff];
  if (cross2(b0u, b0v, b1u, b1v, b2u, b2v) < 0) {
    const tu = b1u;
    const tv = b1v;
    b1u = b2u;
    b1v = b2v;
    b2u = tu;
    b2v = tv;
  }
  if (
    edgeSeparates2D(a0u, a0v, a1u, a1v, b0u, b0v, b1u, b1v, b2u, b2v) ||
    edgeSeparates2D(a1u, a1v, a2u, a2v, b0u, b0v, b1u, b1v, b2u, b2v) ||
    edgeSeparates2D(a2u, a2v, a0u, a0v, b0u, b0v, b1u, b1v, b2u, b2v)
  ) {
    return false;
  }
  return !(
    edgeSeparates2D(b0u, b0v, b1u, b1v, a0u, a0v, a1u, a1v, a2u, a2v) ||
    edgeSeparates2D(b1u, b1v, b2u, b2v, a0u, a0v, a1u, a1v, a2u, a2v) ||
    edgeSeparates2D(b2u, b2v, b0u, b0v, a0u, a0v, a1u, a1v, a2u, a2v)
  );
}

function widenInterval(out, off, val) {
  if (val < out[off]) out[off] = val;
  if (val > out[off + 1]) out[off + 1] = val;
}

function includeEdgeCross(pA, pB, dA, dB, out, off) {
  if ((dA < 0 && dB > 0) || (dA > 0 && dB < 0)) {
    widenInterval(out, off, pA + (pB - pA) * (dA / (dA - dB)));
  }
}

function planeCrossInterval(p0, p1, p2, d0, d1, d2, out, off) {
  const s0 = Math.abs(d0) < 1e-12 ? 0 : d0;
  const s1 = Math.abs(d1) < 1e-12 ? 0 : d1;
  const s2 = Math.abs(d2) < 1e-12 ? 0 : d2;
  out[off] = Infinity;
  out[off + 1] = -Infinity;
  if (s0 === 0) widenInterval(out, off, p0);
  if (s1 === 0) widenInterval(out, off, p1);
  if (s2 === 0) widenInterval(out, off, p2);
  includeEdgeCross(p0, p1, s0, s1, out, off);
  includeEdgeCross(p1, p2, s1, s2, out, off);
  includeEdgeCross(p2, p0, s2, s0, out, off);
}

function evalTrianglePlane(pos, o0, o1, o2, q0, q1, q2, out, nOff, dOff, planeEps) {
  const e1x = pos[o1] - pos[o0];
  const e1y = pos[o1 + 1] - pos[o0 + 1];
  const e1z = pos[o1 + 2] - pos[o0 + 2];
  const e2x = pos[o2] - pos[o0];
  const e2y = pos[o2 + 1] - pos[o0 + 1];
  const e2z = pos[o2 + 2] - pos[o0 + 2];
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  const invLen = 1 / Math.hypot(nx, ny, nz);
  const ux = nx * invLen;
  const uy = ny * invLen;
  const uz = nz * invLen;
  out[nOff] = ux;
  out[nOff + 1] = uy;
  out[nOff + 2] = uz;

  const px = pos[o0];
  const py = pos[o0 + 1];
  const pz = pos[o0 + 2];
  const d0 = (pos[q0] - px) * ux + (pos[q0 + 1] - py) * uy + (pos[q0 + 2] - pz) * uz;
  const d1 = (pos[q1] - px) * ux + (pos[q1 + 1] - py) * uy + (pos[q1 + 2] - pz) * uz;
  const d2 = (pos[q2] - px) * ux + (pos[q2 + 1] - py) * uy + (pos[q2 + 2] - pz) * uz;
  out[dOff] = d0;
  out[dOff + 1] = d1;
  out[dOff + 2] = d2;
  return (d0 > planeEps && d1 > planeEps && d2 > planeEps) || (d0 < -planeEps && d1 < -planeEps && d2 < -planeEps);
}

function dominantAxis(x, y, z) {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  if (ax >= ay && ax >= az) return 0;
  return ay >= az ? 1 : 2;
}

/**
 * Exact Möller 3D triangle-triangle intersection test for non-adjacent welded triangles.
 * Returns 0 = disjoint, 1 = crossing penetration, 2 = coplanar area overlap.
 */
function testTriTriIntersect(pos, a0, a1, a2, b0, b1, b2, sc, planeEps) {
  const oa0 = a0 * 3;
  const oa1 = a1 * 3;
  const oa2 = a2 * 3;
  const ob0 = b0 * 3;
  const ob1 = b1 * 3;
  const ob2 = b2 * 3;
  if (evalTrianglePlane(pos, ob0, ob1, ob2, oa0, oa1, oa2, sc, 4, 7, planeEps)) return 0;
  if (evalTrianglePlane(pos, oa0, oa1, oa2, ob0, ob1, ob2, sc, 10, 13, planeEps)) return 0;

  const dx = sc[11] * sc[6] - sc[12] * sc[5];
  const dy = sc[12] * sc[4] - sc[10] * sc[6];
  const dz = sc[10] * sc[5] - sc[11] * sc[4];
  const dLen = Math.hypot(dx, dy, dz);
  if (dLen < 1e-5) {
    return coplanarTrisOverlap2D(pos, a0, a1, a2, b0, b1, b2, dominantAxis(sc[10], sc[11], sc[12])) ? 2 : 0;
  }

  const axis = dominantAxis(dx, dy, dz);
  const axisScale = Math.abs(axis === 0 ? dx : axis === 1 ? dy : dz) / dLen;
  planeCrossInterval(pos[oa0 + axis], pos[oa1 + axis], pos[oa2 + axis], sc[7], sc[8], sc[9], sc, 0);
  planeCrossInterval(pos[ob0 + axis], pos[ob1 + axis], pos[ob2 + axis], sc[13], sc[14], sc[15], sc, 2);
  return Math.min(sc[1], sc[3]) - Math.max(sc[0], sc[2]) > CROSS_INTERVAL_EPS * axisScale ? 1 : 0;
}

function aabbOverlap(bounds, a, b, pad) {
  const oa = a * 6;
  const ob = b * 6;
  return (
    bounds[oa] <= bounds[ob + 3] + pad &&
    bounds[ob] <= bounds[oa + 3] + pad &&
    bounds[oa + 1] <= bounds[ob + 4] + pad &&
    bounds[ob + 1] <= bounds[oa + 4] + pad &&
    bounds[oa + 2] <= bounds[ob + 5] + pad &&
    bounds[ob + 2] <= bounds[oa + 5] + pad
  );
}

function aabbExtentSum(bounds, node) {
  const o = node * 6;
  return bounds[o + 3] - bounds[o] + (bounds[o + 4] - bounds[o + 1]) + (bounds[o + 5] - bounds[o + 2]);
}

function testTriPair(t1, t2, ctx) {
  const a0 = ctx.triA[t1];
  const a1 = ctx.triB[t1];
  const a2 = ctx.triC[t1];
  const b0 = ctx.triA[t2];
  const b1 = ctx.triB[t2];
  const b2 = ctx.triC[t2];
  if (
    a0 === b0 ||
    a0 === b1 ||
    a0 === b2 ||
    a1 === b0 ||
    a1 === b1 ||
    a1 === b2 ||
    a2 === b0 ||
    a2 === b1 ||
    a2 === b2
  ) {
    return;
  }
  const o1 = t1 * 6;
  const o2 = t2 * 6;
  const tb = ctx.triBounds;
  const pad = ctx.planeEps;
  if (
    tb[o1] > tb[o2 + 3] + pad ||
    tb[o2] > tb[o1 + 3] + pad ||
    tb[o1 + 1] > tb[o2 + 4] + pad ||
    tb[o2 + 1] > tb[o1 + 4] + pad ||
    tb[o1 + 2] > tb[o2 + 5] + pad ||
    tb[o2 + 2] > tb[o1 + 5] + pad
  ) {
    return;
  }
  const hit = testTriTriIntersect(ctx.weldedPos, a0, a1, a2, b0, b1, b2, ctx.scratch, ctx.planeEps);
  if (hit === 0) return;
  if (hit === 1) ctx.crossingPairs++;
  else ctx.coplanarPairs++;
  ctx.triHitFlags[t1] = 1;
  ctx.triHitFlags[t2] = 1;
}

function testLeafPair(bvh, nodeA, nodeB, ctx) {
  const { order, leftOrStart, rightOrCount } = bvh;
  const startA = leftOrStart[nodeA];
  const endA = startA + rightOrCount[nodeA];
  if (nodeA === nodeB) {
    for (let i = startA; i < endA; i++) {
      const t1 = order[i];
      for (let j = i + 1; j < endA; j++) testTriPair(t1, order[j], ctx);
    }
    return;
  }
  const startB = leftOrStart[nodeB];
  const endB = startB + rightOrCount[nodeB];
  for (let i = startA; i < endA; i++) {
    const t1 = order[i];
    for (let j = startB; j < endB; j++) testTriPair(t1, order[j], ctx);
  }
}

function buildBvhInputs(triA, triB, triC, weldedPos) {
  const count = triA.length;
  const v0 = new Float32Array(count * 3);
  const v1 = new Float32Array(count * 3);
  const v2 = new Float32Array(count * 3);
  const triBounds = new Float64Array(count * 6);
  for (let t = 0; t < count; t++) {
    const oa = triA[t] * 3;
    const ob = triB[t] * 3;
    const oc = triC[t] * 3;
    const o = t * 3;
    const ax = weldedPos[oa];
    const ay = weldedPos[oa + 1];
    const az = weldedPos[oa + 2];
    const bx = weldedPos[ob];
    const by = weldedPos[ob + 1];
    const bz = weldedPos[ob + 2];
    const cx = weldedPos[oc];
    const cy = weldedPos[oc + 1];
    const cz = weldedPos[oc + 2];
    v0[o] = ax;
    v0[o + 1] = ay;
    v0[o + 2] = az;
    v1[o] = bx;
    v1[o + 1] = by;
    v1[o + 2] = bz;
    v2[o] = cx;
    v2[o + 1] = cy;
    v2[o + 2] = cz;
    const bo = t * 6;
    triBounds[bo] = Math.min(ax, bx, cx);
    triBounds[bo + 1] = Math.min(ay, by, cy);
    triBounds[bo + 2] = Math.min(az, bz, cz);
    triBounds[bo + 3] = Math.max(ax, bx, cx);
    triBounds[bo + 4] = Math.max(ay, by, cy);
    triBounds[bo + 5] = Math.max(az, bz, cz);
  }
  return { tris: { count, v0, v1, v2 }, triBounds };
}

/**
 * Dual-tree BVH self-intersection pass in O(F log F).
 * @param {Int32Array} triA First vertex index per triangle.
 * @param {Int32Array} triB Second vertex index per triangle.
 * @param {Int32Array} triC Third vertex index per triangle.
 * @param {Float64Array} weldedPos Welded flat XYZ positions.
 * @param {number} epsilon Coplanarity/tolerance scale.
 */
export function detectSelfIntersections(triA, triB, triC, weldedPos, epsilon) {
  const count = triA.length;
  const triHitFlags = new Uint8Array(count);
  if (count < 2) {
    return { crossingPairs: 0, coplanarPairs: 0, intersectingTris: 0, triHitFlags };
  }
  const { tris, triBounds } = buildBvhInputs(triA, triB, triC, weldedPos);
  const bvh = buildTriangleBvh(tris, { maxLeafTris: 6 });
  const planeEps = Math.min(1e-5, epsilon * 0.25);
  const ctx = {
    triA,
    triB,
    triC,
    weldedPos,
    triBounds,
    planeEps,
    scratch: new Float64Array(16),
    crossingPairs: 0,
    coplanarPairs: 0,
    triHitFlags,
  };

  let stack = new Int32Array(256);
  let sp = 0;
  const push = (a, b) => {
    if (sp + 2 > stack.length) {
      const next = new Int32Array(stack.length * 2);
      next.set(stack);
      stack = next;
    }
    stack[sp++] = a;
    stack[sp++] = b;
  };

  const { bounds, leftOrStart, rightOrCount, isLeaf } = bvh;
  // buildTriangleBvh stores node AABBs in Float32Array (1 ULP ~= 1.19e-7 * |coord|).
  // Pad coarse BVH overlap tests by >= 16 ULPs of max coordinate to eliminate Float32 culling false negatives
  // on large world-space meshes (200 m+ sheets) while keeping exact Float64 `triBounds` + `planeEps` in testTriPair.
  const bvhMaxCoord = Math.max(
    Math.abs(bounds[0]),
    Math.abs(bounds[1]),
    Math.abs(bounds[2]),
    Math.abs(bounds[3]),
    Math.abs(bounds[4]),
    Math.abs(bounds[5])
  );
  const bvhPad = planeEps + Math.max(1, bvhMaxCoord) * 2e-6;
  push(0, 0);
  while (sp > 0) {
    const nodeB = stack[--sp];
    const nodeA = stack[--sp];
    if (nodeA !== nodeB && !aabbOverlap(bounds, nodeA, nodeB, bvhPad)) continue;
    const leafA = isLeaf[nodeA];
    const leafB = isLeaf[nodeB];
    if (leafA && leafB) {
      testLeafPair(bvh, nodeA, nodeB, ctx);
    } else if (nodeA === nodeB) {
      const l = leftOrStart[nodeA];
      const r = rightOrCount[nodeA];
      push(l, l);
      push(r, r);
      push(l, r);
    } else if (leafA || (!leafB && aabbExtentSum(bounds, nodeB) > aabbExtentSum(bounds, nodeA))) {
      push(nodeA, leftOrStart[nodeB]);
      push(nodeA, rightOrCount[nodeB]);
    } else {
      push(leftOrStart[nodeA], nodeB);
      push(rightOrCount[nodeA], nodeB);
    }
  }

  let intersectingTris = 0;
  for (let i = 0; i < count; i++) {
    if (triHitFlags[i]) intersectingTris++;
  }
  return {
    crossingPairs: ctx.crossingPairs,
    coplanarPairs: ctx.coplanarPairs,
    intersectingTris,
    triHitFlags,
  };
}
