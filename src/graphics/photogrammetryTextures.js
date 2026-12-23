// @ts-check
import * as THREE from 'three';
import { extractHeightR8FromTexture } from './aoTextures.js';
import { getMatKeysByPack } from './materials.js';
import { bindParallaxAtlas } from './parallaxState.js';
import { bindWaterfallAssets } from './waterfallState.js';

const DEFAULT_PHOTO_BASE_URL = 'assets/textures/';
const DEFAULT_PHOTO_ANISOTROPY = 4;

/** Canonical list of sector photogrammetry pack prefixes (`rock_s1`..`wood_s3`). */
export const PHOTOGRAMMETRY_PACK_PREFIXES = Object.freeze([
  'rock_s1',
  'rock_s1_dark',
  'oilrig_s1',
  'rock_s2',
  'bridge_s2',
  'bark_s3',
  'mossrock_s3',
  'tinroof_s3',
  'wood_s3',
]);

/**
 * Loads a WebP texture via `THREE.TextureLoader` with mipmaps, linear filtering, and clamped anisotropy.
 * Resolves to `null` (never rejects) on load failure so procedural fallbacks remain intact.
 * @param {THREE.TextureLoader} loader
 * @param {string} url
 * @param {{ srgb?: boolean, anisotropy?: number, clamp?: boolean }} [opts]
 * @returns {Promise<THREE.Texture | null>}
 */
export function loadWebpTexture(loader, url, { srgb = false, anisotropy = 1, clamp = false } = {}) {
  return new Promise((resolve) => {
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        const wrap = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
        tex.wrapS = tex.wrapT = wrap;
        tex.magFilter = THREE.LinearFilter;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.generateMipmaps = true;
        tex.anisotropy = Math.max(1, anisotropy);
        tex.needsUpdate = true;
        resolve(tex);
      },
      undefined,
      () => resolve(null)
    );
  });
}

function disposeReplacedSlotTextures(textures, texKeys, nextTextures) {
  const seen = new Set(nextTextures);
  for (const key of texKeys) {
    const prev = textures[key];
    if (!prev || seen.has(prev)) continue;
    seen.add(prev);
    prev.dispose?.();
    textures[key] = null;
  }
}

async function hydratePbrTriple(
  textures,
  materials,
  { matKey, prefix, texKeys, aoIntensity, label },
  {
    useLite = false,
    urls = null,
    baseUrl = DEFAULT_PHOTO_BASE_URL,
    anisotropy = DEFAULT_PHOTO_ANISOTROPY,
    loader = null,
    isStale = null,
  } = {}
) {
  const mat = materials?.[matKey];
  if ((!loader && typeof Image === 'undefined') || !mat) return false;
  const sfx = useLite ? '-lite' : '';
  const mapUrls = urls || {
    albedo: `${baseUrl}${prefix}_albedo${sfx}.webp`,
    normal: `${baseUrl}${prefix}_normal${sfx}.webp`,
    ormh: `${baseUrl}${prefix}_ormh-lite.webp`,
  };
  const texLoader = loader || new THREE.TextureLoader();
  const [albedo, normal, ormh] = await Promise.all([
    loadWebpTexture(texLoader, mapUrls.albedo, { srgb: true, anisotropy }),
    loadWebpTexture(texLoader, mapUrls.normal, { srgb: false, anisotropy }),
    loadWebpTexture(texLoader, mapUrls.ormh, { srgb: false, anisotropy }),
  ]);
  if (isStale?.()) {
    albedo?.dispose?.();
    normal?.dispose?.();
    ormh?.dispose?.();
    return false;
  }
  if (!albedo || !normal || !ormh) {
    albedo?.dispose?.();
    normal?.dispose?.();
    ormh?.dispose?.();
    console.warn('[textures] Photogrammetry PBR hydration failed; keeping procedural fallback', label, mapUrls);
    return false;
  }
  Object.assign(mat, {
    map: albedo,
    normalMap: normal,
    aoMap: ormh,
    roughnessMap: ormh,
    aoMapIntensity: aoIntensity,
  });
  mat.color.setHex(0xffffff);
  const heightSlot = texKeys[3] || null;
  const heightR8 = mat.userData?.reliefHeightUniform || heightSlot ? extractHeightR8FromTexture(ormh) : null;
  if (mat.userData?.reliefHeightUniform && heightR8) mat.userData.reliefHeightUniform.value = heightR8;
  mat.needsUpdate = true;
  if (textures) {
    disposeReplacedSlotTextures(textures, texKeys, [albedo, normal, ormh, heightR8]);
    textures[texKeys[0]] = albedo;
    textures[texKeys[1]] = normal;
    textures[texKeys[2]] = ormh;
    if (heightSlot && heightR8) textures[heightSlot] = heightR8;
  }
  return true;
}

