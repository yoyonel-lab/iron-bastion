import * as THREE from 'three';

import { PRESETS, UI_THEME_PRESETS, loadSettings, hasSavedSettings, saveSettings } from './core/settings.js';
import { isCoarsePointer } from './core/device.js';
import { parseAaUrlOverride } from './core/gpuProfile.js';
import { createSettingsStore } from './core/settingsStore.js';
import { createCommandBus, CMD } from './core/commandBus.js';
import { SESSION_EVENT, SESSION_STATE, createSessionFsm } from './core/sessionFsm.js';
import { createOutbox } from './core/outbox.js';
import { createTickInputQueue } from './core/tickInputQueue.js';
import { decompressReplayBinary, hasSavedLocalReplay, parseCloudReplayParam } from './core/replayFormat.js';
import { DEFAULT_VERSION_INFO, fetchVersionInfo } from './core/buildVersion.js';
import { createBootSplash } from './app/bootSplash.js';
import { createDynamicResScaler } from './app/dynamicResScaler.js';
import { createAppController } from './app/appController.js';
import { createProfilerProvider } from './app/profilerProvider.js';
import { createGameLoop } from './app/loop.js';
import { createOutboxConsumer } from './app/outboxConsumer.js';
import { createReplayController } from './app/replayController.js';
import { createReplayCloudClient } from './app/replayCloud.js';
import { createReplayRecorder } from './app/replayRecorder.js';
import { createReplayBarAdapter, createReplaySessionActions } from './app/replaySession.js';
import { createDebugApi } from './app/debugApi.js';
import { createSessionTelemetry } from './app/sessionTelemetry.js';
import { createAudioEngine } from './audio/AudioEngine.js';
import { createGraphicEngine } from './graphics/GraphicEngine.js';
import { stripUnusedBasicAttributes } from './graphics/gpuResourceManager.js';
import { createArwingRig } from './entities/ArwingRig.js';
import { computeArwingHitboxParts } from './entities/arwingHitboxes.js';
import { ARWING_SCALE } from './core/worldSpecs.js';
import { createWorldArenas } from './entities/worldArenas.js';
import { spawnCorridorScenery, createSpeedLines } from './entities/scenery.js';
import { spawnCanyonScenery } from './entities/canyonScenery.js';
import { spawnJungleScenery } from './entities/jungleScenery.js';
import { createIronBastionBoss } from './entities/IronBastionBoss.js';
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
import { initSettingsAndProfiler } from './ui/settingsPanel.js';
import { createPauseMenuController } from './ui/pauseMenu.js';
import { createShipPreview } from './graphics/shipPreview.js';
import { createHudController } from './ui/hud.js';
import { createMobileShell } from './ui/mobileShell.js';
import { createStartScreenController } from './ui/startScreen.js';
import { createReplayHistoryModal } from './ui/replayHistoryModal.js';
import { formatCloudReplayFilename } from './ui/replayFileIo.js';
import { mountVersionUi } from './ui/versionBadge.js';
import { fitCanvasToViewport, bindViewportEvents } from './ui/viewport.js';
import { createHaptics } from './input/haptics.js';
import { createTouchControls } from './input/touchControls.js';
import { createGamepadController } from './input/gamepad.js';

const ATTRACT_REPLAY_URL = 'replays/campaign.ibr2';

function tagSceneryOwner(gpuManager, list, owner, scope) {
  if (!gpuManager || !list) return;
  if (list.bossBackdrop) gpuManager.tagResource(list.bossBackdrop, { owner, scope });
  for (let i = 0; i < list.length; i++) {
    if (list[i]?.mesh) gpuManager.tagResource(list[i].mesh, { owner, scope });
  }
  list.instancedMeshes?.forEach((m) => gpuManager.tagResource(m, { owner, scope }));
}

function buildWorldEntities(gfx) {
  const {
    scene,
    textures,
    materials,
    oceanMat,
    staticShadows,
    precomputedGi,
    waterReflections,
    shipReflections,
    gpuManager,
  } = gfx;
  const arwing = createArwingRig(textures);
  arwing.shipRoot.scale.setScalar(ARWING_SCALE);
  arwing.hitboxParts = computeArwingHitboxParts(arwing, ARWING_SCALE);
  gpuManager?.tagResource(arwing.shipRoot, { owner: 'arwing', scope: 'global' });
  scene.add(arwing.shipRoot);
  arwing.shipRoot.position.set(0, 6.5, 0);

  const boss = createIronBastionBoss(materials);
  boss.root.visible = false;
  gpuManager?.tagResource(boss.root, { owner: 'boss1', scope: 'sector-1' });
  scene.add(boss.root);
  const canyonBoss = createCanyonGoliathBoss(materials);
  canyonBoss.root.visible = false;
  gpuManager?.tagResource(canyonBoss.root, { owner: 'boss2', scope: 'sector-2' });
  scene.add(canyonBoss.root);
  const boaBoss = createAmazonBoaBoss(materials);
  boaBoss.root.visible = false;
  gpuManager?.tagResource(boaBoss.root, { owner: 'boss3', scope: 'sector-3' });
  scene.add(boaBoss.root);

  const worldPropsGroup = new THREE.Group();
  scene.add(worldPropsGroup);
  const sceneryList = spawnCorridorScenery(worldPropsGroup, materials);
  const canyonSceneryList = spawnCanyonScenery(worldPropsGroup, materials);
  const jungleSceneryList = spawnJungleScenery(worldPropsGroup, materials, oceanMat, gpuManager);
  tagSceneryOwner(gpuManager, sceneryList, 'sceneryS1', 'sector-1');
  tagSceneryOwner(gpuManager, canyonSceneryList, 'sceneryS2', 'sector-2');
  tagSceneryOwner(gpuManager, jungleSceneryList, 'sceneryS3', 'sector-3');
  for (const list of [canyonSceneryList, jungleSceneryList]) {
    if (list.bossBackdrop) list.bossBackdrop.visible = false;
    for (const s of list) if (s?.mesh) s.mesh.visible = false;
    list.instancedMeshes?.forEach((m) => {
      m.visible = false;
    });
  }
  staticShadows?.registerSectorCasters?.({
    level: 1,
    sceneryList,
    extraStaticMeshes: [{ root: boss.carrierHull, sourceVisibility: boss.root, phase2Only: true }],
  });
  staticShadows?.registerSectorCasters?.({
    level: 2,
    sceneryList: canyonSceneryList,
  });
  staticShadows?.registerSectorCasters?.({
    level: 3,
    sceneryList: jungleSceneryList,
    extraStaticMeshes: [
      {
        root: jungleSceneryList.bossBackdrop,
        sourceVisibility: jungleSceneryList.bossBackdrop,
        phase2Only: true,
        includeWhenScrolling: true,
        scrollMinZ: -265,
      },
    ],
    skipMaterials: oceanMat ? new Set([oceanMat]) : null,
  });
  waterReflections?.registerArwingProxy?.(arwing);
  shipReflections?.bindArwing?.(arwing);
  waterReflections?.registerSectorProxies?.({ level: 1, sceneryList });
  waterReflections?.registerSectorProxies?.({ level: 2, sceneryList: canyonSceneryList });
  waterReflections?.registerSectorProxies?.({
    level: 3,
    sceneryList: jungleSceneryList,
    extraStaticMeshes: [
      { root: jungleSceneryList.bossBackdrop, sourceVisibility: jungleSceneryList.bossBackdrop },
    ],
    skipMaterials: oceanMat ? new Set([oceanMat]) : null,
  });
  precomputedGi?.registerSector?.({ level: 1, sceneryList, floorY: 0 });
  precomputedGi?.registerSector?.({ level: 2, sceneryList: canyonSceneryList, floorY: 0 });
  precomputedGi?.registerSector?.({ level: 3, sceneryList: jungleSceneryList, floorY: 14 });
  const speedLines = createSpeedLines(scene);

  const dynamicGroup = new THREE.Group();
  gpuManager?.tagResource(dynamicGroup, { owner: 'arenas', scope: 'global' });
  scene.add(dynamicGroup);
  const arenas = createWorldArenas(dynamicGroup, textures);

  return {
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    speedLines,
    arenas,
  };
}

