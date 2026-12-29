// @ts-check
import { isCoarsePointer } from '../core/device.js';
import { probeWebGLGpuProfile, resolveAnisotropyForProfile } from '../core/gpuProfile.js';
import { resolveProceduralTextureSize, resolveRockTextureSize } from '../core/gpuBudgets.js';
import * as Tex from './textures.js';
import { loadPrebakedProceduralTextures } from './proceduralTexturePrebake.js';
import { resolvePrefetchProcTexSize } from './proceduralTextureSpecs.js';
import * as Mats from './materials.js';
import { clearParallaxAtlas } from './parallaxState.js';
import { resolveGiShaderMode } from './giSystem.js';
import {
  beginWarmupSpan,
  isWarmupTelemetryEnabled,
  recordWarmupEvent,
  setWarmupReadiness,
} from '../core/warmupTelemetry.js';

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

const SECTOR_PHOTO_SPECS = Object.freeze({
  1: Object.freeze([
    {
      prefix: 'rock_s1',
      texKeys: ['rockS1AlbedoMap', 'rockS1NormalMap', 'rockS1OrmhMap', 'rockS1HeightMap'],
      hydrate: Tex.hydratePhotogrammetryRockTextures,
      fb: 'rock',
    },
    {
      prefix: 'rock_s1_dark',
      texKeys: ['rockS1DarkAlbedoMap', 'rockS1DarkNormalMap', 'rockS1DarkOrmhMap', 'rockS1DarkHeightMap'],
      hydrate: Tex.hydratePhotogrammetryRockDarkTextures,
      fb: 'rock',
    },
    {
      prefix: 'oilrig_s1',
      texKeys: ['oilRigS1AlbedoMap', 'oilRigS1NormalMap', 'oilRigS1OrmhMap', 'oilRigS1HeightMap'],
      matKeys: ['oilRigMat', 'radarBastionMat', 'canyonBridgeStoneMat'],
      hydrate: Tex.hydratePhotogrammetryOilRigTextures,
      fb: 'armor',
    },
  ]),
  2: Object.freeze([
    {
      prefix: 'rock_s2',
      texKeys: ['rockS2AlbedoMap', 'rockS2NormalMap', 'rockS2OrmhMap', 'rockS2HeightMap'],
      hydrate: Tex.hydratePhotogrammetryCanyonTextures,
      fb: 'rock',
    },
    {
      prefix: 'bridge_s2',
      texKeys: ['bridgeS2AlbedoMap', 'bridgeS2NormalMap', 'bridgeS2OrmhMap', 'bridgeS2HeightMap'],
      hydrate: Tex.hydratePhotogrammetryBridgeStoneTextures,
      fb: 'armor',
    },
  ]),
  3: Object.freeze([
    {
      prefix: 'bark_s3',
      texKeys: ['barkS3AlbedoMap', 'barkS3NormalMap', 'barkS3OrmhMap', 'barkS3HeightMap'],
      hydrate: Tex.hydratePhotogrammetryBarkTextures,
      fb: 'bark',
    },
    {
      prefix: 'mossrock_s3',
      texKeys: ['mossRockS3AlbedoMap', 'mossRockS3NormalMap', 'mossRockS3OrmhMap', 'mossRockS3HeightMap'],
      hydrate: Tex.hydratePhotogrammetryMossRockTextures,
      fb: 'rock',
    },
    {
      prefix: 'tinroof_s3',
      texKeys: ['tinRoofS3AlbedoMap', 'tinRoofS3NormalMap', 'tinRoofS3OrmhMap', 'tinRoofS3HeightMap'],
      hydrate: Tex.hydratePhotogrammetryTinRoofTextures,
      fb: 'bark',
    },
    {
      prefix: 'wood_s3',
      texKeys: ['woodS3AlbedoMap', 'woodS3NormalMap', 'woodS3OrmhMap', 'woodS3HeightMap'],
      hydrate: Tex.hydratePhotogrammetryWoodTextures,
      fb: 'bark',
    },
    {
      prefix: 'foliage_s3',
      texKeys: ['foliageS3AtlasMap'],
      matKeys: ['jungleFoliageCardMat'],
      prefetchFiles: ['foliage_s3_atlas{sfx}.webp'],
      hydrate: Tex.hydratePhotogrammetryFoliageAtlas,
      fb: null,
    },
    {
      prefix: 'parallax_s3',
      texKeys: ['parallaxS3AtlasMap'],
      matKeys: [],
      prefetchFiles: ['parallax_s3_atlas{sfx}.webp'],
      hydrate: Tex.hydratePhotogrammetryParallaxAtlas,
      onDispose: () => clearParallaxAtlas(3),
      fb: null,
    },
    {
      prefix: 'waterfall_s3',
      texKeys: ['waterfallS3FxMap', 'gorgeS3BackdropMap'],
      matKeys: [],
      prefetchFiles: ['waterfall_s3_fx{sfx}.webp', 'gorge_s3_backdrop{sfx}.webp'],
      hydrate: Tex.hydratePhotogrammetryWaterfallAssets,
      onDispose: () => Tex.clearWaterfallAssets(),
      fb: null,
    },
  ]),
});

