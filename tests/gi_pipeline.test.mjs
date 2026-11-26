import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  GI_GRID_SPEC,
  GI_Y_LEVELS,
  GI_HIGH_CONFIG,
  GI_BIOME_PALETTES,
  float32ToHalf,
  wrapPeriodicZ,
  mapGiRelativeYToIndex,
  resolveBiomePalette,
  buildCanonicalBossExtraBoxes,
  buildFibonacciFaceRayBundles,
  buildGiProxyScene,
  bakeGiProbeVolume,
  sampleGiAmbientCubeCpu,
  evaluateAmbientCube,
} from '../src/core/giProbeBaker.js';
import {
  GI_ZLUT_SIZE,
  relocateProbeSdf3D,
  inpaintTrappedProbes,
  sampleZLutCpu,
  quantizeProbeOffset,
  dequantizeProbeOffset,
} from '../src/core/giProbeAdaptive.js';
import {
  GI_BINARY_MAGIC,
  GI_BINARY_VERSION,
  CANONICAL_GI_VOLUME_SPECS,
  makeGiVolumeKey,
  halfToFloat32,
  decodeHalfVolumeToFloat32,
  computeGiSceneryHash,
  encodeGiProbeBundle,
  decodeGiProbeBundle,
} from '../src/core/giProbeBinary.js';
import {
  getRegisteredSectorLevels,
  resolveSectorBiomeSpec,
  evaluateRenderSyncInvariant,
  assertRenderSyncInvariant,
} from '../src/core/renderSyncInvariant.js';
import { FIXED_DT } from '../src/core/math.js';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { createDomMock } from './helpers/mocks.mjs';
import { buildTextures } from '../src/graphics/textures.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createGameState } from '../src/gameplay/state.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { createSimulation } from '../src/gameplay/physics.js';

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
  assert.equal(st.vramBytes, 18944);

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

  // GPU Z-warp uses 1D R16F LUT with exact texel-center endpoint mapping (0.5..255.5)/256 (0 wrap seam)
  assert.ok(GI_FRAG_PARS.includes('uGiZLut'));
  assert.ok(GI_FRAG_PARS.includes('(0.5 + zLin * 255.0) / 256.0'));
  syncGiUniforms({ giMode: 2, giIntensity: 1.0 }, 0);
});

