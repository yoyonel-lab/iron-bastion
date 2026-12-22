import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import {
  applyLambertGi,
  createMaterialLibrary,
  createNullTextures,
  setActiveGiShaderMode,
  syncGiMaterialDefines,
} from '../src/graphics/materials.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import {
  GI_PREBAKED_URL,
  GI_BAKE_PARAMS,
  SECTOR_GI_PROFILES,
  getGiProfileForLevel,
  normalizeGiRegimeId,
  giRegimeKey,
  computeGiSourceHash,
  packGiVolumeHalfFloat,
  unpackGiVolumeHalfFloatToCubes,
  packGiSliceLutHalfFloat,
  encodePrebakedGiBinary,
  parsePrebakedGiBinary,
  evalCpuCurvilinearGiHalf,
} from '../src/graphics/giBinary.js';
import {
  SHARED_GI_UNIFORMS,
  PRECOMPUTED_GI_SAMPLE_PARS,
  PRECOMPUTED_GI_DEBUG_PARS,
  PRECOMPUTED_GI_FRAG_PARS,
  resolveGiShaderMode,
  resolveGiRegime,
  packGiVolume3dWithWrap,
  packLinearSliceLutHalf,
  bindGiUniforms,
  pickGiPhaseAnchorPair,
  createPrecomputedGiSystem,
} from '../src/graphics/giSystem.js';
import { ARENA_CLEAR_HALF_X } from '../src/core/bossApproach.js';
import { createGiInspector } from '../src/graphics/giInspector.js';
import { createGiInspectorPanel } from '../src/ui/giInspectorPanel.js';
import { createDebugApi } from '../src/app/debugApi.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createGameState } from '../src/gameplay/state.js';
import { createGameLoop } from '../src/app/loop.js';
import { defaultSettings } from '../src/core/settings.js';
import { createSettingsStore } from '../src/core/settingsStore.js';
import { initSettingsAndProfiler } from '../src/ui/settingsPanel.js';

createDomMock();

function buildMinimalMaterials() {
  return createMaterialLibrary(createNullTextures(), { value: 0 });
}

function createTreeDocMock() {
  const byId = new Map();
  const makeNode = (tag) => {
    let _id = '';
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      style: { cssText: '' },
      textContent: '',
      value: '',
      children: [],
      get id() {
        return _id;
      },
      set id(v) {
        _id = v;
        if (v) byId.set(v, node);
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener(ev, fn) {
        listeners.set(ev, fn);
      },
      dispatchEvent(ev) {
        listeners.get(ev.type)?.(ev);
      },
      blur() {},
    };
    return node;
  };
  const body = makeNode('body');
  return {
    body,
    createElement: makeNode,
    getElementById: (id) => byId.get(id) || null,
  };
}

