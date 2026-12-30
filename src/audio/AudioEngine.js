// @ts-check
/** Lazy-loading Audio Engine facade routing `SIM_EVENT.AUDIO_*` outbox slots to {@link SoundEngine}. */
import { SIM_EVENT } from '../core/outbox.js';

/**
 * @typedef {import('../core/types.js').Settings} Settings
 * @typedef {import('./audioSynthPrimitives.js').SoundEngineContext} SoundEngineContext
 * @typedef {import('./SoundEngine.js').SoundEngine} SoundEngine
 * @typedef {'ORCHESTRAL' | 'SYNTH'} BgmSynthMode
 * @typedef {{
 *   readonly sound: SoundEngineContext | null,
 *   readonly ctx: AudioContext | null,
 *   muted: boolean,
 *   bgmEnabled: boolean,
 *   ensureLoaded: () => Promise<SoundEngineContext | null>,
 *   init: () => any,
 *   processOutboxEvent: (slot: any, simTime?: number | null) => boolean,
 *   applySettings: () => void,
 *   syncSettings: () => void,
 *   isBgmEnabled: () => boolean,
 *   isMuted: () => boolean,
 *   prewarmBuffers: (sr?: number) => any,
 *   prewarmBuffersAsync: (sr?: number, opts?: { yieldMs?: number, irChunkSamples?: number }) => Promise<boolean>,
 *   setBgmSynthMode: (mode: BgmSynthMode) => BgmSynthMode,
 *   getBgmSynthMode: () => BgmSynthMode,
 *   toggleBgm: () => boolean,
 *   toggleMute: () => boolean,
 *   getAudioState: () => { bgmEnabled: boolean, muted: boolean },
 *   setPauseDuck: (active: boolean) => boolean,
 *   setSimSpeed: (speedMul: number) => number,
 *   setSilentSeek: (active: boolean) => boolean,
 *   flushBgmVoices: (opts?: { keepMuted?: boolean, fadeSec?: number }) => number,
 *   resyncBgm: (simTimeSec?: number | null) => void,
 *   restoreBgmLogicalSnapshot: (snap: any, simTimeSec?: number | null) => void,
 *   ensureScore: (key: string) => Promise<boolean>,
 *   ensurePhase1Score: () => Promise<boolean>,
 *   ensureBoss1Score: () => Promise<boolean>,
 *   ensureLevel2Scores: () => Promise<boolean>,
 *   ensureLevel3Scores: () => Promise<boolean>,
 *   ensureAllScores: () => Promise<boolean>,
 *   ensureSoundBank: () => Promise<boolean>,
 *   syncPresetGraph: () => void,
 *   applyVolumes: () => void,
 *   silenceEngine: () => void,
 *   playUiClick: (pitch?: number) => void,
 *   playBarrelRoll: () => void,
 *   duckForComms: () => void,
 *   playCommsChirp: (speaker?: string) => void,
 *   playVoiceBleep: (pitchBase?: number) => void,
 *   dispose: () => void,
 *   getBgmLogicalSnapshot: () => any,
 *   getBgmState: () => any,
 *   getStats: () => any
 * }} AudioEngine
 */

const FF_ALLOWED = new Set([
  SIM_EVENT.AUDIO_RESET_BGM,
  SIM_EVENT.AUDIO_UPDATE_BGM,
  SIM_EVENT.AUDIO_CROSSFADE_BGM,
  SIM_EVENT.AUDIO_SILENCE_ENGINE,
]);

const LOADED_METHODS = (
  'ensureScore ensurePhase1Score ensureBoss1Score ensureLevel2Scores ' +
  'ensureLevel3Scores ensureAllScores ensureSoundBank'
).split(' ');
const VOID_METHODS = (
  'syncPresetGraph applyVolumes playUiClick playBarrelRoll ' + 'duckForComms playCommsChirp playVoiceBleep dispose'
).split(' ');
const NULL_METHODS = ['getStats'];
const KEYS = ['phase1', 'boss1', 'level2', 'boss2', 'level3', 'boss3'];
/** @type {Readonly<Record<string, number>>} */
const LOOP_DUR = {
  phase1: (100609 * 60) / (162 * 256),
  boss1: 106.5,
  level2: 146.2890625,
  boss2: 960 / 11,
  level3: 960 / 29,
  boss3: 480 / 19,
};
const keyOf = (b, l) =>
  typeof b === 'string' ? b : KEYS[((l > 3 ? (l - 1) % 3 : (l || 1) - 1) << 1) + (b ? 1 : 0)] || 'phase1';
