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

export const CLOUD_MODE_SPECS = Object.freeze({
  [CLOUD_MODE.LEGACY_2D]: Object.freeze({
    mode: CLOUD_MODE.LEGACY_2D,
    label: 'Legacy 2D (v2)',
    enabled: false,
    panoUrl: '',
    midLayer: false,
    cirrusLayer: false,
    oceanShadows: false,
  }),
  [CLOUD_MODE.PANO_LITE]: Object.freeze({
    mode: CLOUD_MODE.PANO_LITE,
    label: 'Sky Panorama Lite',
    enabled: true,
    panoUrl: 'assets/clouds/sky-clouds-pano-lite.webp',
    midLayer: true,
    cirrusLayer: false,
    oceanShadows: false,
  }),
  [CLOUD_MODE.PANO_HIGH]: Object.freeze({
    mode: CLOUD_MODE.PANO_HIGH,
    label: 'Sky Panorama 2.5D',
    enabled: true,
    panoUrl: 'assets/clouds/sky-clouds-pano.webp',
    midLayer: true,
    cirrusLayer: true,
    oceanShadows: true,
  }),
  [CLOUD_MODE.PANO_ULTRA]: Object.freeze({
    mode: CLOUD_MODE.PANO_ULTRA,
    label: 'Sky Panorama 2.5D Ultra',
    enabled: true,
    panoUrl: 'assets/clouds/sky-clouds-pano.webp',
    midLayer: true,
    cirrusLayer: true,
    oceanShadows: true,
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
