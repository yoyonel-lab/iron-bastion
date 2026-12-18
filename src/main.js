import * as THREE from 'three';

import { loadSettings, hasSavedSettings, saveSettings } from './core/settings.js';
import { isCoarsePointer } from './core/device.js';
import { parseAaUrlOverride } from './core/gpuProfile.js';
import { createSettingsStore } from './core/settingsStore.js';
import { createCommandBus, CMD } from './core/commandBus.js';
import { getStateCaps } from './core/gameFsm.js';
import { SESSION_EVENT, SESSION_STATE, createSessionFsm } from './core/sessionFsm.js';
import { createOutbox } from './core/outbox.js';
import { createTickInputQueue } from './core/tickInputQueue.js';
import {
  MIN_INTERRUPTED_UPLOAD_TICKS,
  PERIODIC_CHECKPOINT_INTERVAL_TICKS,
  createPeriodicCheckpointTracker,
  decompressReplayBinary,
  hasSavedLocalReplay,
  parseCloudReplayParam,
} from './core/replayFormat.js';
import { shouldExposeDebugApi } from './core/debugGate.js';
import { DEFAULT_VERSION_INFO, fetchVersionInfo } from './core/buildVersion.js';
import { createBootSplash } from './app/bootSplash.js';
import { createDynamicResScaler } from './app/dynamicResScaler.js';
import { createAppController } from './app/appController.js';
import { createProfilerProvider } from './app/profilerProvider.js';
import { createGameLoop } from './app/loop.js';
import { createOutboxConsumer } from './app/outboxConsumer.js';
import { createReplayController } from './app/replayController.js';
import {
  createLazyControlsTestStage,
  createLazyReplayCloud,
  createLazyReplaySessionActions,
  createLazyReplaysModal,
  createLazySessionTelemetry,
  createLazyShipPreview,
} from './app/lazyBootAdapters.js';
import { createAudioEngine } from './audio/AudioEngine.js';
import { createGraphicEngine } from './graphics/GraphicEngine.js';
import { loadPrecomputedAoUv2 } from './graphics/aoUv2Binary.js';
import { loadPrebakedProceduralTextures } from './graphics/proceduralTexturePrebake.js';
import { resolvePrefetchProcTexSize } from './graphics/proceduralTextureSpecs.js';
import { stripUnusedBasicAttributes } from './graphics/gpuResourceManager.js';
import { createArwingRig } from './entities/ArwingRig.js';
import { SHIP_HITBOX_PARTS } from './physics/entityHitboxes.js';
import { ARWING_SCALE } from './core/worldSpecs.js';
import { createWorldArenas } from './entities/worldArenas.js';
import { spawnCorridorScenery, createSpeedLines, getGRingMaterials } from './entities/scenery.js';
import { spawnCanyonScenery } from './entities/canyonScenery.js';
import { spawnJungleScenery } from './entities/jungleScenery.js';
import { createIronBastionBoss } from './entities/IronBastionBoss.js';
import { getS1EnemyBakedAoMaterials, getS2EnemyBakedAoMaterials } from './entities/enemies.js';
import { getS3EnemyBakedAoMaterials } from './entities/amazonEnemies.js';
import { createCanyonGoliathBoss } from './entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from './entities/AmazonBoaBoss.js';
import { createGameState } from './gameplay/state.js';
import { stepEnemyMotion } from './gameplay/patterns.js';
import { createPhotoController } from './gameplay/photoMode.js';
import { createSimulation } from './gameplay/physics.js';
import { bindInputHandlers, clearTransientInputs } from './input/keyboardMouse.js';
import { createComms } from './ui/comms.js';
import { createEndScreenController } from './ui/endScreen.js';
import { createSectorBannerController } from './ui/sectorBanner.js';
import { createPhotoOverlay } from './ui/photoOverlay.js';
import { createUiShell } from './ui/uiShell.js';
import { initSettingsAndProfiler, mountSettingsDom } from './ui/settingsPanel.js';
import { createControlsShowcaseModal } from './ui/controlsShowcaseModal.js';
import { createPauseMenuController } from './ui/pauseMenu.js';
import { createHudController } from './ui/hud.js';
import { createMobileShell } from './ui/mobileShell.js';
import { createStartScreenController } from './ui/startScreen.js';
import { mountVersionUi } from './ui/versionBadge.js';
import { fitCanvasToViewport, bindViewportEvents } from './ui/viewport.js';
import { createHaptics } from './input/haptics.js';
import { createTouchControls } from './input/touchControls.js';
import { createGamepadController } from './input/gamepad.js';

const ATTRACT_REPLAY_URL = 'replays/campaign.ibr2';
const CLOUD_DEBUG_MAP = { 1: 1, sky: 1, bands: 1, 2: 2, shadows: 2, ocean: 2, 3: 3, split: 3, ab: 3 };
const AA_DEBUG_MAP = { 1: 1, edges: 1, fxaa: 1, 2: 2, split: 2, ab: 2, 3: 3, spec: 3, variance: 3 };
const MOBILE_TRIGGERS = (
  'btn-play btn-start-level1 btn-start-level2 btn-start-level3 btn-start-boss btn-start-boss2 ' +
  'btn-start-boss3 btn-watch-last-replay btn-retry-sector btn-replay btn-next-sector btn-end-watch-replay'
).split(' ');
const clampInt = (raw, lo, hi, fb = 0) => Math.max(lo, Math.min(hi, Number.parseInt(raw, 10) || fb));
const clearVeil = (b) => {
  b?.setTransitionVeil?.(0, '#ffffff');
  b?.hideBanner?.();
};

function tagSceneryOwner(gm, list, owner, scope) {
  if (!gm || !list) return;
  if (list.bossBackdrop) gm.tagResource(list.bossBackdrop, { owner, scope });
  for (let i = 0; i < list.length; i++) if (list[i]?.mesh) gm.tagResource(list[i].mesh, { owner, scope });
  list.instancedMeshes?.forEach((m) => gm.tagResource(m, { owner, scope }));
}

function finalizeScenery(target, built, gm, owner, scope) {
  target.length = 0;
  for (let i = 0; i < built.length; i++) target.push(built[i]);
  for (const k of [
    'instancedMeshes',
    'shadowBatches',
    'syncInstances',
    'getLodStats',
    'bossBackdrop',
    'waterfallRig',
  ])
    if (built[k]) target[k] = built[k];
  tagSceneryOwner(gm, target, owner, scope);
  if (target.bossBackdrop) {
    target.bossBackdrop.visible = false;
    stripUnusedBasicAttributes(target.bossBackdrop);
  }
  for (const item of target) {
    if (!item?.mesh) continue;
    item.mesh.visible = false;
    stripUnusedBasicAttributes(item.mesh);
  }
  target.instancedMeshes?.forEach((m) => (m.visible = false));
}

function addBoss(scene, gm, bossObj, owner, scope) {
  bossObj.root.visible = false;
  gm?.tagResource(bossObj.root, { owner, scope });
  scene.add(bossObj.root);
  return bossObj;
}

