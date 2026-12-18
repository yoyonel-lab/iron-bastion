import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { computeWakeSpeedProfile, getWaterSurfaceFactor } from '../core/waterSurface.js';
import { ARWING_ANCHORS, ARWING_SCALE } from '../core/worldSpecs.js';
import { ENEMY_HITBOXES } from '../physics/enemyHitboxes.js';
import { SHARED_WATER_UNIFORMS } from './waterUniforms.js';
import { WATER_SWELL_GLSL } from './waterShaders.js';
import { createRadialCollarGeometry } from './waterCollar.js';
import { STATIC_SHADOW_FRAG_PARS, bindStaticShadowUniforms } from './staticShadowShader.js';

const MAX_MIST_SLOTS = 96;
const MAX_SPLASH_SLOTS = 24;
const MAX_ENEMY_WAKES = 24;
const _qShip = new THREE.Quaternion();
const _tipL = new THREE.Vector3();
const _tipR = new THREE.Vector3();
const _dummyMat = new THREE.Matrix4();
const _posVec = new THREE.Vector3();
const _scaleVec = new THREE.Vector3();
const _identQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _upAxis = new THREE.Vector3(0, 1, 0);

function enemyHalfSpanFromHitbox(key, factor = 0.85) {
  const hb = ENEMY_HITBOXES[key];
  if (!hb) return 2.2;
  let maxX = 0;
  for (let i = 0; i < hb.parts.length; i++) maxX = Math.max(maxX, Math.abs(hb.parts[i].cx) + hb.parts[i].hx);
  return Number((maxX * factor).toFixed(2));
}

