import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { clamp } from '../core/math.js';
import { resolveSunMode, resolveBloomMode } from '../core/settings.js';
import { isCoarsePointer } from '../core/device.js';
import { probeWebGLGpuProfile, resolveAnisotropyForProfile } from '../core/gpuProfile.js';
import { resolveProceduralTextureSize, resolveRockTextureSize } from '../core/gpuBudgets.js';
import * as Tex from './textures.js';
import { loadPrebakedProceduralTextures } from './proceduralTexturePrebake.js';
import * as Mats from './materials.js';
import { getAoBakeStats } from './aoBaker.js';
import { createEnvironment, syncOceanMeshDetail } from './environment.js';
import { syncWaterSwellSettings } from './waterShaders.js';
import { updateRollRefractionUniforms } from './arwingVisuals.js';
import { applyInterpolatedTransforms, restoreBossIngressVisuals } from './sceneVisualSystems.js';
import {
  createEngineSubsystems,
  isStaticShadowDebugActive,
  resolveAoUploadBudget,
  resolveGiShaderMode,
} from './engineSubsystems.js';

export { applyInterpolatedTransforms, restoreBossIngressVisuals, updateRollRefractionUniforms };

const AA_DEBUG_FXAA_MAP = [null, 2.0, 3.0, 0.0];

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
  for (const [k, v] of [
    ['uExposure', cfg.exposure],
    ['uGrainIntensity', cfg.grain],
    ['uChromaticAberration', cfg.ca],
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

const yieldStep = (ms) => {
  if (ms <= 1 || typeof requestAnimationFrame !== 'function') return new Promise((r) => setTimeout(r, ms));
  return new Promise((res) => {
    let n = ms >= 30 ? 2 : 1;
    const step = () => (--n <= 0 ? res() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  });
};

function expandUniqueMaterialTargets(roots) {
  const out = [];
  const seen = new Set();
  for (const root of roots) {
    if (!root) continue;
    let found = false;
    root.traverse?.((obj) => {
      if (!(obj.isMesh || obj.isPoints || obj.isLine || obj.isSprite) || !obj.material) return;
      found = true;
      const m = obj.material;
      const mK = Array.isArray(m) ? m.map((x) => x?.id ?? 'x').join(',') : (m?.id ?? 'none');
      const key = `${mK}|${obj.isInstancedMesh ? 1 : 0}|${obj.geometry?.attributes?.color ? 1 : 0}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(obj);
      }
    });
    if (!found) out.push(root);
  }
  return out;
}

function visitCompileArenas(arenas, slice, revealMode, onObj, onInst) {
  if (!arenas) return;
  (slice ? arenas.enemyPoolList.slice(slice[0], slice[1]) : arenas.enemyPoolList).forEach((p) =>
    onObj(p.slots[0]?.mesh)
  );
  arenas.ringPoolList.forEach((p) => onObj(p.slots[0]?.mesh));
  if (revealMode) onObj(arenas.debrisPool?.slots[0]?.mesh);
  else arenas.debrisPool?.slots?.forEach((s) => onObj(s?.mesh));
  Object.values(arenas.boltVariants).forEach((b) => onInst(b.inst));
  arenas.fbInsts?.forEach(onInst);
  arenas.pyroExtraInsts?.forEach(onInst);
}

function visitCompileGraph(spec, envParts, onObj, onInst, { revealMode = false } = {}) {
  const { bosses = [], sceneryLists = [], arenas, enemyPoolSlice, arwing, speedLines, includeEnv } = spec;
  const [incStubs, incVista] = [spec.includeFractureStubs ?? true, spec.includeVistaRings ?? revealMode];
  const onAny = (list) => (list || []).forEach((o) => (o?.isInstancedMesh ? onInst : onObj)(o));
  if (revealMode || includeEnv) {
    if (!revealMode) {
      onObj(envParts.skyDome);
      onObj(envParts.oceanMesh);
      onAny(envParts.waterPenetration.compileTargets);
    }
    onAny(envParts.waterVfx.compileTargets);
    onObj(envParts.ringCollectVfx.slots[0]?.group);
    onAny(envParts.waterReflections.compileTargets);
    onAny(envParts.contactAo.compileTargets);
  }
  if (revealMode) {
    [
      arwing?.rollRibbon,
      arwing?.rollVortex?.disc,
      arwing?.rollVortex?.shroud,
      arwing?.energyShell?.mesh,
      arwing?.rcsThrusters?.mesh,
    ].forEach(onObj);
    if (incStubs && arwing?.fractureStubs) Object.values(arwing.fractureStubs).forEach(onObj);
  } else {
    onObj(arwing?.shipRoot);
    onObj(speedLines?.lines);
  }
  visitCompileArenas(arenas, enemyPoolSlice, revealMode, onObj, onInst);
  for (const list of sceneryLists) {
    onObj(list?.bossBackdrop);
    list?.forEach?.((s) => {
      onObj(s?.mesh);
      if (revealMode) onObj(s?.mesh?.userData?.lod0Root);
    });
    list?.instancedMeshes?.forEach(onInst);
  }
  bosses.forEach((b) => onObj(b?.root));
  if (incVista === true) (envParts.vistaRings || []).forEach(onObj);
  else if (typeof incVista === 'number') onObj(envParts.vistaRings?.[incVista]);
}

function createPhotogrammetryHydrators(textures, materials, rockSize, aniso, deferSecondaryBootAssets) {
  const pOpts = { useLite: rockSize <= 256, anisotropy: aniso };
  Tex.hydratePhotogrammetryRockTextures(textures, materials, pOpts);
  Tex.hydratePhotogrammetryOilRigTextures(textures, materials, pOpts);
  let canyonPhotoStarted = false;
  const hydrateCanyonPhotogrammetry = () => {
    if (canyonPhotoStarted) return false;
    canyonPhotoStarted = true;
    Tex.hydratePhotogrammetryCanyonTextures(textures, materials, pOpts);
    Tex.hydratePhotogrammetryBridgeStoneTextures(textures, materials, pOpts);
    return true;
  };
  let junglePhotoStarted = false;
  const hydrateJunglePhotogrammetry = () => {
    if (junglePhotoStarted) return false;
    junglePhotoStarted = true;
    Tex.hydratePhotogrammetryBarkTextures(textures, materials, pOpts);
    Tex.hydratePhotogrammetryMossRockTextures(textures, materials, pOpts);
    return true;
  };
  if (!deferSecondaryBootAssets) {
    hydrateCanyonPhotogrammetry();
    hydrateJunglePhotogrammetry();
  }
  return { hydrateCanyonPhotogrammetry, hydrateJunglePhotogrammetry };
}

function createShaderPrecompilers(renderer, scene, camera, postfx, envParts) {
  const withHdrCompileTarget = (fn) => {
    const hdrRt = postfx?.getHdrRenderTarget?.();
    if (!hdrRt || typeof renderer.setRenderTarget !== 'function') return fn();
    const prev = renderer.getRenderTarget?.() ?? null;
    renderer.setRenderTarget(hdrRt);
    try {
      return fn();
    } finally {
      renderer.setRenderTarget(prev);
    }
  };

  function precompileSceneShaders(spec) {
    const savedVis = [];
    const savedCounts = [];
    const show = (o) => {
      if (o) {
        savedVis.push([o, o.visible]);
        o.visible = true;
      }
    };
    const showInst = (inst) => {
      if (!inst) return;
      show(inst);
      savedCounts.push([inst, inst.count]);
      if (inst.count === 0) inst.count = 1;
    };
    visitCompileGraph(spec, envParts, show, showInst, { revealMode: true });
    try {
      withHdrCompileTarget(() => renderer.compile(scene, camera));
    } finally {
      for (const [inst, c] of savedCounts) inst.count = c;
      for (let i = savedVis.length - 1; i >= 0; i--) savedVis[i][0].visible = savedVis[i][1];
    }
  }

  async function precompileTargetsSyncBudget(targets, budgetMs, yieldMs, nowFn, maxPerSlice = Infinity) {
    for (let i = 0; i < targets.length;) {
      const start = nowFn();
      let count = 0;
      do {
        const before = renderer.info?.programs?.length ?? -1;
        const t0 = nowFn();
        withHdrCompileTarget(() => renderer.compile?.(targets[i++], camera, scene));
        if ((renderer.info?.programs?.length ?? -1) > before || nowFn() - t0 >= 0.5) count++;
      } while (i < targets.length && count < maxPerSlice && nowFn() - start < budgetMs);
      if (yieldMs > 0 && i < targets.length) await yieldStep(yieldMs);
    }
  }

  async function precompileSceneShadersAsync(spec, opts = {}) {
    const {
      batchSize = 12,
      yieldMs = 16,
      syncBudgetMs = 6,
      maxItemsPerSlice = Infinity,
      expandLeaves = true,
    } = opts;
    const nowFn = opts.nowFn || (() => performance.now());
    const raw = [];
    const add = (o) => o && raw.push(o);
    visitCompileGraph(spec, envParts, add, add);
    const targets = expandLeaves ? expandUniqueMaterialTargets(raw) : raw;
    const hasPar =
      typeof renderer.compileAsync === 'function' &&
      renderer.getContext?.()?.getExtension?.('KHR_parallel_shader_compile');
    if (!hasPar) return precompileTargetsSyncBudget(targets, syncBudgetMs, yieldMs, nowFn, maxItemsPerSlice);
    for (let i = 0; i < targets.length; i += batchSize) {
      const slice = targets.slice(i, i + batchSize);
      await Promise.all(withHdrCompileTarget(() => slice.map((obj) => renderer.compileAsync(obj, camera, scene))));
      if (yieldMs > 0 && i + batchSize < targets.length) await yieldStep(yieldMs);
    }
  }

  return { precompileSceneShaders, precompileSceneShadersAsync };
}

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

  const gpuProfile = probeWebGLGpuProfile(renderer.getContext());
  const isCoarse = isCoarsePointer();
  const texSize = resolveProceduralTextureSize(settings, gpuProfile, isCoarse);
  const rockSize = resolveRockTextureSize(settings, gpuProfile, isCoarse);
  const textures = Tex.buildTextures({
    size: texSize,
    deferSector3: deferSecondaryBootAssets,
    prebaked: cfg.prebakedTextures || null,
  });
  if (textures._meta?.prebakedSizeMismatch) {
    console.warn(
      `[textures] Prebaked IBTX size mismatch (prefetched=${cfg.prebakedTextures?._prebakedSize}, engine=${texSize}); using procedural fallback`
    );
  }
  if (deferSecondaryBootAssets) {
    loadPrebakedProceduralTextures({ size: texSize, wave: 2, timeoutMs: 4000 })
      .then((s3) => s3 && Tex.attachPrebakedSector3Textures(textures, s3))
      .catch((err) => console.debug?.('[textures] Wave 2 IBTX prefetch skipped:', err?.message || err));
  }
  const maxAniso = renderer.capabilities?.getMaxAnisotropy?.() || 8;
  const aniso = resolveAnisotropyForProfile(gpuProfile, maxAniso);
  Tex.applyTextureAnisotropy(textures, aniso);

  const reliefSharedScale = { value: settings.pomMode === 0 ? 0.0 : Mats.DEFAULT_POM_SCALE };
  Mats.syncAoUniforms(settings, false);
  Mats.syncSpecularAaUniforms(settings);
  Mats.setActiveGiShaderMode(resolveGiShaderMode(settings.giMode ?? 2, settings.giQuality ?? 2, 0));
  const materials = Mats.createMaterialLibrary(textures, reliefSharedScale);
  const { hydrateCanyonPhotogrammetry, hydrateJunglePhotogrammetry } = createPhotogrammetryHydrators(
    textures,
    materials,
    rockSize,
    aniso,
    deferSecondaryBootAssets
  );
  if (cfg.gringMats) {
    Tex.hydrateGRingPbrTextures(textures, cfg.gringMats, { useLite: rockSize <= 256, anisotropy: aniso });
  }
  let gpuManagerRef = null;
  const env = createEnvironment(scene, renderer, textures, settings, gpuProfile, {
    deferBiomeStrips: deferSecondaryBootAssets,
    onPmremBake: (tex) => tex && gpuManagerRef?.tagResource(tex, { owner: 'environment', scope: 'global' }),
  });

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
  });
  const { volumetricClouds, waterVfx, ringCollectVfx, waterPenetration, waterReflections, shipReflections } = subs;
  const { contactAo, gpuManager, staticShadows, bakedAoManager, postfx, precomputedGi, envParts } = subs;
  gpuManagerRef = gpuManager;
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
    sunLight: env.sunLight,
    syncAo: Mats.syncAoUniforms,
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
  return {
    renderer,
    scene,
    camera,
    orbitControls,
    textures,
    materials,
    reliefSharedScale,
    gpuProfile,
    gpuManager,
    skyUniforms: env.skyUniforms,
    oceanUniforms: env.oceanUniforms,
    oceanMat: env.oceanMat,
    sunLight: env.sunLight,
    hemiLight: env.hemiLight,
    updateBiome: env.updateBiome,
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
    hydrateCanyonPhotogrammetry,
    hydrateJunglePhotogrammetry,
    triggerRingCollect: ringCollectVfx.trigger,
    getCloudStats: volumetricClouds.getStats,
    getGiStats: precomputedGi.getStats,
    syncStaticShadows: staticShadows.syncSettings,
    setShadowDebug: staticShadows.setDebug,
    syncWaterReflections: waterReflections.syncSettings,
    setWaterReflDebug: waterReflections.setDebug,
    getWaterReflectionStats: waterReflections.getStats,
    syncShipReflections: shipReflections.syncSettings,
    setShipReflDebug: shipReflections.setDebug,
    getShipReflDebug: shipReflections.getDebugMode,
    getShipReflectionStats: shipReflections.getStats,
    getCloudDebug: volumetricClouds.getDebugMode,
    setWaterPenDebug: waterPenetration.setDebug,
    getWaterPenetrationStats: waterPenetration.getStats,
    getAaDebugMode: postfx.getAaDebugMode,
    getGpuProfile: () => gpuProfile,
    syncAoUniforms: (c) => Mats.syncAoUniforms(c),
    setAoDebug: (en) => Mats.syncAoUniforms(settings, Boolean(en)),
    getAoDebug: () => Mats.SHARED_AO_UNIFORMS.uAoDebug.value > 0.5,
    setExposurePulse: (d) => setPassU('uExposure', settings.exposure + d),
    setDesaturate: (a) => setPassU('uDesaturate', clamp(a, 0, 1)),
    hydrateDeferredEnv: (strip, part) => Boolean(env.hydrateHorizonStrips?.(strip, part)),
    setGiDebug: (m) => {
      precomputedGi.setDebugMode(m);
      Mats.syncGiMaterialDefines(scene, precomputedGi.getShaderMode());
    },
    applyInterpolatedTransforms: (args) =>
      applyInterpolatedTransforms({
        preset: settings?.preset || 'HIGH',
        smokeBrightness: settings?.smokeBrightness ?? 0.4,
        smokeOpacity: settings?.smokeOpacity ?? 1.0,
        syncEnemyDamageVisuals,
        updateGRingAnimations,
        ...args,
      }),
    applySettings: (c = settings, { rebuildTarget = false } = {}) => {
      if (c?.preset) {
        bakedAoManager?.setMaxUploadsPerFrame?.(resolveAoUploadBudget(c.preset));
        boundArwing?.setQualityPreset?.(c.preset);
      }
      return applyGraphicSettings({ ...baseSettingsOpts, settings: c, rebuildTarget });
    },
    applyDynamicResScale: (s) => {
      settings.resScale = s;
      postfx.setDynamicScale?.(s);
      syncPostfxAa(postfx, settings);
    },
    setFogNear: (n) => {
      if (scene.fog) scene.fog.near = n;
    },
    setCloudDebug: (m) => {
      volumetricClouds.setDebugMode(clampMode3(m));
      volumetricClouds.setDebugSplitPx(postfx.getInternalSize().width * 0.5);
    },
    setWaterDebugMode: (m) => {
      waterReflections.setDebug(m === 1);
      waterPenetration.setDebug(m === 2);
    },
    getWaterDebugMode: () => (waterReflections.getStats().debug ? 1 : waterPenetration.getStats().debug ? 2 : 0),
    setAaDebugMode: (m) => {
      const [v, hw] = [clampMode3(m), postfx.getInternalSize().width * 0.5];
      postfx.setAaDebugMode(v);
      Mats.syncSpecularAaUniforms(settings, v, hw);
      volumetricClouds.setDebugSplitPx(hw);
    },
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
      const useLite = settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE';
      const onLoad = (tex) => gpuManager?.tagResource?.(tex, { owner: 'arwing', scope: 'global' });
      Tex.hydrateArwingMechanicalPbr(textures, arwing, { useLite, anisotropy: aniso, onLoad });
      return Tex.hydrateArwingBakedAoAtlas(textures, arwing, { onLoad });
    },
    bindS1EnemiesBakedAo: (enemyMats) => bakedAoManager.registerEnemyMaterials(1, enemyMats),
    bindS2EnemiesBakedAo: (enemyMats) => bakedAoManager.registerEnemyMaterials(2, enemyMats),
    bindS3EnemiesBakedAo: (enemyMats) => bakedAoManager.registerEnemyMaterials(3, enemyMats),
    syncBakedAoSector: (level, forceSync = false, renderDtSec = 0) => {
      bakedAoManager.setActiveSector(level);
      const committed = bakedAoManager.stepUploads(forceSync ? Infinity : undefined, { instant: forceSync });
      if (forceSync) bakedAoManager.completeBlends();
      else if (renderDtSec > 0) bakedAoManager.stepBlend(renderDtSec);
      return committed;
    },
    whenBakedAoReady: (opts) => bakedAoManager.whenReady(opts),
    getBakedAoSectorStats: () => bakedAoManager.getStats(),
    setBakedAoUploadBudget: (n) => bakedAoManager.setMaxUploadsPerFrame(n),
    hydrateDeferredTextures: () =>
      Tex.hydrateDeferredTextures(textures)
        ? (Mats.rebindSector3MaterialTextures(materials, textures), true)
        : false,
    hydrateDeferredTextureStep: () => {
      const r = Tex.hydrateDeferredTextureStep(textures);
      if (r.hydrated && r.done) Mats.rebindSector3MaterialTextures(materials, textures);
      return r;
    },
  };
}
