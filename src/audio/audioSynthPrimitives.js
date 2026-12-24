// @ts-check
/** Pure WebAudio DSP synthesis primitives, SFX patch specs, curves, and MIDI timing math. */
import { clamp } from '../core/math.js';
import { BGM_TIMING_META } from './bgmRegistry.js';

/**
 * @typedef {'l' | 'e' | 's'} RampMode
 * @typedef {number | any[]} RampSpec
 * @typedef {[BiquadFilterType, RampSpec, number?]} FilterTuple
 * @typedef {{
 *   name: string,
 *   kind: string,
 *   mute: boolean,
 *   gain: number,
 *   pan: number,
 *   gainNode: GainNode | null,
 *   panNode: StereoPannerNode | null,
 *   formantNode?: BiquadFilterNode | null
 * }} BgmTrackMix
 * @typedef {{
 *   score: import('./midiParser.js').MidiScore,
 *   loopStart: number | null,
 *   lastTickTime: number,
 *   syncedSpeed: number,
 *   cursors: number[],
 *   trackMix: BgmTrackMix[],
 *   _busesReady?: boolean
 * }} BgmScoreState
 * @typedef {{
 *   trackKey: string | null,
 *   level: number,
 *   isBoss: boolean,
 *   playing: boolean,
 *   trackStartSimTime: number,
 *   lastSimTime: number | null,
 *   songTimeSec: number,
 *   loopDurSec: number,
 *   xfadeUntilSimTime: number,
 *   xfadeDurSec: number
 * }} BgmLogicalState
 * @typedef {{
 *   sr: number,
 *   noiseDurSec: number,
 *   irSec: number,
 *   noise: Float32Array<ArrayBuffer> | null,
 *   crackle: Float32Array<ArrayBuffer> | null,
 *   snareMain: Float32Array<ArrayBuffer> | null,
 *   snareGhost: Float32Array<ArrayBuffer> | null,
 *   lasers: { plasma: Float32Array<ArrayBuffer>[], square: Float32Array<ArrayBuffer> } | null,
 *   irChannels: Array<Float32Array<ArrayBuffer>> | null,
 *   complete: boolean
 * }} PrebakedAudioSpec
 * @typedef {{
 *   settings: import('../core/types.js').Settings | null | undefined,
 *   ctx: AudioContext | null,
 *   _graphPreset: 'MOBILE' | 'DESKTOP' | null,
 *   _isGecko: boolean,
 *   _visBound: boolean,
 *   _deviceChangeBound: boolean,
 *   _onVisibilityChange: (() => void) | null,
 *   _onDeviceChange: (() => void) | null,
 *   _prebaked: PrebakedAudioSpec | null,
 *   _reverbAttachTimer: ReturnType<typeof setTimeout> | null,
 *   _engineIdleTimer: ReturnType<typeof setTimeout> | null,
 *   _engineRunning: boolean,
 *   _inBgmSchedule: boolean,
 *   _fastForwardMuted: boolean,
 *   _silentSeek: boolean,
 *   _bgmResyncPending: boolean,
 *   _pendingVoiceCritical: boolean,
 *   _soundBankLoaded: boolean,
 *   _soundBank: import('./bgmSoundBank.js').SoundBank | null,
 *   _soundBankPromise: Promise<boolean> | null,
 *   _boss1ScorePromise: Promise<boolean> | null,
 *   _level2ScoresPromise: Promise<boolean> | null,
 *   _boss1ScoreLoaded: boolean,
 *   _level2ScoresLoaded: boolean,
 *   _scoreLoaded: Record<string, boolean>,
 *   _scorePromises: Record<string, Promise<boolean> | null>,
 *   _loadSoundBank: () => Promise<import('./bgmSoundBank.js').SoundBank>,
 *   _loadMidiScore: (key: string) => Promise<import('./midiParser.js').MidiScore>,
 *   _loadBoss1Module: () => Promise<import('./midiParser.js').MidiScore>,
 *   _loadLevel2Module: () => Promise<{ LEVEL2_BGM_SCORE: import('./midiParser.js').MidiScore, BOSS2_BGM_SCORE: import('./midiParser.js').MidiScore }>,
 *   _connectedScoreState: BgmScoreState | null,
 *   activeScoreState: BgmScoreState | null,
 *   activeBgmBoss: boolean | null,
 *   phase1State: BgmScoreState,
 *   bossState: BgmScoreState,
 *   level2State: BgmScoreState,
 *   boss2State: BgmScoreState,
 *   level3State: BgmScoreState,
 *   boss3State: BgmScoreState,
 *   bgmTracks: BgmTrackMix[],
 *   _bgmLogical: BgmLogicalState,
 *   _bgmActiveGains: Array<{ gainNode: GainNode, endAt: number, priority: number }>,
 *   _voiceMeta: Array<{ endAt: number, critical: boolean, gainNode: GainNode | null }>,
 *   voiceEndTimes: number[],
 *   bgmVoiceEndTimes: number[],
 *   _currentVoiceBus: GainNode | null,
 *   _currentVoiceDest: AudioNode | null,
 *   _currentBgmPriority: number,
 *   _simSpeed: number,
 *   _bgmSwitchAt: number,
 *   _bgmXfadeEnd: number,
 *   bgmResyncCount: number,
 *   muted: boolean,
 *   bgmEnabled: boolean,
 *   bgmSynthMode: 'ORCHESTRAL' | 'SYNTH',
 *   duckUntil: number,
 *   _lastBoostAmt: number | null,
 *   _lastPaused: boolean | null,
 *   _lastDucked: boolean | null,
 *   _lastThrustAt: number,
 *   lastLowShieldAt: number,
 *   lastEnemyShotAt: number,
 *   lastHitAt: number,
 *   lastSplashAt: number,
 *   lastArmorRicochetAt: number,
 *   laserRR: number,
 *   burstHeat: number,
 *   peakVoices: number,
 *   droppedVoices: number,
 *   stolenVoices: number,
 *   peakBgmVoices: number,
 *   droppedBgmVoices: number,
 *   stolenBgmVoices: number,
 *   lateSkippedBgmNotes: number,
 *   audioDeviceChanges: number,
 *   convolverConnected: boolean,
 *   comp: DynamicsCompressorNode | null,
 *   master: GainNode | null,
 *   sfxGain: GainNode | null,
 *   bgmGain: GainNode | null,
 *   bgmDuckGain: GainNode | null,
 *   bgmSyncGain: GainNode | null,
 *   bgmXfadeGain: GainNode | null,
 *   bgmEqLow: BiquadFilterNode | null,
 *   bgmEqMid: BiquadFilterNode | null,
 *   bgmEqHigh: BiquadFilterNode | null,
 *   commsGain: GainNode | null,
 *   commsFilter: BiquadFilterNode | null,
 *   shaper: WaveShaperNode | null,
 *   masterLimiter: WaveShaperNode | null,
 *   subGain: GainNode | null,
 *   reverbSend: GainNode | null,
 *   delaySend: GainNode | null,
 *   convolver: ConvolverNode | null,
 *   revLpf: BiquadFilterNode | null,
 *   waves: Record<string, PeriodicWave> | null,
 *   noiseBuffer: AudioBuffer | null,
 *   crackleBuffer: AudioBuffer | null,
 *   snareMainBuf: AudioBuffer | null,
 *   snareGhostBuf: AudioBuffer | null,
 *   laserPlasmaBufs: AudioBuffer[] | null,
 *   laserSquareBuf: AudioBuffer | null,
 *   sharedVibLfo: OscillatorNode | null,
 *   engineOsc: OscillatorNode | null,
 *   engineOsc2: OscillatorNode | null,
 *   engineSub: OscillatorNode | null,
 *   engineLfo: OscillatorNode | null,
 *   _engineLfoGain: GainNode | null,
 *   engineFilter: BiquadFilterNode | null,
 *   engineGain: GainNode | null,
 *   jetNoiseSrc: AudioBufferSourceNode | null,
 *   jetFilter: BiquadFilterNode | null,
 *   jetGain: GainNode | null,
 *   _buildPeriodicWaves: () => void,
 *   _resolveReverbDurationSec: () => number,
 *   _mkFiltTuple: (filt: FilterTuple | null, t: number) => BiquadFilterNode | null,
 *   _osc: (dest: AudioNode, t: number, dur: number, wave: string, freq: RampSpec, gain: RampSpec, filt?: FilterTuple | null, bgm?: boolean, end?: Array<AudioNode | null> | null) => OscillatorNode,
 *   _bgmOsc: (dest: AudioNode, t: number, dur: number, wave: string, freq: RampSpec, gain: RampSpec) => OscillatorNode,
 *   _nse: (dest: AudioNode, t: number, dur: number, gain: RampSpec, filt?: FilterTuple | null, opts?: { buf?: AudioBuffer | null, rate?: number, bgm?: boolean, end?: Array<AudioNode | null> | null, randomOff?: boolean }) => AudioBufferSourceNode | null,
 *   _makePrebakedSpec: (sr: number) => PrebakedAudioSpec,
 *   _prewarmReverbIrAsync: (sr: number, irSec: number, chunk: number, pause: () => Promise<void>, aborted: () => boolean) => Promise<Array<Float32Array<ArrayBuffer>> | null>,
 *   prewarmBuffers: (sr?: number) => void,
 *   prewarmBuffersAsync: (sr?: number, opts?: { yieldMs?: number, irChunkSamples?: number }) => Promise<boolean>,
 *   _runPatch: (name: string) => void,
 *   setBgmSynthMode: (mode: 'ORCHESTRAL' | 'SYNTH') => 'ORCHESTRAL' | 'SYNTH',
 *   toggleMute: () => boolean,
 *   toggleBgm: () => boolean,
 *   setSimSpeed: (speedMul: number) => number,
 *   setSilentSeek: (active: boolean) => boolean,
 *   setPauseDuck: (active: boolean) => boolean,
 *   syncPresetGraph: () => void,
 *   resyncBgm: (simTimeSec?: number | null) => void,
 *   restoreBgmLogicalSnapshot: (snap: any, simTimeSec?: number | null) => void,
 *   _buildNoiseAndPercussionBuffers: (durSec: number) => void,
 *   _buildCoreBuses: (ratio: number, attack: number, release: number) => void,
 *   _connectTrackFormant: (tr: BgmTrackMix, gainNode: GainNode, panNode: StereoPannerNode) => void,
 *   _ensureScoreTrackBuses: (st: BgmScoreState) => void,
 *   _setScoreBusConnected: (st: BgmScoreState, connected: boolean) => void,
 *   _initDesktopReverbAndDelay: () => void,
 *   _initPresetGraph: (isMobile: boolean) => void,
 *   _startEngineOsc: (wave: string | null, fallback: OscillatorType, freq: number, dest: AudioNode | null) => OscillatorNode,
 *   _startEngineSources: () => void,
 *   _stopEngineSources: () => void,
 *   _bindLifecycleListeners: () => void,
 *   _getScoreStates: () => BgmScoreState[],
 *   _resetScoreStates: (clearBuses: boolean) => void,
 *   _resetContextClocksAndNodes: () => void,
 *   _teardownContext: () => void,
 *   _initEngineBuses: (isMobile: boolean) => void,
 *   init: () => void,
 *   applyVolumes: () => void,
 *   _pruneVoices: (now: number) => void,
 *   _tryStealOldestVoice: (now: number, critical: boolean) => boolean,
 *   _sfxOut: () => AudioNode,
 *   _canSpawnVoice: (critical?: boolean) => boolean,
 *   _trackVoice: (stopTime: number, dest?: AudioNode | null) => void,
 *   _duckMix: (factor?: number, holdSec?: number, relSec?: number) => void,
 *   silenceEngine: () => void,
 *   _beginSfx: (dur: number, critical?: boolean, dest?: AudioNode | null, needNoise?: boolean) => number,
 *   _beginThrottledSfx: (prop: string, cd: number, dur: number, needNoise?: boolean) => number,
 *   _createSpatialSink: (panX?: number, dist?: number) => { sink: AudioNode, rootOut: StereoPannerNode, wetOut: GainNode | null, atten: number },
 *   _playTransient: (dest: AudioNode, t: number, freq: number, q: number, gainAmt: number, dur?: number, autoDiscNode?: AudioNode | null, autoDiscExtra?: AudioNode | null) => AudioBufferSourceNode | null,
 *   _playCrackleLayer: (dest: AudioNode, t: number, delay: number, gainAmt: number, dur: number, rate?: number) => void,
 *   _playSubPunch: (t: number, startHz: number, endHz: number, gainAmt: number, dur: number) => void,
 *   _playModalHit: (dest: AudioNode, t: number, freqs: number[], gainAmt: number, dur: number, rootOut?: AudioNode | null, wetOut?: AudioNode | null) => void,
 *   _setGainRamp: (param: AudioParam, target: number, t: number, tc: number, resumed: boolean) => void,
 *   _applyEngineParams: (ratio: number, ducked: boolean, paused: boolean, t: number, resumed: boolean) => void,
 *   _playLaserBolt: (t: number, bolt: [number, number, number, boolean, number, number], panX: number, vIdx: number, pitchJit: number, heatShift: number, hasPre: boolean) => void,
 *   _trackBgmGain: (gainNode: GainNode | null, endAt: number) => void,
 *   _tryStealBgmVoice: (now: number, inPrio: number) => boolean,
 *   _setBgmSyncGate: (target: number, rampSec?: number) => void,
 *   _silenceBgmGain: (gainNode: GainNode, now: number, fade: number, pending?: GainNode[] | null) => void,
 *   flushBgmVoices: (opts?: { keepMuted?: boolean, fadeSec?: number }) => number,
 *   _scheduleEnsemble: (dest: AudioNode, t: number, totalDur: number, hz: number, durSec: number, specKey: string, filt: FilterTuple | null, gain: RampSpec, mob: boolean) => void,
 *   _scheduleDkcShaker: (dest: AudioNode, t: number, vel: number) => void,
 *   _scheduleBgmTimpani: (dest: AudioNode, t: number, hz: number, durSec: number, vel: number, mob: boolean) => void,
 *   _scheduleBgmSnare: (dest: AudioNode, t: number, vel: number, g: boolean) => AudioBufferSourceNode | null,
 *   _scheduleBgmBongo: (dest: AudioNode, t: number, hz: number, vel: number, lo: boolean) => OscillatorNode,
 *   _scheduleBgmPercExtra: (k: string, dest: AudioNode, t: number, hz: number, durSec: number, vel: number, mob: boolean) => any,
 *   _scheduleBgmWind: (k: string, dest: AudioNode, t: number, hz: number, durSec: number, vel: number, mob: boolean) => any,
 *   _scheduleSynthNote: (tr: BgmTrackMix, dest: AudioNode, t: number, midi: number, durSec: number, vel: number, mob: boolean) => any,
 *   _scheduleSampledNote: (dest: AudioNode, tr: BgmTrackMix, t: number, midi: number, durSec: number, vel: number) => boolean,
 *   _scheduleMidiEvent: (tr: BgmTrackMix, t: number, midi: number, durSec: number, vel: number) => void,
 *   _makeScoreState: (score: import('./midiParser.js').MidiScore) => BgmScoreState,
 *   getScoreState: (isBoss?: boolean | string, level?: number) => BgmScoreState,
 *   _resolveBgmLookaheadSec: () => number,
 *   _scheduleTrackWindow: (evs: Int32Array | number[][], cur: number, mixEntry: BgmTrackMix, loopStart: number, now: number, secPerTick: number, winEndTick: number) => number,
 *   _scheduleScoreWindow: (st: BgmScoreState, now: number, secPerTick: number, winEndTick: number) => void,
 *   _advanceScore: (st: BgmScoreState, now: number, stepSecPerTick: number, stepLoopDur: number) => void,
 *   _updateSyncedMidiScore: (st: BgmScoreState) => void,
 *   _updateMidiScore: (st: BgmScoreState) => void,
 *   _syncLogicalSongTime: (lg: BgmLogicalState, score: import('./midiParser.js').MidiScore | null | undefined, trackKey: string, t: number | null) => void,
 *   _hydrateScoreState: (target: BgmScoreState, score: import('./midiParser.js').MidiScore) => void,
 *   _loadCached: (done: boolean, box: Record<string, any>, key: string, fn: () => Promise<void>) => Promise<boolean>,
 *   ensureScore: (key: string) => Promise<boolean>,
 *   ensurePhase1Score: () => Promise<boolean>,
 *   ensureBoss1Score: () => Promise<boolean>,
 *   ensureLevel2Scores: () => Promise<boolean>,
 *   ensureLevel3Scores: () => Promise<boolean>,
 *   ensureSoundBank: () => Promise<boolean>,
 *   _syncFormants: (isOrch: boolean) => void,
 *   _resolveBgmTrackKey: (isBoss: boolean | string, level: number) => string,
 *   _updateLogicalBgm: (isPlaying: boolean, isBoss: boolean | string, level: number, simTimeSec: number | null) => void,
 *   _computeAudioCtxSongTime: (st: BgmScoreState | null) => { audioCtxSongTimeSec: number | null, driftMs: number | null },
 *   _finishXfadeRamp: (now: number, fadeInSec?: number) => void,
 *   _activateScoreState: (nextSt: BgmScoreState, isBoss: boolean | string, synced: boolean) => void,
 *   _stepBgm: (isBoss: boolean | string, level: number, simTimeSec: number | null) => void,
 *   _preloadUpcomingScores: (isBoss: boolean | string, level: number) => void
 * }} SoundEngineContext
 */

