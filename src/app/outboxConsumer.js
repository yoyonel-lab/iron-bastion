import { SIM_EVENT } from '../core/outbox.js';
import { createAudioEngine } from '../audio/AudioEngine.js';
import { computeMissionReport, formatSectorTransition } from '../ui/statusStrings.js';

function setElText(doc, id, text) {
  const el = doc.getElementById(id);
  if (el) el.textContent = text;
}

function setButtonWithKeys(doc, btn, label, keys = []) {
  if (typeof doc.createElement === 'function' && typeof btn.replaceChildren === 'function') {
    const nodes = [typeof doc.createTextNode === 'function' ? doc.createTextNode(`${label} `) : label];
    for (const k of keys) {
      const kbd = doc.createElement('kbd');
      kbd.textContent = k;
      nodes.push(kbd);
    }
    btn.replaceChildren(...nodes);
    return;
  }
  btn.textContent = keys.length > 0 ? `${label} [${keys.join(' / ')}]` : label;
}

function syncNextSectorButton(doc, nextSector) {
  const nextBtn = doc.getElementById('btn-next-sector');
  if (!nextBtn) return;
  const hasNext = Boolean(nextSector);
  nextBtn.classList.toggle('is-hidden', !hasNext);
  if (!hasNext) return;
  nextBtn.textContent = nextSector.label;
  if (nextBtn.dataset) nextBtn.dataset.nextLevel = String(nextSector.level);
}

function updateEndScreenButtons(doc, showRetry, report) {
  const retryBtn = doc.getElementById('btn-retry-sector');
  const replayBtn = doc.getElementById('btn-replay');
  if (retryBtn) {
    retryBtn.classList?.toggle?.('is-hidden', !showRetry);
    if (showRetry) {
      retryBtn.classList.add('btn');
      retryBtn.classList.remove('ghost');
      setButtonWithKeys(doc, retryBtn, report.retrySectorLabel, ['ENTER']);
    }
  }
  if (replayBtn) {
    replayBtn.classList.add('btn');
    replayBtn.classList.toggle('ghost', Boolean(showRetry));
    setButtonWithKeys(doc, replayBtn, showRetry ? 'NEW RUN' : 'FLY AGAIN', showRetry ? [] : ['ENTER', 'R']);
  }
  syncNextSectorButton(doc, report.nextSector);
}

function populateVictoryReportDom(doc, report) {
  const badgeEl = doc.getElementById('end-rank-badge');
  if (badgeEl) {
    badgeEl.textContent = report.rank.letter;
    badgeEl.classList?.toggle('rank-s-plus', report.rank.letter === 'S+');
  }
  setElText(doc, 'end-rank-title', report.rank.title);
  setElText(doc, 'end-rank-criteria', report.rank.ratingLine);
  setElText(doc, 'end-stat-time', report.stats.timeStr);
  setElText(doc, 'end-stat-kills', report.stats.kills);
  setElText(doc, 'end-stat-acc', report.stats.accuracyStr);
  setElText(doc, 'end-stat-dmg', report.stats.damageStr);
  setElText(doc, 'end-stat-bombs', report.stats.bombsLeftStr);
  setElText(doc, 'end-stat-score', report.stats.scoreStr);
  setElText(doc, 'end-bd-base-lbl', report.breakdown.baseLabel);
  setElText(doc, 'end-bd-base-val', report.breakdown.baseText);
  setElText(doc, 'end-bd-combo-lbl', report.breakdown.comboLabel);
  setElText(doc, 'end-bd-combo-val', report.breakdown.comboText);
  setElText(doc, 'end-bd-nohit-val', report.breakdown.noHitText);
  setElText(doc, 'end-bd-boss-val', report.breakdown.bossText);
  setElText(doc, 'end-bd-total-val', report.breakdown.totalText);
}

function populateDefeatReportDom(doc, report) {
  setElText(doc, 'end-tip-text', report.tip);
  setElText(doc, 'end-fail-time', report.stats.timeStr);
  setElText(doc, 'end-fail-kills', report.stats.kills);
  setElText(doc, 'end-fail-combo', report.stats.comboStr);
  setElText(doc, 'end-fail-score', report.stats.scoreStr);
}

