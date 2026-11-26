import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GI_GRID_SPEC,
  GI_Y_LEVELS,
  GI_BIOME_PALETTES,
  float32ToHalf,
  wrapPeriodicZ,
  mapGiRelativeYToIndex,
  resolveBiomePalette,
  buildGiProxyScene,
  bakeGiProbeVolume,
  sampleGiAmbientCubeCpu,
  evaluateAmbientCube,
} from '../src/core/giProbeBaker.js';

function decodeHalf(h) {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * Math.pow(2, -14) * (m / 1024);
  if (e === 31) return m ? NaN : s * Infinity;
  return s * Math.pow(2, e - 15) * (1 + m / 1024);
}

test('float32ToHalf encodes normal, subnormal, zero, overflow, and non-finite IEEE-754 values', () => {
  assert.equal(decodeHalf(float32ToHalf(0)), 0);
  assert.ok(Math.abs(decodeHalf(float32ToHalf(1.0)) - 1.0) < 1e-4);
  assert.ok(Math.abs(decodeHalf(float32ToHalf(0.5)) - 0.5) < 1e-4);
  assert.ok(Math.abs(decodeHalf(float32ToHalf(2.75)) - 2.75) < 5e-3);
  assert.ok(Math.abs(decodeHalf(float32ToHalf(-1.25)) + 1.25) < 5e-3);
  assert.ok(decodeHalf(float32ToHalf(1e-5)) >= 0);
  assert.equal(float32ToHalf(1e-9), 0);
  assert.equal(float32ToHalf(100000), 0x7bff);
  assert.equal(float32ToHalf(Infinity), 0x7c00);
  assert.equal(float32ToHalf(-Infinity), 0xfc00);
  assert.ok(Number.isNaN(decodeHalf(float32ToHalf(NaN))));
});

test('wrapPeriodicZ and resolveBiomePalette stay deterministic across all 3 sectors', () => {
  assert.equal(wrapPeriodicZ(-310), -310);
  assert.equal(wrapPeriodicZ(45), -310);
  assert.ok(Math.abs(wrapPeriodicZ(-310 - 355) - -310) < 1e-6);
  assert.equal(resolveBiomePalette(1), GI_BIOME_PALETTES.ocean);
  assert.equal(resolveBiomePalette(2), GI_BIOME_PALETTES.canyon);
  assert.equal(resolveBiomePalette(3), GI_BIOME_PALETTES.amazon);
});

test('buildGiProxyScene builds hollow underpass boxes, seam ghosts, and L2 static emissives', () => {
  const s1 = buildGiProxyScene([
    { kind: 'oilrig', x: 0, y: 0, z: -302, scale: 1.32 },
    { kind: 'bastion', x: -34, y: 0, z: -48, scale: 1.35 },
    { kind: 'seastack', x: 36, y: 0, z: -25, scale: 1.38, radius: 5, height: 20 },
    { kind: 'waterfall', x: 0, y: 0, z: -1480, scale: 1 },
    { kind: 'oilrig', x: 0, y: 0, z: -80, scale: 1.32, approachCleared: true },
  ]);
  assert.ok(s1.boxes.length >= 10, 'oilrig deck + 4 legs + bastion + seastack + seam ghosts');
  assert.ok(s1.emissives.length >= 2, 'oilrig emits flare stack + worklight glow');

  const s3 = buildGiProxyScene(
    [
      { kind: 'junglearch', x: 0, y: 14, z: -115, scale: 1 },
      { kind: 'junglebank', x: -30, y: 14, z: -40, scale: 1.3 },
      { kind: 'carbet', x: 21, y: 14, z: -40, scale: 1.2 },
      { kind: 'islet', x: 16, y: 14, z: -58, scale: 1.18 },
    ],
    { periodic: true, waterY: 14 }
  );
  assert.ok(s3.boxes.length >= 7);
  assert.ok(s3.emissives.length >= 1, 'carbet emits warm amber lantern');
});

