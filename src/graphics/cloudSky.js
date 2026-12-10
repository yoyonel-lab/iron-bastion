import * as THREE from 'three';
import { OCEAN_CLOUD_SHADOW_SPEC, resolveCloudBudget, resolveWaterShadowStrength } from '../core/cloudBudgets.js';

/**
 * 2.5D Dual-Layer Seamless 360-deg Photographic Cloud Sky System (`+0` DC, `+0` RT, `0` pop, `0` vibration).
 *
 * Loads a single seamless 360-deg dual-strip WebP cloud panorama (`sky-clouds-pano.webp` 2048x512 or
 * `sky-clouds-pano-lite.webp` 1024x256 on MOBILE) sampled directly inside `skyMat` (`sky-dome-360-v3`):
 * - Band 0 (top): Hero Far Cumulus Horizon Wall wrapping 360 deg continuously behind cliffs/islands.
 * - Band 1 (bottom): Mid/High Floating Cumulus Deck gliding smoothly in front at 2.3x parallax speed.
 * - Automatically reflected in BOTH planar `waterReflections` and 360-deg `shipReflections` cubemap for FREE.
 * - PMREM IBL bake neutralizes `uCloudMode = 0` at boot for 100% IBL/GI invariance.
 */

export const SHARED_CLOUD_UNIFORMS = {
  uCloudPano: { value: null },
  uCloudPanoReady: { value: 0.0 },
  uCloudMode: { value: 2.0 },
  uCloudShadowStrength: { value: OCEAN_CLOUD_SHADOW_SPEC.defaultStrength },
  uCloudDebug: { value: 0.0 },
  uCloudDebugSplitPx: { value: 640.0 },
};

/** Attaches lightweight analytic cloud shadow + debug uniforms to `oceanMat` (0 extra textures). */
export function bindOceanCloudShadowUniforms(uniforms) {
  uniforms.uCloudShadowStrength = SHARED_CLOUD_UNIFORMS.uCloudShadowStrength;
  uniforms.uCloudDebug = SHARED_CLOUD_UNIFORMS.uCloudDebug;
  uniforms.uCloudDebugSplitPx = SHARED_CLOUD_UNIFORMS.uCloudDebugSplitPx;
}

/** GLSL analytic drifting cloud shadow + debug helper for `oceanMat` (0 extra textures, 0 extra RTs). */
export const OCEAN_CLOUD_SHADOW_FRAG_PARS = `
uniform float uCloudShadowStrength;
uniform float uCloudDebug;
uniform float uCloudDebugSplitPx;

float evalOceanCloudShadowCoverage(vec3 worldPos, float scrollZ, float time, vec3 sunDir, float biomeMix, float jungleMix) {
  float alt = mix(mix(95.0, 120.0, biomeMix), 85.0, jungleMix);
  float tHit = (alt - worldPos.y) / max(sunDir.y, 0.16);
  vec2 p = worldPos.xz + sunDir.xz * tHit;
  p.y -= scrollZ;
  p.x += time * 1.8;
  const float CLOUD_TWO_PI = 6.2831853;
  float px1 = mod(p.x * 0.032, CLOUD_TWO_PI);
  float py1 = mod(p.y * 0.024, CLOUD_TWO_PI);
  float py2 = mod(p.y * 0.029, CLOUD_TWO_PI);
  float px2 = mod(p.x * 0.021, CLOUD_TWO_PI);
  float w1 = sin(px1 + sin(py1) * 1.65) * cos(py2 - cos(px2) * 1.35);
  float w2 = sin(mod(p.x * 0.064, CLOUD_TWO_PI) - mod(p.y * 0.052, CLOUD_TWO_PI) + 1.7) * 0.42;
  float cov = w1 * 0.70 + w2 * 0.30;
  return smoothstep(${OCEAN_CLOUD_SHADOW_SPEC.covEdgeLow.toFixed(2)}, ${OCEAN_CLOUD_SHADOW_SPEC.covEdgeHigh.toFixed(2)}, cov);
}

float evalOceanCloudShadow(vec3 worldPos, float scrollZ, float time, vec3 sunDir, float biomeMix, float jungleMix) {
  if (uCloudShadowStrength <= 0.001) return 1.0;
  if (uCloudDebug > 2.5 && gl_FragCoord.x < uCloudDebugSplitPx) return 1.0;
  float sh = evalOceanCloudShadowCoverage(worldPos, scrollZ, time, sunDir, biomeMix, jungleMix);
  return 1.0 - sh * uCloudShadowStrength;
}

vec3 evalOceanCloudShadowDebugColor(float sh, float activeStrength) {
  vec3 litCol = vec3(0.84, 0.94, 1.00);
  vec3 shCol = activeStrength > 0.001 ? vec3(0.05, 0.14, 0.30) : vec3(0.28, 0.36, 0.48);
  vec3 col = mix(litCol, shCol, sh);
  float rim = 1.0 - smoothstep(0.03, 0.09, abs(sh - 0.5));
  return mix(col, vec3(0.98, 0.74, 0.14), rim * 0.85);
}
`;