function buildWorldEntities(gfx, deferSectors = false, preset = 'HIGH') {
  const { scene, textures, materials, oceanMat, gpuManager: gm } = gfx;
  const { staticShadows, precomputedGi, waterReflections, shipReflections } = gfx;
  const arwing = createArwingRig(textures, { preset });
  arwing.shipRoot.scale.setScalar(ARWING_SCALE);
  arwing.hitboxParts = SHIP_HITBOX_PARTS;
  gm?.tagResource(arwing.shipRoot, { owner: 'arwing', scope: 'global' });
  scene.add(arwing.shipRoot);
  arwing.shipRoot.position.set(0, 6.5, 0);

  const boss = addBoss(scene, gm, createIronBastionBoss(materials), 'boss1', 'sector-1');
  const canyonBoss = addBoss(scene, gm, createCanyonGoliathBoss(materials), 'boss2', 'sector-2');
  const boaBoss = addBoss(scene, gm, createAmazonBoaBoss(materials), 'boss3', 'sector-3');
  const worldPropsGroup = new THREE.Group();
  scene.add(worldPropsGroup);
  const sceneryList = spawnCorridorScenery(worldPropsGroup, materials);
  const canyonSceneryList = [];
  const jungleSceneryList = [];
  tagSceneryOwner(gm, sceneryList, 'sceneryS1', 'sector-1');
  const s1Extra = [{ root: boss.carrierHull, sourceVisibility: boss.root, phase2Only: true }];
  staticShadows?.registerSectorCasters?.({ level: 1, sceneryList, extraStaticMeshes: s1Extra });
  waterReflections?.registerArwingProxy?.(arwing);
  shipReflections?.bindArwing?.(arwing);
  gfx.bindArwingBakedAo?.(arwing);
  waterReflections?.registerSectorProxies?.({ level: 1, sceneryList });
  precomputedGi?.registerSector?.({ level: 1, sceneryList, floorY: 0 });
  const speedLines = createSpeedLines(scene);
  const dynamicGroup = new THREE.Group();
  gm?.tagResource(dynamicGroup, { owner: 'arenas', scope: 'global' });
  scene.add(dynamicGroup);
  const arenas = createWorldArenas(dynamicGroup, textures, { deferSectors });
  gfx.bindS1EnemiesBakedAo?.(getS1EnemyBakedAoMaterials(textures));

  const done = { s2: false, s2r: false, s3: false, s3r: false };
  const spawnSec = (lvl) => {
    const k = lvl === 2 ? 's2' : 's3';
    if (done[k]) return false;
    done[k] = true;
    if (lvl === 2) {
      gfx.hydrateCanyonPhotogrammetry?.();
      gfx.bindS2EnemiesBakedAo?.(getS2EnemyBakedAoMaterials(textures));
    }
    if (lvl === 3) {
      gfx.hydrateDeferredTextures?.();
      gfx.hydrateJunglePhotogrammetry?.();
      gfx.bindS3EnemiesBakedAo?.(getS3EnemyBakedAoMaterials(textures));
    }
    const target = lvl === 2 ? canyonSceneryList : jungleSceneryList;
    const built =
      lvl === 2
        ? spawnCanyonScenery(worldPropsGroup, materials)
        : spawnJungleScenery(worldPropsGroup, materials, oceanMat, gm);
    finalizeScenery(target, built, gm, `sceneryS${lvl}`, `sector-${lvl}`);
    return true;
  };
  const regSec = (lvl) => {
    const k = lvl === 2 ? 's2r' : 's3r';
    if (done[k]) return false;
    done[k] = true;
    const list = lvl === 2 ? canyonSceneryList : jungleSceneryList;
    const skip = lvl === 3 && oceanMat ? new Set([oceanMat]) : null;
    const bd = list.bossBackdrop;
    const s3Sh = [
      { root: bd, sourceVisibility: bd, phase2Only: true, includeWhenScrolling: true, scrollMinZ: -265 },
    ];
    staticShadows?.registerSectorCasters?.(
      lvl === 2
        ? { level: 2, sceneryList: list }
        : { level: 3, sceneryList: list, extraStaticMeshes: s3Sh, skipMaterials: skip }
    );
    waterReflections?.registerSectorProxies?.(
      lvl === 2
        ? { level: 2, sceneryList: list }
        : {
            level: 3,
            sceneryList: list,
            extraStaticMeshes: [{ root: bd, sourceVisibility: bd }],
            skipMaterials: skip,
          }
    );
    precomputedGi?.registerSector?.({ level: lvl, sceneryList: list, floorY: lvl === 3 ? 14 : 0 });
    return true;
  };
  const hydrateSector = (lvl, { pools = true, register = true } = {}) => {
    if (lvl !== 2 && lvl !== 3) return false;
    const a = spawnSec(lvl);
    const b = register ? regSec(lvl) : false;
    const c = pools ? Boolean(arenas.hydrateSectorPools?.(lvl)) : false;
    return a || b || c;
  };
  const ensureAllSectorsHydrated = () => {
    gfx.hydrateDeferredEnv?.();
    hydrateSector(2);
    hydrateSector(3);
  };
  if (!deferSectors) ensureAllSectorsHydrated();

  const w = { arwing, boss, canyonBoss, boaBoss, sceneryList, canyonSceneryList, jungleSceneryList };
  return Object.assign(w, { speedLines, arenas, hydrateSector, ensureAllSectorsHydrated });
}

async function resolveAttractReplayData() {
  try {
    const raw = window.__CAMPAIGN_REPLAY_PROMISE__
      ? await window.__CAMPAIGN_REPLAY_PROMISE__
      : await fetch(ATTRACT_REPLAY_URL).then((r) => (r.ok ? r.arrayBuffer() : null));
    return raw ? await decompressReplayBinary(raw) : null;
  } catch {
    return null;
  }
}

function scheduleSecondaryPrecompile(b) {
  const { gfx, world, splash, settings, audio, replayCloud, refs } = b;
  const isMobile = settings?.preset === 'MOBILE';
  const yieldGap = (ms) => new Promise((r) => setTimeout(r, ms));
  setTimeout(() => {
    refs.ensureReplayRecorder?.().catch(() => {});
    refs.telemetry?.ensureLoaded?.().catch(() => {});
    audio?.prewarmBuffersAsync?.();
  }, 40);
  setTimeout(() => replayCloud?.ensureLoaded?.().catch(() => {}), 1200);
  setTimeout(async () => {
    try {
      const gap = isMobile ? 20 : 18;
      const steps = [
        () => gfx.hydrateDeferredEnv?.(1, 'tex'),
        () => gfx.hydrateDeferredEnv?.(1, 'ring'),
        () => gfx.hydrateDeferredEnv?.(2, 'tex'),
        () => gfx.hydrateDeferredEnv?.(2, 'ring'),
        () => world.arenas?.hydrateDebrisPool?.(),
        () => world.hydrateSector?.(2, { pools: false, register: false }),
        () => world.hydrateSector?.(2, { pools: false, register: true }),
        () => world.arenas?.hydrateSectorPools?.(2),
        () => gfx.hydrateDeferredTextureStep?.()?.hydrated,
        () => gfx.hydrateDeferredTextureStep?.()?.hydrated,
        () => gfx.hydrateDeferredTextureStep?.()?.hydrated,
        () => world.hydrateSector?.(3, { pools: false, register: false }),
        () => world.hydrateSector?.(3, { pools: false, register: true }),
        () => world.arenas?.hydrateSectorPools?.(3),
      ];
      for (const step of steps) if (step()) await yieldGap(gap);
      const bosses = [world.boss, world.canyonBoss, world.boaBoss];
      const sceneryLists = [world.sceneryList, world.canyonSceneryList, world.jungleSceneryList];
      await gfx.precompileSceneShadersAsync(
        {
          bosses,
          sceneryLists,
          arenas: world.arenas,
          arwing: world.arwing,
          speedLines: world.speedLines,
          includeEnv: true,
          includeVistaRings: true,
        },
        { batchSize: 4, maxItemsPerSlice: isMobile ? 1 : 2, syncBudgetMs: isMobile ? 2.5 : 4, yieldMs: gap }
      );
      splash.mark('wave2CompileEndMs');
    } catch {}
  }, 160);
}

