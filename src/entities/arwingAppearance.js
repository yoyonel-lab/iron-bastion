// @ts-check
import * as THREE from 'three';
import { FACTION_ENERGY, SURFACE_HEX, hdrColor } from '../graphics/palette.js';
import { resolveArwingLivery } from '../core/arwingLiveries.js';
import { applyAmbientOcclusion } from '../graphics/aoLightingShader.js';
import { bindBakedAoAtlasToMaterials } from '../graphics/aoTextures.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData } from '../core/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import { SHIP_EXPLO_LIGHT_FRAG_PARS, bindShipExploLightUniforms } from '../graphics/pyroVfx.js';
import { mkAdditiveMat } from './loft.js';
import { ARWING_NOZZLE_MASK } from './arwingGeometry.js';

/**
 * @typedef {Object} ArwingTextures
 * @property {THREE.Texture} [arwingWhiteMap]
 * @property {THREE.Texture} [arwingBlueMap]
 * @property {THREE.Texture} [arwingWhiteOrmhMap]
 * @property {THREE.Texture} [arwingBlueOrmhMap]
 * @property {THREE.Texture} [arwingWhiteNormalMap]
 * @property {THREE.Texture} [arwingBlueNormalMap]
 * @property {THREE.Texture} [arwingFrameNormalMap]
 * @property {THREE.Texture} [arwingFrameOrmhMap]
 * @property {THREE.Texture} [arwingSlateNormalMap]
 * @property {THREE.Texture} [arwingSlateOrmhMap]
 * @property {THREE.Texture} [arwingAoMap]
 */

/**
 * Returns true when the graphics preset requires low-cost materials (no physical clearcoat/iridescence).
 * @param {string | null | undefined} preset
 * @returns {boolean}
 */
export const isLowPreset = (preset) => preset === 'MOBILE' || preset === 'PERFORMANCE';

const CLEARCOAT_BY_FINISH = Object.freeze({
  MATTE: Object.freeze([0, 0.45]),
  SATIN: Object.freeze([0.9, 0.05]),
  METALLIC: Object.freeze([1.0, 0.03]),
});

/** Material keys in `createArwingMaterials` order that receive baked AO UV2 bindings (0..5). */
export const ARWING_BAKED_AO_MAT_KEYS = Object.freeze([
  'whiteMat',
  'blueMat',
  'slateMat',
  'yellowTipMat',
  'redTrimMat',
  'frameMat',
]);

/**
 * Injects per-part GPU detachment discard (`uPartHealth < 0`) and damage scorching onto an Arwing material.
 * @template {THREE.Material} T
 * @param {T} mat
 * @param {THREE.IUniform<Float32Array>} uPartHealth 7-element part health array (`[0..1]`, `< 0` = detached).
 * @returns {T}
 */
function applyArwingDamageShader(mat, uPartHealth) {
  const prev = Object.prototype.hasOwnProperty.call(mat, 'onBeforeCompile') ? mat.onBeforeCompile : null;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(mat, sh, r);
    sh.uniforms.uPartHealth = uPartHealth;
    sh.vertexShader = sh.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aPartId;\nuniform float uPartHealth[7];\nvarying float vPartHealth;'
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nint _pid = int(aPartId + 0.5);\nvPartHealth = uPartHealth[_pid];'
      )
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nif (vPartHealth < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }'
      );
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vPartHealth;')
      .replace(
        '#include <opaque_fragment>',
        'if (vPartHealth < 0.0) discard;\nfloat _dmg = clamp(1.0 - vPartHealth, 0.0, 1.0);\nif (_dmg > 0.01) {\n  outgoingLight *= mix(1.0, 0.30, _dmg * 0.85);\n  float _ember = smoothstep(0.50, 0.95, _dmg);\n  outgoingLight += vec3(1.15, 0.34, 0.06) * _ember * 0.45;\n}\n#include <opaque_fragment>'
      );
  };
  mat.customProgramCacheKey = () => 'arwing-part-dmg-v1';
  return mat;
}

