// @ts-check
import * as THREE from 'three';
import { SUN_DIR } from '../core/math.js';
import { resolveAltitudeFrame } from '../core/altitudeContract.js';
import { resolveSunMode } from '../core/settingsSpecs.js';
import { getActiveLandWaterLut, isOverWater } from '../core/waterSurface.js';
import { resolveCloudMode } from '../core/cloudBudgets.js';
import {
  getActiveBiomeOverride,
  getBiomeRegistryVersion,
  getBiomeSpec,
  normalizeBiomeKey,
  registerBiomeSpec,
} from '../core/biomeRegistry.js';
import { buildHorizonPanoramaTexture, createBiomeVistaRings } from './backdrop.js';
import { markStaticSubtreeDirty } from './sceneVisualSystems.js';
import { syncWaterShaderUniforms } from './waterUniforms.js';
import { syncRiverMistUniforms, syncWaterlineUniforms } from './surfaceFxShader.js';
import { SHARED_CLOUD_UNIFORMS, CLOUD_PANO_SKY_GLSL } from './cloudSky.js';
import { buildOceanSurfaceGeometry, createOceanEnvironment, syncOceanMeshDetail } from './environmentWater.js';
import {
  applySurfacePaletteOverrides,
  createSkyBiomeUniforms,
  syncAllBiomeShaderUniforms,
  syncBiomeSunDirection,
} from './biomeUniformSync.js';
import { beginWarmupSpan, setWarmupReadiness } from '../core/warmupTelemetry.js';

/** Re-exported ocean surface mesh builder and LOD detail sync helper. */
export { buildOceanSurfaceGeometry, syncOceanMeshDetail };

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

/**
 * Wraps an asynchronous biome feature factory (`loadFn`) with lazy on-demand instantiation,
 * exponential retry backoff (`2 s` -> `6 s`, up to `maxRetries`), and safe disposal during in-flight loads.
 * @param {() => Promise<{ update: (...args: any[]) => boolean, dispose?: () => void }>} loadFn - Async feature factory.
 * @param {{ onLoaded?: (() => void) | null, label?: string, now?: () => number, maxRetries?: number }} [opts] - Lifecycle options.
 * @returns {{ update: (shouldLoad: boolean, ...args: any[]) => boolean, preload: () => Promise<boolean>, getInstance: () => any, hide: () => void, dispose: () => void }} Lazy feature wrapper.
 */
export function createLazyBiomeFeature(
  loadFn,
  { onLoaded = null, label = 'feature', now = () => Date.now(), maxRetries = 2 } = {}
) {
  /** @type {{ update: (...args: any[]) => boolean, dispose?: () => void } | null} */
  let inst = null;
  let [loading, disposed, retries, nextRetryAt] = [false, false, 0, 0];
  /** @type {Promise<boolean> | null} */
  let inFlight = null;
  /** @type {any[] | null} */
  let lastArgs = null;
  const startLoad = () => {
    if (inst) return Promise.resolve(true);
    if (inFlight) return inFlight;
    if (disposed || retries > maxRetries || now() < nextRetryAt) return Promise.resolve(false);
    loading = true;
    const endLoad = beginWarmupSpan('lazyBiome', label, { label });
    inFlight = Promise.resolve()
      .then(loadFn)
      .then((created) => {
        loading = false;
        inFlight = null;
        if (disposed) {
          endLoad({ ok: false });
          created?.dispose?.();
          return false;
        }
        inst = created;
        if (lastArgs) inst.update(...lastArgs);
        setWarmupReadiness(`lazy_${label}`, true);
        endLoad({ ok: true });
        onLoaded?.();
        return true;
      })
      .catch((err) => {
        loading = false;
        inFlight = null;
        retries += 1;
        nextRetryAt = now() + (retries === 1 ? 2000 : 6000);
        endLoad({ ok: false });
        console.warn('[env] Lazy biome feature load failed:', label, retries, err?.message || err);
        return false;
      });
    return inFlight;
  };
  return {
    update(shouldLoad, ...args) {
      lastArgs = args;
      if (inst) return inst.update(...args);
      if (shouldLoad && !loading) startLoad();
      return false;
    },
    preload: () => startLoad(),
    getInstance: () => inst,
    hide() {
      if (inst) inst.update(0, 0, 0, 1);
    },
    dispose() {
      disposed = true;
      inFlight = null;
      inst?.dispose?.();
      inst = null;
    },
  };
}

/**
 * Analytical sun disc & Mie corona rendering constants (`radiusRad = 0.0215 rad` ~ `1.23°`, HDR cap `3.4`).
 * @type {Readonly<{ radiusRad: number, coronaMinDot: number, horizonMinY: number, aaScale: number, aaMin: number, aaMax: number, hdrCap: number }>}
 */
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

