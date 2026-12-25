import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { flushMicrotasks } from './helpers/asyncWait.mjs';
import { createGameState } from '../src/gameplay/state.js';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';
import { createSessionFsm, SESSION_EVENT, SESSION_STATE } from '../src/core/sessionFsm.js';
import { createPrng } from '../src/core/rng.js';
import {
  IBR2_BYTES_PER_TICK,
  IBR2_HEADER_BYTES,
  IBR2_MAGIC,
  IBR2_MAX_IMPORT_BYTES,
  IBR2_VERSION,
  LAST_REPLAY_STORAGE_KEY,
  LIVE_FLAG,
  computeCrc32,
  decodeReplayBinary,
  decompressReplayBinary,
  encodeReplayBinary,
  quantizeAxis,
} from '../src/core/replayFormat.js';
import {
  SECTOR_CHECKPOINT_BYTES,
  base64ToCheckpointBytes,
  checkpointBytesToBase64,
  decodeSectorCheckpoint,
  encodeSectorCheckpoint,
} from '../src/core/sectorCheckpoint.js';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { createCheckpointStore } from '../src/app/replaySeek.js';
import { createReplayRecorder } from '../src/app/replayRecorder.js';
import { createReplayBarAdapter, createReplaySessionActions } from '../src/app/replaySession.js';
import { createReplayController, isSafeReplayPath } from '../src/app/replayController.js';
import { REPLAY_SCHEMA } from '../src/core/replay.js';
import { bindReplayFileInput, triggerBinaryDownload } from '../src/ui/replayFileIo.js';
import {
  extractLdbBlocks,
  extractWalRecords,
  scanBufferForIbr2,
  uncompressSnappyBlock,
} from '../scripts/lib/leveldb_ibr2.mjs';

function makeValidIbr2(totalTicks = 8) {
  return encodeReplayBinary({
    seed: 0x1337c0de,
    startLevel: 1,
    tickHz: 60,
    totalTicks,
    meta: { buildVersion: '0.5.0', commitShort: 'c42b5ba', finalScore: 1000 },
    sx: Int16Array.from({ length: totalTicks }, (_, i) => quantizeAxis(Math.sin(i * 0.3))),
    sy: Int16Array.from({ length: totalTicks }, (_, i) => quantizeAxis(Math.cos(i * 0.2))),
    boost: Uint8Array.from({ length: totalTicks }, (_, i) => (i * 31) & 0xff),
    brake: Uint8Array.from({ length: totalTicks }, () => 0),
    flags: Uint16Array.from({ length: totalTicks }, () => LIVE_FLAG.FIRE),
  });
}

function forgeRawIbr2({ metaBytes, totalTicks = 2, tickHz = 60, startLevel = 1, seed = 1, flagsFill = 0 } = {}) {
  const mBytes = metaBytes || new Uint8Array(0);
  const totalBytes = IBR2_HEADER_BYTES + mBytes.byteLength + totalTicks * IBR2_BYTES_PER_TICK;
  const out = new Uint8Array(totalBytes);
  out.set(mBytes, IBR2_HEADER_BYTES);
  const flagOff = IBR2_HEADER_BYTES + mBytes.byteLength + totalTicks * 6;
  for (let i = 0; i < totalTicks; i++) {
    out[flagOff + i] = (flagsFill >>> 8) & 0xff;
    out[flagOff + totalTicks + i] = flagsFill & 0xff;
  }
  const view = new DataView(out.buffer);
  view.setUint32(0, IBR2_MAGIC, true);
  view.setUint8(4, IBR2_VERSION);
  view.setUint8(5, 0);
  view.setUint8(6, startLevel);
  view.setUint8(7, tickHz);
  view.setUint32(8, seed, true);
  view.setUint32(12, totalTicks, true);
  view.setUint32(16, 0, true);
  view.setUint32(20, mBytes.byteLength, true);
  view.setUint32(24, computeCrc32(out, IBR2_HEADER_BYTES, totalBytes), true);
  view.setUint32(28, 0, true);
  return out;
}