/**
 * Patches PBR hull materials to sample dynamic ship explosion specular reflections.
 * @template {THREE.Material} T
 * @param {T} mat
 * @param {string} cacheKey
 * @returns {T}
 */
function applyShipHullExploReflection(mat, cacheKey) {
  const prev = Object.prototype.hasOwnProperty.call(mat, 'onBeforeCompile') ? mat.onBeforeCompile : null;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(mat, sh, r);
    bindShipExploLightUniforms(sh.uniforms);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${SHIP_EXPLO_LIGHT_FRAG_PARS}`)
      .replace(
        'vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;',
        'reflectedLight.directSpecular += evalShipExploPbrLight(vStaticShadowPos, normalize(vStaticShadowNorm), normalize(cameraPosition - vStaticShadowPos), material.diffuseColor, material.metalness, material.roughness, ambientOcclusion);\nvec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;'
      );
  };
  mat.customProgramCacheKey = () => cacheKey;
  return mat;
}

/**
 * Patches the translucent canopy material to evaluate dynamic explosion reflections in world space.
 * @param {THREE.MeshPhysicalMaterial} mat
 * @returns {THREE.MeshPhysicalMaterial}
 */
function applyCanopyExploReflection(mat) {
  mat.onBeforeCompile = (sh) => {
    bindShipExploLightUniforms(sh.uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCanopyWPos;\nvarying vec3 vCanopyWN;')
      .replace(
        '#include <beginnormal_vertex>',
        '#include <beginnormal_vertex>\nvCanopyWN = normalize(mat3(modelMatrix) * objectNormal);'
      )
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvCanopyWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vCanopyWPos;\nvarying vec3 vCanopyWN;\n${SHIP_EXPLO_LIGHT_FRAG_PARS}`
      )
      .replace(
        '#include <opaque_fragment>',
        'outgoingLight += evalShipExploPbrLight(vCanopyWPos, normalize(vCanopyWN), normalize(cameraPosition - vCanopyWPos), vec3(0.06), 0.18, 0.06, 1.0) * 1.15;\n#include <opaque_fragment>'
      );
  };
  mat.customProgramCacheKey = () => 'arwing-canopy-explo-v1';
  return mat;
}

/**
 * Builds a shadow-map depth material matching GPU part detachment (`uPartHealth < 0` clipped out of shadow frustum).
 * @param {THREE.IUniform<Float32Array>} uPartHealth
 * @returns {THREE.MeshDepthMaterial}
 */
export function createArwingDepthMaterial(uPartHealth) {
  const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depthMat.onBeforeCompile = (sh) => {
    sh.uniforms.uPartHealth = uPartHealth;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPartId;\nuniform float uPartHealth[7];')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nif (uPartHealth[int(aPartId + 0.5)] < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }'
      );
  };
  depthMat.customProgramCacheKey = () => 'arwing-part-depth-v1';
  return depthMat;
}

/**
 * Injects boost-heat glow and blue-to-amber oxidation tinting on the main thruster nozzle skirt (`frameMat`).
 * @param {THREE.MeshStandardMaterial} mat
 * @param {THREE.IUniform<number>} uBoostHeat
 * @returns {THREE.MeshStandardMaterial}
 */
