import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import {
  resolveAdaptiveStagePolicy,
  evaluateStageReadiness,
  createStageReadinessController,
} from '../src/app/stageReadiness.js';
import { createSectorBannerController } from '../src/ui/sectorBanner.js';
import { createPhotogrammetryHydrators } from '../src/graphics/graphicsAssetsInit.js';
import { createEnvironment } from '../src/graphics/environment.js';
import { buildTextures } from '../src/graphics/proceduralTextures.js';
import {
  buildWorldEntities,
  scheduleSecondaryPrecompile,
  scheduleSector3BackgroundWarmup,
} from '../src/app/sectorLifecycle.js';
import { createGameLoop } from '../src/app/loop.js';
import { createGameState } from '../src/gameplay/state.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createSpeedLines } from '../src/entities/scenery.js';
import {
  resetWarmupTelemetry,
  setWarmupTelemetryEnabled,
  getWarmupTelemetrySnapshot,
} from '../src/core/warmupTelemetry.js';
import { computeWarmupMetrics, formatWarmupMarkdownReport } from '../scripts/lib/warmup_metrics.mjs';

createDomMock();

function makeMockRenderer() {
  const vec4 = new THREE.Vector4();
  return {
    coordinateSystem: THREE.WebGLCoordinateSystem,
    capabilities: { isWebGL2: true, maxTextureSize: 4096 },
    extensions: { has: () => true, get: () => ({}) },
    state: { buffers: { depth: { setMask() {} }, color: { setMask() {} } } },
    getContext: () => ({ getExtension: () => null }),
    getPixelRatio: () => 1,
    setPixelRatio() {},
    setSize() {},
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
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    outputColorSpace: THREE.SRGBColorSpace,
    shadowMap: { enabled: false, autoUpdate: true },
    xr: { enabled: false },
  };
}

function makeFakeGfxBase() {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 315);
  return {
    scene,
    textures: buildTextures(),
    materials: {},
    oceanMat: new THREE.MeshBasicMaterial(),
    gpuManager: { tagResource() {} },
    staticShadows: { registerSectorCasters() {} },
    waterReflections: { registerArwingProxy() {}, registerSectorProxies() {} },
    shipReflections: { bindArwing() {} },
    precomputedGi: { registerSector() {} },
    bindArwingBakedAo() {},
    bindS1EnemiesBakedAo() {},
    bindS2EnemiesBakedAo() {},
    bindS3EnemiesBakedAo() {},
    hydrateDeferredEnv: () => false,
    hydrateDeferredTextureStep: () => ({ hydrated: false, done: true }),
    preloadS3BiomeFeatures: async () => true,
    precompileSceneShadersAsync: async () => {},
  };
}

test('resolveAdaptiveStagePolicy selects mobile vs desktop budgets, timeouts, and PMREM eviction', () => {
  const mob = resolveAdaptiveStagePolicy({ preset: 'MOBILE' });
  assert.equal(mob.tier, 'mobile');
  assert.equal(mob.maxHoldMs, 3600);
  assert.equal(mob.bannerDelayMs, 300);
  assert.deepEqual(
    [mob.livePhotoBudget, mob.holdPhotoBudget, mob.liveAoBudget, mob.holdAoBudget, mob.evictInactivePmrem],
    [1, 2, 1, 2, true]
  );

  const mobFlag = resolveAdaptiveStagePolicy({ preset: 'HIGH', isMobile: true });
  assert.equal(mobFlag.tier, 'mobile');

  const desk = resolveAdaptiveStagePolicy({ preset: 'HIGH', isMobile: false });
  assert.equal(desk.tier, 'desktop');
  assert.equal(desk.maxHoldMs, 2400);
  assert.equal(desk.bannerDelayMs, 300);
  assert.deepEqual(
    [desk.livePhotoBudget, desk.holdPhotoBudget, desk.liveAoBudget, desk.holdAoBudget, desk.evictInactivePmrem],
    [2, 4, 2, 4, false]
  );
});

