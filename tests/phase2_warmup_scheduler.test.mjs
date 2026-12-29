import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { defaultSettings } from '../src/core/settings.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { createGameState } from '../src/gameplay/state.js';
import { createGameLoop } from '../src/app/loop.js';
import { createGraphicEngine } from '../src/graphics/GraphicEngine.js';
import {
  initGraphicsAssets,
  createPhotogrammetryHydrators,
  createShaderPrecompilers,
} from '../src/graphics/graphicsAssetsInit.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createSpeedLines } from '../src/entities/scenery.js';
import { createWaterReflectionSystem } from '../src/graphics/waterReflections.js';
import { buildWorldEntities } from '../src/app/sectorLifecycle.js';
import {
  resetWarmupTelemetry,
  setWarmupTelemetryEnabled,
  getWarmupTelemetrySnapshot,
} from '../src/core/warmupTelemetry.js';

createDomMock();

function makeMockRenderer() {
  const mockCanvas = globalThis.document.createElement('canvas');
  const vec4 = new THREE.Vector4();
  return {
    domElement: mockCanvas,
    coordinateSystem: THREE.WebGLCoordinateSystem,
    info: {
      autoReset: true,
      programs: [],
      render: { calls: 0, triangles: 0 },
      memory: { geometries: 0, textures: 0 },
    },
    capabilities: { isWebGL2: true, maxTextureSize: 4096, getMaxAnisotropy: () => 8 },
    extensions: { has: () => true, get: () => ({}) },
    state: { buffers: { depth: { setMask() {} }, color: { setMask() {} } } },
    shadowMap: { enabled: false, type: 0, autoUpdate: true },
    xr: { enabled: false },
    debug: { checkShaderErrors: false },
    setPixelRatio() {},
    getPixelRatio: () => 1,
    setSize() {},
    getSize: (v) => v.set(1280, 720),
    getRenderTarget: () => null,
    setRenderTarget() {},
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getClearColor: (c) => c.set(0, 0, 0),
    getClearAlpha: () => 1,
    setClearColor() {},
    clear() {},
    compile() {},
    render() {},
    getViewport: (v) => v.copy(vec4),
    setViewport() {},
    getScissor: (v) => v.copy(vec4),
    setScissor() {},
    getScissorTest: () => false,
    setScissorTest() {},
    getContext: () => ({
      getExtension: () => null,
      createFramebuffer: () => ({}),
      bindFramebuffer() {},
      framebufferTexture2D() {},
      checkFramebufferStatus: () => 36053,
      deleteFramebuffer() {},
      createTexture: () => ({}),
      bindTexture() {},
      texImage2D() {},
      texParameteri() {},
      deleteTexture() {},
    }),
  };
}

test('Phase 2: initGraphicsAssets hydrates only initialSector=2/3 with zero S1 photogrammetry churn', () => {
  setWarmupTelemetryEnabled(true);
  const renderer = makeMockRenderer();
  try {
    for (const sector of [2, 3]) {
      resetWarmupTelemetry();
      const assets = initGraphicsAssets(
        renderer,
        { ...defaultSettings, preset: 'HIGH' },
        { initialSector: sector },
        true
      );
      const snap = getWarmupTelemetrySnapshot();
      assert.equal(snap.readiness.photo.activeSector, sector);
      const startEvt = snap.events.find(
        (e) => e.subsystem === 'photogrammetry' && e.name === 'sectorHydrateStart'
      );
      assert.ok(startEvt, `expected sectorHydrateStart for sector ${sector}`);
      assert.equal(startEvt.meta.sector, sector);
      assert.equal(typeof assets.stepPhotoUploads, 'function');
      assert.equal(typeof assets.prefetchSectorPhotogrammetry, 'function');
    }
  } finally {
    setWarmupTelemetryEnabled(false);
  }
});

