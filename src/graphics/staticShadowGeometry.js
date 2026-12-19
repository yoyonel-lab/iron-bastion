// @ts-check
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

const S3_PLATEAU_Y = CORRIDOR_BOUNDS.plateauY;
const S3_PLATEAU_MID_Y = S3_PLATEAU_Y * 0.5;
const LOWER_BASIN_BUCKET_SIZE = 6;
const LOWER_BASIN_ALL_BUCKET = 99;
const CLEARED_BUCKET_SIZE = 8;
const GHOST_OVERHANG_Z = 100;
const RIGHT_OUTER_SKIP_X = 48;
const HERO_HYSTERESIS_MUL = 1.15;
const HERO_SHADOW_MARGIN_M = 12;
const HERO_MAX_DIST_M = 200;

export const HERO_FOCUS_KINDS = new Set(['oilrig', 'bastion', 'bridge', 'carbet', 'junglearch']);

const _tmpVec = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const [_tmpMat4, _ghostMat4] = [new THREE.Matrix4(), new THREE.Matrix4()];
const _zeroMat4 = new THREE.Matrix4().makeScale(0, 0, 0);

const _sstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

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
  const r = Math.max(4, radius || 10);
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
  if (frustumWeight <= 0.005) return null;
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

export function buildCorridorLightBasis(shadowSunDir = SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowSunDir.value) {
  const zBack = shadowSunDir.clone().normalize();
  const vUp = new THREE.Vector3(-zBack.z * zBack.x, -zBack.z * zBack.y, 1 - zBack.z * zBack.z);
  if (vUp.lengthSq() < 1e-4) vUp.set(0, 1, 0);
  else vUp.normalize();
  return { uRight: new THREE.Vector3().crossVectors(vUp, zBack).normalize(), vUp, zBack };
}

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

export function buildMergedShadowGeometry(root, { skipMaterials = null } = {}) {
  if (!root) return null;
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const entries = [];
  let [vTot, iTot] = [0, 0];
  root.traverse((o) => {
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

export const readSlotZ = (s, a) =>
  !s ? 0 : s.prevPos && s.currPos ? lerp(s.prevPos.z, s.currPos.z, a) : (s.currPos?.z ?? s.mesh?.position?.z ?? 0);

export const isSafeAnchor = (s) => {
  if (!s?.currPos || s.approachCleared) return false;
  const z = s.currPos.z;
  const wrapped = s.wrappedThisTick || (s.prevPos && Math.abs(z - s.prevPos.z) > CORRIDOR_SHADOW_SPAN * 0.5);
  return z > CORRIDOR_SHADOW_MIN_Z + 12 && z < CORRIDOR_SHADOW_MAX_Z - 12 && !wrapped;
};

export const shouldBakeSlot = (s, per) => {
  if (!s?.mesh || s.approachCleared || s.kind === 'waterfall') return false;
  if (s.kind === 'junglebank' && (s.currPos?.x ?? 0) > RIGHT_OUTER_SKIP_X) return false;
  if (per) return true;
  if (!s.mesh.visible) return false;
  const z = s.currPos?.z ?? s.mesh.position?.z ?? 0;
  return z >= -185 && z <= 40;
};

const geoTris = (g) => (g ? Math.round((g.index ? g.index.count : g.attributes?.position?.count || 0) / 3) : 0);

export function buildSectorShadowRecord(level, sceneryList, extraStaticMeshes, skipMaterials, depthMat) {
  const batches = [];
  for (const src of sceneryList?.shadowBatches || []) {
    const geo = buildMergedShadowGeometry(src.templateGroup, { skipMaterials });
    if (!geo) continue;
    geo.computeBoundingBox();
    const maxCount = Math.max(1, (src.slots?.length || src.capacity || 1) * 2);
    const inst = new THREE.InstancedMesh(geo, depthMat, maxCount);
    Object.assign(inst, { count: 0, visible: false, frustumCulled: false });
    batches.push({
      inst,
      slots: src.slots || [],
      maxCount,
      triCount: geoTris(geo),
      localBox: geo.boundingBox.clone(),
      slotInstIdx: new Map(),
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

export function collectPeriodicTightBounds(rec, py, rt, level = 1) {
  let [minX, maxX, minY, maxY] = [-36, 36, py - 1, py + 12];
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
  return {
    minX: Math.max(-56, minX),
    maxX: Math.min(46, maxX),
    minY: isS3 ? Math.max(-2, minY) : Math.max(py - 2, minY),
    maxY: Math.min((isS3 ? Math.max(py, S3_PLATEAU_Y) : py) + 38, maxY),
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

export function populateBatchInstances(batch, periodic, alpha) {
  const { inst, slots, maxCount, slotInstIdx, slotBakeZ } = batch;
  slotInstIdx?.clear();
  slotBakeZ?.clear();
  let count = 0;
  for (const slot of slots) {
    if (!shouldBakeSlot(slot, periodic)) continue;
    composeSlotShadowMatrix(slot, periodic, alpha, _tmpMat4);
    if (count < maxCount) {
      slotInstIdx?.set(slot, count);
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

export function resolveLowerBasinBucket(level, periodic, sceneryList) {
  if (level !== 3 || !periodic || !Array.isArray(sceneryList)) return 0;
  let [lower, total] = [0, 0];
  for (const s of sceneryList) {
    if (!s || s.kind === 'waterfall' || s.approachCleared) continue;
    total++;
    if ((s.currPos?.y ?? 0) < S3_PLATEAU_MID_Y) lower++;
  }
  if (!lower) return 0;
  return lower >= total ? LOWER_BASIN_ALL_BUCKET : 1 + Math.floor((lower - 1) / LOWER_BASIN_BUCKET_SIZE);
}

export function resolveClearedBucket(sceneryList, periodic, fsmState, approach) {
  if (!periodic || (!approach && fsmState !== 'BOSS_APPROACH' && fsmState !== 'BOSS_REVEAL')) return 0;
  let c = 0;
  if (Array.isArray(sceneryList)) for (const s of sceneryList) if (s?.approachCleared) c++;
  return !c ? 0 : 1 + Math.floor((c - 1) / CLEARED_BUCKET_SIZE);
}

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

function evalHeroSlotCandidate(slot, batch, camCtx, alpha, prevSlot, best) {
  if (!HERO_FOCUS_KINDS.has(slot?.kind) || !shouldBakeSlot(slot, true) || !batch.slotInstIdx.has(slot)) return;
  const sz = readSlotZ(slot, alpha);
  if (sz < CORRIDOR_SHADOW_MIN_Z + 5 || sz > CORRIDOR_SHADOW_MAX_Z - 2) return;
  const sx = slot.currPos?.x ?? slot.mesh?.position?.x ?? 0;
  const sy = slot.currPos?.y ?? slot.mesh?.position?.y ?? 0;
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
      currentZ: sz,
      dist: res.dist,
      frustumWeight: res.frustumWeight,
      score: res.score,
    });
}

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
  const best = { heroSlot: null, heroBatch: null, currentZ: 0, dist: Infinity, frustumWeight: 0, score: 0 };
  for (const b of rec.batches) {
    if (!b.slotInstIdx?.size) continue;
    for (const slot of b.slots) evalHeroSlotCandidate(slot, b, camCtx, alpha, prevSlot, best);
  }
  return best.heroSlot ? best : null;
}
