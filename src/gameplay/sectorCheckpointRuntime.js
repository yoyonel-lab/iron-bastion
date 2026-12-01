import * as THREE from 'three';
import { FIXED_DT } from '../core/math.js';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { GAME_STATE, syncStateFromFsm } from '../core/gameFsm.js';
import { getRngStates, restoreRngStates } from '../core/rng.js';
import {
  SECTOR_CHECKPOINT_BYTES,
  decodeSectorCheckpoint,
  encodeSectorCheckpoint,
} from '../core/sectorCheckpoint.js';
import { SHIP_PART_IDS, recomputeHandlingProfile, resetShipDamageState } from './shipDamage.js';
import { resetCameraKinematics } from './cameraDirector.js';

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _zAxis = new THREE.Vector3(0, 0, 1);

function extractShipDamageFields(shipDamage) {
  const hp = new Array(SHIP_PART_IDS.length);
  let mask = 0;
  for (let i = 0; i < SHIP_PART_IDS.length; i++) {
    const p = shipDamage.parts[SHIP_PART_IDS[i]];
    hp[i] = Math.round(p.hp);
    if (p.detached) mask |= 1 << i;
  }
  return { shipPartHp: hp, shipDetachedMask: mask };
}

function applyShipDamageFields(shipDamage, physicsEngine, hpArr, detachedMask) {
  resetShipDamageState(shipDamage);
  physicsEngine.resetShipParts();
  for (let i = 0; i < SHIP_PART_IDS.length; i++) {
    const id = SHIP_PART_IDS[i];
    const part = shipDamage.parts[id];
    const detached = (detachedMask & (1 << i)) !== 0;
    part.detached = detached;
    part.hp = detached ? 0 : Math.min(part.maxHp, hpArr[i]);
    if (detached) physicsEngine.setShipPartActive(id, false);
  }
  recomputeHandlingProfile(shipDamage);
}

function applyRunStats(dst, src) {
  dst.enemiesSpawned = src.enemiesSpawned;
  dst.enemiesKilled = src.enemiesKilled;
  dst.ringsSpawned = src.ringsSpawned;
  dst.ringsCollected = src.ringsCollected;
  dst.barbettesDestroyed = src.barbettesDestroyed;
  dst.gensDestroyed = src.gensDestroyed;
  dst.bossesDefeated = src.bossesDefeated;
  dst.bombsUsed = src.bombsUsed;
  dst.deaths = src.deaths;
  dst.minShield = src.minShield;
}

function applyStateScalars(state, snap) {
  state.simTime = snap.simTime;
  state.worldScrollZ = snap.worldScrollZ;
  state.prevWorldScrollZ = snap.worldScrollZ;
  state.worldSpeed = snap.worldSpeed;
  state.score = snap.score;
  state.shield = snap.shield;
  state.boost = snap.boost;
  state.bombs = snap.bombs;
  state.weaponTier = snap.weaponTier;
  state.biomeMix = snap.biomeMix;
  state.jungleMix = snap.jungleMix;
  state.phaseTimer = snap.fsmState === GAME_STATE.STAGE_WARP ? FIXED_DT : 0;
  state.phaseInvulnTimer = snap.phaseInvulnTimer;
  state.invulnTimer = 0;
  state.terrainInvulnTimer = 0;
  state.endScreenGuardTimer = 0;
  state.damageFlashTimer = 0;
  state.reticleHitTimer = 0;
  state.reticleHitKind = '';
  state.waveCursor = 0;
  state.ringCursor = 0;
  state.timeScale = 1;
  state.bossRevealT = 1;
  state.bossApproachActive = false;
  state.bossApproachTargetScrollZ = 0;
  state.bossRevealStartScrollZ = 0;
  state.bossRevealEntrySpeed = 72;
  state.bossRevealScrollRem = 0;
  state.warpLinesBoost = snap.fsmState === GAME_STATE.STAGE_WARP ? 1 : 0;
  state.wasBoosting = snap.wasBoosting;
  state.wasBraking = snap.wasBraking;
  state.rmbHeld = snap.rmbHeld;
  state.rmbHoldTime = snap.rmbHoldTime;
  state.lockedTarget = null;
  state.lockedTargetGen = 0;
  state.fireCooldown = snap.fireCooldown;
  state.fireHoldTime = snap.fireHoldTime;
  state.rollTimer = snap.rollTimer;
  state.rollDuration = snap.rollDuration || 0.42;
  state.rollDir = snap.rollDir;
  state.rollCooldown = snap.rollCooldown;
  state.rollBufferTimer = snap.rollBufferTimer;
  state.rollBufferDir = snap.rollBufferDir;
  state.bankTapTimer = 0;
  state.bankTapDir = 0;
  state.rollDeflectFlash = 0;
  state.trauma = snap.trauma;
  state.traumaTime = snap.traumaTime;
  state.checkpoint = {
    level: snap.level,
    score: snap.score,
    weaponTier: snap.weaponTier,
    bombs: snap.bombs,
  };
}

