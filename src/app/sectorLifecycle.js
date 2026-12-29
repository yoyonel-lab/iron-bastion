// @ts-check
import * as THREE from 'three';

import { ARWING_SCALE } from '../core/worldSpecs.js';
import { SHIP_HITBOX_PARTS } from '../physics/entityHitboxes.js';
import { clearPrecomputedAoUv2Map, loadPrecomputedAoUv2 } from '../graphics/aoUv2Binary.js';
import { clearPrecomputedAoBentMap, loadPrecomputedAoBent } from '../graphics/aoBentBinary.js';
import { stripUnusedBasicAttributes } from '../graphics/gpuResourceManager.js';
import { freezeStaticSubtree } from '../graphics/sceneVisualSystems.js';
import { createArwingRig } from '../entities/ArwingRig.js';
import { createWorldArenas } from '../entities/worldArenas.js';
import { syncEnemyDamageVisuals } from '../entities/enemyDebris.js';
import {
  SECTOR_MANIFEST,
  resolveSectorEntitySpec,
  createSpeedLines,
  getAllLevels,
  getGRingMaterials,
  updateGRingAnimations,
} from './sectorEntitiesRegistry.js';
import { beginWarmupSpan, setWarmupReadiness } from '../core/warmupTelemetry.js';

/** Re-exported sector entity manifest, AO loaders, geometry helpers, and VFX updaters. */
export {
  SECTOR_MANIFEST,
  getGRingMaterials,
  loadPrecomputedAoBent,
  loadPrecomputedAoUv2,
  stripUnusedBasicAttributes,
  syncEnemyDamageVisuals,
  updateGRingAnimations,
};

/** Initial Arwing spawn elevation above the corridor floor (m). */
const ARWING_SPAWN_Y = 6.5;
/** Delay before warming up replay recorder, telemetry, and audio buffers post-boot (ms). */
const PREWARM_DELAY_MS = 40;
/** Delay before loading the lazy replay-cloud module post-boot (ms). */
const CLOUD_PRELOAD_DELAY_MS = 1200;
/** Delay before starting wave-2 sector hydration and shader precompilation (ms). */
const PRECOMPILE_START_DELAY_MS = 160;
/** Sync compile time-slice budget per yield on mobile (ms). */
const PRECOMPILE_BUDGET_MOBILE_MS = 2.5;
/** Sync compile time-slice budget per yield on desktop (ms). */
const PRECOMPILE_BUDGET_DESKTOP_MS = 4;
/** Shader batch size per precompilation slice. */
const PRECOMPILE_BATCH_SIZE = 4;

const SCENERY_META_KEYS = Object.freeze([
  'instancedMeshes',
  'shadowBatches',
  'syncInstances',
  'getLodStats',
  'bossBackdrop',
  'gorgeBackdrop',
  'waterfallRig',
]);

/**
 * Tags all scenery meshes, instanced meshes, and boss backdrop under `owner`/`scope` in `gpuManager`.
 *
 * @param {any} gm GPU resource manager instance (nullable).
 * @param {any} list Scenery array with optional `bossBackdrop` and `instancedMeshes` properties.
 * @param {string} owner Resource owner identifier.
 * @param {string} scope Resource scope identifier.
 */
export function tagSceneryOwner(gm, list, owner, scope) {
  if (!gm || !list) return;
  if (list.bossBackdrop) gm.tagResource(list.bossBackdrop, { owner, scope });
  if (list.gorgeBackdrop) gm.tagResource(list.gorgeBackdrop, { owner, scope });
  for (let i = 0; i < list.length; i++) if (list[i]?.mesh) gm.tagResource(list[i].mesh, { owner, scope });
  list.instancedMeshes?.forEach((m) => gm.tagResource(m, { owner, scope }));
}

