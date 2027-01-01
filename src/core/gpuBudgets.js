// @ts-check
/**
 * @typedef {Object} OceanGridTier
 * @property {'MOBILE' | 'MID' | 'HIGH'} key Tier identifier.
 * @property {number} segX Longitudinal grid subdivisions across width.
 * @property {number} segZ Depth grid subdivisions along corridor Z.
 * @property {number} tris Total mesh triangles (`2 * segX * segZ`).
 */

/**
 * @typedef {Object} PyroBudget
 * @property {boolean} singlePhaseFlow Merge smoke/fire into a single-phase flow pass when true.
 * @property {number} maxPuffsPerExplosion Max smoke/explosion puffs spawned per detonation.
 * @property {number} maxRenderedPuffs Global pool cap on active rendered puffs.
 * @property {number} puffSizeMul Scale multiplier applied to puff sprites (compensates lower counts).
 * @property {number} maxSparks Global pool cap on spark particles.
 * @property {number} maxTrailPuffs Global pool cap on missile/engine trail puffs.
 * @property {number} maxFlames Global pool cap on flame billboards.
 * @property {number} maxOceanLights Max dynamic explosion point lights affecting ocean water.
 * @property {number} sparkBurstMul Multiplier on per-burst spark spawn counts.
 */

/**
 * @typedef {Object} ShipReflectionBudget
 * @property {number} mode Integer reflection tier (`0..4`).
 * @property {string} label Human-readable tier label (UI only).
 * @property {boolean} enabled Whether dynamic ship environment cubemap capture is active.
 * @property {number} size Cubemap face resolution in pixels (`0`, `32`, `64`, or `128`).
 * @property {number} interval Frame cadence between cubemap re-captures (`0` when disabled, `1` = every frame).
 * @property {boolean} halfFloat Uses `HalfFloatType` HDR cubemap target when true, `UnsignedByteType` otherwise.
 */

/** @type {(keys: string, vals: any[]) => any} */
const mk = (keys, vals) => Object.freeze(Object.fromEntries(keys.split(' ').map((k, i) => [k, vals[i]])));

/**
 * Target GPU VRAM ceiling in megabytes (MB) per quality preset.
 * @type {Readonly<Record<import('./types.js').QualityPreset, number>>}
 */
export const GPU_VRAM_BUDGET_MB = Object.freeze({
  MOBILE: 42,
  PERFORMANCE: 48,
  BALANCED: 60,
  HIGH: 96,
  ULTRA: 160,
});

/**
 * Compiled WebGLProgram ceiling and deduplication policy enforced by `vramAudit`.
 */
export const GPU_SHADER_BUDGET = Object.freeze({
  maxPrograms: 95,
  targetProgramsAfterDedup: 85,
  maxDuplicatePrograms: 0,
});

/**
 * Render-pass isolation contracts defining pass owners, allowed vertex attributes, and max triangle counts.
 */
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

/**
 * Ocean mesh tessellation tiers (`MOBILE`, `MID`, `HIGH`) shared between water geometry and stage budgets.
 * @type {Readonly<Record<'MOBILE' | 'MID' | 'HIGH', OceanGridTier>>}
 */
export const GPU_OCEAN_GRID_TIERS = Object.freeze({
  MOBILE: Object.freeze({ key: 'MOBILE', segX: 56, segZ: 72, tris: 8064 }),
  MID: Object.freeze({ key: 'MID', segX: 76, segZ: 96, tris: 14592 }),
  HIGH: Object.freeze({ key: 'HIGH', segX: 96, segZ: 120, tris: 23040 }),
});

/**
 * Selects the ocean tessellation tier for a given quality preset and hardware GPU profile.
 * @param {string} [preset='HIGH'] Active quality preset name.
 * @param {import('./types.js').GpuProfile | null} [gpuProfile=null] Detected hardware GPU profile.
 * @returns {OceanGridTier} Frozen ocean grid specification.
 */
export function resolveOceanGridTier(preset = 'HIGH', gpuProfile = null) {
  const t = String(preset || 'HIGH').toUpperCase();
  if (t === 'MOBILE') return GPU_OCEAN_GRID_TIERS.MOBILE;
  return gpuProfile?.id === 'TBDR_MOBILE' || t === 'PERFORMANCE' || t === 'BALANCED'
    ? GPU_OCEAN_GRID_TIERS.MID
    : GPU_OCEAN_GRID_TIERS.HIGH;
}

const OH = GPU_OCEAN_GRID_TIERS.HIGH.tris;

/**
 * Per-stage and per-boss draw-call and triangle ceilings (SSOT-linked to `GPU_OCEAN_GRID_TIERS.HIGH.tris` on ocean stages).
 * @type {Readonly<Record<'S1_CORRIDOR' | 'S1_BOSS' | 'S2_CANYON' | 'S2_BOSS' | 'S3_AMAZON' | 'S3_BOSS', { maxDrawCalls: number, maxTris: number }>>}
 */