test('Phase 2: stepPhotoUploads staggers queued scheduleApply closures, discards stale items, and Infinity flushes all', async () => {
  const applied = [];
  const disposed = [];
  let hydratedCount = 0;
  const makeStub =
    (label, asyncMode = false) =>
    async (_t, _m, opts) => {
      if (asyncMode) await Promise.resolve();
      opts.scheduleApply(
        () => applied.push(label),
        () => disposed.push(label)
      );
      return true;
    };
  const customSpecs = {
    1: [
      { prefix: 'a', texKeys: [], hydrate: makeStub('s1-a'), fb: null },
      { prefix: 'b', texKeys: [], hydrate: makeStub('s1-b'), fb: null },
      { prefix: 'c', texKeys: [], hydrate: makeStub('s1-c'), fb: null },
    ],
    2: [
      { prefix: 'd', texKeys: [], hydrate: makeStub('s2-d'), fb: null },
      { prefix: 'e', texKeys: [], hydrate: makeStub('s2-e'), fb: null },
    ],
    3: [{ prefix: 'f', texKeys: [], hydrate: makeStub('s3-f', true), fb: null }],
  };
  const h = createPhotogrammetryHydrators({}, {}, 512, 4, 1, 1, customSpecs);
  h.setOnAssetHydrated(() => hydratedCount++);
  assert.deepEqual(applied, []);

  assert.equal(h.stepPhotoUploads(1), 1);
  assert.deepEqual(applied, ['s1-a']);
  assert.equal(hydratedCount, 1);

  assert.equal(h.stepPhotoUploads(Infinity), 2);
  assert.deepEqual(applied, ['s1-a', 's1-b', 's1-c']);

  // Switching sectors disposes stale queued applies and async instant=true flushes upon decode
  h.syncSectorPhotogrammetry(2, false);
  assert.equal(applied.length, 3);
  h.syncSectorPhotogrammetry(3, true);
  assert.deepEqual(disposed, ['s2-e', 's2-d']);
  await Promise.resolve();
  assert.deepEqual(applied, ['s1-a', 's1-b', 's1-c', 's3-f']);

  // Verify real initGraphicsAssets prefetchSectorPhotogrammetry idempotency
  const renderer = makeMockRenderer();
  const assets = initGraphicsAssets(
    renderer,
    { ...defaultSettings, preset: 'MOBILE' },
    { initialSector: 1 },
    true
  );
  const origFetch = globalThis.fetch;
  const fetchedUrls = [];
  globalThis.fetch = (u) => {
    fetchedUrls.push(u);
    return Promise.resolve({ ok: true });
  };
  try {
    assert.equal(assets.prefetchSectorPhotogrammetry(1), false);
    assert.equal(assets.prefetchSectorPhotogrammetry(2), true);
    assert.equal(fetchedUrls.length, 6);
    assert.equal(assets.prefetchSectorPhotogrammetry(2), false);
    assert.equal(fetchedUrls.length, 6);
    assert.equal(assets.prefetchSectorPhotogrammetry(3), true);
    assert.equal(
      fetchedUrls.some((u) => u.includes('foliage_s3_atlas')),
      true
    );
    assert.equal(
      fetchedUrls.some((u) => u.includes('parallax_s3_atlas')),
      true
    );
    assert.equal(
      fetchedUrls.some((u) => u.includes('waterfall_s3_fx')),
      true
    );
    assert.equal(
      fetchedUrls.some((u) => u.includes('gorge_s3_backdrop')),
      true
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  // Test precompileSceneShadersAsync includes envParts.getLazyCompileTargets
  const lazyObj = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  const compiled = [];
  const compRenderer = {
    info: { programs: [] },
    getContext: () => null,
    compile: (obj) => compiled.push(obj),
  };
  const precomp = createShaderPrecompilers(compRenderer, new THREE.Scene(), new THREE.PerspectiveCamera(), null, {
    skyDome: null,
    oceanMesh: null,
    vistaRings: [],
    waterVfx: { compileTargets: [] },
    ringCollectVfx: { slots: [] },
    waterPenetration: { compileTargets: [] },
    waterReflections: { compileTargets: [] },
    contactAo: { compileTargets: [] },
    getLazyCompileTargets: () => [lazyObj],
  });
  await precomp.precompileSceneShadersAsync(
    { bosses: [], sceneryLists: [], includeEnv: true },
    { yieldMs: 0, expandLeaves: false }
  );
  assert.ok(compiled.includes(lazyObj));
});

test('Phase 2: waterReflections.prebuildSectorProxies prebuilds sector 2 without detaching sector 1', () => {
  const renderer = makeMockRenderer();
  const sys = createWaterReflectionSystem({ renderer, settings: { ...defaultSettings } });
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  sys.registerSectorProxies({ level: 1, sceneryList: [], extraStaticMeshes: [box] });
  sys.registerSectorProxies({ level: 2, sceneryList: [], extraStaticMeshes: [box.clone()] });

  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.3, 620);
  cam.position.set(0, 10, 20);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);
  assert.equal(sys.update({ camera: cam, state: { level: 1, simTime: 0 }, forceRender: true }), true);
  const childrenBefore = sys.getDebugState().reflectionScene.children.length;

  assert.equal(sys.prebuildSectorProxies(2), true);
  assert.equal(sys.prebuildSectorProxies(2), false);
  assert.equal(sys.prebuildSectorProxies(99), false);
  assert.equal(sys.getDebugState().reflectionScene.children.length, childrenBefore);
  sys.dispose();
});

