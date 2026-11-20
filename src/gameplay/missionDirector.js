import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { stepBoaKinematics } from '../physics/boaKinematics.js';
import { spawnLevel2Wave, spawnLevel3Wave } from './patterns.js';

const _vA = new THREE.Vector3();

/**
 * Mission lifecycle director: level entries, boss spawning, mission start/end UI events,
 * sector checkpoints, and victory transitions.
 */
export function createMissionDirector({
  state,
  kin,
  boss,
  canyonBoss,
  boaBoss,
  arenas,
  canyonSceneryList,
  jungleSceneryList,
  orbitControls,
  outbox,
  director,
  sector,
  bossSys,
  combat,
  getActiveBoss,
  resolveLocationHash,
}) {
  const { enemyPoolList } = arenas;

  function releaseAllEnemies() {
    for (let i = 0; i < enemyPoolList.length; i++) enemyPoolList[i].releaseAll();
  }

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
    state.dying = false;
    state.shipDestroyed = false;
    state.canRetrySector = false;
    state.endScreenGuardTimer = 0;
    state.invulnTimer = 0;
    state.phaseInvulnTimer = 0;
    state.terrainInvulnTimer = 0;
    state.weaponsHold = false;
    state.trauma = 0;
    state.damageFlashTimer = 0;
    kin.shipPos.z = 0;
    kin.shipPrevPos.z = 0;
    kin.rollAngle = 0;
    kin.pitch = 0;
    kin.pitchVel = 0;
    kin.yaw = 0;
    kin.yawVel = 0;
    kin.bank = 0;
    kin.bankVel = 0;
    kin.currAttitudeQuat?.identity?.();
    kin.prevAttitudeQuat?.identity?.();
    kin.currRollQuat?.identity?.();
    kin.prevRollQuat?.identity?.();
    kin.camShake?.set(0, 0, 0);
    kin.camPrevShake?.set(0, 0, 0);
    kin.shipJolt?.set(0, 0, 0);
    kin.shipPrevJolt?.set(0, 0, 0);
    outbox.emit(SIM_EVENT.DAMAGE_VIGNETTE, 0);
    outbox.emit(SIM_EVENT.DESATURATE, 0);
    state.rmbHeld = false;
    state.rmbHoldTime = 0;
    state.lockedTarget = null;
    state.lockedTargetGen = 0;
  }

  function endMission(victory, showRetry = false) {
    state.ended = true;
    state.dying = false;
    state.canRetrySector = Boolean(!victory && showRetry);
    state.endScreenGuardTimer = 0.45;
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
    state.weaponsHold = true;
    state.score += 5000;
    b.bridgeCoreGroup.getWorldPosition(_vA);
    combat.spawnFireball(_vA, 3.8, true);
    const spk = b.isSerpentine ? 'BOA COMMANDER' : b.isAerial ? 'CANYON COMMANDER' : 'IRON COMMANDER';
    const msg = b.isSerpentine
      ? 'Impossible! Mecha-Boa spine coils overloaded... plunging into the Guiana lagoon!'
      : b.isAerial
        ? 'No! Goliath core critical... crashing into the canyon!'
        : 'Impossible! Carrier hull breached... abandoning bridge!';
    outbox.emit(SIM_EVENT.COMMS_PUSH, 190, 4.5, 0, 0, spk, msg, '#ff4c65');
    director.start('bossVictory');
  }

  function enterLevel2() {
    sector.applyBiomeTargets(2, false);
    state.phase = 1;
    state.phaseTimer = 0;
    state.waveCursor = 0;
    state.ringCursor = 0;
    state.plateauY = 0;
    state.levelTransitionTimer = 3.0;
    state.invulnTimer = 0;
    state.terrainInvulnTimer = 0;
    state.phaseInvulnTimer = 3.0;
    state.shield = Math.min(100, state.shield + 35);
    hideAllBosses();
    releaseAllEnemies();
    sector.syncSceneryVisibility();
    combat.spawnRing(0, 6.2, -62, true);
    outbox.emit(
      SIM_EVENT.COMMS_PUSH,
      360,
      4.8,
      0,
      0,
      'FOX // LEADER',
      'Iron Bastion down! Entering Red Canyon river sector — watch for ground crawlers and rock spires!',
      '#57e6ff'
    );
  }

  function enterLevel3() {
    sector.applyBiomeTargets(3, false);
    state.phase = 1;
    state.phaseTimer = 0;
    state.waveCursor = 0;
    state.ringCursor = 0;
    state.levelTransitionTimer = 3.0;
    state.invulnTimer = 0;
    state.terrainInvulnTimer = 0;
    state.phaseInvulnTimer = 3.0;
    state.shield = Math.min(100, state.shield + 35);
    sector.resetJungleCorridor(14.0);
    sector.setFlightAltitude(14.0);
    hideAllBosses();
    releaseAllEnemies();
    sector.syncSceneryVisibility();
    combat.spawnRing(0, 20.2, -62, true);
    outbox.emit(
      SIM_EVENT.COMMS_PUSH,
      360,
      4.8,
      0,
      0,
      'FOX // LEADER',
      'Goliath crushed! Climbing onto the Guiana Amazon plateau — brace for the great waterfall drop!',
      '#44f59a'
    );
  }

  function spawnBossForPhase2(lvl, releaseEnemies = true) {
    state.plateauY = 0;
    kin.shipPos.y = clamp(kin.shipPos.y, 2.2, 20.5);
    kin.shipPrevPos.y = kin.shipPos.y;
    sector.syncSceneryVisibility();

    const b = getActiveBoss();
    hideAllBosses();
    state.phase = 2;
    state.phaseTimer = 0;
    b.root.visible = true;
    b.root.scale.setScalar(1);
    b.subPhase = 'A';
    b.coreMaxHp = lvl === 3 ? 320 : lvl === 2 ? 280 : 220;
    b.coreHp = b.coreMaxHp;
    b.coreSphere.visible = false;
    b.shutterL.position.x = -1.2;
    b.shutterR.position.x = 1.2;
    b.sinkTimer = 0;
    b.atkState = 'STALK';
    b.atkTimer = 3.4;
    b.atkDur = 3.4;
    b.atkCycle = 0;
    b.strikeAimX = 0;
    b.strikeAimY = 7;
    b.bodyHitCooldown = 0;
    bossSys.resetBossBeam(b);
    b.carrierHull.position.set(0, b.isAerial && !b.isSerpentine ? 9.8 : 0, 0);
    b.carrierHull.rotation.set(0, 0, 0);
    if (b.isSerpentine) stepBoaKinematics(b, 0, kin.shipPos, 0);
    bossSys.resetBossSubparts(b, lvl);
    if (releaseEnemies) releaseAllEnemies();
    sector.cullBossArenaScenery();
    if (lvl === 3 && jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = true;
    return b;
  }

  function performVictoryAdvance() {
    if (state.level === 1 && canyonSceneryList.length > 0) {
      enterLevel2();
      outbox.emit(SIM_EVENT.AUDIO_FANFARE, 1);
      outbox.emit(SIM_EVENT.AUDIO_CROSSFADE_BGM, 0.8);
    } else if (state.level === 2 && jungleSceneryList.length > 0) {
      enterLevel3();
      outbox.emit(SIM_EVENT.AUDIO_FANFARE, 1);
      outbox.emit(SIM_EVENT.AUDIO_CROSSFADE_BGM, 0.8);
    } else {
      endMission(true, false);
    }
  }

  function enterPhase2Boss(levelOverride) {
    director.cancel();
    sanitizeCombatState();
    state.cinematicCam = 'CHASE';
    state.timeScale = 1;
    state.bossRevealT = 1;
    state.warpLinesBoost = 0;
    if (levelOverride === 1 || levelOverride === 2 || levelOverride === 3) {
      sector.applyBiomeTargets(levelOverride, true);
    }
    const lvl = state.level;
    spawnBossForPhase2(lvl, true);
    state.phaseInvulnTimer = 1.5;
    bossSys.pushBossIntroComms(lvl);
    outbox.emit(SIM_EVENT.AUDIO_CROSSFADE_BGM, 0.6);
  }

  function resolveStartOptions(options) {
    const opts = typeof options === 'object' && options !== null ? options : { jumpToBoss: Boolean(options) };
    const hash = resolveLocationHash();
    const isLvl3Hash =
      hash === '#level3' ||
      hash === '#amazon' ||
      hash === '#jungle' ||
      hash === '#guyane' ||
      hash === '#boss3' ||
      hash === '#boa';
    const isLvl2Hash = hash === '#level2' || hash === '#canyon' || hash === '#boss2';
    const startLvl = opts.startLevel || (isLvl3Hash ? 3 : isLvl2Hash ? 2 : 1);
    const jumpToBoss = Boolean(
      opts.jumpToBoss || hash === '#boss' || hash === '#boss2' || hash === '#boss3' || hash === '#boa'
    );
    return { startLvl, jumpToBoss };
  }

  function spawnInitialSectorEncounter(startLvl) {
    if (startLvl === 3) {
      spawnLevel3Wave(0, combat.spawnEnemy, outbox, 14.0);
      state.waveCursor = 1;
      combat.spawnRing(0, 20.0, -58, true);
      outbox.emit(
        SIM_EVENT.COMMS_PUSH,
        360,
        4.6,
        0,
        0,
        'FOX // LEADER',
        'Entering Guiana Amazon plateau! Skim the emerald canopy and brace for the waterfall drop!',
        '#44f59a'
      );
      return;
    }
    if (startLvl === 2) {
      spawnLevel2Wave(0, combat.spawnEnemy, outbox);
      state.waveCursor = 1;
      combat.spawnRing(0, 6.0, -58, true);
      outbox.emit(
        SIM_EVENT.COMMS_PUSH,
        360,
        4.6,
        0,
        0,
        'FOX // LEADER',
        'Entering Red Canyon river! Dodge the sandstone spires and intercept ground crawlers!',
        '#57e6ff'
      );
      return;
    }
    combat.spawnEnemy('xfoil', -7, 8.5, -72, 0);
    combat.spawnEnemy('xfoil', 7, 7.0, -80, 1.5);
    combat.spawnRing(0, 5.2, -56, true);
    outbox.emit(
      SIM_EVENT.COMMS_PUSH,
      360,
      4.4,
      0,
      0,
      'FOX // LEADER',
      'All wings report in! Thread the oil-rig legs and watch for X-Foils!',
      '#57e6ff'
    );
  }

  function startMission(options = false) {
    const { startLvl, jumpToBoss } = resolveStartOptions(options);
    director.cancel();
    outbox.emit(SIM_EVENT.AUDIO_INIT);
    outbox.emit(SIM_EVENT.AUDIO_RESET_BGM);
    outbox.emit(SIM_EVENT.AUDIO_UI_CLICK, 880);
    state.started = true;
    state.ended = false;
    sector.applyBiomeTargets(startLvl, true);
    state.levelTransitionTimer = 0;
    state.phase = 1;
    state.phaseTimer = 0;
    state.worldSpeed = 72;
    state.worldScrollZ = 0;
    state.cinematicCam = 'CHASE';
    state.timeScale = 1;
    state.bossRevealT = 1;
    state.warpLinesBoost = 0;
    state.score = 0;
    state.shield = 100;
    state.boost = 100;
    state.bombs = 3;
    state.weaponTier = 1;
    state.waveCursor = 0;
    state.ringCursor = 0;
    state.simPaused = false;
    state.wasBoosting = false;
    state.wasBraking = false;
    sanitizeCombatState();
    state.checkpoint = { level: startLvl, score: 0, weaponTier: 1, bombs: 3 };
    orbitControls.enabled = false;

    arenas.releaseAll();
    if (startLvl === 3 && !jumpToBoss) {
      sector.resetJungleCorridor(14.0);
      sector.setFlightAltitude(14.0);
    } else {
      state.plateauY = 0;
      sector.setFlightAltitude(0);
    }

    hideAllBosses();
    sector.syncSceneryVisibility();
    kin.focal = 20;
    outbox.emit(SIM_EVENT.MISSION_UI_START);

    if (jumpToBoss) enterPhase2Boss();
    else {
      spawnInitialSectorEncounter(startLvl);
      state.phaseInvulnTimer = 2.5;
      state.weaponsHold = true;
      director.start('missionIntro');
    }
  }

  function retrySector() {
    const cp = state.checkpoint || { level: state.level, score: 0, weaponTier: 1, bombs: 2 };
    startMission({ startLevel: cp.level, jumpToBoss: false });
    state.score = cp.score;
    state.weaponTier = cp.weaponTier;
    state.bombs = cp.bombs;
    state.invulnTimer = 0;
    state.phaseInvulnTimer = 2.5;
  }

  return {
    fleeActiveEnemies,
    spawnBossForPhase2,
    performVictoryAdvance,
    triggerBossVictory,
    endMission,
    enterLevel2,
    enterLevel3,
    enterPhase2Boss,
    startMission,
    retrySector,
  };
}
