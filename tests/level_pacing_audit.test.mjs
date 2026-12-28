import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { ANCHORED_BOSS_APPROACH_DIST } from '../src/core/bossApproach.js';
import {
  compileBranchDelta,
  compileCorridorSpline,
  createCorridorFrameOut,
  evaluateCorridorSpline,
} from '../src/core/corridorSpline.js';
import { analyzeLevelPacing, auditAllSectors, simulatePhase1Profile } from '../scripts/audit_level_pacing.mjs';

test('auditAllSectors produces exact cameraRig-matched 60 Hz pacing baseline for campaign S1..S3', () => {
  const report = auditAllSectors();
  assert.equal(report.simHz, 60);
  assert.equal(report.corridorSpanM, 355);
  assert.ok(report.sectorCount >= 3, 'campaign S1..S3 must be present');

  const byId = new Map(report.sectors.map((s) => [s.id, s]));
  for (const id of [1, 2, 3]) {
    const s = byId.get(id);
    assert.ok(s, `missing campaign sector ${id}`);
    assert.equal(s.schemaVersion, 1);
    assert.ok(Math.abs(s.activeSec - 47.017) < 0.01);
    assert.equal(s.waves, 11);
    assert.equal(s.rings, 5);
    assert.equal(s.diversity.bezierCurves, 0);
    assert.equal(s.diversity.branchCount, 1);
    assert.ok(Math.abs(s.scrollDecoupling.brakeScrollZ_m - 1603.32) < 0.05);
    assert.ok(Math.abs(s.scrollDecoupling.cruiseScrollZ_m - 3385.2) < 0.05);
    assert.ok(Math.abs(s.scrollDecoupling.boostScrollZ_m - 4541.43) < 0.05);
    assert.ok(Math.abs(s.scrollDecoupling.boostVsBrakeRatio - 2.833) < 0.005);
  }

  // S3 waterfall trigger drifts 28.68 s between boost (14.37 s) and brake (43.05 s)
  const wf = byId.get(3).scrollDecoupling.waterfallTriggerSec;
  assert.ok(Math.abs(wf.boost - 14.37) < 0.05);
  assert.ok(Math.abs(wf.cruise - 20.4) < 0.05);
  assert.ok(Math.abs(wf.brake - 43.05) < 0.05);
  assert.ok(Math.abs(wf.spreadSec - 28.68) < 0.05);

  // v1 S1..S3 must NOT gain v2-only fields
  for (const id of [1, 2, 3]) {
    assert.equal(Object.hasOwn(byId.get(id), 'routes'), false);
    assert.equal(Object.hasOwn(byId.get(id), 'enemiesPerSecRange'), false);
    assert.equal(Object.hasOwn(byId.get(id), 'boostEnemiesPerSecRange'), false);
  }
});

function makeSyntheticV2PacingFixture() {
  return {
    schemaVersion: 2,
    id: 94,
    name: 'Synthetic V2 Multi-Fork',
    biome: 'canyon',
    bossArchetype: 'canyon_goliath',
    corridorSpline: {
      lutStepsPerSeg: 32,
      frameMode: 'bishop_parallel_transport',
      points: [
        { co: [0, 10, 0], handleLeft: [0, 10, 80], handleRight: [0, 10, -80], halfWidth: 26, speedMul: 1 },
        {
          co: [90, 6, -900],
          handleLeft: [45, 8, -700],
          handleRight: [135, 4, -1100],
          halfWidth: 24,
          speedMul: 1.05,
        },
        {
          co: [0, 8, -1800],
          handleLeft: [0, 8, -1620],
          handleRight: [0, 8, -1980],
          halfWidth: 26,
          speedMul: 1,
        },
      ],
    },
    segments: [
      {
        id: 'approach',
        kind: 'corridor',
        startS: 0,
        endS: 400,
        waves: [{ atS: 120, enemies: [{ kind: 'interceptor', u: 0, v: 8, ds: 120 }] }],
        rings: [{ atS: 260, u: 0, v: 7, isUpgrade: false }],
      },
      {
        id: 'fork_1',
        kind: 'branch_split',
        startS: 400,
        reconvergeS: 900,
        telegraphLeadS: 320,
        defaultBranchId: 'high_ridge',
        gates: [
          { branchId: 'high_ridge', uRange: [-26, 0], label: 'RIDGE' },
          { branchId: 'low_gorge', uRange: [0, 26], label: 'GORGE' },
        ],
        branches: {
          high_ridge: {
            splineDelta: [{ f: 0.5, du: -10, dv: 8 }],
            waves: [{ atS: 540, enemies: [{ kind: 'gunship', u: -6, v: 9, ds: 120 }] }],
            rings: [{ atS: 720, u: -6, v: 8, isUpgrade: true }],
            speedMul: 1.0,
          },
          low_gorge: {
            splineDelta: [{ f: 0.5, du: 12, dv: -4 }],
            waves: [
              {
                atS: 540,
                enemies: [
                  { kind: 'crawler', u: 6, v: 4, ds: 110 },
                  { kind: 'wasp', u: 8, v: 6, ds: 120 },
                ],
              },
            ],
            rings: [],
            speedMul: 1.2,
          },
        },
      },
      {
        id: 'fork_2',
        kind: 'branch_split',
        startS: 900,
        reconvergeS: 1400,
        telegraphLeadS: 320,
        defaultBranchId: 'upper_skyway',
        gates: [
          { branchId: 'upper_skyway', uRange: [-26, 0], label: 'SKYWAY' },
          { branchId: 'lower_trench', uRange: [0, 26], label: 'TRENCH' },
        ],
        branches: {
          upper_skyway: {
            splineDelta: [{ f: 0.5, du: -8, dv: 6 }],
            waves: [{ atS: 1050, enemies: [{ kind: 'interceptor', u: -4, v: 10, ds: 120 }] }],
            rings: [],
            speedMul: 1.05,
          },
          lower_trench: {
            splineDelta: [{ f: 0.5, du: 10, dv: -3 }],
            waves: [{ atS: 1050, enemies: [{ kind: 'crawler', u: 4, v: 4, ds: 110 }] }],
            rings: [{ atS: 1220, u: 4, v: 6, isUpgrade: false }],
            speedMul: 1.15,
          },
        },
      },
    ],
    bossArena: { anchorS: 1400, backdropCullS: 175, clearHalfX: 42, coreHp: 240 },
    scenery: { props: [] },
    bezierCurves: [],
  };
}

