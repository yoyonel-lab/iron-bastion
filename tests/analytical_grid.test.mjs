import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANALYTICAL_GRID_FRAG_PARS,
  evalPristineGrid1D,
  evalPristineGrid2D,
  evalAnalyticalChecker2D,
} from '../src/graphics/analyticalGrid.js';
import { STATIC_SHADOW_FRAG_PARS } from '../src/graphics/staticShadows.js';

test('analyticalGrid: GLSL include guard and helpers are wired into shadow debug shaders', () => {
  assert.match(ANALYTICAL_GRID_FRAG_PARS, /#ifndef ANALYTICAL_GRID_GLSL/);
  assert.match(ANALYTICAL_GRID_FRAG_PARS, /evalGridDeriv/);
  assert.match(ANALYTICAL_GRID_FRAG_PARS, /evalPristineGrid/);
  assert.match(ANALYTICAL_GRID_FRAG_PARS, /evalAnalyticalChecker/);
  assert.match(STATIC_SHADOW_FRAG_PARS, /evalPristineGrid/);
  assert.match(STATIC_SHADOW_FRAG_PARS, /evalAnalyticalChecker/);
});

test('analyticalGrid: 1D pristine grid preserves crisp lines close up and exact area energy across all scales', () => {
  const w = 0.06;
  // Close-up (pixel footprint << line width): 1 on line center, 0 in cell middle, 0.5 at edge
  assert.ok(Math.abs(evalPristineGrid1D(0.0, 0.005, w) - 1.0) < 1e-6);
  assert.ok(Math.abs(evalPristineGrid1D(0.5, 0.005, w) - 0.0) < 1e-6);
  assert.ok(Math.abs(evalPristineGrid1D(w * 0.5, 0.005, w) - 0.5) < 1e-6);

  // Energy conservation: spatial mean over 1 full period equals lineWidth for every derivative scale
  for (const deriv of [0.005, 0.04, 0.15, 0.4, 0.7, 0.9, 1.0, 2.5, 14.0]) {
    let sum = 0;
    const N = 2000;
    for (let i = 0; i < N; i++) {
      sum += evalPristineGrid1D((i + 0.5) / N, deriv, w);
    }
    const mean = sum / N;
    assert.ok(Math.abs(mean - w) < 2e-4, `deriv=${deriv}: expected mean ${w}, got ${mean}`);
  }
});

test('analyticalGrid: Nyquist convergence eliminates Moiré oscillation completely for deriv >= 1.0', () => {
  const w = 0.06;
  const expected2D = 2 * w - w * w;
  for (const deriv of [1.0, 1.37, 2.71, 8.5]) {
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < 64; i++) {
      const v = evalPristineGrid2D(i * 0.317, i * 0.713, deriv, deriv, w);
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    assert.ok(
      Math.abs(minV - expected2D) < 1e-6 && Math.abs(maxV - expected2D) < 1e-6,
      `deriv=${deriv} oscillated`
    );
  }
});

test('analyticalGrid: large scroll coordinates remain precision-invariant (no float32 drift)', () => {
  const w = 0.06;
  for (const x of [0.0, 0.025, 0.03, 0.25, 0.5, 0.97]) {
    const base = evalPristineGrid1D(x, 0.02, w);
    const far = evalPristineGrid1D(x + 100000, 0.02, w);
    assert.ok(Math.abs(base - far) < 1e-6, `drift at x=${x}: ${base} vs ${far}`);
  }
});

test('analyticalGrid: box-filtered analytical checkerboard matches discrete cells close up and converges to 0.5 past Nyquist', () => {
  assert.ok(Math.abs(evalAnalyticalChecker2D(0.5, 0.5, 0.01, 0.01) - 0.0) < 1e-6);
  assert.ok(Math.abs(evalAnalyticalChecker2D(1.5, 0.5, 0.01, 0.01) - 1.0) < 1e-6);
  assert.ok(Math.abs(evalAnalyticalChecker2D(1.5, 1.5, 0.01, 0.01) - 0.0) < 1e-6);
  // Clamping & edge cases
  assert.ok(Math.abs(evalPristineGrid1D(0.0, 0.0, 0.0) - 1.0) < 1e-6);
  assert.ok(Math.abs(evalPristineGrid1D(0.0, 0.0, 2.0) - 1.0) < 1e-6);
  // Past Nyquist: exact 0.5 average with zero Moiré
  for (const d of [2.0, 3.14, 12.0]) {
    const val = evalAnalyticalChecker2D(0.23, 1.77, d, d);
    assert.ok(Math.abs(val - 0.5) < 1e-6, `checker at d=${d}: expected 0.5, got ${val}`);
  }
});
