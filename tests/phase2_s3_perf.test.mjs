import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { applyInterpolatedTransforms } from '../src/graphics/sceneVisualSystems.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createSpeedLines } from '../src/entities/scenery.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createGameState } from '../src/gameplay/state.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import {
  disposePhotogrammetryPack,
  hydratePhotogrammetryFoliageAtlas,
} from '../src/graphics/photogrammetryTextures.js';
import {
  bindParallaxAtlas,
  clearParallaxAtlas,
  registerParallaxMaterial,
  unregisterParallaxMaterial,
} from '../src/graphics/parallaxState.js';
import { createShaderPrecompilers } from '../src/graphics/graphicsAssetsInit.js';

function makeWaterfallFixture({ wfZ = -1000, plateauY = 14 } = {}) {
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const arwing = createArwingRig({ arwingWhiteMap: tex, arwingBlueMap: tex });
  const speedLines = createSpeedLines(scene, 8);
  const arenas = createWorldArenas(group, { venomMap: tex, armorMap: tex });
  const { state, kin } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  state.level = 3;
  state.waterFloorY = state.prevWaterFloorY = plateauY;
  const upperRiverMesh = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial());
  const cliffMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
  const wfGroup = new THREE.Group();
  wfGroup.add(upperRiverMesh, cliffMesh);
  wfGroup.position.set(0, 0, wfZ);
  const waterfallMat = { uniforms: { uTime: { value: -1 } } };
  wfGroup.userData = { type: 'waterfall', upperRiverMesh, waterfallMat };
  const wfSlot = {
    kind: 'waterfall',
    mesh: wfGroup,
    prevPos: new THREE.Vector3(0, 0, wfZ),
    currPos: new THREE.Vector3(0, 0, wfZ),
  };
  const jungleSceneryList = Object.assign([wfSlot], { waterfallRig: wfSlot });
  const oceanMesh = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial());
  const camera = new THREE.PerspectiveCamera();
  const orbitControls = { enabled: false, target: new THREE.Vector3(), update() {} };
  const tick = (liveTime = 1) =>
    applyInterpolatedTransforms({
      alpha: 1,
      liveTime,
      renderDt: 0.016,
      state,
      kin,
      arwing,
      camera,
      orbitControls,
      sceneryList: [],
      jungleSceneryList,
      speedLines,
      arenas,
      oceanMesh,
    });
  return { jungleSceneryList, oceanMesh, upperRiverMesh, cliffMesh, wfSlot, waterfallMat, state, tick };
}

test('Phase 2 (#283): applyInterpolatedTransforms hides buried oceanMesh & far waterfall children and restores on guards', () => {
  const b = makeWaterfallFixture({ wfZ: -1000, plateauY: 14 });
  b.tick(2.5);
  assert.equal(b.oceanMesh.visible, false);
  assert.equal(b.upperRiverMesh.visible, true);
  assert.equal(b.cliffMesh.visible, false);
  assert.equal(b.wfSlot.mesh.userData._farCulled, true);
  assert.equal(b.waterfallMat.uniforms.uTime.value, -1, 'waterfall shader uTime skipped while far-culled');

  // Guard 1: debug third-cam restores oceanMesh & waterfall cliff AND updates uTime on the very same frame
  b.state.debugThirdCamActive = true;
  b.tick(3.25);
  assert.equal(b.oceanMesh.visible, true);
  assert.equal(b.cliffMesh.visible, true);
  assert.equal(b.wfSlot.mesh.userData._farCulled, false);
  assert.equal(b.waterfallMat.uniforms.uTime.value, 3.25, 'un-culled waterfall updates uTime immediately');
  b.state.debugThirdCamActive = false;

  // Guard 2: hysteresis — re-cull at -900, stays culled at z = -336, restores at z = -334, stays unculled at -336 until < -340
  b.wfSlot.prevPos.z = b.wfSlot.currPos.z = -900;
  b.tick(3.4);
  assert.equal(b.oceanMesh.visible, false);
  b.wfSlot.prevPos.z = b.wfSlot.currPos.z = -336;
  b.tick(3.5);
  assert.equal(b.oceanMesh.visible, false);
  assert.equal(b.cliffMesh.visible, false);
  b.wfSlot.prevPos.z = b.wfSlot.currPos.z = -334;
  b.tick(4);
  assert.equal(b.oceanMesh.visible, true);
  assert.equal(b.cliffMesh.visible, true);
  b.wfSlot.prevPos.z = b.wfSlot.currPos.z = -336;
  b.tick(4.5);
  assert.equal(b.oceanMesh.visible, true);
  assert.equal(b.cliffMesh.visible, true);

  // Guard 3: re-culls when far again, then restores on lower basin (< 13.99), frozen photo orbit, & Boss phase 2
  b.wfSlot.prevPos.z = b.wfSlot.currPos.z = -900;
  b.tick(5);
  assert.equal(b.oceanMesh.visible, false);
  b.state.waterFloorY = b.state.prevWaterFloorY = 13.98;
  b.tick(6);
  assert.equal(b.oceanMesh.visible, true);
  assert.equal(b.cliffMesh.visible, true);
  b.state.waterFloorY = b.state.prevWaterFloorY = 14;
  forceGameState(b.state, GAME_STATE.PAUSED_PHOTO);
  b.tick(7);
  assert.equal(b.oceanMesh.visible, true);
  forceGameState(b.state, GAME_STATE.BOSS_COMBAT);
  b.tick(8);
  assert.equal(b.oceanMesh.visible, true);

  // Guard 4: S1/S2 without waterfallRig always keeps oceanMesh visible
  forceGameState(b.state, GAME_STATE.CORRIDOR_PLAY);
  b.tick(9);
  assert.equal(b.oceanMesh.visible, false);
  b.state.level = 1;
  b.state.waterFloorY = b.state.prevWaterFloorY = 0;
  b.tick(10);
  assert.equal(b.oceanMesh.visible, true);
});

