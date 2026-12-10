import { clamp } from '../core/math.js';
import { isCoarsePointer, isGeckoEngine } from '../core/device.js';
import { BGM_SCORE_KEYS, BGM_TIMING_META, loadMidiScore, readMidiScoreSyncNode } from './bgmRegistry.js';
import { getZoneAudioBuffer, loadSoundBank, resetSoundBankBuffers, selectSoundBankZone } from './bgmSoundBank.js';

const EMPTY_BGM_SCORE = Object.freeze({ ppq: 480, bpm: 120, totalTicks: 1, totalNotes: 0, tracks: [] });
const BGM_DRIFT_RESYNC_SEC = 0.045;
const BGM_LOOKAHEAD_SEC = 0.12;
const BGM_LOOKAHEAD_GECKO_SEC = 0.16;
const BGM_LOOKAHEAD_MAX_SEC = 0.25;
const BGM_FLUSH_FADE_SEC = 0.012;
const BGM_FF_MUTE_SPEED = 2.001;
const BGM_STEAL_FADE_SEC = 0.012;
const BGM_VOICE_PRIORITY = Object.freeze({
  snare_ghost: 0,
  shaker: 0,
  snare: 1,
  bongo_lo: 1,
  bongo_hi: 1,
  timpani: 1,
  dkc_pad: 1,
  bass: 2,
  strings: 2,
  marimba: 2,
  lead_strings: 3,
  trumpet: 3,
  pan_flute: 3,
});
const ORCHESTRAL_PATCH_ENV = Object.freeze({
  trumpet: Object.freeze({ gain: 0.62, attack: 0.012, release: 0.14, minDur: 0.08 }),
  strings: Object.freeze({ gain: 0.68, attack: 0.032, release: 0.24, minDur: 0.1 }),
  lead_strings: Object.freeze({ gain: 0.78, attack: 0.026, release: 0.22, minDur: 0.1 }),
  bass: Object.freeze({ gain: 0.92, attack: 0.004, release: 0.14, minDur: 0.12 }),
  timpani: Object.freeze({ gain: 0.95, attack: 0.003, release: 0.28, minDur: 0.35 }),
  snare: Object.freeze({ gain: 0.72, attack: 0.002, release: 0.1, minDur: 0.26 }),
  snare_ghost: Object.freeze({ gain: 0.42, attack: 0.002, release: 0.08, minDur: 0.18 }),
  bongo_hi: Object.freeze({ gain: 0.38, attack: 0.002, release: 0.08, minDur: 0.2 }),
  bongo_lo: Object.freeze({ gain: 0.46, attack: 0.002, release: 0.09, minDur: 0.24 }),
  shaker: Object.freeze({ gain: 0.24, attack: 0.003, release: 0.06, minDur: 0.12 }),
  dkc_pad: Object.freeze({ gain: 0.34, attack: 0.085, release: 0.34, minDur: 0.18 }),
  marimba: Object.freeze({ gain: 0.44, attack: 0.003, release: 0.2, minDur: 0.28 }),
  pan_flute: Object.freeze({ gain: 0.4, attack: 0.022, release: 0.18, minDur: 0.1 }),
});
const VOICE_BUS_STEAL_THRESHOLD_RATIO = 0.6;
const LASER_PREBAKED_SPEC = Object.freeze({
  durSec: 0.132,
  baseHz: 1280,
  filterJits: Object.freeze([0.94, 1.0, 1.07]),
  qValues: Object.freeze([3.0, 3.3, 3.6]),
});
const ENGINE_IDLE_STOP_DELAY_MS = 350;
const ENGINE_RESUME_RAMP_SEC = 0.05;

function lowerBoundMidiTick(events, targetTick) {
  const isFlat = events instanceof Int32Array;
  let lo = 0;
  let hi = isFlat ? events.length >>> 2 : events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const tick = isFlat ? events[mid * 4] : events[mid][0];
    if (tick < targetTick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function wrapCircularDrift(delta, loopDur) {
  if (!(loopDur > 0)) return delta;
  let d = ((delta % loopDur) + loopDur) % loopDur;
  if (d > loopDur * 0.5) d -= loopDur;
  return d;
}

function resolveScoreLoopDurSec(score, trackKey) {
  if (score && score.tracks?.length > 0 && score.bpm > 0 && score.ppq > 0) {
    return (score.totalTicks * 60) / (score.bpm * score.ppq);
  }
  const meta = trackKey ? BGM_TIMING_META[trackKey] : null;
  if (meta && meta.bpm > 0 && meta.ppq > 0) {
    return (meta.totalTicks * 60) / (meta.bpm * meta.ppq);
  }
  return 0;
}

let cachedMasterLimiterCurve = null;
function getMasterLimiterCurve() {
  if (cachedMasterLimiterCurve) return cachedMasterLimiterCurve;
  const n = 2048;
  const curve = new Float32Array(n);
  const knee = 0.85;
  const headroom = 1.0 - knee;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    const ax = Math.abs(x);
    if (ax <= knee) {
      curve[i] = x;
    } else {
      const over = (ax - knee) / headroom;
      curve[i] = Math.sign(x) * (knee + headroom * Math.tanh(over));
    }
  }
  cachedMasterLimiterCurve = curve;
  return curve;
}

function startNoiseWithRandomOffset(src, startTime, durSec = 0) {
  const buf = src?.buffer;
  const bufDur = Number.isFinite(buf?.duration)
    ? buf.duration
    : buf?.length && buf?.sampleRate
      ? buf.length / buf.sampleRate
      : 0;
  const maxOffset = bufDur > 0 ? bufDur - Math.max(0, durSec) - 0.05 : 0;
  if (maxOffset > 0.02) {
    src.start(startTime, Math.random() * maxOffset);
  } else {
    src.start(startTime);
  }
}

function disconnectSafe(nodeA, nodeB = null, nodeC = null) {
  try {
    if (nodeA) nodeA.disconnect();
    if (nodeB) nodeB.disconnect();
    if (nodeC) nodeC.disconnect();
  } catch (_) {}
}

function bindEndedDisconnect(src, outNode, extraNode = null, extraNode2 = null, sharedLfo = null, vibGain = null) {
  if (!src || !outNode) return;
  src.onended = () => {
    disconnectSafe(outNode, extraNode, extraNode2);
    if (vibGain) {
      disconnectSafe(vibGain);
      try {
        sharedLfo?.disconnect?.(vibGain);
      } catch (_) {}
    }
  };
}

function lockNodeChannels(node, channels = 1) {
  if (!node) return node;
  node.channelCount = channels;
  node.channelCountMode = 'explicit';
  node.channelInterpretation = 'speakers';
  return node;
}

function setParamTargetSafe(param, val, t, timeConstant) {
  if (!param) return;
  if (param.cancelAndHoldAtTime) {
    param.cancelAndHoldAtTime(t);
  } else if (t > 0) {
    param.cancelScheduledValues?.(t);
  }
  param.setTargetAtTime(val, t, timeConstant);
}

function applyWave(osc, wave, fallbackType = 'sawtooth') {
  if (wave && osc.setPeriodicWave) osc.setPeriodicWave(wave);
  else osc.type = fallbackType;
}

function synthesizeNoiseData(sr, durationSec) {
  const len = Math.floor(sr * durationSec);
  const ch = new Float32Array(len);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.997 * b0 + w * 0.029;
    b1 = 0.985 * b1 + w * 0.042;
    b2 = 0.95 * b2 + w * 0.06;
    ch[i] = clamp(w * 0.58 + (b0 + b1 + b2) * 0.42, -1, 1);
  }
  return ch;
}

function synthesizeCrackleData(sr) {
  const cLen = Math.floor(sr * 0.9);
  const cOut = new Float32Array(cLen);
  let env = 0;
  let bpState = 0;
  for (let i = 0; i < cLen; i++) {
    if (Math.random() < 0.0085) env = 0.55 + Math.random() * 0.45;
    env *= 0.991;
    const white = Math.random() * 2 - 1;
    bpState = 0.72 * bpState + 0.28 * white;
    const highSnap = white - bpState;
    cOut[i] = clamp(highSnap * env * 0.95 + white * 0.08, -1, 1);
  }
  return cOut;
}

function synthesizeSnareData(sr, dur, bodyHz, wireBright, rimAmt) {
  const sLen = Math.floor(sr * dur);
  const out = new Float32Array(sLen);
  let ph1 = 0;
  let ph2 = 0;
  let phRim = 0;
  let lpWire = 0;
  let hpPrev = 0;
  for (let i = 0; i < sLen; i++) {
    const t = i / sr;
    const tensionGlide = 1 + 0.32 * Math.exp(-t * 95);
    ph1 += (2 * Math.PI * bodyHz * tensionGlide) / sr;
    ph2 += (2 * Math.PI * bodyHz * 1.58 * tensionGlide) / sr;
    phRim += (2 * Math.PI * 1920) / sr;

    const headEnv = Math.exp(-t * 36);
    const overEnv = Math.exp(-t * 62);
    const stickClick = Math.sin(phRim) * Math.exp(-t * 380) * rimAmt;
    const drumHead = Math.sin(ph1) * 0.52 * headEnv + Math.sin(ph2) * 0.26 * overEnv;

    const w = Math.random() * 2 - 1;
    const hp = w - hpPrev * 0.82;
    hpPrev = w;
    lpWire = lpWire * (1 - wireBright) + hp * wireBright;
    const wireEnv = Math.pow(1 - t / dur, 1.8) * Math.exp(-t * 15) * (1 - Math.exp(-t * 420));
    out[i] = clamp(Math.tanh((stickClick + drumHead + lpWire * wireEnv * 0.76) * 1.35), -1, 1);
  }
  return out;
}

const REVERB_ER_TAPS = [
  [0.011, 0.42, -0.35],
  [0.019, -0.34, 0.4],
  [0.029, 0.28, 0.22],
  [0.043, -0.22, -0.26],
];

function fillReverbIrChunk(ch, c, start, end, irLen, lpInit) {
  let lp = lpInit;
  for (let i = start; i < end; i++) {
    const u = i / irLen;
    const w = Math.random() * 2 - 1;
    lp = lp * (0.35 + u * 0.45) + w * (0.65 - u * 0.45);
    ch[i] = lp * Math.pow(1 - u, 2.8) * 0.34;
  }
  return lp;
}

function applyReverbEarlyTaps(channels, sr, irLen) {
  for (let c = 0; c < 2; c++) {
    const d = channels[c];
    for (const [sec, gainL, gainR] of REVERB_ER_TAPS) {
      const idx = Math.min(irLen - 1, Math.floor(sec * sr));
      d[idx] += c === 0 ? gainL : gainR;
    }
  }
}

function evalLaserWave(phase, usePlasmaWave) {
  if (!usePlasmaWave) return Math.sin(phase) >= 0 ? 0.72 : -0.72;
  return (
    Math.sin(phase) * 0.62 +
    Math.sin(phase * 2) * 0.24 +
    Math.sin(phase * 3) * 0.18 +
    Math.sin(phase * 4) * 0.08 +
    Math.sin(phase * 5) * 0.06
  );
}

function synthesizeLaserBoltData(sr, { baseHz, usePlasmaWave, filterJit, q, includePunch }) {
  const len = Math.floor(sr * LASER_PREBAKED_SPEC.durSec);
  const out = new Float32Array(len);
  const twoPi = 2 * Math.PI;
  const fStart = baseHz * 1.55;
  const fMid = baseHz * 0.52;
  const fEnd = 155;
  const fCutStart = clamp(5200 * filterJit, 500, 15000);
  const fCutEnd = 480;
  const damp = 1 / Math.max(0.7, q);
  let phase = 0;
  let subPhase = 0;
  let lp = 0;
  let bp = 0;
  let hpPrev = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const hz =
      t < 0.028
        ? fStart * Math.pow(fMid / fStart, t / 0.028)
        : fMid * Math.pow(fEnd / fMid, Math.min(1, (t - 0.028) / 0.087));
    phase += (twoPi * hz) / sr;
    const osc = evalLaserWave(phase, usePlasmaWave);
    const cutHz = fCutStart * Math.pow(fCutEnd / fCutStart, Math.min(1, t / 0.115));
    const fCoeff = Math.min(0.85, (twoPi * cutHz) / sr);
    const hp = osc - lp - damp * bp;
    bp += fCoeff * hp;
    lp += fCoeff * bp;
    const env =
      t < 0.0025
        ? 0.001 + (t / 0.0025) * 0.209
        : 0.21 * Math.pow(0.001 / 0.21, Math.min(1, (t - 0.0025) / 0.1225));
    let sample = lp * env;
    if (includePunch && t < 0.072) {
      const subHz = 210 * Math.pow(54 / 210, t / 0.07);
      subPhase += (twoPi * subHz) / sr;
      sample += Math.sin(subPhase) * 0.18 * Math.exp(-t * 42);
      if (t < 0.012) {
        const w = Math.sin(i * 12.9898 + filterJit * 78.233) * 43758.5453;
        const noise = (w - Math.floor(w)) * 2 - 1;
        sample += (noise - hpPrev * 0.75) * 0.11 * Math.exp(-t * 280);
        hpPrev = noise;
      }
    }
    out[i] = clamp(sample, -1, 1);
  }
  return out;
}

function synthesizeLaserVariantsData(sr) {
  const plasma = LASER_PREBAKED_SPEC.filterJits.map((filterJit, idx) =>
    synthesizeLaserBoltData(sr, {
      baseHz: LASER_PREBAKED_SPEC.baseHz,
      usePlasmaWave: true,
      filterJit,
      q: LASER_PREBAKED_SPEC.qValues[idx],
      includePunch: true,
    })
  );
  const square = synthesizeLaserBoltData(sr, {
    baseHz: LASER_PREBAKED_SPEC.baseHz,
    usePlasmaWave: false,
    filterJit: 1.0,
    q: 3.1,
    includePunch: false,
  });
  return { plasma, square };
}

function synthesizeReverbIrChannels(sr, irSec) {
  const irLen = Math.floor(sr * irSec);
  const channels = [new Float32Array(irLen), new Float32Array(irLen)];
  for (let c = 0; c < 2; c++) {
    fillReverbIrChunk(channels[c], c, 0, irLen, irLen, 0);
  }
  applyReverbEarlyTaps(channels, sr, irLen);
  return channels;
}

