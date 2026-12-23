// @ts-check
import * as THREE from 'three';
import { FACTION_ENERGY, SURFACE_HEX, hdrColor } from './palette.js';
import { createWaterCollarMaterial } from './waterShaders.js';
import { applyReliefMapping } from './reliefPomShader.js';
import { applyAmbientOcclusion, applyLambertGi } from './aoLightingShader.js';
import { applyHorizonDissolve, createJungleMistMat, createJungleFoliageCardMat } from './surfaceFxShader.js';

/** Re-exported relief/POM scale, shared uniforms, and shader injector from `reliefPomShader.js`. */
export { DEFAULT_POM_SCALE, SHARED_RELIEF_UNIFORMS, applyReliefMapping } from './reliefPomShader.js';
/** Re-exported AO, GTSO specular occlusion, multi-bounce AO, and GI shader helpers from `aoLightingShader.js`. */
export {
  SPECULAR_OCCLUSION_SPEC,
  GTSO_SPEC,
  MULTI_BOUNCE_AO_SPEC,
  evalGtsoSpecularOcclusion,
  evalMultiBounceAo,
  evalShadowIndirectSpecularFactor,
  SHARED_AO_UNIFORMS,
  SHARED_SPECULAR_AA_UNIFORMS,
  syncAoUniforms,
  syncSpecularAaUniforms,
  setActiveGiShaderMode,
  syncGiMaterialDefines,
  applyAmbientOcclusion,
  applyLambertGi,
} from './aoLightingShader.js';
/** Re-exported horizon dissolve, waterline, and river mist uniform helpers from `surfaceFxShader.js`. */
export {
  SHARED_HORIZON_UNIFORMS,
  SHARED_WATERLINE_UNIFORMS,
  SHARED_RIVER_MIST_UNIFORMS,
  syncWaterlineUniforms,
  syncRiverMistUniforms,
  applyHorizonDissolve,
} from './surfaceFxShader.js';

const NULL_TEX_KEYS =
  'rockMap rockNormalMap rockHeightMap rockOrmhMap armorMap armorNormalMap armorHeightMap armorOrmhMap armorRoughMap radomeMap radomeNormalMap radomeOrmhMap oceanNormalMap oceanFoamMap foliageMap foliageNormalMap foliageHeightMap foliageOrmhMap barkMap barkHeightMap barkOrmhMap boaScaleMap boaScaleNormalMap boaScaleHeightMap boaScaleOrmhMap'.split(
    ' '
  );
/**
 * Builds an all-`null` texture registry stub matching every procedural slot consumed by `createMaterialLibrary`.
 * @returns {import('../core/types.js').TextureRegistry}
 */
export const createNullTextures = () => Object.fromEntries(NULL_TEX_KEYS.map((k) => [k, null]));