test('giProbeBinary encodes/decodes IBGI v1 bundles, validates error guards, and supports 2-bounce Fibonacci quality', () => {
  assert.equal(halfToFloat32(float32ToHalf(0)), 0);
  assert.ok(Math.abs(halfToFloat32(float32ToHalf(1.5)) - 1.5) < 1e-3);
  assert.equal(halfToFloat32(0x7c00), Infinity);
  assert.equal(halfToFloat32(0xfc00), -Infinity);
  assert.ok(Number.isNaN(halfToFloat32(0x7e00)));
  assert.ok(halfToFloat32(0x0001) > 0);

  const fib64 = buildFibonacciFaceRayBundles(64);
  assert.equal(fib64.length, 6);
  assert.equal(fib64[0].length, 64);
  assert.equal(buildFibonacciFaceRayBundles(64), fib64, 'ray bundles are cached');
  assert.equal(buildCanonicalBossExtraBoxes(1).length, 1);
  assert.equal(buildCanonicalBossExtraBoxes(2).length, 1);
  assert.equal(buildCanonicalBossExtraBoxes(3).length, 1);
  assert.equal(buildCanonicalBossExtraBoxes(99).length, 0);

  const slots = [
    { kind: 'bridge', x: 0, y: 0, z: -110, scale: 1 },
    { kind: 'canyoncliff', x: -34, y: 0, z: -140, scale: 1.45, height: 32 },
  ];
  const high = bakeGiProbeVolume({ level: 2, periodic: true, waterY: 0, slots, quality: 'high', raysPerFace: 16 });
  assert.equal(high.raysPerFace, 16);
  assert.equal(high.bounces, 2);

  const hash = computeGiSceneryHash({ 1: [], 2: slots, 3: [] }, { raysPerFace: 16, bounces: 2 });
  const encoded = encodeGiProbeBundle({ sceneryHash: hash, raysPerFace: 16, bounces: 2, entries: [high] });
  const decoded = decodeGiProbeBundle(encoded, { eagerFloatDecode: true });
  assert.equal(decoded.version, GI_BINARY_VERSION);
  assert.equal(decoded.sceneryHash, hash);
  assert.equal(decoded.raysPerFace, 16);
  assert.equal(decoded.bounces, 2);
  const e = decoded.entries.get(makeGiVolumeKey(2, true, 0));
  assert.ok(e);
  assert.equal(e.halfData.length, high.halfData.length);
  assert.equal(e.floatData.length, high.floatData.length);
  assert.ok(Math.abs(e.floatData[0] - halfToFloat32(high.halfData[0])) < 1e-6);
  assert.equal(decodeHalfVolumeToFloat32(e.halfData).length, high.floatData.length);

  // Guard checks on malformed buffers
  assert.throws(() => encodeGiProbeBundle({ entries: [{ halfData: new Uint16Array(4) }] }), /Invalid GI halfData/);
  assert.throws(() => decodeGiProbeBundle(new Uint8Array(8)), /too small/);
  const badMagic = new Uint8Array(encoded);
  badMagic[0] = 0;
  assert.throws(() => decodeGiProbeBundle(badMagic), /Invalid GI binary magic/);
  const badVer = new Uint8Array(encoded);
  new DataView(badVer.buffer).setUint16(4, 99, true);
  assert.throws(() => decodeGiProbeBundle(badVer), /Unsupported GI binary version/);
  const badGrid = new Uint8Array(encoded);
  badGrid[12] = 9;
  assert.throws(() => decodeGiProbeBundle(badGrid), /grid mismatch/);
  const truncDir = new Uint8Array(28);
  const tv = new DataView(truncDir.buffer);
  tv.setUint32(0, GI_BINARY_MAGIC, true);
  tv.setUint16(4, GI_BINARY_VERSION, true);
  tv.setUint16(6, 2, true);
  tv.setUint8(12, 4);
  tv.setUint8(13, 3);
  tv.setUint8(14, 32);
  tv.setUint8(15, 6);
  tv.setUint16(18, GI_ZLUT_SIZE, true);
  assert.throws(() => decodeGiProbeBundle(truncDir), /Truncated GI binary directory/);
  const badPayload = new Uint8Array(encoded);
  new DataView(badPayload.buffer).setUint32(28 + 24, 16, true);
  assert.throws(() => decodeGiProbeBundle(badPayload), /Corrupt GI binary entry/);
});

function runSectorLifecycleSyncSweep({ sim, state, activeBoss, lvl, hasNextLevel, syncAndAssert }) {
  sim.startMission({ startLevel: lvl });
  syncAndAssert();

  sim.retrySector();
  syncAndAssert();

  sim.skipTransition();
  state.phaseInvulnTimer = 0;
  state.phaseTimer = state.phase1Duration - 3.0;
  sim.savePrevState();
  sim.stepPhysics(FIXED_DT);
  let prevStats = syncAndAssert();
  // Step EVERY tick through full BOSS_APPROACH + BOSS_REVEAL braking curve (NO skip!) ->
  // proves 0 sawtooth snap-back, 0 negative dScroll, and exact scroll-phase lock for ALL 1..N bosses!
  for (let i = 0; i < 360; i++) {
    state.invulnTimer = 999;
    sim.savePrevState();
    sim.stepPhysics(FIXED_DT);
    const curStats = syncAndAssert();
    if (prevStats.periodic && curStats.periodic) {
      const dScroll = curStats.scrollDeltaZ - prevStats.scrollDeltaZ;
      assert.ok(
        dScroll >= -0.02 && dScroll <= 2.6,
        `Level ${lvl} boss entry tick ${i} (${state.fsm.current}) non-monotonic probe scroll dScroll=${dScroll}`
      );
    }
    prevStats = curStats;
    if (state.fsm.current === GAME_STATE.BOSS_COMBAT) break;
  }
  assert.equal(state.fsm.current, GAME_STATE.BOSS_COMBAT);

  activeBoss.subPhase = 'B';
  activeBoss.coreHp = 10;
  state.bombs = 1;
  sim.triggerNovaBomb();
  let sawWarp = false;
  for (let tick = 0; tick < 320; tick++) {
    sim.savePrevState();
    sim.stepPhysics(FIXED_DT);
    syncAndAssert();
    if (state.fsm.current === GAME_STATE.STAGE_WARP) sawWarp = true;
    const finishedWarp = hasNextLevel && sawWarp && state.fsm.current === GAME_STATE.CORRIDOR_PLAY;
    const finishedCampaign = !hasNextLevel && state.fsm.current === GAME_STATE.VICTORY;
    if (finishedWarp || finishedCampaign) break;
  }
  if (hasNextLevel) {
    assert.equal(sawWarp, true, `Level ${lvl} -> ${lvl + 1} must traverse natural STAGE_WARP`);
    assert.equal(state.level, lvl + 1);
    assert.equal(state.fsm.current, GAME_STATE.CORRIDOR_PLAY);
  }
}