test('bakeGiProbeVolume S2 canyon captures bridge darkening and red cliff lateral bounce within budget', () => {
  const slots = [
    { kind: 'bridge', x: 0, y: 0, z: -110, scale: 1 },
    { kind: 'canyoncliff', x: -34, y: 0, z: -180, scale: 1.45, height: 32 },
    { kind: 'butte', x: 24, y: 0, z: -60, scale: 1.38, radius: 4.5, height: 23 },
  ];
  const t0 = performance.now();
  const res = bakeGiProbeVolume({ level: 2, periodic: true, waterY: 0, slots });
  const ms = performance.now() - t0;

  assert.equal(res.probeCount, 384);
  assert.equal(res.vramBytes, 18432, 'exact 18.0 KiB RGBA16F Data3DTexture (32x4x18)');
  assert.ok(ms < 250, `CPU bake took ${ms.toFixed(2)}ms`);
  assert.equal(mapGiRelativeYToIndex(GI_Y_LEVELS[0]), 0);
  assert.equal(mapGiRelativeYToIndex(GI_Y_LEVELS[1]), 1);
  assert.equal(mapGiRelativeYToIndex(GI_Y_LEVELS[2]), 2);

  // Under bridge (z=-110, y=9.5 mid-layer strictly below 14.5m deck) must have lower +Y sky irradiance & skyVis than open sky
  const underBridge = sampleGiAmbientCubeCpu(res.floatData, 0, 9.5, -110, {
    scrollZ: 0,
    waterY: 0,
    periodic: true,
  });
  const openSky = sampleGiAmbientCubeCpu(res.floatData, 0, 19.5, -200, { scrollZ: 0, waterY: 0, periodic: true });
  const upUnder = evaluateAmbientCube(underBridge, 0, 1, 0);
  const upOpen = evaluateAmbientCube(openSky, 0, 1, 0);
  assert.ok(upUnder[3] < upOpen[3] - 0.2, `under-bridge skyVis ${upUnder[3]} < open ${upOpen[3]}`);
  assert.ok(upUnder[2] < upOpen[2] * 0.78, `under-bridge +Y blue ${upUnder[2]} < open ${upOpen[2]}`);

  // Near left red cliff (x=-22, z=-180): -X face should have warmer R/B ratio than open sky
  const nearCliff = sampleGiAmbientCubeCpu(res.floatData, -22, 6.0, -180, {
    scrollZ: 0,
    waterY: 0,
    periodic: true,
  });
  const leftBounce = evaluateAmbientCube(nearCliff, -1, 0, 0);
  assert.ok(leftBounce[0] > leftBounce[2], `canyon cliff bounce R (${leftBounce[0]}) > B (${leftBounce[2]})`);

  // Verify non-periodic arena sampling path + extraBoxes (boss hull)
  const arena = bakeGiProbeVolume({
    level: 1,
    periodic: false,
    waterY: 0,
    slots: [{ kind: 'oilrig', x: 0, y: 0, z: -40, scale: 1.32 }],
    extraBoxes: [{ minX: -10, maxX: 10, minY: 0, maxY: 12, minZ: -80, maxZ: -35 }],
  });
  const arenaSample = sampleGiAmbientCubeCpu(arena.floatData, 0, 6.0, -55, { periodic: false });
  const evalDown = evaluateAmbientCube(arenaSample, 0, -1, 0);
  assert.ok(evalDown[2] > evalDown[0] * 0.9, 'S1 ocean downward bounce favors cool blue/cyan');
  assert.equal(GI_GRID_SPEC.nx * GI_GRID_SPEC.ny * GI_GRID_SPEC.nz, 384);
});

test('bakeGiProbeVolume S3 amazon captures lush emerald bank bounce and carbet lantern glow (L2)', () => {
  const slots = [
    { kind: 'junglearch', x: 0, y: 14, z: -115, scale: 1 },
    { kind: 'junglebank', x: -30, y: 14, z: -60, scale: 1.3 },
    { kind: 'junglebank', x: 30, y: 14, z: -60, scale: 1.3 },
    { kind: 'carbet', x: 21, y: 14, z: -40, scale: 1.2 },
  ];
  const res = bakeGiProbeVolume({ level: 3, periodic: true, waterY: 14, slots });
  // Probe near river/canopy at plateauY=14 (worldY=18 -> yRel=4)
  const nearCanopy = sampleGiAmbientCubeCpu(res.floatData, -20, 18.0, -60, {
    scrollZ: 0,
    waterY: 14,
    periodic: true,
  });
  const leftGreen = evaluateAmbientCube(nearCanopy, -1, 0, 0);
  assert.ok(
    leftGreen[1] > leftGreen[0] * 0.9,
    `S3 canopy bounce G (${leftGreen[1]}) prominent vs R (${leftGreen[0]})`
  );

  // Compare with and without carbet emissive near (18, 17.5, -40)
  const noCarbet = bakeGiProbeVolume({ level: 3, periodic: true, waterY: 14, slots: slots.slice(0, 3) });
  const withLantern = evaluateAmbientCube(
    sampleGiAmbientCubeCpu(res.floatData, 18, 17.5, -40, { scrollZ: 0, waterY: 14, periodic: true }),
    1,
    0,
    0
  );
  const withoutLantern = evaluateAmbientCube(
    sampleGiAmbientCubeCpu(noCarbet.floatData, 18, 17.5, -40, { scrollZ: 0, waterY: 14, periodic: true }),
    1,
    0,
    0
  );
  assert.ok(withLantern[0] > withoutLantern[0] + 0.05, 'L2 carbet amber lantern boosts warm +X irradiance');
});

