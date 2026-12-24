// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { analyzeMeshTopology, evaluateTopologyPolicy, TOPOLOGY_CLASS } from '../src/core/meshTopology.js';
import { computeCreasedNormals } from '../src/entities/fracturedRock.js';
import { buildBossTepuiRockGeos } from '../src/entities/jungleWaterfall.js';

test('1. Canonical (a) closed watertight cube & tetrahedron', () => {
  const cubeGeo = new THREE.BoxGeometry(2, 2, 2);
  const cubeRes = analyzeMeshTopology(cubeGeo);
  assert.equal(cubeRes.isWatertight, true);
  assert.equal(cubeRes.boundaryEdges, 0);
  assert.equal(cubeRes.nonManifoldEdges, 0);
  assert.equal(cubeRes.pinchVertices, 0);
  assert.equal(cubeRes.windingConflicts, 0);
  assert.equal(cubeRes.euler, 2);
  assert.equal(cubeRes.genus, 0);
  assert.ok(cubeRes.signedVolume > 0);
  assert.equal(cubeRes.selfIntersectingPairs, 0);

  const nonIndexedCube = {
    positions: new Float32Array([
      -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, -1, 1, 1, 1, 1, -1, 1, 1, 1, -1, -1, -1, -1, -1, -1, 1, -1, 1, -1, -1, -1,
      1, -1, 1, 1, -1, -1, -1, -1, -1, -1, 1, -1, 1, 1, -1, -1, -1, -1, 1, 1, -1, 1, -1, 1, -1, 1, 1, -1, -1, 1, 1,
      -1, 1, -1, 1, 1, 1, -1, 1, 1, 1, -1, 1, 1, 1, 1, 1, 1, 1, -1, -1, 1, 1, 1, 1, -1, -1, 1, -1, -1, -1, -1, 1,
      -1, -1, 1, -1, 1, -1, -1, -1, 1, -1, 1, -1, -1, 1,
    ]),
  };
  const niRes = analyzeMeshTopology(nonIndexedCube);
  assert.equal(niRes.isWatertight, true);
  assert.equal(niRes.boundaryEdges, 0);

  const tetGeo = new THREE.TetrahedronGeometry(2);
  const tetRes = analyzeMeshTopology(tetGeo);
  assert.equal(tetRes.isWatertight, true);
  assert.equal(tetRes.boundaryEdges, 0);
  assert.equal(tetRes.euler, 2);
});

test('2. Canonical (b) open mesh / missing face', () => {
  const box = new THREE.BoxGeometry(2, 2, 2);
  const pos = box.attributes.position.array;
  const idx = box.index.array;
  const truncatedIdx = new Uint32Array(idx.length - 6);
  truncatedIdx.set(idx.subarray(0, idx.length - 6));
  const openBox = { positions: pos, indices: truncatedIdx };

  const res = analyzeMeshTopology(openBox);
  assert.equal(res.boundaryEdges, 4);
  assert.equal(res.boundaryLoops.length, 1);
  assert.equal(res.isClosed, false);
  assert.equal(res.isWatertight, false);
  const loop = res.boundaryLoops[0];
  assert.equal(loop.edgeCount, 4);
  assert.equal(loop.isClosed, true);
  assert.ok(Math.abs(loop.minY - -1) < 1e-5);
  assert.ok(Math.abs(loop.maxY - 1) < 1e-5);
  assert.ok(Math.abs(loop.minZ - -1) < 1e-5 && Math.abs(loop.maxZ - -1) < 1e-5);
  assert.ok(
    Math.abs(loop.centroid[0]) < 1e-5 &&
      Math.abs(loop.centroid[1]) < 1e-5 &&
      Math.abs(loop.centroid[2] - -1) < 1e-5
  );
});

