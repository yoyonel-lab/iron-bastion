// @ts-check
import { SUN_DIR, clamp } from './math.js';
import { anyHitBvh, raycastBvh } from './triangleBvh.js';
import { CHASE_CAMERA_SPEC, computeDesiredCameraPose, createCameraTargetOut } from './cameraSpecs.js';
import { createCorridorFrameOut, evaluateCorridorSpline } from './corridorSpline.js';
import { FSM_DURATIONS, GAME_STATE } from './gameFsm.js';

/**
 * Issue #202 geometric visibility classification tiers ordered from unused (`DEAD`) to primary hero (`HERO`).
 */
export const VIS_CLASS = Object.freeze({
  DEAD: 'DEAD',
  PHOTO_ONLY: 'PHOTO_ONLY',
  SECONDARY: 'SECONDARY',
  LOW_ROI: 'LOW_ROI',
  HERO: 'HERO',
});

const DEFAULT_CORRIDOR_OFFSETS = Object.freeze([16, 42, 78, 125, 180, 235]);
const DEFAULT_SUN_DIR = Object.freeze([SUN_DIR.x, SUN_DIR.y, SUN_DIR.z]);
/** Conservative sun-ray occluder distance (< CORRIDOR_SPAN; may slightly overestimate pvsShadow, never creates false DEAD). */
const SUN_CAST_MAX_DIST = 220;
const RAY_SURFACE_EPS = 0.06;
const RAY_TARGET_PAD = 0.14;
const DEG2RAD = Math.PI / 180;

/**
 * @typedef {Object} PvsCameraPose
 * @property {number[]} pos World-space camera origin `[x, y, z]`.
 * @property {number[]} fwd Unit forward vector `[x, y, z]`.
 * @property {number[]} right Unit right vector `[x, y, z]`.
 * @property {number[]} up Unit up vector `[x, y, z]`.
 * @property {number} tanHalfY Tangent of vertical half-FOV (`12 / focalMm` for 24 mm film gauge).
 * @property {number} tanHalfX Tangent of horizontal half-FOV (`tanHalfY * aspect`).
 * @property {number} aspect Viewport aspect ratio (`width / height`).
 * @property {number} near Near clip plane distance in world units.
 * @property {number} far Far clip plane distance in world units.
 */

/**
 * @typedef {Object} PvsSurfaceSamples
 * @property {number} count Number of generated surface points.
 * @property {Float32Array} pos Packed `[x, y, z]` world-space positions (`count * 3`).
 * @property {Float32Array} norm Packed `[nx, ny, nz]` triangle face normals (`count * 3`).
 * @property {number} totalArea Total mesh surface area in world units^2.
 */

/**
 * Deterministic Halton radical inverse in `(0, 1)` for 0-based `index >= 0`.
 * @param {number} index 0-based sample index.
 * @param {number} base Prime radical base (e.g. `2`, `3`, `5`, `7`, `11`).
 * @returns {number}
 */