import * as THREE from 'three';
import {
  SHARED_GI_UNIFORMS,
  GI_FRAG_PARS,
  bindGiUniforms,
  resolveGiSpec,
  syncGiUniforms,
  createGiProbeSystem,
} from '../src/graphics/giProbes.js';

test('giProbes WebGL2 system manages Data3DTexture, CPU Arwing cube, debug lattice, and sector bakes', () => {
  const scene = new THREE.Scene();
  const sys = createGiProbeSystem(scene, { preset: 'HIGH', giMode: 2, giIntensity: 1.0 });
  assert.equal(sys.volumeTex.isData3DTexture, true);
  assert.equal(sys.volumeTex.image.width, 32);
  assert.equal(sys.volumeTex.image.height, 4);
  assert.equal(sys.volumeTex.image.depth, 18);
  assert.equal(sys.debugLattice.visible, false);

  const u = {};
  bindGiUniforms(u);
  assert.equal(u.uGiVolume, SHARED_GI_UNIFORMS.uGiVolume);
  assert.equal(resolveGiSpec({ preset: 'MOBILE' }).mode, 1);
  assert.equal(resolveGiSpec({ preset: 'HIGH' }).mode, 2);
  assert.equal(resolveGiSpec({ giMode: 0, giIntensity: 1.0 }).enabled, false);

  const mkSlot = (kind, x, y, z, scale = 1) => {
    const mesh = new THREE.Object3D();
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(scale);
    mesh.userData = { height: 24, radius: 4.5 };
    return {
      kind,
      mesh,
      prevPos: new THREE.Vector3(x, y, z),
      currPos: new THREE.Vector3(x, y, z),
      approachCleared: false,
    };
  };
  const s1 = [mkSlot('oilrig', 0, 0, -72, 1.32), mkSlot('bastion', -34, 0, -48, 1.35)];
  const s2 = [mkSlot('bridge', 0, 0, -110, 1), mkSlot('canyoncliff', -38, 0, -90, 1.45)];
  sys.registerSectorScenery(1, s1);
  sys.registerSectorScenery(2, s2);

  const arwing = { shipRoot: { position: new THREE.Vector3(0, 6.0, 0) } };
  sys.update({
    state: {
      level: 1,
      plateauY: 0,
      biomeMix: 0,
      jungleMix: 0,
      prevWorldScrollZ: 100,
      worldScrollZ: 100,
      fsm: { activePhase: 1 },
    },
    arwing,
    alpha: 1,
  });
  const st = sys.getStats();
  assert.equal(st.bakesTotal, 1);
  assert.equal(st.activeLevel, 1);
  assert.equal(st.vramBytes, 18432);

  // Second frame same sector -> 0 extra bakes, monotonic scrollDeltaZ tracks worldScrollZ even during bossApproachActive
  sys.update({
    state: {
      level: 1,
      plateauY: 0,
      biomeMix: 0,
      jungleMix: 0,
      prevWorldScrollZ: 100,
      worldScrollZ: 110,
      bossApproachActive: true,
      fsm: { activePhase: 2 },
    },
    arwing,
    alpha: 0.5,
  });
  assert.equal(sys.getStats().bakesTotal, 1);
  assert.equal(sys.getStats().periodic, true);
  assert.equal(sys.getStats().scrollDeltaZ, 5);

  // Switch to S2 Boss Arena + toggle debug lattice mode 2
  sys.setDebugMode(2);
  assert.equal(sys.getDebugMode(), 2);
  sys.update({
    state: { level: 2, plateauY: 0, biomeMix: 1, jungleMix: 0, fsm: { activePhase: 2 } },
    arwing,
    alpha: 1,
  });
  assert.equal(sys.getStats().bakesTotal, 2);
  assert.equal(sys.getStats().periodic, false);
  assert.equal(sys.debugLattice.visible, true);

  const sample = sys.sampleWorldPoint(0, 6, -50, 0, 1, 0);
  assert.ok(sample.r >= 0 && sample.g >= 0 && sample.b >= 0 && sample.skyVis > 0);

  sys.setDebugMode(0);
  assert.equal(sys.debugLattice.visible, false);
  syncGiUniforms({ giMode: 1, giIntensity: 0.8 }, 1);
  assert.equal(SHARED_GI_UNIFORMS.uGiGridFlags.value.y, 1);
  sys.syncSettings({ giMode: 2, giIntensity: 1.0 });
  sys.setDebugMode(0);
  sys.resetState();
  sys.update({ state: null });
  sys.setDebugMode();
  sys.registerSectorScenery(3, [null, { kind: 'waterfall', mesh: new THREE.Object3D() }]);
  sys.update({
    state: { level: 3, plateauY: 14, biomeMix: 0, jungleMix: 1, fsm: { activePhase: 1 } },
    arwing: null,
  });
  sys.setDebugMode(2);
  sys.update({
    state: { level: 1, plateauY: 0, biomeMix: 0, jungleMix: 0, fsm: { activePhase: 1 } },
    arwing,
    alpha: 1,
  });
  assert.equal(sys.debugLattice.visible, true);
  sys.setDebugMode(0);
  sys.update({
    state: { level: 1, plateauY: 0, biomeMix: 0, jungleMix: 0, fsm: { activePhase: 2 } },
    arwing,
    alpha: 1,
  });
  assert.ok(sys.getStats().bakesTotal >= 3);
  assert.equal(resolveGiSpec({ preset: 'PERFORMANCE' }).mode, 1);
  assert.equal(resolveGiSpec(null).mode, 2);
});

