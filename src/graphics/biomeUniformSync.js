// @ts-check
/**
 * Zero-allocation indexed `biomeSpec` -> GPU uniform synchronization for sky, clouds, water,
 * Land+Water R8 LUT, SSS, sun direction, and PBR surface palette overrides.
 * @module graphics/biomeUniformSync
 */
import * as THREE from 'three';
import { SUN_DIR } from '../core/math.js';
import { BUILTIN_BIOMES } from '../core/biomesBuiltin.js';
import { decodeLandWaterLut, setActiveLandWaterLut } from '../core/waterSurface.js';
import { SHARED_CLOUD_UNIFORMS } from './cloudSky.js';
import { SHARED_WATER_REFL_UNIFORMS } from './waterReflectionShaders.js';

const B0 = BUILTIN_BIOMES[0];
const W0 = B0.water;
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const set3 = (o, a) => o.set(a[0], a[1], a[2]);
const mix1 = (a, b, t) => a + (b - a) * t;
const mixC1 = (a, b, c, tb, tc) => {
  const r = a + (b - a) * tb;
  return r + (c - r) * tc;
};
const mix3 = (o, a, b, t) => o.set(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
const mixC3 = (o, a, b, c, tb, tc) => {
  const rx = a[0] + (b[0] - a[0]) * tb;
  const ry = a[1] + (b[1] - a[1]) * tb;
  const rz = a[2] + (b[2] - a[2]) * tb;
  o.set(rx + (c[0] - rx) * tc, ry + (c[1] - ry) * tc, rz + (c[2] - rz) * tc);
};
const _sunVec = /* @__PURE__ */ new THREE.Vector3();

const FALLBACK_LAND_WATER_TEX = (() => {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
})();

const BW_INIT = [
  ['uWaterRiverTint', v3(W0.riverTint)],
  ['uWaterRiverMix', W0.riverMix],
  ['uWaterNormalAmp', W0.normalAmp],
  ['uWaterSwellActive', W0.swellActive],
  ['uWaterSwellSlopeMul', W0.swellSlopeMul],
  ['uWaterSwellCrestTint', v3(W0.swellCrestTint)],
  ['uWaterSparkleTint', v3(W0.sparkleTint)],
  ['uWaterReflTint', v3(W0.reflTint)],
  ['uWaterFoamThresh', W0.foam.threshold],
  ['uWaterPlumeTint', v3(W0.foam.plumeTint)],
  ['uWaterPlumeMix', W0.foam.plumeMix],
  ['uWaterFoamDark', v3(W0.foam.darkTint)],
  ['uWaterFoamLit', v3(W0.foam.litTint)],
  ['uWaterLaceTint', v3(W0.foam.laceTint)],
  ['uWaterRoughness', W0.optics.roughness],
  ['uWaterCoherence', W0.optics.coherence],
  ['uCloudShadowAlt', B0.clouds.shadowAltitude],
  ['uLandWaterMode', 0],
  ['uLandWaterLut', FALLBACK_LAND_WATER_TEX],
  ['uLandWaterLutBounds', new THREE.Vector4(-120, 1 / 240, -310, 1 / 360)],
  ['uLandDeep', v3(W0.landWater.landDeep)],
  ['uLandMid', v3(W0.landWater.landMid)],
  ['uLandBank', v3(W0.landWater.landBank)],
  ['uLandSoil', v3(W0.landWater.landSoil)],
];
/** @type {Record<string, { value: any }>} */
export const BIOME_WATER_UNIFORMS = {};
for (let i = 0; i < BW_INIT.length; i++) BIOME_WATER_UNIFORMS[BW_INIT[i][0]] = { value: BW_INIT[i][1] };
/** Binds the shared biome water uniforms into a shader's uniform map. */
export const bindBiomeWaterUniforms = (u) => Object.assign(u, BIOME_WATER_UNIFORMS);

const U = BIOME_WATER_UNIFORMS;
const parsePaths = (s) =>
  s.split(' ').map((e) => {
    const [k, p] = e.split(':');
    return [k, p.split('.')];
  });
const getP = (o, p) => {
  let x = o;
  for (let i = 0; i < p.length; i++) x = x[p[i]];
  return x;
};

const SKY_PATHS =
  'sky.pano.zenith sky.pano.mid sky.pano.horizon sky.pano.mieColor sky.proc.zenith sky.proc.mid sky.proc.horizon sky.proc.mieColor sky.nadir sky.sunTint sky.coronaTint clouds.procLow clouds.procHigh'
    .split(' ')
    .map((p) => p.split('.'));
const CLD_V3 = parsePaths(
  'uCloudPanoShadow:clouds.panoShadow uCloudPanoMid:clouds.panoMid uCloudPanoLit:clouds.panoLit uCloudPanoSilver:clouds.panoSilver uCloudPanoHorizon:clouds.panoHorizon uCirrusTint:clouds.cirrusTint'
);
const WAT_V3 = parsePaths(
  'uWaterRiverTint:riverTint uWaterSwellCrestTint:swellCrestTint uWaterReflTint:reflTint uWaterPlumeTint:foam.plumeTint uWaterFoamDark:foam.darkTint uWaterFoamLit:foam.litTint uWaterLaceTint:foam.laceTint'
);

let activeLutTex = null;
let activeLutKey = '';

function fnv1aStr(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

function fnv1aBytes(u8) {
  let h = 0x811c9dc5;
  for (let i = 0; i < u8.length; i++) h = Math.imul(h ^ u8[i], 0x01000193);
  return (h >>> 0).toString(36);
}

/** Uploads or clears the GPU R8 Land+Water LUT DataTexture and syncs `waterSurface.js`. */
export function syncLandWaterLutUniform(lutSpec) {
  if (!lutSpec || (!lutSpec.dataBase64 && !(lutSpec.data instanceof Uint8Array))) {
    if (activeLutTex) (activeLutTex.dispose(), (activeLutTex = null), (activeLutKey = ''));
    U.uLandWaterLut.value = FALLBACK_LAND_WATER_TEX;
    setActiveLandWaterLut(null);
    return false;
  }
  const hashPart =
    typeof lutSpec.dataBase64 === 'string'
      ? `b:${lutSpec.dataBase64.length}:${fnv1aStr(lutSpec.dataBase64)}`
      : `u:${lutSpec.data.length}:${fnv1aBytes(lutSpec.data)}`;
  const key = `${lutSpec.width}x${lutSpec.height}:${lutSpec.minX}:${lutSpec.maxX}:${lutSpec.minZ}:${lutSpec.spanZ}:${hashPart}`;
  if (key === activeLutKey && activeLutTex) return true;
  const dec = decodeLandWaterLut(lutSpec);
  if (!dec) return false;
  setActiveLandWaterLut(dec);
  const rgba = new Uint8Array(dec.width * dec.height * 4);
  for (let i = 0, o = 0; i < dec.data.length; i++, o += 4)
    ((rgba[o] = rgba[o + 1] = rgba[o + 2] = dec.data[i]), (rgba[o + 3] = 255));
  activeLutTex?.dispose();
  const tex = new THREE.DataTexture(rgba, dec.width, dec.height, THREE.RGBAFormat);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  activeLutTex = tex;
  activeLutKey = key;
  U.uLandWaterLut.value = tex;
  U.uLandWaterLutBounds.value.set(dec.minX, dec.invSpanX, dec.minZ, dec.invSpanZ);
  return true;
}

/** Creates the biome sky & cloud uniform dictionary for `SKY_FRAG`. */
export function createSkyBiomeUniforms(fallbackHorizonTex) {
  const u = {
    uSkyPanoMie: { value: new THREE.Vector3(B0.sky.pano.mieG, B0.sky.pano.mieScale, B0.sky.pano.mieHaloScale) },
    uSkyProcMie: { value: new THREE.Vector3(B0.sky.proc.mieG, B0.sky.proc.mieScale, B0.sky.proc.mieHaloScale) },
    uCloudProcThresh: { value: new THREE.Vector2(B0.clouds.procThresh[0], B0.clouds.procThresh[1]) },
    uCirrusAlpha: SHARED_CLOUD_UNIFORMS.uCirrusAlpha,
    uCustomHorizonTex: { value: fallbackHorizonTex },
    uUseCustomHorizon: { value: 0.0 },
    uSkyC: { value: SKY_PATHS.map((p) => v3(getP(B0, p))) },
  };
  for (let i = 0; i < CLD_V3.length; i++) u[CLD_V3[i][0]] = SHARED_CLOUD_UNIFORMS[CLD_V3[i][0]];
  return u;
}

function pickActiveLandWater(w0, w1, w2, c, j, customSpec) {
  if (customSpec) return w0.landWater;
  if (j > 0.5) return w2.landWater;
  return c > 0.5 ? w1.landWater : w0.landWater;
}

function syncLandWaterUniforms(w0, w1, w2, c, j, customSpec) {
  const lw = !customSpec && j > 0.5 ? w2.landWater : w0.landWater;
  const activeLw = pickActiveLandWater(w0, w1, w2, c, j, customSpec);
  set3(U.uLandDeep.value, lw.landDeep);
  set3(U.uLandMid.value, lw.landMid);
  set3(U.uLandBank.value, lw.landBank);
  set3(U.uLandSoil.value, lw.landSoil);
  if (activeLw.mode === 'lut' && syncLandWaterLutUniform(activeLw.lut)) {
    U.uLandWaterMode.value = 2;
    return;
  }
  syncLandWaterLutUniform(null);
  if (customSpec) U.uLandWaterMode.value = lw.mode === 'analytical_river' ? 1 : 0;
  else U.uLandWaterMode.value = j > 0.001 ? 1 : 0;
}

function syncWaterBiomeUniforms(a0, a1, a2, tc, tj, c, j, customSpec) {
  const w0 = a0.water,
    w1 = a1.water,
    w2 = a2.water;
  for (let i = 0; i < WAT_V3.length; i++)
    mix3(U[WAT_V3[i][0]].value, getP(w0, WAT_V3[i][1]), getP(w1, WAT_V3[i][1]), tc);
  mixC3(U.uWaterSparkleTint.value, w0.sparkleTint, w1.sparkleTint, w2.sparkleTint, tc, tj);
  U.uWaterRiverMix.value = mix1(w0.riverMix, w1.riverMix, tc);
  U.uWaterNormalAmp.value = mix1(w0.normalAmp, w2.normalAmp, tj);
  U.uWaterSwellActive.value = customSpec ? w0.swellActive : Math.max(0, Math.min(1, 1 - j));
  U.uWaterSwellSlopeMul.value = customSpec
    ? w0.swellSlopeMul
    : mix1(w0.swellSlopeMul, w1.swellSlopeMul, c) * (1 - j);
  U.uWaterFoamThresh.value = mix1(w0.foam.threshold, w1.foam.threshold, tc);
  U.uWaterPlumeMix.value = mix1(w0.foam.plumeMix, w1.foam.plumeMix, tc);
  U.uWaterRoughness.value = mix1(w0.optics.roughness, w1.optics.roughness, tc);
  U.uWaterCoherence.value = mix1(w0.optics.coherence, w1.optics.coherence, tc);
  U.uCloudShadowAlt.value = mixC1(
    a0.clouds.shadowAltitude,
    a1.clouds.shadowAltitude,
    a2.clouds.shadowAltitude,
    tc,
    tj
  );
  syncLandWaterUniforms(w0, w1, w2, c, j, customSpec);
  mixC3(SHARED_WATER_REFL_UNIFORMS.uWaterSssTint.value, w0.sssTint, w1.sssTint, w2.sssTint, tc, tj);
  SHARED_WATER_REFL_UNIFORMS.uWaterSssScale.value = mix1(w0.sssScale, w1.sssScale, tc);
}

/** Synchronizes sky, cloud, water, Land+Water LUT, and SSS uniforms from indexed biome specs (0-alloc). */
export function syncAllBiomeShaderUniforms(u, b0, b1, b2, c, j, customSpec = null) {
  const a0 = customSpec || b0,
    a1 = customSpec || b1,
    a2 = customSpec || b2;
  const tc = customSpec ? 0 : c,
    tj = customSpec ? 0 : j;
  syncWaterBiomeUniforms(a0, a1, a2, tc, tj, c, j, customSpec);
  const skyArr = u.uSkyC.value;
  for (let i = 0; i < SKY_PATHS.length; i++)
    mixC3(skyArr[i], getP(a0, SKY_PATHS[i]), getP(a1, SKY_PATHS[i]), getP(a2, SKY_PATHS[i]), tc, tj);
  for (let i = 0; i < CLD_V3.length; i++)
    mixC3(
      SHARED_CLOUD_UNIFORMS[CLD_V3[i][0]].value,
      getP(a0, CLD_V3[i][1]),
      getP(a1, CLD_V3[i][1]),
      getP(a2, CLD_V3[i][1]),
      tc,
      tj
    );
  u.uSkyPanoMie.value.set(
    mixC1(a0.sky.pano.mieG, a1.sky.pano.mieG, a2.sky.pano.mieG, tc, tj),
    mixC1(a0.sky.pano.mieScale, a1.sky.pano.mieScale, a2.sky.pano.mieScale, tc, tj),
    mixC1(a0.sky.pano.mieHaloScale, a1.sky.pano.mieHaloScale, a2.sky.pano.mieHaloScale, tc, tj)
  );
  u.uSkyProcMie.value.set(
    mixC1(a0.sky.proc.mieG, a1.sky.proc.mieG, a2.sky.proc.mieG, tc, tj),
    mixC1(a0.sky.proc.mieScale, a1.sky.proc.mieScale, a2.sky.proc.mieScale, tc, tj),
    mixC1(a0.sky.proc.mieHaloScale, a1.sky.proc.mieHaloScale, a2.sky.proc.mieHaloScale, tc, tj)
  );
  u.uCloudProcThresh.value.set(
    mix1(a0.clouds.procThresh[0], a2.clouds.procThresh[0], tj),
    mix1(a0.clouds.procThresh[1], a2.clouds.procThresh[1], tj)
  );
  SHARED_CLOUD_UNIFORMS.uCirrusAlpha.value = mixC1(
    a0.clouds.cirrusAlpha,
    a1.clouds.cirrusAlpha,
    a2.clouds.cirrusAlpha,
    tc,
    tj
  );
}

/** Updates directional sun light position and sky/ocean `uSunDir` uniforms (0-alloc). */
export function syncBiomeSunDirection(sunDirTuple, sunLight, skyUniforms, oceanUniforms) {
  if (Array.isArray(sunDirTuple) && sunDirTuple.length === 3) {
    _sunVec.set(sunDirTuple[0], sunDirTuple[1], sunDirTuple[2]);
    if (_sunVec.lengthSq() > 1e-6) _sunVec.normalize();
    else _sunVec.copy(SUN_DIR);
  } else _sunVec.copy(SUN_DIR);
  skyUniforms.uSunDir.value.copy(_sunVec);
  oceanUniforms.uSunDir.value.copy(_sunVec);
  sunLight.position.copy(_sunVec).multiplyScalar(140);
  const prevSunAuto = sunLight.matrixWorldAutoUpdate;
  sunLight.matrixWorldAutoUpdate = true;
  sunLight.matrixWorldNeedsUpdate = true;
  try {
    sunLight.updateMatrixWorld?.(true);
  } finally {
    sunLight.matrixWorldAutoUpdate = prevSunAuto;
  }
}

const SURFACE_MAT_SLOTS = Object.freeze({
  rock: Object.freeze(['reliefRockMat', 'reliefRockDarkMat']),
  armor: Object.freeze(['reliefArmorMat']),
  canyonCliff: Object.freeze(['canyonRockMat', 'canyonButteMat', 'canyonBoulderMat', 'canyonCliffMat']),
  canyonMesa: Object.freeze(['canyonMesaMat']),
  oilRig: Object.freeze(['oilRigMat', 'radarBastionMat']),
  canyonBridge: Object.freeze(['canyonBridgeMat', 'goliathArmorMat']),
  darkDeck: Object.freeze(['darkDeckMat', 'goliathDeckMat']),
  yellowModule: Object.freeze(['yellowModuleMat', 'canyonBridgeYellowMat', 'goliathYellowMat']),
  foamCollar: Object.freeze(['foamCollarMat']),
  riverFoam: Object.freeze(['riverFoamMat']),
  jungleCanopyDeep: Object.freeze(['jungleCanopyDeepMat']),
  jungleCanopyMid: Object.freeze(['jungleCanopyMidMat']),
  jungleCanopySun: Object.freeze(['jungleCanopySunMat']),
  jungleEarth: Object.freeze(['jungleEarthMat', 'isletEarthMat']),
  jungleGrass: Object.freeze(['jungleGrassMat', 'isletGrassMat']),
});

function applyMaterialHex(m, hex) {
  if (m?.color?.setHex) {
    m.color.setHex(hex);
    return 1;
  }
  if (m?.uniforms?.uFoamColor?.value?.setHex) {
    m.uniforms.uFoamColor.value.setHex(hex);
    return 1;
  }
  return 0;
}

/** Applies hex color overrides from `biomeSpec.surfacePalette` to matching scene materials. */
export function applySurfacePaletteOverrides(materials, surfacePalette) {
  if (!materials || !surfacePalette) return 0;
  let n = 0;
  for (const [k, hex] of Object.entries(surfacePalette)) {
    if (!Number.isInteger(hex)) continue;
    const slots = SURFACE_MAT_SLOTS[k];
    if (slots) {
      for (let i = 0; i < slots.length; i++) n += applyMaterialHex(materials[slots[i]], hex);
      continue;
    }
    n += applyMaterialHex(materials[k], hex);
  }
  return n;
}
