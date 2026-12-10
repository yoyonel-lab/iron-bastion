import * as THREE from 'three';
import { clamp, stepCriticallyDampedSpring as stepSpring, perlin1D } from '../core/math.js';
import {
  CAMERA_MODE,
  CAMERA_LIMITS,
  CHASE_CAMERA_SPEC as SPEC,
  createCameraTargetOut,
  computeDesiredCameraPose,
} from '../core/cameraSpecs.js';
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _quat = new THREE.Quaternion();
const _mat4 = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const SNAP_SCALARS = ['camRoll', 'camRollVel', 'focal', 'prevFocal', 'focalVel'];
const SNAP_VECS = ['camPos', 'camPrevPos', 'camVel', 'lookPos', 'lookVel', 'camQuat', 'camPrevQuat'];
export const computeLookQuaternion = (camPos, lookPos, out = new THREE.Quaternion()) =>
  out.setFromRotationMatrix(_mat4.lookAt(camPos, lookPos, _up));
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
export function restoreCameraSnapshot(kin, snap) {
  if (!kin || !snap) return;
  for (const k of SNAP_VECS) if (snap[k] && kin[k]) kin[k].fromArray(snap[k]);
  for (const k of SNAP_SCALARS) if (snap[k] !== undefined) kin[k] = snap[k];
}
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
    if (state.trauma <= 0.001) {
      kin.camShake?.set(0, 0, 0);
      kin.shipJolt?.multiplyScalar(Math.exp(-18 * dt));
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
      kin.shipJolt.multiplyScalar(Math.exp(-16 * dt));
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
    const floor = (state.plateauY || 0) + CAMERA_LIMITS.minFloorClearance;
    if (kin.camPos.y < floor) {
      kin.camPos.y = floor;
      if (kin.camVel.y < 0) kin.camVel.y = 0;
    }
    [kin.lookPos.x, kin.lookVel.x] = stepSpring(kin.lookPos.x, kin.lookVel.x, tgt.lookX, tgt.omegaLook, dt);
    [kin.lookPos.y, kin.lookVel.y] = stepSpring(kin.lookPos.y, kin.lookVel.y, tgt.lookY, tgt.omegaLook, dt);
    [kin.lookPos.z, kin.lookVel.z] = stepSpring(kin.lookPos.z, kin.lookVel.z, tgt.lookZ, tgt.omegaLook, dt);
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
    stepCameraSprings(dt, tgt);
    const sympRoll = clamp(kin.bank * SPEC.sympRollGain * (tgt.rollMul ?? 1), -SPEC.sympRollMax, SPEC.sympRollMax);
    [kin.camRoll, kin.camRollVel] = stepSpring(kin.camRoll, kin.camRollVel, sympRoll, SPEC.omegaRoll, dt);
    const tr = stepCameraShake(dt);
    computeLookQuaternion(kin.camPos, kin.lookPos, kin.camQuat);
    const roll = clamp(kin.camRoll + tr.roll, -CAMERA_LIMITS.maxRollRad, CAMERA_LIMITS.maxRollRad);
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
