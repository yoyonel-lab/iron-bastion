// @ts-check
/**
 * Shared water shader uniform holders and per-frame synchronization helpers (time, scrollZ, swell, biome mixes, fog).
 * Leaf module preventing circular imports between water surface, VFX, and reflection shaders.
 * @module graphics/waterUniforms
 */
import * as THREE from 'three';
import { OCEAN_CLOUD_SHADOW_SPEC, resolveWaterShadowStrength } from '../core/cloudBudgets.js';

export const SHARED_WATER_UNIFORMS = {
  uTime: { value: 0 },
  uScrollZ: { value: 0 },
  uSwellTime: { value: 0 },
  uSwellHeight: { value: 1.0 },
  uSwellFoam: { value: 1.0 },
  uWaterShadowStrength: { value: OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault },
  uBiomeMix: { value: 0 },
  uJungleMix: { value: 0 },
  uFogColor: { value: /* @__PURE__ */ new THREE.Color(0x98a6be) },
  uFogNear: { value: 95 },
  uFogFar: { value: 315 },
};

const clamp02 = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(2, Number(v))) : 1);

/** Syncs Gerstner swell amplitude, foam, and water shadow strength uniforms from settings. */
export function syncWaterSwellSettings(settings = null) {
  SHARED_WATER_UNIFORMS.uSwellHeight.value = clamp02(settings?.waterSwellHeight);
  SHARED_WATER_UNIFORMS.uSwellFoam.value = clamp02(settings?.waterSwellFoam);
  SHARED_WATER_UNIFORMS.uWaterShadowStrength.value = resolveWaterShadowStrength(settings);
}

export const WATER_SWELL_TIME_WRAP = 40 * Math.PI * 80;

/**
 * Advances wrapped Gerstner swell phase time (`uSwellTime`) by `dt * speed`.
 * @param {number} dt
 * @param {number | { waterSwellSpeed?: number } | null} [speedOrSettings]
 */
export function advanceWaterSwellTime(dt, speedOrSettings = 1.0) {
  const spd = clamp02(
    speedOrSettings && typeof speedOrSettings === 'object' ? speedOrSettings.waterSwellSpeed : speedOrSettings
  );
  const next =
    SHARED_WATER_UNIFORMS.uSwellTime.value + (Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0) * spd;
  SHARED_WATER_UNIFORMS.uSwellTime.value = next >= WATER_SWELL_TIME_WRAP ? next % WATER_SWELL_TIME_WRAP : next;
  return SHARED_WATER_UNIFORMS.uSwellTime.value;
}

/** Updates shared per-frame water time, scrollZ, biome mix, and fog uniforms. */
export function syncWaterShaderUniforms(time, scrollZ, fog = null, biomeMix = null, jungleMix = null) {
  SHARED_WATER_UNIFORMS.uTime.value = time;
  SHARED_WATER_UNIFORMS.uScrollZ.value = scrollZ;
  if (biomeMix != null) SHARED_WATER_UNIFORMS.uBiomeMix.value = biomeMix;
  if (jungleMix != null) SHARED_WATER_UNIFORMS.uJungleMix.value = jungleMix;
  if (fog) {
    SHARED_WATER_UNIFORMS.uFogColor.value.copy(fog.color);
    SHARED_WATER_UNIFORMS.uFogNear.value = fog.near ?? 95;
    SHARED_WATER_UNIFORMS.uFogFar.value = fog.far ?? 315;
  }
}