/**
 * Procedural Web Audio API synthesizer:
 * - Custom Fourier PeriodicWaves (Helmholtz Violin/Viola, Formant C-Trumpet, Hybrid FM/Analog Bass, Plasma & Turbine)
 * - Pre-baked physical-modeling Percussion & Shrapnel Crackle AudioBuffers (4-layer orchestral snare + debris sparks)
 * - Inharmonic Bessel-mode Timpani (1.00 : 1.504 : 1.984) with felt-mallet transient & head tension glide
 * - Persistent per-track acoustic formant buses (Wooden String Body & Brass Bell resonance) + shared Vibrato LFO
 * - Psychoacoustic 3D Spatialization (ILD panning + Pinna azimuth/distance HF absorption + near-field curve + wet ER/reverb send)
 * - Automatic voice disconnection (onended) & AudioParam timeline hygiene for locked 60+ FPS mobile/desktop performance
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
    this.bgmSyncGain = null;
    this.bgmXfadeGain = null;
    this._bgmSwitchAt = 0;
    this._bgmXfadeEnd = 0;
    this._bgmActiveGains = [];
    this._currentBgmPriority = 1;
    this._inBgmSchedule = false;
    this._simSpeed = 1;
    this._fastForwardMuted = false;
    this._silentSeek = false;
    this._bgmResyncPending = false;
    this.bgmResyncCount = 0;
    this._connectedScoreState = null;
    this._graphPreset = null;
    this._voiceMeta = [];
    this._currentVoiceBus = null;
    this._currentVoiceDest = null;
    this._pendingVoiceCritical = false;
    this.stolenVoices = 0;
    this.audioDeviceChanges = 0;
    this._deviceChangeBound = false;
    this.bgmEqLow = null;
    this.bgmEqMid = null;
    this.bgmEqHigh = null;
    this.commsGain = null;
    this.commsFilter = null;
    this.shaper = null;
    this.masterLimiter = null;
    this.subGain = null;
    this.reverbSend = null;
    this.delaySend = null;
    this.convolver = null;
    this.revLpf = null;
    this.convolverConnected = false;

    this.waves = null;
    this.sharedVibLfo = null;
    this.noiseBuffer = null;
    this.crackleBuffer = null;
    this.snareMainBuf = null;
    this.snareGhostBuf = null;
    this.laserPlasmaBufs = null;
    this.laserSquareBuf = null;
    this._prebaked = null;
    this._reverbAttachTimer = null;

    this.engineOsc = null;
    this.engineOsc2 = null;
    this.engineSub = null;
    this.engineLfo = null;
    this._engineLfoGain = null;
    this.engineFilter = null;
    this.engineGain = null;
    this.jetNoiseSrc = null;
    this.jetFilter = null;
    this.jetGain = null;
    this._engineRunning = false;
    this._engineIdleTimer = null;
    this.duckUntil = 0;

    this._lastBoostAmt = null;
    this._lastPaused = null;
    this._lastDucked = null;
    this._lastThrustAt = -1;

    this.muted = false;
    this.bgmEnabled = true;
    this.bgmSynthMode = this.settings?.bgmOrchestral === false ? 'SYNTH' : 'ORCHESTRAL';
    this._soundBankUrl = settings?.soundBankUrl || null;
    this._soundBank = null;
    this._soundBankPromise = null;
    this._soundBankLoaded = false;
    this._loadSoundBank = () => loadSoundBank(globalThis.fetch, this._soundBankUrl);
    this.laserRR = 0;
    this.burstHeat = 0;
    this.activeBgmBoss = null;
    this.activeScoreState = null;
    const nodePhase1 = readMidiScoreSyncNode('phase1');
    const nodeLevel3 = readMidiScoreSyncNode('level3');
    const nodeBoss3 = readMidiScoreSyncNode('boss3');
    this.phase1State = this._makeScoreState(nodePhase1 || EMPTY_BGM_SCORE);
    this.bossState = this._makeScoreState(EMPTY_BGM_SCORE);
    this.level2State = this._makeScoreState(EMPTY_BGM_SCORE);
    this.boss2State = this._makeScoreState(EMPTY_BGM_SCORE);
    this.level3State = this._makeScoreState(nodeLevel3 || EMPTY_BGM_SCORE);
    this.boss3State = this._makeScoreState(nodeBoss3 || EMPTY_BGM_SCORE);
    this._scoreLoaded = {
      phase1: Boolean(nodePhase1),
      boss1: false,
      level2: false,
      boss2: false,
      level3: Boolean(nodeLevel3),
      boss3: Boolean(nodeBoss3),
    };
    this._scorePromises = { phase1: null, boss1: null, level2: null, boss2: null, level3: null, boss3: null };
    this._boss1ScorePromise = null;
    this._level2ScoresPromise = null;
    this.bgmTracks = this.phase1State.trackMix;
    this.lastLowShieldAt = -10;
    this.lastEnemyShotAt = -10;
    this.lastHitAt = -10;
    this.lastSplashAt = -10;
    this.lastArmorRicochetAt = -10;
    this.voiceEndTimes = [];
    this.bgmVoiceEndTimes = [];
    this.peakVoices = 0;
    this.droppedVoices = 0;
    this.peakBgmVoices = 0;
    this.droppedBgmVoices = 0;
    this.stolenBgmVoices = 0;
    this.lateSkippedBgmNotes = 0;
    this._visBound = false;
    this._isGecko = false;
    this._onVisibilityChange = null;
    this._onDeviceChange = null;
    this._midiUrls = settings?.midiUrls || null;
    this._loadMidiScore = (key) => loadMidiScore(key, globalThis.fetch, this._midiUrls?.[key] || null);
    this._loadBoss1Module = () => this._loadMidiScore('boss1');
    this._loadLevel2Module = async () => {
      const [LEVEL2_BGM_SCORE, BOSS2_BGM_SCORE] = await Promise.all([
        this._loadMidiScore('level2'),
        this._loadMidiScore('boss2'),
      ]);
      return { LEVEL2_BGM_SCORE, BOSS2_BGM_SCORE };
    };
    if (!this._scoreLoaded.phase1) this.ensurePhase1Score();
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

  _buildPeriodicWaves() {
    if (!this.ctx.createPeriodicWave) return;
    const N = 24;
    const makeWave = (fn) => {
      const real = new Float32Array(N);
      const imag = new Float32Array(N);
      for (let n = 1; n < N; n++) {
        const [r, im] = fn(n);
        real[n] = r;
        imag[n] = im;
      }
      return this.ctx.createPeriodicWave(real, imag, { disableNormalization: false });
    };

    this.waves = {
      // Bowed violin: Helmholtz slip-stick spectrum with warm body fundamental & silky upper partials
      violin: makeWave((n) => {
        const amp = (1 / n) * Math.exp(-n * 0.052) * (n === 1 ? 1.15 : n === 3 ? 1.12 : 1.0);
        const ph = (n % 2 === 0 ? 0.18 : -0.12) * Math.exp(-n * 0.08);
        return [amp * Math.sin(ph), amp * Math.cos(ph)];
      }),
      // Bowed viola: deeper C/G-string wooden warmth, darker high-frequency rolloff
      viola: makeWave((n) => {
        const amp = (1 / n) * Math.exp(-n * 0.085) * (n === 2 || n === 3 ? 1.22 : 1.0);
        return [amp * 0.15, amp];
      }),
      // Concert C-Trumpet: brass bell formant peak across harmonics 3..7 with smooth rolloff
      trumpet: makeWave((n) => {
        const bellFormant = Math.exp(-Math.pow((n - 4.2) / 3.4, 2)) * 0.95 + (1 / Math.pow(n, 0.85)) * 0.45;
        const amp = bellFormant * Math.exp(-n * 0.075);
        return [n % 2 === 1 ? amp * 0.22 : -amp * 0.14, amp];
      }),
      // Hybrid FM/Analog "Rubber / Nostril" Synth Bass: hollow odd+2nd/5th punch
      bass: makeWave((n) => {
        const w = n === 1 ? 1.0 : n === 2 ? 0.68 : n === 3 ? 0.75 : n === 5 ? 0.48 : (1 / n) * 0.32;
        const amp = w * Math.exp(-n * 0.09);
        return [0, amp];
      }),
      // Focused plasma blaster wave: crisp odd/even harmonic bite
      plasma: makeWave((n) => {
        const amp = (1 / Math.pow(n, 0.78)) * Math.exp(-n * 0.06) * (n % 3 === 1 ? 1.2 : 0.85);
        return [amp * 0.25, amp];
      }),
      // Axial G-Diffuser turbine wave: fundamental + 2nd/3rd/6th compressor blade harmonics
      turbine: makeWave((n) => {
        const amp = n === 1 ? 1.0 : n === 2 ? 0.55 : n === 3 ? 0.42 : n === 6 ? 0.25 : 0.12 / n;
        return [0, amp * Math.exp(-n * 0.11)];
      }),
    };
  }

  _resolveReverbDurationSec() {
    const isCoarse = isCoarsePointer(globalThis.window);
    if (!isCoarse) return isGeckoEngine(globalThis.window) ? 0.65 : 1.25;
    return this.settings?.preset === 'PERFORMANCE' ? 0.42 : 0.65;
  }

  _createFilter(channels = 1) {
    return lockNodeChannels(this.ctx.createBiquadFilter(), channels);
  }

  /**
   * Precomputes pure-JS Float32Array PCM buffers (noise, crackle, snares, stereo reverb IR)
   * without creating an AudioContext, so the first user-gesture `init()` runs in < 5 ms.
   */
  prewarmBuffers(sampleRate = 48000) {
    if (this._prebaked?.sr === sampleRate && this._prebaked.complete) return;
    const isMobile = this.settings?.preset === 'MOBILE';
    const noiseDurSec = isMobile ? 1.0 : 2.0;
    const irSec = isMobile ? 0 : this._resolveReverbDurationSec();
    this._prebaked = {
      sr: sampleRate,
      noiseDurSec,
      noise: synthesizeNoiseData(sampleRate, noiseDurSec),
      crackle: synthesizeCrackleData(sampleRate),
      snareMain: synthesizeSnareData(sampleRate, 0.145, 184, 0.68, 0.42),
      snareGhost: synthesizeSnareData(sampleRate, 0.095, 208, 0.48, 0.22),
      lasers: synthesizeLaserVariantsData(sampleRate),
      irSec,
      irChannels: irSec > 0 ? synthesizeReverbIrChannels(sampleRate, irSec) : null,
      complete: true,
    };
  }

  async _prewarmReverbIrAsync(sampleRate, irSec, irChunkSamples, pause, aborted) {
    const irLen = Math.floor(sampleRate * irSec);
    const channels = [new Float32Array(irLen), new Float32Array(irLen)];
    for (let c = 0; c < 2; c++) {
      let lp = 0;
      for (let off = 0; off < irLen; off += irChunkSamples) {
        await pause();
        if (aborted()) return null;
        lp = fillReverbIrChunk(channels[c], c, off, Math.min(irLen, off + irChunkSamples), irLen, lp);
      }
    }
    applyReverbEarlyTaps(channels, sampleRate, irLen);
    return channels;
  }

  /**
   * Time-sliced async variant of `prewarmBuffers()` that yields between small `< 3 ms` PCM chunks
   * so post-TTI prewarming never causes a main-thread frame jank spike.
   */
  async prewarmBuffersAsync(sampleRate = 48000, { yieldMs = 16, irChunkSamples = 16384 } = {}) {
    if (this.ctx || (this._prebaked?.sr === sampleRate && this._prebaked.complete)) return false;
    const isMobile = this.settings?.preset === 'MOBILE';
    const noiseDurSec = isMobile ? 1.0 : 2.0;
    const irSec = isMobile ? 0 : this._resolveReverbDurationSec();
    const pre = {
      sr: sampleRate,
      noiseDurSec,
      noise: null,
      crackle: null,
      snareMain: null,
      snareGhost: null,
      lasers: null,
      irSec,
      irChannels: null,
      complete: false,
    };
    this._prebaked = pre;
    const pause = () => new Promise((resolve) => setTimeout(resolve, yieldMs));
    const aborted = () => Boolean(this.ctx) || this._prebaked !== pre;

    pre.noise = synthesizeNoiseData(sampleRate, noiseDurSec);
    await pause();
    if (aborted()) return false;

    pre.crackle = synthesizeCrackleData(sampleRate);
    await pause();
    if (aborted()) return false;

    pre.snareMain = synthesizeSnareData(sampleRate, 0.145, 184, 0.68, 0.42);
    pre.snareGhost = synthesizeSnareData(sampleRate, 0.095, 208, 0.48, 0.22);
    await pause();
    if (aborted()) return false;

    pre.lasers = synthesizeLaserVariantsData(sampleRate);
    if (irSec > 0) {
      const channels = await this._prewarmReverbIrAsync(sampleRate, irSec, irChunkSamples, pause, aborted);
      if (!channels) return false;
      pre.irChannels = channels;
    }
    pre.complete = true;
    return true;
  }

  _makeAudioBufferFromFloat32(data, sr) {
    const buf = this.ctx.createBuffer(1, data.length, sr);
    buf.getChannelData(0).set(data);
    return buf;
  }

  _buildNoiseAndPercussionBuffers(durationSec) {
    const sr = this.ctx.sampleRate || 48000;
    const pre = this._prebaked?.sr === sr ? this._prebaked : null;
    const noiseData =
      pre && pre.noiseDurSec === durationSec && pre.noise ? pre.noise : synthesizeNoiseData(sr, durationSec);
    const crackleData = pre?.crackle || synthesizeCrackleData(sr);
    const snareMainData = pre?.snareMain || synthesizeSnareData(sr, 0.145, 184, 0.68, 0.42);
    const snareGhostData = pre?.snareGhost || synthesizeSnareData(sr, 0.095, 208, 0.48, 0.22);
    const lasersData = pre?.lasers || synthesizeLaserVariantsData(sr);

    this.noiseBuffer = this._makeAudioBufferFromFloat32(noiseData, sr);
    this.crackleBuffer = this._makeAudioBufferFromFloat32(crackleData, sr);
    this.snareMainBuf = this._makeAudioBufferFromFloat32(snareMainData, sr);
    this.snareGhostBuf = this._makeAudioBufferFromFloat32(snareGhostData, sr);
    this.laserPlasmaBufs = lasersData.plasma.map((arr) => this._makeAudioBufferFromFloat32(arr, sr));
    this.laserSquareBuf = this._makeAudioBufferFromFloat32(lasersData.square, sr);

    // Release pre-baked Float32Arrays once copied into WebAudio AudioBuffers (and purge on SR mismatch).
    if (this._prebaked) {
      if (this._prebaked.sr !== sr || !this._prebaked.irChannels) {
        this._prebaked = null;
      } else {
        this._prebaked.noise = null;
        this._prebaked.crackle = null;
        this._prebaked.snareMain = null;
        this._prebaked.snareGhost = null;
        this._prebaked.lasers = null;
      }
    }
  }

  _buildCoreBuses(ratio = 3.4, attack = 0.004, release = 0.16) {
    const comp = lockNodeChannels(this.ctx.createDynamicsCompressor(), 2);
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = ratio;
    comp.attack.value = attack;
    comp.release.value = release;
    this.comp = comp;

    this.master = lockNodeChannels(this.ctx.createGain(), 2);
    this.sfxGain = lockNodeChannels(this.ctx.createGain(), 2);
    this.bgmGain = lockNodeChannels(this.ctx.createGain(), 2);
    this.bgmDuckGain = lockNodeChannels(this.ctx.createGain(), 2);
    this.bgmSyncGain = lockNodeChannels(this.ctx.createGain(), 2);
    this.bgmSyncGain.gain.value = this._fastForwardMuted || this._silentSeek ? 0.0 : 1.0;
    this.bgmXfadeGain = lockNodeChannels(this.ctx.createGain(), 2);
    this.commsGain = lockNodeChannels(this.ctx.createGain(), 1);
    this.subGain = lockNodeChannels(this.ctx.createGain(), 1);

    this.commsFilter = this._createFilter(1);
    this.commsFilter.type = 'bandpass';
    this.commsFilter.frequency.value = 1280;
    this.commsFilter.Q.value = 0.95;

    this.bgmEqLow = this._createFilter(2);
    this.bgmEqLow.type = 'lowshelf';
    this.bgmEqLow.frequency.value = 120;
    this.bgmEqMid = this._createFilter(2);
    this.bgmEqMid.type = 'peaking';
    this.bgmEqMid.frequency.value = 1200;
    this.bgmEqMid.Q.value = 0.8;
    this.bgmEqHigh = this._createFilter(2);
    this.bgmEqHigh.type = 'highshelf';
    this.bgmEqHigh.frequency.value = 4800;

    this.bgmDuckGain.connect(this.bgmSyncGain);
    this.bgmSyncGain.connect(this.bgmXfadeGain);
    this.bgmXfadeGain.connect(this.bgmGain);
    this.bgmGain.connect(this.bgmEqLow);
    this.bgmEqLow.connect(this.bgmEqMid);
    this.bgmEqMid.connect(this.bgmEqHigh);
    this.bgmEqHigh.connect(comp);
    this.commsGain.connect(this.commsFilter);
    this.commsFilter.connect(comp);
    if (typeof this.ctx.createWaveShaper === 'function') {
      this.masterLimiter = lockNodeChannels(this.ctx.createWaveShaper(), 2);
      this.masterLimiter.curve = getMasterLimiterCurve();
      comp.connect(this.masterLimiter);
      this.masterLimiter.connect(this.master);
    } else {
      this.masterLimiter = null;
      comp.connect(this.master);
    }
    this.master.connect(this.ctx.destination);
  }

  _connectTrackFormant(tr, gainNode, panNode) {
    if (tr.kind !== 'strings' && tr.kind !== 'lead_strings' && tr.kind !== 'trumpet') {
      gainNode.connect(panNode);
      return;
    }
    const formant = this._createFilter(1);
    formant.type = 'peaking';
    const isTrumpet = tr.kind === 'trumpet';
    const isViola = tr.name?.toLowerCase().includes('viola');
    formant.frequency.value = isTrumpet ? 1380 : isViola ? 235 : 295;
    formant.Q.value = isTrumpet ? 1.4 : 1.15;
    formant.gain.value = this.bgmSynthMode === 'ORCHESTRAL' ? 0 : isTrumpet ? 3.2 : 2.8;
    tr.formantNode = formant;
    gainNode.connect(formant);
    formant.connect(panNode);
  }

  _initTrackBusesForState(st) {
    for (let i = 0; i < st.trackMix.length; i++) {
      const tr = st.trackMix[i];
      const gainNode = lockNodeChannels(this.ctx.createGain(), 1);
      const panNode = this.ctx.createStereoPanner();
      gainNode.gain.value = tr.mute ? 0 : tr.gain;
      panNode.pan.value = clamp(tr.pan, -0.95, 0.95);
      this._connectTrackFormant(tr, gainNode, panNode);
      tr.gainNode = gainNode;
      tr.panNode = panNode;
    }
  }

  _ensureScoreTrackBuses(st) {
    if (!st || !this.ctx || st._busesReady) return;
    this._initTrackBusesForState(st);
    st._busesReady = true;
  }

  _setScoreBusConnected(st, connected) {
    if (!st || !this.bgmDuckGain) return;
    if (connected) this._ensureScoreTrackBuses(st);
    for (let i = 0; i < st.trackMix.length; i++) {
      const tr = st.trackMix[i];
      const pan = tr.panNode;
      if (!pan) continue;
      if (connected) {
        pan.connect(this.bgmDuckGain);
        if (
          this.delaySend &&
          (tr.kind === 'trumpet' || tr.kind === 'lead_strings' || tr.kind === 'pan_flute' || tr.kind === 'dkc_pad')
        ) {
          pan.connect(this.delaySend);
        }
      } else {
        disconnectSafe(pan);
      }
    }
  }

  _initAllTrackBuses() {
    this._ensureScoreTrackBuses(this.phase1State);
    if (this._soundBank) resetSoundBankBuffers(this._soundBank);
    this._connectedScoreState = null;
  }

  _initSharedVibratoLfo() {
    if (!this.ctx || this.sharedVibLfo) return;
    const lfo = this.ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 5.65;
    lfo.start();
    this.sharedVibLfo = lfo;
  }

  _initMobileGraph() {
    this._buildCoreBuses(4.0, 0.003, 0.15);
    this._buildPeriodicWaves();
    this._buildNoiseAndPercussionBuffers(1.0);
    this._prebaked = null;
    this.sfxGain.connect(this.comp);
    this.subGain.connect(this.comp);
    this._initAllTrackBuses();
    this.applyVolumes();

    this.engineFilter = this._createFilter(1);
    this.engineGain = lockNodeChannels(this.ctx.createGain(), 1);
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 240;
    this.engineFilter.Q.value = 1.6;
    this.engineGain.gain.value = 0.0;
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.sfxGain);
    this._startEngineSources();
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  _initDesktopSubAndShaper() {
    this.shaper = lockNodeChannels(this.ctx.createWaveShaper(), 2);
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) curve[i] = Math.tanh(((i * 2) / 1024 - 1) * 1.15);
    this.shaper.curve = curve;
    this.sfxGain.connect(this.shaper);
    this.shaper.connect(this.comp);

    const subHpf = this._createFilter(1);
    subHpf.type = 'highpass';
    subHpf.frequency.value = 34;
    const subSat = lockNodeChannels(this.ctx.createWaveShaper(), 1);
    const subCurve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) subCurve[i] = Math.tanh(((i * 2) / 1024 - 1) * 1.55);
    subSat.curve = subCurve;
    const subLpf = this._createFilter(1);
    subLpf.type = 'lowpass';
    subLpf.frequency.value = 185;
    this.subGain.connect(subHpf);
    subHpf.connect(subSat);
    subSat.connect(subLpf);
    subLpf.connect(this.comp);
  }

  _attachReverbBuffer(convolver, sr, irSec) {
    if (!this.ctx || this.convolver !== convolver) return;
    const pre = this._prebaked?.sr === sr && this._prebaked.irSec === irSec ? this._prebaked.irChannels : null;
    const channels = pre || synthesizeReverbIrChannels(sr, irSec);
    const irBuf = this.ctx.createBuffer(2, channels[0].length, sr);
    irBuf.getChannelData(0).set(channels[0]);
    irBuf.getChannelData(1).set(channels[1]);
    convolver.buffer = irBuf;
    this._prebaked = null;
  }

  _initDesktopReverbAndDelay() {
    const sr = this.ctx.sampleRate || 48000;
    const irSec = this._resolveReverbDurationSec();
    const convolver = lockNodeChannels(this.ctx.createConvolver(), 2);
    const revPre = lockNodeChannels(this.ctx.createDelay(0.05), 2);
    revPre.delayTime.value = 0.016;
    const revHpf = this._createFilter(2);
    revHpf.type = 'highpass';
    revHpf.frequency.value = 240;
    const revLpf = this._createFilter(2);
    revLpf.type = 'lowpass';
    revLpf.frequency.value = 4600;
    this.reverbSend = lockNodeChannels(this.ctx.createGain(), 2);
    this.reverbSend.gain.value = 0.22;

    const delayL = lockNodeChannels(this.ctx.createDelay(0.5), 1);
    const delayR = lockNodeChannels(this.ctx.createDelay(0.5), 1);
    delayL.delayTime.value = 0.115;
    delayR.delayTime.value = 0.175;
    const delayFilt = this._createFilter(2);
    delayFilt.type = 'lowpass';
    delayFilt.frequency.value = 2500;
    const delayFb = lockNodeChannels(this.ctx.createGain(), 1);
    delayFb.gain.value = 0.2;
    const delayMerger = this.ctx.createChannelMerger(2);
    this.delaySend = lockNodeChannels(this.ctx.createGain(), 1);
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
    // Defer FFT IR partitioning off the Play-click frame so audio start never stalls rendering.
    this._reverbAttachTimer = setTimeout(() => {
      this._reverbAttachTimer = null;
      this._attachReverbBuffer(convolver, sr, irSec);
    }, 16);
  }

  _initDesktopEngine() {
    this.engineFilter = this._createFilter(1);
    this.engineGain = lockNodeChannels(this.ctx.createGain(), 1);
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 220;
    this.engineFilter.Q.value = 2.1;
    this.engineGain.gain.value = 0.0;
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.sfxGain);

    this.jetFilter = this._createFilter(1);
    this.jetFilter.type = 'bandpass';
    this.jetFilter.frequency.value = 340;
    this.jetFilter.Q.value = 0.9;
    this.jetGain = lockNodeChannels(this.ctx.createGain(), 1);
    this.jetGain.gain.value = 0.0;
    this.jetFilter.connect(this.jetGain);
    this.jetGain.connect(this.sfxGain);
    this._startEngineSources();
  }

  _startEngineSources() {
    if (!this.ctx || !this.engineFilter || this._engineRunning) return;
    if (this._graphPreset === 'MOBILE') {
      this.engineOsc = this.ctx.createOscillator();
      applyWave(this.engineOsc, this.waves?.turbine, 'triangle');
      this.engineOsc.frequency.value = 82;
      this.engineOsc.connect(this.engineFilter);
      this.engineOsc.start();
      this._engineRunning = true;
      return;
    }
    this.engineOsc = this.ctx.createOscillator();
    this.engineOsc2 = this.ctx.createOscillator();
    this.engineSub = this.ctx.createOscillator();
    this.engineLfo = this.ctx.createOscillator();
    this._engineLfoGain = this.ctx.createGain();
    this._engineLfoGain.gain.value = 32;
    this.engineLfo.type = 'sine';
    this.engineLfo.frequency.value = 5.4;
    this.engineLfo.connect(this._engineLfoGain);
    this._engineLfoGain.connect(this.engineFilter.frequency);

    applyWave(this.engineOsc, this.waves?.turbine, 'sawtooth');
    applyWave(this.engineOsc2, this.waves?.turbine, 'sawtooth');
    this.engineSub.type = 'triangle';
    this.engineOsc.frequency.value = 82;
    this.engineOsc2.frequency.value = 82.65;
    this.engineSub.frequency.value = 41;
    this.engineOsc.connect(this.engineFilter);
    this.engineOsc2.connect(this.engineFilter);
    this.engineSub.connect(this.engineFilter);
    this.engineOsc.start();
    this.engineOsc2.start();
    this.engineSub.start();
    this.engineLfo.start();

    if (this.jetFilter && this.noiseBuffer) {
      this.jetNoiseSrc = this.ctx.createBufferSource();
      this.jetNoiseSrc.buffer = this.noiseBuffer;
      this.jetNoiseSrc.loop = true;
      this.jetNoiseSrc.connect(this.jetFilter);
      this.jetNoiseSrc.start();
    }
    this._engineRunning = true;
  }

  _stopEngineSources() {
    if (this._engineIdleTimer) {
      clearTimeout(this._engineIdleTimer);
      this._engineIdleTimer = null;
    }
    const sources = [this.engineOsc, this.engineOsc2, this.engineSub, this.engineLfo, this.jetNoiseSrc];
    for (let i = 0; i < sources.length; i++) {
      const src = sources[i];
      if (!src) continue;
      try {
        src.stop?.();
      } catch (_) {}
      disconnectSafe(src);
    }
    disconnectSafe(this._engineLfoGain);
    this.engineOsc = null;
    this.engineOsc2 = null;
    this.engineSub = null;
    this.engineLfo = null;
    this._engineLfoGain = null;
    this.jetNoiseSrc = null;
    this._engineRunning = false;
  }

  _bindVisibilityLifecycle() {
    if (this._visBound || typeof document === 'undefined' || !document.addEventListener) return;
    this._visBound = true;
    this._onVisibilityChange = () => {
      if (!this.ctx) return;
      if (document.visibilityState === 'hidden') {
        this.silenceEngine();
        this.ctx.suspend?.().catch(() => {});
      } else if (!this.muted && this.ctx.state === 'suspended') {
        this.ctx.resume?.().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', this._onVisibilityChange);
  }

  _getScoreStates() {
    return [
      this.phase1State,
      this.bossState,
      this.level2State,
      this.boss2State,
      this.level3State,
      this.boss3State,
    ];
  }

  _bindDeviceChange() {
    if (this._deviceChangeBound) return;
    const md = globalThis.navigator?.mediaDevices;
    if (!md?.addEventListener) return;
    this._deviceChangeBound = true;
    this._onDeviceChange = () => {
      this.audioDeviceChanges++;
      if (this.ctx && !this.muted && this.ctx.state === 'suspended') {
        this.ctx.resume?.().catch(() => {});
      }
    };
    md.addEventListener('devicechange', this._onDeviceChange);
  }

  _resetContextClocksAndNodes() {
    this.duckUntil = 0;
    this._lastBoostAmt = null;
    this._lastPaused = null;
    this._lastDucked = null;
    this._lastThrustAt = -1;
    this.lastLowShieldAt = -10;
    this.lastEnemyShotAt = -10;
    this.lastHitAt = -10;
    this.lastSplashAt = -10;
    this.lastArmorRicochetAt = -10;

    this.comp = null;
    this.master = null;
    this.sfxGain = null;
    this.bgmGain = null;
    this.bgmDuckGain = null;
    this.bgmSyncGain = null;
    this.bgmXfadeGain = null;
    this.bgmEqLow = null;
    this.bgmEqMid = null;
    this.bgmEqHigh = null;
    this.commsGain = null;
    this.commsFilter = null;
    this.shaper = null;
    this.masterLimiter = null;
    this.subGain = null;
    this.reverbSend = null;
    this.delaySend = null;
    this.convolver = null;
    this.revLpf = null;
    this.convolverConnected = false;
    this.waves = null;
    this.noiseBuffer = null;
    this.crackleBuffer = null;
    this.snareMainBuf = null;
    this.snareGhostBuf = null;
    this.laserPlasmaBufs = null;
    this.laserSquareBuf = null;
    this.engineOsc = null;
    this.engineOsc2 = null;
    this.engineSub = null;
    this.engineLfo = null;
    this._engineLfoGain = null;
    this.engineFilter = null;
    this.engineGain = null;
    this.jetNoiseSrc = null;
    this.jetFilter = null;
    this.jetGain = null;
    this._engineRunning = false;
    this._graphPreset = null;
  }

  _teardownContext() {
    this._stopEngineSources();
    if (this._reverbAttachTimer) {
      clearTimeout(this._reverbAttachTimer);
      this._reverbAttachTimer = null;
    }
    for (const st of this._getScoreStates()) {
      st.loopStart = null;
      st.lastTickTime = 0;
      st.syncedSpeed = 1;
      st.cursors.fill(0);
      st._busesReady = false;
      for (const tr of st.trackMix) {
        tr.gainNode = null;
        tr.panNode = null;
      }
    }
    for (let i = 0; i < this._bgmActiveGains.length; i++) {
      disconnectSafe(this._bgmActiveGains[i]?.gainNode);
    }
    this._bgmActiveGains.length = 0;
    for (let i = 0; i < this._voiceMeta.length; i++) {
      disconnectSafe(this._voiceMeta[i]?.gainNode);
    }
    this.activeScoreState = null;
    if (this._soundBank) resetSoundBankBuffers(this._soundBank);
    this._connectedScoreState = null;
    this._bgmSwitchAt = 0;
    this._bgmXfadeEnd = 0;
    try {
      this.sharedVibLfo?.stop?.();
    } catch (_) {}
    this.sharedVibLfo = null;
    try {
      this.ctx?.close?.();
    } catch (_) {}
    this.ctx = null;
    this.voiceEndTimes.length = 0;
    this.bgmVoiceEndTimes.length = 0;
    this._voiceMeta.length = 0;
    this._currentVoiceBus = null;
    this._currentVoiceDest = null;
    this._resetContextClocksAndNodes();
  }

  /** Tears down the AudioContext and detaches global visibility/devicechange listeners cleanly. */
  dispose() {
    if (this._visBound && this._onVisibilityChange && typeof document !== 'undefined') {
      document.removeEventListener?.('visibilitychange', this._onVisibilityChange);
    }
    this._visBound = false;
    this._isGecko = false;
    this._onVisibilityChange = null;
    if (this._deviceChangeBound && this._onDeviceChange) {
      globalThis.navigator?.mediaDevices?.removeEventListener?.('devicechange', this._onDeviceChange);
    }
    this._deviceChangeBound = false;
    this._onDeviceChange = null;
    this._prebaked = null;
    this._teardownContext();
  }

  syncPresetGraph() {
    const nextPreset = this.settings.preset === 'MOBILE' ? 'MOBILE' : 'DESKTOP';
    if (!this.ctx || this._graphPreset === nextPreset) return false;
    this._teardownContext();
    this.init();
    return true;
  }

  init() {
    if (this.ctx) {
      if (!this.muted && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this._isGecko = isGeckoEngine(globalThis.window);
      const lowLatencyDesktop =
        this.settings.preset !== 'MOBILE' && !isCoarsePointer(globalThis.window) && !this._isGecko;
      // Use 'balanced' on mobile/coarse-pointer (avoids Android ~400ms deep-buffer) and Gecko
      // (avoids tight cubeb callback underruns on Firefox/Floorp under WebGL2 load).
      this.ctx = new AC({ latencyHint: lowLatencyDesktop ? 'interactive' : 'balanced' });
      this._graphPreset = this.settings.preset === 'MOBILE' ? 'MOBILE' : 'DESKTOP';
      this._bindVisibilityLifecycle();
      this._bindDeviceChange();
      if (this.settings.preset === 'MOBILE') {
        this._initMobileGraph();
        return;
      }
      this._buildCoreBuses(3.4, 0.004, 0.16);
      this._buildPeriodicWaves();
      this._initSharedVibratoLfo();
      this._initDesktopSubAndShaper();
      this._buildNoiseAndPercussionBuffers(2.0);
      this._initDesktopReverbAndDelay();
      if (this.bgmSynthMode === 'ORCHESTRAL' && !this._soundBankLoaded) {
        this.ensureSoundBank();
      }
      this._initAllTrackBuses();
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
      loopStart: null,
      lastTickTime: 0,
      syncedSpeed: 1,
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

  getScoreState(isBoss = false, level = 1) {
    if (typeof isBoss === 'string') {
      switch (isBoss) {
        case 'phase1':
        case 'level1':
          return this.phase1State;
        case 'boss1':
          return this.bossState;
        case 'level2':
          return this.level2State;
        case 'boss2':
          return this.boss2State;
        case 'level3':
          return this.level3State;
        case 'boss3':
          return this.boss3State;
        default:
          break;
      }
    }
    if (level === 3) return isBoss ? this.boss3State : this.level3State;
    if (level === 2) return isBoss ? this.boss2State : this.level2State;
    return isBoss ? this.bossState : this.phase1State;
  }

  resetBgm() {
    this.flushBgmVoices({ keepMuted: this._fastForwardMuted || this._silentSeek, fadeSec: 0 });
    if (this._connectedScoreState) {
      this._setScoreBusConnected(this._connectedScoreState, false);
      this._connectedScoreState = null;
    }
    this.activeBgmBoss = null;
    this.activeScoreState = null;
    this._bgmSwitchAt = 0;
    this._bgmXfadeEnd = 0;
    this._bgmResyncPending = false;
    if (this._bgmLogical) {
      this._bgmLogical.trackKey = null;
      this._bgmLogical.playing = false;
      this._bgmLogical.trackStartSimTime = 0;
      this._bgmLogical.lastSimTime = null;
      this._bgmLogical.songTimeSec = 0;
      this._bgmLogical.loopDurSec = 0;
      this._bgmLogical.xfadeUntilSimTime = 0;
      this._bgmLogical.xfadeDurSec = 0;
    }
    if (this.bgmXfadeGain?.gain && this.ctx) {
      this.bgmXfadeGain.gain.cancelScheduledValues?.(this.ctx.currentTime);
      this.bgmXfadeGain.gain.setValueAtTime(1.0, this.ctx.currentTime);
    }
    for (const st of this._getScoreStates()) {
      st.loopStart = null;
      st.lastTickTime = 0;
      st.syncedSpeed = 1;
      st.cursors.fill(0);
    }
  }

  setBgmEq(lowDb, midDb, highDb) {
    if (this.bgmEqLow?.gain) this.bgmEqLow.gain.value = clamp(lowDb, -12, 12);
    if (this.bgmEqMid?.gain) this.bgmEqMid.gain.value = clamp(midDb, -12, 12);
    if (this.bgmEqHigh?.gain) this.bgmEqHigh.gain.value = clamp(highDb, -12, 12);
  }

  setTrackState(idx, patch, isBoss = false, level = 1) {
    const st = this.getScoreState(isBoss, level);
    const tr = st.trackMix[idx];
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
    const volMaster = Number.isFinite(this.settings.volMaster) ? this.settings.volMaster : 0.85;
    const volSfx = Number.isFinite(this.settings.volSfx) ? this.settings.volSfx : 0.9;
    const volBgm = Number.isFinite(this.settings.volBgm) ? this.settings.volBgm : 0.85;
    const volComms = Number.isFinite(this.settings.volComms) ? this.settings.volComms : 0.85;
    this.master.gain.value = this.muted ? 0.0 : volMaster * 0.62;
    this.sfxGain.gain.value = volSfx;
    const subScale = this.settings.sfxSubGain ?? 0.95;
    if (this.subGain) this.subGain.gain.value = volSfx * subScale;
    const revMix = this.settings.sfxReverbMix ?? 0.22;
    if (this.reverbSend) this.reverbSend.gain.value = revMix;
    this._syncConvolver(revMix);
    if (this.delaySend) this.delaySend.gain.value = this.settings.sfxDelayMix ?? 0.14;
    this.bgmGain.gain.value = this.bgmEnabled ? volBgm * 0.85 : 0.0;
    this.commsGain.gain.value = volComms * 1.15;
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
    let write = 0;
    for (let i = 0; i < this._voiceMeta.length; i++) {
      const meta = this._voiceMeta[i];
      if (meta.endAt > now) {
        this._voiceMeta[write++] = meta;
      } else {
        disconnectSafe(meta.gainNode);
      }
    }
    this._voiceMeta.length = write;
  }

  _tryStealOldestVoice(now, critical) {
    let evictIdx = this._voiceMeta.findIndex((m) => !m.critical && m.gainNode);
    if (evictIdx < 0) evictIdx = this._voiceMeta.findIndex((m) => !m.critical);
    if (evictIdx < 0 && critical) evictIdx = this._voiceMeta.findIndex((m) => m.gainNode);
    if (evictIdx < 0 && critical && this._voiceMeta.length > 0) evictIdx = 0;
    if (evictIdx < 0) return false;
    const [stolen] = this._voiceMeta.splice(evictIdx, 1);
    if (evictIdx < this.voiceEndTimes.length) {
      this.voiceEndTimes.splice(evictIdx, 1);
    }
    if (stolen?.gainNode) {
      const g = stolen.gainNode.gain;
      if (g?.linearRampToValueAtTime) {
        g.cancelScheduledValues?.(now);
        g.setValueAtTime?.(g.value, now);
        g.linearRampToValueAtTime(0, now + 0.012);
        const timer = setTimeout(() => disconnectSafe(stolen.gainNode), 25);
        timer?.unref?.();
      } else {
        g?.setValueAtTime?.(0, now);
        disconnectSafe(stolen.gainNode);
      }
      this.stolenVoices++;
    }
    this.droppedVoices++;
    return true;
  }

  _sfxOut() {
    return this._currentVoiceBus || this._currentVoiceDest || this.sfxGain;
  }

  _canSpawnVoice(critical = false) {
    this._currentVoiceBus = null;
    this._currentVoiceDest = null;
    this._pendingVoiceCritical = Boolean(critical);
    if (!this.ctx) return false;
    if (this.ctx.state && this.ctx.state !== 'running') {
      if (!this.muted) this.ctx.resume?.().catch(() => {});
      return false;
    }
    const now = this.ctx.currentTime;
    this._pruneVoices(now);
    const cap = this.settings.audioMaxVoices ?? 32;
    if (this.voiceEndTimes.length >= cap) {
      if (this._tryStealOldestVoice(now, Boolean(critical))) return true;
      this.droppedVoices++;
      return false;
    }
    return true;
  }

  _trackVoice(stopTime, dest = this.sfxGain) {
    if (!this.ctx) return;
    this._pruneVoices(this.ctx.currentTime);
    const cap = this.settings.audioMaxVoices ?? 32;
    const stealThreshold = Math.floor(cap * VOICE_BUS_STEAL_THRESHOLD_RATIO);
    const needBus = this.voiceEndTimes.length >= stealThreshold;
    const bus = needBus && this.ctx.createGain ? this.ctx.createGain() : null;
    if (bus && dest) bus.connect?.(dest);
    this._currentVoiceBus = bus;
    this._currentVoiceDest = dest;
    this.voiceEndTimes.push(stopTime);
    this._voiceMeta.push({
      endAt: stopTime,
      critical: this._pendingVoiceCritical,
      gainNode: bus,
    });
    if (this.voiceEndTimes.length > this.peakVoices) {
      this.peakVoices = this.voiceEndTimes.length;
    }
  }

  _measurePrebakedBytes() {
    const pre = this._prebaked;
    if (!pre) return 0;
    let total = 0;
    if (pre.noise) total += pre.noise.byteLength;
    if (pre.crackle) total += pre.crackle.byteLength;
    if (pre.snareMain) total += pre.snareMain.byteLength;
    if (pre.snareGhost) total += pre.snareGhost.byteLength;
    if (pre.lasers?.plasma) {
      for (let i = 0; i < pre.lasers.plasma.length; i++) total += pre.lasers.plasma[i]?.byteLength || 0;
    }
    if (pre.lasers?.square) total += pre.lasers.square.byteLength;
    if (pre.irChannels) {
      for (let i = 0; i < pre.irChannels.length; i++) total += pre.irChannels[i]?.byteLength || 0;
    }
    return total;
  }

  _measurePcmBufferBytes() {
    const bufs = [
      this.noiseBuffer,
      this.crackleBuffer,
      this.snareMainBuf,
      this.snareGhostBuf,
      ...(this.laserPlasmaBufs || []),
      this.laserSquareBuf,
      this.convolver?.buffer,
    ];
    let total = 0;
    for (let i = 0; i < bufs.length; i++) {
      const b = bufs[i];
      if (b && b.length) total += b.length * (b.numberOfChannels || 1) * 4;
    }
    return total;
  }

  getStats() {
    const prebakedBytes = this._measurePrebakedBytes();
    const pcmBufferBytes = this._measurePcmBufferBytes();
    if (!this.ctx) {
      return {
        state: 'uninit',
        sampleRate: 0,
        latencyMs: 0,
        activeVoices: 0,
        maxVoices: this.settings.audioMaxVoices ?? 32,
        peakVoices: this.peakVoices,
        droppedVoices: this.droppedVoices,
        stolenVoices: this.stolenVoices,
        activeBgmVoices: 0,
        peakBgmVoices: this.peakBgmVoices,
        droppedBgmVoices: this.droppedBgmVoices,
        stolenBgmVoices: this.stolenBgmVoices,
        engineGraphActive: false,
        pcmBufferBytes,
        prebakedBytes,
        convolverConnected: false,
        graphPreset: this._graphPreset,
        level2ScoresLoaded: this._level2ScoresLoaded,
        audioDeviceChanges: this.audioDeviceChanges,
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
      stolenVoices: this.stolenVoices,
      activeBgmVoices: this.bgmVoiceEndTimes.length,
      peakBgmVoices: this.peakBgmVoices,
      droppedBgmVoices: this.droppedBgmVoices,
      stolenBgmVoices: this.stolenBgmVoices,
      lateSkippedBgmNotes: this.lateSkippedBgmNotes,
      engineGraphActive: Boolean(this._engineRunning),
      pcmBufferBytes,
      prebakedBytes,
      convolverConnected: Boolean(this.convolverConnected),
      graphPreset: this._graphPreset,
      level2ScoresLoaded: this._level2ScoresLoaded,
      audioDeviceChanges: this.audioDeviceChanges,
      duckActive: now < this.duckUntil,
    };
  }

  _duckMix(factor = 0.42, holdSec = 0.14, relSec = 0.35) {
    if (!this.ctx || !this.bgmDuckGain || this.settings.audioDucking === false) return;
    const t = this.ctx.currentTime;
    const endAt = t + holdSec + relSec;
    this.duckUntil = Math.max(this.duckUntil, endAt);
    const g = this.bgmDuckGain.gain;
    if (g.cancelAndHoldAtTime) {
      g.cancelAndHoldAtTime(t);
    } else {
      g.cancelScheduledValues?.(t);
      g.setValueAtTime(clamp(g.value, 0.12, 1.0), t);
    }
    g.linearRampToValueAtTime(clamp(factor, 0.15, 1.0), t + 0.015);
    g.exponentialRampToValueAtTime(1.0, endAt);
    if (this.engineGain) {
      setParamTargetSafe(this.engineGain.gain, 0.008, t, 0.02);
      this._lastDucked = true;
    }
  }

  /**
   * Psychoacoustic 3D spatial sink:
   * - Inverse-square + near-field presence curve
   * - ISO-inspired distance air absorption LPF + azimuthal pinna high-frequency shadowing
   * - Distance-scaled wet Reverb & Early-Reflection slapback send
   */
  _createSpatialSink(panX = 0, dist = 0) {
    const spatialOn = this.settings.audioSpatial !== false && this.settings.preset !== 'MOBILE';
    const d = spatialOn ? Math.max(0, dist) : 0;
    const clampedPan = clamp(panX, -0.92, 0.92);
    const atten = d > 0 ? clamp(1 / (1 + d * 0.014 + d * d * 0.0001), 0.12, 1.0) : 1.0;

    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clampedPan;
    pan.connect(this._sfxOut());

    if (!spatialOn || (d <= 0.5 && Math.abs(clampedPan) < 0.15)) {
      return { sink: pan, rootOut: pan, wetOut: null, atten };
    }

    // Azimuthal pinna shadowing + distance air absorption
    const pinnaShadow = 1 - Math.abs(clampedPan) * 0.22;
    const airFreq = clamp((18000 * pinnaShadow) / (1 + d * 0.048), 980, 18000);
    const airLpf = this._createFilter(1);
    airLpf.type = 'lowpass';
    airLpf.frequency.value = airFreq;
    airLpf.Q.value = 0.75;

    const distGain = this.ctx.createGain();
    distGain.gain.value = atten;

    airLpf.connect(distGain);
    distGain.connect(pan);

    let wet = null;
    if (this.reverbSend && d > 5) {
      wet = this.ctx.createGain();
      wet.gain.value = clamp((d - 5) * 0.007, 0, 0.58);
      distGain.connect(wet);
      wet.connect(this.reverbSend);
      if (this.delaySend && d > 18) wet.connect(this.delaySend);
    }
    return { sink: airLpf, rootOut: pan, wetOut: wet, atten };
  }

  _playTransient(dest, t, freq, q, gainAmt, dur = 0.014, autoDiscNode = null, autoDiscExtra = null) {
    if (!this.noiseBuffer) return null;
    const ns = this.ctx.createBufferSource();
    ns.buffer = this.noiseBuffer;
    const bp = this._createFilter(1);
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
    if (this._inBgmSchedule) this._trackBgmGain(g, t + dur + 0.01);
    startNoiseWithRandomOffset(ns, t, dur + 0.01);
    ns.stop(t + dur + 0.01);
    return ns;
  }

  _playCrackleLayer(dest, t, delay, gainAmt, dur, rate = 1.0) {
    const buf = this.crackleBuffer || this.noiseBuffer;
    if (!buf) return;
    const st = t + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    if (src.playbackRate) src.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, st);
    g.gain.linearRampToValueAtTime(gainAmt, st + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, st + dur);
    src.connect(g);
    g.connect(dest);
    bindEndedDisconnect(src, g);
    startNoiseWithRandomOffset(src, st, (dur + 0.015) * Math.max(1, rate));
    src.stop(st + dur + 0.015);
  }

  _playSubPunch(t, startHz, endHz, gainAmt, dur) {
    if (!this.subGain) return;
    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(startHz, t);
    sub.frequency.exponentialRampToValueAtTime(Math.max(38, endHz), t + dur * 0.85);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(0.001, t);
    sg.gain.linearRampToValueAtTime(gainAmt, t + 0.006);
    sg.gain.exponentialRampToValueAtTime(0.001, t + dur);
    sub.connect(sg);
    sg.connect(this.subGain);
    bindEndedDisconnect(sub, sg);
    sub.start(t);
    sub.stop(t + dur + 0.02);
  }

  _playModalHit(dest, t, freqs, gainAmt, dur, rootOut = null, wetOut = null) {
    const jit = 0.95 + Math.random() * 0.1;
    freqs.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f * jit, t);
      osc.frequency.exponentialRampToValueAtTime(f * jit * (idx === 0 ? 0.58 : 0.74), t + dur);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(gainAmt / (1 + idx * 0.75), t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur / (1 + idx * 0.32));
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
    if (this._engineRunning && !this._engineIdleTimer) {
      this._engineIdleTimer = setTimeout(() => {
        this._engineIdleTimer = null;
        this._stopEngineSources();
      }, ENGINE_IDLE_STOP_DELAY_MS);
      this._engineIdleTimer?.unref?.();
    }
  }

  setPauseDuck(active) {
    const gainParam = this.bgmDuckGain?.gain;
    if (!this.ctx || !gainParam) return false;
    const now = this.ctx.currentTime || 0;
    const isPaused = Boolean(active);
    setParamTargetSafe(gainParam, isPaused ? 0.3 : 1.0, now, isPaused ? 0.14 : 0.12);
    if (isPaused) {
      this.flushBgmVoices({ keepMuted: this._fastForwardMuted || this._silentSeek });
      this._bgmResyncPending = true;
    } else {
      this._bgmResyncPending = true;
    }
    return true;
  }

  _trackBgmGain(gainNode, endAt) {
    if (!gainNode) return;
    this._bgmActiveGains.push({ gainNode, endAt, priority: this._currentBgmPriority });
  }

  _tryStealBgmVoice(now, incomingPriority) {
    let victimIdx = -1;
    let lowestPrio = Infinity;
    let soonestEnd = Infinity;
    for (let i = 0; i < this._bgmActiveGains.length; i++) {
      const entry = this._bgmActiveGains[i];
      if (!entry?.gainNode || entry.endAt <= now) continue;
      const prio = entry.priority ?? 1;
      if (prio > incomingPriority) continue;
      if (prio < lowestPrio || (prio === lowestPrio && entry.endAt < soonestEnd)) {
        lowestPrio = prio;
        soonestEnd = entry.endAt;
        victimIdx = i;
      }
    }
    if (victimIdx < 0) return false;
    const [victim] = this._bgmActiveGains.splice(victimIdx, 1);
    this._silenceBgmGain(victim.gainNode, now, BGM_STEAL_FADE_SEC, now + BGM_STEAL_FADE_SEC);
    if (this.bgmVoiceEndTimes.length > 0) {
      let endIdx = 0;
      for (let i = 1; i < this.bgmVoiceEndTimes.length; i++) {
        if (this.bgmVoiceEndTimes[i] < this.bgmVoiceEndTimes[endIdx]) endIdx = i;
      }
      this.bgmVoiceEndTimes.splice(endIdx, 1);
    }
    this.stolenBgmVoices++;
    return true;
  }

  _pruneBgmActiveGains(now) {
    let write = 0;
    for (let i = 0; i < this._bgmActiveGains.length; i++) {
      const entry = this._bgmActiveGains[i];
      if (entry.endAt > now) this._bgmActiveGains[write++] = entry;
    }
    this._bgmActiveGains.length = write;
  }

  _setBgmSyncGate(target, rampSec = BGM_FLUSH_FADE_SEC) {
    const g = this.bgmSyncGain?.gain;
    if (!this.ctx || !g) return;
    const now = this.ctx.currentTime || 0;
    g.cancelScheduledValues?.(now);
    g.setValueAtTime?.(g.value, now);
    if (rampSec > 0 && g.linearRampToValueAtTime) g.linearRampToValueAtTime(target, now + rampSec);
    else g.setValueAtTime?.(target, now);
  }

  _silenceBgmGain(gainNode, now, fade, stopAt, pendingDisconnects = null) {
    const param = gainNode.gain;
    if (param) {
      param.cancelScheduledValues?.(now);
      param.setValueAtTime?.(param.value, now);
      if (fade > 0 && param.linearRampToValueAtTime) param.linearRampToValueAtTime(0.0001, stopAt);
      else param.setValueAtTime?.(0, stopAt);
    }
    if (fade > 0) {
      if (pendingDisconnects) {
        pendingDisconnects.push(gainNode);
      } else {
        const timer = setTimeout(() => disconnectSafe(gainNode), Math.ceil(fade * 1000) + 18);
        timer?.unref?.();
      }
    } else {
      disconnectSafe(gainNode);
    }
  }

  /** Smoothly silences & detaches all currently active/scheduled BGM note envelopes (zero clicks). */
  flushBgmVoices({ keepMuted = false, fadeSec = BGM_FLUSH_FADE_SEC } = {}) {
    if (!this.ctx) {
      this._bgmActiveGains.length = 0;
      this.bgmVoiceEndTimes.length = 0;
      return 0;
    }
    const now = this.ctx.currentTime || 0;
    const fade = Math.max(0, fadeSec);
    const stopAt = now + fade;
    const pendingDisconnects = fade > 0 ? [] : null;
    let flushed = 0;
    for (let i = 0; i < this._bgmActiveGains.length; i++) {
      const { gainNode, endAt } = this._bgmActiveGains[i];
      if (!gainNode || endAt <= now) continue;
      this._silenceBgmGain(gainNode, now, fade, stopAt, pendingDisconnects);
      flushed++;
    }
    this._bgmActiveGains.length = 0;
    this.bgmVoiceEndTimes.length = 0;
    if (pendingDisconnects && pendingDisconnects.length > 0) {
      const timer = setTimeout(
        () => {
          for (let i = 0; i < pendingDisconnects.length; i++) disconnectSafe(pendingDisconnects[i]);
        },
        Math.ceil(fade * 1000) + 18
      );
      timer?.unref?.();
    }
    this._setBgmSyncGate(keepMuted ? 0 : 1.0, fade > 0 ? fade : 0);
    return flushed;
  }

  /** Updates simulation playback speed (`0.5x`, `1x`, `2x` audible; `> 2x` e.g. `4x` muted & flushed cleanly). */
  setSimSpeed(speedMul = 1) {
    const raw = Number(speedMul);
    const next = Number.isFinite(raw) ? clamp(raw, 0.05, 8) : 1;
    const prev = this._simSpeed;
    const wantFfMute = next > BGM_FF_MUTE_SPEED;
    const changed = Math.abs(next - prev) > 1e-4;
    this._simSpeed = next;
    if (wantFfMute && !this._fastForwardMuted) {
      this._fastForwardMuted = true;
      this.silenceEngine();
      this.flushBgmVoices({ keepMuted: true });
      this._bgmResyncPending = true;
    } else if (!wantFfMute && this._fastForwardMuted) {
      this._fastForwardMuted = false;
      this._bgmResyncPending = true;
      if (!this._silentSeek) this._setBgmSyncGate(1.0, 0.02);
    } else if (changed && !wantFfMute) {
      this._bgmResyncPending = true;
    }
    return next;
  }

  /** Suppresses WebAudio output during silent fast-forward seeks while keeping `_bgmLogical` exact. */
  setSilentSeek(active) {
    const next = Boolean(active);
    if (next === this._silentSeek) return next;
    this._silentSeek = next;
    if (next) {
      this.silenceEngine();
      this.flushBgmVoices({ keepMuted: true, fadeSec: 0 });
      this._bgmResyncPending = true;
    } else {
      this._bgmResyncPending = true;
      if (!this._fastForwardMuted) this._setBgmSyncGate(1.0, 0.02);
    }
    return next;
  }

  /** Requests an immediate cursor/anchor resync on the next synced `updateBGM` tick (or now if running). */
  resyncBgm(simTimeSec = null) {
    this._bgmResyncPending = true;
    if (Number.isFinite(simTimeSec) && this._bgmLogical?.playing && this._bgmLogical.trackKey) {
      this._updateLogicalBgm(true, this._bgmLogical.isBoss, this._bgmLogical.level, simTimeSec);
    }
    if (this.ctx && !this._silentSeek && !this._fastForwardMuted) {
      this.flushBgmVoices({ keepMuted: false });
    }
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

  _setGainWithResumeRamp(gainParam, target, t, timeConstant, resumed) {
    if (resumed && gainParam?.linearRampToValueAtTime && t > 0) {
      gainParam.cancelScheduledValues?.(t);
      gainParam.setValueAtTime?.(0.0, t);
      gainParam.linearRampToValueAtTime(target, t + ENGINE_RESUME_RAMP_SEC);
      return;
    }
    setParamTargetSafe(gainParam, target, t, timeConstant);
  }

  _applyEngineVoiceParams(pitch, ratio, targetEng, paused, t, resumed = false) {
    if (!this.engineOsc) return;
    setParamTargetSafe(this.engineOsc.frequency, pitch, t, 0.07);
    if (this.engineOsc2) setParamTargetSafe(this.engineOsc2.frequency, pitch * 1.008, t, 0.07);
    if (this.engineSub) setParamTargetSafe(this.engineSub.frequency, pitch * 0.5, t, 0.07);
    if (this.engineFilter) setParamTargetSafe(this.engineFilter.frequency, 190 + ratio * 480, t, 0.07);
    if (this.engineLfo) setParamTargetSafe(this.engineLfo.frequency, 4.8 + ratio * 4.5, t, 0.1);
    this._setGainWithResumeRamp(this.engineGain.gain, targetEng, t, 0.07, resumed);
    if (this.jetFilter && this.jetGain) {
      setParamTargetSafe(this.jetFilter.frequency, 280 + ratio * 1350, t, 0.08);
      const targetJet = paused ? 0.002 : 0.022 + ratio * 0.068;
      this._setGainWithResumeRamp(this.jetGain.gain, targetJet, t, 0.08, resumed);
    }
  }

  setThrust(boostAmt, paused) {
    if (!this.ctx || !this.engineGain) return;
    if (this.ctx.state && this.ctx.state !== 'running') return;
    this.burstHeat = Math.max(0, this.burstHeat - 0.015);
    if (paused && !this._engineRunning) return;
    if (this._engineIdleTimer) {
      clearTimeout(this._engineIdleTimer);
      this._engineIdleTimer = null;
    }
    let resumed = false;
    if (!this._engineRunning) {
      this._startEngineSources();
      resumed = true;
    }
    if (!this.engineOsc) return;
    const t = this.ctx.currentTime;
    const ducked = t < this.duckUntil;
    if (!resumed && this._isThrustUnchanged(boostAmt, paused, ducked, t)) return;
    this._lastBoostAmt = boostAmt;
    this._lastPaused = paused;
    this._lastDucked = ducked;
    this._lastThrustAt = t;

    const ratio = clamp((boostAmt + 0.4) / 1.4, 0, 1.15);
    const pitch = 72 + ratio * 76;
    const targetEng = ducked ? 0.01 : paused ? 0.003 : 0.032 + ratio * 0.038;
    this._applyEngineVoiceParams(pitch, ratio, targetEng, paused, t, resumed);
  }

  playBoost() {
    if (!this.ctx || this.muted || !this.noiseBuffer || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.36);
    this._playSubPunch(t, 145, 46, 0.36, 0.28);
    this._playTransient(this._sfxOut(), t, 2200, 1.6, 0.2, 0.016);

    const ns = this.ctx.createBufferSource();
    ns.buffer = this.noiseBuffer;
    const bp = this._createFilter(1);
    bp.type = 'bandpass';
    bp.Q.value = 1.8;
    bp.frequency.setValueAtTime(220, t);
    bp.frequency.exponentialRampToValueAtTime(2800, t + 0.28);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.01, t);
    ng.gain.linearRampToValueAtTime(0.24, t + 0.045);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    ns.connect(bp);
    bp.connect(ng);
    ng.connect(this._sfxOut());
    bindEndedDisconnect(ns, ng);
    startNoiseWithRandomOffset(ns, t, 0.36);
    ns.stop(t + 0.36);
  }

  playBrake() {
    if (!this.ctx || this.muted || !this.noiseBuffer || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.26);
    this._playTransient(this._sfxOut(), t, 1400, 2.2, 0.12, 0.014);
    const ns = this.ctx.createBufferSource();
    ns.buffer = this.noiseBuffer;
    const hp = this._createFilter(1);
    hp.type = 'bandpass';
    hp.Q.value = 2.1;
    hp.frequency.setValueAtTime(2400, t);
    hp.frequency.exponentialRampToValueAtTime(360, t + 0.23);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.19, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    ns.connect(hp);
    hp.connect(ng);
    ng.connect(this._sfxOut());
    bindEndedDisconnect(ns, ng);
    startNoiseWithRandomOffset(ns, t, 0.26);
    ns.stop(t + 0.26);
  }

  _playPrebakedLaserBolt(
    t,
    delay,
    panX,
    panOffset,
    baseFreq,
    usePlasmaWave,
    gainScale,
    vIdx,
    pitchJit,
    heatShift
  ) {
    const buf = usePlasmaWave
      ? this.laserPlasmaBufs?.[vIdx % this.laserPlasmaBufs.length]
      : this.laserSquareBuf || this.laserPlasmaBufs?.[0];
    if (!buf) return false;
    const st = t + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const rate = (baseFreq / LASER_PREBAKED_SPEC.baseHz) * pitchJit * heatShift;
    if (src.playbackRate) src.playbackRate.value = clamp(rate, 0.45, 2.2);
    const gain = this.ctx.createGain();
    gain.gain.value = gainScale;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = clamp(panX * 0.55 + panOffset, -0.88, 0.88);
    src.connect(gain);
    gain.connect(panner);
    panner.connect(this._sfxOut());
    bindEndedDisconnect(src, panner, gain);
    src.start(st);
    src.stop(st + LASER_PREBAKED_SPEC.durSec / Math.max(0.5, rate) + 0.01);
    return true;
  }

  _playLiveLaserBolt(t, delay, panX, panOffset, baseFreq, usePlasmaWave, gainScale, pitchJit, heatShift) {
    const st = t + delay;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = clamp(panX * 0.55 + panOffset, -0.88, 0.88);
    panner.connect(this._sfxOut());

    const osc = this.ctx.createOscillator();
    if (usePlasmaWave) applyWave(osc, this.waves?.plasma, 'sawtooth');
    else osc.type = 'square';
    osc.frequency.setValueAtTime(baseFreq * 1.55 * pitchJit * heatShift, st);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.52 * pitchJit, st + 0.028);
    osc.frequency.exponentialRampToValueAtTime(155 * pitchJit, st + 0.115);

    const filtJit = 0.93 + Math.random() * 0.14;
    const filt = this._createFilter(1);
    filt.type = 'lowpass';
    filt.Q.value = Math.min(4.4, 2.9 + this.burstHeat * 0.15);
    filt.frequency.setValueAtTime(clamp(5200 * pitchJit * filtJit, 500, 15000), st);
    filt.frequency.exponentialRampToValueAtTime(480, st + 0.115);

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.001, st);
    env.gain.linearRampToValueAtTime(0.21 * gainScale, st + 0.0025);
    env.gain.exponentialRampToValueAtTime(0.001, st + 0.125);

    osc.connect(filt);
    filt.connect(env);
    env.connect(panner);
    bindEndedDisconnect(osc, panner);
    osc.start(st);
    osc.stop(st + 0.13);
  }

  playLaser(tier, panX = 0) {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.14);
    const vIdx = this.laserRR++ % 4;
    const pitchJit = [1.0, 1.032, 0.976, 1.015][vIdx];
    const heatShift = 1.0 + Math.min(0.18, this.burstHeat * 0.024);
    this.burstHeat = Math.min(8, this.burstHeat + 1.0);

    const hasPrebaked = Boolean(this.laserPlasmaBufs?.length);
    const fireBolt = (delay, panOffset, baseFreq, usePlasmaWave, gainScale = 1.0, variantOffset = 0) => {
      if (hasPrebaked) {
        this._playPrebakedLaserBolt(
          t,
          delay,
          panX,
          panOffset,
          baseFreq,
          usePlasmaWave,
          gainScale,
          vIdx + variantOffset,
          pitchJit,
          heatShift
        );
        return;
      }
      this._playLiveLaserBolt(t, delay, panX, panOffset, baseFreq, usePlasmaWave, gainScale, pitchJit, heatShift);
    };

    if (!hasPrebaked) {
      this._playSubPunch(t, 210 * pitchJit, 54, 0.22, 0.07);
      this._playTransient(this._sfxOut(), t, 4200 * pitchJit, 2.4, 0.15, 0.01);
    }

    if (tier <= 1) {
      fireBolt(0, 0, 1280, true, 1.0, 0);
    } else if (tier === 2) {
      fireBolt(0, -0.38, 1380, true, 0.85, 0);
      fireBolt(0.011, 0.38, 1380 * 1.24, true, 0.85, 1);
    } else {
      fireBolt(0, -0.44, 1620, true, 0.78, 0);
      fireBolt(0.005, 0.0, 810, false, 0.7, 1);
      fireBolt(0.011, 0.44, 1650, true, 0.78, 2);
    }
  }

  playHit(armored = false, panX = 0, dist = 0) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    if (t - this.lastHitAt < 0.045 || !this._canSpawnVoice(false)) return;
    this.lastHitAt = t;
    this._trackVoice(t + (armored ? 0.11 : 0.08));

    const { sink, rootOut, wetOut } = this._createSpatialSink(panX, dist);
    this._playTransient(sink, t, armored ? 3800 : 2100, 2.1, armored ? 0.18 : 0.13, 0.014);
    if (armored) {
      // Metallic armor plate ricochet modes + spark crackle
      this._playModalHit(sink, t, [1120, 1740, 2680, 3920], 0.15, 0.095, rootOut, wetOut);
    } else {
      // Composite hull sear + structural thud
      this._playModalHit(sink, t, [460, 790, 1320], 0.14, 0.07, rootOut, wetOut);
    }
  }

  playEnemyFire(panX = 0, dist = 0) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    if (t - this.lastEnemyShotAt < 0.09 || !this._canSpawnVoice(false)) return;
    this.lastEnemyShotAt = t;
    this._trackVoice(t + 0.11);

    const { sink, rootOut, wetOut } = this._createSpatialSink(panX, dist);
    const jit = 0.94 + Math.random() * 0.12;
    this._playTransient(sink, t, 2600 * jit, 2.4, 0.08, 0.01);

    const osc = this.ctx.createOscillator();
    applyWave(osc, this.waves?.plasma, 'sawtooth');
    osc.frequency.setValueAtTime(720 * jit, t);
    osc.frequency.exponentialRampToValueAtTime(195 * jit, t + 0.095);
    const lp = this._createFilter(1);
    lp.type = 'lowpass';
    lp.Q.value = 2.2;
    lp.frequency.setValueAtTime(2200 * jit, t);
    lp.frequency.exponentialRampToValueAtTime(620, t + 0.095);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.085, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    osc.connect(lp);
    lp.connect(g);
    g.connect(sink);
    bindEndedDisconnect(osc, rootOut, wetOut);
    osc.start(t);
    osc.stop(t + 0.105);
  }

  playLockChirp() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.12);
    [0, 0.048].forEach((off, i) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      const f = i === 0 ? 1320 : 1980;
      osc.frequency.setValueAtTime(f * 0.96, t + off);
      osc.frequency.exponentialRampToValueAtTime(f, t + off + 0.015);
      g.gain.setValueAtTime(0.17, t + off);
      g.gain.exponentialRampToValueAtTime(0.001, t + off + 0.065);
      osc.connect(g);
      g.connect(this._sfxOut());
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
    applyWave(osc, this.waves?.plasma, 'sawtooth');
    osc.frequency.setValueAtTime(135, t);
    osc.frequency.exponentialRampToValueAtTime(960, t + 1.4);
    const bp = this._createFilter(1);
    bp.type = 'bandpass';
    bp.Q.value = 3.4;
    bp.frequency.setValueAtTime(280, t);
    bp.frequency.exponentialRampToValueAtTime(2600, t + 1.4);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.01, t);
    g.gain.linearRampToValueAtTime(0.24, t + 1.25);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.42);
    osc.connect(bp);
    bp.connect(g);
    g.connect(this._sfxOut());
    bindEndedDisconnect(osc, g);
    osc.start(t);
    osc.stop(t + 1.44);
  }

  playBossBeamFire() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 1.1);
    this._duckMix(0.55, 0.15, 0.35);
    this._playTransient(this._sfxOut(), t, 3100, 1.2, 0.38, 0.025);
    this._playSubPunch(t, 138, 42, 0.52, 1.05);
    this._playCrackleLayer(this._sfxOut(), t, 0.04, 0.22, 0.85, 1.15);

    if (this.noiseBuffer) {
      const ns = this.ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const bp = this._createFilter(1);
      bp.type = 'bandpass';
      bp.Q.value = 1.5;
      bp.frequency.setValueAtTime(2100, t);
      bp.frequency.exponentialRampToValueAtTime(380, t + 1.05);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.32, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 1.08);
      ns.connect(bp);
      bp.connect(ng);
      ng.connect(this._sfxOut());
      bindEndedDisconnect(ns, ng);
      startNoiseWithRandomOffset(ns, t, 1.1);
      ns.stop(t + 1.1);
    }
  }

  playHomingRelease() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.25);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    applyWave(osc, this.waves?.plasma, 'sawtooth');
    osc.frequency.setValueAtTime(480, t);
    osc.frequency.exponentialRampToValueAtTime(1960, t + 0.17);
    const bp = this._createFilter(1);
    bp.type = 'bandpass';
    bp.frequency.value = 1500;
    bp.Q.value = 2.0;
    g.gain.setValueAtTime(0.2, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    osc.connect(bp);
    bp.connect(g);
    g.connect(this._sfxOut());
    bindEndedDisconnect(osc, g);
    osc.start(t);
    osc.stop(t + 0.23);

    if (this.noiseBuffer) {
      const ns = this.ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const hp = this._createFilter(1);
      hp.type = 'bandpass';
      hp.Q.value = 1.8;
      hp.frequency.setValueAtTime(950, t);
      hp.frequency.exponentialRampToValueAtTime(3400, t + 0.22);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.15, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      ns.connect(hp);
      hp.connect(ng);
      ng.connect(this._sfxOut());
      bindEndedDisconnect(ns, ng);
      startNoiseWithRandomOffset(ns, t, 0.25);
      ns.stop(t + 0.25);
    }
  }

  playNovaBomb() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 1.4);
    this._duckMix(0.32, 0.22, 0.55);

    const charge = this.ctx.createOscillator();
    applyWave(charge, this.waves?.plasma, 'sawtooth');
    charge.frequency.setValueAtTime(220, t);
    charge.frequency.exponentialRampToValueAtTime(1820, t + 0.15);
    const cg = this.ctx.createGain();
    cg.gain.setValueAtTime(0.19, t);
    cg.gain.exponentialRampToValueAtTime(0.001, t + 0.17);
    charge.connect(cg);
    cg.connect(this._sfxOut());
    bindEndedDisconnect(charge, cg);
    charge.start(t);
    charge.stop(t + 0.18);

    this._playTransient(this._sfxOut(), t + 0.12, 2800, 1.1, 0.44, 0.026);
    this._playSubPunch(t + 0.12, 148, 40, 0.65, 1.28);
    this._playCrackleLayer(this._sfxOut(), t, 0.16, 0.28, 1.1, 0.92);

    if (this.noiseBuffer) {
      const ns = this.ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const lp = this._createFilter(1);
      lp.type = 'lowpass';
      lp.Q.value = 1.6;
      lp.frequency.setValueAtTime(4200, t + 0.12);
      lp.frequency.exponentialRampToValueAtTime(95, t + 1.35);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.42, t + 0.12);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 1.38);
      ns.connect(lp);
      lp.connect(ng);
      ng.connect(this._sfxOut());
      bindEndedDisconnect(ns, ng);
      startNoiseWithRandomOffset(ns, t + 0.12, 1.28);
      ns.stop(t + 1.4);
    }
  }

  playBarrelRoll() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.42);
    const osc = this.ctx.createOscillator();
    applyWave(osc, this.waves?.turbine, 'sawtooth');
    osc.frequency.setValueAtTime(260, t);
    osc.frequency.exponentialRampToValueAtTime(760, t + 0.16);
    osc.frequency.exponentialRampToValueAtTime(210, t + 0.4);
    const f = this._createFilter(1);
    f.type = 'bandpass';
    f.Q.value = 3.8;
    f.frequency.setValueAtTime(460, t);
    f.frequency.exponentialRampToValueAtTime(2300, t + 0.16);
    f.frequency.exponentialRampToValueAtTime(380, t + 0.4);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.01, t);
    g.gain.linearRampToValueAtTime(0.24, t + 0.045);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.41);
    osc.connect(f);
    f.connect(g);
    g.connect(this._sfxOut());
    bindEndedDisconnect(osc, g);
    osc.start(t);
    osc.stop(t + 0.42);

    if (this.noiseBuffer) {
      const ns = this.ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const bp = this._createFilter(1);
      bp.type = 'bandpass';
      bp.Q.value = 2.4;
      bp.frequency.setValueAtTime(750, t);
      bp.frequency.exponentialRampToValueAtTime(2400, t + 0.18);
      bp.frequency.exponentialRampToValueAtTime(480, t + 0.4);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.12, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
      ns.connect(bp);
      bp.connect(ng);
      ng.connect(this._sfxOut());
      bindEndedDisconnect(ns, ng);
      startNoiseWithRandomOffset(ns, t, 0.41);
      ns.stop(t + 0.41);
    }
  }

  playDeflect() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.16);
    this._playTransient(this._sfxOut(), t, 4200, 2.8, 0.16, 0.014);
    this._playModalHit(this._sfxOut(), t, [2150, 3240, 4680, 6120], 0.21, 0.15);
  }

  playArmorRicochet(panX = 0, dist = 35) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    if (t - (this.lastArmorRicochetAt || -1) < 0.085 || !this._canSpawnVoice(false)) return;
    this.lastArmorRicochetAt = t;
    this._trackVoice(t + 0.075);
    const jitter = 0.92 + (Math.sin(t * 73.1) + 1) * 0.08;
    const { sink, rootOut, wetOut } = this._createSpatialSink(panX, dist);
    this._playTransient(sink, t, 3100 * jitter, 2.6, 0.048, 0.01);
    this._playModalHit(sink, t, [1680 * jitter, 2760 * jitter, 4120 * jitter], 0.055, 0.068, rootOut, wetOut);
  }

  playDopplerFlyby(panX = 0, metallic = true) {
    if (!this.ctx || this.muted || !this.noiseBuffer || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.46);
    const startPan = clamp(panX, -0.92, 0.92);
    const endPan = clamp(-startPan * 0.88, -0.92, 0.92);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filt = this._createFilter(1);
    filt.type = 'bandpass';
    filt.Q.value = 2.4;
    filt.frequency.setValueAtTime(1950, t);
    filt.frequency.exponentialRampToValueAtTime(880, t + 0.16);
    filt.frequency.exponentialRampToValueAtTime(185, t + 0.44);
    const pan = this.ctx.createStereoPanner();
    pan.pan.setValueAtTime(startPan, t);
    pan.pan.linearRampToValueAtTime(endPan, t + 0.44);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.32, t + 0.11);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    src.connect(filt);
    filt.connect(g);
    g.connect(pan);
    pan.connect(this._sfxOut());
    bindEndedDisconnect(src, pan);
    startNoiseWithRandomOffset(src, t, 0.46);
    src.stop(t + 0.46);
    if (metallic) {
      const res = this.ctx.createOscillator();
      applyWave(res, this.waves?.turbine, 'sawtooth');
      res.frequency.setValueAtTime(340, t);
      res.frequency.exponentialRampToValueAtTime(96, t + 0.3);
      const lp = this._createFilter(1);
      lp.type = 'lowpass';
      lp.frequency.value = 1050;
      const rg = this.ctx.createGain();
      rg.gain.setValueAtTime(0.11, t);
      rg.gain.exponentialRampToValueAtTime(0.001, t + 0.31);
      res.connect(lp);
      lp.connect(rg);
      rg.connect(pan);
      bindEndedDisconnect(res, rg);
      res.start(t);
      res.stop(t + 0.32);
    }
  }

  _playExplosionBurst(sink, t, delay, freq, gainAmt, dSec, rootOut = null, wetOut = null) {
    const st = t + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const lp = this._createFilter(1);
    lp.type = 'lowpass';
    lp.Q.value = 1.45;
    lp.frequency.setValueAtTime(freq, st);
    lp.frequency.exponentialRampToValueAtTime(68, st + dSec);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gainAmt, st);
    g.gain.exponentialRampToValueAtTime(0.001, st + dSec);
    src.connect(lp);
    lp.connect(g);
    g.connect(sink);
    if (rootOut) bindEndedDisconnect(src, rootOut, wetOut);
    else bindEndedDisconnect(src, g);
    startNoiseWithRandomOffset(src, st, dSec + 0.02);
    src.stop(st + dSec + 0.02);
  }

  _playExplosionCore(sink, t, tier, atten) {
    const isBoss = tier === 'boss';
    this._playTransient(sink, t, isBoss ? 2400 : 2050, 1.1, tier === 'small' ? 0.28 : 0.44, 0.022);
    const subGain = (isBoss ? 0.58 : tier === 'medium' ? 0.4 : 0.25) * Math.max(0.35, atten);
    this._playSubPunch(t, isBoss ? 132 : 144, 42, subGain, isBoss ? 1.18 : 0.36);
    if (tier !== 'small') {
      this._playCrackleLayer(sink, t, 0.03, isBoss ? 0.28 : 0.16, isBoss ? 0.85 : 0.38, isBoss ? 0.9 : 1.15);
    }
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
      tier === 'boss' ? 1450 : 1750,
      tier === 'boss' ? 0.48 : 0.32,
      dur,
      rootOut,
      wetOut
    );
    if (tier !== 'small') {
      this._playExplosionBurst(sink, t, 0.07, 2300, 0.24, 0.28);
      this._playExplosionBurst(sink, t, 0.17, 1750, 0.2, 0.34);
    }
    if (tier === 'boss') {
      this._playExplosionBurst(sink, t, 0.32, 1950, 0.24, 0.46);
      this._playExplosionBurst(sink, t, 0.55, 1400, 0.22, 0.56);
    }
  }

  playWaterSplash(panX = 0, dist = 0, scale = 1.0) {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    if (t - (this.lastSplashAt || -10) < 0.08 || !this._canSpawnVoice(false)) return;
    this.lastSplashAt = t;
    const sc = clamp(scale || 1.0, 0.5, 3.0);
    const dur = clamp(0.42 + sc * 0.16, 0.44, 0.88);
    this._trackVoice(t + dur);

    const { sink, rootOut, wetOut, atten } = this._createSpatialSink(panX, dist);
    this._playSubPunch(t, 96, 42, clamp(0.22 * sc, 0.12, 0.4) * Math.max(0.35, atten), 0.22);
    this._playTransient(sink, t, 1850, 1.35, clamp(0.2 * sc, 0.11, 0.34), 0.022);

    const ns = this.ctx.createBufferSource();
    ns.buffer = this.noiseBuffer;
    const bp = this._createFilter(1);
    bp.type = 'bandpass';
    bp.Q.value = 1.25;
    bp.frequency.setValueAtTime(1450, t);
    bp.frequency.exponentialRampToValueAtTime(260, t + dur * 0.92);

    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, t);
    ng.gain.linearRampToValueAtTime(clamp(0.24 * sc, 0.12, 0.38), t + 0.028);
    ng.gain.exponentialRampToValueAtTime(0.001, t + dur);

    ns.connect(bp);
    bp.connect(ng);
    ng.connect(sink);
    bindEndedDisconnect(ns, rootOut, wetOut);
    startNoiseWithRandomOffset(ns, t, dur + 0.02);
    ns.stop(t + dur + 0.02);
  }

  playRingChime(isUpgrade = false) {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    const notes = isUpgrade ? [523.25, 659.25, 783.99, 1046.5, 1318.5] : [587.33, 880, 1174.66];
    this._trackVoice(t + notes.length * 0.048 + 0.26);
    notes.forEach((freq, i) => {
      const st = t + i * 0.048;
      const osc = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc2.type = 'sine';
      osc.frequency.setValueAtTime(freq, st);
      osc2.frequency.setValueAtTime(freq * 2.002, st);
      g.gain.setValueAtTime(0.001, st);
      g.gain.linearRampToValueAtTime(0.16, st + 0.005);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.24);
      osc.connect(g);
      osc2.connect(g);
      g.connect(this._sfxOut());
      bindEndedDisconnect(osc, g);
      osc.start(st);
      osc2.start(st);
      osc.stop(st + 0.25);
      osc2.stop(st + 0.25);
    });
  }

  playDamage() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.28);
    this._playSubPunch(t, 150, 44, 0.38, 0.24);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    applyWave(osc, this.waves?.plasma, 'sawtooth');
    osc.frequency.setValueAtTime(220, t);
    osc.frequency.linearRampToValueAtTime(74, t + 0.24);
    const lp = this._createFilter(1);
    lp.type = 'lowpass';
    lp.frequency.value = 960;
    g.gain.setValueAtTime(0.28, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
    osc.connect(lp);
    lp.connect(g);
    g.connect(this._sfxOut());
    bindEndedDisconnect(osc, g);
    osc.start(t);
    osc.stop(t + 0.27);

    if (this.noiseBuffer) {
      const ns = this.ctx.createBufferSource();
      ns.buffer = this.noiseBuffer;
      const bp = this._createFilter(1);
      bp.type = 'bandpass';
      bp.frequency.value = 1150;
      bp.Q.value = 1.4;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.22, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      ns.connect(bp);
      bp.connect(ng);
      ng.connect(this._sfxOut());
      bindEndedDisconnect(ns, ng);
      startNoiseWithRandomOffset(ns, t, 0.17);
      ns.stop(t + 0.17);
    }
  }

  _playShearNoise(sink, t, dur, heavy, rootOut = null, wetOut = null) {
    if (!this.noiseBuffer) return;
    const ns = this.ctx.createBufferSource();
    ns.buffer = this.noiseBuffer;
    const bp = this._createFilter(1);
    bp.type = 'bandpass';
    bp.Q.value = 2.1;
    bp.frequency.setValueAtTime(heavy ? 2400 : 3100, t);
    bp.frequency.exponentialRampToValueAtTime(380, t + dur * 0.85);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(heavy ? 0.26 : 0.18, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + dur * 0.9);
    ns.connect(bp);
    bp.connect(ng);
    ng.connect(sink);
    bindEndedDisconnect(ns, rootOut || ng, wetOut);
    startNoiseWithRandomOffset(ns, t, dur);
    ns.stop(t + dur);
  }

  playPartShear(panX = 0, heavy = false) {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    const cfg = heavy
      ? {
          dur: 0.54,
          trFreq: 2900,
          trGain: 0.32,
          subF: 132,
          subG: 0.44,
          subD: 0.34,
          modes: [520, 890, 1480, 2320],
          mG: 0.22,
          mD: 0.32,
          crG: 0.2,
          crD: 0.42,
        }
      : {
          dur: 0.36,
          trFreq: 3600,
          trGain: 0.24,
          subF: 162,
          subG: 0.28,
          subD: 0.22,
          modes: [780, 1340, 2180],
          mG: 0.16,
          mD: 0.22,
          crG: 0.13,
          crD: 0.26,
        };
    this._trackVoice(t + cfg.dur);
    if (heavy) this._duckMix(0.72, 0.06, 0.18);

    const { sink, rootOut, wetOut } = this._createSpatialSink(panX, 6);
    const modalDisconnects = !this.noiseBuffer;
    this._playTransient(sink, t, cfg.trFreq, 1.8, cfg.trGain, 0.022);
    this._playSubPunch(t, cfg.subF, 40, cfg.subG, cfg.subD);
    this._playModalHit(
      sink,
      t,
      cfg.modes,
      cfg.mG,
      cfg.mD,
      modalDisconnects ? rootOut : null,
      modalDisconnects ? wetOut : null
    );
    this._playCrackleLayer(sink, t, 0.02, cfg.crG, cfg.crD, 1.25);
    this._playShearNoise(sink, t, cfg.dur, heavy, rootOut, wetOut);
  }

  playPartRepair() {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.36);

    [0, 0.07].forEach((off, i) => {
      const st = t + off;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      const f0 = i === 0 ? 340 : 510;
      osc.frequency.setValueAtTime(f0, st);
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.95, st + 0.065);
      const bp = this._createFilter(1);
      bp.type = 'bandpass';
      bp.frequency.value = 1450;
      bp.Q.value = 2.0;
      g.gain.setValueAtTime(0.001, st);
      g.gain.linearRampToValueAtTime(0.14, st + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.075);
      osc.connect(bp);
      bp.connect(g);
      g.connect(this._sfxOut());
      bindEndedDisconnect(osc, g);
      osc.start(st);
      osc.stop(st + 0.08);
    });

    this._playTransient(this._sfxOut(), t + 0.14, 3200, 2.5, 0.14, 0.015);
    [659.25, 987.77, 1318.5].forEach((freq, i) => {
      const st = t + 0.14 + i * 0.042;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, st);
      g.gain.setValueAtTime(0.001, st);
      g.gain.linearRampToValueAtTime(0.13, st + 0.006);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.14);
      osc.connect(g);
      g.connect(this._sfxOut());
      bindEndedDisconnect(osc, g);
      osc.start(st);
      osc.stop(st + 0.15);
    });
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
      g.connect(this._sfxOut());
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
    g.connect(this._sfxOut());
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
      [-0.0025, 0.0025].forEach((det) => {
        const osc = this.ctx.createOscillator();
        applyWave(osc, this.waves?.trumpet, 'sawtooth');
        osc.frequency.setValueAtTime(freq * (1 + det), st);
        const lp = this._createFilter(1);
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(850, st);
        lp.frequency.linearRampToValueAtTime(3200, st + 0.035);
        lp.frequency.exponentialRampToValueAtTime(1350, st + d);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.001, st);
        g.gain.linearRampToValueAtTime(0.11, st + 0.022);
        g.gain.exponentialRampToValueAtTime(0.001, st + d);
        osc.connect(lp);
        lp.connect(g);
        g.connect(this._sfxOut());
        bindEndedDisconnect(osc, g);
        osc.start(st);
        osc.stop(st + d + 0.02);
      });
    });
  }

  playCommsChirp(speaker = 'FOX') {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.26, this.commsGain);
    const commsOut = this._currentVoiceBus || this.commsGain;
    if (this.noiseBuffer) {
      const sq = this.ctx.createBufferSource();
      sq.buffer = this.noiseBuffer;
      const sg = this.ctx.createGain();
      sg.gain.setValueAtTime(0.15, t);
      sg.gain.exponentialRampToValueAtTime(0.001, t + 0.032);
      sq.connect(sg);
      sg.connect(commsOut);
      bindEndedDisconnect(sq, sg);
      startNoiseWithRandomOffset(sq, t, 0.038);
      sq.stop(t + 0.038);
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
      applyWave(osc, this.waves?.violin, 'sawtooth');
      osc.frequency.setValueAtTime(p.f0 * mul, st);
      const bp1 = this._createFilter(1);
      bp1.type = 'bandpass';
      bp1.frequency.value = p.f1;
      bp1.Q.value = 4.2;
      const bp2 = this._createFilter(1);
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
      g.connect(commsOut);
      bindEndedDisconnect(osc, g);
      osc.start(st);
      osc.stop(st + 0.055);
    });
  }

  playVoiceBleep(pitchBase = 340) {
    if (!this.ctx || this.muted || !this._canSpawnVoice(false)) return;
    const t = this.ctx.currentTime;
    this._trackVoice(t + 0.055, this.commsGain);
    const commsOut = this._currentVoiceBus || this.commsGain;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    applyWave(osc, this.waves?.violin, 'sawtooth');
    const f = pitchBase * 0.62 + (Math.random() - 0.5) * 90;
    osc.frequency.setValueAtTime(f, t);
    osc.frequency.setValueAtTime(f * 1.16, t + 0.022);
    const bp = this._createFilter(1);
    bp.type = 'bandpass';
    bp.frequency.value = 1100 + (Math.random() - 0.5) * 450;
    bp.Q.value = 2.8;
    g.gain.setValueAtTime(0.055, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.048);
    osc.connect(bp);
    bp.connect(g);
    g.connect(commsOut);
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

  /**
   * Plays pre-baked 4-layer orchestral/military snare buffer (2 nodes per hit instead of 5).
   */
  _scheduleBgmSnare(dest, t, vel, isGhost) {
    const buf = isGhost ? this.snareGhostBuf : this.snareMainBuf;
    if (!buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    if (src.playbackRate) src.playbackRate.value = 0.986 + Math.random() * 0.028;
    const g = this.ctx.createGain();
    const dur = isGhost ? 0.092 : 0.14;
    g.gain.setValueAtTime(Math.max(0.002, (isGhost ? 0.16 : 0.24) * vel), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(g);
    g.connect(dest);
    bindEndedDisconnect(src, g);
    this._trackBgmGain(g, t + dur + 0.01);
    src.start(t);
    src.stop(t + dur + 0.01);
  }

  _createSustainedVibrato(t, durSec, hz, depthRatio) {
    if (this.settings.preset === 'MOBILE' || durSec <= 0.28 || !this.sharedVibLfo) return null;
    const vibG = this.ctx.createGain();
    vibG.gain.setValueAtTime(0, t);
    vibG.gain.linearRampToValueAtTime(hz * depthRatio, t + 0.14);
    this.sharedVibLfo.connect(vibG);
    return vibG;
  }

  /**
   * Bowed Orchestral Strings (Violin 1 / Viola / S. Strings):
   * - Custom Helmholtz bowed PeriodicWave (violin vs viola spectrum)
   * - Tight +/- 3.2 cent section ensemble detuning + expressive vibrato swell on sustained notes
   */
  _scheduleBossStrings(dest, tr, t, midi, durSec, vel, leadLayer) {
    const hz = this._midiToHz(midi);
    const isViola = tr.name?.toLowerCase().includes('viola') || midi < 60;
    const wave = isViola ? this.waves?.viola : this.waves?.violin;
    const releaseTail = Math.min(0.055, durSec * 0.35);
    const totalDur = durSec + releaseTail;

    const lp = this._createFilter(1);
    lp.type = 'lowpass';
    lp.Q.value = leadLayer ? 1.35 : 0.95;
    const brightPeak = clamp((leadLayer ? 4800 : 3400) * (0.65 + 0.55 * vel), 1400, 7200);
    lp.frequency.setValueAtTime(brightPeak * 0.58, t);
    lp.frequency.linearRampToValueAtTime(brightPeak, t + Math.min(0.032, durSec * 0.28));
    lp.frequency.exponentialRampToValueAtTime(brightPeak * 0.52, t + totalDur);

    const g = this.ctx.createGain();
    const peak = Math.max(0.002, (leadLayer ? 0.135 : 0.095) * vel);
    const atk = clamp(durSec * 0.16, 0.014, 0.036);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(peak, t + atk);
    g.gain.setValueAtTime(peak * 0.86, t + Math.max(atk + 0.005, durSec * 0.78));
    g.gain.exponentialRampToValueAtTime(0.001, t + totalDur);

    lp.connect(g);
    g.connect(dest);
    this._trackBgmGain(g, t + totalDur + 0.015);

    const vibG = this._createSustainedVibrato(t, durSec, hz, 0.0055);
    const detunes = this.settings.preset === 'MOBILE' ? [0] : [-0.0019, 0.0019];
    detunes.forEach((det, idx) => {
      const osc = this.ctx.createOscillator();
      applyWave(osc, wave, 'sawtooth');
      osc.frequency.setValueAtTime(hz * (1 + det), t);
      if (vibG) vibG.connect(osc.frequency);
      osc.connect(lp);
      if (idx === detunes.length - 1) bindEndedDisconnect(osc, g, null, null, this.sharedVibLfo, vibG);
      osc.start(t);
      osc.stop(t + totalDur + 0.015);
    });
  }

  /**
   * Concert C-Trumpet:
   * - Brass bell formant PeriodicWave + lip-buzz attack scoop (0.988 -> 1.0)
   * - Velocity-sensitive brassy filter bloom + expressive vibrato swell on sustained notes
   */
  _scheduleMidiTrumpet(dest, t, midi, durSec, vel) {
    const hz = this._midiToHz(midi);
    const totalDur = durSec + 0.035;
    const lp = this._createFilter(1);
    lp.type = 'lowpass';
    lp.Q.value = 1.9;
    const bellPeak = clamp(1800 + vel * 3200, 1800, 5200);
    lp.frequency.setValueAtTime(620, t);
    lp.frequency.linearRampToValueAtTime(bellPeak, t + Math.min(0.042, durSec * 0.28));
    lp.frequency.exponentialRampToValueAtTime(clamp(bellPeak * 0.48, 1200, 2400), t + totalDur);

    // Subtle tongue/lip-buzz articulation transient on attack
    if (vel > 0.45 && this.settings.preset !== 'MOBILE') {
      this._playTransient(dest, t, 2400, 2.2, 0.028 * vel, 0.012);
    }

    const g = this.ctx.createGain();
    const peak = Math.max(0.002, 0.145 * vel);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.014);
    g.gain.setValueAtTime(peak * 0.86, t + Math.max(0.02, durSec * 0.8));
    g.gain.exponentialRampToValueAtTime(0.001, t + totalDur);

    lp.connect(g);
    g.connect(dest);
    this._trackBgmGain(g, t + totalDur + 0.015);

    const vibG = this._createSustainedVibrato(t, durSec, hz, 0.0065);
    const detunes = this.settings.preset === 'MOBILE' ? [0] : [-0.0022, 0.0022];
    detunes.forEach((det, idx) => {
      const osc = this.ctx.createOscillator();
      applyWave(osc, this.waves?.trumpet, 'sawtooth');
      osc.frequency.setValueAtTime(hz * (1 + det) * 0.988, t);
      osc.frequency.exponentialRampToValueAtTime(hz * (1 + det), t + 0.016);
      if (vibG) vibG.connect(osc.frequency);
      osc.connect(lp);
      if (idx === detunes.length - 1) bindEndedDisconnect(osc, g, null, null, this.sharedVibLfo, vibG);
      osc.start(t);
      osc.stop(t + totalDur + 0.015);
    });
  }

  /**
   * Orchestral Kettle Drum (Timpani):
   * - Inharmonic circular baffled membrane Bessel modes (1.00 : 1.504 : 1.984)
   * - Felt-mallet strike thump + head tension pitch glide (1.075 -> 1.00)
   */
  _scheduleMidiTimpani(dest, t, midi, durSec, vel) {
    const hz = this._midiToHz(midi);
    const d = Math.max(0.34, Math.min(0.95, durSec + 0.12));
    this._playTransient(dest, t, 380, 1.4, 0.2 * vel, 0.024);

    // Bessel membrane modes: [ratio, relativeGain, decayRatio]
    const modes =
      this.settings.preset === 'MOBILE'
        ? [[1.0, 0.34, 1.0]]
        : [
            [1.0, 0.32, 1.0],
            [1.504, 0.15, 0.58],
            [1.984, 0.075, 0.36],
          ];
    modes.forEach(([ratio, amp, decMul], idx) => {
      const mOsc = this.ctx.createOscillator();
      mOsc.type = idx === 0 ? 'triangle' : 'sine';
      const f = hz * ratio;
      mOsc.frequency.setValueAtTime(f * 1.075, t);
      mOsc.frequency.exponentialRampToValueAtTime(f, t + 0.042);
      const mg = this.ctx.createGain();
      mg.gain.setValueAtTime(Math.max(0.002, amp * vel), t);
      mg.gain.exponentialRampToValueAtTime(0.001, t + d * decMul);
      mOsc.connect(mg);
      mg.connect(dest);
      bindEndedDisconnect(mOsc, mg);
      this._trackBgmGain(mg, t + d * decMul + 0.02);
      mOsc.start(t);
      mOsc.stop(t + d * decMul + 0.02);
    });

    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(hz * 1.04, t);
    sub.frequency.exponentialRampToValueAtTime(hz, t + 0.04);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(Math.max(0.002, 0.28 * vel * this.settings.volBgm * 0.85), t);
    sg.gain.exponentialRampToValueAtTime(0.001, t + d);
    sub.connect(sg);
    sg.connect(this.subGain || dest);
    bindEndedDisconnect(sub, sg);
    this._trackBgmGain(sg, t + d + 0.02);
    sub.start(t);
    sub.stop(t + d + 0.02);
  }

  /**
   * Hybrid FM/Analog "Rubber / Nostril" Synth Bass:
   * - Custom bassWave PeriodicWave + velocity-scaled resonant filter squelch + tight sub-fundamental
   */
  _scheduleBossBass(dest, t, midi, durSec, vel) {
    const hz = this._midiToHz(midi);
    const totalDur = durSec + 0.025;
    const lp = this._createFilter(1);
    lp.type = 'lowpass';
    lp.Q.value = 2.85;
    const envPeak = clamp(1100 + vel * 1200, 1100, 2400);
    lp.frequency.setValueAtTime(envPeak, t);
    lp.frequency.exponentialRampToValueAtTime(280, t + totalDur);
    const pg = this.ctx.createGain();
    pg.gain.setValueAtTime(Math.max(0.002, 0.24 * vel), t);
    pg.gain.exponentialRampToValueAtTime(0.001, t + totalDur);
    lp.connect(pg);
    pg.connect(dest);
    this._trackBgmGain(pg, t + totalDur + 0.015);

    const bassMuls = this.settings.preset === 'MOBILE' ? [1] : [1, 2];
    bassMuls.forEach((mul, idx) => {
      const osc = this.ctx.createOscillator();
      applyWave(osc, this.waves?.bass, idx === 0 ? 'sawtooth' : 'square');
      osc.frequency.setValueAtTime(hz * mul, t);
      osc.connect(lp);
      if (idx === bassMuls.length - 1) bindEndedDisconnect(osc, pg);
      osc.start(t);
      osc.stop(t + totalDur + 0.015);
    });

    const sub = this.ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(hz, t);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(Math.max(0.002, 0.32 * vel * this.settings.volBgm * 0.85), t);
    sg.gain.exponentialRampToValueAtTime(0.001, t + totalDur);
    sub.connect(sg);
    sg.connect(this.subGain || dest);
    bindEndedDisconnect(sub, sg);
    this._trackBgmGain(sg, t + totalDur + 0.015);
    sub.start(t);
    sub.stop(t + totalDur + 0.015);
  }

  _scheduleDkcMarimba(dest, t, midi, durSec, vel) {
    const hz = this._midiToHz(midi);
    const d = clamp(durSec * 1.15, 0.16, 0.44);
    this._playTransient(dest, t, 1450, 2.2, 0.14 * vel, 0.011);

    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(hz * 1.015, t);
    osc.frequency.exponentialRampToValueAtTime(hz, t + 0.008);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.002, 0.24 * vel), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + d);
    osc.connect(g);
    g.connect(dest);
    bindEndedDisconnect(osc, g);
    this._trackBgmGain(g, t + d + 0.015);
    osc.start(t);
    osc.stop(t + d + 0.015);

    if (this.settings.preset === 'MOBILE') return;
    const h4 = this.ctx.createOscillator();
    h4.type = 'sine';
    h4.frequency.setValueAtTime(hz * 3.98, t);
    const hg = this.ctx.createGain();
    hg.gain.setValueAtTime(Math.max(0.002, 0.08 * vel), t);
    hg.gain.exponentialRampToValueAtTime(0.001, t + 0.068);
    h4.connect(hg);
    hg.connect(dest);
    bindEndedDisconnect(h4, hg);
    this._trackBgmGain(hg, t + 0.08);
    h4.start(t);
    h4.stop(t + 0.08);
  }

  _scheduleDkcPad(dest, t, midi, durSec, vel) {
    const hz = this._midiToHz(midi);
    const totalDur = durSec + 0.18;
    const lp = this._createFilter(1);
    lp.type = 'lowpass';
    lp.Q.value = 0.85;
    lp.frequency.setValueAtTime(1150, t);
    lp.frequency.linearRampToValueAtTime(1850, t + Math.min(0.18, durSec * 0.4));
    lp.frequency.exponentialRampToValueAtTime(780, t + totalDur);

    const g = this.ctx.createGain();
    const peak = Math.max(0.002, 0.088 * vel);
    const atk = Math.min(0.11, durSec * 0.35);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(peak, t + atk);
    g.gain.setValueAtTime(peak * 0.85, t + Math.max(atk + 0.01, durSec * 0.85));
    g.gain.exponentialRampToValueAtTime(0.001, t + totalDur);
    lp.connect(g);
    g.connect(dest);
    this._trackBgmGain(g, t + totalDur + 0.02);

    const detunes = this.settings.preset === 'MOBILE' ? [0] : [-0.0036, 0.0036];
    detunes.forEach((det, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(hz * (1 + det), t);
      osc.connect(lp);
      if (idx === detunes.length - 1) bindEndedDisconnect(osc, g);
      osc.start(t);
      osc.stop(t + totalDur + 0.02);
    });
  }

  _scheduleDkcPanFlute(dest, t, midi, durSec, vel) {
    const hz = this._midiToHz(midi);
    const totalDur = durSec + 0.09;
    this._playTransient(dest, t, 2300, 1.35, 0.07 * vel, 0.036);

    const lp = this._createFilter(1);
    lp.type = 'lowpass';
    lp.Q.value = 1.1;
    lp.frequency.setValueAtTime(2800, t);
    lp.frequency.exponentialRampToValueAtTime(1800, t + totalDur);

    const g = this.ctx.createGain();
    const peak = Math.max(0.002, 0.175 * vel);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.026);
    g.gain.setValueAtTime(peak * 0.88, t + Math.max(0.03, durSec * 0.8));
    g.gain.exponentialRampToValueAtTime(0.001, t + totalDur);
    lp.connect(g);
    g.connect(dest);
    this._trackBgmGain(g, t + totalDur + 0.015);

    const vibG = this._createSustainedVibrato(t, durSec, hz, 0.007);
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(hz * 0.962, t);
    osc.frequency.exponentialRampToValueAtTime(hz, t + 0.028);
    if (vibG) vibG.connect(osc.frequency);
    osc.connect(lp);
    bindEndedDisconnect(osc, g, null, null, this.sharedVibLfo, vibG);
    osc.start(t);
    osc.stop(t + totalDur + 0.015);
  }

  _scheduleDkcBongo(dest, t, midi, vel, isLow) {
    const hz = clamp(this._midiToHz(midi), isLow ? 115 : 240, isLow ? 250 : 520);
    const d = isLow ? 0.22 : 0.14;
    this._playTransient(dest, t, isLow ? 680 : 1550, 1.6, 0.15 * vel, 0.015);

    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(hz * 1.48, t);
    osc.frequency.exponentialRampToValueAtTime(hz, t + 0.038);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.002, (isLow ? 0.28 : 0.23) * vel), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + d);
    osc.connect(g);
    g.connect(dest);
    bindEndedDisconnect(osc, g);
    this._trackBgmGain(g, t + d + 0.015);
    osc.start(t);
    osc.stop(t + d + 0.015);
  }

  _scheduleDkcShaker(dest, t, vel) {
    if (!this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = this._createFilter(1);
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(5400, t);
    hp.Q.value = 0.9;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.002, 0.085 * vel), t + 0.009);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.058);
    src.connect(hp);
    hp.connect(g);
    g.connect(dest);
    bindEndedDisconnect(src, g);
    this._trackBgmGain(g, t + 0.065);
    startNoiseWithRandomOffset(src, t, 0.065);
    src.stop(t + 0.065);
  }

  _scheduleDkcInstrument(tr, dest, t, midi, durSec, v) {
    if (tr.kind === 'marimba') this._scheduleDkcMarimba(dest, t, midi, durSec, v);
    else if (tr.kind === 'dkc_pad') this._scheduleDkcPad(dest, t, midi, durSec, v);
    else if (tr.kind === 'pan_flute') this._scheduleDkcPanFlute(dest, t, midi, durSec, v);
    else if (tr.kind === 'bongo_hi') this._scheduleDkcBongo(dest, t, midi, v, false);
    else if (tr.kind === 'bongo_lo') this._scheduleDkcBongo(dest, t, midi, v, true);
    else if (tr.kind === 'shaker') this._scheduleDkcShaker(dest, t, v);
    else return false;
    return true;
  }

  _scheduleSampledNote(dest, tr, t, midi, durSec, vel) {
    if (this.bgmSynthMode !== 'ORCHESTRAL' || !this._soundBank) return false;
    const match = selectSoundBankZone(this._soundBank, tr.kind, midi);
    if (!match) return false;
    const { zone, playbackRate } = match;
    const buf = getZoneAudioBuffer(this._soundBank, zone, this.ctx);
    if (!buf) return false;

    const env = ORCHESTRAL_PATCH_ENV[tr.kind] || ORCHESTRAL_PATCH_ENV.strings;
    const velCurve = 0.2 + 0.8 * clamp(vel, 0.04, 1.0);
    const peak = Math.max(0.002, env.gain * zone.gain * velCurve);

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate?.setValueAtTime?.(playbackRate, t);
    if (zone.looped) {
      src.loop = true;
      src.loopStart = zone.loopStart / zone.sampleRate;
      src.loopEnd = zone.loopEnd / zone.sampleRate;
    }

    const g = this.ctx.createGain();
    const atkEnd = t + env.attack;
    const natDur = zone.numSamples / (zone.sampleRate * playbackRate);
    const holdDur = zone.looped ? Math.max(env.minDur, durSec) : Math.min(natDur, Math.max(env.minDur, durSec));
    const relStart = Math.max(atkEnd, t + holdDur);
    const stopAt = zone.looped ? relStart + env.release : Math.min(t + natDur, relStart + env.release);

    g.gain.setValueAtTime(0.0005, t);
    g.gain.linearRampToValueAtTime(peak, atkEnd);
    g.gain.setValueAtTime(peak, relStart);
    g.gain.exponentialRampToValueAtTime(0.0005, Math.max(relStart + 0.015, stopAt));

    src.connect(g);
    g.connect(dest);
    bindEndedDisconnect(src, g);
    this._trackBgmGain(g, stopAt + 0.02);
    src.start(t);
    src.stop(stopAt + 0.02);
    return true;
  }

  _scheduleMidiEvent(tr, t, midi, durSec, vel) {
    if (tr.mute || tr.gain <= 0 || vel <= 0.001) return;
    const now = this.ctx.currentTime;
    this._pruneList(this.bgmVoiceEndTimes, now);
    this._pruneBgmActiveGains(now);
    const bgmCap = this.settings.preset === 'MOBILE' ? 16 : 30;
    const incomingPriority = BGM_VOICE_PRIORITY[tr.kind] ?? 1;
    if (this.bgmVoiceEndTimes.length >= bgmCap && !this._tryStealBgmVoice(now, incomingPriority)) {
      this.droppedBgmVoices++;
      return;
    }
    this.bgmVoiceEndTimes.push(t + durSec);
    if (this.bgmVoiceEndTimes.length > this.peakBgmVoices) {
      this.peakBgmVoices = this.bgmVoiceEndTimes.length;
    }

    const v = tr.gainNode ? vel : vel * tr.gain;
    const dest = this._resolveTrackDest(tr);
    this._inBgmSchedule = true;
    this._currentBgmPriority = incomingPriority;
    try {
      if (this._scheduleSampledNote(dest, tr, t, midi, durSec, v)) return;
      if (this._scheduleDkcInstrument(tr, dest, t, midi, durSec, v)) return;
      if (tr.kind === 'snare') return this._scheduleBgmSnare(dest, t, v * 1.65, false);
      if (tr.kind === 'snare_ghost') return this._scheduleBgmSnare(dest, t, v * 1.25, true);
      if (tr.kind === 'timpani') return this._scheduleMidiTimpani(dest, t, midi, durSec, v);
      if (tr.kind === 'trumpet') return this._scheduleMidiTrumpet(dest, t, midi, durSec, v);
      if (tr.kind === 'bass') return this._scheduleBossBass(dest, t, midi, durSec, v);
      return this._scheduleBossStrings(dest, tr, t, midi, durSec, v, tr.kind === 'lead_strings');
    } finally {
      this._inBgmSchedule = false;
    }
  }

  _resolveBgmLookaheadSec() {
    const lat = (this.ctx?.baseLatency || 0) + (this.ctx?.outputLatency || 0);
    const minLookahead = this._isGecko ? BGM_LOOKAHEAD_GECKO_SEC : BGM_LOOKAHEAD_SEC;
    return clamp(lat * 2, minLookahead, BGM_LOOKAHEAD_MAX_SEC);
  }

  _scheduleTrackWindow(evs, cur, mixEntry, loopStart, now, secPerTick, winEndTick) {
    const isFlat = evs instanceof Int32Array;
    const count = isFlat ? evs.length >>> 2 : evs.length;
    while (cur < count) {
      const off = cur * 4;
      const tk = isFlat ? evs[off] : evs[cur][0];
      if (tk > winEndTick) break;
      const midi = isFlat ? evs[off + 1] : evs[cur][1];
      const durTk = isFlat ? evs[off + 2] : evs[cur][2];
      const velRaw = isFlat ? evs[off + 3] : evs[cur][3];
      cur++;
      const noteTime = loopStart + tk * secPerTick;
      if (noteTime < now - 0.05) {
        this.lateSkippedBgmNotes++;
        continue;
      }
      this._scheduleMidiEvent(
        mixEntry,
        Math.max(now, noteTime),
        midi,
        Math.max(0.06, durTk * secPerTick),
        velRaw / 127
      );
    }
    return cur;
  }

  _scheduleScoreWindow(st, now, secPerTick, winEndTick) {
    const { score, cursors, trackMix, loopStart } = st;
    for (let ti = 0; ti < score.tracks.length; ti++) {
      cursors[ti] = this._scheduleTrackWindow(
        score.tracks[ti].events,
        cursors[ti],
        trackMix[ti],
        loopStart,
        now,
        secPerTick,
        winEndTick
      );
    }
  }

  _resyncMidiScoreToSongTime(st, now, secPerTick, songTimeSec, speedMul, flushExisting) {
    if (flushExisting) this.flushBgmVoices({ keepMuted: false });
    const targetTick = secPerTick > 0 ? songTimeSec / secPerTick : 0;
    for (let ti = 0; ti < st.score.tracks.length; ti++) {
      st.cursors[ti] = lowerBoundMidiTick(st.score.tracks[ti].events, targetTick);
    }
    st.loopStart = now - songTimeSec / speedMul;
    st.syncedSpeed = speedMul;
    st.lastTickTime = now;
    this._bgmResyncPending = false;
    this.bgmResyncCount++;
  }

  _updateSyncedMidiScore(st) {
    const now = this.ctx.currentTime;
    const { score, cursors } = st;
    if (!score.tracks.length) return;
    const secPerTick = 60 / (score.bpm * score.ppq);
    const loopDur = score.totalTicks * secPerTick;
    if (!(loopDur > 0)) return;
    const speedMul = this._simSpeed || 1;
    const wallSecPerTick = secPerTick / speedMul;
    const wallLoopDur = loopDur / speedMul;
    const songTimeSec = this._bgmLogical?.songTimeSec ?? 0;

    let needResync = this._bgmResyncPending || st.loopStart === null || st.syncedSpeed !== speedMul;
    if (!needResync) {
      const rawAudioSong = ((((now - st.loopStart) * speedMul) % loopDur) + loopDur) % loopDur;
      const driftWallSec = Math.abs(wrapCircularDrift(rawAudioSong - songTimeSec, loopDur)) / speedMul;
      if (driftWallSec > BGM_DRIFT_RESYNC_SEC) needResync = true;
    }
    if (needResync) {
      this._resyncMidiScoreToSongTime(st, now, secPerTick, songTimeSec, speedMul, st.loopStart !== null);
    } else {
      st.lastTickTime = now;
    }

    const lookAhead = now + this._resolveBgmLookaheadSec();
    if (lookAhead >= st.loopStart + wallLoopDur) {
      this._scheduleScoreWindow(st, now, wallSecPerTick, score.totalTicks);
      st.loopStart += wallLoopDur;
      cursors.fill(0);
    }
    const winEndTick = (lookAhead - st.loopStart) / wallSecPerTick;
    this._scheduleScoreWindow(st, now, wallSecPerTick, winEndTick);
  }

  _updateMidiScore(st) {
    const now = this.ctx.currentTime;
    const { score, cursors } = st;
    if (!score.tracks.length) return;
    const secPerTick = 60 / (score.bpm * score.ppq);
    const loopDur = score.totalTicks * secPerTick;
    if (st.loopStart === null || now - st.loopStart > loopDur + 0.5) {
      st.loopStart = now + 0.04;
      st.lastTickTime = now;
      st.syncedSpeed = 1;
      cursors.fill(0);
    } else if (st.lastTickTime > 0 && now - st.lastTickTime > 0.25) {
      st.loopStart += now - st.lastTickTime;
    }
    st.lastTickTime = now;

    const lookAhead = now + this._resolveBgmLookaheadSec();
    if (lookAhead >= st.loopStart + loopDur) {
      this._scheduleScoreWindow(st, now, secPerTick, score.totalTicks);
      st.loopStart += loopDur;
      cursors.fill(0);
    }
    const winEndTick = (lookAhead - st.loopStart) / secPerTick;
    this._scheduleScoreWindow(st, now, secPerTick, winEndTick);
  }

  duckForComms() {
    this._duckMix(0.62, 0.12, 0.55);
  }

  crossfadeBgm(durSec = 0.8, simTimeSec = null) {
    const half = Math.max(0.12, durSec * 0.45);
    const total = Math.max(0.25, durSec);
    const synced = Number.isFinite(simTimeSec);
    if (this._bgmLogical && synced) {
      this._bgmLogical.xfadeUntilSimTime = simTimeSec + half;
      this._bgmLogical.xfadeDurSec = total;
    }
    if (!this.ctx || !this.bgmXfadeGain) return;
    if (this._fastForwardMuted || this._silentSeek) {
      this._bgmSwitchAt = 0;
      this._bgmXfadeEnd = 0;
      return;
    }
    const now = this.ctx.currentTime;
    const rate = synced ? this._simSpeed || 1 : 1;
    const wallHalf = half / rate;
    const g = this.bgmXfadeGain.gain;
    g.cancelScheduledValues?.(now);
    g.setValueAtTime(clamp(g.value, 0.04, 1.0), now);
    g.linearRampToValueAtTime(0.04, now + wallHalf);
    this._bgmSwitchAt = now + wallHalf;
    this._bgmXfadeEnd = now + total / rate;
  }

  playStinger(kind = 'approach') {
    if (!this.ctx || this.muted || !this._canSpawnVoice(true)) return;
    const t = this.ctx.currentTime;
    const freqs = kind === 'victory' ? [261.63, 329.63, 392.0, 523.25] : [55.0, 82.41, 110.0];
    const dur = kind === 'victory' ? 0.75 : 0.9;
    this._trackVoice(t + dur);
    for (let i = 0; i < freqs.length; i++) {
      const osc = this.ctx.createOscillator();
      applyWave(osc, this.waves?.trumpet, 'sawtooth');
      osc.frequency.setValueAtTime(freqs[i], t);
      const lp = this._createFilter(1);
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(kind === 'victory' ? 2400 : 720, t);
      lp.frequency.linearRampToValueAtTime(kind === 'victory' ? 3600 : 1450, t + dur * 0.45);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.075, t + 0.08);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(lp);
      lp.connect(g);
      g.connect(this._sfxOut());
      bindEndedDisconnect(osc, g);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }
  }

  _hydrateScoreState(target, score) {
    const fresh = this._makeScoreState(score);
    target.score = fresh.score;
    target.cursors = fresh.cursors;
    target.trackMix = fresh.trackMix;
    target.loopStart = null;
    target.lastTickTime = 0;
    target.syncedSpeed = 1;
    target._busesReady = false;
    if (target === this.phase1State) this.bgmTracks = target.trackMix;
    if (this.ctx && this._connectedScoreState === target) {
      this._setScoreBusConnected(target, true);
    }
    const lg = this._bgmLogical;
    if (lg && lg.trackKey && this.getScoreState(lg.trackKey) === target) {
      const loopDur = resolveScoreLoopDurSec(score, lg.trackKey);
      lg.loopDurSec = loopDur;
      if (Number.isFinite(lg.lastSimTime)) {
        const elapsed = Math.max(0, lg.lastSimTime - lg.trackStartSimTime);
        lg.songTimeSec = loopDur > 0 ? elapsed % loopDur : elapsed;
      }
      this._bgmResyncPending = true;
    }
  }

  /** Lazily loads a single Standard MIDI score (`assets/bgm/<key>.mid`) with retry on transient failure. */
  ensureScore(key) {
    const resolved = key === 'level1' ? 'phase1' : key;
    if (resolved === 'boss1') return this.ensureBoss1Score();
    if (resolved === 'level2' || resolved === 'boss2') return this.ensureLevel2Scores();
    if (!Object.prototype.hasOwnProperty.call(this._scoreLoaded, resolved)) return Promise.resolve(false);
    if (this._scoreLoaded[resolved]) return Promise.resolve(true);
    if (!this._scorePromises[resolved]) {
      const target = this.getScoreState(resolved);
      this._scorePromises[resolved] = this._loadMidiScore(resolved)
        .then((score) => {
          this._hydrateScoreState(target, score);
          this._scoreLoaded[resolved] = true;
          return true;
        })
        .catch(() => {
          this._scorePromises[resolved] = null;
          return false;
        });
    }
    return this._scorePromises[resolved];
  }

  /** Lazily loads Sector 1 Corridor BGM score (`assets/bgm/level1.mid`). */
  ensurePhase1Score() {
    return this.ensureScore('phase1');
  }

  get _boss1ScoreLoaded() {
    return Boolean(this._scoreLoaded?.boss1);
  }

  get _level2ScoresLoaded() {
    return Boolean(this._scoreLoaded?.level2 && this._scoreLoaded?.boss2);
  }

  /** Lazily loads Sector 1 Boss BGM score (`assets/bgm/boss1.mid`) off the critical boot path. */
  ensureBoss1Score() {
    if (this._boss1ScoreLoaded) return Promise.resolve(true);
    if (!this._boss1ScorePromise) {
      this._boss1ScorePromise = this._loadBoss1Module()
        .then((score) => {
          this._hydrateScoreState(this.bossState, score);
          this._scoreLoaded.boss1 = true;
          return true;
        })
        .catch(() => {
          this._boss1ScorePromise = null;
          return false;
        });
    }
    return this._boss1ScorePromise;
  }

  /** Lazily loads Sector 2 BGM scores (`assets/bgm/level2.mid` & `boss2.mid`) off the critical boot path. */
  ensureLevel2Scores() {
    if (this._level2ScoresLoaded) return Promise.resolve(true);
    if (!this._level2ScoresPromise) {
      this._level2ScoresPromise = this._loadLevel2Module()
        .then(({ LEVEL2_BGM_SCORE, BOSS2_BGM_SCORE }) => {
          this._hydrateScoreState(this.level2State, LEVEL2_BGM_SCORE);
          this._hydrateScoreState(this.boss2State, BOSS2_BGM_SCORE);
          this._scoreLoaded.level2 = true;
          this._scoreLoaded.boss2 = true;
          return true;
        })
        .catch(() => {
          this._level2ScoresPromise = null;
          return false;
        });
    }
    return this._level2ScoresPromise;
  }

  /** Lazily loads Sector 3 BGM scores (`assets/bgm/level3.mid` & `boss3.mid`). */
  ensureLevel3Scores() {
    return Promise.all([this.ensureScore('level3'), this.ensureScore('boss3')]).then(([a, b]) => Boolean(a && b));
  }

  /** Lazily loads the orchestral FluidR3_GM IBSF soundbank (`assets/audio/bgm-bank.ibsf.bin`). */
  ensureSoundBank() {
    if (this._soundBankLoaded) return Promise.resolve(true);
    if (!this._soundBankPromise) {
      this._soundBankPromise = this._loadSoundBank()
        .then((bank) => {
          this._soundBank = bank;
          this._soundBankLoaded = true;
          return true;
        })
        .catch(() => {
          this._soundBankPromise = null;
          return false;
        });
    }
    return this._soundBankPromise;
  }

  _syncTrackFormantGains() {
    const isOrch = this.bgmSynthMode === 'ORCHESTRAL';
    for (const st of this._getScoreStates()) {
      for (const tr of st.trackMix) {
        if (!tr.formantNode) continue;
        tr.formantNode.gain.value = isOrch ? 0 : tr.kind === 'trumpet' ? 3.2 : 2.8;
      }
    }
  }

  /** Switches BGM rendering between `'ORCHESTRAL'` (FluidR3_GM IBSF sampler) and `'SYNTH'` (procedural oscillators). */
  setBgmSynthMode(mode) {
    const next = mode === 'SYNTH' ? 'SYNTH' : 'ORCHESTRAL';
    if (this.settings) this.settings.bgmOrchestral = next === 'ORCHESTRAL';
    if (this.bgmSynthMode === next) return next;
    this.bgmSynthMode = next;
    this.flushBgmVoices({ keepMuted: this._fastForwardMuted || this._silentSeek });
    this._syncTrackFormantGains();
    if (next === 'ORCHESTRAL' && !this._soundBankLoaded) this.ensureSoundBank();
    return next;
  }

  /** Preloads all 6 Standard MIDI BGM scores (used by replay & studio console). */
  ensureAllScores() {
    return Promise.all([
      ...BGM_SCORE_KEYS.map((k) => this.ensureScore(k)),
      this.bgmSynthMode === 'ORCHESTRAL' ? this.ensureSoundBank() : Promise.resolve(true),
    ]).then((res) => res.every(Boolean));
  }

  _resolveBgmTrackKey(isBoss, level) {
    if (typeof isBoss === 'string') return isBoss;
    if (level === 3) return isBoss ? 'boss3' : 'level3';
    if (level === 2) return isBoss ? 'boss2' : 'level2';
    return isBoss ? 'boss1' : 'phase1';
  }

  _updateLogicalBgm(isPlaying, isBoss, level, simTimeSec) {
    const lg = this._bgmLogical;
    if (!lg) return;
    lg.playing = Boolean(isPlaying);
    if (!isPlaying) return;
    const synced = Number.isFinite(simTimeSec);
    const t = synced ? simTimeSec : lg.songTimeSec;
    if (synced) lg.lastSimTime = t;
    const nextKey = this._resolveBgmTrackKey(isBoss, level);
    const switching = lg.xfadeUntilSimTime > 0 && t < lg.xfadeUntilSimTime && lg.trackKey !== null;
    if (!switching && lg.trackKey !== nextKey) {
      lg.trackKey = nextKey;
      lg.level = level;
      lg.isBoss = Boolean(isBoss);
      lg.trackStartSimTime = t;
      lg.xfadeUntilSimTime = 0;
    }
    const activeKey = lg.trackKey || nextKey;
    const st = this.getScoreState(activeKey);
    const loopDur = resolveScoreLoopDurSec(st?.score, activeKey);
    lg.loopDurSec = loopDur;
    const elapsed = Math.max(0, t - lg.trackStartSimTime);
    lg.songTimeSec = loopDur > 0 ? elapsed % loopDur : elapsed;
  }

  _computeAudioCtxSongTime(st) {
    if (
      !this.ctx ||
      !st ||
      st.loopStart === null ||
      !Number.isFinite(st.loopStart) ||
      this._fastForwardMuted ||
      this._silentSeek ||
      !(st.score?.bpm > 0) ||
      !(st.score?.ppq > 0)
    ) {
      return { audioCtxSongTimeSec: null, driftMs: null };
    }
    const loopDur = (st.score.totalTicks * 60) / (st.score.bpm * st.score.ppq);
    const rate = st.syncedSpeed || this._simSpeed || 1;
    const raw = (this.ctx.currentTime - st.loopStart) * rate;
    const audioCtxSongTimeSec = loopDur > 0 ? ((raw % loopDur) + loopDur) % loopDur : Math.max(0, raw);
    const lg = this._bgmLogical;
    const driftMs =
      lg && loopDur > 0
        ? +(wrapCircularDrift(audioCtxSongTimeSec - lg.songTimeSec, loopDur) * 1000).toFixed(2)
        : null;
    return { audioCtxSongTimeSec, driftMs };
  }

  getBgmLogicalSnapshot() {
    const lg = this._bgmLogical;
    if (!lg) return null;
    return {
      trackKey: lg.trackKey,
      level: lg.level,
      isBoss: Boolean(lg.isBoss),
      playing: Boolean(lg.playing),
      trackStartSimTime: lg.trackStartSimTime || 0,
      xfadeUntilSimTime: lg.xfadeUntilSimTime || 0,
      xfadeDurSec: lg.xfadeDurSec || 0,
    };
  }

  restoreBgmLogicalSnapshot(snap, simTimeSec = null) {
    const lg = this._bgmLogical;
    if (!lg || !snap) return;
    lg.trackKey = snap.trackKey ?? null;
    lg.level = snap.level || 1;
    lg.isBoss = Boolean(snap.isBoss);
    lg.playing = Boolean(snap.playing);
    lg.trackStartSimTime = Number.isFinite(snap.trackStartSimTime) ? snap.trackStartSimTime : 0;
    lg.xfadeUntilSimTime = Number.isFinite(snap.xfadeUntilSimTime) ? snap.xfadeUntilSimTime : 0;
    lg.xfadeDurSec = Number.isFinite(snap.xfadeDurSec) ? snap.xfadeDurSec : 0;
    const t = Number.isFinite(simTimeSec) ? simTimeSec : lg.trackStartSimTime;
    lg.lastSimTime = t;
    const st = lg.trackKey ? this.getScoreState(lg.trackKey) : null;
    const loopDur = resolveScoreLoopDurSec(st?.score, lg.trackKey);
    lg.loopDurSec = loopDur;
    const elapsed = Math.max(0, t - lg.trackStartSimTime);
    lg.songTimeSec = loopDur > 0 ? elapsed % loopDur : elapsed;
    this._bgmSwitchAt = 0;
    this._bgmXfadeEnd = 0;
    this._bgmResyncPending = true;
    this.flushBgmVoices({ keepMuted: false });
  }

  getBgmState() {
    const lg = this._bgmLogical;
    const { audioCtxSongTimeSec, driftMs } = this._computeAudioCtxSongTime(this.activeScoreState);
    return {
      trackKey: lg?.trackKey ?? null,
      level: lg?.level ?? 1,
      isBoss: Boolean(lg?.isBoss),
      playing: Boolean(lg?.playing),
      songTimeSec: lg?.songTimeSec ?? 0,
      loopDurSec: lg?.loopDurSec ?? 0,
      audioCtxState: this.ctx?.state ?? 'uninitialized',
      audioCtxSongTimeSec,
      driftMs,
      speedMul: this._simSpeed || 1,
      fastForwardMuted: Boolean(this._fastForwardMuted),
      silentSeek: Boolean(this._silentSeek),
      resyncCount: this.bgmResyncCount,
      bgmSynthMode: this.bgmSynthMode,
      soundBankLoaded: Boolean(this._soundBankLoaded),
      phase1ScoreLoaded: Boolean(this._scoreLoaded?.phase1),
      boss1ScoreLoaded: Boolean(this._boss1ScoreLoaded),
      level2ScoresLoaded: Boolean(this._level2ScoresLoaded),
      level3ScoresLoaded: Boolean(this._scoreLoaded?.level3 && this._scoreLoaded?.boss3),
    };
  }

  _finishXfadeRamp(now, fadeInSec = 0.12) {
    this._bgmSwitchAt = 0;
    const g = this.bgmXfadeGain?.gain;
    if (!g) return;
    g.cancelScheduledValues?.(now);
    g.setValueAtTime(0.04, now);
    g.linearRampToValueAtTime(1.0, Math.max(now + fadeInSec, this._bgmXfadeEnd));
  }

  _activateScoreState(nextSt, isBoss, synced) {
    if (this.activeScoreState === nextSt) return;
    if (this.activeScoreState) this.flushBgmVoices({ keepMuted: false });
    if (this._connectedScoreState) this._setScoreBusConnected(this._connectedScoreState, false);
    this.activeScoreState = nextSt;
    this._setScoreBusConnected(nextSt, true);
    this._connectedScoreState = nextSt;
    this.activeBgmBoss = Boolean(isBoss);
    nextSt.loopStart = null;
    nextSt.lastTickTime = 0;
    nextSt.syncedSpeed = this._simSpeed || 1;
    nextSt.cursors.fill(0);
    if (synced) this._bgmResyncPending = true;
  }

  _stepSyncedBgm(isBoss, level, simTimeSec) {
    const lg = this._bgmLogical;
    const now = this.ctx.currentTime;
    const xfadeHolding = lg.xfadeUntilSimTime > 0 && simTimeSec < lg.xfadeUntilSimTime && this.activeScoreState;
    if (xfadeHolding) {
      this._updateSyncedMidiScore(this.activeScoreState);
      return;
    }
    if (this._bgmSwitchAt > 0) {
      const rate = this._simSpeed || 1;
      this._bgmXfadeEnd = now + Math.max(0.12, (lg.xfadeDurSec * 0.55) / rate);
      this._finishXfadeRamp(now, 0.12);
    }
    const targetKey = lg.trackKey || this._resolveBgmTrackKey(isBoss, level);
    const nextSt = this.getScoreState(targetKey);
    this._activateScoreState(nextSt, lg.isBoss, true);
    this._updateSyncedMidiScore(nextSt);
  }

  _stepFreeRunningBgm(isBoss, level) {
    const nextSt = this.getScoreState(isBoss, level);
    const now = this.ctx.currentTime;
    if (this._bgmSwitchAt > 0) {
      if (now < this._bgmSwitchAt && this.activeScoreState) {
        this._updateMidiScore(this.activeScoreState);
        return;
      }
      this._finishXfadeRamp(now, 0.12);
    }
    this._activateScoreState(nextSt, isBoss, false);
    this._updateMidiScore(nextSt);
  }

  _preloadUpcomingScores(isBoss, level) {
    if (this.bgmSynthMode === 'ORCHESTRAL' && !this._soundBankLoaded) this.ensureSoundBank();
    const targetKey = this._resolveBgmTrackKey(isBoss, level);
    if (!this._scoreLoaded[targetKey]) this.ensureScore(targetKey);
    // Proactive off-critical-path preload of upcoming sector scores with 30-60s lead time.
    if ((level === 1 || isBoss === 'boss1') && !this._boss1ScoreLoaded) this.ensureBoss1Score();
    if (level === 1 && isBoss === true && !this._level2ScoresLoaded) this.ensureLevel2Scores();
    if (level === 2 && isBoss === true && (!this._scoreLoaded.level3 || !this._scoreLoaded.boss3)) {
      this.ensureLevel3Scores();
    }
  }

  updateBGM(isPlaying, isBoss = false, level = 1, simTimeSec = null) {
    this._updateLogicalBgm(isPlaying, isBoss, level, simTimeSec);
    if (isPlaying) this._preloadUpcomingScores(isBoss, level);
    if (this._silentSeek || this._fastForwardMuted) return;
    if (!this.ctx || this.muted || !isPlaying || !this.bgmEnabled) return;
    if (this.ctx.state && this.ctx.state !== 'running') {
      this._bgmResyncPending = true;
      return;
    }
    if (Number.isFinite(simTimeSec)) this._stepSyncedBgm(isBoss, level, simTimeSec);
    else this._stepFreeRunningBgm(isBoss, level);
  }
}
