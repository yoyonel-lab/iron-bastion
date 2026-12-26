// @ts-check
/** Procedural Web Audio API synthesizer + FluidR3_GM IBSF orchestral sampler. */
import { isCoarsePointer, isGeckoEngine } from '../core/device.js';
import { BGM_SCORE_KEYS, loadMidiScore, readMidiScoreSyncNode } from './bgmRegistry.js';
import { loadSoundBank } from './bgmSoundBank.js';
import {
  EMPTY_BGM_SCORE,
  INIT_FALSE,
  INIT_NULLS,
  INIT_ZEROS,
  SCORE_KEY_PROP,
  SFX_PATCHES,
  WAVE_SPECS,
  applyRamps,
  applyReverbEarlyTaps,
  applyWave,
  bindEndedDisconnect,
  chainNodes,
  fillReverbIrChunk,
  lockNodeChannels,
  startNoiseWithRandomOffset,
  synthesizeCrackleData,
  synthesizeLaserVariantsData,
  synthesizeNoiseData,
  synthesizeReverbIrChannels,
  synthesizeSnareData,
} from './audioSynthPrimitives.js';
import { AUDIO_GRAPH_METHODS } from './audioGraph.js';
import { SFX_BANK_METHODS } from './sfxBank.js';
import { BGM_VOICES_METHODS } from './bgmVoices.js';
import { BGM_SEQUENCER_METHODS } from './bgmSequencer.js';

/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('./audioSynthPrimitives.js').FilterTuple} FilterTuple */
/** @typedef {import('./audioSynthPrimitives.js').PrebakedAudioSpec} PrebakedAudioSpec */
/** @typedef {import('./audioSynthPrimitives.js').RampSpec} RampSpec */
/** @typedef {import('./audioSynthPrimitives.js').SoundEngineContext} SoundEngineContext */

const PERIODIC_WAVE_HARMONICS = 24;
const DEFAULT_SAMPLE_RATE = 48000;
const REVERB_DUR_DESKTOP_SEC = 1.25;
const REVERB_DUR_CONSERVATIVE_SEC = 0.65;
const REVERB_DUR_MOBILE_PERF_SEC = 0.42;

/**
 * Procedural Web Audio API synthesizer and FluidR3_GM `IBSF` orchestral sampler for Iron Bastion.
 * Lifecycle, SFX bank, BGM voice synthesis, and MIDI sequencing methods are composed onto
 * `SoundEngine.prototype` via mixins (`AUDIO_GRAPH_METHODS`, `SFX_BANK_METHODS`, `BGM_VOICES_METHODS`,
 * `BGM_SEQUENCER_METHODS`) plus declarative {@link SFX_PATCHES}.
 */
