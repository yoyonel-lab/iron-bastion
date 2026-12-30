// @ts-check
/**
 * Player projectile collision resolution against enemies and boss sub-parts.
 * @module gameplay/collisions
 */
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { getStateCaps } from '../core/gameFsm.js';
import { SCORE_BARBETTE, SCORE_SHIELD_GEN, awardComboKill } from '../core/scoringSpec.js';
import { COMBAT_HITBOX } from '../physics/geometry.js';
import { HIT_ZONE_ROLE } from '../physics/enemyHitboxes.js';
import { ENEMY_DEATH_MODE, applyEnemyPartHit, resolveEnemyDeathMode } from './enemyDamage.js';

/** Reticle hit-marker and entity hit-flash durations in seconds. */
const COLLISION_RETICLE_HIT_FLASH_SEC = 0.11;
const RETICLE_ARMOR_FLASH_SEC = 0.12;
const PART_HIT_FLASH_SEC = 0.09;
const WEAKPOINT_HIT_FLASH_SEC = 0.12;
/** Spatial audio stereo pan normalization width and cap. */
const PAN_HALF_WIDTH = 18;
const MAX_AUDIO_PAN = 0.85;

const _vA = new THREE.Vector3();
const _enemyHit = {
  hit: false,
  t: 1,
  partId: null,
  role: HIT_ZONE_ROLE.BODY,
  damageMul: 1,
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
const resolveBossKey = (b) => (b?.isSerpentine ? 'boa' : b?.isAerial ? 'goliath' : 'bastion');

/**
 * Projectile collision system public API.
 * @typedef {Object} CollisionSystem
 * @property {(gen: Record<string, any>) => void} destroyShieldGen
 * @property {(p: Record<string, any>) => boolean} resolvePlayerHitEnemies
 * @property {(p: Record<string, any>) => boolean} resolvePlayerHitBoss
 */

/**
 * Creates the collision resolver handling enemy hits, part shearing, and boss phase A/B impacts.
 * @param {Record<string, any>} cfg Collision dependencies (`state`, `kin`, `arenas`, `physicsEngine`, `getActiveBoss`, `outbox`, callbacks).
 * @returns {CollisionSystem}
 */
export function createCollisionSystem(cfg) {
  const { state, kin, arenas, physicsEngine, getActiveBoss, outbox, spawnFireball, triggerBossVictory } = cfg;
  const { spawnRicochet = null, spawnShearedEnemyParts = null, spawnBossSubpartDebris = null } = cfg;
  const { startEnemyAgony = null, detonateEnemy = null, onBossSubPhase = null } = cfg;
  const { enemyPoolList } = arenas;
  const emitSpatialHit = (h, pos) =>
    outbox.emit(
      SIM_EVENT.AUDIO_HIT,
      h,
      clamp((pos.x - kin.shipPos.x) / PAN_HALF_WIDTH, -MAX_AUDIO_PAN, MAX_AUDIO_PAN),
      pos.distanceTo(kin.shipPos)
    );
  function destroyShieldGen(gen) {
    if (!gen.alive) return;
    const b = getActiveBoss();
    gen.alive = gen.rotor.visible = gen.dome.visible = false;
    gen.group.getWorldPosition(_vA);
    spawnFireball(_vA, 2.2, true);
    spawnBossSubpartDebris?.(_vA, 'gen', resolveBossKey(b));
    const pts = awardComboKill(state, SCORE_SHIELD_GEN);
    outbox.emit(SIM_EVENT.SCORE_POP, pts, _vA.x, _vA.y, _vA.z);
    if (state.runStats) state.runStats.gensDestroyed++;
    let rem = 0;
    for (let i = 0; i < b.shieldGens.length; i++) if (b.shieldGens[i].alive) rem++;
    if (rem === 0) {
      b.subPhase = 'B';
      onBossSubPhase?.('B');
      b.coreSphere.visible = true;
      const msg = b.isSerpentine
        ? 'All 4 spine reactor coils shattered! Mecha-Boa fangs opening — aim inside the maw!'
        : b.isAerial
          ? 'All 4 thruster pods down! Goliath central core jaws are opening!'
          : 'Shield generators down! The Bridge Core shutters are opening!';
      outbox.emit(SIM_EVENT.COMMS_PUSH, 470, 4.5, 0, 0, 'SLIPPY // TECH', msg, '#44f59a');
    } else {
      const msg = `Generator destroyed! ${rem} shield dome${rem > 1 ? 's' : ''} left!`;
      outbox.emit(SIM_EVENT.COMMS_PUSH, 330, 3.2, 0, 0, 'FALCO // WING', msg, '#57e6ff');
    }
  }
  function killEnemySlot(pool, e, p, hit) {
    const pts = awardComboKill(state, e.scoreVal);
    outbox.emit(SIM_EVENT.SCORE_POP, pts, e.currPos.x, e.currPos.y, e.currPos.z);
    if (state.runStats) state.runStats.enemiesKilled++;
    const mode = resolveEnemyDeathMode(e, {
      cause: 'laser',
      hitRole: hit?.role,
      homing: Boolean(p.homing),
      overkillDmg: Math.max(0, -e.hp),
    });
    if (mode === ENEMY_DEATH_MODE.AGONY && startEnemyAgony)
      return startEnemyAgony(e, hit ? Math.sign(hit.hitX - e.currPos.x) : 0);
    if (detonateEnemy)
      return detonateEnemy(pool, e, hit?.role === HIT_ZONE_ROLE.WEAKPOINT ? 'weakpoint' : 'instant');
    _vA.copy(e.currPos);
    const isF = e.kind === 'frigate';
    pool.releaseSlotIndex(e.poolIdx);
    spawnFireball(_vA, isF ? 2.2 : 1.2, isF);
  }
  function hitEnemySlot(pool, e, p, hit) {
    const dmg = Math.max(1, Math.round(p.damage * (hit?.damageMul ?? 1.0)));
    e.hp -= dmg;
    state.reticleHitTimer = COLLISION_RETICLE_HIT_FLASH_SEC;
    state.reticleHitKind = 'hit';
    if (e.hp <= 0) return killEnemySlot(pool, e, p, hit);
    const sheared = applyEnemyPartHit(e, hit?.partId, dmg);
    if (sheared.length > 0 && spawnShearedEnemyParts) spawnShearedEnemyParts(e, sheared);
    const isWeak = hit?.role === HIT_ZONE_ROLE.WEAKPOINT;
    e.hitFlash = isWeak ? WEAKPOINT_HIT_FLASH_SEC : PART_HIT_FLASH_SEC;
    emitSpatialHit(isWeak || e.kind === 'frigate' ? 1 : 0, e.currPos);
    _vA.set(hit ? hit.hitX : p.currPos.x, hit ? hit.hitY : p.currPos.y, hit ? hit.hitZ : p.currPos.z);
    spawnFireball(_vA, isWeak ? 0.65 : hit?.role === HIT_ZONE_ROLE.LIMB ? 0.34 : 0.45, false);
  }
  function tryHitEnemy(pool, e, p) {
    if (e.dying) return false;
    if (physicsEngine.raycastPlayerBoltEnemy) {
      if (!physicsEngine.raycastPlayerBoltEnemy(p, e, _enemyHit)) return false;
      return (hitEnemySlot(pool, e, p, _enemyHit), true);
    }
    const r = e.radius + COMBAT_HITBOX.playerBoltEnemyMargin;
    if (!physicsEngine.intersectsPlayerBoltSphere(p, e.currPos.x, e.currPos.y, e.currPos.z, r)) return false;
    return (hitEnemySlot(pool, e, p, null), true);
  }
  function resolvePlayerHitEnemies(p) {
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let ei = pool.activeCount - 1; ei >= 0; ei--)
        if (tryHitEnemy(pool, pool.slots[pool.activeIndices[ei]], p)) return true;
    }
    return false;
  }
  function markBossPartHit(hitPos, fbSc, spatial) {
    state.reticleHitTimer = COLLISION_RETICLE_HIT_FLASH_SEC;
    state.reticleHitKind = 'hit';
    if (spatial) emitSpatialHit(1, hitPos);
    else outbox.emit(SIM_EVENT.AUDIO_HIT, 0, 0, 0);
    spawnFireball(hitPos, fbSc, false);
  }
  function applyBossBarbetteHit(bar, p, hitPos) {
    bar.hp -= p.damage;
    bar.hitFlash = PART_HIT_FLASH_SEC;
    markBossPartHit(hitPos, 0.5, true);
    if (bar.hp > 0) return;
    bar.alive = bar.group.visible = false;
    const pts = awardComboKill(state, SCORE_BARBETTE);
    if (state.runStats) state.runStats.barbettesDestroyed++;
    bar.group.getWorldPosition(_vA);
    outbox.emit(SIM_EVENT.SCORE_POP, pts, _vA.x, _vA.y, _vA.z);
    spawnFireball(_vA, 1.6, false);
    spawnBossSubpartDebris?.(_vA, 'barbette', resolveBossKey(getActiveBoss()));
  }
  function resolvePlayerHitBoss(p) {
    const b = getActiveBoss();
    if (!getStateCaps(state.fsm.current).bossVulnerable || !b.root.visible || b.subPhase === 'SINKING')
      return false;
    if (!physicsEngine.raycastPlayerBoltBoss(p, b, _bossHit)) return false;
    _vA.set(_bossHit.hitX, _bossHit.hitY, _bossHit.hitZ);
    if (_bossHit.kind === 'shield_gen') {
      const g = _bossHit.targetRef;
      g.hp -= p.damage;
      g.hitFlash = PART_HIT_FLASH_SEC;
      markBossPartHit(_vA, 0.55, true);
      if (g.hp <= 0) destroyShieldGen(g);
    } else if (_bossHit.kind === 'barbette') applyBossBarbetteHit(_bossHit.targetRef, p, _vA);
    else if (_bossHit.kind === 'core') {
      b.coreHp -= p.damage;
      b.coreHitFlash = PART_HIT_FLASH_SEC;
      markBossPartHit(_vA, 0.7, false);
      if (b.coreHp <= 0) (spawnBossSubpartDebris?.(_vA, 'core', resolveBossKey(b)), triggerBossVictory());
    } else {
      state.reticleHitTimer = RETICLE_ARMOR_FLASH_SEC;
      state.reticleHitKind = 'armor';
      const pan = clamp((_vA.x - kin.shipPos.x) / PAN_HALF_WIDTH, -MAX_AUDIO_PAN, MAX_AUDIO_PAN);
      outbox.emit(SIM_EVENT.AUDIO_ARMOR_RICOCHET, pan, _vA.distanceTo(kin.shipPos));
      spawnRicochet?.(_vA);
    }
    return true;
  }
  return { destroyShieldGen, resolvePlayerHitEnemies, resolvePlayerHitBoss };
}
