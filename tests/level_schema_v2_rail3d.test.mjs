// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { FIXED_DT } from '../src/core/math.js';
import { GAME_STATE, createGameFsm, forceGameState } from '../src/core/gameFsm.js';
import {
  BISHOP_FRAME_MODE,
  MIN_BRANCH_TELEGRAPH_LEAD_S,
  compileBranchDelta,
  compileCorridorSpline,
  computeLevelContentHash,
  createCorridorFrameOut,
  evaluateCorridorSpline,
  projectRailLocalToCameraFrame,
  resolveBranchGate,
} from '../src/core/corridorSpline.js';
import {
  LEVEL_SCHEMA_VERSION_V2,
  validateLevelDefinition,
  validateLevelPatchPayload,
} from '../src/core/levelSchema.js';
import {
  computePlanarReflectionTransition,
  createAltitudeFrame,
  evalFloorYAtZ,
  evalSmoothFloorYAtZ,
  evalWaterYAtZ,
  resolveWaterFloorY,
  syncAltitudeFrame,
} from '../src/core/altitudeContract.js';
import { V2_RAIL_DEMO_LEVEL_ID, V2_RAIL_DEMO_PARAM, buildV2RailDemoLevel } from '../src/core/v2DemoLevel.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { updateSceneryVisuals } from '../src/graphics/sceneVisualSystems.js';
import { createSt4dDebugOverlay } from '../src/graphics/st4dDebugOverlay.js';
import { renderV2RailDebugOverlay } from '../src/graphics/v2RailDebugViz.js';
import { createReplayController } from '../src/app/replayController.js';
import { launchInitialMode } from '../src/app/replayWiring.js';
import { buildCameraVolumePoses } from '../src/core/visibilityPvs.js';
import {
  IBR2_BYTES_PER_TICK,
  IBR2_HEADER_BYTES,
  SIM_COMPAT_VERSION,
  decodeReplayBinary,
  encodeReplayBinary,
} from '../src/core/replayFormat.js';
import {
  getCompiledCorridorSpline,
  getLevel,
  isLevelV2,
  patchLevel,
  registerLevel,
  resetBuiltinLevels,
} from '../src/gameplay/levelLoader.js';
import { stepEnemyMotion } from '../src/gameplay/patterns.js';
import { createGameState } from '../src/gameplay/state.js';
import { createCameraDirector } from '../src/gameplay/cameraDirector.js';
import { createV2RailRuntime, stepV2RailDirector } from '../src/gameplay/v2RailRuntime.js';
import { hotRebuildV2RailRuntime } from '../src/gameplay/studioV2RailHotRebuild.js';
import { createReplayRecorder } from '../src/app/replayRecorder.js';
import { buildLocalSummary } from '../src/app/replayEncoder.js';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';

/**
 * Builds a deterministic synthetic `schemaVersion: 2` canyon level featuring an S-curve 3D rail,
 * vertical relief, roll banking, narrowing corridor, hybrid `s + segTimer + sWindow` waves/rings,
 * and a `branch_split` (`high_ridge` vs `low_gorge`) with `telegraphLeadS = 320 >= 315` and C1 reconvergence.
 */
function makeSyntheticV2Level(overrides = {}) {
  return {
    schemaVersion: 2,
    id: 4,
    key: 's4_v2_test',
    name: 'SECTOR 04 // BISHOP FORK TEST',
    biome: 'canyon',
    bossArchetype: 'canyon_goliath',
    corridorSpline: {
      lutStepsPerSeg: 64,
      frameMode: BISHOP_FRAME_MODE,
      points: [
        {
          co: [0, 12, 0],
          handleLeft: [0, 12, 90],
          handleRight: [0, 12, -90],
          rollDeg: 0,
          halfWidth: 26,
          minY: 2.2,
          maxY: 20.5,
          speedMul: 1.0,
        },
        {
          co: [110, 4, -520],
          handleLeft: [55, 10, -340],
          handleRight: [165, -2, -700],
          rollDeg: -14,
          halfWidth: 22,
          minY: 2.4,
          maxY: 19.0,
          speedMul: 1.05,
        },
        {
          co: [-95, 16, -1180],
          handleLeft: [-45, 10, -960],
          handleRight: [-145, 22, -1400],
          rollDeg: 15,
          halfWidth: 20,
          minY: 2.6,
          maxY: 18.5,
          speedMul: 1.0,
        },
        {
          co: [0, 6, -1820],
          handleLeft: [-40, 10, -1620],
          handleRight: [40, 2, -2020],
          rollDeg: 0,
          halfWidth: 26,
          minY: 2.2,
          maxY: 20.5,
          speedMul: 1.0,
        },
      ],
    },
    segments: [
      {
        id: 'act1_approach',
        kind: 'corridor',
        startS: 0,
        endS: 520,
        pacing: { waveLeadSec: 1.2, maxDurationSec: 20 },
        waves: [
          {
            offsetSec: 0.4,
            sWindow: [20, 460],
            enemies: [
              { kind: 'interceptor', u: -8, v: 9, ds: 120, pattern: 'weave', patternOffset: 0 },
              { kind: 'wasp', u: 8, v: 11, ds: 130, pattern: 'corkscrew', patternOffset: 1.2 },
            ],
            comms: {
              speaker: 'FOX // LEADER',
              msg: 'Entering curved canyon S-bend!',
              color: '#57e6ff',
              freq: 380,
            },
          },
        ],
        rings: [{ atS: 260, u: 0, v: 8, isUpgrade: true }],
      },
      {
        id: 'act2_fork',
        kind: 'branch_split',
        startS: 520,
        reconvergeS: 1120,
        telegraphLeadS: 320,
        defaultBranchId: 'high_ridge',
        gates: [
          { branchId: 'high_ridge', uRange: [-26, 0], vRange: [8, 21], label: 'RIDGE // HIGH RISK' },
          { branchId: 'low_gorge', uRange: [0, 26], vRange: [2, 12], label: 'GORGE // FAST LANE' },
        ],
        branches: {
          high_ridge: {
            splineDelta: [
              { f: 0.35, du: -14, dv: 10, dRollDeg: -8, dHalfWidth: -2 },
              { f: 0.65, du: -12, dv: 8, dRollDeg: -6, dHalfWidth: -2 },
            ],
            waves: [
              {
                atS: 620,
                enemies: [{ kind: 'gunship', u: -6, v: 10, ds: 115, pattern: 'strafe' }],
              },
            ],
            rings: [{ atS: 820, u: -6, v: 9, isUpgrade: true }],
            speedMul: 1.0,
            rewardBonus: 1500,
          },
          low_gorge: {
            splineDelta: [{ sFrac: 0.5, du: 16, dv: -5, dRollDeg: 9, dHalfWidth: 2 }],
            waves: [
              {
                offsetSec: 0.5,
                enemies: [{ kind: 'crawler', u: 6, v: 4, ds: 110, pattern: 'weave' }],
              },
            ],
            rings: [{ atS: 820, u: 6, v: 6, isUpgrade: false }],
            speedMul: 1.2,
            rewardBonus: 0,
          },
        },
      },
      {
        id: 'act3_finale',
        kind: 'corridor',
        startS: 1120,
        endS: 1620,
        waves: [{ atS: 1180, enemies: [{ kind: 'interceptor', u: 0, v: 9, ds: 120, pattern: 'weave' }] }],
        rings: [{ atS: 1320, u: 0, v: 7.5, isUpgrade: false }],
      },
    ],
    bossArena: {
      anchorS: 1620,
      backdropCullS: 175,
      clearHalfX: 42,
      coreHp: 240,
    },
    scenery: {
      props: [
        { kind: 'canyoncliff', s: 180, u: -32, v: 0, scale: 1.4 },
        { kind: 'canyoncliff', s: 240, u: 32, v: 0, scale: 1.4 },
        { kind: 'butte', s: 700, u: -18, v: 0, branchId: 'high_ridge', scale: 1.2 },
        { kind: 'butte', s: 700, u: 18, v: 0, branchId: 'low_gorge', scale: 1.2 },
        { kind: 'boulder', x: 24, y: 0, z: -120, scale: 1.2 },
      ],
    },
    bezierCurves: [],
    ...overrides,
  };
}

test('1. Bishop Parallel Transport LUT: twist-free S-curve, C1 continuity, 0-GC & branch reconvergence', () => {
  const def = makeSyntheticV2Level();
  const compiled = compileCorridorSpline(def.corridorSpline);
  assert.equal(compiled.frameMode, BISHOP_FRAME_MODE);
  assert.ok(compiled.totalLength > 1800, `Expected length > 1800, got ${compiled.totalLength}`);
  assert.equal(compiled.sLut.length, compiled.sampleCount);

  const out = createCorridorFrameOut();
  let minUpY = Infinity;
  let prevUx = 0;
  let prevUy = 1;
  let prevUz = 0;

  for (let i = 0; i <= 400; i++) {
    const s = (i / 400) * compiled.totalLength;
    const ret = evaluateCorridorSpline(compiled, s, out, null);
    assert.equal(ret, out, 'evaluateCorridorSpline must reuse out object (0-GC)');
    const tLen = Math.hypot(out.tx, out.ty, out.tz);
    const rLen = Math.hypot(out.rx, out.ry, out.rz);
    const uLen = Math.hypot(out.ux, out.uy, out.uz);
    assert.ok(Math.abs(tLen - 1) < 1e-10, `|T| != 1 at s=${s}`);
    assert.ok(Math.abs(rLen - 1) < 1e-10, `|R| != 1 at s=${s}`);
    assert.ok(Math.abs(uLen - 1) < 1e-10, `|U| != 1 at s=${s}`);
    assert.ok(Math.abs(out.tx * out.rx + out.ty * out.ry + out.tz * out.rz) < 1e-10, 'T.R != 0');
    assert.ok(Math.abs(out.tx * out.ux + out.ty * out.uy + out.tz * out.uz) < 1e-10, 'T.U != 0');
    assert.ok(Math.abs(out.rx * out.ux + out.ry * out.uy + out.rz * out.uz) < 1e-10, 'R.U != 0');
    if (out.uy < minUpY) minUpY = out.uy;
    if (i > 0) {
      const dotU = prevUx * out.ux + prevUy * out.uy + prevUz * out.uz;
      assert.ok(dotU > 0.98, `Unexpected normal/up flip across S-curve inflection: dotU=${dotU} at s=${s}`);
    }
    prevUx = out.ux;
    prevUy = out.uy;
    prevUz = out.uz;
    assert.ok(out.halfWidth >= 20 - 1e-9 && out.halfWidth <= 26 + 1e-9, 'Monotone halfWidth no overshoot');
    assert.ok(out.speedMul >= 1.0 - 1e-9 && out.speedMul <= 1.05 + 1e-9, 'Monotone speedMul no overshoot');
    assert.equal(out.floorY, out.py);
  }
  assert.ok(minUpY > 0.85, `Bishop up vector must stay upright through S-curve, got minUpY=${minUpY}`);

  // Random-access binary search must match sequential hint-fast-path bit-for-bit
  const outRand = createCorridorFrameOut();
  for (const s of [0, 312.5, 987.25, 1450.75, compiled.totalLength]) {
    evaluateCorridorSpline(compiled, s, out, null);
    outRand._hintIdx = 0;
    evaluateCorridorSpline(compiled, s, outRand, null);
    assert.equal(out.px, outRand.px);
    assert.equal(out.py, outRand.py);
    assert.equal(out.pz, outRand.pz);
    assert.equal(out.rollRad, outRand.rollRad);
  }

  // Branch delta C1 continuity at startS=520 and reconvergeS=1120
  const branchSeg = def.segments[1];
  const highDelta = compileBranchDelta('high_ridge', branchSeg.branches.high_ridge, 520, 1120);
  const baseStart = evaluateCorridorSpline(compiled, 520, createCorridorFrameOut(), null);
  const brStart = evaluateCorridorSpline(compiled, 520, createCorridorFrameOut(), highDelta);
  assert.ok(Math.hypot(brStart.px - baseStart.px, brStart.py - baseStart.py, brStart.pz - baseStart.pz) < 1e-9);
  assert.ok(Math.abs(brStart.rollRad - baseStart.rollRad) < 1e-9);

  const brMid = evaluateCorridorSpline(compiled, 820, createCorridorFrameOut(), highDelta);
  const baseMid = evaluateCorridorSpline(compiled, 820, createCorridorFrameOut(), null);
  assert.ok(brMid.py > baseMid.py + 5, 'high_ridge branch must elevate floor mid-branch');

  const baseEnd = evaluateCorridorSpline(compiled, 1120, createCorridorFrameOut(), null);
  const brEnd = evaluateCorridorSpline(compiled, 1120, createCorridorFrameOut(), highDelta);
  assert.ok(Math.hypot(brEnd.px - baseEnd.px, brEnd.py - baseEnd.py, brEnd.pz - baseEnd.pz) < 1e-9);
  assert.ok(Math.abs(brEnd.rollRad - baseEnd.rollRad) < 1e-9);
  const brPreEnd = evaluateCorridorSpline(compiled, 1119.5, createCorridorFrameOut(), highDelta);
  const basePreEnd = evaluateCorridorSpline(compiled, 1119.5, createCorridorFrameOut(), null);
  const slopeErr = Math.hypot(
    brPreEnd.px - basePreEnd.px,
    brPreEnd.py - basePreEnd.py,
    brPreEnd.pz - basePreEnd.pz
  );
  assert.ok(slopeErr < 0.05, `C1 reconvergence slope near reconvergeS must vanish, got ${slopeErr}`);

  // Local-to-camera projection at entityS === playerFrame.s reduces cleanly to (u, floorY + v, 0)
  const f0 = evaluateCorridorSpline(compiled, 600, createCorridorFrameOut(), null);
  const proj = { x: 0, y: 0, z: 0 };
  projectRailLocalToCameraFrame(compiled, f0, 600, -7.5, 11.2, null, proj, createCorridorFrameOut());
  assert.ok(Math.abs(proj.x - -7.5) < 1e-9);
  assert.ok(Math.abs(proj.y - (f0.floorY + 11.2)) < 1e-9);
  assert.ok(Math.abs(proj.z) < 1e-9);

  // Empty branch delta & speedMul blending
  const emptyDelta = compileBranchDelta('flat', { splineDelta: [], speedMul: 1.25 }, 100, 300);
  const fEmptyMid = evaluateCorridorSpline(compiled, 200, createCorridorFrameOut(), emptyDelta);
  const fBaseMid2 = evaluateCorridorSpline(compiled, 200, createCorridorFrameOut(), null);
  assert.ok(fEmptyMid.speedMul > fBaseMid2.speedMul * 1.2);
  // Out-of-range branch evaluation & clamping edge cases (s < 0, s > totalLength, NaN)
  const fNeg = evaluateCorridorSpline(compiled, -50, createCorridorFrameOut(), emptyDelta);
  assert.equal(fNeg.s, 0);
  const fOver = evaluateCorridorSpline(compiled, 999999, createCorridorFrameOut(), emptyDelta);
  assert.equal(fOver.s, compiled.totalLength);
  const fNaN = evaluateCorridorSpline(compiled, NaN, createCorridorFrameOut(), null);
  assert.equal(fNaN.s, 0);
  // Vertical tangent spline (tests |t0.y| > 0.999 fallback) + sharp slope clamping + degenerate segment + auto-f branchDelta
  const vertSpline = compileCorridorSpline({
    lutStepsPerSeg: 8,
    points: [
      {
        co: [0, 0, 0],
        handleLeft: [0, -10, 0],
        handleRight: [0, 10, 0],
        rollDeg: 0,
        halfWidth: 26,
        minY: 2,
        maxY: 20,
        speedMul: 1,
      },
      {
        co: [0, 20, 0],
        handleLeft: [0, 10, 0],
        handleRight: [0, 20, 0],
        rollDeg: 35,
        halfWidth: 10,
        minY: 2,
        maxY: 20,
        speedMul: 1.5,
      },
      {
        co: [0, 20, 0],
        handleLeft: [0, 20, 0],
        handleRight: [0, 20, -20],
        rollDeg: -35,
        halfWidth: 26,
        minY: 2,
        maxY: 20,
        speedMul: 0.7,
      },
      {
        co: [0, 20, -100],
        handleLeft: [0, 20, -80],
        handleRight: [0, 20, -120],
        rollDeg: 0,
        halfWidth: 26,
        minY: 2,
        maxY: 20,
        speedMul: 1,
      },
    ],
  });
  const vf = evaluateCorridorSpline(vertSpline, 10, createCorridorFrameOut(), null);
  assert.ok(Math.abs(Math.hypot(vf.rx, vf.ry, vf.rz) - 1) < 1e-9);
  const autoFDelta = compileBranchDelta(
    'auto',
    { splineDelta: [{ du: 5, dv: -3, dRollDeg: 5, dHalfWidth: -1 }, { du: -2 }] },
    10,
    90
  );
  const vfBr = evaluateCorridorSpline(vertSpline, 50, createCorridorFrameOut(), autoFDelta);
  assert.ok(Number.isFinite(vfBr.px));
});

