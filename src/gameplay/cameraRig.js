import * as THREE from 'three';
import { clamp, lerp, easeInOutCubic, stepCriticallyDampedSpring, perlin1D } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { BOSS_REVEAL_BRAKE_DUR, computeAnchoredBrakeProgress } from '../core/bossApproach.js';
import { resolveSteerInput, resolveBankInput } from '../input/steer.js';

export const BANK_TILT_ANGLE = 1.42;
export const BANK_TURN_BOOST = 1.32;

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _quat = new THREE.Quaternion();
const _mat4 = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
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
    kin.camPrevPos.copy(kin.camPos);
    kin.camPrevQuat.copy(kin.camQuat);
    kin.camPrevShake?.copy(kin.camShake);
    kin.shipPrevJolt?.copy(kin.shipJolt);

    const activeScenery = getActiveScenery();
    activeScenery.prevScrollPhaseZ = activeScenery.scrollPhaseZ || 0;
    for (let i = 0; i < activeScenery.length; i++) {
      activeScenery[i].prevPos.copy(activeScenery[i].currPos);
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

    const rawBoost = keys.has('Space') ? 1 : state.padBoost || 0;
    const boostAmt = state.boost > 2 ? clamp(rawBoost, 0, 1) : 0;
    const boosting = boostAmt > 0.05;
    const brakeAmt = boosting ? 0 : clamp(keys.has('KeyC') ? 1 : state.padBrake || 0, 0, 1);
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
    const baseVx = applyBorderCushion(steer.x * 26.0 * steerXMul + driftX, kin.shipPos.x, -26, 26, 2.8);
    const desiredVx = sameDirBank ? baseVx * BANK_TURN_BOOST : baseVx;
    const desiredVy = applyBorderCushion(steer.y * 19.5 * steerYMul, localY, 2.2, 20.5, 2.6);
    const velAlpha = 1 - Math.exp(-9.5 * dampingMul * dt);
    const prevVx = kin.shipVel.x;
    const prevVy = kin.shipVel.y;
    kin.shipVel.x = lerp(kin.shipVel.x, desiredVx, velAlpha);
    kin.shipVel.y = lerp(kin.shipVel.y, desiredVy, velAlpha);
    const invDt = 1 / Math.max(dt, 1e-4);
    kin.shipAccX = (kin.shipVel.x - prevVx) * invDt;
    kin.shipAccY = (kin.shipVel.y - prevVy) * invDt;
    kin.shipPos.x = clamp(kin.shipPos.x + kin.shipVel.x * dt, -26, 26);
    kin.shipPos.y = clamp(kin.shipPos.y + kin.shipVel.y * dt, baseFloor + 2.2, baseFloor + 20.5);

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

  function stepCameraShake(dt) {
    if (state.trauma > 0.001) {
      state.traumaTime += dt * 26.0;
      const tAmp = Math.min(1, state.trauma * 1.45);
      const tSq = tAmp * tAmp;
      const maxRad = 0.031416;
      const pitch = perlin1D(state.traumaTime) * maxRad * tSq;
      const yaw = perlin1D(state.traumaTime + 19.3) * maxRad * tSq;
      const roll = perlin1D(state.traumaTime + 47.1) * maxRad * tSq;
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
      state.trauma = Math.max(0, state.trauma - 1.35 * dt);
      return { pitch, yaw, roll };
    }
    kin.camShake?.set(0, 0, 0);
    kin.shipJolt?.multiplyScalar(Math.exp(-18 * dt));
    return { pitch: 0, yaw: 0, roll: 0 };
  }

  function applyCameraPoseAndTrauma(dt, targetFocal) {
    const sympRoll = clamp(kin.bank * 0.055, -0.078, 0.078);
    [kin.camRoll, kin.camRollVel] = stepCriticallyDampedSpring(kin.camRoll, kin.camRollVel, sympRoll, 6.0, dt);

    const trauma = stepCameraShake(dt);

    _mat4.lookAt(kin.camPos, kin.lookPos, _up);
    kin.camQuat.setFromRotationMatrix(_mat4);
    _euler.set(trauma.pitch, trauma.yaw, kin.camRoll + trauma.roll, 'YXZ');
    _quat.setFromEuler(_euler);
    kin.camQuat.multiply(_quat);

    [kin.focal, kin.focalVel] = stepCriticallyDampedSpring(kin.focal, kin.focalVel, targetFocal, 5.5, dt);
  }

  function stepCorridorCamera(dt, boostOffsetZ, targetFocal) {
    const baseFloor = state.plateauY || 0;
    const localY = kin.shipPos.y - baseFloor;
    const diveSlope = baseFloor > 0.2 && baseFloor < 13.8 ? Math.sin((baseFloor / 14.0) * Math.PI) : 0;
    const isOrbitBoss = getStateCaps(state.fsm.current).cameraMode === 'ORBIT_BOSS';
    const camTargetX = isOrbitBoss ? 14.0 : kin.shipPos.x * 0.56;
    const camTargetY = isOrbitBoss ? baseFloor + 11.0 : baseFloor + 8.8 + (localY - 6.5) * 0.68 + diveSlope * 1.4;
    const camTargetZ = isOrbitBoss ? -12.0 : 13.5 + boostOffsetZ;
    [kin.camPos.x, kin.camVel.x] = stepCriticallyDampedSpring(kin.camPos.x, kin.camVel.x, camTargetX, 7.0, dt);
    [kin.camPos.y, kin.camVel.y] = stepCriticallyDampedSpring(kin.camPos.y, kin.camVel.y, camTargetY, 7.0, dt);
    [kin.camPos.z, kin.camVel.z] = stepCriticallyDampedSpring(kin.camPos.z, kin.camVel.z, camTargetZ, 7.0, dt);

    const lookTargetX = isOrbitBoss ? 0.0 : kin.shipPos.x * 0.42;
    const lookTargetY = isOrbitBoss ? baseFloor + 6.5 : baseFloor + 7.4 + (localY - 6.5) * 0.55 - diveSlope * 3.2;
    const activeBoss = isOrbitBoss && state.bossApproachActive ? getActiveBoss() : null;
    const bossLookZ = activeBoss ? clamp(activeBoss.currRootZ ?? activeBoss.root.position.z, -135, -58) : -58.0;
    const lookTargetZ = isOrbitBoss ? bossLookZ : -52.0;
    [kin.lookPos.x, kin.lookVel.x] = stepCriticallyDampedSpring(
      kin.lookPos.x,
      kin.lookVel.x,
      lookTargetX,
      8.5,
      dt
    );
    [kin.lookPos.y, kin.lookVel.y] = stepCriticallyDampedSpring(
      kin.lookPos.y,
      kin.lookVel.y,
      lookTargetY,
      8.5,
      dt
    );
    [kin.lookPos.z, kin.lookVel.z] = stepCriticallyDampedSpring(
      kin.lookPos.z,
      kin.lookVel.z,
      lookTargetZ,
      8.5,
      dt
    );
    applyCameraPoseAndTrauma(dt, targetFocal);
  }

  function stepDeathCamera(dt) {
    const baseFloor = state.plateauY || 0;
    const camTargetX = kin.shipPos.x * 0.35;
    const camTargetY = Math.max(baseFloor + 7.5, kin.shipPos.y + 3.2);
    const camTargetZ = 18.5;
    [kin.camPos.x, kin.camVel.x] = stepCriticallyDampedSpring(kin.camPos.x, kin.camVel.x, camTargetX, 3.6, dt);
    [kin.camPos.y, kin.camVel.y] = stepCriticallyDampedSpring(kin.camPos.y, kin.camVel.y, camTargetY, 3.6, dt);
    [kin.camPos.z, kin.camVel.z] = stepCriticallyDampedSpring(kin.camPos.z, kin.camVel.z, camTargetZ, 3.2, dt);

    [kin.lookPos.x, kin.lookVel.x] = stepCriticallyDampedSpring(
      kin.lookPos.x,
      kin.lookVel.x,
      kin.shipPos.x,
      6.5,
      dt
    );
    [kin.lookPos.y, kin.lookVel.y] = stepCriticallyDampedSpring(
      kin.lookPos.y,
      kin.lookVel.y,
      kin.shipPos.y,
      6.5,
      dt
    );
    [kin.lookPos.z, kin.lookVel.z] = stepCriticallyDampedSpring(
      kin.lookPos.z,
      kin.lookVel.z,
      kin.shipPos.z,
      6.5,
      dt
    );
    applyCameraPoseAndTrauma(dt, 24);
  }

  function stepEndedCamera(dt) {
    const baseFloor = state.plateauY || 0;
    if (state.fsm.current === GAME_STATE.GAME_OVER) {
      const camX = kin.shipPos.x * 0.35 + Math.sin(state.simTime * 0.22) * 0.45;
      const camY = Math.max(baseFloor + 8.5, kin.shipPos.y + 4.5);
      const camZ = 19.0;
      [kin.camPos.x, kin.camVel.x] = stepCriticallyDampedSpring(kin.camPos.x, kin.camVel.x, camX, 2.0, dt);
      [kin.camPos.y, kin.camVel.y] = stepCriticallyDampedSpring(kin.camPos.y, kin.camVel.y, camY, 2.0, dt);
      [kin.camPos.z, kin.camVel.z] = stepCriticallyDampedSpring(kin.camPos.z, kin.camVel.z, camZ, 2.0, dt);
      [kin.lookPos.x, kin.lookVel.x] = stepCriticallyDampedSpring(
        kin.lookPos.x,
        kin.lookVel.x,
        kin.shipPos.x * 0.6,
        2.4,
        dt
      );
      [kin.lookPos.y, kin.lookVel.y] = stepCriticallyDampedSpring(
        kin.lookPos.y,
        kin.lookVel.y,
        baseFloor + 2.8,
        2.4,
        dt
      );
      [kin.lookPos.z, kin.lookVel.z] = stepCriticallyDampedSpring(
        kin.lookPos.z,
        kin.lookVel.z,
        kin.shipPos.z - 8.0,
        2.4,
        dt
      );
      applyCameraPoseAndTrauma(dt, 23);
      return;
    }
    const sway = Math.sin(state.simTime * 0.25) * 3.5;
    [kin.camPos.x, kin.camVel.x] = stepCriticallyDampedSpring(kin.camPos.x, kin.camVel.x, sway, 1.8, dt);
    [kin.camPos.y, kin.camVel.y] = stepCriticallyDampedSpring(
      kin.camPos.y,
      kin.camVel.y,
      baseFloor + 11.2,
      1.8,
      dt
    );
    [kin.camPos.z, kin.camVel.z] = stepCriticallyDampedSpring(kin.camPos.z, kin.camVel.z, 19.0, 1.8, dt);

    [kin.lookPos.x, kin.lookVel.x] = stepCriticallyDampedSpring(kin.lookPos.x, kin.lookVel.x, sway * 0.3, 2.2, dt);
    [kin.lookPos.y, kin.lookVel.y] = stepCriticallyDampedSpring(
      kin.lookPos.y,
      kin.lookVel.y,
      baseFloor + 6.0,
      2.2,
      dt
    );
    [kin.lookPos.z, kin.lookVel.z] = stepCriticallyDampedSpring(kin.lookPos.z, kin.lookVel.z, -52.0, 2.2, dt);
    applyCameraPoseAndTrauma(dt, 22);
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
    stepCorridorCamera,
    stepDeathCamera,
    stepEndedCamera,
    triggerBarrelRoll,
  };
}