test('3. Canonical (c) non-manifold edge (deg >= 3)', () => {
  const box = new THREE.BoxGeometry(2, 2, 2);
  const pos = box.attributes.position.array;
  const idx = box.index.array;
  const extraIndices = new Uint32Array(idx.length + 3);
  extraIndices.set(idx);
  const base = idx.length;
  extraIndices[base] = idx[0];
  extraIndices[base + 1] = idx[1];
  const finPos = new Float32Array(pos.length + 3);
  finPos.set(pos);
  const vOff = pos.length;
  finPos[vOff] = 5;
  finPos[vOff + 1] = 5;
  finPos[vOff + 2] = 5;
  extraIndices[base + 2] = vOff / 3;

  const res = analyzeMeshTopology({ positions: finPos, indices: extraIndices });
  assert.ok(res.nonManifoldEdges >= 1);
  assert.equal(res.isManifold, false);
  assert.equal(res.isWatertight, false);
});

test('4. Canonical (d) pinch / bow-tie vertex', () => {
  // Two tetrahedra sharing vertex 0 (origin)
  // Tet 1: vertices 0,1,2,3
  // Tet 2: vertices 0,4,5,6
  const positions = new Float32Array([
    0,
    0,
    0, // 0 (shared apex)
    1,
    0,
    0, // 1
    0,
    1,
    0, // 2
    0,
    0,
    1, // 3
    2,
    0,
    0, // 4
    2,
    1,
    0, // 5
    2,
    0,
    1, // 6
  ]);
  const indices = new Uint32Array([
    0,
    1,
    2,
    0,
    2,
    3,
    0,
    3,
    1,
    1,
    3,
    2, // tet 1
    0,
    4,
    5,
    0,
    5,
    6,
    0,
    6,
    4,
    4,
    6,
    5, // tet 2
  ]);
  const res = analyzeMeshTopology({ positions, indices });
  assert.equal(res.nonManifoldEdges, 0);
  assert.equal(res.boundaryEdges, 0);
  assert.equal(res.pinchVertices, 1);
  assert.equal(res.shellCount, 2);
  assert.equal(res.isManifold, false);
  assert.equal(res.genus, null);
  assert.ok(res.shells.every((s) => s.genus === null && s.pinchVertices === 1));
  assert.equal(res.isWatertight, false);
});

test('5. Canonical (e) winding conflict', () => {
  const box = new THREE.BoxGeometry(2, 2, 2);
  const pos = box.attributes.position.array;
  const idx = new Uint32Array(box.index.array);
  const tmp = idx[0];
  idx[0] = idx[1];
  idx[1] = tmp;

  const res = analyzeMeshTopology({ positions: pos, indices: idx });
  assert.equal(res.boundaryEdges, 0);
  assert.ok(res.windingConflicts > 0);
  assert.equal(res.isOriented, false);
  assert.equal(res.isWatertight, false);
});

test('6. Canonical (f) self-intersection (Stage 2 BVH)', () => {
  const b1 = new THREE.BoxGeometry(2, 2, 2);
  const p1 = b1.attributes.position.array;
  const i1 = b1.index.array;
  const p2 = new Float32Array(p1.length);
  p2.set(p1);
  for (let i = 0; i < p2.length; i += 3) p2[i] += 0.5;

  const combPos = new Float32Array(p1.length + p2.length);
  combPos.set(p1, 0);
  combPos.set(p2, p1.length);
  const vOff = p1.length / 3;
  const combIdx = new Uint32Array(i1.length + i1.length);
  combIdx.set(i1, 0);
  for (let i = 0; i < i1.length; i++) combIdx[i1.length + i] = i1[i] + vOff;

  const res = analyzeMeshTopology({ positions: combPos, indices: combIdx });
  assert.ok(res.selfIntersectingPairs > 0 || res.selfIntersectingTris > 0);

  const disabledRes = analyzeMeshTopology(
    { positions: combPos, indices: combIdx },
    { checkSelfIntersections: false }
  );
  assert.equal(disabledRes.selfIntersectionChecked, false);
  assert.equal(disabledRes.selfIntersectingPairs, 0);
});