function readPrebakedDiskBuffer() {
  const diskPath = path.resolve(process.cwd(), GI_PREBAKED_URL);
  const bytes = fs.readFileSync(diskPath);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

test('giBinary: IBGI v2 dual-regime codec, SSOT asset freshness lock & half-float CPU evaluator', () => {
  const mats = buildMinimalMaterials();
  const s1List = spawnCorridorScenery(new THREE.Group(), mats);
  const s2List = spawnCanyonScenery(new THREE.Group(), mats);
  const s3List = spawnJungleScenery(new THREE.Group(), mats);

  // Live SSOT parity check against versioned assets/gi/sectors.gi.bin (IBGI v2: 3 sectors x corridor/arena)
  const expectedHash = computeGiSourceHash([
    { level: 1, sceneryList: s1List, floorY: 0 },
    { level: 2, sceneryList: s2List, floorY: 0 },
    { level: 3, sceneryList: s3List, floorY: 14 },
  ]);
  const diskBuf = readPrebakedDiskBuffer();
  const parsed = parsePrebakedGiBinary(diskBuf);
  assert.equal(parsed.version, 2);
  assert.equal(parsed.sectors.size, 3);
  assert.equal(parsed.variants.size, 6);
  assert.equal(
    parsed.sourceHash,
    expectedHash,
    'assets/gi/sectors.gi.bin is stale — run `task gi:bake` to refresh'
  );
  assert.equal(normalizeGiRegimeId('arena'), 1);
  assert.equal(normalizeGiRegimeId('corridor'), 0);
  assert.equal(giRegimeKey(2, 'arena'), '2:arena');
  assert.strictEqual(getGiProfileForLevel(1), SECTOR_GI_PROFILES.oilrig);
  assert.strictEqual(getGiProfileForLevel(3), SECTOR_GI_PROFILES.junglearch);

  for (const lvl of [1, 2, 3]) {
    const sec = parsed.sectors.get(lvl);
    assert.ok(sec, `missing sector ${lvl}`);
    assert.equal(sec.regime, 'corridor');
    assert.equal(sec.stats.probeCount, 640);
    assert.equal(sec.stats.backfaceBadCount, 0);
    assert.equal(sec.stats.vramKib, 32);
    assert.ok(sec.stats.solidTriCount > 1000);
    assert.ok(sec.arena, `missing arena regime for sector ${lvl}`);
    assert.equal(sec.arena.regime, 'arena');
    assert.equal(sec.arena.stats.probeCount, 640);
    assert.equal(sec.arena.stats.backfaceBadCount, 0);
    assert.equal(sec.arena.stats.emissiveEmitterCount, 0);
    assert.ok(sec.arena.stats.solidTriCount < sec.stats.solidTriCount);
  }

  // Round-trip encode/decode + half-float packers + unpacker
  const cubes = new Float32Array(640 * 18).fill(0.35);
  const lut = new Float32Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    lut[i * 4 + 0] = i / 256;
    lut[i * 4 + 1] = 0;
    lut[i * 4 + 2] = 14;
    lut[i * 4 + 3] = 24;
  }
  const volHalf = packGiVolumeHalfFloat(cubes);
  const unpackedCubes = unpackGiVolumeHalfFloatToCubes(volHalf);
  assert.equal(unpackedCubes.length, cubes.length);
  assert.ok(Math.abs(unpackedCubes[0] - 0.35) < 0.002);
  assert.equal(unpackGiVolumeHalfFloatToCubes(null).length, cubes.length);
  const lutHalf = packGiSliceLutHalfFloat(lut);
  assert.equal(volHalf.length, 5 * 4 * 192 * 4);
  assert.equal(lutHalf.length, 256 * 4);

  const encoded = encodePrebakedGiBinary(
    [
      {
        level: 1,
        floorY: 0,
        profile: { y0: 4.5, y1Frac: 0.58, underDeckMargin: 1.4, yTop: 20.5 },
        bakedAnchorZ: -120,
        bakedAnchorAltZ: 20,
        stats: {
          probeCount: 640,
          relocatedCount: 2,
          backfaceBadCount: 0,
          solidTriCount: 2500,
          emissiveEmitterCount: 4,
        },
        sliceLutHalf: lutHalf,
        vol1bHalf: volHalf,
        vol2bHalf: volHalf,
      },
    ],
    0x12345678
  );
  const roundTrip = parsePrebakedGiBinary(encoded);
  assert.equal(roundTrip.sourceHash, 0x12345678);
  assert.equal(roundTrip.sectors.get(1).bakedAnchorZ, -120);

  // Guard branches: malformed, truncated, checksum-corrupted & out-of-bounds IBGI buffers
  assert.throws(() => parsePrebakedGiBinary(new ArrayBuffer(8)), /too small/);
  const badMagic = new ArrayBuffer(64);
  assert.throws(() => parsePrebakedGiBinary(badMagic), /Invalid IBGI header/);

  const badCount = new Uint8Array(encoded);
  new DataView(badCount.buffer).setUint32(8, 0, true);
  assert.throws(() => parsePrebakedGiBinary(badCount), /Invalid IBGI sector table/);

  const truncTable = encoded.slice(0, 48);
  assert.throws(() => parsePrebakedGiBinary(truncTable), /Invalid IBGI sector table/);

  const badChecksum = new Uint8Array(encoded);
  badChecksum[badChecksum.length - 1] ^= 0xff;
  assert.throws(() => parsePrebakedGiBinary(badChecksum), /Invalid IBGI payload checksum/);

  const badOffset = new Uint8Array(encoded);
  const badOffDv = new DataView(badOffset.buffer);
  badOffDv.setUint32(16, 0, true); // bypass checksum to exercise slice bounds validator directly
  badOffDv.setUint32(24 + 52, badOffset.byteLength - 4, true);
  assert.throws(() => parsePrebakedGiBinary(badOffset), /Invalid IBGI lut slice bounds/);

  const unalignedOffset = new Uint8Array(encoded);
  const unalDv = new DataView(unalignedOffset.buffer);
  unalDv.setUint32(16, 0, true);
  unalDv.setUint32(24 + 52, 24 + 80 + 1, true);
  assert.throws(() => parsePrebakedGiBinary(unalignedOffset), /Invalid IBGI lut slice bounds/);

  // Hash freshness lock must react to bake parameter or profile edits (not only scenery geometry)
  const specList = [
    { level: 1, sceneryList: s1List, floorY: 0 },
    { level: 2, sceneryList: s2List, floorY: 0 },
    { level: 3, sceneryList: s3List, floorY: 14 },
  ];
  assert.notEqual(
    computeGiSourceHash(specList, { ...GI_BAKE_PARAMS, emissiveNeeGain: 1.0 }, SECTOR_GI_PROFILES),
    expectedHash
  );
  assert.notEqual(
    computeGiSourceHash(specList, GI_BAKE_PARAMS, {
      ...SECTOR_GI_PROFILES,
      oilrig: { ...SECTOR_GI_PROFILES.oilrig, yTop: 19.0 },
    }),
    expectedHash
  );

  assert.deepEqual(evalCpuCurvilinearGiHalf(null, 2, [0, 5, 0], [0, 1, 0]), [0, 0, 0]);
  assert.deepEqual(evalCpuCurvilinearGiHalf({ sliceLutHalf: lutHalf }, 2, [0, 5, 0], [0, 1, 0]), [0, 0, 0]);

  // Half-float CPU evaluator across all Y brackets, wrap seam (z=-309.9), negative normals & zero normal
  const s1 = parsed.sectors.get(1);
  for (const y of [1.0, 6.0, 11.0, 16.0, 24.0]) {
    const rgb = evalCpuCurvilinearGiHalf(s1, 2, [0, y, -40], [0.5, -0.7, 0.5], 45.0, 0);
    assert.ok(rgb[0] > 0 && rgb[1] > 0 && rgb[2] > 0);
  }
  const wrapRgb = evalCpuCurvilinearGiHalf(s1, 1, [0, 6, -309.9], [-0.4, 0.8, -0.4], 0, 0);
  assert.ok(wrapRgb[0] > 0);
  const zeroNormRgb = evalCpuCurvilinearGiHalf(s1, 2, [0, 8, -20], [0, 0, 0], 0, 0);
  assert.equal(zeroNormRgb.length, 3);
});

