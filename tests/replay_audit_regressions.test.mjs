import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import * as THREE from 'three';

import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';
import { readIbr2FileSync } from '../scripts/lib/read_ibr2.mjs';
import { createAltitudeFrame, syncAltitudeFrame } from '../src/core/altitudeContract.js';
import { GAME_STATE, getStateCaps } from '../src/core/gameFsm.js';
import { SIM_EVENT, createOutbox } from '../src/core/outbox.js';
import { installDeterministicRng } from '../src/core/rng.js';
import { SESSION_STATE, createSessionFsm, forceSessionState, getSessionCaps } from '../src/core/sessionFsm.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createPhotoController } from '../src/gameplay/photoMode.js';
import { createSimulation } from '../src/gameplay/physics.js';
import { createGameState } from '../src/gameplay/state.js';
import { applyInterpolatedTransforms } from '../src/graphics/GraphicEngine.js';
import { SHIP_HITBOX_PARTS } from '../src/physics/entityHitboxes.js';
import { BGM_SEQUENCER_METHODS } from '../src/audio/bgmSequencer.js';
import { BGM_TIMING_META } from '../src/audio/bgmRegistry.js';
import { createAudioEngine } from '../src/audio/AudioEngine.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';
import { createReplayRecorder } from '../src/app/replayRecorder.js';
import { createReplayBarAdapter } from '../src/app/replaySession.js';
import { bindInputHandlers } from '../src/input/keyboardMouse.js';
import { CINEMA_MODE, createReplayBar } from '../src/ui/replayBar.js';

const campaign = readIbr2FileSync(path.resolve('replays/campaign.ibr2'));
const sector1 = readIbr2FileSync(path.resolve('replays/sector1.ibr2'));

function dummyTex() {
  const t = new THREE.DataTexture(new Uint8Array(16 * 4).fill(200), 4, 4);
  t.needsUpdate = true;
  return t;
}

function matProxy() {
  const c = new Map();
  return new Proxy(
    {},
    {
      get(_t, k) {
        if (typeof k !== 'string') return undefined;
        if (!c.has(k)) c.set(k, new THREE.MeshBasicMaterial({ name: k }));
        return c.get(k);
      },
    }
  );
}

function createDeferredBootGame(seed) {
  const { state, kin, keys } = createGameState();
  installDeterministicRng(state, seed);
  const scene = new THREE.Scene();
  const dynamicGroup = new THREE.Group();
  scene.add(dynamicGroup);
  const mats = matProxy();
  const textures = { venomMap: dummyTex(), armorMap: dummyTex() };
  const arwing = createArwingRig({ arwingWhiteMap: dummyTex(), arwingBlueMap: dummyTex() });
  arwing.hitboxParts = SHIP_HITBOX_PARTS;
  scene.add(arwing.shipRoot);
  const boss = createIronBastionBoss(mats);
  const canyonBoss = createCanyonGoliathBoss(mats);
  const boaBoss = createAmazonBoaBoss(mats);
  scene.add(boss.root, canyonBoss.root, boaBoss.root);

  const sceneryList = spawnCorridorScenery(dynamicGroup, mats);
  const canyonSceneryList = [];
  const jungleSceneryList = [];
  const arenas = createWorldArenas(dynamicGroup, textures, { deferSectors: true });
  const camera = new THREE.PerspectiveCamera(61.9, 16 / 9, 0.3, 620);
  const orbitControls = { enabled: false, target: new THREE.Vector3(), update() {} };

  const hydrated = { 2: false, 3: false };
  const copyProps = (dst, src) => {
    for (const k of [
      'instancedMeshes',
      'shadowBatches',
      'syncInstances',
      'getLodStats',
      'bossBackdrop',
      'gorgeBackdrop',
      'waterfallRig',
    ]) {
      if (src[k]) dst[k] = src[k];
    }
  };
  function hydrateSector(lvl) {
    if (lvl === 2 && !hydrated[2]) {
      hydrated[2] = true;
      const built = spawnCanyonScenery(dynamicGroup, mats);
      for (const item of built) canyonSceneryList.push(item);
      copyProps(canyonSceneryList, built);
      arenas.hydrateSectorPools?.(2);
    }
    if (lvl === 3 && !hydrated[3]) {
      hydrated[3] = true;
      const built = spawnJungleScenery(dynamicGroup, mats);
      for (const item of built) jungleSceneryList.push(item);
      copyProps(jungleSceneryList, built);
      arenas.hydrateSectorPools?.(3);
    }
  }

  const sessionFsm = createSessionFsm({ state, initial: SESSION_STATE.TITLE_IDLE });
  const sim = createSimulation({
    state,
    kin,
    keys,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    arenas,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    onEnsureSectorHydrated: (lvl) => {
      if (lvl >= 2) hydrateSector(lvl);
    },
    camera,
    orbitControls,
  });

  return {
    scene,
    state,
    kin,
    keys,
    sim,
    sessionFsm,
    arenas,
    camera,
    orbitControls,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    hydrated,
  };
}

