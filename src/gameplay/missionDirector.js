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
import { BOSS_VICTORY_SCORE, awardSectorEndBonuses, resetSectorScoring } from '../core/scoringSpec.js';
import { stepBoaKinematics } from '../physics/boaKinematics.js';
import { spawnLevelWave } from './patterns.js';
import { getCompiledBezierCurve, getLevel, getNextLevelId, resolveLevelFromHash } from './levelLoader.js';
import { resetShipDamageState } from './shipDamage.js';
import { resetCameraKinematics } from './cameraDirector.js';
import { resetRunStats } from './state.js';
import { getV2RailRuntime } from '../core/v2RailBridge.js';

/** Post-end-screen input guard duration in seconds. */
const END_SCREEN_GUARD_SEC = 0.45;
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
const SAN_S0 =
  'endScreenGuardTimer invulnTimer phaseInvulnTimer terrainInvulnTimer trauma damageFlashTimer rollTimer rollBufferTimer bankTapTimer bankTapDir rollDeflectFlash padBank touchBank rmbHoldTime lockedTargetGen'.split(
    ' '
  );
const SAN_K0 = 'rollAngle pitch pitchVel yaw yawVel bank bankVel'.split(' ');
const SAN_QUATS = ['currAttitudeQuat', 'prevAttitudeQuat', 'currRollQuat', 'prevRollQuat'];
const SAN_VECS = ['camShake', 'camPrevShake', 'shipJolt', 'shipPrevJolt'];
const FRESH_S0 =
  'simTime traumaTime fireCooldown fireHoldTime reticleHitTimer phaseTimer worldScrollZ prevWorldScrollZ bossApproachTargetScrollZ bossRevealStartScrollZ bossRevealScrollRem warpLinesBoost score comboKills comboTimer sectorDamageTaken sectorStartScore waveCursor ringCursor'.split(
    ' '
  );
/**
 * Restores boss root base X/Y coordinates and clears ingress/interpolation visual flags.
 * @param {any} b Boss rig object.
 * @returns {any} The passed boss rig object.
 */
export function resetBossRootVisuals(b) {
  if (!b?.root) return b;
  b.baseRootX ??= b.root.position.x;
  b.baseRootY ??= b.root.position.y;
  b.root.position.x = b.baseRootX;
  b.root.position.y = b.baseRootY;
  if (b.root.userData) b.root.userData._ingressApplied = b.root.userData._anchoredInterpApplied = false;
  return b;
}
const setBossZ = (b, z) => ((b.currRootZ = b.prevRootZ = b.root.position.z = z), resetBossRootVisuals(b));
const setBackdropZ = (bd, z) => (bd.userData.currZ = bd.userData.prevZ = bd.position.z = z);

