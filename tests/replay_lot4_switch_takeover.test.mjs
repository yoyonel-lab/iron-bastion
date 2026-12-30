import { flushMicrotasks } from './helpers/asyncWait.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { GAME_STATE, createFsmState } from '../src/core/gameFsm.js';
import { SESSION_EVENT, SESSION_STATE, createSessionFsm } from '../src/core/sessionFsm.js';
import { createCommandBus, CMD } from '../src/core/commandBus.js';
import { installDeterministicRng } from '../src/core/rng.js';
import { createOutbox, SIM_EVENT } from '../src/core/outbox.js';
import { createReplayHistoryModal } from '../src/ui/replayHistoryModal.js';
import { createUiShell } from '../src/ui/uiShell.js';
import { createSecondaryControlsGroup } from '../src/ui/replayBarControls.js';
import { createReplayBar } from '../src/ui/replayBar.js';
import { createEndScreenController } from '../src/ui/endScreen.js';
import { createPauseMenuController } from '../src/ui/pauseMenu.js';
import { computeMissionReport, formatPauseStatusChip } from '../src/ui/statusStrings.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';
import { createReplayBarAdapter, createReplaySessionActions } from '../src/app/replaySession.js';
import {
  buildReplaysModal,
  createReplayBarMounter,
  createTelemetryAndCloud,
  mountReplayBarAdapter,
} from '../src/app/replayWiring.js';
import { wireGameplayAndInputs, wrapSimLifecycle } from '../src/app/gameplayWiring.js';
import { createAppController } from '../src/app/appController.js';
import { createGameState } from '../src/gameplay/state.js';

function makeClassList(initial = []) {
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
}

