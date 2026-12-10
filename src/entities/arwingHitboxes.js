import * as THREE from 'three';
import { fitMultiObbFromTriangles, mirrorObbX } from '../core/obbFitter.js';
import { ARWING_PART_INDEX } from './ArwingRig.js';
import { collectMeshTriangles, fitTriBox, roundN } from './hitboxExtractUtils.js';

const INV_PART_NAMES = Object.freeze(
  Object.fromEntries(Object.entries(ARWING_PART_INDEX).map(([k, v]) => [v, k]))
);

/** Extracts world-scaled (`0.68`) surface triangles from an Arwing rig grouped by `aPartId`. */
export function extractArwingPartTriangles(arwingRig, worldScale = 0.68) {
  const trisByPart = Object.fromEntries(Object.keys(ARWING_PART_INDEX).map((k) => [k, []]));
  if (!arwingRig?.rollSpinPivot) return trisByPart;
  const scaleMat = new THREE.Matrix4().makeScale(worldScale, worldScale, worldScale);
  collectMeshTriangles(
    arwingRig.rollSpinPivot,
    (obj) => Boolean(obj.isMesh && obj.geometry?.attributes?.position && obj.geometry?.attributes?.aPartId),
    (tri, obj, i0) => {
      const name = INV_PART_NAMES[Math.round(obj.geometry.attributes.aPartId.getX(i0))];
      if (name) trisByPart[name].push(tri);
    },
    scaleMat
  );
  return trisByPart;
}

const toSpec = (o, id, group, critical, damageScale) =>
  Object.freeze({
    id,
    group,
    critical,
    damageScale,
    cx: o.cx,
    cy: o.cy,
    cz: o.cz,
    hx: o.hx,
    hy: o.hy,
    hz: o.hz,
    rx: o.rx,
    ry: o.ry,
    rz: o.rz,
  });

function pushSymPair(out, rightObbs, idL, grpL, idR, grpR, dmgScale) {
  for (let i = 0; i < rightObbs.length; i++)
    out.push(toSpec(mirrorObbX(rightObbs[i]), idL, grpL, false, dmgScale));
  for (let i = 0; i < rightObbs.length; i++) out.push(toSpec(rightObbs[i], idR, grpR, false, dmgScale));
}

/** Derives tight multi-OBB `SHIP_HITBOX_PARTS` specs directly from an Arwing rig's real 3D triangles. */
export function computeArwingHitboxParts(arwingRig, worldScale = 0.68) {
  const tris = extractArwingPartTriangles(arwingRig, worldScale);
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
  if (coreObbs.length >= 2) {
    specs.push(toSpec(coreObbs[0], 'nose', 'core', true, 1.0), toSpec(coreObbs[1], 'fuselage', 'core', true, 1.0));
  } else if (coreObbs.length === 1) {
    specs.push(toSpec(coreObbs[0], 'fuselage', 'core', true, 1.0));
  }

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
  pushSymPair(
    specs,
    [fitTriBox(tris.wing_tip_r, { fitYaw: true, fitRoll: true, minHalf: 0.045 })],
    'wing_tip_l',
    'left_wing_tip',
    'wing_tip_r',
    'right_wing_tip',
    0.6
  );
  return Object.freeze(specs);
}

/** Computes the exact broadphase enclosing local AABB `{ cx, cy, cz, hx, hy, hz }` of a parts spec list. */
export function computeBroadphaseFromParts(parts) {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const quat = new THREE.Quaternion();
  const ax = new THREE.Vector3(),
    ay = new THREE.Vector3(),
    az = new THREE.Vector3();

  for (let i = 0; i < parts.length; i++) {
    const s = parts[i];
    quat.setFromEuler(euler.set(s.rx, s.ry, s.rz, 'YXZ'));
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
  return Object.freeze({
    cx: roundN((minX + maxX) * 0.5, 100),
    cy: roundN((minY + maxY) * 0.5, 100),
    cz: roundN((minZ + maxZ) * 0.5, 100),
    hx: roundN((maxX - minX) * 0.5, 100),
    hy: roundN((maxY - minY) * 0.5, 100),
    hz: roundN((maxZ - minZ) * 0.5, 100),
  });
}
