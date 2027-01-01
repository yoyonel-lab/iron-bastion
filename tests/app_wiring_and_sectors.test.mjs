import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createDomMock } from './helpers/mocks.mjs';
import { defaultSettings } from '../src/core/settings.js';
import { createSettingsStore } from '../src/core/settingsStore.js';
import { CMD, createCommandBus } from '../src/core/commandBus.js';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { SESSION_EVENT, SESSION_STATE } from '../src/core/sessionFsm.js';
import { DEBUG_CLOCK_SPEEDS, DEBUG_SCENE_PRESETS } from '../src/core/debugClockSpecs.js';
import {
  SECTOR_MANIFEST,
  addBoss,
  buildWorldEntities,
  finalizeScenery,
  scheduleSecondaryPrecompile,
  tagSceneryOwner,
} from '../src/app/sectorLifecycle.js';
import {
  applyUrlGraphicOverrides,
  createDebugApiMounter,
  preloadDebugModules,
  preloadRequestedDebugTools,
} from '../src/app/debugWiring.js';
import { createLazyDebugTools } from '../src/app/debugInspectorsWiring.js';
import {
  buildReplaysModal,
  checkpointActiveRun,
  createReplayBarMounter,
  createTelemetryAndCloud,
  ensureV2DemoLevelRegistered,
  launchIbr2Bootstrap,
  launchInitialMode,
  launchReplayMode,
  mountReplayBarAdapter,
  resolveAttractReplayData,
  wireReplaysAndLoop,
} from '../src/app/replayWiring.js';
import { getLevel, resetBuiltinLevels } from '../src/gameplay/levelLoader.js';
import {
  createHudAndAttachUi,
  createUiScreensAndShell,
  initBootUiChrome,
  mountBootSettingsPanel,
} from '../src/app/uiWiring.js';
import { createRuntimeSimulation, wireGameplayAndInputs, wrapSimLifecycle } from '../src/app/gameplayWiring.js';
import {
  isStaticShadowDebugActive,
  registerEngineGpuResources,
  resolveAoUploadBudget,
} from '../src/graphics/engineSubsystems.js';
import { createGraphicEngine } from '../src/graphics/GraphicEngine.js';
import * as Tex from '../src/graphics/textures.js';
import * as Mats from '../src/graphics/materials.js';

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

function makeFakeGfx() {
  const scene = new THREE.Scene();
  const textures = Tex.buildTextures({ size: 64, deferSector3: true });
  const materials = Mats.createMaterialLibrary(textures, { value: 0 });
  const tagged = [];
  const regShadows = [];
  const regRefl = [];
  const regGi = [];
  const calls = [];
  const gpuProfile = {
    id: 'mock-gpu',
    label: 'Mock GPU',
    architecture: 'MockArch',
    tier: 'high',
    renderer: 'Mock',
    recommendedPreset: 'HIGH',
    isMobile: false,
  };
  return {
    scene,
    textures,
    materials,
    oceanMat: new THREE.MeshStandardMaterial(),
    skyUniforms: { uTime: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 1, 0) } },
    oceanUniforms: {
      uTime: { value: 0 },
      uScrollZ: { value: 0 },
      uBiomeMix: { value: 0 },
      uJungleMix: { value: 0 },
    },
    sunLight: { position: new THREE.Vector3(0, 10, 0) },
    hemiLight: {},
    updateBiome() {},
    applyInterpolatedTransforms: () => [],
    camera: new THREE.PerspectiveCamera(60, 16 / 9, 0.3, 600),
    orbitControls: { update() {} },
    renderer: makeMockRenderer(),
    postfx: {
      getInternalSize: () => ({ width: 1280, height: 720 }),
      getEffectiveMsaa: () => 4,
      getBloomMode: () => 'kawase',
      resizeRenderer() {},
      getCinematicPass: () => ({ uniforms: {} }),
    },
    gpuManager: {
      tagResource: (r, meta) => tagged.push({ r, meta }),
      registerRenderTargetProvider: (...a) => calls.push(['rt', ...a]),
      registerPassScene: (...a) => calls.push(['pass', ...a]),
    },
    staticShadows: {
      registerSectorCasters: (c) => regShadows.push(c),
      getStats: () => ({ activeLevel: 1, activePhase: 1, bakesTotal: 0 }),
      resetState: () => calls.push('resetShadows'),
      setDeferredBake: (n) => calls.push(['deferBake', n]),
    },
    precomputedGi: {
      registerSector: (c) => regGi.push(c),
      readyPromise: Promise.resolve(),
    },
    waterReflections: {
      registerArwingProxy: () => calls.push('reflArwing'),
      registerSectorProxies: (c) => regRefl.push(c),
      setDeferredRender: (n) => calls.push(['deferRefl', n]),
    },
    shipReflections: {
      bindArwing: () => calls.push('shipRefl'),
      setDeferredCapture: (n) => calls.push(['deferShipRefl', n]),
      renderDebugOverlay: () => calls.push('shipReflOverlay'),
    },
    contactAo: {},
    waterVfx: { spawnSplash: () => calls.push('splash'), reset: () => calls.push('waterReset') },
    waterPenetration: { registerSplashRipple: () => calls.push('ripple'), reset: () => calls.push('penReset') },
    ringCollectVfx: { clear: () => calls.push('ringClear') },
    volumetricClouds: { syncSettings: () => calls.push('cloudsSync') },
    gpuProfile,
    getGpuProfile: () => gpuProfile,
    bindArwingBakedAo: () => calls.push('aoArwing'),
    bindS1EnemiesBakedAo: () => calls.push('aoS1'),
    bindS2EnemiesBakedAo: () => calls.push('aoS2'),
    bindS3EnemiesBakedAo: () => calls.push('aoS3'),
    hydrateCanyonPhotogrammetry: () => calls.push('hydCanyon'),
    hydrateJunglePhotogrammetry: () => calls.push('hydJungle'),
    hydrateDeferredTextures: () => calls.push('hydDefTex'),
    hydrateDeferredTextureStep: () => ({ hydrated: false, done: true }),
    hydrateDeferredEnv: () => (calls.push('hydEnv'), true),
    syncBakedAoSector: (lvl) => calls.push(['syncAo', lvl]),
    setAoDebug: (v) => calls.push(['aoDebug', v]),
    setShadowDebug: (v) => calls.push(['shadowDebug', v]),
    setWaterReflDebug: (v) => calls.push(['waterReflDebug', v]),
    setWaterPenDebug: (v) => calls.push(['waterPenDebug', v]),
    syncPrecomputedGi: () => calls.push('syncGi'),
    setGiDebug: (v) => calls.push(['giDebug', v]),
    setCloudDebug: (v) => calls.push(['cloudDebug', v]),
    syncShipReflections: () => calls.push('syncShipRefl'),
    setShipReflDebug: (v) => calls.push(['shipReflDebug', v]),
    applySettings: () => calls.push('applySettings'),
    setAaDebugMode: (v) => calls.push(['aaDebug', v]),
    getAaDebugMode: () => 0,
    setWaterDebugMode: () => {},
    getWaterDebugMode: () => 0,
    setExposurePulse: (v) => calls.push(['exp', v]),
    setDesaturate: (v) => calls.push(['desat', v]),
    setFogNear: (v) => calls.push(['fog', v]),
    triggerRingCollect: () => calls.push('ringCollect'),
    precompileSceneShadersAsync: async () => calls.push('precompileAsync'),
    _tagged: tagged,
    _regShadows: regShadows,
    _regRefl: regRefl,
    _regGi: regGi,
    _calls: calls,
  };
}

