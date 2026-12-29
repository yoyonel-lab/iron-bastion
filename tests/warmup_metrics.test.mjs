import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_WARMUP_BUDGETS,
  computePercentile,
  computeWindowStats,
  computeWarmupMetrics,
  formatWarmupMarkdownReport,
} from '../scripts/lib/warmup_metrics.mjs';
import { buildStageResourceInventory, formatInventoryMarkdown } from '../scripts/lib/warmup_inventory.mjs';
import { parseRunConfig } from '../scripts/perf_warmup.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeFrames({ count = 120, dtMs = 16.0, ttvcFrame = 5, programsAt = () => 40, dtAt = null } = {}) {
  const frames = [];
  let tMs = 0;
  for (let f = 0; f < count; f++) {
    const dt = f === 0 ? 0 : dtAt ? dtAt(f, dtMs) : dtMs;
    tMs += dt;
    const visualComplete = f >= ttvcFrame;
    frames.push({
      f,
      tMs,
      dtMs: dt,
      simMs: 1.5,
      prepMs: 2.0,
      subMs: 0.8,
      gpuSceneMs: 4.5,
      programs: programsAt(f),
      dc: 120,
      tris: 45000,
      visualComplete,
      blockers: visualComplete ? [] : ['photo', 'bakedAo'],
    });
  }
  return frames;
}

test('computePercentile handles empty, single, and interpolated arrays', () => {
  assert.equal(computePercentile([], 0.5), null);
  assert.equal(computePercentile([12], 0.95), 12);
  assert.equal(computePercentile([10, 20, 30, 40], 0.5), 25);
  assert.equal(computePercentile([10, 20, 30, 40], 0.95), 38.5);
});

test('computeWarmupMetrics detects TTVC and TTSS at 60 Hz with tolerance vs strict', () => {
  // Frames after f=5 have dt=17.2ms (> 16.67 strict, <= 17.67 with +1.0ms tolerance) until f=20 where dt=16.0ms
  const frames = makeFrames({
    count: 100,
    ttvcFrame: 5,
    dtAt: (f) => (f >= 5 && f < 20 ? 17.2 : 16.0),
  });
  const events = [
    { subsystem: 'photo', name: 'rock_s1', startMs: 10, endMs: 45, durMs: 35 },
    { subsystem: 'ao', name: 's1_world', startMs: 20, endMs: 80, durMs: 60 },
  ];
  const m = computeWarmupMetrics(frames, events, {
    budgetMs: DEFAULT_WARMUP_BUDGETS.hz60,
    refreshHz: 60,
    steadyStartMs: 500,
    steadyEndMs: 1500,
  });
  assert.equal(m.ttvc.reached, true);
  assert.equal(m.ttvc.frame, 5);
  assert.deepEqual(m.ttvc.breakdownMs, { photo: 45, ao: 80 });
  assert.equal(m.ttss.reached, true);
  assert.equal(m.ttss.frame, 5);
  assert.equal(m.ttss.strictReached, true);
  assert.equal(m.ttss.strictFrame, 20);
  assert.equal(m.ttss.ttss60, undefined);
  assert.equal(m.programs.deltaPostF0, 0);
});

test('computeWarmupMetrics reports both 120 Hz and 60 Hz TTSS when budgetMs < 12', () => {
  // Steady at 12.0ms: misses 120 Hz (8.33ms + 1ms), passes 60 Hz (16.67ms)
  const frames = makeFrames({ count: 90, ttvcFrame: 3, dtMs: 12.0 });
  const m = computeWarmupMetrics(frames, [], { budgetMs: DEFAULT_WARMUP_BUDGETS.hz120, refreshHz: 120 });
  assert.equal(m.ttss.reached, false);
  assert.equal(m.ttss.reason, 'frame_gt_budget');
  assert.equal(m.ttss.ttss60.reached, true);
  assert.equal(m.ttss.ttss60.frame, 3);
});

test('program jump blocks TTSS until after the final compile jump', () => {
  const frames = makeFrames({
    count: 100,
    ttvcFrame: 2,
    dtMs: 16.0,
    programsAt: (f) => (f < 25 ? 40 : 42),
  });
  const m = computeWarmupMetrics(frames, [], { budgetMs: 16.67 });
  assert.equal(m.programs.atF0, 40);
  assert.equal(m.programs.atEnd, 42);
  assert.equal(m.programs.deltaPostF0, 2);
  assert.equal(m.programs.jumpFrames.length, 1);
  assert.equal(m.programs.jumpFrames[0].f, 25);
  assert.equal(m.ttss.reached, true);
  assert.equal(m.ttss.frame, 25);
});

test('computeWindowStats computes hitches and [0..5s] vs steady-state windows', () => {
  const frames = makeFrames({
    count: 1200,
    dtAt: (f) => {
      if (f === 10) return 30;
      if (f === 20) return 60;
      return 16.0;
    },
  });
  const ramp = computeWindowStats(frames, 0, 5000, 16.67);
  const steady = computeWindowStats(frames, 10000, 15000, 16.67);
  assert.equal(ramp.hitchCount25ms, 2);
  assert.equal(ramp.hitchCount50ms, 1);
  assert.equal(ramp.hitchCount2xBudget, 1);
  assert.equal(steady.hitchCount25ms, 0);
  assert.equal(steady.avgGpuSceneMs, 4.5);
});