/**
 * Copies built scenery items and metadata properties into `target`, tags GPU resources,
 * strips unused basic geometry attributes, and hides meshes until scrolled into view.
 *
 * @param {any} target Destination mutable scenery list array.
 * @param {any} built Newly spawned scenery array with metadata properties.
 * @param {any} gm GPU resource manager instance (nullable).
 * @param {string} owner Resource owner identifier.
 * @param {string} scope Resource scope identifier.
 */
export function finalizeScenery(target, built, gm, owner, scope, freezeFn = null) {
  target.length = 0;
  for (let i = 0; i < built.length; i++) target.push(built[i]);
  for (const k of SCENERY_META_KEYS) if (built[k]) target[k] = built[k];
  tagSceneryOwner(gm, target, owner, scope);
  freezeSceneryMatrices(target, freezeFn);
}

function prepFrozen(obj, hide, strip, freeze) {
  if (!obj) return;
  if (hide) {
    obj.visible = false;
    if (strip) stripUnusedBasicAttributes(obj);
  }
  freeze(obj);
}

function freezeSceneryMatrices(target, freezeFn = null, hideItems = true) {
  const freeze = typeof freezeFn === 'function' ? freezeFn : freezeStaticSubtree;
  prepFrozen(target.bossBackdrop, hideItems, true, freeze);
  prepFrozen(target.gorgeBackdrop, hideItems, false, freeze);
  for (const item of target) {
    const m = item?.mesh;
    if (!m) continue;
    if (hideItems) {
      m.visible = false;
      stripUnusedBasicAttributes(m);
    }
    if (!m.visible) m.matrixWorldAutoUpdate = false;
  }
  target.instancedMeshes?.forEach((m) => {
    m.matrixAutoUpdate = false;
    prepFrozen(m, hideItems, false, freeze);
  });
}

/**
 * Hides a boss rig root, tags it in `gpuManager`, and mounts it onto the Three.js scene.
 *
 * @param {THREE.Scene} scene Target Three.js scene.
 * @param {any} gm GPU resource manager instance (nullable).
 * @param {any} bossObj Boss rig object containing `root`.
 * @param {string} owner Resource owner identifier.
 * @param {string} scope Resource scope identifier.
 * @returns {any} The mounted `bossObj`.
 */
export function addBoss(scene, gm, bossObj, owner, scope) {
  bossObj.root.visible = false;
  gm?.tagResource(bossObj.root, { owner, scope });
  scene.add(bossObj.root);
  return bossObj;
}

/**
 * Instantiates the player Arwing rig, all three sector bosses, Sector 01 scenery, speed lines,
 * and enemy/projectile arenas, plus lazy S2/S3 hydration helpers (`hydrateSector`, `ensureAllSectorsHydrated`).
 *
 * @param {Record<string, any>} gfx Initialized graphics engine subsystems.
 * @param {boolean} [deferSectors] When `true`, defers S2/S3 scenery, pools, and registrations until needed.
 * @param {string} [preset] Graphics preset name passed to `createArwingRig`.
 * @param {number} [initialSector] Direct-boot target sector (`1 | 2 | 3`) hydrated eagerly when `deferSectors` is true.
 * @returns {Record<string, any>} World entity handles and sector hydration methods.
 */
