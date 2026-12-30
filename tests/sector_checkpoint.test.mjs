import test from 'node:test';
import assert from 'node:assert/strict';
import { flushMicrotasks } from './helpers/asyncWait.mjs';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { createIbr2Player } from '../src/core/replay.js';
import { createPrng, getRngStates, installDeterministicRng, restoreRngStates } from '../src/core/rng.js';
import {
  SECTOR_CHECKPOINT_BYTES,
  base64ToCheckpointBytes,
  checkpointBytesToBase64,
  decodeSectorCheckpoint,
  encodeSectorCheckpoint,
} from '../src/core/sectorCheckpoint.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';
import { createAudioEngine } from '../src/audio/AudioEngine.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';
import { createCheckpointStore, createChunkedSeeker } from '../src/app/replaySeek.js';
import { createReplayController } from '../src/app/replayController.js';
import { createReplayRecorder } from '../src/app/replayRecorder.js';
import { createReplayBar, formatReplayTime } from '../src/ui/replayBar.js';
import { readIbr2FileSync } from '../scripts/lib/read_ibr2.mjs';

const CAMPAIGN_DATA = readIbr2FileSync('replays/campaign.ibr2');

function makeMockElement(tag) {
  const listeners = new Map();
  return {
    tagName: tag.toUpperCase(),
    id: '',
    type: '',
    textContent: '',
    title: '',
    min: '',
    max: '',
    step: '',
    value: '',
    accept: '',
    href: '',
    download: '',
    disabled: false,
    files: [],
    dataset: {},
    style: {},
    children: [],
    removed: false,
    clicked: 0,
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    trigger(type) {
      listeners.get(type)?.();
    },
    click() {
      this.clicked++;
      listeners.get('click')?.();
    },
    blur() {},
    remove() {
      this.removed = true;
    },
  };
}

function makeMockDocument() {
  const body = makeMockElement('body');
  const created = [];
  return {
    body,
    created,
    createElement(tag) {
      const el = makeMockElement(tag);
      created.push(el);
      return el;
    },
  };
}

function createSilentAudioStack() {
  const sound = new SoundEngine({});
  sound.init = () => {};
  const audio = createAudioEngine({}, sound);
  return { sound, audio };
}