function updateEndScreenDom(doc, { a: victory, b: showRetry }, report) {
  setElText(doc, 'end-eyebrow', report.eyebrow);
  setElText(doc, 'end-title', report.title);
  setElText(doc, 'end-summary', report.subtitle);

  const card = doc.getElementById('end-report-card');
  card?.classList?.toggle('ok', Boolean(victory));
  card?.classList?.toggle('bad', !victory);

  doc.getElementById('end-victory-body')?.classList?.toggle('is-hidden', !victory);
  doc.getElementById('end-defeat-body')?.classList?.toggle('is-hidden', Boolean(victory));

  if (victory) populateVictoryReportDom(doc, report);
  else populateDefeatReportDom(doc, report);

  updateEndScreenButtons(doc, showRetry, report);
  doc.getElementById('hud')?.classList.remove('visible');
  const endEl = doc.getElementById('end-screen');
  if (endEl) {
    endEl.classList.toggle('defeat', !victory);
    endEl.classList.toggle('victory', Boolean(victory));
    endEl.classList.add('active');
    endEl.setAttribute?.('aria-hidden', 'false');
  }
  const primaryBtn = showRetry ? doc.getElementById('btn-retry-sector') : doc.getElementById('btn-replay');
  primaryBtn?.focus?.();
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
  state = null,
  getRunMetrics = null,
  doc = typeof document !== 'undefined' ? document : null,
  isAttractMode = () => false,
  onExposurePulse = () => {},
  onDesaturate = () => {},
  onFogNear = () => {},
  onWaterSplash = () => {},
  onScorePop = null,
  onMissionEnd = null,
} = {}) {
  const audio = audioEngine || (sound ? createAudioEngine(null, sound) : null);
  const tracker = { startSimTime: 0, shotsFired: 0, shotsHit: 0 };
  let lastDmgOpacity = '';
  let lastVeilOpacity = '';
  let lastVeilBg = '';

  function buildEndReport(e) {
    const hudMetrics = getRunMetrics?.() || {};
    const simNow = state?.simTime || 0;
    const elapsed = simNow >= tracker.startSimTime ? simNow - tracker.startSimTime : simNow;
    return computeMissionReport({
      victory: Boolean(e.a),
      retryLevel: e.b || 0,
      score: e.c || 0,
      level: e.d || state?.level || 1,
      runStats: state?.runStats || null,
      runTimeSec: elapsed,
      bestCombo: hudMetrics.bestCombo || 1,
      shotsFired: tracker.shotsFired,
      shotsHit: tracker.shotsHit,
      damageTaken: hudMetrics.damageTaken ?? Math.max(0, 100 - (state?.runStats?.minShield ?? 100)),
      bombsLeft: state?.bombs ?? 0,
      impactType: state?.shipDamage?.lastEvent?.impactType || null,
      phase: state?.fsm?.activePhase || state?.phase || 1,
    });
  }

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
    [SIM_EVENT.SCORE_POP]: (e) => onScorePop?.(e.a, e.b, e.c, e.d),
    [SIM_EVENT.DAMAGE_VIGNETTE]: (e) => {
      const nextOp = String(e.a);
      if (nextOp === lastDmgOpacity) return;
      const el = doc?.getElementById('damage-vignette');
      if (el) {
        lastDmgOpacity = nextOp;
        el.style.opacity = nextOp;
      }
    },
    [SIM_EVENT.MISSION_UI_START]: () => {
      tracker.startSimTime = state?.simTime || 0;
      tracker.shotsFired = 0;
      tracker.shotsHit = 0;
      doc?.getElementById('start-screen')?.classList.remove('active');
      const endEl = doc?.getElementById('end-screen');
      endEl?.classList.remove('active');
      endEl?.setAttribute?.('aria-hidden', 'true');
      const retryBtn = doc?.getElementById('btn-retry-sector');
      retryBtn?.classList?.add('is-hidden');
      const hudEl = doc?.getElementById('hud');
      hudEl?.classList?.remove('in-transition');
      hudEl?.classList?.add('visible');
      resetCriticalDom(doc);
    },
    [SIM_EVENT.MISSION_UI_END]: (e) => {
      const report = buildEndReport(e);
      if (doc) {
        resetCriticalDom(doc);
        doc.getElementById('hud')?.classList?.remove('in-transition');
        updateEndScreenDom(doc, e, report);
      }
      onMissionEnd?.({ victory: Boolean(e.a), level: e.d || 1, score: e.c || 0, report });
    },
    [SIM_EVENT.TRANSITION_VEIL]: (e) => {
      const nextBg = e.s1 || '#ffffff';
      const nextOp = e.a <= 0.002 ? '0' : e.a.toFixed(3);
      if (nextBg === lastVeilBg && nextOp === lastVeilOpacity) return;
      const veilEl = doc?.getElementById('transition-veil');
      if (!veilEl) return;
      if (nextBg !== lastVeilBg) {
        lastVeilBg = nextBg;
        veilEl.style.background = nextBg;
      }
      if (nextOp !== lastVeilOpacity) {
        lastVeilOpacity = nextOp;
        veilEl.style.opacity = nextOp;
      }
    },
    [SIM_EVENT.SECTOR_BANNER]: (e) => {
      if (doc) updateSectorBannerDom(doc, e);
    },
    [SIM_EVENT.HAPTIC_ROLL]: () => haptics?.roll?.(),
  };

  function trackCombatTelemetry(slot) {
    if (slot.type === SIM_EVENT.AUDIO_LASER) tracker.shotsFired += 1;
    else if (slot.type === SIM_EVENT.AUDIO_HOMING) tracker.shotsFired += 1;
    else if (slot.type === SIM_EVENT.AUDIO_HIT) tracker.shotsHit += 1;
  }

  function handle(slot) {
    if (isAttractMode()) {
      if (ATTRACT_VISUAL_EVENTS.has(slot.type)) handlers[slot.type]?.(slot);
      return;
    }
    trackCombatTelemetry(slot);
    if (audio?.processOutboxEvent(slot)) return;
    handlers[slot.type]?.(slot);
  }

  function flush(outbox) {
    outbox?.drain(handle);
  }

  return { flush, handle };
}