export const GPU_STAGE_BUDGETS = Object.freeze({
  S1_CORRIDOR: Object.freeze({ maxDrawCalls: 110, maxTris: 30000 + OH }),
  S1_BOSS: Object.freeze({ maxDrawCalls: 100, maxTris: 25000 + OH }),
  S2_CANYON: Object.freeze({ maxDrawCalls: 110, maxTris: 35000 + OH }),
  S2_BOSS: Object.freeze({ maxDrawCalls: 105, maxTris: 35000 + OH }),
  S3_AMAZON: Object.freeze({ maxDrawCalls: 185, maxTris: 130000 }),
  S3_BOSS: Object.freeze({ maxDrawCalls: 200, maxTris: 48000 + OH }),
});

const PYRO_KEYS =
  'singlePhaseFlow maxPuffsPerExplosion maxRenderedPuffs puffSizeMul maxSparks maxTrailPuffs maxFlames maxOceanLights sparkBurstMul';
const PYRO_LOW = mk(PYRO_KEYS, [true, 5, 160, 1.12, 72, 72, 24, 1, 0.55]);

/**
 * Particle, flame, spark, and dynamic ocean-light caps keyed by quality preset.
 * @type {Readonly<Record<import('./types.js').QualityPreset, PyroBudget>>}
 */
export const GPU_PYRO_BUDGETS = Object.freeze({
  MOBILE: PYRO_LOW,
  PERFORMANCE: PYRO_LOW,
  BALANCED: mk(PYRO_KEYS, [false, 7, 240, 1.18, 128, 112, 40, 2, 0.8]),
  HIGH: mk(PYRO_KEYS, [false, 8, 320, 1.22, 160, 144, 56, 2, 1.0]),
  ULTRA: mk(PYRO_KEYS, [false, 9, 400, 1.24, 192, 160, 64, 2, 1.15]),
});

const REFL_KEYS = 'mode label enabled size interval halfFloat';

/**
 * Dynamic Arwing cubemap reflection budgets keyed by integer tier (`0..4`).
 * @type {Readonly<Record<number, ShipReflectionBudget>>}
 */
export const GPU_SHIP_REFL_BUDGETS = Object.freeze({
  0: mk(REFL_KEYS, [0, 'Off', false, 0, 0, false]),
  1: mk(REFL_KEYS, [1, 'Cube 32px (Eco)', true, 32, 2, false]),
  2: mk(REFL_KEYS, [2, 'Cube 64px (1/2)', true, 64, 2, false]),
  3: mk(REFL_KEYS, [3, 'Cube 64px (Full)', true, 64, 1, true]),
  4: mk(REFL_KEYS, [4, 'Cube 128px (Ultra)', true, 128, 1, true]),
});

/**
 * Returns the target VRAM budget in MB for `p`, defaulting to `HIGH` (`96` MB) on unknown presets.
 * @param {string} p Quality preset name.
 * @returns {number} VRAM budget in megabytes (MB).
 */
export const resolveVramBudgetMB = (p) => GPU_VRAM_BUDGET_MB[p] ?? GPU_VRAM_BUDGET_MB.HIGH;

/**
 * Procedural texture dimension tiers (`128` vs `256` px) and preset list downgraded on mobile/coarse devices.
 */
export const GPU_TEXTURE_SIZE_TIERS = Object.freeze({
  compact: 128,
  standard: 256,
  mobileCompactPresets: Object.freeze(['MOBILE', 'PERFORMANCE', 'BALANCED']),
});

/**
 * Resolves the square procedural texture dimension (`128` or `256` px).
 * Single Source of Truth shared with early `<head>` boot prefetching (`bootPrefetch.js`).
 * @param {(Partial<Omit<import('./types.js').Settings, 'preset'>> & { preset?: string }) | null | undefined} settings User settings object.
 * @param {import('./types.js').GpuProfile | null} [gpuProfile=null] Detected hardware GPU profile.
 * @param {boolean} [isCoarse=false] True on coarse-pointer (touch) viewports.
 * @returns {128 | 256} Texture width/height in pixels.
 */
export function resolveProceduralTextureSize(settings, gpuProfile = null, isCoarse = false) {
  const preset = String(settings?.preset || 'HIGH').toUpperCase();
  if (preset === 'MOBILE') return 128;
  return (gpuProfile?.id === 'TBDR_MOBILE' || Boolean(isCoarse)) &&
    GPU_TEXTURE_SIZE_TIERS.mobileCompactPresets.includes(preset)
    ? 128
    : 256;
}

/**
 * Resolves the rock/terrain procedural texture dimension (`128`, `256`, or `512` px).
 * Upgrades to `512` px only on non-mobile `HIGH`/`ULTRA` runs.
 * @param {(Partial<Omit<import('./types.js').Settings, 'preset'>> & { preset?: string }) | null | undefined} settings User settings object.
 * @param {import('./types.js').GpuProfile | null} [gpuProfile=null] Detected hardware GPU profile.
 * @param {boolean} [isCoarse=false] True on coarse-pointer (touch) viewports.
 * @returns {128 | 256 | 512} Texture width/height in pixels.
 */
