// @ts-check
/**
 * Instanced mesh pools, twin-wake geometries, splash column geometries, and GLSL shaders
 * for player V-wakes, enemy surface wakes, ballistic mist puffs, and splash columns/rings.
 *
 * @module graphics/waterVfxMeshes
 */

import * as THREE from 'three';
import { ENEMY_HITBOXES } from '../physics/enemyHitboxes.js';
import { SHARED_WATER_UNIFORMS } from './waterUniforms.js';
import { WATER_SWELL_GLSL } from './waterShaders.js';
import { createRadialCollarGeometry } from './waterCollar.js';
import { STATIC_SHADOW_FRAG_PARS, bindStaticShadowUniforms } from './staticShadowShader.js';

/** Fixed capacity of instanced mist puff slots. */
export const MAX_MIST_SLOTS = 96;
/** Fixed capacity of instanced water splash column/ring slots. */
export const MAX_SPLASH_SLOTS = 24;
/** Fixed capacity of instanced enemy wake slots. */
export const MAX_ENEMY_WAKES = 24;

const ARWING_WAKE_RENDER_ORDER = 4;
const ENEMY_WAKE_RENDER_ORDER = 3;
const MIST_RENDER_ORDER = 5;
const SPLASH_COL_RENDER_ORDER = 4;
const SPLASH_RING_RENDER_ORDER = 3;

function enemyHalfSpanFromHitbox(key, factor = 0.85) {
  const hb = ENEMY_HITBOXES[key];
  if (!hb) return 2.2;
  let maxX = 0;
  for (let i = 0; i < hb.parts.length; i++) maxX = Math.max(maxX, Math.abs(hb.parts[i].cx) + hb.parts[i].hx);
  return Number((maxX * factor).toFixed(2));
}

/** Per-enemy-kind wake geometry and spray emission parameters derived from `ENEMY_HITBOXES`. */
export const ENEMY_WAKE_SPECS = Object.fromEntries(
  'skimmer,1,1.05,14.5,18;crawler,1,1.02,15.5,20;piranha,1,0.82,15,19;xfoil,0,0.82,12,10;interceptor,0,0.95,12,10;frigate,0,0.92,17.5,15;gunship,0,0.82,16.5,17;wasp_toucan,0,0.85,12.5,10;wasp_macaw,0,0.85,13.5,11;cayman,0,0.98,14.5,12'
    .split(';')
    .map((r) => {
      const [k, s, f, l, sp] = r.split(',');
      return [k, { surface: s === '1', halfSpan: enemyHalfSpanFromHitbox(k, +f), length: +l, spray: +sp }];
    })
);

