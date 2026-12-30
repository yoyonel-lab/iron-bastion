// @ts-check
/**
 * Mutable simulation state and kinematic bundle factory.
 * @module gameplay/state
 */
import * as THREE from 'three';
import { createFsmState, syncStateFromFsm } from '../core/gameFsm.js';
import { resetCameraKinematics } from './cameraDirector.js';
import { createShipDamageState } from './shipDamage.js';

/** Initial player shield and boost percentage (0–100). */
const INITIAL_GAUGE_PCT = 100;
/** Default corridor cruise speed in world units/s. */
const DEFAULT_WORLD_SPEED = 72;
/** Default phase-1 corridor duration in seconds. */
const DEFAULT_PHASE1_DURATION_SEC = 50;
/** Initial player nova bomb stock. */
const INITIAL_BOMBS = 3;
/** Default barrel-roll duration in seconds. */
const DEFAULT_ROLL_DURATION_SEC = 0.42;
/** Default camera focal length in millimeters. */
const DEFAULT_CAMERA_FOCAL_MM = 20;
/** Initial Arwing spawn height above floor in world units. */
const INITIAL_SHIP_Y = 6.5;

const STAT_0 =
  'enemiesSpawned enemiesKilled ringsSpawned ringsCollected barbettesDestroyed gensDestroyed bossesDefeated bombsUsed deaths deflects bossDeflects comboBonusPts deflectBonusPts noHitBonusPts unusedBombBonusPts damageTaken'.split(
    ' '
  );
const S_0 =
  'runSeed endScreenGuardTimer biomeMix targetBiomeMix jungleMix targetJungleMix plateauY prevPlateauY phaseTimer simTime worldScrollZ prevWorldScrollZ score comboKills comboTimer sectorDamageTaken sectorStartScore mouseX mouseY touchX touchY touchBank padX padY padBank padBoost padBrake padOrbitX padOrbitY padOrbitZoom fireHoldTime fireCooldown rmbHoldTime lockedTargetGen rollTimer rollCooldown rollBufferTimer bankTapDir bankTapTimer rollDeflectFlash damageFlashTimer reticleHitTimer trauma traumaTime invulnTimer phaseInvulnTimer terrainInvulnTimer waveCursor ringCursor bossApproachTargetScrollZ bossRevealStartScrollZ bossRevealScrollRem warpLinesBoost photoTargetIndex photoRollDeg'.split(
    ' '
  );
const S_F =
  'sessionFrozen fixedVisualStep attractMode takeoverMode started ended dying shipDestroyed canRetrySector simPaused userPaused debugClockPaused debugThirdCamActive debugBossIngressOff mouseAim autoFire fireHeld rmbHeld wasBoosting wasBraking weaponsHold bossApproachActive photoUiHidden'.split(
    ' '
  );
const S_N = 'session rng vfxRng debrisBudgetMode lockedTarget v2Rail'.split(' ');
const K_0 =
  'shipAccX shipAccY speedAcc aimYaw aimPitch pitch pitchVel yaw yawVel bank bankVel bankAcc rollAngle deathRollVel deathYawVel deathPitchVel camRoll camRollVel focalVel'.split(
    ' '
  );
const K_V0 = 'shipVel camVel lookVel camShake camPrevShake shipJolt shipPrevJolt'.split(' ');
const K_Q = 'prevAttitudeQuat currAttitudeQuat prevRollQuat currRollQuat camQuat camPrevQuat'.split(' ');

/**
 * Per-run telemetry counters accumulated during a mission.
 * @typedef {Object} RunStats
 * @property {number} enemiesSpawned
 * @property {number} enemiesKilled
 * @property {number} ringsSpawned
 * @property {number} ringsCollected
 * @property {number} barbettesDestroyed
 * @property {number} gensDestroyed
 * @property {number} bossesDefeated
 * @property {number} bombsUsed
 * @property {number} deaths
 * @property {number} deflects
 * @property {number} bossDeflects
 * @property {number} comboBonusPts
 * @property {number} deflectBonusPts
 * @property {number} noHitBonusPts
 * @property {number} unusedBombBonusPts
 * @property {number} damageTaken
 * @property {number} minShield Minimum shield percentage observed during the run.
 */