test('2. Schema v2 validation, telegraphLeadS >= 315 enforcement, u = 0 gate determinism & v1 coexistence', () => {
  const valid = makeSyntheticV2Level();
  const res = validateLevelDefinition(valid);
  assert.equal(res.ok, true, `Valid v2 rejected: ${res.errors.join(', ')}`);
  assert.equal(res.value.schemaVersion, LEVEL_SCHEMA_VERSION_V2);
  assert.equal(res.value.bossArena.backdropCullZ, -175);
  assert.equal(res.value.segments[1].defaultBranchId, 'high_ridge');
  assert.equal(res.value.scenery.props[0].x, -32);
  assert.equal(res.value.scenery.props[0].z, -180);

  // Reject telegraphLeadS < 315 in BOTH strict validateLevelDefinition and fast registerLevel
  const badTelegraph = makeSyntheticV2Level();
  badTelegraph.segments[1].telegraphLeadS = MIN_BRANCH_TELEGRAPH_LEAD_S - 1;
  const rBadTel = validateLevelDefinition(badTelegraph);
  assert.equal(rBadTel.ok, false);
  assert.ok(rBadTel.errors.includes('segments[1].telegraphLeadS'));
  const rQuickTel = registerLevel(badTelegraph);
  assert.equal(rQuickTel.ok, false);
  assert.ok(rQuickTel.errors.includes('segments[1].telegraphLeadS'));

  // Reject non-Bishop frameMode (e.g. Frenet-Serret)
  const badFrame = makeSyntheticV2Level();
  badFrame.corridorSpline.frameMode = 'frenet_serret';
  assert.equal(validateLevelDefinition(badFrame).ok, false);
  assert.equal(registerLevel(badFrame).ok, false);

  // Reject bad spline points, bad segments, bad gates, bad anchorS, bad splineDelta
  const badPts = makeSyntheticV2Level();
  badPts.corridorSpline.lutStepsPerSeg = 2;
  badPts.corridorSpline.points = [
    {
      co: [0, 0, 0],
      handleLeft: [0, 0, 1],
      handleRight: [0, 0, -1],
      rollDeg: 99,
      halfWidth: 2,
      minY: 0,
      maxY: 1,
      speedMul: 5,
    },
    { co: [0, 0, -100], handleLeft: [0, 0, -90], handleRight: [0, 0, -110] },
  ];
  const rBadPts = validateLevelDefinition(badPts);
  assert.equal(rBadPts.ok, false);
  assert.ok(rBadPts.errors.includes('corridorSpline.lutStepsPerSeg'));
  assert.ok(rBadPts.errors.includes('corridorSpline.points[0].rollDeg'));
  assert.ok(rBadPts.errors.includes('corridorSpline.points[0].halfWidth'));

  const badSegs = makeSyntheticV2Level();
  badSegs.segments = [
    {
      id: 'dup',
      kind: 'corridor',
      startS: 0,
      endS: 200,
      waves: [{ offsetSec: -1, sWindow: [200, 100], enemies: [] }],
      rings: [{ bad: true }],
    },
    {
      id: 'dup',
      kind: 'branch_split',
      startS: 100,
      reconvergeS: 50,
      telegraphLeadS: 100,
      defaultBranchId: 'nope',
      gates: [{ branchId: 'missing', uRange: [5, -5], vRange: [10, 2] }],
      branches: { a: { speedMul: 9, rewardBonus: -1, splineDelta: [{ du: NaN }] } },
    },
  ];
  badSegs.bossArena = { anchorS: -10 };
  const rBadSegs = validateLevelDefinition(badSegs);
  assert.equal(rBadSegs.ok, false);
  assert.ok(rBadSegs.errors.includes('bossArena.anchorS'));
  assert.ok(rBadSegs.errors.includes('segments[1].id'));
  assert.ok(rBadSegs.errors.includes('segments[1].reconvergeS'));

  // Studio replace & patch support v2 corridorSpline/segments and reject malformed payloads without throwing
  const patchOk = validateLevelPatchPayload({ action: 'replace', level: valid });
  assert.equal(patchOk.ok, true);
  assert.equal(patchOk.value.level.schemaVersion, 2);
  const partialPatchOk = validateLevelPatchPayload({
    action: 'patch',
    levelId: 4,
    corridorSpline: valid.corridorSpline,
    segments: valid.segments,
  });
  assert.equal(partialPatchOk.ok, true);
  assert.equal(partialPatchOk.value.segments.length, 3);
  assert.equal(
    validateLevelPatchPayload({ action: 'patch', levelId: 4, corridorSpline: { points: [{}] } }).ok,
    false
  );
  // Regression checks (PR 2B Review Findings #2): inverted minY/default maxY, totalEnemies quota, malformed quickValidate, dangerous keys
  const invMinY = makeSyntheticV2Level();
  invMinY.corridorSpline.points[0] = { co: [0, 0, 0], handleLeft: [0, 0, 1], handleRight: [0, 0, -1], minY: 30 };
  assert.equal(validateLevelDefinition(invMinY).ok, false);

  const overEnemies = makeSyntheticV2Level();
  overEnemies.segments[0].waves = Array.from({ length: 10 }, (_, idx) => ({
    offsetSec: idx,
    enemies: Array.from({ length: 30 }, () => ({ kind: 'wasp', u: 0, v: 8, ds: 100 })),
  }));
  const overRes = validateLevelDefinition(overEnemies);
  assert.equal(overRes.ok, false);
  assert.ok(overRes.errors.includes('waves.totalEnemies'));

  const malformedQuick = makeSyntheticV2Level();
  malformedQuick.corridorSpline.points = [{}, {}];
  assert.equal(registerLevel(malformedQuick).ok, false, 'registerLevel must return ok:false instead of throwing');

  const protoPoison = makeSyntheticV2Level();
  protoPoison.segments[1].gates[0].branchId = 'constructor';
  assert.equal(validateLevelDefinition(protoPoison).ok, false);
  assert.equal(registerLevel(protoPoison).ok, false);

  // Deterministic gate resolution including boundary u = 0
  const forkSeg = res.value.segments[1];
  assert.equal(resolveBranchGate(forkSeg, -10, 14), 'high_ridge');
  assert.equal(resolveBranchGate(forkSeg, 10, 6), 'low_gorge');
  assert.equal(resolveBranchGate(forkSeg, 0, 10), 'high_ridge');
  assert.equal(resolveBranchGate(forkSeg, -0, 3), 'high_ridge');
  assert.equal(resolveBranchGate(forkSeg, 1e-11, 3), 'high_ridge');
  assert.equal(resolveBranchGate(forkSeg, 10, 19), 'low_gorge');

  // Builtin v1 coexistence
  resetBuiltinLevels();
  assert.equal(isLevelV2(1), false);
  assert.equal(isLevelV2(2), false);
  assert.equal(isLevelV2(3), false);
  assert.equal(getCompiledCorridorSpline(1), null);
  const reg = registerLevel(res.value, validateLevelDefinition);
  assert.equal(reg.ok, true);
  assert.equal(isLevelV2(4), true);
  assert.ok(getCompiledCorridorSpline(4));
  assert.equal(reg.level.levelHash, computeLevelContentHash(res.value));
  const patched = patchLevel(4, { segments: res.value.segments, bossArena: { backdropCullS: 190 } });
  assert.equal(patched.ok, true);
  assert.equal(patched.level.bossArena.backdropCullZ, -190);
  const bezPatch = validateLevelPatchPayload({
    action: 'patch',
    levelId: 4,
    bezierCurves: [
      {
        id: 'p_arc',
        durationSec: 2,
        points: [
          { co: [0, 8, -100], handleLeft: [0, 8, -110], handleRight: [5, 8, -90] },
          { co: [5, 8, -20], handleLeft: [2, 8, -30], handleRight: [8, 8, -10] },
        ],
      },
    ],
    segments: [
      {
        id: 'p_seg',
        kind: 'corridor',
        startS: 0,
        endS: 400,
        waves: [
          {
            offsetSec: 0,
            enemies: [{ kind: 'wasp', u: 0, v: 8, ds: 100, pattern: 'bezier', bezierCurveId: 'p_arc' }],
          },
        ],
      },
    ],
  });
  assert.equal(bezPatch.ok, true);
  resetBuiltinLevels();
});

test('3. AltitudeFrame FloorProfile & Visibility PVS Ω_cam along 3D Bishop rail', () => {
  const valid = validateLevelDefinition(makeSyntheticV2Level()).value;
  const compiled = compileCorridorSpline(valid.corridorSpline);

  // AltitudeFrame connected to continuous v2 floorY(s)
  const af = createAltitudeFrame();
  const f0 = evaluateCorridorSpline(compiled, 300, createCorridorFrameOut(), null);
  const mockState = {
    worldScrollZ: 300,
    prevWorldScrollZ: 298,
    plateauY: f0.floorY,
    prevPlateauY: f0.floorY,
    fsm: { activePhase: 1 },
    v2Rail: { spline: compiled, frame: f0, prevFrame: f0, activeBranchDelta: null },
  };
  syncAltitudeFrame(af, mockState, null, 0.5);
  const expectedAtCam = evaluateCorridorSpline(compiled, 299, createCorridorFrameOut(), null).floorY;
  assert.ok(Math.abs(af.renderFloorY - expectedAtCam) < 1e-6);
  const aheadY = evalFloorYAtZ(af, -120);
  const smoothAheadY = evalSmoothFloorYAtZ(af, -120);
  const expectedAhead = evaluateCorridorSpline(compiled, 419, createCorridorFrameOut(), null).floorY;
  assert.ok(Math.abs(aheadY - expectedAhead) < 1e-6);
  assert.equal(smoothAheadY, aheadY);

  // Switching back to v1 clears corridorRail cleanly
  syncAltitudeFrame(af, { plateauY: 14, prevPlateauY: 14, fsm: { activePhase: 1 }, v2Rail: null }, null, 1);
  assert.equal(af.renderFloorY, 14);
  assert.equal(evalFloorYAtZ(af, -100), 14);

  // Visibility PVS Ω_cam sampled along s on curved 3D rail
  const poses = buildCameraVolumePoses({
    level: 4,
    regime: 'corridor',
    count: 24,
    corridorSpline: compiled,
    sSamples: [100, 450, 820, 1250],
  });
  assert.equal(poses.length, 24);
  let maxAbsX = 0;
  for (const p of poses) {
    assert.ok(Math.abs(Math.hypot(...p.fwd) - 1) < 1e-6);
    assert.ok(Math.abs(Math.hypot(...p.right) - 1) < 1e-6);
    assert.ok(Math.abs(Math.hypot(...p.up) - 1) < 1e-6);
    if (Math.abs(p.pos[0]) > maxAbsX) maxAbsX = Math.abs(p.pos[0]);
  }
  assert.ok(maxAbsX > 50, `PVS Ω_cam poses must follow 3D horizontal curve, got maxAbsX=${maxAbsX}`);
});

function recordRailStats(g, rail, acc, tickIdx) {
  if (rail.telegraphActive && !acc.sawTelegraph) {
    acc.sawTelegraph = true;
    acc.telegraphDistAtFirst = rail.telegraphDistS;
  }
  if (rail.activeBranchId) acc.sawActiveBranch = rail.activeBranchId;
  if (rail.reconvergedSegments.has('act2_fork')) acc.sawReconverge = true;
  const hwDiff = Math.abs(rail.frame.halfWidth - 26);
  if (hwDiff > acc.maxHalfWidthDelta) acc.maxHalfWidthDelta = hwDiff;
  assert.ok(
    Math.abs(g.kin.shipPos.x) <= rail.frame.halfWidth + 1e-6,
    `Ship X exceeded dynamic halfWidth at tick ${tickIdx}`
  );
}