function applyKinematics(kin, snap) {
  kin.shipPos.set(snap.shipPosX, snap.shipPosY, 0);
  kin.shipPrevPos.copy(kin.shipPos);
  kin.shipVel.set(snap.shipVelX, snap.shipVelY, 0);
  kin.shipAccX = 0;
  kin.shipAccY = 0;
  kin.speedAcc = 0;
  kin.pitch = snap.pitch;
  kin.pitchVel = snap.pitchVel;
  kin.yaw = snap.yaw;
  kin.yawVel = snap.yawVel;
  kin.bank = snap.bank;
  kin.bankVel = snap.bankVel;
  kin.bankAcc = 0;
  kin.rollAngle = snap.rollAngle;
  _euler.set(kin.pitch, kin.yaw, kin.bank, 'YXZ');
  kin.currAttitudeQuat.setFromEuler(_euler);
  kin.prevAttitudeQuat.copy(kin.currAttitudeQuat);
  kin.currRollQuat.setFromAxisAngle(_zAxis, kin.rollAngle);
  kin.prevRollQuat.copy(kin.currRollQuat);
  kin.camShake.set(0, 0, 0);
  kin.camPrevShake.set(0, 0, 0);
  kin.shipJolt.set(0, 0, 0);
  kin.shipPrevJolt.set(0, 0, 0);
}

/**
 * Runtime capture & deterministic restoration of compact 192-byte sector-boundary mini-checkpoints.
 * Avoids heavy full-scene Option C serialization while preserving bit-for-bit parity across S1/S2/S3.
 */
export function createSectorCheckpointRuntime({
  state,
  kin,
  boss,
  canyonBoss,
  boaBoss,
  arenas,
  jungleSceneryList,
  outbox,
  physicsEngine,
  director,
  sector,
  combat,
  savePrevState,
}) {
  function hideAllBosses() {
    boss.root.visible = false;
    if (canyonBoss) canyonBoss.root.visible = false;
    if (boaBoss) boaBoss.root.visible = false;
    if (jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = false;
  }

  function capture({ tick = 0, replayPrevLock = false, bgm = null } = {}) {
    const { rngState, vfxRngState } = getRngStates(state);
    const { shipPartHp, shipDetachedMask } = extractShipDamageFields(state.shipDamage);
    return encodeSectorCheckpoint({
      tick,
      level: state.level || 1,
      fsmState: state.fsm.current,
      bombs: state.bombs,
      weaponTier: state.weaponTier,
      score: state.score,
      rngState,
      vfxRngState,
      simTime: state.simTime,
      worldScrollZ: state.worldScrollZ,
      worldSpeed: state.worldSpeed,
      shipPosX: kin.shipPos.x,
      shipPosY: kin.shipPos.y,
      shipVelX: kin.shipVel.x,
      shipVelY: kin.shipVel.y,
      shield: state.shield,
      boost: state.boost,
      biomeMix: state.biomeMix,
      jungleMix: state.jungleMix,
      pitch: kin.pitch,
      pitchVel: kin.pitchVel,
      yaw: kin.yaw,
      yawVel: kin.yawVel,
      bank: kin.bank,
      bankVel: kin.bankVel,
      rollAngle: kin.rollAngle,
      rollTimer: state.rollTimer,
      rollDuration: state.rollDuration,
      rollDir: state.rollDir,
      rollCooldown: state.rollCooldown,
      rollBufferTimer: state.rollBufferTimer,
      rollBufferDir: state.rollBufferDir,
      fireCooldown: state.fireCooldown,
      fireHoldTime: state.fireHoldTime,
      rmbHeld: state.rmbHeld,
      rmbHoldTime: state.rmbHoldTime,
      phaseInvulnTimer: state.phaseInvulnTimer,
      trauma: state.trauma,
      traumaTime: state.traumaTime,
      wasBoosting: state.wasBoosting,
      wasBraking: state.wasBraking,
      replayPrevLock,
      shipPartHp,
      shipDetachedMask,
      damageVfxTimer: combat.getDamageVfxTimer(),
      runStats: state.runStats,
      bgm,
    });
  }

  function restore(bytes) {
    const snap = decodeSectorCheckpoint(bytes);
    director.cancel();
    arenas.resetDeterministic();
    combat.resetInternalState();
    sector.resetAllCorridorScenery();
    hideAllBosses();
    outbox.clear();

    sector.applyBiomeTargets(snap.level, false);
    if (snap.level === 3) {
      sector.resetJungleCorridor(CORRIDOR_BOUNDS.plateauY);
      resetCameraKinematics(kin, CORRIDOR_BOUNDS.plateauY);
    } else {
      state.plateauY = 0;
      resetCameraKinematics(kin, 0);
    }
    sector.syncSceneryVisibility();

    state.fsm.prev = snap.level > 1 ? GAME_STATE.BOSS_DEFEATED : GAME_STATE.TITLE;
    state.fsm.current = snap.fsmState;
    state.fsm.stateTime = 0;
    state.fsm.activePhase = 1;
    state.fsm.returnState = null;
    syncStateFromFsm(state);

    applyStateScalars(state, snap);
    applyKinematics(kin, snap);
    applyShipDamageFields(state.shipDamage, physicsEngine, snap.shipPartHp, snap.shipDetachedMask);

    if (snap.fsmState === GAME_STATE.STAGE_WARP && (snap.level === 2 || snap.level === 3)) {
      combat.spawnRing(0, snap.level === 3 ? 20.2 : 6.2, -62, true);
      sector.stepScenery(FIXED_DT, snap.worldSpeed * FIXED_DT);
      combat.stepRings(FIXED_DT);
      outbox.clear();
    }

    applyRunStats(state.runStats, snap.runStats);
    combat.setDamageVfxTimer(snap.damageVfxTimer || 0);
    restoreRngStates(state, snap.rngState, snap.vfxRngState);
    savePrevState();

    return {
      tick: snap.tick,
      level: snap.level,
      replayPrevLock: snap.replayPrevLock,
      bgm: snap.bgm,
      bytes: SECTOR_CHECKPOINT_BYTES,
    };
  }

  return { capture, restore };
}
