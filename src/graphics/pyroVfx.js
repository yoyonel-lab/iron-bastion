// @ts-check
import * as THREE from 'three';
import { clamp, SUN_DIR } from '../core/math.js';
import { resolvePyroBudget } from '../core/gpuBudgets.js';
import { tagGpuResource } from './gpuResourceManager.js';
import {
  PYRO_MAX_FLAMES,
  PYRO_MAX_SPARKS,
  PYRO_MAX_TRAIL_PUFFS,
  appendTrailPuffsToSort,
  createPyroContinuousState,
  emitSmokeTrailPuff,
  emitSparkBurst,
  pushContinuousFlame,
  resetPyroContinuousState,
  stepPyroContinuousState,
} from './pyroContinuous.js';

/** Circumscribed regular octagon radius (`1 / cos(pi / 8)`) enclosing the unit pyro circle. */
export const PYRO_OCTAGON_RADIUS = 1.082392;
/** Maximum dynamic explosion point-light slots evaluated in pyro/ocean/ship shaders. */
export const PYRO_MAX_LIGHTS = 2;
/** Pyro color palette enum (`KEROSENE = 0`, `NOVA_CYAN = 1`, `BOSS_CRIMSON = 2`). */
export const PYRO_PALETTE = Object.freeze({ KEROSENE: 0, NOVA_CYAN: 1, BOSS_CRIMSON: 2 });

const PYRO_TEX_DEFAULT_SIZE = 128;

const PALETTE_COLORS = Object.freeze({
  core: [new THREE.Color(3.6, 2.2, 0.65), new THREE.Color(1.4, 3.2, 4.2), new THREE.Color(3.6, 0.9, 2.4)],
  shock: [new THREE.Color(3.2, 1.4, 0.35), new THREE.Color(0.55, 2.4, 3.8), new THREE.Color(3.1, 0.45, 1.85)],
  lightRgb: [
    [2.4, 0.85, 0.18],
    [0.45, 1.95, 2.85],
    [2.5, 0.35, 1.35],
  ],
});

/**
 * Shared screen-space blast-wave shock state updated by `syncPyroBatches` for post-FX refraction.
 * @type {{ active: boolean, x: number, y: number, z: number, progress: number, strength: number }}
 */
export const SHARED_BLAST_WAVE_STATE = { active: false, x: 0, y: 0, z: 0, progress: 0, strength: 0 };

const makeLightUniformPair = (posKey, colKey) => ({
  [posKey]: { value: [new THREE.Vector4(0, 0, 0, 0), new THREE.Vector4(0, 0, 0, 0)] },
  [colKey]: { value: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0)] },
});

/** Shared 2-slot explosion point-light uniforms (`uExploLightPosRad`, `uExploLightCol`) for water shading. */
export const SHARED_EXPLO_LIGHT_UNIFORMS = /* @__PURE__ */ makeLightUniformPair(
  'uExploLightPosRad',
  'uExploLightCol'
);
/** Shared 2-slot explosion point-light uniforms (`uShipExploPosRad`, `uShipExploCol`) for ship/boss PBR lighting. */
export const SHARED_SHIP_EXPLO_LIGHT_UNIFORMS = /* @__PURE__ */ makeLightUniformPair(
  'uShipExploPosRad',
  'uShipExploCol'
);
/**
 * Merges `SHARED_EXPLO_LIGHT_UNIFORMS` onto a shader material uniform map.
 * @param {Record<string, any> | null | undefined} u
 * @returns {Record<string, any> | null | undefined}
 */
export const bindExploLightUniforms = (u) => u && Object.assign(u, SHARED_EXPLO_LIGHT_UNIFORMS);
/**
 * Merges `SHARED_SHIP_EXPLO_LIGHT_UNIFORMS` onto a ship/boss material uniform map.
 * @param {Record<string, any> | null | undefined} u
 * @returns {Record<string, any> | null | undefined}
 */
export const bindShipExploLightUniforms = (u) => u && Object.assign(u, SHARED_SHIP_EXPLO_LIGHT_UNIFORMS);

/** GLSL fragment snippet (`evalShipExploPbrLight`) evaluating 2 dynamic explosion PBR lights on metallic/rough hulls. */
export const SHIP_EXPLO_LIGHT_FRAG_PARS = /* glsl */ `uniform vec4 uShipExploPosRad[2];uniform vec3 uShipExploCol[2];
vec3 evalShipExploPbrLight(vec3 worldPos,vec3 surfN,vec3 viewDir,vec3 albedo,float metalness,float roughness,float ao){if(uShipExploPosRad[0].w<=0.01)return vec3(0.0);vec3 acc=vec3(0.0),diffCol=albedo*(1.0-metalness),specF0=mix(vec3(0.04),albedo,metalness);float r=clamp(roughness,0.06,1.0),shin=mix(96.0,6.0,r*r),sNorm=mix(1.55,0.24,r);for(int i=0;i<2;i++){float rad=uShipExploPosRad[i].w;if(rad<=0.01)break;vec3 toL=uShipExploPosRad[i].xyz-worldPos;float d2=dot(toL,toL);if(d2>=rad*rad)continue;float invD=inversesqrt(max(0.001,d2));vec3 L=toL*invD;float att=clamp(1.0-d2*invD/rad,0.0,1.0);att*=att;float ndl=max(dot(surfN,L),0.0),wNdl=clamp((dot(surfN,L)+0.18)/1.18,0.0,1.0);if(wNdl<=0.001)continue;vec3 H=normalize(L+viewDir);float nh=max(dot(surfN,H),0.0),f=1.0-max(dot(viewDir,H),0.0),f2=f*f;vec3 F=specF0+(1.0-specF0)*(f2*f2*f);acc+=uShipExploCol[i]*att*(diffCol*(0.62*ao*wNdl)+F*(pow(nh,shin)*sNorm*ndl));}return acc;}`;