function recordV2TickTelemetry(g, acc, tickIdx) {
  const rail = g.state.v2Rail;
  if (rail) recordRailStats(g, rail, acc, tickIdx);
  if (Math.abs(g.kin.camRoll) > acc.maxAbsCamRoll) acc.maxAbsCamRoll = Math.abs(g.kin.camRoll);
  if (g.state.runStats.enemiesSpawned > 0) acc.sawEnemyV2 = true;
  const cur = g.state.fsm.current;
  if (cur === GAME_STATE.BOSS_APPROACH) {
    acc.sawBossApproach = true;
    if (rail) {
      if (acc.approachStartRailS === null) acc.approachStartRailS = rail.frame.s;
      acc.approachEndRailS = rail.frame.s;
    }
  }
  if (cur !== GAME_STATE.BOSS_COMBAT) return false;
  acc.sawBossCombat = true;
  acc.combatRailNull = g.state.v2Rail === null;
  acc.combatPlateauY = g.state.plateauY;
  acc.combatShipY = g.kin.shipPos.y;
  return true;
}

function runV2Scenario({ steerX, steerY, ticks = 2100 }) {
  resetBuiltinLevels();
  const validated = validateLevelDefinition(makeSyntheticV2Level());
  assert.equal(validated.ok, true);
  assert.equal(registerLevel(validated.value, validateLevelDefinition).ok, true);

  const g = createHeadlessGame({ seed: 202604 });
  g.sim.startMission({ startLevel: 4, jumpToBoss: false });
  if (steerX === 0) for (const s of g.sceneryList) s.approachCleared = true;

  const acc = {
    sawTelegraph: false,
    telegraphDistAtFirst: Infinity,
    sawActiveBranch: null,
    sawReconverge: false,
    sawBossApproach: false,
    sawBossCombat: false,
    approachStartRailS: null,
    approachEndRailS: null,
    combatRailNull: false,
    combatPlateauY: -1,
    combatShipY: -1,
    sawEnemyV2: false,
    maxHalfWidthDelta: 0,
    maxAbsCamRoll: 0,
  };

  for (let i = 0; i < ticks; i++) {
    const curS = g.state.worldScrollZ || 0;
    const inGateWindow = curS >= 280 && curS <= 560;
    g.state.phaseInvulnTimer = 1.0;
    g.state.terrainInvulnTimer = 1.0;
    Object.assign(g.state.tickInput, {
      active: true,
      sx: inGateWindow ? steerX : 0,
      sy: inGateWindow ? steerY : 0,
      bank: 0,
      boost: 0,
      brake: 0,
    });
    if (steerX === 0) {
      g.kin.shipPos.x = 0;
      g.kin.shipVel.x = 0;
    }
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    g.sim.outbox.clear();
    if (recordV2TickTelemetry(g, acc, i)) break;
  }
  const snap = {
    ...acc,
    score: g.state.score,
    worldScrollZ: g.state.worldScrollZ,
    fsmState: g.state.fsm.current,
    branchChoices: g.state.v2Rail ? [...g.state.v2Rail.branchChoices] : [],
  };
  resetBuiltinLevels();
  return snap;
}

test('4. Deterministic 60 Hz v2 simulation: high_ridge vs low_gorge vs u=0 boundary, reconvergence & boss entry', () => {
  const highRun = runV2Scenario({ steerX: -0.75, steerY: 0.65 });
  assert.equal(highRun.sawTelegraph, true, 'Fork telegraph must trigger before startS');
  assert.ok(highRun.telegraphDistAtFirst >= 315 && highRun.telegraphDistAtFirst <= 321);
  assert.equal(highRun.sawActiveBranch, 'high_ridge');
  assert.equal(highRun.sawReconverge, true, 'high_ridge must reconverge cleanly at reconvergeS');
  assert.equal(highRun.sawBossApproach, true, 'v2 rail must transition cleanly to BOSS_APPROACH via anchorS');
  assert.ok(
    highRun.approachEndRailS - highRun.approachStartRailS > 150,
    'v2Rail.frame.s must continue advancing during BOSS_APPROACH (zero scenery freeze)'
  );
  assert.equal(highRun.sawBossCombat, true, 'v2 rail must reach BOSS_COMBAT cleanly');
  assert.equal(highRun.combatRailNull, true, 'state.v2Rail must be cleared upon entering BOSS_COMBAT');
  assert.equal(highRun.combatPlateauY, 0, 'plateauY must reset to 0 in BOSS_COMBAT');
  assert.ok(highRun.combatShipY >= 2.2 && highRun.combatShipY <= 20.5, 'shipPos.y clamped to flat boss arena');
  assert.equal(highRun.sawEnemyV2, true, 'Hybrid segment/branch waves must spawn enemies');
  assert.ok(highRun.maxHalfWidthDelta > 4, 'Dynamic corridor halfWidth must vary along spline');
  assert.ok(highRun.maxAbsCamRoll > 0.14, 'Bishop rail roll(s) must tilt chase camera');
  assert.ok(highRun.score >= 1500, 'high_ridge rewardBonus must be awarded');

  const lowRun = runV2Scenario({ steerX: 0.75, steerY: -0.45 });
  assert.equal(lowRun.sawTelegraph, true);
  assert.equal(lowRun.sawActiveBranch, 'low_gorge');
  assert.equal(lowRun.sawReconverge, true);
  assert.equal(lowRun.sawBossApproach, true);

  // Boundary u = 0 must deterministically select defaultBranchId ('high_ridge')
  const zeroRun = runV2Scenario({ steerX: 0, steerY: 0 });
  assert.equal(zeroRun.sawActiveBranch, 'high_ridge');
  assert.equal(zeroRun.sawReconverge, true);

  // PhysicsEngine obstacle separation clamps to dynamic v2 halfWidth + stepEnemyMotion in (s,u,v)
  resetBuiltinLevels();
  const v2 = validateLevelDefinition(makeSyntheticV2Level()).value;
  registerLevel(v2, validateLevelDefinition);
  const g = createHeadlessGame({ seed: 777 });
  g.sim.startMission({ startLevel: 4, jumpToBoss: false });
  g.state.v2Rail.frame.halfWidth = 14;
  g.kin.shipPos.set(13.5, g.state.v2Rail.frame.floorY + 6.5, 0);
  g.kin.shipPrevPos.copy(g.kin.shipPos);
  const obs = {
    kind: 'boulder',
    currPos: new THREE.Vector3(12.8, g.state.v2Rail.frame.floorY + 6.5, 0),
    prevPos: new THREE.Vector3(12.8, g.state.v2Rail.frame.floorY + 6.5, 0),
    mesh: {
      userData: { radius: 4.5, height: 10 },
      scale: new THREE.Vector3(1, 1, 1),
      rotation: new THREE.Euler(),
    },
  };
  g.sim.physicsEngine.resolveObstacleCollision(obs, () => {});
  assert.ok(Math.abs(g.kin.shipPos.x) <= 14 + 1e-6, 'PhysicsEngine separation must clamp to v2 halfWidth');
  assert.equal(g.kin.shipLocal.u, g.kin.shipPos.x);

  const enemy = {
    kind: 'interceptor',
    pattern: 'weave',
    patternOffset: 0,
    age: 1.0,
    baseX: 22,
    baseY: g.state.v2Rail.frame.floorY + 8,
    floorY: g.state.v2Rail.frame.floorY,
    v2Rail: g.state.v2Rail,
    railLocalU: 22,
    railLocalV: 8,
    railLocalZ: -80,
    currPos: new THREE.Vector3(22, g.state.v2Rail.frame.floorY + 8, -80),
  };
  stepEnemyMotion(enemy, FIXED_DT);
  assert.ok(Math.abs(enemy.railLocalU) <= 12.5 + 1e-6, 'v2 enemy must clamp to dynamic halfWidth - 1.5');
  assert.equal(createV2RailRuntime(null), null);
  stepV2RailDirector({ v2Rail: null }, g.kin, FIXED_DT, {
    spawnEnemy: () => {},
    spawnRing: () => {},
    outbox: g.sim.outbox,
    fsm: g.sim.fsm,
  });
  // Cover cartesian enemy/ring fallbacks, offsetSec ring, bezier curve in v2 wave, and empty segments
  const altV2 = makeSyntheticV2Level({
    id: 5,
    key: 's5_alt',
    bezierCurves: [
      {
        id: 'arc1',
        durationSec: 2.0,
        points: [
          { co: [-10, 8, -120], handleLeft: [-10, 8, -130], handleRight: [-5, 10, -100] },
          { co: [10, 8, -20], handleLeft: [5, 10, -40], handleRight: [10, 8, -10] },
        ],
      },
    ],
    segments: [
      {
        id: 'alt_seg',
        kind: 'corridor',
        startS: 0,
        endS: 600,
        waves: [
          {
            offsetSec: 0,
            enemies: [{ kind: 'wasp', x: 4, y: 7, z: -100, pattern: 'bezier', bezierCurveId: 'arc1' }],
            comms: { speaker: 'SLIPPY', msg: 'Bezier wing incoming!' },
          },
        ],
        rings: [{ offsetSec: 0, x: 2, y: 6, z: -120 }],
      },
    ],
  });
  const altReg = registerLevel(validateLevelDefinition(altV2).value, validateLevelDefinition);
  assert.equal(altReg.ok, true);
  const altRail = createV2RailRuntime(altReg.level);
  const spawnedE = [];
  const spawnedR = [];
  stepV2RailDirector(
    { v2Rail: altRail, worldScrollZ: 10, plateauY: 12, score: 0 },
    {
      shipPos: new THREE.Vector3(0, 18, 0),
      shipPrevPos: new THREE.Vector3(0, 18, 0),
      shipLocal: { s: 0, u: 0, v: 6 },
    },
    FIXED_DT,
    {
      spawnEnemy: (...a) => spawnedE.push(a),
      spawnRing: (...a) => spawnedR.push(a),
      outbox: g.sim.outbox,
      fsm: g.sim.fsm,
    }
  );
  assert.equal(spawnedE.length, 1);
  assert.ok(spawnedE[0][6], 'Compiled bezier curve passed to v2 enemy');
  assert.equal(spawnedR.length, 1);
  // Empty-segments edge guard
  const emptyRail = createV2RailRuntime({ ...altReg.level, segments: [] });
  stepV2RailDirector(
    { v2Rail: emptyRail, worldScrollZ: 0, plateauY: 12, score: 0 },
    {
      shipPos: new THREE.Vector3(0, 18, 0),
      shipPrevPos: new THREE.Vector3(0, 18, 0),
      shipLocal: { s: 0, u: 0, v: 6 },
    },
    FIXED_DT,
    { spawnEnemy: () => {}, spawnRing: () => {}, outbox: g.sim.outbox, fsm: g.sim.fsm }
  );
  // Regression (Pass 2 Finding #1): enterSector(4) after prior scroll > anchorS resets worldScrollZ = 0 cleanly
  g.state.worldScrollZ = g.state.prevWorldScrollZ = 3500;
  g.sim.enterSector(4);
  assert.equal(g.state.worldScrollZ, 0);
  assert.equal(g.state.v2Rail.frame.s, 0);
  g.sim.savePrevState();
  g.sim.stepPhysics(FIXED_DT);
  g.sim.outbox.clear();
  assert.equal(
    g.state.v2Rail.bossApproachTriggered,
    false,
    'enterSector(4) must not trigger PHASE1_COMPLETE on tick 1'
  );
  resetBuiltinLevels();
});

