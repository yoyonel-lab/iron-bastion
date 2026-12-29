// @ts-check
import * as THREE from 'three';
import { AO_ATLAS_LAYOUT, BAKED_AO_MIP_LEVELS, getSectorAoAtlases } from '../core/aoAtlasLayout.js';
import { attachCpuReleaseOnUpload, bindBakedAoAtlasToMaterials, extractRedR8FromTexture } from './aoTextures.js';
import { loadWebpTexture } from './photogrammetryTextures.js';
import { createR8DataTexFromMips, extractUrlChannelR8Async, isR8WorkerSupported } from './r8ExtractWorker.js';
import { beginWarmupSpan } from '../core/warmupTelemetry.js';

/**
 * Per-atlas scenery baked AO hydration specs `[id, texProp, matKeys, mipmaps]` derived from `AO_ATLAS_LAYOUT`.
 * Phase 1 strict 1-map-per-entity baseline.
 * @type {readonly (readonly [string, string, readonly string[], boolean])[]}
 */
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

/**
 * Per-sector enemy baked AO hydration specs `[id, texProp, enemyGroups]` keyed by sector (`1 | 2 | 3`).
 * @type {Readonly<{ 1: readonly any[], 2: readonly any[], 3: readonly any[] }>}
 */
export const BAKED_AO_ENEMY_SPECS = Object.freeze({
  1: buildSectorEnemySpecs(1),
  2: buildSectorEnemySpecs(2),
  3: buildSectorEnemySpecs(3),
});

/**
 * Loads a raw linear WebP AO atlas texture (non-sRGB). Returns `null` in headless/SSR environments without `loader` or `Image`.
 * @param {string} url - WebP texture URL.
 * @param {THREE.TextureLoader | null | undefined} loader - Optional Three.js loader instance.
 * @param {{ mipmaps?: boolean }} [opts] - Controls anisotropic filtering (`4` when mipmapped, `1` otherwise).
 * @returns {Promise<THREE.Texture | null>} Loaded RGBA texture or `null`.
 */
export async function loadBakedAoRawTexture(url, loader, { mipmaps = true } = {}) {
  if (!loader && typeof Image === 'undefined') return null;
  return loadWebpTexture(loader || new THREE.TextureLoader(), url, {
    srgb: false,
    anisotropy: mipmaps ? 4 : 1,
  });
}

/**
 * Loads and decodes a baked AO WebP atlas off-thread into a clamped R8 `DataTexture` with capped mipmaps.
 * Returns `null` when workers are unsupported or decoding fails so callers can fall back cleanly.
 * @param {string} url - WebP texture URL.
 * @param {string} [name='baked-ao-r8'] - Diagnostic texture name.
 * @param {{ mipmaps?: boolean, mipLevels?: number }} [opts] - Mipmap toggle and WebGL2 level cap.
 * @returns {Promise<THREE.DataTexture | null>} Finalized R8 atlas texture or `null`.
 */
export async function loadBakedAoAtlasR8Offthread(
  url,
  name = 'baked-ao-r8',
  { mipmaps = true, mipLevels = BAKED_AO_MIP_LEVELS } = {}
) {
  if (!isR8WorkerSupported()) return null;
  const res = await extractUrlChannelR8Async(url, { ch: 0, mipLevels: mipmaps ? mipLevels : 0 });
  const tex = createR8DataTexFromMips(res, {
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    flipY: true,
  });
  if (!tex) return null;
  tex.anisotropy = mipmaps ? 4 : 1;
  tex.name = name;
  tex.userData.bakedAo = true;
  return attachCpuReleaseOnUpload(tex);
}

/**
 * Extracts the red channel from `raw` into a compact R8 `DataTexture`, disposes the source RGBA texture if replaced,
 * and tags `userData.bakedAo = true`. Skips main-thread readback when `raw` is already an R8 `DataTexture`.
 * @param {THREE.Texture | null} raw - Source RGBA or pre-extracted R8 texture.
 * @param {string} [name='baked-ao-r8'] - Diagnostic texture name (must match `aoAtlasId` for binding validation).
 * @param {{ mipmaps?: boolean }} [opts] - Enables/disables capped R8 mipmap generation.
 * @returns {THREE.Texture | null} Finalized R8 atlas texture or `null`.
 */
export function finalizeBakedAoAtlasR8(raw, name = 'baked-ao-r8', { mipmaps = true } = {}) {
  if (!raw) return null;
  if (raw.format === THREE.RedFormat && /** @type {any} */ (raw).isDataTexture) {
    const alreadyPrepared = Boolean(raw.userData?.bakedAo);
    raw.name = name;
    raw.userData.bakedAo = true;
    return alreadyPrepared ? raw : attachCpuReleaseOnUpload(raw);
  }
  const endSpan = beginWarmupSpan('bakedAo', 'extractRedR8', { name });
  const r8 = extractRedR8FromTexture(raw, { mipmaps });
  endSpan({ ok: Boolean(r8) });
  if (r8 && r8 !== raw) raw.dispose?.();
  const atlas = r8 || raw;
  atlas.name = name;
  atlas.userData.bakedAo = true;
  return attachCpuReleaseOnUpload(atlas);
}

