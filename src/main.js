import * as THREE from 'three';

import { loadSettings } from './core/settings.js';
import { createOutbox } from './core/outbox.js';
import { createBootSplash } from './app/bootSplash.js';
import { createGameLoop } from './app/loop.js';
import { createOutboxConsumer } from './app/outboxConsumer.js';
import { createReplayController } from './app/replayController.js';
import { createDebugApi } from './app/debugApi.js';
import { createDebugClock } from './app/debugClock.js';
import { createAudioEngine } from './audio/AudioEngine.js';
import { createGraphicEngine } from './graphics/GraphicEngine.js';
import { createSt4dDebugOverlay } from './graphics/st4dDebugOverlay.js';
import { createShadowDebugger } from './graphics/shadowDebugger.js';
import { auditGpuResources } from './graphics/vramAudit.js';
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
import { bindInputHandlers } from './input/keyboardMouse.js';
import { createComms } from './ui/comms.js';
import { initSettingsAndProfiler } from './ui/settingsPanel.js';
import { createHudController } from './ui/hud.js';
import { createAnalysisOverlay } from './ui/analysisOverlay.js';
import { createRevealInspector } from './ui/revealInspector.js';
import { createShadowInspectorPanel } from './ui/shadowInspectorPanel.js';
import { createMobileShell } from './ui/mobileShell.js';
import { fitCanvasToViewport, bindViewportEvents } from './ui/viewport.js';
import { createHaptics } from './input/haptics.js';
import { createTouchControls } from './input/touchControls.js';
import { createGamepadController } from './input/gamepad.js';

const ATTRACT_REPLAY_URL = 'replays/campaign.replay.json';

