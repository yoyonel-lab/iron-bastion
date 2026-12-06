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
import {
  fireEnemyAttack,
  getEnemyMaxHp,
  getEnemyStartY,
  getSurfaceEnemyY,
  isSurfaceEnemy,
  stepEnemyMotion,
} from './patterns.js';
import { REPAIR_PRIORITY_ORDER, SHIP_PART_SPECS, applyShipPartDamage, repairShipParts } from './shipDamage.js';
import {
  applyEnemyPartHit,
  beginEnemyAgony,
  collectEnemyDeathChunks,
  resetEnemyDamageState,
  resolveEnemyDebrisBudget,
  shedOneAgonyPart,
  stepEnemyAgony,
} from './enemyDamage.js';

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

const LASER_OFFSETS_T1 = [MUZZLE_C];
const LASER_OFFSETS_T2 = [MUZZLE_L, MUZZLE_R];
const LASER_OFFSETS_T2_L = [MUZZLE_L];
const LASER_OFFSETS_T2_R = [MUZZLE_R];
const LASER_OFFSETS_T3 = [MUZZLE_C, MUZZLE_L, MUZZLE_R];
const LASER_OFFSETS_T3_CL = [MUZZLE_C, MUZZLE_L];
const LASER_OFFSETS_T3_CR = [MUZZLE_C, MUZZLE_R];
const LASER_OFFSETS_T3_C = [MUZZLE_C];

function resolveActiveLaserOffsets(weaponTier, perf) {
  const leftOk = perf ? perf.leftCannonOnline : true;
  const rightOk = perf ? perf.rightCannonOnline : true;
  if (weaponTier === 1) return LASER_OFFSETS_T1;
  if (weaponTier === 2) {
    if (leftOk && rightOk) return LASER_OFFSETS_T2;
    if (leftOk) return LASER_OFFSETS_T2_L;
    if (rightOk) return LASER_OFFSETS_T2_R;
    return LASER_OFFSETS_T1;
  }
  if (leftOk && rightOk) return LASER_OFFSETS_T3;
  if (leftOk) return LASER_OFFSETS_T3_CL;
  if (rightOk) return LASER_OFFSETS_T3_CR;
  return LASER_OFFSETS_T3_C;
}

function isPhaseInvulnerable(s) {
  return Boolean(getStateCaps(s.fsm.current).invulnerable || s.phaseInvulnTimer > 0);
}

const IMPACT_SPEC = {
  terrain: { trauma: 0.82, jolt: 0.28, haptic: SIM_EVENT.HAPTIC_IMPACT },
  enemy: { trauma: 0.76, jolt: 0.25, haptic: SIM_EVENT.HAPTIC_IMPACT },
  boss_physical: { trauma: 0.88, jolt: 0.34, haptic: SIM_EVENT.HAPTIC_IMPACT },
  boss_beam: { trauma: 0.8, jolt: 0.26, haptic: SIM_EVENT.HAPTIC_IMPACT },
  boss_bolt: { trauma: 0.68, jolt: 0.22, haptic: SIM_EVENT.HAPTIC_DAMAGE },
  projectile: { trauma: 0.58, jolt: 0.18, haptic: SIM_EVENT.HAPTIC_DAMAGE },
};

/**
 * Combat pools and stepping: player/enemy/homing weapons, nova bombs,
 * damage/deflects, G-rings, fireballs, and active enemy stepping.
 */
