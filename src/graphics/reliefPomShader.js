// @ts-check
import { SUN_DIR, clamp } from '../core/math.js';

/** Default parallax occlusion mapping (POM) UV displacement depth scale in UV units. */
export const DEFAULT_POM_SCALE = 0.042;

/**
 * Single Source of Truth (SSOT) relief/POM fade & LOD parameters shared between GLSL shader injection
 * and pure JS parity evaluators (`evalRelief*`). Distance fields are in m; `lodRefSize` is in px.
 */
export const RELIEF_POM_SPEC = Object.freeze({
  distFadeStartM: 185.0,
  distFadeEndM: 255.0,
  lodFadeStart: 6.0,
  lodFadeEnd: 8.0,
  lodRefSize: 512.0,
  shadowFadeStart: 0.05,
  shadowFadeEnd: 0.65,
  detailFadeStartM: 140.0,
  detailFadeEndM: 220.0,
  detailStrength: 0.3,
  detailCutoff: 0.002,
});

const S = RELIEF_POM_SPEC;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Pure JS mirror of `_rLod = log2(min(length(_rDdx), length(_rDdy)) * 512.0 + 1e-6)`.
 * @param {number} ddxLen - Screen-space `dFdx(uv)` length.
 * @param {number} ddyLen - Screen-space `dFdy(uv)` length.
 * @returns {number}
 */
export function evalReliefLod(ddxLen, ddyLen) {
  const ddx = Number.isFinite(ddxLen) ? Math.max(0, ddxLen) : 0;
  const ddy = Number.isFinite(ddyLen) ? Math.max(0, ddyLen) : 0;
  return Math.log2(Math.min(ddx, ddy) * S.lodRefSize + 1e-6);
}

/**
 * Pure JS mirror of `_rFade = vReliefFade * (1.0 - smoothstep(6.0, 8.0, _rLod))` from `(distM, rLod)`.
 * @param {number} distM - Camera distance in m.
 * @param {number} rLod - Mip LOD value from `evalReliefLod`.
 * @returns {number} Fade weight in `[0, 1]`.
 */
export function evalReliefFadeFromLod(distM, rLod) {
  const d = Number.isFinite(distM) ? Math.max(0, distM) : 0;
  const l = Number.isFinite(rLod) ? rLod : 0;
  return (1 - smoothstep(S.distFadeStartM, S.distFadeEndM, d)) * (1 - smoothstep(S.lodFadeStart, S.lodFadeEnd, l));
}

/**
 * Pure JS mirror of `_rFade` from view distance `distM` and screen-space UV gradient lengths `(ddxLen, ddyLen)`.
 * @param {number} distM - Camera distance in m.
 * @param {number} ddxLen - Screen-space `dFdx(uv)` length.
 * @param {number} ddyLen - Screen-space `dFdy(uv)` length.
 * @returns {number} Fade weight in `[0, 1]`.
 */
export function evalReliefFade(distM, ddxLen, ddyLen) {
  return evalReliefFadeFromLod(distM, evalReliefLod(ddxLen, ddyLen));
}

/**
 * Pure JS mirror of `_sFade = smoothstep(0.05, 0.65, _rFade)` (exact `0` at/below `0.05` -> zero shadow pop).
 * @param {number} rFade - Relief fade weight in `[0, 1]`.
 * @returns {number} Self-shadow blend weight in `[0, 1]`.
 */
export function evalReliefShadowWeight(rFade) {
  const f = Number.isFinite(rFade) ? rFade : 0;
  return f > S.shadowFadeStart ? smoothstep(S.shadowFadeStart, S.shadowFadeEnd, f) : 0;
}

/**
 * Pure JS mirror of `_dFade = (1.0 - smoothstep(140.0, 220.0, distM)) * 0.30` with cutoff `0.002`.
 * @param {number} distM - Camera distance in m.
 * @returns {number} Micro-detail normal blend weight in `[0, 0.30]`.
 */
