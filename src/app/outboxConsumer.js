// @ts-check
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE } from '../core/gameFsm.js';
import { getSessionCaps } from '../core/sessionFsm.js';
import { createAudioEngine } from '../audio/AudioEngine.js';
import { computeMissionReport } from '../ui/statusStrings.js';
import { createEndScreenController } from '../ui/endScreen.js';
import { createSectorBannerController } from '../ui/sectorBanner.js';

/** Default shield percentage baseline when `runStats.minShield` is absent (%). */
const DEFAULT_MIN_SHIELD_PCT = 100;
/** Default combo multiplier reported when HUD run metrics are unavailable. */
const DEFAULT_BEST_COMBO = 1;

/** Events permitted during attract-mode playback (visual VFX only; audio/UI/haptics suppressed). */
const ATTRACT_VISUAL_EVENTS = new Set([
  SIM_EVENT.EXPOSURE_PULSE,
  SIM_EVENT.DESATURATE,
  SIM_EVENT.FOG_NEAR,
  SIM_EVENT.VFX_WATER_SPLASH,
  SIM_EVENT.VFX_RING_COLLECT,
]);

/** BGM state-sync events still processed while silently seeking a replay timeline. */
const SILENT_SEEK_BGM_EVENTS = new Set([
  SIM_EVENT.AUDIO_RESET_BGM,
  SIM_EVENT.AUDIO_UPDATE_BGM,
  SIM_EVENT.AUDIO_CROSSFADE_BGM,
  SIM_EVENT.AUDIO_SILENCE_ENGINE,
]);

function resolveUiScreens(uiScreens, doc) {
  if (uiScreens) return uiScreens;
  if (doc === null) return { endScreen: null, sectorBanner: null };
  const opts = doc === undefined ? {} : { doc };
  return { endScreen: createEndScreenController(opts), sectorBanner: createSectorBannerController(opts) };
}

/**
 * @typedef {Object} OutboxConsumer
 * @property {(outbox: any) => void} flush Drains all pending simulation events and syncs audio speed.
 * @property {(outbox: any) => void} flushSilentBgm Drains only BGM state-tracking events during silent replay seeks.
 * @property {(slot: any) => void} handle Dispatches a single simulation outbox slot.
 */

/**
 * Creates the presentation-side outbox consumer bridging pure simulation events to
 * AudioEngine, haptics, comms, post-FX, water VFX, and mission UI screens.
 *
 * @param {Record<string, any>} [cfg] Consumer dependencies and event callbacks.
 * @returns {OutboxConsumer} Outbox consumer controller.
 */
export function createOutboxConsumer(cfg = {}) {
  const {
    sound = null,
    audioEngine = null,
    comms = null,
    haptics = null,
    state = null,
    getRunMetrics = null,
  } = cfg;
  const {
    uiScreens = null,
    doc = undefined,
    isAttractMode = () => false,
    isReplayMode = () => false,
    onExposurePulse = () => {},
  } = cfg;
  const { onDesaturate = () => {}, onFogNear = () => {}, onWaterSplash = () => {}, onRingCollect = null } = cfg;
  const { onScorePop = null, onMissionEnd = null, onMissionStart = null } = cfg;

  const audio = audioEngine || (sound ? createAudioEngine(null, sound) : null);
  const { endScreen, sectorBanner } = resolveUiScreens(uiScreens, doc);
  const tracker = { startSimTime: 0, shotsFired: 0, shotsHit: 0 };

  function buildEndReport(e) {
    const m = getRunMetrics?.() || {};
    const simNow = state?.simTime || 0;
    const simBestCombo = state?.bestCombo;
    const simDamageTaken = state?.checkpointPartialStats ? undefined : state?.runStats?.damageTaken;
    const minShieldFallback = Math.max(
      0,
      DEFAULT_MIN_SHIELD_PCT - (state?.runStats?.minShield ?? DEFAULT_MIN_SHIELD_PCT)
    );
    return computeMissionReport({
      victory: Boolean(e.a),
      retryLevel: e.b || 0,
      score: e.c || 0,
      level: e.d || state?.level || 1,
      runStats: state?.runStats || null,
      runTimeSec: simNow >= tracker.startSimTime ? simNow - tracker.startSimTime : simNow,
      bestCombo:
        Number.isFinite(simBestCombo) && simBestCombo >= 1 ? simBestCombo : m.bestCombo || DEFAULT_BEST_COMBO,
      shotsFired: tracker.shotsFired,
      shotsHit: tracker.shotsHit,
      damageTaken: state?.checkpointPartialStats
        ? minShieldFallback
        : Number.isFinite(simDamageTaken)
          ? simDamageTaken
          : (m.damageTaken ?? minShieldFallback),
      bombsLeft: state?.bombs ?? 0,
      impactType: state?.shipDamage?.lastEvent?.impactType || null,
      phase: state?.fsm?.activePhase || state?.phase || 1,
      takeoverMode: Boolean(state?.takeoverMode),
    });
  }

  /** @type {Record<number, (e: any) => void>} */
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
      tracker.shotsFired = tracker.shotsHit = 0;
      endScreen?.hide?.();
      sectorBanner?.showMissionHud?.();
      onMissionStart?.();
    },
    [SIM_EVENT.MISSION_UI_END]: (e) => {
      const report = buildEndReport(e);
      const extra = onMissionEnd?.({ victory: Boolean(e.a), level: e.d || 1, score: e.c || 0, report });
      if (!isReplayMode()) {
        sectorBanner?.hideMissionHud?.();
        const payload = { victory: Boolean(e.a), showRetry: Boolean(e.b), report };
        if (extra && typeof extra === 'object') Object.assign(payload, extra);
        endScreen?.show?.(payload);
      }
    },
    [SIM_EVENT.TRANSITION_VEIL]: (e) => {
      const blocked =
        state?.fsm?.current === GAME_STATE.PAUSED_PHOTO ||
        (state?.session && !getSessionCaps(state.session.current).allowTransitionVeil);
      sectorBanner?.setTransitionVeil?.(blocked ? 0 : e.a, blocked ? '#ffffff' : e.s1);
    },
    [SIM_EVENT.SECTOR_BANNER]: (e) =>
      e.a ? sectorBanner?.showBanner?.(e.s1, e.s2, state?.score || 0) : sectorBanner?.hideBanner?.(),
  };

  function handle(slot) {
    if (isAttractMode()) {
      if (ATTRACT_VISUAL_EVENTS.has(slot.type)) handlers[slot.type]?.(slot);
      return;
    }
    if (slot.type === SIM_EVENT.AUDIO_LASER) tracker.shotsFired += Math.max(1, slot.a | 0);
    else if (slot.type === SIM_EVENT.AUDIO_HOMING) tracker.shotsFired += 1;
    else if (slot.type === SIM_EVENT.AUDIO_HIT) tracker.shotsHit += 1;
    if (audio?.processOutboxEvent(slot, state?.simTime ?? null)) return;
    handlers[slot.type]?.(slot);
  }

  return {
    flush: (outbox) => {
      if (state && Number.isFinite(state.debugSpeedMul)) audio?.setSimSpeed?.(state.debugSpeedMul);
      outbox?.drain(handle);
    },
    flushSilentBgm: (outbox) =>
      outbox?.drain((s) => {
        if (s.type === SIM_EVENT.FOG_NEAR) onFogNear(s.a);
        else if (SILENT_SEEK_BGM_EVENTS.has(s.type)) audio?.processOutboxEvent(s, state?.simTime ?? null);
      }),
    handle,
  };
}
