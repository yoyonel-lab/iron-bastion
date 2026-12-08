import test from 'node:test';
import assert from 'node:assert/strict';
import { createDomMock, createAudioContextMock } from './helpers/mocks.mjs';
import { defaultSettings } from '../src/core/settings.js';
import { isGeckoEngine } from '../src/core/device.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';
import { createAudioEngine } from '../src/audio/AudioEngine.js';

function makeInstrumentedAudioContext({ sampleRate = 48000 } = {}) {
  const Base = createAudioContextMock();
  return class InstrumentedAudioContext extends Base {
    constructor(opts) {
      super(opts);
      this.currentTime = 0;
      this.sampleRate = sampleRate;
      this._created = { convolver: 0, delay: 0, osc: 0, gain: 0, bufferSrc: 0 };
      this._disconnected = new Set();
      this._connections = [];
      this._sources = [];
    }

    _wrap(node) {
      const origConn = node.connect?.bind(node);
      const origDisc = node.disconnect?.bind(node);
      node.connect = (dest, ...rest) => {
        this._connections.push([node, dest]);
        return origConn ? origConn(dest, ...rest) : dest;
      };
      node.disconnect = (...args) => {
        this._disconnected.add(node);
        return origDisc ? origDisc(...args) : undefined;
      };
      return node;
    }

    createGain() {
      this._created.gain++;
      return this._wrap(super.createGain());
    }
    createOscillator() {
      this._created.osc++;
      const osc = this._wrap(super.createOscillator());
      this._sources.push(osc);
      return osc;
    }
    createBufferSource() {
      this._created.bufferSrc++;
      const src = this._wrap(super.createBufferSource());
      this._sources.push(src);
      return src;
    }
    createStereoPanner() {
      return this._wrap(super.createStereoPanner());
    }
    createBiquadFilter() {
      return this._wrap(super.createBiquadFilter());
    }
    createConvolver() {
      this._created.convolver++;
      return this._wrap(super.createConvolver());
    }
    createDelay(max) {
      this._created.delay++;
      return this._wrap(super.createDelay(max));
    }
  };
}

test('Audio Budget Lock #1: _prebaked Float32Arrays are freed post-init (MOBILE, HIGH, and 44.1kHz SR mismatch) & PCM budgets respected', async () => {
  createDomMock();
  globalThis.window.AudioContext = makeInstrumentedAudioContext({ sampleRate: 48000 });

  // MOBILE: prewarm -> init immediately releases _prebaked (0 Convolver/Delay/LFO)
  const mob = new SoundEngine({ ...defaultSettings, preset: 'MOBILE' });
  mob.prewarmBuffers(48000);
  const preMob = mob.getStats().prebakedBytes;
  assert.ok(preMob > 350_000 && preMob <= 450_000, `MOBILE prebaked expected ~401 KiB, got ${preMob}`);
  mob.init();
  const mobStats = mob.getStats();
  assert.equal(mobStats.prebakedBytes, 0, 'MOBILE _prebaked must be 0 after init()');
  assert.ok(mobStats.pcmBufferBytes > 350_000 && mobStats.pcmBufferBytes <= 450_000);
  assert.equal(mob.ctx._created.convolver, 0, 'MOBILE must allocate 0 ConvolverNode');
  assert.equal(mob.ctx._created.delay, 0, 'MOBILE must allocate 0 DelayNode');
  assert.equal(mob.sharedVibLfo, null, 'MOBILE must allocate 0 sharedVibLfo');
  assert.equal(mobStats.convolverConnected, false);
  assert.equal(mobStats.graphPreset, 'MOBILE');
  assert.equal(
    mob.ctx.options.latencyHint,
    'balanced',
    'MOBILE must use balanced (avoids Android deep-buffer ~400ms)'
  );
  mob.dispose();

  // DESKTOP HIGH: noise/percussion freed at init, reverb IR freed after deferred attach
  const desk = new SoundEngine({ ...defaultSettings, preset: 'HIGH' });
  desk.prewarmBuffers(48000);
  const preDesk = desk.getStats().prebakedBytes;
  assert.ok(preDesk > 1_000_000 && preDesk <= 1_200_000, `Desktop prebaked expected ~1.03 MiB, got ${preDesk}`);
  desk.init();
  assert.ok(desk.getStats().prebakedBytes < preDesk, 'Noise/percussion prebaked freed at init');
  await new Promise((r) => setTimeout(r, 35));
  const deskStats = desk.getStats();
  assert.equal(deskStats.prebakedBytes, 0, 'Desktop _prebaked must be 0 after reverb IR attach');
  assert.ok(deskStats.pcmBufferBytes > 1_000_000 && deskStats.pcmBufferBytes <= 1_200_000);
  assert.equal(deskStats.convolverConnected, true);
  assert.equal(deskStats.graphPreset, 'DESKTOP');
  desk.dispose();

  // Sample-rate mismatch (48kHz prewarm vs 44.1kHz AudioContext): _prebaked purged immediately
  globalThis.window.AudioContext = makeInstrumentedAudioContext({ sampleRate: 44100 });
  const srMismatch = new SoundEngine({ ...defaultSettings, preset: 'HIGH' });
  srMismatch.prewarmBuffers(48000);
  assert.ok(srMismatch.getStats().prebakedBytes > 1_000_000);
  srMismatch.init();
  assert.equal(srMismatch.getStats().prebakedBytes, 0, 'Mismatched _prebaked must be purged at init');
  srMismatch.dispose();
});

