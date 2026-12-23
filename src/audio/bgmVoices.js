// @ts-check
/** BGM procedural instrument voices, orchestral sampler playback, and voice-stealing. */
import { clamp } from '../core/math.js';
import { getZoneAudioBuffer, selectSoundBankZone } from './bgmSoundBank.js';
import {
  BGM_KIND_CFG,
  ENSEMBLE_SPECS,
  adsr,
  applyRamps,
  applyWave,
  atk,
  bindEndedDisconnect,
  chainNodes,
  disconnectSafe,
  exp,
  midiToHz,
  pruneGreater,
  rampLinear,
} from './audioSynthPrimitives.js';

/** @typedef {import('./audioSynthPrimitives.js').SoundEngineContext} SoundEngineContext */
/** @typedef {import('./audioSynthPrimitives.js').BgmTrackMix} BgmTrackMix */
/** @typedef {import('./audioSynthPrimitives.js').FilterTuple} FilterTuple */

const BGM_MAX_VOICES_MOBILE = 16;
const BGM_MAX_VOICES_DESKTOP = 30;
const BGM_VOICE_FADE_SEC = 0.012;
const BGM_DISCONNECT_PAD_MS = 18;
const BGM_MIN_NOTE_GAIN = 0.002;
const SAMPLER_STOP_PAD_SEC = 0.02;
const SAMPLER_ENV_MIN_GAIN = 0.0005;

/**
 * Mixin methods mounted on `SoundEngine.prototype` handling BGM voice allocation, priority-based
 * stealing, batched voice flushing, IBSF orchestral sampler notes, and procedural synth fallbacks.
 * @type {Record<string, any> & ThisType<SoundEngineContext>}
 */
