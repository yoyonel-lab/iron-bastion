// @ts-check
/**
 * Static shadow map geometry & frustum builders: corridor light basis, texel-snapped ortho fitting,
 * 2D min-area OBB arena camera fitting, merged opaque caster geometry, periodic ghost wrapping,
 * and hero-focus candidate scoring.
 *
 * @module graphics/staticShadowGeometry
 */

import * as THREE from 'three';
import { clamp, lerp } from '../core/math.js';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { ARENA_CLEAR_HALF_X } from '../core/bossApproach.js';
import { computeMinAreaObb2D, rotateLightBasis } from '../core/shadowFrustumObb.js';
import { isOpaqueCasterMaterial } from '../core/shadowPolicy.js';
import {
  CORRIDOR_SHADOW_MIN_Z,
  CORRIDOR_SHADOW_MAX_Z,
  CORRIDOR_SHADOW_SPAN,
  SHARED_STATIC_SHADOW_UNIFORMS,
} from './staticShadowShader.js';

const LOWER_BASIN_BUCKET_SIZE = 6;
const LOWER_BASIN_ALL_BUCKET = 99;
const CLEARED_BUCKET_SIZE = 8;
const GHOST_OVERHANG_Z = 100;
const RIGHT_OUTER_SKIP_X = 48;
const HERO_HYSTERESIS_MUL = 1.15;
const HERO_SHADOW_MARGIN_M = 12;
const HERO_MAX_DIST_M = 200;
const HERO_MIN_FADE_WEIGHT = 0.005;
const HERO_MIN_RADIUS_M = 4;
const ARENA_BAKE_MIN_Z_M = -185;
const ARENA_BAKE_MAX_Z_M = 40;

/** Scenery entity kinds eligible for high-resolution Hero Focus shadow pass. */
export const HERO_FOCUS_KINDS = /* @__PURE__ */ new Set(['oilrig', 'bastion', 'bridge', 'carbet', 'junglearch']);

const _tmpVec = /* @__PURE__ */ new THREE.Vector3();
const _camFwd = /* @__PURE__ */ new THREE.Vector3();
const [_tmpMat4, _ghostMat4] = [/* @__PURE__ */ new THREE.Matrix4(), /* @__PURE__ */ new THREE.Matrix4()];
const _zeroMat4 = /* @__PURE__ */ new THREE.Matrix4().makeScale(0, 0, 0);

const _sstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Scores a scenery slot for Hero Focus shadow selection based on screen footprint, frustum cone weight, and hysteresis.
 *
 * @param {{
 *   sx: number, sy?: number, sz: number, radius: number,
 *   camX: number, camY: number, camZ: number,
 *   fx: number, fy: number, fz: number,
 *   tanHalfH: number, isPrev: boolean,
 * }} args - Candidate position (`m`), bounding radius (`m`), camera pose/direction, horizontal half-FOV tangent, and previous-slot flag.
 * @returns {{ score: number, rawScore: number, footprint: number, frustumWeight: number, dist: number } | null} Candidate score or `null` if culled.
 */
export function scoreHeroFocusCandidate({
  sx,
  sy = 0,
  sz,
  radius,
  camX,
  camY,
  camZ,
  fx,
  fy,
  fz,
  tanHalfH,
  isPrev,
}) {
  const r = Math.max(HERO_MIN_RADIUS_M, radius || 10);
  const shadowR = r + HERO_SHADOW_MARGIN_M;
  const [dx, dy, dz] = [sx - camX, sy - camY, sz - camZ];
  const fwd = dx * fx + dy * fy + dz * fz;
  if (fwd < -shadowR) return null;
  const dist = Math.hypot(dx, dy, dz);
  if (dist >= HERO_MAX_DIST_M) return null;
  const lat = Math.sqrt(Math.max(0, dist * dist - fwd * fwd));
  const coneR = Math.max(1, fwd) * tanHalfH + shadowR;
  const inFront = _sstep(-shadowR, r * 0.35, fwd);
  const inCone = 1 - _sstep(coneR * 0.75, coneR * 1.15, lat);
  const frustumWeight = inFront * inCone;
  if (frustumWeight <= HERO_MIN_FADE_WEIGHT) return null;
  const footprint = r / Math.max(dist, r * 0.75);
  const rawScore = footprint * frustumWeight;
  return {
    score: isPrev ? rawScore * HERO_HYSTERESIS_MUL : rawScore,
    rawScore,
    footprint,
    frustumWeight,
    dist,
  };
}

