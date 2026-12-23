// @ts-check
/**
 * Pre-baked 32-ray R8 soft shadow maps for S1/S2/S3 water surfaces with Phase 1<->2 crossfading,
 * automatic PCF fallback during loading/errors, and exponential-backoff retry.
 *
 * @module graphics/waterSoftShadows
 */

import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { createFallbackWhiteR8Texture, extractRedR8FromTexture } from './aoTextures.js';

const WATER_SHADOW_MAX_RETRIES = 3;
const WATER_SHADOW_BASE_RETRY_MS = 500;

/** Canonical water soft-shadow map dimensions, corridor bounds (`m`), and crossfade timings (`s`). */
export const WATER_SHADOW_SPEC = Object.freeze({
  width: 1024,
  height: 2048,
  minX: -88,
  maxX: 88,
  spanX: 176,
  minZ: CORRIDOR_BOUNDS.minZ,
  maxZ: CORRIDOR_BOUNDS.maxZ,
  spanZ: CORRIDOR_BOUNDS.spanZ,
  rays: 32,
  sunAngularRadiusDeg: 1.5,
  crossfadeSec: 0.85,
  maxCrossfadeStepSec: 0.05,
  assetDir: 'assets/shadows/',
});

/**
 * Clamps sector index to supported water shadow sectors (`1`, `2`, or `3`).
 *
 * @param {number} level - Raw sector/level number.
 * @returns {1 | 2 | 3} Normalized sector index.
 */
export const normalizeWaterShadowSector = (level) => (level === 2 ? 2 : level === 3 ? 3 : 1);

/**
 * Normalizes phase index to `1` (corridor) or `2` (boss arena).
 *
 * @param {number} phase - Raw phase index.
 * @returns {1 | 2} Normalized phase index.
 */
export const normalizeWaterShadowPhase = (phase) => (phase === 2 ? 2 : 1);

/**
 * Builds the asset key (e.g. `s1_p1`) for a sector/phase water soft-shadow map.
 *
 * @param {number} level - Sector index (`1..3`).
 * @param {number} phase - Phase index (`1..2`).
 * @returns {string} Asset key string.
 */
export const getWaterShadowAssetKey = (level, phase) =>
  `s${normalizeWaterShadowSector(level)}_p${normalizeWaterShadowPhase(phase)}`;

/**
 * Resolves the `.webp` asset URL for a sector/phase water soft-shadow map.
 *
 * @param {number} level - Sector index (`1..3`).
 * @param {number} phase - Phase index (`1..2`).
 * @param {string} [baseUrl=WATER_SHADOW_SPEC.assetDir] - Directory URL prefix.
 * @returns {string} Full asset path/URL.
 */
export const getWaterShadowAssetUrl = (level, phase, baseUrl = WATER_SHADOW_SPEC.assetDir) =>
  `${baseUrl}${getWaterShadowAssetKey(level, phase)}_water_shadow.webp`;

/** Shared 1x1 white R8 fallback texture bound when water soft shadows are disabled or still loading. */
export const FALLBACK_WATER_SHADOW_R8 = /* @__PURE__ */ createFallbackWhiteR8Texture();
FALLBACK_WATER_SHADOW_R8.name = 'water_shadow_fallback_r8';

/**
 * Shared water soft-shadow shader uniforms (`uWaterShadowParams`: `x`=active, `y`=P1<->P2 crossfade, `z`=scrollDeltaZ, `w`=waterWeight blend).
 */
export const SHARED_WATER_SHADOW_UNIFORMS = {
  uWaterShadowMap: { value: FALLBACK_WATER_SHADOW_R8 },
  uWaterShadowMapAlt: { value: FALLBACK_WATER_SHADOW_R8 },
  // x: active (0=PCF fallback, 1=R8 1-tap), y: P1<->P2 crossfade mix [0..1], z: scrollDeltaZ, w: waterWeight blend
  uWaterShadowParams: { value: /* @__PURE__ */ new THREE.Vector4(0, 0, 0, 0) },
};

const WU = SHARED_WATER_SHADOW_UNIFORMS;

