import { formatSectorTransition } from './statusStrings.js';

/**
 * Exclusive DOM owner for mission screen transitions, sector banner (Screen 05),
 * damage vignette, transition veil, and top-level HUD / Title visibility chrome.
 */
export function createSectorBannerController({ doc = typeof document !== 'undefined' ? document : null } = {}) {
  let lastDmgOpacity = '';
  let lastVeilOpacity = '';
  let lastVeilBg = '';

  function resetCriticalOverlays() {
    if (!doc) return;
    doc.getElementById('crit-vignette')?.classList?.remove('active');
    doc.getElementById('damage-arc')?.classList?.remove('active');
    doc.getElementById('crit-banner')?.classList?.add('is-hidden');
  }

  function showBanner(eyebrowRaw, titleRaw, score = 0) {
    const bannerEl = doc?.getElementById?.('sector-banner');
    if (!bannerEl) return;
    const hudEl = doc.getElementById('hud');
    const veilEl = doc.getElementById('transition-veil');
    const meta = formatSectorTransition(eyebrowRaw, titleRaw);
    const eb = doc.getElementById('sector-eyebrow');
    const tl = doc.getElementById('sector-title');
    const nm = doc.getElementById('sector-name');
    const desc = doc.getElementById('sector-desc');
    const scoreOut = doc.getElementById('sector-score-val');
    if (eb) eb.textContent = meta.eyebrow;
    if (tl) tl.textContent = meta.code;
    if (nm) nm.textContent = meta.name;
    if (desc) desc.textContent = meta.desc;
    if (scoreOut) scoreOut.textContent = String(Math.max(0, Math.floor(score || 0))).padStart(6, '0');
    resetCriticalOverlays();
    veilEl?.classList?.add('in-sector-banner');
    hudEl?.classList?.add('in-transition');
    bannerEl.classList.add('active');
  }

  function hideBanner() {
    const bannerEl = doc?.getElementById?.('sector-banner');
    if (!bannerEl) return;
    bannerEl.classList.remove('active');
    doc.getElementById('transition-veil')?.classList?.remove('in-sector-banner');
    doc.getElementById('hud')?.classList?.remove('in-transition');
  }

  function setDamageVignette(alpha) {
    const nextOp = String(alpha);
    if (nextOp === lastDmgOpacity) return;
    const el = doc?.getElementById?.('damage-vignette');
    if (!el) return;
    lastDmgOpacity = nextOp;
    el.style.opacity = nextOp;
  }

  function setTransitionVeil(alpha, bg = '#ffffff') {
    const nextBg = bg || '#ffffff';
    const nextOp = alpha <= 0.002 ? '0' : alpha.toFixed(3);
    const veilEl = doc?.getElementById?.('transition-veil');
    if (!veilEl) return;
    if (nextBg === lastVeilBg && nextOp === lastVeilOpacity && (nextOp !== '0' || veilEl.style.opacity === '0')) {
      return;
    }
    if (nextBg !== lastVeilBg) {
      lastVeilBg = nextBg;
      veilEl.style.background = nextBg;
    }
    lastVeilOpacity = nextOp;
    veilEl.style.opacity = nextOp;
  }

  function showMissionHud() {
    if (!doc) return;
    doc.getElementById('start-screen')?.classList?.remove('active');
    const hudEl = doc.getElementById('hud');
    hudEl?.classList?.remove('in-transition');
    hudEl?.classList?.add('visible');
    resetCriticalOverlays();
  }

  function hideMissionHud() {
    if (!doc) return;
    resetCriticalOverlays();
    doc.getElementById('hud')?.classList?.remove('visible', 'in-transition');
  }

  function showTitleScreen() {
    if (!doc) return;
    hideMissionHud();
    hideBanner();
    setTransitionVeil(0, '#ffffff');
    setDamageVignette(0);
    doc.getElementById('start-screen')?.classList?.add('active');
    doc.getElementById('btn-play')?.focus?.();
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