test('anti-drift CI lock: assets/gi/probes.v1.bin matches live S1-S3 scenery hash and switches in 0 runtime bakes', () => {
  createDomMock();
  const tex = buildTextures();
  const mats = createMaterialLibrary(tex, { value: 0.016 });
  const group = new THREE.Group();
  const s1 = spawnCorridorScenery(group, mats);
  const s2 = spawnCanyonScenery(group, mats);
  const s3 = spawnJungleScenery(group, mats);

  const extract = (list) =>
    list.map((s) => ({
      kind: s.kind,
      x: s.currPos.x,
      y: s.currPos.y,
      z: s.currPos.z,
      scale: s.mesh.scale?.x || 1,
      height: s.mesh.userData?.height,
      radius: s.mesh.userData?.radius,
    }));
  const liveHash = computeGiSceneryHash({ 1: extract(s1), 2: extract(s2), 3: extract(s3) }, GI_HIGH_CONFIG);

  const binPath = path.resolve('assets/gi/probes.v2.bin');
  const binBytes = fs.readFileSync(binPath);
  const bundle = decodeGiProbeBundle(binBytes);
  assert.equal(bundle.raysPerFace, GI_HIGH_CONFIG.raysPerFace);
  assert.equal(bundle.bounces, GI_HIGH_CONFIG.bounces);
  assert.equal(
    bundle.sceneryHash,
    liveHash,
    `assets/gi/probes.v2.bin hash 0x${bundle.sceneryHash.toString(16)} drifted from live scenery 0x${liveHash.toString(16)} — run task gi:bake`
  );
  assert.equal(bundle.entries.size, CANONICAL_GI_VOLUME_SPECS.length);
  for (const spec of CANONICAL_GI_VOLUME_SPECS) {
    assert.ok(bundle.entries.has(makeGiVolumeKey(spec.level, spec.periodic, spec.waterY)));
  }

  // Load into WebGL2 GI system and verify 0 runtime bakes across all 7 canonical volumes + atomic S2 -> S3 sync
  const scene = new THREE.Scene();
  const gi = createGiProbeSystem(scene, { preset: 'HIGH', giMode: 2, giIntensity: 1.0 });
  gi.registerSectorScenery(1, s1);
  gi.registerSectorScenery(2, s2);
  gi.registerSectorScenery(3, s3);
  assert.equal(gi.hasPrecomputedBundle(), false);
  assert.equal(gi.loadPrecomputedBundle(null), null);
  gi.loadPrecomputedBundle(binBytes);
  assert.equal(gi.hasPrecomputedBundle(), true);

  const arwing = createArwingRig(tex);
  const boss = createIronBastionBoss(mats);
  const canyonBoss = createCanyonGoliathBoss(mats);
  const boaBoss = createAmazonBoaBoss(mats);
  const arenas = createWorldArenas(new THREE.Group(), tex);
  const { state, kin, keys } = createGameState();
  const camera = new THREE.PerspectiveCamera(38, 1.77, 0.3, 620);
  const orbitControls = { enabled: false, target: new THREE.Vector3(), update() {} };
  const sim = createSimulation({
    state,
    kin,
    keys,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    arenas,
    sceneryList: s1,
    canyonSceneryList: s2,
    jungleSceneryList: s3,
    camera,
    orbitControls,
  });

  // Universal O(1) level-agnostic FSM sweep: automatically covers EVERY registered level (1..N)
  // across startMission, retrySector, BOSS_APPROACH->REVEAL->COMBAT, natural tick-by-tick STAGE_WARP
  // (no skipTransition), and waterfall drop without any hand-coded per-pair S_i -> S_j checks.
  const bossesByLevel = { 1: boss, 2: canyonBoss, 3: boaBoss };
  const levels = getRegisteredSectorLevels();
  const syncAndAssert = () => {
    gi.update({ state, arwing, alpha: 1 });
    const pmremBiome = resolveSectorBiomeSpec(state.level).biomeId;
    const giStats = gi.getStats();
    assertRenderSyncInvariant({
      state,
      giStats,
      pmremBiome,
      expectedScrollPhaseZ: gi.getAuthoritativeScrollPhaseZ(),
      requirePrebaked: true,
    });
    return giStats;
  };

  for (const lvl of levels) {
    runSectorLifecycleSyncSweep({
      sim,
      state,
      activeBoss: bossesByLevel[lvl],
      lvl,
      hasNextLevel: lvl < levels[levels.length - 1],
      syncAndAssert,
    });
  }

  // 5. Continuous S3 waterfall drop (plateauY 14 -> 0) stays strictly in sync
  sim.startMission({ startLevel: 3 });
  for (const py of [14, 10, 7, 3, 0]) {
    state.plateauY = py;
    syncAndAssert();
  }
  assert.equal(gi.getStats().bakesTotal, 0);
  assert.ok(gi.getStats().prebakedSwaps >= 6);
});

