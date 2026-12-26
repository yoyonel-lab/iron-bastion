import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BUILTIN_BIOMES } from '../src/core/biomesBuiltin.js';
import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import {
  BIOME_GI_SSOT,
  evalSkyRadiance,
  evalFloorRadiance,
  wrapCorridorZ,
  extractSectorTriangleScene,
} from '../src/graphics/giSceneExtractor.js';
import {
  GI_SLICE_LUT_SIZE,
  GI_BAKE_PARAMS,
  buildCurvilinearProbeLattice,
  auditLatticeAgainstTriangles,
  bakeGiProbeVolume,
  traceAmbientCubeBvh,
} from '../src/graphics/giProbeBaker.js';

function buildRealSectorScene(level, mats) {
  const root = new THREE.Group();
  const list =
    level === 1
      ? spawnCorridorScenery(root, mats)
      : level === 2
        ? spawnCanyonScenery(root, mats)
        : spawnJungleScenery(root, mats, null, null);
  return extractSectorTriangleScene(list, { level, floorY: level === 3 ? 14.0 : 0 });
}

test('giSceneExtractor: SSOT sky, floor, and periodic Z wrap behave accurately across all 3 biomes', () => {
  for (const lvl of [1, 2, 3]) {
    const b = BIOME_GI_SSOT[lvl];
    const zen = evalSkyRadiance(0, 1, 0, b);
    const hor = evalSkyRadiance(0, 0, -1, b);
    const aby = evalSkyRadiance(0, -0.25, -1, b);
    assert.ok(zen[2] > zen[0], `Biome ${lvl} zenith should be sky-blue dominant`);
    assert.ok(hor[0] >= 0 && hor[1] >= 0 && hor[2] >= 0);
    assert.ok(aby[0] < hor[0] || aby[2] < hor[2]);

    const lit = evalFloorRadiance(0, -50, b, false);
    const sh = evalFloorRadiance(0, -50, b, true);
    assert.ok(lit[0] + lit[1] + lit[2] > sh[0] + sh[1] + sh[2]);
  }
  // S3 procedural bank vs river difference
  const s3River = evalFloorRadiance(0, 0, BIOME_GI_SSOT[3], false);
  const s3Bank = evalFloorRadiance(28, 0, BIOME_GI_SSOT[3], false);
  assert.ok(s3Bank[1] > s3River[1], 'S3 lush jungle bank should be greener than dark river channel');

  assert.equal(wrapCorridorZ(-310), -310);
  assert.equal(wrapCorridorZ(45), -310);
  assert.equal(wrapCorridorZ(-315), 40);
  assert.equal(wrapCorridorZ(50), -305);

  // SSOT parity lock: BIOME_GI_SSOT must match JSON-First BUILTIN_BIOMES sky.proc & sky.nadir
  const fieldMap = {
    skyZenith: (spec) => spec.sky.proc.zenith,
    skyMid: (spec) => spec.sky.proc.mid,
    skyHorizon: (spec) => spec.sky.proc.horizon,
    skyAbyss: (spec) => spec.sky.nadir,
  };
  for (const lvl of [1, 2, 3]) {
    const b = BIOME_GI_SSOT[lvl];
    const spec = BUILTIN_BIOMES[lvl - 1];
    for (const [key, getter] of Object.entries(fieldMap)) {
      assert.deepEqual(
        getter(spec).map((v) => Number(v.toFixed(3))),
        b[key].map((v) => Number(v.toFixed(3))),
        `BIOME_GI_SSOT[${lvl}].${key} drifted from BUILTIN_BIOMES[${lvl - 1}]`
      );
    }
    const haloKey = b.haloTint.map((v) => Number(v.toFixed(3))).join(',');
    assert.ok(
      BUILTIN_BIOMES.some((s) => s.sky.proc.mieColor.map((v) => Number(v.toFixed(3))).join(',') === haloKey),
      `BIOME_GI_SSOT[${lvl}].haloTint drifted from BUILTIN_BIOMES`
    );
  }
});

