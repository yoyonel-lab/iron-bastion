// @ts-check
/**
 * Lazy diegetic 3D in-flight fork beacons for `schemaVersion: 2` reconvergent `branch_split` gates.
 * Strictly dynamic-imported (`0 B` in static boot graph), zero-GC per frame, and `<= 7` meshes total.
 * Projects split-gate frames, a `u = 0` divider pylon, and lead-in approach chevrons in live Bishop
 * `(s, u, v)` camera-frame space via `projectRailLocalToCameraFrame`.
 *
 * @module graphics/v2ForkBeacons
 */
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import {
  createCorridorFrameOut,
  evaluateCorridorSpline,
  projectRailLocalToCameraFrame,
  resolveBranchGate,
} from '../core/corridorSpline.js';

const HEX_REWARD = 0xffb020;
const HEX_FAST = 0x3be8a8;
const HEX_NEUTRAL = 0x38d6ff;
const HEX_DIVIDER = 0xeaf4ff;

const LEAD_STATION_COUNT = 3;
const LEAD_MAX_BACK_M = 240;
const LEAD_STOP_BEFORE_GATE_M = 35;
const LEAD_PASS_CULL_M = 6;
const DEFAULT_LEAD_S = 315;
const FADE_IN_FRAC = 0.14;

const OPACITY_AIMED_GATE = 0.92;
const OPACITY_DIM_GATE = 0.34;
const OPACITY_AIMED_LEAD = 0.74;
const OPACITY_DIM_LEAD = 0.26;
const OPACITY_AIMED_WASH = 0.13;
const OPACITY_DIM_WASH = 0.035;
const OPACITY_DIVIDER = 0.78;
const SCALE_AIMED = 1.04;
const SCALE_DIM = 0.96;

// Module-level zero-GC scratch buffers.
const _lanePair = { left: null, right: null };
const _playerFrame = /* @__PURE__ */ createCorridorFrameOut();
const _evalFrame = /* @__PURE__ */ createCorridorFrameOut();
const _projScratch = /* @__PURE__ */ createCorridorFrameOut();
const _pCenter = /* @__PURE__ */ new THREE.Vector3();
const _pRight = /* @__PURE__ */ new THREE.Vector3();
const _pUp = /* @__PURE__ */ new THREE.Vector3();
const _xAxis = /* @__PURE__ */ new THREE.Vector3();
const _yAxis = /* @__PURE__ */ new THREE.Vector3();
const _zAxis = /* @__PURE__ */ new THREE.Vector3();
const _basisMat = /* @__PURE__ */ new THREE.Matrix4();
const _instMat = /* @__PURE__ */ new THREE.Matrix4();
const _instQuat = /* @__PURE__ */ new THREE.Quaternion();
const _instScale = /* @__PURE__ */ new THREE.Vector3();
const _zeroMat = /* @__PURE__ */ new THREE.Matrix4().makeScale(0, 0, 0);

function pushQuad(out, ax, ay, bx, by, cx, cy, dx, dy, z = 0) {
  out.push(ax, ay, z, bx, by, z, cx, cy, z, ax, ay, z, cx, cy, z, dx, dy, z);
}

function buildBufferGeo(verts) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeBoundingSphere();
  return geo;
}

function createGateFrameGeometry() {
  const v = [];
  const tx = 0.055;
  const ty = 0.075;
  // Outer holographic lane frame in normalized [-1, 1] x [-1, 1] space
  pushQuad(v, -1, 1 - ty, 1, 1 - ty, 1, 1, -1, 1);
  pushQuad(v, -1, -1, 1, -1, 1, -1 + ty, -1, -1 + ty);
  pushQuad(v, -1, -1, -1 + tx, -1, -1 + tx, 1, -1, 1);
  pushQuad(v, 1 - tx, -1, 1, -1, 1, 1, 1 - tx, 1);
  // Inner directional chevron pointing up-forward inside the gate
  pushQuad(v, -0.44, -0.14, -0.34, -0.22, 0, 0.24, 0, 0.38);
  pushQuad(v, 0, 0.24, 0.34, -0.22, 0.44, -0.14, 0, 0.38);
  return buildBufferGeo(v);
}