const syncSong = (lg, t) => {
  const d = (lg.loopDurSec = LOOP_DUR[lg.trackKey] || 0);
  if (Number.isFinite(t)) {
    const e = Math.max(0, t - lg.trackStartSimTime);
    lg.songTimeSec = d > 0 ? e % d : e;
  }
};
const LOADED_FLAGS = Object.fromEntries(
  'soundBank phase1Score boss1Score level2Scores level3Scores'.split(' ').map((k) => [k + 'Loaded', false])
);
const snapOf = (s) => ({
  trackKey: s.trackKey ?? null,
  level: s.level || 1,
  isBoss: Boolean(s.isBoss),
  playing: Boolean(s.playing),
  trackStartSimTime: Number.isFinite(s.trackStartSimTime) ? s.trackStartSimTime : 0,
  xfadeUntilSimTime: Number.isFinite(s.xfadeUntilSimTime) ? s.xfadeUntilSimTime : 0,
  xfadeDurSec: Number.isFinite(s.xfadeDurSec) ? s.xfadeDurSec : 0,
});
function stepPendingBgm(lg, on, b, level, tIn) {
  if (!(lg.playing = on)) return false;
  const ok = Number.isFinite(tIn);
  const t = ok ? (lg.lastSimTime = tIn) : lg.songTimeSec;
  const k = keyOf(b, level);
  if (!(lg.xfadeUntilSimTime > 0 && t < lg.xfadeUntilSimTime && lg.trackKey) && lg.trackKey !== k)
    Object.assign(lg, { trackKey: k, level, isBoss: b, trackStartSimTime: t, xfadeUntilSimTime: 0 });
  syncSong(lg, t);
  return true;
}

/** @type {Array<(e: any, t?: number | null) => any[]>} */
const ARG_FNS = [
  () => [],
  (e) => [e.a],
  (e) => [e.a, e.b],
  (e) => [e.a, Boolean(e.b)],
  (e) => [Boolean(e.a)],
  (e) => [e.a, e.b, e.c],
  (e) => [Boolean(e.a), e.b, e.c],
  (e) => [e.s1],
  (e) => [e.s1, e.a, e.b],
  (e, t) => [e.a, t],
  (e, t) => [Boolean(e.a), Boolean(e.b), e.c, t],
];

/** @type {Map<number, [string, (e: any, t?: number | null) => any[]]>} */
const ROUTE_MAP = new Map(
  (
    'AUDIO_RESET_BGM:resetBgm:0|AUDIO_UI_CLICK:playUiClick:1|AUDIO_THRUST:setThrust:3|AUDIO_BOOST:playBoost:0|' +
    'AUDIO_BRAKE:playBrake:0|AUDIO_UPDATE_BGM:updateBGM:10|AUDIO_LASER:playLaser:2|AUDIO_HOMING:playHomingRelease:0|' +
    'AUDIO_ENEMY_FIRE:playEnemyFire:2|AUDIO_EXPLOSION:playExplosion:8|AUDIO_NOVA_BOMB:playNovaBomb:0|' +
    'AUDIO_DEFLECT:playDeflect:0|AUDIO_ARMOR_RICOCHET:playArmorRicochet:2|AUDIO_DAMAGE:playDamage:0|' +
    'AUDIO_HIT:playHit:6|AUDIO_LOW_SHIELD:playLowShieldAlert:0|AUDIO_LOCK_CHIRP:playLockChirp:0|' +
    'AUDIO_RING_CHIME:playRingChime:4|AUDIO_FLYBY:playDopplerFlyby:3|AUDIO_FANFARE:playFanfare:4|' +
    'AUDIO_CROSSFADE_BGM:crossfadeBgm:9|AUDIO_STINGER:playStinger:7|AUDIO_BOSS_BEAM_CHARGE:playBossBeamCharge:0|' +
    'AUDIO_BOSS_BEAM_FIRE:playBossBeamFire:0|AUDIO_SILENCE_ENGINE:silenceEngine:0|AUDIO_ROLL:playBarrelRoll:0|' +
    'AUDIO_PART_SHEAR:playPartShear:3|AUDIO_PART_REPAIR:playPartRepair:0|AUDIO_WATER_SPLASH:playWaterSplash:5'
  )
    .split('|')
    .map((r) => {
      const [ev, fn, k] = r.split(':');
      return [SIM_EVENT[ev], [fn, ARG_FNS[+k]]];
    })
);