test('evaluateStageReadiness validates all 5 checks, partial progress, S3 lazyBiome, and failed settlement', () => {
  assert.equal(evaluateStageReadiness(null, 1).ready, true);
  assert.equal(evaluateStageReadiness(null, 1).progressPct, 100);

  const gfx = {
    getPhotogrammetryStats: () => ({
      activeSector: 3,
      expectedPacks: 4,
      loadedPacks: 2,
      failedPacks: 1,
      pendingApplies: 0,
      settled: false,
      ready: false,
    }),
    getBakedAoSectorStats: () => ({
      activeSector: 3,
      inFlight: 1,
      pendingUploads: 1,
      residentCount: 2,
    }),
    getBiomeRuntimeState: () => ({ pmremBiome: 2 }),
    areS3FeaturesLoaded: () => false,
    getStaticShadowStats: () => ({ waterSoftShadow: { enabled: true, ready: false } }),
  };

  const s3Snap = evaluateStageReadiness(gfx, 3);
  assert.equal(s3Snap.ready, false);
  assert.deepEqual(s3Snap.checks, {
    photo: false,
    bakedAo: false,
    pmrem: false,
    lazyBiome: false,
    waterShadow: false,
  });
  assert.ok(s3Snap.progressPct > 0 && s3Snap.progressPct < 100);

  // Sector 1 ignores S3 lazyBiome and accepts settled-with-failures photogrammetry
  const gfxReady = {
    getPhotogrammetryStats: () => ({
      activeSector: 1,
      expectedPacks: 3,
      loadedPacks: 2,
      failedPacks: 1,
      pendingApplies: 0,
      settled: true,
      ready: false,
    }),
    getBakedAoSectorStats: () => ({ activeSector: 1, inFlight: 0, pendingUploads: 0, residentCount: 4 }),
    getBiomeRuntimeState: () => ({ pmremBiome: 1 }),
    areS3FeaturesLoaded: () => false,
    getStaticShadowStats: () => ({ waterSoftShadow: { enabled: false, ready: false } }),
  };
  const s1Snap = evaluateStageReadiness(gfxReady, 1);
  assert.equal(s1Snap.ready, true);
  assert.equal(s1Snap.progressPct, 100);

  // Wrong activeSector marks photo/bakedAo incomplete with 0 partial ratio
  const wrongSec = evaluateStageReadiness(gfxReady, 2);
  assert.equal(wrongSec.ready, false);
  assert.equal(wrongSec.checks.photo, false);
  assert.equal(wrongSec.checks.bakedAo, false);
  assert.equal(wrongSec.checks.pmrem, false);
  assert.equal(wrongSec.checks.lazyBiome, true);

  // Custom Studio biome (pmremBiome > 3) satisfies pmrem check without staging hang
  const studioGfx = {
    ...gfxReady,
    getBiomeRuntimeState: () => ({ pmremBiome: 4 }),
  };
  assert.equal(evaluateStageReadiness(studioGfx, 1).checks.pmrem, true);
  assert.equal(evaluateStageReadiness(studioGfx, 1).ready, true);
});