test('giSystem: zero-bake runtime loader, dual-anchor phase lock & async preload path', async () => {
  const uniforms = {};
  bindGiUniforms(uniforms);
  assert.strictEqual(uniforms.uGiVolume, SHARED_GI_UNIFORMS.uGiVolume);
  assert.strictEqual(uniforms.uGiSliceLut, SHARED_GI_UNIFORMS.uGiSliceLut);
  assert.strictEqual(uniforms.uGiParams, SHARED_GI_UNIFORMS.uGiParams);
  assert.ok(PRECOMPUTED_GI_SAMPLE_PARS.includes('sampler3D uGiVolume'));
  assert.ok(PRECOMPUTED_GI_DEBUG_PARS.includes('evalGiDebugColor'));
  assert.ok(PRECOMPUTED_GI_FRAG_PARS.includes('evalPrecomputedGi'));
  assert.ok(PRECOMPUTED_GI_FRAG_PARS.includes('uGiSliceLut'));
  assert.equal(resolveGiShaderMode(0, 2, 0), 'off');
  assert.equal(resolveGiShaderMode(1, 1, 0), 'vertex');
  assert.equal(resolveGiShaderMode(2, 2, 0), 'frag');
  assert.equal(resolveGiShaderMode(1, 1, 3), 'debug');

  // Verify Data3D wrap packer & unwrapped linear LUT packer invariants
  const parsedDisk = parsePrebakedGiBinary(readPrebakedDiskBuffer());
  const s1Disk = parsedDisk.sectors.get(1);
  const vol3d = packGiVolume3dWithWrap(s1Disk.vol2bHalf);
  assert.equal(vol3d.length, 5 * 4 * 198 * 4);
  const sliceU16 = 5 * 4 * 4;
  // Face 0 slice 32 must equal Face 0 slice 0 (periodic wrap guard)
  assert.deepEqual(vol3d.subarray(32 * sliceU16, 33 * sliceU16), vol3d.subarray(0, sliceU16));
  const linLut = packLinearSliceLutHalf(s1Disk.sliceLutHalf);
  assert.equal(linLut.length, 258 * 4);
  const rLeft = THREE.DataUtils.fromHalfFloat(linLut[0]);
  const rFirst = THREE.DataUtils.fromHalfFloat(linLut[4]);
  const rLast = THREE.DataUtils.fromHalfFloat(linLut[256 * 4]);
  const rRight = THREE.DataUtils.fromHalfFloat(linLut[257 * 4]);
  assert.ok(rFirst > rLeft && rLast > rFirst && rRight > rLast, 'linear LUT uZ must be strictly monotonic');

  // Verify compile-time define switching (GI-Off compile-out, Vertex tier, Frag hybrid + foliage, Debug)
  setActiveGiShaderMode('vertex');
  const matsVert = buildMinimalMaterials();
  assert.equal(matsVert.reliefArmorMat.defines.USE_GI_VERTEX, 1);
  assert.equal(matsVert.reliefArmorMat.defines.USE_GI_FRAG, undefined);
  const defineScene = new THREE.Scene();
  defineScene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matsVert.reliefArmorMat));
  defineScene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matsVert.jungleCanopyDeepMat));
  defineScene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), [matsVert.reliefRockMat, null]));
  syncGiMaterialDefines(defineScene, 'frag');
  assert.equal(matsVert.reliefArmorMat.defines.USE_GI_FRAG, 1);
  assert.equal(matsVert.reliefArmorMat.defines.USE_GI_VERTEX, undefined);
  assert.equal(matsVert.jungleCanopyDeepMat.defines.USE_GI_VERTEX, 1);
  assert.equal(matsVert.jungleCanopyDeepMat.defines.USE_GI_FRAG, undefined);
  syncGiMaterialDefines(defineScene, 'debug');
  assert.equal(matsVert.jungleCanopyDeepMat.defines.USE_GI_FRAG, 1);
  assert.equal(matsVert.jungleCanopyDeepMat.defines.USE_GI_DEBUG, 1);
  syncGiMaterialDefines(defineScene, 'off');
  assert.equal(matsVert.reliefArmorMat.defines.USE_GI_FRAG, undefined);
  assert.equal(matsVert.reliefArmorMat.defines.USE_GI_VERTEX, undefined);
  assert.equal(matsVert.reliefArmorMat.defines.USE_GI_DEBUG, undefined);
  assert.equal(syncGiMaterialDefines(null, 'frag'), 0);

  // Verify applyLambertGi across all 4 modes + safe USE_GI_DEBUG && USE_GI_FRAG compile guard
  const lambertMat = applyLambertGi(new THREE.MeshLambertMaterial({ color: 0x336633 }));
  const lambertScene = new THREE.Scene();
  lambertScene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), lambertMat));
  const lambertShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <fog_vertex>',
    fragmentShader: '#include <common>\n#include <aomap_fragment>\n#include <opaque_fragment>',
  };
  lambertMat.onBeforeCompile(lambertShader);
  assert.ok(lambertShader.fragmentShader.includes('#if defined(USE_GI_DEBUG) && defined(USE_GI_FRAG)'));
  for (const [mode, expV, expF, expD] of [
    ['off', undefined, undefined, undefined],
    ['vertex', 1, undefined, undefined],
    ['frag', 1, undefined, undefined],
    ['debug', undefined, 1, 1],
  ]) {
    syncGiMaterialDefines(lambertScene, mode);
    assert.equal(lambertMat.defines.USE_GI_VERTEX, expV, `lambert ${mode} USE_GI_VERTEX`);
    assert.equal(lambertMat.defines.USE_GI_FRAG, expF, `lambert ${mode} USE_GI_FRAG`);
    assert.equal(lambertMat.defines.USE_GI_DEBUG, expD, `lambert ${mode} USE_GI_DEBUG`);
  }
  setActiveGiShaderMode('frag');

  assert.deepEqual(pickGiPhaseAnchorPair([]), [null, null]);

  const mats = buildMinimalMaterials();
  const root = new THREE.Group();
  const s1List = spawnCorridorScenery(root, mats);
  const s2List = spawnCanyonScenery(root, mats);
  const diskBuf = readPrebakedDiskBuffer();

  const tagged = [];
  const gpuManager = {
    tagResource: (res, meta) => tagged.push({ name: res?.name, meta }),
  };

  const gi = createPrecomputedGiSystem({
    settings: { giMode: 2, giIntensity: 1.0 },
    gpuManager,
    prebakedBuffer: diskBuf,
  });
  gi.registerSector({ level: 1, sceneryList: s1List, floorY: 0 });
  gi.registerSector({ level: 2, sceneryList: s2List, floorY: 0 });
  gi.registerSector({ level: 0, sceneryList: null });

  assert.equal(await gi.readyPromise, true);
  assert.equal(gi.getActiveSectorData(), null);
  assert.equal(gi.loadPrebakedBuffer(null), false);

  // Zero-bake activation on S1: phase delta is 0.00 m despite huge cumulative worldScrollZ
  gi.update({ state: { level: 1, worldScrollZ: 4832.04, plateauY: 0 }, alpha: 1.0 });
  const st1 = gi.getStats();
  assert.equal(st1.active, true);
  assert.equal(st1.prebaked, true);
  assert.equal(st1.loaded, true);
  assert.equal(st1.activeLevel, 1);
  assert.equal(st1.bounces, 2);
  assert.equal(st1.bakesTotal, 0);
  assert.equal(st1.vramKib, 32);
  assert.equal(st1.probeCount, 640);
  assert.equal(st1.backfaceBadCount, 0);
  assert.equal(st1.drawCallsPerFrame, 0);
  assert.equal(st1.scrollZ, 0);
  assert.ok(st1.solidTriCount > 1000);
  assert.ok(tagged.length >= 2);

  // Advance scenery slots by +37.5 m -> GI dual-anchor tracks exact +37.5 m (0.000 m drift)
  for (const s of s1List) {
    if (!s?.currPos) continue;
    s.prevPos.z = s.currPos.z;
    s.currPos.z += 37.5;
    if (s.currPos.z > 45) s.currPos.z -= 355;
  }
  gi.update({ state: { level: 1, worldScrollZ: 4869.54, plateauY: 0 }, alpha: 1.0 });
  assert.equal(gi.getStats().bakesTotal, 0);
  assert.ok(Math.abs(gi.getStats().scrollZ - 37.5) < 0.01, `expected deltaZ=37.5, got ${gi.getStats().scrollZ}`);

  // Push primary anchor into wrap border -> secondary anchor takes over seamlessly
  const reg1 = gi.getRegisteredSector(1);
  const savedPrimaryZ = reg1.anchorSlot.currPos.z;
  reg1.anchorSlot.currPos.z = 44.0;
  gi.update({ state: { level: 1, worldScrollZ: 4869.54, plateauY: 0 }, alpha: 0.5 });
  assert.ok(Number.isFinite(gi.getStats().scrollZ));
  reg1.anchorSlot.currPos.z = savedPrimaryZ;

  // CPU eval at live world position
  const liveRgb = gi.evalCpuAt([2.0, 6.5, 0], [0, 1, 0]);
  assert.ok(liveRgb[0] > 0 && liveRgb[1] > 0 && liveRgb[2] > 0);

  // Switch to 1-bounce & S2 -> still 0 runtime bakes & constant single-pair VRAM (cachedVariants === 1)
  gi.syncSettings({ giMode: 1, giIntensity: 0.85 });
  assert.equal(gi.getStats().bounces, 1);
  assert.equal(gi.getStats().bakesTotal, 0);
  assert.equal(gi.getStats().cachedVariants, 1);
  gi.update({ state: { level: 2, worldScrollZ: 0, plateauY: 0 }, alpha: 1.0 });
  assert.equal(gi.getStats().activeLevel, 2);
  assert.equal(gi.getStats().bakesTotal, 0);
  assert.equal(gi.getStats().cachedVariants, 1);
  // Regression lock: S1/S2/S3 phase anchors must all satisfy |x| >= ARENA_CLEAR_HALF_X (42m)
  const s3List = spawnJungleScenery(new THREE.Group(), mats);
  for (const [lvl, list] of [
    [1, s1List],
    [2, s2List],
    [3, s3List],
  ]) {
    const [a1, a2] = pickGiPhaseAnchorPair(list);
    assert.ok(a1 && a2, `Sector ${lvl} must pick dual anchors`);
    assert.ok(
      Math.abs(a1.currPos.x) >= ARENA_CLEAR_HALF_X && Math.abs(a2.currPos.x) >= ARENA_CLEAR_HALF_X,
      `Sector ${lvl} anchors must stay >= ${ARENA_CLEAR_HALF_X}m (got ${a1.currPos.x}, ${a2.currPos.x})`
    );
  }

  // Regime resolver & dual-regime GPU swap (corridor <-> arena)
  assert.equal(resolveGiRegime(null), 'corridor');
  assert.equal(resolveGiRegime({ fsm: { current: 'CORRIDOR_PLAY', activePhase: 1 } }, s1List), 'corridor');
  assert.equal(resolveGiRegime({ fsm: { current: 'BOSS_APPROACH', activePhase: 1 } }, s1List), 'corridor');
  assert.equal(
    resolveGiRegime({ fsm: { current: 'BOSS_APPROACH', activePhase: 1 } }, [
      { kind: 'oilrig', approachCleared: true, currPos: { z: -80 } },
    ]),
    'arena'
  );
  assert.equal(resolveGiRegime({ fsm: { current: 'BOSS_REVEAL', activePhase: 2 } }, s1List), 'arena');
  assert.equal(resolveGiRegime({ fsm: { current: 'BOSS_COMBAT', activePhase: 2 } }, s1List), 'arena');

  // Switch S1 to BOSS_REVEAL arena regime -> swaps to 0-emitter arena variant with 0 runtime bakes
  gi.update({ state: { level: 1, plateauY: 0, fsm: { current: 'BOSS_REVEAL', activePhase: 2 } }, alpha: 1.0 });
  assert.equal(gi.getStats().regime, 'arena');
  assert.equal(gi.getStats().emissiveEmitterCount, 0);
  assert.equal(gi.getStats().bakesTotal, 0);
  // Stationary wrap guard: currPos.z === prevPos.z (worldSpeed=0) must NOT switch away from primary anchor
  const reg1Static = gi.getRegisteredSector(1);
  const beforeStaticZ = gi.getStats().scrollZ;
  reg1Static.anchorSlot.prevPos.z = reg1Static.anchorSlot.currPos.z;
  reg1Static.anchorSlot.wrappedThisTick = false;
  gi.update({ state: { level: 1, plateauY: 0, fsm: { current: 'BOSS_COMBAT', activePhase: 2 } }, alpha: 1.0 });
  assert.equal(gi.getStats().scrollZ, beforeStaticZ);
  // Explicit wrappedThisTick=true hands off seamlessly to secondary anchor
  reg1Static.anchorSlot.wrappedThisTick = true;
  gi.update({ state: { level: 1, plateauY: 0, fsm: { current: 'CORRIDOR_PLAY', activePhase: 1 } }, alpha: 1.0 });
  assert.ok(Number.isFinite(gi.getStats().scrollZ));
  reg1Static.anchorSlot.wrappedThisTick = false;

  // Missing sector level gracefully disables GI
  assert.equal(gi.activateSector(99), null);

  // Intensity == 0 disables GI sampling normally, but F7 shader debug views stay operational
  gi.activateSector(1);
  gi.syncSettings({ giMode: 2, giIntensity: 0 });
  gi.update({ state: { level: 1, worldScrollZ: 0, plateauY: 0 }, alpha: 1.0 });
  assert.equal(gi.getStats().active, false);
  gi.setDebugMode(4);
  assert.equal(gi.getDebugMode(), 4);
  assert.equal(gi.getStats().active, true);
  gi.setDebugMode(false);
  assert.equal(gi.getDebugMode(), 0);
  assert.equal(gi.getStats().active, false);
  gi.syncSettings({ giMode: 2, giIntensity: 1.0 });

  // Debug modes & Off mode
  gi.setDebugMode(true);
  assert.equal(gi.getDebugMode(), 1);
  gi.setDebugMode(4);
  assert.equal(gi.getDebugMode(), 4);
  gi.setDebugMode(false);
  assert.equal(gi.getDebugMode(), 0);

  gi.syncSettings({ giMode: 0, giIntensity: 1.0 });
  gi.update({ state: { level: 2, worldScrollZ: 5, plateauY: 0 } });
  assert.equal(gi.getStats().active, false);
  assert.equal(gi.getStats().bounces, 0);

  gi.update();
  gi.syncSettings(null);
  gi.dispose();
  assert.equal(gi.getStats().cachedVariants, 0);
  assert.equal(gi.getStats().loaded, false);

  // Corrupt IBGI binary degrades cleanly to GI off (both sync & async preload, zero unhandled rejection)
  const corruptBuf = new Uint8Array(diskBuf.slice(0, 48)).buffer;
  const giCorruptSync = createPrecomputedGiSystem({ prebakedBuffer: corruptBuf });
  assert.equal(await giCorruptSync.readyPromise, false);
  assert.equal(giCorruptSync.getStats().loaded, false);
  assert.equal(giCorruptSync.getStats().active, false);
  giCorruptSync.dispose();

  globalThis.window.__GI_PREBAKED_PROMISE__ = Promise.resolve(corruptBuf);
  const giCorruptAsync = createPrecomputedGiSystem({ autoLoad: true });
  assert.equal(await giCorruptAsync.readyPromise, false);
  assert.equal(giCorruptAsync.getStats().loaded, false);
  giCorruptAsync.dispose();
  delete globalThis.window.__GI_PREBAKED_PROMISE__;

  // Async preload path via window.__GI_PREBAKED_PROMISE__
  globalThis.window.__GI_PREBAKED_PROMISE__ = Promise.resolve(diskBuf);
  const giAsync = createPrecomputedGiSystem({ settings: { giMode: 2, giIntensity: 1.0 }, autoLoad: true });
  giAsync.update({ state: { level: 1, worldScrollZ: 0, plateauY: 0 } });
  assert.equal(await giAsync.readyPromise, true);
  assert.equal(giAsync.getStats().loaded, true);
  assert.equal(giAsync.getStats().active, true);
  giAsync.dispose();
  delete globalThis.window.__GI_PREBAKED_PROMISE__;

  // Async fallback when fetch rejects
  const origFetch = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(new Error('offline'));
  const giFail = createPrecomputedGiSystem({ autoLoad: true });
  assert.equal(await giFail.readyPromise, false);
  giFail.dispose();
  globalThis.fetch = origFetch;
});

