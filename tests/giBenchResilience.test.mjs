import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  GI_PLACEMENT_SPEC,
  periodicDeltaZ,
  buildCurvilinearSliceGrid,
  pinchSliceGrid,
  isOutsideOmega,
} from '../src/graphics/giProbeBaker.js';
import { CORRIDOR_BOUNDS } from '../src/core/worldSpecs.js';
import { SECTOR_GI_PROFILES } from '../src/graphics/giBinary.js';
import {
  GI_BENCH_SCHEDULE_SPEC,
  createSeededRng,
  normalizeScheduleOptions,
  orderModesForBlock,
  buildBenchSchedule,
  aggregateBenchRows,
} from '../scripts/lib/gi_bench_schedule.mjs';
import {
  MATRIX_CHECKPOINT_SPEC,
  writeFileAtomic,
  buildFlatRows,
  toCsv,
  buildSummaryMd,
  computeStageHeadroom,
  compareDesktopProfiles,
  createMatrixCheckpointStore,
} from '../scripts/lib/matrix_checkpoint.mjs';
import { GI_AO_AUDIT_SPEC, analyzeGiAoQuad } from '../scripts/lib/gi_ao_audit.mjs';

test('M4 giProbeBaker SSOT: GI_PLACEMENT_SPEC, periodicDeltaZ, buildCurvilinearSliceGrid, pinchSliceGrid & isOutsideOmega', () => {
  assert.ok(Object.isFrozen(GI_PLACEMENT_SPEC));
  assert.ok(Object.isFrozen(GI_PLACEMENT_SPEC.pinchDhOffsets));
  assert.ok(Object.isFrozen(GI_PLACEMENT_SPEC.pinchDcxOffsets));

  assert.equal(periodicDeltaZ(40, -305), -10);
  assert.equal(periodicDeltaZ(-305, 40), 10);
  assert.equal(periodicDeltaZ(-100, -110), 10);

  const portals = [
    { kind: 'oilrig', x: -12, z: -200, halfZ: 10, deckY: 16.0, spanX: 14.0 },
    { kind: 'oilrig', x: 10, z: -60, halfZ: 10, deckY: 15.0, spanX: 13.0 },
  ];
  const slice4 = buildCurvilinearSliceGrid(portals, -200, SECTOR_GI_PROFILES.oilrig);
  assert.equal(slice4.yLvls.length, 4);
  assert.equal(slice4.deckY, 16.0);
  assert.ok(slice4.halfW <= SECTOR_GI_PROFILES.oilrig.capHalfW);
  assert.ok(Math.abs(slice4.cx) + slice4.halfW <= CORRIDOR_BOUNDS.boundX + 1e-6);

  const slice3Unclamped = buildCurvilinearSliceGrid(
    portals,
    -200,
    { outerMult: 1.5, axisFollow: 1.0 },
    { ny: 3, clampInsideOmega: false }
  );
  assert.equal(slice3Unclamped.yLvls.length, 3);
  assert.equal(slice3Unclamped.cx, -12);

  // pinchSliceGrid returns immediately if 0 bad probes
  const cleanSlice = { cx: 0, halfW: 20, deckY: 15, yLvls: [4.5, 9, 13, 20] };
  assert.strictEqual(
    pinchSliceGrid(cleanSlice, () => ({ bad: 0, minD: 2.0 })),
    cleanSlice
  );
  // pinchSliceGrid selects strictly fewer bad probes
  const pinched = pinchSliceGrid(cleanSlice, (cx, hw) => ({
    bad: hw <= 17 && cx <= -1 ? 0 : 2,
    minD: hw <= 17 ? 1.2 : 0.2,
  }));
  assert.ok(pinched.halfW <= 17);
  assert.ok(pinched.cx <= -1);

  assert.equal(isOutsideOmega({ x: 0, y: 10 }), false);
  assert.equal(isOutsideOmega({ x: CORRIDOR_BOUNDS.boundX + 1, y: 10 }), true);
  assert.equal(isOutsideOmega({ x: 0, y: CORRIDOR_BOUNDS.minY - 1 }), true);
  assert.equal(isOutsideOmega({ x: 0, y: CORRIDOR_BOUNDS.maxY + 1 }), true);
});