function createLazyDebugTools(b) {
  const { gfx, world, state, kin, keys, sim, settings, settingsStore, audio, outboxConsumer, refs } = b;
  const { scene, renderer, camera, postfx, staticShadows, precomputedGi, contactAo, waterReflections } = gfx;
  const dr = { st4d: null, analysis: null, debugClock: null, shadowDebugger: null, shadowInspector: null };
  Object.assign(dr, { giInspector: null, giInspectorPanel: null, reveal: null, auditGpuResources: null });
  const pending = {};
  const once = (k, ready, load) => () => (ready() ? Promise.resolve(ready()) : (pending[k] ??= load()));

  const ensureSt4dDebug = once(
    'st4d',
    () => dr.st4d,
    () =>
      import('./graphics/st4dDebugOverlay.js').then(({ createSt4dDebugOverlay }) => {
        const o = { scene, state, kin, ...world, physicsEngine: sim.physicsEngine, stepEnemyMotion };
        return (dr.st4d = createSt4dDebugOverlay(o));
      })
  );
  const ensureAnalysisOverlay = once(
    'analysis',
    () => dr.analysis,
    () =>
      import('./ui/analysisOverlay.js').then(({ createAnalysisOverlay }) => {
        const o = { state, keys, getReplayStatus: () => refs.replay.getStatus?.() ?? null };
        return (dr.analysis = createAnalysisOverlay(o));
      })
  );
  const ensureShadowTools = once(
    'shadow',
    () => dr.shadowInspector && dr,
    () =>
      Promise.all([
        import('./app/debugClock.js'),
        import('./graphics/shadowDebugger.js'),
        import('./ui/shadowInspectorPanel.js'),
      ]).then(([{ createDebugClock }, { createShadowDebugger }, { createShadowInspectorPanel }]) => {
        dr.debugClock = createDebugClock({
          state,
          kin,
          sim,
          ...world,
          staticShadows,
          getLoopRef: () => refs.loop,
          onTimelineSeek: () => dr.giInspector?.invalidate?.(),
          onAudioSpeedChange: (mul) => audio?.setSimSpeed?.(mul),
          onAudioPauseChange: (p) => (p ? audio?.flushBgmVoices?.() : audio?.resyncBgm?.(state.simTime)),
          onAudioResync: (t) => audio?.resyncBgm?.(t),
          flushOutbox: () => outboxConsumer.flush(sim.outbox),
        });
        const sdOpt = { scene, renderer, playerCamera: camera, postfx, staticShadows, contactAo };
        dr.shadowDebugger = createShadowDebugger(
          Object.assign(sdOpt, { oceanMat: gfx.oceanMat, waterVfx: gfx.waterVfx, ...world, state })
        );
        dr.shadowInspector = createShadowInspectorPanel({
          debugClock: dr.debugClock,
          shadowDebugger: dr.shadowDebugger,
          staticShadows,
          renderer,
        });
        gfx.gpuManager?.registerRenderTargetProvider(
          'shadowDebugger',
          () => dr.shadowDebugger.getRenderTargets(),
          {
            owner: 'shadowDebugger',
            scope: 'debug-f6',
          }
        );
        return dr;
      })
  );
  const ensureGiTools = once(
    'gi',
    () => dr.giInspectorPanel && dr,
    () =>
      Promise.all([import('./graphics/giInspector.js'), import('./ui/giInspectorPanel.js')]).then(
        ([{ createGiInspector }, { createGiInspectorPanel }]) => {
          dr.giInspector = createGiInspector({
            scene,
            precomputedGi,
            arwing: world.arwing,
            state,
            gpuManager: gfx.gpuManager,
          });
          dr.giInspectorPanel = createGiInspectorPanel({
            giInspector: dr.giInspector,
            precomputedGi,
            settings,
            settingsStore,
          });
          return dr;
        }
      )
  );
  const auditVram = () =>
    dr.auditGpuResources?.({
      scene,
      renderer,
      gpuManager: gfx.gpuManager,
      postfx,
      staticShadows,
      shadowDebugger: dr.shadowDebugger,
      waterReflections,
    }) ?? null;
  const ensureVramAudit = once(
    'vram',
    () => dr.auditGpuResources && auditVram(),
    () =>
      import('./graphics/vramAudit.js').then(
        ({ auditGpuResources }) => ((dr.auditGpuResources = auditGpuResources), auditVram())
      )
  );
  const startRevealMode = async (lvl, onExit = null) => {
    const { createRevealInspector } = await import('./ui/revealInspector.js');
    const o = {
      state,
      sim,
      boss: world.boss,
      canyonBoss: world.canyonBoss,
      boaBoss: world.boaBoss,
      initialLevel: lvl,
    };
    dr.reveal = createRevealInspector(Object.assign(o, { onExit: () => ((dr.reveal = null), onExit?.()) }));
    outboxConsumer.flush(sim.outbox);
  };
  const api = { refs: dr, auditVram, ensureSt4dDebug, ensureAnalysisOverlay };
  return Object.assign(api, { ensureShadowTools, ensureGiTools, ensureVramAudit, startRevealMode });
}

async function preloadRequestedDebugTools(urlParams, dbg, precomputedGi, uiShell) {
  const cap = urlParams.get('capture') === '1';
  const has = (k) => urlParams.get(k) === '1';
  const tasks = [];
  if ((cap || has('giInspector')) && precomputedGi?.readyPromise) tasks.push(precomputedGi.readyPromise);
  if (cap || has('shadowInspector')) tasks.push(dbg.ensureShadowTools());
  if (cap || has('giInspector')) tasks.push(dbg.ensureGiTools());
  if (cap || has('vramAudit')) tasks.push(dbg.ensureVramAudit());
  if (has('st4d')) tasks.push(dbg.ensureSt4dDebug());
  if (has('analysis')) tasks.push(dbg.ensureAnalysisOverlay());
  if (tasks.length) await Promise.all(tasks);
  if (has('st4d')) uiShell?.setSt4dOpen?.(Boolean(dbg.refs.st4d?.setEnabled(true)));
  if (has('analysis')) dbg.refs.analysis?.setEnabled(true);
  if (has('shadowInspector')) dbg.refs.shadowInspector?.setOpen(true);
  if (has('giInspector')) dbg.refs.giInspectorPanel?.setOpen(true);
}

async function mountReplayBarAdapter(b, replayRecorder, initialKind) {
  const { createReplayBarAdapter } = await import('./app/replaySession.js');
  const o = {
    initialKind,
    replay: b.refs.replay,
    replayRecorder,
    state: b.state,
    sessionFsm: b.sessionFsm,
    photo: b.refs.photo,
  };
  const ctrl = createReplayBarAdapter(o);
  await b.mountReplayBar(() => ctrl.restart(), ctrl);
}

async function launchIbr2Bootstrap(b, replayRecorder, captureMode, runner, warnMsg, errMsg) {
  let started = false;
  try {
    const res = await runner();
    started = Boolean(res?.ok);
    if (!started) console.warn(warnMsg, res?.error || '');
  } catch (err) {
    console.error(errMsg, err);
  }
  if (started && !captureMode) await mountReplayBarAdapter(b, replayRecorder, 'ibr2');
  if (!captureMode) b.refs.loop.start();
  if (!started) b.splash.revealStartMenu();
}

async function launchReplayMode(b, replayUrl, captureMode) {
  b.splash.dismissImmediate();
  const rec = (await b.refs.ensureReplayRecorder?.()) || b.refs.replayRecorder;
  await b.exposeDebugApi();
  await b.audio?.ensureAllScores?.();
  const cloudId = parseCloudReplayParam(replayUrl);
  if (cloudId) {
    const scope = b.urlParams?.get?.('scope') === 'admin' ? 'admin' : 'player';
    const run = () =>
      b.refs.replay.loadCloudReplay(cloudId, {
        replayCloud: b.replayCloud,
        replayRecorder: rec,
        scope,
        fixedVisualStep: false,
      });
    return launchIbr2Bootstrap(
      b,
      rec,
      captureMode,
      run,
      'Cloud replay unavailable or unauthorized:',
      'Cloud replay bootstrap failed:'
    );
  }
  if (replayUrl === 'last') {
    const run = () => rec?.replayLastRun?.({ fixedVisualStep: false });
    return launchIbr2Bootstrap(
      b,
      rec,
      captureMode,
      run,
      'No saved local replay found yet. Play a run with `task play` first.',
      'Last replay bootstrap failed:'
    );
  }
  try {
    await b.refs.replay.loadReplayFromUrl(replayUrl);
    if (!captureMode) await mountReplayBarAdapter(b, rec, 'json');
  } catch (err) {
    console.error('Replay bootstrap failed:', err);
    b.splash.revealStartMenu();
  }
  if (!captureMode) b.refs.loop.start();
}

