// @ts-check
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  compileBranchDelta,
  compileCorridorSpline,
  createCorridorFrameOut,
  evaluateCorridorSpline,
} from '../src/core/corridorSpline.js';
import { buildV2RailDemoLevel } from '../src/core/v2DemoLevel.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLENDER_DIR = path.join(REPO_ROOT, 'blender');
const TOL = 1e-12;

const FRAME_FIELDS = [
  ['px', 'pos'],
  ['py', 'pos'],
  ['pz', 'pos'],
  ['tx', 'tan'],
  ['ty', 'tan'],
  ['tz', 'tan'],
  ['ux', 'up'],
  ['uy', 'up'],
  ['uz', 'up'],
  ['rx', 'right'],
  ['ry', 'right'],
  ['rz', 'right'],
  ['rollRad', 'rollRad'],
  ['halfWidth', 'halfWidth'],
  ['minY', 'minY'],
  ['maxY', 'maxY'],
  ['speedMul', 'speedMul'],
];

function linspace(start, end, count) {
  const out = [];
  if (count <= 1) return [start];
  for (let i = 0; i < count; i++) {
    out.push(start + ((end - start) * i) / (count - 1));
  }
  return out;
}

function updateMaxDeltas(maxDeltas, jsFrame, pyFrame) {
  for (const [field, bucket] of FRAME_FIELDS) {
    const delta = Math.abs(jsFrame[field] - pyFrame[field]);
    if (delta > maxDeltas[bucket]) maxDeltas[bucket] = delta;
  }
}

const PY_PARITY_SCRIPT = `
import importlib.util
import json
import os
import sys

spec = importlib.util.spec_from_file_location(
    "corridor_math",
    os.path.join(sys.argv[1], "iron_bastion_studio", "corridor_math.py"),
)
corridor_math = importlib.util.module_from_spec(spec)
spec.loader.exec_module(corridor_math)

assert "bpy" not in sys.modules, "corridor_math must not import bpy"

req = json.load(sys.stdin)
compiled = corridor_math.compile_corridor_spline(req["corridorSpline"])
main_frames = [corridor_math.evaluate_corridor_spline(compiled, s, None) for s in req["mainSamples"]]

branch_results = {}
for br in req["branches"]:
    b_compiled = corridor_math.compile_branch_delta(br["branchId"], br["branchDef"], br["startS"], br["reconvergeS"])
    branch_results[br["branchId"]] = [
        corridor_math.evaluate_corridor_spline(compiled, s, b_compiled) for s in br["samples"]
    ]

json.dump({
    "bpyImported": "bpy" in sys.modules,
    "totalLength": compiled["totalLength"],
    "mainFrames": main_frames,
    "branchFrames": branch_results,
}, sys.stdout)
`;

