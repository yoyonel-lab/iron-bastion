import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { spawnCorridorScenery, createSpeedLines } from '../src/entities/scenery.js';
import { buildLoftedHull } from '../src/entities/loft.js';

test('createArwingRig builds 3-tier hierarchy and articulated control surfaces', () => {
  const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const rig = createArwingRig({ arwingWhiteMap: tex, arwingBlueMap: tex });

  assert.ok(rig.shipRoot instanceof THREE.Group);
  assert.equal(rig.ailerons.length, 2);
  assert.equal(rig.rudders.length, 2);
  assert.equal(rig.contrails.length, 2);
  assert.ok(rig.reticleNear.parent === rig.shipRoot);
  assert.ok(rig.reticleFar.parent === rig.shipRoot);
});

test('spawnCorridorScenery and createSpeedLines populate world props', () => {
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial();
  const scenery = spawnCorridorScenery(group, {
    reliefArmorMat: mat,
    yellowModuleMat: mat,
    reliefRockMat: mat,
    foamCollarMat: mat,
    hdrFlareMat: mat,
    hdrStrobeMat: mat,
  });

  assert.equal(scenery.length, 22);
  assert.equal(scenery.filter((s) => s.kind === 'oilrig').length, 4);
  assert.equal(scenery.filter((s) => s.kind === 'bastion').length, 4);

  const speedLines = createSpeedLines(scene, 32);
  assert.equal(speedLines.seeds.length, 32);
  assert.equal(speedLines.positions.length, 32 * 6);
});

test('buildLoftedHull supports smooth (uncreased) mode', () => {
  const geo = buildLoftedHull(
    [
      { z: -1, hw: 0.4, topY: 0.4, chineY: 0, botY: -0.4 },
      { z: 1, hw: 0.8, topY: 0.6, chineY: 0, botY: -0.6 },
    ],
    { creased: false, closedEnds: false }
  );
  assert.ok(geo.attributes.position.count === 18);
  assert.ok(geo.index.count > 0);
});