/**
 * Builds the orthonormal light-space basis `(uRight, vUp, zBack)` aligned with corridor Z from `shadowSunDir`.
 *
 * @param {THREE.Vector3} [shadowSunDir=SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowSunDir.value] - Normalized direction toward the sun.
 * @returns {{ uRight: THREE.Vector3, vUp: THREE.Vector3, zBack: THREE.Vector3 }} Light basis vectors.
 */
export function buildCorridorLightBasis(shadowSunDir = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowSunDir.value) {
  const zBack = shadowSunDir.clone().normalize();
  const vUp = new THREE.Vector3(-zBack.z * zBack.x, -zBack.z * zBack.y, 1 - zBack.z * zBack.z);
  if (vUp.lengthSq() < 1e-4) vUp.set(0, 1, 0);
  else vUp.normalize();
  return { uRight: new THREE.Vector3().crossVectors(vUp, zBack).normalize(), vUp, zBack };
}

/**
 * Wraps world Z (`m`) periodically into `[CORRIDOR_SHADOW_MIN_Z, CORRIDOR_SHADOW_MAX_Z)`.
 *
 * @param {number} z - World Z coordinate in meters (`m`).
 * @returns {number} Wrapped corridor Z coordinate in meters (`m`).
 */
export const wrapCorridorZ = (z) =>
  ((((z - CORRIDOR_SHADOW_MIN_Z) % CORRIDOR_SHADOW_SPAN) + CORRIDOR_SHADOW_SPAN) % CORRIDOR_SHADOW_SPAN) +
  CORRIDOR_SHADOW_MIN_Z;

const projectAxis = (a, b) => {
  const c = (a.x * (b.minX + b.maxX) + a.y * (b.minY + b.maxY) + a.z * (b.minZ + b.maxZ)) * 0.5;
  const r =
    (Math.abs(a.x) * (b.maxX - b.minX) + Math.abs(a.y) * (b.maxY - b.minY) + Math.abs(a.z) * (b.maxZ - b.minZ)) *
    0.5;
  return [c - r, c + r];
};

function applyOrthoFit(cam, b, uMid, vMid, spanU, spanV, mapW, mapH, camZ, far) {
  const [texelU, texelV] = [spanU / Math.max(1, mapW), spanV / Math.max(1, mapH)];
  cam.position.set(0, 0, 0).addScaledVector(b.uRight, Math.floor(uMid / texelU) * texelU);
  cam.position.addScaledVector(b.vUp, Math.floor(vMid / texelV) * texelV).addScaledVector(b.zBack, camZ);
  cam.quaternion.setFromRotationMatrix(_tmpMat4.makeBasis(b.uRight, b.vUp, b.zBack));
  Object.assign(cam, { left: -spanU * 0.5, right: spanU * 0.5, top: spanV * 0.5, bottom: -spanV * 0.5 });
  cam.near = 1;
  cam.far = far;
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return { texelU, texelV };
}

function pushBoxCorners(box, b, uvPts, zBnd) {
  const { min, max } = box;
  if (max.y > zBnd[2]) zBnd[2] = max.y;
  for (let m = 0; m < 8; m++) {
    const [x, y, z] = [m & 1 ? max.x : min.x, m & 2 ? max.y : min.y, m & 4 ? max.z : min.z];
    uvPts.push({
      u: x * b.uRight.x + y * b.uRight.y + z * b.uRight.z,
      v: x * b.vUp.x + y * b.vUp.y + z * b.vUp.z,
    });
    const lz = x * b.zBack.x + y * b.zBack.y + z * b.zBack.z;
    if (lz < zBnd[0]) zBnd[0] = lz;
    if (lz > zBnd[1]) zBnd[1] = lz;
  }
}

