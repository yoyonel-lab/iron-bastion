import test from 'node:test';
import assert from 'node:assert/strict';
import { createDomMock, createAudioContextMock } from './helpers/mocks.mjs';
import { defaultSettings } from '../src/core/settings.js';
import { SIM_EVENT, createOutbox } from '../src/core/outbox.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';
import { createAudioEngine } from '../src/audio/AudioEngine.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';
import { createReplayController } from '../src/app/replayController.js';
import { createReplayRecorder } from '../src/app/replayRecorder.js';
import { encodeReplayBinary } from '../src/core/replayFormat.js';
import { createReplayBar, formatReplayAudioBadge } from '../src/ui/replayBar.js';
import { createDebugClock } from '../src/app/debugClock.js';
import { createGameState } from '../src/gameplay/state.js';

function makeAudioHarness(preset = 'HIGH') {
  createDomMock();
  globalThis.window.AudioContext = createAudioContextMock();
  const sfx = new SoundEngine({ ...defaultSettings, preset });
  const audio = createAudioEngine(sfx.settings, sfx);
  audio.init();
  return { sfx, audio };
}

test('Suite 3: SoundEngine derives MIDI cursors/anchor from simTime, handles negative loopStart and wraparound', () => {
  const { sfx, audio } = makeAudioHarness();
  sfx.ctx.currentTime = 1.0;

  // Start mid-track at simTime = 15.0s (ctx.currentTime < songTimeSec -> negative loopStart must still sync!)
  sfx.updateBGM(true, false, 1, 0.0);
  const st0 = audio.getBgmState();
  assert.equal(st0.trackKey, 'phase1');
  assert.equal(st0.driftMs, 0);
  assert.equal(st0.resyncCount, 1);
  assert.ok(sfx.bgmVoiceEndTimes.length > 0);

  // Advance 1s in lockstep at 1x -> zero spurious resync, drift stays 0 ms
  for (let i = 1; i <= 60; i++) {
    sfx.ctx.currentTime = 1.0 + i / 60;
    sfx.updateBGM(true, false, 1, i / 60);
  }
  const st1 = audio.getBgmState();
  assert.equal(st1.resyncCount, 1);
  assert.ok(Math.abs(st1.driftMs) < 1);

  // Inject large wall-clock drift (+0.45s without simTime advancing) -> auto-resync + flush
  sfx.ctx.currentTime += 0.45;
  sfx.updateBGM(true, false, 1, 1.0 + 1 / 60);
  const stDrift = audio.getBgmState();
  assert.equal(stDrift.resyncCount, 2);
  assert.ok(Math.abs(stDrift.driftMs) < 1);

  // Jump to mid-loop where ctx.currentTime < songTimeSec -> negative loopStart must still sync cleanly
  const loopDur = stDrift.loopDurSec;
  assert.ok(loopDur > 4);
  sfx.ctx.currentTime = 2.0;
  sfx.updateBGM(true, false, 1, loopDur * 0.5);
  assert.ok(sfx.activeScoreState.loopStart < 0);
  const stMid = audio.getBgmState();
  assert.ok(Math.abs(stMid.driftMs) < 1);

  // Jump near end of loop and step across wraparound boundary (lookAhead wraps st.loopStart += wallLoopDur)
  const nearEndSim = loopDur - 0.05;
  sfx.ctx.currentTime = 2.0;
  sfx.updateBGM(true, false, 1, nearEndSim);
  const stNearEnd = audio.getBgmState();
  assert.ok(Math.abs(stNearEnd.driftMs) < 1);

  sfx.ctx.currentTime = 2.08;
  sfx.updateBGM(true, false, 1, nearEndSim + 0.08);
  const stWrapped = audio.getBgmState();
  assert.ok(Math.abs(stWrapped.driftMs) < 5);

  audio.dispose();
});