const PACK_FALLBACK_KEYS = Object.freeze({
  armor: ['armorMap', 'armorNormalMap', 'armorOrmhMap', 'armorRoughMap', 'armorHeightMap'],
  bark: ['barkMap', 'rockNormalMap', 'barkOrmhMap', 'barkOrmhMap', 'barkHeightMap'],
  rock: ['rockMap', 'rockNormalMap', 'rockOrmhMap', 'rockOrmhMap', 'rockHeightMap'],
});

function buildPackFallback(textures, kind) {
  const [m, n, o, r, h] = PACK_FALLBACK_KEYS[kind];
  const ao = textures[o] || textures[h] || null;
  return {
    map: textures[m] ?? null,
    normalMap: textures[n] ?? null,
    aoMap: ao,
    roughnessMap: textures[r] || ao,
    heightMap: textures[h] ?? null,
  };
}

const DEFAULT_PBR_PREFETCH_SUFFIXES = ['_albedo{sfx}.webp', '_normal{sfx}.webp', '_ormh-lite.webp'];
const normalizeSector = (v) => (v === 2 || v === 3 ? v : 1);

function resolvePackPrefetchUrls(spec, useLite) {
  const sfx = useLite ? '-lite' : '';
  const files = spec.prefetchFiles || DEFAULT_PBR_PREFETCH_SUFFIXES.map((rel) => `${spec.prefix}${rel}`);
  return files.map((f) => `assets/textures/${f.replace('{sfx}', sfx)}`);
}

/**
 * Creates per-sector photogrammetry hydrators with staggered `scheduleApply` queueing and look-ahead prefetch.
 * @param {any} textures
 * @param {any} materials
 * @param {number} rockSize
 * @param {number} aniso
 * @param {number} [initialSector=1]
 * @param {number} [maxAppliesPerFrame=2]
 * @param {Record<number, ReadonlyArray<any>>} [specsBySector=SECTOR_PHOTO_SPECS]
 */
