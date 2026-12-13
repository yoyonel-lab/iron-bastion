import * as THREE from 'three';
import { SUN_DIR } from '../core/math.js';
import { resolveSunMode } from '../core/settings.js';
import { resolveOceanGridTier } from '../core/gpuBudgets.js';
import { OCEAN_CLOUD_SHADOW_SPEC, resolveCloudMode } from '../core/cloudBudgets.js';
import { AMAZON_RIVER_SPEC } from '../core/waterSurface.js';
import { BIOME_LIGHTING_PALETTE } from './palette.js';
import { buildHorizonPanoramaTexture, createBiomeVistaRings } from './backdrop.js';
import {
  SHARED_WATER_UNIFORMS,
  syncWaterShaderUniforms,
  syncWaterSwellSettings,
  WATER_SWELL_GLSL,
} from './waterShaders.js';
import { SHARED_SPECULAR_AA_UNIFORMS, syncWaterlineUniforms } from './materials.js';
import { STATIC_SHADOW_FRAG_PARS, bindStaticShadowUniforms } from './staticShadows.js';
import {
  WATER_REFL_VERT_PARS,
  WATER_REFL_FRAG_PARS,
  WATER_SPECULAR_OCCLUSION_SPEC,
  bindWaterReflectionUniforms,
} from './waterReflections.js';
import { WATER_RIPPLE_FRAG_PARS, bindWaterRippleUniforms } from './waterPenetration.js';
import { EXPLO_LIGHT_FRAG_PARS, bindExploLightUniforms } from './pyroVfx.js';
import {
  SHARED_CLOUD_UNIFORMS,
  CLOUD_PANO_SKY_GLSL,
  OCEAN_CLOUD_SHADOW_FRAG_PARS,
  bindOceanCloudShadowUniforms,
} from './cloudSky.js';

function buildPeriodicGradTable(period) {
  const lut = new Float32Array(period * period * 2);
  for (let py = 0; py < period; py++) {
    for (let px = 0; px < period; px++) {
      const n = Math.sin(px * 127.1 + py * 311.7) * 43758.5453123;
      const ang = (n - Math.floor(n)) * Math.PI * 2;
      const off = (py * period + px) * 2;
      lut[off] = Math.cos(ang);
      lut[off + 1] = Math.sin(ang);
    }
  }
  return lut;
}

function buildAxisTable(size, period, offset = 0) {
  const i0 = new Int32Array(size);
  const i1 = new Int32Array(size);
  const f = new Float32Array(size);
  const u = new Float32Array(size);
  const isPow2 = (period & (period - 1)) === 0;
  for (let k = 0; k < size; k++) {
    const coord = (k / size) * period + offset;
    const ic = Math.floor(coord);
    const fc = coord - ic;
    const p0 = isPow2 ? ic & (period - 1) : ((ic % period) + period) % period;
    i0[k] = p0 * 2;
    i1[k] = (p0 + 1 === period ? 0 : p0 + 1) * 2;
    f[k] = fc;
    u[k] = fc * fc * (3 - 2 * fc);
  }
  return { i0, i1, f, u };
}

function samplePerlinRowVal(lut, row0, row1, xTab, x, fy, fy1, uy) {
  const fx = xTab.f[x];
  const ux = xTab.u[x];
  const x0 = xTab.i0[x];
  const x1 = xTab.i1[x];
  const fx1 = fx - 1;
  const d00 = lut[row0 + x0] * fx + lut[row0 + x0 + 1] * fy;
  const d10 = lut[row0 + x1] * fx1 + lut[row0 + x1 + 1] * fy;
  const d01 = lut[row1 + x0] * fx + lut[row1 + x0 + 1] * fy1;
  const d11 = lut[row1 + x1] * fx1 + lut[row1 + x1 + 1] * fy1;
  const nx0 = d00 + (d10 - d00) * ux;
  const val = (nx0 + (d01 + (d11 - d01) * ux - nx0) * uy) * 1.35 + 0.5;
  return val < 0 ? 0 : val > 1 ? 1 : val;
}

const CLOUD_OCTAVES = [4, 8, 16, 32, 64];
const clampByte = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0);

function accumulateCloudOctave(sumField, size, period, amp, lut) {
  const xTab = buildAxisTable(size, period);
  const yTab = buildAxisTable(size, period);
  const stride = period * 2;
  for (let y = 0; y < size; y++) {
    const r0 = (yTab.i0[y] >> 1) * stride;
    const r1 = (yTab.i1[y] >> 1) * stride;
    const fy = yTab.f[y];
    const uy = yTab.u[y];
    const outRow = y * size;
    for (let x = 0; x < size; x++) {
      const pn = samplePerlinRowVal(lut, r0, r1, xTab, x, fy, fy - 1, uy);
      sumField[outRow + x] += amp * (pn * 0.55 + (1 - Math.abs(pn * 2 - 1)) * 0.45);
    }
  }
}