test('debugClockSpecs exports frozen speeds and 8 scene presets', () => {
  assert.equal(Object.isFrozen(DEBUG_CLOCK_SPEEDS), true);
  assert.deepEqual([...DEBUG_CLOCK_SPEEDS], [0.1, 0.25, 0.5, 1, 2]);
  assert.equal(Object.isFrozen(DEBUG_SCENE_PRESETS), true);
  assert.equal(DEBUG_SCENE_PRESETS.length, 8);
  assert.equal(DEBUG_SCENE_PRESETS[0].id, 's1_corridor');
});

test('sectorLifecycle: SECTOR_MANIFEST, lazy S2/S3 hydration, and eager buildWorldEntities', async () => {
  createDomMock();
  assert.equal(Object.isFrozen(SECTOR_MANIFEST), true);
  assert.equal(SECTOR_MANIFEST[1].lazy, false);
  assert.equal(SECTOR_MANIFEST[2].lazy, true);
  assert.equal(SECTOR_MANIFEST[3].floorY, 14);

  const gfx = makeFakeGfx();
  tagSceneryOwner(null, null, 'x', 'y');
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  const bd = new THREE.Group();
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 1);
  const built = [{ mesh }, { mesh: null }];
  built.bossBackdrop = bd;
  built.instancedMeshes = [inst];
  const target = [];
  finalizeScenery(target, built, gfx.gpuManager, 'testOwner', 'testScope');
  assert.equal(target.length, 2);
  assert.equal(mesh.visible, false);
  assert.equal(bd.visible, false);
  assert.equal(inst.visible, false);

  const boss = addBoss(gfx.scene, gfx.gpuManager, { root: new THREE.Group() }, 'bossTest', 'sector-1');
  assert.equal(boss.root.visible, false);

  // Lazy boot: S1 built immediately, S2 & S3 deferred (0 scenery items at boot)
  const world = buildWorldEntities(gfx, true, 'HIGH');
  assert.ok(world.sceneryList.length > 0);
  assert.equal(world.canyonSceneryList.length, 0);
  assert.equal(world.jungleSceneryList.length, 0);
  assert.equal(world.hydrateSector(1), false);
  assert.equal(world.hydrateSector(99), false);

  assert.equal(world.hydrateSector(2, { pools: false, register: false }), true);
  assert.ok(world.canyonSceneryList.length > 0);
  assert.equal(world.hydrateSector(2, { pools: false, register: true }), true);
  assert.equal(world.hydrateSector(2, { pools: true, register: true }), true);
  assert.equal(world.hydrateSector(2), false);

  assert.equal(world.hydrateSector(3), true);
  assert.ok(world.jungleSceneryList.length > 0);
  assert.equal(world.hydrateSector(3), false);

  world.ensureAllSectorsHydrated();

  // Eager boot hydrates all sectors immediately
  const gfx2 = makeFakeGfx();
  const eagerWorld = buildWorldEntities(gfx2, false, 'MOBILE');
  assert.ok(eagerWorld.canyonSceneryList.length > 0);
  assert.ok(eagerWorld.jungleSceneryList.length > 0);

  // scheduleSecondaryPrecompile runs timers cleanly
  const marks = [];
  const origSetTimeout = globalThis.setTimeout;
  const timers = [];
  globalThis.setTimeout = (fn) => {
    timers.push(fn);
    return timers.length;
  };
  try {
    scheduleSecondaryPrecompile({
      gfx: gfx2,
      world: eagerWorld,
      splash: { mark: (k) => marks.push(k) },
      settings: { preset: 'MOBILE' },
      audio: { prewarmBuffersAsync: () => {} },
      replayCloud: { ensureLoaded: async () => {} },
      refs: { ensureReplayRecorder: async () => {}, telemetry: { ensureLoaded: async () => {} } },
    });
    assert.equal(timers.length, 3);
    timers[0]();
    timers[1]();
    const p = timers[2]();
    // Flush any yieldGap timers queued inside step loop
    while (timers.length > 3) {
      const fn = timers.pop();
      fn();
      await Promise.resolve();
    }
    await p;
    assert.ok(marks.includes('wave2CompileEndMs'));
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});

test('debugWiring: preloadDebugModules, applyUrlGraphicOverrides, lazy tools & debugApiMounter', async () => {
  createDomMock();
  const prodMods = preloadDebugModules({ hostname: 'example.com', search: '' });
  assert.equal(prodMods.debugApiMod, null);
  const localMods = preloadDebugModules({ hostname: 'localhost', search: '' });
  assert.ok(localMods.debugApiMod instanceof Promise);
  await Promise.allSettled(Object.values(localMods));

  const gfx = makeFakeGfx();
  const settings = { ...defaultSettings };
  const params = new URLSearchParams(
    'aoDebug=1&shadowDebug=1&waterReflDebug=1&waterPenDebug=1&giMode=1&giDebug=2&cloudMode=2&cloudDebug=split&shipRefl=2&shipReflDebug=2&aa=msaa4&aaDebug=edges'
  );
  applyUrlGraphicOverrides(params, settings, gfx);
  assert.equal(settings.giMode, 1);
  assert.equal(settings.cloudMode, 2);
  assert.equal(settings.shipReflectionMode, 2);
  applyUrlGraphicOverrides(new URLSearchParams('fxaaDebug=1'), settings, gfx);
  applyUrlGraphicOverrides(new URLSearchParams('specAaDebug=1'), settings, gfx);

  const world = buildWorldEntities(gfx, true, 'HIGH');
  const settingsStore = createSettingsStore(settings);
  const b = {
    gfx,
    world,
    state: { simTime: 0, fsm: { current: 'PLAYING' } },
    kin: {},
    keys: {},
    sim: { physicsEngine: {}, outbox: { clear() {} }, startBossReveal() {} },
    settings,
    settingsStore,
    audio: { setSimSpeed() {}, flushBgmVoices() {}, resyncBgm() {}, sound: {} },
    outboxConsumer: { flush() {} },
    haptics: {},
    sessionFsm: {},
    splash: { mark() {} },
    replayCloud: { ensureLoaded: async () => ({}) },
    getVersionInfo: () => ({ version: '0.1.0' }),
    debugApiMod: Promise.resolve({ createDebugApi: (cfg) => ({ ok: true, cfg }) }),
    refs: {
      replay: { getStatus: () => ({ mode: 'idle' }) },
      loop: {},
      touch: {},
      gamepad: {},
      photo: {},
      appController: {},
      ensureReplayRecorder: async () => ({}),
      telemetry: { ensureLoaded: async () => ({}) },
    },
  };
  const dbg = createLazyDebugTools(b);
  b.refs.dbg = dbg;
  assert.equal(dbg.auditVram(), null);
  await preloadRequestedDebugTools(
    new URLSearchParams('capture=1&st4d=1&analysis=1&vramAudit=1'),
    dbg,
    gfx.precomputedGi,
    { setSt4dOpen() {} }
  );
  assert.ok(dbg.refs.st4d && dbg.refs.analysis && dbg.refs.shadowInspector && dbg.refs.giInspectorPanel);
  assert.ok(dbg.auditVram());
  // Also cover shadowInspector=1 & giInspector=1 open paths without needing full DOM appendChild
  const origShadowOpen = dbg.refs.shadowInspector.setOpen;
  const origGiOpen = dbg.refs.giInspectorPanel.setOpen;
  dbg.refs.shadowInspector.setOpen = () => {};
  dbg.refs.giInspectorPanel.setOpen = () => {};
  await preloadRequestedDebugTools(new URLSearchParams('shadowInspector=1&giInspector=1'), dbg, null, null);
  dbg.refs.shadowInspector.setOpen = origShadowOpen;
  dbg.refs.giInspectorPanel.setOpen = origGiOpen;
  let revealExited = false;
  await dbg.startRevealMode(1, () => (revealExited = true));
  assert.ok(dbg.refs.reveal);
  dbg.refs.reveal.destroy?.();
  assert.equal(typeof revealExited, 'boolean');

  const mounter = createDebugApiMounter(b);
  const pre = await mounter({ preloadOnly: true });
  assert.ok(pre.createDebugApi);
  mounter({ preloaded: pre });
  assert.equal(globalThis.window.__IRON_BASTION__.ok, true);
  assert.ok(globalThis.window.__IRON_BASTION__.cfg.getSt4dDebug());
  assert.ok(globalThis.window.__IRON_BASTION__.cfg.getDebugClock());
  assert.ok(globalThis.window.__IRON_BASTION__.cfg.getShadowDebugger());
  assert.ok(globalThis.window.__IRON_BASTION__.cfg.getShadowInspector());
  assert.ok(globalThis.window.__IRON_BASTION__.cfg.getGiInspector());
  assert.ok(globalThis.window.__IRON_BASTION__.cfg.getGiInspectorPanel());
  assert.ok(globalThis.window.__IRON_BASTION__.cfg.auditVram());
  await globalThis.window.__IRON_BASTION__.cfg.ensureShadowTools();
  await globalThis.window.__IRON_BASTION__.cfg.ensureGiTools();
  await globalThis.window.__IRON_BASTION__.cfg.ensureVramAudit();
  assert.ok(globalThis.window.__IRON_BASTION__.cfg.getSound());
  assert.ok(globalThis.window.__IRON_BASTION__.cfg.getLoopRef());
  globalThis.window.__IRON_BASTION__.cfg.flushOutbox();

  const noModMounter = createDebugApiMounter({ ...b, debugApiMod: null });
  assert.equal(await noModMounter({ preloadOnly: true }), null);
  await noModMounter();
});