test('Suite 3: Pause flushes active BGM voices and resume / late AudioContext unlock resyncs to exact simTime', () => {
  const { sfx, audio } = makeAudioHarness();
  sfx.ctx.currentTime = 5.0;
  sfx.updateBGM(true, false, 1, 2.0);
  assert.ok(sfx.bgmVoiceEndTimes.length > 0);
  const resyncBefore = audio.getBgmState().resyncCount;

  // Pause: flushes active voices immediately and keeps duck contract
  assert.equal(audio.setPauseDuck(true), true);
  assert.equal(sfx.bgmDuckGain.gain.value, 0.3);
  assert.equal(sfx.bgmVoiceEndTimes.length, 0);

  // 3 seconds pass on wall clock while simTime is frozen at 2.0s
  sfx.ctx.currentTime = 8.0;
  assert.equal(audio.setPauseDuck(false), true);
  assert.equal(sfx.bgmDuckGain.gain.value, 1.0);
  sfx.updateBGM(true, false, 1, 2.0 + 1 / 60);

  const afterResume = audio.getBgmState();
  assert.equal(afterResume.resyncCount, resyncBefore + 1);
  assert.ok(Math.abs(afterResume.driftMs) < 1);
  assert.ok(sfx.bgmVoiceEndTimes.length > 0);

  // Suspended AudioContext waking mid-replay at simTime=14.5s must lock onto 14.5s, not 0s
  sfx.ctx.state = 'suspended';
  sfx.updateBGM(true, false, 1, 14.5);
  sfx.ctx.state = 'running';
  sfx.ctx.currentTime = 9.0;
  sfx.updateBGM(true, false, 1, 14.5 + 1 / 60);
  const afterUnlock = audio.getBgmState();
  assert.ok(Math.abs(afterUnlock.audioCtxSongTimeSec - afterUnlock.songTimeSec) < 0.02);
  assert.ok(Math.abs(afterUnlock.driftMs) < 1);

  audio.dispose();
});

test('Suite 3: Speed transitions 0.5x -> 2x -> 4x -> 1x scale tempo, mute fast-forward cleanly, and resync on return', () => {
  const { sfx, audio } = makeAudioHarness();
  const outbox = createOutbox(32);
  const state = { simTime: 0, debugSpeedMul: 1, attractMode: false };
  const consumer = createOutboxConsumer({ audioEngine: audio, state, doc: null });

  sfx.ctx.currentTime = 1.0;
  outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, 0, 1);
  consumer.flush(outbox);
  assert.equal(audio.getBgmState().speedMul, 1);
  assert.equal(audio.getBgmState().fastForwardMuted, false);

  // Switch to 0.5x slow-motion: audible half-tempo locked to simTime
  state.debugSpeedMul = 0.5;
  state.simTime = 0.5;
  sfx.ctx.currentTime = 2.0; // +1.0s wall clock == +0.5s simTime at 0.5x
  outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, 0, 1);
  consumer.flush(outbox);
  const stHalf = audio.getBgmState();
  assert.equal(stHalf.speedMul, 0.5);
  assert.equal(stHalf.fastForwardMuted, false);
  assert.ok(Math.abs(stHalf.driftMs) < 1);
  assert.ok(sfx.bgmVoiceEndTimes.length > 0);

  // Advance another 1s wall clock at 0.5x (+0.5s simTime) -> stays locked with 0 extra resync
  const resyncAtHalf = stHalf.resyncCount;
  state.simTime = 1.0;
  sfx.ctx.currentTime = 3.0;
  outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, 0, 1);
  consumer.flush(outbox);
  assert.equal(audio.getBgmState().resyncCount, resyncAtHalf);
  assert.ok(Math.abs(audio.getBgmState().driftMs) < 1);

  // Switch to 2x accelerated audible tempo: stays locked to simTime with pitch-invariant 2x tempo
  state.debugSpeedMul = 2;
  state.simTime = 1.0 + 2 / 60;
  sfx.ctx.currentTime = 3.0 + 1 / 60;
  outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, 0, 1);
  consumer.flush(outbox);
  const st2x = audio.getBgmState();
  assert.equal(st2x.speedMul, 2);
  assert.equal(st2x.fastForwardMuted, false);
  assert.ok(Math.abs(st2x.driftMs) < 1);
  assert.ok(sfx.bgmVoiceEndTimes.length > 0);
  const resyncAt2x = st2x.resyncCount;
  // Advance 0.5s wall clock at 2x (+1.0s simTime) -> 0 extra resync, 0ms drift
  state.simTime += 1.0;
  sfx.ctx.currentTime += 0.5;
  outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, 0, 1);
  consumer.flush(outbox);
  assert.equal(audio.getBgmState().resyncCount, resyncAt2x);
  assert.ok(Math.abs(audio.getBgmState().driftMs) < 1);

  // Switch to 4x fast-forward (> 2x): BGM muted & flushed, SFX suppressed, _bgmLogical stays exact
  state.debugSpeedMul = 4;
  state.simTime = 11.0;
  sfx.ctx.currentTime = 6.0;
  const sfxBefore = sfx.voiceEndTimes.length;
  outbox.emit(SIM_EVENT.AUDIO_LASER, 1, 0);
  outbox.emit(SIM_EVENT.AUDIO_EXPLOSION, 0, 0, 0, 0, 'small');
  outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, 0, 1);
  consumer.flush(outbox);
  assert.equal(audio.getBgmState().fastForwardMuted, true);
  assert.equal(sfx.bgmVoiceEndTimes.length, 0);
  assert.equal(sfx.voiceEndTimes.length, sfxBefore, 'Transient SFX suppressed during >2x fast-forward');
  assert.equal(sfx.bgmSyncGain.gain.value, 0);
  assert.ok(Math.abs(audio.getBgmState().songTimeSec - (11.0 % audio.getBgmState().loopDurSec)) < 1e-6);

  // Return to 1x: immediate resync at simTime=11.0s with 0ms drift and voices active
  state.debugSpeedMul = 1;
  state.simTime = 11.0 + 1 / 60;
  sfx.ctx.currentTime = 6.0 + 1 / 60;
  outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, 0, 1);
  consumer.flush(outbox);
  const stBack = audio.getBgmState();
  assert.equal(stBack.fastForwardMuted, false);
  assert.equal(sfx.bgmSyncGain.gain.value, 1);
  assert.ok(Math.abs(stBack.driftMs) < 1);
  assert.ok(sfx.bgmVoiceEndTimes.length > 0);
  assert.equal(sfx.droppedBgmVoices, 0);

  audio.dispose();
});