test('syncGiUniforms provides continuous classic-to-GI blend [0..1] + overdrive [1..1.5] with zero pop at 0.05', () => {
  // Mode Off forces mix=0 regardless of intensity
  const off = syncGiUniforms({ giMode: 0, giIntensity: 1.25 }, 0);
  assert.equal(off.enabled, false);
  assert.equal(SHARED_GI_UNIFORMS.uGiParams.value.x, 0.0);
  assert.equal(SHARED_GI_UNIFORMS.uGiParams.value.y, 1.25);

  // Intensity 0 -> mix=0, gain=1
  syncGiUniforms({ giMode: 2, giIntensity: 0.0 });
  assert.equal(SHARED_GI_UNIFORMS.uGiParams.value.x, 0.0);
  assert.equal(SHARED_GI_UNIFORMS.uGiParams.value.y, 1.0);

  // Lowest non-zero slider step (0.05) -> 5% GI blend at 1.0x radiance (never crushes indirect light to 5%)
  syncGiUniforms({ giMode: 2, giIntensity: 0.05 });
  assert.ok(Math.abs(SHARED_GI_UNIFORMS.uGiParams.value.x - 0.05) < 1e-6);
  assert.equal(SHARED_GI_UNIFORMS.uGiParams.value.y, 1.0);

  // Midpoint (0.50) -> 50% classic + 50% GI
  syncGiUniforms({ giMode: 2, giIntensity: 0.5 });
  assert.ok(Math.abs(SHARED_GI_UNIFORMS.uGiParams.value.x - 0.5) < 1e-6);
  assert.equal(SHARED_GI_UNIFORMS.uGiParams.value.y, 1.0);

  // Default (1.00) -> 100% GI at 1.0x radiance
  syncGiUniforms({ giMode: 2, giIntensity: 1.0 });
  assert.equal(SHARED_GI_UNIFORMS.uGiParams.value.x, 1.0);
  assert.equal(SHARED_GI_UNIFORMS.uGiParams.value.y, 1.0);

  // Overdrive (1.50) -> 100% GI at 1.5x bounce boost
  syncGiUniforms({ giMode: 2, giIntensity: 1.5 });
  assert.equal(SHARED_GI_UNIFORMS.uGiParams.value.x, 1.0);
  assert.equal(SHARED_GI_UNIFORMS.uGiParams.value.y, 1.5);

  // GPU non-periodic Z formula clamps to [0.5/32, 31.5/32] matching CPU baker texel centers
  assert.ok(GI_FRAG_PARS.includes('clamp(zNorm, 0.5 / 32.0, 31.5 / 32.0)'));
  syncGiUniforms({ giMode: 2, giIntensity: 1.0 }, 0);
});
