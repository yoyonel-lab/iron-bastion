import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

import { createSessionRecorder, REPLAY_CHECKPOINT_INTERVAL_TICKS } from '../src/core/sessionRecorder.js';
import { createReplayPlayer, REPLAY_FLAG, REPLAY_SCHEMA } from '../src/core/replay.js';
import { GAME_STATE, createFsmState, forceGameState } from '../src/core/gameFsm.js';
import { compressReplayJson, createSessionReplayRecorder } from '../src/app/sessionReplayUploader.js';
import { decodeReplayBuffer, formatReplayDiagnostic, parseReplayCliArgs } from '../scripts/telemetry_replay.mjs';

function recordSyntheticRun(rec, totalTicks = 360) {
  rec.beginRun({ seed: 0x1234abcd, startLevel: 2, runIndex: 1, retry: true });
  for (let t = 0; t < totalTicks; t++) {
    if (t === 60) rec.notePulse(REPLAY_FLAG.ROLL_L);
    if (t === 150) rec.noteMarker('js_error', 'boom\nline');
    rec.recordTick({
      sx: Math.sin(t * 0.05) * 0.75,
      sy: Math.cos(t * 0.04) * 0.5,
      fire: t % 10 < 5,
      boost: t >= 200 && t < 240,
      brake: t >= 260 && t < 280,
      lock: t >= 100 && t < 140,
      pulses: t === 210 ? REPLAY_FLAG.BOMB : 0,
      worldScrollZ: t * 2.5,
      score: t * 100,
      shield: 100 - (t % 20),
      fsm: GAME_STATE.CORRIDOR_PLAY,
    });
  }
  rec.finishRun('VICTORY');
}

function playbackAndCountActions(payload) {
  const player = createReplayPlayer(payload);
  const simState = {
    padX: 0,
    padY: 0,
    padBoost: 0,
    padBrake: 0,
    touchX: 0,
    touchY: 0,
    mouseAim: false,
    autoFire: false,
    fireHeld: false,
    fireHoldTime: 0,
    rmbHeld: false,
    rmbHoldTime: 0,
  };
  const counts = { rolls: 0, bombs: 0, locksReleased: 0 };
  const sim = {
    triggerBarrelRoll: () => counts.rolls++,
    triggerNovaBomb: () => counts.bombs++,
    releaseHomingLock: () => counts.locksReleased++,
  };
  const keys = new Set();
  for (let t = 0; t < payload.totalTicks; t++) {
    player.applyTick(keys, simState, sim);
  }
  return { done: player.getStatus().done, ...counts };
}

test('sessionRecorder records delta keyframes, pulses, markers, checkpoints and plays back via createReplayPlayer', () => {
  const rec = createSessionRecorder({ maxKeyframes: 512, maxMarkers: 16, maxCheckpoints: 16 });
  assert.equal(rec.buildReplayPayload(), null);

  rec.notePulse(REPLAY_FLAG.BOMB);
  rec.noteMarker('ignored', 'x');
  rec.recordTick({ sx: 0.5 });
  assert.equal(rec.getStats().tick, 0);

  recordSyntheticRun(rec, 360);

  const stats = rec.getStats();
  assert.equal(stats.active, false);
  assert.equal(stats.tick, 360);
  assert.equal(stats.hasErrorMarker, true);
  assert.equal(stats.checkpointCount, Math.floor(359 / REPLAY_CHECKPOINT_INTERVAL_TICKS));
  assert.ok(stats.kfCount > 0 && stats.kfCount <= 360, `Expected bounded keyframes, got ${stats.kfCount}`);

  const payload = rec.buildReplayPayload({ sessionId: 'sess_abc12345', gitSha: '61f9c67' });
  assert.equal(payload.schema, REPLAY_SCHEMA);
  assert.equal(payload.seed, 0x1234abcd);
  assert.equal(payload.startLevel, 2);
  assert.equal(payload.totalTicks, 360);
  assert.equal(payload.meta.outcome, 'VICTORY');
  assert.equal(payload.meta.retry, true);
  assert.deepEqual(payload.markers, [[150, 'js_error', 'boom line']]);
  assert.equal(payload.checkpoints.length, 1);
  assert.equal(payload.checkpoints[0][0], 300);

  const playback = playbackAndCountActions(payload);
  assert.deepEqual(playback, { done: true, rolls: 1, bombs: 1, locksReleased: 1 });
});