/**
 * Fits an orthographic shadow camera tightly around arena `worldBoxes` using a 2D min-area OBB in light UV space
 * and snaps the camera center to the shadow texel lattice.
 *
 * @param {THREE.OrthographicCamera} camera - Shadow orthographic camera updated in place.
 * @param {{ uRight: THREE.Vector3, vUp: THREE.Vector3, zBack: THREE.Vector3 }} basis - Unrotated light basis.
 * @param {THREE.Box3[]} worldBoxes - World-space caster bounding boxes.
 * @param {{ mapWidth?: number, mapHeight?: number, floorY?: number }} [opts={}] - Map resolution (`px`) and receiver floor (`m`).
 * @returns {{ texelU: number, texelV: number, spanU: number, spanV: number, obbAngleDeg: number, obbEfficiency: number }} Fit metrics.
 */
export function fitOrientedArenaOrthoCamera(
  camera,
  basis,
  worldBoxes,
  { mapWidth = 1024, mapHeight = 2048, floorY = 0 } = {}
) {
  const [uvPts, zBnd] = [[], [Infinity, -Infinity, floorY + 4]];
  for (const box of worldBoxes) pushBoxCorners(box, basis, uvPts, zBnd);
  const obb = computeMinAreaObb2D(uvPts, mapWidth / Math.max(1, mapHeight));
  const [spanU, spanV, camZ] = [obb.spanU + 4, obb.spanV + 4, zBnd[1] + 4];
  const rb = rotateLightBasis(basis, obb.angle);
  const rayDrop = Math.max(4, zBnd[2] - floorY) / Math.max(0.25, basis.zBack.y);
  const [uM, vM, far] = [
    (obb.uMin + obb.uMax) * 0.5,
    (obb.vMin + obb.vMax) * 0.5,
    Math.max(24, camZ - (zBnd[0] - rayDrop - 4)),
  ];
  const { texelU, texelV } = applyOrthoFit(camera, rb, uM, vM, spanU, spanV, mapWidth, mapHeight, camZ, far);
  const obbEfficiency = obb.obbArea / Math.max(1e-4, obb.axisAlignedArea);
  return { texelU, texelV, spanU, spanV, obbAngleDeg: (obb.angle * 180) / Math.PI, obbEfficiency };
}

/**
 * Fits an orthographic shadow camera to axis-aligned corridor bounds `b` and snaps its center to texels.
 *
 * @param {THREE.OrthographicCamera} camera - Shadow orthographic camera updated in place.
 * @param {{ uRight: THREE.Vector3, vUp: THREE.Vector3, zBack: THREE.Vector3 }} basis - Corridor light basis.
 * @param {{ minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number, casterPadSun?: number, receiverPadFar?: number, mapWidth?: number, mapHeight?: number }} b - Corridor bounds (`m`) and map dimensions (`px`).
 * @returns {{ spanU: number, spanV: number, texelU: number, texelV: number, far: number }} Fitted orthographic metrics.
 */
export function fitCorridorOrthoCamera(camera, basis, b) {
  const { casterPadSun = 6, receiverPadFar = 6, mapWidth = 512, mapHeight = 2048 } = b;
  const [[uMin, uMax], [vMin, vMax], [zMin, zMax]] = [
    projectAxis(basis.uRight, b),
    projectAxis(basis.vUp, b),
    projectAxis(basis.zBack, b),
  ];
  const [spanU, spanV, camZ] = [uMax - uMin + 8, vMax - vMin + 8, zMax + casterPadSun];
  const [uM, vM, far] = [(uMin + uMax) * 0.5, (vMin + vMax) * 0.5, Math.max(20, camZ - (zMin - receiverPadFar))];
  const { texelU, texelV } = applyOrthoFit(camera, basis, uM, vM, spanU, spanV, mapWidth, mapHeight, camZ, far);
  return { spanU, spanV, texelU, texelV, far: camera.far };
}

/**
 * Merges all opaque shadow-caster meshes under `root` into a position-only indexed `BufferGeometry`
 * in `root` local space (strictly `position` attribute only for zero extra shadow-pass VBO overhead).
 *
 * @param {THREE.Object3D | null} root - Caster hierarchy root.
 * @param {{ skipMaterials?: Set<THREE.Material> | null }} [opts={}] - Optional excluded materials set.
 * @returns {THREE.BufferGeometry | null} Merged position-only caster geometry or `null` if empty.
 */
