// @ts-check
import * as THREE from 'three';
import { extractHeightR8FromTexture } from './aoTextures.js';
import {
  PROC_TEX_BASE_URL,
  PROC_TEX_SIZES,
  getProcTexSpecsForWave,
  buildProcTexPackUrl,
  decodeIbtxPack,
} from './proceduralTextureSpecs.js';

const DEFAULT_PREBAKE_TIMEOUT_MS = 200;
const bitmapCache = new Map();
const promiseWaitState = new WeakMap();

/**
 * Clears the module-level pre-baked procedural texture `Promise` cache (primarily for tests/reloads).
 * @returns {void}
 */
export function clearPrebakedProceduralTextureCache() {
  bitmapCache.clear();
}

function decodeBytesToBitmap(bytes, flipY, decodeBitmap) {
  const blob = typeof Blob === 'function' ? new Blob([bytes], { type: 'image/webp' }) : bytes;
  if (typeof decodeBitmap === 'function') return decodeBitmap(blob, { flipY });
  if (typeof globalThis.createImageBitmap !== 'function') return Promise.resolve(null);
  return globalThis.createImageBitmap(blob, {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
    imageOrientation: flipY ? 'flipY' : 'none',
  });
}

async function decodePackBuffer(buf, wave, decodeBitmap) {
  const slices = buf ? decodeIbtxPack(buf) : null;
  if (!slices || slices.size === 0) return new Map();
  const specs = getProcTexSpecsForWave(wave);
  const pairs = await Promise.all(
    specs.map(async (spec) => {
      const slice = slices.get(spec.key);
      if (!slice) return null;
      const bmp = await decodeBytesToBitmap(slice, spec.flipY, decodeBitmap).catch(() => null);
      return bmp ? [spec, bmp] : null;
    })
  );
  const map = new Map();
  for (const pair of pairs) if (pair) map.set(pair[0].key, { spec: pair[0], bitmap: pair[1] });
  return map;
}

/**
 * Fetches and decodes an `.ibtx` pre-baked procedural texture pack for `(size, wave)`, deduplicating
 * concurrent requests in `bitmapCache`. Returns `null` if `size` is unsupported or decoding APIs are unavailable.
 * @param {number} size - Target procedural texture dimension in px (`128 | 256`).
 * @param {number} [wave=1] - Boot wave (`1` = boot critical, `2` = deferred Sector 3).
 * @param {{
 *   baseUrl?: string,
 *   fetchImpl?: typeof globalThis.fetch,
 *   decodeBitmap?: ((blob: Blob | Uint8Array, opts: { flipY: boolean }) => Promise<ImageBitmap | null>) | null,
 * }} [opts]
 * @returns {Promise<Map<string, { spec: any, bitmap: ImageBitmap }>> | null}
 */
export function prefetchPrebakedProceduralWave(
  size,
  wave = 1,
  { baseUrl = PROC_TEX_BASE_URL, fetchImpl = globalThis.fetch, decodeBitmap = null } = {}
) {
  if (!PROC_TEX_SIZES.includes(size) || typeof fetchImpl !== 'function') return null;
  if (!decodeBitmap && typeof globalThis.createImageBitmap !== 'function') return null;
  const cacheKey = `${size}:w${wave}:${baseUrl}`;
  const existing = bitmapCache.get(cacheKey);
  if (existing) return existing;
  const url = buildProcTexPackUrl(wave, size, baseUrl);
  const promise = fetchImpl(url)
    .then((r) => (r?.ok ? r.arrayBuffer() : null))
    .then((buf) => decodePackBuffer(buf, wave, decodeBitmap))
    .catch(() => new Map());
  bitmapCache.set(cacheKey, promise);
  return promise;
}

function buildTextureFromSpec(spec, bitmap) {
  const tex = new THREE.Texture(bitmap);
  tex.colorSpace = spec.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.flipY = false;
  if (spec.repeat && spec.repeat !== 1) tex.repeat.set(spec.repeat, spec.repeat);
  if (spec.channel !== undefined) tex.channel = spec.channel;
  tex.needsUpdate = true;
  return tex;
}

function materializePrebakedMap(decodedMap, size) {
  if (!decodedMap || decodedMap.size === 0) return null;
  const out = { _prebakedSize: size };
  for (const { spec, bitmap } of decodedMap.values()) {
    const tex = buildTextureFromSpec(spec, bitmap);
    out[spec.key] = tex;
    if (spec.aliasKey) out[spec.aliasKey] = tex;
    if (spec.heightKey) {
      const hR8 = extractHeightR8FromTexture(tex);
      if (hR8) out[spec.heightKey] = hR8;
    }
  }
  return out;
}

function raceWithTimeout(promise, timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer = null;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      /** @type {any} */ (timer)?.unref?.();
    }),
  ]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

/**
 * Loads pre-baked procedural textures from a single `w<wave>-<size>.ibtx` pack.
 * Reuses `window.__PROC_TEX_W1_PROMISE__` from `bootPrefetch.js` when matching `size`, then clears the
 * window reference once consumed so `ImageBitmap` handles become GC-eligible after WebGL upload.
 * Design tradeoff: bounded `timeoutMs` (200 ms) avoids post-material texture swaps / shader rebinds; on
 * slow networks exceeding the budget, the Option C 0-GC procedural fallback runs deterministically.
 * @param {{
 *   size?: number,
 *   wave?: number,
 *   timeoutMs?: number,
 *   baseUrl?: string,
 *   fetchImpl?: typeof globalThis.fetch,
 *   decodeBitmap?: any,
 *   win?: import('../core/types.js').WindowExtended,
 * }} [opts]
 * @returns {Promise<Record<string, any> | null>}
 */
export async function loadPrebakedProceduralTextures({
  size = 256,
  wave = 1,
  timeoutMs = DEFAULT_PREBAKE_TIMEOUT_MS,
  baseUrl = PROC_TEX_BASE_URL,
  fetchImpl = globalThis.fetch,
  decodeBitmap = null,
  win = /** @type {import('../core/types.js').WindowExtended | undefined} */ (globalThis.window),
} = {}) {
  if (!PROC_TEX_SIZES.includes(size)) return null;
  const w1 = wave === 1 && baseUrl === PROC_TEX_BASE_URL && win ? win.__PROC_TEX_W1_PROMISE__ : null;
  const prefetched = w1?.size === size ? w1.promise : null;
  const promise = prefetched || prefetchPrebakedProceduralWave(size, wave, { baseUrl, fetchImpl, decodeBitmap });
  if (!promise) return null;
  const st = promiseWaitState.get(promise) || { waiters: 0, consumed: false };
  promiseWaitState.set(promise, st);
  st.waiters++;
  const cleanup = () => {
    if (prefetched && win.__PROC_TEX_W1_PROMISE__?.promise === prefetched) delete win.__PROC_TEX_W1_PROMISE__;
    else if (!prefetched) bitmapCache.delete(`${size}:w${wave}:${baseUrl}`);
  };
  const decoded = await raceWithTimeout(promise, timeoutMs);
  st.waiters--;
  if (decoded) {
    st.consumed = true;
    cleanup();
    return materializePrebakedMap(decoded, size);
  }
  promise
    .then((m) => {
      if (wave !== 1 && m && !st.consumed && st.waiters === 0)
        for (const entry of m.values()) entry?.bitmap?.close?.();
    })
    .finally(() => {
      if (st.waiters === 0) cleanup();
    });
  return null;
}