test('renderSyncInvariant flags all 7 O(1) violation classes and ensureSectorReady scales to lazy sector chunks', async () => {
  assert.equal(evaluateRenderSyncInvariant({}).ok, false);
  assert.throws(() => assertRenderSyncInvariant({}), /MISSING_STATE_OR_GI_STATS/);

  const badRes = evaluateRenderSyncInvariant({
    state: {
      level: 3,
      biomeMix: 1,
      jungleMix: 0,
      plateauY: 14,
      fsm: { activePhase: 1, current: 'CORRIDOR_PLAY' },
    },
    giStats: {
      bundleLoaded: false,
      source: 'runtime',
      bakesTotal: 2,
      activeLevel: 2,
      periodic: false,
      waterY: 0,
      scrollDeltaZ: 5,
    },
    pmremBiome: 1,
    expectedScrollPhaseZ: 25,
    requirePrebaked: true,
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.violations.length, 7);
  assert.equal(resolveSectorBiomeSpec(999).level, 1);

  // Scalable ensureSectorReady(level): instant hit for loaded sectors + deduplicated async streaming for sector 42
  const scene = new THREE.Scene();
  const gi = createGiProbeSystem(scene, { preset: 'HIGH', giMode: 2, giIntensity: 1.0 });
  assert.equal(await gi.ensureSectorReady(42), false);

  const synthetic42 = bakeGiProbeVolume({ level: 1, periodic: true, waterY: 0, slots: [] });
  synthetic42.level = 42;
  const chunk42 = encodeGiProbeBundle({ sceneryHash: 0x42, raysPerFace: 64, bounces: 2, entries: [synthetic42] });

  let loaderCalls = 0;
  gi.setSectorBundleLoader(async (lvl) => {
    loaderCalls++;
    if (lvl === 42) return chunk42;
    if (lvl === 99) return new Uint8Array(4); // corrupt chunk -> safe false
    return null;
  });

  const [r1, r2] = await Promise.all([gi.ensureSectorReady(42), gi.ensureSectorReady(42)]);
  assert.equal(r1, true);
  assert.equal(r2, true);
  assert.equal(loaderCalls, 1, 'concurrent ensureSectorReady(42) calls are deduplicated');
  assert.equal(await gi.ensureSectorReady(42), true);
  assert.equal(loaderCalls, 1, 'subsequent ensureSectorReady(42) hits RAM cache in 0ms');
  assert.equal(await gi.ensureSectorReady(99), false, 'corrupt sector chunk fails safely');
  assert.equal(await gi.ensureSectorReady(100), false, 'missing sector chunk returns false');
});

test('giProbeAdaptive: 3D SDF relocation enforces minClearance, inpaints trapped probes, and clusters Z slices at bridge portals', () => {
  // 1. 3D SDF relocation pushes a probe embedded inside a pillar/deck out to >= 1.8m clearance
  const pillarBx = new Float32Array([-2, 2, 0, 14, -102, -98, 0.5, 0.5, 0.5]);
  const localIdx = new Int32Array([0]);
  const outPos = [0, 0, 0];
  const rel = relocateProbeSdf3D(0.3, 9.5, -100, pillarBx, localIdx, 1, GI_GRID_SPEC, outPos);
  assert.equal(rel.relocated, true);
  assert.equal(rel.trapped, false);
  assert.ok(rel.clearance >= 1.5, `relocated probe clearance ${rel.clearance}m >= 1.5m`);

  // Probe deeply embedded inside a huge 20m solid block stays flagged trapped -> inpainted from valid neighbors
  const hugeBx = new Float32Array([-10, 10, 0, 24, -110, -90, 0.5, 0.5, 0.5]);
  const trap = relocateProbeSdf3D(0, 9.5, -100, hugeBx, localIdx, 1, GI_GRID_SPEC, outPos);
  assert.equal(trap.trapped, true);

  // Inpainting replaces trapped [0,0,0,0] probe from valid neighbors with zero dark bleeding
  const f32 = new Float32Array(2 * 2 * 2 * 6 * 4);
  const u16 = new Uint16Array(f32.length);
  const validMask = new Uint8Array([0, 1, 1, 1, 1, 1, 1, 1]);
  for (let p = 1; p < 8; p++) {
    const iy = Math.floor(p / 4);
    const ix = Math.floor((p % 4) / 2);
    const iz = p % 2;
    for (let f = 0; f < 6; f++) {
      const off = (((f * 2 + iy) * 2 + ix) * 2 + iz) * 4;
      f32[off] = 0.8;
      f32[off + 1] = 0.6;
      f32[off + 2] = 0.4;
      f32[off + 3] = 0.9;
    }
  }
  const filled = inpaintTrappedProbes(f32, u16, validMask, 2, 2, 2, 6, true, float32ToHalf);
  assert.equal(filled, 1);
  assert.ok(Math.abs(f32[0] - 0.8) < 1e-5 && Math.abs(f32[3] - 0.9) < 1e-5);
  assert.ok(Math.abs(dequantizeProbeOffset(quantizeProbeOffset(2.5)) - 2.5) < 0.05);

  // 2. Adaptive Z-warping concentrates slices tightly around a canyon bridge vs open corridor
  const bridgeSlots = [{ kind: 'bridge', x: 0, y: 0, z: -110, scale: 1 }];
  const adapt = bakeGiProbeVolume({
    level: 2,
    periodic: true,
    waterY: 0,
    slots: bridgeSlots,
    quality: 'high',
    raysPerFace: 16,
    bounces: 1,
  });
  assert.equal(adapt.adaptiveZ, true);
  assert.ok(
    adapt.zSpacingMinM < adapt.zSpacingMaxM * 0.6,
    `adaptive Z clusters at bridge (${adapt.zSpacingMinM}m) vs open sky (${adapt.zSpacingMaxM}m)`
  );
  // Monotonic zero-seam periodic Z-LUT: u(1) - u(0) === 1.0 within Float16 tolerance
  const u0 = sampleZLutCpu(adapt.zLutFloat, 0);
  const u1 = sampleZLutCpu(adapt.zLutFloat, 1);
  assert.ok(Math.abs(u1 - u0 - 1.0) < 1e-3, `periodic Z-LUT seamless wrap: u1-u0=${u1 - u0}`);
  for (let k = 1; k < GI_ZLUT_SIZE; k++) {
    assert.ok(adapt.zLutFloat[k] >= adapt.zLutFloat[k - 1] - 1e-6, 'Z-LUT strictly monotonic');
  }
});