/**
 * Attaches `SHARED_WATER_SHADOW_UNIFORMS` entries to a material uniform dictionary.
 *
 * @param {Record<string, { value: any }>} uniforms - Target uniform dictionary.
 * @returns {Record<string, { value: any }>} Mutated uniform dictionary.
 */
export const bindWaterSoftShadowUniforms = (uniforms) => Object.assign(uniforms, WU);

/**
 * Generates the GLSL fragment helper `evalWaterSoftShadowFactor(worldPos, horizonDist)` sampling
 * pre-baked R8 corridor maps with dynamic Phase 2 boss shadow compositing and 3D PCF fallback.
 *
 * @param {{ distFadeStartM?: number, distFadeEndM?: number, minStrengthEps?: number }} [opts={}] - Distance fade (`m`) and epsilon thresholds.
 * @returns {string} GLSL uniform declarations and `evalWaterSoftShadowFactor` function.
 */
export function buildWaterSoftShadowFragPars({
  distFadeStartM = 140,
  distFadeEndM = 215,
  minStrengthEps = 0.001,
} = {}) {
  const eps = minStrengthEps.toFixed(3);
  const invSpanX = (1 / WATER_SHADOW_SPEC.spanX).toFixed(8);
  const invSpanZ = (1 / WATER_SHADOW_SPEC.spanZ).toFixed(8);
  const minX = WATER_SHADOW_SPEC.minX.toFixed(1);
  const minZ = WATER_SHADOW_SPEC.minZ.toFixed(1);
  // Signed protocol shared with PR #134 (bossShadows.js / staticShadows.js):
  // uBossShadowParams.x < 0 => Hero Focus static caster (already baked at 32-ray R8 in water map -> skipped);
  // uBossShadowParams.x > 0 => dynamic moving Boss proxy in Phase 2 (composited via min()).
  return `
uniform sampler2D uWaterShadowMap; uniform sampler2D uWaterShadowMapAlt; uniform vec4 uWaterShadowParams;
float evalWaterSoftShadowFactor(vec3 worldPos, float horizonDist) {
  float wBlend = uWaterShadowParams.w;
  if (uWaterShadowParams.x < 0.5 || wBlend <= ${eps}) return evalStaticShadowFactor(worldPos, vec3(0.0, 1.0, 0.0), horizonDist);
  float strength = uStaticShadowParams.x; if (strength <= ${eps}) return 1.0;
  float distFade = uStaticShadowDebugOpt.z > 0.5 ? 1.0 : (1.0 - smoothstep(${distFadeStartM.toFixed(1)}, ${distFadeEndM.toFixed(1)}, horizonDist));
  if (distFade <= ${eps}) return 1.0;
  float u = (worldPos.x - (${minX})) * ${invSpanX};
  float factor = 1.0;
  if (u > 0.0 && u < 1.0) {
    float v = (worldPos.z - uWaterShadowParams.z - (${minZ})) * ${invSpanZ};
    float lit = texture2D(uWaterShadowMap, vec2(u, v)).r;
    if (uWaterShadowParams.y > ${eps}) {
      lit = mix(lit, texture2D(uWaterShadowMapAlt, vec2(u, v)).r, uWaterShadowParams.y);
    }
    float xEdge = smoothstep(0.0, 0.035, u) * smoothstep(0.0, 0.035, 1.0 - u);
    factor = mix(1.0, lit, clamp(strength * xEdge * distFade, 0.0, 1.0));
  }
  float bMode = uBossShadowParams.x;
  if (bMode > ${eps} && factor > 1.0 - strength + 0.02) {
    vec4 bClip = uBossShadowMatrix * vec4(worldPos + vec3(0.0, uBossShadowParams.y * 0.85, 0.0), 1.0);
    vec3 bp = bClip.xyz / bClip.w * 0.5 + 0.5;
    if (bp.x > 0.0 && bp.x < 1.0 && bp.y > 0.0 && bp.y < 1.0 && bp.z > 0.0 && bp.z < 1.0) {
      float bLit = _tapBossShadowDepth(bp.xy, bp.z - uBossShadowParams.z * 2.2);
      float bEdge = smoothstep(0.0, 0.05, bp.x) * smoothstep(0.0, 0.05, 1.0 - bp.x) * smoothstep(0.0, 0.05, bp.y) * smoothstep(0.0, 0.05, 1.0 - bp.y);
      factor = min(factor, mix(1.0, bLit, clamp(strength * bMode * bEdge * distFade, 0.0, 1.0)));
    }
  }
  if (wBlend < 0.999) {
    float f3d = evalStaticShadowFactor(worldPos, vec3(0.0, 1.0, 0.0), horizonDist);
    return mix(f3d, factor, wBlend);
  }
  return factor;
}`;
}

