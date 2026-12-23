// @ts-check
/**
 * Extracts world-space target triangles and a strict-opaque occluder BVH from sector scenery,
 * backdrops, and bosses for offline/CI visibility and dead-geometry auditing.
 *
 * @module graphics/visibilitySceneExtractor
 */

import * as THREE from 'three';
import { isOpaqueCasterMaterial } from '../core/shadowPolicy.js';
import { buildTriangleBvh, TRI_FLAG_SOLID } from '../core/triangleBvh.js';
import { CORRIDOR_MIN_Z, CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../core/worldSpecs.js';

const MIN_OPAQUE_OPACITY = 0.99;
const DEGENERATE_TRI_AREA2_EPS = 1e-8;
const DEFAULT_GHOST_MARGIN_M = 55;

const wrapCorridorZ = (z) =>
  ((((z - CORRIDOR_MIN_Z) % CORRIDOR_SPAN) + CORRIDOR_SPAN) % CORRIDOR_SPAN) + CORRIDOR_MIN_Z;

const [_va, _vb, _vc, _e1, _e2, _fn] = Array.from({ length: 6 }, () => /* @__PURE__ */ new THREE.Vector3());
const [_mSlot, _mWorld, _mShift, _mInst] = Array.from({ length: 4 }, () => /* @__PURE__ */ new THREE.Matrix4());
const _tmpPos = /* @__PURE__ */ new THREE.Vector3();

/**
 * Strict opaque occluder gate (Issue #202 §2.2): excludes alpha-test foliage, curtains, mist, and water.
 * Note: multi-material meshes are classified using `material[0]` (no mixed opaque+alphaTest meshes exist in S1-S3).
 *
 * @param {any} mesh - Candidate Three.js mesh object.
 * @param {any} [mat=null] - Optional pre-resolved primary material.
 * @returns {boolean} `true` if the mesh acts as a solid opaque occluder.
 */
export function isStrictOpaqueOccluderMaterial(mesh, mat = null) {
  if (!mesh?.isMesh || !mesh.geometry?.attributes?.position) return false;
  if (mesh.userData?.shadowCaster === false || mesh.userData?.isParallaxCurtain === true) return false;
  const m = mat ?? (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material);
  if (!m || m.userData?.shadowCaster === false || m.isMeshBasicMaterial || m.isShaderMaterial) return false;
  if ((m.alphaTest ?? 0) > 0 || m.transparent || (m.opacity !== undefined && m.opacity < MIN_OPAQUE_OPACITY))
    return false;
  return isOpaqueCasterMaterial({
    isMesh: true,
    geometry: mesh.geometry,
    userData: mesh.userData,
    material: m,
  });
}

function collectObjectParts(root, forceNonOccluder = false) {
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse((ch) => {
    if (!ch.isMesh || !ch.geometry?.attributes?.position) return;
    const m = Array.isArray(ch.material) ? ch.material[0] : ch.material;
    const isOccluder = !forceNonOccluder && isStrictOpaqueOccluderMaterial(ch, m);
    const doubleSided = m?.side === THREE.DoubleSide;
    if (ch.isInstancedMesh) {
      const n = Math.min(ch.count | 0, ch.instanceMatrix?.count ?? ch.count ?? 0);
      for (let i = 0; i < n; i++) {
        ch.getMatrixAt(i, _mInst);
        parts.push({
          geo: ch.geometry,
          localMat: ch.matrixWorld.clone().multiply(_mInst),
          isOccluder,
          doubleSided,
        });
      }
      return;
    }
    parts.push({ geo: ch.geometry, localMat: ch.matrixWorld.clone(), isOccluder, doubleSided });
  });
  return parts;
}

function collectOriginParts(mesh, forceNonOccluder = false) {
  const [p, q, s] = [mesh.position.clone(), mesh.quaternion.clone(), mesh.scale.clone()];
  try {
    mesh.position.set(0, 0, 0);
    mesh.quaternion.identity();
    mesh.scale.set(1, 1, 1);
    return collectObjectParts(mesh, forceNonOccluder);
  } finally {
    mesh.position.copy(p);
    mesh.quaternion.copy(q);
    mesh.scale.copy(s);
    mesh.updateMatrixWorld(true);
  }
}

function appendGeoTriangles(buf, geo, mat4, bounds) {
  const pos = geo.attributes?.position;
  if (!pos || pos.count < 3) return 0;
  const idx = geo.index;
  const triCount = Math.floor((idx ? idx.count : pos.count) / 3);
  const [o1, o2] = mat4.determinant() < 0 ? [2, 1] : [1, 2];
  let added = 0;
  for (let t = 0; t < triCount; t++) {
    const b = t * 3;
    const [i0, i1, i2] = [idx ? idx.getX(b) : b, idx ? idx.getX(b + o1) : b + o1, idx ? idx.getX(b + o2) : b + o2];
    _va.fromBufferAttribute(pos, i0).applyMatrix4(mat4);
    _vb.fromBufferAttribute(pos, i1).applyMatrix4(mat4);
    _vc.fromBufferAttribute(pos, i2).applyMatrix4(mat4);
    _fn.crossVectors(_e1.subVectors(_vb, _va), _e2.subVectors(_vc, _va));
    const area2 = _fn.length();
    if (area2 < DEGENERATE_TRI_AREA2_EPS) continue;
    _fn.multiplyScalar(1 / area2);
    buf.v0.push(_va.x, _va.y, _va.z);
    buf.v1.push(_vb.x, _vb.y, _vb.z);
    buf.v2.push(_vc.x, _vc.y, _vc.z);
    buf.norm.push(_fn.x, _fn.y, _fn.z);
    added++;
    if (bounds) {
      bounds[0] = Math.min(bounds[0], _va.x, _vb.x, _vc.x);
      bounds[1] = Math.min(bounds[1], _va.y, _vb.y, _vc.y);
      bounds[2] = Math.min(bounds[2], _va.z, _vb.z, _vc.z);
      bounds[3] = Math.max(bounds[3], _va.x, _vb.x, _vc.x);
      bounds[4] = Math.max(bounds[4], _va.y, _vb.y, _vc.y);
      bounds[5] = Math.max(bounds[5], _va.z, _vb.z, _vc.z);
    }
  }
  return added;
}

function resolveGhostShifts(zPos, includeGhostWraps, ghostMargin) {
  const shifts = [0];
  if (!includeGhostWraps) return shifts;
  if (zPos < CORRIDOR_MIN_Z + ghostMargin) shifts.push(CORRIDOR_SPAN);
  if (zPos > CORRIDOR_MAX_Z - ghostMargin) shifts.push(-CORRIDOR_SPAN);
  return shifts;
}

function pushExtractedEntity(ctx, desc, parts, worldMat, zForGhost) {
  const triStart = ctx.target.norm.length / 3;
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  let entityIsOccluder = false;
  let entityDoubleSided = false;
  const shifts = resolveGhostShifts(zForGhost, ctx.includeGhostWraps && !desc.noGhostWrap, ctx.ghostMargin);
  for (const part of parts) {
    if (part.isOccluder) entityIsOccluder = true;
    if (part.doubleSided) entityDoubleSided = true;
    _mWorld.multiplyMatrices(worldMat, part.localMat);
    appendGeoTriangles(ctx.target, part.geo, _mWorld, bounds);
    if (!part.isOccluder) continue;
    for (const dz of shifts) {
      _mShift.makeTranslation(0, 0, dz);
      _mWorld.multiplyMatrices(_mShift, worldMat).multiply(part.localMat);
      appendGeoTriangles(ctx.occ, part.geo, _mWorld, null);
    }
  }
  const triCount = ctx.target.norm.length / 3 - triStart;
  if (triCount <= 0) return;
  if (!entityIsOccluder) ctx.nonOccluderEntities++;
  const centroid = [0.5 * (bounds[0] + bounds[3]), 0.5 * (bounds[1] + bounds[4]), 0.5 * (bounds[2] + bounds[5])];
  ctx.entities.push({
    entityId: desc.entityId,
    slotIndex: desc.slotIndex,
    kind: desc.kind,
    level: ctx.level,
    regime: ctx.regime,
    tris: triCount,
    isOccluder: entityIsOccluder,
    doubleSided: entityDoubleSided,
    bounds,
    centroid,
    triStart,
    triCount,
  });
}

function resolveBatchSlotParts(batch, slot, instParts) {
  const m = slot.mesh;
  if (batch.mode === 'heroHorizon') return collectOriginParts(m);
  if (!slot.partMats) return instParts;
  return [
    ...instParts.map((p, i) => ({ ...p, localMat: slot.partMats[i] || p.localMat })),
    ...collectOriginParts(m),
  ];
}

function buildSlotWorldMatrix(srcPos, mesh, isCorridor, noWrap) {
  const zPos = isCorridor && !noWrap ? wrapCorridorZ(srcPos.z) : srcPos.z;
  _mSlot.compose(_tmpPos.set(srcPos.x, srcPos.y, zPos), mesh.quaternion, mesh.scale);
  return { mat4: _mSlot.clone(), zPos };
}

function extractSlotEntity(ctx, slot, slotIdx, parts, isCorridor) {
  if (!slot?.mesh || slot.approachCleared) return;
  if (ctx.visibleOnly && !slot.mesh.visible) return;
  const noWrap = slot.kind === 'waterfall';
  const srcPos = slot.currPos || slot.mesh.position;
  const { mat4, zPos } = buildSlotWorldMatrix(srcPos, slot.mesh, isCorridor, noWrap);
  pushExtractedEntity(
    ctx,
    {
      entityId: `S${ctx.level}:${ctx.regime}:${slot.kind}#${slotIdx}`,
      slotIndex: slotIdx,
      kind: slot.kind || 'scenery',
      noGhostWrap: noWrap,
    },
    parts,
    mat4,
    zPos
  );
}

function extractWorldObjectEntity(ctx, object3D, entityId, kind, forceNonOccluder, respectVisible) {
  if (!object3D || (respectVisible && !object3D.visible)) return;
  const mat4 = new THREE.Matrix4().compose(object3D.position, object3D.quaternion, object3D.scale);
  pushExtractedEntity(
    ctx,
    { entityId, slotIndex: -1, kind, noGhostWrap: true },
    collectOriginParts(object3D, forceNonOccluder),
    mat4,
    object3D.position.z
  );
}

function extractSceneryList(ctx, sceneryList, isCorridor) {
  const list = sceneryList || [];
  const slotToIndex = new Map();
  for (let i = 0; i < list.length; i++) slotToIndex.set(list[i], i);
  const visited = new Set();
  for (const batch of sceneryList?.shadowBatches || []) {
    const instParts = batch.mode === 'instanced' ? collectObjectParts(batch.templateGroup) : null;
    for (const slot of batch.slots || []) {
      visited.add(slot);
      extractSlotEntity(
        ctx,
        slot,
        slotToIndex.get(slot) ?? -1,
        resolveBatchSlotParts(batch, slot, instParts),
        isCorridor
      );
    }
  }
  for (let i = 0; i < list.length; i++) {
    const slot = list[i];
    if (!visited.has(slot)) {
      extractSlotEntity(ctx, slot, i, collectOriginParts(slot.mesh, slot.kind === 'waterfall'), isCorridor);
    }
  }
}

/**
 * Extracts target entity triangles and strict-opaque occluder BVH for visibility auditing.
 *
 * @param {any} sceneryList - Sector scenery slot list with optional `shadowBatches` and `bossBackdrop`.
 * @param {{
 *   level?: number,
 *   regime?: 'corridor' | 'boss' | string,
 *   floorY?: number,
 *   visibleOnly?: boolean,
 *   includeBackdrop?: boolean,
 *   includeBoss?: any,
 *   extraEntities?: Array<{ object3D: THREE.Object3D, entityId: string, kind?: string, isOccluder?: boolean }>,
 *   includeGhostWraps?: boolean,
 *   ghostMargin?: number,
 * }} [opts={}] - Extraction regime and wrap parameters (`m`).
 * @returns {{
 *   level: number,
 *   regime: string,
 *   floorY: number,
 *   targetTris: { v0: Float32Array, v1: Float32Array, v2: Float32Array, norm: Float32Array, count: number },
 *   occluderBvh: ReturnType<typeof buildTriangleBvh>,
 *   entities: Array<Record<string, any>>,
 *   stats: { entityCount: number, targetTriangles: number, occluderTriangles: number, nonOccluderEntities: number, bvhNodes: number, buildMs: number },
 * }} Extracted visibility scene and BVH.
 */
export function extractVisibilityScene(sceneryList, opts = {}) {
  const t0 = performance.now();
  const {
    level = 1,
    regime = 'corridor',
    floorY = 0,
    visibleOnly = false,
    includeBackdrop = true,
    includeBoss = null,
    extraEntities = [],
    includeGhostWraps = regime === 'corridor',
    ghostMargin = DEFAULT_GHOST_MARGIN_M,
  } = opts;
  const ctx = {
    level,
    regime,
    visibleOnly,
    includeGhostWraps,
    ghostMargin,
    target: { v0: [], v1: [], v2: [], norm: [] },
    occ: { v0: [], v1: [], v2: [], norm: [] },
    entities: [],
    nonOccluderEntities: 0,
  };
  extractSceneryList(ctx, sceneryList, regime === 'corridor');
  if (includeBackdrop) {
    extractWorldObjectEntity(
      ctx,
      sceneryList?.bossBackdrop,
      `S${level}:${regime}:bossBackdrop`,
      'bossBackdrop',
      false,
      visibleOnly
    );
  }
  extractWorldObjectEntity(
    ctx,
    includeBoss?.root || includeBoss,
    `S${level}:${regime}:boss_hull`,
    'boss_hull',
    true,
    visibleOnly
  );
  for (const ex of extraEntities) {
    if (ex?.object3D) {
      extractWorldObjectEntity(ctx, ex.object3D, ex.entityId, ex.kind || 'extra', !ex.isOccluder, false);
    }
  }

  const targetTris = {
    v0: new Float32Array(ctx.target.v0),
    v1: new Float32Array(ctx.target.v1),
    v2: new Float32Array(ctx.target.v2),
    norm: new Float32Array(ctx.target.norm),
    count: ctx.target.norm.length / 3,
  };
  const occCount = ctx.occ.norm.length / 3;
  const occluderTris = {
    v0: new Float32Array(ctx.occ.v0),
    v1: new Float32Array(ctx.occ.v1),
    v2: new Float32Array(ctx.occ.v2),
    norm: new Float32Array(ctx.occ.norm),
    flags: new Uint8Array(occCount).fill(TRI_FLAG_SOLID),
    count: occCount,
  };
  const occluderBvh = buildTriangleBvh(occluderTris);
  return {
    level,
    regime,
    floorY,
    targetTris,
    occluderBvh,
    entities: ctx.entities,
    stats: {
      entityCount: ctx.entities.length,
      targetTriangles: targetTris.count,
      occluderTriangles: occCount,
      nonOccluderEntities: ctx.nonOccluderEntities,
      bvhNodes: occluderBvh.nodeCount,
      buildMs: +(performance.now() - t0).toFixed(2),
    },
  };
}