test('Audio Budget Lock #2: zero 120s clock deadlock & clean node reset after MOBILE <-> HIGH syncPresetGraph()', () => {
  createDomMock();
  globalThis.window.AudioContext = makeInstrumentedAudioContext({ sampleRate: 48000 });
  const sfx = new SoundEngine({ ...defaultSettings, preset: 'HIGH' });
  sfx.init();

  // Simulate 120s of gameplay populating every clock timestamp, ducking, and BGM voices
  sfx.ctx.currentTime = 120.0;
  sfx._duckMix(0.4, 0.5, 0.5);
  sfx.playHit(false, 0, 10);
  sfx.playEnemyFire(0, 10);
  sfx.playWaterSplash(0, 10, 1.0);
  sfx.playLowShieldAlert();
  sfx.playArmorRicochet(0, 10);
  sfx.setThrust(0.5, false);
  for (let i = 0; i < 20; i++) sfx.bgmVoiceEndTimes.push(125.0);
  assert.equal(sfx.getStats().duckActive, true);

  // Switch preset HIGH -> MOBILE (new AudioContext starts at currentTime = 0!)
  sfx.settings.preset = 'MOBILE';
  assert.equal(sfx.syncPresetGraph(), true);
  assert.equal(sfx.ctx.currentTime, 0);
  assert.equal(sfx.getStats().duckActive, false);
  assert.equal(sfx.getStats().activeBgmVoices, 0);
  assert.equal(sfx.convolver, null);
  assert.equal(sfx.shaper, null);

  // Advance to t = 0.05s: ALL throttled SFX and BGM must fire immediately (no 120s silence!)
  sfx.ctx.currentTime = 0.05;
  const beforeVoices = sfx.voiceEndTimes.length;
  sfx.playHit(false, 0, 10);
  sfx.playEnemyFire(0, 10);
  sfx.playWaterSplash(0, 10, 1.0);
  sfx.playLowShieldAlert();
  sfx.playArmorRicochet(0, 10);
  assert.equal(
    sfx.voiceEndTimes.length - beforeVoices,
    5,
    'All 5 throttled SFX must fire immediately after switch'
  );
  sfx.updateBGM(true, false, 1);
  assert.ok(sfx.bgmVoiceEndTimes.length > 0, 'BGM must schedule voices immediately at t=0.05s after switch');
  sfx.dispose();
});