function buildWorldEntities(gfx) {
  const { scene, textures, materials, oceanMat, staticShadows } = gfx;
  const arwing = createArwingRig(textures);
  arwing.shipRoot.scale.setScalar(0.68);
  scene.add(arwing.shipRoot);
  arwing.shipRoot.position.set(0, 6.5, 0);

  const boss = createIronBastionBoss(materials);
  boss.root.visible = false;
  scene.add(boss.root);
  const canyonBoss = createCanyonGoliathBoss(materials);
  canyonBoss.root.visible = false;
  scene.add(canyonBoss.root);
  const boaBoss = createAmazonBoaBoss(materials);
  boaBoss.root.visible = false;
  scene.add(boaBoss.root);

  const worldPropsGroup = new THREE.Group();
  scene.add(worldPropsGroup);
  const sceneryList = spawnCorridorScenery(worldPropsGroup, materials);
  const canyonSceneryList = spawnCanyonScenery(worldPropsGroup, materials);
  const jungleSceneryList = spawnJungleScenery(worldPropsGroup, materials, oceanMat);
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
  const speedLines = createSpeedLines(scene);

  const dynamicGroup = new THREE.Group();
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
    startRevealMode(Number.parseInt(revealParam, 10) || 1);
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
  let touchRef = { applySettings: () => {} };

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
    contactAo,
    staticShadows,
    sunLight,
  } = gfx;
  const { updateBiome, postfx } = gfx;
  if (urlParams.get('aoDebug') === '1') gfx.setAoDebug(true);
  if (urlParams.get('shadowDebug') === '1') gfx.setShadowDebug(true);

  uiPanelRef = initSettingsAndProfiler({
    settings,
    renderer,
    scene,
    reliefSharedScale,
    oceanUniforms,
    syncAo: gfx.syncAoUniforms,
    setAoDebug: gfx.setAoDebug,
    getAoDebug: () => gfx.getAoStats().uniforms.debug > 0.5,
    syncStaticShadows: gfx.syncStaticShadows,
    setShadowDebug: gfx.setShadowDebug,
    getShadowDebug: () => Boolean(gfx.getStaticShadowStats().debug),
    sound: audio,
    postfx,
    sunLight,
    onSettingsApplied: () => touchRef.applySettings(),
  });
  bindViewportEvents({ onResize: postfx.resizeRenderer });

  if (!instantMode) {
    splash.setStage(52, 'Building Arwing & defense sectors…', 'worldStartMs');
    await splash.yieldToPaint();
  }

  const world = buildWorldEntities(gfx);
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
    return rawStartMission(opts);
  };

  let st4dDebugRef = null;
  const outboxConsumer = createOutboxConsumer({
    audioEngine: audio,
    comms,
    haptics,
    isAttractMode: () => Boolean(state.attractMode),
    onExposurePulse: gfx.setExposurePulse,
    onDesaturate: gfx.setDesaturate,
    onFogNear: gfx.setFogNear,
    onWaterSplash: (x, y, z, widthScale, heightScale, objHx, objHz, tag) => {
      const scrollZ = state.worldScrollZ || 0;
      waterVfx?.spawnSplash?.(x, y, z, widthScale, heightScale, state.biomeMix || 0, scrollZ);
      st4dDebugRef?.recordWaterEntry?.(x, y, z, widthScale, heightScale, objHx, objHz, tag);
    },
  });

  let shadowDebuggerRef = null;
  const auditVram = () =>
    auditGpuResources({
      scene,
      renderer,
      postfx,
      staticShadows,
      shadowDebugger: shadowDebuggerRef,
    });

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
    auditVram,
    applySettingsToEngine: uiPanelRef.applySettingsToEngine,
    isProfilerOpen: uiPanelRef.isProfilerOpen,
  });

  let loopRef = { flushResumeClock: () => {} };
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
  });

  const touch = createTouchControls({ state, kin, keys, sound: audio, sim, photo, settings, haptics });
  touchRef = touch;
  const gamepad = createGamepadController({ state, kin, keys, sound: audio, sim, photo, haptics });
  const mobileShell = createMobileShell({ isTouchEnabled: touch.isEnabled });
  mobileShell.suppressGestures();
  mobileShell.bindTriggers([
    'btn-play',
    'btn-start-level2',
    'btn-start-level3',
    'btn-start-boss',
    'btn-start-boss2',
    'btn-start-boss3',
    'btn-retry-sector',
    'btn-replay',
  ]);
  mobileShell.bindFullscreenButton('btn-fullscreen');

  const st4dDebug = createSt4dDebugOverlay({
    scene,
    state,
    kin,
    ...world,
    physicsEngine: sim.physicsEngine,
    stepEnemyMotion,
  });
  st4dDebugRef = st4dDebug;
  if (window.location.search.includes('st4d=1')) st4dDebug.setEnabled(true);
  uiPanelRef.toggleSt4dDebug = st4dDebug.toggle;

  const analysisOverlay = createAnalysisOverlay({
    state,
    keys,
    getReplayStatus: () => replayRef.getStatus?.() ?? null,
  });
  uiPanelRef.toggleAnalysis = analysisOverlay.toggle;
  uiPanelRef.getAnalysisSnapshot = analysisOverlay.getSnapshot;

  const debugClock = createDebugClock({
    state,
    kin,
    sim,
    sceneryList: world.sceneryList,
    canyonSceneryList: world.canyonSceneryList,
    jungleSceneryList: world.jungleSceneryList,
    boss: world.boss,
    canyonBoss: world.canyonBoss,
    boaBoss: world.boaBoss,
    getLoopRef: () => loopRef,
    staticShadows,
    flushOutbox: () => outboxConsumer.flush(sim.outbox),
  });
  const shadowDebugger = createShadowDebugger({
    scene,
    renderer,
    playerCamera: camera,
    postfx,
    staticShadows,
    contactAo,
    oceanMat: gfx.oceanMat,
    waterVfx,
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
  shadowDebuggerRef = shadowDebugger;
  const shadowInspector = createShadowInspectorPanel({
    debugClock,
    shadowDebugger,
    staticShadows,
    renderer,
  });
  uiPanelRef.toggleShadowInspector = (force) =>
    typeof force === 'boolean' ? shadowInspector.setOpen(force) : shadowInspector.toggle();
  uiPanelRef.isShadowInspectorOpen = shadowInspector.isOpen;

  let revealInspector = null;
  loopRef = createGameLoop({
    state,
    kin,
    ...world,
    camera,
    orbitControls,
    skyUniforms,
    oceanUniforms,
    waterVfx,
    contactAo,
    staticShadows,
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
      analysisOverlay.recordTick();
      debugClock.recordFrame();
    },
    onAfterPhysics: (dt) => {
      outboxConsumer.flush(sim.outbox);
      if (!state.attractMode) comms.updateComms(dt);
      revealInspector?.tick(dt);
    },
    onAfterInterpolate: (renderScrollZ) => {
      st4dDebug.update(renderScrollZ);
      shadowDebugger.update();
      shadowInspector.renderTelemetry();
      analysisOverlay.render();
      revealInspector?.render();
    },
    onPostRender: (rend) => {
      shadowDebugger.renderOverlay(rend);
    },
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
      analysisOverlay.reset();
      if (analysisOverlay.isEnabled() && repActive && repUrl) {
        analysisOverlay.loadTraceForReplayUrl(repUrl);
      }
    },
  });
  replayRef = replay;
  if (urlParams.get('analysis') === '1') analysisOverlay.setEnabled(true);
  if (urlParams.get('shadowInspector') === '1') shadowInspector.setOpen(true);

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
      contactAo,
      staticShadows,
      setAoDebug: gfx.setAoDebug,
      getAoStats: gfx.getAoStats,
      setShadowDebug: gfx.setShadowDebug,
      getStaticShadowStats: gfx.getStaticShadowStats,
      debugClock,
      shadowDebugger,
      shadowInspector,
      auditVram,
      st4dDebug,
      sound: audio.sound,
      touch,
      gamepad,
      haptics,
      sim,
      photo,
      uiPanelRef,
      getLoopRef: () => loopRef,
      replay,
      flushOutbox: () => outboxConsumer.flush(sim.outbox),
    });
    splash.mark('apiReadyMs');
  };

  const startRevealMode = (lvl) => {
    revealInspector = createRevealInspector({
      state,
      sim,
      boss: world.boss,
      canyonBoss: world.canyonBoss,
      boaBoss: world.boaBoss,
      initialLevel: lvl,
    });
    outboxConsumer.flush(sim.outbox);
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
    startRevealMode,
  });
}

boot().catch((err) => console.error('Iron Bastion boot failed:', err));