test('5. IBR2 v2 record / encode (8 B/tick) / decode / rewind / replay achieves 0 ULP bit-exact parity', async () => {
  resetBuiltinLevels();
  const validated = validateLevelDefinition(makeSyntheticV2Level());
  assert.equal(validated.ok, true);
  const reg = registerLevel(validated.value, validateLevelDefinition);
  assert.equal(reg.ok, true);

  function makeHarness(seed) {
    const g = createHeadlessGame({ seed });
    let onTickInput = () => {};
    let onAfterTick = () => {};
    const fakeLoop = {
      setTickInputHandler: (fn) => (onTickInput = fn || (() => {})),
      setAfterPhysicsTick: (fn) => (onAfterTick = fn || (() => {})),
      flushResumeClock() {},
    };
    const rec = createReplayRecorder({
      state: g.state,
      keys: g.keys,
      sim: g.sim,
      rawStartMission: (opts) => g.sim.startMission(opts),
      getLoopRef: () => fakeLoop,
      flushOutbox: () => g.sim.outbox.clear(),
      clearOutbox: () => g.sim.outbox.clear(),
    });
    const stepOne = () => {
      onTickInput();
      g.sim.savePrevState();
      g.sim.stepPhysics(FIXED_DT);
      onAfterTick();
      g.sim.outbox.clear();
    };
    return { g, rec, stepOne };
  }

  const h1 = makeHarness(90210);
  h1.rec.beginHumanRun({ startLevel: 4, seed: 90210, debrisBudgetMode: 'desktop', fixedVisualStep: true });
  h1.g.sim.startMission({ startLevel: 4, jumpToBoss: false });

  const totalTicks = 560;
  for (let t = 0; t < totalTicks; t++) {
    h1.g.state.touchX = t < 350 ? -0.65 : 0.25;
    h1.g.state.touchY = t < 350 ? 0.5 : -0.1;
    h1.stepOne();
  }

  const exported = h1.rec.exportRecording();
  assert.equal(exported.totalTicks, totalTicks);
  assert.equal(exported.meta.simVersion, SIM_COMPAT_VERSION);
  assert.equal(exported.meta.levelSchemaVersion, 2);
  assert.equal(exported.meta.levelId, 4);
  assert.equal(exported.meta.levelHash, reg.level.levelHash);

  // Encode binary IBR2 (verify exact 8 B/tick payload size preserved!)
  const bin = encodeReplayBinary(exported);
  const metaLen = new DataView(bin.buffer, bin.byteOffset, bin.byteLength).getUint32(20, true);
  assert.equal(bin.byteLength, IBR2_HEADER_BYTES + metaLen + totalTicks * IBR2_BYTES_PER_TICK);
  const decoded = decodeReplayBinary(bin);
  assert.equal(decoded.meta.levelSchemaVersion, 2);
  assert.equal(decoded.meta.levelHash, reg.level.levelHash);

  const liveSnap = {
    s: h1.g.state.worldScrollZ,
    x: h1.g.kin.shipPos.x,
    y: h1.g.kin.shipPos.y,
    plateauY: h1.g.state.plateauY,
    score: h1.g.state.score,
    segId: h1.g.state.v2Rail.activeSegmentId,
    branch: h1.g.state.v2Rail.activeBranchId,
    choices: JSON.stringify(h1.g.state.v2Rail.branchChoices),
    camX: h1.g.kin.camPos.x,
    camY: h1.g.kin.camPos.y,
    camZ: h1.g.kin.camPos.z,
  };
  assert.equal(liveSnap.branch, 'high_ridge');

  // Replay from binary on fresh headless game + test rewind (seekToTick) & re-advance
  const h2 = makeHarness(1);
  h2.rec.startReplay(bin);
  for (let t = 0; t < totalTicks; t++) h2.stepOne();
  assert.equal(h2.g.state.worldScrollZ, liveSnap.s);
  assert.equal(h2.g.kin.shipPos.x, liveSnap.x);
  assert.equal(h2.g.kin.shipPos.y, liveSnap.y);
  assert.equal(h2.g.state.plateauY, liveSnap.plateauY);
  assert.equal(h2.g.state.score, liveSnap.score);
  assert.equal(h2.g.state.v2Rail.activeSegmentId, liveSnap.segId);
  assert.equal(h2.g.state.v2Rail.activeBranchId, liveSnap.branch);
  assert.equal(JSON.stringify(h2.g.state.v2Rail.branchChoices), liveSnap.choices);
  assert.equal(h2.g.kin.camPos.x, liveSnap.camX);
  assert.equal(h2.g.kin.camPos.y, liveSnap.camY);
  assert.equal(h2.g.kin.camPos.z, liveSnap.camZ);

  // Rewind to tick 120 and replay back to totalTicks: bit-exact 0 ULP parity!
  const seekRes = await h2.rec.seekToTick(120);
  assert.equal(seekRes.ok, true);
  for (let t = 120; t < totalTicks; t++) h2.stepOne();
  assert.equal(h2.g.state.worldScrollZ, liveSnap.s);
  assert.equal(h2.g.kin.shipPos.x, liveSnap.x);
  assert.equal(h2.g.kin.shipPos.y, liveSnap.y);
  assert.equal(h2.g.state.score, liveSnap.score);
  assert.equal(JSON.stringify(h2.g.state.v2Rail.branchChoices), liveSnap.choices);
  assert.equal(buildLocalSummary(decoded).sector_id, 4);

  // Regression (Pass 3 Finding #1): startRecording must populate/clear v2 metadata accurately across v1 <-> v2 switches
  h1.rec.startRecording({ startLevel: 4, seed: 42 });
  h1.stepOne();
  const recV2 = h1.rec.exportRecording();
  assert.equal(recV2.meta.levelSchemaVersion, 2);
  assert.equal(recV2.meta.levelId, 4);
  assert.equal(recV2.meta.levelHash, reg.level.levelHash);

  h1.rec.startRecording({ startLevel: 1, seed: 42 });
  h1.stepOne();
  const recV1AfterV2 = h1.rec.exportRecording();
  assert.equal(recV1AfterV2.meta.levelSchemaVersion, undefined, 'v1 recording after v2 must not leak v2 metadata');
  assert.notEqual(
    recV1AfterV2.meta.levelHash,
    reg.level.levelHash,
    'v1 recording after v2 must not leak v2 levelHash'
  );
  assert.match(
    recV1AfterV2.meta.levelHash || '',
    /^[a-f0-9]{8}$/,
    'v1 recording stamps canonical builtin levelHash'
  );

  h1.rec.startRecording({ driveFromReplayData: decoded, seed: decoded.seed });
  h1.stepOne();
  const recDriven = h1.rec.exportRecording();
  assert.equal(recDriven.meta.levelSchemaVersion, 2);
  assert.equal(recDriven.meta.levelId, 4);

  // Strict v2 replay validation: hash mismatch, missing hash & unregistered levelId MUST throw
  const badHashExport = { ...exported, meta: { ...exported.meta, levelHash: 'deadbeef' } };
  assert.throws(() => h2.rec.startReplay(encodeReplayBinary(badHashExport)), /levelHash mismatch/);
  const emptyHashExport = { ...exported, meta: { ...exported.meta, levelHash: '' } };
  assert.throws(() => h2.rec.startReplay(encodeReplayBinary(emptyHashExport)), /levelHash mismatch/);
  resetBuiltinLevels();
  assert.throws(() => h2.rec.startReplay(bin), /Unregistered schemaVersion 2 level/);
});

function detectFrozenScenerySlot(demoScenery, prevZByIdx) {
  let frozen = false;
  for (let idx = 0; idx < demoScenery.length; idx++) {
    const slot = demoScenery[idx];
    if (slot.v2Culled || slot.approachCleared) {
      prevZByIdx.delete(idx);
      continue;
    }
    const pz = prevZByIdx.get(idx);
    if (pz !== undefined && Math.abs(slot.currPos.z - pz) < 1e-6) frozen = true;
    prevZByIdx.set(idx, slot.currPos.z);
  }
  return frozen;
}

function applyDemoPilotTick(g, routeSide, tick) {
  g.state.terrainInvulnTimer = 0;
  const s = g.state.worldScrollZ;
  const gateU = routeSide === 'left' ? -10.5 : 10.5;
  const targetU = s < 690 ? gateU : Math.sin(tick * 0.045) * 3.0;
  const floor = g.state.v2Rail?.frame ? g.state.v2Rail.frame.floorY : 0;
  const baseV = routeSide === 'left' ? 7.2 : 5.4;
  const targetV = baseV + Math.cos(tick * 0.035) * 0.9;
  Object.assign(g.state.tickInput, {
    active: true,
    sx: Math.max(-1, Math.min(1, (targetU - g.kin.shipPos.x) * 0.14)),
    sy: Math.max(-1, Math.min(1, (floor + targetV - g.kin.shipPos.y) * 0.18)),
    bank: 0,
    boost: 0,
    brake: 0,
  });
  g.sim.savePrevState();
  g.sim.stepPhysics(FIXED_DT);
  const hitTerrain = g.state.terrainInvulnTimer > 0;
  g.sim.outbox.clear();
  return hitTerrain;
}

function flyDemoRoute(g, demoScenery, routeSide) {
  g.sim.startMission({ startLevel: V2_RAIL_DEMO_LEVEL_ID, jumpToBoss: false });
  g.state.phaseInvulnTimer = g.state.terrainInvulnTimer = g.state.invulnTimer = 0;
  g.state.fireHeld = true;
  let terrainHits = 0;
  let peakShipY = 0;
  let peakSpeed = 0;
  let lockedBranch = null;
  let ghostFrozenDetected = false;
  const prevZByIdx = new Map();

  for (let tick = 0; tick < 2200; tick++) {
    if (applyDemoPilotTick(g, routeSide, tick)) terrainHits++;
    peakShipY = Math.max(peakShipY, g.kin.shipPos.y);
    peakSpeed = Math.max(peakSpeed, g.state.worldSpeed);
    lockedBranch = g.state.v2Rail?.activeBranchId || lockedBranch;
    assert.equal(g.state.plateauY, 0, 'Water basin plateauY must remain 0 throughout canyon v2 flight');

    updateSceneryVisuals(demoScenery, 0.5, g.state.simTime, g.camera, g.state, g.arenas, FIXED_DT, false, {
      scrollZ: g.state.worldScrollZ,
      biomeMix: 1,
      jungleMix: 0,
      swellTime: g.state.simTime,
      swellHeight: 1,
    });
    if (g.state.fsm.current === GAME_STATE.CORRIDOR_PLAY && detectFrozenScenerySlot(demoScenery, prevZByIdx)) {
      ghostFrozenDetected = true;
    }
    if (g.state.fsm.current === GAME_STATE.BOSS_APPROACH) break;
  }
  return {
    terrainHits,
    peakShipY,
    peakSpeed,
    lockedBranch,
    ghostFrozenDetected,
    endFsm: g.state.fsm.current,
  };
}

function collectDrawnArenaIndices(demoScenery, cur, phase, scrolling) {
  const drawn = [];
  const checkFlank = cur === GAME_STATE.BOSS_REVEAL || cur === GAME_STATE.BOSS_COMBAT;
  for (let idx = 0; idx < demoScenery.length; idx++) {
    const sl = demoScenery[idx];
    if (sl.approachCleared || sl.v2Culled) continue;
    const z = sl.currPos.z;
    const inBand = phase === 1 || scrolling ? z > -314 && z < 30 : Boolean(sl.mesh.visible);
    if (!inBand) continue;
    drawn.push(idx);
    if (checkFlank && z < -60) {
      assert.ok(
        Math.abs(sl.currPos.x) >= 42,
        `Framing prop ${sl.kind}@s=${sl.railS} intruded behind Boss at x=${sl.currPos.x.toFixed(1)}, z=${z.toFixed(1)}`
      );
    }
  }
  return drawn.join(',');
}

function assertBossArrivalContinuity(g, demoScenery) {
  let revealDrawnSet = null;
  let combatDrawnSet = null;
  for (let k = 0; k < 420; k++) {
    g.state.phaseInvulnTimer = 1.0;
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    g.sim.outbox.clear();
    const cur = g.state.fsm.current;
    const sig = collectDrawnArenaIndices(
      demoScenery,
      cur,
      g.state.fsm.activePhase,
      Boolean(g.state.bossApproachActive)
    );
    if (cur === GAME_STATE.BOSS_REVEAL) revealDrawnSet = sig;
    if (cur === GAME_STATE.BOSS_COMBAT) {
      combatDrawnSet = sig;
      break;
    }
  }
  assert.ok(revealDrawnSet && combatDrawnSet, 'Must reach BOSS_REVEAL and BOSS_COMBAT');
  assert.equal(
    combatDrawnSet,
    revealDrawnSet,
    'Zero scenery pop-in/pop-out allowed on transition from BOSS_REVEAL to BOSS_COMBAT'
  );
}

