import * as THREE from 'three';
import { createFsmState, syncStateFromFsm } from '../core/gameFsm.js';
import { resetCameraKinematics } from './cameraDirector.js';
import { createShipDamageState } from './shipDamage.js';

/** Pre-allocated flat mission telemetry counters (zero per-tick allocations). */
export function createRunStats() {
  return {
    enemiesSpawned: 0,
    enemiesKilled: 0,
    ringsSpawned: 0,
    ringsCollected: 0,
    barbettesDestroyed: 0,
    gensDestroyed: 0,
    bossesDefeated: 0,
    bombsUsed: 0,
    deaths: 0,
    minShield: 100,
  };
}

/** Resets `runStats` in place without allocating a new object. */
export function resetRunStats(stats) {
  if (!stats) return;
  stats.enemiesSpawned = 0;
  stats.enemiesKilled = 0;
  stats.ringsSpawned = 0;
  stats.ringsCollected = 0;
  stats.barbettesDestroyed = 0;
  stats.gensDestroyed = 0;
  stats.bossesDefeated = 0;
  stats.bombsUsed = 0;
  stats.deaths = 0;
  stats.minShield = 100;
}

/** Mutable mission state and kinematics snapshots (prev/curr for high-Hz alpha lerp). */
export function createGameState() {
  const state = {
    fsm: createFsmState(),
    session: null,
    sessionFrozen: false,
    rng: null,
    vfxRng: null,
    runSeed: 0,
    debrisBudgetMode: null,
    fixedVisualStep: false,
    tickInput: { active: false, sx: 0, sy: 0, bank: 0, boost: 0, brake: 0 },
    attractMode: false,
    runStats: createRunStats(),
    started: false,
    ended: false,
    dying: false,
    shipDestroyed: false,
    canRetrySector: false,
    endScreenGuardTimer: 0,
    level: 1,
    biomeMix: 0,
    targetBiomeMix: 0,
    jungleMix: 0,
    targetJungleMix: 0,
    plateauY: 0,
    phase: 1,
    phaseTimer: 0,
    phase1Duration: 50,
    simPaused: false,
    userPaused: false,
    debugClockPaused: false,
    debugSpeedMul: 1,
    debugThirdCamActive: false,
    debugBossIngressOff: false,
    simTime: 0,
    worldSpeed: 72,
    worldScrollZ: 0,
    prevWorldScrollZ: 0,
    score: 0,
    shield: 100,
    boost: 100,
    bombs: 3,
    weaponTier: 1,
    mouseAim: false,
    mouseX: 0,
    mouseY: 0,
    touchX: 0,
    touchY: 0,
    touchBank: 0,
    padX: 0,
    padY: 0,
    padBank: 0,
    padBoost: 0,
    padBrake: 0,
    padOrbitX: 0,
    padOrbitY: 0,
    padOrbitZoom: 0,
    gamepadFamily: 'xbox',
    autoFire: false,
    fireHeld: false,
    fireHoldTime: 0,
    fireCooldown: 0,
    rmbHeld: false,
    rmbHoldTime: 0,
    lockedTarget: null,
    lockedTargetGen: 0,
    rollTimer: 0,
    rollDuration: 0.42,
    rollDir: 1,
    rollCooldown: 0,
    rollBufferTimer: 0,
    rollBufferDir: 1,
    bankTapDir: 0,
    bankTapTimer: 0,
    rollDeflectFlash: 0,
    shipDamage: createShipDamageState(),
    wasBoosting: false,
    wasBraking: false,
    damageFlashTimer: 0,
    reticleHitTimer: 0,
    reticleHitKind: '',
    trauma: 0,
    traumaTime: 0,
    invulnTimer: 0,
    phaseInvulnTimer: 0,
    terrainInvulnTimer: 0,
    weaponsHold: false,
    waveCursor: 0,
    ringCursor: 0,
    transition: { active: false, seqId: null, t: 0, dur: 0 },
    cinematicCam: 'CHASE',
    timeScale: 1,
    bossRevealT: 1,
    bossApproachActive: false,
    bossApproachTargetScrollZ: 0,
    bossRevealStartScrollZ: 0,
    bossRevealEntrySpeed: 72,
    bossRevealScrollRem: 0,
    warpLinesBoost: 0,
    checkpoint: { level: 1, score: 0, weaponTier: 1, bombs: 3 },
    photoTargetIndex: 0,
    photoUiHidden: false,
    savedCamPos: new THREE.Vector3(),
    savedCamQuat: new THREE.Quaternion(),
    savedFocal: 20,
  };
  syncStateFromFsm(state);

  const kin = {
    shipPos: new THREE.Vector3(0, 6.5, 0),
    shipPrevPos: new THREE.Vector3(0, 6.5, 0),
    shipVel: new THREE.Vector3(0, 0, 0),
    shipAccX: 0,
    shipAccY: 0,
    speedAcc: 0,
    aimYaw: 0,
    aimPitch: 0,
    pitch: 0,
    pitchVel: 0,
    yaw: 0,
    yawVel: 0,
    bank: 0,
    bankVel: 0,
    bankAcc: 0,
    rollAngle: 0,
    deathRollVel: 0,
    deathYawVel: 0,
    deathPitchVel: 0,
    prevAttitudeQuat: new THREE.Quaternion(),
    currAttitudeQuat: new THREE.Quaternion(),
    prevRollQuat: new THREE.Quaternion(),
    currRollQuat: new THREE.Quaternion(),

    camPos: new THREE.Vector3(0, 8.8, 13.5),
    camPrevPos: new THREE.Vector3(0, 8.8, 13.5),
    camVel: new THREE.Vector3(0, 0, 0),
    lookPos: new THREE.Vector3(0, 7.4, -52.0),
    lookVel: new THREE.Vector3(0, 0, 0),
    camQuat: new THREE.Quaternion(),
    camPrevQuat: new THREE.Quaternion(),
    camRoll: 0,
    camRollVel: 0,
    camShake: new THREE.Vector3(),
    camPrevShake: new THREE.Vector3(),
    shipJolt: new THREE.Vector3(),
    shipPrevJolt: new THREE.Vector3(),
    focal: 20,
    prevFocal: 20,
    focalVel: 0,
  };
  resetCameraKinematics(kin, 0, 20);

  return {
    state,
    kin,
    keys: new Set(),
  };
}
