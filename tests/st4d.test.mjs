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
  getObstacleBoxes,
} from '../docs/.vitepress/theme/utils/st4dModel.js';
import {
  buildPaddedSmoothedField,
  extractSurfaceNetsGeometry,
} from '../docs/.vitepress/theme/utils/st4dIsosurface.js';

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
  assert.deepEqual([...obsOf(decodedL1)].sort(), ['bastion', 'oilrig', 'seastack']);
  assert.deepEqual([...obsOf(decodedL2)].sort(), ['boulder', 'bridge', 'butte', 'canyoncliff']);
  assert.deepEqual([...obsOf(decodedL3)].sort(), ['carbet', 'islet', 'junglearch', 'raft', 'snag', 'waterfall']);
  assert.ok(decodedL2.some((f) => f.phase === 2 && f.boss && Number.isFinite(f.boss.x)));
  const pPlane = projectPoint(0, 11.35, -40, decodedL2[0], 'plane', bindings);
  const pNdc = projectPoint(0, 11.35, -40, decodedL2[0], 'ndc', bindings);
  assert.ok(Math.abs(pPlane.nx) < 0.01 && Math.abs(pPlane.ny) < 0.01);
  assert.ok(Number.isFinite(pNdc.nx) && Number.isFinite(pNdc.ny));

  const grid = computeSt4dGrid(decodedL2, 'plane', bindings, false, 8);
  assert.equal(grid.unfair.length, grid.Rt);
  assert.equal(grid.pacing.length, grid.Rt);
  assert.equal(grid.safeField.length, grid.Rx * grid.Ry * grid.Rt);
  assert.ok(grid.safeField.some((v) => v === 1));

  const bounds = { rx: grid.Rx, ry: grid.Ry, rt: grid.Rt, hw: 26, hh: 12, cellT: grid.cellT, ts: 5.5 };
  const paddedSafe = buildPaddedSmoothedField(grid.safeField, grid.Rx, grid.Ry, grid.Rt, 1, 2, 'min');
  const safeGeo = extractSurfaceNetsGeometry(paddedSafe, 0.5, bounds, 1);
  assert.ok(safeGeo && safeGeo.index.count > 0);
  const posArr = safeGeo.attributes.position.array;
  const nrmArr = safeGeo.attributes.normal.array;
  assert.ok(posArr.every((n) => Number.isFinite(n)));
  assert.ok(nrmArr.every((n) => Number.isFinite(n)));
  safeGeo.dispose();

  // Regression guard: oilrig AABB (deck top 20.06u) blocks Sector 1 center ceiling in Phase 1
  const rigBoxes = getObstacleBoxes(
    { kind: 'oilrig', x: 0, y: 0, z: 0, spanX: 13.86, deckY: 16.1, halfZ: 9.9 },
    bindings
  );
  const rigDeck = rigBoxes.find((b) => b.part === 'deck');
  assert.ok(rigDeck && Math.abs(rigDeck.cy + rigDeck.hy - 20.06) < 0.05);
  assert.equal(rigBoxes.filter((b) => b.part === 'leg').length, 4);
  const gridL1 = computeSt4dGrid(decodedL1, 'plane', bindings, false, 8);
  const kP1 = Math.floor(45 / gridL1.cellT);
  const iCenter = Math.floor(gridL1.Rx / 2);
  let ceilingBlockedCount = 0;
  for (let k = 0; k < kP1; k++) {
    if (gridL1.safeField[(k * gridL1.Ry + (gridL1.Ry - 1)) * gridL1.Rx + iCenter] === 0) ceilingBlockedCount++;
  }
  assert.equal(ceilingBlockedCount, kP1);
});