function createLeadChevronGeometry() {
  const v = [];
  // Sleek double-bracket chevron indicating lane alignment on approach
  pushQuad(v, -0.58, -0.2, -0.44, -0.28, 0, 0.22, 0, 0.38);
  pushQuad(v, 0, 0.22, 0.44, -0.28, 0.58, -0.2, 0, 0.38);
  pushQuad(v, -0.36, -0.44, -0.26, -0.5, 0, -0.12, 0, 0.0);
  pushQuad(v, 0, -0.12, 0.26, -0.5, 0.36, -0.44, 0, 0.0);
  return buildBufferGeo(v);
}

function createDividerPylonGeometry() {
  const v = [];
  // Slim crossed vertical pillar on u = 0 spanning y in [0, 1]
  pushQuad(v, -0.26, 0, 0.26, 0, 0.26, 1, -0.26, 1, 0);
  v.push(0, 0, -0.26, 0, 0, 0.26, 0, 1, 0.26, 0, 0, -0.26, 0, 1, 0.26, 0, 1, -0.26);
  // Subtle diamond capstone near the top of the split pillar
  pushQuad(v, -0.65, 0.88, 0, 0.8, 0.65, 0.88, 0, 0.96, 0.01);
  return buildBufferGeo(v);
}

function createWashGeometry() {
  const v = [];
  pushQuad(v, -1, -1, 1, -1, 1, 1, -1, 1, -0.04);
  return buildBufferGeo(v);
}

function resolveBranchColor(rail, seg, branchId) {
  const bMap = rail.compiledBranches ? rail.compiledBranches.get(seg.id) : null;
  const compiled = bMap ? bMap.get(branchId) : null;
  const raw = seg.branches && Object.hasOwn(seg.branches, branchId) ? seg.branches[branchId] : null;
  const reward = compiled ? compiled.rewardBonus : raw ? raw.rewardBonus || 0 : 0;
  const speedMul = compiled ? compiled.speedMul : raw ? raw.speedMul || 1 : 1;
  if (reward > 0) return HEX_REWARD;
  if (speedMul > 1.05) return HEX_FAST;
  return HEX_NEUTRAL;
}

function findTelegraphSegment(rail) {
  const segs = rail.segments;
  if (!Array.isArray(segs)) return null;
  const id = rail.telegraphSegmentId;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.kind === 'branch_split' && seg.id === id) return seg;
  }
  return null;
}

function pickLaneGates(seg) {
  const gates = seg.gates;
  if (!Array.isArray(gates) || gates.length === 0) return null;
  let left = gates[0];
  let right = gates[0];
  let minMid = (left.uRange[0] + left.uRange[1]) * 0.5;
  let maxMid = minMid;
  for (let i = 1; i < gates.length; i++) {
    const g = gates[i];
    const mid = (g.uRange[0] + g.uRange[1]) * 0.5;
    if (mid < minMid) {
      minMid = mid;
      left = g;
    }
    if (mid > maxMid) {
      maxMid = mid;
      right = g;
    }
  }
  _lanePair.left = left;
  _lanePair.right = right;
  return _lanePair;
}

function orientAtStation(spline, s, u, v, targetQuat) {
  projectRailLocalToCameraFrame(spline, _playerFrame, s, u, v, null, _pCenter, _projScratch, false, null);
  projectRailLocalToCameraFrame(spline, _playerFrame, s, u + 1, v, null, _pRight, _projScratch, false, null);
  projectRailLocalToCameraFrame(spline, _playerFrame, s, u, v + 1, null, _pUp, _projScratch, false, null);
  _xAxis.subVectors(_pRight, _pCenter).normalize();
  _yAxis.subVectors(_pUp, _pCenter).normalize();
  _zAxis.crossVectors(_xAxis, _yAxis).normalize();
  _yAxis.crossVectors(_zAxis, _xAxis).normalize();
  _basisMat.makeBasis(_xAxis, _yAxis, _zAxis);
  targetQuat.setFromRotationMatrix(_basisMat);
}

