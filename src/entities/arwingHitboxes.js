// @ts-check
import * as THREE from 'three';
import { fitMultiObbFromTriangles, mirrorObbX } from '../core/obbFitter.js';
import { ARWING_PART_INDEX } from './arwingGeometry.js';
import { collectMeshTriangles, fitTriBox, roundN } from './hitboxExtractUtils.js';

/**
 * @typedef {import('./hitboxExtractUtils.js').TriTuple} TriTuple
 * @typedef {import('./hitboxExtractUtils.js').ObbSpec} ObbSpec
 * @typedef {{
 *   id: string,
 *   group: string,
 *   critical: boolean,
 *   damageScale: number,
 *   cx: number,
 *   cy: number,
 *   cz: number,
 *   hx: number,
 *   hy: number,
 *   hz: number,
 *   rx: number,
 *   ry: number,
 *   rz: number
 * }} ArwingHitboxPartSpec
 */

const DEFAULT_WORLD_SCALE = 0.68;
const BROADPHASE_ROUND_SCALE = 100;

const INV_PART_NAMES = Object.freeze(
  Object.fromEntries(Object.entries(ARWING_PART_INDEX).map(([k, v]) => [v, k]))
);

/**
 * Extracts world-scaled (`0.68` default) surface triangles from an Arwing rig grouped by `aPartId`.
 * @param {{ rollSpinPivot?: THREE.Object3D } | null | undefined} arwingRig
 * @param {number} [worldScale=0.68] Uniform ship scale in world units (m).
 * @returns {Record<string, TriTuple[]>}
 */
export function extractArwingPartTriangles(arwingRig, worldScale = DEFAULT_WORLD_SCALE) {
  /** @type {Record<string, TriTuple[]>} */
  const trisByPart = Object.fromEntries(Object.keys(ARWING_PART_INDEX).map((k) => [k, []]));
  if (!arwingRig?.rollSpinPivot) return trisByPart;
  const scaleMat = new THREE.Matrix4().makeScale(worldScale, worldScale, worldScale);
  collectMeshTriangles(
    arwingRig.rollSpinPivot,
    (obj) => {
      const m = /** @type {THREE.Mesh} */ (obj);
      return Boolean(m.isMesh && m.geometry?.attributes?.position && m.geometry?.attributes?.aPartId);
    },
    (tri, obj, i0) => {
      const name = INV_PART_NAMES[Math.round(obj.geometry.attributes.aPartId.getX(i0))];
      if (name) trisByPart[name].push(tri);
    },
    scaleMat
  );
  return trisByPart;
}

/**
 * @param {ObbSpec} obb
 * @param {string} id
 * @param {string} group
 * @param {boolean} critical
 * @param {number} damageScale
 * @returns {Readonly<ArwingHitboxPartSpec>}
 */
const toSpec = ({ cx, cy, cz, hx, hy, hz, rx, ry, rz }, id, group, critical, damageScale) =>
  Object.freeze({ id, group, critical, damageScale, cx, cy, cz, hx, hy, hz, rx, ry, rz });

/**
 * @param {Readonly<ArwingHitboxPartSpec>[]} out
 * @param {ObbSpec[]} rightObbs
 * @param {string} idL
 * @param {string} grpL
 * @param {string} idR
 * @param {string} grpR
 * @param {number} dmgScale
 */
function pushSymPair(out, rightObbs, idL, grpL, idR, grpR, dmgScale) {
  for (const o of rightObbs) out.push(toSpec(mirrorObbX(o), idL, grpL, false, dmgScale));
  for (const o of rightObbs) out.push(toSpec(o, idR, grpR, false, dmgScale));
}

/**
 * Derives tight multi-OBB `SHIP_HITBOX_PARTS` specs directly from an Arwing rig's real 3D triangles.
 * @param {{ rollSpinPivot?: THREE.Object3D } | null | undefined} arwingRig
 * @param {number} [worldScale=0.68] Uniform ship scale in world units (m).
 * @returns {readonly Readonly<ArwingHitboxPartSpec>[]}
 */