function makeValidCheckpointBytes(overrides = {}) {
  return encodeSectorCheckpoint({
    tick: 50,
    level: 2,
    fsmState: GAME_STATE.CORRIDOR_PLAY,
    bombs: 3,
    weaponTier: 2,
    score: 15000,
    rngState: 12345,
    vfxRngState: 67890,
    simTime: 10.5,
    worldScrollZ: 750,
    worldSpeed: 72,
    shipPosX: 0,
    shipPosY: 6.5,
    shipVelX: 0,
    shipVelY: 0,
    shield: 95,
    boost: 80,
    biomeMix: 0.5,
    jungleMix: 0,
    bgm: { trackKey: 'level2', level: 2, isBoss: false, playing: true, trackStartSimTime: 5, xfadeDurSec: 0.8 },
    ...overrides,
  });
}

function fillRandomBytes(rng, len) {
  const buf = new Uint8Array(len);
  for (let i = 0; i < len; i++) buf[i] = Math.floor(rng() * 256);
  return buf;
}

function mutateBuffer(base, rng, mode) {
  if (mode === 0) return base.subarray(0, Math.floor(rng() * base.length));
  if (mode === 1) {
    const ext = new Uint8Array(base.length + 1 + Math.floor(rng() * 16));
    ext.set(base, 0);
    ext[base.length] = 0xaa;
    return ext;
  }
  const copy = base.slice();
  const flips = 1 + Math.floor(rng() * 4);
  for (let k = 0; k < flips; k++) {
    const idx = Math.floor(rng() * copy.length);
    copy[idx] ^= 1 << Math.floor(rng() * 8);
  }
  return copy;
}

const UNCOVERED_HEADER_OFFSETS = new Set([5, 6, 8, 9, 10, 11, 16, 17, 18, 19]);

function bytesEqual(a, b) {
  return a.length === b.length && a.every((v, idx) => v === b[idx]);
}

async function fuzzRandomBuffers(rng, count) {
  for (let i = 0; i < count; i++) {
    const buf = fillRandomBytes(rng, Math.floor(rng() * 320));
    if (i % 3 === 0 && buf.length >= 4) buf.set([0x49, 0x42, 0x52, 0x32], 0);
    if (i % 5 === 0 && buf.length >= 2) buf.set([0x1f, 0x8b], 0);
    await assert.rejects(() => decompressReplayBinary(buf), Error, `Random fuzz buffer #${i} must reject`);
  }
}

function assertMutatedRawBehavior(mutated, validRaw, idx) {
  const onlyUncovered =
    mutated.length === validRaw.length &&
    mutated.every((b, pos) => b === validRaw[pos] || UNCOVERED_HEADER_OFFSETS.has(pos));
  if (!onlyUncovered) {
    assert.throws(() => decodeReplayBinary(mutated), Error, `Mutated raw IBR2 #${idx} must be rejected`);
    return;
  }
  try {
    const d = decodeReplayBinary(mutated);
    assert.ok(d.startLevel >= 1 && d.startLevel <= 3 && d.tickHz === 60);
  } catch (err) {
    assert.ok(err instanceof Error);
  }
}

function fuzzMutatedRawIbr2(validRaw, rng, count) {
  for (let i = 0; i < count; i++) {
    const mutated = mutateBuffer(validRaw, rng, i % 3);
    if (!bytesEqual(mutated, validRaw)) assertMutatedRawBehavior(mutated, validRaw, i);
  }
}

async function fuzzMutatedGzipIbr2(validGz, expected, rng, count) {
  for (let i = 0; i < count; i++) {
    const mutated = mutateBuffer(validGz, rng, i % 3);
    if (bytesEqual(mutated, validGz)) continue;
    try {
      const dec = await decompressReplayBinary(mutated);
      assert.deepEqual([...dec.sx], [...expected.sx], `Mutated gzip #${i} decoded corrupted sx`);
      assert.deepEqual([...dec.flags], [...expected.flags], `Mutated gzip #${i} decoded corrupted flags`);
      assert.equal(dec.seed, expected.seed, `Mutated gzip #${i} decoded corrupted seed`);
    } catch (err) {
      assert.ok(err instanceof Error);
    }
  }
}

