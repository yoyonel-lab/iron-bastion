import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIXED_DT,
  SUN_DIR,
  clamp,
  lerp,
  smoothstep,
  easeInOutCubic,
  stepCriticallyDampedSpring,
  perlin1D,
  tileNoise2D,
  tileFbm2D,
  buildTileFbm2DField,
} from '../src/core/math.js';

test('FIXED_DT and SUN_DIR invariants', () => {
  assert.equal(FIXED_DT, 1 / 60);
  assert.ok(Math.abs(SUN_DIR.length() - 1) < 1e-6);
});

test('clamp, lerp, and smoothstep bounds', () => {
  assert.equal(clamp(-5, 0, 10), 0);
  assert.equal(clamp(15, 0, 10), 10);
  assert.equal(clamp(4.5, 0, 10), 4.5);
  assert.equal(lerp(10, 20, 0.25), 12.5);
  assert.equal(smoothstep(0, 10, -2), 0);
  assert.equal(smoothstep(0, 10, 5), 0.5);
  assert.equal(smoothstep(0, 10, 12), 1);
});

test('easeInOutCubic endpoints and midpoint', () => {
  assert.equal(easeInOutCubic(0), 0);
  assert.equal(easeInOutCubic(0.5), 0.5);
  assert.equal(easeInOutCubic(1), 1);
  assert.ok(easeInOutCubic(0.25) < 0.25);
  assert.ok(easeInOutCubic(0.75) > 0.75);
});

test('stepCriticallyDampedSpring converges smoothly with zero overshoot', () => {
  let val = 0;
  let vel = 0;
  const target = 10;
  for (let i = 0; i < 240; i++) {
    [val, vel] = stepCriticallyDampedSpring(val, vel, target, 10.0, FIXED_DT);
    assert.ok(val <= target + 1e-9, `Overshoot detected: ${val}`);
  }
  assert.ok(Math.abs(val - target) < 1e-4);
  assert.ok(Math.abs(vel) < 1e-3);
});

test('perlin1D, tileNoise2D, and tileFbm2D are periodic and bounded', () => {
  const a = perlin1D(1.25);
  const b = perlin1D(1.26);
  assert.ok(a >= -1 && a <= 1);
  assert.ok(Math.abs(a - b) < 0.1);

  assert.ok(Math.abs(tileNoise2D(0.3, 0.7, 4) - tileNoise2D(4.3, 4.7, 4)) < 1e-9);
  const fbm = tileFbm2D(0.25, 0.5, 4, 4);
  assert.ok(fbm >= 0 && fbm <= 1);

  const grid = buildTileFbm2DField(32, 6, 3, 0.19, 0.31);
  assert.equal(grid.length, 32 * 32);
  for (let y = 0; y < 32; y += 5) {
    for (let x = 0; x < 32; x += 5) {
      const ref = tileFbm2D(x / 32 + 0.19, y / 32 + 0.31, 6, 3);
      assert.ok(Math.abs(grid[y * 32 + x] - ref) < 1e-6);
    }
  }
});
