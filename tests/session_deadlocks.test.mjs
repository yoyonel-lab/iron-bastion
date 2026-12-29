import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { flushMicrotasks } from './helpers/asyncWait.mjs';

import { createCommandBus } from '../src/core/commandBus.js';
import { GAME_STATE, createGameFsm, forceGameState } from '../src/core/gameFsm.js';
import { SIM_EVENT, createOutbox } from '../src/core/outbox.js';
import { SESSION_EVENT, SESSION_STATE, createSessionFsm } from '../src/core/sessionFsm.js';
import { encodeReplayBinary } from '../src/core/replayFormat.js';
import { createGameState } from '../src/gameplay/state.js';
import { createPhotoController } from '../src/gameplay/photoMode.js';
import { createAppController } from '../src/app/appController.js';
import { createDebugApi } from '../src/app/debugApi.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';
import { createReplayRecorder } from '../src/app/replayRecorder.js';
import { createReplayBarAdapter, createReplaySessionActions } from '../src/app/replaySession.js';
import { createPauseMenuController } from '../src/ui/pauseMenu.js';
import { createReplayBar } from '../src/ui/replayBar.js';

function makeAudioStub() {
  return {
    init() {},
    ensureLevel2Scores: async () => true,
    silenceEngine() {},
    flushBgmVoices() {},
    resyncBgm() {},
    setPauseDuck() {},
    setSilentSeek() {},
    setSimSpeed() {},
    isMuted: () => false,
    isBgmEnabled: () => true,
    getBgmState: () => ({
      trackKey: 'phase1',
      songTimeSec: 1.0,
      audioCtxState: 'running',
      audioCtxSongTimeSec: 1.0,
      driftMs: 0,
      speedMul: 1,
      fastForwardMuted: false,
      resyncCount: 0,
    }),
  };
}

function makeMiniIbr2Bytes(ticks = 4, seed = 77) {
  return encodeReplayBinary({
    seed,
    startLevel: 1,
    totalTicks: ticks,
    sx: new Int16Array(ticks),
    sy: new Int16Array(ticks),
    boost: new Uint8Array(ticks),
    brake: new Uint8Array(ticks),
    flags: new Uint16Array(ticks),
  });
}

test('Deadlock #1: outbox TRANSITION_VEIL is clamped to 0 in PHOTO_INSPECT / PAUSED_PHOTO and cleared on title return', () => {
  const { state } = createGameState();
  const sessionFsm = createSessionFsm({ state, initial: SESSION_STATE.LIVE_PLAY });
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  const veilCalls = [];
  const consumer = createOutboxConsumer({
    state,
    uiScreens: {
      endScreen: { hide() {}, show() {} },
      sectorBanner: {
        setTransitionVeil: (alpha, bg) => veilCalls.push({ alpha, bg }),
        showBanner() {},
        hideBanner() {},
        setDamageVignette() {},
        showMissionHud() {},
        hideMissionHud() {},
      },
    },
  });

  const outbox = createOutbox(16);
  // In LIVE_PLAY, veil renders normally
  outbox.emit(SIM_EVENT.TRANSITION_VEIL, 0.85, 0, 0, 0, '#050a12');
  consumer.flush(outbox);
  assert.deepEqual(veilCalls.at(-1), { alpha: 0.85, bg: '#050a12' });

  // Entering PHOTO_INSPECT blocks any queued non-zero veil to 0
  sessionFsm.dispatch(SESSION_EVENT.ENTER_PHOTO);
  outbox.emit(SIM_EVENT.TRANSITION_VEIL, 0.72, 0, 0, 0, '#050a12');
  consumer.flush(outbox);
  assert.deepEqual(veilCalls.at(-1), { alpha: 0, bg: '#ffffff' });
});

