// @ts-check
/**
 * Off-thread Web Worker for extracting single-channel R8 bytes (and capped 2x2 box-filtered mip chains)
 * from WebP URLs or `ImageBitmap` sources via `OffscreenCanvas`, returning zero-copy transferred buffers.
 *
 * @module graphics/r8ExtractWorker
 */

import * as THREE from 'three';

export const R8_WORKER_SOURCE = `
function buildMips(base, w, h, maxLevels) {
  const cap = Math.max(1, Math.floor(maxLevels || 1));
  const mips = [{ data: base, width: w, height: h }];
  let cur = base, cw = w, ch = h;
  while (mips.length < cap && (cw > 1 || ch > 1)) {
    const nw = Math.max(1, cw >> 1), nh = Math.max(1, ch >> 1);
    const next = new Uint8Array(nw * nh);
    for (let y = 0; y < nh; y++) {
      const y0 = y * 2, y1 = Math.min(ch - 1, y0 + 1);
      const r0 = y0 * cw, r1 = y1 * cw, dst = y * nw;
      for (let x = 0; x < nw; x++) {
        const x0 = x * 2, x1 = Math.min(cw - 1, x0 + 1);
        next[dst + x] = (cur[r0 + x0] + cur[r0 + x1] + cur[r1 + x0] + cur[r1 + x1] + 2) >> 2;
      }
    }
    mips.push({ data: next, width: nw, height: nh });
    cur = next; cw = nw; ch = nh;
  }
  return mips;
}

self.onmessage = async (e) => {
  const { id, url, bitmap, ch = 0, mipLevels = 3 } = e.data || {};
  let bmp = bitmap || null;
  try {
    if (!bmp) {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      bmp = await createImageBitmap(await res.blob());
    }
    const w = bmp.width, h = bmp.height;
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0, w, h);
    const src = ctx.getImageData(0, 0, w, h).data;
    const count = w * h;
    const base = new Uint8Array(count);
    for (let i = 0; i < count; i++) base[i] = src[i * 4 + ch];
    const mips = mipLevels >= 2 ? buildMips(base, w, h, mipLevels) : [{ data: base, width: w, height: h }];
    const transfer = mips.map((m) => m.data.buffer);
    self.postMessage({ id, ok: true, w, h, mips }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  } finally {
    if (bmp && typeof bmp.close === 'function') bmp.close();
  }
};
`;

/** @typedef {{ width: number, height: number, mips: Array<{ data: Uint8Array, width: number, height: number }> }} R8ExtractResult */

/** @type {Worker | null} */
let singletonWorker = null;
let workerFailed = false;
let nextReqId = 1;
/** @type {Map<number, (res: R8ExtractResult | null) => void>} */
const pending = new Map();

/**
 * Checks whether the current runtime supports off-thread `OffscreenCanvas` R8 extraction via Blob Workers.
 * @returns {boolean} `true` when `Worker`, `OffscreenCanvas`, `createImageBitmap`, `Blob`, and `URL.createObjectURL` exist.
 */
export function isR8WorkerSupported() {
  return (
    typeof Worker === 'function' &&
    typeof OffscreenCanvas === 'function' &&
    typeof createImageBitmap === 'function' &&
    typeof URL?.createObjectURL === 'function' &&
    typeof Blob === 'function'
  );
}

function flushPendingNull() {
  for (const resolve of pending.values()) resolve(null);
  pending.clear();
}

function getWorker() {
  if (workerFailed || !isR8WorkerSupported()) return null;
  if (singletonWorker) return singletonWorker;
  let objUrl = '';
  try {
    objUrl = URL.createObjectURL(new Blob([R8_WORKER_SOURCE], { type: 'text/javascript' }));
    const w = new Worker(objUrl);
    URL.revokeObjectURL?.(objUrl);
    objUrl = '';
    w.onmessage = (e) => {
      const msg = e?.data;
      const resolve = pending.get(msg?.id);
      if (!resolve) return;
      pending.delete(msg.id);
      if (!msg.ok || !Array.isArray(msg.mips) || !msg.mips.length) resolve(null);
      else resolve({ width: msg.w, height: msg.h, mips: msg.mips });
    };
    const onWorkerFail = () => {
      workerFailed = true;
      singletonWorker?.terminate?.();
      singletonWorker = null;
      flushPendingNull();
    };
    w.onerror = onWorkerFail;
    w.onmessageerror = onWorkerFail;
    singletonWorker = w;
    return w;
  } catch {
    if (objUrl) URL.revokeObjectURL?.(objUrl);
    workerFailed = true;
    return null;
  }
}

