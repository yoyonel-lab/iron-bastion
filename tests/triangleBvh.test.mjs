import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  buildTriangleBvh,
  raycastBvh,
  anyHitBvh,
  nearestTriangleBvh,
  TRI_FLAG_SOLID,
  TRI_FLAG_EMISSIVE,
} from '../src/core/triangleBvh.js';

function makeTrisFromGeometry(geo, flags = TRI_FLAG_SOLID) {
  const pos = geo.attributes.position;
  const idx = geo.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  const v0 = new Float32Array(triCount * 3);
  const v1 = new Float32Array(triCount * 3);
  const v2 = new Float32Array(triCount * 3);
  const norm = new Float32Array(triCount * 3);
  const flagArr = new Uint8Array(triCount);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const n = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(pos, i0);
    b.fromBufferAttribute(pos, i1);
    c.fromBufferAttribute(pos, i2);
    e1.subVectors(b, a);
    e2.subVectors(c, a);
    n.crossVectors(e1, e2).normalize();
    const o = t * 3;
    v0[o] = a.x;
    v0[o + 1] = a.y;
    v0[o + 2] = a.z;
    v1[o] = b.x;
    v1[o + 1] = b.y;
    v1[o + 2] = b.z;
    v2[o] = c.x;
    v2[o + 1] = c.y;
    v2[o + 2] = c.z;
    norm[o] = n.x;
    norm[o + 1] = n.y;
    norm[o + 2] = n.z;
    flagArr[t] = flags;
  }
  return { count: triCount, v0, v1, v2, norm, flags: flagArr };
}

test('triangleBvh: empty BVH handles raycast, anyHit, and nearestTriangle safely', () => {
  const bvh = buildTriangleBvh({
    count: 0,
    v0: new Float32Array(0),
    v1: new Float32Array(0),
    v2: new Float32Array(0),
    norm: new Float32Array(0),
    flags: new Uint8Array(0),
  });
  assert.equal(bvh.nodeCount, 0);
  assert.equal(raycastBvh(bvh, 0, 0, 0, 1, 0, 0, 10), null);
  assert.equal(anyHitBvh(bvh, 0, 0, 0, 1, 0, 0, 10), false);
  assert.equal(nearestTriangleBvh(bvh, 0, 0, 0, 10), null);
});

test('triangleBvh: frontface/backface ray hits, solidOnly filtering, and multi-axis splits', () => {
  // Unit box centered at origin [-1,+1]^3 (12 tris) + emissive quad at z = -3 (2 tris)
  const box = makeTrisFromGeometry(new THREE.BoxGeometry(2, 2, 2), TRI_FLAG_SOLID);
  const quad = new THREE.PlaneGeometry(2, 2);
  quad.translate(0, 0, -3);
  const em = makeTrisFromGeometry(quad, TRI_FLAG_EMISSIVE);

  const total = box.count + em.count;
  const concat = (a, b, Ctor) => {
    const out = new Ctor(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  };
  const bvh = buildTriangleBvh(
    {
      count: total,
      v0: concat(box.v0, em.v0, Float32Array),
      v1: concat(box.v1, em.v1, Float32Array),
      v2: concat(box.v2, em.v2, Float32Array),
      norm: concat(box.norm, em.norm, Float32Array),
      flags: concat(box.flags, em.flags, Uint8Array),
    },
    { maxLeafTris: 2 }
  );
  assert.ok(bvh.nodeCount > 5);

  // Frontface hit from z = +5 toward -Z
  const front = raycastBvh(bvh, 0, 0, 5, 0, 0, -1, 20, true);
  assert.ok(front);
  assert.ok(Math.abs(front.t - 4.0) < 1e-4);
  assert.equal(front.backface, false);
  assert.ok(front.nz > 0.99);

  // Inside box -> backface hit on every axis
  const inside = raycastBvh(bvh, 0, 0, 0, 1, 0, 0, 20, true);
  assert.ok(inside);
  assert.ok(Math.abs(inside.t - 1.0) < 1e-4);
  assert.equal(inside.backface, true);

  // Emissive-only quad at z = -3: hit when solidOnly=false, skipped when solidOnly=true
  const hitEm = raycastBvh(bvh, 0, 0, -5, 0, 0, 1, 10, false);
  assert.ok(hitEm && Math.abs(hitEm.t - 2.0) < 1e-4);
  const skipEm = raycastBvh(bvh, 0, 0, -5, 0, 0, 1, 10, true);
  assert.ok(skipEm && Math.abs(skipEm.t - 4.0) < 1e-4);

  assert.equal(anyHitBvh(bvh, 0, 0, -5, 0, 0, 1, 2.5, true), false);
  assert.equal(anyHitBvh(bvh, 0, 0, -5, 0, 0, 1, 2.5, false), true);
  assert.equal(anyHitBvh(bvh, 10, 10, 10, 0, 1, 0, 20, true), false);
});

test('triangleBvh: nearestTriangleBvh exact distance across all 7 Voronoi regions (vertices, edges, face)', () => {
  // Right triangle in XY plane: A=(0,0,0), B=(2,0,0), C=(0,2,0)
  const bvh = buildTriangleBvh({
    count: 1,
    v0: new Float32Array([0, 0, 0]),
    v1: new Float32Array([2, 0, 0]),
    v2: new Float32Array([0, 2, 0]),
    norm: new Float32Array([0, 0, 1]),
    flags: new Uint8Array([TRI_FLAG_SOLID]),
  });

  const cases = [
    // [px, py, pz, expectedDist, expectedCx, expectedCy, expectedCz]
    [-1, -1, 0, Math.SQRT2, 0, 0, 0], // Vertex A
    [3, -1, 0, Math.SQRT2, 2, 0, 0], // Vertex B
    [-1, 3, 0, Math.SQRT2, 0, 2, 0], // Vertex C
    [1, -2, 0, 2.0, 1, 0, 0], // Edge AB
    [-2, 1, 0, 2.0, 0, 1, 0], // Edge AC
    [2, 2, 0, Math.SQRT2, 1, 1, 0], // Edge BC
    [0.5, 0.5, 3, 3.0, 0.5, 0.5, 0], // Interior face
  ];
  for (const [px, py, pz, expD, expCx, expCy, expCz] of cases) {
    const res = nearestTriangleBvh(bvh, px, py, pz, 10, true);
    assert.ok(res);
    assert.ok(Math.abs(res.dist - expD) < 1e-4, `dist mismatch at (${px},${py},${pz}): ${res.dist} vs ${expD}`);
    assert.ok(Math.abs(res.cx - expCx) < 1e-4);
    assert.ok(Math.abs(res.cy - expCy) < 1e-4);
    assert.ok(Math.abs(res.cz - expCz) < 1e-4);
  }
  assert.equal(nearestTriangleBvh(bvh, 0.5, 0.5, 3, 2.0, true), null);
});
