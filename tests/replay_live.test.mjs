import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXED_DT } from '../src/core/math.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { generateRunSeed, installDeterministicRng } from '../src/core/rng.js';
import {
  AXIS_SCALE,
  IBR2_BYTES_PER_TICK,
  IBR2_HEADER_BYTES,
  IBR2_MAX_META_BYTES,
  IBR2_VERSION,
  LIVE_FLAG,
  UNIT_SCALE,
  compressReplayBinary,
  computeCrc32,
  decodeReplayBinary,
  decompressReplayBinary,
  dequantizeAxis,
  dequantizeUnit,
  encodeReplayBinary,
  hashBuildTag,
  isGzipBytes,
  quantizeAxis,
  quantizeUnit,
  toUint8View,
} from '../src/core/replayFormat.js';
import { INPUT_SOURCE, applyCanonicalReplayFrame, createTickInputQueue } from '../src/core/tickInputQueue.js';
import { LAST_REPLAY_STORAGE_KEY, createReplayRecorder } from '../src/app/replayRecorder.js';
import { createGameState } from '../src/gameplay/state.js';
import { resolveBankInput, resolveSteerInput } from '../src/input/steer.js';
import { bindInputHandlers, clearTransientInputs } from '../src/input/keyboardMouse.js';
import { createTouchControls } from '../src/input/touchControls.js';
import { createGamepadController, PAD } from '../src/input/gamepad.js';
import { defaultSettings } from '../src/core/settings.js';
import { createDomMock } from './helpers/mocks.mjs';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';
import { REPLAY_FLAG, REPLAY_SCHEMA } from '../src/core/replay.js';

test('generateRunSeed handles CSPRNG, zero guard, and non-crypto fallback', () => {
  const s1 = generateRunSeed();
  assert.equal(Number.isInteger(s1) && s1 >= 1 && s1 <= 0xffffffff, true);

  const zeroCrypto = { getRandomValues: (arr) => arr.fill(0) };
  assert.equal(generateRunSeed(zeroCrypto), 1);

  const fixedCrypto = { getRandomValues: (arr) => ((arr[0] = 0x1234abcd), arr) };
  assert.equal(generateRunSeed(fixedCrypto), 0x1234abcd);

  const noCrypto = generateRunSeed(null);
  assert.equal(Number.isInteger(noCrypto) && noCrypto >= 1, true);

  const st = {};
  installDeterministicRng(st, 98765);
  assert.equal(st.runSeed, 98765);
});

