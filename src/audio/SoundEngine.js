import { clamp } from '../core/math.js';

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
    this.commsGain = null;
    this.commsFilter = null;
    this.shaper = null;
    this.reverbSend = null;
    this.delaySend = null;

    this.engineOsc = null;
    this.engineOsc2 = null;
    this.engineSub = null;
    this.engineFilter = null;
    this.engineGain = null;
    this.jetNoiseSrc = null;
    this.jetFilter = null;
    this.jetGain = null;

    this.muted = false;
    this.bgmEnabled = true;
    this.noiseBuffer = null;
    this.laserRR = 0;
    this.burstHeat = 0;
    this.bgmStep = 0;
    this.nextNoteTime = 0;
    this.lastLowShieldAt = 0;
    this.lastEnemyShotAt = 0;
    this.lastHitAt = 0;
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
      comp.threshold.value = -12;
      comp.knee.value = 16;
      comp.ratio.value = 4.2;
      comp.attack.value = 0.003;
      comp.release.value = 0.14;

      this.shaper = this.ctx.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let i = 0; i < 1024; i++) curve[i] = Math.tanh(((i * 2) / 1024 - 1) * 1.35);
      this.shaper.curve = curve;

      this.master = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.bgmGain = this.ctx.createGain();
      this.commsGain = this.ctx.createGain();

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

      // Stereo convolution space reverb
      const irLen = Math.floor(this.ctx.sampleRate * 1.25);
      const irBuf = this.ctx.createBuffer(2, irLen, this.ctx.sampleRate);
      for (let c = 0; c < 2; c++) {
        const d = irBuf.getChannelData(c);
        for (let i = 0; i < irLen; i++) {
          d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / irLen, 2.7) * 0.36;
        }
      }
      const convolver = this.ctx.createConvolver();
      convolver.buffer = irBuf;
      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = 0.24;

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
      this.delaySend.gain.value = 0.16;

      this.delaySend.connect(delayL);
      this.delaySend.connect(delayR);
      delayL.connect(delayMerger, 0, 0);
      delayR.connect(delayMerger, 0, 1);
      delayMerger.connect(delayFilt);
      delayFilt.connect(this.shaper);
      delayFilt.connect(delayFb);
      delayFb.connect(delayL);

      this.sfxGain.connect(this.shaper);
      this.bgmGain.connect(this.shaper);
      this.commsGain.connect(this.commsFilter);
      this.commsFilter.connect(this.shaper);

      this.sfxGain.connect(this.reverbSend);
      this.bgmGain.connect(this.reverbSend);
      this.sfxGain.connect(this.delaySend);
      this.reverbSend.connect(convolver);
      convolver.connect(this.shaper);

      this.shaper.connect(comp);
      comp.connect(this.master);
      this.master.connect(this.ctx.destination);

      // Multi-layer Arwing G-Diffuser Turbine + Afterburner Jet Noise
      this.engineOsc = this.ctx.createOscillator();
      this.engineOsc2 = this.ctx.createOscillator();
      this.engineSub = this.ctx.createOscillator();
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
      this.engineFilter.Q.value = 2.4;
      this.engineGain.gain.value = 0.0;
      this.engineOsc.connect(this.engineFilter);
      this.engineOsc2.connect(this.engineFilter);
      this.engineSub.connect(this.engineFilter);
      this.engineFilter.connect(this.engineGain);
      this.engineGain.connect(this.sfxGain);
      this.engineOsc.start();
      this.engineOsc2.start();
      this.engineSub.start();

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
    } catch (_) {}
  }

  applyVolumes() {
    if (!this.ctx || !this.master) return;
    this.master.gain.value = this.muted ? 0.0 : this.settings.volMaster * 0.62;
    this.sfxGain.gain.value = this.settings.volSfx;
    this.bgmGain.gain.value = this.bgmEnabled ? this.settings.volBgm * 0.85 : 0.0;
    this.commsGain.gain.value = this.settings.volComms * 1.15;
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
    this.engineGain.gain.setTargetAtTime(paused ? 0.006 : 0.036 + ratio * 0.042, t, 0.07);

    if (this.jetFilter && this.jetGain) {
      this.jetFilter.frequency.setTargetAtTime(280 + ratio * 1350, t, 0.08);
      this.jetGain.gain.setTargetAtTime(paused ? 0.004 : 0.025 + ratio * 0.075, t, 0.08);
    }
    this.burstHeat = Math.max(0, this.burstHeat - 0.015);
  }

  playBoost() {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(135, t);
    sub.frequency.exponentialRampToValueAtTime(52, t + 0.22);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(0.28, t);
    sg.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    sub.connect(sg);
    sg.connect(this.sfxGain);
    sub.start(t);
    sub.stop(t + 0.25);

    const ns = this.ctx.createBufferSource();
    ns.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(240, t);
    bp.frequency.exponentialRampToValueAtTime(2400, t + 0.28);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.01, t);
    ng.gain.linearRampToValueAtTime(0.24, t + 0.05);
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
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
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

      const filt = this.ctx.createBiquadFilter();
      filt.type = 'lowpass';
      filt.Q.value = 3.6 + this.burstHeat * 0.22;
      filt.frequency.setValueAtTime(4200 * pitchJit, st);
      filt.frequency.exponentialRampToValueAtTime(520, st + 0.115);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.001, st);
      env.gain.linearRampToValueAtTime(0.24 * gainScale, st + 0.004);
      env.gain.exponentialRampToValueAtTime(0.001, st + 0.125);

      osc.connect(filt);
      filt.connect(env);
      env.connect(panner);
      osc.start(st);
      osc.stop(st + 0.13);

      const sub = this.ctx.createOscillator();
      sub.type = 'triangle';
      sub.frequency.setValueAtTime(210, st);
      sub.frequency.exponentialRampToValueAtTime(58, st + 0.055);
      const subEnv = this.ctx.createGain();
      subEnv.gain.setValueAtTime(0.16 * gainScale, st);
      subEnv.gain.exponentialRampToValueAtTime(0.001, st + 0.06);
      sub.connect(subEnv);
      subEnv.connect(panner);
      sub.start(st);
      sub.stop(st + 0.065);
    };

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

    if (this.noiseBuffer) {
      const click = this.ctx.createBufferSource();
      click.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 3400;
      bp.Q.value = 2.0;
      const cg = this.ctx.createGain();
      cg.gain.setValueAtTime(0.09, t);
      cg.gain.exponentialRampToValueAtTime(0.001, t + 0.022);
      click.connect(bp);
      bp.connect(cg);
      cg.connect(this.sfxGain);
      click.start(t);
      click.stop(t + 0.025);
    }
  }

  playHit(armored = false, panX = 0) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    if (t - this.lastHitAt < 0.045) return;
    this.lastHitAt = t;

    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clamp(panX, -0.85, 0.85);
    pan.connect(this.sfxGain);

    const osc = this.ctx.createOscillator();
    osc.type = armored ? 'square' : 'triangle';
    osc.frequency.setValueAtTime(armored ? 980 : 620, t);
    osc.frequency.exponentialRampToValueAtTime(armored ? 310 : 140, t + 0.065);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.13, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    osc.connect(g);
    g.connect(pan);
    osc.start(t);
    osc.stop(t + 0.075);
  }

  playEnemyFire(panX = 0) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    if (t - this.lastEnemyShotAt < 0.09) return;
    this.lastEnemyShotAt = t;

    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clamp(panX, -0.85, 0.85);
    pan.connect(this.sfxGain);

    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(640, t);
    osc.frequency.exponentialRampToValueAtTime(210, t + 0.09);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1400;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.075, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.095);
    osc.connect(lp);
    lp.connect(g);
    g.connect(pan);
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

    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(150, t + 0.12);
    sub.frequency.exponentialRampToValueAtTime(24, t + 1.25);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(0.55, t + 0.12);
    sg.gain.exponentialRampToValueAtTime(0.001, t + 1.3);
    sub.connect(sg);
    sg.connect(this.sfxGain);
    sub.start(t + 0.12);
    sub.stop(t + 1.32);

    if (this.noiseBuffer) {
      const ns = this.ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(3800, t + 0.12);
      lp.frequency.exponentialRampToValueAtTime(110, t + 1.35);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.45, t + 0.12);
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
    [2100, 3150].forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = i === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.46, t + 0.12);
      g.gain.setValueAtTime(i === 0 ? 0.22 : 0.11, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(t);
      osc.stop(t + 0.14);
    });
  }

  playDopplerFlyby(panX = 0, metallic = true) {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.Q.value = 2.6;
    filt.frequency.setValueAtTime(1650, t);
    filt.frequency.exponentialRampToValueAtTime(210, t + 0.42);
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clamp(panX, -0.9, 0.9);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.32, t + 0.08);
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
      res.frequency.setValueAtTime(290, t);
      res.frequency.exponentialRampToValueAtTime(108, t + 0.26);
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 950;
      const rg = this.ctx.createGain();
      rg.gain.setValueAtTime(0.11, t);
      rg.gain.exponentialRampToValueAtTime(0.001, t + 0.27);
      res.connect(lp);
      lp.connect(rg);
      rg.connect(pan);
      res.start(t);
      res.stop(t + 0.28);
    }
  }

  _playExplosionBurst(pan, t, delay, freq, gainAmt, dSec) {
    const st = t + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(freq, st);
    lp.frequency.exponentialRampToValueAtTime(70, st + dSec);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gainAmt, st);
    g.gain.exponentialRampToValueAtTime(0.001, st + dSec);
    src.connect(lp);
    lp.connect(g);
    g.connect(pan);
    src.start(st);
    src.stop(st + dSec + 0.02);
  }

  _playExplosionCore(pan, t, tier) {
    const crack = this.ctx.createBufferSource();
    crack.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1950;
    bp.Q.value = 0.9;
    const cg = this.ctx.createGain();
    cg.gain.setValueAtTime(tier === 'small' ? 0.24 : 0.38, t);
    cg.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    crack.connect(bp);
    bp.connect(cg);
    cg.connect(pan);
    crack.start(t);
    crack.stop(t + 0.09);

    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    const isBoss = tier === 'boss';
    sub.frequency.setValueAtTime(isBoss ? 115 : 135, t);
    sub.frequency.exponentialRampToValueAtTime(24, t + (isBoss ? 1.15 : 0.32));
    const sg = this.ctx.createGain();
    const subGain = isBoss ? 0.54 : tier === 'medium' ? 0.34 : 0.22;
    sg.gain.setValueAtTime(subGain, t);
    sg.gain.exponentialRampToValueAtTime(0.001, t + (isBoss ? 1.2 : 0.34));
    sub.connect(sg);
    sg.connect(pan);
    sub.start(t);
    sub.stop(t + (isBoss ? 1.25 : 0.36));
  }

  playExplosion(tierOrBig = 'small', panX = 0) {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const tier = tierOrBig === true ? 'boss' : tierOrBig === false ? 'small' : tierOrBig;
    const t = this.ctx.currentTime;
    const dur = tier === 'boss' ? 1.55 : tier === 'medium' ? 0.78 : 0.38;

    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clamp(panX, -0.85, 0.85);
    pan.connect(this.sfxGain);

    this._playExplosionCore(pan, t, tier);
    this._playExplosionBurst(pan, t, 0, tier === 'boss' ? 1350 : 1650, tier === 'boss' ? 0.5 : 0.32, dur);
    if (tier !== 'small') {
      this._playExplosionBurst(pan, t, 0.07, 2200, 0.24, 0.26);
      this._playExplosionBurst(pan, t, 0.17, 1700, 0.2, 0.32);
    }
    if (tier === 'boss') {
      this._playExplosionBurst(pan, t, 0.32, 1900, 0.24, 0.45);
      this._playExplosionBurst(pan, t, 0.55, 1400, 0.22, 0.55);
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

  _scheduleBgmBass(t, s16, bassMidi, stepDur) {
    const bassMask = [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 0];
    if (!bassMask[s16]) return;
    const oct = s16 === 6 || s16 === 14 ? 12 : 0;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(this._midiToHz(bassMidi + oct), t);
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = 2.2;
    f.frequency.setValueAtTime(980, t);
    f.frequency.exponentialRampToValueAtTime(260, t + stepDur * 0.9);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.15, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + stepDur * 0.95);
    osc.connect(f);
    f.connect(g);
    g.connect(this.bgmGain);
    osc.start(t);
    osc.stop(t + stepDur);
  }

  _scheduleBgmPad(t, s16, bassMidi, stepDur, isBoss) {
    if (s16 !== 0) return;
    const chordIntervals = isBoss ? [0, 3, 7] : [0, 7, 12];
    chordIntervals.forEach((iv, ci) => {
      const po = this.ctx.createOscillator();
      po.type = 'sawtooth';
      po.frequency.setValueAtTime(this._midiToHz(bassMidi + 12 + iv), t);
      const pf = this.ctx.createBiquadFilter();
      pf.type = 'lowpass';
      pf.frequency.value = 1100;
      const pan = this.ctx.createStereoPanner();
      pan.pan.value = (ci - 1) * 0.45;
      const pg = this.ctx.createGain();
      pg.gain.setValueAtTime(0.001, t);
      pg.gain.linearRampToValueAtTime(0.036, t + 0.06);
      pg.gain.exponentialRampToValueAtTime(0.001, t + stepDur * 14.5);
      po.connect(pf);
      pf.connect(pg);
      pg.connect(pan);
      pan.connect(this.bgmGain);
      po.start(t);
      po.stop(t + stepDur * 15);
    });
  }

  _scheduleBgmDrums(t, bar, s16, isBoss) {
    if (s16 === 0 || s16 === 8 || (isBoss && (s16 === 10 || s16 === 6))) {
      const k = this.ctx.createOscillator();
      k.type = 'sine';
      k.frequency.setValueAtTime(145, t);
      k.frequency.exponentialRampToValueAtTime(38, t + 0.095);
      const kg = this.ctx.createGain();
      kg.gain.setValueAtTime(0.26, t);
      kg.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
      k.connect(kg);
      kg.connect(this.bgmGain);
      k.start(t);
      k.stop(t + 0.12);
    }
    if (!this.noiseBuffer) return;
    const isFill = bar % 4 === 3 && s16 >= 12;
    if (s16 === 4 || s16 === 12 || isFill) {
      const ns = this.ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.value = isFill ? 1600 : 2100;
      hp.Q.value = 0.8;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(isFill ? 0.09 : 0.13, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
      ns.connect(hp);
      hp.connect(ng);
      ng.connect(this.bgmGain);
      ns.start(t);
      ns.stop(t + 0.1);

      const body = this.ctx.createOscillator();
      body.type = 'triangle';
      body.frequency.setValueAtTime(isFill ? 240 - (s16 - 12) * 28 : 185, t);
      body.frequency.exponentialRampToValueAtTime(85, t + 0.06);
      const bg = this.ctx.createGain();
      bg.gain.setValueAtTime(0.11, t);
      bg.gain.exponentialRampToValueAtTime(0.001, t + 0.065);
      body.connect(bg);
      bg.connect(this.bgmGain);
      body.start(t);
      body.stop(t + 0.07);
    }
    if (s16 % 2 === 1) {
      const hh = this.ctx.createBufferSource();
      hh.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 6500;
      const hg = this.ctx.createGain();
      hg.gain.setValueAtTime(0.032, t);
      hg.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
      hh.connect(hp);
      hp.connect(hg);
      hg.connect(this.bgmGain);
      hh.start(t);
      hh.stop(t + 0.035);
    }
  }

  _scheduleBgmLeadAndArp(t, stepIn16Bar, bar, s16, bassMidi, stepDur, isBoss) {
    const leadPhase1 = [
      65, 0, 0, 72, 0, 0, 70, 0, 68, 0, 67, 0, 68, 0, 70, 0, 72, 0, 0, 77, 0, 0, 75, 0, 73, 0, 72, 0, 70, 0, 67, 0,
    ];
    const leadBoss = [
      65, 0, 68, 0, 70, 0, 72, 0, 73, 0, 72, 0, 70, 0, 67, 0, 65, 0, 64, 0, 65, 0, 68, 0, 72, 0, 70, 0, 67, 0, 64,
      0,
    ];
    const pat = isBoss ? leadBoss : leadPhase1;
    const note = isBoss || bar >= 2 ? pat[stepIn16Bar % pat.length] : 0;
    if (note > 0) {
      const noteDur = stepDur * 2.8;
      const hz = this._midiToHz(note);
      const bf = this.ctx.createBiquadFilter();
      bf.type = 'lowpass';
      bf.Q.value = 1.8;
      bf.frequency.setValueAtTime(750, t);
      bf.frequency.linearRampToValueAtTime(3200, t + 0.05);
      bf.frequency.exponentialRampToValueAtTime(1100, t + noteDur);
      const bg = this.ctx.createGain();
      bg.gain.setValueAtTime(0.001, t);
      bg.gain.linearRampToValueAtTime(0.095, t + 0.025);
      bg.gain.exponentialRampToValueAtTime(0.001, t + noteDur);
      bf.connect(bg);
      bg.connect(this.bgmGain);
      [-0.006, 0, 0.006].forEach((det) => {
        const b = this.ctx.createOscillator();
        b.type = 'sawtooth';
        b.frequency.setValueAtTime(hz * (1 + det), t);
        b.connect(bf);
        b.start(t);
        b.stop(t + noteDur + 0.02);
      });
    }
    if (s16 % 2 === 0 && (isBoss || bar >= 1)) {
      const arpOffset = [0, 7, 12, 15, 12, 7, 10, 12][(s16 >> 1) % 8];
      const ao = this.ctx.createOscillator();
      ao.type = 'triangle';
      ao.frequency.setValueAtTime(this._midiToHz(bassMidi + 12 + arpOffset), t);
      const apan = this.ctx.createStereoPanner();
      apan.pan.value = s16 % 4 === 0 ? -0.45 : 0.45;
      const ag = this.ctx.createGain();
      ag.gain.setValueAtTime(0.048, t);
      ag.gain.exponentialRampToValueAtTime(0.001, t + stepDur * 1.4);
      ao.connect(ag);
      ag.connect(apan);
      apan.connect(this.bgmGain);
      ao.start(t);
      ao.stop(t + stepDur * 1.5);
    }
  }

  updateBGM(isPlaying, isBoss) {
    if (!this.ctx || this.muted || !isPlaying || !this.bgmEnabled) return;
    const stepDur = 60 / (isBoss ? 148 : 134) / 4;
    if (this.nextNoteTime < this.ctx.currentTime - 0.5) {
      this.nextNoteTime = this.ctx.currentTime + 0.05;
    }
    const progPhase1 = [41, 41, 39, 39, 37, 37, 36, 36, 41, 41, 44, 44, 43, 42, 43, 36];
    const progBoss = [41, 41, 42, 42, 39, 39, 36, 36, 41, 44, 42, 43, 39, 37, 36, 36];
    while (this.nextNoteTime < this.ctx.currentTime + 0.14) {
      const t = this.nextNoteTime;
      const stepIn16Bar = this.bgmStep % 256;
      const bar = Math.floor(stepIn16Bar / 16);
      const s16 = stepIn16Bar % 16;
      const bassMidi = isBoss ? progBoss[bar] : progPhase1[bar];

      this._scheduleBgmBass(t, s16, bassMidi, stepDur);
      this._scheduleBgmPad(t, s16, bassMidi, stepDur, isBoss);
      this._scheduleBgmDrums(t, bar, s16, isBoss);
      this._scheduleBgmLeadAndArp(t, stepIn16Bar, bar, s16, bassMidi, stepDur, isBoss);

      this.nextNoteTime += stepDur;
      this.bgmStep++;
    }
  }
}