async function resolveAttractReplayData() {
  try {
    let raw = null;
    if (window.__CAMPAIGN_REPLAY_PROMISE__) {
      raw = await window.__CAMPAIGN_REPLAY_PROMISE__;
    } else {
      const res = await fetch(ATTRACT_REPLAY_URL);
      raw = res.ok ? await res.arrayBuffer() : null;
    }
    return raw ? await decompressReplayBinary(raw) : null;
  } catch {
    return null;
  }
}

function scheduleSecondaryShaderPrecompile(gfx, world, splash, settings, audio) {
  const isMobile = settings?.preset === 'MOBILE';
  setTimeout(() => {
    audio?.prewarmBuffers?.();
  }, 120);
  setTimeout(() => {
    gfx
      .precompileSceneShadersAsync(
        {
          bosses: [world.boss, world.canyonBoss, world.boaBoss],
          sceneryLists: [world.sceneryList, world.canyonSceneryList, world.jungleSceneryList],
          arenas: world.arenas,
          arwing: world.arwing,
          speedLines: world.speedLines,
          includeEnv: true,
          includeVistaRings: true,
        },
        {
          batchSize: 4,
          maxItemsPerSlice: isMobile ? 1 : 2,
          syncBudgetMs: isMobile ? 2.5 : 4,
          yieldMs: isMobile ? 34 : 18,
        }
      )
      .then(() => splash.mark('wave2CompileEndMs'))
      .catch(() => {});
  }, 250);
}

function createLazyDebugTools({
  gfx,
  world,
  state,
  kin,
  keys,
  sim,
  settings,
  settingsStore,
  audio,
  outboxConsumer,
  getLoopRef,
  getReplayRef,
}) {
  const { scene, renderer, camera, postfx, staticShadows, precomputedGi, contactAo, waterReflections } = gfx;
  const refs = {
    st4d: null,
    analysis: null,
    debugClock: null,
    shadowDebugger: null,
    shadowInspector: null,
    giInspector: null,
    giInspectorPanel: null,
    reveal: null,
    auditGpuResources: null,
  };
  const pending = { st4d: null, analysis: null, shadow: null, gi: null, vram: null };

  const ensureSt4dDebug = () => {
    if (refs.st4d) return Promise.resolve(refs.st4d);
    if (!pending.st4d) {
      pending.st4d = import('./graphics/st4dDebugOverlay.js').then(({ createSt4dDebugOverlay }) => {
        refs.st4d = createSt4dDebugOverlay({
          scene,
          state,
          kin,
          ...world,
          physicsEngine: sim.physicsEngine,
          stepEnemyMotion,
        });
        return refs.st4d;
      });
    }
    return pending.st4d;
  };

  const ensureAnalysisOverlay = () => {
    if (refs.analysis) return Promise.resolve(refs.analysis);
    if (!pending.analysis) {
      pending.analysis = import('./ui/analysisOverlay.js').then(({ createAnalysisOverlay }) => {
        refs.analysis = createAnalysisOverlay({
          state,
          keys,
          getReplayStatus: () => getReplayRef().getStatus?.() ?? null,
        });
        return refs.analysis;
      });
    }
    return pending.analysis;
  };

  const ensureShadowTools = () => {
    if (refs.shadowInspector) return Promise.resolve(refs);
    if (!pending.shadow) {
      pending.shadow = Promise.all([
        import('./app/debugClock.js'),
        import('./graphics/shadowDebugger.js'),
        import('./ui/shadowInspectorPanel.js'),
      ]).then(([{ createDebugClock }, { createShadowDebugger }, { createShadowInspectorPanel }]) => {
        refs.debugClock = createDebugClock({
          state,
          kin,
          sim,
          sceneryList: world.sceneryList,
          canyonSceneryList: world.canyonSceneryList,
          jungleSceneryList: world.jungleSceneryList,
          boss: world.boss,
          canyonBoss: world.canyonBoss,
          boaBoss: world.boaBoss,
          getLoopRef,
          staticShadows,
          onTimelineSeek: () => refs.giInspector?.invalidate?.(),
          onAudioSpeedChange: (mul) => audio?.setSimSpeed?.(mul),
          onAudioPauseChange: (paused) => {
            if (paused) audio?.flushBgmVoices?.();
            else audio?.resyncBgm?.(state.simTime);
          },
          onAudioResync: (t) => audio?.resyncBgm?.(t),
          flushOutbox: () => outboxConsumer.flush(sim.outbox),
        });
        refs.shadowDebugger = createShadowDebugger({
          scene,
          renderer,
          playerCamera: camera,
          postfx,
          staticShadows,
          contactAo,
          oceanMat: gfx.oceanMat,
          waterVfx: gfx.waterVfx,
          arwing: world.arwing,
          arenas: world.arenas,
          boss: world.boss,
          canyonBoss: world.canyonBoss,
          boaBoss: world.boaBoss,
          sceneryList: world.sceneryList,
          canyonSceneryList: world.canyonSceneryList,
          jungleSceneryList: world.jungleSceneryList,
          state,
        });
        refs.shadowInspector = createShadowInspectorPanel({
          debugClock: refs.debugClock,
          shadowDebugger: refs.shadowDebugger,
          staticShadows,
          renderer,
        });
        gfx.gpuManager?.registerRenderTargetProvider(
          'shadowDebugger',
          () => refs.shadowDebugger.getRenderTargets(),
          {
            owner: 'shadowDebugger',
            scope: 'debug-f6',
          }
        );
        return refs;
      });
    }
    return pending.shadow;
  };

  const ensureGiTools = () => {
    if (refs.giInspectorPanel) return Promise.resolve(refs);
    if (!pending.gi) {
      pending.gi = Promise.all([import('./graphics/giInspector.js'), import('./ui/giInspectorPanel.js')]).then(
        ([{ createGiInspector }, { createGiInspectorPanel }]) => {
          refs.giInspector = createGiInspector({
            scene,
            precomputedGi,
            arwing: world.arwing,
            state,
            gpuManager: gfx.gpuManager,
          });
          refs.giInspectorPanel = createGiInspectorPanel({
            giInspector: refs.giInspector,
            precomputedGi,
            settings,
            settingsStore,
          });
          return refs;
        }
      );
    }
    return pending.gi;
  };

  const auditVram = () =>
    refs.auditGpuResources
      ? refs.auditGpuResources({
          scene,
          renderer,
          gpuManager: gfx.gpuManager,
          postfx,
          staticShadows,
          shadowDebugger: refs.shadowDebugger,
          waterReflections,
        })
      : null;

  const ensureVramAudit = () => {
    if (refs.auditGpuResources) return Promise.resolve(auditVram());
    if (!pending.vram) {
      pending.vram = import('./graphics/vramAudit.js').then(({ auditGpuResources }) => {
        refs.auditGpuResources = auditGpuResources;
        return auditVram();
      });
    }
    return pending.vram;
  };

  const startRevealMode = async (lvl, onExit = null) => {
    const { createRevealInspector } = await import('./ui/revealInspector.js');
    refs.reveal = createRevealInspector({
      state,
      sim,
      boss: world.boss,
      canyonBoss: world.canyonBoss,
      boaBoss: world.boaBoss,
      initialLevel: lvl,
      onExit: () => {
        refs.reveal = null;
        onExit?.();
      },
    });
    outboxConsumer.flush(sim.outbox);
  };

  return {
    refs,
    auditVram,
    ensureSt4dDebug,
    ensureAnalysisOverlay,
    ensureShadowTools,
    ensureGiTools,
    ensureVramAudit,
    startRevealMode,
  };
}