// [key, surfaceKey, texSet, roughness, metalness, aoMapIntensity, emissiveKey, relief, wet, giV, sector, pbrPack]
/** @type {Array<[string, string, string | null, number, number, number, string | null, number, number, number, number, string | null]>} */
const PBR_SPECS = [
  ['reliefRockMat', 'rock', 'rock', 0.84, 0.04, 0.96, null, 1, 1, 0, 1, 'rock_s1'],
  ['reliefRockDarkMat', 'rock', 'rock', 0.82, 0.04, 0.96, null, 1, 1, 0, 1, 'rock_s1_dark'],
  ['reliefArmorMat', 'armor', 'armor', 0.62, 0.54, 0.92, null, 1, 1, 0, 1, null],
  ['oilRigMat', 'oilRig', 'armorPainted', 0.52, 0.28, 0.65, null, 1, 1, 0, 1, 'oilrig_s1'],
  ['radarBastionMat', 'oilRig', 'armor', 0.52, 0.28, 0.65, null, 1, 1, 0, 1, 'oilrig_s1'],
  ['radomeMat', 'radome', 'radome', 0.44, 0.04, 0.72, null, 0, 1, 0, 1, null],
  ['yellowModuleMat', 'yellowModule', 'armorNoRough', 0.56, 0.38, 0.88, null, 1, 1, 0, 1, null],
  ['darkDeckMat', 'darkDeck', 'armor', 0.52, 0.55, 0.95, null, 1, 1, 0, 1, null],
  ['canyonRockMat', 'canyonCliff', 'rock', 0.92, 0.04, 0.92, null, 1, 1, 0, 2, 'rock_s2'],
  ['canyonButteMat', 'canyonCliff', 'rock', 0.92, 0.04, 0.92, null, 1, 1, 0, 2, 'rock_s2'],
  ['canyonBoulderMat', 'canyonCliff', 'rock', 0.92, 0.04, 0.92, null, 1, 1, 0, 2, 'rock_s2'],
  ['canyonBridgeYellowMat', 'yellowModule', 'armorNoRough', 0.56, 0.38, 0.88, null, 1, 1, 0, 2, null],
  ['goliathArmorMat', 'canyonBridge', 'armor', 0.46, 0.36, 0.82, null, 1, 1, 0, 2, null],
  ['goliathDeckMat', 'darkDeck', 'armor', 0.52, 0.55, 0.95, null, 1, 1, 0, 2, null],
  ['goliathYellowMat', 'yellowModule', 'armorNoRough', 0.56, 0.38, 0.88, null, 1, 1, 0, 2, null],
  ['canyonCliffMat', 'canyonCliff', 'rock', 0.98, 0.04, 0.95, null, 1, 1, 0, 2, null],
  ['canyonMesaMat', 'canyonMesa', 'rock', 0.98, 0.03, 0.95, null, 1, 1, 0, 2, null],
  ['canyonBridgeMat', 'canyonBridge', 'armor', 0.46, 0.36, 0.82, null, 1, 1, 0, 2, null],
  ['canyonBridgeStoneMat', 'oilRig', 'armorPainted', 0.56, 0.24, 0.72, null, 1, 1, 0, 2, 'bridge_s2'],
  [
    'jungleCanopyDeepMat',
    'jungleCanopyDeep',
    'foliage',
    0.92,
    0.04,
    0.92,
    'jungleCanopyDeepEmissive',
    1,
    0,
    1,
    3,
    null,
  ],
  [
    'jungleCanopyMidMat',
    'jungleCanopyMid',
    'foliage',
    0.86,
    0.04,
    0.92,
    'jungleCanopyMidEmissive',
    1,
    0,
    1,
    3,
    null,
  ],
  [
    'jungleCanopySunMat',
    'jungleCanopySun',
    'foliage',
    0.8,
    0.04,
    0.92,
    'jungleCanopySunEmissive',
    1,
    0,
    1,
    3,
    null,
  ],
  ['jungleSnagMat', 'jungleSnag', 'bark', 0.92, 0.02, 0.9, null, 1, 1, 1, 3, 'bark_s3'],
  ['jungleTrunkMat', 'jungleTrunk', 'bark', 0.96, 0.03, 0.92, null, 1, 1, 1, 3, 'bark_s3'],
  [
    'jungleMossRockMat',
    'jungleMossRock',
    'rock',
    0.96,
    0.04,
    0.94,
    'jungleMossRockEmissive',
    1,
    1,
    1,
    3,
    'mossrock_s3',
  ],
  ['tropicalFlowerMat', 'tropicalFlower', null, 0.55, 0.05, 0, 'tropicalFlowerEmissive', 0, 0, 1, 3, null],
  ['jungleEarthMat', 'jungleEarth', 'foliageNoRough', 0.94, 0.02, 0.85, 'jungleEarthEmissive', 0, 1, 1, 3, null],
  ['jungleGrassMat', 'jungleGrass', 'foliageNoRough', 0.88, 0.02, 0.82, 'jungleGrassEmissive', 0, 0, 1, 3, null],
  ['woodPlankMat', 'woodPlank', 'bark', 0.88, 0.03, 0.9, 'woodPlankEmissive', 1, 1, 1, 3, 'wood_s3'],
  ['thatchRoofMat', 'thatchRoof', 'bark', 0.84, 0.24, 0.92, 'thatchRoofEmissive', 1, 0, 1, 3, 'tinroof_s3'],
  ['cabinDarkMat', 'cabinDark', null, 0.95, 0.0, 0, null, 0, 0, 1, 3, null],
  ['boaArmorMat', 'boaArmor', 'boa', 0.56, 0.58, 0.92, null, 1, 1, 0, 3, null],
  ['boaSaddleMat', 'boaSaddle', 'boa', 0.48, 0.7, 0.9, null, 1, 1, 0, 3, null],
  ['boaBellyMat', 'boaBelly', 'armor', 0.4, 0.66, 0.94, null, 1, 1, 0, 3, null],
  ['isletEarthMat', 'jungleEarth', 'foliageNoRough', 0.94, 0.02, 0.85, 'jungleEarthEmissive', 0, 1, 1, 3, null],
  ['isletGrassMat', 'jungleGrass', 'foliageNoRough', 0.88, 0.02, 0.82, 'jungleGrassEmissive', 0, 0, 1, 3, null],
  ['isletTrunkMat', 'jungleTrunk', 'bark', 0.96, 0.03, 0.92, null, 1, 1, 1, 3, 'bark_s3'],
  [
    'isletCanopyDeepMat',
    'jungleCanopyDeep',
    'foliage',
    0.92,
    0.04,
    0.92,
    'jungleCanopyDeepEmissive',
    1,
    0,
    1,
    3,
    null,
  ],
  [
    'isletCanopyMidMat',
    'jungleCanopyMid',
    'foliage',
    0.86,
    0.04,
    0.92,
    'jungleCanopyMidEmissive',
    1,
    0,
    1,
    3,
    null,
  ],
  [
    'isletCanopySunMat',
    'jungleCanopySun',
    'foliage',
    0.8,
    0.04,
    0.92,
    'jungleCanopySunEmissive',
    1,
    0,
    1,
    3,
    null,
  ],
  ['carbetEarthMat', 'jungleEarth', 'foliageNoRough', 0.94, 0.02, 0.85, 'jungleEarthEmissive', 0, 1, 1, 3, null],
  ['carbetGrassMat', 'jungleGrass', 'foliageNoRough', 0.88, 0.02, 0.82, 'jungleGrassEmissive', 0, 0, 1, 3, null],
  ['carbetTrunkMat', 'jungleTrunk', 'bark', 0.96, 0.03, 0.92, null, 1, 1, 1, 3, 'bark_s3'],
  ['raftTrunkMat', 'jungleTrunk', 'bark', 0.96, 0.03, 0.92, null, 1, 1, 1, 3, 'bark_s3'],
  ['raftPlankMat', 'woodPlank', 'bark', 0.88, 0.03, 0.9, 'woodPlankEmissive', 1, 1, 1, 3, 'wood_s3'],
  ['raftThatchMat', 'thatchRoof', 'barkNoRough', 0.92, 0.01, 0.9, 'thatchRoofEmissive', 0, 0, 1, 3, null],
  ['raftDarkMat', 'cabinDark', null, 0.95, 0.0, 0, null, 0, 0, 1, 3, null],
  [
    'archCanopyDeepMat',
    'jungleCanopyDeep',
    'foliage',
    0.92,
    0.04,
    0.92,
    'jungleCanopyDeepEmissive',
    1,
    0,
    1,
    3,
    null,
  ],
  [
    'archCanopyMidMat',
    'jungleCanopyMid',
    'foliage',
    0.86,
    0.04,
    0.92,
    'jungleCanopyMidEmissive',
    1,
    0,
    1,
    3,
    null,
  ],
  ['archCanopySunMat', 'jungleCanopySun', 'foliage', 0.8, 0.04, 0.92, 'jungleCanopySunEmissive', 1, 0, 1, 3, null],
  [
    'waterfallRockMat',
    'jungleMossRock',
    'rock',
    0.96,
    0.04,
    0.94,
    'jungleMossRockEmissive',
    1,
    1,
    1,
    3,
    'mossrock_s3',
  ],
  [
    'waterfallCanopyDeepMat',
    'jungleCanopyDeep',
    'foliage',
    0.92,
    0.04,
    0.92,
    'jungleCanopyDeepEmissive',
    1,
    0,
    1,
    3,
    null,
  ],
  [
    'waterfallCanopyMidMat',
    'jungleCanopyMid',
    'foliage',
    0.86,
    0.04,
    0.92,
    'jungleCanopyMidEmissive',
    1,
    0,
    1,
    3,
    null,
  ],
  [
    'waterfallCanopySunMat',
    'jungleCanopySun',
    'foliage',
    0.8,
    0.04,
    0.92,
    'jungleCanopySunEmissive',
    1,
    0,
    1,
    3,
    null,
  ],
];

