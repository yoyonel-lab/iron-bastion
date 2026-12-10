import { formatSectorTransition } from './statusStrings.js';

/** Exclusive DOM owner for mission screen transitions, sector banner (Screen 05), and HUD/Title chrome. */
export function createSectorBannerController({ doc = typeof document !== 'undefined' ? document : null } = {}) {
  const $ = (id) => doc?.getElementById?.(id);
  let lastDmgOpacity = '',
    lastVeilOpacity = '',
    lastVeilBg = '';

  function resetCriticalOverlays() {
    if (!doc) return;
    $('crit-vignette')?.classList?.remove('active');
    $('damage-arc')?.classList?.remove('active');
    $('crit-banner')?.classList?.add('is-hidden');
  }

  function showBanner(eyebrowRaw, titleRaw, score = 0) {
    const bannerEl = $('sector-banner');
    if (!bannerEl) return;
    const meta = formatSectorTransition(eyebrowRaw, titleRaw);
    for (const [id, val] of [
      ['sector-eyebrow', meta.eyebrow],
      ['sector-title', meta.code],
      ['sector-name', meta.name],
      ['sector-desc', meta.desc],
      ['sector-score-val', String(Math.max(0, Math.floor(score || 0))).padStart(6, '0')],
    ]) {
      const el = $(id);
      if (el) el.textContent = val;
    }
    resetCriticalOverlays();
    $('transition-veil')?.classList?.add('in-sector-banner');
    $('hud')?.classList?.add('in-transition');
    bannerEl.classList.add('active');
  }

  function hideBanner() {
    const bannerEl = $('sector-banner');
    if (!bannerEl) return;
    bannerEl.classList.remove('active');
    $('transition-veil')?.classList?.remove('in-sector-banner');
    $('hud')?.classList?.remove('in-transition');
  }

  function setDamageVignette(alpha) {
    const nextOp = String(alpha);
    if (nextOp === lastDmgOpacity) return;
    const el = $('damage-vignette');
    if (!el) return;
    lastDmgOpacity = nextOp;
    el.style.opacity = nextOp;
  }

  function setTransitionVeil(alpha, bg = '#ffffff') {
    const nextBg = bg || '#ffffff';
    const nextOp = alpha <= 0.002 ? '0' : alpha.toFixed(3);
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
    setTransitionVeil(0, '#ffffff');
    setDamageVignette(0);
    $('start-screen')?.classList?.add('active');
    $('btn-play')?.focus?.();
  }

  return {
    resetCriticalOverlays,
    showBanner,
    hideBanner,
    setDamageVignette,
    setTransitionVeil,
    showMissionHud,
    hideMissionHud,
    showTitleScreen,
  };
}
