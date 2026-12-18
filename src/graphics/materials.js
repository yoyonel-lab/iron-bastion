import * as THREE from 'three';
import { SUN_DIR } from '../core/math.js';
import { FACTION_ENERGY, SURFACE_HEX, hdrColor } from './palette.js';
import { SHARED_WATER_UNIFORMS, createWaterCollarMaterial } from './waterShaders.js';
import { STATIC_SHADOW_FRAG_PARS, bindStaticShadowUniforms } from './staticShadows.js';
import { PRECOMPUTED_GI_SAMPLE_PARS, PRECOMPUTED_GI_DEBUG_PARS, bindGiUniforms } from './giSystem.js';
import { FALLBACK_BAKED_AO_R8 } from './aoTextures.js';
import { BAKED_AO_UV_GATE_MIN } from './aoAtlasUnwrapper.js';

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
    toggleDefine(mat.defines, 'USE_GI_VERTEX', wantVertex) |
    toggleDefine(mat.defines, 'USE_GI_FRAG', !wantOff && !wantVertex) |
    toggleDefine(mat.defines, 'USE_GI_DEBUG', wantDebug);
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
export const SHARED_HORIZON_UNIFORMS = { uHorizonDissolveDisable: { value: 0.0 } };
export const SHARED_WATERLINE_UNIFORMS = { uWaterlineParams: { value: new THREE.Vector4(0.0, 1.75, 0.56, 0.22) } };
export const SHARED_RELIEF_UNIFORMS = {
  uReliefSunDir: { value: SUN_DIR.clone() },
};

export function syncSpecularAaUniforms(settings, aaDebugMode = null, splitPx = null) {
  SHARED_SPECULAR_AA_UNIFORMS.uSpecularAA.value = settings?.specularAA !== false ? 1.0 : 0.0;
  if (aaDebugMode !== null)
    SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaDebug.value = aaDebugMode === 3 ? 1.0 : aaDebugMode === 2 ? 2.0 : 0.0;
  if (Number.isFinite(splitPx) && splitPx > 0) SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaSplitPx.value = splitPx;
}

export function syncWaterlineUniforms(plateauY = 0) {
  SHARED_WATERLINE_UNIFORMS.uWaterlineParams.value.x = plateauY >= 7 ? 14.0 : 0.0;
}

export function syncAoUniforms(settings, aoDebug = null) {
  const mode = Number.parseInt(settings?.aoMode ?? 2, 10);
  const active = mode > 0 ? (Number.isFinite(settings?.aoIntensity) ? settings.aoIntensity : 1.0) : 0.0;
  SHARED_AO_UNIFORMS.uVertAoIntensity.value = SHARED_AO_UNIFORMS.uAoMapStrength.value = active;
  if (aoDebug !== null) SHARED_AO_UNIFORMS.uAoDebug.value = aoDebug ? 1.0 : 0.0;
}

export const DEFAULT_POM_SCALE = 0.042;