function makeHoloMat(color, opacity) {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    depthWrite: false,
    fog: true,
  });
}

function updateLeadStrip(instMesh, spline, curS, startS, leadS, laneU, laneHalfW, vMid, timeSec) {
  const leadStart = Math.max(0, startS - Math.min(leadS, LEAD_MAX_BACK_M));
  const leadEnd = Math.max(leadStart, startS - LEAD_STOP_BEFORE_GATE_M);
  const span = leadEnd - leadStart;
  const baseScale = Math.max(2.2, laneHalfW * 0.62);
  for (let i = 0; i < LEAD_STATION_COUNT; i++) {
    const frac = LEAD_STATION_COUNT > 1 ? i / (LEAD_STATION_COUNT - 1) : 0;
    const stS = leadStart + span * frac;
    if (stS < curS - LEAD_PASS_CULL_M) {
      instMesh.setMatrixAt(i, _zeroMat);
      continue;
    }
    orientAtStation(spline, stS, laneU, vMid, _instQuat);
    const pulse = 1 + 0.045 * Math.sin(timeSec * 5.0 - i * 0.9);
    _instScale.set(baseScale * pulse, baseScale * 0.62 * pulse, 1);
    _instMat.compose(_pCenter, _instQuat, _instScale);
    instMesh.setMatrixAt(i, _instMat);
  }
  instMesh.instanceMatrix.needsUpdate = true;
}

/**
 * Creates the diegetic 3D in-flight fork beacon group (`<= 7` meshes total) and attaches it to `scene`.
 * Cached as a reusable singleton per scene lifetime (`dispose()` frees geometries and materials on teardown).
 * @param {THREE.Scene | { add?: (obj: any) => void, remove?: (obj: any) => void } | null | undefined} scene
 * @returns {{
 *   group: THREE.Group,
 *   update: (state: Record<string, any> | null, kin: Record<string, any> | null, renderScrollZ?: number, timeSec?: number) => void,
 *   getStats: () => { visible: boolean, meshCount: number, drawCalls: number, aimedBranchId: string | null, telegraphSegmentId: string | null, colorLeft: number, colorRight: number, gateDistS: number, updates: number },
 *   dispose: () => void,
 * }}
 */
