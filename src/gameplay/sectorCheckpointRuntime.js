// @ts-check
/**
 * Sector-boundary binary checkpoint capture and deterministic restore runtime.
 * @module gameplay/sectorCheckpointRuntime
 */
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
import { getLevel } from './levelLoader.js';
import { getV2RailRuntime } from '../core/v2RailBridge.js';

/** Fallback barrel-roll duration in seconds if checkpoint field is zero/unset. */
const DEFAULT_ROLL_DURATION_SEC = 0.42;
/** Default boss reveal entry speed in world units/s on checkpoint restore. */
const DEFAULT_REVEAL_ENTRY_SPEED = 72;
/** G-Ring spawn coordinates during Sector 2/3 STAGE_WARP replay alignment. */
const WARP_RING_Z = -62;
const WARP_RING_Y_L3 = 20.2;
const WARP_RING_Y_DEFAULT = 6.2;

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _zAxis = new THREE.Vector3(0, 0, 1);
const S_COPY =
  'simTime worldScrollZ worldSpeed score shield boost bombs weaponTier biomeMix jungleMix phaseInvulnTimer wasBoosting wasBraking rmbHeld rmbHoldTime fireCooldown fireHoldTime rollTimer rollDir rollCooldown rollBufferTimer rollBufferDir trauma traumaTime'.split(
    ' '
  );
const S_ZERO =
  'invulnTimer terrainInvulnTimer endScreenGuardTimer damageFlashTimer reticleHitTimer waveCursor ringCursor bossApproachTargetScrollZ bossRevealStartScrollZ bossRevealScrollRem lockedTargetGen bankTapTimer bankTapDir rollDeflectFlash'.split(
    ' '
  );
const K_COPY = 'pitch pitchVel yaw yawVel bank bankVel rollAngle'.split(' ');
const STAT_KEYS =
  'enemiesSpawned enemiesKilled ringsSpawned ringsCollected barbettesDestroyed gensDestroyed bossesDefeated bombsUsed deaths minShield'.split(
    ' '
  );
const EXTRA_STAT_KEYS =
  'deflects bossDeflects comboBonusPts deflectBonusPts noHitBonusPts unusedBombBonusPts damageTaken'.split(' ');

/**
 * Metadata returned after restoring a binary sector checkpoint.
 * @typedef {Object} RestoredCheckpointInfo
 * @property {number} tick
 * @property {number} level
 * @property {boolean} replayPrevLock
 * @property {any} bgm
 * @property {number} bytes
 */

/**
 * Sector checkpoint capture/restore controller.
 * @typedef {Object} SectorCheckpointRuntime
 * @property {(opts?: { tick?: number, replayPrevLock?: boolean, bgm?: any }) => Uint8Array} capture
 * @property {(bytes: Uint8Array | ArrayBuffer | string) => RestoredCheckpointInfo} restore
 */

function extractShipDamageFields(sd) {
  const hp = new Array(SHIP_PART_IDS.length);
  let mask = 0;
  for (let i = 0; i < SHIP_PART_IDS.length; i++) {
    const p = sd.parts[SHIP_PART_IDS[i]];
    hp[i] = Math.round(p.hp);
    if (p.detached) mask |= 1 << i;
  }
  return { shipPartHp: hp, shipDetachedMask: mask };
}

function applyShipDamageFields(sd, physicsEngine, hpArr, mask) {
  resetShipDamageState(sd);
  physicsEngine.resetShipParts();
  for (let i = 0; i < SHIP_PART_IDS.length; i++) {
    const id = SHIP_PART_IDS[i];
    const part = sd.parts[id];
    const det = (mask & (1 << i)) !== 0;
    part.detached = det;
    part.hp = det ? 0 : Math.min(part.maxHp, hpArr[i]);
    if (det) physicsEngine.setShipPartActive(id, false);
  }
  recomputeHandlingProfile(sd);
}

function applyStateScalars(state, snap) {
  for (const k of S_COPY) state[k] = snap[k];
  for (const k of S_ZERO) state[k] = 0;
  state.prevWorldScrollZ = snap.worldScrollZ;
  state.phaseTimer = snap.fsmState === GAME_STATE.STAGE_WARP ? FIXED_DT : 0;
  state.reticleHitKind = '';
  state.timeScale = state.bossRevealT = 1;
  state.bossApproachActive = false;
  state.bossRevealEntrySpeed = DEFAULT_REVEAL_ENTRY_SPEED;
  state.warpLinesBoost = snap.fsmState === GAME_STATE.STAGE_WARP ? 1 : 0;
  state.lockedTarget = null;
  state.rollDuration = snap.rollDuration || DEFAULT_ROLL_DURATION_SEC;
  state.comboKills = state.comboTimer = state.sectorDamageTaken = 0;
  state.comboMult = state.bestCombo = 1;
  state.checkpointPartialStats = true;
  state.sectorStartScore = snap.score;
  state.checkpoint = { level: snap.level, score: snap.score, weaponTier: snap.weaponTier, bombs: snap.bombs };
}