/**
 * GLSL helpers injected into `skyMat` for seam-free `textureGrad` 360-deg panoramic sampling,
 * vibrant Star Fox Switch 2 sky palette, dual-layer 2.5D parallax, dynamic biome grading & silver lining.
 */
export const CLOUD_PANO_SKY_GLSL = `
vec4 sampleCloudPanoBand(float uRaw, float lv, float isTopBand) {
  float u = fract(uRaw);
  float duA = dFdx(uRaw);
  float duB = dFdx(fract(uRaw + 0.5));
  float dudx = abs(duA) < abs(duB) ? duA : duB;
  float dvA = dFdy(uRaw);
  float dvB = dFdy(fract(uRaw + 0.5));
  float dudy = abs(dvA) < abs(dvB) ? dvA : dvB;
  float vLocal = clamp(lv, 0.012, 0.988);
  float v = isTopBand > 0.5 ? (0.5 + vLocal * 0.5) : (vLocal * 0.5);
  return textureGrad(uCloudPano, vec2(u, v), vec2(dudx, dFdx(v)), vec2(dudy, dFdy(v)));
}

vec3 gradeCloudPanoRgb(vec3 rawRgb, float alpha, float sunDot, float yElev, float isMidLayer) {
  float linLum = clamp(dot(rawRgb, vec3(0.299, 0.587, 0.114)), 0.0, 1.0);
  float pLum = pow(linLum, 0.45);
  float shadowT = smoothstep(0.32, 0.72, pLum);
  float highT = smoothstep(0.60, 0.94, pLum);
  vec3 shadowCol = mix(
    mix(vec3(0.06, 0.13, 0.28), vec3(0.20, 0.08, 0.06), uBiomeMix),
    vec3(0.05, 0.15, 0.30),
    uJungleMix
  );
  vec3 midCol = mix(
    mix(vec3(0.35, 0.46, 0.62), vec3(0.60, 0.30, 0.17), uBiomeMix),
    vec3(0.32, 0.54, 0.72),
    uJungleMix
  );
  vec3 sunCol = mix(
    mix(vec3(1.12, 1.08, 1.01), vec3(1.14, 0.94, 0.72), uBiomeMix),
    vec3(1.12, 1.11, 1.06),
    uJungleMix
  );

  vec3 col = mix(shadowCol, midCol, shadowT);
  col = mix(col, sunCol, highT);
  // Keep 42% of original linear photographic micro-contrast & warmth for sculptural cauliflower depth
  col = mix(col, rawRgb * sunCol, 0.42);

  // Subtle sunlit silver-lining on thin cloud edges near SUN_DIR (enhanced in PANO_ULTRA mode > 2.5)
  if (uSunDiscScale > 0.001 && sunDot > 0.35) {
    float rim = clamp((1.0 - alpha * 0.62) * (0.45 + 0.55 * clamp(yElev * 3.0, 0.0, 1.0)), 0.0, 1.0);
    float rimBoost = uCloudMode > 2.5 ? 1.28 : 1.0;
    float silver = (hgPhase(sunDot, 0.84) * 0.38 + hgPhase(sunDot, 0.52) * 0.14) * rim * rimBoost * uSunDiscScale;
    vec3 rimTint = mix(
      mix(vec3(1.00, 0.90, 0.68), vec3(1.00, 0.72, 0.38), uBiomeMix),
      vec3(1.00, 0.95, 0.80),
      uJungleMix
    );
    col += rimTint * silver;
  }

  // Linear-calibrated horizon mist strictly near y -> 0 (preserves deep shadowed cumulus bases)
  vec3 hazeCol = mix(
    mix(vec3(0.28, 0.56, 0.82), vec3(0.68, 0.38, 0.20), uBiomeMix),
    vec3(0.22, 0.56, 0.88),
    uJungleMix
  );
  float baseHaze = (1.0 - smoothstep(0.01, 0.14, yElev)) * mix(0.20, 0.08, isMidLayer);
  col = mix(col, hazeCol, baseHaze);

  float hdrCap = mix(1.12, 1.22, smoothstep(0.90, 0.99, sunDot));
  return min(col, vec3(hdrCap));
}

vec4 evalHighCirrusCeiling(vec3 dir, float sunDot) {
  if (dir.y <= 0.14) return vec4(0.0);
  float t = 155.0 / dir.y;
  vec2 hit = dir.xz * t;
  hit.y -= uScrollZ * 0.22;
  hit.x += uTime * 1.4;
  vec2 uvA = vec2(hit.x * 0.00050, hit.y * 0.00095) + vec2(0.17, 0.33);
  vec2 uvB = vec2(hit.x * 0.00095 - hit.y * 0.00045, hit.y * 0.00085 + hit.x * 0.00040) + vec2(0.41, 0.11);
  float w = texture(uCloudTex, uvA).g * 0.62 + texture(uCloudTex, uvB).g * 0.38;
  // PANO_ULTRA (> 2.5): add 3rd high-frequency filament octave for finer overhead cirrus structure
  if (uCloudMode > 2.5) {
    vec2 uvC = vec2(hit.x * 0.0019 + hit.y * 0.0008, hit.y * 0.0017 - hit.x * 0.0007) + vec2(0.73, 0.29);
    w = mix(w, texture(uCloudTex, uvC).g, 0.24);
  }
  float d = smoothstep(0.60, 0.92, w);
  float fade = smoothstep(0.14, 0.42, dir.y) * exp(-t * 0.00045);
  float a = d * fade * mix(mix(0.34, 0.40, uBiomeMix), 0.28, uJungleMix);
  if (a < 0.004) return vec4(0.0);
  vec3 col = mix(mix(vec3(0.96, 0.97, 0.98), vec3(1.00, 0.88, 0.74), uBiomeMix), vec3(0.97, 0.99, 1.00), uJungleMix);
  if (uSunDiscScale > 0.001) {
    col = min(col + vec3(1.0, 0.92, 0.76) * hgPhase(sunDot, 0.80) * 0.16 * uSunDiscScale, vec3(1.02));
  }
  return vec4(col, a);
}
`;