test('Audio Budget Lock #3 & #4: _pruneVoices disconnects expired buses, comms routes to commsGain, and playPartShear does not truncate early', () => {
  createDomMock();
  globalThis.window.AudioContext = makeInstrumentedAudioContext({ sampleRate: 48000 });
  const sfx = new SoundEngine({ ...defaultSettings, preset: 'HIGH' });
  sfx.init();

  // #3a: Comms chirp & voice bleep must attach their voice bus to commsGain (zero orphan bus on sfxGain)
  sfx.playCommsChirp('FOX');
  const chirpBus = sfx._voiceMeta[sfx._voiceMeta.length - 1].gainNode;
  assert.ok(
    sfx.ctx._connections.some(([src, dst]) => src === chirpBus && dst === sfx.commsGain),
    'playCommsChirp voice bus must connect to commsGain'
  );
  assert.equal(
    sfx.ctx._connections.some(([src, dst]) => src === chirpBus && dst === sfx.sfxGain),
    false,
    'playCommsChirp must not connect an orphan bus to sfxGain'
  );

  sfx.playVoiceBleep(340);
  const bleepBus = sfx._voiceMeta[sfx._voiceMeta.length - 1].gainNode;
  assert.ok(sfx.ctx._connections.some(([src, dst]) => src === bleepBus && dst === sfx.commsGain));

  // #3b: _pruneVoices must disconnect every expired voice bus (both partial and full prune)
  sfx.ctx.currentTime = 0.1; // bleep expired (0.055), chirp still active (0.26)
  sfx._pruneVoices(0.1);
  assert.equal(sfx.ctx._disconnected.has(bleepBus), true, 'Partial prune must disconnect expired gainNode');
  assert.equal(sfx.ctx._disconnected.has(chirpBus), false);
  sfx.ctx.currentTime = 1.0; // all expired
  sfx._pruneVoices(1.0);
  assert.equal(sfx.ctx._disconnected.has(chirpBus), true, 'Full prune must disconnect remaining expired gainNode');

  // #4: playPartShear(heavy) must keep spatial rootOut alive until shear noise ends (~0.54s), not modal hit (~0.32s)
  sfx.ctx.currentTime = 2.0;
  const sourcesBefore = sfx.ctx._sources.length;
  sfx.playPartShear(0.5, true);
  const shearSources = sfx.ctx._sources.slice(sourcesBefore);
  const modalOscs = shearSources.filter((s) => s.frequency);
  const shearNoise = shearSources[shearSources.length - 1];
  // Fire modal hit onended at t=0.335s -> panner/rootOut must NOT be disconnected yet!
  const discCountBeforeModal = sfx.ctx._disconnected.size;
  modalOscs.forEach((o) => o.onended?.());
  const shearPanner = sfx.ctx._connections.find(([_s, d]) => d === sfx._voiceMeta[0].gainNode)?.[0];
  assert.equal(
    sfx.ctx._disconnected.has(shearPanner),
    false,
    'playPartShear modal hit must not disconnect spatial rootOut before shear noise ends'
  );
  assert.ok(sfx.ctx._disconnected.size > discCountBeforeModal);
  shearNoise.onended?.();
  assert.equal(
    sfx.ctx._disconnected.has(shearPanner),
    true,
    'playPartShear shear noise onended must disconnect spatial rootOut at 0.54s'
  );
  sfx.dispose();
});

