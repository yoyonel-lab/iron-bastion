// @ts-check
/**
 * Combat VFX emission: fireballs, armor ricochets, water splashes, smoke/sparks, and footprint probes.
 * @module gameplay/combatVfx
 */
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { nextVfxRandom } from '../core/rng.js';
import { SIM_EVENT } from '../core/outbox.js';
import { computeSplashProfile, isOverWater } from '../core/waterSurface.js';
import { ARWING_SCALE } from '../core/worldSpecs.js';
import { computeOobAabbExtents } from '../physics/geometry.js';
import { forEachEnemyHitbox } from '../physics/enemyHitboxes.js';
import { SHIP_PART_SPECS } from './shipDamage.js';
import { acquireBolt } from './combatProjectiles.js';

/** Spatial audio stereo pan normalization width and cap. */
const PAN_HALF_WIDTH = 18;
const MAX_AUDIO_PAN = 0.85;
/** Minimum cooldown in seconds between splash audio events and blast-induced water splashes. */
const SPLASH_AUDIO_COOLDOWN_SEC = 0.07;
const BLAST_SPLASH_COOLDOWN_SEC = 0.08;
/** Splash Z visibility window and maximum blast height above water for shockwave splash. */
const SPLASH_MIN_Z = -170;
const SPLASH_MAX_Z = 24;
const BLAST_SPLASH_MAX_ALTITUDE = 6.5;
/** Fireball and ricochet lifetimes in seconds. */
const FIREBALL_LIFE_BIG_SEC = 1.35;
const FIREBALL_LIFE_NORMAL_SEC = 0.88;
const FIREBALL_LIFE_SILENT_SEC = 0.32;
const RICOCHET_LIFE_SEC = 0.24;
const RICOCHET_BOLT_LIFE_SEC = 0.17;

const _vDir = new THREE.Vector3();
const _qShip = new THREE.Quaternion();
const _mat4 = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const _negZ = new THREE.Vector3(0, 0, -1);

/**
 * Combat VFX subsystem API.
 * @typedef {Object} CombatVfx
 * @property {(x: number, cap?: number) => number} pan
 * @property {(pos: THREE.Vector3, size: number, growRate: number, life: number, heat: number, alphaMul: number, vy: number, spread: number, vz?: number) => void} emitSmoke
 * @property {(pos: THREE.Vector3, n: number, speed: number, upward: number, life: number, length: number, width: number, hot: boolean, jitter?: number, inheritVel?: THREE.Vector3 | null) => void} emitSparks
 * @property {(partId: import('./shipDamage.js').ShipPartId, out: THREE.Vector3) => THREE.Vector3} computePartWorldPos
 * @property {(e: Record<string, any>, pos: THREE.Vector3, out: { hx: number, hz: number }) => { hx: number, hz: number }} measureEnemyFootprint
 * @property {(x: number, y: number, z: number, dens?: number, vy?: number, hx?: number, hz?: number, tag?: string) => void} splash
 * @property {(pos: THREE.Vector3, sc?: number, big?: boolean, silent?: boolean, inheritVel?: THREE.Vector3 | null, palette?: number) => void} spawnFireball
 * @property {(pos: THREE.Vector3) => void} spawnRicochet
 * @property {(dt: number) => void} stepFireballs
 * @property {() => void} resetVfxState
 */

