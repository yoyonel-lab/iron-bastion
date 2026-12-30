// @ts-check
/**
 * Sheared structural debris spawning, ballistic/water physics, and pool budget enforcement.
 * @module gameplay/combatDebris
 */
import * as THREE from 'three';
import { isCoarsePointer } from '../core/device.js';
import { clamp } from '../core/math.js';
import { nextVfxRandom } from '../core/rng.js';
import { SIM_EVENT } from '../core/outbox.js';
import { isOverWater } from '../core/waterSurface.js';
import { SHIP_PART_SPECS } from './shipDamage.js';
import * as ED from './enemyDamage.js';
import { copyPos, copyQuat } from './combatVfx.js';

/** Default gravity accelerations in world units/s^2 for standard vs boss debris. */
const DEFAULT_DEBRIS_GRAVITY = 22.0;
const BOSS_DEBRIS_GRAVITY = 34.0;
/** Player detached part debris lifetime (s) and spark interval (s). */
const PLAYER_DEBRIS_LIFE_SEC = 2.2;
const PLAYER_DEBRIS_SPARK_INTERVAL_SEC = 0.14;
/** Debris cull/fade thresholds in world units and seconds. */
const DEBRIS_DESPAWN_Z = 28;
const DEBRIS_SINK_DEPTH_OFFSET = 4.3;
const DEBRIS_SHRINK_WINDOW_SEC = 0.25;
const DEBRIS_TRAIL_MAX_AGE_SEC = 1.1;

const _vA = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _qShip = new THREE.Quaternion();
const _qStep = new THREE.Quaternion();

/**
 * Debris subsystem public API.
 * @typedef {Object} CombatDebris
 * @property {() => Readonly<ED.DebrisBudget>} getDebrisBudget
 * @property {(geoKey: string, pos: THREE.Vector3, quat: THREE.Quaternion, sc: number, dir: readonly [number, number, number], spd: number, spin: number, rotY: number, rotZ: number, budget: Readonly<ED.DebrisBudget>, opts?: { isBoss?: boolean, mass?: number, gravity?: number, life?: number } | null) => void} spawnChunk
 * @property {(e: Record<string, any>, parts: readonly ED.EnemyPartSpec[]) => void} spawnShearedEnemyParts
 * @property {(worldPos: THREE.Vector3, kind?: string, bossKey?: string) => void} spawnBossSubpartDebris
 * @property {(partId: import('./shipDamage.js').ShipPartId, burstScale?: number) => void} spawnShipDebris
 * @property {(dt: number) => void} stepDebris
 */

/**
 * Transforms a local-space anchor offset `[x, y, z]` into world space using `e.currQuat`, `e.currPos`, and `sc`
 * (reuses module scratch `_vA`, non-reentrant).
 * @param {Record<string, any>} e Entity slot with `currPos` and `currQuat`.
 * @param {readonly [number, number, number]} a Local anchor coordinates.
 * @param {number} sc Entity scale factor.
 * @returns {THREE.Vector3} Shared scratch vector `_vA`.
 */
export const anchorWorld = (e, a, sc) =>
  _vA
    .set(a[0] * sc, a[1] * sc, a[2] * sc)
    .applyQuaternion(e.currQuat)
    .add(e.currPos);

/** @type {Record<string, [string, number, [number, number, number], number, number, number, number][]>} */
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

/**
 * Creates the sheared debris controller for player, enemy, and boss fragments.
 * @param {{ state: Record<string, any>, kin: Record<string, any>, arenas: Record<string, any>, outbox: Record<string, any>, settings?: import('../core/types.js').Settings | null, vfx: import('./combatVfx.js').CombatVfx, getWaterfallFloorY?: ((z: number) => number) | null }} cfg
 * @returns {CombatDebris}
 */
