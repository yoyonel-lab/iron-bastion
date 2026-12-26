// @ts-check
import { SHARED_WATER_UNIFORMS } from './waterUniforms.js';
import { STATIC_SHADOW_FRAG_PARS, bindStaticShadowUniforms } from './staticShadowShader.js';
import { PRECOMPUTED_GI_SAMPLE_PARS, PRECOMPUTED_GI_DEBUG_PARS, bindGiUniforms } from './giSystem.js';
import { FALLBACK_BAKED_AO_R8 } from './aoTextures.js';
import { BAKED_AO_UV_GATE_MIN } from './aoAtlasUnwrapper.js';
import { SHARED_WATERLINE_UNIFORMS } from './surfaceFxShader.js';

let activeGiShaderMode = 'frag';

function toggleDefine(defines, key, want) {
  const had = Boolean(defines[key]);
  if (want) defines[key] = 1;
  else delete defines[key];
  return had !== want;
}

function applyGiDefinesToMaterial(mat, shaderMode) {
  if (!mat?.userData?.giManaged) return false;
  mat.defines = mat.defines || {};
  const wantOff = shaderMode === 'off';
  const wantDebug = shaderMode === 'debug';
  const wantVertex = !wantOff && !wantDebug && (shaderMode === 'vertex' || Boolean(mat.userData.giPreferVertex));
  const changed =
    /** @type {number} */ (/** @type {unknown} */ (toggleDefine(mat.defines, 'USE_GI_VERTEX', wantVertex))) |
    /** @type {number} */ (
      /** @type {unknown} */ (toggleDefine(mat.defines, 'USE_GI_FRAG', !wantOff && !wantVertex))
    ) |
    /** @type {number} */ (/** @type {unknown} */ (toggleDefine(mat.defines, 'USE_GI_DEBUG', wantDebug)));
  if (changed) {
    mat.dispose?.();
    mat.needsUpdate = true;
  }
  return Boolean(changed);
}

/**
 * Updates the module-level active GI shader mode (`'off' | 'debug' | 'frag' | 'vertex'`)
 * applied to subsequently compiled materials.
 * @param {string} [shaderMode='frag'] - Target GI shader mode.
 * @returns {void}
 */
export function setActiveGiShaderMode(shaderMode = 'frag') {
  activeGiShaderMode = shaderMode;
}

/**
 * Traverses `scene` and updates `USE_GI_VERTEX` / `USE_GI_FRAG` / `USE_GI_DEBUG` defines
 * on all `userData.giManaged` materials, flagging changed materials for recompilation.
 * @param {import('three').Object3D | null | undefined} scene - Scene or subtree root.
 * @param {string} [shaderMode='frag'] - Target GI shader mode.
 * @returns {number} Number of unique materials whose defines changed.
 */
export function syncGiMaterialDefines(scene, shaderMode = 'frag') {
  activeGiShaderMode = shaderMode;
  if (typeof scene?.traverse !== 'function') return 0;
  let updated = 0;
  const seen = new Set();
  scene.traverse((/** @type {any} */ obj) => {
    if (!obj.material) return;
    for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      if (applyGiDefinesToMaterial(m, shaderMode)) updated++;
    }
  });
  return updated;
}

/**
 * Minimum indirect specular floor multiplier when a surface is fully occluded from direct sun.
 * @type {Readonly<{ shadowIndirectSpecFloor: number }>}
 */
export const SPECULAR_OCCLUSION_SPEC = Object.freeze({ shadowIndirectSpecFloor: 0.52 });

/**
 * Ground-Truth Specular Occlusion (GTSO) analytical cone-cone intersection constants (ATVI-TR-19-01 App. C).
 * @type {Readonly<{ formula: string, percentileU: number, sqrtOneMinusUOverU: number, minConeAngleRad: number }>}
 */
export const GTSO_SPEC = Object.freeze({
  formula: 'ATVI-TR-19-01 App.C Eq.34-35 (analytical cone-cone)',
  percentileU: 0.01,
  sqrtOneMinusUOverU: Math.sqrt(99),
  minConeAngleRad: 0.02,
});