test('Suite 3: crossfadeBgm follows simTime (not wall clock) and proactive/late ensureLevel2Scores avoid S2 drift', async () => {
  const { sfx, audio } = makeAudioHarness();
  sfx.ctx.currentTime = 1.0;

  // Start S1 corridor at simTime=0, trigger crossfade at simTime=1.0 (half = 0.36s -> switch at simTime=1.36s)
  sfx.updateBGM(true, false, 1, 0.0);
  sfx.updateBGM(true, false, 1, 1.0);
  sfx.crossfadeBgm(0.8, 1.0);

  // Even if wall clock jumps +5s, simTime=1.20 < 1.36 must hold phase1!
  sfx.ctx.currentTime = 6.0;
  sfx.updateBGM(true, true, 1, 1.2);
  assert.equal(audio.getBgmState().trackKey, 'phase1');
  assert.equal(sfx.activeScoreState, sfx.phase1State);

  // Once simTime >= 1.36, switches cleanly to boss1 AND triggers proactive ensureLevel2Scores()!
  sfx.ctx.currentTime = 6.2;
  sfx.updateBGM(true, true, 1, 1.4);
  assert.equal(audio.getBgmState().trackKey, 'boss1');
  assert.equal(sfx.activeScoreState, sfx.bossState);
  await sfx.ensureLevel2Scores();
  assert.equal(audio.getBgmState().level2ScoresLoaded, true);

  // Test late-hydration safety net on a fresh SoundEngine where level2 enters BEFORE load completes
  const { sfx: sfxLate, audio: audioLate } = makeAudioHarness();
  let resolveLoader;
  const realLoader = sfxLate._loadLevel2Module;
  sfxLate._loadLevel2Module = () =>
    new Promise((resolve) => {
      resolveLoader = () => realLoader().then(resolve);
    });
  sfxLate.ctx.currentTime = 2.0;
  sfxLate.updateBGM(true, false, 2, 10.0); // enters S2 logically at t=10.0
  sfxLate.updateBGM(true, false, 2, 12.5); // 2.5s elapsed while loading
  resolveLoader();
  await sfxLate.ensureLevel2Scores();
  sfxLate.ctx.currentTime = 4.5;
  sfxLate.updateBGM(true, false, 2, 12.5 + 1 / 60);
  const stLate = audioLate.getBgmState();
  assert.equal(stLate.trackKey, 'level2');
  assert.ok(Math.abs(stLate.songTimeSec - (2.5 + 1 / 60)) < 0.02, 'Late hydration preserves exact elapsed offset');
  assert.ok(Math.abs(stLate.driftMs) < 1);

  audio.dispose();
  audioLate.dispose();
});