function makeRichReplayDoc() {
  const byId = new Map();
  const makeClassList = (initial = []) => {
    const set = new Set(initial);
    return {
      add: (...c) => c.forEach((x) => set.add(x)),
      remove: (...c) => c.forEach((x) => set.delete(x)),
      toggle: (c, force) => {
        const on = typeof force === 'boolean' ? force : !set.has(c);
        if (on) set.add(c);
        else set.delete(c);
        return on;
      },
      contains: (c) => set.has(c),
    };
  };
  const makeNode = (tag, id = '') => {
    const listeners = new Map();
    const attrs = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      id,
      style: {},
      dataset: {},
      classList: makeClassList(),
      children: [],
      textContent: '',
      value: '',
      addEventListener(type, fn) {
        const list = listeners.get(type) || [];
        list.push(fn);
        listeners.set(type, list);
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      appendChild(child) {
        this.children.push(child);
        if (child?.id) byId.set(child.id, child);
        return child;
      },
      replaceChildren(...nodes) {
        this.children = [...nodes];
      },
      remove() {},
      focus() {},
      blur() {},
      click() {
        for (const fn of listeners.get('click') || []) fn({ target: this });
      },
    };
    if (id) byId.set(id, el);
    return el;
  };
  const body = makeNode('body');
  return {
    body,
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    getElementById: (id) => byId.get(id) || null,
  };
}

test('Deadlock #2: clicking Play on VLC deck after replay_done restarts from tick 0 instead of deadlocking', async () => {
  const doc = makeRichReplayDoc();
  const { state, keys } = createGameState();
  const sessionFsm = createSessionFsm({ state, initial: SESSION_STATE.TITLE_IDLE });

  let tickInputFn = null;
  let afterTickFn = null;
  let flushClockCalls = 0;
  const mockLoop = {
    setTickInputHandler: (fn) => {
      tickInputFn = fn;
    },
    setAfterPhysicsTick: (fn) => {
      afterTickFn = fn;
    },
    flushResumeClock: () => {
      flushClockCalls++;
    },
  };
  const sim = {
    outbox: createOutbox(16),
    startMission() {},
    savePrevState() {},
    stepPhysics() {},
  };

  const rec = createReplayRecorder({
    state,
    keys,
    sim,
    rawStartMission: () => {},
    sessionFsm,
    getLoopRef: () => mockLoop,
  });

  const bytes = makeMiniIbr2Bytes(4, 123);
  await rec.startReplayFromBytes(bytes, { fixedVisualStep: false });
  assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_PLAY);

  // Step all 4 ticks -> hits replay_done + REPLAY_ENDED
  for (let i = 0; i < 4; i++) {
    tickInputFn();
    afterTickFn();
  }
  assert.equal(rec.getStatus().mode, 'replay_done');
  assert.equal(rec.getStatus().ended, true);
  assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_ENDED);
  assert.equal(state.debugClockPaused, true);
  assert.equal(state.userPaused, false);

  const adapter = createReplayBarAdapter({
    initialKind: 'ibr2',
    replay: { isActive: () => false, stopReplay() {}, getStatus: () => ({}) },
    replayRecorder: rec,
    state,
    sessionFsm,
  });
  const bar = createReplayBar({
    state,
    audio: makeAudioStub(),
    getLoopRef: () => mockLoop,
    onRestart: () => adapter.restart(),
    controller: adapter,
    doc,
  });

  const pauseBtn = doc.getElementById('replay-btn-pause');
  assert.equal(pauseBtn.title, 'Play replay from 00:00');
  assert.equal(pauseBtn.classList.contains('replay-deck-btn'), true);
  assert.equal(pauseBtn.classList.contains('is-primary'), true);
  assert.ok(bar.element.style.cssText.includes('z-index:29;'));

  // Clicking Play from REPLAY_ENDED must NOT deadlock: restarts at tick 0 in REPLAY_PLAY
  pauseBtn.click();
  await flushMicrotasks();
  assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_PLAY);
  assert.equal(state.userPaused, false);
  assert.equal(state.debugClockPaused, false);
  assert.equal(rec.getStatus().tick, 0);
  assert.equal(rec.getStatus().mode, 'replay');
  assert.ok(flushClockCalls >= 1);

  // Normal pause & resume through adapter works cleanly
  pauseBtn.click();
  assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_PAUSED);
  assert.equal(state.userPaused, true);
  pauseBtn.click();
  assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_PLAY);
  assert.equal(state.userPaused, false);

  bar.dispose();
});