test('Security Fuzz #1: 1200 deterministic random & mutated IBR2 raw/gzip payloads never crash or silently pass', async () => {
  const rng = createPrng(0xf0221e5);
  const validRaw = makeValidIbr2(12);
  const validGz = new Uint8Array(gzipSync(validRaw));

  await fuzzRandomBuffers(rng, 400);
  fuzzMutatedRawIbr2(validRaw, rng, 400);
  await fuzzMutatedGzipIbr2(validGz, decodeReplayBinary(validRaw), rng, 400);
});

test('Security #2: real 18 MiB gzip zip-bomb aborts mid-stream, and File I/O blocks 2 GiB OOM before arrayBuffer()', async () => {
  // Real zip-bomb: 18 MiB of zeros compresses to ~18 KiB gzip
  const bombGz = new Uint8Array(gzipSync(new Uint8Array(18 * 1024 * 1024)));
  assert.ok(bombGz.byteLength < 64 * 1024, 'Zip-bomb payload should be compact compressed');
  await assert.rejects(() => decompressReplayBinary(bombGz), /safety limit/);

  // Oversized compressed/raw buffer rejected before DecompressionStream
  await assert.rejects(
    () => decompressReplayBinary(new Uint8Array(1024), { maxBytes: 512 }),
    /compressed payload exceeds safety limit/
  );
  assert.throws(() => decodeReplayBinary(new Uint8Array(16 * 1024 * 1024 + 1)), /payload exceeds safety limit/);

  // File I/O OOM guard: arrayBuffer() MUST NOT be called when file.size > IBR2_MAX_IMPORT_BYTES or 0
  let listener = null;
  const fakeInput = {
    files: [],
    value: 'x',
    addEventListener: (_ev, fn) => (listener = fn),
    removeEventListener: () => {},
  };
  const errors = [];
  let bytesReceived = 0;
  bindReplayFileInput(fakeInput, {
    onBytes: () => bytesReceived++,
    onError: (err) => errors.push(err.message),
  });

  fakeInput.files = [
    {
      name: 'bomb.ibr2',
      size: 2 * 1024 * 1024 * 1024,
      arrayBuffer: async () => {
        throw new Error('BUG: arrayBuffer() must never be called for 2 GiB file');
      },
    },
  ];
  listener();
  assert.equal(bytesReceived, 0);
  assert.match(errors.at(-1), /file size out of bounds/);

  fakeInput.files = [{ name: 'empty.ibr2', size: 0, arrayBuffer: async () => new ArrayBuffer(0) }];
  listener();
  assert.match(errors.at(-1), /file size out of bounds/);

  // Buffer size check when file.size is missing/spoofed
  fakeInput.files = [{ name: 'spoof.ibr2', arrayBuffer: async () => new ArrayBuffer(IBR2_MAX_IMPORT_BYTES + 1) }];
  listener();
  await flushMicrotasks();
  assert.match(errors.at(-1), /buffer size out of bounds/);

  // Filename sanitization in triggerBinaryDownload
  let anchor = null;
  const fakeDoc = {
    createElement: () => (anchor = { click() {}, remove() {} }),
    body: { appendChild() {} },
  };
  triggerBinaryDownload(fakeDoc, new Uint8Array([1, 2]), '../../evil\r\n<script>.ibr2');
  assert.equal(anchor.download.includes('/'), false);
  assert.equal(anchor.download.includes('<'), false);
  assert.equal(anchor.download.includes('\n'), false);
});

