import { SIM_EVENT } from '../core/outbox.js';
import { createAudioEngine } from '../audio/AudioEngine.js';
import { formatSectorTransition } from '../ui/statusStrings.js';

const END_WIN_META = {
  1: ['IRON BASTION SUNK', 'Carrier destroyed! Sector 01 secured.'],
  2: ['RED CANYON LIBERATED', 'Both sectors cleared! Arizona Canyon secured.'],
  3: ['AMAZONIAN CANOPY LIBERATED', 'All 3 sectors cleared! Guiana Amazon & Mecha-Boa defeated.'],
};

function updateEndScreenButtons(doc, showRetry) {
  const retryBtn = doc.getElementById('btn-retry-sector');
  const replayBtn = doc.getElementById('btn-replay');
  if (retryBtn) {
    retryBtn.style.display = showRetry ? '' : 'none';
    if (showRetry) retryBtn.textContent = `Retry Sector 0${showRetry} [Enter]`;
  }
  if (replayBtn) {
    replayBtn.classList.toggle('primary', !showRetry);
    replayBtn.classList.toggle('secondary', Boolean(showRetry));
    replayBtn.textContent = showRetry ? 'New Run (Sector 01)' : 'Fly Again [Enter / R]';
  }
}

function updateEndScreenDom(doc, { a: victory, b: showRetry, c: score, d: level }) {
  const scoreStr = String(score).padStart(6, '0');
  const [winTitle, winDesc] = END_WIN_META[level] || END_WIN_META[1];
  const eyebrow = doc.getElementById('end-eyebrow');
  const title = doc.getElementById('end-title');
  const summary = doc.getElementById('end-summary');
  if (eyebrow) eyebrow.textContent = victory ? 'MISSION ACCOMPLISHED' : 'ARWING CRITICAL';
  if (title) title.textContent = victory ? winTitle : 'MISSION FAILED';
  if (summary) {
    summary.textContent = victory
      ? `${winDesc} Final Score: ${scoreStr}`
      : `G-Diffuser offline in Sector 0${level}. Score: ${scoreStr}`;
  }
  updateEndScreenButtons(doc, showRetry);
  doc.getElementById('hud')?.classList.remove('visible');
  const endEl = doc.getElementById('end-screen');
  if (endEl) {
    endEl.classList.toggle('defeat', !victory);
    endEl.classList.toggle('victory', Boolean(victory));
    endEl.classList.add('active');
  }
}

function resetCriticalDom(doc) {
  doc?.getElementById('crit-vignette')?.classList?.remove('active');
  doc?.getElementById('damage-arc')?.classList?.remove('active');
  doc?.getElementById('crit-banner')?.classList?.add('is-hidden');
}

function updateSectorBannerDom(doc, e) {
  const bannerEl = doc.getElementById('sector-banner');
  if (!bannerEl) return;
  const hudEl = doc.getElementById('hud');
  const veilEl = doc.getElementById('transition-veil');
  if (e.a) {
    const meta = formatSectorTransition(e.s1, e.s2);
    const eb = doc.getElementById('sector-eyebrow');
    const tl = doc.getElementById('sector-title');
    const nm = doc.getElementById('sector-name');
    const desc = doc.getElementById('sector-desc');
    const scoreOut = doc.getElementById('sector-score-val');
    const scoreSrc = doc.getElementById('score-val');
    if (eb) eb.textContent = meta.eyebrow;
    if (tl) tl.textContent = meta.code;
    if (nm) nm.textContent = meta.name;
    if (desc) desc.textContent = meta.desc;
    if (scoreOut && scoreSrc?.textContent) scoreOut.textContent = scoreSrc.textContent;
    resetCriticalDom(doc);
    veilEl?.classList?.add('in-sector-banner');
    hudEl?.classList?.add('in-transition');
    bannerEl.classList.add('active');
  } else {
    bannerEl.classList.remove('active');
    veilEl?.classList?.remove('in-sector-banner');
    hudEl?.classList?.remove('in-transition');
  }
}

const ATTRACT_VISUAL_EVENTS = new Set([
  SIM_EVENT.EXPOSURE_PULSE,
  SIM_EVENT.DESATURATE,
  SIM_EVENT.FOG_NEAR,
  SIM_EVENT.VFX_WATER_SPLASH,
]);

