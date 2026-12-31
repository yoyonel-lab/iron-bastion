// @ts-check
/**
 * Application bootstrap entrypoint: initializes settings, audio/UI chrome, WebGL2 graphics engine,
 * sector world entities, fixed-timestep simulation runtime, replay/telemetry wiring, and initial mode launch.
 *
 * @module main
 */

import { loadSettings, hasSavedSettings, saveSettings } from './core/settings.js';
import { loadLevelsFromIndexUrl, resolveLevelFromHash } from './gameplay/levelLoader.js';
import { loadDynamicBiomes } from './core/biomeRegistry.js';
import { applyPublishedMeshOverrides } from './entities/prodMeshOverrideEntry.js';
import { createSettingsStore } from './core/settingsStore.js';
import { createCommandBus } from './core/commandBus.js';
import { createBootSplash } from './app/bootSplash.js';
import { createDynamicResScaler } from './app/dynamicResScaler.js';
import { createAudioEngine } from './audio/AudioEngine.js';
import { createGraphicEngine, loadBootPrebakedTextures } from './graphics/GraphicEngine.js';
import {
  buildWorldEntities,
  getGRingMaterials,
  loadPrecomputedAoBent,
  loadPrecomputedAoUv2,
  stripUnusedBasicAttributes,
  syncEnemyDamageVisuals,
  updateGRingAnimations,
} from './app/sectorLifecycle.js';
import {
  applyUrlGraphicOverrides,
  createDebugApiMounter,
  preloadDebugModules,
  preloadRequestedDebugTools,
} from './app/debugWiring.js';
import { createLazyDebugTools } from './app/debugInspectorsWiring.js';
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

/**
 * Synchronizes persisted user graphics settings with the detected GPU profile on boot.
 *
 * @param {import('./core/types.js').Settings} settings - Mutable active settings object.
 * @param {any} settingsStore - Reactive settings store.
 * @param {import('./core/types.js').GpuProfile | null} gpuProfile - Detected GPU profile.
 * @param {boolean} hadSavedSettings - Whether persisted user settings existed prior to boot.
 * @returns {void}
 */
function syncBootGpuProfile(settings, settingsStore, gpuProfile, hadSavedSettings) {
  if (!gpuProfile) return;
  if (!hadSavedSettings || (settings.gpuProfileId && settings.gpuProfileId !== gpuProfile.id))
    settingsStore.applyGpuProfileDefaults(gpuProfile);
  else if (!settings.gpuProfileId) {
    settings.gpuProfileId = gpuProfile.id;
    saveSettings(settings);
  }
}

/**
 * Executes the sequential browser boot sequence from splash display to game/attract launch.
 *
 * @returns {Promise<void>}
 */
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
  let gfxRef = null;
  const dynamicResScaler = createDynamicResScaler({
    settingsStore,
    onDynamicScale: (s) => dynScale?.(s),
    getGpuProfile: () => gfxRef?.gpuProfile ?? null,
  });
  const audio = createAudioEngine(settings);
  const comms = createComms(audio);
  const haptics = createHaptics(settings);
  const refs = {
    settingsPanel: { isProfilerOpen: () => false },
    touch: { applySettings: () => {}, isEnabled: () => false },
    gamepad: { isActive: () => false, getFamily: () => 'xbox', resetInputNotified: () => {} },
    replay: { isAttractMode: () => false, isActive: () => false, stopReplay: () => {} },
    loop: { flushResumeClock: () => {}, requestPausedRender: () => {} },
  };
  if (!instantMode) {
    splash.setStage(20, 'Initializing WebGL2 & atmosphere…', 'gfxStartMs');
    await splash.yieldToPaint();
  }
  const { debugApiMod, replayRecorderMod, telemetryMod, replayCloudMod } = preloadDebugModules(window.location);
  const attractDataPromise =
    !instantMode && urlParams.get('noattract') !== '1' ? resolveAttractReplayData() : null;
  const prebakedTextures = await loadBootPrebakedTextures(instantMode);
  const hashLvl = resolveLevelFromHash(window.location.hash).levelId;
  const initialSector = hashLvl === 2 || hashLvl === 3 ? hashLvl : 1;
  const gfx = createGraphicEngine({
    settings,
    fitCanvas: fitCanvasToViewport,
    isProfilerOpen: () => refs.settingsPanel.isProfilerOpen(),
    checkShaderErrors: urlParams.get('shaderDebug') === '1' || urlParams.get('shadowDebug') === '1',
    deferSecondaryBootAssets: !instantMode,
    initialSector,
    gringMats: getGRingMaterials(),
    syncEnemyDamageVisuals,
    updateGRingAnimations,
    prebakedTextures,
  });
  gfxRef = gfx;
  if (initialSector === 3) void gfx.preloadS3BiomeFeatures?.();
  splash.mark('gfxEndMs');
  dynScale = gfx.applyDynamicResScale;
  settingsStore.subscribe('graphics', (cfg, meta) => {
    gfx.applySettings(cfg, meta);
    refs.loop?.requestPausedRender?.();
  });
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
  await Promise.all([loadPrecomputedAoUv2(), loadPrecomputedAoBent()]);
  const world = buildWorldEntities(gfx, !instantMode, settings.preset, initialSector);
  world.arenas?.setPyroPreset?.(settings.preset);
  settingsStore.subscribe('graphics', (cfg) => world.arenas?.setPyroPreset?.(cfg.preset));
  world.arwing.applyLivery(settings);
  settingsStore.subscribe('ship', (cfg) => {
    world.arwing.applyLivery(cfg);
    refs.loop?.requestPausedRender?.();
  });
  settingsStore.subscribe('ui', () => refs.loop?.requestPausedRender?.());
  stripUnusedBasicAttributes(gfx.scene);
  if (urlParams.get('wireframe') === '1') gfx.setWireframe(true);
  splash.mark('worldEndMs');

  const runtime = createRuntimeSimulation({ gfx, world, settings, refs });
  if (initialSector > 1 && runtime.state) runtime.state.level = initialSector;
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

  /** @type {Record<string, any>} */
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
    initialSector,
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
  const hash = typeof window !== 'undefined' ? window.location.hash : '';
  if (
    /^#(?:level|boss|s)(?:[4-9]|\d{2,})$/i.test(hash) ||
    urlParams.get('studio') === '1' ||
    urlParams.get('levels') === 'all'
  ) {
    await Promise.all([loadLevelsFromIndexUrl().catch(() => {}), loadDynamicBiomes().catch(() => {})]);
  }
  world.setOnSceneryBuilt?.((lvl) => {
    void applyPublishedMeshOverrides(world, { sector: lvl }).catch(() => {});
  });
  await applyPublishedMeshOverrides(world).catch(() => {});
  await launchInitialMode(b);
  refs.telemetry?.noteBootReady?.();
  replayCloud.noteBootReady();
}

boot().catch((err) => console.error('Iron Bastion boot failed:', err));
