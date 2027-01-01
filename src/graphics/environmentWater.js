// @ts-check
import * as THREE from 'three';
import { SUN_DIR } from '../core/math.js';
import { resolveOceanGridTier } from '../core/gpuBudgets.js';
import { OCEAN_CLOUD_SHADOW_SPEC } from '../core/cloudBudgets.js';
import { AMAZON_RIVER_SPEC } from '../core/waterSurface.js';
import { SHARED_WATER_UNIFORMS, syncWaterSwellSettings } from './waterUniforms.js';
import { bindBiomeWaterUniforms } from './biomeUniformSync.js';
import { WATER_SWELL_GLSL } from './waterShaders.js';
import { SHARED_SPECULAR_AA_UNIFORMS } from './aoLightingShader.js';
import { STATIC_SHADOW_FRAG_PARS, bindStaticShadowUniforms } from './staticShadowShader.js';
import {
  WATER_REFL_VERT_PARS,
  WATER_REFL_FRAG_PARS,
  WATER_SPECULAR_OCCLUSION_SPEC,
  bindWaterReflectionUniforms,
} from './waterReflections.js';
import { WATER_RIPPLE_FRAG_PARS, bindWaterRippleUniforms } from './waterPenetration.js';
import { EXPLO_LIGHT_FRAG_PARS, bindExploLightUniforms } from './pyroVfx.js';
import { OCEAN_CLOUD_SHADOW_FRAG_PARS, bindOceanCloudShadowUniforms } from './cloudSky.js';
import { SHARED_RIVER_MIST_UNIFORMS } from './surfaceFxShader.js';

/**
 * Builds the non-uniformly subdivided ocean/river surface mesh (concentrated near the center corridor `±460 m`).
 * Local coordinates lie on XY with `+Z` normal, expecting a `-90°` X rotation (`renderOrder = 10`).
 * @param {import('../core/types.js').QualityPreset | string} [preset='HIGH'] - Quality preset controlling grid density.
 * @param {import('../core/types.js').GpuProfile | null} [gpuProfile=null] - Optional GPU profile tier override.
 * @returns {THREE.BufferGeometry} Indexed surface geometry tagged with `userData.swellTier`.
 */