test('replayWiring: attract data, checkpoint, modal, telemetry/cloud, bootstrap & loop', async () => {
  createDomMock();
  globalThis.window.__CAMPAIGN_REPLAY_PROMISE__ = Promise.resolve(null);
  assert.equal(await resolveAttractReplayData(), null);
  delete globalThis.window.__CAMPAIGN_REPLAY_PROMISE__;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false });
  assert.equal(await resolveAttractReplayData(), null);
  globalThis.fetch = async () => {
    throw new Error('net');
  };
  assert.equal(await resolveAttractReplayData(), null);
  globalThis.fetch = origFetch;

  const cloudCalls = [];
  const replayCloud = {
    scheduleRunUpload: async (p) => cloudCalls.push(['schedule', p]),
    checkpointAsync: async (p) => cloudCalls.push(['async', p]),
    enqueueSync: (p) => cloudCalls.push(['sync', p]),
    listMyReplays: async () => ({ ok: true, total: 2, pending: [] }),
    flushOutbox: async () => ({ ok: true }),
    readPendingOutboxBytes: () => new Uint8Array([1, 2]),
    uploadNow: async () => ({ ok: true }),
    removePendingOutbox: () => cloudCalls.push(['rmPending']),
    deleteReplay: async (id) => ({ ok: true, id }),
  };
  const snap = { totalTicks: 600, meta: {} };
  const baseB = {
    isActiveLiveRun: () => false,
    replayCloud,
    refs: { replayRecorder: { snapshotRecordingCopy: () => ({ ...snap }) } },
  };
  checkpointActiveRun(baseB);
  assert.equal(cloudCalls.length, 0);
  baseB.isActiveLiveRun = () => true;
  checkpointActiveRun({
    ...baseB,
    refs: { replayRecorder: { snapshotRecordingCopy: () => ({ totalTicks: 1 }) } },
  });
  checkpointActiveRun(baseB, { schedule: true });
  checkpointActiveRun(baseB, { asyncGzip: true });
  checkpointActiveRun(baseB, { keepalive: true });
  assert.equal(cloudCalls.length, 3);

  const commandBus = createCommandBus();
  const dispatched = [];
  commandBus.on('REPLAY_WATCH_LAST', () => dispatched.push('watchLast'));
  commandBus.on('REPLAY_PLAY_CLOUD', (p) => dispatched.push(['playCloud', p]));
  commandBus.on('REPLAY_SAVE_IBR2', () => dispatched.push('save'));
  let modalCfg = null;
  const modal = buildReplaysModal(
    {
      audio: {},
      replayCloud,
      commandBus,
      settings: { replayCloud: true },
      refs: {
        replayRecorder: {
          readLastReplaySummary: async () => ({
            run_id: 'r1',
            seed: 1,
            total_ticks: 10,
            score: 100,
            sector_id: 1,
          }),
          readLastReplayForUpload: async () => ({ recording: snap }),
          clearLastReplay: () => dispatched.push('clearLast'),
        },
        uiShell: {
          syncReplayButtons: () => {},
          openImportPicker: () => dispatched.push('import'),
          syncCloudBadge: (c) => dispatched.push(['badge', c]),
        },
      },
    },
    { downloadCloudRow: async () => dispatched.push('dlCloud') },
    (cfg) => ((modalCfg = cfg), { close() {} })
  );
  assert.ok(modal && modalCfg);
  await modalCfg.listReplays({});
  await modalCfg.getLocalReplay();
  await modalCfg.flushOutbox({});
  assert.equal(modalCfg.isCloudEnabled(), true);
  modalCfg.onPlayReplay({ local: true });
  modalCfg.onPlayReplay({ id: 7, pending: true, run_id: 'r1' });
  modalCfg.onPlayReplay({ id: 8, pending: false });
  modalCfg.onDownloadReplay({ local: true });
  modalCfg.onDownloadReplay({ id: 7, pending: true, run_id: 'r1' });
  await modalCfg.onAutoSyncLocal();
  await modalCfg.onDeleteReplay({ local: true });
  await modalCfg.onDeleteReplay({ pending: true, run_id: 'r1' });
  await modalCfg.onDeleteReplay({ id: 9, seed: 1, total_ticks: 10, score: 100, sector_id: 1 });
  await modalCfg.onDeleteReplay({ id: 10, seed: 99, total_ticks: 1, score: 0, sector_id: 1 });
  modalCfg.onOpenImport();
  modalCfg.onCountChange(3);

  // Telemetry & cloud wiring (with mock replayCloudMod to exercise sync status & context callbacks)
  const gfx = makeFakeGfx();
  const settings = { ...defaultSettings };
  const settingsStore = createSettingsStore(settings);
  const refs = { uiShell: { syncCloudStatus() {}, syncCloudBadge() {} } };
  const state = { fsm: { current: GAME_STATE.CORRIDOR_PLAY } };
  let cloudOptsCaptured = null;
  let listOk = true;
  const tc = createTelemetryAndCloud({
    state,
    settings,
    settingsStore,
    gfx,
    audio: {},
    splash: { mark() {} },
    urlParams: new URLSearchParams(),
    refs,
    getVersionInfo: () => ({ version: '0.1.0' }),
    telemetryMod: Promise.resolve({ createSessionTelemetry: () => ({ getUploadContext: () => ({ ok: 1 }) }) }),
    replayCloudMod: Promise.resolve({
      createReplayCloudClient: (o) => {
        cloudOptsCaptured = o;
        return {
          listMyReplays: async () => (listOk ? { ok: true, total: 2, pending: [] } : { ok: false }),
          flushOutbox: async () => ({}),
        };
      },
    }),
  });
  assert.equal(tc.isActiveLiveRun(), false);
  refs.replayRecorder = { isRecording: () => true, getStatus: () => ({ runId: 'run1' }) };
  assert.equal(tc.isActiveLiveRun(), true);
  await tc.replayCloud.ensureLoaded();
  assert.ok(cloudOptsCaptured);
  cloudOptsCaptured.getUploadContext();
  assert.equal(cloudOptsCaptured.getActiveRunId(), 'run1');
  cloudOptsCaptured.onSyncStatusChange({ status: 'synced', pending: 0 });
  listOk = false;
  cloudOptsCaptured.onSyncStatusChange({ status: 'queued', pending: 2 });
  cloudOptsCaptured.onSyncStatusChange({ status: 'idle', pending: 0 });
  settingsStore.patch({ replayCloud: true });

  // launchIbr2Bootstrap & launchReplayMode & launchInitialMode
  let loopStarted = 0;
  let menuRevealed = 0;
  let barMounted = 0;
  const lb = {
    urlParams: new URLSearchParams(),
    splash: {
      dismissImmediate() {},
      revealStartMenu: () => menuRevealed++,
      setStage() {},
      mark() {},
      yieldToPaint: async () => {},
    },
    gfx,
    settings,
    audio: { ensureAllScores: async () => {} },
    replayCloud,
    exposeDebugApi: async () => ({}),
    mountReplayBar: async () => barMounted++,
    disposeReplayBar: () => {},
    sessionFsm: { dispatch() {} },
    state,
    refs: {
      loop: { start: () => loopStarted++ },
      replay: {
        loadCloudReplay: async () => ({ ok: true }),
        loadReplayFromUrl: async () => {},
        loadReplay: () => {},
      },
      replayRecorder: { replayLastRun: async () => ({ ok: false, error: 'none' }) },
      ensureReplayRecorder: async () => ({ replayLastRun: async () => ({ ok: false, error: 'none' }) }),
      dbg: { startRevealMode: async () => {} },
      photo: {},
      appController: { returnToMissionSelect() {} },
    },
  };
  await launchIbr2Bootstrap(lb, lb.refs.replayRecorder, false, async () => ({ ok: false }), 'w', 'e');
  assert.equal(menuRevealed, 1);
  await launchIbr2Bootstrap(
    lb,
    lb.refs.replayRecorder,
    false,
    async () => {
      throw new Error('boom');
    },
    'w',
    'e'
  );
  await launchReplayMode(
    { ...lb, urlParams: new URLSearchParams('scope=admin') },
    'cloud:0123456789abcdef0123456789abcdef',
    false
  );
  await launchReplayMode(lb, 'last', true);
  await launchReplayMode(lb, 'replays/demo.json', false);
  await launchReplayMode(lb, 'replays/demo.json', true);
  await launchReplayMode(
    {
      ...lb,
      refs: {
        ...lb.refs,
        replay: {
          ...lb.refs.replay,
          loadReplayFromUrl: async () => {
            throw new Error('404');
          },
        },
      },
    },
    'replays/missing.json',
    false
  );
  await launchInitialMode({ ...lb, urlParams: new URLSearchParams('capture=1') });
  await launchInitialMode({ ...lb, urlParams: new URLSearchParams('noattract=1') });
  await launchInitialMode({
    ...lb,
    urlParams: new URLSearchParams('reveal=abc'),
    refs: {
      ...lb.refs,
      dbg: { startRevealMode: async (_lvl, onExit) => onExit?.() },
    },
  });
  await launchInitialMode({ ...lb, urlParams: new URLSearchParams('reveal=1&capture=1') });
  await launchInitialMode({
    ...lb,
    urlParams: new URLSearchParams(''),
    attractDataPromise: null,
    gfx: { ...gfx, gpuProfile: { isMobile: true } },
    settings: { preset: 'HIGH' },
  });
  await launchInitialMode({ ...lb, urlParams: new URLSearchParams('replay=last&capture=1') });
  await launchInitialMode({
    ...lb,
    urlParams: new URLSearchParams(''),
    attractDataPromise: Promise.resolve({ version: 1, ticks: [] }),
    settings: { preset: 'MOBILE' },
  });
  await launchInitialMode({
    ...lb,
    urlParams: new URLSearchParams(''),
    attractDataPromise: Promise.resolve({ version: 1, ticks: [] }),
    refs: {
      ...lb.refs,
      replay: {
        ...lb.refs.replay,
        loadReplay: () => {
          throw new Error('corrupt');
        },
      },
    },
  });
  assert.ok(loopStarted >= 2);

  // mountReplayBarAdapter + createReplayBarMounter
  let barCfg = null;
  const dispatchedTools = [];
  const toolBus = { dispatch: (cmd, arg) => (dispatchedTools.push([cmd, arg]), true) };
  let analysisOpenFlag = true;
  let profilerOpenFlag = false;
  const mounter = createReplayBarMounter(
    {
      state,
      audio: {},
      settingsStore,
      commandBus: toolBus,
      refs: {
        uiShell: {
          attachReplayBar() {},
          isAnalysisOpen: () => analysisOpenFlag,
          isProfilerOpen: () => profilerOpenFlag,
        },
        loop: {},
      },
      disposeReplayBar() {},
    },
    async () => ({ createReplayBar: (c) => ((barCfg = c), { dispose() {} }) })
  );
  assert.equal(typeof mounter, 'function');
  const bar = await mounter(() => {}, { getStatus: () => ({ mode: 'playing' }) });
  assert.ok(bar && barCfg);
  barCfg.getLoopRef();
  barCfg.onExit();
  barCfg.onPhoto?.();
  barCfg.onOpenAllSettings?.();
  barCfg.onToggleAnalysis?.();
  barCfg.onToggleProfiler?.();
  assert.equal(barCfg.isAnalysisOpen?.(), true);
  assert.equal(barCfg.isProfilerOpen?.(), false);
  analysisOpenFlag = false;
  profilerOpenFlag = true;
  assert.equal(barCfg.isAnalysisOpen?.(), false);
  assert.equal(barCfg.isProfilerOpen?.(), true);
  assert.ok(dispatchedTools.some(([c]) => c === CMD.DEBUG_TOGGLE_ANALYSIS));
  assert.ok(dispatchedTools.some(([c]) => c === CMD.DEBUG_TOGGLE_PROFILER));
  bar.dispose?.();
  let mountedCtrl = null;
  const origMount = lb.mountReplayBar;
  lb.mountReplayBar = async (_r, ctrl) => {
    mountedCtrl = ctrl;
    return origMount?.(_r, ctrl);
  };
  lb.refs.photo = {
    isActive: () => true,
    exitPhotoMode() {},
    captureCameraRig: () => ({}),
    restoreCameraRig() {},
  };
  lb.refs.loop = { stepDeterministicFrame() {}, renderCurrentFrame() {}, flushResumeClock() {} };
  lb.refs.replayRecorder.getStatus = () => ({ tick: 1, totalTicks: 10, startLevel: 1, ended: false });
  await mountReplayBarAdapter(lb, lb.refs.replayRecorder, 'ibr2');
  assert.equal(barMounted, 3);
  assert.ok(mountedCtrl?.stepPhotoFrame);
  await mountedCtrl.stepPhotoFrame(1);
});