/**
 * Manages the seamless 2.5D Cloud Sky Panorama texture lifecycle (zero extra meshes, zero RTs).
 */
export function createVolumetricCloudSystem({
  settings,
  gpuProfile = null,
  maxAnisotropy = 1,
  resolvePanoUrl = null,
} = {}) {
  const maxAniso = Math.max(1, Number(maxAnisotropy) || 1);
  const mapUrl = typeof resolvePanoUrl === 'function' ? resolvePanoUrl : (u) => u;
  let activeBudget = resolveCloudBudget(settings, gpuProfile);
  let loadedUrl = '';
  let pendingPreloadUrl = '';
  let panoTex = null;
  let readyPromise = Promise.resolve(false);
  const loader = typeof Image !== 'undefined' ? new THREE.TextureLoader() : null;

  const resolveAniso = (budget) => Math.min(budget.anisotropy || 1, maxAniso);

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
    if (panoTex) {
      panoTex.dispose();
      panoTex = null;
    }
    loadedUrl = '';
    pendingPreloadUrl = '';
    SHARED_CLOUD_UNIFORMS.uCloudPano.value = null;
    SHARED_CLOUD_UNIFORMS.uCloudPanoReady.value = 0.0;
    stats.panoReady = false;
  }

  function applyAnisotropy(tex, budget) {
    const aniso = resolveAniso(budget);
    if (tex && tex.anisotropy !== aniso) {
      tex.anisotropy = aniso;
      tex.needsUpdate = true;
    }
    stats.anisotropy = aniso;
  }

  function finalizeLoadedPanoTexture(loaded, url, fetchUrl) {
    if (loadedUrl !== fetchUrl) {
      loaded.dispose();
      return false;
    }
    loaded.colorSpace = THREE.SRGBColorSpace;
    loaded.wrapS = THREE.RepeatWrapping;
    loaded.wrapT = THREE.ClampToEdgeWrapping;
    loaded.minFilter = THREE.LinearMipmapLinearFilter;
    loaded.magFilter = THREE.LinearFilter;
    loaded.generateMipmaps = true;
    loaded.anisotropy = resolveAniso(activeBudget);
    loaded.name = url.includes('lite') ? 'sky_clouds_pano_1024' : 'sky_clouds_pano_2048';
    loaded.userData.gpuOwner = 'clouds';
    loaded.needsUpdate = true;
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
      if (panoTex) applyAnisotropy(panoTex, activeBudget);
      return;
    }
    disposeTexture();
    loadedUrl = fetchUrl;

    const preloaded = globalThis.window?.__CLOUD_PANO_PRELOAD__;
    if (preloaded && preloaded.url === fetchUrl && preloaded.promise) {
      globalThis.window.__CLOUD_PANO_PRELOAD__ = null;
      pendingPreloadUrl = fetchUrl;
      readyPromise = preloaded.promise.then((img) => {
        if (pendingPreloadUrl === fetchUrl) pendingPreloadUrl = '';
        if (!img || loadedUrl !== fetchUrl) return false;
        return finalizeLoadedPanoTexture(new THREE.Texture(img), url, fetchUrl);
      });
      return;
    }

    readyPromise = new Promise((resolve) => {
      const tex = loader.load(
        fetchUrl,
        (loaded) => resolve(finalizeLoadedPanoTexture(loaded, url, fetchUrl)),
        undefined,
        () => resolve(false)
      );
      panoTex = tex;
    });
  }

  function setDebugMode(mode) {
    debugMode = Math.max(0, Math.min(3, Number.parseInt(mode, 10) || 0));
    SHARED_CLOUD_UNIFORMS.uCloudDebug.value = debugMode;
    stats.debugMode = debugMode;
  }

  function setDebugSplitPx(px) {
    if (Number.isFinite(px) && px > 0) {
      SHARED_CLOUD_UNIFORMS.uCloudDebugSplitPx.value = px;
    }
  }

  function syncSettings(cfg = settings) {
    activeBudget = resolveCloudBudget(cfg, gpuProfile);
    SHARED_CLOUD_UNIFORMS.uCloudMode.value = activeBudget.mode;
    const shadowStrength = activeBudget.oceanShadowStrength ?? 0.0;
    SHARED_CLOUD_UNIFORMS.uCloudShadowStrength.value = shadowStrength;
    const waterShadowStrength = resolveWaterShadowStrength(cfg);
    stats.mode = activeBudget.mode;
    stats.label = activeBudget.label;
    stats.enabled = activeBudget.enabled;
    stats.panoUrl = activeBudget.panoUrl;
    stats.anisotropy = resolveAniso(activeBudget);
    stats.vramEstimateBytes = activeBudget.vramEstimateBytes || 0;
    stats.oceanShadowStrength = shadowStrength;
    stats.waterShadowStrength = waterShadowStrength;
    stats.effectiveOceanShadowStrength = +(shadowStrength * waterShadowStrength).toFixed(3);
    if (activeBudget.enabled) {
      ensurePanoTexture(activeBudget.panoUrl);
    } else {
      disposeTexture();
    }
  }

  syncSettings(settings);

  return {
    syncSettings,
    setDebugMode,
    getDebugMode: () => debugMode,
    setDebugSplitPx,
    update: () => {},
    resetHistory: () => {},
    waitReady: () => readyPromise,
    getRenderTargets: () => [],
    getStats: () => ({ ...stats }),
    getSunCloudTransmittance: () => 1.0,
    dispose: disposeTexture,
  };
}
