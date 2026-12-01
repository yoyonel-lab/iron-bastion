import * as THREE from 'three';
import { clamp, lerp, easeInOutCubic, stepCriticallyDampedSpring, perlin1D } from '../core/math.js';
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

function applyBorderCushion(val, pos, minBound, maxBound, cushion) {
  if (pos > maxBound - cushion && val > 0) {
    const t = clamp((maxBound - pos) / cushion, 0, 1);
    return val * t * t * (3 - 2 * t);
  }
  if (pos < minBound + cushion && val < 0) {
    const t = clamp((pos - minBound) / cushion, 0, 1);
    return val * t * t * (3 - 2 * t);
  }
  return val;
}

const _thrustParams = {
  baseCruise: 72,
  maxBoost: 126,
  drainRate: 26,
  regenMul: 1,
};

function resolveThrustParams(perf) {
  _thrustParams.baseCruise = perf ? 72 * perf.cruiseSpeedMul : 72;
  _thrustParams.maxBoost = perf ? 126 * perf.boostSpeedMul : 126;
  _thrustParams.drainRate = perf ? 26 * perf.boostDrainMul : 26;
  _thrustParams.regenMul = perf ? perf.boostRegenMul : 1;
  return _thrustParams;
}

function resolveThrustControl(keys, state) {
  if (state.tickInput?.active) return { boost: state.tickInput.boost, brake: state.tickInput.brake };
  return {
    boost: keys.has('Space') ? 1 : state.padBoost || 0,
    brake: keys.has('KeyC') ? 1 : state.padBrake || 0,
  };
}

const _brakeOut = { dist: 0, speed: 0 };

/**
 * Arwing thrust, steering kinematics, barrel roll animation, and critically-damped corridor camera rig.
 */
