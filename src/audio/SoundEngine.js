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

/**
 * Procedural Web Audio API synthesizer:
 * - Warm analog WaveShaper + DynamicsCompressor + stereo reverb + slapback space delay
 * - Multi-layered turbine + noise afterburner jet engine + Boost/Brake transients
 * - Crisp Star-Fox-inspired 3-tier plasma blasters, armor hits, enemy pews, 4-layer explosions, Nova Bomb
 * - Radio-filtered formant comms voices with squelch
 * - 16-bar stereo synth-brass + gated-drum Corneria / Boss dynamic BGM
 */
export class SoundEngine {
  constructor(settings) {
    this.settings = settings;
    this.ctx = null;
    this.master = null;
    this.sfxGain = null;
    this.bgmGain = null;
    this.bgmEqLow = null;
    this.bgmEqMid = null;
    this.bgmEqHigh = null;
    this.commsGain = null;
    this.commsFilter = null;
    this.shaper = null;
    this.subGain = null;
    this.bgmAmp = null;
    this.reverbSend = null;
    this.delaySend = null;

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

    this.muted = false;
    this.bgmEnabled = true;
    this.noiseBuffer = null;
    this.laserRR = 0;
    this.burstHeat = 0;
    this.bgmStep = 0;
    this.nextNoteTime = 0;
    this.phase1State = this._makeScoreState(PHASE1_BGM_SCORE);
    this.bossState = this._makeScoreState(BOSS_BGM_SCORE);
    this.bgmTracks = this.phase1State.trackMix;
    this.lastLowShieldAt = 0;
    this.lastEnemyShotAt = 0;
    this.lastHitAt = 0;
    this.voiceEndTimes = [];
    this.peakVoices = 0;
    this.droppedVoices = 0;
    this.pluckCache = new Map();
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();

      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 18;
      comp.ratio.value = 3.4;
      comp.attack.value = 0.004;
      comp.release.value = 0.16;

      this.shaper = this.ctx.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let i = 0; i < 1024; i++) curve[i] = Math.tanh(((i * 2) / 1024 - 1) * 1.18);
      this.shaper.curve = curve;

      this.master = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.bgmGain = this.ctx.createGain();
      this.commsGain = this.ctx.createGain();
      this.subGain = this.ctx.createGain();

      // Dedicated sub-bass bus: cut <34Hz mud, add gentle 2nd/3rd harmonics for small speakers, bypass main shaper & reverb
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
      subLpf.connect(comp);

      // Radio bandpass filter for cockpit comms clarity & character
      this.commsFilter = this.ctx.createBiquadFilter();
      this.commsFilter.type = 'bandpass';
      this.commsFilter.frequency.value = 1280;
      this.commsFilter.Q.value = 0.95;

      this.applyVolumes();