test('Suite 3: Silent seek (fastForwardSilent) preserves _bgmLogical across transitions & preload hooks run before replay', async () => {
  const { sfx, audio } = makeAudioHarness();
  const outbox = createOutbox(64);
  const state = {
    simTime: 0,
    level: 1,
    score: 0,
    shield: 100,
    autoFire: false,
    debugSpeedMul: 1,
    attractMode: false,
    fsm: { current: 'CORRIDOR_PLAY' },
    tickInput: { active: false, sx: 0, sy: 0, bank: 0, boost: 0, brake: 0 },
  };
  let sfxTriggered = 0;
  const consumer = createOutboxConsumer({ audioEngine: audio, state, doc: null });
  let stepIdx = 0;
  const sim = {
    outbox,
    startMission: () => {
      state.simTime = 0;
      stepIdx = 0;
      outbox.emit(SIM_EVENT.AUDIO_RESET_BGM);
    },
    savePrevState: () => {},
    stepPhysics: (dt) => {
      state.simTime += dt;
      stepIdx++;
      outbox.emit(SIM_EVENT.AUDIO_LASER, 1, 0);
      if (stepIdx === 30) outbox.emit(SIM_EVENT.AUDIO_CROSSFADE_BGM, 0.4);
      const isBoss = stepIdx >= 30;
      outbox.emit(SIM_EVENT.AUDIO_UPDATE_BGM, 1, isBoss ? 1 : 0, 2);
    },
  };
  const origLaser = sfx.playLaser.bind(sfx);
  sfx.playLaser = (...a) => {
    sfxTriggered++;
    return origLaser(...a);
  };

  let preloadCalls = 0;
  const n = 120;
  const replayBin = encodeReplayBinary({
    seed: 123,
    startLevel: 2,
    totalTicks: n,
    meta: { mode: 'sector2' },
    sx: new Int16Array(n),
    sy: new Int16Array(n),
    boost: new Uint8Array(n),
    brake: new Uint8Array(n),
    flags: new Uint16Array(n),
  });
  const controller = createReplayController({
    state,
    keys: new Set(),
    sim,
    flushOutbox: () => consumer.flush(outbox),
    flushSilentBgm: () => consumer.flushSilentBgm(outbox),
    preloadAudioScores: async () => {
      preloadCalls++;
      await audio.ensureLevel2Scores();
    },
    setSilentSeek: (active) => audio.setSilentSeek(active),
    onAudioResync: (t) => audio.resyncBgm(t),
    fetchImpl: async () => ({ ok: true, arrayBuffer: async () => replayBin.buffer.slice(0) }),
  });

  await controller.playReplayCut('replays/sector2.ibr2', { startTick: 60, endTick: 100, loop: false });
  assert.equal(preloadCalls, 1);
  assert.equal(audio.getBgmState().level2ScoresLoaded, true);
  assert.equal(sfxTriggered, 0, 'Silent seek must not play transient SFX');
  assert.equal(sfx.bgmVoiceEndTimes.length, 0, 'Silent seek must not schedule BGM voices');
  assert.equal(audio.getBgmState().trackKey, 'boss2');
  assert.ok(audio.getBgmState().songTimeSec > 0.25);

  // Next audible tick locks real WebAudio onto exact boss2 songTimeSec
  sfx.ctx.currentTime = 3.0;
  sim.stepPhysics(1 / 60);
  consumer.flush(outbox);
  const stAfterSeek = audio.getBgmState();
  assert.equal(stAfterSeek.trackKey, 'boss2');
  assert.ok(Math.abs(stAfterSeek.driftMs) < 1);
  assert.ok(sfx.bgmVoiceEndTimes.length > 0);

  // Also verify replayRecorder.startReplayFromBytes awaits preloadAudioScores and calls onAudioResync
  let recPreloads = 0;
  let recResyncs = 0;
  const recorder = createReplayRecorder({
    state,
    keys: new Set(),
    sim,
    rawStartMission: sim.startMission,
    flushOutbox: () => consumer.flush(outbox),
    preloadAudioScores: async () => {
      recPreloads++;
      await audio.ensureLevel2Scores();
    },
    onAudioResync: () => {
      recResyncs++;
    },
  });
  const bin = encodeReplayBinary({
    seed: 7,
    startLevel: 2,
    totalTicks: 4,
    sx: new Int16Array(4),
    sy: new Int16Array(4),
    boost: new Uint8Array(4),
    brake: new Uint8Array(4),
    flags: new Uint16Array(4),
  });
  await recorder.startReplayFromBytes(bin);
  assert.equal(recPreloads, 1);
  recorder.resumeFromPause();
  recorder.stop();
  assert.equal(recResyncs, 2);

  audio.dispose();
});

