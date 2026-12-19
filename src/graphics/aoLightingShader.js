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
  if (changed) mat.needsUpdate = true;
  return Boolean(changed);
}

export function setActiveGiShaderMode(shaderMode = 'frag') {
  activeGiShaderMode = shaderMode;
}

export function syncGiMaterialDefines(scene, shaderMode = 'frag') {
  activeGiShaderMode = shaderMode;
  if (typeof scene?.traverse !== 'function') return 0;
  let updated = 0;
  const seen = new Set();
  scene.traverse((obj) => {
    if (!obj.material) return;
    for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      if (applyGiDefinesToMaterial(m, shaderMode)) updated++;
    }
  });
  return updated;
}

export const SPECULAR_OCCLUSION_SPEC = Object.freeze({ shadowIndirectSpecFloor: 0.52 });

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
 */
export function evalMultiBounceAo(visibility, albedoRgb) {
  const v = Math.min(1, Math.max(0, Number.isFinite(visibility) ? visibility : 1));
  const [r = 0, g = 0, b = 0] = Array.isArray(albedoRgb)
    ? albedoRgb
    : [albedoRgb?.r ?? 0, albedoRgb?.g ?? 0, albedoRgb?.b ?? 0];
  return [evalMultiBounceChannel(v, r), evalMultiBounceChannel(v, g), evalMultiBounceChannel(v, b)];
}

export function evalShadowIndirectSpecularFactor(directSunVis) {
  const v = Math.min(1, Math.max(0, Number.isFinite(directSunVis) ? directSunVis : 1));
  const f = SPECULAR_OCCLUSION_SPEC.shadowIndirectSpecFloor;
  return f + (1 - f) * v;
}

export const SHARED_AO_UNIFORMS = {
  uVertAoIntensity: { value: 1.0 },
  uAoMapStrength: { value: 1.0 },
  uAoDebug: { value: 0.0 },
};

export const SHARED_SPECULAR_AA_UNIFORMS = {
  uSpecularAA: { value: 1.0 },
  uSpecularAaDebug: { value: 0.0 },
  uSpecularAaSplitPx: { value: 640.0 },
};

export function syncSpecularAaUniforms(settings, aaDebugMode = null, splitPx = null) {
  SHARED_SPECULAR_AA_UNIFORMS.uSpecularAA.value = settings?.specularAA !== false ? 1.0 : 0.0;
  if (aaDebugMode !== null)
    SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaDebug.value = aaDebugMode === 3 ? 1.0 : aaDebugMode === 2 ? 2.0 : 0.0;
  if (Number.isFinite(splitPx) && splitPx > 0) SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaSplitPx.value = splitPx;
}

export function syncAoUniforms(settings, aoDebug = null) {
  const mode = Number.parseInt(settings?.aoMode ?? 2, 10);
  const active = mode > 0 ? (Number.isFinite(settings?.aoIntensity) ? settings.aoIntensity : 1.0) : 0.0;
  SHARED_AO_UNIFORMS.uVertAoIntensity.value = SHARED_AO_UNIFORMS.uAoMapStrength.value = active;
  if (aoDebug !== null) SHARED_AO_UNIFORMS.uAoDebug.value = aoDebug ? 1.0 : 0.0;
}

const AO_VERT_PARS = `#include <common>
attribute float aAoOcc;attribute vec2 aAoUv;varying float vVertAo;varying vec2 vAoUv;varying vec3 vStaticShadowPos,vStaticShadowNorm;varying float vStaticShadowDist;
#ifdef USE_GI_VERTEX
varying vec3 vGiIrrad;
${PRECOMPUTED_GI_SAMPLE_PARS}
#endif`;

const AO_VERT_FOG = `#include <fog_vertex>
vec4 _ssWp=vec4(transformed,1.0);vec3 _ssWn=objectNormal;
#ifdef USE_INSTANCING
_ssWp=instanceMatrix*_ssWp;_ssWn=mat3(instanceMatrix)*_ssWn;
#endif
_ssWp=modelMatrix*_ssWp;vStaticShadowPos=_ssWp.xyz;vStaticShadowNorm=normalize(mat3(modelMatrix)*_ssWn);vStaticShadowDist=length(mvPosition.xyz);
#ifdef USE_GI_VERTEX
vGiIrrad=uGiParams.w>0.5?evalPrecomputedGi(vStaticShadowPos,vStaticShadowNorm):vec3(0.0);
#endif`;

