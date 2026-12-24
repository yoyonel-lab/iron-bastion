// @ts-check
/**
 * Player/enemy projectile spawning, homing lock-on acquisition, steering, and culling.
 * @module gameplay/combatProjectiles
 */
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { LIFE_STATE } from '../core/arena.js';
import { SIM_EVENT } from '../core/outbox.js';
import { getStateCaps } from '../core/gameFsm.js';
import { ARWING_ANCHORS, ARWING_SCALE } from '../core/worldSpecs.js';

/** Player primary laser velocity, cooldown, lifetime, and damage tiers. */
const PLAYER_LASER_SPEED = 198;
const PLAYER_LASER_LIFE_SEC = 1.15;
const PLAYER_LASER_COOLDOWN_SEC = 0.105;
const PLAYER_LASER_DAMAGE_BASE = 12;
const PLAYER_LASER_DAMAGE_HYPER = 16;
/** Homing lock-on bolt speed, steering rate, damage, lifetime, and lock thresholds. */
const HOMING_BOLT_SPEED = 135;
const HOMING_STEER_SPEED = 145;
const HOMING_BOLT_DAMAGE = 48;
const HOMING_BOLT_LIFE_SEC = 2.2;
const HOMING_TURN_RATE = 9.5;
const LOCK_SEARCH_MAX_DIST_XY = 34;
const DEFAULT_LOCK_CHARGE_SEC = 0.22;
/** Default enemy projectile damage and lifetime, plus corridor Z culling bounds. */
const ENEMY_BOLT_DAMAGE = 11;
const ENEMY_BOLT_LIFE_SEC = 3.2;
const PROJECTILE_DESPAWN_MAX_Z = 16;
const PROJECTILE_DESPAWN_MIN_Z = -200;
/** Audio stereo pan normalization width and cap. */
const PAN_HALF_WIDTH = 18;
const MAX_AUDIO_PAN = 0.85;

const _vA = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _qShip = new THREE.Quaternion();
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

/**
 * Projectile subsystem API.
 * @typedef {Object} CombatProjectiles
 * @property {(h: { resolvePlayerHitEnemies: (p: any) => boolean, resolvePlayerHitBoss: (p: any) => boolean }) => void} bindProjectileHooks
 * @property {() => void} spawnPlayerLaser
 * @property {(targetObj: Record<string, any> | null) => void} spawnHomingBolt
 * @property {() => void} releaseHomingLock
 * @property {(fromPos: THREE.Vector3, dirVec: THREE.Vector3, speed?: number, silent?: boolean) => void} spawnEnemyBolt
 * @property {(dt: number) => void} stepWeaponsAndLock
 * @property {(dt: number) => void} stepProjectiles
 * @property {() => void} resetProjectileState
 */

/**
 * Acquires and initializes a pooled bolt slot with geometry, material, pose, and combat metadata.
 * @param {Record<string, any>} projectilePool Arena projectile pool.
 * @param {{ geo: THREE.BufferGeometry, mat: THREE.Material }} v Bolt mesh variant.
 * @param {THREE.Vector3} pos Spawn world position.
 * @param {boolean} fromPlayer `true` for player bolts, `false` for enemy/ricochet bolts.
 * @param {boolean} isRicochet Cosmetic armor-deflection bolt (skips collision checks).
 * @param {boolean} homing Whether bolt steers toward `target`.
 * @param {Record<string, any> | null} target Locked target slot or boss proxy.
 * @param {number} damage Damage dealt on hit.
 * @param {number} life Lifetime in seconds.
 * @returns {Record<string, any>} Initialized projectile pool slot.
 */