test('Suite 3: Free-running fallback (bgm.html without simTime) and flushBgmVoices without ctx stay backward compatible', async () => {
  createDomMock();
  globalThis.window.AudioContext = createAudioContextMock();
  const sfx = new SoundEngine({ ...defaultSettings });
  assert.equal(sfx.flushBgmVoices(), 0);
  await sfx.ensureLevel2Scores();
  sfx.init();
  sfx.ctx.currentTime = 2.0;
  sfx.updateBGM(true, 'level2');
  assert.equal(sfx.activeScoreState, sfx.level2State);
  sfx.crossfadeBgm(0.5);
  sfx.updateBGM(true, 'boss2');
  assert.equal(sfx.activeScoreState, sfx.level2State);
  sfx.ctx.currentTime += 0.35;
  sfx.updateBGM(true, 'boss2');
  assert.equal(sfx.activeScoreState, sfx.boss2State);
  sfx.dispose();
});

function makeBarDom() {
  const makeNode = (tag) => {
    const listeners = new Map();
    const node = {
      tagName: tag,
      id: '',
      type: '',
      textContent: '',
      dataset: {},
      style: {},
      children: [],
      removed: false,
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      click() {
        for (const fn of listeners.get('click') || []) fn();
      },
      blur() {},
      remove() {
        this.removed = true;
      },
    };
    return node;
  };
  return {
    body: makeNode('body'),
    createElement: (tag) => makeNode(tag),
  };
}