test('7. Spatial welding (Stage 0) zero false positives', () => {
  const geo = new THREE.BoxGeometry(2, 2, 2);
  const creased = computeCreasedNormals(geo, 32);
  const res = analyzeMeshTopology(creased);
  assert.ok(res.weldedVertexCount === 8 || res.rawVertices >= 8);
  assert.equal(res.isWatertight, true);
  assert.equal(res.boundaryEdges, 0);
  assert.equal(res.euler, 2);
  assert.equal(res.genus, 0);
  assert.ok(Math.abs(res.signedVolume - 8) < 1e-1);
  assert.equal(res.selfIntersectingPairs, 0);
});

test('8. Torus geometry', () => {
  const torus = new THREE.TorusGeometry(4, 1, 12, 16);
  const res = analyzeMeshTopology(torus);
  assert.equal(res.isWatertight, true);
  assert.equal(res.boundaryEdges, 0);
  assert.equal(res.euler, 0);
  assert.equal(res.genus, 1);
  assert.ok(res.signedVolume > 0);
  assert.equal(res.selfIntersectingPairs, 0);
});

test('9. Inverted closed shell (V_signed < 0)', () => {
  const box = new THREE.BoxGeometry(2, 2, 2);
  const pos = box.attributes.position.array;
  const idx = new Uint32Array(box.index.array);
  for (let i = 0; i < idx.length; i += 3) {
    const tmp = idx[i];
    idx[i] = idx[i + 1];
    idx[i + 1] = tmp;
  }
  const res = analyzeMeshTopology({ positions: pos, indices: idx });
  assert.equal(res.boundaryEdges, 0);
  assert.equal(res.windingConflicts, 0);
  assert.ok(res.signedVolume < 0);
  assert.equal(res.isWatertight, false);
});

test('10. Zero-volume pancake', () => {
  const pancake = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
  };
  const res = analyzeMeshTopology(pancake);
  assert.ok(res.zeroVolumeShells > 0 || res.signedVolume === 0);
  const policyRes = evaluateTopologyPolicy(res, { assetClass: TOPOLOGY_CLASS.STRICT_CLOSED_2_MANIFOLD });
  assert.equal(policyRes.topologicalPass, false);
});

