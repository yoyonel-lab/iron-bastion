import * as THREE from 'three';
import { isCoarsePointer } from '../core/device.js';
import { clamp, lerp } from '../core/math.js';
import { nextGameplayRandom, nextVfxRandom } from '../core/rng.js';
import { LIFE_STATE } from '../core/arena.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_EVENT, getStateCaps } from '../core/gameFsm.js';
import { computeSplashProfile, isOverWater } from '../core/waterSurface.js';
import { ARWING_ANCHORS, ARWING_SCALE } from '../core/worldSpecs.js';
import { computeEnemyWingFlap, computeOobAabbExtents, forEachEnemyHitbox } from '../physics/geometry.js';
import * as PAT from './patterns.js';
import { REPAIR_PRIORITY_ORDER, SHIP_PART_SPECS, applyShipPartDamage, repairShipParts } from './shipDamage.js';
import * as ED from './enemyDamage.js';

const _vA = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _vVel = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _qShip = new THREE.Quaternion();
const _qStep = new THREE.Quaternion();
const _mat4 = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const _negZ = new THREE.Vector3(0, 0, -1);
const _mC = ARWING_ANCHORS.muzzleCenter;
const _mW = ARWING_ANCHORS.muzzleWing;
const MUZZLE_C = new THREE.Vector3(_mC[0] * ARWING_SCALE, _mC[1] * ARWING_SCALE, _mC[2] * ARWING_SCALE);
const MUZZLE_L = new THREE.Vector3(-_mW[0] * ARWING_SCALE, _mW[1] * ARWING_SCALE, _mW[2] * ARWING_SCALE);
const MUZZLE_R = new THREE.Vector3(_mW[0] * ARWING_SCALE, _mW[1] * ARWING_SCALE, _mW[2] * ARWING_SCALE);
const LASER_T1 = [MUZZLE_C];
const LASER_T2 = [[MUZZLE_C], [MUZZLE_R], [MUZZLE_L], [MUZZLE_L, MUZZLE_R]];
const LASER_T3 = [[MUZZLE_C], [MUZZLE_C, MUZZLE_R], [MUZZLE_C, MUZZLE_L], [MUZZLE_C, MUZZLE_L, MUZZLE_R]];
const laserOffsets = (tier, perf) =>
  tier === 1
    ? LASER_T1
    : (tier === 2 ? LASER_T2 : LASER_T3)[
        (perf && !perf.leftCannonOnline ? 0 : 2) | (perf && !perf.rightCannonOnline ? 0 : 1)
      ];
