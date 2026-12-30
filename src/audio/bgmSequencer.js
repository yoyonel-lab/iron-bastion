// @ts-check
/** Multi-sector MIDI BGM sequencer, simTime sync, crossfade, score cache, and logical snapshots. */
import { clamp } from '../core/math.js';
import { BGM_SCORE_KEYS } from './bgmRegistry.js';
import {
  SCORE_KEY_PROP,
  lowerBoundMidiTick,
  rampLinear,
  resolveScoreLoopDurSec,
  wrapCircularDrift,
} from './audioSynthPrimitives.js';

/** @typedef {import('./audioSynthPrimitives.js').SoundEngineContext} SoundEngineContext */
/** @typedef {import('./audioSynthPrimitives.js').BgmScoreState} BgmScoreState */
/** @typedef {import('./audioSynthPrimitives.js').BgmLogicalState} BgmLogicalState */
/** @typedef {import('./audioSynthPrimitives.js').BgmTrackMix} BgmTrackMix */
/** @typedef {import('./midiParser.js').MidiScore} MidiScore */

const SIM_SPEED_MIN = 0.05;
const SIM_SPEED_MAX = 8;
const FAST_FORWARD_MUTE_THRESHOLD = 2.001;
const BGM_EQ_DB_LIMIT = 12;
const BGM_PAN_CLAMP = 0.95;
const BGM_LOOKAHEAD_MIN_SEC = 0.12;
const BGM_LOOKAHEAD_GECKO_MIN_SEC = 0.16;
const BGM_LOOKAHEAD_MAX_SEC = 0.25;
const BGM_LATE_NOTE_CUTOFF_SEC = 0.05;
const BGM_MIN_NOTE_DUR_SEC = 0.06;
const BGM_DRIFT_RESYNC_SEC = 0.045;
const BGM_XFADE_MIN_GAIN = 0.04;
const MIDI_VELOCITY_MAX = 127;

/**
 * Mixin methods mounted on `SoundEngine.prototype` managing multi-sector BGM sequencing,
 * `simTime` lockstep synchronization, crossfades, lazy MIDI/IBSF loading, and replay snapshots.
 * @type {Record<string, any> & ThisType<SoundEngineContext>}
 */
