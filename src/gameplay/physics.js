// @ts-check
/**
 * Pure simulation composition root: FSM, physics engine, transitions, combat, sector, boss, and checkpoints.
 * @module gameplay/physics
 */
import * as THREE from 'three';
import { SIM_EVENT, createOutbox } from '../core/outbox.js';
import { GAME_STATE, createGameFsm, getStateCaps } from '../core/gameFsm.js';
import { hasAnchoredApproach } from '../core/bossApproach.js';
import { stepComboTimer } from '../core/scoringSpec.js';
import { createPhysicsEngine } from '../physics/PhysicsEngine.js';
import { invalidateBossMatrices, syncBossMatrices } from '../physics/entityHitboxes.js';
import { createTransitionDirector } from './transitionDirector.js';
import { createCameraRig } from './cameraRig.js';
import { createCombatSystem } from './combatSystem.js';
import { createCollisionSystem } from './collisions.js';
import { createSectorController } from './sector.js';
import { createBossSystem } from './bossSystem.js';
import { createMissionDirector, resetBossRootVisuals } from './missionDirector.js';
import { createSectorCheckpointRuntime } from './sectorCheckpointRuntime.js';
import { getBossArchetype, getLevel, getNextLevelId } from './levelLoader.js';

/** Low-shield alarm threshold percentage. */
const LOW_SHIELD_THRESHOLD = 25;
/** Amazon plateau height above river basin in world units. */
const AMAZON_PLATEAU_Y = 14.0;
/** Boss reveal/arming initial timers and invulnerability (s). */
const BARBETTE_INITIAL_COOLDOWN_SEC = 2.6;
const BOSS_INITIAL_BEAM_TIMER_SEC = 4.2;
const BOSS_ARM_INVULN_SEC = 1.5;
/** Dying/ended speed decay rates and clamps. */
const DYING_WORLD_DECAY_RATE = 7.5;
const DYING_MIN_SPEED = 0.25;
const ENDED_WORLD_DECAY_RATE = 1.5;
const ENDED_MIN_SPEED = 18;

const _vA = new THREE.Vector3();
const dec = (v, d) => (v > 0 ? Math.max(0, v - d) : v);

/**
 * Complete simulation API exposed to the app runtime and deterministic tests/replays.
 * @typedef {Object} SimulationApi
 * @property {ReturnType<typeof createOutbox>} outbox
 * @property {ReturnType<typeof createGameFsm>} fsm
 * @property {ReturnType<typeof createPhysicsEngine>} physicsEngine
 * @property {() => void} savePrevState
 * @property {(dt: number) => void} stepPhysics
 * @property {() => void} syncActiveBossMatrices
 * @property {import('./missionDirector.js').MissionDirector['startMission']} startMission
 * @property {() => void} retrySector
 * @property {(lvl: number) => void} enterSector
 * @property {() => void} enterLevel2
 * @property {() => void} enterLevel3
 * @property {(levelOverride?: number) => void} enterPhase2Boss
 * @property {(levelOverride?: number) => void} startBossReveal
 * @property {(targetZ: number) => void} teleportToZ
 * @property {(lvlId?: number, hadV2?: boolean) => void} syncLiveV2Scene
 * @property {() => void} syncSceneryVisibility
 * @property {() => void} resetAllCorridorScenery
 * @property {() => void} skipTransition
 * @property {() => any} getTransitionAudit
 * @property {() => any} getTransitionLedger
 * @property {(enabled: boolean) => void} setStrictTransitions
 * @property {(targetObj: Record<string, any> | null) => void} spawnHomingBolt
 * @property {() => void} releaseHomingLock
 * @property {(dir?: number) => boolean} triggerBarrelRoll
 * @property {() => void} triggerNovaBomb
 * @property {import('./combatPlayerDamage.js').CombatPlayerDamage['damageShipPart']} damageShipPart
 * @property {import('./combatPlayerDamage.js').CombatPlayerDamage['repairShipPartsAction']} repairShipParts
 * @property {import('./combatSystem.js').CombatSystem['damageEnemyPart']} damageEnemyPart
 * @property {import('./combatSystem.js').CombatSystem['shatterEnemy']} shatterEnemy
 * @property {import('./sectorCheckpointRuntime.js').SectorCheckpointRuntime['capture']} captureSectorCheckpoint
 * @property {import('./sectorCheckpointRuntime.js').SectorCheckpointRuntime['restore']} restoreSectorCheckpoint
 */

