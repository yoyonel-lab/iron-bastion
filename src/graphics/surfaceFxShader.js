// @ts-check
/**
 * Shared atmospheric and surface shader injections: IGN horizon dissolve, waterline wetness,
 * Sector 3 river mist, soft jungle mist materials, and Lambert foliage card shaders.
 *
 * @module graphics/surfaceFxShader
 */

import * as THREE from 'three';
import {
  INACTIVE_TRANSITION_Z,
  DEFAULT_WATERFALL_TRANSITION_SPAN_M,
  resolveAltitudeFrame,
} from '../core/altitudeContract.js';
import { SURFACE_HEX } from './palette.js';
import { SHARED_WATER_UNIFORMS } from './waterUniforms.js';

const DEFAULT_HORIZON_FADE_START_M = 240;
const DEFAULT_HORIZON_FADE_END_M = 306;
const JUNGLE_MIST_OPACITY = 0.44;
const FOLIAGE_ALPHA_TEST = 0.44;

/** Uniform disabling IGN horizon dissolve (`1.0` in photo/debug views). */
export const SHARED_HORIZON_UNIFORMS = { uHorizonDissolveDisable: { value: 0.0 } };

/**
 * Shared spatial water altitude profile `(upperWaterY, lowerWaterY, transitionZWorld, transitionSpanM)`.
 * Evaluates exact per-pixel water elevation across multi-tier escarpments without binary `7 m` snaps.
 */
export const SHARED_ALTITUDE_UNIFORMS = {
  uWaterAltProfile: {
    value: /* @__PURE__ */ new THREE.Vector4(0.0, 0.0, INACTIVE_TRANSITION_Z, DEFAULT_WATERFALL_TRANSITION_SPAN_M),
  },
};

/** Shared waterline wetness band parameters `(renderFloorY, heightM, strength, foamBoost)` + spatial altitude profile. */
export const SHARED_WATERLINE_UNIFORMS = {
  uWaterlineParams: { value: /* @__PURE__ */ new THREE.Vector4(0.0, 1.75, 0.56, 0.22) },
  uWaterlineAltProfile: SHARED_ALTITUDE_UNIFORMS.uWaterAltProfile,
};

/** Shared Sector 3 river mist parameters, distance fade, spatial altitude profile, and tint color. */
export const SHARED_RIVER_MIST_UNIFORMS = {
  uRiverMistParams: { value: /* @__PURE__ */ new THREE.Vector4(0.0, 0.0, 4.4, 30.0) },
  uRiverMistFade: { value: /* @__PURE__ */ new THREE.Vector4(165.0, 0.28, 22.0, 0.0) },
  uRiverMistColor: { value: /* @__PURE__ */ new THREE.Color(0xd4e6d8) },
  uRiverMistAltProfile: SHARED_ALTITUDE_UNIFORMS.uWaterAltProfile,
};

function syncAltitudeProfileUniform(frame) {
  SHARED_ALTITUDE_UNIFORMS.uWaterAltProfile.value.set(
    frame.upperFloorY,
    frame.lowerFloorY,
    frame.transitionZWorld,
    frame.transitionSpanM
  );
}

/**
 * Updates shared waterline wetness elevation and spatial altitude profile from an `AltitudeFrame` or scalar height (`m`).
 *
 * @param {import('../core/altitudeContract.js').AltitudeFrame | Record<string, any> | number} [altitudeOrY=0] - Active altitude frame or water height (`m`).
 * @returns {void}
 */
export function syncWaterlineUniforms(altitudeOrY = 0) {
  const frame = resolveAltitudeFrame(altitudeOrY);
  const waterY = frame.waterFloorY ?? frame.renderFloorY;
  SHARED_WATERLINE_UNIFORMS.uWaterlineParams.value.x = waterY;
  syncAltitudeProfileUniform(frame);
}

/**
 * Updates Sector 3 (or custom biome) river mist intensity, interpolated floor elevation (`m`), and spatial altitude profile.
 *
 * @param {number} [jungleMix=0] - Sector 3 jungle blend factor `[0..1]`.
 * @param {import('../core/altitudeContract.js').AltitudeFrame | Record<string, any> | number} [altitudeOrY=0] - Active altitude frame or water height (`m`).
 * @param {{ density?: number, heightM?: number, nearM?: number, farM?: number, color?: number } | null} [customMist=null] - Optional Biome Studio mist override.
 * @returns {void}
 */