function sharePhotogrammetrySet(materials, src, targetKeys, heightR8, aoIntensity) {
  const sharedSpec = {
    map: src.map,
    normalMap: src.normalMap,
    aoMap: src.aoMap,
    roughnessMap: src.roughnessMap,
    aoMapIntensity: aoIntensity,
  };
  for (const key of targetKeys) {
    const targetMat = materials?.[key];
    if (!targetMat) continue;
    Object.assign(targetMat, sharedSpec);
    targetMat.color.setHex(0xffffff);
    if (targetMat.userData?.reliefHeightUniform && heightR8) {
      targetMat.userData.reliefHeightUniform.value = heightR8;
    }
    targetMat.needsUpdate = true;
  }
}

async function hydratePackWithShares(textures, materials, { prefix, texKeys, aoIntensity, label }, opts) {
  const [primary, ...shared] = getMatKeysByPack(prefix);
  const ok = await hydratePbrTriple(
    textures,
    materials,
    { matKey: primary, prefix, texKeys, aoIntensity, label },
    opts
  );
  const src = materials?.[primary];
  if (ok && src && shared.length) {
    const heightR8 = (texKeys[3] ? textures?.[texKeys[3]] : null) || extractHeightR8FromTexture(src.aoMap);
    sharePhotogrammetrySet(materials, src, shared, heightR8, aoIntensity);
  }
  return ok;
}

/**
 * @typedef {Object} PhotogrammetryHydrateOptions
 * @property {boolean} [useLite=false] - Load `-lite.webp` half-res assets for low-VRAM/mobile presets.
 * @property {{ albedo: string, normal: string, ormh: string } | null} [urls=null]
 * @property {string} [baseUrl='assets/textures/']
 * @property {number} [anisotropy=4]
 * @property {THREE.TextureLoader | null} [loader=null]
 * @property {(() => boolean) | null} [isStale=null] - Cancellation predicate checked after async image decode.
 */

/**
 * Lazy-hydrates Sector 1 coastal cliff photogrammetry (`rock_s1`) and shares maps across bound materials.
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {import('../core/types.js').MaterialLibrary | null} materials
 * @param {PhotogrammetryHydrateOptions} [opts]
 * @returns {Promise<boolean>} `true` on hydration success, `false` if stale or failed.
 */
export const hydratePhotogrammetryRockTextures = (textures, materials, opts) =>
  hydratePackWithShares(
    textures,
    materials,
    {
      prefix: 'rock_s1',
      texKeys: ['rockS1AlbedoMap', 'rockS1NormalMap', 'rockS1OrmhMap', 'rockS1HeightMap'],
      aoIntensity: 0.82,
      label: 'rock',
    },
    opts
  );

/**
 * Lazy-hydrates Sector 1 dark basalt photogrammetry (`rock_s1_dark`).
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {import('../core/types.js').MaterialLibrary | null} materials
 * @param {PhotogrammetryHydrateOptions} [opts]
 * @returns {Promise<boolean>}
 */
export const hydratePhotogrammetryRockDarkTextures = (textures, materials, opts) =>
  hydratePackWithShares(
    textures,
    materials,
    {
      prefix: 'rock_s1_dark',
      texKeys: ['rockS1DarkAlbedoMap', 'rockS1DarkNormalMap', 'rockS1DarkOrmhMap', 'rockS1DarkHeightMap'],
      aoIntensity: 0.82,
      label: 'rock_dark',
    },
    opts
  );

function resetMaterialFallback(mat, fallback) {
  if (!mat || !fallback) return;
  mat.map = fallback.map ?? null;
  mat.normalMap = fallback.normalMap ?? null;
  mat.aoMap = fallback.aoMap ?? null;
  mat.roughnessMap = fallback.roughnessMap ?? null;
  if (mat.userData?.reliefHeightUniform && fallback.heightMap !== undefined) {
    mat.userData.reliefHeightUniform.value = fallback.heightMap;
  }
  mat.needsUpdate = true;
}

