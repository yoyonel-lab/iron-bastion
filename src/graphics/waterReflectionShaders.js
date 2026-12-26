// @ts-check
/**
 * Planar water reflection optics specs, contact-hardening alpha encode/decode math,
 * reflection camera mirroring, blur/proxy GLSL shaders, and render-target helpers.
 *
 * @module graphics/waterReflectionShaders
 */

import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { BUILTIN_BIOMES } from '../core/biomesBuiltin.js';

const LOW_REFL_WIDTH_PX = 256;
const LOW_REFL_HEIGHT_PX = 144;
const DEFAULT_REFL_WIDTH_PX = 320;
const DEFAULT_REFL_HEIGHT_PX = 180;
const ULTRA_REFL_WIDTH_PX = 384;
const ULTRA_REFL_HEIGHT_PX = 216;
const MIN_CAM_HEIGHT_FOR_REFL_M = 0.15;

/** Per-biome physical water IOR, Fresnel F0, roughness, coherence, distortion, and blur parameters (SSOT). */
export const WATER_OPTICS_SPECS = Object.freeze({
  ocean: Object.freeze({ ...BUILTIN_BIOMES[0].water.optics }),
  canyon: Object.freeze({ ...BUILTIN_BIOMES[1].water.optics }),
  amazon: Object.freeze({ ...BUILTIN_BIOMES[2].water.optics }),
});

const [_camX, _camY, _camZ, _reflX, _reflY, _reflZ] = Array.from(
  { length: 6 },
  () => /* @__PURE__ */ new THREE.Vector3()
);
const _reflBasis = /* @__PURE__ */ new THREE.Matrix4();

/** Shared planar reflection texture, matrix, texel size, parameter, and metadata uniforms. */
export const SHARED_WATER_REFL_UNIFORMS = {
  uWaterReflMap: { value: null },
  uWaterReflMidMap: { value: null },
  uWaterReflFarMap: { value: null },
  uWaterReflMatrix: { value: /* @__PURE__ */ new THREE.Matrix4() },
  uWaterReflTexel: {
    value: /* @__PURE__ */ new THREE.Vector2(1 / DEFAULT_REFL_WIDTH_PX, 1 / DEFAULT_REFL_HEIGHT_PX),
  },
  uWaterReflParams: { value: /* @__PURE__ */ new THREE.Vector4(1.0, 0.0, 0.068, 0.42) },
  uWaterReflMeta: { value: /* @__PURE__ */ new THREE.Vector4(0, 0, 0, 0) },
  uWaterSssTint: {
    value: /* @__PURE__ */ new THREE.Vector3(
      BUILTIN_BIOMES[0].water.sssTint[0],
      BUILTIN_BIOMES[0].water.sssTint[1],
      BUILTIN_BIOMES[0].water.sssTint[2]
    ),
  },
  uWaterSssScale: { value: BUILTIN_BIOMES[0].water.sssScale },
};

/**
 * Attaches `SHARED_WATER_REFL_UNIFORMS` entries to a material uniform dictionary.
 *
 * @param {Record<string, { value: any }>} u - Target uniform object.
 * @returns {Record<string, { value: any }>} Mutated uniform object.
 */
export const bindWaterReflectionUniforms = (u) => {
  Object.assign(u, SHARED_WATER_REFL_UNIFORMS);
  return u;
};

/** GLSL vertex header declaring reflection projection matrix and clip-space varying. */
export const WATER_REFL_VERT_PARS = `uniform mat4 uWaterReflMatrix;varying vec4 vOceanReflClip;`;

/** Height-encoded alpha contact-hardening protocol constants (`maxHeightMeters`, Thales blur gain, clarity exponent). */
export const WATER_REFL_HEIGHT_SPEC = Object.freeze({
  maxHeightMeters: 22.0,
  maxObjectAlpha: 0.86,
  minCamHeightMeters: 3.5,
  thalesBlurGain: 1.38,
  minDistortScale: 0.16,
  clarityExponent: 1.25,
});

