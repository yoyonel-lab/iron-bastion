// @ts-check
/**
 * Pure-data SSOT for Baked AO R8 atlas layout & intra-sector subRect packing (ADR-0019 · R3.2).
 * Zero DOM / Three.js imports: shared by entities, textures, sector manager, offline baker, and VitePress Labo.
 *
 * Mip-cap isolation contract (L = BAKED_AO_MIP_LEVELS = 3, max downsample = 2^(L-1) = 4):
 * every mipped member MUST satisfy `gutterPx / 2^(L-1) >= 0.5` (enforced by tests/ao_pipeline.test.mjs)
 * so mip L-1 bilinear taps never cross a quadrant/chart boundary (`gutterPx = 3` gives +0.25 texel FP slack;
 * `s3_jungle_bank` and standalone `arwing_mk4` sit at the exact `0.50` threshold to preserve texel density).
 */

export const BAKED_AO_MIP_LEVELS = 3;

const Q_TL = Object.freeze([0, 0, 0.5, 0.5]);
const Q_TR = Object.freeze([0.5, 0, 0.5, 0.5]);
const Q_BL = Object.freeze([0, 0.5, 0.5, 0.5]);
const Q_BR = Object.freeze([0.5, 0.5, 0.5, 0.5]);
const FULL = Object.freeze([0, 0, 1, 1]);

const member = (entityId, subRect, gutterPx, { matKeys = null, enemyGroup = null } = {}) =>
  Object.freeze({
    entityId,
    subRect,
    gutterPx,
    matKeys: matKeys ? Object.freeze(matKeys) : null,
    enemyGroup,
  });