test('contributor aggregation ranks top5 descending and excludes async/yielded spans from syncTop5', () => {
  const events = [
    { subsystem: 'photo', name: 'a', startMs: 0, endMs: 10, durMs: 10 },
    { subsystem: 'ao', name: 'b', startMs: 0, endMs: 50, durMs: 50 },
    { subsystem: 'ao', name: 'b', startMs: 10, endMs: 40, durMs: 30 },
    { subsystem: 'shader', name: 'c', startMs: 5, endMs: 70, durMs: 65 },
    { subsystem: 'gi', name: 'd', startMs: 0, endMs: 25, durMs: 25 },
    { subsystem: 'ws', name: 'e', startMs: 0, endMs: 15, durMs: 15 },
    { subsystem: 'pmrem', name: 'f', startMs: 0, endMs: 5, durMs: 5 },
    { subsystem: 'lazyBiome', name: 'parallax', startMs: 0, endMs: 500, durMs: 500 },
    { subsystem: 'lazyBiome', name: 'wildlife', startMs: 0, endMs: 450, durMs: 450 },
    { subsystem: 'wave2', name: 'precompileAsync', startMs: 0, endMs: 320, durMs: 320 },
  ];
  const frames = makeFrames({ count: 70, ttvcFrame: 2, dtMs: 16 });
  const m = computeWarmupMetrics(frames, events);
  assert.equal(m.contributors.top5.length, 5);
  assert.equal(m.contributors.top5[0].key, 'lazyBiome:parallax');
  assert.equal(m.contributors.syncTop5.length, 5);
  assert.equal(m.contributors.syncTop5[0].key, 'ao:b');
  assert.equal(m.contributors.syncTop5[0].totalMs, 80);
  assert.equal(m.contributors.syncTop5[0].count, 2);
  assert.equal(m.contributors.syncTop5[1].key, 'shader:c');
  assert.ok(!m.contributors.syncTop5.some((c) => c.asyncIo));
  assert.equal(m.contributors.all.length, 9);
});

test('buildStageResourceInventory reads real disk bytes > 0 for S1/S2/S3', () => {
  const inv = buildStageResourceInventory(REPO_ROOT);
  assert.ok(inv.itemCount > 20);
  for (const stage of ['Shared/Boot', 'S1', 'S2', 'S3']) {
    assert.ok(inv.totalsByStage[stage]?.diskKB > 0, `expected diskKB > 0 for ${stage}`);
  }
  const md = formatInventoryMarkdown(inv);
  assert.ok(md.includes('# SSOT Stage Resource Inventory'));
  assert.ok(md.includes('water_shadow_s1_p1'));
});

test('formatWarmupMarkdownReport renders tables, arrows, and top5', () => {
  const frames = makeFrames({ count: 80, ttvcFrame: 4, dtMs: 16.0 });
  const metrics = computeWarmupMetrics(frames, [
    { subsystem: 'ao', name: 's1_world', startMs: 5, endMs: 35, durMs: 30 },
  ]);
  const md = formatWarmupMarkdownReport({
    mode: 'desktop-vulkan',
    timestampUtc: '2026-12-29T08:30:00Z',
    git: { commit: 'abc1234', branch: 'main', dirtyFiles: 0 },
    environment: { glRenderer: 'TestGPU', viewport: '1920x1080', refreshHz: 60, budgetMs: 16.67 },
    runs: [{ preset: 'HIGH', cacheMode: 'cold', scenarioId: 'campaign_S1', warmCacheHitRate: null, metrics }],
    inventory: buildStageResourceInventory(REPO_ROOT),
  });
  assert.ok(md.includes('TTVC ms (↓)'));
  assert.ok(md.includes('TTSS ms (↓)'));
  assert.ok(md.includes('campaign_S1'));
  assert.ok(md.includes('ao:s1_world'));
  assert.ok(md.includes('## SSOT Resource Inventory'));
});

test('parseRunConfig rejects non-numeric, boolean, empty, negative, and inverted CLI timing flags', () => {
  const ok = parseRunConfig({
    'min-frames': '120',
    'min-ms': '3000',
    'steady-start-ms': '1000',
    'steady-end-ms': '3000',
  });
  assert.equal(ok.minFrames, 120);
  assert.equal(ok.minMs, 3000);
  assert.throws(() => parseRunConfig({ 'min-frames': 'abc' }), /Invalid CLI flag --min-frames/);
  assert.throws(() => parseRunConfig({ 'min-frames': true }), /Invalid CLI flag --min-frames/);
  assert.throws(() => parseRunConfig({ 'min-ms': '   ' }), /Invalid CLI flag --min-ms/);
  assert.throws(() => parseRunConfig({ 'min-ms': '-10' }), /Invalid CLI flag --min-ms/);
  assert.throws(() => parseRunConfig({ 'steady-end-ms': 'NaN' }), /Invalid CLI flag --steady-end-ms/);
  assert.throws(
    () => parseRunConfig({ 'steady-start-ms': '16000', 'steady-end-ms': '15000' }),
    /Invalid CLI window/
  );
});