const MIDI_A4_HZ = 440;
const MIDI_A4_NOTE = 69;
const LIMITER_CURVE_SAMPLES = 2048;
const LIMITER_KNEE_THRESHOLD = 0.85;
const LIMITER_HEADROOM = 0.15;
const TANH_CURVE_SAMPLES = 1024;
const CRACKLE_DURATION_SEC = 0.9;
const LASER_BASE_HZ = 1280;
const LASER_FILTER_MIN_HZ = 500;
const LASER_FILTER_MAX_HZ = 15000;

/** Empty fallback MIDI score used before async/sync score assets finish loading. @type {import('./midiParser.js').MidiScore} */
export const EMPTY_BGM_SCORE = Object.freeze({ ppq: 480, bpm: 120, totalTicks: 1, totalNotes: 0, tracks: [] });

/**
 * Per-instrument BGM voice priority and sampler ADSR parameters:
 * `[priority, envGain, attackSec, releaseSec, minDurSec]` keyed by IBSF instrument kind.
 * @type {Readonly<Record<string, number[]>>}
 */
export const BGM_KIND_CFG = Object.freeze(
  Object.fromEntries(
    (
      'trumpet:3,0.62,0.012,0.14,0.08|strings:2,0.68,0.032,0.24,0.1|lead_strings:3,0.78,0.026,0.22,0.1|' +
      'bass:2,0.92,0.004,0.14,0.12|timpani:1,0.95,0.003,0.28,0.35|snare:1,0.72,0.002,0.1,0.26|' +
      'snare_ghost:0,0.42,0.002,0.08,0.18|bongo_hi:1,0.38,0.002,0.08,0.2|bongo_lo:1,0.46,0.002,0.09,0.24|' +
      'shaker:0,0.24,0.003,0.06,0.12|dkc_pad:1,0.34,0.085,0.34,0.18|marimba:2,0.44,0.003,0.2,0.28|' +
      'pan_flute:3,0.4,0.022,0.18,0.1'
    )
      .split('|')
      .map((r) => {
        const [k, v] = r.split(':');
        return [k, v.split(',').map(Number)];
      })
  )
);