export function createCameraRig({
  state,
  kin,
  keys,
  arwing,
  arenas,
  outbox,
  getActiveScenery,
  getActiveBoss = () => null,
  getBossBackdrop = () => null,
}) {
  const { projectilePool, enemyPoolList, ringPoolList, debrisPool = null } = arenas;
  const cameraDirector = createCameraDirector({ state, kin, getActiveBoss });

  function savePrevState() {
    state.prevWorldScrollZ = state.worldScrollZ;
    const activeBoss = getActiveBoss();
    if (activeBoss?.root) {
      activeBoss.prevRootZ = activeBoss.currRootZ ?? activeBoss.root.position.z;
    }
    const bd = getBossBackdrop();
    if (bd?.userData && bd.userData.currZ !== undefined) {
      bd.userData.prevZ = bd.userData.currZ;
    }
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
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let i = 0; i < pool.activeCount; i++) {
        const e = pool.slots[pool.activeIndices[i]];
        e.prevPos.copy(e.currPos);
        e.prevQuat.copy(e.currQuat);
      }
    }
    for (let i = 0; i < projectilePool.activeCount; i++) {
      const p = projectilePool.slots[projectilePool.activeIndices[i]];
      p.prevPos.copy(p.currPos);
    }
    for (let pi = 0; pi < ringPoolList.length; pi++) {
      const pool = ringPoolList[pi];
      for (let i = 0; i < pool.activeCount; i++) {
        const r = pool.slots[pool.activeIndices[i]];
        r.prevPos.copy(r.currPos);
      }
    }
    if (debrisPool) {
      for (let i = 0; i < debrisPool.activeCount; i++) {
        const d = debrisPool.slots[debrisPool.activeIndices[i]];
        d.prevPos.copy(d.currPos);
        d.prevQuat.copy(d.currQuat);
      }
    }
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
    computeAnchoredBrakeProgress(
      state.bossRevealT ?? 1,
      state.bossRevealScrollRem,
      state.bossRevealEntrySpeed,
      BOSS_REVEAL_BRAKE_DUR,
      _brakeOut
    );
    const nextScroll = state.bossRevealStartScrollZ + _brakeOut.dist;
    const scrollDelta = Math.max(0, nextScroll - state.worldScrollZ);
    state.worldScrollZ = nextScroll;
    state.worldSpeed = _brakeOut.speed;
    const brakeCue = -0.35 * (1 - clamp(state.bossRevealT ?? 1, 0, 1));
    outbox.emit(SIM_EVENT.AUDIO_THRUST, brakeCue, 0);
    outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, 1, state.level);
    return { boostOffsetZ: 0, targetFocal: 21, scrollDelta };
  }

  function isAnchoredApproachPhase() {
    if (!state.bossApproachActive) return false;
    const cur = state.fsm.current;
    return cur === GAME_STATE.BOSS_APPROACH || cur === GAME_STATE.BOSS_REVEAL;
  }

  function stepThrustAndSpeed(dt) {
    const { baseCruise, maxBoost, drainRate, regenMul } = resolveThrustParams(state.shipDamage?.perf);
    if (isAnchoredApproachPhase()) {
      state.wasBoosting = false;
      state.wasBraking = false;
      return stepAnchoredApproachThrust(dt, baseCruise);
    }

    const ctrl = resolveThrustControl(keys, state);
    const boostAmt = state.boost > 2 ? clamp(ctrl.boost, 0, 1) : 0;
    const boosting = boostAmt > 0.05;
    const brakeAmt = boosting ? 0 : clamp(ctrl.brake, 0, 1);
    const braking = brakeAmt > 0.05;
    if (boosting && !state.wasBoosting) outbox.emit(SIM_EVENT.AUDIO_BOOST);
    if (braking && !state.wasBraking) outbox.emit(SIM_EVENT.AUDIO_BRAKE);
    state.wasBoosting = boosting;
    state.wasBraking = braking;

    let targetSpeed = baseCruise;
    let boostOffsetZ = 0;
    let targetFocal = 20;

    if (boosting) {
      targetSpeed = lerp(baseCruise, maxBoost, boostAmt);
      boostOffsetZ = 2.0 * boostAmt;
      targetFocal = lerp(20, 16, boostAmt);
      state.boost = Math.max(0, state.boost - drainRate * boostAmt * dt);
      outbox.emit(SIM_EVENT.AUDIO_THRUST, boostAmt, 0);
    } else if (braking) {
      targetSpeed = lerp(baseCruise, 34, brakeAmt);
      boostOffsetZ = -1.2 * brakeAmt;
      targetFocal = lerp(20, 25, brakeAmt);
      state.boost = Math.min(100, state.boost + 16 * regenMul * dt);
      outbox.emit(SIM_EVENT.AUDIO_THRUST, -0.4 * brakeAmt, 0);
    } else {
      state.boost = Math.min(100, state.boost + 18 * regenMul * dt);
      outbox.emit(SIM_EVENT.AUDIO_THRUST, 0.0, 0);
    }
    const prevSpeed = state.worldSpeed;
    state.worldSpeed = lerp(state.worldSpeed, targetSpeed, 1 - Math.exp(-7.5 * dt));
    kin.speedAcc = (state.worldSpeed - prevSpeed) / Math.max(dt, 1e-4);
    const phase = state.fsm.activePhase;
    if (phase === 1) state.worldScrollZ += state.worldSpeed * dt;
    outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, phase === 2 ? 1 : 0, state.level);
    return { boostOffsetZ, targetFocal };
  }

  function consumeRollBuffer(perf) {
    if (state.rollTimer > 0 || state.rollCooldown > 0) return;
    const rollDur = perf?.rollDuration ?? 0.42;
    const rollCd = perf?.rollCooldown ?? 0.14;
    const rollImp = perf?.rollImpulse ?? 14.5;
    state.rollBufferTimer = 0;
    state.rollDir = state.rollBufferDir || 1;
    state.rollDuration = rollDur;
    state.rollTimer = rollDur;
    state.rollCooldown = rollCd;
    kin.shipVel.x += -state.rollDir * rollImp;
    outbox.emit(SIM_EVENT.AUDIO_ROLL);
    outbox.emit(SIM_EVENT.HAPTIC_ROLL);
  }

  function stepShipRoll(dt, perf) {
    if (state.rollTimer > 0) {
      state.rollTimer = Math.max(0, state.rollTimer - dt);
      const rollDur = state.rollDuration || perf?.rollDuration || 0.42;
      const progress = 1.0 - state.rollTimer / rollDur;
      kin.rollAngle = state.rollDir * easeInOutCubic(progress) * Math.PI * 2;
      const flicker = perf && perf.lostGdiffs >= 2 ? 0.55 + 0.45 * Math.sin(state.simTime * 55) : 1;
      if (arwing?.hexMat) arwing.hexMat.opacity = Math.sin(progress * Math.PI) * 0.65 * flicker;
      if (arwing?.rollRibbon) arwing.rollRibbon.visible = state.rollTimer > 0;
    } else {
      kin.rollAngle = 0;
      if (arwing?.hexMat) arwing.hexMat.opacity = 0;
      if (arwing?.rollRibbon) arwing.rollRibbon.visible = false;
    }
    if (state.rollBufferTimer > 0) {
      state.rollBufferTimer = Math.max(0, state.rollBufferTimer - dt);
      consumeRollBuffer(perf);
    }
    kin.currRollQuat.setFromAxisAngle(_zAxis, kin.rollAngle);
  }

  function stepShipAttitude(dt, steer, bankInput, perf) {
    const turb = perf ? perf.turbulence : 0;
    const turbPitch = turb > 0 ? perlin1D(state.simTime * 11.3) * turb : 0;
    const turbBank = turb > 0 ? perlin1D(state.simTime * 13.7 + 41.2) * turb * 2.2 : 0;
    const bankBias = perf ? perf.bankBias : 0;
    const targetPitch = clamp(steer.y * 0.24 + kin.shipVel.y * 0.006 + turbPitch, -0.36, 0.36);
    const targetYaw = clamp(-steer.x * 0.24 - kin.shipVel.x * 0.004, -0.34, 0.34);
    const banking = bankInput !== 0 && state.rollTimer <= 0;
    const targetBank = banking
      ? clamp(bankInput * BANK_TILT_ANGLE + bankBias + turbBank, -1.52, 1.52)
      : clamp(-kin.shipVel.x * 0.024 - steer.x * 0.18 + bankBias + turbBank, -0.78, 0.78);
    const bankOmega = banking ? 13.5 : 10.5;
    kin.bankAcc = bankOmega * bankOmega * (targetBank - kin.bank) - 2 * bankOmega * kin.bankVel;
    [kin.pitch, kin.pitchVel] = stepCriticallyDampedSpring(kin.pitch, kin.pitchVel, targetPitch, 10.5, dt);
    [kin.yaw, kin.yawVel] = stepCriticallyDampedSpring(kin.yaw, kin.yawVel, targetYaw, 10.5, dt);
    [kin.bank, kin.bankVel] = stepCriticallyDampedSpring(kin.bank, kin.bankVel, targetBank, bankOmega, dt);
    _euler.set(kin.pitch, kin.yaw, kin.bank, 'YXZ');
    kin.currAttitudeQuat.setFromEuler(_euler);
  }

  function stepShipRig(dt) {
    const steer = resolveSteerInput(keys, state);
    const bankInput = resolveBankInput(keys, state);
    const perf = state.shipDamage?.perf;
    const baseFloor = state.plateauY || 0;
    const localY = kin.shipPos.y - baseFloor;
    const driftX = perf ? perf.driftX : 0;
    const steerXMul = perf ? perf.steerXMul : 1;
    const steerYMul = perf ? perf.steerYMul : 1;
    const dampingMul = perf ? perf.dampingMul : 1;
    const sameDirBank = bankInput !== 0 && steer.x * -bankInput > 0;
    const baseVx = applyBorderCushion(
      steer.x * 26.0 * steerXMul + driftX,
      kin.shipPos.x,
      -CORRIDOR_BOUNDS.boundX,
      CORRIDOR_BOUNDS.boundX,
      2.8
    );
    const desiredVx = sameDirBank ? baseVx * BANK_TURN_BOOST : baseVx;
    const desiredVy = applyBorderCushion(
      steer.y * 19.5 * steerYMul,
      localY,
      CORRIDOR_BOUNDS.minY,
      CORRIDOR_BOUNDS.maxY,
      2.6
    );
    const velAlpha = 1 - Math.exp(-9.5 * dampingMul * dt);
    const prevVx = kin.shipVel.x;
    const prevVy = kin.shipVel.y;
    kin.shipVel.x = lerp(kin.shipVel.x, desiredVx, velAlpha);
    kin.shipVel.y = lerp(kin.shipVel.y, desiredVy, velAlpha);
    const invDt = 1 / Math.max(dt, 1e-4);
    kin.shipAccX = (kin.shipVel.x - prevVx) * invDt;
    kin.shipAccY = (kin.shipVel.y - prevVy) * invDt;
    kin.shipPos.x = clamp(kin.shipPos.x + kin.shipVel.x * dt, -CORRIDOR_BOUNDS.boundX, CORRIDOR_BOUNDS.boundX);
    kin.shipPos.y = clamp(
      kin.shipPos.y + kin.shipVel.y * dt,
      baseFloor + CORRIDOR_BOUNDS.minY,
      baseFloor + CORRIDOR_BOUNDS.maxY
    );

    const aimJitter = perf ? perf.aimJitter : 0;
    const jitterYaw = aimJitter > 0 ? perlin1D(state.simTime * 9.7 + 17.5) * aimJitter : 0;
    const jitterPitch = aimJitter > 0 ? perlin1D(state.simTime * 10.9 + 53.1) * aimJitter : 0;
    const aimAlpha = 1 - Math.exp(-12 * dt);
    kin.aimYaw = lerp(
      kin.aimYaw,
      clamp(-steer.x * 0.34 - kin.shipVel.x * 0.004 + jitterYaw, -0.46, 0.46),
      aimAlpha
    );
    kin.aimPitch = lerp(
      kin.aimPitch,
      clamp(steer.y * 0.3 + kin.shipVel.y * 0.004 + jitterPitch, -0.42, 0.42),
      aimAlpha
    );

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
    const perf = state.shipDamage?.perf;
    const rollDur = perf?.rollDuration ?? 0.42;
    const rollCd = perf?.rollCooldown ?? 0.14;
    const rollImp = perf?.rollImpulse ?? 14.5;
    state.rollBufferTimer = 0;
    state.rollDir = rollDir;
    state.rollDuration = rollDur;
    state.rollTimer = rollDur;
    state.rollCooldown = rollCd;
    kin.shipVel.x += -rollDir * rollImp;
    outbox.emit(SIM_EVENT.AUDIO_ROLL);
    outbox.emit(SIM_EVENT.HAPTIC_ROLL);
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