test('Security #3: forged valid-CRC32 IBR2 blocks prototype pollution, deep JSON, non-object meta, invalid UTF-8, and bad tickHz', () => {
  const enc = new TextEncoder();

  // Prototype pollution keys stripped cleanly
  const protoMeta = enc.encode(
    '{"__proto__":{"polluted":true},"constructor":{"prototype":{"pwned":1}},"ok":42,"nested":{"prototype":"bad","safe":1}}'
  );
  const decProto = decodeReplayBinary(forgeRawIbr2({ metaBytes: protoMeta }));
  assert.equal({}.polluted, undefined);
  assert.equal({}.pwned, undefined);
  assert.equal(Object.hasOwn(decProto.meta, '__proto__'), false);
  assert.equal(Object.hasOwn(decProto.meta, 'constructor'), false);
  assert.equal(Object.hasOwn(decProto.meta.nested, 'prototype'), false);
  assert.equal(decProto.meta.ok, 42);
  assert.equal(decProto.meta.nested.safe, 1);

  // Non-object JSON roots rejected
  for (const rawJson of ['[1,2,3]', '"hello"', '123', 'null', 'true']) {
    assert.throws(
      () => decodeReplayBinary(forgeRawIbr2({ metaBytes: enc.encode(rawJson) })),
      /expected JSON object/
    );
  }

  // Excessive nesting depth rejected
  const deep = '{"a":'.repeat(10) + '1' + '}'.repeat(10);
  assert.throws(() => decodeReplayBinary(forgeRawIbr2({ metaBytes: enc.encode(deep) })), /nesting depth exceeded/);

  // Excessive key count & array length rejected
  const manyKeys = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`k${i}`, i]));
  assert.throws(
    () => decodeReplayBinary(forgeRawIbr2({ metaBytes: enc.encode(JSON.stringify(manyKeys)) })),
    /too many keys/
  );
  const bigArr = { list: Array.from({ length: 70 }, (_, i) => i) };
  assert.throws(
    () => decodeReplayBinary(forgeRawIbr2({ metaBytes: enc.encode(JSON.stringify(bigArr)) })),
    /array too large/
  );

  // Invalid UTF-8 bytes in meta rejected by fatal TextDecoder
  assert.throws(() => decodeReplayBinary(forgeRawIbr2({ metaBytes: new Uint8Array([0xff, 0xfe, 0x80]) })));

  // Non-60 tickHz, reserved headerFlags bits, and non-zero reserved u32 rejected
  for (const badHz of [0, 1, 30, 120, 255]) {
    assert.throws(() => decodeReplayBinary(forgeRawIbr2({ tickHz: badHz })), /Invalid IBR2 tickHz/);
  }
  const badFlags = forgeRawIbr2();
  badFlags[5] = 0x80;
  assert.throws(() => decodeReplayBinary(badFlags), /Invalid IBR2 headerFlags/);
  const badRes = forgeRawIbr2();
  badRes[28] = 1;
  assert.throws(() => decodeReplayBinary(badRes), /Invalid IBR2 reserved/);
});