/** Pre-baked player laser PCM variant synthesis spec (`durSec`, `baseHz`, filter jitter & Q arrays). */
export const LASER_PREBAKED_SPEC = Object.freeze({
  durSec: 0.132,
  baseHz: LASER_BASE_HZ,
  filterJits: [0.94, 1, 1.07],
  qValues: [3, 3.3, 3.6],
});

/** Stereo early-reflection tap offsets and gains `[timeSec, gainL, gainR]` injected into reverb IR. @type {Array<[number, number, number]>} */
export const REVERB_ER_TAPS = [
  [0.011, 0.42, -0.35],
  [0.019, -0.34, 0.4],
  [0.029, 0.28, 0.22],
  [0.043, -0.22, -0.26],
];

/** Map from score/alias keys (`phase1`, `level1`..`boss3`) to `SoundEngine` state property names. @type {Readonly<Record<string, string>>} */
export const SCORE_KEY_PROP = Object.freeze(
  Object.fromEntries(
    'phase1:phase1State,level1:phase1State,boss1:bossState,level2:level2State,boss2:boss2State,level3:level3State,boss3:boss3State'
      .split(',')
      .map((s) => s.split(':'))
  )
);

/** Canonical `SoundEngine` score-state property names across all 6 corridor/boss tracks. @type {string[]} */
export const SCORE_STATE_PROPS = 'phase1State bossState level2State boss2State level3State boss3State'.split(' ');

/** Instrument kinds routed to the stereo BGM delay send in Desktop preset. @type {Set<string>} */
export const DELAY_TRACK_KINDS = new Set(['trumpet', 'lead_strings', 'pan_flute', 'dkc_pad']);

/** `SoundEngine` WebAudio node & buffer property names reset to `null` during context teardown. @type {string[]} */
export const GRAPH_NULL_FIELDS = (
  'comp master sfxGain bgmGain bgmDuckGain bgmSyncGain bgmXfadeGain bgmEqLow bgmEqMid bgmEqHigh ' +
  'commsGain commsFilter shaper masterLimiter subGain reverbSend delaySend convolver revLpf waves ' +
  'noiseBuffer crackleBuffer snareMainBuf snareGhostBuf laserPlasmaBufs laserSquareBuf engineOsc ' +
  'engineOsc2 engineSub engineLfo _engineLfoGain engineFilter engineGain jetNoiseSrc jetFilter jetGain _graphPreset'
).split(' ');

/** `SoundEngine` nullable instance fields initialized to `null` in the constructor. @type {string[]} */
export const INIT_NULLS = (
  'ctx sharedVibLfo _prebaked _reverbAttachTimer _engineIdleTimer _connectedScoreState _currentVoiceBus ' +
  '_currentVoiceDest _soundBank _soundBankPromise activeBgmBoss activeScoreState _boss1ScorePromise ' +
  '_level2ScoresPromise _onVisibilityChange _onDeviceChange'
).split(' ');

/** `SoundEngine` numeric counters and timers initialized to `0` in the constructor. @type {string[]} */
export const INIT_ZEROS = (
  '_bgmSwitchAt _bgmXfadeEnd bgmResyncCount stolenVoices audioDeviceChanges laserRR burstHeat ' +
  'peakVoices droppedVoices peakBgmVoices droppedBgmVoices stolenBgmVoices lateSkippedBgmNotes'
).split(' ');

