// @ts-check
/**
 * Mission lifecycle director: start, retry, sector transitions, boss arena staging, and end-mission flows.
 * @module gameplay/missionDirector
 */
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE, GAME_EVENT } from '../core/gameFsm.js';
import { RUN_MODE, resolveRunMode } from '../core/transitionContract.js';
import { ANCHORED_BOSS_APPROACH_DIST } from '../core/bossApproach.js';
import { stepBoaKinematics } from '../physics/boaKinematics.js';
import { spawnLevel2Wave, spawnLevel3Wave } from './patterns.js';
import { resetShipDamageState } from './shipDamage.js';
import { resetCameraKinematics } from './cameraDirector.js';
import { resetRunStats } from './state.js';

/** Post-end-screen input guard duration in seconds. */
const END_SCREEN_GUARD_SEC = 0.45;
/** Score awarded upon defeating a sector boss. */
const BOSS_VICTORY_SCORE = 5000;
/** Shield bonus and phase invulnerability durations (s) at sector entry / boss start. */
const SECTOR_CLEAR_SHIELD_BONUS = 35;
const SECTOR_ADVANCE_INVULN_SEC = 3.0;
const MISSION_START_INVULN_SEC = 2.5;
const BOSS_DIRECT_INVULN_SEC = 1.5;
/** Default Goliath airborne base hover Y in world units. */
const GOLIATH_BASE_Y = 9.8;
/** Default cruise speed and camera focal length on fresh run start. */
const INITIAL_WORLD_SPEED = 72;
const INITIAL_CAMERA_FOCAL_MM = 20;

const _vA = new THREE.Vector3();
const LVL3_H = new Set(['#level3', '#amazon', '#jungle', '#guyane', '#boss3', '#boa']);
const LVL2_H = new Set(['#level2', '#canyon', '#boss2']);
const BOSS_H = new Set(['#boss', '#boss2', '#boss3', '#boa']);
const SAN_S0 =
  'endScreenGuardTimer invulnTimer phaseInvulnTimer terrainInvulnTimer trauma damageFlashTimer rollTimer rollBufferTimer bankTapTimer bankTapDir rollDeflectFlash padBank touchBank rmbHoldTime lockedTargetGen'.split(
    ' '
  );
const SAN_K0 = 'rollAngle pitch pitchVel yaw yawVel bank bankVel'.split(' ');
const SAN_QUATS = ['currAttitudeQuat', 'prevAttitudeQuat', 'currRollQuat', 'prevRollQuat'];
const SAN_VECS = ['camShake', 'camPrevShake', 'shipJolt', 'shipPrevJolt'];
const FRESH_S0 =
  'simTime traumaTime fireCooldown fireHoldTime reticleHitTimer phaseTimer worldScrollZ prevWorldScrollZ bossApproachTargetScrollZ bossRevealStartScrollZ bossRevealScrollRem warpLinesBoost score waveCursor ringCursor'.split(
    ' '
  );
/** @type {Record<number, [string, string, number]>} */
const SECTOR_ENTRY = {
  2: [
    'Iron Bastion down! Entering Red Canyon river sector — watch for ground crawlers and rock spires!',
    '#57e6ff',
    6.2,
  ],
  3: [
    'Goliath crushed! Climbing onto the Guiana Amazon plateau — brace for the great waterfall drop!',
    '#44f59a',
    20.2,
  ],
};
/** @type {Record<number, [number, string, string]>} */
const START_COMMS = {
  1: [4.4, 'All wings report in! Thread the oil-rig legs and watch for X-Foils!', '#57e6ff'],
  2: [4.6, 'Entering Red Canyon river! Dodge the sandstone spires and intercept ground crawlers!', '#57e6ff'],
  3: [4.6, 'Entering Guiana Amazon plateau! Skim the emerald canopy and brace for the waterfall drop!', '#44f59a'],
};
const setBossZ = (b, z) => ((b.currRootZ = b.prevRootZ = b.root.position.z = z), b);
const setBackdropZ = (bd, z) => (bd.userData.currZ = bd.userData.prevZ = bd.position.z = z);