test('Python corridor_math matches JS corridorSpline within 1e-12 (main rail + branch overrides, zero bpy)', () => {
  const demo = buildV2RailDemoLevel();
  const forkSeg = demo.segments.find((seg) => seg.kind === 'branch_split');
  assert.ok(forkSeg, 'v2DemoLevel must include a branch_split segment');

  const compiledJs = compileCorridorSpline(demo.corridorSpline);
  const mainSamples = linspace(0, compiledJs.totalLength, 64);
  const branchSamples = linspace(forkSeg.startS, forkSeg.reconvergeS, 16);
  const branchEntries = Object.entries(forkSeg.branches).map(([branchId, branchDef]) => ({
    branchId,
    branchDef,
    startS: forkSeg.startS,
    reconvergeS: forkSeg.reconvergeS,
    samples: branchSamples,
  }));

  const payload = {
    corridorSpline: demo.corridorSpline,
    mainSamples,
    branches: branchEntries,
  };

  const stdout = execFileSync('python3', ['-c', PY_PARITY_SCRIPT, BLENDER_DIR], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  const pyRes = JSON.parse(stdout);

  assert.equal(pyRes.bpyImported, false, 'corridor_math must run standalone without bpy');
  assert.ok(
    Math.abs(pyRes.totalLength - compiledJs.totalLength) <= TOL,
    `totalLength mismatch: py=${pyRes.totalLength} js=${compiledJs.totalLength}`
  );

  const maxDeltas = {
    pos: 0,
    tan: 0,
    up: 0,
    right: 0,
    rollRad: 0,
    halfWidth: 0,
    minY: 0,
    maxY: 0,
    speedMul: 0,
  };
  const out = createCorridorFrameOut();

  for (let i = 0; i < mainSamples.length; i++) {
    evaluateCorridorSpline(compiledJs, mainSamples[i], out, null);
    updateMaxDeltas(maxDeltas, out, pyRes.mainFrames[i]);
  }

  for (const br of branchEntries) {
    const compiledBr = compileBranchDelta(br.branchId, br.branchDef, br.startS, br.reconvergeS);
    const pyFrames = pyRes.branchFrames[br.branchId];
    assert.equal(pyFrames.length, br.samples.length);
    for (let i = 0; i < br.samples.length; i++) {
      out._hintIdx = 0;
      evaluateCorridorSpline(compiledJs, br.samples[i], out, compiledBr);
      updateMaxDeltas(maxDeltas, out, pyFrames[i]);
    }
  }

  for (const [metric, delta] of Object.entries(maxDeltas)) {
    assert.ok(delta <= TOL, `maxΔ${metric} exceeded ${TOL}: got ${delta}`);
  }
});

test('Python corridor_math matches JS corridorSpline on duplicate-knot dedup & steep climbing branch tangent (<= 1e-12)', () => {
  const demo = buildV2RailDemoLevel();
  const branchDef = {
    splineDelta: [
      { f: 0.35, du: 20, dv: 16, dRollDeg: 10 },
      { f: 0.350005, du: 18, dv: 14, dRollDeg: 12 },
      { f: 0.7, du: -10, dv: 8, dRollDeg: -6 },
    ],
  };
  const compiledJs = compileCorridorSpline(demo.corridorSpline);
  const samples = linspace(500, 900, 17);
  const payload = {
    corridorSpline: demo.corridorSpline,
    mainSamples: [],
    branches: [{ branchId: 'steep_dup', branchDef, startS: 500, reconvergeS: 900, samples }],
  };
  const stdout = execFileSync('python3', ['-c', PY_PARITY_SCRIPT, BLENDER_DIR], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  const pyRes = JSON.parse(stdout);
  const brJs = compileBranchDelta('steep_dup', branchDef, 500, 900);
  assert.equal(brJs.fKeys?.length, 4, 'Duplicate knot within 1e-5 must collapse');
  const maxDeltas = { pos: 0, tan: 0, up: 0, right: 0, rollRad: 0, halfWidth: 0, minY: 0, maxY: 0, speedMul: 0 };
  const out = createCorridorFrameOut();
  for (let i = 0; i < samples.length; i++) {
    out._hintIdx = 0;
    evaluateCorridorSpline(compiledJs, samples[i], out, brJs);
    updateMaxDeltas(maxDeltas, out, pyRes.branchFrames.steep_dup[i]);
  }
  for (const [metric, delta] of Object.entries(maxDeltas)) {
    assert.ok(delta <= TOL, `maxΔ${metric} exceeded ${TOL}: got ${delta}`);
  }
});

test('Python corridor_math guards NaN in eval_hermite_deriv and _apply_branch_override', () => {
  const pyCheck = `
import json, math, sys
sys.path.insert(0, sys.argv[1])
import corridor_math as cm
assert cm.eval_hermite_deriv([0.0, 0.5, 1.0], [0.0, 1.0, 0.0], [0.0, 0.0, 0.0], float("nan")) == 0.0
demo_cs = json.loads(sys.stdin.read())
compiled = cm.compile_corridor_spline(demo_cs)
br = cm.compile_branch_delta("nan_br", {"splineDelta": [{"f": 0.5, "du": 10.0}]}, float("nan"), 200.0)
fr = cm.evaluate_corridor_spline(compiled, 100.0, br)
assert all(math.isfinite(fr[k]) for k in ("px", "py", "pz", "tx", "ty", "tz", "rx", "ry", "rz", "ux", "uy", "uz"))
br2 = cm.compile_branch_delta("ok_br", {"splineDelta": [{"f": 0.5, "du": 10.0}]}, 0.0, 200.0)
fr2 = cm.evaluate_corridor_spline(compiled, float("nan"), br2)
assert all(math.isfinite(fr2[k]) for k in ("px", "py", "pz", "tx", "ty", "tz"))
print("OK")
`;
  const demo = buildV2RailDemoLevel();
  const out = execFileSync('python3', ['-c', pyCheck, path.join(BLENDER_DIR, 'iron_bastion_studio')], {
    input: JSON.stringify(demo.corridorSpline),
    encoding: 'utf8',
  });
  assert.equal(out.trim(), 'OK');
});
