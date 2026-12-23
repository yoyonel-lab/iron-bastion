// @ts-check
import * as THREE from 'three';
import { OCEAN_CLOUD_SHADOW_SPEC, resolveCloudBudget, resolveWaterShadowStrength } from '../core/cloudBudgets.js';

/**
 * Shared shader uniforms for panoramic clouds, cloud shadow strength, and cloud debug split view.
 * @type {{
 *   uCloudPano: { value: THREE.Texture | null },
 *   uCloudPanoReady: { value: number },
 *   uCloudMode: { value: number },
 *   uCloudShadowStrength: { value: number },
 *   uCloudDebug: { value: number },
 *   uCloudDebugSplitPx: { value: number },
 * }}
 */
export const SHARED_CLOUD_UNIFORMS = {
  uCloudPano: { value: null },
  uCloudPanoReady: { value: 0.0 },
  uCloudMode: { value: 2.0 },
  uCloudShadowStrength: { value: OCEAN_CLOUD_SHADOW_SPEC.defaultStrength },
  uCloudDebug: { value: 0.0 },
  uCloudDebugSplitPx: { value: 640.0 },
};

/**
 * Aliases shared ocean cloud-shadow and debug uniforms onto a material shader uniform dictionary.
 * @param {Record<string, { value: any }>} uniforms - Target shader `uniforms` map.
 * @returns {void}
 */
export function bindOceanCloudShadowUniforms(uniforms) {
  uniforms.uCloudShadowStrength = SHARED_CLOUD_UNIFORMS.uCloudShadowStrength;
  uniforms.uCloudDebug = SHARED_CLOUD_UNIFORMS.uCloudDebug;
  uniforms.uCloudDebugSplitPx = SHARED_CLOUD_UNIFORMS.uCloudDebugSplitPx;
}

/**
 * GLSL fragment chunk for procedural ocean cloud-shadow projection and debug visualization.
 * @type {string}
 */
export const OCEAN_CLOUD_SHADOW_FRAG_PARS = `uniform float uCloudShadowStrength,uCloudDebug,uCloudDebugSplitPx;
float evalOceanCloudShadowCoverage(vec3 worldPos,float scrollZ,float time,vec3 sunDir,float biomeMix,float jungleMix){float alt=mix(mix(95.0,120.0,biomeMix),85.0,jungleMix);vec2 p=worldPos.xz+sunDir.xz*((alt-worldPos.y)/max(sunDir.y,0.16));p.y -= scrollZ;p.x+=time*1.8;const float CLOUD_TWO_PI = 6.2831853;float w1=sin(mod(p.x*0.032,CLOUD_TWO_PI)+sin(mod(p.y * 0.024, CLOUD_TWO_PI))*1.65)*cos(mod(p.y*0.029,CLOUD_TWO_PI)-cos(mod(p.x*0.021,CLOUD_TWO_PI))*1.35);float w2=sin(mod(p.x*0.064,CLOUD_TWO_PI)-mod(p.y*0.052,CLOUD_TWO_PI)+1.7)*0.42;return smoothstep(${OCEAN_CLOUD_SHADOW_SPEC.covEdgeLow.toFixed(2)},${OCEAN_CLOUD_SHADOW_SPEC.covEdgeHigh.toFixed(2)},w1*0.70+w2*0.30);}
float evalOceanCloudShadow(vec3 worldPos,float scrollZ,float time,vec3 sunDir,float biomeMix,float jungleMix){if(uCloudShadowStrength<=0.001||(uCloudDebug>2.5&&gl_FragCoord.x<uCloudDebugSplitPx))return 1.0;return 1.0-evalOceanCloudShadowCoverage(worldPos,scrollZ,time,sunDir,biomeMix,jungleMix)*uCloudShadowStrength;}
vec3 evalOceanCloudShadowDebugColor(float sh,float activeStrength){vec3 col=mix(vec3(0.84,0.94,1.00),activeStrength>0.001?vec3(0.05,0.14,0.30):vec3(0.28,0.36,0.48),sh);return mix(col,vec3(0.98,0.74,0.14),(1.0-smoothstep(0.03,0.09,abs(sh-0.5)))*0.85);}`;