function makeDoc(ids = []) {
  const byId = new Map();
  const docListeners = new Map();
  const makeNode = (tag, id = '') => {
    const listeners = new Map();
    const attrs = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      id,
      type: '',
      value: '',
      disabled: false,
      style: {},
      dataset: {},
      classList: makeClassList(),
      children: [],
      textContent: '',
      removed: false,
      addEventListener(type, fn) {
        const list = listeners.get(type) || [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener(type, fn) {
        listeners.set(
          type,
          (listeners.get(type) || []).filter((f) => f !== fn)
        );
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
      remove() {
        this.removed = true;
      },
      focus() {
        doc.activeElement = this;
      },
      blur() {
        if (doc.activeElement === this) doc.activeElement = null;
      },
      click() {
        for (const fn of listeners.get('click') || []) fn({ stopPropagation() {}, target: el });
      },
      trigger(type, ev = {}) {
        for (const fn of listeners.get(type) || []) fn({ target: el, preventDefault() {}, ...ev });
      },
      contains(target) {
        return target === el || this.children.some((c) => c?.contains?.(target));
      },
      querySelector() {
        return null;
      },
      querySelectorAll(sel) {
        if (sel !== 'button') return [];
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c?.tagName === 'BUTTON') out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      scrollIntoView() {},
    };
    if (id) byId.set(id, el);
    return el;
  };
  const body = makeNode('body');
  const doc = {
    body,
    activeElement: null,
    documentElement: { style: { setProperty() {} } },
    createElement: (tag) => makeNode(tag),
    createTextNode: (t) => String(t),
    getElementById: (id) => byId.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      docListeners.set(
        type,
        (docListeners.get(type) || []).filter((f) => f !== fn)
      );
    },
    makeNode,
  };
  for (const id of ids) makeNode('div', id);
  return doc;
}

function makeFakeAudio() {
  const calls = [];
  return {
    calls,
    init: () => calls.push(['init']),
    ensureAllScores: async () => calls.push(['ensureAllScores']),
    silenceEngine: () => calls.push(['silenceEngine']),
    setPauseDuck: (v) => calls.push(['setPauseDuck', v]),
    setSilentSeek: (v) => calls.push(['setSilentSeek', v]),
    setSimSpeed: (v) => calls.push(['setSimSpeed', v]),
    resyncBgm: (t) => calls.push(['resyncBgm', t]),
    processOutboxEvent: () => false,
    isMuted: () => false,
    isBgmEnabled: () => true,
    getBgmState: () => ({ audioCtxState: 'running', trackKey: 's1', songTimeSec: 5 }),
  };
}

test('createReplayHistoryModal emits onClose reason for cancel vs programmatic and skips when closed', () => {
  const doc = makeDoc([
    'my-replays-modal',
    'my-replays-list',
    'my-replays-status-chip',
    'my-replays-empty',
    'btn-my-replays-refresh',
    'btn-my-replays-import',
    'btn-my-replays-close',
  ]);
  const reasons = [];
  const modal = createReplayHistoryModal({
    doc,
    onClose: (info) => reasons.push(info.reason),
  });
  assert.equal(modal.close(), false);
  assert.deepEqual(reasons, []);

  assert.equal(modal.open(), true);
  assert.equal(modal.handleEscape(), true);
  assert.deepEqual(reasons, ['cancel']);

  modal.open();
  assert.equal(modal.close({ restoreFocus: false }), true);
  assert.deepEqual(reasons, ['cancel', 'programmatic']);

  modal.open();
  doc.getElementById('btn-my-replays-close').click();
  assert.deepEqual(reasons, ['cancel', 'programmatic', 'cancel']);
});

test('uiShell.showReplayNotice forwards to active replayBar and falls back to startScreen', () => {
  const notices = [];
  let disposed = false;
  const shell = createUiShell({
    doc: null,
    startScreen: { showReplayNotice: (t) => notices.push(['start', t]) },
  });
  shell.showReplayNotice('A');
  shell.attachReplayBar({
    isDisposed: () => disposed,
    showNotice: (t) => notices.push(['bar', t]),
  });
  shell.showReplayNotice('B');
  disposed = true;
  shell.showReplayNotice('C');
  assert.deepEqual(notices, [
    ['start', 'A'],
    ['bar', 'B'],
    ['start', 'C'],
  ]);
});

test('replayWiring inline switch pauses active replay, resumes on cancel, and stays paused on play/import', async () => {
  const state = {
    session: null,
    fsm: createFsmState(GAME_STATE.CORRIDOR_PLAY),
    userPaused: false,
    simTime: 10,
  };
  const sessionFsm = createSessionFsm({ state, initial: SESSION_STATE.REPLAY_PLAY });
  const audio = makeFakeAudio();
  const cmdBus = createCommandBus();
  const dispatched = [];
  for (const c of [CMD.REPLAY_WATCH_LAST, CMD.REPLAY_PLAY_CLOUD]) cmdBus.handle(c, (p) => dispatched.push([c, p]));

  let flushes = 0;
  let wakes = 0;
  let modalOpened = 0;
  let capturedOpts = null;
  let importOpened = 0;
  const b = {
    state,
    audio,
    sessionFsm,
    commandBus: cmdBus,
    settings: { replayCloud: true },
    settingsStore: { get: () => ({}), subscribe: () => () => {} },
    replayCloud: {
      listMyReplays: async () => ({ ok: true, replays: [], pending: [] }),
      flushOutbox: async () => ({ flushed: 0 }),
      readPendingOutboxBytes: () => new Uint8Array([1]),
      removePendingOutbox: () => {},
      deleteReplay: async () => ({ ok: true }),
    },
    keys: new Set(),
    clearInputs: () => {},
    disposeReplayBar: () => {},
    mountReplayBar: async () => {},
    sectorBanner: {},
    refs: {
      loop: { flushResumeClock: () => flushes++ },
      replayBar: { wakeDeck: () => wakes++ },
      uiShell: {
        openReplaysModal: () => modalOpened++,
        openImportPicker: () => importOpened++,
        attachReplayBar: () => {},
        syncCloudBadge: () => {},
      },
      replay: {},
    },
  };

  const modal = buildReplaysModal(b, { downloadCloudRow: async () => {} }, (opts) => {
    capturedOpts = opts;
    return { close: () => opts.onClose?.({ reason: 'programmatic' }) };
  });
  let barCfg = null;
  const mounter = createReplayBarMounter(b, async () => ({
    createReplayBar: (cfg) => {
      barCfg = cfg;
      return { wakeDeck: () => wakes++, dispose: () => {} };
    },
  }));
  const prevWindow = globalThis.window;
  globalThis.window = { document: makeDoc() };
  try {
    await mounter(() => {}, { takeover: () => ({ ok: true }) });

    // While seeking, opening My Replays is blocked
    sessionFsm.dispatch(SESSION_EVENT.BEGIN_SEEK);
    barCfg.onOpenMyReplays();
    assert.equal(modalOpened, 0);
    sessionFsm.dispatch(SESSION_EVENT.SEEK_DONE, { paused: false });

    // Opening while playing pauses and sets resume flag; cancel resumes
    barCfg.onOpenMyReplays();
    assert.equal(modalOpened, 1);
    assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_PAUSED);
    assert.equal(b._inlineReplayResume, true);
    capturedOpts.onClose({ reason: 'cancel' });
    assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_PLAY);
    assert.equal(b._inlineReplayResume, false);
    assert.equal(flushes, 1);
    assert.equal(wakes, 1);

    // Opening while already paused does NOT auto-resume on cancel
    sessionFsm.dispatch(SESSION_EVENT.PAUSE);
    barCfg.onOpenMyReplays();
    assert.equal(b._inlineReplayResume, false);
    capturedOpts.onClose({ reason: 'cancel' });
    assert.equal(sessionFsm.getState(), SESSION_STATE.REPLAY_PAUSED);

    // onPlayReplay preserves resume flag for Cloud until modal closes programmatically, clears immediately on local
    sessionFsm.dispatch(SESSION_EVENT.PLAY);
    barCfg.onOpenMyReplays();
    capturedOpts.onPlayReplay({ id: 'c1', pending: true, run_id: 'r1' });
    assert.equal(b._inlineReplayResume, true);
    assert.equal(dispatched[0][0], CMD.REPLAY_PLAY_CLOUD);
    capturedOpts.onClose({ reason: 'programmatic' });
    assert.equal(b._inlineReplayResume, false);
    sessionFsm.dispatch(SESSION_EVENT.PLAY);
    barCfg.onOpenMyReplays();
    capturedOpts.onPlayReplay({ id: 'local:last', local: true });
    assert.equal(b._inlineReplayResume, false);

    // onOpenImport clears resume flag
    b._inlineReplayResume = true;
    capturedOpts.onOpenImport();
    assert.equal(b._inlineReplayResume, false);
    assert.equal(importOpened, 1);

    // mountReplayBarAdapter passes takeover dependencies through
    await mountReplayBarAdapter(b, { getStatus: () => ({ mode: 'replay', tick: 12, totalTicks: 100 }) }, 'ibr2');
    assert.equal(typeof b.refs.replayBarAdapter.takeover, 'function');
    assert.ok(modal);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test('createReplayBarAdapter canTakeover and takeover isolate replay exit without resetting sim', async () => {
  const { state, keys } = createGameState();
  assert.equal(state.takeoverMode, false);
  state.fsm = createFsmState(GAME_STATE.CORRIDOR_PLAY);
  state.level = 2;
  state.score = 12345;
  state.simTime = 14.5;
  state.fireHeld = true;
  state.rmbHeld = true;
  state.padX = 0.8;
  state.padY = -0.4;
  state.padBoost = 1;
  state.padBrake = 0.5;
  state.tickInput.active = true;
  state.debugClockPaused = true;
  state.debugSpeedMul = 2;
  keys.add('ArrowRight');
  installDeterministicRng(state, 42);

  const sessionFsm = createSessionFsm({ state, initial: SESSION_STATE.REPLAY_PLAY });
  const audio = makeFakeAudio();
  const events = [];
  let tlState = { tick: 321, totalTicks: 900, seeking: false, ended: false, mode: 'replay' };
  const replay = {
    isActive: () => true,
    getStatus: () => tlState,
    stopReplay: (o) => events.push(['stopReplay', o]),
  };
  const replayRecorder = {
    isReplaying: () => true,
    getStatus: () => tlState,
    stop: () => events.push(['recStop']),
  };
  const photo = {
    isActive: () => true,
    exitPhotoMode: (o) => events.push(['exitPhoto', o]),
  };
  const uiShell = {
    sectorBanner: { showMissionHud: () => events.push(['showHud']) },
    showReplayNotice: (m) => events.push(['notice', m]),
  };
  let disposed = 0;
  let flushed = 0;

  const adapter = createReplayBarAdapter({
    initialKind: 'ibr2',
    replay,
    replayRecorder,
    state,
    sessionFsm,
    photo,
    audio,
    keys,
    disposeReplayBar: () => disposed++,
    uiShell,
    getLoopRef: () => ({ flushResumeClock: () => flushed++ }),
  });

  // Blocked predicates
  tlState = { ...tlState, seeking: true };
  assert.equal(adapter.canTakeover(), false);
  assert.deepEqual(adapter.takeover(), { ok: false, reason: 'unavailable' });

  tlState = { ...tlState, seeking: false, ended: true };
  assert.equal(adapter.canTakeover(), false);

  tlState = { ...tlState, ended: false };
  state.dying = true;
  assert.equal(adapter.canTakeover(), false);
  state.dying = false;

  state.fsm.current = GAME_STATE.TITLE;
  assert.equal(adapter.canTakeover(), false);
  state.fsm.current = GAME_STATE.CORRIDOR_PLAY;

  // Successful takeover preserves sim/score/level and cleans replay state
  assert.equal(adapter.canTakeover(), true);
  const res = adapter.takeover();
  assert.deepEqual(res, { ok: true, tick: 321, level: 2, takeoverMode: true });
  assert.equal(state.takeoverMode, true);
  assert.equal(state.score, 12345);
  assert.equal(state.level, 2);
  assert.equal(state.rng, null);
  assert.equal(state.vfxRng, null);
  assert.equal(keys.size, 0);
  assert.equal(state.fireHeld, false);
  assert.equal(state.rmbHeld, false);
  assert.equal(state.padX, 0);
  assert.equal(state.padY, 0);
  assert.equal(state.padBoost, 0);
  assert.equal(state.padBrake, 0);
  assert.equal(state.tickInput.active, false);
  assert.equal(state.debugClockPaused, false);
  assert.equal(state.debugSpeedMul, 1);
  assert.equal(sessionFsm.getState(), SESSION_STATE.LIVE_PLAY);
  assert.equal(disposed, 1);
  assert.equal(flushed, 1);
  assert.ok(events.some(([k, o]) => k === 'exitPhoto' && o.restoreCamera === true));
  assert.ok(events.some(([k, o]) => k === 'stopReplay' && o.preserveSession === true));
  assert.ok(events.some(([k]) => k === 'recStop'));
  assert.ok(events.some(([k]) => k === 'showHud'));
  assert.ok(audio.calls.some(([k, v]) => k === 'resyncBgm' && v === 14.5));

  // createReplaySessionActions clears takeoverMode on launch and forwards onLoopSeekFailed
  let mountedCtrl = null;
  let clearCalls = 0;
  const actions = createReplaySessionActions({
    state,
    sessionFsm,
    audio,
    uiShell,
    keys,
    clearInputs: () => clearCalls++,
    getReplay: () => replay,
    getReplayRecorder: () => ({
      ...replayRecorder,
      replayCurrentOrLastRun: async () => (sessionFsm.dispatch(SESSION_EVENT.START_REPLAY), { ok: true }),
      readLastReplaySummary: async () => ({}),
    }),
    getAppController: () => ({ returnToMissionSelect() {} }),
    getLoopRef: () => ({ flushResumeClock() {} }),
    mountReplayBar: async (_r, ctrl) => {
      mountedCtrl = ctrl;
    },
    disposeReplayBar: () => disposed++,
  });
  await actions.watchLastReplay();
  assert.equal(state.takeoverMode, false);
  mountedCtrl.takeover();
  assert.equal(clearCalls, 1);
});

test('unranked isolation: telemetry, startMission, retrySector, onMissionEnd, returnToMissionSelect', async () => {
  const { state, keys } = createGameState();
  state.fsm = createFsmState(GAME_STATE.CORRIDOR_PLAY);
  state.level = 2;
  state.takeoverMode = true;
  const sessionFsm = createSessionFsm({ state, initial: SESSION_STATE.LIVE_PLAY });

  let beginHumanCalls = 0;
  let noteRetryCalls = 0;
  let checkpointCalls = 0;
  let saveCalls = 0;
  let uploadCalls = 0;
  let recordEndCalls = 0;

  const rec = {
    isRecording: () => true,
    isReplaying: () => false,
    getStatus: () => ({ mode: 'idle', runId: 'r-1' }),
    beginHumanRun: () => beginHumanCalls++,
    noteRetrySector: () => noteRetryCalls++,
    stop: () => {},
    snapshotRecordingCopy: () => ({ totalTicks: 900, meta: {} }),
    saveLastReplay: async () => (saveCalls++, { ok: true }),
  };

  const settingsStore = { get: () => ({ replayCloud: true }), subscribe: () => () => {} };
  const refs = {
    replayRecorder: rec,
    replay: { isActive: () => false, stopReplay: () => {} },
    touch: { isEnabled: () => false },
    gamepad: { isActive: () => false },
    replayBar: null,
    stageReadiness: { beginHold: () => {}, cancelHold: () => {} },
    telemetry: { noteRunStart: () => {}, getUploadContext: () => null },
    uiShell: {
      startScreen: { recordMissionEnd: () => recordEndCalls++ },
      syncReplayButtons: () => {},
      syncStartScreen: () => {},
      endScreen: { hide: () => {} },
      sectorBanner: {
        setTransitionVeil: () => {},
        setDamageVignette: () => {},
        hideBanner: () => {},
        showTitleScreen: () => {},
      },
      comms: { dismissComms: () => {} },
    },
  };

  // Telemetry & cloud predicate blocks active run upload/checkpoint during takeover
  const { isActiveLiveRun } = createTelemetryAndCloud({
    state,
    settings: { replayCloud: true },
    settingsStore,
    gfx: { renderer: null, postfx: null },
    audio: makeFakeAudio(),
    splash: {},
    urlParams: new URLSearchParams(),
    refs,
    getVersionInfo: () => ({}),
    telemetryMod: { createSessionTelemetry: () => ({ getUploadContext: () => null, recordFrame() {} }) },
    replayCloudMod: {
      createReplayCloudClient: () => ({
        scheduleRunUpload: async () => (uploadCalls++, { ok: true }),
        flushOutbox: async () => {},
      }),
    },
  });
  assert.equal(isActiveLiveRun(), false);

  // retrySector preserves takeoverMode without recording/checkpointing
  const sim = {
    startMission: () => {},
    retrySector: () => {},
    enterLevel2: () => {},
    enterLevel3: () => {},
    outbox: createOutbox(16),
  };
  const b = {
    sim,
    gfx: {
      hydrateDeferredEnv: () => {},
      syncBakedAoSector: () => {},
      preloadS3BiomeFeatures: async () => {},
      setExposurePulse: () => {},
      setDesaturate: () => {},
      setFogNear: () => {},
      renderer: { domElement: makeDoc().createElement('canvas') },
      staticShadows: { getStats: () => ({}), resetState: () => {} },
    },
    world: { hydrateSector: () => {}, arenas: { releaseAll: () => {} } },
    state,
    keys,
    sessionFsm,
    audio: makeFakeAudio(),
    comms: { dismissComms: () => {} },
    haptics: {},
    commandBus: createCommandBus(),
    clearInputs: () => {},
    replayCloud: { scheduleRunUpload: async () => (uploadCalls++, { ok: true }) },
    mountReplayBar: async () => {},
    disposeReplayBar: () => {},
    checkpointActiveRun: () => checkpointCalls++,
    refs,
    settings: {},
  };
  wrapSimLifecycle(b);

  sim.retrySector();
  assert.equal(state.takeoverMode, true);
  assert.equal(beginHumanCalls, 0);
  assert.equal(noteRetryCalls, 0);
  assert.equal(checkpointCalls, 0);

  // onMissionEnd suppresses save/upload/recordMissionEnd
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    innerWidth: 1280,
    innerHeight: 720,
    document: makeDoc(),
  };
  globalThis.document = globalThis.window.document;
  try {
    wireGameplayAndInputs(
      b,
      {
        uiShell: refs.uiShell,
        endScreen: { show() {}, hide() {} },
        sectorBanner: { showMissionHud() {}, hideMissionHud() {}, setTransitionVeil() {} },
        photoOverlay: { syncHint() {} },
        dbg: { refs: {}, auditVram: () => ({}) },
      },
      {
        createPhotoController: () => ({ exitPhotoMode() {}, stepKeyboardOrbit() {}, isActive: () => false }),
        createTouchControls: () => ({ isEnabled: () => false, setGamepadOverride() {} }),
        createGamepadController: () => ({ isActive: () => false, poll() {}, resetInputNotified() {} }),
      }
    );
    b.outboxConsumer.handle({ type: SIM_EVENT.MISSION_UI_END, a: 1, b: 0, c: 5000, d: 2 });
    await flushMicrotasks();
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
  assert.equal(saveCalls, 0);
  assert.equal(uploadCalls, 0);
  assert.equal(recordEndCalls, 0);

  // startMission clears takeoverMode for a genuine run
  sim.startMission({ startLevel: 1 });
  assert.equal(state.takeoverMode, false);
  assert.equal(beginHumanCalls, 1);

  // returnToMissionSelect clears takeoverMode
  state.takeoverMode = true;
  const app = createAppController({
    commandBus: createCommandBus(),
    state,
    keys,
    sim,
    world: b.world,
    audio: b.audio,
    photo: null,
    uiShell: refs.uiShell,
    sessionFsm,
    gfx: b.gfx,
  });
  app.returnToMissionSelect();
  assert.equal(state.takeoverMode, false);
});

test('HUD/Pause/EndScreen/statusStrings reflect Practice Takeover state', () => {
  assert.doesNotMatch(
    formatPauseStatusChip({ level: 1, phase: 1, simTime: 65, score: 42, takeoverMode: false }),
    /^PRACTICE · /
  );
  assert.match(
    formatPauseStatusChip({ level: 1, phase: 1, simTime: 65, score: 42, takeoverMode: true }),
    /^PRACTICE · /
  );

  const prReport = computeMissionReport({ victory: true, level: 2, score: 9000, takeoverMode: true });
  assert.equal(prReport.takeoverMode, true);
  assert.equal(prReport.eyebrow, 'PRACTICE // TAKEOVER');
  assert.equal(prReport.rank.letter, 'PR');
  assert.equal(prReport.rank.title, 'UNRANKED — PRACTICE');

  const normalReport = computeMissionReport({ victory: true, level: 2, score: 9000 });
  assert.equal(normalReport.takeoverMode, false);
  assert.equal(normalReport.eyebrow, 'MISSION COMPLETE');

  const doc = makeDoc([
    'end-screen',
    'end-report-card',
    'end-victory-body',
    'end-defeat-body',
    'end-replay-sync-status',
    'end-eyebrow',
    'end-title',
    'end-summary',
    'end-rank-badge',
    'end-rank-title',
    'end-rank-criteria',
    'pause-screen',
    'settings-drawer',
    'pause-title',
    'pause-mission-chip',
    'pause-esc-hint',
    'btn-pause-resume',
    'btn-pause-restart',
    'btn-pause-abort',
    'btn-pause-fullscreen',
    'btn-pause-abort-cancel',
    'sys-debug-hint',
  ]);
  for (const tab of ['graphics', 'controls', 'audio', 'ship', 'system']) doc.makeNode('div', `pause-tab-${tab}`);

  const endScreen = createEndScreenController({ doc, hasSavedReplay: () => false });
  endScreen.show({ victory: true, showRetry: false, report: prReport });
  assert.equal(doc.getElementById('end-report-card').classList.contains('is-takeover'), true);
  const syncEl = doc.getElementById('end-replay-sync-status');
  assert.equal(syncEl.textContent, 'UNRANKED · PRACTICE (NO CLOUD)');
  assert.equal(syncEl.classList.contains('is-warn'), true);
  assert.equal(syncEl.classList.contains('is-hidden'), false);
  assert.equal(syncEl.classList.contains('is-ok'), false);

  endScreen.show({ victory: true, showRetry: false, report: normalReport });
  assert.equal(doc.getElementById('end-report-card').classList.contains('is-takeover'), false);

  const state = {
    level: 2,
    phase: 1,
    simTime: 20,
    score: 500,
    takeoverMode: true,
    fsm: createFsmState(GAME_STATE.CORRIDOR_PLAY),
  };
  const pause = createPauseMenuController({ state, doc, win: { location: { search: '' } } });
  pause.togglePause(true);
  assert.equal(doc.getElementById('pause-title').textContent, 'PRACTICE PAUSED');
  assert.match(doc.getElementById('pause-mission-chip').textContent, /^PRACTICE · /);

  // outboxConsumer forwards takeoverMode into report
  let capturedReport = null;
  const consumer = createOutboxConsumer({
    state,
    doc: null,
    uiScreens: {
      endScreen: { show: ({ report }) => (capturedReport = report), hide() {} },
      sectorBanner: { hideMissionHud() {}, showMissionHud() {} },
    },
  });
  consumer.handle({ type: SIM_EVENT.MISSION_UI_END, a: 1, b: 0, c: 500, d: 2 });
  assert.equal(capturedReport.takeoverMode, true);
  assert.equal(capturedReport.rank.letter, 'PR');
});

test('replayBarControls 2-step takeover confirm & replayBar openMyReplays/takeover API', () => {
  const doc = makeDoc();
  let openedMyReplays = 0;
  let takeoverCalls = 0;
  const sec = createSecondaryControlsGroup(doc, {
    controller: { exportIbr2: async () => null, importIbr2: async () => {} },
    unlockAudio: () => {},
    showNotice: () => {},
    onSync: () => {},
    onOpenMyReplays: () => openedMyReplays++,
    onTakeover: () => takeoverCalls++,
  });
  assert.ok(sec.myReplaysBtn);
  assert.ok(sec.takeoverBtn);
  assert.equal(sec.getRows().length, 2);

  sec.myReplaysBtn.click();
  assert.equal(openedMyReplays, 1);

  // 1st click arms confirmation
  sec.takeoverBtn.click();
  assert.equal(takeoverCalls, 0);
  assert.equal(sec.takeoverBtn.textContent, 'CONFIRM PRACTICE?');
  assert.equal(sec.takeoverBtn.classList.contains('is-confirming'), true);
  assert.equal(sec.takeoverCancelBtn.classList.contains('is-hidden'), false);
  assert.equal(sec.takeoverHintEl.classList.contains('is-hidden'), false);

  // Cancel disarms
  sec.takeoverCancelBtn.click();
  assert.equal(sec.takeoverBtn.classList.contains('is-confirming'), false);
  assert.equal(sec.takeoverCancelBtn.classList.contains('is-hidden'), true);

  // Arm then disable via syncTakeover(false) disarms and blocks
  sec.takeoverBtn.click();
  sec.syncTakeover(false);
  assert.equal(sec.takeoverBtn.disabled, true);
  assert.equal(sec.takeoverBtn.classList.contains('is-confirming'), false);
  sec.takeoverBtn.click();
  assert.equal(takeoverCalls, 0);

  // Re-enable, arm, 2nd click triggers takeover
  sec.syncTakeover(true);
  sec.takeoverBtn.click();
  sec.takeoverBtn.click();
  assert.equal(takeoverCalls, 1);
  assert.equal(sec.takeoverBtn.classList.contains('is-confirming'), false);

  // replayBar exposes openMyReplays and takeover, notices unavailable
  const state = {
    session: { current: SESSION_STATE.REPLAY_PLAY },
    fsm: createFsmState(GAME_STATE.CORRIDOR_PLAY),
    userPaused: false,
    debugClockPaused: false,
    debugSpeedMul: 1,
  };
  let barMyReplays = 0;
  const bar = createReplayBar({
    state,
    audio: makeFakeAudio(),
    doc: makeDoc(),
    onOpenMyReplays: () => barMyReplays++,
    controller: {
      getTimelineState: () => ({ tick: 10, totalTicks: 100, level: 1, startLevel: 1, maxLevel: 1 }),
      canTakeover: () => false,
      takeover: () => ({ ok: false, reason: 'unavailable' }),
    },
  });
  assert.equal(bar.openMyReplays(), true);
  assert.equal(barMyReplays, 1);
  const res = bar.takeover();
  assert.deepEqual(res, { ok: false, reason: 'unavailable' });
  assert.equal(doc.body.classList.contains('replay-deck-open'), false);
  bar.dispose();
});

test('Pass 1 hardening: inline cloud failure rollback, openReplaysModal false rollback, endScreen cloud immunity & gamepad confirm/cancel', async () => {
  // 1. Cloud switch download failure preserves speed/audio and closes modal with cancel reason + visible notice
  const state = {
    session: { current: SESSION_STATE.REPLAY_PAUSED },
    fsm: createFsmState(GAME_STATE.CORRIDOR_PLAY),
    debugSpeedMul: 2,
    takeoverMode: false,
  };
  let duckCalls = 0;
  let closedReason = null;
  const notices = [];
  const actions = createReplaySessionActions({
    state,
    audio: {
      setPauseDuck: () => duckCalls++,
      setSilentSeek: () => {},
      setSimSpeed: () => {},
      init: () => {},
      ensureAllScores: async () => {},
    },
    uiShell: {
      isReplaysModalOpen: () => true,
      closeReplaysModal: ({ reason } = {}) => (closedReason = reason),
      showReplayNotice: (m) => notices.push(m),
      endScreen: { hide: () => {} },
    },
    getReplay: () => ({ loadCloudReplay: async () => ({ ok: true }) }),
    getReplayRecorder: () => ({ decodeReplayBytes: async (b) => b }),
    getReplayCloud: () => ({ downloadReplay: async () => ({ ok: false, error: 'denied' }) }),
    getAppController: () => null,
    getLoopRef: () => null,
    mountReplayBar: async () => {},
    disposeReplayBar: () => {},
  });
  const failRes = await actions.playCloudReplay({ id: 'deadbeef' });
  assert.equal(failRes.ok, false);
  assert.equal(duckCalls, 0, 'prepAudioAndUi must not run before cloud download succeeds');
  assert.equal(state.debugSpeedMul, 2, 'debugSpeedMul must remain untouched on failed cloud download');
  assert.equal(closedReason, 'cancel', 'failed cloud switch must close inline modal with cancel reason');
  assert.match(notices[0], /ACCESS DENIED/);

  // 2. openReplaysModal returning false rolls back pause & audio duck
  const s2 = {
    fsm: createFsmState(GAME_STATE.CORRIDOR_PLAY),
    userPaused: false,
    debugClockPaused: false,
  };
  const sf2 = createSessionFsm({ state: s2, initial: SESSION_STATE.REPLAY_PLAY });
  let duckState = false;
  let capturedOpenFn = null;
  const b2 = {
    state: s2,
    sessionFsm: sf2,
    audio: { silenceEngine: () => {}, setPauseDuck: (v) => (duckState = v) },
    settingsStore: null,
    commandBus: createCommandBus(),
    disposeReplayBar: () => {},
    refs: {
      loop: { flushResumeClock: () => {} },
      uiShell: { attachReplayBar: () => {}, openReplaysModal: async () => false },
    },
  };
  const prevWin = globalThis.window;
  globalThis.window = { document: makeDoc() };
  try {
    const mount = createReplayBarMounter(b2, async () => ({
      createReplayBar: (cfg) => ((capturedOpenFn = cfg.onOpenMyReplays), { dispose: () => {} }),
    }));
    await mount(() => {}, {});
    capturedOpenFn();
    await flushMicrotasks();
    assert.equal(sf2.getState(), SESSION_STATE.REPLAY_PLAY);
    assert.equal(duckState, false);
    assert.equal(b2._inlineReplayResume, false);
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }

  // 3. Practice victory hides nextSector & endScreen ignores late syncCloudStatus while takeover report active
  const prVictory = computeMissionReport({ victory: true, level: 1, score: 7777, takeoverMode: true });
  assert.equal(prVictory.nextSector, null);
  const endDoc = makeDoc([
    'end-screen',
    'end-report-card',
    'end-victory-body',
    'end-defeat-body',
    'end-replay-sync-status',
    'end-eyebrow',
    'end-title',
    'end-summary',
    'end-rank-badge',
    'end-rank-title',
    'end-rank-criteria',
    'end-stat-time',
    'end-stat-kills',
    'end-stat-acc',
    'end-stat-dmg',
    'end-stat-bombs',
    'end-stat-score',
    'end-bd-base-lbl',
    'end-bd-base-val',
    'end-bd-combo-lbl',
    'end-bd-combo-val',
    'end-bd-nohit-val',
    'end-bd-boss-val',
    'end-bd-total-val',
    'btn-retry-sector',
    'btn-replay',
    'btn-next-sector',
    'btn-end-watch-replay',
    'btn-end-save-ibr2',
  ]);
  const endCtrl = createEndScreenController({ doc: endDoc, hasSavedReplay: () => false });
  endCtrl.show({ victory: true, showRetry: false, report: prVictory });
  endCtrl.syncCloudStatus({ status: 'synced' });
  assert.equal(endDoc.getElementById('end-replay-sync-status').textContent, 'UNRANKED · PRACTICE (NO CLOUD)');
  endCtrl.hide();
  endCtrl.syncCloudStatus({ status: 'synced' });
  assert.equal(endDoc.getElementById('end-replay-sync-status').textContent, 'CLOUD SYNCED');

  // 4. Gamepad navigation reaches armed CONFIRM PRACTICE? & Cancel button
  const gpDoc = makeDoc();
  const gpState = {
    session: { current: SESSION_STATE.REPLAY_PLAY },
    fsm: createFsmState(GAME_STATE.CORRIDOR_PLAY),
    userPaused: false,
    debugClockPaused: false,
    debugSpeedMul: 1,
  };
  let gpTakeover = 0;
  const gpBar = createReplayBar({
    state: gpState,
    audio: makeFakeAudio(),
    doc: gpDoc,
    onTakeover: () => ((gpTakeover += 1), { ok: true }),
    controller: {
      getTimelineState: () => ({ tick: 20, totalTicks: 200, level: 1, startLevel: 1, maxLevel: 1 }),
      canTakeover: () => true,
      takeover: () => ({ ok: true }),
    },
  });
  gpBar.openSettings('main');
  const tkBtn = gpDoc.getElementById('replay-btn-takeover');
  const cancelBtn = gpDoc.getElementById('replay-btn-takeover-cancel');
  assert.equal(tkBtn.getAttribute('aria-describedby'), 'replay-takeover-hint');
  tkBtn.focus();
  gpBar.activateGamepad();
  assert.equal(tkBtn.classList.contains('is-confirming'), true);
  assert.equal(cancelBtn.classList.contains('is-hidden'), false);
  gpBar.navigateGamepad(1, 0);
  assert.equal(gpDoc.activeElement, cancelBtn);
  gpBar.activateGamepad();
  assert.equal(tkBtn.classList.contains('is-confirming'), false);
  assert.equal(gpTakeover, 0);
  gpBar.dispose();

  // 5. Rebase 98958a9 parity: takeover() stops & clears residual 'record_ended' recorder state
  const s5 = {
    fsm: createFsmState(GAME_STATE.CORRIDOR_PLAY),
    level: 1,
    simTime: 8,
    takeoverMode: false,
  };
  const sf5 = createSessionFsm({ state: s5, initial: SESSION_STATE.REPLAY_PLAY });
  let stopCount = 0;
  let clearStoreCount = 0;
  const ad5 = createReplayBarAdapter({
    initialKind: 'ibr2',
    replay: { isActive: () => false, stopReplay: () => {}, getStatus: () => ({}) },
    replayRecorder: {
      isRecording: () => false,
      isReplaying: () => false,
      getStatus: () => ({ mode: 'record_ended', tick: 60, totalTicks: 120, ended: false }),
      stop: () => stopCount++,
      clearRecordedStore: () => clearStoreCount++,
    },
    state: s5,
    sessionFsm: sf5,
    audio: makeFakeAudio(),
  });
  const tk5 = ad5.takeover();
  assert.equal(tk5.ok, true);
  assert.equal(stopCount, 1);
  assert.equal(clearStoreCount, 1);
  assert.equal(s5.takeoverMode, true);
});

test('External review fixes (M1, M2, m1, m2, m4, N3): cancel-in-flight Cloud switch, play re-entrancy, single decode, endScreen Practice hide, REPLAY_PAUSED takeover & wake notice', async () => {
  // M1: Cancel modal during in-flight cloud download aborts switch silently without touching prepAudioAndUi/loadCloudReplay
  let resolveDl;
  const dlPromise = new Promise((r) => (resolveDl = r));
  let prepCalls = 0;
  let loadCalls = 0;
  const notices = [];
  const state = {
    session: { current: SESSION_STATE.REPLAY_PAUSED },
    fsm: createFsmState(GAME_STATE.CORRIDOR_PLAY),
    debugSpeedMul: 1.5,
    takeoverMode: false,
  };
  const actions = createReplaySessionActions({
    state,
    audio: {
      init: () => prepCalls++,
      ensureAllScores: async () => {},
      setSilentSeek: () => {},
      setPauseDuck: () => {},
      setSimSpeed: () => {},
    },
    uiShell: {
      isReplaysModalOpen: () => true,
      closeReplaysModal: () => {},
      showReplayNotice: (m) => notices.push(m),
      endScreen: { hide: () => {} },
    },
    getReplay: () => ({ loadCloudReplay: async () => ((loadCalls += 1), { ok: true }) }),
    getReplayRecorder: () => ({ decodeReplayBytes: async (b) => ({ format: 'IBR2', raw: b }) }),
    getReplayCloud: () => ({ downloadReplay: () => dlPromise }),
    getAppController: () => null,
    getLoopRef: () => null,
    mountReplayBar: async () => {},
    disposeReplayBar: () => {},
  });
  const pendingPlay = actions.playCloudReplay({ id: 'slow-cloud' });
  actions.cancelPendingCloudSwitch();
  resolveDl({ ok: true, bytes: new Uint8Array([1, 2, 3]), simVersion: 1 });
  const canceledRes = await pendingPlay;
  assert.deepEqual(canceledRes, { ok: false, canceled: true });
  assert.equal(prepCalls, 0);
  assert.equal(loadCalls, 0);
  assert.equal(notices.length, 0);

  // M1 (modal re-entrancy): rapid double-click on Play button only triggers once while in-flight
  const mDoc = makeDoc([
    'my-replays-modal',
    'my-replays-list',
    'my-replays-status-chip',
    'my-replays-empty',
    'btn-my-replays-refresh',
    'btn-my-replays-import',
    'btn-my-replays-close',
  ]);
  let resolveRowPlay;
  let rowPlayCalls = 0;
  const modal = createReplayHistoryModal({
    doc: mDoc,
    listReplays: async () => ({
      ok: true,
      replays: [
        { id: 'c1', run_id: 'r1', sector_id: 1, score: 500, duration_ms: 10000, outcome: 'BOSS_DEFEATED' },
      ],
      pending: [],
    }),
    onPlayReplay: () => ((rowPlayCalls += 1), new Promise((r) => (resolveRowPlay = r))),
  });
  modal.open();
  await flushMicrotasks();
  await modal.refresh();
  const playBtn = mDoc.getElementById('my-replays-list').querySelectorAll('button')[0];
  playBtn.click();
  playBtn.click();
  assert.equal(rowPlayCalls, 1, 're-entrant Play clicks must be ignored while in-flight');
  assert.equal(playBtn.disabled, true);
  resolveRowPlay();
  await flushMicrotasks();
  assert.equal(playBtn.disabled, false);
  modal.close();

  // m2: Cloud switch decodes payload strictly ONCE via decodedOverride (no double-decode)
  let decodeCalls = 0;
  let receivedDecodedOverride = null;
  let receivedHeaderSimVer = null;
  const singleDecodeActions = createReplaySessionActions({
    state,
    audio: {
      init: () => {},
      ensureAllScores: async () => {},
      setSilentSeek: () => {},
      setPauseDuck: () => {},
      setSimSpeed: () => {},
    },
    uiShell: {
      isReplaysModalOpen: () => true,
      closeReplaysModal: () => {},
      showReplayNotice: () => {},
      endScreen: { hide: () => {} },
    },
    getReplay: () => ({
      loadCloudReplay: async (_id, o) => {
        receivedDecodedOverride = o.decodedOverride;
        receivedHeaderSimVer = o.headerSimVer;
        return { ok: true };
      },
    }),
    getReplayRecorder: () => ({
      decodeReplayBytes: async (b) => ((decodeCalls += 1), { format: 'IBR2', len: b.byteLength }),
    }),
    getReplayCloud: () => ({
      downloadReplay: async () => ({ ok: true, bytes: new Uint8Array([4, 5]), simVersion: 3 }),
    }),
    getAppController: () => null,
    getLoopRef: () => null,
    mountReplayBar: async () => {},
    disposeReplayBar: () => {},
  });
  const okCloud = await singleDecodeActions.playCloudReplay({ id: 'single-dec' });
  assert.equal(okCloud.ok, true);
  assert.equal(decodeCalls, 1, 'decodeReplayBytes must run exactly once');
  assert.deepEqual(receivedDecodedOverride, { format: 'IBR2', len: 2 });
  assert.equal(receivedHeaderSimVer, 3);

  // M2: End screen hides Watch Replay & Save .ibr2 during Practice Takeover even when a ranked local replay exists
  const endDoc = makeDoc([
    'end-screen',
    'end-report-card',
    'end-victory-body',
    'end-defeat-body',
    'end-replay-sync-status',
    'end-eyebrow',
    'end-title',
    'end-summary',
    'end-rank-badge',
    'end-rank-title',
    'end-rank-criteria',
    'end-stat-time',
    'end-stat-kills',
    'end-stat-acc',
    'end-stat-dmg',
    'end-stat-bombs',
    'end-stat-score',
    'end-bd-base-lbl',
    'end-bd-base-val',
    'end-bd-combo-lbl',
    'end-bd-combo-val',
    'end-bd-nohit-val',
    'end-bd-boss-val',
    'end-bd-total-val',
    'btn-retry-sector',
    'btn-replay',
    'btn-next-sector',
    'btn-end-watch-replay',
    'btn-end-save-ibr2',
  ]);
  const endCtrl = createEndScreenController({ doc: endDoc, hasSavedReplay: () => true });
  const prRep = computeMissionReport({ victory: true, level: 1, score: 5000, takeoverMode: true });
  endCtrl.show({ victory: true, showRetry: false, report: prRep });
  assert.equal(endDoc.getElementById('btn-end-watch-replay').classList.contains('is-hidden'), true);
  assert.equal(endDoc.getElementById('btn-end-save-ibr2').classList.contains('is-hidden'), true);
  endCtrl.syncReplayButtons(true);
  assert.equal(endDoc.getElementById('btn-end-watch-replay').classList.contains('is-hidden'), true);
  endCtrl.hide();
  endCtrl.syncReplayButtons(true);
  assert.equal(endDoc.getElementById('btn-end-watch-replay').classList.contains('is-hidden'), false);

  // m1: onOpenImport restores pause duck so canceling OS file picker never leaves BGM ducked at 30%
  const duckLog = [];
  let cancelCloudCalls = 0;
  let capturedModalOpts = null;
  const bImp = {
    state: { session: { current: SESSION_STATE.REPLAY_PAUSED } },
    audio: { setPauseDuck: (v) => duckLog.push(v) },
    replayCloud: { listMyReplays: async () => ({ ok: true, replays: [], pending: [] }) },
    commandBus: createCommandBus(),
    settings: { replayCloud: true },
    refs: { uiShell: { openImportPicker: () => {}, syncCloudBadge: () => {} } },
  };
  buildReplaysModal(
    bImp,
    { cancelPendingCloudSwitch: () => cancelCloudCalls++ },
    (opts) => ((capturedModalOpts = opts), { close: () => {}, open: () => {} })
  );
  capturedModalOpts.onOpenImport();
  assert.deepEqual(duckLog, [false]);
  capturedModalOpts.onClose({ reason: 'cancel' });
  assert.equal(cancelCloudCalls, 1);

  // m4: takeover() from REPLAY_PAUSED clears userPaused and enters LIVE_PLAY cleanly
  const sp = { fsm: createFsmState(GAME_STATE.CORRIDOR_PLAY), level: 2, simTime: 12, takeoverMode: false };
  const sfp = createSessionFsm({ state: sp, initial: SESSION_STATE.REPLAY_PAUSED });
  assert.equal(sp.userPaused, true);
  const adp = createReplayBarAdapter({
    initialKind: 'ibr2',
    replay: { isActive: () => false, stopReplay: () => {}, getStatus: () => ({}) },
    replayRecorder: {
      isRecording: () => false,
      isReplaying: () => true,
      getStatus: () => ({ mode: 'replay', tick: 720, totalTicks: 1800, ended: false }),
      stop: () => {},
    },
    state: sp,
    sessionFsm: sfp,
    audio: makeFakeAudio(),
  });
  const tkp = adp.takeover();
  assert.equal(tkp.ok, true);
  assert.equal(sfp.getState(), SESSION_STATE.LIVE_PLAY);
  assert.equal(sp.userPaused, false);
  assert.equal(sp.takeoverMode, true);

  // N3: Error notice via uiShell.showReplayNotice wakes an auto-hidden / Pure Cinema deck
  const wDoc = makeDoc();
  const wState = {
    session: { current: SESSION_STATE.REPLAY_PLAY },
    fsm: createFsmState(GAME_STATE.CORRIDOR_PLAY),
    userPaused: false,
    debugClockPaused: false,
    debugSpeedMul: 1,
  };
  const wBar = createReplayBar({
    state: wState,
    audio: makeFakeAudio(),
    doc: wDoc,
    controller: { getTimelineState: () => ({ tick: 10, totalTicks: 100, level: 1, startLevel: 1, maxLevel: 1 }) },
  });
  wBar.setCinemaMode(2);
  assert.equal(wBar.isDeckHidden(), true);
  const sh = createUiShell({ doc: wDoc });
  sh.attachReplayBar(wBar);
  sh.showReplayNotice('CLOUD REPLAY UNAVAILABLE OR ACCESS DENIED');
  assert.equal(wBar.isDeckHidden(), false);
  wBar.dispose();
});