function smoothConeOverlap(d, r1, r2) {
  if (r1 <= 1e-5) return 0;
  const denomR2 = Math.max(1 - Math.cos(r2), 1e-4);
  const maxRatio = r1 >= r2 ? 1 : Math.min(1, (1 - Math.cos(r1)) / denomR2);
  const rMin = Math.min(r1, r2);
  const t = Math.max(0, Math.min(1, 1 - Math.max(0, d - Math.abs(r1 - r2)) / (2 * rMin + 1e-5)));
  return t * t * (3 - 2 * t) * maxRatio;
}

/**
 * Pure JS reference mirror of `evalGtsoSpecularOcclusion` GLSL (ATVI-TR-19-01 App. C Eq. 34-35).
 * Analytically intersects the bent-normal visibility cone (`acos(sqrt(1-ao))`) with the GGX specular lobe cone.
 * @param {number} nDotV - Clamped `dot(N, V)` in `[0, 1]`.
 * @param {number} bentDotR - `dot(bentNormal, R)` in `[-1, 1]`.
 * @param {number} ao - Ambient occlusion visibility in `[0, 1]`.
 * @param {number} roughness - Material roughness in `[0.0525, 1]`.
 * @returns {number} Specular occlusion factor in `[0, 1]`.
 */
export function evalGtsoSpecularOcclusion(nDotV, bentDotR, ao, roughness) {
  const a = Math.min(1, Math.max(0, Number.isFinite(ao) ? ao : 1));
  if (a <= 0) return 0;
  const r = Math.min(1, Math.max(0.0525, Number.isFinite(roughness) ? roughness : 0.5));
  const nv = Math.min(1, Math.max(0, Number.isFinite(nDotV) ? nDotV : 0));
  const brRaw = Math.min(1, Math.max(-1, Number.isFinite(bentDotR) ? bentDotR : nv));
  const s1 = Math.min(1, Math.max(0, (a - 0.95) / 0.05));
  const w1 = s1 * s1 * (3 - 2 * s1);
  const br = brRaw + (Math.max(brRaw, nv) - brRaw) * w1;
  const thetaV = Math.acos(Math.sqrt(Math.max(0, 1 - a)));
  const thetaR = Math.max(
    GTSO_SPEC.minConeAngleRad,
    Math.min(Math.PI * 0.5 - 1e-3, Math.atan(r * r * GTSO_SPEC.sqrtOneMinusUOverU))
  );
  const occRaw = smoothConeOverlap(Math.acos(br), thetaV, thetaR);
  const occRef = Math.max(smoothConeOverlap(Math.acos(nv), Math.PI * 0.5, thetaR), 1e-4);
  return Math.min(1, Math.max(0, occRaw / occRef));
}

const GTSO_GLSL = `float _gtsoConeOverlap(float d,float r1,float r2){if(r1<=1e-5)return 0.0;float _mr=r1>=r2?1.0:min(1.0,(1.0-cos(r1))/max(1.0-cos(r2),1e-4));float _t=clamp(1.0-max(0.0,d-abs(r1-r2))/(2.0*min(r1,r2)+1e-5),0.0,1.0);return _t*_t*(3.0-2.0*_t)*_mr;}
float evalGtsoSpecularOcclusion(float nDotV,float bentDotR,float ao,float rough){float _a=clamp(ao,0.0,1.0);if(_a<=0.0)return 0.0;float _r=clamp(rough,0.0525,1.0),_nv=clamp(nDotV,0.0,1.0),_br0=clamp(bentDotR,-1.0,1.0);float _br=mix(_br0,max(_br0,_nv),smoothstep(0.95,1.0,_a));float _tv=acos(sqrt(max(0.0,1.0-_a))),_tr=clamp(atan(_r*_r*${GTSO_SPEC.sqrtOneMinusUOverU.toFixed(6)}),${GTSO_SPEC.minConeAngleRad.toFixed(4)},1.5698);return clamp(_gtsoConeOverlap(acos(_br),_tv,_tr)/max(_gtsoConeOverlap(acos(_nv),1.5707963,_tr),1e-4),0.0,1.0);}`;

