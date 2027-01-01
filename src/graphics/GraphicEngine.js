// @ts-check
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { clamp } from '../core/math.js';
import { resolveSunMode, resolveBloomMode } from '../core/settingsSpecs.js';
import * as Mats from './materials.js';
import { getAoBakeStats } from './aoBaker.js';
import { createEnvironment } from './environment.js';
import { syncOceanMeshDetail } from './environmentWater.js';
import { createShaderPrecompilers, initGraphicsAssets, loadBootPrebakedTextures } from './graphicsAssetsInit.js';
import { syncWaterSwellSettings } from './waterUniforms.js';
import { updateRollRefractionUniforms } from './arwingVisuals.js';
import {
  applyInterpolatedTransforms,
  applyPhotoRoll,
  freezeStaticSubtree,
  markStaticSubtreeDirty,
  restoreBossIngressVisuals,
} from './sceneVisualSystems.js';
import { createEngineSubsystems, isStaticShadowDebugActive, resolveAoUploadBudget } from './engineSubsystems.js';
import { createGlAuditController } from './glAudit.js';
import { resolveEffectivePostFxCosts } from '../core/gpuBudgets.js';
import { disposeR8ExtractWorker } from './r8ExtractWorker.js';

/** Re-exported runtime render-loop helpers, static subtree matrix helpers, and prebaked texture boot loader. */
export {
  applyInterpolatedTransforms,
  applyPhotoRoll,
  freezeStaticSubtree,
  loadBootPrebakedTextures,
  markStaticSubtreeDirty,
  restoreBossIngressVisuals,
  updateRollRefractionUniforms,
};

const AA_DEBUG_FXAA_MAP = [null, 2.0, 3.0, 0.0];

/**
 * Toggle wireframe on opaque scene & registry materials while keeping sky, ocean, and transparent VFX solid.
 * @param {THREE.Scene} scene
 * @param {Record<string, THREE.Material>} materials
 * @param {{ oceanMat?: THREE.Material, oceanMesh?: THREE.Object3D, skyDome?: THREE.Mesh }} env
 * @param {boolean} enabled
 */
function applyWireframeState(scene, materials, env, enabled) {
  /** @param {any} m */
  const applyMat = (m) => {
    if (!m || m.transparent || !('wireframe' in m)) return;
    if (m === env.oceanMat || m === env.skyDome?.material) return;
    m.wireframe = enabled;
  };
  for (const m of Object.values(materials || {})) applyMat(m);
  scene.traverse((obj) => {
    const mesh = /** @type {THREE.Mesh} */ (/** @type {unknown} */ (obj));
    if (!mesh.isMesh || obj === env.oceanMesh || obj === env.skyDome) return;
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) applyMat(m);
  });
}

function syncReliefDefines(scene, pomOn) {
  scene?.traverse?.((obj) => {
    if (!obj.material) return;
    for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (!m?.userData?.reliefScaleUniform) continue;
      m.defines = m.defines || {};
      const had = Boolean(m.defines.USE_RELIEF);
      if (pomOn) m.defines.USE_RELIEF = 1;
      else delete m.defines.USE_RELIEF;
      if (had !== pomOn) m.needsUpdate = true;
    }
  });
}

const syncPostfxAa = (postfx, s) => {
  const w = postfx?.getInternalSize?.()?.width;
  Mats.syncSpecularAaUniforms(s, postfx?.getAaDebugMode?.() ?? 0, w ? w * 0.5 : null);
};

function syncFallbackBloom(postfx, cfg, u) {
  const mode = resolveBloomMode(cfg);
  const bp = postfx?.getBloomPass?.();
  if (bp) Object.assign(bp, { strength: cfg.bloomStr, enabled: mode === 'unreal' || mode === 'kawase' });
  if (u?.uFastBloom) u.uFastBloom.value = mode === 'fast' ? cfg.bloomStr * 1.8 : 0;
}

function syncPostfxUniforms(postfx, cfg) {
  const u = postfx?.getCinematicPass?.()?.uniforms;
  if (typeof postfx?.syncBloomMode === 'function') postfx.syncBloomMode(cfg);
  else syncFallbackBloom(postfx, cfg, u);
  if (!u) return;
  const effFx = resolveEffectivePostFxCosts(cfg, postfx?.getGpuProfile?.());
  for (const [k, v] of [
    ['uExposure', cfg.exposure],
    ['uGrainIntensity', effFx.grain],
    ['uChromaticAberration', effFx.ca],
  ])
    if (u[k]) u[k].value = v;
  if (u.uFxaaMode)
    u.uFxaaMode.value = AA_DEBUG_FXAA_MAP[postfx?.getAaDebugMode?.() || 0] ?? (cfg.fxaa ? 1.0 : 0.0);
}

