// @ts-check
/**
 * Shared Sector 3 waterfall FX and gorge texture uniform bindings with zero-allocation 2x2 fallbacks.
 *
 * @module graphics/waterfallState
 */

import * as THREE from 'three';

/** Minimum normalized alpha floor (36/255) for waterfall particle/curtain visibility. */
export const WATERFALL_ALPHA_FLOOR = 36 / 255;

/** Default 2x2 linear-space fallback DataTexture used before waterfall FX assets hydrate. @type {THREE.DataTexture} */
export const FALLBACK_WATERFALL_FX_TEX = /* @__PURE__ */ new THREE.DataTexture(
  /* @__PURE__ */ new Uint8Array([140, 110, 128, 128, 140, 110, 128, 128, 140, 110, 128, 128, 140, 110, 128, 128]),
  2,
  2
);
FALLBACK_WATERFALL_FX_TEX.colorSpace = THREE.NoColorSpace;
FALLBACK_WATERFALL_FX_TEX.wrapS = FALLBACK_WATERFALL_FX_TEX.wrapT = THREE.RepeatWrapping;
FALLBACK_WATERFALL_FX_TEX.needsUpdate = true;

/** Default 2x2 sRGB fallback DataTexture used before Sector 3 gorge backdrop textures hydrate. @type {THREE.DataTexture} */
export const FALLBACK_GORGE_TEX = /* @__PURE__ */ new THREE.DataTexture(
  /* @__PURE__ */ new Uint8Array([36, 64, 24, 0, 36, 64, 24, 0, 36, 64, 24, 0, 36, 64, 24, 0]),
  2,
  2
);
FALLBACK_GORGE_TEX.colorSpace = THREE.SRGBColorSpace;
FALLBACK_GORGE_TEX.wrapS = FALLBACK_GORGE_TEX.wrapT = THREE.ClampToEdgeWrapping;
FALLBACK_GORGE_TEX.needsUpdate = true;

/** Frozen shared uniform holders bound into Sector 3 waterfall and gorge shaders. */
export const SHARED_WATERFALL_UNIFORMS = Object.freeze({
  uWaterfallFxMap: { value: /** @type {THREE.Texture} */ (FALLBACK_WATERFALL_FX_TEX) },
  uWaterfallFxReady: { value: 0.0 },
  uGorgeMap: { value: /** @type {THREE.Texture} */ (FALLBACK_GORGE_TEX) },
  uGorgeReady: { value: 0.0 },
});

/**
 * Binds hydrated waterfall FX and gorge textures (or reverts to 2x2 fallbacks when null).
 *
 * @param {THREE.Texture | null} [fxTex=null] - Linear-space waterfall FX flow/foam texture.
 * @param {THREE.Texture | null} [gorgeTex=null] - sRGB gorge backdrop texture.
 * @returns {void}
 */
export function bindWaterfallAssets(fxTex = null, gorgeTex = null) {
  SHARED_WATERFALL_UNIFORMS.uWaterfallFxMap.value = fxTex || FALLBACK_WATERFALL_FX_TEX;
  SHARED_WATERFALL_UNIFORMS.uWaterfallFxReady.value = fxTex ? 1.0 : 0.0;
  SHARED_WATERFALL_UNIFORMS.uGorgeMap.value = gorgeTex || FALLBACK_GORGE_TEX;
  SHARED_WATERFALL_UNIFORMS.uGorgeReady.value = gorgeTex ? 1.0 : 0.0;
}

/**
 * Resets waterfall shader uniforms to the 2x2 fallback textures and marks assets unready.
 *
 * @returns {void}
 */
export function clearWaterfallAssets() {
  SHARED_WATERFALL_UNIFORMS.uWaterfallFxMap.value = FALLBACK_WATERFALL_FX_TEX;
  SHARED_WATERFALL_UNIFORMS.uWaterfallFxReady.value = 0.0;
  SHARED_WATERFALL_UNIFORMS.uGorgeMap.value = FALLBACK_GORGE_TEX;
  SHARED_WATERFALL_UNIFORMS.uGorgeReady.value = 0.0;
}
