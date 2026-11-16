import * as THREE from 'three';
import { clamp, lerp, easeInOutCubic, stepCriticallyDampedSpring, perlin1D } from '../core/math.js';
import { createXFoilMesh, createFrigateMesh, createHydroSkimmerMesh } from '../entities/enemies.js';
import { createGRing, CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../entities/scenery.js';

/**
 * Deterministic 60Hz gameplay simulation, combat spawners, boss sub-phases,
 * critically damped corridor kinematics, and mission lifecycle.
 */
export function createSimulation({
  state,
  kin,
  keys,
  arwing,
  boss,
  dynamicGroup,
  sceneryList,
  enemies,
  projectiles,
  rings,
  fireballs,
  textures,
  camera,
  orbitControls,
  sound,
  comms,
}) {
  const playerBoltGeo = new THREE.CylinderGeometry(0.11, 0.11, 3.2, 6);
  playerBoltGeo.rotateX(Math.PI / 2);
  const playerBoltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 2.8, 1.3) });
  const hyperBoltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.4, 3.6) });
  const homingBoltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 2.1, 0.4) });
  const enemyBoltGeo = new THREE.IcosahedronGeometry(0.36, 0);
  const enemyBoltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 0.65, 0.3) });

  function spawnFireball(pos, scale = 1.0, big = false) {
    const group = new THREE.Group();
    group.position.copy(pos);

    const core = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1.15 * scale, 1),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(3.6, 2.2, 0.65), transparent: true, opacity: 1 })
    );
    const shock = new THREE.Mesh(
      new THREE.RingGeometry(0.8 * scale, 1.35 * scale, 20),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(3.2, 1.4, 0.35),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    shock.lookAt(camera.position);

    const puffs = [];
    const puffMat = new THREE.MeshStandardMaterial({
      color: 0x3b2a24,
      emissive: new THREE.Color(1.4, 0.35, 0.05),
      roughness: 0.9,
      transparent: true,
      opacity: 0.88,
    });
    for (let i = 0; i < (big ? 7 : 4); i++) {
      const p = new THREE.Mesh(new THREE.IcosahedronGeometry((0.55 + Math.random() * 0.45) * scale, 1), puffMat.clone());
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).normalize();
      p.userData.vel = dir.multiplyScalar((5 + Math.random() * 8) * scale);
      group.add(p);
      puffs.push(p);
    }
    group.add(core, shock);
    dynamicGroup.add(group);
    fireballs.push({ group, core, shock, puffs, age: 0, life: big ? 1.15 : 0.65, scale });
    const tier = big ? (scale >= 3.2 ? 'boss' : 'medium') : 'small';
    sound.playExplosion(tier, clamp(pos.x / 18, -1, 1));
    if (big) state.trauma = clamp(state.trauma + 0.72, 0, 1);
  }

  function spawnEnemy(kind, startX, startY, startZ, patternOffset = 0) {
    let mesh, hp, radius, scoreVal;
    if (kind === 'xfoil') {
      mesh = createXFoilMesh(textures);
      hp = 24; radius = 2.4; scoreVal = 250;
    } else if (kind === 'frigate') {
      mesh = createFrigateMesh(textures);
      hp = 95; radius = 4.5; scoreVal = 800;
    } else {
      mesh = createHydroSkimmerMesh(textures);
      hp = 36; radius = 2.4; scoreVal = 350;
      startY = 0.55;
    }
    mesh.position.set(startX, startY, startZ);
    dynamicGroup.add(mesh);
    enemies.push({
      kind,
      mesh,
      prevPos: mesh.position.clone(),
      currPos: mesh.position.clone(),
      prevQuat: mesh.quaternion.clone(),
      currQuat: mesh.quaternion.clone(),
      baseX: startX,
      baseY: startY,
      hp,
      radius,
      scoreVal,
      age: 0,
      patternOffset,
      fireTimer: 1.1 + Math.random() * 1.1,
      alive: true,
    });
  }

  function spawnRing(x, y, z, isUpgrade = false) {
    const mesh = createGRing(isUpgrade);
    mesh.position.set(x, y, z);
    dynamicGroup.add(mesh);
    rings.push({
      mesh,
      prevPos: mesh.position.clone(),
      currPos: mesh.position.clone(),
      isUpgrade,
      alive: true,
    });
  }

  function spawnPlayerLaser() {
    const origin = kin.shipPos.clone();
    const fwd = new THREE.Vector3(0, 0, -1)
      .applyEuler(new THREE.Euler(kin.aimPitch, kin.aimYaw, 0, 'YXZ'))
      .normalize();

    const offsets =
      state.weaponTier === 1
        ? [new THREE.Vector3(0, -0.1, -2.5)]
        : state.weaponTier === 2
        ? [new THREE.Vector3(-1.85, -0.28, -1.6), new THREE.Vector3(1.85, -0.28, -1.6)]
        : [
            new THREE.Vector3(0, -0.1, -2.6),
            new THREE.Vector3(-2.05, -0.28, -1.6),
            new THREE.Vector3(2.05, -0.28, -1.6),
          ];

    offsets.forEach((off) => {
      const mat = state.weaponTier >= 3 ? hyperBoltMat : playerBoltMat;
      const m = new THREE.Mesh(playerBoltGeo, mat);
      m.position.copy(origin).add(off);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), fwd);
      dynamicGroup.add(m);
      projectiles.push({
        mesh: m,
        prevPos: m.position.clone(),
        currPos: m.position.clone(),
        vel: fwd.clone().multiplyScalar(155),
        fromPlayer: true,
        homing: false,
        target: null,
        damage: state.weaponTier >= 3 ? 16 : 12,
        life: 1.35,
        alive: true,
      });
    });
    sound.playLaser(state.weaponTier, clamp(kin.shipPos.x / 18, -1, 1));
  }

  function spawnHomingBolt(targetObj) {
    const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.45, 0), homingBoltMat);
    m.position.copy(kin.shipPos).add(new THREE.Vector3(0, -0.2, -2.6));
    dynamicGroup.add(m);
    projectiles.push({
      mesh: m,
      prevPos: m.position.clone(),
      currPos: m.position.clone(),
      vel: new THREE.Vector3(0, 0, -110),
      fromPlayer: true,
      homing: true,
      target: targetObj,
      damage: 48,
      life: 2.4,
      alive: true,
    });
    sound.playHomingRelease();
  }

  function spawnEnemyBolt(fromPos, dirVec, speed = 56) {
    const m = new THREE.Mesh(enemyBoltGeo, enemyBoltMat);
    m.position.copy(fromPos);
    dynamicGroup.add(m);
    projectiles.push({
      mesh: m,
      prevPos: m.position.clone(),
      currPos: m.position.clone(),
      vel: dirVec.clone().normalize().multiplyScalar(speed),
      fromPlayer: false,
      homing: false,
      target: null,
      damage: 11,
      life: 3.5,
      alive: true,
    });
  }

  function destroyShieldGen(gen) {
    if (!gen.alive) return;
    gen.alive = false;
    gen.rotor.visible = false;
    gen.dome.visible = false;
    const wp = new THREE.Vector3();
    gen.group.getWorldPosition(wp);
    spawnFireball(wp, 2.2, true);
    state.score += 1200;

    const remaining = boss.shieldGens.filter((g) => g.alive).length;
    if (remaining === 0) {
      boss.subPhase = 'B';
      boss.coreSphere.visible = true;
      comms.pushComms('SLIPPY // TECH', 'Shield generators down! The Bridge Core shutters are opening!', '#44f59a', 470, 4.5);
    } else {
      comms.pushComms('FALCO // WING', `Generator destroyed! ${remaining} shield dome${remaining > 1 ? 's' : ''} left!`, '#57e6ff', 330, 3.2);
    }
  }

  function endMission(victory) {
    state.ended = true;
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
    const wp = new THREE.Vector3();
    boss.bridgeCoreGroup.getWorldPosition(wp);
    spawnFireball(wp, 3.8, true);
    comms.pushComms('IRON COMMANDER', 'Impossible! Carrier hull breached... abandoning bridge!', '#ff4c65', 190, 4.5);
  }

  function damageBossArea(dmg) {
    if (boss.subPhase === 'A') {
      for (const gen of boss.shieldGens) {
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

  function triggerNovaBomb() {
    if (state.bombs <= 0 || !state.started || state.ended || state.simPaused) return;
    state.bombs--;
    const center = kin.shipPos.clone().add(new THREE.Vector3(0, 0, -42));
    spawnFireball(center, 4.8, true);

    for (const p of projectiles) {
      if (!p.fromPlayer && p.alive) p.alive = false;
    }
    for (const e of enemies) {
      if (e.alive && e.currPos.z > -160) {
        e.hp -= 120;
        if (e.hp <= 0) {
          e.alive = false;
          state.score += e.scoreVal;
          spawnFireball(e.currPos, 1.5, false);
        }
      }
    }
    if (state.phase === 2 && boss.root.visible) {
      damageBossArea(55);
    }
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
    sound.playDamage();
    const vig = document.getElementById('damage-vignette');
    vig.style.opacity = '1';
    setTimeout(() => (vig.style.opacity = '0'), 140);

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
    boss.shieldGens.forEach((g) => {
      g.alive = true;
      g.hp = g.maxHp;
      g.rotor.visible = true;
      g.dome.visible = true;
    });
    boss.barbettes.forEach((b) => {
      b.alive = true;
      b.hp = 75;
      b.group.visible = true;
    });
    for (const e of enemies) {
      if (e.alive) {
        e.alive = false;
        dynamicGroup.remove(e.mesh);
      }
    }
    for (const s of sceneryList) {
      if (s.currPos.z > -140 && Math.abs(s.currPos.x) < 42) {
        s.mesh.visible = false;
      }
    }
    comms.pushComms('IRON COMMANDER', 'Welcome to Iron Bastion, Cornerian! Witness our dreadnought shields!', '#ff4c65', 200, 4.8);
  }

  function startMission(jumpToBoss = false) {
    sound.init();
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
    orbitControls.enabled = false;

    kin.shipPos.set(0, 6.5, 0);
    kin.shipPrevPos.copy(kin.shipPos);
    kin.shipVel.set(0, 0, 0);

    for (const e of enemies) dynamicGroup.remove(e.mesh);
    for (const p of projectiles) dynamicGroup.remove(p.mesh);
    for (const r of rings) dynamicGroup.remove(r.mesh);
    for (const f of fireballs) dynamicGroup.remove(f.group);
    enemies.length = 0;
    projectiles.length = 0;
    rings.length = 0;
    fireballs.length = 0;

    boss.root.visible = false;
    for (const s of sceneryList) {
      s.mesh.visible = true;
      s.flybyDone = false;
    }
    state.rmbHeld = false;
    state.rmbHoldTime = 0;
    kin.camPos.set(0, 8.2, 10.8);
    kin.camPrevPos.copy(kin.camPos);
    kin.lookPos.set(0, 7.2, -52.0);
    const initLookMat = new THREE.Matrix4().lookAt(kin.camPos, kin.lookPos, new THREE.Vector3(0, 1, 0));
    kin.camQuat.setFromRotationMatrix(initLookMat);
    kin.camPrevQuat.copy(kin.camQuat);
    kin.focal = 35;

    document.getElementById('start-screen').classList.remove('active');
    document.getElementById('end-screen').classList.remove('active');
    document.getElementById('hud').classList.add('visible');

    if (jumpToBoss || window.location.hash === '#boss') {
      enterPhase2Boss();
    } else {
      spawnEnemy('xfoil', -7, 8.5, -64, 0);
      spawnEnemy('xfoil', 7, 7.0, -72, 1.5);
      spawnRing(0, 5.2, -52, true);
      comms.pushComms('FOX // LEADER', 'All wings report in! Thread the oil-rig legs and watch for X-Foils!', '#57e6ff', 360, 4.4);
    }
  }

  function savePrevState() {
    kin.shipPrevPos.copy(kin.shipPos);
    kin.prevAttitudeQuat.copy(kin.currAttitudeQuat);
    kin.prevRollQuat.copy(kin.currRollQuat);
    kin.camPrevPos.copy(kin.camPos);
    kin.camPrevQuat.copy(kin.camQuat);

    for (const s of sceneryList) s.prevPos.copy(s.currPos);
    for (const e of enemies) {
      e.prevPos.copy(e.currPos);
      e.prevQuat.copy(e.currQuat);
    }
    for (const p of projectiles) p.prevPos.copy(p.currPos);
    for (const r of rings) r.prevPos.copy(r.currPos);
  }

  function stepPhysics(dt) {
    state.simTime += dt;
    if (!state.started || state.ended) return;

    if (state.invulnTimer > 0) state.invulnTimer = Math.max(0, state.invulnTimer - dt);
    if (state.rollCooldown > 0) state.rollCooldown = Math.max(0, state.rollCooldown - dt);

    // 1. Kinetic Boost / Brake & Corridor Speed
    const boosting = keys.has('Space') && state.boost > 2;
    const braking = keys.has('KeyC');
    let targetSpeed = 48;
    let boostOffsetZ = 0;
    let targetFocal = 35;

    if (boosting) {
      targetSpeed = 84;
      boostOffsetZ = 2.0;
      targetFocal = 27;
      state.boost = Math.max(0, state.boost - 28 * dt);
      sound.setThrust(1.0, false);
    } else if (braking) {
      targetSpeed = 26;
      boostOffsetZ = -1.2;
      targetFocal = 43;
      state.boost = Math.min(100, state.boost + 14 * dt);
      sound.setThrust(-0.4, false);
    } else {
      state.boost = Math.min(100, state.boost + 16 * dt);
      sound.setThrust(0.0, false);
    }
    state.worldSpeed = lerp(state.worldSpeed, targetSpeed, 1 - Math.exp(-6.5 * dt));
    if (state.phase === 1) state.worldScrollZ += state.worldSpeed * dt;
    sound.updateBGM(true, state.phase === 2);

    // 2. Clean Input Arbitration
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

    // 3. Tier 1: shipRoot Velocity & Soft 2.5m Cubic Border Cushion
    const maxSpeedX = 24.0;
    const maxSpeedY = 17.5;
    let desiredVx = inX * maxSpeedX;
    let desiredVy = inY * maxSpeedY;

    const cushion = 2.5;
    if (kin.shipPos.x > 18 - cushion && desiredVx > 0) {
      const t = clamp((18 - kin.shipPos.x) / cushion, 0, 1);
      desiredVx *= t * t * (3 - 2 * t);
    } else if (kin.shipPos.x < -18 + cushion && desiredVx < 0) {
      const t = clamp((kin.shipPos.x - (-18)) / cushion, 0, 1);
      desiredVx *= t * t * (3 - 2 * t);
    }
    if (kin.shipPos.y > 14.5 - cushion && desiredVy > 0) {
      const t = clamp((14.5 - kin.shipPos.y) / cushion, 0, 1);
      desiredVy *= t * t * (3 - 2 * t);
    } else if (kin.shipPos.y < 2.6 + cushion && desiredVy < 0) {
      const t = clamp((kin.shipPos.y - 2.6) / cushion, 0, 1);
      desiredVy *= t * t * (3 - 2 * t);
    }

    const velAlpha = 1 - Math.exp(-9.5 * dt);
    kin.shipVel.x = lerp(kin.shipVel.x, desiredVx, velAlpha);
    kin.shipVel.y = lerp(kin.shipVel.y, desiredVy, velAlpha);
    kin.shipPos.x = clamp(kin.shipPos.x + kin.shipVel.x * dt, -18, 18);
    kin.shipPos.y = clamp(kin.shipPos.y + kin.shipVel.y * dt, 2.6, 14.5);

    const targetAimYaw = clamp(-kin.shipVel.x * 0.011, -THREE.MathUtils.degToRad(15), THREE.MathUtils.degToRad(15));
    const targetAimPitch = clamp(kin.shipVel.y * 0.012, -THREE.MathUtils.degToRad(12), THREE.MathUtils.degToRad(12));
    kin.aimYaw = lerp(kin.aimYaw, targetAimYaw, 1 - Math.exp(-10 * dt));
    kin.aimPitch = lerp(kin.aimPitch, targetAimPitch, 1 - Math.exp(-10 * dt));

    // 4. Tier 2: attitudePivot (Critically damped pitch/yaw/bank)
    const targetPitch = clamp(kin.shipVel.y * 0.016, -THREE.MathUtils.degToRad(16), THREE.MathUtils.degToRad(16));
    const targetYaw = clamp(-kin.shipVel.x * 0.010, -THREE.MathUtils.degToRad(14), THREE.MathUtils.degToRad(14));
    const targetBank = clamp(-kin.shipVel.x * 0.032, -0.68, 0.68);
    [kin.pitch, kin.pitchVel] = stepCriticallyDampedSpring(kin.pitch, kin.pitchVel, targetPitch, 10.0, dt);
    [kin.yaw, kin.yawVel] = stepCriticallyDampedSpring(kin.yaw, kin.yawVel, targetYaw, 10.0, dt);
    [kin.bank, kin.bankVel] = stepCriticallyDampedSpring(kin.bank, kin.bankVel, targetBank, 10.0, dt);
    kin.currAttitudeQuat.setFromEuler(new THREE.Euler(kin.pitch, kin.yaw, kin.bank, 'YXZ'));

    // 5. Tier 3: rollSpinPivot (Isolated 360° Barrel Roll over 0.42s)
    if (state.rollTimer > 0) {
      state.rollTimer = Math.max(0, state.rollTimer - dt);
      const progress = 1.0 - state.rollTimer / 0.42;
      kin.rollAngle = state.rollDir * easeInOutCubic(progress) * Math.PI * 2;
      arwing.hexMat.opacity = Math.sin(progress * Math.PI) * 0.65;
    } else {
      kin.rollAngle = 0;
      arwing.hexMat.opacity = 0;
    }
    kin.currRollQuat.setFromAxisAngle(new THREE.Vector3(0, 0, 1), kin.rollAngle);

    // 6. Fractional Corridor Camera Framing & Critically Damped Springs
    const camTargetX = kin.shipPos.x * 0.42;
    const camTargetY = 8.2 + (kin.shipPos.y - 6.5) * 0.56;
    const camTargetZ = 10.8 + boostOffsetZ;
    [kin.camPos.x, kin.camVel.x] = stepCriticallyDampedSpring(kin.camPos.x, kin.camVel.x, camTargetX, 7.0, dt);
    [kin.camPos.y, kin.camVel.y] = stepCriticallyDampedSpring(kin.camPos.y, kin.camVel.y, camTargetY, 7.0, dt);
    [kin.camPos.z, kin.camVel.z] = stepCriticallyDampedSpring(kin.camPos.z, kin.camVel.z, camTargetZ, 7.0, dt);

    const lookTargetX = kin.shipPos.x * 0.20;
    const lookTargetY = 7.2 + (kin.shipPos.y - 6.5) * 0.42;
    [kin.lookPos.x, kin.lookVel.x] = stepCriticallyDampedSpring(kin.lookPos.x, kin.lookVel.x, lookTargetX, 8.5, dt);
    [kin.lookPos.y, kin.lookVel.y] = stepCriticallyDampedSpring(kin.lookPos.y, kin.lookVel.y, lookTargetY, 8.5, dt);
    [kin.lookPos.z, kin.lookVel.z] = stepCriticallyDampedSpring(kin.lookPos.z, kin.lookVel.z, -52.0, 8.5, dt);

    const sympRoll = clamp(kin.bank * 0.06, -0.044, 0.044);
    [kin.camRoll, kin.camRollVel] = stepCriticallyDampedSpring(kin.camRoll, kin.camRollVel, sympRoll, 6.0, dt);

    let traumaPitch = 0, traumaYaw = 0, traumaRoll = 0;
    if (state.trauma > 0.001) {
      state.traumaTime += dt * 7.5;
      const tSq = state.trauma * state.trauma;
      const maxRad = THREE.MathUtils.degToRad(1.8);
      traumaPitch = perlin1D(state.traumaTime) * maxRad * tSq;
      traumaYaw = perlin1D(state.traumaTime + 19.3) * maxRad * tSq;
      traumaRoll = perlin1D(state.traumaTime + 47.1) * maxRad * tSq;
      state.trauma = Math.max(0, state.trauma - 1.45 * dt);
    }

    const camLookMat = new THREE.Matrix4();
    camLookMat.lookAt(kin.camPos, kin.lookPos, new THREE.Vector3(0, 1, 0));
    kin.camQuat.setFromRotationMatrix(camLookMat);
    const rollQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(traumaPitch, traumaYaw, kin.camRoll + traumaRoll, 'YXZ'));
    kin.camQuat.multiply(rollQ);

    [kin.focal, kin.focalVel] = stepCriticallyDampedSpring(kin.focal, kin.focalVel, targetFocal, 5.5, dt);

    // 7. Continuous Auto-Fire (LMB / J) & Homing Lock-On (K / Hold RMB)
    if (state.fireCooldown > 0) state.fireCooldown -= dt;
    if (state.fireHeld) {
      state.fireHoldTime += dt;
      if (state.fireCooldown <= 0) {
        spawnPlayerLaser();
        state.fireCooldown = 0.125;
      }
    }
    if (state.rmbHeld) {
      state.rmbHoldTime += dt;
      if (state.rmbHoldTime >= 0.22 && !state.lockedTarget) {
        let best = null;
        let bestScore = Infinity;
        for (const e of enemies) {
          if (!e.alive || e.currPos.z > -4 || e.currPos.z < -135) continue;
          const dXY = Math.hypot(e.currPos.x - kin.shipPos.x, e.currPos.y - kin.shipPos.y);
          if (dXY < 18 && dXY < bestScore) {
            bestScore = dXY;
            best = e;
          }
        }
        if (!best && state.phase === 2 && boss.root.visible) {
          if (boss.subPhase === 'A') {
            const g = boss.shieldGens.find((x) => x.alive);
            if (g) best = { isBossGen: true, gen: g, currPos: new THREE.Vector3(), alive: true };
          } else if (boss.subPhase === 'B') {
            best = { isBossCore: true, currPos: new THREE.Vector3(), alive: true };
          }
        }
        if (best) {
          state.lockedTarget = best;
          sound.playLockChirp();
        }
      }
    }

    // 8. Scenery Scrolling, Doppler Flyby & Rig Collision
    if (state.phase === 1) {
      for (const s of sceneryList) {
        s.currPos.z += state.worldSpeed * dt;
        if (s.currPos.z > CORRIDOR_MAX_Z) {
          s.currPos.z -= CORRIDOR_SPAN;
          s.prevPos.z = s.currPos.z;
          s.flybyDone = false;
        }
        if (s.kind === 'oilrig') {
          const ud = s.mesh.userData;
          const rz = kin.shipPos.z - s.currPos.z;
          const rx = kin.shipPos.x - s.currPos.x;
          if (!s.flybyDone && rz > -3.0 && rz < 3.0 && Math.abs(rx) < ud.legSpanX + 1.5 && kin.shipPos.y < ud.deckY + 2.0) {
            s.flybyDone = true;
            sound.playDopplerFlyby(clamp((s.currPos.x - kin.shipPos.x) / 14, -0.9, 0.9), true);
          }
          if (Math.abs(rz) < ud.legSpanZ + 1.4 && Math.abs(rx) < ud.legSpanX + 1.4) {
            if (kin.shipPos.y >= ud.deckY - 0.8 && kin.shipPos.y <= ud.deckY + 3.0) {
              damagePlayer(16);
            }
            const legHitX = Math.abs(Math.abs(rx) - ud.legSpanX) < 1.85;
            const legHitZ = Math.abs(Math.abs(rz) - ud.legSpanZ) < 1.85;
            if (legHitX && legHitZ && kin.shipPos.y < ud.deckY) {
              damagePlayer(18);
            }
          }
        } else if (s.kind === 'bastion' && !s.flybyDone && Math.abs(s.currPos.z) < 3.0 && Math.abs(s.currPos.x - kin.shipPos.x) < 22) {
          s.flybyDone = true;
          sound.playDopplerFlyby(clamp((s.currPos.x - kin.shipPos.x) / 22, -0.9, 0.9), false);
        }
      }
    }

    // 9. Phase 1 Scripted Waves -> Phase 2 Boss Transition
    if (state.phase === 1) {
      state.phaseTimer += dt;
      const t = state.phaseTimer;
      if (t > 4 + state.waveCursor * 5.2 && state.waveCursor < 8) {
        const w = state.waveCursor++;
        if (w % 3 === 0) {
          for (let i = -1; i <= 1; i++) spawnEnemy('xfoil', i * 7.5, 6.5 + Math.abs(i) * 2.2, -135 - Math.abs(i) * 8, i);
        } else if (w % 3 === 1) {
          spawnEnemy('skimmer', -8, 0.55, -140, 0);
          spawnEnemy('skimmer', 8, 0.55, -150, 2);
          spawnEnemy('xfoil', 0, 10.5, -138, 1);
        } else {
          spawnEnemy('frigate', (w % 2 === 0 ? -6 : 6), 8.5, -150, w);
          spawnEnemy('xfoil', -11, 5.5, -138, 0);
          spawnEnemy('xfoil', 11, 5.5, -138, 3);
        }
        if (w === 2) comms.pushComms('PEPPY // VETERAN', 'Do a Barrel Roll (Q/E) to deflect incoming plasma fire!', '#ffbe4d', 280, 4.0);
        if (w === 5) comms.pushComms('FALCO // WING', 'Heavy Crimson Frigate ahead! Hold RMB/K for Homing Lock-On!', '#57e6ff', 330, 4.0);
      }

      if (t > 9 + state.ringCursor * 10.5 && state.ringCursor < 4) {
        const r = state.ringCursor++;
        spawnRing((r % 2 === 0 ? -5.5 : 5.5), 5.5 + (r % 2) * 3.2, -155, r % 2 === 0);
      }

      if (state.phaseTimer >= state.phase1Duration) {
        enterPhase2Boss();
      }
    } else if (state.phase === 2) {
      boss.shieldGens.forEach((g) => {
        if (g.alive) {
          g.rotor.rotation.y += 2.6 * dt;
          g.rotor.rotation.x += 1.4 * dt;
        }
      });
      boss.barbettes.forEach((b) => {
        if (!b.alive) return;
        const wp = new THREE.Vector3();
        b.group.getWorldPosition(wp);
        const toPlayer = kin.shipPos.clone().sub(wp);
        b.group.lookAt(kin.shipPos);
        b.recoil = Math.max(0, b.recoil - 3.5 * dt);
        b.barrelPivot.position.z = b.recoil * 0.55;
        b.fireCooldown -= dt;
        if (b.fireCooldown <= 0 && boss.subPhase !== 'SINKING') {
          b.fireCooldown = 1.9 + Math.random() * 1.1;
          b.recoil = 1.0;
          spawnEnemyBolt(wp.add(new THREE.Vector3(0, 1.1, 0)), toPlayer, 48);
        }
      });

      if (boss.subPhase === 'B') {
        boss.shutterL.position.x = lerp(boss.shutterL.position.x, -3.4, 1 - Math.exp(-4 * dt));
        boss.shutterR.position.x = lerp(boss.shutterR.position.x, 3.4, 1 - Math.exp(-4 * dt));
        boss.coreSphere.rotation.y += 2.2 * dt;
        boss.coreFireTimer -= dt;
        if (boss.coreFireTimer <= 0) {
          boss.coreFireTimer = 1.65;
          const wp = new THREE.Vector3();
          boss.bridgeCoreGroup.getWorldPosition(wp);
          const dir = kin.shipPos.clone().sub(wp).normalize();
          [-0.14, 0, 0.14].forEach((ang) => {
            const spread = dir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), ang);
            spawnEnemyBolt(wp, spread, 54);
          });
        }
      } else if (boss.subPhase === 'SINKING') {
        boss.sinkTimer += dt;
        boss.carrierHull.position.y -= 3.2 * dt;
        boss.carrierHull.rotation.z = lerp(boss.carrierHull.rotation.z, 0.31, 1 - Math.exp(-1.5 * dt));
        if (Math.floor(boss.sinkTimer * 6) !== Math.floor((boss.sinkTimer - dt) * 6)) {
          const rx = (Math.random() - 0.5) * 18;
          const rz = -58 + (Math.random() - 0.5) * 32;
          spawnFireball(new THREE.Vector3(rx, 6 + Math.random() * 6, rz), 1.8, false);
        }
        if (boss.sinkTimer >= 2.8) endMission(true);
      }
    }

    // 10. Enemies
    for (let i = enemies.length - 1; i >= 0; i--) {
      const e = enemies[i];
      if (!e.alive) {
        dynamicGroup.remove(e.mesh);
        enemies.splice(i, 1);
        continue;
      }
      e.age += dt;
      const speedZ = e.kind === 'frigate' ? 24 : 34;
      e.currPos.z += speedZ * dt;
      const swayX = e.kind === 'frigate' ? Math.sin(e.age * 1.1 + e.patternOffset) * 4.5 : Math.sin(e.age * 2.2 + e.patternOffset) * 6.5;
      const prevX = e.currPos.x;
      e.currPos.x = clamp(e.baseX + swayX, -17, 17);
      if (e.kind !== 'skimmer') {
        e.currPos.y = clamp(e.baseY + Math.cos(e.age * 1.8 + e.patternOffset) * 2.0, 2.5, 13.5);
      }
      const vx = (e.currPos.x - prevX) / dt;
      e.currQuat.setFromEuler(new THREE.Euler(0, 0, clamp(-vx * 0.045, -0.75, 0.75), 'YXZ'));

      e.fireTimer -= dt;
      if (e.fireTimer <= 0 && e.currPos.z < -12 && e.currPos.z > -120) {
        e.fireTimer = e.kind === 'frigate' ? 1.35 : 1.9;
        const dir = kin.shipPos.clone().sub(e.currPos);
        spawnEnemyBolt(e.currPos, dir, 52);
      }

      if (e.currPos.distanceTo(kin.shipPos) < e.radius + 1.45) {
        damagePlayer(18);
        e.alive = false;
        spawnFireball(e.currPos, 1.3, false);
      } else if (e.currPos.z > 14) {
        e.alive = false;
      }
    }

    // 11. G-Rings
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i];
      if (!r.alive) {
        dynamicGroup.remove(r.mesh);
        rings.splice(i, 1);
        continue;
      }
      r.currPos.z += state.worldSpeed * dt;
      r.mesh.rotation.z += 2.2 * dt;
      if (r.currPos.distanceTo(kin.shipPos) < 3.6) {
        r.alive = false;
        state.score += 500;
        state.shield = Math.min(100, state.shield + 28);
        if (r.isUpgrade && state.weaponTier < 3) {
          state.weaponTier++;
          sound.playRingChime(true);
          comms.pushComms('SLIPPY // TECH', `Laser upgraded to ${state.weaponTier === 2 ? 'TWIN' : 'HYPER LASER'}!`, '#44f59a', 460, 3.0);
        } else {
          sound.playRingChime(false);
        }
      } else if (r.currPos.z > 14) {
        r.alive = false;
      }
    }

    // 12. Projectiles & Hit Detection
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const p = projectiles[i];
      p.life -= dt;
      if (!p.alive || p.life <= 0) {
        dynamicGroup.remove(p.mesh);
        projectiles.splice(i, 1);
        continue;
      }
      if (p.homing && p.target && p.target.alive) {
        const targetPos = new THREE.Vector3();
        if (p.target.isBossGen) p.target.gen.group.getWorldPosition(targetPos).add(new THREE.Vector3(0, 2, 0));
        else if (p.target.isBossCore) boss.bridgeCoreGroup.getWorldPosition(targetPos);
        else targetPos.copy(p.target.currPos);

        const desired = targetPos.sub(p.currPos).normalize().multiplyScalar(125);
        p.vel.lerp(desired, 1 - Math.exp(-9.0 * dt));
      }

      p.currPos.addScaledVector(p.vel, dt);

      if (p.fromPlayer) {
        for (const e of enemies) {
          if (e.alive && p.currPos.distanceTo(e.currPos) < e.radius + 1.1) {
            p.alive = false;
            e.hp -= p.damage;
            if (e.hp <= 0) {
              e.alive = false;
              state.score += e.scoreVal;
              spawnFireball(e.currPos, e.kind === 'frigate' ? 2.2 : 1.2, e.kind === 'frigate');
            } else {
              spawnFireball(p.currPos, 0.45, false);
            }
            break;
          }
        }
        if (p.alive && state.phase === 2 && boss.root.visible && boss.subPhase !== 'SINKING') {
          if (boss.subPhase === 'A') {
            for (const gen of boss.shieldGens) {
              if (!gen.alive) continue;
              const wp = new THREE.Vector3();
              gen.group.getWorldPosition(wp).add(new THREE.Vector3(0, 2.0, 0));
              if (p.currPos.distanceTo(wp) < 3.4) {
                p.alive = false;
                gen.hp -= p.damage;
                spawnFireball(p.currPos, 0.55, false);
                if (gen.hp <= 0) destroyShieldGen(gen);
                break;
              }
            }
          } else if (boss.subPhase === 'B') {
            const wp = new THREE.Vector3();
            boss.bridgeCoreGroup.getWorldPosition(wp);
            if (p.currPos.distanceTo(wp) < 4.0) {
              p.alive = false;
              boss.coreHp -= p.damage;
              spawnFireball(p.currPos, 0.7, false);
              if (boss.coreHp <= 0) triggerBossVictory();
            }
          }
          if (p.alive) {
            for (const b of boss.barbettes) {
              if (!b.alive) continue;
              const wp = new THREE.Vector3();
              b.group.getWorldPosition(wp);
              if (p.currPos.distanceTo(wp) < 2.6) {
                p.alive = false;
                b.hp -= p.damage;
                spawnFireball(p.currPos, 0.5, false);
                if (b.hp <= 0) {
                  b.alive = false;
                  b.group.visible = false;
                  state.score += 600;
                  spawnFireball(wp, 1.6, false);
                }
                break;
              }
            }
          }
        }
      } else {
        if (p.currPos.distanceTo(kin.shipPos) < 1.85) {
          p.alive = false;
          damagePlayer(p.damage);
        }
      }
    }

    // 13. Fireballs
    for (let i = fireballs.length - 1; i >= 0; i--) {
      const f = fireballs[i];
      f.age += dt;
      const u = clamp(f.age / f.life, 0, 1);
      f.core.scale.setScalar(1 + u * 2.2);
      f.core.material.opacity = 1 - u;
      f.shock.scale.setScalar(1 + u * 4.5);
      f.shock.material.opacity = (1 - u) * 0.85;
      f.puffs.forEach((pf) => {
        pf.position.addScaledVector(pf.userData.vel, dt);
        pf.scale.setScalar(1 + u * 1.9);
        pf.material.opacity = (1 - u) * 0.85;
      });
      if (u >= 1) {
        dynamicGroup.remove(f.group);
        fireballs.splice(i, 1);
      }
    }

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
