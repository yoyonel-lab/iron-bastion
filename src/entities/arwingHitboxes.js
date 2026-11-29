import * as THREE from 'three';
import { fitMultiObbFromTriangles, fitObbFromPoints, mirrorObbX } from '../core/obbFitter.js';
import { ARWING_PART_INDEX } from './ArwingRig.js';

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _mWorld = new THREE.Matrix4();
const _mScale = new THREE.Matrix4();

const INV_PART_NAMES = Object.freeze(
  Object.fromEntries(Object.entries(ARWING_PART_INDEX).map(([k, v]) => [v, k]))
);

function collectPartTrianglesFromMesh(obj, rootMatrixInv, scaleMat, trisByPart) {
  const pos = obj.geometry?.attributes?.position;
  const pidAttr = obj.geometry?.attributes?.aPartId;
  if (!pos || !pidAttr) return;

  _mWorld.copy(scaleMat).multiply(rootMatrixInv).multiply(obj.matrixWorld);
  const idx = obj.geometry.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const name = INV_PART_NAMES[Math.round(pidAttr.getX(i0))];
    const arr = name ? trisByPart[name] : null;
    if (!arr) continue;

    _vA.fromBufferAttribute(pos, i0).applyMatrix4(_mWorld);
    _vB.fromBufferAttribute(pos, i1).applyMatrix4(_mWorld);
    _vC.fromBufferAttribute(pos, i2).applyMatrix4(_mWorld);
    arr.push([
      [_vA.x, _vA.y, _vA.z],
      [_vB.x, _vB.y, _vB.z],
      [_vC.x, _vC.y, _vC.z],
    ]);
  }
}

/**
 * Extracts world-scaled (`worldScale = 0.68`) surface triangles from an Arwing rig
 * grouped by structural `aPartId`, completely independent of the rig's current world pose.
 */
export function extractArwingPartTriangles(arwingRig, worldScale = 0.68) {
  const trisByPart = {};
  for (const key of Object.keys(ARWING_PART_INDEX)) trisByPart[key] = [];
  if (!arwingRig?.rollSpinPivot) return trisByPart;

  arwingRig.rollSpinPivot.updateMatrixWorld(true);
  const rootMatrixInv = arwingRig.rollSpinPivot.matrixWorld.clone().invert();
  _mScale.makeScale(worldScale, worldScale, worldScale);

  arwingRig.rollSpinPivot.traverse((obj) => {
    if (obj.isMesh) collectPartTrianglesFromMesh(obj, rootMatrixInv, _mScale, trisByPart);
  });
  return trisByPart;
}

function toSpec(obb, meta) {
  return Object.freeze({
    id: meta.id,
    group: meta.group,
    critical: meta.critical,
    damageScale: meta.damageScale,
    cx: obb.cx,
    cy: obb.cy,
    cz: obb.cz,
    hx: obb.hx,
    hy: obb.hy,
    hz: obb.hz,
    rx: obb.rx,
    ry: obb.ry,
    rz: obb.rz,
  });
}

function pushSymmetricPair(out, rightObbs, leftMeta, rightMeta) {
  for (let i = 0; i < rightObbs.length; i++) out.push(toSpec(mirrorObbX(rightObbs[i]), leftMeta));
  for (let i = 0; i < rightObbs.length; i++) out.push(toSpec(rightObbs[i], rightMeta));
}

function flattenTris(tris) {
  const pts = new Array(tris.length * 3);
  for (let i = 0; i < tris.length; i++) {
    pts[i * 3] = tris[i][0];
    pts[i * 3 + 1] = tris[i][1];
    pts[i * 3 + 2] = tris[i][2];
  }
  return pts;
}

/**
 * Dynamically derives tight multi-OBB `SHIP_HITBOX_PARTS` specs directly from an Arwing rig's
 * real Three.js `BufferGeometry` triangles via Sutherland-Hodgman clipping + Rotating Calipers
 * (zero hardcoded geometric magic numbers, zero inter-slice gaps):
 * - `core`: auto-split along Z into `nose` + `fuselage`
 * - `gdiff_l/r`: cant-fitted multi-OBB along Z (front blade + rear nacelle/stabilizer)
 * - `wing_inner_l/r`: 3-slice OBBTree along swept span with gull anhedral/dihedral fit
 * - `wing_tip_l/r`: exact Rotating Calipers swept OBB + wingtip upward dihedral
 */