/**
 * 3-bounce Monte Carlo cubic polynomial coefficients for colored multi-bounce AO (ATVI-TR-19-01 Eq. 33).
 * @type {Readonly<{ formula: string, aMul: number, aAdd: number, bMul: number, bAdd: number, cMul: number, cAdd: number }>}
 */
export const MULTI_BOUNCE_AO_SPEC = Object.freeze({
  formula: 'ATVI-TR-19-01 Eq.33 (3-bounce MC cubic)',
  aMul: 2.0404,
  aAdd: -0.3324,
  bMul: -4.7951,
  bAdd: 0.6417,
  cMul: 2.7552,
  cAdd: 0.6903,
});

function evalMultiBounceChannel(v, rho) {
  const r = Math.min(1, Math.max(0, Number.isFinite(rho) ? rho : 0));
  const a = MULTI_BOUNCE_AO_SPEC.aMul * r + MULTI_BOUNCE_AO_SPEC.aAdd;
  const b = MULTI_BOUNCE_AO_SPEC.bMul * r + MULTI_BOUNCE_AO_SPEC.bAdd;
  const c = MULTI_BOUNCE_AO_SPEC.cMul * r + MULTI_BOUNCE_AO_SPEC.cAdd;
  return Math.min(1, Math.max(v, ((v * a + b) * v + c) * v));
}

const fmtGlslSigned = (n) => `${n >= 0 ? '+' : '-'}${Math.abs(n).toFixed(4)}`;

const MULTI_BOUNCE_AO_GLSL = `vec3 evalMultiBounceAo(float vis,vec3 albedo){float _v=clamp(vis,0.0,1.0);vec3 _r=clamp(albedo,vec3(0.0),vec3(1.0)),_a=${MULTI_BOUNCE_AO_SPEC.aMul.toFixed(4)}*_r${fmtGlslSigned(MULTI_BOUNCE_AO_SPEC.aAdd)},_b=${MULTI_BOUNCE_AO_SPEC.bMul.toFixed(4)}*_r${fmtGlslSigned(MULTI_BOUNCE_AO_SPEC.bAdd)},_c=${MULTI_BOUNCE_AO_SPEC.cMul.toFixed(4)}*_r${fmtGlslSigned(MULTI_BOUNCE_AO_SPEC.cAdd)};return clamp(((_v*_a+_b)*_v+_c)*_v,vec3(_v),vec3(1.0));}`;

/**
 * Pure JS reference mirror of `evalMultiBounceAo` GLSL (ATVI-TR-19-01 Eq. 33).
 * Note: JS explicitly guards `NaN` (`vis -> 1`, `rho -> 0`) for unit-test safety;
 * in GLSL, runtime inputs are guaranteed finite (`ambientOcclusion` clamped `[0.14, 1.0]`).
 * @param {number} visibility - Scalar ambient visibility in `[0, 1]`.
 * @param {number[] | { r?: number, g?: number, b?: number }} albedoRgb - Linear diffuse albedo RGB.
 * @returns {[number, number, number]} Colored multi-bounce AO RGB in `[visibility, 1]`.
 */
export function evalMultiBounceAo(visibility, albedoRgb) {
  const v = Math.min(1, Math.max(0, Number.isFinite(visibility) ? visibility : 1));
  const [r = 0, g = 0, b = 0] = Array.isArray(albedoRgb)
    ? albedoRgb
    : [albedoRgb?.r ?? 0, albedoRgb?.g ?? 0, albedoRgb?.b ?? 0];
  return [evalMultiBounceChannel(v, r), evalMultiBounceChannel(v, g), evalMultiBounceChannel(v, b)];
}

/**
 * Evaluates indirect specular attenuation factor from direct sun visibility (`[shadowIndirectSpecFloor, 1]`).
 * @param {number} directSunVis - Direct sun visibility in `[0, 1]`.
 * @returns {number} Indirect specular multiplier.
 */
export function evalShadowIndirectSpecularFactor(directSunVis) {
  const v = Math.min(1, Math.max(0, Number.isFinite(directSunVis) ? directSunVis : 1));
  const f = SPECULAR_OCCLUSION_SPEC.shadowIndirectSpecFloor;
  return f + (1 - f) * v;
}