      // 2.0s pink-ish/white noise buffer for jet, explosions, snare, hi-hats, radio squelch
      const len = Math.floor(this.ctx.sampleRate * 2.0);
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const ch = this.noiseBuffer.getChannelData(0);
      let b0 = 0,
        b1 = 0,
        b2 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + w * 0.029;
        b1 = 0.985 * b1 + w * 0.042;
        b2 = 0.95 * b2 + w * 0.06;
        ch[i] = clamp(w * 0.62 + (b0 + b1 + b2) * 0.38, -1, 1);
      }

      // Filtered stereo convolution space reverb (pre-delay + 260Hz HPF + 4.2kHz LPF)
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

      // Stereo slapback delay for synth-brass & plasma depth
      const delayL = this.ctx.createDelay(0.5);
      const delayR = this.ctx.createDelay(0.5);
      delayL.delayTime.value = 0.115;
      delayR.delayTime.value = 0.175;
      const delayFilt = this.ctx.createBiquadFilter();
      delayFilt.type = 'lowpass';
      delayFilt.frequency.value = 2400;
      const delayFb = this.ctx.createGain();
      delayFb.gain.value = 0.22;
      const delayMerger = this.ctx.createChannelMerger(2);
      this.delaySend = this.ctx.createGain();
      this.delaySend.gain.value = 0.14;

      this.delaySend.connect(delayL);
      this.delaySend.connect(delayR);
      delayL.connect(delayMerger, 0, 0);
      delayR.connect(delayMerger, 0, 1);
      delayMerger.connect(delayFilt);
      delayFilt.connect(comp);
      delayFilt.connect(delayFb);
      delayFb.connect(delayL);

      this.sfxGain.connect(this.shaper);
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
      this.bgmGain.connect(this.bgmEqLow);
      this.bgmEqLow.connect(this.bgmEqMid);
      this.bgmEqMid.connect(this.bgmEqHigh);
      this.bgmEqHigh.connect(comp);
      this.commsGain.connect(this.commsFilter);
      this.commsFilter.connect(comp);

      // Virtual guitar amp + cabinet filter for RSE-style BGM rhythm/lead
      this.bgmAmp = this.ctx.createGain();
      this.bgmAmp.gain.value = 0.55;
      const ampDrive = this.ctx.createWaveShaper();
      const ampCurve = new Float32Array(1024);
      for (let i = 0; i < 1024; i++) {
        const x = (i * 2) / 1024 - 1;
        ampCurve[i] = Math.tanh(x * 2.5 + x * x * 0.32);
      }
      ampDrive.curve = ampCurve;
      const cabHpf = this.ctx.createBiquadFilter();
      cabHpf.type = 'highpass';
      cabHpf.frequency.value = 140;
      const cabLpf = this.ctx.createBiquadFilter();
      cabLpf.type = 'lowpass';
      cabLpf.frequency.value = 3100;
      cabLpf.Q.value = 1.1;
      this.bgmAmp.connect(ampDrive);
      ampDrive.connect(cabHpf);
      cabHpf.connect(cabLpf);
      cabLpf.connect(this.bgmGain);

      this.sfxGain.connect(this.reverbSend);
      this.bgmGain.connect(this.reverbSend);
      this.sfxGain.connect(this.delaySend);
      this.reverbSend.connect(revPre);
      revPre.connect(revHpf);
      revHpf.connect(revLpf);
      revLpf.connect(convolver);
      convolver.connect(comp);

      this.shaper.connect(comp);
      comp.connect(this.master);
      this.master.connect(this.ctx.destination);

      // Multi-layer Arwing G-Diffuser Turbine + Afterburner Jet Noise + subtle LFO flutter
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

      this.nextNoteTime = this.ctx.currentTime + 0.06;
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    } catch (err) {
      console.warn('[SoundEngine] init failed:', err);
    }
  }

  _makeScoreState(score) {
    return {
      score,
      loopStart: 0,
      cursors: new Array(score.tracks.length).fill(0),
      trackMix: score.tracks.map((t) => ({ name: t.name, kind: t.kind, mute: false, gain: 1.0, pan: t.pan })),
    };
  }

  getScoreState(isBoss) {
    return isBoss ? this.bossState : this.phase1State;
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
  }

  applyVolumes() {
    if (!this.ctx || !this.master) return;
    this.master.gain.value = this.muted ? 0.0 : this.settings.volMaster * 0.62;
    this.sfxGain.gain.value = this.settings.volSfx;
    const subScale = this.settings.sfxSubGain ?? 0.95;
    if (this.subGain) this.subGain.gain.value = this.settings.volSfx * subScale;
    if (this.reverbSend) this.reverbSend.gain.value = this.settings.sfxReverbMix ?? 0.22;
    if (this.delaySend) this.delaySend.gain.value = this.settings.sfxDelayMix ?? 0.14;
    this.bgmGain.gain.value = this.bgmEnabled ? this.settings.volBgm * 0.85 : 0.0;
    this.commsGain.gain.value = this.settings.volComms * 1.15;
  }

  _pruneVoices(now) {
    let write = 0;
    for (let i = 0; i < this.voiceEndTimes.length; i++) {
      if (this.voiceEndTimes[i] > now) {
        this.voiceEndTimes[write++] = this.voiceEndTimes[i];
      }
    }
    this.voiceEndTimes.length = write;
  }

  _canSpawnVoice(critical = false) {
    if (!this.ctx) return false;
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
    if (!this.ctx || !this.bgmGain || this.settings.audioDucking === false) return;
    const t = this.ctx.currentTime;
    this.duckUntil = Math.max(this.duckUntil, t + holdSec + relSec);
    if (this.bgmEnabled) {
      const baseBgm = Math.max(0.001, this.settings.volBgm * 0.85);
      this.bgmGain.gain.setValueAtTime(baseBgm * factor, t + 0.015);
      this.bgmGain.gain.exponentialRampToValueAtTime(baseBgm, t + holdSec + relSec);
    }
    if (this.engineGain) {
      this.engineGain.gain.setTargetAtTime(0.008, t, 0.02);
    }
  }

  _createSpatialSink(panX = 0, dist = 0) {
    const spatialOn = this.settings.audioSpatial !== false;
    const d = spatialOn ? Math.max(0, dist) : 0;
    const atten = clamp(1 / (1 + d * 0.016), 0.14, 1.0);
    const airFreq = clamp(16000 / (1 + d * 0.045), 1150, 16000);

    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clamp(panX, -0.88, 0.88);

    const airLpf = this.ctx.createBiquadFilter();
    airLpf.type = 'lowpass';
    airLpf.frequency.value = airFreq;
    airLpf.Q.value = 0.7;

    const distGain = this.ctx.createGain();
    distGain.gain.value = atten;

    airLpf.connect(distGain);
    distGain.connect(pan);
    pan.connect(this.sfxGain);

    // Subtle distance-scaled wet reverb send for 3D depth
    if (this.reverbSend && d > 8) {
      const wet = this.ctx.createGain();
      wet.gain.value = clamp((d - 8) * 0.006, 0, 0.55);
      distGain.connect(wet);
      wet.connect(this.reverbSend);
    }
    return { sink: airLpf, atten };
  }

  _playTransient(dest, t, freq, q, gainAmt, dur = 0.014) {
    if (!this.noiseBuffer) return;
    const ns = this.ctx.createBufferSource();
    ns.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gainAmt, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    ns.connect(bp);
    bp.connect(g);
    g.connect(dest);
    ns.start(t);
    ns.stop(t + dur + 0.01);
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
    sub.start(t);
    sub.stop(t + dur + 0.02);
  }

  _playModalHit(dest, t, freqs, gainAmt, dur) {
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

  setThrust(boostAmt, paused) {
    if (!this.ctx || !this.engineOsc || !this.engineGain) return;
    const t = this.ctx.currentTime;
    const ratio = clamp((boostAmt + 0.4) / 1.4, 0, 1.15);
    const pitch = 72 + ratio * 76;
    this.engineOsc.frequency.setTargetAtTime(pitch, t, 0.07);
    this.engineOsc2.frequency.setTargetAtTime(pitch * 1.011, t, 0.07);
    this.engineSub.frequency.setTargetAtTime(pitch * 0.5, t, 0.07);
    this.engineFilter.frequency.setTargetAtTime(190 + ratio * 460, t, 0.07);
    if (this.engineLfo) this.engineLfo.frequency.setTargetAtTime(4.8 + ratio * 4.5, t, 0.1);
    const targetEng = t < this.duckUntil ? 0.01 : paused ? 0.006 : 0.032 + ratio * 0.038;
    this.engineGain.gain.setTargetAtTime(targetEng, t, 0.07);

    if (this.jetFilter && this.jetGain) {
      this.jetFilter.frequency.setTargetAtTime(280 + ratio * 1350, t, 0.08);
      this.jetGain.gain.setTargetAtTime(paused ? 0.004 : 0.022 + ratio * 0.068, t, 0.08);
    }
    this.burstHeat = Math.max(0, this.burstHeat - 0.015);
  }

  playBoost() {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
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
    ns.start(t);
    ns.stop(t + 0.36);
  }

  playBrake() {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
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
      filt.Q.value = 3.4 + this.burstHeat * 0.2;
      filt.frequency.setValueAtTime(4400 * pitchJit * filtJit, st);
      filt.frequency.exponentialRampToValueAtTime(520, st + 0.115);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.001, st);
      env.gain.linearRampToValueAtTime(0.22 * gainScale, st + 0.003);
      env.gain.exponentialRampToValueAtTime(0.001, st + 0.125);

      osc.connect(filt);
      filt.connect(env);
      env.connect(panner);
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

    const { sink } = this._createSpatialSink(panX, dist);
    this._playTransient(sink, t, armored ? 3200 : 1900, 1.8, armored ? 0.16 : 0.12, 0.014);
    if (armored) {
      this._playModalHit(sink, t, [960, 1480, 2310], 0.14, 0.085);
    } else {
      this._playModalHit(sink, t, [580, 890], 0.13, 0.065);
    }
  }

  playEnemyFire(panX = 0, dist = 0) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    if (t - this.lastEnemyShotAt < 0.09 || !this._canSpawnVoice(false)) return;
    this.lastEnemyShotAt = t;
    this._trackVoice(t + 0.1);

    const { sink } = this._createSpatialSink(panX, dist);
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
    osc.start(t);
    osc.stop(t + 0.1);
  }

  playLockChirp() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    [0, 0.05].forEach((off, i) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(i === 0 ? 1240 : 1860, t + off);
      g.gain.setValueAtTime(0.18, t + off);
      g.gain.exponentialRampToValueAtTime(0.001, t + off + 0.065);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(t + off);
      osc.stop(t + off + 0.07);
    });
  }

  playBossBeamCharge() {
    if (!this.ctx || this.muted) return;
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
    osc.start(t);
    osc.stop(t + 1.44);
  }

  playBossBeamFire() {
    if (!this.ctx || this.muted) return;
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
      ns.start(t);
      ns.stop(t + 1.1);
    }
  }

  playHomingRelease() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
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
      ns.start(t);
      ns.stop(t + 0.25);
    }
  }

  playNovaBomb() {
    if (!this.ctx || this.muted) return;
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
      ns.start(t + 0.12);
      ns.stop(t + 1.4);
    }
  }

  playBarrelRoll() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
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
      ns.start(t);
      ns.stop(t + 0.41);
    }
  }

  playDeflect() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    this._playTransient(this.sfxGain, t, 3800, 2.6, 0.14, 0.014);
    this._playModalHit(this.sfxGain, t, [2150, 3240, 4680], 0.2, 0.14);
  }

  playDopplerFlyby(panX = 0, metallic = true) {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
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
      res.start(t);
      res.stop(t + 0.3);
    }
  }

  _playExplosionBurst(pan, t, delay, freq, gainAmt, dSec) {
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
    g.connect(pan);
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

    const { sink, atten } = this._createSpatialSink(panX, dist);
    this._playExplosionCore(sink, t, tier, atten);
    this._playExplosionBurst(sink, t, 0, tier === 'boss' ? 1350 : 1650, tier === 'boss' ? 0.48 : 0.3, dur);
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
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const notes = isUpgrade ? [523.25, 659.25, 783.99, 1046.5, 1318.5] : [587.33, 880, 1174.66];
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
      osc.start(st);
      osc2.start(st);
      osc.stop(st + 0.23);
      osc2.stop(st + 0.23);
    });
  }

  playDamage() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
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
      ns.start(t);
      ns.stop(t + 0.17);
    }
  }

  playLowShieldAlert() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    if (t - this.lastLowShieldAt < 1.8) return;
    this.lastLowShieldAt = t;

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
      osc.start(t + off);
      osc.stop(t + off + 0.085);
    });
  }

  playUiClick(pitch = 940) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pitch, t);
    osc.frequency.exponentialRampToValueAtTime(pitch * 1.4, t + 0.045);
    g.gain.setValueAtTime(0.11, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + 0.06);
  }

  playFanfare(victory = true) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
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
        osc.start(st);
        osc.stop(st + d + 0.02);
      });
    });
  }

  playCommsChirp(speaker = 'FOX') {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    if (this.noiseBuffer) {
      const sq = this.ctx.createBufferSource();
      sq.buffer = this.noiseBuffer;
      const sg = this.ctx.createGain();
      sg.gain.setValueAtTime(0.16, t);
      sg.gain.exponentialRampToValueAtTime(0.001, t + 0.035);
      sq.connect(sg);
      sg.connect(this.commsGain);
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
      osc.start(st);
      osc.stop(st + 0.055);
    });
  }

  playVoiceBleep(pitchBase = 340) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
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
    osc.start(t);
    osc.stop(t + 0.052);
  }

  _midiToHz(m) {
    return 440 * Math.pow(2, (m - 69) / 12);
  }

  _getPluckBuffer(midi, palmMute = false) {
    const key = `${midi}:${palmMute ? 'm' : 'o'}`;
    const cached = this.pluckCache.get(key);
    if (cached) return cached;

    const sr = this.ctx.sampleRate || 48000;
    const dur = palmMute ? 0.18 : 0.65;
    const len = Math.floor(sr * dur);
    const buf = this.ctx.createBuffer(1, len, sr);
    const out = buf.getChannelData(0);
    const hz = this._midiToHz(midi);
    const period = Math.max(8, Math.round(sr / hz));
    const decay = palmMute ? 0.945 : 0.9935;
    const bright = palmMute ? 0.35 : 0.52;

    // Seed delay line with pick burst (filtered noise + slight sawtooth harmonic)
    for (let i = 0; i < period; i++) {
      const pick = (Math.random() * 2 - 1) * 0.72 + ((i / period) * 2 - 1) * 0.28;
      out[i] = pick;
    }
    let prev = out[period - 1];
    for (let i = period; i < len; i++) {
      const cur = out[i - period];
      const filtered = (cur * bright + prev * (1 - bright)) * decay;
      out[i] = filtered;
      prev = cur;
    }
    this.pluckCache.set(key, buf);
    return buf;
  }

  _scheduleBgmGuitar(t, midi, dur, palmMute, panX, vel, driven = false) {
    const src = this.ctx.createBufferSource();
    src.buffer = this._getPluckBuffer(midi, palmMute);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.14 * vel, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clamp(panX, -0.85, 0.85);
    src.connect(g);
    g.connect(pan);
    pan.connect(driven && this.bgmAmp ? this.bgmAmp : this.bgmGain);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  _scheduleBgmBass(t, s16, bassMidi, stepDur, section, isBoss) {
    const maskVerse = [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1, 1, 0, 1];
    const maskChorus = [1, 1, 0, 1, 1, 0, 1, 1, 1, 0, 1, 1, 0, 1, 1, 0];
    const maskBridge = [1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 0];
    const mask = section === 2 && !isBoss ? maskBridge : section === 1 || section === 3 ? maskChorus : maskVerse;
    if (!mask[s16]) return;

    const noteShift = s16 === 6 || s16 === 14 ? 12 : s16 === 11 ? 7 : s16 === 15 ? 3 : 0;
    const midi = bassMidi + noteShift;
    const vel = s16 % 4 === 0 ? 1.05 : 0.78 + Math.random() * 0.14;
    const dur = section === 2 && !isBoss ? stepDur * 3.6 : stepDur * 1.35;

    // Plucked string attack filtered through warm bass-amp lowpass
    const src = this.ctx.createBufferSource();
    src.buffer = this._getPluckBuffer(midi, false);
    const ampLp = this.ctx.createBiquadFilter();
    ampLp.type = 'lowpass';
    ampLp.Q.value = 1.6;
    ampLp.frequency.setValueAtTime(920, t);
    ampLp.frequency.exponentialRampToValueAtTime(260, t + dur);
    const pg = this.ctx.createGain();
    pg.gain.setValueAtTime(0.22 * vel, t);
    pg.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(ampLp);
    ampLp.connect(pg);
    pg.connect(this.bgmGain);
    src.start(t);
    src.stop(t + dur + 0.02);

    // Clean sub fundamental routed to subGain (34Hz HPF + harmonic warmth)
    const sub = this.ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(this._midiToHz(bassMidi), t);
    const sg = this.ctx.createGain();
    const bgmScale = this.settings.volBgm * 0.85;
    sg.gain.setValueAtTime(0.18 * vel * bgmScale, t);
    sg.gain.exponentialRampToValueAtTime(0.001, t + dur * 1.1);
    sub.connect(sg);
    sg.connect(this.subGain || this.bgmGain);
    sub.start(t);
    sub.stop(t + dur * 1.15);
  }

  _scheduleBgmPad(t, s16, bassMidi, stepDur, isBoss, section) {
    if (s16 !== 0) return;
    const chord = isBoss ? [0, 3, 7] : section === 2 ? [0, 7, 10, 15] : [0, 7, 12];
    chord.forEach((iv, ci) => {
      const po = this.ctx.createOscillator();
      po.type = 'sawtooth';
      po.frequency.setValueAtTime(this._midiToHz(bassMidi + 12 + iv), t);
      const pf = this.ctx.createBiquadFilter();
      pf.type = 'lowpass';
      pf.frequency.setValueAtTime(section === 2 ? 1500 : 950, t);
      pf.frequency.exponentialRampToValueAtTime(520, t + stepDur * 14);
      const pan = this.ctx.createStereoPanner();
      pan.pan.value = (ci - 1) * 0.42;
      const pg = this.ctx.createGain();
      pg.gain.setValueAtTime(0.001, t);
      pg.gain.linearRampToValueAtTime(section === 2 ? 0.036 : 0.024, t + 0.08);
      pg.gain.exponentialRampToValueAtTime(0.001, t + stepDur * 14.5);
      po.connect(pf);
      pf.connect(pg);
      pg.connect(pan);
      pan.connect(this.bgmGain);
      po.start(t);
      po.stop(t + stepDur * 15);
    });
  }

  _scheduleBgmKick(t, vel) {
    const k = this.ctx.createOscillator();
    k.type = 'sine';
    k.frequency.setValueAtTime(140, t);
    k.frequency.exponentialRampToValueAtTime(44, t + 0.095);
    const kg = this.ctx.createGain();
    kg.gain.setValueAtTime(0.24 * vel, t);
    kg.gain.exponentialRampToValueAtTime(0.001, t + 0.115);
    k.connect(kg);
    kg.connect(this.bgmGain);
    k.start(t);
    k.stop(t + 0.12);
    this._playTransient(this.bgmGain, t, 2200, 1.4, 0.07 * vel, 0.01);
  }

  _scheduleBgmSnare(t, vel, isFill, s16, panX = 0) {
    if (!this.noiseBuffer) return;
    const sink = this.ctx.createStereoPanner();
    sink.pan.value = clamp(panX, -0.95, 0.95);
    sink.connect(this.bgmGain);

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
    ng.connect(sink);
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
    bg.connect(sink);
    body.start(t);
    body.stop(t + 0.07);
  }

  _scheduleBgmHat(t, isOpen, isCrash, vel) {
    if (!this.noiseBuffer) return;
    const hh = this.ctx.createBufferSource();
    hh.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = isCrash ? 4200 : isOpen ? 5600 : 7200;
    const dur = isCrash ? 0.55 : isOpen ? 0.13 : 0.032;
    const hg = this.ctx.createGain();
    hg.gain.setValueAtTime((isCrash ? 0.09 : isOpen ? 0.048 : 0.03) * vel, t);
    hg.gain.exponentialRampToValueAtTime(0.001, t + dur);
    hh.connect(hp);
    hp.connect(hg);
    hg.connect(this.bgmGain);
    hh.start(t);
    hh.stop(t + dur + 0.015);
  }

  _scheduleBgmDrums(t, bar, s16, isBoss, section) {
    const tj = t + (Math.random() - 0.5) * 0.006;
    const halfTime = section === 2 && !isBoss;
    const kickHit = s16 === 0 || (!halfTime && s16 === 8) || (isBoss && (s16 === 6 || s16 === 10));
    if (kickHit) this._scheduleBgmKick(t, s16 === 0 ? 1.05 : 0.88);

    const isFill = bar % 4 === 3 && s16 >= 12;
    const isSnare = halfTime ? s16 === 8 : s16 === 4 || s16 === 12;
    if (isSnare || isFill) {
      this._scheduleBgmSnare(tj, 0.92 + Math.random() * 0.16, isFill, s16);
    } else if (!halfTime && (s16 === 7 || s16 === 15) && Math.random() < 0.65) {
      this._scheduleBgmSnare(tj, 0.28, false, s16);
    }

    this._scheduleBgmCymbals(t, tj, bar, s16);
  }

  _scheduleBgmCymbals(t, tj, bar, s16) {
    if (s16 === 0 && bar % 8 === 0) {
      this._scheduleBgmHat(t, false, true, 1.0);
      return;
    }
    if (s16 % 2 === 1) {
      this._scheduleBgmHat(tj, s16 === 15 && bar % 2 === 1, false, 0.8 + Math.random() * 0.35);
    }
  }

  _scheduleBgmLead(t, note, stepDur, vel, isBoss, harmony) {
    const noteDur = stepDur * 2.9;
    const hz = this._midiToHz(note);
    const bf = this.ctx.createBiquadFilter();
    bf.type = 'lowpass';
    bf.Q.value = 1.9;
    bf.frequency.setValueAtTime(820, t);
    bf.frequency.linearRampToValueAtTime(3400, t + 0.045);
    bf.frequency.exponentialRampToValueAtTime(1150, t + noteDur);

    const bg = this.ctx.createGain();
    bg.gain.setValueAtTime(0.001, t);
    bg.gain.linearRampToValueAtTime(0.088 * vel, t + 0.022);
    bg.gain.exponentialRampToValueAtTime(0.001, t + noteDur);
    bf.connect(bg);
    bg.connect(isBoss && this.bgmAmp ? this.bgmAmp : this.bgmGain);

    // Delayed vibrato LFO for expressive guitar/brass sustain
    const vib = this.ctx.createOscillator();
    vib.type = 'sine';
    vib.frequency.value = 5.6;
    const vibDepth = this.ctx.createGain();
    vibDepth.gain.setValueAtTime(0.0, t);
    vibDepth.gain.linearRampToValueAtTime(hz * 0.011, t + 0.14);
    vib.connect(vibDepth);
    vib.start(t);
    vib.stop(t + noteDur + 0.02);

    const detunes = harmony ? [-0.005, 0.005, 0.498] : [-0.005, 0.005];
    detunes.forEach((det) => {
      const b = this.ctx.createOscillator();
      b.type = 'sawtooth';
      b.frequency.setValueAtTime(hz * (1 + det) * 0.96, t);
      b.frequency.exponentialRampToValueAtTime(hz * (1 + det), t + 0.024);
      vibDepth.connect(b.frequency);
      b.connect(bf);
      b.start(t);
      b.stop(t + noteDur + 0.02);
    });
  }

  _scheduleBgmRiff(t, bar, s16, bassMidi, stepDur, isBoss, section) {
    const riffMask = [1, 0, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1, 0];
    if (section !== 2 && riffMask[s16]) {
      const palm = s16 % 4 !== 0;
      const pan = s16 % 4 === 0 ? -0.35 : 0.35;
      this._scheduleBgmGuitar(t, bassMidi + 12, stepDur * (palm ? 1.1 : 2.1), palm, pan, 0.72, true);
      return;
    }
    if (s16 % 2 === 0 && (isBoss || section === 2 || bar >= 2)) {
      const arp = [0, 7, 12, 15, 12, 7, 10, 12][(s16 >> 1) % 8];
      const pan = s16 % 4 === 0 ? -0.48 : 0.48;
      this._scheduleBgmGuitar(t, bassMidi + 12 + arp, stepDur * 1.9, false, pan, 0.65, false);
    }
  }

  _scheduleBgmRiffAndLead(t, bar, s16, bassMidi, stepDur, isBoss, section) {
    this._scheduleBgmRiff(t, bar, s16, bassMidi, stepDur, isBoss, section);

    const leadA = [
      65, 0, 0, 72, 0, 0, 70, 0, 68, 0, 67, 0, 68, 0, 70, 0, 72, 0, 0, 77, 0, 0, 75, 0, 73, 0, 72, 0, 70, 0, 67, 0,
    ];
    const leadB = [
      77, 0, 75, 0, 72, 0, 70, 0, 73, 0, 72, 0, 68, 0, 67, 0, 65, 0, 68, 0, 72, 0, 75, 0, 77, 0, 0, 75, 72, 0, 70,
      0,
    ];
    const leadBoss = [
      65, 0, 68, 0, 70, 0, 72, 0, 73, 0, 72, 0, 70, 0, 67, 0, 65, 0, 64, 0, 65, 0, 68, 0, 72, 0, 70, 0, 67, 0, 64,
      0,
    ];
    const pat = isBoss ? leadBoss : section === 1 || section === 3 ? leadB : leadA;
    const note = isBoss || bar >= 2 ? pat[(bar % 2) * 16 + s16] : 0;
    if (note > 0) {
      this._scheduleBgmLead(t, note, stepDur, s16 % 4 === 0 ? 1.05 : 0.82, isBoss, section === 3);
    }
  }

  _scheduleBossStrings(t, midi, durSec, vel, panX, leadLayer) {
    const hz = this._midiToHz(midi);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = leadLayer ? 1.8 : 1.2;
    lp.frequency.setValueAtTime(leadLayer ? 5400 : 3200, t);
    lp.frequency.exponentialRampToValueAtTime(leadLayer ? 2200 : 1400, t + durSec);

    const g = this.ctx.createGain();
    const peak = (leadLayer ? 0.14 : 0.095) * vel;
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.008);
    g.gain.setValueAtTime(peak * 0.85, t + Math.max(0.01, durSec * 0.72));
    g.gain.exponentialRampToValueAtTime(0.001, t + durSec);

    const pan = this.ctx.createStereoPanner();
    pan.pan.value = panX;
    lp.connect(g);
    g.connect(pan);
    pan.connect(this.bgmGain);
    if (this.delaySend && leadLayer) pan.connect(this.delaySend);

    // Thick 3-detuned-saw + warm triangle ensemble for lush orchestral synth strings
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
    body.start(t);
    body.stop(t + durSec + 0.02);
  }

  _scheduleMidiTrumpet(t, midi, durSec, vel, panX) {
    const hz = this._midiToHz(midi);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 2.4;
    // Characteristic brass lip-buzz filter swell on attack
    lp.frequency.setValueAtTime(650, t);
    lp.frequency.linearRampToValueAtTime(4200, t + Math.min(0.05, durSec * 0.3));
    lp.frequency.exponentialRampToValueAtTime(1750, t + durSec);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.14 * vel, t + 0.016);
    g.gain.setValueAtTime(0.12 * vel, t + Math.max(0.02, durSec * 0.8));
    g.gain.exponentialRampToValueAtTime(0.001, t + durSec);

    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clamp(panX, -0.95, 0.95);
    lp.connect(g);
    g.connect(pan);
    pan.connect(this.bgmGain);
    if (this.delaySend) pan.connect(this.delaySend);

    const vib = this.ctx.createOscillator();
    vib.type = 'sine';
    vib.frequency.value = 5.5;
    const vibG = this.ctx.createGain();
    vibG.gain.setValueAtTime(0, t);
    vibG.gain.linearRampToValueAtTime(hz * 0.008, t + 0.12);
    vib.connect(vibG);
    vib.start(t);
    vib.stop(t + durSec + 0.02);

    [-0.004, 0.004].forEach((det) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(hz * (1 + det), t);
      vibG.connect(osc.frequency);
      osc.connect(lp);
      osc.start(t);
      osc.stop(t + durSec + 0.02);
    });
  }

  _scheduleMidiTimpani(t, midi, durSec, vel, panX) {
    const hz = this._midiToHz(midi);
    const d = Math.max(0.28, Math.min(0.85, durSec));
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clamp(panX, -0.95, 0.95);
    pan.connect(this.bgmGain);

    this._playTransient(pan, t, 520, 1.2, 0.22 * vel, 0.022);

    const head = this.ctx.createOscillator();
    head.type = 'triangle';
    head.frequency.setValueAtTime(hz * 1.18, t);
    head.frequency.exponentialRampToValueAtTime(hz, t + 0.038);
    const hg = this.ctx.createGain();
    hg.gain.setValueAtTime(0.32 * vel, t);
    hg.gain.exponentialRampToValueAtTime(0.001, t + d);
    head.connect(hg);
    hg.connect(pan);
    head.start(t);
    head.stop(t + d + 0.02);

    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(hz, t);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(0.28 * vel * this.settings.volBgm * 0.85, t);
    sg.gain.exponentialRampToValueAtTime(0.001, t + d);
    sub.connect(sg);
    sg.connect(this.subGain || pan);
    sub.start(t);
    sub.stop(t + d + 0.02);
  }

  _scheduleBossBass(t, midi, durSec, vel, panX = 0) {
    const hz = this._midiToHz(midi);
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clamp(panX, -0.95, 0.95);
    pan.connect(this.bgmGain);

    // Classic resonant GM "Rubber / Nostril Synth Bass" layer (+octave harmonic for low MIDI 26..38)
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 3.2;
    lp.frequency.setValueAtTime(1900, t);
    lp.frequency.exponentialRampToValueAtTime(340, t + durSec);
    const pg = this.ctx.createGain();
    pg.gain.setValueAtTime(0.24 * vel, t);
    pg.gain.exponentialRampToValueAtTime(0.001, t + durSec);
    lp.connect(pg);
    pg.connect(pan);

    [1, 0.997, 2].forEach((mul, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = idx === 1 ? 'square' : 'sawtooth';
      osc.frequency.setValueAtTime(hz * mul, t);
      osc.connect(lp);
      osc.start(t);
      osc.stop(t + durSec + 0.02);
    });

    // Clean sub fundamental routed to subGain
    const sub = this.ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(hz, t);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(0.32 * vel * this.settings.volBgm * 0.85, t);
    sg.gain.exponentialRampToValueAtTime(0.001, t + durSec);
    sub.connect(sg);
    sg.connect(this.subGain || this.bgmGain);
    sub.start(t);
    sub.stop(t + durSec + 0.02);
  }

  _scheduleMidiEvent(tr, t, midi, durSec, vel) {
    if (tr.mute || tr.gain <= 0) return;
    const v = vel * tr.gain;
    const p = tr.pan;
    if (tr.kind === 'snare') return this._scheduleBgmSnare(t, v * 1.85, false, 0, p);
    if (tr.kind === 'snare_ghost') return this._scheduleBgmSnare(t, v * 1.4, true, 12, p);
    if (tr.kind === 'timpani') return this._scheduleMidiTimpani(t, midi, durSec, v, p);
    if (tr.kind === 'trumpet') return this._scheduleMidiTrumpet(t, midi, durSec, v, p);
    if (tr.kind === 'bass') return this._scheduleBossBass(t, midi, durSec, v, p);
    return this._scheduleBossStrings(t, midi, durSec, v, p, tr.kind === 'lead_strings');
  }

  _updateMidiScore(st) {
    const now = this.ctx.currentTime;
    const { score, cursors, trackMix } = st;
    const secPerTick = 60 / (score.bpm * score.ppq);
    const loopDur = score.totalTicks * secPerTick;
    if (st.loopStart === 0 || now - st.loopStart > loopDur + 0.5) {
      st.loopStart = now + 0.04;
      cursors.fill(0);
    }
    const lookAhead = now + 0.14;
    if (lookAhead >= st.loopStart + loopDur) {
      st.loopStart += loopDur;
      cursors.fill(0);
    }
    const winEndTick = (lookAhead - st.loopStart) / secPerTick;
    for (let ti = 0; ti < score.tracks.length; ti++) {
      const evs = score.tracks[ti].events;
      let cur = cursors[ti];
      while (cur < evs.length && evs[cur][0] <= winEndTick) {
        const [tk, midi, durTk, velRaw] = evs[cur++];
        const t = Math.max(now, st.loopStart + tk * secPerTick);
        this._scheduleMidiEvent(trackMix[ti], t, midi, Math.max(0.06, durTk * secPerTick), velRaw / 127);
      }
      cursors[ti] = cur;
    }
  }

  updateBGM(isPlaying, isBoss) {
    if (!this.ctx || this.muted || !isPlaying || !this.bgmEnabled) return;
    this._updateMidiScore(isBoss ? this.bossState : this.phase1State);
  }
}
