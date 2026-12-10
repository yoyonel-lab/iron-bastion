import * as THREE from 'three';
import { fitObbFromPoints } from '../core/obbFitter.js';

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _mRel = new THREE.Matrix4();

export const roundN = (v, scale = 1000) => {
  const r = Math.round(v * scale) / scale;
  return Object.is(r, -0) ? 0 : r;
};

export function appendMeshTriangles(obj, relMat, onTri) {
  const pos = obj.geometry.attributes.position;
  const idx = obj.geometry.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    _vA.fromBufferAttribute(pos, i0).applyMatrix4(relMat);
    _vB.fromBufferAttribute(pos, i1).applyMatrix4(relMat);
    _vC.fromBufferAttribute(pos, i2).applyMatrix4(relMat);
    onTri(
      [
        [_vA.x, _vA.y, _vA.z],
        [_vB.x, _vB.y, _vB.z],
        [_vC.x, _vC.y, _vC.z],
      ],
      i0
    );
  }
}

export function collectMeshTriangles(root, acceptMesh, onTri, preMat = null) {
  if (!root) return;
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const baseMat = preMat ? preMat.clone().multiply(invRoot) : invRoot;
  root.traverse((obj) => {
    if (!acceptMesh(obj)) return;
    _mRel.copy(baseMat).multiply(obj.matrixWorld);
    appendMeshTriangles(obj, _mRel, (tri, i0) => onTri(tri, obj, i0));
  });
}

export function flattenTris(tris) {
  if (!tris?.length) return [];
  const pts = new Array(tris.length * 3);
  for (let i = 0; i < tris.length; i++) {
    pts[i * 3] = tris[i][0];
    pts[i * 3 + 1] = tris[i][1];
    pts[i * 3 + 2] = tris[i][2];
  }
  return pts;
}

export function filterTris(tris, pred) {
  const out = [];
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i];
    if (
      pred((t[0][0] + t[1][0] + t[2][0]) / 3, (t[0][1] + t[1][1] + t[2][1]) / 3, (t[0][2] + t[1][2] + t[2][2]) / 3)
    ) {
      out.push(t);
    }
  }
  return out;
}

export const fitTriBox = (tris, opts) => fitObbFromPoints(flattenTris(tris), opts);

export function getNodeLocalPos(root, node, scale = 1000) {
  if (!node) return [0, 0, 0];
  root.updateMatrixWorld(true);
  node.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  _vA.set(0, 0, 0).applyMatrix4(node.matrixWorld).applyMatrix4(invRoot);
  return [roundN(_vA.x, scale), roundN(_vA.y, scale), roundN(_vA.z, scale)];
}