const SKY_FRAG = `precision highp float;uniform float uTime,uScrollZ,uSunDiscScale,uCloudPanoReady,uCloudMode,uCloudDebug,uCloudDebugSplitPx,uBiomeMix,uJungleMix,uUseCustomHorizon;uniform vec3 uSunDir,uSkyPanoMie,uSkyProcMie,uSkyC[13];uniform vec2 uCloudProcThresh;uniform sampler2D uCloudTex,uCloudPano,uHorizonTex,uCustomHorizonTex;in vec3 vWorldDir;out vec4 outColor;
float hgPhase(float cT,float g){float r=(1.0-g)*inversesqrt(max(1.0+g*g-2.0*g*cT,1e-5));return r*r*r;}
vec4 sampleHorizonStrip(float u,float lv,float s){return texture(uHorizonTex,vec2(u,(s+clamp(lv,0.012,0.988))/3.0));}
float sampleCloudDensity(vec2 uv,float ms){return mix(texture(uCloudTex,uv).r,texture(uCloudTex,uv*1.75+vec2(ms,-ms*0.65)).g,0.22);}
vec4 evalCloudLayer(vec3 d,float sD,float alt,float sc,float sf,float sd){if(d.y<=0.015)return vec4(0.0);float t=alt/d.y;vec2 uv=(d.xz*t+vec2(uTime*(1.2+sf*2.0),-uScrollZ*sf))*sc+vec2(sd,sd*0.618);float m=uTime*0.0045,dn=sampleCloudDensity(uv,m),den=smoothstep(uCloudProcThresh.x,uCloudProcThresh.y,dn)*smoothstep(0.015,0.16,d.y)*exp(-t*0.0012);if(den<0.005)return vec4(0.0);float lit=clamp(0.54+(dn-sampleCloudDensity(uv+uSunDir.xz*0.022,m))*4.5+d.y*0.3,0.0,1.0);vec3 col=mix(uSkyC[11],uSkyC[12],lit);if(uSunDiscScale>0.001)col=min(col+vec3(1.0,0.88,0.68)*hgPhase(sD,0.84)*(1.0-den*0.72)*0.26*uSunDiscScale,vec3(1.02));return vec4(col,den*0.94);}
${CLOUD_PANO_SKY_GLSL}
void main(){vec3 dir=normalize(vWorldDir);float y=clamp(dir.y,-0.2,1.0),sunDot=max(dot(dir,uSunDir),0.0),effCM=(uCloudDebug>2.5&&gl_FragCoord.x<uCloudDebugSplitPx)?0.0:uCloudMode;vec3 sky,horizon;
if(effCM>0.5){horizon=uSkyC[2];sky=mix(mix(horizon,uSkyC[1],smoothstep(0.0,0.26,max(y,0.0))),uSkyC[0],smoothstep(0.20,0.85,max(y,0.0)));float mie=hgPhase(sunDot,uSkyPanoMie.x)*uSkyPanoMie.y+hgPhase(sunDot,0.935)*uSkyPanoMie.z;sky=min(sky+uSkyC[3]*mie,vec3(0.96));}
else{horizon=uSkyC[6];sky=mix(mix(horizon,uSkyC[5],smoothstep(0.0,0.26,max(y,0.0))),uSkyC[4],smoothstep(0.20,0.85,max(y,0.0)));float mie=hgPhase(sunDot,uSkyProcMie.x)*uSkyProcMie.y+hgPhase(sunDot,0.935)*uSkyProcMie.z;sky=min(sky+uSkyC[7]*mie,vec3(0.96));}
float cTau=0.0,dFA=0.0,dMA=0.0,dCA=0.0,az=atan(dir.x,-dir.z)/6.2831853+0.5;
if(y>0.005){if(effCM>0.5&&uCloudPanoReady>0.5){if(effCM>1.5){vec4 c=evalHighCirrusCeiling(dir,sunDot);sky=mix(sky,c.rgb,c.a);cTau+=c.a*0.45;dCA=c.a;}if(y<0.42){vec4 fR=sampleCloudPanoBand(az+uTime*0.0009,(y+0.015)/0.41,1.0);float fA=fR.a*smoothstep(-0.01,0.03,y)*(1.0-smoothstep(0.36,0.415,y));if(fA>0.004){sky=mix(sky,gradeCloudPanoRgb(fR.rgb,fA,sunDot,y,0.0),fA*0.95);cTau+=fA*1.45;dFA=fA;}}if(y>0.05&&y<0.62){vec4 mR=sampleCloudPanoBand(az+uTime*0.0023+uScrollZ*0.000035+0.37,(y-0.06)/0.52,0.0);float mA=mR.a*smoothstep(0.06,0.14,y)*(1.0-smoothstep(0.52,0.60,y));if(mA>0.004){sky=mix(sky,gradeCloudPanoRgb(mR.rgb,mA,sunDot,y,1.0),mA*0.92);cTau+=mA*1.15;dMA=mA;}}}else{vec4 cH=evalCloudLayer(dir,sunDot,78.0,0.00135,0.36,0.17),cL=evalCloudLayer(dir,sunDot,42.0,0.00210,0.75,0.53);sky=mix(mix(sky,cH.rgb,cH.a),cL.rgb,cL.a);cTau=cH.a*1.15+cL.a*1.45;}}
else sky=mix(horizon,uSkyC[8],smoothstep(0.0,-0.25,y));
float alpha=length(dir-uSunDir),aa=clamp(fwidth(alpha)*${SUN_OPTICS_SPEC.aaScale.toFixed(2)},${SUN_OPTICS_SPEC.aaMin.toFixed(4)},${SUN_OPTICS_SPEC.aaMax.toFixed(4)});
if(uSunDiscScale>0.001&&sunDot > ${SUN_OPTICS_SPEC.coronaMinDot.toFixed(2)}&&y>${SUN_OPTICS_SPEC.horizonMinY.toFixed(2)}){const float SR=${SUN_OPTICS_SPEC.radiusRad.toFixed(4)};float sunDisc=1.0-smoothstep(SR-aa,SR+aa,alpha),rN=clamp(alpha/SR,0.0,1.0);vec3 limbDark=vec3(1.0)-vec3(0.36,0.56,0.78)*(1.0-pow(max(sqrt(max(0.0,1.0-rN*rN)),1e-4),0.65));sky=min(sky+(uSkyC[9]*limbDark*(sunDisc*2.95)+uSkyC[10]*((hgPhase(sunDot,0.988)*0.76+hgPhase(sunDot,0.962)*0.30)*0.72))*clamp(exp(-cTau*0.85),0.24,1.0)*smoothstep(-0.02,0.03,y)*uSunDiscScale,vec3(${SUN_OPTICS_SPEC.hdrCap.toFixed(2)}));}
if(y>-0.04&&y<0.29){float uP=fract(az),lv=clamp((y+0.03)/0.31,0.0,1.0);vec4 p=uUseCustomHorizon>0.5?texture(uCustomHorizonTex,vec2(uP,clamp(lv,0.012,0.988))):(uJungleMix>=0.999?sampleHorizonStrip(uP,lv,2.0):(uBiomeMix>=0.999&&uJungleMix<=0.001?sampleHorizonStrip(uP,lv,1.0):(uBiomeMix<=0.001&&uJungleMix<=0.001?sampleHorizonStrip(uP,lv,0.0):mix(mix(sampleHorizonStrip(uP,lv,0.0),sampleHorizonStrip(uP,lv,1.0),uBiomeMix),sampleHorizonStrip(uP,lv,2.0),uJungleMix))));sky=mix(sky,p.rgb,p.a);}
if(uCloudDebug>0.5&&uCloudDebug<1.5){vec3 dc=mix(mix(mix(mix(vec3(0.04,0.07,0.14),vec3(0.09,0.15,0.26),smoothstep(0.0,0.6,max(y,0.0))),vec3(0.68,0.45,0.98),dCA*0.9),vec3(0.22,0.78,0.98),dFA*0.92),vec3(0.98,0.76,0.24),dMA*0.92);float sD=min(az,1.0-az),sF=max(fwidth(sD),0.00025),yF=max(fwidth(y),0.0005),bD=step(0.42,fract(az*96.0));dc=mix(dc,vec3(0.20,0.96,0.58),(1.0-smoothstep(sF*0.55,sF*1.55,sD))*step(0.42,fract(y*32.0))*0.55);sky=mix(dc,vec3(0.95,0.98,1.00),max((1.0-smoothstep(yF*0.55,yF*1.55,abs(y)))*bD*0.50,(1.0-smoothstep(yF*0.55,yF*1.55,abs(y-0.41)))*bD*0.38));}else if(uCloudDebug>2.5&&abs(gl_FragCoord.x-uCloudDebugSplitPx)<1.5)sky=vec3(0.22,0.85,1.00);
outColor=vec4(sky,1.0);}`;

