import * as THREE from 'three';
import { clamp, stepCriticallyDampedSpring, perlin1D } from '../core/math.js';
import {
  CAMERA_MODE,
  CAMERA_LIMITS,
  CHASE_CAMERA_SPEC,
  createCameraTargetOut,
  computeDesiredCameraPose,
} from '../core/cameraSpecs.js';

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _quat = new THREE.Quaternion();
const _mat4 = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);

/** Computes a lookAt quaternion matching `camPos -> lookPos` (shared by boot init & snap resets). */
export function computeLookQuaternion(camPos, lookPos, outQuat = new THREE.Quaternion()) {
  _mat4.lookAt(camPos, lookPos, _up);
  return outQuat.setFromRotationMatrix(_mat4);
}

/**
 * Resets all camera position, lookAt, orientation, spring velocity, roll, shake, and focal fields
 * atomically so sector transitions, retries, and boss warps start with 0 residual velocity and 0° error.
 */
export function resetCameraKinematics(kin, floorY = 0, focal = CHASE_CAMERA_SPEC.focalCruise) {
  kin.camPos.set(0, floorY + CHASE_CAMERA_SPEC.baseY, CHASE_CAMERA_SPEC.baseZ);
  kin.camPrevPos.copy(kin.camPos);
  kin.camVel.set(0, 0, 0);
  kin.lookPos.set(0, floorY + CHASE_CAMERA_SPEC.lookBaseY, CHASE_CAMERA_SPEC.lookZ);
  kin.lookVel.set(0, 0, 0);
  computeLookQuaternion(kin.camPos, kin.lookPos, kin.camQuat);
  kin.camPrevQuat.copy(kin.camQuat);
  kin.camRoll = 0;
  kin.camRollVel = 0;
  kin.camShake?.set(0, 0, 0);
  kin.camPrevShake?.set(0, 0, 0);
  kin.focal = focal;
  kin.prevFocal = focal;
  kin.focalVel = 0;
}

/** Captures a full camera state snapshot (including spring velocities & focal) for F6 timeline rewind. */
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
    focal: kin.focal ?? CHASE_CAMERA_SPEC.focalCruise,
    prevFocal: kin.prevFocal ?? kin.focal ?? CHASE_CAMERA_SPEC.focalCruise,
    focalVel: kin.focalVel || 0,
  };
}

/** Restores a full camera snapshot captured by `captureCameraSnapshot`. */
export function restoreCameraSnapshot(kin, snap) {
  if (!kin || !snap) return;
  kin.camPos.fromArray(snap.camPos);
  kin.camPrevPos.fromArray(snap.camPrevPos);
  if (snap.camVel && kin.camVel) kin.camVel.fromArray(snap.camVel);
  if (snap.lookPos && kin.lookPos) kin.lookPos.fromArray(snap.lookPos);
  if (snap.lookVel && kin.lookVel) kin.lookVel.fromArray(snap.lookVel);
  kin.camQuat.fromArray(snap.camQuat);
  kin.camPrevQuat.fromArray(snap.camPrevQuat);
  if (snap.camRoll !== undefined) kin.camRoll = snap.camRoll;
  if (snap.camRollVel !== undefined) kin.camRollVel = snap.camRollVel;
  if (snap.focal !== undefined) kin.focal = snap.focal;
  if (snap.prevFocal !== undefined) kin.prevFocal = snap.prevFocal;
  if (snap.focalVel !== undefined) kin.focalVel = snap.focalVel;
}

