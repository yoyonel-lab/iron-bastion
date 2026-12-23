import { analyzeMeshTopology } from '../../../../src/core/meshTopology.js';

export const TOPOLOGY_COLORS = Object.freeze({
  boundary: '#ff2d55',
  nonManifold: '#ffd60a',
  winding: '#ff00e5',
  selfIntersect: '#a855f7',
});

function isIntentionalVfxSheet(THREE, mesh) {
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (!mat) return false;
  if (mat.blending === THREE.AdditiveBlending) return true;
  if (mat.isShaderMaterial && mat.transparent) return true;
  if (mat.isMeshBasicMaterial && (mat.transparent || mat.side === THREE.DoubleSide)) return true;
  return Boolean(mesh.isInstancedMesh && mat.transparent);
}
function isEffectivelyVisible(obj, root) {
  let cur = obj;
  while (cur && cur !== root) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return Boolean(obj.visible);
}

/**
 * Extracts mesh geometry in world space (accounting for negative-determinant mirrors).
 * Note: for `THREE.InstancedMesh`, only the prototype geometry is extracted (`instanceMatrix` placements are not expanded).
 */
function extractWorldMeshData(THREE, mesh) {
  const geo = mesh.geometry;
  const posAttr = geo?.attributes?.position;
  if (!posAttr || posAttr.count === 0) return null;

  const mat = mesh.matrixWorld;
  const flipWinding = mat.determinant() < 0;
  const count = posAttr.count;
  const positions = new Float32Array(count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(mat);
    positions[i * 3] = v.x;
    positions[i * 3 + 1] = v.y;
    positions[i * 3 + 2] = v.z;
  }

  let indices = null;
  if (geo.index) {
    const src = geo.index.array;
    indices = new Uint32Array(src.length);
    for (let i = 0; i < src.length; i += 3) {
      indices[i] = src[i];
      indices[i + 1] = flipWinding ? src[i + 2] : src[i + 1];
      indices[i + 2] = flipWinding ? src[i + 1] : src[i + 2];
    }
  } else if (flipWinding) {
    indices = new Uint32Array(count);
    for (let i = 0; i < count; i += 3) {
      indices[i] = i;
      indices[i + 1] = i + 2;
      indices[i + 2] = i + 1;
    }
  }
  return { positions, indices };
}

function appendIndexedTriangles(dst, positions, indices, triIndices) {
  for (let i = 0; i < triIndices.length; i++) {
    const base = triIndices[i] * 3;
    const i0 = indices ? indices[base] : base;
    const i1 = indices ? indices[base + 1] : base + 1;
    const i2 = indices ? indices[base + 2] : base + 2;
    dst.push(
      positions[i0 * 3],
      positions[i0 * 3 + 1],
      positions[i0 * 3 + 2],
      positions[i1 * 3],
      positions[i1 * 3 + 1],
      positions[i1 * 3 + 2],
      positions[i2 * 3],
      positions[i2 * 3 + 1],
      positions[i2 * 3 + 2]
    );
  }
}

function appendFloatArray(dst, src) {
  for (let i = 0; i < src.length; i++) dst.push(src[i]);
}

function createLinePair(THREE, coords, colorHex, renderOrder, xrayOpacity) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
  const solidMat = new THREE.LineBasicMaterial({
    color: colorHex,
    depthTest: true,
    transparent: true,
    opacity: 0.98,
  });
  const xrayMat = new THREE.LineBasicMaterial({
    color: colorHex,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity: xrayOpacity,
  });
  const solid = new THREE.LineSegments(geo, solidMat);
  solid.renderOrder = renderOrder;
  const xray = new THREE.LineSegments(geo, xrayMat);
  xray.renderOrder = renderOrder;
  return { meshes: [solid, xray], geos: [geo], mats: [solidMat, xrayMat] };
}

function createTriOverlay(THREE, coords, colorHex, opacity, renderOrder, offsetFactor) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
  const mat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: offsetFactor,
    polygonOffsetUnits: offsetFactor,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = renderOrder;
  return { meshes: [mesh], geos: [geo], mats: [mat] };
}

function createPinchMarkers(THREE, pinchCoords, markerRadius) {
  const count = pinchCoords.length / 3;
  const geo = new THREE.OctahedronGeometry(markerRadius, 0);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffd60a,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity: 0.95,
  });
  const inst = new THREE.InstancedMesh(geo, mat, count);
  inst.renderOrder = 12;
  const m = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    m.makeTranslation(pinchCoords[i * 3], pinchCoords[i * 3 + 1], pinchCoords[i * 3 + 2]);
    inst.setMatrixAt(i, m);
  }
  inst.instanceMatrix.needsUpdate = true;
  return { meshes: [inst], geos: [geo], mats: [mat] };
}

