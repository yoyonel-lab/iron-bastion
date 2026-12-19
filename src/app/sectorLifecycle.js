import * as THREE from 'three';

import { ARWING_SCALE } from '../core/worldSpecs.js';
import { SHIP_HITBOX_PARTS } from '../physics/entityHitboxes.js';
import { loadPrecomputedAoUv2 } from '../graphics/aoUv2Binary.js';
import { stripUnusedBasicAttributes } from '../graphics/gpuResourceManager.js';
import { createArwingRig } from '../entities/ArwingRig.js';
import { createWorldArenas } from '../entities/worldArenas.js';
import {
  spawnCorridorScenery,
  createSpeedLines,
  getGRingMaterials,
  updateGRingAnimations,
} from '../entities/scenery.js';
import { syncEnemyDamageVisuals } from '../entities/enemyDebris.js';
import { spawnCanyonScenery } from '../entities/canyonScenery.js';
import { spawnJungleScenery } from '../entities/jungleScenery.js';
import { createIronBastionBoss } from '../entities/IronBastionBoss.js';
import { getS1EnemyBakedAoMaterials, getS2EnemyBakedAoMaterials } from '../entities/enemies.js';
import { getS3EnemyBakedAoMaterials } from '../entities/amazonEnemies.js';
import { createCanyonGoliathBoss } from '../entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../entities/AmazonBoaBoss.js';

export {
  getGRingMaterials,
  loadPrecomputedAoUv2,
  stripUnusedBasicAttributes,
  syncEnemyDamageVisuals,
  updateGRingAnimations,
};

const SCENERY_META_KEYS = Object.freeze([
  'instancedMeshes',
  'shadowBatches',
  'syncInstances',
  'getLodStats',
  'bossBackdrop',
  'waterfallRig',
]);

export const SECTOR_MANIFEST = Object.freeze({
  1: Object.freeze({
    level: 1,
    key: 's1',
    owner: 'sceneryS1',
    scope: 'sector-1',
    bossOwner: 'boss1',
    floorY: 0,
    lazy: false,
    createBoss: createIronBastionBoss,
    spawnScenery: (group, materials) => spawnCorridorScenery(group, materials),
    hydrateTextures: null,
    getEnemyAoMaterials: getS1EnemyBakedAoMaterials,
    bindEnemyAo: (gfx, mats) => gfx.bindS1EnemiesBakedAo?.(mats),
    buildShadowRegistration: (list, boss) => ({
      level: 1,
      sceneryList: list,
      extraStaticMeshes: [{ root: boss.carrierHull, sourceVisibility: boss.root, phase2Only: true }],
    }),
    buildReflectionRegistration: (list) => ({ level: 1, sceneryList: list }),
  }),
  2: Object.freeze({
    level: 2,
    key: 's2',
    owner: 'sceneryS2',
    scope: 'sector-2',
    bossOwner: 'boss2',
    floorY: 0,
    lazy: true,
    createBoss: createCanyonGoliathBoss,
    spawnScenery: (group, materials) => spawnCanyonScenery(group, materials),
    hydrateTextures: (gfx) => gfx.hydrateCanyonPhotogrammetry?.(),
    getEnemyAoMaterials: getS2EnemyBakedAoMaterials,
    bindEnemyAo: (gfx, mats) => gfx.bindS2EnemiesBakedAo?.(mats),
    buildShadowRegistration: (list) => ({ level: 2, sceneryList: list }),
    buildReflectionRegistration: (list) => ({ level: 2, sceneryList: list }),
  }),
  3: Object.freeze({
    level: 3,
    key: 's3',
    owner: 'sceneryS3',
    scope: 'sector-3',
    bossOwner: 'boss3',
    floorY: 14,
    lazy: true,
    createBoss: createAmazonBoaBoss,
    spawnScenery: (group, materials, oceanMat, gm) => spawnJungleScenery(group, materials, oceanMat, gm),
    hydrateTextures: (gfx) => {
      gfx.hydrateDeferredTextures?.();
      gfx.hydrateJunglePhotogrammetry?.();
    },
    getEnemyAoMaterials: getS3EnemyBakedAoMaterials,
    bindEnemyAo: (gfx, mats) => gfx.bindS3EnemiesBakedAo?.(mats),
    buildShadowRegistration: (list, _boss, oceanMat) => {
      const bd = list.bossBackdrop;
      return {
        level: 3,
        sceneryList: list,
        extraStaticMeshes: [
          { root: bd, sourceVisibility: bd, phase2Only: true, includeWhenScrolling: true, scrollMinZ: -265 },
        ],
        skipMaterials: oceanMat ? new Set([oceanMat]) : null,
      };
    },
    buildReflectionRegistration: (list, oceanMat) => {
      const bd = list.bossBackdrop;
      return {
        level: 3,
        sceneryList: list,
        extraStaticMeshes: [{ root: bd, sourceVisibility: bd }],
        skipMaterials: oceanMat ? new Set([oceanMat]) : null,
      };
    },
  }),
});