async function preloadRequestedDebugTools(urlParams, dbg, precomputedGi, uiShell) {
  const tasks = [];
  const captureMode = urlParams.get('capture') === '1';
  if ((captureMode || urlParams.get('giInspector') === '1') && precomputedGi?.readyPromise) {
    tasks.push(precomputedGi.readyPromise);
  }
  if (captureMode || urlParams.get('shadowInspector') === '1') tasks.push(dbg.ensureShadowTools());
  if (captureMode || urlParams.get('giInspector') === '1') tasks.push(dbg.ensureGiTools());
  if (captureMode || urlParams.get('vramAudit') === '1') tasks.push(dbg.ensureVramAudit());
  if (urlParams.get('st4d') === '1') tasks.push(dbg.ensureSt4dDebug());
  if (urlParams.get('analysis') === '1') tasks.push(dbg.ensureAnalysisOverlay());
  if (tasks.length) await Promise.all(tasks);
  if (urlParams.get('st4d') === '1') {
    const on = Boolean(dbg.refs.st4d?.setEnabled(true));
    uiShell?.setSt4dOpen?.(on);
  }
  if (urlParams.get('analysis') === '1') dbg.refs.analysis?.setEnabled(true);
  if (urlParams.get('shadowInspector') === '1') dbg.refs.shadowInspector?.setOpen(true);
  if (urlParams.get('giInspector') === '1') dbg.refs.giInspectorPanel?.setOpen(true);
}

async function mountIbr2ReplayBarIfInteractive({
  started,
  captureMode,
  replay,
  replayRecorder,
  state,
  sessionFsm,
  photo,
  mountReplayBar,
  loopRef,
  splash,
}) {
  if (started && !captureMode) {
    const controller = createReplayBarAdapter({
      initialKind: 'ibr2',
      replay,
      replayRecorder,
      state,
      sessionFsm,
      photo,
    });
    await mountReplayBar(() => controller.restart(), controller);
  }
  if (!captureMode) loopRef.start();
  if (!started) splash.revealStartMenu();
}

async function launchCloudReplayBootstrap(ctx, cloudId) {
  let started = false;
  try {
    const scope = ctx.urlParams?.get?.('scope') === 'admin' ? 'admin' : 'player';
    const res = await ctx.replay.loadCloudReplay(cloudId, {
      replayCloud: ctx.replayCloud,
      replayRecorder: ctx.replayRecorder,
      scope,
      fixedVisualStep: false,
    });
    started = Boolean(res?.ok);
    if (!started) console.warn('Cloud replay unavailable or unauthorized:', res?.error || 'unknown');
  } catch (err) {
    console.error('Cloud replay bootstrap failed:', err);
  }
  await mountIbr2ReplayBarIfInteractive({ ...ctx, started });
}

async function launchLastReplayBootstrap(ctx) {
  let started = false;
  try {
    const res = await ctx.replayRecorder?.replayLastRun?.({ fixedVisualStep: false });
    started = Boolean(res?.ok);
    if (!started) console.warn('No saved local replay found yet. Play a run with `task play` first.');
  } catch (err) {
    console.error('Last replay bootstrap failed:', err);
  }
  await mountIbr2ReplayBarIfInteractive({ ...ctx, started });
}

async function launchReplayMode(ctx) {
  const {
    replay,
    replayRecorder,
    state,
    sessionFsm,
    photo,
    replayUrl,
    loopRef,
    splash,
    captureMode,
    audio,
    mountReplayBar,
    exposeDebugApi,
  } = ctx;
  splash.dismissImmediate();
  exposeDebugApi();
  await Promise.all([audio?.ensureBoss1Score?.(), audio?.ensureLevel2Scores?.()]);
  const cloudId = parseCloudReplayParam(replayUrl);
  if (cloudId) return launchCloudReplayBootstrap(ctx, cloudId);
  if (replayUrl === 'last') return launchLastReplayBootstrap(ctx);
  try {
    await replay.loadReplayFromUrl(replayUrl);
    if (!captureMode) {
      const controller = createReplayBarAdapter({
        initialKind: 'json',
        replay,
        replayRecorder,
        state,
        sessionFsm,
        photo,
      });
      await mountReplayBar(() => controller.restart(), controller);
    }
  } catch (err) {
    console.error('Replay bootstrap failed:', err);
    splash.revealStartMenu();
  }
  if (!captureMode) loopRef.start();
}

async function launchInitialMode({
  replay,
  replayRecorder,
  replayCloud,
  state,
  sessionFsm,
  photo,
  loopRef,
  splash,
  urlParams,
  gfx,
  world,
  settings,
  audio,
  mountReplayBar,
  exposeDebugApi,
  startRevealMode,
}) {
  const captureMode = urlParams.get('capture') === '1';
  const replayUrl = urlParams.get('replay');
  const revealParam = urlParams.get('reveal');
  const noAttract = urlParams.get('noattract') === '1';

  if (revealParam) {
    splash.dismissImmediate();
    exposeDebugApi();
    sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
    await startRevealMode(Number.parseInt(revealParam, 10) || 1);
    if (!captureMode) loopRef.start();
    return;
  }

  if (replayUrl) {
    await launchReplayMode({
      replay,
      replayRecorder,
      replayCloud,
      state,
      sessionFsm,
      photo,
      replayUrl,
      urlParams,
      loopRef,
      splash,
      captureMode,
      audio,
      mountReplayBar,
      exposeDebugApi,
    });
    return;
  }

  if (captureMode) {
    splash.dismissImmediate();
    exposeDebugApi();
    return;
  }

  if (!noAttract) {
    splash.setStage(92, 'Starting live campaign demo…', 'attractLoadStartMs');
    const attractData = await resolveAttractReplayData();
    if (attractData) {
      try {
        replay.loadReplay(attractData, { attractMode: true, loop: true });
        splash.mark('attractLoadedMs');
      } catch (err) {
        console.warn('Attract replay unavailable:', err);
      }
    }
  }

  loopRef.start();
  await splash.yieldToPaint();
  splash.setStage(100, 'Ready for launch', 'firstFrameReadyMs');
  splash.revealStartMenu();
  exposeDebugApi();
  scheduleSecondaryShaderPrecompile(gfx, world, splash, settings, audio);
}

function applyCloudModeUrlOverride(urlParams, settings, gfx) {
  const cloudModeParam = urlParams.get('cloudMode');
  if (cloudModeParam !== null) {
    settings.cloudMode = Math.max(0, Math.min(3, Number.parseInt(cloudModeParam, 10) || 0));
    gfx.volumetricClouds?.syncSettings?.(settings);
  }
}

function syncBootGpuProfileSettings(settings, settingsStore, gpuProfile, hadSavedSettings) {
  if (!gpuProfile) return;
  if (!hadSavedSettings || (settings.gpuProfileId && settings.gpuProfileId !== gpuProfile.id)) {
    settingsStore.applyGpuProfileDefaults(gpuProfile);
  } else if (!settings.gpuProfileId) {
    settings.gpuProfileId = gpuProfile.id;
    saveSettings(settings);
  }
}