export class SoundEngine {
  /**
   * Initialize logical score states, asset loaders, and non-AudioContext defaults (lazy context creation).
   * @param {Settings | null | undefined} settings Audio and quality preset settings.
   */
  constructor(settings) {
    this.settings = settings;
    /** @type {SoundEngineContext} */ (/** @type {unknown} */ (this))._resetContextClocksAndNodes();
    for (const k of INIT_NULLS) this[k] = null;
    for (const k of INIT_ZEROS) this[k] = 0;
    for (const k of INIT_FALSE) this[k] = false;
    this._bgmActiveGains = [];
    this._voiceMeta = [];
    this.voiceEndTimes = [];
    this.bgmVoiceEndTimes = [];
    this._currentBgmPriority = this._simSpeed = 1;
    this.bgmEnabled = true;
    this.bgmSynthMode = settings?.bgmOrchestral === false ? 'SYNTH' : 'ORCHESTRAL';
    this._soundBankUrl = settings?.soundBankUrl || null;
    this._midiUrls = settings?.midiUrls || null;
    this._loadSoundBank = () => loadSoundBank(globalThis.fetch, this._soundBankUrl);
    this._loadMidiScore = (key) => loadMidiScore(key, globalThis.fetch, this._midiUrls?.[key] || null);
    this._loadBoss1Module = () => this._loadMidiScore('boss1');
    this._loadLevel2Module = async () => {
      const [LEVEL2_BGM_SCORE, BOSS2_BGM_SCORE] = await Promise.all([
        this._loadMidiScore('level2'),
        this._loadMidiScore('boss2'),
      ]);
      return { LEVEL2_BGM_SCORE, BOSS2_BGM_SCORE };
    };
    this._scoreLoaded = {};
    this._scorePromises = {};
    for (const k of BGM_SCORE_KEYS) {
      const sync = k === 'phase1' || k === 'level3' || k === 'boss3' ? readMidiScoreSyncNode(k) : null;
      this[SCORE_KEY_PROP[k]] = /** @type {SoundEngineContext} */ (/** @type {unknown} */ (this))._makeScoreState(
        sync || EMPTY_BGM_SCORE
      );
      this._scoreLoaded[k] = Boolean(sync);
      this._scorePromises[k] = null;
    }
    this.bgmTracks = /** @type {SoundEngineContext} */ (/** @type {unknown} */ (this)).phase1State.trackMix;
    if (!this._scoreLoaded.phase1)
      /** @type {SoundEngineContext} */ (/** @type {unknown} */ (this)).ensurePhase1Score();
    this._bgmLogical = {
      trackKey: null,
      level: 1,
      isBoss: false,
      playing: false,
      trackStartSimTime: 0,
      lastSimTime: null,
      songTimeSec: 0,
      loopDurSec: 0,
      xfadeUntilSimTime: 0,
      xfadeDurSec: 0,
    };
  }
  /** @this {SoundEngineContext} */
  _buildPeriodicWaves() {
    if (!this.ctx.createPeriodicWave) return;
    this.waves = Object.fromEntries(
      Object.entries(WAVE_SPECS).map(([name, fn]) => {
        const real = new Float32Array(PERIODIC_WAVE_HARMONICS),
          imag = new Float32Array(PERIODIC_WAVE_HARMONICS);
        for (let n = 1; n < PERIODIC_WAVE_HARMONICS; n++) [real[n], imag[n]] = fn(n);
        return [name, this.ctx.createPeriodicWave(real, imag, { disableNormalization: false })];
      })
    );
  }
  /** @this {SoundEngineContext} */
  _resolveReverbDurationSec() {
    if (!isCoarsePointer(globalThis.window))
      return isGeckoEngine(globalThis.window) ? REVERB_DUR_CONSERVATIVE_SEC : REVERB_DUR_DESKTOP_SEC;
    return this.settings?.preset === 'PERFORMANCE' ? REVERB_DUR_MOBILE_PERF_SEC : REVERB_DUR_CONSERVATIVE_SEC;
  }
  /**
   * @this {SoundEngineContext}
   * @param {FilterTuple | null} filt
   * @param {number} t
   * @returns {BiquadFilterNode | null}
   */
  _mkFiltTuple(filt, t) {
    if (!filt) return null;
    const f = lockNodeChannels(this.ctx.createBiquadFilter(), 1);
    f.type = filt[0];
    if (filt[2] !== undefined) f.Q.value = filt[2];
    if (typeof filt[1] === 'number') f.frequency.value = filt[1];
    else applyRamps(f.frequency, t, filt[1]);
    return f;
  }
  /**
   * Schedule a procedural oscillator voice with optional custom `@wave`, filter tuple, and end-disconnect nodes.
   * @this {SoundEngineContext}
   * @param {AudioNode} dest Destination node.
   * @param {number} t Start time in `AudioContext` seconds.
   * @param {number} dur Duration in seconds.
   * @param {string} wave Oscillator waveform or `'@waveName'` lookup into `this.waves`.
   * @param {RampSpec} freq Frequency (Hz) scalar or ramp tuple.
   * @param {RampSpec} gain Linear gain scalar or ramp tuple.
   * @param {FilterTuple | null} [filt=null] Optional filter tuple.
   * @param {boolean} [bgm=false] Register gain node for BGM voice stealing/flushing.
   * @param {Array<AudioNode | null> | null} [end=null] Custom `[outNode, extraA]` disconnect targets on end.
   * @returns {OscillatorNode} Scheduled oscillator node.
   */
  _osc(dest, t, dur, wave, freq, gain, filt = null, bgm = false, end = null) {
    const osc = this.ctx.createOscillator(),
      g = this.ctx.createGain();
    if (wave[0] === '@') applyWave(osc, this.waves?.[wave.slice(1)], 'sawtooth');
    else osc.type = /** @type {OscillatorType} */ (wave);
    applyRamps(osc.frequency, t, freq);
    applyRamps(g.gain, t, gain);
    chainNodes(osc, this._mkFiltTuple(filt, t), g, dest);
    bindEndedDisconnect(osc, end ? end[0] : g, end?.[1]);
    if (bgm) this._trackBgmGain(g, t + dur);
    osc.start(t);
    osc.stop(t + dur);
    return osc;
  }
  /**
   * Shorthand to schedule a BGM-tracked oscillator voice without filter or custom disconnect targets.
   * @this {SoundEngineContext}
   * @param {AudioNode} dest Destination node.
   * @param {number} t Start time in `AudioContext` seconds.
   * @param {number} dur Duration in seconds.
   * @param {string} wave Oscillator waveform or `'@waveName'`.
   * @param {RampSpec} freq Frequency (Hz) scalar or ramp tuple.
   * @param {RampSpec} gain Linear gain scalar or ramp tuple.
   * @returns {OscillatorNode} Scheduled oscillator node.
   */
  _bgmOsc(dest, t, dur, wave, freq, gain) {
    return this._osc(dest, t, dur, wave, freq, gain, null, true);
  }
  /**
   * Schedule a buffer-noise voice with optional filter, playback rate, BGM tracking, and random buffer offset.
   * @this {SoundEngineContext}
   * @param {AudioNode} dest Destination node.
   * @param {number} t Start time in `AudioContext` seconds.
   * @param {number} dur Duration in seconds.
   * @param {RampSpec} gain Linear gain scalar or ramp tuple.
   * @param {FilterTuple | null} [filt=null] Optional filter tuple.
   * @param {{ buf?: AudioBuffer | null, rate?: number, bgm?: boolean, end?: Array<AudioNode | null> | null, randomOff?: boolean }} [opts] Noise playback options.
   * @returns {AudioBufferSourceNode | null} Scheduled buffer source, or `null` if no buffer is available.
   */
  _nse(dest, t, dur, gain, filt = null, { buf, rate, bgm, end, randomOff = true } = {}) {
    const buffer = buf || this.noiseBuffer;
    if (!buffer) return null;
    const src = this.ctx.createBufferSource(),
      g = this.ctx.createGain();
    src.buffer = buffer;
    if (rate !== undefined && src.playbackRate) src.playbackRate.value = rate;
    applyRamps(g.gain, t, gain);
    chainNodes(src, this._mkFiltTuple(filt, t), g, dest);
    bindEndedDisconnect(src, end ? end[0] : g, end?.[1]);
    if (bgm) this._trackBgmGain(g, t + dur);
    if (randomOff) startNoiseWithRandomOffset(src, t, dur * Math.max(1, rate || 1));
    else src.start(t);
    src.stop(t + dur);
    return src;
  }
  /**
   * @param {number} sr
   * @returns {PrebakedAudioSpec}
   */
  _makePrebakedSpec(sr) {
    const mob = this.settings?.preset === 'MOBILE';
    return {
      sr,
      noiseDurSec: mob ? 1 : 2,
      irSec: mob
        ? 0
        : /** @type {SoundEngineContext} */ (/** @type {unknown} */ (this))._resolveReverbDurationSec(),
      noise: null,
      crackle: null,
      snareMain: null,
      snareGhost: null,
      lasers: null,
      irChannels: null,
      complete: false,
    };
  }
  /**
   * Synchronously pre-synthesize noise, crackle, snare, laser, and reverb IR Float32 buffers off-context
   * before `init()` runs (safe to invoke during boot before user gesture).
   * @param {number} [sr=48000] Target sample rate in Hz.
   */
  prewarmBuffers(sr = DEFAULT_SAMPLE_RATE) {
    const self = /** @type {SoundEngineContext} */ (/** @type {unknown} */ (this));
    if (self._prebaked?.sr === sr && self._prebaked.complete) return;
    const p = this._makePrebakedSpec(sr);
    p.noise = synthesizeNoiseData(sr, p.noiseDurSec);
    p.crackle = synthesizeCrackleData(sr);
    p.snareMain = synthesizeSnareData(sr, 0.145, 184, 0.68, 0.42);
    p.snareGhost = synthesizeSnareData(sr, 0.095, 208, 0.48, 0.22);
    p.lasers = synthesizeLaserVariantsData(sr);
    p.irChannels = p.irSec > 0 ? synthesizeReverbIrChannels(sr, p.irSec) : null;
    p.complete = true;
    self._prebaked = p;
  }
  /**
   * @param {number} sr
   * @param {number} irSec
   * @param {number} chunk
   * @param {() => Promise<void>} pause
   * @param {() => boolean} aborted
   * @returns {Promise<Array<Float32Array<ArrayBuffer>> | null>}
   */
  async _prewarmReverbIrAsync(sr, irSec, chunk, pause, aborted) {
    const irLen = Math.floor(sr * irSec),
      ch = [new Float32Array(irLen), new Float32Array(irLen)];
    for (let c = 0; c < 2; c++) {
      for (let off = 0, lp = 0; off < irLen; off += chunk) {
        await pause();
        if (aborted()) return null;
        lp = fillReverbIrChunk(ch[c], off, Math.min(irLen, off + chunk), irLen, lp);
      }
    }
    applyReverbEarlyTaps(ch, sr, irLen);
    return ch;
  }
  /**
   * Time-sliced asynchronous pre-synthesis of PCM buffers and reverb IR, aborting cleanly if `init()` starts mid-flight.
   * @param {number} [sr=48000] Target sample rate in Hz.
   * @param {{ yieldMs?: number, irChunkSamples?: number }} [opts] Time-slicing budget options.
   * @returns {Promise<boolean>} `true` if prewarm completed, `false` if already ready or aborted by `init()`.
   */
  async prewarmBuffersAsync(sr = DEFAULT_SAMPLE_RATE, { yieldMs = 16, irChunkSamples = 16384 } = {}) {
    const self = /** @type {SoundEngineContext} */ (/** @type {unknown} */ (this));
    if (self.ctx || (self._prebaked?.sr === sr && self._prebaked.complete)) return false;
    const pre = (self._prebaked = this._makePrebakedSpec(sr));
    // sleep-allow: frame-yield
    const pause = () => new Promise((r) => setTimeout(r, yieldMs));
    const aborted = () => Boolean(self.ctx) || self._prebaked !== pre;
    for (const step of [
      () => (pre.noise = synthesizeNoiseData(sr, pre.noiseDurSec)),
      () => (pre.crackle = synthesizeCrackleData(sr)),
      () => (
        (pre.snareMain = synthesizeSnareData(sr, 0.145, 184, 0.68, 0.42)),
        (pre.snareGhost = synthesizeSnareData(sr, 0.095, 208, 0.48, 0.22))
      ),
    ]) {
      step();
      await pause();
      if (aborted()) return false;
    }
    pre.lasers = synthesizeLaserVariantsData(sr);
    if (pre.irSec > 0) {
      pre.irChannels = await this._prewarmReverbIrAsync(sr, pre.irSec, irChunkSamples, pause, aborted);
      if (!pre.irChannels) return false;
    }
    pre.complete = true;
    return true;
  }
}
for (const mixin of [AUDIO_GRAPH_METHODS, SFX_BANK_METHODS, BGM_VOICES_METHODS, BGM_SEQUENCER_METHODS]) {
  Object.defineProperties(SoundEngine.prototype, Object.getOwnPropertyDescriptors(mixin));
}
for (const name of Object.keys(SFX_PATCHES)) {
  SoundEngine.prototype[name] = /** @this {SoundEngineContext} */ function () {
    this._runPatch(name);
  };
}