/** GLSL fragment snippet (`evalExploSurfaceLight`) evaluating 2 dynamic explosion lights on ocean/river surfaces. */
export const EXPLO_LIGHT_FRAG_PARS = /* glsl */ `uniform vec4 uExploLightPosRad[2];uniform vec3 uExploLightCol[2];
vec3 evalExploSurfaceLight(vec3 worldPos,vec3 surfN,vec3 viewDir,float landMask){if(uExploLightPosRad[0].w<=0.01||landMask>0.88)return vec3(0.0);vec3 acc=vec3(0.0);float ww=1.0-landMask;for(int i=0;i<2;i++){float rad=uExploLightPosRad[i].w;if(rad<=0.01)break;vec3 toL=uExploLightPosRad[i].xyz-worldPos;float d2=dot(toL,toL);if(d2>=rad*rad)continue;float invD=inversesqrt(max(0.001,d2));vec3 L=toL*invD;float att=clamp(1.0-d2*invD/rad,0.0,1.0);att*=att;float ndl=max(dot(surfN,L),0.0),nh=max(dot(surfN,normalize(L+viewDir)),0.0),nh2=nh*nh,nh4=nh2*nh2;acc+=uExploLightCol[i]*att*(ndl*0.28+nh4*nh4*nh4*ww*0.85);}return acc;}`;

/**
 * Resolves the pyro VFX budget (`maxPuffsPerExplosion`, `maxRenderedPuffs`, `maxSparks`, etc.) for a quality preset.
 * @param {string} [presetName='HIGH']
 * @returns {ReturnType<typeof resolvePyroBudget>}
 */
export const resolvePyroQuality = (presetName = 'HIGH') => resolvePyroBudget(presetName);

const OCT_FLAT = [
  1.082392, 0, 0.765366, 0.765366, 0, 1.082392, -0.765366, 0.765366, -1.082392, 0, -0.765366, -0.765366, 0,
  -1.082392, 0.765366, -0.765366,
];
const _pyroHashLuts = [];

function getPyroHashLut(period) {
  let lut = _pyroHashLuts[period];
  if (lut) return lut;
  lut = new Float32Array(period * period);
  for (let y = 0; y < period; y++) {
    const row = y * period;
    const hy = y * 668265263;
    for (let x = 0; x < period; x++) {
      let h = (x * 374761393 + hy) ^ 0x5bf03635;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      lut[row + x] = ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    }
  }
  return (_pyroHashLuts[period] = lut);
}

function periodicValueNoise(u, v, period) {
  const [x, y] = [u * period, v * period];
  const [ix, iy] = [Math.floor(x), Math.floor(y)];
  const [fx, fy] = [x - ix, y - iy];
  const [sx, sy] = [fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)];
  const m = period - 1;
  const x0 = ix & m;
  const x1 = (x0 + 1) & m;
  const r0 = (iy & m) * period;
  const r1 = ((iy + 1) & m) * period;
  const lut = getPyroHashLut(period);
  return (
    (lut[r0 + x0] + (lut[r0 + x1] - lut[r0 + x0]) * sx) * (1 - sy) +
    (lut[r1 + x0] + (lut[r1 + x1] - lut[r1 + x0]) * sx) * sy
  );
}

const evalTileableFbm4 = (u, v) =>
  0.5 * periodicValueNoise(u, v, 4) +
  0.26 * periodicValueNoise(u + 0.17, v + 0.31, 8) +
  0.15 * periodicValueNoise(u + 0.43, v + 0.11, 16) +
  0.09 * periodicValueNoise(u + 0.71, v + 0.59, 32);

/**
 * Builds a 9-vertex, 8-triangle circumscribed regular octagon billboard `BufferGeometry` (`zero` normal attr,
 * `position` + `uv` only to trim fragment overdraw vs a square quad).
 * @returns {THREE.BufferGeometry}
 */
export function createPyroOctagonGeometry() {
  const positions = new Float32Array(27);
  const uvs = new Float32Array(18);
  uvs[0] = uvs[1] = 0.5;
  const indices = [];
  for (let i = 0; i < 8; i++) {
    const x = OCT_FLAT[i * 2];
    const y = OCT_FLAT[i * 2 + 1];
    positions[(i + 1) * 3] = x;
    positions[(i + 1) * 3 + 1] = y;
    uvs[(i + 1) * 2] = x * 0.5 + 0.5;
    uvs[(i + 1) * 2 + 1] = y * 0.5 + 0.5;
    indices.push(0, i + 1, ((i + 1) % 8) + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return tagGpuResource(geo, { owner: 'pyroVfx', label: 'geo_pyro_octagon' });
}

const CUMULUS_LOBES = Object.freeze(
  [
    [0, 0, 0.62, 1],
    [0.24, 0.14, 0.44, 0.82],
    [-0.26, 0.16, 0.42, 0.8],
    [0.18, -0.22, 0.43, 0.78],
    [-0.22, -0.18, 0.45, 0.8],
    [0.05, 0.28, 0.36, 0.72],
    [-0.08, -0.26, 0.38, 0.7],
  ].map(([cx, cy, r, w]) => [cx, cy, r * r, 1 / (r * r), w])
);

function finalizePyroDataTex(data, size, format, colorSpace, wrap, label) {
  const tex = new THREE.DataTexture(data, size, size, format, THREE.UnsignedByteType);
  tex.colorSpace = colorSpace;
  tex.wrapS = tex.wrapT = wrap;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = tex.needsUpdate = true;
  return tagGpuResource(tex, { owner: 'pyroVfx', label });
}

/**
 * Synthesizes a multi-lobe cumulus RGBA8 `DataTexture` (`sRGB`, clamped edges) for pyro smoke clouds.
 * @param {number} [size=128] - Square texture dimension in px.
 * @returns {THREE.DataTexture}
 */
export function createPyroCloudTexture(size = PYRO_TEX_DEFAULT_SIZE) {
  const data = new Uint8Array(size * size * 4);
  const inv = 1 / size;
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5) * inv;
    const py = ny * 2 - 1;
    const fbmV = ny * 1.15 + 0.29;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) * inv;
      const px = nx * 2 - 1;
      const r2 = px * px + py * py;
      let lobe = 0;
      for (const l of CUMULUS_LOBES) {
        const d2 = (px - l[0]) ** 2 + (py - l[1]) ** 2;
        if (d2 < l[2]) lobe = Math.max(lobe, (1 - d2 * l[3]) ** 2 * l[4]);
      }
      const fbm = evalTileableFbm4(nx * 1.15 + 0.13, fbmV);
      const bf = clamp((0.92 - Math.sqrt(r2)) / 0.32, 0, 1);
      const alpha = clamp(
        (lobe * (0.55 + fbm * 0.58) + Math.max(0, 1 - r2 * 1.15) * (0.38 + fbm * 0.25)) * bf * bf * (3 - 2 * bf),
        0,
        1
      );
      const idx = (y * size + x) * 4;
      data[idx] = data[idx + 1] = data[idx + 2] = Math.round(clamp(0.84 + fbm * 0.16, 0.82, 1) * 255);
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
  return finalizePyroDataTex(
    data,
    size,
    THREE.RGBAFormat,
    THREE.SRGBColorSpace,
    THREE.ClampToEdgeWrapping,
    'tex_pyro_cloud'
  );
}

