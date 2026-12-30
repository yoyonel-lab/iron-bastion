// @ts-check
import {
  PROC_TEX_BASE_URL,
  getProcTexSpecsForWave,
  buildProcTexPackUrl,
  decodeIbtxPack,
  resolvePrefetchProcTexSize,
} from '../graphics/proceduralTextureSpecs.js';
import { beginWarmupSpan } from '../core/warmupTelemetry.js';
import { SETTINGS_STORAGE_KEY } from '../core/storageKeys.js';

/** Presets that map to the lite cloud panorama when no explicit `cloudMode` is persisted. */
const LITE_CLOUD_PRESETS = Object.freeze(['MOBILE', 'PERFORMANCE', 'PERF']);

/**
 * Early `<head>` asset prefetch specification shared with boot preloading.
 * Zero-dependency relative asset paths keep bundle relocation intact.
 *
 * @type {Readonly<{
 *   threeSource: string,
 *   giBinUrl: string,
 *   aoUv2BinUrl: string,
 *   aoBentBinUrl: string,
 *   phase1MidiUrl: string,
 *   campaignReplayUrl: string,
 *   cloudPanoUrl: string,
 *   cloudPanoLiteUrl: string,
 *   settingsStorageKey: string,
 *   googleFontsUrl: string,
 * }>}
 */
export const BOOT_PREFETCH_SPEC = Object.freeze({
  threeSource: './vendor/three/',
  giBinUrl: 'assets/gi/sectors.gi.bin',
  aoUv2BinUrl: 'assets/ao/uv2.bin',
  aoBentBinUrl: 'assets/ao/bent.bin',
  phase1MidiUrl: 'assets/bgm/level1.mid',
  campaignReplayUrl: 'replays/campaign.ibr2',
  cloudPanoUrl: 'assets/clouds/sky-clouds-pano.webp',
  cloudPanoLiteUrl: 'assets/clouds/sky-clouds-pano-lite.webp',
  settingsStorageKey: SETTINGS_STORAGE_KEY,
  googleFontsUrl:
    'https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@400;500;600;700&family=Barlow:wght@400;500;600&family=Share+Tech+Mono&display=swap',
});

const cloudUrlForMode = (m) =>
  m === 0 ? '' : m === 1 ? BOOT_PREFETCH_SPEC.cloudPanoLiteUrl : m >= 2 ? BOOT_PREFETCH_SPEC.cloudPanoUrl : null;

function readSavedCloudPanoUrl(win) {
  try {
    const raw = win.localStorage?.getItem?.(BOOT_PREFETCH_SPEC.settingsStorageKey);
    if (!raw) return null;
    const p = JSON.parse(raw);
    const modeUrl = cloudUrlForMode(Number.parseInt(p?.cloudMode, 10));
    if (modeUrl !== null) return modeUrl;
    const preset = String(p?.preset || '').toUpperCase();
    if (!preset) return null;
    return LITE_CLOUD_PRESETS.includes(preset)
      ? BOOT_PREFETCH_SPEC.cloudPanoLiteUrl
      : BOOT_PREFETCH_SPEC.cloudPanoUrl;
  } catch {
    return null;
  }
}

/**
 * Resolves which cloud panorama URL (full, lite, or empty to skip) to prefetch early.
 * Precedence: `?cloudMode=` query param -> persisted `settingsStorageKey` -> coarse-pointer heuristic.
 *
 * @param {any} [win] Browser window object.
 * @returns {string} Relative WebP URL or `''` when clouds are disabled (`cloudMode=0`).
 */
export function resolvePrefetchCloudPanoUrl(win = globalThis.window) {
  if (!win) return BOOT_PREFETCH_SPEC.cloudPanoUrl;
  const urlMode = new URLSearchParams(win.location?.search || '').get('cloudMode');
  if (urlMode !== null) return cloudUrlForMode(Number.parseInt(urlMode, 10)) ?? BOOT_PREFETCH_SPEC.cloudPanoUrl;
  const saved = readSavedCloudPanoUrl(win);
  if (saved !== null) return saved;
  return win.matchMedia?.('(pointer: coarse)')?.matches
    ? BOOT_PREFETCH_SPEC.cloudPanoLiteUrl
    : BOOT_PREFETCH_SPEC.cloudPanoUrl;
}

function decodeProcTexEntry(win, slices, spec) {
  const slice = slices.get(spec.key);
  if (!slice) return null;
  return win
    .createImageBitmap(new Blob([/** @type {BlobPart} */ (slice)], { type: 'image/webp' }), {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
      imageOrientation: spec.flipY ? 'flipY' : 'none',
    })
    .then((bmp) => [spec, bmp])
    .catch(() => null);
}

