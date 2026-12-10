/**
 * Early non-render-blocking boot asset prefetcher (externalized from index.html for strict CSP `script-src 'self'`).
 * Starts parallel network fetches for prebaked GI (`sectors.gi.bin`), Phase 1 MIDI (`level1.mid`),
 * attract-mode campaign replay (`campaign.ibr2`), 2.5D cloud panorama (`sky-clouds-pano*.webp`),
 * and Google Fonts stylesheets before `src/main.js` executes.
 */
export const BOOT_PREFETCH_SPEC = Object.freeze({
  threeSource: './vendor/three/',
  giBinUrl: 'assets/gi/sectors.gi.bin',
  phase1MidiUrl: 'assets/bgm/level1.mid',
  campaignReplayUrl: 'replays/campaign.ibr2',
  cloudPanoUrl: 'assets/clouds/sky-clouds-pano.webp',
  cloudPanoLiteUrl: 'assets/clouds/sky-clouds-pano-lite.webp',
  settingsStorageKey: 'iron_bastion_v6_settings',
  googleFontsUrl:
    'https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@400;500;600;700&family=Barlow:wght@400;500;600&family=Share+Tech+Mono&display=swap',
});

function cloudUrlForMode(mode) {
  if (mode === 0) return '';
  if (mode === 1) return BOOT_PREFETCH_SPEC.cloudPanoLiteUrl;
  return mode >= 2 ? BOOT_PREFETCH_SPEC.cloudPanoUrl : null;
}

function readSavedCloudPanoUrl(win) {
  try {
    const raw = win.localStorage?.getItem?.(BOOT_PREFETCH_SPEC.settingsStorageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const modeUrl = cloudUrlForMode(Number.parseInt(parsed?.cloudMode, 10));
    if (modeUrl !== null) return modeUrl;
    const preset = String(parsed?.preset || '').toUpperCase();
    if (!preset) return null;
    return preset === 'MOBILE' || preset === 'PERFORMANCE' || preset === 'PERF'
      ? BOOT_PREFETCH_SPEC.cloudPanoLiteUrl
      : BOOT_PREFETCH_SPEC.cloudPanoUrl;
  } catch {
    return null;
  }
}

export function resolvePrefetchCloudPanoUrl(win = globalThis.window) {
  if (!win) return BOOT_PREFETCH_SPEC.cloudPanoUrl;
  const urlMode = new URLSearchParams(win.location?.search || '').get('cloudMode');
  if (urlMode !== null) return cloudUrlForMode(Number.parseInt(urlMode, 10)) ?? BOOT_PREFETCH_SPEC.cloudPanoUrl;
  const savedUrl = readSavedCloudPanoUrl(win);
  if (savedUrl !== null) return savedUrl;
  const coarse = Boolean(win.matchMedia?.('(pointer: coarse)')?.matches);
  return coarse ? BOOT_PREFETCH_SPEC.cloudPanoLiteUrl : BOOT_PREFETCH_SPEC.cloudPanoUrl;
}

export function prefetchBootAssets(
  win = globalThis.window,
  doc = globalThis.document,
  fetchImpl = globalThis.fetch
) {
  if (!win || !doc) return;
  win.__THREE_SOURCE__ = BOOT_PREFETCH_SPEC.threeSource;

  if (typeof fetchImpl === 'function') {
    win.__GI_PREBAKED_PROMISE__ = fetchImpl(BOOT_PREFETCH_SPEC.giBinUrl)
      .then((r) => (r && r.ok ? r.arrayBuffer() : null))
      .catch(() => null);

    win.__PHASE1_MIDI_PROMISE__ = fetchImpl(BOOT_PREFETCH_SPEC.phase1MidiUrl)
      .then((r) => (r && r.ok ? r.arrayBuffer() : null))
      .catch(() => null);

    const params = new URLSearchParams(win.location?.search || '');
    if (!params.get('replay') && params.get('capture') !== '1' && params.get('noattract') !== '1') {
      win.__CAMPAIGN_REPLAY_PROMISE__ = fetchImpl(BOOT_PREFETCH_SPEC.campaignReplayUrl)
        .then((r) => (r && r.ok ? r.arrayBuffer() : null))
        .catch(() => null);
    }
  }

  const cloudPanoUrl = resolvePrefetchCloudPanoUrl(win);
  if (cloudPanoUrl && typeof win.Image === 'function') {
    const img = new win.Image();
    const promise = new Promise((resolve) => {
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
    });
    img.src = cloudPanoUrl;
    win.__CLOUD_PANO_PRELOAD__ = { url: cloudPanoUrl, img, promise };
  }

  if (doc.head && typeof doc.createElement === 'function') {
    const gf = doc.createElement('link');
    gf.rel = 'stylesheet';
    gf.href = BOOT_PREFETCH_SPEC.googleFontsUrl;
    doc.head.appendChild(gf);
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  prefetchBootAssets(window, document);
}