test('Security #4: forged 192 B checkpoints reject NaN/Infinity/OOB across all 25 floats, bad base64, and 300 fuzz buffers', () => {
  const base = makeValidCheckpointBytes();
  const f64Offsets = [24, 32, 40, 48, 56, 64, 72, 80];
  const f32Offsets = [88, 92, 96, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 148, 152];
  const poisonValues = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e30];

  for (const off of f64Offsets) {
    for (const bad of poisonValues) {
      const poisoned = base.slice();
      new DataView(poisoned.buffer).setFloat64(off, bad, true);
      assert.throws(() => decodeSectorCheckpoint(poisoned), /Invalid sector checkpoint/);
    }
  }
  for (const off of f32Offsets) {
    for (const bad of poisonValues) {
      const poisoned = base.slice();
      new DataView(poisoned.buffer).setFloat32(off, bad, true);
      assert.throws(() => decodeSectorCheckpoint(poisoned), /Invalid sector checkpoint/);
    }
  }

  // Invalid weaponTier, tick > max, bgmXfadeDurMs > max
  const badWeapon = base.slice();
  badWeapon[4] = 0;
  assert.throws(() => decodeSectorCheckpoint(badWeapon), /weaponTier/);

  const badTick = base.slice();
  new DataView(badTick.buffer).setUint32(8, 9999999, true);
  assert.throws(() => decodeSectorCheckpoint(badTick), /tick/);

  const badXfade = base.slice();
  new DataView(badXfade.buffer).setUint32(156, 999999, true);
  assert.throws(() => decodeSectorCheckpoint(badXfade), /bgmXfadeDurMs/);

  // Base64 pre-validation before atob()
  for (const badB64 of ['', 'A'.repeat(255), 'A'.repeat(257), 'A'.repeat(100000), '!'.repeat(256), null]) {
    assert.throws(() => base64ToCheckpointBytes(badB64), /Invalid sector checkpoint base64/);
  }

  // 300 random 192 B buffers fuzzed against decodeSectorCheckpoint
  const rng = createPrng(0x192c0de);
  for (let i = 0; i < 300; i++) {
    const rnd = fillRandomBytes(rng, SECTOR_CHECKPOINT_BYTES);
    if (i % 2 === 0) rnd[0] = 0xc1;
    try {
      const dec = decodeSectorCheckpoint(rnd);
      assert.ok(Number.isFinite(dec.simTime) && Number.isFinite(dec.shipPosX) && Number.isFinite(dec.shield));
    } catch (err) {
      assert.ok(err instanceof Error);
    }
  }
});

test('Security #5: checkpoint store blocks spoofed level/tick, import is transactional, and tampered localStorage fails safely', async () => {
  const store = createCheckpointStore();
  const cpLvl3 = checkpointBytesToBase64(makeValidCheckpointBytes({ level: 3, tick: 40 }));
  const cpFutureTick = checkpointBytesToBase64(makeValidCheckpointBytes({ level: 2, tick: 9999 }));
  const cpValid = checkpointBytesToBase64(makeValidCheckpointBytes({ level: 2, tick: 80 }));
  const poisonedBytes = makeValidCheckpointBytes({ level: 2, tick: 60 });
  new DataView(poisonedBytes.buffer).setFloat64(24, Number.NaN, true);
  const cpNan = checkpointBytesToBase64(poisonedBytes);

  // Level spoofing ("2" -> level 3), future tick (> maxTick), invalid keys, NaN checkpoint all rejected
  assert.equal(store.importBase64Map({ 2: cpLvl3 }, { maxTick: 120, minLevel: 1 }), 0);
  assert.equal(store.importBase64Map({ 2: cpFutureTick }, { maxTick: 120, minLevel: 1 }), 0);
  assert.equal(store.importBase64Map({ 9: cpValid, '-1': cpValid, __proto__: cpValid }, { maxTick: 120 }), 0);
  assert.equal(store.importBase64Map({ 2: cpNan }, { maxTick: 120 }), 0);
  assert.equal(store.importBase64Map({ 2: cpValid }, { maxTick: 120, minLevel: 3 }), 0);
  assert.equal(store.importBase64Map({ 2: cpValid }, { maxTick: 120, minLevel: 1 }), 1);

  // Transactional import: hostile bytes MUST NOT exit Photo, stop active replay, or hide end-screen
  let photoExits = 0;
  let replayStops = 0;
  let endHides = 0;
  const notices = [];
  const state = createGameState().state;
  const sessionFsm = createSessionFsm({ state });
  const realRecorder = createReplayRecorder({
    state,
    keys: new Set(),
    sim: { stepPhysics() {}, outbox: { clear() {} } },
    rawStartMission: () => {},
    sessionFsm,
  });
  const fakeJsonReplay = {
    isActive: () => true,
    stopReplay: () => replayStops++,
    getStatus: () => ({ active: true, tick: 10, totalTicks: 100 }),
  };
  const fakePhoto = { exitPhotoMode: () => photoExits++ };

  const adapter = createReplayBarAdapter({
    initialKind: 'json',
    replay: fakeJsonReplay,
    replayRecorder: realRecorder,
    state,
    sessionFsm,
    photo: fakePhoto,
  });
  await assert.rejects(() => adapter.importIbr2(new Uint8Array([0, 1, 2, 3])));
  assert.equal(photoExits, 0, 'Failed adapter.importIbr2 must not exit Photo Mode');
  assert.equal(replayStops, 0, 'Failed adapter.importIbr2 must not stop active replay');
  assert.equal(adapter.getKind(), 'json', 'Adapter kind must remain unchanged on failed import');

  const actions = createReplaySessionActions({
    state,
    sessionFsm,
    audio: {
      init() {},
      ensureLevel2Scores: async () => {},
      setSilentSeek() {},
      setPauseDuck() {},
      setSimSpeed() {},
    },
    photo: fakePhoto,
    uiShell: {
      pauseMenu: { closeModal() {} },
      endScreen: { hide: () => endHides++ },
      showReplayNotice: (m) => notices.push(m),
    },
    getReplay: () => fakeJsonReplay,
    getReplayRecorder: () => realRecorder,
    getAppController: () => ({}),
    getLoopRef: () => ({ flushResumeClock() {} }),
    mountReplayBar: async () => {},
    disposeReplayBar: () => {},
  });
  const resBad = await actions.importReplayBytes({ bytes: new Uint8Array([0xde, 0xad, 0xbe, 0xef]) });
  assert.equal(resBad.ok, false);
  assert.equal(photoExits, 0, 'Failed importReplayBytes must not exit Photo Mode');
  assert.equal(replayStops, 0, 'Failed importReplayBytes must not stop active replay');
  assert.equal(endHides, 0, 'Failed importReplayBytes must not hide end-screen');
  assert.equal(notices.at(-1), 'INVALID .IBR2 REPLAY FILE');

  // Tampered giant localStorage fails cleanly without unhandled crash
  const badStorage = { getItem: (k) => (k === LAST_REPLAY_STORAGE_KEY ? 'A'.repeat(6_000_000) : null) };
  await assert.rejects(() => realRecorder.replayLastRun({ storage: badStorage }), /safety limit/);
});

