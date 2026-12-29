// @ts-check
/**
 * Spring-damped chase/cinematic camera director and trauma shake solver.
 * @module gameplay/cameraDirector
 */
import * as THREE from 'three';
import { clamp, stepCriticallyDampedSpring as stepSpring, perlin1D } from '../core/math.js';
import { getV2SplineCore } from '../core/v2RailBridge.js';
import {
  CAMERA_MODE,
  CAMERA_LIMITS,
  CHASE_CAMERA_SPEC as SPEC,
  createCameraTargetOut,
  computeDesiredCameraPose,
} from '../core/cameraSpecs.js';

/** Trauma floor below which procedural shake outputs are snapped to zero. */
const TRAUMA_EPSILON = 0.001;
/** Exponential decay rate (1/s) for ship jolt when trauma is inactive vs active. */
const JOLT_DECAY_IDLE = 18;
const JOLT_DECAY_ACTIVE = 16;

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _quat = new THREE.Quaternion();
const _mat4 = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const SNAP_SCALARS = ['camRoll', 'camRollVel', 'focal', 'prevFocal', 'focalVel'];
const SNAP_VECS = ['camPos', 'camPrevPos', 'camVel', 'lookPos', 'lookVel', 'camQuat', 'camPrevQuat'];

/**
 * Serializable camera kinematic snapshot used by debug clock / rewind utilities.
 * @typedef {Object} CameraSnapshot
 * @property {number[]} camPos
 * @property {number[]} camPrevPos
 * @property {number[] | null} camVel
 * @property {number[] | null} lookPos
 * @property {number[] | null} lookVel
 * @property {number[]} camQuat
 * @property {number[]} camPrevQuat
 * @property {number} camRoll
 * @property {number} camRollVel
 * @property {number} focal
 * @property {number} prevFocal
 * @property {number} focalVel
 */

/**
 * Camera director public API.
 * @typedef {Object} CameraDirector
 * @property {() => void} savePrevCameraState
 * @property {(floorY?: number, focal?: number) => void} snapToPose
 * @property {(dt: number, boostOffsetZ?: number, targetFocal?: number, modeOverride?: string | null) => void} stepCamera
 * @property {(dt: number, boostOffsetZ?: number, targetFocal?: number) => void} stepCorridorCamera
 * @property {(dt: number) => void} stepDeathCamera
 * @property {(dt: number) => void} stepEndedCamera
 * @property {() => CameraSnapshot} captureSnapshot
 * @property {(snap: CameraSnapshot | null | undefined) => void} restoreSnapshot
 */

/**
 * Computes a world-space look quaternion from `camPos` toward `lookPos` (zero-GC when `out` provided).
 * @param {THREE.Vector3} camPos Camera world position.
 * @param {THREE.Vector3} lookPos Look-at target world position.
 * @param {THREE.Quaternion} [out] Destination quaternion.
 * @returns {THREE.Quaternion} Resulting orientation quaternion.
 */
export const computeLookQuaternion = (camPos, lookPos, out = new THREE.Quaternion()) =>
  out.setFromRotationMatrix(_mat4.lookAt(camPos, lookPos, _up));

/**
 * Snaps camera position, look target, orientation, roll, shake, and focal length to rest pose.
 * @param {Record<string, any>} kin Simulation kinematics container.
 * @param {number} [floorY=0] Current corridor floor altitude in world units.
 * @param {number} [focal=SPEC.focalCruise] Target focal length in millimeters.
 * @returns {void}
 */
export function resetCameraKinematics(kin, floorY = 0, focal = SPEC.focalCruise) {
  kin.camPos.set(0, floorY + SPEC.baseY, SPEC.baseZ);
  kin.camPrevPos.copy(kin.camPos);
  kin.camVel.set(0, 0, 0);
  kin.lookPos.set(0, floorY + SPEC.lookBaseY, SPEC.lookZ);
  kin.lookVel.set(0, 0, 0);
  computeLookQuaternion(kin.camPos, kin.lookPos, kin.camQuat);
  kin.camPrevQuat.copy(kin.camQuat);
  kin.camRoll = kin.camRollVel = kin.focalVel = 0;
  kin.camShake?.set(0, 0, 0);
  kin.camPrevShake?.set(0, 0, 0);
  kin.focal = kin.prevFocal = focal;
}

/**
 * Captures a JSON-friendly snapshot of all camera kinematic fields.
 * @param {Record<string, any>} kin Simulation kinematics container.
 * @returns {CameraSnapshot}
 */
