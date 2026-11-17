import * as THREE from 'three';
import { clamp, lerp, easeInOutCubic, stepCriticallyDampedSpring, perlin1D } from '../core/math.js';
import { LIFE_STATE } from '../core/arena.js';
import { CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../entities/scenery.js';
import { resolveSteerInput } from '../input/steer.js';
import { NOOP_HAPTICS } from '../input/haptics.js';
import { fireEnemyAttack, getEnemyMaxHp, getEnemyStartY, spawnLevel2Wave, stepEnemyMotion } from './patterns.js';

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
  arenas,
  sceneryList,
  canyonSceneryList = [],
  camera,
  sound,
  comms,
  orbitControls,
  haptics = NOOP_HAPTICS,
}) {
  const { projectilePool, fireballPool, boltVariants } = arenas;
  const enemyPoolList = arenas.enemyPoolList;
  const ringPoolList = arenas.ringPoolList;
  const getActiveBoss = () => (state.level === 2 && canyonBoss ? canyonBoss : boss);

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
    f.coreMat.opacity = 1;
    f.shockMat.opacity = 0.9;
    f.puffMat.opacity = 0.85;
    f.core.scale.setScalar(1);
    f.shock.scale.setScalar(1);
    f.shock.lookAt(camera.position);

    for (let i = 0; i < 7; i++) {
      const p = f.puffs[i];
      if (i < f.puffCount) {
        p.visible = true;
        p.position.set(0, 0, 0);
        p.scale.setScalar(p.userData.baseScale);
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
    const y = getEnemyStartY(kind, startY);
    e.currPos.set(startX, y, startZ);
    e.prevPos.copy(e.currPos);
    e.currQuat.identity();
    e.prevQuat.identity();
    e.mesh.position.copy(e.currPos);
    e.mesh.quaternion.identity();
    e.mesh.visible = true;
    e.baseX = startX;
    e.baseY = y;
    e.hp = getEnemyMaxHp(kind);
    e.age = 0;
    e.patternOffset = patternOffset;
    e.pattern = pattern;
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
      comms.pushComms(
        'SLIPPY // TECH',
        b.isAerial
          ? 'All 4 thruster pods down! Goliath central core jaws are opening!'
          : 'Shield generators down! The Bridge Core shutters are opening!',
        '#44f59a',
        470,
        4.5
      );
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

  function endMission(victory) {
    state.ended = true;
    sound.silenceEngine?.();
    sound.playFanfare(victory);
    document.getElementById('end-eyebrow').textContent = victory ? 'MISSION ACCOMPLISHED' : 'ARWING CRITICAL';
    const winTitle = state.level === 2 ? 'RED CANYON LIBERATED' : 'IRON BASTION SUNK';
    document.getElementById('end-title').textContent = victory ? winTitle : 'MISSION FAILED';
    const winSummary =
      state.level === 2
        ? `Both sectors cleared! Arizona Canyon secured. Final Score: ${String(state.score).padStart(6, '0')}`
        : `Carrier destroyed! Sector 01 secured. Final Score: ${String(state.score).padStart(6, '0')}`;
    document.getElementById('end-summary').textContent = victory
      ? winSummary
      : `G-Diffuser offline in Sector 0${state.level}. Score: ${String(state.score).padStart(6, '0')}`;
    document.getElementById('end-screen').classList.add('active');
  }

  function triggerBossVictory() {
    const b = getActiveBoss();
    if (b.subPhase === 'SINKING') return;
    b.subPhase = 'SINKING';
    resetBossBeam(b);
    b.coreHp = 0;
    state.score += 5000;
    b.bridgeCoreGroup.getWorldPosition(_vA);
    spawnFireball(_vA, 3.8, true);
    comms.pushComms(
      b.isAerial ? 'CANYON COMMANDER' : 'IRON COMMANDER',
      b.isAerial
        ? 'No! Goliath core critical... crashing into the canyon!'
        : 'Impossible! Carrier hull breached... abandoning bridge!',
      '#ff4c65',
      190,
      4.5
    );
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

    if (state.shield <= 0) endMission(false);
  }

  function getActiveScenery() {
    return state.level === 2 && canyonSceneryList.length > 0 ? canyonSceneryList : sceneryList;
  }

  function syncSceneryVisibility() {
    const active = getActiveScenery();
    const inactive = active === canyonSceneryList ? sceneryList : canyonSceneryList;
    for (let i = 0; i < inactive.length; i++) {
      inactive[i].inScreen = false;
      inactive[i].mesh.visible = false;
    }
    for (let i = 0; i < active.length; i++) {
      const s = active[i];
      s.inScreen = s.currPos.z > -255 && s.currPos.z < 16;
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
  }

  function enterLevel2() {
    state.level = 2;
    state.phase = 1;
    state.phaseTimer = 0;
    state.waveCursor = 0;
    state.ringCursor = 0;
    state.targetBiomeMix = 1;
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

  function resetBossSubparts(b, isLvl2) {
    const genHp = isLvl2 ? 120 : 100;
    for (let i = 0; i < b.shieldGens.length; i++) {
      const g = b.shieldGens[i];
      g.maxHp = genHp;
      g.alive = true;
      g.hp = genHp;
      g.rotor.visible = true;
      g.dome.visible = true;
    }
    const barbHp = isLvl2 ? 90 : 75;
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
      if (inArena || outOfBounds) {
        s.mesh.visible = false;
        s.inScreen = false;
      }
    }
  }

  function enterPhase2Boss(levelOverride) {
    if (levelOverride === 1 || levelOverride === 2) {
      state.level = levelOverride;
      state.targetBiomeMix = levelOverride === 2 ? 1 : 0;
      state.biomeMix = state.targetBiomeMix;
      syncSceneryVisibility();
    }
    const isLvl2 = state.level === 2;
    const b = getActiveBoss();
    hideAllBosses();
    state.phase = 2;
    state.phaseTimer = 0;
    b.root.visible = true;
    b.subPhase = 'A';
    b.coreMaxHp = isLvl2 ? 280 : 220;
    b.coreHp = b.coreMaxHp;
    b.coreSphere.visible = false;
    b.shutterL.position.x = -1.2;
    b.shutterR.position.x = 1.2;
    b.sinkTimer = 0;
    resetBossBeam(b);
    b.carrierHull.position.set(0, b.isAerial ? 9.8 : 0, 0);
    b.carrierHull.rotation.set(0, 0, 0);
    resetBossSubparts(b, isLvl2);
    releaseAllEnemies();
    cullBossArenaScenery(getActiveScenery());
    comms.pushComms(
      isLvl2 ? 'CANYON COMMANDER' : 'IRON COMMANDER',
      isLvl2
        ? 'You made it through Red Canyon! Face the Goliath Crusher!'
        : 'Welcome to Iron Bastion, Cornerian! Witness our dreadnought shields!',
      '#ff4c65',
      200,
      4.8
    );
  }

  function startMission(options = false) {
    const opts = typeof options === 'object' && options !== null ? options : { jumpToBoss: Boolean(options) };
    const hash = window.location.hash;
    const startLvl = opts.startLevel || (hash === '#level2' || hash === '#canyon' || hash === '#boss2' ? 2 : 1);
    const jumpToBoss = Boolean(opts.jumpToBoss || hash === '#boss' || hash === '#boss2');

    sound.init();
    sound.resetBgm?.();
    sound.playUiClick(880);
    state.started = true;
    state.ended = false;
    state.level = startLvl;
    state.targetBiomeMix = startLvl === 2 ? 1 : 0;
    state.biomeMix = state.targetBiomeMix;
    state.levelTransitionTimer = 0;
    state.phase = 1;
    state.phaseTimer = 0;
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
    state.damageFlashTimer = 0;
    damageVigEl.style.opacity = '0';
    orbitControls.enabled = false;

    kin.shipPos.set(0, 6.5, 0);
    kin.shipPrevPos.copy(kin.shipPos);
    kin.shipVel.set(0, 0, 0);
    arenas.releaseAll();

    hideAllBosses();
    syncSceneryVisibility();
    state.rmbHeld = false;
    state.rmbHoldTime = 0;
    state.lockedTarget = null;
    kin.camPos.set(0, 8.8, 13.5);
    kin.camPrevPos.copy(kin.camPos);
    kin.lookPos.set(0, 7.4, -52.0);
    _mat4.lookAt(kin.camPos, kin.lookPos, _up);
    kin.camQuat.setFromRotationMatrix(_mat4);
    kin.camPrevQuat.copy(kin.camQuat);
    kin.focal = 20;

    document.getElementById('start-screen').classList.remove('active');
    document.getElementById('end-screen').classList.remove('active');
    document.getElementById('hud').classList.add('visible');

    if (jumpToBoss) {
      enterPhase2Boss();
    } else if (startLvl === 2) {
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
    } else {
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
    const desiredVx = applyBorderCushion(steer.x * 26.0, kin.shipPos.x, -26, 26, 2.8);
    const desiredVy = applyBorderCushion(steer.y * 19.5, kin.shipPos.y, 2.2, 20.5, 2.6);
    const velAlpha = 1 - Math.exp(-9.5 * dt);
    kin.shipVel.x = lerp(kin.shipVel.x, desiredVx, velAlpha);
    kin.shipVel.y = lerp(kin.shipVel.y, desiredVy, velAlpha);
    kin.shipPos.x = clamp(kin.shipPos.x + kin.shipVel.x * dt, -26, 26);
    kin.shipPos.y = clamp(kin.shipPos.y + kin.shipVel.y * dt, 2.2, 20.5);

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
    const camTargetX = kin.shipPos.x * 0.56;
    const camTargetY = 8.8 + (kin.shipPos.y - 6.5) * 0.68;
    const camTargetZ = 13.5 + boostOffsetZ;
    [kin.camPos.x, kin.camVel.x] = stepCriticallyDampedSpring(kin.camPos.x, kin.camVel.x, camTargetX, 7.0, dt);
    [kin.camPos.y, kin.camVel.y] = stepCriticallyDampedSpring(kin.camPos.y, kin.camVel.y, camTargetY, 7.0, dt);
    [kin.camPos.z, kin.camVel.z] = stepCriticallyDampedSpring(kin.camPos.z, kin.camVel.z, camTargetZ, 7.0, dt);

    const lookTargetX = kin.shipPos.x * 0.42;
    const lookTargetY = 7.4 + (kin.shipPos.y - 6.5) * 0.55;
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
    [kin.lookPos.z, kin.lookVel.z] = stepCriticallyDampedSpring(kin.lookPos.z, kin.lookVel.z, -52.0, 8.5, dt);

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

  function handleSceneryInteraction(s) {
    if (s.kind === 'oilrig') return checkOilRigInteraction(s);
    if (s.kind === 'bridge') return checkBridgeInteraction(s);
    if (
      (s.kind === 'bastion' || s.kind === 'butte') &&
      !s.flybyDone &&
      Math.abs(s.currPos.z) < 3.0 &&
      Math.abs(s.currPos.x - kin.shipPos.x) < 22
    ) {
      s.flybyDone = true;
      sound.playDopplerFlyby(clamp((s.currPos.x - kin.shipPos.x) / 22, -0.9, 0.9), false);
    }
  }

  function stepScenery(dt) {
    if (state.phase !== 1) return;
    const activeScenery = getActiveScenery();
    for (let i = 0; i < activeScenery.length; i++) {
      const s = activeScenery[i];
      s.currPos.z += state.worldSpeed * dt;
      if (s.currPos.z > CORRIDOR_MAX_Z) {
        s.currPos.z -= CORRIDOR_SPAN;
        s.prevPos.z = s.currPos.z;
        s.flybyDone = false;
      }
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
    if (!s.flybyDone && Math.abs(rz) < 3.0 && kin.shipPos.y < ud.deckY + 2.0) {
      s.flybyDone = true;
      sound.playDopplerFlyby(clamp(-rx / 14, -0.9, 0.9), true);
    }
    if (Math.abs(rz) >= ud.deckHalfZ + 1.2) return;
    if (kin.shipPos.y >= ud.deckY - 0.7 && kin.shipPos.y <= ud.deckY + 2.3) {
      damagePlayer(16);
    }
    if (Math.abs(Math.abs(rx) - ud.pierSpanX) < 2.2 && kin.shipPos.y < ud.deckY) {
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

  function stepPhase1Director(dt) {
    if (state.biomeMix !== state.targetBiomeMix) {
      const dir = state.targetBiomeMix > state.biomeMix ? 1 : -1;
      state.biomeMix = clamp(state.biomeMix + dir * dt * 0.28, 0, 1);
    }
    if (state.levelTransitionTimer > 0) {
      state.levelTransitionTimer = Math.max(0, state.levelTransitionTimer - dt);
    }
    state.phaseTimer += dt;
    const t = state.phaseTimer;
    if (t > 2.2 + state.waveCursor * 4.0 && state.waveCursor < 11) {
      if (state.level === 2) spawnLevel2Wave(state.waveCursor++, spawnEnemy, comms);
      else spawnPhase1Wave(state.waveCursor++);
    }
    if (t > 6.5 + state.ringCursor * 8.5 && state.ringCursor < 5) {
      const r = state.ringCursor++;
      spawnRing(r % 2 === 0 ? -10.5 : 10.5, 6.5 + (r % 3) * 4.2, -155, r % 2 === 0);
    }
    if (state.phaseTimer >= state.phase1Duration) enterPhase2Boss();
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
        const baseCd = state.level === 2 ? 1.35 : 1.85;
        bar.fireCooldown = baseCd + Math.random() * 0.9;
        bar.recoil = 1.0;
        _vA.y += 1.1;
        spawnEnemyBolt(_vA, _vB, state.level === 2 ? 60 : 54);
      }
    }
  }

  function stepBossSink(b, dt) {
    b.sinkTimer += dt;
    b.carrierHull.position.y -= (b.isAerial ? 6.2 : 3.2) * dt;
    b.carrierHull.rotation.z = lerp(b.carrierHull.rotation.z, b.isAerial ? 1.15 : 0.31, 1 - Math.exp(-1.5 * dt));
    if (Math.floor(b.sinkTimer * 6) !== Math.floor((b.sinkTimer - dt) * 6)) {
      _vA.set((Math.random() - 0.5) * 18, 6 + Math.random() * 6, -58 + (Math.random() - 0.5) * 32);
      spawnFireball(_vA, 1.8, false);
    }
    if (b.sinkTimer >= 2.8) {
      if (state.level === 1 && canyonSceneryList.length > 0) enterLevel2();
      else endMission(true);
    }
  }

  function stepBossCorePhaseB(b, dt) {
    b.shutterL.position.x = lerp(b.shutterL.position.x, -3.4, 1 - Math.exp(-4 * dt));
    b.shutterR.position.x = lerp(b.shutterR.position.x, 3.4, 1 - Math.exp(-4 * dt));
    b.coreSphere.rotation.y += 2.2 * dt;
    b.coreFireTimer -= dt;
    if (b.coreFireTimer > 0) return;
    b.coreFireTimer = b.isAerial ? 1.2 : 1.55;
    b.bridgeCoreGroup.getWorldPosition(_vA);
    _vB.copy(kin.shipPos).sub(_vA).normalize();
    for (let ai = 0; ai < SPREAD_ANGLES.length; ai++) {
      _vC.copy(_vB).applyAxisAngle(_up, SPREAD_ANGLES[ai]);
      spawnEnemyBolt(_vA, _vC, b.isAerial ? 64 : 58, ai !== 1);
    }
  }

  function resetBossBeam(b) {
    if (!b.beamGroup) return;
    b.beamState = 'IDLE';
    b.beamTimer = b.subPhase === 'B' ? 3.6 : 4.8;
    b.beamHitCooldown = 0;
    b.beamChargeOrb.visible = false;
    b.beamTelegraphPivot.visible = false;
    b.beamGroup.visible = false;
    for (let i = 0; i < b.finTips.length; i++) b.finTips[i].visible = false;
  }

  function stepBossBeamCharge(b, dt) {
    if (b.beamTimer > 0.6) b.beamTarget.lerp(kin.shipPos, 1 - Math.exp(-3.8 * dt));
    b.beamTelegraphPivot.position.copy(_vA);
    b.beamTelegraphPivot.lookAt(b.beamTarget);
    const s = 0.55 + (1.55 - b.beamTimer) * 0.9;
    b.beamChargeOrb.scale.setScalar(s);
    for (let i = 0; i < b.finTips.length; i++) b.finTips[i].scale.setScalar(0.6 + s * 0.55);
    if (b.beamTimer > 0) return;
    b.beamState = 'FIRE';
    b.beamTimer = 1.05;
    b.beamTelegraphPivot.visible = false;
    b.beamGroup.visible = true;
    b.beamGroup.position.copy(_vA);
    b.beamGroup.lookAt(b.beamTarget);
    sound.playBossBeamFire?.();
    state.trauma = clamp(state.trauma + 0.35, 0, 1);
  }

  function stepBossBeamFire(b, dt) {
    const pulse = 0.88 + Math.sin(state.phaseTimer * 44) * 0.18;
    b.beamGroup.scale.set(pulse, pulse, 1);
    b.beamHitCooldown = Math.max(0, b.beamHitCooldown - dt);
    _vA.copy(b.beamTarget).sub(b.beamOrigin).normalize();
    const proj = _vB.copy(kin.shipPos).sub(b.beamOrigin).dot(_vA);
    if (proj > 0 && b.beamHitCooldown <= 0) {
      _vC.copy(b.beamOrigin).addScaledVector(_vA, proj);
      if (_vC.distanceToSquared(kin.shipPos) < 9.0) {
        damagePlayer(16);
        b.beamHitCooldown = 0.35;
      }
    }
    if (b.beamTimer <= 0) resetBossBeam(b);
  }

  function stepBossCentralBeam(b, dt) {
    if (!b.beamGroup || b.subPhase === 'SINKING') return;
    b.beamTimer -= dt;
    if (b.beamState === 'IDLE') {
      if (b.beamTimer > 0) return;
      b.beamState = 'CHARGE';
      b.beamTimer = 1.55;
      b.beamTarget.copy(kin.shipPos);
      b.beamChargeOrb.visible = true;
      b.beamTelegraphPivot.visible = true;
      for (let i = 0; i < b.finTips.length; i++) b.finTips[i].visible = true;
      sound.playBossBeamCharge?.();
      return;
    }
    b.bridgeCoreGroup.getWorldPosition(b.beamOrigin);
    b.root.worldToLocal(_vA.copy(b.beamOrigin));
    if (b.beamState === 'CHARGE') stepBossBeamCharge(b, dt);
    else stepBossBeamFire(b, dt);
  }

  function stepPhase2Boss(dt) {
    const b = getActiveBoss();
    state.phaseTimer += dt;
    if (b.isAerial && b.subPhase !== 'SINKING') {
      b.carrierHull.position.x = Math.sin(state.phaseTimer * 0.85) * 4.5;
      b.carrierHull.position.y = 9.8 + Math.cos(state.phaseTimer * 1.1) * 1.0;
      b.carrierHull.rotation.z = Math.sin(state.phaseTimer * 0.45) * 0.16;
    }
    for (let i = 0; i < b.shieldGens.length; i++) {
      const g = b.shieldGens[i];
      if (!g.alive) continue;
      g.rotor.rotation.y += 2.6 * dt;
      g.rotor.rotation.x += 1.4 * dt;
      if (b.isAerial) {
        const pulse = 1.0 + 0.14 * Math.sin(state.phaseTimer * 7.5 + i * 1.4);
        g.dome.scale.setScalar(pulse);
        g.rotor.scale.setScalar(0.95 + 0.1 * Math.cos(state.phaseTimer * 9.0 + i));
      }
    }
    stepBossBarbettes(b, dt);
    stepBossCentralBeam(b, dt);
    if (b.subPhase === 'B') stepBossCorePhaseB(b, dt);
    else if (b.subPhase === 'SINKING') stepBossSink(b, dt);
  }

  function stepSingleEnemy(pool, e, dt) {
    e.age += dt;
    const prevX = e.currPos.x;
    stepEnemyMotion(e, dt);
    _euler.set(0, 0, clamp(-((e.currPos.x - prevX) / dt) * 0.045, -0.75, 0.75), 'YXZ');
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
      f.core.scale.setScalar(1 + u * 2.2);
      f.coreMat.opacity = 1 - u;
      f.shock.scale.setScalar(1 + u * 4.5);
      f.shockMat.opacity = (1 - u) * 0.85;
      f.puffMat.opacity = (1 - u) * 0.85;
      for (let pi = 0; pi < f.puffCount; pi++) {
        const pf = f.puffs[pi];
        pf.position.addScaledVector(pf.userData.vel, dt);
        pf.scale.setScalar(pf.userData.baseScale * (1 + u * 1.9));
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
    if (!state.started || state.ended) return;

    if (state.invulnTimer > 0) state.invulnTimer = Math.max(0, state.invulnTimer - dt);
    if (state.rollCooldown > 0) state.rollCooldown = Math.max(0, state.rollCooldown - dt);
    if (state.shield > 0 && state.shield <= 25) sound.playLowShieldAlert();

    const { boostOffsetZ, targetFocal } = stepThrustAndSpeed(dt);
    stepShipRig(dt);
    stepCorridorCamera(dt, boostOffsetZ, targetFocal);
    stepWeaponsAndLock(dt);
    stepScenery(dt);

    if (state.phase === 1) stepPhase1Director(dt);
    else stepPhase2Boss(dt);

    stepEnemies(dt);
    stepRings(dt);
    stepProjectiles(dt);
    stepFireballs(dt);
    comms.updateComms(dt);
  }

  return {
    savePrevState,
    stepPhysics,
    startMission,
    enterLevel2,
    enterPhase2Boss,
    spawnHomingBolt,
    triggerNovaBomb,
  };
}