test('sectorCheckpoint: 192B (< 200B) binary round-trip, base64, and strict validation', () => {
  assert.ok(SECTOR_CHECKPOINT_BYTES < 200, `expected < 200B, got ${SECTOR_CHECKPOINT_BYTES}`);
  assert.equal(SECTOR_CHECKPOINT_BYTES, 192);

  const sample = {
    tick: 8314,
    level: 3,
    fsmState: GAME_STATE.STAGE_WARP,
    bombs: 2,
    weaponTier: 3,
    score: 58180,
    rngState: 0xdeadbeef,
    vfxRngState: 0x12345678,
    simTime: 138.56666666666666,
    worldScrollZ: 6833.9725,
    worldSpeed: 72.125,
    shipPosX: -1.23456789,
    shipPosY: 20.50212345,
    shipVelX: -0.0381234,
    shipVelY: 0.1149876,
    shield: 87.5,
    boost: 64.25,
    biomeMix: 0.995,
    jungleMix: 0.005,
    pitch: 0.12,
    pitchVel: -0.04,
    yaw: -0.08,
    yawVel: 0.02,
    bank: 0.25,
    bankVel: -0.1,
    rollAngle: 1.5,
    rollTimer: 0.2,
    rollDuration: 0.42,
    rollDir: -1,
    rollCooldown: 0.08,
    rollBufferTimer: 0.05,
    rollBufferDir: -1,
    fireCooldown: -0.01,
    fireHoldTime: 0.35,
    rmbHeld: true,
    rmbHoldTime: 0.18,
    phaseInvulnTimer: 2.983,
    trauma: 0.15,
    traumaTime: 4.5,
    wasBoosting: true,
    wasBraking: false,
    replayPrevLock: true,
    shipPartHp: [95, 50, 0, 38, 0, 22, 0],
    shipDetachedMask: (1 << 2) | (1 << 4) | (1 << 6),
    runStats: {
      enemiesSpawned: 82,
      enemiesKilled: 81,
      ringsSpawned: 12,
      ringsCollected: 11,
      barbettesDestroyed: 8,
      gensDestroyed: 7,
      bossesDefeated: 2,
      bombsUsed: 1,
      deaths: 0,
      minShield: 42,
    },
    bgm: {
      trackKey: 'boss2',
      level: 3,
      isBoss: true,
      playing: true,
      trackStartSimTime: 104.25,
      xfadeUntilSimTime: 138.92666666666665,
      xfadeDurSec: 0.8,
    },
  };

  const bytes = encodeSectorCheckpoint(sample);
  assert.equal(bytes.byteLength, 192);
  const decoded = decodeSectorCheckpoint(bytes);
  assert.equal(decoded.tick, 8314);
  assert.equal(decoded.level, 3);
  assert.equal(decoded.fsmState, GAME_STATE.STAGE_WARP);
  assert.equal(decoded.score, 58180);
  assert.equal(decoded.rngState, 0xdeadbeef);
  assert.equal(decoded.vfxRngState, 0x12345678);
  assert.equal(decoded.simTime, sample.simTime);
  assert.equal(decoded.shipPosX, sample.shipPosX);
  assert.equal(decoded.shipPosY, sample.shipPosY);
  assert.equal(decoded.wasBoosting, true);
  assert.equal(decoded.wasBraking, false);
  assert.equal(decoded.rmbHeld, true);
  assert.equal(decoded.replayPrevLock, true);
  assert.equal(decoded.rollDir, -1);
  assert.equal(decoded.rollBufferDir, -1);
  assert.deepEqual(decoded.shipPartHp, [95, 50, 0, 38, 0, 22, 0]);
  assert.equal(decoded.shipDetachedMask, sample.shipDetachedMask);
  assert.deepEqual(decoded.runStats, sample.runStats);
  assert.equal(decoded.bgm.trackKey, 'boss2');
  assert.equal(decoded.bgm.playing, true);
  assert.equal(decoded.bgm.isBoss, true);
  assert.equal(decoded.bgm.trackStartSimTime, 104.25);
  assert.ok(Math.abs(decoded.bgm.xfadeUntilSimTime - sample.bgm.xfadeUntilSimTime) < 1e-4);

  // ArrayBuffer + base64 round-trip
  const b64 = checkpointBytesToBase64(bytes);
  const fromB64 = decodeSectorCheckpoint(base64ToCheckpointBytes(b64).buffer);
  assert.equal(fromB64.tick, 8314);
  assert.equal(fromB64.score, 58180);

  // Validation guards
  assert.throws(() => encodeSectorCheckpoint(null), /Invalid sector checkpoint/);
  assert.throws(
    () => encodeSectorCheckpoint({ level: 1, fsmState: GAME_STATE.TITLE }),
    /Unsupported checkpoint FSM/
  );
  assert.throws(() => decodeSectorCheckpoint(new Uint8Array(10)), /size/);
  assert.throws(() => decodeSectorCheckpoint(null), /size/);
  const badMagic = new Uint8Array(bytes);
  badMagic[0] = 0x00;
  assert.throws(() => decodeSectorCheckpoint(badMagic), /magic/);
  const badLevel = new Uint8Array(bytes);
  badLevel[1] = 100;
  assert.throws(() => decodeSectorCheckpoint(badLevel), /header/);
  const s4Bytes = new Uint8Array(bytes);
  s4Bytes[1] = 4;
  assert.equal(decodeSectorCheckpoint(s4Bytes).level, 4);
  const badTrack = new Uint8Array(bytes);
  badTrack[6] = 99;
  assert.throws(() => decodeSectorCheckpoint(badTrack), /BGM track/);
});