async function loadProcTexWave1(win, fetchBuf, packUrl, specs) {
  const endW1 = beginWarmupSpan('bootPrefetch', 'procTexW1');
  let w1Bytes = 0;
  try {
    const buf = await fetchBuf(packUrl);
    w1Bytes = buf?.byteLength ?? 0;
    const slices = buf ? decodeIbtxPack(buf) : null;
    if (!slices) {
      endW1({ key: 'procTexW1', ok: false, bytes: w1Bytes });
      return new Map();
    }
    const pairs = await Promise.all(specs.map((spec) => decodeProcTexEntry(win, slices, spec)));
    const map = new Map();
    for (const pair of pairs) if (pair) map.set(pair[0].key, { spec: pair[0], bitmap: pair[1] });
    endW1({ key: 'procTexW1', ok: map.size > 0, bytes: w1Bytes });
    return map;
  } catch {
    endW1({ key: 'procTexW1', ok: false, bytes: w1Bytes });
    return new Map();
  }
}

/**
 * Fires non-blocking early fetches for prebaked GI/AO binaries, Phase-1 MIDI, attract replay,
 * Wave-1 IBTX procedural texture pack, cloud panorama image, and Google Fonts stylesheet.
 * Stores in-flight promises on `win.__*_PROMISE__` globals consumed later by graphics/audio/replay boot.
 *
 * @param {any} [win] Browser window (or mock) receiving prefetch handles.
 * @param {Document | any} [doc] Document receiving the deferred stylesheet `<link>`.
 * @param {typeof fetch} [fetchImpl] Fetch implementation override for testing.
 */
export function prefetchBootAssets(
  win = globalThis.window,
  doc = globalThis.document,
  fetchImpl = globalThis.fetch
) {
  if (!win || !doc) return;
  win.__THREE_SOURCE__ = BOOT_PREFETCH_SPEC.threeSource;
  if (typeof fetchImpl === 'function') {
    const fetchBuf = (u, key = '') => {
      const end = key ? beginWarmupSpan('bootPrefetch', key, { key }) : null;
      return fetchImpl(u)
        .then((r) => (r?.ok ? r.arrayBuffer() : null))
        .catch(() => null)
        .then((buf) => (end?.({ ok: Boolean(buf), bytes: buf?.byteLength ?? 0 }), buf));
    };
    win.__GI_PREBAKED_PROMISE__ = fetchBuf(BOOT_PREFETCH_SPEC.giBinUrl, 'giBin');
    win.__AO_UV2_PROMISE__ = fetchBuf(BOOT_PREFETCH_SPEC.aoUv2BinUrl, 'aoUv2');
    win.__AO_BENT_PROMISE__ = fetchBuf(BOOT_PREFETCH_SPEC.aoBentBinUrl, 'aoBent');
    win.__PHASE1_MIDI_PROMISE__ = fetchBuf(BOOT_PREFETCH_SPEC.phase1MidiUrl);
    const p = new URLSearchParams(win.location?.search || '');
    if (!p.get('replay') && p.get('capture') !== '1' && p.get('noattract') !== '1') {
      win.__CAMPAIGN_REPLAY_PROMISE__ = fetchBuf(BOOT_PREFETCH_SPEC.campaignReplayUrl);
    }
    if (typeof win.createImageBitmap === 'function') {
      const procSize = resolvePrefetchProcTexSize(win, BOOT_PREFETCH_SPEC.settingsStorageKey);
      const specs = getProcTexSpecsForWave(1);
      const packUrl = buildProcTexPackUrl(1, procSize, PROC_TEX_BASE_URL);
      win.__PROC_TEX_W1_PROMISE__ = {
        size: procSize,
        promise: loadProcTexWave1(win, fetchBuf, packUrl, specs),
      };
    }
  }
  const cloudPanoUrl = resolvePrefetchCloudPanoUrl(win);
  if (cloudPanoUrl && typeof win.Image === 'function') {
    const img = new win.Image();
    const endCloud = beginWarmupSpan('bootPrefetch', 'cloudPano');
    const promise = new Promise(
      (res) => (
        (img.onload = () => (endCloud({ key: 'cloudPano', ok: true, bytes: 0 }), res(img))),
        (img.onerror = () => (endCloud({ key: 'cloudPano', ok: false, bytes: 0 }), res(null)))
      )
    );
    img.src = cloudPanoUrl;
    win.__CLOUD_PANO_PRELOAD__ = { url: cloudPanoUrl, img, promise };
  }
  if (doc.head && typeof doc.createElement === 'function') {
    const injectFonts = () => {
      const gf = doc.createElement('link');
      gf.rel = 'stylesheet';
      gf.href = BOOT_PREFETCH_SPEC.googleFontsUrl;
      doc.head.appendChild(gf);
    };
    if (doc.readyState === 'complete' || typeof win.addEventListener !== 'function') injectFonts();
    else win.addEventListener('load', injectFonts, { once: true });
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') prefetchBootAssets(window, document);