export function syncRiverMistUniforms(jungleMix = 0, altitudeOrY = 0, customMist = null) {
  const frame = resolveAltitudeFrame(altitudeOrY);
  const waterY = frame.waterFloorY ?? frame.renderFloorY;
  syncAltitudeProfileUniform(frame);
  if (customMist) {
    const dens = Math.max(0, Math.min(1, Number(customMist.density) || 0));
    SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.set(
      dens,
      waterY,
      Number(customMist.heightM) || 4.4,
      Number(customMist.nearM) || 30.0
    );
    SHARED_RIVER_MIST_UNIFORMS.uRiverMistFade.value.x = Number(customMist.farM) || 165.0;
    if (Number.isInteger(customMist.color))
      SHARED_RIVER_MIST_UNIFORMS.uRiverMistColor.value.setHex(customMist.color);
    return;
  }
  const j = Math.max(0, Math.min(1, Number(jungleMix) || 0));
  SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.set(j > 0.001 ? j * 0.56 : 0.0, waterY, 4.4, 30.0);
  SHARED_RIVER_MIST_UNIFORMS.uRiverMistFade.value.x = 165.0;
  SHARED_RIVER_MIST_UNIFORMS.uRiverMistColor.value.setHex(0xd4e6d8);
}

/**
 * Patches a Three.js material's `onBeforeCompile` with interleaved-gradient-noise horizon dissolve
 * and Sector 3 river-mist height/distance blending.
 *
 * @template {THREE.Material} T
 * @param {T} material - Target material to patch in place.
 * @param {number} [fadeStart=240] - Dissolve start view-space distance in meters (`m`).
 * @param {number} [fadeEnd=306] - Full discard view-space distance in meters (`m`).
 * @returns {T} The same `material` instance for chaining.
 */
export function applyHorizonDissolve(
  material,
  fadeStart = DEFAULT_HORIZON_FADE_START_M,
  fadeEnd = DEFAULT_HORIZON_FADE_END_M
) {
  const hasCustom = Object.prototype.hasOwnProperty.call(material, 'onBeforeCompile');
  const prev = hasCustom ? material.onBeforeCompile : null;
  const sLit = fadeStart.toFixed(1);
  const eLit = fadeEnd.toFixed(1);
  material.onBeforeCompile = (shader, renderer) => {
    if (prev) prev.call(material, shader, renderer);
    shader.uniforms.uHorizonDissolveDisable = SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable;
    shader.uniforms.uRiverMistParams = SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams;
    shader.uniforms.uRiverMistFade = SHARED_RIVER_MIST_UNIFORMS.uRiverMistFade;
    shader.uniforms.uRiverMistColor = SHARED_RIVER_MIST_UNIFORMS.uRiverMistColor;
    shader.uniforms.uRiverMistAltProfile = SHARED_RIVER_MIST_UNIFORMS.uRiverMistAltProfile;
    shader.uniforms.uRiverMistScrollZ = SHARED_WATER_UNIFORMS.uScrollZ;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vHorizonDist;\nvarying vec3 vRiverMistWPos;')
      .replace(
        '#include <fog_vertex>',
        '#include <fog_vertex>\nvHorizonDist = length(mvPosition.xyz);\nvec4 _rmWp=vec4(transformed,1.0);\n#ifdef USE_INSTANCING\n_rmWp=instanceMatrix*_rmWp;\n#endif\nvRiverMistWPos=(modelMatrix*_rmWp).xyz;'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nuniform float uHorizonDissolveDisable,uRiverMistScrollZ;uniform vec4 uRiverMistParams,uRiverMistFade,uRiverMistAltProfile;uniform vec3 uRiverMistColor;varying float vHorizonDist;varying vec3 vRiverMistWPos;float horizonIgn(vec2 p){return fract(52.9829189*fract(dot(p,vec2(0.06711056,0.00583715))));}`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>\nif(uHorizonDissolveDisable<0.5&&vHorizonDist>${sLit}){if(1.0-smoothstep(${sLit},${eLit},vHorizonDist)<=horizonIgn(gl_FragCoord.xy))discard;}`
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>\nif(uRiverMistParams.x>0.001&&vHorizonDist>uRiverMistParams.w){float _rmWY=mix(uRiverMistAltProfile.y,uRiverMistAltProfile.x,smoothstep(uRiverMistAltProfile.z-uRiverMistAltProfile.w,uRiverMistAltProfile.z,vRiverMistWPos.z)),_rmH=max(0.0,vRiverMistWPos.y-_rmWY),_rmHF=exp(-_rmH/max(uRiverMistParams.z,0.25)),_rmDF=smoothstep(uRiverMistParams.w,uRiverMistFade.x,length(cameraPosition-vRiverMistWPos)),_rmZ=vRiverMistWPos.z-uRiverMistScrollZ,_rmW=0.78+uRiverMistFade.y*(sin(vRiverMistWPos.x*0.085+_rmZ*0.055)*cos(_rmZ*0.040-vRiverMistWPos.x*0.050)),_rmRB=1.0-0.32*smoothstep(14.0,34.0,abs(vRiverMistWPos.x));gl_FragColor.rgb=mix(gl_FragColor.rgb,uRiverMistColor,clamp(uRiverMistParams.x*_rmHF*_rmDF*_rmW*_rmRB,0.0,0.82));}`
      );
  };
  if (!hasCustom) material.customProgramCacheKey = () => `horizon-dissolve-${sLit}-${eLit}`;
  return material;
}

/**
 * Builds the view-angle soft-edged translucent material for Sector 3 atmospheric jungle mist volumes.
 *
 * @returns {THREE.MeshBasicMaterial} Configured transparent mist material (`depthWrite: false`).
 */
export function createJungleMistMat() {
  const mat = new THREE.MeshBasicMaterial({
    color: SURFACE_HEX.jungleMist,
    transparent: true,
    opacity: JUNGLE_MIST_OPACITY,
    depthWrite: false,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMistViewNorm,vMistViewPos;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>\nvec3 _mN=normal;\n#ifdef USE_INSTANCING\n_mN=mat3(instanceMatrix)*_mN;\n#endif\nvMistViewNorm=normalize(normalMatrix*_mN);vMistViewPos=mvPosition.xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMistViewNorm,vMistViewPos;')
      .replace(
        '#include <dithering_fragment>',
        `float mistSoft=smoothstep(0.08,0.82,abs(dot(normalize(vMistViewNorm),normalize(-vMistViewPos))));gl_FragColor.a*=mistSoft*mistSoft;\n#include <dithering_fragment>`
      );
  };
  mat.customProgramCacheKey = () => 's3-jungle-mist-soft-v1';
  return mat;
}

