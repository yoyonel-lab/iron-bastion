import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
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

  // S4 schemaVersion: 2 Bishop rail showcase metrics & per-route enemies/s
  const s4 = byId.get(4);
  assert.ok(s4, 'missing Sector 4 v2 showcase');
  assert.equal(s4.schemaVersion, 2);
  assert.ok(s4.activeSec > 0);
  assert.ok(s4.diversity.branchCount >= 2);
  assert.ok(s4.diversity.curvatureRadPerM > 0);
  assert.equal(s4.routes.length, 4);
  assert.ok(s4.enemiesPerSecRange, 'v2 must expose enemiesPerSecRange');
  for (const r of s4.routes) {
    assert.ok(r.enemies > 0 && r.activeSec > 0);
    const expected = Number((r.enemies / r.activeSec).toFixed(3));
    assert.equal(r.enemiesPerSec, expected, `route ${r.id} enemiesPerSec mismatch`);
    assert.ok(r.boostActiveSec > 0 && r.boostActiveSec < r.activeSec, `route ${r.id} boost must finish faster`);
    assert.equal(
      r.boostEnemiesPerSec,
      Number((r.enemies / r.boostActiveSec).toFixed(3)),
      `route ${r.id} boostEnemiesPerSec mismatch`
    );
  }
  const routeRates = s4.routes.map((r) => r.enemiesPerSec);
  const boostRates = s4.routes.map((r) => r.boostEnemiesPerSec);
  assert.equal(s4.enemiesPerSecRange.min, Math.min(...routeRates));
  assert.equal(s4.enemiesPerSecRange.max, Math.max(...routeRates));
  assert.deepEqual(s4.boostEnemiesPerSecRange, {
    min: Math.min(...boostRates),
    max: Math.max(...boostRates),
  });
  const defaultRoute = s4.routes.find((r) => r.id === 'high_ridge->upper_skyway');
  assert.ok(defaultRoute, 'expected default route high_ridge->upper_skyway');
  assert.equal(s4.enemiesPerSec, defaultRoute.enemiesPerSec);
  assert.ok(s4.enemiesPerSec < s4.diversity.totalEnemies / s4.activeSec);
  // v1 S1..S3 must NOT gain v2-only fields
  for (const id of [1, 2, 3]) {
    assert.equal(Object.hasOwn(byId.get(id), 'routes'), false);
    assert.equal(Object.hasOwn(byId.get(id), 'enemiesPerSecRange'), false);
    assert.equal(Object.hasOwn(byId.get(id), 'boostEnemiesPerSecRange'), false);
  }
});

test('analyzeLevelPacing aligns default branch fallback with gates[0] before Object.keys order', () => {
  const s4 = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'assets/studio/levels/sector_04.json'), 'utf8'));
  const mutated = structuredClone(s4);
  const fork = mutated.segments.find((s) => s.kind === 'branch_split');
  assert.ok(fork);
  delete fork.defaultBranchId;
  // Reverse Object.keys order while keeping gates[0] pointing at high_ridge
  const reordered = {};
  reordered.low_gorge = fork.branches.low_gorge;
  reordered.high_ridge = fork.branches.high_ridge;
  fork.branches = reordered;
  assert.equal(Object.keys(fork.branches)[0], 'low_gorge');
  assert.equal(fork.gates[0].branchId, 'high_ridge');
  const baseline = analyzeLevelPacing(s4);
  const analyzed = analyzeLevelPacing(mutated);
  assert.equal(
    analyzed.enemiesPerSec,
    baseline.enemiesPerSec,
    'without defaultBranchId, audit must fall back to gates[0].branchId just like runtime'
  );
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