/** Specular occlusion curve masking sun glints behind reflected geometry silhouettes. */
export const WATER_SPECULAR_OCCLUSION_SPEC = Object.freeze({
  objMaskMin: 0.08,
  objMaskMax: 0.55,
  planarObjSunBlock: 1.0,
  shadowIndirectFloor: 0.42,
});

/**
 * Evaluates planar sun specular occlusion factor `[0..1]` from reflected object mask and screen-edge fade.
 *
 * @param {number} objMask - Reflected object silhouette mask `[0..1]`.
 * @param {number} [edge=1.0] - Planar reflection border fade `[0..1]`.
 * @returns {number} Sun glint visibility factor `[0..1]` (`0` = fully occluded by reflected object).
 */
export function evalWaterPlanarSunOcclusion(objMask, edge = 1.0) {
  const S = WATER_SPECULAR_OCCLUSION_SPEC;
  const m = clamp(Number.isFinite(objMask) ? objMask : 0.0, 0.0, 1.0);
  const e = clamp(Number.isFinite(edge) ? edge : 0.0, 0.0, 1.0);
  const t = clamp((m - S.objMaskMin) / Math.max(S.objMaskMax - S.objMaskMin, 1e-4), 0.0, 1.0);
  return 1.0 - clamp(t * t * (3.0 - 2.0 * t) * e * S.planarObjSunBlock, 0.0, 1.0);
}

/**
 * Encodes object height above water (`m`) into normalized reflection alpha `[0..maxObjectAlpha]`.
 *
 * @param {number} h - Height above water plane in meters (`m`).
 * @returns {number} Encoded reflection RT alpha channel value.
 */
export const encodeReflectionHeightAlpha = (h) =>
  WATER_REFL_HEIGHT_SPEC.maxObjectAlpha *
  Math.sqrt(clamp(Math.max(0, h || 0) / WATER_REFL_HEIGHT_SPEC.maxHeightMeters, 0, 1));

/**
 * Decodes reflection RT alpha back into physical height (`m`), contact blur factor, distortion scale, and clarity.
 *
 * @param {number} alpha - Sampled reflection alpha `[0..1]`.
 * @param {number} [camH=8.8] - Camera altitude above water in meters (`m`).
 * @returns {{ objMask: number, heightMeters: number, contactT: number, distortScale: number, blurLevel: number, clarity: number }} Decoded contact metrics.
 */
export function decodeReflectionContact(alpha, camH = 8.8) {
  const S = WATER_REFL_HEIGHT_SPEC;
  const a = clamp(Number.isFinite(alpha) ? alpha : 1.0, 0, 1);
  const tObj = clamp((0.99 - a) / 0.13, 0, 1);
  const objMask = tObj * tObj * (3 - 2 * tObj);
  if (objMask <= 0.001)
    return { objMask: 0, heightMeters: S.maxHeightMeters, contactT: 1, distortScale: 1, blurLevel: 1, clarity: 0 };
  const hf = clamp(a / S.maxObjectAlpha, 0, 1);
  const heightMeters = S.maxHeightMeters * hf * hf;
  const contactT = clamp(
    (S.thalesBlurGain * heightMeters) /
      (heightMeters + Math.max(Number.isFinite(camH) ? camH : 8.8, S.minCamHeightMeters)),
    0,
    1
  );
  const distortScale = S.minDistortScale + (1 - S.minDistortScale) * contactT;
  return {
    objMask,
    heightMeters,
    contactT,
    distortScale,
    blurLevel: contactT,
    clarity: Math.pow(1.0 - contactT, S.clarityExponent),
  };
}

/**
 * GLSL fragment chunk providing `WaterPlanarSample`, `evalWaterFresnel`, `evalWaterPlanarReflection`,
 * `evalWaterPlanarWeight`, `evalWaterPlanarSunOcclusion`, and `evalWaterWaveSss`.
 */
