// @ts-check
/**
 * Shared water shader uniform holders and per-frame synchronization helpers (time, scrollZ, swell, biome mixes, fog).
 * Separated as a leaf module to prevent circular imports between water surface, VFX, and reflection shaders.
 *
 * @module graphics/waterUniforms
 */

import * as THREE from 'three';
import { OCEAN_CLOUD_SHADOW_SPEC, resolveWaterShadowStrength } from '../core/cloudBudgets.js';

const DEFAULT_FOG_COLOR_HEX = 0x98a6be;
const DEFAULT_FOG_NEAR_M = 95;
const DEFAULT_FOG_FAR_M = 315;
const MAX_SWELL_SETTING_MUL = 2.0;
const MAX_SWELL_DT_S = 0.1;

/**
 * Global shared uniform objects referenced directly by all water surface, collar, wake, and penetration materials.
 *
 * @type {{
 *   uTime: { value: number },
 *   uScrollZ: { value: number },
 *   uSwellTime: { value: number },
 *   uSwellHeight: { value: number },
 *   uSwellFoam: { value: number },
 *   uWaterShadowStrength: { value: number },
 *   uBiomeMix: { value: number },
 *   uJungleMix: { value: number },
 *   uFogColor: { value: THREE.Color },
 *   uFogNear: { value: number },
 *   uFogFar: { value: number },
 * }}
 */
export const SHARED_WATER_UNIFORMS = {
  uTime: { value: 0 },
  uScrollZ: { value: 0 },
  uSwellTime: { value: 0 },
  uSwellHeight: { value: 1.0 },
  uSwellFoam: { value: 1.0 },
  uWaterShadowStrength: { value: OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault },
  uBiomeMix: { value: 0 },
  uJungleMix: { value: 0 },
  uFogColor: { value: /* @__PURE__ */ new THREE.Color(DEFAULT_FOG_COLOR_HEX) },
  uFogNear: { value: DEFAULT_FOG_NEAR_M },
  uFogFar: { value: DEFAULT_FOG_FAR_M },
};

const clamp02 = (v) =>
  Number.isFinite(Number(v)) ? Math.max(0, Math.min(MAX_SWELL_SETTING_MUL, Number(v))) : 1.0;

/**
 * Applies user water swell height/foam multipliers and cloud shadow strength to shared water uniforms.
 *
 * @param {import('../core/types.js').Settings | null} [settings=null] - Active user settings.
 * @returns {void}
 */
export function syncWaterSwellSettings(settings = null) {
  SHARED_WATER_UNIFORMS.uSwellHeight.value = clamp02(settings?.waterSwellHeight);
  SHARED_WATER_UNIFORMS.uSwellFoam.value = clamp02(settings?.waterSwellFoam);
  SHARED_WATER_UNIFORMS.uWaterShadowStrength.value = resolveWaterShadowStrength(settings);
}

/** Phase wrap period (seconds * speed) preventing float32 precision loss in GPU swell shaders. */
export const WATER_SWELL_TIME_WRAP = 40 * Math.PI * 80;

/**
 * Advances wrapped Gerstner swell time `uSwellTime` clamped to a maximum step of 0.1 s.
 *
 * @param {number} dt - Frame delta time in seconds (`s`).
 * @param {number | import('../core/types.js').Settings | null} [speedOrSettings=1.0] - Swell speed multiplier or settings object.
 * @returns {number} Updated wrapped swell time in seconds (`s`).
 */
export function advanceWaterSwellTime(dt, speedOrSettings = 1.0) {
  const spd = clamp02(
    speedOrSettings && typeof speedOrSettings === 'object' ? speedOrSettings.waterSwellSpeed : speedOrSettings
  );
  const next =
    SHARED_WATER_UNIFORMS.uSwellTime.value +
    (Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_SWELL_DT_S) : 0) * spd;
  SHARED_WATER_UNIFORMS.uSwellTime.value = next >= WATER_SWELL_TIME_WRAP ? next % WATER_SWELL_TIME_WRAP : next;
  return SHARED_WATER_UNIFORMS.uSwellTime.value;
}

/**
 * Updates shared water time, world scroll Z (m), optional biome mixes [0..1], and scene fog parameters.
 *
 * @param {number} time - Simulation or render elapsed time in seconds (`s`).
 * @param {number} scrollZ - Accumulated corridor scroll offset in meters (`m`).
 * @param {{ color: THREE.Color, near?: number, far?: number } | null} [fog=null] - Active scene fog instance.
 * @param {number | null} [biomeMix=null] - Sector 1-to-2 transition factor `[0..1]`.
 * @param {number | null} [jungleMix=null] - Sector 3 jungle transition factor `[0..1]`.
 * @returns {void}
 */
export function syncWaterShaderUniforms(time, scrollZ, fog = null, biomeMix = null, jungleMix = null) {
  SHARED_WATER_UNIFORMS.uTime.value = time;
  SHARED_WATER_UNIFORMS.uScrollZ.value = scrollZ;
  if (biomeMix != null) SHARED_WATER_UNIFORMS.uBiomeMix.value = biomeMix;
  if (jungleMix != null) SHARED_WATER_UNIFORMS.uJungleMix.value = jungleMix;
  if (fog) {
    SHARED_WATER_UNIFORMS.uFogColor.value.copy(fog.color);
    SHARED_WATER_UNIFORMS.uFogNear.value = fog.near ?? DEFAULT_FOG_NEAR_M;
    SHARED_WATER_UNIFORMS.uFogFar.value = fog.far ?? DEFAULT_FOG_FAR_M;
  }
}
