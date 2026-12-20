// @ts-check
import * as THREE from 'three';
import { AO_ATLAS_LAYOUT, getSectorAoAtlases } from '../core/aoAtlasLayout.js';
import { bindBakedAoAtlasToMaterials, extractRedR8FromTexture } from './aoTextures.js';
import { loadWebpTexture } from './photogrammetryTextures.js';

/** @type {readonly (readonly [string, string, readonly string[], boolean])[]} */
export const BAKED_AO_SCENERY_SPECS = Object.freeze(
  AO_ATLAS_LAYOUT.filter((a) => a.sector > 0 && a.members.some((m) => m.matKeys?.length)).map((a) =>
    Object.freeze(
      /** @type {readonly [string, string, readonly string[], boolean]} */ ([
        a.id,
        a.texProp,
        Object.freeze(a.members.flatMap((m) => m.matKeys || [])),
        a.mipmaps,
      ])
    )
  )
);

const buildSectorEnemySpecs = (sector) =>
  Object.freeze(
    getSectorAoAtlases(sector)
      .filter((a) => a.members.some((m) => m.enemyGroup))
      .map((a) =>
        Object.freeze([a.id, a.texProp, Object.freeze(a.members.map((m) => m.enemyGroup).filter(Boolean))])
      )
  );

export const BAKED_AO_ENEMY_SPECS = Object.freeze({
  1: buildSectorEnemySpecs(1),
  2: buildSectorEnemySpecs(2),
  3: buildSectorEnemySpecs(3),
});

export async function loadBakedAoRawTexture(url, loader, { mipmaps = true } = {}) {
  if (!loader && typeof Image === 'undefined') return null;
  return loadWebpTexture(loader || new THREE.TextureLoader(), url, {
    srgb: false,
    anisotropy: mipmaps ? 4 : 1,
  });
}

export function finalizeBakedAoAtlasR8(raw, name = 'baked-ao-r8', { mipmaps = true } = {}) {
  if (!raw) return null;
  const r8 = extractRedR8FromTexture(raw, { mipmaps });
  if (r8 && r8 !== raw) raw.dispose?.();
  const atlas = r8 || raw;
  atlas.name = name;
  atlas.userData.bakedAo = true;
  return atlas;
}

export async function loadBakedAoAtlasR8(url, loader, name = 'baked-ao-r8', { mipmaps = true } = {}) {
  const raw = await loadBakedAoRawTexture(url, loader, { mipmaps });
  return finalizeBakedAoAtlasR8(raw, name, { mipmaps });
}

const inFlightBakedAoLoads = new WeakMap();

async function hydrateSingleBakedAoAtlas({ id, texProp, targets, url, mipmaps = true, textures, loader, onLoad }) {
  if (!targets.length) return false;
  const existing = !loader ? textures?.[texProp] : null;
  if (existing?.isTexture && existing.name === `${id}_ao`) {
    bindBakedAoAtlasToMaterials(targets, existing);
    return true;
  }
  let inflightMap = textures ? inFlightBakedAoLoads.get(textures) : null;
  if (textures && !inflightMap) {
    inflightMap = new Map();
    inFlightBakedAoLoads.set(textures, inflightMap);
  }
  let loadPromise = inflightMap?.get(id);
  if (!loadPromise) {
    loadPromise = loadBakedAoAtlasR8(url, loader, `${id}_ao`, { mipmaps }).finally(() => {
      inflightMap?.delete(id);
    });
    inflightMap?.set(id, loadPromise);
  }
  const atlas = await loadPromise;
  if (!atlas) return false;
  bindBakedAoAtlasToMaterials(targets, atlas);
  if (textures) textures[texProp] = atlas;
  onLoad?.(atlas, id);
  return true;
}

async function hydrateAtlasEntries(entries, textures, { loader = null, onLoad = null } = {}) {
  const active = entries.filter((e) => e.targets.length > 0);
  if (!active.length) return false;
  const results = await Promise.all(
    active.map((e) => hydrateSingleBakedAoAtlas({ ...e, textures, loader, onLoad }))
  );
  return results.every(Boolean);
}

const hydrateEnemySpecs = (
  specs,
  textures,
  enemyMats,
  { urls = null, baseUrl = 'assets/ao/', loader = null, onLoad = null } = {}
) =>
  hydrateAtlasEntries(
    specs.map(([id, texProp, groupKeys]) => {
      const keys = Array.isArray(groupKeys) ? groupKeys : [groupKeys];
      return {
        id,
        texProp,
        targets: keys.flatMap((gk) => enemyMats?.[gk] || []).filter(Boolean),
        url: urls?.[id] || `${baseUrl}${id}_ao.webp`,
        mipmaps: false,
      };
    }),
    textures,
    { loader, onLoad }
  );

/** Compact 128² enemy atlases disable mipmaps (bilinear only) to prevent mip 2-3 cross-chart bleeding and save 25% VRAM. */
export const hydrateS1EnemyBakedAoAtlases = (textures, enemyMats, opts) =>
  hydrateEnemySpecs(BAKED_AO_ENEMY_SPECS[1], textures, enemyMats, opts);

export const hydrateS2EnemyBakedAoAtlases = (textures, enemyMats, opts) =>
  hydrateEnemySpecs(BAKED_AO_ENEMY_SPECS[2], textures, enemyMats, opts);

export const hydrateS3EnemyBakedAoAtlases = (textures, enemyMats, opts) =>
  hydrateEnemySpecs(BAKED_AO_ENEMY_SPECS[3], textures, enemyMats, opts);

/**
 * Hydrates per-entity S1/S2/S3 R8 baked AO atlases in parallel.
 * Returns `true` only when every targeted atlas succeeds; on partial failure, atlases that succeeded remain bound.
 */
export async function hydrateBakedAoAtlases(
  textures,
  materials,
  { urls = null, baseUrl = 'assets/ao/', loader = null, onLoad = null } = {}
) {
  return hydrateAtlasEntries(
    BAKED_AO_SCENERY_SPECS.map(([id, texProp, matKeys, mipmaps]) => ({
      id,
      texProp,
      targets: matKeys.map((k) => materials?.[k]).filter(Boolean),
      url: urls?.[id] || `${baseUrl}${id}_ao.webp`,
      mipmaps,
    })),
    textures,
    { loader, onLoad }
  );
}

export async function hydrateArwingBakedAoAtlas(
  textures,
  arwing,
  { urls = null, baseUrl = 'assets/ao/', loader = null, onLoad = null } = {}
) {
  if (!arwing?.setBakedAoAtlas) return false;
  if (textures?.arwingAoMap) {
    arwing.setBakedAoAtlas(textures.arwingAoMap);
    return true;
  }
  const url = urls?.arwing_mk4 || `${baseUrl}arwing_mk4_ao.webp`;
  const atlas = await loadBakedAoAtlasR8(url, loader, 'arwing_mk4_ao');
  if (!atlas) return false;
  arwing.setBakedAoAtlas(atlas);
  if (textures) textures.arwingAoMap = atlas;
  onLoad?.(atlas, 'arwing_mk4');
  return true;
}
