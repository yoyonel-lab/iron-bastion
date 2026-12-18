import { clamp } from '../core/math.js';
import { BGM_TIMING_META } from './bgmRegistry.js';

export const EMPTY_BGM_SCORE = Object.freeze({ ppq: 480, bpm: 120, totalTicks: 1, totalNotes: 0, tracks: [] });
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
export const LASER_PREBAKED_SPEC = Object.freeze({
  durSec: 0.132,
  baseHz: 1280,
  filterJits: [0.94, 1, 1.07],
  qValues: [3, 3.3, 3.6],
});
export const REVERB_ER_TAPS = [
  [0.011, 0.42, -0.35],
  [0.019, -0.34, 0.4],
  [0.029, 0.28, 0.22],
  [0.043, -0.22, -0.26],
];
export const SCORE_KEY_PROP = Object.freeze(
  Object.fromEntries(
    'phase1:phase1State,level1:phase1State,boss1:bossState,level2:level2State,boss2:boss2State,level3:level3State,boss3:boss3State'
      .split(',')
      .map((s) => s.split(':'))
  )
);
export const SCORE_STATE_PROPS = 'phase1State bossState level2State boss2State level3State boss3State'.split(' ');
export const DELAY_TRACK_KINDS = new Set(['trumpet', 'lead_strings', 'pan_flute', 'dkc_pad']);
export const GRAPH_NULL_FIELDS = (
  'comp master sfxGain bgmGain bgmDuckGain bgmSyncGain bgmXfadeGain bgmEqLow bgmEqMid bgmEqHigh ' +
  'commsGain commsFilter shaper masterLimiter subGain reverbSend delaySend convolver revLpf waves ' +
  'noiseBuffer crackleBuffer snareMainBuf snareGhostBuf laserPlasmaBufs laserSquareBuf engineOsc ' +
  'engineOsc2 engineSub engineLfo _engineLfoGain engineFilter engineGain jetNoiseSrc jetFilter jetGain _graphPreset'
).split(' ');
export const INIT_NULLS = (
  'ctx sharedVibLfo _prebaked _reverbAttachTimer _engineIdleTimer _connectedScoreState _currentVoiceBus ' +
  '_currentVoiceDest _soundBank _soundBankPromise activeBgmBoss activeScoreState _boss1ScorePromise ' +
  '_level2ScoresPromise _onVisibilityChange _onDeviceChange'
).split(' ');
export const INIT_ZEROS = (
  '_bgmSwitchAt _bgmXfadeEnd bgmResyncCount stolenVoices audioDeviceChanges laserRR burstHeat ' +
  'peakVoices droppedVoices peakBgmVoices droppedBgmVoices stolenBgmVoices lateSkippedBgmNotes'
).split(' ');
export const INIT_FALSE = (
  '_inBgmSchedule _fastForwardMuted _silentSeek _bgmResyncPending _pendingVoiceCritical ' +
  '_deviceChangeBound muted _soundBankLoaded _visBound _isGecko'
).split(' ');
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
export const COMMS_PROFILES = Object.freeze({
  FOX: [195, 660, 1620, [1, 1.12, 0.96, 1.06]],
  PEPPY: [145, 520, 1220, [1, 0.92, 1.06, 0.96]],
  FALCO: [235, 790, 2050, [1.08, 1.22, 0.98, 1.14]],
  SLIPPY: [295, 680, 1750, [1.15, 1.32, 1.2, 1.38]],
  BOSS: [98, 420, 960, [0.85, 0.8, 0.9, 0.74]],
});
export const LASER_BOLT_PATTERNS = Object.freeze({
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
export const PART_SHEAR_CFGS = Object.freeze({
  heavy: [0.54, 2900, 0.32, 132, 0.44, 0.34, [520, 890, 1480, 2320], 0.22, 0.32, 0.2, 0.42],
  light: [0.36, 3600, 0.24, 162, 0.28, 0.22, [780, 1340, 2180], 0.16, 0.22, 0.13, 0.26],
});
export const EXPL_MED = [
  [0.07, 2300, 0.24, 0.28],
  [0.17, 1750, 0.2, 0.34],
];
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
export const ENSEMBLE_SPECS = Object.freeze({
  trumpet: ['trumpet', 'sawtooth', [0.9978, 1.0022], [0.988, 0.016], 0.0065, 0.015],
  bass: ['bass', 'sawtooth', [1, 2], null, 0, 0.015],
  dkc_pad: [null, 'triangle', [0.9964, 1.0036], null, 0, 0.02],
  pan_flute: [null, 'triangle', [1], [0.962, 0.028], 0.007, 0.015],
  violin: ['violin', 'sawtooth', [0.9981, 1.0019], null, 0.0055, 0.015],
  viola: ['viola', 'sawtooth', [0.9981, 1.0019], null, 0.0055, 0.015],
});
export const COMMS_KEYS = [
  ['COMMANDER', 'BOSS'],
  ['FALCO', 'FALCO'],
  ['SLIPPY', 'SLIPPY'],
  ['PEPPY', 'PEPPY'],
];
export const exp = (v0, d, v1 = 0.001) => [v0, v1, d, 'e'];
export const atk = (pk, a, d, v0 = 0.001) => [v0, pk, a, 'l', 0.001, d, 'e'];
export const adsr = (pk, a, sus, sAt, d) => [0.001, pk, a, 'l', pk * sus, sAt, 's', 0.001, d, 'e'];
export const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
export const parseRamp = (s) =>
  s.includes(' ') ? s.split(' ').map((k) => (k === 'e' || k === 'l' || k === 's' ? k : +k)) : +s;
export const parseFilt = (t, f, q) => (t ? [t, parseRamp(f), q ? +q : undefined] : null);
export const parseLayer = (spec) => {
  const p = spec.split(':'),
    tag = p[0];
  if (tag === 'osc')
    return [tag, +p[1], +p[2], p[3], parseRamp(p[4]), parseRamp(p[5]), parseFilt(p[6], p[7], p[8])];
  if (tag === 'nse') return [tag, +p[1], +p[2], parseRamp(p[3]), parseFilt(p[4], p[5], p[6])];
  if (tag === 'mod') return [tag, p[1].split(' ').map(Number), +p[2], +p[3]];
  return [tag, ...p.slice(1).map(Number)];
};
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
export const SFX_PATCHES = Object.freeze(
  Object.fromEntries(
    Object.entries(RAW_SFX_PATCHES).map(([name, spec]) => {
      const [dur, flags, duck, layers] = spec.split(';');
      return [name, [+dur, +flags, duck ? duck.split(' ').map(Number) : null, layers.split('|').map(parseLayer)]];
    })
  )
);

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
export function wrapCircularDrift(delta, loopDur) {
  if (!(loopDur > 0)) return delta;
  const d = ((delta % loopDur) + loopDur) % loopDur;
  return d > loopDur * 0.5 ? d - loopDur : d;
}
export function resolveScoreLoopDurSec(score, trackKey) {
  const s =
    score?.tracks?.length > 0 && score.bpm > 0 && score.ppq > 0
      ? score
      : trackKey
        ? BGM_TIMING_META[trackKey]
        : null;
  return s?.bpm > 0 && s?.ppq > 0 ? (s.totalTicks * 60) / (s.bpm * s.ppq) : 0;
}
let cachedMasterLimiterCurve = null;
export function getMasterLimiterCurve() {
  if (cachedMasterLimiterCurve) return cachedMasterLimiterCurve;
  const c = new Float32Array(2048);
  for (let i = 0; i < 2048; i++) {
    const x = (i * 2) / 2047 - 1,
      ax = Math.abs(x);
    c[i] = ax <= 0.85 ? x : Math.sign(x) * (0.85 + 0.15 * Math.tanh((ax - 0.85) / 0.15));
  }
  return (cachedMasterLimiterCurve = c);
}
export function mkTanhCurve(drive) {
  const c = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) c[i] = Math.tanh(((i * 2) / 1024 - 1) * drive);
  return c;
}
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
export function disconnectSafe(a, b = null, c = null) {
  try {
    a?.disconnect?.();
    b?.disconnect?.();
    c?.disconnect?.();
  } catch (_) {}
}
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
export const lockNodeChannels = (n, ch = 1) =>
  n ? ((n.channelCount = ch), (n.channelCountMode = 'explicit'), (n.channelInterpretation = 'speakers'), n) : n;
export function chainNodes(...nodes) {
  let prev = null;
  for (const n of nodes) if (n) (prev && prev.connect(n), (prev = n));
  return prev;
}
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
export function rampLinear(param, now, target, durSec, startVal = param?.value) {
  if (!param) return;
  param.cancelScheduledValues?.(now);
  param.setValueAtTime?.(startVal, now);
  if (durSec > 0 && param.linearRampToValueAtTime) param.linearRampToValueAtTime(target, now + durSec);
  else param.setValueAtTime?.(target, now + Math.max(0, durSec));
}
export function setParamTargetSafe(param, val, t, tc) {
  if (!param) return;
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t);
  else if (t > 0) param.cancelScheduledValues?.(t);
  param.setTargetAtTime(val, t, tc);
}
export const applyWave = (osc, wave, fb = 'sawtooth') =>
  wave && osc.setPeriodicWave ? osc.setPeriodicWave(wave) : (osc.type = fb);