test('6. Visual & physical non-regression: 0 ghost boulders, 0 double-roll water tilt, curve yaw, waterFloorY=0 & 0 terrain collision on v2DemoLevel', async () => {
  resetBuiltinLevels();
  const demoVal = validateLevelDefinition(buildV2RailDemoLevel());
  assert.equal(demoVal.ok, true, `v2DemoLevel must validate cleanly: ${demoVal.errors.join(',')}`);
  const reg = registerLevel(demoVal.value, validateLevelDefinition);
  assert.equal(reg.ok, true);
  const compiled = reg.level.compiledCorridorSpline;

  // 6a. Zero double-roll water tilt & tangent yaw along banked right turn (s = 320, rollDeg ~ -10 deg)
  const fBanked = evaluateCorridorSpline(compiled, 320, createCorridorFrameOut(), null);
  assert.ok(Math.abs(fBanked.rollRad) > 0.1, 'Expected banked curve at s=320');
  const pLeft = { x: 0, y: 0, z: 0 };
  const pRight = { x: 0, y: 0, z: 0 };
  const pose = { yaw: 0 };
  projectRailLocalToCameraFrame(compiled, fBanked, 420, -46, 0, null, pLeft, createCorridorFrameOut(), true, pose);
  projectRailLocalToCameraFrame(compiled, fBanked, 420, 46, 0, null, pRight, createCorridorFrameOut(), true, null);
  assert.equal(pLeft.y, 0, 'Water-grounded left cliff must sit flush on Y=0 water (zero double-roll tilt)');
  assert.equal(pRight.y, 0, 'Water-grounded right cliff must sit flush on Y=0 water (zero double-roll tilt)');
  assert.notEqual(pose.yaw, 0, 'Ahead prop on curved spline must receive non-zero curve yaw');
  projectRailLocalToCameraFrame(compiled, fBanked, 320, 0, 0, null, pLeft, createCorridorFrameOut(), true, pose);
  assert.ok(Math.abs(pose.yaw) < 1e-12, 'Prop at player s must have yaw === 0');

  // 6b. Canyon bridges preserve userData.levelProp & SceneryLod hides v2Culled slots (0 ghost boulder)
  const extraSceneryLists = {};
  const g = createHeadlessGame({ seed: 2026, extraSceneryLists });
  const demoScenery = spawnCanyonScenery(g.dynamicGroup, g.mats, reg.level);
  extraSceneryLists[V2_RAIL_DEMO_LEVEL_ID] = demoScenery;

  const bridges = demoScenery.filter((s) => s.kind === 'bridge');
  assert.equal(bridges.length, 3);
  for (const br of bridges) {
    assert.ok(br.mesh.userData.levelProp, 'Every v2 canyon bridge must carry userData.levelProp');
  }

  const leftRes = flyDemoRoute(g, demoScenery, 'left');
  assert.equal(leftRes.lockedBranch, 'high_ridge');
  assert.equal(leftRes.terrainHits, 0, 'high_ridge flight must incur 0 terrain collisions');
  assert.equal(leftRes.ghostFrozenDetected, false, '0 frozen/sliding ghost scenery props on high_ridge');
  assert.ok(leftRes.peakShipY > 18.5, `high_ridge must elevate ship high above river, got ${leftRes.peakShipY}`);
  assert.equal(leftRes.endFsm, GAME_STATE.BOSS_APPROACH);

  // Verify AltitudeFrame decouples waterFloorY (0) from renderFloorY (> 10 m) mid-high_ridge
  g.sim.startMission({ startLevel: V2_RAIL_DEMO_LEVEL_ID, jumpToBoss: false });
  g.state.worldScrollZ = g.state.prevWorldScrollZ = 675;
  g.kin.shipPos.x = -10;
  for (let k = 0; k < 180; k++) {
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    g.sim.outbox.clear();
  }
  const alt = syncAltitudeFrame(createAltitudeFrame(), g.state, demoScenery, 0.5);
  assert.ok(alt.renderFloorY > 10, `Expected elevated renderFloorY > 10 on high_ridge, got ${alt.renderFloorY}`);
  assert.equal(alt.waterFloorY, 0, 'waterFloorY must stay locked at 0 on canyon river');
  assert.notEqual(alt.headingYaw, 0, 'Curved S-bend must expose non-zero headingYaw for 360 sky/horizon sync');
  assert.equal(resolveWaterFloorY(alt), 0);
  const refl = computePlanarReflectionTransition(alt);
  assert.equal(refl.planeY, 0, 'Planar water reflection mirror must stay on Y=0 oceanMesh');
  assert.equal(refl.fadeWeight, 1);

  // 6e. ST4D F4 v2Rail 3D trajectory, split-gate & corridor tunnel debug visualizer
  const orbitMock = { maxDistance: 95 };
  const st4d = createSt4dDebugOverlay({
    scene: g.scene,
    state: g.state,
    kin: g.kin,
    arwing: g.arwing,
    boss: g.boss,
    canyonBoss: g.canyonBoss,
    boaBoss: g.boaBoss,
    physicsEngine: g.sim.physicsEngine,
    arenas: g.arenas,
    sceneryList: g.sceneryList,
    canyonSceneryList: g.canyonSceneryList,
    jungleSceneryList: g.jungleSceneryList,
    extraSceneryLists,
    orbitControls: orbitMock,
    stepEnemyMotion,
  });
  st4d.setEnabled(true);
  assert.equal(orbitMock.maxDistance, 380, 'Enabling F4 ST4D widens Photo Orbit maxDistance to 380 m');
  st4d.update(520);
  assert.ok(
    st4d.tubeMesh.geometry.drawRange.count > 100,
    'ST4D F4 must emit 3D trajectory tubes for v2 segments & fork'
  );
  const tubesCaptured = [];
  const lineVerts = { arr: new Float32Array(12000 * 3), count: 0, max: 12000 };
  const lineCols = { arr: new Float32Array(12000 * 3) };
  const pillEl = { textContent: '', style: { display: 'none' } };
  const prevDoc = globalThis.document;
  globalThis.document = /** @type {any} */ ({
    getElementById: (id) => (id === 'st4d-debug-pill' ? pillEl : null),
  });
  try {
    // Null/empty guard + buffer-cap guard + NaN scroll fallback + TRUNK/FORK/BRANCH/ANCHOR sweeps
    renderV2RailDebugOverlay({
      state: {},
      kin: null,
      renderScrollZ: 0,
      verts: lineVerts,
      cols: lineCols,
      emitTube: () => {},
    });
    assert.equal(lineVerts.count, 0);

    // Early TRUNK (s=80 -> TRUNK pill, branch_split partially ahead, Act 3 outside window)
    const savedBranchId = g.state.v2Rail.activeBranchId;
    const savedTele = g.state.v2Rail.telegraphActive;
    g.state.v2Rail.activeBranchId = null;
    g.state.v2Rail.telegraphActive = false;
    renderV2RailDebugOverlay({
      state: g.state,
      kin: null,
      renderScrollZ: 80,
      verts: { arr: new Float32Array(24), count: 0, max: 6 },
      cols: { arr: new Float32Array(24) },
      emitTube: () => {},
    });
    assert.ok(pillEl.textContent.includes('(TRUNK)'), `Expected TRUNK pill, got: ${pillEl.textContent}`);

    // Telegraph window (s=520 -> FORK IN pill)
    g.state.v2Rail.telegraphActive = true;
    g.state.v2Rail.telegraphDistS = 160;
    renderV2RailDebugOverlay({
      state: g.state,
      kin: g.kin,
      renderScrollZ: 520,
      verts: lineVerts,
      cols: lineCols,
      emitTube: (pts, hex) => tubesCaptured.push({ len: pts.length, hex }),
    });
    assert.ok(tubesCaptured.length >= 4, 'Must emit centerline tubes for Act1, high_ridge, low_gorge & Act3');
    assert.ok(lineVerts.count > 200, 'Must emit corridor cross-section frames, split gate & roll bars');
    assert.ok(pillEl.textContent.includes('FORK IN'), `Expected FORK IN pill, got: ${pillEl.textContent}`);

    // Active branch locked (s=900 -> BRANCH: high_ridge + inactive sibling branch alpha + NaN scroll fallback)
    g.state.v2Rail.activeBranchId = 'high_ridge';
    g.state.v2Rail.frame.s = 900;
    const savedAnchor = g.state.v2Rail.anchorS;
    g.state.v2Rail.anchorS = Number.NaN;
    renderV2RailDebugOverlay({
      state: g.state,
      kin: g.kin,
      renderScrollZ: Number.NaN,
      verts: { arr: new Float32Array(12000 * 3), count: 0, max: 12000 },
      cols: { arr: new Float32Array(12000 * 3) },
      emitTube: () => {},
    });
    assert.ok(pillEl.textContent.includes('BRANCH: high_ridge'));
    g.state.v2Rail.anchorS = savedAnchor;

    // Late Act 3 near anchorS (s=1850 -> draws crimson BOSS_GATE portal, branch_split behind winMin)
    g.state.v2Rail.activeBranchId = null;
    g.state.v2Rail.telegraphActive = false;
    renderV2RailDebugOverlay({
      state: g.state,
      kin: g.kin,
      renderScrollZ: 1850,
      verts: { arr: new Float32Array(12000 * 3), count: 0, max: 12000 },
      cols: { arr: new Float32Array(12000 * 3) },
      emitTube: () => {},
    });
    g.state.v2Rail.activeBranchId = savedBranchId;
    g.state.v2Rail.telegraphActive = savedTele;
  } finally {
    globalThis.document = prevDoc;
  }
  st4d.setEnabled(false);
  assert.equal(orbitMock.maxDistance, 95, 'Disabling F4 ST4D restores Photo Orbit maxDistance to 95 m');

  const rightRes = flyDemoRoute(g, demoScenery, 'right');
  assert.equal(rightRes.lockedBranch, 'low_gorge');
  assert.equal(rightRes.terrainHits, 0, 'low_gorge slalom must incur 0 terrain collisions');
  assert.equal(rightRes.ghostFrozenDetected, false, '0 frozen/sliding ghost scenery props on low_gorge');
  assert.ok(rightRes.peakSpeed > 84, `low_gorge 1.22x speed boost must exceed 84 u/s, got ${rightRes.peakSpeed}`);
  assert.equal(rightRes.endFsm, GAME_STATE.BOSS_APPROACH);
  assertBossArrivalContinuity(g, demoScenery);

  // 6b-bis. ST4D F4 at Boss arrival/combat on Sector 4 MUST draw Canyon Goliath OBBs ONLY
  // (ZERO phantom Sector 1 Aircraft Carrier flight-deck/island/barbette OBBs floating in empty space!)
  assert.equal(g.state.level, V2_RAIL_DEMO_LEVEL_ID);
  assert.equal(g.state.fsm.current, GAME_STATE.BOSS_COMBAT);
  assert.equal(g.canyonBoss.root.visible, true, 'Canyon Goliath must be visible in Sector 4 BOSS_COMBAT');
  assert.equal(g.boss.root.visible, false, 'Sector 1 Carrier must remain invisible on Sector 4');
  // Park invisible Sector 1 Carrier far off-center so any accidental fallback to `g.boss` is unmistakable,
  // and even at identical Z verify no wide flight-deck box (> 36m X span) from S1 Carrier is emitted.
  g.boss.root.position.set(140, 0, -105);
  g.boss.root.updateMatrixWorld(true);
  g.canyonBoss.root.updateMatrixWorld(true);
  st4d.setEnabled(true);
  st4d.update(g.state.worldScrollZ);
  const obsInst = /** @type {any} */ (st4d.root.children[0]);
  assert.ok(obsInst.count >= 6, `Expected >= 6 Canyon Goliath OBBs in BOSS_COMBAT, got ${obsInst.count}`);
  const gx = g.canyonBoss.root.position.x;
  const gz = g.canyonBoss.root.position.z;
  for (let i = 0; i < obsInst.count; i++) {
    const o = i * 16;
    const ma = obsInst.instanceMatrix.array;
    const bx = ma[o + 12];
    const bz = ma[o + 14];
    const spanX = Math.hypot(ma[o], ma[o + 1], ma[o + 2]);
    assert.ok(
      Math.hypot(bx - gx, bz - gz) < 28 && spanX < 20,
      `Phantom OBB #${i} at (${bx.toFixed(1)}, ${bz.toFixed(1)}) spanX=${spanX.toFixed(1)} outside Canyon Goliath`
    );
  }
  st4d.setEnabled(false);

  // 6c. ?demo=v2-rail3d bootstrap launches playable Sector 4 directly
  resetBuiltinLevels();
  let startedOpts = null;
  let loopStarted = false;
  await launchInitialMode({
    urlParams: new URLSearchParams(`demo=${V2_RAIL_DEMO_PARAM}&noattract=1`),
    splash: { dismissImmediate() {} },
    gfx: {},
    world: {},
    settings: { preset: 'HIGH' },
    audio: {},
    replayCloud: null,
    exposeDebugApi: async () => ({}),
    sim: {
      startMission(opts) {
        startedOpts = opts;
      },
    },
    refs: {
      ensureReplayRecorder: async () => null,
      loop: {
        start() {
          loopStarted = true;
        },
      },
    },
  });
  assert.deepEqual(startedOpts, { startLevel: V2_RAIL_DEMO_LEVEL_ID, jumpToBoss: false });
  assert.equal(loopStarted, true);
  resetBuiltinLevels();
});

test('7. External review regressions (N1..N3, S1..S3): spline span bounds, multi-fork duplicate branchIds, quotas, cross-branch seek & hash pin', async () => {
  resetBuiltinLevels();

  // N1 + S2(a): validateLevelDefinition rejects anchorS / endS / reconvergeS > spline.totalLength,
  // and fast-path registerLevel + createV2RailRuntime clamp anchorS <= totalLength (0 soft-lock!)
  const overSpan = makeSyntheticV2Level();
  overSpan.segments[2].endS = 9999;
  overSpan.bossArena = { anchorS: 9999 };
  const rOver = validateLevelDefinition(overSpan);
  assert.equal(rOver.ok, false);
  assert.ok(rOver.errors.includes('segments[2].endS:exceedsSpline'));
  assert.ok(rOver.errors.includes('bossArena.anchorS:exceedsSpline'));

  const fastOver = registerLevel(overSpan);
  assert.equal(fastOver.ok, true);
  assert.equal(fastOver.level.bossArena.anchorS, fastOver.level.compiledCorridorSpline.totalLength);
  const clampedRail = createV2RailRuntime({
    ...fastOver.level,
    bossArena: { anchorS: 99999 },
  });
  assert.equal(clampedRail.anchorS, fastOver.level.compiledCorridorSpline.totalLength);

  // N3: branchId length <= 64 & branches key-count quota <= 6 enforced in BOTH schema and quickValidate
  const hugeBranches = makeSyntheticV2Level();
  const forkSeg = hugeBranches.segments[1];
  for (let k = 0; k < 10; k++) forkSeg.branches[`dead_${k}`] = { waves: [], rings: [] };
  assert.equal(validateLevelDefinition(hugeBranches).ok, false);
  assert.equal(registerLevel(hugeBranches).ok, false);

  const longIdLvl = makeSyntheticV2Level();
  const longId = 'b'.repeat(65);
  longIdLvl.segments[1].gates[0].branchId = longId;
  longIdLvl.segments[1].branches[longId] = { waves: [], rings: [] };
  assert.equal(validateLevelDefinition(longIdLvl).ok, false);
  assert.equal(registerLevel(longIdLvl).ok, false);

  // Valid <= 6 unreferenced branch key is stripped by normalizeBranchSplitSegment
  const extraUnused = makeSyntheticV2Level();
  extraUnused.segments[1].branches.unused_spare = { waves: [], rings: [] };
  const normUnused = validateLevelDefinition(extraUnused);
  assert.equal(normUnused.ok, true);
  assert.equal(Object.hasOwn(normUnused.value.segments[1].branches, 'unused_spare'), false);

  // N2 + S2(b): Multi-fork level reusing identical branchIds ('high_ridge' / 'low_gorge') binds prop to enclosing fork span
  const twoFork = makeSyntheticV2Level();
  twoFork.segments = [
    { id: 'seg_intro', kind: 'corridor', startS: 0, endS: 360, waves: [], rings: [] },
    {
      ...makeSyntheticV2Level().segments[1],
      id: 'fork_A',
      startS: 360,
      reconvergeS: 760,
      telegraphLeadS: 320,
      branches: {
        high_ridge: { splineDelta: [{ s: 560, du: -10, dv: 10 }], waves: [], rings: [] },
        low_gorge: { splineDelta: [{ s: 560, du: 10, dv: -2 }], waves: [], rings: [] },
      },
    },
    { id: 'seg_mid', kind: 'corridor', startS: 760, endS: 1120, waves: [], rings: [] },
    {
      ...makeSyntheticV2Level().segments[1],
      id: 'fork_B',
      startS: 1120,
      reconvergeS: 1560,
      telegraphLeadS: 320,
      branches: {
        high_ridge: { splineDelta: [{ s: 1340, du: -14, dv: 16 }], waves: [], rings: [] },
        low_gorge: { splineDelta: [{ s: 1340, du: 14, dv: -3 }], waves: [], rings: [] },
      },
    },
  ];
  twoFork.bossArena = { anchorS: 1620 };
  twoFork.scenery.props = [
    { kind: 'boulder', s: 560, u: 0, v: 0, scale: 1.2, branchId: 'high_ridge', exclusiveBranch: true },
    { kind: 'boulder', s: 1340, u: 0, v: 0, scale: 1.2, branchId: 'high_ridge', exclusiveBranch: true },
  ];
  const twoForkVal = validateLevelDefinition(twoFork);
  assert.equal(twoForkVal.ok, true);
  const twoForkReg = registerLevel(twoForkVal.value, validateLevelDefinition);
  assert.equal(twoForkReg.ok, true);
  const multiProps = twoForkReg.level.scenery.props.map((p) => {
    const mesh = new THREE.Object3D();
    mesh.userData.levelProp = p;
    return {
      kind: p.kind,
      baseX: 0,
      currPos: new THREE.Vector3(0, 0, -p.s),
      prevPos: new THREE.Vector3(0, 0, -p.s),
      mesh,
      inScreen: true,
      radius: 4,
      halfH: 4,
    };
  });
  const gMulti = createHeadlessGame({ seed: 777, extraSceneryLists: { 4: multiProps } });
  gMulti.sim.startMission({ startLevel: 4, jumpToBoss: false });
  gMulti.sim.savePrevState();
  gMulti.sim.stepPhysics(FIXED_DT);
  assert.equal(multiProps[0].branchSegId, 'fork_A');
  assert.equal(multiProps[0].branchDelta?.startS, 360);
  assert.equal(multiProps[1].branchSegId, 'fork_B');
  assert.equal(multiProps[1].branchDelta?.startS, 1120);

  // S2(c)+(d): Seek backward BEFORE split + re-select OPPOSITE branch + offsetSec (segTimer) wave parity
  resetBuiltinLevels();
  const seekLvl = makeSyntheticV2Level();
  seekLvl.segments[0].waves.push({
    offsetSec: 1.0,
    enemies: [{ kind: 'wasp', u: 0, v: 8, ds: 110, pattern: 'weave' }],
  });
  const seekReg = registerLevel(validateLevelDefinition(seekLvl).value, validateLevelDefinition);
  assert.equal(seekReg.ok, true);

  const gSeek = createHeadlessGame({ seed: 5150 });
  let tickIn = () => {};
  let afterTick = () => {};
  const recSeek = createReplayRecorder({
    state: gSeek.state,
    keys: gSeek.keys,
    sim: gSeek.sim,
    rawStartMission: (opts) => gSeek.sim.startMission(opts),
    getLoopRef: () => ({
      setTickInputHandler: (fn) => (tickIn = fn || (() => {})),
      setAfterPhysicsTick: (fn) => (afterTick = fn || (() => {})),
      flushResumeClock() {},
    }),
    flushOutbox: () => gSeek.sim.outbox.clear(),
    clearOutbox: () => gSeek.sim.outbox.clear(),
  });
  const stepSeek = () => {
    tickIn();
    gSeek.sim.savePrevState();
    gSeek.sim.stepPhysics(FIXED_DT);
    afterTick();
    gSeek.sim.outbox.clear();
  };
  recSeek.beginHumanRun({ startLevel: 4, seed: 5150, debrisBudgetMode: 'desktop', fixedVisualStep: true });
  gSeek.sim.startMission({ startLevel: 4, jumpToBoss: false });
  for (let t = 0; t < 440; t++) {
    // First 90 ticks neutral, then steer left into high_ridge
    gSeek.state.touchX = t < 90 ? 0 : -0.7;
    stepSeek();
  }
  assert.equal(gSeek.state.v2Rail.branchChoices[0]?.branchId, 'high_ridge');
  const binLeft = encodeReplayBinary(recSeek.exportRecording());

  recSeek.startReplay(binLeft);
  for (let t = 0; t < 440; t++) stepSeek();
  assert.equal(gSeek.state.v2Rail.activeBranchId, 'high_ridge');
  // Rewind to tick 40 ( inside seg 0 BEFORE offsetSec=1.0s @ tick 60 AND BEFORE split @ s=520 )
  const rw = await recSeek.seekToTick(40);
  assert.equal(rw.ok, true);
  assert.equal(gSeek.state.v2Rail.activeSegmentId, 'act1_approach');
  assert.equal(gSeek.state.v2Rail.activeBranchId, null);
  assert.equal(gSeek.state.v2Rail.waveFired[1], 0, 'offsetSec=1.0s wave must be unfired at tick 40');
  for (let t = 40; t < 75; t++) stepSeek();
  assert.equal(gSeek.state.v2Rail.waveFired[1], 1, 'offsetSec=1.0s segTimer wave must fire cleanly after rewind');
  // Stop replay and take live human control steering RIGHT into opposite branch ('low_gorge')!
  recSeek.stop();
  for (let t = 75; t < 440; t++) {
    Object.assign(gSeek.state.tickInput, { active: true, sx: 0.85, sy: 0, bank: 0, boost: 0, brake: 0 });
    gSeek.sim.savePrevState();
    gSeek.sim.stepPhysics(FIXED_DT);
    gSeek.sim.outbox.clear();
  }
  assert.equal(gSeek.state.v2Rail.branchChoices[0]?.branchId, 'low_gorge');

  // S2(e): resolveBranchGate with overlapping uRange + vRange vertical filtering & uOnlyMatch fallback
  const vSplitSeg = {
    defaultBranchId: 'fallback_mid',
    gates: [
      { branchId: 'upper_deck', uRange: [-20, 20], vRange: [10, 22] },
      { branchId: 'lower_trench', uRange: [-20, 20], vRange: [0, 10] },
      { branchId: 'far_wing', uRange: [20, 30] },
    ],
  };
  assert.equal(resolveBranchGate(vSplitSeg, 6, 14), 'upper_deck');
  assert.equal(resolveBranchGate(vSplitSeg, 6, 5), 'lower_trench');
  assert.equal(resolveBranchGate(vSplitSeg, 6, 26), 'upper_deck'); // uOnlyMatch within [-20, 20]
  assert.equal(resolveBranchGate(vSplitSeg, 24, 26), 'far_wing'); // gate without vRange
  assert.equal(resolveBranchGate(vSplitSeg, 35, 14), 'fallback_mid'); // outside all uRanges

  // S1: v2RailDebugViz marks TRUNC in pill when line vertex buffer hits cap
  const pill = { textContent: '' };
  const prevDoc = globalThis.document;
  globalThis.document = /** @type {any} */ ({
    getElementById: (id) => (id === 'st4d-debug-pill' ? pill : null),
  });
  try {
    const tinyVerts = { arr: new Float32Array(12), count: 0, max: 4 };
    renderV2RailDebugOverlay({
      state: gSeek.state,
      kin: gSeek.kin,
      renderScrollZ: 600,
      verts: tinyVerts,
      cols: { arr: new Float32Array(12) },
      emitTube: () => {},
    });
    assert.equal(tinyVerts.truncated, true);
    assert.ok(pill.textContent.endsWith(' | TRUNC'));
  } finally {
    globalThis.document = prevDoc;
  }

  // S3: resolveReplayStartLevel throws unconditionally if registered v2 level lacks levelHash
  seekReg.level.levelHash = '';
  assert.throws(() => recSeek.startReplay(binLeft), /levelHash mismatch/);

  resetBuiltinLevels();
});