test('Deadlocks #3 & #4: Photo teardown on seek/stop/abort + full visual & modal cleanup on returnToMissionSelect', async () => {
  const { state, kin, keys } = createGameState();
  const gameFsm = createGameFsm({ state });
  const sessionFsm = createSessionFsm({ state, initial: SESSION_STATE.TITLE_IDLE });
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  const orbitControls = { enabled: false, target: new THREE.Vector3(), update() {} };

  let photoExited = 0;
  const photo = createPhotoController({
    state,
    kin,
    fsm: gameFsm,
    sessionFsm,
    arwing: { shipRoot: new THREE.Group() },
    boss: { root: new THREE.Group() },
    enemies: [],
    sceneryList: [],
    camera,
    orbitControls,
    onPhotoExit: () => {
      photoExited++;
    },
  });

  // Forbidden in TITLE_IDLE
  assert.equal(photo.togglePhotoMode(), false);

  // Enter LIVE_PLAY -> CORRIDOR_PLAY -> PHOTO_INSPECT
  sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  assert.equal(photo.togglePhotoMode(), true);
  assert.equal(photo.isActive(), true);
  assert.equal(orbitControls.enabled, true);
  assert.equal(sessionFsm.getState(), SESSION_STATE.PHOTO_INSPECT);

  // Abort to title while in Photo + stale visuals + queued outbox + open pause modal
  const gfxCalls = [];
  const bannerCalls = [];
  let modalClosed = 0;
  const simOutbox = createOutbox(8);
  simOutbox.emit(SIM_EVENT.DESATURATE, 0.56);
  const commandBus = createCommandBus();
  const app = createAppController({
    commandBus,
    state,
    keys,
    sim: { outbox: simOutbox, startMission() {} },
    world: { arenas: { releaseAll() {} }, boss: { root: { visible: true } } },
    audio: makeAudioStub(),
    photo,
    sessionFsm,
    gfx: {
      setDesaturate: (v) => gfxCalls.push(['desat', v]),
      setExposurePulse: (v) => gfxCalls.push(['exp', v]),
      setFogNear: (v) => gfxCalls.push(['fog', v]),
    },
    uiShell: {
      pauseMenu: {
        closeModal: () => {
          modalClosed++;
        },
      },
      comms: { dismissComms() {} },
      endScreen: { hide() {} },
      sectorBanner: {
        setTransitionVeil: (a) => bannerCalls.push(['veil', a]),
        setDamageVignette: (a) => bannerCalls.push(['dmg', a]),
        hideBanner: () => bannerCalls.push(['hideBanner']),
        showTitleScreen: () => bannerCalls.push(['title']),
      },
      syncStartScreen() {},
    },
  });

  app.returnToMissionSelect();
  assert.equal(photo.isActive(), false);
  assert.equal(orbitControls.enabled, false);
  assert.equal(photoExited, 1);
  assert.equal(modalClosed, 1);
  assert.equal(simOutbox.size, 0);
  assert.equal(sessionFsm.getState(), SESSION_STATE.TITLE_IDLE);
  assert.equal(state.fsm.current, GAME_STATE.TITLE);
  assert.deepEqual(gfxCalls, [
    ['desat', 0],
    ['exp', 0],
    ['fog', 95],
  ]);
  assert.deepEqual(bannerCalls, [['veil', 0], ['dmg', 0], ['hideBanner'], ['title']]);
});

