/**
 * Single Source of Truth (SSOT) for GPU resource budgets and pass contracts across all presets.
 * Pure foundational module (zero Three.js, zero DOM) consumed by `gpuResourceManager.js`,
 * `vramAudit.js`, `scripts/audit_vram.mjs` (`task audit:gpu`), and unit tests.
 */

export const GPU_VRAM_BUDGET_MB = Object.freeze({
  MOBILE: 42,
  PERFORMANCE: 48,
  BALANCED: 55,
  HIGH: 72,
  ULTRA: 130,
});

export const GPU_SHADER_BUDGET = Object.freeze({
  /** Hard ceiling for compiled WebGL2 programs after visiting all 3 sectors & bosses. */
  maxPrograms: 95,
  /** Target ceiling after Lot 2 shader deduplication (enemyDebris / ArwingRig / waterfallMat). */
  targetProgramsAfterDedup: 85,
  /** Max allowed identical GLSL shader program duplicates in strict governance mode. */
  maxDuplicatePrograms: 0,
});

export const GPU_PASS_CONTRACTS = Object.freeze({
  shadowStatic: Object.freeze({
    owner: 'staticShadows',
    allowedAttrs: Object.freeze(['position']),
    maxTris: 150000,
  }),
  shadowBoss: Object.freeze({
    owner: 'staticShadows',
    allowedAttrs: Object.freeze(['position']),
    maxTris: 4000,
  }),
  waterRefl: Object.freeze({
    owner: 'waterReflections',
    allowedAttrs: Object.freeze(['position', 'normal', 'aReflColor']),
    maxTris: 25000,
  }),
});

/**
 * SSOT ocean Gerstner swell grid subdivisions & triangle counts (`segX * segZ * 2`).
 * Consumed by `buildOceanSurfaceGeometry` (`environment.js`), `GPU_STAGE_BUDGETS`, and tests.
 */
export const GPU_OCEAN_GRID_TIERS = Object.freeze({
  MOBILE: Object.freeze({ key: 'MOBILE', segX: 56, segZ: 72, tris: 56 * 72 * 2 }),
  MID: Object.freeze({ key: 'MID', segX: 76, segZ: 96, tris: 76 * 96 * 2 }),
  HIGH: Object.freeze({ key: 'HIGH', segX: 96, segZ: 120, tris: 96 * 120 * 2 }),
});

/** Resolves the ocean swell mesh tier for a preset + GPU profile (caps TBDR mobile GPUs to MID `76×96`). */
export function resolveOceanGridTier(preset = 'HIGH', gpuProfile = null) {
  const tier = String(preset || 'HIGH').toUpperCase();
  if (tier === 'MOBILE') return GPU_OCEAN_GRID_TIERS.MOBILE;
  const isTbdrMobile = gpuProfile?.id === 'TBDR_MOBILE';
  if (isTbdrMobile || tier === 'PERFORMANCE' || tier === 'BALANCED') {
    return GPU_OCEAN_GRID_TIERS.MID;
  }
  return GPU_OCEAN_GRID_TIERS.HIGH;
}

const OCEAN_HIGH_TRIS = GPU_OCEAN_GRID_TIERS.HIGH.tris;

/**
 * Per-stage Desktop `HIGH` draw-call and triangle budgets verified by `task audit:vram`.
 * Includes the `+23 040` tris (`96×120` Gerstner swell grid, `GPU_OCEAN_GRID_TIERS.HIGH.tris`)
 * introduced in PR #62 on ocean/canyon/boss arenas (S3 Amazon already budgets 130k for foliage).
 */
export const GPU_STAGE_BUDGETS = Object.freeze({
  S1_CORRIDOR: Object.freeze({ maxDrawCalls: 110, maxTris: 25000 + OCEAN_HIGH_TRIS }),
  S1_BOSS: Object.freeze({ maxDrawCalls: 100, maxTris: 25000 + OCEAN_HIGH_TRIS }),
  S2_CANYON: Object.freeze({ maxDrawCalls: 110, maxTris: 25000 + OCEAN_HIGH_TRIS }),
  S2_BOSS: Object.freeze({ maxDrawCalls: 105, maxTris: 25000 + OCEAN_HIGH_TRIS }),
  S3_AMAZON: Object.freeze({ maxDrawCalls: 185, maxTris: 130000 }),
  S3_BOSS: Object.freeze({ maxDrawCalls: 200, maxTris: 40000 + OCEAN_HIGH_TRIS }),
});

/**
 * Preset-scaled pyrotechnics budgets (Lots Pyro-1 & Pyro-2): fillrate, puffs, sparks, smoke trails & flames.
 * Note: `maxOceanLights` caps shared dynamic explosion lights (`1 | 2`) for both ocean and Arwing hull shaders.
 */
