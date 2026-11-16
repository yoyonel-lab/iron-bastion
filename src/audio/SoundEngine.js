import { clamp } from '../core/math.js';

/**
 * Procedural Web Audio API synthesizer with dynamics compressor, WaveShaper saturation,
 * stereo space reverb, 4-voice anti-fatigue lasers, Doppler flyby, 3-tier explosions,
 * formant pilot voice chirps, and 32-bar dynamic lookahead BGM.
 */
export class SoundEngine {
  constructor(settings) {
    this.settings = settings;
    this.ctx = null;
    this.master = null;
    this.sfxGain = null;
    this.bgmGain = null;
    this.commsGain = null;
    this.shaper = null;
    this.reverbSend = null;
    this.engineOsc = null;
    this.engineSub = null;
    this.engineFilter = null;
    this.engineGain = null;
    this.muted = false;
    this.bgmEnabled = true;
    this.noiseBuffer = null;
    this.laserRR = 0;
    this.burstHeat = 0;
    this.bgmStep = 0;
    this.nextNoteTime = 0;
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
      comp.ratio.value = 4.5;
      comp.attack.value = 0.004;
      comp.release.value = 0.16;

      this.shaper = this.ctx.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let i = 0; i < 1024; i++) curve[i] = Math.tanh(((i * 2) / 1024 - 1) * 1.45);
      this.shaper.curve = curve;

      this.master = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.bgmGain = this.ctx.createGain();
      this.commsGain = this.ctx.createGain();
      this.applyVolumes();

      const len = Math.floor(this.ctx.sampleRate * 1.5);
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const ch = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;

      const irLen = Math.floor(this.ctx.sampleRate * 1.15);
      const irBuf = this.ctx.createBuffer(2, irLen, this.ctx.sampleRate);
      for (let c = 0; c < 2; c++) {
        const d = irBuf.getChannelData(c);
        for (let i = 0; i < irLen; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / irLen, 2.8) * 0.42;
      }
      const convolver = this.ctx.createConvolver();
      convolver.buffer = irBuf;
      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = 0.24;

      this.sfxGain.connect(this.shaper);
      this.bgmGain.connect(this.shaper);
      this.commsGain.connect(this.shaper);
      this.sfxGain.connect(this.reverbSend);
      this.bgmGain.connect(this.reverbSend);
      this.reverbSend.connect(convolver);
      convolver.connect(this.shaper);

      this.shaper.connect(comp);
      comp.connect(this.master);
      this.master.connect(this.ctx.destination);

      this.engineOsc = this.ctx.createOscillator();
      this.engineSub = this.ctx.createOscillator();
      this.engineFilter = this.ctx.createBiquadFilter();
      this.engineGain = this.ctx.createGain();
      this.engineOsc.type = 'sawtooth';
      this.engineSub.type = 'triangle';
      this.engineOsc.frequency.value = 72;
      this.engineSub.frequency.value = 36;
      this.engineFilter.type = 'lowpass';
      this.engineFilter.frequency.value = 180;
      this.engineGain.gain.value = 0.0;
      this.engineOsc.connect(this.engineFilter);
      this.engineSub.connect(this.engineFilter);
      this.engineFilter.connect(this.engineGain);
      this.engineGain.connect(this.sfxGain);
      this.engineOsc.start();
      this.engineSub.start();

