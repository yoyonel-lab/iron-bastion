// @ts-check
import * as THREE from 'three';
import { ArenaPool } from '../core/arena.js';
import { getEnemyBroadphaseRadius } from '../physics/enemyHitboxes.js';
import { FACTION_ENERGY, hdrColor } from '../graphics/palette.js';
import { applyAmbientOcclusion } from '../graphics/aoLightingShader.js';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
import { cyl, ico, oct } from './loft.js';
import {
  createXFoilMesh,
  createFrigateMesh,
  createHydroSkimmerMesh,
  createCrawlerMesh,
  createGunshipMesh,
  createInterceptorMesh,
  createWaspMesh,
  createPiranhaMesh,
  createCaymanMesh,
} from './enemies.js';
import { createGRing } from './scenery.js';
import { createArwingDebrisGeometries } from './arwingGeometry.js';
import { createEnemyDebrisGeometries } from './enemyDebris.js';
import {
  createPyroBatches,
  emitPyroSmoke,
  emitPyroSparks,
  pushPyroFlame,
  resetPyroContinuous,
  setPyroPreset,
  stepPyroContinuous,
  syncPyroBatches,
} from '../graphics/pyroVfx.js';

/**
 * @typedef {import('./enemies.js').EnemyTextures} EnemyTextures
 * @typedef {Object} ProjectileSlot
 * @property {THREE.Object3D & { material: THREE.Material }} mesh
 * @property {THREE.Vector3} prevPos
 * @property {THREE.Vector3} currPos
 * @property {THREE.Vector3} vel
 * @property {boolean} fromPlayer
 * @property {boolean} isRicochet
 * @property {boolean} homing
 * @property {any} target
 * @property {number} damage
 * @property {number} life
 * @property {boolean} inScreen
 *
 * @typedef {Object} RingSlot
 * @property {THREE.Group} mesh
 * @property {THREE.Vector3} prevPos
 * @property {THREE.Vector3} currPos
 * @property {boolean} isUpgrade
 * @property {number} age
 * @property {boolean} spawnIngress
 * @property {boolean} inScreen
 */

const PROJECTILE_POOL_CAP = 180;
const FIREBALL_POOL_CAP = 40;
const FIREBALL_MAX_PUFFS = 10;
const DEBRIS_POOL_CAP = 36;
const RING_POOL_CAP = 5;

const [v3, q4] = [() => new THREE.Vector3(), () => new THREE.Quaternion()];
/**
 * @template {Record<string, any>} T
 * @param {string} ks
 * @param {T} extra
 * @returns {Record<string, number> & T}
 */
const zeros = (ks, extra) =>
  /** @type {any} */ (Object.assign(Object.fromEntries(ks.split(' ').map((k) => [k, 0])), extra));

const ENEMY_DEFAULTS = zeros(
  'baseX baseY hp detachedMask scorch agonyTimer agonyDur agonySparkTimer agonyVelX agonyVelY agonyVelZ agonyRoll agonyPitch rollBias age patternOffset fireTimer',
  {
    maxHp: 24,
    dmgVisualDirty: false,
    dying: false,
    agonyMidShedDone: false,
    agonySpinDir: 1,
    fireRateMul: 1,
    jumpHeightMul: 1,
    spawnIngress: false,
    pattern: 'weave',
    inScreen: false,
  }
);
const DEBRIS_DEFAULTS = zeros('age sparkTimer', {
  partId: /** @type {string | null} */ (null),
  scale: 1,
  baseScale: 1,
  mass: 1,
  gravity: 22,
  isPlayerDebris: false,
  isBossDebris: false,
  life: 2.2,
  sparkInterval: 0.14,
  splashed: false,
});
const FB_DEFAULTS = zeros('shockAge age', {
  isRicochet: false,
  noShock: false,
  coreScale: 1,
  shockScale: 1,
  coreOpacity: 1,
  shockOpacity: 0.9,
  puffOpacity: 0.85,
  puffCount: 4,
  life: 0.85,
  scale: 1,
});

function createEnemySlot(dynamicGroup, kind, mesh, scoreVal, variant = 0) {
  mesh.visible = false;
  mesh.matrixWorldAutoUpdate = false;
  dynamicGroup.add(mesh);
  const baseScale = mesh.scale.x || 1;
  return {
    ...ENEMY_DEFAULTS,
    kind,
    variant,
    baseScale,
    mesh,
    prevPos: v3(),
    currPos: v3(),
    prevQuat: q4(),
    currQuat: q4(),
    partDmg: new Float32Array(8),
    radius: getEnemyBroadphaseRadius({ kind, variant, baseScale }),
    scoreVal,
  };
}

