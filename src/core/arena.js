import * as THREE from 'three';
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
} from '../entities/enemies.js';
import { createGRing } from '../entities/scenery.js';

/** Explicit entity lifecycle states for Arena slots and scenery. */
export const LIFE_STATE = Object.freeze({
  FREE: 0,
  ACTIVE_IN_SCREEN: 1,
  ACTIVE_OFFSCREEN: 2,
  DYING: 3,
});

/**
 * Fixed-capacity pre-allocated Arena memory pool.
 * Zero runtime heap/GPU allocations, O(1) acquire/release, no array splicing.
 */
export class ArenaPool {
  constructor(capacity, factory) {
    this.capacity = capacity;
    this.slots = new Array(capacity);
    this.freeStack = new Int16Array(capacity);
    this.activeIndices = new Int16Array(capacity);
    this.slotToActivePos = new Int16Array(capacity);
    this.activeCount = 0;
    this.freeTop = capacity;

    for (let i = 0; i < capacity; i++) {
      const slot = factory(i);
      slot.poolIdx = i;
      slot.genId = 0;
      slot.lifeState = LIFE_STATE.FREE;
      slot.alive = false;
      this.slots[i] = slot;
      this.freeStack[i] = capacity - 1 - i;
      this.slotToActivePos[i] = -1;
    }
  }

  acquire() {
    let idx;
    if (this.freeTop > 0) {
      idx = this.freeStack[--this.freeTop];
    } else {
      // Deterministic ring-recycle of oldest active slot if pool saturated
      idx = this.activeIndices[0];
      this.releaseSlotIndex(idx);
      idx = this.freeStack[--this.freeTop];
    }
    const pos = this.activeCount++;
    this.activeIndices[pos] = idx;
    this.slotToActivePos[idx] = pos;
    const slot = this.slots[idx];
    slot.genId++;
    slot.lifeState = LIFE_STATE.ACTIVE_OFFSCREEN;
    slot.alive = true;
    return slot;
  }

  releaseSlotIndex(idx) {
    const pos = this.slotToActivePos[idx];
    if (pos < 0) return;
    const lastPos = --this.activeCount;
    if (pos !== lastPos) {
      const movedIdx = this.activeIndices[lastPos];
      this.activeIndices[pos] = movedIdx;
      this.slotToActivePos[movedIdx] = pos;
    }
    this.slotToActivePos[idx] = -1;
    this.freeStack[this.freeTop++] = idx;

    const slot = this.slots[idx];
    slot.lifeState = LIFE_STATE.FREE;
    slot.alive = false;
    if (slot.mesh) slot.mesh.visible = false;
    if (slot.group) slot.group.visible = false;
  }

  releaseAll() {
    while (this.activeCount > 0) {
      this.releaseSlotIndex(this.activeIndices[this.activeCount - 1]);
    }
  }
}

/**
 * Pre-allocates ALL gameplay entities (projectiles, enemies, G-rings, fireballs)
 * and their Three.js geometries/materials once at boot.
 */