export function computeArwingHitboxParts(arwingRig, worldScale = DEFAULT_WORLD_SCALE) {
  const tris = extractArwingPartTriangles(arwingRig, worldScale);
  /** @type {Readonly<ArwingHitboxPartSpec>[]} */
  const specs = [];
  const coreObbs = fitMultiObbFromTriangles(tris.core, {
    fitYaw: false,
    fitRoll: false,
    splitAxis: 2,
    maxBoxes: 2,
    targetFillRatio: 0.96,
    minGain: 0.05,
    trim: { xLow: 0.02, xHigh: 0.02 },
  });
  if (coreObbs.length >= 2)
    specs.push(toSpec(coreObbs[0], 'nose', 'core', true, 1), toSpec(coreObbs[1], 'fuselage', 'core', true, 1));
  else if (coreObbs.length === 1) specs.push(toSpec(coreObbs[0], 'fuselage', 'core', true, 1));

  pushSymPair(
    specs,
    fitMultiObbFromTriangles(tris.gdiff_r, {
      fitYaw: false,
      fitRoll: true,
      splitAxis: 2,
      maxBoxes: 2,
      targetFillRatio: 0.94,
      minGain: 0.06,
      trim: { zLow: 0.02, zHigh: 0.05 },
    }),
    'gdiff_l',
    'left_gdiff',
    'gdiff_r',
    'right_gdiff',
    0.9
  );
  pushSymPair(
    specs,
    fitMultiObbFromTriangles(tris.wing_inner_r, {
      fitYaw: true,
      fitRoll: true,
      splitAxis: 0,
      orientedSplit: false,
      maxBoxes: 3,
      targetFillRatio: 0.92,
      minGain: 0.05,
    }),
    'wing_inner_l',
    'left_wing',
    'wing_inner_r',
    'right_wing',
    0.75
  );
  const tipBox = /** @type {ObbSpec} */ (
    fitTriBox(tris.wing_tip_r, { fitYaw: true, fitRoll: true, minHalf: 0.045 })
  );
  pushSymPair(specs, [tipBox], 'wing_tip_l', 'left_wing_tip', 'wing_tip_r', 'right_wing_tip', 0.6);
  return Object.freeze(specs);
}

/**
 * Computes the exact broadphase enclosing local AABB `{ cx, cy, cz, hx, hy, hz }` (m) of a parts spec list.
 * @param {readonly ArwingHitboxPartSpec[]} parts
 * @returns {Readonly<{ cx: number, cy: number, cz: number, hx: number, hy: number, hz: number }>}
 */
export function computeBroadphaseFromParts(parts) {
  let [minX, maxX, minY, maxY, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  const [euler, quat, ax, ay, az] = [
    new THREE.Euler(0, 0, 0, 'YXZ'),
    new THREE.Quaternion(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  for (const s of parts) {
    quat.setFromEuler(euler.set(s.rx, s.ry, s.rz, 'YXZ'));
    ax.set(1, 0, 0).applyQuaternion(quat);
    ay.set(0, 1, 0).applyQuaternion(quat);
    az.set(0, 0, 1).applyQuaternion(quat);
    const ex = Math.abs(ax.x) * s.hx + Math.abs(ay.x) * s.hy + Math.abs(az.x) * s.hz;
    const ey = Math.abs(ax.y) * s.hx + Math.abs(ay.y) * s.hy + Math.abs(az.y) * s.hz;
    const ez = Math.abs(ax.z) * s.hx + Math.abs(ay.z) * s.hy + Math.abs(az.z) * s.hz;
    [minX, maxX, minY, maxY, minZ, maxZ] = [
      Math.min(minX, s.cx - ex),
      Math.max(maxX, s.cx + ex),
      Math.min(minY, s.cy - ey),
      Math.max(maxY, s.cy + ey),
      Math.min(minZ, s.cz - ez),
      Math.max(maxZ, s.cz + ez),
    ];
  }
  return Object.freeze({
    cx: roundN((minX + maxX) * 0.5, BROADPHASE_ROUND_SCALE),
    cy: roundN((minY + maxY) * 0.5, BROADPHASE_ROUND_SCALE),
    cz: roundN((minZ + maxZ) * 0.5, BROADPHASE_ROUND_SCALE),
    hx: roundN((maxX - minX) * 0.5, BROADPHASE_ROUND_SCALE),
    hy: roundN((maxY - minY) * 0.5, BROADPHASE_ROUND_SCALE),
    hz: roundN((maxZ - minZ) * 0.5, BROADPHASE_ROUND_SCALE),
  });
}