function createFireballSlot(maxPuffs) {
  const group = Object.assign(new THREE.Object3D(), { visible: false });
  const puffs = Array.from({ length: maxPuffs }, (_, i) => ({
    visible: false,
    position: v3(),
    scale: 1,
    rot: 0,
    rotVel: 0,
    seed: (i * 0.137) % 1,
    heat: 0.95,
    drag: 2.6,
    buoyancy: 1.8,
    delay: 0,
    alphaMul: 0.86,
    erosionScale: 0.92,
    userData: { vel: v3(), baseScale: 0.72 + (i % 4) * 0.16 },
  }));
  return { ...FB_DEFAULTS, group, puffs, shockQuat: q4() };
}

/**
 * Pre-allocates ALL gameplay entity pools (projectiles, enemies, G-rings, fireballs, debris)
 * once at boot (with optional lazy sector hydration via `deferSectors`) for zero runtime allocations.
 * @param {THREE.Group} dynamicGroup
 * @param {EnemyTextures} textures
 * @param {{ deferSectors?: boolean }} [opts={}]
 */
export function createWorldArenas(dynamicGroup, textures, { deferSectors = false } = {}) {
  const pGeo = cyl(0.11, 0.11, 3.2, 6).rotateX(Math.PI / 2);
  const rGeo = cyl(0.065, 0.065, 2.1, 5).rotateX(Math.PI / 2);
  /** @type {Record<string, { geo: THREE.BufferGeometry, mat: THREE.MeshBasicMaterial, inst: THREE.InstancedMesh }>} */
  const boltVariants = {};
  const matToVariant = new Map();
  /** @type {Array<[string, THREE.BufferGeometry, keyof typeof FACTION_ENERGY]>} */
  const boltSpecs = [
    ['single', pGeo, 'playerBolt'],
    ['hyper', pGeo, 'hyperBolt'],
    ['homing', oct(0.45, 0), 'homingBolt'],
    ['enemy', ico(0.36, 0), 'enemyBolt'],
    ['ricochet', rGeo, 'ricochetBolt'],
  ];
  for (const [k, geo, energyKey] of boltSpecs) {
    const mat = new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY[energyKey]) });
    const inst = Object.assign(new THREE.InstancedMesh(geo, mat, PROJECTILE_POOL_CAP), {
      count: 0,
      visible: false,
      frustumCulled: false,
    });
    dynamicGroup.add(inst);
    boltVariants[k] = { geo, mat, inst };
    matToVariant.set(mat, boltVariants[k]);
  }
  const [boltList, _projMat4, _unitScale] = [
    Object.values(boltVariants),
    new THREE.Matrix4(),
    new THREE.Vector3(1, 1, 1),
  ];
  /** @type {ArenaPool} */
  const projectilePool = new ArenaPool(PROJECTILE_POOL_CAP, () => {
    const mesh = Object.assign(new THREE.Object3D(), { visible: false, material: boltVariants.single.mat });
    return {
      mesh,
      prevPos: v3(),
      currPos: v3(),
      vel: v3(),
      fromPlayer: true,
      isRicochet: false,
      homing: false,
      target: null,
      damage: 12,
      life: 0,
      inScreen: false,
    };
  });

  /** @type {ReturnType<typeof createEnemySlot>[]} */
  const allEnemySlots = [];
  /** @param {ReturnType<typeof createEnemySlot>[]} slots */
  const onHydrate = (slots) => slots.forEach((s) => allEnemySlots.push(s));
  const [eager, lazy] = [{ onHydrate }, { lazy: Boolean(deferSectors), onHydrate }];
  /** @type {Array<[string, number, (i: number) => THREE.Group, number, { lazy?: boolean, onHydrate: typeof onHydrate }, boolean?]>} */
  const enemyPoolSpecs = [
    ['xfoil', 14, () => createXFoilMesh(textures), 250, eager],
    ['skimmer', 6, () => createHydroSkimmerMesh(textures), 350, eager],
    ['frigate', 4, () => createFrigateMesh(textures), 800, eager],
    ['crawler', 8, () => createCrawlerMesh(textures), 380, lazy],
    ['gunship', 6, () => createGunshipMesh(textures), 620, lazy],
    ['interceptor', 14, () => createInterceptorMesh(textures), 300, lazy],
    ['wasp', 12, (i) => createWaspMesh(textures, i), 320, lazy, true],
    ['piranha', 8, () => createPiranhaMesh(textures), 400, lazy],
    ['cayman', 6, () => createCaymanMesh(textures), 680, lazy],
  ];
  const enemyPools = Object.fromEntries(
    enemyPoolSpecs.map(([k, cap, mk, score, opts, hasVar]) => [
      k,
      new ArenaPool(cap, (i) => createEnemySlot(dynamicGroup, k, mk(i), score, hasVar ? i % 2 : 0), opts),
    ])
  );
  const enemyPoolList = Object.values(enemyPools);

  /** @param {boolean} isUpgrade @returns {RingSlot} */
  const mkRing = (isUpgrade) => {
    const mesh = Object.assign(createGRing(isUpgrade), { visible: false, matrixWorldAutoUpdate: false });
    dynamicGroup.add(mesh);
    return { mesh, prevPos: v3(), currPos: v3(), isUpgrade, age: 0, spawnIngress: false, inScreen: false };
  };
  const ringPools = {
    standard: new ArenaPool(RING_POOL_CAP, () => mkRing(false)),
    upgrade: new ArenaPool(RING_POOL_CAP, () => mkRing(true)),
  };
  const ringPoolList = [ringPools.standard, ringPools.upgrade];
  const allRingSlots = [...ringPools.standard.slots, ...ringPools.upgrade.slots];

  const pyroBatches = createPyroBatches(dynamicGroup, {
    maxFireballs: FIREBALL_POOL_CAP,
    maxPuffsPerFireball: FIREBALL_MAX_PUFFS,
  });
  const pyroColors = {
    fbCore: hdrColor(FACTION_ENERGY.fbCore),
    fbShock: hdrColor(FACTION_ENERGY.fbShock),
    ricCore: hdrColor(FACTION_ENERGY.ricochetCore),
    ricShock: hdrColor(FACTION_ENERGY.ricochetShock),
  };
  const fireballPool = new ArenaPool(FIREBALL_POOL_CAP, () => createFireballSlot(FIREBALL_MAX_PUFFS));

  /** @type {Record<string, THREE.BufferGeometry>} */
  const rawDebrisGeos = {};
  let debrisHydrated = false;
  const ensureDebrisGeos = () => {
    if (debrisHydrated) return rawDebrisGeos;
    debrisHydrated = true;
    Object.assign(rawDebrisGeos, createArwingDebrisGeometries(0.68), createEnemyDebrisGeometries());
    for (const geo of Object.values(rawDebrisGeos))
      if (!geo.attributes?.aAoOcc) bakeAssemblyVertexAO([geo], { radius: 1.8, strength: 1.35, hemiWeight: 0.25 });
    return rawDebrisGeos;
  };
  if (!deferSectors) ensureDebrisGeos();
  const debrisGeos = new Proxy(rawDebrisGeos, {
    get: (t, p) => (ensureDebrisGeos(), t[/** @type {string} */ (p)]),
    has: (t, p) => (ensureDebrisGeos(), p in t),
    ownKeys: (t) => (ensureDebrisGeos(), Reflect.ownKeys(t)),
    getOwnPropertyDescriptor: (t, p) => (ensureDebrisGeos(), Reflect.getOwnPropertyDescriptor(t, p)),
  });
  const debrisMat = applyAmbientOcclusion(
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.34 })
  );
  const debrisPool = new ArenaPool(
    DEBRIS_POOL_CAP,
    () => {
      const mesh = Object.assign(new THREE.Mesh(ensureDebrisGeos().wing_tip_r, debrisMat), {
        visible: false,
        matrixWorldAutoUpdate: false,
      });
      dynamicGroup.add(mesh);
      return {
        ...DEBRIS_DEFAULTS,
        mesh,
        prevPos: v3(),
        currPos: v3(),
        prevQuat: q4(),
        currQuat: q4(),
        vel: v3(),
        angVel: v3(),
      };
    },
    { lazy: deferSectors }
  );

  /** @type {ArenaPool[]} */
  const allPools = [projectilePool, ...enemyPoolList, ...ringPoolList, fireballPool, debrisPool];
  /** @param {'releaseAll' | 'resetDeterministic'} m */
  const runPools = (m) => {
    allPools.forEach((p) => p[m]());
    resetPyroContinuous(pyroBatches);
  };
  const hydrateDebrisPool = () => Boolean(debrisPool.hydrate());

  return {
    boltVariants,
    fbInsts: pyroBatches.fbInsts,
    pyroExtraInsts: pyroBatches.pyroExtraInsts,
    projectilePool,
    enemyPools,
    enemyPoolList,
    allEnemySlots,
    ringPools,
    ringPoolList,
    allRingSlots,
    fireballPool,
    debrisPool,
    debrisGeos,
    /** @param {string} k */
    acquireEnemy: (k) => (enemyPools[k] || enemyPools.xfoil).acquire(),
    /** @param {boolean} u */
    acquireRing: (u) => (u ? ringPools.upgrade : ringPools.standard).acquire(),
    hydrateDebrisPool,
    /** @param {number} [level=0] */
    hydrateSectorPools(level = 0) {
      const keys =
        level === 2
          ? ['crawler', 'gunship', 'interceptor']
          : level === 3
            ? ['wasp', 'piranha', 'cayman']
            : ['crawler', 'gunship', 'interceptor', 'wasp', 'piranha', 'cayman'];
      let h = false;
      for (const k of keys) if (enemyPools[k].hydrate()) h = true;
      return (level === 0 && hydrateDebrisPool()) || h;
    },
    releaseAll: () => runPools('releaseAll'),
    resetDeterministic: () => runPools('resetDeterministic'),
    getStats() {
      const enemyActive = enemyPoolList.reduce((s, p) => s + p.activeCount, 0);
      const enemyCap = enemyPoolList.reduce((s, p) => s + p.capacity, 0);
      return {
        projActive: projectilePool.activeCount,
        projCap: projectilePool.capacity,
        enemyActive,
        enemyCap,
        ringActive: ringPools.standard.activeCount + ringPools.upgrade.activeCount,
        ringCap: allRingSlots.length,
        fbActive: fireballPool.activeCount,
        fbCap: fireballPool.capacity,
        debrisActive: debrisPool.activeCount,
        debrisCap: debrisPool.capacity,
      };
    },
    syncProjectileInstances() {
      for (const b of boltList) b.inst.count = 0;
      for (let i = 0; i < projectilePool.activeCount; i++) {
        const p = projectilePool.slots[projectilePool.activeIndices[i]];
        if (!p.mesh.visible) continue;
        const v = matToVariant.get(p.mesh.material) || boltVariants.single;
        v.inst.setMatrixAt(v.inst.count++, _projMat4.compose(p.mesh.position, p.mesh.quaternion, _unitScale));
      }
      for (const { inst } of boltList) {
        inst.visible = inst.count > 0;
        if (inst.count <= 0) continue;
        inst.instanceMatrix.clearUpdateRanges?.();
        inst.instanceMatrix.addUpdateRange?.(0, inst.count * 16);
        inst.instanceMatrix.needsUpdate = true;
      }
    },
    /** @type {(cam?: THREE.Camera | null, wy?: number, pre?: any, sb?: any, so?: any) => void} */
    syncFireballInstances: (cam = null, wy = 0, pre = null, sb = null, so = null) =>
      syncPyroBatches(pyroBatches, fireballPool, pyroColors, cam, wy, pre, sb, so),
    /** @param {string} p */
    setPyroPreset: (p) => setPyroPreset(pyroBatches, p),
    /** @param {THREE.Vector3} p @param {number} c @param {any} o */
    emitPyroSparks: (p, c, o) => emitPyroSparks(pyroBatches, p, c, o),
    /** @param {THREE.Vector3} p @param {any} o */
    emitPyroSmoke: (p, o) => emitPyroSmoke(pyroBatches, p, o),
    /** @param {THREE.Vector3} p @param {any} o */
    pushPyroFlame: (p, o) => pushPyroFlame(pyroBatches, p, o),
    /** @param {number} dt @param {number} ws @param {number} wy */
    stepPyroContinuous: (dt, ws, wy) => stepPyroContinuous(pyroBatches, dt, ws, wy),
    resetPyroContinuous: () => resetPyroContinuous(pyroBatches),
  };
}