test('P0-1 & P0-4: deferSectors boot advances S1->S2->S3 without fake VICTORY and rewinds S3 with zero scenery Z drift', async () => {
  const g = createDeferredBootGame(campaign.seed);
  const rec = createReplayRecorder({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    rawStartMission: g.sim.startMission,
    scene: g.scene,
    sessionFsm: g.sessionFsm,
  });
  rec.startReplay({ ...campaign, meta: { ...(campaign.meta || {}), sectorCheckpoints: null } });
  await rec.seekToTick(campaign.totalTicks, {
    useCheckpoints: false,
    budgetMs: 10000,
    maxTicksPerChunk: 50000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(g.state.level, 3, 'Must advance through S1->S2->S3 under deferSectors=true');
  assert.equal(g.hydrated[2], true);
  assert.equal(g.hydrated[3], true);
  assert.equal(g.state.fsm.current, 'VICTORY');
  assert.ok(
    g.jungleSceneryList.every((s) => s.basePos),
    'Every hydrated scenery slot must own immutable basePos'
  );

  // Re-run with checkpoints enabled so S2/S3 checkpoints are captured under deferSectors=true
  rec.startReplay(campaign);
  await rec.seekToTick(campaign.totalTicks, {
    useCheckpoints: true,
    budgetMs: 10000,
    maxTicksPerChunk: 50000,
    yieldFrame: () => Promise.resolve(),
  });

  const refTick = 9000;
  await rec.seekToTick(refTick, {
    useCheckpoints: false,
    budgetMs: 10000,
    maxTicksPerChunk: 50000,
    yieldFrame: () => Promise.resolve(),
  });
  const noCp = {
    score: g.state.score,
    shield: g.state.shield,
    shipPos: g.kin.shipPos.toArray(),
    s0z: g.jungleSceneryList[0].currPos.z,
  };

  await rec.seekToTick(campaign.totalTicks, {
    useCheckpoints: true,
    budgetMs: 10000,
    maxTicksPerChunk: 50000,
    yieldFrame: () => Promise.resolve(),
  });
  await rec.seekToTick(refTick, {
    useCheckpoints: true,
    budgetMs: 10000,
    maxTicksPerChunk: 50000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.ok(Math.abs(g.jungleSceneryList[0].currPos.z - noCp.s0z) < 1e-6);
  assert.equal(g.state.score, noCp.score);
  assert.equal(g.state.shield, noCp.shield);
  assert.deepEqual(g.kin.shipPos.toArray(), noCp.shipPos);
});

test('P0-2: chunked yield inside S3 BOSS_REVEAL restores boaBoss.root.position and matches combat parity', async () => {
  const g = createHeadlessGame({ seed: campaign.seed });
  const sf = createSessionFsm({ state: g.state });
  const altFrame = createAltitudeFrame();
  const rec = createReplayRecorder({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    rawStartMission: g.sim.startMission,
    scene: g.scene,
    sessionFsm: sf,
  });
  rec.startReplay(campaign);
  await rec.seekToTick(campaign.totalTicks - 10, {
    budgetMs: 10000,
    maxTicksPerChunk: 50000,
    yieldFrame: () => Promise.resolve(),
  });
  const clean = {
    fsm: g.state.fsm.current,
    score: g.state.score,
    shield: g.state.shield,
    boaRootPos: g.boaBoss.root.position.toArray(),
  };

  await rec.seekToTick(campaign.totalTicks, {
    budgetMs: 10000,
    maxTicksPerChunk: 50000,
    yieldFrame: () => Promise.resolve(),
  });
  await rec.seekToTick(campaign.totalTicks - 10, {
    useCheckpoints: true,
    budgetMs: 10000,
    maxTicksPerChunk: 3050,
    yieldFrame: async () => {
      syncAltitudeFrame(altFrame, g.state, g.jungleSceneryList, 0.5);
      applyInterpolatedTransforms({
        alpha: 0.5,
        liveTime: g.state.simTime,
        renderDt: 1 / 60,
        state: g.state,
        altitudeFrame: altFrame,
        kin: g.kin,
        arwing: g.arwing,
        boss: g.boss,
        canyonBoss: g.canyonBoss,
        boaBoss: g.boaBoss,
        camera: g.camera,
        renderCamera: g.camera,
        orbitControls: g.orbitControls,
        sceneryList: g.sceneryList,
        canyonSceneryList: g.canyonSceneryList,
        jungleSceneryList: g.jungleSceneryList,
        speedLines: g.speedLines,
        arenas: g.arenas,
      });
    },
  });
  assert.deepEqual(g.boaBoss.root.position.toArray(), [0, 0, -60]);
  assert.equal(g.state.shield, 38);
  assert.equal(g.state.fsm.current, 'BOSS_DEFEATED');
  assert.deepEqual(
    {
      fsm: g.state.fsm.current,
      score: g.state.score,
      shield: g.state.shield,
      boaRootPos: g.boaBoss.root.position.toArray(),
    },
    clean
  );
});

test('P0-3: REPLAY_ENDED step -1f and Photo -1f never deadlock debugClockPaused on Play', async () => {
  const g = createHeadlessGame({ seed: sector1.seed });
  const sf = createSessionFsm({ state: g.state });
  const rec = createReplayRecorder({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    rawStartMission: g.sim.startMission,
    scene: g.scene,
    sessionFsm: sf,
  });
  const orbitControls = { enabled: false, target: new THREE.Vector3(), update() {} };
  const photo = createPhotoController({
    state: g.state,
    kin: g.kin,
    fsm: g.sim.fsm,
    sessionFsm: sf,
    arwing: g.arwing,
    boss: g.boss,
    canyonBoss: g.canyonBoss,
    boaBoss: g.boaBoss,
    enemies: g.arenas.allEnemySlots,
    sceneryList: g.sceneryList,
    canyonSceneryList: g.canyonSceneryList,
    jungleSceneryList: g.jungleSceneryList,
    camera: g.camera,
    orbitControls,
  });
  const adapter = createReplayBarAdapter({
    initialKind: 'ibr2',
    replay: null,
    replayRecorder: rec,
    state: g.state,
    sessionFsm: sf,
    photo,
    sim: g.sim,
  });
  rec.startReplay(sector1);
  await rec.seekToTick(sector1.totalTicks, {
    budgetMs: 10000,
    maxTicksPerChunk: 50000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(sf.getState(), SESSION_STATE.REPLAY_ENDED);
  assert.equal(g.state.debugClockPaused, true);

  await adapter.seekToTick(sector1.totalTicks - 1, {
    keepPaused: true,
    budgetMs: 10000,
    maxTicksPerChunk: 50000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(g.state.debugClockPaused, false);
  adapter.setPaused(false);
  const isFrozen = () =>
    Boolean(
      getSessionCaps(g.state.session.current).simClock === 'FROZEN' ||
      getStateCaps(g.state.fsm.current).simFrozen ||
      g.state.debugClockPaused ||
      g.state.userPaused
    );
  assert.equal(isFrozen(), false);

  await rec.seekToTick(sector1.totalTicks, {
    budgetMs: 10000,
    maxTicksPerChunk: 50000,
    yieldFrame: () => Promise.resolve(),
  });
  photo.togglePhotoMode();
  await adapter.stepPhotoFrame(-1);
  photo.exitPhotoMode({ restoreCamera: true, flushResume: true, syncSession: true });
  adapter.setPaused(false);
  assert.equal(g.state.debugClockPaused, false);
  assert.equal(isFrozen(), false);
});

test('P0-5: setupSectorScene updates state.checkpoint so retrySector stays in S2/S3', () => {
  const g = createHeadlessGame({ seed: 42 });
  g.sim.startMission({ startLevel: 1 });
  g.state.score = 12345;
  g.state.weaponTier = 3;
  g.state.bombs = 1;
  g.sim.enterSector(2);
  assert.deepEqual(g.state.checkpoint, { level: 2, score: 12345, weaponTier: 3, bombs: 1 });
  g.sim.retrySector();
  assert.equal(g.state.level, 2);
  assert.equal(g.state.score, 12345);
  assert.equal(g.state.weaponTier, 3);
  assert.equal(g.state.bombs, 1);
  // F1 regression: 2nd+ consecutive retry in same sector must still preserve checkpoint score/tier/bombs
  g.state.score = 99999;
  g.state.weaponTier = 2;
  g.state.bombs = 0;
  g.sim.retrySector();
  assert.equal(g.state.level, 2);
  assert.equal(g.state.score, 12345);
  assert.equal(g.state.weaponTier, 3);
  assert.equal(g.state.bombs, 1);

  g.state.score = 33000;
  g.sim.enterSector(3);
  assert.equal(g.state.checkpoint.level, 3);
  assert.equal(g.state.checkpoint.score, 33000);
  g.sim.retrySector();
  assert.equal(g.state.level, 3);
  assert.equal(g.state.score, 33000);
});

test('P1-1: pauseRecordingAtMissionEnd freezes dead ticks and noteRetrySector resumes recording', () => {
  const g = createHeadlessGame({ seed: 99 });
  let tickIn = null;
  let tickAfter = null;
  const rec = createReplayRecorder({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    rawStartMission: g.sim.startMission,
    scene: g.scene,
    getLoopRef: () => ({
      setTickInputHandler: (f) => (tickIn = f),
      setAfterPhysicsTick: (f) => (tickAfter = f),
      flushResumeClock: () => {},
    }),
  });
  rec.startRecording({ seed: 99, startLevel: 1 });
  for (let i = 0; i < 5; i++) {
    tickIn();
    tickAfter();
  }
  assert.equal(rec.getRecordedTicks(), 5);
  rec.pauseRecordingAtMissionEnd();
  assert.equal(rec.isRecording(), false, 'Frozen record_ended must not report active isRecording()');
  assert.equal(rec.getStatus().mode, 'record_ended');
  for (let i = 0; i < 10; i++) {
    tickIn();
    tickAfter();
  }
  assert.equal(rec.getRecordedTicks(), 5, 'No dead ticks recorded after mission end');
  rec.noteRetrySector();
  assert.equal(rec.isRecording(), true);
  tickIn();
  tickAfter();
  assert.equal(rec.getRecordedTicks(), 6, 'Recording resumes after retrySector');
  rec.clearRecordedStore();
  assert.equal(rec.getRecordedTicks(), 0);
});

test('P1-2: outboxConsumer suppresses endScreen.show and hideMissionHud in replay mode', () => {
  const calls = [];
  const consumer = createOutboxConsumer({
    isReplayMode: () => true,
    uiScreens: {
      endScreen: { show: () => calls.push('endScreen.show'), hide: () => {} },
      sectorBanner: { hideMissionHud: () => calls.push('hideMissionHud'), showMissionHud: () => {} },
    },
    onMissionEnd: () => calls.push('onMissionEnd'),
  });
  const ob = createOutbox(8);
  ob.emit(SIM_EVENT.MISSION_UI_END, 1, 0, 1000, 3);
  consumer.flush(ob);
  assert.deepEqual(calls, ['onMissionEnd']);
});

test('P2-1..4: Loop A-B scrub hold, BGM mute guard, Escape cancelSeek, and Pure Cinema wake on end', async () => {
  // Loop A-B scrub hold
  const st = {
    level: 1,
    session: { current: SESSION_STATE.REPLAY_PLAY },
    debugClockPaused: false,
    userPaused: false,
  };
  let curTick = 120;
  const mockRec = {
    getStatus: () => ({
      tick: curTick,
      totalTicks: 600,
      startLevel: 1,
      seeking: false,
      ended: false,
      checkpoints: [],
    }),
    seekToTick: async (t) => {
      curTick = t;
      return { ok: true };
    },
    cancelSeek: () => true,
  };
  const adapter = createReplayBarAdapter({
    initialKind: 'ibr2',
    replay: null,
    replayRecorder: mockRec,
    state: st,
    sessionFsm: createSessionFsm({ state: st, initial: SESSION_STATE.REPLAY_PLAY }),
  });
  adapter.setLoopA(60);
  adapter.setLoopB(240);
  adapter.setScrubbing(true);
  curTick = 300;
  assert.equal(adapter.checkLoopPlayback(), false, 'Loop must not jump while scrubbing');
  adapter.setScrubbing(false);
  await adapter.seekToTick(320);
  assert.equal(adapter.checkLoopPlayback(), false, 'Scrubbing past loopB sets loopHoldAboveB');
  curTick = 120;
  assert.equal(adapter.checkLoopPlayback(), false);
  curTick = 250;
  assert.equal(adapter.checkLoopPlayback(), true, 'Crossing loopB after returning below it resumes loop');

  // BGM restore keeps muted flag during silentSeek
  let flushedWith = null;
  const fakeBgm = {
    _bgmLogical: { trackKey: null, level: 1, isBoss: false, playing: false, trackStartSimTime: 0 },
    _silentSeek: true,
    _fastForwardMuted: false,
    _syncLogicalSongTime: () => {},
    flushBgmVoices: (opts) => (flushedWith = opts),
    ...BGM_SEQUENCER_METHODS,
  };
  fakeBgm.restoreBgmLogicalSnapshot({ trackKey: 's1', level: 1, isBoss: false, playing: true }, 5);
  assert.deepEqual(flushedWith, { keepMuted: true });

  // Escape cancels in-flight seek before falling back to exitReplay
  const escCalls = [];
  const winListeners = new Map();
  const prevWin = globalThis.window;
  globalThis.window = {
    addEventListener: (k, fn) => winListeners.set(k, fn),
    removeEventListener: (k) => winListeners.delete(k),
    location: { hash: '' },
  };
  try {
    const escState = createGameState().state;
    forceSessionState(escState, SESSION_STATE.REPLAY_SEEKING);
    const cleanup = bindInputHandlers({
      state: escState,
      keys: new Set(),
      renderer: { domElement: { addEventListener() {}, removeEventListener() {} } },
      sim: { fsm: { current: 'CORRIDOR_PLAY', dispatch: () => {} } },
      photo: { togglePhotoMode: () => {}, isActive: () => false },
      ui: {
        cancelReplaySeek: () => (escCalls.push('cancel'), true),
        exitReplay: () => escCalls.push('exit'),
      },
    });
    winListeners.get('keydown')?.({ code: 'Escape', preventDefault() {} });
    cleanup?.();
    assert.deepEqual(escCalls, ['cancel']);
  } finally {
    globalThis.window = prevWin;
  }

  // Pure Cinema wakes deck when replay ends
  const makeEl = (tag) => {
    const classes = new Set();
    const el = {
      tagName: tag.toUpperCase(),
      style: {},
      dataset: {},
      children: [],
      textContent: '',
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, f) =>
          typeof f === 'boolean'
            ? f
              ? classes.add(c)
              : classes.delete(c)
            : classes.has(c)
              ? classes.delete(c)
              : classes.add(c),
        contains: (c) => classes.has(c),
      },
      setAttribute() {},
      getAttribute() {
        return null;
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener() {},
      removeEventListener() {},
      remove() {},
      contains() {
        return false;
      },
    };
    return el;
  };
  const doc = {
    body: makeEl('body'),
    createElement: (t) => makeEl(t),
    addEventListener() {},
    removeEventListener() {},
  };
  const endState = {
    level: 1,
    session: { current: SESSION_STATE.REPLAY_PLAY },
    debugClockPaused: false,
    userPaused: false,
  };
  const bar = createReplayBar({
    state: endState,
    audio: {},
    doc,
    autoHideMs: 0,
    controller: {
      getTimelineState: () => ({
        tick: 600,
        totalTicks: 600,
        level: 1,
        startLevel: 1,
        maxLevel: 1,
        seeking: false,
        ended: endState.session.current === SESSION_STATE.REPLAY_ENDED,
        checkpoints: [],
      }),
    },
  });
  bar.setCinemaMode(CINEMA_MODE.PURE);
  assert.equal(bar.isDeckHidden(), true);
  endState.session.current = SESSION_STATE.REPLAY_ENDED;
  bar.render(performance.now() + 200);
  assert.equal(bar.isDeckHidden(), false, 'Pure Cinema deck must wake on REPLAY_ENDED');
  bar.dispose();
});

test('P0-6: lazy AudioEngine buffers logical BGM trackStartSimTime so late SoundEngine load stays 0-ULP synced', async () => {
  const audio = createAudioEngine({ bgmOrchestral: false });
  assert.equal(audio.sound, null);
  audio.processOutboxEvent({ type: SIM_EVENT.AUDIO_UPDATE_BGM, a: 1, b: 0, c: 1 }, 0);
  assert.equal(audio.getBgmState().trackKey, 'phase1');
  assert.equal(audio.getBgmState().songTimeSec, 0);

  audio.processOutboxEvent({ type: SIM_EVENT.AUDIO_UPDATE_BGM, a: 1, b: 0, c: 1 }, 0.15);
  assert.ok(Math.abs(audio.getBgmState().songTimeSec - 0.15) < 1e-12);

  await audio.ensureLoaded();
  assert.ok(audio.sound);
  assert.equal(audio.getBgmLogicalSnapshot().trackStartSimTime, 0);
  assert.equal(audio.getBgmState().trackKey, 'phase1');
  assert.ok(Math.abs(audio.getBgmState().songTimeSec - 0.15) < 1e-12);

  // Verify 6-track PENDING_LOOP_DUR parity with BGM_TIMING_META & S4+ modulo parity
  for (const [lvl, boss, key] of [
    [1, 0, 'phase1'],
    [1, 1, 'boss1'],
    [2, 0, 'level2'],
    [2, 1, 'boss2'],
    [3, 0, 'level3'],
    [3, 1, 'boss3'],
    [4, 0, 'phase1'],
    [5, 0, 'level2'],
    [5, 1, 'boss2'],
    [6, 1, 'boss3'],
  ]) {
    const a2 = createAudioEngine({ bgmOrchestral: false });
    a2.processOutboxEvent({ type: SIM_EVENT.AUDIO_UPDATE_BGM, a: 1, b: boss, c: lvl }, 1.0);
    const st = a2.getBgmState();
    assert.equal(st.trackKey, key);
    assert.equal(BGM_SEQUENCER_METHODS._resolveBgmTrackKey(Boolean(boss), lvl), key);
    const m = BGM_TIMING_META[key];
    const expDur = (m.totalTicks * 60) / (m.bpm * m.ppq);
    assert.ok(Math.abs(st.loopDurSec - expDur) < 1e-12);
  }
});

test('Pass-1 Blocking #1: mid-chunk cancelSeek from REPLAY_ENDED runs cut cleanup and lands in REPLAY_PAUSED', async () => {
  const g = createHeadlessGame({ seed: sector1.seed });
  const sf = createSessionFsm({ state: g.state });
  const hooks = [];
  const rec = createReplayRecorder({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    rawStartMission: g.sim.startMission,
    scene: g.scene,
    sessionFsm: sf,
    onAudioResync: () => hooks.push('audioResync'),
    onCutSeeked: () => hooks.push('cutSeeked'),
    getLoopRef: () => ({
      setTickInputHandler() {},
      setAfterPhysicsTick() {},
      flushResumeClock: () => hooks.push('flushClock'),
    }),
  });
  rec.startReplay(sector1);
  await rec.seekToTick(sector1.totalTicks, {
    budgetMs: 10000,
    maxTicksPerChunk: 50000,
    yieldFrame: () => Promise.resolve(),
  });
  assert.equal(sf.getState(), SESSION_STATE.REPLAY_ENDED);
  hooks.length = 0;

  let canceledMidSeek = false;
  const seekPromise = rec.seekToTick(200, {
    useCheckpoints: false,
    budgetMs: 10000,
    maxTicksPerChunk: 40,
    yieldFrame: async () => {
      if (!canceledMidSeek) {
        canceledMidSeek = true;
        assert.equal(sf.getState(), SESSION_STATE.REPLAY_SEEKING);
        assert.equal(rec.cancelSeek(), true);
      }
    },
  });
  const res = await seekPromise;
  assert.equal(res.canceled, true);
  assert.equal(res.tick, 40);
  assert.equal(sf.getState(), SESSION_STATE.REPLAY_PAUSED, 'Cancel from REPLAY_ENDED must stay paused');
  assert.equal(g.state.userPaused, true);
  assert.equal(g.state.debugClockPaused, false);
  assert.deepEqual(hooks, ['audioResync', 'cutSeeked', 'flushClock']);
});

test('External review F2..F5, F8 & F10: sector-jump/photo Loop A-B hold, pre-load silenceEngine, mountReplayBar race, fogNear parity & clearLastReplay', async () => {
  const { mountReplayBarInstance, createReplayBarAdapter } = await import('../src/app/replaySession.js');
  const { resetBossRootVisuals } = await import('../src/gameplay/missionDirector.js');

  // F10: non-zero authored boss root X/Y captured before first combat spawn
  const customBoss = { root: { position: { x: 4.5, y: -2.25, z: -60 }, userData: { _ingressApplied: true } } };
  resetBossRootVisuals(customBoss);
  customBoss.root.position.x = 99;
  customBoss.root.position.y = -88;
  resetBossRootVisuals(customBoss);
  assert.equal(customBoss.root.position.x, 4.5);
  assert.equal(customBoss.root.position.y, -2.25);

  // F2: seekToSector & stepPhotoForward past loopB must set loopHoldAboveB (zero yank back to loopA)
  const st = { session: { current: SESSION_STATE.REPLAY_PLAYING }, fsm: { current: GAME_STATE.CORRIDOR_PLAY } };
  let curTick = 100;
  let loopSeeks = 0;
  const fakeRec = {
    getStatus: () => ({
      tick: curTick,
      totalTicks: 5000,
      startLevel: 1,
      ended: false,
      seeking: false,
      checkpoints: [
        { level: 2, tick: 1200 },
        { level: 3, tick: 3200 },
      ],
    }),
    seekToTick: async (t) => ((loopSeeks += 1), (curTick = t), { ok: true, tick: t }),
    seekToSector: async (lvl) => ((curTick = lvl === 3 ? 3200 : 1200), { ok: true, tick: curTick }),
  };
  let photoActive = false;
  const adp = createReplayBarAdapter({
    initialKind: 'ibr2',
    state: st,
    replayRecorder: fakeRec,
    replay: fakeRec,
    photo: {
      isActive: () => photoActive,
      exitPhotoMode() {},
      captureCameraRig: () => ({}),
      restoreCameraRig() {},
    },
    getLoopRef: () => ({
      stepDeterministicFrame: () => {
        curTick += 1;
      },
      renderCurrentFrame() {},
    }),
  });
  adp.setLoopA(600);
  adp.setLoopB(2400);
  await adp.seekToSector(3);
  assert.equal(curTick, 3200);
  assert.equal(adp.checkLoopPlayback(), false, 'Sector jump above B must hold loop until tick drops below B');
  assert.equal(loopSeeks, 0);
  curTick = 2399;
  assert.equal(adp.checkLoopPlayback(), false);
  curTick = 2400;
  assert.equal(adp.checkLoopPlayback(), true, 'Dropping below B re-arms Loop A-B');
  for (let i = 0; i < 4; i++) await Promise.resolve();
  assert.equal(loopSeeks, 1);

  // Also test stepPhotoForward crossing loopB
  curTick = 2399;
  photoActive = true;
  st.session = { current: SESSION_STATE.PHOTO_INSPECT, returnSession: SESSION_STATE.REPLAY_PLAYING };
  await adp.stepPhotoFrame(1);
  assert.equal(curTick, 2400);
  photoActive = false;
  st.session.current = SESSION_STATE.REPLAY_PLAYING;
  assert.equal(adp.checkLoopPlayback(), false, 'Photo +1f onto/above B must hold loop');

  // F3: silenceEngine() (both direct method and AUDIO_SILENCE_ENGINE outbox) before SoundEngine loads stays silent
  let resolveLoader;
  let silencedCalls = 0;
  let restoredPlaying = null;
  class FakeSound {
    restoreBgmLogicalSnapshot(snap) {
      restoredPlaying = snap.playing;
    }
    silenceEngine() {
      silencedCalls++;
    }
  }
  const lazyAudio = createAudioEngine({ bgmOrchestral: false }, null, {
    loadSoundEngine: () => new Promise((r) => (resolveLoader = r)),
  });
  lazyAudio.processOutboxEvent({ type: SIM_EVENT.AUDIO_UPDATE_BGM, a: 1, b: 0, c: 1 }, 0.5);
  await Promise.resolve();
  lazyAudio.silenceEngine();
  assert.equal(lazyAudio.getBgmState().playing, false);
  // Also cover SIM_EVENT.AUDIO_SILENCE_ENGINE via outbox before load completes
  lazyAudio.processOutboxEvent({ type: SIM_EVENT.AUDIO_UPDATE_BGM, a: 1, b: 0, c: 1 }, 0.6);
  lazyAudio.processOutboxEvent({ type: SIM_EVENT.AUDIO_SILENCE_ENGINE }, 0.7);
  assert.equal(lazyAudio.getBgmState().playing, false);
  resolveLoader({ SoundEngine: FakeSound });
  for (let i = 0; i < 4; i++) await Promise.resolve();
  assert.equal(restoredPlaying, false);
  assert.equal(silencedCalls, 1);

  // F4: concurrent mountReplayBarInstance never orphans a superseded bar
  let resolveBarA;
  let createdBars = 0;
  let disposedBars = 0;
  const refs = {};
  const ctx = {
    state: st,
    audio: {},
    settingsStore: { subscribe: () => () => {}, get: () => ({}) },
    commandBus: { dispatch() {} },
    refs,
    disposeReplayBar: () => {
      refs._barSeq = (refs._barSeq || 0) + 1;
      refs.replayBar?.dispose?.();
      refs.replayBar = null;
    },
  };
  const makeBarMod = () => ({
    createReplayBar: () => {
      createdBars++;
      return { id: createdBars, dispose: () => disposedBars++ };
    },
  });
  const pA = mountReplayBarInstance(
    ctx,
    () => new Promise((r) => (resolveBarA = r)),
    () => {},
    null,
    {}
  );
  const pB = mountReplayBarInstance(
    ctx,
    () => Promise.resolve(makeBarMod()),
    () => {},
    null,
    {}
  );
  const barB = await pB;
  resolveBarA(makeBarMod());
  const barA = await pA;
  assert.equal(createdBars, 1, 'Superseded mount A must not instantiate an orphaned replayBar');
  assert.equal(barA, barB);
  assert.equal(disposedBars, 0);

  // F5: flushSilentBgm forwards SIM_EVENT.FOG_NEAR so paused seek inside BOSS_APPROACH keeps exact fogNear
  let fogVal = 95;
  const oc = createOutboxConsumer({
    doc: null,
    isReplayMode: () => true,
    onFogNear: (v) => (fogVal = v),
  });
  const ob = { drain: (fn) => fn({ type: SIM_EVENT.FOG_NEAR, a: 71.5 }) };
  oc.flushSilentBgm(ob);
  assert.equal(fogVal, 71.5);

  // F8: clearLastReplay during record_ended preserves recorded ticks & currentRunId for Retry Sector
  const g8 = createHeadlessGame({ seed: 91 });
  let tickIn8 = null;
  let tickAfter8 = null;
  const recLoop = createReplayRecorder({
    state: g8.state,
    keys: g8.keys,
    sim: g8.sim,
    rawStartMission: g8.sim.startMission,
    scene: g8.scene,
    getLoopRef: () => ({
      setTickInputHandler: (fn) => (tickIn8 = fn),
      setAfterPhysicsTick: (fn) => (tickAfter8 = fn),
      flushResumeClock() {},
    }),
  });
  recLoop.startRecording({ seed: 91, startLevel: 1 });
  const runIdBefore = recLoop.getStatus().runId;
  for (let i = 0; i < 10; i++) {
    tickIn8();
    tickAfter8();
  }
  recLoop.pauseRecordingAtMissionEnd();
  assert.equal(recLoop.getStatus().mode, 'record_ended');
  recLoop.clearLastReplay({ storage: { removeItem() {} } });
  assert.equal(recLoop.getRecordedTicks(), 10);
  assert.equal(recLoop.getStatus().runId, runIdBefore);
});