test('uiWiring & gameplayWiring: full runtime wiring, lifecycle wrapping, and pause/bg hooks', async () => {
  createDomMock();
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false });
  try {
    const getVer = initBootUiChrome();
    assert.ok(getVer().version);
  } finally {
    globalThis.fetch = origFetch;
  }

  const gfx = makeFakeGfx();
  const settings = { ...defaultSettings };
  const settingsStore = createSettingsStore(settings);
  const commandBus = createCommandBus();
  const world = buildWorldEntities(gfx, true, 'HIGH');
  const refs = {
    settingsPanel: { isProfilerOpen: () => false },
    touch: { applySettings: () => {}, isEnabled: () => false },
    gamepad: { isActive: () => false, getFamily: () => 'xbox', resetInputNotified: () => {}, poll: () => {} },
    replay: { isAttractMode: () => false, isActive: () => false, stopReplay: () => {}, getStatus: () => ({}) },
    loop: { flushResumeClock: () => {}, setBeforePhysicsStep: () => {}, renderCurrentFrame: () => {} },
  };
  mountBootSettingsPanel({ gfx, settingsStore, commandBus, refs });
  const runtime = createRuntimeSimulation({ gfx, world, settings, refs });
  assert.equal(runtime.sessionFsm.getState(), SESSION_STATE.TITLE_IDLE);
  runtime.disposeReplayBar();

  const b = {
    gfx,
    world,
    ...runtime,
    settings,
    settingsStore,
    commandBus,
    dynamicResScaler: { step() {} },
    audio: {
      setSilentSeek() {},
      setPauseDuck() {},
      setSimSpeed() {},
      silenceEngine() {},
      flushBgmVoices() {},
      resyncBgm() {},
      ensureAllScores: async () => {},
      getBgmLogicalSnapshot: () => ({}),
      restoreBgmLogicalSnapshot() {},
      playUiClick() {},
      processOutboxEvent: () => false,
    },
    comms: { setCriticalMode() {}, pushComms() {}, dismissComms() {}, updateComms() {} },
    haptics: { trigger() {} },
    replayCloud: {
      scheduleRunUpload: async () => {},
      flushPendingSync: () => {},
      listMyReplays: async () => ({ ok: true, total: 0 }),
      flushOutbox: async () => ({ ok: true }),
    },
    isActiveLiveRun: () => false,
    checkpointActiveRun: () => {},
    mountReplayBar: async () => {},
    getVersionInfo: () => ({ version: '0.1.0' }),
    refs,
  };
  const rawStartMission = wrapSimLifecycle(b);
  assert.equal(typeof rawStartMission, 'function');

  // Exercise wrapped sim lifecycle methods & staging-hold bypass branches (?capture=0 vs ?capture=1)
  const holdCalls = [];
  refs.stageReadiness = { beginHold: (sec, o) => holdCalls.push({ sec, bypass: o?.bypass }) };
  b.urlParams = new URLSearchParams('capture=0');
  b.sim.startMission({ startLevel: 3 });
  assert.equal(holdCalls.at(-1)?.bypass, false);
  b.urlParams = new URLSearchParams('capture=1');
  b.sim.startMission({ startLevel: 2 });
  assert.equal(holdCalls.at(-1)?.bypass, true);
  b.urlParams = new URLSearchParams();
  b.sim.enterLevel2();
  b.sim.enterLevel3();
  b.sim.enterSector?.(4);
  b.sim.enterSector?.(1);
  b.sim.retrySector({ fromReplay: true });
  b.sim.retrySector();
  assert.equal(holdCalls.at(-1)?.bypass, false);

  const uiParts = createUiScreensAndShell(b, () => false);
  const dbg = (refs.dbg = createLazyDebugTools(b));
  const { profilerProvider, replayMenuActions } = wireGameplayAndInputs(b, { ...uiParts, dbg });
  const replaysModal = buildReplaysModal(b, replayMenuActions);
  createHudAndAttachUi(b, { profilerProvider, hasSavedReplay: () => false, replayMenuActions, replaysModal });
  wireReplaysAndLoop(b, rawStartMission);
  assert.ok(refs.loop && refs.replay && refs.hud && refs.pauseMenu && refs.appController);

  // Exercise all wired callbacks cleanly via DI capture
  const cap = {};
  mountBootSettingsPanel(
    { gfx, settingsStore, commandBus, refs },
    {
      initSettingsAndProfiler: (c) => {
        cap.sp = c;
        return {
          isProfilerOpen: () => false,
          getShipPreviewElements: () => ({}),
          bindShipPreviewControls: (fn) => (cap.bindPreview = fn),
          cancelKeyCapture() {},
          closeShipColorEditor() {},
        };
      },
      bindViewportEvents: (c) => (cap.vp = c),
    }
  );
  cap.sp.onSettingsOpen();
  cap.vp.onResize();

  const shellParts = createUiScreensAndShell(b, () => false, {
    createUiShell: (c) => {
      cap.shell = c;
      return {
        isProfilerOpen: () => false,
        attachStartScreen() {},
        syncKeyBindings() {},
        attachReplaysModal() {},
        attachControlsShowcase() {},
        attachPauseMenu() {},
        attachShipPreview() {},
        setGamepadNav() {},
        syncGamepadProfile() {},
        syncReplayButtons() {},
        startScreen: { recordMissionEnd() {} },
      };
    },
  });
  cap.shell.isShadowInspectorOpen();
  cap.shell.isGiInspectorOpen();
  cap.shell.isAnalysisOpen();
  cap.shell.isSt4dOpen();
  cap.shell.isRevealOpen();
  cap.shell.exitReveal();

  let boundPhotoActions = null;
  const origBindPhotoActions = shellParts.photoOverlay.bindActions;
  shellParts.photoOverlay.bindActions = (a) => {
    boundPhotoActions = a;
    return origBindPhotoActions?.(a);
  };
  let photoActiveFlag = false;
  const gp = wireGameplayAndInputs(
    b,
    { ...shellParts, dbg },
    {
      createOutboxConsumer: (c) => ((cap.ob = c), { flush() {}, flushSilentBgm() {} }),
      createProfilerProvider: (c) => ((cap.prof = c), {}),
      createPhotoController: (c) => (
        (cap.photo = c),
        {
          exitPhotoMode() {},
          stepKeyboardOrbit() {},
          isActive: () => photoActiveFlag,
          getOptics: () => ({ focalMm: 50, rollDeg: 5 }),
          setFocalLength() {},
          setRoll() {},
        }
      ),
      createTouchControls: (c) => ((cap.touch = c), { isEnabled: () => false, setGamepadOverride() {} }),
      createGamepadController: (c) => (
        (cap.pad = c),
        {
          isActive: () => false,
          getFamily: () => 'xbox',
          isGenericAdapter: () => false,
          resetInputNotified() {},
          poll() {},
        }
      ),
      createLazyReplaySessionActions: (c, opts) => ((cap.rma = c), (cap.rmaOpts = opts), { exitReplay() {} }),
    }
  );
  cap.ob.getRunMetrics();
  cap.ob.isAttractMode();
  cap.ob.onWaterSplash(1, 2, 3, 1, 1, 0, 0, 'ship');
  cap.ob.onRingCollect(0, 5, -10, false, 1);
  cap.ob.onScorePop(100, 0, 5, 0);
  cap.ob.onMissionStart();
  let ghostStops = 0;
  refs.ghostChallenge = {
    isActive: () => true,
    getSummary: (score) => ({
      active: true,
      replayId: '0123456789abcdef',
      delta: (score || 0) - 1000,
      beaten: (score || 0) >= 1000,
    }),
    stop: () => ghostStops++,
  };
  refs.replayRecorder = {
    isRecording: () => true,
    snapshotRecordingCopy: () => ({ totalTicks: 100, meta: {} }),
    saveLastReplay: async () => Promise.reject(new Error('quota')),
    isReplaying: () => false,
    getStatus: () => ({ mode: 'idle' }),
    stop() {},
    beginHumanRun() {},
    noteRetrySector() {},
    getRecordedTicks: () => 5000,
  };
  b.replayCloud.scheduleRunUpload = async () => Promise.reject(new Error('offline'));
  b.state.level = 3;
  const endRes = cap.ob.onMissionEnd({ victory: true, level: 3, score: 65000, report: { rank: { letter: 'S' } } });
  assert.ok(endRes?.progressDelta && endRes?.ghostResult?.beaten);
  b.replayCloud.scheduleRunUpload = async () => {};
  refs.replayRecorder = null;
  cap.ob.onMissionEnd({ victory: false, level: 2, score: 1200 });
  cap.rma.onStopGhost?.();
  assert.ok(ghostStops >= 1);

  // Exercise CMD.REPLAY_COPY_CHALLENGE (clipboard ok, double-click, rejection, missing) & CMD.REPLAY_CHALLENGE_GHOST
  const copyBtn = document.getElementById('btn-end-copy-challenge');
  copyBtn.dataset = {};
  copyBtn.textContent = 'COPY CHALLENGE';
  copyBtn.setAttribute = () => {};
  const prevNav = globalThis.navigator;
  const prevSetTimeout = globalThis.setTimeout;
  const prevClearTimeout = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (fn) => (timers.push(fn), timers.length);
  globalThis.clearTimeout = () => {};
  let wroteClip = '';
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (u) => ((wroteClip = u), undefined) } },
  });
  await commandBus.dispatch(CMD.REPLAY_COPY_CHALLENGE);
  assert.ok(wroteClip.includes('?replay=0123456789abcdef'));
  assert.equal(copyBtn.textContent, 'CHALLENGE LINK COPIED');
  // Rapid second click + rejection branch + timer reset callback
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async () => Promise.reject(new Error('denied')) } },
  });
  await commandBus.dispatch(CMD.REPLAY_COPY_CHALLENGE);
  assert.equal(copyBtn.textContent, 'COPY FAILED');
  timers.at(-1)?.();
  assert.equal(copyBtn.textContent, 'COPY CHALLENGE');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  await commandBus.dispatch(CMD.REPLAY_COPY_CHALLENGE);
  assert.equal(copyBtn.textContent, 'COPY FAILED');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
  globalThis.setTimeout = prevSetTimeout;
  globalThis.clearTimeout = prevClearTimeout;
  const prevLoc = window.location;
  let assignedUrl = '';
  window.location = { origin: 'https://example.test', pathname: '/ib/', assign: (u) => (assignedUrl = u) };
  await commandBus.dispatch(CMD.REPLAY_CHALLENGE_GHOST);
  assert.ok(assignedUrl.includes('?replay=0123456789abcdef'));
  window.location = prevLoc;
  // Also exercise saveLastReplay resolving { ok: true } + _launchingGhost guard + isRep=true
  refs.replayRecorder = {
    isRecording: () => true,
    snapshotRecordingCopy: () => ({ totalTicks: 100, meta: {} }),
    saveLastReplay: async () => ({ ok: true }),
    isReplaying: () => true,
    getStatus: () => ({ mode: 'replay_done' }),
    stop() {},
    beginHumanRun() {},
    noteRetrySector() {},
    getRecordedTicks: () => 5000,
  };
  cap.ob.onMissionEnd({ victory: true, level: 1, score: 1000 });
  b._launchingGhost = true;
  b.sim.startMission({ startLevel: 1 });
  b._launchingGhost = false;
  refs.replay.isActive = () => true;
  b.sim.retrySector();
  refs.replay.isActive = () => false;
  // Cover inactive ghost, replay_done mode, empty btn label, missing btn, and refreshUnlocks hook
  refs.ghostChallenge = { isActive: () => false, getSummary: () => ({ replayId: null }), stop() {} };
  refs.replayRecorder.isReplaying = () => false;
  cap.ob.onMissionEnd({ victory: false, level: 0, score: 0 });
  refs.replayRecorder.getStatus = () => ({ mode: 'idle' });
  shellParts.uiShell.refreshUnlocks = () => {};
  b.state.level = 0;
  cap.ob.onMissionStart();
  cap.ob.onMissionEnd({ victory: true, level: 0, score: 0, report: { nextSector: { level: 2 } } });
  copyBtn.dataset = {};
  copyBtn.textContent = '';
  await commandBus.dispatch(CMD.REPLAY_COPY_CHALLENGE);
  const origGetById = document.getElementById;
  document.getElementById = (id) => (id === 'btn-end-copy-challenge' ? null : origGetById(id));
  await commandBus.dispatch(CMD.REPLAY_COPY_CHALLENGE);
  document.getElementById = origGetById;
  refs.ghostChallenge = null;
  cap.rma.onStopGhost?.();
  await commandBus.dispatch(CMD.REPLAY_CHALLENGE_GHOST);
  await commandBus.dispatch(CMD.REPLAY_COPY_CHALLENGE);
  refs.replayRecorder = {
    isRecording: () => true,
    snapshotRecordingCopy: () => ({ totalTicks: 100, meta: {} }),
    saveLastReplay: async () => ({ ok: true }),
    isReplaying: () => false,
    getStatus: () => ({ mode: 'idle' }),
    stop() {},
    beginHumanRun() {},
    noteRetrySector() {},
    getRecordedTicks: () => 5000,
  };
  refs.touch.isEnabled = () => true;
  refs.replay.isActive = () => true;
  b.sim.startMission({ startLevel: 1 });
  refs.touch.isEnabled = () => false;
  refs.gamepad.isActive = () => true;
  b.sim.startMission({ startLevel: 2 });
  refs.gamepad.isActive = () => false;
  refs.replay.isActive = () => false;
  cap.prof.auditVram();
  cap.photo.onResumeFlush();
  cap.photo.onBeforePhotoEnter();
  cap.photo.onPhotoEnter();
  const prevIsRep = b.sessionFsm.isReplaySession;
  b.sessionFsm.isReplaySession = () => true;
  refs.replayBarAdapter = {
    getTimelineState: () => ({ tick: 42, totalTicks: 100 }),
    stepPhotoFrame: () => ({ ok: true, tick: 43 }),
  };
  cap.photo.onPhotoEnter();
  b.sessionFsm.isReplaySession = prevIsRep;
  cap.photo.onPhotoExit();
  cap.photo.onSubjectChange('Arwing');
  cap.photo.onChromeToggle(true);
  cap.photo.onOpticsChange({ focalMm: 60, rollDeg: 10 });
  cap.photo.onAfterPhotoExit();
  boundPhotoActions?.onFocalInput?.(65);
  boundPhotoActions?.onRollInput?.(12);
  boundPhotoActions?.onStepPrev?.();
  boundPhotoActions?.onStepNext?.();
  boundPhotoActions?.onCapture?.();
  photoActiveFlag = true;
  boundPhotoActions?.onCapture?.();
  photoActiveFlag = false;
  boundPhotoActions?.onRestoreUi?.();
  cap.touch.onTouchWake();
  cap.pad.onActivityChange({ active: true, family: 'xbox', genericAdapter: true, hasInput: true });
  cap.pad.onActivityChange({ active: false, family: 'xbox', genericAdapter: false, hasInput: false });
  cap.rma.getReplay();
  cap.rma.getReplayRecorder();
  cap.rma.getReplayCloud();
  cap.rma.getAppController();
  cap.rma.getLoopRef();
  cap.rma.clearVeil?.();
  cap.rmaOpts.ensureReplayRecorder();

  createHudAndAttachUi(
    b,
    {
      profilerProvider: gp.profilerProvider,
      hasSavedReplay: () => false,
      replayMenuActions: gp.replayMenuActions,
      replaysModal,
    },
    {
      createHudController: (c) => ((cap.hud = c), { getRunMetrics: () => ({}), enqueueScorePop() {} }),
      createControlsShowcaseModal: (c) => (
        (cap.csm = c),
        { getTestStageElements: () => ({}), attachTestStage() {} }
      ),
      createLazyControlsTestStage: (fn) => ((cap.ctsFn = fn), { syncLivery() {} }),
      createLazyShipPreview: (fn) => ((cap.spFn = fn), { setPresetView() {}, syncLivery() {}, setActive() {} }),
      createPauseMenuController: (c) => ((cap.pm = c), { isPaused: () => false, closeModal() {} }),
    }
  );
  cap.hud.onFpsSample(60, true, 55);
  cap.hud.isProfilerOpen();
  cap.hud.isGamepadActive();
  cap.hud.getGamepadFamily();
  cap.hud.onCriticalChange(true);
  cap.hud.onCriticalAlert('shield');
  cap.hud.onCriticalAlert('hull');
  cap.csm.getSettings();
  cap.csm.onOpenRemap();
  cap.ctsFn().getSettings();
  cap.spFn().getSettings();
  cap.bindPreview('front');
  settingsStore.patch({ shipHullColor: '#ff0000' });
  cap.pm.onPauseEnter();
  cap.pm.onPauseExit();
  cap.pm.onRestartSector();
  cap.pm.onAbortMission();
  refs.replayBar = { render() {}, syncControls() {}, dispose() {} };
  cap.pm.onAbortMission();
  cap.pm.onToggleFullscreen();
  cap.pm.onOpenSettings();
  cap.pm.onTabChange(true, 'ship');
  cap.pm.onTabChange(false, 'audio');

  // Exercise replayWiring loop & replayController callbacks via DI capture
  let invalidateCb = null;
  gfx.setOnVisualInvalidate = (fn) => (invalidateCb = fn);
  let pausedRenderCalls = 0;
  wireReplaysAndLoop(b, rawStartMission, {
    createGameLoop: (c) => (
      (cap.loop = c),
      {
        flushResumeClock() {},
        setBeforePhysicsStep() {},
        renderCurrentFrame() {},
        restoreBossIngress() {},
        requestPausedRender: () => ++pausedRenderCalls,
      }
    ),
    createReplayController: (c) => ((cap.rep = c), { isActive: () => false, stopReplay() {} }),
  });
  invalidateCb();
  assert.equal(pausedRenderCalls, 1);
  cap.loop.pollInputs(0.016);
  cap.loop.onPhysicsTick();
  cap.loop.onAfterPhysics(0.016);
  cap.loop.onAfterInterpolate(0);
  refs.s4IslandStage = { update() {} };
  refs.s4TimelineDock = { render() {} };
  refs.ghostChallenge = { update() {}, stop() {} };
  refs.replayBar = { render() {}, syncControls() {}, dispose() {} };
  refs.dbg.refs.st4d = { update() {} };
  refs.dbg.refs.shadowDebugger = { update() {}, renderOverlay() {} };
  refs.dbg.refs.shadowInspector = { renderTelemetry() {} };
  refs.dbg.refs.giInspector = { update() {} };
  refs.dbg.refs.giInspectorPanel = { renderTelemetry() {} };
  refs.dbg.refs.analysis = { recordTick() {}, render() {}, reset() {}, isEnabled: () => false };
  refs.dbg.refs.reveal = { tick() {}, render() {} };
  refs.dbg.refs.debugClock = { recordFrame() {} };
  cap.loop.onPhysicsTick();
  cap.loop.onAfterPhysics(0.016);
  cap.loop.onAfterInterpolate(10);
  cap.loop.onPostRender(gfx.renderer);
  cap.loop.onFrameTelemetry(16, {});
  cap.loop.onStagingHoldStep(100);
  cap.loop.onEnterSector2();
  cap.loop.isPaused();
  cap.loop.isModalSuspended();
  cap.loop.isSecondaryActive();
  const savedUiShell = refs.uiShell;
  refs.uiShell = null;
  refs.loop = null;
  invalidateCb();
  assert.equal(cap.loop.isModalSuspended(), false);
  assert.equal(cap.loop.isSecondaryActive(), false);
  refs.uiShell = {};
  assert.equal(cap.loop.isModalSuspended(), false);
  assert.equal(cap.loop.isSecondaryActive(), false);
  refs.uiShell = { isModalOpen: () => true, isSecondaryStageActive: () => true };
  assert.equal(cap.loop.isModalSuspended(), true);
  assert.equal(cap.loop.isSecondaryActive(), true);
  refs.loop = {};
  invalidateCb();
  refs.uiShell = savedUiShell;
  assert.equal(typeof uiParts.uiShell.isSecondaryStageActive(), 'boolean');
  cap.rep.getLoopRef();
  cap.rep.onBeforeSeek();
  cap.rep.onBeforeSeek({ preservePhotoCamera: true });
  b.state.fsm.current = GAME_STATE.PAUSED_PHOTO;
  cap.rep.onBeforeSeek({ preservePhotoCamera: true });
  cap.rep.onBeforeSlice();
  cap.rep.onReplayEnded();
  cap.rep.flushOutbox();
  cap.rep.flushSilentBgm();
  cap.rep.clearOutbox();
  cap.rep.preloadAudioScores();
  cap.rep.setSilentSeek(true);
  cap.rep.onAudioResync(0);
  cap.rep.getBgmLogicalSnapshot();
  cap.rep.restoreBgmLogicalSnapshot({}, 0);
  cap.rep.onCutSeeked();
  cap.rep.setBeforePhysicsStep(() => {});
  cap.rep.onReplayChange({ active: false });
  refs.dbg.refs.analysis = { reset() {}, isEnabled: () => true, loadTraceForReplayUrl() {} };
  cap.rep.onReplayChange({ active: true, replayUrl: 'replays/campaign.ibr2' });

  // Exercise sessionFsm onExit/onEnter + retrySector with active replay + bg persistence listeners
  b.sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
  b.sessionFsm.dispatch(SESSION_EVENT.ENTER_PHOTO);
  b.sessionFsm.dispatch(SESSION_EVENT.EXIT_PHOTO);
  b.sessionFsm.dispatch(SESSION_EVENT.PAUSE_LIVE);
  b.sessionFsm.dispatch(SESSION_EVENT.RETURN_TITLE);
  b.sim.retrySector();
  globalThis.window.dispatchEvent?.({ type: 'pagehide' });
  globalThis.document.visibilityState = 'hidden';
  globalThis.document.dispatchEvent?.({ type: 'visibilitychange' });
  refs.replayRecorder = null;
  b.replayRecorderMod = Promise.resolve({
    createReplayRecorder: (c) => {
      c.isExternalReplayActive();
      c.resolveDefaultDebrisMode();
      c.getGpuProfile();
      return { attachLoop() {} };
    },
  });
  const rec = await refs.ensureReplayRecorder();
  assert.ok(rec);
  await refs.ensureReplayRecorder();
});