/**
 * Composes and wires the pure gameplay simulation subsystems.
 * Emits all audio/UI/VFX presentation events exclusively via `outbox`.
 * @param {Record<string, any>} cfg Simulation wiring (`state`, `kin`, `keys`, `arwing`, bosses, `arenas`, scenery lists, `camera`, `orbitControls`, `settings`, `outbox`, `resolveLocationHash`).
 * @returns {SimulationApi}
 */
export function createSimulation(cfg) {
  const { state, kin, keys, arwing, boss, canyonBoss = null, boaBoss = null, arenas, sceneryList } = cfg;
  const {
    canyonSceneryList = [],
    jungleSceneryList = [],
    extraSceneryLists = null,
    onEnsureSectorHydrated = null,
  } = cfg;
  const { camera, orbitControls, settings = null } = cfg;
  const outbox = cfg.outbox || createOutbox(256);
  const resolveLocationHash =
    cfg.resolveLocationHash || (() => (typeof window !== 'undefined' ? window.location.hash : ''));
  const getActiveBoss = () => {
    const arch = getBossArchetype(state.level);
    if (arch === 'mecha_boa' && boaBoss) return boaBoss;
    if (arch === 'canyon_goliath' && canyonBoss) return canyonBoss;
    return boss;
  };
  const getBossBackdrop = () => {
    const lvlDef = getLevel(state.level);
    if (!lvlDef?.bossArena?.hasBackdrop) return null;
    const extra = extraSceneryLists?.[state.level];
    return extra?.bossBackdrop || jungleSceneryList.bossBackdrop || null;
  };
  const getWaterfallFloorY = (z) => {
    if (getStateCaps(state.fsm.current).phase !== 1) return 0;
    const lvlDef = getLevel(state.level);
    if (!lvlDef?.waterfall) return state.plateauY || 0;
    const active = extraSceneryLists?.[state.level] || jungleSceneryList;
    const wf = active?.waterfallRig;
    return wf && z >= wf.currPos.z ? (lvlDef.waterfall.dropHeight ?? AMAZON_PLATEAU_Y) : 0.0;
  };
  const hasNextStage = () => {
    const nextId = getNextLevelId(state.level);
    if (!nextId) return false;
    if (extraSceneryLists?.[nextId]?.length > 0) return true;
    if (onEnsureSectorHydrated) return Boolean(getLevel(nextId));
    if (nextId === 2) return canyonSceneryList.length > 0;
    if (nextId === 3) return jungleSceneryList.length > 0;
    return Boolean(getLevel(nextId));
  };
  let missionApi = null;
  let bossSysApi = null;
  let directorApi = null;
  const fsm = createGameFsm({
    state,
    onExit: (from, to, ev, payload) => directorApi?.onExitState(from, to, ev, payload),
    onEnter: (to, from, ev, payload) => directorApi?.onEnterState(to, from, ev, payload),
  });
  const physicsEngine = createPhysicsEngine({ state, kin, shipHitboxParts: arwing?.hitboxParts || null });
  const base = { state, kin, fsm, arenas, outbox, physicsEngine, getActiveBoss };
  directorApi = createTransitionDirector({
    state,
    kin,
    fsm,
    outbox,
    hasNextStage,
    getWaterfallFloorY,
    onBossApproachStart: () => {
      missionApi.fleeActiveEnemies();
      missionApi.releaseAllRings();
      if (hasAnchoredApproach(state.level) && !state.debugBossIngressOff)
        missionApi.prepareAnchoredBossApproach(state.level);
      else state.bossApproachActive = false;
      outbox.emit(SIM_EVENT.AUDIO_STINGER, 0, 0, 0, 0, 'approach');
      const msg = 'Massive dreadnought signature ahead! Clear the corridor and stand by!';
      outbox.emit(SIM_EVENT.COMMS_PUSH, 280, 3.6, 0, 0, 'PEPPY // VETERAN', msg, '#ffbe4d');
    },
    onBossSpawn: () => {
      let b;
      if (state.bossApproachActive) {
        state.phaseTimer = 0;
        const lvlDef = getLevel(state.level);
        b = lvlDef?.bossArena?.anchoredBoss === false ? missionApi.revealAnchoredBoa() : getActiveBoss();
        state.bossRevealStartScrollZ = state.worldScrollZ;
        state.bossRevealEntrySpeed = state.worldSpeed;
        state.bossRevealScrollRem = Math.max(0, state.bossApproachTargetScrollZ - state.worldScrollZ);
      } else b = missionApi.spawnBossForPhase2(state.level, false);
      b.root.scale.setScalar(b.isSerpentine ? 0.84 : 1);
      for (let i = 0; i < b.barbettes.length; i++) b.barbettes[i].fireCooldown = BARBETTE_INITIAL_COOLDOWN_SEC;
      b.beamTimer = BOSS_INITIAL_BEAM_TIMER_SEC;
      outbox.emit(SIM_EVENT.AUDIO_CROSSFADE_BGM, 0.8);
    },
    onBossArm: () => {
      const b = getActiveBoss();
      const wasAnchored = state.bossApproachActive;
      state.bossApproachActive = false;
      if (b.baseRootZ !== undefined) b.currRootZ = b.prevRootZ = b.root.position.z = b.baseRootZ;
      resetBossRootVisuals(b);
      const bd = getBossBackdrop();
      if (bd?.userData.baseZ !== undefined)
        bd.userData.currZ = bd.userData.prevZ = bd.position.z = bd.userData.baseZ;
      b.root.scale.setScalar(1);
      if (!b.isAerial && !b.isSerpentine && b.subPhase !== 'SINKING')
        b.carrierHull.position.y = b.carrierHull.rotation.z = 0;
      if (state.v2Rail) missionApi.finalizeV2RailForBossCombat();
      if (wasAnchored) sector.cullBossArenaObstaclesOnly();
      state.invulnTimer = state.trauma = 0;
      state.phaseInvulnTimer = BOSS_ARM_INVULN_SEC;
      bossSysApi.pushBossIntroComms(state.level);
    },
    onVictoryCue: () => outbox.emit(SIM_EVENT.AUDIO_STINGER, 0, 0, 0, 0, 'victory'),
    onVictorySwap: (nextState) => missionApi.performVictoryAdvance(nextState),
    onDeathDiveStart: () => missionApi.fleeActiveEnemies(),
    onDeathSpark: (step) =>
      combat.spawnFireball(
        _vA.set(kin.shipPos.x + (step % 2 === 0 ? -1.4 : 1.4), kin.shipPos.y + 0.35, kin.shipPos.z + 2.2),
        0.22,
        false
      ),
    onDeathDetonate: () => {
      missionApi.fleeActiveEnemies();
      missionApi.releaseAllRings();
      combat.explodeRemainingShipParts();
      combat.spawnFireball(kin.shipPos, 2.6, true);
      state.trauma = 0.95;
    },
    onDeathEnd: () => missionApi.finalizeEndMission(false, true),
  });
  const combat = createCombatSystem({ ...base, camera, getWaterfallFloorY, settings });
  const sector = createSectorController({
    ...base,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    extraSceneryLists,
    spawnEnemy: combat.spawnEnemy,
    spawnRing: combat.spawnRing,
    damagePlayer: combat.damagePlayer,
  });
  bossSysApi = createBossSystem({
    ...base,
    getBossBackdrop,
    spawnEnemyBolt: combat.spawnEnemyBolt,
    spawnFireball: combat.spawnFireball,
    damagePlayer: combat.damagePlayer,
  });
  missionApi = createMissionDirector({
    ...base,
    boss,
    canyonBoss,
    boaBoss,
    canyonSceneryList,
    jungleSceneryList,
    extraSceneryLists,
    onEnsureSectorHydrated,
    orbitControls,
    director: directorApi,
    sector,
    bossSys: bossSysApi,
    combat,
    resolveLocationHash,
  });
  const collisions = createCollisionSystem({
    ...base,
    spawnFireball: combat.spawnFireball,
    spawnRicochet: combat.spawnRicochet,
    spawnShearedEnemyParts: combat.spawnShearedEnemyParts,
    spawnBossSubpartDebris: combat.spawnBossSubpartDebris,
    startEnemyAgony: combat.startEnemyAgony,
    detonateEnemy: combat.detonateEnemy,
    triggerBossVictory: missionApi.triggerBossVictory,
    onBossSubPhase: (subPhase) => fsm.recordBossSubPhase(subPhase),
  });
  combat.bindCollisionHooks({ ...collisions, triggerBossVictory: missionApi.triggerBossVictory });
  const cameraRig = createCameraRig({
    ...base,
    keys,
    arwing,
    getActiveScenery: sector.getActiveScenery,
    getBossBackdrop,
  });
  const sectorCheckpoints = createSectorCheckpointRuntime({
    ...base,
    boss,
    canyonBoss,
    boaBoss,
    jungleSceneryList,
    extraSceneryLists,
    director: directorApi,
    sector,
    combat,
    savePrevState: cameraRig.savePrevState,
  });
  function stepDyingWorld(dt) {
    const simDt = dt * (state.timeScale ?? 1);
    if (state.fsm.current === GAME_STATE.DYING_DETONATE) {
      state.worldSpeed *= Math.exp(-DYING_WORLD_DECAY_RATE * dt);
      if (state.worldSpeed < DYING_MIN_SPEED) state.worldSpeed = 0;
    }
    if (state.fsm.activePhase === 1 && state.worldSpeed > 0) state.worldScrollZ += state.worldSpeed * simDt;
    if (state.worldSpeed > 0) sector.stepScenery(simDt);
    combat.stepEnemies(simDt);
    combat.stepRings(simDt);
    combat.stepProjectiles(simDt);
    combat.stepFireballs(simDt);
    combat.stepDebris(simDt);
    cameraRig.stepDeathCamera(simDt);
  }
  function stepEndedAmbient(dt) {
    state.endScreenGuardTimer = dec(state.endScreenGuardTimer, dt);
    if (state.fsm.current === GAME_STATE.GAME_OVER) {
      state.worldSpeed = 0;
      combat.stepEnemies(dt);
      combat.stepProjectiles(dt);
    } else {
      state.worldSpeed = Math.max(ENDED_MIN_SPEED, state.worldSpeed * Math.exp(-ENDED_WORLD_DECAY_RATE * dt));
      if (state.fsm.activePhase === 1) state.worldScrollZ += state.worldSpeed * dt * 0.55;
      sector.stepScenery(dt * 0.55);
    }
    combat.stepFireballs(dt * 0.65);
    combat.stepDebris(dt * 0.65);
    cameraRig.stepEndedCamera(dt);
  }
  function stepPlayerTimers(simDt, caps) {
    stepComboTimer(state, simDt);
    if (!caps.freezePhaseInvuln) state.phaseInvulnTimer = dec(state.phaseInvulnTimer, simDt);
    state.invulnTimer = dec(state.invulnTimer, simDt);
    state.terrainInvulnTimer = dec(state.terrainInvulnTimer, simDt);
    state.rollCooldown = dec(state.rollCooldown, simDt);
    if (state.bankTapTimer > 0 && (state.bankTapTimer = Math.max(0, state.bankTapTimer - simDt)) === 0)
      state.bankTapDir = 0;
    state.rollDeflectFlash = dec(state.rollDeflectFlash, simDt);
    if (state.shipDamage?.commsCooldown > 0)
      state.shipDamage.commsCooldown = Math.max(0, state.shipDamage.commsCooldown - simDt);
    if (state.shield > 0 && state.shield <= LOW_SHIELD_THRESHOLD) outbox.emit(SIM_EVENT.AUDIO_LOW_SHIELD);
  }
  function stepPhysics(dt) {
    state.simTime += dt;
    if (state.damageFlashTimer > 0 && (state.damageFlashTimer -= dt) <= 0)
      outbox.emit(SIM_EVENT.DAMAGE_VIGNETTE, 0);
    fsm.step(dt);
    directorApi.update(dt);
    const caps = getStateCaps(state.fsm.current);
    if (caps.worldTick === 'IDLE' || caps.worldTick === 'FROZEN') return;
    if (caps.worldTick === 'DYING') return stepDyingWorld(dt);
    if (caps.worldTick === 'ENDED_AMBIENT') return stepEndedAmbient(dt);
    const simDt = dt * (state.timeScale ?? 1);
    stepPlayerTimers(simDt, caps);
    const { boostOffsetZ, targetFocal, scrollDelta = null } = cameraRig.stepThrustAndSpeed(simDt);
    cameraRig.stepShipRig(simDt);
    combat.stepWeaponsAndLock(simDt);
    sector.stepScenery(simDt, scrollDelta);
    const activeBoss = getActiveBoss();
    const cacheBoss = Boolean(activeBoss?.root?.visible);
    if (cacheBoss) {
      activeBoss._matrixCacheTickActive = true;
      invalidateBossMatrices(activeBoss);
    }
    if (caps.phase === 1) {
      sector.stepPhase1Director(simDt);
      if (state.bossApproachActive) bossSysApi.stepAnchoredBossApproach(simDt);
    } else bossSysApi.stepPhase2Boss(simDt);
    combat.stepEnemies(simDt);
    combat.stepRings(simDt);
    combat.stepProjectiles(simDt);
    if (cacheBoss) {
      activeBoss._matrixCacheTickActive = false;
      invalidateBossMatrices(activeBoss);
    }
    combat.stepFireballs(simDt);
    combat.stepDebris(simDt);
    combat.stepAirframeDamageVfx(simDt);
    cameraRig.stepCorridorCamera(simDt, boostOffsetZ, targetFocal);
  }
  return {
    outbox,
    fsm,
    physicsEngine,
    savePrevState: cameraRig.savePrevState,
    stepPhysics,
    syncActiveBossMatrices: () => {
      const b = getActiveBoss();
      if (b?.root?.visible) syncBossMatrices(b);
    },
    startMission: missionApi.startMission,
    retrySector: missionApi.retrySector,
    enterSector: missionApi.enterSector,
    enterLevel2: missionApi.enterLevel2,
    enterLevel3: missionApi.enterLevel3,
    enterPhase2Boss: missionApi.enterPhase2Boss,
    startBossReveal: missionApi.startBossReveal,
    teleportToZ: sector.teleportToZ,
    syncLiveV2Scene: sector.syncLiveV2Scene,
    syncSceneryVisibility: sector.syncSceneryVisibility,
    resetAllCorridorScenery: sector.resetAllCorridorScenery,
    skipTransition: () => directorApi.skip(),
    getTransitionAudit: () => fsm.getTransitionAudit(),
    getTransitionLedger: () => fsm.getLedger(),
    setStrictTransitions: (enabled) => fsm.setStrictTransitions(enabled),
    spawnHomingBolt: combat.spawnHomingBolt,
    releaseHomingLock: combat.releaseHomingLock,
    triggerBarrelRoll: cameraRig.triggerBarrelRoll,
    triggerNovaBomb: combat.triggerNovaBomb,
    damageShipPart: combat.damageShipPart,
    repairShipParts: combat.repairShipPartsAction,
    damageEnemyPart: combat.damageEnemyPart,
    shatterEnemy: combat.shatterEnemy,
    captureSectorCheckpoint: sectorCheckpoints.capture,
    restoreSectorCheckpoint: sectorCheckpoints.restore,
  };
}