export function createV2ForkBeacons(scene) {
  const group = new THREE.Group();
  group.name = 'v2-fork-beacons';
  group.visible = false;

  const gateGeo = createGateFrameGeometry();
  const leadGeo = createLeadChevronGeometry();
  const dividerGeo = createDividerPylonGeometry();
  const washGeo = createWashGeometry();

  const leftGateMat = makeHoloMat(HEX_REWARD, 0);
  const rightGateMat = makeHoloMat(HEX_FAST, 0);
  const leftLeadMat = makeHoloMat(HEX_REWARD, 0);
  const rightLeadMat = makeHoloMat(HEX_FAST, 0);
  const leftWashMat = makeHoloMat(HEX_REWARD, 0);
  const rightWashMat = makeHoloMat(HEX_FAST, 0);
  const dividerMat = makeHoloMat(HEX_DIVIDER, 0);

  const leftGateMesh = new THREE.Mesh(gateGeo, leftGateMat);
  leftGateMesh.name = 'v2-fork-gate-left';
  const rightGateMesh = new THREE.Mesh(gateGeo, rightGateMat);
  rightGateMesh.name = 'v2-fork-gate-right';
  const leftWashMesh = new THREE.Mesh(washGeo, leftWashMat);
  leftWashMesh.name = 'v2-fork-wash-left';
  const rightWashMesh = new THREE.Mesh(washGeo, rightWashMat);
  rightWashMesh.name = 'v2-fork-wash-right';
  const dividerMesh = new THREE.Mesh(dividerGeo, dividerMat);
  dividerMesh.name = 'v2-fork-divider';
  const leftLeadMesh = new THREE.InstancedMesh(leadGeo, leftLeadMat, LEAD_STATION_COUNT);
  leftLeadMesh.name = 'v2-fork-lead-left';
  leftLeadMesh.frustumCulled = false;
  const rightLeadMesh = new THREE.InstancedMesh(leadGeo, rightLeadMat, LEAD_STATION_COUNT);
  rightLeadMesh.name = 'v2-fork-lead-right';
  rightLeadMesh.frustumCulled = false;

  const meshes = [
    leftWashMesh,
    rightWashMesh,
    leftGateMesh,
    rightGateMesh,
    dividerMesh,
    leftLeadMesh,
    rightLeadMesh,
  ];
  for (let i = 0; i < meshes.length; i++) {
    meshes[i].renderOrder = 6;
    meshes[i].frustumCulled = false;
    group.add(meshes[i]);
  }
  scene?.add?.(group);

  let aimedBranchId = null;
  let telegraphSegmentId = null;
  let colorLeft = HEX_REWARD;
  let colorRight = HEX_FAST;
  let gateDistS = Infinity;
  let updates = 0;

  function applyGateVisuals(leftAimed, rightAimed, fadeIn) {
    leftGateMat.color.setHex(colorLeft);
    rightGateMat.color.setHex(colorRight);
    leftLeadMat.color.setHex(colorLeft);
    rightLeadMat.color.setHex(colorRight);
    leftWashMat.color.setHex(colorLeft);
    rightWashMat.color.setHex(colorRight);

    leftGateMat.opacity = (leftAimed ? OPACITY_AIMED_GATE : OPACITY_DIM_GATE) * fadeIn;
    rightGateMat.opacity = (rightAimed ? OPACITY_AIMED_GATE : OPACITY_DIM_GATE) * fadeIn;
    leftLeadMat.opacity = (leftAimed ? OPACITY_AIMED_LEAD : OPACITY_DIM_LEAD) * fadeIn;
    rightLeadMat.opacity = (rightAimed ? OPACITY_AIMED_LEAD : OPACITY_DIM_LEAD) * fadeIn;
    leftWashMat.opacity = (leftAimed ? OPACITY_AIMED_WASH : OPACITY_DIM_WASH) * fadeIn;
    rightWashMat.opacity = (rightAimed ? OPACITY_AIMED_WASH : OPACITY_DIM_WASH) * fadeIn;
    dividerMat.opacity = OPACITY_DIVIDER * fadeIn;
  }

  function update(state, kin, renderScrollZ, timeSec = 0) {
    updates++;
    const rail = state?.v2Rail;
    if (!rail?.spline || state.fsm?.activePhase !== 1 || !rail.telegraphActive) {
      group.visible = false;
      aimedBranchId = null;
      telegraphSegmentId = null;
      gateDistS = Infinity;
      return;
    }
    const seg = findTelegraphSegment(rail);
    if (!seg) {
      group.visible = false;
      return;
    }
    const pair = pickLaneGates(seg);
    if (!pair) {
      group.visible = false;
      return;
    }
    const { left, right } = pair;

    const spline = rail.spline;
    const curS = clamp(Number.isFinite(renderScrollZ) ? renderScrollZ : rail.frame.s, 0, spline.totalLength);
    evaluateCorridorSpline(spline, curS, _playerFrame, rail.activeBranchDelta || null);
    const gateFrame = evaluateCorridorSpline(spline, seg.startS, _evalFrame, null);

    const hw = gateFrame.halfWidth;
    const minY = gateFrame.minY;
    const maxY = gateFrame.maxY;
    const lMin = clamp(left.uRange[0], -hw, hw);
    const lMax = clamp(left.uRange[1], -hw, hw);
    const rMin = clamp(right.uRange[0], -hw, hw);
    const rMax = clamp(right.uRange[1], -hw, hw);
    const laneHalfWL = Math.max(2, (lMax - lMin) * 0.5);
    const laneHalfWR = Math.max(2, (rMax - rMin) * 0.5);
    const laneHalfH = Math.max(2, (maxY - minY) * 0.5);
    const vMid = (minY + maxY) * 0.5;
    const leftU = (lMin + lMax) * 0.5;
    const rightU = (rMin + rMax) * 0.5;

    const leadS = Math.max(1, seg.telegraphLeadS || DEFAULT_LEAD_S);
    gateDistS = Math.max(0, seg.startS - curS);
    const progress = clamp(1 - gateDistS / leadS, 0, 1);
    const fadeIn = clamp(progress / FADE_IN_FRAC, 0, 1);

    const shipU = kin ? kin.shipPos.x : rail.shipU;
    const shipV = (kin ? kin.shipPos.y : _playerFrame.floorY + 6.5) - _playerFrame.floorY;
    aimedBranchId = rail.telegraphAimedBranchId || resolveBranchGate(seg, shipU, shipV);
    telegraphSegmentId = seg.id;
    colorLeft = resolveBranchColor(rail, seg, left.branchId);
    colorRight = resolveBranchColor(rail, seg, right.branchId);

    const leftAimed = aimedBranchId === left.branchId;
    const rightAimed = aimedBranchId === right.branchId;
    const sL = leftAimed ? SCALE_AIMED : SCALE_DIM;
    const sR = rightAimed ? SCALE_AIMED : SCALE_DIM;

    orientAtStation(spline, seg.startS, leftU, vMid, leftGateMesh.quaternion);
    leftGateMesh.position.copy(_pCenter);
    leftGateMesh.scale.set(laneHalfWL * sL, laneHalfH * sL, 1);
    leftWashMesh.position.copy(_pCenter);
    leftWashMesh.quaternion.copy(leftGateMesh.quaternion);
    leftWashMesh.scale.set(laneHalfWL * sL, laneHalfH * sL, 1);

    orientAtStation(spline, seg.startS, rightU, vMid, rightGateMesh.quaternion);
    rightGateMesh.position.copy(_pCenter);
    rightGateMesh.scale.set(laneHalfWR * sR, laneHalfH * sR, 1);
    rightWashMesh.position.copy(_pCenter);
    rightWashMesh.quaternion.copy(rightGateMesh.quaternion);
    rightWashMesh.scale.set(laneHalfWR * sR, laneHalfH * sR, 1);

    orientAtStation(spline, seg.startS, 0, minY, dividerMesh.quaternion);
    dividerMesh.position.copy(_pCenter);
    dividerMesh.scale.set(1, Math.max(2, maxY - minY), 1);

    updateLeadStrip(leftLeadMesh, spline, curS, seg.startS, leadS, leftU, laneHalfWL, vMid, timeSec);
    updateLeadStrip(rightLeadMesh, spline, curS, seg.startS, leadS, rightU, laneHalfWR, vMid, timeSec);

    applyGateVisuals(leftAimed, rightAimed, fadeIn);
    group.visible = true;
  }

  function getStats() {
    return {
      visible: group.visible,
      meshCount: meshes.length,
      drawCalls: group.visible ? meshes.length : 0,
      aimedBranchId,
      telegraphSegmentId,
      colorLeft,
      colorRight,
      gateDistS,
      updates,
    };
  }
  group.userData.getStats = getStats;

  function dispose() {
    scene?.remove?.(group);
    gateGeo.dispose();
    leadGeo.dispose();
    dividerGeo.dispose();
    washGeo.dispose();
    leftGateMat.dispose();
    rightGateMat.dispose();
    leftLeadMat.dispose();
    rightLeadMat.dispose();
    leftWashMat.dispose();
    rightWashMat.dispose();
    dividerMat.dispose();
  }

  return { group, update, getStats, dispose };
}