const resolvePmremBiome = (cur, canyonMix, jungleMix, customSpec = null) => {
  if (customSpec) return customSpec.index + 1;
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
  prevEnvRT = null,
  customSpec = null,
  apply = true
) {
  const endBake = beginWarmupSpan('pmrem', 'bake', { biomeId, compact: useCompactPmrem });
  const prevCloudMode = SHARED_CLOUD_UNIFORMS.uCloudMode.value;
  const prevBiomeMix = skyUniforms.uBiomeMix.value;
  const prevJungleMix = skyUniforms.uJungleMix.value;
  const prevSunDisc = skyUniforms.uSunDiscScale.value;
  const b0 = getBiomeSpec(0);
  const b1 = getBiomeSpec(1);
  const b2 = getBiomeSpec(2);
  const targetSpec = customSpec || getBiomeSpec(Math.max(0, biomeId - 1));
  SHARED_CLOUD_UNIFORMS.uCloudMode.value = 0.0;
  skyUniforms.uBiomeMix.value = biomeId === 2 ? 1.0 : 0.0;
  skyUniforms.uJungleMix.value = biomeId === 3 ? 1.0 : 0.0;
  skyUniforms.uSunDiscScale.value = 1.4;
  syncAllBiomeShaderUniforms(
    skyUniforms,
    b0,
    b1,
    b2,
    skyUniforms.uBiomeMix.value,
    skyUniforms.uJungleMix.value,
    targetSpec
  );
  const pmremGen = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envDomeGeo = new THREE.SphereGeometry(80, 16, 12);
  const envSeaGeo = new THREE.PlaneGeometry(200, 200);
  const envSeaMat = new THREE.MeshBasicMaterial({ color: targetSpec.lighting.pmremGround ?? 0x1c425c });
  const envSea = new THREE.Mesh(envSeaGeo, envSeaMat);
  envSea.rotation.x = -Math.PI / 2;
  envSea.position.y = -2;
  envScene.add(new THREE.Mesh(envDomeGeo, skyMat), envSea);
  let envRT;
  try {
    if (useCompactPmrem) {
      const cubeRT = new THREE.WebGLCubeRenderTarget(64, { type: THREE.HalfFloatType });
      try {
        new THREE.CubeCamera(0.1, 120, cubeRT).update(renderer, envScene);
        envRT = pmremGen.fromCubemap(cubeRT.texture);
      } finally {
        cubeRT.dispose();
      }
    } else envRT = pmremGen.fromScene(envScene, 0.015);
    if (apply) {
      scene.environment = envRT.texture;
      scene.environmentIntensity = settings.ibl;
      prevEnvRT?.dispose?.();
      setWarmupReadiness('pmremBiome', biomeId);
    }
    return envRT;
  } finally {
    for (const r of [envDomeGeo, envSeaGeo, envSeaMat, pmremGen]) r.dispose();
    SHARED_CLOUD_UNIFORMS.uCloudMode.value = prevCloudMode;
    skyUniforms.uBiomeMix.value = prevBiomeMix;
    skyUniforms.uJungleMix.value = prevJungleMix;
    skyUniforms.uSunDiscScale.value = prevSunDisc;
    syncAllBiomeShaderUniforms(skyUniforms, b0, b1, b2, prevBiomeMix, prevJungleMix, customSpec);
    endBake();
  }
}