/** `SoundEngine` boolean flags initialized to `false` in the constructor. @type {string[]} */
export const INIT_FALSE = (
  '_inBgmSchedule _fastForwardMuted _silentSeek _bgmResyncPending _pendingVoiceCritical ' +
  '_deviceChangeBound muted _soundBankLoaded _visBound _isGecko'
).split(' ');

/** Fourier harmonic generators `[real, imag]` for `PeriodicWave` synthesis (`violin`, `viola`, `trumpet`, `bass`, `plasma`, `turbine`). @type {Record<string, (n: number) => [number, number]>} */
export const WAVE_SPECS = {
  violin: (n) => {
    const a = (1 / n) * Math.exp(-n * 0.052) * (n === 1 ? 1.15 : n === 3 ? 1.12 : 1);
    const ph = (n % 2 === 0 ? 0.18 : -0.12) * Math.exp(-n * 0.08);
    return [a * Math.sin(ph), a * Math.cos(ph)];
  },
  viola: (n) => {
    const a = (1 / n) * Math.exp(-n * 0.085) * (n === 2 || n === 3 ? 1.22 : 1);
    return [a * 0.15, a];
  },
  trumpet: (n) => {
    const a = (Math.exp(-Math.pow((n - 4.2) / 3.4, 2)) * 0.95 + Math.pow(n, -0.85) * 0.45) * Math.exp(-n * 0.075);
    return [n % 2 === 1 ? a * 0.22 : -a * 0.14, a];
  },
  bass: (n) => [
    0,
    (n === 1 ? 1 : n === 2 ? 0.68 : n === 3 ? 0.75 : n === 5 ? 0.48 : 0.32 / n) * Math.exp(-n * 0.09),
  ],
  plasma: (n) => {
    const a = Math.pow(n, -0.78) * Math.exp(-n * 0.06) * (n % 3 === 1 ? 1.2 : 0.85);
    return [a * 0.25, a];
  },
  turbine: (n) => [
    0,
    (n === 1 ? 1 : n === 2 ? 0.55 : n === 3 ? 0.42 : n === 6 ? 0.25 : 0.12 / n) * Math.exp(-n * 0.11),
  ],
};

/** Dual-bandpass formant & pitch-contour profiles `[f0Hz, bp1Hz, bp2Hz, noteMultipliers]` per comms speaker. @type {Readonly<Record<string, [number, number, number, number[]]>>} */
export const COMMS_PROFILES = Object.freeze({
  FOX: [195, 660, 1620, [1, 1.12, 0.96, 1.06]],
  PEPPY: [145, 520, 1220, [1, 0.92, 1.06, 0.96]],
  FALCO: [235, 790, 2050, [1.08, 1.22, 0.98, 1.14]],
  SLIPPY: [295, 680, 1750, [1.15, 1.32, 1.2, 1.38]],
  BOSS: [98, 420, 960, [0.85, 0.8, 0.9, 0.74]],
});

/** Bolt configurations per weapon tier (`1|2|3`): `[delaySec, panOffset, baseHz, usePlasma, gainScale, variantOffset]`. @type {Readonly<Record<number, Array<[number, number, number, boolean, number, number]>>>} */
export const LASER_BOLT_PATTERNS = Object.freeze({
  1: [[0, 0, LASER_BASE_HZ, true, 1, 0]],
  2: [
    [0, -0.38, 1380, true, 0.85, 0],
    [0.011, 0.38, 1711.2, true, 0.85, 1],
  ],
  3: [
    [0, -0.44, 1620, true, 0.78, 0],
    [0.005, 0, 810, false, 0.7, 1],
    [0.011, 0.44, 1650, true, 0.78, 2],
  ],
});

/** Parameter tuples for `playPartShear` (`heavy` vs `light` structural detachment SFX). @type {Readonly<Record<'heavy' | 'light', any[]>>} */
export const PART_SHEAR_CFGS = Object.freeze({
  heavy: [0.54, 2900, 0.32, 132, 0.44, 0.34, [520, 890, 1480, 2320], 0.22, 0.32, 0.2, 0.42],
  light: [0.36, 3600, 0.24, 162, 0.28, 0.22, [780, 1340, 2180], 0.16, 0.22, 0.13, 0.26],
});

/** Secondary filtered-noise burst offsets `[delaySec, lpfHz, gain, durSec]` shared by `medium` and `boss` explosions. @type {Array<[number, number, number, number]>} */
export const EXPL_MED = [
  [0.07, 2300, 0.24, 0.28],
  [0.17, 1750, 0.2, 0.34],
];

/** Explosion synthesis configs (`small`, `medium`, `boss`). @type {Readonly<Record<string, any[]>>} */
export const EXPLOSION_TIERS = Object.freeze({
  small: [0.38, false, null, 2050, 0.28, 144, 0.25, 0.36, null, 1750, 0.32, []],
  medium: [0.78, true, [0.68, 0.08, 0.22], 2050, 0.44, 144, 0.4, 0.36, [0.16, 0.38, 1.15], 1750, 0.32, EXPL_MED],
  boss: [
    1.55,
    true,
    [0.38, 0.2, 0.48],
    2400,
    0.44,
    132,
    0.58,
    1.18,
    [0.28, 0.85, 0.9],
    1450,
    0.48,
    [...EXPL_MED, [0.32, 1950, 0.24, 0.46], [0.55, 1400, 0.22, 0.56]],
  ],
});

/** BGM ensemble voice specs `[waveName, fallbackType, deskDetuneMuls, pitchScoop, vibDepth, stopPadSec]` by instrument. @type {Readonly<Record<string, any[]>>} */
export const ENSEMBLE_SPECS = Object.freeze({
  trumpet: ['trumpet', 'sawtooth', [0.9978, 1.0022], [0.988, 0.016], 0.0065, 0.015],
  bass: ['bass', 'sawtooth', [1, 2], null, 0, 0.015],
  dkc_pad: [null, 'triangle', [0.9964, 1.0036], null, 0, 0.02],
  pan_flute: [null, 'triangle', [1], [0.962, 0.028], 0.007, 0.015],
  violin: ['violin', 'sawtooth', [0.9981, 1.0019], null, 0.0055, 0.015],
  viola: ['viola', 'sawtooth', [0.9981, 1.0019], null, 0.0055, 0.015],
});

/** Ordered `[substringMatch, profileKey]` pairs used by {@link resolveCommsSpeakerKey}. @type {Array<[string, string]>} */
export const COMMS_KEYS = [
  ['COMMANDER', 'BOSS'],
  ['FALCO', 'FALCO'],
  ['SLIPPY', 'SLIPPY'],
  ['PEPPY', 'PEPPY'],
];

/**
 * Build an exponential ramp tuple `[v0, v1, durSec, 'e']` for {@link applyRamps}.
 * @param {number} v0 Initial value.
 * @param {number} d Ramp duration in seconds.
 * @param {number} [v1=0.001] Target value (> 0 for WebAudio exponential ramps).
 * @returns {any[]} Ramp specification tuple.
 */
export const exp = (v0, d, v1 = 0.001) => [v0, v1, d, 'e'];

/**
 * Build an attack-decay ramp tuple `[v0, peak, atkSec, 'l', 0.001, decSec, 'e']` for {@link applyRamps}.
 * @param {number} pk Peak gain/value.
 * @param {number} a Linear attack duration in seconds.
 * @param {number} d Exponential decay target offset in seconds from start.
 * @param {number} [v0=0.001] Initial value.
 * @returns {any[]} Ramp specification tuple.
 */
export const atk = (pk, a, d, v0 = 0.001) => [v0, pk, a, 'l', 0.001, d, 'e'];

/**
 * Build a 3-stage ADSR-like envelope tuple for {@link applyRamps}.
 * @param {number} pk Peak gain.
 * @param {number} a Attack time in seconds.
 * @param {number} sus Sustain ratio relative to `pk`.
 * @param {number} sAt Release start offset in seconds.
 * @param {number} d Total envelope end offset in seconds.
 * @returns {any[]} Ramp specification tuple.
 */
