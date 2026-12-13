import * as THREE from 'three';
import { SIM_EVENT, createOutbox } from '../core/outbox.js';
import { GAME_STATE, createGameFsm, getStateCaps } from '../core/gameFsm.js';
import { hasAnchoredApproach } from '../core/bossApproach.js';
import { createPhysicsEngine } from '../physics/PhysicsEngine.js';
import { invalidateBossMatrices, syncBossMatrices } from '../physics/entityHitboxes.js';
import { createTransitionDirector } from './transitionDirector.js';
import { createCameraRig } from './cameraRig.js';
import { createCombatSystem } from './combatSystem.js';
import { createCollisionSystem } from './collisions.js';
import { createSectorController } from './sector.js';
import { createBossSystem } from './bossSystem.js';
import { createMissionDirector } from './missionDirector.js';
import { createSectorCheckpointRuntime } from './sectorCheckpointRuntime.js';

const _vA = new THREE.Vector3();
const dec = (v, d) => (v > 0 ? Math.max(0, v - d) : v);
export function createSimulation(cfg) {
  const { state, kin, keys, arwing, boss, canyonBoss = null, boaBoss = null, arenas, sceneryList } = cfg;
  const { canyonSceneryList = [], jungleSceneryList = [], camera, orbitControls, settings = null } = cfg;
  const outbox = cfg.outbox || createOutbox(256);
  const resolveLocationHash =
    cfg.resolveLocationHash || (() => (typeof window !== 'undefined' ? window.location.hash : ''));
  const getActiveBoss = () =>
    state.level === 3 && boaBoss ? boaBoss : state.level === 2 && canyonBoss ? canyonBoss : boss;
  const getBossBackdrop = () => (state.level === 3 ? jungleSceneryList.bossBackdrop || null : null);
  const getWaterfallFloorY = (z) => {
    if (state.level !== 3 || getStateCaps(state.fsm.current).phase !== 1) return 0;
    const wf = jungleSceneryList.waterfallRig;
    return wf && z >= wf.currPos.z ? 14.0 : 0.0;
  };
  const hasNextStage = () =>
    (state.level === 1 && canyonSceneryList.length > 0) || (state.level === 2 && jungleSceneryList.length > 0);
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
        b = state.level === 3 ? missionApi.revealAnchoredBoa() : getActiveBoss();
        state.bossRevealStartScrollZ = state.worldScrollZ;
        state.bossRevealEntrySpeed = state.worldSpeed;
        state.bossRevealScrollRem = Math.max(0, state.bossApproachTargetScrollZ - state.worldScrollZ);
      } else b = missionApi.spawnBossForPhase2(state.level, false);
      b.root.scale.setScalar(b.isSerpentine ? 0.84 : 1);
      for (let i = 0; i < b.barbettes.length; i++) b.barbettes[i].fireCooldown = 2.6;
      b.beamTimer = 4.2;
      outbox.emit(SIM_EVENT.AUDIO_CROSSFADE_BGM, 0.8);
    },
    onBossArm: () => {
      const b = getActiveBoss();
      const wasAnchored = state.bossApproachActive;
      state.bossApproachActive = false;
      if (b.baseRootZ !== undefined) b.currRootZ = b.prevRootZ = b.root.position.z = b.baseRootZ;
      const bd = getBossBackdrop();
      if (bd?.userData.baseZ !== undefined)
        bd.userData.currZ = bd.userData.prevZ = bd.position.z = bd.userData.baseZ;
      b.root.scale.setScalar(1);
      if (!b.isAerial && !b.isSerpentine && b.subPhase !== 'SINKING')
        b.carrierHull.position.y = b.carrierHull.rotation.z = 0;
      if (wasAnchored) sector.cullBossArenaObstaclesOnly();
      state.invulnTimer = state.trauma = 0;
      state.phaseInvulnTimer = 1.5;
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
    director: directorApi,
    sector,
    combat,
    savePrevState: cameraRig.savePrevState,
  });
  function stepDyingWorld(dt) {
    const simDt = dt * (state.timeScale ?? 1);
    if (state.fsm.current === GAME_STATE.DYING_DETONATE) {
      state.worldSpeed *= Math.exp(-7.5 * dt);
      if (state.worldSpeed < 0.25) state.worldSpeed = 0;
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
      state.worldSpeed = Math.max(18, state.worldSpeed * Math.exp(-1.5 * dt));
      if (state.fsm.activePhase === 1) state.worldScrollZ += state.worldSpeed * dt * 0.55;
      sector.stepScenery(dt * 0.55);
    }
    combat.stepFireballs(dt * 0.65);
    combat.stepDebris(dt * 0.65);
    cameraRig.stepEndedCamera(dt);
  }
  function stepPlayerTimers(simDt, caps) {
    if (!caps.freezePhaseInvuln) state.phaseInvulnTimer = dec(state.phaseInvulnTimer, simDt);
    state.invulnTimer = dec(state.invulnTimer, simDt);
    state.terrainInvulnTimer = dec(state.terrainInvulnTimer, simDt);
    state.rollCooldown = dec(state.rollCooldown, simDt);
    if (state.bankTapTimer > 0 && (state.bankTapTimer = Math.max(0, state.bankTapTimer - simDt)) === 0)
      state.bankTapDir = 0;
    state.rollDeflectFlash = dec(state.rollDeflectFlash, simDt);
    if (state.shipDamage?.commsCooldown > 0)
      state.shipDamage.commsCooldown = Math.max(0, state.shipDamage.commsCooldown - simDt);
    if (state.shield > 0 && state.shield <= 25) outbox.emit(SIM_EVENT.AUDIO_LOW_SHIELD);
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
    enterLevel2: missionApi.enterLevel2,
    enterLevel3: missionApi.enterLevel3,
    enterPhase2Boss: missionApi.enterPhase2Boss,
    startBossReveal: missionApi.startBossReveal,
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