/**
 * Mission director public API.
 * @typedef {Object} MissionDirector
 * @property {() => void} fleeActiveEnemies
 * @property {() => void} releaseAllRings
 * @property {(lvl: number) => any} prepareAnchoredBossApproach
 * @property {() => any} revealAnchoredBoa
 * @property {() => void} finalizeV2RailForBossCombat
 * @property {(lvl: number, releaseEnemies?: boolean) => any} spawnBossForPhase2
 * @property {(nextState: string) => void} performVictoryAdvance
 * @property {() => void} triggerBossVictory
 * @property {(victory: boolean, showRetry?: boolean) => void} finalizeEndMission
 * @property {(lvl: number) => void} enterSector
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
  const { extraSceneryLists = null, onEnsureSectorHydrated = null } = cfg;
  const { orbitControls, outbox, physicsEngine = null, director, sector, bossSys, combat } = cfg;
  const { getActiveBoss, resolveLocationHash } = cfg;
  const { enemyPoolList, ringPoolList } = arenas;
  const getBackdropForLevel = (lvl) => {
    const active = extraSceneryLists?.[lvl] || (lvl === 3 ? jungleSceneryList : null);
    return active?.bossBackdrop || (getLevel(lvl)?.bossArena?.hasBackdrop ? jungleSceneryList.bossBackdrop : null);
  };
  const hasSceneryForLevel = (lvl) => {
    if (extraSceneryLists?.[lvl]?.length > 0) return true;
    if (onEnsureSectorHydrated) return Boolean(getLevel(lvl));
    if (lvl === 1) return true;
    if (lvl === 2) return canyonSceneryList.length > 0;
    if (lvl === 3) return jungleSceneryList.length > 0;
    return Boolean(getLevel(lvl));
  };
  const emitComms = (p, d, spk, msg, c) => outbox.emit(SIM_EVENT.COMMS_PUSH, p, d, 0, 0, spk, msg, c);
  const releaseAllEnemies = () => enemyPoolList.forEach((p) => p.releaseAll());
  const releaseAllRings = () => ringPoolList.forEach((p) => p.releaseAll());
  const resetAirframe = () => {
    if (state.shipDamage) resetShipDamageState(state.shipDamage);
    physicsEngine?.resetShipParts?.();
  };
  const clampShipFloor = () => {
    state.plateauY = state.prevPlateauY = 0;
    kin.shipPrevPos.x = kin.shipPos.x = clamp(kin.shipPos.x, -CORRIDOR_BOUNDS.boundX, CORRIDOR_BOUNDS.boundX);
    kin.shipPrevPos.y = kin.shipPos.y = clamp(kin.shipPos.y, CORRIDOR_BOUNDS.minY, CORRIDOR_BOUNDS.maxY);
  };
  const finalizeV2RailForBossCombat = () => {
    state.v2Rail = null;
    clampShipFloor();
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
    const { totalBonus } = awardSectorEndBonuses(state);
    state.score += BOSS_VICTORY_SCORE;
    if (state.runStats) state.runStats.bossesDefeated++;
    b.bridgeCoreGroup.getWorldPosition(_vA);
    outbox.emit(SIM_EVENT.SCORE_POP, BOSS_VICTORY_SCORE, _vA.x, _vA.y, _vA.z);
    if (totalBonus > 0) outbox.emit(SIM_EVENT.SCORE_POP, totalBonus, _vA.x, _vA.y + 1.8, _vA.z);
    combat.spawnFireball(_vA, 3.8, true, false, null, b.isSerpentine ? 2 : 0);
    const ba = getLevel(state.level)?.bossArena;
    const spk = ba?.defeatSpeaker || 'HOSTILE COMMANDER';
    const msg = ba?.defeatMsg || 'Hostile carrier hull breached!';
    emitComms(190, 4.5, spk, msg, '#ff4c65');
    fsm.recordBossSubPhase?.('SINKING');
    fsm.dispatch(GAME_EVENT.BOSS_CORE_DESTROYED);
  }
  function setupSectorScene(lvl) {
    onEnsureSectorHydrated?.(lvl);
    resetAirframe();
    sector.applyBiomeTargets(lvl, false);
    sector.resetActiveCorridorScenery?.();
    state.checkpoint = { level: lvl, score: state.score, weaponTier: state.weaponTier, bombs: state.bombs };
    const lvlDef = getLevel(lvl);
    state.v2Rail = getV2RailRuntime()?.createV2RailRuntime(lvlDef) ?? null;
    if (state.v2Rail) state.worldScrollZ = state.prevWorldScrollZ = 0;
    const basinY = lvlDef?.corridor?.plateauY ?? (lvl === 3 ? CORRIDOR_BOUNDS.plateauY : 0);
    const flightFloorY = state.v2Rail ? state.v2Rail.frame.floorY : basinY;
    state.phaseTimer = state.waveCursor = state.ringCursor = state.invulnTimer = state.terrainInvulnTimer = 0;
    state.phaseInvulnTimer = SECTOR_ADVANCE_INVULN_SEC;
    state.shield = Math.min(100, state.shield + SECTOR_CLEAR_SHIELD_BONUS);
    resetSectorScoring(state);
    if (lvlDef?.waterfall && basinY > 0) {
      sector.resetJungleCorridor(basinY);
      sector.setFlightAltitude(flightFloorY);
    } else {
      state.plateauY = state.prevPlateauY = basinY;
      if (state.v2Rail) sector.setFlightAltitude(flightFloorY);
      else resetCameraKinematics(kin, flightFloorY);
    }
    hideAllBosses();
    releaseAllEnemies();
    releaseAllRings();
    sector.syncSceneryVisibility();
    const ec = lvlDef?.entryComms;
    const msg = ec?.msg || `Entering ${lvlDef?.name || `Sector ${lvl}`} — stay sharp!`;
    const color = ec?.color || '#57e6ff';
    const ringY = ec?.ringY ?? flightFloorY + 6.2;
    const entryRingMeta = state.v2Rail
      ? { railS: 62, railU: 0, railV: ringY - flightFloorY, v2Rail: state.v2Rail }
      : null;
    combat.spawnRing(0, ringY, -62, true, entryRingMeta);
    emitComms(ec?.freq ?? 360, ec?.duration ?? 4.8, ec?.speaker || 'FOX // LEADER', msg, color);
  }
  function initBossCombatState(b, lvl) {
    if (b.baseRootZ === undefined) b.baseRootZ = b.root.position.z;
    if (b.baseRootX === undefined) {
      b.baseRootX = b.root.position.x;
      b.baseRootY = b.root.position.y;
    }
    hideAllBosses();
    b.root.visible = true;
    b.root.scale.setScalar(1);
    b.subPhase = 'A';
    const fallbackHp = lvl === 3 ? 320 : lvl === 2 ? 280 : 220;
    b.coreMaxHp = b.coreHp = getLevel(lvl)?.bossArena?.coreHp ?? fallbackHp;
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
    const lvlDef = getLevel(lvl);
    const hasBd = Boolean(lvlDef?.bossArena?.hasBackdrop);
    if (hasBd && !lvlDef?.bossArena?.anchoredBoss) {
      hideAllBosses();
      const bd = getBackdropForLevel(lvl);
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
    const bd = getBackdropForLevel(state.level);
    initBossCombatState(b, state.level);
    if (bd) bd.visible = true;
    setBossZ(b, b.baseRootZ);
    releaseAllRings();
    return b;
  }
  function spawnBossForPhase2(lvl, releaseEnemies = true) {
    state.bossApproachActive = false;
    state.v2Rail = null;
    clampShipFloor();
    sector.syncSceneryVisibility();
    const b = getActiveBoss();
    state.phaseTimer = 0;
    initBossCombatState(b, lvl);
    setBossZ(b, b.baseRootZ);
    if (releaseEnemies) releaseAllEnemies();
    releaseAllRings();
    sector.cullBossArenaScenery();
    const bd = getLevel(lvl)?.bossArena?.hasBackdrop ? getBackdropForLevel(lvl) : null;
    if (bd) {
      if (bd.userData.baseZ !== undefined) setBackdropZ(bd, bd.userData.baseZ);
      bd.visible = true;
    }
    return b;
  }
  function performVictoryAdvance(nextState) {
    if (nextState !== GAME_STATE.STAGE_WARP) return finalizeEndMission(true, false);
    const candidate = getNextLevelId(state.level);
    const nextLvl = candidate && hasSceneryForLevel(candidate) ? candidate : 0;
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
    if (Number.isInteger(levelOverride) && levelOverride >= 1 && getLevel(levelOverride)) {
      onEnsureSectorHydrated?.(levelOverride);
      sector.applyBiomeTargets(levelOverride, true);
    }
    fsm.dispatch(GAME_EVENT.ENTER_BOSS_DIRECT);
    spawnBossForPhase2(state.level, true);
    resetCameraKinematics(kin, 0);
    state.phaseInvulnTimer = BOSS_DIRECT_INVULN_SEC;
    bossSys.pushBossIntroComms(state.level);
    outbox.emit(SIM_EVENT.AUDIO_CROSSFADE_BGM, 0.6);
  }
  function spawnInitialEnemiesList(startLvl, enemies) {
    for (const en of enemies) {
      const curve =
        en.pattern === 'bezier' && en.bezierCurveId ? getCompiledBezierCurve(startLvl, en.bezierCurveId) : null;
      const v2Meta = state.v2Rail
        ? { localU: en.u ?? en.x, localV: en.v ?? en.y, localZ: en.z, v2Rail: state.v2Rail }
        : null;
      combat.spawnEnemy(en.kind, en.x, en.y, en.z, en.patternOffset ?? 0, en.pattern ?? 'weave', curve, v2Meta);
    }
  }
  function spawnInitialSectorEncounter(startLvl) {
    const lvlDef = getLevel(startLvl);
    const init = lvlDef?.initialEncounter;
    const plateauY = lvlDef?.corridor?.plateauY ?? 0;
    if (init && Number.isInteger(init.useWaveIndex)) {
      spawnLevelWave(startLvl, init.useWaveIndex, combat.spawnEnemy, outbox, plateauY);
      state.waveCursor = init.waveCursorStart ?? init.useWaveIndex + 1;
    } else if (init && Array.isArray(init.enemies)) {
      spawnInitialEnemiesList(startLvl, init.enemies);
      state.waveCursor = init.waveCursorStart ?? 0;
    }
    if (init?.ring) {
      const rMeta = state.v2Rail
        ? { railS: Math.abs(init.ring.z), railU: init.ring.x, railV: init.ring.y, v2Rail: state.v2Rail }
        : null;
      combat.spawnRing(init.ring.x, init.ring.y, init.ring.z, Boolean(init.ring.isUpgrade), rMeta);
    }
    const sc = init?.startComms;
    emitComms(
      sc?.freq ?? 360,
      sc?.duration ?? 4.4,
      sc?.speaker || 'FOX // LEADER',
      sc?.msg || `Entering ${lvlDef?.name || `Sector ${startLvl}`}!`,
      sc?.color || '#57e6ff'
    );
  }
  function prepareFreshRunState(startLvl, jumpToBoss, { preserveHistory = false } = {}) {
    onEnsureSectorHydrated?.(startLvl);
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
    state.comboMult = state.bestCombo = 1;
    state.checkpointPartialStats = false;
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
    const lvlDef = getLevel(startLvl);
    state.v2Rail = jumpToBoss ? null : (getV2RailRuntime()?.createV2RailRuntime(lvlDef) ?? null);
    const basinY = lvlDef?.corridor?.plateauY ?? 0;
    const flightFloorY = state.v2Rail ? state.v2Rail.frame.floorY : basinY;
    if (lvlDef?.waterfall && !jumpToBoss) {
      sector.resetJungleCorridor(basinY);
      sector.setFlightAltitude(flightFloorY);
    } else if (lvlDef?.waterfall && jumpToBoss) {
      sector.resetJungleCorridor(0);
      sector.setFlightAltitude(0);
    } else {
      state.plateauY = state.prevPlateauY = basinY;
      sector.setFlightAltitude(flightFloorY);
    }
    hideAllBosses();
    sector.syncSceneryVisibility();
    kin.focal = INITIAL_CAMERA_FOCAL_MM;
    outbox.emit(SIM_EVENT.MISSION_UI_START);
  }
  /** @param {boolean | { startLevel?: number, jumpToBoss?: boolean }} [options=false] */
  function startMission(options = false) {
    const opts = typeof options === 'object' && options !== null ? options : { jumpToBoss: Boolean(options) };
    const hashRes = resolveLevelFromHash(resolveLocationHash());
    const startLvl = opts.startLevel || hashRes.levelId;
    const jumpToBoss = Boolean(opts.jumpToBoss || hashRes.jumpToBoss);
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
    const prevStats = state.runStats;
    const savedStats = prevStats
      ? {
          damageTaken: prevStats.damageTaken,
          deaths: prevStats.deaths,
          bombsUsed: prevStats.bombsUsed,
          minShield: prevStats.minShield,
        }
      : null;
    prepareFreshRunState(cp.level, false, { preserveHistory: true });
    if (savedStats && state.runStats) Object.assign(state.runStats, savedStats);
    state.score = cp.score;
    state.weaponTier = cp.weaponTier;
    state.bombs = cp.bombs;
    state.checkpoint = { ...cp };
    resetSectorScoring(state);
    state.invulnTimer = 0;
    state.phaseInvulnTimer = MISSION_START_INVULN_SEC;
    spawnInitialSectorEncounter(cp.level);
    fsm.dispatch(GAME_EVENT.RETRY_SECTOR);
  }
  function startBossReveal(levelOverride) {
    const lvl =
      Number.isInteger(levelOverride) && levelOverride >= 1 && getLevel(levelOverride)
        ? levelOverride
        : state.level || 1;
    startMission({ startLevel: lvl, jumpToBoss: true });
  }
  const enterSector = (lvl) => (fsm.dispatch(GAME_EVENT.ENTER_SECTOR_DIRECT), setupSectorScene(lvl));
  return {
    fleeActiveEnemies,
    releaseAllRings,
    prepareAnchoredBossApproach,
    revealAnchoredBoa,
    finalizeV2RailForBossCombat,
    spawnBossForPhase2,
    performVictoryAdvance,
    triggerBossVictory,
    finalizeEndMission,
    enterSector,
    enterLevel2: () => enterSector(2),
    enterLevel3: () => enterSector(3),
    enterPhase2Boss,
    startBossReveal,
    startMission,
    retrySector,
  };
}