/**
 * Resets all counters on an existing run-stats object in place (zero-GC).
 * @param {Partial<RunStats> | null | undefined} stats Target stats object to reset.
 * @returns {RunStats | null | undefined} The mutated stats object, or falsy input as-is.
 */
export function resetRunStats(stats) {
  if (!stats) return /** @type {null | undefined} */ (stats);
  for (const k of STAT_0) stats[k] = 0;
  stats.minShield = INITIAL_GAUGE_PCT;
  return /** @type {RunStats} */ (stats);
}

/**
 * Allocates a fresh initialized run-stats object.
 * @returns {RunStats}
 */
const createRunStats = () => /** @type {RunStats} */ (resetRunStats({}));

/**
 * Creates the authoritative simulation `state`, `kin` (interpolated kinematics), and `keys` set.
 * @returns {{ state: import('../core/types.js').SimState & Record<string, any>, kin: Record<string, any>, keys: Set<string> }}
 */
export function createGameState() {
  /** @type {import('../core/types.js').SimState & Record<string, any>} */
  const state = {
    fsm: createFsmState(),
    tickInput: { active: false, sx: 0, sy: 0, bank: 0, boost: 0, brake: 0 },
    runStats: createRunStats(),
    level: 1,
    phase: 1,
    phase1Duration: DEFAULT_PHASE1_DURATION_SEC,
    debugSpeedMul: 1,
    worldSpeed: DEFAULT_WORLD_SPEED,
    shield: INITIAL_GAUGE_PCT,
    boost: INITIAL_GAUGE_PCT,
    bombs: INITIAL_BOMBS,
    weaponTier: 1,
    comboMult: 1,
    bestCombo: 1,
    gamepadFamily: 'xbox',
    gamepadGeneric: false,
    rollDuration: DEFAULT_ROLL_DURATION_SEC,
    rollDir: 1,
    rollBufferDir: 1,
    shipDamage: createShipDamageState(),
    reticleHitKind: '',
    transition: { active: false, seqId: null, t: 0, dur: 0 },
    cinematicCam: 'CHASE',
    timeScale: 1,
    bossRevealT: 1,
    bossRevealEntrySpeed: DEFAULT_WORLD_SPEED,
    checkpoint: { level: 1, score: 0, weaponTier: 1, bombs: INITIAL_BOMBS },
    savedCamPos: new THREE.Vector3(),
    savedCamQuat: new THREE.Quaternion(),
    savedFocal: DEFAULT_CAMERA_FOCAL_MM,
    photoFocalMm: 40,
  };
  for (const k of S_0) state[k] = 0;
  for (const k of S_F) state[k] = false;
  for (const k of S_N) state[k] = null;
  syncStateFromFsm(/** @type {any} */ (state));
  /** @type {Record<string, any>} */
  const kin = {
    shipPos: new THREE.Vector3(0, INITIAL_SHIP_Y, 0),
    shipPrevPos: new THREE.Vector3(0, INITIAL_SHIP_Y, 0),
    shipLocal: { s: 0, u: 0, v: INITIAL_SHIP_Y },
    camPos: new THREE.Vector3(0, 8.8, 13.5),
    camPrevPos: new THREE.Vector3(0, 8.8, 13.5),
    lookPos: new THREE.Vector3(0, 7.4, -52.0),
    focal: DEFAULT_CAMERA_FOCAL_MM,
    prevFocal: DEFAULT_CAMERA_FOCAL_MM,
  };
  for (const k of K_0) kin[k] = 0;
  for (const k of K_V0) kin[k] = new THREE.Vector3();
  for (const k of K_Q) kin[k] = new THREE.Quaternion();
  resetCameraKinematics(kin, 0, DEFAULT_CAMERA_FOCAL_MM);
  return { state, kin, keys: new Set() };
}