const isPhaseInvuln = (s) => Boolean(getStateCaps(s.fsm.current).invulnerable || s.phaseInvulnTimer > 0);
const detFrac = (seed) => {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const copyPos = (o, pos) => {
  o.currPos.copy(pos);
  o.prevPos.copy(pos);
  o.mesh.position.copy(pos);
};
const copyQuat = (o, q) => {
  o.currQuat.copy(q);
  o.prevQuat.copy(q);
  o.mesh.quaternion.copy(q);
};
const anchorWorld = (e, a, sc) =>
  _vA
    .set(a[0] * sc, a[1] * sc, a[2] * sc)
    .applyQuaternion(e.currQuat)
    .add(e.currPos);
const IMPACT_SPEC = {
  terrain: { trauma: 0.82, jolt: 0.28, haptic: SIM_EVENT.HAPTIC_IMPACT },
  enemy: { trauma: 0.76, jolt: 0.25, haptic: SIM_EVENT.HAPTIC_IMPACT },
  boss_physical: { trauma: 0.88, jolt: 0.34, haptic: SIM_EVENT.HAPTIC_IMPACT },
  boss_beam: { trauma: 0.8, jolt: 0.26, haptic: SIM_EVENT.HAPTIC_IMPACT },
  boss_bolt: { trauma: 0.68, jolt: 0.22, haptic: SIM_EVENT.HAPTIC_DAMAGE },
  projectile: { trauma: 0.58, jolt: 0.18, haptic: SIM_EVENT.HAPTIC_DAMAGE },
};
const BOSS_DEBRIS_SPECS = {
  barbette: [
    ['barbette', 1.0, [0.25, 0.42, 0.35], 9.5, 2.6, 2.8, 0],
    ['gen_core', 0.55, [-0.65, 0.36, 0.3], 10.5, 3.4, 2.4, 0],
  ],
  core: [
    ['gen_ring', 1.25, [-0.75, 0.46, 0.35], 12.0, 2.8, 2.8, 0],
    ['gen_ring', 1.15, [0.78, 0.42, 0.32], 12.0, 3.0, 2.8, 0],
    ['barbette', 1.1, [-0.28, 0.38, 0.42], 10.5, 2.4, 2.8, 0],
    ['gen_core', 1.05, [0.32, 0.5, 0.4], 11.5, 3.6, 2.4, 0],
    ['barbette', 0.95, [0.55, 0.34, 0.28], 11.0, 2.7, 2.8, 4],
  ],
  gen: [
    ['gen_ring', 1.0, [0.18, 0.48, 0.3], 10.5, 3.0, 2.8, 0],
    ['gen_core', 1.0, [-0.75, 0.38, 0.25], 11.0, 3.6, 2.4, 0],
    ['gen_core', 0.72, [0.72, 0.34, 0.35], 10.5, 3.8, 2.4, 4],
  ],
};
export function createCombatSystem(cfg) {
  const {
    state,
    kin,
    fsm,
    arenas,
    outbox,
    physicsEngine,
    getActiveBoss,
    getWaterfallFloorY,
    settings = null,
  } = cfg;
  const { projectilePool, fireballPool, debrisPool = null, debrisGeos = null, boltVariants } = arenas;
  const { enemyPoolList, ringPoolList, emitPyroSparks = null, emitPyroSmoke = null } = arenas;
  let damageVfxTimer = 0;
  let lastSplashAudioAt = -10;
  let lastBlastSplashAt = -10;
  const bossGenProxy = { isBossGen: true, gen: null, currPos: new THREE.Vector3(), alive: true, genId: 1 };
  const bossCoreProxy = { isBossCore: true, currPos: new THREE.Vector3(), alive: true, genId: 1 };
  const _fpScratch = { hx: 0.5, hz: 0.5 };
  const _fpHalf = [0, 0, 0];
  const _mFpRot = new THREE.Matrix4();
  const _bossOpts = { isBoss: true, mass: 2.8, gravity: 34.0, life: 4.4 };
  const _shearDir = [0, 0.55, 0.3];
  const pan = (x, cap = 0.85) => clamp((x - kin.shipPos.x) / 18, -cap, cap);
  const emitComms = (p, d, spk, txt, col) => outbox.emit(SIM_EVENT.COMMS_PUSH, p, d, 0, 0, spk, txt, col);
  const emitSmoke = (pos, size, growRate, life, heat, alphaMul, vy, spread, vz) =>
    emitPyroSmoke?.(
      pos,
      vz === undefined
        ? { size, growRate, life, heat, alphaMul, vy, spread }
        : { size, growRate, life, heat, alphaMul, vy, vz, spread }
    );
  const emitSparks = (pos, n, speed, upward, life, length, width, hot, jitter = 0, inheritVel = null) =>
    emitPyroSparks?.(pos, n, { speed, upward, life, length, width, jitter, hot, inheritVel });
  function measureDebrisFootprint(d, out) {
    const geo = d?.mesh?.geometry;
    const sc = d?.scale || 1;
    if (!geo) return ((out.hx = out.hz = 0.5 * sc), out);
    if (!geo.boundingBox) geo.computeBoundingBox();
    const bb = geo.boundingBox;
    const lx = ((bb.max.x - bb.min.x) * 0.5 || 0.35) * sc;
    const ly = ((bb.max.y - bb.min.y) * 0.5 || 0.35) * sc;
    const lz = ((bb.max.z - bb.min.z) * 0.5 || 0.35) * sc;
    const el = _mFpRot.makeRotationFromQuaternion(d.currQuat).elements;
    out.hx = Math.abs(el[0]) * lx + Math.abs(el[4]) * ly + Math.abs(el[8]) * lz;
    out.hz = Math.abs(el[2]) * lx + Math.abs(el[6]) * ly + Math.abs(el[10]) * lz;
    return out;
  }
  function measureEnemyFootprint(e, pos, out) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let any = false;
    forEachEnemyHitbox(
      e,
      (obb) => {
        any = true;
        computeOobAabbExtents(obb, _fpHalf);
        minX = Math.min(minX, obb.center.x - _fpHalf[0]);
        maxX = Math.max(maxX, obb.center.x + _fpHalf[0]);
        minZ = Math.min(minZ, obb.center.z - _fpHalf[2]);
        maxZ = Math.max(maxZ, obb.center.z + _fpHalf[2]);
        return false;
      },
      pos,
      e.currQuat,
      true
    );
    out.hx = any ? Math.max(0.4, (maxX - minX) * 0.5) : Math.max(0.6, e.radius || 2.0);
    out.hz = any ? Math.max(0.4, (maxZ - minZ) * 0.5) : Math.max(0.6, e.radius || 2.0);
    return out;
  }
  function splash(x, y, z, dens = 1, vy = 16, hx = 0.8, hz = 0.8, tag = '') {
    if (
      z < -170 ||
      z > 24 ||
      !isOverWater(x, z - (state.worldScrollZ || 0), state.level || 1, state.jungleMix || 0)
    )
      return;
    const prof = computeSplashProfile(Math.sqrt(Math.max(0.04, hx * hz)), vy, dens);
    outbox.emit(SIM_EVENT.VFX_WATER_SPLASH, x, y, z, prof.width, tag, '', '', prof.height, hx, hz);
    const now = state.simTime || 0;
    if (now - lastSplashAudioAt >= 0.07) {
      lastSplashAudioAt = now;
      const dist = Math.hypot(x - kin.shipPos.x, y - kin.shipPos.y, z - kin.shipPos.z);
      outbox.emit(SIM_EVENT.AUDIO_WATER_SPLASH, pan(x, 1), dist, clamp(prof.width / 2.2, 0.35, 3.6));
    }
  }
  let hitEnemies = null;
  let hitBoss = null;
  let onDestroyGen = null;
  let onBossVictory = null;
  function bindCollisionHooks(h) {
    hitEnemies = h.resolvePlayerHitEnemies;
    hitBoss = h.resolvePlayerHitBoss;
    onDestroyGen = h.destroyShieldGen;
    onBossVictory = h.triggerBossVictory;
  }
  function initFb(pos, sc, ric, noShock, life, puffs, cOp, sOp) {
    const f = fireballPool.acquire();
    f.group.position.copy(pos);
    f.group.scale.setScalar(sc);
    f.group.visible = true;
    f.isRicochet = ric;
    f.noShock = noShock;
    f.age = f.shockAge = 0;
    f.life = life;
    f.scale = sc;
    f.puffCount = puffs;
    f.coreOpacity = cOp;
    f.shockOpacity = sOp;
    f.puffOpacity = ric ? 0.9 : 0.86;
    f.coreScale = ric ? 0.85 : 1;
    f.shockScale = ric ? 0.9 : 1;
    f.shockQuat.setFromRotationMatrix(_mat4.lookAt(kin.camPos, pos, _up));
    return f;
  }
  function setPuffVel(p, hot, inheritVel, invScale, rx, ry, rz, rSpd) {
    _vDir.set(rx - 0.5, (ry - 0.35) * 0.9 + (hot ? 0.05 : 0.22), rz - 0.5);
    if (_vDir.lengthSq() < 1e-4) _vDir.set(0, 1, 0);
    _vDir.normalize().multiplyScalar(hot ? 1.8 + rSpd * 2.6 : 5.2 + rSpd * 7.8);
    if (inheritVel) _vDir.addScaledVector(inheritVel, 0.32 * invScale);
    p.userData.vel.copy(_vDir);
  }
  function initPuff(p, hot, silent, big, inheritVel, invScale, rx, ry, rz, rSpd, idx) {
    const h0 = detFrac(rx * 13.7 + ry * 29.3 + idx * 1.13);
    const h1 = detFrac(rz * 17.9 + rSpd * 31.1 + idx * 2.71);
    const h2 = detFrac(rx * 23.3 + rSpd * 19.7 + idx * 3.37);
    p.visible = true;
    p.position.set(0, 0, 0);
    p.scale = p.userData.baseScale * (hot ? 0.92 : 0.78);
    p.rot = h0 * Math.PI * 2;
    p.rotVel = (h1 - 0.5) * (big ? 1.5 : 2.1);
    p.seed = h2;
    p.heat = silent ? 0.72 : hot ? 1.28 : 0.78 + h0 * 0.25;
    p.drag = hot ? 3.4 : 2.25 + h1 * 1.1;
    p.buoyancy = silent ? 1.1 : hot ? 1.2 : 1.7 + h2 * 1.6;
    p.delay = silent || hot ? 0 : h0 * 0.06;
    p.alphaMul = hot ? 0.92 : 0.84;
    p.erosionScale = hot ? 0.85 : 0.96;
    setPuffVel(p, hot, inheritVel, invScale, rx, ry, rz, rSpd);
  }
  const drawPuff = (u, s) => (u ? nextVfxRandom(state) : detFrac(s));
  function initFireballPuffs(f, inheritVel = null, big = false, silent = false) {
    const rngBudget = big ? 7 : silent ? 2 : 4;
    const hotStart = Math.max(0, f.puffCount - (big ? 3 : 1));
    const invSc = 1 / Math.max(0.25, f.scale || 1);
    let acc = f.poolIdx * 0.37 + 0.19;
    for (let i = 0; i < f.puffs.length; i++) {
      const p = f.puffs[i];
      if (i >= f.puffCount) {
        p.visible = false;
        continue;
      }
      const u = i < rngBudget;
      const rx = drawPuff(u, acc + i * 4.1);
      const ry = drawPuff(u, acc + i * 7.3);
      const rz = drawPuff(u, acc + i * 11.7);
      const rSpd = drawPuff(u, acc + i * 15.9);
      acc += rx + ry * 0.5;
      initPuff(p, !silent && i >= hotStart, silent, big, inheritVel, invSc, rx, ry, rz, rSpd, i);
    }
  }
  function emitBlastSplash(pos, sc, big) {
    const wy = state.plateauY || 0;
    if (pos.y >= wy + 6.5 || (!big && state.simTime - lastBlastSplashAt < 0.08)) return;
    if (!isOverWater(pos.x, pos.z - (state.worldScrollZ || 0), state.level || 1, state.jungleMix || 0)) return;
    lastBlastSplashAt = state.simTime;
    const prox = clamp(1 - Math.max(0, pos.y - wy) / 6.5, 0.25, 1.0);
    const fp = clamp(sc * (big ? 2.1 : 1.4), 1.0, 5.2);
    splash(pos.x, wy, pos.z, clamp(0.85 + prox * 0.45, 0.9, 1.3), 16 + sc * 4, fp, fp, 'explosion');
  }
  function emitFbSparks(pos, sc, big, silent, inheritVel) {
    const spd = big ? 28 * Math.min(1.6, sc * 0.55) : silent ? 12 : 20;
    const n = big ? 18 : silent ? 4 : 10;
    const life = big ? 0.8 : silent ? 0.34 : 0.55;
    const len = big ? 1.05 : silent ? 0.45 : 0.72;
    emitSparks(pos, n, spd, big ? 10 : 5, life, len, big ? 0.16 : 0.11, true, sc * 0.35, inheritVel);
  }
  function spawnFireball(pos, sc = 1.0, big = false, silent = false, inheritVel = null, palette = 0) {
    const life = big ? 1.35 : silent ? 0.32 : 0.88;
    const f = initFb(pos, sc, false, silent, life, 0, silent ? 0.72 : 1, silent ? 0 : 0.92);
    f.palette = palette;
    f.puffCount = Math.min(f.puffs.length, big ? 10 : silent ? 2 : 6);
    initFireballPuffs(f, inheritVel, big, silent);
    emitFbSparks(pos, sc, big, silent, inheritVel);
    if (silent) return;
    emitBlastSplash(pos, sc, big);
    const tier = big ? (sc >= 3.2 ? 'boss' : 'medium') : 'small';
    outbox.emit(SIM_EVENT.AUDIO_EXPLOSION, pan(pos.x, 1), pos.distanceTo(kin.shipPos), 0, 0, tier);
    if (big) {
      state.trauma = clamp(state.trauma + 0.72, 0, 1);
      outbox.emit(SIM_EVENT.HAPTIC_EXPLOSION);
    }
  }
  function acquireBolt(v, pos, fromPlayer, isRicochet, homing, target, damage, life) {
    const p = projectilePool.acquire();
    p.mesh.geometry = v.geo;
    p.mesh.material = v.mat;
    copyPos(p, pos);
    p.mesh.visible = p.inScreen = true;
    p.fromPlayer = fromPlayer;
    p.isRicochet = isRicochet;
    p.homing = homing;
    p.target = target;
    p.targetGenId = target ? target.genId || 0 : 0;
    p.damage = damage;
    p.life = life;
    p.lifeState = LIFE_STATE.ACTIVE_IN_SCREEN;
    return p;
  }
  function spawnRicochet(pos) {
    const f = initFb(pos, 0.32, true, false, 0.24, 3, 0.95, 0.85);
    emitSparks(pos, 14, 26, 6, 0.38, 0.85, 0.09, false, 0.15);
    for (let i = 0; i < f.puffs.length; i++) {
      const pf = f.puffs[i];
      if (i >= f.puffCount) {
        pf.visible = false;
        continue;
      }
      pf.visible = true;
      pf.position.set(0, 0, 0);
      pf.scale = pf.userData.baseScale * 0.55;
      pf.rot = detFrac(f.poolIdx * 2.3 + i * 5.7) * Math.PI * 2;
      pf.rotVel = pf.delay = pf.buoyancy = 0;
      pf.drag = 1.6;
      pf.heat = 1.0;
      _vDir
        .set(nextVfxRandom(state) - 0.5, nextVfxRandom(state) * 0.8 + 0.1, nextVfxRandom(state) * 0.9 + 0.2)
        .normalize();
      pf.userData.vel.copy(_vDir).multiplyScalar(9 + nextVfxRandom(state) * 9);
    }
    if (!boltVariants.ricochet) return;
    const p = acquireBolt(boltVariants.ricochet, pos, false, true, false, null, 0, 0.17);
    const side = nextVfxRandom(state) < 0.5 ? -1 : 1;
    p.vel.set(
      side * (55 + nextVfxRandom(state) * 65),
      24 + nextVfxRandom(state) * 72,
      96 + nextVfxRandom(state) * 54
    );
    p.mesh.quaternion.setFromUnitVectors(_negZ, _vDir.copy(p.vel).normalize());
  }
  function spawnEnemy(kind, startX, startY, startZ, patternOffset = 0, pattern = 'weave') {
    const e = arenas.acquireEnemy(kind);
    const floorY = getWaterfallFloorY(startZ);
    const y = PAT.getEnemyStartY(kind, startY, floorY);
    copyPos(e, _vA.set(startX, y, startZ));
    copyQuat(e, _qStep.identity());
    e.mesh.visible = e.spawnIngress = true;
    e.baseX = startX;
    e.baseY = y;
    e.floorY = floorY;
    e.hp = PAT.getEnemyMaxHp(kind);
    ED.resetEnemyDamageState(e, e.hp);
    e.age = e.hitFlash = 0;
    e.patternOffset = patternOffset;
    e.pattern = pattern;
    e.fleeing = false;
    e.fireTimer = 0.85 + nextGameplayRandom(state) * 0.9;
    e.inScreen = startZ >= -155 && startZ <= -2;
    e.lifeState = e.inScreen ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;
    if (state.runStats) state.runStats.enemiesSpawned++;
  }
  function spawnRing(x, y, z, isUpgrade = false) {
    const r = arenas.acquireRing(isUpgrade);
    copyPos(r, _vA.set(x, y, z));
    r.mesh.rotation.z = r.age = 0;
    r.mesh.visible = r.spawnIngress = true;
    r.inScreen = z >= -170 && z <= 14;
    r.lifeState = r.inScreen ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;
    if (state.runStats) state.runStats.ringsSpawned++;
  }
  function spawnPlayerLaser() {
    _vDir
      .copy(_negZ)
      .applyEuler(_euler.set(kin.aimPitch, kin.aimYaw, 0, 'YXZ'))
      .normalize();
    const offsets = laserOffsets(state.weaponTier, state.shipDamage?.perf);
    const v = state.weaponTier >= 3 ? boltVariants.hyper : boltVariants.single;
    const dmg = state.weaponTier >= 3 ? 16 : 12;
    _qShip.setFromEuler(_euler.set(0, 0, kin.bank || 0, 'YXZ')).multiply(kin.currRollQuat);
    for (let i = 0; i < offsets.length; i++) {
      const p = acquireBolt(
        v,
        _vA.copy(offsets[i]).applyQuaternion(_qShip).add(kin.shipPos),
        true,
        false,
        false,
        null,
        dmg,
        1.15
      );
      p.mesh.quaternion.setFromUnitVectors(_negZ, _vDir);
      p.vel.copy(_vDir).multiplyScalar(198);
    }
    outbox.emit(SIM_EVENT.AUDIO_LASER, state.weaponTier, clamp(kin.shipPos.x / 18, -1, 1));
  }
  function spawnHomingBolt(targetObj) {
    if (!getStateCaps(state.fsm.current).canLock) return;
    const p = acquireBolt(
      boltVariants.homing,
      _vA.copy(kin.shipPos).add(_vC.set(0, -0.2, -2.6)),
      true,
      false,
      true,
      targetObj,
      48,
      2.2
    );
    p.mesh.quaternion.identity();
    p.vel.set(0, 0, -135);
    outbox.emit(SIM_EVENT.AUDIO_HOMING);
  }
  function releaseHomingLock() {
    const tgt = state.lockedTarget;
    if (getStateCaps(state.fsm.current).canLock && tgt?.alive && (tgt.genId || 0) === state.lockedTargetGen)
      spawnHomingBolt(tgt);
    state.rmbHeld = false;
    state.rmbHoldTime = state.lockedTargetGen = 0;
    state.lockedTarget = null;
  }
  function spawnEnemyBolt(fromPos, dirVec, speed = 58, silent = false) {
    const p = acquireBolt(boltVariants.enemy, fromPos, false, false, false, null, 11, 3.2);
    p.mesh.quaternion.identity();
    p.vel.copy(dirVec).normalize().multiplyScalar(speed);
    p.fromBoss = getStateCaps(state.fsm.current).phase === 2;
    if (!silent) outbox.emit(SIM_EVENT.AUDIO_ENEMY_FIRE, pan(fromPos.x), fromPos.distanceTo(kin.shipPos));
  }
  function damageBossArea(dmg) {
    if (!getStateCaps(state.fsm.current).bossVulnerable) return;
    const b = getActiveBoss();
    if (b.subPhase === 'A') {
      const gen = b.shieldGens.find((g) => g.alive);
      if (gen && (gen.hp -= dmg) <= 0) onDestroyGen?.(gen);
    } else if (b.subPhase === 'B' && (b.coreHp -= dmg) <= 0) onBossVictory?.();
  }
  function getDebrisBudget() {
    if (state.debrisBudgetMode === 'mobile') return ED.resolveEnemyDebrisBudget('MOBILE', true);
    if (state.debrisBudgetMode === 'desktop') return ED.resolveEnemyDebrisBudget('HIGH', false);
    return ED.resolveEnemyDebrisBudget(settings?.preset, isCoarsePointer());
  }
  function acquireEnemyDebrisSlot(budget) {
    if (!debrisPool) return null;
    let active = 0;
    let oldE = null;
    let oldA = null;
    for (let i = 0; i < debrisPool.activeCount; i++) {
      const s = debrisPool.slots[debrisPool.activeIndices[i]];
      if (s.isPlayerDebris) continue;
      active++;
      if (!oldA || s.age > oldA.age) oldA = s;
      if (!s.isBossDebris && (!oldE || s.age > oldE.age)) oldE = s;
    }
    const victim = oldE || oldA;
    if (active >= budget.maxEnemyActive && victim) debrisPool.releaseSlotIndex(victim.poolIdx);
    return debrisPool.acquire();
  }
  function initDebris(d, geo, pos, quat, sc, isP, isB, id, life, spInt) {
    d.mesh.geometry = geo;
    copyPos(d, pos);
    copyQuat(d, quat);
    d.scale = d.baseScale = sc;
    d.mesh.scale.setScalar(sc);
    d.mesh.visible = true;
    d.isPlayerDebris = isP;
    d.isBossDebris = isB;
    d.partId = id;
    d.age = 0;
    d.life = life;
    d.sparkInterval = spInt;
    d.sparkTimer = isP ? 0.08 : 0.09;
    d.splashed = false;
  }
  function spawnChunk(geoKey, pos, quat, sc, dir, spd, spin, rotY, rotZ, budget, opts = null) {
    if (!debrisPool || !debrisGeos?.[geoKey]) return;
    const d = acquireEnemyDebrisSlot(budget);
    if (!d) return;
    const isB = Boolean(opts?.isBoss);
    const life = opts?.life ?? (isB ? budget.bossDebrisLifeSec : budget.debrisLifeSec);
    initDebris(d, debrisGeos[geoKey], pos, quat, sc, false, isB, geoKey, life, budget.sparkIntervalSec);
    d.mass = opts?.mass ?? (isB ? 2.6 : 1.0);
    d.gravity = opts?.gravity ?? (isB ? 34.0 : 22.0);
    if (rotY || rotZ)
      copyQuat(d, d.currQuat.multiply(_qStep.setFromEuler(_euler.set(0, rotY || 0, rotZ || 0, 'YXZ'))));
    d.vel.set(
      dir[0] * spd + (nextVfxRandom(state) - 0.5) * (isB ? 3.0 : 4.0),
      dir[1] * spd + (isB ? 1.2 : 2.5) + nextVfxRandom(state) * (isB ? 2.0 : 3.5),
      dir[2] * spd + (isB ? 4.5 : 10.0) + nextVfxRandom(state) * (isB ? 3.5 : 6.0)
    );
    const a1 = (nextVfxRandom(state) - 0.5) * spin * 1.4;
    const a2 = (nextVfxRandom(state) - 0.5) * spin * 1.4;
    d.angVel.set(a1, a2, (nextVfxRandom(state) - 0.5) * spin);
  }
  function spawnShearedEnemyParts(e, parts) {
    if (!parts?.length) return;
    const budget = getDebrisBudget();
    const sc = e.baseScale || 1;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      _shearDir[0] = (p.side || (i % 2 === 0 ? -1 : 1)) * 0.9;
      spawnChunk(
        p.geoKey,
        anchorWorld(e, p.anchor, sc),
        e.currQuat,
        sc,
        _shearDir,
        13,
        8.5,
        p.rotY,
        p.rotZ,
        budget
      );
    }
    outbox.emit(SIM_EVENT.AUDIO_PART_SHEAR, pan(e.currPos.x), parts.length >= 2 ? 1 : 0);
  }
  function spawnBossSubpartDebris(worldPos, kind = 'gen', bossKey = 'bastion') {
    if (!debrisPool || !debrisGeos) return;
    const budget = getDebrisBudget();
    const qId = _qStep.identity();
    const pfx = bossKey === 'boa' || bossKey === 'goliath' ? bossKey : 'bastion';
    const specs = BOSS_DEBRIS_SPECS[kind] || BOSS_DEBRIS_SPECS.gen;
    _bossOpts.life = budget.bossDebrisLifeSec;
    for (let i = 0; i < specs.length; i++) {
      const [sfx, sc, dir, spd, spin, mass, minChunks] = specs[i];
      if (minChunks && budget.maxChunksPerKill < minChunks) continue;
      _bossOpts.mass = mass;
      spawnChunk(`${pfx}_${sfx}`, worldPos, qId, sc, dir, spd, spin, 0, 0, budget, _bossOpts);
    }
  }
  function startEnemyAgony(e, hitSide = 0) {
    ED.beginEnemyAgony(e, hitSide);
    spawnFireball(e.currPos, 0.62, false);
    outbox.emit(SIM_EVENT.AUDIO_HIT, 1, pan(e.currPos.x), e.currPos.distanceTo(kin.shipPos));
  }
  function emitEnemySplash(e, pos, isHeavy) {
    const surface = PAT.isSurfaceEnemy(e.kind);
    const wy = e.floorY ?? (state.plateauY || 0);
    if (!surface && pos.y > wy + 3.4) return;
    const vy = Math.abs(e.agonyVelY || 0) > 1 ? Math.abs(e.agonyVelY) : surface ? 14 : 18;
    const dens = e.kind === 'frigate' ? 1.12 : isHeavy ? 1.08 : surface ? 1.02 : 0.96;
    const fp = measureEnemyFootprint(e, pos, _fpScratch);
    splash(pos.x, wy, pos.z, dens, vy, fp.hx, fp.hz, e.kind || 'enemy');
  }
  function detonateEnemy(pool, e, cause = 'instant') {
    const budget = getDebrisBudget();
    const chunks = ED.collectEnemyDeathChunks(
      e,
      cause === 'nova' ? budget.maxChunksPerNova : budget.maxChunksPerKill
    );
    const sc = e.baseScale || 1;
    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      spawnChunk(
        ch.geoKey,
        anchorWorld(e, ch.anchor, sc),
        e.currQuat,
        sc,
        ch.dir,
        ch.speed,
        ch.spin,
        ch.rotY,
        ch.rotZ,
        budget
      );
    }
    _vA.copy(e.currPos);
    _vVel.subVectors(e.currPos, e.prevPos).multiplyScalar(60);
    const isHeavy = e.kind === 'frigate' || e.kind === 'gunship' || e.kind === 'cayman';
    const fbSc = e.kind === 'frigate' ? 2.2 : isHeavy ? 1.55 : cause === 'nova' ? 1.45 : 1.15;
    emitEnemySplash(e, _vA, isHeavy);
    ED.resetEnemyDamageState(e, e.maxHp);
    pool.releaseSlotIndex(e.poolIdx);
    spawnFireball(_vA, fbSc, e.kind === 'frigate', false, _vVel);
  }
  function findEnemyPool(e) {
    for (let pi = 0; e && pi < enemyPoolList.length; pi++)
      if (enemyPoolList[pi].slots[e.poolIdx] === e) return enemyPoolList[pi];
    return null;
  }
  function damageEnemyPart(e, partId, dmg = 25) {
    if (!e?.alive || e.dying) return [];
    e.hp = Math.max(1, e.hp - dmg);
    const sheared = ED.applyEnemyPartHit(e, partId, dmg);
    if (sheared.length > 0) spawnShearedEnemyParts(e, sheared);
    return sheared.map((p) => p.id);
  }
  function shatterEnemy(e, mode = 'instant') {
    const pool = e?.alive ? findEnemyPool(e) : null;
    if (!pool) return false;
    if (mode === 'agony') startEnemyAgony(e, 1);
    else detonateEnemy(pool, e, mode);
    return true;
  }
  function novaPool(pool) {
    for (let i = pool.activeCount - 1; i >= 0; i--) {
      const e = pool.slots[pool.activeIndices[i]];
      if (e.dying || e.currPos.z <= -160 || (e.hp -= 120) > 0) continue;
      state.score += e.scoreVal;
      outbox.emit(SIM_EVENT.SCORE_POP, e.scoreVal, e.currPos.x, e.currPos.y, e.currPos.z);
      if (state.runStats) state.runStats.enemiesKilled++;
      detonateEnemy(pool, e, 'nova');
    }
  }
  function triggerNovaBomb() {
    const caps = getStateCaps(state.fsm.current);
    if (state.bombs <= 0 || !caps.canBomb) return;
    state.bombs--;
    if (state.runStats) state.runStats.bombsUsed++;
    outbox.emit(SIM_EVENT.AUDIO_NOVA_BOMB);
    outbox.emit(SIM_EVENT.HAPTIC_BOMB);
    spawnFireball(_vC.copy(kin.shipPos).add(_vA.set(0, 0, -42)), 4.8, true, false, null, 1);
    for (let i = projectilePool.activeCount - 1; i >= 0; i--) {
      const p = projectilePool.slots[projectilePool.activeIndices[i]];
      if (!p.fromPlayer) projectilePool.releaseSlotIndex(p.poolIdx);
    }
    for (let pi = 0; pi < enemyPoolList.length; pi++) novaPool(enemyPoolList[pi]);
    if (caps.bossVulnerable && getActiveBoss().root.visible) damageBossArea(55);
  }
  const joltDir = (sc, hc, ph) => (hc !== null ? (sc >= hc ? 1 : -1) : Math.sin(ph) >= 0 ? 1 : -1);
  function applyImpactFeedback(type, scale = 1.0, hitPos = null) {
    const spec = IMPACT_SPEC[type] || IMPACT_SPEC.projectile;
    state.trauma = clamp(state.trauma + spec.trauma * scale, 0, 1);
    if (kin.shipJolt) {
      const m = spec.jolt * scale;
      const dx = joltDir(kin.shipPos.x, hitPos ? hitPos.x : null, state.simTime * 37);
      const dy = joltDir(kin.shipPos.y, hitPos ? hitPos.y : null, state.simTime * 29);
      kin.shipJolt.x = clamp(kin.shipJolt.x + dx * m, -0.5, 0.5);
      kin.shipJolt.y = clamp(kin.shipJolt.y + dy * m * 0.85, -0.5, 0.5);
    }
    outbox.emit(spec.haptic);
  }
  function handleInvulnOrDeflect(isTerrain, kind, hitPos) {
    if (isPhaseInvuln(state) || state.invulnTimer > 5) return true;
    if (!isTerrain && (kind === 'projectile' || kind === 'boss_bolt') && state.rollTimer > 0) {
      state.rollDeflectFlash = 0.18;
      outbox.emit(SIM_EVENT.AUDIO_DEFLECT);
      spawnRicochet(hitPos || kin.shipPos);
      state.trauma = clamp(state.trauma + 0.18, 0, 1);
      outbox.emit(SIM_EVENT.HAPTIC_LOCK);
      return true;
    }
    if (isTerrain && state.terrainInvulnTimer > 0) return (applyImpactFeedback('terrain', 0.35, hitPos), true);
    if (!isTerrain && state.invulnTimer > 0) return (applyImpactFeedback(kind, 0.5, hitPos), true);
    return false;
  }
  let nextImpactKind = null;
  let nextImpactPartId = null;
  let nextImpactObsClass = null;
  const nextImpactPos = new THREE.Vector3();
  let hasNextImpactPos = false;
  function computePartWorldPos(partId, out) {
    const spec = SHIP_PART_SPECS[partId];
    if (!spec) return out.copy(kin.shipPos);
    _qShip.copy(kin.currAttitudeQuat).multiply(kin.currRollQuat);
    const a = spec.anchor;
    return out
      .set(a[0] * ARWING_SCALE, a[1] * ARWING_SCALE, a[2] * ARWING_SCALE)
      .applyQuaternion(_qShip)
      .add(kin.shipPos);
  }
  function spawnShipDebris(partId, burstScale = 1.0) {
    if (!debrisPool || !debrisGeos?.[partId]) return;
    const d = debrisPool.acquire();
    computePartWorldPos(partId, _vA);
    _qShip.copy(kin.currAttitudeQuat).multiply(kin.currRollQuat);
    initDebris(d, debrisGeos[partId], _vA, _qShip, 1, true, false, partId, 2.2, 0.14);
    d.mass = 1.0;
    d.gravity = 22.0;
    const side = SHIP_PART_SPECS[partId]?.side || (nextVfxRandom(state) < 0.5 ? -1 : 1);
    d.vel.set(
      kin.shipVel.x * 0.35 + side * (7.5 + nextVfxRandom(state) * 5.5) * burstScale,
      kin.shipVel.y * 0.25 + (3.2 + nextVfxRandom(state) * 4.5) * burstScale,
      (12.0 + nextVfxRandom(state) * 9.0) * burstScale
    );
    d.angVel.set(
      (nextVfxRandom(state) - 0.5) * 9.0,
      side * (4.5 + nextVfxRandom(state) * 5.5),
      -side * (6.0 + nextVfxRandom(state) * 6.5)
    );
  }
  function resolveShearComms(detachedIds, parts) {
    const first = detachedIds[0];
    const side = SHIP_PART_SPECS[first]?.side < 0 ? 'Port' : 'Starboard';
    if (parts.gdiff_l.detached && parts.gdiff_r.detached)
      return [280, 'PEPPY // VETERAN', 'Both G-Diffusers offline! Counter-steer and hit a G-Ring!', '#ff4c65'];
    if (first === 'gdiff_l' || first === 'gdiff_r')
      return [460, 'SLIPPY // TECH', `${side} G-Diffuser sheared! Boost and side cannon degraded!`, '#ffbe4d'];
    if (parts.wing_inner_l.detached && parts.wing_inner_r.detached)
      return [380, 'FALCO // ACE', 'Both wings gone, Fox! Grab a G-Ring for field repair!', '#ffbe4d'];
    if (first === 'wing_inner_l' || first === 'wing_inner_r')
      return [460, 'SLIPPY // TECH', `${side} wing sheared off! Watch the lateral drift!`, '#ffbe4d'];
    return [380, 'FALCO // ACE', `${side} wingtip ripped off! Keep her steady!`, '#57e6ff'];
  }
  function syncDetachedParts(detachedIds) {
    for (let i = 0; i < detachedIds.length; i++) {
      const id = detachedIds[i];
      physicsEngine?.setShipPartActive?.(id, false);
      spawnShipDebris(id, 1.0);
      spawnFireball(computePartWorldPos(id, _vA), i === 0 ? 0.36 : 0.22, false, i > 0);
    }
    const primary = detachedIds[0];
    const heavy = detachedIds.length >= 2 || primary === 'gdiff_l' || primary === 'gdiff_r' ? 1 : 0;
    outbox.emit(SIM_EVENT.AUDIO_PART_SHEAR, (SHIP_PART_SPECS[primary]?.side || 0) * 0.72, heavy);
    outbox.emit(SIM_EVENT.HAPTIC_SHEAR);
    const ds = state.shipDamage;
    if (ds && ds.commsCooldown <= 0 && !getStateCaps(state.fsm.current).ended) {
      ds.commsCooldown = 5.5;
      const [pitch, spk, txt, col] = resolveShearComms(detachedIds, ds.parts);
      emitComms(pitch, 3.2, spk, txt, col);
    }
  }
  function explodeRemainingShipParts() {
    const parts = state.shipDamage?.parts;
    if (!parts) return;
    for (let i = 0; i < REPAIR_PRIORITY_ORDER.length; i++) {
      const id = REPAIR_PRIORITY_ORDER[i];
      if (!parts[id] || parts[id].detached) continue;
      parts[id].detached = true;
      parts[id].hp = 0;
      physicsEngine?.setShipPartActive?.(id, false);
      spawnShipDebris(id, 1.45);
    }
  }
  function applyDebrisSplash(d, wy) {
    d.splashed = true;
    const h = d.isBossDebris;
    const fp = measureDebrisFootprint(d, _fpScratch);
    const dens = h ? 1.28 : d.isPlayerDebris ? 0.96 : 0.85;
    const tag = d.isPlayerDebris ? 'arwing_debris' : d.partId || 'debris';
    splash(d.currPos.x, wy, d.currPos.z, dens, Math.abs(d.vel.y), fp.hx, fp.hz, tag);
    d.vel.set(d.vel.x * (h ? 0.62 : 0.48), d.vel.y * (h ? 0.4 : 0.24), d.vel.z * (h ? 0.68 : 0.55));
    d.angVel.multiplyScalar(h ? 0.48 : 0.36);
  }
  function emitDebrisTrail(d) {
    d.sparkTimer = d.sparkInterval || 0.14;
    spawnFireball(d.currPos, 0.14, false, true);
    emitSmoke(d.currPos, d.isBossDebris ? 1.15 : 0.65, 1.85, 0.95, 0.32, 0.66, 2.6, 1.4);
  }
  function applyDebrisGroundStop(d, wy) {
    d.currPos.y = wy;
    d.vel.multiplyScalar(0.2);
    d.angVel.multiplyScalar(0.3);
    d.age = Math.max(d.age, d.life - 0.28);
  }
  function stepDebrisMotion(d, dt, inWater) {
    d.vel.y -= (inWater ? (d.isBossDebris ? 9.5 : 4.8) : d.gravity || 22.0) * dt;
    if (inWater) {
      const drag = Math.max(0, 1 - (d.isBossDebris ? 1.25 : 1.85) * dt);
      d.vel.x *= drag;
      d.vel.z *= drag;
    }
    d.currPos.addScaledVector(d.vel, dt);
    d.currQuat
      .multiply(_qStep.setFromEuler(_euler.set(d.angVel.x * dt, d.angVel.y * dt, d.angVel.z * dt, 'YXZ')))
      .normalize();
  }
  function stepSingleDebris(d, dt, wy, floorY, scrollZ, level, jMix) {
    d.age += dt;
    const overWater = isOverWater(d.currPos.x, d.currPos.z - scrollZ, level, jMix);
    const inWater = overWater && d.currPos.y < wy;
    stepDebrisMotion(d, dt, inWater);
    if (!overWater && d.currPos.y <= wy) applyDebrisGroundStop(d, wy);
    if (!d.splashed && overWater && d.currPos.y <= wy) applyDebrisSplash(d, wy);
    if ((d.sparkTimer -= dt) <= 0 && !inWater && d.age < 1.1) emitDebrisTrail(d);
    const rem = d.life - d.age;
    if (!inWater && rem > 0 && rem < 0.25) d.scale = (d.baseScale || 1) * clamp(rem / 0.25, 0.02, 1);
    if (d.age >= d.life || d.currPos.y < floorY || d.currPos.z > 28) debrisPool.releaseSlotIndex(d.poolIdx);
  }
  function stepDebris(dt) {
    if (!debrisPool) return;
    const wy = state.plateauY || 0;
    const sZ = state.worldScrollZ || 0;
    const lvl = state.level || 1;
    const jMix = state.jungleMix || 0;
    for (let i = debrisPool.activeCount - 1; i >= 0; i--) {
      stepSingleDebris(debrisPool.slots[debrisPool.activeIndices[i]], dt, wy, wy - 4.3, sZ, lvl, jMix);
    }
  }
  function emitDamagedPartVfx(id, seam) {
    computePartWorldPos(id, _vA);
    spawnFireball(_vA, seam ? 0.15 : 0.11, false, true);
    emitSmoke(_vA, seam ? 0.62 : 0.44, 1.9, 0.72, seam ? 0.42 : 0.18, 0.62, 1.4, 0.9, 8.5);
    emitSparks(_vA, seam ? 6 : 3, 14, 2, 0.32, 0.52, 0.08, true);
  }
  function stepAirframeDamageVfx(dt) {
    const ds = state.shipDamage;
    if (!ds || (ds.perf.detachedCount === 0 && ds.perf.integrityPct > 65) || (damageVfxTimer -= dt) > 0) return;
    damageVfxTimer = 0.28;
    const parts = ds.parts;
    for (let i = 0; i < REPAIR_PRIORITY_ORDER.length; i++) {
      const id = REPAIR_PRIORITY_ORDER[i];
      const rec = parts[id];
      const parent = SHIP_PART_SPECS[id].parent;
      const seam = rec.detached && (!parent || !parts[parent]?.detached);
      if (seam || (!rec.detached && rec.hp / rec.maxHp < 0.4)) return emitDamagedPartVfx(id, seam);
    }
  }
  function damageShipPart(partId, amount, impactType = 'terrain', obsClass = null, hitPos = null) {
    if (!state.shipDamage) return [];
    const hitSide = hitPos ? Math.sign(hitPos.x - kin.shipPos.x) : 0;
    const { worldSpeed, shield: shieldPct, simTime } = state;
    const ctx = { partId, amount, impactType, obsClass, worldSpeed, shieldPct, simTime, hitSide };
    const detached = applyShipPartDamage(state.shipDamage, ctx);
    if (detached.length > 0) syncDetachedParts(detached);
    return detached;
  }
  function repairShipPartsAction(reattachCount = 1, hpRestore = 40) {
    if (!state.shipDamage) return [];
    const repaired = repairShipParts(state.shipDamage, reattachCount, hpRestore);
    for (let i = 0; i < repaired.length; i++) physicsEngine?.setShipPartActive?.(repaired[i], true);
    if (repaired.length > 0) outbox.emit(SIM_EVENT.AUDIO_PART_REPAIR);
    return repaired;
  }
  function triggerPlayerDeath() {
    if (state.runStats) state.runStats.deaths++;
    state.checkpoint = {
      level: state.level,
      score: Math.round(state.score * 0.85),
      weaponTier: state.weaponTier,
      bombs: Math.max(2, state.bombs),
    };
    state.fireHeld = state.rmbHeld = false;
    state.fireHoldTime = state.rmbHoldTime = state.lockedTargetGen = state.rollTimer = state.rollBufferTimer = 0;
    state.bankTapTimer = state.bankTapDir = state.rollDeflectFlash = 0;
    state.lockedTarget = null;
    state.trauma = 1.0;
    outbox.emit(SIM_EVENT.AUDIO_SILENCE_ENGINE);
    outbox.emit(SIM_EVENT.HAPTIC_EXPLOSION);
    spawnFireball(_vA.copy(kin.shipPos).add(_vC.set(1.1, 0.2, 1.6)), 0.28, false);
    emitComms(180, 2.4, 'FOX // CRITICAL', 'G-Diffuser destroyed! Losing altitude — ejecting!', '#ff4c65');
    fsm.dispatch(GAME_EVENT.SHIELD_DEPLETED);
  }
  function damagePlayer(amount, isTerrain = false, impactType = null, hitPos = null, impactScale = 1.0) {
    if (getStateCaps(state.fsm.current).ended) return false;
    const kind = impactType || nextImpactKind || (isTerrain ? 'terrain' : 'projectile');
    const pos = hitPos || (hasNextImpactPos ? nextImpactPos : null);
    const partId = nextImpactPartId || physicsEngine?.getLastHitPart?.()?.id || 'core';
    const obsClass = nextImpactObsClass;
    nextImpactKind = nextImpactPartId = nextImpactObsClass = null;
    hasNextImpactPos = false;
    if (handleInvulnOrDeflect(isTerrain, kind, pos)) return false;
    if (isTerrain) state.terrainInvulnTimer = 0.22;
    else state.invulnTimer = 0.65;
    state.shield = Math.max(0, state.shield - amount);
    if (state.runStats && state.shield < state.runStats.minShield) state.runStats.minShield = state.shield;
    damageShipPart(partId, amount, kind, obsClass, pos);
    applyImpactFeedback(kind, impactScale, pos);
    if (kind === 'terrain' && impactScale >= 0.4) spawnFireball(kin.shipPos, 0.72 * impactScale, false);
    state.damageFlashTimer = 0.14;
    outbox.emit(SIM_EVENT.DAMAGE_VIGNETTE, 1);
    outbox.emit(SIM_EVENT.AUDIO_DAMAGE);
    if (state.shield <= 0) triggerPlayerDeath();
    return true;
  }
  damagePlayer.setNext = (kind, pos = null) => {
    nextImpactKind = kind;
    hasNextImpactPos = Boolean(pos);
    if (pos) nextImpactPos.copy(pos);
  };
  damagePlayer.setNextMeta = (partId = null, obsClass = null) => {
    nextImpactPartId = partId;
    nextImpactObsClass = obsClass;
  };
  function findClosestScreenEnemy() {
    let best = null;
    let bestScore = 34;
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let i = 0; i < pool.activeCount; i++) {
        const e = pool.slots[pool.activeIndices[i]];
        if (e.dying || e.lifeState !== LIFE_STATE.ACTIVE_IN_SCREEN) continue;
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
    const caps = getStateCaps(state.fsm.current);
    if (!caps.canLock) return null;
    const best = findClosestScreenEnemy();
    const b = getActiveBoss();
    if (best || !caps.bossVulnerable || !b.root.visible) return best;
    if (b.subPhase === 'A') {
      const aliveGen = b.shieldGens.find((g) => g.alive);
      if (aliveGen) return ((bossGenProxy.gen = aliveGen), bossGenProxy);
    } else if (b.subPhase === 'B') return bossCoreProxy;
    return null;
  }
  function stepWeaponsAndLock(dt) {
    if (state.fireCooldown > 0) state.fireCooldown -= dt;
    if (state.reticleHitTimer > 0) state.reticleHitTimer = Math.max(0, state.reticleHitTimer - dt);
    if (!getStateCaps(state.fsm.current).canFire) {
      state.lockedTarget = null;
      state.lockedTargetGen = state.rmbHoldTime = 0;
      return;
    }
    if (state.fireHeld || state.autoFire) {
      state.fireHoldTime += dt;
      if (state.fireCooldown <= 0) {
        spawnPlayerLaser();
        state.fireCooldown = 0.105;
      }
    }
    if (!state.rmbHeld) return;
    state.rmbHoldTime += dt;
    if (state.rmbHoldTime >= (state.shipDamage?.perf?.lockChargeSec ?? 0.22) && !state.lockedTarget) {
      const best = findLockTarget();
      if (best) {
        state.lockedTarget = best;
        state.lockedTargetGen = best.genId || 0;
        outbox.emit(SIM_EVENT.AUDIO_LOCK_CHIRP);
        outbox.emit(SIM_EVENT.HAPTIC_LOCK);
      }
    }
  }
  function stepDyingEnemy(pool, e, dt) {
    const res = ED.stepEnemyAgony(e, dt, e.floorY || 0);
    e.currQuat.setFromEuler(_euler.set(e.agonyPitch, 0, e.agonyRoll, 'YXZ'));
    if (res.spark) {
      spawnFireball(e.currPos, 0.24, false, true);
      emitSmoke(e.currPos, (e.baseScale || 1) * 0.9, 2.0, 1.05, 0.45, 0.72, 3.4, 1.8);
    }
    if (res.midShed) spawnShearedEnemyParts(e, ED.shedOneAgonyPart(e));
    if (res.detonate) detonateEnemy(pool, e, 'agony_end');
  }
  function stepAliveEnemyKinematics(e, dt) {
    if (state.level === 3 && state.fsm.activePhase === 1) {
      e.floorY = getWaterfallFloorY(e.currPos.z);
      if (PAT.isSurfaceEnemy(e.kind) && e.pattern !== 'caiman_stalk') {
        e.currPos.y = lerp(e.currPos.y, PAT.getSurfaceEnemyY(e.kind, e.floorY), 1 - Math.exp(-6.5 * dt));
      }
    }
    const prevX = e.currPos.x;
    e.prevSpiderLift = e.spiderLift || 0;
    PAT.stepEnemyMotion(e, dt);
    if (e.kind === 'wasp') {
      e.prevWingFlap = e.wingFlap ?? 0;
      e.wingFlap = computeEnemyWingFlap(e, state.simTime);
    }
    const bankZ = clamp(-((e.currPos.x - prevX) / dt) * 0.045 + (e.rollBias || 0), -0.95, 0.95);
    e.currQuat.setFromEuler(_euler.set(e.animPitch || 0, 0, bankZ, 'YXZ'));
  }
  function stepSingleEnemy(pool, e, dt) {
    e.age += dt;
    if (e.hitFlash > 0) e.hitFlash = Math.max(0, e.hitFlash - dt);
    if (e.dying) return stepDyingEnemy(pool, e, dt);
    if (e.fleeing) {
      e.currPos.z += Math.max(state.worldSpeed * 1.8, 120) * dt;
      e.currPos.y += 14 * dt;
      e.inScreen = e.currPos.z >= -155 && e.currPos.z <= -2;
      if (e.currPos.z > 14) pool.releaseSlotIndex(e.poolIdx);
      return;
    }
    stepAliveEnemyKinematics(e, dt);
    const inScr = e.currPos.z >= -155 && e.currPos.z <= -2 && Math.abs(e.currPos.x) <= 30;
    e.inScreen = inScr;
    e.lifeState = inScr ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;
    if ((e.fireTimer -= dt) <= 0 && inScr && e.currPos.z < -12) {
      PAT.fireEnemyAttack(e, kin.shipPos, spawnEnemyBolt);
      if (e.fireRateMul && e.fireRateMul !== 1) e.fireTimer *= e.fireRateMul;
    }
    if (physicsEngine.intersectsEnemyPlayer(e)) {
      damagePlayer.setNext('enemy', e.currPos);
      damagePlayer(18);
      detonateEnemy(pool, e, 'ram');
    } else if (e.currPos.z > 14) pool.releaseSlotIndex(e.poolIdx);
  }
  function stepEnemies(dt) {
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let i = pool.activeCount - 1; i >= 0; i--) stepSingleEnemy(pool, pool.slots[pool.activeIndices[i]], dt);
    }
  }
  function collectGRing(pool, r) {
    const isUpg = r.isUpgrade;
    const { x: rx, y: ry, z: rz } = r.currPos;
    pool.releaseSlotIndex(r.poolIdx);
    state.score += 500;
    outbox.emit(SIM_EVENT.SCORE_POP, 500, rx, ry + 1.8, rz);
    if (state.runStats) state.runStats.ringsCollected++;
    state.shield = Math.min(100, state.shield + 28);
    const repaired = repairShipPartsAction(isUpg ? 2 : 1, isUpg ? 60 : 40);
    outbox.emit(SIM_EVENT.VFX_RING_COLLECT, rx, ry, rz, isUpg ? 1 : 0, '', '', '', repaired.length);
    if (!isUpg || state.weaponTier >= 3) {
      outbox.emit(SIM_EVENT.AUDIO_RING_CHIME, repaired.length > 0 ? 1 : 0);
      if (repaired.length > 0) {
        const w = repaired.length > 1 ? 'Airframe assemblies' : 'Wing assembly';
        emitComms(460, 2.6, 'SLIPPY // TECH', `Field repair complete! ${w} back online!`, '#44f59a');
      }
      return;
    }
    state.weaponTier++;
    outbox.emit(SIM_EVENT.AUDIO_RING_CHIME, 1);
    const lbl = state.weaponTier === 2 ? 'TWIN' : 'HYPER LASER';
    emitComms(460, 3.0, 'SLIPPY // TECH', `Laser upgraded to ${lbl}!`, '#44f59a');
  }
  function stepRings(dt) {
    for (let pi = 0; pi < ringPoolList.length; pi++) {
      const pool = ringPoolList[pi];
      for (let i = pool.activeCount - 1; i >= 0; i--) {
        const r = pool.slots[pool.activeIndices[i]];
        r.age = (r.age || 0) + dt;
        r.currPos.z += state.worldSpeed * dt;
        r.mesh.rotation.z += 2.2 * dt;
        r.inScreen = r.currPos.z >= -165 && r.currPos.z <= 14;
        r.lifeState = r.inScreen ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;
        if (!state.dying && !state.ended && physicsEngine.intersectsRingPlayer(r)) collectGRing(pool, r);
        else if (r.currPos.z > 14) pool.releaseSlotIndex(r.poolIdx);
      }
    }
  }
  function steerHoming(p, dt) {
    if (!p.homing || !p.target?.alive || (p.target.genId || 0) !== p.targetGenId) return;
    if (p.target.isBossGen) (p.target.gen.dome || p.target.gen.group).getWorldPosition(_vA);
    else if (p.target.isBossCore) getActiveBoss().bridgeCoreGroup.getWorldPosition(_vA);
    else _vA.copy(p.target.currPos);
    p.vel.lerp(_vA.sub(p.currPos).normalize().multiplyScalar(145), 1 - Math.exp(-9.5 * dt));
  }
  function stepProjectiles(dt) {
    for (let i = projectilePool.activeCount - 1; i >= 0; i--) {
      const p = projectilePool.slots[projectilePool.activeIndices[i]];
      if ((p.life -= dt) <= 0 || p.currPos.z > 16 || p.currPos.z < -200) {
        projectilePool.releaseSlotIndex(p.poolIdx);
        continue;
      }
      steerHoming(p, dt);
      p.currPos.addScaledVector(p.vel, dt);
      if (p.isRicochet) continue;
      let hit = false;
      if (p.fromPlayer) hit = hitEnemies?.(p) || hitBoss?.(p);
      else if (physicsEngine.intersectsEnemyBoltPlayer(p)) {
        hit = true;
        damagePlayer(p.damage, false, p.fromBoss ? 'boss_bolt' : 'projectile', p.currPos);
      }
      if (hit) projectilePool.releaseSlotIndex(p.poolIdx);
    }
  }
  function stepFireballPuffs(f, u, dt) {
    const life = Math.max(0.001, f.life || 0.85);
    const ric = Boolean(f.isRicochet);
    for (let pi = 0; pi < f.puffCount; pi++) {
      const pf = f.puffs[pi];
      const delay = pf.delay || 0;
      if (!pf.visible || f.age < delay) continue;
      const vel = pf.userData.vel;
      vel.multiplyScalar(Math.exp(-(pf.drag || 2.5) * dt));
      if (!ric) vel.y += (pf.buoyancy || 1.6) * dt;
      pf.position.addScaledVector(vel, dt);
      pf.rot = (pf.rot || 0) + (pf.rotVel || 0) * dt;
      const pfU = clamp((f.age - delay) / Math.max(0.05, life - delay), 0, 1);
      const bSc = pf.userData.baseScale;
      pf.scale = ric ? bSc * 0.55 * (1 + u * 0.9) : bSc * (0.62 + Math.pow(pfU, 0.52) * 1.95);
    }
  }
  function stepFireballs(dt) {
    const driftZ = (state.worldSpeed || 0) * dt * 0.22;
    for (let i = fireballPool.activeCount - 1; i >= 0; i--) {
      const f = fireballPool.slots[fireballPool.activeIndices[i]];
      f.age += dt;
      const u = clamp(f.age / f.life, 0, 1);
      if (!f.isRicochet && driftZ > 0) f.group.position.z += driftZ;
      f.coreScale = 0.72 + Math.pow(u, 0.45) * (f.noShock ? 0.65 : 1.75);
      f.coreOpacity = f.isRicochet ? 1 - u : Math.exp(-u * 6.8) * (f.noShock ? 0.72 : 1.0);
      const sU = clamp(u / 0.45, 0, 1);
      f.shockAge = sU;
      f.shockScale = 1.2 + Math.pow(sU, 0.58) * 3.8;
      f.shockOpacity = f.noShock ? 0 : Math.pow(1 - sU, 1.85) * 0.9;
      f.puffOpacity = (1 - u) * 0.9;
      stepFireballPuffs(f, u, dt);
      if (u >= 1) fireballPool.releaseSlotIndex(f.poolIdx);
    }
  }
  function resetInternalState() {
    damageVfxTimer = 0;
    lastSplashAudioAt = lastBlastSplashAt = -10;
    nextImpactKind = nextImpactPartId = nextImpactObsClass = bossGenProxy.gen = null;
    hasNextImpactPos = false;
  }
  return {
    resetInternalState,
    getDamageVfxTimer: () => damageVfxTimer,
    setDamageVfxTimer: (val) => {
      damageVfxTimer = Number.isFinite(val) ? val : 0;
    },
    bindCollisionHooks,
    spawnFireball,
    spawnRicochet,
    spawnEnemy,
    spawnRing,
    spawnPlayerLaser,
    spawnHomingBolt,
    releaseHomingLock,
    spawnEnemyBolt,
    triggerNovaBomb,
    damagePlayer,
    damageShipPart,
    repairShipPartsAction,
    explodeRemainingShipParts,
    spawnShearedEnemyParts,
    spawnBossSubpartDebris,
    startEnemyAgony,
    detonateEnemy,
    damageEnemyPart,
    shatterEnemy,
    stepWeaponsAndLock,
    stepEnemies,
    stepRings,
    stepProjectiles,
    stepFireballs,
    stepDebris,
    stepAirframeDamageVfx,
  };
}