test('replayFormat quantizers, CRC32, FNV-1a hash, and raw/gzip round-trip work losslessly', async () => {
  assert.equal(quantizeAxis(-2), -AXIS_SCALE);
  assert.equal(quantizeAxis(2), AXIS_SCALE);
  assert.equal(quantizeAxis(0), 0);
  assert.equal(dequantizeAxis(-AXIS_SCALE), -1);
  assert.equal(dequantizeAxis(AXIS_SCALE), 1);
  assert.equal(dequantizeAxis(999999), 1);
  assert.equal(dequantizeAxis(-999999), -1);
  assert.equal(Object.is(dequantizeAxis(0), 0), true);

  assert.equal(quantizeUnit(-1), 0);
  assert.equal(quantizeUnit(2), UNIT_SCALE);
  assert.equal(dequantizeUnit(-5), 0);
  assert.equal(dequantizeUnit(999), 1);
  assert.equal(dequantizeUnit(UNIT_SCALE), 1);

  assert.equal(hashBuildTag(''), 0);
  assert.notEqual(hashBuildTag('a1592e5'), hashBuildTag('aa87a06'));
  assert.equal(computeCrc32(new TextEncoder().encode('123456789')), 0xcbf43926);

  const n = 600;
  const sx = new Int16Array(n);
  const sy = new Int16Array(n);
  const boost = new Uint8Array(n);
  const brake = new Uint8Array(n);
  const flags = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    sx[i] = quantizeAxis(Math.sin(i * 0.05));
    sy[i] = quantizeAxis(Math.cos(i * 0.03));
    boost[i] = i >= 100 && i < 160 ? 255 : 0;
    brake[i] = i >= 200 && i < 230 ? 128 : 0;
    flags[i] = LIVE_FLAG.FIRE | (i === 120 ? LIVE_FLAG.ROLL_L : 0) | (i === 300 ? LIVE_FLAG.BOMB : 0);
  }

  const rec = {
    seed: 0xdeadbeef,
    startLevel: 2,
    jumpToBoss: true,
    debrisBudgetMode: 'mobile',
    fixedVisualStep: true,
    tickHz: 60,
    totalTicks: n,
    meta: { buildVersion: '0.6.0', commitShort: '186d7d2', inputDevice: 'touch' },
    sx,
    sy,
    boost,
    brake,
    flags,
  };

  const raw = encodeReplayBinary(rec);
  assert.equal(isGzipBytes(raw), false);
  assert.equal(raw.byteLength > IBR2_HEADER_BYTES + n * IBR2_BYTES_PER_TICK, true);

  // Decode from Uint8Array, ArrayBuffer, and DataView
  const decFromU8 = decodeReplayBinary(raw);
  const decFromAb = decodeReplayBinary(raw.buffer);
  const decFromDv = decodeReplayBinary(new DataView(raw.buffer, raw.byteOffset, raw.byteLength));
  assert.equal(decFromU8.version, IBR2_VERSION);
  assert.equal(decFromU8.seed, 0xdeadbeef);
  assert.equal(decFromU8.startLevel, 2);
  assert.equal(decFromU8.jumpToBoss, true);
  assert.equal(decFromU8.debrisBudgetMode, 'mobile');
  assert.equal(decFromU8.fixedVisualStep, true);
  assert.deepEqual(decFromU8.meta, rec.meta);
  assert.deepEqual(decFromU8.sx, sx);
  assert.deepEqual(decFromU8.sy, sy);
  assert.deepEqual(decFromU8.boost, boost);
  assert.deepEqual(decFromU8.brake, brake);
  assert.deepEqual(decFromU8.flags, flags);
  assert.deepEqual(decFromAb.flags, flags);
  assert.deepEqual(decFromDv.flags, flags);

  // Native gzip compression & auto-detect decompression
  const gz = await compressReplayBinary(rec);
  assert.equal(isGzipBytes(gz), true);
  assert.ok(
    gz.byteLength < raw.byteLength * 0.5,
    `expected strong gzip ratio, got ${gz.byteLength}/${raw.byteLength}`
  );
  const decGz = await decompressReplayBinary(gz);
  assert.equal(decGz.seed, rec.seed);
  assert.deepEqual(decGz.sx, sx);
  assert.deepEqual(decGz.flags, flags);

  // decompressReplayBinary also accepts uncompressed IBR2 transparently
  const decRawAuto = await decompressReplayBinary(raw);
  assert.equal(decRawAuto.totalTicks, n);

  // Plain JS array columns + empty meta path
  const tiny = encodeReplayBinary({
    seed: 7,
    startLevel: 1,
    totalTicks: 2,
    sx: [0, 100],
    sy: [0, -100],
    boost: [0, 255],
    brake: [0, 0],
    flags: [0, LIVE_FLAG.FIRE],
  });
  const decTiny = decodeReplayBinary(tiny);
  assert.deepEqual(decTiny.meta, {});
  assert.equal(decTiny.debrisBudgetMode, 'desktop');
});