const evalCurlPsi = (u, v) => periodicValueNoise(u, v, 4) * 0.65 + periodicValueNoise(u + 0.3, v + 0.2, 8) * 0.35;

/**
 * Synthesizes a tileable 2D curl-noise flowmap (`RGFormat` `DataTexture`) for smoke advection.
 * @param {number} [size=128] - Square texture dimension in px.
 * @returns {THREE.DataTexture}
 */
export function createPyroFlowTexture(size = PYRO_TEX_DEFAULT_SIZE) {
  const data = new Uint8Array(size * size * 2);
  const eps = 1 / size;
  const sc = 0.11 / eps;
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) * eps;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) * eps;
      const idx = (y * size + x) * 2;
      data[idx] = Math.round(
        (clamp((evalCurlPsi(u, v + eps) - evalCurlPsi(u, v - eps)) * sc, -1, 1) * 0.5 + 0.5) * 255
      );
      data[idx + 1] = Math.round(
        (clamp(-(evalCurlPsi(u + eps, v) - evalCurlPsi(u - eps, v)) * sc, -1, 1) * 0.5 + 0.5) * 255
      );
    }
  }
  return finalizePyroDataTex(
    data,
    size,
    THREE.RGFormat,
    THREE.NoColorSpace,
    THREE.RepeatWrapping,
    'tex_pyro_flow'
  );
}

/**
 * Synthesizes a tileable 4-octave FBM erosion mask (`RedFormat` R8 `DataTexture`).
 * @param {number} [size=128] - Square texture dimension in px.
 * @returns {THREE.DataTexture}
 */
export function createPyroNoiseR8Texture(size = PYRO_TEX_DEFAULT_SIZE) {
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      data[y * size + x] = Math.round(clamp((evalTileableFbm4(x / size, y / size) - 0.18) / 0.64, 0, 1) * 255);
    }
  }
  return finalizePyroDataTex(
    data,
    size,
    THREE.RedFormat,
    THREE.NoColorSpace,
    THREE.RepeatWrapping,
    'tex_pyro_noise_r8'
  );
}

/**
 * Allocates the three compact procedural pyro textures (`cloudTex`, `flowTex`, `noiseTex`, < 200 KB total VRAM).
 * @param {number} [size=128] - Square texture dimension in px.
 * @returns {{ cloudTex: THREE.DataTexture, flowTex: THREE.DataTexture, noiseTex: THREE.DataTexture }}
 */
export const createPyroTextures = (size = PYRO_TEX_DEFAULT_SIZE) => ({
  cloudTex: createPyroCloudTexture(size),
  flowTex: createPyroFlowTexture(size),
  noiseTex: createPyroNoiseR8Texture(size),
});

const PYRO_UNIFIED_VERT = /* glsl */ `attribute vec3 aCenter;attribute vec4 aMeta,aStyle;uniform float uPassMode,uWrapRelief;uniform vec4 uLightPosRad[2];uniform vec3 uLightCol[2];varying vec2 vUV,vNormOffset;varying vec4 vMeta,vStyle;varying vec3 vScatteredLight,vCamRight,vCamUp,vCamFwd;varying float vWorldY;
void main(){float size=aMeta.x;bool dead=uPassMode<0.5?(size<=0.001||aStyle.x<=0.002||aMeta.y>=1.0):uPassMode<2.5?(size<=0.001||aMeta.z<=0.002):uPassMode<3.5?(size<=0.001||aMeta.y>=1.0):(size<=0.001||aMeta.y<=0.001||aMeta.w<=0.002);if(dead){gl_Position=vec4(2.0,2.0,2.0,1.0);return;}vUV=uv;vMeta=aMeta;vStyle=aStyle;vec3 cR=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]),cU=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]),cF=vec3(viewMatrix[0][2],viewMatrix[1][2],viewMatrix[2][2]);vCamRight=cR;vCamUp=cU;vCamFwd=cF;vec3 wp;vec2 rp=position.xy;
if(uPassMode>=3.5){float h=clamp((position.y/1.082392)*0.5+0.5,0.0,1.0);wp=aCenter+cR*(position.x*aMeta.x)+vec3(aStyle.x*h*h,h*aMeta.y,aStyle.y*h*h);vNormOffset=vec2(position.x,h);}else if(uPassMode>=2.5){vec2 sv=vec2(dot(aStyle.xyz,cR),dot(aStyle.xyz,cU));float sl=length(sv);vec2 d=sl>0.01?sv/sl:vec2(0.0,1.0),p=vec2(-d.y,d.x),st=d*(position.x*aMeta.x*(0.45+clamp(sl*0.055,0.0,2.2)))+p*(position.y*aMeta.z);wp=aCenter+cR*st.x+cU*st.y;vNormOffset=position.xy;}else{if(uPassMode<0.5){float s=sin(aMeta.z),c=cos(aMeta.z);rp=vec2(position.x*c-position.y*s,position.x*s+position.y*c);}vNormOffset=rp;wp=aCenter+(cR*rp.x+cU*rp.y)*size;}
vWorldY=wp.y;vec3 sc=vec3(0.0);if(uPassMode<0.5&&uLightPosRad[0].w>0.01){vec3 pN=normalize(cR*rp.x+cU*rp.y+cF*0.55);for(int i=0;i<2;i++){float lR=uLightPosRad[i].w;if(lR<=0.01)continue;vec3 toL=uLightPosRad[i].xyz-wp;float d2=dot(toL,toL);if(d2>=lR*lR)continue;float iD=inversesqrt(max(0.0001,d2)),at=clamp(1.0-d2*iD/lR,0.0,1.0);at*=at;sc+=uLightCol[i]*(at*clamp(dot(pN,toL*iD)*uWrapRelief+(1.0-uWrapRelief),0.25,1.0)*(1.0+0.35*at));}}vScatteredLight=sc;gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.0);}`;