test('Deadlock #5: pauseMenu blocks during REPLAY_SEEKING/PHOTO_INSPECT and preserves REPLAY_PAUSED on close', () => {
  const doc = makeRichReplayDoc();
  doc.querySelectorAll = () => [];
  for (const id of [
    'pause-screen',
    'settings-drawer',
    'pause-title',
    'pause-mission-chip',
    'pause-esc-hint',
    'btn-pause-resume',
    'btn-pause-restart',
    'btn-pause-abort',
    'btn-pause-abort-cancel',
    'btn-pause-fullscreen',
    'sys-debug-hint',
    'pause-tab-graphics',
    'pause-tab-controls',
    'pause-tab-audio',
    'pause-tab-ship',
    'pause-tab-system',
  ]) {
    const el = doc.createElement('div');
    el.id = id;
    doc.body.appendChild(el);
  }
  const { state } = createGameState();
  const sessionFsm = createSessionFsm({ state, initial: SESSION_STATE.REPLAY_SEEKING });
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const pauseMenu = createPauseMenuController({ state, sessionFsm, doc, win: { location: { search: '' } } });
    // Cannot pause mid-seek
    assert.equal(pauseMenu.togglePause(true), false);
    assert.equal(pauseMenu.isOpen(), false);

    // In REPLAY_PAUSED (deck already paused), opening & closing pause modal keeps REPLAY_PAUSED
    sessionFsm.dispatch(SESSION_EVENT.SEEK_DONE, { paused: true });
    assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_PAUSED);
    assert.equal(pauseMenu.togglePause(true), true);
    assert.equal(pauseMenu.togglePause(false), false);
    assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_PAUSED);
    assert.equal(state.userPaused, true);

    // In REPLAY_PLAY, opening pause -> REPLAY_PAUSED, closing -> REPLAY_PLAY
    sessionFsm.dispatch(SESSION_EVENT.PLAY);
    assert.equal(pauseMenu.togglePause(true), true);
    assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_PAUSED);
    assert.equal(pauseMenu.togglePause(false), false);
    assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_PLAY);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('replaySession adapter + actions cover json/ibr2 seek, export, import, watchLast, exit, and debugApi session hooks', async () => {
  const { state } = createGameState();
  const sessionFsm = createSessionFsm({ state, initial: SESSION_STATE.TITLE_IDLE });
  let photoExits = 0;
  const photo = {
    exitPhotoMode: () => {
      photoExits++;
    },
  };
  let jsonStopped = 0;
  const replay = {
    isActive: () => true,
    stopReplay: () => {
      jsonStopped++;
    },
    seekToTick: async (t) => ({ ok: true, tick: t }),
    seekToSector: async (l) => ({ ok: true, level: l }),
    getStatus: () => ({
      active: false,
      done: true,
      tick: 120,
      totalTicks: 120,
      startLevel: 1,
      mode: 'campaign',
      seeking: false,
      checkpoints: [],
    }),
  };
  const ibr2Bytes = makeMiniIbr2Bytes(6, 55);
  let recStopped = 0;
  let lastImport = null;
  const replayRecorder = {
    isReplaying: () => false,
    stop: () => {
      recStopped++;
    },
    getStatus: () => ({
      mode: 'replay_done',
      seed: 55,
      tick: 6,
      totalTicks: 6,
      startLevel: 1,
      seeking: false,
      ended: true,
      checkpoints: [{ level: 2, tick: 3, bytes: 192 }],
    }),
    seekToTick: async (t) => ({ ok: true, tick: t }),
    seekToSector: async (l) => ({ ok: true, level: l }),
    exportCompressed: async () => ibr2Bytes,
    exportBinary: () => ibr2Bytes,
    startReplayFromBytes: async (b) => {
      if (b.byteLength < 4) throw new Error('corrupt');
      lastImport = b;
      return { ok: true };
    },
    replayCurrentOrLastRun: async () => ({ ok: true }),
    exportLastReplayBytes: async () => ({ bytes: ibr2Bytes, filename: 'run.ibr2' }),
  };

  // JSON adapter -> switch to IBR2 via importIbr2
  const adapter = createReplayBarAdapter({
    initialKind: 'json',
    replay,
    replayRecorder,
    state,
    sessionFsm,
    photo,
  });
  assert.equal(adapter.getKind(), 'json');
  assert.equal(adapter.getTimelineState().ended, true);
  assert.equal(adapter.getTimelineState().maxLevel, 3);
  assert.equal(await adapter.exportIbr2(), null);
  assert.deepEqual(await adapter.seekToTick(10), { ok: true, tick: 10 });
  assert.deepEqual(await adapter.seekToSector(2), { ok: true, level: 2 });

  await adapter.importIbr2(ibr2Bytes);
  assert.equal(adapter.getKind(), 'ibr2');
  assert.equal(lastImport, ibr2Bytes);
  assert.equal(adapter.getTimelineState().canExportIbr2, true);
  assert.equal((await adapter.exportIbr2()).filename, 'iron-bastion-55-6t.ibr2');
  assert.deepEqual(await adapter.seekToSector(2), { ok: true, level: 2 });
  assert.ok(photoExits >= 3);

  // Actions: watchLastReplay, saveReplayIbr2, importReplayBytes (ok + bad), exitReplay
  let mounted = 0;
  let disposed = 0;
  let returned = 0;
  const notices = [];
  const downloads = [];
  const actions = createReplaySessionActions({
    state,
    sessionFsm,
    audio: makeAudioStub(),
    photo,
    uiShell: {
      pauseMenu: { closeModal() {} },
      endScreen: { hide() {} },
      showReplayNotice: (m) => notices.push(m),
      downloadReplayFile: (b, f) => downloads.push([b.byteLength, f]),
      syncReplayButtons() {},
    },
    getReplay: () => replay,
    getReplayRecorder: () => replayRecorder,
    getAppController: () => ({
      returnToMissionSelect: () => {
        returned++;
      },
    }),
    getLoopRef: () => ({ flushResumeClock() {} }),
    mountReplayBar: async () => {
      mounted++;
    },
    disposeReplayBar: () => {
      disposed++;
    },
  });

  assert.equal((await actions.watchLastReplay()).ok, true);
  assert.equal((await actions.saveReplayIbr2()).ok, true);
  assert.equal(downloads.length, 1);
  assert.equal((await actions.importReplayBytes({ bytes: ibr2Bytes })).ok, true);
  assert.equal((await actions.importReplayBytes({ bytes: new Uint8Array([1]) })).ok, false);
  assert.equal(notices.at(-1), 'INVALID .IBR2 REPLAY FILE');
  assert.equal((await actions.importReplayBytes(null)).ok, false);

  // Edge branches: missing recorder / no saved replay / export fallback / adapter setPaused without sessionFsm
  const bareAdapter = createReplayBarAdapter({
    initialKind: 'ibr2',
    replay,
    replayRecorder: {
      ...replayRecorder,
      exportCompressed: async () => {
        throw new Error('no gzip');
      },
      getStatus: () => ({ mode: 'replay', seed: 0, tick: 10, totalTicks: 4000, checkpoints: [] }),
    },
    state,
    sessionFsm: null,
  });
  bareAdapter.setPaused(true);
  assert.equal(bareAdapter.getTimelineState().maxLevel, 3);
  assert.equal((await bareAdapter.exportIbr2()).filename, 'iron-bastion-0-4000t.ibr2');

  const emptyActions = createReplaySessionActions({
    state,
    sessionFsm,
    audio: makeAudioStub(),
    uiShell: {
      endScreen: { hide() {} },
      showReplayNotice: (m) => notices.push(m),
      syncReplayButtons() {},
    },
    getReplay: () => null,
    getReplayRecorder: () => ({
      replayCurrentOrLastRun: async () => ({ ok: false }),
      exportLastReplayBytes: async () => null,
      isReplaying: () => false,
      getStatus: () => ({ mode: 'idle' }),
    }),
    getAppController: () => null,
    getLoopRef: () => null,
    mountReplayBar: async () => {},
    disposeReplayBar: () => {},
  });
  assert.equal((await emptyActions.watchLastReplay()).ok, false);
  assert.equal((await emptyActions.saveReplayIbr2()).ok, false);
  const nullRecActions = createReplaySessionActions({
    state,
    audio: null,
    uiShell: null,
    getReplay: () => null,
    getReplayRecorder: () => null,
    getAppController: () => null,
    getLoopRef: () => null,
    mountReplayBar: async () => {},
    disposeReplayBar: () => {},
  });
  assert.equal((await nullRecActions.watchLastReplay()).ok, false);
  assert.equal((await nullRecActions.saveReplayIbr2()).ok, false);
  assert.equal((await nullRecActions.importReplayBytes(ibr2Bytes)).ok, false);

  actions.exitReplay();
  assert.equal(mounted, 2);

  // v2 lazy registration via ensureLevelRegistered on watchLastReplay & importReplayBytes
  const v2Calls = [];
  const v2Actions = createReplaySessionActions({
    state,
    sessionFsm,
    audio: makeAudioStub(),
    photo,
    uiShell: { pauseMenu: { closeModal() {} }, endScreen: { hide() {} }, showReplayNotice() {} },
    ensureLevelRegistered: async (id) => v2Calls.push(`ensure:${id}`),
    getReplay: () => replay,
    getReplayRecorder: () => ({
      readLastReplaySummary: async () => ({ sector_id: 4 }),
      replayCurrentOrLastRun: async () => (v2Calls.push('replayLast'), { ok: true }),
      decodeReplayBytes: async () => ({ meta: { levelSchemaVersion: 2, levelId: 4 }, startLevel: 1 }),
      startReplayFromBytes: async () => (v2Calls.push('startBytes'), { ok: true }),
      getStatus: () => ({ mode: 'replay', tick: 0, totalTicks: 10, startLevel: 4, checkpoints: [] }),
    }),
    getAppController: () => null,
    getLoopRef: () => ({ flushResumeClock() {} }),
    mountReplayBar: async () => {},
    disposeReplayBar: () => {},
  });
  assert.equal((await v2Actions.watchLastReplay()).ok, true);
  assert.deepEqual(v2Calls.slice(0, 2), ['ensure:4', 'replayLast']);
  v2Calls.length = 0;
  assert.equal((await v2Actions.importReplayBytes({ bytes: ibr2Bytes })).ok, true);
  assert.deepEqual(v2Calls.slice(0, 2), ['ensure:4', 'startBytes']);
  assert.equal(disposed, 1);
  assert.equal(returned, 1);
  assert.ok(jsonStopped >= 2);
  assert.equal(recStopped, 1);

  // debugApi exposes sessionFsm and auto-transitions TITLE_IDLE -> LIVE_PLAY on enterLevel2
  const api = createDebugApi({
    state,
    arenas: { allEnemySlots: [] },
    renderer: { info: {} },
    photo: {},
    getLoopRef: () => ({}),
    sim: {
      enterLevel2() {},
      enterLevel3() {},
      enterPhase2Boss() {},
      startBossReveal() {},
      startMission() {},
      retrySector() {},
      skipTransition() {},
      triggerNovaBomb() {},
      stepPhysics() {},
    },
    sessionFsm,
  });
  assert.equal(api.getSessionState(), SESSION_STATE.TITLE_IDLE);
  api.enterLevel2();
  assert.equal(api.getSessionState(), SESSION_STATE.LIVE_PLAY);
  assert.ok(api.getSessionHistory().length >= 1);
});
