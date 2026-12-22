// @ts-check
export {
  createSobelTextures,
  applyTextureAnisotropy,
  buildTextures,
  attachPrebakedSector3Textures,
  hydrateDeferredTextureStep,
  hydrateDeferredTextures,
} from './proceduralTextures.js';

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
export { clearWaterfallAssets } from './waterfallState.js';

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
