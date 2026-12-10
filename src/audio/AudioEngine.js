import { SIM_EVENT } from '../core/outbox.js';

const FAST_FORWARD_ALLOWED_EVENTS = new Set([
  SIM_EVENT.AUDIO_RESET_BGM,
  SIM_EVENT.AUDIO_UPDATE_BGM,
  SIM_EVENT.AUDIO_CROSSFADE_BGM,
  SIM_EVENT.AUDIO_SILENCE_ENGINE,
]);

/**
 * Centralized Audio Engine facade:
 * - Lazily loads the underlying SoundEngine WebAudio synthesizer post-TTI or on first gesture
 *   (or binds an injected `sound` instance synchronously for tests/headless harnesses)
 * - Centralizes all outbox audio event routing & normalization
 * - Provides a single uniform API for UI, input, comms, photo mode, and settings
 */
export function createAudioEngine(
  settings,
  sound = null,
  { loadSoundEngine = () => import('./SoundEngine.js') } = {}
) {
  let activeSound = sound || null;
  let loadPromise = null;
  const pending = {
    muted: false,
    bgmEnabled: true,
    bgmSynthMode: settings?.bgmOrchestral === false ? 'SYNTH' : 'ORCHESTRAL',
    simSpeed: 1,
    silentSeek: false,
    pauseDuck: false,
    wantInit: false,
  };

  function syncPendingToSound(s) {
    if (!s) return;
    if (typeof s.setBgmSynthMode === 'function') s.setBgmSynthMode(pending.bgmSynthMode);
    if (pending.muted && !s.muted) s.toggleMute?.();
    if (!pending.bgmEnabled && s.bgmEnabled !== false) s.toggleBgm?.();
    if (pending.simSpeed !== 1) s.setSimSpeed?.(pending.simSpeed);
    if (pending.silentSeek) s.setSilentSeek?.(true);
    if (pending.pauseDuck) s.setPauseDuck?.(true);
    if (pending.wantInit) {
      pending.wantInit = false;
      s.init?.();
    }
  }

  function ensureLoaded() {
    if (activeSound) return Promise.resolve(activeSound);
    if (!loadPromise) {
      loadPromise = Promise.resolve()
        .then(() => loadSoundEngine())
        .then((mod) => {
          if (!activeSound && mod?.SoundEngine) {
            activeSound = new mod.SoundEngine(settings);
            syncPendingToSound(activeSound);
          }
          return activeSound;
        })
        .catch(() => {
          loadPromise = null;
          return null;
        });
    }
    return loadPromise;
  }

  const init = () => {
    if (activeSound) return activeSound.init?.();
    pending.wantInit = true;
    return ensureLoaded();
  };

  const outboxHandlers = {
    [SIM_EVENT.AUDIO_INIT]: () => init(),
    [SIM_EVENT.AUDIO_RESET_BGM]: () => activeSound?.resetBgm?.(),
    [SIM_EVENT.AUDIO_UI_CLICK]: (e) => activeSound?.playUiClick?.(e.a),
    [SIM_EVENT.AUDIO_THRUST]: (e) => activeSound?.setThrust?.(e.a, Boolean(e.b)),
    [SIM_EVENT.AUDIO_BOOST]: () => activeSound?.playBoost?.(),
    [SIM_EVENT.AUDIO_BRAKE]: () => activeSound?.playBrake?.(),
    [SIM_EVENT.AUDIO_UPDATE_BGM]: (e, simTime) =>
      activeSound?.updateBGM?.(Boolean(e.a), Boolean(e.b), e.c, simTime),
    [SIM_EVENT.AUDIO_LASER]: (e) => activeSound?.playLaser?.(e.a, e.b),
    [SIM_EVENT.AUDIO_HOMING]: () => activeSound?.playHomingRelease?.(),
    [SIM_EVENT.AUDIO_ENEMY_FIRE]: (e) => activeSound?.playEnemyFire?.(e.a, e.b),
    [SIM_EVENT.AUDIO_EXPLOSION]: (e) => activeSound?.playExplosion?.(e.s1, e.a, e.b),
    [SIM_EVENT.AUDIO_NOVA_BOMB]: () => activeSound?.playNovaBomb?.(),
    [SIM_EVENT.AUDIO_DEFLECT]: () => activeSound?.playDeflect?.(),
    [SIM_EVENT.AUDIO_ARMOR_RICOCHET]: (e) => activeSound?.playArmorRicochet?.(e.a, e.b),
    [SIM_EVENT.AUDIO_DAMAGE]: () => activeSound?.playDamage?.(),
    [SIM_EVENT.AUDIO_HIT]: (e) => activeSound?.playHit?.(Boolean(e.a), e.b, e.c),
    [SIM_EVENT.AUDIO_LOW_SHIELD]: () => activeSound?.playLowShieldAlert?.(),
    [SIM_EVENT.AUDIO_LOCK_CHIRP]: () => activeSound?.playLockChirp?.(),
    [SIM_EVENT.AUDIO_RING_CHIME]: (e) => activeSound?.playRingChime?.(Boolean(e.a)),
    [SIM_EVENT.AUDIO_FLYBY]: (e) => activeSound?.playDopplerFlyby?.(e.a, Boolean(e.b)),
    [SIM_EVENT.AUDIO_FANFARE]: (e) => activeSound?.playFanfare?.(Boolean(e.a)),
    [SIM_EVENT.AUDIO_CROSSFADE_BGM]: (e, simTime) => activeSound?.crossfadeBgm?.(e.a, simTime),
    [SIM_EVENT.AUDIO_STINGER]: (e) => activeSound?.playStinger?.(e.s1),
    [SIM_EVENT.AUDIO_BOSS_BEAM_CHARGE]: () => activeSound?.playBossBeamCharge?.(),
    [SIM_EVENT.AUDIO_BOSS_BEAM_FIRE]: () => activeSound?.playBossBeamFire?.(),
    [SIM_EVENT.AUDIO_SILENCE_ENGINE]: () => activeSound?.silenceEngine?.(),
    [SIM_EVENT.AUDIO_ROLL]: () => activeSound?.playBarrelRoll?.(),
    [SIM_EVENT.AUDIO_PART_SHEAR]: (e) => activeSound?.playPartShear?.(e.a, Boolean(e.b)),
    [SIM_EVENT.AUDIO_PART_REPAIR]: () => activeSound?.playPartRepair?.(),
    [SIM_EVENT.AUDIO_WATER_SPLASH]: (e) => activeSound?.playWaterSplash?.(e.a, e.b, e.c),
  };

  function processOutboxEvent(slot, simTime = null) {
    const handler = outboxHandlers[slot.type];
    if (!handler) return false;
    const isSilent = activeSound
      ? activeSound._silentSeek === true || activeSound._fastForwardMuted === true
      : pending.silentSeek;
    if (isSilent && !FAST_FORWARD_ALLOWED_EVENTS.has(slot.type)) {
      return true;
    }
    handler(slot, simTime);
    return true;
  }

  const applySettings = () => {
    if (settings && typeof settings.bgmOrchestral === 'boolean') {
      pending.bgmSynthMode = settings.bgmOrchestral ? 'ORCHESTRAL' : 'SYNTH';
      activeSound?.setBgmSynthMode?.(pending.bgmSynthMode);
    }
    activeSound?.syncPresetGraph?.();
    activeSound?.applyVolumes?.();
  };

  const withLoaded = (fn, fallback = false) =>
    activeSound ? Promise.resolve(fn(activeSound)) : ensureLoaded().then((s) => (s ? fn(s) : fallback));

  return {
    get sound() {
      return activeSound;
    },
    get ctx() {
      return activeSound?.ctx ?? null;
    },
    get muted() {
      return activeSound ? Boolean(activeSound.muted) : pending.muted;
    },
    set muted(v) {
      pending.muted = Boolean(v);
      if (activeSound) activeSound.muted = pending.muted;
    },
    get bgmEnabled() {
      return activeSound ? activeSound.bgmEnabled !== false : pending.bgmEnabled;
    },
    set bgmEnabled(v) {
      pending.bgmEnabled = Boolean(v);
      if (activeSound) activeSound.bgmEnabled = pending.bgmEnabled;
    },
    ensureLoaded,
    init,
    prewarmBuffers: (sampleRate) => activeSound?.prewarmBuffers?.(sampleRate),
    prewarmBuffersAsync: (sampleRate, opts) => withLoaded((s) => s.prewarmBuffersAsync?.(sampleRate, opts), false),
    ensureScore: (key) => withLoaded((s) => s.ensureScore?.(key) ?? false, false),
    ensurePhase1Score: () => withLoaded((s) => s.ensurePhase1Score?.() ?? false, false),
    ensureBoss1Score: () => withLoaded((s) => s.ensureBoss1Score?.() ?? false, false),
    ensureLevel2Scores: () => withLoaded((s) => s.ensureLevel2Scores?.() ?? false, false),
    ensureLevel3Scores: () => withLoaded((s) => s.ensureLevel3Scores?.() ?? false, false),
    ensureAllScores: () => withLoaded((s) => s.ensureAllScores?.() ?? false, false),
    ensureSoundBank: () => withLoaded((s) => s.ensureSoundBank?.() ?? false, false),
    setBgmSynthMode: (mode) => {
      pending.bgmSynthMode = mode;
      return activeSound?.setBgmSynthMode?.(mode) ?? pending.bgmSynthMode;
    },
    getBgmSynthMode: () => activeSound?.bgmSynthMode ?? pending.bgmSynthMode,
    processOutboxEvent,
    applySettings,
    syncSettings: applySettings,
    syncPresetGraph: () => activeSound?.syncPresetGraph?.(),
    applyVolumes: () => activeSound?.applyVolumes?.(),
    toggleBgm: () => {
      if (activeSound) return activeSound.toggleBgm?.();
      pending.bgmEnabled = !pending.bgmEnabled;
      return pending.bgmEnabled;
    },
    toggleMute: () => {
      if (activeSound) return activeSound.toggleMute?.();
      pending.muted = !pending.muted;
      return pending.muted;
    },
    isBgmEnabled: () => (activeSound ? activeSound.bgmEnabled !== false : pending.bgmEnabled),
    isMuted: () => (activeSound ? Boolean(activeSound.muted) : pending.muted),
    getAudioState: () => ({
      bgmEnabled: activeSound ? activeSound.bgmEnabled !== false : pending.bgmEnabled,
      muted: activeSound ? Boolean(activeSound.muted) : pending.muted,
    }),
    setPauseDuck: (active) => {
      pending.pauseDuck = Boolean(active);
      return activeSound?.setPauseDuck?.(pending.pauseDuck) ?? pending.pauseDuck;
    },
    setSimSpeed: (mul) => {
      pending.simSpeed = mul;
      return activeSound?.setSimSpeed?.(mul) ?? mul;
    },
    setSilentSeek: (active) => {
      pending.silentSeek = Boolean(active);
      return activeSound?.setSilentSeek?.(pending.silentSeek) ?? pending.silentSeek;
    },
    flushBgmVoices: (opts) => activeSound?.flushBgmVoices?.(opts) ?? 0,
    resyncBgm: (simTimeSec = null) => activeSound?.resyncBgm?.(simTimeSec),
    getBgmLogicalSnapshot: () => activeSound?.getBgmLogicalSnapshot?.() ?? null,
    restoreBgmLogicalSnapshot: (snap, simTimeSec = null) =>
      activeSound?.restoreBgmLogicalSnapshot?.(snap, simTimeSec),
    getBgmState: () => activeSound?.getBgmState?.() ?? null,
    silenceEngine: () => activeSound?.silenceEngine?.(),
    playUiClick: (freq) => activeSound?.playUiClick?.(freq),
    playBarrelRoll: () => activeSound?.playBarrelRoll?.(),
    duckForComms: () => activeSound?.duckForComms?.(),
    playCommsChirp: (speaker) => activeSound?.playCommsChirp?.(speaker),
    playVoiceBleep: (pitch) => activeSound?.playVoiceBleep?.(pitch),
    getStats: () => activeSound?.getStats?.() ?? null,
    dispose: () => activeSound?.dispose?.(),
  };
}
