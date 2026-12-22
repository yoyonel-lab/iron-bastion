// @ts-check
import * as THREE from 'three';

export const FALLBACK_PARALLAX_TEX = new THREE.DataTexture(
  new Uint8Array([36, 64, 20, 0, 36, 64, 20, 0, 36, 64, 20, 0, 36, 64, 20, 0]),
  2,
  2
);
FALLBACK_PARALLAX_TEX.colorSpace = THREE.SRGBColorSpace;
FALLBACK_PARALLAX_TEX.needsUpdate = true;

/** @type {Set<THREE.MeshLambertMaterial>} */
const liveMaterials = new Set();

export const SHARED_PARALLAX_UNIFORMS = Object.freeze({
  uParallaxMap: { value: /** @type {THREE.Texture | null} */ (null) },
  uParallaxReady: { value: 0.0 },
  uParallaxSector: { value: 0 },
});

/**
 * @param {THREE.MeshLambertMaterial | null | undefined} mat
 */
export function registerParallaxMaterial(mat) {
  if (mat) liveMaterials.add(mat);
}

/**
 * @param {THREE.MeshLambertMaterial | null | undefined} mat
 */
export function unregisterParallaxMaterial(mat) {
  if (mat) liveMaterials.delete(mat);
}

/**
 * @param {number} sector
 * @param {THREE.Texture | null} [tex]
 */
export function bindParallaxAtlas(sector, tex) {
  SHARED_PARALLAX_UNIFORMS.uParallaxMap.value = tex || null;
  SHARED_PARALLAX_UNIFORMS.uParallaxReady.value = tex ? 1.0 : 0.0;
  SHARED_PARALLAX_UNIFORMS.uParallaxSector.value = tex ? sector : 0;
  const t = tex || FALLBACK_PARALLAX_TEX;
  for (const mat of liveMaterials) {
    mat.map = t;
    mat.needsUpdate = true;
  }
}

/**
 * @param {number} [sector]
 */
export function clearParallaxAtlas(sector = 0) {
  if (sector && SHARED_PARALLAX_UNIFORMS.uParallaxSector.value !== sector) return;
  SHARED_PARALLAX_UNIFORMS.uParallaxMap.value = null;
  SHARED_PARALLAX_UNIFORMS.uParallaxReady.value = 0.0;
  SHARED_PARALLAX_UNIFORMS.uParallaxSector.value = 0;
  for (const mat of liveMaterials) {
    mat.map = FALLBACK_PARALLAX_TEX;
    mat.needsUpdate = true;
  }
}