/**
 * Shared global uniforms controlling vertex AO, AO-map strength, and F6 AO debug mode.
 * @type {{ uVertAoIntensity: { value: number }, uAoMapStrength: { value: number }, uAoDebug: { value: number } }}
 */
export const SHARED_AO_UNIFORMS = {
  uVertAoIntensity: { value: 1.0 },
  uAoMapStrength: { value: 1.0 },
  uAoDebug: { value: 0.0 },
};

/**
 * Shared global uniforms controlling Kaplanyan Specular Anti-Aliasing and split-screen debug visualization.
 * @type {{ uSpecularAA: { value: number }, uSpecularAaDebug: { value: number }, uSpecularAaSplitPx: { value: number } }}
 */
export const SHARED_SPECULAR_AA_UNIFORMS = {
  uSpecularAA: { value: 1.0 },
  uSpecularAaDebug: { value: 0.0 },
  uSpecularAaSplitPx: { value: 640.0 },
};

/**
 * Syncs specular anti-aliasing uniforms (`uSpecularAA`, `uSpecularAaDebug`, `uSpecularAaSplitPx`).
 * @param {import('../core/types.js').Settings | null | undefined} settings - Active graphics settings.
 * @param {number | null} [aaDebugMode=null] - AA debug mode (`2` = split view, `3` = roughness variance heatmap).
 * @param {number | null} [splitPx=null] - Split-line X coordinate in internal framebuffer pixels (`px`).
 * @returns {void}
 */
export function syncSpecularAaUniforms(settings, aaDebugMode = null, splitPx = null) {
  SHARED_SPECULAR_AA_UNIFORMS.uSpecularAA.value = settings?.specularAA !== false ? 1.0 : 0.0;
  if (aaDebugMode !== null)
    SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaDebug.value = aaDebugMode === 3 ? 1.0 : aaDebugMode === 2 ? 2.0 : 0.0;
  if (Number.isFinite(splitPx) && splitPx > 0) SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaSplitPx.value = splitPx;
}

/**
 * Syncs `SHARED_AO_UNIFORMS` from `settings.aoMode` / `settings.aoIntensity` and optional AO debug toggle.
 * @param {Record<string, any> | null | undefined} settings - Active graphics settings.
 * @param {boolean | null} [aoDebug=null] - Optional AO debug heatmap override.
 * @returns {void}
 */
export function syncAoUniforms(settings, aoDebug = null) {
  const mode = Number.parseInt(settings?.aoMode ?? 2, 10);
  const active = mode > 0 ? (Number.isFinite(settings?.aoIntensity) ? settings.aoIntensity : 1.0) : 0.0;
  SHARED_AO_UNIFORMS.uVertAoIntensity.value = SHARED_AO_UNIFORMS.uAoMapStrength.value = active;
  if (aoDebug !== null) SHARED_AO_UNIFORMS.uAoDebug.value = aoDebug ? 1.0 : 0.0;
}

const AO_VERT_PARS = `#include <common>
uniform float uVertAoIntensity;attribute float aAoOcc;attribute vec2 aAoUv;attribute vec2 aBentOct;varying float vVertAo;varying vec2 vAoUv;varying vec3 vStaticShadowPos,vStaticShadowNorm,vBentNormW;varying float vStaticShadowDist;
vec3 _decodeOctNormal(vec2 e){vec3 v=vec3(e.xy,1.0-abs(e.x)-abs(e.y));float t=max(-v.z,0.0);v.xy+=vec2(v.x>=0.0?-t:t,v.y>=0.0?-t:t);return normalize(v);}
#ifdef USE_GI_VERTEX
varying vec3 vGiIrrad;
${PRECOMPUTED_GI_SAMPLE_PARS}
#endif`;