export function createPhotogrammetryHydrators(
  textures,
  materials,
  rockSize,
  aniso,
  initialSector = 1,
  maxAppliesPerFrame = 2,
  specsBySector = SECTOR_PHOTO_SPECS
) {
  const pOpts = { useLite: rockSize <= 256, anisotropy: aniso };
  let uploadBudget = maxAppliesPerFrame;
  let activeSector = normalizeSector(initialSector);
  let sectorGen = 0;
  let onAssetHydrated = null;
  const hydrated = { 1: false, 2: false, 3: false };
  const prefetchedSectors = new Set();
  /** @type {Array<{ gen: number, applyFn: () => void, disposeFn?: (() => void) | null }>} */
  const pendingApplies = [];
  const photoState = {
    activeSector,
    expectedPacks: 0,
    loadedPacks: 0,
    failedPacks: 0,
    ready: false,
  };
  const getPhotogrammetryStats = () => ({
    ...photoState,
    pendingApplies: pendingApplies.length,
    settled:
      photoState.loadedPacks + photoState.failedPacks >= photoState.expectedPacks && pendingApplies.length === 0,
    ready: photoState.loadedPacks >= photoState.expectedPacks && pendingApplies.length === 0,
  });
  const setPhotoUploadBudget = (n) => {
    if (Number.isFinite(n) && n >= 0) uploadBudget = Math.floor(n);
  };
  const syncPhoto = () => {
    if (!isWarmupTelemetryEnabled()) return;
    setWarmupReadiness('photo', getPhotogrammetryStats());
  };
  const clearPendingApplies = () => {
    while (pendingApplies.length > 0) pendingApplies.pop()?.disposeFn?.();
  };
  const scheduleApply = (gen, instant, applyFn, disposeFn = null) => {
    if (typeof applyFn !== 'function') return;
    if (gen !== sectorGen) {
      disposeFn?.();
      return;
    }
    if (instant) {
      applyFn();
      onAssetHydrated?.();
    } else {
      pendingApplies.push({ gen, applyFn, disposeFn });
      syncPhoto();
    }
  };
  const stepPhotoUploads = (budget = uploadBudget) => {
    if (!pendingApplies.length) return 0;
    const limit = budget === Infinity ? Infinity : Math.max(0, budget | 0);
    let applied = 0;
    while (pendingApplies.length > 0 && applied < limit) {
      const item = pendingApplies.shift();
      if (!item) continue;
      if (item.gen !== sectorGen) {
        item.disposeFn?.();
        continue;
      }
      item.applyFn();
      applied++;
    }
    if (applied > 0) {
      syncPhoto();
      onAssetHydrated?.();
    }
    return applied;
  };
  const hydrateSectorPacks = (sector, instant = false) => {
    const specs = specsBySector[sector];
    if (!specs || hydrated[sector]) return false;
    hydrated[sector] = true;
    const gen = sectorGen;
    const opts = {
      ...pOpts,
      isStale: () => sectorGen !== gen,
      scheduleApply: (fn, disposeFn) => scheduleApply(gen, instant, fn, disposeFn),
    };
    Object.assign(photoState, {
      activeSector: sector,
      expectedPacks: specs.length,
      loadedPacks: 0,
      failedPacks: 0,
    });
    syncPhoto();
    recordWarmupEvent('photogrammetry', 'sectorHydrateStart', undefined, undefined, {
      sector,
      expectedPacks: specs.length,
    });
    for (const s of specs) {
      const endPack = beginWarmupSpan('photogrammetry', 'packDone', { sector, prefix: s.prefix });
      Promise.resolve(s.hydrate(textures, materials, opts))
        .catch(
          (err) => (console.warn('[textures] Sector pack hydration error:', s.prefix, err?.message || err), false)
        )
        .then((ok) => {
          if (sectorGen === gen) {
            photoState[ok ? 'loadedPacks' : 'failedPacks']++;
            syncPhoto();
            if (ok && pendingApplies.length === 0) onAssetHydrated?.();
          }
          endPack({ ok: Boolean(ok) });
        });
    }
    return true;
  };
  const disposeSectorPacks = (sector) => {
    const specs = specsBySector[sector];
    if (!specs || !hydrated[sector]) return false;
    for (const s of specs) {
      s.onDispose?.();
      Tex.disposePhotogrammetryPack(textures, materials, {
        prefix: s.prefix,
        texKeys: s.texKeys,
        matKeys: s.matKeys || null,
        fallback: s.fb ? buildPackFallback(textures, s.fb) : null,
      });
    }
    hydrated[sector] = false;
    return true;
  };
  hydrateSectorPacks(activeSector);
  const syncSectorPhotogrammetry = (level, instant = false) => {
    const target = specsBySector[level] ? level : 1;
    if (target !== activeSector) {
      activeSector = target;
      sectorGen += 1;
      clearPendingApplies();
    }
    let changed = false;
    for (const sec of [1, 2, 3]) {
      if (sec !== target && disposeSectorPacks(sec)) changed = true;
    }
    if (hydrateSectorPacks(target, Boolean(instant))) changed = true;
    if (instant) stepPhotoUploads(Infinity);
    return changed;
  };
  const prefetchSectorPhotogrammetry = (level) => {
    const specs = specsBySector[level];
    if (!specs || prefetchedSectors.has(level) || hydrated[level]) return false;
    prefetchedSectors.add(level);
    if (typeof fetch !== 'function') return true;
    for (const s of specs) {
      for (const url of resolvePackPrefetchUrls(s, pOpts.useLite)) {
        try {
          Promise.resolve(fetch(url)).catch(() => {});
        } catch {}
      }
    }
    return true;
  };
  return {
    syncSectorPhotogrammetry,
    prefetchSectorPhotogrammetry,
    stepPhotoUploads,
    setPhotoUploadBudget,
    getPhotogrammetryStats,
    hydrateCanyonPhotogrammetry: () => (activeSector === 2 ? hydrateSectorPacks(2) : false),
    hydrateJunglePhotogrammetry: () => (activeSector === 3 ? hydrateSectorPacks(3) : false),
    setAnisotropy: (next) => {
      pOpts.anisotropy = next;
    },
    setOnAssetHydrated: (fn) => {
      onAssetHydrated = typeof fn === 'function' ? fn : null;
    },
    setUseLite: (next) => {
      const want = Boolean(next);
      if (pOpts.useLite === want) return false;
      pOpts.useLite = want;
      sectorGen += 1;
      clearPendingApplies();
      if (hydrated[activeSector]) {
        disposeSectorPacks(activeSector);
        hydrateSectorPacks(activeSector);
      }
      return true;
    },
  };
}