test('Suite 3: Replay playback bar UI controls Pause, 0.5x/1x/2x/4x, Audio unlock, Restart, and live drift badge', () => {
  const { sfx, audio } = makeAudioHarness();
  const state = { userPaused: false, debugClockPaused: false, debugSpeedMul: 1 };
  let flushCalls = 0;
  let restartCalls = 0;
  const barDoc = makeBarDom();
  barDoc.body.classList = { contains: (c) => c === 'debug-unlocked' };

  // Test badge formatting across all states
  assert.equal(formatReplayAudioBadge(null, false), 'BGM --');
  assert.match(
    formatReplayAudioBadge({ trackKey: 'phase1', songTimeSec: 1.25, audioCtxState: 'suspended' }, false),
    /AUDIO LOCKED/
  );
  assert.match(
    formatReplayAudioBadge(
      { trackKey: 'phase1', songTimeSec: 1.25, audioCtxState: 'running', resyncCount: 2 },
      true
    ),
    /PAUSED/
  );
  assert.match(
    formatReplayAudioBadge(
      {
        trackKey: 'boss1',
        songTimeSec: 4.5,
        audioCtxState: 'running',
        fastForwardMuted: true,
        speedMul: 4,
        resyncCount: 3,
      },
      false
    ),
    /FF-MUTE \(4x\)/
  );
  assert.match(
    formatReplayAudioBadge(
      {
        trackKey: 'level2',
        songTimeSec: 3.2,
        audioCtxSongTimeSec: 3.2,
        driftMs: 1.4,
        audioCtxState: 'running',
        resyncCount: 1,
      },
      false
    ),
    /Δ \+1ms/
  );
  assert.match(
    formatReplayAudioBadge(
      {
        trackKey: '',
        songTimeSec: NaN,
        audioCtxSongTimeSec: null,
        driftMs: -4.2,
        audioCtxState: 'running',
      },
      false
    ),
    /BGM idle · sim -- · ctx -- · Δ -4ms/
  );
  assert.match(
    formatReplayAudioBadge(
      {
        trackKey: 'phase1',
        songTimeSec: 2.0,
        audioCtxSongTimeSec: 2.0,
        driftMs: null,
        audioCtxState: 'running',
      },
      false
    ),
    /Δ --/
  );

  sfx.ctx.state = 'suspended';
  const bar = createReplayBar({
    state,
    audio,
    getLoopRef: () => ({
      flushResumeClock: () => {
        flushCalls++;
      },
    }),
    onRestart: () => {
      restartCalls++;
    },
    doc: barDoc,
  });

  const walk = (node) => [node, ...(node?.children || []).flatMap(walk)];
  const children = walk(bar.element);
  const unlockBtn = children.find((c) => c.id === 'replay-btn-audio');
  const pauseBtn = children.find((c) => c.id === 'replay-btn-pause');
  const restartBtn = children.find((c) => c.id === 'replay-btn-restart');
  const btnHalf = children.find((c) => c.dataset?.speed === '0.5');
  const btnFast = children.find((c) => c.dataset?.speed === '4');
  const badge = children.find((c) => c.id === 'replay-audio-badge');

  assert.equal(unlockBtn.dataset.audioState, 'locked');
  assert.match(badge.textContent, /AUDIO LOCKED/);

  // Simulate audio unlock on click while suspended
  unlockBtn.click();
  sfx.ctx.state = 'running';
  sfx.ctx.currentTime = 2.0;
  sfx.updateBGM(true, false, 1, 1.0);
  bar.syncControls();
  assert.equal(unlockBtn.dataset.audioState, 'running');

  // Pause & Resume buttons (VLC play/pause icon toggle)
  pauseBtn.click();
  assert.equal(state.userPaused, true);
  assert.equal(pauseBtn.dataset.icon, 'play');
  assert.match(badge.textContent, /PAUSED/);

  pauseBtn.click();
  assert.equal(state.userPaused, false);
  assert.equal(pauseBtn.dataset.icon, 'pause');
  assert.equal(flushCalls, 1);

  // Speed buttons 0.5x & 4x
  btnHalf.click();
  assert.equal(state.debugSpeedMul, 0.5);
  assert.equal(audio.getBgmState().speedMul, 0.5);

  btnFast.click();
  assert.equal(state.debugSpeedMul, 4);
  assert.equal(audio.getBgmState().fastForwardMuted, true);
  assert.match(badge.textContent, /FF-MUTE/);

  // Restart button resets speed=1x, unpauses, calls onRestart
  restartBtn.click();
  assert.equal(state.debugSpeedMul, 1);
  assert.equal(state.userPaused, false);
  assert.equal(restartCalls, 1);

  // Render throttle (ignores < 100ms, updates >= 100ms) & post-dispose guards
  bar.render(1000);
  bar.render(1050);
  bar.render(1150);

  bar.dispose();
  bar.dispose(); // idempotent
  bar.render(2000);
  bar.syncControls();

  // Also verify debugClock propagates audio speed/pause/resync callbacks
  const { state: dcState, kin } = createGameState();
  const events = [];
  const clock = createDebugClock({
    state: dcState,
    kin,
    sim: { startMission: () => {} },
    sceneryList: [],
    canyonSceneryList: [],
    jungleSceneryList: [],
    boss: null,
    canyonBoss: null,
    boaBoss: null,
    getLoopRef: () => ({ flushResumeClock: () => {}, renderCurrentFrame: () => {} }),
    onAudioSpeedChange: (m) => events.push(['speed', m]),
    onAudioPauseChange: (p) => events.push(['pause', p]),
    onAudioResync: (t) => events.push(['resync', t]),
  });
  clock.setActive(true);
  clock.recordFrame();
  clock.setSpeed(2);
  clock.setPaused(true);
  clock.stepBackward(1);
  clock.setActive(false);
  assert.ok(events.some(([k, v]) => k === 'speed' && v === 2));
  assert.ok(events.some(([k, v]) => k === 'pause' && v === true));
  assert.ok(events.some(([k]) => k === 'resync'));

  audio.dispose();
});