test('Lot A: v2 level.patch validation, hotRebuildV2RailRuntime, teleportToS & v2->v1 switch', () => {
  resetBuiltinLevels();
  const v2 = makeSyntheticV2Level();

  // levelSchema.js v2 patch validation
  assert.equal(validateLevelPatchPayload({ action: 'teleport', s: 450, levelId: 4 }).value?.z, -450);
  assert.equal(validateLevelPatchPayload({ action: 'teleport', s: -1 }).error, 'invalid_teleport_s');
  assert.equal(validateLevelPatchPayload({ action: 'teleport', s: 25000 }).error, 'invalid_teleport_s');
  assert.equal(
    validateLevelPatchPayload({ action: 'patch', levelId: 4, teleportS: -5 }).error,
    'invalid_teleport_s'
  );
  assert.equal(
    validateLevelPatchPayload({ action: 'patch', levelId: 4, bossArena: { anchorS: -1 } }).error,
    'invalid_boss_arena:anchorS'
  );
  assert.equal(
    validateLevelPatchPayload({ action: 'patch', levelId: 4, bossArena: { clearHalfX: 0 } }).error,
    'invalid_boss_arena:clearHalfX'
  );
  assert.equal(
    validateLevelPatchPayload({
      action: 'patch',
      levelId: 4,
      props: [{ kind: 'butte', s: 100, u: -10, v: 0, branchId: '__proto__' }],
    }).error,
    'invalid_props:scenery.props[0].branchId'
  );
  assert.equal(
    validateLevelPatchPayload({
      action: 'patch',
      levelId: 4,
      props: [{ kind: 'butte', s: 100, u: -10, v: 0, exclusiveBranch: 'yes' }],
    }).error,
    'invalid_props:scenery.props[0].exclusiveBranch'
  );
  assert.equal(
    validateLevelPatchPayload({
      action: 'patch',
      levelId: 4,
      props: [{ kind: 'butte', s: 100, u: -10, v: 0, groundToWater: 1 }],
    }).error,
    'invalid_props:scenery.props[0].groundToWater'
  );
  assert.equal(
    validateLevelPatchPayload({
      action: 'patch',
      levelId: 4,
      corridorSpline: v2.corridorSpline,
      segments: v2.segments,
      bossArena: { anchorS: 99999 },
    }).error,
    'invalid_v2_bounds:bossArena.anchorS:exceedsSpline'
  );
  assert.equal(
    validateLevelPatchPayload({
      action: 'patch',
      levelId: 4,
      corridorSpline: v2.corridorSpline,
      segments: [{ id: 'over', kind: 'corridor', startS: 0, endS: 99999, waves: [], rings: [] }],
    }).error,
    'invalid_v2_bounds:segments[0].endS:exceedsSpline'
  );

  // Negative prop s rejected
  assert.equal(
    validateLevelPatchPayload({
      action: 'patch',
      levelId: 4,
      props: [{ kind: 'butte', s: -5, u: 0, v: 0 }],
    }).error,
    'invalid_props:scenery.props[0].s'
  );

  // Strict validator rejects anchorS exceeding spline length; fast path clamps to totalLength
  const badAnchorLvl = makeSyntheticV2Level({ bossArena: { anchorS: 99999 } });
  assert.equal(registerLevel(badAnchorLvl, validateLevelDefinition).ok, false);
  const clampedFast = registerLevel(badAnchorLvl);
  assert.equal(clampedFast.ok, true);
  assert.equal(clampedFast.level.bossArena.anchorS, clampedFast.level.compiledCorridorSpline.totalLength);

  // hotRebuildV2RailRuntime preserves s, valid activeBranchId, fired waves/comms, railBaseRotY idempotency & v2->v1 reset
  const validated = validateLevelDefinition(v2);
  assert.equal(validated.ok, true);
  const reg = registerLevel(validated.value, validateLevelDefinition);
  assert.equal(reg.ok, true);

  const g = createHeadlessGame({ seed: 2027 });
  const seekS = (s) => {
    const spline = g.state.v2Rail?.spline ?? getLevel(g.state.level)?.compiledCorridorSpline;
    if (g.state.v2Rail || spline) {
      g.state.worldScrollZ = g.state.prevWorldScrollZ = Math.max(0, Math.min(spline.totalLength, s));
      const had = Boolean(g.state.v2Rail);
      hotRebuildV2RailRuntime(g.state, g.kin, getLevel(g.state.level), { resetProgress: true });
      g.sim.syncLiveV2Scene(g.state.level, had);
    } else g.sim.teleportToZ(-s);
  };
  const hotRebuild = (lvlId) => {
    const had = Boolean(g.state.v2Rail);
    const active = hotRebuildV2RailRuntime(g.state, g.kin, getLevel(lvlId));
    g.sim.syncLiveV2Scene(lvlId, had);
    return active;
  };
  g.sim.startMission({ startLevel: 4, jumpToBoss: false });
  seekS(700);
  assert.equal(g.state.worldScrollZ, 700);
  assert.equal(g.state.v2Rail.activeSegmentId, 'act2_fork');
  const prevBranch = g.state.v2Rail.activeBranchId;
  assert.ok(prevBranch === 'high_ridge' || prevBranch === 'low_gorge');

  // Record fired flags & telegraphed segments, then hot-rebuild (live patch) -> must preserve progress
  g.state.v2Rail.waveFired[0] = 1;
  g.state.v2Rail.ringFired[0] = 1;
  g.state.v2Rail.telegraphedSegments.add('act2_fork');
  g.state.v2Rail.segTimer = 3.5;

  // Verify railBaseRotY does not accumulate yaw drift across repeated hotRebuild calls
  const activeScenery = g.sceneryList.length ? g.sceneryList : g.canyonSceneryList;
  const firstProp = activeScenery[0];
  const shieldBefore = g.state.shield;
  const rotAfterFirst = firstProp ? firstProp.mesh.rotation.y : 0;

  // Force wide ship X then patch corridor narrower and hot-rebuild 3 times
  g.kin.shipPos.x = 25;
  const narrowed = makeSyntheticV2Level();
  narrowed.corridorSpline.points.forEach((pt) => {
    pt.halfWidth = 12;
  });
  assert.equal(patchLevel(4, { corridorSpline: narrowed.corridorSpline }, validateLevelDefinition).ok, true);
  for (let k = 0; k < 3; k++) assert.equal(hotRebuild(4), true);
  assert.equal(g.state.worldScrollZ, 700);
  assert.equal(g.state.v2Rail.activeBranchId, prevBranch);
  assert.equal(g.state.v2Rail.waveFired[0], 1, 'hotRebuild must preserve fired waves');
  assert.equal(g.state.v2Rail.ringFired[0], 1, 'hotRebuild must preserve fired rings');
  assert.equal(g.state.v2Rail.telegraphedSegments.has('act2_fork'), true, 'hotRebuild must preserve telegraphed');
  assert.equal(g.state.v2Rail.segTimer, 3.5, 'hotRebuild must preserve segTimer in same segment');
  assert.equal(g.state.shield, shieldBefore, 'hotRebuild/reproject must never deal collision damage');
  if (firstProp) {
    assert.ok(
      Math.abs(firstProp.mesh.rotation.y - rotAfterFirst) < 1e-6,
      'repeated hotRebuild must not accumulate yaw drift'
    );
  }
  assert.ok(Math.abs(g.kin.shipPos.x) <= 12 + 1e-6, 'hotRebuild must clamp shipX to updated halfWidth');
  assert.equal(g.kin.shipLocal.s, 700);

  // Telegraph silent update near fork + resetProgress on seekS
  seekS(300);
  assert.equal(g.state.v2Rail.telegraphActive, true);
  assert.equal(g.state.v2Rail.telegraphSegmentId, 'act2_fork');
  assert.equal(g.state.v2Rail.waveFired[0], 0, 'seekS resets segment progress');

  // v1 -> v2 with non-zero plateauY must subtract plateauY rather than double-counting
  g.state.v2Rail = null;
  g.state.plateauY = 14;
  g.kin.shipPos.y = 20.5; // local v = 6.5 above plateau 14
  assert.equal(hotRebuildV2RailRuntime(g.state, g.kin, getLevel(4)), true);
  assert.ok(Math.abs(g.state.v2Rail.shipV - 6.5) < 1e-6, 'v1->v2 must preserve local v=6.5 above plateau');

  // Switching v2 -> v1 via hotRebuild clears state.v2Rail & resets plateau/camera
  const v1S4 = {
    schemaVersion: 1,
    id: 4,
    key: 's4',
    name: 'S4 V1',
    biome: 'canyon',
    bossArchetype: 'canyon_goliath',
    waves: [{ enemies: [{ kind: 'interceptor', x: 0, y: 8, z: -140, pattern: 'weave' }] }],
    rings: [],
    scenery: { props: [{ kind: 'butte', x: -24, y: 0, z: -80, scale: 1, rotY: 0 }] },
  };
  assert.equal(registerLevel(v1S4, validateLevelDefinition).ok, true);
  assert.equal(hotRebuild(4), false);
  assert.equal(g.state.v2Rail, null);
  assert.equal(g.state.plateauY, 0);
  seekS(120);
  assert.equal(g.state.worldScrollZ, 120);

  resetBuiltinLevels();
});