const AO_VERT_FOG = `#include <fog_vertex>
vec4 _ssWp=vec4(transformed,1.0);vec3 _ssWn=objectNormal;vec3 _bnLoc=(abs(aBentOct.x)+abs(aBentOct.y)>1e-5)?_decodeOctNormal(aBentOct):objectNormal;
#ifdef USE_INSTANCING
_ssWp=instanceMatrix*_ssWp;_ssWn=mat3(instanceMatrix)*_ssWn;_bnLoc=mat3(instanceMatrix)*_bnLoc;
#endif
_ssWp=modelMatrix*_ssWp;vStaticShadowPos=_ssWp.xyz;vStaticShadowNorm=normalize(mat3(modelMatrix)*_ssWn);vBentNormW=normalize(mat3(modelMatrix)*mix(_ssWn,_bnLoc,clamp(uVertAoIntensity,0.0,1.0)));vStaticShadowDist=length(mvPosition.xyz);
#ifdef USE_GI_VERTEX
vGiIrrad=uGiParams.w>0.5?evalPrecomputedGi(vStaticShadowPos,vBentNormW):vec3(0.0);
#endif`;

const AO_FRAG_PARS = `#include <common>
uniform float uVertAoIntensity,uAoMapStrength,uAoDebug,uSpecularAA,uSpecularAaDebug,uSpecularAaSplitPx,uWaterScrollZ,uWetnessWeight,uBakedAoWeight;uniform sampler2D uBakedAoMap;uniform vec4 uWaterlineParams,uWaterlineAltProfile;varying float vVertAo;varying vec2 vAoUv;varying vec3 vStaticShadowPos,vStaticShadowNorm,vBentNormW;varying float vStaticShadowDist;
${MULTI_BOUNCE_AO_GLSL}
${GTSO_GLSL}
${STATIC_SHADOW_FRAG_PARS}
#ifdef USE_GI_VERTEX
uniform vec4 uGiParams;varying vec3 vGiIrrad;
#elif defined(USE_GI_FRAG)
${PRECOMPUTED_GI_SAMPLE_PARS}
#if defined(USE_GI_DEBUG) && defined(USE_GI_FRAG)
${PRECOMPUTED_GI_DEBUG_PARS}
#endif
#endif`;

const AO_WETNESS_FRAG = `#include <metalnessmap_fragment>
if(uWetnessWeight>0.01){float _wZ=vStaticShadowPos.z-uWaterScrollZ,_wY=mix(uWaterlineAltProfile.y,uWaterlineAltProfile.x,smoothstep(uWaterlineAltProfile.z-uWaterlineAltProfile.w,uWaterlineAltProfile.z,vStaticShadowPos.z)),_wH=(vStaticShadowPos.y-_wY)+sin(vStaticShadowPos.x*1.15+_wZ*0.92)*0.16+cos(vStaticShadowPos.x*2.45-_wZ*1.85)*0.07,_wetMask=(1.0-smoothstep(-0.10,uWaterlineParams.y,_wH))*smoothstep(-1.8,-0.3,_wH)*uWetnessWeight;diffuseColor.rgb*=mix(1.0,uWaterlineParams.z,_wetMask);roughnessFactor=mix(roughnessFactor,min(roughnessFactor,uWaterlineParams.w),_wetMask*0.85);}`;

const AO_SPECAA_FRAG = `#include <lights_physical_fragment>
float _saaVarDbg=0.0;if((uSpecularAaDebug>1.5)?(gl_FragCoord.x<uSpecularAaSplitPx):(uSpecularAA>0.5||uSpecularAaDebug>0.5)){vec3 _saaDx=dFdx(normal),_saaDy=dFdy(normal);_saaVarDbg=min(max(dot(_saaDx,_saaDx),dot(_saaDy,_saaDy))*0.35,0.18);material.roughness=clamp(sqrt(material.roughness*material.roughness+_saaVarDbg),0.0525,1.0);}`;

