import * as THREE from 'three';
import { ArenaPool } from '../core/arena.js';
import { getEnemyBroadphaseRadius } from '../physics/geometry.js';
import { FACTION_ENERGY, hdrColor } from '../graphics/palette.js';
import { applyAmbientOcclusion } from '../graphics/materials.js';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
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
import { createArwingDebrisGeometries } from './ArwingRig.js';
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
 * Pre-allocates ALL gameplay entities (projectiles, enemies, G-rings, fireballs)
 * and their Three.js geometries/materials once at boot.
 */
export function createWorldArenas(dynamicGroup, textures, { deferSectors = false } = {}) {
  // --- 1. Projectile Arena (180 slots, 4 shared geometries, 5 shared materials) ---
  const playerBoltGeo = new THREE.CylinderGeometry(0.11, 0.11, 3.2, 6);
  playerBoltGeo.rotateX(Math.PI / 2);
  const ricochetBoltGeo = new THREE.CylinderGeometry(0.065, 0.065, 2.1, 5);
  ricochetBoltGeo.rotateX(Math.PI / 2);
  const homingBoltGeo = new THREE.OctahedronGeometry(0.45, 0);
  const enemyBoltGeo = new THREE.IcosahedronGeometry(0.36, 0);

  const playerBoltMat = new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.playerBolt) });
  const hyperBoltMat = new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.hyperBolt) });
  const homingBoltMat = new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.homingBolt) });
  const enemyBoltMat = new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.enemyBolt) });
  const ricochetBoltMat = new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.ricochetBolt) });

  const makeBoltInst = (geo, mat) => {
    const inst = new THREE.InstancedMesh(geo, mat, 180);
    inst.count = 0;
    inst.visible = false;
    inst.frustumCulled = false;
    dynamicGroup.add(inst);
    return inst;
  };

  const boltVariants = {
    single: { geo: playerBoltGeo, mat: playerBoltMat, inst: makeBoltInst(playerBoltGeo, playerBoltMat) },
    hyper: { geo: playerBoltGeo, mat: hyperBoltMat, inst: makeBoltInst(playerBoltGeo, hyperBoltMat) },
    homing: { geo: homingBoltGeo, mat: homingBoltMat, inst: makeBoltInst(homingBoltGeo, homingBoltMat) },
    enemy: { geo: enemyBoltGeo, mat: enemyBoltMat, inst: makeBoltInst(enemyBoltGeo, enemyBoltMat) },
    ricochet: { geo: ricochetBoltGeo, mat: ricochetBoltMat, inst: makeBoltInst(ricochetBoltGeo, ricochetBoltMat) },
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
      isRicochet: false,
      homing: false,
      target: null,
      damage: 12,
      life: 0,
      inScreen: false,
    };
  });

  // --- 2. Enemy Arenas (fixed slots per craft class, zero runtime Mesh/Material alloc) ---
  const makeEnemySlot = (kind, mesh, scoreVal, variant = 0) => {
    mesh.visible = false;
    dynamicGroup.add(mesh);
    const baseScale = mesh.scale.x || 1;
    const radius = getEnemyBroadphaseRadius({ kind, variant, baseScale });
    return {
      kind,
      variant,
      baseScale,
      mesh,
      prevPos: new THREE.Vector3(),
      currPos: new THREE.Vector3(),
      prevQuat: new THREE.Quaternion(),
      currQuat: new THREE.Quaternion(),
      baseX: 0,
      baseY: 0,
      hp: 0,
      maxHp: 24,
      detachedMask: 0,
      scorch: 0,
      dmgVisualDirty: false,
      dying: false,
      agonyTimer: 0,
      agonyDur: 0,
      agonySparkTimer: 0,
      agonyMidShedDone: false,
      agonySpinDir: 1,
      agonyVelX: 0,
      agonyVelY: 0,
      agonyVelZ: 0,
      agonyRoll: 0,
      agonyPitch: 0,
      rollBias: 0,
      fireRateMul: 1,
      jumpHeightMul: 1,
      partDmg: new Float32Array(8),
      radius,
      scoreVal,
      age: 0,
      spawnIngress: false,
      patternOffset: 0,
      pattern: 'weave',
      fireTimer: 0,
      inScreen: false,
    };
  };

  const allEnemySlots = [];
  const onEnemyPoolHydrate = (slots) => {
    for (let i = 0; i < slots.length; i++) allEnemySlots.push(slots[i]);
  };
  const deferredPoolOpts = { lazy: Boolean(deferSectors), onHydrate: onEnemyPoolHydrate };

  const enemyPools = {
    xfoil: new ArenaPool(14, () => makeEnemySlot('xfoil', createXFoilMesh(textures), 250), {
      onHydrate: onEnemyPoolHydrate,
    }),
    skimmer: new ArenaPool(6, () => makeEnemySlot('skimmer', createHydroSkimmerMesh(textures), 350), {
      onHydrate: onEnemyPoolHydrate,
    }),
    frigate: new ArenaPool(4, () => makeEnemySlot('frigate', createFrigateMesh(textures), 800), {
      onHydrate: onEnemyPoolHydrate,
    }),
    crawler: new ArenaPool(8, () => makeEnemySlot('crawler', createCrawlerMesh(textures), 380), deferredPoolOpts),
    gunship: new ArenaPool(6, () => makeEnemySlot('gunship', createGunshipMesh(textures), 620), deferredPoolOpts),
    interceptor: new ArenaPool(
      14,
      () => makeEnemySlot('interceptor', createInterceptorMesh(textures), 300),
      deferredPoolOpts
    ),
    wasp: new ArenaPool(
      12,
      (i) => makeEnemySlot('wasp', createWaspMesh(textures, i), 320, i % 2),
      deferredPoolOpts
    ),
    piranha: new ArenaPool(8, () => makeEnemySlot('piranha', createPiranhaMesh(textures), 400), deferredPoolOpts),
    cayman: new ArenaPool(6, () => makeEnemySlot('cayman', createCaymanMesh(textures), 680), deferredPoolOpts),
  };

  let debrisPoolRef = null;
  function hydrateDebrisPool() {
    return Boolean(debrisPoolRef?.hydrate?.());
  }
  function hydrateSectorPools(level = 0) {
    let hydratedAny = false;
    const keys =
      level === 2
        ? ['crawler', 'gunship', 'interceptor']
        : level === 3
          ? ['wasp', 'piranha', 'cayman']
          : ['crawler', 'gunship', 'interceptor', 'wasp', 'piranha', 'cayman'];
    for (let i = 0; i < keys.length; i++) {
      if (enemyPools[keys[i]].hydrate()) hydratedAny = true;
    }
    if (level === 0 && hydrateDebrisPool()) hydratedAny = true;
    return hydratedAny;
  }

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
      age: 0,
      spawnIngress: false,
      inScreen: false,
    };
  };
  const ringPools = {
    standard: new ArenaPool(5, () => makeRingSlot(false)),
    upgrade: new ArenaPool(5, () => makeRingSlot(true)),
  };
  const allRingSlots = [...ringPools.standard.slots, ...ringPools.upgrade.slots];

  // --- 4. Fireball Arena (40 slots -> 3 Lot Pyro-1 InstancedMeshes: Flash, Shockwave, PBR Volumetric Clouds) ---
  const MAX_PUFFS_PER_FIREBALL = 10;
  const pyroBatches = createPyroBatches(dynamicGroup, {
    maxFireballs: 40,
    maxPuffsPerFireball: MAX_PUFFS_PER_FIREBALL,
  });
  const fbInsts = pyroBatches.fbInsts;
  const pyroColors = {
    fbCore: hdrColor(FACTION_ENERGY.fbCore),
    fbShock: hdrColor(FACTION_ENERGY.fbShock),
    ricCore: hdrColor(FACTION_ENERGY.ricochetCore),
    ricShock: hdrColor(FACTION_ENERGY.ricochetShock),
  };

  const fireballPool = new ArenaPool(40, () => {
    const group = new THREE.Object3D();
    group.visible = false;
    const puffs = [];
    for (let i = 0; i < MAX_PUFFS_PER_FIREBALL; i++) {
      puffs.push({
        visible: false,
        position: new THREE.Vector3(),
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
        userData: { vel: new THREE.Vector3(), baseScale: 0.72 + (i % 4) * 0.16 },
      });
    }
    return {
      group,
      puffs,
      isRicochet: false,
      noShock: false,
      coreScale: 1,
      shockScale: 1,
      shockAge: 0,
      coreOpacity: 1,
      shockOpacity: 0.9,
      puffOpacity: 0.85,
      shockQuat: new THREE.Quaternion(),
      puffCount: 4,
      age: 0,
      life: 0.85,
      scale: 1.0,
    };
  });

  // --- 5. Unified Ship + Enemy + Boss Debris Arena (36 slots, 1 shared vertex-colored material, 0 draw calls at rest) ---
  const rawDebrisGeos = {};
  let debrisGeosHydrated = false;
  const ensureDebrisGeos = () => {
    if (debrisGeosHydrated) return rawDebrisGeos;
    debrisGeosHydrated = true;
    Object.assign(rawDebrisGeos, createArwingDebrisGeometries(0.68), createEnemyDebrisGeometries());
    for (const geo of Object.values(rawDebrisGeos)) {
      if (!geo.attributes?.aAoOcc) bakeAssemblyVertexAO([geo], { radius: 1.8, strength: 1.35, hemiWeight: 0.25 });
    }
    return rawDebrisGeos;
  };
  if (!deferSectors) ensureDebrisGeos();
  const debrisGeos = new Proxy(rawDebrisGeos, {
    get(target, prop) {
      ensureDebrisGeos();
      return target[prop];
    },
    has(target, prop) {
      ensureDebrisGeos();
      return prop in target;
    },
    ownKeys(target) {
      ensureDebrisGeos();
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(target, prop) {
      ensureDebrisGeos();
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
  });
  const debrisMat = applyAmbientOcclusion(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.34,
    })
  );
  const debrisPool = new ArenaPool(
    36,
    () => {
      const geos = ensureDebrisGeos();
      const mesh = new THREE.Mesh(geos.wing_tip_r, debrisMat);
      mesh.visible = false;
      dynamicGroup.add(mesh);
      return {
        mesh,
        prevPos: new THREE.Vector3(),
        currPos: new THREE.Vector3(),
        prevQuat: new THREE.Quaternion(),
        currQuat: new THREE.Quaternion(),
        vel: new THREE.Vector3(),
        angVel: new THREE.Vector3(),
        partId: null,
        scale: 1,
        baseScale: 1,
        mass: 1,
        gravity: 22.0,
        isPlayerDebris: false,
        isBossDebris: false,
        age: 0,
        life: 2.2,
        sparkTimer: 0,
        sparkInterval: 0.14,
        splashed: false,
      };
    },
    { lazy: deferSectors }
  );
  debrisPoolRef = debrisPool;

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
    debrisPool.releaseAll();
    resetPyroContinuous(pyroBatches);
  }

  function resetDeterministic() {
    projectilePool.resetDeterministic();
    for (let i = 0; i < enemyPoolList.length; i++) enemyPoolList[i].resetDeterministic();
    ringPools.standard.resetDeterministic();
    ringPools.upgrade.resetDeterministic();
    fireballPool.resetDeterministic();
    debrisPool.resetDeterministic();
    resetPyroContinuous(pyroBatches);
  }

  function getStats() {
    let enemyActive = 0;
    let enemyCap = 0;
    for (let i = 0; i < enemyPoolList.length; i++) {
      enemyActive += enemyPoolList[i].activeCount;
      enemyCap += enemyPoolList[i].capacity;
    }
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
  }

  const boltList = [
    boltVariants.single,
    boltVariants.hyper,
    boltVariants.homing,
    boltVariants.enemy,
    boltVariants.ricochet,
  ];

  function resolveBoltVariant(m) {
    if (m === hyperBoltMat) return boltVariants.hyper;
    if (m === homingBoltMat) return boltVariants.homing;
    if (m === enemyBoltMat) return boltVariants.enemy;
    if (m === ricochetBoltMat) return boltVariants.ricochet;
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
      inst.visible = inst.count > 0;
      if (inst.count <= 0) continue;
      inst.instanceMatrix.clearUpdateRanges?.();
      inst.instanceMatrix.addUpdateRange?.(0, inst.count * 16);
      inst.instanceMatrix.needsUpdate = true;
    }
  }

  function syncFireballInstances(
    camera = null,
    waterY = 0,
    presetName = null,
    smokeBrightness = null,
    smokeOpacity = null
  ) {
    syncPyroBatches(
      pyroBatches,
      fireballPool,
      pyroColors,
      camera,
      waterY,
      presetName,
      smokeBrightness,
      smokeOpacity
    );
  }

  function applyPyroPreset(presetName) {
    return setPyroPreset(pyroBatches, presetName);
  }

  return {
    boltVariants,
    fbInsts,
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
    acquireEnemy,
    acquireRing,
    hydrateSectorPools,
    hydrateDebrisPool,
    releaseAll,
    resetDeterministic,
    getStats,
    syncProjectileInstances,
    syncFireballInstances,
    setPyroPreset: applyPyroPreset,
    emitPyroSparks: (pos, count, opts) => emitPyroSparks(pyroBatches, pos, count, opts),
    emitPyroSmoke: (pos, opts) => emitPyroSmoke(pyroBatches, pos, opts),
    pushPyroFlame: (pos, opts) => pushPyroFlame(pyroBatches, pos, opts),
    stepPyroContinuous: (dt, worldSpeed, waterY) => stepPyroContinuous(pyroBatches, dt, worldSpeed, waterY),
    resetPyroContinuous: () => resetPyroContinuous(pyroBatches),
  };
}
