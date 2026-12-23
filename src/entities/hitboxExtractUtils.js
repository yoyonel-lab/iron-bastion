// @ts-check
import * as THREE from 'three';
import { fitObbFromPoints } from '../core/obbFitter.js';

/**
 * @typedef {[number, number, number]} Vec3Tuple
 * @typedef {[Vec3Tuple, Vec3Tuple, Vec3Tuple]} TriTuple
 * @typedef {NonNullable<ReturnType<typeof fitObbFromPoints>>} ObbSpec
 */

const DEFAULT_ROUND_SCALE = 1000;

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _mRel = new THREE.Matrix4();

/**
 * Rounds a number to fixed decimal precision (avoiding `-0`).
 * @param {number} v
 * @param {number} [scale=1000] Fixed-point multiplier (`1000` => millimeter precision).
 * @returns {number}
 */
export const roundN = (v, scale = DEFAULT_ROUND_SCALE) => {
  const r = Math.round(v * scale) / scale;
  return Object.is(r, -0) ? 0 : r;
};

/**
 * Extracts world/relative-space triangles from a mesh geometry into `onTri`.
 * Uses module-level scratch vectors to avoid per-vertex allocations.
 * @param {THREE.Mesh} obj Source mesh with `position` buffer attribute.
 * @param {THREE.Matrix4} relMat Transform from mesh local space to target root space.
 * @param {(tri: TriTuple, firstVertexIndex: number) => void} onTri Callback invoked per triangle.
 * @returns {void}
 */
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

/**
 * Traverses `root` and collects triangles from matching meshes in `root`-local space.
 * @param {THREE.Object3D | null | undefined} root Root hierarchy to inspect.
 * @param {(obj: THREE.Object3D) => boolean} acceptMesh Predicate selecting meshes to extract.
 * @param {(tri: TriTuple, mesh: THREE.Mesh, firstVertexIndex: number) => void} onTri Callback invoked per triangle.
 * @param {THREE.Matrix4 | null} [preMat=null] Optional pre-transform applied after `root` inverse world matrix.
 * @returns {void}
 */
export function collectMeshTriangles(root, acceptMesh, onTri, preMat = null) {
  if (!root) return;
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const baseMat = preMat ? preMat.clone().multiply(invRoot) : invRoot;
  root.traverse((obj) => {
    if (!acceptMesh(obj)) return;
    const mesh = /** @type {THREE.Mesh} */ (obj);
    _mRel.copy(baseMat).multiply(obj.matrixWorld);
    appendMeshTriangles(mesh, _mRel, (tri, i0) => onTri(tri, mesh, i0));
  });
}

/**
 * Flattens an array of triangle tuples into a flat vertex point list for OBB fitting.
 * @param {TriTuple[] | null | undefined} tris
 * @returns {Vec3Tuple[]}
 */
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

/**
 * Filters triangles by passing each triangle centroid `(cx, cy, cz)` to `pred`.
 * @param {TriTuple[]} tris
 * @param {(cx: number, cy: number, cz: number) => boolean} pred
 * @returns {TriTuple[]}
 */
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

/**
 * Fits an oriented bounding box (OBB) around the vertices of `tris`.
 * @param {TriTuple[]} tris
 * @param {Record<string, any>} [opts] Forwarded to `fitObbFromPoints`.
 * @returns {ObbSpec | null}
 */
export const fitTriBox = (tris, opts) => fitObbFromPoints(flattenTris(tris), opts);

/**
 * Computes `node` origin expressed in `root` local coordinates (meters), rounded to `scale`.
 * @param {THREE.Object3D} root Reference parent object.
 * @param {THREE.Object3D | null | undefined} node Target child node.
 * @param {number} [scale=1000] Rounding scale.
 * @returns {Vec3Tuple}
 */
export function getNodeLocalPos(root, node, scale = DEFAULT_ROUND_SCALE) {
  if (!node) return [0, 0, 0];
  root.updateMatrixWorld(true);
  node.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  _vA.set(0, 0, 0).applyMatrix4(node.matrixWorld).applyMatrix4(invRoot);
  return [roundN(_vA.x, scale), roundN(_vA.y, scale), roundN(_vA.z, scale)];
}