async function launchInitialMode(b) {
  const { urlParams, splash, gfx, settings, refs } = b;
  const captureMode = urlParams.get('capture') === '1';
  const replayUrl = urlParams.get('replay');
  const revealParam = urlParams.get('reveal');
  if (revealParam) {
    splash.dismissImmediate();
    await b.exposeDebugApi();
    b.sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
    await refs.dbg.startRevealMode(Number.parseInt(revealParam, 10) || 1, () =>
      refs.appController?.returnToMissionSelect?.()
    );
    if (!captureMode) refs.loop.start();
    return;
  }
  if (replayUrl) return launchReplayMode(b, replayUrl, captureMode);
  if (captureMode) {
    splash.dismissImmediate();
    return void (await b.exposeDebugApi());
  }
  if (urlParams.get('noattract') !== '1') {
    splash.setStage(92, 'Starting live campaign demo…', 'attractLoadStartMs');
    const attractData = await (b.attractDataPromise || resolveAttractReplayData());
    if (attractData) {
      try {
        refs.replay.loadReplay(attractData, { attractMode: true, loop: true });
        splash.mark('attractLoadedMs');
      } catch (err) {
        console.warn('Attract replay unavailable:', err);
      }
    }
  }
  const debugDeps = await b.exposeDebugApi({ preloadOnly: true });
  gfx.staticShadows?.setDeferredBake?.(1);
  if (settings?.preset === 'MOBILE' || gfx.gpuProfile?.isMobile) {
    gfx.waterReflections?.setDeferredRender?.(2);
    gfx.shipReflections?.setDeferredCapture?.(3);
  }
  refs.loop.start();
  await splash.yieldToPaint();
  splash.setStage(100, 'Ready for launch', 'firstFrameReadyMs');
  splash.revealStartMenu();
  b.exposeDebugApi({ preloaded: debugDeps });
  scheduleSecondaryPrecompile(b);
}

function applyUrlGraphicOverrides(urlParams, settings, gfx) {
  const g = (k) => urlParams.get(k);
  if (g('aoDebug') === '1') gfx.setAoDebug(true);
  if (g('shadowDebug') === '1') gfx.setShadowDebug(true);
  if (g('waterReflDebug') === '1') gfx.setWaterReflDebug(true);
  if (g('waterPenDebug') === '1') gfx.setWaterPenDebug(true);
  if (g('giMode') !== null) {
    settings.giMode = clampInt(g('giMode'), 0, 2);
    gfx.syncPrecomputedGi(settings);
  }
  if (g('giDebug') !== null) gfx.setGiDebug(Number.parseInt(g('giDebug'), 10) || 1);
  if (g('cloudMode') !== null) {
    settings.cloudMode = clampInt(g('cloudMode'), 0, 3);
    gfx.volumetricClouds?.syncSettings?.(settings);
  }
  const cDbg = CLOUD_DEBUG_MAP[(g('cloudDebug') || '').toLowerCase()];
  if (cDbg) gfx.setCloudDebug(cDbg);
  if (g('shipRefl') !== null) {
    settings.shipReflectionMode = clampInt(g('shipRefl'), 0, 4);
    gfx.syncShipReflections(settings);
  }
  if (g('shipReflDebug') !== null) gfx.setShipReflDebug(clampInt(g('shipReflDebug'), 0, 3, 1));
  const aaOverride = parseAaUrlOverride(g('aa'));
  if (aaOverride) {
    const prevMsaa = Number(settings.msaa) || 0;
    Object.assign(settings, aaOverride);
    gfx.applySettings(settings, { rebuildTarget: prevMsaa !== aaOverride.msaa });
  }
  const aaDbg =
    AA_DEBUG_MAP[(g('aaDebug') || '').toLowerCase()] ||
    (g('fxaaDebug') === '1' ? 1 : g('specAaDebug') === '1' ? 3 : 0);
  if (aaDbg) gfx.setAaDebugMode(aaDbg);
}

function checkpointActiveRun(b, { keepalive = false, schedule = false, asyncGzip = false } = {}) {
  const { isActiveLiveRun, replayCloud, refs } = b;
  if (!isActiveLiveRun()) return;
  const snap = refs.replayRecorder?.snapshotRecordingCopy?.();
  if (!snap || snap.totalTicks < MIN_INTERRUPTED_UPLOAD_TICKS) return;
  snap.meta = { ...(snap.meta || {}), endFsm: 'INTERRUPTED' };
  if (schedule) replayCloud.scheduleRunUpload({ recording: snap }).catch(() => {});
  else if (asyncGzip)
    replayCloud.checkpointAsync({ recording: snap, minTicks: MIN_INTERRUPTED_UPLOAD_TICKS }).catch(() => {});
  else replayCloud.enqueueSync({ recording: snap, minTicks: MIN_INTERRUPTED_UPLOAD_TICKS, keepalive });
}

function wrapSimLifecycle(b) {
  const { sim, gfx, world, state, sessionFsm, audio, refs } = b;
  const resetLive = () => {
    refs.photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
    refs.pauseMenu?.closeModal?.({ restoreFocus: false });
    state.debugClockPaused = false;
    state.debugSpeedMul = 1;
    audio.setSilentSeek(false);
    audio.setPauseDuck(false);
    audio.setSimSpeed(1);
  };
  const devOf = (t) => (t ? 'touch' : refs.gamepad.isActive() ? 'gamepad' : 'kb_mouse');
  for (const [fn, lvl] of [
    ['enterLevel2', 2],
    ['enterLevel3', 3],
  ]) {
    const raw = sim[fn];
    sim[fn] = (...args) => (
      gfx.hydrateDeferredEnv?.(),
      world.hydrateSector?.(lvl),
      gfx.syncBakedAoSector?.(lvl, false),
      raw(...args)
    );
  }
  const rawStartMission = sim.startMission;
  sim.startMission = (opts) => {
    checkpointActiveRun(b, { schedule: true });
    const lvl = Number(opts?.startLevel) || 1;
    if (lvl >= 2) (gfx.hydrateDeferredEnv?.(), world.hydrateSector?.(lvl));
    gfx.syncBakedAoSector?.(lvl, false);
    resetLive();
    b.disposeReplayBar();
    if (refs.replay.isActive()) refs.replay.stopReplay({ preserveSession: true });
    const st = gfx.staticShadows?.getStats?.();
    if (!(lvl === 1 && !opts?.startBoss && st?.activeLevel === 1 && st?.activePhase === 1 && st?.bakesTotal > 0))
      gfx.staticShadows?.resetState?.();
    sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
    const isTouch = Boolean(refs.touch.isEnabled?.());
    refs.telemetry?.noteRunStart?.({ retry: false, isTouch });
    refs.replayRecorder?.beginHumanRun?.(opts, { inputDevice: devOf(isTouch) });
    return rawStartMission(opts);
  };
  const rawRetry = sim.retrySector;
  if (typeof rawRetry === 'function') {
    sim.retrySector = (opts = null) => {
      if (opts?.fromReplay) return rawRetry();
      const wasRep = Boolean(
        refs.replayBar ||
        refs.replay.isActive() ||
        refs.replayRecorder?.isReplaying?.() ||
        refs.replayRecorder?.getStatus?.().mode === 'replay_done'
      );
      resetLive();
      if (wasRep) {
        b.disposeReplayBar();
        if (refs.replay.isActive()) refs.replay.stopReplay({ preserveSession: true });
        refs.replayRecorder?.stop?.();
      }
      sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
      const isTouch = Boolean(refs.touch.isEnabled?.());
      refs.telemetry?.noteRunStart?.({ retry: !wasRep, isTouch });
      if (wasRep)
        refs.replayRecorder?.beginHumanRun?.(
          { startLevel: state.checkpoint?.level || state.level || 1 },
          { inputDevice: devOf(isTouch) }
        );
      const res = rawRetry();
      if (!wasRep) {
        refs.replayRecorder?.noteRetrySector?.();
        checkpointActiveRun(b, { keepalive: false });
      }
      return res;
    };
  }
  return rawStartMission;
}