test('Security #6: hostile all-bits-set (0xFFFF) & -32768 replay runs 180 ticks in real GameSimulation with 0 NaN & clean abort', async () => {
  const totalTicks = 180;
  const sx = new Int16Array(totalTicks);
  const sy = new Int16Array(totalTicks);
  const boost = new Uint8Array(totalTicks).fill(255);
  const brake = new Uint8Array(totalTicks).fill(255);
  const flags = new Uint16Array(totalTicks).fill(0xffff); // All 12 LIVE_FLAG bits + 4 reserved bits
  for (let i = 0; i < totalTicks; i++) {
    sx[i] = i % 2 === 0 ? -32768 : 32767;
    sy[i] = i % 2 === 0 ? 32767 : -32768;
  }
  const hostileRaw = encodeReplayBinary({
    seed: 0xffffffff,
    startLevel: 1,
    tickHz: 60,
    totalTicks,
    sx,
    sy,
    boost,
    brake,
    flags,
  });

  const g = createHeadlessGame({ seed: 1 });
  const sessionFsm = createSessionFsm({ state: g.state });
  let onTick = null;
  let afterTick = null;
  const rec = createReplayRecorder({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    scene: g.scene,
    sessionFsm,
    rawStartMission: (opts) => g.sim.startMission(opts),
    getLoopRef: () => ({
      setTickInputHandler: (fn) => (onTick = fn),
      setAfterPhysicsTick: (fn) => (afterTick = fn),
      flushResumeClock: () => {},
    }),
  });

  let retryFromReplayCount = 0;
  const origRetry = g.sim.retrySector.bind(g.sim);
  g.sim.retrySector = (opts) => {
    assert.equal(opts?.fromReplay, true, 'Replay LIVE_FLAG.RETRY_SECTOR must pass { fromReplay: true }');
    retryFromReplayCount++;
    return origRetry();
  };

  const started = await rec.startReplayFromBytes(hostileRaw, { fixedVisualStep: true });
  assert.equal(started.ok, true);
  assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_PLAY);

  for (let i = 0; i < totalTicks; i++) {
    onTick();
    assert.ok(g.state.tickInput.sx >= -1 && g.state.tickInput.sx <= 1);
    assert.ok(g.state.tickInput.sy >= -1 && g.state.tickInput.sy <= 1);
    g.sim.savePrevState();
    g.sim.stepPhysics(1 / 60);
    g.sim.outbox.clear();
    afterTick();
    assert.ok(Number.isFinite(g.kin.shipPos.x) && Number.isFinite(g.kin.shipPos.y));
    assert.ok(Number.isFinite(g.kin.shipVel.x) && Number.isFinite(g.kin.shipVel.y));
    assert.ok(
      Number.isFinite(g.state.worldScrollZ) && Number.isFinite(g.state.shield) && Number.isFinite(g.state.boost)
    );
  }
  assert.equal(retryFromReplayCount, totalTicks);

  assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_ENDED);
  await rec.seekToTick(30, { yieldFrame: async () => {} });
  assert.equal(rec.getStatus().tick, 30);
  rec.stop();
  sessionFsm.dispatch(SESSION_EVENT.ABORT_TO_TITLE);
  assert.equal(sessionFsm.getState(), SESSION_STATE.TITLE_IDLE);
});

