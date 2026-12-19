import { loadSettings, hasSavedSettings, saveSettings } from './core/settings.js';
import { createSettingsStore } from './core/settingsStore.js';
import { createCommandBus } from './core/commandBus.js';
import { createBootSplash } from './app/bootSplash.js';
import { createDynamicResScaler } from './app/dynamicResScaler.js';
import { createAudioEngine } from './audio/AudioEngine.js';
import { createGraphicEngine } from './graphics/GraphicEngine.js';
import { loadPrebakedProceduralTextures } from './graphics/proceduralTexturePrebake.js';
import { resolvePrefetchProcTexSize } from './graphics/proceduralTextureSpecs.js';
import {
  buildWorldEntities,
  getGRingMaterials,
  loadPrecomputedAoUv2,
  stripUnusedBasicAttributes,
  syncEnemyDamageVisuals,
  updateGRingAnimations,
} from './app/sectorLifecycle.js';
import {
  applyUrlGraphicOverrides,
  createDebugApiMounter,
  createLazyDebugTools,
  preloadDebugModules,
  preloadRequestedDebugTools,
} from './app/debugWiring.js';
import {
  buildReplaysModal,
  checkpointActiveRun,
  createReplayBarMounter,
  createTelemetryAndCloud,
  hasSavedLocalReplay,
  launchInitialMode,
  resolveAttractReplayData,
  wireReplaysAndLoop,
} from './app/replayWiring.js';
import {
  createComms,
  createHudAndAttachUi,
  createUiScreensAndShell,
  fitCanvasToViewport,
  initBootUiChrome,
  mountBootSettingsPanel,
} from './app/uiWiring.js';
import {
  createHaptics,
  createRuntimeSimulation,
  wireGameplayAndInputs,
  wrapSimLifecycle,
} from './app/gameplayWiring.js';

function syncBootGpuProfile(settings, settingsStore, gpuProfile, hadSavedSettings) {
  if (!gpuProfile) return;
  if (!hadSavedSettings || (settings.gpuProfileId && settings.gpuProfileId !== gpuProfile.id))
    settingsStore.applyGpuProfileDefaults(gpuProfile);
  else if (!settings.gpuProfileId) {
    settings.gpuProfileId = gpuProfile.id;
    saveSettings(settings);
  }
}

async function loadBootPrebakedTextures(instantMode) {
  const procTexSize = resolvePrefetchProcTexSize(window);
  if (!instantMode) return loadPrebakedProceduralTextures({ size: procTexSize, wave: 1, timeoutMs: 200 });
  const [w1, w2] = await Promise.all([
    loadPrebakedProceduralTextures({ size: procTexSize, wave: 1, timeoutMs: 1200 }),
    loadPrebakedProceduralTextures({ size: procTexSize, wave: 2, timeoutMs: 1200 }),
  ]);
  return w1 || w2 ? { ...w1, ...w2, _prebakedSize: procTexSize } : null;
}

async function boot() {
  const getVersionInfo = initBootUiChrome();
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
  const { debugApiMod, replayRecorderMod, telemetryMod, replayCloudMod } = preloadDebugModules(window.location);
  const attractDataPromise =
    !instantMode && urlParams.get('noattract') !== '1' ? resolveAttractReplayData() : null;
  const prebakedTextures = await loadBootPrebakedTextures(instantMode);
  const gfx = createGraphicEngine({
    settings,
    fitCanvas: fitCanvasToViewport,
    isProfilerOpen: () => refs.settingsPanel.isProfilerOpen(),
    checkShaderErrors: urlParams.get('shaderDebug') === '1' || urlParams.get('shadowDebug') === '1',
    deferSecondaryBootAssets: !instantMode,
    gringMats: getGRingMaterials(),
    syncEnemyDamageVisuals,
    updateGRingAnimations,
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
  mountBootSettingsPanel({ gfx, settingsStore, commandBus, refs });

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

  const runtime = createRuntimeSimulation({ gfx, world, settings, refs });
  const { isActiveLiveRun, replayCloud } = createTelemetryAndCloud({
    state: runtime.state,
    settings,
    settingsStore,
    gfx,
    audio,
    splash,
    urlParams,
    refs,
    getVersionInfo,
    telemetryMod,
    replayCloudMod,
  });

  const b = {
    splash,
    urlParams,
    settings,
    settingsStore,
    commandBus,
    dynamicResScaler,
    audio,
    comms,
    haptics,
    gfx,
    world,
    ...runtime,
    isActiveLiveRun,
    replayCloud,
    attractDataPromise,
    debugApiMod,
    replayRecorderMod,
    refs,
    getVersionInfo,
    checkpointActiveRun,
  };
  b.mountReplayBar = createReplayBarMounter(b);

  const rawStartMission = wrapSimLifecycle(b);
  const hasSavedReplay = () => (refs.replayRecorder ? refs.replayRecorder.hasLastReplay() : hasSavedLocalReplay());
  const uiParts = createUiScreensAndShell(b, hasSavedReplay);
  const dbg = (refs.dbg = createLazyDebugTools(b));
  const { profilerProvider, replayMenuActions } = wireGameplayAndInputs(b, { ...uiParts, dbg });
  const replaysModal = buildReplaysModal(b, replayMenuActions);
  createHudAndAttachUi(b, { profilerProvider, hasSavedReplay, replayMenuActions, replaysModal });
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