export function tagSceneryOwner(gm, list, owner, scope) {
  if (!gm || !list) return;
  if (list.bossBackdrop) gm.tagResource(list.bossBackdrop, { owner, scope });
  for (let i = 0; i < list.length; i++) if (list[i]?.mesh) gm.tagResource(list[i].mesh, { owner, scope });
  list.instancedMeshes?.forEach((m) => gm.tagResource(m, { owner, scope }));
}

export function finalizeScenery(target, built, gm, owner, scope) {
  target.length = 0;
  for (let i = 0; i < built.length; i++) target.push(built[i]);
  for (const k of SCENERY_META_KEYS) if (built[k]) target[k] = built[k];
  tagSceneryOwner(gm, target, owner, scope);
  if (target.bossBackdrop) {
    target.bossBackdrop.visible = false;
    stripUnusedBasicAttributes(target.bossBackdrop);
  }
  for (const item of target) {
    if (!item?.mesh) continue;
    item.mesh.visible = false;
    stripUnusedBasicAttributes(item.mesh);
  }
  target.instancedMeshes?.forEach((m) => (m.visible = false));
}

export function addBoss(scene, gm, bossObj, owner, scope) {
  bossObj.root.visible = false;
  gm?.tagResource(bossObj.root, { owner, scope });
  scene.add(bossObj.root);
  return bossObj;
}

export function buildWorldEntities(gfx, deferSectors = false, preset = 'HIGH') {
  const { scene, textures, materials, oceanMat, gpuManager: gm } = gfx;
  const { staticShadows, precomputedGi, waterReflections, shipReflections } = gfx;
  const arwing = createArwingRig(textures, { preset });
  arwing.shipRoot.scale.setScalar(ARWING_SCALE);
  arwing.hitboxParts = SHIP_HITBOX_PARTS;
  gm?.tagResource(arwing.shipRoot, { owner: 'arwing', scope: 'global' });
  scene.add(arwing.shipRoot);
  arwing.shipRoot.position.set(0, 6.5, 0);

  const s1 = SECTOR_MANIFEST[1];
  const s2 = SECTOR_MANIFEST[2];
  const s3 = SECTOR_MANIFEST[3];
  const boss = addBoss(scene, gm, s1.createBoss(materials), s1.bossOwner, s1.scope);
  const canyonBoss = addBoss(scene, gm, s2.createBoss(materials), s2.bossOwner, s2.scope);
  const boaBoss = addBoss(scene, gm, s3.createBoss(materials), s3.bossOwner, s3.scope);

  const worldPropsGroup = new THREE.Group();
  scene.add(worldPropsGroup);
  const sceneryList = s1.spawnScenery(worldPropsGroup, materials);
  const canyonSceneryList = [];
  const jungleSceneryList = [];
  const listsByLevel = { 1: sceneryList, 2: canyonSceneryList, 3: jungleSceneryList };

  tagSceneryOwner(gm, sceneryList, s1.owner, s1.scope);
  staticShadows?.registerSectorCasters?.(s1.buildShadowRegistration(sceneryList, boss, oceanMat));
  waterReflections?.registerArwingProxy?.(arwing);
  shipReflections?.bindArwing?.(arwing);
  gfx.bindArwingBakedAo?.(arwing);
  waterReflections?.registerSectorProxies?.(s1.buildReflectionRegistration(sceneryList, oceanMat));
  precomputedGi?.registerSector?.({ level: 1, sceneryList, floorY: s1.floorY });

  const speedLines = createSpeedLines(scene);
  const dynamicGroup = new THREE.Group();
  gm?.tagResource(dynamicGroup, { owner: 'arenas', scope: 'global' });
  scene.add(dynamicGroup);
  const arenas = createWorldArenas(dynamicGroup, textures, { deferSectors });
  s1.bindEnemyAo(gfx, s1.getEnemyAoMaterials(textures));

  const done = { s2: false, s2r: false, s3: false, s3r: false };
  const spawnSec = (lvl) => {
    const spec = SECTOR_MANIFEST[lvl];
    if (!spec?.lazy || done[spec.key]) return false;
    done[spec.key] = true;
    spec.hydrateTextures?.(gfx);
    spec.bindEnemyAo(gfx, spec.getEnemyAoMaterials(textures));
    const built = spec.spawnScenery(worldPropsGroup, materials, oceanMat, gm);
    finalizeScenery(listsByLevel[lvl], built, gm, spec.owner, spec.scope);
    return true;
  };
  const regSec = (lvl) => {
    const spec = SECTOR_MANIFEST[lvl];
    const regKey = spec ? `${spec.key}r` : '';
    if (!spec?.lazy || done[regKey]) return false;
    done[regKey] = true;
    const list = listsByLevel[lvl];
    staticShadows?.registerSectorCasters?.(spec.buildShadowRegistration(list, null, oceanMat));
    waterReflections?.registerSectorProxies?.(spec.buildReflectionRegistration(list, oceanMat));
    precomputedGi?.registerSector?.({ level: lvl, sceneryList: list, floorY: spec.floorY });
    return true;
  };
  const hydrateSector = (lvl, { pools = true, register = true } = {}) => {
    if (!SECTOR_MANIFEST[lvl]?.lazy) return false;
    const a = spawnSec(lvl);
    const b = register ? regSec(lvl) : false;
    const c = pools ? Boolean(arenas.hydrateSectorPools?.(lvl)) : false;
    return a || b || c;
  };
  const ensureAllSectorsHydrated = () => {
    gfx.hydrateDeferredEnv?.();
    hydrateSector(2);
    hydrateSector(3);
  };
  if (!deferSectors) ensureAllSectorsHydrated();

  const w = { arwing, boss, canyonBoss, boaBoss, sceneryList, canyonSceneryList, jungleSceneryList };
  return Object.assign(w, { speedLines, arenas, hydrateSector, ensureAllSectorsHydrated });
}

