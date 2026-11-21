import * as THREE from 'three';
import { ArenaPool } from '../core/arena.js';
import { FACTION_ENERGY, hdrColor } from '../graphics/palette.js';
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

  const playerBoltMat = new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.playerBolt) });
  const hyperBoltMat = new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.hyperBolt) });
  const homingBoltMat = new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.homingBolt) });
  const enemyBoltMat = new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.enemyBolt) });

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
  const makeEnemySlot = (kind, mesh, radius, scoreVal, variant = 0) => {
    mesh.visible = false;
    dynamicGroup.add(mesh);
    return {
      kind,
      variant,
      baseScale: mesh.scale.x || 1,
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
    wasp: new ArenaPool(12, (i) => makeEnemySlot('wasp', createWaspMesh(textures, i), 2.3, 320, i % 2)),
    piranha: new ArenaPool(8, () => makeEnemySlot('piranha', createPiranhaMesh(textures), 2.6, 400)),
    cayman: new ArenaPool(6, () => makeEnemySlot('cayman', createCaymanMesh(textures), 3.6, 680)),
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

  const fbCoreMat = makeFbMat(hdrColor(FACTION_ENERGY.fbCore));
  const fbShockMat = makeFbMat(hdrColor(FACTION_ENERGY.fbShock), {
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const fbPuffMat = makeFbMat(hdrColor(FACTION_ENERGY.fbPuff), { depthWrite: false });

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

  const _fbPos = new THREE.Vector3();
  const _fbScale = new THREE.Vector3();
  const _fbIdentQuat = new THREE.Quaternion();

  function uploadBatchRanges(inst, alphaAttr) {
    if (inst.count <= 0) return;
    inst.instanceMatrix.clearUpdateRanges?.();
    inst.instanceMatrix.addUpdateRange?.(0, inst.count * 16);
    inst.instanceMatrix.needsUpdate = true;
    alphaAttr.clearUpdateRanges?.();
    alphaAttr.addUpdateRange?.(0, inst.count);
    alphaAttr.needsUpdate = true;
  }

  function syncFireballInstances() {
    for (let b = 0; b < fbBatches.length; b++) fbBatches[b].inst.count = 0;
    for (let i = 0; i < fireballPool.activeCount; i++) {
      const f = fireballPool.slots[fireballPool.activeIndices[i]];
      if (!f.group.visible) continue;
      const gx = f.group.position.x;
      const gy = f.group.position.y;
      const gz = f.group.position.z;
      const gs = f.group.scale.x;

      const cIdx = fbCoreBatch.inst.count++;
      _fbScale.setScalar(gs * f.coreScale);
      _projMat4.compose(f.group.position, _fbIdentQuat, _fbScale);
      fbCoreBatch.inst.setMatrixAt(cIdx, _projMat4);
      fbCoreBatch.alphaArr[cIdx] = f.coreOpacity;

      const sIdx = fbShockBatch.inst.count++;
      _fbScale.setScalar(gs * f.shockScale);
      _projMat4.compose(f.group.position, f.shockQuat, _fbScale);
      fbShockBatch.inst.setMatrixAt(sIdx, _projMat4);
      fbShockBatch.alphaArr[sIdx] = f.shockOpacity;

      for (let pi = 0; pi < f.puffCount; pi++) {
        const pf = f.puffs[pi];
        if (!pf.visible) continue;
        const pIdx = fbPuffBatch.inst.count++;
        _fbPos.set(gx + pf.position.x * gs, gy + pf.position.y * gs, gz + pf.position.z * gs);
        _fbScale.setScalar(gs * pf.scale);
        _projMat4.compose(_fbPos, _fbIdentQuat, _fbScale);
        fbPuffBatch.inst.setMatrixAt(pIdx, _projMat4);
        fbPuffBatch.alphaArr[pIdx] = f.puffOpacity;
      }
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
    acquireEnemy,
    acquireRing,
    releaseAll,
    getStats,
    syncProjectileInstances,
    syncFireballInstances,
  };
}