test('replayFormat strictly rejects malformed, corrupted, or oversized payloads', async () => {
  assert.throws(() => toUint8View('nope'), /Expected ArrayBuffer/);
  assert.throws(() => encodeReplayBinary(null), /Invalid IBR2/);
  assert.throws(() => encodeReplayBinary({ totalTicks: -1 }), /Invalid IBR2 totalTicks/);
  assert.throws(() => encodeReplayBinary({ totalTicks: 2, sx: new Int16Array(1) }), /missing or shorter/);
  assert.throws(
    () =>
      encodeReplayBinary({
        totalTicks: 0,
        sx: new Int16Array(0),
        sy: new Int16Array(0),
        boost: new Uint8Array(0),
        brake: new Uint8Array(0),
        flags: new Uint16Array(0),
        meta: { huge: 'x'.repeat(IBR2_MAX_META_BYTES + 10) },
      }),
    /metadata exceeds/
  );

  const valid = encodeReplayBinary({
    seed: 1,
    startLevel: 1,
    totalTicks: 4,
    sx: new Int16Array(4),
    sy: new Int16Array(4),
    boost: new Uint8Array(4),
    brake: new Uint8Array(4),
    flags: new Uint16Array(4),
  });

  assert.throws(() => decodeReplayBinary(valid.subarray(0, 10)), /truncated/);

  const badMagic = valid.slice();
  badMagic[0] = 0;
  assert.throws(() => decodeReplayBinary(badMagic), /Invalid IBR2 magic/);

  const badVer = valid.slice();
  badVer[4] = 99;
  assert.throws(() => decodeReplayBinary(badVer), /Unsupported IBR2 version/);

  const badLvl = valid.slice();
  badLvl[6] = 9;
  assert.throws(() => decodeReplayBinary(badLvl), /Invalid IBR2 startLevel/);

  const badHz = valid.slice();
  badHz[7] = 0;
  assert.throws(() => decodeReplayBinary(badHz), /Invalid IBR2 tickHz/);

  const badMeta = valid.slice();
  new DataView(badMeta.buffer).setUint32(20, IBR2_MAX_META_BYTES + 1, true);
  assert.throws(() => decodeReplayBinary(badMeta), /metadata too large/);

  const badTicks = valid.slice();
  new DataView(badTicks.buffer).setUint32(12, 99999999, true);
  assert.throws(() => decodeReplayBinary(badTicks), /totalTicks out of bounds/);

  assert.throws(() => decodeReplayBinary(valid.subarray(0, valid.byteLength - 1)), /length mismatch/);

  const badCrc = valid.slice();
  badCrc[badCrc.byteLength - 1] ^= 0xff;
  assert.throws(() => decodeReplayBinary(badCrc), /CRC32 mismatch/);

  await assert.rejects(
    () => compressReplayBinary(decodeReplayBinary(valid), { CompressionStreamCtor: null }),
    /unavailable/
  );
  const gz = await compressReplayBinary(decodeReplayBinary(valid));
  await assert.rejects(() => decompressReplayBinary(gz, { DecompressionStreamCtor: null }), /unavailable/);
  await assert.rejects(() => decompressReplayBinary(gz, { maxBytes: 16 }), /safety limit/);
});

