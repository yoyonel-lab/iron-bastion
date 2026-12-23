import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createDomMock, createAudioContextMock } from './helpers/mocks.mjs';
import { SIM_EVENT } from '../src/core/outbox.js';
import { defaultSettings } from '../src/core/settings.js';
import { createAudioEngine } from '../src/audio/AudioEngine.js';
import {
  createGraphicEngine,
  applyInterpolatedTransforms,
  updateRollRefractionUniforms,
} from '../src/graphics/GraphicEngine.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createGameState } from '../src/gameplay/state.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';

test('AudioEngine lazy-loads SoundEngine, syncs pending state, and routes all SIM_EVENT.AUDIO_* slots', async () => {
  createDomMock();
  globalThis.document.body.prepend = () => {};
  globalThis.window.AudioContext = createAudioContextMock();
  const audio = createAudioEngine({ ...defaultSettings });
  // Lazy by default: SoundEngine is not loaded synchronously at boot
  assert.equal(audio.sound, null);
  assert.equal(audio.ctx, null);
  assert.equal(audio.isMuted(), false);
  assert.equal(audio.isBgmEnabled(), true);
  assert.equal(audio.setBgmSynthMode('SYNTH'), 'SYNTH');
  assert.equal(audio.getBgmSynthMode(), 'SYNTH');
  assert.equal(audio.toggleMute(), true);
  assert.equal(audio.toggleBgm(), false);
  assert.deepEqual(audio.getAudioState(), { bgmEnabled: false, muted: true });
  audio.muted = true;
  audio.bgmEnabled = false;
  assert.equal(audio.muted, true);
  assert.equal(audio.bgmEnabled, false);
  assert.equal(audio.setSimSpeed(2), 2);
  assert.equal(audio.setSilentSeek(true), true);
  assert.equal(audio.setPauseDuck(true), true);
  // Silent seek drops SFX slots before SoundEngine even loads
  assert.equal(audio.processOutboxEvent({ type: SIM_EVENT.AUDIO_LASER, a: 1, b: 0 }), true);

  audio.init();
  await audio.ensureLoaded();
  assert.ok(audio.sound);
  assert.ok(audio.ctx);
  assert.equal(audio.sound.muted, true);
  assert.equal(audio.sound.bgmEnabled, false);
  assert.equal(audio.sound.bgmSynthMode, 'SYNTH');
  audio.setSilentSeek(false);
  audio.setPauseDuck(false);
  audio.setSimSpeed(1);
  audio.muted = false;
  audio.bgmEnabled = true;
  assert.equal(audio.muted, false);
  assert.equal(audio.bgmEnabled, true);
  audio.syncSettings();
  audio.syncPresetGraph();
  audio.applyVolumes();
  audio.playUiClick(880);
  audio.playBarrelRoll();
  audio.duckForComms();
  audio.playCommsChirp('FOX');
  audio.playVoiceBleep(360);
  audio.silenceEngine();
  assert.equal(typeof audio.toggleBgm(), 'boolean');
  assert.equal(typeof audio.toggleMute(), 'boolean');
  assert.ok(audio.getStats());

  const audioEvents = [
    SIM_EVENT.AUDIO_INIT,
    SIM_EVENT.AUDIO_RESET_BGM,
    SIM_EVENT.AUDIO_UI_CLICK,
    SIM_EVENT.AUDIO_THRUST,
    SIM_EVENT.AUDIO_BOOST,
    SIM_EVENT.AUDIO_BRAKE,
    SIM_EVENT.AUDIO_UPDATE_BGM,
    SIM_EVENT.AUDIO_LASER,
    SIM_EVENT.AUDIO_HOMING,
    SIM_EVENT.AUDIO_ENEMY_FIRE,
    SIM_EVENT.AUDIO_EXPLOSION,
    SIM_EVENT.AUDIO_NOVA_BOMB,
    SIM_EVENT.AUDIO_DEFLECT,
    SIM_EVENT.AUDIO_DAMAGE,
    SIM_EVENT.AUDIO_HIT,
    SIM_EVENT.AUDIO_LOW_SHIELD,
    SIM_EVENT.AUDIO_LOCK_CHIRP,
    SIM_EVENT.AUDIO_RING_CHIME,
    SIM_EVENT.AUDIO_FLYBY,
    SIM_EVENT.AUDIO_FANFARE,
    SIM_EVENT.AUDIO_CROSSFADE_BGM,
    SIM_EVENT.AUDIO_STINGER,
    SIM_EVENT.AUDIO_BOSS_BEAM_CHARGE,
    SIM_EVENT.AUDIO_BOSS_BEAM_FIRE,
    SIM_EVENT.AUDIO_SILENCE_ENGINE,
    SIM_EVENT.AUDIO_ROLL,
  ];
  for (const type of audioEvents) {
    assert.equal(audio.processOutboxEvent({ type, a: 0.5, b: 1, c: 1, s1: 'small' }), true);
  }
  assert.equal(audio.processOutboxEvent({ type: SIM_EVENT.HAPTIC_DAMAGE }), false);
  audio.prewarmBuffers(44100);
  await audio.prewarmBuffersAsync(44100, { stepMs: 0 });
  await audio.ensureScore('phase1');
  await audio.ensureBoss1Score();
  await audio.ensureLevel2Scores();
  await audio.ensureLevel3Scores();
  await audio.ensureAllScores();
  assert.equal(typeof audio.flushBgmVoices(), 'number');
  audio.resyncBgm(0);
  const snap = audio.getBgmLogicalSnapshot();
  audio.restoreBgmLogicalSnapshot(snap, 0);
  audio.getBgmState();

  // Loader failure gracefully returns null/false without poisoning future retries
  let loadAttempts = 0;
  const broken = createAudioEngine({ ...defaultSettings, bgmOrchestral: false }, null, {
    loadSoundEngine: () => {
      loadAttempts++;
      if (loadAttempts === 1) return Promise.reject(new Error('offline'));
      return import('../src/audio/SoundEngine.js');
    },
  });
  assert.equal(await broken.ensureLoaded(), null);
  assert.equal(loadAttempts, 1);
  assert.ok(await broken.ensureLoaded());
  assert.equal(loadAttempts, 2);
});

