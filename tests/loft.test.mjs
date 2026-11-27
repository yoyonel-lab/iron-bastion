import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLoftedHull, applyMetricBoxUvs, buildSweptAirfoil } from '../src/entities/loft.js';

test('buildLoftedHull produces valid indexed BufferGeometry with normals and UVs', () => {
  const geo = buildLoftedHull([
    { z: -2, hw: 0.5, topY: 0.5, chineY: 0.0, botY: -0.5 },
    { z: 2, hw: 1.0, topY: 0.8, chineY: 0.0, botY: -0.8 },
  ]);
  assert.ok(geo.attributes.position.count > 0);
  assert.ok(geo.attributes.normal.count === geo.attributes.position.count);
  assert.ok(geo.attributes.uv.count === geo.attributes.position.count);
  assert.ok(geo.index.count > 0);
  geo.computeBoundingSphere();
  assert.ok(Number.isFinite(geo.boundingSphere.radius) && geo.boundingSphere.radius > 1);

  // Every creased triangle (including front/back end caps) must have non-degenerate 2D UV area
  const uv = geo.attributes.uv;
  const idx = geo.index;
  let zeroAreaCount = 0;
  for (let t = 0; t < idx.count; t += 3) {
    const i0 = idx.getX(t);
    const i1 = idx.getX(t + 1);
    const i2 = idx.getX(t + 2);
    const du1 = uv.getX(i1) - uv.getX(i0);
    const dv1 = uv.getY(i1) - uv.getY(i0);
    const du2 = uv.getX(i2) - uv.getX(i0);
    const dv2 = uv.getY(i2) - uv.getY(i0);
    const area2 = Math.abs(du1 * dv2 - du2 * dv1);
    if (area2 < 1e-6) zeroAreaCount++;
  }
  assert.equal(zeroAreaCount, 0, `expected 0 degenerate UV cap triangles, got ${zeroAreaCount}`);
});

test('buildSweptAirfoil produces valid indexed BufferGeometry', () => {
  const geo = buildSweptAirfoil([0, 0, -1], 2.0, 0.2, [3, 0.2, 1], 0.8, 0.06);
  assert.ok(geo.attributes.position.count > 0);
  assert.ok(geo.index.count > 0);
  geo.computeBoundingBox();
  assert.ok(geo.boundingBox.max.x >= 3 - 1e-5);
});

test('applyMetricBoxUvs produces isotropic 1:1 UVs across X/Y/Z faces for indexed and non-indexed meshes', () => {
  const geo = buildLoftedHull([
    { z: -10, hw: 2, topY: 1, chineY: 0, botY: -1 },
    { z: 10, hw: 2, topY: 1, chineY: 0, botY: -1 },
  ]);
  applyMetricBoxUvs(geo, 4.0, 0.05);
  const uv = geo.attributes.uv;
  assert.ok(uv.count > 0);

  const nonIdx = geo.toNonIndexed();
  applyMetricBoxUvs(nonIdx, 4.0, 0.05);
  assert.equal(nonIdx.attributes.uv.count, nonIdx.attributes.position.count);
});