      this.nextNoteTime = this.ctx.currentTime + 0.06;
    } catch (_) {}
  }

  applyVolumes() {
    if (!this.ctx || !this.master) return;
    this.master.gain.value = this.muted ? 0.0 : this.settings.volMaster * 0.55;
    this.sfxGain.gain.value = this.settings.volSfx;
    this.bgmGain.gain.value = this.bgmEnabled ? this.settings.volBgm : 0.0;
    this.commsGain.gain.value = this.settings.volComms;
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
    const ratio = clamp((boostAmt + 0.4) / 1.4, 0, 1.2);
    const pitch = 64 + ratio * 62;
    this.engineOsc.frequency.setTargetAtTime(pitch, t, 0.08);
    this.engineSub.frequency.setTargetAtTime(pitch * 0.5, t, 0.08);
    this.engineFilter.frequency.setTargetAtTime(160 + ratio * 340, t, 0.08);
    this.engineGain.gain.setTargetAtTime(paused ? 0.008 : 0.042 + ratio * 0.048, t, 0.08);
    this.burstHeat = Math.max(0, this.burstHeat - 0.012);
  }

  playLaser(tier, panX = 0) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const vIdx = (this.laserRR++) % 4;
    const pitchJit = [1.0, 1.045, 0.965, 1.022][vIdx];
    const heatShift = 1.0 + Math.min(0.28, this.burstHeat * 0.035);
    this.burstHeat = Math.min(8, this.burstHeat + 1.0);

    const fireBolt = (delay, panOffset, baseFreq, wave) => {
      const st = t + delay;
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = clamp(panX * 0.45 + panOffset, -0.85, 0.85);
      panner.connect(this.sfxGain);

      const osc = this.ctx.createOscillator();
      osc.type = wave;
      osc.frequency.setValueAtTime(baseFreq * pitchJit * heatShift, st);
      osc.frequency.exponentialRampToValueAtTime(155 * pitchJit, st + 0.11);

      const filt = this.ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.setValueAtTime(2400 * pitchJit * heatShift, st);
      filt.frequency.exponentialRampToValueAtTime(480, st + 0.11);
      filt.Q.value = 1.8 + this.burstHeat * 0.25;

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.001, st);
      env.gain.linearRampToValueAtTime(0.22, st + 0.005);
      env.gain.exponentialRampToValueAtTime(0.001, st + 0.12);

      osc.connect(filt); filt.connect(env); env.connect(panner);
      osc.start(st); osc.stop(st + 0.13);

      const sub = this.ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(135, st);
      sub.frequency.exponentialRampToValueAtTime(46, st + 0.06);
      const subEnv = this.ctx.createGain();
      subEnv.gain.setValueAtTime(0.14, st);
      subEnv.gain.exponentialRampToValueAtTime(0.001, st + 0.065);
      sub.connect(subEnv); subEnv.connect(panner);
      sub.start(st); sub.stop(st + 0.07);
    };

    if (tier <= 1) {
      fireBolt(0, 0, 1220, 'sawtooth');
    } else if (tier === 2) {
      fireBolt(0, -0.35, 1340, 'sawtooth');
      fireBolt(0.014, 0.35, 1340 * 1.498, 'triangle');
    } else {
      fireBolt(0, -0.32, 1520, 'sawtooth');
      fireBolt(0.008, 0.0, 760, 'square');
      fireBolt(0.014, 0.32, 1532, 'sawtooth');
    }
  }

  playLockChirp() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    [0, 0.055].forEach((off, i) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(i === 0 ? 1180 : 1680, t + off);
      g.gain.setValueAtTime(0.16, t + off);
      g.gain.exponentialRampToValueAtTime(0.001, t + off + 0.07);
      osc.connect(g); g.connect(this.sfxGain);
      osc.start(t + off); osc.stop(t + off + 0.075);
    });
  }

  playHomingRelease() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(640, t);
    osc.frequency.exponentialRampToValueAtTime(1680, t + 0.16);
    g.gain.setValueAtTime(0.18, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    osc.connect(g); g.connect(this.sfxGain);
    osc.start(t); osc.stop(t + 0.21);
  }

  playBarrelRoll() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, t);
    osc.frequency.exponentialRampToValueAtTime(640, t + 0.18);
    osc.frequency.exponentialRampToValueAtTime(190, t + 0.40);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass'; f.Q.value = 4.6;
    f.frequency.setValueAtTime(400, t);
    f.frequency.exponentialRampToValueAtTime(1800, t + 0.18);
    f.frequency.exponentialRampToValueAtTime(380, t + 0.40);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.01, t);
    g.gain.linearRampToValueAtTime(0.22, t + 0.06);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.41);
    osc.connect(f); f.connect(g); g.connect(this.sfxGain);
    osc.start(t); osc.stop(t + 0.42);
  }

  playDeflect() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1950, t);
    osc.frequency.exponentialRampToValueAtTime(860, t + 0.11);
    g.gain.setValueAtTime(0.22, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    osc.connect(g); g.connect(this.sfxGain);
    osc.start(t); osc.stop(t + 0.13);
  }

  playDopplerFlyby(panX = 0, metallic = true) {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass'; filt.Q.value = 3.2;
    filt.frequency.setValueAtTime(1400, t);
    filt.frequency.exponentialRampToValueAtTime(240, t + 0.42);
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clamp(panX, -0.9, 0.9);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.28, t + 0.09);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.44);
    src.connect(filt); filt.connect(g); g.connect(pan); pan.connect(this.sfxGain);
    src.start(t); src.stop(t + 0.45);
    if (metallic) {
      const res = this.ctx.createOscillator();
      res.type = 'triangle';
      res.frequency.setValueAtTime(260, t);
      res.frequency.exponentialRampToValueAtTime(118, t + 0.25);
      const rg = this.ctx.createGain();
      rg.gain.setValueAtTime(0.10, t);
      rg.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
      res.connect(rg); rg.connect(pan);
      res.start(t); res.stop(t + 0.27);
    }
  }

  playExplosion(tierOrBig = 'small', panX = 0) {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const tier = tierOrBig === true ? 'boss' : tierOrBig === false ? 'small' : tierOrBig;
    const t = this.ctx.currentTime;
    const dur = tier === 'boss' ? 1.35 : tier === 'medium' ? 0.65 : 0.34;
    const burst = (delay, freq, gainAmt, dSec) => {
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
      const p = this.ctx.createStereoPanner();
      p.pan.value = clamp(panX, -0.85, 0.85);
      src.connect(lp); lp.connect(g); g.connect(p); p.connect(this.sfxGain);
      src.start(st); src.stop(st + dSec + 0.02);
    };
    burst(0, tier === 'boss' ? 950 : 1400, tier === 'boss' ? 0.52 : 0.30, dur);
    if (tier === 'medium' || tier === 'boss') {
      burst(0.06, 1800, 0.20, 0.22);
      burst(0.14, 1500, 0.18, 0.26);
    }
    if (tier === 'boss') {
      const sub = this.ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(98, t);
      sub.frequency.exponentialRampToValueAtTime(24, t + 1.1);
      const sg = this.ctx.createGain();
      sg.gain.setValueAtTime(0.50, t);
      sg.gain.exponentialRampToValueAtTime(0.001, t + 1.15);
      sub.connect(sg); sg.connect(this.sfxGain);
      sub.start(t); sub.stop(t + 1.2);
    }
  }

  playRingChime(isUpgrade = false) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const notes = isUpgrade ? [523, 659, 784, 1046] : [587, 880, 1174];
    notes.forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t + i * 0.055);
      g.gain.setValueAtTime(0.16, t + i * 0.055);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.055 + 0.16);
      osc.connect(g); g.connect(this.sfxGain);
      osc.start(t + i * 0.055); osc.stop(t + i * 0.055 + 0.17);
    });
  }

  playDamage() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(195, t);
    osc.frequency.linearRampToValueAtTime(92, t + 0.22);
    g.gain.setValueAtTime(0.24, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    osc.connect(g); g.connect(this.sfxGain);
    osc.start(t); osc.stop(t + 0.25);
  }

  playCommsChirp(speaker = 'FOX') {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const key = speaker.includes('COMMANDER') ? 'BOSS'
      : speaker.includes('FALCO') ? 'FALCO'
      : speaker.includes('SLIPPY') ? 'SLIPPY'
      : speaker.includes('PEPPY') ? 'PEPPY' : 'FOX';
    const profiles = {
      FOX:    { f0: 195, f1: 640, f2: 1580, notes: [1.0, 1.12, 0.96, 1.06] },
      PEPPY:  { f0: 145, f1: 520, f2: 1220, notes: [1.0, 0.92, 1.06, 0.96] },
      FALCO:  { f0: 235, f1: 780, f2: 2050, notes: [1.08, 1.22, 0.98, 1.14] },
      SLIPPY: { f0: 295, f1: 660, f2: 1750, notes: [1.15, 1.32, 1.20, 1.38] },
      BOSS:   { f0: 105, f1: 420, f2: 980,  notes: [0.85, 0.80, 0.90, 0.74] },
    };
    const p = profiles[key];
    p.notes.forEach((mul, i) => {
      const st = t + i * 0.058;
      const osc = this.ctx.createOscillator();
      osc.type = key === 'BOSS' ? 'square' : 'sawtooth';
      osc.frequency.setValueAtTime(p.f0 * mul, st);
      const bp1 = this.ctx.createBiquadFilter(); bp1.type = 'bandpass'; bp1.frequency.value = p.f1; bp1.Q.value = 4.5;
      const bp2 = this.ctx.createBiquadFilter(); bp2.type = 'bandpass'; bp2.frequency.value = p.f2; bp2.Q.value = 5.5;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, st);
      g.gain.linearRampToValueAtTime(0.14, st + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.05);
      osc.connect(bp1); osc.connect(bp2);
      bp1.connect(g); bp2.connect(g);
      g.connect(this.commsGain);
      osc.start(st); osc.stop(st + 0.055);
    });
  }

  playVoiceBleep(pitchBase = 340) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'square';
    const f = pitchBase + (Math.random() - 0.5) * 140;
    osc.frequency.setValueAtTime(f, t);
    osc.frequency.setValueAtTime(f * 1.12, t + 0.025);
    g.gain.setValueAtTime(0.042, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    osc.connect(g); g.connect(this.commsGain);
    osc.start(t); osc.stop(t + 0.055);
  }

  updateBGM(isPlaying, isBoss) {
    if (!this.ctx || this.muted || !isPlaying || !this.bgmEnabled) return;
    const bpm = isBoss ? 144 : 128;
    const stepDur = 60 / bpm / 4;
    const lookahead = 0.12;
    const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

    if (this.nextNoteTime < this.ctx.currentTime - 0.5) {
      this.nextNoteTime = this.ctx.currentTime + 0.05;
    }
    while (this.nextNoteTime < this.ctx.currentTime + lookahead) {
      const t = this.nextNoteTime;
      const stepIn32 = this.bgmStep % 512;
      const bar = Math.floor(stepIn32 / 16);
      const s16 = stepIn32 % 16;

      let bassMidi = 41;
      if (isBoss) {
        bassMidi = [41, 41, 42, 42, 39, 39, 36, 36][bar % 8];
      } else if (bar < 8) {
        bassMidi = (bar % 4 < 2) ? 41 : 42;
      } else if (bar < 16) {
        bassMidi = [41, 41, 37, 37, 42, 42, 36, 36][bar - 8];
      } else if (bar < 24) {
        bassMidi = [46, 46, 36, 36, 37, 37, 43, 36][bar - 16];
      } else {
        bassMidi = [41, 37, 39, 36, 41, 42, 39, 36][bar - 24];
      }

      const bassMask = [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1];
      if (bassMask[s16]) {
        const oct = (s16 === 6 || s16 === 14) ? 12 : 0;
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(midiToHz(bassMidi + oct), t);
        const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(520, t);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.13, t); g.gain.exponentialRampToValueAtTime(0.001, t + stepDur * 0.9);
        osc.connect(f); f.connect(g); g.connect(this.bgmGain);
        osc.start(t); osc.stop(t + stepDur);
      }

      if (s16 === 0 || s16 === 8 || (isBoss && s16 === 10)) {
        const k = this.ctx.createOscillator(); k.type = 'sine';
        k.frequency.setValueAtTime(125, t); k.frequency.exponentialRampToValueAtTime(42, t + 0.09);
        const kg = this.ctx.createGain(); kg.gain.setValueAtTime(0.22, t); kg.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
        k.connect(kg); kg.connect(this.bgmGain); k.start(t); k.stop(t + 0.11);
      }
      if ((s16 === 4 || s16 === 12 || (bar >= 16 && s16 === 14)) && this.noiseBuffer) {
        const ns = this.ctx.createBufferSource(); ns.buffer = this.noiseBuffer;
        const hp = this.ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1100;
        const ng = this.ctx.createGain(); ng.gain.setValueAtTime(0.09, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
        ns.connect(hp); hp.connect(ng); ng.connect(this.bgmGain); ns.start(t); ns.stop(t + 0.08);
      }

      const playLead = (bar >= 8 && bar < 16) || (bar >= 24) || isBoss;
      if (playLead && (s16 === 0 || s16 === 6 || s16 === 12)) {
        const mel = isBoss
          ? [65, 69, 70, 69, 65, 64, 60, 64]
          : [65, 72, 70, 68, 67, 68, 70, 72];
        const note = mel[(bar + (s16 >> 2)) % mel.length];
        const b1 = this.ctx.createOscillator(); b1.type = 'sawtooth'; b1.frequency.setValueAtTime(midiToHz(note), t);
        const b2 = this.ctx.createOscillator(); b2.type = 'sawtooth'; b2.frequency.setValueAtTime(midiToHz(note) * 1.005, t);
        const bf = this.ctx.createBiquadFilter(); bf.type = 'lowpass';
        bf.frequency.setValueAtTime(600, t);
        bf.frequency.linearRampToValueAtTime(2400, t + 0.07);
        bf.frequency.exponentialRampToValueAtTime(900, t + stepDur * 3.5);
        const bg = this.ctx.createGain();
        bg.gain.setValueAtTime(0.001, t);
        bg.gain.linearRampToValueAtTime(0.10, t + 0.04);
        bg.gain.exponentialRampToValueAtTime(0.001, t + stepDur * 3.6);
        b1.connect(bf); b2.connect(bf); bf.connect(bg); bg.connect(this.bgmGain);
        b1.start(t); b2.start(t); b1.stop(t + stepDur * 3.7); b2.stop(t + stepDur * 3.7);
      }

      if (s16 % 2 === 0 && bar >= 4) {
        const arpOffset = [0, 7, 12, 15, 12, 7, 10, 12][(s16 >> 1) % 8];
        const ao = this.ctx.createOscillator(); ao.type = 'triangle';
        ao.frequency.setValueAtTime(midiToHz(bassMidi + 12 + arpOffset), t);
        const ag = this.ctx.createGain();
        ag.gain.setValueAtTime(0.05, t); ag.gain.exponentialRampToValueAtTime(0.001, t + stepDur * 1.5);
        ao.connect(ag); ag.connect(this.bgmGain); ao.start(t); ao.stop(t + stepDur * 1.6);
      }

      this.nextNoteTime += stepDur;
      this.bgmStep++;
    }
  }
}