function applyKinematics(kin, snap) {
  kin.shipPos.set(snap.shipPosX, snap.shipPosY, 0);
  kin.shipPrevPos.copy(kin.shipPos);
  kin.shipVel.set(snap.shipVelX, snap.shipVelY, 0);
  kin.shipAccX = kin.shipAccY = kin.speedAcc = kin.bankAcc = 0;
  for (const k of K_COPY) kin[k] = snap[k];
  kin.currAttitudeQuat.setFromEuler(_euler.set(kin.pitch, kin.yaw, kin.bank, 'YXZ'));
  kin.prevAttitudeQuat.copy(kin.currAttitudeQuat);
  kin.currRollQuat.setFromAxisAngle(_zAxis, kin.rollAngle);
  kin.prevRollQuat.copy(kin.currRollQuat);
  kin.camShake.set(0, 0, 0);
  kin.camPrevShake.set(0, 0, 0);
  kin.shipJolt.set(0, 0, 0);
  kin.shipPrevJolt.set(0, 0, 0);
}

/**
 * Creates a deterministic capture/restore runtime for 192-byte sector-boundary checkpoints.
 * @param {Record<string, any>} cfg Simulation dependencies (`state`, `kin`, bosses, `arenas`, `sector`, `combat`, etc.).
 * @returns {SectorCheckpointRuntime}
 */
export function createSectorCheckpointRuntime(cfg) {
  const { state, kin, boss, canyonBoss, boaBoss, arenas, jungleSceneryList, extraSceneryLists = null } = cfg;
  const { outbox, physicsEngine, director, sector, combat, savePrevState } = cfg;
  function capture({ tick = 0, replayPrevLock = false, bgm = null } = {}) {
    const payload = {
      tick,
      level: state.level || 1,
      fsmState: state.fsm.current,
      ...getRngStates(state),
      shipPosX: kin.shipPos.x,
      shipPosY: kin.shipPos.y,
      shipVelX: kin.shipVel.x,
      shipVelY: kin.shipVel.y,
      rollDuration: state.rollDuration,
      replayPrevLock,
      ...extractShipDamageFields(state.shipDamage),
      damageVfxTimer: combat.getDamageVfxTimer(),
      runStats: state.runStats,
      bgm,
    };
    for (const k of S_COPY) payload[k] = state[k];
    for (const k of K_COPY) payload[k] = kin[k];
    return encodeSectorCheckpoint(payload);
  }
  const hideBackdropsAndBosses = () => {
    for (const b of [boss, canyonBoss, boaBoss]) {
      if (!b?.root) continue;
      b.root.visible = false;
      b.root.position.x = b.baseRootX ?? 0;
      b.root.position.y = b.baseRootY ?? 0;
      if (b.root.userData) {
        b.root.userData._ingressApplied = false;
        b.root.userData._anchoredInterpApplied = false;
      }
    }
    if (jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = false;
    if (extraSceneryLists) {
      for (const k of Object.keys(extraSceneryLists)) {
        if (extraSceneryLists[k]?.bossBackdrop) extraSceneryLists[k].bossBackdrop.visible = false;
      }
    }
  };
  function restore(bytes) {
    /** @type {Record<string, any>} */
    const snap = decodeSectorCheckpoint(/** @type {any} */ (bytes));
    director.cancel();
    arenas.resetDeterministic();
    combat.resetInternalState();
    sector.resetAllCorridorScenery();
    hideBackdropsAndBosses();
    outbox.clear();
    sector.applyBiomeTargets(snap.level, false);
    const lvlDef = getLevel(snap.level);
    state.v2Rail = getV2RailRuntime()?.createV2RailRuntime(lvlDef) ?? null;
    const basinY = lvlDef?.corridor?.plateauY ?? (snap.level === 3 ? CORRIDOR_BOUNDS.plateauY : 0);
    const floorY = state.v2Rail ? state.v2Rail.frame.floorY : basinY;
    if (lvlDef?.waterfall && basinY > 0) sector.resetJungleCorridor(basinY);
    else state.plateauY = state.prevPlateauY = basinY;
    resetCameraKinematics(kin, floorY);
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
      combat.spawnRing(0, snap.level === 3 ? WARP_RING_Y_L3 : WARP_RING_Y_DEFAULT, WARP_RING_Z, true);
      sector.stepScenery(FIXED_DT, snap.worldSpeed * FIXED_DT);
      combat.stepRings(FIXED_DT);
      outbox.clear();
    }
    for (const k of STAT_KEYS) state.runStats[k] = snap.runStats[k];
    for (const k of EXTRA_STAT_KEYS) state.runStats[k] = 0;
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