export const BGM_VOICES_METHODS = {
  /**
   * @param {GainNode | null} gainNode
   * @param {number} endAt
   */
  _trackBgmGain(gainNode, endAt) {
    if (gainNode) this._bgmActiveGains.push({ gainNode, endAt, priority: this._currentBgmPriority });
  },
  /**
   * Steal the lowest-priority (tie-broken by earliest `endAt`) active BGM voice at or below `inPrio`.
   * @param {number} now Current `AudioContext` time in seconds.
   * @param {number} inPrio Incoming note priority (`0..3`).
   * @returns {boolean} `true` if a victim voice was stolen.
   */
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
    this._silenceBgmGain(victim.gainNode, now, BGM_VOICE_FADE_SEC);
    if (this.bgmVoiceEndTimes.length) {
      let endIdx = 0;
      for (let i = 1; i < this.bgmVoiceEndTimes.length; i++)
        if (this.bgmVoiceEndTimes[i] < this.bgmVoiceEndTimes[endIdx]) endIdx = i;
      this.bgmVoiceEndTimes.splice(endIdx, 1);
    }
    this.stolenBgmVoices++;
    return true;
  },
  /**
   * @param {number} target
   * @param {number} [rampSec=0.012]
   */
  _setBgmSyncGate(target, rampSec = BGM_VOICE_FADE_SEC) {
    if (this.ctx && this.bgmSyncGain?.gain)
      rampLinear(this.bgmSyncGain.gain, this.ctx.currentTime || 0, target, rampSec);
  },
  /**
   * @param {GainNode} gainNode
   * @param {number} now
   * @param {number} fade
   * @param {GainNode[] | null} [pending=null]
   */
  _silenceBgmGain(gainNode, now, fade, pending = null) {
    rampLinear(gainNode.gain, now, fade > 0 ? 0.0001 : 0, fade);
    if (fade <= 0) disconnectSafe(gainNode);
    else if (pending) pending.push(gainNode);
    else
      /** @type {any} */ (
        setTimeout(() => disconnectSafe(gainNode), Math.ceil(fade * 1000) + BGM_DISCONNECT_PAD_MS)
      )?.unref?.();
  },
  /**
   * Fade out and disconnect all active BGM voices (e.g., on pause, seek, score switch, or resync).
   * @param {{ keepMuted?: boolean, fadeSec?: number }} [opts] Flush options (`keepMuted` keeps sync gate at `0`).
   * @returns {number} Number of active BGM gain nodes flushed.
   */
  flushBgmVoices({ keepMuted = false, fadeSec = BGM_VOICE_FADE_SEC } = {}) {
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
      /** @type {any} */ (
        setTimeout(() => pending.forEach((n) => disconnectSafe(n)), Math.ceil(fade * 1000) + BGM_DISCONNECT_PAD_MS)
      )?.unref?.();
    this._setBgmSyncGate(keepMuted ? 0 : 1, fade > 0 ? fade : 0);
    return flushed;
  },
  /**
   * @param {AudioNode} dest
   * @param {number} t
   * @param {number} totalDur
   * @param {number} hz
   * @param {number} durSec
   * @param {string} specKey
   * @param {FilterTuple | null} filt
   * @param {number | any[]} gain
   * @param {boolean} mob
   */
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
  },
  /**
   * @param {AudioNode} dest
   * @param {number} t
   * @param {number} vel
   */
  _scheduleDkcShaker(dest, t, vel) {
    this._nse(
      dest,
      t,
      0.065,
      atk(Math.max(BGM_MIN_NOTE_GAIN, 0.085 * vel), 0.009, 0.058),
      ['highpass', [5400], 0.9],
      {
        bgm: true,
      }
    );
  },
  /**
   * @param {AudioNode} dest
   * @param {number} t
   * @param {number} hz
   * @param {number} durSec
   * @param {number} vel
   * @param {boolean} mob
   */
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
        exp(Math.max(BGM_MIN_NOTE_GAIN, amp * vel), d * dec)
      )
    );
    this._bgmOsc(
      this.subGain || dest,
      t,
      d + 0.02,
      'sine',
      exp(hz * 1.04, 0.04, hz),
      exp(Math.max(BGM_MIN_NOTE_GAIN, 0.238 * vel * this.settings.volBgm), d)
    );
  },
  /**
   * @param {AudioNode} dest
   * @param {number} t
   * @param {number} vel
   * @param {boolean} g
   */
  _scheduleBgmSnare(dest, t, vel, g) {
    const d = g ? 0.092 : 0.14;
    return this._nse(dest, t, d + 0.01, exp(Math.max(BGM_MIN_NOTE_GAIN, (g ? 0.2 : 0.396) * vel), d), null, {
      buf: g ? this.snareGhostBuf : this.snareMainBuf,
      rate: 0.986 + Math.random() * 0.028,
      bgm: true,
      randomOff: false,
    });
  },
  /**
   * @param {AudioNode} dest
   * @param {number} t
   * @param {number} hz
   * @param {number} vel
   * @param {boolean} lo
   */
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
      exp(Math.max(BGM_MIN_NOTE_GAIN, (lo ? 0.28 : 0.23) * vel), d)
    );
  },
  /**
   * @param {string} k
   * @param {AudioNode} dest
   * @param {number} t
   * @param {number} hz
   * @param {number} durSec
   * @param {number} vel
   * @param {boolean} mob
   */
  _scheduleBgmPercExtra(k, dest, t, hz, durSec, vel, mob) {
    if (k === 'snare' || k === 'snare_ghost') return this._scheduleBgmSnare(dest, t, vel, k === 'snare_ghost');
    if (k === 'bongo_hi' || k === 'bongo_lo') return this._scheduleBgmBongo(dest, t, hz, vel, k === 'bongo_lo');
    const d = clamp(durSec * 1.15, 0.16, 0.44);
    this._playTransient(dest, t, 1450, 2.2, 0.14 * vel, 0.011);
    this._bgmOsc(
      dest,
      t,
      d + 0.015,
      'sine',
      exp(hz * 1.015, 0.008, hz),
      exp(Math.max(BGM_MIN_NOTE_GAIN, 0.24 * vel), d)
    );
    if (!mob) this._bgmOsc(dest, t, 0.08, 'sine', hz * 3.98, exp(Math.max(BGM_MIN_NOTE_GAIN, 0.08 * vel), 0.068));
  },
  /**
   * @param {string} k
   * @param {AudioNode} dest
   * @param {number} t
   * @param {number} hz
   * @param {number} durSec
   * @param {number} vel
   * @param {boolean} mob
   */
  _scheduleBgmWind(k, dest, t, hz, durSec, vel, mob) {
    if (k === 'trumpet') {
      const td = durSec + 0.035,
        bp = clamp(1800 + vel * 3200, 1800, 5200);
      if (vel > 0.45 && !mob) this._playTransient(dest, t, 2400, 2.2, 0.028 * vel, 0.012);
      /** @type {FilterTuple} */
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
        adsr(Math.max(BGM_MIN_NOTE_GAIN, 0.145 * vel), 0.014, 0.86, Math.max(0.02, durSec * 0.8), td),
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
        exp(Math.max(BGM_MIN_NOTE_GAIN, 0.24 * vel), td),
        mob
      );
      return this._bgmOsc(
        this.subGain || dest,
        t,
        td + 0.015,
        'triangle',
        hz,
        exp(Math.max(BGM_MIN_NOTE_GAIN, 0.272 * vel * this.settings.volBgm), td)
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
        adsr(Math.max(BGM_MIN_NOTE_GAIN, 0.088 * vel), a, 0.85, Math.max(a + 0.01, durSec * 0.85), td),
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
      adsr(Math.max(BGM_MIN_NOTE_GAIN, 0.175 * vel), 0.026, 0.88, Math.max(0.03, durSec * 0.8), td),
      mob
    );
  },
  /**
   * @param {BgmTrackMix} tr
   * @param {AudioNode} dest
   * @param {number} t
   * @param {number} midi
   * @param {number} durSec
   * @param {number} vel
   * @param {boolean} mob
   */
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
    /** @type {FilterTuple} */
    const filt = [
      'lowpass',
      [bp * 0.58, bp, Math.min(0.032, durSec * 0.28), 'l', bp * 0.52, td, 'e'],
      lead ? 1.35 : 0.95,
    ];
    const gain = adsr(
      Math.max(BGM_MIN_NOTE_GAIN, (lead ? 0.135 : 0.095) * vel),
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
  },
  /**
   * Schedule an `ORCHESTRAL` IBSF sampled note if sound bank and zone buffer are ready.
   * @param {AudioNode} dest
   * @param {BgmTrackMix} tr
   * @param {number} t
   * @param {number} midi
   * @param {number} durSec
   * @param {number} vel
   * @returns {boolean} `true` if sampled playback succeeded, `false` to fall back to procedural synth.
   */
  _scheduleSampledNote(dest, tr, t, midi, durSec, vel) {
    if (this.bgmSynthMode !== 'ORCHESTRAL' || !this._soundBank) return false;
    const match = selectSoundBankZone(this._soundBank, tr.kind, midi);
    const buf = match && getZoneAudioBuffer(this._soundBank, match.zone, this.ctx);
    if (!buf) return false;
    const { zone, playbackRate } = match,
      [, envGain, attack, release, minDur] = BGM_KIND_CFG[tr.kind] || BGM_KIND_CFG.strings;
    const peak = Math.max(BGM_MIN_NOTE_GAIN, envGain * zone.gain * (0.2 + 0.8 * clamp(vel, 0.04, 1)));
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
      SAMPLER_ENV_MIN_GAIN,
      peak,
      attack,
      'l',
      peak,
      relStart - t,
      's',
      SAMPLER_ENV_MIN_GAIN,
      Math.max(relStart + 0.015, stopAt) - t,
      'e',
    ]);
    chainNodes(src, g, dest);
    bindEndedDisconnect(src, g);
    this._trackBgmGain(g, stopAt + SAMPLER_STOP_PAD_SEC);
    src.start(t);
    src.stop(stopAt + SAMPLER_STOP_PAD_SEC);
    return true;
  },
  /**
   * Schedule one MIDI note event with voice-cap enforcement (`16` Mobile / `30` Desktop) and priority stealing.
   * Sets `_inBgmSchedule` non-reentrantly around sampler/synth scheduling.
   * @param {BgmTrackMix} tr Track mix entry.
   * @param {number} t Start time in `AudioContext` seconds.
   * @param {number} midi MIDI note number (`0..127`).
   * @param {number} durSec Note duration in seconds.
   * @param {number} vel Normalized velocity (`0..1`).
   */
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
    if (
      this.bgmVoiceEndTimes.length >= (mob ? BGM_MAX_VOICES_MOBILE : BGM_MAX_VOICES_DESKTOP) &&
      !this._tryStealBgmVoice(now, prio)
    )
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
  },
};