test('giInspector + giInspectorPanel: lazy BVH extraction, overlay modes, half-float ΔE & clean dispose', () => {
  const mats = buildMinimalMaterials();
  const scene = new THREE.Scene();
  const s1List = spawnCorridorScenery(new THREE.Group(), mats);
  const settings = { giMode: 2, giIntensity: 1.0 };
  const gi = createPrecomputedGiSystem({ settings, prebakedBuffer: readPrebakedDiskBuffer() });
  gi.registerSector({ level: 1, sceneryList: s1List, floorY: 0 });
  gi.update({ state: { level: 1, worldScrollZ: 0, plateauY: 0 }, alpha: 1.0 });

  const arwing = { shipRoot: { position: new THREE.Vector3(3, 6.5, 0) } };
  const state = { plateauY: 0 };
  const inspector = createGiInspector({ scene, precomputedGi: gi, arwing, state });

  // Closed by default: zero children added to scene
  assert.equal(inspector.isOpen(), false);
  assert.equal(scene.children.length, 0);
  inspector.update(0);
  assert.equal(scene.children.length, 0);

  let applied = 0;
  const mockDoc = createTreeDocMock();
  const panel = createGiInspectorPanel({
    giInspector: inspector,
    precomputedGi: gi,
    settings,
    applySettings: () => {
      applied++;
      gi.syncSettings(settings);
    },
    doc: mockDoc,
  });
  assert.equal(panel.isOpen(), false);

  // Open panel -> creates DOM + 3D InstancedMesh (stripped attributes: no normal/uv) without mutating sim currPos
  const zSnapshotBefore = s1List.map((s) => s?.currPos?.z ?? null);
  panel.toggle();
  assert.deepEqual(
    s1List.map((s) => s?.currPos?.z ?? null),
    zSnapshotBefore
  );
  assert.equal(panel.isOpen(), true);
  assert.equal(inspector.isOpen(), true);
  assert.equal(scene.children.length, 1);
  const inst = scene.children[0].children[0];
  assert.equal(inst.count, 640);
  assert.equal(inst.geometry.attributes.normal, undefined);
  assert.equal(inst.geometry.attributes.uv, undefined);

  // Switch overlay modes (2 = roles, 0 = hidden, 1 = irradiance) & BVH modes (1 = leaves, 2 = +emitters, 0 = hidden)
  assert.equal(inspector.setOverlayMode(2), 2);
  inspector.update(20);
  assert.equal(inspector.setOverlayMode(0), 0);
  assert.equal(inst.visible, false);
  assert.equal(inspector.setOverlayMode(1), 1);
  assert.equal(inst.visible, true);

  assert.equal(inspector.setBvhMode(1), 1);
  assert.ok(inspector.getBvhLeafCount() > 100);
  assert.equal(inspector.setBvhMode(2), 2);
  const bvhChild = scene.children[0].children.find((c) => c.name === 'gi_bvh_leaves');
  const emChild = scene.children[0].children.find((c) => c.name === 'gi_hdr_emitters');
  assert.ok(bvhChild && emChild);
  assert.equal(bvhChild.geometry.attributes.normal, undefined);
  assert.equal(emChild.geometry.attributes.uv, undefined);
  assert.ok(inspector.getDebugBvhForActive()?.bvhScene?.portals?.length > 0);
  assert.equal(inspector.setBvhMode(3), 3);
  assert.ok(inspector.getBvhLeafCount() > 100);
  inspector.invalidate();
  assert.equal(inspector.setBvhMode(0), 0);
  assert.equal(inspector.getBvhLeafCount(), 0);

  // Late F7 open in BOSS_REVEAL with approachCleared slots must preserve canonical lattice & 2B GT parity
  for (const s of s1List) {
    if (Math.abs(s.currPos.x) < ARENA_CLEAR_HALF_X) s.approachCleared = true;
  }
  state.fsm = { current: 'BOSS_REVEAL', activePhase: 2 };
  gi.update({ state: { level: 1, plateauY: 0, fsm: state.fsm }, alpha: 1.0 });
  inspector.setBvhMode(2);
  const arenaDe = inspector.sampleDeltaENow(32);
  assert.equal(arenaDe.gtBounces, 2);
  assert.equal(inspector.getLiveBvhPack().bvhScene.emissiveEmitters.length, 0);
  assert.equal(
    inspector.getDebugBvhForActive().lattice.relocatedCount,
    gi.getActiveSectorData().stats.relocatedCount
  );

  // BOSS_COMBAT visibleOnly + waterfall Y-split (mixed y=0 & y=14) + 1B GT parity
  const activeSlots = s1List.filter((s) => !s.approachCleared);
  const origYs = activeSlots.map((s) => s.currPos.y);
  if (activeSlots.length >= 2) {
    activeSlots[0].currPos.y = 14;
    if (activeSlots[0].mesh) activeSlots[0].mesh.visible = true;
    activeSlots[1].currPos.y = 0;
  }
  state.fsm = { current: 'BOSS_COMBAT', activePhase: 2 };
  settings.giMode = 1;
  gi.syncSettings(settings);
  gi.update({ state: { level: 1, plateauY: 0, fsm: state.fsm }, alpha: 1.0 });
  inspector.update(600);
  assert.equal(inspector.getLiveBvhPack().useAbsoluteY, true);
  assert.equal(inspector.sampleDeltaENow(32).gtBounces, 1);
  // Restore corridor state for remaining panel button checks
  for (let i = 0; i < activeSlots.length; i++) activeSlots[i].currPos.y = origYs[i];
  for (const s of s1List) s.approachCleared = false;
  state.fsm = { current: 'CORRIDOR_PLAY', activePhase: 1 };
  settings.giMode = 2;
  gi.syncSettings(settings);
  gi.update({ state: { level: 1, plateauY: 0, fsm: state.fsm }, alpha: 1.0 });
  inspector.setBvhMode(0);

  // Click panel buttons & intensity slider
  const panelEl = mockDoc.getElementById('gi-inspector-panel');
  assert.ok(panelEl);
  const buttons = [];
  const sliders = [];
  const walk = (node) => {
    if (!node) return;
    if (node.tagName === 'BUTTON') buttons.push(node);
    if (node.tagName === 'INPUT') sliders.push(node);
    for (const c of node.children || []) walk(c);
  };
  walk(panelEl);
  assert.ok(buttons.length >= 10);
  assert.equal(sliders.length, 1);

  for (let i = 1; i < buttons.length; i++) buttons[i].dispatchEvent({ type: 'click' });
  sliders[0].value = '1.2';
  sliders[0].dispatchEvent({ type: 'input' });
  assert.ok(applied >= 3);
  assert.equal(settings.giIntensity, 1.2);
  const lastDe = inspector.getLastDeltaE();
  assert.ok(lastDe);
  assert.ok(Number.isFinite(lastDe.smapeYPct) && lastDe.smapeYPct >= 0);

  // Close panel -> disposes 3D overlay and removes from scene (zero leak)
  buttons[0].dispatchEvent({ type: 'click' });
  assert.equal(panel.isOpen(), false);
  assert.equal(inspector.isOpen(), false);
  assert.equal(scene.children.length, 0);
  panel.renderTelemetry();

  // Closed -> open with GI disabled and no active sector (tests null deltaE & OFF label branches)
  gi.dispose();
  settings.giMode = 0;
  gi.syncSettings(settings);
  assert.equal(inspector.sampleDeltaENow(32), null);
  panel.setOpen(true);
  inspector.update(900);
  assert.ok(panelEl.children.length > 0);
  panel.setOpen(false);

  // Regression lock: F7 panel Shader Debug View clicks must trigger onShaderModeChange
  // (recompiling scene materials to USE_GI_DEBUG even when starting in Vertex tier, and back on close).
  const modeLog = [];
  const giSync = createPrecomputedGiSystem({
    settings: { giMode: 2, giQuality: 1, giIntensity: 1.0 },
    autoLoad: false,
    onShaderModeChange: (m) => modeLog.push(m),
  });
  giSync.setDebugMode(1);
  giSync.setDebugMode(2); // already 'debug' -> no redundant recompile
  giSync.setDebugMode(0);
  giSync.syncSettings({ giMode: 2, giQuality: 2, giIntensity: 1.0 });
  giSync.syncSettings({ giMode: 0, giQuality: 2, giIntensity: 1.0 });
  assert.deepEqual(modeLog, ['debug', 'vertex', 'frag', 'off']);
  giSync.dispose();

  // Regression lock: setting giIntensity=0 or giMode=0 must keep uGiScrollZ phase-locked
  // so F7 3D probes, BVH overlay, and Arwing ΔE never jump to Phase ΔZ=0.
  const giPhase = createPrecomputedGiSystem({
    settings: { giMode: 2, giQuality: 2, giIntensity: 1.0 },
    prebakedBuffer: readPrebakedDiskBuffer(),
  });
  const shiftedSlot = {
    kind: 'oilrig',
    baseX: 40,
    currPos: { x: 40, y: 0, z: -80 },
    prevPos: { x: 40, y: 0, z: -80 },
  };
  giPhase.registerSector({ level: 1, sceneryList: [shiftedSlot], floorY: 0 });
  giPhase.update({ state: { level: 1, plateauY: 0 }, alpha: 1.0 });
  const phaseAtFull = SHARED_GI_UNIFORMS.uGiScrollZ.value;
  assert.ok(Math.abs(phaseAtFull) > 0.5, `Expected non-zero phase ΔZ, got ${phaseAtFull}`);
  giPhase.syncSettings({ giMode: 2, giQuality: 2, giIntensity: 0.0 });
  giPhase.update({ state: { level: 1, plateauY: 0 }, alpha: 1.0 });
  assert.equal(SHARED_GI_UNIFORMS.uGiScrollZ.value, phaseAtFull);
  giPhase.syncSettings({ giMode: 0, giQuality: 2, giIntensity: 1.0 });
  giPhase.update({ state: { level: 1, plateauY: 0 }, alpha: 1.0 });
  assert.equal(SHARED_GI_UNIFORMS.uGiScrollZ.value, phaseAtFull);
  giPhase.dispose();
});