const detFrac = (seed) => {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/**
 * Copies `pos` into `o.currPos`, `o.prevPos`, and `o.mesh.position` (zero-GC spawn helper).
 * @param {Record<string, any>} o Pooled entity slot with `currPos`, `prevPos`, and `mesh`.
 * @param {THREE.Vector3} pos World position.
 * @returns {void}
 */
export const copyPos = (o, pos) => {
  o.currPos.copy(pos);
  o.prevPos.copy(pos);
  o.mesh.position.copy(pos);
};

/**
 * Copies `q` into `o.currQuat`, `o.prevQuat`, and `o.mesh.quaternion` (zero-GC spawn helper).
 * @param {Record<string, any>} o Pooled entity slot with `currQuat`, `prevQuat`, and `mesh`.
 * @param {THREE.Quaternion} q Orientation quaternion.
 * @returns {void}
 */
export const copyQuat = (o, q) => {
  o.currQuat.copy(q);
  o.prevQuat.copy(q);
  o.mesh.quaternion.copy(q);
};

/**
 * Creates the combat VFX emitter/stepper bound to fireball, projectile, and pyro pools.
 * @param {{ state: Record<string, any>, kin: Record<string, any>, arenas: Record<string, any>, outbox: Record<string, any>, getWaterfallFloorY?: ((z: number) => number) | null }} cfg
 * @returns {CombatVfx}
 */
export function createCombatVfx({ state, kin, arenas, outbox, getWaterfallFloorY = () => state.plateauY || 0 }) {
  const { projectilePool, fireballPool, boltVariants } = arenas;
  const { emitPyroSparks = null, emitPyroSmoke = null } = arenas;
  let lastSplashAudioAt = -10;
  let lastBlastSplashAt = -10;
  const _fpHalf = [0, 0, 0];

  const pan = (x, cap = MAX_AUDIO_PAN) => clamp((x - kin.shipPos.x) / PAN_HALF_WIDTH, -cap, cap);
  const emitSmoke = (pos, size, growRate, life, heat, alphaMul, vy, spread, vz) =>
    emitPyroSmoke?.(
      pos,
      vz === undefined
        ? { size, growRate, life, heat, alphaMul, vy, spread }
        : { size, growRate, life, heat, alphaMul, vy, vz, spread }
    );
  const emitSparks = (pos, n, speed, upward, life, length, width, hot, jitter = 0, inheritVel = null) =>
    emitPyroSparks?.(pos, n, { speed, upward, life, length, width, jitter, hot, inheritVel });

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
      z < SPLASH_MIN_Z ||
      z > SPLASH_MAX_Z ||
      !isOverWater(x, z - (state.worldScrollZ || 0), state.level || 1, state.jungleMix || 0)
    )
      return;
    const prof = computeSplashProfile(Math.sqrt(Math.max(0.04, hx * hz)), vy, dens);
    outbox.emit(SIM_EVENT.VFX_WATER_SPLASH, x, y, z, prof.width, tag, '', '', prof.height, hx, hz);
    const now = state.simTime || 0;
    if (now - lastSplashAudioAt >= SPLASH_AUDIO_COOLDOWN_SEC) {
      lastSplashAudioAt = now;
      const dist = Math.hypot(x - kin.shipPos.x, y - kin.shipPos.y, z - kin.shipPos.z);
      outbox.emit(SIM_EVENT.AUDIO_WATER_SPLASH, pan(x, 1), dist, clamp(prof.width / 2.2, 0.35, 3.6));
    }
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
    const wy = getWaterfallFloorY(pos.z);
    if (
      pos.y >= wy + BLAST_SPLASH_MAX_ALTITUDE ||
      (!big && state.simTime - lastBlastSplashAt < BLAST_SPLASH_COOLDOWN_SEC)
    )
      return;
    if (!isOverWater(pos.x, pos.z - (state.worldScrollZ || 0), state.level || 1, state.jungleMix || 0)) return;
    lastBlastSplashAt = state.simTime;
    const prox = clamp(1 - Math.max(0, pos.y - wy) / BLAST_SPLASH_MAX_ALTITUDE, 0.25, 1.0);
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
    const life = big ? FIREBALL_LIFE_BIG_SEC : silent ? FIREBALL_LIFE_SILENT_SEC : FIREBALL_LIFE_NORMAL_SEC;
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

  function spawnRicochet(pos) {
    const f = initFb(pos, 0.32, true, false, RICOCHET_LIFE_SEC, 3, 0.95, 0.85);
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
    const p = acquireBolt(
      projectilePool,
      boltVariants.ricochet,
      pos,
      false,
      true,
      false,
      null,
      0,
      RICOCHET_BOLT_LIFE_SEC
    );
    const side = nextVfxRandom(state) < 0.5 ? -1 : 1;
    p.vel.set(
      side * (55 + nextVfxRandom(state) * 65),
      24 + nextVfxRandom(state) * 72,
      96 + nextVfxRandom(state) * 54
    );
    p.mesh.quaternion.setFromUnitVectors(_negZ, _vDir.copy(p.vel).normalize());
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

  return {
    pan,
    emitSmoke,
    emitSparks,
    computePartWorldPos,
    measureEnemyFootprint,
    splash,
    spawnFireball,
    spawnRicochet,
    stepFireballs,
    resetVfxState() {
      lastSplashAudioAt = lastBlastSplashAt = -10;
    },
  };
}