function syncEnvUniforms(skyUniforms, oceanUniforms, s) {
  if (skyUniforms?.uSunDiscScale) skyUniforms.uSunDiscScale.value = resolveSunMode(s) >= 1 ? 1.0 : 0.0;
  if (oceanUniforms?.uWaterQuality)
    oceanUniforms.uWaterQuality.value = s.preset === 'MOBILE' || s.preset === 'PERFORMANCE' ? 0.0 : 1.0;
}

/**
 * Applies graphics settings across renderer exposure, scene IBL, POM relief defines, AO/GI/shadow/water/cloud
 * subsystems, post-FX uniforms, and optionally rebuilds composer render targets.
 * @param {{
 *   settings: Record<string, any>,
 *   renderer?: THREE.WebGLRenderer,
 *   scene?: THREE.Scene,
 *   reliefSharedScale?: { value: number },
 *   skyUniforms?: Record<string, { value: any }>,
 *   oceanUniforms?: Record<string, { value: any }>,
 *   postfx?: any,
 *   rebuildTarget?: boolean,
 *   syncAo?: (s: any) => void,
 *   syncAnisotropy?: (s: any) => void,
 *   syncPrecomputedGi?: (s: any) => void,
 *   syncStaticShadows?: (s: any) => void,
 *   syncWaterReflections?: (s: any) => void,
 *   syncShipReflections?: (s: any) => void,
 *   syncVolumetricClouds?: (s: any) => void,
 *   syncOceanDetail?: (s: any) => void,
 * }} opts - Engine setting targets and subsystem sync callbacks.
 * @returns {void}
 */
export function applyGraphicSettings(opts) {
  const {
    settings: s,
    renderer,
    scene,
    reliefSharedScale,
    skyUniforms,
    oceanUniforms,
    postfx,
    rebuildTarget,
  } = opts;
  if (renderer) renderer.toneMappingExposure = s.exposure;
  if (scene) scene.environmentIntensity = s.ibl;
  const pomOn = Number.parseInt(s.pomMode, 10) !== 0;
  if (reliefSharedScale) reliefSharedScale.value = pomOn ? Mats.DEFAULT_POM_SCALE : 0.0;
  syncReliefDefines(scene, pomOn);
  const hooks = [
    opts.syncAo,
    opts.syncAnisotropy,
    opts.syncPrecomputedGi,
    opts.syncStaticShadows,
    opts.syncWaterReflections,
    opts.syncShipReflections,
    opts.syncVolumetricClouds,
    opts.syncOceanDetail,
  ];
  for (const fn of hooks) fn?.(s);
  syncWaterSwellSettings(s);
  syncEnvUniforms(skyUniforms, oceanUniforms, s);
  syncPostfxUniforms(postfx, s);
  if (rebuildTarget) postfx?.buildComposer?.();
  else postfx?.resizeRenderer?.();
  syncPostfxAa(postfx, s);
}

/**
 * Instantiates the Three.js WebGL2 renderer, scene, camera, environment, assets, subsystems, and post-FX pipeline,
 * returning the unified GraphicEngine facade consumed by the game loop and UI.
 * @param {Record<string, any>} cfg - Engine initialization configuration.
 * @returns {Record<string, any>} GraphicEngine public API handle.
 */
