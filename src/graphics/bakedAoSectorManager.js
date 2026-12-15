import { FALLBACK_BAKED_AO_R8, bindBakedAoAtlasToMaterials } from './aoTextures.js';
import {
  BAKED_AO_SCENERY_SPECS,
  BAKED_AO_ENEMY_SPECS,
  loadBakedAoRawTexture,
  finalizeBakedAoAtlasR8,
} from './textures.js';

export function createBakedAoSectorManager({
  textures,
  materials,
  gpuManager = null,
  loader = null,
  baseUrl = 'assets/ao/',
  urls = null,
  maxUploadsPerFrame = 2,
  onLoad = null,
  onDispose = null,
} = {}) {
  const normalizeSector = (lvl) => (lvl === 2 ? 2 : lvl === 3 ? 3 : 1);
  let activeSector = 0;
  let generation = 0;
  let maxPerFrame =
    Number.isFinite(maxUploadsPerFrame) && maxUploadsPerFrame >= 0 ? Math.floor(maxUploadsPerFrame) : 2;
  const enemyMatsBySector = { 1: null, 2: null, 3: null };
  const boundAtlases = new Map();
  let pendingQueue = [];
  const inFlightIds = new Set();
  const inFlightPromises = new Set();
  const stats = { swaps: 0, loads: 0, disposes: 0, cancelled: 0, staggers: 0 };

  function buildSceneryEntries(sector) {
    return BAKED_AO_SCENERY_SPECS.filter(([id]) => id.startsWith(`s${sector}_`)).map(
      ([id, texKey, matKeys, mipmaps]) => ({
        id,
        texKey,
        targets: matKeys.map((k) => materials?.[k]).filter(Boolean),
        url: urls?.[id] || `${baseUrl}${id}_ao.webp`,
        mipmaps,
        sector,
        owner: `sceneryS${sector}`,
        scope: `sector-${sector}`,
      })
    );
  }

  function buildEnemyEntries(sector) {
    const enemyMats = enemyMatsBySector[sector];
    const specs = BAKED_AO_ENEMY_SPECS[sector] || [];
    return specs.map(([id, texKey, groupKey]) => ({
      id,
      texKey,
      targets: (enemyMats?.[groupKey] || []).filter(Boolean),
      url: urls?.[id] || `${baseUrl}${id}_ao.webp`,
      mipmaps: false,
      sector,
      owner: `enemiesS${sector}`,
      scope: `sector-${sector}`,
    }));
  }

  function disposeInactiveSectors(keepSector) {
    for (const [id, rec] of [...boundAtlases.entries()]) {
      if (rec.sector !== keepSector) {
        bindBakedAoAtlasToMaterials(rec.targets, null);
        if (textures && textures[rec.texKey] === rec.tex) {
          textures[rec.texKey] = null;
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

  function commitRaw(entry, raw) {
    const atlas = finalizeBakedAoAtlasR8(raw, `${entry.id}_ao`, { mipmaps: entry.mipmaps });
    if (!atlas) {
      raw?.dispose?.();
      return false;
    }
    bindBakedAoAtlasToMaterials(entry.targets, atlas);
    if (textures) {
      textures[entry.texKey] = atlas;
    }
    gpuManager?.tagResource?.(atlas, { owner: entry.owner, scope: entry.scope });
    boundAtlases.set(entry.id, {
      tex: atlas,
      texKey: entry.texKey,
      targets: entry.targets,
      sector: entry.sector,
    });
    stats.loads++;
    onLoad?.(atlas, entry.id, entry.sector);
    return true;
  }

  function enqueueEntries(entries, gen) {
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
          if (!raw) return false;
          if (maxPerFrame <= 0) {
            return commitRaw(entry, raw);
          }
          pendingQueue.push({ entry, raw, gen });
          stats.staggers++;
          return true;
        })
        .catch(() => {
          if (gen === generation) inFlightIds.delete(entry.id);
          return false;
        });

      inFlightPromises.add(p);
      p.finally(() => inFlightPromises.delete(p));
      return p;
    });

    return Promise.all(promises).then((results) => results.every(Boolean));
  }

  function stepUploads(budget = maxPerFrame) {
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
      const ok = commitRaw(item.entry, item.raw);
      if (ok) committed++;
    }
    return committed;
  }

  function flushUploads() {
    return stepUploads(Infinity);
  }

  async function whenReady() {
    while (inFlightPromises.size > 0) {
      await Promise.allSettled([...inFlightPromises]);
    }
    flushUploads();
    return getStats();
  }

  function getStats() {
    return {
      activeSector,
      generation,
      residentCount: boundAtlases.size,
      residentIds: [...boundAtlases.keys()],
      pendingUploads: pendingQueue.length,
      inFlight: inFlightPromises.size,
      maxUploadsPerFrame: maxPerFrame,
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
      purgePending(generation);
      disposeInactiveSectors(sector);
      inFlightIds.clear();
      enqueueEntries([...buildSceneryEntries(sector), ...buildEnemyEntries(sector)], generation);
      return true;
    },
    registerEnemyMaterials(sectorLevel, enemyMats) {
      const sector = normalizeSector(sectorLevel);
      enemyMatsBySector[sector] = enemyMats || null;
      if (sector === activeSector) {
        return enqueueEntries(buildEnemyEntries(sector), generation);
      }
      return Promise.resolve(true);
    },
    stepUploads,
    flushUploads,
    whenReady,
    setMaxUploadsPerFrame(n) {
      maxPerFrame = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 2;
    },
    getStats,
    disposeAll() {
      generation++;
      activeSector = 0;
      purgePending(generation);
      disposeInactiveSectors(0);
      inFlightIds.clear();
    },
  };
}