function dispatchToWorkerInternal(payload, transfer) {
  const w = getWorker();
  if (!w) return { transferred: false, promise: Promise.resolve(null) };
  const id = nextReqId++;
  const promise = new Promise((resolve) => {
    pending.set(id, resolve);
    try {
      w.postMessage({ ...payload, id }, transfer);
    } catch {
      pending.delete(id);
      for (const item of transfer) item?.close?.();
      resolve(null);
    }
  });
  return { transferred: true, promise };
}

function dispatchToWorker(payload, transfer) {
  return dispatchToWorkerInternal(payload, transfer).promise;
}

/**
 * Fetches an image URL and extracts a single RGBA channel (`0`=R, `3`=A) plus capped box-filtered R8 mips off-thread.
 * Never rejects; returns `null` when unsupported or on worker/network failure.
 * @param {string} url - Relative or absolute image URL.
 * @param {{ ch?: number, mipLevels?: number }} [opts] - Channel index and max mip levels (`< 2` disables mips).
 * @returns {Promise<R8ExtractResult | null>} Extracted mip chain or `null`.
 */
export function extractUrlChannelR8Async(url, { ch = 0, mipLevels = 3 } = {}) {
  if (!url || !isR8WorkerSupported()) return Promise.resolve(null);
  let resolvedUrl = String(url);
  try {
    const base = globalThis.location?.href;
    if (base) resolvedUrl = new URL(resolvedUrl, base).href;
  } catch {
    // Keep original URL string if resolution fails.
  }
  return dispatchToWorker({ url: resolvedUrl, ch, mipLevels }, []);
}

/**
 * Extracts a single RGBA channel (`0`=R, `3`=A) plus capped box-filtered R8 mips from an image source off-thread.
 * Transfers an `ImageBitmap` zero-copy; never rejects and returns `null` on failure.
 * @param {ImageBitmapSource} img - Loaded `HTMLImageElement`, `ImageBitmap`, or canvas source.
 * @param {{ ch?: number, mipLevels?: number }} [opts] - Channel index and max mip levels (`< 2` disables mips).
 * @returns {Promise<R8ExtractResult | null>} Extracted mip chain or `null`.
 */
export async function extractImageChannelR8Async(img, { ch = 3, mipLevels = 3 } = {}) {
  if (!img || !isR8WorkerSupported() || workerFailed || !getWorker()) return null;
  let bitmap = null;
  try {
    bitmap = await createImageBitmap(img);
    const { transferred, promise } = dispatchToWorkerInternal({ bitmap, ch, mipLevels }, [bitmap]);
    if (transferred) bitmap = null;
    return await promise;
  } catch {
    return null;
  } finally {
    bitmap?.close?.();
  }
}

/**
 * Wraps an extracted R8 mip chain into a `THREE.DataTexture` (`RedFormat`, `UnsignedByteType`, `unpackAlignment = 1`).
 * @param {R8ExtractResult | null} res - Result returned by `extractUrlChannelR8Async` or `extractImageChannelR8Async`.
 * @param {{
 *   wrapS?: THREE.Wrapping,
 *   wrapT?: THREE.Wrapping,
 *   minFilter?: THREE.MinificationTextureFilter,
 *   magFilter?: THREE.MagnificationTextureFilter,
 *   flipY?: boolean,
 *   repeat?: number | { x: number, y: number },
 * }} [opts] - Sampling and wrapping overrides.
 * @returns {THREE.DataTexture | null} Configured R8 `DataTexture`, or `null` when `res` is empty.
 */
export function createR8DataTexFromMips(res, opts = {}) {
  const base = res?.mips?.[0];
  if (!base?.data) return null;
  const hasMips = res.mips.length >= 2;
  const tex = new THREE.DataTexture(base.data, base.width, base.height, THREE.RedFormat, THREE.UnsignedByteType);
  Object.assign(tex, {
    wrapS: opts.wrapS ?? THREE.RepeatWrapping,
    wrapT: opts.wrapT ?? THREE.RepeatWrapping,
    magFilter: opts.magFilter ?? THREE.LinearFilter,
    minFilter: opts.minFilter ?? (hasMips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter),
    generateMipmaps: false,
    unpackAlignment: 1,
    flipY: Boolean(opts.flipY),
    needsUpdate: true,
  });
  if (hasMips) tex.mipmaps = res.mips;
  const rep = opts.repeat;
  if (typeof rep === 'number') {
    if (rep !== 1) tex.repeat.set(rep, rep);
  } else if (rep && (rep.x !== 1 || rep.y !== 1)) {
    tex.repeat.set(rep.x, rep.y);
  }
  return tex;
}

/**
 * Terminates the singleton R8 extraction worker and resolves any pending requests with `null`.
 * @returns {void}
 */
export function disposeR8ExtractWorker() {
  singletonWorker?.terminate?.();
  singletonWorker = null;
  workerFailed = false;
  flushPendingNull();
}
