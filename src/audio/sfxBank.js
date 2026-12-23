// @ts-check
/** Procedural SFX synthesizers, spatial panner, engine thrust modulation, and stingers. */
import { clamp } from '../core/math.js';
import {
  COMMS_PROFILES,
  EXPLOSION_TIERS,
  LASER_BOLT_PATTERNS,
  PART_SHEAR_CFGS,
  SFX_PATCHES,
  applyRamps,
  applyWave,
  atk,
  bindEndedDisconnect,
  chainNodes,
  exp,
  mkFilter,
  rampLinear,
  resolveCommsSpeakerKey,
  setParamTargetSafe,
} from './audioSynthPrimitives.js';

/** @typedef {import('./audioSynthPrimitives.js').SoundEngineContext} SoundEngineContext */
/** @typedef {import('./audioSynthPrimitives.js').FilterTuple} FilterTuple */

const SPATIAL_MAX_PAN = 0.92;
const SPATIAL_MAX_LPF_HZ = 18000;
const SPATIAL_MIN_LPF_HZ = 980;
const SPATIAL_MIN_ATTEN = 0.12;
const LASER_BASE_HZ = 1280;
const LASER_PREBAKED_DUR_SEC = 0.132;
const LASER_MAX_BURST_HEAT = 8;
const THRUST_DELTA_EPS = 0.01;
const THRUST_UPDATE_MIN_INTERVAL_SEC = 0.08;

/**
 * Mixin methods mounted on `SoundEngine.prototype` implementing procedural combat/UI/comms SFX,
 * distance-attenuated spatial sinks, pre-baked/fallback plasma lasers, and continuous engine thrust.
 * @type {Record<string, any> & ThisType<SoundEngineContext>}
 */