test('compressReplayJson compresses via CompressionStream gzip and falls back cleanly', async () => {
  const sample = JSON.stringify({
    schema: REPLAY_SCHEMA,
    events: Array.from({ length: 200 }, (_, i) => [i, 50, -25, 1]),
  });
  const gz = await compressReplayJson(sample);
  assert.equal(gz.encoding, 'gzip');
  assert.equal(gz.contentType, 'application/gzip');
  assert.equal(gz.bytes[0], 0x1f);
  assert.equal(gz.bytes[1], 0x8b);
  assert.ok(gz.bytes.byteLength < sample.length);
  assert.equal(zlib.gunzipSync(Buffer.from(gz.bytes)).toString('utf8'), sample);

  const raw = await compressReplayJson(sample, null);
  assert.equal(raw.encoding, 'json');
  assert.equal(raw.contentType, 'application/json');
  assert.equal(Buffer.from(raw.bytes).toString('utf8'), sample);

  const broken = await compressReplayJson(sample, function BrokenCS() {
    throw new Error('unsupported');
  });
  assert.equal(broken.encoding, 'json');
});

test('createSessionReplayRecorder installs deterministic RNG, records exhaustive runs, and uploads asynchronously', async () => {
  const uploads = [];
  const winListeners = new Map();
  const docListeners = new Map();
  const runtimeWriteKey = crypto.randomBytes(16).toString('hex');
  const win = {
    crypto: {
      getRandomValues: (arr) => {
        arr[0] = 0xdeadbeef;
        return arr;
      },
    },
    addEventListener: (ev, fn) => winListeners.set(ev, fn),
    removeEventListener: (ev) => winListeners.delete(ev),
    dispatch: (ev, payload = {}) => winListeners.get(ev)?.({ type: ev, ...payload }),
  };
  const doc = {
    visibilityState: 'visible',
    addEventListener: (ev, fn) => docListeners.set(ev, fn),
    removeEventListener: (ev) => docListeners.delete(ev),
    dispatch: (ev) => docListeners.get(ev)?.({ type: ev }),
  };
  const fetchFn = (url, init) => {
    uploads.push({ url, init });
    return Promise.resolve({ ok: true, status: 204 });
  };

  const state = {
    fsm: createFsmState(),
    attractMode: false,
    level: 1,
    score: 0,
    shield: 100,
    worldScrollZ: 0,
    touchX: 0,
    touchY: 0,
    padX: 0.4,
    padY: -0.2,
    padBoost: 0,
    padBrake: 0,
    mouseAim: false,
    fireHeld: true,
    autoFire: false,
    rmbHeld: false,
    replayPulseMask: 0,
    rng: null,
  };
  const keys = new Set(['ShiftLeft']);
  const telemetry = {
    sessionId: 'sess_replay_test_01',
    getWriteKey: () => runtimeWriteKey,
    isEnabled: () => true,
  };

  const rec = createSessionReplayRecorder({
    state,
    keys,
    settings: { preset: 'HIGH' },
    telemetry,
    getVersionInfo: () => ({ version: '0.5.0', commitShort: '61f9c67', releaseId: '20261201T000000Z' }),
    win,
    doc,
    fetchFn,
  });

  const seed = rec.onRunStart({ startLevel: 1, retry: false });
  assert.equal(seed, 0xdeadbeef);
  assert.equal(typeof state.rng, 'function');

  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  for (let i = 0; i < 40; i++) {
    state.worldScrollZ += 3;
    state.score += 50;
    if (i === 10) state.replayPulseMask = REPLAY_FLAG.ROLL_R;
    rec.recordPhysicsTick();
  }

  state.level = 2;
  rec.recordPhysicsTick();
  win.dispatch('error', { message: 'test_err' });

  forceGameState(state, GAME_STATE.GAME_OVER);
  rec.recordPhysicsTick();

  doc.visibilityState = 'hidden';
  doc.dispatch('visibilitychange');
  win.dispatch('pagehide');

  await new Promise((r) => setTimeout(r, 40));
  assert.ok(uploads.length >= 2);
  const finalUp = uploads.find((u) => u.init.headers['X-IB-Outcome'] === 'GAME_OVER');
  assert.ok(finalUp, 'Expected GAME_OVER replay upload');
  assert.equal(finalUp.url, './api/replay.php');
  assert.equal(finalUp.init.headers['X-IB-Session-Id'], 'sess_replay_test_01');
  assert.equal(finalUp.init.headers['X-IB-Write-Key'], runtimeWriteKey);
  assert.equal(finalUp.init.headers['X-IB-Encoding'], 'gzip');
  assert.equal(finalUp.init.headers['X-IB-Has-Error'], '1');

  const decoded = JSON.parse(zlib.gunzipSync(Buffer.from(finalUp.init.body)).toString('utf8'));
  assert.equal(decoded.schema, REPLAY_SCHEMA);
  assert.equal(decoded.seed, 0xdeadbeef);
  assert.equal(decoded.totalTicks, 41);

  // Also cover retry flush, VICTORY, PAUSED_PHOTO, active hidden/pagehide, unhandledrejection, and disabled/fallback branches
  rec.onRunStart({ startLevel: 1, retry: false });
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  rec.recordPhysicsTick();
  doc.visibilityState = 'hidden';
  doc.dispatch('visibilitychange');
  win.dispatch('pagehide');
  win.dispatch('unhandledrejection', { reason: new Error('rej') });
  forceGameState(state, GAME_STATE.PAUSED_PHOTO);
  rec.recordPhysicsTick();
  rec.onRunStart({ startLevel: 1, retry: true });
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  rec.recordPhysicsTick();
  forceGameState(state, GAME_STATE.VICTORY);
  rec.recordPhysicsTick();
  assert.ok(rec.getUploadsStarted() >= 4);
  assert.equal(rec.getStats().outcome, 'VICTORY');
  rec.dispose();

  // Disabled / active-replay / no-crypto fallback branches
  const noOp = createSessionReplayRecorder({
    state,
    keys: new Set(),
    settings: {},
    telemetry: { sessionId: 's', getWriteKey: () => '', isEnabled: () => false },
    isReplayActive: () => true,
    win: { crypto: {}, addEventListener: () => {}, removeEventListener: () => {} },
    doc: { addEventListener: () => {}, removeEventListener: () => {} },
    fetchFn: null,
  });
  assert.equal(noOp.onRunStart(), null);
  noOp.recordPhysicsTick();
  assert.equal(await noOp.uploadCurrentRun('PARTIAL'), false);
  noOp.dispose();

  const fallbackCrypto = createSessionReplayRecorder({
    state,
    keys: new Set(),
    settings: {},
    telemetry: { sessionId: 's2', getWriteKey: () => runtimeWriteKey, isEnabled: () => true },
    win: { crypto: {}, addEventListener: () => {}, removeEventListener: () => {} },
    doc: { addEventListener: () => {}, removeEventListener: () => {} },
    fetchFn: null,
  });
  assert.ok(fallbackCrypto.onRunStart({ startLevel: 1 }) > 0);
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  fallbackCrypto.recordPhysicsTick();
  assert.equal(await fallbackCrypto.uploadCurrentRun('PARTIAL'), false);
  fallbackCrypto.dispose();
});