export function buildMergedShadowGeometry(root, { skipMaterials = null } = {}) {
  if (!root) return null;
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const entries = [];
  let [vTot, iTot] = [0, 0];
  root.traverse((/** @type {any} */ o) => {
    if (!isOpaqueCasterMaterial(o, skipMaterials)) return;
    const { position: pos } = o.geometry.attributes;
    const idx = o.geometry.index;
    entries.push({ pos, idx, relMat: new THREE.Matrix4().multiplyMatrices(invRoot, o.matrixWorld) });
    vTot += pos.count;
    iTot += idx ? idx.count : pos.count;
  });
  if (!vTot) return null;
  const positions = new Float32Array(vTot * 3);
  const indices = vTot > 65535 ? new Uint32Array(iTot) : new Uint16Array(iTot);
  let [vOff, iOff] = [0, 0];
  for (const { pos, idx, relMat } of entries) {
    for (let i = 0; i < pos.count; i++) {
      _tmpVec.fromBufferAttribute(pos, i).applyMatrix4(relMat);
      positions.set([_tmpVec.x, _tmpVec.y, _tmpVec.z], (vOff + i) * 3);
    }
    const n = idx ? idx.count : pos.count;
    for (let i = 0; i < n; i++) indices[iOff++] = (idx ? idx.getX(i) : i) + vOff;
    vOff += pos.count;
  }
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Selects a primary and maximally separated secondary scenery slot for periodic corridor scroll anchor tracking.
 *
 * @param {any[]} sceneryList - Sector scenery slot list.
 * @returns {[any, any]} `[primary, secondary]` anchor pair (`[null, null]` if empty).
 */
export function pickPhaseAnchorPair(sceneryList) {
  if (!Array.isArray(sceneryList)) return [null, null];
  const [outer, side, any] = [[], [], []];
  for (const s of sceneryList) {
    if (!s || s.kind === 'waterfall' || s.approachCleared) continue;
    any.push(s);
    const lx = Math.abs(s.baseX ?? s.currPos?.x ?? 0);
    if (lx >= ARENA_CLEAR_HALF_X) outer.push(s);
    else if (lx >= 28) side.push(s);
  }
  const cands = outer.length ? outer : side.length ? side : any;
  if (!cands.length) return [null, null];
  const primary = cands[0];
  let [secondary, bestSep] = [primary, -1];
  const pZ = primary.currPos?.z ?? primary.mesh?.position?.z ?? 0;
  for (let i = 1; i < cands.length; i++) {
    const raw = Math.abs((cands[i].currPos?.z ?? cands[i].mesh?.position?.z ?? 0) - pZ);
    const sep = Math.min(raw, CORRIDOR_SHADOW_SPAN - raw);
    if (sep > bestSep) [bestSep, secondary] = [sep, cands[i]];
  }
  return [primary, secondary];
}

/**
 * Reads interpolated slot Z position (`m`) between `prevPos` and `currPos` at render interpolation factor `a`.
 *
 * @param {any} s - Scenery slot object.
 * @param {number} a - Fixed-step interpolation alpha `[0..1]`.
 * @returns {number} Interpolated Z coordinate in meters (`m`).
 */
export const readSlotZ = (s, a) =>
  !s ? 0 : s.prevPos && s.currPos ? lerp(s.prevPos.z, s.currPos.z, a) : (s.currPos?.z ?? s.mesh?.position?.z ?? 0);

/**
 * Checks whether an anchor slot is safely inside corridor wrap bounds and did not wrap during the current tick.
 *
 * @param {any} s - Candidate anchor slot.
 * @returns {boolean} `true` when safe for continuous `scrollDeltaZ` computation.
 */
export const isSafeAnchor = (s) => {
  if (!s?.currPos || s.approachCleared) return false;
  const z = s.currPos.z;
  const wrapped = s.wrappedThisTick || (s.prevPos && Math.abs(z - s.prevPos.z) > CORRIDOR_SHADOW_SPAN * 0.5);
  return z > CORRIDOR_SHADOW_MIN_Z + 12 && z < CORRIDOR_SHADOW_MAX_Z - 12 && !wrapped;
};

/**
 * Determines whether a scenery slot should be baked into the static shadow map for periodic or arena passes.
 *
 * @param {any} s - Scenery slot.
 * @param {boolean} per - `true` for periodic corridor bake, `false` for arena one-shot bake.
 * @returns {boolean} `true` if slot participates in the bake.
 */
export const shouldBakeSlot = (s, per) => {
  if (!s?.mesh || s.approachCleared || s.kind === 'waterfall') return false;
  if (s.kind === 'junglebank' && (s.currPos?.x ?? 0) > RIGHT_OUTER_SKIP_X) return false;
  if (per) return true;
  if (!s.mesh.visible) return false;
  const z = s.currPos?.z ?? s.mesh.position?.z ?? 0;
  return z >= ARENA_BAKE_MIN_Z_M && z <= ARENA_BAKE_MAX_Z_M;
};

const geoTris = (g) => (g ? Math.round((g.index ? g.index.count : g.attributes?.position?.count || 0) / 3) : 0);

/**
 * Builds instanced shadow batches, extra static caster meshes, and canonical scroll anchors for a sector.
 *
 * @param {number} level - Sector index (`1..3`).
 * @param {any} sceneryList - Scenery array/descriptor containing `shadowBatches`.
 * @param {Array<{ root: THREE.Object3D, sourceVisibility?: THREE.Object3D, phase2Only?: boolean, includeWhenScrolling?: boolean, scrollMinZ?: number }>} extraStaticMeshes - Non-batched static casters.
 * @param {Set<THREE.Material> | null} skipMaterials - Excluded materials set.
 * @param {THREE.ShaderMaterial} depthMat - Shared depth-only shadow caster material.
 * @returns {Record<string, any>} Built sector shadow record.
 */
export function buildSectorShadowRecord(level, sceneryList, extraStaticMeshes, skipMaterials, depthMat) {
  const batches = [];
  for (const src of sceneryList?.shadowBatches || []) {
    const geo = buildMergedShadowGeometry(src.templateGroup, { skipMaterials });
    if (!geo) continue;
    geo.computeBoundingBox();
    const maxCount = Math.max(1, (src.slots?.length || src.capacity || 1) * 2);
    const inst = new THREE.InstancedMesh(geo, depthMat, maxCount);
    Object.assign(inst, { count: 0, visible: false, frustumCulled: false, matrixAutoUpdate: false });
    inst.updateMatrixWorld(true);
    batches.push({
      inst,
      slots: src.slots || [],
      maxCount,
      triCount: geoTris(geo),
      localBox: geo.boundingBox.clone(),
      slotInstIdx: new Map(),
      slotBakeX: new Map(),
      slotBakeY: new Map(),
      slotBakeZ: new Map(),
    });
  }
  const extras = [];
  for (const e of extraStaticMeshes) {
    const geo = buildMergedShadowGeometry(e.root, { skipMaterials });
    if (!geo) continue;
    geo.computeBoundingBox();
    const mesh = Object.assign(new THREE.Mesh(geo, depthMat), { visible: false, frustumCulled: false });
    const ex = {
      mesh,
      root: e.root,
      sourceVisibility: e.sourceVisibility || e.root,
      phase2Only: Boolean(e.phase2Only),
      includeWhenScrolling: Boolean(e.includeWhenScrolling),
      scrollMinZ: e.scrollMinZ ?? -265,
      triCount: geoTris(geo),
      localBox: geo.boundingBox.clone(),
    };
    extras.push(ex);
  }
  const [anchorSlot, anchorSlotAlt] = pickPhaseAnchorPair(sceneryList);
  const canonicalAnchorZ = anchorSlot
    ? wrapCorridorZ(anchorSlot.currPos?.z ?? anchorSlot.mesh?.position?.z ?? 0)
    : 0;
  const canonicalAnchorAltZ = anchorSlotAlt
    ? wrapCorridorZ(anchorSlotAlt.currPos?.z ?? anchorSlotAlt.mesh?.position?.z ?? 0)
    : 0;
  return {
    level,
    sceneryList,
    anchorSlot,
    anchorSlotAlt,
    canonicalAnchorZ,
    canonicalAnchorAltZ,
    batches,
    extras,
  };
}

const pushArenaBox = (boxes, localBox, mat) => {
  const wb = localBox.clone().applyMatrix4(mat);
  if (wb.max.z >= -165 && wb.min.z <= 34) boxes.push(wb);
};

/**
 * Collects world-space bounding boxes (`Box3`) of active arena shadow casters within `[-165, 34]` m.
 *
 * @param {any} rec - Sector shadow record.
 * @param {number} py - Fallback plateau elevation in meters (`m`).
 * @returns {THREE.Box3[]} Active caster bounding boxes.
 */
export function collectArenaTightWorldBoxes(rec, py) {
  const boxes = [];
  for (const b of rec.batches) {
    if (!b.inst.visible || b.inst.count <= 0) continue;
    for (let k = 0; k < b.inst.count; k++) {
      b.inst.getMatrixAt(k, _tmpMat4);
      pushArenaBox(boxes, b.localBox, _tmpMat4);
    }
  }
  for (const ex of rec.extras) {
    if (ex.mesh.visible) pushArenaBox(boxes, ex.localBox, ex.mesh.matrixWorld);
  }
  if (boxes.length) {
    rec.lastArenaBoxes = boxes;
    return boxes;
  }
  return (
    rec.lastArenaBoxes || [
      new THREE.Box3(new THREE.Vector3(-44, py - 1, -145), new THREE.Vector3(44, py + 14, 24)),
    ]
  );
}

/**
 * Computes clamped world-space corridor shadow bounds (`m`) and map dimensions (`px`) for periodic baking.
 *
 * @param {any} rec - Sector shadow record.
 * @param {{ minFloorY?: number, maxFloorY?: number } | number} floorBoundsOrY - Active floor bounds or plateau elevation (`m`).
 * @param {{ width: number, height: number }} rt - Shadow render target dimensions (`px`).
 * @param {number} [level=1] - Sector index (`1..3`).
 * @returns {{ minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number, casterPadSun: number, receiverPadFar: number, mapWidth: number, mapHeight: number }} Tight corridor bounds.
 */
export function collectPeriodicTightBounds(rec, floorBoundsOrY, rt, level = 1) {
  const minFloorY =
    typeof floorBoundsOrY === 'object' && floorBoundsOrY !== null
      ? (floorBoundsOrY.minFloorY ?? 0)
      : Number(floorBoundsOrY) || 0;
  const maxFloorY =
    typeof floorBoundsOrY === 'object' && floorBoundsOrY !== null
      ? (floorBoundsOrY.maxFloorY ?? minFloorY)
      : minFloorY;
  let [minX, maxX, minY, maxY] = [-36, 36, minFloorY - 1, maxFloorY + 12];
  for (const b of rec.batches) {
    if (!b.inst.visible || b.inst.count <= 0) continue;
    for (let k = 0; k < b.inst.count; k++) {
      b.inst.getMatrixAt(k, _tmpMat4);
      const wb = b.localBox.clone().applyMatrix4(_tmpMat4);
      [minX, maxX] = [Math.min(minX, wb.min.x), Math.max(maxX, wb.max.x)];
      [minY, maxY] = [Math.min(minY, wb.min.y), Math.max(maxY, wb.max.y)];
    }
  }
  const isS3 = level === 3;
  const clampTop = isS3 ? Math.max(maxFloorY, CORRIDOR_BOUNDS.plateauY) : maxFloorY;
  return {
    minX: Math.max(-56, minX),
    maxX: Math.min(46, maxX),
    minY: isS3 ? Math.max(-2, Math.min(minY, minFloorY - 1)) : Math.max(minFloorY - 2, minY),
    maxY: Math.min(clampTop + 38, maxY),
    minZ: CORRIDOR_SHADOW_MIN_Z,
    maxZ: CORRIDOR_SHADOW_MAX_Z,
    casterPadSun: 4,
    receiverPadFar: 4,
    mapWidth: rt.width,
    mapHeight: rt.height,
  };
}

function composeSlotShadowMatrix(slot, periodic, alpha, out) {
  if (periodic && slot.prevPos && slot.currPos) slot.mesh.position.lerpVectors(slot.prevPos, slot.currPos, alpha);
  else if (periodic && slot.currPos) slot.mesh.position.copy(slot.currPos);
  slot.mesh.updateMatrix();
  out.copy(slot.mesh.matrix);
  if (slot.partMats?.[0]) out.multiply(slot.partMats[0]);
  return out;
}

/**
 * Populates instanced matrices (including periodic `-CORRIDOR_SHADOW_SPAN` ghost wraps) for a shadow batch.
 *
 * @param {any} batch - Sector shadow batch record.
 * @param {boolean} periodic - Whether periodic corridor wrapping is enabled.
 * @param {number} alpha - Fixed-step interpolation factor `[0..1]`.
 * @returns {number} Active instance count uploaded to `batch.inst`.
 */
export function populateBatchInstances(batch, periodic, alpha) {
  const { inst, slots, maxCount, slotInstIdx, slotBakeX, slotBakeY, slotBakeZ } = batch;
  slotInstIdx?.clear();
  slotBakeX?.clear();
  slotBakeY?.clear();
  slotBakeZ?.clear();
  let count = 0;
  for (const slot of slots) {
    if (!shouldBakeSlot(slot, periodic)) continue;
    composeSlotShadowMatrix(slot, periodic, alpha, _tmpMat4);
    if (count < maxCount) {
      slotInstIdx?.set(slot, count);
      slotBakeX?.set(slot, slot.mesh.position.x);
      slotBakeY?.set(slot, slot.mesh.position.y);
      slotBakeZ?.set(slot, slot.mesh.position.z);
      inst.setMatrixAt(count++, _tmpMat4);
    }
    if (periodic && slot.mesh.position.z > CORRIDOR_SHADOW_MAX_Z - GHOST_OVERHANG_Z && count < maxCount) {
      _ghostMat4.copy(_tmpMat4);
      _ghostMat4.elements[14] -= CORRIDOR_SHADOW_SPAN;
      inst.setMatrixAt(count++, _ghostMat4);
    }
  }
  if (!count) inst.setMatrixAt(0, _zeroMat4);
  inst.count = count;
  inst.visible = count > 0;
  if (count > 0) {
    inst.instanceMatrix.clearUpdateRanges?.();
    inst.instanceMatrix.addUpdateRange?.(0, count * 16);
    inst.instanceMatrix.needsUpdate = true;
  }
  return count;
}

/**
 * Quantizes Sector 3 lower-basin slot count into coarse buckets to throttle shadow re-bakes during descent.
 *
 * @param {number} level - Sector index (`1..3`).
 * @param {boolean} periodic - Whether corridor scrolling is active.
 * @param {any[]} sceneryList - Sector scenery slot list.
 * @returns {number} Coarse bucket ID (`0`, `1..N`, or `LOWER_BASIN_ALL_BUCKET`).
 */
export function resolveLowerBasinBucket(level, periodic, sceneryList, midFloorY = CORRIDOR_BOUNDS.plateauY * 0.5) {
  if (level !== 3 || !periodic || !Array.isArray(sceneryList)) return 0;
  let [lower, total] = [0, 0];
  for (const s of sceneryList) {
    if (!s || s.kind === 'waterfall' || s.approachCleared) continue;
    total++;
    if ((s.currPos?.y ?? 0) < midFloorY) lower++;
  }
  if (!lower) return 0;
  return lower >= total ? LOWER_BASIN_ALL_BUCKET : 1 + Math.floor((lower - 1) / LOWER_BASIN_BUCKET_SIZE);
}

/**
 * Quantizes cleared approach slot count into coarse buckets to avoid per-slot shadow re-bakes during boss approach.
 *
 * @param {any[]} sceneryList - Sector scenery slot list.
 * @param {boolean} periodic - Whether corridor scrolling is active.
 * @param {string} fsmState - Active FSM state name.
 * @param {boolean} approach - Whether boss approach mode is active.
 * @returns {number} Coarse cleared-slot bucket ID.
 */
export function resolveClearedBucket(sceneryList, periodic, fsmState, approach) {
  if (!periodic || (!approach && fsmState !== 'BOSS_APPROACH' && fsmState !== 'BOSS_REVEAL')) return 0;
  let c = 0;
  if (Array.isArray(sceneryList)) for (const s of sceneryList) if (s?.approachCleared) c++;
  return !c ? 0 : 1 + Math.floor((c - 1) / CLEARED_BUCKET_SIZE);
}

/**
 * Computes smooth spatial fade-in/out weight `[0..1]` for the Hero Focus shadow pass near corridor wrap boundaries and max range.
 *
 * @param {number} sz - Hero slot world Z in meters (`m`).
 * @param {number} dist - Distance from camera in meters (`m`).
 * @param {number} frustumWeight - Camera frustum cone weight `[0..1]`.
 * @returns {number} Spatial blend factor `[0..1]`.
 */
export function computeHeroSpatialFade(sz, dist, frustumWeight) {
  const farIn = _sstep(CORRIDOR_SHADOW_MIN_Z + 5, CORRIDOR_SHADOW_MIN_Z + 25, sz);
  const nearOut = 1 - _sstep(CORRIDOR_SHADOW_MAX_Z - 14, CORRIDOR_SHADOW_MAX_Z - 2, sz);
  const distOut = 1 - _sstep(HERO_MAX_DIST_M - 35, HERO_MAX_DIST_M, dist);
  return farIn * nearOut * distOut * frustumWeight;
}

function resolveBatchHeroRadius(batch) {
  if (batch.heroRadius) return batch.heroRadius;
  const g = batch.inst?.geometry;
  if (g && !g.boundingSphere) g.computeBoundingSphere();
  return (batch.heroRadius = Math.max(4, g?.boundingSphere?.radius || 10));
}

function readSlotAxis(slot, axis, alpha) {
  if (!slot) return 0;
  if (slot.prevPos && slot.currPos) return lerp(slot.prevPos[axis], slot.currPos[axis], alpha);
  return slot.currPos?.[axis] ?? slot.mesh?.position?.[axis] ?? 0;
}

function evalHeroSlotCandidate(slot, batch, camCtx, alpha, prevSlot, best) {
  if (!HERO_FOCUS_KINDS.has(slot?.kind) || !shouldBakeSlot(slot, true) || !batch.slotInstIdx.has(slot)) return;
  const sz = readSlotZ(slot, alpha);
  if (sz < CORRIDOR_SHADOW_MIN_Z + 5 || sz > CORRIDOR_SHADOW_MAX_Z - 2) return;
  const sx = readSlotAxis(slot, 'x', alpha);
  const sy = readSlotAxis(slot, 'y', alpha);
  const res = scoreHeroFocusCandidate({
    sx,
    sy,
    sz,
    radius: resolveBatchHeroRadius(batch),
    ...camCtx,
    isPrev: slot === prevSlot,
  });
  if (res && res.score > best.score)
    Object.assign(best, {
      heroSlot: slot,
      heroBatch: batch,
      currentX: sx,
      currentY: sy,
      currentZ: sz,
      dist: res.dist,
      frustumWeight: res.frustumWeight,
      score: res.score,
    });
}

/**
 * Selects the highest-scoring Hero Focus shadow target among visible `HERO_FOCUS_KINDS` slots in `rec`.
 *
 * @param {any} rec - Sector shadow record.
 * @param {THREE.PerspectiveCamera | null} camera - Active scene camera.
 * @param {number} alpha - Fixed-step interpolation alpha `[0..1]`.
 * @param {any} prevSlot - Previously focused slot (receives hysteresis boost).
 * @returns {{ heroSlot: any, heroBatch: any, currentX: number, currentY: number, currentZ: number, dist: number, frustumWeight: number, score: number } | null} Best candidate or `null`.
 */
export function pickHeroFocusTarget(rec, camera, alpha, prevSlot) {
  const camCtx = {
    camX: 0,
    camY: 12,
    camZ: 4,
    fx: 0,
    fy: 0,
    fz: -1,
    tanHalfH: Math.tan(Math.PI / 6) * (16 / 9),
  };
  if (camera?.position && camera.getWorldDirection) {
    camera.getWorldDirection(_camFwd);
    const fovRad = ((camera.fov || 60) * Math.PI) / 360;
    Object.assign(camCtx, {
      camX: camera.position.x,
      camY: camera.position.y,
      camZ: camera.position.z,
      fx: _camFwd.x,
      fy: _camFwd.y,
      fz: _camFwd.z,
      tanHalfH: Math.tan(fovRad) * (camera.aspect || 16 / 9),
    });
  }
  const best = {
    heroSlot: null,
    heroBatch: null,
    currentX: 0,
    currentY: 0,
    currentZ: 0,
    dist: Infinity,
    frustumWeight: 0,
    score: 0,
  };
  for (const b of rec.batches) {
    if (!b.slotInstIdx?.size) continue;
    for (const slot of b.slots) evalHeroSlotCandidate(slot, b, camCtx, alpha, prevSlot, best);
  }
  return best.heroSlot ? best : null;
}
