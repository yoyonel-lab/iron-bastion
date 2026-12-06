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

export const GPU_STAGE_BUDGETS = Object.freeze({
  S1_CORRIDOR: Object.freeze({ maxDrawCalls: 110, maxTris: 25000 }),
  S1_BOSS: Object.freeze({ maxDrawCalls: 100, maxTris: 25000 }),
  S2_CANYON: Object.freeze({ maxDrawCalls: 110, maxTris: 25000 }),
  S2_BOSS: Object.freeze({ maxDrawCalls: 105, maxTris: 25000 }),
  S3_AMAZON: Object.freeze({ maxDrawCalls: 185, maxTris: 130000 }),
  S3_BOSS: Object.freeze({ maxDrawCalls: 200, maxTris: 50000 }),
});

/** Preset-scaled pyrotechnics budgets (Lots Pyro-1 & Pyro-2): fillrate, puffs, sparks, smoke trails & flames. */
export const GPU_PYRO_BUDGETS = Object.freeze({
  MOBILE: Object.freeze({
    singlePhaseFlow: true,
    maxPuffsPerExplosion: 5,
    maxRenderedPuffs: 160,
    puffSizeMul: 1.12,
    maxSparks: 72,
    maxTrailPuffs: 72,
    maxFlames: 24,
    sparkBurstMul: 0.55,
    trailRateMul: 0.65,
  }),
  PERFORMANCE: Object.freeze({
    singlePhaseFlow: true,
    maxPuffsPerExplosion: 5,
    maxRenderedPuffs: 160,
    puffSizeMul: 1.12,
    maxSparks: 72,
    maxTrailPuffs: 72,
    maxFlames: 24,
    sparkBurstMul: 0.55,
    trailRateMul: 0.65,
  }),
  BALANCED: Object.freeze({
    singlePhaseFlow: false,
    maxPuffsPerExplosion: 7,
    maxRenderedPuffs: 240,
    puffSizeMul: 1.18,
    maxSparks: 128,
    maxTrailPuffs: 112,
    maxFlames: 40,
    sparkBurstMul: 0.8,
    trailRateMul: 0.85,
  }),
  HIGH: Object.freeze({
    singlePhaseFlow: false,
    maxPuffsPerExplosion: 8,
    maxRenderedPuffs: 320,
    puffSizeMul: 1.22,
    maxSparks: 160,
    maxTrailPuffs: 144,
    maxFlames: 56,
    sparkBurstMul: 1.0,
    trailRateMul: 1.0,
  }),
  ULTRA: Object.freeze({
    singlePhaseFlow: false,
    maxPuffsPerExplosion: 9,
    maxRenderedPuffs: 400,
    puffSizeMul: 1.24,
    maxSparks: 192,
    maxTrailPuffs: 160,
    maxFlames: 64,
    sparkBurstMul: 1.15,
    trailRateMul: 1.15,
  }),
});

/** Resolves the VRAM ceiling (MB) for a preset name, falling back cleanly to HIGH. */
export function resolveVramBudgetMB(presetName) {
  return GPU_VRAM_BUDGET_MB[presetName] ?? GPU_VRAM_BUDGET_MB.HIGH;
}

/** Resolves pyrotechnics budgets for a preset name, falling back cleanly to HIGH. */
export function resolvePyroBudget(presetName = 'HIGH') {
  const key = String(presetName || 'HIGH').toUpperCase();
  return GPU_PYRO_BUDGETS[key] || GPU_PYRO_BUDGETS.HIGH;
}