export function acquireBolt(projectilePool, v, pos, fromPlayer, isRicochet, homing, target, damage, life) {
  const p = projectilePool.acquire();
  p.mesh.geometry = v.geo;
  p.mesh.material = v.mat;
  p.currPos.copy(pos);
  p.prevPos.copy(pos);
  p.mesh.position.copy(pos);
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

/**
 * Creates the weapons, lock-on targeting, and projectile stepping subsystem.
 * @param {{ state: Record<string, any>, kin: Record<string, any>, arenas: Record<string, any>, outbox: Record<string, any>, physicsEngine: Record<string, any>, getActiveBoss: () => any, damagePlayer: import('./combatPlayerDamage.js').DamagePlayerFn }} cfg
 * @returns {CombatProjectiles}
 */
export function createCombatProjectiles({
  state,
  kin,
  arenas,
  outbox,
  physicsEngine,
  getActiveBoss,
  damagePlayer,
}) {
  const { projectilePool, boltVariants, enemyPoolList } = arenas;
  const bossGenProxy = { isBossGen: true, gen: null, currPos: new THREE.Vector3(), alive: true, genId: 1 };
  const bossCoreProxy = { isBossCore: true, currPos: new THREE.Vector3(), alive: true, genId: 1 };
  let hitEnemies = null;
  let hitBoss = null;

  const pan = (x, cap = MAX_AUDIO_PAN) => clamp((x - kin.shipPos.x) / PAN_HALF_WIDTH, -cap, cap);

  function bindProjectileHooks(h) {
    hitEnemies = h.resolvePlayerHitEnemies;
    hitBoss = h.resolvePlayerHitBoss;
  }

  function spawnPlayerLaser() {
    _vDir
      .copy(_negZ)
      .applyEuler(_euler.set(kin.aimPitch, kin.aimYaw, 0, 'YXZ'))
      .normalize();
    const offsets = laserOffsets(state.weaponTier, state.shipDamage?.perf);
    const v = state.weaponTier >= 3 ? boltVariants.hyper : boltVariants.single;
    const dmg = state.weaponTier >= 3 ? PLAYER_LASER_DAMAGE_HYPER : PLAYER_LASER_DAMAGE_BASE;
    _qShip.setFromEuler(_euler.set(0, 0, kin.bank || 0, 'YXZ')).multiply(kin.currRollQuat);
    for (let i = 0; i < offsets.length; i++) {
      const p = acquireBolt(
        projectilePool,
        v,
        _vA.copy(offsets[i]).applyQuaternion(_qShip).add(kin.shipPos),
        true,
        false,
        false,
        null,
        dmg,
        PLAYER_LASER_LIFE_SEC
      );
      p.mesh.quaternion.setFromUnitVectors(_negZ, _vDir);
      p.vel.copy(_vDir).multiplyScalar(PLAYER_LASER_SPEED);
    }
    outbox.emit(SIM_EVENT.AUDIO_LASER, state.weaponTier, clamp(kin.shipPos.x / PAN_HALF_WIDTH, -1, 1));
  }

  function spawnHomingBolt(targetObj) {
    if (!getStateCaps(state.fsm.current).canLock) return;
    const p = acquireBolt(
      projectilePool,
      boltVariants.homing,
      _vA.copy(kin.shipPos).add(_vC.set(0, -0.2, -2.6)),
      true,
      false,
      true,
      targetObj,
      HOMING_BOLT_DAMAGE,
      HOMING_BOLT_LIFE_SEC
    );
    p.mesh.quaternion.identity();
    p.vel.set(0, 0, -HOMING_BOLT_SPEED);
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
    const p = acquireBolt(
      projectilePool,
      boltVariants.enemy,
      fromPos,
      false,
      false,
      false,
      null,
      ENEMY_BOLT_DAMAGE,
      ENEMY_BOLT_LIFE_SEC
    );
    p.mesh.quaternion.identity();
    p.vel.copy(dirVec).normalize().multiplyScalar(speed);
    p.fromBoss = getStateCaps(state.fsm.current).phase === 2;
    if (!silent) outbox.emit(SIM_EVENT.AUDIO_ENEMY_FIRE, pan(fromPos.x), fromPos.distanceTo(kin.shipPos));
  }

  function findClosestScreenEnemy() {
    let best = null;
    let bestScore = LOCK_SEARCH_MAX_DIST_XY;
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
      if (aliveGen) {
        if (bossGenProxy.gen !== aliveGen) {
          bossGenProxy.gen = aliveGen;
          bossGenProxy.genId++;
        }
        return bossGenProxy;
      }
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
        state.fireCooldown = PLAYER_LASER_COOLDOWN_SEC;
      }
    }
    if (!state.rmbHeld) return;
    state.rmbHoldTime += dt;
    if (
      state.rmbHoldTime >= (state.shipDamage?.perf?.lockChargeSec ?? DEFAULT_LOCK_CHARGE_SEC) &&
      !state.lockedTarget
    ) {
      const best = findLockTarget();
      if (best) {
        state.lockedTarget = best;
        state.lockedTargetGen = best.genId || 0;
        outbox.emit(SIM_EVENT.AUDIO_LOCK_CHIRP);
        outbox.emit(SIM_EVENT.HAPTIC_LOCK);
      }
    }
  }

  function steerHoming(p, dt) {
    if (!p.homing || !p.target?.alive || (p.target.genId || 0) !== p.targetGenId) return;
    if (p.target.isBossGen || p.target.isBossCore) {
      const b = getActiveBoss();
      if (p.target.isBossGen) {
        if (b.subPhase !== 'A' || !p.target.gen?.alive) return;
        (p.target.gen.dome || p.target.gen.group).getWorldPosition(_vA);
      } else {
        if (b.subPhase !== 'B') return;
        b.bridgeCoreGroup.getWorldPosition(_vA);
      }
    } else _vA.copy(p.target.currPos);
    p.vel.lerp(
      _vA.sub(p.currPos).normalize().multiplyScalar(HOMING_STEER_SPEED),
      1 - Math.exp(-HOMING_TURN_RATE * dt)
    );
  }

  function stepProjectiles(dt) {
    for (let i = projectilePool.activeCount - 1; i >= 0; i--) {
      const p = projectilePool.slots[projectilePool.activeIndices[i]];
      if (
        (p.life -= dt) <= 0 ||
        p.currPos.z > PROJECTILE_DESPAWN_MAX_Z ||
        p.currPos.z < PROJECTILE_DESPAWN_MIN_Z
      ) {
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

  return {
    bindProjectileHooks,
    spawnPlayerLaser,
    spawnHomingBolt,
    releaseHomingLock,
    spawnEnemyBolt,
    stepWeaponsAndLock,
    stepProjectiles,
    resetProjectileState() {
      bossGenProxy.gen = null;
      bossGenProxy.genId++;
      bossCoreProxy.genId++;
    },
  };
}
