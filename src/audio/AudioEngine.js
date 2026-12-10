import { SIM_EVENT } from '../core/outbox.js';
import { SoundEngine } from './SoundEngine.js';

const FAST_FORWARD_ALLOWED_EVENTS = new Set([
  SIM_EVENT.AUDIO_RESET_BGM,
  SIM_EVENT.AUDIO_UPDATE_BGM,
  SIM_EVENT.AUDIO_CROSSFADE_BGM,
  SIM_EVENT.AUDIO_SILENCE_ENGINE,
]);

/**
 * Centralized Audio Engine facade:
 * - Owns the underlying SoundEngine WebAudio synthesizer
 * - Centralizes all outbox audio event routing & normalization
 * - Provides a single uniform API for UI, input, comms, photo mode, and settings
 */
export function createAudioEngine(settings, sound = new SoundEngine(settings)) {
  const outboxHandlers = {
    [SIM_EVENT.AUDIO_INIT]: () => sound?.init?.(),
    [SIM_EVENT.AUDIO_RESET_BGM]: () => sound?.resetBgm?.(),
    [SIM_EVENT.AUDIO_UI_CLICK]: (e) => sound?.playUiClick?.(e.a),
    [SIM_EVENT.AUDIO_THRUST]: (e) => sound?.setThrust?.(e.a, Boolean(e.b)),
    [SIM_EVENT.AUDIO_BOOST]: () => sound?.playBoost?.(),
    [SIM_EVENT.AUDIO_BRAKE]: () => sound?.playBrake?.(),
    [SIM_EVENT.AUDIO_UPDATE_BGM]: (e, simTime) => sound?.updateBGM?.(Boolean(e.a), Boolean(e.b), e.c, simTime),
    [SIM_EVENT.AUDIO_LASER]: (e) => sound?.playLaser?.(e.a, e.b),
    [SIM_EVENT.AUDIO_HOMING]: () => sound?.playHomingRelease?.(),
    [SIM_EVENT.AUDIO_ENEMY_FIRE]: (e) => sound?.playEnemyFire?.(e.a, e.b),
    [SIM_EVENT.AUDIO_EXPLOSION]: (e) => sound?.playExplosion?.(e.s1, e.a, e.b),
    [SIM_EVENT.AUDIO_NOVA_BOMB]: () => sound?.playNovaBomb?.(),
    [SIM_EVENT.AUDIO_DEFLECT]: () => sound?.playDeflect?.(),
    [SIM_EVENT.AUDIO_ARMOR_RICOCHET]: (e) => sound?.playArmorRicochet?.(e.a, e.b),
    [SIM_EVENT.AUDIO_DAMAGE]: () => sound?.playDamage?.(),
    [SIM_EVENT.AUDIO_HIT]: (e) => sound?.playHit?.(Boolean(e.a), e.b, e.c),
    [SIM_EVENT.AUDIO_LOW_SHIELD]: () => sound?.playLowShieldAlert?.(),
    [SIM_EVENT.AUDIO_LOCK_CHIRP]: () => sound?.playLockChirp?.(),
    [SIM_EVENT.AUDIO_RING_CHIME]: (e) => sound?.playRingChime?.(Boolean(e.a)),
    [SIM_EVENT.AUDIO_FLYBY]: (e) => sound?.playDopplerFlyby?.(e.a, Boolean(e.b)),
    [SIM_EVENT.AUDIO_FANFARE]: (e) => sound?.playFanfare?.(Boolean(e.a)),
    [SIM_EVENT.AUDIO_CROSSFADE_BGM]: (e, simTime) => sound?.crossfadeBgm?.(e.a, simTime),
    [SIM_EVENT.AUDIO_STINGER]: (e) => sound?.playStinger?.(e.s1),
    [SIM_EVENT.AUDIO_BOSS_BEAM_CHARGE]: () => sound?.playBossBeamCharge?.(),
    [SIM_EVENT.AUDIO_BOSS_BEAM_FIRE]: () => sound?.playBossBeamFire?.(),
    [SIM_EVENT.AUDIO_SILENCE_ENGINE]: () => sound?.silenceEngine?.(),
    [SIM_EVENT.AUDIO_ROLL]: () => sound?.playBarrelRoll?.(),
    [SIM_EVENT.AUDIO_PART_SHEAR]: (e) => sound?.playPartShear?.(e.a, Boolean(e.b)),
    [SIM_EVENT.AUDIO_PART_REPAIR]: () => sound?.playPartRepair?.(),
    [SIM_EVENT.AUDIO_WATER_SPLASH]: (e) => sound?.playWaterSplash?.(e.a, e.b, e.c),
  };

  function processOutboxEvent(slot, simTime = null) {
    const handler = outboxHandlers[slot.type];
    if (!handler) return false;
    if (
      (sound?._silentSeek === true || sound?._fastForwardMuted === true) &&
      !FAST_FORWARD_ALLOWED_EVENTS.has(slot.type)
    ) {
      return true;
    }
    handler(slot, simTime);
    return true;
  }

  const applySettings = () => {
    if (settings && typeof settings.bgmOrchestral === 'boolean') {
      sound?.setBgmSynthMode?.(settings.bgmOrchestral ? 'ORCHESTRAL' : 'SYNTH');
    }
    sound?.syncPresetGraph?.();
    sound?.applyVolumes?.();
  };

  return {
    sound,
    init: () => sound?.init?.(),
    prewarmBuffers: (sampleRate) => sound?.prewarmBuffers?.(sampleRate),
    prewarmBuffersAsync: (sampleRate, opts) => sound?.prewarmBuffersAsync?.(sampleRate, opts),
    ensureScore: (key) => sound?.ensureScore?.(key) ?? Promise.resolve(false),
    ensurePhase1Score: () => sound?.ensurePhase1Score?.() ?? Promise.resolve(false),
    ensureBoss1Score: () => sound?.ensureBoss1Score?.() ?? Promise.resolve(false),
    ensureLevel2Scores: () => sound?.ensureLevel2Scores?.() ?? Promise.resolve(false),
    ensureLevel3Scores: () => sound?.ensureLevel3Scores?.() ?? Promise.resolve(false),
    ensureAllScores: () => sound?.ensureAllScores?.() ?? Promise.resolve(false),
    ensureSoundBank: () => sound?.ensureSoundBank?.() ?? Promise.resolve(false),
    setBgmSynthMode: (mode) => sound?.setBgmSynthMode?.(mode) ?? 'ORCHESTRAL',
    getBgmSynthMode: () => sound?.bgmSynthMode ?? 'ORCHESTRAL',
    processOutboxEvent,
    applySettings,
    syncSettings: applySettings,
    syncPresetGraph: () => sound?.syncPresetGraph?.(),
    applyVolumes: () => sound?.applyVolumes?.(),
    toggleBgm: () => sound?.toggleBgm?.(),
    toggleMute: () => sound?.toggleMute?.(),
    isBgmEnabled: () => sound?.bgmEnabled !== false,
    isMuted: () => Boolean(sound?.muted),
    getAudioState: () => ({ bgmEnabled: sound?.bgmEnabled !== false, muted: Boolean(sound?.muted) }),
    setPauseDuck: (active) => sound?.setPauseDuck?.(Boolean(active)) ?? false,
    setSimSpeed: (mul) => sound?.setSimSpeed?.(mul) ?? 1,
    setSilentSeek: (active) => sound?.setSilentSeek?.(Boolean(active)) ?? false,
    flushBgmVoices: (opts) => sound?.flushBgmVoices?.(opts) ?? 0,
    resyncBgm: (simTimeSec = null) => sound?.resyncBgm?.(simTimeSec),
    getBgmLogicalSnapshot: () => sound?.getBgmLogicalSnapshot?.() ?? null,
    restoreBgmLogicalSnapshot: (snap, simTimeSec = null) => sound?.restoreBgmLogicalSnapshot?.(snap, simTimeSec),
    getBgmState: () => sound?.getBgmState?.() ?? null,
    silenceEngine: () => sound?.silenceEngine?.(),
    playUiClick: (freq) => sound?.playUiClick?.(freq),
    playBarrelRoll: () => sound?.playBarrelRoll?.(),
    duckForComms: () => sound?.duckForComms?.(),
    playCommsChirp: (speaker) => sound?.playCommsChirp?.(speaker),
    playVoiceBleep: (pitch) => sound?.playVoiceBleep?.(pitch),
    getStats: () => sound?.getStats?.() ?? null,
    dispose: () => sound?.dispose?.(),
  };
}