function finalizeWaterShadowR8Texture(rawTex, key) {
  if (!rawTex) return null;
  let r8;
  if (rawTex.format === THREE.RedFormat) {
    r8 = rawTex;
  } else {
    r8 = extractRedR8FromTexture(rawTex, { mipmaps: true, mipLevels: 4 });
    if (r8 && r8 !== rawTex) rawTex.dispose?.();
  }
  if (!r8) return null;
  const hasMips = Array.isArray(r8.mipmaps) && r8.mipmaps.length >= 2;
  Object.assign(r8, {
    name: `water_shadow_${key}_r8`,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.RepeatWrapping,
    magFilter: THREE.LinearFilter,
    minFilter: hasMips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
    generateMipmaps: false,
    flipY: false,
    needsUpdate: true,
  });
  return r8;
}

function loadRawWaterShadowTexture(url, loader) {
  if (typeof loader === 'function') return Promise.resolve(loader(url));
  if (loader && typeof loader.load === 'function') {
    return new Promise((resolve) => loader.load(url, resolve, undefined, () => resolve(null)));
  }
  if (typeof document === 'undefined' && typeof createImageBitmap === 'undefined') {
    return Promise.resolve(null);
  }
  const tl = new THREE.TextureLoader();
  return new Promise((resolve) => tl.load(url, resolve, undefined, () => resolve(null)));
}

function disposeTex(tex) {
  if (tex && tex !== FALLBACK_WATER_SHADOW_R8) tex.dispose?.();
}

/**
 * Creates the lazy-loading R8 water soft-shadow manager with crossfade, retry backoff, and VRAM tracking.
 *
 * @param {{
 *   loader?: ((url: string) => Promise<THREE.Texture | null>) | { load: Function } | null,
 *   baseUrl?: string,
 *   urls?: Record<string, string> | null,
 *   gpuManager?: any,
 *   crossfadeSec?: number,
 *   enabled?: boolean,
 *   onLoad?: ((tex: THREE.Texture, key: string, sector: number, phase: number) => void) | null,
 *   onDispose?: ((tex: THREE.Texture, key: string, sector: number, phase: number) => void) | null,
 *   onError?: ((key: string, sector: number, phase: number, reason: string) => void) | null,
 * }} [opts={}] - Loader, GPU resource manager, timing, and lifecycle callbacks.
 * @returns {{
 *   setTarget: (level: number, phase?: number, opts?: { scrollDeltaZ?: number, dtSec?: number, instant?: boolean, weight?: number }) => boolean,
 *   setEnabled: (nextEnabled: boolean) => void,
 *   whenReady: () => Promise<boolean>,
 *   dispose: () => void,
 *   getStats: () => Record<string, any>,
 *   getActiveTexture: () => THREE.Texture | null,
 *   getSecondaryTexture: () => THREE.Texture | null,
 * }} Water soft-shadow manager instance.
 */