test('GraphicEngine and createGraphicEngine initialize cleanly with mock WebGLRenderer', () => {
  createDomMock();
  globalThis.document.body.prepend = () => {};
  const g = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  g.add(mesh);

  // Verify precompileSceneShaders & GraphicEngine helpers against injected mock renderer
  const compiled = [];
  const mockCanvas = globalThis.document.createElement('canvas');
  const vec4 = new THREE.Vector4();
  class MockRenderer {
    constructor() {
      this.domElement = mockCanvas;
      this.coordinateSystem = THREE.WebGLCoordinateSystem;
      this.info = { autoReset: true, render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } };
      this.capabilities = { isWebGL2: true, maxTextureSize: 4096, getMaxAnisotropy: () => 8 };
      this.extensions = { has: () => true, get: () => ({}) };
      this.state = { buffers: { depth: { setMask() {} }, color: { setMask() {} } } };
      this.shadowMap = { enabled: false, type: 0, autoUpdate: true };
      this.xr = { enabled: false };
    }
    setPixelRatio() {}
    getPixelRatio() {
      return 1;
    }
    setSize() {}
    getSize(v) {
      return v.set(1280, 720);
    }
    getRenderTarget() {
      return null;
    }
    setRenderTarget() {}
    getActiveCubeFace() {
      return 0;
    }
    getActiveMipmapLevel() {
      return 0;
    }
    getClearColor(c) {
      return c.set(0, 0, 0);
    }
    getClearAlpha() {
      return 1;
    }
    setClearColor() {}
    clear() {}
    compile(s, c) {
      compiled.push([s, c]);
    }
    render() {}
    getViewport(v) {
      return v.copy(vec4);
    }
    setViewport() {}
    getScissor(v) {
      return v.copy(vec4);
    }
    setScissor() {}
    getScissorTest() {
      return false;
    }
    setScissorTest() {}
    getContext() {
      return {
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
      };
    }
  }
  const gfx = createGraphicEngine({
    settings: { ...defaultSettings, pomMode: 0 },
    deferSecondaryBootAssets: true,
    createRenderer: () => new MockRenderer(),
    createControls: () => ({
      enableDamping: false,
      dampingFactor: 0,
      minDistance: 0,
      maxDistance: 0,
      enabled: false,
      mouseButtons: { LEFT: 0, MIDDLE: 1, RIGHT: 2 },
    }),
  });
  assert.equal(gfx.orbitControls.mouseButtons.MIDDLE, THREE.MOUSE.PAN);
  assert.equal(gfx.orbitControls.mouseButtons.RIGHT, THREE.MOUSE.PAN);
  assert.ok(gfx.renderer && gfx.scene && gfx.camera && gfx.postfx && gfx.staticShadows && gfx.gpuManager);
  assert.ok(gfx.gpuManager.collectRenderTargets().length >= 2);
  assert.deepEqual(
    gfx.gpuManager.collectPassScenes().map((p) => p.id),
    ['shadowStatic', 'shadowBoss', 'waterRefl']
  );
  assert.equal(gfx.renderer.shadowMap.enabled, false);
  gfx.syncStaticShadows({ ...defaultSettings, preset: 'MOBILE', staticShadowMode: 1 });
  gfx.setShadowDebug(true);
  assert.equal(gfx.getStaticShadowStats().debug, true);
  gfx.setShadowDebug(false);
  gfx.setWaterReflDebug(true);
  assert.equal(gfx.getWaterReflectionStats().debug, true);
  gfx.setWaterReflDebug(false);
  gfx.setWaterPenDebug(true);
  assert.equal(gfx.getWaterPenetrationStats().debug, true);
  gfx.setWaterPenDebug(false);
  gfx.setAoDebug(true);
  assert.equal(gfx.getAoDebug(), true);
  gfx.setAoDebug(false);
  assert.equal(gfx.getAoDebug(), false);
  // Partial applySettings (missing preset) must preserve active MOBILE upload budget instead of resetting to desktop 2
  gfx.applySettings({ ...defaultSettings, preset: 'MOBILE' });
  assert.equal(gfx.getBakedAoSectorStats().maxUploadsPerFrame, 1);
  gfx.applySettings({ resScale: 0.8 });
  assert.equal(gfx.getBakedAoSectorStats().maxUploadsPerFrame, 1);
  gfx.applySettings({ ...defaultSettings, preset: 'HIGH' });
  assert.equal(gfx.getBakedAoSectorStats().maxUploadsPerFrame, 2);
  gfx.setWaterDebugMode(1);
  assert.equal(gfx.getWaterDebugMode(), 1);
  gfx.setWaterDebugMode(2);
  assert.equal(gfx.getWaterDebugMode(), 2);
  gfx.setWaterDebugMode(0);
  assert.equal(gfx.getWaterDebugMode(), 0);
  gfx.setAaDebugMode(1);
  assert.equal(gfx.getAaDebugMode(), 1);
  gfx.setAaDebugMode(2);
  assert.equal(gfx.getAaDebugMode(), 2);
  gfx.setAaDebugMode(3);
  assert.equal(gfx.getAaDebugMode(), 3);
  gfx.setAaDebugMode(0);
  assert.equal(gfx.getAaDebugMode(), 0);
  gfx.setCloudDebug(1);
  assert.equal(gfx.getCloudDebug(), 1);
  gfx.setCloudDebug(2);
  assert.equal(gfx.getCloudDebug(), 2);
  gfx.setCloudDebug(3);
  assert.equal(gfx.getCloudDebug(), 3);
  gfx.setCloudDebug(0);
  assert.equal(gfx.getCloudDebug(), 0);
  const wfBox = new THREE.BoxGeometry(1, 1, 1);
  const wfOpaque = new THREE.Mesh(wfBox, new THREE.MeshStandardMaterial());
  const wfVfx = new THREE.Mesh(wfBox, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.5 }));
  const wfMulti = new THREE.Mesh(wfBox, [
    new THREE.MeshStandardMaterial(),
    new THREE.MeshBasicMaterial({ transparent: true }),
  ]);
  gfx.scene.add(wfOpaque, wfVfx, wfMulti);
  const skyDome = gfx.scene.children.find((c) => c.geometry?.type === 'SphereGeometry');
  assert.equal(gfx.getWireframe(), false);
  assert.equal(gfx.setWireframe(true), true);
  assert.equal(gfx.getWireframe(), true);
  assert.equal(wfOpaque.material.wireframe, true);
  assert.equal(wfMulti.material[0].wireframe, true);
  assert.equal(wfMulti.material[1].wireframe, false);
  assert.equal(wfVfx.material.wireframe, false);
  assert.equal(gfx.oceanMat.wireframe, false);
  if (skyDome?.material) assert.equal(skyDome.material.wireframe, false);
  assert.equal(gfx.setWireframe(false), false);
  assert.equal(gfx.getWireframe(), false);
  assert.equal(wfOpaque.material.wireframe, false);
  assert.equal(wfMulti.material[0].wireframe, false);
  gfx.scene.remove(wfOpaque, wfVfx, wfMulti);
  gfx.applySettings({ ...defaultSettings, pomMode: 1, exposure: 1.15 }, { rebuildTarget: false });
  assert.equal(gfx.renderer.toneMappingExposure, 1.15);
  gfx.setExposurePulse(0.2);
  gfx.setDesaturate(0.5);
  gfx.setFogNear(50);
  const dyn = new THREE.Group();
  const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const arenas = createWorldArenas(dyn, { venomMap: tex, armorMap: tex });
  const dummyBoss = { root: new THREE.Group() };
  dummyBoss.root.visible = false;
  const dummyScenery = [{ mesh: new THREE.Group() }];
  dummyScenery[0].mesh.visible = false;
  const beforeCompileCount = compiled.length;
  gfx.precompileSceneShaders({
    bosses: [dummyBoss],
    sceneryLists: [dummyScenery],
    arenas,
    arwing: { rollRibbon: new THREE.Group() },
  });
  assert.equal(compiled.length, beforeCompileCount + 1);
  assert.equal(dummyBoss.root.visible, false);
  assert.equal(dummyScenery[0].mesh.visible, false);
  assert.equal(gfx.hydrateDeferredEnv(1), true);
  assert.equal(gfx.hydrateDeferredEnv(2), true);
  assert.equal(gfx.hydrateDeferredEnv(), false);
  assert.equal(gfx.hydrateDeferredTextureStep().hydrated, true);
  assert.equal(gfx.hydrateDeferredTextures(), true);
  assert.equal(gfx.hydrateDeferredTextures(), false);
  assert.ok(gfx.getGpuProfile());
});