export function createCombatDebris({
  state,
  kin,
  arenas,
  outbox,
  settings = null,
  vfx,
  getWaterfallFloorY = () => state.plateauY || 0,
}) {
  const { debrisPool = null, debrisGeos = null } = arenas;
  const _fpScratch = { hx: 0.5, hz: 0.5 };
  const _mFpRot = new THREE.Matrix4();
  const _bossOpts = { isBoss: true, mass: 2.8, gravity: BOSS_DEBRIS_GRAVITY, life: 4.4 };
  /** @type {[number, number, number]} */
  const _shearDir = [0, 0.55, 0.3];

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
    d.gravity = opts?.gravity ?? (isB ? BOSS_DEBRIS_GRAVITY : DEFAULT_DEBRIS_GRAVITY);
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
    outbox.emit(SIM_EVENT.AUDIO_PART_SHEAR, vfx.pan(e.currPos.x), parts.length >= 2 ? 1 : 0);
  }

  function spawnBossSubpartDebris(worldPos, kind = 'gen', bossKey = 'bastion') {
    if (!debrisPool || !debrisGeos) return;
    const budget = getDebrisBudget();
    const qId = _qStep.identity();
    const pfx = bossKey === 'boa' || bossKey === 'goliath' ? bossKey : 'bastion';
    const specs = BOSS_DEBRIS_SPECS[kind] || BOSS_DEBRIS_SPECS.gen;
    _bossOpts.life = budget.bossDebrisLifeSec;
    for (let i = 0; i < specs.length; i++) {
      const sp = specs[i];
      if (sp[6] && budget.maxChunksPerKill < sp[6]) continue;
      _bossOpts.mass = sp[5];
      spawnChunk(`${pfx}_${sp[0]}`, worldPos, qId, sp[1], sp[2], sp[3], sp[4], 0, 0, budget, _bossOpts);
    }
  }

  function spawnShipDebris(partId, burstScale = 1.0) {
    if (!debrisPool || !debrisGeos?.[partId]) return;
    const d = debrisPool.acquire();
    vfx.computePartWorldPos(partId, _vA);
    _qShip.copy(kin.currAttitudeQuat).multiply(kin.currRollQuat);
    initDebris(
      d,
      debrisGeos[partId],
      _vA,
      _qShip,
      1,
      true,
      false,
      partId,
      PLAYER_DEBRIS_LIFE_SEC,
      PLAYER_DEBRIS_SPARK_INTERVAL_SEC
    );
    d.mass = 1.0;
    d.gravity = DEFAULT_DEBRIS_GRAVITY;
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

  function applyDebrisSplash(d, wy) {
    d.splashed = true;
    const h = d.isBossDebris;
    const fp = measureDebrisFootprint(d, _fpScratch);
    const dens = h ? 1.28 : d.isPlayerDebris ? 0.96 : 0.85;
    const tag = d.isPlayerDebris ? 'arwing_debris' : d.partId || 'debris';
    vfx.splash(d.currPos.x, wy, d.currPos.z, dens, Math.abs(d.vel.y), fp.hx, fp.hz, tag);
    d.vel.set(d.vel.x * (h ? 0.62 : 0.48), d.vel.y * (h ? 0.4 : 0.24), d.vel.z * (h ? 0.68 : 0.55));
    d.angVel.multiplyScalar(h ? 0.48 : 0.36);
  }

  function emitDebrisTrail(d) {
    d.sparkTimer = d.sparkInterval || PLAYER_DEBRIS_SPARK_INTERVAL_SEC;
    vfx.spawnFireball(d.currPos, 0.14, false, true);
    vfx.emitSmoke(d.currPos, d.isBossDebris ? 1.15 : 0.65, 1.85, 0.95, 0.32, 0.66, 2.6, 1.4);
  }

  function applyDebrisGroundStop(d, wy) {
    d.currPos.y = wy;
    d.vel.multiplyScalar(0.2);
    d.angVel.multiplyScalar(0.3);
    d.age = Math.max(d.age, d.life - 0.28);
  }

  function stepDebrisMotion(d, dt, inWater) {
    d.vel.y -= (inWater ? (d.isBossDebris ? 9.5 : 4.8) : d.gravity || DEFAULT_DEBRIS_GRAVITY) * dt;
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
    if ((d.sparkTimer -= dt) <= 0 && !inWater && d.age < DEBRIS_TRAIL_MAX_AGE_SEC) emitDebrisTrail(d);
    const rem = d.life - d.age;
    if (!inWater && rem > 0 && rem < DEBRIS_SHRINK_WINDOW_SEC)
      d.scale = (d.baseScale || 1) * clamp(rem / DEBRIS_SHRINK_WINDOW_SEC, 0.02, 1);
    if (d.age >= d.life || d.currPos.y < floorY || d.currPos.z > DEBRIS_DESPAWN_Z)
      debrisPool.releaseSlotIndex(d.poolIdx);
  }

  function stepDebris(dt) {
    if (!debrisPool) return;
    const sZ = state.worldScrollZ || 0;
    const lvl = state.level || 1;
    const jMix = state.jungleMix || 0;
    for (let i = debrisPool.activeCount - 1; i >= 0; i--) {
      const d = debrisPool.slots[debrisPool.activeIndices[i]];
      const wy = getWaterfallFloorY(d.currPos.z);
      stepSingleDebris(d, dt, wy, wy - DEBRIS_SINK_DEPTH_OFFSET, sZ, lvl, jMix);
    }
  }

  return {
    getDebrisBudget,
    spawnChunk,
    spawnShearedEnemyParts,
    spawnBossSubpartDebris,
    spawnShipDebris,
    stepDebris,
  };
}