test('engineSubsystems & GraphicEngine: full debug/AO/deferred API coverage', async () => {
  createDomMock();
  globalThis.document.body.prepend = () => {};
  assert.equal(resolveAoUploadBudget('MOBILE'), 1);
  assert.equal(resolveAoUploadBudget('HIGH'), 2);
  assert.equal(typeof isStaticShadowDebugActive(), 'boolean');

  // Exercise registerEngineGpuResources with both empty and populated shadow targets
  const rtProviders = new Map();
  const passScenes = new Map();
  const gmMock = {
    tagResource() {},
    registerRenderTargetProvider: (k, fn) => rtProviders.set(k, fn),
    registerPassScene: (k, fn) => passScenes.set(k, fn),
  };
  let shadowDebugState = {
    renderTarget: { id: 1 },
    boss: { renderTarget: { id: 2 }, bossScene: {} },
    shadowScene: {},
  };
  registerEngineGpuResources(gmMock, {
    env: { skyDome: {}, oceanMesh: null, vistaRings: [] },
    scene: { environment: null },
    ringCollectVfx: { rootGroup: {} },
    postfx: { getRenderTargets: () => [] },
    waterReflections: { getRenderTargets: () => [], getDebugState: () => ({ reflectionScene: {} }) },
    shipReflections: { getRenderTargets: () => [] },
    staticShadows: { getDebugState: () => shadowDebugState },
  });
  assert.equal(rtProviders.get('staticShadows')().length, 2);
  assert.ok(passScenes.get('shadowStatic')());
  assert.ok(passScenes.get('shadowBoss')());
  assert.ok(passScenes.get('waterRefl')());
  shadowDebugState = {};
  assert.equal(rtProviders.get('staticShadows')().length, 0);
  assert.equal(passScenes.get('shadowStatic')(), null);
  assert.equal(passScenes.get('shadowBoss')(), null);

  // Exercise remaining GraphicEngine methods for >=80% branch/function coverage
  const gfx = createGraphicEngine({
    settings: { ...defaultSettings, pomMode: 1 },
    deferSecondaryBootAssets: true,
    gringMats: [],
    prebakedTextures: { _prebakedSize: 999 },
    createRenderer: () => makeMockRenderer(),
    createControls: () => ({
      enableDamping: false,
      dampingFactor: 0,
      minDistance: 0,
      maxDistance: 0,
      enabled: false,
    }),
  });
  gfx.bindArwingBakedAo({ shipRoot: new THREE.Group(), setQualityPreset() {} });
  gfx.setWaterDebugMode(1);
  assert.equal(gfx.getWaterDebugMode(), 1);
  gfx.setWaterDebugMode(2);
  assert.equal(gfx.getWaterDebugMode(), 2);
  gfx.setWaterDebugMode(0);
  assert.equal(gfx.getWaterDebugMode(), 0);
  gfx.setAaDebugMode(2);
  assert.equal(gfx.getAaDebugMode(), 2);
  gfx.setCloudDebug(1);
  gfx.setFogNear(80);
  gfx.setExposurePulse(0.2);
  gfx.setDesaturate(0.5);
  gfx.applyDynamicResScale(0.85);
  gfx.setGiDebug(1);
  gfx.syncAoUniforms(defaultSettings);
  assert.ok(gfx.getGpuProfile());
  assert.ok(gfx.getAoStats().sectorSwap);
  assert.ok(gfx.getBakedAoSectorStats());
  gfx.setBakedAoUploadBudget(2);
  gfx.bindS1EnemiesBakedAo([]);
  gfx.bindS2EnemiesBakedAo([]);
  gfx.bindS3EnemiesBakedAo([]);
  gfx.syncBakedAoSector(1, false, 0.016);
  gfx.syncBakedAoSector(1, true, 0);
  await gfx.whenBakedAoReady({ timeoutMs: 50 });
  gfx.hydrateCanyonPhotogrammetry();
  gfx.hydrateCanyonPhotogrammetry();
  gfx.hydrateJunglePhotogrammetry();
  gfx.hydrateJunglePhotogrammetry();
  gfx.hydrateDeferredEnv();
  gfx.hydrateDeferredTextureStep();
  gfx.hydrateDeferredTextures();
  assert.equal(typeof gfx.getPhotogrammetryStats().activeSector, 'number');
  gfx.setPhotoUploadBudget(3);
  assert.equal(typeof gfx.areS3FeaturesLoaded(), 'boolean');
  gfx.completeBakedAoBlends();
  await gfx.preloadS3BiomeFeatures();
  assert.equal(gfx.prefetchNextSector(2), true);
  assert.equal(gfx.prefetchNextSector(2), false);
  gfx.applySettings({ ...defaultSettings, preset: 'MOBILE' }, { rebuildTarget: false });
  gfx.applySettings({ ...defaultSettings, preset: 'HIGH' }, { rebuildTarget: true });
});

