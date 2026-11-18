import * as THREE from 'three';
import { clamp, lerp, easeInOutCubic, stepCriticallyDampedSpring, perlin1D } from '../core/math.js';
import { LIFE_STATE } from '../core/arena.js';
import { CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../entities/scenery.js';
import { resolveSteerInput } from '../input/steer.js';
import { NOOP_HAPTICS } from '../input/haptics.js';
import {
  fireEnemyAttack,
  getEnemyMaxHp,
  getEnemyStartY,
  getSurfaceEnemyY,
  isSurfaceEnemy,
  spawnLevel2Wave,
  spawnLevel3Wave,
  stepEnemyMotion,
} from './patterns.js';
import { stepBoaKinematics } from '../entities/AmazonBoaBoss.js';
import { createTransitionDirector } from './transitionDirector.js';

// Pre-allocated scratch math objects (zero runtime heap allocation)
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _quat = new THREE.Quaternion();
const _mat4 = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const _negZ = new THREE.Vector3(0, 0, -1);
const _zAxis = new THREE.Vector3(0, 0, 1);

const LASER_OFFSETS_T1 = [new THREE.Vector3(0, -0.1, -2.5)];
const LASER_OFFSETS_T2 = [new THREE.Vector3(-1.85, -0.28, -1.6), new THREE.Vector3(1.85, -0.28, -1.6)];
const LASER_OFFSETS_T3 = [
  new THREE.Vector3(0, -0.1, -2.6),
  new THREE.Vector3(-2.05, -0.28, -1.6),
  new THREE.Vector3(2.05, -0.28, -1.6),
];
const SPREAD_ANGLES = [-0.14, 0, 0.14];

function applyBorderCushion(val, pos, minBound, maxBound, cushion) {
  if (pos > maxBound - cushion && val > 0) {
    const t = clamp((maxBound - pos) / cushion, 0, 1);
    return val * t * t * (3 - 2 * t);
  }
  if (pos < minBound + cushion && val < 0) {
    const t = clamp((pos - minBound) / cushion, 0, 1);
    return val * t * t * (3 - 2 * t);
  }
  return val;
}

/**
 * Deterministic 60Hz gameplay simulation backed by fixed-capacity Arena pools,
 * explicit in-screen/offscreen entity lifecycles, critically damped corridor kinematics,
 * and zero runtime allocations.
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
  sound,
  comms,
  orbitControls,
  haptics = NOOP_HAPTICS,
  onExposurePulse = () => {},
  onFogNear = () => {},
}) {
  const { projectilePool, fireballPool, boltVariants } = arenas;
  const enemyPoolList = arenas.enemyPoolList;
  const ringPoolList = arenas.ringPoolList;
  const getActiveBoss = () => {
    if (state.level === 3 && boaBoss) return boaBoss;
    if (state.level === 2 && canyonBoss) return canyonBoss;
    return boss;
  };
  const getWaterfallFloorY = (z) => {
    if (state.level !== 3 || state.phase !== 1) return 0;
    const wf = jungleSceneryList.waterfallRig;
    return wf && z >= wf.currPos.z ? 14.0 : 0.0;
  };

  const bossGenProxy = { isBossGen: true, gen: null, currPos: new THREE.Vector3(), alive: true, genId: 1 };
  const bossCoreProxy = { isBossCore: true, currPos: new THREE.Vector3(), alive: true, genId: 1 };
  const damageVigEl = document.getElementById('damage-vignette');

  function spawnFireball(pos, scale = 1.0, big = false) {
    const f = fireballPool.acquire();
    f.group.position.copy(pos);
    f.group.scale.setScalar(scale);
    f.group.visible = true;
    f.age = 0;
    f.life = big ? 1.15 : 0.65;
    f.scale = scale;
    f.puffCount = big ? 7 : 4;
    f.coreOpacity = 1;
    f.shockOpacity = 0.9;
    f.puffOpacity = 0.85;
    f.coreScale = 1;
    f.shockScale = 1;
    _mat4.lookAt(camera.position, pos, _up);
    f.shockQuat.setFromRotationMatrix(_mat4);

    for (let i = 0; i < 7; i++) {
      const p = f.puffs[i];
      if (i < f.puffCount) {
        p.visible = true;
        p.position.set(0, 0, 0);
        p.scale = p.userData.baseScale;
        _vDir.set(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5);
        if (_vDir.lengthSq() < 1e-4) _vDir.set(0, 1, 0);
        _vDir.normalize().multiplyScalar(5 + Math.random() * 8);
        p.userData.vel.copy(_vDir);
      } else {
        p.visible = false;
      }
    }

    const tier = big ? (scale >= 3.2 ? 'boss' : 'medium') : 'small';
    sound.playExplosion(tier, clamp((pos.x - kin.shipPos.x) / 18, -1, 1), pos.distanceTo(kin.shipPos));
    if (big) {
      state.trauma = clamp(state.trauma + 0.72, 0, 1);
      haptics.explosion();
    }
  }

  function spawnEnemy(kind, startX, startY, startZ, patternOffset = 0, pattern = 'weave') {
    const e = arenas.acquireEnemy(kind);
    const floorY = getWaterfallFloorY(startZ);
    const y = getEnemyStartY(kind, startY, floorY);
    e.currPos.set(startX, y, startZ);
    e.prevPos.copy(e.currPos);
    e.currQuat.identity();
    e.prevQuat.identity();
    e.mesh.position.copy(e.currPos);
    e.mesh.quaternion.identity();
    e.mesh.visible = true;
    e.baseX = startX;
    e.baseY = y;
    e.floorY = floorY;
    e.hp = getEnemyMaxHp(kind);
    e.age = 0;
    e.patternOffset = patternOffset;
    e.pattern = pattern;
    e.fleeing = false;
    e.fireTimer = 0.85 + Math.random() * 0.9;
    e.inScreen = startZ >= -155 && startZ <= -2;
    e.lifeState = e.inScreen ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;
  }

  function spawnRing(x, y, z, isUpgrade = false) {
    const r = arenas.acquireRing(isUpgrade);
    r.currPos.set(x, y, z);
    r.prevPos.copy(r.currPos);
    r.mesh.position.copy(r.currPos);
    r.mesh.rotation.z = 0;
    r.mesh.visible = true;
    r.inScreen = z >= -170 && z <= 14;
    r.lifeState = r.inScreen ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;
  }

  function spawnPlayerLaser() {
    _euler.set(kin.aimPitch, kin.aimYaw, 0, 'YXZ');
    _vDir.copy(_negZ).applyEuler(_euler).normalize();

    const offsets =
      state.weaponTier === 1 ? LASER_OFFSETS_T1 : state.weaponTier === 2 ? LASER_OFFSETS_T2 : LASER_OFFSETS_T3;
    const variant = state.weaponTier >= 3 ? boltVariants.hyper : boltVariants.single;
    const dmg = state.weaponTier >= 3 ? 16 : 12;

    for (let i = 0; i < offsets.length; i++) {
      const p = projectilePool.acquire();
      p.mesh.geometry = variant.geo;
      p.mesh.material = variant.mat;
      p.currPos.copy(kin.shipPos).add(offsets[i]);
      p.prevPos.copy(p.currPos);
      p.mesh.position.copy(p.currPos);
      p.mesh.quaternion.setFromUnitVectors(_negZ, _vDir);
      p.mesh.visible = true;
      p.vel.copy(_vDir).multiplyScalar(198);
      p.fromPlayer = true;
      p.homing = false;
      p.target = null;
      p.targetGenId = 0;
      p.damage = dmg;
      p.life = 1.15;
      p.inScreen = true;
      p.lifeState = LIFE_STATE.ACTIVE_IN_SCREEN;
    }
    sound.playLaser(state.weaponTier, clamp(kin.shipPos.x / 18, -1, 1));
  }

  function spawnHomingBolt(targetObj) {
    const p = projectilePool.acquire();
    const variant = boltVariants.homing;
    p.mesh.geometry = variant.geo;
    p.mesh.material = variant.mat;
    p.currPos.copy(kin.shipPos).add(_vA.set(0, -0.2, -2.6));
    p.prevPos.copy(p.currPos);
    p.mesh.position.copy(p.currPos);
    p.mesh.quaternion.identity();
    p.mesh.visible = true;
    p.vel.set(0, 0, -135);
    p.fromPlayer = true;
    p.homing = true;
    p.target = targetObj;
    p.targetGenId = targetObj ? targetObj.genId || 0 : 0;
    p.damage = 48;
    p.life = 2.2;
    p.inScreen = true;
    p.lifeState = LIFE_STATE.ACTIVE_IN_SCREEN;
    sound.playHomingRelease();
  }

  function spawnEnemyBolt(fromPos, dirVec, speed = 58, silent = false) {
    const p = projectilePool.acquire();
    const variant = boltVariants.enemy;
    p.mesh.geometry = variant.geo;
    p.mesh.material = variant.mat;
    p.currPos.copy(fromPos);
    p.prevPos.copy(fromPos);
    p.mesh.position.copy(fromPos);
    p.mesh.quaternion.identity();
    p.mesh.visible = true;
    p.vel.copy(dirVec).normalize().multiplyScalar(speed);
    p.fromPlayer = false;
    p.homing = false;
    p.target = null;
    p.targetGenId = 0;
    p.damage = 11;
    p.life = 3.2;
    p.inScreen = true;
    p.lifeState = LIFE_STATE.ACTIVE_IN_SCREEN;
    if (!silent) {
      sound.playEnemyFire(clamp((fromPos.x - kin.shipPos.x) / 18, -0.85, 0.85), fromPos.distanceTo(kin.shipPos));
    }
  }

  function destroyShieldGen(gen) {
    if (!gen.alive) return;
    const b = getActiveBoss();
    gen.alive = false;
    gen.rotor.visible = false;
    gen.dome.visible = false;
    gen.group.getWorldPosition(_vA);
    spawnFireball(_vA, 2.2, true);
    state.score += 1200;

    let remaining = 0;
    for (let i = 0; i < b.shieldGens.length; i++) {
      if (b.shieldGens[i].alive) remaining++;
    }
    if (remaining === 0) {
      b.subPhase = 'B';
      b.coreSphere.visible = true;
      const openMsg = b.isSerpentine
        ? 'All 4 spine reactor coils shattered! Mecha-Boa fangs opening — aim inside the maw!'
        : b.isAerial
          ? 'All 4 thruster pods down! Goliath central core jaws are opening!'
          : 'Shield generators down! The Bridge Core shutters are opening!';
      comms.pushComms('SLIPPY // TECH', openMsg, '#44f59a', 470, 4.5);
    } else {
      comms.pushComms(
        'FALCO // WING',
        `Generator destroyed! ${remaining} shield dome${remaining > 1 ? 's' : ''} left!`,
        '#57e6ff',
        330,
        3.2
      );
    }
  }

  function endMission(victory, showRetry = false) {
    state.ended = true;
    sound.silenceEngine?.();
    sound.playFanfare(victory);
    document.getElementById('end-eyebrow').textContent = victory ? 'MISSION ACCOMPLISHED' : 'ARWING CRITICAL';
    const scoreStr = String(state.score).padStart(6, '0');
    const winMeta = {
      1: ['IRON BASTION SUNK', `Carrier destroyed! Sector 01 secured. Final Score: ${scoreStr}`],
      2: ['RED CANYON LIBERATED', `Both sectors cleared! Arizona Canyon secured. Final Score: ${scoreStr}`],
      3: [
        'AMAZONIAN CANOPY LIBERATED',
        `All 3 sectors cleared! Guiana Amazon & Mecha-Boa defeated. Final Score: ${scoreStr}`,
      ],
    };
    const [winTitle, winSummary] = winMeta[state.level] || winMeta[1];
    document.getElementById('end-title').textContent = victory ? winTitle : 'MISSION FAILED';
    document.getElementById('end-summary').textContent = victory
      ? winSummary
      : `G-Diffuser offline in Sector 0${state.level}. Score: ${scoreStr}`;
    const retryBtn = document.getElementById('btn-retry-sector');
    if (retryBtn) {
      retryBtn.style.display = showRetry ? '' : 'none';
      if (showRetry) retryBtn.textContent = `Retry Sector 0${state.checkpoint?.level || state.level}`;
    }
    document.getElementById('end-screen').classList.add('active');
  }

  function triggerBossVictory() {
    const b = getActiveBoss();
    if (b.subPhase === 'SINKING') return;
    b.subPhase = 'SINKING';
    resetBossBeam(b);
    b.coreHp = 0;
    state.invulnTimer = 99;
    state.score += 5000;
    b.bridgeCoreGroup.getWorldPosition(_vA);
    spawnFireball(_vA, 3.8, true);
    const spk = b.isSerpentine ? 'BOA COMMANDER' : b.isAerial ? 'CANYON COMMANDER' : 'IRON COMMANDER';
    const msg = b.isSerpentine
      ? 'Impossible! Mecha-Boa spine coils overloaded... plunging into the Guiana lagoon!'
      : b.isAerial
        ? 'No! Goliath core critical... crashing into the canyon!'
        : 'Impossible! Carrier hull breached... abandoning bridge!';
    comms.pushComms(spk, msg, '#ff4c65', 190, 4.5);
    director.start('bossVictory');
  }

  function damageBossArea(dmg) {
    const b = getActiveBoss();
    if (b.subPhase === 'A') {
      for (let i = 0; i < b.shieldGens.length; i++) {
        const gen = b.shieldGens[i];
        if (gen.alive) {
          gen.hp -= dmg;
          if (gen.hp <= 0) destroyShieldGen(gen);
          break;
        }
      }
    } else if (b.subPhase === 'B') {
      b.coreHp -= dmg;
      if (b.coreHp <= 0) triggerBossVictory();
    }
  }

  function damageEnemyPoolByNova(pool) {
    for (let i = pool.activeCount - 1; i >= 0; i--) {
      const e = pool.slots[pool.activeIndices[i]];
      if (e.currPos.z <= -160) continue;
      e.hp -= 120;
      if (e.hp > 0) continue;
      state.score += e.scoreVal;
      _vA.copy(e.currPos);
      pool.releaseSlotIndex(e.poolIdx);
      spawnFireball(_vA, 1.5, false);
    }
  }

  function triggerNovaBomb() {
    if (state.bombs <= 0 || !state.started || state.ended || state.simPaused) return;
    state.bombs--;
    sound.playNovaBomb();
    haptics.bomb();
    _vC.copy(kin.shipPos).add(_vA.set(0, 0, -42));
    spawnFireball(_vC, 4.8, true);

    for (let i = projectilePool.activeCount - 1; i >= 0; i--) {
      const p = projectilePool.slots[projectilePool.activeIndices[i]];
      if (!p.fromPlayer) projectilePool.releaseSlotIndex(p.poolIdx);
    }
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      damageEnemyPoolByNova(enemyPoolList[pi]);
    }
    if (state.phase === 2 && getActiveBoss().root.visible) damageBossArea(55);
  }

  function damagePlayer(amount) {
    if (state.invulnTimer > 0 || state.ended) return;
    if (state.rollTimer > 0) {
      sound.playDeflect();
      return;
    }
    state.shield = Math.max(0, state.shield - amount);
    state.invulnTimer = 0.65;
    state.trauma = clamp(state.trauma + 0.55, 0, 1);
    state.damageFlashTimer = 0.14;
    damageVigEl.style.opacity = '1';
    sound.playDamage();
    haptics.damage();

    if (state.shield <= 0) {
      state.checkpoint = {
        level: state.level,
        score: Math.round(state.score * 0.85),
        weaponTier: state.weaponTier,
        bombs: Math.max(2, state.bombs),
      };
      state.ended = true;
      sound.silenceEngine?.();
      director.start('playerDeath');
    }
  }

  function getActiveScenery() {
    if (state.level === 3 && jungleSceneryList.length > 0) return jungleSceneryList;
    if (state.level === 2 && canyonSceneryList.length > 0) return canyonSceneryList;
    return sceneryList;
  }

  function syncSceneryVisibility() {
    const active = getActiveScenery();
    for (const list of [sceneryList, canyonSceneryList, jungleSceneryList]) {
      if (list === active) continue;
      for (let i = 0; i < list.length; i++) {
        list[i].inScreen = false;
        list[i].mesh.visible = false;
      }
      list.syncInstances?.();
    }
    if (jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = false;
    for (let i = 0; i < active.length; i++) {
      const s = active[i];
      s.inScreen = s.kind === 'waterfall' ? s.currPos.z <= 46 : s.currPos.z > -255 && s.currPos.z < 16;
      s.mesh.visible = s.inScreen;
      s.flybyDone = false;
    }
  }

  function releaseAllEnemies() {
    for (let i = 0; i < enemyPoolList.length; i++) enemyPoolList[i].releaseAll();
  }

  function hideAllBosses() {
    boss.root.visible = false;
    if (canyonBoss) canyonBoss.root.visible = false;
    if (boaBoss) boaBoss.root.visible = false;
    if (jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = false;
  }

  function applyBiomeTargets(level, instant = false) {
    state.level = level;
    state.targetBiomeMix = level === 2 ? 1 : 0;
    state.targetJungleMix = level === 3 ? 1 : 0;
    if (instant) {
      state.biomeMix = state.targetBiomeMix;
      state.jungleMix = state.targetJungleMix;
    }
  }

  function resetJungleCorridor(plateauHeight = 14.0) {
    state.plateauY = plateauHeight;
    for (let i = 0; i < jungleSceneryList.length; i++) {
      const s = jungleSceneryList[i];
      if (s.kind === 'waterfall') {
        s.currPos.set(0, 0, -1480);
        s.prevPos.copy(s.currPos);
        s.diveCommsSent = false;
      } else {
        s.currPos.y = plateauHeight;
        s.prevPos.y = plateauHeight;
      }
      s.mesh.position.copy(s.currPos);
    }
  }

  function setFlightAltitude(floorY) {
    kin.shipPos.set(0, floorY + 6.5, 0);
    kin.shipPrevPos.copy(kin.shipPos);
    kin.shipVel.set(0, 0, 0);
    kin.camPos.set(0, floorY + 8.8, 13.5);
    kin.camPrevPos.copy(kin.camPos);
    kin.lookPos.set(0, floorY + 7.4, -52.0);
    _mat4.lookAt(kin.camPos, kin.lookPos, _up);
    kin.camQuat.setFromRotationMatrix(_mat4);
    kin.camPrevQuat.copy(kin.camQuat);
  }

  function enterLevel2() {
    applyBiomeTargets(2, false);
    state.phase = 1;
    state.phaseTimer = 0;
    state.waveCursor = 0;
    state.ringCursor = 0;
    state.plateauY = 0;
    state.levelTransitionTimer = 3.0;
    state.shield = Math.min(100, state.shield + 35);
    hideAllBosses();
    releaseAllEnemies();
    syncSceneryVisibility();
    spawnRing(0, 6.2, -62, true);
    comms.pushComms(
      'FOX // LEADER',
      'Iron Bastion down! Entering Red Canyon river sector — watch for ground crawlers and rock spires!',
      '#57e6ff',
      360,
      4.8
    );
  }

  function enterLevel3() {
    applyBiomeTargets(3, false);
    state.phase = 1;
    state.phaseTimer = 0;
    state.waveCursor = 0;
    state.ringCursor = 0;
    state.levelTransitionTimer = 3.0;
    state.shield = Math.min(100, state.shield + 35);
    resetJungleCorridor(14.0);
    setFlightAltitude(14.0);
    hideAllBosses();
    releaseAllEnemies();
    syncSceneryVisibility();
    spawnRing(0, 20.2, -62, true);
    comms.pushComms(
      'FOX // LEADER',
      'Goliath crushed! Climbing onto the Guiana Amazon plateau — brace for the great waterfall drop!',
      '#44f59a',
      360,
      4.8
    );
  }

  function resetBossSubparts(b, lvl) {
    const genHp = lvl === 3 ? 130 : lvl === 2 ? 120 : 100;
    for (let i = 0; i < b.shieldGens.length; i++) {
      const g = b.shieldGens[i];
      g.maxHp = genHp;
      g.alive = true;
      g.hp = genHp;
      g.rotor.visible = true;
      g.dome.visible = true;
    }
    const barbHp = lvl >= 2 ? 95 : 75;
    for (let i = 0; i < b.barbettes.length; i++) {
      const bar = b.barbettes[i];
      bar.alive = true;
      bar.hp = barbHp;
      bar.group.visible = true;
    }
  }

  function cullBossArenaScenery(activeScenery) {
    for (let i = 0; i < activeScenery.length; i++) {
      const s = activeScenery[i];
      const inArena = s.currPos.z > -140 && Math.abs(s.currPos.x) < 42;
      const outOfBounds = s.currPos.z < -180 || s.currPos.z > 14;
      if (s.kind === 'waterfall' || inArena || outOfBounds) {
        s.mesh.visible = false;
        s.inScreen = false;
      }
      if (state.level === 3 && s.mesh.visible) {
        s.currPos.y = 0;
        s.prevPos.y = 0;
        s.mesh.position.y = 0;
      }
    }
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
    state.invulnTimer = 0;
    state.trauma = 0;
    state.damageFlashTimer = 0;
    damageVigEl.style.opacity = '0';
    state.rmbHeld = false;
    state.rmbHoldTime = 0;
    state.lockedTarget = null;
    state.lockedTargetGen = 0;
  }

  function pushBossIntroComms(lvl) {
    const bossIntro = {
      1: ['IRON COMMANDER', 'Welcome to Iron Bastion, Cornerian! Witness our dreadnought shields!'],
      2: ['CANYON COMMANDER', 'You made it through Red Canyon! Face the Goliath Crusher!'],
      3: ['BOA COMMANDER', 'You survived the Guiana falls... now be crushed by the Mecha-Boa Constrictor!'],
    };
    const [spk, msg] = bossIntro[lvl] || bossIntro[1];
    comms.pushComms(spk, msg, '#ff4c65', 200, 4.8);
  }

  function spawnBossForPhase2(lvl, releaseEnemies = true) {
    state.plateauY = 0;
    kin.shipPos.y = clamp(kin.shipPos.y, 2.2, 20.5);
    kin.shipPrevPos.y = kin.shipPos.y;
    syncSceneryVisibility();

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
    resetBossBeam(b);
    b.carrierHull.position.set(0, b.isAerial && !b.isSerpentine ? 9.8 : 0, 0);
    b.carrierHull.rotation.set(0, 0, 0);
    if (b.isSerpentine) stepBoaKinematics(b, 0, kin.shipPos, 0);
    resetBossSubparts(b, lvl);
    if (releaseEnemies) releaseAllEnemies();
    cullBossArenaScenery(getActiveScenery());
    if (lvl === 3 && jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = true;
    return b;
  }

  function performVictoryAdvance() {
    if (state.level === 1 && canyonSceneryList.length > 0) {
      enterLevel2();
      sound.playFanfare?.(true);
      sound.crossfadeBgm?.(0.8);
    } else if (state.level === 2 && jungleSceneryList.length > 0) {
      enterLevel3();
      sound.playFanfare?.(true);
      sound.crossfadeBgm?.(0.8);
    } else {
      endMission(true, false);
    }
  }

  const director = createTransitionDirector({
    state,
    kin,
    onExposurePulse,
    onFogNear,
    onBossApproachStart: () => {
      fleeActiveEnemies();
      sound.playStinger?.('approach');
      comms.pushComms(
        'PEPPY // VETERAN',
        'Massive dreadnought signature ahead! Clear the corridor and stand by!',
        '#ffbe4d',
        280,
        3.6
      );
    },
    onBossSpawn: () => {
      const b = spawnBossForPhase2(state.level, false);
      b.root.scale.setScalar(0.84);
      for (let i = 0; i < b.barbettes.length; i++) b.barbettes[i].fireCooldown = 2.6;
      b.beamTimer = 4.2;
      spawnFireball(_vA.set(-8, 8, -56), 2.1, false);
      spawnFireball(_vA.set(8, 10, -56), 2.1, false);
      sound.crossfadeBgm?.(0.8);
    },
    onBossArm: () => {
      const b = getActiveBoss();
      b.root.scale.setScalar(1);
      state.invulnTimer = 1.2;
      state.trauma = 0;
      pushBossIntroComms(state.level);
    },
    onVictoryCue: () => {
      sound.playStinger?.('victory');
    },
    onVictorySwap: () => {
      performVictoryAdvance();
    },
    onDeathEnd: () => {
      endMission(false, true);
    },
  });

  function enterPhase2Boss(levelOverride) {
    director.cancel();
    sanitizeCombatState();
    state.cinematicCam = 'CHASE';
    state.timeScale = 1;
    state.bossRevealT = 1;
    state.warpLinesBoost = 0;
    if (levelOverride === 1 || levelOverride === 2 || levelOverride === 3) {
      applyBiomeTargets(levelOverride, true);
    }
    const lvl = state.level;
    spawnBossForPhase2(lvl, true);
    pushBossIntroComms(lvl);
    sound.crossfadeBgm?.(0.6);
  }

  function resolveStartOptions(options) {
    const opts = typeof options === 'object' && options !== null ? options : { jumpToBoss: Boolean(options) };
    const hash = window.location.hash;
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
      spawnLevel3Wave(0, spawnEnemy, comms, 14.0);
      state.waveCursor = 1;
      spawnRing(0, 20.0, -58, true);
      comms.pushComms(
        'FOX // LEADER',
        'Entering Guiana Amazon plateau! Skim the emerald canopy and brace for the waterfall drop!',
        '#44f59a',
        360,
        4.6
      );
      return;
    }
    if (startLvl === 2) {
      spawnLevel2Wave(0, spawnEnemy, comms);
      state.waveCursor = 1;
      spawnRing(0, 6.0, -58, true);
      comms.pushComms(
        'FOX // LEADER',
        'Entering Red Canyon river! Dodge the sandstone spires and intercept ground crawlers!',
        '#57e6ff',
        360,
        4.6
      );
      return;
    }
    spawnEnemy('xfoil', -7, 8.5, -72, 0);
    spawnEnemy('xfoil', 7, 7.0, -80, 1.5);
    spawnRing(0, 5.2, -56, true);
    comms.pushComms(
      'FOX // LEADER',
      'All wings report in! Thread the oil-rig legs and watch for X-Foils!',
      '#57e6ff',
      360,
      4.4
    );
  }

  function startMission(options = false) {
    const { startLvl, jumpToBoss } = resolveStartOptions(options);
    director.cancel();
    sound.init();
    sound.resetBgm?.();
    sound.playUiClick(880);
    state.started = true;
    state.ended = false;
    applyBiomeTargets(startLvl, true);
    state.levelTransitionTimer = 0;
    state.phase = 1;
    state.phaseTimer = 0;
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
      resetJungleCorridor(14.0);
      setFlightAltitude(14.0);
    } else {
      state.plateauY = 0;
      setFlightAltitude(0);
    }

    hideAllBosses();
    syncSceneryVisibility();
    kin.focal = 20;

    document.getElementById('start-screen').classList.remove('active');
    document.getElementById('end-screen').classList.remove('active');
    const retryBtn = document.getElementById('btn-retry-sector');
    if (retryBtn) retryBtn.style.display = 'none';
    document.getElementById('hud').classList.add('visible');

    if (jumpToBoss) enterPhase2Boss();
    else {
      spawnInitialSectorEncounter(startLvl);
      director.start('missionIntro');
    }
  }

  function retrySector() {
    const cp = state.checkpoint || { level: state.level, score: 0, weaponTier: 1, bombs: 2 };
    startMission({ startLevel: cp.level, jumpToBoss: false });
    state.score = cp.score;
    state.weaponTier = cp.weaponTier;
    state.bombs = cp.bombs;
    state.invulnTimer = 2.0;
  }

  function savePrevState() {
    kin.shipPrevPos.copy(kin.shipPos);
    kin.prevAttitudeQuat.copy(kin.currAttitudeQuat);
    kin.prevRollQuat.copy(kin.currRollQuat);
    kin.camPrevPos.copy(kin.camPos);
    kin.camPrevQuat.copy(kin.camQuat);

    const activeScenery = getActiveScenery();
    for (let i = 0; i < activeScenery.length; i++) {
      activeScenery[i].prevPos.copy(activeScenery[i].currPos);
    }
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let i = 0; i < pool.activeCount; i++) {
        const e = pool.slots[pool.activeIndices[i]];
        e.prevPos.copy(e.currPos);
        e.prevQuat.copy(e.currQuat);
      }
    }
    for (let i = 0; i < projectilePool.activeCount; i++) {
      const p = projectilePool.slots[projectilePool.activeIndices[i]];
      p.prevPos.copy(p.currPos);
    }
    for (let pi = 0; pi < ringPoolList.length; pi++) {
      const pool = ringPoolList[pi];
      for (let i = 0; i < pool.activeCount; i++) {
        const r = pool.slots[pool.activeIndices[i]];
        r.prevPos.copy(r.currPos);
      }
    }
  }

  function stepThrustAndSpeed(dt) {
    const boosting = keys.has('Space') && state.boost > 2;
    const braking = !boosting && keys.has('KeyC');
    if (boosting && !state.wasBoosting) sound.playBoost();
    if (braking && !state.wasBraking) sound.playBrake();
    state.wasBoosting = boosting;
    state.wasBraking = braking;

    let targetSpeed = 72;
    let boostOffsetZ = 0;
    let targetFocal = 20;

    if (boosting) {
      targetSpeed = 126;
      boostOffsetZ = 2.0;
      targetFocal = 16;
      state.boost = Math.max(0, state.boost - 26 * dt);
      sound.setThrust(1.0, false);
    } else if (braking) {
      targetSpeed = 34;
      boostOffsetZ = -1.2;
      targetFocal = 25;
      state.boost = Math.min(100, state.boost + 16 * dt);
      sound.setThrust(-0.4, false);
    } else {
      state.boost = Math.min(100, state.boost + 18 * dt);
      sound.setThrust(0.0, false);
    }
    state.worldSpeed = lerp(state.worldSpeed, targetSpeed, 1 - Math.exp(-7.5 * dt));
    if (state.phase === 1) state.worldScrollZ += state.worldSpeed * dt;
    sound.updateBGM(true, state.phase === 2, state.level);
    return { boostOffsetZ, targetFocal };
  }

  function stepShipRig(dt) {
    const steer = resolveSteerInput(keys, state);
    const baseFloor = state.plateauY || 0;
    const localY = kin.shipPos.y - baseFloor;
    const desiredVx = applyBorderCushion(steer.x * 26.0, kin.shipPos.x, -26, 26, 2.8);
    const desiredVy = applyBorderCushion(steer.y * 19.5, localY, 2.2, 20.5, 2.6);
    const velAlpha = 1 - Math.exp(-9.5 * dt);
    kin.shipVel.x = lerp(kin.shipVel.x, desiredVx, velAlpha);
    kin.shipVel.y = lerp(kin.shipVel.y, desiredVy, velAlpha);
    kin.shipPos.x = clamp(kin.shipPos.x + kin.shipVel.x * dt, -26, 26);
    kin.shipPos.y = clamp(kin.shipPos.y + kin.shipVel.y * dt, baseFloor + 2.2, baseFloor + 20.5);

    const aimAlpha = 1 - Math.exp(-12 * dt);
    kin.aimYaw = lerp(kin.aimYaw, clamp(-steer.x * 0.34 - kin.shipVel.x * 0.004, -0.46, 0.46), aimAlpha);
    kin.aimPitch = lerp(kin.aimPitch, clamp(steer.y * 0.3 + kin.shipVel.y * 0.004, -0.42, 0.42), aimAlpha);

    const targetPitch = clamp(steer.y * 0.24 + kin.shipVel.y * 0.006, -0.36, 0.36);
    const targetYaw = clamp(-steer.x * 0.24 - kin.shipVel.x * 0.004, -0.34, 0.34);
    const targetBank = clamp(-kin.shipVel.x * 0.024 - steer.x * 0.18, -0.72, 0.72);
    [kin.pitch, kin.pitchVel] = stepCriticallyDampedSpring(kin.pitch, kin.pitchVel, targetPitch, 10.5, dt);
    [kin.yaw, kin.yawVel] = stepCriticallyDampedSpring(kin.yaw, kin.yawVel, targetYaw, 10.5, dt);
    [kin.bank, kin.bankVel] = stepCriticallyDampedSpring(kin.bank, kin.bankVel, targetBank, 10.5, dt);
    _euler.set(kin.pitch, kin.yaw, kin.bank, 'YXZ');
    kin.currAttitudeQuat.setFromEuler(_euler);

    if (state.rollTimer > 0) {
      state.rollTimer = Math.max(0, state.rollTimer - dt);
      const progress = 1.0 - state.rollTimer / 0.42;
      kin.rollAngle = state.rollDir * easeInOutCubic(progress) * Math.PI * 2;
      arwing.hexMat.opacity = Math.sin(progress * Math.PI) * 0.65;
      if (arwing.rollRibbon) arwing.rollRibbon.visible = state.rollTimer > 0;
    } else {
      kin.rollAngle = 0;
      arwing.hexMat.opacity = 0;
      if (arwing.rollRibbon) arwing.rollRibbon.visible = false;
    }
    kin.currRollQuat.setFromAxisAngle(_zAxis, kin.rollAngle);
  }

  function stepCorridorCamera(dt, boostOffsetZ, targetFocal) {
    const baseFloor = state.plateauY || 0;
    const localY = kin.shipPos.y - baseFloor;
    const diveSlope = baseFloor > 0.2 && baseFloor < 13.8 ? Math.sin((baseFloor / 14.0) * Math.PI) : 0;
    const isOrbitBoss = state.cinematicCam === 'ORBIT_BOSS';
    const camTargetX = isOrbitBoss ? 14.0 : kin.shipPos.x * 0.56;
    const camTargetY = isOrbitBoss ? baseFloor + 11.0 : baseFloor + 8.8 + (localY - 6.5) * 0.68 + diveSlope * 1.4;
    const camTargetZ = isOrbitBoss ? -12.0 : 13.5 + boostOffsetZ;
    [kin.camPos.x, kin.camVel.x] = stepCriticallyDampedSpring(kin.camPos.x, kin.camVel.x, camTargetX, 7.0, dt);
    [kin.camPos.y, kin.camVel.y] = stepCriticallyDampedSpring(kin.camPos.y, kin.camVel.y, camTargetY, 7.0, dt);
    [kin.camPos.z, kin.camVel.z] = stepCriticallyDampedSpring(kin.camPos.z, kin.camVel.z, camTargetZ, 7.0, dt);

    const lookTargetX = isOrbitBoss ? 0.0 : kin.shipPos.x * 0.42;
    const lookTargetY = isOrbitBoss ? baseFloor + 6.5 : baseFloor + 7.4 + (localY - 6.5) * 0.55 - diveSlope * 3.2;
    const lookTargetZ = isOrbitBoss ? -58.0 : -52.0;
    [kin.lookPos.x, kin.lookVel.x] = stepCriticallyDampedSpring(
      kin.lookPos.x,
      kin.lookVel.x,
      lookTargetX,
      8.5,
      dt
    );
    [kin.lookPos.y, kin.lookVel.y] = stepCriticallyDampedSpring(
      kin.lookPos.y,
      kin.lookVel.y,
      lookTargetY,
      8.5,
      dt
    );
    [kin.lookPos.z, kin.lookVel.z] = stepCriticallyDampedSpring(
      kin.lookPos.z,
      kin.lookVel.z,
      lookTargetZ,
      8.5,
      dt
    );

    const sympRoll = clamp(kin.bank * 0.06, -0.044, 0.044);
    [kin.camRoll, kin.camRollVel] = stepCriticallyDampedSpring(kin.camRoll, kin.camRollVel, sympRoll, 6.0, dt);

    let traumaPitch = 0;
    let traumaYaw = 0;
    let traumaRoll = 0;
    if (state.trauma > 0.001) {
      state.traumaTime += dt * 7.5;
      const tSq = state.trauma * state.trauma;
      const maxRad = 0.031416;
      traumaPitch = perlin1D(state.traumaTime) * maxRad * tSq;
      traumaYaw = perlin1D(state.traumaTime + 19.3) * maxRad * tSq;
      traumaRoll = perlin1D(state.traumaTime + 47.1) * maxRad * tSq;
      state.trauma = Math.max(0, state.trauma - 1.45 * dt);
    }

    _mat4.lookAt(kin.camPos, kin.lookPos, _up);
    kin.camQuat.setFromRotationMatrix(_mat4);
    _euler.set(traumaPitch, traumaYaw, kin.camRoll + traumaRoll, 'YXZ');
    _quat.setFromEuler(_euler);
    kin.camQuat.multiply(_quat);

    [kin.focal, kin.focalVel] = stepCriticallyDampedSpring(kin.focal, kin.focalVel, targetFocal, 5.5, dt);
  }

  function findClosestScreenEnemy() {
    let best = null;
    let bestScore = 34;
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let i = 0; i < pool.activeCount; i++) {
        const e = pool.slots[pool.activeIndices[i]];
        if (e.lifeState !== LIFE_STATE.ACTIVE_IN_SCREEN) continue;
        const dXY = Math.hypot(e.currPos.x - kin.shipPos.x, e.currPos.y - kin.shipPos.y);
        if (dXY < bestScore) {
          bestScore = dXY;
          best = e;
        }
      }
    }
    return best;
  }

  function findLockTarget() {
    const best = findClosestScreenEnemy();
    const activeBoss = getActiveBoss();
    if (best || state.phase !== 2 || !activeBoss.root.visible) return best;
    if (activeBoss.subPhase === 'A') {
      const aliveGen = activeBoss.shieldGens.find((g) => g.alive);
      if (aliveGen) {
        bossGenProxy.gen = aliveGen;
        return bossGenProxy;
      }
    } else if (activeBoss.subPhase === 'B') {
      return bossCoreProxy;
    }
    return null;
  }

  function stepWeaponsAndLock(dt) {
    if (state.fireCooldown > 0) state.fireCooldown -= dt;
    if (state.fireHeld || state.autoFire) {
      state.fireHoldTime += dt;
      if (state.fireCooldown <= 0) {
        spawnPlayerLaser();
        state.fireCooldown = 0.105;
      }
    }
    if (state.rmbHeld) {
      state.rmbHoldTime += dt;
      if (state.rmbHoldTime >= 0.22 && !state.lockedTarget) {
        const best = findLockTarget();
        if (best) {
          state.lockedTarget = best;
          state.lockedTargetGen = best.genId || 0;
          sound.playLockChirp();
          haptics.lock();
        }
      }
    }
  }

  const FLYBY_KINDS = new Set(['bastion', 'butte', 'islet', 'snag', 'carbet', 'raft']);

  function handleSceneryInteraction(s) {
    if (s.kind === 'oilrig') return checkOilRigInteraction(s);
    if (s.kind === 'bridge' || s.kind === 'junglearch') return checkBridgeInteraction(s);
    if (
      FLYBY_KINDS.has(s.kind) &&
      !s.flybyDone &&
      Math.abs(s.currPos.z) < 3.0 &&
      Math.abs(s.currPos.x - kin.shipPos.x) < 22
    ) {
      s.flybyDone = true;
      sound.playDopplerFlyby(clamp((s.currPos.x - kin.shipPos.x) / 22, -0.9, 0.9), false);
    }
  }

  function stepWaterfallDrop(wf, dt) {
    wf.currPos.z += state.worldSpeed * dt;
    const visibleNow = wf.currPos.z <= 46;
    if (wf.inScreen !== visibleNow) {
      wf.inScreen = visibleNow;
      wf.mesh.visible = visibleNow;
    }
    if (!wf.diveCommsSent && wf.currPos.z > -165) {
      wf.diveCommsSent = true;
      comms.pushComms(
        'SLIPPY // TECH',
        'Giant Guiana waterfall lip dead ahead! Ride the cascade down to the lower basin!',
        '#44f59a',
        460,
        4.4
      );
    }
    const dropT = clamp((wf.currPos.z + 12) / 42, 0, 1);
    const nextPlateauY = 14.0 * (1 - easeInOutCubic(dropT));
    const deltaY = nextPlateauY - state.plateauY;
    state.plateauY = nextPlateauY;
    kin.shipPos.y += deltaY;
    kin.shipPrevPos.y += deltaY;
  }

  function wrapSceneryItem(s) {
    s.currPos.z -= CORRIDOR_SPAN;
    if (state.level === 3) {
      const wf = jungleSceneryList.waterfallRig;
      if (wf && Math.abs(s.currPos.z - wf.currPos.z) < 28 && s.kind !== 'junglebank') {
        s.currPos.z -= 30;
      }
      s.currPos.y = getWaterfallFloorY(s.currPos.z);
    }
    s.prevPos.copy(s.currPos);
    s.flybyDone = false;
  }

  function stepScenery(dt) {
    if (state.phase !== 1) return;
    const activeScenery = getActiveScenery();
    for (let i = 0; i < activeScenery.length; i++) {
      const s = activeScenery[i];
      if (s.kind === 'waterfall') {
        stepWaterfallDrop(s, dt);
        continue;
      }
      s.currPos.z += state.worldSpeed * dt;
      if (s.currPos.z > CORRIDOR_MAX_Z) wrapSceneryItem(s);
      const visibleNow = s.currPos.z > -255 && s.currPos.z < 16;
      if (s.inScreen !== visibleNow) {
        s.inScreen = visibleNow;
        s.mesh.visible = visibleNow;
      }
      if (visibleNow) handleSceneryInteraction(s);
    }
  }

  function checkBridgeInteraction(s) {
    const ud = s.mesh.userData;
    const rz = kin.shipPos.z - s.currPos.z;
    const rx = kin.shipPos.x - s.currPos.x;
    const shipRelY = kin.shipPos.y - s.currPos.y;
    if (!s.flybyDone && Math.abs(rz) < 3.0 && shipRelY < ud.deckY + 2.0) {
      s.flybyDone = true;
      sound.playDopplerFlyby(clamp(-rx / 14, -0.9, 0.9), true);
    }
    if (Math.abs(rz) >= ud.deckHalfZ + 1.2) return;
    if (shipRelY >= ud.deckY - 0.7 && shipRelY <= ud.deckY + 2.3) {
      damagePlayer(16);
    }
    if (Math.abs(Math.abs(rx) - ud.pierSpanX) < 2.2 && shipRelY < ud.deckY) {
      damagePlayer(18);
    }
  }

  function checkOilRigInteraction(s) {
    const ud = s.mesh.userData;
    const rz = kin.shipPos.z - s.currPos.z;
    const rx = kin.shipPos.x - s.currPos.x;
    if (
      !s.flybyDone &&
      rz > -3.0 &&
      rz < 3.0 &&
      Math.abs(rx) < ud.legSpanX + 1.5 &&
      kin.shipPos.y < ud.deckY + 2.0
    ) {
      s.flybyDone = true;
      sound.playDopplerFlyby(clamp((s.currPos.x - kin.shipPos.x) / 14, -0.9, 0.9), true);
    }
    if (Math.abs(rz) >= ud.legSpanZ + 1.4 || Math.abs(rx) >= ud.legSpanX + 1.4) return;
    if (kin.shipPos.y >= ud.deckY - 0.8 && kin.shipPos.y <= ud.deckY + 3.0) {
      damagePlayer(16);
    }
    const legHitX = Math.abs(Math.abs(rx) - ud.legSpanX) < 1.85;
    const legHitZ = Math.abs(Math.abs(rz) - ud.legSpanZ) < 1.85;
    if (legHitX && legHitZ && kin.shipPos.y < ud.deckY) {
      damagePlayer(18);
    }
  }

  function spawnPhase1Wave(w) {
    if (w % 3 === 0) {
      for (let i = -1; i <= 1; i++) {
        spawnEnemy('xfoil', i * 12.5, 7.5 + Math.abs(i) * 4.5, -135 - Math.abs(i) * 8, i);
      }
    } else if (w % 3 === 1) {
      spawnEnemy('skimmer', -15, 0.55, -140, 0);
      spawnEnemy('skimmer', 15, 0.55, -150, 2);
      spawnEnemy('xfoil', 0, 15.5, -138, 1);
    } else {
      spawnEnemy('frigate', w % 2 === 0 ? -11 : 11, 12.0, -150, w);
      spawnEnemy('xfoil', -18, 6.5, -138, 0);
      spawnEnemy('xfoil', 18, 15.5, -138, 3);
    }
    if (w === 2) {
      comms.pushComms(
        'PEPPY // VETERAN',
        'Do a Barrel Roll (Q/E) to deflect incoming plasma fire!',
        '#ffbe4d',
        280,
        4.0
      );
    } else if (w === 5) {
      comms.pushComms(
        'FALCO // WING',
        'Heavy Crimson Frigate ahead! Hold RMB/K for Homing Lock-On!',
        '#57e6ff',
        330,
        4.0
      );
    }
  }

  function rampMixValue(curr, target, dt) {
    if (curr === target) return curr;
    const dir = target > curr ? 1 : -1;
    return clamp(curr + dir * dt * 0.28, 0, 1);
  }

  function dispatchSectorWave(cursor) {
    if (state.level === 3) return spawnLevel3Wave(cursor, spawnEnemy, comms, getWaterfallFloorY(-142));
    if (state.level === 2) return spawnLevel2Wave(cursor, spawnEnemy, comms);
    return spawnPhase1Wave(cursor);
  }

  function stepPhase1Director(dt) {
    state.biomeMix = rampMixValue(state.biomeMix, state.targetBiomeMix, dt);
    state.jungleMix = rampMixValue(state.jungleMix || 0, state.targetJungleMix || 0, dt);
    if (state.levelTransitionTimer > 0) {
      state.levelTransitionTimer = Math.max(0, state.levelTransitionTimer - dt);
    }
    state.phaseTimer += dt;
    const t = state.phaseTimer;
    const approaching = director.isActive() && state.transition.seqId === 'bossApproach';
    if (!approaching && t > 2.2 + state.waveCursor * 4.0 && state.waveCursor < 11) {
      dispatchSectorWave(state.waveCursor++);
    }
    if (!approaching && t > 6.5 + state.ringCursor * 8.5 && state.ringCursor < 5) {
      const r = state.ringCursor++;
      const ringFloor = getWaterfallFloorY(-155);
      spawnRing(r % 2 === 0 ? -10.5 : 10.5, ringFloor + 6.5 + (r % 3) * 4.2, -155, r % 2 === 0);
    }
    if (!approaching && state.phaseTimer >= state.phase1Duration - 3.0) {
      director.start('bossApproach');
    }
  }

  function stepBossBarbettes(b, dt) {
    for (let i = 0; i < b.barbettes.length; i++) {
      const bar = b.barbettes[i];
      if (!bar.alive) continue;
      bar.group.getWorldPosition(_vA);
      _vB.copy(kin.shipPos).sub(_vA);
      bar.group.lookAt(kin.shipPos);
      bar.recoil = Math.max(0, bar.recoil - 3.5 * dt);
      bar.barrelPivot.position.z = bar.recoil * 0.55;
      bar.fireCooldown -= dt;
      if (bar.fireCooldown <= 0 && b.subPhase !== 'SINKING') {
        const baseCd = state.level >= 2 ? 1.35 : 1.85;
        bar.fireCooldown = baseCd + Math.random() * 0.9;
        bar.recoil = 1.0;
        _vA.y += 1.1;
        spawnEnemyBolt(_vA, _vB, state.level >= 2 ? 60 : 54);
      }
    }
  }

  function stepBossSink(b, dt) {
    b.sinkTimer += dt;
    b.carrierHull.position.y -= (b.isAerial ? 6.2 : 3.2) * dt;
    b.carrierHull.rotation.z = lerp(b.carrierHull.rotation.z, b.isAerial ? 1.15 : 0.31, 1 - Math.exp(-1.5 * dt));
    const expHz = b.sinkTimer > 1.5 ? 12 : 6;
    if (Math.floor(b.sinkTimer * expHz) !== Math.floor((b.sinkTimer - dt) * expHz)) {
      _vA.set((Math.random() - 0.5) * 18, 6 + Math.random() * 6, -58 + (Math.random() - 0.5) * 32);
      spawnFireball(_vA, b.sinkTimer > 1.8 ? 2.2 : 1.8, false);
    }
    if (!director.isActive() && b.sinkTimer >= 2.8) {
      performVictoryAdvance();
    }
  }

  const BOA_ATK_FLOW = {
    STALK: { next: 'WINDUP', dur: 1.05, enrageDur: 0.88 },
    WINDUP: { next: 'LUNGE', dur: 0.72, enrageDur: 0.62 },
    LUNGE: { next: 'CONSTRICT', dur: 3.4, enrageDur: 3.8 },
    CONSTRICT: { next: 'STALK', dur: 3.4, enrageDur: 2.85 },
  };

  function stepBossCorePhaseB(b, dt) {
    b.shutterL.position.x = lerp(b.shutterL.position.x, -3.4, 1 - Math.exp(-4 * dt));
    b.shutterR.position.x = lerp(b.shutterR.position.x, 3.4, 1 - Math.exp(-4 * dt));
    b.coreSphere.rotation.y += 2.2 * dt;
    b.coreFireTimer -= dt;
    if (b.coreFireTimer > 0) return;
    b.coreFireTimer = b.isAerial ? 1.2 : 1.55;
    const emitters = b.isSerpentine && b.eyeSockets ? b.eyeSockets : [b.bridgeCoreGroup];
    for (let ei = 0; ei < emitters.length; ei++) {
      emitters[ei].getWorldPosition(_vA);
      _vB.copy(kin.shipPos).sub(_vA).normalize();
      for (let ai = 0; ai < SPREAD_ANGLES.length; ai++) {
        _vC.copy(_vB).applyAxisAngle(_up, SPREAD_ANGLES[ai]);
        spawnEnemyBolt(_vA, _vC, b.isAerial ? 64 : 58, ai !== 1);
      }
    }
  }

  function setBeamVis(b, orbVis, teleVis, fireVis) {
    const orbs = b.eyeChargeOrbs || (b.beamChargeOrb ? [b.beamChargeOrb] : []);
    const teles = b.eyeTelegraphs || (b.beamTelegraphPivot ? [b.beamTelegraphPivot] : []);
    const beams = b.eyeBeams || (b.beamGroup ? [b.beamGroup] : []);
    for (let i = 0; i < orbs.length; i++) orbs[i].visible = orbVis;
    for (let i = 0; i < teles.length; i++) teles[i].visible = teleVis;
    for (let i = 0; i < beams.length; i++) beams[i].visible = fireVis;
    for (let i = 0; i < b.finTips.length; i++) b.finTips[i].visible = orbVis;
  }

  function alignBeamsToTarget(b) {
    const beams = b.eyeBeams || [b.beamGroup];
    for (let i = 0; i < beams.length; i++) {
      const orig = b.beamOrigins ? b.beamOrigins[i] : b.beamOrigin;
      b.root.worldToLocal(_vA.copy(orig));
      beams[i].position.copy(_vA);
      beams[i].lookAt(b.beamTarget);
    }
  }

  function checkBeamRayHit(b, count) {
    const hitR2 = b.isSerpentine ? 7.5 : 9.0;
    for (let i = 0; i < count; i++) {
      const orig = b.beamOrigins ? b.beamOrigins[i] : b.beamOrigin;
      _vA.copy(b.beamTarget).sub(orig).normalize();
      const proj = _vB.copy(kin.shipPos).sub(orig).dot(_vA);
      if (proj <= 0) continue;
      _vC.copy(orig).addScaledVector(_vA, proj);
      if (_vC.distanceToSquared(kin.shipPos) < hitR2) {
        damagePlayer(16);
        b.beamHitCooldown = 0.35;
        return;
      }
    }
  }

  function resetBossBeam(b) {
    if (!b.beamGroup) return;
    b.beamState = 'IDLE';
    if (b.isSerpentine) b.beamTimer = b.subPhase === 'B' ? 0.55 : 0.85;
    else b.beamTimer = b.subPhase === 'B' ? 3.6 : 4.8;
    b.beamHitCooldown = 0;
    setBeamVis(b, false, false, false);
  }

  function stepBossBeamCharge(b, dt) {
    if (b.beamTimer > 0.5) b.beamTarget.lerp(kin.shipPos, 1 - Math.exp(-4.2 * dt));
    const teles = b.eyeTelegraphs || [b.beamTelegraphPivot];
    const orbs = b.eyeChargeOrbs || [b.beamChargeOrb];
    for (let i = 0; i < teles.length; i++) {
      const orig = b.beamOrigins ? b.beamOrigins[i] : b.beamOrigin;
      b.root.worldToLocal(_vA.copy(orig));
      teles[i].position.copy(_vA);
      teles[i].lookAt(b.beamTarget);
    }
    const s = 0.55 + (1.55 - b.beamTimer) * 0.9;
    for (let i = 0; i < orbs.length; i++) orbs[i].scale.setScalar(s);
    for (let i = 0; i < b.finTips.length; i++) b.finTips[i].scale.setScalar(0.6 + s * 0.55);
    if (b.beamTimer > 0) return;
    b.beamState = 'FIRE';
    b.beamTimer = b.isSerpentine ? 1.0 : 1.05;
    setBeamVis(b, Boolean(b.isSerpentine), false, true);
    alignBeamsToTarget(b);
    sound.playBossBeamFire?.();
    state.trauma = clamp(state.trauma + 0.35, 0, 1);
  }

  function stepBossBeamFire(b, dt) {
    if (b.isSerpentine) alignBeamsToTarget(b);
    const pulse = 0.88 + Math.sin(state.phaseTimer * 44) * 0.18;
    const beams = b.eyeBeams || [b.beamGroup];
    for (let i = 0; i < beams.length; i++) beams[i].scale.set(pulse, pulse, 1);
    b.beamHitCooldown = Math.max(0, b.beamHitCooldown - dt);
    if (b.beamHitCooldown <= 0) checkBeamRayHit(b, beams.length);
    if (b.beamTimer <= 0) resetBossBeam(b);
  }

  function startBossBeamCharge(b) {
    b.beamState = 'CHARGE';
    const boaDur = b.subPhase === 'B' ? 1.15 : 1.25;
    b.beamTimer = b.isSerpentine ? boaDur : 1.55;
    b.beamTarget.copy(kin.shipPos);
    setBeamVis(b, true, true, false);
    sound.playBossBeamCharge?.();
  }

  function refreshBeamOrigins(b) {
    const sources = b.isSerpentine && b.eyeSockets ? b.eyeSockets : [b.bridgeCoreGroup];
    for (let i = 0; i < sources.length; i++) {
      const orig = b.beamOrigins ? b.beamOrigins[i] : b.beamOrigin;
      sources[i].getWorldPosition(orig);
      if (i === 0) b.beamOrigin.copy(orig);
    }
  }

  function stepBossCentralBeam(b, dt) {
    if (!b.beamGroup || b.subPhase === 'SINKING') return;
    if (b.isSerpentine && b.atkState !== 'STALK') {
      if (b.beamState !== 'IDLE') resetBossBeam(b);
      return;
    }
    b.beamTimer -= dt;
    if (b.beamState === 'IDLE') {
      if (b.beamTimer <= 0) startBossBeamCharge(b);
      return;
    }
    refreshBeamOrigins(b);
    if (b.beamState === 'CHARGE') stepBossBeamCharge(b, dt);
    else stepBossBeamFire(b, dt);
  }

  function stepBoaCombatAI(b, dt) {
    if (!b.isSerpentine || b.subPhase === 'SINKING') return;
    b.atkTimer = (b.atkTimer || 0) - dt;
    if (b.atkTimer > 0) return;
    const spec = BOA_ATK_FLOW[b.atkState] || BOA_ATK_FLOW.CONSTRICT;
    b.atkState = spec.next;
    b.atkDur = b.subPhase === 'B' ? spec.enrageDur : spec.dur;
    b.atkTimer = b.atkDur;
    b.atkCycle = (b.atkCycle || 0) + 1;
    if (b.atkState === 'WINDUP') {
      b.strikeAimX = clamp(kin.shipPos.x, -21, 21);
      b.strikeAimY = clamp(kin.shipPos.y, 4.0, 18.0);
      sound.playBossBeamCharge?.();
      if (b.atkCycle === 1) {
        comms.pushComms('PEPPY // ALERT', 'Mecha-Boa coiling for a fang lunge! Bank hard!', '#ffbe4d', 150, 2.8);
      }
    } else if (b.atkState === 'CONSTRICT' && b.atkCycle === 2) {
      comms.pushComms('SLIPPY // TECH', 'Dodge those constrictor coils sweeping the river!', '#44f59a', 150, 2.8);
    }
  }

  function checkBoaPhysicalHits(b, dt) {
    if (!b.isSerpentine || b.subPhase === 'SINKING') return;
    b.bodyHitCooldown = Math.max(0, (b.bodyHitCooldown || 0) - dt);
    if (b.bodyHitCooldown > 0) return;
    b.headGroup.getWorldPosition(_vA);
    _vA.z += 4.6;
    if (_vA.distanceToSquared(kin.shipPos) < 22.0) {
      damagePlayer(b.atkState === 'LUNGE' ? 20 : 14);
      b.bodyHitCooldown = 0.75;
      return;
    }
    for (let i = 0; i < Math.min(10, b.spineSegments.length); i++) {
      const seg = b.spineSegments[i];
      seg.group.getWorldPosition(_vA);
      if (_vA.z < -12) continue;
      const hitR = 2.2 * seg.girth + 1.3;
      if (_vA.distanceToSquared(kin.shipPos) < hitR * hitR) {
        damagePlayer(15);
        b.bodyHitCooldown = 0.75;
        return;
      }
    }
  }

  function stepBossRotors(b, dt) {
    for (let i = 0; i < b.shieldGens.length; i++) {
      const g = b.shieldGens[i];
      if (!g.alive) continue;
      g.rotor.rotation.y += 2.6 * dt;
      g.rotor.rotation.x += 1.4 * dt;
      if (b.isAerial) {
        g.dome.scale.setScalar(1.0 + 0.14 * Math.sin(state.phaseTimer * 7.5 + i * 1.4));
        g.rotor.scale.setScalar(0.95 + 0.1 * Math.cos(state.phaseTimer * 9.0 + i));
      }
    }
  }

  function stepPhase2Boss(dt) {
    const b = getActiveBoss();
    state.phaseTimer += dt;
    const revealReady = (state.bossRevealT ?? 1) >= 0.99;
    b.root.scale.setScalar(revealReady ? 1 : lerp(0.84, 1.0, easeInOutCubic(state.bossRevealT ?? 1)));
    if (b.isSerpentine && b.subPhase !== 'SINKING') {
      stepBoaCombatAI(b, dt);
      stepBoaKinematics(b, state.phaseTimer, kin.shipPos, dt);
      if (revealReady) checkBoaPhysicalHits(b, dt);
    } else if (b.isAerial && b.subPhase !== 'SINKING') {
      b.carrierHull.position.x = Math.sin(state.phaseTimer * 0.85) * 4.5;
      b.carrierHull.position.y = 9.8 + Math.cos(state.phaseTimer * 1.1) * 1.0;
      b.carrierHull.rotation.z = Math.sin(state.phaseTimer * 0.45) * 0.16;
    }
    stepBossRotors(b, dt);
    if (revealReady) {
      stepBossBarbettes(b, dt);
      stepBossCentralBeam(b, dt);
    }
    if (b.subPhase === 'B' && revealReady) stepBossCorePhaseB(b, dt);
    else if (b.subPhase === 'SINKING') stepBossSink(b, dt);
  }

  function stepFleeingEnemy(pool, e, dt) {
    e.currPos.z += Math.max(state.worldSpeed * 1.8, 120) * dt;
    e.currPos.y += 14 * dt;
    e.inScreen = e.currPos.z >= -155 && e.currPos.z <= -2;
    if (e.currPos.z > 14) pool.releaseSlotIndex(e.poolIdx);
  }

  function stepSingleEnemy(pool, e, dt) {
    e.age += dt;
    if (e.fleeing) {
      stepFleeingEnemy(pool, e, dt);
      return;
    }
    if (state.level === 3 && state.phase === 1) {
      const localFloorY = getWaterfallFloorY(e.currPos.z);
      e.floorY = localFloorY;
      if (isSurfaceEnemy(e.kind) && e.pattern !== 'caiman_stalk') {
        const tgtY = getSurfaceEnemyY(e.kind, localFloorY);
        e.currPos.y = lerp(e.currPos.y, tgtY, 1 - Math.exp(-6.5 * dt));
      }
    }
    const prevX = e.currPos.x;
    stepEnemyMotion(e, dt);
    _euler.set(e.animPitch || 0, 0, clamp(-((e.currPos.x - prevX) / dt) * 0.045, -0.75, 0.75), 'YXZ');
    e.currQuat.setFromEuler(_euler);

    const inScr = e.currPos.z >= -155 && e.currPos.z <= -2 && Math.abs(e.currPos.x) <= 30;
    e.inScreen = inScr;
    e.lifeState = inScr ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;

    e.fireTimer -= dt;
    if (e.fireTimer <= 0 && inScr && e.currPos.z < -12) {
      fireEnemyAttack(e, kin.shipPos, spawnEnemyBolt);
    }
    if (e.currPos.distanceTo(kin.shipPos) < e.radius + 1.45) {
      damagePlayer(18);
      _vA.copy(e.currPos);
      pool.releaseSlotIndex(e.poolIdx);
      spawnFireball(_vA, 1.3, false);
    } else if (e.currPos.z > 14) {
      pool.releaseSlotIndex(e.poolIdx);
    }
  }

  function stepEnemies(dt) {
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let i = pool.activeCount - 1; i >= 0; i--) {
        stepSingleEnemy(pool, pool.slots[pool.activeIndices[i]], dt);
      }
    }
  }

  function collectGRing(pool, r) {
    const isUpg = r.isUpgrade;
    pool.releaseSlotIndex(r.poolIdx);
    state.score += 500;
    state.shield = Math.min(100, state.shield + 28);
    if (!isUpg || state.weaponTier >= 3) {
      sound.playRingChime(false);
      return;
    }
    state.weaponTier++;
    sound.playRingChime(true);
    comms.pushComms(
      'SLIPPY // TECH',
      `Laser upgraded to ${state.weaponTier === 2 ? 'TWIN' : 'HYPER LASER'}!`,
      '#44f59a',
      460,
      3.0
    );
  }

  function stepRings(dt) {
    for (let pi = 0; pi < ringPoolList.length; pi++) {
      const pool = ringPoolList[pi];
      for (let i = pool.activeCount - 1; i >= 0; i--) {
        const r = pool.slots[pool.activeIndices[i]];
        r.currPos.z += state.worldSpeed * dt;
        r.mesh.rotation.z += 2.2 * dt;
        r.inScreen = r.currPos.z >= -165 && r.currPos.z <= 14;
        r.lifeState = r.inScreen ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;

        if (r.currPos.distanceTo(kin.shipPos) < 3.6) collectGRing(pool, r);
        else if (r.currPos.z > 14) pool.releaseSlotIndex(r.poolIdx);
      }
    }
  }

  function resolvePlayerHitEnemies(p) {
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let ei = pool.activeCount - 1; ei >= 0; ei--) {
        const e = pool.slots[pool.activeIndices[ei]];
        if (p.currPos.distanceTo(e.currPos) >= e.radius + 1.15) continue;
        e.hp -= p.damage;
        if (e.hp <= 0) {
          state.score += e.scoreVal;
          _vA.copy(e.currPos);
          const isFrigate = e.kind === 'frigate';
          pool.releaseSlotIndex(e.poolIdx);
          spawnFireball(_vA, isFrigate ? 2.2 : 1.2, isFrigate);
        } else {
          sound.playHit(
            e.kind === 'frigate',
            clamp((e.currPos.x - kin.shipPos.x) / 18, -0.85, 0.85),
            e.currPos.distanceTo(kin.shipPos)
          );
          spawnFireball(p.currPos, 0.45, false);
        }
        return true;
      }
    }
    return false;
  }

  function hitBossShieldGens(b, p) {
    for (let gi = 0; gi < b.shieldGens.length; gi++) {
      const gen = b.shieldGens[gi];
      if (!gen.alive) continue;
      gen.group.getWorldPosition(_vA);
      if (!b.isAerial) _vA.y += 2.0;
      if (p.currPos.distanceTo(_vA) >= 4.6) continue;
      gen.hp -= p.damage;
      sound.playHit(true, clamp((_vA.x - kin.shipPos.x) / 18, -0.85, 0.85), _vA.distanceTo(kin.shipPos));
      spawnFireball(p.currPos, 0.55, false);
      if (gen.hp <= 0) destroyShieldGen(gen);
      return true;
    }
    return false;
  }

  function hitBossBarbettes(b, p) {
    for (let bi = 0; bi < b.barbettes.length; bi++) {
      const bar = b.barbettes[bi];
      if (!bar.alive) continue;
      bar.group.getWorldPosition(_vA);
      if (p.currPos.distanceTo(_vA) >= 2.6) continue;
      bar.hp -= p.damage;
      sound.playHit(true, clamp((_vA.x - kin.shipPos.x) / 18, -0.85, 0.85), _vA.distanceTo(kin.shipPos));
      spawnFireball(p.currPos, 0.5, false);
      if (bar.hp <= 0) {
        bar.alive = false;
        bar.group.visible = false;
        state.score += 600;
        spawnFireball(_vA, 1.6, false);
      }
      return true;
    }
    return false;
  }

  function resolvePlayerHitBoss(p) {
    const b = getActiveBoss();
    if (state.phase !== 2 || !b.root.visible || b.subPhase === 'SINKING') return false;
    if (b.subPhase === 'A' && hitBossShieldGens(b, p)) return true;
    if (b.subPhase === 'B') {
      b.bridgeCoreGroup.getWorldPosition(_vA);
      if (p.currPos.distanceTo(_vA) < 4.8) {
        b.coreHp -= p.damage;
        sound.playHit(false, 0);
        spawnFireball(p.currPos, 0.7, false);
        if (b.coreHp <= 0) triggerBossVictory();
        return true;
      }
    }
    return hitBossBarbettes(b, p);
  }

  function steerHomingProjectile(p, dt) {
    if (!p.homing || !p.target || !p.target.alive || (p.target.genId || 0) !== p.targetGenId) return;
    const b = getActiveBoss();
    if (p.target.isBossGen) {
      p.target.gen.group.getWorldPosition(_vA);
      if (!b.isAerial) _vA.y += 2.0;
    } else if (p.target.isBossCore) {
      b.bridgeCoreGroup.getWorldPosition(_vA);
    } else {
      _vA.copy(p.target.currPos);
    }
    _vA.sub(p.currPos).normalize().multiplyScalar(145);
    p.vel.lerp(_vA, 1 - Math.exp(-9.5 * dt));
  }

  function stepProjectiles(dt) {
    for (let i = projectilePool.activeCount - 1; i >= 0; i--) {
      const p = projectilePool.slots[projectilePool.activeIndices[i]];
      p.life -= dt;
      if (p.life <= 0 || p.currPos.z > 16 || p.currPos.z < -200) {
        projectilePool.releaseSlotIndex(p.poolIdx);
        continue;
      }
      steerHomingProjectile(p, dt);
      p.currPos.addScaledVector(p.vel, dt);
      let consumed = false;
      if (p.fromPlayer) consumed = resolvePlayerHitEnemies(p) || resolvePlayerHitBoss(p);
      else if (p.currPos.distanceTo(kin.shipPos) < 1.85) {
        consumed = true;
        damagePlayer(p.damage);
      }
      if (consumed) projectilePool.releaseSlotIndex(p.poolIdx);
    }
  }

  function stepFireballs(dt) {
    for (let i = fireballPool.activeCount - 1; i >= 0; i--) {
      const f = fireballPool.slots[fireballPool.activeIndices[i]];
      f.age += dt;
      const u = clamp(f.age / f.life, 0, 1);
      f.coreScale = 1 + u * 2.2;
      f.coreOpacity = 1 - u;
      f.shockScale = 1 + u * 4.5;
      f.shockOpacity = (1 - u) * 0.85;
      f.puffOpacity = (1 - u) * 0.85;
      for (let pi = 0; pi < f.puffCount; pi++) {
        const pf = f.puffs[pi];
        pf.position.addScaledVector(pf.userData.vel, dt);
        pf.scale = pf.userData.baseScale * (1 + u * 1.9);
      }
      if (u >= 1) fireballPool.releaseSlotIndex(f.poolIdx);
    }
  }

  function stepPhysics(dt) {
    state.simTime += dt;
    // Damage flash must fade even when the mission just ended (otherwise the red vignette stays stuck).
    if (state.damageFlashTimer > 0) {
      state.damageFlashTimer -= dt;
      if (state.damageFlashTimer <= 0) damageVigEl.style.opacity = '0';
    }
    director.update(dt);
    if (!state.started || state.ended) return;

    const simDt = dt * (state.timeScale ?? 1);
    if (state.invulnTimer > 0) state.invulnTimer = Math.max(0, state.invulnTimer - simDt);
    if (state.rollCooldown > 0) state.rollCooldown = Math.max(0, state.rollCooldown - simDt);
    if (state.shield > 0 && state.shield <= 25) sound.playLowShieldAlert();

    const { boostOffsetZ, targetFocal } = stepThrustAndSpeed(simDt);
    stepShipRig(simDt);
    stepCorridorCamera(simDt, boostOffsetZ, targetFocal);
    stepWeaponsAndLock(simDt);
    stepScenery(simDt);

    if (state.phase === 1) stepPhase1Director(simDt);
    else stepPhase2Boss(simDt);

    stepEnemies(simDt);
    stepRings(simDt);
    stepProjectiles(simDt);
    stepFireballs(simDt);
    comms.updateComms(dt);
  }

  return {
    savePrevState,
    stepPhysics,
    startMission,
    retrySector,
    enterLevel2,
    enterLevel3,
    enterPhase2Boss,
    skipTransition: () => director.skip(),
    spawnHomingBolt,
    triggerNovaBomb,
  };
}