/**
 * Convenience loader combining `loadBakedAoRawTexture` and `finalizeBakedAoAtlasR8`.
 * @param {string} url - WebP texture URL.
 * @param {THREE.TextureLoader | null | undefined} loader - Optional loader instance.
 * @param {string} [name='baked-ao-r8'] - Diagnostic texture name.
 * @param {{ mipmaps?: boolean }} [opts] - Mipmap toggle.
 * @returns {Promise<THREE.Texture | null>} Finalized R8 atlas texture or `null`.
 */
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

/**
 * Hydrates Sector 1 enemy baked AO R8 atlases (mipmaps disabled to prevent cross-chart bleeding and save 25% VRAM).
 * @param {import('../core/types.js').TextureRegistry} textures - Shared texture registry.
 * @param {Record<string, THREE.Material[]>} enemyMats - Enemy material groups keyed by `enemyGroup`.
 * @param {{ urls?: Record<string, string> | null, baseUrl?: string, loader?: THREE.TextureLoader | null, onLoad?: ((tex: THREE.Texture, id: string) => void) | null }} [opts]
 * @returns {Promise<boolean>} True if all targeted enemy atlases hydrated successfully.
 */
export const hydrateS1EnemyBakedAoAtlases = (textures, enemyMats, opts) =>
  hydrateEnemySpecs(BAKED_AO_ENEMY_SPECS[1], textures, enemyMats, opts);

/**
 * Hydrates Sector 2 enemy baked AO R8 atlases (mipmaps disabled).
 * @param {import('../core/types.js').TextureRegistry} textures - Shared texture registry.
 * @param {Record<string, THREE.Material[]>} enemyMats - Enemy material groups keyed by `enemyGroup`.
 * @param {{ urls?: Record<string, string> | null, baseUrl?: string, loader?: THREE.TextureLoader | null, onLoad?: ((tex: THREE.Texture, id: string) => void) | null }} [opts]
 * @returns {Promise<boolean>} True if all targeted enemy atlases hydrated successfully.
 */
export const hydrateS2EnemyBakedAoAtlases = (textures, enemyMats, opts) =>
  hydrateEnemySpecs(BAKED_AO_ENEMY_SPECS[2], textures, enemyMats, opts);

/**
 * Hydrates Sector 3 enemy baked AO R8 atlases (mipmaps disabled).
 * @param {import('../core/types.js').TextureRegistry} textures - Shared texture registry.
 * @param {Record<string, THREE.Material[]>} enemyMats - Enemy material groups keyed by `enemyGroup`.
 * @param {{ urls?: Record<string, string> | null, baseUrl?: string, loader?: THREE.TextureLoader | null, onLoad?: ((tex: THREE.Texture, id: string) => void) | null }} [opts]
 * @returns {Promise<boolean>} True if all targeted enemy atlases hydrated successfully.
 */
export const hydrateS3EnemyBakedAoAtlases = (textures, enemyMats, opts) =>
  hydrateEnemySpecs(BAKED_AO_ENEMY_SPECS[3], textures, enemyMats, opts);

/**
 * Hydrates per-entity S1/S2/S3 R8 baked AO atlases in parallel.
 * Returns `true` only when every targeted atlas succeeds; on partial failure, atlases that succeeded remain bound.
 * @param {import('../core/types.js').TextureRegistry} textures - Shared texture registry.
 * @param {import('../core/types.js').MaterialLibrary} materials - Shared material library.
 * @param {{ urls?: Record<string, string> | null, baseUrl?: string, loader?: THREE.TextureLoader | null, onLoad?: ((tex: THREE.Texture, id: string) => void) | null }} [opts]
 * @returns {Promise<boolean>} True if every targeted scenery atlas succeeded.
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

/**
 * Hydrates and binds the player Arwing Mk4 baked AO R8 atlas (`arwing_mk4_ao.webp`).
 * @param {import('../core/types.js').TextureRegistry} textures - Shared texture registry (`arwingAoMap`).
 * @param {{ setBakedAoAtlas?: (tex: THREE.Texture) => void }} arwing - Arwing visual rig exposing `setBakedAoAtlas`.
 * @param {{ urls?: Record<string, string> | null, baseUrl?: string, loader?: THREE.TextureLoader | null, onLoad?: ((tex: THREE.Texture, id: string) => void) | null }} [opts]
 * @returns {Promise<boolean>} True when the Arwing atlas is bound.
 */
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
