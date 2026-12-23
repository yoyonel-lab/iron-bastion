import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  createArwingRig,
  createArwingDebrisGeometries,
  ARWING_PART_INDEX,
  ARWING_NOZZLE_MASK,
} from '../src/entities/ArwingRig.js';
import { spawnCorridorScenery, createSpeedLines } from '../src/entities/scenery.js';
import { buildLoftedHull, mergeColoredGeometry } from '../src/entities/loft.js';

test('createArwingRig builds 3-tier hierarchy, GPU part masking, fracture stubs, and debris geometries', () => {
  const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const rig = createArwingRig({ arwingWhiteMap: tex, arwingBlueMap: tex });

  assert.ok(rig.shipRoot instanceof THREE.Group);
  assert.equal(rig.ailerons.length, 2);
  assert.equal(rig.rudders.length, 2);
  assert.equal(rig.contrails.length, 2);
  assert.ok(rig.rollVortex && rig.rollVortex.disc && rig.rollVortex.shroud);
  assert.equal(rig.rollVortex.discMat.customProgramCacheKey(), 'arwing-roll-vortex-disc-v1');
  assert.equal(rig.rollVortex.shroudMat.customProgramCacheKey(), 'arwing-roll-vortex-shroud-v1');
  assert.ok(rig.reticleNear.parent === rig.shipRoot);
  assert.ok(rig.reticleFar.parent === rig.shipRoot);

  // First 7 children are merged static buckets with aPartId attribute & customDepthMaterial
  for (let i = 0; i < 7; i++) {
    const m = rig.rollSpinPivot.children[i];
    assert.ok(m.isMesh && m.geometry.attributes.aPartId, `bucket ${i} must carry aPartId`);
    assert.ok(m.customDepthMaterial, `bucket ${i} must carry customDepthMaterial`);
    // Exercise shader hooks cleanly
    const sh = {
      uniforms: {},
      vertexShader: '#include <common>\n#include <begin_vertex>\n#include <project_vertex>',
      fragmentShader: '#include <common>\n#include <opaque_fragment>',
    };
    m.material.onBeforeCompile(sh);
    assert.ok(sh.vertexShader.includes('uPartHealth'));
    assert.ok(sh.fragmentShader.includes('vPartHealth'));
    const expectedKey = m.material.isMeshBasicMaterial
      ? 'arwing-part-dmg-v1'
      : m.material.isMeshPhysicalMaterial
        ? 'arwing-part-dmg-v2-explo-v1-phys'
        : m.name === 'arwing_frameMat'
          ? 'arwing-part-dmg-v2-explo-v1-nozzle-v2'
          : 'arwing-part-dmg-v2-explo-v1';
    assert.equal(m.material.customProgramCacheKey(), expectedKey);
    if (m.name === 'arwing_frameMat') assert.ok(sh.fragmentShader.includes('uBoostHeat'));
  }

  // AAA PBR contract: HIGH uses MeshPhysicalMaterial clearcoat + F-22 canopy iridescence; MOBILE falls back to MeshStandard
  const whiteMat = rig.rollSpinPivot.children[0].material;
  const blueMat = rig.rollSpinPivot.children[1].material;
  const canopyMat = rig.rollSpinPivot.children[8].material;
  assert.equal(whiteMat.isMeshPhysicalMaterial, true);
  assert.equal(blueMat.isMeshPhysicalMaterial, true);
  assert.ok(whiteMat.clearcoat > 0.5);
  assert.ok(canopyMat.iridescence > 0.5);
  rig.setQualityPreset('MOBILE');
  assert.equal(whiteMat.clearcoat, 0);
  assert.equal(canopyMat.iridescence, 0);
  rig.setQualityPreset('HIGH');
  assert.ok(whiteMat.clearcoat > 0.5);
  assert.ok(canopyMat.iridescence > 0.5);
  rig.setBoostHeat(0.75);
  assert.equal(rig.triPlumeUniforms.uBoostMix.value, 0.75);
  rig.setMechanicalPbr({ frameNormal: tex, frameOrmh: tex, slateNormal: tex, slateOrmh: tex });
  assert.equal(rig.rollSpinPivot.children[5].material.normalMap, tex);
  assert.equal(rig.rollSpinPivot.children[2].material.normalMap, tex);
  rig.setReflectionDebug(true);
  assert.equal(whiteMat.clearcoat, 0);
  assert.equal(rig.rollSpinPivot.children[5].material.normalMap, null);
  rig.setReflectionDebug(false);
  assert.ok(whiteMat.clearcoat > 0.5);
  assert.equal(rig.rollSpinPivot.children[5].material.normalMap, tex);

  const mobileRig = createArwingRig({ arwingWhiteMap: tex, arwingBlueMap: tex }, { preset: 'MOBILE' });
  const mobileCanopy = mobileRig.rollSpinPivot.children[8].material;
  assert.equal(mobileRig.rollSpinPivot.children[0].material.isMeshPhysicalMaterial, undefined);
  assert.equal(
    mobileRig.rollSpinPivot.children[0].material.customProgramCacheKey(),
    'arwing-part-dmg-v2-explo-v1'
  );
  assert.equal(mobileCanopy.iridescence, 0);
  // Hot upgrade MOBILE -> HIGH recompiles canopy USE_IRIDESCENCE; hull class stays frozen at boot.
  const prevCanopyVer = mobileCanopy.version;
  mobileRig.setQualityPreset('HIGH');
  assert.equal(mobileCanopy.iridescence, 1.0);
  assert.ok(mobileCanopy.version > prevCanopyVer, 'glassMat.needsUpdate must trigger on USE_IRIDESCENCE flip');
  assert.equal(mobileRig.rollSpinPivot.children[0].material.isMeshPhysicalMaterial, undefined);
  const frameGeo = rig.rollSpinPivot.children[5].geometry;
  frameGeo.computeBoundingBox();
  assert.ok(
    frameGeo.boundingBox.max.z >= ARWING_NOZZLE_MASK.Z_MAX,
    'frameMat merged geometry must cover ARWING_NOZZLE_MASK.Z_MAX'
  );
  const depthSh = { uniforms: {}, vertexShader: '#include <common>\n#include <project_vertex>' };
  rig.rollSpinPivot.children[0].customDepthMaterial.onBeforeCompile(depthSh);
  assert.ok(depthSh.vertexShader.includes('uPartHealth'));
  assert.equal(rig.rollSpinPivot.children[0].customDepthMaterial.customProgramCacheKey(), 'arwing-part-depth-v1');

  // syncDamageVisuals hides detached wingtip, enables only root-most fracture stub, and restores cleanly
  rig.syncDamageVisuals(null);
  assert.equal(rig.partHealthArr[ARWING_PART_INDEX.wing_tip_r], 1);
  assert.equal(rig.fractureStubs.wing_tip_r.visible, false);

  rig.syncDamageVisuals({
    parts: {
      core: { hp: 100, maxHp: 100, detached: false },
      gdiff_l: { hp: 0, maxHp: 54, detached: true },
      gdiff_r: { hp: 54, maxHp: 54, detached: false },
      wing_inner_l: { hp: 0, maxHp: 38, detached: true },
      wing_inner_r: { hp: 19, maxHp: 38, detached: false },
      wing_tip_l: { hp: 0, maxHp: 22, detached: true },
      wing_tip_r: { hp: 0, maxHp: 22, detached: true },
    },
  });
  assert.equal(rig.partHealthArr[ARWING_PART_INDEX.wing_tip_r], -1);
  assert.equal(rig.partHealthArr[ARWING_PART_INDEX.wing_inner_r], 0.5);
  assert.equal(rig.contrails[1].visible, false);
  assert.equal(rig.rudders[0].visible, false);
  assert.equal(rig.ailerons[0].visible, false);
  assert.equal(rig.fractureStubs.gdiff_l.visible, true);
  assert.equal(rig.fractureStubs.wing_inner_l.visible, false, 'child stub hidden when parent detached');
  assert.equal(rig.fractureStubs.wing_tip_r.visible, true);

  const debrisGeos = createArwingDebrisGeometries(0.68);
  for (const id of ['gdiff_l', 'gdiff_r', 'wing_inner_l', 'wing_inner_r', 'wing_tip_l', 'wing_tip_r']) {
    assert.ok(debrisGeos[id]?.attributes?.color, `debris ${id} must have vertex colors`);
  }
  const colored = mergeColoredGeometry([[new THREE.BoxGeometry(1, 1, 1), 0xff0000, [1, 2, 3], [0.1, 0.2, 0.3]]]);
  assert.ok(colored.attributes.color.count > 0);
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
  assert.equal(speedLines.lines.geometry.attributes.position.count, 32 * 2);
  assert.equal(speedLines.lines.geometry.attributes.aStreakMeta.count, 32 * 2);
  assert.equal('seeds' in speedLines, false);
  assert.equal('lastScrollZ' in speedLines, false);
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
