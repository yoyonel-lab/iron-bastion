import {
  spawnCorridorScenery,
  createSpeedLines,
  getGRingMaterials,
  updateGRingAnimations,
} from '../entities/scenery.js';
import { spawnCanyonScenery } from '../entities/canyonScenery.js';
import { spawnJungleScenery } from '../entities/jungleScenery.js';
import { createIronBastionBoss } from '../entities/IronBastionBoss.js';
import { getS1EnemyBakedAoMaterials, getS2EnemyBakedAoMaterials } from '../entities/enemies.js';
import { getS3EnemyBakedAoMaterials } from '../entities/amazonEnemies.js';
import { createCanyonGoliathBoss } from '../entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../entities/AmazonBoaBoss.js';

export { createSpeedLines, getGRingMaterials, updateGRingAnimations };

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