function applyNozzleThermalShader(mat, uBoostHeat) {
  const prev = Object.prototype.hasOwnProperty.call(mat, 'onBeforeCompile') ? mat.onBeforeCompile : null;
  const { Z_MIN, Z_MAX, R_MIN, R_MAX, OX_Z_MIN, OX_Z_MAX, LIP_Z_MIN, LIP_Z_MAX } = ARWING_NOZZLE_MASK;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(mat, sh, r);
    sh.uniforms.uBoostHeat = uBoostHeat;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vNozzlePos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvNozzlePos = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uBoostHeat;\nvarying vec3 vNozzlePos;')
      .replace(
        '#include <opaque_fragment>',
        `float _nz = smoothstep(${Z_MIN}, ${Z_MAX}, vNozzlePos.z) * (1.0 - smoothstep(${R_MIN}, ${R_MAX}, length(vNozzlePos.xy)));\nif (_nz > 0.001) {\n  float _ox = smoothstep(${OX_Z_MIN}, ${OX_Z_MAX}, vNozzlePos.z) * (1.0 - smoothstep(${R_MIN}, ${R_MAX}, length(vNozzlePos.xy)));\n  outgoingLight += mix(vec3(0.18, 0.30, 0.62), vec3(0.42, 0.26, 0.14), _ox * _ox) * _ox * 0.055;\n  float _heat = _nz * clamp(uBoostHeat, 0.0, 1.0);\n  float _lip = smoothstep(${LIP_Z_MIN}, ${LIP_Z_MAX}, vNozzlePos.z);\n  outgoingLight += mix(vec3(1.25, 0.36, 0.05), vec3(2.2, 0.92, 0.32), _lip) * _heat * _heat * 1.25;\n}\n#include <opaque_fragment>`
      );
  };
  mat.customProgramCacheKey = () => 'arwing-part-dmg-v2-explo-v1-nozzle-v2';
  return mat;
}

/** @type {THREE.DataTexture | null} */
let neutralNormalTex = null;
/** @type {THREE.DataTexture | null} */
let neutralOrmhTex = null;
function getNeutralMetalDefaults() {
  if (!neutralNormalTex) {
    neutralNormalTex = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
    neutralNormalTex.needsUpdate = true;
  }
  if (!neutralOrmhTex) {
    neutralOrmhTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    neutralOrmhTex.needsUpdate = true;
  }
  return [neutralNormalTex, neutralOrmhTex];
}

/**
 * Instantiates a hull PBR material from a tuple spec and chains damage, AO, and explosion-reflection shaders.
 * @param {any[]} spec
 * @param {THREE.IUniform<Float32Array>} uPartHealth
 * @param {boolean} usePhysicalHull
 * @returns {THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial}
 */
function buildArwingHullMaterial(spec, uPartHealth, usePhysicalHull) {
  const [color, roughness, metalness, em, env, map, ormh, ao, norm, nSc, phys, metalMap] = spec;
  const usePhys = Boolean(phys && usePhysicalHull);
  /** @type {THREE.MeshPhysicalMaterialParameters} */
  const o = { color, roughness, metalness };
  if (em != null) o.emissive = em;
  if (env != null) o.envMapIntensity = env;
  if (map) o.map = map;
  if (ormh || ao) Object.assign(o, { aoMap: ormh, roughnessMap: ormh, aoMapIntensity: ao });
  if (metalMap) o.metalnessMap = metalMap;
  if (norm) Object.assign(o, { normalMap: norm, normalScale: new THREE.Vector2(nSc, nSc) });
  if (usePhys) Object.assign(o, { clearcoat: 0.9, clearcoatRoughness: 0.05 });
  const mat = usePhys ? new THREE.MeshPhysicalMaterial(o) : new THREE.MeshStandardMaterial(o);
  return applyShipHullExploReflection(
    applyAmbientOcclusion(applyArwingDamageShader(mat, uPartHealth)),
    usePhys ? 'arwing-part-dmg-v2-explo-v1-phys' : 'arwing-part-dmg-v2-explo-v1'
  );
}