test('Audio Budget Lock #5: ensureLevel2Scores retries after transient failure & dispose() removes global listeners', async () => {
  createDomMock();
  globalThis.window.AudioContext = makeInstrumentedAudioContext({ sampleRate: 48000 });
  const docAdded = [];
  const docRemoved = [];
  const origDocAdd = document.addEventListener.bind(document);
  document.addEventListener = (ev, fn) => {
    docAdded.push([ev, fn]);
    return origDocAdd(ev, fn);
  };
  document.removeEventListener = (ev, fn) => docRemoved.push([ev, fn]);

  const mdAdded = [];
  const mdRemoved = [];
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          addEventListener: (ev, fn) => mdAdded.push([ev, fn]),
          removeEventListener: (ev, fn) => mdRemoved.push([ev, fn]),
        },
      },
    });

    const audio = createAudioEngine({ ...defaultSettings, preset: 'HIGH' });
    const sfx = audio.sound;
    sfx.init();

    // Transient failure on first attempt must NOT permanently poison ensureLevel2Scores()
    let attempts = 0;
    const realLoader = sfx._loadLevel2Module;
    sfx._loadLevel2Module = () => {
      attempts++;
      if (attempts === 1) return Promise.reject(new Error('transient network error'));
      return realLoader();
    };
    const first = await sfx.ensureLevel2Scores();
    assert.equal(first, false);
    assert.equal(sfx._level2ScoresLoaded, false);
    const second = await sfx.ensureLevel2Scores();
    assert.equal(second, true);
    assert.equal(sfx._level2ScoresLoaded, true);
    assert.equal(attempts, 2);

    // dispose() removes BOTH visibilitychange and devicechange listeners cleanly
    audio.dispose();
    assert.equal(sfx.ctx, null);
    assert.equal(
      docRemoved.some(
        ([ev, fn]) => ev === 'visibilitychange' && docAdded.some(([e2, f2]) => e2 === ev && f2 === fn)
      ),
      true,
      'dispose() must remove visibilitychange listener'
    );
    assert.equal(
      mdRemoved.some(([ev, fn]) => ev === 'devicechange' && mdAdded.some(([e2, f2]) => e2 === ev && f2 === fn)),
      true,
      'dispose() must remove devicechange listener'
    );
  } finally {
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    else delete globalThis.navigator;
  }
});

test('Lot C Audio quick wins: A1 zero-alloc getScoreState, A2 adaptive lookahead & late-note counter, A5 noise offsets, A10 batched flush timer, A12 lazy boss1, A13 masterLimiter', async () => {
  createDomMock();
  globalThis.window.AudioContext = makeInstrumentedAudioContext({ sampleRate: 48000 });
  const sfx = new SoundEngine({ ...defaultSettings, preset: 'HIGH' });

  // A12: boss1 starts unloaded (EMPTY_BGM_SCORE) until ensureBoss1Score()
  assert.equal(sfx.bossState.score.tracks.length, 0);
  assert.equal(sfx.getBgmState().boss1ScoreLoaded, false);

  // Retry after transient failure
  const realBoss1Loader = sfx._loadBoss1Module;
  let attempts = 0;
  sfx._loadBoss1Module = () => {
    attempts++;
    if (attempts === 1) return Promise.reject(new Error('transient'));
    return realBoss1Loader();
  };
  assert.equal(await sfx.ensureBoss1Score(), false);
  assert.equal(await sfx.ensureBoss1Score(), true);
  assert.equal(sfx.getBgmState().boss1ScoreLoaded, true);
  assert.ok(sfx.bossState.score.tracks.length >= 7);

  // A1: getScoreState resolves all 6 string keys + fallback
  assert.equal(sfx.getScoreState('phase1'), sfx.phase1State);
  assert.equal(sfx.getScoreState('boss1'), sfx.bossState);
  assert.equal(sfx.getScoreState('level2'), sfx.level2State);
  assert.equal(sfx.getScoreState('boss2'), sfx.boss2State);
  assert.equal(sfx.getScoreState('level3'), sfx.level3State);
  assert.equal(sfx.getScoreState('boss3'), sfx.boss3State);
  assert.equal(sfx.getScoreState('unknown', 3), sfx.boss3State);

  // A13: masterLimiter WaveShaper created & wired comp -> masterLimiter -> master
  sfx.init();
  assert.ok(sfx.masterLimiter, 'masterLimiter WaveShaper must be created');
  const curve = sfx.masterLimiter.curve;
  assert.ok(curve && curve.length >= 1024);
  assert.ok(Math.abs(curve[Math.floor(curve.length / 2)]) < 0.01, 'center passes through 0');
  assert.ok(curve[curve.length - 1] < 1.0 && curve[curve.length - 1] > 0.9, 'soft-clips extremes below 1.0');

  // A2: adaptive lookahead clamped in [0.12, 0.25] + lateSkippedBgmNotes counter
  sfx.ctx.baseLatency = 0.01;
  sfx.ctx.outputLatency = 0.01;
  assert.equal(sfx._resolveBgmLookaheadSec(), 0.12);
  sfx.ctx.baseLatency = 0.06;
  sfx.ctx.outputLatency = 0.04;
  assert.ok(Math.abs(sfx._resolveBgmLookaheadSec() - 0.2) < 1e-6);
  sfx.ctx.baseLatency = 0.2;
  sfx.ctx.outputLatency = 0.1;
  assert.equal(sfx._resolveBgmLookaheadSec(), 0.25);

  const lateBefore = sfx.getStats().lateSkippedBgmNotes;
  sfx._scheduleScoreWindow(
    {
      score: { tracks: [{ events: [[0, 60, 100, 100]] }] },
      cursors: [0],
      trackMix: [{ kind: 'bass', gain: 0.5, pan: 0 }],
      loopStart: 0,
    },
    5.0,
    0.001,
    10
  );
  assert.equal(sfx.getStats().lateSkippedBgmNotes, lateBefore + 1);

  // A10: flushBgmVoices schedules a single batched timer for all flushed voices
  let timersScheduled = 0;
  const origSetTimeout = globalThis.setTimeout;
  const pendingCbs = [];
  globalThis.setTimeout = (fn, ms) => {
    timersScheduled++;
    pendingCbs.push(fn);
    return origSetTimeout(fn, ms);
  };
  try {
    sfx.ctx.currentTime = 10.0;
    const gains = [];
    for (let i = 0; i < 12; i++) {
      const g = sfx.ctx.createGain();
      gains.push(g);
      sfx._bgmActiveGains.push({ gainNode: g, endAt: 15.0 });
    }
    assert.equal(sfx.flushBgmVoices({ keepMuted: false, fadeSec: 0.012 }), 12);
    assert.equal(timersScheduled, 1, 'flushBgmVoices must batch all disconnects into 1 timer');
    pendingCbs.forEach((cb) => cb());
    for (const g of gains) assert.equal(sfx.ctx._disconnected.has(g), true);
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }

  // A5: random noise start offsets vary across consecutive hits
  const offsets = new Set();
  const origCreateBufSrc = sfx.ctx.createBufferSource.bind(sfx.ctx);
  sfx.ctx.createBufferSource = () => {
    const src = origCreateBufSrc();
    const origStart = src.start.bind(src);
    src.start = (when, offset = 0, dur) => {
      if (src.buffer === sfx.noiseBuffer || src.buffer === sfx.crackleBuffer) {
        offsets.add(Number(offset.toFixed(4)));
      }
      return origStart(when, offset, dur);
    };
    return src;
  };
  for (let i = 0; i < 8; i++) {
    sfx.ctx.currentTime = 20 + i * 0.2;
    sfx.playHit(false, 0, 10);
  }
  assert.ok(offsets.size >= 4, `expected varied noise start offsets, got ${offsets.size}`);

  sfx.dispose();
});

