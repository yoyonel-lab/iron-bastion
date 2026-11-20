import test from 'node:test';
import assert from 'node:assert/strict';
import { runWorldAudit, checkFrameInvariants, diffWorldReports } from '../scripts/verify_world.mjs';

test('World invariants hold across perf:matrix (6 stages > 6.5s ring boundary), natural S1/S2/S3, death/retry, and photo pause', async () => {
  const res = await runWorldAudit({ matrixTicks: 405, checkPhoto: true });
  assert.ok(res.frameCount >= 300, `Expected >= 300 world snapshots, got ${res.frameCount}`);
  assert.deepEqual(
    res.violations,
    [],
    `World invariant violations: ${JSON.stringify(res.violations.slice(0, 5))}`
  );
});

test('checkFrameInvariants detects stray G-ring in BOSS_COMBAT and inactive biome scenery leak', () => {
  const cleanSnap = {
    tick: 10,
    fsm: 'BOSS_COMBAT',
    state: {
      level: 1,
      phase: 2,
      started: true,
      ended: false,
      dying: false,
      simPaused: false,
      weaponsHold: false,
      cinematicCam: 'CHASE',
      bossRevealT: 1,
      worldSpeed: 72,
      worldScrollZ: 100,
      plateauY: 0,
      shield: 100,
      score: 0,
    },
    ship: { pos: [0, 6.5, 0], cam: [0, 8.8, 13.5], focal: 20, vis: true },
    bosses: {
      b1: { vis: true, sub: 'A', atk: 'STALK', hp: 220, scale: 1, hullY: 0, anchor: [0, 8, -50], beam: 'IDLE' },
      b2: { vis: false, sub: 'A', atk: 'STALK', hp: 280, scale: 1, hullY: 0, anchor: [0, 0, 0], beam: 'IDLE' },
      b3: { vis: false, sub: 'A', atk: 'STALK', hp: 320, scale: 1, hullY: 0, anchor: [0, 0, 0], beam: 'IDLE' },
    },
    enemies: [],
    rings: [[0, 1, -10.5, 6.5, -140]],
    visibleRingMeshes: 1,
    projCount: 0,
    projs: [],
    fbCount: 0,
    scenery: {
      s1: [['oilrig', 0, 0, 0, -50]],
      s2: [['bridge', 1, 0, 0, -50]],
      s3: [],
      wfZ: null,
      s3Backdrop: false,
    },
  };

  const violations = checkFrameInvariants(cleanSnap, 'synthetic');
  const rules = violations.map((v) => v.rule);
  assert.ok(rules.includes('zero_rings_in_boss'));
  assert.ok(rules.includes('inactive_biome_hidden'));
});

test('diffWorldReports flags positional regressions on bosses, rings, and scenery', () => {
  const frame = {
    tick: 0,
    state: { level: 1, phase: 2, worldSpeed: 72 },
    ship: { pos: [0, 6.5, 0], cam: [0, 8.8, 13.5], focal: 20 },
    bosses: {
      b1: { vis: true, sub: 'A', atk: 'STALK', hp: 220, scale: 1, hullY: 0, anchor: [0, 8, -50], beam: 'IDLE' },
      b2: { vis: false, sub: 'A', atk: 'STALK', hp: 280, scale: 1, hullY: 0, anchor: [0, 0, 0], beam: 'IDLE' },
      b3: { vis: false, sub: 'A', atk: 'STALK', hp: 320, scale: 1, hullY: 0, anchor: [0, 0, 0], beam: 'IDLE' },
    },
    enemies: [],
    rings: [],
    projCount: 0,
    scenery: { s1: [['oilrig', 0, 0, 0, -50]], s2: [], s3: [], wfZ: null, s3Backdrop: false },
  };
  const shifted = structuredClone(frame);
  shifted.bosses.b1.anchor[2] = -48.5;
  shifted.rings.push([0, 1, 0, 5, -40]);

  const diff = diffWorldReports(
    { scenarios: { perf_matrix: { s1: [frame] } } },
    { scenarios: { perf_matrix: { s1: [shifted] } } }
  );
  assert.equal(diff['matrix/s1'].totalDiffs, 2);
  assert.equal(diff['matrix/s1'].byCat['boss.b1'], 1);
  assert.equal(diff['matrix/s1'].byCat.rings, 1);
});
