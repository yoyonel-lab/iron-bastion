import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { LIFE_STATE } from '../core/arena.js';
import { SIM_EVENT } from '../core/outbox.js';
import { getStateCaps } from '../core/gameFsm.js';
import { ARWING_ANCHORS, ARWING_SCALE } from '../core/worldSpecs.js';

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

  const pan = (x, cap = 0.85) => clamp((x - kin.shipPos.x) / 18, -cap, cap);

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
    const dmg = state.weaponTier >= 3 ? 16 : 12;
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
      projectilePool,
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
    const p = acquireBolt(projectilePool, boltVariants.enemy, fromPos, false, false, false, null, 11, 3.2);
    p.mesh.quaternion.identity();
    p.vel.copy(dirVec).normalize().multiplyScalar(speed);
    p.fromBoss = getStateCaps(state.fsm.current).phase === 2;
    if (!silent) outbox.emit(SIM_EVENT.AUDIO_ENEMY_FIRE, pan(fromPos.x), fromPos.distanceTo(kin.shipPos));
  }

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
    },
  };
}
