// @ts-check
export const CLOUD_MODE = Object.freeze({ LEGACY_2D: 0, PANO_LITE: 1, PANO_HIGH: 2, PANO_ULTRA: 3 });

const LITE_VRAM = Math.round(1024 * 256 * 4 * (4 / 3));
const FULL_VRAM = Math.round(2048 * 512 * 4 * (4 / 3));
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
const sp = (v) => Object.freeze(Object.fromEntries(COLS.map((k, i) => [k, v[i]])));
const P_LITE = 'assets/clouds/sky-clouds-pano-lite.webp';
const P_FULL = 'assets/clouds/sky-clouds-pano.webp';
const DS = OCEAN_CLOUD_SHADOW_SPEC.defaultStrength;

export const CLOUD_MODE_SPECS = Object.freeze({
  0: sp([0, 'Legacy 2D (v2)', false, '', false, false, false, false, 0, 1, 1, 0]),
  1: sp([1, 'Sky Panorama Lite', true, P_LITE, true, false, false, false, 0, 1, 1, LITE_VRAM]),
  2: sp([2, 'Sky Panorama 2.5D', true, P_FULL, true, true, false, true, DS, 2, 1, FULL_VRAM]),
  3: sp([3, 'Sky Panorama 2.5D Ultra', true, P_FULL, true, true, true, true, DS, 4, 1.28, FULL_VRAM]),
});

export const PRESET_DEFAULT_CLOUD_MODE = Object.freeze({
  MOBILE: 1,
  PERFORMANCE: 1,
  BALANCED: 2,
  HIGH: 2,
  ULTRA: 3,
});

export function resolveCloudMode(settings) {
  if (!settings) return 2;
  const raw = Number.parseInt(settings.cloudMode, 10);
  return Number.isFinite(raw)
    ? Math.max(0, Math.min(3, raw))
    : (PRESET_DEFAULT_CLOUD_MODE[String(settings.preset || 'HIGH').toUpperCase()] ?? 2);
}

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

export function resolveWaterShadowStrength(settings) {
  const raw = settings?.waterShadowStrength;
  const S = OCEAN_CLOUD_SHADOW_SPEC;
  return raw !== undefined && raw !== null && String(raw).trim() !== '' && Number.isFinite(Number(raw))
    ? Math.max(S.waterShadowMin, Math.min(S.waterShadowMax, Number(raw)))
    : S.waterShadowDefault;
}
