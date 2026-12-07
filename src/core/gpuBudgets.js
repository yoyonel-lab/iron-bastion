/**
 * Single Source of Truth (SSOT) for GPU resource budgets and pass contracts across all presets.
 * Pure foundational module (zero Three.js, zero DOM) consumed by `gpuResourceManager.js`,
 * `vramAudit.js`, `scripts/audit_vram.mjs` (`task audit:gpu`), and unit tests.
 */

export const GPU_VRAM_BUDGET_MB = Object.freeze({
  LEGACY: 38,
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
  LEGACY: Object.freeze({
    singlePhaseFlow: true,
    maxPuffsPerExplosion: 4,
    maxRenderedPuffs: 96,
    puffSizeMul: 1.08,
    maxSparks: 48,
    maxTrailPuffs: 40,
    maxFlames: 16,
    maxOceanLights: 0,
    sparkBurstMul: 0.45,
  }),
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
