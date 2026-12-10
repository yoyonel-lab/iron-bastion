import * as THREE from 'three';
import { WATER_SWELL_SPEC } from '../core/waterSurface.js';
import { OCEAN_CLOUD_SHADOW_SPEC, resolveWaterShadowStrength } from '../core/cloudBudgets.js';
import {
  STATIC_SHADOW_FRAG_PARS,
  SHARED_STATIC_SHADOW_UNIFORMS,
  bindStaticShadowUniforms,
} from './staticShadows.js';

export const SHARED_WATER_UNIFORMS = {
  uTime: { value: 0 },
  uScrollZ: { value: 0 },
  uSwellTime: { value: 0 },
  uSwellHeight: { value: 1.0 },
  uSwellFoam: { value: 1.0 },
  uWaterShadowStrength: { value: OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault },
  uBiomeMix: { value: 0 },
  uJungleMix: { value: 0 },
  uFogColor: { value: new THREE.Color(0x98a6be) },
  uFogNear: { value: 95 },
  uFogFar: { value: 315 },
};

const clamp02 = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(2.0, Number(v))) : 1.0);

export function syncWaterSwellSettings(settings = null) {
  SHARED_WATER_UNIFORMS.uSwellHeight.value = clamp02(settings?.waterSwellHeight);
  SHARED_WATER_UNIFORMS.uSwellFoam.value = clamp02(settings?.waterSwellFoam);
  SHARED_WATER_UNIFORMS.uWaterShadowStrength.value = resolveWaterShadowStrength(settings);
}

export const WATER_SWELL_TIME_WRAP = 40 * Math.PI * 80;

export function advanceWaterSwellTime(dt, speedOrSettings = 1.0) {
  const spd = clamp02(
    speedOrSettings && typeof speedOrSettings === 'object' ? speedOrSettings.waterSwellSpeed : speedOrSettings
  );
  const next =
    SHARED_WATER_UNIFORMS.uSwellTime.value + (Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0) * spd;
  SHARED_WATER_UNIFORMS.uSwellTime.value = next >= WATER_SWELL_TIME_WRAP ? next % WATER_SWELL_TIME_WRAP : next;
  return SHARED_WATER_UNIFORMS.uSwellTime.value;
}

export function syncWaterShaderUniforms(time, scrollZ, fog = null, biomeMix = null, jungleMix = null) {
  SHARED_WATER_UNIFORMS.uTime.value = time;
  SHARED_WATER_UNIFORMS.uScrollZ.value = scrollZ;
  if (biomeMix != null) SHARED_WATER_UNIFORMS.uBiomeMix.value = biomeMix;
  if (jungleMix != null) SHARED_WATER_UNIFORMS.uJungleMix.value = jungleMix;
  if (fog) {
    SHARED_WATER_UNIFORMS.uFogColor.value.copy(fog.color);
    SHARED_WATER_UNIFORMS.uFogNear.value = fog.near ?? 95;
    SHARED_WATER_UNIFORMS.uFogFar.value = fog.far ?? 315;
  }
}

const emitWaveGlsl = (w, body) =>
  `{const vec2 d=vec2(${w.dx.toFixed(4)},${w.dz.toFixed(4)});const float k=${w.k.toFixed(4)},spd=${w.speed.toFixed(4)};float amp=mix(${w.amp1.toFixed(4)},${w.amp2.toFixed(4)},bMix)*fade,ph=k*(d.x*wx+d.y*wzLocal)-mod(k*d.y*scrollZ,6.2831853)-mod(spd*swellT,6.2831853);${body}}`;