const RELIEF_FRAG_PARS = `#include <common>
uniform sampler2D uReliefHeightMap;uniform float uParallaxScale,uReliefScaleMult,uReliefDetail;uniform vec3 uReliefSunDir;varying vec2 vReliefUv;
#ifdef USE_RELIEF
varying float vReliefFade;varying vec3 vReliefSunView;
mat3 buildCotangentFrame(vec3 N,vec3 p,vec2 uv){vec3 dp1=dFdx(p),dp2=dFdy(p),dp2p=cross(dp2,N),dp1p=cross(N,dp1);vec2 du1=dFdx(uv),du2=dFdy(uv);vec3 T=dp2p*du1.x+dp1p*du2.x,B=dp2p*du1.y+dp1p*du2.y;float im=inversesqrt(max(dot(T,T),dot(B,B))+1e-6);return mat3(T*im,B*im,N);}
vec3 traceReliefUv(vec2 baseUv,mat3 TBN,vec3 V,float distFade){float effScale=uParallaxScale*uReliefScaleMult;if(distFade<=0.001||effScale<=0.0001)return vec3(baseUv,0.0);vec3 vn=normalize(V),vt=vec3(dot(TBN[0],vn),dot(TBN[1],vn),dot(TBN[2],vn));vec2 maxOff=-vt.xy/(abs(vt.z)+0.35)*(effScale*distFade);float nSteps=clamp(mix(16.0,8.0,abs(vt.z))*mix(0.5,1.0,distFade),6.0,16.0),ld=1.0/nSteps;vec2 dUv=maxOff*ld,cUv=baseUv-maxOff*0.5;float cL=0.0,cH=1.0-textureLod(uReliefHeightMap,cUv,0.0).r;for(int i=0;i<16;i++){if(cL>=cH)break;cUv+=dUv;cH=1.0-textureLod(uReliefHeightMap,cUv,0.0).r;cL+=ld;}vec2 loUv=cUv-dUv,hiUv=cUv;float loL=cL-ld,hiL=cL,midH=cH;for(int j=0;j<4;j++){vec2 mUv=0.5*(loUv+hiUv);float midL=0.5*(loL+hiL);midH=1.0-textureLod(uReliefHeightMap,mUv,0.0).r;if(midL>=midH){hiUv=mUv;hiL=midL;}else{loUv=mUv;loL=midL;}}return vec3(0.5*(loUv+hiUv),midH);}
float traceReliefShadow(vec2 rUv,float startDepth,mat3 TBN,vec3 Lview,float distFade){float effScale=uParallaxScale*uReliefScaleMult;if(distFade<=0.001||effScale<=0.0001||startDepth<=0.02)return 1.0;vec3 lt=vec3(dot(TBN[0],Lview),dot(TBN[1],Lview),dot(TBN[2],Lview));if(lt.z<=0.05)return 1.0;vec2 stepUv=(lt.xy/(lt.z+0.25))*(effScale*distFade)*(startDepth/6.0);float occ=0.0;for(int i=1;i<=6;i++){float fi=float(i)/6.0;float sH=1.0-textureLod(uReliefHeightMap,rUv+stepUv*float(i),0.0).r;float diff=startDepth*(1.0-fi)-sH;if(diff>0.01)occ=max(occ,diff*(1.4-fi*0.65)*4.2);}return mix(1.0,clamp(1.0-occ,0.20,1.0),distFade);}
#endif`;

const RELIEF_MAP_FRAG = `#ifdef USE_RELIEF
#ifdef FLAT_SHADED
vec3 reliefGeoN=normalize(cross(dFdx(vViewPosition),dFdy(vViewPosition)));
#else
vec3 reliefGeoN=normalize(vNormal);
#endif
vec2 reliefBaseUv=vReliefUv;
#ifdef USE_MAP
reliefBaseUv=vMapUv;
#endif
vec2 _rDdx=dFdx(reliefBaseUv),_rDdy=dFdy(reliefBaseUv);
float _rLod=log2(max(length(_rDdx),length(_rDdy))*256.0+1e-6);float _rFade=vReliefFade*(1.0-smoothstep(2.5,4.5,_rLod));
mat3 reliefTBN=buildCotangentFrame(reliefGeoN,-vViewPosition,reliefBaseUv);vec3 _rTrace=traceReliefUv(reliefBaseUv,reliefTBN,vViewPosition,_rFade);vec2 reliefUv=_rTrace.xy;float reliefSelfShadow=_rFade>=0.35?traceReliefShadow(reliefUv,_rTrace.z,reliefTBN,normalize(vReliefSunView),_rFade):1.0;
#ifdef USE_MAP
diffuseColor*=textureGrad(map,reliefUv,_rDdx,_rDdy);
#endif
#else
float reliefSelfShadow=1.0;
#include <map_fragment>
#endif`;

const RELIEF_ROUGH_FRAG = `#ifdef USE_RELIEF
float roughnessFactor=roughness;
#ifdef USE_ROUGHNESSMAP
roughnessFactor*=textureGrad(roughnessMap,reliefUv,_rDdx,_rDdy).g;
#endif
#else
#include <roughnessmap_fragment>
#endif`;

