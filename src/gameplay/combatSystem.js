// @ts-check
/**
 * Combat orchestrator composing VFX, debris, player damage, projectiles, enemies, and G-Rings.
 * @module gameplay/combatSystem
 */
import * as THREE from 'three';
import { clamp, lerp } from '../core/math.js';
import { nextGameplayRandom } from '../core/rng.js';
import { LIFE_STATE } from '../core/arena.js';
import { SIM_EVENT } from '../core/outbox.js';
import { getStateCaps } from '../core/gameFsm.js';
import { awardComboKill } from '../core/scoringSpec.js';
import { computeEnemyWingFlap } from '../physics/enemyHitboxes.js';
import * as PAT from './patterns.js';
import * as ED from './enemyDamage.js';
import { createCombatVfx, copyPos, copyQuat } from './combatVfx.js';
import { createCombatDebris, anchorWorld } from './combatDebris.js';
import { createCombatPlayerDamage } from './combatPlayerDamage.js';
import { createCombatProjectiles } from './combatProjectiles.js';
import { getV2SplineCore } from '../core/v2RailBridge.js';

/** Nova bomb enemy/boss damage and forward Z range. */
const NOVA_BOMB_ENEMY_DAMAGE = 120;
const NOVA_BOMB_BOSS_DAMAGE = 55;
const NOVA_BOMB_MIN_Z = -160;
/** Enemy active-screen bounds and minimum firing distance from player. */
const ENEMY_SCREEN_MIN_Z = -155;
const ENEMY_SCREEN_MAX_Z = -2;
const ENEMY_SCREEN_HALF_X = 30;
const ENEMY_FIRE_MAX_Z = -12;
const ENEMY_RAM_DAMAGE = 18;
/** Corridor rear despawn Z limit for enemies and G-Rings. */
const CORRIDOR_EXIT_Z = 14;
/** G-Ring collection score, shield heal, and visual rotation rate (rad/s). */
const RING_SCORE_VAL = 500;
const RING_SHIELD_RESTORE = 28;
const RING_ROTATION_SPEED = 2.2;
const RING_SCREEN_MIN_Z = -165;

const _vA = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vVel = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _qStep = new THREE.Quaternion();

/**
 * Combat system public API.
 * @typedef {Object} CombatSystem
 * @property {() => void} resetInternalState
 * @property {() => number} getDamageVfxTimer
 * @property {(val: number) => void} setDamageVfxTimer
 * @property {(h: Record<string, any>) => void} bindCollisionHooks
 * @property {import('./combatVfx.js').CombatVfx['spawnFireball']} spawnFireball
 * @property {import('./combatVfx.js').CombatVfx['spawnRicochet']} spawnRicochet
 * @property {(kind: string, startX: number, startY: number, startZ: number, patternOffset?: number, pattern?: string, bezierCurve?: any) => void} spawnEnemy
 * @property {(x: number, y: number, z: number, isUpgrade?: boolean) => void} spawnRing
 * @property {() => void} spawnPlayerLaser
 * @property {(targetObj: Record<string, any> | null) => void} spawnHomingBolt
 * @property {() => void} releaseHomingLock
 * @property {(fromPos: THREE.Vector3, dirVec: THREE.Vector3, speed?: number, silent?: boolean) => void} spawnEnemyBolt
 * @property {() => void} triggerNovaBomb
 * @property {import('./combatPlayerDamage.js').DamagePlayerFn} damagePlayer
 * @property {import('./combatPlayerDamage.js').CombatPlayerDamage['damageShipPart']} damageShipPart
 * @property {import('./combatPlayerDamage.js').CombatPlayerDamage['repairShipPartsAction']} repairShipPartsAction
 * @property {() => void} explodeRemainingShipParts
 * @property {import('./combatDebris.js').CombatDebris['spawnShearedEnemyParts']} spawnShearedEnemyParts
 * @property {import('./combatDebris.js').CombatDebris['spawnBossSubpartDebris']} spawnBossSubpartDebris
 * @property {(e: Record<string, any>, hitSide?: number) => void} startEnemyAgony
 * @property {(pool: Record<string, any>, e: Record<string, any>, cause?: string) => void} detonateEnemy
 * @property {(e: Record<string, any>, partId: string, dmg?: number) => string[]} damageEnemyPart
 * @property {(e: Record<string, any>, mode?: string) => boolean} shatterEnemy
 * @property {(dt: number) => void} stepWeaponsAndLock
 * @property {(dt: number) => void} stepEnemies
 * @property {(dt: number) => void} stepRings
 * @property {(dt: number) => void} stepProjectiles
 * @property {(dt: number) => void} stepFireballs
 * @property {(dt: number) => void} stepDebris
 * @property {(dt: number) => void} stepAirframeDamageVfx
 */