function applyUrlPresetOverride(urlParams, settings, gfx) {
  const presetRaw = (urlParams.get('preset') || '').trim().toUpperCase();
  if (!presetRaw || !Object.hasOwn(PRESETS, presetRaw)) return;
  const presetCfg = PRESETS[presetRaw];
  const prevPreset = settings.preset;
  const prevMsaa = Number(settings.msaa) || 0;
  const prevDirect = Boolean(settings.directBackbuffer);
  Object.assign(settings, presetCfg, { preset: presetRaw, resCeiling: presetCfg.resScale });
  if (presetRaw === 'LEGACY' || presetRaw === 'MOBILE') {
    Object.assign(settings, UI_THEME_PRESETS.MINIMAL, { hudStyle: 'MINIMAL' });
  }
  const legacyToggled = (prevPreset === 'LEGACY') !== (settings.preset === 'LEGACY');
  const rebuildTarget =
    prevMsaa !== (Number(settings.msaa) || 0) ||
    prevDirect !== Boolean(settings.directBackbuffer) ||
    legacyToggled;
  gfx.applySettings(settings, { rebuildTarget });
}

function applyUrlLegacyTuningOverrides(urlParams, settings, gfx) {
  let changed = false;
  let rebuildTarget = false;
  const resRaw = Number.parseInt(urlParams.get('resScale') || '', 10);
  if (Number.isFinite(resRaw)) {
    const clamped = Math.max(40, Math.min(150, resRaw));
    settings.resScale = clamped;
    settings.resCeiling = clamped;
    changed = true;
  }
  const drsMinRaw = Number.parseInt(urlParams.get('drsMin') || '', 10);
  if (Number.isFinite(drsMinRaw)) {
    settings.drsMinScale = Math.max(25, Math.min(100, drsMinRaw));
  }
  const fpsFloorRaw = Number.parseInt(urlParams.get('fpsFloor') || '', 10);
  if (Number.isFinite(fpsFloorRaw)) {
    settings.fpsFloor = Math.max(0, Math.min(120, fpsFloorRaw));
  }
  const directRaw = urlParams.get('direct');
  if (directRaw === '1' || directRaw === '0') {
    const wantDirect = directRaw === '1';
    if (Boolean(settings.directBackbuffer) !== wantDirect) rebuildTarget = true;
    settings.directBackbuffer = wantDirect;
    if (wantDirect) {
      settings.bloomStr = 0;
      settings.fxaa = false;
    }
    changed = true;
  }
  if (changed) gfx.applySettings(settings, { rebuildTarget });
}

function applyUrlGraphicOverrides(urlParams, settings, gfx) {
  applyUrlPresetOverride(urlParams, settings, gfx);
  applyUrlLegacyTuningOverrides(urlParams, settings, gfx);
  if (urlParams.get('aoDebug') === '1') gfx.setAoDebug(true);
  if (urlParams.get('shadowDebug') === '1') gfx.setShadowDebug(true);
  const giModeParam = urlParams.get('giMode');
  if (giModeParam !== null) {
    settings.giMode = Math.max(0, Math.min(2, Number.parseInt(giModeParam, 10) || 0));
    gfx.syncPrecomputedGi(settings);
  }
  const giDebugParam = urlParams.get('giDebug');
  if (giDebugParam !== null) gfx.setGiDebug(Number.parseInt(giDebugParam, 10) || 1);
  if (urlParams.get('waterReflDebug') === '1') gfx.setWaterReflDebug(true);
  if (urlParams.get('waterPenDebug') === '1') gfx.setWaterPenDebug(true);
  applyCloudModeUrlOverride(urlParams, settings, gfx);
  const shipReflParam = urlParams.get('shipRefl');
  if (shipReflParam !== null) {
    settings.shipReflectionMode = Math.max(0, Math.min(4, Number.parseInt(shipReflParam, 10) || 0));
    gfx.syncShipReflections(settings);
  }
  const shipReflDebugParam = urlParams.get('shipReflDebug');
  if (shipReflDebugParam !== null) {
    gfx.setShipReflDebug(Math.max(0, Math.min(3, Number.parseInt(shipReflDebugParam, 10) || 1)));
  }
  const aaOverride = parseAaUrlOverride(urlParams.get('aa'));
  if (aaOverride) {
    const prevMsaa = Number(settings.msaa) || 0;
    Object.assign(settings, aaOverride);
    gfx.applySettings(settings, { rebuildTarget: prevMsaa !== aaOverride.msaa });
  }
  const aaDebugRaw = (urlParams.get('aaDebug') || '').toLowerCase();
  const aaDebugMap = { 1: 1, edges: 1, fxaa: 1, 2: 2, split: 2, ab: 2, 3: 3, spec: 3, variance: 3 };
  if (aaDebugMap[aaDebugRaw]) gfx.setAaDebugMode(aaDebugMap[aaDebugRaw]);
  else if (urlParams.get('fxaaDebug') === '1') gfx.setAaDebugMode(1);
  else if (urlParams.get('specAaDebug') === '1') gfx.setAaDebugMode(3);
}

