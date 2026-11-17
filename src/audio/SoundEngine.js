import { clamp } from '../core/math.js';
import { BOSS_BGM_BPM, BOSS_BGM_PPQ, BOSS_BGM_TOTAL_TICKS, BOSS_BGM_TRACKS } from './bossBgmData.js';
import { PHASE1_BGM_SCORE } from './phase1BgmData.js';

const BOSS_KIND_BY_IDX = ['snare', 'snare_ghost', 'strings', 'strings', 'bass', 'lead_strings', 'lead_strings'];
const BOSS_PAN_BY_IDX = [0, 0, 0.58, -0.58, 0, 0.36, -0.36];
const BOSS_BGM_SCORE = {
  ppq: BOSS_BGM_PPQ,
  bpm: BOSS_BGM_BPM,
  totalTicks: BOSS_BGM_TOTAL_TICKS,
  totalNotes: BOSS_BGM_TRACKS.reduce((s, t) => s + t.events.length, 0),
  tracks: BOSS_BGM_TRACKS.map((t, i) => ({
    ...t,
    kind: BOSS_KIND_BY_IDX[i] || 'strings',
    pan: BOSS_PAN_BY_IDX[i] ?? 0,
  })),
};

function disconnectSafe(nodeA, nodeB = null) {
  try {
    if (nodeA) nodeA.disconnect();
    if (nodeB) nodeB.disconnect();
  } catch (_) {}
}

function bindEndedDisconnect(src, outNode, extraNode = null) {
  if (!src || !outNode) return;
  src.onended = () => disconnectSafe(outNode, extraNode);
}

function setParamTargetSafe(param, val, t, timeConstant) {
  if (!param) return;
  param.cancelScheduledValues?.(t);
  param.setTargetAtTime(val, t, timeConstant);
}

/**
 * Procedural Web Audio API synthesizer:
 * - Warm analog WaveShaper + DynamicsCompressor + stereo reverb + slapback space delay
 * - Multi-layered turbine + noise afterburner jet engine + Boost/Brake transients
 * - Crisp Star-Fox-inspired 3-tier plasma blasters, armor hits, enemy pews, 4-layer explosions, Nova Bomb
 * - Radio-filtered formant comms voices with squelch
 * - Multi-track Asteroids (Phase 1) & BossBGM01 (Phase 2) MIDI synthesizer with persistent track buses
 * - Automatic voice graph disconnection (onended) & AudioParam timeline hygiene to prevent graph/CPU leaks
 */
export class SoundEngine {
  constructor(settings) {
    this.settings = settings;
    this.ctx = null;
    this.comp = null;
    this.master = null;
    this.sfxGain = null;
    this.bgmGain = null;
    this.bgmDuckGain = null;
    this.bgmEqLow = null;
    this.bgmEqMid = null;
    this.bgmEqHigh = null;
    this.commsGain = null;
    this.commsFilter = null;
    this.shaper = null;
    this.subGain = null;
    this.reverbSend = null;
    this.delaySend = null;
    this.convolver = null;
    this.revLpf = null;
    this.convolverConnected = false;

    this.engineOsc = null;
    this.engineOsc2 = null;
    this.engineSub = null;
    this.engineLfo = null;
    this.engineFilter = null;
    this.engineGain = null;
    this.jetNoiseSrc = null;
    this.jetFilter = null;
    this.jetGain = null;
    this.duckUntil = 0;

    this._lastBoostAmt = null;
    this._lastPaused = null;
    this._lastDucked = null;
    this._lastThrustAt = -1;

    this.muted = false;
    this.bgmEnabled = true;
    this.noiseBuffer = null;
    this.laserRR = 0;
    this.burstHeat = 0;
    this.activeBgmBoss = null;
    this.phase1State = this._makeScoreState(PHASE1_BGM_SCORE);
    this.bossState = this._makeScoreState(BOSS_BGM_SCORE);
    this.bgmTracks = this.phase1State.trackMix;
    this.lastLowShieldAt = -10;
    this.lastEnemyShotAt = -10;
    this.lastHitAt = -10;
    this.voiceEndTimes = [];
    this.bgmVoiceEndTimes = [];
    this.peakVoices = 0;
    this.droppedVoices = 0;
    this._visBound = false;
  }

  _buildCoreBuses(ratio = 3.4, attack = 0.004, release = 0.16) {
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = ratio;
    comp.attack.value = attack;
    comp.release.value = release;
    this.comp = comp;

    this.master = this.ctx.createGain();
    this.sfxGain = this.ctx.createGain();
    this.bgmGain = this.ctx.createGain();
    this.bgmDuckGain = this.ctx.createGain();
    this.commsGain = this.ctx.createGain();
    this.subGain = this.ctx.createGain();

    this.commsFilter = this.ctx.createBiquadFilter();
    this.commsFilter.type = 'bandpass';
    this.commsFilter.frequency.value = 1280;
    this.commsFilter.Q.value = 0.95;

    this.bgmEqLow = this.ctx.createBiquadFilter();
    this.bgmEqLow.type = 'lowshelf';
    this.bgmEqLow.frequency.value = 120;
    this.bgmEqMid = this.ctx.createBiquadFilter();
    this.bgmEqMid.type = 'peaking';
    this.bgmEqMid.frequency.value = 1200;
    this.bgmEqMid.Q.value = 0.8;
    this.bgmEqHigh = this.ctx.createBiquadFilter();
    this.bgmEqHigh.type = 'highshelf';
    this.bgmEqHigh.frequency.value = 4800;

    this.bgmDuckGain.connect(this.bgmGain);
    this.bgmGain.connect(this.bgmEqLow);
    this.bgmEqLow.connect(this.bgmEqMid);
    this.bgmEqMid.connect(this.bgmEqHigh);
    this.bgmEqHigh.connect(comp);
    this.commsGain.connect(this.commsFilter);
    this.commsFilter.connect(comp);
    comp.connect(this.master);
    this.master.connect(this.ctx.destination);
  }