test('Phase 2: GraphicEngine sets initialSector, exposes prefetchNextSector idempotently, and loop triggers look-ahead on BOSS_DEFEATED', () => {
  setWarmupTelemetryEnabled(true);
  resetWarmupTelemetry();
  const gfx = createGraphicEngine({
    settings: { ...defaultSettings, preset: 'HIGH' },
    initialSector: 2,
    deferSecondaryBootAssets: true,
    createRenderer: () => makeMockRenderer(),
    createControls: () => ({ enableDamping: false, update() {}, mouseButtons: {} }),
  });
  try {
    assert.equal(gfx.getBakedAoSectorStats().activeSector, 2);
    assert.equal(getWarmupTelemetrySnapshot().readiness.photo.activeSector, 2);

    const origFetch = globalThis.fetch;
    globalThis.fetch = () => Promise.resolve({ ok: true });
    try {
      assert.equal(gfx.prefetchNextSector(1), false);
      assert.equal(gfx.prefetchNextSector(2), true);
      assert.equal(gfx.prefetchNextSector(2), false);
      assert.equal(gfx.prefetchNextSector(3), true);
      assert.equal(gfx.prefetchNextSector(3), false);
    } finally {
      globalThis.fetch = origFetch;
    }

    // Verify buildWorldEntities eagerly hydrates initialSector=2 when deferSectors=true
    const world = buildWorldEntities(gfx, true, 'HIGH', 2);
    assert.ok(world.canyonSceneryList.length > 0);
    assert.equal(world.jungleSceneryList.length, 0);
  } finally {
    gfx.dispose();
    setWarmupTelemetryEnabled(false);
  }

  // Verify loop look-ahead triggers once on BOSS_DEFEATED for level 1 -> 2 and 2 -> 3
  const { state, kin } = createGameState();
  const loopScene = new THREE.Scene();
  const prefetched = [];
  const loop = createGameLoop({
    state,
    kin,
    arwing: createArwingRig({}),
    camera: new THREE.PerspectiveCamera(),
    orbitControls: { update() {} },
    sceneryList: [],
    speedLines: createSpeedLines(loopScene),
    arenas: createWorldArenas(loopScene, {}),
    sim: { savePrevState() {}, stepPhysics() {} },
    hud: { updateHud() {} },
    skyUniforms: { uTime: { value: 0 }, uScrollZ: { value: 0 } },
    oceanUniforms: { uTime: { value: 0 }, uScrollZ: { value: 0 } },
    renderer: { info: { reset() {} } },
    postfx: { getCinematicPass: () => null, render() {}, pollGpuQueries() {} },
    prefetchNextSector: (lvl) => prefetched.push(lvl),
  });
  state.level = 1;
  forceGameState(state, GAME_STATE.BOSS_DEFEATED);
  loop.renderCurrentFrame();
  loop.renderCurrentFrame();
  assert.deepEqual(prefetched, [2]);

  state.level = 2;
  loop.renderCurrentFrame();
  loop.renderCurrentFrame();
  assert.deepEqual(prefetched, [2, 3]);
});
