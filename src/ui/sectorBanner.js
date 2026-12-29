// @ts-check
import { LEVEL_HUD_META, formatSectorTransition } from './statusStrings.js';

const VEIL_OPAQUE_EPSILON = 0.002;
const DEFAULT_VEIL_BG = '#ffffff';
const SCORE_PAD_DIGITS = 6;
const clampPct = (v) => Math.max(0, Math.min(100, Math.round(Number.isFinite(v) ? v : 0)));

/**
 * @typedef {object} SectorBannerController
 * @property {() => void} resetCriticalOverlays Clears active critical vignette, damage arc, and critical banner chrome.
 * @property {(eyebrowRaw: string, titleRaw: string, score?: number) => void} showBanner Displays Screen 05 sector warp banner with formatted metadata and zero-padded score.
 * @property {() => void} hideBanner Hides Screen 05 sector warp banner and clears transition HUD flags.
 * @property {(level: number, progressPct?: number) => void} showStagingBanner Displays Screen 05 in bounded stage-calibration mode.
 * @property {(progressPct: number) => void} updateStagingProgress Updates staging calibration percentage text when integer value changes.
 * @property {() => void} hideStagingBanner Dismisses staging calibration mode if currently active.
 * @property {() => boolean} isStagingBannerActive Returns `true` while staging calibration banner is displayed.
 * @property {(alpha: number) => void} setDamageVignette Updates `#damage-vignette` opacity when value changes.
 * @property {(alpha: number, bg?: string) => void} setTransitionVeil Updates `#transition-veil` opacity/background with redundant-write caching.
 * @property {() => void} showMissionHud Dismisses start screen and reveals active mission HUD.
 * @property {() => void} hideMissionHud Hides active mission HUD and resets critical overlays.
 * @property {() => void} showTitleScreen Hides mission HUD/banner, clears transition veils, activates `#start-screen`, and focuses `#btn-play`.
 */

/**
 * Exclusive DOM owner for mission screen transitions, sector banner (Screen 05), and HUD/Title chrome.
 * @param {object} [opts] Controller options.
 * @param {Document|null} [opts.doc] DOM document (defaults to global `document` when available).
 * @returns {SectorBannerController}
 */
export function createSectorBannerController({ doc = typeof document !== 'undefined' ? document : null } = {}) {
  const $ = (id) => doc?.getElementById?.(id);
  let lastDmgOpacity = '',
    lastVeilOpacity = '',
    lastVeilBg = '',
    stagingActive = false,
    lastStagingPct = -1;

  function resetCriticalOverlays() {
    if (!doc) return;
    $('crit-vignette')?.classList?.remove('active');
    $('damage-arc')?.classList?.remove('active');
    $('crit-banner')?.classList?.add('is-hidden');
  }

  function showBanner(eyebrowRaw, titleRaw, score = 0) {
    stagingActive = false;
    lastStagingPct = -1;
    const bannerEl = $('sector-banner');
    if (!bannerEl) return;
    const meta = formatSectorTransition(eyebrowRaw, titleRaw);
    for (const [id, val] of [
      ['sector-eyebrow', meta.eyebrow],
      ['sector-title', meta.code],
      ['sector-name', meta.name],
      ['sector-desc', meta.desc],
      ['sector-score-val', String(Math.max(0, Math.floor(score || 0))).padStart(SCORE_PAD_DIGITS, '0')],
    ]) {
      const el = $(id);
      if (el) el.textContent = val;
    }
    resetCriticalOverlays();
    $('transition-veil')?.classList?.add('in-sector-banner');
    $('hud')?.classList?.add('in-transition');
    bannerEl.classList.remove('staging-hold');
    bannerEl.classList.add('active');
  }

  function hideBanner() {
    stagingActive = false;
    lastStagingPct = -1;
    const bannerEl = $('sector-banner');
    if (!bannerEl) return;
    bannerEl.classList.remove('active', 'staging-hold');
    $('transition-veil')?.classList?.remove('in-sector-banner');
    $('hud')?.classList?.remove('in-transition');
  }

  function showStagingBanner(level, progressPct = 0) {
    const bannerEl = $('sector-banner');
    if (!bannerEl) return;
    const meta = LEVEL_HUD_META[level] || LEVEL_HUD_META[1];
    const pct = clampPct(progressPct);
    for (const [id, val] of [
      ['sector-eyebrow', 'WARP GATE // CALIBRATING'],
      ['sector-title', meta.sectorCode],
      ['sector-name', meta.sectorName],
      ['sector-desc', meta.transitionDesc],
      ['sector-countdown', `SYNCING SECTOR SYSTEMS · ${pct}%`],
    ]) {
      const el = $(id);
      if (el) el.textContent = val;
    }
    resetCriticalOverlays();
    $('transition-veil')?.classList?.add('in-sector-banner');
    $('hud')?.classList?.add('in-transition');
    bannerEl.classList.add('active', 'staging-hold');
    stagingActive = true;
    lastStagingPct = pct;
  }

  function updateStagingProgress(progressPct) {
    if (!stagingActive) return;
    const pct = clampPct(progressPct);
    if (pct === lastStagingPct) return;
    lastStagingPct = pct;
    const el = $('sector-countdown');
    if (el) el.textContent = `SYNCING SECTOR SYSTEMS · ${pct}%`;
  }

  function hideStagingBanner() {
    if (!stagingActive) return;
    stagingActive = false;
    lastStagingPct = -1;
    hideBanner();
  }

  function setDamageVignette(alpha) {
    const nextOp = String(alpha);
    if (nextOp === lastDmgOpacity) return;
    const el = $('damage-vignette');
    if (!el) return;
    lastDmgOpacity = nextOp;
    el.style.opacity = nextOp;
  }

  function setTransitionVeil(alpha, bg = DEFAULT_VEIL_BG) {
    const nextBg = bg || DEFAULT_VEIL_BG;
    const nextOp = alpha <= VEIL_OPAQUE_EPSILON ? '0' : alpha.toFixed(3);
    const veilEl = $('transition-veil');
    if (
      !veilEl ||
      (nextBg === lastVeilBg && nextOp === lastVeilOpacity && (nextOp !== '0' || veilEl.style.opacity === '0'))
    )
      return;
    if (nextBg !== lastVeilBg) {
      lastVeilBg = nextBg;
      veilEl.style.background = nextBg;
    }
    lastVeilOpacity = nextOp;
    veilEl.style.opacity = nextOp;
  }

  function showMissionHud() {
    if (!doc) return;
    $('start-screen')?.classList?.remove('active');
    const hudEl = $('hud');
    hudEl?.classList?.remove('in-transition');
    hudEl?.classList?.add('visible');
    resetCriticalOverlays();
  }

  function hideMissionHud() {
    if (!doc) return;
    resetCriticalOverlays();
    $('hud')?.classList?.remove('visible', 'in-transition');
  }

  function showTitleScreen() {
    if (!doc) return;
    hideMissionHud();
    hideBanner();
    setTransitionVeil(0, DEFAULT_VEIL_BG);
    setDamageVignette(0);
    $('start-screen')?.classList?.add('active');
    $('btn-play')?.focus?.();
  }

  return {
    resetCriticalOverlays,
    showBanner,
    hideBanner,
    showStagingBanner,
    updateStagingProgress,
    hideStagingBanner,
    isStagingBannerActive: () => stagingActive,
    setDamageVignette,
    setTransitionVeil,
    showMissionHud,
    hideMissionHud,
    showTitleScreen,
  };
}