const AO_OPAQUE_FRAG = `if(uSpecularAaDebug>0.5&&uSpecularAaDebug<1.5){float _sv=clamp(_saaVarDbg/0.18,0.0,1.0);outgoingLight=mix(mix(vec3(0.04,0.07,0.14),vec3(0.06,0.78,0.94),clamp(_sv*2.0,0.0,1.0)),mix(vec3(0.98,0.84,0.12),vec3(1.0,0.18,0.12),clamp((_sv-0.5)*2.0,0.0,1.0)),step(0.5,_sv));}else if(uStaticShadowParams.w > 0.5||uStaticShadowDebugOpt.x>0.5){outgoingLight=evalStaticShadowDebugColor(vStaticShadowPos,uStaticShadowDebugOpt.x>0.5?_staticShadow:min(_staticShadow,mix(1.0-uStaticShadowParams.x,1.0,_geoSunVis)));}else if(uAoDebug>0.5){outgoingLight=vec3(ambientOcclusion);}
#if defined(USE_GI_DEBUG) && defined(USE_GI_FRAG)
else if(uGiDebug>0.5&&uGiParams.w>0.5){outgoingLight=evalGiDebugColor(vStaticShadowPos,_giIrrad,ambientOcclusion,_flatIndirect,material.diffuseColor);}
#endif
#include <opaque_fragment>`;

const buildAoMapFrag = (
  wLit
) => `float _staticShadow=evalStaticShadowFactor(vStaticShadowPos,vStaticShadowNorm,vStaticShadowDist);float _geoSunVis=smoothstep(-0.04,0.14,dot(normalize(vStaticShadowNorm+vec3(0.0,1e-5,0.0)),uStaticShadowSunDir));float _directSunVis=evalDirectSunVisibility( _staticShadow )*_geoSunVis;float _indirectSpecShadowOcc=mix(${SPECULAR_OCCLUSION_SPEC.shadowIndirectSpecFloor.toFixed(2)},1.0,_directSunVis);
#ifdef USE_RELIEF
reflectedLight.directDiffuse *= _staticShadow * _geoSunVis * reliefSelfShadow;reflectedLight.directSpecular *= _directSunVis * reliefSelfShadow;reflectedLight.indirectDiffuse *= mix(0.68, 1.0, reliefSelfShadow);
#else
reflectedLight.directDiffuse *= _staticShadow * _geoSunVis;reflectedLight.directSpecular *= _directSunVis;
#endif
float ambientOcclusion=1.0;
#ifdef USE_AOMAP
#ifdef USE_RELIEF
float _aoMapVal=textureGrad(aoMap,reliefUv,_rDdx,_rDdy).r;
#else
float _aoMapVal=texture2D(aoMap,vAoMapUv).r;
#endif
ambientOcclusion*=(_aoMapVal-1.0)*(aoMapIntensity*uAoMapStrength)+1.0;
#endif
float _macroAo=(uBakedAoWeight>0.0&&vAoUv.x>${BAKED_AO_UV_GATE_MIN})?mix(vVertAo,texture2D(uBakedAoMap,vAoUv).r,uBakedAoWeight):vVertAo;
ambientOcclusion=clamp(ambientOcclusion*mix(1.0,_macroAo,clamp(uVertAoIntensity*${wLit},0.0,1.5)),0.14,1.0);
#ifdef USE_GI_VERTEX
if(uGiParams.w>0.5&&uGiParams.x>0.001){reflectedLight.indirectDiffuse=mix(reflectedLight.indirectDiffuse,vGiIrrad*material.diffuseColor*uGiParams.x,clamp(uGiParams.y,0.0,1.0));}
#elif defined(USE_GI_FRAG)
vec3 _flatIndirect=reflectedLight.indirectDiffuse,_giIrrad=vec3(0.0);vec3 _bentGiN=normalize(vBentNormW);
#if defined(USE_GI_DEBUG) && defined(USE_GI_FRAG)
if(uGiParams.w>0.5){_giIrrad=evalPrecomputedGi(vStaticShadowPos,_bentGiN);if(uGiParams.x>0.001){reflectedLight.indirectDiffuse=mix(reflectedLight.indirectDiffuse,_giIrrad*material.diffuseColor*uGiParams.x,clamp(uGiParams.y,0.0,1.0));}}
#else
if(uGiParams.w>0.5&&uGiParams.x>0.001){_giIrrad=evalPrecomputedGi(vStaticShadowPos,_bentGiN);reflectedLight.indirectDiffuse=mix(reflectedLight.indirectDiffuse,_giIrrad*material.diffuseColor*uGiParams.x,clamp(uGiParams.y,0.0,1.0));}
#endif
#endif
reflectedLight.indirectDiffuse*=evalMultiBounceAo(ambientOcclusion,material.diffuseColor);reflectedLight.directDiffuse*=mix(1.0,ambientOcclusion,0.34);
#if defined(USE_CLEARCOAT)
clearcoatSpecularDirect *= _directSunVis;clearcoatSpecularIndirect *= ambientOcclusion * _indirectSpecShadowOcc;
#endif
#if defined(USE_SHEEN)
sheenSpecularIndirect*=ambientOcclusion;
#endif
#if defined(USE_ENVMAP)&&defined(STANDARD)
vec3 _bentV=normalize((viewMatrix*vec4(vBentNormW,0.0)).xyz);
reflectedLight.indirectSpecular*=evalGtsoSpecularOcclusion(saturate(dot(geometryNormal,geometryViewDir)),dot(_bentV,reflect(-geometryViewDir,geometryNormal)),ambientOcclusion,material.roughness)*_indirectSpecShadowOcc;
#endif`;