test('precompileSceneShadersAsync uses time-budgeted sync slicing without KHR_parallel_shader_compile and batched compileAsync when available', async () => {
  createDomMock();
  const makeGfx = ({ hasParallel, onCompile, onCompileAsync }) => {
    class MockRenderer {
      constructor() {
        this.domElement = document.createElement('canvas');
        this.coordinateSystem = THREE.WebGLCoordinateSystem;
        this.info = { autoReset: true, reset() {}, render: { calls: 0, triangles: 0 } };
        this.shadowMap = { enabled: false, type: 0 };
        this.xr = { enabled: false };
        this.capabilities = { isWebGL2: true, maxTextureSize: 4096, getMaxAnisotropy: () => 8 };
        this.extensions = { has: () => true, get: () => ({}) };
        this.state = { buffers: { depth: { setMask() {} }, color: { setMask() {} } } };
      }
      setPixelRatio() {}
      setSize() {}
      getSize(v) {
        return v.set(640, 360);
      }
      getPixelRatio() {
        return 1;
      }
      getRenderTarget() {
        return null;
      }
      setRenderTarget() {}
      getActiveCubeFace() {
        return 0;
      }
      getActiveMipmapLevel() {
        return 0;
      }
      getClearColor(c) {
        return c.set(0, 0, 0);
      }
      getClearAlpha() {
        return 1;
      }
      setClearColor() {}
      clear() {}
      render() {}
      compile(obj) {
        onCompile?.(obj);
      }
      async compileAsync(obj) {
        onCompileAsync?.(obj);
      }
      getViewport(v) {
        return v.set(0, 0, 640, 360);
      }
      setViewport() {}
      getScissor(v) {
        return v.set(0, 0, 640, 360);
      }
      setScissor() {}
      getScissorTest() {
        return false;
      }
      setScissorTest() {}
      getContext() {
        return {
          getExtension: (name) => (hasParallel && name === 'KHR_parallel_shader_compile' ? {} : null),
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
        };
      }
    }
    return createGraphicEngine({
      settings: { ...defaultSettings, pomMode: 0 },
      createRenderer: () => new MockRenderer(),
      createControls: () => ({
        enableDamping: false,
        dampingFactor: 0,
        minDistance: 0,
        maxDistance: 0,
        enabled: false,
      }),
    });
  };

  const scenery = Array.from({ length: 6 }, () => ({ mesh: new THREE.Group() }));

  // 1) No KHR_parallel_shader_compile -> time-budgeted sync slices (heavy objects compile 1 per slice, light pack together)
  let fakeClockMs = 0;
  const sliceLog = [];
  let compiledSync = 0;
  const costs = [10, 2, 2, 2, 12, 1];
  const gfxSync = makeGfx({
    hasParallel: false,
    onCompile: () => {
      const cost = costs[compiledSync] ?? 1;
      sliceLog.push({ idx: compiledSync, startMs: fakeClockMs, cost });
      fakeClockMs += cost;
      compiledSync++;
    },
  });
  // Reset counters after createGraphicEngine PMREM setup
  compiledSync = 0;
  fakeClockMs = 0;
  sliceLog.length = 0;
  // Capture real yield count via macrotask ticks between sync slices
  const origSetTimeout = globalThis.setTimeout;
  let yields = 0;
  globalThis.setTimeout = (fn, ms, ...rest) => {
    if (ms === 1) yields++;
    return origSetTimeout(fn, 0, ...rest);
  };
  try {
    await gfxSync.precompileSceneShadersAsync(
      { sceneryLists: [scenery] },
      { batchSize: 16, yieldMs: 1, syncBudgetMs: 6, nowFn: () => fakeClockMs }
    );
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
  assert.equal(compiledSync, 6);
  // Costs [10] -> yield, [2,2,2] (total 6 >= 6) -> yield, [12] -> yield, [1] -> done => 3 yields
  assert.equal(yields, 3);

  // 2) With KHR_parallel_shader_compile -> uses compileAsync in batches of batchSize
  let asyncCalls = 0;
  const gfxParallel = makeGfx({
    hasParallel: true,
    onCompileAsync: () => {
      asyncCalls++;
    },
  });
  await gfxParallel.precompileSceneShadersAsync(
    { sceneryLists: [scenery], includeEnv: true, includeVistaRings: 0 },
    { batchSize: 4, yieldMs: 0, expandLeaves: false }
  );
  assert.equal(asyncCalls, 6 + 11 + 1);

  // 3) B1: expandLeaves deduplicates Group child meshes by material & enforces maxItemsPerSlice
  const compiledLeaves = [];
  const gfxDedup = makeGfx({
    hasParallel: false,
    onCompile: (obj) => compiledLeaves.push(obj),
  });
  compiledLeaves.length = 0;
  const matA = new THREE.MeshBasicMaterial();
  const matB = new THREE.MeshBasicMaterial();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const bossGroup = new THREE.Group();
  bossGroup.add(new THREE.Mesh(geo, matA));
  bossGroup.add(new THREE.Mesh(geo, matA)); // duplicate material -> skipped
  bossGroup.add(new THREE.Mesh(geo, matB));
  bossGroup.add(new THREE.Mesh(geo, matB)); // duplicate material -> skipped
  await gfxDedup.precompileSceneShadersAsync(
    { bosses: [{ root: bossGroup }] },
    { yieldMs: 0, syncBudgetMs: 99, maxItemsPerSlice: 1, expandLeaves: true }
  );
  assert.equal(compiledLeaves.length, 2);
  assert.equal(compiledLeaves[0].material, matA);
  assert.equal(compiledLeaves[1].material, matB);

  // 4) B1: checkShaderErrors defaults to false and can be opted in
  const dbgRendererOff = { debug: { checkShaderErrors: true } };
  const dbgRendererOn = { debug: { checkShaderErrors: false } };
  const makeDbgGfx = (dbgTarget, checkShaderErrors) =>
    createGraphicEngine({
      settings: { ...defaultSettings, pomMode: 0 },
      checkShaderErrors,
      createRenderer: () => {
        const r = new (class {
          constructor() {
            this.domElement = document.createElement('canvas');
            this.coordinateSystem = THREE.WebGLCoordinateSystem;
            this.debug = dbgTarget.debug;
            this.info = { autoReset: true, reset() {}, render: { calls: 0, triangles: 0 } };
            this.shadowMap = { enabled: false, type: 0 };
            this.xr = { enabled: false };
            this.capabilities = { isWebGL2: true, maxTextureSize: 4096, getMaxAnisotropy: () => 8 };
            this.extensions = { has: () => true, get: () => ({}) };
            this.state = { buffers: { depth: { setMask() {} }, color: { setMask() {} } } };
          }
          setPixelRatio() {}
          setSize() {}
          getSize(v) {
            return v.set(640, 360);
          }
          getPixelRatio() {
            return 1;
          }
          getRenderTarget() {
            return null;
          }
          setRenderTarget() {}
          getActiveCubeFace() {
            return 0;
          }
          getActiveMipmapLevel() {
            return 0;
          }
          getClearColor(c) {
            return c.set(0, 0, 0);
          }
          getClearAlpha() {
            return 1;
          }
          setClearColor() {}
          clear() {}
          render() {}
          compile() {}
          getViewport(v) {
            return v.set(0, 0, 640, 360);
          }
          setViewport() {}
          getScissor(v) {
            return v.set(0, 0, 640, 360);
          }
          setScissor() {}
          getScissorTest() {
            return false;
          }
          setScissorTest() {}
          getContext() {
            return {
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
            };
          }
        })();
        return r;
      },
      createControls: () => ({
        enableDamping: false,
        dampingFactor: 0,
        minDistance: 0,
        maxDistance: 0,
        enabled: false,
      }),
    });
  makeDbgGfx(dbgRendererOff, undefined);
  assert.equal(dbgRendererOff.debug.checkShaderErrors, false);
  makeDbgGfx(dbgRendererOn, true);
  assert.equal(dbgRendererOn.debug.checkShaderErrors, true);
});

test('applyInterpolatedTransforms drives phaseInvuln halo, weaponsHold reticles, dying & shipDestroyed states', () => {
  createDomMock();
  const group = new THREE.Group();
  const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const arenas = createWorldArenas(group, { venomMap: tex, armorMap: tex });
  const arwing = createArwingRig();
  const { state, kin } = createGameState();
  const camera = new THREE.PerspectiveCamera();
  camera.setFocalLength(20);
  const orbitControls = { enabled: false, update() {} };
  const run = (liveTime = 1.0) =>
    applyInterpolatedTransforms({
      alpha: 0.5,
      liveTime,
      state,
      kin,
      arwing,
      camera,
      orbitControls,
      sceneryList: [],
      speedLines: null,
      arenas,
    });

  // 1. Phase invulnerability steady + fast-blink end window -> calm shroud halo visible (disc hidden)
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  state.phaseInvulnTimer = 2.0;
  run(0.5);
  assert.equal(arwing.rollRibbon.visible, true);
  assert.equal(arwing.rollVortex.disc.visible, false);
  assert.ok(arwing.rollVortex.uniforms.uOpacity.value > 0);
  assert.equal(arwing.rollVortex.uniforms.uPhaseMode.value, 1);
  state.phaseInvulnTimer = 0.3;
  run(1.1);
  assert.equal(arwing.rollRibbon.visible, true);

  // 2. Barrel roll takes priority over phase shield and enables motion-blur vortex disc
  state.rollTimer = 0.25;
  run(1.2);
  assert.equal(arwing.rollVortex.disc.visible, true);
  assert.equal(arwing.rollVortex.uniforms.uPhaseMode.value, 0);
  assert.ok(arwing.rollVortex.uniforms.uOpacity.value > 0.5);
  state.rollTimer = 0;
  state.phaseInvulnTimer = 0;

  // 3. weaponsHold (BOSS_APPROACH) hides 3D aim reticles and clears hex ribbon
  forceGameState(state, GAME_STATE.BOSS_APPROACH);
  run(1.3);
  assert.equal(arwing.rollRibbon.visible, false);
  assert.equal(arwing.reticleNear.visible, false);
  assert.equal(arwing.reticleFar.visible, false);
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  run(1.4);
  assert.equal(arwing.reticleNear.visible, true);

  // 4. DYING_DIVE disables engine plume, contrails, reticles and hex ribbon; DYING_DETONATE hides shipRoot
  forceGameState(state, GAME_STATE.DYING_DIVE);
  run(1.5);
  assert.equal(arwing.plumeGroup.visible, false);
  assert.equal(arwing.contrailMat.opacity, 0);
  assert.equal(arwing.reticleNear.visible, false);
  assert.equal(arwing.rollRibbon.visible, false);
  forceGameState(state, GAME_STATE.DYING_DETONATE);
  run(1.6);
  assert.equal(arwing.shipRoot.visible, false);

  // 5. Screen-space barrel-roll & wing RCS air-jet refraction uniform projection
  const cinematicPass = {
    uniforms: {
      uRollWarp: { value: new THREE.Vector4(0.5, 0.5, 0, 0) },
      uRollWarpMeta: { value: new THREE.Vector4(1, 0, 16 / 9, 0) },
      uRcsJet0: { value: new THREE.Vector4(0.5, 0.5, 0.05, 0) },
      uRcsJet1: { value: new THREE.Vector4(0.5, 0.5, 0.05, 0) },
      uRcsDir: { value: new THREE.Vector4(0, 1, 0, -1) },
    },
  };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  arwing.shipRoot.position.set(0, 6.5, 0);
  camera.position.set(0, 8.8, 13.5);
  camera.lookAt(0, 6.5, 0);
  camera.aspect = 16 / 9;
  camera.updateProjectionMatrix();
  state.rollTimer = 0;
  kin.bankAcc = 0;
  run(1.7);
  assert.equal(arwing.rcsThrusters.mesh.visible, false);
  updateRollRefractionUniforms(cinematicPass, arwing, camera, state);
  assert.equal(cinematicPass.uniforms.uRollWarp.value.w, 0);
  assert.equal(cinematicPass.uniforms.uRcsJet0.value.w, 0);
  assert.equal(cinematicPass.uniforms.uRcsJet1.value.w, 0);

  // Wing bank +Z impulse fires L_UP (0) + R_DN (3) and projects both screen-space air-blast cones
  kin.bankAcc = 180;
  run(1.8);
  const jp = arwing.rcsThrusters.uniforms.uJetPower.value;
  assert.equal(arwing.rcsThrusters.mesh.visible, true);
  assert.ok(jp[0] > 0.8);
  assert.ok(jp[3] > 0.8);
  assert.equal(jp[1], 0);
  updateRollRefractionUniforms(cinematicPass, arwing, camera, state);
  assert.ok(cinematicPass.uniforms.uRcsJet0.value.w > 0.8);
  assert.ok(cinematicPass.uniforms.uRcsJet1.value.w > 0.8);

  // Detached left wing cuts left RCS jet while right wing stays active; -Z bank flips to R_UP (2)
  state.shipDamage.parts.wing_inner_l.detached = true;
  kin.bankAcc = -180;
  run(1.85);
  assert.equal(jp[1], 0);
  assert.ok(jp[2] > 0.8);
  updateRollRefractionUniforms(cinematicPass, arwing, camera, state);
  assert.ok(cinematicPass.uniforms.uRcsJet0.value.w > 0.8);
  assert.equal(cinematicPass.uniforms.uRcsJet1.value.w, 0);
  state.shipDamage.parts.wing_inner_l.detached = false;
  kin.bankAcc = 0;

  // Rapid strafe (+X -> SIDE_L[4]), climb (+Y -> L_DN[1] + R_DN[3]), brake (BRAKE[6,7]), boost (BOOST[8,9])
  kin.shipAccX = 220;
  kin.shipAccY = 180;
  state.wasBraking = true;
  kin.speedAcc = -180;
  run(1.87);
  assert.ok(jp[4] > 0.8);
  assert.equal(jp[5], 0);
  assert.ok(jp[1] > 0.8 && jp[3] > 0.8);
  assert.ok(jp[6] > 0.8 && jp[7] > 0.8);
  state.wasBraking = false;
  state.wasBoosting = true;
  kin.speedAcc = 220;
  kin.shipAccX = -220;
  kin.shipAccY = -180;
  run(1.88);
  assert.ok(jp[5] > 0.8);
  assert.ok(jp[0] > 0.8 && jp[2] > 0.8);
  assert.ok(jp[8] > 0.8 && jp[9] > 0.8);
  state.wasBoosting = false;
  kin.shipAccX = 0;
  kin.shipAccY = 0;
  kin.speedAcc = 0;

  // Barrel roll ignition (p ~ 0.22) fires +rollDir couple, counter-brake (p ~ 0.76) fires opposite couple
  state.rollDuration = 0.42;
  state.rollDir = 1;
  state.rollTimer = 0.33;
  run(1.9);
  assert.ok(jp[0] > 0.5 && jp[3] > 0.5);
  state.rollTimer = 0.1;
  run(2.0);
  assert.ok(jp[1] > 0.5 && jp[2] > 0.5);

  // Mid-roll refraction projection + deflect flash
  state.rollTimer = 0.21;
  state.rollDir = -1;
  state.rollDeflectFlash = 0.09;
  run(2.05);
  updateRollRefractionUniforms(cinematicPass, arwing, camera, state);
  assert.ok(cinematicPass.uniforms.uRollWarp.value.w > 0.8);
  assert.ok(cinematicPass.uniforms.uRollWarp.value.z > 0.08);
  assert.equal(cinematicPass.uniforms.uRollWarpMeta.value.x, -1);

  // Behind camera -> zeroes screen-space projections cleanly
  kin.bankAcc = 180;
  state.rollTimer = 0;
  run(2.1);
  camera.position.set(0, 8.8, -40);
  camera.lookAt(0, 6.5, -80);
  camera.updateMatrixWorld(true);
  updateRollRefractionUniforms(cinematicPass, arwing, camera, state);
  assert.equal(cinematicPass.uniforms.uRcsJet0.value.w, 0);
  assert.equal(cinematicPass.uniforms.uRcsJet1.value.w, 0);

  camera.position.set(0, 8.8, -40);
  camera.lookAt(0, 6.5, -100);
  updateRollRefractionUniforms(cinematicPass, arwing, camera, state);
  assert.equal(cinematicPass.uniforms.uRollWarp.value.w, 0);
});
