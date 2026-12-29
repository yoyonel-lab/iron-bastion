// @ts-check
/**
 * Arwing flight rig, thrust/boost speed envelope, barrel roll kinematics, and camera coupling.
 * @module gameplay/cameraRig
 */
import * as THREE from 'three';
import { clamp, lerp, easeInOutCubic, stepCriticallyDampedSpring as stepSpring, perlin1D } from '../core/math.js';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { BOSS_REVEAL_BRAKE_DUR, computeAnchoredBrakeProgress } from '../core/bossApproach.js';
import { resolveSteerInput, resolveBankInput, resolveBoostInput, resolveBrakeInput } from '../input/steer.js';
import { createCameraDirector } from './cameraDirector.js';
import { getV2RailRuntime } from '../core/v2RailBridge.js';

/** Maximum manual bank tilt angle in radians. */
export const BANK_TILT_ANGLE = 1.42;
/** Lateral velocity multiplier when steering into a manual bank turn. */
export const BANK_TURN_BOOST = 1.32;

/** Forward speed constants in world units/s. */
const BASE_CRUISE_SPEED = 72;
const MAX_BOOST_SPEED = 126;
const BRAKE_TARGET_SPEED = 34;
/** Boost fuel drain/regen rates (percentage points/s) and engagement threshold. */
const BOOST_DRAIN_PER_SEC = 26;
const BRAKE_BOOST_REGEN_PER_SEC = 16;
const CRUISE_BOOST_REGEN_PER_SEC = 18;
const MIN_BOOST_TO_ENGAGE = 2;
const THRUST_ACTIVE_THRESHOLD = 0.05;
/** Default barrel-roll kinematics when `shipDamage.perf` is unavailable. */
const DEFAULT_ROLL_DURATION_SEC = 0.42;
const DEFAULT_ROLL_COOLDOWN_SEC = 0.14;
const DEFAULT_ROLL_IMPULSE = 14.5;
const ROLL_BUFFER_WINDOW_SEC = 0.12;
/** Lateral and vertical flight speeds and soft border cushions in world units. */
const MAX_LATERAL_SPEED = 26.0;
const MAX_VERTICAL_SPEED = 19.5;
const CORRIDOR_CUSHION_X = 2.8;
const CORRIDOR_CUSHION_Y = 2.6;

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _zAxis = new THREE.Vector3(0, 0, 1);
const _brakeOut = { dist: 0, speed: 0 };

/**
 * Flight rig and camera orchestration API.
 * @typedef {Object} CameraRig
 * @property {() => void} savePrevState Snapshot current world/entity poses before stepping `dt`.
 * @property {(dt: number) => { boostOffsetZ: number, targetFocal: number, scrollDelta?: number }} stepThrustAndSpeed
 * @property {(dt: number) => void} stepShipRig
 * @property {(dt: number, boostOffsetZ?: number, targetFocal?: number) => void} stepCorridorCamera
 * @property {(dt: number) => void} stepDeathCamera
 * @property {(dt: number) => void} stepEndedCamera
 * @property {(floorY?: number, focal?: number) => void} snapCameraToPose
 * @property {import('./cameraDirector.js').CameraDirector} cameraDirector
 * @property {(dir?: number) => boolean} triggerBarrelRoll
 */

function applyBorderCushion(val, pos, minB, maxB, cushion) {
  let dist = -1;
  if (pos > maxB - cushion && val > 0) dist = maxB - pos;
  else if (pos < minB + cushion && val < 0) dist = pos - minB;
  if (dist < 0) return val;
  const t = clamp(dist / cushion, 0, 1);
  return val * t * t * (3 - 2 * t);
}

function copyPoolPrev(pool, withQuat) {
  for (let i = 0; i < pool.activeCount; i++) {
    const it = pool.slots[pool.activeIndices[i]];
    it.prevPos.copy(it.currPos);
    if (withQuat) it.prevQuat.copy(it.currQuat);
  }
}

function readThrustControl(keys, state) {
  const boost = resolveBoostInput(keys, state);
  const brake = resolveBrakeInput(keys, state);
  const boostAmt = state.boost > MIN_BOOST_TO_ENGAGE ? clamp(boost, 0, 1) : 0;
  return { boostAmt, brakeAmt: boostAmt > THRUST_ACTIVE_THRESHOLD ? 0 : clamp(brake, 0, 1) };
}