const RELIEF_NORM_FRAG = `#ifdef USE_RELIEF
#ifdef USE_NORMALMAP_TANGENTSPACE
vec3 mapN=textureGrad(normalMap,reliefUv,_rDdx,_rDdy).xyz*2.0-1.0;mapN.xy*=normalScale;
if(uReliefDetail>0.5){float _dFade=(1.0-smoothstep(14.0,44.0,length(vViewPosition)))*0.45;if(_dFade>0.01){vec3 _dN=textureGrad(normalMap,reliefUv*3.1+vec2(0.37,0.71),_rDdx*3.1,_rDdy*3.1).xyz*2.0-1.0;mapN.xy+=_dN.xy*normalScale*_dFade;}}
normal=normalize(tbn*mapN);
#elif defined(USE_NORMALMAP_OBJECTSPACE)
normal=textureGrad(normalMap,reliefUv,_rDdx,_rDdy).xyz*2.0-1.0;
#ifdef FLIP_SIDED
normal=-normal;
#endif
#ifdef DOUBLE_SIDED
normal=normal*faceDirection;
#endif
normal=normalize(normalMatrix*normal);
#endif
#else
#include <normal_fragment_maps>
#endif`;

export function applyReliefMapping(
  material,
  heightMap,
  sharedScaleUniform,
  { scaleMult = 1.0, detailNormal = false } = {}
) {
  const heightUniform = { value: heightMap };
  const scaleMultUniform = { value: scaleMult };
  const detailUniform = { value: detailNormal ? 1.0 : 0.0 };
  material.userData.reliefHeightUniform = heightUniform;
  material.userData.reliefScaleUniform = sharedScaleUniform;
  material.userData.reliefScaleMultUniform = scaleMultUniform;
  material.defines = material.defines || {};
  toggleDefine(material.defines, 'USE_RELIEF', sharedScaleUniform.value > 0.0001);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uReliefHeightMap = heightUniform;
    shader.uniforms.uParallaxScale = sharedScaleUniform;
    shader.uniforms.uReliefScaleMult = scaleMultUniform;
    shader.uniforms.uReliefDetail = detailUniform;
    shader.uniforms.uReliefSunDir = SHARED_RELIEF_UNIFORMS.uReliefSunDir;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\nuniform vec3 uReliefSunDir;varying vec2 vReliefUv;\n#ifdef USE_RELIEF\nvarying float vReliefFade;varying vec3 vReliefSunView;\n#endif`
      )
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvReliefUv = uv;')
      .replace(
        '#include <fog_vertex>',
        `#include <fog_vertex>\n#ifdef USE_RELIEF\nvReliefFade=1.0-smoothstep(55.0,145.0,length(vViewPosition));vReliefSunView=(viewMatrix*vec4(uReliefSunDir,0.0)).xyz;\n#endif`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', RELIEF_FRAG_PARS)
      .replace('#include <map_fragment>', RELIEF_MAP_FRAG)
      .replace('#include <roughnessmap_fragment>', RELIEF_ROUGH_FRAG)
      .replace('#include <normal_fragment_maps>', RELIEF_NORM_FRAG);
  };
  material.customProgramCacheKey = () =>
    sharedScaleUniform.value > 0.0001 ? 'relief-mapping-v1' : 'relief-mapping-off-v1';
  return material;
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

export function applyHorizonDissolve(material, fadeStart = 240, fadeEnd = 306) {
  const hasCustom = Object.prototype.hasOwnProperty.call(material, 'onBeforeCompile');
  const prev = hasCustom ? material.onBeforeCompile : null;
  const sLit = fadeStart.toFixed(1);
  const eLit = fadeEnd.toFixed(1);
  material.onBeforeCompile = (shader, renderer) => {
    if (prev) prev.call(material, shader, renderer);
    shader.uniforms.uHorizonDissolveDisable = SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vHorizonDist;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvHorizonDist = length(mvPosition.xyz);');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nuniform float uHorizonDissolveDisable;varying float vHorizonDist;float horizonIgn(vec2 p){return fract(52.9829189*fract(dot(p,vec2(0.06711056,0.00583715))));}`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>\nif(uHorizonDissolveDisable<0.5&&vHorizonDist>${sLit}){if(1.0-smoothstep(${sLit},${eLit},vHorizonDist)<=horizonIgn(gl_FragCoord.xy))discard;}`
      );
  };
  if (!hasCustom) material.customProgramCacheKey = () => `horizon-dissolve-${sLit}-${eLit}`;
  return material;
}