export const WATER_REFL_FRAG_PARS = `uniform sampler2D uWaterReflMap,uWaterReflMidMap,uWaterReflFarMap;uniform vec2 uWaterReflTexel;uniform vec4 uWaterReflParams,uWaterReflMeta;uniform vec3 uWaterSssTint;uniform float uWaterSssScale;varying vec4 vOceanReflClip;
struct WaterPlanarSample{vec3 rgb;float edge;float objMask;float clarity;float waveFacing;};
float evalWaterFresnel(float ndotv,float r){float f0=0.0204;return f0+(max(f0,1.0-r)-f0)*pow(clamp(1.0-ndotv,0.0,1.0),5.0);}
float evalWaterContactT(float a,float cH){if(a>=0.94)return 1.0;float hf=clamp(a/0.86,0.0,1.0),hm=22.0*hf*hf;return clamp((1.38*hm)/(hm+max(cH,3.5)),0.0,1.0);}
WaterPlanarSample evalWaterPlanarReflection(vec3 wn,float cH,float bM,float jM){WaterPlanarSample res;res.rgb=vec3(0.0);res.edge=res.objMask=res.clarity=res.waveFacing=0.0;if(uWaterReflParams.y<0.5||vOceanReflClip.w<=0.001)return res;vec2 rUv=(vOceanReflClip.xy/max(vOceanReflClip.w,1e-4))*0.5+0.5,cR=clamp(rUv,vec2(0.006),vec2(0.994));float rA=texture2D(uWaterReflMap,cR).a,mA=texture2D(uWaterReflMidMap,cR).a,rCT=evalWaterContactT(min(rA,mA),cH);vec2 cRX=vec2(viewMatrix[0][0],viewMatrix[2][0]),cBX=vec2(viewMatrix[0][2],viewMatrix[2][2]);float rL=length(cRX),bL=length(cBX);cRX=rL>1e-4?cRX/rL:vec2(1.0,0.0);cBX=bL>1e-4?cBX/bL:vec2(0.0,1.0);float sU=dot(wn.xz,cRX),sV=dot(wn.xz,cBX);res.waveFacing=max(sV,0.0);vec2 uv=rUv+vec2(sU,sV*0.85)*mix(mix(uWaterReflParams.z,0.058,bM),0.032,jM)*mix(0.16,1.0,rCT);float edge=smoothstep(0.0,0.06,uv.x)*smoothstep(0.0,0.06,1.0-uv.x)*smoothstep(0.0,0.06,uv.y)*smoothstep(0.0,0.06,1.0-uv.y);if(edge<=0.001)return res;float bT=clamp(rCT*mix(mix(1.0,1.12,bM),0.80,jM),0.0,1.0);vec2 cU=clamp(uv,vec2(0.006),vec2(0.994));vec4 cM=texture2D(uWaterReflMidMap,cU),bl=bT<0.45?mix(texture2D(uWaterReflMap,cU),cM,smoothstep(0.0,0.45,bT)):mix(cM,texture2D(uWaterReflFarMap,cU),smoothstep(0.45,1.0,bT));res.rgb=bl.rgb;res.edge=edge;res.objMask=1.0-smoothstep(0.86,0.99,bl.a);res.clarity=pow(clamp(1.0-evalWaterContactT(min(rA,bl.a),cH),0.0,1.0),1.25);return res;}
float evalWaterPlanarWeight(float pF,float wC,vec3 wn,float bM,WaterPlanarSample rs){float skyW=clamp(pF*wC*uWaterReflParams.x,0.0,mix(0.42,0.24,bM));if(rs.objMask<=0.001)return skyW*rs.edge;float cM=0.78+0.32*clamp((1.0-wn.y)*3.6+rs.waveFacing*1.15,0.0,1.0),oF=mix(mix(0.10,0.44,rs.clarity),mix(0.06,0.32,rs.clarity),bM);return mix(skyW,clamp(max(pF*mix(1.10,0.90,bM),oF)*cM*uWaterReflParams.x,0.0,mix(0.56,0.38,bM)),rs.objMask)*rs.edge;}
float evalWaterPlanarSunOcclusion(WaterPlanarSample reflSample){return 1.0-clamp(smoothstep(${WATER_SPECULAR_OCCLUSION_SPEC.objMaskMin.toFixed(2)},${WATER_SPECULAR_OCCLUSION_SPEC.objMaskMax.toFixed(2)},reflSample.objMask)*reflSample.edge*${WATER_SPECULAR_OCCLUSION_SPEC.planarObjSunBlock.toFixed(2)},0.0,1.0);}
vec3 evalWaterWaveSss(vec3 wn,vec3 vD,vec3 sD,float bM,float jM,float shF){float sS=uWaterReflParams.w;if(sS<=0.001)return vec3(0.0);return uWaterSssTint*((0.20+0.80*pow(clamp(dot(-vD,sD),0.0,1.0),3.0))*clamp((1.0-wn.y)*5.0,0.0,1.0)*(0.42+0.58*pow(1.0-max(dot(wn,vD),0.0),2.2))*sS*uWaterSssScale*shF);}`;