/**
 * Creates the full material palette for the Arwing MK-IV rig (hull PBR, nozzle thermal, canopy glass, VFX).
 * @param {ArwingTextures} tex
 * @param {THREE.IUniform<Float32Array>} uPartHealth
 * @param {{ usePhysicalHull?: boolean, uBoostHeat?: THREE.IUniform<number> | null }} [opts={}]
 * @returns {Record<string, any> & {
 *   whiteMat: THREE.MeshStandardMaterial,
 *   blueMat: THREE.MeshStandardMaterial,
 *   slateMat: THREE.MeshStandardMaterial,
 *   yellowTipMat: THREE.MeshStandardMaterial,
 *   redTrimMat: THREE.MeshStandardMaterial,
 *   frameMat: THREE.MeshStandardMaterial,
 *   plainSlateMat: THREE.MeshStandardMaterial,
 *   plainBlueMat: THREE.MeshStandardMaterial,
 *   plainRedMat: THREE.MeshStandardMaterial,
 *   charredStubMat: THREE.MeshStandardMaterial,
 *   stubEmberMat: THREE.MeshBasicMaterial,
 *   glassMat: THREE.MeshPhysicalMaterial,
 *   hdrCyanMat: THREE.MeshBasicMaterial,
 *   plainCyanMat: THREE.MeshBasicMaterial,
 *   hdrMachMat: THREE.MeshBasicMaterial,
 *   contrailMat: THREE.MeshBasicMaterial
 * }}
 */
export function createArwingMaterials(tex = {}, uPartHealth, { usePhysicalHull = true, uBoostHeat = null } = {}) {
  const [wMap, bMap, wOrmh, bOrmh, wNorm, bNorm] = [
    tex.arwingWhiteMap || null,
    tex.arwingBlueMap || null,
    tex.arwingWhiteOrmhMap || null,
    tex.arwingBlueOrmhMap || null,
    tex.arwingWhiteNormalMap || null,
    tex.arwingBlueNormalMap || null,
  ];
  const [nNormPh, nOrmhPh] = getNeutralMetalDefaults();
  const [fNorm, fOrmh] = [tex.arwingFrameNormalMap || nNormPh, tex.arwingFrameOrmhMap || nOrmhPh];
  const [sNorm, sOrmh] = [tex.arwingSlateNormalMap || nNormPh, tex.arwingSlateOrmhMap || nOrmhPh];
  /** @type {Record<string, any>} */
  const mats = {};
  /** @type {Array<[string, ...any[]]>} */
  const specs = [
    ['whiteMat', 0xeef3fa, 0.34, 0.24, null, 1.15, wMap, wOrmh, 0.78, wNorm, 0.78, true],
    ['blueMat', 0x1640c4, 0.32, 0.78, 0x05144a, 1.1, bMap, bOrmh, 0.88, bNorm, 0.85, true],
    ['slateMat', 0x738298, 0.36, 0.8, null, 1.1, null, sOrmh, 0.4, sNorm, 0.35, false, sOrmh],
    ['yellowTipMat', SURFACE_HEX.arwingYellow, 0.24, 0.18, 0x553c00],
    ['redTrimMat', SURFACE_HEX.arwingRed, 0.28, 0.2, SURFACE_HEX.arwingRedEmissive],
    ['frameMat', 0x2c3442, 0.36, 0.92, null, 1.25, null, fOrmh, 0.45, fNorm, 0.35, false, fOrmh],
    ['plainSlateMat', SURFACE_HEX.arwingSlate, 0.36, 0.42],
    [
      'plainBlueMat',
      SURFACE_HEX.arwingCobalt,
      0.42,
      0.72,
      SURFACE_HEX.arwingCobaltEmissive,
      0.56,
      bMap,
      bOrmh,
      0.9,
    ],
    ['plainRedMat', SURFACE_HEX.arwingRed, 0.3, 0.14, SURFACE_HEX.arwingRedEmissive],
  ];
  for (const [k, ...spec] of specs) {
    mats[k] = buildArwingHullMaterial(spec, uPartHealth, usePhysicalHull);
  }
  if (uBoostHeat) applyNozzleThermalShader(mats.frameMat, uBoostHeat);
  const engCol = hdrColor(FACTION_ENERGY.arwingEngine);
  return /** @type {any} */ (
    Object.assign(mats, {
      charredStubMat: applyAmbientOcclusion(
        new THREE.MeshStandardMaterial({ color: 0x161b24, emissive: 0x3b1204, roughness: 0.85, metalness: 0.55 })
      ),
      stubEmberMat: new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.fbCore) }),
      glassMat: applyCanopyExploReflection(
        new THREE.MeshPhysicalMaterial({
          color: SURFACE_HEX.arwingGlass,
          roughness: 0.05,
          metalness: usePhysicalHull ? 0.48 : 0.14,
          clearcoat: 1,
          clearcoatRoughness: 0.03,
          iridescence: usePhysicalHull ? 1.0 : 0,
          iridescenceIOR: 1.62,
          iridescenceThicknessMinimum: 240,
          iridescenceThicknessMaximum: 520,
          envMapIntensity: usePhysicalHull ? 2.35 : 1.6,
          transparent: true,
          opacity: 0.78,
          depthWrite: false,
        })
      ),
      hdrCyanMat: applyArwingDamageShader(new THREE.MeshBasicMaterial({ color: engCol }), uPartHealth),
      plainCyanMat: new THREE.MeshBasicMaterial({ color: engCol }),
      hdrMachMat: mkAdditiveMat(hdrColor(FACTION_ENERGY.arwingMach), 0.86, { side: THREE.DoubleSide }),
      contrailMat: mkAdditiveMat(SURFACE_HEX.arwingVapor, 0.14, { side: THREE.DoubleSide }),
    })
  );
}