const PYRO_UNIFIED_FRAG = /* glsl */ `uniform float uPassMode,uWaterY,uFlowDistortion,uFlowSpeed,uFlowSinglePhase,uWrapRelief,uSmokeOpacity;uniform sampler2D uSmokeTex,uFlowMap,uNoiseTex;uniform vec3 uSunDir,uSmokeTint;varying vec2 vUV,vNormOffset;varying vec4 vMeta,vStyle;varying vec3 vScatteredLight,vCamRight,vCamUp,vCamFwd;varying float vWorldY;
vec3 blackbody(float t){return mix(mix(mix(mix(vec3(0.055,0.052,0.056),vec3(0.55,0.08,0.015),smoothstep(0.06,0.26,t)),vec3(1.85,0.40,0.04),smoothstep(0.24,0.52,t)),vec3(3.05,1.48,0.26),smoothstep(0.50,0.78,t)),vec3(4.0,3.2,2.0),smoothstep(0.76,1.00,t));}
vec3 evalPyroPalette(float t,float m){if(m<1.5)return blackbody(t);bool cy=m<2.5;return mix(mix(mix(cy?vec3(0.08,0.12,0.18):vec3(0.11,0.06,0.10),cy?vec3(0.08,0.45,1.05):vec3(0.72,0.08,0.30),smoothstep(0.08,0.34,t)),cy?vec3(0.32,1.65,2.85):vec3(2.25,0.24,0.85),smoothstep(0.30,0.68,t)),cy?vec3(2.2,3.5,4.2):vec3(3.6,1.85,2.75),smoothstep(0.64,1.00,t));}
void main(){if(uPassMode>=3.5){float x=vNormOffset.x,h=vNormOffset.y;if(h<=0.01||h>=0.99||abs(x)>=1.0)discard;float ph=vMeta.z;vec2 fUV=vec2(x*0.45+0.5,h*0.78-ph*1.55);float n1=texture2D(uNoiseTex,fUV).r,n2=texture2D(uNoiseTex,fUV*2.15+vec2(0.37,-ph*1.1)).r;vec2 curl=texture2D(uFlowMap,vec2(x*0.38+0.5,h*0.72-ph*1.05)).rg*2.0-1.0;float dAx=abs(x+curl.x*(0.46*h+0.08)+sin(h*7.5-ph*6.5)*0.12*h)/max(0.14,mix(0.76,0.18,pow(h,0.72))*(0.78+n1*0.48));float mk=smoothstep(0.05,0.48,(1.0-dAx)+(n1*0.52+n2*0.48-0.52)*mix(0.32,0.95,h))*smoothstep(0.0,0.16,h)*smoothstep(1.0,0.38,h);if(mk<=0.008)discard;float ch=clamp((1.0-h*0.82)*0.58+(1.0-dAx)*0.36+n2*0.16,0.0,1.0)*vStyle.z;vec3 col=mix(mix(vec3(0.95,0.13,0.015),vec3(1.95,0.52,0.05),smoothstep(0.18,0.58,ch)),vec3(2.45,1.62,0.34),smoothstep(0.62,0.96,ch));float a=clamp(mk*vStyle.w*vMeta.w,0.0,1.0);gl_FragColor=vec4(col*a,a);return;}
float d2=dot(vNormOffset,vNormOffset);if(d2>=1.0)discard;if(uPassMode>=2.5){if(d2>=0.92)discard;float core=exp(-vNormOffset.y*vNormOffset.y*9.0)*exp(-vNormOffset.x*vNormOffset.x*2.8)*smoothstep(1.0,0.52,sqrt(d2)),f=core*(1.0-smoothstep(0.55,1.0,vMeta.y));if(f<=0.004)discard;vec3 sc=vMeta.w>0.5?mix(vec3(0.65,1.3,2.5),vec3(2.9,3.3,4.0),core):blackbody(clamp((1.0-vMeta.y*0.82)*(0.52+core*0.65),0.18,1.0));gl_FragColor=vec4(sc*f,clamp(f,0.0,1.0));return;}
if(uPassMode>0.5&&uPassMode<1.5){if(d2>=0.85)discard;float rD=sqrt(d2),core=exp(-d2*10.5),e=(core+exp(-rD*4.2)*0.36)*smoothstep(0.92,0.65,rD)*vMeta.z;if(e<=0.003)discard;gl_FragColor=vec4(mix(vStyle.rgb,vec3(3.6,3.0,2.1),clamp(core*0.85,0.0,1.0))*e,clamp(e,0.0,1.0));return;}
if(uPassMode>=1.5){float rD=sqrt(d2),sA=clamp(vMeta.y,0.0,1.0),w=mix(0.085,0.022,sA),dR=abs(rD-mix(0.24,0.94,pow(sA,0.58)));if(dR>w*2.6)discard;float nR=dR/w,f=exp(-nR*nR)*vMeta.z*smoothstep(1.0,0.86,rD);if(f<=0.003)discard;gl_FragColor=vec4(vStyle.rgb*f,clamp(f,0.0,1.0));return;}
float age=vMeta.y,hB=vMeta.w,aM=vStyle.x,eS=vStyle.y,sO=vStyle.z,mF=vStyle.w;if(mF>0.5&&mF<1.5){float sc=exp(-d2*6.5)*smoothstep(1.0,0.55,sqrt(d2)),sa=sc*aM*(1.0-age);if(sa<=0.005)discard;gl_FragColor=vec4(mix(vec3(0.75,1.35,2.2),vec3(2.8,3.2,4.0),sc),clamp(sa,0.0,1.0));return;}
if(d2>=0.9216||vWorldY<=uWaterY-0.1)discard;float rD=sqrt(d2),nV=texture2D(uNoiseTex,vUV*1.15+vec2(sO*3.7,sO*2.3)).r,eT=clamp(smoothstep(0.28,1.0,age)*eS*(0.48+rD*0.72),0.0,0.98);if(nV<eT)discard;float eF=smoothstep(eT,eT+0.30,nV),effF=uFlowDistortion*smoothstep(0.92,0.38,rD);vec4 smT;
if(effF>0.022){vec2 fl=(texture2D(uFlowMap,vUV+vec2(sO*0.53,sO*0.29)).rg*2.0-1.0)*effF;if(uFlowSinglePhase>0.5){smT=texture2D(uSmokeTex,clamp(vUV+fl*(age-0.35)*0.65,0.005,0.995));}else{float t=age*uFlowSpeed*1.15+sO,p0=fract(t),p1=fract(t+0.5),rB=abs((p0-0.5)*2.0);if(rB<0.08)smT=texture2D(uSmokeTex,clamp(vUV+fl*(p0-0.5),0.005,0.995));else if(rB>0.92)smT=texture2D(uSmokeTex,clamp(vUV+fl*(p1-0.5),0.005,0.995));else smT=mix(texture2D(uSmokeTex,clamp(vUV+fl*(p0-0.5),0.005,0.995)),texture2D(uSmokeTex,clamp(vUV+fl*(p1-0.5),0.005,0.995)),smoothstep(0.08,0.92,rB));}}else smT=texture2D(uSmokeTex,clamp(vUV,0.005,0.995));
float zN=sqrt(max(0.0,1.0-d2));vec3 hL=normalize(vec3(vNormOffset,max(0.001,zN))),wN=normalize(vCamRight*hL.x+vCamUp*hL.y+vCamFwd*hL.z);float wD=pow(clamp((dot(wN,uSunDir)+0.50)/1.50,0.0,1.0),1.15),skyE=clamp(wN.y*0.5+0.5,0.0,1.0),rel=mix(1.0,mix(1.0,mix(0.55*mix(0.62,1.0,skyE),1.38,wD),smoothstep(0.0,0.52,zN)),clamp(uWrapRelief/0.35,0.0,1.0)),cH=clamp(hB*pow(clamp(1.0-age*1.48,0.0,1.0),1.38)*(0.40+zN*0.62+(1.0-nV)*0.38),0.0,1.0),aF=smoothstep(0.0,mix(0.16,0.04,smoothstep(0.25,0.75,hB)),age)*(1.0-smoothstep(0.68,1.0,age)),fA=clamp(smT.a*aM*mix(uSmokeOpacity,max(uSmokeOpacity,0.85),smoothstep(0.35,0.78,cH))*(1.0+0.38*zN)*aF*smoothstep(0.96,0.54,rD)*eF*smoothstep(uWaterY-0.1,uWaterY+1.35,vWorldY),0.0,1.0);if(fA<=0.004)discard;
vec3 sC=smT.rgb*uSmokeTint*rel+vec3(0.035,0.06,0.10)*skyE*smT.a;sC+=(sC+vec3(0.14,0.055,0.02))*clamp(vScatteredLight*0.36,vec3(0.0),vec3(1.5));vec3 fC=mix(sC,evalPyroPalette(cH,mF),smoothstep(0.15,0.45,cH)),eC=mF>2.5?vec3(1.8,0.25,0.85):mF>1.5?vec3(0.28,1.35,2.2):vec3(1.6,0.42,0.06);gl_FragColor=vec4(fC+eC*(smoothstep(0.55,0.18,age)*hB*(1.0-eF)*smT.a*0.55),fA);}`;

