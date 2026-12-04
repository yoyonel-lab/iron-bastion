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

/**
 * Deterministic 60Hz gameplay simulation orchestrating FSM lifecycle, camera rig, sector progression,
 * combat, collisions, boss AI, and mission transitions. Emits side-effects to an
 * allocation-free outbox ring buffer without touching audio, haptics, or DOM directly.
 */
export function createSimulation({
  state,
  kin,
  keys,
  arwing,
  boss,
  canyonBoss = null,
  boaBoss = null,
  arenas,
  sceneryList,
  canyonSceneryList = [],
  jungleSceneryList = [],
  camera,
  orbitControls,
  outbox = createOutbox(256),
  settings = null,
  resolveLocationHash = () => (typeof window !== 'undefined' ? window.location.hash : ''),
}) {
  function getActiveBoss() {
    if (state.level === 3 && boaBoss) return boaBoss;
    if (state.level === 2 && canyonBoss) return canyonBoss;
    return boss;
  }

  function getWaterfallFloorY(z) {
    if (state.level !== 3 || getStateCaps(state.fsm.current).phase !== 1) return 0;
    const wf = jungleSceneryList.waterfallRig;
    return wf && z >= wf.currPos.z ? 14.0 : 0.0;
  }

  function hasNextStage() {
    return (
      (state.level === 1 && canyonSceneryList.length > 0) || (state.level === 2 && jungleSceneryList.length > 0)
    );
  }

  // Forward handles broken across circular subsystem boundaries (fsm <-> director <-> combat <-> mission)
  let missionApi = null;
  let bossSysApi = null;
  let directorApi = null;

  const fsm = createGameFsm({
    state,
    onExit: (from, to, ev, payload) => directorApi?.onExitState(from, to, ev, payload),
    onEnter: (to, from, ev, payload) => directorApi?.onEnterState(to, from, ev, payload),
  });

  const physicsEngine = createPhysicsEngine({
    state,
    kin,
    shipHitboxParts: arwing?.hitboxParts || null,
  });

  directorApi = createTransitionDirector({
    state,
    kin,
    fsm,
    outbox,
    hasNextStage,
    onBossApproachStart: () => {
      missionApi.fleeActiveEnemies();
      missionApi.releaseAllRings();
      if (hasAnchoredApproach(state.level) && !state.debugBossIngressOff) {
        missionApi.prepareAnchoredBossApproach(state.level);
      } else {
        state.bossApproachActive = false;
      }
      outbox.emit(SIM_EVENT.AUDIO_STINGER, 0, 0, 0, 0, 'approach');
      outbox.emit(
        SIM_EVENT.COMMS_PUSH,
        280,
        3.6,
        0,
        0,
        'PEPPY // VETERAN',
        'Massive dreadnought signature ahead! Clear the corridor and stand by!',
        '#ffbe4d'
      );
    },
    onBossSpawn: () => {
      let b;
      if (state.bossApproachActive) {
        state.phaseTimer = 0;
        b = state.level === 3 ? missionApi.revealAnchoredBoa() : getActiveBoss();
        state.bossRevealStartScrollZ = state.worldScrollZ;
        state.bossRevealEntrySpeed = state.worldSpeed;
        state.bossRevealScrollRem = Math.max(0, state.bossApproachTargetScrollZ - state.worldScrollZ);
        b.root.scale.setScalar(b.isSerpentine ? 0.84 : 1);
      } else {
        b = missionApi.spawnBossForPhase2(state.level, false);
        b.root.scale.setScalar(b.isSerpentine ? 0.84 : 1);
      }
      for (let i = 0; i < b.barbettes.length; i++) b.barbettes[i].fireCooldown = 2.6;
      b.beamTimer = 4.2;
      outbox.emit(SIM_EVENT.AUDIO_CROSSFADE_BGM, 0.8);
    },
    onBossArm: () => {
      const b = getActiveBoss();
      const wasAnchored = state.bossApproachActive;
      state.bossApproachActive = false;
      if (b.baseRootZ !== undefined) {
        b.currRootZ = b.baseRootZ;
        b.prevRootZ = b.baseRootZ;
        b.root.position.z = b.baseRootZ;
      }
      const bd = state.level === 3 ? jungleSceneryList.bossBackdrop : null;
      if (bd && bd.userData.baseZ !== undefined) {
        bd.userData.currZ = bd.userData.baseZ;
        bd.userData.prevZ = bd.userData.baseZ;
        bd.position.z = bd.userData.baseZ;
      }
      b.root.scale.setScalar(1);
      if (!b.isAerial && !b.isSerpentine && b.subPhase !== 'SINKING') {
        b.carrierHull.position.y = 0;
        b.carrierHull.rotation.z = 0;
      }
      if (wasAnchored) sector.cullBossArenaObstaclesOnly();
      state.invulnTimer = 0;
      state.phaseInvulnTimer = 1.5;
      state.trauma = 0;
      bossSysApi.pushBossIntroComms(state.level);
    },
    onVictoryCue: () => outbox.emit(SIM_EVENT.AUDIO_STINGER, 0, 0, 0, 0, 'victory'),
    onVictorySwap: (nextState) => missionApi.performVictoryAdvance(nextState),
    onDeathDiveStart: () => {
      missionApi.fleeActiveEnemies();
    },
    onDeathSpark: (step) => {
      const side = step % 2 === 0 ? -1.4 : 1.4;
      _vA.set(kin.shipPos.x + side, kin.shipPos.y + 0.35, kin.shipPos.z + 2.2);
      combat.spawnFireball(_vA, 0.22, false);
    },
    onDeathDetonate: () => {
      missionApi.fleeActiveEnemies();
      missionApi.releaseAllRings();
      combat.explodeRemainingShipParts();
      combat.spawnFireball(kin.shipPos, 2.6, true);
      state.trauma = 0.95;
    },
    onDeathEnd: () => missionApi.finalizeEndMission(false, true),
  });

  const combat = createCombatSystem({
    state,
    kin,
    fsm,
    arenas,
    camera,
    outbox,
    physicsEngine,
    getActiveBoss,
    getWaterfallFloorY,
    settings,
  });

  const sector = createSectorController({
    state,
    kin,
    fsm,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    outbox,
    physicsEngine,
    spawnEnemy: combat.spawnEnemy,
    spawnRing: combat.spawnRing,
    damagePlayer: combat.damagePlayer,
  });

  const getBossBackdrop = () => (state.level === 3 ? jungleSceneryList.bossBackdrop || null : null);

  bossSysApi = createBossSystem({
    state,
    kin,
    outbox,
    physicsEngine,
    getActiveBoss,
    getBossBackdrop,
    spawnEnemyBolt: combat.spawnEnemyBolt,
    spawnFireball: combat.spawnFireball,
    damagePlayer: combat.damagePlayer,
  });

  missionApi = createMissionDirector({
    state,
    kin,
    fsm,
    boss,
    canyonBoss,
    boaBoss,
    arenas,
    canyonSceneryList,
    jungleSceneryList,
    orbitControls,
    outbox,
    physicsEngine,
    director: directorApi,
    sector,
    bossSys: bossSysApi,
    combat,
    getActiveBoss,
    resolveLocationHash,
  });

  const collisions = createCollisionSystem({
    state,
    kin,
    arenas,
    physicsEngine,
    getActiveBoss,
    outbox,
    spawnFireball: combat.spawnFireball,
    spawnRicochet: combat.spawnRicochet,
    spawnShearedEnemyParts: combat.spawnShearedEnemyParts,
    spawnBossSubpartDebris: combat.spawnBossSubpartDebris,
    startEnemyAgony: combat.startEnemyAgony,
    detonateEnemy: combat.detonateEnemy,
    triggerBossVictory: missionApi.triggerBossVictory,
  });

  combat.bindCollisionHooks({
    resolvePlayerHitEnemies: collisions.resolvePlayerHitEnemies,
    resolvePlayerHitBoss: collisions.resolvePlayerHitBoss,
    destroyShieldGen: collisions.destroyShieldGen,
    triggerBossVictory: missionApi.triggerBossVictory,
  });

  const cameraRig = createCameraRig({
    state,
    kin,
    keys,
    arwing,
    arenas,
    outbox,
    getActiveScenery: sector.getActiveScenery,
    getActiveBoss,
    getBossBackdrop,
  });

  const sectorCheckpoints = createSectorCheckpointRuntime({
    state,
    kin,
    boss,
    canyonBoss,
    boaBoss,
    arenas,
    jungleSceneryList,
    outbox,
    physicsEngine,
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
    if (state.fsm.activePhase === 1 && state.worldSpeed > 0) {
      state.worldScrollZ += state.worldSpeed * simDt;
    }
    if (state.worldSpeed > 0) sector.stepScenery(simDt);
    combat.stepEnemies(simDt);
    combat.stepRings(simDt);
    combat.stepProjectiles(simDt);
    combat.stepFireballs(simDt);
    combat.stepDebris(simDt);
    cameraRig.stepDeathCamera(simDt);
  }

  function stepEndedAmbient(dt) {
    if (state.endScreenGuardTimer > 0) {
      state.endScreenGuardTimer = Math.max(0, state.endScreenGuardTimer - dt);
    }
    if (state.fsm.current === GAME_STATE.GAME_OVER) {
      state.worldSpeed = 0;
      combat.stepEnemies(dt);
      combat.stepProjectiles(dt);
      combat.stepFireballs(dt * 0.65);
      combat.stepDebris(dt * 0.65);
      cameraRig.stepEndedCamera(dt);
      return;
    }
    state.worldSpeed = Math.max(18, state.worldSpeed * Math.exp(-1.5 * dt));
    if (state.fsm.activePhase === 1) state.worldScrollZ += state.worldSpeed * dt * 0.55;
    sector.stepScenery(dt * 0.55);
    combat.stepFireballs(dt * 0.65);
    combat.stepDebris(dt * 0.65);
    cameraRig.stepEndedCamera(dt);
  }

  function stepPlayerTimers(simDt, caps) {
    if (!caps.freezePhaseInvuln && state.phaseInvulnTimer > 0) {
      state.phaseInvulnTimer = Math.max(0, state.phaseInvulnTimer - simDt);
    }
    if (state.invulnTimer > 0) state.invulnTimer = Math.max(0, state.invulnTimer - simDt);
    if (state.terrainInvulnTimer > 0) state.terrainInvulnTimer = Math.max(0, state.terrainInvulnTimer - simDt);
    if (state.rollCooldown > 0) state.rollCooldown = Math.max(0, state.rollCooldown - simDt);
    if (state.bankTapTimer > 0) {
      state.bankTapTimer = Math.max(0, state.bankTapTimer - simDt);
      if (state.bankTapTimer === 0) state.bankTapDir = 0;
    }
    if (state.rollDeflectFlash > 0) state.rollDeflectFlash = Math.max(0, state.rollDeflectFlash - simDt);
    if (state.shipDamage?.commsCooldown > 0) {
      state.shipDamage.commsCooldown = Math.max(0, state.shipDamage.commsCooldown - simDt);
    }
    if (state.shield > 0 && state.shield <= 25) outbox.emit(SIM_EVENT.AUDIO_LOW_SHIELD);
  }

  function stepPhysics(dt) {
    state.simTime += dt;
    if (state.damageFlashTimer > 0) {
      state.damageFlashTimer -= dt;
      if (state.damageFlashTimer <= 0) outbox.emit(SIM_EVENT.DAMAGE_VIGNETTE, 0);
    }
    fsm.step(dt);
    directorApi.update(dt);

    const caps = getStateCaps(state.fsm.current);
    if (caps.worldTick === 'IDLE' || caps.worldTick === 'FROZEN') return;
    if (caps.worldTick === 'DYING') {
      stepDyingWorld(dt);
      return;
    }
    if (caps.worldTick === 'ENDED_AMBIENT') {
      stepEndedAmbient(dt);
      return;
    }

    const simDt = dt * (state.timeScale ?? 1);
    stepPlayerTimers(simDt, caps);

    const { boostOffsetZ, targetFocal, scrollDelta = null } = cameraRig.stepThrustAndSpeed(simDt);
    cameraRig.stepShipRig(simDt);
    combat.stepWeaponsAndLock(simDt);
    sector.stepScenery(simDt, scrollDelta);

    const activeBoss = getActiveBoss();
    const cacheBossMatrices = Boolean(activeBoss?.root?.visible);
    if (cacheBossMatrices) {
      activeBoss._matrixCacheTickActive = true;
      invalidateBossMatrices(activeBoss);
    }

    if (caps.phase === 1) {
      sector.stepPhase1Director(simDt);
      if (state.bossApproachActive) bossSysApi.stepAnchoredBossApproach(simDt);
    } else {
      bossSysApi.stepPhase2Boss(simDt);
    }

    combat.stepEnemies(simDt);
    combat.stepRings(simDt);
    combat.stepProjectiles(simDt);

    if (cacheBossMatrices) {
      activeBoss._matrixCacheTickActive = false;
      invalidateBossMatrices(activeBoss);
    }
    combat.stepFireballs(simDt);
    combat.stepDebris(simDt);
    combat.stepAirframeDamageVfx(simDt);
    cameraRig.stepCorridorCamera(simDt, boostOffsetZ, targetFocal);
  }

  function syncActiveBossMatrices() {
    const b = getActiveBoss();
    if (b?.root?.visible) syncBossMatrices(b);
  }

  return {
    outbox,
    fsm,
    physicsEngine,
    savePrevState: cameraRig.savePrevState,
    stepPhysics,
    syncActiveBossMatrices,
    startMission: missionApi.startMission,
    retrySector: missionApi.retrySector,
    enterLevel2: missionApi.enterLevel2,
    enterLevel3: missionApi.enterLevel3,
    enterPhase2Boss: missionApi.enterPhase2Boss,
    startBossReveal: missionApi.startBossReveal,
    skipTransition: () => directorApi.skip(),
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