test('createTickInputQueue resolves multi-source fire/lock, RMB short-tap bomb, double-tap roll, and canonical replay frame', () => {
  const { state, keys } = createGameState();
  forceGameState(state, GAME_STATE.STAGE_INTRO);
  const calls = { rolls: [], bombs: 0, skips: 0, retries: 0, bossJumps: 0, lockReleases: 0 };
  const sim = {
    triggerBarrelRoll: (d) => calls.rolls.push(d),
    triggerNovaBomb: () => calls.bombs++,
    skipTransition: () => calls.skips++,
    retrySector: () => calls.retries++,
    enterPhase2Boss: () => calls.bossJumps++,
    releaseHomingLock: () => {
      calls.lockReleases++;
      state.rmbHeld = false;
      state.rmbHoldTime = 0;
      state.lockedTarget = null;
    },
  };

  const q = createTickInputQueue();
  const out = {};

  // Skip transition during STAGE_INTRO
  q.queueSkipTransition();
  let flags = q.commitLiveTick({ steerX: 0.5, steerY: -0.25, bank: 1, boost: 0.8, brake: 0, state, sim, out });
  assert.equal(calls.skips, 1);
  assert.equal((flags & LIVE_FLAG.SKIP_TRANSITION) !== 0, true);
  assert.equal((flags & LIVE_FLAG.BANK_L) !== 0, true);
  assert.equal(resolveSteerInput(keys, state).x, dequantizeAxis(quantizeAxis(0.5)));
  assert.equal(resolveBankInput(keys, state), 1);

  // Switch to active play
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  // Multi-source fire (KB + MOUSE): releasing KB keeps fire active until MOUSE also released
  q.setFire(INPUT_SOURCE.KB, true);
  q.setFire(INPUT_SOURCE.MOUSE, true);
  flags = q.commitLiveTick({ steerX: 0, steerY: 0, bank: -1, boost: 0, brake: 0.5, state, sim, out });
  assert.equal(state.fireHeld, true);
  assert.equal((flags & LIVE_FLAG.FIRE) !== 0, true);
  assert.equal((flags & LIVE_FLAG.BANK_R) !== 0, true);
  q.setFire(INPUT_SOURCE.KB, false);
  q.commitLiveTick({ state, sim, out });
  assert.equal(state.fireHeld, true);
  q.setFire(INPUT_SOURCE.MOUSE, false);
  q.commitLiveTick({ state, sim, out });
  assert.equal(state.fireHeld, false);

  // RMB short-tap -> promotes to Nova Bomb
  q.beginLock(INPUT_SOURCE.MOUSE);
  q.releaseLock(INPUT_SOURCE.MOUSE, { bombOnShortTap: true });
  flags = q.commitLiveTick({ state, sim, out });
  assert.equal(calls.bombs, 1);
  assert.equal((flags & LIVE_FLAG.BOMB) !== 0, true);
  assert.equal((flags & LIVE_FLAG.LOCK) !== 0, false);

  // RMB long hold -> charges then releases homing lock (no bomb)
  q.beginLock(INPUT_SOURCE.MOUSE);
  flags = q.commitLiveTick({ state, sim, out });
  assert.equal((flags & LIVE_FLAG.LOCK) !== 0, true);
  state.rmbHoldTime = 0.3;
  q.releaseLock(INPUT_SOURCE.MOUSE, { bombOnShortTap: true });
  q.commitLiveTick({ state, sim, out });
  assert.equal(calls.lockReleases, 1);
  assert.equal(calls.bombs, 1);

  // Double-tap bank within single tick and across ticks
  q.queueBankTap(1);
  q.queueBankTap(1);
  q.queueBankTap(-1); // 3rd tap updates 2nd slot
  q.commitLiveTick({ state, sim, out });
  assert.equal(calls.rolls.length, 0); // +1 then -1 cancels double-tap, arms -1
  q.queueBankTap(-1);
  flags = q.commitLiveTick({ state, sim, out });
  assert.deepEqual(calls.rolls, [-1]);
  assert.equal((flags & LIVE_FLAG.ROLL_R) !== 0, true);

  // Direct barrel roll, retry, markRetryAlreadyApplied, boss debug jump
  q.queueBarrelRoll(1);
  q.queueNovaBomb();
  q.queueRetrySector();
  q.queueBossDebugJump();
  assert.equal(q.getPendingState().pendingBomb, true);
  flags = q.commitLiveTick({ state, sim, out });
  assert.deepEqual(calls.rolls, [-1, 1]);
  assert.equal(calls.bombs, 2);
  assert.equal(calls.retries, 1);
  assert.equal(calls.bossJumps, 1);
  assert.equal((flags & LIVE_FLAG.RETRY_SECTOR) !== 0, true);
  assert.equal((flags & LIVE_FLAG.BOSS_DEBUG_JUMP) !== 0, true);

  q.markRetryAlreadyApplied();
  flags = q.commitLiveTick({ state, sim, out });
  assert.equal(calls.retries, 1); // already applied, only records flag
  assert.equal((flags & LIVE_FLAG.RETRY_SECTOR) !== 0, true);

  // Pause/clearTransient while locked cancels lock without firing homing bolt on replay
  q.beginLock(INPUT_SOURCE.MOUSE);
  flags = q.commitLiveTick({ state, sim, out });
  assert.equal((flags & LIVE_FLAG.LOCK) !== 0, true);
  q.clear({ recordCancel: true });
  flags = q.commitLiveTick({ state, sim, out });
  assert.equal((flags & LIVE_FLAG.CANCEL_INPUTS) !== 0, true);
  assert.equal((flags & LIVE_FLAG.LOCK) !== 0, false);
  const relBefore = calls.lockReleases;
  const afterCancelLock = applyCanonicalReplayFrame(0, 0, 0, 0, LIVE_FLAG.CANCEL_INPUTS, state, sim, true);
  assert.equal(afterCancelLock, false);
  assert.equal(calls.lockReleases, relBefore);

  // Canonical replay helper covers all flag branches
  let prevLock = applyCanonicalReplayFrame(
    1000,
    -1000,
    255,
    0,
    LIVE_FLAG.FIRE |
      LIVE_FLAG.LOCK |
      LIVE_FLAG.ROLL_L |
      LIVE_FLAG.BOMB |
      LIVE_FLAG.SKIP_TRANSITION |
      LIVE_FLAG.BANK_L |
      LIVE_FLAG.AUTO_FIRE |
      LIVE_FLAG.RETRY_SECTOR |
      LIVE_FLAG.BOSS_DEBUG_JUMP,
    state,
    sim,
    false
  );
  assert.equal(prevLock, true);
  prevLock = applyCanonicalReplayFrame(0, 0, 0, 128, LIVE_FLAG.ROLL_R | LIVE_FLAG.BANK_R, state, sim, prevLock);
  assert.equal(prevLock, false);
  assert.equal(calls.lockReleases, 2);
  q.clear();
});