export const SFX_BANK_METHODS = {
  /**
   * Reserve a polyphonic SFX voice slot and return `ctx.currentTime` (or `-1` if skipped/muted).
   * @param {number} dur Expected voice lifetime in seconds.
   * @param {boolean} [critical=false] Whether this voice may steal non-critical voices when full.
   * @param {AudioNode | null} [dest=this.sfxGain] Destination bus.
   * @param {boolean} [needNoise=false] Require `noiseBuffer` to be initialized.
   * @returns {number} Start timestamp in seconds, or `-1` if skipped.
   */
  _beginSfx(dur, critical = false, dest = this.sfxGain, needNoise = false) {
    if (!this.ctx || this.muted || (needNoise && !this.noiseBuffer) || !this._canSpawnVoice(critical)) return -1;
    const t = this.ctx.currentTime;
    this._trackVoice(t + dur, dest);
    return t;
  },
  /**
   * Reserve a throttled SFX voice slot with minimum cooldown `cd` (seconds) stored on `this[prop]`.
   * @param {string} prop Timestamp property name on `SoundEngine`.
   * @param {number} cd Minimum cooldown between triggers in seconds.
   * @param {number} dur Expected voice lifetime in seconds.
   * @param {boolean} [needNoise=false] Require `noiseBuffer` to be initialized.
   * @returns {number} Start timestamp in seconds, or `-1` if throttled/muted.
   */
  _beginThrottledSfx(prop, cd, dur, needNoise = false) {
    if (!this.ctx || this.muted || (needNoise && !this.noiseBuffer)) return -1;
    const t = this.ctx.currentTime;
    if (t - (this[prop] ?? -10) < cd || !this._canSpawnVoice(false)) return -1;
    this[prop] = t;
    this._trackVoice(t + dur);
    return t;
  },
  /**
   * Execute a declarative SFX patch from {@link SFX_PATCHES}.
   * @param {string} key Patch method name.
   */
  _runPatch(key) {
    const [dur, flags, duck, layers] = SFX_PATCHES[key];
    const t = this._beginSfx(dur, (flags & 1) !== 0, this.sfxGain, (flags & 2) !== 0);
    if (t < 0) return;
    if (duck) this._duckMix(duck[0], duck[1], duck[2]);
    const out = this._sfxOut();
    for (const l of layers) {
      if (l[0] === 'sub') this._playSubPunch(t + l[1], l[2], l[3], l[4], l[5]);
      else if (l[0] === 'tr') this._playTransient(out, t + l[1], l[2], l[3], l[4], l[5]);
      else if (l[0] === 'cr') this._playCrackleLayer(out, t, l[1], l[2], l[3], l[4]);
      else if (l[0] === 'mod') this._playModalHit(out, t, l[1], l[2], l[3]);
      else if (l[0] === 'osc') this._osc(out, t + l[1], l[2], l[3], l[4], l[5], l[6]);
      else if (l[0] === 'nse') this._nse(out, t + l[1], l[2], l[3], l[4]);
    }
  },
  /**
   * Create a stereo-panned, distance-attenuated, air-absorption LPF sink (plus wet reverb/delay send on Desktop).
   * @param {number} [panX=0] Normalized stereo pan (`-1..+1`, clamped to `±0.92`).
   * @param {number} [dist=0] Distance from listener in world units.
   * @returns {{ sink: AudioNode, rootOut: StereoPannerNode, wetOut: GainNode | null, atten: number }} Spatial routing nodes.
   */
  _createSpatialSink(panX = 0, dist = 0) {
    const spOn = this.settings.audioSpatial !== false && this.settings.preset !== 'MOBILE';
    const d = spOn ? Math.max(0, dist) : 0,
      cPan = clamp(panX, -SPATIAL_MAX_PAN, SPATIAL_MAX_PAN);
    const atten = d > 0 ? clamp(1 / (1 + d * 0.014 + d * d * 0.0001), SPATIAL_MIN_ATTEN, 1) : 1;
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = cPan;
    pan.connect(this._sfxOut());
    if (!spOn || (d <= 0.5 && Math.abs(cPan) < 0.15)) return { sink: pan, rootOut: pan, wetOut: null, atten };
    const airLpf = mkFilter(
      this.ctx,
      'lowpass',
      clamp(
        (SPATIAL_MAX_LPF_HZ * (1 - Math.abs(cPan) * 0.22)) / (1 + d * 0.048),
        SPATIAL_MIN_LPF_HZ,
        SPATIAL_MAX_LPF_HZ
      ),
      0.75,
      1
    );
    const distGain = this.ctx.createGain();
    distGain.gain.value = atten;
    chainNodes(airLpf, distGain, pan);
    let wet = null;
    if (this.reverbSend && d > 5) {
      wet = this.ctx.createGain();
      wet.gain.value = clamp((d - 5) * 0.007, 0, 0.58);
      chainNodes(distGain, wet, this.reverbSend);
      if (this.delaySend && d > 18) wet.connect(this.delaySend);
    }
    return { sink: airLpf, rootOut: pan, wetOut: wet, atten };
  },
  /**
   * @param {AudioNode} dest
   * @param {number} t
   * @param {number} freq
   * @param {number} q
   * @param {number} gainAmt
   * @param {number} [dur=0.014]
   * @param {AudioNode | null} [autoDiscNode=null]
   * @param {AudioNode | null} [autoDiscExtra=null]
   * @returns {AudioBufferSourceNode | null}
   */
  _playTransient(dest, t, freq, q, gainAmt, dur = 0.014, autoDiscNode = null, autoDiscExtra = null) {
    return this._nse(
      dest,
      t,
      dur + 0.01,
      exp(gainAmt, dur),
      ['bandpass', clamp(freq, 80, 16000), clamp(q, 0.4, 6)],
      {
        bgm: this._inBgmSchedule,
        end: autoDiscNode ? [autoDiscNode, autoDiscExtra] : null,
      }
    );
  },
  /**
   * @param {AudioNode} dest
   * @param {number} t
   * @param {number} delay
   * @param {number} gainAmt
   * @param {number} dur
   * @param {number} [rate=1]
   */
  _playCrackleLayer(dest, t, delay, gainAmt, dur, rate = 1) {
    this._nse(dest, t + delay, dur + 0.015, atk(gainAmt, 0.01, dur), null, {
      buf: this.crackleBuffer || this.noiseBuffer,
      rate,
    });
  },
  /**
   * @param {number} t
   * @param {number} startHz
   * @param {number} endHz
   * @param {number} gainAmt
   * @param {number} dur
   */
  _playSubPunch(t, startHz, endHz, gainAmt, dur) {
    if (this.subGain)
      this._osc(
        this.subGain,
        t,
        dur + 0.02,
        'sine',
        exp(startHz, dur * 0.85, Math.max(38, endHz)),
        atk(gainAmt, 0.006, dur)
      );
  },
  /**
   * @param {AudioNode} dest
   * @param {number} t
   * @param {number[]} freqs
   * @param {number} gainAmt
   * @param {number} dur
   * @param {AudioNode | null} [rootOut=null]
   * @param {AudioNode | null} [wetOut=null]
   */
  _playModalHit(dest, t, freqs, gainAmt, dur, rootOut = null, wetOut = null) {
    const jit = 0.95 + Math.random() * 0.1;
    freqs.forEach((f, i) =>
      this._osc(
        dest,
        t,
        dur + 0.015,
        i ? 'sine' : 'triangle',
        exp(f * jit, dur, f * jit * (i ? 0.74 : 0.58)),
        exp(gainAmt / (1 + i * 0.75), dur / (1 + i * 0.32)),
        null,
        false,
        i === 0 && rootOut ? [rootOut, wetOut] : null
      )
    );
  },
  /**
   * @param {AudioParam} param
   * @param {number} target
   * @param {number} t
   * @param {number} tc
   * @param {boolean} resumed
   */
  _setGainRamp(param, target, t, tc, resumed) {
    if (resumed && param?.linearRampToValueAtTime && t > 0) rampLinear(param, t, target, 0.05, 0);
    else setParamTargetSafe(param, target, t, tc);
  },
  /**
   * @param {number} ratio
   * @param {boolean} ducked
   * @param {boolean} paused
   * @param {number} t
   * @param {boolean} resumed
   */
  _applyEngineParams(ratio, ducked, paused, t, resumed) {
    const pitch = 72 + ratio * 76;
    setParamTargetSafe(this.engineOsc.frequency, pitch, t, 0.07);
    if (this.engineOsc2) setParamTargetSafe(this.engineOsc2.frequency, pitch * 1.008, t, 0.07);
    if (this.engineSub) setParamTargetSafe(this.engineSub.frequency, pitch * 0.5, t, 0.07);
    if (this.engineFilter) setParamTargetSafe(this.engineFilter.frequency, 190 + ratio * 480, t, 0.07);
    if (this.engineLfo) setParamTargetSafe(this.engineLfo.frequency, 4.8 + ratio * 4.5, t, 0.1);
    this._setGainRamp(
      this.engineGain.gain,
      ducked ? 0.01 : paused ? 0.003 : 0.032 + ratio * 0.038,
      t,
      0.07,
      resumed
    );
    if (this.jetFilter && this.jetGain) {
      setParamTargetSafe(this.jetFilter.frequency, 280 + ratio * 1350, t, 0.08);
      this._setGainRamp(this.jetGain.gain, paused ? 0.002 : 0.022 + ratio * 0.068, t, 0.08, resumed);
    }
  },
  /**
   * Update continuous engine turbine pitch/filter/gain from normalized thrust `boostAmt` and pause state.
   * Wakes idle engine oscillators on resume and throttles redundant parameter automation writes.
   * @param {number} boostAmt Normalized thrust/boost value (`-0.4..1.2`).
   * @param {boolean} paused Whether simulation is currently paused.
   */
  setThrust(boostAmt, paused) {
    if (!this.ctx || !this.engineGain || (this.ctx.state && this.ctx.state !== 'running')) return;
    this.burstHeat = Math.max(0, this.burstHeat - 0.015);
    if (paused && !this._engineRunning) return;
    if (this._engineIdleTimer) (clearTimeout(this._engineIdleTimer), (this._engineIdleTimer = null));
    const resumed = !this._engineRunning;
    if (resumed) this._startEngineSources();
    if (!this.engineOsc) return;
    const t = this.ctx.currentTime,
      ducked = t < this.duckUntil;
    const same =
      !resumed && this._lastBoostAmt !== null && Math.abs(boostAmt - this._lastBoostAmt) < THRUST_DELTA_EPS;
    if (
      same &&
      paused === this._lastPaused &&
      ducked === this._lastDucked &&
      t - this._lastThrustAt < THRUST_UPDATE_MIN_INTERVAL_SEC
    )
      return;
    this._lastBoostAmt = boostAmt;
    this._lastPaused = paused;
    this._lastDucked = ducked;
    this._lastThrustAt = t;
    this._applyEngineParams(clamp((boostAmt + 0.4) / 1.4, 0, 1.15), ducked, paused, t, resumed);
  },
  /**
   * @param {number} t
   * @param {[number, number, number, boolean, number, number]} bolt
   * @param {number} panX
   * @param {number} vIdx
   * @param {number} pitchJit
   * @param {number} heatShift
   * @param {boolean} hasPre
   */
  _playLaserBolt(
    t,
    [delay, panOff, baseFreq, usePlasma, gainScale, vOff],
    panX,
    vIdx,
    pitchJit,
    heatShift,
    hasPre
  ) {
    const st = t + delay,
      panner = this.ctx.createStereoPanner();
    panner.pan.value = clamp(panX * 0.55 + panOff, -0.88, 0.88);
    if (hasPre) {
      const buf = usePlasma
        ? this.laserPlasmaBufs?.[(vIdx + vOff) % this.laserPlasmaBufs.length]
        : this.laserSquareBuf || this.laserPlasmaBufs?.[0];
      if (!buf) return;
      const src = this.ctx.createBufferSource(),
        rate = (baseFreq / LASER_BASE_HZ) * pitchJit * heatShift,
        gain = this.ctx.createGain();
      src.buffer = buf;
      if (src.playbackRate) src.playbackRate.value = clamp(rate, 0.45, 2.2);
      gain.gain.value = gainScale;
      chainNodes(src, gain, panner, this._sfxOut());
      bindEndedDisconnect(src, panner, gain);
      src.start(st);
      src.stop(st + LASER_PREBAKED_DUR_SEC / Math.max(0.5, rate) + 0.01);
      return;
    }
    panner.connect(this._sfxOut());
    const fCut = clamp(5200 * pitchJit * (0.93 + Math.random() * 0.14), 500, 15000);
    const freq = [
      baseFreq * 1.55 * pitchJit * heatShift,
      baseFreq * 0.52 * pitchJit,
      0.028,
      'e',
      155 * pitchJit,
      0.115,
      'e',
    ];
    /** @type {FilterTuple} */
    const filt = ['lowpass', exp(fCut, 0.115, 480), Math.min(4.4, 2.9 + this.burstHeat * 0.15)];
    this._osc(
      panner,
      st,
      0.13,
      usePlasma ? '@plasma' : 'square',
      freq,
      atk(0.21 * gainScale, 0.0025, 0.125),
      filt,
      false,
      [panner]
    );
  },
  /**
   * Play player laser burst for weapon tier `1..3` at stereo pan `panX`, using pre-baked PCM buffers when available.
   * @param {number} tier Weapon tier (`1` single, `2` twin, `3` hyper-triple).
   * @param {number} [panX=0] Normalized horizontal pan (`-1..+1`).
   */
  playLaser(tier, panX = 0) {
    const t = this._beginSfx(0.14, false);
    if (t < 0) return;
    const vIdx = this.laserRR++ % 4,
      pitchJit = [1, 1.032, 0.976, 1.015][vIdx];
    const heatShift = 1 + Math.min(0.18, this.burstHeat * 0.024),
      hasPre = Boolean(this.laserPlasmaBufs?.length);
    this.burstHeat = Math.min(LASER_MAX_BURST_HEAT, this.burstHeat + 1);
    if (!hasPre) {
      this._playSubPunch(t, 210 * pitchJit, 54, 0.22, 0.07);
      this._playTransient(this._sfxOut(), t, 4200 * pitchJit, 2.4, 0.15, 0.01);
    }
    for (const bolt of LASER_BOLT_PATTERNS[tier <= 1 ? 1 : tier === 2 ? 2 : 3])
      this._playLaserBolt(t, bolt, panX, vIdx, pitchJit, heatShift, hasPre);
  },
  /**
   * Play impact hit SFX (throttled `45 ms` cooldown).
   * @param {boolean} [armored=false] `true` for metallic armored clang, `false` for hull hit.
   * @param {number} [panX=0] Stereo pan (`-1..+1`).
   * @param {number} [dist=0] Distance in world units.
   */
  playHit(armored = false, panX = 0, dist = 0) {
    const t = this._beginThrottledSfx('lastHitAt', 0.045, armored ? 0.11 : 0.08);
    if (t < 0) return;
    const { sink, rootOut, wetOut } = this._createSpatialSink(panX, dist);
    this._playTransient(sink, t, armored ? 3800 : 2100, 2.1, armored ? 0.18 : 0.13, 0.014);
    this._playModalHit(
      sink,
      t,
      armored ? [1120, 1740, 2680, 3920] : [460, 790, 1320],
      armored ? 0.15 : 0.14,
      armored ? 0.095 : 0.07,
      rootOut,
      wetOut
    );
  },
  /**
   * Play enemy plasma shot SFX (throttled `90 ms` cooldown).
   * @param {number} [panX=0] Stereo pan (`-1..+1`).
   * @param {number} [dist=0] Distance in world units.
   */
  playEnemyFire(panX = 0, dist = 0) {
    const t = this._beginThrottledSfx('lastEnemyShotAt', 0.09, 0.11);
    if (t < 0) return;
    const { sink, rootOut, wetOut } = this._createSpatialSink(panX, dist),
      jit = 0.94 + Math.random() * 0.12;
    this._playTransient(sink, t, 2600 * jit, 2.4, 0.08, 0.01);
    this._osc(
      sink,
      t,
      0.105,
      '@plasma',
      exp(720 * jit, 0.095, 195 * jit),
      exp(0.085, 0.1),
      ['lowpass', exp(2200 * jit, 0.095, 620), 2.2],
      false,
      [rootOut, wetOut]
    );
  },
  /**
   * Play deflected armor ricochet ping (throttled `85 ms` cooldown).
   * @param {number} [panX=0] Stereo pan (`-1..+1`).
   * @param {number} [dist=35] Distance in world units.
   */
  playArmorRicochet(panX = 0, dist = 35) {
    const t = this._beginThrottledSfx('lastArmorRicochetAt', 0.085, 0.075);
    if (t < 0) return;
    const j = 0.92 + (Math.sin(t * 73.1) + 1) * 0.08,
      { sink, rootOut, wetOut } = this._createSpatialSink(panX, dist);
    this._playTransient(sink, t, 3100 * j, 2.6, 0.048, 0.01);
    this._playModalHit(sink, t, [1680 * j, 2760 * j, 4120 * j], 0.055, 0.068, rootOut, wetOut);
  },
  /**
   * Play stereo Doppler flyby whoosh sweeping from `panX` across the stereo field.
   * @param {number} [panX=0] Initial stereo pan (`-1..+1`).
   * @param {boolean} [metallic=true] Layer a descending `@turbine` harmonic sweep.
   */
  playDopplerFlyby(panX = 0, metallic = true) {
    const t = this._beginSfx(0.46, false, this.sfxGain, true);
    if (t < 0) return;
    const sPan = clamp(panX, -SPATIAL_MAX_PAN, SPATIAL_MAX_PAN),
      pan = this.ctx.createStereoPanner();
    applyRamps(pan.pan, t, [sPan, clamp(-sPan * 0.88, -SPATIAL_MAX_PAN, SPATIAL_MAX_PAN), 0.44, 'l']);
    pan.connect(this._sfxOut());
    this._nse(pan, t, 0.46, atk(0.32, 0.11, 0.45), ['bandpass', [1950, 880, 0.16, 'e', 185, 0.44, 'e'], 2.4], {
      end: [pan],
    });
    if (metallic) this._osc(pan, t, 0.32, '@turbine', exp(340, 0.3, 96), exp(0.11, 0.31), ['lowpass', 1050]);
  },
  /**
   * Play multi-layer explosion SFX (`small`, `medium`, or `boss`; also accepts legacy boolean).
   * @param {'small' | 'medium' | 'boss' | boolean} [tierOrBig='small'] Explosion intensity tier.
   * @param {number} [panX=0] Stereo pan (`-1..+1`).
   * @param {number} [dist=0] Distance in world units.
   */
  playExplosion(tierOrBig = 'small', panX = 0, dist = 0) {
    const tier = tierOrBig === true ? 'boss' : tierOrBig === false ? 'small' : tierOrBig;
    const [dur, crit, duck, trF, trG, subF, subG, subD, cr, mainF, mainG, extra] =
      EXPLOSION_TIERS[tier] || EXPLOSION_TIERS.small;
    const t = this._beginSfx(dur, crit, this.sfxGain, true);
    if (t < 0) return;
    if (duck) this._duckMix(duck[0], duck[1], duck[2]);
    const { sink, rootOut, wetOut, atten } = this._createSpatialSink(panX, dist);
    this._playTransient(sink, t, trF, 1.1, trG, 0.022);
    this._playSubPunch(t, subF, 42, subG * Math.max(0.35, atten), subD);
    if (cr) this._playCrackleLayer(sink, t, 0.03, cr[0], cr[1], cr[2]);
    const burst = (d, f, g, len, end) =>
      this._nse(sink, t + d, len + 0.02, exp(g, len), ['lowpass', exp(f, len, 68), 1.45], { end });
    burst(0, mainF, mainG, dur, [rootOut, wetOut]);
    for (const [d, f, g, len] of extra) burst(d, f, g, len, null);
  },
  /**
   * Play water impact splash SFX scaled by `scale` (throttled `80 ms` cooldown).
   * @param {number} [panX=0] Stereo pan (`-1..+1`).
   * @param {number} [dist=0] Distance in world units.
   * @param {number} [scale=1.0] Intensity/duration multiplier (`0.5..3`).
   */
  playWaterSplash(panX = 0, dist = 0, scale = 1.0) {
    const sc = clamp(scale || 1, 0.5, 3),
      dur = clamp(0.42 + sc * 0.16, 0.44, 0.88);
    const t = this._beginThrottledSfx('lastSplashAt', 0.08, dur, true);
    if (t < 0) return;
    const { sink, rootOut, wetOut, atten } = this._createSpatialSink(panX, dist);
    this._playSubPunch(t, 96, 42, clamp(0.22 * sc, 0.12, 0.4) * Math.max(0.35, atten), 0.22);
    this._playTransient(sink, t, 1850, 1.35, clamp(0.2 * sc, 0.11, 0.34), 0.022);
    this._nse(
      sink,
      t,
      dur + 0.02,
      atk(clamp(0.24 * sc, 0.12, 0.38), 0.028, dur),
      ['bandpass', exp(1450, dur * 0.92, 260), 1.25],
      { end: [rootOut, wetOut] }
    );
  },
  /**
   * Play pickup ring arpeggio chime (`5` notes on weapon upgrade, `3` notes on standard ring).
   * @param {boolean} [isUpgrade=false] `true` for upgrade arpeggio.
   */
  playRingChime(isUpgrade = false) {
    const notes = isUpgrade ? [523.25, 659.25, 783.99, 1046.5, 1318.5] : [587.33, 880, 1174.66];
    const t = this._beginSfx(notes.length * 0.048 + 0.26, true);
    if (t < 0) return;
    notes.forEach((freq, i) => {
      const st = t + i * 0.048,
        g = this.ctx.createGain();
      applyRamps(g.gain, st, atk(0.16, 0.005, 0.24));
      g.connect(this._sfxOut());
      for (const [type, f, first] of /** @type {Array<[OscillatorType, number, boolean]>} */ ([
        ['triangle', freq, true],
        ['sine', freq * 2.002, false],
      ])) {
        const osc = this.ctx.createOscillator();
        osc.type = type;
        osc.frequency.setValueAtTime(f, st);
        osc.connect(g);
        if (first) bindEndedDisconnect(osc, g);
        osc.start(st);
        osc.stop(st + 0.25);
      }
    });
  },
  /**
   * Play structural Arwing wing/diffuser shear SFX (`heavy` or `light`).
   * @param {number} [panX=0] Stereo pan (`-1..+1`).
   * @param {boolean} [heavy=false] `true` for heavy structural tear with mix ducking.
   */
  playPartShear(panX = 0, heavy = false) {
    const [dur, trF, trG, subF, subG, subD, modes, mG, mD, crG, crD] = PART_SHEAR_CFGS[heavy ? 'heavy' : 'light'];
    const t = this._beginSfx(dur, true);
    if (t < 0) return;
    if (heavy) this._duckMix(0.72, 0.06, 0.18);
    const { sink, rootOut, wetOut } = this._createSpatialSink(panX, 6),
      mDisc = !this.noiseBuffer;
    this._playTransient(sink, t, trF, 1.8, trG, 0.022);
    this._playSubPunch(t, subF, 40, subG, subD);
    this._playModalHit(sink, t, modes, mG, mD, mDisc ? rootOut : null, mDisc ? wetOut : null);
    this._playCrackleLayer(sink, t, 0.02, crG, crD, 1.25);
    this._nse(
      sink,
      t,
      dur,
      exp(heavy ? 0.26 : 0.18, dur * 0.9),
      ['bandpass', exp(heavy ? 2400 : 3100, dur * 0.85, 380), 2.1],
      { end: [rootOut, wetOut] }
    );
  },
  /** Play double-beep low shield warning alarm (throttled `1.8 s` cooldown). */
  playLowShieldAlert() {
    const t = this._beginThrottledSfx('lastLowShieldAt', 1.8, 0.2);
    if (t < 0) return;
    for (const off of [0, 0.11])
      this._osc(this._sfxOut(), t + off, 0.085, 'square', [880, 660, 0.04, 's'], exp(0.075, 0.08));
  },
  /**
   * Play short UI click blip at base frequency `pitch` (Hz).
   * @param {number} [pitch=940] Base triangle pitch in Hz.
   */
  playUiClick(pitch = 940) {
    const t = this._beginSfx(0.06, false);
    if (t >= 0) this._osc(this._sfxOut(), t, 0.06, 'triangle', exp(pitch, 0.045, pitch * 1.4), exp(0.11, 0.055));
  },
  /**
   * Play brass fanfare chord progression (`victory` ascending C major vs defeat descending minor).
   * @param {boolean} [victory=true] `true` for victory fanfare, `false` for game-over motif.
   */
  playFanfare(victory = true) {
    const t = this._beginSfx(1.15, true);
    if (t < 0) return;
    const [notes, times, durs] = victory
      ? [
          [523.25, 659.25, 783.99, 1046.5],
          [0, 0.11, 0.22, 0.34],
          [0.14, 0.14, 0.14, 0.55],
        ]
      : [
          [392, 349.23, 311.13, 261.63],
          [0, 0.18, 0.36, 0.56],
          [0.18, 0.18, 0.18, 0.58],
        ];
    notes.forEach((freq, i) => {
      const st = t + times[i],
        d = durs[i],
        /** @type {FilterTuple} */
        filt = ['lowpass', [850, 3200, 0.035, 'l', 1350, d, 'e']];
      for (const det of [-0.0025, 0.0025])
        this._osc(this._sfxOut(), st, d + 0.02, '@trumpet', freq * (1 + det), atk(0.11, 0.022, d), filt);
    });
  },
  /**
   * Play character-distinct radio squelch + 4-note formant chirp routed through `commsGain`.
   * @param {string} [speaker='FOX'] Speaker name or key matched via {@link resolveCommsSpeakerKey}.
   */
  playCommsChirp(speaker = 'FOX') {
    const t = this._beginSfx(0.26, false, this.commsGain);
    if (t < 0) return;
    const commsOut = this._currentVoiceBus || this.commsGain,
      [f0, f1, f2, notes] = COMMS_PROFILES[resolveCommsSpeakerKey(speaker)];
    this._nse(commsOut, t, 0.038, exp(0.15, 0.032));
    notes.forEach((mul, i) => {
      const st = t + 0.02 + i * 0.056,
        osc = this.ctx.createOscillator(),
        g = this.ctx.createGain();
      applyWave(osc, this.waves?.violin, 'sawtooth');
      osc.frequency.setValueAtTime(f0 * mul, st);
      const bp1 = mkFilter(this.ctx, 'bandpass', f1, 4.2, 1),
        bp2 = mkFilter(this.ctx, 'bandpass', f2, 5.0, 1);
      applyRamps(g.gain, st, atk(0.16, 0.01, 0.05));
      osc.connect(bp1);
      osc.connect(bp2);
      bp1.connect(g);
      bp2.connect(g);
      g.connect(commsOut);
      bindEndedDisconnect(osc, g);
      osc.start(st);
      osc.stop(st + 0.055);
    });
  },
  /**
   * Play single typewriter voice bleep routed through `commsGain`.
   * @param {number} [pitchBase=340] Speaker base pitch in Hz.
   */
  playVoiceBleep(pitchBase = 340) {
    const t = this._beginSfx(0.055, false, this.commsGain);
    if (t < 0) return;
    const f = pitchBase * 0.62 + (Math.random() - 0.5) * 90;
    this._osc(
      this._currentVoiceBus || this.commsGain,
      t,
      0.052,
      '@violin',
      [f, f * 1.16, 0.022, 's'],
      exp(0.055, 0.048),
      ['bandpass', 1100 + (Math.random() - 0.5) * 450, 2.8]
    );
  },
  /**
   * Play brass stinger chord (`'victory'` major arpeggio or boss `'approach'` low brass swell).
   * @param {'approach' | 'victory' | string} [kind='approach'] Stinger variant.
   */
  playStinger(kind = 'approach') {
    const isV = kind === 'victory',
      dur = isV ? 0.75 : 0.9,
      t = this._beginSfx(dur, true);
    if (t < 0) return;
    /** @type {FilterTuple} */
    const filt = ['lowpass', [isV ? 2400 : 720, isV ? 3600 : 1450, dur * 0.45, 'l']];
    for (const f of isV ? [261.63, 329.63, 392, 523.25] : [55, 82.41, 110])
      this._osc(this._sfxOut(), t, dur + 0.02, '@trumpet', f, atk(0.075, 0.08, dur), filt);
  },
};
