import * as THREE from 'three';
import { clamp, lerp, easeInOutCubic, stepCriticallyDampedSpring as stepSpring, perlin1D } from '../core/math.js';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { BOSS_REVEAL_BRAKE_DUR, computeAnchoredBrakeProgress } from '../core/bossApproach.js';
import { resolveSteerInput, resolveBankInput } from '../input/steer.js';
import { createCameraDirector } from './cameraDirector.js';

export const BANK_TILT_ANGLE = 1.42;
export const BANK_TURN_BOOST = 1.32;
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _zAxis = new THREE.Vector3(0, 0, 1);
const _brakeOut = { dist: 0, speed: 0 };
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
  const boost = state.tickInput?.active ? state.tickInput.boost : keys.has('Space') ? 1 : state.padBoost || 0;
  const brake = state.tickInput?.active ? state.tickInput.brake : keys.has('KeyC') ? 1 : state.padBrake || 0;
  const boostAmt = state.boost > 2 ? clamp(boost, 0, 1) : 0;
  return { boostAmt, brakeAmt: boostAmt > 0.05 ? 0 : clamp(brake, 0, 1) };
}
export function createCameraRig(cfg) {
  const { state, kin, keys, arwing, arenas, outbox, getActiveScenery } = cfg;
  const getActiveBoss = cfg.getActiveBoss || (() => null);
  const getBossBackdrop = cfg.getBossBackdrop || (() => null);
  const { projectilePool, enemyPoolList, ringPoolList, debrisPool = null } = arenas;
  const cameraDirector = createCameraDirector({ state, kin, getActiveBoss });
  function savePrevState() {
    state.prevWorldScrollZ = state.worldScrollZ;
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
      activeScenery[i].prevPos.copy(activeScenery[i].currPos);
      activeScenery[i].wrappedThisTick = false;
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
  function computeThrustTargets(boostAmt, brakeAmt, baseCruise, perf, dt) {
    const regenMul = perf ? perf.boostRegenMul : 1;
    if (boostAmt > 0.05) {
      const maxBoost = perf ? 126 * perf.boostSpeedMul : 126;
      state.boost = Math.max(0, state.boost - (perf ? 26 * perf.boostDrainMul : 26) * boostAmt * dt);
      outbox.emit(SIM_EVENT.AUDIO_THRUST, boostAmt, 0);
      return {
        targetSpeed: lerp(baseCruise, maxBoost, boostAmt),
        boostOffsetZ: 2.0 * boostAmt,
        targetFocal: lerp(20, 16, boostAmt),
      };
    }
    if (brakeAmt > 0.05) {
      state.boost = Math.min(100, state.boost + 16 * regenMul * dt);
      outbox.emit(SIM_EVENT.AUDIO_THRUST, -0.4 * brakeAmt, 0);
      return {
        targetSpeed: lerp(baseCruise, 34, brakeAmt),
        boostOffsetZ: -1.2 * brakeAmt,
        targetFocal: lerp(20, 25, brakeAmt),
      };
    }
    state.boost = Math.min(100, state.boost + 18 * regenMul * dt);
    outbox.emit(SIM_EVENT.AUDIO_THRUST, 0.0, 0);
    return { targetSpeed: baseCruise, boostOffsetZ: 0, targetFocal: 20 };
  }
  function stepThrustAndSpeed(dt) {
    const perf = state.shipDamage?.perf;
    const baseCruise = perf ? 72 * perf.cruiseSpeedMul : 72;
    const cur = state.fsm.current;
    if (state.bossApproachActive && (cur === GAME_STATE.BOSS_APPROACH || cur === GAME_STATE.BOSS_REVEAL)) {
      state.wasBoosting = state.wasBraking = false;
      return stepAnchoredApproachThrust(dt, baseCruise);
    }
    const { boostAmt, brakeAmt } = readThrustControl(keys, state);
    if (boostAmt > 0.05 && !state.wasBoosting) outbox.emit(SIM_EVENT.AUDIO_BOOST);
    if (brakeAmt > 0.05 && !state.wasBraking) outbox.emit(SIM_EVENT.AUDIO_BRAKE);
    state.wasBoosting = boostAmt > 0.05;
    state.wasBraking = brakeAmt > 0.05;
    const { targetSpeed, boostOffsetZ, targetFocal } = computeThrustTargets(
      boostAmt,
      brakeAmt,
      baseCruise,
      perf,
      dt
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
    state.rollDuration = state.rollTimer = perf?.rollDuration ?? 0.42;
    state.rollCooldown = perf?.rollCooldown ?? 0.14;
    kin.shipVel.x += -rollDir * (perf?.rollImpulse ?? 14.5);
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
      const progress = 1.0 - state.rollTimer / (state.rollDuration || perf?.rollDuration || 0.42);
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
  function stepShipRig(dt) {
    const steer = resolveSteerInput(keys, state);
    const bankInput = resolveBankInput(keys, state);
    const perf = state.shipDamage?.perf;
    const floor = state.plateauY || 0;
    const bX = CORRIDOR_BOUNDS.boundX;
    const rawVx = steer.x * 26.0 * (perf ? perf.steerXMul : 1) + (perf ? perf.driftX : 0);
    const baseVx = applyBorderCushion(rawVx, kin.shipPos.x, -bX, bX, 2.8);
    const desVx = bankInput !== 0 && steer.x * -bankInput > 0 ? baseVx * BANK_TURN_BOOST : baseVx;
    const desVy = applyBorderCushion(
      steer.y * 19.5 * (perf ? perf.steerYMul : 1),
      kin.shipPos.y - floor,
      CORRIDOR_BOUNDS.minY,
      CORRIDOR_BOUNDS.maxY,
      2.6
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
    kin.shipPos.y = clamp(
      kin.shipPos.y + kin.shipVel.y * dt,
      floor + CORRIDOR_BOUNDS.minY,
      floor + CORRIDOR_BOUNDS.maxY
    );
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
      state.rollBufferTimer = 0.12;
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