export function resolveRockTextureSize(settings, gpuProfile = null, isCoarse = false) {
  const base = resolveProceduralTextureSize(settings, gpuProfile, isCoarse);
  const preset = String(settings?.preset || 'HIGH').toUpperCase();
  const isMobile = gpuProfile?.id === 'TBDR_MOBILE' || Boolean(isCoarse);
  return !isMobile && (preset === 'HIGH' || preset === 'ULTRA') ? 512 : base;
}

/**
 * Discrete resolution-scale percentage buckets (`%`) used when MSAA is active to avoid
 * render-target reallocations during Dynamic Resolution Scaling (DRS).
 * @type {readonly number[]}
 */
export const DRS_MSAA_SCALE_BUCKETS = Object.freeze([65, 80, 100, 125]);

/**
 * Quantizes an arbitrary resolution scale percentage (`>= 25`) down to the nearest `DRS_MSAA_SCALE_BUCKETS` step.
 * @param {number} resScale Target resolution scale percentage (e.g. `65..125`).
 * @returns {number} Discrete scale bucket (`65`, `80`, `100`, or `125`).
 */
export function quantizeMsaaDrsScale(resScale) {
  const raw = Math.max(25, Number(resScale) || 100);
  let chosen = DRS_MSAA_SCALE_BUCKETS[0];
  for (const b of DRS_MSAA_SCALE_BUCKETS) if (b <= raw) chosen = b;
  return chosen;
}

/**
 * Resolves the VFX particle/light budget for quality preset `p`, defaulting to `HIGH`.
 * @param {string} [p='HIGH'] Quality preset name (case-insensitive).
 * @returns {PyroBudget} Frozen pyro VFX budget specification.
 */
export const resolvePyroBudget = (p = 'HIGH') =>
  GPU_PYRO_BUDGETS[String(p || 'HIGH').toUpperCase()] || GPU_PYRO_BUDGETS.HIGH;

/**
 * Resolves the Arwing dynamic cubemap reflection budget from a numeric tier or settings object.
 * Clamps parsed tiers to `[0, 4]` and falls back to tier `3` (`Cube 64px (Full)`) when unset/invalid.
 * @param {number | Partial<import('./types.js').Settings> | null | undefined} s Tier integer or settings object.
 * @returns {ShipReflectionBudget} Frozen ship reflection budget specification.
 */
export function resolveShipReflectionBudget(s) {
  const raw = typeof s === 'number' ? s : Number.parseInt(/** @type {any} */ (s?.shipReflectionMode), 10);
  return (
    GPU_SHIP_REFL_BUDGETS[Number.isFinite(raw) ? Math.max(0, Math.min(4, raw)) : 3] || GPU_SHIP_REFL_BUDGETS[3]
  );
}

const IGPU_MAX_PIXELS = 1920 * 1080;

/**
 * Resolves effective film grain & chromatic aberration intensities.
 * Zeroes both on low-bandwidth `IGPU_DESKTOP` / `TBDR_MOBILE` profiles outside `ULTRA`.
 * @param {{ preset?: string, grain?: number, ca?: number } | null | undefined} cfg
 * @param {{ id?: string } | null} [gpuProfile=null]
 * @returns {{ grain: number, ca: number }}
 */
export function resolveEffectivePostFxCosts(cfg, gpuProfile = null) {
  const isLowBw = gpuProfile?.id === 'IGPU_DESKTOP' || gpuProfile?.id === 'TBDR_MOBILE';
  const isUltra = String(cfg?.preset || '').toUpperCase() === 'ULTRA';
  if (isLowBw && !isUltra) return { grain: 0, ca: 0 };
  return { grain: Number(cfg?.grain) || 0, ca: Number(cfg?.ca) || 0 };
}

/**
 * Caps maximum render dimensions on `IGPU_DESKTOP` non-`ULTRA` to `<= 2,073,600` pixels (1080p ceiling).
 * @param {number} rawW
 * @param {number} rawH
 * @param {{ preset?: string } | null | undefined} cfg
 * @param {{ id?: string } | null} [gpuProfile=null]
 * @param {number} [minW=320]
 * @param {number} [minH=180]
 * @returns {{ width: number, height: number }}
 */
export function resolveCappedMaxDims(rawW, rawH, cfg, gpuProfile = null, minW = 320, minH = 180) {
  const isIgpu = gpuProfile?.id === 'IGPU_DESKTOP';
  const isUltra = String(cfg?.preset || '').toUpperCase() === 'ULTRA';
  const pixels = rawW * rawH;
  if (isIgpu && !isUltra && pixels > IGPU_MAX_PIXELS) {
    const s = Math.sqrt(IGPU_MAX_PIXELS / pixels);
    return {
      width: Math.max(minW, Math.round(rawW * s)),
      height: Math.max(minH, Math.round(rawH * s)),
    };
  }
  return { width: rawW, height: rawH };
}