export function createWaterSoftShadowManager({
  loader = null,
  baseUrl = WATER_SHADOW_SPEC.assetDir,
  urls = null,
  gpuManager = null,
  crossfadeSec = WATER_SHADOW_SPEC.crossfadeSec,
  enabled = true,
  onLoad = null,
  onDispose = null,
  onError = null,
} = {}) {
  const fadeSec =
    Number.isFinite(crossfadeSec) && crossfadeSec >= 0 ? crossfadeSec : WATER_SHADOW_SPEC.crossfadeSec;
  let isEnabled = Boolean(enabled);
  let activeSector = 0;
  let desiredPhase = 1;
  let generation = 0;
  let primary = null; // { sector, phase, key, tex }
  let secondary = null; // { sector, phase, key, tex } (only during P1<->P2 crossfade)
  let crossfadeMix = 0;
  const inFlight = new Map(); // key -> { gen, promise }
  let failState = new Map(); // key -> { attempts, nextRetryMs }
  const MAX_RETRIES = WATER_SHADOW_MAX_RETRIES;
  const BASE_RETRY_MS = WATER_SHADOW_BASE_RETRY_MS;
  const stats = {
    enabled: isEnabled,
    activeSector: 0,
    activePhase: 0,
    desiredPhase: 1,
    ready: false,
    crossfading: false,
    crossfadeMix: 0,
    loads: 0,
    disposes: 0,
    cancelled: 0,
    failures: 0,
    vramKB: 0,
  };

  function calcTexBytes(slot) {
    const tex = slot?.tex;
    if (!tex) return 0;
    if (Array.isArray(tex.mipmaps) && tex.mipmaps.length > 0) {
      let total = 0;
      for (const mip of tex.mipmaps) {
        total += mip?.data?.byteLength || (mip?.width || 0) * (mip?.height || 0);
      }
      if (total > 0) return total;
    }
    const img = tex.image;
    const w = img?.width || img?.naturalWidth || 0;
    const h = img?.height || img?.naturalHeight || 0;
    return w > 0 && h > 0 ? w * h : 0;
  }

  let waterWeight = 1;
  function syncUniformsAndStats(scrollDeltaZ = WU.uWaterShadowParams.value.z) {
    const hasPrimary = Boolean(primary?.tex) && isEnabled;
    const hasSecondary = Boolean(secondary?.tex) && hasPrimary && crossfadeMix > 0.001;
    WU.uWaterShadowMap.value = hasPrimary ? primary.tex : FALLBACK_WATER_SHADOW_R8;
    WU.uWaterShadowMapAlt.value = hasSecondary ? secondary.tex : FALLBACK_WATER_SHADOW_R8;
    WU.uWaterShadowParams.value.set(
      hasPrimary ? 1 : 0,
      hasSecondary ? clamp(crossfadeMix, 0, 1) : 0,
      scrollDeltaZ,
      hasPrimary ? clamp(waterWeight, 0, 1) : 0
    );
    Object.assign(stats, {
      enabled: isEnabled,
      activeSector: primary?.sector || activeSector,
      activePhase: primary?.phase || 0,
      desiredPhase,
      ready: hasPrimary,
      crossfading: hasSecondary,
      crossfadeMix: hasSecondary ? +crossfadeMix.toFixed(3) : 0,
      weight: +clamp(waterWeight, 0, 1).toFixed(3),
      vramKB: Math.round((calcTexBytes(primary) + calcTexBytes(secondary)) / 1024),
    });
  }

  function releaseSlot(slot) {
    if (!slot) return;
    disposeTex(slot.tex);
    stats.disposes++;
    onDispose?.(slot.tex, slot.key, slot.sector, slot.phase);
  }

  function clearAllTextures() {
    releaseSlot(secondary);
    releaseSlot(primary);
    secondary = null;
    primary = null;
    crossfadeMix = 0;
    syncUniformsAndStats();
  }

  function commitLoadedTexture(sector, phase, key, tex) {
    const slot = { sector, phase, key, tex };
    gpuManager?.tagResource?.(tex, { owner: `waterShadowS${sector}`, scope: `sector-${sector}` });
    stats.loads++;
    onLoad?.(tex, key, sector, phase);
    if (!primary || primary.sector !== sector) {
      releaseSlot(secondary);
      releaseSlot(primary);
      secondary = null;
      primary = slot;
      crossfadeMix = 0;
    } else if (primary.phase === phase) {
      releaseSlot(primary);
      primary = slot;
    } else {
      releaseSlot(secondary);
      secondary = slot;
      if (fadeSec <= 0.001) {
        releaseSlot(primary);
        primary = secondary;
        secondary = null;
        crossfadeMix = 0;
      } else {
        crossfadeMix = 0.002;
      }
    }
    syncUniformsAndStats();
  }

  function recordFailure(key, sector, phase, reason) {
    const prev = failState.get(key);
    const attempts = (prev?.attempts || 0) + 1;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    failState.set(key, { attempts, nextRetryMs: now + BASE_RETRY_MS * Math.pow(2, attempts - 1) });
    stats.failures++;
    onError?.(key, sector, phase, reason);
  }

  function isFailureBlocked(key) {
    const rec = failState.get(key);
    if (!rec) return false;
    if (rec.attempts >= MAX_RETRIES) return true;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return now < rec.nextRetryMs;
  }

  function requestPhaseLoad(sector, phase) {
    const key = getWaterShadowAssetKey(sector, phase);
    if (!isEnabled || isFailureBlocked(key)) return;
    if (primary?.key === key || secondary?.key === key || inFlight.has(key)) return;
    const url = urls?.[key] || getWaterShadowAssetUrl(sector, phase, baseUrl);
    const reqGen = generation;
    const promise = loadRawWaterShadowTexture(url, loader)
      .then((raw) => {
        inFlight.delete(key);
        if (!raw) {
          recordFailure(key, sector, phase, 'load returned null');
          return false;
        }
        if (reqGen !== generation || !isEnabled || activeSector !== sector || phase !== desiredPhase) {
          disposeTex(raw);
          stats.cancelled++;
          return false;
        }
        const r8 = finalizeWaterShadowR8Texture(raw, key);
        if (!r8) {
          disposeTex(raw);
          recordFailure(key, sector, phase, 'R8 extraction failed');
          return false;
        }
        failState.delete(key);
        commitLoadedTexture(sector, phase, key, r8);
        return true;
      })
      .catch((err) => {
        inFlight.delete(key);
        recordFailure(key, sector, phase, String(err?.message || err));
        return false;
      });
    inFlight.set(key, { gen: reqGen, promise });
  }

  function setTarget(level, phase = 1, { scrollDeltaZ = 0, dtSec = 0, instant = false, weight = 1 } = {}) {
    const sec = normalizeWaterShadowSector(level);
    const ph = normalizeWaterShadowPhase(phase);
    desiredPhase = ph;
    waterWeight = clamp(Number.isFinite(weight) ? weight : 1, 0, 1);
    if (!isEnabled) {
      if (primary || secondary) clearAllTextures();
      else syncUniformsAndStats(scrollDeltaZ);
      return false;
    }
    if (sec !== activeSector) {
      activeSector = sec;
      generation++;
      clearAllTextures();
    }
    if (primary?.phase === ph && secondary) {
      releaseSlot(secondary);
      secondary = null;
      crossfadeMix = 0;
    } else if (primary?.phase !== ph && secondary?.phase === ph) {
      const step =
        instant || fadeSec <= 0.001
          ? 1
          : Math.min(Math.max(0, dtSec), WATER_SHADOW_SPEC.maxCrossfadeStepSec) / fadeSec;
      crossfadeMix = Math.min(1, crossfadeMix + step);
      if (crossfadeMix >= 0.999) {
        releaseSlot(primary);
        primary = secondary;
        secondary = null;
        crossfadeMix = 0;
      }
    } else if (primary?.phase !== ph) {
      requestPhaseLoad(sec, ph);
    }
    syncUniformsAndStats(scrollDeltaZ);
    return Boolean(primary?.tex);
  }

  function setEnabled(nextEnabled) {
    const flag = Boolean(nextEnabled);
    if (flag === isEnabled) return;
    isEnabled = flag;
    if (!isEnabled) {
      generation++;
      clearAllTextures();
    } else {
      failState.clear();
      if (activeSector > 0) {
        requestPhaseLoad(activeSector, desiredPhase);
        syncUniformsAndStats();
      }
    }
  }

  function whenReady() {
    const pending = [...inFlight.values()].map((entry) => entry.promise);
    return pending.length
      ? Promise.all(pending).then(() => Boolean(primary?.tex))
      : Promise.resolve(Boolean(primary?.tex));
  }

  function dispose() {
    generation++;
    inFlight.clear();
    clearAllTextures();
    activeSector = 0;
  }

  syncUniformsAndStats(0);
  return {
    setTarget,
    setEnabled,
    whenReady,
    dispose,
    getStats: () => ({ ...stats }),
    getActiveTexture: () => primary?.tex || null,
    getSecondaryTexture: () => secondary?.tex || null,
  };
}