/**
 * GLSL fragment chunk for dual-band panoramic cloud sampling, biome color grading, and high cirrus ceiling.
 * @type {string}
 */
export const CLOUD_PANO_SKY_GLSL = `vec4 sampleCloudPanoBand(float uRaw,float lv,float isTopBand){float u=fract(uRaw),duA=dFdx(uRaw),duB=dFdx(fract(uRaw+0.5)),dvA=dFdy(uRaw),dvB=dFdy(fract(uRaw+0.5)),vL=clamp(lv,0.012,0.988),v=isTopBand>0.5?(0.5+vL*0.5):(vL*0.5);return textureGrad(uCloudPano,vec2(u,v),vec2(abs(duA)<abs(duB)?duA:duB,dFdx(v)),vec2(abs(dvA)<abs(dvB)?dvA:dvB,dFdy(v)));}
vec3 gradeCloudPanoRgb(vec3 rawRgb,float alpha,float sunDot,float yElev,float isMidLayer){float pLum=pow(clamp(dot(rawRgb,vec3(0.299,0.587,0.114)),0.0,1.0),0.45);vec3 sC=mix(mix(vec3(0.06,0.13,0.28),vec3(0.20,0.08,0.06),uBiomeMix),vec3(0.05,0.15,0.30),uJungleMix),mC=mix(mix(vec3(0.35,0.46,0.62),vec3(0.60,0.30,0.17),uBiomeMix),vec3(0.32,0.54,0.72),uJungleMix),uC=mix(mix(vec3(1.12,1.08,1.01),vec3(1.14,0.94,0.72),uBiomeMix),vec3(1.12,1.11,1.06),uJungleMix);vec3 col=mix(mix(mix(sC,mC,smoothstep(0.32,0.72,pLum)),uC,smoothstep(0.60,0.94,pLum)),rawRgb*uC,0.42);if(uSunDiscScale>0.001&&sunDot>0.35){float rim=clamp((1.0-alpha*0.62)*(0.45+0.55*clamp(yElev*3.0,0.0,1.0)),0.0,1.0),silver=(hgPhase(sunDot,0.84)*0.38+hgPhase(sunDot,0.52)*0.14)*rim*(uCloudMode > 2.5?1.28:1.0)*uSunDiscScale;col+=mix(mix(vec3(1.00,0.90,0.68),vec3(1.00,0.72,0.38),uBiomeMix),vec3(1.00,0.95,0.80),uJungleMix)*silver;}vec3 hC=mix(mix(vec3(0.28,0.56,0.82),vec3(0.68,0.38,0.20),uBiomeMix),vec3(0.22,0.56,0.88),uJungleMix);return min(mix(col,hC,(1.0-smoothstep(0.01,0.14,yElev))*mix(0.20,0.08,isMidLayer)),vec3(mix(1.12,1.22,smoothstep(0.90,0.99,sunDot))));}
vec4 evalHighCirrusCeiling(vec3 dir,float sunDot){if(dir.y<=0.14)return vec4(0.0);float t=155.0/dir.y;vec2 h=dir.xz*t+vec2(uTime*1.4,-uScrollZ*0.22);float w=texture(uCloudTex,vec2(h.x*0.00050,h.y*0.00095)+vec2(0.17,0.33)).g*0.62+texture(uCloudTex,vec2(h.x*0.00095-h.y*0.00045,h.y*0.00085+h.x*0.00040)+vec2(0.41,0.11)).g*0.38;if(uCloudMode > 2.5)w=mix(w,texture(uCloudTex,vec2(h.x*0.0019+h.y*0.0008,h.y*0.0017-h.x*0.0007)+vec2(0.73,0.29)).g,0.24);float a=smoothstep(0.60,0.92,w)*smoothstep(0.14,0.42,dir.y)*exp(-t*0.00045)*mix(mix(0.34,0.40,uBiomeMix),0.28,uJungleMix);if(a<0.004)return vec4(0.0);vec3 col=mix(mix(vec3(0.96,0.97,0.98),vec3(1.00,0.88,0.74),uBiomeMix),vec3(0.97,0.99,1.00),uJungleMix);if(uSunDiscScale>0.001)col=min(col+vec3(1.0,0.92,0.76)*hgPhase(sunDot,0.80)*0.16*uSunDiscScale,vec3(1.02));return vec4(col,a);}`;