  _buildNoiseBuffer(durationSec) {
    const len = Math.floor(this.ctx.sampleRate * durationSec);
    this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = this.noiseBuffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + w * 0.029;
      b1 = 0.985 * b1 + w * 0.042;
      b2 = 0.95 * b2 + w * 0.06;
      ch[i] = clamp(w * 0.62 + (b0 + b1 + b2) * 0.38, -1, 1);
    }
  }

  _initTrackBusesForState(st) {
    for (let i = 0; i < st.trackMix.length; i++) {
      const tr = st.trackMix[i];
      const gainNode = this.ctx.createGain();
      const panNode = this.ctx.createStereoPanner();
      gainNode.gain.value = tr.mute ? 0 : tr.gain;
      panNode.pan.value = clamp(tr.pan, -0.95, 0.95);
      gainNode.connect(panNode);
      panNode.connect(this.bgmDuckGain);
      if (this.delaySend && (tr.kind === 'trumpet' || tr.kind === 'lead_strings')) {
        panNode.connect(this.delaySend);
      }
      tr.gainNode = gainNode;
      tr.panNode = panNode;
    }
  }

  _initMobileGraph() {
    this._buildCoreBuses(4.0, 0.003, 0.15);
    this.sfxGain.connect(this.comp);
    this.subGain.connect(this.comp);
    this._initTrackBusesForState(this.phase1State);
    this._initTrackBusesForState(this.bossState);
    this.applyVolumes();
    this._buildNoiseBuffer(1.0);

    this.engineOsc = this.ctx.createOscillator();
    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineGain = this.ctx.createGain();
    this.engineOsc.type = 'triangle';
    this.engineOsc.frequency.value = 82;
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 220;
    this.engineFilter.Q.value = 1.4;
    this.engineGain.gain.value = 0.0;
    this.engineOsc.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.sfxGain);
    this.engineOsc.start();
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  _initDesktopSubAndShaper() {
    this.shaper = this.ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) curve[i] = Math.tanh(((i * 2) / 1024 - 1) * 1.18);
    this.shaper.curve = curve;
    this.sfxGain.connect(this.shaper);
    this.shaper.connect(this.comp);

    const subHpf = this.ctx.createBiquadFilter();
    subHpf.type = 'highpass';
    subHpf.frequency.value = 34;
    const subSat = this.ctx.createWaveShaper();
    const subCurve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) subCurve[i] = Math.tanh(((i * 2) / 1024 - 1) * 1.65);
    subSat.curve = subCurve;
    const subLpf = this.ctx.createBiquadFilter();
    subLpf.type = 'lowpass';
    subLpf.frequency.value = 190;
    this.subGain.connect(subHpf);
    subHpf.connect(subSat);
    subSat.connect(subLpf);
    subLpf.connect(this.comp);
  }

  _initDesktopReverbAndDelay() {
    const irLen = Math.floor(this.ctx.sampleRate * 1.15);
    const irBuf = this.ctx.createBuffer(2, irLen, this.ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = irBuf.getChannelData(c);
      for (let i = 0; i < irLen; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / irLen, 3.0) * 0.34;
      }
    }
    const convolver = this.ctx.createConvolver();
    convolver.buffer = irBuf;
    const revPre = this.ctx.createDelay(0.05);
    revPre.delayTime.value = 0.018;
    const revHpf = this.ctx.createBiquadFilter();
    revHpf.type = 'highpass';
    revHpf.frequency.value = 260;
    const revLpf = this.ctx.createBiquadFilter();
    revLpf.type = 'lowpass';
    revLpf.frequency.value = 4200;
    this.reverbSend = this.ctx.createGain();
    this.reverbSend.gain.value = 0.22;

    const delayL = this.ctx.createDelay(0.5);
    const delayR = this.ctx.createDelay(0.5);
    delayL.delayTime.value = 0.115;
    delayR.delayTime.value = 0.175;
    const delayFilt = this.ctx.createBiquadFilter();
    delayFilt.type = 'lowpass';
    delayFilt.frequency.value = 2400;
    const delayFb = this.ctx.createGain();
    delayFb.gain.value = 0.2;
    const delayMerger = this.ctx.createChannelMerger(2);
    this.delaySend = this.ctx.createGain();
    this.delaySend.gain.value = 0.14;

    this.delaySend.connect(delayL);
    this.delaySend.connect(delayR);
    delayL.connect(delayMerger, 0, 0);
    delayR.connect(delayMerger, 0, 1);
    delayMerger.connect(delayFilt);
    delayFilt.connect(this.comp);
    delayFilt.connect(delayFb);
    delayFb.connect(delayL);

    this.sfxGain.connect(this.reverbSend);
    this.bgmGain.connect(this.reverbSend);
    this.sfxGain.connect(this.delaySend);
    this.reverbSend.connect(revPre);
    revPre.connect(revHpf);
    revHpf.connect(revLpf);
    this.convolver = convolver;
    this.revLpf = revLpf;
    this.convolverConnected = true;
    revLpf.connect(convolver);
    convolver.connect(this.comp);
  }

  _initDesktopEngine() {
    this.engineOsc = this.ctx.createOscillator();
    this.engineOsc2 = this.ctx.createOscillator();
    this.engineSub = this.ctx.createOscillator();
    this.engineLfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 34;
    this.engineLfo.type = 'sine';
    this.engineLfo.frequency.value = 5.4;
    this.engineLfo.connect(lfoGain);

    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineGain = this.ctx.createGain();
    this.engineOsc.type = 'sawtooth';
    this.engineOsc2.type = 'sawtooth';
    this.engineSub.type = 'triangle';
    this.engineOsc.frequency.value = 82;
    this.engineOsc2.frequency.value = 82.9;
    this.engineSub.frequency.value = 41;
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 220;
    this.engineFilter.Q.value = 2.2;
    lfoGain.connect(this.engineFilter.frequency);
    this.engineGain.gain.value = 0.0;
    this.engineOsc.connect(this.engineFilter);
    this.engineOsc2.connect(this.engineFilter);
    this.engineSub.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.sfxGain);
    this.engineOsc.start();
    this.engineOsc2.start();
    this.engineSub.start();
    this.engineLfo.start();

    this.jetNoiseSrc = this.ctx.createBufferSource();
    this.jetNoiseSrc.buffer = this.noiseBuffer;
    this.jetNoiseSrc.loop = true;
    this.jetFilter = this.ctx.createBiquadFilter();
    this.jetFilter.type = 'bandpass';
    this.jetFilter.frequency.value = 340;
    this.jetFilter.Q.value = 0.9;
    this.jetGain = this.ctx.createGain();
    this.jetGain.gain.value = 0.0;
    this.jetNoiseSrc.connect(this.jetFilter);
    this.jetFilter.connect(this.jetGain);
    this.jetGain.connect(this.sfxGain);
    this.jetNoiseSrc.start();
  }

  _bindVisibilityLifecycle() {
    if (this._visBound || typeof document === 'undefined' || !document.addEventListener) return;
    this._visBound = true;
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.visibilityState === 'hidden') {
        this.silenceEngine();
        this.ctx.suspend?.().catch(() => {});
      } else if (!this.muted && this.ctx.state === 'suspended') {
        this.ctx.resume?.().catch(() => {});
      }
    });
  }

  init() {
    if (this.ctx) {
      if (!this.muted && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      const latencyHint = this.settings.preset === 'MOBILE' ? 'playback' : 'interactive';
      this.ctx = new AC({ latencyHint });
      this._bindVisibilityLifecycle();
      if (this.settings.preset === 'MOBILE') {
        this._initMobileGraph();
        return;
      }
      this._buildCoreBuses(3.4, 0.004, 0.16);
      this._initDesktopSubAndShaper();
      this._buildNoiseBuffer(2.0);
      this._initDesktopReverbAndDelay();
      this._initTrackBusesForState(this.phase1State);
      this._initTrackBusesForState(this.bossState);
      this.applyVolumes();
      this._initDesktopEngine();
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    } catch (err) {
      console.warn('[SoundEngine] init failed:', err);
    }
  }

  _makeScoreState(score) {
    return {
      score,
      loopStart: 0,
      lastTickTime: 0,
      cursors: new Array(score.tracks.length).fill(0),
      trackMix: score.tracks.map((t) => ({
        name: t.name,
        kind: t.kind,
        mute: false,
        gain: 1.0,
        pan: t.pan,
        gainNode: null,
        panNode: null,
      })),
    };
  }

  getScoreState(isBoss) {
    return isBoss ? this.bossState : this.phase1State;
  }

  resetBgm() {
    this.activeBgmBoss = null;
    for (const st of [this.phase1State, this.bossState]) {
      st.loopStart = 0;
      st.lastTickTime = 0;
      st.cursors.fill(0);
    }
  }

  setBgmEq(lowDb, midDb, highDb) {
    if (this.bgmEqLow?.gain) this.bgmEqLow.gain.value = clamp(lowDb, -12, 12);
    if (this.bgmEqMid?.gain) this.bgmEqMid.gain.value = clamp(midDb, -12, 12);
    if (this.bgmEqHigh?.gain) this.bgmEqHigh.gain.value = clamp(highDb, -12, 12);
  }

  setTrackState(idx, patch, isBoss = false) {
    const tr = this.getScoreState(isBoss).trackMix[idx];
    if (!tr) return;
    if (patch.mute !== undefined) tr.mute = Boolean(patch.mute);
    if (patch.gain !== undefined) tr.gain = clamp(patch.gain, 0, 2);
    if (patch.pan !== undefined) tr.pan = clamp(patch.pan, -1, 1);
    if (tr.gainNode) tr.gainNode.gain.value = tr.mute ? 0 : tr.gain;
    if (tr.panNode) tr.panNode.pan.value = clamp(tr.pan, -0.95, 0.95);
  }

  _syncConvolver(revMix) {
    if (!this.convolver || !this.revLpf || !this.comp) return;
    const wantRev = revMix > 0.001;
    if (wantRev && !this.convolverConnected) {
      this.revLpf.connect(this.convolver);
      this.convolver.connect(this.comp);
      this.convolverConnected = true;
    } else if (!wantRev && this.convolverConnected) {
      this.revLpf.disconnect(this.convolver);
      this.convolver.disconnect(this.comp);
      this.convolverConnected = false;
    }
  }

  applyVolumes() {
    if (!this.ctx || !this.master) return;
    if (this.muted && this.ctx.state === 'running' && this.ctx.suspend) {
      this.ctx.suspend().catch(() => {});
    } else if (!this.muted && this.ctx.state === 'suspended' && this.ctx.resume) {
      this.ctx.resume().catch(() => {});
    }
    this.master.gain.value = this.muted ? 0.0 : this.settings.volMaster * 0.62;
    this.sfxGain.gain.value = this.settings.volSfx;
    const subScale = this.settings.sfxSubGain ?? 0.95;
    if (this.subGain) this.subGain.gain.value = this.settings.volSfx * subScale;
    const revMix = this.settings.sfxReverbMix ?? 0.22;
    if (this.reverbSend) this.reverbSend.gain.value = revMix;
    this._syncConvolver(revMix);
    if (this.delaySend) this.delaySend.gain.value = this.settings.sfxDelayMix ?? 0.14;
    this.bgmGain.gain.value = this.bgmEnabled ? this.settings.volBgm * 0.85 : 0.0;
    this.commsGain.gain.value = this.settings.volComms * 1.15;
  }

  _pruneList(list, now) {
    let write = 0;
    for (let i = 0; i < list.length; i++) {
      if (list[i] > now) list[write++] = list[i];
    }
    list.length = write;
  }

  _pruneVoices(now) {
    this._pruneList(this.voiceEndTimes, now);
    this._pruneList(this.bgmVoiceEndTimes, now);
  }

  _canSpawnVoice(critical = false) {
    if (!this.ctx) return false;
    if (this.ctx.state && this.ctx.state !== 'running') {
      if (!this.muted) this.ctx.resume?.().catch(() => {});
      return false;
    }
    const now = this.ctx.currentTime;
    this._pruneVoices(now);
    const cap = this.settings.audioMaxVoices ?? 32;
    if (!critical && this.voiceEndTimes.length >= cap) {
      this.droppedVoices++;
      return false;
    }
    return true;
  }

  _trackVoice(stopTime) {
    if (!this.ctx) return;
    this._pruneVoices(this.ctx.currentTime);
    this.voiceEndTimes.push(stopTime);
    if (this.voiceEndTimes.length > this.peakVoices) {
      this.peakVoices = this.voiceEndTimes.length;
    }
  }

  getStats() {
    if (!this.ctx) {
      return {
        state: 'uninit',
        sampleRate: 0,
        latencyMs: 0,
        activeVoices: 0,
        maxVoices: this.settings.audioMaxVoices ?? 32,
        peakVoices: this.peakVoices,
        droppedVoices: this.droppedVoices,
        duckActive: false,
      };
    }
    const now = this.ctx.currentTime;
    this._pruneVoices(now);
    const latSec = (this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0);
    return {
      state: this.ctx.state || 'running',
      sampleRate: this.ctx.sampleRate || 0,
      latencyMs: Math.round(latSec * 1000),
      activeVoices: this.voiceEndTimes.length,
      maxVoices: this.settings.audioMaxVoices ?? 32,
      peakVoices: this.peakVoices,
      droppedVoices: this.droppedVoices,
      duckActive: now < this.duckUntil,
    };
  }

  _duckMix(factor = 0.42, holdSec = 0.14, relSec = 0.35) {
    if (!this.ctx || !this.bgmDuckGain || this.settings.audioDucking === false) return;
    const t = this.ctx.currentTime;
    const endAt = t + holdSec + relSec;
    this.duckUntil = Math.max(this.duckUntil, endAt);
    const g = this.bgmDuckGain.gain;
    g.cancelScheduledValues?.(t);
    g.setValueAtTime(clamp(g.value, 0.12, 1.0), t);
    g.linearRampToValueAtTime(clamp(factor, 0.15, 1.0), t + 0.015);
    g.exponentialRampToValueAtTime(1.0, endAt);
    if (this.engineGain) {
      setParamTargetSafe(this.engineGain.gain, 0.008, t, 0.02);
      this._lastDucked = true;
    }
  }

  _createSpatialSink(panX = 0, dist = 0) {
    const spatialOn = this.settings.audioSpatial !== false && this.settings.preset !== 'MOBILE';
    const d = spatialOn ? Math.max(0, dist) : 0;
    const atten = d > 0 ? clamp(1 / (1 + d * 0.016), 0.14, 1.0) : 1.0;

    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clamp(panX, -0.88, 0.88);
    pan.connect(this.sfxGain);

    if (!spatialOn || d <= 0.5) {
      return { sink: pan, rootOut: pan, wetOut: null, atten };
    }

    const airFreq = clamp(16000 / (1 + d * 0.045), 1150, 16000);
    const airLpf = this.ctx.createBiquadFilter();
    airLpf.type = 'lowpass';
    airLpf.frequency.value = airFreq;
    airLpf.Q.value = 0.7;

    const distGain = this.ctx.createGain();
    distGain.gain.value = atten;

    airLpf.connect(distGain);
    distGain.connect(pan);

    let wet = null;
    if (this.reverbSend && d > 8) {
      wet = this.ctx.createGain();
      wet.gain.value = clamp((d - 8) * 0.006, 0, 0.55);
      distGain.connect(wet);
      wet.connect(this.reverbSend);
    }
    return { sink: airLpf, rootOut: pan, wetOut: wet, atten };
  }

  _playTransient(dest, t, freq, q, gainAmt, dur = 0.014, autoDiscNode = null, autoDiscExtra = null) {
    if (!this.noiseBuffer) return null;
    const ns = this.ctx.createBufferSource();
    ns.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = clamp(freq, 80, 16000);
    bp.Q.value = clamp(q, 0.4, 6.0);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gainAmt, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    ns.connect(bp);
    bp.connect(g);
    g.connect(dest);
    bindEndedDisconnect(ns, autoDiscNode || g, autoDiscExtra);
    ns.start(t);
    ns.stop(t + dur + 0.01);
    return ns;
  }

  _playSubPunch(t, startHz, endHz, gainAmt, dur) {
    if (!this.subGain) return;
    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(startHz, t);
    sub.frequency.exponentialRampToValueAtTime(Math.max(40, endHz), t + dur * 0.85);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(0.001, t);
    sg.gain.linearRampToValueAtTime(gainAmt, t + 0.008);
    sg.gain.exponentialRampToValueAtTime(0.001, t + dur);
    sub.connect(sg);
    sg.connect(this.subGain);
    bindEndedDisconnect(sub, sg);
    sub.start(t);
    sub.stop(t + dur + 0.02);
  }

  _playModalHit(dest, t, freqs, gainAmt, dur, rootOut = null, wetOut = null) {
    const jit = 0.94 + Math.random() * 0.12;
    freqs.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f * jit, t);
      osc.frequency.exponentialRampToValueAtTime(f * jit * 0.62, t + dur);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(gainAmt / (idx + 1), t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur / (1 + idx * 0.35));
      osc.connect(g);
      g.connect(dest);
      if (idx === 0 && rootOut) bindEndedDisconnect(osc, rootOut, wetOut);
      else bindEndedDisconnect(osc, g);
      osc.start(t);
      osc.stop(t + dur + 0.015);
    });
  }

  toggleMute() {
    this.muted = !this.muted;
    this.applyVolumes();
    return !this.muted;
  }

  toggleBgm() {
    this.bgmEnabled = !this.bgmEnabled;
    this.applyVolumes();
    return this.bgmEnabled;
  }

  silenceEngine() {
    if (!this.ctx || !this.engineGain) return;
    const t = this.ctx.currentTime;
    setParamTargetSafe(this.engineGain.gain, 0.0, t, 0.04);
    if (this.jetGain) setParamTargetSafe(this.jetGain.gain, 0.0, t, 0.04);
    this._lastBoostAmt = null;
    this._lastPaused = true;
  }

  _isThrustUnchanged(boostAmt, paused, ducked, t) {
    return (
      this._lastBoostAmt !== null &&
      Math.abs(boostAmt - this._lastBoostAmt) < 0.01 &&
      paused === this._lastPaused &&
      ducked === this._lastDucked &&
      t - this._lastThrustAt < 0.08
    );
  }

  _applyEngineVoiceParams(pitch, ratio, targetEng, paused, t) {
    setParamTargetSafe(this.engineOsc.frequency, pitch, t, 0.07);
    if (this.engineOsc2) setParamTargetSafe(this.engineOsc2.frequency, pitch * 1.011, t, 0.07);
    if (this.engineSub) setParamTargetSafe(this.engineSub.frequency, pitch * 0.5, t, 0.07);
    if (this.engineFilter) setParamTargetSafe(this.engineFilter.frequency, 190 + ratio * 460, t, 0.07);
    if (this.engineLfo) setParamTargetSafe(this.engineLfo.frequency, 4.8 + ratio * 4.5, t, 0.1);
    setParamTargetSafe(this.engineGain.gain, targetEng, t, 0.07);
    if (this.jetFilter && this.jetGain) {
      setParamTargetSafe(this.jetFilter.frequency, 280 + ratio * 1350, t, 0.08);
      setParamTargetSafe(this.jetGain.gain, paused ? 0.002 : 0.022 + ratio * 0.068, t, 0.08);
    }
  }

  setThrust(boostAmt, paused) {
    if (!this.ctx || !this.engineOsc || !this.engineGain) return;
    if (this.ctx.state && this.ctx.state !== 'running') return;
    this.burstHeat = Math.max(0, this.burstHeat - 0.015);
    const t = this.ctx.currentTime;
    const ducked = t < this.duckUntil;
    if (this._isThrustUnchanged(boostAmt, paused, ducked, t)) return;
    this._lastBoostAmt = boostAmt;
    this._lastPaused = paused;
    this._lastDucked = ducked;
    this._lastThrustAt = t;

    const ratio = clamp((boostAmt + 0.4) / 1.4, 0, 1.15);
    const pitch = 72 + ratio * 76;
    const targetEng = ducked ? 0.01 : paused ? 0.003 : 0.032 + ratio * 0.038;
    this._applyEngineVoiceParams(pitch, ratio, targetEng, paused, t);
  }

  playBoost() {
    if (!this.ctx || this.muted || !this.noiseBuffer || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.36);
    this._playSubPunch(t, 138, 48, 0.34, 0.26);
    this._playTransient(this.sfxGain, t, 1800, 1.5, 0.18, 0.018);

    const ns = this.ctx.createBufferSource();
    ns.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(240, t);
    bp.frequency.exponentialRampToValueAtTime(2400, t + 0.28);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.01, t);
    ng.gain.linearRampToValueAtTime(0.22, t + 0.05);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
    ns.connect(bp);
    bp.connect(ng);
    ng.connect(this.sfxGain);
    bindEndedDisconnect(ns, ng);
    ns.start(t);
    ns.stop(t + 0.36);
  }

  playBrake() {
    if (!this.ctx || this.muted || !this.noiseBuffer || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.25);
    const ns = this.ctx.createBufferSource();
    ns.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.Q.value = 2.0;
    hp.frequency.setValueAtTime(2200, t);
    hp.frequency.exponentialRampToValueAtTime(420, t + 0.22);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.18, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    ns.connect(hp);
    hp.connect(ng);
    ng.connect(this.sfxGain);
    bindEndedDisconnect(ns, ng);
    ns.start(t);
    ns.stop(t + 0.25);
  }

  playLaser(tier, panX = 0) {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.14);
    const vIdx = this.laserRR++ % 4;
    const pitchJit = [1.0, 1.038, 0.972, 1.018][vIdx];
    const heatShift = 1.0 + Math.min(0.22, this.burstHeat * 0.028);
    this.burstHeat = Math.min(8, this.burstHeat + 1.0);

    const fireBolt = (delay, panOffset, baseFreq, wave, gainScale = 1.0) => {
      const st = t + delay;
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = clamp(panX * 0.45 + panOffset, -0.88, 0.88);
      panner.connect(this.sfxGain);

      const osc = this.ctx.createOscillator();
      osc.type = wave;
      osc.frequency.setValueAtTime(baseFreq * 1.45 * pitchJit * heatShift, st);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.55 * pitchJit, st + 0.032);
      osc.frequency.exponentialRampToValueAtTime(165 * pitchJit, st + 0.115);

      const filtJit = 0.92 + Math.random() * 0.16;
      const filt = this.ctx.createBiquadFilter();
      filt.type = 'lowpass';
      filt.Q.value = Math.min(4.6, 3.2 + this.burstHeat * 0.16);
      filt.frequency.setValueAtTime(clamp(4400 * pitchJit * filtJit, 400, 14000), st);
      filt.frequency.exponentialRampToValueAtTime(520, st + 0.115);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.001, st);
      env.gain.linearRampToValueAtTime(0.22 * gainScale, st + 0.003);
      env.gain.exponentialRampToValueAtTime(0.001, st + 0.125);

      osc.connect(filt);
      filt.connect(env);
      env.connect(panner);
      bindEndedDisconnect(osc, panner);
      osc.start(st);
      osc.stop(st + 0.13);
    };

    this._playSubPunch(t, 195 * pitchJit, 52, 0.24, 0.075);
    this._playTransient(this.sfxGain, t, 3600 * pitchJit, 2.1, 0.14, 0.012);

    if (tier <= 1) {
      fireBolt(0, 0, 1280, 'sawtooth', 1.0);
    } else if (tier === 2) {
      fireBolt(0, -0.38, 1380, 'sawtooth', 0.85);
      fireBolt(0.012, 0.38, 1380 * 1.25, 'sawtooth', 0.85);
    } else {
      fireBolt(0, -0.42, 1620, 'sawtooth', 0.78);
      fireBolt(0.006, 0.0, 810, 'square', 0.72);
      fireBolt(0.012, 0.42, 1640, 'sawtooth', 0.78);
    }
  }

  playHit(armored = false, panX = 0, dist = 0) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    if (t - this.lastHitAt < 0.045 || !this._canSpawnVoice(false)) return;
    this.lastHitAt = t;
    this._trackVoice(t + (armored ? 0.095 : 0.075));

    const { sink, rootOut, wetOut } = this._createSpatialSink(panX, dist);
    this._playTransient(sink, t, armored ? 3200 : 1900, 1.8, armored ? 0.16 : 0.12, 0.014);
    if (armored) {
      this._playModalHit(sink, t, [960, 1480, 2310], 0.14, 0.085, rootOut, wetOut);
    } else {
      this._playModalHit(sink, t, [580, 890], 0.13, 0.065, rootOut, wetOut);
    }
  }

  playEnemyFire(panX = 0, dist = 0) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    if (t - this.lastEnemyShotAt < 0.09 || !this._canSpawnVoice(false)) return;
    this.lastEnemyShotAt = t;
    this._trackVoice(t + 0.1);

    const { sink, rootOut, wetOut } = this._createSpatialSink(panX, dist);
    const jit = 0.94 + Math.random() * 0.12;
    this._playTransient(sink, t, 2400 * jit, 2.2, 0.07, 0.01);

    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(640 * jit, t);
    osc.frequency.exponentialRampToValueAtTime(210 * jit, t + 0.09);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1400 * jit;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.075, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.095);
    osc.connect(lp);
    lp.connect(g);
    g.connect(sink);
    bindEndedDisconnect(osc, rootOut, wetOut);
    osc.start(t);
    osc.stop(t + 0.1);
  }

  playLockChirp() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.12);
    [0, 0.05].forEach((off, i) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(i === 0 ? 1240 : 1860, t + off);
      g.gain.setValueAtTime(0.18, t + off);
      g.gain.exponentialRampToValueAtTime(0.001, t + off + 0.065);
      osc.connect(g);
      g.connect(this.sfxGain);
      bindEndedDisconnect(osc, g);
      osc.start(t + off);
      osc.stop(t + off + 0.07);
    });
  }

  playBossBeamCharge() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 1.45);
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(920, t + 1.4);
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 3.2;
    bp.frequency.setValueAtTime(280, t);
    bp.frequency.exponentialRampToValueAtTime(2400, t + 1.4);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.01, t);
    g.gain.linearRampToValueAtTime(0.22, t + 1.25);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.42);
    osc.connect(bp);
    bp.connect(g);
    g.connect(this.sfxGain);
    bindEndedDisconnect(osc, g);
    osc.start(t);
    osc.stop(t + 1.44);
  }

  playBossBeamFire() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 1.1);
    this._duckMix(0.55, 0.15, 0.35);
    this._playTransient(this.sfxGain, t, 2800, 1.2, 0.36, 0.025);
    this._playSubPunch(t, 130, 44, 0.5, 1.05);

    if (this.noiseBuffer) {
      const ns = this.ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.4;
      bp.frequency.setValueAtTime(1850, t);
      bp.frequency.exponentialRampToValueAtTime(420, t + 1.05);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.32, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 1.08);
      ns.connect(bp);
      bp.connect(ng);
      ng.connect(this.sfxGain);
      bindEndedDisconnect(ns, ng);
      ns.start(t);
      ns.stop(t + 1.1);
    }
  }

  playHomingRelease() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.25);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(520, t);
    osc.frequency.exponentialRampToValueAtTime(1920, t + 0.17);
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1400;
    bp.Q.value = 2.0;
    g.gain.setValueAtTime(0.2, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    osc.connect(bp);
    bp.connect(g);
    g.connect(this.sfxGain);
    bindEndedDisconnect(osc, g);
    osc.start(t);
    osc.stop(t + 0.23);

    if (this.noiseBuffer) {
      const ns = this.ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.Q.value = 1.8;
      hp.frequency.setValueAtTime(900, t);
      hp.frequency.exponentialRampToValueAtTime(3200, t + 0.22);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.14, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      ns.connect(hp);
      hp.connect(ng);
      ng.connect(this.sfxGain);
      bindEndedDisconnect(ns, ng);
      ns.start(t);
      ns.stop(t + 0.25);
    }
  }

  playNovaBomb() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 1.4);
    this._duckMix(0.32, 0.22, 0.55);

    const charge = this.ctx.createOscillator();
    charge.type = 'sawtooth';
    charge.frequency.setValueAtTime(220, t);
    charge.frequency.exponentialRampToValueAtTime(1760, t + 0.16);
    const cg = this.ctx.createGain();
    cg.gain.setValueAtTime(0.18, t);
    cg.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    charge.connect(cg);
    cg.connect(this.sfxGain);
    bindEndedDisconnect(charge, cg);
    charge.start(t);
    charge.stop(t + 0.19);

    this._playTransient(this.sfxGain, t + 0.12, 2600, 1.1, 0.42, 0.024);
    this._playSubPunch(t + 0.12, 140, 42, 0.62, 1.25);

    if (this.noiseBuffer) {
      const ns = this.ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(3800, t + 0.12);
      lp.frequency.exponentialRampToValueAtTime(110, t + 1.35);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.42, t + 0.12);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 1.38);
      ns.connect(lp);
      lp.connect(ng);
      ng.connect(this.sfxGain);
      bindEndedDisconnect(ns, ng);
      ns.start(t + 0.12);
      ns.stop(t + 1.4);
    }
  }

  playBarrelRoll() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.42);
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(240, t);
    osc.frequency.exponentialRampToValueAtTime(720, t + 0.16);
    osc.frequency.exponentialRampToValueAtTime(195, t + 0.4);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 4.2;
    f.frequency.setValueAtTime(420, t);
    f.frequency.exponentialRampToValueAtTime(2100, t + 0.16);
    f.frequency.exponentialRampToValueAtTime(360, t + 0.4);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.01, t);
    g.gain.linearRampToValueAtTime(0.24, t + 0.05);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.41);
    osc.connect(f);
    f.connect(g);
    g.connect(this.sfxGain);
    bindEndedDisconnect(osc, g);
    osc.start(t);
    osc.stop(t + 0.42);

    if (this.noiseBuffer) {
      const ns = this.ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 2.6;
      bp.frequency.setValueAtTime(700, t);
      bp.frequency.exponentialRampToValueAtTime(2200, t + 0.18);
      bp.frequency.exponentialRampToValueAtTime(500, t + 0.4);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.11, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
      ns.connect(bp);
      bp.connect(ng);
      ng.connect(this.sfxGain);
      bindEndedDisconnect(ns, ng);
      ns.start(t);
      ns.stop(t + 0.41);
    }
  }

  playDeflect() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.15);
    this._playTransient(this.sfxGain, t, 3800, 2.6, 0.14, 0.014);
    this._playModalHit(this.sfxGain, t, [2150, 3240, 4680], 0.2, 0.14);
  }

  playDopplerFlyby(panX = 0, metallic = true) {
    if (!this.ctx || this.muted || !this.noiseBuffer || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.45);
    const startPan = clamp(panX, -0.9, 0.9);
    const endPan = clamp(-startPan * 0.85, -0.9, 0.9);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.Q.value = 2.6;
    filt.frequency.setValueAtTime(1750, t);
    filt.frequency.exponentialRampToValueAtTime(195, t + 0.42);
    const pan = this.ctx.createStereoPanner();
    pan.pan.setValueAtTime(startPan, t);
    pan.pan.linearRampToValueAtTime(endPan, t + 0.42);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.3, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.44);
    src.connect(filt);
    filt.connect(g);
    g.connect(pan);
    pan.connect(this.sfxGain);
    bindEndedDisconnect(src, pan);
    src.start(t);
    src.stop(t + 0.45);
    if (metallic) {
      const res = this.ctx.createOscillator();
      res.type = 'sawtooth';
      res.frequency.setValueAtTime(310, t);
      res.frequency.exponentialRampToValueAtTime(102, t + 0.28);
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 980;
      const rg = this.ctx.createGain();
      rg.gain.setValueAtTime(0.11, t);
      rg.gain.exponentialRampToValueAtTime(0.001, t + 0.29);
      res.connect(lp);
      lp.connect(rg);
      rg.connect(pan);
      bindEndedDisconnect(res, rg);
      res.start(t);
      res.stop(t + 0.3);
    }
  }

  _playExplosionBurst(sink, t, delay, freq, gainAmt, dSec, rootOut = null, wetOut = null) {
    const st = t + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(freq, st);
    lp.frequency.exponentialRampToValueAtTime(75, st + dSec);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gainAmt, st);
    g.gain.exponentialRampToValueAtTime(0.001, st + dSec);
    src.connect(lp);
    lp.connect(g);
    g.connect(sink);
    if (rootOut) bindEndedDisconnect(src, rootOut, wetOut);
    else bindEndedDisconnect(src, g);
    src.start(st);
    src.stop(st + dSec + 0.02);
  }

  _playExplosionCore(sink, t, tier, atten) {
    const isBoss = tier === 'boss';
    this._playTransient(sink, t, isBoss ? 2200 : 1950, 1.0, tier === 'small' ? 0.26 : 0.42, 0.022);
    const subGain = (isBoss ? 0.56 : tier === 'medium' ? 0.38 : 0.24) * Math.max(0.35, atten);
    this._playSubPunch(t, isBoss ? 125 : 138, 44, subGain, isBoss ? 1.15 : 0.34);
  }

  playExplosion(tierOrBig = 'small', panX = 0, dist = 0) {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const tier = tierOrBig === true ? 'boss' : tierOrBig === false ? 'small' : tierOrBig;
    if (!this._canSpawnVoice(tier !== 'small')) return;
    const t = this.ctx.currentTime;
    const dur = tier === 'boss' ? 1.55 : tier === 'medium' ? 0.78 : 0.38;
    this._trackVoice(t + dur);

    if (tier === 'boss') this._duckMix(0.38, 0.2, 0.48);
    else if (tier === 'medium') this._duckMix(0.68, 0.08, 0.22);

    const { sink, rootOut, wetOut, atten } = this._createSpatialSink(panX, dist);
    this._playExplosionCore(sink, t, tier, atten);
    this._playExplosionBurst(
      sink,
      t,
      0,
      tier === 'boss' ? 1350 : 1650,
      tier === 'boss' ? 0.48 : 0.3,
      dur,
      rootOut,
      wetOut
    );
    if (tier !== 'small') {
      this._playExplosionBurst(sink, t, 0.07, 2200, 0.24, 0.26);
      this._playExplosionBurst(sink, t, 0.17, 1700, 0.2, 0.32);
    }
    if (tier === 'boss') {
      this._playExplosionBurst(sink, t, 0.32, 1900, 0.24, 0.45);
      this._playExplosionBurst(sink, t, 0.55, 1400, 0.22, 0.55);
    }
  }

  playRingChime(isUpgrade = false) {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    const notes = isUpgrade ? [523.25, 659.25, 783.99, 1046.5, 1318.5] : [587.33, 880, 1174.66];
    this._trackVoice(t + notes.length * 0.048 + 0.24);
    notes.forEach((freq, i) => {
      const st = t + i * 0.048;
      const osc = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc2.type = 'sine';
      osc.frequency.setValueAtTime(freq, st);
      osc2.frequency.setValueAtTime(freq * 2, st);
      g.gain.setValueAtTime(0.16, st);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.22);
      osc.connect(g);
      osc2.connect(g);
      g.connect(this.sfxGain);
      bindEndedDisconnect(osc, g);
      osc.start(st);
      osc2.start(st);
      osc.stop(st + 0.23);
      osc2.stop(st + 0.23);
    });
  }

  playDamage() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.28);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(210, t);
    osc.frequency.linearRampToValueAtTime(78, t + 0.24);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 920;
    g.gain.setValueAtTime(0.28, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
    osc.connect(lp);
    lp.connect(g);
    g.connect(this.sfxGain);
    bindEndedDisconnect(osc, g);
    osc.start(t);
    osc.stop(t + 0.27);

    if (this.noiseBuffer) {
      const ns = this.ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1100;
      bp.Q.value = 1.4;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.22, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      ns.connect(bp);
      bp.connect(ng);
      ng.connect(this.sfxGain);
      bindEndedDisconnect(ns, ng);
      ns.start(t);
      ns.stop(t + 0.17);
    }
  }

  playLowShieldAlert() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    if (t - this.lastLowShieldAt < 1.8 || !this._canSpawnVoice(false)) return;
    this.lastLowShieldAt = t;
    this._trackVoice(t + 0.2);

    [0, 0.11].forEach((off) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(880, t + off);
      osc.frequency.setValueAtTime(660, t + off + 0.04);
      g.gain.setValueAtTime(0.075, t + off);
      g.gain.exponentialRampToValueAtTime(0.001, t + off + 0.08);
      osc.connect(g);
      g.connect(this.sfxGain);
      bindEndedDisconnect(osc, g);
      osc.start(t + off);
      osc.stop(t + off + 0.085);
    });
  }

  playUiClick(pitch = 940) {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.06);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pitch, t);
    osc.frequency.exponentialRampToValueAtTime(pitch * 1.4, t + 0.045);
    g.gain.setValueAtTime(0.11, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
    osc.connect(g);
    g.connect(this.sfxGain);
    bindEndedDisconnect(osc, g);
    osc.start(t);
    osc.stop(t + 0.06);
  }

  playFanfare(victory = true) {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 1.15);
    const notes = victory ? [523.25, 659.25, 783.99, 1046.5] : [392.0, 349.23, 311.13, 261.63];
    const times = victory ? [0, 0.11, 0.22, 0.34] : [0, 0.18, 0.36, 0.56];
    const durs = victory ? [0.14, 0.14, 0.14, 0.55] : [0.18, 0.18, 0.18, 0.58];

    notes.forEach((freq, i) => {
      const st = t + times[i];
      const d = durs[i];
      [1.0, 1.005].forEach((det) => {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq * det, st);
        const lp = this.ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(900, st);
        lp.frequency.linearRampToValueAtTime(2600, st + 0.04);
        lp.frequency.exponentialRampToValueAtTime(1200, st + d);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.001, st);
        g.gain.linearRampToValueAtTime(0.11, st + 0.025);
        g.gain.exponentialRampToValueAtTime(0.001, st + d);
        osc.connect(lp);
        lp.connect(g);
        g.connect(this.sfxGain);
        bindEndedDisconnect(osc, g);
        osc.start(st);
        osc.stop(st + d + 0.02);
      });
    });
  }

  playCommsChirp(speaker = 'FOX') {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.26);
    if (this.noiseBuffer) {
      const sq = this.ctx.createBufferSource();
      sq.buffer = this.noiseBuffer;
      const sg = this.ctx.createGain();
      sg.gain.setValueAtTime(0.16, t);
      sg.gain.exponentialRampToValueAtTime(0.001, t + 0.035);
      sq.connect(sg);
      sg.connect(this.commsGain);
      bindEndedDisconnect(sq, sg);
      sq.start(t);
      sq.stop(t + 0.04);
    }

    const key = speaker.includes('COMMANDER')
      ? 'BOSS'
      : speaker.includes('FALCO')
        ? 'FALCO'
        : speaker.includes('SLIPPY')
          ? 'SLIPPY'
          : speaker.includes('PEPPY')
            ? 'PEPPY'
            : 'FOX';
    const profiles = {
      FOX: { f0: 195, f1: 660, f2: 1620, notes: [1.0, 1.12, 0.96, 1.06] },
      PEPPY: { f0: 145, f1: 520, f2: 1220, notes: [1.0, 0.92, 1.06, 0.96] },
      FALCO: { f0: 235, f1: 790, f2: 2050, notes: [1.08, 1.22, 0.98, 1.14] },
      SLIPPY: { f0: 295, f1: 680, f2: 1750, notes: [1.15, 1.32, 1.2, 1.38] },
      BOSS: { f0: 98, f1: 420, f2: 960, notes: [0.85, 0.8, 0.9, 0.74] },
    };
    const p = profiles[key];
    p.notes.forEach((mul, i) => {
      const st = t + 0.02 + i * 0.056;
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(p.f0 * mul, st);
      const bp1 = this.ctx.createBiquadFilter();
      bp1.type = 'bandpass';
      bp1.frequency.value = p.f1;
      bp1.Q.value = 4.2;
      const bp2 = this.ctx.createBiquadFilter();
      bp2.type = 'bandpass';
      bp2.frequency.value = p.f2;
      bp2.Q.value = 5.0;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, st);
      g.gain.linearRampToValueAtTime(0.16, st + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.05);
      osc.connect(bp1);
      osc.connect(bp2);
      bp1.connect(g);
      bp2.connect(g);
      g.connect(this.commsGain);
      bindEndedDisconnect(osc, g);
      osc.start(st);
      osc.stop(st + 0.055);
    });
  }

  playVoiceBleep(pitchBase = 340) {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.055);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    const f = pitchBase * 0.62 + (Math.random() - 0.5) * 90;
    osc.frequency.setValueAtTime(f, t);
    osc.frequency.setValueAtTime(f * 1.16, t + 0.022);
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1100 + (Math.random() - 0.5) * 450;
    bp.Q.value = 2.8;
    g.gain.setValueAtTime(0.055, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.048);
    osc.connect(bp);
    bp.connect(g);
    g.connect(this.commsGain);
    bindEndedDisconnect(osc, g);
    osc.start(t);
    osc.stop(t + 0.052);
  }

  _midiToHz(m) {
    return 440 * Math.pow(2, (m - 69) / 12);
  }

  _resolveTrackDest(tr) {
    return tr?.gainNode || this.bgmDuckGain || this.bgmGain;
  }

  _scheduleBgmSnare(dest, t, vel, isFill, s16) {
    if (!this.noiseBuffer) return;
    const ns = this.ctx.createBufferSource();
    ns.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.value = isFill ? 1550 : 2150;
    hp.Q.value = 0.85;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime((isFill ? 0.085 : 0.125) * vel, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.095);
    ns.connect(hp);
    hp.connect(ng);
    ng.connect(dest);
    bindEndedDisconnect(ns, ng);
    ns.start(t);
    ns.stop(t + 0.1);

    const body = this.ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(isFill ? 245 - (s16 - 12) * 28 : 185, t);
    body.frequency.exponentialRampToValueAtTime(88, t + 0.06);
    const bg = this.ctx.createGain();
    bg.gain.setValueAtTime(0.1 * vel, t);
    bg.gain.exponentialRampToValueAtTime(0.001, t + 0.065);
    body.connect(bg);
    bg.connect(dest);
    bindEndedDisconnect(body, bg);
    body.start(t);
    body.stop(t + 0.07);
  }

  _scheduleBossStrings(dest, t, midi, durSec, vel, leadLayer) {
    const hz = this._midiToHz(midi);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = leadLayer ? 1.8 : 1.2;
    lp.frequency.setValueAtTime(leadLayer ? 5400 : 3200, t);
    lp.frequency.exponentialRampToValueAtTime(leadLayer ? 2200 : 1400, t + durSec);

    const g = this.ctx.createGain();
    const peak = Math.max(0.002, (leadLayer ? 0.14 : 0.095) * vel);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.008);
    g.gain.setValueAtTime(peak * 0.85, t + Math.max(0.01, durSec * 0.72));
    g.gain.exponentialRampToValueAtTime(0.001, t + durSec);

    lp.connect(g);
    g.connect(dest);

    if (this.settings.preset === 'MOBILE') {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(hz, t);
      osc.connect(lp);
      bindEndedDisconnect(osc, g);
      osc.start(t);
      osc.stop(t + durSec + 0.02);
      return;
    }
    [-0.011, 0, 0.011].forEach((det) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(hz * (1 + det), t);
      osc.connect(lp);
      osc.start(t);
      osc.stop(t + durSec + 0.02);
    });
    const body = this.ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(hz, t);
    body.connect(lp);
    bindEndedDisconnect(body, g);
    body.start(t);
    body.stop(t + durSec + 0.02);
  }

  _scheduleMidiTrumpet(dest, t, midi, durSec, vel) {
    const hz = this._midiToHz(midi);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 2.4;
    lp.frequency.setValueAtTime(650, t);
    lp.frequency.linearRampToValueAtTime(4200, t + Math.min(0.05, durSec * 0.3));
    lp.frequency.exponentialRampToValueAtTime(1750, t + durSec);

    const g = this.ctx.createGain();
    const peak = Math.max(0.002, 0.14 * vel);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.016);
    g.gain.setValueAtTime(peak * 0.85, t + Math.max(0.02, durSec * 0.8));
    g.gain.exponentialRampToValueAtTime(0.001, t + durSec);

    lp.connect(g);
    g.connect(dest);

    const vib = this.ctx.createOscillator();
    vib.type = 'sine';
    vib.frequency.value = 5.5;
    const vibG = this.ctx.createGain();
    vibG.gain.setValueAtTime(0, t);
    vibG.gain.linearRampToValueAtTime(hz * 0.008, t + 0.12);
    vib.connect(vibG);
    vib.start(t);
    vib.stop(t + durSec + 0.02);

    const detunes = this.settings.preset === 'MOBILE' ? [0] : [-0.004, 0.004];
    detunes.forEach((det, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(hz * (1 + det), t);
      vibG.connect(osc.frequency);
      osc.connect(lp);
      if (idx === detunes.length - 1) bindEndedDisconnect(osc, g, vibG);
      osc.start(t);
      osc.stop(t + durSec + 0.02);
    });
  }

  _scheduleMidiTimpani(dest, t, midi, durSec, vel) {
    const hz = this._midiToHz(midi);
    const d = Math.max(0.28, Math.min(0.85, durSec));
    this._playTransient(dest, t, 520, 1.2, 0.22 * vel, 0.022);

    const head = this.ctx.createOscillator();
    head.type = 'triangle';
    head.frequency.setValueAtTime(hz * 1.18, t);
    head.frequency.exponentialRampToValueAtTime(hz, t + 0.038);
    const hg = this.ctx.createGain();
    hg.gain.setValueAtTime(Math.max(0.002, 0.32 * vel), t);
    hg.gain.exponentialRampToValueAtTime(0.001, t + d);
    head.connect(hg);
    hg.connect(dest);
    bindEndedDisconnect(head, hg);
    head.start(t);
    head.stop(t + d + 0.02);

    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(hz, t);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(Math.max(0.002, 0.28 * vel * this.settings.volBgm * 0.85), t);
    sg.gain.exponentialRampToValueAtTime(0.001, t + d);
    sub.connect(sg);
    sg.connect(this.subGain || dest);
    bindEndedDisconnect(sub, sg);
    sub.start(t);
    sub.stop(t + d + 0.02);
  }

  _scheduleBossBass(dest, t, midi, durSec, vel) {
    const hz = this._midiToHz(midi);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 3.2;
    lp.frequency.setValueAtTime(1900, t);
    lp.frequency.exponentialRampToValueAtTime(340, t + durSec);
    const pg = this.ctx.createGain();
    pg.gain.setValueAtTime(Math.max(0.002, 0.24 * vel), t);
    pg.gain.exponentialRampToValueAtTime(0.001, t + durSec);
    lp.connect(pg);
    pg.connect(dest);

    const bassMuls = this.settings.preset === 'MOBILE' ? [1] : [1, 0.997, 2];
    bassMuls.forEach((mul, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = idx === 1 ? 'square' : 'sawtooth';
      osc.frequency.setValueAtTime(hz * mul, t);
      osc.connect(lp);
      if (idx === bassMuls.length - 1) bindEndedDisconnect(osc, pg);
      osc.start(t);
      osc.stop(t + durSec + 0.02);
    });

    const sub = this.ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(hz, t);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(Math.max(0.002, 0.32 * vel * this.settings.volBgm * 0.85), t);
    sg.gain.exponentialRampToValueAtTime(0.001, t + durSec);
    sub.connect(sg);
    sg.connect(this.subGain || dest);
    bindEndedDisconnect(sub, sg);
    sub.start(t);
    sub.stop(t + durSec + 0.02);
  }

  _scheduleMidiEvent(tr, t, midi, durSec, vel) {
    if (tr.mute || tr.gain <= 0 || vel <= 0.001) return;
    const now = this.ctx.currentTime;
    this._pruneList(this.bgmVoiceEndTimes, now);
    const bgmCap = this.settings.preset === 'MOBILE' ? 14 : 28;
    if (this.bgmVoiceEndTimes.length >= bgmCap) return;
    this.bgmVoiceEndTimes.push(t + Math.min(durSec, 0.6));

    const v = tr.gainNode ? vel : vel * tr.gain;
    const dest = this._resolveTrackDest(tr);
    if (tr.kind === 'snare') return this._scheduleBgmSnare(dest, t, v * 1.85, false, 0);
    if (tr.kind === 'snare_ghost') return this._scheduleBgmSnare(dest, t, v * 1.4, true, 12);
    if (tr.kind === 'timpani') return this._scheduleMidiTimpani(dest, t, midi, durSec, v);
    if (tr.kind === 'trumpet') return this._scheduleMidiTrumpet(dest, t, midi, durSec, v);
    if (tr.kind === 'bass') return this._scheduleBossBass(dest, t, midi, durSec, v);
    return this._scheduleBossStrings(dest, t, midi, durSec, v, tr.kind === 'lead_strings');
  }

  _scheduleScoreWindow(st, now, secPerTick, winEndTick) {
    const { score, cursors, trackMix } = st;
    for (let ti = 0; ti < score.tracks.length; ti++) {
      const evs = score.tracks[ti].events;
      let cur = cursors[ti];
      while (cur < evs.length && evs[cur][0] <= winEndTick) {
        const [tk, midi, durTk, velRaw] = evs[cur++];
        const noteTime = st.loopStart + tk * secPerTick;
        if (noteTime < now - 0.05) continue;
        this._scheduleMidiEvent(
          trackMix[ti],
          Math.max(now, noteTime),
          midi,
          Math.max(0.06, durTk * secPerTick),
          velRaw / 127
        );
      }
      cursors[ti] = cur;
    }
  }

  _updateMidiScore(st) {
    const now = this.ctx.currentTime;
    const { score, cursors } = st;
    const secPerTick = 60 / (score.bpm * score.ppq);
    const loopDur = score.totalTicks * secPerTick;
    if (st.loopStart === 0 || now - st.loopStart > loopDur + 0.5) {
      st.loopStart = now + 0.04;
      st.lastTickTime = now;
      cursors.fill(0);
    } else if (st.lastTickTime > 0 && now - st.lastTickTime > 0.25) {
      st.loopStart += now - st.lastTickTime;
    }
    st.lastTickTime = now;

    const lookAhead = now + 0.12;
    if (lookAhead >= st.loopStart + loopDur) {
      this._scheduleScoreWindow(st, now, secPerTick, score.totalTicks);
      st.loopStart += loopDur;
      cursors.fill(0);
    }
    const winEndTick = (lookAhead - st.loopStart) / secPerTick;
    this._scheduleScoreWindow(st, now, secPerTick, winEndTick);
  }

  updateBGM(isPlaying, isBoss) {
    if (!this.ctx || this.muted || !isPlaying || !this.bgmEnabled) return;
    if (this.ctx.state && this.ctx.state !== 'running') return;
    const wantBoss = Boolean(isBoss);
    if (this.activeBgmBoss !== wantBoss) {
      this.activeBgmBoss = wantBoss;
      const nextSt = wantBoss ? this.bossState : this.phase1State;
      nextSt.loopStart = 0;
      nextSt.lastTickTime = 0;
      nextSt.cursors.fill(0);
    }
    this._updateMidiScore(wantBoss ? this.bossState : this.phase1State);
  }
}