export function buildOceanSurfaceGeometry(preset = 'HIGH', gpuProfile = null) {
  const { key: tierKey, segX, segZ } = resolveOceanGridTier(preset, gpuProfile);
  const cols = segX + 1;
  const rows = segZ + 1;
  const nVert = cols * rows;
  const pos = new Float32Array(nVert * 3);
  const norm = new Float32Array(nVert * 3);
  const uvs = new Float32Array(nVert * 2);
  const xs = new Float32Array(cols);
  for (let ix = 0; ix < cols; ix++) {
    const u = (ix / segX) * 2 - 1;
    const au = Math.abs(u);
    xs[ix] = 460 * Math.sign(u) * (0.14 * au + 0.86 * Math.pow(au, 2.6));
  }
  const ys = new Float32Array(rows);
  for (let iz = 0; iz < rows; iz++) {
    const v = (iz / segZ) * 2 - 1;
    const av = Math.abs(v);
    ys[iz] = -20 + (v < 0 ? 440 : 480) * Math.sign(v) * (0.16 * av + 0.84 * Math.pow(av, 2.5));
  }
  for (let iz = 0, vi = 0; iz < rows; iz++) {
    const py = ys[iz];
    const vUv = (py + 460) / 920;
    for (let ix = 0; ix < cols; ix++, vi++) {
      pos[vi * 3] = xs[ix];
      pos[vi * 3 + 1] = py;
      norm[vi * 3 + 2] = 1;
      uvs[vi * 2] = (xs[ix] + 460) / 920;
      uvs[vi * 2 + 1] = vUv;
    }
  }
  const indices = nVert > 65535 ? new Uint32Array(segX * segZ * 6) : new Uint16Array(segX * segZ * 6);
  for (let iz = 0, ii = 0; iz < segZ; iz++) {
    const rA = iz * cols;
    const rB = rA + cols;
    for (let ix = 0; ix < segX; ix++) {
      const a = rA + ix;
      const c = rB + ix;
      indices[ii++] = a;
      indices[ii++] = a + 1;
      indices[ii++] = c;
      indices[ii++] = a + 1;
      indices[ii++] = c + 1;
      indices[ii++] = c;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  geo.userData.swellTier = tierKey;
  return geo;
}

/**
 * Rebuilds and swaps `oceanMesh.geometry` if the resolved ocean grid tier changed for `preset`/`gpuProfile`.
 * Disposes the previous `BufferGeometry` on swap.
 * @param {THREE.Mesh | null | undefined} oceanMesh - Active ocean surface mesh.
 * @param {import('../core/types.js').QualityPreset | string} [preset='HIGH'] - Quality preset.
 * @param {import('../core/types.js').GpuProfile | null} [gpuProfile=null] - Optional GPU profile.
 * @returns {boolean} True if geometry was regenerated.
 */
export function syncOceanMeshDetail(oceanMesh, preset = 'HIGH', gpuProfile = null) {
  if (!oceanMesh?.geometry) return false;
  if (oceanMesh.geometry.userData?.lockedByStage) return false;
  if (oceanMesh.geometry.userData?.swellTier === resolveOceanGridTier(preset, gpuProfile).key) return false;
  const prevGeo = oceanMesh.geometry;
  oceanMesh.geometry = buildOceanSurfaceGeometry(preset, gpuProfile);
  prevGeo.dispose?.();
  return true;
}

const OCEAN_VERT_COMMON = `#include <common>
uniform float uScrollZ,uSwellTime,uSwellHeight,uBiomeMix,uJungleMix;varying vec3 vOceanWorldPos;varying vec2 vOceanSwellSlope,vOceanSwellMeta;
${WATER_REFL_VERT_PARS}
${WATER_SWELL_GLSL}`;

const OCEAN_VERT_BEGIN = `#include <begin_vertex>
vec3 _oceanBaseWp=(modelMatrix*vec4(transformed,1.0)).xyz;WaterSwellSample _oceanSwell=evalWaterSwell(_oceanBaseWp.x,_oceanBaseWp.z,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight);transformed+=vec3(_oceanSwell.offset.x,-_oceanSwell.offset.z,_oceanSwell.offset.y);vOceanSwellSlope=_oceanSwell.slope;vOceanSwellMeta=vec2(_oceanSwell.offset.y,_oceanSwell.crest);`;

const OCEAN_VERT_WORLD = `#include <worldpos_vertex>
vOceanWorldPos=(modelMatrix*vec4(transformed,1.0)).xyz;vOceanReflClip=uWaterReflMatrix*vec4(_oceanBaseWp.x,_oceanBaseWp.y+_oceanSwell.offset.y*0.25,_oceanBaseWp.z,1.0);`;

const OCEAN_FRAG_COMMON = `#include <common>
uniform float uTime,uScrollZ,uSwellTime,uSwellHeight,uSwellFoam,uWaterShadowStrength,uWaterQuality,uBiomeMix,uJungleMix,uSpecularAA,uSpecularAaDebug,uSpecularAaSplitPx;uniform vec3 uSunDir;uniform vec4 uRiverMistParams,uRiverMistFade;uniform vec3 uRiverMistColor;uniform sampler2D uWaveNorm,uFoamTex;uniform vec3 uWaterRiverTint,uWaterSwellCrestTint,uWaterSparkleTint,uWaterReflTint,uWaterPlumeTint,uWaterFoamDark,uWaterFoamLit,uWaterLaceTint,uLandDeep,uLandMid,uLandBank,uLandSoil;uniform float uWaterRiverMix,uWaterNormalAmp,uWaterSwellActive,uWaterSwellSlopeMul,uWaterFoamThresh,uWaterPlumeMix,uWaterRoughness,uWaterCoherence,uLandWaterMode;uniform sampler2D uLandWaterLut;uniform vec4 uLandWaterLutBounds;varying vec3 vOceanWorldPos;varying vec2 vOceanSwellSlope,vOceanSwellMeta;vec3 wnCachedOcean;float oceanSolidShadowCached,oceanStaticShadowCached,oceanSunSpecVisCached,oceanCloudCovCached,oceanCloudShadowCached;
${STATIC_SHADOW_FRAG_PARS}
${WATER_REFL_FRAG_PARS}
WaterPlanarSample planarReflCached;
${WATER_RIPPLE_FRAG_PARS}
${EXPLO_LIGHT_FRAG_PARS}
${OCEAN_CLOUD_SHADOW_FRAG_PARS}
vec3 getOceanWorldNormal(){float zW=vOceanWorldPos.z-uScrollZ;vec3 nA=texture2D(uWaveNorm,vec2(vOceanWorldPos.x*0.042+uSwellTime*0.035,zW*0.042-uSwellTime*0.055)).xyz*2.0-1.0,nB=texture2D(uWaveNorm,vec2(vOceanWorldPos.x*-0.068-uSwellTime*0.028,zW*0.068+uSwellTime*0.042)).xyz*2.0-1.0;float wA=uWaterNormalAmp;vec2 rp=evalWaterRipplesSlope(vOceanWorldPos.x,zW),ms=-vOceanSwellSlope*uWaterSwellSlopeMul;return normalize(vec3((nA.x+nB.x)*wA+ms.x+rp.x,1.0,(nA.y+nB.y)*wA+ms.y+rp.y));}`;

const OCEAN_FRAG_LIGHTS = `#include <lights_physical_fragment>
if((uSpecularAaDebug>1.5)?(gl_FragCoord.x<uSpecularAaSplitPx):(uSpecularAA>0.5||uSpecularAaDebug>0.5)){vec3 _dx=dFdx(normal),_dy=dFdy(normal);material.roughness=clamp(sqrt(material.roughness*material.roughness+min(max(dot(_dx,_dx),dot(_dy,_dy))*0.35,0.18)),0.0525,1.0);}`;

const OCEAN_FRAG_AO = `float _oFD=length(cameraPosition-vOceanWorldPos),_wSh=clamp(uWaterShadowStrength,0.0,1.0),_oSR=evalWaterSoftShadowFactor(vOceanWorldPos,_oFD),_oSS=evalDirectSunVisibility(_oSR),_eCS=uCloudShadowStrength*_wSh;oceanSolidShadowCached=mix(1.0,_oSR,_wSh);oceanCloudCovCached=evalOceanCloudShadowCoverage(vOceanWorldPos,uScrollZ,uTime,uSunDir,uBiomeMix,uJungleMix);oceanCloudShadowCached=(_eCS<=0.001||(uCloudDebug>2.5&&gl_FragCoord.x<uCloudDebugSplitPx))?1.0:(1.0-oceanCloudCovCached*_eCS);oceanStaticShadowCached=oceanSolidShadowCached*oceanCloudShadowCached;planarReflCached=evalWaterPlanarReflection(wnCachedOcean,max(cameraPosition.y-uWaterReflMeta.x,0.0),uBiomeMix,uJungleMix);float _oPS=evalWaterPlanarSunOcclusion(planarReflCached);oceanSunSpecVisCached=_oSS*oceanCloudShadowCached*_oPS;reflectedLight.directDiffuse*=oceanStaticShadowCached;reflectedLight.directSpecular*=oceanSunSpecVisCached;reflectedLight.indirectSpecular*=mix(${WATER_SPECULAR_OCCLUSION_SPEC.shadowIndirectFloor.toFixed(2)},1.0,_oSS*_oPS);
#include <aomap_fragment>`;

const OCEAN_FRAG_DITHER = `vec3 wnG=wnCachedOcean,Vg=normalize(cameraPosition-vOceanWorldPos),Lg=normalize(uSunDir),Hg=normalize(Lg+Vg);float NdotHg=max(dot(wnG,Hg),0.0),_oSV=0.0;if((uSpecularAaDebug>1.5)?(gl_FragCoord.x<uSpecularAaSplitPx):(uSpecularAA>0.5||uSpecularAaDebug>0.5)){vec3 _dx=dFdx(wnG),_dy=dFdy(wnG);_oSV=min(max(dot(_dx,_dx),dot(_dy,_dy))*0.35,0.16);}
float a2=0.055*0.055+_oSV,dn=NdotHg*NdotHg*(a2-1.0)+1.0,ggx=a2/(3.1415926*dn*dn+1e-5),sparkle=clamp(ggx*0.028,0.0,0.92)*oceanSunSpecVisCached,ndotv=max(dot(wnG,Vg),0.0),fres=pow(1.0-ndotv,4.0),physF=evalWaterFresnel(ndotv,uWaterRoughness),sH=vOceanSwellMeta.x,sAct=uWaterSwellActive*clamp(uSwellHeight,0.0,1.0);
WaterPlanarSample pR=planarReflCached;vec3 wSss=evalWaterWaveSss(wnG,Vg,Lg,uBiomeMix,uJungleMix,oceanStaticShadowCached)*(1.0+smoothstep(0.05,0.42,sH)*0.82*sAct),rT=uWaterRiverTint*mix(${OCEAN_CLOUD_SHADOW_SPEC.solidRiverFloor.toFixed(2)},1.0,oceanSolidShadowCached),oSB=gl_FragColor.rgb*mix(${OCEAN_CLOUD_SHADOW_SPEC.solidShadowBaseFloor.toFixed(2)},1.0,oceanSolidShadowCached),bW=mix(oSB,rT*0.72+oSB*0.35,uWaterRiverMix);
if(sAct>0.001){float fL=clamp(dot(normalize(vec3(-vOceanSwellSlope.x*1.55,1.0,-vOceanSwellSlope.y*1.55)),Lg)*0.55+0.55,0.76,1.18),tR=mix(0.79,1.14,smoothstep(-0.44,0.44,sH))*mix(1.0,fL,0.50);bW=bW*mix(1.0,tR<1.0?mix(1.0,tR,_wSh):tR,sAct)+uWaterSwellCrestTint*smoothstep(0.09,0.46,sH)*sAct*oceanStaticShadowCached;}
if(pR.edge>0.001)bW=mix(bW,pR.rgb*uWaterReflTint*mix(${OCEAN_CLOUD_SHADOW_SPEC.planarReflFloor.toFixed(2)},1.0,oceanCloudShadowCached),evalWaterPlanarWeight(physF,uWaterCoherence,wnG,uWaterRiverMix,pR));
bW*=mix(${OCEAN_CLOUD_SHADOW_SPEC.baseTintFloor.toFixed(2)},1.0,oceanCloudShadowCached);
if(sAct>0.001&&uSwellFoam>0.004){const float TPI=6.2831853,DR=0.30;const vec2 W=vec2(0.24,0.9708),C=vec2(-0.9708,0.24),CS=vec2(11.0,10.5),LS=vec2(0.11,0.018),FS=vec2(0.44,0.52),MF=vec2(0.022,0.055);float wcD=1.0-smoothstep(75.0,185.0,_oFD);vec2 lWf=vec2(dot(vOceanWorldPos.xz,C),dot(vOceanWorldPos.xz,W)),dWX=dFdx(lWf),dWY=dFdy(lWf);if(wcD>0.004){vec2 wXZ=vec2(vOceanWorldPos.x,vOceanWorldPos.z-uScrollZ);float pA=dot(wXZ,W)-uSwellTime*DR,pC=dot(wXZ,C),mn=sin(mod(dot(lWf,MF),TPI)-mod(uScrollZ*dot(vec2(C.y,W.y),MF)+uSwellTime*(DR*MF.y),TPI))*0.24;vec2 lO=vec2(fract(uScrollZ*C.y*LS.x),fract(uScrollZ*W.y*LS.y+uSwellTime*DR*LS.y)),fO=vec2(fract(uScrollZ*C.y*FS.x),fract(uScrollZ*W.y*FS.y+uSwellTime*(DR*FS.y+0.012)));vec4 fL=textureGrad(uFoamTex,lWf*LS-lO+vec2(mn+dot(vOceanSwellSlope,C)*0.26,dot(vOceanSwellSlope,W)*0.07),dWX*LS,dWY*LS),fF=textureGrad(uFoamTex,lWf*FS-fO+wnG.xz*0.14,dWX*FS,dWY*FS);float fQ=mix(0.78,1.0,uWaterQuality)*uSwellFoam;vec2 cU=vec2(pC,pA)/CS,cf=fract(cU);vec4 p4=fract(mod(floor(cU),256.0).xyxy*vec4(0.1031,0.1030,0.0973,0.1099));p4+=dot(p4,p4.wzxy+33.33);vec4 h4=fract((p4.xxyz+p4.yzzw)*p4.zywx);float sOn=step(uWaterFoamThresh,h4.x),cyc=fract(uSwellTime/(9.0+h4.z*5.0)+h4.w),stA=sOn*smoothstep(0.0,0.055,cyc)*(1.0-smoothstep(0.14,0.30,cyc)),dT=clamp(1.0-smoothstep(0.14,0.68,cyc),0.0,1.0),stB=sOn*smoothstep(0.03,0.11,cyc)*dT*(0.65+0.35*dT),aS=1.0+smoothstep(0.10,0.65,cyc)*0.28,wR=(1.85+h4.z*1.15)*aS,aL=0.0,dR=0.0;vec2 dM=(cf-vec2(0.26+h4.x*0.48,0.26+h4.y*0.48))*CS;if((stA+stB)>0.004&&abs(dM.x)<(wR*1.35+1.1)&&dM.y<1.35&&dM.y>(-(1.85+h4.w*1.1)*aS-1.1)){stA*=mix(0.74,1.22,smoothstep(-0.20,0.30,sH));float cY=dM.y+sin(dM.x*0.75+h4.y*TPI)*0.34-dM.x*dM.x*0.045+(fF.b-0.5)*1.15+wnG.z*0.55,wX=dM.x+(fL.b-0.5)*1.10+wnG.x*0.45,lR=(cY>0.0?(0.28+h4.w*0.16):(1.10+h4.w*0.72))*aS,sD=length(vec2(wX/wR,cY/lR))+(0.52-fF.b)*0.85+(0.50-fL.b)*0.62+(0.50-fF.g)*0.42;vec2 eD=min(cf,1.0-cf);float eG=smoothstep(0.0,0.07,min(eD.x,eD.y)),lF=(1.0-smoothstep(0.18,0.78,sD+max(-cY,0.0)*0.58))*eG,rF=(1.0-smoothstep(0.24,0.96,sD))*eG,pF=(1.0-smoothstep(0.18,1.15,sD-0.10))*eG,pM=clamp((stA*0.80+stB*0.96)*pF*smoothstep(0.18,0.78,fF.b*0.65+fL.b*0.45)*wcD*sAct*fQ,0.0,0.74);bW=mix(bW,uWaterPlumeTint*mix(0.52,1.14,oceanStaticShadowCached)*(0.88+0.32*smoothstep(0.0,0.40,sH)),pM*uWaterPlumeMix);aL=stA*lF*mix(smoothstep(0.24,0.72,fF.g*0.74+fF.r*0.34),1.0,lF*0.34)*mix(0.95,0.80,uWaterRiverMix);float dTh=mix(0.24,0.52,smoothstep(0.12,0.64,cyc));dR=stB*rF*smoothstep(dTh,dTh+0.34,fF.g*0.54+fF.r*0.46+fL.r*0.22)*mix(0.74,0.68,uWaterRiverMix);}float wR2=smoothstep(0.50,0.84,fL.b*0.74+fL.g*0.30)*smoothstep(0.40,0.78,fL.r*0.62+fF.r*0.38)*mix(0.42,1.0,smoothstep(-0.20,0.32,sH))*mix(0.30,0.32,uWaterRiverMix),wcM=clamp((aL+dR+wR2)*wcD*sAct*fQ,0.0,0.90);if(wcM>0.004){float fS=clamp(dot(normalize(vec3(-vOceanSwellSlope.x*1.4+wnG.x*0.45,1.0,-vOceanSwellSlope.y*1.4+wnG.z*0.45)),Lg)*0.62+0.42+(fF.g-0.50)*0.28,0.24,1.12);vec3 fC=mix(uWaterFoamDark,uWaterFoamLit,smoothstep(0.32,0.96,fS*oceanStaticShadowCached)),lT=uWaterLaceTint*mix(0.55,1.0,oceanStaticShadowCached);bW=mix(bW,mix(lT,fC,clamp(aL*1.5+dR*0.65,0.0,1.0)),wcM);sparkle*=(1.0-wcM*0.78);fres*=(1.0-wcM*0.62);}}}
float jLM=0.0;
if(uLandWaterMode>1.5){float zW=vOceanWorldPos.z-uScrollZ;vec2 lUv=vec2(clamp((vOceanWorldPos.x-uLandWaterLutBounds.x)*uLandWaterLutBounds.y,0.0,1.0),fract((zW-uLandWaterLutBounds.z)*uLandWaterLutBounds.w));float wM=texture2D(uLandWaterLut,lUv).r,lM=1.0-wM,mR=4.0*wM*lM;jLM=lM;float cA=sin(vOceanWorldPos.x*0.18+sin(zW*0.11)*1.4)*cos(zW*0.15),cB=sin(vOceanWorldPos.x*0.48-zW*0.41)*0.5+0.5;vec3 lC=mix(mix(uLandDeep,uLandMid,clamp(0.45+0.32*cA+0.22*cB,0.0,1.0)),uLandBank,mR*0.65);lC=mix(lC,uLandSoil,mR*0.45);bW=mix(bW,lC*mix(${OCEAN_CLOUD_SHADOW_SPEC.solidJungleFloor.toFixed(2)},1.0,oceanSolidShadowCached)*mix(${OCEAN_CLOUD_SHADOW_SPEC.baseTintFloor.toFixed(2)},1.0,oceanCloudShadowCached),lM);sparkle*=(1.0-jLM);fres*=(1.0-jLM);}
else if(uJungleMix>0.001){float zW=vOceanWorldPos.z-uScrollZ,rC=sin(zW*${AMAZON_RIVER_SPEC.sinFreq})*${AMAZON_RIVER_SPEC.sinAmp.toFixed(1)}+cos(zW*${AMAZON_RIVER_SPEC.cosFreq})*${AMAZON_RIVER_SPEC.cosAmp.toFixed(1)},rHW=${AMAZON_RIVER_SPEC.baseHalfW.toFixed(1)}+${AMAZON_RIVER_SPEC.widthAmp.toFixed(1)}*sin(zW*${AMAZON_RIVER_SPEC.widthFreq}),bD=abs(vOceanWorldPos.x-rC),lM=smoothstep(rHW-1.1,rHW+2.2,bD),mR=exp(-pow((bD-rHW)/2.2,2.0));jLM=lM*uJungleMix;vec3 rD=normalize(reflect(-Vg,wnG));float ry=clamp(rD.y,0.0,1.0);vec3 rSky=mix(mix(vec3(0.42,0.76,0.98),vec3(0.11,0.50,0.92),smoothstep(0.0,0.28,ry)),vec3(0.04,0.28,0.76),smoothstep(0.22,0.82,ry))+vec3(0.26,0.28,0.30)*smoothstep(0.56,0.88,sin(rD.x*7.5+uTime*0.12)*cos(rD.z*5.0-uScrollZ*0.008)*0.5+0.5)*smoothstep(0.08,0.45,ry);float cE=clamp(0.07+(smoothstep(3.0,16.0,bD)+smoothstep(0.22,0.88,abs(rD.x))*0.65)*0.26+0.05*sin(zW*0.12+vOceanWorldPos.x*0.16)+0.025*cos(zW*0.29-vOceanWorldPos.x*0.21),0.03,0.48);vec3 rEnv=mix(rSky,mix(vec3(0.06,0.30,0.10),vec3(0.32,0.62,0.16),0.5+0.5*sin(zW*0.23+vOceanWorldPos.x*0.35+wnG.x*4.0)),(1.0-smoothstep(cE-0.025,cE+0.025,ry))*0.94);if(pR.edge>0.001)rEnv=mix(rEnv,pR.rgb*vec3(0.86,0.92,0.84),pR.edge*0.88*uWaterReflParams.x);vec3 rCol=mix(mix(vec3(0.05,0.14,0.12),vec3(0.26,0.19,0.10),mR*0.68),rEnv,clamp(max(clamp(evalWaterFresnel(ndotv,0.50)*0.82+0.04,0.04,0.38),mix(0.0,mix(0.06,0.34,pR.clarity),pR.objMask*pR.edge*uWaterReflParams.x)),0.04,0.48));float cA=sin(vOceanWorldPos.x*0.18+sin(zW*0.11)*1.4)*cos(zW*0.15),cB=sin(vOceanWorldPos.x*0.48-zW*0.41)*0.5+0.5,gB=sin(vOceanWorldPos.x*2.1+zW*1.7)*cos(vOceanWorldPos.x*1.3-zW*2.4)*0.5+0.5,eP=smoothstep(0.36,0.82,sin(vOceanWorldPos.x*0.13+0.6-zW*0.09)*cos(zW*0.12+vOceanWorldPos.x*0.07)*0.5+0.5),sN=sin(zW*0.42+vOceanWorldPos.x*0.65)*0.35+cos(zW*0.85-vOceanWorldPos.x*0.50)*0.18,wB=(1.0-smoothstep(rHW+0.1,rHW+3.2,bD+sN))*smoothstep(rHW-1.3,rHW+0.3,bD+sN);vec3 soil=uLandSoil,lC=mix(mix(mix(mix(uLandDeep,uLandMid,clamp(0.45+0.28*cA+0.18*cB+0.16*gB,0.0,1.0)),uLandBank,smoothstep(rHW+14.0,rHW+1.0,bD)*0.62),soil,eP*0.42+wnG.x*0.12),soil*1.04,mR*0.72);lC=mix(lC*mix(1.0,0.62,wB),rEnv*0.92,wB*clamp(0.14+0.24*evalWaterFresnel(ndotv,0.28),0.0,0.32));bW=mix(bW,mix(rCol,lC,lM)*mix(${OCEAN_CLOUD_SHADOW_SPEC.solidJungleFloor.toFixed(2)},1.0,oceanSolidShadowCached)*mix(${OCEAN_CLOUD_SHADOW_SPEC.baseTintFloor.toFixed(2)},1.0,oceanCloudShadowCached),uJungleMix);sparkle*=(1.0-jLM);fres*=(1.0-jLM);}
gl_FragColor.rgb=bW+wSss*(1.0-jLM)+uWaterSparkleTint*(sparkle+fres*pow(max(dot(Lg,-Vg),0.0),6.0)*0.25*oceanSunSpecVisCached)+evalExploSurfaceLight(vOceanWorldPos,wnG,Vg,jLM);
if(uRiverMistParams.x>0.001){float _rmDF=smoothstep(uRiverMistParams.w,uRiverMistFade.x,_oFD),_rmZ=vOceanWorldPos.z-uScrollZ,_rmW=0.78+uRiverMistFade.y*(sin(vOceanWorldPos.x*0.085+_rmZ*0.055)*cos(_rmZ*0.040-vOceanWorldPos.x*0.050)),_rmRB=1.0-0.32*smoothstep(14.0,34.0,abs(vOceanWorldPos.x));gl_FragColor.rgb=mix(gl_FragColor.rgb,uRiverMistColor,clamp(uRiverMistParams.x*_rmDF*_rmW*_rmRB,0.0,0.82));}
if(uWaterReflMeta.y>0.5)gl_FragColor.rgb=mix(pR.rgb,gl_FragColor.rgb,jLM);
else if(uWaterPenDebug>0.5){vec3 _pDC=evalWaterPenDebugColor(vOceanWorldPos.x,vOceanWorldPos.z-uScrollZ);
#if defined(USE_FOG) && !defined(FOG_EXP2)
_pDC=mix(_pDC,fogColor,smoothstep(fogNear,fogFar,vFogDepth)*0.90);
#endif
gl_FragColor.rgb=mix(_pDC,gl_FragColor.rgb,jLM);}
if(uSpecularAaDebug>0.5&&uSpecularAaDebug<1.5){float _ov=clamp(_oSV/0.16,0.0,1.0);gl_FragColor.rgb=mix(mix(vec3(0.04,0.07,0.14),vec3(0.06,0.78,0.94),clamp(_ov*2.0,0.0,1.0)),mix(vec3(0.98,0.84,0.12),vec3(1.0,0.18,0.12),clamp((_ov-0.5)*2.0,0.0,1.0)),step(0.5,_ov));}else if(uStaticShadowParams.w>0.5||uStaticShadowDebugOpt.x>0.5)gl_FragColor.rgb=evalStaticShadowDebugColor(vOceanWorldPos,oceanStaticShadowCached);else if(uStaticShadowDebugOpt.w>0.5)gl_FragColor.rgb=evalWaterRoleDebugColor(gl_FragColor.rgb,oceanStaticShadowCached);
if(uCloudDebug>0.5&&uCloudDebug<1.5)gl_FragColor.rgb*=0.35;else if(uCloudDebug>1.5&&uCloudDebug<2.5)gl_FragColor.rgb=mix(evalOceanCloudShadowDebugColor(oceanCloudCovCached,uCloudShadowStrength*_wSh),gl_FragColor.rgb,jLM);else if(uCloudDebug>2.5&&abs(gl_FragCoord.x-uCloudDebugSplitPx)<1.5)gl_FragColor.rgb=vec3(0.22,0.85,1.00);
#include <dithering_fragment>`;

/**
 * Creates the ocean & Sector 3 Amazon river surface mesh (`renderOrder = 10`, `matrixAutoUpdate = false`)
 * with custom GGX swell, planar reflection, cloud shadow, ripple, and river mist `onBeforeCompile` hooks.
 * @param {THREE.Scene} scene - Target Three.js scene.
 * @param {import('../core/types.js').TextureRegistry} textures - Registry containing `oceanNormalMap` and optional `oceanFoamMap`.
 * @param {import('../core/types.js').Settings} settings - Active graphics settings.
 * @param {import('../core/types.js').GpuProfile | null} [gpuProfile=null] - Optional GPU profile.
 * @returns {{
 *   oceanUniforms: Record<string, { value: any }>,
 *   oceanMat: THREE.MeshStandardMaterial,
 *   oceanMesh: THREE.Mesh,
 * }} Ocean uniform dictionary, material, and static scene mesh.
 */
export function createOceanEnvironment(scene, textures, settings, gpuProfile = null) {
  syncWaterSwellSettings(settings);
  const oceanUniforms = {
    uTime: { value: 0 },
    uScrollZ: { value: 0 },
    uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
    uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
    uSwellFoam: SHARED_WATER_UNIFORMS.uSwellFoam,
    uWaterShadowStrength: SHARED_WATER_UNIFORMS.uWaterShadowStrength,
    uSunDir: { value: SUN_DIR.clone() },
    uWaveNorm: { value: textures.oceanNormalMap },
    uFoamTex: { value: textures?.oceanFoamMap || textures?.oceanNormalMap || null },
    uWaterQuality: { value: settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE' ? 0.0 : 1.0 },
    uBiomeMix: { value: 0 },
    uJungleMix: { value: 0 },
  };
  const oceanMat = new THREE.MeshStandardMaterial({
    color: 0x214b66,
    roughness: 0.23,
    metalness: 0.14,
    envMapIntensity: 0.85,
    stencilWrite: false,
    stencilRef: 1,
    stencilFunc: THREE.AlwaysStencilFunc,
    stencilZPass: THREE.ReplaceStencilOp,
  });
  oceanMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, oceanUniforms, SHARED_SPECULAR_AA_UNIFORMS, SHARED_RIVER_MIST_UNIFORMS);
    bindBiomeWaterUniforms(shader.uniforms);
    bindStaticShadowUniforms(shader.uniforms);
    bindWaterReflectionUniforms(shader.uniforms);
    bindWaterRippleUniforms(shader.uniforms);
    bindExploLightUniforms(shader.uniforms);
    bindOceanCloudShadowUniforms(shader.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', OCEAN_VERT_COMMON)
      .replace('#include <begin_vertex>', OCEAN_VERT_BEGIN)
      .replace('#include <worldpos_vertex>', OCEAN_VERT_WORLD);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', OCEAN_FRAG_COMMON)
      .replace(
        '#include <normal_fragment_maps>',
        'wnCachedOcean=getOceanWorldNormal();normal=normalize((viewMatrix*vec4(wnCachedOcean,0.0)).xyz);'
      )
      .replace('#include <lights_physical_fragment>', OCEAN_FRAG_LIGHTS)
      .replace('#include <aomap_fragment>', OCEAN_FRAG_AO)
      .replace('#include <dithering_fragment>', OCEAN_FRAG_DITHER);
  };
  oceanMat.customProgramCacheKey = () => 'ocean-ggx-v4-refl';

  const oceanMesh = new THREE.Mesh(buildOceanSurfaceGeometry(settings?.preset, gpuProfile), oceanMat);
  oceanMesh.rotation.x = -Math.PI / 2;
  oceanMesh.position.set(0, 0, -60);
  oceanMesh.renderOrder = 10;
  oceanMesh.matrixAutoUpdate = false;
  oceanMesh.updateMatrix();
  scene.add(oceanMesh);

  return { oceanUniforms, oceanMat, oceanMesh };
}