/**
 * Creates the panoramic cloud texture loader/lifecycle controller and syncs `SHARED_CLOUD_UNIFORMS`.
 * Consumes `window.__CLOUD_PANO_PRELOAD__` when available to overlap boot fetch with engine setup.
 * @param {{
 *   settings?: import('../core/types.js').Settings,
 *   gpuProfile?: import('../core/types.js').GpuProfile | null,
 *   maxAnisotropy?: number,
 *   resolvePanoUrl?: ((url: string) => string) | null,
 * }} [opts] - Cloud system configuration.
 * @returns {{
 *   syncSettings: (cfg?: import('../core/types.js').Settings) => void,
 *   setDebugMode: (mode: any) => void,
 *   getDebugMode: () => number,
 *   setDebugSplitPx: (px: number) => void,
 *   update: () => void,
 *   resetHistory: () => void,
 *   waitReady: () => Promise<boolean>,
 *   getRenderTargets: () => any[],
 *   getStats: () => Record<string, any>,
 *   getSunCloudTransmittance: () => number,
 *   dispose: () => void,
 * }} Cloud system controller.
 */
export function createVolumetricCloudSystem({
  settings,
  gpuProfile = null,
  maxAnisotropy = 1,
  resolvePanoUrl = null,
} = {}) {
  const maxAniso = Math.max(1, Number(maxAnisotropy) || 1);
  const mapUrl = typeof resolvePanoUrl === 'function' ? resolvePanoUrl : (u) => u;
  const resolveAniso = (b) => Math.min(b.anisotropy || 1, maxAniso);
  const loader = typeof Image !== 'undefined' ? new THREE.TextureLoader() : null;
  let activeBudget = resolveCloudBudget(settings, gpuProfile);
  let loadedUrl = '';
  let pendingPreloadUrl = '';
  let panoTex = null;
  let readyPromise = Promise.resolve(false);
  let debugMode = 0;

  const stats = {
    mode: activeBudget.mode,
    label: activeBudget.label,
    enabled: activeBudget.enabled,
    panoUrl: activeBudget.panoUrl,
    panoReady: false,
    anisotropy: resolveAniso(activeBudget),
    vramEstimateBytes: activeBudget.vramEstimateBytes || 0,
    sunCloudTransmittance: 1.0,
    oceanShadowStrength: activeBudget.oceanShadowStrength ?? 0.0,
    debugMode: 0,
  };

  function disposeTexture() {
    panoTex?.dispose();
    panoTex = null;
    loadedUrl = pendingPreloadUrl = '';
    SHARED_CLOUD_UNIFORMS.uCloudPano.value = null;
    SHARED_CLOUD_UNIFORMS.uCloudPanoReady.value = 0.0;
    stats.panoReady = false;
  }

  function finalizeLoadedPanoTexture(loaded, url, fetchUrl) {
    if (loadedUrl !== fetchUrl) {
      loaded.dispose();
      return false;
    }
    Object.assign(loaded, {
      colorSpace: THREE.SRGBColorSpace,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: true,
      anisotropy: resolveAniso(activeBudget),
      name: url.includes('lite') ? 'sky_clouds_pano_1024' : 'sky_clouds_pano_2048',
      needsUpdate: true,
    });
    loaded.userData.gpuOwner = 'clouds';
    panoTex = loaded;
    SHARED_CLOUD_UNIFORMS.uCloudPano.value = loaded;
    SHARED_CLOUD_UNIFORMS.uCloudPanoReady.value = 1.0;
    stats.panoReady = true;
    stats.anisotropy = loaded.anisotropy;
    return true;
  }

  function ensurePanoTexture(url) {
    const fetchUrl = url ? mapUrl(url) : '';
    if (!fetchUrl || !loader) {
      disposeTexture();
      readyPromise = Promise.resolve(false);
      return;
    }
    if (loadedUrl === fetchUrl && (panoTex || pendingPreloadUrl === fetchUrl)) {
      const aniso = resolveAniso(activeBudget);
      if (panoTex && panoTex.anisotropy !== aniso) {
        panoTex.anisotropy = aniso;
        panoTex.needsUpdate = true;
      }
      stats.anisotropy = aniso;
      return;
    }
    disposeTexture();
    loadedUrl = fetchUrl;
    const preloaded = /** @type {import('../core/types.js').WindowExtended | undefined} */ (globalThis.window)
      ?.__CLOUD_PANO_PRELOAD__;
    if (preloaded?.url === fetchUrl && preloaded.promise) {
      /** @type {import('../core/types.js').WindowExtended} */ (globalThis.window).__CLOUD_PANO_PRELOAD__ = null;
      pendingPreloadUrl = fetchUrl;
      readyPromise = preloaded.promise.then((img) => {
        if (pendingPreloadUrl === fetchUrl) pendingPreloadUrl = '';
        return img && loadedUrl === fetchUrl
          ? finalizeLoadedPanoTexture(new THREE.Texture(img), url, fetchUrl)
          : false;
      });
      return;
    }
    readyPromise = new Promise((resolve) => {
      panoTex = loader.load(
        fetchUrl,
        (loaded) => resolve(finalizeLoadedPanoTexture(loaded, url, fetchUrl)),
        undefined,
        () => resolve(false)
      );
    });
  }

  function syncSettings(cfg = settings) {
    activeBudget = resolveCloudBudget(cfg, gpuProfile);
    const sh = activeBudget.oceanShadowStrength ?? 0.0;
    const wSh = resolveWaterShadowStrength(cfg);
    SHARED_CLOUD_UNIFORMS.uCloudMode.value = activeBudget.mode;
    SHARED_CLOUD_UNIFORMS.uCloudShadowStrength.value = sh;
    Object.assign(stats, {
      mode: activeBudget.mode,
      label: activeBudget.label,
      enabled: activeBudget.enabled,
      panoUrl: activeBudget.panoUrl,
      anisotropy: resolveAniso(activeBudget),
      vramEstimateBytes: activeBudget.vramEstimateBytes || 0,
      oceanShadowStrength: sh,
      waterShadowStrength: wSh,
      effectiveOceanShadowStrength: +(sh * wSh).toFixed(3),
    });
    if (activeBudget.enabled) ensurePanoTexture(activeBudget.panoUrl);
    else disposeTexture();
  }

  syncSettings(settings);

  return {
    syncSettings,
    setDebugMode: (mode) => {
      debugMode = Math.max(0, Math.min(3, Number.parseInt(mode, 10) || 0));
      SHARED_CLOUD_UNIFORMS.uCloudDebug.value = stats.debugMode = debugMode;
    },
    getDebugMode: () => debugMode,
    setDebugSplitPx: (px) => {
      if (Number.isFinite(px) && px > 0) SHARED_CLOUD_UNIFORMS.uCloudDebugSplitPx.value = px;
    },
    update: () => {},
    resetHistory: () => {},
    waitReady: () => readyPromise,
    getRenderTargets: () => [],
    getStats: () => ({ ...stats }),
    getSunCloudTransmittance: () => 1.0,
    dispose: disposeTexture,
  };
}