export const adsr = (pk, a, sus, sAt, d) => [0.001, pk, a, 'l', pk * sus, sAt, 's', 0.001, d, 'e'];

/**
 * Convert a MIDI note number (`69` = A4 = `440 Hz`) to frequency in Hertz.
 * @param {number} m MIDI note number.
 * @returns {number} Frequency in Hz.
 */
export const midiToHz = (m) => MIDI_A4_HZ * Math.pow(2, (m - MIDI_A4_NOTE) / 12);

/**
 * Parse a compact space-delimited ramp string (or scalar string) into a numeric scalar or {@link applyRamps} tuple.
 * @param {string} s Compact ramp DSL string.
 * @returns {RampSpec} Scalar number or ramp tuple.
 */
export const parseRamp = (s) =>
  s.includes(' ') ? s.split(' ').map((k) => (k === 'e' || k === 'l' || k === 's' ? k : +k)) : +s;

/**
 * Parse filter fields `(type, freqSpec, q)` from a raw SFX patch layer into a {@link FilterTuple}.
 * @param {string | undefined} t BiquadFilter type.
 * @param {string | undefined} f Frequency scalar or ramp DSL string.
 * @param {string | undefined} q Optional Q factor string.
 * @returns {FilterTuple | null} Parsed filter tuple, or `null` if omitted.
 */
export const parseFilt = (t, f, q) =>
  t ? /** @type {FilterTuple} */ ([t, parseRamp(f), q ? +q : undefined]) : null;

/**
 * Parse a single colon-delimited SFX patch layer DSL string (`osc`, `nse`, `mod`, `sub`, `tr`, `cr`).
 * @param {string} spec Raw layer DSL string.
 * @returns {any[]} Parsed layer descriptor tuple.
 */
export const parseLayer = (spec) => {
  const p = spec.split(':'),
    tag = p[0];
  if (tag === 'osc')
    return [tag, +p[1], +p[2], p[3], parseRamp(p[4]), parseRamp(p[5]), parseFilt(p[6], p[7], p[8])];
  if (tag === 'nse') return [tag, +p[1], +p[2], parseRamp(p[3]), parseFilt(p[4], p[5], p[6])];
  if (tag === 'mod') return [tag, p[1].split(' ').map(Number), +p[2], +p[3]];
  return [tag, ...p.slice(1).map(Number)];
};

/** Compact DSL strings defining declarative procedural SFX methods mounted on `SoundEngine.prototype`. @type {Record<string, string>} */
export const RAW_SFX_PATCHES = {
  playBoost:
    '0.36;2;;sub:0:145:46:0.36:0.28|tr:0:2200:1.6:0.2:0.016|nse:0:0.36:0.01 0.24 0.045 l 0.001 0.35 e:bandpass:220 2800 0.28 e:1.8',
  playBrake: '0.26;2;;tr:0:1400:2.2:0.12:0.014|nse:0:0.26:0.19 0.001 0.25 e:bandpass:2400 360 0.23 e:2.1',
  playLockChirp:
    '0.12;0;;osc:0:0.07:triangle:1267.2 1320 0.015 e:0.17 0.001 0.065 e|osc:0.048:0.07:triangle:1900.8 1980 0.015 e:0.17 0.001 0.065 e',
  playBossBeamCharge:
    '1.45;1;;osc:0:1.44:@plasma:135 960 1.4 e:0.01 0.24 1.25 l 0.001 1.42 e:bandpass:280 2600 1.4 e:3.4',
  playBossBeamFire:
    '1.1;1;0.55 0.15 0.35;tr:0:3100:1.2:0.38:0.025|sub:0:138:42:0.52:1.05|cr:0.04:0.22:0.85:1.15|nse:0:1.1:0.32 0.001 1.08 e:bandpass:2100 380 1.05 e:1.5',
  playHomingRelease:
    '0.25;0;;osc:0:0.23:@plasma:480 1960 0.17 e:0.2 0.001 0.22 e:bandpass:1500:2|nse:0:0.25:0.15 0.001 0.24 e:bandpass:950 3400 0.22 e:1.8',
  playNovaBomb:
    '1.4;1;0.32 0.22 0.55;osc:0:0.18:@plasma:220 1820 0.15 e:0.19 0.001 0.17 e|tr:0.12:2800:1.1:0.44:0.026|sub:0.12:148:40:0.65:1.28|cr:0.16:0.28:1.1:0.92|nse:0.12:1.28:0.42 0.001 1.26 e:lowpass:4200 95 1.23 e:1.6',
  playBarrelRoll:
    '0.42;0;;osc:0:0.42:@turbine:260 760 0.16 e 210 0.4 e:0.01 0.24 0.045 l 0.001 0.41 e:bandpass:460 2300 0.16 e 380 0.4 e:3.8|nse:0:0.41:0.12 0.001 0.4 e:bandpass:750 2400 0.18 e 480 0.4 e:2.4',
  playDeflect: '0.16;0;;tr:0:4200:2.8:0.16:0.014|mod:2150 3240 4680 6120:0.21:0.15',
  playDamage:
    '0.28;1;;sub:0:150:44:0.38:0.24|osc:0:0.27:@plasma:220 74 0.24 l:0.28 0.001 0.26 e:lowpass:960|nse:0:0.17:0.22 0.001 0.16 e:bandpass:1150:1.4',
  playPartRepair:
    '0.36;1;;osc:0:0.08:sawtooth:340 663 0.065 e:0.001 0.14 0.01 l 0.001 0.075 e:bandpass:1450:2|osc:0.07:0.08:sawtooth:510 994.5 0.065 e:0.001 0.14 0.01 l 0.001 0.075 e:bandpass:1450:2|tr:0.14:3200:2.5:0.14:0.015|osc:0.14:0.15:triangle:659.25:0.001 0.13 0.006 l 0.001 0.14 e|osc:0.182:0.15:triangle:987.77:0.001 0.13 0.006 l 0.001 0.14 e|osc:0.224:0.15:triangle:1318.5:0.001 0.13 0.006 l 0.001 0.14 e',
};

/** Pre-parsed SFX patches `[durSec, flags, duckTuple | null, layers]` keyed by method name. @type {Readonly<Record<string, [number, number, number[] | null, any[][]]>>} */
export const SFX_PATCHES = Object.freeze(
  /** @type {Record<string, [number, number, number[] | null, any[][]]>} */ (
    Object.fromEntries(
      Object.entries(RAW_SFX_PATCHES).map(([name, spec]) => {
        const [dur, flags, duck, layers] = spec.split(';');
        return [
          name,
          [+dur, +flags, duck ? duck.split(' ').map(Number) : null, layers.split('|').map(parseLayer)],
        ];
      })
    )
  )
);

/**
 * Binary-search the first MIDI event index whose start tick is `>= targetTick`. Zero-allocation.
 * @param {Int32Array | number[][]} events Packed Int32Array (stride 4) or tuple array.
 * @param {number} targetTick Target tick threshold.
 * @returns {number} Event index (not raw Int32 offset).
 */
