import * as THREE from 'three';

import { loadSettings } from './core/settings.js';
import { createOutbox } from './core/outbox.js';
import { DEFAULT_VERSION_INFO, fetchVersionInfo } from './core/buildVersion.js';
import { GAME_STATE, forceGameState } from './core/gameFsm.js';
import { createBootSplash } from './app/bootSplash.js';
import { createGameLoop } from './app/loop.js';
import { createOutboxConsumer } from './app/outboxConsumer.js';
import { createReplayController } from './app/replayController.js';
import { createDebugApi } from './app/debugApi.js';
import { createSessionTelemetry } from './app/sessionTelemetry.js';
import { createAudioEngine } from './audio/AudioEngine.js';
import { createGraphicEngine } from './graphics/GraphicEngine.js';
import { stripUnusedBasicAttributes } from './graphics/gpuResourceManager.js';
import { createArwingRig } from './entities/ArwingRig.js';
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
import { initSettingsAndProfiler } from './ui/settingsPanel.js';
import { createPauseMenuController } from './ui/pauseMenu.js';
import { createHudController } from './ui/hud.js';
import { createMobileShell } from './ui/mobileShell.js';
import { createStartScreenController } from './ui/startScreen.js';
import { mountVersionUi } from './ui/versionBadge.js';
import { fitCanvasToViewport, bindViewportEvents } from './ui/viewport.js';
import { createHaptics } from './input/haptics.js';
import { createTouchControls } from './input/touchControls.js';
import { createGamepadController } from './input/gamepad.js';

const ATTRACT_REPLAY_URL = 'replays/campaign.replay.json';

function tagSceneryOwner(gpuManager, list, owner, scope) {
  if (!gpuManager || !list) return;
  if (list.bossBackdrop) gpuManager.tagResource(list.bossBackdrop, { owner, scope });
  for (let i = 0; i < list.length; i++) {
    if (list[i]?.mesh) gpuManager.tagResource(list[i].mesh, { owner, scope });
  }
  list.instancedMeshes?.forEach((m) => gpuManager.tagResource(m, { owner, scope }));
}