export const WATER_SWELL_GLSL = (() => {
  const wFull = WATER_SWELL_SPEC.waves
    .map((w, i) =>
      emitWaveGlsl(
        w,
        `float s=sin(ph),c=cos(ph),hAmp=amp*${w.horizRatio.toFixed(4)},ka=k*amp;res.offset+=vec3(d.x*hAmp*c,amp*s,d.y*hAmp*c);res.slope+=d*(ka*c);crestRaw+=s*ka*${(i >= 2 ? 1.0 : 0.25).toFixed(2)};`
      )
    )
    .join('');
  const wH = WATER_SWELL_SPEC.waves.map((w) => emitWaveGlsl(w, 'h+=amp*sin(ph);')).join('');
  return `struct WaterSwellSample{vec3 offset;vec2 slope;float crest;};
float evalWaterSwellFade(float wx,float wzLocal,float jungleMix){float jMask=clamp(1.0-jungleMix,0.0,1.0);if(jMask<=0.0001)return 0.0;return jMask*(1.0-smoothstep(${WATER_SWELL_SPEC.fadeStartMeters.toFixed(1)},${WATER_SWELL_SPEC.fadeEndMeters.toFixed(1)},length(vec2(wx,wzLocal-(${WATER_SWELL_SPEC.focusZ.toFixed(1)})))));}
WaterSwellSample evalWaterSwell(float wx,float wzLocal,float scrollZ,float swellT,float biomeMix,float jungleMix,float heightScale){WaterSwellSample res;res.offset=vec3(0.0);res.slope=vec2(0.0);res.crest=0.0;float fade=evalWaterSwellFade(wx,wzLocal,jungleMix)*max(heightScale,0.0);if(fade<=0.0001)return res;float bMix=clamp(biomeMix,0.0,1.0),crestRaw=0.0;${wFull}res.crest=clamp((crestRaw/${WATER_SWELL_SPEC.crestNorm.toFixed(4)}-0.18)/0.62,0.0,1.0);return res;}
float evalWaterSwellHeight(float wx,float wzLocal,float scrollZ,float swellT,float biomeMix,float jungleMix,float heightScale){float fade=evalWaterSwellFade(wx,wzLocal,jungleMix)*max(heightScale,0.0);if(fade<=0.0001)return 0.0;float bMix=clamp(biomeMix,0.0,1.0),h=0.0;${wH}return h;}`;
})();