/**
 * Resolves planar reflection render-target resolution (`px`) and cadence (`interval`) from settings and GPU policy.
 *
 * @param {(import('../core/types.js').Settings & Record<string, any>) | null} settings - Active user settings.
 * @param {import('../core/types.js').GpuProfile | null} [gpuProfile=null] - Active GPU profile.
 * @returns {{ mode: number, planar: boolean, width: number, height: number, interval: number }} Planar RT spec.
 */
export function resolveWaterReflectionSpec(settings, gpuProfile = null) {
  const mode = clamp(Number.parseInt(String(settings?.waterReflectionMode ?? 2), 10) || 0, 0, 2);
  if (mode <= 0) return { mode: 0, planar: false, width: 0, height: 0, interval: 0 };
  if (mode === 1)
    return { mode: 1, planar: true, width: LOW_REFL_WIDTH_PX, height: LOW_REFL_HEIGHT_PX, interval: 2 };
  const ultra = settings?.preset === 'ULTRA';
  const interval = !ultra && gpuProfile?.policy?.waterReflectionHalfRateNonUltra ? 2 : 1;
  return {
    mode: 2,
    planar: true,
    width: ultra ? ULTRA_REFL_WIDTH_PX : DEFAULT_REFL_WIDTH_PX,
    height: ultra ? ULTRA_REFL_HEIGHT_PX : DEFAULT_REFL_HEIGHT_PX,
    interval,
  };
}

/**
 * Mirrors `mainCam` across the horizontal water plane `y = waterY` into `reflCam` while preserving a right-handed basis (zero-GC).
 *
 * @param {THREE.PerspectiveCamera} mainCam - Primary scene camera.
 * @param {THREE.PerspectiveCamera} reflCam - Reflection pass camera updated in place.
 * @param {number} [waterY=0] - Water surface elevation in meters (`m`).
 * @param {number} [fid=0] - Monotonic frame ID avoiding redundant `updateMatrixWorld()` calls.
 * @returns {boolean} `true` if camera is strictly above `waterY + 0.15 m` and `reflCam` was updated.
 */
export function computePlanarReflectionCamera(mainCam, reflCam, waterY = 0, fid = 0) {
  if (!mainCam || !reflCam) return false;
  if (!(fid > 0 && mainCam.userData?._matrixFrameId === fid)) mainCam.updateMatrixWorld?.();
  if (mainCam.position.y <= waterY + MIN_CAM_HEIGHT_FOR_REFL_M) return false;
  mainCam.matrixWorld.extractBasis(_camX, _camY, _camZ);
  _reflX.set(_camX.x, -_camX.y, _camX.z);
  _reflY.set(-_camY.x, _camY.y, -_camY.z);
  _reflZ.set(_camZ.x, -_camZ.y, _camZ.z);
  _reflBasis.makeBasis(_reflX, _reflY, _reflZ);
  reflCam.position.set(mainCam.position.x, 2 * waterY - mainCam.position.y, mainCam.position.z);
  reflCam.quaternion.setFromRotationMatrix(_reflBasis);
  Object.assign(reflCam, {
    fov: mainCam.fov,
    aspect: mainCam.aspect,
    near: mainCam.near,
    far: mainCam.far,
    zoom: mainCam.zoom,
  });
  reflCam.updateMatrixWorld(true);
  reflCam.updateProjectionMatrix();
  return true;
}