export function buildWorldEntities(gfx, deferSectors = false, preset = 'HIGH', initialSector = 1) {
  const { scene, textures, materials, oceanMat, gpuManager: gm } = gfx;
  const { staticShadows, precomputedGi, waterReflections, shipReflections } = gfx;
  /** @type {any} */
  const arwing = createArwingRig(textures, { preset });
  arwing.shipRoot.scale.setScalar(ARWING_SCALE);
  arwing.hitboxParts = SHIP_HITBOX_PARTS;
  gm?.tagResource(arwing.shipRoot, { owner: 'arwing', scope: 'global' });
  scene.add(arwing.shipRoot);
  arwing.shipRoot.position.set(0, ARWING_SPAWN_Y, 0);

  const [s1, s2, s3] = [SECTOR_MANIFEST[1], SECTOR_MANIFEST[2], SECTOR_MANIFEST[3]];
  const [boss, canyonBoss, boaBoss] = [s1, s2, s3].map((s) =>
    addBoss(scene, gm, s.createBoss(materials), s.bossOwner, s.scope)
  );

  const worldPropsGroup = new THREE.Group();
  scene.add(worldPropsGroup);
  const sceneryList = s1.spawnScenery(worldPropsGroup, materials);
  /** @type {any} */
  const canyonSceneryList = [];
  /** @type {any} */
  const jungleSceneryList = [];
  /** @type {Record<number, any>} */
  const extraSceneryLists = {};
  /** @type {Record<number, any>} */
  const listsByLevel = { 1: sceneryList, 2: canyonSceneryList, 3: jungleSceneryList };

  tagSceneryOwner(gm, sceneryList, s1.owner, s1.scope);
  freezeSceneryMatrices(sceneryList, gfx.freezeStaticSubtree, false);
  staticShadows?.registerSectorCasters?.(s1.buildShadowRegistration(sceneryList, boss, oceanMat));
  waterReflections?.registerArwingProxy?.(arwing);
  shipReflections?.bindArwing?.(arwing);
  gfx.bindArwingBakedAo?.(arwing);
  waterReflections?.registerSectorProxies?.(s1.buildReflectionRegistration(sceneryList, oceanMat));
  precomputedGi?.registerSector?.({ level: 1, sceneryList, floorY: s1.floorY });

  const speedLines = createSpeedLines(scene);
  const dynamicGroup = new THREE.Group();
  gm?.tagResource(dynamicGroup, { owner: 'arenas', scope: 'global' });
  scene.add(dynamicGroup);
  const arenas = createWorldArenas(dynamicGroup, textures, { deferSectors });
  s1.bindEnemyAo(gfx, s1.getEnemyAoMaterials(textures));

  /** @type {Record<string, boolean>} */
  const done = { s2: false, s2r: false, s3: false, s3r: false };
  /** @type {Record<number, number>} */
  const customGen = {};
  /** @type {((lvl: number) => void) | null} */
  let onSceneryBuilt = null;
  const collectGeos = (roots, out) => {
    for (const r of roots) {
      r?.traverse?.((o) => {
        if (o?.geometry) out.add(o.geometry);
      });
    }
  };
  const rootsOf = (snap) =>
    [
      snap.bossBackdrop,
      snap.gorgeBackdrop,
      ...(snap.instancedMeshes || []),
      ...snap.items.map((i) => i?.mesh),
    ].filter(Boolean);
  const detachAndDisposeOldScenery = (oldSnap, liveGeos) => {
    const oldGeos = new Set();
    const roots = rootsOf(oldSnap);
    collectGeos(roots, oldGeos);
    for (const r of roots) r.parent?.remove(r);
    oldSnap.instancedMeshes?.forEach((m) => m?.dispose?.());
    for (const g of oldGeos) {
      if (!liveGeos.has(g) && !g.userData?.aoEntityId) g.dispose?.();
    }
  };
  const snapList = (l) => ({
    bossBackdrop: l.bossBackdrop || null,
    gorgeBackdrop: l.gorgeBackdrop || null,
    instancedMeshes: l.instancedMeshes ? [...l.instancedMeshes] : null,
    items: [...l],
  });
  const spawnSec = (/** @type {number} */ lvl, forceRebuild = false) => {
    const spec = resolveSectorEntitySpec(lvl);
    if (!spec) return false;
    if (!forceRebuild && (!spec.lazy || done[spec.key])) return false;
    done[spec.key] = true;
    spec.hydrateTextures?.(gfx);
    spec.bindEnemyAo(gfx, spec.getEnemyAoMaterials(textures));
    if (!listsByLevel[lvl]) {
      listsByLevel[lvl] = [];
      if (lvl >= 4) extraSceneryLists[lvl] = listsByLevel[lvl];
    }
    const target = listsByLevel[lvl];
    const oldSnap = forceRebuild ? snapList(target) : null;
    const built = spec.spawnScenery(worldPropsGroup, materials, oceanMat, gm);
    if (oldSnap) {
      const liveGeos = new Set();
      collectGeos(rootsOf(snapList(built)), liveGeos);
      detachAndDisposeOldScenery(oldSnap, liveGeos);
      target.length = 0;
      target.bossBackdrop = target.gorgeBackdrop = target.instancedMeshes = target.syncInstances = null;
    }
    finalizeScenery(target, built, gm, spec.owner, spec.scope, gfx.freezeStaticSubtree);
    const gen = (customGen[lvl] = (customGen[lvl] || 0) + 1);
    spec.spawnCustomProps?.(target, worldPropsGroup, null, gm, () => customGen[lvl] === gen);
    gfx.markStaticSubtreeDirty?.(worldPropsGroup);
    onSceneryBuilt?.(lvl);
    return true;
  };
  const regSec = (/** @type {number} */ lvl, forceRebuild = false) => {
    const spec = resolveSectorEntitySpec(lvl);
    const regKey = spec ? `${spec.key}r` : '';
    if (!spec || (!forceRebuild && (!spec.lazy || done[regKey]))) return false;
    done[regKey] = true;
    const list = listsByLevel[lvl];
    staticShadows?.registerSectorCasters?.(spec.buildShadowRegistration(list, boss, oceanMat));
    waterReflections?.registerSectorProxies?.(spec.buildReflectionRegistration(list, oceanMat));
    precomputedGi?.registerSector?.({ level: lvl, sceneryList: list, floorY: spec.floorY });
    return true;
  };
  const hydrateSector = (/** @type {number} */ lvl, { pools = true, register = true } = {}) => {
    const spec = resolveSectorEntitySpec(lvl);
    if (!spec) return false;
    if (!spec.lazy && lvl <= 3) return false;
    const a = spawnSec(lvl, false);
    const b = register ? regSec(lvl, false) : false;
    const poolLvl = lvl > 3 ? (spec.floorY > 0 ? 3 : 2) : lvl;
    const c = pools ? Boolean(arenas.hydrateSectorPools?.(poolLvl)) : false;
    if (lvl >= 4 && pools) {
      arenas.hydrateSectorPools?.(2);
      arenas.hydrateSectorPools?.(3);
    }
    return a || b || c;
  };
  const rebuildSectorScenery = (/** @type {number} */ lvl) => {
    const ok = spawnSec(lvl, true);
    if (ok) regSec(lvl, true);
    return ok;
  };
  const ensureAllSectorsHydrated = () => {
    gfx.hydrateDeferredEnv?.();
    hydrateSector(2);
    hydrateSector(3);
  };
  if (!deferSectors) ensureAllSectorsHydrated();
  else if (initialSector >= 2) hydrateSector(initialSector);

  const w = {
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    extraSceneryLists,
  };
  return Object.assign(w, {
    speedLines,
    arenas,
    hydrateSector,
    rebuildSectorScenery,
    ensureAllSectorsHydrated,
    areAllSectorsHydrated: () => Boolean(done.s2 && done.s2r && done.s3 && done.s3r),
    setOnSceneryBuilt: (/** @type {((lvl: number) => void) | null} */ fn) => {
      onSceneryBuilt = typeof fn === 'function' ? fn : null;
    },
  });
}

