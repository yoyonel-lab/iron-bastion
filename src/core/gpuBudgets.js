// @ts-check
const mk = (keys, vals) => Object.freeze(Object.fromEntries(keys.split(' ').map((k, i) => [k, vals[i]])));

export const GPU_VRAM_BUDGET_MB = Object.freeze({
  MOBILE: 42,
  PERFORMANCE: 48,
  BALANCED: 60,
  HIGH: 96,
  ULTRA: 160,
});
export const GPU_SHADER_BUDGET = Object.freeze({
  maxPrograms: 95,
  targetProgramsAfterDedup: 85,
  maxDuplicatePrograms: 0,
});
export const GPU_PASS_CONTRACTS = Object.freeze({
  shadowStatic: Object.freeze({
    owner: 'staticShadows',
    allowedAttrs: Object.freeze(['position']),
    maxTris: 150000,
  }),
  shadowBoss: Object.freeze({ owner: 'staticShadows', allowedAttrs: Object.freeze(['position']), maxTris: 4000 }),
  waterRefl: Object.freeze({
    owner: 'waterReflections',
    allowedAttrs: Object.freeze(['position', 'normal', 'aReflColor']),
    maxTris: 25000,
  }),
});

export const GPU_OCEAN_GRID_TIERS = Object.freeze({
  MOBILE: Object.freeze({ key: 'MOBILE', segX: 56, segZ: 72, tris: 8064 }),
  MID: Object.freeze({ key: 'MID', segX: 76, segZ: 96, tris: 14592 }),
  HIGH: Object.freeze({ key: 'HIGH', segX: 96, segZ: 120, tris: 23040 }),
});

export function resolveOceanGridTier(preset = 'HIGH', gpuProfile = null) {
  const t = String(preset || 'HIGH').toUpperCase();
  if (t === 'MOBILE') return GPU_OCEAN_GRID_TIERS.MOBILE;
  return gpuProfile?.id === 'TBDR_MOBILE' || t === 'PERFORMANCE' || t === 'BALANCED'
    ? GPU_OCEAN_GRID_TIERS.MID
    : GPU_OCEAN_GRID_TIERS.HIGH;
}

const OH = GPU_OCEAN_GRID_TIERS.HIGH.tris;
export const GPU_STAGE_BUDGETS = Object.freeze({
  S1_CORRIDOR: Object.freeze({ maxDrawCalls: 110, maxTris: 25000 + OH }),
  S1_BOSS: Object.freeze({ maxDrawCalls: 100, maxTris: 25000 + OH }),
  S2_CANYON: Object.freeze({ maxDrawCalls: 110, maxTris: 35000 + OH }),
  S2_BOSS: Object.freeze({ maxDrawCalls: 105, maxTris: 35000 + OH }),
  S3_AMAZON: Object.freeze({ maxDrawCalls: 185, maxTris: 130000 }),
  S3_BOSS: Object.freeze({ maxDrawCalls: 200, maxTris: 40000 + OH }),
});

const PYRO_KEYS =
  'singlePhaseFlow maxPuffsPerExplosion maxRenderedPuffs puffSizeMul maxSparks maxTrailPuffs maxFlames maxOceanLights sparkBurstMul';
const PYRO_LOW = mk(PYRO_KEYS, [true, 5, 160, 1.12, 72, 72, 24, 1, 0.55]);
export const GPU_PYRO_BUDGETS = Object.freeze({
  MOBILE: PYRO_LOW,
  PERFORMANCE: PYRO_LOW,
  BALANCED: mk(PYRO_KEYS, [false, 7, 240, 1.18, 128, 112, 40, 2, 0.8]),
  HIGH: mk(PYRO_KEYS, [false, 8, 320, 1.22, 160, 144, 56, 2, 1.0]),
  ULTRA: mk(PYRO_KEYS, [false, 9, 400, 1.24, 192, 160, 64, 2, 1.15]),
});

const REFL_KEYS = 'mode label enabled size interval halfFloat';
export const GPU_SHIP_REFL_BUDGETS = Object.freeze({
  0: mk(REFL_KEYS, [0, 'Off', false, 0, 0, false]),
  1: mk(REFL_KEYS, [1, 'Cube 32px (Eco)', true, 32, 2, false]),
  2: mk(REFL_KEYS, [2, 'Cube 64px (1/2)', true, 64, 2, false]),
  3: mk(REFL_KEYS, [3, 'Cube 64px (Full)', true, 64, 1, true]),
  4: mk(REFL_KEYS, [4, 'Cube 128px (Ultra)', true, 128, 1, true]),
});

export const resolveVramBudgetMB = (p) => GPU_VRAM_BUDGET_MB[p] ?? GPU_VRAM_BUDGET_MB.HIGH;
export const GPU_TEXTURE_SIZE_TIERS = Object.freeze({
  compact: 128,
  standard: 256,
  mobileCompactPresets: Object.freeze(['MOBILE', 'PERFORMANCE', 'BALANCED']),
});

export function resolveProceduralTextureSize(settings, gpuProfile = null, isCoarse = false) {
  const preset = String(settings?.preset || 'HIGH').toUpperCase();
  if (preset === 'MOBILE') return 128;
  return (gpuProfile?.id === 'TBDR_MOBILE' || Boolean(isCoarse)) &&
    GPU_TEXTURE_SIZE_TIERS.mobileCompactPresets.includes(preset)
    ? 128
    : 256;
}

export function resolveRockTextureSize(settings, gpuProfile = null, isCoarse = false) {
  const base = resolveProceduralTextureSize(settings, gpuProfile, isCoarse);
  const preset = String(settings?.preset || 'HIGH').toUpperCase();
  const isMobile = gpuProfile?.id === 'TBDR_MOBILE' || Boolean(isCoarse);
  return !isMobile && (preset === 'HIGH' || preset === 'ULTRA') ? 512 : base;
}

export const DRS_MSAA_SCALE_BUCKETS = Object.freeze([65, 80, 100, 125]);
export function quantizeMsaaDrsScale(resScale) {
  const raw = Math.max(25, Number(resScale) || 100);
  let chosen = DRS_MSAA_SCALE_BUCKETS[0];
  for (const b of DRS_MSAA_SCALE_BUCKETS) if (b <= raw) chosen = b;
  return chosen;
}

export const resolvePyroBudget = (p = 'HIGH') =>
  GPU_PYRO_BUDGETS[String(p || 'HIGH').toUpperCase()] || GPU_PYRO_BUDGETS.HIGH;
export function resolveShipReflectionBudget(s) {
  const raw = typeof s === 'number' ? s : Number.parseInt(s?.shipReflectionMode, 10);
  return (
    GPU_SHIP_REFL_BUDGETS[Number.isFinite(raw) ? Math.max(0, Math.min(4, raw)) : 3] || GPU_SHIP_REFL_BUDGETS[3]
  );
}