function buildReplaysModal(b, replayMenuActions) {
  const { audio, replayCloud, commandBus, settings, refs } = b;
  const modal = createLazyReplaysModal({
    sound: audio,
    listReplays: (o) => replayCloud.listMyReplays(o),
    getLocalReplay: () => refs.replayRecorder?.readLastReplaySummary?.() ?? null,
    flushOutbox: (o) => replayCloud.flushOutbox(o),
    isCloudEnabled: () => settings.replayCloud !== false,
    onPlayReplay: (row) => {
      if (row.local) return (modal.close({ restoreFocus: false }), commandBus.dispatch(CMD.REPLAY_WATCH_LAST));
      const pendingBytes = row.pending ? replayCloud.readPendingOutboxBytes(row.run_id) : null;
      commandBus.dispatch(CMD.REPLAY_PLAY_CLOUD, { id: row.id, pendingBytes });
    },
    onDownloadReplay: (row) => {
      if (row.local) return commandBus.dispatch(CMD.REPLAY_SAVE_IBR2);
      const pb = row.pending ? replayCloud.readPendingOutboxBytes(row.run_id) : null;
      replayMenuActions.downloadCloudRow(row, pb).catch(() => {});
    },
    onAutoSyncLocal: async () => {
      const payload = await refs.replayRecorder?.readLastReplayForUpload?.();
      return payload ? replayCloud.uploadNow({ ...payload, bypassAutoCheck: true }) : { ok: false };
    },
    onDeleteReplay: async (row) => {
      const ls = await refs.replayRecorder?.readLastReplaySummary?.().catch(() => null);
      const same =
        ls &&
        ((row.run_id && ls.run_id === row.run_id) ||
          (ls.seed > 0 &&
            ls.seed === row.seed &&
            ls.total_ticks === row.total_ticks &&
            ls.score === row.score &&
            ls.sector_id === row.sector_id));
      if (row.local || same) (refs.replayRecorder?.clearLastReplay?.(), refs.uiShell.syncReplayButtons?.());
      if (row.pending) return (replayCloud.removePendingOutbox(row.run_id), { ok: true, localOnly: true });
      return row.local ? { ok: true, localOnly: true } : replayCloud.deleteReplay(row.id);
    },
    onOpenImport: () => (modal.close({ restoreFocus: false }), refs.uiShell.openImportPicker?.()),
    onCountChange: (c) => refs.uiShell.syncCloudBadge?.(c),
  });
  return modal;
}

function createDebugApiMounter(b) {
  const { refs, gfx, world, replayCloud } = b;
  const loadDeps = async () => {
    if (!b.debugApiMod) return null;
    const [{ createDebugApi }, replayRecorder, realTelemetry, realReplayCloud] = await Promise.all([
      b.debugApiMod,
      refs.ensureReplayRecorder(),
      refs.telemetry.ensureLoaded(),
      replayCloud.ensureLoaded(),
    ]);
    return { createDebugApi, replayRecorder, realTelemetry, realReplayCloud };
  };
  const mountSync = (deps) => {
    if (deps) {
      const { createDebugApi, replayRecorder, realTelemetry, realReplayCloud } = deps;
      const d = refs.dbg;
      const cfg = {
        ...gfx,
        ...world,
        state: b.state,
        kin: b.kin,
        settings: b.settings,
        settingsStore: b.settingsStore,
      };
      Object.assign(cfg, {
        setAaDebug: gfx.setAaDebugMode,
        getAaDebug: gfx.getAaDebugMode,
        getDebugClock: () => d.refs.debugClock,
        getShadowDebugger: () => d.refs.shadowDebugger,
        getShadowInspector: () => d.refs.shadowInspector,
        getGiInspector: () => d.refs.giInspector,
        getGiInspectorPanel: () => d.refs.giInspectorPanel,
        getSt4dDebug: () => d.refs.st4d,
        auditVram: () => d.auditVram(),
        ensureVramAudit: () => d.ensureVramAudit(),
        ensureShadowTools: () => d.ensureShadowTools(),
        ensureGiTools: () => d.ensureGiTools(),
        getSound: () => b.audio.sound || b.audio,
        touch: refs.touch,
        gamepad: refs.gamepad,
        haptics: b.haptics,
        sim: b.sim,
        photo: refs.photo,
        appController: refs.appController,
        getLoopRef: () => refs.loop,
        replay: refs.replay,
        replayRecorder,
        replayCloud: realReplayCloud || replayCloud,
        telemetry: realTelemetry || refs.telemetry,
        sessionFsm: b.sessionFsm,
        getVersionInfo: b.getVersionInfo,
        flushOutbox: () => b.outboxConsumer.flush(b.sim.outbox),
      });
      window.__IRON_BASTION__ = createDebugApi(cfg);
    }
    b.splash.mark('apiReadyMs');
  };
  return ({ preloadOnly = false, preloaded = undefined } = {}) =>
    preloadOnly ? loadDeps() : preloaded !== undefined ? (mountSync(preloaded), null) : loadDeps().then(mountSync);
}

function wirePauseAndBg(b, replayMenuActions, mobileShell, shipPreview) {
  const { state, keys, sim, sessionFsm, audio, replayCloud, clearInputs, refs } = b;
  const pauseMenu = createPauseMenuController({
    state,
    sessionFsm,
    sound: audio,
    onPauseEnter: () => {
      if (refs.replayRecorder?.isRecording?.()) refs.replayRecorder.saveLastReplay().catch(() => {});
      clearInputs(keys, state);
    },
    onPauseExit: () => (clearInputs(keys, state), refs.loop.flushResumeClock()),
    onRestartSector: () => {
      clearInputs(keys, state);
      sim.retrySector ? sim.retrySector() : sim.startMission({ startLevel: state.level || 1 });
      refs.loop.flushResumeClock();
    },
    onAbortMission: () => {
      if (refs.replayRecorder?.isRecording?.()) {
        const snap = refs.replayRecorder.snapshotRecordingCopy?.();
        refs.replayRecorder.saveLastReplay({ syncOnly: true });
        if (snap?.totalTicks > 0) {
          snap.meta = { ...(snap.meta || {}), endFsm: 'ABORT' };
          replayCloud.scheduleRunUpload({ recording: snap }).catch(() => {});
        }
      }
      if (refs.replayBar || refs.replay.isActive() || refs.replayRecorder?.isReplaying?.())
        return replayMenuActions.exitReplay();
      refs.appController.returnToMissionSelect();
    },
    onToggleFullscreen: () => mobileShell.toggleFullscreen(),
    onOpenSettings: () => refs.telemetry?.noteUiOpen?.('settings'),
    onTabChange: (isOpen, tab) => {
      shipPreview.setActive(isOpen && tab === 'ship');
      if (!isOpen || tab !== 'controls') refs.settingsPanel?.cancelKeyCapture?.();
      if (!isOpen || tab !== 'ship') refs.settingsPanel?.closeShipColorEditor?.({ restoreFocus: false });
    },
  });
  const persistOnBg = (keepalive = false) => {
    replayCloud.flushPendingSync({ keepalive });
    if (!refs.replayRecorder?.isRecording?.()) return;
    refs.replayRecorder.saveLastReplay({ syncOnly: true });
    checkpointActiveRun(b, { keepalive });
  };
  window.addEventListener('pagehide', () => persistOnBg(true));
  window.document?.addEventListener?.(
    'visibilitychange',
    () => window.document.visibilityState === 'hidden' && persistOnBg(false)
  );
  return pauseMenu;
}

