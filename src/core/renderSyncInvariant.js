/**
 * Single Source of Truth (SSOT) universal rendering-synchronization contract.
 *
 * Level-agnostic O(1) invariant rules that scale cleanly from 3 to 100+ sectors without
 * hand-writing per-pair (S_i -> S_j) checks:
 *   1. GI_NOT_PREBAKED       — prebaked bundle loaded, active source === 'prebaked', 0 runtime bakes
 *   2. GI_LEVEL_MISMATCH     — active GI probe volume matches `state.level`
 *   3. GI_PERIODIC_MISMATCH  — periodic vs Boss Arena mode matches `(phase === 1 || bossApproachActive)`
 *   4. PMREM_BIOME_MISMATCH  — specular `scene.environment` PMREM matches `resolveSectorBiomeSpec(level).biomeId`
 *   5. BIOME_WEIGHTS_MISMATCH — sky/ocean/fog/analytic-GI biome weights match active sector with 0 lag
 *   6. GI_WATER_Y_MISMATCH   — active GI water plane matches `state.plateauY`
 */

export const SECTOR_BIOME_TABLE = Object.freeze({
  1: Object.freeze({ level: 1, biomeId: 0, canyonMix: 0, jungleMix: 0, entryWaterY: 0, bossWaterY: 0 }),
  2: Object.freeze({ level: 2, biomeId: 1, canyonMix: 1, jungleMix: 0, entryWaterY: 0, bossWaterY: 0 }),
  3: Object.freeze({ level: 3, biomeId: 2, canyonMix: 0, jungleMix: 1, entryWaterY: 14, bossWaterY: 0 }),
});

/** Returns all registered canonical sector level numbers in ascending order. */
export function getRegisteredSectorLevels() {
  return Object.keys(SECTOR_BIOME_TABLE)
    .map((k) => Number.parseInt(k, 10))
    .sort((a, b) => a - b);
}

/** Resolves the canonical biome target specification for any sector level `1..N`. */
export function resolveSectorBiomeSpec(level = 1) {
  return SECTOR_BIOME_TABLE[level] || SECTOR_BIOME_TABLE[1];
}

function checkPrebakedRules(violations, giStats, requirePrebaked) {
  if (!requirePrebaked) return;
  if (!giStats.bundleLoaded || giStats.source !== 'prebaked' || giStats.bakesTotal !== 0) {
    violations.push(
      `GI_NOT_PREBAKED(loaded=${Boolean(giStats.bundleLoaded)},source=${giStats.source},bakes=${giStats.bakesTotal})`
    );
  }
}

function checkBiomeWeightRules(violations, state, spec, eps) {
  const canyonMix = state.biomeMix || 0;
  const jungleMix = state.jungleMix || 0;
  if (Math.abs(canyonMix - spec.canyonMix) > eps || Math.abs(jungleMix - spec.jungleMix) > eps) {
    violations.push(
      `BIOME_WEIGHTS_MISMATCH(got=[${canyonMix.toFixed(3)},${jungleMix.toFixed(3)}],exp=[${spec.canyonMix},${spec.jungleMix}])`
    );
  }
}

/**
 * Evaluates the universal O(1) render-sync invariant for ANY active sector/phase/frame.
 * Pure & allocation-light when `ok === true` (safe to call on every rendered frame).
 */
export function evaluateRenderSyncInvariant({
  state,
  giStats,
  pmremBiome = null,
  expectedScrollPhaseZ = null,
  requirePrebaked = true,
  epsilon = 1e-3,
} = {}) {
  const violations = [];
  if (!state || !giStats) {
    violations.push('MISSING_STATE_OR_GI_STATS');
    return { ok: false, level: 0, phase: 0, periodic: false, violations };
  }

  const level = state.level || 1;
  const phase = state.fsm?.activePhase ?? 1;
  const expectedPeriodic = phase === 1 || Boolean(state.bossApproachActive);
  const expectedWaterY = state.plateauY || 0;
  const spec = resolveSectorBiomeSpec(level);

  checkPrebakedRules(violations, giStats, requirePrebaked);

  if (giStats.activeLevel !== level) {
    violations.push(`GI_LEVEL_MISMATCH(got=${giStats.activeLevel},exp=${level})`);
  }
  if (giStats.periodic !== expectedPeriodic) {
    violations.push(`GI_PERIODIC_MISMATCH(got=${giStats.periodic},exp=${expectedPeriodic})`);
  }
  if (pmremBiome !== null && pmremBiome !== undefined && pmremBiome !== spec.biomeId) {
    violations.push(`PMREM_BIOME_MISMATCH(got=${pmremBiome},exp=${spec.biomeId})`);
  }
  checkBiomeWeightRules(violations, state, spec, epsilon);

  if (Math.abs((giStats.waterY || 0) - expectedWaterY) > 1e-2) {
    violations.push(`GI_WATER_Y_MISMATCH(got=${giStats.waterY},exp=${expectedWaterY})`);
  }
  if (
    expectedPeriodic &&
    Number.isFinite(expectedScrollPhaseZ) &&
    Math.abs((giStats.scrollDeltaZ || 0) - expectedScrollPhaseZ) > 0.05
  ) {
    violations.push(
      `GI_SCROLL_PHASE_MISMATCH(got=${giStats.scrollDeltaZ},exp=${Math.round(expectedScrollPhaseZ * 100) / 100})`
    );
  }

  return {
    ok: violations.length === 0,
    level,
    phase,
    periodic: expectedPeriodic,
    fsmState: state.fsm?.current || 'UNKNOWN',
    violations,
  };
}

/** Throws an explicit diagnostic error if any universal render-sync law is violated. */
export function assertRenderSyncInvariant(ctx) {
  const res = evaluateRenderSyncInvariant(ctx);
  if (!res.ok) {
    throw new Error(
      `Render sync invariant failed at L${res.level} P${res.phase} (${res.fsmState}): ${res.violations.join('; ')}`
    );
  }
  return res;
}