/**
 * Deterministic SSOT lookup of material keys bound to a given photogrammetry `pbrPack`.
 * @param {string} pack - Photogrammetry pack prefix (e.g. `'rock_s1'`, `'oilrig_s1'`).
 * @returns {string[]}
 */
export const getMatKeysByPack = (pack) => PBR_SPECS.filter((s) => s[11] === pack).map((s) => s[0]);

/**
 * Deterministic SSOT lookup of material keys belonging to `sector` (`1 | 2 | 3`), optionally filtered by `texSet`.
 * @param {number} sector - Sector index (`1 | 2 | 3`).
 * @param {string | null} [texSet=null] - Optional procedural texture set filter.
 * @returns {string[]}
 */
export const getMatKeysBySector = (sector, texSet = null) =>
  PBR_SPECS.filter((s) => s[10] === sector && (texSet === null || s[2] === texSet)).map((s) => s[0]);

const mkTexSet = (map, normalMap, aoMap, roughnessMap, h) => ({ map, normalMap, aoMap, roughnessMap, h });

const MATTE_ORGANIC_EXTRA = { envMapIntensity: 0.62 };
const BARK_EXTRA = { normalScale: [1.5, 1.5], pomScaleMult: 1.5, envMapIntensity: 0.62 };
const WOOD_PLANK_EXTRA = { normalScale: [1.45, 1.45], pomScaleMult: 1.3, envMapIntensity: 0.52 };
const TIN_ROOF_EXTRA = { normalScale: [1.75, 1.75], pomScaleMult: 1.4, envMapIntensity: 0.54 };
const MOSS_ROCK_EXTRA = {
  normalScale: [1.45, 1.45],
  pomScaleMult: 1.5,
  detailNormal: true,
  envMapIntensity: 0.62,
};
const CANYON_ROCK_EXTRA = {
  vertexColors: true,
  normalScale: [1.65, 1.65],
  pomScaleMult: 1.4,
  detailNormal: true,
  envMapIntensity: 0.46,
};
const PBR_EXTRAS = {
  reliefRockMat: {
    vertexColors: true,
    normalScale: [1.68, 1.68],
    pomScaleMult: 1.5,
    detailNormal: true,
    envMapIntensity: 0.58,
  },
  reliefRockDarkMat: {
    vertexColors: true,
    normalScale: [1.7, 1.7],
    pomScaleMult: 1.5,
    detailNormal: true,
    envMapIntensity: 0.62,
  },
  oilRigMat: { vertexColors: true, normalScale: [1.35, 1.35], pomScaleMult: 1.4, detailNormal: true },
  radarBastionMat: { vertexColors: true, normalScale: [1.35, 1.35], pomScaleMult: 1.4, detailNormal: true },
  radomeMat: { vertexColors: true, normalScale: [0.85, 0.85], envMapIntensity: 0.88 },
  canyonBridgeMat: { envMapIntensity: 0.9 },
  canyonBridgeStoneMat: {
    vertexColors: true,
    normalScale: [1.45, 1.45],
    pomScaleMult: 1.5,
    detailNormal: true,
    envMapIntensity: 0.85,
  },
  canyonRockMat: CANYON_ROCK_EXTRA,
  canyonButteMat: CANYON_ROCK_EXTRA,
  canyonBoulderMat: CANYON_ROCK_EXTRA,
  canyonCliffMat: MATTE_ORGANIC_EXTRA,
  canyonMesaMat: MATTE_ORGANIC_EXTRA,
  goliathArmorMat: { envMapIntensity: 0.9 },
  jungleCanopyDeepMat: MATTE_ORGANIC_EXTRA,
  jungleCanopyMidMat: MATTE_ORGANIC_EXTRA,
  jungleCanopySunMat: MATTE_ORGANIC_EXTRA,
  jungleTrunkMat: BARK_EXTRA,
  jungleSnagMat: BARK_EXTRA,
  jungleMossRockMat: MOSS_ROCK_EXTRA,
  jungleEarthMat: MATTE_ORGANIC_EXTRA,
  jungleGrassMat: MATTE_ORGANIC_EXTRA,
  woodPlankMat: WOOD_PLANK_EXTRA,
  thatchRoofMat: TIN_ROOF_EXTRA,
  isletEarthMat: MATTE_ORGANIC_EXTRA,
  isletGrassMat: MATTE_ORGANIC_EXTRA,
  isletTrunkMat: BARK_EXTRA,
  isletCanopyDeepMat: MATTE_ORGANIC_EXTRA,
  isletCanopyMidMat: MATTE_ORGANIC_EXTRA,
  isletCanopySunMat: MATTE_ORGANIC_EXTRA,
  carbetEarthMat: MATTE_ORGANIC_EXTRA,
  carbetGrassMat: MATTE_ORGANIC_EXTRA,
  carbetTrunkMat: BARK_EXTRA,
  raftTrunkMat: BARK_EXTRA,
  raftPlankMat: WOOD_PLANK_EXTRA,
  raftThatchMat: MATTE_ORGANIC_EXTRA,
  archCanopyDeepMat: MATTE_ORGANIC_EXTRA,
  archCanopyMidMat: MATTE_ORGANIC_EXTRA,
  archCanopySunMat: MATTE_ORGANIC_EXTRA,
  waterfallRockMat: MOSS_ROCK_EXTRA,
  waterfallCanopyDeepMat: MATTE_ORGANIC_EXTRA,
  waterfallCanopyMidMat: MATTE_ORGANIC_EXTRA,
  waterfallCanopySunMat: MATTE_ORGANIC_EXTRA,
};