test('input adapters (keyboardMouse, touchControls, gamepad) route combat actions via tickInputQueue', () => {
  createDomMock({ coarse: true });
  const { state, kin, keys } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const q = createTickInputQueue();
  const sim = {
    triggerNovaBomb() {},
    enterPhase2Boss() {},
    skipTransition() {},
    spawnHomingBolt() {},
    releaseHomingLock() {},
    startMission() {},
  };
  const sound = { init() {}, playUiClick() {}, playBarrelRoll() {} };
  const photo = { togglePhotoMode() {}, focusPhotoSubject() {} };
  const renderer = { domElement: document.getElementById('game-canvas') || window };

  // Keyboard & mouse adapter with queue
  bindInputHandlers({ state, kin, keys, renderer, sound, sim, photo, tickInputQueue: q, win: window });
  const kd = (code, extra = {}) => ({ type: 'keydown', code, repeat: false, preventDefault() {}, ...extra });
  const ku = (code) => ({ type: 'keyup', code, preventDefault() {} });
  window.dispatchEvent(kd('KeyJ'));
  window.dispatchEvent(kd('KeyK'));
  window.dispatchEvent(kd('KeyQ'));
  window.dispatchEvent(kd('KeyB'));
  window.dispatchEvent(kd('KeyB', { shiftKey: true }));
  assert.equal(q.getPendingState().fireMask, INPUT_SOURCE.KB);
  assert.equal(q.getPendingState().lockMask, INPUT_SOURCE.KB);
  assert.equal(q.getPendingState().bankTapCount, 1);
  assert.equal(q.getPendingState().pendingBomb, true);
  window.dispatchEvent(ku('KeyJ'));
  window.dispatchEvent(ku('KeyK'));
  renderer.domElement.dispatchEvent({ type: 'mousedown', button: 0, preventDefault() {} });
  renderer.domElement.dispatchEvent({ type: 'mousedown', button: 2, preventDefault() {} });
  renderer.domElement.dispatchEvent({ type: 'mousedown', button: 1, preventDefault() {} });
  window.dispatchEvent({ type: 'mouseup', button: 0, preventDefault() {} });
  window.dispatchEvent({ type: 'mouseup', button: 2, preventDefault() {} });

  // Policy 1A: Space must NOT queue a transition skip during live gameplay
  forceGameState(state, GAME_STATE.STAGE_INTRO);
  window.dispatchEvent(kd('Space'));
  assert.equal(q.getPendingState().pendingSkip, false);
  clearTransientInputs(keys, state, q);
  assert.equal(q.getPendingState().pendingSkip, false);

  // Touch adapter with queue
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const touch = createTouchControls({
    state,
    kin,
    keys,
    sound,
    sim,
    photo,
    tickInputQueue: q,
    settings: { ...defaultSettings },
    win: window,
  });
  const pe = (type, extra = {}) => ({
    type,
    pointerId: 1,
    pointerType: 'touch',
    clientX: 0,
    clientY: 0,
    timeStamp: 1000,
    preventDefault() {},
    stopPropagation() {},
    ...extra,
  });
  document.getElementById('touch-btn-fire').dispatchEvent(pe('pointerdown'));
  assert.equal((q.getPendingState().fireMask & INPUT_SOURCE.TOUCH) !== 0, true);
  document.getElementById('touch-btn-fire').dispatchEvent(pe('pointerup'));
  document.getElementById('touch-btn-bank-l').dispatchEvent(pe('pointerdown'));
  document.getElementById('touch-btn-bank-r').dispatchEvent(pe('pointerdown', { pointerId: 2 }));
  document.getElementById('touch-btn-bomb').dispatchEvent(pe('pointerdown', { pointerId: 3 }));
  document
    .getElementById('touch-action-zone')
    .dispatchEvent(pe('pointerdown', { pointerId: 4, clientX: 200, clientY: 100, timeStamp: 10 }));
  document
    .getElementById('touch-action-zone')
    .dispatchEvent(pe('pointermove', { pointerId: 4, clientX: 100, clientY: 100, timeStamp: 80 }));
  assert.equal(q.getPendingState().pendingRollDir, 1);
  // Policy 1A: Touch boost must NOT queue a transition skip during live gameplay
  forceGameState(state, GAME_STATE.STAGE_INTRO);
  document.getElementById('touch-btn-boost').dispatchEvent(pe('pointerdown', { pointerId: 5 }));
  assert.equal(q.getPendingState().pendingSkip, false);
  touch.releaseAll();
  q.clear();

  // Gamepad adapter with queue
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const buttons = Array.from({ length: 18 }, () => ({ pressed: false, value: 0 }));
  const pad = { id: 'Xbox Wireless', index: 0, connected: true, axes: [0, 0, 0, 0], buttons };
  const gp = createGamepadController({
    state,
    kin,
    sound,
    sim,
    photo,
    tickInputQueue: q,
    getPads: () => [pad],
    win: window,
  });
  buttons[PAD.A].pressed = true;
  buttons[PAD.X].pressed = true;
  buttons[PAD.B].pressed = true;
  buttons[PAD.LB].pressed = true;
  buttons[PAD.RB].pressed = true;
  gp.poll(1 / 60);
  assert.equal((q.getPendingState().fireMask & INPUT_SOURCE.PAD) !== 0, true);
  assert.equal((q.getPendingState().lockMask & INPUT_SOURCE.PAD) !== 0, true);
  assert.equal(q.getPendingState().pendingBomb, true);
  buttons[PAD.A].pressed = false;
  buttons[PAD.X].pressed = false;
  buttons[PAD.B].pressed = false;
  buttons[PAD.LB].pressed = false;
  buttons[PAD.RB].pressed = false;
  gp.poll(1 / 60);
  // Policy 1A: Gamepad A must NOT queue a transition skip during live gameplay
  forceGameState(state, GAME_STATE.STAGE_INTRO);
  buttons[PAD.A].pressed = true;
  gp.poll(1 / 60);
  assert.equal(q.getPendingState().pendingSkip, false);
  gp.release();
});

