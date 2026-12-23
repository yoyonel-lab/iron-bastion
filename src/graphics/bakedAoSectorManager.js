// @ts-check
import { FALLBACK_BAKED_AO_R8, bindBakedAoAtlasToMaterials, setBakedAoMaterialsWeight } from './aoTextures.js';
import { getSectorAoAtlases } from '../core/aoAtlasLayout.js';
import { loadBakedAoRawTexture, finalizeBakedAoAtlasR8 } from './bakedAoHydration.js';

/** Default progressive anti-pop-in blend duration (`ms`) when a baked AO atlas becomes resident. */
export const DEFAULT_BAKED_AO_BLEND_MS = 220;
/** Caps single-frame ramp progress (`s`) so GC hitches or tab-resume gaps never snap `0 -> 1` in one frame. */
export const MAX_BAKED_AO_BLEND_STEP_SEC = 0.05;

/**
 * Creates the per-sector baked AO R8 atlas lifecycle manager (async WebP fetch, generation cancellation,
 * per-frame upload budget, GPU disposal of inactive sectors, and progressive `0 -> 1` anti-pop-in blend).
 * @param {{
 *   textures?: import('../core/types.js').TextureRegistry,
 *   materials?: import('../core/types.js').MaterialLibrary,
 *   gpuManager?: any,
 *   loader?: any,
 *   baseUrl?: string,
 *   urls?: Record<string, string> | null,
 *   maxUploadsPerFrame?: number,
 *   blendDurationMs?: number,
 *   onLoad?: ((tex: import('three').Texture, id: string, sector: number) => void) | null,
 *   onDispose?: ((tex: import('three').Texture, id: string, sector: number) => void) | null,
 *   onError?: ((id: string, sector: number, reason: string) => void) | null,
 * }} [opts] - Manager configuration and callbacks.
 * @returns {{
 *   setActiveSector: (level: number) => boolean,
 *   registerEnemyMaterials: (sectorLevel: number, enemyMats: Record<string, any[]>) => Promise<boolean>,
 *   stepUploads: (budget?: number, opts?: { instant?: boolean }) => number,
 *   stepBlend: (dtSec: number) => number,
 *   completeBlends: () => void,
 *   flushUploads: (opts?: { instant?: boolean }) => number,
 *   whenReady: (opts?: { timeoutMs?: number, instant?: boolean }) => Promise<Record<string, any>>,
 *   setMaxUploadsPerFrame: (n: number) => void,
 *   getStats: () => Record<string, any>,
 *   disposeAll: () => void,
 * }} Sector baked AO lifecycle controller.
 */