export function lowerBoundMidiTick(events, targetTick) {
  const isFlat = events instanceof Int32Array;
  let lo = 0,
    hi = isFlat ? events.length >>> 2 : events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((isFlat ? events[mid * 4] : events[mid][0]) < targetTick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Wrap a phase delta onto the signed half-loop interval `[-loopDur/2, +loopDur/2]` in seconds.
 * @param {number} delta Raw time delta in seconds.
 * @param {number} loopDur Loop duration in seconds.
 * @returns {number} Signed circular drift in seconds.
 */
export function wrapCircularDrift(delta, loopDur) {
  if (!(loopDur > 0)) return delta;
  const d = ((delta % loopDur) + loopDur) % loopDur;
  return d > loopDur * 0.5 ? d - loopDur : d;
}

/**
 * Resolve loop duration in seconds from a hydrated MIDI score or {@link BGM_TIMING_META} fallback.
 * @param {import('./midiParser.js').MidiScore | null | undefined} score Hydrated MIDI score.
 * @param {import('./bgmRegistry.js').BgmScoreKey | string | null | undefined} trackKey Fallback score key.
 * @returns {number} Loop duration in seconds (`0` if timing metadata is unavailable).
 */
export function resolveScoreLoopDurSec(score, trackKey) {
  const s =
    score?.tracks?.length > 0 && score.bpm > 0 && score.ppq > 0
      ? score
      : trackKey
        ? BGM_TIMING_META[/** @type {import('./bgmRegistry.js').BgmScoreKey} */ (trackKey)]
        : null;
  return s?.bpm > 0 && s?.ppq > 0 ? (s.totalTicks * 60) / (s.bpm * s.ppq) : 0;
}

/** @type {Float32Array | null} */
let cachedMasterLimiterCurve = null;

/**
 * Return the cached soft-knee master limiter WaveShaper curve (`0.85` linear knee, `tanh` ceiling).
 * @returns {Float32Array<ArrayBuffer>} Cached 2048-sample transfer curve.
 */
export function getMasterLimiterCurve() {
  if (cachedMasterLimiterCurve) return /** @type {Float32Array<ArrayBuffer>} */ (cachedMasterLimiterCurve);
  const c = new Float32Array(LIMITER_CURVE_SAMPLES);
  for (let i = 0; i < LIMITER_CURVE_SAMPLES; i++) {
    const x = (i * 2) / (LIMITER_CURVE_SAMPLES - 1) - 1,
      ax = Math.abs(x);
    c[i] =
      ax <= LIMITER_KNEE_THRESHOLD
        ? x
        : Math.sign(x) *
          (LIMITER_KNEE_THRESHOLD +
            LIMITER_HEADROOM * Math.tanh((ax - LIMITER_KNEE_THRESHOLD) / LIMITER_HEADROOM));
  }
  return (cachedMasterLimiterCurve = c);
}

/**
 * Generate a symmetric `tanh(x * drive)` WaveShaper transfer curve.
 * @param {number} drive Saturation drive factor.
 * @returns {Float32Array<ArrayBuffer>} 1024-sample saturation curve.
 */
export function mkTanhCurve(drive) {
  const c = new Float32Array(TANH_CURVE_SAMPLES);
  for (let i = 0; i < TANH_CURVE_SAMPLES; i++) c[i] = Math.tanh(((i * 2) / TANH_CURVE_SAMPLES - 1) * drive);
  return c;
}

/**
 * Start a noise `AudioBufferSourceNode` at a random buffer offset to prevent comb-filtering on rapid hits.
 * @param {AudioBufferSourceNode} src Source node with an attached buffer.
 * @param {number} startTime Scheduled `AudioContext.currentTime` in seconds.
 * @param {number} [durSec=0] Playback window duration in seconds to reserve before buffer end.
 */
export function startNoiseWithRandomOffset(src, startTime, durSec = 0) {
  const b = src?.buffer;
  const bufDur = Number.isFinite(b?.duration)
    ? b.duration
    : b?.length && b?.sampleRate
      ? b.length / b.sampleRate
      : 0;
  const maxOff = bufDur > 0 ? bufDur - Math.max(0, durSec) - 0.05 : 0;
  if (maxOff > 0.02) src.start(startTime, Math.random() * maxOff);
  else src.start(startTime);
}

/**
 * Safely disconnect up to three WebAudio nodes, ignoring already-disconnected/mock errors.
 * @param {AudioNode | null | undefined} a Primary node.
 * @param {AudioNode | null | undefined} [b=null] Optional second node.
 * @param {AudioNode | null | undefined} [c=null] Optional third node.
 */
export function disconnectSafe(a, b = null, c = null) {
  try {
    a?.disconnect?.();
    b?.disconnect?.();
    c?.disconnect?.();
  } catch (_) {}
}

/**
 * Attach an `onended` handler that disconnects voice output/vibrato nodes once playback finishes.
 * @param {AudioScheduledSourceNode} src Scheduled oscillator or buffer source.
 * @param {AudioNode} outNode Primary gain/sink node to disconnect.
 * @param {AudioNode | null} [extraA=null] Optional secondary node to disconnect.
 * @param {AudioNode | null} [extraB=null] Optional tertiary node to disconnect.
 * @param {AudioNode | null} [sharedLfo=null] Optional shared vibrato LFO feeding `vibGain`.
 * @param {AudioNode | null} [vibGain=null] Optional per-voice vibrato depth gain node.
 */
export function bindEndedDisconnect(src, outNode, extraA = null, extraB = null, sharedLfo = null, vibGain = null) {
  if (!src || !outNode) return;
  src.onended = () => {
    disconnectSafe(outNode, extraA, extraB);
    if (!vibGain) return;
    disconnectSafe(vibGain);
    try {
      sharedLfo?.disconnect?.(vibGain);
    } catch (_) {}
  };
}

/**
 * Lock an `AudioNode` to explicit channel count and speaker interpretation (prevents Gecko downmix quirks).
 * @template {AudioNode | null | undefined} T
 * @param {T} n Target WebAudio node.
 * @param {number} [ch=1] Explicit channel count (`1` mono or `2` stereo).
 * @returns {T} Same node instance.
 */
export const lockNodeChannels = (n, ch = 1) =>
  n ? ((n.channelCount = ch), (n.channelCountMode = 'explicit'), (n.channelInterpretation = 'speakers'), n) : n;

/**
 * Connect a variadic sequence of nullable `AudioNode`s in series (`null` entries are skipped).
 * @param {...(AudioNode | null | undefined)} nodes Ordered chain of WebAudio nodes.
 * @returns {AudioNode | null} Last non-null node in the chain.
 */
export function chainNodes(...nodes) {
  let prev = null;
  for (const n of nodes) if (n) (prev && prev.connect(n), (prev = n));
  return prev;
}

/**
 * Schedule an `AudioParam` scalar value or `[v0, v1, dt1, mode1, ...]` ramp sequence starting at `t` (seconds).
 * @param {AudioParam} param Target WebAudio parameter.
 * @param {number} t Start time in `AudioContext` seconds.
 * @param {RampSpec} steps Scalar value or flat `[value, offsetSec, 'l'|'e'|'s', ...]` array.
 */
export function applyRamps(param, t, steps) {
  if (typeof steps === 'number') return void param.setValueAtTime(steps, t);
  param.setValueAtTime(steps[0], t);
  for (let i = 1; i < steps.length; i += 3) {
    const at = t + steps[i + 1],
      m = steps[i + 2];
    if (m === 'l') param.linearRampToValueAtTime(steps[i], at);
    else if (m === 'e') param.exponentialRampToValueAtTime(steps[i], at);
    else param.setValueAtTime(steps[i], at);
  }
}

/**
 * Cancel scheduled automation on `param` and ramp linearly from `startVal` to `target` over `durSec` seconds.
 * @param {AudioParam | null | undefined} param Target WebAudio parameter.
 * @param {number} now Current `AudioContext` time in seconds.
 * @param {number} target Target parameter value.
 * @param {number} durSec Ramp duration in seconds.
 * @param {number} [startVal=param?.value] Starting anchor value at `now`.
 */
export function rampLinear(param, now, target, durSec, startVal = param?.value) {
  if (!param) return;
  param.cancelScheduledValues?.(now);
  param.setValueAtTime?.(startVal, now);
  if (durSec > 0 && param.linearRampToValueAtTime) param.linearRampToValueAtTime(target, now + durSec);
  else param.setValueAtTime?.(target, now + Math.max(0, durSec));
}

/**
 * Safely schedule `setTargetAtTime` while guarding Gecko's `t === 0` `cancelScheduledValues` quirk.
 * @param {AudioParam | null | undefined} param Target WebAudio parameter.
 * @param {number} val Exponential target value.
 * @param {number} t Start time in seconds.
 * @param {number} tc Time constant in seconds.
 */
export function setParamTargetSafe(param, val, t, tc) {
  if (!param) return;
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t);
  else if (t > 0) param.cancelScheduledValues?.(t);
  param.setTargetAtTime(val, t, tc);
}

/**
 * Apply a prebuilt `PeriodicWave` to an oscillator, falling back to a built-in `OscillatorType`.
 * @param {OscillatorNode} osc Oscillator node.
 * @param {PeriodicWave | null | undefined} wave Custom periodic wave.
 * @param {OscillatorType} [fb='sawtooth'] Fallback oscillator waveform type.
 */
export const applyWave = (osc, wave, fb = 'sawtooth') =>
  wave && osc.setPeriodicWave ? osc.setPeriodicWave(wave) : (osc.type = fb);

/**
 * In-place compact `list`, keeping only elements strictly greater than `now` (zero-GC).
 * @param {number[]} list Mutable timestamp array.
 * @param {number} now Current `AudioContext` time threshold in seconds.
 */
export function pruneGreater(list, now) {
  let w = 0;
  for (let i = 0; i < list.length; i++) if (list[i] > now) list[w++] = list[i];
  list.length = w;
}

/**
 * Wrap a mono `Float32Array` PCM buffer into a WebAudio `AudioBuffer` at sample rate `sr`.
 * @param {BaseAudioContext} ctx Owning WebAudio context.
 * @param {Float32Array<ArrayBuffer>} data Mono PCM samples.
 * @param {number} sr Sample rate in Hz.
 * @returns {AudioBuffer} Mono `AudioBuffer`.
 */
export const toAudioBuffer = (ctx, data, sr) => {
  const buf = ctx.createBuffer(1, data.length, sr);
  buf.getChannelData(0).set(data);
  return buf;
};

/**
 * Create a channel-locked `GainNode` with initial gain `v`.
 * @param {BaseAudioContext} ctx WebAudio context.
 * @param {number} [v=1] Initial linear gain.
 * @param {number} [ch=1] Explicit channel count.
 * @returns {GainNode} Configured gain node.
 */
export const mkGain = (ctx, v = 1, ch = 1) => {
  const g = lockNodeChannels(ctx.createGain(), ch);
  g.gain.value = v;
  return g;
};

/**
 * Create a channel-locked `BiquadFilterNode` with optional cutoff frequency (Hz) and Q factor.
 * @param {BaseAudioContext} ctx WebAudio context.
 * @param {BiquadFilterType} type Filter mode.
 * @param {number | null} [freq=null] Cutoff/center frequency in Hz.
 * @param {number | null} [q=null] Filter Q / resonance.
 * @param {number} [ch=1] Explicit channel count.
 * @returns {BiquadFilterNode} Configured filter node.
 */
export const mkFilter = (ctx, type, freq = null, q = null, ch = 1) => {
  const f = lockNodeChannels(ctx.createBiquadFilter(), ch);
  f.type = type;
  if (freq !== null) f.frequency.value = freq;
  if (q !== null) f.Q.value = q;
  return f;
};

/**
 * Create a channel-locked `WaveShaperNode` with the supplied transfer curve.
 * @param {BaseAudioContext} ctx WebAudio context.
 * @param {Float32Array<ArrayBuffer>} curve Normalized transfer curve.
 * @param {number} [ch=1] Explicit channel count.
 * @returns {WaveShaperNode} Configured waveshaper node.
 */
export const mkShaper = (ctx, curve, ch = 1) => {
  const s = lockNodeChannels(ctx.createWaveShaper(), ch);
  s.curve = curve;
  return s;
};

/**
 * Create a channel-locked `DelayNode` with maximum capacity `max` and initial delay `v` (seconds).
 * @param {BaseAudioContext} ctx WebAudio context.
 * @param {number} max Maximum delay time in seconds.
 * @param {number} v Initial delay time in seconds.
 * @param {number} [ch=1] Explicit channel count.
 * @returns {DelayNode} Configured delay node.
 */
export const mkDelay = (ctx, max, v, ch = 1) => {
  const d = lockNodeChannels(ctx.createDelay(max), ch);
  d.delayTime.value = v;
  return d;
};

/**
 * Synthesize pink/white hybrid noise PCM samples of length `floor(sr * durSec)`.
 * @param {number} sr Sample rate in Hz.
 * @param {number} durSec Buffer duration in seconds.
 * @returns {Float32Array<ArrayBuffer>} Mono PCM buffer clamped to `[-1, 1]`.
 */
export function synthesizeNoiseData(sr, durSec) {
  const len = Math.floor(sr * durSec),
    ch = new Float32Array(len);
  let b0 = 0,
    b1 = 0,
    b2 = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.997 * b0 + w * 0.029;
    b1 = 0.985 * b1 + w * 0.042;
    b2 = 0.95 * b2 + w * 0.06;
    ch[i] = clamp(w * 0.58 + (b0 + b1 + b2) * 0.42, -1, 1);
  }
  return ch;
}