test('analyzeLevelPacing reports v2 per-route/boost metrics and aligns default branch with gates[0]', () => {
  const s4 = makeSyntheticV2PacingFixture();
  const analyzed = analyzeLevelPacing(s4);
  assert.equal(analyzed.schemaVersion, 2);
  assert.ok(analyzed.activeSec > 0);
  assert.ok(analyzed.diversity.branchCount >= 2);
  assert.ok(analyzed.diversity.curvatureRadPerM > 0);
  assert.equal(analyzed.routes.length, 4);
  assert.ok(analyzed.enemiesPerSecRange, 'v2 must expose enemiesPerSecRange');
  for (const r of analyzed.routes) {
    assert.ok(r.enemies > 0 && r.activeSec > 0);
    assert.equal(r.enemiesPerSec, Number((r.enemies / r.activeSec).toFixed(3)));
    assert.ok(r.boostActiveSec > 0 && r.boostActiveSec < r.activeSec);
    assert.equal(r.boostEnemiesPerSec, Number((r.enemies / r.boostActiveSec).toFixed(3)));
  }
  const routeRates = analyzed.routes.map((r) => r.enemiesPerSec);
  const boostRates = analyzed.routes.map((r) => r.boostEnemiesPerSec);
  assert.equal(analyzed.enemiesPerSecRange.min, Math.min(...routeRates));
  assert.equal(analyzed.enemiesPerSecRange.max, Math.max(...routeRates));
  assert.deepEqual(analyzed.boostEnemiesPerSecRange, {
    min: Math.min(...boostRates),
    max: Math.max(...boostRates),
  });
  const defaultRoute = analyzed.routes.find((r) => r.id === 'high_ridge->upper_skyway');
  assert.ok(defaultRoute);
  assert.equal(analyzed.enemiesPerSec, defaultRoute.enemiesPerSec);
  assert.ok(analyzed.enemiesPerSec < analyzed.diversity.totalEnemies / analyzed.activeSec);

  // Without defaultBranchId, audit must fall back to gates[0].branchId before Object.keys order
  const mutated = structuredClone(s4);
  const fork = mutated.segments.find((s) => s.kind === 'branch_split');
  assert.ok(fork);
  delete fork.defaultBranchId;
  fork.branches = { low_gorge: fork.branches.low_gorge, high_ridge: fork.branches.high_ridge };
  assert.equal(Object.keys(fork.branches)[0], 'low_gorge');
  assert.equal(fork.gates[0].branchId, 'high_ridge');
  assert.equal(analyzeLevelPacing(mutated).enemiesPerSec, analyzed.enemiesPerSec);
});

