import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { getStateCaps } from '../core/gameFsm.js';
import { COMBAT_HITBOX, HIT_ZONE_ROLE } from '../physics/geometry.js';

const _vA = new THREE.Vector3();
const _enemyHit = {
  hit: false,
  t: 1,
  partId: null,
  role: HIT_ZONE_ROLE.BODY,
  damageMul: 1.0,
  hitX: 0,
  hitY: 0,
  hitZ: 0,
};

/**
 * Projectile impact resolution against enemy pools and active Phase 2 boss subparts.
 */
export function createCollisionSystem({
  state,
  kin,
  arenas,
  physicsEngine,
  getActiveBoss,
  outbox,
  spawnFireball,
  triggerBossVictory,
}) {
  const { enemyPoolList } = arenas;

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
      outbox.emit(SIM_EVENT.COMMS_PUSH, 470, 4.5, 0, 0, 'SLIPPY // TECH', openMsg, '#44f59a');
    } else {
      outbox.emit(
        SIM_EVENT.COMMS_PUSH,
        330,
        3.2,
        0,
        0,
        'FALCO // WING',
        `Generator destroyed! ${remaining} shield dome${remaining > 1 ? 's' : ''} left!`,
        '#57e6ff'
      );
    }
  }

  function hitEnemySlot(pool, e, p, hit) {
    const dmg = Math.max(1, Math.round(p.damage * (hit?.damageMul ?? 1.0)));
    e.hp -= dmg;
    if (e.hp <= 0) {
      state.score += e.scoreVal;
      _vA.copy(e.currPos);
      const isFrigate = e.kind === 'frigate';
      pool.releaseSlotIndex(e.poolIdx);
      spawnFireball(_vA, isFrigate ? 2.2 : 1.2, isFrigate);
      return;
    }
    const isWeak = hit?.role === HIT_ZONE_ROLE.WEAKPOINT;
    const isLimb = hit?.role === HIT_ZONE_ROLE.LIMB;
    e.hitFlash = isWeak ? 0.12 : 0.09;
    outbox.emit(
      SIM_EVENT.AUDIO_HIT,
      isWeak || e.kind === 'frigate' ? 1 : 0,
      clamp((e.currPos.x - kin.shipPos.x) / 18, -0.85, 0.85),
      e.currPos.distanceTo(kin.shipPos)
    );
    _vA.set(hit ? hit.hitX : p.currPos.x, hit ? hit.hitY : p.currPos.y, hit ? hit.hitZ : p.currPos.z);
    spawnFireball(_vA, isWeak ? 0.65 : isLimb ? 0.34 : 0.45, false);
  }

  function resolvePlayerHitEnemies(p) {
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let ei = pool.activeCount - 1; ei >= 0; ei--) {
        const e = pool.slots[pool.activeIndices[ei]];
        if (physicsEngine.raycastPlayerBoltEnemy) {
          if (!physicsEngine.raycastPlayerBoltEnemy(p, e, _enemyHit)) continue;
          hitEnemySlot(pool, e, p, _enemyHit);
          return true;
        }
        const hitR = e.radius + COMBAT_HITBOX.playerBoltEnemyMargin;
        if (!physicsEngine.intersectsPlayerBoltSphere(p, e.currPos.x, e.currPos.y, e.currPos.z, hitR)) continue;
        hitEnemySlot(pool, e, p, null);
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
      if (!physicsEngine.intersectsPlayerBoltSphere(p, _vA.x, _vA.y, _vA.z, COMBAT_HITBOX.bossShieldGenRadius)) {
        continue;
      }
      gen.hp -= p.damage;
      gen.hitFlash = 0.09;
      outbox.emit(
        SIM_EVENT.AUDIO_HIT,
        1,
        clamp((_vA.x - kin.shipPos.x) / 18, -0.85, 0.85),
        _vA.distanceTo(kin.shipPos)
      );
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
      if (!physicsEngine.intersectsPlayerBoltSphere(p, _vA.x, _vA.y, _vA.z, COMBAT_HITBOX.bossBarbetteRadius)) {
        continue;
      }
      bar.hp -= p.damage;
      bar.hitFlash = 0.09;
      outbox.emit(
        SIM_EVENT.AUDIO_HIT,
        1,
        clamp((_vA.x - kin.shipPos.x) / 18, -0.85, 0.85),
        _vA.distanceTo(kin.shipPos)
      );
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
    if (!getStateCaps(state.fsm.current).bossVulnerable || !b.root.visible || b.subPhase === 'SINKING') {
      return false;
    }
    if (b.subPhase === 'A' && hitBossShieldGens(b, p)) return true;
    if (b.subPhase === 'B') {
      b.bridgeCoreGroup.getWorldPosition(_vA);
      if (physicsEngine.intersectsPlayerBoltSphere(p, _vA.x, _vA.y, _vA.z, COMBAT_HITBOX.bossCoreRadius)) {
        b.coreHp -= p.damage;
        b.coreHitFlash = 0.09;
        outbox.emit(SIM_EVENT.AUDIO_HIT, 0, 0, 0);
        spawnFireball(p.currPos, 0.7, false);
        if (b.coreHp <= 0) triggerBossVictory();
        return true;
      }
    }
    return hitBossBarbettes(b, p);
  }

  return {
    destroyShieldGen,
    resolvePlayerHitEnemies,
    resolvePlayerHitBoss,
  };
}
