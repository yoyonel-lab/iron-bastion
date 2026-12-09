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
