// @ts-check
import { SUN_DIR } from '../core/math.js';

export const DEFAULT_POM_SCALE = 0.042;

export const SHARED_RELIEF_UNIFORMS = {
  uReliefSunDir: { value: SUN_DIR.clone() },
};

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