test('createStageReadinessController handles already_ready, bypass, hold->banner->ready, timeout, and cancelHold', () => {
  setWarmupTelemetryEnabled(true);
  resetWarmupTelemetry();
  let t = 100;
  const log = [];
  const state = { stagingHold: false, fixedVisualStep: false, attractMode: false };
  let isReady = true;
  const gfx = {
    gpuProfile: { isMobile: false },
    getPhotogrammetryStats: () => ({
      activeSector: 2,
      expectedPacks: 2,
      loadedPacks: isReady ? 2 : 0,
      failedPacks: 0,
      pendingApplies: 0,
      settled: isReady,
    }),
    getBakedAoSectorStats: () => ({
      activeSector: 2,
      inFlight: isReady ? 0 : 1,
      pendingUploads: 0,
      residentCount: 1,
    }),
    getBiomeRuntimeState: () => ({ pmremBiome: 2 }),
    getStaticShadowStats: () => ({ waterSoftShadow: { enabled: true, ready: true } }),
    setPhotoUploadBudget: (n) => log.push(['photoBudget', n]),
    setBakedAoUploadBudget: (n) => log.push(['aoBudget', n]),
    completeBakedAoBlends: () => log.push(['completeBlends']),
  };
  const sectorBanner = {
    setTransitionVeil: (a, bg) => log.push(['veil', a, bg]),
    showStagingBanner: (lvl, pct) => log.push(['showBanner', lvl, pct]),
    updateStagingProgress: (pct) => log.push(['updateBanner', pct]),
    hideStagingBanner: () => log.push(['hideBanner']),
  };
  const loop = { flushResumeClock: () => log.push(['flushClock']) };

  const ctrl = createStageReadinessController({
    state,
    gfx,
    sectorBanner,
    getLoop: () => loop,
    settings: { preset: 'HIGH' },
    now: () => t,
  });

  try {
    // 1. already_ready fast-path (0 ms)
    assert.equal(ctrl.beginHold(2), false);
    assert.equal(state.stagingHold, false);
    assert.equal(getWarmupTelemetrySnapshot().readiness.stageHold.reason, 'already_ready');

    // 2. bypass in fixedVisualStep / attractMode / explicit flag
    isReady = false;
    assert.equal(ctrl.beginHold(2, { bypass: true }), false);
    assert.equal(getWarmupTelemetrySnapshot().readiness.stageHold.reason, 'bypass');
    state.fixedVisualStep = true;
    assert.equal(ctrl.beginHold(2), false);
    state.fixedVisualStep = false;
    state.attractMode = true;
    assert.equal(ctrl.beginHold(2), false);
    state.attractMode = false;

    // 3. hold -> banner at 300ms -> release on ready
    resetWarmupTelemetry();
    log.length = 0;
    assert.equal(ctrl.beginHold(2), true);
    assert.equal(ctrl.isHolding(), true);
    assert.equal(state.stagingHold, true);
    assert.deepEqual(log.slice(0, 3), [
      ['photoBudget', 4],
      ['aoBudget', 4],
      ['veil', 0.92, '#050a12'],
    ]);

    t = 250;
    assert.equal(ctrl.stepHold(t), true);
    assert.equal(
      log.some((e) => e[0] === 'showBanner'),
      false
    );

    t = 420;
    assert.equal(ctrl.stepHold(t), true);
    assert.ok(log.some((e) => e[0] === 'showBanner' && e[1] === 2));

    t = 500;
    assert.equal(ctrl.stepHold(t), true);
    assert.ok(log.some((e) => e[0] === 'updateBanner'));

    isReady = true;
    t = 650;
    assert.equal(ctrl.stepHold(t), false);
    assert.equal(ctrl.isHolding(), false);
    assert.equal(state.stagingHold, false);
    assert.ok(log.some((e) => e[0] === 'photoBudget' && e[1] === 2));
    assert.ok(log.some((e) => e[0] === 'aoBudget' && e[1] === 2));
    assert.ok(log.some((e) => e[0] === 'completeBlends'));
    assert.ok(log.some((e) => e[0] === 'hideBanner'));
    assert.ok(log.some((e) => e[0] === 'veil' && e[1] === 0));
    assert.ok(log.some((e) => e[0] === 'flushClock'));
    const endEv = getWarmupTelemetrySnapshot().events.find((e) => e.name === 'stageHoldEnd');
    assert.equal(endEv.meta.reason, 'ready');
    assert.equal(endEv.meta.holdMs, 550);

    // 4. bounded timeout release on stalled asset
    isReady = false;
    resetWarmupTelemetry();
    log.length = 0;
    t = 1000;
    assert.equal(ctrl.beginHold(2), true);
    assert.equal(ctrl.stepHold(3400), false);
    assert.equal(state.stagingHold, false);
    assert.equal(
      log.some((e) => e[0] === 'completeBlends'),
      false
    );
    assert.equal(getWarmupTelemetrySnapshot().readiness.stageHold.reason, 'timeout');

    // 5. cancelHold clean reset
    log.length = 0;
    assert.equal(ctrl.beginHold(2), true);
    ctrl.stepHold(1400);
    ctrl.cancelHold();
    assert.equal(ctrl.isHolding(), false);
    assert.equal(state.stagingHold, false);
    assert.ok(log.some((e) => e[0] === 'hideBanner'));
    assert.ok(log.some((e) => e[0] === 'veil' && e[1] === 0));
    ctrl.cancelHold(); // idempotent no-op

    // 6. Telemetry disabled skips event/readiness writes
    setWarmupTelemetryEnabled(false);
    isReady = true;
    assert.equal(ctrl.beginHold(2), false);
    isReady = false;
    assert.equal(ctrl.beginHold(2), true);
    ctrl.cancelHold();
  } finally {
    setWarmupTelemetryEnabled(false);
  }
});