export function createWorldArenas(dynamicGroup, textures) {
  // --- 1. Projectile Arena (180 slots, 3 shared geometries, 4 shared materials) ---
  const playerBoltGeo = new THREE.CylinderGeometry(0.11, 0.11, 3.2, 6);
  playerBoltGeo.rotateX(Math.PI / 2);
  const homingBoltGeo = new THREE.OctahedronGeometry(0.45, 0);
  const enemyBoltGeo = new THREE.IcosahedronGeometry(0.36, 0);

  const playerBoltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 2.8, 1.3) });
  const hyperBoltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.4, 3.6) });
  const homingBoltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 2.1, 0.4) });
  const enemyBoltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 0.65, 0.3) });

  const makeBoltInst = (geo, mat) => {
    const inst = new THREE.InstancedMesh(geo, mat, 180);
    inst.count = 0;
    inst.frustumCulled = false;
    dynamicGroup.add(inst);
    return inst;
  };

  const boltVariants = {
    single: { geo: playerBoltGeo, mat: playerBoltMat, inst: makeBoltInst(playerBoltGeo, playerBoltMat) },
    hyper: { geo: playerBoltGeo, mat: hyperBoltMat, inst: makeBoltInst(playerBoltGeo, hyperBoltMat) },
    homing: { geo: homingBoltGeo, mat: homingBoltMat, inst: makeBoltInst(homingBoltGeo, homingBoltMat) },
    enemy: { geo: enemyBoltGeo, mat: enemyBoltMat, inst: makeBoltInst(enemyBoltGeo, enemyBoltMat) },
  };
  const _projMat4 = new THREE.Matrix4();
  const _unitScale = new THREE.Vector3(1, 1, 1);

  const projectilePool = new ArenaPool(180, () => {
    const mesh = new THREE.Object3D();
    mesh.visible = false;
    mesh.material = playerBoltMat;
    return {
      mesh,
      prevPos: new THREE.Vector3(),
      currPos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      fromPlayer: true,
      homing: false,
      target: null,
      damage: 12,
      life: 0,
      inScreen: false,
    };
  });

  // --- 2. Enemy Arenas (fixed slots per craft class, zero runtime Mesh/Material alloc) ---
  const makeEnemySlot = (kind, mesh, radius, scoreVal) => {
    mesh.visible = false;
    dynamicGroup.add(mesh);
    return {
      kind,
      mesh,
      prevPos: new THREE.Vector3(),
      currPos: new THREE.Vector3(),
      prevQuat: new THREE.Quaternion(),
      currQuat: new THREE.Quaternion(),
      baseX: 0,
      baseY: 0,
      hp: 0,
      radius,
      scoreVal,
      age: 0,
      patternOffset: 0,
      pattern: 'weave',
      fireTimer: 0,
      inScreen: false,
    };
  };

  const enemyPools = {
    xfoil: new ArenaPool(14, () => makeEnemySlot('xfoil', createXFoilMesh(textures), 2.4, 250)),
    skimmer: new ArenaPool(6, () => makeEnemySlot('skimmer', createHydroSkimmerMesh(textures), 2.4, 350)),
    frigate: new ArenaPool(4, () => makeEnemySlot('frigate', createFrigateMesh(textures), 4.5, 800)),
    crawler: new ArenaPool(8, () => makeEnemySlot('crawler', createCrawlerMesh(textures), 2.5, 380)),
    gunship: new ArenaPool(6, () => makeEnemySlot('gunship', createGunshipMesh(textures), 3.4, 620)),
    interceptor: new ArenaPool(14, () => makeEnemySlot('interceptor', createInterceptorMesh(textures), 2.2, 300)),
    wasp: new ArenaPool(12, (i) => makeEnemySlot('wasp', createWaspMesh(textures, i), 2.3, 320)),
    piranha: new ArenaPool(8, () => makeEnemySlot('piranha', createPiranhaMesh(textures), 2.6, 400)),
    cayman: new ArenaPool(6, () => makeEnemySlot('cayman', createCaymanMesh(textures), 3.6, 680)),
  };

  // Fixed flat view of all enemy slots (never grows/shrinks, zero GC)
  const allEnemySlots = [
    ...enemyPools.xfoil.slots,
    ...enemyPools.skimmer.slots,
    ...enemyPools.frigate.slots,
    ...enemyPools.crawler.slots,
    ...enemyPools.gunship.slots,
    ...enemyPools.interceptor.slots,
    ...enemyPools.wasp.slots,
    ...enemyPools.piranha.slots,
    ...enemyPools.cayman.slots,
  ];

  // --- 3. G-Ring Arena (10 slots: 5 standard, 5 upgrade) ---
  const makeRingSlot = (isUpgrade) => {
    const mesh = createGRing(isUpgrade);
    mesh.visible = false;
    dynamicGroup.add(mesh);
    return {
      mesh,
      prevPos: new THREE.Vector3(),
      currPos: new THREE.Vector3(),
      isUpgrade,
      inScreen: false,
    };
  };
  const ringPools = {
    standard: new ArenaPool(5, () => makeRingSlot(false)),
    upgrade: new ArenaPool(5, () => makeRingSlot(true)),
  };
  const allRingSlots = [...ringPools.standard.slots, ...ringPools.upgrade.slots];

  // --- 4. Fireball Arena (40 slots, 3 shared geometries, zero runtime .clone() or .dispose()) ---
  const fbCoreGeo = new THREE.IcosahedronGeometry(1.15, 1);
  const fbShockGeo = new THREE.RingGeometry(0.8, 1.35, 20);
  const fbPuffGeo = new THREE.IcosahedronGeometry(0.75, 1);

  const fireballPool = new ArenaPool(40, () => {
    const group = new THREE.Group();
    group.visible = false;

    const coreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(3.6, 2.2, 0.65),
      transparent: true,
      opacity: 1,
    });
    const shockMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(3.2, 1.4, 0.35),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const puffMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.45, 0.42, 0.14),
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });

    const core = new THREE.Mesh(fbCoreGeo, coreMat);
    const shock = new THREE.Mesh(fbShockGeo, shockMat);
    const puffs = [];
    for (let i = 0; i < 7; i++) {
      const p = new THREE.Mesh(fbPuffGeo, puffMat);
      p.userData.vel = new THREE.Vector3();
      p.userData.baseScale = 0.72 + (i % 4) * 0.16;
      group.add(p);
      puffs.push(p);
    }
    group.add(core, shock);
    dynamicGroup.add(group);

    return {
      group,
      core,
      shock,
      puffs,
      coreMat,
      shockMat,
      puffMat,
      puffCount: 4,
      age: 0,
      life: 0.65,
      scale: 1.0,
    };
  });

  const enemyPoolList = Object.values(enemyPools);
  const ringPoolList = [ringPools.standard, ringPools.upgrade];

  function acquireEnemy(kind) {
    const pool = enemyPools[kind] || enemyPools.xfoil;
    return pool.acquire();
  }

  function acquireRing(isUpgrade) {
    const pool = isUpgrade ? ringPools.upgrade : ringPools.standard;
    return pool.acquire();
  }

  function releaseAll() {
    projectilePool.releaseAll();
    for (let i = 0; i < enemyPoolList.length; i++) enemyPoolList[i].releaseAll();
    ringPools.standard.releaseAll();
    ringPools.upgrade.releaseAll();
    fireballPool.releaseAll();
  }

  function getStats() {
    let enemyActive = 0;
    for (let i = 0; i < enemyPoolList.length; i++) enemyActive += enemyPoolList[i].activeCount;
    return {
      projActive: projectilePool.activeCount,
      projCap: projectilePool.capacity,
      enemyActive,
      enemyCap: allEnemySlots.length,
      ringActive: ringPools.standard.activeCount + ringPools.upgrade.activeCount,
      ringCap: allRingSlots.length,
      fbActive: fireballPool.activeCount,
      fbCap: fireballPool.capacity,
    };
  }

  const boltList = [boltVariants.single, boltVariants.hyper, boltVariants.homing, boltVariants.enemy];

  function resolveBoltVariant(m) {
    if (m === hyperBoltMat) return boltVariants.hyper;
    if (m === homingBoltMat) return boltVariants.homing;
    if (m === enemyBoltMat) return boltVariants.enemy;
    return boltVariants.single;
  }

  function syncProjectileInstances() {
    for (let b = 0; b < boltList.length; b++) boltList[b].inst.count = 0;
    for (let i = 0; i < projectilePool.activeCount; i++) {
      const p = projectilePool.slots[projectilePool.activeIndices[i]];
      if (!p.mesh.visible) continue;
      const v = resolveBoltVariant(p.mesh.material);
      _projMat4.compose(p.mesh.position, p.mesh.quaternion, _unitScale);
      v.inst.setMatrixAt(v.inst.count++, _projMat4);
    }
    for (let b = 0; b < boltList.length; b++) {
      const inst = boltList[b].inst;
      if (inst.count <= 0) continue;
      inst.instanceMatrix.clearUpdateRanges?.();
      inst.instanceMatrix.addUpdateRange?.(0, inst.count * 16);
      inst.instanceMatrix.needsUpdate = true;
    }
  }

  return {
    boltVariants,
    projectilePool,
    enemyPools,
    enemyPoolList,
    allEnemySlots,
    ringPools,
    ringPoolList,
    allRingSlots,
    fireballPool,
    acquireEnemy,
    acquireRing,
    releaseAll,
    getStats,
    syncProjectileInstances,
  };
}
