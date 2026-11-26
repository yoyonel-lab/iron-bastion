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
  maxPrograms: 125,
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

/** Resolves the VRAM ceiling (MB) for a preset name, falling back cleanly to HIGH. */
export function resolveVramBudgetMB(presetName) {
  return GPU_VRAM_BUDGET_MB[presetName] ?? GPU_VRAM_BUDGET_MB.HIGH;
}