async function boot() {
  let versionInfo = DEFAULT_VERSION_INFO;
  const versionPromise = fetchVersionInfo().then((info) => {
    versionInfo = info;
    return info;
  });
  mountVersionUi(versionPromise);

  const splash = createBootSplash();
  const urlParams = new URLSearchParams(window.location.search);
  const instantMode =
    Boolean(urlParams.get('replay')) || Boolean(urlParams.get('reveal')) || urlParams.get('capture') === '1';
  if (instantMode) splash.dismissImmediate();

  const hadSavedSettings = hasSavedSettings();
  const settings = loadSettings();
  const settingsStore = createSettingsStore(settings);
  const commandBus = createCommandBus();
  let dynamicScaleHandler = null;
  const dynamicResScaler = createDynamicResScaler({
    settingsStore,
    onDynamicScale: (nextScale) => dynamicScaleHandler?.(nextScale),
  });
  const audio = createAudioEngine(settings);
  const comms = createComms(audio);
  const haptics = createHaptics(settings);

  let settingsPanel = { isProfilerOpen: () => false };
  let touchRef = { applySettings: () => {}, isEnabled: () => false };
  let telemetryRef = null;

  if (!instantMode) {
    splash.setStage(20, 'Initializing WebGL2 & atmosphere…', 'gfxStartMs');
    await splash.yieldToPaint();
  }

  const shaderDebug = urlParams.get('shaderDebug') === '1' || urlParams.get('shadowDebug') === '1';
  const gfx = createGraphicEngine({
    settings,
    fitCanvas: fitCanvasToViewport,
    isProfilerOpen: () => settingsPanel.isProfilerOpen(),
    checkShaderErrors: shaderDebug,
  });
  splash.mark('gfxEndMs');

  const {
    renderer,
    scene,
    camera,
    orbitControls,
    skyUniforms,
    oceanUniforms,
    waterVfx,
    ringCollectVfx,
    waterPenetration,
    waterReflections,
    shipReflections,
    volumetricClouds,
    contactAo,
    staticShadows,
    precomputedGi,
    sunLight,
    hemiLight,
  } = gfx;
  const { updateBiome, postfx } = gfx;
  dynamicScaleHandler = gfx.applyDynamicResScale;
  settingsStore.subscribe('graphics', (cfg, meta) => gfx.applySettings(cfg, meta));
  settingsStore.subscribe('audio', () => audio.applySettings());
  settingsStore.subscribe('controls', () => touchRef.applySettings());
  syncBootGpuProfileSettings(settings, settingsStore, gfx.gpuProfile, hadSavedSettings);
  applyUrlGraphicOverrides(urlParams, settings, gfx);

  settingsPanel = initSettingsAndProfiler({
    settingsStore,
    commandBus,
    setAoDebug: gfx.setAoDebug,
    getAoDebug: gfx.getAoDebug,
    setWaterDebug: gfx.setWaterDebugMode,
    getWaterDebug: gfx.getWaterDebugMode,
    setShipReflDebug: gfx.setShipReflDebug,
    getShipReflDebug: gfx.getShipReflDebug,
    setAaDebug: gfx.setAaDebugMode,
    getAaDebug: gfx.getAaDebugMode,
    getGpuProfile: gfx.getGpuProfile,
    getEffectiveMsaa: postfx.getEffectiveMsaa,
    getBloomMode: postfx.getBloomMode,
    onSettingsOpen: () => telemetryRef?.noteUiOpen?.('settings'),
  });
  bindViewportEvents({
    onResize: () => {
      postfx.resizeRenderer();
      gfx.setAaDebugMode(gfx.getAaDebugMode());
    },
  });

  if (!instantMode) {
    splash.setStage(52, 'Building Arwing & defense sectors…', 'worldStartMs');
    await splash.yieldToPaint();
  }

  const world = buildWorldEntities(gfx);
  world.arenas?.setPyroPreset?.(settings.preset);
  settingsStore.subscribe('graphics', (cfg) => world.arenas?.setPyroPreset?.(cfg.preset));
  world.arwing.applyLivery(settings);
  settingsStore.subscribe('ship', (cfg) => world.arwing.applyLivery(cfg));
  stripUnusedBasicAttributes(scene);
  gfx.syncSceneShaderDefines?.(settings);
  splash.mark('worldEndMs');

  const { state, kin, keys } = createGameState();
  const outbox = createOutbox(256);
  const tickInputQueue = createTickInputQueue();
  const clearInputs = (k, s) => clearTransientInputs(k, s, tickInputQueue);

  let photoRef = null;
  let pauseMenuRef = null;
  let sectorBannerRef = null;
  const sessionFsm = createSessionFsm({
    state,
    initial: SESSION_STATE.TITLE_IDLE,
    onExit: (from, to) => {
      if (from === SESSION_STATE.PHOTO_INSPECT && to !== SESSION_STATE.PHOTO_INSPECT) {
        photoRef?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
      }
      if (from === SESSION_STATE.LIVE_PAUSED && to !== SESSION_STATE.LIVE_PAUSED) {
        pauseMenuRef?.closeModal?.({ restoreFocus: false });
      }
    },
    onEnter: (to) => {
      if (to === SESSION_STATE.PHOTO_INSPECT) {
        sectorBannerRef?.setTransitionVeil?.(0, '#ffffff');
        sectorBannerRef?.hideBanner?.();
      } else if (to === SESSION_STATE.TITLE_IDLE) {
        gfx.setDesaturate(0);
        gfx.setExposurePulse(0);
        gfx.setFogNear(95);
        sectorBannerRef?.setTransitionVeil?.(0, '#ffffff');
        sectorBannerRef?.setDamageVignette?.(0);
      }
    },
  });

  const sim = createSimulation({
    state,
    kin,
    keys,
    ...world,
    camera,
    orbitControls,
    outbox,
    settings,
  });

  let replayRef = { isAttractMode: () => false, isActive: () => false, stopReplay: () => {} };
  let replayRecorderRef = null;
  let replayBarRef = null;
  let uiShellRef = null;
  const disposeReplayBar = () => {
    replayBarRef?.dispose?.();
    replayBarRef = null;
    uiShellRef?.attachReplayBar?.(null);
  };
  const resetLiveMissionControls = () => {
    photoRef?.exitPhotoMode?.({ restoreCamera: false, flushResume: false, syncSession: false });
    pauseMenuRef?.closeModal?.({ restoreFocus: false });
    state.debugClockPaused = false;
    state.debugSpeedMul = 1;
    audio.setSilentSeek(false);
    audio.setPauseDuck(false);
    audio.setSimSpeed(1);
  };
  const rawStartMission = sim.startMission;
  sim.startMission = (opts) => {
    resetLiveMissionControls();
    disposeReplayBar();
    if (replayRef.isActive()) replayRef.stopReplay({ preserveSession: true });
    staticShadows?.resetState?.();
    sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
    const isTouch = Boolean(touchRef.isEnabled?.());
    telemetryRef?.noteRunStart?.({ retry: false, isTouch });
    const inputDevice = isTouch ? 'touch' : gamepadRef.isActive() ? 'gamepad' : 'kb_mouse';
    replayRecorderRef?.beginHumanRun?.(opts, { inputDevice });
    return rawStartMission(opts);
  };
  const rawRetrySector = sim.retrySector;
  if (typeof rawRetrySector === 'function') {
    sim.retrySector = (opts = null) => {
      if (opts?.fromReplay) return rawRetrySector();
      const wasReplaying = Boolean(
        replayBarRef ||
        replayRef.isActive() ||
        replayRecorderRef?.isReplaying?.() ||
        replayRecorderRef?.getStatus?.().mode === 'replay_done'
      );
      resetLiveMissionControls();
      if (wasReplaying) {
        disposeReplayBar();
        if (replayRef.isActive()) replayRef.stopReplay({ preserveSession: true });
        replayRecorderRef?.stop?.();
      }
      sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
      const isTouch = Boolean(touchRef.isEnabled?.());
      telemetryRef?.noteRunStart?.({ retry: !wasReplaying, isTouch });
      if (wasReplaying) {
        const inputDevice = isTouch ? 'touch' : gamepadRef.isActive() ? 'gamepad' : 'kb_mouse';
        replayRecorderRef?.beginHumanRun?.(
          { startLevel: state.checkpoint?.level || state.level || 1 },
          { inputDevice }
        );
      }
      const res = rawRetrySector();
      if (!wasReplaying) replayRecorderRef?.noteRetrySector?.();
      return res;
    };
  }

  telemetryRef = createSessionTelemetry({
    state,
    settings,
    renderer,
    postfx,
    sound: audio.sound,
    splash,
    urlParams,
    getVersionInfo: () => versionInfo,
  });

  const replayCloud = createReplayCloudClient({
    settings,
    getUploadContext: () => telemetryRef?.getUploadContext?.() ?? null,
    urlParams,
    onSyncStatusChange: (syncState) => {
      uiShellRef?.syncCloudStatus?.(syncState);
      if (syncState.status === 'synced' || syncState.status === 'queued') {
        replayCloud
          .listMyReplays({ limit: 1 })
          .then((res) => {
            if (res?.ok) uiShellRef?.syncCloudBadge?.(Math.max(res.total || 0, res.pending?.length || 0));
            else if (syncState.pending > 0) uiShellRef?.syncCloudBadge?.(syncState.pending);
          })
          .catch(() => {});
      }
    },
  });
  settingsStore.subscribe('ui', (cfg) => {
    if (cfg.replayCloud !== false) replayCloud.flushOutbox().catch(() => {});
  });

  const hasAvailableReplay = () => (replayRecorderRef ? replayRecorderRef.hasLastReplay() : hasSavedLocalReplay());
  const endScreen = createEndScreenController({ hasSavedReplay: hasAvailableReplay });
  const sectorBanner = createSectorBannerController();
  sectorBannerRef = sectorBanner;
  const photoOverlay = createPhotoOverlay();
  const uiScreens = { endScreen, sectorBanner };

  let dbg = null;
  let hudRef = null;
  let appControllerRef = null;
  const uiShell = createUiShell({
    commandBus,
    settingsPanel,
    endScreen,
    sectorBanner,
    photoOverlay,
    comms,
    isShadowInspectorOpen: () => dbg?.refs?.shadowInspector?.isOpen?.() ?? false,
    isGiInspectorOpen: () => dbg?.refs?.giInspectorPanel?.isOpen?.() ?? false,
    isAnalysisOpen: () => dbg?.refs?.analysis?.isEnabled?.() ?? false,
    isSt4dOpen: () => dbg?.refs?.st4d?.isEnabled?.() ?? false,
    isRevealOpen: () => Boolean(dbg?.refs?.reveal),
    exitReveal: () => {
      dbg?.refs?.reveal?.destroy?.();
      if (dbg?.refs) dbg.refs.reveal = null;
      appControllerRef?.returnToMissionSelect?.();
    },
  });
  uiShellRef = uiShell;

  const outboxConsumer = createOutboxConsumer({
    audioEngine: audio,
    comms,
    haptics,
    state,
    uiScreens,
    getRunMetrics: () => hudRef?.getRunMetrics?.() ?? null,
    isAttractMode: () => Boolean(state.attractMode),
    onExposurePulse: gfx.setExposurePulse,
    onDesaturate: gfx.setDesaturate,
    onFogNear: gfx.setFogNear,
    onWaterSplash: (x, y, z, widthScale, heightScale, objHx, objHz, tag) => {
      const scrollZ = state.worldScrollZ || 0;
      waterVfx?.spawnSplash?.(x, y, z, widthScale, heightScale, state.biomeMix || 0, scrollZ);
      waterPenetration?.registerSplashRipple?.(x, z - scrollZ, widthScale);
      dbg?.refs.st4d?.recordWaterEntry?.(x, y, z, widthScale, heightScale, objHx, objHz, tag);
    },
    onRingCollect: (x, y, z, isUpgrade, repairedCount) =>
      gfx.triggerRingCollect?.(x, y, z, isUpgrade, repairedCount),
    onScorePop: (delta, x, y, z) => hudRef?.enqueueScorePop?.(delta, x, y, z),
    onMissionEnd: (info) => {
      if (replayRecorderRef?.isRecording?.()) {
        const snapshot = replayRecorderRef.snapshotRecordingCopy();
        replayRecorderRef
          .saveLastReplay()
          .then((res) => {
            if (res?.ok) uiShell.syncReplayButtons?.(true);
          })
          .catch(() => {});
        replayCloud.scheduleRunUpload({ recording: snapshot }).catch(() => {});
      }
      const isReplayMode = Boolean(
        sessionFsm.isReplaySession() ||
        replayRef.isActive() ||
        replayRecorderRef?.isReplaying?.() ||
        replayRecorderRef?.getStatus?.().mode === 'replay_done'
      );
      if (!isReplayMode) uiShell.startScreen?.recordMissionEnd?.(info);
      uiShell.syncReplayButtons?.();
    },
    onMissionStart: () => {
      waterVfx?.reset?.();
      waterPenetration?.reset?.();
      ringCollectVfx?.clear?.();
      comms?.dismissComms?.();
      const tu = world.arwing?.triPlumeUniforms;
      if (tu) {
        tu.uBoostMix.value = 0;
        tu.uBrakeMix.value = 0;
        tu.uHoverMix.value = 0;
      }
    },
  });

  let loopRef = { flushResumeClock: () => {} };
  const mountReplayBar = async (onRestart, controller = null) => {
    disposeReplayBar();
    const { createReplayBar } = await import('./ui/replayBar.js');
    replayBarRef = createReplayBar({
      state,
      audio,
      settingsStore,
      getLoopRef: () => loopRef,
      onRestart,
      onExit: () => commandBus.dispatch(CMD.REPLAY_EXIT),
      controller,
      doc: window.document,
    });
    uiShell.attachReplayBar?.(replayBarRef);
    return replayBarRef;
  };
  dbg = createLazyDebugTools({
    gfx,
    world,
    state,
    kin,
    keys,
    sim,
    settings,
    settingsStore,
    audio,
    outboxConsumer,
    getLoopRef: () => loopRef,
    getReplayRef: () => replayRef,
  });

  const profilerProvider = createProfilerProvider({
    renderer,
    postfx,
    arenas: world.arenas,
    state,
    sound: audio,
    staticShadows,
    waterReflections,
    shipReflections,
    waterPenetration,
    auditVram: () => dbg.auditVram(),
  });

  let gamepadRef = { isActive: () => false, getFamily: () => 'xbox', resetInputNotified: () => {} };
  const hud = createHudController({
    state,
    arwing: world.arwing,
    boss: world.boss,
    canyonBoss: world.canyonBoss,
    boaBoss: world.boaBoss,
    arenas: world.arenas,
    camera,
    settings,
    profilerProvider,
    onFpsSample: (fps, canScale, low1) => dynamicResScaler.step(fps, canScale, low1),
    isProfilerOpen: () => uiShell.isProfilerOpen(),
    isGamepadActive: () => gamepadRef.isActive(),
    getGamepadFamily: () => gamepadRef.getFamily(),
    onCriticalChange: (active) => comms.setCriticalMode(active),
    onCriticalAlert: (kind) => {
      if (kind === 'shield') {
        comms.pushComms(
          'FOX // LEADER',
          'Your G-Diffuser is critical — break off and recharge!',
          '#ff4d5e',
          380,
          5.0
        );
      } else {
        comms.pushComms(
          'SLIPPY // TECH',
          'Airframe critical — fall back and hold air-brake!',
          '#ff4d5e',
          410,
          5.0
        );
      }
    },
  });

  hudRef = hud;

  const photo = createPhotoController({
    state,
    kin,
    fsm: sim.fsm,
    sessionFsm,
    arwing: world.arwing,
    boss: world.boss,
    canyonBoss: world.canyonBoss,
    boaBoss: world.boaBoss,
    enemies: world.arenas.allEnemySlots,
    sceneryList: world.sceneryList,
    canyonSceneryList: world.canyonSceneryList,
    jungleSceneryList: world.jungleSceneryList,
    camera,
    orbitControls,
    onResumeFlush: () => {
      audio.resyncBgm(state.simTime);
      loopRef.flushResumeClock();
    },
    onBeforePhotoEnter: () => {
      clearInputs(keys, state);
      sectorBanner.setTransitionVeil(0, '#ffffff');
      sectorBanner.hideBanner();
      audio.silenceEngine();
      audio.flushBgmVoices();
      dbg.refs.shadowDebugger?.setPhotoSuspend?.(true);
    },
    onPhotoEnter: () => {
      photoOverlay.syncHint({ isGamepad: gamepadRef.isActive(), gamepadFamily: gamepadRef.getFamily() });
      photoOverlay.setActive(true);
    },
    onPhotoExit: () => photoOverlay.setActive(false),
    onSubjectChange: (label) => photoOverlay.setSubject(label),
    onChromeToggle: (hidden) => photoOverlay.setChromeHidden(hidden),
    onAfterPhotoExit: () => dbg.refs.shadowDebugger?.setPhotoSuspend?.(false),
  });
  photoRef = photo;

  const touch = createTouchControls({
    state,
    kin,
    keys,
    sound: audio,
    sim,
    photo,
    ui: uiShell,
    commandBus,
    tickInputQueue,
    settings,
    haptics,
    onTouchWake: () => gamepadRef.resetInputNotified(),
  });
  touchRef = touch;
  const gamepad = createGamepadController({
    state,
    kin,
    sound: audio,
    sim,
    photo,
    ui: uiShell,
    commandBus,
    tickInputQueue,
    haptics,
    onActivityChange: ({ active: padAct, family, hasInput }) => {
      if (hasInput) touch.setGamepadOverride(true);
      uiShell.syncGamepadProfile(family);
      photoOverlay.syncHint({ isGamepad: padAct, gamepadFamily: family });
    },
  });
  gamepadRef = gamepad;
  const startScreen = createStartScreenController({
    state,
    sound: audio,
    ui: uiShell,
    commandBus,
    isTouchEnabled: touch.isEnabled,
    isGamepadActive: gamepad.isActive,
    getGamepadFamily: gamepad.getFamily,
    hasSavedReplay: hasAvailableReplay,
  });
  uiShell.attachStartScreen(startScreen);
  const mobileShell = createMobileShell({ isTouchEnabled: touch.isEnabled });
  mobileShell.suppressGestures();
  mobileShell.bindTriggers([
    'btn-play',
    'btn-start-level1',
    'btn-start-level2',
    'btn-start-level3',
    'btn-start-boss',
    'btn-start-boss2',
    'btn-start-boss3',
    'btn-watch-last-replay',
    'btn-retry-sector',
    'btn-replay',
    'btn-next-sector',
    'btn-end-watch-replay',
  ]);
  mobileShell.bindFullscreenButton('btn-fullscreen');

  let appController = null;
  const replayMenuActions = createReplaySessionActions({
    state,
    sessionFsm,
    audio,
    uiShell,
    photo,
    getReplay: () => replayRef,
    getReplayRecorder: () => replayRecorderRef,
    getReplayCloud: () => replayCloud,
    getAppController: () => appController,
    getLoopRef: () => loopRef,
    mountReplayBar,
    disposeReplayBar,
  });
  const replaysModal = createReplayHistoryModal({
    sound: audio,
    listReplays: (opts) => replayCloud.listMyReplays(opts),
    getLocalReplay: () => replayRecorderRef?.readLastReplaySummary?.() ?? null,
    flushOutbox: (opts) => replayCloud.flushOutbox(opts),
    isCloudEnabled: () => settings.replayCloud !== false,
    onPlayReplay: (row) => {
      if (row.local) {
        replaysModal.close({ restoreFocus: false });
        commandBus.dispatch(CMD.REPLAY_WATCH_LAST);
        return;
      }
      const pendingBytes = row.pending ? replayCloud.readPendingOutboxBytes(row.run_id) : null;
      commandBus.dispatch(CMD.REPLAY_PLAY_CLOUD, { id: row.id, pendingBytes });
    },
    onDownloadReplay: (row) => {
      if (row.local) {
        commandBus.dispatch(CMD.REPLAY_SAVE_IBR2);
        return;
      }
      const pendingBytes = row.pending ? replayCloud.readPendingOutboxBytes(row.run_id) : null;
      replayMenuActions
        .downloadCloudReplay(row.id, { pendingBytes, filename: formatCloudReplayFilename(row) })
        .catch(() => {});
    },
    onAutoSyncLocal: async () => {
      const payload = await replayRecorderRef?.readLastReplayForUpload?.();
      if (!payload) return { ok: false };
      return replayCloud.uploadNow({ ...payload, bypassAutoCheck: true });
    },
    onDeleteReplay: async (row) => {
      const localSummary = await replayRecorderRef?.readLastReplaySummary?.().catch(() => null);
      const matchesLocal =
        Boolean(row.local) ||
        Boolean(
          localSummary &&
          ((row.run_id && localSummary.run_id === row.run_id) ||
            (localSummary.seed > 0 &&
              localSummary.seed === row.seed &&
              localSummary.total_ticks === row.total_ticks &&
              localSummary.score === row.score &&
              localSummary.sector_id === row.sector_id))
        );
      if (matchesLocal) {
        replayRecorderRef?.clearLastReplay?.();
        uiShell.syncReplayButtons?.();
      }
      if (row.pending) {
        replayCloud.removePendingOutbox(row.run_id);
        return { ok: true, localOnly: true };
      }
      if (row.local) return { ok: true, localOnly: true };
      return replayCloud.deleteReplay(row.id);
    },
    onOpenImport: () => {
      replaysModal.close({ restoreFocus: false });
      uiShell.openImportPicker?.();
    },
    onCountChange: (count) => uiShell.syncCloudBadge?.(count),
  });
  uiShell.attachReplaysModal(replaysModal);
  appController = createAppController({
    commandBus,
    state,
    keys,
    sim,
    world,
    audio,
    photo,
    uiShell,
    sessionFsm,
    gfx,
    dbg,
    replayActions: replayMenuActions,
    clearTransientInputs: clearInputs,
  });
  appControllerRef = appController;

  const shipPreview = createShipPreview({
    ...settingsPanel.getShipPreviewElements(),
    getSettings: () => settingsStore.get(),
  });
  settingsPanel.bindShipPreviewControls((cam) => shipPreview.setPresetView(cam));
  settingsStore.subscribe('ship', (cfg) => shipPreview.syncLivery(cfg));

  const pauseMenu = createPauseMenuController({
    state,
    sessionFsm,
    sound: audio,
    onPauseEnter: () => {
      if (replayRecorderRef?.isRecording?.()) replayRecorderRef.saveLastReplay().catch(() => {});
      clearInputs(keys, state);
    },
    onPauseExit: () => {
      clearInputs(keys, state);
      loopRef.flushResumeClock();
    },
    onRestartSector: () => {
      clearInputs(keys, state);
      sim.retrySector ? sim.retrySector() : sim.startMission({ startLevel: state.level || 1 });
      loopRef.flushResumeClock();
    },
    onAbortMission: () => {
      if (replayRecorderRef?.isRecording?.()) {
        const snapshot = replayRecorderRef.snapshotRecordingCopy?.();
        replayRecorderRef.saveLastReplay({ syncOnly: true });
        if (snapshot?.totalTicks > 0) {
          replayCloud.scheduleRunUpload({ recording: snapshot }).catch(() => {});
        }
      }
      if (replayBarRef || replayRef.isActive() || replayRecorderRef?.isReplaying?.()) {
        replayMenuActions.exitReplay();
        return;
      }
      appController.returnToMissionSelect();
    },
    onToggleFullscreen: () => mobileShell.toggleFullscreen(),
    onOpenSettings: () => telemetryRef?.noteUiOpen?.('settings'),
    onTabChange: (isOpen, tab) => shipPreview.setActive(isOpen && tab === 'ship'),
  });
  pauseMenuRef = pauseMenu;
  uiShell.attachPauseMenu(pauseMenu);

  loopRef = createGameLoop({
    state,
    kin,
    ...world,
    camera,
    orbitControls,
    skyUniforms,
    oceanUniforms,
    waterVfx,
    ringCollectVfx,
    waterPenetration,
    waterReflections,
    shipReflections,
    volumetricClouds,
    contactAo,
    staticShadows,
    precomputedGi,
    sunLight,
    hemiLight,
    updateBiome,
    renderer,
    postfx,
    sim,
    hud,
    settings,
    pollInputs: (dt) => {
      gamepad.poll(dt);
      photo.stepKeyboardOrbit(keys, dt);
    },
    onPhysicsTick: () => {
      dbg.refs.analysis?.recordTick();
      dbg.refs.debugClock?.recordFrame();
    },
    onAfterPhysics: (dt) => {
      outboxConsumer.flush(sim.outbox);
      if (!state.attractMode) comms.updateComms(dt);
      dbg.refs.reveal?.tick(dt);
    },
    onAfterInterpolate: (renderScrollZ) => {
      dbg.refs.st4d?.update(renderScrollZ);
      dbg.refs.shadowDebugger?.update();
      dbg.refs.shadowInspector?.renderTelemetry();
      dbg.refs.giInspector?.update();
      dbg.refs.giInspectorPanel?.renderTelemetry();
      dbg.refs.analysis?.render();
      dbg.refs.reveal?.render();
      replayBarRef?.render();
    },
    onPostRender: (rend) => {
      dbg.refs.shadowDebugger?.renderOverlay(rend);
      shipReflections?.renderDebugOverlay?.(rend);
    },
    onFrameTelemetry: (rawDtMs, stats) => {
      telemetryRef?.recordFrame(rawDtMs, stats);
    },
    isPaused: () => pauseMenu.isPaused(),
  });

  bindInputHandlers({
    state,
    kin,
    keys,
    renderer,
    sound: audio,
    sim,
    photo,
    ui: uiShell,
    commandBus,
    tickInputQueue,
    haptics,
  });

  const onCutSeeked = () => {
    endScreen.hide();
    sectorBanner.setTransitionVeil(0, '#ffffff');
    sectorBanner.hideBanner();
    sectorBanner.setDamageVignette(0);
    gfx.setExposurePulse(0);
    gfx.setDesaturate(0);
    world.arenas?.resetPyroContinuous?.();
    loopRef.renderCurrentFrame?.();
  };

  const onBeforeSeek = () => {
    photo.exitPhotoMode({ restoreCamera: false, flushResume: false, syncSession: false });
  };
  const onReplayEnded = () => {
    replayBarRef?.syncControls?.();
  };

  const replay = createReplayController({
    state,
    keys,
    sim,
    startMissionImpl: rawStartMission,
    scene,
    sessionFsm,
    onBeforeSeek,
    onReplayEnded,
    flushOutbox: () => outboxConsumer.flush(sim.outbox),
    flushSilentBgm: () => outboxConsumer.flushSilentBgm(sim.outbox),
    clearOutbox: () => sim.outbox?.clear?.(),
    preloadAudioScores: () => Promise.all([audio.ensureBoss1Score(), audio.ensureLevel2Scores()]),
    setSilentSeek: (active) => audio.setSilentSeek(active),
    onAudioResync: (t) => audio.resyncBgm(t),
    getBgmLogicalSnapshot: () => audio.getBgmLogicalSnapshot(),
    restoreBgmLogicalSnapshot: (snap, t) => audio.restoreBgmLogicalSnapshot(snap, t),
    onCutSeeked,
    getLoopRef: () => loopRef,
    setBeforePhysicsStep: (fn) => loopRef.setBeforePhysicsStep?.(fn),
    onReplayChange: ({ active: repActive, replayUrl: repUrl }) => {
      if (repActive) replayRecorderRef?.stop?.();
      dbg.refs.analysis?.reset();
      if (dbg.refs.analysis?.isEnabled() && repActive && repUrl) {
        dbg.refs.analysis.loadTraceForReplayUrl(repUrl);
      }
    },
  });
  replayRef = replay;
  const replayRecorder = createReplayRecorder({
    state,
    keys,
    sim,
    rawStartMission,
    tickInputQueue,
    getLoopRef: () => loopRef,
    isExternalReplayActive: () => replayRef.isActive(),
    resolveDefaultDebrisMode: () => {
      const p = settings?.preset;
      return isCoarsePointer() || p === 'MOBILE' || p === 'PERF' || p === 'PERFORMANCE' ? 'mobile' : 'desktop';
    },
    getVersionInfo: () => versionInfo,
    getGpuProfile: () => gfx.getGpuProfile?.()?.id || '',
    scene,
    sessionFsm,
    onBeforeSeek,
    onReplayEnded,
    flushOutbox: () => outboxConsumer.flush(sim.outbox),
    flushSilentBgm: () => outboxConsumer.flushSilentBgm(sim.outbox),
    clearOutbox: () => sim.outbox?.clear?.(),
    preloadAudioScores: () => Promise.all([audio.ensureBoss1Score(), audio.ensureLevel2Scores()]),
    setSilentSeek: (active) => audio.setSilentSeek(active),
    onAudioResync: (t) => audio.resyncBgm(t),
    getBgmLogicalSnapshot: () => audio.getBgmLogicalSnapshot(),
    restoreBgmLogicalSnapshot: (snap, t) => audio.restoreBgmLogicalSnapshot(snap, t),
    onCutSeeked,
  });
  replayRecorderRef = replayRecorder;
  replayRecorder.attachLoop();
  window.addEventListener('pagehide', () => {
    if (replayRecorder.isRecording()) replayRecorder.saveLastReplay({ syncOnly: true });
  });
  window.document?.addEventListener?.('visibilitychange', () => {
    if (window.document.visibilityState === 'hidden' && replayRecorder.isRecording()) {
      replayRecorder.saveLastReplay({ syncOnly: true });
    }
  });
  await preloadRequestedDebugTools(urlParams, dbg, precomputedGi, uiShell);

  if (instantMode) {
    gfx.precompileSceneShaders({
      bosses: [world.boss, world.canyonBoss, world.boaBoss],
      sceneryLists: [world.sceneryList, world.canyonSceneryList, world.jungleSceneryList],
      arenas: world.arenas,
      arwing: world.arwing,
    });
  }

  const exposeDebugApi = () => {
    window.__IRON_BASTION__ = createDebugApi({
      state,
      kin,
      ...world,
      camera,
      orbitControls,
      settings,
      settingsStore,
      postfx,
      renderer,
      oceanUniforms,
      waterVfx,
      waterPenetration,
      waterReflections,
      shipReflections,
      volumetricClouds,
      contactAo,
      staticShadows,
      precomputedGi,
      setAoDebug: gfx.setAoDebug,
      setAaDebug: gfx.setAaDebugMode,
      getAaDebug: gfx.getAaDebugMode,
      getAoStats: gfx.getAoStats,
      setGiDebug: gfx.setGiDebug,
      getGiStats: gfx.getGiStats,
      setShadowDebug: gfx.setShadowDebug,
      getStaticShadowStats: gfx.getStaticShadowStats,
      setWaterReflDebug: gfx.setWaterReflDebug,
      getWaterReflectionStats: gfx.getWaterReflectionStats,
      setShipReflDebug: gfx.setShipReflDebug,
      getShipReflDebug: gfx.getShipReflDebug,
      getShipReflectionStats: gfx.getShipReflectionStats,
      setWaterPenDebug: gfx.setWaterPenDebug,
      getDebugClock: () => dbg.refs.debugClock,
      getShadowDebugger: () => dbg.refs.shadowDebugger,
      getShadowInspector: () => dbg.refs.shadowInspector,
      getGiInspector: () => dbg.refs.giInspector,
      getGiInspectorPanel: () => dbg.refs.giInspectorPanel,
      getSt4dDebug: () => dbg.refs.st4d,
      auditVram: () => dbg.auditVram(),
      ensureVramAudit: () => dbg.ensureVramAudit(),
      ensureShadowTools: () => dbg.ensureShadowTools(),
      ensureGiTools: () => dbg.ensureGiTools(),
      sound: audio.sound,
      touch,
      gamepad,
      haptics,
      sim,
      photo,
      appController,
      getLoopRef: () => loopRef,
      replay,
      replayRecorder,
      replayCloud,
      sessionFsm,
      getVersionInfo: () => versionInfo,
      flushOutbox: () => outboxConsumer.flush(sim.outbox),
    });
    splash.mark('apiReadyMs');
  };

  await launchInitialMode({
    replay,
    replayRecorder,
    replayCloud,
    state,
    sessionFsm,
    photo,
    loopRef,
    splash,
    urlParams,
    gfx,
    world,
    settings,
    audio,
    mountReplayBar,
    exposeDebugApi,
    startRevealMode: (lvl) => dbg.startRevealMode(lvl, () => appController?.returnToMissionSelect?.()),
  });
  telemetryRef?.noteBootReady?.();
  replayCloud.noteBootReady();
}

boot().catch((err) => console.error('Iron Bastion boot failed:', err));