export function evalReliefDetailFade(distM) {
  const d = Number.isFinite(distM) ? Math.max(0, distM) : 0;
  const f = (1 - smoothstep(S.detailFadeStartM, S.detailFadeEndM, d)) * S.detailStrength;
  return f > S.detailCutoff ? f : 0;
}

/**
 * Shared uniform block supplying the world-space directional sun vector (`uReliefSunDir`) for POM self-shadowing.
 */
export const SHARED_RELIEF_UNIFORMS = {
  uReliefSunDir: { value: /* @__PURE__ */ SUN_DIR.clone() },
};

const RELIEF_FRAG_PARS = `#include <common>
uniform sampler2D uReliefHeightMap;uniform float uParallaxScale,uReliefScaleMult,uReliefDetail;uniform vec3 uReliefSunDir;varying vec2 vReliefUv;
#ifdef USE_RELIEF
varying float vReliefFade;varying vec3 vReliefSunView;
mat3 buildCotangentFrame(vec3 N,vec3 p,vec2 uv){vec3 dp1=dFdx(p),dp2=dFdy(p),dp2p=cross(dp2,N),dp1p=cross(N,dp1);vec2 du1=dFdx(uv),du2=dFdy(uv);vec3 T=dp2p*du1.x+dp1p*du2.x,B=dp2p*du1.y+dp1p*du2.y;float im=inversesqrt(max(dot(T,T),dot(B,B))+1e-6);return mat3(T*im,B*im,N);}
vec3 traceReliefUv(vec2 baseUv,mat3 TBN,vec3 V,float distFade,float hLod){float effScale=uParallaxScale*uReliefScaleMult;if(distFade<=0.001||effScale<=0.0001)return vec3(baseUv,0.0);vec3 vn=normalize(V),vt=vec3(dot(TBN[0],vn),dot(TBN[1],vn),dot(TBN[2],vn));vec2 maxOff=-vt.xy/(abs(vt.z)+0.35)*(effScale*distFade);float nSteps=clamp(mix(16.0,8.0,abs(vt.z))*mix(0.5,1.0,distFade),6.0,16.0),ld=1.0/nSteps;vec2 dUv=maxOff*ld,cUv=baseUv-maxOff*0.5;float cL=0.0,cH=1.0-textureLod(uReliefHeightMap,cUv,hLod).r;for(int i=0;i<16;i++){if(cL>=cH)break;cUv+=dUv;cH=1.0-textureLod(uReliefHeightMap,cUv,hLod).r;cL+=ld;}vec2 loUv=cUv-dUv,hiUv=cUv;float loL=cL-ld,hiL=cL,midH=cH;for(int j=0;j<4;j++){vec2 mUv=0.5*(loUv+hiUv);float midL=0.5*(loL+hiL);midH=1.0-textureLod(uReliefHeightMap,mUv,hLod).r;if(midL>=midH){hiUv=mUv;hiL=midL;}else{loUv=mUv;loL=midL;}}return vec3(0.5*(loUv+hiUv),midH);}
float traceReliefShadow(vec2 rUv,float startDepth,mat3 TBN,vec3 Lview,float wShadow,float hLod){float effScale=uParallaxScale*uReliefScaleMult;if(wShadow<=0.001||effScale<=0.0001||startDepth<=0.02)return 1.0;vec3 lt=vec3(dot(TBN[0],Lview),dot(TBN[1],Lview),dot(TBN[2],Lview));if(lt.z<=0.05)return 1.0;vec2 stepUv=(lt.xy/(lt.z+0.25))*(effScale*wShadow)*(startDepth/6.0);float occ=0.0;for(int i=1;i<=6;i++){float fi=float(i)/6.0;float sH=1.0-textureLod(uReliefHeightMap,rUv+stepUv*float(i),hLod).r;float diff=startDepth*(1.0-fi)-sH;if(diff>0.01)occ=max(occ,diff*(1.4-fi*0.65)*4.2);}return mix(1.0,clamp(1.0-occ,0.20,1.0),wShadow);}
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
float _rLod=log2(min(length(_rDdx),length(_rDdy))*${S.lodRefSize.toFixed(1)}+1e-6);float _rFade=vReliefFade*(1.0-smoothstep(${S.lodFadeStart.toFixed(1)},${S.lodFadeEnd.toFixed(1)},_rLod));float _hLod=clamp(_rLod*0.5,0.0,2.0);
mat3 reliefTBN=buildCotangentFrame(reliefGeoN,-vViewPosition,reliefBaseUv);vec3 _rTrace=traceReliefUv(reliefBaseUv,reliefTBN,vViewPosition,_rFade,_hLod);vec2 reliefUv=_rTrace.xy;float _sFade=smoothstep(${S.shadowFadeStart.toFixed(2)},${S.shadowFadeEnd.toFixed(2)},_rFade);float reliefSelfShadow=_rFade>${S.shadowFadeStart.toFixed(2)}?traceReliefShadow(reliefUv,_rTrace.z,reliefTBN,normalize(vReliefSunView),_sFade,_hLod):1.0;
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
if(uReliefDetail>0.5){float _dFade=(1.0-smoothstep(${S.detailFadeStartM.toFixed(1)},${S.detailFadeEndM.toFixed(1)},length(vViewPosition)))*${S.detailStrength.toFixed(2)};if(_dFade>${S.detailCutoff.toFixed(3)}){vec3 _dN=textureGrad(normalMap,reliefUv*3.1+vec2(0.37,0.71),_rDdx*3.1,_rDdy*3.1).xyz*2.0-1.0;mapN.xy+=_dN.xy*normalScale*_dFade;}}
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
#ifdef USE_NORMALMAP_TANGENTSPACE
vec3 mapN=texture2D(normalMap,vNormalMapUv).xyz*2.0-1.0;mapN.xy*=normalScale;
if(uReliefDetail>0.5){float _dFade=(1.0-smoothstep(${S.detailFadeStartM.toFixed(1)},${S.detailFadeEndM.toFixed(1)},length(vViewPosition)))*${S.detailStrength.toFixed(2)};if(_dFade>${S.detailCutoff.toFixed(3)}){vec3 _dN=texture2D(normalMap,vNormalMapUv*3.1+vec2(0.37,0.71)).xyz*2.0-1.0;mapN.xy+=_dN.xy*normalScale*_dFade;}}
normal=normalize(tbn*mapN);
#else
#include <normal_fragment_maps>
#endif
#endif`;