const AO_FRAG_PARS = `#include <common>
uniform float uVertAoIntensity,uAoMapStrength,uAoDebug,uSpecularAA,uSpecularAaDebug,uSpecularAaSplitPx,uWaterScrollZ,uWetnessWeight,uBakedAoWeight;uniform sampler2D uBakedAoMap;uniform vec4 uWaterlineParams;varying float vVertAo;varying vec2 vAoUv;varying vec3 vStaticShadowPos,vStaticShadowNorm;varying float vStaticShadowDist;
${MULTI_BOUNCE_AO_GLSL}
${STATIC_SHADOW_FRAG_PARS}
#ifdef USE_GI_VERTEX
uniform vec4 uGiParams;varying vec3 vGiIrrad;
#elif defined(USE_GI_FRAG)
${PRECOMPUTED_GI_SAMPLE_PARS}
#ifdef USE_GI_DEBUG
${PRECOMPUTED_GI_DEBUG_PARS}
#endif
#endif`;

const AO_WETNESS_FRAG = `#include <metalnessmap_fragment>
if(uWetnessWeight>0.01){float _wZ=vStaticShadowPos.z-uWaterScrollZ,_wH=(vStaticShadowPos.y-uWaterlineParams.x)+sin(vStaticShadowPos.x*1.15+_wZ*0.92)*0.16+cos(vStaticShadowPos.x*2.45-_wZ*1.85)*0.07,_wetMask=(1.0-smoothstep(-0.10,uWaterlineParams.y,_wH))*smoothstep(-1.8,-0.3,_wH)*uWetnessWeight;diffuseColor.rgb*=mix(1.0,uWaterlineParams.z,_wetMask);roughnessFactor=mix(roughnessFactor,min(roughnessFactor,uWaterlineParams.w),_wetMask*0.85);}`;

const AO_SPECAA_FRAG = `#include <lights_physical_fragment>
float _saaVarDbg=0.0;if((uSpecularAaDebug>1.5)?(gl_FragCoord.x<uSpecularAaSplitPx):(uSpecularAA>0.5||uSpecularAaDebug>0.5)){vec3 _saaDx=dFdx(normal),_saaDy=dFdy(normal);_saaVarDbg=min(max(dot(_saaDx,_saaDx),dot(_saaDy,_saaDy))*0.35,0.18);material.roughness=clamp(sqrt(material.roughness*material.roughness+_saaVarDbg),0.0525,1.0);}`;

const AO_OPAQUE_FRAG = `if(uSpecularAaDebug>0.5&&uSpecularAaDebug<1.5){float _sv=clamp(_saaVarDbg/0.18,0.0,1.0);outgoingLight=mix(mix(vec3(0.04,0.07,0.14),vec3(0.06,0.78,0.94),clamp(_sv*2.0,0.0,1.0)),mix(vec3(0.98,0.84,0.12),vec3(1.0,0.18,0.12),clamp((_sv-0.5)*2.0,0.0,1.0)),step(0.5,_sv));}else if(uStaticShadowParams.w > 0.5||uStaticShadowDebugOpt.x>0.5){outgoingLight=evalStaticShadowDebugColor(vStaticShadowPos,uStaticShadowDebugOpt.x>0.5?_staticShadow:min(_staticShadow,mix(1.0-uStaticShadowParams.x,1.0,_geoSunVis)));}else if(uAoDebug>0.5){outgoingLight=vec3(ambientOcclusion);}
#ifdef USE_GI_DEBUG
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
vec3 _flatIndirect=reflectedLight.indirectDiffuse,_giIrrad=vec3(0.0);
#ifdef USE_GI_DEBUG
if(uGiParams.w>0.5){_giIrrad=evalPrecomputedGi(vStaticShadowPos,vStaticShadowNorm);if(uGiParams.x>0.001){reflectedLight.indirectDiffuse=mix(reflectedLight.indirectDiffuse,_giIrrad*material.diffuseColor*uGiParams.x,clamp(uGiParams.y,0.0,1.0));}}
#else
if(uGiParams.w>0.5&&uGiParams.x>0.001){_giIrrad=evalPrecomputedGi(vStaticShadowPos,vStaticShadowNorm);reflectedLight.indirectDiffuse=mix(reflectedLight.indirectDiffuse,_giIrrad*material.diffuseColor*uGiParams.x,clamp(uGiParams.y,0.0,1.0));}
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
reflectedLight.indirectSpecular*=computeSpecularOcclusion(saturate(dot(geometryNormal,geometryViewDir)),ambientOcclusion,material.roughness)*_indirectSpecShadowOcc;
#endif`;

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
