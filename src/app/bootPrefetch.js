/**
 * Early non-render-blocking boot asset prefetcher (externalized from index.html for strict CSP `script-src 'self'`).
 * Starts parallel network fetches for prebaked GI (`sectors.gi.bin`), attract-mode campaign replay (`campaign.ibr2`),
 * and Google Fonts stylesheets before `src/main.js` executes.
 */
export const BOOT_PREFETCH_SPEC = Object.freeze({
  threeSource: './vendor/three/',
  giBinUrl: 'assets/gi/sectors.gi.bin',
  phase1MidiUrl: 'assets/bgm/phase1.mid',
  campaignReplayUrl: 'replays/campaign.ibr2',
  googleFontsUrl:
    'https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@400;500;600;700&family=Barlow:wght@400;500;600&family=Share+Tech+Mono&display=swap',
});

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