test('debugApi, loop & settingsPanel GI wiring coverage', async () => {
  createDomMock();
  let giOpened = 0;
  let giSynced = 0;
  const settings = { ...defaultSettings };
  const settingsStore = createSettingsStore(settings);
  settingsStore.subscribe('graphics', () => {
    giSynced++;
  });
  const panel = initSettingsAndProfiler({ settingsStore });
  panel.toggleGiInspector = () => {
    giOpened++;
  };
  document.getElementById('set-gi-mode').dispatchEvent({ type: 'change', target: { value: '1' } });
  document.getElementById('set-gi-quality').dispatchEvent({ type: 'change', target: { value: '1' } });
  assert.equal(document.getElementById('val-gi-quality').textContent, 'Vertex');
  document.getElementById('set-gi-quality').dispatchEvent({ type: 'change', target: { value: '2' } });
  assert.equal(document.getElementById('val-gi-quality').textContent, 'Fragment');
  document.getElementById('set-gi-quality').dispatchEvent({ type: 'change', target: { value: '1' } });
  document.getElementById('set-gi-int').dispatchEvent({ type: 'input', target: { value: '1.25' } });
  document.getElementById('btn-dbg-gi').dispatchEvent({ type: 'click' });
  assert.equal(settings.giMode, 1);
  assert.equal(settings.giQuality, 1);
  assert.equal(settings.giIntensity, 1.25);
  assert.equal(giOpened, 1);
  assert.ok(giSynced >= 2);
  panel.toggleSettings(false);

  let giDebugVal = 0;

  let giUpdates = 0;
  const mockGi = {
    update: () => {
      giUpdates++;
    },
    getStats: () => ({ mode: 2, vramKib: 32 }),
  };
  const mockInspector = { isOpen: () => false };
  const mockPanel = { isOpen: () => false };
  const api = createDebugApi({
    state: {},
    kin: {},
    arwing: {},
    arenas: { allEnemySlots: [], getStats: () => ({}) },
    camera: {},
    orbitControls: {},
    settings,
    postfx: {},
    renderer: { info: { render: { calls: 0 }, memory: { geometries: 0, textures: 0 } } },
    precomputedGi: mockGi,
    setGiDebug: (m) => {
      giDebugVal = m;
    },
    getGiStats: () => mockGi.getStats(),
    getGiInspector: () => mockInspector,
    getGiInspectorPanel: () => mockPanel,
    ensureGiTools: () => Promise.resolve(true),
    sound: {},
    touch: {},
    gamepad: {},
    haptics: {},
    sim: { fsm: null, physicsEngine: null },
    photo: { togglePhotoMode: () => {} },
    uiPanelRef: { toggleGiInspector: () => true },
    getLoopRef: () => ({ getStats: () => ({}) }),
  });
  api.setGiDebug(2);
  assert.equal(giDebugVal, 2);
  assert.equal(api.getGiStats().vramKib, 32);
  assert.strictEqual(api.giInspector, mockInspector);
  assert.strictEqual(api.giInspectorPanel, mockPanel);
  assert.equal(await api.ensureGiTools(), true);

  const apiFallback = createDebugApi({
    state: {},
    kin: {},
    arwing: {},
    arenas: { allEnemySlots: [], getStats: () => ({}) },
    camera: {},
    orbitControls: {},
    settings,
    postfx: {},
    renderer: { info: { render: { calls: 0 }, memory: { geometries: 0, textures: 0 } } },
    giInspector: mockInspector,
    giInspectorPanel: mockPanel,
    sound: {},
    touch: {},
    gamepad: {},
    haptics: {},
    sim: {},
    photo: {},
    uiPanelRef: {},
    getLoopRef: () => ({ getStats: () => ({}) }),
  });
  assert.strictEqual(apiFallback.giInspector, mockInspector);
  assert.strictEqual(apiFallback.giInspectorPanel, mockPanel);
  assert.equal(await apiFallback.ensureGiTools(), true);

  const { state: loopState, kin: loopKin } = createGameState();
  const loop = createGameLoop({
    state: loopState,
    kin: loopKin,
    arwing: createArwingRig({
      armorMap: null,
      armorNormalMap: null,
      armorHeightMap: null,
      armorOrmhMap: null,
      armorRoughMap: null,
    }),
    camera: new THREE.PerspectiveCamera(),
    orbitControls: { enabled: false },
    sceneryList: [],
    speedLines: { lines: { visible: false } },
    arenas: { enemyPoolList: [], projectilePool: { activeCount: 0 }, ringPoolList: [] },
    skyUniforms: { uTime: { value: 0 }, uScrollZ: { value: 0 } },
    oceanUniforms: { uTime: { value: 0 }, uScrollZ: { value: 0 } },
    precomputedGi: mockGi,
    renderer: { info: { reset: () => {} } },
    postfx: { getCinematicPass: () => null, render: () => {}, pollGpuQueries: () => {} },
    sim: { savePrevState: () => {}, stepPhysics: () => {} },
    hud: { updateHud: () => {} },
  });
  loop.renderCurrentFrame();
  assert.equal(giUpdates, 1);
});