test('Audio Budget Lock #6: Gecko/Floorp explicit BiquadFilterNode channels, balanced latency, 0.65s IR & t=0 setTarget safety', () => {
  // 1. isGeckoEngine detection across Firefox/Floorp, Chromium/Brave, and missing UA
  assert.equal(
    isGeckoEngine({
      navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:153.0) Gecko/20100101 Firefox/153.0' },
    }),
    true
  );
  assert.equal(
    isGeckoEngine({
      navigator: {
        userAgent:
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    }),
    false
  );
  assert.equal(isGeckoEngine({}), false);
  assert.equal(isGeckoEngine(null), false);

  // 2. Instrument createBiquadFilter() so EVERY allocated filter is captured
  createDomMock();
  globalThis.window.navigator = {
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
  };
  const biquads = [];
  const Base = makeInstrumentedAudioContext({ sampleRate: 48000 });
  globalThis.window.AudioContext = class GeckoInstrumentedAC extends Base {
    createBiquadFilter() {
      const f = super.createBiquadFilter();
      biquads.push(f);
      return f;
    }
  };

  const sfx = new SoundEngine({ ...defaultSettings, preset: 'HIGH' });
  assert.equal(sfx._resolveReverbDurationSec(), 0.65, 'Gecko desktop must use lighter 0.65s reverb IR');
  sfx.init();
  assert.equal(sfx.ctx.options.latencyHint, 'balanced', 'Gecko desktop must use balanced latencyHint');
  assert.equal(sfx._resolveBgmLookaheadSec(), 0.16, 'Gecko desktop min BGM lookahead must be 0.16s');

  // At t = 0, setThrust must NOT call cancelScheduledValues(0) (avoids Gecko wiping initial gain 0 -> 1.0)
  let cancelAtZero = 0;
  const origCancel = sfx.engineGain.gain.cancelScheduledValues.bind(sfx.engineGain.gain);
  sfx.engineGain.gain.cancelScheduledValues = (when) => {
    if (when === 0) cancelAtZero++;
    return origCancel(when);
  };
  sfx.ctx.currentTime = 0;
  sfx.setThrust(0.2, false);
  assert.equal(
    cancelAtZero,
    0,
    'setParamTargetSafe must not call cancelScheduledValues(0) without cancelAndHoldAtTime'
  );

  // Exercise BGM + spatial/mono SFX allocating per-voice BiquadFilterNodes
  sfx.ctx.currentTime = 1.0;
  sfx.updateBGM(true, false, 1);
  sfx.playLaser(1, 0.4);
  sfx.playExplosion('big', -0.5, 18);
  sfx.playCommsChirp('FOX');
  sfx.playBarrelRoll();
  sfx.playWaterSplash(0.2, 12, 0.9);
  sfx.playHit(false, 0.3, 14);
  sfx.playEnemyFire(-0.3, 25);

  assert.ok(biquads.length >= 20, `expected >= 20 BiquadFilterNodes exercised, got ${biquads.length}`);
  for (const f of biquads) {
    assert.equal(f.channelCountMode, 'explicit', 'Every BiquadFilterNode must lock channelCountMode=explicit');
    assert.ok(f.channelCount === 1 || f.channelCount === 2, `Invalid locked channelCount: ${f.channelCount}`);
  }
  assert.equal(sfx.bgmEqLow.channelCount, 2);
  assert.equal(sfx.bgmEqMid.channelCount, 2);
  assert.equal(sfx.bgmEqHigh.channelCount, 2);
  assert.equal(sfx.commsFilter.channelCount, 1);
  assert.equal(sfx.engineFilter.channelCount, 1);
  assert.equal(sfx.jetFilter.channelCount, 1);
  assert.equal(sfx.reverbSend.channelCount, 2);
  assert.equal(sfx.reverbSend.channelCountMode, 'explicit');
  assert.equal(sfx.delaySend.channelCount, 1);
  assert.equal(sfx.delaySend.channelCountMode, 'explicit');

  sfx.dispose();
});