/**
 * Injects parallax occlusion mapping (POM) + self-shadowing into a `MeshStandardMaterial` via `onBeforeCompile`.
 * Sets `USE_RELIEF` define when `sharedScaleUniform.value > 0.0001` and registers `customProgramCacheKey`.
 * Note: mutates `material.onBeforeCompile` directly; wrap before `applyAmbientOcclusion`/`applyHorizonDissolve`.
 * @template {import('three').MeshStandardMaterial} T
 * @param {T} material - Target PBR material.
 * @param {import('three').Texture | null} heightMap - R8/grayscale height map sampled in `traceReliefUv`.
 * @param {{ value: number }} sharedScaleUniform - Global POM scale uniform (`0` disables `USE_RELIEF`).
 * @param {{ scaleMult?: number, detailNormal?: boolean }} [opts]
 * @returns {T} The mutated `material`.
 */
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
  if (sharedScaleUniform.value > 0.0001) material.defines.USE_RELIEF = 1;
  else delete material.defines.USE_RELIEF;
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
        `#include <fog_vertex>\n#ifdef USE_RELIEF\nvReliefFade=1.0-smoothstep(${S.distFadeStartM.toFixed(1)},${S.distFadeEndM.toFixed(1)},length(vViewPosition));vReliefSunView=(viewMatrix*vec4(uReliefSunDir,0.0)).xyz;\n#endif`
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
