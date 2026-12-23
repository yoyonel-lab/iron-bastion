import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { buildTextures } from '../src/graphics/textures.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import { RENDER_ORDER } from '../src/entities/loft.js';
import { createWaterfallPlateau, createBossWaterfallBackdrop } from '../src/entities/jungleScenery.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createGRing } from '../src/entities/scenery.js';
import { createRingCollectVfx } from '../src/graphics/ringCollectVfx.js';
import { createJungleWildlife } from '../src/graphics/jungleWildlife.js';

function collectMeshes(root) {
  const out = [];
  root.traverse((o) => {
    if (o.isMesh || o.isPoints) out.push(o);
  });
  return out;
}

function makeFixture() {
  createDomMock();
  const textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0.016 });
  return { textures, mats };
}

function assertAdditiveVfxOrder(label, root) {
  for (const m of collectMeshes(root)) {
    const mat = m.material;
    if (mat?.transparent && mat.blending === THREE.AdditiveBlending && mat.depthWrite === false) {
      assert.ok(
        m.renderOrder >= RENDER_ORDER.ADDITIVE_ENERGY_FX,
        `${label} additive mesh must have renderOrder >= ${RENDER_ORDER.ADDITIVE_ENERGY_FX} (got ${m.renderOrder})`
      );
      assert.equal(mat.depthTest, true, `${label} additive mesh must preserve 3D depthTest`);
    }
  }
}

test('S3 distant waterfall backdrops sit below default transparent pass: gorge(-3) < chutes(-2) < mist(-1) < 0', () => {
  const { mats } = makeFixture();
  const bossBackdrop = createBossWaterfallBackdrop(mats);
  const plateau = createWaterfallPlateau(mats);
  const gorgeMesh = bossBackdrop.userData.gorgeMesh;
  const bossMist = bossBackdrop.userData.mistInst;
  const plateauMist = plateau.userData.mistInst;
  const chutes = [...collectMeshes(bossBackdrop), ...collectMeshes(plateau)].filter(
    (m) =>
      typeof m.material?.customProgramCacheKey === 'function' &&
      m.material.customProgramCacheKey() === 's3-waterfall-chute-v2'
  );
  assert.equal(chutes.length, 2);
  assert.equal(gorgeMesh.renderOrder, RENDER_ORDER.GORGE_BACKDROP);
  assert.equal(bossMist.renderOrder, RENDER_ORDER.WATERFALL_MIST);
  assert.equal(plateauMist.renderOrder, RENDER_ORDER.WATERFALL_MIST);
  for (const ch of chutes) assert.equal(ch.renderOrder, RENDER_ORDER.WATERFALL_CHUTES);
  assert.ok(gorgeMesh.renderOrder < chutes[0].renderOrder);
  assert.ok(chutes[0].renderOrder < bossMist.renderOrder);
  assert.ok(bossMist.renderOrder < 0);
});

test('Boss S1/S2/S3 additive beams, telegraphs, orbs, and shield domes sit at renderOrder >= 11 with opaque cores', () => {
  const { mats } = makeFixture();
  const boa = createAmazonBoaBoss(mats);
  const goliath = createCanyonGoliathBoss(mats);
  const bastion = createIronBastionBoss(mats);

  for (const [label, boss] of [
    ['boa', boa],
    ['goliath', goliath],
    ['bastion', bastion],
  ]) {
    assertAdditiveVfxOrder(label, boss.root);
    for (const gen of boss.shieldGens || []) {
      assert.ok(gen.dome.renderOrder >= RENDER_ORDER.ADDITIVE_ENERGY_FX, `${label} shield dome renderOrder >= 11`);
    }
  }

  for (const bg of [...boa.eyeBeams, goliath.beamGroup]) {
    const [core, halo] = bg.children;
    assert.equal(core.material.transparent, false);
    assert.equal(core.material.depthWrite, true);
    assert.equal(halo.material.transparent, true);
    assert.equal(halo.material.depthWrite, false);
    assert.equal(halo.material.depthTest, true);
    assert.equal(halo.renderOrder, RENDER_ORDER.ADDITIVE_ENERGY_FX);
  }
  for (const tele of [...boa.eyeTelegraphs, goliath.beamTelegraphPivot]) {
    assert.equal(tele.children[0].renderOrder, RENDER_ORDER.ADDITIVE_ENERGY_FX);
  }
});

test('Arwing, G-Ring, ringCollectVfx, and S3 sunbeam motes additive layers sit at renderOrder >= 11', () => {
  const { textures } = makeFixture();
  const arwing = createArwingRig(textures);
  assertAdditiveVfxOrder('arwing', arwing.shipRoot);
  assert.equal(arwing.energyShell.mesh.renderOrder, RENDER_ORDER.ADDITIVE_ENERGY_FX);
  assert.equal(arwing.rcsThrusters.mesh.renderOrder, RENDER_ORDER.ADDITIVE_ENERGY_FX);
  assert.equal(arwing.rollVortex.disc.renderOrder, RENDER_ORDER.ADDITIVE_ENERGY_FX);
  assert.equal(arwing.rollVortex.shroud.renderOrder, RENDER_ORDER.ADDITIVE_ENERGY_FX);
  for (const c of arwing.contrails) assert.equal(c.renderOrder, RENDER_ORDER.ADDITIVE_ENERGY_FX);

  const gring = createGRing(false);
  assert.equal(gring.userData.field.renderOrder, RENDER_ORDER.ADDITIVE_ENERGY_FX);

  const scene = new THREE.Scene();
  const collectVfx = createRingCollectVfx(scene);
  const collectAdditives = collectMeshes(scene).filter((m) => m.material?.blending === THREE.AdditiveBlending);
  assert.ok(collectAdditives.length > 0 && collectVfx);
  for (const m of collectAdditives) assert.ok(m.renderOrder >= RENDER_ORDER.ADDITIVE_ENERGY_FX);

  const wildScene = new THREE.Scene();
  createJungleWildlife(wildScene);
  const motes = collectMeshes(wildScene).find((m) => m.name === 's3-jungle-motes');
  assert.ok(motes);
  assert.ok(motes.renderOrder >= RENDER_ORDER.ADDITIVE_ENERGY_FX);
});
