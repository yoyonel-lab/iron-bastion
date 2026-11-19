import { SIM_EVENT } from '../core/outbox.js';

const END_WIN_META = {
  1: ['IRON BASTION SUNK', 'Carrier destroyed! Sector 01 secured.'],
  2: ['RED CANYON LIBERATED', 'Both sectors cleared! Arizona Canyon secured.'],
  3: ['AMAZONIAN CANOPY LIBERATED', 'All 3 sectors cleared! Guiana Amazon & Mecha-Boa defeated.'],
};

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
  const retryBtn = doc.getElementById('btn-retry-sector');
  if (retryBtn) {
    retryBtn.style.display = showRetry ? '' : 'none';
    if (showRetry) retryBtn.textContent = `Retry Sector 0${showRetry}`;
  }
  doc.getElementById('end-screen')?.classList.add('active');
}

function updateSectorBannerDom(doc, e) {
  const bannerEl = doc.getElementById('sector-banner');
  if (!bannerEl) return;
  if (e.a) {
    const eb = doc.getElementById('sector-eyebrow');
    const tl = doc.getElementById('sector-title');
    if (eb && e.s1) eb.textContent = e.s1;
    if (tl && e.s2) tl.textContent = e.s2;
    bannerEl.classList.add('active');
  } else {
    bannerEl.classList.remove('active');
  }
}

/**
 * Presentation-layer consumer draining the simulation outbox into WebAudio,
 * haptics, comms queue, PostFX uniforms, and HUD/mission DOM overlays.
 */
export function createOutboxConsumer({
  sound = null,
  comms = null,
  haptics = null,
  doc = typeof document !== 'undefined' ? document : null,
  onExposurePulse = () => {},
  onFogNear = () => {},
} = {}) {
  const handlers = {
    [SIM_EVENT.AUDIO_INIT]: () => sound?.init?.(),
    [SIM_EVENT.AUDIO_RESET_BGM]: () => sound?.resetBgm?.(),
    [SIM_EVENT.AUDIO_UI_CLICK]: (e) => sound?.playUiClick?.(e.a),
    [SIM_EVENT.AUDIO_THRUST]: (e) => sound?.setThrust?.(e.a, Boolean(e.b)),
    [SIM_EVENT.AUDIO_BOOST]: () => sound?.playBoost?.(),
    [SIM_EVENT.AUDIO_BRAKE]: () => sound?.playBrake?.(),
    [SIM_EVENT.AUDIO_UPDATE_BGM]: (e) => sound?.updateBGM?.(Boolean(e.a), Boolean(e.b), e.c),
    [SIM_EVENT.AUDIO_LASER]: (e) => sound?.playLaser?.(e.a, e.b),
    [SIM_EVENT.AUDIO_HOMING]: () => sound?.playHomingRelease?.(),
    [SIM_EVENT.AUDIO_ENEMY_FIRE]: (e) => sound?.playEnemyFire?.(e.a, e.b),
    [SIM_EVENT.AUDIO_EXPLOSION]: (e) => sound?.playExplosion?.(e.s1, e.a, e.b),
    [SIM_EVENT.AUDIO_NOVA_BOMB]: () => sound?.playNovaBomb?.(),
    [SIM_EVENT.AUDIO_DEFLECT]: () => sound?.playDeflect?.(),
    [SIM_EVENT.AUDIO_DAMAGE]: () => sound?.playDamage?.(),
    [SIM_EVENT.AUDIO_HIT]: (e) => sound?.playHit?.(Boolean(e.a), e.b, e.c),
    [SIM_EVENT.AUDIO_LOW_SHIELD]: () => sound?.playLowShieldAlert?.(),
    [SIM_EVENT.AUDIO_LOCK_CHIRP]: () => sound?.playLockChirp?.(),
    [SIM_EVENT.AUDIO_RING_CHIME]: (e) => sound?.playRingChime?.(Boolean(e.a)),
    [SIM_EVENT.AUDIO_FLYBY]: (e) => sound?.playDopplerFlyby?.(e.a, Boolean(e.b)),
    [SIM_EVENT.AUDIO_FANFARE]: (e) => sound?.playFanfare?.(Boolean(e.a)),
    [SIM_EVENT.AUDIO_CROSSFADE_BGM]: (e) => sound?.crossfadeBgm?.(e.a),
    [SIM_EVENT.AUDIO_STINGER]: (e) => sound?.playStinger?.(e.s1),
    [SIM_EVENT.AUDIO_BOSS_BEAM_CHARGE]: () => sound?.playBossBeamCharge?.(),
    [SIM_EVENT.AUDIO_BOSS_BEAM_FIRE]: () => sound?.playBossBeamFire?.(),
    [SIM_EVENT.AUDIO_SILENCE_ENGINE]: () => sound?.silenceEngine?.(),
    [SIM_EVENT.HAPTIC_EXPLOSION]: () => haptics?.explosion?.(),
    [SIM_EVENT.HAPTIC_BOMB]: () => haptics?.bomb?.(),
    [SIM_EVENT.HAPTIC_DAMAGE]: () => haptics?.damage?.(),
    [SIM_EVENT.HAPTIC_LOCK]: () => haptics?.lock?.(),
    [SIM_EVENT.COMMS_PUSH]: (e) => comms?.pushComms?.(e.s1, e.s2, e.s3, e.a, e.b),
    [SIM_EVENT.EXPOSURE_PULSE]: (e) => onExposurePulse(e.a),
    [SIM_EVENT.FOG_NEAR]: (e) => onFogNear(e.a),
    [SIM_EVENT.DAMAGE_VIGNETTE]: (e) => {
      const el = doc?.getElementById('damage-vignette');
      if (el) el.style.opacity = String(e.a);
    },
    [SIM_EVENT.MISSION_UI_START]: () => {
      doc?.getElementById('start-screen')?.classList.remove('active');
      doc?.getElementById('end-screen')?.classList.remove('active');
      const retryBtn = doc?.getElementById('btn-retry-sector');
      if (retryBtn) retryBtn.style.display = 'none';
      doc?.getElementById('hud')?.classList.add('visible');
    },
    [SIM_EVENT.MISSION_UI_END]: (e) => {
      if (doc) updateEndScreenDom(doc, e);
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
    [SIM_EVENT.AUDIO_ROLL]: () => sound?.playBarrelRoll?.(),
    [SIM_EVENT.HAPTIC_ROLL]: () => haptics?.roll?.(),
  };

  function handle(slot) {
    handlers[slot.type]?.(slot);
  }

  function flush(outbox) {
    outbox?.drain(handle);
  }

  return { flush, handle };
}