test('simulatePhase1Profile and analyzeLevelPacing handle empty waves and stay 100% deterministic', () => {
  const a = auditAllSectors();
  const b = auditAllSectors();
  assert.deepEqual(a, b);

  const synthetic = {
    id: 99,
    name: 'Synthetic Empty',
    biome: 'ocean',
    pacing: {
      phase1DurationSec: 20,
      waveStartSec: 2,
      waveIntervalSec: 4,
      maxWaves: 0,
      ringStartSec: 5,
      ringIntervalSec: 5,
      maxRings: 0,
      approachLeadSec: 3,
    },
    scenery: { props: [] },
    waves: [],
  };
  const rCruise = simulatePhase1Profile(synthetic, 'cruise');
  const rBoost = simulatePhase1Profile(synthetic, 'boost');
  const rBrake = simulatePhase1Profile(synthetic, 'brake');
  assert.equal(rCruise.events.length, 0);
  assert.ok(rBoost.scrollZ_m > rCruise.scrollZ_m && rCruise.scrollZ_m > rBrake.scrollZ_m);

  const analysis = analyzeLevelPacing(synthetic);
  assert.equal(analysis.eventCount, 0);
  assert.equal(analysis.gaps.deadTimeSecGt4s, analysis.activeSec);
  assert.equal(analysis.diversity.totalEnemies, 0);
  assert.equal(analysis.diversity.xSpreadM, 0);
});

