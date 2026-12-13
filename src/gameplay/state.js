import * as THREE from 'three';
import { createFsmState, syncStateFromFsm } from '../core/gameFsm.js';
import { resetCameraKinematics } from './cameraDirector.js';
import { createShipDamageState } from './shipDamage.js';

const STAT_0 =
  'enemiesSpawned enemiesKilled ringsSpawned ringsCollected barbettesDestroyed gensDestroyed bossesDefeated bombsUsed deaths'.split(
    ' '
  );
const S_0 =
  'runSeed endScreenGuardTimer biomeMix targetBiomeMix jungleMix targetJungleMix plateauY phaseTimer simTime worldScrollZ prevWorldScrollZ score mouseX mouseY touchX touchY touchBank padX padY padBank padBoost padBrake padOrbitX padOrbitY padOrbitZoom fireHoldTime fireCooldown rmbHoldTime lockedTargetGen rollTimer rollCooldown rollBufferTimer bankTapDir bankTapTimer rollDeflectFlash damageFlashTimer reticleHitTimer trauma traumaTime invulnTimer phaseInvulnTimer terrainInvulnTimer waveCursor ringCursor bossApproachTargetScrollZ bossRevealStartScrollZ bossRevealScrollRem warpLinesBoost photoTargetIndex'.split(
    ' '
  );
const S_F =
  'sessionFrozen fixedVisualStep attractMode started ended dying shipDestroyed canRetrySector simPaused userPaused debugClockPaused debugThirdCamActive debugBossIngressOff mouseAim autoFire fireHeld rmbHeld wasBoosting wasBraking weaponsHold bossApproachActive photoUiHidden'.split(
    ' '
  );
const S_N = 'session rng vfxRng debrisBudgetMode lockedTarget'.split(' ');
const K_0 =
  'shipAccX shipAccY speedAcc aimYaw aimPitch pitch pitchVel yaw yawVel bank bankVel bankAcc rollAngle deathRollVel deathYawVel deathPitchVel camRoll camRollVel focalVel'.split(
    ' '
  );
const K_V0 = 'shipVel camVel lookVel camShake camPrevShake shipJolt shipPrevJolt'.split(' ');
const K_Q = 'prevAttitudeQuat currAttitudeQuat prevRollQuat currRollQuat camQuat camPrevQuat'.split(' ');
export function resetRunStats(stats) {
  if (!stats) return stats;
  for (const k of STAT_0) stats[k] = 0;
  stats.minShield = 100;
  return stats;
}
export const createRunStats = () => resetRunStats({});
export function createGameState() {
  const state = {
    fsm: createFsmState(),
    tickInput: { active: false, sx: 0, sy: 0, bank: 0, boost: 0, brake: 0 },
    runStats: createRunStats(),
    level: 1,
    phase: 1,
    phase1Duration: 50,
    debugSpeedMul: 1,
    worldSpeed: 72,
    shield: 100,
    boost: 100,
    bombs: 3,
    weaponTier: 1,
    gamepadFamily: 'xbox',
    gamepadGeneric: false,
    rollDuration: 0.42,
    rollDir: 1,
    rollBufferDir: 1,
    shipDamage: createShipDamageState(),
    reticleHitKind: '',
    transition: { active: false, seqId: null, t: 0, dur: 0 },
    cinematicCam: 'CHASE',
    timeScale: 1,
    bossRevealT: 1,
    bossRevealEntrySpeed: 72,
    checkpoint: { level: 1, score: 0, weaponTier: 1, bombs: 3 },
    savedCamPos: new THREE.Vector3(),
    savedCamQuat: new THREE.Quaternion(),
    savedFocal: 20,
  };
  for (const k of S_0) state[k] = 0;
  for (const k of S_F) state[k] = false;
  for (const k of S_N) state[k] = null;
  syncStateFromFsm(state);
  const kin = {
    shipPos: new THREE.Vector3(0, 6.5, 0),
    shipPrevPos: new THREE.Vector3(0, 6.5, 0),
    camPos: new THREE.Vector3(0, 8.8, 13.5),
    camPrevPos: new THREE.Vector3(0, 8.8, 13.5),
    lookPos: new THREE.Vector3(0, 7.4, -52.0),
    focal: 20,
    prevFocal: 20,
  };
  for (const k of K_0) kin[k] = 0;
  for (const k of K_V0) kin[k] = new THREE.Vector3();
  for (const k of K_Q) kin[k] = new THREE.Quaternion();
  resetCameraKinematics(kin, 0, 20);
  return { state, kin, keys: new Set() };
}
