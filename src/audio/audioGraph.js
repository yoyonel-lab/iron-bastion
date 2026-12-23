// @ts-check
/** WebAudio graph lifecycle, buses, reverb/delay, preset switching, volumes, and voice pooling. */
import { clamp } from '../core/math.js';
import { isCoarsePointer, isGeckoEngine } from '../core/device.js';
import { resetSoundBankBuffers } from './bgmSoundBank.js';
import {
  DELAY_TRACK_KINDS,
  GRAPH_NULL_FIELDS,
  SCORE_STATE_PROPS,
  applyWave,
  chainNodes,
  disconnectSafe,
  getMasterLimiterCurve,
  lockNodeChannels,
  mkDelay,
  mkFilter,
  mkGain,
  mkShaper,
  mkTanhCurve,
  pruneGreater,
  rampLinear,
  setParamTargetSafe,
  sumArrayBytes,
  sumPcmBytes,
  synthesizeCrackleData,
  synthesizeLaserVariantsData,
  synthesizeNoiseData,
  synthesizeReverbIrChannels,
  synthesizeSnareData,
  toAudioBuffer,
} from './audioSynthPrimitives.js';

/** @typedef {import('./audioSynthPrimitives.js').SoundEngineContext} SoundEngineContext */
/** @typedef {import('./audioSynthPrimitives.js').BgmScoreState} BgmScoreState */
/** @typedef {import('./audioSynthPrimitives.js').BgmTrackMix} BgmTrackMix */

const DEFAULT_SAMPLE_RATE = 48000;
const DEFAULT_MAX_VOICES = 32;
const VOICE_BUS_THRESHOLD_RATIO = 0.6;
const VOICE_STEAL_FADE_SEC = 0.012;
const VOICE_STEAL_DISCONNECT_MS = 25;
const ENGINE_IDLE_STOP_MS = 350;
const REVERB_ATTACH_DELAY_MS = 16;
const MASTER_GAIN_SCALE = 0.62;
const BGM_GAIN_SCALE = 0.85;
const COMMS_GAIN_SCALE = 1.15;
const REVERB_CONNECT_THRESHOLD = 0.001;

/**
 * Mixin methods mounted on `SoundEngine.prototype` managing the WebAudio node graph,
 * `MOBILE`/`DESKTOP` preset rebuilds, master/sub/comms/BGM buses, voice-stealing, and runtime stats.
 * @type {Record<string, any> & ThisType<SoundEngineContext>}
 */