/**
 * Synthesize a 0.9 s impulsive electrical crackle PCM buffer for explosions and beam/part-shear bursts.
 * @param {number} sr Sample rate in Hz.
 * @returns {Float32Array<ArrayBuffer>} Mono PCM buffer clamped to `[-1, 1]`.
 */
export function synthesizeCrackleData(sr) {
  const len = Math.floor(sr * CRACKLE_DURATION_SEC),
    out = new Float32Array(len);
  let env = 0,
    bp = 0;
  for (let i = 0; i < len; i++) {
    if (Math.random() < 0.0085) env = 0.55 + Math.random() * 0.45;
    env *= 0.991;
    const w = Math.random() * 2 - 1;
    bp = 0.72 * bp + 0.28 * w;
    out[i] = clamp((w - bp) * env * 0.95 + w * 0.08, -1, 1);
  }
  return out;
}

/**
 * Synthesize a modal + wire-noise snare drum hit into a mono PCM buffer.
 * @param {number} sr Sample rate in Hz.
 * @param {number} dur Buffer duration in seconds.
 * @param {number} bodyHz Fundamental shell resonance frequency in Hz.
 * @param {number} wireBright Snare-wire low-pass blend factor (`0..1`).
 * @param {number} rimAmt High-frequency rim click gain.
 * @returns {Float32Array<ArrayBuffer>} Mono PCM buffer clamped to `[-1, 1]`.
 */
export function synthesizeSnareData(sr, dur, bodyHz, wireBright, rimAmt) {
  const len = Math.floor(sr * dur),
    out = new Float32Array(len),
    k = (2 * Math.PI) / sr;
  let ph1 = 0,
    ph2 = 0,
    phRim = 0,
    lpWire = 0,
    hpPrev = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr,
      glide = 1 + 0.32 * Math.exp(-t * 95),
      w = Math.random() * 2 - 1;
    ph1 += k * bodyHz * glide;
    ph2 += k * bodyHz * 1.58 * glide;
    phRim += k * 1920;
    const body =
      Math.sin(phRim) * Math.exp(-t * 380) * rimAmt +
      Math.sin(ph1) * 0.52 * Math.exp(-t * 36) +
      Math.sin(ph2) * 0.26 * Math.exp(-t * 62);
    lpWire = lpWire * (1 - wireBright) + (w - hpPrev * 0.82) * wireBright;
    hpPrev = w;
    const wEnv = Math.pow(1 - t / dur, 1.8) * Math.exp(-t * 15) * (1 - Math.exp(-t * 420));
    out[i] = clamp(Math.tanh((body + lpWire * wEnv * 0.76) * 1.35), -1, 1);
  }
  return out;
}