/**
 * Disposes textures belonging to a sector photogrammetry pack and restores procedural fallback maps on
 * associated materials (`matKeys` or `getMatKeysByPack(prefix)`).
 * @param {Record<string, any> | null} textures
 * @param {Record<string, any> | null} materials
 * @param {{ prefix?: string, texKeys?: string[], matKeys?: string[] | null, fallback?: Record<string, any> | null }} [opts]
 * @returns {number} Count of unique disposed GPU texture objects.
 */
export function disposePhotogrammetryPack(
  textures,
  materials,
  { prefix = '', texKeys = [], matKeys = null, fallback = null } = {}
) {
  if (!textures && !materials) return 0;
  const disposed = new Set();
  for (const key of texKeys) {
    const tex = textures?.[key];
    if (tex && !disposed.has(tex)) {
      disposed.add(tex);
      tex.dispose?.();
    }
    if (textures) textures[key] = null;
  }
  const targetKeys = matKeys || getMatKeysByPack(prefix);
  for (const matKey of targetKeys) {
    const mat = materials?.[matKey];
    const fb = fallback || (mat?.userData?.fallbackMap ? { map: mat.userData.fallbackMap } : null);
    resetMaterialFallback(mat, fb);
  }
  return disposed.size;
}

/**
 * Lazy-hydrates the Sector 3 RGBA botanical foliage card atlas (1024² full / 512² -lite).
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {import('../core/types.js').MaterialLibrary | null} materials
 * @param {{ useLite?: boolean, url?: string | null, baseUrl?: string, anisotropy?: number, loader?: THREE.TextureLoader | null, isStale?: (() => boolean) | null }} [opts]
 * @returns {Promise<boolean>}
 */
export async function hydratePhotogrammetryFoliageAtlas(
  textures,
  materials,
  {
    useLite = false,
    url = null,
    baseUrl = DEFAULT_PHOTO_BASE_URL,
    anisotropy = DEFAULT_PHOTO_ANISOTROPY,
    loader = null,
    isStale = null,
  } = {}
) {
  const mat = materials?.jungleFoliageCardMat;
  if ((!loader && typeof Image === 'undefined') || !mat) return false;
  const texUrl = url || `${baseUrl}foliage_s3_atlas${useLite ? '-lite' : ''}.webp`;
  const texLoader = loader || new THREE.TextureLoader();
  const atlas = await loadWebpTexture(texLoader, texUrl, { srgb: true, anisotropy, clamp: true });
  if (isStale?.()) {
    atlas?.dispose?.();
    return false;
  }
  if (!atlas) {
    console.warn('[textures] Foliage card atlas hydration failed; keeping fallback', texUrl);
    return false;
  }
  mat.map = atlas;
  mat.needsUpdate = true;
  if (textures) {
    disposeReplacedSlotTextures(textures, ['foliageS3AtlasMap'], [atlas]);
    textures.foliageS3AtlasMap = atlas;
  }
  return true;
}

/**
 * Lazy-hydrates a biome 2.5D double-parallax RGBA curtain atlas (1024² full / 512² -lite).
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {import('../core/types.js').MaterialLibrary | null} _materials
 * @param {{ sector?: number, prefix?: string, texKey?: string, useLite?: boolean, url?: string | null, baseUrl?: string, anisotropy?: number, loader?: THREE.TextureLoader | null, isStale?: (() => boolean) | null }} [opts]
 * @returns {Promise<boolean>}
 */
export async function hydratePhotogrammetryParallaxAtlas(
  textures,
  _materials,
  {
    sector = 3,
    prefix = 'parallax_s3',
    texKey = 'parallaxS3AtlasMap',
    useLite = false,
    url = null,
    baseUrl = DEFAULT_PHOTO_BASE_URL,
    anisotropy = DEFAULT_PHOTO_ANISOTROPY,
    loader = null,
    isStale = null,
  } = {}
) {
  if (!loader && typeof Image === 'undefined') return false;
  const texUrl = url || `${baseUrl}${prefix}_atlas${useLite ? '-lite' : ''}.webp`;
  const texLoader = loader || new THREE.TextureLoader();
  const atlas = await loadWebpTexture(texLoader, texUrl, { srgb: true, anisotropy, clamp: true });
  if (isStale?.()) {
    atlas?.dispose?.();
    return false;
  }
  if (!atlas) {
    console.warn('[textures] Parallax curtain atlas hydration failed', texUrl);
    return false;
  }
  bindParallaxAtlas(sector, atlas);
  if (textures) {
    disposeReplacedSlotTextures(textures, [texKey], [atlas]);
    textures[texKey] = atlas;
  }
  return true;
}