test('Audio Budget Lock #7: prewarmBuffersAsync time-slices PCM synthesis and safely tolerates mid-flight init()', async () => {
  const desk = new SoundEngine({ preset: 'HIGH', audioMode: 'FULL', muted: false });
  const completed = await desk.prewarmBuffersAsync(48000, { yieldMs: 0, irChunkSamples: 8192 });
  assert.equal(completed, true);
  assert.equal(desk.ctx, null, 'prewarmBuffersAsync must not create AudioContext');
  assert.ok(desk._prebaked?.complete && desk._prebaked.noise && desk._prebaked.irChannels);
  assert.equal(await desk.prewarmBuffersAsync(48000, { yieldMs: 0 }), false, 'second call is idempotent no-op');
  desk.dispose();

  const race = new SoundEngine({ preset: 'HIGH', audioMode: 'FULL', muted: false });
  const pending = race.prewarmBuffersAsync(48000, { yieldMs: 10, irChunkSamples: 8192 });
  await new Promise((r) => setTimeout(r, 1));
  createDomMock();
  globalThis.window.AudioContext = makeInstrumentedAudioContext({ sampleRate: 48000 });
  race.init();
  const res = await pending;
  assert.equal(res, false, 'prewarmBuffersAsync must abort once AudioContext is created');
  assert.ok(race.noiseBuffer && race.crackleBuffer && race.snareMainBuf && race.snareGhostBuf);
  race.dispose();
});