/**
 * Fill a slice `[start, end)` of a reverb impulse-response channel with exponentially decaying filtered noise.
 * Supports time-sliced prewarming by threading the low-pass state `lpInit` across chunks.
 * @param {Float32Array} ch Target channel buffer.
 * @param {number} start Inclusive start sample index.
 * @param {number} end Exclusive end sample index.
 * @param {number} irLen Total impulse-response length in samples.
 * @param {number} lpInit Carry-over one-pole low-pass filter state.
 * @returns {number} Updated one-pole filter state for the next chunk.
 */
export function fillReverbIrChunk(ch, start, end, irLen, lpInit) {
  let lp = lpInit;
  for (let i = start; i < end; i++) {
    const u = i / irLen;
    lp = lp * (0.35 + u * 0.45) + (Math.random() * 2 - 1) * (0.65 - u * 0.45);
    ch[i] = lp * Math.pow(1 - u, 2.8) * 0.34;
  }
  return lp;
}

/**
 * Inject stereo early-reflection taps ({@link REVERB_ER_TAPS}) into a `[L, R]` reverb IR pair.
 * @param {Float32Array[]} channels Stereo IR pair `[left, right]`.
 * @param {number} sr Sample rate in Hz.
 * @param {number} irLen Total IR length in samples.
 */
export function applyReverbEarlyTaps(channels, sr, irLen) {
  for (let c = 0; c < 2; c++)
    for (const [sec, gL, gR] of REVERB_ER_TAPS)
      channels[c][Math.min(irLen - 1, Math.floor(sec * sr))] += c ? gR : gL;
}

/**
 * Evaluate one sample of the laser waveform (`true` = 5-harmonic plasma, `false` = square).
 * @param {number} ph Instantaneous oscillator phase in radians.
 * @param {boolean} pl `true` for plasma additive harmonics, `false` for square wave.
 * @returns {number} Raw waveform sample.
 */
export const evalLaserWave = (ph, pl) =>
  pl
    ? Math.sin(ph) * 0.62 +
      Math.sin(ph * 2) * 0.24 +
      Math.sin(ph * 3) * 0.18 +
      Math.sin(ph * 4) * 0.08 +
      Math.sin(ph * 5) * 0.06
    : Math.sin(ph) >= 0
      ? 0.72
      : -0.72;

/**
 * Pre-bake a single laser bolt PCM waveform with pitch sweep, SVF low-pass sweep, and optional sub/click punch.
 * @param {number} sr Sample rate in Hz.
 * @param {number} baseHz Base carrier frequency in Hz.
 * @param {boolean} usePlasma `true` for plasma harmonics, `false` for square wave.
 * @param {number} filterJit Cutoff multiplier jitter.
 * @param {number} q Filter resonance Q.
 * @param {boolean} includePunch Whether to layer sub-bass drop and initial transient click.
 * @returns {Float32Array<ArrayBuffer>} Mono PCM buffer clamped to `[-1, 1]`.
 */
export function synthesizeLaserBoltData(sr, baseHz, usePlasma, filterJit, q, includePunch) {
  const len = Math.floor(sr * LASER_PREBAKED_SPEC.durSec),
    out = new Float32Array(len),
    twoPi = 2 * Math.PI;
  const fStart = baseHz * 1.55,
    fMid = baseHz * 0.52,
    fCutStart = clamp(5200 * filterJit, LASER_FILTER_MIN_HZ, LASER_FILTER_MAX_HZ),
    damp = 1 / Math.max(0.7, q);
  let phase = 0,
    subPhase = 0,
    lp = 0,
    bp = 0,
    hpPrev = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const hz =
      t < 0.028
        ? fStart * Math.pow(fMid / fStart, t / 0.028)
        : fMid * Math.pow(155 / fMid, Math.min(1, (t - 0.028) / 0.087));
    phase += (twoPi * hz) / sr;
    const fCoeff = Math.min(0.85, (twoPi * fCutStart * Math.pow(480 / fCutStart, Math.min(1, t / 0.115))) / sr);
    bp += fCoeff * (evalLaserWave(phase, usePlasma) - lp - damp * bp);
    lp += fCoeff * bp;
    const env =
      t < 0.0025
        ? 0.001 + (t / 0.0025) * 0.209
        : 0.21 * Math.pow(0.001 / 0.21, Math.min(1, (t - 0.0025) / 0.1225));
    let s = lp * env;
    if (includePunch && t < 0.072) {
      subPhase += (twoPi * 210 * Math.pow(54 / 210, t / 0.07)) / sr;
      s += Math.sin(subPhase) * 0.18 * Math.exp(-t * 42);
      if (t < 0.012) {
        const w = Math.sin(i * 12.9898 + filterJit * 78.233) * 43758.5453,
          n = (w - Math.floor(w)) * 2 - 1;
        s += (n - hpPrev * 0.75) * 0.11 * Math.exp(-t * 280);
        hpPrev = n;
      }
    }
    out[i] = clamp(s, -1, 1);
  }
  return out;
}

/**
 * Synthesize all 3 plasma laser variants plus the Tier-3 square center bolt at sample rate `sr`.
 * @param {number} sr Sample rate in Hz.
 * @returns {{ plasma: Float32Array<ArrayBuffer>[], square: Float32Array<ArrayBuffer> }} Pre-baked laser PCM buffers.
 */
export const synthesizeLaserVariantsData = (sr) => ({
  plasma: LASER_PREBAKED_SPEC.filterJits.map((j, i) =>
    synthesizeLaserBoltData(sr, LASER_BASE_HZ, true, j, LASER_PREBAKED_SPEC.qValues[i], true)
  ),
  square: synthesizeLaserBoltData(sr, LASER_BASE_HZ, false, 1, 3.1, false),
});

/**
 * Synthesize a complete stereo reverb impulse-response buffer pair `[left, right]` synchronously.
 * @param {number} sr Sample rate in Hz.
 * @param {number} irSec Impulse duration in seconds.
 * @returns {Array<Float32Array<ArrayBuffer>>} Stereo `[L, R]` IR sample buffers.
 */
export function synthesizeReverbIrChannels(sr, irSec) {
  const irLen = Math.floor(sr * irSec),
    ch = [new Float32Array(irLen), new Float32Array(irLen)];
  for (let c = 0; c < 2; c++) fillReverbIrChunk(ch[c], 0, irLen, irLen, 0);
  applyReverbEarlyTaps(ch, sr, irLen);
  return ch;
}

/**
 * Map a speaker name string (e.g. `'COMMANDER'`) to a {@link COMMS_PROFILES} key (`'FOX'` fallback).
 * @param {string} sp Speaker identifier string.
 * @returns {string} Comms profile key.
 */
export const resolveCommsSpeakerKey = (sp) => COMMS_KEYS.find(([n]) => sp.includes(n))?.[1] || 'FOX';

/**
 * Sum `byteLength` across an array of nullable TypedArrays / ArrayBuffers.
 * @param {Array<{ byteLength?: number } | null | undefined>} arr Buffer list.
 * @returns {number} Total size in bytes.
 */
export const sumArrayBytes = (arr) => arr.reduce((s, a) => s + (a?.byteLength || 0), 0);

/**
 * Estimate Float32 PCM memory footprint in bytes across an array of nullable `AudioBuffer`s.
 * @param {Array<AudioBuffer | null | undefined>} arr AudioBuffer list.
 * @returns {number} Total estimated PCM bytes (`length * channels * 4`).
 */
export const sumPcmBytes = (arr) =>
  arr.reduce((s, b) => s + (b?.length ? b.length * (b.numberOfChannels || 1) * 4 : 0), 0);