/**
 * Preloads pre-baked procedural `.ibtx` texture packs during boot (`wave 1` only by default, or `wave 1 + 2`
 * in `instantMode` with a 1200 ms timeout). Returns `null` when unavailable so runtime synthesis takes over.
 * @param {boolean} instantMode - True when booting directly into Sector 3 / instant replay showcase.
 * @param {import('../core/types.js').WindowExtended} [win=globalThis.window]
 * @returns {Promise<Record<string, any> | null>}
 */
export async function loadBootPrebakedTextures(instantMode, win = globalThis.window) {
  const procTexSize = resolvePrefetchProcTexSize(win);
  if (!instantMode) return loadPrebakedProceduralTextures({ size: procTexSize, wave: 1, timeoutMs: 200 });
  const [w1, w2] = await Promise.all([
    loadPrebakedProceduralTextures({ size: procTexSize, wave: 1, timeoutMs: 1200 }),
    loadPrebakedProceduralTextures({ size: procTexSize, wave: 2, timeoutMs: 1200 }),
  ]);
  return w1 || w2 ? { ...w1, ...w2, _prebakedSize: procTexSize } : null;
}

/**
 * Initializes the WebGL2 GPU profile, procedural & photogrammetry texture pipelines, PBR material library,
 * and Sector 1/2/3 hydration/anisotropy controllers.
 * @param {import('three').WebGLRenderer} renderer
 * @param {import('../core/types.js').Settings & Record<string, any>} settings
 * @param {Record<string, any>} cfg
 * @param {boolean} deferSecondaryBootAssets - Defers Sector 3 procedural textures and triggers background wave-2 `.ibtx` prefetch.
 * @returns {{
 *   gpuProfile: import('../core/types.js').GpuProfile,
 *   textures: import('../core/types.js').TextureRegistry,
 *   materials: import('../core/types.js').MaterialLibrary,
 *   reliefSharedScale: { value: number },
 *   syncSectorPhotogrammetry: (level: number, instant?: boolean) => boolean,
 *   prefetchSectorPhotogrammetry: (level: number) => boolean,
 *   stepPhotoUploads: (budget?: number) => number,
 *   setPhotoUploadBudget: (n: number) => void,
 *   getPhotogrammetryStats: () => Record<string, any>,
 *   setOnAssetHydrated: (fn: (() => void) | null) => void,
 *   hydrateCanyonPhotogrammetry: () => boolean,
 *   hydrateJunglePhotogrammetry: () => boolean,
 *   bindArwingPbrAndAo: (arwing: any, gpuManager?: any) => Promise<boolean>,
 *   syncAnisotropy: (nextSettings: import('../core/types.js').Settings) => boolean,
 *   hydrateDeferredTextures: () => boolean,
 *   hydrateDeferredTextureStep: () => { hydrated: boolean, done: boolean },
 * }}
 */