test('sectorBanner staging mode shows calibration copy, dedups integer progress writes, and resets cleanly', () => {
  createDomMock();
  const banner = createSectorBannerController({ doc: document });
  assert.equal(banner.isStagingBannerActive(), false);

  banner.showStagingBanner(3, 12.4);
  assert.equal(banner.isStagingBannerActive(), true);
  assert.equal(document.getElementById('sector-eyebrow').textContent, 'WARP GATE // CALIBRATING');
  assert.equal(document.getElementById('sector-title').textContent, 'SECTOR 03');
  assert.equal(document.getElementById('sector-name').textContent, 'GUIANA AMAZON');
  assert.equal(document.getElementById('sector-countdown').textContent, 'SYNCING SECTOR SYSTEMS · 12%');
  assert.equal(document.getElementById('sector-banner').classList.contains('active'), true);
  assert.equal(document.getElementById('transition-veil').classList.contains('in-sector-banner'), true);
  assert.equal(document.getElementById('hud').classList.contains('in-transition'), true);

  let writes = 0;
  const cdEl = document.getElementById('sector-countdown');
  let rawText = cdEl.textContent;
  Object.defineProperty(cdEl, 'textContent', {
    configurable: true,
    get: () => rawText,
    set: (v) => {
      writes++;
      rawText = v;
    },
  });
  banner.updateStagingProgress(12.4); // same rounded int -> no write
  assert.equal(writes, 0);
  banner.updateStagingProgress(67.6);
  assert.equal(writes, 1);
  assert.equal(rawText, 'SYNCING SECTOR SYSTEMS · 68%');

  banner.hideStagingBanner();
  assert.equal(banner.isStagingBannerActive(), false);
  assert.equal(document.getElementById('sector-banner').classList.contains('active'), false);
  assert.equal(document.getElementById('transition-veil').classList.contains('in-sector-banner'), false);
  assert.equal(document.getElementById('hud').classList.contains('in-transition'), false);

  banner.showStagingBanner(1, 5);
  banner.hideBanner();
  assert.equal(banner.isStagingBannerActive(), false);

  banner.showStagingBanner(2, 33);
  assert.equal(banner.isStagingBannerActive(), true);
  banner.showBanner('SECTOR 02', 'RED CANYON', 1200);
  assert.equal(banner.isStagingBannerActive(), false);
  assert.equal(document.getElementById('sector-banner').classList.contains('staging-hold'), false);
});

test('photogrammetry setPhotoUploadBudget & getPhotogrammetryStats report settled even with failures', async () => {
  const applied = [];
  const makeStub = (ok) => async (_t, _m, opts) => {
    if (ok) opts.scheduleApply(() => applied.push('ok'));
    return ok;
  };
  const h = createPhotogrammetryHydrators({}, {}, 512, 4, 1, 1, {
    1: [
      { prefix: 'p1', texKeys: [], hydrate: makeStub(true), fb: null },
      { prefix: 'p2', texKeys: [], hydrate: makeStub(false), fb: null },
      { prefix: 'p3', texKeys: [], hydrate: makeStub(true), fb: null },
    ],
  });
  await Promise.resolve();
  await Promise.resolve();

  const before = h.getPhotogrammetryStats();
  assert.equal(before.loadedPacks, 2);
  assert.equal(before.failedPacks, 1);
  assert.equal(before.pendingApplies, 2);
  assert.equal(before.settled, false);
  assert.equal(before.ready, false);

  h.setPhotoUploadBudget(2);
  assert.equal(h.stepPhotoUploads(), 2);
  const after = h.getPhotogrammetryStats();
  assert.equal(after.pendingApplies, 0);
  assert.equal(after.settled, true);
  assert.equal(after.ready, false);
});

test('environment exposes pmremBiome, evictInactivePmrem, and preset-aware areS3FeaturesLoaded', async () => {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 320);
  const env = createEnvironment(scene, makeMockRenderer(), buildTextures(), { ibl: 0.6, preset: 'MOBILE' });
  try {
    assert.equal(env.getBiomeRuntimeState().pmremBiome, 1);
    assert.equal(env.areS3FeaturesLoaded(), false);
    assert.equal(env.prebakeBiomePmrem(2), true);
    assert.equal(env.prebakeBiomePmrem(3), true);

    // Switching to S3 with evictInactive=true evicts S1 (neither 3 nor 4) while keeping S3 active
    assert.equal(env.syncPmremForSector(3, { evictInactive: true }), true);
    assert.equal(env.getBiomeRuntimeState().pmremBiome, 3);
    assert.equal(env.prebakeBiomePmrem(1), true); // S1 was evicted so it must re-bake

    await env.preloadS3BiomeFeatures();
    // On MOBILE, wildlife is skipped so parallax alone counts as loaded
    assert.equal(env.areS3FeaturesLoaded(), true);
  } finally {
    env.parallaxCurtains.dispose();
    env.jungleWildlife.dispose();
    env.disposePmrem();
  }
});