/**
 * Marks a `DynamicDrawUsage` `InstancedBufferAttribute` dirty only across `[0, count * itemSize)` floats.
 * @param {THREE.InstancedBufferAttribute | null | undefined} attr
 * @param {number} count - Active instance count.
 * @param {number} itemSize - Scalar components per instance (`3` or `4`).
 * @returns {void}
 */
export function uploadInstancedAttrRange(attr, count, itemSize) {
  if (!attr || count <= 0) return;
  attr.clearUpdateRanges?.();
  attr.addUpdateRange?.(0, count * itemSize);
  attr.needsUpdate = true;
}

function makeUnifiedBatch(
  octGeo,
  pyroTextures,
  shared,
  passMode,
  blending,
  cap,
  renderOrder,
  label,
  dynamicGroup
) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uPassMode: { value: passMode },
      uSmokeTex: { value: pyroTextures.cloudTex },
      uFlowMap: { value: pyroTextures.flowTex },
      uNoiseTex: { value: pyroTextures.noiseTex },
      uFlowDistortion: { value: 0.14 },
      uFlowSpeed: { value: 0.9 },
      uWrapRelief: { value: 0.42 },
      ...shared,
    },
    vertexShader: PYRO_UNIFIED_VERT,
    fragmentShader: PYRO_UNIFIED_FRAG,
    transparent: true,
    depthWrite: false,
    blending,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => 'pyro-unified-v1';
  const geo = octGeo.clone();
  const centerArr = new Float32Array(cap * 3);
  const metaArr = new Float32Array(cap * 4);
  const styleArr = new Float32Array(cap * 4);
  const centerAttr = new THREE.InstancedBufferAttribute(centerArr, 3).setUsage(THREE.DynamicDrawUsage);
  const metaAttr = new THREE.InstancedBufferAttribute(metaArr, 4).setUsage(THREE.DynamicDrawUsage);
  const styleAttr = new THREE.InstancedBufferAttribute(styleArr, 4).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aCenter', centerAttr);
  geo.setAttribute('aMeta', metaAttr);
  geo.setAttribute('aStyle', styleAttr);
  const inst = new THREE.InstancedMesh(geo, mat, cap);
  inst.count = 0;
  inst.visible = inst.frustumCulled = false;
  inst.renderOrder = renderOrder;
  tagGpuResource(inst, { owner: 'pyroVfx', label });
  dynamicGroup.add(inst);
  return { inst, centerArr, metaArr, styleArr, centerAttr, metaAttr, styleAttr, uniforms: mat.uniforms };
}

/**
 * Allocates the 5 unified `InstancedMesh` pyro render batches (`flash`, `shock`, `cloud`, `sparks`, `flames`),
 * shared pre-allocated `sortScratch` buffer, and continuous pyro particle pools under `dynamicGroup` (0-GC).
 * @param {THREE.Object3D} dynamicGroup - Parent group receiving the 5 instanced batches.
 * @param {{ maxFireballs?: number, maxPuffsPerFireball?: number }} [opts]
 * @returns {Record<string, any>}
 */