const PBR_KEYS =
  'roughness metalness envMapIntensity aoMapIntensity map roughnessMap metalnessMap normalMap clearcoat iridescence transparent opacity'.split(
    ' '
  );
const REFL_MAT_KEYS =
  'whiteMat blueMat slateMat yellowTipMat redTrimMat frameMat plainSlateMat plainBlueMat plainRedMat charredStubMat glassMat'.split(
    ' '
  );
const CHROME_PROPS = {
  roughness: 0,
  metalness: 1,
  envMapIntensity: 1.45,
  aoMapIntensity: 0,
  map: null,
  roughnessMap: null,
  metalnessMap: null,
  normalMap: null,
  clearcoat: 0,
  iridescence: 0,
  transparent: false,
  opacity: 1,
};

function bindMechMaterial(mat, normalMap, ormhMap, aoMapIntensity, metalness, envMapIntensity) {
  if (!normalMap || !ormhMap) return;
  const had = Boolean(mat.normalMap && mat.roughnessMap && mat.metalnessMap);
  Object.assign(mat, {
    normalMap,
    aoMap: ormhMap,
    roughnessMap: ormhMap,
    metalnessMap: ormhMap,
    aoMapIntensity,
    roughness: 0.36,
    metalness,
    envMapIntensity,
  });
  mat.normalScale.set(0.35, 0.35);
  if (!had) mat.needsUpdate = true;
}

/**
 * Builds runtime controller methods for Arwing liveries, quality presets, mechanical PBR textures, IBL envMaps, and baked AO atlas.
 * @param {Record<string, any>} mats
 * @param {{ lowPreset?: boolean, uBoostMix?: THREE.IUniform<number> | null }} [opts={}]
 */