/**
 * Mission director public API.
 * @typedef {Object} MissionDirector
 * @property {() => void} fleeActiveEnemies
 * @property {() => void} releaseAllRings
 * @property {(lvl: number) => any} prepareAnchoredBossApproach
 * @property {() => any} revealAnchoredBoa
 * @property {(lvl: number, releaseEnemies?: boolean) => any} spawnBossForPhase2
 * @property {(nextState: string) => void} performVictoryAdvance
 * @property {() => void} triggerBossVictory
 * @property {(victory: boolean, showRetry?: boolean) => void} finalizeEndMission
 * @property {() => void} enterLevel2
 * @property {() => void} enterLevel3
 * @property {(levelOverride?: number) => void} enterPhase2Boss
 * @property {(levelOverride?: number) => void} startBossReveal
 * @property {(options?: boolean | { startLevel?: number, jumpToBoss?: boolean }) => void} startMission
 * @property {() => void} retrySector
 */

/**
 * Creates the mission director orchestrating mission start, retry, sector warps, and boss encounters.
 * @param {Record<string, any>} cfg Mission dependencies (`state`, `kin`, `fsm`, bosses, `arenas`, scenery lists, `orbitControls`, `outbox`, `director`, `sector`, `bossSys`, `combat`, `getActiveBoss`, `resolveLocationHash`).
 * @returns {MissionDirector}
 */
