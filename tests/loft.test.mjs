import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLoftedHull, buildSweptAirfoil } from '../src/entities/loft.js';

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
});

test('buildSweptAirfoil produces valid indexed BufferGeometry', () => {
  const geo = buildSweptAirfoil([0, 0, -1], 2.0, 0.2, [3, 0.2, 1], 0.8, 0.06);
  assert.ok(geo.attributes.position.count > 0);
  assert.ok(geo.index.count > 0);
  geo.computeBoundingBox();
  assert.ok(geo.boundingBox.max.x >= 3 - 1e-5);
});