function applyPbrExtras(mat, key) {
  const ex = PBR_EXTRAS[key];
  if (!ex) return;
  if (ex.vertexColors) mat.vertexColors = true;
  if (ex.normalScale) mat.normalScale = new THREE.Vector2(ex.normalScale[0], ex.normalScale[1]);
  if (ex.envMapIntensity !== undefined) mat.envMapIntensity = ex.envMapIntensity;
}

/**
 * Builds the game's shared PBR, water collar, emissive HDR, and foliage material library from `PBR_SPECS`,
 * wiring POM relief mapping, AO/wetness/GI hooks, and horizon dissolve onto each material.
 * @param {import('../core/types.js').TextureRegistry} [t=createNullTextures()]
 * @param {{ value: number }} [reliefScaleUniform={ value: 0 }] - Shared POM depth scale uniform.
 * @returns {import('../core/types.js').MaterialLibrary}
 */
export function createMaterialLibrary(t = createNullTextures(), reliefScaleUniform = { value: 0 }) {
  const rockO = t.rockOrmhMap || t.rockHeightMap || null;
  const armO = t.armorOrmhMap || t.armorHeightMap || null;
  const armR = t.armorRoughMap || armO || null;
  const folM = t.foliageMap || t.rockMap;
  const folN = t.foliageNormalMap || t.rockNormalMap;
  const folO = t.foliageOrmhMap || t.foliageHeightMap || rockO;
  const brkM = t.barkMap || t.rockMap;
  const brkO = t.barkOrmhMap || rockO;
  const boaM = t.boaScaleMap || t.armorMap;
  const boaN = t.boaScaleNormalMap || t.armorNormalMap;
  const boaO = t.boaScaleOrmhMap || t.boaScaleHeightMap || armO;
  const sets = {
    rock: mkTexSet(t.rockMap, t.rockNormalMap, rockO, rockO, t.rockHeightMap),
    armor: mkTexSet(t.armorMap, t.armorNormalMap, armO, armR, t.armorHeightMap),
    armorPainted: mkTexSet(null, t.armorNormalMap, armO, armR, t.armorHeightMap),
    radome: mkTexSet(
      t.radomeMap || null,
      t.radomeNormalMap || null,
      t.radomeOrmhMap || null,
      t.radomeOrmhMap || null,
      null
    ),
    armorNoRough: mkTexSet(t.armorMap, t.armorNormalMap, armO, undefined, t.armorHeightMap),
    foliage: mkTexSet(folM, folN, folO, folO, t.foliageHeightMap || t.rockHeightMap || null),
    foliageNoRough: mkTexSet(folM, folN, folO),
    bark: mkTexSet(brkM, t.rockNormalMap, brkO, brkO, t.barkHeightMap || t.rockHeightMap || null),
    barkNoRough: mkTexSet(brkM, t.rockNormalMap, brkO),
    boa: mkTexSet(boaM, boaN, boaO, boaO, t.boaScaleHeightMap || t.armorHeightMap || null),
  };
  const foamTex = t.oceanFoamMap || t.oceanNormalMap || t.rockMap;
  const mkCollar = (foamColor, shallowColor, surgeSpeed, currentStretch, shallowStrength, opacity) =>
    createWaterCollarMaterial({
      foamTex,
      foamColor,
      shallowColor,
      surgeSpeed,
      currentStretch,
      shallowStrength,
      opacity,
    });
  const lib = {
    foamCollarMat: mkCollar(0xcceaf4, 0x127a84, 2.4, 0.24, 1.0, 0.94),
    riverFoamMat: mkCollar(0xf0e3cc, 0x5c4128, 3.1, 0.65, 0.86, 0.92),
    jungleWaterFoamMat: mkCollar(0xc6e4e2, 0x0c443c, 2.1, 0.45, 0.78, 0.88),
    hdrFlareMat: new THREE.MeshBasicMaterial({
      color: hdrColor(FACTION_ENERGY.hdrFlare),
      transparent: true,
      opacity: 0.92,
    }),
    hdrStrobeMat: new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.hdrStrobe) }),
    cabinLanternMat: new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.cabinLantern) }),
    jungleMistMat: createJungleMistMat(),
    jungleFoliageCardMat: applyLambertGi(createJungleFoliageCardMat(t.foliageCardFallbackMap || null), {
      giMixExpr: '1.0',
      aoExpr: 'clamp(vColor.g,0.2,1.0)',
    }),
  };

  for (const [key, surf, setKey, roughness, metalness, aoInt, emKey, relief, wet, giV] of PBR_SPECS) {
    const ts = setKey ? sets[setKey] : null;
    const opts = { color: SURFACE_HEX[surf], roughness, metalness };
    if (emKey) opts.emissive = SURFACE_HEX[emKey];
    if (ts) {
      Object.assign(opts, { map: ts.map, normalMap: ts.normalMap, aoMap: ts.aoMap, aoMapIntensity: aoInt });
      if (ts.roughnessMap !== undefined) opts.roughnessMap = ts.roughnessMap;
    }
    let mat = new THREE.MeshStandardMaterial(opts);
    applyPbrExtras(mat, key);
    if (relief) {
      const ex = PBR_EXTRAS[key];
      mat = applyReliefMapping(mat, ts.h, reliefScaleUniform, {
        scaleMult: ex?.pomScaleMult ?? 1.0,
        detailNormal: Boolean(ex?.detailNormal),
      });
    }
    applyAmbientOcclusion(mat, { wetnessWeight: wet ? 1.0 : 0.0, giPreferVertex: Boolean(giV) });
    applyHorizonDissolve(mat);
    lib[key] = mat;
  }
  for (const key of ['hdrFlareMat', 'hdrStrobeMat', 'cabinLanternMat', 'jungleMistMat'])
    applyHorizonDissolve(lib[key]);
  return lib;
}