export function initGraphicsAssets(renderer, settings, cfg, deferSecondaryBootAssets) {
  const gpuProfile = probeWebGLGpuProfile(/** @type {WebGL2RenderingContext} */ (renderer.getContext()));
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
  const initialSector = normalizeSector(cfg.initialSector);
  const maxAppliesPerFrame = settings?.preset === 'MOBILE' ? 1 : 2;
  const {
    syncSectorPhotogrammetry,
    prefetchSectorPhotogrammetry,
    stepPhotoUploads,
    setPhotoUploadBudget,
    getPhotogrammetryStats,
    hydrateCanyonPhotogrammetry,
    hydrateJunglePhotogrammetry,
    setAnisotropy,
    setUseLite,
    setOnAssetHydrated,
  } = createPhotogrammetryHydrators(textures, materials, rockSize, activeAniso, initialSector, maxAppliesPerFrame);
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
    const tierChanged = setUseLite(resolveRockTextureSize(nextSettings, gpuProfile, isCoarse) <= 256);
    const next = resolveAnisotropyForProfile(gpuProfile, maxAniso, nextSettings?.preset);
    if (next === activeAniso) return tierChanged;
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
    syncSectorPhotogrammetry,
    prefetchSectorPhotogrammetry,
    stepPhotoUploads,
    setPhotoUploadBudget,
    getPhotogrammetryStats,
    setOnAssetHydrated,
    hydrateCanyonPhotogrammetry,
    hydrateJunglePhotogrammetry,
    bindArwingPbrAndAo,
    syncAnisotropy,
    hydrateDeferredTextures,
    hydrateDeferredTextureStep,
  };
}

const yieldStep = (ms) => {
  // sleep-allow: frame-yield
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
  (slice ? arenas.enemyPoolList.slice(slice[0], slice[1]) : arenas.enemyPoolList).forEach((p) => {
    const seenVars = new Set();
    for (let i = 0; i < (p.slots?.length || 0); i++) {
      const sl = p.slots[i];
      const v = sl?.variant ?? 0;
      if (!sl?.mesh || seenVars.has(v)) continue;
      seenVars.add(v);
      onObj(sl.mesh);
    }
  });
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
    onAny(envParts.getLazyCompileTargets?.() || []);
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
    onObj(list?.gorgeBackdrop);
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

/**
 * Creates synchronous (`renderer.compile`) and time-sliced asynchronous (`KHR_parallel_shader_compile` or
 * frame-budgeted) shader precompilers targeting the HDR main render target to prevent first-frame pipeline stalls.
 * @param {import('three').WebGLRenderer} renderer
 * @param {import('three').Scene} scene
 * @param {import('three').Camera} camera
 * @param {{ getHdrRenderTarget?: () => import('three').WebGLRenderTarget | null } | null | undefined} postfx
 * @param {Record<string, any>} envParts - Environment renderable references (`skyDome`, `oceanMesh`, `waterVfx`, `vistaRings`, etc.).
 * @returns {{
 *   precompileSceneShaders: (spec: Record<string, any>) => void,
 *   precompileSceneShadersAsync: (spec: Record<string, any>, opts?: {
 *     batchSize?: number,
 *     yieldMs?: number,
 *     syncBudgetMs?: number,
 *     maxItemsPerSlice?: number,
 *     expandLeaves?: boolean,
 *     nowFn?: () => number,
 *   }) => Promise<void>,
 * }}
 */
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
    let slices = 0;
    for (let i = 0; i < targets.length;) {
      slices++;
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
    return slices;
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
    const programsBefore = renderer.info?.programs?.length ?? 0;
    const endPre = beginWarmupSpan('wave2', 'precompileAsync', { programsBefore });
    let slices = 0;
    try {
      const hasPar =
        typeof renderer.compileAsync === 'function' &&
        renderer.getContext?.()?.getExtension?.('KHR_parallel_shader_compile');
      if (!hasPar) {
        slices = await precompileTargetsSyncBudget(targets, syncBudgetMs, yieldMs, nowFn, maxItemsPerSlice);
        return;
      }
      for (let i = 0; i < targets.length; i += batchSize) {
        slices++;
        const slice = targets.slice(i, i + batchSize);
        await Promise.all(
          withHdrCompileTarget(() => slice.map((obj) => renderer.compileAsync(obj, camera, scene)))
        );
        if (yieldMs > 0 && i + batchSize < targets.length) await yieldStep(yieldMs);
      }
    } finally {
      const programsAfter = renderer.info?.programs?.length ?? 0;
      endPre({ programsAfter, deltaPrograms: programsAfter - programsBefore, slices });
    }
  }

  return { precompileSceneShaders, precompileSceneShadersAsync };
}