test('telemetry_replay CLI parses args, decodes gzip/json replays, and formats diagnostics with SHA warnings', () => {
  const opts = parseReplayCliArgs(['--remote', '--id', '42', '--port', '8099', '--audit', '--no-open']);
  assert.equal(opts.remote, true);
  assert.equal(opts.id, 42);
  assert.equal(opts.port, 8099);
  assert.equal(opts.audit, true);
  assert.equal(opts.open, false);

  const sample = {
    schema: REPLAY_SCHEMA,
    mode: 'user_session',
    seed: 0x123456,
    startLevel: 1,
    totalTicks: 180,
    events: [[0, 0, 0, 1]],
    meta: { sessionId: 'sess_cli_01', runIndex: 0, outcome: 'GAME_OVER', appVersion: '0.5.0', gitSha: 'aaaa111' },
    markers: [[120, 'js_error', 'boom']],
    checkpoints: [[180, 300, 1000, 80, 'CORRIDOR_PLAY']],
  };
  const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(sample), 'utf8'));
  assert.deepEqual(decodeReplayBuffer(gzBuf), sample);
  assert.throws(() => decodeReplayBuffer(Buffer.from('{"schema":"bad"}', 'utf8')), /Invalid replay payload/);

  const diag = formatReplayDiagnostic(sample, { localSha: 'bbbb222' });
  assert.match(diag, /sess_cli_01/);
  assert.match(diag, /WARNING : Local HEAD \(bbbb222\) != replay gitSha \(aaaa111\)/);
  assert.match(diag, /js_error: boom/);
});