export function createCombatSystem({
  state,
  kin,
  fsm,
  arenas,
  camera: _camera,
  outbox,
  physicsEngine,
  getActiveBoss,
  getWaterfallFloorY,
  settings = null,
}) {
  const {
    projectilePool,
    fireballPool,
    debrisPool = null,
    debrisGeos = null,
    boltVariants,
    enemyPoolList,
    ringPoolList,
    emitPyroSparks = null,
    emitPyroSmoke = null,
  } = arenas;
  let damageVfxTimer = 0;
  let lastSplashAudioAt = -10;
  let lastBlastSplashAt = -10;
  const bossGenProxy = { isBossGen: true, gen: null, currPos: new THREE.Vector3(), alive: true, genId: 1 };
  const bossCoreProxy = { isBossCore: true, currPos: new THREE.Vector3(), alive: true, genId: 1 };

  const _fpScratch = { hx: 0.5, hz: 0.5 };
  const _fpHalf = [0, 0, 0];
  const _mFpRot = new THREE.Matrix4();

  function measureDebrisFootprint(d, out) {
    const geo = d?.mesh?.geometry;
    const sc = d?.scale || 1;
    if (!geo) {
      out.hx = 0.5 * sc;
      out.hz = 0.5 * sc;
      return out;
    }
    if (!geo.boundingBox) geo.computeBoundingBox();
    const bb = geo.boundingBox;
    const lx = ((bb.max.x - bb.min.x) * 0.5 || 0.35) * sc;
    const ly = ((bb.max.y - bb.min.y) * 0.5 || 0.35) * sc;
    const lz = ((bb.max.z - bb.min.z) * 0.5 || 0.35) * sc;
    _mFpRot.makeRotationFromQuaternion(d.currQuat);
    const el = _mFpRot.elements;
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
        const ex = _fpHalf[0];
        const ez = _fpHalf[2];
        if (obb.center.x - ex < minX) minX = obb.center.x - ex;
        if (obb.center.x + ex > maxX) maxX = obb.center.x + ex;
        if (obb.center.z - ez < minZ) minZ = obb.center.z - ez;
        if (obb.center.z + ez > maxZ) maxZ = obb.center.z + ez;
        return false;
      },
      pos,
      e.currQuat,
      true
    );
    if (any) {
      out.hx = Math.max(0.4, (maxX - minX) * 0.5);
      out.hz = Math.max(0.4, (maxZ - minZ) * 0.5);
    } else {
      const r = Math.max(0.6, e.radius || 2.0);
      out.hx = r;
      out.hz = r;
    }
    return out;
  }

  function emitWaterSplash(x, waterY, z, densityMul = 1.0, impactVy = 16.0, objHx = 0.8, objHz = 0.8, tag = '') {
    if (z < -170 || z > 24) return;
    const worldZ = z - (state.worldScrollZ || 0);
    if (!isOverWater(x, worldZ, state.level || 1, state.jungleMix || 0)) return;
    const objRadius = Math.sqrt(Math.max(0.04, objHx * objHz));
    const prof = computeSplashProfile(objRadius, impactVy, densityMul);
    outbox.emit(SIM_EVENT.VFX_WATER_SPLASH, x, waterY, z, prof.width, tag, '', '', prof.height, objHx, objHz);
    const now = state.simTime || 0;
    if (now - lastSplashAudioAt >= 0.07) {
      lastSplashAudioAt = now;
      const panX = clamp((x - kin.shipPos.x) / 18, -1, 1);
      const dist = Math.hypot(x - kin.shipPos.x, waterY - kin.shipPos.y, z - kin.shipPos.z);
      const audioScale = clamp(prof.width / 2.2, 0.35, 3.6);
      outbox.emit(SIM_EVENT.AUDIO_WATER_SPLASH, panX, dist, audioScale);
    }
  }

  let hitEnemies = null;
  let hitBoss = null;
  let onDestroyGen = null;
  let onBossVictory = null;

  function bindCollisionHooks({
    resolvePlayerHitEnemies,
    resolvePlayerHitBoss,
    destroyShieldGen,
    triggerBossVictory,
  }) {
    hitEnemies = resolvePlayerHitEnemies;
    hitBoss = resolvePlayerHitBoss;
    onDestroyGen = destroyShieldGen;
    onBossVictory = triggerBossVictory;
  }

  function detFrac(seed) {
    const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  }

  function assignPuffVelocity(p, isInnerHot, inheritVel, invScale, rx, ry, rz, rSpd) {
    const yBias = isInnerHot ? 0.05 : 0.22;
    _vDir.set(rx - 0.5, (ry - 0.35) * 0.9 + yBias, rz - 0.5);
    if (_vDir.lengthSq() < 1e-4) _vDir.set(0, 1, 0);
    const spd = isInnerHot ? 1.8 + rSpd * 2.6 : 5.2 + rSpd * 7.8;
    _vDir.normalize().multiplyScalar(spd);
    if (inheritVel) _vDir.addScaledVector(inheritVel, 0.32 * invScale);
    p.userData.vel.copy(_vDir);
  }

  function initSingleFireballPuff(p, isInnerHot, silent, big, inheritVel, invScale, rx, ry, rz, rSpd, idx) {
    const h0 = detFrac(rx * 13.7 + ry * 29.3 + idx * 1.13);
    const h1 = detFrac(rz * 17.9 + rSpd * 31.1 + idx * 2.71);
    const h2 = detFrac(rx * 23.3 + rSpd * 19.7 + idx * 3.37);
    p.visible = true;
    p.position.set(0, 0, 0);
    p.scale = p.userData.baseScale * (isInnerHot ? 0.92 : 0.78);
    p.rot = h0 * Math.PI * 2;
    p.rotVel = (h1 - 0.5) * (big ? 1.5 : 2.1);
    p.seed = h2;
    p.heat = silent ? 0.72 : isInnerHot ? 1.28 : 0.78 + h0 * 0.25;
    p.drag = isInnerHot ? 3.4 : 2.25 + h1 * 1.1;
    p.buoyancy = silent ? 1.1 : isInnerHot ? 1.2 : 1.7 + h2 * 1.6;
    p.delay = silent || isInnerHot ? 0 : h0 * 0.06;
    p.alphaMul = isInnerHot ? 0.92 : 0.84;
    p.erosionScale = isInnerHot ? 0.85 : 0.96;
    assignPuffVelocity(p, isInnerHot, inheritVel, invScale, rx, ry, rz, rSpd);
  }

  function drawPuffRand(useRng, seedAcc, salt) {
    return useRng ? nextVfxRandom(state) : detFrac(seedAcc + salt);
  }

  function initFireballPuffs(f, inheritVel = null, big = false, silent = false) {
    const cap = f.puffs.length;
    // Preserve exact canonical nextVfxRandom draw budget (big:7, normal:4, silent:2) for 100% IBR2 checkpoint parity
    const rngBudget = big ? 7 : silent ? 2 : 4;
    const innerHotStart = Math.max(0, f.puffCount - (big ? 3 : 1));
    const invScale = 1 / Math.max(0.25, f.scale || 1);
    let seedAcc = f.poolIdx * 0.37 + 0.19;
    for (let i = 0; i < cap; i++) {
      const p = f.puffs[i];
      if (i >= f.puffCount) {
        p.visible = false;
        continue;
      }
      const useRng = i < rngBudget;
      const rx = drawPuffRand(useRng, seedAcc, i * 4.1);
      const ry = drawPuffRand(useRng, seedAcc, i * 7.3);
      const rz = drawPuffRand(useRng, seedAcc, i * 11.7);
      const rSpd = drawPuffRand(useRng, seedAcc, i * 15.9);
      seedAcc += rx + ry * 0.5;
      initSingleFireballPuff(
        p,
        !silent && i >= innerHotStart,
        silent,
        big,
        inheritVel,
        invScale,
        rx,
        ry,
        rz,
        rSpd,
        i
      );
    }
  }

  function emitFireballSparks(pos, scale, big, silent, inheritVel) {
    if (!emitPyroSparks) return;
    const sparkCount = big ? 18 : silent ? 4 : 10;
    const speed = big ? 28 * Math.min(1.6, scale * 0.55) : silent ? 12 : 20;
    const life = big ? 0.8 : silent ? 0.34 : 0.55;
    const length = big ? 1.05 : silent ? 0.45 : 0.72;
    emitPyroSparks(pos, sparkCount, {
      speed,
      upward: big ? 10 : 5,
      life,
      length,
      width: big ? 0.16 : 0.11,
      jitter: scale * 0.35,
      hot: true,
      inheritVel,
    });
  }

  function emitLowAltitudeBlastSplash(pos, scale, big) {
    const waterY = state.plateauY || 0;
    if (pos.y >= waterY + 6.5) return;
    if (!big && state.simTime - lastBlastSplashAt < 0.08) return;
    if (!isOverWater(pos.x, pos.z - (state.worldScrollZ || 0), state.level || 1, state.jungleMix || 0)) return;
    lastBlastSplashAt = state.simTime;
    const prox = clamp(1 - Math.max(0, pos.y - waterY) / 6.5, 0.25, 1.0);
    const footprint = clamp(scale * (big ? 2.1 : 1.4), 1.0, 5.2);
    emitWaterSplash(
      pos.x,
      waterY,
      pos.z,
      clamp(0.85 + prox * 0.45, 0.9, 1.3),
      16 + scale * 4,
      footprint,
      footprint,
      'explosion'
    );
  }

  function spawnFireball(pos, scale = 1.0, big = false, silent = false, inheritVel = null, palette = 0) {
    const f = fireballPool.acquire();
    f.group.position.copy(pos);
    f.group.scale.setScalar(scale);
    f.group.visible = true;
    f.isRicochet = false;
    f.palette = palette;
    f.noShock = silent;
    f.age = 0;
    f.life = big ? 1.35 : silent ? 0.32 : 0.88;
    f.scale = scale;
    f.puffCount = Math.min(f.puffs.length, big ? 10 : silent ? 2 : 6);
    f.coreOpacity = silent ? 0.72 : 1;
    f.shockOpacity = silent ? 0 : 0.92;
    f.shockAge = 0;
    f.puffOpacity = 0.86;
    f.coreScale = 1;
    f.shockScale = 1;
    _mat4.lookAt(kin.camPos, pos, _up);
    f.shockQuat.setFromRotationMatrix(_mat4);
    initFireballPuffs(f, inheritVel, big, silent);
    emitFireballSparks(pos, scale, big, silent, inheritVel);
    if (!silent) emitLowAltitudeBlastSplash(pos, scale, big);

    if (silent) return;
    const tier = big ? (scale >= 3.2 ? 'boss' : 'medium') : 'small';
    outbox.emit(
      SIM_EVENT.AUDIO_EXPLOSION,
      clamp((pos.x - kin.shipPos.x) / 18, -1, 1),
      pos.distanceTo(kin.shipPos),
      0,
      0,
      tier
    );
    if (big) {
      state.trauma = clamp(state.trauma + 0.72, 0, 1);
      outbox.emit(SIM_EVENT.HAPTIC_EXPLOSION);
    }
  }

  /** Spawns a cold steel-blue armor ricochet flash + oblique bouncing laser tracer (0 damage, 0 explosion audio). */
  function spawnRicochet(pos) {
    const f = fireballPool.acquire();
    f.group.position.copy(pos);
    f.group.scale.setScalar(0.32);
    f.group.visible = true;
    f.isRicochet = true;
    f.noShock = false;
    f.age = 0;
    f.life = 0.24;
    f.scale = 0.32;
    f.puffCount = 3;
    f.coreOpacity = 0.95;
    f.shockOpacity = 0.85;
    f.shockAge = 0;
    f.puffOpacity = 0.9;
    f.coreScale = 0.85;
    f.shockScale = 0.9;
    _mat4.lookAt(kin.camPos, pos, _up);
    f.shockQuat.setFromRotationMatrix(_mat4);
    emitPyroSparks?.(pos, 14, {
      speed: 26,
      upward: 6,
      life: 0.38,
      length: 0.85,
      width: 0.09,
      jitter: 0.15,
      hot: false,
    });
    for (let i = 0; i < f.puffs.length; i++) {
      const pf = f.puffs[i];
      if (i < f.puffCount) {
        pf.visible = true;
        pf.position.set(0, 0, 0);
        pf.scale = pf.userData.baseScale * 0.55;
        pf.rot = detFrac(f.poolIdx * 2.3 + i * 5.7) * Math.PI * 2;
        pf.rotVel = 0;
        pf.delay = 0;
        pf.drag = 1.6;
        pf.buoyancy = 0;
        pf.heat = 1.0;
        _vDir
          .set(nextVfxRandom(state) - 0.5, nextVfxRandom(state) * 0.8 + 0.1, nextVfxRandom(state) * 0.9 + 0.2)
          .normalize();
        pf.userData.vel.copy(_vDir).multiplyScalar(9 + nextVfxRandom(state) * 9);
      } else {
        pf.visible = false;
      }
    }

    const variant = boltVariants.ricochet;
    if (!variant) return;
    const p = projectilePool.acquire();
    p.mesh.geometry = variant.geo;
    p.mesh.material = variant.mat;
    p.currPos.copy(pos);
    p.prevPos.copy(pos);
    p.mesh.position.copy(pos);
    const side = nextVfxRandom(state) < 0.5 ? -1 : 1;
    p.vel.set(
      side * (55 + nextVfxRandom(state) * 65),
      24 + nextVfxRandom(state) * 72,
      96 + nextVfxRandom(state) * 54
    );
    _vDir.copy(p.vel).normalize();
    p.mesh.quaternion.setFromUnitVectors(_negZ, _vDir);
    p.mesh.visible = true;
    p.fromPlayer = false;
    p.isRicochet = true;
    p.homing = false;
    p.target = null;
    p.targetGenId = 0;
    p.damage = 0;
    p.life = 0.17;
    p.inScreen = true;
    p.lifeState = LIFE_STATE.ACTIVE_IN_SCREEN;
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
    resetEnemyDamageState(e, e.hp);
    e.age = 0;
    e.spawnIngress = true;
    e.patternOffset = patternOffset;
    e.pattern = pattern;
    e.fleeing = false;
    e.hitFlash = 0;
    e.fireTimer = 0.85 + nextGameplayRandom(state) * 0.9;
    e.inScreen = startZ >= -155 && startZ <= -2;
    e.lifeState = e.inScreen ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;
    if (state.runStats) state.runStats.enemiesSpawned++;
  }

  function spawnRing(x, y, z, isUpgrade = false) {
    const r = arenas.acquireRing(isUpgrade);
    r.currPos.set(x, y, z);
    r.prevPos.copy(r.currPos);
    r.mesh.position.copy(r.currPos);
    r.mesh.rotation.z = 0;
    r.mesh.visible = true;
    r.age = 0;
    r.spawnIngress = true;
    r.inScreen = z >= -170 && z <= 14;
    r.lifeState = r.inScreen ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;
    if (state.runStats) state.runStats.ringsSpawned++;
  }

  function spawnPlayerLaser() {
    _euler.set(kin.aimPitch, kin.aimYaw, 0, 'YXZ');
    _vDir.copy(_negZ).applyEuler(_euler).normalize();

    const offsets = resolveActiveLaserOffsets(state.weaponTier, state.shipDamage?.perf);
    const variant = state.weaponTier >= 3 ? boltVariants.hyper : boltVariants.single;
    const dmg = state.weaponTier >= 3 ? 16 : 12;
    _euler.set(0, 0, kin.bank || 0, 'YXZ');
    _qShip.setFromEuler(_euler).multiply(kin.currRollQuat);

    for (let i = 0; i < offsets.length; i++) {
      const p = projectilePool.acquire();
      p.mesh.geometry = variant.geo;
      p.mesh.material = variant.mat;
      _vA.copy(offsets[i]).applyQuaternion(_qShip);
      p.currPos.copy(kin.shipPos).add(_vA);
      p.prevPos.copy(p.currPos);
      p.mesh.position.copy(p.currPos);
      p.mesh.quaternion.setFromUnitVectors(_negZ, _vDir);
      p.mesh.visible = true;
      p.vel.copy(_vDir).multiplyScalar(198);
      p.fromPlayer = true;
      p.isRicochet = false;
      p.homing = false;
      p.target = null;
      p.targetGenId = 0;
      p.damage = dmg;
      p.life = 1.15;
      p.inScreen = true;
      p.lifeState = LIFE_STATE.ACTIVE_IN_SCREEN;
    }
    outbox.emit(SIM_EVENT.AUDIO_LASER, state.weaponTier, clamp(kin.shipPos.x / 18, -1, 1));
  }

  function spawnHomingBolt(targetObj) {
    if (!getStateCaps(state.fsm.current).canLock) return;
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
    p.isRicochet = false;
    p.homing = true;
    p.target = targetObj;
    p.targetGenId = targetObj ? targetObj.genId || 0 : 0;
    p.damage = 48;
    p.life = 2.2;
    p.inScreen = true;
    p.lifeState = LIFE_STATE.ACTIVE_IN_SCREEN;
    outbox.emit(SIM_EVENT.AUDIO_HOMING);
  }

  function releaseHomingLock() {
    const tgt = state.lockedTarget;
    if (
      getStateCaps(state.fsm.current).canLock &&
      tgt &&
      tgt.alive &&
      (tgt.genId || 0) === state.lockedTargetGen
    ) {
      spawnHomingBolt(tgt);
    }
    state.rmbHeld = false;
    state.rmbHoldTime = 0;
    state.lockedTarget = null;
    state.lockedTargetGen = 0;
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
    p.isRicochet = false;
    p.fromBoss = getStateCaps(state.fsm.current).phase === 2;
    p.homing = false;
    p.target = null;
    p.targetGenId = 0;
    p.damage = 11;
    p.life = 3.2;
    p.inScreen = true;
    p.lifeState = LIFE_STATE.ACTIVE_IN_SCREEN;
    if (!silent) {
      outbox.emit(
        SIM_EVENT.AUDIO_ENEMY_FIRE,
        clamp((fromPos.x - kin.shipPos.x) / 18, -0.85, 0.85),
        fromPos.distanceTo(kin.shipPos)
      );
    }
  }

  function damageBossArea(dmg) {
    if (!getStateCaps(state.fsm.current).bossVulnerable) return;
    const b = getActiveBoss();
    if (b.subPhase === 'A') {
      for (let i = 0; i < b.shieldGens.length; i++) {
        const gen = b.shieldGens[i];
        if (gen.alive) {
          gen.hp -= dmg;
          if (gen.hp <= 0) onDestroyGen?.(gen);
          break;
        }
      }
    } else if (b.subPhase === 'B') {
      b.coreHp -= dmg;
      if (b.coreHp <= 0) onBossVictory?.();
    }
  }

  function getDebrisBudget() {
    if (state.debrisBudgetMode === 'mobile') return resolveEnemyDebrisBudget('MOBILE', true);
    if (state.debrisBudgetMode === 'desktop') return resolveEnemyDebrisBudget('HIGH', false);
    return resolveEnemyDebrisBudget(settings?.preset, isCoarsePointer());
  }

  function acquireEnemyDebrisSlot(budget) {
    if (!debrisPool) return null;
    let enemyActive = 0;
    let oldestEnemySlot = null;
    let oldestAnySlot = null;
    for (let i = 0; i < debrisPool.activeCount; i++) {
      const slot = debrisPool.slots[debrisPool.activeIndices[i]];
      if (slot.isPlayerDebris) continue;
      enemyActive++;
      if (!oldestAnySlot || slot.age > oldestAnySlot.age) oldestAnySlot = slot;
      if (!slot.isBossDebris && (!oldestEnemySlot || slot.age > oldestEnemySlot.age)) oldestEnemySlot = slot;
    }
    const victim = oldestEnemySlot || oldestAnySlot;
    if (enemyActive >= budget.maxEnemyActive && victim) {
      debrisPool.releaseSlotIndex(victim.poolIdx);
    }
    return debrisPool.acquire();
  }

  function spawnEnemyDebrisChunk(
    geoKey,
    worldPos,
    worldQuat,
    scale,
    dirX,
    dirY,
    dirZ,
    speed,
    spin,
    rotY,
    rotZ,
    budget,
    opts = null
  ) {
    if (!debrisPool || !debrisGeos?.[geoKey]) return;
    const d = acquireEnemyDebrisSlot(budget);
    if (!d) return;
    const isBoss = Boolean(opts?.isBoss);
    d.mesh.geometry = debrisGeos[geoKey];
    d.currPos.copy(worldPos);
    d.prevPos.copy(worldPos);
    d.currQuat.copy(worldQuat);
    if (rotY || rotZ) {
      _euler.set(0, rotY || 0, rotZ || 0, 'YXZ');
      _qStep.setFromEuler(_euler);
      d.currQuat.multiply(_qStep);
    }
    d.prevQuat.copy(d.currQuat);
    d.mesh.position.copy(d.currPos);
    d.mesh.quaternion.copy(d.currQuat);
    d.scale = scale;
    d.baseScale = scale;
    d.mesh.scale.setScalar(scale);
    d.mesh.visible = true;
    d.isPlayerDebris = false;
    d.isBossDebris = isBoss;
    d.mass = opts?.mass ?? (isBoss ? 2.6 : 1.0);
    d.gravity = opts?.gravity ?? (isBoss ? 34.0 : 22.0);
    if (isBoss) {
      d.vel.set(
        dirX * speed + (nextVfxRandom(state) - 0.5) * 3.0,
        dirY * speed + 1.2 + nextVfxRandom(state) * 2.0,
        dirZ * speed + 4.5 + nextVfxRandom(state) * 3.5
      );
    } else {
      d.vel.set(
        dirX * speed + (nextVfxRandom(state) - 0.5) * 4.0,
        dirY * speed + 2.5 + nextVfxRandom(state) * 3.5,
        dirZ * speed + 10.0 + nextVfxRandom(state) * 6.0
      );
    }
    d.angVel.set(
      (nextVfxRandom(state) - 0.5) * spin * 1.4,
      (nextVfxRandom(state) - 0.5) * spin * 1.4,
      (nextVfxRandom(state) - 0.5) * spin
    );
    d.partId = geoKey;
    d.age = 0;
    d.life = opts?.life ?? (isBoss ? budget.bossDebrisLifeSec : budget.debrisLifeSec);
    d.sparkInterval = budget.sparkIntervalSec;
    d.sparkTimer = 0.09;
    d.splashed = false;
  }

  function spawnShearedEnemyParts(e, parts) {
    if (!parts || parts.length === 0) return;
    const budget = getDebrisBudget();
    const sc = e.baseScale || 1;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      _vA
        .set(p.anchor[0] * sc, p.anchor[1] * sc, p.anchor[2] * sc)
        .applyQuaternion(e.currQuat)
        .add(e.currPos);
      const sx = p.side || (i % 2 === 0 ? -1 : 1);
      spawnEnemyDebrisChunk(p.geoKey, _vA, e.currQuat, sc, sx * 0.9, 0.55, 0.3, 13, 8.5, p.rotY, p.rotZ, budget);
    }
    const panX = clamp((e.currPos.x - kin.shipPos.x) / 18, -0.85, 0.85);
    outbox.emit(SIM_EVENT.AUDIO_PART_SHEAR, panX, parts.length >= 2 ? 1 : 0);
  }

  function spawnBossSubpartDebris(worldPos, kind = 'gen', bossKey = 'bastion') {
    if (!debrisPool || !debrisGeos) return;
    const budget = getDebrisBudget();
    const qId = _qStep.identity();
    const prefix = bossKey === 'boa' || bossKey === 'goliath' ? bossKey : 'bastion';
    const heavyTurret = { isBoss: true, mass: 2.8, gravity: 34.0, life: budget.bossDebrisLifeSec };
    const heavyPart = { isBoss: true, mass: 2.4, gravity: 34.0, life: budget.bossDebrisLifeSec };
    if (kind === 'barbette') {
      spawnEnemyDebrisChunk(
        `${prefix}_barbette`,
        worldPos,
        qId,
        1.0,
        0.25,
        0.42,
        0.35,
        9.5,
        2.6,
        0,
        0,
        budget,
        heavyTurret
      );
      spawnEnemyDebrisChunk(
        `${prefix}_gen_core`,
        worldPos,
        qId,
        0.55,
        -0.65,
        0.36,
        0.3,
        10.5,
        3.4,
        0,
        0,
        budget,
        heavyPart
      );
      return;
    }
    if (kind === 'core') {
      spawnEnemyDebrisChunk(
        `${prefix}_gen_ring`,
        worldPos,
        qId,
        1.25,
        -0.75,
        0.46,
        0.35,
        12.0,
        2.8,
        0,
        0,
        budget,
        heavyTurret
      );
      spawnEnemyDebrisChunk(
        `${prefix}_gen_ring`,
        worldPos,
        qId,
        1.15,
        0.78,
        0.42,
        0.32,
        12.0,
        3.0,
        0,
        0,
        budget,
        heavyTurret
      );
      spawnEnemyDebrisChunk(
        `${prefix}_barbette`,
        worldPos,
        qId,
        1.1,
        -0.28,
        0.38,
        0.42,
        10.5,
        2.4,
        0,
        0,
        budget,
        heavyTurret
      );
      spawnEnemyDebrisChunk(
        `${prefix}_gen_core`,
        worldPos,
        qId,
        1.05,
        0.32,
        0.5,
        0.4,
        11.5,
        3.6,
        0,
        0,
        budget,
        heavyPart
      );
      if (budget.maxChunksPerKill >= 4) {
        spawnEnemyDebrisChunk(
          `${prefix}_barbette`,
          worldPos,
          qId,
          0.95,
          0.55,
          0.34,
          0.28,
          11.0,
          2.7,
          0,
          0,
          budget,
          heavyTurret
        );
      }
      return;
    }
    spawnEnemyDebrisChunk(
      `${prefix}_gen_ring`,
      worldPos,
      qId,
      1.0,
      0.18,
      0.48,
      0.3,
      10.5,
      3.0,
      0,
      0,
      budget,
      heavyTurret
    );
    spawnEnemyDebrisChunk(
      `${prefix}_gen_core`,
      worldPos,
      qId,
      1.0,
      -0.75,
      0.38,
      0.25,
      11.0,
      3.6,
      0,
      0,
      budget,
      heavyPart
    );
    if (budget.maxChunksPerKill >= 4) {
      spawnEnemyDebrisChunk(
        `${prefix}_gen_core`,
        worldPos,
        qId,
        0.72,
        0.72,
        0.34,
        0.35,
        10.5,
        3.8,
        0,
        0,
        budget,
        heavyPart
      );
    }
  }

  function startEnemyAgony(e, hitSide = 0) {
    beginEnemyAgony(e, hitSide);
    spawnFireball(e.currPos, 0.62, false);
    outbox.emit(
      SIM_EVENT.AUDIO_HIT,
      1,
      clamp((e.currPos.x - kin.shipPos.x) / 18, -0.85, 0.85),
      e.currPos.distanceTo(kin.shipPos)
    );
  }

  function emitEnemyDetonationSplash(e, pos, isHeavy) {
    const surfaceCraft = isSurfaceEnemy(e.kind);
    const waterY = e.floorY ?? (state.plateauY || 0);
    if (!surfaceCraft && pos.y > waterY + 3.4) return;
    const impactVy = Math.abs(e.agonyVelY || 0) > 1 ? Math.abs(e.agonyVelY) : surfaceCraft ? 14 : 18;
    const density = e.kind === 'frigate' ? 1.12 : isHeavy ? 1.08 : surfaceCraft ? 1.02 : 0.96;
    const fp = measureEnemyFootprint(e, pos, _fpScratch);
    emitWaterSplash(pos.x, waterY, pos.z, density, impactVy, fp.hx, fp.hz, e.kind || 'enemy');
  }

  function detonateEnemy(pool, e, cause = 'instant') {
    const budget = getDebrisBudget();
    const maxChunks = cause === 'nova' ? budget.maxChunksPerNova : budget.maxChunksPerKill;
    const chunks = collectEnemyDeathChunks(e, maxChunks);
    const sc = e.baseScale || 1;
    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      _vA
        .set(ch.anchor[0] * sc, ch.anchor[1] * sc, ch.anchor[2] * sc)
        .applyQuaternion(e.currQuat)
        .add(e.currPos);
      spawnEnemyDebrisChunk(
        ch.geoKey,
        _vA,
        e.currQuat,
        sc,
        ch.dir[0],
        ch.dir[1],
        ch.dir[2],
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
    const fbScale = e.kind === 'frigate' ? 2.2 : isHeavy ? 1.55 : cause === 'nova' ? 1.45 : 1.15;
    emitEnemyDetonationSplash(e, _vA, isHeavy);
    resetEnemyDamageState(e, e.maxHp);
    pool.releaseSlotIndex(e.poolIdx);
    spawnFireball(_vA, fbScale, e.kind === 'frigate', false, _vVel);
  }

  function findEnemyPool(e) {
    if (!e) return null;
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      if (enemyPoolList[pi].slots[e.poolIdx] === e) return enemyPoolList[pi];
    }
    return null;
  }

  function damageEnemyPart(e, partId, dmg = 25) {
    if (!e || !e.alive || e.dying) return [];
    e.hp = Math.max(1, e.hp - dmg);
    const sheared = applyEnemyPartHit(e, partId, dmg);
    if (sheared.length > 0) spawnShearedEnemyParts(e, sheared);
    return sheared.map((p) => p.id);
  }

  function shatterEnemy(e, mode = 'instant') {
    if (!e || !e.alive) return false;
    const pool = findEnemyPool(e);
    if (!pool) return false;
    if (mode === 'agony') {
      startEnemyAgony(e, 1);
      return true;
    }
    detonateEnemy(pool, e, mode);
    return true;
  }

  function damageEnemyPoolByNova(pool) {
    for (let i = pool.activeCount - 1; i >= 0; i--) {
      const e = pool.slots[pool.activeIndices[i]];
      if (e.dying || e.currPos.z <= -160) continue;
      e.hp -= 120;
      if (e.hp > 0) continue;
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
    _vC.copy(kin.shipPos).add(_vA.set(0, 0, -42));
    spawnFireball(_vC, 4.8, true, false, null, 1);

    for (let i = projectilePool.activeCount - 1; i >= 0; i--) {
      const p = projectilePool.slots[projectilePool.activeIndices[i]];
      if (!p.fromPlayer) projectilePool.releaseSlotIndex(p.poolIdx);
    }
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      damageEnemyPoolByNova(enemyPoolList[pi]);
    }
    if (caps.bossVulnerable && getActiveBoss().root.visible) damageBossArea(55);
  }

  function resolveJoltDir(shipCoord, hitCoord, phase) {
    if (hitCoord !== null) return shipCoord >= hitCoord ? 1 : -1;
    return Math.sin(phase) >= 0 ? 1 : -1;
  }

  function applyImpactFeedback(impactType, scale = 1.0, hitPos = null) {
    const spec = IMPACT_SPEC[impactType] || IMPACT_SPEC.projectile;
    state.trauma = clamp(state.trauma + spec.trauma * scale, 0, 1);
    if (kin.shipJolt) {
      const mag = spec.jolt * scale;
      const sx = resolveJoltDir(kin.shipPos.x, hitPos ? hitPos.x : null, state.simTime * 37);
      const sy = resolveJoltDir(kin.shipPos.y, hitPos ? hitPos.y : null, state.simTime * 29);
      kin.shipJolt.x = clamp(kin.shipJolt.x + sx * mag, -0.5, 0.5);
      kin.shipJolt.y = clamp(kin.shipJolt.y + sy * mag * 0.85, -0.5, 0.5);
    }
    outbox.emit(spec.haptic);
  }

  function handleInvulnOrDeflect(isTerrain, kind, hitPos) {
    if (isPhaseInvulnerable(state) || state.invulnTimer > 5) return true;
    const canDeflect = kind === 'projectile' || kind === 'boss_bolt';
    if (!isTerrain && canDeflect && state.rollTimer > 0) {
      state.rollDeflectFlash = 0.18;
      outbox.emit(SIM_EVENT.AUDIO_DEFLECT);
      spawnRicochet(hitPos || kin.shipPos);
      state.trauma = clamp(state.trauma + 0.18, 0, 1);
      outbox.emit(SIM_EVENT.HAPTIC_LOCK);
      return true;
    }
    if (isTerrain && state.terrainInvulnTimer > 0) {
      applyImpactFeedback('terrain', 0.35, hitPos);
      return true;
    }
    if (!isTerrain && state.invulnTimer > 0) {
      applyImpactFeedback(kind, 0.5, hitPos);
      return true;
    }
    return false;
  }

  let nextImpactKind = null;
  let nextImpactPartId = null;
  let nextImpactObsClass = null;
  const nextImpactPos = new THREE.Vector3();
  let hasNextImpactPos = false;

  function setNextImpact(kind, pos = null) {
    nextImpactKind = kind;
    hasNextImpactPos = Boolean(pos);
    if (pos) nextImpactPos.copy(pos);
  }

  function setNextMeta(partId = null, obsClass = null) {
    nextImpactPartId = partId;
    nextImpactObsClass = obsClass;
  }

  function computePartWorldPos(partId, out) {
    const spec = SHIP_PART_SPECS[partId];
    if (!spec) return out.copy(kin.shipPos);
    _qShip.copy(kin.currAttitudeQuat).multiply(kin.currRollQuat);
    return out
      .set(spec.anchor[0] * ARWING_SCALE, spec.anchor[1] * ARWING_SCALE, spec.anchor[2] * ARWING_SCALE)
      .applyQuaternion(_qShip)
      .add(kin.shipPos);
  }

  function spawnShipDebris(partId, burstScale = 1.0) {
    if (!debrisPool || !debrisGeos?.[partId]) return;
    const spec = SHIP_PART_SPECS[partId];
    const d = debrisPool.acquire();
    d.mesh.geometry = debrisGeos[partId];
    computePartWorldPos(partId, d.currPos);
    d.prevPos.copy(d.currPos);
    d.currQuat.copy(kin.currAttitudeQuat).multiply(kin.currRollQuat);
    d.prevQuat.copy(d.currQuat);
    d.mesh.position.copy(d.currPos);
    d.mesh.quaternion.copy(d.currQuat);
    d.scale = 1;
    d.baseScale = 1;
    d.mass = 1.0;
    d.gravity = 22.0;
    d.mesh.scale.setScalar(1);
    d.mesh.visible = true;
    d.isPlayerDebris = true;
    d.isBossDebris = false;
    const side = spec?.side || (nextVfxRandom(state) < 0.5 ? -1 : 1);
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
    d.partId = partId;
    d.age = 0;
    d.life = 2.2;
    d.sparkInterval = 0.14;
    d.sparkTimer = 0.08;
    d.splashed = false;
  }

  function resolveShearComms(detachedIds, parts) {
    const first = detachedIds[0];
    const sideLabel = SHIP_PART_SPECS[first]?.side < 0 ? 'Port' : 'Starboard';
    if (parts.gdiff_l.detached && parts.gdiff_r.detached) {
      return {
        speaker: 'PEPPY // VETERAN',
        text: 'Both G-Diffusers offline! Counter-steer and hit a G-Ring!',
        color: '#ff4c65',
        pitch: 280,
      };
    }
    if (first === 'gdiff_l' || first === 'gdiff_r') {
      return {
        speaker: 'SLIPPY // TECH',
        text: `${sideLabel} G-Diffuser sheared! Boost and side cannon degraded!`,
        color: '#ffbe4d',
        pitch: 460,
      };
    }
    if (parts.wing_inner_l.detached && parts.wing_inner_r.detached) {
      return {
        speaker: 'FALCO // ACE',
        text: 'Both wings gone, Fox! Grab a G-Ring for field repair!',
        color: '#ffbe4d',
        pitch: 380,
      };
    }
    if (first === 'wing_inner_l' || first === 'wing_inner_r') {
      return {
        speaker: 'SLIPPY // TECH',
        text: `${sideLabel} wing sheared off! Watch the lateral drift!`,
        color: '#ffbe4d',
        pitch: 460,
      };
    }
    return {
      speaker: 'FALCO // ACE',
      text: `${sideLabel} wingtip ripped off! Keep her steady!`,
      color: '#57e6ff',
      pitch: 380,
    };
  }

  function syncDetachedParts(detachedIds) {
    for (let i = 0; i < detachedIds.length; i++) {
      const id = detachedIds[i];
      physicsEngine?.setShipPartActive?.(id, false);
      spawnShipDebris(id, 1.0);
      computePartWorldPos(id, _vA);
      spawnFireball(_vA, i === 0 ? 0.36 : 0.22, false, i > 0);
    }
    const primary = detachedIds[0];
    const panX = (SHIP_PART_SPECS[primary]?.side || 0) * 0.72;
    const heavy = detachedIds.length >= 2 || primary === 'gdiff_l' || primary === 'gdiff_r' ? 1 : 0;
    outbox.emit(SIM_EVENT.AUDIO_PART_SHEAR, panX, heavy);
    outbox.emit(SIM_EVENT.HAPTIC_SHEAR);
    const ds = state.shipDamage;
    if (ds && ds.commsCooldown <= 0 && !getStateCaps(state.fsm.current).ended) {
      ds.commsCooldown = 5.5;
      const msg = resolveShearComms(detachedIds, ds.parts);
      outbox.emit(SIM_EVENT.COMMS_PUSH, msg.pitch, 3.2, 0, 0, msg.speaker, msg.text, msg.color);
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

  function emitDebrisWaterSplash(d, waterY) {
    d.splashed = true;
    const density = d.isBossDebris ? 1.28 : d.isPlayerDebris ? 0.96 : 0.85;
    const fp = measureDebrisFootprint(d, _fpScratch);
    const tag = d.isPlayerDebris ? 'arwing_debris' : d.partId || 'debris';
    emitWaterSplash(d.currPos.x, waterY, d.currPos.z, density, Math.abs(d.vel.y), fp.hx, fp.hz, tag);
  }

  function applyDebrisWaterEntry(d, waterY) {
    emitDebrisWaterSplash(d, waterY);
    const heavy = d.isBossDebris;
    d.vel.y *= heavy ? 0.4 : 0.24;
    d.vel.x *= heavy ? 0.62 : 0.48;
    d.vel.z *= heavy ? 0.68 : 0.55;
    d.angVel.multiplyScalar(heavy ? 0.48 : 0.36);
  }

  function emitDebrisTrailVfx(d) {
    d.sparkTimer = d.sparkInterval || 0.14;
    spawnFireball(d.currPos, 0.14, false, true);
    emitPyroSmoke?.(d.currPos, {
      size: d.isBossDebris ? 1.15 : 0.65,
      growRate: 1.85,
      life: 0.95,
      heat: 0.32,
      alphaMul: 0.66,
      vy: 2.6,
      spread: 1.4,
    });
  }

  function stepSingleDebris(d, dt, waterY, floorY, scrollZ, level, jMix) {
    d.age += dt;
    const overWater = isOverWater(d.currPos.x, d.currPos.z - scrollZ, level, jMix);
    const inWater = overWater && d.currPos.y < waterY;
    const airGravity = d.gravity || 22.0;
    const subGravity = d.isBossDebris ? 9.5 : 4.8;
    d.vel.y -= (inWater ? subGravity : airGravity) * dt;
    if (inWater) {
      const drag = Math.max(0, 1 - (d.isBossDebris ? 1.25 : 1.85) * dt);
      d.vel.x *= drag;
      d.vel.z *= drag;
    }
    d.currPos.addScaledVector(d.vel, dt);
    if (!overWater && d.currPos.y <= waterY) {
      d.currPos.y = waterY;
      d.vel.multiplyScalar(0.2);
      d.angVel.multiplyScalar(0.3);
      d.age = Math.max(d.age, d.life - 0.28);
    }
    _euler.set(d.angVel.x * dt, d.angVel.y * dt, d.angVel.z * dt, 'YXZ');
    _qStep.setFromEuler(_euler);
    d.currQuat.multiply(_qStep).normalize();
    if (!d.splashed && overWater && d.currPos.y <= waterY) {
      applyDebrisWaterEntry(d, waterY);
    }
    d.sparkTimer -= dt;
    if (!inWater && d.sparkTimer <= 0 && d.age < 1.1) emitDebrisTrailVfx(d);
    const rem = d.life - d.age;
    if (!inWater && rem > 0 && rem < 0.25) {
      d.scale = (d.baseScale || 1) * clamp(rem / 0.25, 0.02, 1);
    }
    if (d.age >= d.life || d.currPos.y < floorY || d.currPos.z > 28) {
      debrisPool.releaseSlotIndex(d.poolIdx);
    }
  }

  function stepDebris(dt) {
    if (!debrisPool) return;
    const waterY = state.plateauY || 0;
    const floorY = waterY - 4.3;
    const scrollZ = state.worldScrollZ || 0;
    const level = state.level || 1;
    const jMix = state.jungleMix || 0;
    for (let i = debrisPool.activeCount - 1; i >= 0; i--) {
      stepSingleDebris(debrisPool.slots[debrisPool.activeIndices[i]], dt, waterY, floorY, scrollZ, level, jMix);
    }
  }

  function emitDamagedPartVfx(id, isBrokenSeam) {
    computePartWorldPos(id, _vA);
    spawnFireball(_vA, isBrokenSeam ? 0.15 : 0.11, false, true);
    emitPyroSmoke?.(_vA, {
      size: isBrokenSeam ? 0.62 : 0.44,
      growRate: 1.9,
      life: 0.72,
      heat: isBrokenSeam ? 0.42 : 0.18,
      alphaMul: 0.62,
      vy: 1.4,
      vz: 8.5,
      spread: 0.9,
    });
    emitPyroSparks?.(_vA, isBrokenSeam ? 6 : 3, {
      speed: 14,
      upward: 2,
      life: 0.32,
      length: 0.52,
      width: 0.08,
      hot: true,
    });
  }

  function stepAirframeDamageVfx(dt) {
    const ds = state.shipDamage;
    if (!ds || (ds.perf.detachedCount === 0 && ds.perf.integrityPct > 65)) return;
    damageVfxTimer -= dt;
    if (damageVfxTimer > 0) return;
    damageVfxTimer = 0.28;
    const parts = ds.parts;
    for (let i = 0; i < REPAIR_PRIORITY_ORDER.length; i++) {
      const id = REPAIR_PRIORITY_ORDER[i];
      const rec = parts[id];
      const parent = SHIP_PART_SPECS[id].parent;
      const isBrokenSeam = rec.detached && (!parent || !parts[parent]?.detached);
      const isCritAttached = !rec.detached && rec.hp / rec.maxHp < 0.4;
      if (isBrokenSeam || isCritAttached) {
        emitDamagedPartVfx(id, isBrokenSeam);
        return;
      }
    }
  }

  function damageShipPart(partId, amount, impactType = 'terrain', obsClass = null, hitPos = null) {
    if (!state.shipDamage) return [];
    const hitSide = hitPos ? Math.sign(hitPos.x - kin.shipPos.x) : 0;
    const detached = applyShipPartDamage(state.shipDamage, {
      partId,
      amount,
      impactType,
      obsClass,
      worldSpeed: state.worldSpeed,
      shieldPct: state.shield,
      simTime: state.simTime,
      hitSide,
    });
    if (detached.length > 0) syncDetachedParts(detached);
    return detached;
  }

  function repairShipPartsAction(reattachCount = 1, hpRestore = 40) {
    if (!state.shipDamage) return [];
    const repaired = repairShipParts(state.shipDamage, reattachCount, hpRestore);
    for (let i = 0; i < repaired.length; i++) {
      physicsEngine?.setShipPartActive?.(repaired[i], true);
    }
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
    state.fireHeld = false;
    state.fireHoldTime = 0;
    state.rmbHeld = false;
    state.rmbHoldTime = 0;
    state.lockedTarget = null;
    state.lockedTargetGen = 0;
    state.rollTimer = 0;
    state.rollBufferTimer = 0;
    state.bankTapTimer = 0;
    state.bankTapDir = 0;
    state.rollDeflectFlash = 0;
    state.trauma = 1.0;
    outbox.emit(SIM_EVENT.AUDIO_SILENCE_ENGINE);
    outbox.emit(SIM_EVENT.HAPTIC_EXPLOSION);
    _vA.copy(kin.shipPos).add(_vC.set(1.1, 0.2, 1.6));
    spawnFireball(_vA, 0.28, false);
    outbox.emit(
      SIM_EVENT.COMMS_PUSH,
      180,
      2.4,
      0,
      0,
      'FOX // CRITICAL',
      'G-Diffuser destroyed! Losing altitude — ejecting!',
      '#ff4c65'
    );
    fsm.dispatch(GAME_EVENT.SHIELD_DEPLETED);
  }

  function damagePlayer(amount, isTerrain = false, impactType = null, hitPos = null, impactScale = 1.0) {
    if (getStateCaps(state.fsm.current).ended) return false;
    const kind = impactType || nextImpactKind || (isTerrain ? 'terrain' : 'projectile');
    const pos = hitPos || (hasNextImpactPos ? nextImpactPos : null);
    const partId = nextImpactPartId || physicsEngine?.getLastHitPart?.()?.id || 'core';
    const obsClass = nextImpactObsClass;
    nextImpactKind = null;
    nextImpactPartId = null;
    nextImpactObsClass = null;
    hasNextImpactPos = false;
    if (handleInvulnOrDeflect(isTerrain, kind, pos)) return false;

    if (isTerrain) state.terrainInvulnTimer = 0.22;
    else state.invulnTimer = 0.65;

    state.shield = Math.max(0, state.shield - amount);
    if (state.runStats && state.shield < state.runStats.minShield) {
      state.runStats.minShield = state.shield;
    }
    damageShipPart(partId, amount, kind, obsClass, pos);
    applyImpactFeedback(kind, impactScale, pos);
    if (kind === 'terrain' && impactScale >= 0.4) spawnFireball(kin.shipPos, 0.72 * impactScale, false);
    state.damageFlashTimer = 0.14;
    outbox.emit(SIM_EVENT.DAMAGE_VIGNETTE, 1);
    outbox.emit(SIM_EVENT.AUDIO_DAMAGE);

    if (state.shield <= 0) triggerPlayerDeath();
    return true;
  }
  damagePlayer.setNext = setNextImpact;
  damagePlayer.setNextMeta = setNextMeta;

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
    const activeBoss = getActiveBoss();
    if (best || !caps.bossVulnerable || !activeBoss.root.visible) return best;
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
    if (state.reticleHitTimer > 0) state.reticleHitTimer = Math.max(0, state.reticleHitTimer - dt);
    if (!getStateCaps(state.fsm.current).canFire) {
      state.lockedTarget = null;
      state.lockedTargetGen = 0;
      state.rmbHoldTime = 0;
      return;
    }
    if (state.fireHeld || state.autoFire) {
      state.fireHoldTime += dt;
      if (state.fireCooldown <= 0) {
        spawnPlayerLaser();
        state.fireCooldown = 0.105;
      }
    }
    if (state.rmbHeld) {
      state.rmbHoldTime += dt;
      const lockChargeSec = state.shipDamage?.perf?.lockChargeSec ?? 0.22;
      if (state.rmbHoldTime >= lockChargeSec && !state.lockedTarget) {
        const best = findLockTarget();
        if (best) {
          state.lockedTarget = best;
          state.lockedTargetGen = best.genId || 0;
          outbox.emit(SIM_EVENT.AUDIO_LOCK_CHIRP);
          outbox.emit(SIM_EVENT.HAPTIC_LOCK);
        }
      }
    }
  }

  function stepFleeingEnemy(pool, e, dt) {
    e.currPos.z += Math.max(state.worldSpeed * 1.8, 120) * dt;
    e.currPos.y += 14 * dt;
    e.inScreen = e.currPos.z >= -155 && e.currPos.z <= -2;
    if (e.currPos.z > 14) pool.releaseSlotIndex(e.poolIdx);
  }

  function stepDyingEnemy(pool, e, dt) {
    const res = stepEnemyAgony(e, dt, e.floorY || 0);
    _euler.set(e.agonyPitch, 0, e.agonyRoll, 'YXZ');
    e.currQuat.setFromEuler(_euler);
    if (res.spark) {
      spawnFireball(e.currPos, 0.24, false, true);
      emitPyroSmoke?.(e.currPos, {
        size: (e.baseScale || 1) * 0.9,
        growRate: 2.0,
        life: 1.05,
        heat: 0.45,
        alphaMul: 0.72,
        vy: 3.4,
        spread: 1.8,
      });
    }
    if (res.midShed) spawnShearedEnemyParts(e, shedOneAgonyPart(e));
    if (res.detonate) detonateEnemy(pool, e, 'agony_end');
  }

  function stepAliveEnemyKinematics(e, dt) {
    if (state.level === 3 && state.fsm.activePhase === 1) {
      const localFloorY = getWaterfallFloorY(e.currPos.z);
      e.floorY = localFloorY;
      if (isSurfaceEnemy(e.kind) && e.pattern !== 'caiman_stalk') {
        const tgtY = getSurfaceEnemyY(e.kind, localFloorY);
        e.currPos.y = lerp(e.currPos.y, tgtY, 1 - Math.exp(-6.5 * dt));
      }
    }
    const prevX = e.currPos.x;
    e.prevSpiderLift = e.spiderLift || 0;
    stepEnemyMotion(e, dt);
    if (e.kind === 'wasp') {
      e.prevWingFlap = e.wingFlap ?? 0;
      e.wingFlap = computeEnemyWingFlap(e, state.simTime);
    }
    const bankZ = clamp(-((e.currPos.x - prevX) / dt) * 0.045 + (e.rollBias || 0), -0.95, 0.95);
    _euler.set(e.animPitch || 0, 0, bankZ, 'YXZ');
    e.currQuat.setFromEuler(_euler);
  }

  function stepSingleEnemy(pool, e, dt) {
    e.age += dt;
    if (e.hitFlash > 0) e.hitFlash = Math.max(0, e.hitFlash - dt);
    if (e.dying) {
      stepDyingEnemy(pool, e, dt);
      return;
    }
    if (e.fleeing) {
      stepFleeingEnemy(pool, e, dt);
      return;
    }
    stepAliveEnemyKinematics(e, dt);

    const inScr = e.currPos.z >= -155 && e.currPos.z <= -2 && Math.abs(e.currPos.x) <= 30;
    e.inScreen = inScr;
    e.lifeState = inScr ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;

    e.fireTimer -= dt;
    if (e.fireTimer <= 0 && inScr && e.currPos.z < -12) {
      fireEnemyAttack(e, kin.shipPos, spawnEnemyBolt);
      if (e.fireRateMul && e.fireRateMul !== 1) e.fireTimer *= e.fireRateMul;
    }
    if (physicsEngine.intersectsEnemyPlayer(e)) {
      setNextImpact('enemy', e.currPos);
      damagePlayer(18);
      detonateEnemy(pool, e, 'ram');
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
    const rx = r.currPos.x;
    const ry = r.currPos.y;
    const rz = r.currPos.z;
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
        outbox.emit(
          SIM_EVENT.COMMS_PUSH,
          460,
          2.6,
          0,
          0,
          'SLIPPY // TECH',
          `Field repair complete! ${repaired.length > 1 ? 'Airframe assemblies' : 'Wing assembly'} back online!`,
          '#44f59a'
        );
      }
      return;
    }
    state.weaponTier++;
    outbox.emit(SIM_EVENT.AUDIO_RING_CHIME, 1);
    outbox.emit(
      SIM_EVENT.COMMS_PUSH,
      460,
      3.0,
      0,
      0,
      'SLIPPY // TECH',
      `Laser upgraded to ${state.weaponTier === 2 ? 'TWIN' : 'HYPER LASER'}!`,
      '#44f59a'
    );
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

  function steerHomingProjectile(p, dt) {
    if (!p.homing || !p.target || !p.target.alive || (p.target.genId || 0) !== p.targetGenId) return;
    const b = getActiveBoss();
    if (p.target.isBossGen) {
      const anchor = p.target.gen.dome || p.target.gen.group;
      anchor.getWorldPosition(_vA);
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
      if (p.isRicochet) continue;
      let consumed = false;
      if (p.fromPlayer) consumed = hitEnemies?.(p) || hitBoss?.(p);
      else if (physicsEngine.intersectsEnemyBoltPlayer(p)) {
        consumed = true;
        damagePlayer(p.damage, false, p.fromBoss ? 'boss_bolt' : 'projectile', p.currPos);
      }
      if (consumed) projectilePool.releaseSlotIndex(p.poolIdx);
    }
  }

  function stepFireballPuffs(f, u, dt) {
    const life = Math.max(0.001, f.life || 0.85);
    const ric = Boolean(f.isRicochet);
    for (let pi = 0; pi < f.puffCount; pi++) {
      const pf = f.puffs[pi];
      if (!pf.visible) continue;
      const delay = pf.delay || 0;
      if (f.age < delay) continue;
      const vel = pf.userData.vel;
      const drag = pf.drag || 2.5;
      vel.multiplyScalar(Math.exp(-drag * dt));
      if (!ric) vel.y += (pf.buoyancy || 1.6) * dt;
      pf.position.addScaledVector(vel, dt);
      pf.rot = (pf.rot || 0) + (pf.rotVel || 0) * dt;
      const pfU = clamp((f.age - delay) / Math.max(0.05, life - delay), 0, 1);
      pf.scale = ric
        ? pf.userData.baseScale * 0.55 * (1 + u * 0.9)
        : pf.userData.baseScale * (0.62 + Math.pow(pfU, 0.52) * 1.95);
    }
  }

  function stepFireballs(dt) {
    const scrollDriftZ = (state.worldSpeed || 0) * dt * 0.22;
    for (let i = fireballPool.activeCount - 1; i >= 0; i--) {
      const f = fireballPool.slots[fireballPool.activeIndices[i]];
      f.age += dt;
      const u = clamp(f.age / f.life, 0, 1);
      if (!f.isRicochet && scrollDriftZ > 0) {
        f.group.position.z += scrollDriftZ;
      }
      // Sharp punchy initial flash (peaks 0..140ms) + thin expanding Gaussian shockwave
      f.coreScale = 0.72 + Math.pow(u, 0.45) * (f.noShock ? 0.65 : 1.75);
      f.coreOpacity = f.isRicochet ? 1 - u : Math.exp(-u * 6.8) * (f.noShock ? 0.72 : 1.0);
      const shockU = clamp(u / 0.45, 0, 1);
      f.shockAge = shockU;
      f.shockScale = 1.2 + Math.pow(shockU, 0.58) * 3.8;
      f.shockOpacity = f.noShock ? 0 : Math.pow(1 - shockU, 1.85) * 0.9;
      f.puffOpacity = (1 - u) * 0.9;
      stepFireballPuffs(f, u, dt);
      if (u >= 1) fireballPool.releaseSlotIndex(f.poolIdx);
    }
  }

  function resetInternalState() {
    damageVfxTimer = 0;
    lastSplashAudioAt = -10;
    lastBlastSplashAt = -10;
    nextImpactKind = null;
    nextImpactPartId = null;
    nextImpactObsClass = null;
    hasNextImpactPos = false;
    bossGenProxy.gen = null;
  }

  function getDamageVfxTimer() {
    return damageVfxTimer;
  }

  function setDamageVfxTimer(val) {
    damageVfxTimer = Number.isFinite(val) ? val : 0;
  }

  return {
    resetInternalState,
    getDamageVfxTimer,
    setDamageVfxTimer,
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
