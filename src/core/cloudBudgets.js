// @ts-check
/**
 * @typedef {Object} CloudModeSpec
 * @property {number} mode Integer mode tier matching `CLOUD_MODE`.
 * @property {string} label Human-readable tier label (UI only).
 * @property {boolean} enabled Whether sky panorama rendering is active.
 * @property {string} panoUrl Relative asset path to the WebP cloud panorama texture, or `''` when disabled.
 * @property {boolean} midLayer Enables mid-altitude cloud band layer.
 * @property {boolean} cirrusLayer Enables high-altitude cirrus cloud layer.
 * @property {boolean} fineCirrus Enables ultra-tier fine cirrus detail pass.
 * @property {boolean} oceanShadows Enables dynamic cloud shadow projection onto ocean/water surfaces.
 * @property {number} oceanShadowStrength Base cloud-shadow attenuation factor `[0, 1]`.
 * @property {number} anisotropy Texture anisotropic filtering sample count.
 * @property {number} silverLiningBoost Rim silver-lining scattering multiplier around the sun.
 * @property {number} vramEstimateBytes Estimated GPU VRAM footprint in bytes (RGBA8 + mip chain).
 */

/**
 * Sky cloud rendering mode tiers (`0` = Legacy 2D fallback through `3` = 2.5D Ultra).
 * @type {Readonly<{ LEGACY_2D: 0, PANO_LITE: 1, PANO_HIGH: 2, PANO_ULTRA: 3 }>}
 */
export const CLOUD_MODE = Object.freeze({ LEGACY_2D: 0, PANO_LITE: 1, PANO_HIGH: 2, PANO_ULTRA: 3 });

/** Mipmap chain adds ~1/3 over base RGBA8 level (`1 + 1/4 + 1/16 + ... = 4/3`). */
const MIPMAP_VRAM_FACTOR = 4 / 3;
const LITE_VRAM = Math.round(1024 * 256 * 4 * MIPMAP_VRAM_FACTOR);
const FULL_VRAM = Math.round(2048 * 512 * 4 * MIPMAP_VRAM_FACTOR);

/**
 * Single Source of Truth (SSOT) bounds, shader floor multipliers, and smoothstep coverage
 * thresholds for ocean/river/jungle cloud-shadow modulation (`waterShadowStrength`).
 * @type {Readonly<Record<'waterShadowMin' | 'waterShadowMax' | 'waterShadowDefault' | 'defaultStrength' | 'baseTintFloor' | 'planarReflFloor' | 'solidShadowBaseFloor' | 'solidRiverFloor' | 'solidJungleFloor' | 'covEdgeLow' | 'covEdgeHigh', number>>}
 */
export const OCEAN_CLOUD_SHADOW_SPEC = Object.freeze({
  waterShadowMin: 0.0,
  waterShadowMax: 1.0,
  waterShadowDefault: 0.6,
  defaultStrength: 0.36,
  baseTintFloor: 0.58,
  planarReflFloor: 0.72,
  solidShadowBaseFloor: 0.56,
  solidRiverFloor: 0.44,
  solidJungleFloor: 0.46,
  covEdgeLow: 0.14,
  covEdgeHigh: 0.68,
});

const COLS =
  'mode label enabled panoUrl midLayer cirrusLayer fineCirrus oceanShadows oceanShadowStrength anisotropy silverLiningBoost vramEstimateBytes'.split(
    ' '
  );
/** @type {(v: any[]) => CloudModeSpec} */
const sp = (v) => /** @type {any} */ (Object.freeze(Object.fromEntries(COLS.map((k, i) => [k, v[i]]))));
const P_LITE = 'assets/clouds/sky-clouds-pano-lite.webp';
const P_FULL = 'assets/clouds/sky-clouds-pano.webp';
const DS = OCEAN_CLOUD_SHADOW_SPEC.defaultStrength;

/**
 * Per-tier cloud rendering budget specifications keyed by `CLOUD_MODE` integer (`0..3`).
 * @type {Readonly<Record<number, CloudModeSpec>>}
 */