test('11. Sanitation & empty inputs', () => {
  const emptyRes = analyzeMeshTopology(null, { collectGeometry: true });
  assert.equal(emptyRes.isWatertight, false);

  const badMesh = {
    positions: new Float32Array([NaN, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  };
  const badRes = analyzeMeshTopology(badMesh);
  assert.ok(badRes.invalidVertices > 0 || badRes.degenerateTris > 0);
});

test('12. Policies & simulated cliff seam regression', () => {
  const prism = new THREE.CylinderGeometry(2, 2, 4, 8, 1, true);
  // Open cylinder spans y in [-2, +2]: 8 boundary edges at y=-2 (base skirt) + 8 at y=+2 (visible open top).
  const resAbove = analyzeMeshTopology(prism, { groundCutoff: -1.9 });
  assert.equal(resAbove.boundaryEdges, 16);
  assert.equal(resAbove.boundaryEdgesAboveCutoff, 8);
  const policyFail = evaluateTopologyPolicy(resAbove, {
    assetClass: TOPOLOGY_CLASS.TERRAIN_SKIRT_OPEN_BOTTOM,
    groundCutoff: -1.9,
  });
  assert.equal(policyFail.topologicalPass, false);

  const resCleanSkirt = analyzeMeshTopology(prism, { groundCutoff: 2.1 });
  assert.equal(resCleanSkirt.boundaryEdgesAboveCutoff, 0);
  const policyPass = evaluateTopologyPolicy(resCleanSkirt, {
    assetClass: TOPOLOGY_CLASS.TERRAIN_SKIRT_OPEN_BOTTOM,
    groundCutoff: 2.1,
  });
  assert.equal(policyPass.topologicalPass, true);

  // Guard: calling evaluateTopologyPolicy with a cutoff not computed during analyzeMeshTopology must fail conservatively.
  const resNoCut = analyzeMeshTopology(prism);
  const policyUncomputed = evaluateTopologyPolicy(resNoCut, {
    assetClass: TOPOLOGY_CLASS.TERRAIN_SKIRT_OPEN_BOTTOM,
    groundCutoff: -1.9,
  });
  assert.equal(policyUncomputed.topologicalPass, false);

  const plane = new THREE.PlaneGeometry(4, 4, 2, 2);
  const planeRes = analyzeMeshTopology(plane);
  const planePolicy = evaluateTopologyPolicy(planeRes, { assetClass: TOPOLOGY_CLASS.OPEN_MANIFOLD_SHEET });
  assert.equal(planePolicy.topologicalPass, true);
});

test('13. collectGeometry: true overlay buffers', () => {
  const box = new THREE.BoxGeometry(2, 2, 2);
  const res = analyzeMeshTopology(box, { collectGeometry: true });
  assert.ok(res.overlay);
});

test('14. Real game reference cross-check', () => {
  const geos = buildBossTepuiRockGeos();
  const mainGeo = geos.mainGeo;
  const res = analyzeMeshTopology(mainGeo);
  assert.equal(res.isWatertight, true);
  assert.equal(res.boundaryEdges, 0);
  assert.equal(res.nonManifoldEdges, 0);
  assert.equal(res.pinchVertices, 0);
  assert.equal(res.windingConflicts, 0);
  assert.equal(res.euler, 2);
  assert.equal(res.genus, 0);
  assert.ok(res.signedVolume > 1000);
});

test('15. computeCreasedNormals indexed geometry and boss tepui rock compliance', () => {
  const box = new THREE.BoxGeometry(2, 2, 2);
  box.computeBoundingBox();
  box.computeBoundingSphere();
  assert.ok(box.index !== null);
  const creased = computeCreasedNormals(box, 32);
  assert.equal(creased, box);
  assert.equal(creased.index, null);
  assert.equal(creased.groups.length, 6);
  for (let idx = 0; idx < creased.groups.length; idx++) {
    const g = creased.groups[idx];
    assert.equal(g.start, idx * 6);
    assert.equal(g.count, 6);
    assert.equal(g.materialIndex, idx);
  }
  assert.ok(creased.boundingBox !== null);
  assert.ok(creased.boundingSphere !== null);

  const normals = creased.attributes.normal;
  assert.ok(normals);
  for (let i = 0; i < normals.count; i++) {
    const [nx, ny, nz] = [normals.getX(i), normals.getY(i), normals.getZ(i)];
    assert.ok(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz));
    assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-4);
    // 90° cube creases stay hard-faceted (axis-aligned normals)
    assert.ok(Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz)) > 0.999);
  }
  box.dispose();

  // Test indexed geometry with morphAttributes.position and morphTargetsRelative
  const morphBox = new THREE.BoxGeometry(1, 1, 1);
  const morphAttr = new THREE.BufferAttribute(new Float32Array(morphBox.attributes.position.count * 3), 3);
  morphBox.morphAttributes.position = [morphAttr];
  morphBox.morphTargetsRelative = true;
  assert.ok(morphBox.index !== null);
  const creasedMorph = computeCreasedNormals(morphBox, 32);
  assert.equal(creasedMorph.index, null);
  assert.ok(creasedMorph.morphAttributes.position);
  assert.equal(creasedMorph.morphAttributes.position[0].count, creasedMorph.attributes.position.count);
  assert.equal(creasedMorph.morphTargetsRelative, true);
  morphBox.dispose();

  const geos = buildBossTepuiRockGeos();
  const mainGeo = geos.mainGeo;
  assert.equal(mainGeo.index, null);
  const mainNormals = mainGeo.attributes.normal;
  assert.ok(mainNormals);
  for (let i = 0; i < mainNormals.count; i++) {
    const [nx, ny, nz] = [mainNormals.getX(i), mainNormals.getY(i), mainNormals.getZ(i)];
    assert.ok(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz));
    assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-4);
  }
  const topRes = analyzeMeshTopology(mainGeo);
  assert.equal(topRes.boundaryEdges, 0);
  assert.equal(topRes.nonManifoldEdges, 0);
  geos.mainGeo.dispose();
  geos.detailGeo.dispose();
});