export function halton(index, base) {
  let i = Math.max(0, index | 0) + 1;
  let f = 1;
  let r = 0;
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

function normalize3(x, y, z) {
  const len = Math.hypot(x, y, z);
  return len > 1e-12 ? [x / len, y / len, z / len] : [0, 0, -1];
}

function cross3(ax, ay, az, bx, by, bz) {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

/**
 * Builds an orthonormal camera pose matching Three.js 24mm film-gauge focal length (12mm vertical half-height).
 * @param {number} cx Camera X position.
 * @param {number} cy Camera Y position.
 * @param {number} cz Camera Z position.
 * @param {number} lx Look-at target X.
 * @param {number} ly Look-at target Y.
 * @param {number} lz Look-at target Z.
 * @param {number} focalMm Three.js 24mm-gauge focal length in mm.
 * @param {number} aspect Viewport aspect ratio.
 * @param {number} [near=0.3] Near clip plane distance.
 * @param {number} [far=620] Far clip plane distance.
 * @returns {PvsCameraPose}
 */
export function buildCameraPoseFromLookAt(cx, cy, cz, lx, ly, lz, focalMm, aspect, near = 0.3, far = 620) {
  const fwd = normalize3(lx - cx, ly - cy, lz - cz);
  const upRef = Math.abs(fwd[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0];
  const rawRight = cross3(fwd[0], fwd[1], fwd[2], upRef[0], upRef[1], upRef[2]);
  const right = normalize3(rawRight[0], rawRight[1], rawRight[2]);
  const up = cross3(right[0], right[1], right[2], fwd[0], fwd[1], fwd[2]);
  const tanHalfY = 12 / Math.max(1e-3, focalMm);
  return {
    pos: [cx, cy, cz],
    fwd,
    right,
    up,
    tanHalfY,
    tanHalfX: tanHalfY * aspect,
    aspect,
    near,
    far,
  };
}

function resolveBossPhaseSample(i, count, includeReveal) {
  if (!includeReveal || i < count * 0.5) return { fsmCurrent: GAME_STATE.BOSS_COMBAT, stateTime: 0 };
  const u = halton(i, 11);
  if (i < count * 0.75) {
    return {
      fsmCurrent: GAME_STATE.BOSS_APPROACH,
      stateTime: u * (FSM_DURATIONS[GAME_STATE.BOSS_APPROACH] || 3.0),
    };
  }
  return {
    fsmCurrent: GAME_STATE.BOSS_REVEAL,
    stateTime: u * (FSM_DURATIONS[GAME_STATE.BOSS_REVEAL] || 2.3),
  };
}

function buildCameraPoseWithUp(cx, cy, cz, lx, ly, lz, upVec, focalMm, aspect, near = 0.3, far = 620) {
  const fwd = normalize3(lx - cx, ly - cy, lz - cz);
  const rawRight = cross3(fwd[0], fwd[1], fwd[2], upVec[0], upVec[1], upVec[2]);
  const right = normalize3(rawRight[0], rawRight[1], rawRight[2]);
  const up = cross3(right[0], right[1], right[2], fwd[0], fwd[1], fwd[2]);
  const tanHalfY = 12 / Math.max(1e-3, focalMm);
  return { pos: [cx, cy, cz], fwd, right, up, tanHalfY, tanHalfX: tanHalfY * aspect, aspect, near, far };
}

function buildRailCameraVolumePoses({ corridorSpline, sSamples, activeBranch, count, maxAspect }) {
  const poses = [];
  const out = createCameraTargetOut();
  const fCam = createCorridorFrameOut();
  const fLook = createCorridorFrameOut();
  const totalLen = Math.max(1, corridorSpline.totalLength || 1);
  for (let i = 0; i < count; i++) {
    const s =
      Array.isArray(sSamples) && sSamples.length ? sSamples[i % sSamples.length] : halton(i, 11) * totalLen;
    evaluateCorridorSpline(corridorSpline, s, fCam, activeBranch || null);
    const u = -fCam.halfWidth + 2 * fCam.halfWidth * halton(i, 2);
    const v = fCam.minY + (fCam.maxY - fCam.minY) * halton(i, 3);
    const boostOffsetZ = -2.2 + 4.4 * halton(i, 5);
    const targetFocal = 16 + 9 * halton(i, 7);
    const state = { level: 4, plateauY: fCam.floorY, fsm: { current: GAME_STATE.CORRIDOR_PLAY, stateTime: 0 } };
    computeDesiredCameraPose({
      state,
      shipPos: { x: u, y: fCam.floorY + v, z: 0 },
      activeBoss: null,
      boostOffsetZ,
      targetFocal,
      out,
    });
    const camS = Math.max(0, s - out.camZ);
    const lookS = Math.min(totalLen, s - out.lookZ);
    evaluateCorridorSpline(corridorSpline, camS, fCam, activeBranch || null);
    evaluateCorridorSpline(corridorSpline, lookS, fLook, activeBranch || null);
    const camLocalV = out.camY - state.plateauY;
    const lookLocalV = out.lookY - state.plateauY;
    const cx = fCam.px + fCam.rx * out.camX + fCam.ux * camLocalV;
    const cy = fCam.py + fCam.ry * out.camX + fCam.uy * camLocalV;
    const cz = fCam.pz + fCam.rz * out.camX + fCam.uz * camLocalV;
    const lx = fLook.px + fLook.rx * out.lookX + fLook.ux * lookLocalV;
    const ly = fLook.py + fLook.ry * out.lookX + fLook.uy * lookLocalV;
    const lz = fLook.pz + fLook.rz * out.lookX + fLook.uz * lookLocalV;
    poses.push(buildCameraPoseWithUp(cx, cy, cz, lx, ly, lz, [fCam.ux, fCam.uy, fCam.uz], out.focal, maxAspect));
  }
  return poses;
}

/**
 * Samples playable camera volume poses across ST4D Ω_ship via Halton QMC.
 * Supports both `schemaVersion: 1` rectilinear corridors and `schemaVersion: 2` curved Bishop rails (`corridorSpline`).
 * @param {{ level?: number, regime?: 'corridor' | 'boss', floorY?: number, count?: number, aspects?: number[], includeReveal?: boolean, corridorSpline?: any, sSamples?: number[] | null, activeBranch?: any }} [opts] Volume sampling parameters.
 * @returns {PvsCameraPose[]}
 */
export function buildCameraVolumePoses({
  level = 1,
  regime = 'corridor',
  floorY = 0,
  count = 32,
  aspects = [16 / 9, 20 / 9],
  includeReveal = true,
  corridorSpline = null,
  sSamples = null,
  activeBranch = null,
} = {}) {
  const maxAspect = Math.max(...aspects);
  if (corridorSpline && regime === 'corridor') {
    return buildRailCameraVolumePoses({ corridorSpline, sSamples, activeBranch, count, maxAspect });
  }
  const poses = [];
  const out = createCameraTargetOut();
  for (let i = 0; i < count; i++) {
    const shipPos = {
      x: -26 + 52 * halton(i, 2),
      y: floorY + 2.2 + 18.3 * halton(i, 3),
      z: 0,
    };
    const boostOffsetZ = -2.2 + 4.4 * halton(i, 5);
    const targetFocal = 16 + 9 * halton(i, 7);
    const phase =
      regime === 'boss'
        ? resolveBossPhaseSample(i, count, includeReveal)
        : { fsmCurrent: GAME_STATE.CORRIDOR_PLAY, stateTime: 0 };
    const state = {
      level,
      plateauY: floorY,
      fsm: { current: phase.fsmCurrent, stateTime: phase.stateTime },
    };
    computeDesiredCameraPose({ state, shipPos, activeBoss: null, boostOffsetZ, targetFocal, out });
    poses.push(
      buildCameraPoseFromLookAt(
        out.camX,
        out.camY,
        out.camZ,
        out.lookX,
        out.lookY,
        out.lookZ,
        out.focal,
        maxAspect
      )
    );
  }
  return poses;
}

/**
 * Samples Photo Orbit hemisphere poses around `(0, floorY + 6.5, targetZ)`.
 * @param {{ floorY?: number, targetZ?: number, count?: number, maxDistance?: number, minDistance?: number }} [opts] Orbit sampling parameters.
 * @returns {PvsCameraPose[]}
 */
export function buildPhotoOrbitPoses({
  floorY = 0,
  targetZ = 0,
  count = 24,
  maxDistance = 95,
  minDistance = 12,
} = {}) {
  const poses = [];
  const ty = floorY + CHASE_CAMERA_SPEC.neutralY;
  for (let i = 0; i < count; i++) {
    const az = halton(i, 2) * Math.PI * 2;
    const el = (6 + 42 * halton(i, 3)) * DEG2RAD;
    const r = minDistance + (maxDistance - minDistance) * halton(i, 5);
    const cosEl = Math.cos(el);
    const cx = r * cosEl * Math.sin(az);
    const cy = Math.max(floorY + 2.0, ty + r * Math.sin(el));
    const cz = targetZ + r * cosEl * Math.cos(az);
    poses.push(buildCameraPoseFromLookAt(cx, cy, cz, 0, ty, targetZ, CHASE_CAMERA_SPEC.focalCruise, 20 / 9));
  }
  return poses;
}

/**
 * Adaptive surface sample budget scaled cleanly from triangle count (`round(64 + sqrt(triCount) * 4)` clamped to `[minN, maxN]`).
 * @param {number} triCount Entity triangle count.
 * @param {number} [minN=64] Minimum sample count.
 * @param {number} [maxN=256] Maximum sample count.
 * @returns {number}
 */
export function chooseSampleCount(triCount, minN = 64, maxN = 256) {
  return clamp(Math.round(64 + Math.sqrt(Math.max(0, triCount)) * 4), minN, maxN);
}

function buildTriangleAreaCdf(tris, triStart, triCount) {
  const cdf = new Float64Array(triCount);
  const { v0, v1, v2 } = tris;
  let totalArea = 0;
  for (let i = 0; i < triCount; i++) {
    const o = (triStart + i) * 3;
    const [ax, ay, az] = [v0[o], v0[o + 1], v0[o + 2]];
    const [e1x, e1y, e1z] = [v1[o] - ax, v1[o + 1] - ay, v1[o + 2] - az];
    const [e2x, e2y, e2z] = [v2[o] - ax, v2[o + 1] - ay, v2[o + 2] - az];
    const [cx, cy, cz] = cross3(e1x, e1y, e1z, e2x, e2y, e2z);
    totalArea += 0.5 * Math.hypot(cx, cy, cz);
    cdf[i] = totalArea;
  }
  return { cdf, totalArea };
}

function findCdfTriangle(cdf, target) {
  let lo = 0;
  let hi = cdf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Deterministically samples an entity's surface triangles weighted by area via Halton QMC.
 * @param {{ v0: Float32Array, v1: Float32Array, v2: Float32Array, norm: Float32Array } | null | undefined} tris Packed scene triangle buffers.
 * @param {number} triStart Starting triangle index for the entity.
 * @param {number} triCount Number of triangles belonging to the entity.
 * @param {number} [sampleCount=96] Target surface sample budget.
 * @returns {PvsSurfaceSamples}
 */
export function sampleEntitySurface(tris, triStart, triCount, sampleCount = 96) {
  if (!tris || triCount <= 0 || sampleCount <= 0) {
    return { count: 0, pos: new Float32Array(0), norm: new Float32Array(0), totalArea: 0 };
  }
  const { cdf, totalArea } = buildTriangleAreaCdf(tris, triStart, triCount);
  if (totalArea <= 1e-10) {
    return { count: 0, pos: new Float32Array(0), norm: new Float32Array(0), totalArea: 0 };
  }
  const pos = new Float32Array(sampleCount * 3);
  const norm = new Float32Array(sampleCount * 3);
  const { v0, v1, v2, norm: triNorm } = tris;
  for (let s = 0; s < sampleCount; s++) {
    const ti = triStart + findCdfTriangle(cdf, halton(s, 2) * totalArea);
    let u1 = halton(s, 3);
    let u2 = halton(s, 5);
    if (u1 + u2 > 1) {
      u1 = 1 - u1;
      u2 = 1 - u2;
    }
    const u0 = 1 - u1 - u2;
    const o = ti * 3;
    const so = s * 3;
    pos[so] = v0[o] * u0 + v1[o] * u1 + v2[o] * u2;
    pos[so + 1] = v0[o + 1] * u0 + v1[o + 1] * u1 + v2[o + 1] * u2;
    pos[so + 2] = v0[o + 2] * u0 + v1[o + 2] * u1 + v2[o + 2] * u2;
    norm[so] = triNorm[o];
    norm[so + 1] = triNorm[o + 1];
    norm[so + 2] = triNorm[o + 2];
  }
  return { count: sampleCount, pos, norm, totalArea };
}

/**
 * Projects a 3D world point into camera space and normalized frustum coordinates (`ndcX`, `ndcY` in `[-1, 1]`).
 * @param {number} px World X.
 * @param {number} py World Y.
 * @param {number} pz World Z.
 * @param {PvsCameraPose} cam Camera pose.
 * @returns {{ inFrustum: boolean, zCam: number, ndcX: number, ndcY: number, dist: number }}
 */
export function projectToCamera(px, py, pz, cam) {
  const dx = px - cam.pos[0];
  const dy = py - cam.pos[1];
  const dz = pz - cam.pos[2];
  const zCam = dx * cam.fwd[0] + dy * cam.fwd[1] + dz * cam.fwd[2];
  const dist = Math.hypot(dx, dy, dz);
  if (zCam <= 1e-6) return { inFrustum: false, zCam, ndcX: 0, ndcY: 0, dist };
  const xCam = dx * cam.right[0] + dy * cam.right[1] + dz * cam.right[2];
  const yCam = dx * cam.up[0] + dy * cam.up[1] + dz * cam.up[2];
  const ndcX = xCam / (zCam * cam.tanHalfX);
  const ndcY = yCam / (zCam * cam.tanHalfY);
  const inFrustum = zCam >= cam.near && zCam <= cam.far && Math.abs(ndcX) <= 1 && Math.abs(ndcY) <= 1;
  return { inFrustum, zCam, ndcX, ndcY, dist };
}

/**
 * Zero-allocation frustum inclusion check against a camera pose.
 * @param {number} px World X.
 * @param {number} py World Y.
 * @param {number} pz World Z.
 * @param {PvsCameraPose} cam Camera pose.
 * @returns {boolean}
 */
export function isPointInCameraFrustum(px, py, pz, cam) {
  const dx = px - cam.pos[0];
  const dy = py - cam.pos[1];
  const dz = pz - cam.pos[2];
  const zCam = dx * cam.fwd[0] + dy * cam.fwd[1] + dz * cam.fwd[2];
  if (zCam < cam.near || zCam > cam.far) return false;
  const xCam = dx * cam.right[0] + dy * cam.right[1] + dz * cam.right[2];
  if (Math.abs(xCam) > zCam * cam.tanHalfX) return false;
  const yCam = dx * cam.up[0] + dy * cam.up[1] + dz * cam.up[2];
  return Math.abs(yCam) <= zCam * cam.tanHalfY;
}

function isRayUnoccludedToPose(px, py, pz, nx, ny, nz, cam, bvh, doubleSided) {
  const dx = cam.pos[0] - px;
  const dy = cam.pos[1] - py;
  const dz = cam.pos[2] - pz;
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq <= 0.04) return true;
  const dist = Math.sqrt(distSq);
  const invD = 1 / dist;
  const rx = dx * invD;
  const ry = dy * invD;
  const rz = dz * invD;
  const ndot = nx * rx + ny * ry + nz * rz;
  const facing = doubleSided ? Math.abs(ndot) > 0.01 : ndot > 0;
  if (!facing) return null;
  const eps = ndot >= 0 ? RAY_SURFACE_EPS : -RAY_SURFACE_EPS;
  return !anyHitBvh(bvh, px + nx * eps, py + ny * eps, pz + nz * eps, rx, ry, rz, dist - RAY_TARGET_PAD, true);
}

function isAabbPossiblyInFrustum(b, cam) {
  const cx = 0.5 * (b[0] + b[3]);
  const cy = 0.5 * (b[1] + b[4]);
  const cz = 0.5 * (b[2] + b[5]);
  const ex = 0.5 * (b[3] - b[0]);
  const ey = 0.5 * (b[4] - b[1]);
  const ez = 0.5 * (b[5] - b[2]);
  const r = Math.hypot(ex, ey, ez);
  const dx = cx - cam.pos[0];
  const dy = cy - cam.pos[1];
  const dz = cz - cam.pos[2];
  const zCam = dx * cam.fwd[0] + dy * cam.fwd[1] + dz * cam.fwd[2];
  if (zCam + r < cam.near || zCam - r > cam.far) return false;
  const xCam = dx * cam.right[0] + dy * cam.right[1] + dz * cam.right[2];
  const maxX = Math.max(0, zCam + r) * cam.tanHalfX + r;
  if (Math.abs(xCam) > maxX) return false;
  const yCam = dx * cam.up[0] + dy * cam.up[1] + dz * cam.up[2];
  const maxY = Math.max(0, zCam + r) * cam.tanHalfY + r;
  return Math.abs(yCam) <= maxY;
}

function evalSampleAgainstPoses(pos, norm, o, poses, bvh, doubleSided, counts) {
  const px = pos[o];
  const py = pos[o + 1];
  const pz = pos[o + 2];
  const nx = norm[o];
  const ny = norm[o + 1];
  const nz = norm[o + 2];
  for (let c = 0; c < poses.length; c++) {
    const cam = poses[c];
    if (!isPointInCameraFrustum(px, py, pz, cam)) continue;
    const vis = isRayUnoccludedToPose(px, py, pz, nx, ny, nz, cam, bvh, doubleSided);
    if (vis === null) continue;
    counts.tested++;
    if (vis) counts.unblocked++;
  }
}

function evalCamSetVisibility(samples, poses, bvh, doubleSided, bounds = null) {
  const n = samples.count;
  if (!n || !poses.length) return 0;
  const activePoses = bounds ? poses.filter((cam) => isAabbPossiblyInFrustum(bounds, cam)) : poses;
  if (!activePoses.length) return 0;
  const counts = { tested: 0, unblocked: 0 };
  for (let s = 0; s < n; s++) {
    evalSampleAgainstPoses(samples.pos, samples.norm, s * 3, activePoses, bvh, doubleSided, counts);
  }
  return counts.tested > 0 ? counts.unblocked / counts.tested : 0;
}

function buildShiftedCorridorPoses(poses, targetZ, offsets) {
  if (!poses.length) return [];
  const stride = Math.max(1, Math.floor(poses.length / 4));
  const out = [];
  for (const dz of offsets) {
    for (let i = 0; i < poses.length; i += stride) {
      const p = poses[i];
      out.push({ ...p, pos: [p.pos[0], p.pos[1], targetZ + dz] });
    }
  }
  return out;
}

function isPointSeenByAnyPose(px, py, pz, poses, bvh) {
  for (let c = 0; c < poses.length; c++) {
    const cam = poses[c];
    if (!isPointInCameraFrustum(px, py, pz, cam)) continue;
    const dx = cam.pos[0] - px;
    const dy = cam.pos[1] - py;
    const dz = cam.pos[2] - pz;
    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq <= 0.04) return true;
    const dist = Math.sqrt(distSq);
    const invD = 1 / dist;
    if (!anyHitBvh(bvh, px, py, pz, dx * invD, dy * invD, dz * invD, dist - RAY_TARGET_PAD, true)) return true;
  }
  return false;
}

const _shadowLanding = new Float64Array(3);

function traceShadowLanding(px, py, pz, sunDir, floorY, bvh) {
  const tFloor = (py - floorY) / Math.max(1e-4, sunDir[1]);
  const sx = -sunDir[0];
  const sy = -sunDir[1];
  const sz = -sunDir[2];
  let ox = px;
  let oy = py;
  let oz = pz;
  let rem = tFloor;
  for (let hop = 0; hop < 3 && rem > 0.15; hop++) {
    const hit = raycastBvh(bvh, ox, oy, oz, sx, sy, sz, rem, true);
    if (!hit) break;
    if (!hit.backface) {
      _shadowLanding[0] = ox + sx * hit.t + hit.nx * RAY_SURFACE_EPS;
      _shadowLanding[1] = oy + sy * hit.t + hit.ny * RAY_SURFACE_EPS;
      _shadowLanding[2] = oz + sz * hit.t + hit.nz * RAY_SURFACE_EPS;
      return _shadowLanding;
    }
    const step = hit.t + 0.02;
    ox += sx * step;
    oy += sy * step;
    oz += sz * step;
    rem -= step;
  }
  _shadowLanding[0] = px + sx * tFloor;
  _shadowLanding[1] = floorY + RAY_SURFACE_EPS;
  _shadowLanding[2] = pz + sz * tFloor;
  return _shadowLanding;
}

function evalShadowChannel(samples, poses, sunDir, floorY, bvh, doubleSided) {
  const n = samples.count;
  if (!n || !poses.length || sunDir[1] <= 1e-4) return 0;
  const pos = samples.pos;
  const norm = samples.norm;
  const sdx = sunDir[0];
  const sdy = sunDir[1];
  const sdz = sunDir[2];
  let visible = 0;
  for (let s = 0; s < n; s++) {
    const o = s * 3;
    const py = pos[o + 1];
    if (py <= floorY + 0.05) continue;
    const nx = norm[o];
    const ny = norm[o + 1];
    const nz = norm[o + 2];
    const ndot = nx * sdx + ny * sdy + nz * sdz;
    const sunFacing = doubleSided ? Math.abs(ndot) > 0.01 : ndot > 0;
    if (!sunFacing) continue;
    const px = pos[o];
    const pz = pos[o + 2];
    const eps = ndot >= 0 ? RAY_SURFACE_EPS : -RAY_SURFACE_EPS;
    if (anyHitBvh(bvh, px + nx * eps, py + ny * eps, pz + nz * eps, sdx, sdy, sdz, SUN_CAST_MAX_DIST, true))
      continue;
    const landing = traceShadowLanding(px, py, pz, sunDir, floorY, bvh);
    if (isPointSeenByAnyPose(landing[0], landing[1], landing[2], poses, bvh)) visible++;
  }
  return visible / n;
}

function isReflectionPairValid(px, py, pz, nx, ny, nz, cam, floorY, bvh, doubleSided) {
  const my = 2 * floorY - cam.pos[1];
  const denom = py - my;
  if (denom <= 1e-4) return false;
  const u = (py - floorY) / denom;
  if (u <= 0 || u >= 1) return false;
  const rx = px + u * (cam.pos[0] - px);
  const ry = floorY + 0.04;
  const rz = pz + u * (cam.pos[2] - pz);
  if (!isPointInCameraFrustum(rx, ry, rz, cam)) return false;
  const rcx = cam.pos[0] - rx;
  const rcy = cam.pos[1] - ry;
  const rcz = cam.pos[2] - rz;
  const distRCSq = rcx * rcx + rcy * rcy + rcz * rcz;
  if (distRCSq > 0.04) {
    const distRC = Math.sqrt(distRCSq);
    if (anyHitBvh(bvh, rx, ry, rz, rcx / distRC, rcy / distRC, rcz / distRC, distRC - RAY_TARGET_PAD, true))
      return false;
  }
  const prx = rx - px;
  const pry = ry - py;
  const prz = rz - pz;
  const distPRSq = prx * prx + pry * pry + prz * prz;
  if (distPRSq <= 0.04) return true;
  const distPR = Math.sqrt(distPRSq);
  const invPR = 1 / distPR;
  const dx = prx * invPR;
  const dy = pry * invPR;
  const dz = prz * invPR;
  const ndot = nx * dx + ny * dy + nz * dz;
  if (!(doubleSided ? Math.abs(ndot) > 0.01 : ndot > 0)) return false;
  const eps = ndot >= 0 ? RAY_SURFACE_EPS : -RAY_SURFACE_EPS;
  return !anyHitBvh(bvh, px + nx * eps, py + ny * eps, pz + nz * eps, dx, dy, dz, distPR - RAY_TARGET_PAD, true);
}

function evalReflChannel(samples, poses, floorY, bvh, doubleSided) {
  const n = samples.count;
  const pLen = poses.length;
  if (!n || !pLen) return 0;
  const pos = samples.pos;
  const norm = samples.norm;
  let visible = 0;
  for (let s = 0; s < n; s++) {
    const o = s * 3;
    const py = pos[o + 1];
    if (py <= floorY + 0.05) continue;
    const px = pos[o];
    const pz = pos[o + 2];
    const nx = norm[o];
    const ny = norm[o + 1];
    const nz = norm[o + 2];
    for (let c = 0; c < pLen; c++) {
      if (isReflectionPairValid(px, py, pz, nx, ny, nz, poses[c], floorY, bvh, doubleSided)) {
        visible++;
        break;
      }
    }
  }
  return visible / n;
}

/**
 * Issue #202 geometric waste score: triangles not justified by primary, shadow, or reflection visibility
 * (`tris * (1 - max(pvsPrimary, 0.5 * pvsShadow, 0.5 * pvsRefl))`).
 * @param {number} tris Triangle count of the entity.
 * @param {number} pvsPrimary Primary camera visibility ratio in `[0, 1]`.
 * @param {number} pvsShadow Sun-cast shadow visibility ratio in `[0, 1]`.
 * @param {number} pvsRefl Planar floor reflection visibility ratio in `[0, 1]`.
 * @returns {number}
 */
export function computeWasteScore(tris, pvsPrimary, pvsShadow, pvsRefl) {
  return tris * (1 - Math.max(pvsPrimary, 0.5 * pvsShadow, 0.5 * pvsRefl));
}

/**
 * Issue #202 §4 visibility classification across primary, shadow, reflection, and photo channels.
 * @param {{ pvsPrimary: number, pvsShadow: number, pvsRefl: number, pvsPhoto?: number, tris?: number, meanScreenPct?: number | null }} metrics Visibility ratios & triangle count.
 * @returns {string} One of {@link VIS_CLASS}.
 */
export function classifyEntity({ pvsPrimary, pvsShadow, pvsRefl, pvsPhoto = 0, tris = 0, meanScreenPct = null }) {
  if (pvsPrimary <= 0 && pvsShadow <= 0 && pvsRefl <= 0) {
    return pvsPhoto > 0 ? VIS_CLASS.PHOTO_ONLY : VIS_CLASS.DEAD;
  }
  if (pvsPrimary <= 0) return VIS_CLASS.SECONDARY;
  const isLowRoi = meanScreenPct !== null ? meanScreenPct < 0.3 && tris > 2000 : pvsPrimary < 0.03 && tris > 2000;
  return isLowRoi ? VIS_CLASS.LOW_ROI : VIS_CLASS.HERO;
}

/**
 * Evaluates analytical BVH PVS visibility for a single extracted entity across primary, shadow, reflection, and photo channels.
 * @param {{ triStart: number, triCount: number, tris: number, centroid: number[], bounds?: number[], doubleSided?: boolean }} entity Extracted entity descriptor.
 * @param {{ v0: Float32Array, v1: Float32Array, v2: Float32Array, norm: Float32Array }} entityTris Packed triangle buffers.
 * @param {any} occluderBvh Built scene triangle BVH used for occlusion raycasts.
 * @param {{ camPoses?: PvsCameraPose[], photoPoses?: PvsCameraPose[], floorY?: number, sunDir?: readonly number[], regime?: 'corridor' | 'boss', corridorScrollOffsets?: readonly number[] | null, enableReflection?: boolean, sampleCount?: number | null, alwaysEvalPhoto?: boolean }} [opts] Evaluation parameters.
 * @returns {{ pvsPrimary: number, pvsShadow: number, pvsRefl: number, pvsPhoto: number, wasteScore: number, classification: string, sampleCount: number }}
 */
export function evaluateEntityPvs(entity, entityTris, occluderBvh, opts = {}) {
  const {
    camPoses = [],
    photoPoses = [],
    floorY = 0,
    sunDir = DEFAULT_SUN_DIR,
    regime = 'boss',
    corridorScrollOffsets = null,
    enableReflection = true,
    sampleCount = null,
  } = opts;
  const nSamples = sampleCount ?? chooseSampleCount(entity.triCount);
  const samples = sampleEntitySurface(entityTris, entity.triStart, entity.triCount, nSamples);
  const isCorridor = regime === 'corridor';
  const offsets = corridorScrollOffsets || DEFAULT_CORRIDOR_OFFSETS;
  const evalPoses = isCorridor ? buildShiftedCorridorPoses(camPoses, entity.centroid[2], offsets) : camPoses;
  const evalPhotoPoses =
    isCorridor && photoPoses.length
      ? photoPoses.map((p) => ({ ...p, pos: [p.pos[0], p.pos[1], p.pos[2] + entity.centroid[2]] }))
      : photoPoses;
  const ds = Boolean(entity.doubleSided);
  const pvsPrimary = evalCamSetVisibility(samples, evalPoses, occluderBvh, ds, entity.bounds);
  const pvsShadow = evalShadowChannel(samples, evalPoses, sunDir, floorY, occluderBvh, ds);
  const pvsRefl = enableReflection ? evalReflChannel(samples, evalPoses, floorY, occluderBvh, ds) : 0;
  const needPhoto = opts.alwaysEvalPhoto || (pvsPrimary <= 0 && pvsShadow <= 0 && pvsRefl <= 0);
  const pvsPhoto = needPhoto ? evalCamSetVisibility(samples, evalPhotoPoses, occluderBvh, ds, entity.bounds) : 0;
  const wasteScore = computeWasteScore(entity.tris, pvsPrimary, pvsShadow, pvsRefl);
  const classification = classifyEntity({
    pvsPrimary,
    pvsShadow,
    pvsRefl,
    pvsPhoto,
    tris: entity.tris,
  });
  return {
    pvsPrimary,
    pvsShadow,
    pvsRefl,
    pvsPhoto,
    wasteScore,
    classification,
    sampleCount: samples.count,
  };
}

/**
 * Evaluates analytical BVH PVS visibility across all entities of an extracted scene, sorted descending by `wasteScore`.
 * @param {{ level?: number, regime?: 'corridor' | 'boss', floorY?: number, entities: any[], targetTris: any, occluderBvh: any }} extractedScene Extracted scene geometry and BVH.
 * @param {Record<string, any>} [opts] Optional camera/sun/evaluation overrides.
 * @returns {{ level: number, regime: string, summary: { totalEntities: number, totalTris: number, deadEntities: number, deadTris: number, byClass: Record<string, number> }, entities: any[], evalMs: number }}
 */
export function evaluateScenePvs(extractedScene, opts = {}) {
  const t0 = performance.now();
  const level = opts.level ?? extractedScene.level ?? 1;
  const regime = opts.regime ?? extractedScene.regime ?? 'boss';
  const floorY = opts.floorY ?? extractedScene.floorY ?? 0;
  const camPoses = opts.camPoses || buildCameraVolumePoses({ level, regime, floorY });
  const photoPoses = opts.photoPoses || buildPhotoOrbitPoses({ floorY });
  const evalOpts = { ...opts, level, regime, floorY, camPoses, photoPoses };
  const summary = {
    totalEntities: extractedScene.entities.length,
    totalTris: 0,
    deadEntities: 0,
    deadTris: 0,
    byClass: Object.fromEntries(Object.values(VIS_CLASS).map((k) => [k, 0])),
  };
  const entities = extractedScene.entities.map((ent) => {
    const res = evaluateEntityPvs(ent, extractedScene.targetTris, extractedScene.occluderBvh, evalOpts);
    summary.totalTris += ent.tris;
    summary.byClass[res.classification]++;
    if (res.classification === VIS_CLASS.DEAD) {
      summary.deadEntities++;
      summary.deadTris += ent.tris;
    }
    return { ...ent, ...res };
  });
  entities.sort((a, b) => b.wasteScore - a.wasteScore);
  return {
    level,
    regime,
    summary,
    entities,
    evalMs: +(performance.now() - t0).toFixed(2),
  };
}
