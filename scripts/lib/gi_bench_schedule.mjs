/**
 * Counterbalanced & seeded-random pass scheduler for GPU A/B benchmarks (`M5` / `scripts/bench_gi_gpu.mjs`).
 * Eliminates fixed-order thermal drift and shader/cache warm-up bias across `(preset, cut, mode)` passes
 * while remaining 100% deterministic and reproducible via explicit `order`, `rounds`, and `seed`.
 */

export const GI_BENCH_SCHEDULE_SPEC = Object.freeze({
  defaultOrder: 'balanced',
  validOrders: Object.freeze(['balanced', 'random', 'fixed']),
  defaultRounds: 1,
  maxRounds: 8,
  defaultSeed: 20261209,
});

/** Deterministic Mulberry32 PRNG returning floats in `[0, 1)`. */
export function createSeededRng(seed = GI_BENCH_SCHEDULE_SPEC.defaultSeed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Validates and normalizes schedule CLI options. */
export function normalizeScheduleOptions({
  order = GI_BENCH_SCHEDULE_SPEC.defaultOrder,
  rounds = GI_BENCH_SCHEDULE_SPEC.defaultRounds,
  seed = GI_BENCH_SCHEDULE_SPEC.defaultSeed,
} = {}) {
  const normOrder = String(order || GI_BENCH_SCHEDULE_SPEC.defaultOrder).toLowerCase();
  if (!GI_BENCH_SCHEDULE_SPEC.validOrders.includes(normOrder)) {
    throw new Error(
      `Invalid --order '${order}'. Expected one of: ${GI_BENCH_SCHEDULE_SPEC.validOrders.join(', ')}`
    );
  }
  const parsedRounds = Number.parseInt(String(rounds), 10);
  const normRounds = Number.isFinite(parsedRounds)
    ? Math.max(1, Math.min(GI_BENCH_SCHEDULE_SPEC.maxRounds, parsedRounds))
    : GI_BENCH_SCHEDULE_SPEC.defaultRounds;
  const parsedSeed = Number.parseInt(String(seed), 10);
  const normSeed = Number.isFinite(parsedSeed) ? parsedSeed >>> 0 : GI_BENCH_SCHEDULE_SPEC.defaultSeed;
  return Object.freeze({ order: normOrder, rounds: normRounds, seed: normSeed });
}

function fisherYatesShuffle(items, rng) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Orders `modes` for a single `(round, preset, cut)` block according to `order` strategy. */
export function orderModesForBlock(modes, { order, blockIndex, roundIndex, rng }) {
  const n = modes.length;
  if (n <= 1 || order === 'fixed') return [...modes];
  if (order === 'random') return fisherYatesShuffle(modes, rng);
  const shift = (blockIndex + Math.floor(roundIndex / 2)) % n;
  const rotated = modes.map((_, idx) => modes[(idx + shift) % n]);
  if (roundIndex % 2 === 1) rotated.reverse();
  return rotated;
}

function appendRoundPasses({ passes, presets, cuts, modes, config, round, rng }) {
  const reverseOuter = config.order === 'balanced' && round % 2 === 1;
  const roundPresets = reverseOuter ? [...presets].reverse() : [...presets];
  const roundCuts = reverseOuter ? [...cuts].reverse() : [...cuts];
  const totalBlocks = presets.length * cuts.length;
  let blockIndex = 0;

  for (const preset of roundPresets) {
    for (const cut of roundCuts) {
      const blockIdxForLatin = reverseOuter ? totalBlocks - 1 - blockIndex : blockIndex;
      const orderedModes = orderModesForBlock(modes, {
        order: config.order,
        blockIndex: blockIdxForLatin,
        roundIndex: round,
        rng,
      });
      for (let pos = 0; pos < orderedModes.length; pos++) {
        passes.push({
          passIndex: passes.length,
          round,
          blockIndex,
          positionInBlock: pos,
          preset,
          cut,
          mode: orderedModes[pos],
        });
      }
      blockIndex++;
    }
  }
}

/**
 * Generates the flat pass schedule across `rounds × presets × cuts × modes`.
 * In `balanced` mode, odd rounds reverse preset/cut/mode sequences (ABBA mirror) and shift blocks
 * via a cyclic Latin square so every mode occupies every block position equally.
 */
export function buildBenchSchedule({ presets, cuts, modes, order, rounds, seed }) {
  const config = normalizeScheduleOptions({ order, rounds, seed });
  const rng = createSeededRng(config.seed);
  const passes = [];
  for (let round = 0; round < config.rounds; round++) {
    appendRoundPasses({ passes, presets, cuts, modes, config, round, rng });
  }
  return { config, passes };
}

function medianOf(values, digits = 2) {
  const nums = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  const raw = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) * 0.5;
  return Number(raw.toFixed(digits));
}