test('rng & bgmLogical & replayPlayer.seekCursor: deterministic state save/restore', () => {
  const st = {};
  installDeterministicRng(st, 4242);
  for (let i = 0; i < 37; i++) {
    st.rng();
    st.vfxRng();
  }
  const saved = getRngStates(st);
  const expectedG = [st.rng(), st.rng(), st.rng()];
  const expectedV = [st.vfxRng(), st.vfxRng(), st.vfxRng()];

  restoreRngStates(st, saved.rngState, saved.vfxRngState);
  assert.deepEqual([st.rng(), st.rng(), st.rng()], expectedG);
  assert.deepEqual([st.vfxRng(), st.vfxRng(), st.vfxRng()], expectedV);

  // Restore onto fresh state without prior PRNG
  const fresh = {};
  restoreRngStates(fresh, saved.rngState, saved.vfxRngState);
  assert.deepEqual([fresh.rng(), fresh.rng(), fresh.rng()], expectedG);
  assert.equal(typeof createPrng(1).setState, 'function');

  // SoundEngine BGM logical snapshot/restore
  const { sound, audio } = createSilentAudioStack();
  sound.updateBGM(true, false, 1, 10.0);
  sound.crossfadeBgm(0.8, 10.5);
  sound.updateBGM(true, true, 1, 10.5);
  const bgmSnap = audio.getBgmLogicalSnapshot();
  assert.equal(bgmSnap.trackKey, 'phase1');
  assert.ok(bgmSnap.xfadeUntilSimTime > 10.5);
  sound.resetBgm();
  assert.equal(audio.getBgmState().trackKey, null);
  audio.restoreBgmLogicalSnapshot(bgmSnap, 10.5);
  const afterBgm = audio.getBgmState();
  assert.equal(afterBgm.trackKey, 'phase1');
  assert.ok(Math.abs(afterBgm.songTimeSec - 0.5) < 1e-6);

  // createIbr2Player.seekCursor
  const p = createIbr2Player(CAMPAIGN_DATA);
  p.seekCursor(0, false);
  assert.equal(p.getStatus().tick, 0);
  p.seekCursor(5000, true);
  assert.equal(p.getStatus().tick, 5000);
  assert.equal(p.getPrevLock(), true);
  p.seekCursor(CAMPAIGN_DATA.totalTicks + 50, false);
  assert.equal(p.getStatus().done, true);
});

test('replaySeek: checkpoint store selection, base64 I/O, and chunked cancellation/error recovery', async () => {
  const store = createCheckpointStore();
  assert.equal(store.exportBase64Map(), null);
  assert.equal(store.set(2, new Uint8Array(5)), null);

  const cp2 = encodeSectorCheckpoint({ tick: 3935, level: 2, fsmState: GAME_STATE.STAGE_WARP });
  const cp3 = encodeSectorCheckpoint({ tick: 8314, level: 3, fsmState: GAME_STATE.STAGE_WARP });
  store.set(2, cp2);
  store.set(3, cp3);

  assert.deepEqual(store.list(), [
    { level: 2, tick: 3935, bytes: 192 },
    { level: 3, tick: 8314, bytes: 192 },
  ]);
  // Forward same-sector stays at current
  assert.equal(store.findBestForTick(5000, 4200).kind, 'current');
  // Forward crossing S3 jumps straight to S3 checkpoint
  assert.equal(store.findBestForTick(9000, 4200).entry.level, 3);
  // Backward inside S3 restores S3 checkpoint
  assert.equal(store.findBestForTick(8500, 14000).entry.level, 3);
  // Backward before all checkpoints restarts at tick 0
  assert.equal(store.findBestForTick(1000, 9000).kind, 'restart');

  // Export & import (ignoring corrupt entries)
  const b64Map = store.exportBase64Map();
  const store2 = createCheckpointStore();
  const loaded = store2.importBase64Map({ ...b64Map, 9: '!!!corrupt!!!', 8: '' });
  assert.equal(loaded, 2);
  assert.equal(store2.get(3).tick, 8314);

  // Chunked seeker: cancellation by concurrent seek + exception cleanup
  const state = { userPaused: false, debugClockPaused: false, simTime: 0 };
  let silent = false;
  let resyncs = 0;
  let tick = 0;
  const seeker = createChunkedSeeker({
    state,
    sim: { savePrevState() {} },
    setSilentSeek: (v) => {
      silent = v;
    },
    onAudioResync: () => {
      resyncs++;
    },
  });

  let releaseYield;
  const firstPromise = seeker.run({
    targetTick: 20,
    getCurrentTick: () => tick,
    stepOneTick: () => {
      tick++;
      return true;
    },
    maxTicksPerChunk: 5,
    budgetMs: 0,
    yieldFrame: () =>
      new Promise((r) => {
        releaseYield = r;
      }),
  });
  assert.equal(seeker.isSeeking(), true);
  assert.equal(silent, true);

  // Start second seek before first resolves -> cancels first cleanly
  const secondPromise = seeker.run({
    targetTick: 8,
    prepareStart: () => {
      tick = 0;
      return { usedCheckpointLevel: 2 };
    },
    getCurrentTick: () => tick,
    stepOneTick: () => {
      tick++;
      return true;
    },
    maxTicksPerChunk: 4,
    budgetMs: 0,
    yieldFrame: () => Promise.resolve(),
  });
  releaseYield();
  const [r1, r2] = await Promise.all([firstPromise, secondPromise]);
  assert.equal(r1.canceled, true);
  assert.equal(r2.ok, true);
  assert.equal(r2.tick, 8);
  assert.equal(r2.usedCheckpointLevel, 2);
  assert.equal(silent, false);
  assert.equal(state.debugClockPaused, false);
  assert.equal(resyncs, 1);

  // Error inside stepOneTick restores lock cleanly
  await assert.rejects(
    () =>
      seeker.run({
        targetTick: 10,
        getCurrentTick: () => 0,
        stepOneTick: () => {
          throw new Error('boom');
        },
      }),
    /boom/
  );
  assert.equal(seeker.isSeeking(), false);
  assert.equal(silent, false);
});