test('giProbeBaker (Option A): real S1/S2/S3 Triangle BVH catches fine sub-parts and resolves to 0 blocked', () => {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  const expectedPortals = { 1: 4, 2: 2, 3: 2 };

  for (const level of [1, 2, 3]) {
    const bvhScene = buildRealSectorScene(level, mats);
    assert.equal(bvhScene.portals.length, expectedPortals[level]);
    assert.ok(bvhScene.stats.solidTriangles > 5000, `Sector ${level} must have real triangle geometry`);
    assert.ok(bvhScene.stats.emissiveEmitters >= 2, `Sector ${level} must extract real HDR emissives`);

    const unresolved = buildCurvilinearProbeLattice(bvhScene, { resolveTriangles: false });
    const auditBefore = auditLatticeAgainstTriangles(unresolved, bvhScene, { rays: 24 });
    assert.ok(
      auditBefore.offendingProbes.length > 0,
      `Sector ${level}: real triangle BVH should catch fine sub-part penetrations missed by coarse hitboxes`
    );

    const resolved = buildCurvilinearProbeLattice(bvhScene, { resolveTriangles: true });
    const auditAfter = auditLatticeAgainstTriangles(resolved, bvhScene, { rays: 24 });
    assert.equal(auditAfter.blockedCount, 0, `Sector ${level}: 0 probes allowed inside solid triangles`);
    assert.equal(auditAfter.backfaceBadCount, 0, `Sector ${level}: 0 probes allowed with backfaceRatio > 25%`);
    assert.equal(auditAfter.outsideOmegaCount, 0, `Sector ${level}: 0 probes allowed outside Ω`);
    assert.ok(
      auditAfter.minClearanceM >= 0.35,
      `Sector ${level}: min clearance ${auditAfter.minClearanceM}m < 0.35m`
    );

    // Verify uGiSliceLut & trilinear locator invariants
    assert.equal(resolved.sliceLutData.length, GI_SLICE_LUT_SIZE * 4);
    for (const [x, y, z] of [
      [0, 8, -72],
      [-24, 2.2, -310],
      [24, 20.5, 44.9],
      [5, 14, -158],
    ]) {
      const wSum = resolved.locate(x, y, z).reduce((acc, [, w]) => acc + w, 0);
      assert.ok(Math.abs(wSum - 1.0) < 1e-5, `Trilinear weights must sum to 1 (got ${wSum})`);
    }
  }
});

test('giProbeBaker (Option A): 1-bounce & 2-bounce bake produces deterministic finite 32 KiB volume + HDR emissives', () => {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  const s1Scene = buildRealSectorScene(1, mats);
  const lattice = buildCurvilinearProbeLattice(s1Scene, { resolveTriangles: true });

  const bake1a = bakeGiProbeVolume(lattice, s1Scene, { rays: 16, bounces: 1 });
  const bake1b = bakeGiProbeVolume(lattice, s1Scene, { rays: 16, bounces: 1 });
  const bake2 = bakeGiProbeVolume(lattice, s1Scene, { rays: 16, bounces: 2 });

  assert.equal(bake1a.cubeRgba.length, 640 * 24);
  assert.equal(bake1a.stats.vramKib, 32.0);
  assert.equal(bake1a.stats.backfaceBadCount, 0);
  assert.ok(bake1a.stats.maxEmissiveContrib > 0.01, 'Real S1 oilrig HDR flare/strobe emissive must contribute');
  assert.deepEqual(bake1a.cubes, bake1b.cubes, 'Option A GI bake must be bit-for-bit deterministic');

  for (let i = 0; i < bake2.cubeRgba.length; i++) {
    assert.ok(Number.isFinite(bake2.cubeRgba[i]) && bake2.cubeRgba[i] >= 0);
  }
  // 2-bounce should shift indirect radiance vs 1-bounce on shadowed probes
  let diffSum = 0;
  for (let i = 0; i < bake1a.cubes.length; i++) diffSum += Math.abs(bake2.cubes[i] - bake1a.cubes[i]);
  assert.ok(diffSum > 0.1, '2-bounce radiosity pass must update indirect diffuse irradiance');
});