const LAMBERT_GI_V_PARS = `#include <common>
varying vec3 vLgWPos,vLgWNorm;
#ifdef USE_GI_VERTEX
varying vec3 vLgGi;
${PRECOMPUTED_GI_SAMPLE_PARS}
#endif`;

const LAMBERT_GI_V_FOG = `#include <fog_vertex>
vec4 _lgWp=vec4(transformed,1.0);vec3 _lgWn=objectNormal;
#ifdef USE_INSTANCING
_lgWp=instanceMatrix*_lgWp;_lgWn=mat3(instanceMatrix)*_lgWn;
#endif
vLgWPos=(modelMatrix*_lgWp).xyz;vLgWNorm=normalize(mat3(modelMatrix)*_lgWn);
#ifdef USE_GI_VERTEX
vLgGi=uGiParams.w>0.5?evalPrecomputedGi(vLgWPos,vLgWNorm):vec3(0.0);
#endif`;

const LAMBERT_GI_F_PARS = `#include <common>
varying vec3 vLgWPos,vLgWNorm;
#ifdef USE_GI_VERTEX
uniform vec4 uGiParams;varying vec3 vLgGi;
#elif defined(USE_GI_FRAG)
${PRECOMPUTED_GI_SAMPLE_PARS}
#if defined(USE_GI_DEBUG) && defined(USE_GI_FRAG)
${PRECOMPUTED_GI_DEBUG_PARS}
#endif
#endif`;

/**
 * Injects vertex-evaluated Precomputed GI + F7 GI Debug view into lightweight `MeshLambertMaterial` shaders.
 * @param {import('three').MeshLambertMaterial} material - Target Lambert material.
 * @param {{ giMixExpr?: string, aoExpr?: string }} [opts] - GLSL expressions for GI blend weight and debug AO term.
 * @returns {import('three').MeshLambertMaterial} The mutated material (for chaining).
 */