export function createMissionDirector(cfg) {
  const { state, kin, fsm, boss, canyonBoss, boaBoss, arenas, canyonSceneryList, jungleSceneryList } = cfg;
  const { orbitControls, outbox, physicsEngine = null, director, sector, bossSys, combat } = cfg;
  const { getActiveBoss, resolveLocationHash } = cfg;
  const { enemyPoolList, ringPoolList } = arenas;
  const emitComms = (p, d, spk, msg, c) => outbox.emit(SIM_EVENT.COMMS_PUSH, p, d, 0, 0, spk, msg, c);
  const releaseAllEnemies = () => enemyPoolList.forEach((p) => p.releaseAll());
  const releaseAllRings = () => ringPoolList.forEach((p) => p.releaseAll());
  const resetAirframe = () => {
    if (state.shipDamage) resetShipDamageState(state.shipDamage);
    physicsEngine?.resetShipParts?.();
  };
  const clampShipFloor = () => {
    state.plateauY = 0;
    kin.shipPrevPos.y = kin.shipPos.y = clamp(kin.shipPos.y, CORRIDOR_BOUNDS.minY, CORRIDOR_BOUNDS.maxY);
  };
  function hideAllBosses() {
    boss.root.visible = false;
    if (canyonBoss) canyonBoss.root.visible = false;
    if (boaBoss) boaBoss.root.visible = false;
    if (jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = false;
  }
  function fleeActiveEnemies() {
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let i = 0; i < pool.activeCount; i++) {
        const e = pool.slots[pool.activeIndices[i]];
        e.fleeing = true;
        e.fireTimer = 99;
      }
    }
  }
  function sanitizeCombatState() {
    for (const k of SAN_S0) state[k] = 0;
    for (const k of SAN_K0) kin[k] = 0;
    kin.shipPos.z = kin.shipPrevPos.z = 0;
    for (const q of SAN_QUATS) kin[q]?.identity?.();
    for (const v of SAN_VECS) kin[v]?.set(0, 0, 0);
    outbox.emit(SIM_EVENT.DAMAGE_VIGNETTE, 0);
    outbox.emit(SIM_EVENT.DESATURATE, 0);
    state.rmbHeld = false;
    state.lockedTarget = null;
  }
  function finalizeEndMission(victory, showRetry = false) {
    state.endScreenGuardTimer = END_SCREEN_GUARD_SEC;
    if (victory) {
      releaseAllEnemies();
      releaseAllRings();
      arenas.projectilePool.releaseAll();
    } else {
      state.worldSpeed = 0;
      fleeActiveEnemies();
      releaseAllRings();
    }
    outbox.emit(SIM_EVENT.AUDIO_SILENCE_ENGINE);
    outbox.emit(SIM_EVENT.AUDIO_FANFARE, victory ? 1 : 0);
    const retryLvl = showRetry ? state.checkpoint?.level || state.level : 0;
    outbox.emit(SIM_EVENT.MISSION_UI_END, victory ? 1 : 0, retryLvl, state.score, state.level);
  }
  function triggerBossVictory() {
    const b = getActiveBoss();
    if (b.subPhase === 'SINKING') return;
    b.subPhase = 'SINKING';
    bossSys.resetBossBeam(b);
    b.coreHp = 0;
    state.score += BOSS_VICTORY_SCORE;
    if (state.runStats) state.runStats.bossesDefeated++;
    b.bridgeCoreGroup.getWorldPosition(_vA);
    outbox.emit(SIM_EVENT.SCORE_POP, BOSS_VICTORY_SCORE, _vA.x, _vA.y, _vA.z);
    combat.spawnFireball(_vA, 3.8, true, false, null, b.isSerpentine ? 2 : 0);
    const spk = b.isSerpentine ? 'BOA COMMANDER' : b.isAerial ? 'CANYON COMMANDER' : 'IRON COMMANDER';
    const msg = b.isSerpentine
      ? 'Impossible! Mecha-Boa spine coils overloaded... plunging into the Guiana lagoon!'
      : b.isAerial
        ? 'No! Goliath core critical... crashing into the canyon!'
        : 'Impossible! Carrier hull breached... abandoning bridge!';
    emitComms(190, 4.5, spk, msg, '#ff4c65');
    fsm.recordBossSubPhase?.('SINKING');
    fsm.dispatch(GAME_EVENT.BOSS_CORE_DESTROYED);
  }
  function setupSectorScene(lvl) {
    resetAirframe();
    sector.applyBiomeTargets(lvl, false);
    state.phaseTimer = state.waveCursor = state.ringCursor = state.invulnTimer = state.terrainInvulnTimer = 0;
    state.phaseInvulnTimer = SECTOR_ADVANCE_INVULN_SEC;
    state.shield = Math.min(100, state.shield + SECTOR_CLEAR_SHIELD_BONUS);
    if (lvl === 3) {
      sector.resetJungleCorridor(CORRIDOR_BOUNDS.plateauY);
      sector.setFlightAltitude(CORRIDOR_BOUNDS.plateauY);
    } else {
      state.plateauY = 0;
      resetCameraKinematics(kin, 0);
    }
    hideAllBosses();
    releaseAllEnemies();
    releaseAllRings();
    sector.syncSceneryVisibility();
    const [msg, color, ringY] = SECTOR_ENTRY[lvl];
    combat.spawnRing(0, ringY, -62, true);
    emitComms(360, 4.8, 'FOX // LEADER', msg, color);
  }
  function initBossCombatState(b, lvl) {
    if (b.baseRootZ === undefined) b.baseRootZ = b.root.position.z;
    hideAllBosses();
    b.root.visible = true;
    b.root.scale.setScalar(1);
    b.subPhase = 'A';
    b.coreMaxHp = b.coreHp = lvl === 3 ? 320 : lvl === 2 ? 280 : 220;
    b.coreFireTimer = b.isSerpentine ? 1.2 : b.isAerial ? 0 : 1.5;
    b.coreSphere.visible = false;
    b.shutterL.position.x = -1.2;
    b.shutterR.position.x = 1.2;
    b.sinkTimer = b.atkCycle = b.strikeAimX = b.bodyHitCooldown = 0;
    b.atkState = 'STALK';
    b.atkTimer = b.atkDur = 3.4;
    b.strikeAimY = 7;
    bossSys.resetBossBeam(b);
    b.carrierHull.position.set(0, b.isAerial && !b.isSerpentine ? GOLIATH_BASE_Y : 0, 0);
    b.carrierHull.rotation.set(0, 0, 0);
    if (b.isSerpentine) stepBoaKinematics(b, 0, kin.shipPos, 0);
    bossSys.resetBossSubparts(b, lvl);
  }
  function prepareAnchoredBossApproach(lvl) {
    let b = null;
    if (lvl === 3) {
      hideAllBosses();
      const bd = jungleSceneryList.bossBackdrop;
      if (bd) {
        if (bd.userData.baseZ === undefined) bd.userData.baseZ = bd.position.z;
        setBackdropZ(bd, bd.userData.baseZ - ANCHORED_BOSS_APPROACH_DIST);
        bd.visible = true;
      }
    } else {
      b = getActiveBoss();
      initBossCombatState(b, lvl);
      setBossZ(b, b.baseRootZ - ANCHORED_BOSS_APPROACH_DIST);
    }
    state.bossApproachActive = true;
    state.bossApproachTargetScrollZ = state.worldScrollZ + ANCHORED_BOSS_APPROACH_DIST;
    sector.beginBossApproachClear();
    return b;
  }
  function revealAnchoredBoa() {
    clampShipFloor();
    const b = getActiveBoss();
    const bd = jungleSceneryList.bossBackdrop;
    initBossCombatState(b, 3);
    if (bd) bd.visible = true;
    setBossZ(b, b.baseRootZ);
    releaseAllRings();
    return b;
  }
  function spawnBossForPhase2(lvl, releaseEnemies = true) {
    state.bossApproachActive = false;
    clampShipFloor();
    sector.syncSceneryVisibility();
    const b = getActiveBoss();
    state.phaseTimer = 0;
    initBossCombatState(b, lvl);
    setBossZ(b, b.baseRootZ);
    if (releaseEnemies) releaseAllEnemies();
    releaseAllRings();
    sector.cullBossArenaScenery();
    const bd = lvl === 3 ? jungleSceneryList.bossBackdrop : null;
    if (bd) {
      if (bd.userData.baseZ !== undefined) setBackdropZ(bd, bd.userData.baseZ);
      bd.visible = true;
    }
    return b;
  }
  function performVictoryAdvance(nextState) {
    const nextLvl =
      nextState === GAME_STATE.STAGE_WARP && state.level === 1 && canyonSceneryList.length > 0
        ? 2
        : nextState === GAME_STATE.STAGE_WARP && state.level === 2 && jungleSceneryList.length > 0
          ? 3
          : 0;
    if (!nextLvl) return finalizeEndMission(true, false);
    setupSectorScene(nextLvl);
    outbox.emit(SIM_EVENT.AUDIO_FANFARE, 1);
    outbox.emit(SIM_EVENT.AUDIO_CROSSFADE_BGM, 0.8);
  }
  function enterPhase2Boss(levelOverride) {
    director.cancel();
    sanitizeCombatState();
    state.timeScale = state.bossRevealT = 1;
    state.warpLinesBoost = 0;
    if (levelOverride === 1 || levelOverride === 2 || levelOverride === 3)
      sector.applyBiomeTargets(levelOverride, true);
    fsm.dispatch(GAME_EVENT.ENTER_BOSS_DIRECT);
    spawnBossForPhase2(state.level, true);
    resetCameraKinematics(kin, 0);
    state.phaseInvulnTimer = BOSS_DIRECT_INVULN_SEC;
    bossSys.pushBossIntroComms(state.level);
    outbox.emit(SIM_EVENT.AUDIO_CROSSFADE_BGM, 0.6);
  }
  function spawnInitialSectorEncounter(startLvl) {
    if (startLvl === 3) {
      spawnLevel3Wave(0, combat.spawnEnemy, outbox, CORRIDOR_BOUNDS.plateauY);
      state.waveCursor = 1;
      combat.spawnRing(0, 20.0, -58, true);
    } else if (startLvl === 2) {
      spawnLevel2Wave(0, combat.spawnEnemy, outbox);
      state.waveCursor = 1;
      combat.spawnRing(0, 6.0, -58, true);
    } else {
      combat.spawnEnemy('xfoil', -7, 8.5, -72, 0);
      combat.spawnEnemy('xfoil', 7, 7.0, -80, 1.5);
      combat.spawnRing(0, 5.2, -56, true);
    }
    const [dur, msg, color] = START_COMMS[startLvl] || START_COMMS[1];
    emitComms(360, dur, 'FOX // LEADER', msg, color);
  }
  function prepareFreshRunState(startLvl, jumpToBoss, { preserveHistory = false } = {}) {
    director.cancel();
    outbox.emit(SIM_EVENT.AUDIO_INIT);
    outbox.emit(SIM_EVENT.AUDIO_RESET_BGM);
    outbox.emit(SIM_EVENT.AUDIO_UI_CLICK, 880);
    sector.applyBiomeTargets(startLvl, true);
    for (const k of FRESH_S0) state[k] = 0;
    state.reticleHitKind = '';
    if (state.fsm && !preserveHistory) state.fsm.transitionCount = state.fsm.historyHead = 0;
    state.worldSpeed = state.bossRevealEntrySpeed = INITIAL_WORLD_SPEED;
    state.timeScale = state.bossRevealT = state.weaponTier = 1;
    state.bossApproachActive = state.wasBoosting = state.wasBraking = orbitControls.enabled = false;
    state.shield = state.boost = 100;
    state.bombs = 3;
    resetRunStats(state.runStats);
    resetAirframe();
    sanitizeCombatState();
    state.checkpoint = { level: startLvl, score: 0, weaponTier: 1, bombs: 3 };
    if (arenas.resetDeterministic) arenas.resetDeterministic();
    else arenas.releaseAll();
    combat.resetInternalState?.();
    sector.resetAllCorridorScenery?.();
    if (startLvl === 3 && !jumpToBoss) {
      sector.resetJungleCorridor(14.0);
      sector.setFlightAltitude(14.0);
    } else if (startLvl === 3 && jumpToBoss) {
      sector.resetJungleCorridor(0);
      sector.setFlightAltitude(0);
    } else {
      state.plateauY = 0;
      sector.setFlightAltitude(0);
    }
    hideAllBosses();
    sector.syncSceneryVisibility();
    kin.focal = INITIAL_CAMERA_FOCAL_MM;
    outbox.emit(SIM_EVENT.MISSION_UI_START);
  }
  /** @param {boolean | { startLevel?: number, jumpToBoss?: boolean }} [options=false] */
  function startMission(options = false) {
    const opts = typeof options === 'object' && options !== null ? options : { jumpToBoss: Boolean(options) };
    const hash = resolveLocationHash();
    const startLvl = opts.startLevel || (LVL3_H.has(hash) ? 3 : LVL2_H.has(hash) ? 2 : 1);
    const jumpToBoss = Boolean(opts.jumpToBoss || BOSS_H.has(hash));
    prepareFreshRunState(startLvl, jumpToBoss);
    const runMode = resolveRunMode({ startLevel: startLvl, jumpToBoss });
    if (jumpToBoss) {
      state.phaseInvulnTimer = MISSION_START_INVULN_SEC;
      state.phaseTimer = state.phase1Duration - 3.0;
      fsm.dispatch(GAME_EVENT.START_MISSION, { jumpToBoss: true, runMode: RUN_MODE.BOSS_DIRECT });
      return;
    }
    spawnInitialSectorEncounter(startLvl);
    state.phaseInvulnTimer = MISSION_START_INVULN_SEC;
    fsm.dispatch(GAME_EVENT.START_MISSION, { jumpToBoss: false, runMode });
  }
  function retrySector() {
    const cp = state.checkpoint || { level: state.level, score: 0, weaponTier: 1, bombs: 2 };
    prepareFreshRunState(cp.level, false, { preserveHistory: true });
    state.score = cp.score;
    state.weaponTier = cp.weaponTier;
    state.bombs = cp.bombs;
    state.invulnTimer = 0;
    state.phaseInvulnTimer = MISSION_START_INVULN_SEC;
    spawnInitialSectorEncounter(cp.level);
    fsm.dispatch(GAME_EVENT.RETRY_SECTOR);
  }
  function startBossReveal(levelOverride) {
    const lvl =
      levelOverride === 1 || levelOverride === 2 || levelOverride === 3 ? levelOverride : state.level || 1;
    startMission({ startLevel: lvl, jumpToBoss: true });
  }
  return {
    fleeActiveEnemies,
    releaseAllRings,
    prepareAnchoredBossApproach,
    revealAnchoredBoa,
    spawnBossForPhase2,
    performVictoryAdvance,
    triggerBossVictory,
    finalizeEndMission,
    enterLevel2: () => (fsm.dispatch(GAME_EVENT.ENTER_SECTOR_DIRECT), setupSectorScene(2)),
    enterLevel3: () => (fsm.dispatch(GAME_EVENT.ENTER_SECTOR_DIRECT), setupSectorScene(3)),
    enterPhase2Boss,
    startBossReveal,
    startMission,
    retrySector,
  };
}