test('S1 Wave-2 defers S3 until scheduleSector3BackgroundWarmup (idempotent) and tracks areAllSectorsHydrated', async () => {
  const gfx = makeFakeGfxBase();
  const world = buildWorldEntities(gfx, true, 'HIGH', 1);
  assert.equal(world.areAllSectorsHydrated(), false);

  const precompileCalls = [];
  let preloadCount = 0;
  gfx.preloadS3BiomeFeatures = async () => {
    preloadCount++;
    return true;
  };
  gfx.precompileSceneShadersAsync = async (spec) => precompileCalls.push(spec);

  const origSetTimeout = globalThis.setTimeout;
  const timers = [];
  globalThis.setTimeout = (fn) => {
    timers.push(fn);
    return timers.length;
  };
  const b = {
    initialSector: 1,
    gfx,
    world,
    splash: { mark() {} },
    settings: { preset: 'HIGH' },
    audio: { prewarmBuffersAsync() {} },
    replayCloud: { ensureLoaded: async () => {} },
    refs: { ensureReplayRecorder: async () => {}, telemetry: { ensureLoaded: async () => {} } },
  };
  try {
    scheduleSecondaryPrecompile(b);
    timers[0]();
    timers[1]();
    const p = timers[2]();
    while (timers.length > 3) {
      const fn = timers.pop();
      fn();
      await Promise.resolve();
    }
    await p;
    assert.equal(world.jungleSceneryList.length, 0);
    assert.equal(world.areAllSectorsHydrated(), false);
    assert.equal(preloadCount, 0);
    assert.equal(precompileCalls[0].bosses.length, 2);

    // Trigger deferred S3 background warmup (idempotent)
    const p1 = scheduleSector3BackgroundWarmup(b);
    const p2 = scheduleSector3BackgroundWarmup(b);
    assert.equal(await p2, false);
    while (timers.length > 3) {
      const fn = timers.pop();
      fn();
      await Promise.resolve();
    }
    assert.equal(await p1, true);
    assert.ok(world.jungleSceneryList.length > 0);
    assert.equal(world.areAllSectorsHydrated(), true);
    assert.equal(preloadCount, 1);
    assert.equal(precompileCalls[1].bosses.length, 1);
    assert.equal(precompileCalls[1].includeVistaRings, false);
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});

test('loop freezes simulation during state.stagingHold while invoking onStagingHoldStep and onEnterSector2 once', () => {
  const { state, kin } = createGameState();
  const loopScene = new THREE.Scene();
  let holdSteps = 0;
  let enterS2Count = 0;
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
    onStagingHoldStep: () => holdSteps++,
    onEnterSector2: () => enterS2Count++,
    prefetchNextSector: (lvl) => prefetched.push(lvl),
  });

  state.stagingHold = true;
  state.level = 1;
  state.fsm.current = 'BOSS_DEFEATED';
  state.attractMode = true;
  loop.renderCurrentFrame();
  assert.equal(prefetched.length, 0);

  state.attractMode = false;
  loop.renderCurrentFrame();
  assert.deepEqual(prefetched, [2]);

  state.level = 3;
  state.fsm.current = 'CORRIDOR_PLAY';
  state.attractMode = true;
  loop.renderCurrentFrame();
  assert.equal(enterS2Count, 0);
  state.attractMode = false;
  loop.renderCurrentFrame();
  loop.renderCurrentFrame();
  assert.equal(holdSteps, 5);
  assert.equal(enterS2Count, 1);
});