export function createPyroBatches(dynamicGroup, { maxFireballs = 40, maxPuffsPerFireball = 10 } = {}) {
  const pyroTextures = createPyroTextures(PYRO_TEX_DEFAULT_SIZE);
  const octGeo = createPyroOctagonGeometry();
  const shared = {
    uSunDir: { value: SUN_DIR.clone() },
    uWaterY: { value: 0 },
    uFlowSinglePhase: { value: 0 },
    uSmokeTint: { value: new THREE.Vector3(0.4, 0.41, 0.44) },
    uSmokeOpacity: { value: 1 },
    ...makeLightUniformPair('uLightPosRad', 'uLightCol'),
  };
  const maxPuffs = maxFireballs * maxPuffsPerFireball + PYRO_MAX_TRAIL_PUFFS;
  const mk = (mode, blend, cap, order, label) =>
    makeUnifiedBatch(octGeo, pyroTextures, shared, mode, blend, cap, order, label, dynamicGroup);
  const fbCoreBatch = mk(1, THREE.AdditiveBlending, maxFireballs, 12, 'inst_pyro_flash');
  const fbShockBatch = mk(2, THREE.AdditiveBlending, maxFireballs, 11, 'inst_pyro_shock');
  const fbPuffBatch = mk(0, THREE.NormalBlending, maxPuffs, 10, 'inst_pyro_cloud');
  const fbSparkBatch = mk(3, THREE.AdditiveBlending, PYRO_MAX_SPARKS, 13, 'inst_pyro_sparks');
  const fbFlameBatch = mk(4, THREE.AdditiveBlending, PYRO_MAX_FLAMES, 11, 'inst_pyro_flames');
  octGeo.dispose();
  const sortKeys = 'x y z age rot seed modeFlag distSq'.split(' ');
  const sortScratch = Array.from({ length: maxPuffs }, () =>
    Object.assign(Object.fromEntries(sortKeys.map((k) => [k, 0])), {
      size: 1,
      heat: 1,
      alphaMul: 0.85,
      erosionScale: 0.92,
    })
  );
  return {
    pyroTextures,
    maxPuffs,
    sortScratch,
    continuous: createPyroContinuousState(),
    fbCoreBatch,
    fbShockBatch,
    fbPuffBatch,
    fbSparkBatch,
    fbFlameBatch,
    fbInsts: [fbCoreBatch.inst, fbShockBatch.inst, fbPuffBatch.inst],
    pyroExtraInsts: [fbSparkBatch.inst, fbFlameBatch.inst],
    activePreset: 'HIGH',
    quality: resolvePyroBudget('HIGH'),
  };
}

/**
 * Switches the pyro quality preset (`MOBILE..ULTRA`), updating `uFlowSinglePhase` and budget caps when changed.
 * @param {Record<string, any>} pyro
 * @param {string} [presetName='HIGH']
 * @returns {ReturnType<typeof resolvePyroBudget>}
 */
export function setPyroPreset(pyro, presetName = 'HIGH') {
  const key = String(presetName || 'HIGH').toUpperCase();
  if (pyro.activePreset === key) return pyro.quality;
  const quality = resolvePyroBudget(key);
  pyro.activePreset = key;
  pyro.quality = quality;
  if (pyro.fbPuffBatch?.uniforms?.uFlowSinglePhase)
    pyro.fbPuffBatch.uniforms.uFlowSinglePhase.value = quality.singlePhaseFlow ? 1.0 : 0.0;
  return quality;
}

/**
 * Emits a spark burst into `pyro.continuous` respecting `pyro.quality` budget.
 * @param {Record<string, any> | null | undefined} p
 * @param {{ x: number, y: number, z: number }} pos - World position in m.
 * @param {number} n - Nominal spark count.
 * @param {Record<string, any>} [o={}]
 * @returns {void}
 */
export const emitPyroSparks = (p, pos, n, o = {}) => emitSparkBurst(p?.continuous, pos, n, o, p?.quality);
/**
 * Emits a continuous smoke trail puff into `pyro.continuous` respecting `pyro.quality` budget.
 * @param {Record<string, any> | null | undefined} p
 * @param {{ x: number, y: number, z: number }} pos - World position in m.
 * @param {Record<string, any>} [o={}]
 * @returns {void}
 */
export const emitPyroSmoke = (p, pos, o = {}) => emitSmokeTrailPuff(p?.continuous, pos, o, p?.quality);
/**
 * Queues a single-frame continuous procedural flame into `pyro.continuous` respecting `pyro.quality` budget.
 * @param {Record<string, any> | null | undefined} p
 * @param {{ x: number, y: number, z: number }} pos - World base position in m.
 * @param {Record<string, any>} [o={}]
 * @returns {void}
 */
export const pushPyroFlame = (p, pos, o = {}) => pushContinuousFlame(p?.continuous, pos, o, p?.quality);
/**
 * Advances continuous sparks and smoke trails by `dt` s at corridor speed `ws` m/s above `wy` m.
 * @param {Record<string, any> | null | undefined} p
 * @param {number} dt - Delta time in s.
 * @param {number} [ws=30] - World scroll speed in m/s.
 * @param {number} [wy=0] - Water surface elevation in m.
 * @returns {void}
 */
export const stepPyroContinuous = (p, dt, ws = 30, wy = 0) => stepPyroContinuousState(p?.continuous, dt, ws, wy);
/**
 * Resets continuous sparks, smoke trails, and flame counts on `pyro.continuous`.
 * @param {Record<string, any> | null | undefined} p
 * @returns {void}
 */
export const resetPyroContinuous = (p) => resetPyroContinuousState(p?.continuous);

const _defaultCamPos = new THREE.Vector3(0, 12, 26);

function set3(arr, idx, x, y, z) {
  const o = idx * 3;
  arr[o] = x;
  arr[o + 1] = y;
  arr[o + 2] = z;
}

function set4(arr, idx, a, b, c, d) {
  const o = idx * 4;
  arr[o] = a;
  arr[o + 1] = b;
  arr[o + 2] = c;
  arr[o + 3] = d;
}

function uploadUnifiedBatch(batch) {
  const count = batch.inst.count;
  batch.inst.visible = count > 0;
  if (count <= 0) return;
  uploadInstancedAttrRange(batch.centerAttr, count, 3);
  uploadInstancedAttrRange(batch.metaAttr, count, 4);
  uploadInstancedAttrRange(batch.styleAttr, count, 4);
}

const PUFF_SORT_GAPS = [132, 57, 23, 10, 4, 1];

function sortPuffsBackToFront(list, count) {
  for (const gap of PUFF_SORT_GAPS) {
    if (gap >= count) continue;
    for (let i = gap; i < count; i++) {
      const key = list[i];
      let j = i - gap;
      while (j >= 0 && list[j].distSq < key.distSq) {
        list[j + gap] = list[j];
        j -= gap;
      }
      list[j + gap] = key;
    }
  }
}

const _topLights = [
  { str: 0, x: 0, y: 0, z: 0, rad: 0, pal: 0 },
  { str: 0, x: 0, y: 0, z: 0, rad: 0, pal: 0 },
];

function setLightSlot(slot, str, p, rad, pal) {
  slot.str = str;
  slot.x = p.x;
  slot.y = p.y;
  slot.z = p.z;
  slot.rad = rad;
  slot.pal = pal;
}