function wireReplaysAndLoop(b, rawStartMission) {
  const { state, kin, keys, gfx, world, sim, settings, audio, sessionFsm, outboxConsumer, refs } = b;
  const { endScreen, sectorBanner, comms, tickInputQueue } = b;
  const cpTracker = createPeriodicCheckpointTracker(PERIODIC_CHECKPOINT_INTERVAL_TICKS);
  const maybePeriodicCheckpoint = () => {
    const t = refs.replayRecorder?.getRecordedTicks?.() || 0;
    if (cpTracker.shouldCheckpoint(t)) checkpointActiveRun(b, { asyncGzip: true });
  };
  const loopCfg = { state, kin, ...world, ...gfx, sim, hud: refs.hud, settings };
  Object.assign(loopCfg, {
    pollInputs: (dt) => (refs.gamepad.poll(dt), refs.photo.stepKeyboardOrbit(keys, dt)),
    onPhysicsTick: () => (
      refs.dbg.refs.analysis?.recordTick(),
      refs.dbg.refs.debugClock?.recordFrame(),
      maybePeriodicCheckpoint()
    ),
    onAfterPhysics: (dt) => {
      outboxConsumer.flush(sim.outbox);
      if (!state.attractMode) comms.updateComms(dt);
      refs.dbg.refs.reveal?.tick(dt);
    },
    onAfterInterpolate: (z) => {
      const r = refs.dbg.refs;
      r.st4d?.update(z);
      r.shadowDebugger?.update();
      r.shadowInspector?.renderTelemetry();
      r.giInspector?.update();
      r.giInspectorPanel?.renderTelemetry();
      r.analysis?.render();
      r.reveal?.render();
      refs.replayBar?.render();
    },
    onPostRender: (rend) => (
      refs.dbg.refs.shadowDebugger?.renderOverlay(rend),
      gfx.shipReflections?.renderDebugOverlay?.(rend)
    ),
    onFrameTelemetry: (rawDtMs, stats) => refs.telemetry?.recordFrame(rawDtMs, stats),
    isPaused: () => refs.pauseMenu.isPaused(),
  });
  refs.loop = createGameLoop(loopCfg);
  const shared = { state, keys, sim, scene: gfx.scene, sessionFsm, getLoopRef: () => refs.loop };
  Object.assign(shared, {
    onBeforeSeek: () => {
      world.ensureAllSectorsHydrated?.();
      refs.photo.exitPhotoMode({ restoreCamera: false, flushResume: false, syncSession: false });
    },
    onReplayEnded: () => refs.replayBar?.syncControls?.(),
    flushOutbox: () => outboxConsumer.flush(sim.outbox),
    flushSilentBgm: () => outboxConsumer.flushSilentBgm(sim.outbox),
    clearOutbox: () => sim.outbox?.clear?.(),
    preloadAudioScores: () => audio.ensureAllScores(),
    setSilentSeek: (a) => audio.setSilentSeek(a),
    onAudioResync: (t) => audio.resyncBgm(t),
    getBgmLogicalSnapshot: () => audio.getBgmLogicalSnapshot(),
    restoreBgmLogicalSnapshot: (s, t) => audio.restoreBgmLogicalSnapshot(s, t),
    onCutSeeked: () => {
      endScreen.hide();
      clearVeil(sectorBanner);
      sectorBanner.setDamageVignette(0);
      gfx.setExposurePulse(0);
      gfx.setDesaturate(0);
      world.arenas?.resetPyroContinuous?.();
      refs.loop.renderCurrentFrame?.();
    },
  });
  refs.replay = createReplayController({
    ...shared,
    startMissionImpl: rawStartMission,
    setBeforePhysicsStep: (fn) => refs.loop.setBeforePhysicsStep?.(fn),
    onReplayChange: ({ active, replayUrl }) => {
      if (active) refs.replayRecorder?.stop?.();
      refs.dbg.refs.analysis?.reset();
      if (refs.dbg.refs.analysis?.isEnabled() && active && replayUrl)
        refs.dbg.refs.analysis.loadTraceForReplayUrl(replayUrl);
    },
  });
  let recPromise = null;
  refs.ensureReplayRecorder = () => {
    if (refs.replayRecorder) return Promise.resolve(refs.replayRecorder);
    return (recPromise ??= (b.replayRecorderMod || import('./app/replayRecorder.js')).then(
      ({ createReplayRecorder }) => {
        if (!refs.replayRecorder) {
          const recCfg = { ...shared, rawStartMission, tickInputQueue, getVersionInfo: b.getVersionInfo };
          refs.replayRecorder = createReplayRecorder(
            Object.assign(recCfg, {
              isExternalReplayActive: () => refs.replay.isActive(),
              resolveDefaultDebrisMode: () =>
                isCoarsePointer() || ['MOBILE', 'PERF', 'PERFORMANCE'].includes(settings?.preset)
                  ? 'mobile'
                  : 'desktop',
              getGpuProfile: () => gfx.getGpuProfile?.()?.id || '',
            })
          );
          refs.replayRecorder.attachLoop();
        }
        return refs.replayRecorder;
      }
    ));
  };
}