export const GPU_PYRO_BUDGETS = Object.freeze({
  MOBILE: Object.freeze({
    singlePhaseFlow: true,
    maxPuffsPerExplosion: 5,
    maxRenderedPuffs: 160,
    puffSizeMul: 1.12,
    maxSparks: 72,
    maxTrailPuffs: 72,
    maxFlames: 24,
    maxOceanLights: 1,
    sparkBurstMul: 0.55,
  }),
  PERFORMANCE: Object.freeze({
    singlePhaseFlow: true,
    maxPuffsPerExplosion: 5,
    maxRenderedPuffs: 160,
    puffSizeMul: 1.12,
    maxSparks: 72,
    maxTrailPuffs: 72,
    maxFlames: 24,
    maxOceanLights: 1,
    sparkBurstMul: 0.55,
  }),
  BALANCED: Object.freeze({
    singlePhaseFlow: false,
    maxPuffsPerExplosion: 7,
    maxRenderedPuffs: 240,
    puffSizeMul: 1.18,
    maxSparks: 128,
    maxTrailPuffs: 112,
    maxFlames: 40,
    maxOceanLights: 2,
    sparkBurstMul: 0.8,
  }),
  HIGH: Object.freeze({
    singlePhaseFlow: false,
    maxPuffsPerExplosion: 8,
    maxRenderedPuffs: 320,
    puffSizeMul: 1.22,
    maxSparks: 160,
    maxTrailPuffs: 144,
    maxFlames: 56,
    maxOceanLights: 2,
    sparkBurstMul: 1.0,
  }),
  ULTRA: Object.freeze({
    singlePhaseFlow: false,
    maxPuffsPerExplosion: 9,
    maxRenderedPuffs: 400,
    puffSizeMul: 1.24,
    maxSparks: 192,
    maxTrailPuffs: 160,
    maxFlames: 64,
    maxOceanLights: 2,
    sparkBurstMul: 1.15,
  }),
});

/** Preset-scaled dynamic 360° Arwing hull/canopy reflection cubemap budgets (time-sliced 1 face/step, native WebGL2 mipmaps). */
export const GPU_SHIP_REFL_BUDGETS = Object.freeze({
  0: Object.freeze({ mode: 0, label: 'Off', enabled: false, size: 0, interval: 0, halfFloat: false }),
  1: Object.freeze({ mode: 1, label: 'Cube 32px (Eco)', enabled: true, size: 32, interval: 2, halfFloat: false }),
  2: Object.freeze({ mode: 2, label: 'Cube 64px (1/2)', enabled: true, size: 64, interval: 2, halfFloat: false }),
  3: Object.freeze({ mode: 3, label: 'Cube 64px (Full)', enabled: true, size: 64, interval: 1, halfFloat: true }),
  4: Object.freeze({
    mode: 4,
    label: 'Cube 128px (Ultra)',
    enabled: true,
    size: 128,
    interval: 1,
    halfFloat: true,
  }),
});

/** Resolves the VRAM ceiling (MB) for a preset name, falling back cleanly to HIGH. */
export function resolveVramBudgetMB(presetName) {
  return GPU_VRAM_BUDGET_MB[presetName] ?? GPU_VRAM_BUDGET_MB.HIGH;
}

/**
 * SSOT procedural PBR texture dimensions by preset & GPU profile (R10a).
 * Keeps `128²` on MOBILE as well as PERFORMANCE/BALANCED on mobile TBDR / coarse-pointer
 * devices (-75% map VRAM & texture fetch bandwidth vs `256²`).
 */
export const GPU_TEXTURE_SIZE_TIERS = Object.freeze({
  compact: 128,
  standard: 256,
  mobileCompactPresets: Object.freeze(['MOBILE', 'PERFORMANCE', 'BALANCED']),
});

/** Resolves procedural texture resolution (`128` or `256`) for active preset and GPU profile. */
export function resolveProceduralTextureSize(settings, gpuProfile = null, isCoarse = false) {
  const preset = String(settings?.preset || 'HIGH').toUpperCase();
  if (preset === 'MOBILE') return GPU_TEXTURE_SIZE_TIERS.compact;
  const mobileLike = gpuProfile?.id === 'TBDR_MOBILE' || Boolean(isCoarse);
  if (mobileLike && GPU_TEXTURE_SIZE_TIERS.mobileCompactPresets.includes(preset)) {
    return GPU_TEXTURE_SIZE_TIERS.compact;
  }
  return GPU_TEXTURE_SIZE_TIERS.standard;
}

/**
 * SSOT discrete DRS scale buckets used when hardware HDR MSAA > 0 (R4b).
 * Quantizing scale steps prevents full `WebGLRenderTarget` + 11-RT bloom reallocations on every 5% DRS step.
 */
export const DRS_MSAA_SCALE_BUCKETS = Object.freeze([65, 80, 100, 125]);

/** Quantizes a requested DRS percentage to the nearest discrete MSAA bucket (at or below requested, clamped). */
export function quantizeMsaaDrsScale(resScale) {
  const raw = Math.max(25, Number(resScale) || 100);
  let chosen = DRS_MSAA_SCALE_BUCKETS[0];
  for (let i = 0; i < DRS_MSAA_SCALE_BUCKETS.length; i++) {
    const b = DRS_MSAA_SCALE_BUCKETS[i];
    if (b <= raw) chosen = b;
  }
  return chosen;
}

/** Resolves pyrotechnics budgets for a preset name, falling back cleanly to HIGH. */
export function resolvePyroBudget(presetName = 'HIGH') {
  const key = String(presetName || 'HIGH').toUpperCase();
  return GPU_PYRO_BUDGETS[key] || GPU_PYRO_BUDGETS.HIGH;
}

/** Resolves dynamic Arwing cubemap reflection tier from settings (`shipReflectionMode` 0..4). */
export function resolveShipReflectionBudget(settingsOrMode) {
  const raw =
    typeof settingsOrMode === 'number' ? settingsOrMode : Number.parseInt(settingsOrMode?.shipReflectionMode, 10);
  const mode = Number.isFinite(raw) ? Math.max(0, Math.min(4, raw)) : 3;
  return GPU_SHIP_REFL_BUDGETS[mode] || GPU_SHIP_REFL_BUDGETS[3];
}