export function createPbrController(mats, { lowPreset = false, uBoostMix = null } = {}) {
  const reflMats = REFL_MAT_KEYS.map((k) => mats[k]);
  let [curEnv, curLod, dbg, saved, low, lastFinishKey] = [
    /** @type {THREE.Texture | null} */ (null),
    -1,
    false,
    /** @type {Record<string, any>[] | null} */ (null),
    Boolean(lowPreset),
    'SATIN',
  ];
  const syncPhysicalQuality = () => {
    const [cc, ccr] = low
      ? [0, 0.45]
      : CLEARCOAT_BY_FINISH[/** @type {keyof typeof CLEARCOAT_BY_FINISH} */ (lastFinishKey)] ||
        CLEARCOAT_BY_FINISH.SATIN;
    for (const m of [mats.whiteMat, mats.blueMat]) {
      if (!m?.isMeshPhysicalMaterial) continue;
      m.clearcoat = cc;
      m.clearcoatRoughness = ccr;
    }
    if (mats.glassMat?.isMeshPhysicalMaterial) {
      const nextIr = low ? 0 : 1.0;
      const irFlipped = mats.glassMat.iridescence > 0 !== nextIr > 0;
      mats.glassMat.iridescence = nextIr;
      mats.glassMat.metalness = low ? 0.14 : 0.48;
      mats.glassMat.envMapIntensity = low ? 1.6 : 2.35;
      if (irFlipped) mats.glassMat.needsUpdate = true;
    }
  };
  const capture = () =>
    reflMats.map((m) =>
      Object.assign(
        { color: m.color.getHex(), emissive: m.emissive ? m.emissive.getHex() : 0 },
        ...PBR_KEYS.map((k) => ({ [k]: m[k] }))
      )
    );
  const chrome = () =>
    reflMats.forEach((m) => {
      const c = Boolean(m.map || m.roughnessMap || m.metalnessMap || m.normalMap);
      m.color.setHex(0xffffff);
      if (m.emissive) m.emissive.setHex(0);
      Object.assign(m, CHROME_PROPS);
      if (c) m.needsUpdate = true;
    });
  const restore = () => {
    if (!saved) return;
    reflMats.forEach((m, i) => {
      const s = /** @type {Record<string, any>[]} */ (saved)[i];
      const c =
        m.map !== s.map ||
        m.roughnessMap !== s.roughnessMap ||
        m.metalnessMap !== s.metalnessMap ||
        m.normalMap !== s.normalMap;
      m.color.setHex(s.color);
      if (m.emissive) m.emissive.setHex(s.emissive);
      for (const k of PBR_KEYS) m[k] = s[k];
      if (c) m.needsUpdate = true;
    });
    saved = null;
  };
  const withDbgWrap = (fn) => {
    if (dbg) restore();
    const res = fn();
    if (dbg) {
      saved = capture();
      chrome();
    }
    return res;
  };
  const applyCore = (inLiv) => {
    const liv = inLiv?.finish ? inLiv : resolveArwingLivery(inLiv);
    const f = liv.finish;
    lastFinishKey = liv.finishKey || 'SATIN';
    /** @type {Array<[THREE.MeshStandardMaterial, THREE.ColorRepresentation, number, number?, number?, number?]>} */
    const entries = [
      [
        mats.whiteMat,
        liv.primary,
        0,
        Math.min(0.85, f.whiteRoughness * (low ? 1 : 1.32)),
        f.whiteMetalness,
        f.envMul * 1.2,
      ],
      [
        mats.blueMat,
        liv.secondary,
        0.18,
        Math.min(0.85, f.blueRoughness * (low ? 1 : 1.22)),
        f.blueMetalness,
        f.envMul * 1.12,
      ],
      [
        mats.plainBlueMat,
        liv.secondary,
        0.18,
        Math.min(0.85, f.blueRoughness + 0.12),
        f.blueMetalness * 0.92,
        f.envMul * 0.62,
      ],
      [mats.yellowTipMat, liv.accent, 0.26, f.accentRoughness, f.accentMetalness],
      [mats.redTrimMat, liv.trim, 0.2, f.accentRoughness + 0.03, f.accentMetalness],
      [mats.glassMat, liv.canopy, 0.35],
    ];
    for (const [m, c, em, r, mt, env] of entries) {
      m.color.set(c);
      if (em) m.emissive.set(c).multiplyScalar(em);
      if (r !== undefined) m.roughness = r;
      if (mt !== undefined) m.metalness = mt;
      if (env !== undefined) m.envMapIntensity = env;
    }
    syncPhysicalQuality();
    return liv;
  };
  return {
    /** Applies an Arwing livery ID or spec object to hull/trim/canopy materials. @param {any} inLiv */
    applyLivery: (inLiv) => withDbgWrap(() => applyCore(inLiv)),
    /** Toggles physical clearcoat/iridescence when switching quality presets. @param {string} preset */
    setQualityPreset(preset) {
      const nextLow = isLowPreset(preset);
      if (nextLow === low) return;
      low = nextLow;
      withDbgWrap(syncPhysicalQuality);
    },
    /** Late-binds mechanical normal/ORMH maps to frame and slate materials. */
    setMechanicalPbr({ frameNormal = null, frameOrmh = null, slateNormal = null, slateOrmh = null } = {}) {
      withDbgWrap(() => {
        bindMechMaterial(mats.frameMat, frameNormal, frameOrmh, 0.45, 0.92, 1.25);
        bindMechMaterial(mats.slateMat, slateNormal, slateOrmh, 0.4, 0.8, 1.1);
      });
    },
    /** Updates normalized nozzle boost heat `[0, 1]`. @param {number} v */
    setBoostHeat(v) {
      if (uBoostMix) uBoostMix.value = Math.max(0, Math.min(1, Number(v) || 0));
    },
    /** Toggles mirror-chrome debug mode across reflective materials. @param {boolean} enabled */
    setReflectionDebug(enabled) {
      const w = Boolean(enabled);
      if (w === dbg) return;
      dbg = w;
      if (w) {
        saved = capture();
        chrome();
      } else restore();
    },
    /** Assigns or clears the IBL environment map on all reflective materials. @param {THREE.Texture | null} envTex @param {number} [maxLod=0] */
    setEnvMap(envTex, maxLod = 0) {
      const [nt, nl] = [envTex || null, envTex ? maxLod : -1];
      if (nt === curEnv && nl === curLod) return;
      const chg = Boolean(nt) !== Boolean(curEnv) || nl !== curLod;
      [curEnv, curLod] = [nt, nl];
      for (const m of reflMats) {
        m.envMap = nt;
        if (chg) m.needsUpdate = true;
      }
    },
    /** Binds the baked AO atlas texture to the 6 Arwing hull material keys. @param {THREE.Texture | null} atlasTex */
    setBakedAoAtlas: (atlasTex) =>
      bindBakedAoAtlasToMaterials(
        ARWING_BAKED_AO_MAT_KEYS.map((k) => mats[k]),
        atlasTex
      ),
  };
}