export const AO_ATLAS_LAYOUT = Object.freeze([
  Object.freeze({
    id: 'arwing_mk4',
    atlasId: 'arwing_mk4_ao',
    texProp: 'arwingAoMap',
    sector: 0,
    size: 256,
    mipmaps: true,
    members: Object.freeze([member('arwing_mk4', FULL, 2)]),
  }),
  Object.freeze({
    id: 's1_world',
    atlasId: 's1_world_ao',
    texProp: 's1WorldAoMap',
    sector: 1,
    size: 512,
    mipmaps: true,
    members: Object.freeze([
      member('s1_radar_bastion', Q_TL, 3, { matKeys: ['radarBastionMat', 'radomeMat'] }),
      member('s1_oil_rig', Q_TR, 3, { matKeys: ['oilRigMat'] }),
      member('s1_sea_stacks', Q_BL, 3, { matKeys: ['reliefRockMat', 'reliefRockDarkMat'] }),
      member('s1_boss_iron_bastion', Q_BR, 3, {
        matKeys: ['darkDeckMat', 'reliefArmorMat', 'yellowModuleMat'],
      }),
    ]),
  }),
  Object.freeze({
    id: 's1_enemies',
    atlasId: 's1_enemies_ao',
    texProp: 's1EnemiesAoMap',
    sector: 1,
    size: 256,
    mipmaps: false,
    members: Object.freeze([
      member('s1_enemy_xfoil', Q_TL, 2, { enemyGroup: 'xfoil' }),
      member('s1_enemy_skimmer', Q_TR, 2, { enemyGroup: 'skimmer' }),
      member('s1_enemy_frigate', Q_BL, 2, { enemyGroup: 'frigate' }),
    ]),
  }),
  Object.freeze({
    id: 's2_world',
    atlasId: 's2_world_ao',
    texProp: 's2WorldAoMap',
    sector: 2,
    size: 512,
    mipmaps: true,
    members: Object.freeze([
      member('s2_canyon_cliff', Q_TL, 3, { matKeys: ['canyonRockMat'] }),
      member('s2_desert_butte', Q_TR, 3, { matKeys: ['canyonButteMat'] }),
      member('s2_canyon_bridge', Q_BL, 3, {
        matKeys: ['canyonBridgeMat', 'canyonBridgeStoneMat', 'canyonBridgeYellowMat'],
      }),
      member('s2_boss_canyon_goliath', Q_BR, 3, {
        matKeys: ['goliathArmorMat', 'goliathDeckMat', 'canyonCliffMat', 'canyonMesaMat', 'goliathYellowMat'],
      }),
    ]),
  }),
  Object.freeze({
    id: 's2_compact',
    atlasId: 's2_compact_ao',
    texProp: 's2CompactAoMap',
    sector: 2,
    size: 256,
    mipmaps: false,
    members: Object.freeze([
      member('s2_river_boulder', Q_TL, 2, { matKeys: ['canyonBoulderMat'] }),
      member('s2_enemy_crawler', Q_TR, 2, { enemyGroup: 'crawler' }),
      member('s2_enemy_gunship', Q_BL, 2, { enemyGroup: 'gunship' }),
      member('s2_enemy_interceptor', Q_BR, 2, { enemyGroup: 'interceptor' }),
    ]),
  }),
  Object.freeze({
    id: 's3_world',
    atlasId: 's3_world_ao',
    texProp: 's3WorldAoMap',
    sector: 3,
    size: 512,
    mipmaps: true,
    members: Object.freeze([
      member('s3_jungle_bank', Q_TL, 2, {
        matKeys: [
          'jungleCanopyDeepMat',
          'jungleCanopyMidMat',
          'jungleCanopySunMat',
          'jungleTrunkMat',
          'jungleEarthMat',
          'jungleGrassMat',
          'tropicalFlowerMat',
        ],
      }),
      member('s3_jungle_islet', Q_TR, 3, {
        matKeys: [
          'isletEarthMat',
          'isletGrassMat',
          'isletTrunkMat',
          'isletCanopyDeepMat',
          'isletCanopyMidMat',
          'isletCanopySunMat',
        ],
      }),
      member('s3_jungle_arch', Q_BL, 3, {
        matKeys: ['jungleMossRockMat', 'archCanopyDeepMat', 'archCanopyMidMat', 'archCanopySunMat'],
      }),
      member('s3_waterfall_plateau', Q_BR, 3, {
        matKeys: ['waterfallRockMat', 'waterfallCanopyDeepMat', 'waterfallCanopyMidMat', 'waterfallCanopySunMat'],
      }),
    ]),
  }),
  Object.freeze({
    id: 's3_riverside_carbet',
    atlasId: 's3_riverside_carbet_ao',
    texProp: 'riversideCarbetAoMap',
    sector: 3,
    size: 256,
    mipmaps: true,
    members: Object.freeze([
      member('s3_riverside_carbet', FULL, 3, {
        matKeys: [
          'carbetEarthMat',
          'carbetGrassMat',
          'carbetTrunkMat',
          'woodPlankMat',
          'thatchRoofMat',
          'cabinDarkMat',
        ],
      }),
    ]),
  }),
  Object.freeze({
    id: 's3_boss_amazon_boa',
    atlasId: 's3_boss_amazon_boa_ao',
    texProp: 'bossAmazonBoaAoMap',
    sector: 3,
    size: 256,
    mipmaps: true,
    members: Object.freeze([
      member('s3_boss_amazon_boa', FULL, 3, { matKeys: ['boaArmorMat', 'boaSaddleMat', 'boaBellyMat'] }),
    ]),
  }),
  Object.freeze({
    id: 's3_flooded_snags',
    atlasId: 's3_flooded_snags_ao',
    texProp: 'floodedSnagsAoMap',
    sector: 3,
    size: 128,
    mipmaps: false,
    members: Object.freeze([member('s3_flooded_snags', FULL, 2, { matKeys: ['jungleSnagMat'] })]),
  }),
  Object.freeze({
    id: 's3_river_raft',
    atlasId: 's3_river_raft_ao',
    texProp: 'riverRaftAoMap',
    sector: 3,
    size: 128,
    mipmaps: false,
    members: Object.freeze([
      member('s3_river_raft', FULL, 2, {
        matKeys: ['raftTrunkMat', 'raftPlankMat', 'raftThatchMat', 'raftDarkMat'],
      }),
    ]),
  }),
  Object.freeze({
    id: 's3_enemies',
    atlasId: 's3_enemies_ao',
    texProp: 's3EnemiesAoMap',
    sector: 3,
    size: 256,
    mipmaps: false,
    members: Object.freeze([
      member('s3_enemy_toucan', Q_TL, 2, { enemyGroup: 'toucan' }),
      member('s3_enemy_macaw', Q_TR, 2, { enemyGroup: 'macaw' }),
      member('s3_enemy_caiman', Q_BL, 2, { enemyGroup: 'caiman' }),
      member('s3_enemy_spider', Q_BR, 2, { enemyGroup: 'spider' }),
    ]),
  }),
]);