/**
 * Presentation-layer consumer draining the simulation outbox into WebAudio,
 * haptics, comms queue, PostFX uniforms, and HUD/mission DOM overlays.
 */
export function createOutboxConsumer({
  sound = null,
  audioEngine = null,
  comms = null,
  haptics = null,
  doc = typeof document !== 'undefined' ? document : null,
  isAttractMode = () => false,
  onExposurePulse = () => {},
  onDesaturate = () => {},
  onFogNear = () => {},
  onWaterSplash = () => {},
  onMissionEnd = null,
} = {}) {
  const audio = audioEngine || (sound ? createAudioEngine(null, sound) : null);

  const handlers = {
    [SIM_EVENT.HAPTIC_EXPLOSION]: () => haptics?.explosion?.(),
    [SIM_EVENT.HAPTIC_BOMB]: () => haptics?.bomb?.(),
    [SIM_EVENT.HAPTIC_DAMAGE]: () => haptics?.damage?.(),
    [SIM_EVENT.HAPTIC_IMPACT]: () => (haptics?.impact ? haptics.impact() : haptics?.damage?.()),
    [SIM_EVENT.HAPTIC_SHEAR]: () => (haptics?.shear ? haptics.shear() : haptics?.impact?.()),
    [SIM_EVENT.HAPTIC_LOCK]: () => haptics?.lock?.(),
    [SIM_EVENT.COMMS_PUSH]: (e) => comms?.pushComms?.(e.s1, e.s2, e.s3, e.a, e.b),
    [SIM_EVENT.EXPOSURE_PULSE]: (e) => onExposurePulse(e.a),
    [SIM_EVENT.DESATURATE]: (e) => onDesaturate(e.a),
    [SIM_EVENT.FOG_NEAR]: (e) => onFogNear(e.a),
    [SIM_EVENT.VFX_WATER_SPLASH]: (e) =>
      onWaterSplash(e.a, e.b, e.c, e.d, e.e || e.d, e.f || 0, e.g || 0, e.s1 || ''),
    [SIM_EVENT.DAMAGE_VIGNETTE]: (e) => {
      const el = doc?.getElementById('damage-vignette');
      if (el) el.style.opacity = String(e.a);
    },
    [SIM_EVENT.MISSION_UI_START]: () => {
      doc?.getElementById('start-screen')?.classList.remove('active');
      doc?.getElementById('end-screen')?.classList.remove('active');
      const retryBtn = doc?.getElementById('btn-retry-sector');
      if (retryBtn) retryBtn.style.display = 'none';
      const hudEl = doc?.getElementById('hud');
      hudEl?.classList?.remove('in-transition');
      hudEl?.classList?.add('visible');
      resetCriticalDom(doc);
    },
    [SIM_EVENT.MISSION_UI_END]: (e) => {
      if (doc) {
        resetCriticalDom(doc);
        doc.getElementById('hud')?.classList?.remove('in-transition');
        updateEndScreenDom(doc, e);
      }
      onMissionEnd?.({ victory: Boolean(e.a), level: e.d || 1, score: e.c || 0 });
    },
    [SIM_EVENT.TRANSITION_VEIL]: (e) => {
      const veilEl = doc?.getElementById('transition-veil');
      if (!veilEl) return;
      veilEl.style.background = e.s1 || '#ffffff';
      veilEl.style.opacity = e.a <= 0.002 ? '0' : e.a.toFixed(3);
    },
    [SIM_EVENT.SECTOR_BANNER]: (e) => {
      if (doc) updateSectorBannerDom(doc, e);
    },
    [SIM_EVENT.HAPTIC_ROLL]: () => haptics?.roll?.(),
  };

  function handle(slot) {
    if (isAttractMode()) {
      if (ATTRACT_VISUAL_EVENTS.has(slot.type)) handlers[slot.type]?.(slot);
      return;
    }
    if (audio?.processOutboxEvent(slot)) return;
    handlers[slot.type]?.(slot);
  }

  function flush(outbox) {
    outbox?.drain(handle);
  }

  return { flush, handle };
}