/** Shared read-only Float32Array UV2 & Int16Array Bent Normal caches across Arwing rig instances (do not mutate in-place). */
/** @type {THREE.TypedArray[] | null} */
let arwingAoUvCache = null;
/** @type {(THREE.TypedArray | null)[] | null} */
let arwingAoBentCache = null;

/**
 * Unwraps (once) and binds cached UV2 (`aAoUv`) and bent normal (`aBentOct`) attributes onto Arwing hull meshes.
 * @param {THREE.Mesh[]} hullMeshes
 * @returns {void}
 */
export function applyArwingBakedAoUvs(hullMeshes) {
  const hullGeos = hullMeshes.map((m) => m.geometry);
  if (!arwingAoUvCache) {
    unwrapAoAtlasGeometries(hullGeos, getAoEntityUnwrapOpts('arwing_mk4'));
    arwingAoUvCache = hullGeos.map((g) => g.attributes.aAoUv.array);
    arwingAoBentCache = hullGeos.map((g) => g.attributes.aBentOct?.array || null);
  } else {
    for (let i = 0; i < hullGeos.length; i++) {
      hullGeos[i].setAttribute('aAoUv', new THREE.Float32BufferAttribute(arwingAoUvCache[i], 2));
      if (arwingAoBentCache?.[i]) {
        hullGeos[i].setAttribute('aBentOct', new THREE.Int16BufferAttribute(arwingAoBentCache[i], 2, true));
      }
    }
  }
  for (const m of hullMeshes) tagAoEntityUserData(m, 'arwing_mk4');
}