export function applyLambertGi(material, { giMixExpr = '1.0', aoExpr = '1.0' } = {}) {
  if (!material?.isMeshLambertMaterial) return material;
  const prev = Object.prototype.hasOwnProperty.call(material, 'onBeforeCompile') ? material.onBeforeCompile : null;
  Object.assign(material.userData, { giManaged: true, giPreferVertex: true });
  applyGiDefinesToMaterial(material, activeGiShaderMode);
  material.onBeforeCompile = (shader, renderer) => {
    if (prev) prev.call(material, shader, renderer);
    bindGiUniforms(shader.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', LAMBERT_GI_V_PARS)
      .replace('#include <fog_vertex>', LAMBERT_GI_V_FOG);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', LAMBERT_GI_F_PARS)
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
#ifdef USE_GI_VERTEX
if(uGiParams.w>0.5&&uGiParams.x>0.001){reflectedLight.indirectDiffuse=mix(reflectedLight.indirectDiffuse,vLgGi*diffuseColor.rgb*uGiParams.x,clamp(uGiParams.y*(${giMixExpr}),0.0,1.0));}
#elif defined(USE_GI_FRAG)
vec3 _lgFlat=reflectedLight.indirectDiffuse,_lgGi=vec3(0.0);
if(uGiParams.w>0.5){_lgGi=evalPrecomputedGi(vLgWPos,normalize(vLgWNorm));if(uGiParams.x>0.001){reflectedLight.indirectDiffuse=mix(reflectedLight.indirectDiffuse,_lgGi*diffuseColor.rgb*uGiParams.x,clamp(uGiParams.y*(${giMixExpr}),0.0,1.0));}}
#endif`
      )
      .replace(
        '#include <opaque_fragment>',
        `#if defined(USE_GI_DEBUG) && defined(USE_GI_FRAG)
if(uGiDebug>0.5&&uGiParams.w>0.5){outgoingLight=evalGiDebugColor(vLgWPos,_lgGi,${aoExpr},_lgFlat,diffuseColor.rgb);}
#endif
#include <opaque_fragment>`
      );
  };
  return material;
}

/**
 * Injects vertex/baked R8 AO, bent-normal GTSO specular occlusion, multi-bounce AO, static shadows,
 * precomputed GI, waterline wetness, and specular AA into a `MeshStandardMaterial` or `MeshPhysicalMaterial`.
 * Preserves any existing `onBeforeCompile` hook and sets `customProgramCacheKey` when none existed.
 * @param {any} material - Target PBR material (`MeshStandardMaterial` or `MeshPhysicalMaterial`).
 * @param {{
 *   vertWeight?: number,
 *   wetnessWeight?: number,
 *   giPreferVertex?: boolean,
 *   sharedBakedAoUniforms?: Record<string, any> | null,
 * }} [opts] - Shader injection options.
 * @returns {any} The mutated material.
 */
export function applyAmbientOcclusion(
  material,
  { vertWeight = 1.0, wetnessWeight = 0.0, giPreferVertex = false, sharedBakedAoUniforms = null } = {}
) {
  if (!material || (!material.isMeshStandardMaterial && !material.isMeshPhysicalMaterial)) return material;
  const hasCustom = Object.prototype.hasOwnProperty.call(material, 'onBeforeCompile');
  const prev = hasCustom ? material.onBeforeCompile : null;
  const wLit = vertWeight.toFixed(2);
  const wetU = { value: wetnessWeight };
  const bakedAoUniforms = sharedBakedAoUniforms || {
    uBakedAoMap: { value: FALLBACK_BAKED_AO_R8 },
    uBakedAoWeight: { value: 0.0 },
  };
  Object.assign(material.userData, {
    wetnessWeightUniform: wetU,
    bakedAoUniforms,
    giManaged: true,
    giPreferVertex: Boolean(giPreferVertex),
  });
  applyGiDefinesToMaterial(material, activeGiShaderMode);
  material.onBeforeCompile = (shader, renderer) => {
    if (prev) prev.call(material, shader, renderer);
    Object.assign(
      shader.uniforms,
      SHARED_AO_UNIFORMS,
      SHARED_SPECULAR_AA_UNIFORMS,
      SHARED_WATERLINE_UNIFORMS,
      bakedAoUniforms,
      {
        uWaterScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
        uWetnessWeight: wetU,
      }
    );
    bindStaticShadowUniforms(shader.uniforms);
    bindGiUniforms(shader.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', AO_VERT_PARS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvVertAo = 1.0 - aAoOcc;vAoUv = aAoUv;')
      .replace('#include <fog_vertex>', AO_VERT_FOG);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', AO_FRAG_PARS)
      .replace('#include <metalnessmap_fragment>', AO_WETNESS_FRAG)
      .replace('#include <lights_physical_fragment>', AO_SPECAA_FRAG)
      .replace('#include <aomap_fragment>', buildAoMapFrag(wLit))
      .replace('#include <opaque_fragment>', AO_OPAQUE_FRAG);
  };
  if (!hasCustom) material.customProgramCacheKey = () => `pbr-ao-v1-${wLit}`;
  return material;
}