test('audit_level_pacing.mjs supports --levels-dir fixtures and rejects invalid args or corrupted JSON', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-pacing-test-'));
  try {
    const validLevel = {
      schemaVersion: 1,
      id: 7,
      name: 'Fixture Sector 07',
      biome: 'canyon',
      pacing: {
        phase1DurationSec: 15,
        waveStartSec: 2,
        waveIntervalSec: 3,
        maxWaves: 3,
        ringStartSec: 4,
        ringIntervalSec: 4,
        maxRings: 2,
        approachLeadSec: 3,
      },
      scenery: { props: [] },
      waves: [{ enemies: [{ kind: 'xfoil', x: -8, y: 6, z: -120, pattern: 'bezier' }] }],
      bezierCurves: [{ id: 'c1', durationSec: 4, points: [] }],
    };
    fs.writeFileSync(path.join(tmpDir, 'sector_07.json'), JSON.stringify(validLevel));
    const out = execFileSync(
      process.execPath,
      ['scripts/audit_level_pacing.mjs', '--levels-dir', tmpDir, '--json'],
      {
        encoding: 'utf8',
      }
    );
    const parsed = JSON.parse(out);
    assert.equal(parsed.sectorCount, 1);
    assert.equal(parsed.sectors[0].id, 7);
    assert.equal(parsed.sectors[0].diversity.bezierRatio, 1);

    // Missing or flag value for --levels-dir must fail cleanly with exit code 2
    const badFlag = spawnSync(process.execPath, ['scripts/audit_level_pacing.mjs', '--levels-dir', '--json'], {
      encoding: 'utf8',
    });
    assert.equal(badFlag.status, 2);
    assert.match(badFlag.stderr, /--levels-dir/);

    // Non-existent directory must throw contextual error & exit 2
    const missingDir = spawnSync(
      process.execPath,
      ['scripts/audit_level_pacing.mjs', '--levels-dir', path.join(tmpDir, 'nope')],
      { encoding: 'utf8' }
    );
    assert.equal(missingDir.status, 2);
    assert.match(missingDir.stderr, /Failed to read levels directory/);

    // Malformed JSON must throw contextual error with file path
    fs.writeFileSync(path.join(tmpDir, 'sector_08.json'), '{bad json');
    assert.throws(() => auditAllSectors(tmpDir), /Invalid JSON in level file .*sector_08\.json/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v2 pacing stops at anchorS - ANCHORED_BOSS_APPROACH_DIST and matches compileBranchDelta speedMul envelope', () => {
  const s4 = structuredClone(makeSyntheticV2PacingFixture());
  const triggerS = s4.bossArena.anchorS - ANCHORED_BOSS_APPROACH_DIST;
  // Add a late wave strictly between triggerS and anchorS — it must NOT fire
  s4.segments[2].branches.upper_skyway.waves.push({
    atS: triggerS + 40,
    enemies: [{ kind: 'wasp', u: 0, v: 8, ds: 120 }],
  });
  const sim = simulatePhase1Profile(s4, 'cruise');
  assert.ok(sim.scrollZ_m >= triggerS && sim.scrollZ_m < s4.bossArena.anchorS);
  assert.equal(sim.wavesTriggered, 3, 'late wave after triggerS must not fire');

  // Verify exact smootherstep branch speedMul envelope parity (not flat multiplier)
  const singleFork = {
    schemaVersion: 2,
    id: 95,
    name: 'Speed Envelope Parity',
    biome: 'canyon',
    bossArchetype: 'canyon_goliath',
    corridorSpline: {
      lutStepsPerSeg: 32,
      frameMode: 'bishop_parallel_transport',
      points: [
        { co: [0, 0, 0], handleLeft: [0, 0, 100], handleRight: [0, 0, -100], halfWidth: 26, speedMul: 1 },
        { co: [0, 0, -1200], handleLeft: [0, 0, -1100], handleRight: [0, 0, -1300], halfWidth: 26, speedMul: 1 },
      ],
    },
    segments: [
      {
        id: 'only_fork',
        kind: 'branch_split',
        startS: 0,
        reconvergeS: 1000,
        telegraphLeadS: 320,
        defaultBranchId: 'fast',
        gates: [{ branchId: 'fast', uRange: [-26, 26], label: 'FAST' }],
        branches: { fast: { splineDelta: [], waves: [], rings: [], speedMul: 1.5 } },
      },
    ],
    bossArena: { anchorS: 1200, backdropCullS: 175, clearHalfX: 42, coreHp: 240 },
    scenery: { props: [] },
    bezierCurves: [],
  };
  const spline = compileCorridorSpline(singleFork.corridorSpline);
  const delta = compileBranchDelta('fast', singleFork.segments[0].branches.fast, 0, 1000);
  const frame = createCorridorFrameOut();
  let speed = 72;
  let s = 0;
  let t = 0;
  const dt = 1 / 60;
  const k = 1 - Math.exp(-7.5 * dt);
  while (s < 1200 - ANCHORED_BOSS_APPROACH_DIST && t < 180) {
    const active = s < 1000 ? delta : null;
    evaluateCorridorSpline(spline, s, frame, active);
    speed += (72 * frame.speedMul - speed) * k;
    s += speed * dt;
    t += dt;
  }
  const actual = simulatePhase1Profile(singleFork, 'cruise');
  assert.equal(actual.activeSec, Number(t.toFixed(3)));
  assert.equal(actual.scrollZ_m, Number(s.toFixed(2)));
  // Smootherstep ramp-in/out takes strictly longer than a constant 1.5x multiplier over the same span
  let flatSpeed = 72;
  let flatS = 0;
  let flatT = 0;
  while (flatS < 1200 - ANCHORED_BOSS_APPROACH_DIST && flatT < 180) {
    flatSpeed += (72 * 1.5 - flatSpeed) * k;
    flatS += flatSpeed * dt;
    flatT += dt;
  }
  assert.ok(
    actual.activeSec > flatT,
    `expected smootherstep duration (${actual.activeSec}s) > flat 1.5x (${flatT.toFixed(3)}s)`
  );
});

test('enumerateV2Routes rejects combinatorial explosion and oversized segment/branch caps in < 50ms', () => {
  const base = makeSyntheticV2PacingFixture();
  const tenForks = structuredClone(base);
  tenForks.segments = Array.from({ length: 10 }, (_, i) => ({
    id: `fork_${i}`,
    kind: 'branch_split',
    startS: i * 100,
    reconvergeS: (i + 1) * 100,
    telegraphLeadS: 320,
    defaultBranchId: 'a',
    gates: [
      { branchId: 'a', uRange: [-26, 0], label: 'A' },
      { branchId: 'b', uRange: [0, 26], label: 'B' },
    ],
    branches: {
      a: { splineDelta: [], waves: [], rings: [] },
      b: { splineDelta: [], waves: [], rings: [] },
    },
  }));
  const t0 = performance.now();
  assert.throws(() => analyzeLevelPacing(tenForks), /routes > 256/);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 50, `10-fork guard took ${elapsedMs.toFixed(2)}ms (>= 50ms)`);

  const tooManySegs = structuredClone(base);
  tooManySegs.segments = Array.from({ length: 33 }, (_, i) => ({
    id: `seg_${i}`,
    kind: 'corridor',
    startS: i * 10,
    endS: (i + 1) * 10,
    waves: [],
    rings: [],
  }));
  assert.throws(() => analyzeLevelPacing(tooManySegs), /segments > 32/);

  const tooManyBranches = structuredClone(base);
  const branches = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [`b${i}`, { splineDelta: [], waves: [], rings: [] }])
  );
  tooManyBranches.segments = [
    {
      id: 'wide_fork',
      kind: 'branch_split',
      startS: 0,
      reconvergeS: 500,
      telegraphLeadS: 320,
      defaultBranchId: 'b0',
      gates: Object.keys(branches).map((id) => ({ branchId: id, uRange: [-26, 26], label: id })),
      branches,
    },
  ];
  assert.throws(() => analyzeLevelPacing(tooManyBranches), /branches > 6/);
});