/** Vertex shader for low-poly reflection proxy meshes carrying per-vertex linear color `aReflColor`. */
export const REFL_PROXY_VERT = `attribute vec3 aReflColor;varying vec3 vWorldPos,vWorldNorm,vReflCol;varying float vHorizonDist;
void main(){vec4 wp=vec4(position,1.0);vec3 wn=normal;
#ifdef USE_INSTANCING
wp=instanceMatrix*wp;wn=mat3(instanceMatrix)*wn;
#endif
wp=modelMatrix*wp;vWorldPos=wp.xyz;vWorldNorm=normalize(mat3(modelMatrix)*wn);vReflCol=aReflColor;vec4 mv=viewMatrix*wp;vHorizonDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`;

/** Fragment shader for reflection proxies, encoding height-above-water contact alpha via `sqrt(h / 22 m) * 0.86`. */
export const REFL_PROXY_FRAG = `uniform float uWaterY,uFogNear,uFogFar;uniform vec3 uSunDir,uSunColor,uHemiSky,uHemiGnd,uFogColor;varying vec3 vWorldPos,vWorldNorm,vReflCol;varying float vHorizonDist;
void main(){if(vWorldPos.y<uWaterY-0.14||vHorizonDist>306.0)discard;vec3 N=normalize(vWorldNorm),lit=vReflCol*(mix(uHemiGnd,uHemiSky,clamp(N.y*0.5+0.5,0.0,1.0))*0.85+uSunColor*(max(dot(N,uSunDir),0.0)*1.18+0.08));lit=mix(lit/(vec3(1.0)+lit*0.35),uFogColor,clamp(max(smoothstep(uFogNear,uFogFar,vHorizonDist),smoothstep(245.0,304.0,vHorizonDist)),0.0,1.0));gl_FragColor=vec4(clamp(lit,0.0,1.0),0.86*sqrt(clamp(max(0.0,vWorldPos.y-uWaterY)/22.0,0.0,1.0)));}`;

/** Fullscreen clip-space vertex shader for planar reflection downsample/blur passes. */
export const REFL_BLUR_VERT = `varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}`;

/** Alpha-aware cross/separable Gaussian blur fragment shader preserving object contact alpha boundaries. */
export const REFL_BLUR_FRAG = `uniform sampler2D uBlurSrc;uniform vec2 uBlurAxis;uniform float uBlurCross;varying vec2 vUv;
void main(){vec4 c=texture2D(uBlurSrc,vUv);vec3 cS=c.rgb*0.22;float cW=0.22,aS=c.a*0.22,aW=0.22,cB=smoothstep(0.32,0.14,c.a);if(uBlurCross>0.5){vec2 o[8];o[0]=vec2(-uBlurAxis.x,-uBlurAxis.y);o[1]=vec2(uBlurAxis.x,-uBlurAxis.y);o[2]=vec2(-uBlurAxis.x,uBlurAxis.y);o[3]=vec2(uBlurAxis.x,uBlurAxis.y);o[4]=vec2(0.0,-uBlurAxis.y*1.65);o[5]=vec2(0.0,uBlurAxis.y*1.65);o[6]=vec2(-uBlurAxis.x*1.35,0.0);o[7]=vec2(uBlurAxis.x*1.35,0.0);for(int i=0;i<8;i++){vec4 t=texture2D(uBlurSrc,clamp(vUv+o[i],vec2(0.004),vec2(0.996)));float bW=i<4?0.11:(i<6?0.12:0.06),wR=bW*mix(smoothstep(0.10,0.34,t.a),1.0,cB);cS+=t.rgb*wR;cW+=wR;aS+=t.a*bW;aW+=bW;}}else{float gw[4];gw[0]=0.194;gw[1]=0.121;gw[2]=0.054;gw[3]=0.018;for(int i=0;i<4;i++){vec2 d=uBlurAxis*float(i+1);vec4 tp=texture2D(uBlurSrc,clamp(vUv+d,vec2(0.004),vec2(0.996))),tn=texture2D(uBlurSrc,clamp(vUv-d,vec2(0.004),vec2(0.996)));float wp=gw[i]*mix(smoothstep(0.10,0.34,tp.a),1.0,cB),wn=gw[i]*mix(smoothstep(0.10,0.34,tn.a),1.0,cB);cS+=tp.rgb*wp+tn.rgb*wn;cW+=wp+wn;aS+=(tp.a+tn.a)*gw[i];aW+=2.0*gw[i];}}gl_FragColor=vec4(cS/max(cW,1e-4),aS/max(aW,1e-4));}`;

