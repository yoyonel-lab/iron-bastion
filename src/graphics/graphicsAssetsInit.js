// @ts-check
import { isCoarsePointer } from '../core/device.js';
import { probeWebGLGpuProfile, resolveAnisotropyForProfile } from '../core/gpuProfile.js';
import { resolveProceduralTextureSize, resolveRockTextureSize } from '../core/gpuBudgets.js';
import * as Tex from './textures.js';
import { loadPrebakedProceduralTextures } from './proceduralTexturePrebake.js';
import { resolvePrefetchProcTexSize } from './proceduralTextureSpecs.js';
import * as Mats from './materials.js';
import { resolveGiShaderMode } from './giSystem.js';

const PBR_ANISO_SLOTS = ['map', 'normalMap', 'aoMap', 'roughnessMap'];

function syncMaterialPbrAnisotropy(materials, aniso) {
  if (!materials) return;
  for (const mat of Object.values(materials)) {
    if (!mat) continue;
    for (const slot of PBR_ANISO_SLOTS) {
      const tex = mat[slot];
      if (!tex?.isTexture || tex.userData?.bakedAo || tex.name?.endsWith('_ao') || tex.anisotropy === aniso)
        continue;
      tex.anisotropy = aniso;
      tex.needsUpdate = true;
    }
  }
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
  return {
    hydrateCanyonPhotogrammetry,
    hydrateJunglePhotogrammetry,
    setAnisotropy: (next) => {
      pOpts.anisotropy = next;
    },
  };
}

export async function loadBootPrebakedTextures(instantMode, win = globalThis.window) {
  const procTexSize = resolvePrefetchProcTexSize(win);
  if (!instantMode) return loadPrebakedProceduralTextures({ size: procTexSize, wave: 1, timeoutMs: 200 });
  const [w1, w2] = await Promise.all([
    loadPrebakedProceduralTextures({ size: procTexSize, wave: 1, timeoutMs: 1200 }),
    loadPrebakedProceduralTextures({ size: procTexSize, wave: 2, timeoutMs: 1200 }),
  ]);
  return w1 || w2 ? { ...w1, ...w2, _prebakedSize: procTexSize } : null;
}

export function initGraphicsAssets(renderer, settings, cfg, deferSecondaryBootAssets) {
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
  let activeAniso = resolveAnisotropyForProfile(gpuProfile, maxAniso, settings?.preset);
  Tex.applyTextureAnisotropy(textures, activeAniso);

  const reliefSharedScale = { value: settings.pomMode === 0 ? 0.0 : Mats.DEFAULT_POM_SCALE };
  Mats.syncAoUniforms(settings, false);
  Mats.syncSpecularAaUniforms(settings);
  Mats.setActiveGiShaderMode(resolveGiShaderMode(settings.giMode ?? 2, settings.giQuality ?? 2, 0));
  const materials = Mats.createMaterialLibrary(textures, reliefSharedScale);
  const { hydrateCanyonPhotogrammetry, hydrateJunglePhotogrammetry, setAnisotropy } =
    createPhotogrammetryHydrators(textures, materials, rockSize, activeAniso, deferSecondaryBootAssets);
  if (cfg.gringMats) {
    Tex.hydrateGRingPbrTextures(textures, cfg.gringMats, {
      useLite: rockSize <= 256,
      anisotropy: activeAniso,
    });
  }

  const bindArwingPbrAndAo = (arwing, gpuManager) => {
    const useLite = settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE';
    const onLoad = (tex) => gpuManager?.tagResource?.(tex, { owner: 'arwing', scope: 'global' });
    Tex.hydrateArwingMechanicalPbr(textures, arwing, { useLite, anisotropy: activeAniso, onLoad });
    return Tex.hydrateArwingBakedAoAtlas(textures, arwing, { onLoad });
  };
  const syncAnisotropy = (nextSettings) => {
    const next = resolveAnisotropyForProfile(gpuProfile, maxAniso, nextSettings?.preset);
    if (next === activeAniso) return false;
    activeAniso = next;
    setAnisotropy(next);
    Tex.applyTextureAnisotropy(textures, next);
    syncMaterialPbrAnisotropy(materials, next);
    return true;
  };
  const hydrateDeferredTextures = () =>
    Tex.hydrateDeferredTextures(textures)
      ? (Mats.rebindSector3MaterialTextures(materials, textures), true)
      : false;
  const hydrateDeferredTextureStep = () => {
    const r = Tex.hydrateDeferredTextureStep(textures);
    if (r.hydrated && r.done) Mats.rebindSector3MaterialTextures(materials, textures);
    return r;
  };

  return {
    gpuProfile,
    textures,
    materials,
    reliefSharedScale,
    hydrateCanyonPhotogrammetry,
    hydrateJunglePhotogrammetry,
    bindArwingPbrAndAo,
    syncAnisotropy,
    hydrateDeferredTextures,
    hydrateDeferredTextureStep,
  };
}

const yieldStep = (ms) => {
  if (ms <= 1 || typeof requestAnimationFrame !== 'function') return new Promise((r) => setTimeout(r, ms));
  return new Promise(
    /** @param {(v?: unknown) => void} res */ (res) => {
      let n = ms >= 30 ? 2 : 1;
      const step = () => (--n <= 0 ? res() : requestAnimationFrame(step));
      requestAnimationFrame(step);
    }
  );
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

export function createShaderPrecompilers(renderer, scene, camera, postfx, envParts) {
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