export const BGM_SEQUENCER_METHODS = {
  /**
   * @param {MidiScore} score
   * @returns {BgmScoreState}
   */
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
  },
  /**
   * Resolve the {@link BgmScoreState} container by string track key or `(isBoss, level)` pair.
   * @param {boolean | string} [isBoss=false] Boss flag or explicit score key (`'phase1'`, `'boss2'`, ...).
   * @param {number} [level=1] Sector index (`1..3`).
   * @returns {BgmScoreState} Score playback state.
   */
  getScoreState(isBoss = false, level = 1) {
    if (typeof isBoss === 'string' && SCORE_KEY_PROP[isBoss]) return this[SCORE_KEY_PROP[isBoss]];
    const slot = level > 3 ? ((level - 1) % 3) + 1 : level;
    if (slot === 3) return isBoss ? this.boss3State : this.level3State;
    if (slot === 2) return isBoss ? this.boss2State : this.level2State;
    return isBoss ? this.bossState : this.phase1State;
  },
  /** Stop active BGM playback, disconnect score track buses, and reset logical/cursor state. */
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
  },
  /**
   * Set 3-band BGM mastering EQ gains in dB (`±12 dB`).
   * @param {number} lowDb Low-shelf gain at `120 Hz` in dB.
   * @param {number} midDb Peaking gain at `1200 Hz` in dB.
   * @param {number} highDb High-shelf gain at `4800 Hz` in dB.
   */
  setBgmEq(lowDb, midDb, highDb) {
    if (this.bgmEqLow?.gain) this.bgmEqLow.gain.value = clamp(lowDb, -BGM_EQ_DB_LIMIT, BGM_EQ_DB_LIMIT);
    if (this.bgmEqMid?.gain) this.bgmEqMid.gain.value = clamp(midDb, -BGM_EQ_DB_LIMIT, BGM_EQ_DB_LIMIT);
    if (this.bgmEqHigh?.gain) this.bgmEqHigh.gain.value = clamp(highDb, -BGM_EQ_DB_LIMIT, BGM_EQ_DB_LIMIT);
  },
  /**
   * Patch mute, linear gain (`0..2`), and stereo pan (`-1..+1`) for one track in a score.
   * @param {number} idx Track index in `score.tracks`.
   * @param {{ mute?: boolean, gain?: number, pan?: number }} patch Track mix overrides.
   * @param {boolean | string} [isBoss=false] Boss flag or explicit score key.
   * @param {number} [level=1] Sector index (`1..3`).
   */
  setTrackState(idx, patch, isBoss = false, level = 1) {
    const tr = this.getScoreState(isBoss, level).trackMix[idx];
    if (!tr) return;
    if (patch.mute !== undefined) tr.mute = Boolean(patch.mute);
    if (patch.gain !== undefined) tr.gain = clamp(patch.gain, 0, 2);
    if (patch.pan !== undefined) tr.pan = clamp(patch.pan, -1, 1);
    if (tr.gainNode) tr.gainNode.gain.value = tr.mute ? 0 : tr.gain;
    if (tr.panNode) tr.panNode.pan.value = clamp(tr.pan, -BGM_PAN_CLAMP, BGM_PAN_CLAMP);
  },
  /**
   * Update simulation playback speed multiplier (`0.05..8`). Speeds `> 2×` mute BGM/engine for fast-forward.
   * @param {number} [speedMul=1] Simulation speed multiplier.
   * @returns {number} Clamped simulation speed applied.
   */
  setSimSpeed(speedMul = 1) {
    const next = Number.isFinite(Number(speedMul)) ? clamp(Number(speedMul), SIM_SPEED_MIN, SIM_SPEED_MAX) : 1;
    const wantFf = next > FAST_FORWARD_MUTE_THRESHOLD,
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
  },
  /**
   * Toggle silent replay-seek suppression (mutes BGM & engine without losing logical BGM phase).
   * @param {boolean} active `true` while seeking silently.
   * @returns {boolean} Updated silent-seek flag.
   */
  setSilentSeek(active) {
    const next = Boolean(active);
    if (next === this._silentSeek) return next;
    this._silentSeek = next;
    this._bgmResyncPending = true;
    if (next) (this.silenceEngine(), this.flushBgmVoices({ keepMuted: true, fadeSec: 0 }));
    else if (!this._fastForwardMuted) this._setBgmSyncGate(1, 0.02);
    return next;
  },
  /**
   * Force cursor/anchor resynchronization of active BGM to `simTimeSec` and flush stale voices.
   * @param {number | null} [simTimeSec=null] Current simulation time in seconds.
   */
  resyncBgm(simTimeSec = null) {
    this._bgmResyncPending = true;
    if (Number.isFinite(simTimeSec) && this._bgmLogical?.playing && this._bgmLogical.trackKey)
      this._updateLogicalBgm(true, this._bgmLogical.isBoss, this._bgmLogical.level, simTimeSec);
    if (this.ctx && !this._silentSeek && !this._fastForwardMuted) this.flushBgmVoices({ keepMuted: false });
  },
  _resolveBgmLookaheadSec() {
    const lat = (this.ctx?.baseLatency || 0) + (this.ctx?.outputLatency || 0);
    return clamp(
      lat * 2,
      this._isGecko ? BGM_LOOKAHEAD_GECKO_MIN_SEC : BGM_LOOKAHEAD_MIN_SEC,
      BGM_LOOKAHEAD_MAX_SEC
    );
  },
  /**
   * @param {Int32Array | number[][]} evs
   * @param {number} cur
   * @param {BgmTrackMix} mixEntry
   * @param {number} loopStart
   * @param {number} now
   * @param {number} secPerTick
   * @param {number} winEndTick
   * @returns {number}
   */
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
      if (noteTime < now - BGM_LATE_NOTE_CUTOFF_SEC) {
        this.lateSkippedBgmNotes++;
        continue;
      }
      this._scheduleMidiEvent(
        mixEntry,
        Math.max(now, noteTime),
        midi,
        Math.max(BGM_MIN_NOTE_DUR_SEC, durTk * secPerTick),
        velRaw / MIDI_VELOCITY_MAX
      );
    }
    return cur;
  },
  /**
   * @param {BgmScoreState} st
   * @param {number} now
   * @param {number} secPerTick
   * @param {number} winEndTick
   */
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
  },
  /**
   * @param {BgmScoreState} st
   * @param {number} now
   * @param {number} stepSecPerTick
   * @param {number} stepLoopDur
   */
  _advanceScore(st, now, stepSecPerTick, stepLoopDur) {
    const lookAhead = now + this._resolveBgmLookaheadSec();
    if (lookAhead >= st.loopStart + stepLoopDur) {
      this._scheduleScoreWindow(st, now, stepSecPerTick, st.score.totalTicks);
      st.loopStart += stepLoopDur;
      st.cursors.fill(0);
    }
    this._scheduleScoreWindow(st, now, stepSecPerTick, (lookAhead - st.loopStart) / stepSecPerTick);
  },
  /** @param {BgmScoreState} st */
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
      if (Math.abs(wrapCircularDrift(raw - songTimeSec, loopDur)) / speedMul > BGM_DRIFT_RESYNC_SEC)
        needResync = true;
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
  },
  /** @param {BgmScoreState} st */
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
  },
  /** Temporarily duck BGM to `62%` gain for incoming dialogue comms. */
  duckForComms() {
    this._duckMix(0.62, 0.12, 0.55);
  },
  /**
   * Schedule a BGM dip-and-swell crossfade over `durSec` seconds (synchronized to `simTimeSec` when finite).
   * @param {number} [durSec=0.8] Total crossfade duration in seconds.
   * @param {number | null} [simTimeSec=null] Simulation time anchor in seconds.
   */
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
    rampLinear(g, now, BGM_XFADE_MIN_GAIN, wallHalf, clamp(g.value, BGM_XFADE_MIN_GAIN, 1));
    this._bgmSwitchAt = now + wallHalf;
    this._bgmXfadeEnd = now + total / rate;
  },
  /**
   * @param {BgmLogicalState} lg
   * @param {MidiScore | null | undefined} score
   * @param {string} trackKey
   * @param {number | null} t
   */
  _syncLogicalSongTime(lg, score, trackKey, t) {
    const loopDur = (lg.loopDurSec = resolveScoreLoopDurSec(score, trackKey));
    if (Number.isFinite(t)) {
      const elapsed = Math.max(0, t - lg.trackStartSimTime);
      lg.songTimeSec = loopDur > 0 ? elapsed % loopDur : elapsed;
    }
  },
  /**
   * @param {BgmScoreState} target
   * @param {MidiScore} score
   */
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
  },
  /**
   * Deduplicate concurrent async loaders (`box[key]`), clearing the slot on rejection for retryability.
   * @param {boolean} done Already-loaded flag.
   * @param {Record<string, any>} box Host object storing the in-flight promise.
   * @param {string} key Promise property key on `box`.
   * @param {() => Promise<void>} fn Async loader callback.
   * @returns {Promise<boolean>} `true` when loaded, `false` on error.
   */
  _loadCached(done, box, key, fn) {
    return done
      ? Promise.resolve(true)
      : (box[key] ||= fn().then(
          () => true,
          () => ((box[key] = null), false)
        ));
  },
  /**
   * Ensure the MIDI score for `key` (`'phase1'|'level1'|'boss1'|'level2'|'boss2'|'level3'|'boss3'`) is loaded.
   * @param {string} key Score key or `'level1'` alias.
   * @returns {Promise<boolean>} `true` if loaded cleanly.
   */
  ensureScore(key) {
    const k = key === 'level1' ? 'phase1' : key;
    if (k === 'boss1') return this.ensureBoss1Score();
    if (k === 'level2' || k === 'boss2') return this.ensureLevel2Scores();
    if (!Object.prototype.hasOwnProperty.call(this._scoreLoaded, k)) return Promise.resolve(false);
    return this._loadCached(this._scoreLoaded[k], this._scorePromises, k, async () => {
      this._hydrateScoreState(this.getScoreState(k), await this._loadMidiScore(k));
      this._scoreLoaded[k] = true;
    });
  },
  /**
   * Load Sector 1 corridor MIDI score (`phase1`).
   * @returns {Promise<boolean>} `true` when ready.
   */
  ensurePhase1Score() {
    return this.ensureScore('phase1');
  },
  get _boss1ScoreLoaded() {
    return Boolean(this._scoreLoaded?.boss1);
  },
  get _level2ScoresLoaded() {
    return Boolean(this._scoreLoaded?.level2 && this._scoreLoaded?.boss2);
  },
  /**
   * Load Sector 1 boss MIDI score (`boss1`).
   * @returns {Promise<boolean>} `true` when ready.
   */
  ensureBoss1Score() {
    return this._loadCached(this._boss1ScoreLoaded, this, '_boss1ScorePromise', async () => {
      this._hydrateScoreState(this.bossState, await this._loadBoss1Module());
      this._scoreLoaded.boss1 = true;
    });
  },
  /**
   * Load Sector 2 corridor (`level2`) and boss (`boss2`) MIDI scores in parallel.
   * @returns {Promise<boolean>} `true` when both are ready.
   */
  ensureLevel2Scores() {
    return this._loadCached(this._level2ScoresLoaded, this, '_level2ScoresPromise', async () => {
      const { LEVEL2_BGM_SCORE, BOSS2_BGM_SCORE } = await this._loadLevel2Module();
      this._hydrateScoreState(this.level2State, LEVEL2_BGM_SCORE);
      this._hydrateScoreState(this.boss2State, BOSS2_BGM_SCORE);
      this._scoreLoaded.level2 = this._scoreLoaded.boss2 = true;
    });
  },
  /**
   * Load Sector 3 corridor (`level3`) and boss (`boss3`) MIDI scores in parallel.
   * @returns {Promise<boolean>} `true` when both are ready.
   */
  ensureLevel3Scores() {
    return Promise.all([this.ensureScore('level3'), this.ensureScore('boss3')]).then(([a, b]) => Boolean(a && b));
  },
  /**
   * Load and parse the `IBSF` v1 orchestral sound bank (`bgm-bank.ibsf.bin`).
   * @returns {Promise<boolean>} `true` when ready.
   */
  ensureSoundBank() {
    return this._loadCached(this._soundBankLoaded, this, '_soundBankPromise', async () => {
      this._soundBank = await this._loadSoundBank();
      this._soundBankLoaded = true;
    });
  },
  /** @param {boolean} isOrch */
  _syncFormants(isOrch) {
    for (const st of this._getScoreStates())
      for (const tr of st.trackMix)
        if (tr.formantNode) tr.formantNode.gain.value = isOrch ? 0 : tr.kind === 'trumpet' ? 3.2 : 2.8;
  },
  /**
   * Switch BGM synthesis backend between `'ORCHESTRAL'` (IBSF sampler) and `'SYNTH'` (procedural).
   * @param {'ORCHESTRAL' | 'SYNTH' | string} mode Target synthesis mode.
   * @returns {'ORCHESTRAL' | 'SYNTH'} Normalized active mode.
   */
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
  },
  /**
   * Preload all 6 MIDI scores across Sectors 1–3 (plus the IBSF sound bank when in `'ORCHESTRAL'` mode).
   * @returns {Promise<boolean>} `true` if all assets resolved cleanly.
   */
  ensureAllScores() {
    return Promise.all([
      ...BGM_SCORE_KEYS.map((k) => this.ensureScore(k)),
      this.bgmSynthMode === 'ORCHESTRAL' ? this.ensureSoundBank() : Promise.resolve(true),
    ]).then((res) => res.every(Boolean));
  },
  /**
   * @param {boolean | string} isBoss
   * @param {number} level
   * @returns {string}
   */
  _resolveBgmTrackKey(isBoss, level) {
    if (typeof isBoss === 'string') return isBoss;
    const slot = level > 3 ? ((level - 1) % 3) + 1 : level;
    return slot === 3
      ? isBoss
        ? 'boss3'
        : 'level3'
      : slot === 2
        ? isBoss
          ? 'boss2'
          : 'level2'
        : isBoss
          ? 'boss1'
          : 'phase1';
  },
  /**
   * @param {boolean} isPlaying
   * @param {boolean | string} isBoss
   * @param {number} level
   * @param {number | null} simTimeSec
   */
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
  },
  /**
   * @param {BgmScoreState | null} st
   * @returns {{ audioCtxSongTimeSec: number | null, driftMs: number | null }}
   */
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
  },
  /**
   * Capture a deterministic logical BGM snapshot for replay checkpoints / silent seek restoration.
   * @returns {Partial<BgmLogicalState> | null} Logical snapshot object, or `null` if uninitialized.
   */
  getBgmLogicalSnapshot() {
    const lg = this._bgmLogical;
    if (!lg) return null;
    const a = { trackKey: lg.trackKey, level: lg.level, isBoss: Boolean(lg.isBoss), playing: Boolean(lg.playing) };
    return Object.assign(a, {
      trackStartSimTime: lg.trackStartSimTime || 0,
      xfadeUntilSimTime: lg.xfadeUntilSimTime || 0,
      xfadeDurSec: lg.xfadeDurSec || 0,
    });
  },
  /**
   * Restore logical BGM phase from a snapshot captured by {@link getBgmLogicalSnapshot} and mark resync pending.
   * @param {Partial<BgmLogicalState> | null} snap Saved logical snapshot.
   * @param {number | null} [simTimeSec=null] Target simulation time in seconds.
   */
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
    this.flushBgmVoices({ keepMuted: Boolean(this._silentSeek || this._fastForwardMuted) });
  },
  /**
   * Return live BGM sequencer, drift, speed, synth-mode, and score-load status for HUD/replay diagnostics.
   * @returns {Record<string, any>} BGM state telemetry object.
   */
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
  },
  /**
   * @param {number} now
   * @param {number} [fadeInSec=0.12]
   */
  _finishXfadeRamp(now, fadeInSec = 0.12) {
    this._bgmSwitchAt = 0;
    if (this.bgmXfadeGain?.gain)
      rampLinear(this.bgmXfadeGain.gain, now, 1, Math.max(fadeInSec, this._bgmXfadeEnd - now), BGM_XFADE_MIN_GAIN);
  },
  /**
   * @param {BgmScoreState} nextSt
   * @param {boolean | string} isBoss
   * @param {boolean} synced
   */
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
  },
  /**
   * @param {boolean | string} isBoss
   * @param {number} level
   * @param {number | null} simTimeSec
   */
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
  },
  /**
   * @param {boolean | string} isBoss
   * @param {number} level
   */
  _preloadUpcomingScores(isBoss, level) {
    if (this.bgmSynthMode === 'ORCHESTRAL' && !this._soundBankLoaded) this.ensureSoundBank();
    const targetKey = this._resolveBgmTrackKey(isBoss, level);
    if (!this._scoreLoaded[targetKey]) this.ensureScore(targetKey);
    if ((level === 1 || isBoss === 'boss1') && !this._boss1ScoreLoaded) this.ensureBoss1Score();
    if (level === 1 && isBoss === true && !this._level2ScoresLoaded) this.ensureLevel2Scores();
    if (level === 2 && isBoss === true && (!this._scoreLoaded.level3 || !this._scoreLoaded.boss3))
      this.ensureLevel3Scores();
  },
  /**
   * Advance BGM sequencer state for the current frame, preloading upcoming scores and scheduling MIDI events
   * within the adaptive lookahead window (or updating logical clock only when muted/silent-seeking).
   * @param {boolean} isPlaying Whether BGM should be actively playing.
   * @param {boolean | string} [isBoss=false] Boss flag or explicit score key.
   * @param {number} [level=1] Current sector index (`1..3`).
   * @param {number | null} [simTimeSec=null] Simulation clock in seconds (`null` for free-running preview mode).
   */
  updateBGM(isPlaying, isBoss = false, level = 1, simTimeSec = null) {
    this._updateLogicalBgm(isPlaying, isBoss, level, simTimeSec);
    if (isPlaying) this._preloadUpcomingScores(isBoss, level);
    if (this._silentSeek || this._fastForwardMuted || !this.ctx || this.muted || !isPlaying || !this.bgmEnabled)
      return;
    if (this.ctx.state && this.ctx.state !== 'running') return void (this._bgmResyncPending = true);
    this._stepBgm(isBoss, level, simTimeSec);
  },
};