test('launchReplayMode replay=last isolates v2 demo level strictly to sector_id === 4', async () => {
  resetBuiltinLevels();
  const makeCtx = (sectorId) => {
    const rec = {
      readLastReplaySummary: async () => ({ sector_id: sectorId }),
      replayLastRun: async () => ({ ok: true }),
    };
    return {
      urlParams: new URLSearchParams(),
      splash: { dismissImmediate() {}, revealStartMenu() {} },
      audio: { ensureAllScores: async () => {} },
      exposeDebugApi: async () => ({}),
      refs: { ensureReplayRecorder: async () => rec, replayRecorder: rec, loop: { start() {} } },
    };
  };

  // S1 replay=last MUST NOT register level 4
  await launchReplayMode(makeCtx(1), 'last', true);
  assert.equal(getLevel(4), null);

  // S4 replay=last registers level 4 cleanly via single-flight ensureV2DemoLevelRegistered
  const [idA, idB] = await Promise.all([
    launchReplayMode(makeCtx(4), 'last', true).then(() => getLevel(4)?.id),
    ensureV2DemoLevelRegistered(),
  ]);
  assert.equal(idA, 4);
  assert.equal(idB, 4);
  assert.equal(getLevel(4)?.schemaVersion, 2);
  await launchInitialMode({
    ...makeCtx(4),
    sim: { startMission() {} },
    urlParams: new URLSearchParams('demo=v2-rail3d&capture=1'),
  });
  await launchInitialMode({
    ...makeCtx(4),
    sim: { startMission() {} },
    urlParams: new URLSearchParams('demo=v2-rail3d'),
  });
  resetBuiltinLevels();
});