test('Security #7: IBR2 path/payload guards and 250 LevelDB Snappy/WAL fuzz buffers never crash', () => {
  for (const badPath of [
    '',
    'replays/a.replay.json',
    '../a.ibr2',
    '/etc/passwd.ibr2',
    '//evil.com/a.ibr2',
    'https://evil.com/a.ibr2',
    '.hidden.ibr2',
    './a.ibr2',
    'replays/a.ibr2?x=1',
    'replays\\a.ibr2',
    'a'.repeat(260) + '.ibr2',
  ]) {
    assert.equal(isSafeReplayPath(badPath), false, `Unsafe path must be rejected: ${badPath}`);
  }

  const ctrl = createReplayController({
    state: createGameState().state,
    keys: new Set(),
    sim: { startMission() {}, outbox: { clear() {} } },
  });
  const emptyCols = {
    sx: new Int16Array(1),
    sy: new Int16Array(1),
    boost: new Uint8Array(1),
    brake: new Uint8Array(1),
    flags: new Uint16Array(1),
  };
  assert.throws(
    () => ctrl.loadReplay({ schema: REPLAY_SCHEMA, totalTicks: 10, events: [[0, 0, 0, 0]] }),
    /Invalid iron-bastion IBR2 replay payload/
  );
  assert.throws(
    () => ctrl.loadReplay({ format: 'IBR2', totalTicks: -1, ...emptyCols }),
    /Invalid replay totalTicks/
  );
  assert.throws(
    () => ctrl.loadReplay({ format: 'IBR2', totalTicks: 1, startLevel: 9, ...emptyCols }),
    /Invalid replay startLevel/
  );

  // Explicit regression for Snappy signed-int32 literal length overflow (extra=4, high bit 0x80 set)
  assert.equal(uncompressSnappyBlock(new Uint8Array([16, 0xfc, 0x01, 0x00, 0x00, 0x80, 0x41])), null);

  const rng = createPrng(0x5a9901);
  for (let i = 0; i < 250; i++) {
    const buf = fillRandomBytes(rng, Math.floor(rng() * 512));
    assert.doesNotThrow(() => uncompressSnappyBlock(buf));
    assert.doesNotThrow(() => extractLdbBlocks(buf));
    assert.doesNotThrow(() => extractWalRecords(buf));
    assert.doesNotThrow(() => scanBufferForIbr2(buf));
  }
});