export function createRadialCollarGeometry(innerR, outerR, radialSegs = 20, ringSegs = 2) {
  const segR = Math.max(8, radialSegs | 0);
  const segT = Math.max(1, ringSegs | 0);
  const vertCount = (segR + 1) * (segT + 1);
  const pos = new Float32Array(vertCount * 3);
  const norm = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const uTiles = Math.max(2, Math.round(innerR * 0.65));
  for (let ir = 0, vi = 0; ir <= segT; ir++) {
    const v = ir / segT;
    const rad = innerR + (outerR - innerR) * v;
    for (let ia = 0; ia <= segR; ia++, vi++) {
      const af = ia / segR;
      const ang = af * Math.PI * 2;
      pos[vi * 3] = Math.cos(ang) * rad;
      pos[vi * 3 + 1] = Math.sin(ang) * rad;
      norm[vi * 3 + 2] = 1;
      uvs[vi * 2] = af * uTiles;
      uvs[vi * 2 + 1] = v;
    }
  }
  const indices = [];
  const stride = segR + 1;
  for (let ir = 0; ir < segT; ir++) {
    for (let ia = 0; ia < segR; ia++) {
      const a = ir * stride + ia;
      const c = a + stride;
      indices.push(a, a + 1, c, a + 1, c + 1, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

const HORIZON_IGN = `float horizonIgn(vec2 p){return fract(52.9829189*fract(dot(p,vec2(0.06711056,0.00583715))));}`;
const HORIZON_CLIP = `if(uStaticShadowDebugOpt.z<0.5&&vHorizonDist>240.0&&1.0-smoothstep(240.0,306.0,vHorizonDist)<=horizonIgn(gl_FragCoord.xy))discard;`;

const COLLAR_VERT = `uniform float uScrollZ,uSwellTime,uSwellHeight,uBiomeMix,uJungleMix;varying vec2 vUv;varying vec3 vWorldPos;varying float vHorizonDist,vDownstreamBias;
${WATER_SWELL_GLSL}
void main(){vUv=uv;vec4 lp=vec4(position,1.0);
#ifdef USE_INSTANCING
mat4 mW=modelMatrix*instanceMatrix;
#else
mat4 mW=modelMatrix;
#endif
vec4 wp=mW*lp;vec3 cp=(mW*vec4(0.0,0.0,0.0,1.0)).xyz;float wY=cp.y>7.0?14.0:0.0;wp.y=wY+(wY<7.0?evalWaterSwellHeight(wp.x,wp.z,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight):0.0)+0.11;vWorldPos=wp.xyz;vec2 rXZ=wp.xz-cp.xz;vDownstreamBias=clamp(rXZ.y/(length(rXZ)+1e-4),-1.0,1.0);vec4 mv=viewMatrix*wp;vHorizonDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`;

const COLLAR_FRAG = `uniform float uTime,uScrollZ,uSurgeSpeed,uCurrentStretch,uShallowStrength,uBaseOpacity,uFogNear,uFogFar;uniform sampler2D uFoamTex;uniform vec3 uFoamColor,uShallowColor,uFogColor;varying vec2 vUv;varying vec3 vWorldPos;varying float vHorizonDist,vDownstreamBias;
${STATIC_SHADOW_FRAG_PARS}
${HORIZON_IGN}
void main(){${HORIZON_CLIP}vec4 fW=texture2D(uFoamTex,vec2(vWorldPos.x*0.072,(vWorldPos.z-uScrollZ)*(0.072-uCurrentStretch*0.028)-uTime*(0.045+uCurrentStretch*0.14))),fP=texture2D(uFoamTex,vec2(vUv.x*0.55,vUv.y*1.35-uTime*uSurgeSpeed*0.18));float lace=mix(fW.r,fP.r,0.45),froth=mix(fW.g,fP.g,0.50),dB=max(0.0,vDownstreamBias)*uCurrentStretch*0.22,rE=clamp(vUv.y+(froth-0.5)*0.28+(fW.b-0.5)*0.16-dB,0.0,1.25),shM=(1.0-smoothstep(0.42,0.98,rE))*(0.55+0.45*fW.b)*uShallowStrength,sW=(pow(0.5+0.5*sin(rE*11.5-uTime*uSurgeSpeed+froth*3.4),3.4)*0.72+pow(0.5+0.5*sin(rE*18.0-uTime*(uSurgeSpeed*1.35)+2.1-lace*2.8),4.2)*0.45)*(1.0-smoothstep(0.18,0.92,rE))*smoothstep(0.18,0.76,lace*0.78+froth*0.35),sR=(1.0-smoothstep(0.02,0.34+dB*0.5,rE))*(0.52+0.48*smoothstep(0.15,0.72,lace+froth*0.35)),fM=clamp(sR*1.05+sW*0.95,0.0,1.0),cSh=evalStaticShadowFactor(vWorldPos,vec3(0.0,1.0,0.0),vHorizonDist),alpha=clamp((shM*0.52+fM*0.92)*uBaseOpacity*(0.38+0.62*smoothstep(0.0,0.16,vUv.y)),0.0,0.94);if(alpha<=0.008)discard;float fogF=smoothstep(uFogNear,uFogFar,vHorizonDist);vec3 col=mix(mix(uShallowColor,uFoamColor,smoothstep(0.12,0.65,fM))*mix(mix(0.62,1.0,smoothstep(0.0,0.28,vUv.y)),1.0,fM*0.52)*mix(0.55,1.0,cSh),uFogColor,fogF);if(uStaticShadowParams.w>0.5||uStaticShadowDebugOpt.x>0.5)col=evalStaticShadowDebugColor(vWorldPos,cSh);else if(uStaticShadowDebugOpt.w>0.5)col=evalWaterRoleDebugColor(col,cSh);gl_FragColor=vec4(col,alpha*(1.0-fogF*0.85));}`;

const WAKE_VERT = `uniform float uScrollZ,uSwellTime,uSwellHeight,uBiomeMix,uJungleMix;varying vec2 vUv;varying float vHorizonDist;
${WATER_SWELL_GLSL}
void main(){vUv=uv;vec4 wp=modelMatrix*vec4(position,1.0);if(wp.y<7.0)wp.y=max(wp.y,evalWaterSwellHeight(wp.x,wp.z,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight)+0.10);vec4 mv=viewMatrix*wp;vHorizonDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`;

const WAKE_FRAG = `uniform float uTime,uOpacity,uFogNear,uFogFar;uniform sampler2D uFoamTex;uniform vec3 uFoamColor,uShallowColor,uFogColor;uniform vec4 uStaticShadowDebugOpt;varying vec2 vUv;varying float vHorizonDist;
${HORIZON_IGN}
void main(){${HORIZON_CLIP}float across=sin(vUv.x*3.1415926),along=smoothstep(0.0,0.14,vUv.y)*(1.0-smoothstep(0.32,1.0,vUv.y));vec4 f=texture2D(uFoamTex,vec2(vUv.x*1.4,vUv.y*2.4+uTime*2.4));float ridge=smoothstep(0.18,0.78,f.r*0.72+f.g*0.42),crest=smoothstep(0.65,1.0,across)*(1.0-vUv.y*0.65),mask=clamp((ridge*0.78+crest*0.55)*across*along,0.0,1.0);if(mask<=0.015)discard;float fogF=smoothstep(uFogNear,uFogFar,vHorizonDist);gl_FragColor=vec4(mix(mix(uShallowColor,uFoamColor,smoothstep(0.18,0.68,crest+ridge*0.5)),uFogColor,fogF),mask*uOpacity*(1.0-fogF*0.85));}`;

function createWaterSurfaceMat(
  foamTex,
  foamColor,
  shallowColor,
  extra,
  vertexShader,
  fragmentShader,
  key,
  bindShadow
) {
  const uniforms = {
    uTime: SHARED_WATER_UNIFORMS.uTime,
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
    uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
    uBiomeMix: SHARED_WATER_UNIFORMS.uBiomeMix,
    uJungleMix: SHARED_WATER_UNIFORMS.uJungleMix,
    uFoamTex: { value: foamTex || null },
    uFoamColor: { value: new THREE.Color(foamColor) },
    uShallowColor: { value: new THREE.Color(shallowColor) },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
    ...extra,
  };
  if (bindShadow) bindStaticShadowUniforms(uniforms);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    uniforms,
    vertexShader,
    fragmentShader,
  });
  mat.customProgramCacheKey = () => key;
  return mat;
}

export const createWaterCollarMaterial = ({
  foamTex,
  foamColor = 0xe8f7ff,
  shallowColor = 0x168d96,
  surgeSpeed = 2.6,
  currentStretch = 0.25,
  shallowStrength = 0.85,
  opacity = 0.92,
} = {}) =>
  createWaterSurfaceMat(
    foamTex,
    foamColor,
    shallowColor,
    {
      uSurgeSpeed: { value: surgeSpeed },
      uCurrentStretch: { value: currentStretch },
      uShallowStrength: { value: shallowStrength },
      uBaseOpacity: { value: opacity },
    },
    COLLAR_VERT,
    COLLAR_FRAG,
    'water-collar-surf-v1',
    true
  );

export const createWakeRibbonMaterial = ({
  foamTex,
  foamColor = 0xeaf8ff,
  shallowColor = 0x2299a8,
  opacity = 0.88,
} = {}) =>
  createWaterSurfaceMat(
    foamTex,
    foamColor,
    shallowColor,
    { uOpacity: { value: opacity }, uStaticShadowDebugOpt: SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowDebugOpt },
    WAKE_VERT,
    WAKE_FRAG,
    'water-wake-ribbon-v1',
    false
  );