/**
 * Creates the full 360° procedural sky dome (`renderOrder = 50`), PMREM IBL environment map,
 * sun/hemisphere lights, ocean surface, biome vista rings, and lazy Sector 3 parallax/wildlife features.
 * @param {THREE.Scene} scene - Target Three.js scene.
 * @param {THREE.WebGLRenderer} renderer - Active WebGL2 renderer (used for PMREM baking).
 * @param {import('../core/types.js').TextureRegistry} textures - Shared texture registry.
 * @param {import('../core/types.js').Settings} settings - Active graphics settings.
 * @param {import('../core/types.js').GpuProfile | null} [gpuProfile=null] - Active GPU profile.
 * @param {{
 *   initialBiome?: number,
 *   deferBiomeStrips?: boolean,
 *   onPmremBake?: ((tex: THREE.Texture | undefined, biomeId: number) => void) | null,
 *   onAssetHydrated?: (() => void) | null,
 *   materials?: Record<string, any> | null,
 *   onCloudPanoOverride?: ((url: string | null) => void) | null,
 *   onSunDirChange?: ((sunDir: number[] | null) => void) | null,
 * }} [opts] - Deferred hydration and PMREM callbacks.
 * @returns {{
 *   skyUniforms: Record<string, { value: any }>,
 *   oceanUniforms: Record<string, { value: any }>,
 *   oceanMat: THREE.MeshStandardMaterial,
 *   skyMat: THREE.RawShaderMaterial,
 *   sunLight: THREE.DirectionalLight,
 *   hemiLight: THREE.HemisphereLight,
 *   skyDome: THREE.Mesh,
 *   oceanMesh: THREE.Mesh,
 *   vistaRings: Array<THREE.Mesh | null>,
 *   parallaxCurtains: { update: (...args: any[]) => boolean, dispose: () => void },
 *   jungleWildlife: { update: (...args: any[]) => boolean, dispose: () => void },
 *   updateBiome: (canyonMix: number, jungleMix?: number, altitudeOrY?: import('../core/altitudeContract.js').AltitudeFrame | number, activePhase?: number, biomeKey?: string | null) => void,
 *   refreshActiveBiome: (opts?: { reBakePmrem?: boolean, spec?: any, swellHeight?: number, swellFoam?: number }) => any,
 *   applyLiveBiomeSpec: (spec: any, opts?: { reBakePmrem?: boolean }) => any,
 *   getBiomeRuntimeState: (scrollZ?: number, level?: number, jungleMix?: number) => Record<string, any>,
 *   hydrateHorizonStrips: (strip?: number, part?: string) => boolean,
 *   prebakeBiomePmrem: (biomeId: number) => boolean,
 *   syncPmremForSector: (level: number, opts?: { evictInactive?: boolean }) => boolean,
 *   preloadS3BiomeFeatures: () => Promise<boolean>,
 *   areS3FeaturesLoaded: () => boolean,
 *   getLazyCompileTargets: () => THREE.Object3D[],
 *   getActivePmremBiome: () => number,
 *   disposePmrem: () => void,
 * }} Environment subsystem handles.
 */