test('N1/N3/T1: strict branch ID regex, gate u=0 coverage, and teleport levelId bounds (1..99)', () => {
  // N1: reject branch IDs with whitespace, newlines, or non-ASCII characters
  for (const badId of ['a b', 'x\ny', 'fourché']) {
    const lvl = makeSyntheticV2Level();
    lvl.segments[1].gates[0].branchId = badId;
    lvl.segments[1].defaultBranchId = badId;
    lvl.segments[1].branches = {
      [badId]: lvl.segments[1].branches.high_ridge,
      low_gorge: lvl.segments[1].branches.low_gorge,
    };
    const res = validateLevelDefinition(lvl);
    assert.equal(res.ok, false, `Expected branchId ${JSON.stringify(badId)} to be rejected`);
  }

  // N3: reject gates missing u=0 coverage; accept horizontal [-26,0]/[0,26] and vertical [-20,20] splits
  const gapGates = makeSyntheticV2Level();
  gapGates.segments[1].gates = [
    { branchId: 'high_ridge', uRange: [-10, -2], label: 'LEFT' },
    { branchId: 'low_gorge', uRange: [3, 10], label: 'RIGHT' },
  ];
  const rGap = validateLevelDefinition(gapGates);
  assert.equal(rGap.ok, false);
  assert.ok(rGap.errors.includes('segments[1].gates:u0Coverage'));

  const vertGates = makeSyntheticV2Level();
  vertGates.segments[1].gates = [
    { branchId: 'high_ridge', uRange: [-20, 20], vRange: [10, 21], label: 'TOP' },
    { branchId: 'low_gorge', uRange: [-20, 20], vRange: [2, 10], label: 'BOTTOM' },
  ];
  assert.equal(validateLevelDefinition(vertGates).ok, true);

  const horizGates = makeSyntheticV2Level();
  horizGates.segments[1].gates = [
    { branchId: 'high_ridge', uRange: [-26, 0], label: 'LEFT' },
    { branchId: 'low_gorge', uRange: [0, 26], label: 'RIGHT' },
  ];
  assert.equal(validateLevelDefinition(horizGates).ok, true);

  // T1: reject invalid teleport levelId (0, 100, 12345678), keep omitted levelId as null
  for (const badLid of [0, 100, 12345678]) {
    assert.equal(
      validateLevelPatchPayload({ action: 'teleport', z: -50, levelId: badLid }).error,
      'invalid_level_id'
    );
    assert.equal(
      validateLevelPatchPayload({ action: 'teleport', s: 50, levelId: badLid }).error,
      'invalid_level_id'
    );
  }
  const omitted = validateLevelPatchPayload({ action: 'teleport', z: -50 });
  assert.equal(omitted.ok, true);
  assert.equal(omitted.value?.levelId, null);
});

test('v2 binary fork SSOT: 3-gate split rejected, telegraph/reconvergeBlend smoothstep, cameraDirector fork anticipation', () => {
  // 1. Binary 2-gate SSOT rejection in both validateLevelDefinition and registerLevel
  const threeGate = makeSyntheticV2Level();
  threeGate.segments[1].branches.mid_lane = { splineDelta: [], waves: [], rings: [] };
  threeGate.segments[1].gates = [
    { branchId: 'high_ridge', uRange: [-26, -8], label: 'LEFT' },
    { branchId: 'mid_lane', uRange: [-8, 8], label: 'MID' },
    { branchId: 'low_gorge', uRange: [8, 26], label: 'RIGHT' },
  ];
  const rStrict = validateLevelDefinition(threeGate);
  assert.equal(rStrict.ok, false);
  assert.ok(rStrict.errors.includes('segments[1].gates'));
  const rFast = registerLevel(threeGate);
  assert.equal(rFast.ok, false);
  assert.ok(rFast.errors.includes('segments[1].gates'));

  // 2. v2RailRuntime telegraphLeadS, telegraphAimedBranchId, reconvergeBlend pre/post smoothstep ramp
  resetBuiltinLevels();
  const reg = registerLevel(makeSyntheticV2Level(), validateLevelDefinition);
  assert.equal(reg.ok, true);
  const def = getLevel(4);
  const { state, kin } = createGameState();
  const fsm = createGameFsm({ state });
  state.v2Rail = createV2RailRuntime(def);
  state.level = 4;
  state.fsm.activePhase = 1;
  const hooks = { spawnEnemy() {}, spawnRing() {}, outbox: { emit() {} }, fsm };

  // Enter telegraph window aiming left (high_ridge)
  state.worldScrollZ = 360;
  kin.shipPos.set(-12, 10, 0);
  stepV2RailDirector(state, kin, FIXED_DT, hooks);
  assert.equal(state.v2Rail.telegraphActive, true);
  assert.equal(state.v2Rail.telegraphLeadS, 320);
  assert.equal(state.v2Rail.telegraphAimedBranchId, 'high_ridge');
  assert.equal(state.v2Rail.reconvergeBlend, 0);

  // Aim right (low_gorge)
  kin.shipPos.set(12, 10, 0);
  stepV2RailDirector(state, kin, FIXED_DT, hooks);
  assert.equal(state.v2Rail.telegraphAimedBranchId, 'low_gorge');

  // Cross into branch split, then ramp reconvergeBlend pre-reconvergence (1120 - 55 = 1065 => smooth01(0.5) = 0.5)
  state.worldScrollZ = 540;
  stepV2RailDirector(state, kin, FIXED_DT, hooks);
  assert.equal(state.v2Rail.activeBranchId, 'low_gorge');
  state.worldScrollZ = 1065;
  stepV2RailDirector(state, kin, FIXED_DT, hooks);
  assert.ok(Math.abs(state.v2Rail.reconvergeBlend - 0.5) < 1e-9);

  // Pass reconvergeS=1120 -> post-reconvergence ramp (1120 + 45 = 1165 => smooth01(0.5) = 0.5)
  state.worldScrollZ = 1120;
  stepV2RailDirector(state, kin, FIXED_DT, hooks);
  assert.equal(state.v2Rail.activeBranchId, null);
  assert.equal(state.v2Rail.reconvergeBlend, 1);
  state.worldScrollZ = 1165;
  stepV2RailDirector(state, kin, FIXED_DT, hooks);
  assert.ok(Math.abs(state.v2Rail.reconvergeBlend - 0.5) < 1e-9);
  state.worldScrollZ = 1220;
  stepV2RailDirector(state, kin, FIXED_DT, hooks);
  assert.equal(state.v2Rail.reconvergeBlend, 0);

  // 3. cameraDirector fork anticipation shifts lookX/camZ/camY & damps with reconvergeBlend; S1 untouched
  const runCam = (configure) => {
    const s = createGameState();
    createGameFsm({ state: s.state });
    forceGameState(s.state, GAME_STATE.CORRIDOR_PLAY);
    s.state.fsm.activePhase = 1;
    configure(s.state, s.kin);
    const floorY = s.state.v2Rail?.frame?.floorY ?? 0;
    s.state.plateauY = floorY;
    s.kin.shipPos.set(0, floorY + 10, 0);
    const dir = createCameraDirector({ state: s.state, kin: s.kin, getActiveBoss: () => null });
    dir.snapToPose(floorY);
    dir.stepCorridorCamera(FIXED_DT, 0, 20);
    return { camX: s.kin.camPos.x, camY: s.kin.camPos.y, camZ: s.kin.camPos.z, lookX: s.kin.lookPos.x };
  };

  // S1 without v2Rail stays identical across calls
  const s1a = runCam((st) => {
    st.level = 1;
    st.v2Rail = null;
  });
  const s1b = runCam((st) => {
    st.level = 1;
    st.v2Rail = null;
  });
  assert.deepEqual(s1a, s1b);

  const v2Neutral = runCam((st) => {
    st.v2Rail = createV2RailRuntime(def);
    st.v2Rail.telegraphActive = false;
    st.v2Rail.reconvergeBlend = 0;
  });
  const v2Telegraph = runCam((st) => {
    st.v2Rail = createV2RailRuntime(def);
    st.v2Rail.telegraphActive = true;
    st.v2Rail.telegraphDistS = 10;
    st.v2Rail.telegraphLeadS = 320;
    st.v2Rail.telegraphAimedBranchId = 'low_gorge';
    st.v2Rail.telegraphGates = def.segments[1].gates;
    st.v2Rail.reconvergeBlend = 0;
  });
  assert.ok(v2Telegraph.camZ > v2Neutral.camZ, 'fork telegraph should pull camZ back');
  assert.ok(v2Telegraph.camY > v2Neutral.camY, 'fork telegraph should raise camY');
  assert.ok(v2Telegraph.lookX > v2Neutral.lookX, 'right gate telegraph should bias lookX right');

  const v2Damped = runCam((st) => {
    st.v2Rail = createV2RailRuntime(def);
    st.v2Rail.telegraphActive = true;
    st.v2Rail.telegraphDistS = 10;
    st.v2Rail.telegraphLeadS = 320;
    st.v2Rail.telegraphAimedBranchId = 'low_gorge';
    st.v2Rail.telegraphGates = def.segments[1].gates;
    st.v2Rail.reconvergeBlend = 1;
  });
  assert.ok(
    Math.abs(v2Damped.lookX - v2Neutral.lookX) < Math.abs(v2Telegraph.lookX - v2Neutral.lookX),
    'reconvergeBlend should damp fork lookX anticipation'
  );
  resetBuiltinLevels();
});