export function captureCameraSnapshot(kin) {
  return {
    camPos: kin.camPos.toArray(),
    camPrevPos: kin.camPrevPos.toArray(),
    camVel: kin.camVel?.toArray?.() || null,
    lookPos: kin.lookPos?.toArray?.() || null,
    lookVel: kin.lookVel?.toArray?.() || null,
    camQuat: kin.camQuat.toArray(),
    camPrevQuat: kin.camPrevQuat.toArray(),
    camRoll: kin.camRoll || 0,
    camRollVel: kin.camRollVel || 0,
    focal: kin.focal ?? SPEC.focalCruise,
    prevFocal: kin.prevFocal ?? kin.focal ?? SPEC.focalCruise,
    focalVel: kin.focalVel || 0,
  };
}

/**
 * Restores camera kinematic vectors and scalars from a previously captured snapshot.
 * @param {Record<string, any> | null | undefined} kin Simulation kinematics container.
 * @param {CameraSnapshot | null | undefined} snap Snapshot to apply.
 * @returns {void}
 */
export function restoreCameraSnapshot(kin, snap) {
  if (!kin || !snap) return;
  for (const k of SNAP_VECS) if (snap[k] && kin[k]) kin[k].fromArray(snap[k]);
  for (const k of SNAP_SCALARS) if (snap[k] !== undefined) kin[k] = snap[k];
}

/**
 * Instantiates the camera director controlling spring pursuit, sympathetic roll, and Perlin trauma.
 * @param {{ state: Record<string, any>, kin: Record<string, any>, getActiveBoss?: () => any }} cfg
 * @returns {CameraDirector}
 */
