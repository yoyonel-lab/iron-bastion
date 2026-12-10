import { clamp } from '../core/math.js';
import { isCoarsePointer, isGeckoEngine } from '../core/device.js';
import { BGM_SCORE_KEYS, BGM_TIMING_META, loadMidiScore, readMidiScoreSyncNode } from './bgmRegistry.js';
import { getZoneAudioBuffer, loadSoundBank, resetSoundBankBuffers, selectSoundBankZone } from './bgmSoundBank.js';

const EMPTY_BGM_SCORE = Object.freeze({ ppq: 480, bpm: 120, totalTicks: 1, totalNotes: 0, tracks: [] });
const BGM_KIND_CFG = Object.freeze(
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
const LASER_PREBAKED_SPEC = Object.freeze({
  durSec: 0.132,
  baseHz: 1280,
  filterJits: [0.94, 1, 1.07],
  qValues: [3, 3.3, 3.6],
});
const REVERB_ER_TAPS = [
  [0.011, 0.42, -0.35],
  [0.019, -0.34, 0.4],
  [0.029, 0.28, 0.22],
  [0.043, -0.22, -0.26],
];
const SCORE_KEY_PROP = Object.freeze(
  Object.fromEntries(
    'phase1:phase1State,level1:phase1State,boss1:bossState,level2:level2State,boss2:boss2State,level3:level3State,boss3:boss3State'
      .split(',')
      .map((s) => s.split(':'))
  )
);
const SCORE_STATE_PROPS = 'phase1State bossState level2State boss2State level3State boss3State'.split(' ');
const DELAY_TRACK_KINDS = new Set(['trumpet', 'lead_strings', 'pan_flute', 'dkc_pad']);
const GRAPH_NULL_FIELDS = (
  'comp master sfxGain bgmGain bgmDuckGain bgmSyncGain bgmXfadeGain bgmEqLow bgmEqMid bgmEqHigh ' +
  'commsGain commsFilter shaper masterLimiter subGain reverbSend delaySend convolver revLpf waves ' +
  'noiseBuffer crackleBuffer snareMainBuf snareGhostBuf laserPlasmaBufs laserSquareBuf engineOsc ' +
  'engineOsc2 engineSub engineLfo _engineLfoGain engineFilter engineGain jetNoiseSrc jetFilter jetGain _graphPreset'
).split(' ');
const INIT_NULLS = (
  'ctx sharedVibLfo _prebaked _reverbAttachTimer _engineIdleTimer _connectedScoreState _currentVoiceBus ' +
  '_currentVoiceDest _soundBank _soundBankPromise activeBgmBoss activeScoreState _boss1ScorePromise ' +
  '_level2ScoresPromise _onVisibilityChange _onDeviceChange'
).split(' ');
const INIT_ZEROS = (
  '_bgmSwitchAt _bgmXfadeEnd bgmResyncCount stolenVoices audioDeviceChanges laserRR burstHeat ' +
  'peakVoices droppedVoices peakBgmVoices droppedBgmVoices stolenBgmVoices lateSkippedBgmNotes'
).split(' ');
const INIT_FALSE = (
  '_inBgmSchedule _fastForwardMuted _silentSeek _bgmResyncPending _pendingVoiceCritical ' +
  '_deviceChangeBound muted _soundBankLoaded _visBound _isGecko'
).split(' ');
const WAVE_SPECS = {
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
const COMMS_PROFILES = Object.freeze({
  FOX: [195, 660, 1620, [1, 1.12, 0.96, 1.06]],
  PEPPY: [145, 520, 1220, [1, 0.92, 1.06, 0.96]],
  FALCO: [235, 790, 2050, [1.08, 1.22, 0.98, 1.14]],
  SLIPPY: [295, 680, 1750, [1.15, 1.32, 1.2, 1.38]],
  BOSS: [98, 420, 960, [0.85, 0.8, 0.9, 0.74]],
});
const LASER_BOLT_PATTERNS = Object.freeze({
  1: [[0, 0, 1280, true, 1, 0]],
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
const PART_SHEAR_CFGS = Object.freeze({
  heavy: [0.54, 2900, 0.32, 132, 0.44, 0.34, [520, 890, 1480, 2320], 0.22, 0.32, 0.2, 0.42],
  light: [0.36, 3600, 0.24, 162, 0.28, 0.22, [780, 1340, 2180], 0.16, 0.22, 0.13, 0.26],
});
const EXPL_MED = [
  [0.07, 2300, 0.24, 0.28],
  [0.17, 1750, 0.2, 0.34],
];
const EXPLOSION_TIERS = Object.freeze({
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
const ENSEMBLE_SPECS = Object.freeze({
  trumpet: ['trumpet', 'sawtooth', [0.9978, 1.0022], [0.988, 0.016], 0.0065, 0.015],
  bass: ['bass', 'sawtooth', [1, 2], null, 0, 0.015],
  dkc_pad: [null, 'triangle', [0.9964, 1.0036], null, 0, 0.02],
  pan_flute: [null, 'triangle', [1], [0.962, 0.028], 0.007, 0.015],
  violin: ['violin', 'sawtooth', [0.9981, 1.0019], null, 0.0055, 0.015],
  viola: ['viola', 'sawtooth', [0.9981, 1.0019], null, 0.0055, 0.015],
});
const COMMS_KEYS = [
  ['COMMANDER', 'BOSS'],
  ['FALCO', 'FALCO'],
  ['SLIPPY', 'SLIPPY'],
  ['PEPPY', 'PEPPY'],
];
const exp = (v0, d, v1 = 0.001) => [v0, v1, d, 'e'];
const atk = (pk, a, d, v0 = 0.001) => [v0, pk, a, 'l', 0.001, d, 'e'];
const adsr = (pk, a, sus, sAt, d) => [0.001, pk, a, 'l', pk * sus, sAt, 's', 0.001, d, 'e'];
const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const parseRamp = (s) =>
  s.includes(' ') ? s.split(' ').map((k) => (k === 'e' || k === 'l' || k === 's' ? k : +k)) : +s;
const parseFilt = (t, f, q) => (t ? [t, parseRamp(f), q ? +q : undefined] : null);
const parseLayer = (spec) => {
  const p = spec.split(':'),
    tag = p[0];
  if (tag === 'osc')
    return [tag, +p[1], +p[2], p[3], parseRamp(p[4]), parseRamp(p[5]), parseFilt(p[6], p[7], p[8])];
  if (tag === 'nse') return [tag, +p[1], +p[2], parseRamp(p[3]), parseFilt(p[4], p[5], p[6])];
  if (tag === 'mod') return [tag, p[1].split(' ').map(Number), +p[2], +p[3]];
  return [tag, ...p.slice(1).map(Number)];
};
const RAW_SFX_PATCHES = {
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
const SFX_PATCHES = Object.freeze(
  Object.fromEntries(
    Object.entries(RAW_SFX_PATCHES).map(([name, spec]) => {
      const [dur, flags, duck, layers] = spec.split(';');
      return [name, [+dur, +flags, duck ? duck.split(' ').map(Number) : null, layers.split('|').map(parseLayer)]];
    })
  )
);

function lowerBoundMidiTick(events, targetTick) {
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
function wrapCircularDrift(delta, loopDur) {
  if (!(loopDur > 0)) return delta;
  const d = ((delta % loopDur) + loopDur) % loopDur;
  return d > loopDur * 0.5 ? d - loopDur : d;
}
function resolveScoreLoopDurSec(score, trackKey) {
  const s =
    score?.tracks?.length > 0 && score.bpm > 0 && score.ppq > 0
      ? score
      : trackKey
        ? BGM_TIMING_META[trackKey]
        : null;
  return s?.bpm > 0 && s?.ppq > 0 ? (s.totalTicks * 60) / (s.bpm * s.ppq) : 0;
}
let cachedMasterLimiterCurve = null;
function getMasterLimiterCurve() {
  if (cachedMasterLimiterCurve) return cachedMasterLimiterCurve;
  const c = new Float32Array(2048);
  for (let i = 0; i < 2048; i++) {
    const x = (i * 2) / 2047 - 1,
      ax = Math.abs(x);
    c[i] = ax <= 0.85 ? x : Math.sign(x) * (0.85 + 0.15 * Math.tanh((ax - 0.85) / 0.15));
  }
  return (cachedMasterLimiterCurve = c);
}
function mkTanhCurve(drive) {
  const c = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) c[i] = Math.tanh(((i * 2) / 1024 - 1) * drive);
  return c;
}
function startNoiseWithRandomOffset(src, startTime, durSec = 0) {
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
function disconnectSafe(a, b = null, c = null) {
  try {
    a?.disconnect?.();
    b?.disconnect?.();
    c?.disconnect?.();
  } catch (_) {}
}
function bindEndedDisconnect(src, outNode, extraA = null, extraB = null, sharedLfo = null, vibGain = null) {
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
const lockNodeChannels = (n, ch = 1) =>
  n ? ((n.channelCount = ch), (n.channelCountMode = 'explicit'), (n.channelInterpretation = 'speakers'), n) : n;
function chainNodes(...nodes) {
  let prev = null;
  for (const n of nodes) if (n) (prev && prev.connect(n), (prev = n));
  return prev;
}
function applyRamps(param, t, steps) {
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
function rampLinear(param, now, target, durSec, startVal = param?.value) {
  if (!param) return;
  param.cancelScheduledValues?.(now);
  param.setValueAtTime?.(startVal, now);
  if (durSec > 0 && param.linearRampToValueAtTime) param.linearRampToValueAtTime(target, now + durSec);
  else param.setValueAtTime?.(target, now + Math.max(0, durSec));
}
function setParamTargetSafe(param, val, t, tc) {
  if (!param) return;
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t);
  else if (t > 0) param.cancelScheduledValues?.(t);
  param.setTargetAtTime(val, t, tc);
}
const applyWave = (osc, wave, fb = 'sawtooth') =>
  wave && osc.setPeriodicWave ? osc.setPeriodicWave(wave) : (osc.type = fb);
function pruneGreater(list, now) {
  let w = 0;
  for (let i = 0; i < list.length; i++) if (list[i] > now) list[w++] = list[i];
  list.length = w;
}
const toAudioBuffer = (ctx, data, sr) => {
  const buf = ctx.createBuffer(1, data.length, sr);
  buf.getChannelData(0).set(data);
  return buf;
};
const mkGain = (ctx, v = 1, ch = 1) => {
  const g = lockNodeChannels(ctx.createGain(), ch);
  g.gain.value = v;
  return g;
};
const mkFilter = (ctx, type, freq = null, q = null, ch = 1) => {
  const f = lockNodeChannels(ctx.createBiquadFilter(), ch);
  f.type = type;
  if (freq !== null) f.frequency.value = freq;
  if (q !== null) f.Q.value = q;
  return f;
};
const mkShaper = (ctx, curve, ch = 1) => {
  const s = lockNodeChannels(ctx.createWaveShaper(), ch);
  s.curve = curve;
  return s;
};
const mkDelay = (ctx, max, v, ch = 1) => {
  const d = lockNodeChannels(ctx.createDelay(max), ch);
  d.delayTime.value = v;
  return d;
};
function synthesizeNoiseData(sr, durSec) {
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
function synthesizeCrackleData(sr) {
  const len = Math.floor(sr * 0.9),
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
function synthesizeSnareData(sr, dur, bodyHz, wireBright, rimAmt) {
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
function fillReverbIrChunk(ch, start, end, irLen, lpInit) {
  let lp = lpInit;
  for (let i = start; i < end; i++) {
    const u = i / irLen;
    lp = lp * (0.35 + u * 0.45) + (Math.random() * 2 - 1) * (0.65 - u * 0.45);
    ch[i] = lp * Math.pow(1 - u, 2.8) * 0.34;
  }
  return lp;
}
function applyReverbEarlyTaps(channels, sr, irLen) {
  for (let c = 0; c < 2; c++)
    for (const [sec, gL, gR] of REVERB_ER_TAPS)
      channels[c][Math.min(irLen - 1, Math.floor(sec * sr))] += c ? gR : gL;
}
const evalLaserWave = (ph, pl) =>
  pl
    ? Math.sin(ph) * 0.62 +
      Math.sin(ph * 2) * 0.24 +
      Math.sin(ph * 3) * 0.18 +
      Math.sin(ph * 4) * 0.08 +
      Math.sin(ph * 5) * 0.06
    : Math.sin(ph) >= 0
      ? 0.72
      : -0.72;
function synthesizeLaserBoltData(sr, baseHz, usePlasma, filterJit, q, includePunch) {
  const len = Math.floor(sr * LASER_PREBAKED_SPEC.durSec),
    out = new Float32Array(len),
    twoPi = 2 * Math.PI;
  const fStart = baseHz * 1.55,
    fMid = baseHz * 0.52,
    fCutStart = clamp(5200 * filterJit, 500, 15000),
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
const synthesizeLaserVariantsData = (sr) => ({
  plasma: LASER_PREBAKED_SPEC.filterJits.map((j, i) =>
    synthesizeLaserBoltData(sr, 1280, true, j, LASER_PREBAKED_SPEC.qValues[i], true)
  ),
  square: synthesizeLaserBoltData(sr, 1280, false, 1, 3.1, false),
});
function synthesizeReverbIrChannels(sr, irSec) {
  const irLen = Math.floor(sr * irSec),
    ch = [new Float32Array(irLen), new Float32Array(irLen)];
  for (let c = 0; c < 2; c++) fillReverbIrChunk(ch[c], 0, irLen, irLen, 0);
  applyReverbEarlyTaps(ch, sr, irLen);
  return ch;
}
const resolveCommsSpeakerKey = (sp) => COMMS_KEYS.find(([n]) => sp.includes(n))?.[1] || 'FOX';
const sumArrayBytes = (arr) => arr.reduce((s, a) => s + (a?.byteLength || 0), 0);
const sumPcmBytes = (arr) =>
  arr.reduce((s, b) => s + (b?.length ? b.length * (b.numberOfChannels || 1) * 4 : 0), 0);

/** Procedural Web Audio API synthesizer + FluidR3_GM IBSF orchestral sampler. */
export class SoundEngine {
  constructor(settings) {
    this.settings = settings;
    this._resetContextClocksAndNodes();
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
      this[SCORE_KEY_PROP[k]] = this._makeScoreState(sync || EMPTY_BGM_SCORE);
      this._scoreLoaded[k] = Boolean(sync);
      this._scorePromises[k] = null;
    }
    this.bgmTracks = this.phase1State.trackMix;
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
    this.waves = Object.fromEntries(
      Object.entries(WAVE_SPECS).map(([name, fn]) => {
        const real = new Float32Array(24),
          imag = new Float32Array(24);
        for (let n = 1; n < 24; n++) [real[n], imag[n]] = fn(n);
        return [name, this.ctx.createPeriodicWave(real, imag, { disableNormalization: false })];
      })
    );
  }
  _resolveReverbDurationSec() {
    if (!isCoarsePointer(globalThis.window)) return isGeckoEngine(globalThis.window) ? 0.65 : 1.25;
    return this.settings?.preset === 'PERFORMANCE' ? 0.42 : 0.65;
  }
  _mkFiltTuple(filt, t) {
    if (!filt) return null;
    const f = lockNodeChannels(this.ctx.createBiquadFilter(), 1);
    f.type = filt[0];
    if (filt[2] !== undefined) f.Q.value = filt[2];
    if (typeof filt[1] === 'number') f.frequency.value = filt[1];
    else applyRamps(f.frequency, t, filt[1]);
    return f;
  }
  _osc(dest, t, dur, wave, freq, gain, filt = null, bgm = false, end = null) {
    const osc = this.ctx.createOscillator(),
      g = this.ctx.createGain();
    if (wave[0] === '@') applyWave(osc, this.waves?.[wave.slice(1)], 'sawtooth');
    else osc.type = wave;
    applyRamps(osc.frequency, t, freq);
    applyRamps(g.gain, t, gain);
    chainNodes(osc, this._mkFiltTuple(filt, t), g, dest);
    bindEndedDisconnect(osc, end ? end[0] : g, end?.[1]);
    if (bgm) this._trackBgmGain(g, t + dur);
    osc.start(t);
    osc.stop(t + dur);
    return osc;
  }
  _bgmOsc(dest, t, dur, wave, freq, gain) {
    return this._osc(dest, t, dur, wave, freq, gain, null, true);
  }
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
  _beginSfx(dur, critical = false, dest = this.sfxGain, needNoise = false) {
    if (!this.ctx || this.muted || (needNoise && !this.noiseBuffer) || !this._canSpawnVoice(critical)) return -1;
    const t = this.ctx.currentTime;
    this._trackVoice(t + dur, dest);
    return t;
  }
  _beginThrottledSfx(prop, cd, dur, needNoise = false) {
    if (!this.ctx || this.muted || (needNoise && !this.noiseBuffer)) return -1;
    const t = this.ctx.currentTime;
    if (t - (this[prop] ?? -10) < cd || !this._canSpawnVoice(false)) return -1;
    this[prop] = t;
    this._trackVoice(t + dur);
    return t;
  }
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
  }
  _makePrebakedSpec(sr) {
    const mob = this.settings?.preset === 'MOBILE';
    return {
      sr,
      noiseDurSec: mob ? 1 : 2,
      irSec: mob ? 0 : this._resolveReverbDurationSec(),
      noise: null,
      crackle: null,
      snareMain: null,
      snareGhost: null,
      lasers: null,
      irChannels: null,
      complete: false,
    };
  }
  prewarmBuffers(sr = 48000) {
    if (this._prebaked?.sr === sr && this._prebaked.complete) return;
    const p = this._makePrebakedSpec(sr);
    p.noise = synthesizeNoiseData(sr, p.noiseDurSec);
    p.crackle = synthesizeCrackleData(sr);
    p.snareMain = synthesizeSnareData(sr, 0.145, 184, 0.68, 0.42);
    p.snareGhost = synthesizeSnareData(sr, 0.095, 208, 0.48, 0.22);
    p.lasers = synthesizeLaserVariantsData(sr);
    p.irChannels = p.irSec > 0 ? synthesizeReverbIrChannels(sr, p.irSec) : null;
    p.complete = true;
    this._prebaked = p;
  }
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
  async prewarmBuffersAsync(sr = 48000, { yieldMs = 16, irChunkSamples = 16384 } = {}) {
    if (this.ctx || (this._prebaked?.sr === sr && this._prebaked.complete)) return false;
    const pre = (this._prebaked = this._makePrebakedSpec(sr));
    const pause = () => new Promise((r) => setTimeout(r, yieldMs));
    const aborted = () => Boolean(this.ctx) || this._prebaked !== pre;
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
  _buildNoiseAndPercussionBuffers(durSec) {
    const sr = this.ctx.sampleRate || 48000,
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
  }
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
  }
  _connectTrackFormant(tr, gainNode, panNode) {
    if (tr.kind !== 'strings' && tr.kind !== 'lead_strings' && tr.kind !== 'trumpet')
      return void gainNode.connect(panNode);
    const isTp = tr.kind === 'trumpet',
      isV = tr.name?.toLowerCase().includes('viola');
    const fm = mkFilter(this.ctx, 'peaking', isTp ? 1380 : isV ? 235 : 295, isTp ? 1.4 : 1.15, 1);
    fm.gain.value = this.bgmSynthMode === 'ORCHESTRAL' ? 0 : isTp ? 3.2 : 2.8;
    tr.formantNode = fm;
    chainNodes(gainNode, fm, panNode);
  }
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
  }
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
  }
  _initDesktopReverbAndDelay() {
    const c = this.ctx,
      sr = c.sampleRate || 48000,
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
    }, 16);
  }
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
  }
  _startEngineOsc(wave, fallback, freq, dest) {
    const osc = this.ctx.createOscillator();
    if (wave) applyWave(osc, this.waves?.[wave], fallback);
    else osc.type = fallback;
    osc.frequency.value = freq;
    if (dest) osc.connect(dest);
    osc.start();
    return osc;
  }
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
  }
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
  }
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
  }
  _getScoreStates() {
    return SCORE_STATE_PROPS.map((p) => this[p]);
  }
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
  }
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
  }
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
  }
  dispose() {
    if (this._visBound && this._onVisibilityChange && typeof document !== 'undefined')
      document.removeEventListener?.('visibilitychange', this._onVisibilityChange);
    if (this._deviceChangeBound && this._onDeviceChange)
      globalThis.navigator?.mediaDevices?.removeEventListener?.('devicechange', this._onDeviceChange);
    this._visBound = this._isGecko = this._deviceChangeBound = false;
    this._onVisibilityChange = this._onDeviceChange = this._prebaked = null;
    this._teardownContext();
  }
  syncPresetGraph() {
    const nextPreset = this.settings.preset === 'MOBILE' ? 'MOBILE' : 'DESKTOP';
    if (!this.ctx || this._graphPreset === nextPreset) return false;
    this._teardownContext();
    this.init();
    return true;
  }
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
  }
  init() {
    if (this.ctx) {
      if (!this.muted && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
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
        gain: 1,
        pan: t.pan,
        gainNode: null,
        panNode: null,
      })),
    };
  }
  getScoreState(isBoss = false, level = 1) {
    if (typeof isBoss === 'string' && SCORE_KEY_PROP[isBoss]) return this[SCORE_KEY_PROP[isBoss]];
    if (level === 3) return isBoss ? this.boss3State : this.level3State;
    if (level === 2) return isBoss ? this.boss2State : this.level2State;
    return isBoss ? this.bossState : this.phase1State;
  }
  resetBgm() {
    this.flushBgmVoices({ keepMuted: this._fastForwardMuted || this._silentSeek, fadeSec: 0 });
    if (this._connectedScoreState) this._setScoreBusConnected(this._connectedScoreState, false);
    this._connectedScoreState = this.activeBgmBoss = this.activeScoreState = null;
    this._bgmSwitchAt = this._bgmXfadeEnd = 0;
    this._bgmResyncPending = false;
    const lg = this._bgmLogical;
    if (lg) {
      lg.trackKey = lg.lastSimTime = null;
      lg.playing = false;
      lg.trackStartSimTime = lg.songTimeSec = lg.loopDurSec = lg.xfadeUntilSimTime = lg.xfadeDurSec = 0;
    }
    if (this.bgmXfadeGain?.gain && this.ctx) rampLinear(this.bgmXfadeGain.gain, this.ctx.currentTime, 1, 0, 1);
    this._resetScoreStates(false);
  }
  setBgmEq(lowDb, midDb, highDb) {
    if (this.bgmEqLow?.gain) this.bgmEqLow.gain.value = clamp(lowDb, -12, 12);
    if (this.bgmEqMid?.gain) this.bgmEqMid.gain.value = clamp(midDb, -12, 12);
    if (this.bgmEqHigh?.gain) this.bgmEqHigh.gain.value = clamp(highDb, -12, 12);
  }
  setTrackState(idx, patch, isBoss = false, level = 1) {
    const tr = this.getScoreState(isBoss, level).trackMix[idx];
    if (!tr) return;
    if (patch.mute !== undefined) tr.mute = Boolean(patch.mute);
    if (patch.gain !== undefined) tr.gain = clamp(patch.gain, 0, 2);
    if (patch.pan !== undefined) tr.pan = clamp(patch.pan, -1, 1);
    if (tr.gainNode) tr.gainNode.gain.value = tr.mute ? 0 : tr.gain;
    if (tr.panNode) tr.panNode.pan.value = clamp(tr.pan, -0.95, 0.95);
  }
  applyVolumes() {
    if (!this.ctx || !this.master) return;
    if (this.muted && this.ctx.state === 'running') this.ctx.suspend?.().catch(() => {});
    else if (!this.muted && this.ctx.state === 'suspended') this.ctx.resume?.().catch(() => {});
    const v = (val, def) => (Number.isFinite(val) ? val : def),
      volSfx = v(this.settings.volSfx, 0.9);
    const revMix = this.settings.sfxReverbMix ?? 0.22;
    this.master.gain.value = this.muted ? 0 : v(this.settings.volMaster, 0.85) * 0.62;
    this.sfxGain.gain.value = volSfx;
    if (this.subGain) this.subGain.gain.value = volSfx * (this.settings.sfxSubGain ?? 0.95);
    if (this.reverbSend) this.reverbSend.gain.value = revMix;
    if (this.convolver && this.revLpf && this.comp && revMix > 0.001 !== this.convolverConnected) {
      const op = revMix > 0.001 ? 'connect' : 'disconnect';
      this.revLpf[op](this.convolver);
      this.convolver[op](this.comp);
      this.convolverConnected = revMix > 0.001;
    }
    if (this.delaySend) this.delaySend.gain.value = this.settings.sfxDelayMix ?? 0.14;
    this.bgmGain.gain.value = this.bgmEnabled ? v(this.settings.volBgm, 0.85) * 0.85 : 0;
    this.commsGain.gain.value = v(this.settings.volComms, 0.85) * 1.15;
  }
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
  }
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
        (rampLinear(g, now, 0, 0.012), setTimeout(() => disconnectSafe(stolen.gainNode), 25)?.unref?.());
      else (g?.setValueAtTime?.(0, now), disconnectSafe(stolen.gainNode));
      this.stolenVoices++;
    }
    this.droppedVoices++;
    return true;
  }
  _sfxOut() {
    return this._currentVoiceBus || this._currentVoiceDest || this.sfxGain;
  }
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
    if (this.voiceEndTimes.length >= (this.settings.audioMaxVoices ?? 32)) {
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
    const bus =
      this.voiceEndTimes.length >= Math.floor(cap * 0.6) && this.ctx.createGain ? this.ctx.createGain() : null;
    if (bus && dest) bus.connect?.(dest);
    this._currentVoiceBus = bus;
    this._currentVoiceDest = dest;
    this.voiceEndTimes.push(stopTime);
    this._voiceMeta.push({ endAt: stopTime, critical: this._pendingVoiceCritical, gainNode: bus });
    if (this.voiceEndTimes.length > this.peakVoices) this.peakVoices = this.voiceEndTimes.length;
  }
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
      maxVoices: this.settings.audioMaxVoices ?? 32,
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
  }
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
  }
  _createSpatialSink(panX = 0, dist = 0) {
    const spOn = this.settings.audioSpatial !== false && this.settings.preset !== 'MOBILE';
    const d = spOn ? Math.max(0, dist) : 0,
      cPan = clamp(panX, -0.92, 0.92);
    const atten = d > 0 ? clamp(1 / (1 + d * 0.014 + d * d * 0.0001), 0.12, 1) : 1;
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = cPan;
    pan.connect(this._sfxOut());
    if (!spOn || (d <= 0.5 && Math.abs(cPan) < 0.15)) return { sink: pan, rootOut: pan, wetOut: null, atten };
    const airLpf = mkFilter(
      this.ctx,
      'lowpass',
      clamp((18000 * (1 - Math.abs(cPan) * 0.22)) / (1 + d * 0.048), 980, 18000),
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
  }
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
  }
  _playCrackleLayer(dest, t, delay, gainAmt, dur, rate = 1) {
    this._nse(dest, t + delay, dur + 0.015, atk(gainAmt, 0.01, dur), null, {
      buf: this.crackleBuffer || this.noiseBuffer,
      rate,
    });
  }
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
  }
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
    setParamTargetSafe(this.engineGain.gain, 0, t, 0.04);
    if (this.jetGain) setParamTargetSafe(this.jetGain.gain, 0, t, 0.04);
    this._lastBoostAmt = null;
    this._lastPaused = true;
    if (this._engineRunning && !this._engineIdleTimer) {
      this._engineIdleTimer = setTimeout(() => ((this._engineIdleTimer = null), this._stopEngineSources()), 350);
      this._engineIdleTimer?.unref?.();
    }
  }
  setPauseDuck(active) {
    const gp = this.bgmDuckGain?.gain;
    if (!this.ctx || !gp) return false;
    const paused = Boolean(active);
    setParamTargetSafe(gp, paused ? 0.3 : 1, this.ctx.currentTime || 0, paused ? 0.14 : 0.12);
    if (paused) this.flushBgmVoices({ keepMuted: this._fastForwardMuted || this._silentSeek });
    this._bgmResyncPending = true;
    return true;
  }
  _trackBgmGain(gainNode, endAt) {
    if (gainNode) this._bgmActiveGains.push({ gainNode, endAt, priority: this._currentBgmPriority });
  }
  _tryStealBgmVoice(now, inPrio) {
    let victimIdx = -1,
      loPrio = Infinity,
      soonest = Infinity;
    for (let i = 0; i < this._bgmActiveGains.length; i++) {
      const e = this._bgmActiveGains[i],
        p = e?.priority ?? 1;
      if (!e?.gainNode || e.endAt <= now) continue;
      if (p <= inPrio && (p < loPrio || (p === loPrio && e.endAt < soonest)))
        ((loPrio = p), (soonest = e.endAt), (victimIdx = i));
    }
    if (victimIdx < 0) return false;
    const [victim] = this._bgmActiveGains.splice(victimIdx, 1);
    this._silenceBgmGain(victim.gainNode, now, 0.012);
    if (this.bgmVoiceEndTimes.length) {
      let endIdx = 0;
      for (let i = 1; i < this.bgmVoiceEndTimes.length; i++)
        if (this.bgmVoiceEndTimes[i] < this.bgmVoiceEndTimes[endIdx]) endIdx = i;
      this.bgmVoiceEndTimes.splice(endIdx, 1);
    }
    this.stolenBgmVoices++;
    return true;
  }
  _setBgmSyncGate(target, rampSec = 0.012) {
    if (this.ctx && this.bgmSyncGain?.gain)
      rampLinear(this.bgmSyncGain.gain, this.ctx.currentTime || 0, target, rampSec);
  }
  _silenceBgmGain(gainNode, now, fade, pending = null) {
    rampLinear(gainNode.gain, now, fade > 0 ? 0.0001 : 0, fade);
    if (fade <= 0) disconnectSafe(gainNode);
    else if (pending) pending.push(gainNode);
    else setTimeout(() => disconnectSafe(gainNode), Math.ceil(fade * 1000) + 18)?.unref?.();
  }
  flushBgmVoices({ keepMuted = false, fadeSec = 0.012 } = {}) {
    if (!this.ctx) return ((this._bgmActiveGains.length = this.bgmVoiceEndTimes.length = 0), 0);
    const now = this.ctx.currentTime || 0,
      fade = Math.max(0, fadeSec),
      pending = fade > 0 ? [] : null;
    let flushed = 0;
    for (const { gainNode, endAt } of this._bgmActiveGains) {
      if (!gainNode || endAt <= now) continue;
      this._silenceBgmGain(gainNode, now, fade, pending);
      flushed++;
    }
    this._bgmActiveGains.length = this.bgmVoiceEndTimes.length = 0;
    if (pending?.length)
      setTimeout(() => pending.forEach((n) => disconnectSafe(n)), Math.ceil(fade * 1000) + 18)?.unref?.();
    this._setBgmSyncGate(keepMuted ? 0 : 1, fade > 0 ? fade : 0);
    return flushed;
  }
  setSimSpeed(speedMul = 1) {
    const next = Number.isFinite(Number(speedMul)) ? clamp(Number(speedMul), 0.05, 8) : 1;
    const wantFf = next > 2.001,
      changed = Math.abs(next - this._simSpeed) > 1e-4;
    this._simSpeed = next;
    if (wantFf && !this._fastForwardMuted) {
      this._fastForwardMuted = this._bgmResyncPending = true;
      this.silenceEngine();
      this.flushBgmVoices({ keepMuted: true });
    } else if (!wantFf && this._fastForwardMuted) {
      this._fastForwardMuted = false;
      this._bgmResyncPending = true;
      if (!this._silentSeek) this._setBgmSyncGate(1, 0.02);
    } else if (changed && !wantFf) this._bgmResyncPending = true;
    return next;
  }
  setSilentSeek(active) {
    const next = Boolean(active);
    if (next === this._silentSeek) return next;
    this._silentSeek = next;
    this._bgmResyncPending = true;
    if (next) (this.silenceEngine(), this.flushBgmVoices({ keepMuted: true, fadeSec: 0 }));
    else if (!this._fastForwardMuted) this._setBgmSyncGate(1, 0.02);
    return next;
  }
  resyncBgm(simTimeSec = null) {
    this._bgmResyncPending = true;
    if (Number.isFinite(simTimeSec) && this._bgmLogical?.playing && this._bgmLogical.trackKey)
      this._updateLogicalBgm(true, this._bgmLogical.isBoss, this._bgmLogical.level, simTimeSec);
    if (this.ctx && !this._silentSeek && !this._fastForwardMuted) this.flushBgmVoices({ keepMuted: false });
  }
  _setGainRamp(param, target, t, tc, resumed) {
    if (resumed && param?.linearRampToValueAtTime && t > 0) rampLinear(param, t, target, 0.05, 0);
    else setParamTargetSafe(param, target, t, tc);
  }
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
  }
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
    const same = !resumed && this._lastBoostAmt !== null && Math.abs(boostAmt - this._lastBoostAmt) < 0.01;
    if (same && paused === this._lastPaused && ducked === this._lastDucked && t - this._lastThrustAt < 0.08)
      return;
    this._lastBoostAmt = boostAmt;
    this._lastPaused = paused;
    this._lastDucked = ducked;
    this._lastThrustAt = t;
    this._applyEngineParams(clamp((boostAmt + 0.4) / 1.4, 0, 1.15), ducked, paused, t, resumed);
  }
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
        rate = (baseFreq / 1280) * pitchJit * heatShift,
        gain = this.ctx.createGain();
      src.buffer = buf;
      if (src.playbackRate) src.playbackRate.value = clamp(rate, 0.45, 2.2);
      gain.gain.value = gainScale;
      chainNodes(src, gain, panner, this._sfxOut());
      bindEndedDisconnect(src, panner, gain);
      src.start(st);
      src.stop(st + 0.132 / Math.max(0.5, rate) + 0.01);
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
  }
  playLaser(tier, panX = 0) {
    const t = this._beginSfx(0.14, false);
    if (t < 0) return;
    const vIdx = this.laserRR++ % 4,
      pitchJit = [1, 1.032, 0.976, 1.015][vIdx];
    const heatShift = 1 + Math.min(0.18, this.burstHeat * 0.024),
      hasPre = Boolean(this.laserPlasmaBufs?.length);
    this.burstHeat = Math.min(8, this.burstHeat + 1);
    if (!hasPre) {
      this._playSubPunch(t, 210 * pitchJit, 54, 0.22, 0.07);
      this._playTransient(this._sfxOut(), t, 4200 * pitchJit, 2.4, 0.15, 0.01);
    }
    for (const bolt of LASER_BOLT_PATTERNS[tier <= 1 ? 1 : tier === 2 ? 2 : 3])
      this._playLaserBolt(t, bolt, panX, vIdx, pitchJit, heatShift, hasPre);
  }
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
  }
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
  }
  playArmorRicochet(panX = 0, dist = 35) {
    const t = this._beginThrottledSfx('lastArmorRicochetAt', 0.085, 0.075);
    if (t < 0) return;
    const j = 0.92 + (Math.sin(t * 73.1) + 1) * 0.08,
      { sink, rootOut, wetOut } = this._createSpatialSink(panX, dist);
    this._playTransient(sink, t, 3100 * j, 2.6, 0.048, 0.01);
    this._playModalHit(sink, t, [1680 * j, 2760 * j, 4120 * j], 0.055, 0.068, rootOut, wetOut);
  }
  playDopplerFlyby(panX = 0, metallic = true) {
    const t = this._beginSfx(0.46, false, this.sfxGain, true);
    if (t < 0) return;
    const sPan = clamp(panX, -0.92, 0.92),
      pan = this.ctx.createStereoPanner();
    applyRamps(pan.pan, t, [sPan, clamp(-sPan * 0.88, -0.92, 0.92), 0.44, 'l']);
    pan.connect(this._sfxOut());
    this._nse(pan, t, 0.46, atk(0.32, 0.11, 0.45), ['bandpass', [1950, 880, 0.16, 'e', 185, 0.44, 'e'], 2.4], {
      end: [pan],
    });
    if (metallic) this._osc(pan, t, 0.32, '@turbine', exp(340, 0.3, 96), exp(0.11, 0.31), ['lowpass', 1050]);
  }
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
  }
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
  }
  playRingChime(isUpgrade = false) {
    const notes = isUpgrade ? [523.25, 659.25, 783.99, 1046.5, 1318.5] : [587.33, 880, 1174.66];
    const t = this._beginSfx(notes.length * 0.048 + 0.26, true);
    if (t < 0) return;
    notes.forEach((freq, i) => {
      const st = t + i * 0.048,
        g = this.ctx.createGain();
      applyRamps(g.gain, st, atk(0.16, 0.005, 0.24));
      g.connect(this._sfxOut());
      for (const [type, f, first] of [
        ['triangle', freq, true],
        ['sine', freq * 2.002, false],
      ]) {
        const osc = this.ctx.createOscillator();
        osc.type = type;
        osc.frequency.setValueAtTime(f, st);
        osc.connect(g);
        if (first) bindEndedDisconnect(osc, g);
        osc.start(st);
        osc.stop(st + 0.25);
      }
    });
  }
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
  }
  playLowShieldAlert() {
    const t = this._beginThrottledSfx('lastLowShieldAt', 1.8, 0.2);
    if (t < 0) return;
    for (const off of [0, 0.11])
      this._osc(this._sfxOut(), t + off, 0.085, 'square', [880, 660, 0.04, 's'], exp(0.075, 0.08));
  }
  playUiClick(pitch = 940) {
    const t = this._beginSfx(0.06, false);
    if (t >= 0) this._osc(this._sfxOut(), t, 0.06, 'triangle', exp(pitch, 0.045, pitch * 1.4), exp(0.11, 0.055));
  }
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
        filt = ['lowpass', [850, 3200, 0.035, 'l', 1350, d, 'e']];
      for (const det of [-0.0025, 0.0025])
        this._osc(this._sfxOut(), st, d + 0.02, '@trumpet', freq * (1 + det), atk(0.11, 0.022, d), filt);
    });
  }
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
  }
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
  }
  _scheduleEnsemble(dest, t, totalDur, hz, durSec, specKey, filt, gain, mob) {
    const [wave, fb, deskMuls, scoop, vib, pad] = ENSEMBLE_SPECS[specKey];
    const lp = this._mkFiltTuple(filt, t),
      g = this.ctx.createGain(),
      stopAt = t + totalDur + pad;
    applyRamps(g.gain, t, gain);
    chainNodes(lp, g, dest);
    this._trackBgmGain(g, stopAt);
    let vibG = null;
    if (vib && !mob && durSec > 0.28 && this.sharedVibLfo) {
      vibG = this.ctx.createGain();
      applyRamps(vibG.gain, t, [0, hz * vib, 0.14, 'l']);
      this.sharedVibLfo.connect(vibG);
    }
    const muls = mob ? [1] : deskMuls;
    muls.forEach((mul, i) => {
      const osc = this.ctx.createOscillator(),
        f = hz * mul,
        vFb = specKey === 'bass' && i === 1 ? 'square' : fb;
      if (wave) applyWave(osc, this.waves?.[wave], vFb);
      else osc.type = vFb;
      if (scoop) applyRamps(osc.frequency, t, exp(f * scoop[0], scoop[1], f));
      else osc.frequency.setValueAtTime(f, t);
      if (vibG) vibG.connect(osc.frequency);
      osc.connect(lp);
      if (i === muls.length - 1) bindEndedDisconnect(osc, g, null, null, vibG ? this.sharedVibLfo : null, vibG);
      osc.start(t);
      osc.stop(stopAt);
    });
  }
  _scheduleDkcShaker(dest, t, vel) {
    this._nse(dest, t, 0.065, atk(Math.max(0.002, 0.085 * vel), 0.009, 0.058), ['highpass', [5400], 0.9], {
      bgm: true,
    });
  }
  _scheduleBgmTimpani(dest, t, hz, durSec, vel, mob) {
    const d = clamp(durSec + 0.12, 0.34, 0.95);
    this._playTransient(dest, t, 380, 1.4, 0.2 * vel, 0.024);
    const modes = mob
      ? [[1, 0.34, 1]]
      : [
          [1, 0.32, 1],
          [1.504, 0.15, 0.58],
          [1.984, 0.075, 0.36],
        ];
    modes.forEach(([r, amp, dec], i) =>
      this._bgmOsc(
        dest,
        t,
        d * dec + 0.02,
        i ? 'sine' : 'triangle',
        exp(hz * r * 1.075, 0.042, hz * r),
        exp(Math.max(0.002, amp * vel), d * dec)
      )
    );
    this._bgmOsc(
      this.subGain || dest,
      t,
      d + 0.02,
      'sine',
      exp(hz * 1.04, 0.04, hz),
      exp(Math.max(0.002, 0.238 * vel * this.settings.volBgm), d)
    );
  }
  _scheduleBgmSnare(dest, t, vel, g) {
    const d = g ? 0.092 : 0.14;
    return this._nse(dest, t, d + 0.01, exp(Math.max(0.002, (g ? 0.2 : 0.396) * vel), d), null, {
      buf: g ? this.snareGhostBuf : this.snareMainBuf,
      rate: 0.986 + Math.random() * 0.028,
      bgm: true,
      randomOff: false,
    });
  }
  _scheduleBgmBongo(dest, t, hz, vel, lo) {
    const f = clamp(hz, lo ? 115 : 240, lo ? 250 : 520),
      d = lo ? 0.22 : 0.14;
    this._playTransient(dest, t, lo ? 680 : 1550, 1.6, 0.15 * vel, 0.015);
    return this._bgmOsc(
      dest,
      t,
      d + 0.015,
      'sine',
      exp(f * 1.48, 0.038, f),
      exp(Math.max(0.002, (lo ? 0.28 : 0.23) * vel), d)
    );
  }
  _scheduleBgmPercExtra(k, dest, t, hz, durSec, vel, mob) {
    if (k === 'snare' || k === 'snare_ghost') return this._scheduleBgmSnare(dest, t, vel, k === 'snare_ghost');
    if (k === 'bongo_hi' || k === 'bongo_lo') return this._scheduleBgmBongo(dest, t, hz, vel, k === 'bongo_lo');
    const d = clamp(durSec * 1.15, 0.16, 0.44);
    this._playTransient(dest, t, 1450, 2.2, 0.14 * vel, 0.011);
    this._bgmOsc(dest, t, d + 0.015, 'sine', exp(hz * 1.015, 0.008, hz), exp(Math.max(0.002, 0.24 * vel), d));
    if (!mob) this._bgmOsc(dest, t, 0.08, 'sine', hz * 3.98, exp(Math.max(0.002, 0.08 * vel), 0.068));
  }
  _scheduleBgmWind(k, dest, t, hz, durSec, vel, mob) {
    if (k === 'trumpet') {
      const td = durSec + 0.035,
        bp = clamp(1800 + vel * 3200, 1800, 5200);
      if (vel > 0.45 && !mob) this._playTransient(dest, t, 2400, 2.2, 0.028 * vel, 0.012);
      const filt = [
        'lowpass',
        [620, bp, Math.min(0.042, durSec * 0.28), 'l', clamp(bp * 0.48, 1200, 2400), td, 'e'],
        1.9,
      ];
      return this._scheduleEnsemble(
        dest,
        t,
        td,
        hz,
        durSec,
        'trumpet',
        filt,
        adsr(Math.max(0.002, 0.145 * vel), 0.014, 0.86, Math.max(0.02, durSec * 0.8), td),
        mob
      );
    }
    if (k === 'bass') {
      const td = durSec + 0.025;
      this._scheduleEnsemble(
        dest,
        t,
        td,
        hz,
        durSec,
        'bass',
        ['lowpass', exp(clamp(1100 + vel * 1200, 1100, 2400), td, 280), 2.85],
        exp(Math.max(0.002, 0.24 * vel), td),
        mob
      );
      return this._bgmOsc(
        this.subGain || dest,
        t,
        td + 0.015,
        'triangle',
        hz,
        exp(Math.max(0.002, 0.272 * vel * this.settings.volBgm), td)
      );
    }
    if (k === 'dkc_pad') {
      const td = durSec + 0.18,
        a = Math.min(0.11, durSec * 0.35);
      return this._scheduleEnsemble(
        dest,
        t,
        td,
        hz,
        durSec,
        'dkc_pad',
        ['lowpass', [1150, 1850, Math.min(0.18, durSec * 0.4), 'l', 780, td, 'e'], 0.85],
        adsr(Math.max(0.002, 0.088 * vel), a, 0.85, Math.max(a + 0.01, durSec * 0.85), td),
        mob
      );
    }
    const td = durSec + 0.09;
    this._playTransient(dest, t, 2300, 1.35, 0.07 * vel, 0.036);
    this._scheduleEnsemble(
      dest,
      t,
      td,
      hz,
      durSec,
      'pan_flute',
      ['lowpass', exp(2800, td, 1800), 1.1],
      adsr(Math.max(0.002, 0.175 * vel), 0.026, 0.88, Math.max(0.03, durSec * 0.8), td),
      mob
    );
  }
  _scheduleSynthNote(tr, dest, t, midi, durSec, vel, mob) {
    const hz = midiToHz(midi),
      k = tr.kind;
    if (k === 'shaker') return this._scheduleDkcShaker(dest, t, vel);
    if (k === 'timpani') return this._scheduleBgmTimpani(dest, t, hz, durSec, vel, mob);
    if (k === 'snare' || k === 'snare_ghost' || k === 'bongo_hi' || k === 'bongo_lo' || k === 'marimba')
      return this._scheduleBgmPercExtra(k, dest, t, hz, durSec, vel, mob);
    if (k === 'trumpet' || k === 'bass' || k === 'dkc_pad' || k === 'pan_flute')
      return this._scheduleBgmWind(k, dest, t, hz, durSec, vel, mob);
    const lead = k === 'lead_strings',
      td = durSec + Math.min(0.055, durSec * 0.35);
    const bp = clamp((lead ? 4800 : 3400) * (0.65 + 0.55 * vel), 1400, 7200),
      a = clamp(durSec * 0.16, 0.014, 0.036);
    const filt = [
      'lowpass',
      [bp * 0.58, bp, Math.min(0.032, durSec * 0.28), 'l', bp * 0.52, td, 'e'],
      lead ? 1.35 : 0.95,
    ];
    const gain = adsr(
      Math.max(0.002, (lead ? 0.135 : 0.095) * vel),
      a,
      0.86,
      Math.max(a + 0.005, durSec * 0.78),
      td
    );
    this._scheduleEnsemble(
      dest,
      t,
      td,
      hz,
      durSec,
      tr.name?.toLowerCase().includes('viola') || midi < 60 ? 'viola' : 'violin',
      filt,
      gain,
      mob
    );
  }
  _scheduleSampledNote(dest, tr, t, midi, durSec, vel) {
    if (this.bgmSynthMode !== 'ORCHESTRAL' || !this._soundBank) return false;
    const match = selectSoundBankZone(this._soundBank, tr.kind, midi);
    const buf = match && getZoneAudioBuffer(this._soundBank, match.zone, this.ctx);
    if (!buf) return false;
    const { zone, playbackRate } = match,
      [, envGain, attack, release, minDur] = BGM_KIND_CFG[tr.kind] || BGM_KIND_CFG.strings;
    const peak = Math.max(0.002, envGain * zone.gain * (0.2 + 0.8 * clamp(vel, 0.04, 1)));
    const src = this.ctx.createBufferSource(),
      g = this.ctx.createGain();
    src.buffer = buf;
    src.playbackRate?.setValueAtTime?.(playbackRate, t);
    if (zone.looped)
      ((src.loop = true),
        (src.loopStart = zone.loopStart / zone.sampleRate),
        (src.loopEnd = zone.loopEnd / zone.sampleRate));
    const natDur = zone.numSamples / (zone.sampleRate * playbackRate);
    const holdDur = zone.looped ? Math.max(minDur, durSec) : Math.min(natDur, Math.max(minDur, durSec));
    const relStart = Math.max(t + attack, t + holdDur);
    const stopAt = zone.looped ? relStart + release : Math.min(t + natDur, relStart + release);
    applyRamps(g.gain, t, [
      0.0005,
      peak,
      attack,
      'l',
      peak,
      relStart - t,
      's',
      0.0005,
      Math.max(relStart + 0.015, stopAt) - t,
      'e',
    ]);
    chainNodes(src, g, dest);
    bindEndedDisconnect(src, g);
    this._trackBgmGain(g, stopAt + 0.02);
    src.start(t);
    src.stop(stopAt + 0.02);
    return true;
  }
  _scheduleMidiEvent(tr, t, midi, durSec, vel) {
    if (tr.mute || tr.gain <= 0 || vel <= 0.001) return;
    const now = this.ctx.currentTime,
      mob = this.settings.preset === 'MOBILE',
      prio = BGM_KIND_CFG[tr.kind]?.[0] ?? 1;
    pruneGreater(this.bgmVoiceEndTimes, now);
    let w = 0;
    for (let i = 0; i < this._bgmActiveGains.length; i++)
      if (this._bgmActiveGains[i].endAt > now) this._bgmActiveGains[w++] = this._bgmActiveGains[i];
    this._bgmActiveGains.length = w;
    if (this.bgmVoiceEndTimes.length >= (mob ? 16 : 30) && !this._tryStealBgmVoice(now, prio))
      return void this.droppedBgmVoices++;
    this.bgmVoiceEndTimes.push(t + durSec);
    if (this.bgmVoiceEndTimes.length > this.peakBgmVoices) this.peakBgmVoices = this.bgmVoiceEndTimes.length;
    const v = tr.gainNode ? vel : vel * tr.gain,
      dest = tr?.gainNode || this.bgmDuckGain || this.bgmGain;
    this._inBgmSchedule = true;
    this._currentBgmPriority = prio;
    try {
      if (!this._scheduleSampledNote(dest, tr, t, midi, durSec, v))
        this._scheduleSynthNote(tr, dest, t, midi, durSec, v, mob);
    } finally {
      this._inBgmSchedule = false;
    }
  }
  _resolveBgmLookaheadSec() {
    const lat = (this.ctx?.baseLatency || 0) + (this.ctx?.outputLatency || 0);
    return clamp(lat * 2, this._isGecko ? 0.16 : 0.12, 0.25);
  }
  _scheduleTrackWindow(evs, cur, mixEntry, loopStart, now, secPerTick, winEndTick) {
    const isFlat = evs instanceof Int32Array,
      count = isFlat ? evs.length >>> 2 : evs.length;
    while (cur < count) {
      const off = cur * 4,
        tk = isFlat ? evs[off] : evs[cur][0];
      if (tk > winEndTick) break;
      const midi = isFlat ? evs[off + 1] : evs[cur][1],
        durTk = isFlat ? evs[off + 2] : evs[cur][2],
        velRaw = isFlat ? evs[off + 3] : evs[cur][3];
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
    for (let i = 0; i < st.score.tracks.length; i++)
      st.cursors[i] = this._scheduleTrackWindow(
        st.score.tracks[i].events,
        st.cursors[i],
        st.trackMix[i],
        st.loopStart,
        now,
        secPerTick,
        winEndTick
      );
  }
  _advanceScore(st, now, stepSecPerTick, stepLoopDur) {
    const lookAhead = now + this._resolveBgmLookaheadSec();
    if (lookAhead >= st.loopStart + stepLoopDur) {
      this._scheduleScoreWindow(st, now, stepSecPerTick, st.score.totalTicks);
      st.loopStart += stepLoopDur;
      st.cursors.fill(0);
    }
    this._scheduleScoreWindow(st, now, stepSecPerTick, (lookAhead - st.loopStart) / stepSecPerTick);
  }
  _updateSyncedMidiScore(st) {
    const now = this.ctx.currentTime,
      { score } = st;
    if (!score.tracks.length) return;
    const secPerTick = 60 / (score.bpm * score.ppq),
      loopDur = score.totalTicks * secPerTick;
    if (!(loopDur > 0)) return;
    const speedMul = this._simSpeed || 1,
      songTimeSec = this._bgmLogical?.songTimeSec ?? 0;
    let needResync = this._bgmResyncPending || st.loopStart === null || st.syncedSpeed !== speedMul;
    if (!needResync) {
      const raw = ((((now - st.loopStart) * speedMul) % loopDur) + loopDur) % loopDur;
      if (Math.abs(wrapCircularDrift(raw - songTimeSec, loopDur)) / speedMul > 0.045) needResync = true;
    }
    if (needResync) {
      if (st.loopStart !== null) this.flushBgmVoices({ keepMuted: false });
      const targetTick = secPerTick > 0 ? songTimeSec / secPerTick : 0;
      for (let ti = 0; ti < score.tracks.length; ti++)
        st.cursors[ti] = lowerBoundMidiTick(score.tracks[ti].events, targetTick);
      st.loopStart = now - songTimeSec / speedMul;
      st.syncedSpeed = speedMul;
      this._bgmResyncPending = false;
      this.bgmResyncCount++;
    }
    st.lastTickTime = now;
    this._advanceScore(st, now, secPerTick / speedMul, loopDur / speedMul);
  }
  _updateMidiScore(st) {
    const now = this.ctx.currentTime,
      { score } = st;
    if (!score.tracks.length) return;
    const secPerTick = 60 / (score.bpm * score.ppq),
      loopDur = score.totalTicks * secPerTick;
    if (st.loopStart === null || now - st.loopStart > loopDur + 0.5)
      ((st.loopStart = now + 0.04), (st.syncedSpeed = 1), st.cursors.fill(0));
    else if (st.lastTickTime > 0 && now - st.lastTickTime > 0.25) st.loopStart += now - st.lastTickTime;
    st.lastTickTime = now;
    this._advanceScore(st, now, secPerTick, loopDur);
  }
  duckForComms() {
    this._duckMix(0.62, 0.12, 0.55);
  }
  crossfadeBgm(durSec = 0.8, simTimeSec = null) {
    const half = Math.max(0.12, durSec * 0.45),
      total = Math.max(0.25, durSec),
      synced = Number.isFinite(simTimeSec);
    if (this._bgmLogical && synced)
      ((this._bgmLogical.xfadeUntilSimTime = simTimeSec + half), (this._bgmLogical.xfadeDurSec = total));
    if (!this.ctx || !this.bgmXfadeGain) return;
    if (this._fastForwardMuted || this._silentSeek) return void (this._bgmSwitchAt = this._bgmXfadeEnd = 0);
    const now = this.ctx.currentTime,
      rate = synced ? this._simSpeed || 1 : 1,
      wallHalf = half / rate,
      g = this.bgmXfadeGain.gain;
    rampLinear(g, now, 0.04, wallHalf, clamp(g.value, 0.04, 1));
    this._bgmSwitchAt = now + wallHalf;
    this._bgmXfadeEnd = now + total / rate;
  }
  playStinger(kind = 'approach') {
    const isV = kind === 'victory',
      dur = isV ? 0.75 : 0.9,
      t = this._beginSfx(dur, true);
    if (t < 0) return;
    const filt = ['lowpass', [isV ? 2400 : 720, isV ? 3600 : 1450, dur * 0.45, 'l']];
    for (const f of isV ? [261.63, 329.63, 392, 523.25] : [55, 82.41, 110])
      this._osc(this._sfxOut(), t, dur + 0.02, '@trumpet', f, atk(0.075, 0.08, dur), filt);
  }
  _syncLogicalSongTime(lg, score, trackKey, t) {
    const loopDur = (lg.loopDurSec = resolveScoreLoopDurSec(score, trackKey));
    if (Number.isFinite(t)) {
      const elapsed = Math.max(0, t - lg.trackStartSimTime);
      lg.songTimeSec = loopDur > 0 ? elapsed % loopDur : elapsed;
    }
  }
  _hydrateScoreState(target, score) {
    const fresh = this._makeScoreState(score);
    Object.assign(target, {
      score: fresh.score,
      cursors: fresh.cursors,
      trackMix: fresh.trackMix,
      loopStart: null,
      lastTickTime: 0,
      syncedSpeed: 1,
      _busesReady: false,
    });
    if (target === this.phase1State) this.bgmTracks = target.trackMix;
    if (this.ctx && this._connectedScoreState === target) this._setScoreBusConnected(target, true);
    const lg = this._bgmLogical;
    if (lg?.trackKey && this.getScoreState(lg.trackKey) === target)
      (this._syncLogicalSongTime(lg, score, lg.trackKey, lg.lastSimTime), (this._bgmResyncPending = true));
  }
  _loadCached(done, box, key, fn) {
    return done
      ? Promise.resolve(true)
      : (box[key] ||= fn().then(
          () => true,
          () => ((box[key] = null), false)
        ));
  }
  ensureScore(key) {
    const k = key === 'level1' ? 'phase1' : key;
    if (k === 'boss1') return this.ensureBoss1Score();
    if (k === 'level2' || k === 'boss2') return this.ensureLevel2Scores();
    if (!Object.prototype.hasOwnProperty.call(this._scoreLoaded, k)) return Promise.resolve(false);
    return this._loadCached(this._scoreLoaded[k], this._scorePromises, k, async () => {
      this._hydrateScoreState(this.getScoreState(k), await this._loadMidiScore(k));
      this._scoreLoaded[k] = true;
    });
  }
  ensurePhase1Score() {
    return this.ensureScore('phase1');
  }
  get _boss1ScoreLoaded() {
    return Boolean(this._scoreLoaded?.boss1);
  }
  get _level2ScoresLoaded() {
    return Boolean(this._scoreLoaded?.level2 && this._scoreLoaded?.boss2);
  }
  ensureBoss1Score() {
    return this._loadCached(this._boss1ScoreLoaded, this, '_boss1ScorePromise', async () => {
      this._hydrateScoreState(this.bossState, await this._loadBoss1Module());
      this._scoreLoaded.boss1 = true;
    });
  }
  ensureLevel2Scores() {
    return this._loadCached(this._level2ScoresLoaded, this, '_level2ScoresPromise', async () => {
      const { LEVEL2_BGM_SCORE, BOSS2_BGM_SCORE } = await this._loadLevel2Module();
      this._hydrateScoreState(this.level2State, LEVEL2_BGM_SCORE);
      this._hydrateScoreState(this.boss2State, BOSS2_BGM_SCORE);
      this._scoreLoaded.level2 = this._scoreLoaded.boss2 = true;
    });
  }
  ensureLevel3Scores() {
    return Promise.all([this.ensureScore('level3'), this.ensureScore('boss3')]).then(([a, b]) => Boolean(a && b));
  }
  ensureSoundBank() {
    return this._loadCached(this._soundBankLoaded, this, '_soundBankPromise', async () => {
      this._soundBank = await this._loadSoundBank();
      this._soundBankLoaded = true;
    });
  }
  _syncFormants(isOrch) {
    for (const st of this._getScoreStates())
      for (const tr of st.trackMix)
        if (tr.formantNode) tr.formantNode.gain.value = isOrch ? 0 : tr.kind === 'trumpet' ? 3.2 : 2.8;
  }
  setBgmSynthMode(mode) {
    const next = mode === 'SYNTH' ? 'SYNTH' : 'ORCHESTRAL',
      isOrch = next === 'ORCHESTRAL';
    if (this.settings) this.settings.bgmOrchestral = isOrch;
    if (this.bgmSynthMode === next) return next;
    this.bgmSynthMode = next;
    this.flushBgmVoices({ keepMuted: this._fastForwardMuted || this._silentSeek });
    this._syncFormants(isOrch);
    if (isOrch && !this._soundBankLoaded) this.ensureSoundBank();
    return next;
  }
  ensureAllScores() {
    return Promise.all([
      ...BGM_SCORE_KEYS.map((k) => this.ensureScore(k)),
      this.bgmSynthMode === 'ORCHESTRAL' ? this.ensureSoundBank() : Promise.resolve(true),
    ]).then((res) => res.every(Boolean));
  }
  _resolveBgmTrackKey(isBoss, level) {
    if (typeof isBoss === 'string') return isBoss;
    return level === 3
      ? isBoss
        ? 'boss3'
        : 'level3'
      : level === 2
        ? isBoss
          ? 'boss2'
          : 'level2'
        : isBoss
          ? 'boss1'
          : 'phase1';
  }
  _updateLogicalBgm(isPlaying, isBoss, level, simTimeSec) {
    const lg = this._bgmLogical;
    if (!lg) return;
    lg.playing = Boolean(isPlaying);
    if (!isPlaying) return;
    const synced = Number.isFinite(simTimeSec),
      t = synced ? simTimeSec : lg.songTimeSec;
    if (synced) lg.lastSimTime = t;
    const nextKey = this._resolveBgmTrackKey(isBoss, level);
    if (!(lg.xfadeUntilSimTime > 0 && t < lg.xfadeUntilSimTime && lg.trackKey !== null) && lg.trackKey !== nextKey)
      Object.assign(lg, {
        trackKey: nextKey,
        level,
        isBoss: Boolean(isBoss),
        trackStartSimTime: t,
        xfadeUntilSimTime: 0,
      });
    const activeKey = lg.trackKey || nextKey;
    this._syncLogicalSongTime(lg, this.getScoreState(activeKey)?.score, activeKey, t);
  }
  _computeAudioCtxSongTime(st) {
    const inv =
      !this.ctx ||
      !st ||
      st.loopStart === null ||
      !Number.isFinite(st.loopStart) ||
      this._fastForwardMuted ||
      this._silentSeek;
    if (inv || !(st.score?.bpm > 0) || !(st.score?.ppq > 0)) return { audioCtxSongTimeSec: null, driftMs: null };
    const loopDur = (st.score.totalTicks * 60) / (st.score.bpm * st.score.ppq);
    const raw = (this.ctx.currentTime - st.loopStart) * (st.syncedSpeed || this._simSpeed || 1);
    const audioCtxSongTimeSec = loopDur > 0 ? ((raw % loopDur) + loopDur) % loopDur : Math.max(0, raw);
    const driftMs =
      this._bgmLogical && loopDur > 0
        ? +(wrapCircularDrift(audioCtxSongTimeSec - this._bgmLogical.songTimeSec, loopDur) * 1000).toFixed(2)
        : null;
    return { audioCtxSongTimeSec, driftMs };
  }
  getBgmLogicalSnapshot() {
    const lg = this._bgmLogical;
    if (!lg) return null;
    const a = { trackKey: lg.trackKey, level: lg.level, isBoss: Boolean(lg.isBoss), playing: Boolean(lg.playing) };
    return Object.assign(a, {
      trackStartSimTime: lg.trackStartSimTime || 0,
      xfadeUntilSimTime: lg.xfadeUntilSimTime || 0,
      xfadeDurSec: lg.xfadeDurSec || 0,
    });
  }
  restoreBgmLogicalSnapshot(snap, simTimeSec = null) {
    const lg = this._bgmLogical;
    if (!lg || !snap) return;
    Object.assign(lg, {
      trackKey: snap.trackKey ?? null,
      level: snap.level || 1,
      isBoss: Boolean(snap.isBoss),
      playing: Boolean(snap.playing),
      trackStartSimTime: Number.isFinite(snap.trackStartSimTime) ? snap.trackStartSimTime : 0,
      xfadeUntilSimTime: Number.isFinite(snap.xfadeUntilSimTime) ? snap.xfadeUntilSimTime : 0,
      xfadeDurSec: Number.isFinite(snap.xfadeDurSec) ? snap.xfadeDurSec : 0,
    });
    const t = Number.isFinite(simTimeSec) ? simTimeSec : lg.trackStartSimTime;
    lg.lastSimTime = t;
    this._syncLogicalSongTime(lg, lg.trackKey ? this.getScoreState(lg.trackKey)?.score : null, lg.trackKey, t);
    this._bgmSwitchAt = this._bgmXfadeEnd = 0;
    this._bgmResyncPending = true;
    this.flushBgmVoices({ keepMuted: false });
  }
  getBgmState() {
    const lg = this._bgmLogical,
      { audioCtxSongTimeSec, driftMs } = this._computeAudioCtxSongTime(this.activeScoreState);
    const a = {
      trackKey: lg?.trackKey ?? null,
      level: lg?.level ?? 1,
      isBoss: Boolean(lg?.isBoss),
      playing: Boolean(lg?.playing),
    };
    const b = {
      songTimeSec: lg?.songTimeSec ?? 0,
      loopDurSec: lg?.loopDurSec ?? 0,
      audioCtxState: this.ctx?.state ?? 'uninitialized',
      audioCtxSongTimeSec,
      driftMs,
    };
    const c = {
      speedMul: this._simSpeed || 1,
      fastForwardMuted: Boolean(this._fastForwardMuted),
      silentSeek: Boolean(this._silentSeek),
      resyncCount: this.bgmResyncCount,
    };
    const d = {
      bgmSynthMode: this.bgmSynthMode,
      soundBankLoaded: Boolean(this._soundBankLoaded),
      phase1ScoreLoaded: Boolean(this._scoreLoaded?.phase1),
    };
    return Object.assign(a, b, c, d, {
      boss1ScoreLoaded: Boolean(this._boss1ScoreLoaded),
      level2ScoresLoaded: Boolean(this._level2ScoresLoaded),
      level3ScoresLoaded: Boolean(this._scoreLoaded?.level3 && this._scoreLoaded?.boss3),
    });
  }
  _finishXfadeRamp(now, fadeInSec = 0.12) {
    this._bgmSwitchAt = 0;
    if (this.bgmXfadeGain?.gain)
      rampLinear(this.bgmXfadeGain.gain, now, 1, Math.max(fadeInSec, this._bgmXfadeEnd - now), 0.04);
  }
  _activateScoreState(nextSt, isBoss, synced) {
    if (this.activeScoreState === nextSt) return;
    if (this.activeScoreState) this.flushBgmVoices({ keepMuted: false });
    if (this._connectedScoreState) this._setScoreBusConnected(this._connectedScoreState, false);
    this.activeScoreState = this._connectedScoreState = nextSt;
    this._setScoreBusConnected(nextSt, true);
    this.activeBgmBoss = Boolean(isBoss);
    Object.assign(nextSt, { loopStart: null, lastTickTime: 0, syncedSpeed: this._simSpeed || 1 });
    nextSt.cursors.fill(0);
    if (synced) this._bgmResyncPending = true;
  }
  _stepBgm(isBoss, level, simTimeSec) {
    const synced = Number.isFinite(simTimeSec),
      now = this.ctx.currentTime,
      lg = this._bgmLogical;
    const holding = synced
      ? lg.xfadeUntilSimTime > 0 && simTimeSec < lg.xfadeUntilSimTime && this.activeScoreState
      : this._bgmSwitchAt > 0 && now < this._bgmSwitchAt && this.activeScoreState;
    if (holding)
      return void (synced
        ? this._updateSyncedMidiScore(this.activeScoreState)
        : this._updateMidiScore(this.activeScoreState));
    if (this._bgmSwitchAt > 0) {
      if (synced) this._bgmXfadeEnd = now + Math.max(0.12, (lg.xfadeDurSec * 0.55) / (this._simSpeed || 1));
      this._finishXfadeRamp(now, 0.12);
    }
    const nextSt = synced
      ? this.getScoreState(lg.trackKey || this._resolveBgmTrackKey(isBoss, level))
      : this.getScoreState(isBoss, level);
    this._activateScoreState(nextSt, synced ? lg.isBoss : isBoss, synced);
    if (synced) this._updateSyncedMidiScore(nextSt);
    else this._updateMidiScore(nextSt);
  }
  _preloadUpcomingScores(isBoss, level) {
    if (this.bgmSynthMode === 'ORCHESTRAL' && !this._soundBankLoaded) this.ensureSoundBank();
    const targetKey = this._resolveBgmTrackKey(isBoss, level);
    if (!this._scoreLoaded[targetKey]) this.ensureScore(targetKey);
    if ((level === 1 || isBoss === 'boss1') && !this._boss1ScoreLoaded) this.ensureBoss1Score();
    if (level === 1 && isBoss === true && !this._level2ScoresLoaded) this.ensureLevel2Scores();
    if (level === 2 && isBoss === true && (!this._scoreLoaded.level3 || !this._scoreLoaded.boss3))
      this.ensureLevel3Scores();
  }
  updateBGM(isPlaying, isBoss = false, level = 1, simTimeSec = null) {
    this._updateLogicalBgm(isPlaying, isBoss, level, simTimeSec);
    if (isPlaying) this._preloadUpcomingScores(isBoss, level);
    if (this._silentSeek || this._fastForwardMuted || !this.ctx || this.muted || !isPlaying || !this.bgmEnabled)
      return;
    if (this.ctx.state && this.ctx.state !== 'running') return void (this._bgmResyncPending = true);
    this._stepBgm(isBoss, level, simTimeSec);
  }
}
for (const name of Object.keys(SFX_PATCHES)) {
  SoundEngine.prototype[name] = function () {
    this._runPatch(name);
  };
}