function createFoliageCardFallbackTexture() {
  const data = new Uint8Array([36, 74, 22, 255, 44, 86, 26, 255, 32, 66, 20, 255, 40, 80, 24, 255]);
  const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates an alpha-cutout 3D botanical foliage card material (Lambert: zero GGX Fresnel whiteout + low overdraw cost)
 * with vertex wind sway, sun backlighting, and horizon dissolve.
 *
 * @param {THREE.Texture | null} [map=null] - Optional RGBA foliage atlas texture; uses a 2x2 sRGB fallback when omitted.
 * @returns {THREE.MeshLambertMaterial} Configured double-sided alpha-cutout foliage material.
 */
export function createJungleFoliageCardMat(map = null) {
  const fallbackMap = map || createFoliageCardFallbackTexture();
  const mat = new THREE.MeshLambertMaterial({
    map: fallbackMap,
    alphaTest: FOLIAGE_ALPHA_TEST,
    side: THREE.DoubleSide,
    vertexColors: true,
  });
  mat.userData = { shadowCaster: false, fallbackMap };
  applyHorizonDissolve(mat);
  const prevOBC = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevOBC) prevOBC.call(mat, shader, renderer);
    shader.uniforms.uFoliageTime = SHARED_WATER_UNIFORMS.uTime;
    shader.uniforms.uFoliageScrollZ = SHARED_WATER_UNIFORMS.uScrollZ;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform float uFoliageTime,uFoliageScrollZ;varying float vFolHeight;'
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec3 _fWp=position;
#ifdef USE_INSTANCING
_fWp=(instanceMatrix*vec4(position,1.0)).xyz;
#endif
vFolHeight=clamp(position.y*0.12,0.0,1.0);float _fSw=sin(uFoliageTime*1.4+(_fWp.z-uFoliageScrollZ)*0.18+_fWp.x*0.16)*0.05*clamp(position.y*0.22,0.0,1.0);transformed.x+=_fSw;transformed.z+=_fSw*0.45;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vFolHeight;')
      .replace(
        '#include <opaque_fragment>',
        `vec3 _fSV=normalize((viewMatrix*vec4(normalize(vec3(-0.45,0.72,-0.52)),0.0)).xyz);float _fBack=pow(clamp(dot(-_fSV,normalize(vViewPosition)),0.0,1.0),2.6);outgoingLight+=diffuseColor.rgb*vec3(0.36,0.50,0.08)*(0.14+0.44*_fBack)*(0.24+0.76*vFolHeight);
#include <opaque_fragment>`
      );
  };
  mat.customProgramCacheKey = () => 's3-foliage-cards-v2';
  return mat;
}
