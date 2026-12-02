import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE } from '../core/gameFsm.js';
import { getSessionCaps } from '../core/sessionFsm.js';
import { createAudioEngine } from '../audio/AudioEngine.js';
import { computeMissionReport } from '../ui/statusStrings.js';
import { createEndScreenController } from '../ui/endScreen.js';
import { createSectorBannerController } from '../ui/sectorBanner.js';

const ATTRACT_VISUAL_EVENTS = new Set([
  SIM_EVENT.EXPOSURE_PULSE,
  SIM_EVENT.DESATURATE,
  SIM_EVENT.FOG_NEAR,
  SIM_EVENT.VFX_WATER_SPLASH,
  SIM_EVENT.VFX_RING_COLLECT,
]);

const SILENT_SEEK_BGM_EVENTS = new Set([
  SIM_EVENT.AUDIO_RESET_BGM,
  SIM_EVENT.AUDIO_UPDATE_BGM,
  SIM_EVENT.AUDIO_CROSSFADE_BGM,
]);

function resolveUiScreens(uiScreens, doc) {
  if (uiScreens) return uiScreens;
  if (doc === null) return { endScreen: null, sectorBanner: null };
  const opts = doc === undefined ? {} : { doc };
  return {
    endScreen: createEndScreenController(opts),
    sectorBanner: createSectorBannerController(opts),
  };
}

/**
 * Presentation-layer consumer draining the simulation outbox into WebAudio,
 * haptics, comms queue, PostFX uniforms, and UI screen controllers (zero direct DOM access).
 */
export function createOutboxConsumer({
  sound = null,
  audioEngine = null,
  comms = null,
  haptics = null,
  state = null,
  getRunMetrics = null,
  uiScreens = null,
  doc = undefined,
  isAttractMode = () => false,
  onExposurePulse = () => {},
  onDesaturate = () => {},
  onFogNear = () => {},
  onWaterSplash = () => {},
  onRingCollect = null,
  onScorePop = null,
  onMissionEnd = null,
  onMissionStart = null,
} = {}) {
  const audio = audioEngine || (sound ? createAudioEngine(null, sound) : null);
  const { endScreen, sectorBanner } = resolveUiScreens(uiScreens, doc);
  const tracker = { startSimTime: 0, shotsFired: 0, shotsHit: 0 };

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
    [SIM_EVENT.HAPTIC_ROLL]: () => haptics?.roll?.(),
    [SIM_EVENT.COMMS_PUSH]: (e) => comms?.pushComms?.(e.s1, e.s2, e.s3, e.a, e.b),
    [SIM_EVENT.EXPOSURE_PULSE]: (e) => onExposurePulse(e.a),
    [SIM_EVENT.DESATURATE]: (e) => onDesaturate(e.a),
    [SIM_EVENT.FOG_NEAR]: (e) => onFogNear(e.a),
    [SIM_EVENT.VFX_WATER_SPLASH]: (e) =>
      onWaterSplash(e.a, e.b, e.c, e.d, e.e || e.d, e.f || 0, e.g || 0, e.s1 || ''),
    [SIM_EVENT.VFX_RING_COLLECT]: (e) => onRingCollect?.(e.a, e.b, e.c, Boolean(e.d), e.e || 0),
    [SIM_EVENT.SCORE_POP]: (e) => onScorePop?.(e.a, e.b, e.c, e.d),
    [SIM_EVENT.DAMAGE_VIGNETTE]: (e) => sectorBanner?.setDamageVignette?.(e.a),
    [SIM_EVENT.MISSION_UI_START]: () => {
      tracker.startSimTime = state?.simTime || 0;
      tracker.shotsFired = 0;
      tracker.shotsHit = 0;
      endScreen?.hide?.();
      sectorBanner?.showMissionHud?.();
      onMissionStart?.();
    },
    [SIM_EVENT.MISSION_UI_END]: (e) => {
      const report = buildEndReport(e);
      sectorBanner?.hideMissionHud?.();
      endScreen?.show?.({ victory: Boolean(e.a), showRetry: Boolean(e.b), report });
      onMissionEnd?.({ victory: Boolean(e.a), level: e.d || 1, score: e.c || 0, report });
    },
    [SIM_EVENT.TRANSITION_VEIL]: (e) => {
      const veilBlocked =
        state?.fsm?.current === GAME_STATE.PAUSED_PHOTO ||
        (state?.session && !getSessionCaps(state.session.current).allowTransitionVeil);
      sectorBanner?.setTransitionVeil?.(veilBlocked ? 0 : e.a, veilBlocked ? '#ffffff' : e.s1);
    },
    [SIM_EVENT.SECTOR_BANNER]: (e) => {
      if (e.a) sectorBanner?.showBanner?.(e.s1, e.s2, state?.score || 0);
      else sectorBanner?.hideBanner?.();
    },
  };

  function trackCombatTelemetry(slot) {
    if (slot.type === SIM_EVENT.AUDIO_LASER) tracker.shotsFired += Math.max(1, slot.a | 0);
    else if (slot.type === SIM_EVENT.AUDIO_HOMING) tracker.shotsFired += 1;
    else if (slot.type === SIM_EVENT.AUDIO_HIT) tracker.shotsHit += 1;
  }

  function handle(slot) {
    if (isAttractMode()) {
      if (ATTRACT_VISUAL_EVENTS.has(slot.type)) handlers[slot.type]?.(slot);
      return;
    }
    trackCombatTelemetry(slot);
    if (audio?.processOutboxEvent(slot, state?.simTime ?? null)) return;
    handlers[slot.type]?.(slot);
  }

  function handleSilentBgm(slot) {
    if (!SILENT_SEEK_BGM_EVENTS.has(slot.type)) return;
    audio?.processOutboxEvent(slot, state?.simTime ?? null);
  }

  function flush(outbox) {
    if (state && Number.isFinite(state.debugSpeedMul)) {
      audio?.setSimSpeed?.(state.debugSpeedMul);
    }
    outbox?.drain(handle);
  }

  function flushSilentBgm(outbox) {
    outbox?.drain(handleSilentBgm);
  }

  return { flush, flushSilentBgm, handle };
}