/**
 * Lazy-hydrates Sector 3 waterfall VFX RGBA (512²/256²) & 2.5D tepui gorge backdrop (1024×576 / 512×288).
 * Returns true whenever at least one map binds (keeping 2×2 fallback for any missing map so paused view redraws).
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {import('../core/types.js').MaterialLibrary | null} _materials
 * @param {{ useLite?: boolean, baseUrl?: string, anisotropy?: number, loader?: THREE.TextureLoader | null, isStale?: (() => boolean) | null }} [opts]
 * @returns {Promise<boolean>}
 */
export async function hydratePhotogrammetryWaterfallAssets(
  textures,
  _materials,
  {
    useLite = false,
    baseUrl = DEFAULT_PHOTO_BASE_URL,
    anisotropy = DEFAULT_PHOTO_ANISOTROPY,
    loader = null,
    isStale = null,
  } = {}
) {
  if (!loader && typeof Image === 'undefined') return false;
  const sfx = useLite ? '-lite' : '';
  const texLoader = loader || new THREE.TextureLoader();
  const [fx, gorge] = await Promise.all([
    loadWebpTexture(texLoader, `${baseUrl}waterfall_s3_fx${sfx}.webp`, { srgb: false, anisotropy, clamp: false }),
    loadWebpTexture(texLoader, `${baseUrl}gorge_s3_backdrop${sfx}.webp`, { srgb: true, anisotropy, clamp: true }),
  ]);
  if (isStale?.()) {
    fx?.dispose?.();
    gorge?.dispose?.();
    return false;
  }
  if (!fx && !gorge) {
    console.warn('[textures] Waterfall S3 assets hydration failed; keeping fallback', sfx);
    return false;
  }
  if (!fx || !gorge) {
    console.warn(
      '[textures] Partial waterfall S3 hydration; keeping fallback for missing map',
      Boolean(fx),
      Boolean(gorge)
    );
  }
  bindWaterfallAssets(fx, gorge);
  if (textures) {
    disposeReplacedSlotTextures(textures, ['waterfallS3FxMap', 'gorgeS3BackdropMap'], [fx, gorge]);
    textures.waterfallS3FxMap = fx;
    textures.gorgeS3BackdropMap = gorge;
  }
  return true;
}

/**
 * Lazy-hydrates Sector 1 oil-rig steel photogrammetry (`oilrig_s1`) and cross-shares maps to `bridge_s2` until S2 loads.
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {import('../core/types.js').MaterialLibrary | null} materials
 * @param {PhotogrammetryHydrateOptions} [opts]
 * @returns {Promise<boolean>}
 */
export async function hydratePhotogrammetryOilRigTextures(textures, materials, opts) {
  const [primary, ...shared] = getMatKeysByPack('oilrig_s1');
  const ok = await hydratePbrTriple(
    textures,
    materials,
    {
      matKey: primary,
      prefix: 'oilrig_s1',
      texKeys: ['oilRigS1AlbedoMap', 'oilRigS1NormalMap', 'oilRigS1OrmhMap', 'oilRigS1HeightMap'],
      aoIntensity: 0.65,
      label: 'oilrig',
    },
    opts
  );
  const src = materials?.[primary];
  if (ok && src) {
    const heightR8 = textures?.oilRigS1HeightMap || extractHeightR8FromTexture(src.aoMap);
    sharePhotogrammetrySet(materials, src, shared, heightR8, 0.65);
    sharePhotogrammetrySet(materials, src, getMatKeysByPack('bridge_s2'), heightR8, 0.72);
  }
  return ok;
}

/**
 * Lazy-hydrates Sector 2 canyon sandstone photogrammetry (`rock_s2`).
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {import('../core/types.js').MaterialLibrary | null} materials
 * @param {PhotogrammetryHydrateOptions} [opts]
 * @returns {Promise<boolean>}
 */
export const hydratePhotogrammetryCanyonTextures = (textures, materials, opts) =>
  hydratePackWithShares(
    textures,
    materials,
    {
      prefix: 'rock_s2',
      texKeys: ['rockS2AlbedoMap', 'rockS2NormalMap', 'rockS2OrmhMap', 'rockS2HeightMap'],
      aoIntensity: 0.78,
      label: 'canyon',
    },
    opts
  );

/**
 * Lazy-hydrates Sector 3 rainforest bark photogrammetry (`bark_s3`).
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {import('../core/types.js').MaterialLibrary | null} materials
 * @param {PhotogrammetryHydrateOptions} [opts]
 * @returns {Promise<boolean>}
 */