function buildTwinWakeGeometry(segsZ = 10) {
  const vpr = (segsZ + 1) * 2;
  const pos = new Float32Array(vpr * 6);
  const uvs = new Float32Array(vpr * 4);
  const sides = new Float32Array(vpr * 2);
  const indices = [];
  for (let s = 0; s < 2; s++) {
    const side = s === 0 ? -1 : 1;
    const base = s * vpr;
    for (let iz = 0; iz <= segsZ; iz++) {
      const v = iz / segsZ;
      for (let iu = 0; iu < 2; iu++) {
        const vi = base + iz * 2 + iu;
        pos[vi * 3] = uvs[vi * 2] = iu;
        pos[vi * 3 + 2] = uvs[vi * 2 + 1] = v;
        sides[vi] = side;
      }
    }
    for (let iz = 0; iz < segsZ; iz++) {
      const a = base + iz * 2;
      if (side < 0) indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      else indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aSide', new THREE.BufferAttribute(sides, 1));
  geo.setIndex(indices);
  return geo;
}

const VFX_SHADOW_FOG_TAIL = `float vfxS=evalStaticShadowFactor(vWorldPos,vec3(0.0,1.0,0.0),vHorizonDist);col*=mix(0.55,1.0,vfxS);float fogF=smoothstep(uFogNear,uFogFar,vHorizonDist);col=mix(col,uFogColor,fogF);if(uStaticShadowParams.w>0.5||uStaticShadowDebugOpt.x>0.5)col=evalStaticShadowDebugColor(vWorldPos,vfxS);else if(uStaticShadowDebugOpt.w>0.5)col=evalWaterRoleDebugColor(col,vfxS);gl_FragColor=vec4(col,alpha*(1.0-fogF*0.85));`;

const VWAKE_VERT = `attribute float aSide;uniform float uScrollZ,uSwellTime,uSwellHeight,uBiomeMix,uJungleMix,uIntensityL,uIntensityR,uLength,uSpeedWidth,uSpeedHeight,uSpeedLength;uniform vec3 uOriginL,uOriginR;varying vec2 vUv;varying float vIntensity,vHorizonDist;varying vec3 vWorldPos;
${WATER_SWELL_GLSL}
void main(){vUv=uv;bool isL=aSide<0.0;vec3 org=isL?uOriginL:uOriginR;float inten=isL?uIntensityL:uIntensityR;vIntensity=inten;float u=uv.x,v=uv.y,sp=pow(v,0.92),wx=org.x+mix(aSide*(-0.45+sp*6.4),aSide*(0.65+sp*12.2),u)*mix(0.68,1.08,inten)*uSpeedWidth,wz=org.z-2.6+v*uLength*uSpeedLength*mix(0.68,1.06,inten),sy=org.y<7.0?evalWaterSwellHeight(wx,wz,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight):0.0;vWorldPos=vec3(wx,org.y+sy+0.14+sin(u*3.1415926)*(1.0-v*0.55)*0.65*inten*uSpeedHeight,wz);vec4 mv=viewMatrix*vec4(vWorldPos,1.0);vHorizonDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`;

const VWAKE_FRAG = `uniform float uTime,uScrollZ,uFogNear,uFogFar;uniform sampler2D uFoamTex;uniform vec3 uFogColor;varying vec2 vUv;varying float vIntensity,vHorizonDist;varying vec3 vWorldPos;
${STATIC_SHADOW_FRAG_PARS}
void main(){if(vIntensity<=0.01)discard;float u=vUv.x,v=vUv.y;vec4 fA=texture2D(uFoamTex,vec2(u*1.8,v*3.2-uTime*3.8)),fB=texture2D(uFoamTex,vec2(u*2.9+0.27,((vWorldPos.z-uScrollZ)*0.085-uTime*0.55)*0.72));float lc=mix(fA.r,fB.r,0.48),fr=mix(fA.g,fB.g,0.50),bC=exp(-pow((u-0.20)/(0.12+v*0.11),2.0)),fM=clamp(bC*(0.76+0.24*fr)*(1.0-v*0.25)*1.45+smoothstep(0.14,0.76,lc*0.72+fr*0.45)*(1.0-smoothstep(0.50,1.0,u+(fr-0.5)*0.28))*smoothstep(0.0,0.10,u)*(0.55+0.45*(1.0-v))*1.05,0.0,1.0),alpha=clamp((fM*0.96+exp(-pow((u-0.06)/0.07,2.0))*(1.0-v*0.55)*0.52)*smoothstep(0.0,0.07,v)*(1.0-smoothstep(0.45,1.0,v))*vIntensity,0.0,0.96);if(alpha<=0.01)discard;vec3 col=mix(mix(vec3(0.008,0.048,0.095),vec3(0.18,0.62,0.72),smoothstep(0.04,0.38,fM)),vec3(1.08,1.18,1.24),smoothstep(0.24,0.72,fM+bC*0.42));${VFX_SHADOW_FOG_TAIL}}`;

const ENEMY_WAKE_VERT = `attribute float aSide;attribute vec4 aEnemyWakeMeta;uniform float uScrollZ,uSwellTime,uSwellHeight,uBiomeMix,uJungleMix;varying vec2 vUv;varying float vIntensity,vBiome,vHorizonDist;varying vec3 vWorldPos;
${WATER_SWELL_GLSL}
void main(){vUv=uv;float inten=aEnemyWakeMeta.x,hs=aEnemyWakeMeta.y,wl=aEnemyWakeMeta.z,u=uv.x,v=uv.y,sp=pow(v,0.88);vIntensity=inten;vBiome=aEnemyWakeMeta.w;vec4 wp=modelMatrix*instanceMatrix*vec4(mix(aSide*(hs*0.22+sp*hs*1.12),aSide*(hs*0.74+sp*hs*2.45),u)*mix(0.76,1.08,inten),0.14+sin(u*3.1415926)*(1.0-v*0.55)*0.38*inten,-hs*0.75+v*wl*mix(0.74,1.06,inten),1.0);if(wp.y<7.0)wp.y+=evalWaterSwellHeight(wp.x,wp.z,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight);vWorldPos=wp.xyz;vec4 mv=viewMatrix*wp;vHorizonDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`;

const ENEMY_WAKE_FRAG = `uniform float uTime,uScrollZ,uFogNear,uFogFar;uniform sampler2D uFoamTex;uniform vec3 uFogColor;varying vec2 vUv;varying float vIntensity,vBiome,vHorizonDist;varying vec3 vWorldPos;
${STATIC_SHADOW_FRAG_PARS}
void main(){if(vIntensity<=0.01)discard;float u=vUv.x,v=vUv.y;vec4 fA=texture2D(uFoamTex,vec2(u*1.9,v*3.0-uTime*3.6)),fB=texture2D(uFoamTex,vec2(u*3.1+0.31,((vWorldPos.z-uScrollZ)*0.095-uTime*0.6)*0.78));float lc=mix(fA.r,fB.r,0.48),fr=mix(fA.g,fB.g,0.50),bC=exp(-pow((u-0.22)/(0.13+v*0.12),2.0)),fM=clamp(bC*(0.78+0.22*fr)*(1.0-v*0.24)*1.45+smoothstep(0.14,0.74,lc*0.72+fr*0.46)*(1.0-smoothstep(0.50,1.0,u+(fr-0.5)*0.28))*smoothstep(0.0,0.10,u)*(0.55+0.45*(1.0-v))*1.05,0.0,1.0),alpha=clamp((fM*0.94+exp(-pow((u-0.06)/0.07,2.0))*(1.0-v*0.55)*0.46)*smoothstep(0.0,0.08,v)*(1.0-smoothstep(0.42,1.0,v))*vIntensity,0.0,0.94);if(alpha<=0.014)discard;vec3 col=mix(mix(mix(vec3(0.012,0.055,0.10),vec3(0.025,0.085,0.09),vBiome),mix(vec3(0.18,0.62,0.72),vec3(0.28,0.68,0.64),vBiome),smoothstep(0.04,0.38,fM)),vec3(1.10,1.19,1.25),smoothstep(0.22,0.70,fM+bC*0.44));${VFX_SHADOW_FOG_TAIL}}`;

const MIST_VERT = `attribute vec4 aMistMeta;varying vec2 vUv;varying float vAlpha,vSeed,vTint,vHorizonDist;varying vec3 vWorldPos;
void main(){vUv=uv;vAlpha=aMistMeta.x;float c=cos(aMistMeta.y),s=sin(aMistMeta.y);vSeed=aMistMeta.z;vTint=aMistMeta.w;vec4 cw=modelMatrix*instanceMatrix*vec4(0.0,0.0,0.0,1.0);vec2 lq=vec2(position.x*c-position.y*s,position.x*s+position.y*c)*vec2(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz));vWorldPos=cw.xyz+vec3(0.0,max(0.0,lq.y),0.0);vec4 mv=viewMatrix*cw;mv.xy+=lq;vHorizonDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`;

const MIST_FRAG = `uniform sampler2D uFoamTex;uniform vec3 uFogColor;uniform float uFogNear,uFogFar;varying vec2 vUv;varying float vAlpha,vSeed,vTint,vHorizonDist;varying vec3 vWorldPos;
${STATIC_SHADOW_FRAG_PARS}
void main(){if(vAlpha<=0.008)discard;vec4 d=texture2D(uFoamTex,vUv*2.35+vec2(vSeed,vSeed*0.618)),f=texture2D(uFoamTex,vUv*4.8-vec2(vSeed*0.7,vSeed*1.3));vec2 w=(vUv-0.5)*2.0+(vec2(d.r,d.g)-0.5)*0.78;float r=clamp(1.0-dot(w,w),0.0,1.0),alpha=clamp(r*smoothstep(0.22,0.84,r*0.62+d.g*0.42+f.r*0.46)*(0.45+0.55*smoothstep(0.16,0.72,d.r*0.55+f.g*0.55))*vAlpha*1.55,0.0,0.88);if(alpha<=0.014)discard;vec3 col=mix(mix(vec3(0.42,0.74,0.88),vec3(0.46,0.78,0.76),vTint),vec3(1.16,1.24,1.30),smoothstep(0.10,0.76,vUv.y*0.58+d.r*0.45+f.r*0.25));${VFX_SHADOW_FOG_TAIL}}`;

const SPLASH_COL_VERT = `attribute vec4 aSplashMeta;attribute vec2 aSheetMeta;attribute float aSplashBiome;uniform float uScrollZ,uSwellTime,uSwellHeight,uBiomeMix,uJungleMix;varying vec2 vUv;varying float vLife,vSeed,vBiome,vHorizonDist;varying vec3 vWorldPos;
${WATER_SWELL_GLSL}
void main(){vUv=uv;vBiome=aSplashBiome;float wS=aSplashMeta.y,hS=aSplashMeta.z,iS=aSplashMeta.w,u=clamp((aSplashMeta.x-aSheetMeta.y*0.35)/max(0.25,1.0-aSheetMeta.y*0.35),0.0,1.0),gD=pow(max(0.0,(u-0.22)/0.78),1.65),hM=max(0.04,sin(min(u/0.26,1.0)*1.5707963)*(1.0-gD*0.78))*hS,sM=(0.65+pow(u,0.58)*0.55)*wS,cy=cos(iS*6.2831853),sy=sin(iS*6.2831853);vSeed=fract(iS+aSheetMeta.x);vLife=u;vec2 rXZ=vec2(position.x*cy-position.z*sy,position.x*sy+position.z*cy);vec4 wp=modelMatrix*instanceMatrix*vec4(rXZ.x*sM,max(0.0,position.y*hM-gD*uv.y*uv.y*0.34*hS),rXZ.y*sM,1.0);vec3 bp=(modelMatrix*instanceMatrix*vec4(0.0,0.0,0.0,1.0)).xyz;if(bp.y<7.0)wp.y+=evalWaterSwellHeight(bp.x,bp.z,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight);vWorldPos=wp.xyz;vec4 mv=viewMatrix*wp;vHorizonDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`;

const SPLASH_COL_FRAG = `uniform float uTime,uFogNear,uFogFar;uniform sampler2D uFoamTex;uniform vec3 uFogColor;varying vec2 vUv;varying float vLife,vSeed,vBiome,vHorizonDist;varying vec3 vWorldPos;
${STATIC_SHADOW_FRAG_PARS}
void main(){if(vLife<=0.004||vLife>=0.995)discard;float u=vUv.x,v=vUv.y;vec4 sM=texture2D(uFoamTex,vec2(u*1.45+vSeed*3.1,v*0.55-vLife*1.25)),sA=texture2D(uFoamTex,vec2(u*2.9+vSeed*2.3,v*0.82-vLife*1.75-uTime*0.35)),sB=texture2D(uFoamTex,vec2(u*5.6-vSeed*1.7,v*1.45-vLife*2.45)),dr=texture2D(uFoamTex,vec2(u*8.2+vSeed*4.1,v*5.8-vLife*3.2));float hL=0.40+(sM.g*0.55+sA.g*0.45)*0.58-vLife*0.26,jB=smoothstep(0.18,0.70,sA.g*0.62+sB.g*0.48)*smoothstep(0.24,0.72,sM.g*0.65+sA.r*0.48-v*0.24)*(1.0-v*0.26),fS=smoothstep(0.30,0.78,sB.r*0.65+dr.r*0.55)*(0.45+0.55*v),tD=smoothstep(0.54,0.84,dr.r*dr.g*2.2)*smoothstep(0.22,0.86,v)*(1.0-smoothstep(0.90,1.0,v)),alpha=clamp(clamp((jB*1.05+fS*0.76)*(1.0-smoothstep(hL-0.32,hL,v))+tD*0.92,0.0,1.0)*smoothstep(0.02,0.28,u)*(1.0-smoothstep(0.72,0.98,u))*smoothstep(0.0,0.09,v)*smoothstep(0.0,0.06,vLife)*(1.0-smoothstep(0.42,1.0,vLife))*1.52,0.0,0.95);if(alpha<=0.018)discard;float fL=clamp(v*0.58+fS*0.52+sA.r*0.35+tD*0.5,0.0,1.0);vec3 col=mix(mix(mix(vec3(0.07,0.42,0.56),vec3(0.09,0.52,0.48),vBiome),mix(vec3(0.46,0.80,0.90),vec3(0.52,0.84,0.82),vBiome),smoothstep(0.08,0.42,fL)),vec3(1.18,1.25,1.30),smoothstep(0.34,0.78,fL));${VFX_SHADOW_FOG_TAIL}}`;

const SPLASH_RING_VERT = `attribute vec4 aRingMeta;uniform float uScrollZ,uSwellTime,uSwellHeight,uBiomeMix,uJungleMix;varying vec2 vUv;varying float vLife,vSeed,vBiome,vHorizonDist;varying vec3 vWorldPos;
${WATER_SWELL_GLSL}
void main(){vUv=uv;vLife=aRingMeta.x;vSeed=aRingMeta.z;vBiome=aRingMeta.w;float ex=(0.78+pow(aRingMeta.x,0.58)*1.42)*aRingMeta.y;vec4 wp=modelMatrix*instanceMatrix*vec4(position.x*ex,0.0,-position.y*ex,1.0);if(wp.y<7.0)wp.y+=evalWaterSwellHeight(wp.x,wp.z,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight);wp.y+=0.14;vWorldPos=wp.xyz;vec4 mv=viewMatrix*wp;vHorizonDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`;

const SPLASH_RING_FRAG = `uniform float uTime,uFogNear,uFogFar;uniform sampler2D uFoamTex;uniform vec3 uFogColor;varying vec2 vUv;varying float vLife,vSeed,vBiome,vHorizonDist;varying vec3 vWorldPos;
${STATIC_SHADOW_FRAG_PARS}
void main(){if(vLife>=0.995)discard;float r=vUv.y;vec4 fA=texture2D(uFoamTex,vec2(vUv.x*3.6+vSeed,r*2.1-vLife*2.1)),fB=texture2D(uFoamTex,vec2(vUv.x*6.2-vSeed*1.4,r*3.4-uTime*0.9));float rW=clamp(r+(fA.g-0.5)*0.16,0.0,1.0),oC=exp(-pow((rW-0.76)/0.13,2.0))*smoothstep(0.14,0.72,fA.r*0.65+fB.g*0.58),fm=clamp(((1.0-smoothstep(0.04,0.62,rW))*(1.0-smoothstep(0.08,0.72,vLife))*(0.58+0.42*fA.g)*1.25+oC*1.55+exp(-pow((rW-0.44)/0.11,2.0))*smoothstep(0.20,0.76,fB.r*0.68+fA.g*0.46)*0.72+smoothstep(0.20,0.74,fA.r*0.70+fB.r*0.55)*smoothstep(0.02,0.26,r)*(1.0-smoothstep(0.80,0.99,r))*0.95)*(0.86+0.14*sin(vUv.x*37.6991118+vSeed*14.0-uTime*3.4)),0.0,1.0),alpha=clamp(fm*smoothstep(0.0,0.05,vLife)*(1.0-smoothstep(0.36,1.0,vLife))*0.94,0.0,0.94);if(alpha<=0.014)discard;vec3 col=mix(mix(vec3(0.08,0.58,0.68),vec3(0.12,0.66,0.56),vBiome),vec3(1.16,1.24,1.30),smoothstep(0.12,0.58,fm+oC*0.45));${VFX_SHADOW_FOG_TAIL}}`;

const SPLASH_JETS =
  '0.15,.08,.42,1.56,.14,.11,0;2.24,.09,.4,1.38,.16,.37,.03;4.34,.09,.44,1.24,.16,.69,.06;.55,.24,.58,1.06,.56,.23,.05;1.81,.26,.52,.72,.68,.51,.1;3.06,.24,.6,.96,.58,.79,.04;4.32,.26,.54,.78,.64,.91,.09;5.58,.25,.5,.64,.62,.43,.12'
    .split(';')
    .map((r) => r.split(',').map(Number));

function buildSplashColumnGeometry(segsU = 2, segsV = 5) {
  const pos = [];
  const uvs = [];
  const sheetMeta = [];
  const indices = [];
  for (const [ang, r0, width, height, arch, seed, phase] of SPLASH_JETS) {
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const base = pos.length / 3;
    for (let iv = 0; iv <= segsV; iv++) {
      const v = iv / segsV;
      const radialOut = r0 + arch * Math.pow(v, 1.35);
      const y = height * (v - 0.18 * v * v);
      const halfW = width * (0.48 + 0.52 * Math.sin(v * Math.PI * 0.82));
      for (let iu = 0; iu <= segsU; iu++) {
        const u = iu / segsU;
        const side = (u - 0.5) * 2.0 * halfW;
        const rCup = radialOut + (1.0 - (u - 0.5) * (u - 0.5) * 4.0) * 0.22 * v;
        pos.push(cosA * rCup - sinA * side, y, sinA * rCup + cosA * side);
        uvs.push(u, v);
        sheetMeta.push(seed, phase);
      }
    }
    const stride = segsU + 1;
    for (let iv = 0; iv < segsV; iv++) {
      for (let iu = 0; iu < segsU; iu++) {
        const a = base + iv * stride + iu;
        const c = a + stride;
        indices.push(a, c, a + 1, a + 1, c, c + 1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aSheetMeta', new THREE.Float32BufferAttribute(sheetMeta, 2));
  geo.setIndex(indices);
  return geo;
}

function makeWaterVfxMat(
  uniforms,
  vertexShader,
  fragmentShader,
  key,
  { doubleSide = true, polyOff = false } = {}
) {
  bindStaticShadowUniforms(uniforms);
  const opts = { transparent: true, depthWrite: false, uniforms, vertexShader, fragmentShader };
  if (doubleSide) opts.side = THREE.DoubleSide;
  if (polyOff) Object.assign(opts, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const mat = new THREE.ShaderMaterial(opts);
  mat.customProgramCacheKey = () => key;
  return mat;
}

function makeInstLayer(scene, geo, attrName, maxSlots, mat, renderOrder) {
  const arr = new Float32Array(maxSlots * 4);
  const attr = new THREE.InstancedBufferAttribute(arr, 4);
  attr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute(attrName, attr);
  const inst = new THREE.InstancedMesh(geo, mat, maxSlots);
  inst.count = 0;
  inst.visible = inst.frustumCulled = false;
  inst.renderOrder = renderOrder;
  scene.add(inst);
  return { inst, arr, attr };
}

/**
 * @param {any} foamTex
 * @param {Record<string, any>} [extra]
 * @returns {Record<string, { value: any }>}
 */
function sharedSwellUniforms(foamTex, extra = {}) {
  return {
    uTime: SHARED_WATER_UNIFORMS.uTime,
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
    uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
    uBiomeMix: SHARED_WATER_UNIFORMS.uBiomeMix,
    uJungleMix: SHARED_WATER_UNIFORMS.uJungleMix,
    uFoamTex: { value: foamTex },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
    ...extra,
  };
}

/**
 * Updates active instance count, visibility, and partial `DynamicDrawUsage` GPU upload ranges (zero-GC).
 *
 * @param {{ inst: THREE.InstancedMesh, attr: THREE.InstancedBufferAttribute, biomeAttr?: THREE.InstancedBufferAttribute | null }} layer - Instanced VFX layer handle.
 * @param {number} count - Active instance count for the current frame.
 * @returns {void}
 */
export function uploadInstancedMeta({ inst, attr, biomeAttr = null }, count) {
  inst.count = count;
  inst.visible = count > 0;
  if (count <= 0) return;
  inst.instanceMatrix.clearUpdateRanges?.();
  inst.instanceMatrix.addUpdateRange?.(0, count * 16);
  inst.instanceMatrix.needsUpdate = true;
  attr.clearUpdateRanges?.();
  attr.addUpdateRange?.(0, count * 4);
  attr.needsUpdate = true;
  if (biomeAttr) {
    biomeAttr.clearUpdateRanges?.();
    biomeAttr.addUpdateRange?.(0, count);
    biomeAttr.needsUpdate = true;
  }
}

/**
 * Allocates and registers all five water VFX meshes/instanced layers in `scene` with explicit `renderOrder` layering.
 *
 * @param {THREE.Scene} scene - Target Three.js scene.
 * @param {THREE.Texture | null} foamTex - Shared RGBA8 foam/noise texture.
 * @returns {{
 *   wakeMesh: THREE.Mesh,
 *   wakeUniforms: Record<string, { value: any }>,
 *   enemyWake: { inst: THREE.InstancedMesh, arr: Float32Array, attr: THREE.InstancedBufferAttribute },
 *   mist: { inst: THREE.InstancedMesh, arr: Float32Array, attr: THREE.InstancedBufferAttribute },
 *   splashCol: { inst: THREE.InstancedMesh, arr: Float32Array, attr: THREE.InstancedBufferAttribute, biomeArr: Float32Array, biomeAttr: THREE.InstancedBufferAttribute },
 *   splashRing: { inst: THREE.InstancedMesh, arr: Float32Array, attr: THREE.InstancedBufferAttribute },
 * }} Allocated water VFX mesh handles and instance buffers.
 */
export function createWaterVfxMeshes(scene, foamTex) {
  const wakeUniforms = sharedSwellUniforms(foamTex, {
    uOriginL: { value: new THREE.Vector3(-3.5, 0, 1.5) },
    uOriginR: { value: new THREE.Vector3(3.5, 0, 1.5) },
    uIntensityL: { value: 0 },
    uIntensityR: { value: 0 },
    uLength: { value: 16.5 },
    uSpeedWidth: { value: 1.0 },
    uSpeedHeight: { value: 1.0 },
    uSpeedLength: { value: 1.0 },
  });
  const wakeMesh = new THREE.Mesh(
    buildTwinWakeGeometry(10),
    makeWaterVfxMat(wakeUniforms, VWAKE_VERT, VWAKE_FRAG, 'arwing-vwake-v2', { polyOff: true })
  );
  wakeMesh.frustumCulled = wakeMesh.visible = false;
  wakeMesh.renderOrder = ARWING_WAKE_RENDER_ORDER;
  scene.add(wakeMesh);

  const enemyWake = makeInstLayer(
    scene,
    buildTwinWakeGeometry(8),
    'aEnemyWakeMeta',
    MAX_ENEMY_WAKES,
    makeWaterVfxMat(sharedSwellUniforms(foamTex), ENEMY_WAKE_VERT, ENEMY_WAKE_FRAG, 'enemy-vwake-inst-v2', {
      polyOff: true,
    }),
    ENEMY_WAKE_RENDER_ORDER
  );
  const mist = makeInstLayer(
    scene,
    new THREE.PlaneGeometry(1, 1),
    'aMistMeta',
    MAX_MIST_SLOTS,
    makeWaterVfxMat(
      {
        uFoamTex: { value: foamTex },
        uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
        uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
        uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
      },
      MIST_VERT,
      MIST_FRAG,
      'water-mist-puff-v2',
      { doubleSide: false }
    ),
    MIST_RENDER_ORDER
  );
  const splashColBase = makeInstLayer(
    scene,
    buildSplashColumnGeometry(2, 5),
    'aSplashMeta',
    MAX_SPLASH_SLOTS,
    makeWaterVfxMat(sharedSwellUniforms(foamTex), SPLASH_COL_VERT, SPLASH_COL_FRAG, 'water-splash-col-v3'),
    SPLASH_COL_RENDER_ORDER
  );
  const biomeArr = new Float32Array(MAX_SPLASH_SLOTS);
  const biomeAttr = new THREE.InstancedBufferAttribute(biomeArr, 1);
  biomeAttr.setUsage(THREE.DynamicDrawUsage);
  splashColBase.inst.geometry.setAttribute('aSplashBiome', biomeAttr);
  const splashCol = { ...splashColBase, biomeArr, biomeAttr };

  const splashRing = makeInstLayer(
    scene,
    createRadialCollarGeometry(0.02, 1.0, 24, 1),
    'aRingMeta',
    MAX_SPLASH_SLOTS,
    makeWaterVfxMat(sharedSwellUniforms(foamTex), SPLASH_RING_VERT, SPLASH_RING_FRAG, 'water-splash-ring-v2', {
      polyOff: true,
    }),
    SPLASH_RING_RENDER_ORDER
  );
  return { wakeMesh, wakeUniforms, enemyWake, mist, splashCol, splashRing };
}