const pickCheckpointedStats = (s) => ({
  enemiesSpawned: s.enemiesSpawned,
  enemiesKilled: s.enemiesKilled,
  ringsSpawned: s.ringsSpawned,
  ringsCollected: s.ringsCollected,
  barbettesDestroyed: s.barbettesDestroyed,
  gensDestroyed: s.gensDestroyed,
  bossesDefeated: s.bossesDefeated,
  bombsUsed: s.bombsUsed,
  deaths: s.deaths,
  minShield: s.minShield,
});

test('campaign 15288 ticks: bit-for-bit parity after forward/backward seek & sector jumps (replayController + replayRecorder IBR2)', async () => {
  // 1. Reference continuous linear playback (0 -> 15288) with logical BGM tracking
  const refGame = createHeadlessGame({ seed: CAMPAIGN_DATA.seed });
  const refAudio = createSilentAudioStack();
  const refOutbox = createOutboxConsumer({ audioEngine: refAudio.audio, state: refGame.state });
  const refCtrl = createReplayController({
    state: refGame.state,
    keys: refGame.keys,
    sim: refGame.sim,
    scene: refGame.scene,
    flushOutbox: () => refOutbox.flush(refGame.sim.outbox),
    flushSilentBgm: () => refOutbox.flushSilentBgm(refGame.sim.outbox),
    setSilentSeek: (a) => refAudio.audio.setSilentSeek(a),
    onAudioResync: (t) => refAudio.audio.resyncBgm(t),
    getBgmLogicalSnapshot: () => refAudio.audio.getBgmLogicalSnapshot(),
    restoreBgmLogicalSnapshot: (s, t) => refAudio.audio.restoreBgmLogicalSnapshot(s, t),
  });
  refCtrl.loadReplay(CAMPAIGN_DATA, { startTick: CAMPAIGN_DATA.totalTicks });
  const refSnapshot = {
    score: refGame.state.score,
    shield: refGame.state.shield,
    fsm: refGame.state.fsm.current,
    level: refGame.state.level,
    simTime: refGame.state.simTime,
    shipPos: refGame.kin.shipPos.toArray(),
    rng: getRngStates(refGame.state),
    runStats: pickCheckpointedStats(refGame.state.runStats),
    bgm: refAudio.audio.getBgmLogicalSnapshot(),
  };
  assert.equal(refSnapshot.score, CAMPAIGN_DATA.expected.score);
  assert.equal(refSnapshot.fsm, 'VICTORY');
  assert.equal(refCtrl.getSectorCheckpoints().length, 2);
  for (const cp of refCtrl.getSectorCheckpoints()) assert.equal(cp.bytes, 192);

  // 2. replayController: jump S3 -> forward 14000 -> backward 9000 (uses cp S3!) -> backward S2 (0 ticks!) -> forward 15288
  const g2 = createHeadlessGame({ seed: CAMPAIGN_DATA.seed });
  const a2 = createSilentAudioStack();
  const o2 = createOutboxConsumer({ audioEngine: a2.audio, state: g2.state });
  const ctrl = createReplayController({
    state: g2.state,
    keys: g2.keys,
    sim: g2.sim,
    scene: g2.scene,
    flushOutbox: () => o2.flush(g2.sim.outbox),
    flushSilentBgm: () => o2.flushSilentBgm(g2.sim.outbox),
    setSilentSeek: (a) => a2.audio.setSilentSeek(a),
    onAudioResync: (t) => a2.audio.resyncBgm(t),
    getBgmLogicalSnapshot: () => a2.audio.getBgmLogicalSnapshot(),
    restoreBgmLogicalSnapshot: (s, t) => a2.audio.restoreBgmLogicalSnapshot(s, t),
  });
  ctrl.loadReplay(CAMPAIGN_DATA);

  const s3Cold = await ctrl.seekToSector(3, {
    budgetMs: 1000,
    maxTicksPerChunk: 2000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(s3Cold.ok, true);
  assert.equal(g2.state.level, 3);
  assert.equal(ctrl.getSectorCheckpoints().length, 2);

  const fwdTarget = Math.min(14000, CAMPAIGN_DATA.totalTicks - 400);
  const fwdMid = await ctrl.seekToTick(fwdTarget, {
    budgetMs: 1000,
    maxTicksPerChunk: 2000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(fwdMid.ok, true);
  assert.equal(fwdMid.tick, fwdTarget);

  const back9k = await ctrl.seekToTick(9000, {
    budgetMs: 1000,
    maxTicksPerChunk: 2000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(back9k.ok, true);
  assert.equal(back9k.usedCheckpointLevel, 3);
  assert.ok(
    back9k.ticksSimulated < 1000,
    `expected < 1000 ticks using S3 checkpoint, got ${back9k.ticksSimulated}`
  );

  const s2Warm = await ctrl.seekToSector(2, {
    budgetMs: 1000,
    maxTicksPerChunk: 2000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(s2Warm.ok, true);
  assert.equal(s2Warm.usedCheckpointLevel, 2);
  assert.equal(s2Warm.ticksSimulated, 0);
  assert.equal(g2.state.level, 2);

  const s1Restart = await ctrl.seekToSector(1, {
    budgetMs: 1000,
    maxTicksPerChunk: 2000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(s1Restart.ok, true);
  assert.equal(s1Restart.tick, 0);
  assert.equal(g2.state.level, 1);

  // Jump straight from S1 tick 0 -> end 15288 via S3 checkpoint!
  const toEnd = await ctrl.seekToTick(CAMPAIGN_DATA.totalTicks, {
    budgetMs: 1000,
    maxTicksPerChunk: 2000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(toEnd.ok, true);
  assert.equal(toEnd.usedCheckpointLevel, 3);
  assert.deepEqual(
    {
      score: g2.state.score,
      shield: g2.state.shield,
      fsm: g2.state.fsm.current,
      level: g2.state.level,
      simTime: g2.state.simTime,
      shipPos: g2.kin.shipPos.toArray(),
      rng: getRngStates(g2.state),
      runStats: pickCheckpointedStats(g2.state.runStats),
      bgm: a2.audio.getBgmLogicalSnapshot(),
    },
    refSnapshot
  );

  // 3. replayRecorder: record IBR2 with meta.sectorCheckpoints -> export -> reload -> instant S3 jump -> bit-for-bit parity!
  const g3 = createHeadlessGame({ seed: CAMPAIGN_DATA.seed });
  const a3 = createSilentAudioStack();
  const o3 = createOutboxConsumer({ audioEngine: a3.audio, state: g3.state });
  let tickInputFn = null;
  let afterTickFn = null;
  const mockLoop = {
    setTickInputHandler: (fn) => {
      tickInputFn = fn;
    },
    setAfterPhysicsTick: (fn) => {
      afterTickFn = fn;
    },
    flushResumeClock() {},
  };
  const rec = createReplayRecorder({
    state: g3.state,
    keys: g3.keys,
    sim: g3.sim,
    rawStartMission: g3.sim.startMission,
    scene: g3.scene,
    getLoopRef: () => mockLoop,
    flushOutbox: () => o3.flush(g3.sim.outbox),
    flushSilentBgm: () => o3.flushSilentBgm(g3.sim.outbox),
    setSilentSeek: (a) => a3.audio.setSilentSeek(a),
    onAudioResync: (t) => a3.audio.resyncBgm(t),
    getBgmLogicalSnapshot: () => a3.audio.getBgmLogicalSnapshot(),
    restoreBgmLogicalSnapshot: (s, t) => a3.audio.restoreBgmLogicalSnapshot(s, t),
  });
  assert.equal((await rec.seekToTick(10)).ok, false);
  assert.equal((await rec.seekToSector(2)).ok, false);

  rec.startRecording({ driveFromReplayData: CAMPAIGN_DATA, fixedVisualStep: true });
  for (let t = 0; t < CAMPAIGN_DATA.totalTicks; t++) {
    if (t > 0) g3.scene.updateMatrixWorld(true);
    tickInputFn();
    g3.sim.savePrevState();
    g3.sim.stepPhysics(1 / 60);
    o3.flushSilentBgm(g3.sim.outbox);
    afterTickFn();
  }
  const recordedFinal = {
    score: g3.state.score,
    shield: g3.state.shield,
    fsm: g3.state.fsm.current,
    level: g3.state.level,
    simTime: g3.state.simTime,
    shipPos: g3.kin.shipPos.toArray(),
    rng: getRngStates(g3.state),
    runStats: pickCheckpointedStats(g3.state.runStats),
    bgm: a3.audio.getBgmLogicalSnapshot(),
  };
  const ibr2Raw = rec.exportBinary();
  assert.equal(rec.getSectorCheckpoints().length, 2);

  // Reload from binary into fresh replayRecorder -> checkpoints immediately hydrated at tick 0!
  rec.startReplay(ibr2Raw);
  assert.equal(rec.getSectorCheckpoints().length, 2);
  g3.state.bestCombo = 4;
  g3.state.runStats.deflects = 3;
  g3.state.runStats.damageTaken = 45;
  g3.state.runStats.comboBonusPts = 900;
  g3.state.runStats.deflectBonusPts = 450;
  g3.state.runStats.noHitBonusPts = 2000;
  g3.state.runStats.unusedBombBonusPts = 1000;
  const recS3 = await rec.seekToSector(3, {
    budgetMs: 1000,
    maxTicksPerChunk: 2000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(recS3.ok, true);
  assert.equal(recS3.usedCheckpointLevel, 3);
  assert.equal(recS3.ticksSimulated, 0);
  assert.equal(g3.state.bestCombo, 1, 'Checkpoint restore must reset bestCombo deterministically (no stale leak)');
  assert.equal(g3.state.checkpointPartialStats, true, 'Checkpoint restore must flag partial cumulative stats');
  for (const key of [
    'deflects',
    'damageTaken',
    'comboBonusPts',
    'deflectBonusPts',
    'noHitBonusPts',
    'unusedBombBonusPts',
  ]) {
    assert.equal(g3.state.runStats[key], 0, `Checkpoint restore must reset non-checkpointed runStats.${key}`);
  }

  const recEnd = await rec.seekToTick(CAMPAIGN_DATA.totalTicks, {
    budgetMs: 1000,
    maxTicksPerChunk: 2000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(recEnd.ok, true);
  assert.deepEqual(
    {
      score: g3.state.score,
      shield: g3.state.shield,
      fsm: g3.state.fsm.current,
      level: g3.state.level,
      simTime: g3.state.simTime,
      shipPos: g3.kin.shipPos.toArray(),
      rng: getRngStates(g3.state),
      runStats: pickCheckpointedStats(g3.state.runStats),
      bgm: a3.audio.getBgmLogicalSnapshot(),
    },
    recordedFinal
  );

  // Seek backward from replay_done into S2 (restores cp S2 + resumes replay mode)
  const recBackS2 = await rec.seekToTick(4500, {
    budgetMs: 1000,
    maxTicksPerChunk: 2000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(recBackS2.ok, true);
  assert.equal(recBackS2.usedCheckpointLevel, 2);
  assert.equal(rec.getStatus().mode, 'replay');

  // Direct capture/restore of damaged airframe on S1 STAGE_INTRO
  g3.sim.startMission({ startLevel: 1 });
  g3.sim.damageShipPart('wing_tip_l', 999, 'terrain');
  assert.equal(g3.state.shipDamage.parts.wing_tip_l.detached, true);
  const cpDamaged = g3.sim.captureSectorCheckpoint({ tick: 5, replayPrevLock: false });
  g3.sim.repairShipParts(4, 100);
  assert.equal(g3.state.shipDamage.parts.wing_tip_l.detached, false);
  const resDamaged = g3.sim.restoreSectorCheckpoint(cpDamaged);
  assert.equal(resDamaged.level, 1);
  assert.equal(g3.state.shipDamage.parts.wing_tip_l.detached, true);
});

test('replayBar: timeline scrubber, S1/S2/S3 sector jumps, and IBR2 export/import UI', async () => {
  assert.equal(formatReplayTime(0), '00:00');
  assert.equal(formatReplayTime(15288), '04:14');

  const doc = makeMockDocument();
  const state = { userPaused: false, debugClockPaused: false, debugSpeedMul: 1 };
  const audio = {
    init() {},
    silenceEngine() {},
    setPauseDuck() {},
    setSimSpeed() {},
    getBgmState: () => ({
      trackKey: 'level2',
      songTimeSec: 12.5,
      audioCtxState: 'running',
      audioCtxSongTimeSec: 12.5,
      driftMs: 1,
      speedMul: 1,
      fastForwardMuted: false,
      resyncCount: 1,
    }),
  };

  const calls = { seekTicks: [], seekSectors: [], exported: 0, imported: [] };
  const timelineState = {
    tick: 4100,
    totalTicks: 15288,
    level: 2,
    startLevel: 1,
    maxLevel: 3,
    seeking: false,
    canExportIbr2: true,
    checkpoints: [{ level: 2, tick: 3935, bytes: 192 }],
  };
  const controller = {
    getTimelineState: () => timelineState,
    seekToTick: async (t) => {
      calls.seekTicks.push(t);
    },
    seekToSector: async (lvl) => {
      calls.seekSectors.push(lvl);
    },
    exportIbr2: async () => {
      calls.exported++;
      return { bytes: new Uint8Array([1, 2, 3]), filename: 'test.ibr2' };
    },
    importIbr2: async (bytes) => {
      calls.imported.push(bytes.byteLength);
    },
  };

  const bar = createReplayBar({ state, audio, controller, doc });
  const byId = (id) => doc.created.find((e) => e.id === id);

  assert.equal(byId('replay-time-label').textContent, '01:08');
  assert.equal(byId('replay-time-total').textContent, '04:14');
  assert.equal(byId('replay-scrubber').value, '4100');
  assert.equal(byId('replay-btn-export').style.display, 'inline-flex');

  // Sector jump button
  byId('replay-btn-s3').click();
  assert.deepEqual(calls.seekSectors, [3]);

  // Scrubber preview drag + release commit
  const scrubber = byId('replay-scrubber');
  scrubber.value = '9000';
  scrubber.trigger('input');
  assert.equal(byId('replay-time-label').textContent, '02:30');
  assert.equal(byId('replay-time-total').textContent, '04:14');
  scrubber.trigger('change');
  assert.deepEqual(calls.seekTicks, [9000]);

  // Seeking status prefix
  timelineState.seeking = true;
  bar.syncControls();
  assert.ok(byId('replay-time-label').textContent.startsWith('SEEK '));
  timelineState.seeking = false;

  // Export button
  byId('replay-btn-export').click();
  await Promise.resolve();
  assert.equal(calls.exported, 1);

  // Import file input
  const fileInput = byId('replay-file-import');
  byId('replay-btn-import').click();
  assert.equal(fileInput.clicked, 1);
  fileInput.files = [{ arrayBuffer: async () => new Uint8Array([10, 20, 30, 40]).buffer }];
  fileInput.trigger('change');
  await flushMicrotasks();
  assert.deepEqual(calls.imported, [4]);

  bar.dispose();
});

test('Lot B (P3): replayController seek uses boss-only syncActiveBossMatrices instead of per-tick scene.updateMatrixWorld', async () => {
  const g = createHeadlessGame({ seed: CAMPAIGN_DATA.seed });
  let sceneMatrixCalls = 0;
  const origSceneUpdate = g.scene.updateMatrixWorld.bind(g.scene);
  g.scene.updateMatrixWorld = (force) => {
    sceneMatrixCalls++;
    return origSceneUpdate(force);
  };
  let bossSyncCalls = 0;
  const origBossSync = g.sim.syncActiveBossMatrices;
  g.sim.syncActiveBossMatrices = () => {
    bossSyncCalls++;
    return origBossSync();
  };

  const a = createSilentAudioStack();
  const o = createOutboxConsumer({ audioEngine: a.audio, state: g.state });
  const ctrl = createReplayController({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    scene: g.scene,
    flushOutbox: () => o.flush(g.sim.outbox),
    flushSilentBgm: () => o.flushSilentBgm(g.sim.outbox),
    setSilentSeek: (v) => a.audio.setSilentSeek(v),
    onAudioResync: (t) => a.audio.resyncBgm(t),
    getBgmLogicalSnapshot: () => a.audio.getBgmLogicalSnapshot(),
    restoreBgmLogicalSnapshot: (s, t) => a.audio.restoreBgmLogicalSnapshot(s, t),
  });
  ctrl.loadReplay(CAMPAIGN_DATA);
  sceneMatrixCalls = 0;
  bossSyncCalls = 0;

  const res = await ctrl.seekToTick(600, {
    budgetMs: 2000,
    maxTicksPerChunk: 2000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(res.ok, true);
  assert.equal(res.ticksSimulated, 600);
  assert.ok(
    sceneMatrixCalls <= 3,
    `seekToTick(600) must only update full scene at boundaries, got ${sceneMatrixCalls} calls`
  );
  assert.ok(bossSyncCalls >= 599, `seekToTick(600) must route per-tick sync via sim.syncActiveBossMatrices`);

  // Fallback path: mock sim without syncActiveBossMatrices still falls back to scene.updateMatrixWorld(true)
  let fallbackSceneCalls = 0;
  let beforeStepCb = null;
  const mockCtrl = createReplayController({
    state: { fsm: { current: 'CORRIDOR_PLAY' }, simTime: 0, autoFire: false, level: 1 },
    keys: {},
    sim: {
      outbox: { clear() {} },
      startMission() {},
      savePrevState() {},
      stepPhysics() {},
    },
    scene: {
      updateMatrixWorld() {
        fallbackSceneCalls++;
      },
    },
    setBeforePhysicsStep: (fn) => {
      beforeStepCb = fn;
    },
    flushOutbox() {},
    flushSilentBgm() {},
  });
  mockCtrl.loadReplay(CAMPAIGN_DATA);
  fallbackSceneCalls = 0;
  beforeStepCb();
  beforeStepCb();
  assert.equal(fallbackSceneCalls, 1, 'mock sim without syncActiveBossMatrices must fall back to scene update');
});