export function createCameraDirector({ state, kin, getActiveBoss = () => null }) {
  const targetOut = createCameraTargetOut();
  const traumaOut = { pitch: 0, yaw: 0, roll: 0 };
  function savePrevCameraState() {
    kin.camPrevPos.copy(kin.camPos);
    kin.camPrevQuat.copy(kin.camQuat);
    kin.camPrevShake?.copy(kin.camShake);
    kin.prevFocal = kin.focal;
  }
  function stepCameraShake(dt) {
    if (state.trauma <= TRAUMA_EPSILON) {
      kin.camShake?.set(0, 0, 0);
      kin.shipJolt?.multiplyScalar(Math.exp(-JOLT_DECAY_IDLE * dt));
      traumaOut.pitch = traumaOut.yaw = traumaOut.roll = 0;
      return traumaOut;
    }
    state.traumaTime += dt * SPEC.traumaFreq;
    const tSq = Math.min(1, state.trauma * SPEC.traumaGain) ** 2;
    const m = SPEC.traumaMaxRad * tSq;
    const tt = state.traumaTime;
    traumaOut.pitch = perlin1D(tt) * m;
    traumaOut.yaw = perlin1D(tt + 19.3) * m;
    traumaOut.roll = perlin1D(tt + 47.1) * m;
    kin.camShake?.set(
      perlin1D(tt + 7.1) * 0.85 * tSq,
      perlin1D(tt + 31.7) * 0.7 * tSq,
      perlin1D(tt + 63.9) * 0.45 * tSq
    );
    if (kin.shipJolt) {
      kin.shipJolt.multiplyScalar(Math.exp(-JOLT_DECAY_ACTIVE * dt));
      kin.shipJolt.x += perlin1D(tt + 81.3) * 0.18 * tSq;
      kin.shipJolt.y += perlin1D(tt + 93.7) * 0.15 * tSq;
    }
    state.trauma = Math.max(0, state.trauma - SPEC.traumaDecay * dt);
    return traumaOut;
  }
  function stepCameraSprings(dt, tgt) {
    [kin.camPos.x, kin.camVel.x] = stepSpring(kin.camPos.x, kin.camVel.x, tgt.camX, tgt.omegaPosXY, dt);
    [kin.camPos.y, kin.camVel.y] = stepSpring(kin.camPos.y, kin.camVel.y, tgt.camY, tgt.omegaPosXY, dt);
    [kin.camPos.z, kin.camVel.z] = stepSpring(kin.camPos.z, kin.camVel.z, tgt.camZ, tgt.omegaPosZ, dt);
    const floorBase =
      state.v2Rail && state.fsm?.activePhase !== 2 ? state.v2Rail.frame.floorY : state.plateauY || 0;
    const floor = floorBase + CAMERA_LIMITS.minFloorClearance;
    if (kin.camPos.y < floor) {
      kin.camPos.y = floor;
      if (kin.camVel.y < 0) kin.camVel.y = 0;
    }
    [kin.lookPos.x, kin.lookVel.x] = stepSpring(kin.lookPos.x, kin.lookVel.x, tgt.lookX, tgt.omegaLook, dt);
    [kin.lookPos.y, kin.lookVel.y] = stepSpring(kin.lookPos.y, kin.lookVel.y, tgt.lookY, tgt.omegaLook, dt);
    [kin.lookPos.z, kin.lookVel.z] = stepSpring(kin.lookPos.z, kin.lookVel.z, tgt.lookZ, tgt.omegaLook, dt);
  }
  function findGateById(gates, id) {
    if (!gates || !id) return null;
    for (let i = 0; i < gates.length; i++) if (gates[i].branchId === id) return gates[i];
    return null;
  }
  function applyV2RailLookAnticipation(tgt) {
    const rail = state.v2Rail;
    const v2Core = getV2SplineCore();
    if (!rail?.spline || !v2Core || state.fsm?.activePhase !== 1) return 0;
    const f0 = rail.frame;
    const fAhead = v2Core.evaluateCorridorSpline(rail.spline, f0.s + 38, rail.lookFrame, rail.activeBranchDelta);
    const hLen = Math.hypot(f0.tx, f0.tz);
    const hTx = hLen > 1e-8 ? f0.tx / hLen : 0;
    const hTz = hLen > 1e-8 ? f0.tz / hLen : -1;
    const dx = fAhead.px - f0.px;
    const dy = fAhead.py - f0.py;
    const dz = fAhead.pz - f0.pz;
    let forkBiasX = 0;
    if (rail.telegraphActive) {
      const r = clamp(1 - (rail.telegraphDistS || 0) / (rail.telegraphLeadS || 315), 0, 1);
      const tF = r * r * (3 - 2 * r);
      tgt.focal -= 2 * tF;
      tgt.camZ += 1.4 * tF;
      tgt.camY += 0.55 * tF;
      const g = findGateById(rail.telegraphGates, rail.telegraphAimedBranchId);
      if (g?.uRange) forkBiasX = clamp((g.uRange[0] + g.uRange[1]) / Math.max(2, f0.halfWidth), -1, 1) * 1.6 * tF;
    }
    const rB = clamp(rail.reconvergeBlend || 0, 0, 1);
    tgt.lookX += ((-hTz * dx + hTx * dz) * 0.06 + forkBiasX) * (1 - rB * 0.85);
    tgt.lookY += dy * 0.18;
    return clamp(f0.rollRad * (0.56 - 0.22 * rB), -0.32, 0.32);
  }
  function stepCamera(dt, boostOffsetZ = 0, targetFocal = SPEC.focalCruise, modeOverride = null) {
    const tgt = computeDesiredCameraPose({
      state,
      shipPos: kin.shipPos,
      activeBoss: getActiveBoss(),
      boostOffsetZ,
      targetFocal,
      modeOverride,
      out: targetOut,
    });
    const railRoll = applyV2RailLookAnticipation(tgt);
    stepCameraSprings(dt, tgt);
    const sympRoll =
      clamp(kin.bank * SPEC.sympRollGain * (tgt.rollMul ?? 1), -SPEC.sympRollMax, SPEC.sympRollMax) + railRoll;
    [kin.camRoll, kin.camRollVel] = stepSpring(kin.camRoll, kin.camRollVel, sympRoll, SPEC.omegaRoll, dt);
    const tr = stepCameraShake(dt);
    computeLookQuaternion(kin.camPos, kin.lookPos, kin.camQuat);
    const maxRoll =
      railRoll !== 0 ? Math.max(CAMERA_LIMITS.maxRollRad, Math.abs(railRoll) + 0.14) : CAMERA_LIMITS.maxRollRad;
    const roll = clamp(kin.camRoll + tr.roll, -maxRoll, maxRoll);
    kin.camQuat.multiply(_quat.setFromEuler(_euler.set(tr.pitch, tr.yaw, roll, 'YXZ')));
    [kin.focal, kin.focalVel] = stepSpring(kin.focal, kin.focalVel, tgt.focal, SPEC.omegaFocal, dt);
    kin.focal = clamp(kin.focal, CAMERA_LIMITS.minFocal, CAMERA_LIMITS.maxFocal);
  }
  return {
    savePrevCameraState,
    snapToPose: (floorY = state.plateauY || 0, focal = SPEC.focalCruise) =>
      resetCameraKinematics(kin, floorY, focal),
    stepCamera,
    stepCorridorCamera: (dt, boostOffsetZ, targetFocal) => stepCamera(dt, boostOffsetZ, targetFocal, null),
    stepDeathCamera: (dt) => stepCamera(dt, 0, SPEC.focalCruise, CAMERA_MODE.DEATH_CAM),
    stepEndedCamera: (dt) => stepCamera(dt, 0, SPEC.focalCruise, CAMERA_MODE.ENDED_AMBIENT),
    captureSnapshot: () => captureCameraSnapshot(kin),
    restoreSnapshot: (snap) => restoreCameraSnapshot(kin, snap),
  };
}