test('scheduleSecondaryPrecompile on initialSector=2 marks S3 warmup done so scheduleSector3BackgroundWarmup does not double-run', async () => {
  const scene = new THREE.Scene();
  const gfx = {
    scene,
    textures: {},
    materials: {},
    oceanMat: new THREE.MeshBasicMaterial(),
    hydrateDeferredEnv: () => false,
    hydrateDeferredTextureStep: () => ({ hydrated: false }),
    preloadS3BiomeFeatures: async () => true,
    precompileSceneShadersAsync: async () => {},
  };
  const world = buildWorldEntities(gfx, true, 'HIGH', 2);
  const origSetTimeout = globalThis.setTimeout;
  const timers = [];
  globalThis.setTimeout = (fn) => {
    timers.push(fn);
    return timers.length;
  };
  try {
    const b = {
      initialSector: 2,
      state: { level: 2, fsm: { current: 'TITLE' } },
      gfx,
      world,
      splash: { mark() {} },
      settings: { preset: 'HIGH' },
      audio: {},
      replayCloud: {},
      refs: {},
    };
    scheduleSecondaryPrecompile(b);
    assert.equal(await scheduleSector3BackgroundWarmup(b), false);
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});

test('warmup_metrics computes post-hold metrics strictly after stageHoldEnd and formats Markdown section', () => {
  const frames = [];
  for (let i = 0; i < 80; i++) {
    const tMs = i * 16;
    const isHold = i < 10;
    frames.push({
      f: i,
      tMs,
      dtMs: isHold ? 80 : 16,
      programs: 10,
      visualComplete: !isHold,
      blockers: isHold ? ['bakedAo'] : [],
    });
  }
  const events = [
    { subsystem: 'stageReadiness', name: 'stageHoldStart', startMs: 0, endMs: 0, durMs: 0, meta: { sector: 1 } },
    {
      subsystem: 'stageReadiness',
      name: 'stageHoldEnd',
      startMs: 0,
      endMs: 150,
      durMs: 150,
      meta: { sector: 1, holdMs: 150, reason: 'ready' },
    },
  ];
  const m = computeWarmupMetrics(frames, events, { budgetMs: 16.67, refreshHz: 60 });
  assert.equal(m.stageHold.stagingHoldMs, 150);
  assert.equal(m.stageHold.stagingHoldReason, 'ready');
  assert.equal(m.stageHold.postHoldMaxFrameMs, 16);
  assert.equal(m.stageHold.postHoldHitches50Ms, 0);
  assert.equal(m.stageHold.postHoldTtss60Ms, 10);

  const md = formatWarmupMarkdownReport({
    mode: 'desktop-vulkan',
    runs: [{ preset: 'HIGH', cacheMode: 'cold', scenarioId: 'campaign_S1', metrics: m }],
  });
  assert.ok(md.includes('Stage Hold & Post-Hold Metrics (Phase 3)'));
  assert.ok(md.includes('| 150 | ready | 10 |'));

  // Fallback to readinessHold when no stageHold event is present
  const mFb = computeWarmupMetrics(frames, [], {
    readinessHold: { holdMs: 0, reason: 'already_ready' },
  });
  assert.equal(mFb.stageHold.stagingHoldMs, 0);
  assert.equal(mFb.stageHold.stagingHoldReason, 'already_ready');

  // Empty frames handled safely
  const mEmpty = computeWarmupMetrics([]);
  assert.equal(mEmpty.totalFrames, 0);
  assert.equal(mEmpty.ttvc.reached, false);
  assert.equal(mEmpty.ttss.reached, false);
  assert.equal(mEmpty.ttss.reason, 'ttvc_not_reached');

  // insufficient_frames_after_ttvc branch
  const shortFrames = Array.from({ length: 10 }, (_, i) => ({
    f: i,
    tMs: i * 16,
    dtMs: 16,
    programs: 5,
    visualComplete: i === 2,
    blockers: [],
  }));
  const mShort = computeWarmupMetrics(shortFrames, [], { steadyWindowFrames: 60 });
  assert.equal(mShort.ttvc.reached, true);
  assert.equal(mShort.ttss.reached, false);
  assert.ok(mShort.ttss.reason.startsWith('insufficient_frames_after_ttvc('));

  // effectiveSteadyStartMs clamps up to ttvc.tMs on slow hardware
  const slowTtvcFrames = Array.from({ length: 100 }, (_, i) => ({
    f: i,
    tMs: i * 200,
    dtMs: 16,
    programs: 5,
    visualComplete: i >= 65, // ttvc.tMs = 13000 > default steadyStartMs 10000
    blockers: i < 65 ? ['photo'] : [],
  }));
  const mSlow = computeWarmupMetrics(slowTtvcFrames, [], { steadyStartMs: 10000, steadyEndMs: 20000 });
  assert.equal(mSlow.ttvc.tMs, 13000);
  assert.equal(mSlow.steady.startMs, 13000);
});