const NULL_TEX_KEYS =
  'rockMap rockNormalMap rockHeightMap rockOrmhMap armorMap armorNormalMap armorHeightMap armorOrmhMap armorRoughMap radomeMap radomeNormalMap radomeOrmhMap oceanNormalMap oceanFoamMap foliageMap foliageNormalMap foliageHeightMap foliageOrmhMap barkMap barkHeightMap barkOrmhMap boaScaleMap boaScaleNormalMap boaScaleHeightMap boaScaleOrmhMap'.split(
    ' '
  );
export const createNullTextures = () => Object.fromEntries(NULL_TEX_KEYS.map((k) => [k, null]));

// [key, surfaceKey, texSet, roughness, metalness, aoMapIntensity, emissiveKey, relief, wet, giV]
const PBR_SPECS = [
  ['reliefRockMat', 'rock', 'rock', 0.84, 0.04, 0.96, null, 1, 1, 0],
  ['reliefArmorMat', 'armor', 'armor', 0.62, 0.54, 0.92, null, 1, 1, 0],
  ['oilRigMat', 'oilRig', 'armorPainted', 0.52, 0.28, 0.65, null, 1, 1, 0],
  ['radarBastionMat', 'oilRig', 'armor', 0.52, 0.28, 0.65, null, 1, 1, 0],
  ['radomeMat', 'radome', 'radome', 0.44, 0.04, 0.72, null, 0, 1, 0],
  ['yellowModuleMat', 'yellowModule', 'armorNoRough', 0.56, 0.38, 0.88, null, 1, 1, 0],
  ['darkDeckMat', 'darkDeck', 'armor', 0.52, 0.55, 0.95, null, 1, 1, 0],
  ['canyonButteMat', 'canyonCliff', 'rock', 0.92, 0.04, 0.92, null, 1, 1, 0],
  ['canyonBoulderMat', 'canyonCliff', 'rock', 0.92, 0.04, 0.92, null, 1, 1, 0],
  ['canyonBridgeYellowMat', 'yellowModule', 'armorNoRough', 0.56, 0.38, 0.88, null, 1, 1, 0],
  ['goliathArmorMat', 'canyonBridge', 'armor', 0.46, 0.36, 0.82, null, 1, 1, 0],
  ['goliathDeckMat', 'darkDeck', 'armor', 0.52, 0.55, 0.95, null, 1, 1, 0],
  ['goliathYellowMat', 'yellowModule', 'armorNoRough', 0.56, 0.38, 0.88, null, 1, 1, 0],
  ['canyonCliffMat', 'canyonCliff', 'rock', 0.98, 0.04, 0.95, null, 1, 1, 0],
  ['canyonMesaMat', 'canyonMesa', 'rock', 0.98, 0.03, 0.95, null, 1, 1, 0],
  ['canyonRockMat', 'canyonCliff', 'rock', 0.92, 0.04, 0.92, null, 1, 1, 0],
  ['canyonBridgeMat', 'canyonBridge', 'armor', 0.46, 0.36, 0.82, null, 1, 1, 0],
  ['canyonBridgeStoneMat', 'oilRig', 'armorPainted', 0.56, 0.24, 0.72, null, 1, 1, 0],
  ['jungleCanopyDeepMat', 'jungleCanopyDeep', 'foliage', 0.92, 0.04, 0.92, 'jungleCanopyDeepEmissive', 1, 0, 1],
  ['jungleCanopyMidMat', 'jungleCanopyMid', 'foliage', 0.86, 0.04, 0.92, 'jungleCanopyMidEmissive', 1, 0, 1],
  ['jungleCanopySunMat', 'jungleCanopySun', 'foliage', 0.8, 0.04, 0.92, 'jungleCanopySunEmissive', 1, 0, 1],
  ['jungleTrunkMat', 'jungleTrunk', 'bark', 0.96, 0.03, 0.92, null, 1, 1, 1],
  ['jungleSnagMat', 'jungleSnag', 'bark', 0.92, 0.02, 0.9, null, 1, 1, 1],
  ['jungleMossRockMat', 'jungleMossRock', 'rock', 0.96, 0.04, 0.94, 'jungleMossRockEmissive', 1, 1, 1],
  ['tropicalFlowerMat', 'tropicalFlower', null, 0.55, 0.05, 0, 'tropicalFlowerEmissive', 0, 0, 1],
  ['jungleEarthMat', 'jungleEarth', 'foliageNoRough', 0.94, 0.02, 0.85, 'jungleEarthEmissive', 0, 1, 1],
  ['jungleGrassMat', 'jungleGrass', 'foliageNoRough', 0.88, 0.02, 0.82, 'jungleGrassEmissive', 0, 0, 1],
  ['woodPlankMat', 'woodPlank', 'barkNoRough', 0.86, 0.03, 0.88, 'woodPlankEmissive', 0, 1, 1],
  ['thatchRoofMat', 'thatchRoof', 'barkNoRough', 0.92, 0.01, 0.9, 'thatchRoofEmissive', 0, 0, 1],
  ['cabinDarkMat', 'cabinDark', null, 0.95, 0.0, 0, null, 0, 0, 1],
  ['boaArmorMat', 'boaArmor', 'boa', 0.56, 0.58, 0.92, null, 1, 1, 0],
  ['boaSaddleMat', 'boaSaddle', 'boa', 0.48, 0.7, 0.9, null, 1, 1, 0],
  ['boaBellyMat', 'boaBelly', 'armor', 0.4, 0.66, 0.94, null, 1, 1, 0],
  ['isletEarthMat', 'jungleEarth', 'foliageNoRough', 0.94, 0.02, 0.85, 'jungleEarthEmissive', 0, 1, 1],
  ['isletGrassMat', 'jungleGrass', 'foliageNoRough', 0.88, 0.02, 0.82, 'jungleGrassEmissive', 0, 0, 1],
  ['isletTrunkMat', 'jungleTrunk', 'bark', 0.96, 0.03, 0.92, null, 1, 1, 1],
  ['isletCanopyDeepMat', 'jungleCanopyDeep', 'foliage', 0.92, 0.04, 0.92, 'jungleCanopyDeepEmissive', 1, 0, 1],
  ['isletCanopyMidMat', 'jungleCanopyMid', 'foliage', 0.86, 0.04, 0.92, 'jungleCanopyMidEmissive', 1, 0, 1],
  ['isletCanopySunMat', 'jungleCanopySun', 'foliage', 0.8, 0.04, 0.92, 'jungleCanopySunEmissive', 1, 0, 1],
  ['carbetEarthMat', 'jungleEarth', 'foliageNoRough', 0.94, 0.02, 0.85, 'jungleEarthEmissive', 0, 1, 1],
  ['carbetGrassMat', 'jungleGrass', 'foliageNoRough', 0.88, 0.02, 0.82, 'jungleGrassEmissive', 0, 0, 1],
  ['carbetTrunkMat', 'jungleTrunk', 'bark', 0.96, 0.03, 0.92, null, 1, 1, 1],
  ['raftTrunkMat', 'jungleTrunk', 'bark', 0.96, 0.03, 0.92, null, 1, 1, 1],
  ['raftPlankMat', 'woodPlank', 'barkNoRough', 0.86, 0.03, 0.88, 'woodPlankEmissive', 0, 1, 1],
  ['raftThatchMat', 'thatchRoof', 'barkNoRough', 0.92, 0.01, 0.9, 'thatchRoofEmissive', 0, 0, 1],
  ['raftDarkMat', 'cabinDark', null, 0.95, 0.0, 0, null, 0, 0, 1],
  ['archCanopyDeepMat', 'jungleCanopyDeep', 'foliage', 0.92, 0.04, 0.92, 'jungleCanopyDeepEmissive', 1, 0, 1],
  ['archCanopyMidMat', 'jungleCanopyMid', 'foliage', 0.86, 0.04, 0.92, 'jungleCanopyMidEmissive', 1, 0, 1],
  ['archCanopySunMat', 'jungleCanopySun', 'foliage', 0.8, 0.04, 0.92, 'jungleCanopySunEmissive', 1, 0, 1],
  ['waterfallRockMat', 'jungleMossRock', 'rock', 0.96, 0.04, 0.94, 'jungleMossRockEmissive', 1, 1, 1],
  ['waterfallCanopyDeepMat', 'jungleCanopyDeep', 'foliage', 0.92, 0.04, 0.92, 'jungleCanopyDeepEmissive', 1, 0, 1],
  ['waterfallCanopyMidMat', 'jungleCanopyMid', 'foliage', 0.86, 0.04, 0.92, 'jungleCanopyMidEmissive', 1, 0, 1],
  ['waterfallCanopySunMat', 'jungleCanopySun', 'foliage', 0.8, 0.04, 0.92, 'jungleCanopySunEmissive', 1, 0, 1],
];