/**
 * Instantiates the combat system bridging enemy/ring pools, weapons, debris, and player damage.
 * @param {Record<string, any>} cfg Simulation dependencies (`state`, `kin`, `fsm`, `arenas`, `outbox`, `physicsEngine`, `getActiveBoss`, `getWaterfallFloorY`, `settings`).
 * @returns {CombatSystem}
 */
export function createCombatSystem(cfg) {
  const {
    state,
    kin,
    fsm,
    arenas,
    outbox,
    physicsEngine,
    getActiveBoss,
    getWaterfallFloorY = () => state.plateauY || 0,
    settings = null,
  } = cfg;
  const { projectilePool, enemyPoolList, ringPoolList } = arenas;
  const _fpScratch = { hx: 0.5, hz: 0.5 };

  const emitComms = (p, d, spk, txt, col) => outbox.emit(SIM_EVENT.COMMS_PUSH, p, d, 0, 0, spk, txt, col);
  const vfx = createCombatVfx({ state, kin, arenas, outbox, getWaterfallFloorY });
  const debris = createCombatDebris({ state, kin, arenas, outbox, settings, vfx, getWaterfallFloorY });
  const playerDmg = createCombatPlayerDamage({ state, kin, fsm, outbox, physicsEngine, vfx, debris });
  const proj = createCombatProjectiles({
    state,
    kin,
    arenas,
    outbox,
    physicsEngine,
    getActiveBoss,
    damagePlayer: playerDmg.damagePlayer,
  });

  let onDestroyGen = null;
  let onBossVictory = null;
  function bindCollisionHooks(h) {
    proj.bindProjectileHooks(h);
    onDestroyGen = h.destroyShieldGen;
    onBossVictory = h.triggerBossVictory;
  }

  function spawnEnemy(
    kind,
    startX,
    startY,
    startZ,
    patternOffset = 0,
    pattern = 'weave',
    bezierCurve = null,
    v2Meta = null
  ) {
    const e = arenas.acquireEnemy(kind);
    const floorY = v2Meta?.v2Rail ? v2Meta.v2Rail.frame.floorY : getWaterfallFloorY(startZ);
    const y = PAT.getEnemyStartY(kind, startY, floorY);
    copyPos(e, _vA.set(startX, y, startZ));
    copyQuat(e, _qStep.identity());
    e.mesh.visible = e.spawnIngress = true;
    e.baseX = v2Meta?.v2Rail ? v2Meta.localU : startX;
    e.baseY = v2Meta?.v2Rail ? floorY + v2Meta.localV : y;
    e.floorY = floorY;
    e.v2Rail = v2Meta?.v2Rail || null;
    e.railLocalU = v2Meta?.localU ?? startX;
    e.railLocalV = v2Meta?.localV ?? y - floorY;
    e.railBaseV = e.railLocalV;
    e.railLocalZ = v2Meta?.localZ ?? startZ;
    e.hp = PAT.getEnemyMaxHp(kind);
    ED.resetEnemyDamageState(e, e.hp);
    e.age = e.hitFlash = 0;
    e.patternOffset = patternOffset;
    e.pattern = pattern;
    e.bezierCurve = bezierCurve;
    e.fleeing = false;
    e.fireTimer = 0.85 + nextGameplayRandom(state) * 0.9;
    e.inScreen = startZ >= ENEMY_SCREEN_MIN_Z && startZ <= ENEMY_SCREEN_MAX_Z;
    e.lifeState = e.inScreen ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;
    if (state.runStats) state.runStats.enemiesSpawned++;
  }

  function spawnRing(x, y, z, isUpgrade = false, v2Meta = null) {
    const r = arenas.acquireRing(isUpgrade);
    copyPos(r, _vA.set(x, y, z));
    r.v2Rail = v2Meta?.v2Rail || null;
    r.railS = v2Meta?.railS ?? 0;
    r.railU = v2Meta?.railU ?? x;
    r.railV = v2Meta?.railV ?? y;
    r.mesh.rotation.y = v2Meta?.yaw ?? 0;
    r.mesh.rotation.z = r.age = 0;
    r.mesh.visible = r.spawnIngress = true;
    r.inScreen = z >= -170 && z <= CORRIDOR_EXIT_Z;
    r.lifeState = r.inScreen ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;
    if (state.runStats) state.runStats.ringsSpawned++;
  }

  function damageBossArea(dmg) {
    if (!getStateCaps(state.fsm.current).bossVulnerable) return;
    const b = getActiveBoss();
    if (b.subPhase === 'A') {
      const gen = b.shieldGens.find((g) => g.alive);
      if (gen && (gen.hp -= dmg) <= 0) onDestroyGen?.(gen);
    } else if (b.subPhase === 'B' && (b.coreHp -= dmg) <= 0) onBossVictory?.();
  }

  function startEnemyAgony(e, hitSide = 0) {
    ED.beginEnemyAgony(e, hitSide);
    vfx.spawnFireball(e.currPos, 0.62, false);
    outbox.emit(SIM_EVENT.AUDIO_HIT, 1, vfx.pan(e.currPos.x), e.currPos.distanceTo(kin.shipPos));
  }

  function emitEnemySplash(e, pos, isHeavy) {
    const surface = PAT.isSurfaceEnemy(e.kind);
    const wy = getWaterfallFloorY(pos.z);
    if (!surface && pos.y > wy + 3.4) return;
    const vy = Math.abs(e.agonyVelY || 0) > 1 ? Math.abs(e.agonyVelY) : surface ? 14 : 18;
    const dens = e.kind === 'frigate' ? 1.12 : isHeavy ? 1.08 : surface ? 1.02 : 0.96;
    const fp = vfx.measureEnemyFootprint(e, pos, _fpScratch);
    vfx.splash(pos.x, wy, pos.z, dens, vy, fp.hx, fp.hz, e.kind || 'enemy');
  }

  function detonateEnemy(pool, e, cause = 'instant') {
    const budget = debris.getDebrisBudget();
    const chunks = ED.collectEnemyDeathChunks(
      e,
      cause === 'nova' ? budget.maxChunksPerNova : budget.maxChunksPerKill
    );
    const sc = e.baseScale || 1;
    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      debris.spawnChunk(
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
    vfx.spawnFireball(_vA, fbSc, e.kind === 'frigate', false, _vVel);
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
    if (sheared.length > 0) debris.spawnShearedEnemyParts(e, sheared);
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
      if (e.dying || e.currPos.z <= NOVA_BOMB_MIN_Z || (e.hp -= NOVA_BOMB_ENEMY_DAMAGE) > 0) continue;
      const pts = awardComboKill(state, e.scoreVal);
      outbox.emit(SIM_EVENT.SCORE_POP, pts, e.currPos.x, e.currPos.y, e.currPos.z);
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
    vfx.spawnFireball(_vC.copy(kin.shipPos).add(_vA.set(0, 0, -42)), 4.8, true, false, null, 1);
    for (let i = projectilePool.activeCount - 1; i >= 0; i--) {
      const p = projectilePool.slots[projectilePool.activeIndices[i]];
      if (!p.fromPlayer) projectilePool.releaseSlotIndex(p.poolIdx);
    }
    for (let pi = 0; pi < enemyPoolList.length; pi++) novaPool(enemyPoolList[pi]);
    if (caps.bossVulnerable && getActiveBoss().root.visible) damageBossArea(NOVA_BOMB_BOSS_DAMAGE);
  }

  function stepDyingEnemy(pool, e, dt) {
    const res = ED.stepEnemyAgony(e, dt, e.floorY || 0);
    e.currQuat.setFromEuler(_euler.set(e.agonyPitch, 0, e.agonyRoll, 'YXZ'));
    if (res.spark) {
      vfx.spawnFireball(e.currPos, 0.24, false, true);
      vfx.emitSmoke(e.currPos, (e.baseScale || 1) * 0.9, 2.0, 1.05, 0.45, 0.72, 3.4, 1.8);
    }
    if (res.midShed) debris.spawnShearedEnemyParts(e, ED.shedOneAgonyPart(e));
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
    const bankZ =
      dt > 0 ? clamp(-((e.currPos.x - prevX) / dt) * 0.045 + (e.rollBias || 0), -0.95, 0.95) : e.rollBias || 0;
    e.currQuat.setFromEuler(_euler.set(e.animPitch || 0, 0, bankZ, 'YXZ'));
  }

  function stepSingleEnemy(pool, e, dt) {
    e.age += dt;
    if (e.hitFlash > 0) e.hitFlash = Math.max(0, e.hitFlash - dt);
    if (e.dying) return stepDyingEnemy(pool, e, dt);
    if (e.fleeing) {
      e.currPos.z += Math.max(state.worldSpeed * 1.8, 120) * dt;
      e.currPos.y += 14 * dt;
      e.inScreen = e.currPos.z >= ENEMY_SCREEN_MIN_Z && e.currPos.z <= ENEMY_SCREEN_MAX_Z;
      if (e.currPos.z > CORRIDOR_EXIT_Z) {
        ED.resetEnemyDamageState(e, e.maxHp);
        pool.releaseSlotIndex(e.poolIdx);
      }
      return;
    }
    stepAliveEnemyKinematics(e, dt);
    const inScr =
      e.currPos.z >= ENEMY_SCREEN_MIN_Z &&
      e.currPos.z <= ENEMY_SCREEN_MAX_Z &&
      Math.abs(e.currPos.x) <= ENEMY_SCREEN_HALF_X;
    e.inScreen = inScr;
    e.lifeState = inScr ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;
    if ((e.fireTimer -= dt) <= 0 && inScr && e.currPos.z < ENEMY_FIRE_MAX_Z) {
      PAT.fireEnemyAttack(e, kin.shipPos, proj.spawnEnemyBolt);
      if (e.fireRateMul && e.fireRateMul !== 1) e.fireTimer *= e.fireRateMul;
    }
    if (physicsEngine.intersectsEnemyPlayer(e)) {
      playerDmg.damagePlayer.setNext('enemy', e.currPos);
      playerDmg.damagePlayer(ENEMY_RAM_DAMAGE);
      detonateEnemy(pool, e, 'ram');
    } else if (e.currPos.z > CORRIDOR_EXIT_Z) {
      ED.resetEnemyDamageState(e, e.maxHp);
      pool.releaseSlotIndex(e.poolIdx);
    }
  }

  function stepEnemies(dt) {
    for (let pi = 0; pi < enemyPoolList.length; pi++) {
      const pool = enemyPoolList[pi];
      for (let i = pool.activeCount - 1; i >= 0; i--) stepSingleEnemy(pool, pool.slots[pool.activeIndices[i]], dt);
    }
  }

  function collectGRing(pool, r) {
    const isUpg = r.isUpgrade;
    const rx = r.currPos.x;
    const ry = r.currPos.y;
    const rz = r.currPos.z;
    pool.releaseSlotIndex(r.poolIdx);
    state.score += RING_SCORE_VAL;
    outbox.emit(SIM_EVENT.SCORE_POP, RING_SCORE_VAL, rx, ry + 1.8, rz);
    if (state.runStats) state.runStats.ringsCollected++;
    state.shield = Math.min(100, state.shield + RING_SHIELD_RESTORE);
    const repaired = playerDmg.repairShipPartsAction(isUpg ? 2 : 1, isUpg ? 60 : 40);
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

  const _ringPose = { yaw: 0 };
  function advanceRingPosition(r, dt) {
    if (!r.v2Rail) return void (r.currPos.z += state.worldSpeed * dt);
    const v2Core = getV2SplineCore();
    if (!v2Core) return;
    v2Core.projectRailLocalToCameraFrame(
      r.v2Rail.spline,
      r.v2Rail.frame,
      r.railS,
      r.railU,
      r.railV,
      r.v2Rail.activeBranchDelta,
      r.currPos,
      r.v2Rail.scratchFrame,
      false,
      _ringPose
    );
    r.mesh.rotation.y = _ringPose.yaw;
  }

  function stepRings(dt) {
    for (let pi = 0; pi < ringPoolList.length; pi++) {
      const pool = ringPoolList[pi];
      for (let i = pool.activeCount - 1; i >= 0; i--) {
        const r = pool.slots[pool.activeIndices[i]];
        r.age = (r.age || 0) + dt;
        advanceRingPosition(r, dt);
        r.mesh.rotation.z += RING_ROTATION_SPEED * dt;
        r.inScreen = r.currPos.z >= RING_SCREEN_MIN_Z && r.currPos.z <= CORRIDOR_EXIT_Z;
        r.lifeState = r.inScreen ? LIFE_STATE.ACTIVE_IN_SCREEN : LIFE_STATE.ACTIVE_OFFSCREEN;
        if (!state.dying && !state.ended && physicsEngine.intersectsRingPlayer(r)) collectGRing(pool, r);
        else if (r.currPos.z > CORRIDOR_EXIT_Z) pool.releaseSlotIndex(r.poolIdx);
      }
    }
  }

  function resetInternalState() {
    vfx.resetVfxState();
    playerDmg.resetDamageState();
    proj.resetProjectileState();
  }

  return {
    resetInternalState,
    getDamageVfxTimer: playerDmg.getDamageVfxTimer,
    setDamageVfxTimer: playerDmg.setDamageVfxTimer,
    bindCollisionHooks,
    spawnFireball: vfx.spawnFireball,
    spawnRicochet: vfx.spawnRicochet,
    spawnEnemy,
    spawnRing,
    spawnPlayerLaser: proj.spawnPlayerLaser,
    spawnHomingBolt: proj.spawnHomingBolt,
    releaseHomingLock: proj.releaseHomingLock,
    spawnEnemyBolt: proj.spawnEnemyBolt,
    triggerNovaBomb,
    damagePlayer: playerDmg.damagePlayer,
    damageShipPart: playerDmg.damageShipPart,
    repairShipPartsAction: playerDmg.repairShipPartsAction,
    explodeRemainingShipParts: playerDmg.explodeRemainingShipParts,
    spawnShearedEnemyParts: debris.spawnShearedEnemyParts,
    spawnBossSubpartDebris: debris.spawnBossSubpartDebris,
    startEnemyAgony,
    detonateEnemy,
    damageEnemyPart,
    shatterEnemy,
    stepWeaponsAndLock: proj.stepWeaponsAndLock,
    stepEnemies,
    stepRings,
    stepProjectiles: proj.stepProjectiles,
    stepFireballs: vfx.stepFireballs,
    stepDebris: debris.stepDebris,
    stepAirframeDamageVfx: playerDmg.stepAirframeDamageVfx,
  };
}