/**
 * Creates the Arwing flight rig and couples it to `createCameraDirector`.
 * @param {Record<string, any>} cfg Rig dependencies (`state`, `kin`, `keys`, `arwing`, `arenas`, `outbox`, `getActiveScenery`, etc.).
 * @returns {CameraRig}
 */
export function createCameraRig(cfg) {
  const { state, kin, keys, arwing, arenas, outbox, getActiveScenery } = cfg;
  const getActiveBoss = cfg.getActiveBoss || (() => null);
  const getBossBackdrop = cfg.getBossBackdrop || (() => null);
  const { projectilePool, enemyPoolList, ringPoolList, debrisPool = null } = arenas;
  const cameraDirector = createCameraDirector({ state, kin, getActiveBoss });
  function savePrevState() {
    state.prevWorldScrollZ = state.worldScrollZ;
    state.prevPlateauY = state.plateauY || 0;
    if (state.v2Rail) getV2RailRuntime()?.copyCorridorFrame(state.v2Rail.prevFrame, state.v2Rail.frame);
    const b = getActiveBoss();
    if (b?.root) b.prevRootZ = b.currRootZ ?? b.root.position.z;
    const bd = getBossBackdrop();
    if (bd?.userData && bd.userData.currZ !== undefined) bd.userData.prevZ = bd.userData.currZ;
    kin.shipPrevPos.copy(kin.shipPos);
    kin.prevAttitudeQuat.copy(kin.currAttitudeQuat);
    kin.prevRollQuat.copy(kin.currRollQuat);
    cameraDirector.savePrevCameraState();
    kin.shipPrevJolt?.copy(kin.shipJolt);
    const activeScenery = getActiveScenery();
    for (let i = 0; i < activeScenery.length; i++) {
      const s = activeScenery[i];
      s.prevPos.copy(s.currPos);
      if (s._v2RailInit) s.prevRailYaw = s.currRailYaw || 0;
      s.wrappedThisTick = false;
    }
    for (let pi = 0; pi < enemyPoolList.length; pi++) copyPoolPrev(enemyPoolList[pi], true);
    copyPoolPrev(projectilePool, false);
    for (let pi = 0; pi < ringPoolList.length; pi++) copyPoolPrev(ringPoolList[pi], false);
    if (debrisPool) copyPoolPrev(debrisPool, true);
  }
  function stepAnchoredApproachThrust(dt, baseCruise) {
    if (state.fsm.current === GAME_STATE.BOSS_APPROACH) {
      state.worldSpeed = lerp(state.worldSpeed, baseCruise, 1 - Math.exp(-7.5 * dt));
      const scrollDelta = state.worldSpeed * dt;
      state.worldScrollZ += scrollDelta;
      outbox.emit(SIM_EVENT.AUDIO_THRUST, 0.0, 0);
      outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, 0, state.level);
      return { boostOffsetZ: 0, targetFocal: 20, scrollDelta };
    }
    const revT = state.bossRevealT ?? 1;
    computeAnchoredBrakeProgress(
      revT,
      state.bossRevealScrollRem,
      state.bossRevealEntrySpeed,
      BOSS_REVEAL_BRAKE_DUR,
      _brakeOut
    );
    const nextScroll = state.bossRevealStartScrollZ + _brakeOut.dist;
    const scrollDelta = Math.max(0, nextScroll - state.worldScrollZ);
    state.worldScrollZ = nextScroll;
    state.worldSpeed = _brakeOut.speed;
    outbox.emit(SIM_EVENT.AUDIO_THRUST, -0.35 * (1 - clamp(revT, 0, 1)), 0);
    outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, 1, state.level);
    return { boostOffsetZ: 0, targetFocal: 21, scrollDelta };
  }
  function computeThrustTargets(boostAmt, brakeAmt, baseCruise, perf, dt, v2SpeedMul = 1) {
    const regenMul = perf ? perf.boostRegenMul : 1;
    if (boostAmt > THRUST_ACTIVE_THRESHOLD) {
      const rawMaxBoost = perf ? MAX_BOOST_SPEED * perf.boostSpeedMul : MAX_BOOST_SPEED;
      const maxBoost = v2SpeedMul === 1 ? rawMaxBoost : rawMaxBoost * v2SpeedMul;
      state.boost = Math.max(
        0,
        state.boost - (perf ? BOOST_DRAIN_PER_SEC * perf.boostDrainMul : BOOST_DRAIN_PER_SEC) * boostAmt * dt
      );
      outbox.emit(SIM_EVENT.AUDIO_THRUST, boostAmt, 0);
      return {
        targetSpeed: lerp(baseCruise, maxBoost, boostAmt),
        boostOffsetZ: 2.0 * boostAmt,
        targetFocal: lerp(20, 16, boostAmt),
      };
    }
    if (brakeAmt > THRUST_ACTIVE_THRESHOLD) {
      const brakeSpd = v2SpeedMul === 1 ? BRAKE_TARGET_SPEED : BRAKE_TARGET_SPEED * v2SpeedMul;
      state.boost = Math.min(100, state.boost + BRAKE_BOOST_REGEN_PER_SEC * regenMul * dt);
      outbox.emit(SIM_EVENT.AUDIO_THRUST, -0.4 * brakeAmt, 0);
      return {
        targetSpeed: lerp(baseCruise, brakeSpd, brakeAmt),
        boostOffsetZ: -1.2 * brakeAmt,
        targetFocal: lerp(20, 25, brakeAmt),
      };
    }
    state.boost = Math.min(100, state.boost + CRUISE_BOOST_REGEN_PER_SEC * regenMul * dt);
    outbox.emit(SIM_EVENT.AUDIO_THRUST, 0.0, 0);
    return { targetSpeed: baseCruise, boostOffsetZ: 0, targetFocal: 20 };
  }
  function stepThrustAndSpeed(dt) {
    const perf = state.shipDamage?.perf;
    const rawBaseCruise = perf ? BASE_CRUISE_SPEED * perf.cruiseSpeedMul : BASE_CRUISE_SPEED;
    const v2SpeedMul = state.v2Rail && state.fsm.activePhase === 1 ? (state.v2Rail.frame?.speedMul ?? 1) : 1;
    const baseCruise = v2SpeedMul === 1 ? rawBaseCruise : rawBaseCruise * v2SpeedMul;
    const cur = state.fsm.current;
    if (state.bossApproachActive && (cur === GAME_STATE.BOSS_APPROACH || cur === GAME_STATE.BOSS_REVEAL)) {
      state.wasBoosting = state.wasBraking = false;
      return stepAnchoredApproachThrust(dt, baseCruise);
    }
    const { boostAmt, brakeAmt } = readThrustControl(keys, state);
    if (boostAmt > THRUST_ACTIVE_THRESHOLD && !state.wasBoosting) outbox.emit(SIM_EVENT.AUDIO_BOOST);
    if (brakeAmt > THRUST_ACTIVE_THRESHOLD && !state.wasBraking) outbox.emit(SIM_EVENT.AUDIO_BRAKE);
    state.wasBoosting = boostAmt > THRUST_ACTIVE_THRESHOLD;
    state.wasBraking = brakeAmt > THRUST_ACTIVE_THRESHOLD;
    const { targetSpeed, boostOffsetZ, targetFocal } = computeThrustTargets(
      boostAmt,
      brakeAmt,
      baseCruise,
      perf,
      dt,
      v2SpeedMul
    );
    const prevSpeed = state.worldSpeed;
    state.worldSpeed = lerp(state.worldSpeed, targetSpeed, 1 - Math.exp(-7.5 * dt));
    kin.speedAcc = (state.worldSpeed - prevSpeed) / Math.max(dt, 1e-4);
    const phase = state.fsm.activePhase;
    if (phase === 1) state.worldScrollZ += state.worldSpeed * dt;
    outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, phase === 2 ? 1 : 0, state.level);
    return { boostOffsetZ, targetFocal };
  }
  function activateRoll(rollDir, perf) {
    state.rollBufferTimer = 0;
    state.rollDir = rollDir;
    state.rollDuration = state.rollTimer = perf?.rollDuration ?? DEFAULT_ROLL_DURATION_SEC;
    state.rollCooldown = perf?.rollCooldown ?? DEFAULT_ROLL_COOLDOWN_SEC;
    kin.shipVel.x += -rollDir * (perf?.rollImpulse ?? DEFAULT_ROLL_IMPULSE);
    outbox.emit(SIM_EVENT.AUDIO_ROLL);
    outbox.emit(SIM_EVENT.HAPTIC_ROLL);
  }
  function setRollVisuals(op, vis) {
    if (arwing?.hexMat) arwing.hexMat.opacity = op;
    if (arwing?.rollRibbon) arwing.rollRibbon.visible = vis;
  }
  function stepShipRoll(dt, perf) {
    if (state.rollTimer > 0) {
      state.rollTimer = Math.max(0, state.rollTimer - dt);
      const progress =
        1.0 - state.rollTimer / (state.rollDuration || perf?.rollDuration || DEFAULT_ROLL_DURATION_SEC);
      kin.rollAngle = state.rollDir * easeInOutCubic(progress) * Math.PI * 2;
      const flicker = perf && perf.lostGdiffs >= 2 ? 0.55 + 0.45 * Math.sin(state.simTime * 55) : 1;
      setRollVisuals(Math.sin(progress * Math.PI) * 0.65 * flicker, state.rollTimer > 0);
    } else {
      kin.rollAngle = 0;
      setRollVisuals(0, false);
    }
    if (state.rollBufferTimer > 0) {
      state.rollBufferTimer = Math.max(0, state.rollBufferTimer - dt);
      if (state.rollTimer <= 0 && state.rollCooldown <= 0) activateRoll(state.rollBufferDir || 1, perf);
    }
    kin.currRollQuat.setFromAxisAngle(_zAxis, kin.rollAngle);
  }
  function stepShipAttitude(dt, steer, bankInput, perf) {
    const turb = perf ? perf.turbulence : 0;
    const tPitch = turb > 0 ? perlin1D(state.simTime * 11.3) * turb : 0;
    const tBank = turb > 0 ? perlin1D(state.simTime * 13.7 + 41.2) * turb * 2.2 : 0;
    const bias = perf ? perf.bankBias : 0;
    const targetPitch = clamp(steer.y * 0.24 + kin.shipVel.y * 0.006 + tPitch, -0.36, 0.36);
    const targetYaw = clamp(-steer.x * 0.24 - kin.shipVel.x * 0.004, -0.34, 0.34);
    const banking = bankInput !== 0 && state.rollTimer <= 0;
    const targetBank = banking
      ? clamp(bankInput * BANK_TILT_ANGLE + bias + tBank, -1.52, 1.52)
      : clamp(-kin.shipVel.x * 0.024 - steer.x * 0.18 + bias + tBank, -0.78, 0.78);
    const bankOmega = banking ? 13.5 : 10.5;
    kin.bankAcc = bankOmega * bankOmega * (targetBank - kin.bank) - 2 * bankOmega * kin.bankVel;
    [kin.pitch, kin.pitchVel] = stepSpring(kin.pitch, kin.pitchVel, targetPitch, 10.5, dt);
    [kin.yaw, kin.yawVel] = stepSpring(kin.yaw, kin.yawVel, targetYaw, 10.5, dt);
    [kin.bank, kin.bankVel] = stepSpring(kin.bank, kin.bankVel, targetBank, bankOmega, dt);
    kin.currAttitudeQuat.setFromEuler(_euler.set(kin.pitch, kin.yaw, kin.bank, 'YXZ'));
  }
  const _boundsScratch = {
    floor: 0,
    bX: CORRIDOR_BOUNDS.boundX,
    minY: CORRIDOR_BOUNDS.minY,
    maxY: CORRIDOR_BOUNDS.maxY,
  };
  function resolveFlightBounds() {
    const rf = state.v2Rail?.frame;
    _boundsScratch.floor = rf ? rf.floorY : state.plateauY || 0;
    _boundsScratch.bX = rf ? rf.halfWidth : CORRIDOR_BOUNDS.boundX;
    _boundsScratch.minY = rf ? rf.minY : CORRIDOR_BOUNDS.minY;
    _boundsScratch.maxY = rf ? rf.maxY : CORRIDOR_BOUNDS.maxY;
    return _boundsScratch;
  }
  function syncShipLocalPose(floor) {
    if (!state.v2Rail) return;
    if (!kin.shipLocal) kin.shipLocal = { s: 0, u: 0, v: 6.5 };
    kin.shipLocal.s = state.worldScrollZ || 0;
    kin.shipLocal.u = kin.shipPos.x;
    kin.shipLocal.v = kin.shipPos.y - floor;
  }
  function stepShipRig(dt) {
    const steer = resolveSteerInput(keys, state);
    const bankInput = resolveBankInput(keys, state);
    const perf = state.shipDamage?.perf;
    const { floor, bX, minY, maxY } = resolveFlightBounds();
    const rawVx = steer.x * MAX_LATERAL_SPEED * (perf ? perf.steerXMul : 1) + (perf ? perf.driftX : 0);
    const baseVx = applyBorderCushion(rawVx, kin.shipPos.x, -bX, bX, CORRIDOR_CUSHION_X);
    const desVx = bankInput !== 0 && steer.x * -bankInput > 0 ? baseVx * BANK_TURN_BOOST : baseVx;
    const desVy = applyBorderCushion(
      steer.y * MAX_VERTICAL_SPEED * (perf ? perf.steerYMul : 1),
      kin.shipPos.y - floor,
      minY,
      maxY,
      CORRIDOR_CUSHION_Y
    );
    const alpha = 1 - Math.exp(-9.5 * (perf ? perf.dampingMul : 1) * dt);
    const prevVx = kin.shipVel.x;
    const prevVy = kin.shipVel.y;
    kin.shipVel.x = lerp(kin.shipVel.x, desVx, alpha);
    kin.shipVel.y = lerp(kin.shipVel.y, desVy, alpha);
    const invDt = 1 / Math.max(dt, 1e-4);
    kin.shipAccX = (kin.shipVel.x - prevVx) * invDt;
    kin.shipAccY = (kin.shipVel.y - prevVy) * invDt;
    kin.shipPos.x = clamp(kin.shipPos.x + kin.shipVel.x * dt, -bX, bX);
    kin.shipPos.y = clamp(kin.shipPos.y + kin.shipVel.y * dt, floor + minY, floor + maxY);
    syncShipLocalPose(floor);
    const jit = perf ? perf.aimJitter : 0;
    const aimA = 1 - Math.exp(-12 * dt);
    const jY = jit > 0 ? perlin1D(state.simTime * 9.7 + 17.5) * jit : 0;
    const jP = jit > 0 ? perlin1D(state.simTime * 10.9 + 53.1) * jit : 0;
    kin.aimYaw = lerp(kin.aimYaw, clamp(-steer.x * 0.34 - kin.shipVel.x * 0.004 + jY, -0.46, 0.46), aimA);
    kin.aimPitch = lerp(kin.aimPitch, clamp(steer.y * 0.3 + kin.shipVel.y * 0.004 + jP, -0.42, 0.42), aimA);
    stepShipAttitude(dt, steer, bankInput, perf);
    stepShipRoll(dt, perf);
  }
  function triggerBarrelRoll(dir = 1) {
    if (!getStateCaps(state.fsm.current).canRoll) return false;
    const rollDir = dir >= 0 ? 1 : -1;
    if (state.rollTimer > 0 || state.rollCooldown > 0) {
      state.rollBufferTimer = ROLL_BUFFER_WINDOW_SEC;
      state.rollBufferDir = rollDir;
      return false;
    }
    activateRoll(rollDir, state.shipDamage?.perf);
    return true;
  }
  return {
    savePrevState,
    stepThrustAndSpeed,
    stepShipRig,
    stepCorridorCamera: cameraDirector.stepCorridorCamera,
    stepDeathCamera: cameraDirector.stepDeathCamera,
    stepEndedCamera: cameraDirector.stepEndedCamera,
    snapCameraToPose: cameraDirector.snapToPose,
    cameraDirector,
    triggerBarrelRoll,
  };
}