/**
 * Create the centralized Audio Engine facade. Defers importing and instantiating `SoundEngine` until
 * `init()`, `ensureLoaded()`, or an async loader method is invoked, buffering pending flags until loaded.
 * @param {Settings | null | undefined} settings User/preset audio configuration object.
 * @param {SoundEngineContext | null} [sound] Optional pre-constructed `SoundEngine` instance (used for tests/direct injection).
 * @param {{ loadSoundEngine?: () => Promise<{ SoundEngine?: new (settings: Settings | null | undefined) => SoundEngine }> }} [deps] Optional dynamic loader override.
 * @returns {AudioEngine} Facade API consumed by `outboxConsumer`, `appController`, and UI controls.
 */
export function createAudioEngine(
  settings,
  sound = null,
  { loadSoundEngine = () => import('./SoundEngine.js') } = {}
) {
  /** @type {SoundEngineContext | null} */
  let activeSound = sound || null;
  /** @type {Promise<SoundEngineContext | null> | null} */
  let loadPromise = null;
  const pending = {
    muted: false,
    bgmEnabled: true,
    /** @type {BgmSynthMode} */
    bgmSynthMode: settings?.bgmOrchestral === false ? 'SYNTH' : 'ORCHESTRAL',
    simSpeed: 1,
    silentSeek: false,
    pauseDuck: false,
    silenced: false,
    wantInit: false,
  };
  const lg = {
    /** @type {string | null} */
    trackKey: null,
    level: 1,
    isBoss: false,
    playing: false,
    trackStartSimTime: 0,
    songTimeSec: 0,
    loopDurSec: 0,
    xfadeUntilSimTime: 0,
    xfadeDurSec: 0,
    /** @type {number | null} */
    lastSimTime: null,
  };

  function syncPendingToSound(s) {
    if (!s) return;
    if (typeof s.setBgmSynthMode === 'function') s.setBgmSynthMode(pending.bgmSynthMode);
    if (pending.muted && !s.muted) s.toggleMute?.();
    if (!pending.bgmEnabled && s.bgmEnabled !== false) s.toggleBgm?.();
    if (pending.simSpeed !== 1) s.setSimSpeed?.(pending.simSpeed);
    if (pending.silentSeek) s.setSilentSeek?.(true);
    if (pending.pauseDuck) s.setPauseDuck?.(true);
    if (lg.trackKey || lg.playing) s.restoreBgmLogicalSnapshot?.(lg, lg.lastSimTime);
    if (pending.silenced) {
      pending.silenced = false;
      s.silenceEngine?.();
    }
    if (pending.wantInit) {
      pending.wantInit = false;
      s.init?.();
    }
  }

  function ensureLoaded() {
    if (activeSound) return Promise.resolve(activeSound);
    return (loadPromise ||= Promise.resolve()
      .then(() => loadSoundEngine())
      .then((mod) => {
        if (!activeSound && mod?.SoundEngine) {
          activeSound = /** @type {SoundEngineContext} */ (/** @type {unknown} */ (new mod.SoundEngine(settings)));
          syncPendingToSound(activeSound);
        }
        return activeSound;
      })
      .catch(() => ((loadPromise = null), null)));
  }

  const init = () => (activeSound ? activeSound.init?.() : ((pending.wantInit = true), ensureLoaded()));

  function stepPendingOutbox(t, slot, simTime) {
    if (t === SIM_EVENT.AUDIO_SILENCE_ENGINE) {
      pending.silenced = true;
      lg.playing = false;
    } else if (t === SIM_EVENT.AUDIO_RESET_BGM) {
      pending.silenced = false;
      lg.trackKey = lg.lastSimTime = null;
      lg.playing = lg.isBoss = false;
      lg.level = 1;
      lg.trackStartSimTime = lg.songTimeSec = lg.loopDurSec = lg.xfadeUntilSimTime = lg.xfadeDurSec = 0;
    } else if (t === SIM_EVENT.AUDIO_CROSSFADE_BGM && Number.isFinite(simTime)) {
      const d = slot.a ?? 0.8;
      lg.xfadeUntilSimTime = simTime + Math.max(0.12, d * 0.45);
      lg.xfadeDurSec = Math.max(0.25, d);
    } else if (t === SIM_EVENT.AUDIO_UPDATE_BGM) {
      if (slot.a) pending.silenced = false;
      if (
        stepPendingBgm(lg, Boolean(slot.a), Boolean(slot.b), slot.c, simTime) &&
        !loadPromise &&
        !pending.silentSeek
      )
        void ensureLoaded();
    }
  }

  function processOutboxEvent(slot, simTime = null) {
    if (slot.type === SIM_EVENT.AUDIO_INIT) return (init(), true);
    const route = ROUTE_MAP.get(slot.type);
    if (!route) return false;
    if (!activeSound) return (stepPendingOutbox(slot.type, slot, simTime), true);
    const silent = activeSound._silentSeek === true || activeSound._fastForwardMuted === true;
    if (!silent || FF_ALLOWED.has(slot.type)) activeSound[route[0]]?.(...route[1](slot, simTime));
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

  const withLoaded = (fn, fb = false) =>
    activeSound ? Promise.resolve(fn(activeSound)) : ensureLoaded().then((s) => (s ? fn(s) : fb));
  const isMuted = () => (activeSound ? Boolean(activeSound.muted) : pending.muted);
  const isBgmEnabled = () => (activeSound ? activeSound.bgmEnabled !== false : pending.bgmEnabled);
  const setFlag = (key, method, val) => ((pending[key] = val), activeSound?.[method]?.(val) ?? val);

  const api = /** @type {AudioEngine} */ ({
    get sound() {
      return activeSound;
    },
    get ctx() {
      return activeSound?.ctx ?? null;
    },
    get muted() {
      return isMuted();
    },
    set muted(v) {
      pending.muted = Boolean(v);
      if (activeSound) activeSound.muted = pending.muted;
    },
    get bgmEnabled() {
      return isBgmEnabled();
    },
    set bgmEnabled(v) {
      pending.bgmEnabled = Boolean(v);
      if (activeSound) activeSound.bgmEnabled = pending.bgmEnabled;
    },
    ensureLoaded,
    init,
    processOutboxEvent,
    applySettings,
    syncSettings: applySettings,
    isBgmEnabled,
    isMuted,
    prewarmBuffers: (sr) => activeSound?.prewarmBuffers?.(sr),
    prewarmBuffersAsync: (sr, opts) => withLoaded((s) => s.prewarmBuffersAsync?.(sr, opts), false),
    setBgmSynthMode: (mode) => ((pending.bgmSynthMode = mode), activeSound?.setBgmSynthMode?.(mode) ?? mode),
    getBgmSynthMode: () => activeSound?.bgmSynthMode ?? pending.bgmSynthMode,
    toggleBgm: () => (activeSound ? activeSound.toggleBgm?.() : (pending.bgmEnabled = !pending.bgmEnabled)),
    toggleMute: () => (activeSound ? activeSound.toggleMute?.() : (pending.muted = !pending.muted)),
    getAudioState: () => ({ bgmEnabled: isBgmEnabled(), muted: isMuted() }),
    setPauseDuck: (v) => setFlag('pauseDuck', 'setPauseDuck', Boolean(v)),
    setSimSpeed: (v) => setFlag('simSpeed', 'setSimSpeed', v),
    setSilentSeek: (v) => setFlag('silentSeek', 'setSilentSeek', Boolean(v)),
    silenceEngine: () =>
      activeSound ? activeSound.silenceEngine?.() : void ((pending.silenced = true), (lg.playing = false)),
    flushBgmVoices: (opts) => activeSound?.flushBgmVoices?.(opts) ?? 0,
    resyncBgm: (t = null) =>
      activeSound
        ? activeSound.resyncBgm?.(t)
        : Number.isFinite(t) && lg.playing && lg.trackKey && void stepPendingBgm(lg, true, lg.isBoss, lg.level, t),
    getBgmLogicalSnapshot: () =>
      activeSound ? (/** @type {any} */ (activeSound).getBgmLogicalSnapshot?.() ?? null) : snapOf(lg),
    restoreBgmLogicalSnapshot: (s, t = null) => {
      if (s?.playing) pending.silenced = false;
      if (activeSound) return activeSound.restoreBgmLogicalSnapshot?.(s, t);
      if (s)
        syncSong(Object.assign(lg, snapOf(s)), (lg.lastSimTime = Number.isFinite(t) ? t : lg.trackStartSimTime));
    },
    getBgmState: () =>
      activeSound
        ? (/** @type {any} */ (activeSound).getBgmState?.() ?? null)
        : {
            ...lg,
            audioCtxState: 'uninitialized',
            audioCtxSongTimeSec: null,
            driftMs: null,
            speedMul: pending.simSpeed || 1,
            fastForwardMuted: (pending.simSpeed || 1) > 2.001,
            silentSeek: pending.silentSeek,
            resyncCount: 0,
            bgmSynthMode: pending.bgmSynthMode,
            ...LOADED_FLAGS,
          },
  });
  for (const m of LOADED_METHODS) api[m] = (...a) => withLoaded((s) => s[m]?.(...a) ?? false, false);
  for (const m of VOID_METHODS) api[m] = (...a) => activeSound?.[m]?.(...a);
  for (const m of NULL_METHODS) api[m] = () => activeSound?.[m]?.() ?? null;
  return api;
}