const MATERIAL_MAP_SLOTS = ['map', 'normalMap', 'aoMap', 'roughnessMap'];

function bindMaterialMaps(mat, maps) {
  if (!mat) return;
  let defineChanged = false;
  for (const slot of MATERIAL_MAP_SLOTS) {
    if (!maps[slot]) continue;
    if (!mat[slot]) defineChanged = true;
    mat[slot] = maps[slot];
  }
  if (maps.heightMap && mat.userData?.reliefHeightUniform) mat.userData.reliefHeightUniform.value = maps.heightMap;
  if (defineChanged) mat.needsUpdate = true;
}

/**
 * Rebinds Sector 3 procedural textures (`foliage`, `bark`, `boa`) onto Sector 3 materials after deferred hydration,
 * updating `reliefHeightUniform` and flagging `needsUpdate` only when a map slot transitions from `null`.
 * @param {import('../core/types.js').MaterialLibrary | null | undefined} mats
 * @param {import('../core/types.js').TextureRegistry | null | undefined} t
 * @returns {boolean} `true` if at least one Sector 3 texture family was bound.
 */
export function rebindSector3MaterialTextures(mats, t) {
  if (!mats || !t) return false;
  const fO = t.foliageOrmhMap || t.foliageHeightMap || null;
  const bO = t.barkOrmhMap || null;
  const boaO = t.boaScaleOrmhMap || t.boaScaleHeightMap || null;
  if (!t.foliageMap && !t.barkMap && !t.boaScaleMap) return false;
  const bindGroup = (keys, map, normalMap, aoMap, roughnessMap, heightMap) => {
    const spec = { map, normalMap, aoMap, roughnessMap, heightMap };
    for (const k of keys) bindMaterialMaps(mats[k], spec);
  };
  bindGroup(getMatKeysBySector(3, 'foliage'), t.foliageMap, t.foliageNormalMap, fO, fO, t.foliageHeightMap);
  bindGroup(getMatKeysBySector(3, 'foliageNoRough'), t.foliageMap, t.foliageNormalMap, fO);
  bindGroup(getMatKeysBySector(3, 'bark'), t.barkMap, null, bO, bO, t.barkHeightMap);
  bindGroup(getMatKeysBySector(3, 'barkNoRough'), t.barkMap, null, bO);
  bindGroup(getMatKeysBySector(3, 'boa'), t.boaScaleMap, t.boaScaleNormalMap, boaO, boaO, t.boaScaleHeightMap);
  return true;
}
