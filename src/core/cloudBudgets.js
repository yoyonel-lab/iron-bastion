/**
 * Single Source of Truth (SSOT) for 2.5D Dual-Layer Seamless 360-deg Panoramic Cloud Sky & presets.
 * Pure foundational module (zero Three.js, zero DOM) consumed by `cloudSky.js`,
 * `environment.js`, `settings.js`, and unit tests.
 */

export const CLOUD_MODE = Object.freeze({
  LEGACY_2D: 0,
  PANO_LITE: 1,
  PANO_HIGH: 2,
  PANO_ULTRA: 3,
});

const PANO_LITE_VRAM_BYTES = Math.round(1024 * 256 * 4 * (4 / 3)); // 1.33 MiB RGBA8 mipmapped
const PANO_FULL_VRAM_BYTES = Math.round(2048 * 512 * 4 * (4 / 3)); // 5.33 MiB RGBA8 mipmapped

/**
 * Canonical SSOT ocean cloud-shadow optical calibration (`JS <-> GLSL <-> tests`).
 * Decouples solid static shadows (platforms/piers/bridges/bosses) from soft altitude
 * cloud veils so drifting clouds produce a subtle atmospheric shadow on S1/S2/S3 water
 * instead of triple-attenuated ink-black patches.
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

export const CLOUD_MODE_SPECS = Object.freeze({
  [CLOUD_MODE.LEGACY_2D]: Object.freeze({
    mode: CLOUD_MODE.LEGACY_2D,
    label: 'Legacy 2D (v2)',
    enabled: false,
    panoUrl: '',
    midLayer: false,
    cirrusLayer: false,
    fineCirrus: false,
    oceanShadows: false,
    oceanShadowStrength: 0.0,
    anisotropy: 1,
    silverLiningBoost: 1.0,
    vramEstimateBytes: 0,
  }),
  [CLOUD_MODE.PANO_LITE]: Object.freeze({
    mode: CLOUD_MODE.PANO_LITE,
    label: 'Sky Panorama Lite',
    enabled: true,
    panoUrl: 'assets/clouds/sky-clouds-pano-lite.webp',
    midLayer: true,
    cirrusLayer: false,
    fineCirrus: false,
    oceanShadows: false,
    oceanShadowStrength: 0.0,
    anisotropy: 1,
    silverLiningBoost: 1.0,
    vramEstimateBytes: PANO_LITE_VRAM_BYTES,
  }),
  [CLOUD_MODE.PANO_HIGH]: Object.freeze({
    mode: CLOUD_MODE.PANO_HIGH,
    label: 'Sky Panorama 2.5D',
    enabled: true,
    panoUrl: 'assets/clouds/sky-clouds-pano.webp',
    midLayer: true,
    cirrusLayer: true,
    fineCirrus: false,
    oceanShadows: true,
    oceanShadowStrength: OCEAN_CLOUD_SHADOW_SPEC.defaultStrength,
    anisotropy: 2,
    silverLiningBoost: 1.0,
    vramEstimateBytes: PANO_FULL_VRAM_BYTES,
  }),
  [CLOUD_MODE.PANO_ULTRA]: Object.freeze({
    mode: CLOUD_MODE.PANO_ULTRA,
    label: 'Sky Panorama 2.5D Ultra',
    enabled: true,
    panoUrl: 'assets/clouds/sky-clouds-pano.webp',
    midLayer: true,
    cirrusLayer: true,
    fineCirrus: true,
    oceanShadows: true,
    oceanShadowStrength: OCEAN_CLOUD_SHADOW_SPEC.defaultStrength,
    anisotropy: 4,
    silverLiningBoost: 1.28,
    vramEstimateBytes: PANO_FULL_VRAM_BYTES,
  }),
});

export const PRESET_DEFAULT_CLOUD_MODE = Object.freeze({
  MOBILE: CLOUD_MODE.PANO_LITE,
  PERFORMANCE: CLOUD_MODE.PANO_LITE,
  BALANCED: CLOUD_MODE.PANO_HIGH,
  HIGH: CLOUD_MODE.PANO_HIGH,
  ULTRA: CLOUD_MODE.PANO_ULTRA,
});

/** Resolves integer cloudMode (`0..3`) from settings or preset default. */
export function resolveCloudMode(settings) {
  if (!settings) return CLOUD_MODE.PANO_HIGH;
  const raw = Number.parseInt(settings.cloudMode, 10);
  if (Number.isFinite(raw)) return Math.max(0, Math.min(3, raw));
  const presetKey = String(settings.preset || 'HIGH').toUpperCase();
  return PRESET_DEFAULT_CLOUD_MODE[presetKey] ?? CLOUD_MODE.PANO_HIGH;
}

/** Resolves effective 2.5D cloud sky budget factoring in `gpuProfile`. */
export function resolveCloudBudget(settings, gpuProfile = null) {
  const mode = resolveCloudMode(settings);
  const base = CLOUD_MODE_SPECS[mode] || CLOUD_MODE_SPECS[CLOUD_MODE.PANO_HIGH];
  if (!base.enabled) return base;
  const isTbdr = gpuProfile?.architecture === 'tbdr' && gpuProfile?.id === 'TBDR_MOBILE';
  if (isTbdr && String(settings?.preset || '').toUpperCase() === 'MOBILE') {
    return CLOUD_MODE_SPECS[CLOUD_MODE.PANO_LITE];
  }
  return base;
}

/** Resolves clamped global water-shadow multiplier (`0..1`), unifying solid, cloud, and wave-trough darkening on water. */
export function resolveWaterShadowStrength(settings) {
  const raw = settings?.waterShadowStrength;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '' && Number.isFinite(Number(raw))) {
    return Math.max(
      OCEAN_CLOUD_SHADOW_SPEC.waterShadowMin,
      Math.min(OCEAN_CLOUD_SHADOW_SPEC.waterShadowMax, Number(raw))
    );
  }
  return OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault;
}
