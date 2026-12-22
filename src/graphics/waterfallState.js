// @ts-check
import * as THREE from 'three';

export const WATERFALL_ALPHA_FLOOR = 36 / 255;

export const FALLBACK_WATERFALL_FX_TEX = new THREE.DataTexture(
  new Uint8Array([140, 110, 128, 128, 140, 110, 128, 128, 140, 110, 128, 128, 140, 110, 128, 128]),
  2,
  2
);
FALLBACK_WATERFALL_FX_TEX.colorSpace = THREE.NoColorSpace;
FALLBACK_WATERFALL_FX_TEX.wrapS = FALLBACK_WATERFALL_FX_TEX.wrapT = THREE.RepeatWrapping;
FALLBACK_WATERFALL_FX_TEX.needsUpdate = true;

export const FALLBACK_GORGE_TEX = new THREE.DataTexture(
  new Uint8Array([36, 64, 24, 0, 36, 64, 24, 0, 36, 64, 24, 0, 36, 64, 24, 0]),
  2,
  2
);
FALLBACK_GORGE_TEX.colorSpace = THREE.SRGBColorSpace;
FALLBACK_GORGE_TEX.wrapS = FALLBACK_GORGE_TEX.wrapT = THREE.ClampToEdgeWrapping;
FALLBACK_GORGE_TEX.needsUpdate = true;

export const SHARED_WATERFALL_UNIFORMS = Object.freeze({
  uWaterfallFxMap: { value: /** @type {THREE.Texture} */ (FALLBACK_WATERFALL_FX_TEX) },
  uWaterfallFxReady: { value: 0.0 },
  uGorgeMap: { value: /** @type {THREE.Texture} */ (FALLBACK_GORGE_TEX) },
  uGorgeReady: { value: 0.0 },
});

/**
 * @param {THREE.Texture | null} [fxTex]
 * @param {THREE.Texture | null} [gorgeTex]
 */
export function bindWaterfallAssets(fxTex = null, gorgeTex = null) {
  SHARED_WATERFALL_UNIFORMS.uWaterfallFxMap.value = fxTex || FALLBACK_WATERFALL_FX_TEX;
  SHARED_WATERFALL_UNIFORMS.uWaterfallFxReady.value = fxTex ? 1.0 : 0.0;
  SHARED_WATERFALL_UNIFORMS.uGorgeMap.value = gorgeTex || FALLBACK_GORGE_TEX;
  SHARED_WATERFALL_UNIFORMS.uGorgeReady.value = gorgeTex ? 1.0 : 0.0;
}

export function clearWaterfallAssets() {
  SHARED_WATERFALL_UNIFORMS.uWaterfallFxMap.value = FALLBACK_WATERFALL_FX_TEX;
  SHARED_WATERFALL_UNIFORMS.uWaterfallFxReady.value = 0.0;
  SHARED_WATERFALL_UNIFORMS.uGorgeMap.value = FALLBACK_GORGE_TEX;
  SHARED_WATERFALL_UNIFORMS.uGorgeReady.value = 0.0;
}
