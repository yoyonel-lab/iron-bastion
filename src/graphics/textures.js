// @ts-check
/**
 * Barrel facade re-exporting procedural texture builders, photogrammetry pack hydrators,
 * waterfall fallback state cleanup, and R8 baked-AO atlas hydration helpers.
 *
 * @module graphics/textures
 */

/** Procedural texture builders and deferred hydration steps. */
export {
  createSobelTextures,
  applyTextureAnisotropy,
  buildTextures,
  attachPrebakedSector3Textures,
  hydrateDeferredTextureStep,
  hydrateDeferredTextures,
} from './proceduralTextures.js';

/** Photogrammetry PBR texture pack hydrators and asset prefix registry. */
export {
  PHOTOGRAMMETRY_PACK_PREFIXES,
  disposePhotogrammetryPack,
  hydratePhotogrammetryRockTextures,
  hydratePhotogrammetryRockDarkTextures,
  hydratePhotogrammetryOilRigTextures,
  hydratePhotogrammetryCanyonTextures,
  hydratePhotogrammetryBarkTextures,
  hydratePhotogrammetryMossRockTextures,
  hydratePhotogrammetryTinRoofTextures,
  hydratePhotogrammetryWoodTextures,
  hydratePhotogrammetryFoliageAtlas,
  hydratePhotogrammetryParallaxAtlas,
  hydratePhotogrammetryWaterfallAssets,
  hydratePhotogrammetryBridgeStoneTextures,
  hydrateGRingPbrTextures,
  hydrateArwingMechanicalPbr,
} from './photogrammetryTextures.js';

/** Clears active waterfall FX/gorge textures back to shared fallback DataTextures. */
export { clearWaterfallAssets } from './waterfallState.js';

/** Baked R8 ambient-occlusion atlas specifications and loaders. */
export {
  BAKED_AO_SCENERY_SPECS,
  BAKED_AO_ENEMY_SPECS,
  hydrateS1EnemyBakedAoAtlases,
  hydrateS2EnemyBakedAoAtlases,
  hydrateS3EnemyBakedAoAtlases,
  loadBakedAoRawTexture,
  finalizeBakedAoAtlasR8,
  loadBakedAoAtlasR8,
  hydrateBakedAoAtlases,
  hydrateArwingBakedAoAtlas,
} from './bakedAoHydration.js';