function buildCloudNoiseTexture(size = 512) {
  const count = size * size;
  const sumField = new Float32Array(count);
  for (let o = 0; o < CLOUD_OCTAVES.length; o++) {
    accumulateCloudOctave(
      sumField,
      size,
      CLOUD_OCTAVES[o],
      0.52 * 0.49 ** o,
      buildPeriodicGradTable(CLOUD_OCTAVES[o])
    );
  }
  const wisp12 = buildPeriodicGradTable(12);
  const wisp24 = buildPeriodicGradTable(24);
  const x12 = buildAxisTable(size, 12);
  const y12 = buildAxisTable(size, 12);
  const x24 = buildAxisTable(size, 24, 0.3);
  const y24 = buildAxisTable(size, 24, 0.7);
  const data = new Uint8Array(count * 4);
  for (let y = 0; y < size; y++) {
    const r0a = (y12.i0[y] >> 1) * 24;
    const r1a = (y12.i1[y] >> 1) * 24;
    const r0b = (y24.i0[y] >> 1) * 48;
    const r1b = (y24.i1[y] >> 1) * 48;
    const srcRow = y * size;
    for (let x = 0; x < size; x++) {
      const wA = samplePerlinRowVal(wisp12, r0a, r1a, x12, x, y12.f[y], y12.f[y] - 1, y12.u[y]);
      const wB = samplePerlinRowVal(wisp24, r0b, r1b, x24, x, y24.f[y], y24.f[y] - 1, y24.u[y]);
      const idx = (srcRow + x) * 4;
      data[idx] = clampByte(sumField[srcRow + x]);
      data[idx + 1] = clampByte(wA * 0.65 + (1 - Math.abs(wB * 2 - 1)) * 0.35);
      data[idx + 2] = data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = tex.needsUpdate = true;
  return tex;
}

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

export function syncOceanMeshDetail(oceanMesh, preset = 'HIGH', gpuProfile = null) {
  if (!oceanMesh?.geometry) return false;
  if (oceanMesh.geometry.userData?.swellTier === resolveOceanGridTier(preset, gpuProfile).key) return false;
  const prevGeo = oceanMesh.geometry;
  oceanMesh.geometry = buildOceanSurfaceGeometry(preset, gpuProfile);
  prevGeo.dispose?.();
  return true;
}

export const SUN_OPTICS_SPEC = Object.freeze({
  radiusRad: 0.0215,
  coronaMinDot: 0.94,
  horizonMinY: -0.02,
  aaScale: 1.25,
  aaMin: 0.0011,
  aaMax: 0.02,
  hdrCap: 3.4,
});

const SKY_VERT = `precision highp float;uniform mat4 modelMatrix,viewMatrix,projectionMatrix;in vec3 position;out vec3 vWorldDir;void main(){vWorldDir=position;gl_Position=projectionMatrix*viewMatrix*(modelMatrix*vec4(position,1.0));}`;

const SKY_FRAG = `precision highp float;uniform float uTime,uScrollZ,uSunDiscScale,uCloudPanoReady,uCloudMode,uCloudDebug,uCloudDebugSplitPx,uBiomeMix,uJungleMix;uniform vec3 uSunDir;uniform sampler2D uCloudTex,uCloudPano,uHorizonTex;in vec3 vWorldDir;out vec4 outColor;
float hgPhase(float cT,float g){float r=(1.0-g)*inversesqrt(max(1.0+g*g-2.0*g*cT,1e-5));return r*r*r;}
vec4 sampleHorizonStrip(float u,float lv,float s){return texture(uHorizonTex,vec2(u,(s+clamp(lv,0.012,0.988))/3.0));}
float sampleCloudDensity(vec2 uv,float ms){return mix(texture(uCloudTex,uv).r,texture(uCloudTex,uv*1.75+vec2(ms,-ms*0.65)).g,0.22);}
vec4 evalCloudLayer(vec3 d,float sD,float alt,float sc,float sf,float sd){if(d.y<=0.015)return vec4(0.0);float t=alt/d.y;vec2 uv=(d.xz*t+vec2(uTime*(1.2+sf*2.0),-uScrollZ*sf))*sc+vec2(sd,sd*0.618);float m=uTime*0.0045,dn=sampleCloudDensity(uv,m),den=smoothstep(mix(0.45,0.56,uJungleMix),mix(0.72,0.80,uJungleMix),dn)*smoothstep(0.015,0.16,d.y)*exp(-t*0.0012);if(den<0.005)return vec4(0.0);float lit=clamp(0.54+(dn-sampleCloudDensity(uv+uSunDir.xz*0.022,m))*4.5+d.y*0.3,0.0,1.0);vec3 col=mix(mix(mix(vec3(0.24,0.31,0.45),vec3(0.46,0.34,0.30),uBiomeMix),vec3(0.55,0.72,0.90),uJungleMix),mix(mix(vec3(0.92,0.87,0.77),vec3(0.98,0.83,0.68),uBiomeMix),vec3(1.0),uJungleMix),lit);if(uSunDiscScale>0.001)col=min(col+vec3(1.0,0.88,0.68)*hgPhase(sD,0.84)*(1.0-den*0.72)*0.26*uSunDiscScale,vec3(1.02));return vec4(col,den*0.94);}
${CLOUD_PANO_SKY_GLSL}
void main(){vec3 dir=normalize(vWorldDir);float y=clamp(dir.y,-0.2,1.0),sunDot=max(dot(dir,uSunDir),0.0),effCM=(uCloudDebug>2.5&&gl_FragCoord.x<uCloudDebugSplitPx)?0.0:uCloudMode;vec3 sky,horizon;
if(effCM>0.5){vec3 z=mix(mix(vec3(0.008,0.085,0.38),vec3(0.015,0.075,0.28),uBiomeMix),vec3(0.005,0.075,0.44),uJungleMix),mS=mix(mix(vec3(0.035,0.24,0.64),vec3(0.08,0.22,0.46),uBiomeMix),vec3(0.02,0.22,0.72),uJungleMix);horizon=mix(mix(vec3(0.24,0.50,0.74),vec3(0.62,0.34,0.17),uBiomeMix),vec3(0.18,0.52,0.82),uJungleMix);sky=mix(mix(horizon,mS,smoothstep(0.0,0.26,max(y,0.0))),z,smoothstep(0.20,0.85,max(y,0.0)));float mie=hgPhase(sunDot,mix(mix(0.74,0.78,uBiomeMix),0.70,uJungleMix))*mix(mix(0.20,0.30,uBiomeMix),0.17,uJungleMix)+hgPhase(sunDot,0.935)*mix(mix(0.32,0.40,uBiomeMix),0.26,uJungleMix);sky=min(sky+mix(mix(vec3(1.0,0.76,0.42),vec3(1.0,0.62,0.28),uBiomeMix),vec3(1.0,0.90,0.66),uJungleMix)*mie,vec3(0.96));}
else{vec3 z=mix(mix(vec3(0.09, 0.29, 0.58),vec3(0.06, 0.25, 0.57),uBiomeMix),vec3(0.03, 0.26, 0.76),uJungleMix),mS=mix(mix(vec3(0.30, 0.54, 0.78),vec3(0.32, 0.53, 0.79),uBiomeMix),vec3(0.11, 0.49, 0.92),uJungleMix);horizon=mix(mix(vec3(0.58, 0.66, 0.77),vec3(0.84, 0.63, 0.46),uBiomeMix),vec3(0.44, 0.77, 0.98),uJungleMix);sky=mix(mix(horizon,mS,smoothstep(0.0,0.26,max(y,0.0))),z,smoothstep(0.20,0.85,max(y,0.0)));float mie=hgPhase(sunDot,mix(mix(0.72,0.77,uBiomeMix),0.67,uJungleMix))*mix(mix(0.32,0.42,uBiomeMix),0.26,uJungleMix)+hgPhase(sunDot,0.935)*mix(mix(0.36,0.44,uBiomeMix),0.30,uJungleMix);sky=min(sky+mix(mix(vec3(1.0, 0.74, 0.42),vec3(1.0, 0.65, 0.34),uBiomeMix),vec3(1.0, 0.92, 0.72),uJungleMix)*mie,vec3(0.96));}
float cTau=0.0,dFA=0.0,dMA=0.0,dCA=0.0,az=atan(dir.x,-dir.z)/6.2831853+0.5;
if(y>0.005){if(effCM>0.5&&uCloudPanoReady>0.5){if(effCM>1.5){vec4 c=evalHighCirrusCeiling(dir,sunDot);sky=mix(sky,c.rgb,c.a);cTau+=c.a*0.45;dCA=c.a;}if(y<0.42){vec4 fR=sampleCloudPanoBand(az+uTime*0.0009,(y+0.015)/0.41,1.0);float fA=fR.a*smoothstep(-0.01,0.03,y)*(1.0-smoothstep(0.36,0.415,y));if(fA>0.004){sky=mix(sky,gradeCloudPanoRgb(fR.rgb,fA,sunDot,y,0.0),fA*0.95);cTau+=fA*1.45;dFA=fA;}}if(y>0.05&&y<0.62){vec4 mR=sampleCloudPanoBand(az+uTime*0.0023+uScrollZ*0.000035+0.37,(y-0.06)/0.52,0.0);float mA=mR.a*smoothstep(0.06,0.14,y)*(1.0-smoothstep(0.52,0.60,y));if(mA>0.004){sky=mix(sky,gradeCloudPanoRgb(mR.rgb,mA,sunDot,y,1.0),mA*0.92);cTau+=mA*1.15;dMA=mA;}}}else{vec4 cH=evalCloudLayer(dir,sunDot,78.0,0.00135,0.36,0.17),cL=evalCloudLayer(dir,sunDot,42.0,0.00210,0.75,0.53);sky=mix(mix(sky,cH.rgb,cH.a),cL.rgb,cL.a);cTau=cH.a*1.15+cL.a*1.45;}}
else sky=mix(horizon,mix(mix(vec3(0.11, 0.24, 0.36),vec3(0.34, 0.23, 0.14),uBiomeMix),vec3(0.07, 0.22, 0.24),uJungleMix),smoothstep(0.0,-0.25,y));
float alpha=length(dir-uSunDir),aa=clamp(fwidth(alpha)*${SUN_OPTICS_SPEC.aaScale.toFixed(2)},${SUN_OPTICS_SPEC.aaMin.toFixed(4)},${SUN_OPTICS_SPEC.aaMax.toFixed(4)});
if(uSunDiscScale>0.001&&sunDot > ${SUN_OPTICS_SPEC.coronaMinDot.toFixed(2)}&&y>${SUN_OPTICS_SPEC.horizonMinY.toFixed(2)}){const float SR=${SUN_OPTICS_SPEC.radiusRad.toFixed(4)};float sunDisc=1.0-smoothstep(SR-aa,SR+aa,alpha),rN=clamp(alpha/SR,0.0,1.0);vec3 limbDark=vec3(1.0)-vec3(0.36,0.56,0.78)*(1.0-pow(max(sqrt(max(0.0,1.0-rN*rN)),1e-4),0.65)),sT=mix(mix(vec3(1.0,0.96,0.86),vec3(1.0,0.88,0.68),uBiomeMix),vec3(1.0,0.99,0.94),uJungleMix),cT=mix(mix(vec3(1.0,0.78,0.44),vec3(1.0,0.68,0.32),uBiomeMix),vec3(1.0,0.92,0.70),uJungleMix);sky=min(sky+(sT*limbDark*(sunDisc*2.95)+cT*((hgPhase(sunDot,0.988)*0.76+hgPhase(sunDot,0.962)*0.30)*0.72))*clamp(exp(-cTau*0.85),0.24,1.0)*smoothstep(-0.02,0.03,y)*uSunDiscScale,vec3(${SUN_OPTICS_SPEC.hdrCap.toFixed(2)}));}
if(y>-0.04&&y<0.29){float uP=fract(az),lv=clamp((y+0.03)/0.31,0.0,1.0);vec4 p=uJungleMix>=0.999?sampleHorizonStrip(uP,lv,2.0):(uBiomeMix>=0.999&&uJungleMix<=0.001?sampleHorizonStrip(uP,lv,1.0):(uBiomeMix<=0.001&&uJungleMix<=0.001?sampleHorizonStrip(uP,lv,0.0):mix(mix(sampleHorizonStrip(uP,lv,0.0),sampleHorizonStrip(uP,lv,1.0),uBiomeMix),sampleHorizonStrip(uP,lv,2.0),uJungleMix)));sky=mix(sky,p.rgb,p.a);}
if(uCloudDebug>0.5&&uCloudDebug<1.5){vec3 dc=mix(mix(mix(mix(vec3(0.04,0.07,0.14),vec3(0.09,0.15,0.26),smoothstep(0.0,0.6,max(y,0.0))),vec3(0.68,0.45,0.98),dCA*0.9),vec3(0.22,0.78,0.98),dFA*0.92),vec3(0.98,0.76,0.24),dMA*0.92);float sD=min(az,1.0-az),sF=max(fwidth(sD),0.00025),yF=max(fwidth(y),0.0005),bD=step(0.42,fract(az*96.0));dc=mix(dc,vec3(0.20,0.96,0.58),(1.0-smoothstep(sF*0.55,sF*1.55,sD))*step(0.42,fract(y*32.0))*0.55);sky=mix(dc,vec3(0.95,0.98,1.00),max((1.0-smoothstep(yF*0.55,yF*1.55,abs(y)))*bD*0.50,(1.0-smoothstep(yF*0.55,yF*1.55,abs(y-0.41)))*bD*0.38));}else if(uCloudDebug>2.5&&abs(gl_FragCoord.x-uCloudDebugSplitPx)<1.5)sky=vec3(0.22,0.85,1.00);
outColor=vec4(sky,1.0);}`;

const OCEAN_VERT_COMMON = `#include <common>
uniform float uScrollZ,uSwellTime,uSwellHeight,uBiomeMix,uJungleMix;varying vec3 vOceanWorldPos;varying vec2 vOceanSwellSlope,vOceanSwellMeta;
${WATER_REFL_VERT_PARS}
${WATER_SWELL_GLSL}`;

const OCEAN_VERT_BEGIN = `#include <begin_vertex>
vec3 _oceanBaseWp=(modelMatrix*vec4(transformed,1.0)).xyz;WaterSwellSample _oceanSwell=evalWaterSwell(_oceanBaseWp.x,_oceanBaseWp.z,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight);transformed+=vec3(_oceanSwell.offset.x,-_oceanSwell.offset.z,_oceanSwell.offset.y);vOceanSwellSlope=_oceanSwell.slope;vOceanSwellMeta=vec2(_oceanSwell.offset.y,_oceanSwell.crest);`;

const OCEAN_VERT_WORLD = `#include <worldpos_vertex>
vOceanWorldPos=(modelMatrix*vec4(transformed,1.0)).xyz;vOceanReflClip=uWaterReflMatrix*vec4(_oceanBaseWp.x,_oceanBaseWp.y+_oceanSwell.offset.y*0.25,_oceanBaseWp.z,1.0);`;

const OCEAN_FRAG_COMMON = `#include <common>
uniform float uTime,uScrollZ,uSwellTime,uSwellHeight,uSwellFoam,uWaterShadowStrength,uWaterQuality,uBiomeMix,uJungleMix,uSpecularAA,uSpecularAaDebug,uSpecularAaSplitPx;uniform vec3 uSunDir;uniform sampler2D uWaveNorm,uFoamTex;varying vec3 vOceanWorldPos;varying vec2 vOceanSwellSlope,vOceanSwellMeta;vec3 wnCachedOcean;float oceanSolidShadowCached,oceanStaticShadowCached,oceanSunSpecVisCached,oceanCloudCovCached,oceanCloudShadowCached;
${STATIC_SHADOW_FRAG_PARS}
${WATER_REFL_FRAG_PARS}
WaterPlanarSample planarReflCached;
${WATER_RIPPLE_FRAG_PARS}
${EXPLO_LIGHT_FRAG_PARS}
${OCEAN_CLOUD_SHADOW_FRAG_PARS}
vec3 getOceanWorldNormal(){float zW=vOceanWorldPos.z-uScrollZ;vec3 nA=texture2D(uWaveNorm,vec2(vOceanWorldPos.x*0.042+uSwellTime*0.035,zW*0.042-uSwellTime*0.055)).xyz*2.0-1.0,nB=texture2D(uWaveNorm,vec2(vOceanWorldPos.x*-0.068-uSwellTime*0.028,zW*0.068+uSwellTime*0.042)).xyz*2.0-1.0;float wA=mix(0.46,0.20,uJungleMix);vec2 rp=evalWaterRipplesSlope(vOceanWorldPos.x,zW),ms=-vOceanSwellSlope*(mix(1.55,1.35,uBiomeMix)*(1.0-uJungleMix));return normalize(vec3((nA.x+nB.x)*wA+ms.x+rp.x,1.0,(nA.y+nB.y)*wA+ms.y+rp.y));}`;

const OCEAN_FRAG_LIGHTS = `#include <lights_physical_fragment>
if((uSpecularAaDebug>1.5)?(gl_FragCoord.x<uSpecularAaSplitPx):(uSpecularAA>0.5||uSpecularAaDebug>0.5)){vec3 _dx=dFdx(normal),_dy=dFdy(normal);material.roughness=clamp(sqrt(material.roughness*material.roughness+min(max(dot(_dx,_dx),dot(_dy,_dy))*0.35,0.18)),0.0525,1.0);}`;

const OCEAN_FRAG_AO = `float _oFD=length(cameraPosition-vOceanWorldPos),_wSh=clamp(uWaterShadowStrength,0.0,1.0),_oSR=evalStaticShadowFactor(vOceanWorldPos,vec3(0.0,1.0,0.0),_oFD),_oSS=evalDirectSunVisibility(_oSR),_eCS=uCloudShadowStrength*_wSh;oceanSolidShadowCached=mix(1.0,_oSR,_wSh);oceanCloudCovCached=evalOceanCloudShadowCoverage(vOceanWorldPos,uScrollZ,uTime,uSunDir,uBiomeMix,uJungleMix);oceanCloudShadowCached=(_eCS<=0.001||(uCloudDebug>2.5&&gl_FragCoord.x<uCloudDebugSplitPx))?1.0:(1.0-oceanCloudCovCached*_eCS);oceanStaticShadowCached=oceanSolidShadowCached*oceanCloudShadowCached;planarReflCached=evalWaterPlanarReflection(wnCachedOcean,max(cameraPosition.y-uWaterReflMeta.x,0.0),uBiomeMix,uJungleMix);float _oPS=evalWaterPlanarSunOcclusion(planarReflCached);oceanSunSpecVisCached=_oSS*oceanCloudShadowCached*_oPS;reflectedLight.directDiffuse*=oceanStaticShadowCached;reflectedLight.directSpecular*=oceanSunSpecVisCached;reflectedLight.indirectSpecular*=mix(${WATER_SPECULAR_OCCLUSION_SPEC.shadowIndirectFloor.toFixed(2)},1.0,_oSS*_oPS);
#include <aomap_fragment>`;

const OCEAN_FRAG_DITHER = `vec3 wnG=wnCachedOcean,Vg=normalize(cameraPosition-vOceanWorldPos),Lg=normalize(uSunDir),Hg=normalize(Lg+Vg);float NdotHg=max(dot(wnG,Hg),0.0),_oSV=0.0;if((uSpecularAaDebug>1.5)?(gl_FragCoord.x<uSpecularAaSplitPx):(uSpecularAA>0.5||uSpecularAaDebug>0.5)){vec3 _dx=dFdx(wnG),_dy=dFdy(wnG);_oSV=min(max(dot(_dx,_dx),dot(_dy,_dy))*0.35,0.16);}
float a2=0.055*0.055+_oSV,dn=NdotHg*NdotHg*(a2-1.0)+1.0,ggx=a2/(3.1415926*dn*dn+1e-5),sparkle=clamp(ggx*0.028,0.0,0.92)*oceanSunSpecVisCached,ndotv=max(dot(wnG,Vg),0.0),fres=pow(1.0-ndotv,4.0),physF=evalWaterFresnel(ndotv,mix(0.42,0.64,uBiomeMix)),sH=vOceanSwellMeta.x,sAct=clamp(1.0-uJungleMix,0.0,1.0)*clamp(uSwellHeight,0.0,1.0);
WaterPlanarSample pR=planarReflCached;vec3 wSss=evalWaterWaveSss(wnG,Vg,Lg,uBiomeMix,uJungleMix,oceanStaticShadowCached)*(1.0+smoothstep(0.05,0.42,sH)*0.82*sAct),rT=vec3(0.42,0.29,0.16)*mix(${OCEAN_CLOUD_SHADOW_SPEC.solidRiverFloor.toFixed(2)},1.0,oceanSolidShadowCached),oSB=gl_FragColor.rgb*mix(${OCEAN_CLOUD_SHADOW_SPEC.solidShadowBaseFloor.toFixed(2)},1.0,oceanSolidShadowCached),bW=mix(oSB,rT*0.72+oSB*0.35,uBiomeMix);
if(sAct>0.001){float fL=clamp(dot(normalize(vec3(-vOceanSwellSlope.x*1.55,1.0,-vOceanSwellSlope.y*1.55)),Lg)*0.55+0.55,0.76,1.18),tR=mix(0.79,1.14,smoothstep(-0.44,0.44,sH))*mix(1.0,fL,0.50);bW=bW*mix(1.0,tR<1.0?mix(1.0,tR,_wSh):tR,sAct)+mix(vec3(0.014,0.088,0.110),vec3(0.055,0.048,0.022),uBiomeMix)*smoothstep(0.09,0.46,sH)*sAct*oceanStaticShadowCached;}
if(pR.edge>0.001)bW=mix(bW,pR.rgb*mix(vec3(0.84,0.93,1.00),vec3(0.86,0.76,0.64),uBiomeMix)*mix(${OCEAN_CLOUD_SHADOW_SPEC.planarReflFloor.toFixed(2)},1.0,oceanCloudShadowCached),evalWaterPlanarWeight(physF,mix(0.72,0.62,uBiomeMix),wnG,uBiomeMix,pR));
bW*=mix(${OCEAN_CLOUD_SHADOW_SPEC.baseTintFloor.toFixed(2)},1.0,oceanCloudShadowCached);
if(sAct>0.001&&uSwellFoam>0.004){const float TPI=6.2831853,DR=0.30;const vec2 W=vec2(0.24,0.9708),C=vec2(-0.9708,0.24),CS=vec2(11.0,10.5),LS=vec2(0.11,0.018),FS=vec2(0.44,0.52),MF=vec2(0.022,0.055);float wcD=1.0-smoothstep(75.0,185.0,_oFD);vec2 lWf=vec2(dot(vOceanWorldPos.xz,C),dot(vOceanWorldPos.xz,W)),dWX=dFdx(lWf),dWY=dFdy(lWf);if(wcD>0.004){vec2 wXZ=vec2(vOceanWorldPos.x,vOceanWorldPos.z-uScrollZ);float pA=dot(wXZ,W)-uSwellTime*DR,pC=dot(wXZ,C),mn=sin(mod(dot(lWf,MF),TPI)-mod(uScrollZ*dot(vec2(C.y,W.y),MF)+uSwellTime*(DR*MF.y),TPI))*0.24;vec2 lO=vec2(fract(uScrollZ*C.y*LS.x),fract(uScrollZ*W.y*LS.y+uSwellTime*DR*LS.y)),fO=vec2(fract(uScrollZ*C.y*FS.x),fract(uScrollZ*W.y*FS.y+uSwellTime*(DR*FS.y+0.012)));vec4 fL=textureGrad(uFoamTex,lWf*LS-lO+vec2(mn+dot(vOceanSwellSlope,C)*0.26,dot(vOceanSwellSlope,W)*0.07),dWX*LS,dWY*LS),fF=textureGrad(uFoamTex,lWf*FS-fO+wnG.xz*0.14,dWX*FS,dWY*FS);float fQ=mix(0.78,1.0,uWaterQuality)*uSwellFoam;vec2 cU=vec2(pC,pA)/CS,cf=fract(cU);vec4 p4=fract(mod(floor(cU),256.0).xyxy*vec4(0.1031,0.1030,0.0973,0.1099));p4+=dot(p4,p4.wzxy+33.33);vec4 h4=fract((p4.xxyz+p4.yzzw)*p4.zywx);float sOn=step(mix(0.18,0.08,uBiomeMix),h4.x),cyc=fract(uSwellTime/(9.0+h4.z*5.0)+h4.w),stA=sOn*smoothstep(0.0,0.055,cyc)*(1.0-smoothstep(0.14,0.30,cyc)),dT=clamp(1.0-smoothstep(0.14,0.68,cyc),0.0,1.0),stB=sOn*smoothstep(0.03,0.11,cyc)*dT*(0.65+0.35*dT),aS=1.0+smoothstep(0.10,0.65,cyc)*0.28,wR=(1.85+h4.z*1.15)*aS,aL=0.0,dR=0.0;vec2 dM=(cf-vec2(0.26+h4.x*0.48,0.26+h4.y*0.48))*CS;if((stA+stB)>0.004&&abs(dM.x)<(wR*1.35+1.1)&&dM.y<1.35&&dM.y>(-(1.85+h4.w*1.1)*aS-1.1)){stA*=mix(0.74,1.22,smoothstep(-0.20,0.30,sH));float cY=dM.y+sin(dM.x*0.75+h4.y*TPI)*0.34-dM.x*dM.x*0.045+(fF.b-0.5)*1.15+wnG.z*0.55,wX=dM.x+(fL.b-0.5)*1.10+wnG.x*0.45,lR=(cY>0.0?(0.28+h4.w*0.16):(1.10+h4.w*0.72))*aS,sD=length(vec2(wX/wR,cY/lR))+(0.52-fF.b)*0.85+(0.50-fL.b)*0.62+(0.50-fF.g)*0.42;vec2 eD=min(cf,1.0-cf);float eG=smoothstep(0.0,0.07,min(eD.x,eD.y)),lF=(1.0-smoothstep(0.18,0.78,sD+max(-cY,0.0)*0.58))*eG,rF=(1.0-smoothstep(0.24,0.96,sD))*eG,pF=(1.0-smoothstep(0.18,1.15,sD-0.10))*eG,pM=clamp((stA*0.80+stB*0.96)*pF*smoothstep(0.18,0.78,fF.b*0.65+fL.b*0.45)*wcD*sAct*fQ,0.0,0.74);bW=mix(bW,mix(vec3(0.09,0.50,0.60),vec3(0.56,0.43,0.26),uBiomeMix)*mix(0.52,1.14,oceanStaticShadowCached)*(0.88+0.32*smoothstep(0.0,0.40,sH)),pM*mix(0.68,0.46,uBiomeMix));aL=stA*lF*mix(smoothstep(0.24,0.72,fF.g*0.74+fF.r*0.34),1.0,lF*0.34)*mix(0.95,0.80,uBiomeMix);float dTh=mix(0.24,0.52,smoothstep(0.12,0.64,cyc));dR=stB*rF*smoothstep(dTh,dTh+0.34,fF.g*0.54+fF.r*0.46+fL.r*0.22)*mix(0.74,0.68,uBiomeMix);}float wR2=smoothstep(0.50,0.84,fL.b*0.74+fL.g*0.30)*smoothstep(0.40,0.78,fL.r*0.62+fF.r*0.38)*mix(0.42,1.0,smoothstep(-0.20,0.32,sH))*mix(0.30,0.32,uBiomeMix),wcM=clamp((aL+dR+wR2)*wcD*sAct*fQ,0.0,0.90);if(wcM>0.004){float fS=clamp(dot(normalize(vec3(-vOceanSwellSlope.x*1.4+wnG.x*0.45,1.0,-vOceanSwellSlope.y*1.4+wnG.z*0.45)),Lg)*0.62+0.42+(fF.g-0.50)*0.28,0.24,1.12);vec3 fC=mix(mix(vec3(0.48,0.66,0.78),vec3(0.62,0.54,0.44),uBiomeMix),mix(vec3(0.98,1.01,1.03),vec3(0.96,0.91,0.81),uBiomeMix),smoothstep(0.32,0.96,fS*oceanStaticShadowCached)),lT=mix(vec3(0.70,0.89,0.96),vec3(0.84,0.77,0.66),uBiomeMix)*mix(0.55,1.0,oceanStaticShadowCached);bW=mix(bW,mix(lT,fC,clamp(aL*1.5+dR*0.65,0.0,1.0)),wcM);sparkle*=(1.0-wcM*0.78);fres*=(1.0-wcM*0.62);}}}
float jLM=0.0;
if(uJungleMix>0.001){float zW=vOceanWorldPos.z-uScrollZ,rC=sin(zW*${AMAZON_RIVER_SPEC.sinFreq})*${AMAZON_RIVER_SPEC.sinAmp.toFixed(1)}+cos(zW*${AMAZON_RIVER_SPEC.cosFreq})*${AMAZON_RIVER_SPEC.cosAmp.toFixed(1)},rHW=${AMAZON_RIVER_SPEC.baseHalfW.toFixed(1)}+${AMAZON_RIVER_SPEC.widthAmp.toFixed(1)}*sin(zW*${AMAZON_RIVER_SPEC.widthFreq}),bD=abs(vOceanWorldPos.x-rC),lM=smoothstep(rHW-1.1,rHW+2.2,bD),mR=exp(-pow((bD-rHW)/2.2,2.0));jLM=lM*uJungleMix;vec3 rD=normalize(reflect(-Vg,wnG));float ry=clamp(rD.y,0.0,1.0);vec3 rSky=mix(mix(vec3(0.42,0.76,0.98),vec3(0.11,0.50,0.92),smoothstep(0.0,0.28,ry)),vec3(0.04,0.28,0.76),smoothstep(0.22,0.82,ry))+vec3(0.26,0.28,0.30)*smoothstep(0.56,0.88,sin(rD.x*7.5+uTime*0.12)*cos(rD.z*5.0-uScrollZ*0.008)*0.5+0.5)*smoothstep(0.08,0.45,ry);float cE=clamp(0.07+(smoothstep(3.0,16.0,bD)+smoothstep(0.22,0.88,abs(rD.x))*0.65)*0.26+0.05*sin(zW*0.12+vOceanWorldPos.x*0.16)+0.025*cos(zW*0.29-vOceanWorldPos.x*0.21),0.03,0.48);vec3 rEnv=mix(rSky,mix(vec3(0.06,0.30,0.10),vec3(0.32,0.62,0.16),0.5+0.5*sin(zW*0.23+vOceanWorldPos.x*0.35+wnG.x*4.0)),(1.0-smoothstep(cE-0.025,cE+0.025,ry))*0.94);if(pR.edge>0.001)rEnv=mix(rEnv,pR.rgb*vec3(0.86,0.92,0.84),pR.edge*0.88);vec3 rCol=mix(mix(vec3(0.05,0.14,0.12),vec3(0.26,0.19,0.10),mR*0.68),rEnv,clamp(max(clamp(evalWaterFresnel(ndotv,0.50)*0.82+0.04,0.04,0.38),mix(0.0,mix(0.06,0.34,pR.clarity),pR.objMask*pR.edge)),0.04,0.48));float cA=sin(vOceanWorldPos.x*0.18+sin(zW*0.11)*1.4)*cos(zW*0.15),cB=sin(vOceanWorldPos.x*0.48-zW*0.41)*0.5+0.5,gB=sin(vOceanWorldPos.x*2.1+zW*1.7)*cos(vOceanWorldPos.x*1.3-zW*2.4)*0.5+0.5,eP=smoothstep(0.36,0.82,sin(vOceanWorldPos.x*0.13+0.6-zW*0.09)*cos(zW*0.12+vOceanWorldPos.x*0.07)*0.5+0.5),sN=sin(zW*0.42+vOceanWorldPos.x*0.65)*0.35+cos(zW*0.85-vOceanWorldPos.x*0.50)*0.18,wB=(1.0-smoothstep(rHW+0.1,rHW+3.2,bD+sN))*smoothstep(rHW-1.3,rHW+0.3,bD+sN);vec3 soil=vec3(0.45,0.31,0.16),lC=mix(mix(mix(mix(vec3(0.09,0.26,0.09),vec3(0.30,0.56,0.14),clamp(0.45+0.28*cA+0.18*cB+0.16*gB,0.0,1.0)),vec3(0.40,0.66,0.19),smoothstep(rHW+14.0,rHW+1.0,bD)*0.62),soil,eP*0.42+wnG.x*0.12),soil*1.04,mR*0.72);lC=mix(lC*mix(1.0,0.62,wB),rEnv*0.92,wB*clamp(0.14+0.24*evalWaterFresnel(ndotv,0.28),0.0,0.32));bW=mix(bW,mix(rCol,lC,lM)*mix(${OCEAN_CLOUD_SHADOW_SPEC.solidJungleFloor.toFixed(2)},1.0,oceanSolidShadowCached)*mix(${OCEAN_CLOUD_SHADOW_SPEC.baseTintFloor.toFixed(2)},1.0,oceanCloudShadowCached),uJungleMix);sparkle*=(1.0-jLM);fres*=(1.0-jLM);}
gl_FragColor.rgb=bW+wSss*(1.0-jLM)+mix(mix(vec3(1.0,0.72,0.32),vec3(1.0,0.78,0.46),uBiomeMix),vec3(1.0,0.94,0.76),uJungleMix)*(sparkle+fres*pow(max(dot(Lg,-Vg),0.0),6.0)*0.25*oceanSunSpecVisCached)+evalExploSurfaceLight(vOceanWorldPos,wnG,Vg,jLM);
if(uWaterReflMeta.y>0.5)gl_FragColor.rgb=mix(pR.rgb,gl_FragColor.rgb,jLM);
else if(uWaterPenDebug>0.5){vec3 _pDC=evalWaterPenDebugColor(vOceanWorldPos.x,vOceanWorldPos.z-uScrollZ);
#if defined(USE_FOG) && !defined(FOG_EXP2)
_pDC=mix(_pDC,fogColor,smoothstep(fogNear,fogFar,vFogDepth)*0.90);
#endif
gl_FragColor.rgb=mix(_pDC,gl_FragColor.rgb,jLM);}
if(uSpecularAaDebug>0.5&&uSpecularAaDebug<1.5){float _ov=clamp(_oSV/0.16,0.0,1.0);gl_FragColor.rgb=mix(mix(vec3(0.04,0.07,0.14),vec3(0.06,0.78,0.94),clamp(_ov*2.0,0.0,1.0)),mix(vec3(0.98,0.84,0.12),vec3(1.0,0.18,0.12),clamp((_ov-0.5)*2.0,0.0,1.0)),step(0.5,_ov));}else if(uStaticShadowParams.w>0.5||uStaticShadowDebugOpt.x>0.5)gl_FragColor.rgb=evalStaticShadowDebugColor(vOceanWorldPos,oceanStaticShadowCached);else if(uStaticShadowDebugOpt.w>0.5)gl_FragColor.rgb=evalWaterRoleDebugColor(gl_FragColor.rgb,oceanStaticShadowCached);
if(uCloudDebug>0.5&&uCloudDebug<1.5)gl_FragColor.rgb*=0.35;else if(uCloudDebug>1.5&&uCloudDebug<2.5)gl_FragColor.rgb=mix(evalOceanCloudShadowDebugColor(oceanCloudCovCached,uCloudShadowStrength*_wSh),gl_FragColor.rgb,jLM);else if(uCloudDebug>2.5&&abs(gl_FragCoord.x-uCloudDebugSplitPx)<1.5)gl_FragColor.rgb=vec3(0.22,0.85,1.00);
#include <dithering_fragment>`;

const PMREM_BIOME_GROUND = Object.freeze({ 1: 0x1c425c, 2: 0x7a482c, 3: 0x1e4020 });
const resolvePmremBiome = (cur, canyonMix, jungleMix) => {
  if (jungleMix >= (cur === 3 ? 0.45 : 0.55)) return 3;
  if (canyonMix >= (cur === 2 ? 0.45 : 0.55)) return 2;
  return 1;
};

function bakePmremEnvironment(
  scene,
  renderer,
  skyMat,
  skyUniforms,
  settings,
  useCompactPmrem,
  biomeId = 1,
  prevEnvRT = null
) {
  const prevCloudMode = SHARED_CLOUD_UNIFORMS.uCloudMode.value;
  const prevBiomeMix = skyUniforms.uBiomeMix.value;
  const prevJungleMix = skyUniforms.uJungleMix.value;
  const prevSunDisc = skyUniforms.uSunDiscScale.value;
  SHARED_CLOUD_UNIFORMS.uCloudMode.value = 0.0;
  skyUniforms.uBiomeMix.value = biomeId === 2 ? 1.0 : 0.0;
  skyUniforms.uJungleMix.value = biomeId === 3 ? 1.0 : 0.0;
  skyUniforms.uSunDiscScale.value = 1.4;
  const pmremGen = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envDomeGeo = new THREE.SphereGeometry(80, 16, 12);
  const envSeaGeo = new THREE.PlaneGeometry(200, 200);
  const envSeaMat = new THREE.MeshBasicMaterial({ color: PMREM_BIOME_GROUND[biomeId] ?? 0x1c425c });
  const envSea = new THREE.Mesh(envSeaGeo, envSeaMat);
  envSea.rotation.x = -Math.PI / 2;
  envSea.position.y = -2;
  envScene.add(new THREE.Mesh(envDomeGeo, skyMat), envSea);
  let envRT;
  if (useCompactPmrem) {
    const cubeRT = new THREE.WebGLCubeRenderTarget(64, { type: THREE.HalfFloatType });
    new THREE.CubeCamera(0.1, 120, cubeRT).update(renderer, envScene);
    envRT = pmremGen.fromCubemap(cubeRT.texture);
    cubeRT.dispose();
  } else envRT = pmremGen.fromScene(envScene, 0.015);
  scene.environment = envRT.texture;
  scene.environmentIntensity = settings.ibl;
  prevEnvRT?.dispose?.();
  for (const r of [envDomeGeo, envSeaGeo, envSeaMat, pmremGen]) r.dispose();
  SHARED_CLOUD_UNIFORMS.uCloudMode.value = prevCloudMode;
  skyUniforms.uBiomeMix.value = prevBiomeMix;
  skyUniforms.uJungleMix.value = prevJungleMix;
  skyUniforms.uSunDiscScale.value = prevSunDisc;
  return envRT;
}

export function createEnvironment(
  scene,
  renderer,
  textures,
  settings,
  gpuProfile = null,
  { deferBiomeStrips = false, onPmremBake = null } = {}
) {
  const isMobile = settings?.preset === 'MOBILE';
  const useCompactPmrem = isMobile || (gpuProfile?.policy?.pmremSize ?? 256) <= 64;
  const cloudTex = buildCloudNoiseTexture(isMobile ? 128 : resolveCloudMode(settings) >= 2 ? 256 : 512);
  const horizonTex = buildHorizonPanoramaTexture(isMobile ? 512 : 1024, isMobile ? 64 : 128, { deferBiomeStrips });
  let vistaBackdrop = null;

  const hydrateHorizonStrips = (strip, part = 'all') => {
    const isOne = strip === 1 || strip === 2;
    const texDid =
      (part === 'all' || part === 'tex') &&
      Boolean(isOne ? horizonTex.userData?.hydrateStrip?.(strip) : horizonTex.userData?.hydrateStrips?.());
    const ringDid =
      (part === 'all' || part === 'ring') &&
      Boolean(isOne ? vistaBackdrop?.hydrateRing?.(strip) : vistaBackdrop?.hydrateRings?.());
    return texDid || ringDid;
  };

  const skyUniforms = {
    uTime: { value: 0 },
    uScrollZ: { value: 0 },
    uSunDir: { value: SUN_DIR.clone() },
    uSunDiscScale: { value: 0 },
    uCloudTex: { value: cloudTex },
    uCloudPano: SHARED_CLOUD_UNIFORMS.uCloudPano,
    uCloudPanoReady: SHARED_CLOUD_UNIFORMS.uCloudPanoReady,
    uCloudMode: SHARED_CLOUD_UNIFORMS.uCloudMode,
    uCloudDebug: SHARED_CLOUD_UNIFORMS.uCloudDebug,
    uCloudDebugSplitPx: SHARED_CLOUD_UNIFORMS.uCloudDebugSplitPx,
    uHorizonTex: { value: horizonTex },
    uBiomeMix: { value: 0 },
    uJungleMix: { value: 0 },
  };
  const skyMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: false,
    uniforms: skyUniforms,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
  });
  skyMat.customProgramCacheKey = () => 'sky-dome-360-v3';
  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(520, 24, 16), skyMat);
  skyDome.renderOrder = 50;
  skyDome.matrixAutoUpdate = false;
  skyDome.updateMatrix();
  scene.add(skyDome);

  let activePmremBiome = 1;
  let activeEnvRT = bakePmremEnvironment(scene, renderer, skyMat, skyUniforms, settings, useCompactPmrem, 1, null);
  skyUniforms.uSunDiscScale.value = resolveSunMode(settings) >= 1 ? 1.0 : 0.0;

  const sunLight = new THREE.DirectionalLight(0xffcf94, 2.4);
  sunLight.position.copy(SUN_DIR).multiplyScalar(140);
  sunLight.castShadow = false;
  sunLight.shadow.mapSize.set(1024, 1024);
  Object.assign(sunLight.shadow.camera, { near: 20, far: 260, left: -45, right: 45, top: 35, bottom: -35 });
  sunLight.shadow.bias = -0.0008;
  const hemiLight = new THREE.HemisphereLight(0x8bb6e0, 0x223a4e, 0.55);
  scene.add(sunLight, hemiLight);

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
    Object.assign(shader.uniforms, oceanUniforms, SHARED_SPECULAR_AA_UNIFORMS);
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
  oceanMesh.receiveShadow = true;
  oceanMesh.renderOrder = 10;
  oceanMesh.matrixAutoUpdate = false;
  oceanMesh.updateMatrix();
  scene.add(oceanMesh);

  vistaBackdrop = createBiomeVistaRings(scene, { deferBiomeRings: deferBiomeStrips });
  const [fogC, sunC, skyC, gndC] = ['fog', 'sun', 'hemiSky', 'hemiGround'].map((k) =>
    [1, 2, 3].map((i) => new THREE.Color(BIOME_LIGHTING_PALETTE[i][k]))
  );

  function updateBiome(canyonMix, jungleMix = 0, plateauY = 0) {
    if (canyonMix > 0 || jungleMix > 0) hydrateHorizonStrips();
    const targetPmremBiome = resolvePmremBiome(activePmremBiome, canyonMix, jungleMix);
    if (targetPmremBiome !== activePmremBiome) {
      activePmremBiome = targetPmremBiome;
      activeEnvRT = bakePmremEnvironment(
        scene,
        renderer,
        skyMat,
        skyUniforms,
        settings,
        useCompactPmrem,
        targetPmremBiome,
        activeEnvRT
      );
      onPmremBake?.(activeEnvRT?.texture, targetPmremBiome);
    }
    skyUniforms.uBiomeMix.value = oceanUniforms.uBiomeMix.value = canyonMix;
    skyUniforms.uJungleMix.value = oceanUniforms.uJungleMix.value = jungleMix;
    vistaBackdrop.update(canyonMix, jungleMix, plateauY);
    syncWaterlineUniforms(plateauY);
    if (scene.fog) scene.fog.color.copy(fogC[0]).lerp(fogC[1], canyonMix).lerp(fogC[2], jungleMix);
    syncWaterShaderUniforms(
      oceanUniforms.uTime.value,
      oceanUniforms.uScrollZ.value,
      scene.fog,
      canyonMix,
      jungleMix
    );
    sunLight.color.copy(sunC[0]).lerp(sunC[1], canyonMix).lerp(sunC[2], jungleMix);
    hemiLight.color.copy(skyC[0]).lerp(skyC[1], canyonMix).lerp(skyC[2], jungleMix);
    hemiLight.groundColor.copy(gndC[0]).lerp(gndC[1], canyonMix).lerp(gndC[2], jungleMix);
  }

  return {
    skyUniforms,
    oceanUniforms,
    oceanMat,
    skyMat,
    sunLight,
    hemiLight,
    skyDome,
    oceanMesh,
    vistaRings: vistaBackdrop.rings,
    updateBiome,
    hydrateHorizonStrips,
    getActivePmremBiome: () => activePmremBiome,
    disposePmrem: () => {
      activeEnvRT?.dispose?.();
      activeEnvRT = null;
    },
  };
}