export const CLOUD_MODE_SPECS = Object.freeze({
  0: sp([0, 'Legacy 2D (v2)', false, '', false, false, false, false, 0, 1, 1, 0]),
  1: sp([1, 'Sky Panorama Lite', true, P_LITE, true, false, false, false, 0, 1, 1, LITE_VRAM]),
  2: sp([2, 'Sky Panorama 2.5D', true, P_FULL, true, true, false, true, DS, 2, 1, FULL_VRAM]),
  3: sp([3, 'Sky Panorama 2.5D Ultra', true, P_FULL, true, true, true, true, DS, 4, 1.28, FULL_VRAM]),
});

/**
 * Default `CLOUD_MODE` tier mapped from quality preset name.
 * @type {Readonly<Record<import('./types.js').QualityPreset, number>>}
 */
export const PRESET_DEFAULT_CLOUD_MODE = Object.freeze({
  MOBILE: 1,
  PERFORMANCE: 1,
  BALANCED: 2,
  HIGH: 2,
  ULTRA: 3,
});

/**
 * Resolves the active `CLOUD_MODE` integer (`0..3`) from settings.
 * Clamps explicit numeric values to `[0, 3]`, otherwise derives from `settings.preset`
 * (defaulting to `2` / `PANO_HIGH`).
 * @param {(Partial<Omit<import('./types.js').Settings, 'preset' | 'cloudMode'>> & { preset?: string, cloudMode?: number | string }) | null | undefined} settings User settings object.
 * @returns {number} Clamped `CLOUD_MODE` integer in `[0, 3]`.
 */
export function resolveCloudMode(settings) {
  if (!settings) return 2;
  const raw = Number.parseInt(/** @type {string} */ (settings.cloudMode), 10);
  return Number.isFinite(raw)
    ? Math.max(0, Math.min(3, raw))
    : (PRESET_DEFAULT_CLOUD_MODE[String(settings.preset || 'HIGH').toUpperCase()] ?? 2);
}

/**
 * Resolves the `CloudModeSpec` GPU budget for the current settings and GPU profile.
 * Caps enabled sky panorama tiers to `PANO_LITE` (`1`) when running on `TBDR_MOBILE`
 * under the `MOBILE` preset to protect mobile fillrate and VRAM.
 * @param {(Partial<Omit<import('./types.js').Settings, 'preset' | 'cloudMode'>> & { preset?: string, cloudMode?: number | string }) | null | undefined} settings User settings object.
 * @param {import('./types.js').GpuProfile | null} [gpuProfile=null] Detected hardware GPU profile.
 * @returns {CloudModeSpec} Frozen cloud budget specification.
 */
export function resolveCloudBudget(settings, gpuProfile = null) {
  const base = CLOUD_MODE_SPECS[resolveCloudMode(settings)] || CLOUD_MODE_SPECS[2];
  if (
    base.enabled &&
    gpuProfile?.architecture === 'tbdr' &&
    gpuProfile?.id === 'TBDR_MOBILE' &&
    String(settings?.preset || '').toUpperCase() === 'MOBILE'
  ) {
    return CLOUD_MODE_SPECS[1];
  }
  return base;
}

/**
 * Sanitizes and clamps `settings.waterShadowStrength` to `[0.0, 1.0]`.
 * Falls back to `OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault` (`0.6`) on missing, blank, or non-finite values.
 * @param {Partial<import('./types.js').Settings> | null | undefined} settings User settings object.
 * @returns {number} Clamped water shadow strength in `[0.0, 1.0]`.
 */
export function resolveWaterShadowStrength(settings) {
  const raw = settings?.waterShadowStrength;
  const S = OCEAN_CLOUD_SHADOW_SPEC;
  return raw !== undefined && raw !== null && String(raw).trim() !== '' && Number.isFinite(Number(raw))
    ? Math.max(S.waterShadowMin, Math.min(S.waterShadowMax, Number(raw)))
    : S.waterShadowDefault;
}