export function createGraphicEngine(cfg) {
  const {
    settings,
    fitCanvas = () => {},
    isProfilerOpen = () => false,
    checkShaderErrors = false,
    syncEnemyDamageVisuals = null,
    updateGRingAnimations = null,
  } = cfg;
  const deferSecondaryBootAssets = cfg.deferSecondaryBootAssets ?? false;
  const createRenderer = cfg.createRenderer || ((opts) => new THREE.WebGLRenderer(opts));
  const createControls = cfg.createControls || ((cam, dom) => new OrbitControls(cam, dom));
  const renderer = createRenderer({ antialias: false, powerPreference: 'high-performance' });
  if (renderer.debug) renderer.debug.checkShaderErrors = Boolean(checkShaderErrors);
  renderer.info.autoReset = false;
  renderer.setPixelRatio(1);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  fitCanvas(renderer.domElement);
  Object.assign(renderer, { toneMapping: THREE.AgXToneMapping, toneMappingExposure: settings.exposure });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  document.body?.prepend?.(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 315);
  const camera = new THREE.PerspectiveCamera(61.9, window.innerWidth / window.innerHeight, 0.3, 620);
  camera.setFocalLength(20);
  Object.assign(camera.userData, { _appliedFocal: 20, _appliedAspect: camera.aspect });
  camera.position.set(0, 8.8, 13.5);
  const orbitControls = createControls(camera, renderer.domElement);
  Object.assign(orbitControls, {
    enableDamping: true,
    dampingFactor: 0.07,
    minDistance: 3.5,
    maxDistance: 95,
    enabled: false,
  });
  if (orbitControls.mouseButtons) {
    orbitControls.mouseButtons.MIDDLE = THREE.MOUSE.PAN;
    orbitControls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
  }

  const initialSector = cfg.initialSector === 2 ? 2 : cfg.initialSector === 3 ? 3 : 1;
  const assets = initGraphicsAssets(renderer, settings, { ...cfg, initialSector }, deferSecondaryBootAssets);
  const { gpuProfile, textures, materials, reliefSharedScale } = assets;
  let gpuManagerRef = null;
  let onVisualInvalidate = typeof cfg.onVisualInvalidate === 'function' ? cfg.onVisualInvalidate : null;
  const invalidate = () => onVisualInvalidate?.();
  assets.setOnAssetHydrated?.(invalidate);
  const withInvalidate =
    (fn) =>
    (...args) => {
      const res = fn(...args);
      invalidate();
      return res;
    };
  let wireframeEnabled = false;
  /** @type {((url: string | null) => void) | null} */
  let cloudPanoOverrideRef = null;
  /** @type {((sunDir: number[] | null) => void) | null} */
  let shadowSunDirRef = null;
  const freezeRings = () => env.vistaRings?.forEach(freezeStaticSubtree);
  const env = createEnvironment(scene, renderer, textures, settings, gpuProfile, {
    deferBiomeStrips: deferSecondaryBootAssets,
    initialBiome: initialSector,
    materials,
    onCloudPanoOverride: (url) => cloudPanoOverrideRef?.(url),
    onSunDirChange: (sunDir) => shadowSunDirRef?.(sunDir),
    onPmremBake: (tex) => tex && gpuManagerRef?.tagResource(tex, { owner: 'environment', scope: 'global' }),
    onAssetHydrated: () => {
      if (wireframeEnabled) applyWireframeState(scene, materials, env, true);
      freezeRings();
      markStaticSubtreeDirty(scene);
      invalidate();
    },
  });
  const envRoots = [env.skyDome, env.oceanMesh, env.sunLight, env.hemiLight];
  for (const r of envRoots) freezeStaticSubtree(r);
  freezeRings();
  const wrapEnvUpdate =
    (fn) =>
    (...args) => {
      const res = fn(...args);
      for (const r of envRoots) markStaticSubtreeDirty(r);
      freezeRings();
      return res;
    };
  const updateBiome = env.updateBiome;
  const refreshActiveBiome = wrapEnvUpdate(env.refreshActiveBiome);
  const applyLiveBiomeSpec = wrapEnvUpdate(env.applyLiveBiomeSpec);

  const subs = createEngineSubsystems({
    scene,
    renderer,
    camera,
    textures,
    materials,
    env,
    settings,
    gpuProfile,
    isProfilerOpen,
    onGiShaderModeChange: (m) => Mats.syncGiMaterialDefines(scene, m),
    initialSector,
  });
  const { volumetricClouds, waterVfx, ringCollectVfx, waterPenetration, waterReflections, shipReflections } = subs;
  cloudPanoOverrideRef = volumetricClouds.setBiomePanoOverride;
  const { contactAo, gpuManager, staticShadows, bakedAoManager, postfx, precomputedGi, envParts } = subs;
  shadowSunDirRef = staticShadows.setSunDirectionOverride;
  gpuManagerRef = gpuManager;
  const glAudit = createGlAuditController(renderer.getContext?.(), cfg.glAudit);
  if (glAudit) {
    const origPostfxRender = postfx.render;
    postfx.render = () => {
      glAudit.beginFrame();
      try {
        return origPostfxRender();
      } finally {
        glAudit.endFrame();
      }
    };
  }
  const { precompileSceneShaders, precompileSceneShadersAsync } = createShaderPrecompilers(
    renderer,
    scene,
    camera,
    postfx,
    envParts
  );

  const syncPrecomputedGi = (c) => {
    precomputedGi.syncSettings(c);
    Mats.syncGiMaterialDefines(scene, precomputedGi.getShaderMode());
  };
  const setPassU = (k, v) => {
    const u = postfx.getCinematicPass()?.uniforms?.[k];
    if (u) u.value = v;
  };
  const clampMode3 = (m) => Math.max(0, Math.min(3, Number.parseInt(m, 10) || 0));
  const baseSettingsOpts = {
    renderer,
    scene,
    reliefSharedScale,
    skyUniforms: env.skyUniforms,
    oceanUniforms: env.oceanUniforms,
    postfx,
    syncAo: Mats.syncAoUniforms,
    syncAnisotropy: assets.syncAnisotropy,
    syncPrecomputedGi,
    syncStaticShadows: staticShadows.syncSettings,
    syncWaterReflections: waterReflections.syncSettings,
    syncShipReflections: shipReflections.syncSettings,
    syncVolumetricClouds: volumetricClouds.syncSettings,
    syncOceanDetail: (c) => {
      if (syncOceanMeshDetail(env.oceanMesh, c?.preset, gpuProfile))
        gpuManager.tagResource(env.oceanMesh, { owner: 'environment', scope: 'global' });
    },
  };

  let boundArwing = null;
  let arwingRetryTimer = null;
  let disposed = false;
  const prefetchedNext = new Set();
  const prefetchNextSector = (nextLevel) => {
    if ((nextLevel !== 2 && nextLevel !== 3) || prefetchedNext.has(nextLevel)) return false;
    prefetchedNext.add(nextLevel);
    env.prebakeBiomePmrem?.(nextLevel);
    assets.prefetchSectorPhotogrammetry?.(nextLevel);
    bakedAoManager.prefetchSector?.(nextLevel);
    staticShadows.prewarmWaterSoftShadow?.(nextLevel);
    waterReflections.prebuildSectorProxies?.(nextLevel);
    if (nextLevel === 3) {
      Promise.resolve(env.preloadS3BiomeFeatures?.())
        .then(() => {
          if (disposed) return undefined;
          const targets = env.getLazyCompileTargets?.() || [];
          if (!targets.length) return undefined;
          return precompileSceneShadersAsync(
            { bosses: [], sceneryLists: [], includeEnv: true },
            { batchSize: 1, maxItemsPerSlice: 1, syncBudgetMs: 2.0, yieldMs: 16 }
          );
        })
        .catch(() => {});
    }
    return true;
  };
  const restoreArwingAo = (attempt = 0) => {
    if (disposed || !boundArwing || textures.arwingAoMap) return;
    const retry = () => {
      if (disposed || textures.arwingAoMap || attempt >= 2) return;
      arwingRetryTimer = setTimeout(
        () => {
          arwingRetryTimer = null;
          restoreArwingAo(attempt + 1);
        },
        400 * (attempt + 1)
      );
      /** @type {any} */ (arwingRetryTimer)?.unref?.();
    };
    Promise.resolve(assets.bindArwingPbrAndAo(boundArwing, gpuManager)).then((ok) => !ok && retry(), retry);
  };
  const domEl = renderer.domElement;
  const onContextRestored = () => {
    env.skyUniforms?.uHorizonTex?.value?.userData.rehydrateCpu?.();
    bakedAoManager.reloadActiveSector();
    clearTimeout(arwingRetryTimer);
    arwingRetryTimer = null;
    if (!boundArwing) return;
    if (textures.arwingAoMap) {
      boundArwing.setBakedAoAtlas?.(null);
      textures.arwingAoMap.dispose();
      textures.arwingAoMap = null;
    }
    restoreArwingAo();
  };
  domEl?.addEventListener?.('webglcontextrestored', onContextRestored);
  const setWireframe = withInvalidate((/** @type {boolean} */ en) => {
    wireframeEnabled = Boolean(en);
    applyWireframeState(scene, materials, env, wireframeEnabled);
    return wireframeEnabled;
  });
  return {
    renderer,
    scene,
    camera,
    orbitControls,
    textures,
    materials,
    setWireframe,
    getWireframe: () => wireframeEnabled,
    reliefSharedScale,
    gpuProfile,
    gpuManager,
    skyUniforms: env.skyUniforms,
    oceanUniforms: env.oceanUniforms,
    oceanMat: env.oceanMat,
    skyDome: env.skyDome,
    oceanMesh: env.oceanMesh,
    vistaRings: env.vistaRings,
    sunLight: env.sunLight,
    hemiLight: env.hemiLight,
    updateBiome,
    refreshActiveBiome,
    applyLiveBiomeSpec,
    freezeStaticSubtree,
    markStaticSubtreeDirty: (root = scene) => markStaticSubtreeDirty(root),
    getBiomeRuntimeState: env.getBiomeRuntimeState,
    waterVfx,
    ringCollectVfx,
    waterPenetration,
    waterReflections,
    shipReflections,
    volumetricClouds,
    contactAo,
    staticShadows,
    precomputedGi,
    postfx,
    precompileSceneShaders,
    precompileSceneShadersAsync,
    syncPrecomputedGi,
    hydrateCanyonPhotogrammetry: assets.hydrateCanyonPhotogrammetry,
    hydrateJunglePhotogrammetry: assets.hydrateJunglePhotogrammetry,
    triggerRingCollect: ringCollectVfx.trigger,
    getCloudStats: volumetricClouds.getStats,
    getGiStats: precomputedGi.getStats,
    syncStaticShadows: staticShadows.syncSettings,
    setShadowDebug: withInvalidate(staticShadows.setDebug),
    syncWaterReflections: waterReflections.syncSettings,
    setWaterReflDebug: withInvalidate(waterReflections.setDebug),
    getWaterReflectionStats: waterReflections.getStats,
    syncShipReflections: shipReflections.syncSettings,
    setShipReflDebug: withInvalidate(shipReflections.setDebug),
    getShipReflDebug: shipReflections.getDebugMode,
    getShipReflectionStats: shipReflections.getStats,
    getCloudDebug: volumetricClouds.getDebugMode,
    setWaterPenDebug: withInvalidate(waterPenetration.setDebug),
    getWaterPenetrationStats: waterPenetration.getStats,
    getAaDebugMode: postfx.getAaDebugMode,
    getGpuProfile: () => gpuProfile,
    syncAoUniforms: (c) => Mats.syncAoUniforms(c),
    setAoDebug: withInvalidate((en) => Mats.syncAoUniforms(settings, Boolean(en))),
    getAoDebug: () => Mats.SHARED_AO_UNIFORMS.uAoDebug.value > 0.5,
    setExposurePulse: (d) => setPassU('uExposure', settings.exposure + d),
    setDesaturate: (a) => setPassU('uDesaturate', clamp(a, 0, 1)),
    hydrateDeferredEnv: (strip, part) => {
      const did = Boolean(env.hydrateHorizonStrips?.(strip, part));
      if (did) freezeRings();
      return did;
    },
    setGiDebug: withInvalidate((m) => {
      precomputedGi.setDebugMode(m);
      Mats.syncGiMaterialDefines(scene, precomputedGi.getShaderMode());
    }),
    applyInterpolatedTransforms: (args) =>
      applyInterpolatedTransforms({
        preset: settings?.preset || 'HIGH',
        smokeBrightness: settings?.smokeBrightness ?? 0.4,
        smokeOpacity: settings?.smokeOpacity ?? 1.0,
        syncEnemyDamageVisuals,
        updateGRingAnimations,
        ...args,
      }),
    applySettings: withInvalidate((c = settings, { rebuildTarget = false } = {}) => {
      if (c?.preset) {
        bakedAoManager?.setMaxUploadsPerFrame?.(resolveAoUploadBudget(c.preset));
        boundArwing?.setQualityPreset?.(c.preset);
      }
      return applyGraphicSettings({ ...baseSettingsOpts, settings: c, rebuildTarget });
    }),
    applyDynamicResScale: withInvalidate((s) => {
      settings.resScale = s;
      postfx.setDynamicScale?.(s);
      syncPostfxAa(postfx, settings);
    }),
    setOnVisualInvalidate: (fn) => {
      onVisualInvalidate = typeof fn === 'function' ? fn : null;
    },
    setFogNear: (n) => {
      if (scene.fog) /** @type {THREE.Fog} */ (scene.fog).near = n;
    },
    setCloudDebug: withInvalidate((m) => {
      volumetricClouds.setDebugMode(clampMode3(m));
      volumetricClouds.setDebugSplitPx(postfx.getInternalSize().width * 0.5);
    }),
    setWaterDebugMode: withInvalidate((m) => {
      waterReflections.setDebug(m === 1);
      waterPenetration.setDebug(m === 2);
    }),
    getWaterDebugMode: () => (waterReflections.getStats().debug ? 1 : waterPenetration.getStats().debug ? 2 : 0),
    setAaDebugMode: withInvalidate((m) => {
      const [v, hw] = [clampMode3(m), postfx.getInternalSize().width * 0.5];
      postfx.setAaDebugMode(v);
      Mats.syncSpecularAaUniforms(settings, v, hw);
      volumetricClouds.setDebugSplitPx(hw);
    }),
    getStaticShadowStats: () => ({ ...staticShadows.getStats(), debug: isStaticShadowDebugActive() }),
    getAoStats: () => {
      const u = Mats.SHARED_AO_UNIFORMS;
      return {
        bake: getAoBakeStats(),
        contact: contactAo.getStats(),
        uniforms: { vert: u.uVertAoIntensity.value, map: u.uAoMapStrength.value, debug: u.uAoDebug.value },
        sectorSwap: bakedAoManager.getStats(),
      };
    },
    bindArwingBakedAo: (arwing) => {
      boundArwing = arwing || boundArwing;
      return assets.bindArwingPbrAndAo(arwing, gpuManager);
    },
    bindS1EnemiesBakedAo: (enemyMats) => bakedAoManager.registerEnemyMaterials(1, enemyMats),
    bindS2EnemiesBakedAo: (enemyMats) => bakedAoManager.registerEnemyMaterials(2, enemyMats),
    bindS3EnemiesBakedAo: (enemyMats) => bakedAoManager.registerEnemyMaterials(3, enemyMats),
    syncBakedAoSector: (level, forceSync = false, renderDtSec = 0) => {
      const evictInactive = Boolean(settings?.preset === 'MOBILE' || gpuProfile?.id === 'TBDR_MOBILE');
      if (level >= 1 && level <= 3) env.syncPmremForSector?.(level, { evictInactive });
      assets.syncSectorPhotogrammetry?.(level, forceSync);
      assets.stepPhotoUploads?.(forceSync ? Infinity : undefined);
      bakedAoManager.setActiveSector(level);
      const committed = bakedAoManager.stepUploads(forceSync ? Infinity : undefined, { instant: forceSync });
      if (forceSync) bakedAoManager.completeBlends();
      else if (renderDtSec > 0) bakedAoManager.stepBlend(renderDtSec);
      return committed;
    },
    prefetchNextSector,
    preloadS3BiomeFeatures: () => env.preloadS3BiomeFeatures?.() ?? Promise.resolve(false),
    areS3FeaturesLoaded: env.areS3FeaturesLoaded,
    getPhotogrammetryStats: assets.getPhotogrammetryStats,
    setPhotoUploadBudget: assets.setPhotoUploadBudget,
    stepPhotoUploads: assets.stepPhotoUploads,
    whenBakedAoReady: (opts) => bakedAoManager.whenReady(opts),
    getBakedAoSectorStats: () => bakedAoManager.getStats(),
    setBakedAoUploadBudget: (n) => bakedAoManager.setMaxUploadsPerFrame(n),
    completeBakedAoBlends: () => bakedAoManager.completeBlends(),
    getGlAuditStats: () => glAudit?.getSnapshot() ?? null,
    setGlAuditTiming: (en) => glAudit?.setTimeUniforms?.(en) ?? false,
    hydrateDeferredTextures: assets.hydrateDeferredTextures,
    hydrateDeferredTextureStep: assets.hydrateDeferredTextureStep,
    dispose: () => {
      disposed = true;
      clearTimeout(arwingRetryTimer);
      domEl?.removeEventListener?.('webglcontextrestored', onContextRestored);
      glAudit?.dispose?.();
      env.parallaxCurtains?.dispose?.();
      env.jungleWildlife?.dispose?.();
      env.disposePmrem?.();
      disposeR8ExtractWorker();
      postfx.dispose?.();
    },
  };
}