test('M5 gi_bench_schedule: balanced Latin square + ABBA mirror, deterministic random & aggregation', () => {
  assert.ok(Object.isFrozen(GI_BENCH_SCHEDULE_SPEC));
  assert.throws(() => normalizeScheduleOptions({ order: 'invalid' }), /Invalid --order/);

  const opts = normalizeScheduleOptions({ order: 'balanced', rounds: 99, seed: 42 });
  assert.equal(opts.rounds, GI_BENCH_SCHEDULE_SPEC.maxRounds);
  assert.equal(opts.seed, 42);

  const presets = ['MOBILE', 'HIGH'];
  const cuts = ['s1', 's2', 's3'];
  const modes = [
    { id: 0, label: 'GI_OFF' },
    { id: 1, label: 'GI_1B' },
    { id: 2, label: 'GI_2B' },
  ];

  // Single balanced round across 6 blocks: every mode appears 2x at pos 0, 1, 2
  const sched1 = buildBenchSchedule({ presets, cuts, modes, order: 'balanced', rounds: 1 });
  assert.equal(sched1.passes.length, 18);
  const posCounts = { GI_OFF: [0, 0, 0], GI_1B: [0, 0, 0], GI_2B: [0, 0, 0] };
  for (const p of sched1.passes) posCounts[p.mode.label][p.positionInBlock]++;
  for (const counts of Object.values(posCounts)) assert.deepEqual(counts, [2, 2, 2]);

  // Multi-round ABBA mirror reverses block 0 mode order on round 1
  const sched2 = buildBenchSchedule({ presets, cuts, modes, order: 'balanced', rounds: 2 });
  assert.equal(sched2.passes.length, 36);
  const r0FirstBlock = sched2.passes.filter((p) => p.round === 0 && p.preset === 'MOBILE' && p.cut === 's1');
  const r1SameBlock = sched2.passes.filter((p) => p.round === 1 && p.preset === 'MOBILE' && p.cut === 's1');
  assert.deepEqual(
    r0FirstBlock.map((p) => p.mode.label),
    r1SameBlock.map((p) => p.mode.label).reverse()
  );

  // Seeded random is 100% deterministic for identical seed and differs for fixed
  const randA = buildBenchSchedule({ presets, cuts, modes, order: 'random', rounds: 1, seed: 12345 });
  const randB = buildBenchSchedule({ presets, cuts, modes, order: 'random', rounds: 1, seed: 12345 });
  assert.deepEqual(
    randA.passes.map((p) => p.mode.label),
    randB.passes.map((p) => p.mode.label)
  );
  const fixedModes = orderModesForBlock(modes, {
    order: 'fixed',
    blockIndex: 2,
    roundIndex: 1,
    rng: createSeededRng(1),
  });
  assert.deepEqual(
    fixedModes.map((m) => m.label),
    ['GI_OFF', 'GI_1B', 'GI_2B']
  );

  // Aggregation computes median burstMs + orderPositionStats
  const syntheticPasses = sched2.passes.map((p) => ({
    ...p,
    mode: p.mode.label,
    res: '1280x720',
    frames: 120,
    avgFps: 100 - p.mode.id * 2,
    low1Fps: 90 - p.mode.id * 2,
    p50Ms: 10 + p.mode.id * 0.2,
    simMs: 0.4,
    prepMs: 0.5,
    subMs: 0.3,
    gpuSceneMs: 2.0 + p.mode.id * 0.3,
    drawCalls: 40,
    tris: 20000,
    burstMs: 2.5 + p.mode.id * 0.4 + p.round * 0.2,
  }));
  const { rows, orderPositionStats } = aggregateBenchRows(syntheticPasses, { presets, cuts, modes });
  assert.equal(rows.length, 18);
  assert.equal(rows[0].preset, 'MOBILE');
  assert.equal(rows[0].mode, 'GI_OFF');
  assert.equal(rows[0].rounds, 2);
  assert.equal(rows[0].burstSpreadMs, 0.2);
  assert.equal(orderPositionStats.length, 3);
  assert.equal(orderPositionStats[0].passes, 12);
});

