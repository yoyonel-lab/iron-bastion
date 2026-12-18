import { clamp } from '../core/math.js';
import { BGM_SCORE_KEYS } from './bgmRegistry.js';
import {
  SCORE_KEY_PROP,
  lowerBoundMidiTick,
  rampLinear,
  resolveScoreLoopDurSec,
  wrapCircularDrift,
} from './audioSynthPrimitives.js';

/** Multi-sector MIDI BGM sequencer, simTime sync, crossfade, score cache, and logical snapshots. */
export const BGM_SEQUENCER_METHODS = {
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
  getScoreState(isBoss = false, level = 1) {
    if (typeof isBoss === 'string' && SCORE_KEY_PROP[isBoss]) return this[SCORE_KEY_PROP[isBoss]];
    if (level === 3) return isBoss ? this.boss3State : this.level3State;
    if (level === 2) return isBoss ? this.boss2State : this.level2State;
    return isBoss ? this.bossState : this.phase1State;
  },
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
  setBgmEq(lowDb, midDb, highDb) {
    if (this.bgmEqLow?.gain) this.bgmEqLow.gain.value = clamp(lowDb, -12, 12);
    if (this.bgmEqMid?.gain) this.bgmEqMid.gain.value = clamp(midDb, -12, 12);
    if (this.bgmEqHigh?.gain) this.bgmEqHigh.gain.value = clamp(highDb, -12, 12);
  },
  setTrackState(idx, patch, isBoss = false, level = 1) {
    const tr = this.getScoreState(isBoss, level).trackMix[idx];
    if (!tr) return;
    if (patch.mute !== undefined) tr.mute = Boolean(patch.mute);
    if (patch.gain !== undefined) tr.gain = clamp(patch.gain, 0, 2);
    if (patch.pan !== undefined) tr.pan = clamp(patch.pan, -1, 1);
    if (tr.gainNode) tr.gainNode.gain.value = tr.mute ? 0 : tr.gain;
    if (tr.panNode) tr.panNode.pan.value = clamp(tr.pan, -0.95, 0.95);
  },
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
  },
  setSilentSeek(active) {
    const next = Boolean(active);
    if (next === this._silentSeek) return next;
    this._silentSeek = next;
    this._bgmResyncPending = true;
    if (next) (this.silenceEngine(), this.flushBgmVoices({ keepMuted: true, fadeSec: 0 }));
    else if (!this._fastForwardMuted) this._setBgmSyncGate(1, 0.02);
    return next;
  },
  resyncBgm(simTimeSec = null) {
    this._bgmResyncPending = true;
    if (Number.isFinite(simTimeSec) && this._bgmLogical?.playing && this._bgmLogical.trackKey)
      this._updateLogicalBgm(true, this._bgmLogical.isBoss, this._bgmLogical.level, simTimeSec);
    if (this.ctx && !this._silentSeek && !this._fastForwardMuted) this.flushBgmVoices({ keepMuted: false });
  },
  _resolveBgmLookaheadSec() {
    const lat = (this.ctx?.baseLatency || 0) + (this.ctx?.outputLatency || 0);
    return clamp(lat * 2, this._isGecko ? 0.16 : 0.12, 0.25);
  },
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
  },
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
  _advanceScore(st, now, stepSecPerTick, stepLoopDur) {
    const lookAhead = now + this._resolveBgmLookaheadSec();
    if (lookAhead >= st.loopStart + stepLoopDur) {
      this._scheduleScoreWindow(st, now, stepSecPerTick, st.score.totalTicks);
      st.loopStart += stepLoopDur;
      st.cursors.fill(0);
    }
    this._scheduleScoreWindow(st, now, stepSecPerTick, (lookAhead - st.loopStart) / stepSecPerTick);
  },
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
  },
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
  duckForComms() {
    this._duckMix(0.62, 0.12, 0.55);
  },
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
  },
  _syncLogicalSongTime(lg, score, trackKey, t) {
    const loopDur = (lg.loopDurSec = resolveScoreLoopDurSec(score, trackKey));
    if (Number.isFinite(t)) {
      const elapsed = Math.max(0, t - lg.trackStartSimTime);
      lg.songTimeSec = loopDur > 0 ? elapsed % loopDur : elapsed;
    }
  },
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
  _loadCached(done, box, key, fn) {
    return done
      ? Promise.resolve(true)
      : (box[key] ||= fn().then(
          () => true,
          () => ((box[key] = null), false)
        ));
  },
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
  ensurePhase1Score() {
    return this.ensureScore('phase1');
  },
  get _boss1ScoreLoaded() {
    return Boolean(this._scoreLoaded?.boss1);
  },
  get _level2ScoresLoaded() {
    return Boolean(this._scoreLoaded?.level2 && this._scoreLoaded?.boss2);
  },
  ensureBoss1Score() {
    return this._loadCached(this._boss1ScoreLoaded, this, '_boss1ScorePromise', async () => {
      this._hydrateScoreState(this.bossState, await this._loadBoss1Module());
      this._scoreLoaded.boss1 = true;
    });
  },
  ensureLevel2Scores() {
    return this._loadCached(this._level2ScoresLoaded, this, '_level2ScoresPromise', async () => {
      const { LEVEL2_BGM_SCORE, BOSS2_BGM_SCORE } = await this._loadLevel2Module();
      this._hydrateScoreState(this.level2State, LEVEL2_BGM_SCORE);
      this._hydrateScoreState(this.boss2State, BOSS2_BGM_SCORE);
      this._scoreLoaded.level2 = this._scoreLoaded.boss2 = true;
    });
  },
  ensureLevel3Scores() {
    return Promise.all([this.ensureScore('level3'), this.ensureScore('boss3')]).then(([a, b]) => Boolean(a && b));
  },
  ensureSoundBank() {
    return this._loadCached(this._soundBankLoaded, this, '_soundBankPromise', async () => {
      this._soundBank = await this._loadSoundBank();
      this._soundBankLoaded = true;
    });
  },
  _syncFormants(isOrch) {
    for (const st of this._getScoreStates())
      for (const tr of st.trackMix)
        if (tr.formantNode) tr.formantNode.gain.value = isOrch ? 0 : tr.kind === 'trumpet' ? 3.2 : 2.8;
  },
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
  ensureAllScores() {
    return Promise.all([
      ...BGM_SCORE_KEYS.map((k) => this.ensureScore(k)),
      this.bgmSynthMode === 'ORCHESTRAL' ? this.ensureSoundBank() : Promise.resolve(true),
    ]).then((res) => res.every(Boolean));
  },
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
  },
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
  },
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
  _finishXfadeRamp(now, fadeInSec = 0.12) {
    this._bgmSwitchAt = 0;
    if (this.bgmXfadeGain?.gain)
      rampLinear(this.bgmXfadeGain.gain, now, 1, Math.max(fadeInSec, this._bgmXfadeEnd - now), 0.04);
  },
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
  _preloadUpcomingScores(isBoss, level) {
    if (this.bgmSynthMode === 'ORCHESTRAL' && !this._soundBankLoaded) this.ensureSoundBank();
    const targetKey = this._resolveBgmTrackKey(isBoss, level);
    if (!this._scoreLoaded[targetKey]) this.ensureScore(targetKey);
    if ((level === 1 || isBoss === 'boss1') && !this._boss1ScoreLoaded) this.ensureBoss1Score();
    if (level === 1 && isBoss === true && !this._level2ScoresLoaded) this.ensureLevel2Scores();
    if (level === 2 && isBoss === true && (!this._scoreLoaded.level3 || !this._scoreLoaded.boss3))
      this.ensureLevel3Scores();
  },
  updateBGM(isPlaying, isBoss = false, level = 1, simTimeSec = null) {
    this._updateLogicalBgm(isPlaying, isBoss, level, simTimeSec);
    if (isPlaying) this._preloadUpcomingScores(isBoss, level);
    if (this._silentSeek || this._fastForwardMuted || !this.ctx || this.muted || !isPlaying || !this.bgmEnabled)
      return;
    if (this.ctx.state && this.ctx.state !== 'running') return void (this._bgmResyncPending = true);
    this._stepBgm(isBoss, level, simTimeSec);
  },
};