/**
 * Centralized gameplay Camera Director:
 * Single writer for `kin.camPos`, `kin.lookPos`, `kin.camQuat`, `kin.camRoll`, `kin.camShake`,
 * and `kin.focal` across CHASE, BOSS_APPROACH, BOSS_REVEAL, BOSS_COMBAT, DEATH_CAM, GAME_OVER, and VICTORY.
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
    if (state.trauma > 0.001) {
      state.traumaTime += dt * CHASE_CAMERA_SPEC.traumaFreq;
      const tAmp = Math.min(1, state.trauma * CHASE_CAMERA_SPEC.traumaGain);
      const tSq = tAmp * tAmp;
      const maxRad = CHASE_CAMERA_SPEC.traumaMaxRad;
      traumaOut.pitch = perlin1D(state.traumaTime) * maxRad * tSq;
      traumaOut.yaw = perlin1D(state.traumaTime + 19.3) * maxRad * tSq;
      traumaOut.roll = perlin1D(state.traumaTime + 47.1) * maxRad * tSq;
      kin.camShake?.set(
        perlin1D(state.traumaTime + 7.1) * 0.85 * tSq,
        perlin1D(state.traumaTime + 31.7) * 0.7 * tSq,
        perlin1D(state.traumaTime + 63.9) * 0.45 * tSq
      );
      if (kin.shipJolt) {
        kin.shipJolt.multiplyScalar(Math.exp(-16 * dt));
        kin.shipJolt.x += perlin1D(state.traumaTime + 81.3) * 0.18 * tSq;
        kin.shipJolt.y += perlin1D(state.traumaTime + 93.7) * 0.15 * tSq;
      }
      state.trauma = Math.max(0, state.trauma - CHASE_CAMERA_SPEC.traumaDecay * dt);
      return traumaOut;
    }
    kin.camShake?.set(0, 0, 0);
    kin.shipJolt?.multiplyScalar(Math.exp(-18 * dt));
    traumaOut.pitch = 0;
    traumaOut.yaw = 0;
    traumaOut.roll = 0;
    return traumaOut;
  }

  function stepCameraSprings(dt, tgt) {
    [kin.camPos.x, kin.camVel.x] = stepCriticallyDampedSpring(
      kin.camPos.x,
      kin.camVel.x,
      tgt.camX,
      tgt.omegaPosXY,
      dt
    );
    [kin.camPos.y, kin.camVel.y] = stepCriticallyDampedSpring(
      kin.camPos.y,
      kin.camVel.y,
      tgt.camY,
      tgt.omegaPosXY,
      dt
    );
    [kin.camPos.z, kin.camVel.z] = stepCriticallyDampedSpring(
      kin.camPos.z,
      kin.camVel.z,
      tgt.camZ,
      tgt.omegaPosZ,
      dt
    );

    const floorClamp = (state.plateauY || 0) + CAMERA_LIMITS.minFloorClearance;
    if (kin.camPos.y < floorClamp) {
      kin.camPos.y = floorClamp;
      if (kin.camVel.y < 0) kin.camVel.y = 0;
    }

    [kin.lookPos.x, kin.lookVel.x] = stepCriticallyDampedSpring(
      kin.lookPos.x,
      kin.lookVel.x,
      tgt.lookX,
      tgt.omegaLook,
      dt
    );
    [kin.lookPos.y, kin.lookVel.y] = stepCriticallyDampedSpring(
      kin.lookPos.y,
      kin.lookVel.y,
      tgt.lookY,
      tgt.omegaLook,
      dt
    );
    [kin.lookPos.z, kin.lookVel.z] = stepCriticallyDampedSpring(
      kin.lookPos.z,
      kin.lookVel.z,
      tgt.lookZ,
      tgt.omegaLook,
      dt
    );
  }

  function applyCameraPoseAndTrauma(dt, targetFocal, rollMul = 1.0) {
    const sympRoll = clamp(
      kin.bank * CHASE_CAMERA_SPEC.sympRollGain * rollMul,
      -CHASE_CAMERA_SPEC.sympRollMax,
      CHASE_CAMERA_SPEC.sympRollMax
    );
    [kin.camRoll, kin.camRollVel] = stepCriticallyDampedSpring(
      kin.camRoll,
      kin.camRollVel,
      sympRoll,
      CHASE_CAMERA_SPEC.omegaRoll,
      dt
    );

    const trauma = stepCameraShake(dt);
    computeLookQuaternion(kin.camPos, kin.lookPos, kin.camQuat);
    const totalRoll = clamp(kin.camRoll + trauma.roll, -CAMERA_LIMITS.maxRollRad, CAMERA_LIMITS.maxRollRad);
    _euler.set(trauma.pitch, trauma.yaw, totalRoll, 'YXZ');
    _quat.setFromEuler(_euler);
    kin.camQuat.multiply(_quat);

    [kin.focal, kin.focalVel] = stepCriticallyDampedSpring(
      kin.focal,
      kin.focalVel,
      targetFocal,
      CHASE_CAMERA_SPEC.omegaFocal,
      dt
    );
    kin.focal = clamp(kin.focal, CAMERA_LIMITS.minFocal, CAMERA_LIMITS.maxFocal);
  }

  function stepCamera(dt, boostOffsetZ = 0, targetFocal = CHASE_CAMERA_SPEC.focalCruise, modeOverride = null) {
    const activeBoss = getActiveBoss();
    const tgt = computeDesiredCameraPose({
      state,
      shipPos: kin.shipPos,
      activeBoss,
      boostOffsetZ,
      targetFocal,
      modeOverride,
      out: targetOut,
    });
    stepCameraSprings(dt, tgt);
    applyCameraPoseAndTrauma(dt, tgt.focal, tgt.rollMul);
  }

  return {
    savePrevCameraState,
    snapToPose: (floorY = state.plateauY || 0, focal = CHASE_CAMERA_SPEC.focalCruise) =>
      resetCameraKinematics(kin, floorY, focal),
    stepCamera,
    stepCorridorCamera: (dt, boostOffsetZ, targetFocal) => stepCamera(dt, boostOffsetZ, targetFocal, null),
    stepDeathCamera: (dt) => stepCamera(dt, 0, CHASE_CAMERA_SPEC.focalCruise, CAMERA_MODE.DEATH_CAM),
    stepEndedCamera: (dt) => stepCamera(dt, 0, CHASE_CAMERA_SPEC.focalCruise, CAMERA_MODE.ENDED_AMBIENT),
    captureSnapshot: () => captureCameraSnapshot(kin),
    restoreSnapshot: (snap) => restoreCameraSnapshot(kin, snap),
  };
}