/** Vertex shader for the simplified water floor rendered inside the ship cubemap reflection pass. */
export const SHIP_WATER_FLOOR_VERT = `varying vec3 vFloorWPos;void main(){vec4 wp=modelMatrix*vec4(position,1.0);vFloorWPos=wp.xyz;gl_Position=projectionMatrix*viewMatrix*wp;}`;

/** Fragment shader for the simplified water floor rendered inside the ship cubemap reflection pass. */
export const SHIP_WATER_FLOOR_FRAG = `uniform vec3 uSunDir,uSunColor,uHemiSky,uFogColor;uniform float uFogNear,uFogFar,uBiomeMix,uJungleMix,uTime,uScrollZ;varying vec3 vFloorWPos;
void main(){vec3 V=normalize(cameraPosition-vFloorWPos);float dist=length(cameraPosition-vFloorWPos),fres=0.02+0.98*pow(1.0-max(V.y,0.0),4.0),wz=vFloorWPos.z-uScrollZ,wave=sin(vFloorWPos.x*0.22+wz*0.18+uTime*1.4)*0.5+cos(vFloorWPos.x*0.37-wz*0.29+uTime*0.9)*0.5,nh=max(dot(normalize(vec3(wave*0.08,1.0,wave*0.06)),normalize(uSunDir+V)),0.0),nh2=nh*nh,nh4=nh2*nh2;vec3 baseCol=mix(mix(vec3(0.06,0.24,0.42),vec3(0.36,0.20,0.13),uBiomeMix),vec3(0.05,0.22,0.20),uJungleMix),col=mix(baseCol*(0.9+wave*0.12),uHemiSky*0.95,fres*0.72)+uSunColor*(nh4*nh4*nh4*1.35);gl_FragColor=vec4(mix(col,uFogColor,clamp(smoothstep(uFogNear,uFogFar,dist),0.0,1.0)),1.0);}`;

/**
 * Instantiates a Three.js `ShaderMaterial` with an explicit `customProgramCacheKey`.
 *
 * @param {Record<string, THREE.IUniform>} uniforms - Shader uniform map.
 * @param {string} vertexShader - GLSL vertex source.
 * @param {string} fragmentShader - GLSL fragment source.
 * @param {string} key - Stable program cache key.
 * @param {THREE.ShaderMaterialParameters} [extra] - Optional material overrides.
 * @returns {THREE.ShaderMaterial} Configured material.
 */
export const mkReflShader = (uniforms, vertexShader, fragmentShader, key, extra) => {
  const m = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, ...extra });
  m.customProgramCacheKey = () => key;
  return m;
};

/**
 * Creates a non-multisampled RGBA8 linear-filtered planar reflection render target (`px`).
 *
 * @param {number} w - Width in pixels (`px`).
 * @param {number} h - Height in pixels (`px`).
 * @param {boolean} [depthBuffer=true] - Whether to allocate a depth buffer (true for 3D scene pass, false for 2D blur passes).
 * @returns {THREE.WebGLRenderTarget} Configured render target.
 */
export const createPlanarRT = (w, h, depthBuffer = true) => {
  const opts = {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  };
  const rt = new THREE.WebGLRenderTarget(w, h, { ...opts, depthBuffer, stencilBuffer: false, samples: 0 });
  rt.texture.generateMipmaps = false;
  return rt;
};