function meanOf(values, digits = 3) {
  const nums = values.filter((v) => Number.isFinite(v));
  if (!nums.length) return null;
  return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(digits));
}

function summarizeGroupRows(group) {
  const first = group[0];
  const bursts = group.map((r) => r.burstMs).filter((v) => Number.isFinite(v));
  const burstSpreadMs = bursts.length > 1 ? Number((Math.max(...bursts) - Math.min(...bursts)).toFixed(3)) : 0;
  return {
    preset: first.preset,
    cut: first.cut,
    mode: first.mode,
    res: first.res,
    rounds: group.length,
    positions: group.map((r) => r.positionInBlock).join(','),
    frames: Math.round(
      meanOf(
        group.map((r) => r.frames),
        0
      ) || 0
    ),
    avgFps: medianOf(
      group.map((r) => r.avgFps),
      1
    ),
    low1Fps: medianOf(
      group.map((r) => r.low1Fps),
      1
    ),
    p50Ms: medianOf(
      group.map((r) => r.p50Ms),
      2
    ),
    simMs: medianOf(
      group.map((r) => r.simMs),
      3
    ),
    prepMs: medianOf(
      group.map((r) => r.prepMs),
      3
    ),
    subMs: medianOf(
      group.map((r) => r.subMs),
      3
    ),
    gpuSceneMs: medianOf(
      group.map((r) => r.gpuSceneMs),
      3
    ),
    drawCalls: Math.round(
      meanOf(
        group.map((r) => r.drawCalls),
        0
      ) || 0
    ),
    tris: Math.round(
      meanOf(
        group.map((r) => r.tris),
        0
      ) || 0
    ),
    burstMs: medianOf(bursts, 3),
    burstSpreadMs,
    loadMs: first.loadMs ?? 0,
    bakesTotal: first.bakesTotal ?? 0,
    bakeMs: first.bakeMs ?? 0,
    vramKib: first.vramKib ?? 0,
  };
}

function groupPassRows(passRows) {
  const groups = new Map();
  for (const row of passRows) {
    const key = `${row.preset}|${row.cut}|${row.mode}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

function buildCanonicalRows(groups, { presets, cuts, modes }) {
  const canonicalRows = [];
  for (const preset of presets) {
    for (const cut of cuts) {
      for (const mode of modes) {
        const label = typeof mode === 'string' ? mode : mode.label;
        const group = groups.get(`${preset}|${cut}|${label}`);
        if (group?.length) canonicalRows.push(summarizeGroupRows(group));
      }
    }
  }
  return canonicalRows;
}

function buildOrderPositionStats(passRows) {
  const byPos = new Map();
  for (const row of passRows) {
    const p = row.positionInBlock ?? 0;
    if (!byPos.has(p)) byPos.set(p, []);
    byPos.get(p).push(row);
  }
  return [...byPos.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([position, rows]) => ({
      position,
      passes: rows.length,
      avgBurstMs: meanOf(
        rows.map((r) => r.burstMs),
        3
      ),
      avgFps: meanOf(
        rows.map((r) => r.avgFps),
        1
      ),
      modesCount: rows.reduce((acc, r) => {
        acc[r.mode] = (acc[r.mode] || 0) + 1;
        return acc;
      }, {}),
    }));
}

/**
 * Aggregates raw pass rows into canonical `(preset, cut, mode)` rows using median across rounds,
 * plus per-position averages to audit residual thermal or warm-up drift.
 */
export function aggregateBenchRows(passRows, { presets, cuts, modes }) {
  const groups = groupPassRows(passRows);
  return {
    rows: buildCanonicalRows(groups, { presets, cuts, modes }),
    orderPositionStats: buildOrderPositionStats(passRows),
  };
}