function wireUiAndControls(b) {
  const { state, kin, keys, gfx, world, sim, settings, settingsStore, audio, comms, haptics } = b;
  const { commandBus, tickInputQueue, sessionFsm, clearInputs, replayCloud, refs } = b;
  const hasSavedReplay = () => (refs.replayRecorder ? refs.replayRecorder.hasLastReplay() : hasSavedLocalReplay());
  const endScreen = (b.endScreen = createEndScreenController({ hasSavedReplay }));
  const sectorBanner = (b.sectorBanner = refs.sectorBanner = createSectorBannerController());
  const photoOverlay = createPhotoOverlay();

  const shellCfg = { commandBus, settingsPanel: refs.settingsPanel, endScreen, sectorBanner, photoOverlay, comms };
  const uiShell = (refs.uiShell = createUiShell(
    Object.assign(shellCfg, {
      isShadowInspectorOpen: () => refs.dbg?.refs?.shadowInspector?.isOpen?.() ?? false,
      isGiInspectorOpen: () => refs.dbg?.refs?.giInspectorPanel?.isOpen?.() ?? false,
      isAnalysisOpen: () => refs.dbg?.refs?.analysis?.isEnabled?.() ?? false,
      isSt4dOpen: () => refs.dbg?.refs?.st4d?.isEnabled?.() ?? false,
      isRevealOpen: () => Boolean(refs.dbg?.refs?.reveal),
      exitReveal: () => {
        refs.dbg?.refs?.reveal?.destroy?.();
        if (refs.dbg?.refs) refs.dbg.refs.reveal = null;
        refs.appController?.returnToMissionSelect?.();
      },
    })
  ));
  const obCfg = { audioEngine: audio, comms, haptics, state, uiScreens: { endScreen, sectorBanner } };
  b.outboxConsumer = createOutboxConsumer(
    Object.assign(obCfg, {
      getRunMetrics: () => refs.hud?.getRunMetrics?.() ?? null,
      isAttractMode: () => Boolean(state.attractMode),
      onExposurePulse: gfx.setExposurePulse,
      onDesaturate: gfx.setDesaturate,
      onFogNear: gfx.setFogNear,
      onWaterSplash: (x, y, z, ws, hs, hx, hz, tag) => {
        const sz = state.worldScrollZ || 0;
        gfx.waterVfx?.spawnSplash?.(x, y, z, ws, hs, state.biomeMix || 0, sz);
        gfx.waterPenetration?.registerSplashRipple?.(x, z - sz, ws);
        refs.dbg?.refs.st4d?.recordWaterEntry?.(x, y, z, ws, hs, hx, hz, tag);
      },
      onRingCollect: (x, y, z, u, r) => gfx.triggerRingCollect?.(x, y, z, u, r),
      onScorePop: (d, x, y, z) => refs.hud?.enqueueScorePop?.(d, x, y, z),
      onMissionEnd: (info) => {
        if (refs.replayRecorder?.isRecording?.()) {
          const snap = refs.replayRecorder.snapshotRecordingCopy();
          refs.replayRecorder
            .saveLastReplay()
            .then((r) => r?.ok && uiShell.syncReplayButtons?.(true))
            .catch(() => {});
          replayCloud.scheduleRunUpload({ recording: snap }).catch(() => {});
        }
        const isRep = Boolean(
          sessionFsm.isReplaySession() ||
          refs.replay.isActive() ||
          refs.replayRecorder?.isReplaying?.() ||
          refs.replayRecorder?.getStatus?.().mode === 'replay_done'
        );
        if (!isRep) uiShell.startScreen?.recordMissionEnd?.(info);
        uiShell.syncReplayButtons?.();
      },
      onMissionStart: () => {
        gfx.waterVfx?.reset?.();
        gfx.waterPenetration?.reset?.();
        gfx.ringCollectVfx?.clear?.();
        comms?.dismissComms?.();
        const tu = world.arwing?.triPlumeUniforms;
        if (tu) tu.uBoostMix.value = tu.uBrakeMix.value = tu.uHoverMix.value = 0;
      },
    })
  );
  b.mountReplayBar = async (onRestart, controller = null) => {
    b.disposeReplayBar();
    const { createReplayBar } = await import('./ui/replayBar.js');
    const barCfg = { state, audio, settingsStore, onRestart, controller, doc: window.document };
    refs.replayBar = createReplayBar(
      Object.assign(barCfg, { getLoopRef: () => refs.loop, onExit: () => commandBus.dispatch(CMD.REPLAY_EXIT) })
    );
    uiShell.attachReplayBar?.(refs.replayBar);
    return refs.replayBar;
  };
  const dbg = (refs.dbg = createLazyDebugTools(b));
  const profilerProvider = createProfilerProvider({
    ...gfx,
    arenas: world.arenas,
    state,
    sound: audio,
    auditVram: () => dbg.auditVram(),
  });
  const hudCfg = { state, ...world, camera: gfx.camera, settings, profilerProvider };
  refs.hud = createHudController(
    Object.assign(hudCfg, {
      onFpsSample: (fps, canScale, low1) => b.dynamicResScaler.step(fps, canScale, low1),
      isProfilerOpen: () => uiShell.isProfilerOpen(),
      isGamepadActive: () => refs.gamepad.isActive(),
      getGamepadFamily: () => refs.gamepad.getFamily(),
      onCriticalChange: (a) => comms.setCriticalMode(a),
      onCriticalAlert: (k) =>
        comms.pushComms(
          k === 'shield' ? 'FOX // LEADER' : 'SLIPPY // TECH',
          k === 'shield'
            ? 'Your G-Diffuser is critical — break off and recharge!'
            : 'Airframe critical — fall back and hold air-brake!',
          '#ff4d5e',
          k === 'shield' ? 380 : 410,
          5.0
        ),
    })
  );
  const photoCfg = { state, kin, fsm: sim.fsm, sessionFsm, ...world, enemies: world.arenas.allEnemySlots };
  const photo = (refs.photo = createPhotoController(
    Object.assign(photoCfg, {
      camera: gfx.camera,
      orbitControls: gfx.orbitControls,
      onResumeFlush: () => (audio.resyncBgm(state.simTime), refs.loop.flushResumeClock()),
      onBeforePhotoEnter: () => {
        clearInputs(keys, state);
        clearVeil(sectorBanner);
        audio.silenceEngine();
        audio.flushBgmVoices();
        dbg.refs.shadowDebugger?.setPhotoSuspend?.(true);
      },
      onPhotoEnter: () => {
        photoOverlay.syncHint({ isGamepad: refs.gamepad.isActive(), gamepadFamily: refs.gamepad.getFamily() });
        photoOverlay.setActive(true);
      },
      onPhotoExit: () => photoOverlay.setActive(false),
      onSubjectChange: (l) => photoOverlay.setSubject(l),
      onChromeToggle: (h) => photoOverlay.setChromeHidden(h),
      onAfterPhotoExit: () => dbg.refs.shadowDebugger?.setPhotoSuspend?.(false),
    })
  ));
  state.keyBindings = settings.keyBindings;
  refs.state = state;
  const inputBase = {
    state,
    kin,
    keys,
    settings,
    sound: audio,
    sim,
    photo,
    ui: uiShell,
    commandBus,
    tickInputQueue,
    haptics,
  };
  const touch = (refs.touch = createTouchControls({
    ...inputBase,
    onTouchWake: () => refs.gamepad.resetInputNotified(),
  }));
  const gamepad = (refs.gamepad = createGamepadController({
    ...inputBase,
    onActivityChange: ({ active, family, genericAdapter, hasInput }) => {
      if (hasInput) {
        touch.setGamepadOverride(true);
        uiShell.setGamepadNav?.(true);
      } else if (!active) {
        uiShell.setGamepadNav?.(false);
      }
      uiShell.syncGamepadProfile(family, Boolean(active && genericAdapter));
      photoOverlay.syncHint({ isGamepad: active, gamepadFamily: family });
    },
  }));
  bindInputHandlers({ ...inputBase, renderer: gfx.renderer });
  const startCfg = { state, sound: audio, ui: uiShell, commandBus, hasSavedReplay };
  uiShell.attachStartScreen(
    createStartScreenController(
      Object.assign(startCfg, {
        isTouchEnabled: touch.isEnabled,
        isGamepadActive: gamepad.isActive,
        getGamepadFamily: gamepad.getFamily,
        getGamepadGeneric: gamepad.isGenericAdapter,
      })
    )
  );
  uiShell.syncKeyBindings?.(settings.keyBindings);
  const mobileShell = createMobileShell({ isTouchEnabled: touch.isEnabled });
  mobileShell.suppressGestures();
  mobileShell.bindTriggers(MOBILE_TRIGGERS);
  mobileShell.bindFullscreenButton('btn-fullscreen');

  const actCfg = {
    state,
    sessionFsm,
    audio,
    uiShell,
    photo,
    mountReplayBar: b.mountReplayBar,
    disposeReplayBar: b.disposeReplayBar,
  };
  const replayMenuActions = createLazyReplaySessionActions(
    Object.assign(actCfg, {
      getReplay: () => refs.replay,
      getReplayRecorder: () => refs.replayRecorder,
      getReplayCloud: () => replayCloud,
      getAppController: () => refs.appController,
      getLoopRef: () => refs.loop,
    }),
    { ensureReplayRecorder: () => refs.ensureReplayRecorder?.() }
  );
  uiShell.attachReplaysModal(buildReplaysModal(b, replayMenuActions));
  const controlsShowcase = createControlsShowcaseModal({
    sound: audio,
    getSettings: () => ({ ...settingsStore.get(), mouseAim: Boolean(state.mouseAim) }),
    isTouchEnabled: touch.isEnabled,
    isGamepadActive: gamepad.isActive,
    getGamepadFamily: gamepad.getFamily,
    getGamepadGeneric: gamepad.isGenericAdapter,
    onOpenRemap: () => commandBus.dispatch(CMD.UI_OPEN_CONTROLS_REMAP),
  });
  const controlsTestStage = createLazyControlsTestStage(() => ({
    ...controlsShowcase.getTestStageElements(),
    getSettings: () => settingsStore.get(),
  }));
  controlsShowcase.attachTestStage(controlsTestStage);
  settingsStore.subscribe('ship', (cfg) => controlsTestStage.syncLivery(cfg));
  uiShell.attachControlsShowcase(controlsShowcase);
  const appCfg = { commandBus, state, keys, sim, world, audio, photo, uiShell, sessionFsm, gfx, dbg };
  refs.appController = createAppController(
    Object.assign(appCfg, { replayActions: replayMenuActions, clearTransientInputs: clearInputs })
  );
  const shipPreview = createLazyShipPreview(() => ({
    ...refs.settingsPanel.getShipPreviewElements(),
    getSettings: () => settingsStore.get(),
  }));
  refs.settingsPanel.bindShipPreviewControls((cam) => shipPreview.setPresetView(cam));
  settingsStore.subscribe('ship', (cfg) => shipPreview.syncLivery(cfg));
  refs.pauseMenu = wirePauseAndBg(b, replayMenuActions, mobileShell, shipPreview);
  uiShell.attachPauseMenu(refs.pauseMenu);
  uiShell.attachShipPreview(shipPreview);
}

function syncBootGpuProfile(settings, settingsStore, gpuProfile, hadSavedSettings) {
  if (!gpuProfile) return;
  if (!hadSavedSettings || (settings.gpuProfileId && settings.gpuProfileId !== gpuProfile.id))
    settingsStore.applyGpuProfileDefaults(gpuProfile);
  else if (!settings.gpuProfileId) {
    settings.gpuProfileId = gpuProfile.id;
    saveSettings(settings);
  }
}