function considerExplosionLight(f, gs, u) {
  const pal = f.palette === 1 || f.palette === 2 ? f.palette : 0;
  const str = Math.exp(-u * 4.2) * Math.min(2.6, 0.75 + gs * 0.65);
  const rad = Math.max(8, gs * 10.5);
  const p = f.group.position;
  if (gs >= 3.2 && (f.age || 0) < 0.55) {
    const bwProg = clamp((f.age || 0) / 0.55, 0, 1);
    const bwStr = Math.pow(1 - bwProg, 1.45) * clamp((gs - 2.6) / 2.2, 0.55, 1.15);
    if (bwStr > SHARED_BLAST_WAVE_STATE.strength) {
      SHARED_BLAST_WAVE_STATE.active = true;
      SHARED_BLAST_WAVE_STATE.x = p.x;
      SHARED_BLAST_WAVE_STATE.y = p.y;
      SHARED_BLAST_WAVE_STATE.z = p.z;
      SHARED_BLAST_WAVE_STATE.progress = bwProg;
      SHARED_BLAST_WAVE_STATE.strength = bwStr;
    }
  }
  if (str > _topLights[0].str) {
    Object.assign(_topLights[1], _topLights[0]);
    setLightSlot(_topLights[0], str, p, rad, pal);
  } else if (str > _topLights[1].str) setLightSlot(_topLights[1], str, p, rad, pal);
}

function commitTopExplosionLights(uniforms, maxOceanLights = PYRO_MAX_LIGHTS) {
  const oceanCap = clamp(Math.floor(maxOceanLights), 0, PYRO_MAX_LIGHTS);
  for (let i = 0; i < PYRO_MAX_LIGHTS; i++) {
    const l = _topLights[i];
    const activeRad = l.str > 0.02 ? l.rad : 0;
    const [lr, lg, lb] = PALETTE_COLORS.lightRgb[l.pal] || PALETTE_COLORS.lightRgb[0];
    const [r, g, b] = [lr * l.str, lg * l.str, lb * l.str];
    uniforms.uLightPosRad.value[i].set(l.x, l.y, l.z, activeRad);
    uniforms.uLightCol.value[i].set(r, g, b);
    const allow = i < oceanCap;
    SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightPosRad.value[i].set(
      l.x,
      l.y,
      l.z,
      allow ? Math.min(24, activeRad * 1.25) : 0
    );
    SHARED_EXPLO_LIGHT_UNIFORMS.uExploLightCol.value[i].set(r * 0.55, g * 0.55, b * 0.55);
    SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploPosRad.value[i].set(
      l.x,
      l.y,
      l.z,
      allow ? Math.min(48, activeRad * 2.1) : 0
    );
    SHARED_SHIP_EXPLO_LIGHT_UNIFORMS.uShipExploCol.value[i].set(r * 1.25, g * 1.25, b * 1.25);
  }
}

function uploadPuffSortBuffer(batch, sortScratch, puffCount) {
  batch.inst.count = puffCount;
  batch.inst.visible = puffCount > 0;
  if (puffCount <= 0) return;
  for (let i = 0; i < puffCount; i++) {
    const it = sortScratch[i];
    set3(batch.centerArr, i, it.x, it.y, it.z);
    set4(batch.metaArr, i, it.size, it.age, it.rot, it.heat);
    set4(batch.styleArr, i, it.alphaMul, it.erosionScale, it.seed, it.modeFlag);
  }
  uploadUnifiedBatch(batch);
}

function writePuffSortEntry(dst, f, pf, pi, gs, ric, u, life, camPos, puffSizeMul) {
  const delay = pf.delay || 0;
  const px = f.group.position.x + pf.position.x * gs;
  const py = f.group.position.y + pf.position.y * gs;
  const pz = f.group.position.z + pf.position.z * gs;
  dst.x = px;
  dst.y = py;
  dst.z = pz;
  dst.size = (gs > 2.8 ? 2.8 + (gs - 2.8) * 0.52 : gs) * pf.scale * (ric ? 0.95 : puffSizeMul);
  dst.age = ric ? u : clamp((f.age - delay) / Math.max(0.05, life - delay), 0, 0.999);
  dst.rot = pf.rot || 0;
  dst.heat = ric ? 1.0 : (pf.heat ?? 0.92);
  dst.alphaMul = ric ? f.puffOpacity : (pf.alphaMul ?? 0.86);
  dst.erosionScale = pf.erosionScale ?? 0.92;
  dst.seed = pf.seed ?? (pi * 0.137) % 1;
  dst.modeFlag = ric ? 1.0 : f.palette === 1 ? 2.0 : f.palette === 2 ? 3.0 : 0.0;
  dst.distSq = (px - camPos.x) ** 2 + (py - camPos.y) ** 2 + (pz - camPos.z) ** 2;
}

const resolveBatchColor = (ric, pal, fallback, palList) =>
  !ric && (pal === 1 || pal === 2) ? palList[pal] : fallback;

function syncSingleFireball(f, pyro, colors, camPos, puffCount) {
  const { fbCoreBatch, fbShockBatch, sortScratch, maxPuffs, quality } = pyro;
  const gs = f.group.scale.x;
  const ric = Boolean(f.isRicochet);
  const pal = f.palette || 0;
  const life = Math.max(0.001, f.life || 0.85);
  const u = clamp((f.age || 0) / life, 0, 1);
  const p = f.group.position;
  if ((f.coreOpacity || 0) > 0.004) {
    const idx = fbCoreBatch.inst.count++;
    const c = resolveBatchColor(ric, pal, ric ? colors.ricCore : colors.fbCore, PALETTE_COLORS.core);
    set3(fbCoreBatch.centerArr, idx, p.x, p.y, p.z);
    set4(fbCoreBatch.metaArr, idx, gs * (f.coreScale || 1) * 1.28, u, f.coreOpacity, 0);
    set4(fbCoreBatch.styleArr, idx, c.r, c.g, c.b, 0);
  }
  if (!f.noShock && (f.shockOpacity || 0) > 0.004) {
    const idx = fbShockBatch.inst.count++;
    const c = resolveBatchColor(ric, pal, ric ? colors.ricShock : colors.fbShock, PALETTE_COLORS.shock);
    set3(fbShockBatch.centerArr, idx, p.x, p.y, p.z);
    set4(
      fbShockBatch.metaArr,
      idx,
      gs * (f.shockScale || 1) * 1.26,
      f.shockAge ?? clamp(u * 2.1, 0, 1),
      f.shockOpacity,
      0
    );
    set4(fbShockBatch.styleArr, idx, c.r, c.g, c.b, 0);
  }
  if (!ric) considerExplosionLight(f, gs, u);
  const cap = Math.min(maxPuffs, quality.maxRenderedPuffs ?? maxPuffs);
  let count = puffCount;
  for (let pi = 0, lim = Math.min(f.puffCount, quality.maxPuffsPerExplosion); pi < lim && count < cap; pi++) {
    const pf = f.puffs[pi];
    if (pf?.visible && f.age >= (pf.delay || 0))
      writePuffSortEntry(sortScratch[count++], f, pf, pi, gs, ric, u, life, camPos, quality.puffSizeMul);
  }
  return count;
}