function driveScriptedHumanTick(t, g, q, rec) {
  const actions = {
    5: () => q.queueSkipTransition(),
    20: () => {
      g.state.mouseAim = true;
      g.state.mouseX = 0.4321987;
      g.state.mouseY = -0.2718281;
      q.setFire(INPUT_SOURCE.MOUSE, true);
    },
    40: () => q.queueBankTap(1),
    46: () => q.queueBankTap(1),
    60: () => {
      g.keys.add('Space');
      q.beginLock(INPUT_SOURCE.MOUSE);
    },
    85: () => {
      g.keys.delete('Space');
      q.releaseLock(INPUT_SOURCE.MOUSE, { bombOnShortTap: true });
    },
    100: () => clearTransientInputs(g.keys, g.state, q),
    110: () => {
      q.beginLock(INPUT_SOURCE.MOUSE);
      q.releaseLock(INPUT_SOURCE.MOUSE, { bombOnShortTap: true });
    },
    140: () => {
      g.keys.add('KeyC');
      g.state.touchX = -0.6180339;
      g.state.touchY = 0.3141592;
      q.queueBarrelRoll(-1);
    },
    180: () => {
      g.keys.delete('KeyC');
      g.sim.retrySector();
      rec.noteRetrySector();
    },
    185: () => q.queueSkipTransition(),
    200: () => q.setFire(INPUT_SOURCE.KB, true),
  };
  actions[t]?.();
}