async function boot() {
  let versionInfo = DEFAULT_VERSION_INFO;
  mountSettingsDom();
  mountVersionUi(fetchVersionInfo().then((info) => (versionInfo = info)));
  const splash = createBootSplash();
  const urlParams = new URLSearchParams(window.location.search);
  const instantMode = Boolean(
    urlParams.get('replay') || urlParams.get('reveal') || urlParams.get('capture') === '1'
  );
  if (instantMode) splash.dismissImmediate();

  const hadSavedSettings = hasSavedSettings();
  const settings = loadSettings();
  const settingsStore = createSettingsStore(settings);
  const commandBus = createCommandBus();
  let dynScale = null;
  const dynamicResScaler = createDynamicResScaler({ settingsStore, onDynamicScale: (s) => dynScale?.(s) });
  const audio = createAudioEngine(settings);
  const comms = createComms(audio);
  const haptics = createHaptics(settings);
  const refs = {
    settingsPanel: { isProfilerOpen: () => false },
    touch: { applySettings: () => {}, isEnabled: () => false },
    gamepad: { isActive: () => false, getFamily: () => 'xbox', resetInputNotified: () => {} },
    replay: { isAttractMode: () => false, isActive: () => false, stopReplay: () => {} },
    loop: { flushResumeClock: () => {} },
  };
  if (!instantMode) {
    splash.setStage(20, 'Initializing WebGL2 & atmosphere…', 'gfxStartMs');
    await splash.yieldToPaint();
  }
  const debugApiMod = shouldExposeDebugApi(window.location) ? import('./app/debugApi.js') : null;
  const replayRecorderMod = debugApiMod ? import('./app/replayRecorder.js') : null;
  const telemetryMod = debugApiMod ? import('./app/sessionTelemetry.js') : null;
  const replayCloudMod = debugApiMod ? import('./app/replayCloud.js') : null;
  const attractDataPromise =
    !instantMode && urlParams.get('noattract') !== '1' ? resolveAttractReplayData() : null;
  const procTexSize = resolvePrefetchProcTexSize(window);
  const prebakedTextures = instantMode
    ? await Promise.all([
        loadPrebakedProceduralTextures({ size: procTexSize, wave: 1, timeoutMs: 1200 }),
        loadPrebakedProceduralTextures({ size: procTexSize, wave: 2, timeoutMs: 1200 }),
      ]).then(([w1, w2]) => (w1 || w2 ? { ...w1, ...w2, _prebakedSize: procTexSize } : null))
    : await loadPrebakedProceduralTextures({ size: procTexSize, wave: 1, timeoutMs: 200 });
  const gfx = createGraphicEngine({
    settings,
    fitCanvas: fitCanvasToViewport,
    isProfilerOpen: () => refs.settingsPanel.isProfilerOpen(),
    checkShaderErrors: urlParams.get('shaderDebug') === '1' || urlParams.get('shadowDebug') === '1',
    deferSecondaryBootAssets: !instantMode,
    gringMats: getGRingMaterials(),
    prebakedTextures,
  });
  splash.mark('gfxEndMs');
  dynScale = gfx.applyDynamicResScale;
  settingsStore.subscribe('graphics', (cfg, meta) => gfx.applySettings(cfg, meta));
  settingsStore.subscribe('audio', () => audio.applySettings());
  settingsStore.subscribe('controls', (cfg) => {
    if (refs.state) refs.state.keyBindings = cfg.keyBindings;
    refs.touch.applySettings();
    refs.uiShell?.syncKeyBindings?.(cfg.keyBindings);
    refs.uiShell?.syncControlsSettings?.(cfg);
  });
  syncBootGpuProfile(settings, settingsStore, gfx.gpuProfile, hadSavedSettings);
  applyUrlGraphicOverrides(urlParams, settings, gfx);
  const spCfg = {
    ...gfx,
    settingsStore,
    commandBus,
    setWaterDebug: gfx.setWaterDebugMode,
    getWaterDebug: gfx.getWaterDebugMode,
  };
  refs.settingsPanel = initSettingsAndProfiler(
    Object.assign(spCfg, {
      setAaDebug: gfx.setAaDebugMode,
      getAaDebug: gfx.getAaDebugMode,
      getEffectiveMsaa: gfx.postfx.getEffectiveMsaa,
      getBloomMode: gfx.postfx.getBloomMode,
      onSettingsOpen: () => refs.telemetry?.noteUiOpen?.('settings'),
    })
  );
  bindViewportEvents({ onResize: () => (gfx.postfx.resizeRenderer(), gfx.setAaDebugMode(gfx.getAaDebugMode())) });

  if (!instantMode) {
    splash.setStage(52, 'Building Arwing & defense sectors…', 'worldStartMs');
    await splash.yieldToPaint();
  }
  await loadPrecomputedAoUv2();
  const world = buildWorldEntities(gfx, !instantMode, settings.preset);
  world.arenas?.setPyroPreset?.(settings.preset);
  settingsStore.subscribe('graphics', (cfg) => world.arenas?.setPyroPreset?.(cfg.preset));
  world.arwing.applyLivery(settings);
  settingsStore.subscribe('ship', (cfg) => world.arwing.applyLivery(cfg));
  stripUnusedBasicAttributes(gfx.scene);
  splash.mark('worldEndMs');

  const { state, kin, keys } = createGameState();
  const tickInputQueue = createTickInputQueue();
  const clearInputs = (k, s) => clearTransientInputs(k, s, tickInputQueue);
  const disposeReplayBar = () => {
    refs.replayBar?.dispose?.();
    refs.replayBar = null;
    refs.uiShell?.attachReplayBar?.(null);
  };
  const sessionFsm = createSessionFsm({
    state,
    initial: SESSION_STATE.TITLE_IDLE,
    onExit: (from, to) => {
      if (from === SESSION_STATE.PHOTO_INSPECT && to !== SESSION_STATE.PHOTO_INSPECT)
        refs.photo?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
      if (from === SESSION_STATE.LIVE_PAUSED && to !== SESSION_STATE.LIVE_PAUSED)
        refs.pauseMenu?.closeModal?.({ restoreFocus: false });
    },
    onEnter: (to) => {
      if (to === SESSION_STATE.PHOTO_INSPECT) clearVeil(refs.sectorBanner);
      else if (to === SESSION_STATE.TITLE_IDLE) {
        gfx.setDesaturate(0);
        gfx.setExposurePulse(0);
        gfx.setFogNear(95);
        refs.sectorBanner?.setTransitionVeil?.(0, '#ffffff');
        refs.sectorBanner?.setDamageVignette?.(0);
      }
    },
  });
  const simCfg = { state, kin, keys, ...world, camera: gfx.camera, orbitControls: gfx.orbitControls };
  const sim = createSimulation(Object.assign(simCfg, { outbox: createOutbox(256), settings }));
  const isActiveLiveRun = () => {
    if (!refs.replayRecorder?.isRecording?.()) return false;
    const caps = getStateCaps(state.fsm?.current);
    return Boolean(caps.started && !caps.ended);
  };
  const telCfg = { state, settings, renderer: gfx.renderer, postfx: gfx.postfx, sound: audio, splash, urlParams };
  refs.telemetry = createLazySessionTelemetry(
    Object.assign(telCfg, { getVersionInfo: () => versionInfo }),
    telemetryMod ? { loadModule: () => telemetryMod } : undefined
  );
  const replayCloud = createLazyReplayCloud(
    {
      settings,
      urlParams,
      getUploadContext: () => refs.telemetry?.getUploadContext?.() ?? null,
      getActiveRunId: () => (isActiveLiveRun() ? refs.replayRecorder?.getStatus?.().runId || '' : ''),
      onSyncStatusChange: (st) => {
        refs.uiShell?.syncCloudStatus?.(st);
        if (st.status === 'synced' || st.status === 'queued') {
          replayCloud
            .listMyReplays({ limit: 1 })
            .then((r) => {
              if (r?.ok) refs.uiShell?.syncCloudBadge?.(Math.max(r.total || 0, r.pending?.length || 0));
              else if (st.pending > 0) refs.uiShell?.syncCloudBadge?.(st.pending);
            })
            .catch(() => {});
        }
      },
    },
    replayCloudMod ? { loadModule: () => replayCloudMod } : undefined
  );
  settingsStore.subscribe('ui', (cfg) => cfg.replayCloud !== false && replayCloud.flushOutbox().catch(() => {}));

  const b = { splash, urlParams, settings, settingsStore, commandBus, dynamicResScaler, audio, comms, haptics };
  Object.assign(b, {
    gfx,
    world,
    state,
    kin,
    keys,
    sim,
    tickInputQueue,
    sessionFsm,
    clearInputs,
    disposeReplayBar,
  });
  Object.assign(b, { isActiveLiveRun, replayCloud, attractDataPromise, debugApiMod, replayRecorderMod, refs });
  b.getVersionInfo = () => versionInfo;

  const rawStartMission = wrapSimLifecycle(b);
  wireUiAndControls(b);
  wireReplaysAndLoop(b, rawStartMission);
  await preloadRequestedDebugTools(urlParams, refs.dbg, gfx.precomputedGi, refs.uiShell);

  if (instantMode) {
    const bosses = [world.boss, world.canyonBoss, world.boaBoss];
    const sceneryLists = [world.sceneryList, world.canyonSceneryList, world.jungleSceneryList];
    gfx.precompileSceneShaders({ bosses, sceneryLists, arenas: world.arenas, arwing: world.arwing });
  }
  if (debugApiMod) {
    refs.ensureReplayRecorder().catch(() => {});
    refs.telemetry.ensureLoaded().catch(() => {});
    replayCloud.ensureLoaded().catch(() => {});
  }
  b.exposeDebugApi = createDebugApiMounter(b);
  await launchInitialMode(b);
  refs.telemetry?.noteBootReady?.();
  replayCloud.noteBootReady();
}

boot().catch((err) => console.error('Iron Bastion boot failed:', err));
