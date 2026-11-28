import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { getStateCaps } from '../core/gameFsm.js';
import { COMBAT_HITBOX, HIT_ZONE_ROLE } from '../physics/geometry.js';
import { ENEMY_DEATH_MODE, applyEnemyPartHit, resolveEnemyDeathMode } from './enemyDamage.js';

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
const _bossHit = {
  hit: false,
  t: 1,
  id: null,
  kind: null,
  role: HIT_ZONE_ROLE.ARMOR,
  targetRef: null,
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
  spawnRicochet = null,
  spawnShearedEnemyParts = null,
  spawnBossSubpartDebris = null,
  startEnemyAgony = null,
  detonateEnemy = null,
  triggerBossVictory,
}) {
  const { enemyPoolList } = arenas;
  const volleyHitMarks = new Int32Array(64);

  function recordPlayerShotHit(p) {
    if (!state.runStats) return;
    const vid = p?.volleyId | 0;
    if (vid > 0) {
      const slot = vid & 63;
      if (volleyHitMarks[slot] === vid) return;
      volleyHitMarks[slot] = vid;
    }
    state.runStats.shotsHit++;
  }

  function resolveBossKey(b) {
    if (b?.isSerpentine) return 'boa';
    if (b?.isAerial) return 'goliath';
    return 'bastion';
  }

  function destroyShieldGen(gen) {
    if (!gen.alive) return;
    const b = getActiveBoss();
    gen.alive = false;
    gen.rotor.visible = false;
    gen.dome.visible = false;
    gen.group.getWorldPosition(_vA);
    spawnFireball(_vA, 2.2, true);
    spawnBossSubpartDebris?.(_vA, 'gen', resolveBossKey(b));
    state.score += 1200;
    outbox.emit(SIM_EVENT.SCORE_POP, 1200, _vA.x, _vA.y, _vA.z);
    if (state.runStats) state.runStats.gensDestroyed++;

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

  function killEnemySlot(pool, e, p, hit) {
    state.score += e.scoreVal;
    outbox.emit(SIM_EVENT.SCORE_POP, e.scoreVal, e.currPos.x, e.currPos.y, e.currPos.z);
    if (state.runStats) state.runStats.enemiesKilled++;
    const overkillDmg = Math.max(0, -e.hp);
    const mode = resolveEnemyDeathMode(e, {
      cause: 'laser',
      hitRole: hit?.role,
      homing: Boolean(p.homing),
      overkillDmg,
    });
    if (mode === ENEMY_DEATH_MODE.AGONY && startEnemyAgony) {
      const hitSide = hit ? Math.sign(hit.hitX - e.currPos.x) : 0;
      startEnemyAgony(e, hitSide);
      return;
    }
    if (detonateEnemy) {
      detonateEnemy(pool, e, hit?.role === HIT_ZONE_ROLE.WEAKPOINT ? 'weakpoint' : 'instant');
      return;
    }
    _vA.copy(e.currPos);
    const isFrigate = e.kind === 'frigate';
    pool.releaseSlotIndex(e.poolIdx);
    spawnFireball(_vA, isFrigate ? 2.2 : 1.2, isFrigate);
  }

  function hitEnemySlot(pool, e, p, hit) {
    recordPlayerShotHit(p);
    const dmg = Math.max(1, Math.round(p.damage * (hit?.damageMul ?? 1.0)));
    e.hp -= dmg;
    state.reticleHitTimer = 0.11;
    state.reticleHitKind = 'hit';
    if (e.hp <= 0) {
      killEnemySlot(pool, e, p, hit);
      return;
    }
    const sheared = applyEnemyPartHit(e, hit?.partId, dmg);
    if (sheared.length > 0 && spawnShearedEnemyParts) spawnShearedEnemyParts(e, sheared);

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

  function tryHitEnemy(pool, e, p) {
    if (e.dying) return false;
    if (physicsEngine.raycastPlayerBoltEnemy) {
      if (!physicsEngine.raycastPlayerBoltEnemy(p, e, _enemyHit)) return false;
      hitEnemySlot(pool, e, p, _enemyHit);
      return true;
    }
    const hitR = e.radius + COMBAT_HITBOX.playerBoltEnemyMargin;
    if (!physicsEngine.intersectsPlayerBoltSphere(p, e.currPos.x, e.currPos.y, e.currPos.z, hitR)) return false;
    hitEnemySlot(pool, e, p, null);
    return true;
  }

  function resolvePlayerHitEnemies(p) {
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let ei = pool.activeCount - 1; ei >= 0; ei--) {
        if (tryHitEnemy(pool, pool.slots[pool.activeIndices[ei]], p)) return true;
      }
    }
    return false;
  }

  function applyBossGenHit(gen, p, hitPos) {
    recordPlayerShotHit(p);
    gen.hp -= p.damage;
    gen.hitFlash = 0.09;
    state.reticleHitTimer = 0.11;
    state.reticleHitKind = 'hit';
    outbox.emit(
      SIM_EVENT.AUDIO_HIT,
      1,
      clamp((hitPos.x - kin.shipPos.x) / 18, -0.85, 0.85),
      hitPos.distanceTo(kin.shipPos)
    );
    spawnFireball(hitPos, 0.55, false);
    if (gen.hp <= 0) destroyShieldGen(gen);
  }

  function applyBossBarbetteHit(bar, p, hitPos) {
    recordPlayerShotHit(p);
    bar.hp -= p.damage;
    bar.hitFlash = 0.09;
    state.reticleHitTimer = 0.11;
    state.reticleHitKind = 'hit';
    outbox.emit(
      SIM_EVENT.AUDIO_HIT,
      1,
      clamp((hitPos.x - kin.shipPos.x) / 18, -0.85, 0.85),
      hitPos.distanceTo(kin.shipPos)
    );
    spawnFireball(hitPos, 0.5, false);
    if (bar.hp <= 0) {
      bar.alive = false;
      bar.group.visible = false;
      state.score += 600;
      if (state.runStats) state.runStats.barbettesDestroyed++;
      bar.group.getWorldPosition(_vA);
      outbox.emit(SIM_EVENT.SCORE_POP, 600, _vA.x, _vA.y, _vA.z);
      spawnFireball(_vA, 1.6, false);
      spawnBossSubpartDebris?.(_vA, 'barbette', resolveBossKey(getActiveBoss()));
    }
  }

  function applyBossCoreHit(b, p, hitPos) {
    recordPlayerShotHit(p);
    b.coreHp -= p.damage;
    b.coreHitFlash = 0.09;
    state.reticleHitTimer = 0.11;
    state.reticleHitKind = 'hit';
    outbox.emit(SIM_EVENT.AUDIO_HIT, 0, 0, 0);
    spawnFireball(hitPos, 0.7, false);
    if (b.coreHp <= 0) {
      spawnBossSubpartDebris?.(hitPos, 'core', resolveBossKey(b));
      triggerBossVictory();
    }
  }

  function resolvePlayerHitBoss(p) {
    const b = getActiveBoss();
    if (!getStateCaps(state.fsm.current).bossVulnerable || !b.root.visible || b.subPhase === 'SINKING') {
      return false;
    }
    if (!physicsEngine.raycastPlayerBoltBoss(p, b, _bossHit)) return false;
    _vA.set(_bossHit.hitX, _bossHit.hitY, _bossHit.hitZ);
    if (_bossHit.kind === 'shield_gen') {
      applyBossGenHit(_bossHit.targetRef, p, _vA);
      return true;
    }
    if (_bossHit.kind === 'barbette') {
      applyBossBarbetteHit(_bossHit.targetRef, p, _vA);
      return true;
    }
    if (_bossHit.kind === 'core') {
      applyBossCoreHit(b, p, _vA);
      return true;
    }
    // Solid boss armor / closed shutters / Boa coils: cold steel ricochet (0 dmg, soft throttled SFX, oblique bounce)
    state.reticleHitTimer = 0.12;
    state.reticleHitKind = 'armor';
    outbox.emit(
      SIM_EVENT.AUDIO_ARMOR_RICOCHET,
      clamp((_vA.x - kin.shipPos.x) / 18, -0.85, 0.85),
      _vA.distanceTo(kin.shipPos)
    );
    if (spawnRicochet) spawnRicochet(_vA);
    return true;
  }

  return {
    destroyShieldGen,
    resolvePlayerHitEnemies,
    resolvePlayerHitBoss,
  };
}