export function createBakedAoSectorManager({
  textures,
  materials,
  gpuManager = null,
  loader = null,
  baseUrl = 'assets/ao/',
  urls = null,
  maxUploadsPerFrame = 2,
  blendDurationMs = DEFAULT_BAKED_AO_BLEND_MS,
  onLoad = null,
  onDispose = null,
  onError = null,
} = {}) {
  const normalizeSector = (lvl) => (lvl === 2 ? 2 : lvl === 3 ? 3 : 1);
  const blendMs =
    Number.isFinite(blendDurationMs) && blendDurationMs >= 0 ? blendDurationMs : DEFAULT_BAKED_AO_BLEND_MS;
  let activeSector = 0;
  let generation = 0;
  /** `0` = immediate commit / unbounded flush; `>= 1` = max atlases extracted & bound per frame. */
  let maxPerFrame =
    Number.isFinite(maxUploadsPerFrame) && maxUploadsPerFrame >= 0 ? Math.floor(maxUploadsPerFrame) : 2;
  const enemyMatsBySector = { 1: null, 2: null, 3: null };
  const boundAtlases = new Map();
  let pendingQueue = [];
  const inFlightIds = new Set();
  const inFlightPromises = new Set();
  const failedIds = new Set();
  const stats = { swaps: 0, loads: 0, disposes: 0, cancelled: 0, queuedUploads: 0, failures: 0 };

  function recordFailure(entry, reason) {
    if (failedIds.has(entry.id)) return;
    failedIds.add(entry.id);
    stats.failures++;
    if (typeof onError === 'function') onError(entry.id, entry.sector, reason);
    else
      console.warn(
        `[bakedAoSectorManager] failed to load AO atlas '${entry.id}' (sector ${entry.sector}): ${reason}`
      );
  }

  function resolveAtlasTargets(atlasSpec) {
    const enemyMats = enemyMatsBySector[atlasSpec.sector];
    const out = [];
    for (const m of atlasSpec.members) {
      const scenery = m.matKeys?.map((k) => materials?.[k]).filter(Boolean);
      if (scenery?.length) out.push(...scenery);
      const enemies = m.enemyGroup ? enemyMats?.[m.enemyGroup]?.filter(Boolean) : null;
      if (enemies?.length) out.push(...enemies);
    }
    return out;
  }

  function buildSectorEntries(sector) {
    return getSectorAoAtlases(sector).map((spec) => {
      const hasScenery = spec.members.some((m) => m.matKeys?.length);
      return {
        id: spec.id,
        spec,
        texProp: spec.texProp,
        targets: resolveAtlasTargets(spec),
        url: urls?.[spec.id] || `${baseUrl}${spec.id}_ao.webp`,
        mipmaps: spec.mipmaps,
        sector,
        owner: hasScenery ? `sceneryS${sector}` : `enemiesS${sector}`,
        scope: `sector-${sector}`,
      };
    });
  }

  function disposeInactiveSectors(keepSector) {
    for (const [id, rec] of [...boundAtlases.entries()]) {
      if (rec.sector !== keepSector) {
        bindBakedAoAtlasToMaterials(rec.targets, null);
        if (textures && textures[rec.texProp] === rec.tex) {
          textures[rec.texProp] = null;
        }
        if (rec.tex && rec.tex !== FALLBACK_BAKED_AO_R8) {
          rec.tex.dispose?.();
        }
        boundAtlases.delete(id);
        stats.disposes++;
        onDispose?.(rec.tex, id, rec.sector);
      }
    }
  }

  function purgePending(keepGen) {
    const nextQueue = [];
    for (const item of pendingQueue) {
      if (item.gen !== keepGen) {
        item.raw?.dispose?.();
        stats.cancelled++;
      } else {
        nextQueue.push(item);
      }
    }
    pendingQueue = nextQueue;
  }

  function commitRaw(entry, raw, { instant = false } = {}) {
    const atlas = finalizeBakedAoAtlasR8(raw, `${entry.id}_ao`, { mipmaps: entry.mipmaps });
    if (!atlas) {
      raw?.dispose?.();
      recordFailure(entry, 'r8_extract_null');
      return false;
    }
    const targets = resolveAtlasTargets(entry.spec);
    const startWeight = instant || blendMs <= 0 ? 1.0 : 0.0;
    bindBakedAoAtlasToMaterials(targets, atlas, startWeight);
    if (textures) {
      textures[entry.texProp] = atlas;
    }
    gpuManager?.tagResource?.(atlas, { owner: entry.owner, scope: entry.scope });
    boundAtlases.set(entry.id, {
      tex: atlas,
      texProp: entry.texProp,
      targets,
      sector: entry.sector,
      weight: startWeight,
      blendElapsedMs: startWeight >= 1.0 ? blendMs : 0,
    });
    failedIds.delete(entry.id);
    stats.loads++;
    onLoad?.(atlas, entry.id, entry.sector);
    return true;
  }

  function rebindResidentEntries(entries) {
    for (const entry of entries) {
      const rec = boundAtlases.get(entry.id);
      if (!rec || !entry.targets.length) continue;
      rec.targets = entry.targets;
      bindBakedAoAtlasToMaterials(entry.targets, rec.tex, rec.weight);
    }
  }

  function enqueueEntries(entries, gen) {
    if (!loader && typeof Image === 'undefined') return Promise.resolve(true);
    const activeEntries = entries.filter(
      (entry) => entry.targets.length > 0 && !boundAtlases.has(entry.id) && !inFlightIds.has(entry.id)
    );
    if (!activeEntries.length) return Promise.resolve(true);

    const promises = activeEntries.map((entry) => {
      inFlightIds.add(entry.id);
      const p = loadBakedAoRawTexture(entry.url, loader, { mipmaps: entry.mipmaps })
        .then((raw) => {
          if (gen !== generation) {
            raw?.dispose?.();
            stats.cancelled++;
            return false;
          }
          inFlightIds.delete(entry.id);
          if (!raw) {
            recordFailure(entry, 'load_null');
            return false;
          }
          if (maxPerFrame <= 0) {
            return commitRaw(entry, raw);
          }
          pendingQueue.push({ entry, raw, gen });
          stats.queuedUploads++;
          return true;
        })
        .catch((err) => {
          if (gen === generation) {
            inFlightIds.delete(entry.id);
            recordFailure(entry, err?.message || 'load_error');
          }
          return false;
        });

      inFlightPromises.add(p);
      p.finally(() => inFlightPromises.delete(p));
      return p;
    });

    return Promise.all(promises).then((results) => results.every(Boolean));
  }

  /** Drains up to `budget` queued atlases (`0` or non-positive = unbounded flush). */
  function stepUploads(budget = maxPerFrame, { instant = false } = {}) {
    if (!pendingQueue.length) return 0;
    const limit =
      budget === undefined || budget === null ? maxPerFrame : budget <= 0 ? Infinity : Math.floor(budget);

    let committed = 0;
    while (pendingQueue.length > 0 && committed < limit) {
      const item = pendingQueue.shift();
      if (item.gen !== generation) {
        item.raw?.dispose?.();
        stats.cancelled++;
        continue;
      }
      const ok = commitRaw(item.entry, item.raw, { instant });
      if (ok) committed++;
    }
    return committed;
  }

  /** Render-only dt (outside physics sim -> 0 ULP IBR2): smoothly ramps `uBakedAoWeight` `0 -> 1`. */
  function stepBlend(dtSec) {
    let remaining = 0;
    const clampedSec = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, MAX_BAKED_AO_BLEND_STEP_SEC) : 0;
    const deltaMs = clampedSec * 1000;
    for (const rec of boundAtlases.values()) {
      if (rec.weight >= 1.0) continue;
      if (deltaMs > 0) {
        rec.blendElapsedMs = Math.min(blendMs, rec.blendElapsedMs + deltaMs);
        rec.weight = blendMs > 0 ? Math.min(1.0, rec.blendElapsedMs / blendMs) : 1.0;
        setBakedAoMaterialsWeight(rec.targets, rec.weight);
      }
      if (rec.weight < 1.0) remaining++;
    }
    return remaining;
  }

  function completeBlends() {
    for (const rec of boundAtlases.values()) {
      if (rec.weight >= 1.0) continue;
      rec.blendElapsedMs = blendMs;
      rec.weight = 1.0;
      setBakedAoMaterialsWeight(rec.targets, 1.0);
    }
  }

  function flushUploads({ instant = true } = {}) {
    const committed = stepUploads(Infinity, { instant });
    if (instant) completeBlends();
    return committed;
  }

  function raceWithTimeout(batch, remaining, timeoutMs) {
    if (!Number.isFinite(remaining)) return batch;
    let timerId = null;
    const timeoutP = new Promise((_, reject) => {
      timerId = setTimeout(
        () =>
          reject(
            new Error(
              `[bakedAoSectorManager] whenReady timed out after ${timeoutMs}ms (sector=${activeSector}, inFlight=${inFlightPromises.size})`
            )
          ),
        remaining
      );
    });
    return Promise.race([batch, timeoutP]).finally(() => clearTimeout(timerId));
  }

  /**
   * Awaits all in-flight fetches and drains queued uploads.
   * Defaults to `instant: true` (snaps weights to `1.0`) for deterministic captures/audits;
   * pass `{ instant: false }` if awaiting mid-gameplay to preserve the progressive anti-pop-in ramp.
   */
  async function whenReady({ timeoutMs = 15000, instant = true } = {}) {
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : Infinity;
    while (inFlightPromises.size > 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `[bakedAoSectorManager] whenReady timed out after ${timeoutMs}ms (sector=${activeSector}, inFlight=${inFlightPromises.size})`
        );
      }
      await raceWithTimeout(Promise.allSettled([...inFlightPromises]), remaining, timeoutMs);
    }
    flushUploads({ instant });
    return getStats();
  }

  function countExpectedActive() {
    if (!activeSector) return 0;
    return buildSectorEntries(activeSector).filter((e) => e.targets.length > 0).length;
  }

  function getStats() {
    const expectedCount = countExpectedActive();
    let blendingCount = 0;
    for (const rec of boundAtlases.values()) {
      if (rec.weight < 1.0) blendingCount++;
    }
    return {
      activeSector,
      generation,
      residentCount: boundAtlases.size,
      expectedCount,
      residentOk: activeSector > 0 && boundAtlases.size === expectedCount && failedIds.size === 0,
      residentIds: [...boundAtlases.keys()],
      failedIds: [...failedIds],
      pendingUploads: pendingQueue.length,
      inFlight: inFlightPromises.size,
      maxUploadsPerFrame: maxPerFrame,
      blendingCount,
      blendDurationMs: blendMs,
      ...stats,
    };
  }

  return {
    setActiveSector(level) {
      const sector = normalizeSector(level);
      if (sector === activeSector) return false;
      activeSector = sector;
      generation++;
      stats.swaps++;
      failedIds.clear();
      purgePending(generation);
      disposeInactiveSectors(sector);
      inFlightIds.clear();
      enqueueEntries(buildSectorEntries(sector), generation);
      return true;
    },
    registerEnemyMaterials(sectorLevel, enemyMats) {
      const sector = normalizeSector(sectorLevel);
      enemyMatsBySector[sector] = enemyMats || null;
      if (sector === activeSector) {
        const entries = buildSectorEntries(sector);
        rebindResidentEntries(entries);
        return enqueueEntries(entries, generation);
      }
      return Promise.resolve(true);
    },
    stepUploads,
    stepBlend,
    completeBlends,
    flushUploads,
    whenReady,
    setMaxUploadsPerFrame(n) {
      maxPerFrame = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 2;
    },
    getStats,
    disposeAll() {
      generation++;
      activeSector = 0;
      failedIds.clear();
      purgePending(generation);
      disposeInactiveSectors(0);
      inFlightIds.clear();
    },
  };
}
