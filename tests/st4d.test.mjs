import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { extractConstants } from '../scripts/st4d/extract_constants.mjs';
import { runHeadlessReplay } from '../scripts/st4d/headless_replay.mjs';
import {
  extractBindings,
  decodeTelemetryRun,
  projectPoint,
  computeSt4dGrid,
} from '../docs/.vitepress/theme/utils/st4dModel.js';

function assertNoNullOrNaN(obj, path = '') {
  if (obj === null || Number.isNaN(obj)) {
    throw new Error(`Unexpected null/NaN at ${path}`);
  }
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => assertNoNullOrNaN(v, `${path}[${i}]`));
    return;
  }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      assertNoNullOrNaN(v, `${path}.${k}`);
    }
  }
}

test('ST4D extractConstants produces zero errors/nulls and matches committed manifest', () => {
  const live = extractConstants({ write: false });
  const raw = JSON.stringify(live);
  assert.equal(raw.includes('"error"'), false);
  assertNoNullOrNaN(live, 'constants');

  assert.equal(live.envelope.boundsX.min, -26);
  assert.equal(live.envelope.boundsX.max, 26);
  assert.equal(live.weapons.fireCooldown.value, 0.105);
  assert.equal(live.boss.level1.hasCentralBeam, false);
  assert.equal(live.boss.level2.hasCentralBeam, true);
  assert.equal(live.boss.level2.beamCount, 1);
  assert.equal(live.boss.level3.hasCentralBeam, true);
  assert.equal(live.boss.level3.beamCount, 2);
  assert.ok(live.patterns['gunship/fire'].spreadAnglesDeg.every((a) => Number.isFinite(a)));

  const committed = JSON.parse(fs.readFileSync('docs/data/st4d.constants.json', 'utf8'));
  assert.deepEqual(live, committed);
});

test('ST4D headlessReplay deterministically captures Sectors 1, 2, 3 and feeds st4dModel', () => {
  const { telemetry } = runHeadlessReplay({ stride: 12, write: false });
  assert.equal(telemetry.schema, 'st4d.telemetry.v2');
  assert.equal(telemetry.runs.length, 3);
  assert.deepEqual(
    telemetry.runs.map((r) => r.level),
    [1, 2, 3]
  );

  for (const run of telemetry.runs) {
    assert.ok(run.frames.length > 100);
    assert.ok(
      run.simulatedUntil > 75 && run.simulatedUntil < 110,
      `relative duration expected, got ${run.simulatedUntil}`
    );
  }

  const l3Floors = telemetry.runs[2].frames.map((f) => f[4]);
  assert.equal(Math.max(...l3Floors), 14);
  assert.equal(Math.min(...l3Floors), 0);

  const constants = JSON.parse(fs.readFileSync('docs/data/st4d.constants.json', 'utf8'));
  const bindings = extractBindings(constants);
  const decodedL1 = decodeTelemetryRun(telemetry.runs[0], telemetry.kindList, telemetry.obsKindList);
  const decodedL2 = decodeTelemetryRun(telemetry.runs[1], telemetry.kindList, telemetry.obsKindList);
  const decodedL3 = decodeTelemetryRun(telemetry.runs[2], telemetry.kindList, telemetry.obsKindList);
  const kindsOf = (frames) => new Set(frames.flatMap((f) => f.enemies.map((e) => e.kind)));
  const obsOf = (frames) => new Set(frames.flatMap((f) => (f.obstacles || []).map((o) => o.kind)));
  assert.deepEqual([...kindsOf(decodedL1)].sort(), ['frigate', 'skimmer', 'xfoil']);
  assert.deepEqual([...kindsOf(decodedL2)].sort(), ['crawler', 'gunship', 'interceptor']);
  assert.deepEqual([...kindsOf(decodedL3)].sort(), ['cayman', 'piranha', 'wasp']);
  assert.deepEqual([...obsOf(decodedL1)], ['oilrig']);
  assert.deepEqual([...obsOf(decodedL2)], ['bridge']);
  assert.deepEqual([...obsOf(decodedL3)], ['junglearch']);
  assert.ok(decodedL2.some((f) => f.phase === 2 && f.boss && Number.isFinite(f.boss.x)));
  const pPlane = projectPoint(0, 11.35, -40, decodedL2[0], 'plane', bindings);
  const pNdc = projectPoint(0, 11.35, -40, decodedL2[0], 'ndc', bindings);
  assert.ok(Math.abs(pPlane.nx) < 0.01 && Math.abs(pPlane.ny) < 0.01);
  assert.ok(Number.isFinite(pNdc.nx) && Number.isFinite(pNdc.ny));

  const grid = computeSt4dGrid(decodedL2, 'plane', bindings, false, 8);
  assert.equal(grid.unfair.length, grid.Rt);
  assert.equal(grid.pacing.length, grid.Rt);
});