export function createEnvironment(
  scene,
  renderer,
  textures,
  settings,
  gpuProfile = null,
  {
    initialBiome = 1,
    deferBiomeStrips = false,
    onPmremBake = null,
    onAssetHydrated = null,
    materials = null,
    onCloudPanoOverride = null,
    onSunDirChange = null,
  } = {}
) {
  const isMobile = settings?.preset === 'MOBILE';
  const useCompactPmrem = isMobile || (gpuProfile?.policy?.pmremSize ?? 256) <= 64;
  const cloudTex = buildCloudNoiseTexture(isMobile ? 128 : resolveCloudMode(settings) >= 2 ? 256 : 512);
  const horizonTex = buildHorizonPanoramaTexture(isMobile ? 512 : 1024, isMobile ? 64 : 128, { deferBiomeStrips });
  const fallbackCustomHorizon = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
  fallbackCustomHorizon.needsUpdate = true;
  let customHorizonTex = null;
  let loadedCustomHorizonUrl = null;
  const texLoader = typeof Image !== 'undefined' ? new THREE.TextureLoader() : null;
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
    ...createSkyBiomeUniforms(fallbackCustomHorizon),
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

  let activePmremBiome = initialBiome === 2 ? 2 : initialBiome === 3 ? 3 : 1;
  let lockedSectorPmrem = initialBiome > 1 ? activePmremBiome : 0;
  /** @type {Map<number, any>} */
  const pmremCache = new Map();
  let activeEnvRT = bakePmremEnvironment(
    scene,
    renderer,
    skyMat,
    skyUniforms,
    settings,
    useCompactPmrem,
    activePmremBiome,
    null
  );
  if (activeEnvRT) pmremCache.set(activePmremBiome, activeEnvRT);
  skyUniforms.uSunDiscScale.value = resolveSunMode(settings) >= 1 ? 1.0 : 0.0;

  function evictStalePmrem(keepBiome) {
    for (const [id, rt] of [...pmremCache.entries()]) {
      if (id > 3 && id !== keepBiome) {
        rt?.dispose?.();
        pmremCache.delete(id);
      }
    }
  }

  function applyCachedPmrem(rt, biomeId) {
    scene.environment = rt.texture;
    scene.environmentIntensity = settings.ibl;
    activeEnvRT = rt;
    activePmremBiome = biomeId;
    setWarmupReadiness('pmremBiome', biomeId);
    evictStalePmrem(biomeId);
    onPmremBake?.(rt?.texture, biomeId);
  }

  function bakeAndActivatePmrem(biomeId, customSpec = null, force = false) {
    const prevCached = pmremCache.get(biomeId) || null;
    const rt = bakePmremEnvironment(
      scene,
      renderer,
      skyMat,
      skyUniforms,
      settings,
      useCompactPmrem,
      biomeId,
      null,
      customSpec,
      true
    );
    if (rt) {
      if (prevCached && prevCached !== rt) prevCached.dispose?.();
      pmremCache.set(biomeId, rt);
      activeEnvRT = rt;
      activePmremBiome = biomeId;
      evictStalePmrem(biomeId);
      onPmremBake?.(rt?.texture, biomeId);
    } else if (force && prevCached) {
      scene.environment = prevCached.texture;
    }
    return rt;
  }

  function prebakeBiomePmrem(biomeId) {
    if (biomeId < 1 || biomeId > 3 || pmremCache.has(biomeId)) return false;
    const rt = bakePmremEnvironment(
      scene,
      renderer,
      skyMat,
      skyUniforms,
      settings,
      useCompactPmrem,
      biomeId,
      null,
      null,
      false
    );
    if (rt) pmremCache.set(biomeId, rt);
    return Boolean(rt);
  }

  function evictInactivePmrem(activeBiomeId) {
    for (const [id, rt] of [...pmremCache.entries()]) {
      if (id === activeBiomeId || id === activeBiomeId + 1) continue;
      if (rt === activeEnvRT || (rt?.texture && rt.texture === scene.environment)) continue;
      rt?.dispose?.();
      pmremCache.delete(id);
    }
  }

  function syncPmremForSector(level, { evictInactive = false } = {}) {
    if (level < 1 || level > 3) return false;
    lockedSectorPmrem = level;
    if (level === activePmremBiome) {
      if (evictInactive) evictInactivePmrem(level);
      return false;
    }
    lastCustomBiomeKey = null;
    const cached = pmremCache.get(level);
    const ok = cached
      ? (applyCachedPmrem(cached, level), true)
      : Boolean(bakeAndActivatePmrem(level, null, false));
    if (evictInactive) evictInactivePmrem(level);
    return ok;
  }

  const sunLight = new THREE.DirectionalLight(0xffcf94, 2.4);
  sunLight.position.copy(SUN_DIR).multiplyScalar(140);
  const hemiLight = new THREE.HemisphereLight(0x8bb6e0, 0x223a4e, 0.55);
  scene.add(sunLight, hemiLight);

  const { oceanUniforms, oceanMat, oceanMesh } = createOceanEnvironment(scene, textures, settings, gpuProfile);

  vistaBackdrop = createBiomeVistaRings(scene, { deferBiomeRings: deferBiomeStrips });
  const parallaxLazy = createLazyBiomeFeature(
    () =>
      import('./parallaxCurtains.js').then(({ createBiomeParallaxCurtains }) =>
        createBiomeParallaxCurtains(scene)
      ),
    { onLoaded: onAssetHydrated, label: 'parallax' }
  );
  const parallaxCurtains = {
    update(canyonMix = 0, jungleMix = 0, altitudeOrY = 0, activePhase = 1, fog = null) {
      return parallaxLazy.update(jungleMix > 0.01, canyonMix, jungleMix, altitudeOrY, activePhase, fog);
    },
    dispose: () => parallaxLazy.dispose(),
  };

  const wildlifeLazy = createLazyBiomeFeature(
    () => import('./jungleWildlife.js').then(({ createJungleWildlife }) => createJungleWildlife(scene)),
    { onLoaded: onAssetHydrated, label: 'wildlife' }
  );
  const jungleWildlife = {
    update(jungleMix = 0, altitudeOrY = 0, activePhase = 1) {
      if (settings?.preset === 'MOBILE') {
        wildlifeLazy.hide();
        return false;
      }
      return wildlifeLazy.update(jungleMix > 0.001, jungleMix, altitudeOrY, activePhase);
    },
    dispose: () => wildlifeLazy.dispose(),
  };
  const fogC = [new THREE.Color(), new THREE.Color(), new THREE.Color()];
  const sunC = [new THREE.Color(), new THREE.Color(), new THREE.Color()];
  const skyC = [new THREE.Color(), new THREE.Color(), new THREE.Color()];
  const gndC = [new THREE.Color(), new THREE.Color(), new THREE.Color()];
  let lastSyncedRegistryVer = -1;
  let lastCustomBiomeKey = null;
  let lastCustomCloudPanoUrl = null;
  let lastSunHeadingYaw = 0;
  let lastSunCustomSpec = null;
  const _rotSunBase = new THREE.Vector3();
  let lastBiomeArgs = { canyonMix: 0, jungleMix: 0, plateauY: 0, activePhase: 1, biomeKey: null };
  let lastApplied = { ver: -1, c: NaN, j: NaN, override: null, key: null, effC: 0, effJ: 0, customSpec: null };

  function applyHeadingRotatedSun(customSpec, headingYaw) {
    const baseDir = customSpec?.lighting?.sunDir;
    if (Array.isArray(baseDir) && baseDir.length === 3) {
      _rotSunBase.set(baseDir[0], baseDir[1], baseDir[2]);
      if (_rotSunBase.lengthSq() > 1e-6) _rotSunBase.normalize();
      else _rotSunBase.copy(SUN_DIR);
    } else {
      _rotSunBase.copy(SUN_DIR);
    }
    const cy = Math.cos(headingYaw);
    const sy = Math.sin(headingYaw);
    sunLight.position.set(
      (_rotSunBase.x * cy + _rotSunBase.z * sy) * 140,
      _rotSunBase.y * 140,
      (-_rotSunBase.x * sy + _rotSunBase.z * cy) * 140
    );
    markStaticSubtreeDirty(sunLight);
  }

  function syncLightingCacheFromRegistry() {
    for (let i = 0; i < 3; i++) {
      const l = getBiomeSpec(i).lighting;
      fogC[i].setHex(l.fog);
      sunC[i].setHex(l.sun);
      skyC[i].setHex(l.hemiSky);
      gndC[i].setHex(l.hemiGround);
    }
    lastSyncedRegistryVer = getBiomeRegistryVersion();
  }
  syncLightingCacheFromRegistry();

  function syncCustomHorizonPano(url) {
    if (!url) {
      loadedCustomHorizonUrl = null;
      skyUniforms.uCustomHorizonTex.value = fallbackCustomHorizon;
      skyUniforms.uUseCustomHorizon.value = 0.0;
      return;
    }
    if (loadedCustomHorizonUrl === url) return;
    loadedCustomHorizonUrl = url;
    if (!texLoader) return;
    texLoader.load(
      url,
      (loaded) => {
        if (loadedCustomHorizonUrl !== url) {
          loaded.dispose();
          return;
        }
        loaded.colorSpace = THREE.SRGBColorSpace;
        loaded.wrapS = THREE.RepeatWrapping;
        loaded.wrapT = THREE.ClampToEdgeWrapping;
        loaded.minFilter = loaded.magFilter = THREE.LinearFilter;
        loaded.generateMipmaps = false;
        loaded.needsUpdate = true;
        customHorizonTex?.dispose();
        customHorizonTex = loaded;
        skyUniforms.uCustomHorizonTex.value = loaded;
        skyUniforms.uUseCustomHorizon.value = 1.0;
        onAssetHydrated?.();
      },
      undefined,
      () => {
        skyUniforms.uUseCustomHorizon.value = 0.0;
      }
    );
  }

  function applyCustomLightingAndPano(spec, altitudeOrY) {
    const l = spec.lighting;
    if (scene.fog) {
      scene.fog.color.setHex(l.fog);
      if ('near' in scene.fog && Number.isFinite(l.fogNear)) scene.fog.near = l.fogNear;
      if ('far' in scene.fog && Number.isFinite(l.fogFar)) scene.fog.far = l.fogFar;
    }
    sunLight.color.setHex(l.sun);
    sunLight.intensity = l.sunIntensity;
    hemiLight.color.setHex(l.hemiSky);
    hemiLight.groundColor.setHex(l.hemiGround);
    hemiLight.intensity = l.hemiIntensity;
    oceanMat.color.setHex(spec.water.baseColor);
    syncBiomeSunDirection(l.sunDir, sunLight, skyUniforms, oceanUniforms);
    onSunDirChange?.(l.sunDir || null);
    syncRiverMistUniforms(0, altitudeOrY, spec.water.mist);
    syncCustomHorizonPano(spec.backdrop?.panoUrl || spec.sky?.horizonPanoUrl || null);
    const cloudUrl = spec.clouds?.panoUrl || null;
    if (cloudUrl !== lastCustomCloudPanoUrl) {
      lastCustomCloudPanoUrl = cloudUrl;
      onCloudPanoOverride?.(cloudUrl);
    }
    applySurfacePaletteOverrides(materials, spec.surfacePalette);
  }

  function applyBuiltinLighting(b0, b1, b2, canyonMix, jungleMix, regChanged) {
    syncCustomHorizonPano(null);
    if (lastCustomCloudPanoUrl !== null) {
      lastCustomCloudPanoUrl = null;
      onCloudPanoOverride?.(null);
    }
    if (scene.fog) scene.fog.color.copy(fogC[0]).lerp(fogC[1], canyonMix).lerp(fogC[2], jungleMix);
    sunLight.color.copy(sunC[0]).lerp(sunC[1], canyonMix).lerp(sunC[2], jungleMix);
    hemiLight.color.copy(skyC[0]).lerp(skyC[1], canyonMix).lerp(skyC[2], jungleMix);
    hemiLight.groundColor.copy(gndC[0]).lerp(gndC[1], canyonMix).lerp(gndC[2], jungleMix);
    if (!regChanged) return;
    const activeBuiltin = jungleMix >= 0.5 ? b2 : canyonMix >= 0.5 ? b1 : b0;
    sunLight.intensity = activeBuiltin.lighting.sunIntensity;
    hemiLight.intensity = activeBuiltin.lighting.hemiIntensity;
    if (scene.fog && 'near' in scene.fog) {
      scene.fog.near = activeBuiltin.lighting.fogNear;
      scene.fog.far = activeBuiltin.lighting.fogFar;
    }
    oceanMat.color.setHex(activeBuiltin.water.baseColor);
    syncBiomeSunDirection(activeBuiltin.lighting.sunDir, sunLight, skyUniforms, oceanUniforms);
    onSunDirChange?.(activeBuiltin.lighting.sunDir || null);
    applySurfacePaletteOverrides(materials, b0.surfacePalette);
    applySurfacePaletteOverrides(materials, b1.surfacePalette);
    applySurfacePaletteOverrides(materials, b2.surfacePalette);
  }

  function syncPmremForTransition(canyonMix, jungleMix, customSpec) {
    let targetPmremBiome = resolvePmremBiome(activePmremBiome, canyonMix, jungleMix, customSpec);
    if (!customSpec && lockedSectorPmrem >= 1) {
      targetPmremBiome = lockedSectorPmrem;
    }
    if (targetPmremBiome === activePmremBiome && !(customSpec && lastCustomBiomeKey !== customSpec.key)) {
      return;
    }
    const cached = !customSpec ? pmremCache.get(targetPmremBiome) : null;
    lastCustomBiomeKey = customSpec ? customSpec.key : null;
    if (cached) applyCachedPmrem(cached, targetPmremBiome);
    else bakeAndActivatePmrem(targetPmremBiome, customSpec, Boolean(customSpec));
  }

  function applyBiomeUniformsAndLighting(canyonMix, jungleMix, altitudeOrY, regChanged, customSpec) {
    const b0 = getBiomeSpec(0),
      b1 = getBiomeSpec(1),
      b2 = getBiomeSpec(2);
    if (!customSpec && (canyonMix > 0 || jungleMix > 0)) hydrateHorizonStrips();
    syncPmremForTransition(canyonMix, jungleMix, customSpec);
    const effC = customSpec ? customSpec.water.riverMix : canyonMix;
    const effJ = customSpec
      ? customSpec.key === 'amazon' ||
        customSpec.parallax?.enabled ||
        customSpec.backdrop?.stripIndex === 2 ||
        customSpec.water.landWater.mode === 'analytical_river'
        ? 1
        : 0
      : jungleMix;
    skyUniforms.uBiomeMix.value = oceanUniforms.uBiomeMix.value = effC;
    skyUniforms.uJungleMix.value = oceanUniforms.uJungleMix.value = effJ;
    syncAllBiomeShaderUniforms(skyUniforms, b0, b1, b2, canyonMix, jungleMix, customSpec);
    if (customSpec) applyCustomLightingAndPano(customSpec, altitudeOrY);
    else applyBuiltinLighting(b0, b1, b2, canyonMix, jungleMix, regChanged);
    return { effC, effJ };
  }

  function updateBiome(canyonMix, jungleMix = 0, altitudeOrY = 0, activePhase = 1, biomeKey = null) {
    const regVer = getBiomeRegistryVersion();
    const regChanged = regVer !== lastSyncedRegistryVer;
    if (regChanged) syncLightingCacheFromRegistry();

    lastBiomeArgs.canyonMix = canyonMix;
    lastBiomeArgs.jungleMix = jungleMix;
    lastBiomeArgs.plateauY = altitudeOrY;
    lastBiomeArgs.activePhase = activePhase;
    lastBiomeArgs.biomeKey = biomeKey;

    const overrideKey = getActiveBiomeOverride();
    const dirty =
      regChanged ||
      regVer !== lastApplied.ver ||
      canyonMix !== lastApplied.c ||
      jungleMix !== lastApplied.j ||
      overrideKey !== lastApplied.override ||
      biomeKey !== lastApplied.key;

    if (dirty) {
      const resolvedKey = overrideKey || (biomeKey ? normalizeBiomeKey(biomeKey) : null);
      const isCustom = Boolean(
        overrideKey ||
        (resolvedKey && resolvedKey !== 'ocean' && resolvedKey !== 'canyon' && resolvedKey !== 'amazon')
      );
      const customSpec = isCustom ? getBiomeSpec(resolvedKey) : null;
      const { effC, effJ } = applyBiomeUniformsAndLighting(
        canyonMix,
        jungleMix,
        altitudeOrY,
        regChanged,
        customSpec
      );
      lastApplied.ver = regVer;
      lastApplied.c = canyonMix;
      lastApplied.j = jungleMix;
      lastApplied.override = overrideKey;
      lastApplied.key = biomeKey;
      lastApplied.effC = effC;
      lastApplied.effJ = effJ;
      lastApplied.customSpec = customSpec;
    }

    const { effC, effJ, customSpec } = lastApplied;
    const altFrame = resolveAltitudeFrame(altitudeOrY);
    const backdropAlt = altFrame.corridorRail ? altFrame.waterFloorY : altitudeOrY;
    const headingYaw = altFrame.headingYaw || 0;
    if (skyDome.rotation.y !== headingYaw) {
      skyDome.rotation.y = headingYaw;
      skyDome.updateMatrix();
      markStaticSubtreeDirty(skyDome);
    }
    const sunYawDirty =
      lastSunHeadingYaw !== headingYaw ||
      (dirty && headingYaw !== 0) ||
      (customSpec !== lastSunCustomSpec && headingYaw !== 0);
    if (sunYawDirty) {
      applyHeadingRotatedSun(customSpec, headingYaw);
      lastSunHeadingYaw = headingYaw;
    }
    lastSunCustomSpec = customSpec;
    vistaBackdrop.update(effC, effJ, backdropAlt, customSpec?.backdrop || null, headingYaw);
    syncWaterlineUniforms(altitudeOrY);
    if (customSpec) syncRiverMistUniforms(0, altitudeOrY, customSpec.water.mist);
    else syncRiverMistUniforms(jungleMix, altitudeOrY);
    parallaxCurtains.update(effC, effJ, backdropAlt, activePhase, scene.fog);
    jungleWildlife.update(effJ, backdropAlt, activePhase);
    syncWaterShaderUniforms(oceanUniforms.uTime.value, oceanUniforms.uScrollZ.value, scene.fog, effC, effJ);
  }

  /**
   * @param {{ reBakePmrem?: boolean, spec?: any, swellHeight?: number, swellFoam?: number }} [opts]
   */
  function refreshActiveBiome({ reBakePmrem = false, spec = null, swellHeight, swellFoam } = {}) {
    if (swellHeight !== undefined) oceanUniforms.uSwellHeight.value = swellHeight;
    if (swellFoam !== undefined) oceanUniforms.uSwellFoam.value = swellFoam;
    updateBiome(
      lastBiomeArgs.canyonMix,
      lastBiomeArgs.jungleMix,
      lastBiomeArgs.plateauY,
      lastBiomeArgs.activePhase,
      spec?.key ?? lastBiomeArgs.biomeKey
    );
    if (reBakePmrem) {
      const targetId = spec ? spec.index + 1 : activePmremBiome;
      bakeAndActivatePmrem(targetId, spec, true);
    }
    return spec;
  }

  const applyLiveBiomeSpec = (spec, { reBakePmrem = true } = {}) =>
    refreshActiveBiome({ reBakePmrem, spec: registerBiomeSpec(spec) });

  function preloadS3BiomeFeatures() {
    const tasks = [parallaxLazy.preload()];
    if (settings?.preset !== 'MOBILE') tasks.push(wildlifeLazy.preload());
    return Promise.all(tasks).then((res) => res.every(Boolean));
  }

  function getLazyCompileTargets() {
    const p = parallaxLazy.getInstance();
    const w = wildlifeLazy.getInstance();
    return [p?.mesh, p?.backWallMesh, w?.mesh, w?.motes].filter(Boolean);
  }

  const areS3FeaturesLoaded = () =>
    Boolean(parallaxLazy.getInstance() && (settings?.preset === 'MOBILE' || wildlifeLazy.getInstance()));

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
    parallaxCurtains,
    jungleWildlife,
    updateBiome,
    refreshActiveBiome,
    applyLiveBiomeSpec,
    getBiomeRuntimeState: (scrollZ = 0, level = 1, jungleMix = 0) => ({
      sunDir: [skyUniforms.uSunDir.value.x, skyUniforms.uSunDir.value.y, skyUniforms.uSunDir.value.z],
      hasLandWaterLut: Boolean(getActiveLandWaterLut()),
      isOverWaterCenter: isOverWater(0, -scrollZ, level, jungleMix),
      useCustomHorizon: skyUniforms.uUseCustomHorizon.value > 0.5,
      pmremBiome: activePmremBiome,
    }),
    hydrateHorizonStrips,
    prebakeBiomePmrem,
    syncPmremForSector,
    preloadS3BiomeFeatures,
    areS3FeaturesLoaded,
    getLazyCompileTargets,
    getActivePmremBiome: () => activePmremBiome,
    disposePmrem: () => {
      for (const rt of pmremCache.values()) rt?.dispose?.();
      pmremCache.clear();
      activeEnvRT = null;
      customHorizonTex?.dispose?.();
      customHorizonTex = null;
      fallbackCustomHorizon.dispose();
    },
  };
}