function uploadSparkBatch(batch, sys, cap) {
  batch.inst.count = 0;
  if (!sys || sys.activeSparkCount <= 0) return (batch.inst.visible = false);
  let count = 0;
  for (let i = 0, lim = Math.min(sys.maxSparks, cap); i < sys.maxSparks && count < lim; i++) {
    const s = sys.sparks[i];
    if (!s.active) continue;
    set3(batch.centerArr, count, s.x, s.y, s.z);
    set4(batch.metaArr, count, s.length, clamp(s.age / Math.max(0.05, s.life), 0, 0.999), s.width, s.tempType);
    set4(batch.styleArr, count++, s.vx, s.vy, s.vz, 0);
  }
  batch.inst.count = count;
  uploadUnifiedBatch(batch);
}

function uploadFlameBatch(batch, sys, cap) {
  const count = sys ? Math.min(sys.flameCount, cap) : 0;
  batch.inst.count = count;
  if (count <= 0) return (batch.inst.visible = false);
  for (let i = 0; i < count; i++) {
    const fl = sys.flames[i];
    set3(batch.centerArr, i, fl.x, fl.y, fl.z);
    set4(batch.metaArr, i, fl.width, fl.height, fl.phase, fl.intensity);
    set4(batch.styleArr, i, fl.tiltX, fl.tiltZ, fl.heatTint, fl.alphaMul);
  }
  sys.flameCount = 0;
  uploadUnifiedBatch(batch);
}

/**
 * Updates `uSmokeTint` (cool-biased RGB multiplier) clamped to `[0.05, 0.95]`.
 * @param {Record<string, any> | null | undefined} pyro
 * @param {number} [brightness=0.4]
 * @returns {void}
 */
export function setPyroSmokeBrightness(pyro, brightness = 0.4) {
  const b = clamp(Number.isFinite(Number(brightness)) ? Number(brightness) : 0.4, 0.05, 0.95);
  pyro?.fbPuffBatch?.uniforms?.uSmokeTint?.value?.set(b, b * 1.025, b * 1.1);
}

/**
 * Updates `uSmokeOpacity` multiplier clamped to `[0.25, 1.4]`.
 * @param {Record<string, any> | null | undefined} pyro
 * @param {number} [opacity=1.0]
 * @returns {void}
 */
export function setPyroSmokeOpacity(pyro, opacity = 1.0) {
  const o = clamp(Number.isFinite(Number(opacity)) ? Number(opacity) : 1.0, 0.25, 1.4);
  if (pyro?.fbPuffBatch?.uniforms?.uSmokeOpacity) pyro.fbPuffBatch.uniforms.uSmokeOpacity.value = o;
}

/**
 * Packs active fireballs, ricochets, continuous trails, sparks, and flames into the 5 instanced GPU buffers,
 * sorts smoke puffs back-to-front via Shellsort (0-GC), and publishes top-2 explosion lights & blast wave state.
 * @param {Record<string, any>} pyro
 * @param {{ activeCount: number, activeIndices: Int16Array | Int32Array | number[], slots: Array<Record<string, any>> }} fireballPool
 * @param {Record<string, THREE.Color>} colors
 * @param {THREE.Camera | null} [camera=null]
 * @param {number} [waterY=0] - Water surface elevation in m.
 * @param {string | null} [presetName=null]
 * @param {number | null} [smokeBrightness=null]
 * @param {number | null} [smokeOpacity=null]
 * @returns {void}
 */
export function syncPyroBatches(
  pyro,
  fireballPool,
  colors,
  camera = null,
  waterY = 0,
  presetName = null,
  smokeBrightness = null,
  smokeOpacity = null
) {
  if (presetName) setPyroPreset(pyro, presetName);
  if (smokeBrightness !== null && smokeBrightness !== undefined) setPyroSmokeBrightness(pyro, smokeBrightness);
  if (smokeOpacity !== null && smokeOpacity !== undefined) setPyroSmokeOpacity(pyro, smokeOpacity);
  const { fbCoreBatch, fbShockBatch, fbPuffBatch, fbSparkBatch, fbFlameBatch, sortScratch, maxPuffs, continuous } =
    pyro;
  const quality = pyro.quality || resolvePyroBudget('HIGH');
  fbCoreBatch.inst.count = fbShockBatch.inst.count = fbPuffBatch.inst.count = 0;
  const camPos = camera?.position || _defaultCamPos;
  fbPuffBatch.uniforms.uWaterY.value = Number.isFinite(waterY) ? waterY : 0;
  _topLights[0].str = _topLights[1].str = SHARED_BLAST_WAVE_STATE.strength = 0;
  SHARED_BLAST_WAVE_STATE.active = false;

  let puffCount = 0;
  for (let i = 0; i < fireballPool.activeCount; i++) {
    const f = fireballPool.slots[fireballPool.activeIndices[i]];
    if (f.group.visible) puffCount = syncSingleFireball(f, pyro, colors, camPos, puffCount);
  }
  puffCount = appendTrailPuffsToSort(
    continuous,
    camPos,
    sortScratch,
    puffCount,
    Math.min(maxPuffs, quality.maxRenderedPuffs ?? maxPuffs),
    quality.puffSizeMul
  );
  commitTopExplosionLights(fbPuffBatch.uniforms, quality.maxOceanLights ?? PYRO_MAX_LIGHTS);
  if (puffCount > 1) sortPuffsBackToFront(sortScratch, puffCount);
  uploadPuffSortBuffer(fbPuffBatch, sortScratch, puffCount);
  uploadUnifiedBatch(fbCoreBatch);
  uploadUnifiedBatch(fbShockBatch);
  if (fbSparkBatch) uploadSparkBatch(fbSparkBatch, continuous, quality.maxSparks);
  if (fbFlameBatch) uploadFlameBatch(fbFlameBatch, continuous, quality.maxFlames);
}