export function pruneGreater(list, now) {
  let w = 0;
  for (let i = 0; i < list.length; i++) if (list[i] > now) list[w++] = list[i];
  list.length = w;
}
export const toAudioBuffer = (ctx, data, sr) => {
  const buf = ctx.createBuffer(1, data.length, sr);
  buf.getChannelData(0).set(data);
  return buf;
};
export const mkGain = (ctx, v = 1, ch = 1) => {
  const g = lockNodeChannels(ctx.createGain(), ch);
  g.gain.value = v;
  return g;
};
export const mkFilter = (ctx, type, freq = null, q = null, ch = 1) => {
  const f = lockNodeChannels(ctx.createBiquadFilter(), ch);
  f.type = type;
  if (freq !== null) f.frequency.value = freq;
  if (q !== null) f.Q.value = q;
  return f;
};
export const mkShaper = (ctx, curve, ch = 1) => {
  const s = lockNodeChannels(ctx.createWaveShaper(), ch);
  s.curve = curve;
  return s;
};
export const mkDelay = (ctx, max, v, ch = 1) => {
  const d = lockNodeChannels(ctx.createDelay(max), ch);
  d.delayTime.value = v;
  return d;
};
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
export function synthesizeCrackleData(sr) {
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
export function fillReverbIrChunk(ch, start, end, irLen, lpInit) {
  let lp = lpInit;
  for (let i = start; i < end; i++) {
    const u = i / irLen;
    lp = lp * (0.35 + u * 0.45) + (Math.random() * 2 - 1) * (0.65 - u * 0.45);
    ch[i] = lp * Math.pow(1 - u, 2.8) * 0.34;
  }
  return lp;
}
export function applyReverbEarlyTaps(channels, sr, irLen) {
  for (let c = 0; c < 2; c++)
    for (const [sec, gL, gR] of REVERB_ER_TAPS)
      channels[c][Math.min(irLen - 1, Math.floor(sec * sr))] += c ? gR : gL;
}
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
export function synthesizeLaserBoltData(sr, baseHz, usePlasma, filterJit, q, includePunch) {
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
export const synthesizeLaserVariantsData = (sr) => ({
  plasma: LASER_PREBAKED_SPEC.filterJits.map((j, i) =>
    synthesizeLaserBoltData(sr, 1280, true, j, LASER_PREBAKED_SPEC.qValues[i], true)
  ),
  square: synthesizeLaserBoltData(sr, 1280, false, 1, 3.1, false),
});
export function synthesizeReverbIrChannels(sr, irSec) {
  const irLen = Math.floor(sr * irSec),
    ch = [new Float32Array(irLen), new Float32Array(irLen)];
  for (let c = 0; c < 2; c++) fillReverbIrChunk(ch[c], 0, irLen, irLen, 0);
  applyReverbEarlyTaps(ch, sr, irLen);
  return ch;
}
export const resolveCommsSpeakerKey = (sp) => COMMS_KEYS.find(([n]) => sp.includes(n))?.[1] || 'FOX';
export const sumArrayBytes = (arr) => arr.reduce((s, a) => s + (a?.byteLength || 0), 0);
export const sumPcmBytes = (arr) =>
  arr.reduce((s, b) => s + (b?.length ? b.length * (b.numberOfChannels || 1) * 4 : 0), 0);