test('M8 matrix_checkpoint: atomic per-stage persistence, interruption recovery & --resume', () => {
  assert.ok(Object.isFrozen(MATRIX_CHECKPOINT_SPEC));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-m8-test-'));
  try {
    const sampleStage = (id, fps) => ({
      id,
      label: id,
      frames: 120,
      durationMs: 2000,
      fpsAvg: fps,
      fps1Low: fps - 5,
      fps5Low: fps - 2,
      frameAvgMs: +(1000 / fps).toFixed(2),
      frameP95Ms: 12,
      frameP99Ms: 14,
      frameMaxMs: 18,
      jankGt16_7ms: 1,
      jankGt33_3ms: 0,
      jankGt50ms: 0,
      cpu: { simAvgMs: 0.4, simMaxMs: 0.8, prepAvgMs: 0.5, prepMaxMs: 1.0, subAvgMs: 0.3, subMaxMs: 0.6 },
      gpu: { sceneAvgMs: 2.1, bloomAvgMs: 0.4, gradeAvgMs: 0.2 },
      graphics: {
        internalRes: '1280x720',
        resScale: 100,
        msaa: 0,
        callsAvg: 42,
        trisAvg: 18000,
        geometries: 50,
        textures: 20,
        programs: 12,
      },
      audio: null,
      blinkDelta: {
        scriptMs: 10,
        taskMs: 20,
        layoutCount: 0,
        recalcStyleCount: 0,
        jsHeapUsedMB: 32,
        domNodes: 140,
      },
    });

    const stagesList = [{ id: 's1' }, { id: 's2' }];
    const baseCfg = {
      outDir: tmpDir,
      runId: '2026-12-09_Workstation_test',
      timestampUtc: '2026-12-09T14:00:00.000Z',
      presets: ['MOBILE', 'HIGH'],
      scenarioMeta: {
        scenarioId: 'test',
        browser: 'chrome',
        url: 'http://127.0.0.1:1/index.html',
        stageDurationMs: 2000,
      },
      gitMeta: { isGitRepo: true, commit: 'abc1234', branch: 'test', dirtyFiles: 0 },
      deviceMeta: { marketName: 'Workstation', model: 'Workstation-Vulkan', soc: 'x86_64' },
    };

    const store1 = createMatrixCheckpointStore(baseCfg);
    store1.recordStage({
      preset: 'MOBILE',
      envProbe: { glRenderer: 'Vulkan Mock' },
      stageReport: sampleStage('s1', 110),
      stagesList,
    });
    // Simulate interruption right after stage 1
    store1.finalize(MATRIX_CHECKPOINT_SPEC.statusInterrupted, { signal: 'SIGINT' });

    const partial = JSON.parse(fs.readFileSync(path.join(tmpDir, 'profile.v1.json'), 'utf8'));
    assert.equal(partial.schemaVersion, '1.0.0');
    assert.equal(partial.progress.status, 'interrupted');
    assert.equal(partial.progress.signal, 'SIGINT');
    assert.equal(partial.flatRows.length, 1);
    assert.ok(fs.readFileSync(path.join(tmpDir, 'matrix_flat.csv'), 'utf8').includes('MOBILE,s1'));
    assert.ok(fs.readFileSync(path.join(tmpDir, 'summary.md'), 'utf8').includes('[interrupted]'));

    // Resume from checkpoint: preserves runId and skips MOBILE/s1
    const store2 = createMatrixCheckpointStore({ ...baseCfg, runId: 'new-ignored-id', resume: true });
    assert.equal(store2.runId, '2026-12-09_Workstation_test');
    assert.equal(store2.resumedStages, 1);
    assert.equal(store2.hasCompletedStage('MOBILE', 's1'), true);
    assert.equal(store2.hasCompletedStage('MOBILE', 's2'), false);
    assert.equal(store2.isPresetComplete('MOBILE', stagesList), false);

    store2.recordStage({
      preset: 'MOBILE',
      envProbe: { glRenderer: 'Vulkan Mock' },
      stageReport: sampleStage('s2', 105),
      stagesList,
    });
    assert.equal(store2.isPresetComplete('MOBILE', stagesList), true);
    store2.recordFinalTrace('MOBILE', { durationMs: 1000, rawTraceRelPath: 'traces/final.trace.json' });
    const finalReport = store2.finalize(MATRIX_CHECKPOINT_SPEC.statusComplete);
    assert.equal(finalReport.progress.status, 'complete');
    assert.equal(finalReport.flatRows.length, 2);
    assert.equal(finalReport.artifacts.traceFiles[0], 'traces/final.trace.json');

    // CSV escaping (RFC 4180: comma, quote, CR, LF) and atomic write helper
    const csv = toCsv([{ a: 'hello, "world"', b: 'line1\nline2', c: 'cr\rend', d: null }]);
    assert.ok(csv.includes('"hello, ""world""","line1\nline2","cr\rend",'));
    assert.equal(toCsv([]), '');
    const testAtom = path.join(tmpDir, 'atomic.txt');
    writeFileAtomic(testAtom, 'ok');
    assert.equal(fs.readFileSync(testAtom, 'utf8'), 'ok');
    assert.equal(buildFlatRows(finalReport.runs).length, 2);
    assert.ok(buildSummaryMd(finalReport).includes('Vulkan Mock'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('m7 gi_ao_audit: isolates neutral PBR cavity mask, rejects sky & flags excessive double-occlusion', () => {
  assert.ok(Object.isFrozen(GI_AO_AUDIT_SPEC));
  assert.equal(GI_AO_AUDIT_SPEC.p10SingleDropFactor, 0.85);
  const width = 10;
  const height = 10;
  const n = width * height;
  const fill = (rgba, start, end, r, g, b) => {
    for (let i = start; i < end; i++) {
      rgba[i * 4] = r;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = b;
      rgba[i * 4 + 3] = 255;
    }
  };
  const mk = () => new Uint8Array(n * 4);
  const aoDebug = mk();
  // First 40 pixels: blue sky (non-neutral -> must be rejected from cavity mask)
  fill(aoDebug, 0, 40, 80, 140, 220);
  // Next 60 pixels: neutral gray PBR cavity (AO ~0.55 -> gray 140)
  fill(aoDebug, 40, 100, 140, 140, 140);

  // Case 1: healthy coupling (no crushed black, ratio > 0.72)
  const off = mk();
  const aoOnly = mk();
  const giOnly = mk();
  const giAo = mk();
  fill(off, 0, 100, 120, 110, 100);
  fill(aoOnly, 0, 100, 90, 82, 74);
  fill(giOnly, 0, 100, 88, 80, 72);
  fill(giAo, 0, 100, 72, 66, 60);
  const safe = analyzeGiAoQuad({ off, aoOnly, giOnly, giAo, aoDebug, width, height });
  assert.equal(safe.cavity.pixelCount, 60);
  assert.equal(safe.deepCavity.pixelCount, 60);
  assert.equal(safe.excessDoubleOcclusion, false);

  // Case 2: severe double-occlusion crush (giAo collapses to 8/255 in cavity)
  const crushedGiAo = mk();
  fill(crushedGiAo, 0, 40, 80, 140, 220);
  fill(crushedGiAo, 40, 100, 8, 8, 8);
  const crushed = analyzeGiAoQuad({ off, aoOnly, giOnly, giAo: crushedGiAo, aoDebug, width, height });
  assert.equal(crushed.excessDoubleOcclusion, true);
  assert.equal(crushed.cavity.breaches.crushedBreach, true);
  assert.equal(crushed.cavity.breaches.p10Breach, true);
  assert.equal(crushed.cavity.breaches.ratioBreach, true);
});

test('Option C desktop telemetry: computeStageHeadroom, enriched flatRows/summaryMd & compareDesktopProfiles', () => {
  // GPU-bound stage
  const gpuBound = computeStageHeadroom(
    { totalP50Ms: 5.0, totalP95Ms: 6.0 },
    { totalP50Ms: 13.33, totalP95Ms: 15.0 },
    { uncapped: true }
  );
  assert.equal(gpuBound.bottleneckUnit, 'GPU');
  assert.equal(gpuBound.bottleneckP50Ms, 13.33);
  assert.equal(gpuBound.bottleneckP95Ms, 15.0);
  assert.equal(gpuBound.headroom60Ms, 3.34);
  assert.equal(gpuBound.budget60Pct, 80.0);
  assert.equal(gpuBound.budget120Pct, 160.0);
  assert.equal(gpuBound.uncappedFpsEst, 75.0);
  assert.equal(gpuBound.vsyncUncapped, true);

  // CPU-bound stage
  const cpuBound = computeStageHeadroom(
    { totalP50Ms: 10.0, totalP95Ms: 12.0 },
    { totalP50Ms: 4.0, totalP95Ms: 5.0 }
  );
  assert.equal(cpuBound.bottleneckUnit, 'CPU');
  assert.equal(cpuBound.bottleneckP50Ms, 10.0);
  assert.equal(cpuBound.uncappedFpsEst, 100.0);
  assert.equal(cpuBound.vsyncUncapped, false);

  // Null GPU timer falls back to CPU
  const cpuFallback = computeStageHeadroom({ totalAvgMs: 8.0 }, { totalP50Ms: null });
  assert.equal(cpuFallback.bottleneckUnit, 'CPU');
  assert.equal(cpuFallback.bottleneckP50Ms, 8.0);
  assert.equal(cpuFallback.uncappedFpsEst, 125.0);

  // Both null
  const empty = computeStageHeadroom({}, {});
  assert.equal(empty.bottleneckUnit, null);
  assert.equal(empty.bottleneckP50Ms, null);
  assert.equal(empty.headroom60Ms, null);
  assert.equal(empty.uncappedFpsEst, null);

  // Enriched flatRows + backward-compat legacy row
  const legacyStage = {
    id: 's1',
    label: 's1',
    frames: 60,
    durationMs: 1000,
    fpsAvg: 60.0,
    fps1Low: 58.0,
    fps5Low: 59.0,
    frameAvgMs: 16.67,
    frameP95Ms: 17.0,
    frameP99Ms: 17.2,
    frameMaxMs: 18.0,
    jankGt16_7ms: 0,
    jankGt33_3ms: 0,
    jankGt50ms: 0,
    cpu: { simAvgMs: 1.0, prepAvgMs: 1.0, subAvgMs: 1.0 },
    gpu: { sceneAvgMs: 3.0, bloomAvgMs: 0.5, gradeAvgMs: 0.5 },
    graphics: { internalRes: '1920x1080', resScale: 100, msaa: 0, callsAvg: 80, trisAvg: 30000 },
  };
  const enrichedStage = {
    ...legacyStage,
    id: 's2',
    cpu: {
      ...legacyStage.cpu,
      totalAvgMs: 5.0,
      totalP50Ms: 5.0,
      totalP95Ms: 6.0,
      rafWorkP50Ms: 5.2,
      rafWorkP95Ms: 6.4,
    },
    gpu: {
      ...legacyStage.gpu,
      offscreenAvgMs: 2.0,
      offscreenP50Ms: 2.0,
      offscreenP95Ms: 2.5,
      sceneP50Ms: 9.0,
      sceneP95Ms: 10.0,
      totalAvgMs: 13.33,
      totalP50Ms: 13.33,
      totalP95Ms: 15.0,
    },
    headroom: gpuBound,
  };
  const rows = buildFlatRows([{ preset: 'HIGH', stages: [legacyStage, enrichedStage] }]);
  assert.equal(rows[0].bottleneckUnit, null);
  assert.equal(rows[0].gpuTotalP50Ms, null);
  assert.equal(rows[1].gpuOffscreenP50Ms, 2.0);
  assert.equal(rows[1].uncappedFpsEst, 75.0);
  assert.equal(rows[1].vsyncUncapped, true);

  const md = buildSummaryMd({
    runId: 'test-uncapped',
    device: { marketName: 'WS', model: 'Workstation', soc: 'i7' },
    git: { commit: 'abc', branch: 'feat' },
    scenario: { uncapped: true },
    hardwareSummary: { after: { sfVsyncHz: 0 } },
    runs: [{ envProbe: { glRenderer: 'Vulkan' } }],
    flatRows: rows,
  });
  assert.ok(md.includes('`UNCAPPED`'));
  assert.ok(md.includes('Est. Uncapped FPS'));
  assert.ok(md.includes('75'));

  // Checkpoint store sets sfVsyncHz = 0 when uncapped: true
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-optc-test-'));
  try {
    const store = createMatrixCheckpointStore({
      outDir: tmpDir,
      runId: 'optc',
      timestampUtc: '2026-12-28T00:00:00.000Z',
      presets: ['HIGH'],
      scenarioMeta: { scenarioId: 't', uncapped: true },
      gitMeta: {},
      deviceMeta: { marketName: 'WS', model: 'WS', soc: 'x86' },
    });
    assert.equal(store.buildReport().report.hardwareSummary.before.sfVsyncHz, 0);
    assert.equal(store.buildReport().report.hardwareSummary.after.sfVsyncHz, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // compareDesktopProfiles catches 75 -> 65 FPS regression even when fpsAvg is clamped at 60.0
  const baseReport = {
    runId: 'base',
    flatRows: [
      {
        preset: 'HIGH',
        stageId: '1_sector1_corridor',
        gpuTotalP50Ms: 13.33,
        gpuOffscreenP50Ms: 2.0,
        gpuSceneP50Ms: 9.0,
        cpuTotalP50Ms: 5.0,
        bottleneckP50Ms: 13.33,
        headroom60Ms: 3.34,
        uncappedFpsEst: 75.0,
        fpsAvg: 60.0,
      },
    ],
  };
  const candReport = {
    runId: 'cand',
    flatRows: [
      {
        preset: 'HIGH',
        stageId: '1_sector1_corridor',
        gpuTotalP50Ms: 15.38,
        gpuOffscreenP50Ms: 1.5,
        gpuSceneP50Ms: 9.05,
        cpuTotalP50Ms: 5.0,
        bottleneckP50Ms: 15.38,
        headroom60Ms: 1.29,
        uncappedFpsEst: 65.0,
        fpsAvg: 60.0,
      },
    ],
  };
  const cmp = compareDesktopProfiles(baseReport, candReport, { regressionPct: 3 });
  const byKey = new Map(cmp.rows.map((r) => [r.metric, r]));
  assert.equal(byKey.get('fpsAvg').verdict, 'Neutre (=)');
  assert.equal(byKey.get('uncappedFpsEst').verdict, 'Régression (-)');
  assert.equal(byKey.get('gpuTotalP50Ms').verdict, 'Régression (-)');
  assert.equal(byKey.get('gpuOffscreenP50Ms').verdict, 'Progression (+)');
  assert.equal(byKey.get('gpuSceneP50Ms').verdict, 'Neutre (=)');
  assert.equal(byKey.get('headroom60Ms').verdict, 'Régression (-)');
  assert.ok(cmp.summaryMd.includes('Régression (-)'));
  assert.ok(cmp.summaryMd.includes('Progression (+)'));
  assert.ok(cmp.summaryMd.includes('Neutre (=)'));

  // Edge cases: invalid threshold throws, 0 overlapping rows returns empty rows, base === 0 avoids division by zero
  assert.throws(() => compareDesktopProfiles(baseReport, candReport, { regressionPct: Number.NaN }), /Invalid/);
  assert.throws(() => compareDesktopProfiles(baseReport, candReport, { regressionPct: -1 }), /Invalid/);
  assert.equal(compareDesktopProfiles(baseReport, { runId: 'empty', flatRows: [] }).rows.length, 0);
  const zeroBase = compareDesktopProfiles(
    { runId: 'z0', flatRows: [{ preset: 'MOBILE', stageId: 's1', gpuOffscreenP50Ms: 0 }] },
    { runId: 'z1', flatRows: [{ preset: 'MOBILE', stageId: 's1', gpuOffscreenP50Ms: 0.5 }] }
  );
  const offRow = zeroBase.rows.find((r) => r.metric === 'gpuOffscreenP50Ms');
  assert.equal(offRow.deltaPct, null);
  assert.equal(offRow.verdict, 'Régression (-)');

  // F1: legacy pre-PR baseline falls back to avg CPU/GPU metrics with explicit warning
  const legacyBase = {
    runId: 'legacy-main',
    scenario: { uncapped: false },
    flatRows: [
      {
        preset: 'HIGH',
        stageId: '1_sector1_corridor',
        cpuSimAvgMs: 1.0,
        cpuPrepAvgMs: 2.0,
        cpuSubAvgMs: 2.0,
        gpuSceneAvgMs: 9.0,
        gpuBloomAvgMs: 1.0,
        gpuGradeAvgMs: 1.0,
        fpsAvg: 60.0,
      },
    ],
  };
  const legacyCmp = compareDesktopProfiles(legacyBase, candReport, { regressionPct: 3 });
  assert.equal(legacyCmp.legacyFallbackUsed, true);
  assert.ok(legacyCmp.summaryMd.includes('Legacy baseline detected'));
  const legGpuTot = legacyCmp.rows.find((r) => r.metric === 'gpuTotalP50Ms');
  assert.equal(legGpuTot.base, 11);
  assert.equal(legGpuTot.verdict, 'Régression (-)');

  // F2: cross-mode VSync vs UNCAPPED warns and disables bogus fpsAvg verdict
  const crossCmp = compareDesktopProfiles(
    { ...baseReport, scenario: { uncapped: false } },
    { ...candReport, scenario: { uncapped: true }, flatRows: [{ ...candReport.flatRows[0], fpsAvg: 180.0 }] }
  );
  assert.equal(crossCmp.modeMismatch, true);
  assert.ok(crossCmp.summaryMd.includes('MODE MISMATCH'));
  assert.equal(crossCmp.rows.find((r) => r.metric === 'fpsAvg').verdict, 'N/A (mode mismatch)');

  // F7: UNCAPPED report with realized FPS < 65 despite headroom emits VSync-clamped warning
  const clampedMd = buildSummaryMd({
    runId: 'clamped',
    device: { marketName: 'WS', model: 'WS', soc: 'x86' },
    git: { commit: 'abc', branch: 'main' },
    scenario: { uncapped: true },
    runs: [{ envProbe: { glRenderer: 'Vulkan' } }],
    flatRows: [
      {
        preset: 'MOBILE',
        stageId: 's1',
        fpsAvg: 60.0,
        fps1Low: 59.5,
        frameAvgMs: 16.67,
        internalRes: '1280x720',
        cpuTotalP50Ms: 4.0,
        gpuOffscreenP50Ms: 0.1,
        gpuSceneP50Ms: 5.0,
        gpuTotalP50Ms: 5.5,
        bottleneckP50Ms: 5.5,
        bottleneckUnit: 'GPU',
        headroom60Ms: 11.17,
        uncappedFpsEst: 181.8,
        callsAvg: 50,
        trisAvg: 10000,
        jsHeapUsedMB: 30,
      },
    ],
  });
  assert.ok(clampedMd.includes('VSync may still be active'));
});