export function scheduleSecondaryPrecompile(b) {
  const { gfx, world, splash, settings, audio, replayCloud, refs } = b;
  const isMobile = settings?.preset === 'MOBILE';
  const yieldGap = (ms) => new Promise((r) => setTimeout(r, ms));
  setTimeout(() => {
    refs.ensureReplayRecorder?.().catch(() => {});
    refs.telemetry?.ensureLoaded?.().catch(() => {});
    audio?.prewarmBuffersAsync?.();
  }, 40);
  setTimeout(() => replayCloud?.ensureLoaded?.().catch(() => {}), 1200);
  setTimeout(async () => {
    try {
      const gap = isMobile ? 20 : 18;
      const steps = [
        () => gfx.hydrateDeferredEnv?.(1, 'tex'),
        () => gfx.hydrateDeferredEnv?.(1, 'ring'),
        () => gfx.hydrateDeferredEnv?.(2, 'tex'),
        () => gfx.hydrateDeferredEnv?.(2, 'ring'),
        () => world.arenas?.hydrateDebrisPool?.(),
        () => world.hydrateSector?.(2, { pools: false, register: false }),
        () => world.hydrateSector?.(2, { pools: false, register: true }),
        () => world.arenas?.hydrateSectorPools?.(2),
        () => gfx.hydrateDeferredTextureStep?.()?.hydrated,
        () => gfx.hydrateDeferredTextureStep?.()?.hydrated,
        () => gfx.hydrateDeferredTextureStep?.()?.hydrated,
        () => world.hydrateSector?.(3, { pools: false, register: false }),
        () => world.hydrateSector?.(3, { pools: false, register: true }),
        () => world.arenas?.hydrateSectorPools?.(3),
      ];
      for (const step of steps) if (step()) await yieldGap(gap);
      const bosses = [world.boss, world.canyonBoss, world.boaBoss];
      const sceneryLists = [world.sceneryList, world.canyonSceneryList, world.jungleSceneryList];
      await gfx.precompileSceneShadersAsync(
        {
          bosses,
          sceneryLists,
          arenas: world.arenas,
          arwing: world.arwing,
          speedLines: world.speedLines,
          includeEnv: true,
          includeVistaRings: true,
        },
        { batchSize: 4, maxItemsPerSlice: isMobile ? 1 : 2, syncBudgetMs: isMobile ? 2.5 : 4, yieldMs: gap }
      );
      splash.mark('wave2CompileEndMs');
    } catch {}
  }, 160);
}
