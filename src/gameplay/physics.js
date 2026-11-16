import * as THREE from 'three';
import { clamp, lerp, easeInOutCubic, stepCriticallyDampedSpring, perlin1D } from '../core/math.js';
import { LIFE_STATE } from '../core/arena.js';
import { CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../entities/scenery.js';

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
  arenas,
  sceneryList,
  camera,
  sound,
  comms,
  orbitControls,
}) {
  const { projectilePool, enemyPools, fireballPool, boltVariants } = arenas;
  const enemyPoolList = arenas.enemyPoolList;
  const ringPoolList = arenas.ringPoolList;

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
    sound.playExplosion(tier, clamp(pos.x / 18, -1, 1));
    if (big) state.trauma = clamp(state.trauma + 0.72, 0, 1);
  }

  function spawnEnemy(kind, startX, startY, startZ, patternOffset = 0) {
    const e = arenas.acquireEnemy(kind);
    const y = kind === 'skimmer' ? 0.55 : startY;
    e.currPos.set(startX, y, startZ);
    e.prevPos.copy(e.currPos);
    e.currQuat.identity();
    e.prevQuat.identity();
    e.mesh.position.copy(e.currPos);
    e.mesh.quaternion.identity();
    e.mesh.visible = true;
    e.baseX = startX;
    e.baseY = y;
    e.hp = kind === 'frigate' ? 95 : kind === 'skimmer' ? 36 : 24;
    e.age = 0;
    e.patternOffset = patternOffset;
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
    if (!silent) sound.playEnemyFire(clamp((fromPos.x - kin.shipPos.x) / 18, -0.85, 0.85));
  }

  function destroyShieldGen(gen) {
    if (!gen.alive) return;
    gen.alive = false;
    gen.rotor.visible = false;
    gen.dome.visible = false;
    gen.group.getWorldPosition(_vA);
    spawnFireball(_vA, 2.2, true);
    state.score += 1200;

    let remaining = 0;
    for (let i = 0; i < boss.shieldGens.length; i++) {
      if (boss.shieldGens[i].alive) remaining++;
    }
    if (remaining === 0) {
      boss.subPhase = 'B';
      boss.coreSphere.visible = true;
      comms.pushComms(
        'SLIPPY // TECH',
        'Shield generators down! The Bridge Core shutters are opening!',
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
    sound.playFanfare(victory);
    document.getElementById('end-eyebrow').textContent = victory ? 'MISSION ACCOMPLISHED' : 'ARWING CRITICAL';
    document.getElementById('end-title').textContent = victory ? 'IRON BASTION SUNK' : 'MISSION FAILED';
    document.getElementById('end-summary').textContent = victory
      ? `Carrier destroyed! Sector 01 secured. Final Score: ${String(state.score).padStart(6, '0')}`
      : `G-Diffuser offline over the Iron Bastion corridor. Score: ${String(state.score).padStart(6, '0')}`;
    document.getElementById('end-screen').classList.add('active');
  }

  function triggerBossVictory() {
    if (boss.subPhase === 'SINKING') return;
    boss.subPhase = 'SINKING';
    boss.coreHp = 0;
    state.score += 5000;
    boss.bridgeCoreGroup.getWorldPosition(_vA);
    spawnFireball(_vA, 3.8, true);
    comms.pushComms(
      'IRON COMMANDER',
      'Impossible! Carrier hull breached... abandoning bridge!',
      '#ff4c65',
      190,
      4.5
    );
  }

  function damageBossArea(dmg) {
    if (boss.subPhase === 'A') {
      for (let i = 0; i < boss.shieldGens.length; i++) {
        const gen = boss.shieldGens[i];
        if (gen.alive) {
          gen.hp -= dmg;
          if (gen.hp <= 0) destroyShieldGen(gen);
          break;
        }
      }
    } else if (boss.subPhase === 'B') {
      boss.coreHp -= dmg;
      if (boss.coreHp <= 0) triggerBossVictory();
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
    _vC.copy(kin.shipPos).add(_vA.set(0, 0, -42));
    spawnFireball(_vC, 4.8, true);

    for (let i = projectilePool.activeCount - 1; i >= 0; i--) {
      const p = projectilePool.slots[projectilePool.activeIndices[i]];
      if (!p.fromPlayer) projectilePool.releaseSlotIndex(p.poolIdx);
    }
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      damageEnemyPoolByNova(enemyPoolList[pi]);
    }
    if (state.phase === 2 && boss.root.visible) damageBossArea(55);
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

    if (state.shield <= 0) endMission(false);
  }

  function enterPhase2Boss() {
    state.phase = 2;
    state.phaseTimer = 0;
    boss.root.visible = true;
    boss.subPhase = 'A';
    boss.coreHp = boss.coreMaxHp;
    boss.coreSphere.visible = false;
    boss.shutterL.position.x = -1.2;
    boss.shutterR.position.x = 1.2;
    boss.sinkTimer = 0;
    boss.carrierHull.position.set(0, 0, 0);
    boss.carrierHull.rotation.set(0, 0, 0);
    for (let i = 0; i < boss.shieldGens.length; i++) {
      const g = boss.shieldGens[i];
      g.alive = true;
      g.hp = g.maxHp;
      g.rotor.visible = true;
      g.dome.visible = true;
    }
    for (let i = 0; i < boss.barbettes.length; i++) {
      const b = boss.barbettes[i];
      b.alive = true;
      b.hp = 75;
      b.group.visible = true;
    }
    enemyPools.xfoil.releaseAll();
    enemyPools.skimmer.releaseAll();
    enemyPools.frigate.releaseAll();

    for (let i = 0; i < sceneryList.length; i++) {
      const s = sceneryList[i];
      if (s.currPos.z > -140 && Math.abs(s.currPos.x) < 42) {
        s.mesh.visible = false;
        s.inScreen = false;
      }
    }
    comms.pushComms(
      'IRON COMMANDER',
      'Welcome to Iron Bastion, Cornerian! Witness our dreadnought shields!',
      '#ff4c65',
      200,
      4.8
    );
  }

  function startMission(jumpToBoss = false) {
    sound.init();
    sound.playUiClick(880);
    state.started = true;
    state.ended = false;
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

    boss.root.visible = false;
    for (let i = 0; i < sceneryList.length; i++) {
      const s = sceneryList[i];
      s.inScreen = s.currPos.z > -295 && s.currPos.z < 24;
      s.mesh.visible = s.inScreen;
      s.flybyDone = false;
    }
    state.rmbHeld = false;
    state.rmbHoldTime = 0;
    state.lockedTarget = null;
    kin.camPos.set(0, 8.2, 10.8);
    kin.camPrevPos.copy(kin.camPos);
    kin.lookPos.set(0, 7.2, -52.0);
    _mat4.lookAt(kin.camPos, kin.lookPos, _up);
    kin.camQuat.setFromRotationMatrix(_mat4);
    kin.camPrevQuat.copy(kin.camQuat);
    kin.focal = 33;

    document.getElementById('start-screen').classList.remove('active');
    document.getElementById('end-screen').classList.remove('active');
    document.getElementById('hud').classList.add('visible');

    if (jumpToBoss || window.location.hash === '#boss') {
      enterPhase2Boss();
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

    for (let i = 0; i < sceneryList.length; i++) {
      sceneryList[i].prevPos.copy(sceneryList[i].currPos);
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
    let targetFocal = 33;

    if (boosting) {
      targetSpeed = 126;
      boostOffsetZ = 2.1;
      targetFocal = 24;
      state.boost = Math.max(0, state.boost - 26 * dt);
      sound.setThrust(1.0, false);
    } else if (braking) {
      targetSpeed = 34;
      boostOffsetZ = -1.2;
      targetFocal = 42;
      state.boost = Math.min(100, state.boost + 16 * dt);
      sound.setThrust(-0.4, false);
    } else {
      state.boost = Math.min(100, state.boost + 18 * dt);
      sound.setThrust(0.0, false);
    }
    state.worldSpeed = lerp(state.worldSpeed, targetSpeed, 1 - Math.exp(-7.5 * dt));
    if (state.phase === 1) state.worldScrollZ += state.worldSpeed * dt;
    sound.updateBGM(true, state.phase === 2);
    return { boostOffsetZ, targetFocal };
  }

  function stepShipRig(dt) {
    let inX = 0;
    let inY = 0;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) inX -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) inX += 1;
    if (keys.has('KeyW') || keys.has('KeyZ') || keys.has('ArrowUp')) inY += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) inY -= 1;

    if (state.mouseAim && inX === 0 && inY === 0) {
      inX = clamp(state.mouseX * 1.35, -1, 1);
      inY = clamp(state.mouseY * 1.35, -1, 1);
    }

    const desiredVx = applyBorderCushion(inX * 28.0, kin.shipPos.x, -18, 18, 2.5);
    const desiredVy = applyBorderCushion(inY * 20.0, kin.shipPos.y, 2.6, 14.5, 2.5);
    const velAlpha = 1 - Math.exp(-11.5 * dt);
    kin.shipVel.x = lerp(kin.shipVel.x, desiredVx, velAlpha);
    kin.shipVel.y = lerp(kin.shipVel.y, desiredVy, velAlpha);
    kin.shipPos.x = clamp(kin.shipPos.x + kin.shipVel.x * dt, -18, 18);
    kin.shipPos.y = clamp(kin.shipPos.y + kin.shipVel.y * dt, 2.6, 14.5);

    const aimAlpha = 1 - Math.exp(-11 * dt);
    kin.aimYaw = lerp(kin.aimYaw, clamp(-kin.shipVel.x * 0.01, -0.262, 0.262), aimAlpha);
    kin.aimPitch = lerp(kin.aimPitch, clamp(kin.shipVel.y * 0.011, -0.209, 0.209), aimAlpha);

    const targetPitch = clamp(kin.shipVel.y * 0.015, -0.279, 0.279);
    const targetYaw = clamp(-kin.shipVel.x * 0.009, -0.244, 0.244);
    const targetBank = clamp(-kin.shipVel.x * 0.029, -0.68, 0.68);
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
    } else {
      kin.rollAngle = 0;
      arwing.hexMat.opacity = 0;
    }
    kin.currRollQuat.setFromAxisAngle(_zAxis, kin.rollAngle);
  }

  function stepCorridorCamera(dt, boostOffsetZ, targetFocal) {
    const camTargetX = kin.shipPos.x * 0.42;
    const camTargetY = 8.2 + (kin.shipPos.y - 6.5) * 0.56;
    const camTargetZ = 10.8 + boostOffsetZ;
    [kin.camPos.x, kin.camVel.x] = stepCriticallyDampedSpring(kin.camPos.x, kin.camVel.x, camTargetX, 7.0, dt);
    [kin.camPos.y, kin.camVel.y] = stepCriticallyDampedSpring(kin.camPos.y, kin.camVel.y, camTargetY, 7.0, dt);
    [kin.camPos.z, kin.camVel.z] = stepCriticallyDampedSpring(kin.camPos.z, kin.camVel.z, camTargetZ, 7.0, dt);

    const lookTargetX = kin.shipPos.x * 0.2;
    const lookTargetY = 7.2 + (kin.shipPos.y - 6.5) * 0.42;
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

  function findLockTarget() {
    let best = null;
    let bestScore = Infinity;
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let i = 0; i < pool.activeCount; i++) {
        const e = pool.slots[pool.activeIndices[i]];
        if (e.lifeState !== LIFE_STATE.ACTIVE_IN_SCREEN) continue;
        const dXY = Math.hypot(e.currPos.x - kin.shipPos.x, e.currPos.y - kin.shipPos.y);
        if (dXY < 18 && dXY < bestScore) {
          bestScore = dXY;
          best = e;
        }
      }
    }
    if (best || state.phase !== 2 || !boss.root.visible) return best;
    if (boss.subPhase === 'A') {
      const aliveGen = boss.shieldGens.find((g) => g.alive);
      if (aliveGen) {
        bossGenProxy.gen = aliveGen;
        return bossGenProxy;
      }
    } else if (boss.subPhase === 'B') {
      return bossCoreProxy;
    }
    return null;
  }

  function stepWeaponsAndLock(dt) {
    if (state.fireCooldown > 0) state.fireCooldown -= dt;
    if (state.fireHeld) {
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
        }
      }
    }
  }

  function stepScenery(dt) {
    if (state.phase !== 1) return;
    for (let i = 0; i < sceneryList.length; i++) {
      const s = sceneryList[i];
      s.currPos.z += state.worldSpeed * dt;
      if (s.currPos.z > CORRIDOR_MAX_Z) {
        s.currPos.z -= CORRIDOR_SPAN;
        s.prevPos.z = s.currPos.z;
        s.flybyDone = false;
      }
      const visibleNow = s.currPos.z > -295 && s.currPos.z < 24;
      if (s.inScreen !== visibleNow) {
        s.inScreen = visibleNow;
        s.mesh.visible = visibleNow;
      }
      if (!visibleNow) continue;

      if (s.kind === 'oilrig') checkOilRigInteraction(s);
      else if (
        s.kind === 'bastion' &&
        !s.flybyDone &&
        Math.abs(s.currPos.z) < 3.0 &&
        Math.abs(s.currPos.x - kin.shipPos.x) < 22
      ) {
        s.flybyDone = true;
        sound.playDopplerFlyby(clamp((s.currPos.x - kin.shipPos.x) / 22, -0.9, 0.9), false);
      }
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
        spawnEnemy('xfoil', i * 7.5, 6.5 + Math.abs(i) * 2.2, -135 - Math.abs(i) * 8, i);
      }
    } else if (w % 3 === 1) {
      spawnEnemy('skimmer', -8, 0.55, -140, 0);
      spawnEnemy('skimmer', 8, 0.55, -150, 2);
      spawnEnemy('xfoil', 0, 10.5, -138, 1);
    } else {
      spawnEnemy('frigate', w % 2 === 0 ? -6 : 6, 8.5, -150, w);
      spawnEnemy('xfoil', -11, 5.5, -138, 0);
      spawnEnemy('xfoil', 11, 5.5, -138, 3);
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
    state.phaseTimer += dt;
    const t = state.phaseTimer;
    if (t > 2.2 + state.waveCursor * 4.0 && state.waveCursor < 11) {
      spawnPhase1Wave(state.waveCursor++);
    }
    if (t > 6.5 + state.ringCursor * 8.5 && state.ringCursor < 5) {
      const r = state.ringCursor++;
      spawnRing(r % 2 === 0 ? -5.5 : 5.5, 5.5 + (r % 2) * 3.2, -155, r % 2 === 0);
    }
    if (state.phaseTimer >= state.phase1Duration) enterPhase2Boss();
  }

  function stepBossBarbettes(dt) {
    for (let i = 0; i < boss.barbettes.length; i++) {
      const b = boss.barbettes[i];
      if (!b.alive) continue;
      b.group.getWorldPosition(_vA);
      _vB.copy(kin.shipPos).sub(_vA);
      b.group.lookAt(kin.shipPos);
      b.recoil = Math.max(0, b.recoil - 3.5 * dt);
      b.barrelPivot.position.z = b.recoil * 0.55;
      b.fireCooldown -= dt;
      if (b.fireCooldown <= 0 && boss.subPhase !== 'SINKING') {
        b.fireCooldown = 1.85 + Math.random() * 1.0;
        b.recoil = 1.0;
        _vA.y += 1.1;
        spawnEnemyBolt(_vA, _vB, 54);
      }
    }
  }

  function stepPhase2Boss(dt) {
    for (let i = 0; i < boss.shieldGens.length; i++) {
      const g = boss.shieldGens[i];
      if (!g.alive) continue;
      g.rotor.rotation.y += 2.6 * dt;
      g.rotor.rotation.x += 1.4 * dt;
    }
    stepBossBarbettes(dt);
    if (boss.subPhase === 'B') {
      boss.shutterL.position.x = lerp(boss.shutterL.position.x, -3.4, 1 - Math.exp(-4 * dt));
      boss.shutterR.position.x = lerp(boss.shutterR.position.x, 3.4, 1 - Math.exp(-4 * dt));
      boss.coreSphere.rotation.y += 2.2 * dt;
      boss.coreFireTimer -= dt;
      if (boss.coreFireTimer <= 0) {
        boss.coreFireTimer = 1.55;
        boss.bridgeCoreGroup.getWorldPosition(_vA);
        _vB.copy(kin.shipPos).sub(_vA).normalize();
        for (let ai = 0; ai < SPREAD_ANGLES.length; ai++) {
          _vC.copy(_vB).applyAxisAngle(_up, SPREAD_ANGLES[ai]);
          spawnEnemyBolt(_vA, _vC, 58, ai !== 1);
        }
      }
    } else if (boss.subPhase === 'SINKING') {
      boss.sinkTimer += dt;
      boss.carrierHull.position.y -= 3.2 * dt;
      boss.carrierHull.rotation.z = lerp(boss.carrierHull.rotation.z, 0.31, 1 - Math.exp(-1.5 * dt));
      if (Math.floor(boss.sinkTimer * 6) !== Math.floor((boss.sinkTimer - dt) * 6)) {
        _vA.set((Math.random() - 0.5) * 18, 6 + Math.random() * 6, -58 + (Math.random() - 0.5) * 32);
        spawnFireball(_vA, 1.8, false);
      }
      if (boss.sinkTimer >= 2.8) endMission(true);
    }
  }

  function stepSingleEnemy(pool, e, dt) {
    e.age += dt;
    const isFrigate = e.kind === 'frigate';
    e.currPos.z += (isFrigate ? 30 : 42) * dt;
    const prevX = e.currPos.x;
    e.currPos.x = clamp(
      e.baseX + Math.sin(e.age * (isFrigate ? 1.1 : 2.2) + e.patternOffset) * (isFrigate ? 4.5 : 6.5),
      -17,
      17
    );
    if (e.kind !== 'skimmer') {
      e.currPos.y = clamp(e.baseY + Math.cos(e.age * 1.8 + e.patternOffset) * 2.0, 2.5, 13.5);
    }
    _euler.set(0, 0, clamp(-((e.currPos.x - prevX) / dt) * 0.045, -0.75, 0.75), 'YXZ');
    e.currQuat.setFromEuler(_euler);

    const inScr = e.currPos.z >= -155 && e.currPos.z <= -2 && Math.abs(e.currPos.x) <= 22;
    e.inScreen = inScr;
    e.lifeState = inScr ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;

    e.fireTimer -= dt;
    if (e.fireTimer <= 0 && inScr && e.currPos.z < -12) {
      e.fireTimer = isFrigate ? 1.25 : 1.75;
      _vB.copy(kin.shipPos).sub(e.currPos);
      spawnEnemyBolt(e.currPos, _vB, 56);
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
          sound.playHit(e.kind === 'frigate', clamp(e.currPos.x / 18, -0.85, 0.85));
          spawnFireball(p.currPos, 0.45, false);
        }
        return true;
      }
    }
    return false;
  }

  function hitBossShieldGens(p) {
    for (let gi = 0; gi < boss.shieldGens.length; gi++) {
      const gen = boss.shieldGens[gi];
      if (!gen.alive) continue;
      gen.group.getWorldPosition(_vA);
      _vA.y += 2.0;
      if (p.currPos.distanceTo(_vA) >= 3.4) continue;
      gen.hp -= p.damage;
      sound.playHit(true, clamp(_vA.x / 18, -0.85, 0.85));
      spawnFireball(p.currPos, 0.55, false);
      if (gen.hp <= 0) destroyShieldGen(gen);
      return true;
    }
    return false;
  }

  function hitBossBarbettes(p) {
    for (let bi = 0; bi < boss.barbettes.length; bi++) {
      const b = boss.barbettes[bi];
      if (!b.alive) continue;
      b.group.getWorldPosition(_vA);
      if (p.currPos.distanceTo(_vA) >= 2.6) continue;
      b.hp -= p.damage;
      sound.playHit(true, clamp(_vA.x / 18, -0.85, 0.85));
      spawnFireball(p.currPos, 0.5, false);
      if (b.hp <= 0) {
        b.alive = false;
        b.group.visible = false;
        state.score += 600;
        spawnFireball(_vA, 1.6, false);
      }
      return true;
    }
    return false;
  }

  function resolvePlayerHitBoss(p) {
    if (state.phase !== 2 || !boss.root.visible || boss.subPhase === 'SINKING') return false;
    if (boss.subPhase === 'A' && hitBossShieldGens(p)) return true;
    if (boss.subPhase === 'B') {
      boss.bridgeCoreGroup.getWorldPosition(_vA);
      if (p.currPos.distanceTo(_vA) < 4.0) {
        boss.coreHp -= p.damage;
        sound.playHit(false, 0);
        spawnFireball(p.currPos, 0.7, false);
        if (boss.coreHp <= 0) triggerBossVictory();
        return true;
      }
    }
    return hitBossBarbettes(p);
  }

  function steerHomingProjectile(p, dt) {
    if (!p.homing || !p.target || !p.target.alive || (p.target.genId || 0) !== p.targetGenId) return;
    if (p.target.isBossGen) {
      p.target.gen.group.getWorldPosition(_vA);
      _vA.y += 2.0;
    } else if (p.target.isBossCore) {
      boss.bridgeCoreGroup.getWorldPosition(_vA);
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
    if (!state.started || state.ended) return;

    if (state.damageFlashTimer > 0) {
      state.damageFlashTimer -= dt;
      if (state.damageFlashTimer <= 0) damageVigEl.style.opacity = '0';
    }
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
    enterPhase2Boss,
    spawnHomingBolt,
    triggerNovaBomb,
  };
}