function resolveStatus(totals) {
  const hasTopoPathology =
    totals.boundaryEdges > 0 ||
    totals.nonManifoldEdges > 0 ||
    totals.pinchVertices > 0 ||
    totals.windingConflicts > 0 ||
    totals.invertedShells > 0 ||
    totals.degenerateTris > 0;
  if (hasTopoPathology) return { statusKind: 'fail', statusLabel: 'PATHOLOGIES TOPO' };
  if (totals.selfIntersectingPairs > 0) return { statusKind: 'warn', statusLabel: 'WATERTIGHT · SELF-X' };
  return { statusKind: 'ok', statusLabel: 'WATERTIGHT (∂M = ∅)' };
}

/**
 * Interactive 3D topological inspection overlay for `ThreeModelViewer.vue`.
 * Highlights boundary loops (red), non-manifold edges & pinch vertices (yellow),
 * winding conflicts / inverted shells (magenta), and BVH self-intersections (violet).
 */
export function createModelTopologyOverlay(THREE) {
  const group = new THREE.Group();
  group.name = 'topology-inspection-overlay';
  group.visible = false;

  const ownedGeos = [];
  const ownedMats = [];

  function clear() {
    while (group.children.length > 0) group.remove(group.children[0]);
    for (const g of ownedGeos) g.dispose();
    for (const m of ownedMats) m.dispose();
    ownedGeos.length = 0;
    ownedMats.length = 0;
    return null;
  }

  function registerPack(pack) {
    for (const obj of pack.meshes) group.add(obj);
    for (const g of pack.geos) ownedGeos.push(g);
    for (const m of pack.mats) ownedMats.push(m);
  }

  function sync(root, { checkSelfIntersections = true } = {}) {
    clear();
    if (!root) return null;

    const t0 = performance.now();
    root.updateMatrixWorld(true);
    const bbox = new THREE.Box3().setFromObject(root);
    const diag = bbox.isEmpty() ? 4 : bbox.getSize(new THREE.Vector3()).length();
    const markerRadius = Math.min(0.42, Math.max(0.045, diag * 0.012));

    const boundaryCoords = [];
    const nonManifoldCoords = [];
    const pinchCoords = [];
    const windingTriCoords = [];
    const selfTriCoords = [];
    const totals = {
      meshCount: 0,
      skippedSheets: 0,
      validTris: 0,
      degenerateTris: 0,
      boundaryEdges: 0,
      boundaryLoops: 0,
      nonManifoldEdges: 0,
      pinchVertices: 0,
      windingConflicts: 0,
      invertedShells: 0,
      shells: 0,
      selfIntersectingPairs: 0,
      selfIntersectingTris: 0,
    };

    root.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry || !isEffectivelyVisible(obj, root)) return;
      if (isIntentionalVfxSheet(THREE, obj)) {
        totals.skippedSheets++;
        return;
      }
      const meshData = extractWorldMeshData(THREE, obj);
      if (!meshData) return;
      const report = analyzeMeshTopology(meshData, { checkSelfIntersections, collectGeometry: true });
      totals.meshCount++;
      totals.validTris += report.validTris;
      totals.degenerateTris += report.degenerateTris;
      totals.boundaryEdges += report.boundaryEdges;
      totals.boundaryLoops += report.boundaryLoops.length;
      totals.nonManifoldEdges += report.nonManifoldEdges;
      totals.pinchVertices += report.pinchVertices;
      totals.windingConflicts += report.windingConflicts;
      totals.invertedShells += report.invertedShells;
      totals.shells += report.shellCount;
      totals.selfIntersectingPairs += report.selfIntersectingPairs;
      totals.selfIntersectingTris += report.selfIntersectingTris;

      if (!report.overlay) return;
      appendFloatArray(boundaryCoords, report.overlay.boundaryEdgeCoords);
      appendFloatArray(nonManifoldCoords, report.overlay.nonManifoldEdgeCoords);
      appendFloatArray(pinchCoords, report.overlay.pinchVertexCoords);
      appendIndexedTriangles(
        windingTriCoords,
        meshData.positions,
        meshData.indices,
        report.overlay.windingConflictTriIndices
      );
      appendIndexedTriangles(
        selfTriCoords,
        meshData.positions,
        meshData.indices,
        report.overlay.selfIntersectingTriIndices
      );
    });

    if (selfTriCoords.length > 0) registerPack(createTriOverlay(THREE, selfTriCoords, 0xa855f7, 0.36, 8, -1));
    if (windingTriCoords.length > 0)
      registerPack(createTriOverlay(THREE, windingTriCoords, 0xff00e5, 0.52, 9, -2));
    if (boundaryCoords.length > 0) registerPack(createLinePair(THREE, boundaryCoords, 0xff2d55, 10, 0.35));
    if (nonManifoldCoords.length > 0) registerPack(createLinePair(THREE, nonManifoldCoords, 0xffd60a, 11, 0.45));
    if (pinchCoords.length > 0) registerPack(createPinchMarkers(THREE, pinchCoords, markerRadius));

    const { statusKind, statusLabel } = resolveStatus(totals);
    return {
      ...totals,
      statusKind,
      statusLabel,
      computeMs: Number((performance.now() - t0).toFixed(1)),
    };
  }

  return {
    group,
    sync,
    clear,
    dispose: clear,
  };
}