export const hydratePhotogrammetryBarkTextures = (textures, materials, opts) =>
  hydratePackWithShares(
    textures,
    materials,
    {
      prefix: 'bark_s3',
      texKeys: ['barkS3AlbedoMap', 'barkS3NormalMap', 'barkS3OrmhMap', 'barkS3HeightMap'],
      aoIntensity: 0.85,
      label: 'bark',
    },
    opts
  );

/**
 * Lazy-hydrates Sector 3 mossy rock photogrammetry (`mossrock_s3`).
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {import('../core/types.js').MaterialLibrary | null} materials
 * @param {PhotogrammetryHydrateOptions} [opts]
 * @returns {Promise<boolean>}
 */
export const hydratePhotogrammetryMossRockTextures = (textures, materials, opts) =>
  hydratePackWithShares(
    textures,
    materials,
    {
      prefix: 'mossrock_s3',
      texKeys: ['mossRockS3AlbedoMap', 'mossRockS3NormalMap', 'mossRockS3OrmhMap', 'mossRockS3HeightMap'],
      aoIntensity: 0.85,
      label: 'mossrock',
    },
    opts
  );

/**
 * Lazy-hydrates Sector 3 corrugated tin-roof photogrammetry (`tinroof_s3`).
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {import('../core/types.js').MaterialLibrary | null} materials
 * @param {PhotogrammetryHydrateOptions} [opts]
 * @returns {Promise<boolean>}
 */
export const hydratePhotogrammetryTinRoofTextures = (textures, materials, opts) =>
  hydratePackWithShares(
    textures,
    materials,
    {
      prefix: 'tinroof_s3',
      texKeys: ['tinRoofS3AlbedoMap', 'tinRoofS3NormalMap', 'tinRoofS3OrmhMap', 'tinRoofS3HeightMap'],
      aoIntensity: 0.88,
      label: 'tinroof',
    },
    opts
  );

/**
 * Lazy-hydrates Sector 3 weathered timber photogrammetry (`wood_s3`).
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {import('../core/types.js').MaterialLibrary | null} materials
 * @param {PhotogrammetryHydrateOptions} [opts]
 * @returns {Promise<boolean>}
 */
export const hydratePhotogrammetryWoodTextures = (textures, materials, opts) =>
  hydratePackWithShares(
    textures,
    materials,
    {
      prefix: 'wood_s3',
      texKeys: ['woodS3AlbedoMap', 'woodS3NormalMap', 'woodS3OrmhMap', 'woodS3HeightMap'],
      aoIntensity: 0.88,
      label: 'wood',
    },
    opts
  );

/**
 * Lazy-hydrates Sector 2 stone bridge photogrammetry (`bridge_s2`).
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {import('../core/types.js').MaterialLibrary | null} materials
 * @param {PhotogrammetryHydrateOptions} [opts]
 * @returns {Promise<boolean>}
 */
export const hydratePhotogrammetryBridgeStoneTextures = (textures, materials, opts) =>
  hydratePackWithShares(
    textures,
    materials,
    {
      prefix: 'bridge_s2',
      texKeys: ['bridgeS2AlbedoMap', 'bridgeS2NormalMap', 'bridgeS2OrmhMap', 'bridgeS2HeightMap'],
      aoIntensity: 0.85,
      label: 'bridgeStone',
    },
    opts
  );

/**
 * Lazy-hydrates G-Ring gold (`stdMat`) and silver (`upgMat`) metallic PBR textures and tunes roughness/metalness.
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {{ stdMat?: THREE.MeshStandardMaterial, upgMat?: THREE.MeshStandardMaterial } | null} gringMats
 * @param {PhotogrammetryHydrateOptions} [opts]
 * @returns {Promise<boolean>} `true` only when both gold and silver triples hydrated.
 */
