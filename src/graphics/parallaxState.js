// @ts-check
import * as THREE from 'three';

/**
 * 2x2 transparent fallback RGBA `DataTexture` (`sRGB`, alpha `0`) bound to parallax impostor materials
 * before the async sector atlas finishes hydrating so shaders remain valid without null-sampler warnings.
 * @type {THREE.DataTexture}
 */
export const FALLBACK_PARALLAX_TEX = /* @__PURE__ */ new THREE.DataTexture(
  new Uint8Array([36, 64, 20, 0, 36, 64, 20, 0, 36, 64, 20, 0, 36, 64, 20, 0]),
  2,
  2
);
FALLBACK_PARALLAX_TEX.colorSpace = THREE.SRGBColorSpace;
FALLBACK_PARALLAX_TEX.needsUpdate = true;

/** @type {Set<THREE.MeshLambertMaterial>} */
const liveMaterials = new Set();

/**
 * Shared uniform block tracking the active biome parallax curtain atlas, readiness flag (`0 | 1`), and sector ID.
 * @type {Readonly<{
 *   uParallaxMap: { value: THREE.Texture | null },
 *   uParallaxReady: { value: number },
 *   uParallaxSector: { value: number },
 * }>}
 */
export const SHARED_PARALLAX_UNIFORMS = Object.freeze({
  uParallaxMap: { value: /** @type {THREE.Texture | null} */ (null) },
  uParallaxReady: { value: 0.0 },
  uParallaxSector: { value: 0 },
});

/**
 * Registers a parallax impostor `MeshLambertMaterial` so subsequent atlas binds/clears update its `.map`.
 * @param {THREE.MeshLambertMaterial | null | undefined} mat
 * @returns {void}
 */
export function registerParallaxMaterial(mat) {
  if (mat) liveMaterials.add(mat);
}

/**
 * Unregisters a parallax impostor material upon disposal to avoid retaining stale references.
 * @param {THREE.MeshLambertMaterial | null | undefined} mat
 * @returns {void}
 */
export function unregisterParallaxMaterial(mat) {
  if (mat) liveMaterials.delete(mat);
}

/**
 * Binds a hydrated sector parallax atlas to `SHARED_PARALLAX_UNIFORMS` and updates all registered materials.
 * Falls back to `FALLBACK_PARALLAX_TEX` when `tex` is nullish.
 * @param {number} sector - Biome sector index (`1 | 2 | 3`).
 * @param {THREE.Texture | null} [tex] - Hydrated RGBA atlas texture.
 * @returns {void}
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
 * Clears the bound parallax atlas (optionally gated to a specific `sector`) and restores `FALLBACK_PARALLAX_TEX`.
 * @param {number} [sector=0] - Sector filter; `0` clears unconditionally regardless of active sector.
 * @returns {void}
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