function buildWorldEntities(gfx) {
  const { scene, textures, materials, oceanMat, staticShadows, precomputedGi, waterReflections, gpuManager } = gfx;
  const arwing = createArwingRig(textures);
  arwing.shipRoot.scale.setScalar(0.68);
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
    if (window.__CAMPAIGN_REPLAY_PROMISE__) {
      return await window.__CAMPAIGN_REPLAY_PROMISE__;
    }
    const res = await fetch(ATTRACT_REPLAY_URL);
    return res.ok ? await res.json() : null;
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
  getUiPanelRef,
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
            applySettings: (rebuild) => getUiPanelRef?.()?.applySettingsToEngine?.(rebuild),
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

  const startRevealMode = async (lvl) => {
    const { createRevealInspector } = await import('./ui/revealInspector.js');
    refs.reveal = createRevealInspector({
      state,
      sim,
      boss: world.boss,
      canyonBoss: world.canyonBoss,
      boaBoss: world.boaBoss,
      initialLevel: lvl,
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

async function preloadRequestedDebugTools(urlParams, dbg, precomputedGi) {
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
    document.body.classList.toggle('st4d-open', on);
  }
  if (urlParams.get('analysis') === '1') dbg.refs.analysis?.setEnabled(true);
  if (urlParams.get('shadowInspector') === '1') dbg.refs.shadowInspector?.setOpen(true);
  if (urlParams.get('giInspector') === '1') dbg.refs.giInspectorPanel?.setOpen(true);
}

async function launchInitialMode({
  replay,
  loopRef,
  splash,
  urlParams,
  gfx,
  world,
  settings,
  audio,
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
    await startRevealMode(Number.parseInt(revealParam, 10) || 1);
    if (!captureMode) loopRef.start();
    return;
  }

  if (replayUrl) {
    splash.dismissImmediate();
    exposeDebugApi();
    try {
      await replay.loadReplayFromUrl(replayUrl);
    } catch (err) {
      console.error('Replay bootstrap failed:', err);
    }
    if (!captureMode) loopRef.start();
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
  document
    .getElementById('start-screen')
    ?.addEventListener('pointerdown', () => audio?.init?.(), { once: true, passive: true });
  exposeDebugApi();
  scheduleSecondaryShaderPrecompile(gfx, world, splash, settings, audio);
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

  const settings = loadSettings();
  const audio = createAudioEngine(settings);
  const comms = createComms(audio);
  const haptics = createHaptics(settings);

  let uiPanelRef = { isProfilerOpen: () => false };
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
    isProfilerOpen: () => uiPanelRef.isProfilerOpen(),
    checkShaderErrors: shaderDebug,
  });
  splash.mark('gfxEndMs');

  const {
    renderer,
    scene,
    camera,
    orbitControls,
    reliefSharedScale,
    skyUniforms,
    oceanUniforms,
    waterVfx,
    waterPenetration,
    waterReflections,
    contactAo,
    staticShadows,
    precomputedGi,
    sunLight,
    hemiLight,
  } = gfx;
  const { updateBiome, postfx } = gfx;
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

  const setWaterDebugMode = (mode) => {
    gfx.setWaterReflDebug(mode === 1);
    gfx.setWaterPenDebug(mode === 2);
  };
  const getWaterDebugMode = () => {
    if (gfx.getWaterReflectionStats().debug) return 1;
    if (gfx.getWaterPenetrationStats().debug) return 2;
    return 0;
  };

  uiPanelRef = initSettingsAndProfiler({
    settings,
    renderer,
    scene,
    reliefSharedScale,
    skyUniforms,
    oceanUniforms,
    syncAo: gfx.syncAoUniforms,
    setAoDebug: gfx.setAoDebug,
    getAoDebug: () => gfx.getAoStats().uniforms.debug > 0.5,
    syncPrecomputedGi: gfx.syncPrecomputedGi,
    syncStaticShadows: gfx.syncStaticShadows,
    syncWaterReflections: gfx.syncWaterReflections,
    setWaterDebug: setWaterDebugMode,
    getWaterDebug: getWaterDebugMode,
    sound: audio,
    postfx,
    sunLight,
    onSettingsApplied: () => touchRef.applySettings(),
    onSettingsOpen: () => telemetryRef?.noteUiOpen?.('settings'),
  });
  bindViewportEvents({ onResize: postfx.resizeRenderer });

  if (!instantMode) {
    splash.setStage(52, 'Building Arwing & defense sectors…', 'worldStartMs');
    await splash.yieldToPaint();
  }

  const world = buildWorldEntities(gfx);
  stripUnusedBasicAttributes(scene);
  splash.mark('worldEndMs');

  const { state, kin, keys } = createGameState();
  const outbox = createOutbox(256);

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

  let replayRef = { isAttractMode: () => false, stopReplay: () => {} };
  const rawStartMission = sim.startMission;
  sim.startMission = (opts) => {
    if (replayRef.isAttractMode()) replayRef.stopReplay();
    staticShadows?.resetState?.();
    telemetryRef?.noteRunStart?.({ retry: false, isTouch: Boolean(touchRef.isEnabled?.()) });
    return rawStartMission(opts);
  };
  const rawRetrySector = sim.retrySector;
  if (typeof rawRetrySector === 'function') {
    sim.retrySector = () => {
      telemetryRef?.noteRunStart?.({ retry: true, isTouch: Boolean(touchRef.isEnabled?.()) });
      return rawRetrySector();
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

  let dbg = null;
  let startScreenRef = null;
  let hudRef = null;
  const outboxConsumer = createOutboxConsumer({
    audioEngine: audio,
    comms,
    haptics,
    state,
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
    onScorePop: (delta, x, y, z) => hudRef?.enqueueScorePop?.(delta, x, y, z),
    onMissionEnd: (info) => startScreenRef?.recordMissionEnd?.(info),
  });

  let loopRef = { flushResumeClock: () => {} };
  dbg = createLazyDebugTools({
    gfx,
    world,
    state,
    kin,
    keys,
    sim,
    settings,
    getUiPanelRef: () => uiPanelRef,
    outboxConsumer,
    getLoopRef: () => loopRef,
    getReplayRef: () => replayRef,
  });

  const rawToggleProfiler = uiPanelRef.toggleProfiler;
  uiPanelRef.toggleProfiler = (force) => {
    dbg.ensureVramAudit();
    return rawToggleProfiler?.(force);
  };

  let gamepadRef = { isActive: () => false };
  const hud = createHudController({
    state,
    boss: world.boss,
    canyonBoss: world.canyonBoss,
    boaBoss: world.boaBoss,
    arenas: world.arenas,
    camera,
    renderer,
    postfx,
    settings,
    sound: audio,
    staticShadows,
    waterReflections,
    waterPenetration,
    auditVram: () => dbg.auditVram(),
    applySettingsToEngine: uiPanelRef.applySettingsToEngine,
    isProfilerOpen: uiPanelRef.isProfilerOpen,
    isGamepadActive: () => gamepadRef.isActive(),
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
    sound: audio,
    onResumeFlush: () => loopRef.flushResumeClock(),
    onBeforePhotoEnter: () => dbg.refs.shadowDebugger?.setPhotoSuspend?.(true),
    onAfterPhotoExit: () => dbg.refs.shadowDebugger?.setPhotoSuspend?.(false),
  });

  const touch = createTouchControls({
    state,
    kin,
    keys,
    sound: audio,
    sim,
    photo,
    ui: uiPanelRef,
    settings,
    haptics,
  });
  touchRef = touch;
  const gamepad = createGamepadController({ state, kin, keys, sound: audio, sim, photo, ui: uiPanelRef, haptics });
  gamepadRef = gamepad;
  uiPanelRef.dismissComms = () => comms.dismissComms();
  startScreenRef = createStartScreenController({
    state,
    sound: audio,
    ui: uiPanelRef,
    isTouchEnabled: touch.isEnabled,
    isGamepadActive: gamepad.isActive,
  });
  uiPanelRef.syncStartScreen = () => startScreenRef.syncAll();
  uiPanelRef.handleStartNavKey = (e) => startScreenRef.handleStartNavKey(e);
  uiPanelRef.getSelectedMissionOpts = () => startScreenRef.getSelectedLaunchOpts();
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
    'btn-retry-sector',
    'btn-replay',
    'btn-next-sector',
  ]);
  mobileShell.bindFullscreenButton('btn-fullscreen');

  function returnToMissionSelect() {
    state.userPaused = false;
    clearTransientInputs(keys, state);
    audio?.silenceEngine?.();
    comms?.dismissComms?.();
    world.arenas?.releaseAll?.();
    if (world.boss?.root) world.boss.root.visible = false;
    if (world.canyonBoss?.root) world.canyonBoss.root.visible = false;
    if (world.boaBoss?.root) world.boaBoss.root.visible = false;
    forceGameState(state, GAME_STATE.TITLE);
    document.getElementById('hud')?.classList.remove('visible', 'in-transition');
    document.getElementById('sector-banner')?.classList.remove('active');
    document.getElementById('crit-vignette')?.classList.remove('active');
    document.getElementById('damage-arc')?.classList.remove('active');
    document.getElementById('crit-banner')?.classList.add('is-hidden');
    const endEl = document.getElementById('end-screen');
    endEl?.classList.remove('active', 'victory', 'defeat');
    endEl?.setAttribute?.('aria-hidden', 'true');
    const startEl = document.getElementById('start-screen');
    startEl?.classList.add('active');
    startScreenRef?.syncAll?.();
    document.getElementById('btn-play')?.focus?.();
  }

  const pauseMenu = createPauseMenuController({
    state,
    sound: audio,
    onPauseEnter: () => clearTransientInputs(keys, state),
    onPauseExit: () => {
      clearTransientInputs(keys, state);
      loopRef.flushResumeClock();
    },
    onRestartSector: () => {
      clearTransientInputs(keys, state);
      sim.retrySector ? sim.retrySector() : sim.startMission({ startLevel: state.level || 1 });
      loopRef.flushResumeClock();
    },
    onAbortMission: returnToMissionSelect,
    onToggleFullscreen: () => mobileShell.toggleFullscreen(),
    onOpenSettings: () => telemetryRef?.noteUiOpen?.('settings'),
  });
  uiPanelRef.attachPauseMenu?.(pauseMenu);
  uiPanelRef.togglePause = (force) => pauseMenu.togglePause(force);
  uiPanelRef.isPauseOpen = () => pauseMenu.isOpen();
  uiPanelRef.isGamePaused = () => pauseMenu.isPaused();
  uiPanelRef.cyclePauseTab = (dir) => pauseMenu.cycleTab(dir);
  uiPanelRef.handleDialogKeydown = (e) => pauseMenu.handleDialogKeydown(e);
  uiPanelRef.returnToMissionSelect = returnToMissionSelect;
  uiPanelRef.pauseMenu = pauseMenu;

  uiPanelRef.toggleSt4dDebug = () => {
    if (dbg.refs.st4d) {
      const on = dbg.refs.st4d.toggle();
      document.body.classList.toggle('st4d-open', Boolean(on));
      return on;
    }
    dbg.ensureSt4dDebug().then((o) => {
      const on = o.setEnabled(true);
      document.body.classList.toggle('st4d-open', Boolean(on));
    });
    return true;
  };
  uiPanelRef.toggleAnalysis = () => {
    if (dbg.refs.analysis) return dbg.refs.analysis.toggle();
    dbg.ensureAnalysisOverlay().then((o) => o.setEnabled(true));
    return true;
  };
  uiPanelRef.getAnalysisSnapshot = () => dbg.refs.analysis?.getSnapshot?.() ?? null;
  uiPanelRef.toggleShadowInspector = (force) => {
    if (dbg.refs.shadowInspector) {
      return typeof force === 'boolean'
        ? dbg.refs.shadowInspector.setOpen(force)
        : dbg.refs.shadowInspector.toggle();
    }
    if (force === false) return false;
    dbg.ensureShadowTools().then(({ shadowInspector }) => shadowInspector.setOpen(true));
    return true;
  };
  uiPanelRef.isShadowInspectorOpen = () => dbg.refs.shadowInspector?.isOpen?.() ?? false;
  uiPanelRef.toggleGiInspector = (force) => {
    if (dbg.refs.giInspectorPanel) {
      return typeof force === 'boolean'
        ? dbg.refs.giInspectorPanel.setOpen(force)
        : dbg.refs.giInspectorPanel.toggle();
    }
    if (force === false) return false;
    dbg.ensureGiTools().then(({ giInspectorPanel }) => giInspectorPanel.setOpen(true));
    return true;
  };
  uiPanelRef.isGiInspectorOpen = () => dbg.refs.giInspectorPanel?.isOpen?.() ?? false;

  loopRef = createGameLoop({
    state,
    kin,
    ...world,
    camera,
    orbitControls,
    skyUniforms,
    oceanUniforms,
    waterVfx,
    waterPenetration,
    waterReflections,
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
    pollInputs: (dt) => {
      gamepad.poll();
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
    },
    onPostRender: (rend) => {
      dbg.refs.shadowDebugger?.renderOverlay(rend);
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
    ui: uiPanelRef,
    postfx,
    haptics,
  });

  const replay = createReplayController({
    state,
    keys,
    sim,
    startMissionImpl: rawStartMission,
    scene,
    flushOutbox: () => outboxConsumer.flush(sim.outbox),
    clearOutbox: () => sim.outbox?.clear?.(),
    onCutSeeked: () => loopRef.renderCurrentFrame?.(),
    setBeforePhysicsStep: (fn) => loopRef.setBeforePhysicsStep?.(fn),
    onReplayChange: ({ active: repActive, replayUrl: repUrl }) => {
      dbg.refs.analysis?.reset();
      if (dbg.refs.analysis?.isEnabled() && repActive && repUrl) {
        dbg.refs.analysis.loadTraceForReplayUrl(repUrl);
      }
    },
  });
  replayRef = replay;
  await preloadRequestedDebugTools(urlParams, dbg, precomputedGi);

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
      postfx,
      renderer,
      oceanUniforms,
      waterVfx,
      waterPenetration,
      waterReflections,
      contactAo,
      staticShadows,
      precomputedGi,
      setAoDebug: gfx.setAoDebug,
      getAoStats: gfx.getAoStats,
      setGiDebug: gfx.setGiDebug,
      getGiStats: gfx.getGiStats,
      setShadowDebug: gfx.setShadowDebug,
      getStaticShadowStats: gfx.getStaticShadowStats,
      setWaterReflDebug: gfx.setWaterReflDebug,
      getWaterReflectionStats: gfx.getWaterReflectionStats,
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
      uiPanelRef,
      getLoopRef: () => loopRef,
      replay,
      getVersionInfo: () => versionInfo,
      flushOutbox: () => outboxConsumer.flush(sim.outbox),
    });
    splash.mark('apiReadyMs');
  };

  await launchInitialMode({
    replay,
    loopRef,
    splash,
    urlParams,
    gfx,
    world,
    settings,
    audio,
    exposeDebugApi,
    startRevealMode: dbg.startRevealMode,
  });
  telemetryRef?.noteBootReady?.();
}

boot().catch((err) => console.error('Iron Bastion boot failed:', err));