/**
 * Returns true when precomputed `IBUV`/`IBBN` maps may be safely purged after wave-2 hydration
 * (only outside Studio mode and when no extra custom levels beyond the 3 built-in sectors are registered).
 * @param {string} [search]
 * @param {number} [levelCount]
 * @returns {boolean}
 */
export const shouldPurgePrecomputedAoCaches = (
  search = globalThis.location?.search || '',
  levelCount = getAllLevels().length
) => !/(?:^|[?&])studio=1(?:&|$)/.test(search) && levelCount <= 3;

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms)); // sleep-allow: frame-yield
const waitFrames = (n) =>
  typeof requestAnimationFrame !== 'function'
    ? sleepMs(n * 16)
    : new Promise((res) => {
        let left = n;
        const step = () => (--left <= 0 ? res() : requestAnimationFrame(step));
        requestAnimationFrame(step);
      });

const isLiveGameplay = (b) => {
  const cur = b.state?.fsm?.current;
  return Boolean(cur && cur !== 'TITLE');
};

const waitWave2Yield = (b, isMobile) => {
  if (!isLiveGameplay(b)) return sleepMs(isMobile ? 24 : 16);
  return waitFrames(isMobile ? 3 : 2).then(() =>
    (b.refs?.loop?.getStats?.()?.lastWorkCpuMs ?? 0) > 8 ? sleepMs(32) : undefined
  );
};