const mkTexSet = (map, normalMap, aoMap, roughnessMap, h) => ({ map, normalMap, aoMap, roughnessMap, h });

function createJungleMistMat() {
  const mat = new THREE.MeshBasicMaterial({
    color: SURFACE_HEX.jungleMist,
    transparent: true,
    opacity: 0.44,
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

const MATTE_ORGANIC_EXTRA = { envMapIntensity: 0.62 };
const BARK_EXTRA = { normalScale: [1.5, 1.5], pomScaleMult: 1.5, envMapIntensity: 0.62 };
const MOSS_ROCK_EXTRA = {
  normalScale: [1.45, 1.45],
  pomScaleMult: 1.5,
  detailNormal: true,
  envMapIntensity: 0.62,
};
const CANYON_ROCK_EXTRA = {
  vertexColors: true,
  normalScale: [1.35, 1.35],
  pomScaleMult: 1.4,
  detailNormal: true,
  envMapIntensity: 0.65,
};
const PBR_EXTRAS = {
  reliefRockMat: { vertexColors: true, normalScale: [1.45, 1.45], pomScaleMult: 1.5, detailNormal: true },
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
  woodPlankMat: MATTE_ORGANIC_EXTRA,
  thatchRoofMat: MATTE_ORGANIC_EXTRA,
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
  raftPlankMat: MATTE_ORGANIC_EXTRA,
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
  bindGroup(
    [
      'jungleCanopyDeepMat',
      'jungleCanopyMidMat',
      'jungleCanopySunMat',
      'isletCanopyDeepMat',
      'isletCanopyMidMat',
      'isletCanopySunMat',
      'archCanopyDeepMat',
      'archCanopyMidMat',
      'archCanopySunMat',
      'waterfallCanopyDeepMat',
      'waterfallCanopyMidMat',
      'waterfallCanopySunMat',
    ],
    t.foliageMap,
    t.foliageNormalMap,
    fO,
    fO,
    t.foliageHeightMap
  );
  bindGroup(
    ['jungleEarthMat', 'jungleGrassMat', 'isletEarthMat', 'isletGrassMat', 'carbetEarthMat', 'carbetGrassMat'],
    t.foliageMap,
    t.foliageNormalMap,
    fO
  );
  bindGroup(
    ['jungleTrunkMat', 'jungleSnagMat', 'isletTrunkMat', 'carbetTrunkMat', 'raftTrunkMat'],
    t.barkMap,
    null,
    bO,
    bO,
    t.barkHeightMap
  );
  bindGroup(['woodPlankMat', 'thatchRoofMat', 'raftPlankMat', 'raftThatchMat'], t.barkMap, null, bO);
  bindGroup(['boaArmorMat', 'boaSaddleMat'], t.boaScaleMap, t.boaScaleNormalMap, boaO, boaO, t.boaScaleHeightMap);
  return true;
}