const ENEMY_WAKE_SPECS = Object.fromEntries(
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

const SPLASH_COL_VERT = `attribute vec4 aSplashMeta;attribute vec2 aSheetMeta;uniform float uScrollZ,uSwellTime,uSwellHeight,uBiomeMix,uJungleMix;varying vec2 vUv;varying float vLife,vSeed,vHorizonDist;varying vec3 vWorldPos;
${WATER_SWELL_GLSL}
void main(){vUv=uv;float wS=aSplashMeta.y,hS=aSplashMeta.z,iS=aSplashMeta.w,u=clamp((aSplashMeta.x-aSheetMeta.y*0.35)/max(0.25,1.0-aSheetMeta.y*0.35),0.0,1.0),gD=pow(max(0.0,(u-0.22)/0.78),1.65),hM=max(0.04,sin(min(u/0.26,1.0)*1.5707963)*(1.0-gD*0.78))*hS,sM=(0.65+pow(u,0.58)*0.55)*wS,cy=cos(iS*6.2831853),sy=sin(iS*6.2831853);vSeed=fract(iS+aSheetMeta.x);vLife=u;vec2 rXZ=vec2(position.x*cy-position.z*sy,position.x*sy+position.z*cy);vec4 wp=modelMatrix*instanceMatrix*vec4(rXZ.x*sM,max(0.0,position.y*hM-gD*uv.y*uv.y*0.34*hS),rXZ.y*sM,1.0);vec3 bp=(modelMatrix*instanceMatrix*vec4(0.0,0.0,0.0,1.0)).xyz;if(bp.y<7.0)wp.y+=evalWaterSwellHeight(bp.x,bp.z,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight);vWorldPos=wp.xyz;vec4 mv=viewMatrix*wp;vHorizonDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`;

const SPLASH_COL_FRAG = `uniform float uTime,uBiomeMix,uFogNear,uFogFar;uniform sampler2D uFoamTex;uniform vec3 uFogColor;varying vec2 vUv;varying float vLife,vSeed,vHorizonDist;varying vec3 vWorldPos;
${STATIC_SHADOW_FRAG_PARS}
void main(){if(vLife<=0.004||vLife>=0.995)discard;float u=vUv.x,v=vUv.y;vec4 sM=texture2D(uFoamTex,vec2(u*1.45+vSeed*3.1,v*0.55-vLife*1.25)),sA=texture2D(uFoamTex,vec2(u*2.9+vSeed*2.3,v*0.82-vLife*1.75-uTime*0.35)),sB=texture2D(uFoamTex,vec2(u*5.6-vSeed*1.7,v*1.45-vLife*2.45)),dr=texture2D(uFoamTex,vec2(u*8.2+vSeed*4.1,v*5.8-vLife*3.2));float hL=0.40+(sM.g*0.55+sA.g*0.45)*0.58-vLife*0.26,jB=smoothstep(0.18,0.70,sA.g*0.62+sB.g*0.48)*smoothstep(0.24,0.72,sM.g*0.65+sA.r*0.48-v*0.24)*(1.0-v*0.26),fS=smoothstep(0.30,0.78,sB.r*0.65+dr.r*0.55)*(0.45+0.55*v),tD=smoothstep(0.54,0.84,dr.r*dr.g*2.2)*smoothstep(0.22,0.86,v)*(1.0-smoothstep(0.90,1.0,v)),alpha=clamp(clamp((jB*1.05+fS*0.76)*(1.0-smoothstep(hL-0.32,hL,v))+tD*0.92,0.0,1.0)*smoothstep(0.02,0.28,u)*(1.0-smoothstep(0.72,0.98,u))*smoothstep(0.0,0.09,v)*smoothstep(0.0,0.06,vLife)*(1.0-smoothstep(0.42,1.0,vLife))*1.52,0.0,0.95);if(alpha<=0.018)discard;float fL=clamp(v*0.58+fS*0.52+sA.r*0.35+tD*0.5,0.0,1.0);vec3 col=mix(mix(mix(vec3(0.07,0.42,0.56),vec3(0.09,0.52,0.48),uBiomeMix),mix(vec3(0.46,0.80,0.90),vec3(0.52,0.84,0.82),uBiomeMix),smoothstep(0.08,0.42,fL)),vec3(1.18,1.25,1.30),smoothstep(0.34,0.78,fL));${VFX_SHADOW_FOG_TAIL}}`;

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

const smoothProx = (alt, maxA = 7.8, peakA = 1.6) => {
  const t = clamp((maxA - alt) / (maxA - peakA), 0, 1);
  return t * t * (3 - 2 * t);
};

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

export function createWaterVfx(scene, textures, settings = null) {
  const foamTex = textures?.oceanFoamMap || textures?.oceanNormalMap || null;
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
  wakeMesh.renderOrder = 4;
  scene.add(wakeMesh);

  const enemyWake = makeInstLayer(
    scene,
    buildTwinWakeGeometry(8),
    'aEnemyWakeMeta',
    MAX_ENEMY_WAKES,
    makeWaterVfxMat(sharedSwellUniforms(foamTex), ENEMY_WAKE_VERT, ENEMY_WAKE_FRAG, 'enemy-vwake-inst-v2', {
      polyOff: true,
    }),
    3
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
    5
  );
  const splashBiomeUniform = { value: 0 };
  const splashCol = makeInstLayer(
    scene,
    buildSplashColumnGeometry(2, 5),
    'aSplashMeta',
    MAX_SPLASH_SLOTS,
    makeWaterVfxMat(
      sharedSwellUniforms(foamTex, { uBiomeMix: splashBiomeUniform }),
      SPLASH_COL_VERT,
      SPLASH_COL_FRAG,
      'water-splash-col-v2'
    ),
    4
  );
  const splashRing = makeInstLayer(
    scene,
    createRadialCollarGeometry(0.02, 1.0, 24, 1),
    'aRingMeta',
    MAX_SPLASH_SLOTS,
    makeWaterVfxMat(sharedSwellUniforms(foamTex), SPLASH_RING_VERT, SPLASH_RING_FRAG, 'water-splash-ring-v2', {
      polyOff: true,
    }),
    3
  );

  const mistSlots = Array.from({ length: MAX_MIST_SLOTS }, () => ({
    active: false,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    gravity: 6.5,
    age: 0,
    life: 0.7,
    scale0: 1.0,
    scale1: 3.6,
    rot: 0,
    rotVel: 0,
    seed: 0,
    alphaMax: 0.72,
    tint: 0,
  }));
  const splashSlots = Array.from({ length: MAX_SPLASH_SLOTS }, () => ({
    active: false,
    x: 0,
    y: 0,
    z0: 0,
    z: 0,
    scrollZ0: 0,
    widthScale: 1,
    heightScale: 1,
    age: 0,
    colLife: 0.85,
    ringLife: 1.25,
    seed: 0,
    biome: 0,
  }));
  let mistCursor = 0;
  let splashCursor = 0;
  let emitAccumL = 0;
  let emitAccumR = 0;
  let enemySprayAccum = 0;
  let lastLevel = -1;
  let lastScrollZ = 0;
  let prng = 0x9e3779b9;
  const stats = {
    intensityL: 0,
    intensityR: 0,
    speedRatio: 0,
    wakeWidthMul: 0,
    wakeHeightMul: 0,
    altL: 99,
    altR: 99,
    tipL: [0, 0, 0],
    tipR: [0, 0, 0],
    wakeVisible: false,
    enemyWakeActive: 0,
    mistActive: 0,
    splashActive: 0,
    splashTotal: 0,
  };
  const _enemyWakeCtx = {
    count: 0,
    sprayCap: 2,
    sprayEmitted: 0,
    waterY: 0,
    relSpeedZ: 34,
    renderScrollZ: 0,
    level: 1,
    biomeMix: 0,
    jungleMix: 0,
    simDt: 0,
  };

  function nextRand() {
    prng = (Math.imul(prng ^ (prng >>> 15), 0x85ebca6b) + 0x6d2b79f5) >>> 0;
    return (prng & 0x00ffffff) / 0x01000000;
  }

  function spawnMistPuff({
    x,
    y,
    z,
    vx,
    vy,
    vz,
    scale0 = 1.0,
    scale1 = 3.8,
    life = 0.68,
    alphaMax = 0.74,
    gravity = 6.5,
    tint = 0,
  }) {
    const s = mistSlots[mistCursor];
    mistCursor = (mistCursor + 1) % MAX_MIST_SLOTS;
    s.active = true;
    s.x = x;
    s.y = y;
    s.z = z;
    s.vx = vx;
    s.vy = vy;
    s.vz = vz;
    s.gravity = gravity;
    s.age = 0;
    s.life = life;
    s.scale0 = scale0;
    s.scale1 = scale1;
    s.rot = nextRand() * Math.PI * 2;
    s.rotVel = (nextRand() - 0.5) * 2.2;
    s.seed = nextRand();
    s.alphaMax = alphaMax;
    s.tint = tint;
  }

  function spawnSplash(
    x,
    y,
    z,
    widthScale = 1.5,
    heightScale = widthScale * 1.4,
    biomeMix = 0,
    scrollZ0 = lastScrollZ
  ) {
    const wSc = clamp(widthScale || 1.5, 0.35, 18.0);
    const hSc = clamp(heightScale || wSc * 1.4, 0.65, 26.0);
    splashBiomeUniform.value = biomeMix;
    const s = splashSlots[splashCursor];
    splashCursor = (splashCursor + 1) % MAX_SPLASH_SLOTS;
    s.active = true;
    s.x = x;
    s.y = y;
    s.z0 = s.z = z;
    s.scrollZ0 = Number.isFinite(scrollZ0) ? scrollZ0 : lastScrollZ;
    s.widthScale = wSc;
    s.heightScale = hSc;
    s.age = 0;
    s.colLife = clamp(0.56 + Math.sqrt(hSc) * 0.14, 0.56, 1.25);
    s.ringLife = clamp(0.88 + Math.sqrt(wSc) * 0.2, 0.88, 1.8);
    s.seed = nextRand();
    s.biome = biomeMix;
    stats.splashTotal++;
    const isLow = settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE';
    const droplets = isLow ? 3 : clamp(Math.round(3 + Math.sqrt(wSc) * 1.6), 3, 7);
    for (let i = 0; i < droplets; i++) {
      const ang = (i / droplets) * Math.PI * 2 + nextRand() * 0.72;
      const radSpd = (0.42 + nextRand() * 0.68) * wSc;
      spawnMistPuff({
        x: x + Math.cos(ang) * 0.22 * wSc,
        y: y + 0.12 + nextRand() * 0.24 * hSc,
        z: z + Math.sin(ang) * 0.22 * wSc,
        vx: Math.cos(ang) * radSpd,
        vy: (2.0 + nextRand() * 1.9) * Math.sqrt(hSc),
        vz: Math.sin(ang) * radSpd,
        scale0: (0.28 + nextRand() * 0.18) * wSc,
        scale1: (0.64 + nextRand() * 0.36) * wSc,
        life: clamp(0.22 + Math.sqrt(hSc) * 0.07, 0.22, 0.52),
        alphaMax: 0.42,
        gravity: 22.0,
        tint: biomeMix,
      });
    }
  }

  function uploadInstancedMeta({ inst, attr }, count) {
    inst.count = count;
    inst.visible = count > 0;
    if (count <= 0) return;
    inst.instanceMatrix.clearUpdateRanges?.();
    inst.instanceMatrix.addUpdateRange?.(0, count * 16);
    inst.instanceMatrix.needsUpdate = true;
    attr.clearUpdateRanges?.();
    attr.addUpdateRange?.(0, count * 4);
    attr.needsUpdate = true;
  }

  function reset() {
    for (let i = 0; i < MAX_MIST_SLOTS; i++) mistSlots[i].active = false;
    for (let i = 0; i < MAX_SPLASH_SLOTS; i++) splashSlots[i].active = false;
    uploadInstancedMeta(mist, 0);
    uploadInstancedMeta(splashCol, 0);
    uploadInstancedMeta(splashRing, 0);
    uploadInstancedMeta(enemyWake, 0);
    wakeMesh.visible = stats.wakeVisible = false;
    wakeUniforms.uIntensityL.value = wakeUniforms.uIntensityR.value = 0;
    emitAccumL = emitAccumR = enemySprayAccum = mistCursor = splashCursor = lastScrollZ = 0;
    prng = 0x9e3779b9;
    lastLevel = -1;
    stats.intensityL =
      stats.intensityR =
      stats.enemyWakeActive =
      stats.mistActive =
      stats.splashActive =
      stats.splashTotal =
        0;
  }

  function emitWingSpray(side, tip, intensity, waterY, forwardSpeed, speedProf, biomeMix, dt) {
    if (intensity <= 0.04 || speedProf.intensity <= 0.02 || dt <= 0) return 0;
    const isLow = settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE';
    let accum =
      (side < 0 ? emitAccumL : emitAccumR) +
      (isLow ? 30 : 52) * intensity * (0.65 + 0.35 * speedProf.intensity) * dt;
    for (let emitted = 0; accum >= 1 && emitted < 4; emitted++) {
      accum -= 1;
      const sz = clamp(0.62 + 0.38 * speedProf.widthMul, 0.55, 1.35);
      spawnMistPuff({
        x: tip.x + side * (0.4 + nextRand() * 1.1) * speedProf.widthMul,
        y: waterY + 0.4 + nextRand() * 0.45 * speedProf.heightMul,
        z: tip.z - 2.1 + nextRand() * 2.4,
        vx: side * (8.2 + nextRand() * 9.5) * speedProf.widthMul,
        vy: (3.4 + nextRand() * 4.2) * (0.48 + intensity * 0.65) * speedProf.heightMul,
        vz: clamp(forwardSpeed * 0.34, 8, 42) + nextRand() * 8 * speedProf.lengthMul,
        scale0: (1.55 + nextRand() * 0.65) * sz,
        scale1: (4.4 + nextRand() * 2.2) * (0.68 + intensity * 0.42) * sz,
        life: 0.44 + nextRand() * 0.24,
        alphaMax: (0.58 + intensity * 0.32) * (0.86 + nextRand() * 0.18),
        gravity: 6.4,
        tint: biomeMix,
      });
    }
    return accum;
  }

  function stepMistPool(dt, waterY) {
    let count = 0;
    for (let i = 0; i < MAX_MIST_SLOTS; i++) {
      const s = mistSlots[i];
      if (!s.active) continue;
      if (dt > 0) {
        s.age += dt;
        if (s.age >= s.life) {
          s.active = false;
          continue;
        }
        s.vy -= s.gravity * dt;
        s.x += s.vx * dt;
        s.y = Math.max(waterY + 0.12, s.y + s.vy * dt);
        s.z += s.vz * dt;
        s.rot += s.rotVel * dt;
      }
      const u = clamp(s.age / s.life, 0, 1);
      const sc = s.scale0 + (s.scale1 - s.scale0) * Math.pow(u, 0.72);
      _dummyMat.compose(_posVec.set(s.x, s.y, s.z), _identQuat, _scaleVec.set(sc, sc * 0.88, 1));
      mist.inst.setMatrixAt(count, _dummyMat);
      const off = count * 4;
      mist.arr[off] = s.alphaMax * clamp(u / 0.14, 0, 1) * (1 - u * u);
      mist.arr[off + 1] = s.rot;
      mist.arr[off + 2] = s.seed;
      mist.arr[off + 3] = s.tint;
      count++;
    }
    stats.mistActive = count;
    uploadInstancedMeta(mist, count);
  }

  function stepSplashPool(dt, renderScrollZ) {
    let colCount = 0;
    let ringCount = 0;
    let activeTotal = 0;
    for (let i = 0; i < MAX_SPLASH_SLOTS; i++) {
      const s = splashSlots[i];
      if (!s.active) continue;
      if (dt > 0) s.age += dt;
      s.z = s.z0 + (renderScrollZ - s.scrollZ0);
      if (s.age >= s.ringLife || s.z > 28) {
        s.active = false;
        continue;
      }
      activeTotal++;
      _dummyMat.compose(_posVec.set(s.x, s.y, s.z), _identQuat, _scaleVec.set(1, 1, 1));
      if (s.age < s.colLife) {
        splashCol.inst.setMatrixAt(colCount, _dummyMat);
        const off = colCount * 4;
        splashCol.arr[off] = clamp(s.age / s.colLife, 0, 1);
        splashCol.arr[off + 1] = s.widthScale;
        splashCol.arr[off + 2] = s.heightScale;
        splashCol.arr[off + 3] = s.seed;
        colCount++;
      }
      splashRing.inst.setMatrixAt(ringCount, _dummyMat);
      const rOff = ringCount * 4;
      splashRing.arr[rOff] = clamp(s.age / s.ringLife, 0, 1);
      splashRing.arr[rOff + 1] = s.widthScale;
      splashRing.arr[rOff + 2] = s.seed;
      splashRing.arr[rOff + 3] = s.biome;
      ringCount++;
    }
    stats.splashActive = activeTotal;
    uploadInstancedMeta(splashCol, colCount);
    uploadInstancedMeta(splashRing, ringCount);
  }

  function computeWingTipWorld(arwing, parts, side, out) {
    const s = side < 0 ? 'l' : 'r';
    const a =
      !parts || !parts[`wing_tip_${s}`]?.detached
        ? ARWING_ANCHORS.wingTip
        : parts[`wing_inner_${s}`]?.detached
          ? ARWING_ANCHORS.coreStub
          : ARWING_ANCHORS.wingInnerKink;
    out.set(side * a[0], a[1], a[2]);
    _qShip.copy(arwing.attitudePivot.quaternion).multiply(arwing.rollSpinPivot.quaternion);
    return out.multiplyScalar(ARWING_SCALE).applyQuaternion(_qShip).add(arwing.shipRoot.position);
  }

  function maybeEmitEnemySpray(p, halfSpan, intensity, spec, ctx) {
    if (ctx.simDt <= 0 || intensity <= 0.22 || p.z <= -125 || ctx.sprayEmitted >= ctx.sprayCap) return;
    enemySprayAccum += spec.spray * intensity * ctx.simDt;
    if (enemySprayAccum < 1) return;
    enemySprayAccum -= 1;
    ctx.sprayEmitted++;
    const side = nextRand() < 0.5 ? -1 : 1;
    const mSc = clamp(halfSpan * 0.48, 0.65, 1.65);
    spawnMistPuff({
      x: p.x + side * (halfSpan * 0.68 + nextRand() * 0.45),
      y: ctx.waterY + 0.16 + nextRand() * 0.22,
      z: p.z + halfSpan * 0.55 + nextRand() * 1.4,
      vx: side * (3.2 + nextRand() * 4.0) * (0.7 + intensity * 0.4),
      vy: (1.6 + nextRand() * 1.8) * (0.55 + intensity * 0.5),
      vz: clamp(ctx.relSpeedZ * 0.44, 10, 26) + nextRand() * 5,
      scale0: (0.68 + nextRand() * 0.34) * mSc,
      scale1: (1.65 + nextRand() * 0.85) * mSc,
      life: 0.28 + nextRand() * 0.16,
      alphaMax: (0.34 + intensity * 0.2) * (0.85 + nextRand() * 0.15),
      gravity: 13.5,
      tint: ctx.biomeMix,
    });
  }

  function processEnemyWakeSlot(e, ctx) {
    if (e.dying || !e.mesh?.visible) return;
    const spec =
      ENEMY_WAKE_SPECS[e.kind === 'wasp' ? (e.variant % 2 === 1 ? 'wasp_macaw' : 'wasp_toucan') : e.kind];
    if (!spec) return;
    const p = e.mesh.position;
    if (p.z < -195 || p.z > 20) return;
    const alt = Math.max(0, p.y - ctx.waterY);
    const prox = spec.surface ? clamp((3.2 - alt) / 2.2, 0, 1) : alt >= 6.5 ? 0 : smoothProx(alt, 6.5, 1.4) * 0.88;
    if (prox <= 0.03) return;
    const zW = p.z - ctx.renderScrollZ;
    const overC = getWaterSurfaceFactor(p.x, zW, ctx.level, ctx.jungleMix);
    const overT = ctx.level === 3 ? getWaterSurfaceFactor(p.x, zW + 6, ctx.level, ctx.jungleMix) : 1;
    const intensity = clamp(prox * Math.min(overC, overT), 0, 1);
    if (intensity <= 0.03) return;
    const sc = e.baseScale || 1;
    const halfSpan = spec.halfSpan * sc;
    const vx = e.prevPos && e.currPos ? (e.currPos.x - e.prevPos.x) * 60 : 0;
    _yawQuat.setFromAxisAngle(_upAxis, clamp(-Math.atan2(vx, ctx.relSpeedZ), -0.42, 0.42));
    _dummyMat.compose(_posVec.set(p.x, ctx.waterY, p.z), _yawQuat, _scaleVec.set(1, 1, 1));
    enemyWake.inst.setMatrixAt(ctx.count, _dummyMat);
    const off = ctx.count * 4;
    enemyWake.arr[off] = intensity;
    enemyWake.arr[off + 1] = halfSpan;
    enemyWake.arr[off + 2] = spec.length * (0.82 + 0.18 * sc);
    enemyWake.arr[off + 3] = ctx.biomeMix;
    ctx.count++;
    maybeEmitEnemySpray(p, halfSpan, intensity, spec, ctx);
  }

  function stepEnemyWakes(arenas, state, waterY, forwardSpeed, renderScrollZ, simDt) {
    const pools = arenas?.enemyPoolList;
    if (!pools?.length) {
      stats.enemyWakeActive = 0;
      return uploadInstancedMeta(enemyWake, 0);
    }
    const ctx = _enemyWakeCtx;
    ctx.count = ctx.sprayEmitted = 0;
    ctx.sprayCap = settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE' ? 1 : 2;
    ctx.waterY = waterY;
    ctx.relSpeedZ = Math.max(18, forwardSpeed > 4 ? forwardSpeed - 34 : 32);
    ctx.renderScrollZ = renderScrollZ;
    ctx.level = state.level || 1;
    ctx.biomeMix = state.biomeMix || 0;
    ctx.jungleMix = state.jungleMix || 0;
    ctx.simDt = simDt;
    for (let pi = 0; pi < pools.length && ctx.count < MAX_ENEMY_WAKES; pi++) {
      const pool = pools[pi];
      for (let i = 0; i < pool.activeCount && ctx.count < MAX_ENEMY_WAKES; i++) {
        processEnemyWakeSlot(pool.slots[pool.activeIndices[i]], ctx);
      }
    }
    enemySprayAccum = ctx.count === 0 ? 0 : Math.min(enemySprayAccum, 2);
    stats.enemyWakeActive = ctx.count;
    uploadInstancedMeta(enemyWake, ctx.count);
  }

  const r3 = (v) => Math.round(v * 1000) / 1000;
  const r2 = (v) => Math.round(v * 100) / 100;

  function update({ dt = 0, state, arwing, arenas = null, renderScrollZ = 0 }) {
    if (!state || !arwing?.shipRoot) return;
    const caps = state.fsm
      ? getStateCaps(state.fsm.current)
      : { shipVisible: true, simFrozen: false, ended: false };
    const level = state.level || 1;
    if (lastLevel !== -1 && (level !== lastLevel || Math.abs(renderScrollZ - lastScrollZ) > 60)) reset();
    lastLevel = level;
    lastScrollZ = renderScrollZ;
    const waterY = state.plateauY || 0;
    const simDt = caps.simFrozen ? 0 : Math.min(Math.max(dt, 0), 0.05);
    const activeOk = Boolean(caps.shipVisible && !caps.ended && arwing.shipRoot.visible);
    const forwardSpeed = caps.phase === 2 ? 0 : Math.max(0, state.worldSpeed ?? 72);
    const speedProf = computeWakeSpeedProfile(forwardSpeed);
    const parts = state.shipDamage?.parts || null;
    splashBiomeUniform.value = state.biomeMix || 0;

    computeWingTipWorld(arwing, parts, -1, _tipL);
    computeWingTipWorld(arwing, parts, 1, _tipR);
    const altL = Math.max(0, _tipL.y - waterY);
    const altR = Math.max(0, _tipR.y - waterY);
    const intL = activeOk
      ? clamp(
          smoothProx(altL) *
            getWaterSurfaceFactor(_tipL.x, _tipL.z - renderScrollZ, level, state.jungleMix || 0) *
            speedProf.intensity,
          0,
          1
        )
      : 0;
    const intR = activeOk
      ? clamp(
          smoothProx(altR) *
            getWaterSurfaceFactor(_tipR.x, _tipR.z - renderScrollZ, level, state.jungleMix || 0) *
            speedProf.intensity,
          0,
          1
        )
      : 0;

    wakeUniforms.uOriginL.value.set(_tipL.x, waterY, _tipL.z);
    wakeUniforms.uOriginR.value.set(_tipR.x, waterY, _tipR.z);
    wakeUniforms.uIntensityL.value = intL;
    wakeUniforms.uIntensityR.value = intR;
    wakeUniforms.uSpeedWidth.value = speedProf.widthMul;
    wakeUniforms.uSpeedHeight.value = speedProf.heightMul;
    wakeUniforms.uSpeedLength.value = speedProf.lengthMul;
    wakeMesh.visible = intL > 0.015 || intR > 0.015;
    if (simDt > 0 && activeOk) {
      const bMix = state.biomeMix || 0;
      emitAccumL = emitWingSpray(-1, _tipL, intL, waterY, forwardSpeed, speedProf, bMix, simDt);
      emitAccumR = emitWingSpray(1, _tipR, intR, waterY, forwardSpeed, speedProf, bMix, simDt);
    }
    stepEnemyWakes(arenas, state, waterY, forwardSpeed, renderScrollZ, simDt);
    stepSplashPool(simDt, renderScrollZ);
    stepMistPool(simDt, waterY);

    stats.intensityL = r3(intL);
    stats.intensityR = r3(intR);
    stats.speedRatio = r3(speedProf.ratio);
    stats.wakeWidthMul = r3(speedProf.widthMul);
    stats.wakeHeightMul = r3(speedProf.heightMul);
    stats.altL = r2(altL);
    stats.altR = r2(altR);
    stats.tipL[0] = r2(_tipL.x);
    stats.tipL[1] = r2(_tipL.y);
    stats.tipL[2] = r2(_tipL.z);
    stats.tipR[0] = r2(_tipR.x);
    stats.tipR[1] = r2(_tipR.y);
    stats.tipR[2] = r2(_tipR.z);
    stats.wakeVisible = wakeMesh.visible;
  }

  return {
    wakeMesh,
    enemyWakeInst: enemyWake.inst,
    mistInst: mist.inst,
    splashColInst: splashCol.inst,
    splashRingInst: splashRing.inst,
    compileTargets: [wakeMesh, enemyWake.inst, mist.inst, splashCol.inst, splashRing.inst],
    update,
    spawnMistPuff,
    spawnSplash,
    reset,
    getStats: () => ({ ...stats, tipL: [...stats.tipL], tipR: [...stats.tipR] }),
  };
}
