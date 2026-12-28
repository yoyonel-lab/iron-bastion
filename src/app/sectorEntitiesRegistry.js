// @ts-check
import {
  spawnCorridorScenery,
  createSpeedLines,
  getGRingMaterials,
  updateGRingAnimations,
} from '../entities/scenery.js';
import { spawnCanyonScenery } from '../entities/canyonScenery.js';
import { spawnJungleScenery } from '../entities/jungleScenery.js';
import { getAllLevels, getLevel } from '../gameplay/levelLoader.js';
import { createIronBastionBoss } from '../entities/IronBastionBoss.js';
import { getS1EnemyBakedAoMaterials, getS2EnemyBakedAoMaterials } from '../entities/enemies.js';
import { getS3EnemyBakedAoMaterials } from '../entities/amazonEnemies.js';
import { createCanyonGoliathBoss } from '../entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../entities/AmazonBoaBoss.js';

/** World elevation (m) of the Sector 03 Guiana Amazon plateau/riverbed for GI probing. */
const S3_FLOOR_Y = 14;
/** Minimum scroll-Z (m) beyond which the S3 boss backdrop participates in static shadow bakes. */
const S3_BACKDROP_SCROLL_MIN_Z = -265;

/** Re-exported Sector 01 scenery speed-lines, level listing, and G-Ring animation helpers. */
export { createSpeedLines, getAllLevels, getGRingMaterials, updateGRingAnimations };

/**
 * @typedef {Object} SectorEntitySpec
 * @property {1 | 2 | 3} level Numeric sector index.
 * @property {string} key Short sector key (`s1` | `s2` | `s3`).
 * @property {string} owner GPU resource owner tag for scenery meshes.
 * @property {string} scope GPU resource scope tag.
 * @property {string} bossOwner GPU resource owner tag for the sector boss root.
 * @property {number} floorY Base floor elevation (m) for precomputed GI sector registration.
 * @property {boolean} lazy Whether scenery/pools may be deferred past initial boot.
 * @property {(materials: any) => any} createBoss Factory instantiating the sector boss rig.
 * @property {(group: any, materials: any, oceanMat?: any, gm?: any, levelDef?: any) => any} spawnScenery Factory spawning sector scenery props.
 * @property {(targetList: any[], group: any, overrideDef?: any, gm?: any, isActive?: () => boolean) => void} [spawnCustomProps] Optional lazy spawner for `custom:<id>` props.
 * @property {((gfx: any) => void) | null} hydrateTextures Optional deferred photogrammetry/texture hydration hook.
 * @property {(textures: any) => any} getEnemyAoMaterials Returns baked-AO material slots for sector enemies.
 * @property {(gfx: any, mats: any) => void} bindEnemyAo Binds baked AO maps onto sector enemy materials.
 * @property {(list: any, boss?: any, oceanMat?: any) => any} buildShadowRegistration Builds `staticShadows.registerSectorCasters` payload.
 * @property {(list: any, oceanMat?: any) => any} buildReflectionRegistration Builds `waterReflections.registerSectorProxies` payload.
 */

/**
 * Declarative registry mapping sectors 1..3 to their boss factories, scenery spawners,
 * baked-AO bindings, and shadow/reflection registration descriptors.
 *
 * @type {Readonly<Record<1 | 2 | 3, SectorEntitySpec>>}
 */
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
    spawnScenery: (group, materials, _oceanMat, _gm, levelDef) =>
      spawnCorridorScenery(group, materials, levelDef || getLevel(1)),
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
    spawnScenery: (group, materials, _oceanMat, _gm, levelDef) =>
      spawnCanyonScenery(group, materials, levelDef || getLevel(2)),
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
    floorY: S3_FLOOR_Y,
    lazy: true,
    createBoss: createAmazonBoaBoss,
    spawnScenery: (group, materials, oceanMat, gm, levelDef) =>
      spawnJungleScenery(group, materials, oceanMat, gm, levelDef || getLevel(3)),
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
          {
            root: bd,
            sourceVisibility: bd,
            phase2Only: true,
            includeWhenScrolling: true,
            scrollMinZ: S3_BACKDROP_SCROLL_MIN_Z,
          },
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

/**
 * Resolves a dynamic sector entity spec for any registered level (`S1..SN`, including `S4+`)
 * by mapping `levelDef.biome` (`ocean | canyon | jungle`) onto the matching template pipeline.
 * @param {number} levelId
 * @returns {SectorEntitySpec | null}
 */
export function resolveSectorEntitySpec(levelId) {
  if (SECTOR_MANIFEST[levelId]) return SECTOR_MANIFEST[levelId];
  const lvl = getLevel(levelId);
  if (!lvl) return null;
  const tplId = lvl.biome === 'jungle' ? 3 : lvl.biome === 'canyon' ? 2 : 1;
  const tpl = SECTOR_MANIFEST[tplId];
  return Object.freeze({
    ...tpl,
    level: /** @type {any} */ (levelId),
    key: lvl.key || `s${levelId}`,
    owner: `sceneryS${levelId}`,
    scope: `sector-${levelId}`,
    floorY: lvl.corridor?.plateauY ?? 0,
    lazy: true,
    spawnScenery: (group, materials, oceanMat, gm, overrideDef) => {
      const resolvedDef = overrideDef || getLevel(levelId);
      return tpl.spawnScenery(group, materials, oceanMat, gm, resolvedDef);
    },
    spawnCustomProps: (targetList, group, overrideDef, gm, isActive) => {
      const resolvedDef = overrideDef || getLevel(levelId);
      const hasCustom = resolvedDef?.scenery?.props?.some(
        (p) => typeof p?.kind === 'string' && p.kind.startsWith('custom:')
      );
      if (!hasCustom) return;
      import('../entities/customPropSpawner.js')
        .then(({ spawnCustomPropsForLevel }) =>
          spawnCustomPropsForLevel(group, targetList, resolvedDef, {
            floorY: resolvedDef?.corridor?.plateauY ?? 0,
            gm,
            owner: `sceneryS${levelId}`,
            scope: `sector-${levelId}`,
            isActive,
          })
        )
        .catch(() => {});
    },
    buildShadowRegistration: (list, boss, oceanMat) => ({
      ...tpl.buildShadowRegistration(list, boss, oceanMat),
      level: levelId,
    }),
    buildReflectionRegistration: (list, oceanMat) => ({
      ...tpl.buildReflectionRegistration(list, oceanMat),
      level: levelId,
    }),
  });
}