async function raceTimeout(promise, ms) {
  let timer = null;
  try {
    await Promise.race([
      Promise.resolve(promise).catch(() => {}),
      new Promise((res) => {
        timer = setTimeout(res, ms);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

const resolvePrecompileOpts = (live, isMobile) => ({
  batchSize: isMobile ? 2 : PRECOMPILE_BATCH_SIZE,
  maxItemsPerSlice: live || isMobile ? 1 : 2,
  syncBudgetMs: live
    ? isMobile
      ? 1.5
      : 2.0
    : isMobile
      ? PRECOMPILE_BUDGET_MOBILE_MS
      : PRECOMPILE_BUDGET_DESKTOP_MS,
  yieldMs: isMobile ? 24 : 16,
});

/** @returns {Array<[string, () => any]>} */
const buildS3Wave2Steps = (world) => [
  ['sector3Spawn', () => world.hydrateSector?.(3, { pools: false, register: false })],
  ['sector3Reg', () => world.hydrateSector?.(3, { pools: false, register: true })],
  ['sector3Pools', () => world.arenas?.hydrateSectorPools?.(3)],
];

/** @returns {Array<[string, () => any]>} */
const buildWave2Steps = (gfx, world, { includeS3 = true } = {}) => {
  /** @type {Array<[string, () => any]>} */
  const steps = [
    ['envS1Tex', () => gfx.hydrateDeferredEnv?.(1, 'tex')],
    ['envS1Ring', () => gfx.hydrateDeferredEnv?.(1, 'ring')],
    ['envS2Tex', () => gfx.hydrateDeferredEnv?.(2, 'tex')],
    ['envS2Ring', () => gfx.hydrateDeferredEnv?.(2, 'ring')],
    ['debrisPool', () => world.arenas?.hydrateDebrisPool?.()],
    ['sector2Spawn', () => world.hydrateSector?.(2, { pools: false, register: false })],
    ['sector2Reg', () => world.hydrateSector?.(2, { pools: false, register: true })],
    ['sector2Pools', () => world.arenas?.hydrateSectorPools?.(2)],
    ['deferredTex1', () => gfx.hydrateDeferredTextureStep?.()?.hydrated],
    ['deferredTex2', () => gfx.hydrateDeferredTextureStep?.()?.hydrated],
    ['deferredTex3', () => gfx.hydrateDeferredTextureStep?.()?.hydrated],
  ];
  if (includeS3) steps.push(...buildS3Wave2Steps(world));
  return steps;
};

/** @type {WeakSet<object>} */
const s3WarmupScheduled = new WeakSet();

async function runWave2StepList(steps, b, isMobile) {
  for (const [name, run] of steps) {
    const endStep = beginWarmupSpan('wave2', name);
    const didWork = Boolean(run());
    endStep({ didWork });
    if (didWork) await waitWave2Yield(b, isMobile);
  }
}

function maybePurgeAoCaches(world) {
  if (shouldPurgePrecomputedAoCaches() && world.areAllSectorsHydrated?.()) {
    clearPrecomputedAoUv2Map();
    clearPrecomputedAoBentMap();
  }
}

/**
 * Schedules staggered, frame-budgeted background warmup of Sector 3 scenery/pools,
 * lazy biome features, and shader precompilation. Idempotent per boot context `b`.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @param {{ delayMs?: number }} [opts] Optional startup delay so S2 opening ramp stays hitch-free.
 * @returns {Promise<boolean>} Resolves `true` on the first completed/attempted run, `false` if already scheduled.
 */
export function scheduleSector3BackgroundWarmup(b, { delayMs = 0 } = {}) {
  if (!b || s3WarmupScheduled.has(b)) return Promise.resolve(false);
  s3WarmupScheduled.add(b);
  const { gfx, world, settings } = b;
  const isMobile = settings?.preset === 'MOBILE';
  return (async () => {
    try {
      if (delayMs > 0) await sleepMs(delayMs);
      await runWave2StepList(buildS3Wave2Steps(world), b, isMobile);
      maybePurgeAoCaches(world);
      if (gfx.preloadS3BiomeFeatures) await raceTimeout(gfx.preloadS3BiomeFeatures(), 1500);
      await gfx.precompileSceneShadersAsync(
        {
          bosses: [world.boaBoss],
          sceneryLists: [world.jungleSceneryList],
          arenas: world.arenas,
          includeEnv: true,
          includeVistaRings: false,
        },
        resolvePrecompileOpts(isLiveGameplay(b), isMobile)
      );
      setWarmupReadiness('s3WarmupDone', true);
      return true;
    } catch (err) {
      console.warn('[warmup] S3 background warmup failed:', err?.message || err);
      return false;
    }
  })();
}

/**
 * Schedules staggered, frame-budgeted background warmup of secondary modules, deferred S2/S3
 * textures/scenery/pools, and wave-2 shader precompilation after the first frame is interactive.
 * Defers Sector 3 wave-2 work on S1 boot until Sector 2 is entered via `scheduleSector3BackgroundWarmup`.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 */
export function scheduleSecondaryPrecompile(b) {
  const { gfx, world, splash, settings, audio, replayCloud, refs } = b;
  const isMobile = settings?.preset === 'MOBILE';
  const isS1Boot = b.initialSector === 1 || (!b.initialSector && (b.state?.level || 1) === 1);
  const includeS3 = !isS1Boot;
  if (includeS3) s3WarmupScheduled.add(b);
  setTimeout(() => {
    refs.ensureReplayRecorder?.().catch(() => {});
    refs.telemetry?.ensureLoaded?.().catch(() => {});
    audio?.prewarmBuffersAsync?.();
  }, PREWARM_DELAY_MS);
  setTimeout(() => replayCloud?.ensureLoaded?.().catch(() => {}), CLOUD_PRELOAD_DELAY_MS);
  setTimeout(async () => {
    try {
      await runWave2StepList(buildWave2Steps(gfx, world, { includeS3 }), b, isMobile);
      if (includeS3) {
        maybePurgeAoCaches(world);
        if (gfx.preloadS3BiomeFeatures) await raceTimeout(gfx.preloadS3BiomeFeatures(), 1500);
      }
      const bosses = includeS3 ? [world.boss, world.canyonBoss, world.boaBoss] : [world.boss, world.canyonBoss];
      const sceneryLists = includeS3
        ? [world.sceneryList, world.canyonSceneryList, world.jungleSceneryList]
        : [world.sceneryList, world.canyonSceneryList];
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
        resolvePrecompileOpts(isLiveGameplay(b), isMobile)
      );
      setWarmupReadiness('wave2Done', true);
      splash.mark('wave2CompileEndMs');
    } catch (err) {
      console.warn('[warmup] wave-2 precompile failed:', err?.message || err);
    }
  }, PRECOMPILE_START_DELAY_MS);
}