test('createReplayRecorder achieves 0.000000 ULP bit-for-bit parity between live human run and gzip IBR2 replay (incl. pause, double-tap, lock, bomb, retry)', async () => {
  function runScenario(replayBytes = null) {
    const g = createHeadlessGame({ seed: 1 });
    const q = createTickInputQueue();
    let tickHandler = null;
    let afterHandler = null;
    const fakeLoop = {
      setTickInputHandler: (fn) => (tickHandler = fn),
      setAfterPhysicsTick: (fn) => (afterHandler = fn),
      flushResumeClock() {},
    };
    const traces = [];
    const rec = createReplayRecorder({
      state: g.state,
      keys: g.keys,
      sim: g.sim,
      rawStartMission: g.sim.startMission,
      tickInputQueue: q,
      getLoopRef: () => fakeLoop,
      getVersionInfo: () => ({ version: '0.6.0', commitShort: 'abcdef1' }),
      initialCapacity: 64,
      onAfterTick: (t) => {
        traces.push([
          t,
          g.state.simTime,
          g.state.fsm.current,
          g.kin.shipPos.x,
          g.kin.shipPos.y,
          g.kin.shipVel.x,
          g.kin.shipVel.y,
          g.kin.bank,
          g.kin.rollAngle,
          g.state.shield,
          g.state.boost,
          g.state.score,
          g.state.bombs,
          g.kin.camPos.x,
          g.kin.camPos.y,
          g.kin.camPos.z,
          g.state.worldScrollZ,
        ]);
      },
    });

    const stepTick = () => {
      tickHandler?.();
      g.sim.savePrevState();
      g.sim.stepPhysics(FIXED_DT);
      afterHandler?.();
    };

    if (replayBytes) {
      return rec.startReplayFromBytes(replayBytes, { fixedVisualStep: false }).then(() => {
        while (rec.isReplaying() && !g.state.debugClockPaused) stepTick();
        return { traces, status: rec.getStatus() };
      });
    }

    // Live human run with auto-seed + real async-style inputs + pause + retry
    rec.beginHumanRun({ startLevel: 1, seed: 424242, debrisBudgetMode: 'desktop' }, { inputDevice: 'kb_mouse' });
    g.sim.startMission({ startLevel: 1 });

    for (let t = 0; t < 260; t++) {
      driveScriptedHumanTick(t, g, q, rec);
      stepTick();
    }

    return rec.exportCompressed().then((gz) => ({
      traces,
      gz,
      raw: rec.exportBinary(),
      status: rec.getStatus(),
    }));
  }

  const live = await runScenario(null);
  assert.equal(live.traces.length, 260);
  assert.ok(live.gz.byteLength < live.raw.byteLength);

  const replayed = await runScenario(live.gz);
  assert.equal(replayed.traces.length, live.traces.length);
  for (let i = 0; i < live.traces.length; i++) {
    assert.deepEqual(replayed.traces[i], live.traces[i], `Divergence at tick ${i}`);
  }
});

test('createReplayRecorder covers explicit startRecording with ST4D driver, pauseAtTicks, external replay bypass, stop, and buffer growth', () => {
  const g = createHeadlessGame({ seed: 100 });
  let tickHandler = null;
  let afterHandler = null;
  let externalActive = false;
  const fakeLoop = {
    setTickInputHandler: (fn) => (tickHandler = fn),
    setAfterPhysicsTick: (fn) => (afterHandler = fn),
    flushResumeClock() {},
  };
  const rec = createReplayRecorder({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    rawStartMission: g.sim.startMission,
    getLoopRef: () => fakeLoop,
    isExternalReplayActive: () => externalActive,
  });

  // External ST4D replay bypasses tickInput override
  externalActive = true;
  rec.attachLoop();
  g.state.tickInput.active = true;
  tickHandler();
  assert.equal(g.state.tickInput.active, false);
  externalActive = false;

  // Idle live play (not recording) still drains tickInputQueue cleanly
  forceGameState(g.state, GAME_STATE.CORRIDOR_PLAY);
  tickHandler();
  assert.equal(g.state.tickInput.active, true);
  forceGameState(g.state, GAME_STATE.TITLE);
  tickHandler();
  assert.equal(g.state.tickInput.active, false);

  // Explicit recording driven by ST4D replay + pauseAtTicks (covers ROLL_L/R, LOCK, AUTO_FIRE, BANK_L/R)
  const miniReplay = {
    schema: REPLAY_SCHEMA,
    mode: 'mini',
    startLevel: 1,
    seed: 777,
    totalTicks: 5,
    events: [
      [0, 50, -25, REPLAY_FLAG.FIRE | REPLAY_FLAG.BOOST | REPLAY_FLAG.LOCK],
      [1, 20, 0, REPLAY_FLAG.FIRE | REPLAY_FLAG.ROLL_R],
      [2, -50, 25, REPLAY_FLAG.FIRE | REPLAY_FLAG.ROLL_L | REPLAY_FLAG.BOMB],
      [3, -50, 25, REPLAY_FLAG.FIRE | REPLAY_FLAG.BRAKE],
    ],
  };
  rec.startRecording({ driveFromReplayData: miniReplay, pauseAtTicks: [2] });
  const step = () => {
    tickHandler();
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    afterHandler();
  };
  g.state.autoFire = true;
  g.state.touchBank = 1;
  step();
  g.state.touchBank = -1;
  g.state.rollTimer = 0;
  g.state.rollCooldown = 0;
  step();
  g.state.touchBank = 0;
  g.state.rollTimer = 0;
  g.state.rollCooldown = 0;
  step();
  assert.equal(rec.getStatus().pendingPauseTick, 2);
  assert.equal(g.state.debugClockPaused, true);
  rec.resumeFromPause();
  assert.equal(g.state.debugClockPaused, false);
  step();
  step();
  assert.equal(rec.getStatus().mode, 'record_done');

  // Replay directly from sync raw binary bytes (with keys non-empty to cover clear)
  const raw = rec.exportBinary();
  g.keys.add('KeyA');
  rec.setAfterTickCallback(() => {});
  rec.startReplay(raw, { pauseAtTicks: [1] });
  step();
  step();
  assert.equal(rec.getStatus().pendingPauseTick, 1);
  rec.resumeFromPause();
  for (let i = 0; i < 4; i++) step();
  assert.equal(rec.getStatus().mode, 'replay_done');

  // Empty 0-tick replay covers applyReplayTick EOF guard
  const emptyRaw = encodeReplayBinary({
    seed: 1,
    startLevel: 1,
    totalTicks: 0,
    sx: new Int16Array(0),
    sy: new Int16Array(0),
    boost: new Uint8Array(0),
    brake: new Uint8Array(0),
    flags: new Uint16Array(0),
  });
  rec.startReplay(emptyRaw);
  tickHandler();
  assert.equal(rec.getStatus().mode, 'replay_done');

  // beginHumanRun with boolean jumpToBoss + startLevel=2 + explicit human startRecording without driver
  const b1 = rec.beginHumanRun(true);
  assert.equal(b1.jumpToBoss, true);
  assert.ok(b1.seed >= 1);
  const b2 = rec.beginHumanRun({ startLevel: 2 });
  assert.equal(b2.startLevel, 2);
  rec.startRecording();
  assert.equal(rec.isRecording(), true);
  rec.setAfterTickCallback(null);

  assert.throws(() => rec.startReplay(null), /Missing replay payload/);
  assert.throws(() => rec.startReplay({ bogus: true }), /Unsupported replay payload/);

  rec.stop();
  rec.noteRetrySector(); // no-op when idle
  assert.equal(rec.getStatus().mode, 'idle');
  assert.equal(rec.isRecording(), false);
  assert.equal(rec.isReplaying(), false);
  assert.ok(rec.getTickInputQueue());
});