test('Lot 2 regressions: bugs #1-#9 & cleanups #1-#3', async () => {
  resetBuiltinLevels();
  const demo = buildV2RailDemoLevel();
  const reg = registerLevel(demo, validateLevelDefinition);
  assert.equal(reg.ok, true);

  // Bug #1 & #2: evalWaterYAtZ decoupled from elevated rail, upper/lower locked to waterFloorY, isDualTierActive=false
  const altV2 = createAltitudeFrame();
  const rail = createV2RailRuntime(reg.level);
  assert.ok(rail);
  const forkSeg = reg.level.segments.find((s) => s.kind === 'branch_split');
  assert.ok(forkSeg);
  const highRidgeDelta = rail.compiledBranches.get(forkSeg.id).get('high_ridge');
  rail.activeBranchDelta = highRidgeDelta;
  const midForkS = (forkSeg.startS + forkSeg.reconvergeS) * 0.5;
  const stV2 = {
    level: V2_RAIL_DEMO_LEVEL_ID,
    worldScrollZ: midForkS,
    prevWorldScrollZ: midForkS,
    plateauY: 0,
    prevPlateauY: 0,
    fsm: { activePhase: 1 },
    v2Rail: rail,
  };
  syncAltitudeFrame(altV2, stV2, null, 1);
  assert.ok(altV2.renderFloorY > 10, `expected elevated rail > 10m, got ${altV2.renderFloorY}`);
  assert.equal(altV2.waterFloorY, 0);
  assert.equal(altV2.upperFloorY, 0);
  assert.equal(altV2.lowerFloorY, 0);
  assert.equal(altV2.isDualTierActive, false);
  assert.ok(altV2.maxFloorY >= altV2.minFloorY);
  assert.equal(evalWaterYAtZ(altV2, -20), 0);
  assert.equal(altV2.evalWaterYAtZ?.(-20), 0);
  assert.ok(evalFloorYAtZ(altV2, -20) > 0, 'evalFloorYAtZ must still follow corridorRail');

  // v1 dual-tier waterfall delegates evalWaterYAtZ to evalFloorYAtZ
  const altV1 = createAltitudeFrame();
  altV1.upperFloorY = 14.2;
  altV1.lowerFloorY = 0;
  altV1.transitionZWorld = -50;
  assert.equal(evalWaterYAtZ(altV1, -20), 14.2);
  assert.equal(evalWaterYAtZ(altV1, -80), 0);

  // Bug #3: Phase 1 -> Phase 2 preserves terminal lastHeadingYaw on v2, stays 0 on v1
  assert.notEqual(altV2.headingYaw, 0);
  const terminalYaw = rail.lastHeadingYaw;
  assert.equal(terminalYaw, altV2.headingYaw);
  syncAltitudeFrame(altV2, { ...stV2, fsm: { activePhase: 2 } }, null, 1);
  assert.equal(altV2.headingYaw, terminalYaw, 'v2 Phase 2 must preserve terminal headingYaw');
  assert.equal(altV2.corridorRail, null);
  syncAltitudeFrame(altV1, { plateauY: 0, prevPlateauY: 0, fsm: { activePhase: 2 }, v2Rail: null }, null, 1);
  assert.equal(altV1.headingYaw, 0, 'v1 headingYaw must remain 0');

  // Bug #5: updateSceneryVisuals skips rotation.y mutation when |ΔrotY| <= 1e-4
  const mesh = new THREE.Mesh();
  let rotWrites = 0;
  const realRot = mesh.rotation;
  const origY = realRot.y;
  let storedY = origY;
  Object.defineProperty(realRot, 'y', {
    get: () => storedY,
    set: (v) => {
      rotWrites++;
      storedY = v;
    },
    configurable: true,
  });
  const slot = {
    mesh,
    kind: 'boulder',
    approachCleared: false,
    v2Culled: false,
    _v2RailInit: true,
    railBaseRotY: 0,
    prevRailYaw: 0,
    currRailYaw: 5e-5,
    prevPos: new THREE.Vector3(),
    currPos: new THREE.Vector3(0, 0, -50),
  };
  updateSceneryVisuals([slot], 1, 0, null, { fsm: { activePhase: 1 } }, {}, 0.016, false, {
    scrollZ: 0,
    biomeMix: 0,
    jungleMix: 0,
    swellTime: 0,
    swellHeight: 0,
  });
  assert.equal(rotWrites, 0, 'Sub-threshold yaw delta <= 1e-4 must not dirty rotation.y');

  // Bug #6: computeLevelContentHash hashes corridor, pacing, waterfall, waves, rings & full UTF-8
  const baseHash = computeLevelContentHash(demo);
  assert.notEqual(computeLevelContentHash({ ...demo, corridor: { ...demo.corridor, boundX: 99 } }), baseHash);
  assert.notEqual(computeLevelContentHash({ ...demo, pacing: { phase1DurationSec: 999 } }), baseHash);
  assert.notEqual(computeLevelContentHash({ ...demo, waterfall: { dropHeight: 20 } }), baseHash);
  assert.notEqual(computeLevelContentHash({ ...demo, waves: [{ enemies: [] }] }), baseHash);
  assert.notEqual(computeLevelContentHash({ ...demo, rings: [{ atS: 100, u: 0, v: 5 }] }), baseHash);
  const hPi = computeLevelContentHash({ ...demo, key: 'trk_π' });
  const hSigma = computeLevelContentHash({ ...demo, key: 'trk_Σ' });
  assert.notEqual(hPi, hSigma, 'UTF-8 high bytes must produce distinct hashes');

  // Bug #7: applyBranchOverride rotates tangent matching finite difference, C1 at f=0 and f=1
  const compiledSpline = compileCorridorSpline(demo.corridorSpline);
  const brStart = 500;
  const brEnd = 900;
  const brDelta = compileBranchDelta(
    'climb_right',
    {
      splineDelta: [
        { f: 0.35, du: 18, dv: 14 },
        { f: 0.65, du: 18, dv: 14 },
      ],
    },
    brStart,
    brEnd
  );
  const f0Trunk = evaluateCorridorSpline(compiledSpline, brStart, createCorridorFrameOut(), null);
  const f0Br = evaluateCorridorSpline(compiledSpline, brStart, createCorridorFrameOut(), brDelta);
  assert.ok(Math.abs(f0Br.tx - f0Trunk.tx) < 1e-12);
  assert.ok(Math.abs(f0Br.ty - f0Trunk.ty) < 1e-12);
  assert.ok(Math.abs(f0Br.tz - f0Trunk.tz) < 1e-12);
  const f1Trunk = evaluateCorridorSpline(compiledSpline, brEnd, createCorridorFrameOut(), null);
  const f1Br = evaluateCorridorSpline(compiledSpline, brEnd, createCorridorFrameOut(), brDelta);
  assert.ok(Math.abs(f1Br.tx - f1Trunk.tx) < 1e-12);
  assert.ok(Math.abs(f1Br.ty - f1Trunk.ty) < 1e-12);
  assert.ok(Math.abs(f1Br.tz - f1Trunk.tz) < 1e-12);
  const sMid = brStart + 0.18 * (brEnd - brStart);
  const eps = 1e-3;
  const fMid = evaluateCorridorSpline(compiledSpline, sMid, createCorridorFrameOut(), brDelta);
  const fPlus = evaluateCorridorSpline(compiledSpline, sMid + eps, createCorridorFrameOut(), brDelta);
  const fMinus = evaluateCorridorSpline(compiledSpline, sMid - eps, createCorridorFrameOut(), brDelta);
  const fdX = fPlus.px - fMinus.px;
  const fdY = fPlus.py - fMinus.py;
  const fdZ = fPlus.pz - fMinus.pz;
  const fdLen = Math.hypot(fdX, fdY, fdZ);
  const dotTan = (fMid.tx * fdX + fMid.ty * fdY + fMid.tz * fdZ) / fdLen;
  assert.ok(dotTan > 0.9999, `Branch tangent must align with curve derivative, dot=${dotTan}`);
  const midTrunk = evaluateCorridorSpline(compiledSpline, sMid, createCorridorFrameOut(), null);
  assert.ok(
    Math.hypot(fMid.tx - midTrunk.tx, fMid.ty - midTrunk.ty, fMid.tz - midTrunk.tz) > 0.05,
    'Climbing/turning branch tangent must visibly diverge from trunk'
  );

  // Bug #8: splineDelta f/sFrac bounds & duplicate knot rejection + compiler dedup
  const mkBadDelta = (deltaList) => {
    const d = structuredClone(demo);
    d.segments.find((s) => s.kind === 'branch_split').branches.high_ridge.splineDelta = deltaList;
    return validateLevelDefinition(d);
  };
  assert.equal(mkBadDelta([{ f: 0, du: 5 }]).ok, false);
  assert.equal(mkBadDelta([{ f: 0.001, du: 5 }]).ok, false);
  assert.equal(mkBadDelta([{ sFrac: 0.005, du: 5 }]).ok, false);
  assert.equal(mkBadDelta([{ f: 0.999, du: 5 }]).ok, false);
  assert.equal(mkBadDelta([{ f: 1, du: 5 }]).ok, false);
  assert.equal(mkBadDelta([{ sFrac: -0.1, du: 5 }]).ok, false);
  assert.equal(mkBadDelta([{ f: 1.2, du: 5 }]).ok, false);
  assert.equal(
    mkBadDelta([
      { f: 0.01, du: 5 },
      { f: 0.99, du: -5 },
    ]).ok,
    true
  );

  // DANGEROUS_BRANCH_KEYS runtime immutability
  const { DANGEROUS_BRANCH_KEYS } = await import('../src/core/v2RailBridge.js');
  assert.equal(DANGEROUS_BRANCH_KEYS.has('__proto__'), true);
  assert.throws(() => DANGEROUS_BRANCH_KEYS.add('x'), TypeError);
  assert.throws(() => DANGEROUS_BRANCH_KEYS.delete('__proto__'), TypeError);
  assert.throws(() => DANGEROUS_BRANCH_KEYS.clear(), TypeError);
  assert.equal(DANGEROUS_BRANCH_KEYS.has('x'), false);

  // NaN branch bounds & NaN s guards
  const nanBr = compileBranchDelta('nan_br', { splineDelta: [{ f: 0.5, du: 10, dv: 5 }] }, NaN, 200);
  const nanOut = evaluateCorridorSpline(compiledSpline, NaN, createCorridorFrameOut(), nanBr);
  assert.ok(Number.isFinite(nanOut.px) && Number.isFinite(nanOut.py) && Number.isFinite(nanOut.pz));
  assert.ok(Number.isFinite(nanOut.tx) && Number.isFinite(nanOut.ty) && Number.isFinite(nanOut.tz));
  const nanSpanBr = compileBranchDelta('nan_span', { splineDelta: [{ f: 0.5, du: 10 }] }, 100, NaN);
  const nanSpanOut = evaluateCorridorSpline(compiledSpline, 150, createCorridorFrameOut(), nanSpanBr);
  assert.ok(Number.isFinite(nanSpanOut.px) && Number.isFinite(nanSpanOut.py) && Number.isFinite(nanSpanOut.pz));
  const dupRes = mkBadDelta([
    { f: 0.5, du: 4 },
    { f: 0.50005, du: 8 },
  ]);
  assert.equal(dupRes.ok, false);
  assert.ok(dupRes.errors.some((e) => e.includes('f:duplicate')));
  const deduped = compileBranchDelta(
    'dup',
    {
      splineDelta: [
        { f: 0.5, du: 4 },
        { f: 0.500005, du: 12 },
      ],
    },
    0,
    100
  );
  assert.equal(deduped.fKeys?.length, 3, 'Duplicate knots <= 1e-5 must collapse to single knot');
  assert.equal(deduped.duVals?.[1], 12, 'Dedup must keep latest knot value');

  // Bug #9 + GLM MAJOR-1: replayController preloads v2 & enforces v2 registration + levelHash parity
  resetBuiltinLevels();
  const demoReg = registerLevel(buildV2RailDemoLevel(), validateLevelDefinition);
  assert.equal(demoReg.ok, true);
  const demoHash = demoReg.level.levelHash;
  const hInitEnc = computeLevelContentHash({
    ...buildV2RailDemoLevel(),
    initialEncounter: { kind: 'wasp', count: 3 },
  });
  assert.notEqual(hInitEnc, demoHash, 'computeLevelContentHash must cover initialEncounter (MINOR-2)');
  const calls = [];
  const fakeV2Decoded = {
    format: 'IBR2',
    startLevel: 1,
    totalTicks: 1,
    tickHz: 60,
    seed: 1,
    sx: new Int16Array(1),
    sy: new Int16Array(1),
    boost: new Uint8Array(1),
    brake: new Uint8Array(1),
    flags: new Uint8Array(1),
    meta: { levelSchemaVersion: 2, levelId: 4, levelHash: demoHash },
  };
  const v2Bytes = encodeReplayBinary(fakeV2Decoded);
  const ctrl = createReplayController({
    state: createGameState(),
    keys: new Set(),
    sim: {
      startMission: (opts) => calls.push(`sim.startMission:${opts?.startLevel}`),
      outbox: { clear() {} },
    },
    ensureLevelRegistered: async (id) => calls.push(`ensure:${id}`),
    fetchImpl: async () => ({
      ok: true,
      arrayBuffer: async () => v2Bytes.buffer.slice(v2Bytes.byteOffset, v2Bytes.byteOffset + v2Bytes.byteLength),
    }),
  });
  await ctrl.loadCloudReplay('cid-1', {
    bytesOverride: v2Bytes,
    replayRecorder: {
      decodeReplayBytes: async () => fakeV2Decoded,
      startReplayFromBytes: async () => (calls.push('startReplayFromBytes'), { ok: true }),
    },
  });
  assert.deepEqual(calls.slice(0, 2), ['ensure:4', 'startReplayFromBytes']);
  calls.length = 0;
  await ctrl.loadReplayFromUrl('replays/demo.ibr2');
  assert.deepEqual(calls.slice(0, 2), ['ensure:4', 'sim.startMission:4']);
  assert.equal(ctrl.getStatus().startLevel, 4, 'v2 URL replay must report resolved startLevel=4');
  calls.length = 0;
  await ctrl.playReplayCut('replays/demo.ibr2');
  assert.deepEqual(calls.slice(0, 2), ['ensure:4', 'sim.startMission:4']);
  calls.length = 0;
  ctrl.loadReplay({ ...fakeV2Decoded, startLevel: 4 });
  assert.equal(calls[0], 'sim.startMission:4', 'Registered v2 payload with matching levelHash must load cleanly');
  assert.throws(
    () =>
      ctrl.loadReplay({ ...fakeV2Decoded, meta: { levelSchemaVersion: 2, levelId: 4, levelHash: 'deadbeef' } }),
    /levelHash mismatch/,
    'Controller transport must reject mismatched v2 levelHash'
  );
  assert.throws(
    () => ctrl.loadReplay({ ...fakeV2Decoded, meta: { levelSchemaVersion: 2, levelId: 7, levelHash: demoHash } }),
    /Unregistered schemaVersion 2 level/,
    'Controller transport must reject unregistered v2 levelId'
  );
  assert.throws(
    () => ctrl.loadReplay({ ...fakeV2Decoded, startLevel: undefined, meta: { levelSchemaVersion: 2 } }),
    /Invalid replay startLevel/,
    'Controller transport must reject v2 payload with missing levelId (no v1 fallback)'
  );
  resetBuiltinLevels();
  const { createReplayBarAdapter } = await import('../src/app/replaySession.js');
  calls.length = 0;
  const barAdapter = createReplayBarAdapter({
    initialKind: 'ibr2',
    replay: null,
    replayRecorder: {
      decodeReplayBytes: async () => fakeV2Decoded,
      startReplayFromBytes: async () => (calls.push('bar.startReplayFromBytes'), { ok: true }),
    },
    state: createGameState(),
    sessionFsm: null,
    photo: null,
    ensureLevelRegistered: async (id) => calls.push(`bar.ensure:${id}`),
  });
  await barAdapter.importIbr2(v2Bytes);
  assert.deepEqual(calls, ['bar.ensure:4', 'bar.startReplayFromBytes']);

  // Cleanup #1: _evalS/_evalBranch cache invalidated on hotRebuildV2RailRuntime
  const hotSt = { worldScrollZ: 100, prevWorldScrollZ: 100, plateauY: 0, prevPlateauY: 0, v2Rail: rail };
  const hotKin = {
    shipPos: new THREE.Vector3(0, 6.5, 0),
    shipPrevPos: new THREE.Vector3(0, 6.5, 0),
    shipLocal: { s: 0, u: 0, v: 6.5 },
  };
  assert.equal(hotRebuildV2RailRuntime(hotSt, hotKin, reg.level), true);
  assert.ok(Number.isNaN(hotSt.v2Rail._evalS), 'hotRebuild must invalidate _evalS cache');

  // Cleanup #1: verify stepV2RailDirector clamps cache key & skips duplicate eval on overshoot / unchanged s
  const rCache = hotSt.v2Rail;
  const stepHooks = {
    spawnEnemy: () => {},
    spawnRing: () => {},
    outbox: { emit: () => {} },
    fsm: { dispatch: () => {} },
  };
  const tot = rCache.spline.totalLength;
  hotSt.worldScrollZ = tot + 50;
  stepV2RailDirector(hotSt, hotKin, FIXED_DT, stepHooks);
  assert.equal(rCache._evalS, tot, 'stepV2RailDirector must clamp _evalS to spline.totalLength');
  const sentinelPx = 999999;
  rCache.frame.px = sentinelPx;
  hotSt.worldScrollZ = tot + 120; // still clamps to tot with same branch => cache hit, skips eval
  stepV2RailDirector(hotSt, hotKin, FIXED_DT, stepHooks);
  assert.equal(rCache.frame.px, sentinelPx, 'identical clamped evalS + branch must skip spline re-evaluation');
  rCache.activeBranchDelta = {
    reconvergeS: tot + 500,
    startS: tot - 10,
    speedMul: 1,
    hasDelta: false,
    fKeys: null,
  };
  stepV2RailDirector(hotSt, hotKin, FIXED_DT, stepHooks);
  assert.notEqual(rCache.frame.px, sentinelPx, 'branch change must force spline re-evaluation');
  rCache.frame.px = sentinelPx;
  rCache._evalS = NaN; // simulates hot-rebuild invalidation
  stepV2RailDirector(hotSt, hotKin, FIXED_DT, stepHooks);
  assert.notEqual(rCache.frame.px, sentinelPx, 'hot-rebuild _evalS=NaN must force spline re-evaluation');

  // Cleanup #2: st4dDebugOverlay does NOT widen orbitControls.maxDistance on v1
  const orbitV1 = { maxDistance: 95 };
  const st4dV1 = createSt4dDebugOverlay({
    scene: new THREE.Scene(),
    state: { level: 1, v2Rail: null, fsm: { activePhase: 1 } },
    kin: {},
    arwing: null,
    boss: null,
    canyonBoss: null,
    boaBoss: null,
    physicsEngine: null,
    arenas: {
      enemyPoolList: [],
      obstaclePool: { activeCount: 0, activeIndices: [], slots: [] },
      ringPool: { activeCount: 0, activeIndices: [], slots: [] },
    },
    sceneryList: [],
    canyonSceneryList: [],
    jungleSceneryList: [],
    orbitControls: orbitV1,
    stepEnemyMotion,
  });
  st4dV1.setEnabled(true);
  assert.equal(orbitV1.maxDistance, 95, 'v1 ST4D must not mutate orbitControls.maxDistance');
  st4dV1.setEnabled(false);

  // Cleanup #3: renderV2RailDebugOverlay never mutates seg._branchIds
  const lineVerts = { arr: new Float32Array(12000 * 3), count: 0, max: 12000 };
  const lineCols = { arr: new Float32Array(12000 * 3) };
  renderV2RailDebugOverlay({
    state: stV2,
    kin: hotKin,
    renderScrollZ: 600,
    verts: lineVerts,
    cols: lineCols,
    emitTube: () => {},
  });
  assert.equal(Object.hasOwn(forkSeg, '_branchIds'), false, 'Segment object must not be mutated with _branchIds');
  resetBuiltinLevels();
});