export const AO_ATLAS_BY_ID = new Map(AO_ATLAS_LAYOUT.map((a) => [a.id, a]));

/** Precomputed exact MaxRects ppm per entity (1-shot fallback when `assets/ao/uv2.bin` is unavailable; verified by `ao:bake:check`). */
export const AO_ENTITY_HINT_PPM = Object.freeze({
  arwing_mk4: 13.230336427688599,
  s1_radar_bastion: 4.526970386505127,
  s1_oil_rig: 3.1481380462646484,
  s1_sea_stacks: 3.322601318359375,
  s1_boss_iron_bastion: 3.809685230255127,
  s1_enemy_xfoil: 18.66226577758789,
  s1_enemy_skimmer: 20.20960235595703,
  s1_enemy_frigate: 6.9318389892578125,
  s2_canyon_cliff: 1.7630921602249146,
  s2_desert_butte: 5.430780410766602,
  s2_canyon_bridge: 3.4722108840942383,
  s2_boss_canyon_goliath: 4.209293842315674,
  s2_river_boulder: 8.972846031188965,
  s2_enemy_crawler: 15.870996475219727,
  s2_enemy_gunship: 11.682890892028809,
  s2_enemy_interceptor: 23.36914825439453,
  s3_jungle_bank: 2.667876720428467,
  s3_jungle_islet: 7.3526177406311035,
  s3_jungle_arch: 3.2894630432128906,
  s3_waterfall_plateau: 1.0388624668121338,
  s3_riverside_carbet: 5.999979019165039,
  s3_boss_amazon_boa: 9.999963760375977,
  s3_flooded_snags: 11.255125045776367,
  s3_river_raft: 5.526309490203857,
  s3_enemy_toucan: 16.461301803588867,
  s3_enemy_macaw: 15.820747375488281,
  s3_enemy_caiman: 12.499999046325684,
  s3_enemy_spider: 9.046896934509277,
});

const entityEntries = {};
for (const atlas of AO_ATLAS_LAYOUT) {
  for (const m of atlas.members) {
    entityEntries[m.entityId] = Object.freeze({
      entityId: m.entityId,
      atlasKey: atlas.id,
      atlasId: atlas.atlasId,
      texProp: atlas.texProp,
      sector: atlas.sector,
      size: atlas.size,
      mipmaps: atlas.mipmaps,
      subRect: m.subRect,
      gutterPx: m.gutterPx,
      hintPpm: AO_ENTITY_HINT_PPM[m.entityId] ?? null,
      matKeys: m.matKeys,
      enemyGroup: m.enemyGroup,
    });
  }
}

export const AO_ENTITY_LAYOUT = Object.freeze(entityEntries);

export function getAoEntitySpec(entityId) {
  const spec = AO_ENTITY_LAYOUT[entityId];
  if (!spec) throw new Error(`[aoAtlasLayout] Unknown AO entity '${entityId}'`);
  return spec;
}

export function getAoEntityUnwrapOpts(entityId) {
  const { size, gutterPx, subRect, hintPpm } = getAoEntitySpec(entityId);
  return { entityId, size, gutterPx, subRect, hintPpm };
}

export function tagAoEntityUserData(target, entityId) {
  if (!target) return target;
  const spec = getAoEntitySpec(entityId);
  if (!target.userData) target.userData = {};
  target.userData.aoAtlasId = spec.atlasId;
  target.userData.aoEntityId = spec.entityId;
  return target;
}

export function copyAoUserData(dst, src) {
  const ud = src?.userData;
  if (!dst || !ud) return dst;
  if (!dst.userData) dst.userData = {};
  if (ud.aoAtlasId) dst.userData.aoAtlasId = ud.aoAtlasId;
  if (ud.aoEntityId) dst.userData.aoEntityId = ud.aoEntityId;
  return dst;
}

export function getSectorAoAtlases(sector) {
  return AO_ATLAS_LAYOUT.filter((a) => a.sector === sector);
}