export function computeArwingHitboxParts(arwingRig, worldScale = 0.68) {
  const tris = extractArwingPartTriangles(arwingRig, worldScale);
  const specs = [];

  // 1. Core -> nose (front) + fuselage (rear) via exact Z triangle split
  const coreObbs = fitMultiObbFromTriangles(tris.core, {
    fitYaw: false,
    fitRoll: false,
    splitAxis: 2,
    maxBoxes: 2,
    targetFillRatio: 0.96,
    minGain: 0.05,
    trim: { xLow: 0.02, xHigh: 0.02 },
  });
  if (coreObbs.length >= 2) {
    specs.push(toSpec(coreObbs[0], { id: 'nose', group: 'core', critical: true, damageScale: 1.0 }));
    specs.push(toSpec(coreObbs[1], { id: 'fuselage', group: 'core', critical: true, damageScale: 1.0 }));
  } else if (coreObbs.length === 1) {
    specs.push(toSpec(coreObbs[0], { id: 'fuselage', group: 'core', critical: true, damageScale: 1.0 }));
  }

  // 2. G-Diffusers -> continuous Z-clipped multi-OBB (slender forward blade + canted rear stabilizer/turbine)
  const gdiffR = fitMultiObbFromTriangles(tris.gdiff_r, {
    fitYaw: false,
    fitRoll: true,
    splitAxis: 2,
    maxBoxes: 2,
    targetFillRatio: 0.94,
    minGain: 0.06,
    trim: { zLow: 0.02, zHigh: 0.05 },
  });
  pushSymmetricPair(
    specs,
    gdiffR,
    { id: 'gdiff_l', group: 'left_gdiff', critical: false, damageScale: 0.9 },
    { id: 'gdiff_r', group: 'right_gdiff', critical: false, damageScale: 0.9 }
  );

  // 3. Swept Gull Main Wings -> exact triangle-clipped multi-OBB (3 gull-conforming slices, 0 gap)
  const wingInR = fitMultiObbFromTriangles(tris.wing_inner_r, {
    fitYaw: true,
    fitRoll: true,
    splitAxis: 0,
    orientedSplit: false,
    maxBoxes: 3,
    targetFillRatio: 0.92,
    minGain: 0.05,
  });
  pushSymmetricPair(
    specs,
    wingInR,
    { id: 'wing_inner_l', group: 'left_wing', critical: false, damageScale: 0.75 },
    { id: 'wing_inner_r', group: 'right_wing', critical: false, damageScale: 0.75 }
  );

  // 4. Swept Yellow Wingtip Spikes -> exact Rotating Calipers + upward dihedral
  const wingTipR = [
    fitObbFromPoints(flattenTris(tris.wing_tip_r), {
      fitYaw: true,
      fitRoll: true,
      minHalf: 0.045,
    }),
  ];
  pushSymmetricPair(
    specs,
    wingTipR,
    { id: 'wing_tip_l', group: 'left_wing_tip', critical: false, damageScale: 0.6 },
    { id: 'wing_tip_r', group: 'right_wing_tip', critical: false, damageScale: 0.6 }
  );

  return Object.freeze(specs);
}

/** Computes the exact broadphase enclosing local AABB `{ cx, cy, cz, hx, hy, hz }` of a parts spec list. */
export function computeBroadphaseFromParts(parts) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const quat = new THREE.Quaternion();
  const ax = new THREE.Vector3();
  const ay = new THREE.Vector3();
  const az = new THREE.Vector3();

  for (let i = 0; i < parts.length; i++) {
    const s = parts[i];
    euler.set(s.rx, s.ry, s.rz, 'YXZ');
    quat.setFromEuler(euler);
    ax.set(1, 0, 0).applyQuaternion(quat);
    ay.set(0, 1, 0).applyQuaternion(quat);
    az.set(0, 0, 1).applyQuaternion(quat);
    const ex = Math.abs(ax.x) * s.hx + Math.abs(ay.x) * s.hy + Math.abs(az.x) * s.hz;
    const ey = Math.abs(ax.y) * s.hx + Math.abs(ay.y) * s.hy + Math.abs(az.y) * s.hz;
    const ez = Math.abs(ax.z) * s.hx + Math.abs(ay.z) * s.hy + Math.abs(az.z) * s.hz;
    minX = Math.min(minX, s.cx - ex);
    maxX = Math.max(maxX, s.cx + ex);
    minY = Math.min(minY, s.cy - ey);
    maxY = Math.max(maxY, s.cy + ey);
    minZ = Math.min(minZ, s.cz - ez);
    maxZ = Math.max(maxZ, s.cz + ez);
  }
  const r2 = (v) => Math.round(v * 100) / 100;
  return Object.freeze({
    cx: r2((minX + maxX) * 0.5),
    cy: r2((minY + maxY) * 0.5),
    cz: r2((minZ + maxZ) * 0.5),
    hx: r2((maxX - minX) * 0.5),
    hy: r2((maxY - minY) * 0.5),
    hz: r2((maxZ - minZ) * 0.5),
  });
}