test('Phase 2 (#283): junglearch uses instanced batching while preserving portal/GI metadata', () => {
  const mats = new Proxy({}, { get: (t, k) => (t[k] ??= new THREE.MeshStandardMaterial({ name: String(k) })) });
  const list = spawnJungleScenery(new THREE.Group(), mats, null, null);
  const archBatch = list.shadowBatches.find((b) => b.batchKind === 'arch');
  assert.ok(archBatch);
  assert.equal(archBatch.mode, 'instanced');
  const arches = list.filter((s) => s.kind === 'junglearch');
  assert.equal(arches.length, 2);
  for (const a of arches) {
    assert.equal(a.mesh.userData.type, 'junglearch');
    assert.equal(a.mesh.userData.pierSpanX, 17.5);
    assert.equal(a.mesh.userData.deckY, 14.5);
    assert.equal(a.mesh.userData.deckHalfZ, 3.6);
  }
});

test('Phase 2 (#283): foliage & parallax texture swaps avoid unnecessary material.needsUpdate shader relinks', async () => {
  const fallbackTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const mat = new THREE.MeshLambertMaterial({ map: fallbackTex });
  const vBefore = mat.version;
  const fakeTex = new THREE.DataTexture(new Uint8Array([10, 20, 30, 255]), 1, 1);
  const loader = { load: (_url, onLoad) => onLoad(fakeTex) };
  const ok = await hydratePhotogrammetryFoliageAtlas({}, { jungleFoliageCardMat: mat }, { loader });
  assert.equal(ok, true);
  assert.equal(mat.map, fakeTex);
  assert.equal(mat.version, vBefore, 'Texture->Texture swap must not bump mat.version');

  // Null -> Texture must still bump mat.version
  const nullMat = new THREE.MeshLambertMaterial({ map: null });
  const vNull = nullMat.version;
  await hydratePhotogrammetryFoliageAtlas({}, { jungleFoliageCardMat: nullMat }, { loader });
  assert.ok(nullMat.version > vNull, 'null->Texture swap must trigger mat.needsUpdate');

  // Texture -> null fallback via disposePhotogrammetryPack must trigger mat.needsUpdate
  const dispMat = new THREE.MeshStandardMaterial({ map: fakeTex, normalMap: fakeTex });
  const vDisp = dispMat.version;
  disposePhotogrammetryPack(
    { k: fakeTex },
    { m: dispMat },
    { texKeys: ['k'], matKeys: ['m'], fallback: { map: fallbackTex, normalMap: null } }
  );
  assert.ok(dispMat.version > vDisp, 'Texture->null map disposal must trigger mat.needsUpdate');

  // Parallax atlas bind/clear with existing fallback map must not bump mat.version (and null->Texture must bump)
  const pMat = new THREE.MeshBasicMaterial({ map: fallbackTex });
  const pNullMat = new THREE.MeshBasicMaterial({ map: null });
  registerParallaxMaterial(pMat);
  registerParallaxMaterial(pNullMat);
  try {
    const [pv, pnv] = [pMat.version, pNullMat.version];
    bindParallaxAtlas(3, fakeTex);
    assert.equal(pMat.version, pv);
    assert.ok(pNullMat.version > pnv, 'parallax null->Texture must bump mat.version');
    clearParallaxAtlas(3);
    assert.equal(pMat.version, pv);
  } finally {
    unregisterParallaxMaterial(pMat);
    unregisterParallaxMaterial(pNullMat);
    clearParallaxAtlas(3);
  }
});

test('Phase 2 (#283): precompileSceneShadersAsync visits every distinct enemy variant and gorgeBackdrop', async () => {
  const compiled = [];
  const renderer = {
    info: { programs: [] },
    getContext: () => ({ getExtension: () => null }),
    compile: (obj) => compiled.push(obj),
  };
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const envParts = {
    waterPenetration: { compileTargets: [] },
    waterVfx: { compileTargets: [] },
    ringCollectVfx: { slots: [] },
    waterReflections: { compileTargets: [] },
    contactAo: { compileTargets: [] },
  };
  const { precompileSceneShadersAsync } = createShaderPrecompilers(renderer, scene, camera, null, envParts);
  const toucanMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  const macawMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  const toucanDup = new THREE.Mesh(new THREE.BoxGeometry(), toucanMesh.material);
  const gorgeMesh = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial());
  await precompileSceneShadersAsync(
    {
      arenas: {
        enemyPoolList: [
          {
            slots: [
              { variant: 0, mesh: toucanMesh },
              { variant: 1, mesh: macawMesh },
              { variant: 0, mesh: toucanDup },
            ],
          },
        ],
        ringPoolList: [],
        boltVariants: {},
      },
      sceneryLists: [Object.assign([], { gorgeBackdrop: gorgeMesh })],
    },
    { yieldMs: 0 }
  );
  assert.ok(compiled.includes(toucanMesh), 'variant 0 (Toucan) compiled');
  assert.ok(compiled.includes(macawMesh), 'variant 1 (Macaw) compiled');
  assert.ok(compiled.includes(gorgeMesh), 'S3 gorgeBackdrop compiled');
});