export async function hydrateGRingPbrTextures(textures, gringMats, opts) {
  if (!gringMats?.stdMat || !gringMats?.upgMat) return false;
  const [goldOk, silverOk] = await Promise.all([
    hydratePbrTriple(
      textures,
      gringMats,
      {
        matKey: 'stdMat',
        prefix: 'gring_gold',
        texKeys: ['gringGoldAlbedoMap', 'gringGoldNormalMap', 'gringGoldOrmhMap'],
        aoIntensity: 0.55,
        label: 'gring-gold',
      },
      opts
    ),
    hydratePbrTriple(
      textures,
      gringMats,
      {
        matKey: 'upgMat',
        prefix: 'gring_silver',
        texKeys: ['gringSilverAlbedoMap', 'gringSilverNormalMap', 'gringSilverOrmhMap'],
        aoIntensity: 0.55,
        label: 'gring-silver',
      },
      opts
    ),
  ]);
  if (goldOk) {
    gringMats.stdMat.color.setHex(0xffd866);
    gringMats.stdMat.emissiveIntensity = 0.04;
    gringMats.stdMat.roughness = 0.34;
    gringMats.stdMat.metalness = 0.98;
    gringMats.stdMat.envMapIntensity = 2.6;
    gringMats.stdMat.normalScale.set(0.22, 0.22);
  }
  if (silverOk) {
    gringMats.upgMat.color.setHex(0x9eeeff);
    gringMats.upgMat.emissiveIntensity = 0.05;
    gringMats.upgMat.roughness = 0.28;
    gringMats.upgMat.metalness = 0.96;
    gringMats.upgMat.envMapIntensity = 2.4;
    gringMats.upgMat.normalScale.set(0.38, 0.38);
  }
  return goldOk && silverOk;
}

/**
 * Lazy-hydrates Arwing mechanical frame and slate PBR normal/ORMH maps (`2x2` repeat) with cache reuse.
 * @param {import('../core/types.js').TextureRegistry | null} textures
 * @param {{ setMechanicalPbr?: (maps: Record<string, THREE.Texture>) => void } | null} arwing
 * @param {{
 *   useLite?: boolean,
 *   baseUrl?: string,
 *   anisotropy?: number,
 *   loader?: THREE.TextureLoader | null,
 *   onLoad?: ((tex: THREE.Texture, key: string) => void) | null,
 * }} [opts]
 * @returns {Promise<boolean>}
 */
export async function hydrateArwingMechanicalPbr(
  textures,
  arwing,
  {
    useLite = false,
    baseUrl = DEFAULT_PHOTO_BASE_URL,
    anisotropy = DEFAULT_PHOTO_ANISOTROPY,
    loader = null,
    onLoad = null,
  } = {}
) {
  if ((!loader && typeof Image === 'undefined') || !arwing?.setMechanicalPbr) return false;
  if (
    textures?.arwingFrameNormalMap &&
    textures?.arwingFrameOrmhMap &&
    textures?.arwingSlateNormalMap &&
    textures?.arwingSlateOrmhMap
  ) {
    arwing.setMechanicalPbr({
      frameNormal: textures.arwingFrameNormalMap,
      frameOrmh: textures.arwingFrameOrmhMap,
      slateNormal: textures.arwingSlateNormalMap,
      slateOrmh: textures.arwingSlateOrmhMap,
    });
    return true;
  }
  const sfx = useLite ? '-lite' : '';
  const texLoader = loader || new THREE.TextureLoader();
  const [frameNormal, frameOrmh, slateNormal, slateOrmh] = await Promise.all([
    loadWebpTexture(texLoader, `${baseUrl}arwing_frame_normal${sfx}.webp`, { srgb: false, anisotropy }),
    loadWebpTexture(texLoader, `${baseUrl}arwing_frame_ormh${sfx}.webp`, { srgb: false, anisotropy }),
    loadWebpTexture(texLoader, `${baseUrl}arwing_slate_normal${sfx}.webp`, { srgb: false, anisotropy }),
    loadWebpTexture(texLoader, `${baseUrl}arwing_slate_ormh${sfx}.webp`, { srgb: false, anisotropy }),
  ]);
  if (!frameNormal || !frameOrmh || !slateNormal || !slateOrmh) return false;
  for (const t of [frameNormal, frameOrmh, slateNormal, slateOrmh]) t.repeat.set(2, 2);
  arwing.setMechanicalPbr({ frameNormal, frameOrmh, slateNormal, slateOrmh });
  if (textures) {
    textures.arwingFrameNormalMap = frameNormal;
    textures.arwingFrameOrmhMap = frameOrmh;
    textures.arwingSlateNormalMap = slateNormal;
    textures.arwingSlateOrmhMap = slateOrmh;
  }
  for (const [k, t] of /** @type {Array<[string, THREE.Texture]>} */ ([
    ['arwing_frame_normal', frameNormal],
    ['arwing_frame_ormh', frameOrmh],
    ['arwing_slate_normal', slateNormal],
    ['arwing_slate_ormh', slateOrmh],
  ]))
    onLoad?.(t, k);
  return true;
}