test('createReplayRecorder saveLastReplay (sync & gzip) and replayLastRun round-trip via storage', async () => {
  const g = createHeadlessGame({ seed: 55 });
  let tickHandler = null;
  let afterHandler = null;
  const fakeLoop = {
    setTickInputHandler: (fn) => (tickHandler = fn),
    setAfterPhysicsTick: (fn) => (afterHandler = fn),
    flushResumeClock() {},
  };
  const rec = createReplayRecorder({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    rawStartMission: g.sim.startMission,
    getLoopRef: () => fakeLoop,
  });

  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
  };

  // Empty recording / missing storage guards
  assert.equal(rec.saveLastReplay({ storage, syncOnly: true }).ok, false);
  assert.equal((await rec.saveLastReplay({ storage })).ok, false);
  assert.equal((await rec.replayLastRun({ storage: null })).ok, false);
  assert.equal((await rec.replayLastRun({ storage })).ok, false);

  // Record 12 ticks then persist sync (pagehide) and gzip (pause/end)
  rec.beginHumanRun({ startLevel: 1, seed: 314159 });
  g.sim.startMission({ startLevel: 1 });
  for (let i = 0; i < 12; i++) {
    tickHandler();
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    afterHandler();
  }

  const savedSync = rec.saveLastReplay({ storage, syncOnly: true });
  assert.equal(savedSync.ok, true);
  assert.equal(savedSync.ticks, 12);
  assert.ok(storage.getItem(LAST_REPLAY_STORAGE_KEY));
  const repSync = await rec.replayLastRun({ storage });
  assert.equal(repSync.ok, true);
  assert.equal(repSync.seed, 314159);
  assert.equal(repSync.totalTargetTicks, 12);

  // Async gzip save + replayLastRun + storage write error guard
  const savedGz = await rec.saveLastReplay({ storage });
  assert.equal(savedGz.ok, true);
  const repGz = await rec.replayLastRun({ storage });
  assert.equal(repGz.ok, true);
  assert.equal(repGz.totalTargetTicks, 12);

  const failingStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  assert.equal(rec.saveLastReplay({ storage: failingStorage, syncOnly: true }).ok, false);
});