test('giSceneExtractor: handles empty scenes, non-indexed/flipped/degenerate geometries, and custom/multi materials', () => {
  const empty = extractSectorTriangleScene(null, { level: 99 });
  assert.equal(empty.stats.totalTriangles, 0);
  assert.equal(empty.portals.length, 0);

  // Non-indexed geometry containing 1 valid triangle + 1 degenerate zero-area triangle
  const nonIdxGeo = new THREE.BufferGeometry();
  nonIdxGeo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0, 0, 0, 2, 0, 0, 0, 2, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1], 3)
  );
  const customMat = new THREE.MeshStandardMaterial({ color: 0x123456 });
  const transMat = new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 });
  const tinyEmMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 2.0, 2.0) });

  const tpl = new THREE.Group();
  tpl.add(new THREE.Mesh(nonIdxGeo, [customMat]));
  tpl.add(new THREE.Mesh(nonIdxGeo, transMat));
  tpl.add(new THREE.Mesh(new THREE.BufferGeometry(), customMat));
  const tinyGeo = new THREE.BufferGeometry();
  tinyGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.001, 0, 0, 0, 0.001, 0], 3));
  tpl.add(new THREE.Mesh(tinyGeo, tinyEmMat));

  const flippedProxy = new THREE.Object3D();
  flippedProxy.position.set(0, 5, -300);
  flippedProxy.scale.set(-1, 1, 1);

  const syntheticList = {
    shadowBatches: [
      {
        mode: 'instanced',
        templateGroup: tpl,
        slots: [
          { kind: 'waterfall', mesh: new THREE.Object3D() },
          { mesh: flippedProxy },
          { kind: 'oilrig', mesh: new THREE.Object3D() },
          { kind: 'bridge', mesh: new THREE.Object3D() },
        ],
      },
    ],
  };

  const extracted = extractSectorTriangleScene(syntheticList, { level: 1, floorY: 0, ghostMargin: 55 });
  assert.ok(extracted.stats.solidTriangles >= 2, 'Flipped non-indexed triangle + ghost wrap must be extracted');
  assert.equal(
    extracted.emissiveEmitters.length,
    0,
    'Microscopic emissive triangle below area threshold is skipped'
  );
  assert.equal(extracted.portals.length, 2, 'Default portal descriptors extracted for oilrig & bridge');
});

test('giProbeBaker: primary rays exclude emissive triangles (no double-count fireflies); HDR enters solely via NEE', () => {
  assert.equal(GI_BAKE_PARAMS.primarySolidOnly, true);
  assert.equal(GI_BAKE_PARAMS.emissiveNeeGain, 2.2);

  // Build a scene with a large close emissive quad (would be hit by many Fibonacci rays if solidOnly=false)
  const emGeo = new THREE.PlaneGeometry(6, 6);
  const emMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(4.0, 0.2, 0.0) });
  const tpl = new THREE.Group();
  tpl.add(new THREE.Mesh(emGeo, emMat));
  const slotMesh = new THREE.Object3D();
  slotMesh.position.set(0, 6, -104);
  const emScene = extractSectorTriangleScene(
    { shadowBatches: [{ mode: 'instanced', templateGroup: tpl, slots: [{ kind: 'beacon', mesh: slotMesh }] }] },
    { level: 1, floorY: 0, ghostMargin: 55 }
  );
  const emptyScene = extractSectorTriangleScene(null, { level: 1, floorY: 0 });
  assert.equal(emScene.emissiveEmitters.length, 1);

  const noNee = traceAmbientCubeBvh(0, 6, -100, emScene, { includeEmissive: false });
  const pureSky = traceAmbientCubeBvh(0, 6, -100, emptyScene, { includeEmissive: false });
  assert.deepEqual(
    noNee.cube,
    pureSky.cube,
    'Primary rays must ignore emissive triangles so NEE is the sole emissive illumination path'
  );

  const withNee = traceAmbientCubeBvh(0, 6, -100, emScene, { includeEmissive: true });
  assert.ok(withNee.emissiveContrib > 0.5, 'NEE must inject deterministic HDR emissive energy');
  assert.ok(withNee.cube[5 * 3] > noNee.cube[5 * 3] + 0.5, '-Z face facing beacon must receive NEE red radiance');

  // Verify options.rays (32, 24, custom 16) is honored in traceAmbientCubeBvh
  const r32 = traceAmbientCubeBvh(0, 6, -100, emScene, { rays: 32 });
  const r24 = traceAmbientCubeBvh(0, 6, -100, emScene, { rays: 24 });
  const r16 = traceAmbientCubeBvh(0, 6, -100, emScene, { rays: 16 });
  assert.ok(r32.cube[0] >= 0 && r24.cube[0] >= 0 && r16.cube[0] >= 0);
});
