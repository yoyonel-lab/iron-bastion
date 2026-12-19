import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  decodeSt4dTelemetryBinary,
  decompressSt4dTelemetryBinary,
  encodeSt4dTelemetryBinary,
} from '../docs/.vitepress/theme/utils/st4dTelemetryCodec.js';
import {
  decodeBenchmarksHistoryBinary,
  decompressBenchmarksHistoryBinary,
  encodeBenchmarksHistoryBinary,
} from '../docs/.vitepress/theme/utils/benchmarksHistoryCodec.js';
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
  CORRIDOR_BOUND_X,
  CORRIDOR_MAX_REACH_Y,
  isObstacleBoxReachable,
} from '../src/physics/sceneryHitboxSpecs.js';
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
  assert.equal(live.shipDecomposition.partCount, 7);
  assert.equal(live.shipDecomposition.handlingBounds.oneGdiffLost.driftX, 6.8);
  assert.equal(live.shipDecomposition.handlingBounds.bothGdiffsLost.driftX, 0);
  assert.equal(live.shipDecomposition.handlingBounds.bothGdiffsLost.rollCooldown, 0.55);
  assert.equal(live.bgmScores.length, 6);
  assert.equal(live.modelCatalog.length, 29);
  assert.equal(live.pools.debris.capacity, 36);
  assert.ok(
    live.modelCatalog.every((m) => m.visibleMeshes > 0 && m.totalMeshes >= m.visibleMeshes && m.triangles > 0)
  );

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
  assert.deepEqual([...obsOf(decodedL1)].sort(), ['oilrig']);
  assert.deepEqual([...obsOf(decodedL2)].sort(), ['boulder', 'bridge', 'butte']);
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

  // Regression guard: oilrig AABB (geometry-fitted deck top ~20.59u) blocks Sector 1 center ceiling in Phase 1
  const rigBoxes = getObstacleBoxes(
    { kind: 'oilrig', x: 0, y: 0, z: 0, spanX: 13.86, deckY: 16.1, halfZ: 9.9 },
    bindings
  );
  const rigDeck = rigBoxes.find((b) => b.part === 'deck');
  assert.ok(rigDeck && rigDeck.cy + rigDeck.hy >= 20.0 && rigDeck.cy + rigDeck.hy <= CORRIDOR_MAX_REACH_Y);
  assert.equal(rigBoxes.filter((b) => b.part === 'leg').length, 8);
  const gridL1 = computeSt4dGrid(decodedL1, 'plane', bindings, false, 8);
  const kP1 = Math.floor(45 / gridL1.cellT);
  const iCenter = Math.floor(gridL1.Rx / 2);
  let ceilingBlockedCount = 0;
  for (let k = 0; k < kP1; k++) {
    if (gridL1.safeField[(k * gridL1.Ry + (gridL1.Ry - 1)) * gridL1.Rx + iCenter] === 0) ceilingBlockedCount++;
  }
  assert.equal(ceilingBlockedCount, kP1);
});

function isBoxWithinCorridorBudget(box, baseY) {
  const relTop = box.cy - baseY + box.hy;
  return (
    isObstacleBoxReachable(box.cx, box.cy, box.hx, box.hy, box.hz, 0, baseY) &&
    Math.abs(box.cx) + box.hx <= CORRIDOR_BOUND_X + 8.5 &&
    relTop <= CORRIDOR_MAX_REACH_Y + 0.3
  );
}

function auditObstacleRecord(o, bindings, stats) {
  stats.totalObs++;
  if (Math.abs(o.x) > CORRIDOR_BOUND_X) stats.bankProps++;
  const boxes = getObstacleBoxes(o, bindings);
  if (boxes.length === 0) stats.emptyObs++;
  for (const box of boxes) {
    if (!isBoxWithinCorridorBudget(box, o.y)) stats.badBoxes++;
  }
}

function auditTelemetryRunObstacles(frames, bindings) {
  const stats = { totalObs: 0, emptyObs: 0, bankProps: 0, badBoxes: 0 };
  for (const fr of frames) {
    for (const o of fr.obstacles) auditObstacleRecord(o, bindings, stats);
  }
  return stats;
}

test('CI Lock: ST4D binary telemetry contains zero bank scenery or out-of-corridor obstacle boxes', async () => {
  const constants = JSON.parse(fs.readFileSync('docs/data/st4d.constants.json', 'utf8'));
  const rawBin = fs.readFileSync('docs/public/data/st4d.telemetry.bin');
  const telemetry = decodeSt4dTelemetryBinary(gunzipSync(rawBin));
  const asyncDecoded = await decompressSt4dTelemetryBinary(rawBin);
  assert.equal(asyncDecoded.runs.length, telemetry.runs.length);
  const bindings = extractBindings(constants);

  for (const run of telemetry.runs) {
    const frames = decodeTelemetryRun(run, telemetry.kindList, telemetry.obsKindList);
    const { totalObs, emptyObs, bankProps, badBoxes } = auditTelemetryRunObstacles(frames, bindings);
    assert.ok(totalObs > 0, `${run.label}: expected reachable corridor obstacles`);
    assert.equal(bankProps, 0, `${run.label}: bank prop (|x| > 26) leaked into st4d.telemetry.bin`);
    assert.equal(emptyObs, 0, `${run.label}: unreachable obstacle leaked into st4d.telemetry.bin`);
    assert.equal(badBoxes, 0, `${run.label}: out-of-corridor or above-ceiling obstacle box leaked into ST4D`);
  }

  // Also verify ST4T & IBBH codec integrity + committed benchmarks-history.bin
  const reEncoded = encodeSt4dTelemetryBinary(telemetry);
  assert.equal(decodeSt4dTelemetryBinary(reEncoded).runs[0].frames.length, telemetry.runs[0].frames.length);
  const histBin = fs.readFileSync('docs/public/data/benchmarks-history.bin');
  const hist = await decompressBenchmarksHistoryBinary(histBin);
  assert.ok(Array.isArray(hist.runs) && hist.runs.length > 0);
  const histRe = encodeBenchmarksHistoryBinary({ runs: hist.runs.slice(0, 1) });
  assert.equal(decodeBenchmarksHistoryBinary(histRe).runs[0].runId, hist.runs[0].runId);
});
