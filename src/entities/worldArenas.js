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

/**
 * Pre-allocates ALL gameplay entities (projectiles, enemies, G-rings, fireballs)
 * and their Three.js geometries/materials once at boot.
 */
export function createWorldArenas(dynamicGroup, textures) {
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

  const enemyPools = {
    xfoil: new ArenaPool(14, () => makeEnemySlot('xfoil', createXFoilMesh(textures), 250)),
    skimmer: new ArenaPool(6, () => makeEnemySlot('skimmer', createHydroSkimmerMesh(textures), 350)),
    frigate: new ArenaPool(4, () => makeEnemySlot('frigate', createFrigateMesh(textures), 800)),
    crawler: new ArenaPool(8, () => makeEnemySlot('crawler', createCrawlerMesh(textures), 380)),
    gunship: new ArenaPool(6, () => makeEnemySlot('gunship', createGunshipMesh(textures), 620)),
    interceptor: new ArenaPool(14, () => makeEnemySlot('interceptor', createInterceptorMesh(textures), 300)),
    wasp: new ArenaPool(12, (i) => makeEnemySlot('wasp', createWaspMesh(textures, i), 320, i % 2)),
    piranha: new ArenaPool(8, () => makeEnemySlot('piranha', createPiranhaMesh(textures), 400)),
    cayman: new ArenaPool(6, () => makeEnemySlot('cayman', createCaymanMesh(textures), 680)),
  };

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

  // --- 4. Fireball Arena (40 slots -> 3 InstancedMeshes, 3 shared materials, zero per-slot Mesh/Mat) ---
  const fbCoreGeo = new THREE.IcosahedronGeometry(1.15, 1);
  const fbShockGeo = new THREE.RingGeometry(0.8, 1.35, 20);
  const fbPuffGeo = new THREE.IcosahedronGeometry(0.75, 1);

  const makeFbMat = (color, extra = {}) => {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, ...extra });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aFbAlpha;\nvarying float vFbAlpha;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFbAlpha = aFbAlpha;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vFbAlpha;')
        .replace('#include <opaque_fragment>', 'diffuseColor.a *= vFbAlpha;\n#include <opaque_fragment>');
    };
    mat.customProgramCacheKey = () => 'fb-inst-alpha-v1';
    return mat;
  };

  const makeFbInst = (srcGeo, mat, cap) => {
    const geo = srcGeo.clone();
    const alphaArr = new Float32Array(cap);
    const alphaAttr = new THREE.InstancedBufferAttribute(alphaArr, 1);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aFbAlpha', alphaAttr);
    const inst = new THREE.InstancedMesh(geo, mat, cap);
    inst.count = 0;
    inst.frustumCulled = false;
    dynamicGroup.add(inst);
    return { inst, alphaArr, alphaAttr };
  };

  const fbCoreMat = makeFbMat(0xffffff);
  const fbShockMat = makeFbMat(0xffffff, {
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const fbPuffMat = makeFbMat(0xffffff, { depthWrite: false });
  const _colFbCore = hdrColor(FACTION_ENERGY.fbCore);
  const _colFbShock = hdrColor(FACTION_ENERGY.fbShock);
  const _colFbPuff = hdrColor(FACTION_ENERGY.fbPuff);
  const _colRicCore = hdrColor(FACTION_ENERGY.ricochetCore);
  const _colRicShock = hdrColor(FACTION_ENERGY.ricochetShock);
  const _colRicSpark = hdrColor(FACTION_ENERGY.ricochetSpark);

  const fbCoreBatch = makeFbInst(fbCoreGeo, fbCoreMat, 40);
  const fbShockBatch = makeFbInst(fbShockGeo, fbShockMat, 40);
  const fbPuffBatch = makeFbInst(fbPuffGeo, fbPuffMat, 280);
  const fbBatches = [fbCoreBatch, fbShockBatch, fbPuffBatch];
  const fbInsts = fbBatches.map((b) => b.inst);

  const fireballPool = new ArenaPool(40, () => {
    const group = new THREE.Object3D();
    group.visible = false;
    const puffs = [];
    for (let i = 0; i < 7; i++) {
      puffs.push({
        visible: false,
        position: new THREE.Vector3(),
        scale: 1,
        userData: { vel: new THREE.Vector3(), baseScale: 0.72 + (i % 4) * 0.16 },
      });
    }
    return {
      group,
      puffs,
      isRicochet: false,
      coreScale: 1,
      shockScale: 1,
      coreOpacity: 1,
      shockOpacity: 0.9,
      puffOpacity: 0.85,
      shockQuat: new THREE.Quaternion(),
      puffCount: 4,
      age: 0,
      life: 0.65,
      scale: 1.0,
    };
  });

  // --- 5. Unified Ship + Enemy + Boss Debris Arena (36 slots, 1 shared vertex-colored material, 0 draw calls at rest) ---
  const debrisGeos = {
    ...createArwingDebrisGeometries(0.68),
    ...createEnemyDebrisGeometries(),
  };
  for (const geo of Object.values(debrisGeos)) {
    if (!geo.attributes?.aAoOcc) bakeAssemblyVertexAO([geo], { radius: 1.8, strength: 1.35, hemiWeight: 0.25 });
  }
  const debrisMat = applyAmbientOcclusion(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.34,
    })
  );
  const debrisPool = new ArenaPool(36, () => {
    const mesh = new THREE.Mesh(debrisGeos.wing_tip_r, debrisMat);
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
    debrisPool.releaseAll();
  }

  function resetDeterministic() {
    projectilePool.resetDeterministic();
    for (let i = 0; i < enemyPoolList.length; i++) enemyPoolList[i].resetDeterministic();
    ringPools.standard.resetDeterministic();
    ringPools.upgrade.resetDeterministic();
    fireballPool.resetDeterministic();
    debrisPool.resetDeterministic();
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
      if (inst.count <= 0) continue;
      inst.instanceMatrix.clearUpdateRanges?.();
      inst.instanceMatrix.addUpdateRange?.(0, inst.count * 16);
      inst.instanceMatrix.needsUpdate = true;
    }
  }

  const _fbPos = new THREE.Vector3();
  const _fbScale = new THREE.Vector3();
  const _fbIdentQuat = new THREE.Quaternion();

  function uploadBatchRanges(inst, alphaAttr) {
    if (inst.count <= 0) return;
    inst.instanceMatrix.clearUpdateRanges?.();
    inst.instanceMatrix.addUpdateRange?.(0, inst.count * 16);
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) {
      inst.instanceColor.clearUpdateRanges?.();
      inst.instanceColor.addUpdateRange?.(0, inst.count * 3);
      inst.instanceColor.needsUpdate = true;
    }
    alphaAttr.clearUpdateRanges?.();
    alphaAttr.addUpdateRange?.(0, inst.count);
    alphaAttr.needsUpdate = true;
  }

  function syncSingleFireball(f) {
    const gx = f.group.position.x;
    const gy = f.group.position.y;
    const gz = f.group.position.z;
    const gs = f.group.scale.x;
    const ric = Boolean(f.isRicochet);

    const cIdx = fbCoreBatch.inst.count++;
    _fbScale.setScalar(gs * f.coreScale);
    _projMat4.compose(f.group.position, _fbIdentQuat, _fbScale);
    fbCoreBatch.inst.setMatrixAt(cIdx, _projMat4);
    fbCoreBatch.inst.setColorAt(cIdx, ric ? _colRicCore : _colFbCore);
    fbCoreBatch.alphaArr[cIdx] = f.coreOpacity;

    const sIdx = fbShockBatch.inst.count++;
    _fbScale.setScalar(gs * f.shockScale);
    _projMat4.compose(f.group.position, f.shockQuat, _fbScale);
    fbShockBatch.inst.setMatrixAt(sIdx, _projMat4);
    fbShockBatch.inst.setColorAt(sIdx, ric ? _colRicShock : _colFbShock);
    fbShockBatch.alphaArr[sIdx] = f.shockOpacity;

    const puffCol = ric ? _colRicSpark : _colFbPuff;
    for (let pi = 0; pi < f.puffCount; pi++) {
      const pf = f.puffs[pi];
      if (!pf.visible) continue;
      const pIdx = fbPuffBatch.inst.count++;
      _fbPos.set(gx + pf.position.x * gs, gy + pf.position.y * gs, gz + pf.position.z * gs);
      _fbScale.setScalar(gs * pf.scale);
      _projMat4.compose(_fbPos, _fbIdentQuat, _fbScale);
      fbPuffBatch.inst.setMatrixAt(pIdx, _projMat4);
      fbPuffBatch.inst.setColorAt(pIdx, puffCol);
      fbPuffBatch.alphaArr[pIdx] = f.puffOpacity;
    }
  }

  function syncFireballInstances() {
    for (let b = 0; b < fbBatches.length; b++) fbBatches[b].inst.count = 0;
    for (let i = 0; i < fireballPool.activeCount; i++) {
      const f = fireballPool.slots[fireballPool.activeIndices[i]];
      if (f.group.visible) syncSingleFireball(f);
    }
    for (let b = 0; b < fbBatches.length; b++) {
      uploadBatchRanges(fbBatches[b].inst, fbBatches[b].alphaAttr);
    }
  }

  return {
    boltVariants,
    fbInsts,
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
    releaseAll,
    resetDeterministic,
    getStats,
    syncProjectileInstances,
    syncFireballInstances,
  };
}