export const AUDIO_GRAPH_METHODS = {
  /** @param {number} durSec */
  _buildNoiseAndPercussionBuffers(durSec) {
    const sr = this.ctx.sampleRate || DEFAULT_SAMPLE_RATE,
      pre = this._prebaked?.sr === sr ? this._prebaked : null;
    const lasers = pre?.lasers || synthesizeLaserVariantsData(sr);
    this.noiseBuffer = toAudioBuffer(
      this.ctx,
      pre?.noiseDurSec === durSec && pre.noise ? pre.noise : synthesizeNoiseData(sr, durSec),
      sr
    );
    this.crackleBuffer = toAudioBuffer(this.ctx, pre?.crackle || synthesizeCrackleData(sr), sr);
    this.snareMainBuf = toAudioBuffer(
      this.ctx,
      pre?.snareMain || synthesizeSnareData(sr, 0.145, 184, 0.68, 0.42),
      sr
    );
    this.snareGhostBuf = toAudioBuffer(
      this.ctx,
      pre?.snareGhost || synthesizeSnareData(sr, 0.095, 208, 0.48, 0.22),
      sr
    );
    this.laserPlasmaBufs = lasers.plasma.map((arr) => toAudioBuffer(this.ctx, arr, sr));
    this.laserSquareBuf = toAudioBuffer(this.ctx, lasers.square, sr);
    if (this._prebaked) {
      if (this._prebaked.sr !== sr || !this._prebaked.irChannels) this._prebaked = null;
      else
        this._prebaked.noise =
          this._prebaked.crackle =
          this._prebaked.snareMain =
          this._prebaked.snareGhost =
          this._prebaked.lasers =
            null;
    }
  },
  /**
   * @param {number} ratio
   * @param {number} attack
   * @param {number} release
   */
  _buildCoreBuses(ratio, attack, release) {
    const c = this.ctx,
      comp = lockNodeChannels(c.createDynamicsCompressor(), 2);
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = ratio;
    comp.attack.value = attack;
    comp.release.value = release;
    this.comp = comp;
    for (const k of 'master sfxGain bgmGain bgmDuckGain bgmXfadeGain'.split(' ')) this[k] = mkGain(c, 1, 2);
    this.bgmSyncGain = mkGain(c, this._fastForwardMuted || this._silentSeek ? 0 : 1, 2);
    this.commsGain = mkGain(c, 1, 1);
    this.subGain = mkGain(c, 1, 1);
    this.commsFilter = mkFilter(c, 'bandpass', 1280, 0.95, 1);
    this.bgmEqLow = mkFilter(c, 'lowshelf', 120, null, 2);
    this.bgmEqMid = mkFilter(c, 'peaking', 1200, 0.8, 2);
    this.bgmEqHigh = mkFilter(c, 'highshelf', 4800, null, 2);
    chainNodes(
      this.bgmDuckGain,
      this.bgmSyncGain,
      this.bgmXfadeGain,
      this.bgmGain,
      this.bgmEqLow,
      this.bgmEqMid,
      this.bgmEqHigh,
      comp
    );
    chainNodes(this.commsGain, this.commsFilter, comp);
    this.masterLimiter = typeof c.createWaveShaper === 'function' ? mkShaper(c, getMasterLimiterCurve(), 2) : null;
    chainNodes(comp, this.masterLimiter, this.master, c.destination);
  },
  /**
   * @param {BgmTrackMix} tr
   * @param {GainNode} gainNode
   * @param {StereoPannerNode} panNode
   */
  _connectTrackFormant(tr, gainNode, panNode) {
    if (tr.kind !== 'strings' && tr.kind !== 'lead_strings' && tr.kind !== 'trumpet')
      return void gainNode.connect(panNode);
    const isTp = tr.kind === 'trumpet',
      isV = tr.name?.toLowerCase().includes('viola');
    const fm = mkFilter(this.ctx, 'peaking', isTp ? 1380 : isV ? 235 : 295, isTp ? 1.4 : 1.15, 1);
    fm.gain.value = this.bgmSynthMode === 'ORCHESTRAL' ? 0 : isTp ? 3.2 : 2.8;
    tr.formantNode = fm;
    chainNodes(gainNode, fm, panNode);
  },
  /** @param {BgmScoreState} st */
  _ensureScoreTrackBuses(st) {
    if (!st || !this.ctx || st._busesReady) return;
    for (const tr of st.trackMix) {
      const gainNode = mkGain(this.ctx, tr.mute ? 0 : tr.gain, 1),
        panNode = this.ctx.createStereoPanner();
      panNode.pan.value = clamp(tr.pan, -0.95, 0.95);
      this._connectTrackFormant(tr, gainNode, panNode);
      tr.gainNode = gainNode;
      tr.panNode = panNode;
    }
    st._busesReady = true;
  },
  /**
   * @param {BgmScoreState} st
   * @param {boolean} connected
   */
  _setScoreBusConnected(st, connected) {
    if (!st || !this.bgmDuckGain) return;
    if (connected) this._ensureScoreTrackBuses(st);
    for (const tr of st.trackMix) {
      if (!tr.panNode) continue;
      if (connected) {
        tr.panNode.connect(this.bgmDuckGain);
        if (this.delaySend && DELAY_TRACK_KINDS.has(tr.kind)) tr.panNode.connect(this.delaySend);
      } else disconnectSafe(tr.panNode);
    }
  },
  _initDesktopReverbAndDelay() {
    const c = this.ctx,
      sr = c.sampleRate || DEFAULT_SAMPLE_RATE,
      irSec = this._resolveReverbDurationSec();
    const convolver = lockNodeChannels(c.createConvolver(), 2),
      revLpf = mkFilter(c, 'lowpass', 4600, null, 2);
    const delayL = mkDelay(c, 0.5, 0.115, 1),
      delayR = mkDelay(c, 0.5, 0.175, 1);
    const delayFilt = mkFilter(c, 'lowpass', 2500, null, 2),
      merger = c.createChannelMerger(2);
    this.reverbSend = mkGain(c, 0.22, 2);
    this.delaySend = mkGain(c, 0.14, 1);
    this.delaySend.connect(delayL);
    this.delaySend.connect(delayR);
    delayL.connect(merger, 0, 0);
    delayR.connect(merger, 0, 1);
    chainNodes(merger, delayFilt, this.comp);
    chainNodes(delayFilt, mkGain(c, 0.2, 1), delayL);
    this.sfxGain.connect(this.reverbSend);
    this.bgmGain.connect(this.reverbSend);
    this.sfxGain.connect(this.delaySend);
    chainNodes(
      this.reverbSend,
      mkDelay(c, 0.05, 0.016, 2),
      mkFilter(c, 'highpass', 240, null, 2),
      revLpf,
      convolver,
      this.comp
    );
    this.convolver = convolver;
    this.revLpf = revLpf;
    this.convolverConnected = true;
    this._reverbAttachTimer = setTimeout(() => {
      this._reverbAttachTimer = null;
      if (!this.ctx || this.convolver !== convolver) return;
      const pre = this._prebaked?.sr === sr && this._prebaked.irSec === irSec ? this._prebaked.irChannels : null;
      const ch = pre || synthesizeReverbIrChannels(sr, irSec),
        irBuf = this.ctx.createBuffer(2, ch[0].length, sr);
      irBuf.getChannelData(0).set(ch[0]);
      irBuf.getChannelData(1).set(ch[1]);
      convolver.buffer = irBuf;
      this._prebaked = null;
    }, REVERB_ATTACH_DELAY_MS);
  },
  /** @param {boolean} isMobile */
  _initPresetGraph(isMobile) {
    if (isMobile) {
      this._buildNoiseAndPercussionBuffers(1.0);
      this._prebaked = null;
      this.sfxGain.connect(this.comp);
      this.subGain.connect(this.comp);
      return;
    }
    const c = this.ctx;
    if (!this.sharedVibLfo) this.sharedVibLfo = this._startEngineOsc(null, 'sine', 5.65, null);
    this.shaper = mkShaper(c, mkTanhCurve(1.15), 2);
    chainNodes(this.sfxGain, this.shaper, this.comp);
    chainNodes(
      this.subGain,
      mkFilter(c, 'highpass', 34, null, 1),
      mkShaper(c, mkTanhCurve(1.55), 1),
      mkFilter(c, 'lowpass', 185, null, 1),
      this.comp
    );
    this._buildNoiseAndPercussionBuffers(2.0);
    this._initDesktopReverbAndDelay();
    if (this.bgmSynthMode === 'ORCHESTRAL' && !this._soundBankLoaded) this.ensureSoundBank();
  },
  /**
   * @param {string | null} wave
   * @param {OscillatorType} fallback
   * @param {number} freq
   * @param {AudioNode | null} dest
   * @returns {OscillatorNode}
   */
  _startEngineOsc(wave, fallback, freq, dest) {
    const osc = this.ctx.createOscillator();
    if (wave) applyWave(osc, this.waves?.[wave], fallback);
    else osc.type = fallback;
    osc.frequency.value = freq;
    if (dest) osc.connect(dest);
    osc.start();
    return osc;
  },
  _startEngineSources() {
    if (!this.ctx || !this.engineFilter || this._engineRunning) return;
    this._engineRunning = true;
    if (this._graphPreset === 'MOBILE')
      return void (this.engineOsc = this._startEngineOsc('turbine', 'triangle', 82, this.engineFilter));
    this._engineLfoGain = this.ctx.createGain();
    this._engineLfoGain.gain.value = 32;
    this._engineLfoGain.connect(this.engineFilter.frequency);
    this.engineLfo = this._startEngineOsc(null, 'sine', 5.4, this._engineLfoGain);
    this.engineOsc = this._startEngineOsc('turbine', 'sawtooth', 82, this.engineFilter);
    this.engineOsc2 = this._startEngineOsc('turbine', 'sawtooth', 82.65, this.engineFilter);
    this.engineSub = this._startEngineOsc(null, 'triangle', 41, this.engineFilter);
    if (this.jetFilter && this.noiseBuffer) {
      this.jetNoiseSrc = this.ctx.createBufferSource();
      this.jetNoiseSrc.buffer = this.noiseBuffer;
      this.jetNoiseSrc.loop = true;
      this.jetNoiseSrc.connect(this.jetFilter);
      this.jetNoiseSrc.start();
    }
  },
  _stopEngineSources() {
    if (this._engineIdleTimer) (clearTimeout(this._engineIdleTimer), (this._engineIdleTimer = null));
    for (const src of [this.engineOsc, this.engineOsc2, this.engineSub, this.engineLfo, this.jetNoiseSrc]) {
      if (!src) continue;
      try {
        src.stop?.();
      } catch (_) {}
      disconnectSafe(src);
    }
    disconnectSafe(this._engineLfoGain);
    for (const k of 'engineOsc engineOsc2 engineSub engineLfo _engineLfoGain jetNoiseSrc'.split(' '))
      this[k] = null;
    this._engineRunning = false;
  },
  _bindLifecycleListeners() {
    if (!this._visBound && typeof document !== 'undefined' && document.addEventListener) {
      this._visBound = true;
      this._onVisibilityChange = () => {
        if (!this.ctx) return;
        if (document.visibilityState === 'hidden') (this.silenceEngine(), this.ctx.suspend?.().catch(() => {}));
        else if (!this.muted && this.ctx.state === 'suspended') this.ctx.resume?.().catch(() => {});
      };
      document.addEventListener('visibilitychange', this._onVisibilityChange);
    }
    const md = !this._deviceChangeBound && globalThis.navigator?.mediaDevices;
    if (md?.addEventListener) {
      this._deviceChangeBound = true;
      this._onDeviceChange = () => {
        this.audioDeviceChanges++;
        if (this.ctx && !this.muted && this.ctx.state === 'suspended') this.ctx.resume?.().catch(() => {});
      };
      md.addEventListener('devicechange', this._onDeviceChange);
    }
  },
  _getScoreStates() {
    return SCORE_STATE_PROPS.map((p) => this[p]);
  },
  /** @param {boolean} clearBuses */
  _resetScoreStates(clearBuses) {
    for (const st of this._getScoreStates()) {
      st.loopStart = null;
      st.lastTickTime = 0;
      st.syncedSpeed = 1;
      st.cursors.fill(0);
      if (clearBuses) {
        st._busesReady = false;
        for (const tr of st.trackMix) tr.gainNode = tr.panNode = null;
      }
    }
  },
  _resetContextClocksAndNodes() {
    this.duckUntil = 0;
    this._lastBoostAmt = this._lastPaused = this._lastDucked = null;
    this._lastThrustAt = -1;
    this.lastLowShieldAt =
      this.lastEnemyShotAt =
      this.lastHitAt =
      this.lastSplashAt =
      this.lastArmorRicochetAt =
        -10;
    this.convolverConnected = this._engineRunning = false;
    for (const k of GRAPH_NULL_FIELDS) this[k] = null;
  },
  _teardownContext() {
    this._stopEngineSources();
    if (this._reverbAttachTimer) (clearTimeout(this._reverbAttachTimer), (this._reverbAttachTimer = null));
    this._resetScoreStates(true);
    for (const e of this._bgmActiveGains) disconnectSafe(e?.gainNode);
    for (const e of this._voiceMeta) disconnectSafe(e?.gainNode);
    this._bgmActiveGains.length =
      this._voiceMeta.length =
      this.voiceEndTimes.length =
      this.bgmVoiceEndTimes.length =
        0;
    if (this._soundBank) resetSoundBankBuffers(this._soundBank);
    this.activeScoreState = this._connectedScoreState = this._currentVoiceBus = this._currentVoiceDest = null;
    this._bgmSwitchAt = this._bgmXfadeEnd = 0;
    try {
      this.sharedVibLfo?.stop?.();
    } catch (_) {}
    this.sharedVibLfo = null;
    try {
      this.ctx?.close?.();
    } catch (_) {}
    this.ctx = null;
    this._resetContextClocksAndNodes();
  },
  /** Remove lifecycle listeners, stop engine sources, and close the active `AudioContext`. */
  dispose() {
    if (this._visBound && this._onVisibilityChange && typeof document !== 'undefined')
      document.removeEventListener?.('visibilitychange', this._onVisibilityChange);
    if (this._deviceChangeBound && this._onDeviceChange)
      globalThis.navigator?.mediaDevices?.removeEventListener?.('devicechange', this._onDeviceChange);
    this._visBound = this._isGecko = this._deviceChangeBound = false;
    this._onVisibilityChange = this._onDeviceChange = this._prebaked = null;
    this._teardownContext();
  },
  /**
   * Rebuild the WebAudio graph when switching between `MOBILE` and `DESKTOP` presets.
   * @returns {boolean} `true` if a live context was torn down and re-initialized.
   */
  syncPresetGraph() {
    const nextPreset = this.settings.preset === 'MOBILE' ? 'MOBILE' : 'DESKTOP';
    if (!this.ctx || this._graphPreset === nextPreset) return false;
    this._teardownContext();
    this.init();
    return true;
  },
  /** @param {boolean} isMobile */
  _initEngineBuses(isMobile) {
    this.engineFilter = mkFilter(this.ctx, 'lowpass', isMobile ? 240 : 220, isMobile ? 1.6 : 2.1, 1);
    this.engineGain = mkGain(this.ctx, 0, 1);
    chainNodes(this.engineFilter, this.engineGain, this.sfxGain);
    if (!isMobile) {
      this.jetFilter = mkFilter(this.ctx, 'bandpass', 340, 0.9, 1);
      this.jetGain = mkGain(this.ctx, 0, 1);
      chainNodes(this.jetFilter, this.jetGain, this.sfxGain);
    }
    this._startEngineSources();
  },
  /** Create (or resume) the WebAudio `AudioContext`, buses, procedural buffers, and engine oscillators. */
  init() {
    if (this.ctx) {
      if (!this.muted && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AC) return;
    try {
      const isMobile = this.settings.preset === 'MOBILE';
      this._isGecko = isGeckoEngine(globalThis.window);
      const lowLat = !isMobile && !isCoarsePointer(globalThis.window) && !this._isGecko;
      this.ctx = new AC({ latencyHint: lowLat ? 'interactive' : 'balanced' });
      this._graphPreset = isMobile ? 'MOBILE' : 'DESKTOP';
      this._bindLifecycleListeners();
      this._buildCoreBuses(isMobile ? 4.0 : 3.4, isMobile ? 0.003 : 0.004, isMobile ? 0.15 : 0.16);
      this._buildPeriodicWaves();
      this._initPresetGraph(isMobile);
      this._ensureScoreTrackBuses(this.phase1State);
      if (this._soundBank) resetSoundBankBuffers(this._soundBank);
      this._connectedScoreState = null;
      this.applyVolumes();
      this._initEngineBuses(isMobile);
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    } catch (err) {
      console.warn('[SoundEngine] init failed:', err);
    }
  },
  /** Apply current master, SFX, sub-bass, reverb/delay sends, BGM, and comms gains to the live graph. */
  applyVolumes() {
    if (!this.ctx || !this.master) return;
    if (this.muted && this.ctx.state === 'running') this.ctx.suspend?.().catch(() => {});
    else if (!this.muted && this.ctx.state === 'suspended') this.ctx.resume?.().catch(() => {});
    const v = (val, def) => (Number.isFinite(val) ? val : def),
      volSfx = v(this.settings.volSfx, 0.9);
    const revMix = this.settings.sfxReverbMix ?? 0.22;
    this.master.gain.value = this.muted ? 0 : v(this.settings.volMaster, 0.85) * MASTER_GAIN_SCALE;
    this.sfxGain.gain.value = volSfx;
    if (this.subGain) this.subGain.gain.value = volSfx * (this.settings.sfxSubGain ?? 0.95);
    if (this.reverbSend) this.reverbSend.gain.value = revMix;
    if (
      this.convolver &&
      this.revLpf &&
      this.comp &&
      revMix > REVERB_CONNECT_THRESHOLD !== this.convolverConnected
    ) {
      const op = revMix > REVERB_CONNECT_THRESHOLD ? 'connect' : 'disconnect';
      this.revLpf[op](this.convolver);
      this.convolver[op](this.comp);
      this.convolverConnected = revMix > REVERB_CONNECT_THRESHOLD;
    }
    if (this.delaySend) this.delaySend.gain.value = this.settings.sfxDelayMix ?? 0.14;
    this.bgmGain.gain.value = this.bgmEnabled ? v(this.settings.volBgm, 0.85) * BGM_GAIN_SCALE : 0;
    this.commsGain.gain.value = v(this.settings.volComms, 0.85) * COMMS_GAIN_SCALE;
  },
  /** @param {number} now */
  _pruneVoices(now) {
    pruneGreater(this.voiceEndTimes, now);
    pruneGreater(this.bgmVoiceEndTimes, now);
    let w = 0;
    for (let i = 0; i < this._voiceMeta.length; i++) {
      const m = this._voiceMeta[i];
      if (m.endAt > now) this._voiceMeta[w++] = m;
      else disconnectSafe(m.gainNode);
    }
    this._voiceMeta.length = w;
  },
  /**
   * @param {number} now
   * @param {boolean} critical
   * @returns {boolean}
   */
  _tryStealOldestVoice(now, critical) {
    let idx = this._voiceMeta.findIndex((m) => !m.critical && m.gainNode);
    if (idx < 0) idx = this._voiceMeta.findIndex((m) => !m.critical);
    if (idx < 0 && critical) idx = this._voiceMeta.findIndex((m) => m.gainNode);
    if (idx < 0 && critical && this._voiceMeta.length > 0) idx = 0;
    if (idx < 0) return false;
    const [stolen] = this._voiceMeta.splice(idx, 1);
    if (idx < this.voiceEndTimes.length) this.voiceEndTimes.splice(idx, 1);
    if (stolen?.gainNode) {
      const g = stolen.gainNode.gain;
      if (g?.linearRampToValueAtTime)
        (rampLinear(g, now, 0, VOICE_STEAL_FADE_SEC),
          /** @type {any} */ (
            setTimeout(() => disconnectSafe(stolen.gainNode), VOICE_STEAL_DISCONNECT_MS)
          )?.unref?.());
      else (g?.setValueAtTime?.(0, now), disconnectSafe(stolen.gainNode));
      this.stolenVoices++;
    }
    this.droppedVoices++;
    return true;
  },
  _sfxOut() {
    return this._currentVoiceBus || this._currentVoiceDest || this.sfxGain;
  },
  /** @param {boolean} [critical=false] */
  _canSpawnVoice(critical = false) {
    this._currentVoiceBus = this._currentVoiceDest = null;
    this._pendingVoiceCritical = Boolean(critical);
    if (!this.ctx) return false;
    if (this.ctx.state && this.ctx.state !== 'running') {
      if (!this.muted) this.ctx.resume?.().catch(() => {});
      return false;
    }
    const now = this.ctx.currentTime;
    this._pruneVoices(now);
    if (this.voiceEndTimes.length >= (this.settings.audioMaxVoices ?? DEFAULT_MAX_VOICES)) {
      if (this._tryStealOldestVoice(now, Boolean(critical))) return true;
      this.droppedVoices++;
      return false;
    }
    return true;
  },
  /**
   * @param {number} stopTime
   * @param {AudioNode | null} [dest=this.sfxGain]
   */
  _trackVoice(stopTime, dest = this.sfxGain) {
    if (!this.ctx) return;
    this._pruneVoices(this.ctx.currentTime);
    const cap = this.settings.audioMaxVoices ?? DEFAULT_MAX_VOICES;
    const bus =
      this.voiceEndTimes.length >= Math.floor(cap * VOICE_BUS_THRESHOLD_RATIO) && this.ctx.createGain
        ? this.ctx.createGain()
        : null;
    if (bus && dest) bus.connect?.(dest);
    this._currentVoiceBus = bus;
    this._currentVoiceDest = dest;
    this.voiceEndTimes.push(stopTime);
    this._voiceMeta.push({ endAt: stopTime, critical: this._pendingVoiceCritical, gainNode: bus });
    if (this.voiceEndTimes.length > this.peakVoices) this.peakVoices = this.voiceEndTimes.length;
  },
  /**
   * Return live WebAudio diagnostics (context state, latency, voice counts, steals/drops, PCM & prebaked bytes).
   * @returns {Record<string, any>} Audio telemetry snapshot.
   */
  getStats() {
    const hasCtx = Boolean(this.ctx),
      now = hasCtx ? this.ctx.currentTime : 0,
      p = this._prebaked;
    if (hasCtx) this._pruneVoices(now);
    const prebakedBytes = p
      ? sumArrayBytes([
          p.noise,
          p.crackle,
          p.snareMain,
          p.snareGhost,
          ...(p.lasers?.plasma || []),
          p.lasers?.square,
          ...(p.irChannels || []),
        ])
      : 0;
    const pcmBufferBytes = sumPcmBytes([
      this.noiseBuffer,
      this.crackleBuffer,
      this.snareMainBuf,
      this.snareGhostBuf,
      ...(this.laserPlasmaBufs || []),
      this.laserSquareBuf,
      this.convolver?.buffer,
    ]);
    const a = {
      state: hasCtx ? this.ctx.state || 'running' : 'uninit',
      sampleRate: hasCtx ? this.ctx.sampleRate || 0 : 0,
    };
    const b = {
      latencyMs: hasCtx ? Math.round(((this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0)) * 1000) : 0,
      activeVoices: hasCtx ? this.voiceEndTimes.length : 0,
    };
    const c = {
      maxVoices: this.settings.audioMaxVoices ?? DEFAULT_MAX_VOICES,
      peakVoices: this.peakVoices,
      droppedVoices: this.droppedVoices,
      stolenVoices: this.stolenVoices,
    };
    const d = {
      activeBgmVoices: hasCtx ? this.bgmVoiceEndTimes.length : 0,
      peakBgmVoices: this.peakBgmVoices,
      droppedBgmVoices: this.droppedBgmVoices,
      stolenBgmVoices: this.stolenBgmVoices,
    };
    const e = {
      lateSkippedBgmNotes: this.lateSkippedBgmNotes,
      engineGraphActive: hasCtx && Boolean(this._engineRunning),
      pcmBufferBytes,
      prebakedBytes,
    };
    return Object.assign(a, b, c, d, e, {
      convolverConnected: hasCtx && Boolean(this.convolverConnected),
      graphPreset: this._graphPreset,
      level2ScoresLoaded: this._level2ScoresLoaded,
      audioDeviceChanges: this.audioDeviceChanges,
      duckActive: hasCtx && now < this.duckUntil,
    });
  },
  /**
   * Duck BGM and thruster buses temporarily for loud explosions, beams, or comms lines.
   * @param {number} [factor=0.42] Linear duck gain target (`0.15..1`).
   * @param {number} [holdSec=0.14] Hold duration in seconds.
   * @param {number} [relSec=0.35] Exponential release duration in seconds.
   */
  _duckMix(factor = 0.42, holdSec = 0.14, relSec = 0.35) {
    if (!this.ctx || !this.bgmDuckGain || this.settings.audioDucking === false) return;
    const t = this.ctx.currentTime,
      endAt = t + holdSec + relSec,
      g = this.bgmDuckGain.gain;
    this.duckUntil = Math.max(this.duckUntil, endAt);
    if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(t);
    else (g.cancelScheduledValues?.(t), g.setValueAtTime(clamp(g.value, 0.12, 1), t));
    g.linearRampToValueAtTime(clamp(factor, 0.15, 1), t + 0.015);
    g.exponentialRampToValueAtTime(1, endAt);
    if (this.engineGain) (setParamTargetSafe(this.engineGain.gain, 0.008, t, 0.02), (this._lastDucked = true));
  },
  /**
   * Toggle master audio mute and synchronize context/bus gains.
   * @returns {boolean} `true` when unmuted (`!muted`), `false` when muted.
   */
  toggleMute() {
    this.muted = !this.muted;
    this.applyVolumes();
    return !this.muted;
  },
  /**
   * Toggle background music playback gain.
   * @returns {boolean} Updated `bgmEnabled` state.
   */
  toggleBgm() {
    this.bgmEnabled = !this.bgmEnabled;
    this.applyVolumes();
    return this.bgmEnabled;
  },
  /** Ramp engine/jet gains to zero and schedule idle oscillator shutdown after `350 ms`. */
  silenceEngine() {
    if (!this.ctx || !this.engineGain) return;
    const t = this.ctx.currentTime;
    setParamTargetSafe(this.engineGain.gain, 0, t, 0.04);
    if (this.jetGain) setParamTargetSafe(this.jetGain.gain, 0, t, 0.04);
    this._lastBoostAmt = null;
    this._lastPaused = true;
    if (this._engineRunning && !this._engineIdleTimer) {
      this._engineIdleTimer = setTimeout(
        () => ((this._engineIdleTimer = null), this._stopEngineSources()),
        ENGINE_IDLE_STOP_MS
      );
      /** @type {any} */ (this._engineIdleTimer)?.unref?.();
    }
  },
  /**
   * Duck BGM volume during pause and flush active BGM voices when pausing.
   * @param {boolean} active `true` when paused, `false` when resumed.
   * @returns {boolean} `true` if the live context accepted the duck change.
   */
  setPauseDuck(active) {
    const gp = this.bgmDuckGain?.gain;
    if (!this.ctx || !gp) return false;
    const paused = Boolean(active);
    setParamTargetSafe(gp, paused ? 0.3 : 1, this.ctx.currentTime || 0, paused ? 0.14 : 0.12);
    if (paused) this.flushBgmVoices({ keepMuted: this._fastForwardMuted || this._silentSeek });
    this._bgmResyncPending = true;
    return true;
  },
};
