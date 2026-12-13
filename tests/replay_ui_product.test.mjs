import test from 'node:test';
import assert from 'node:assert/strict';

import { CMD, createCommandBus } from '../src/core/commandBus.js';
import {
  LAST_REPLAY_STORAGE_KEY,
  encodeReplayBinary,
  hasSavedLocalReplay,
  decodeReplayBinary,
} from '../src/core/replayFormat.js';
import { createGameState } from '../src/gameplay/state.js';
import { createAppController } from '../src/app/appController.js';
import { createReplayRecorder } from '../src/app/replayRecorder.js';
import { createReplayBar } from '../src/ui/replayBar.js';
import {
  clampReplayOpacity,
  clampReplaySpeed,
  formatReplaySpeedBadge,
  formatReplaySpeedReadout,
  formatReplaySpeedSummary,
} from '../src/ui/replaySettingsMenu.js';
import { createSettingsStore } from '../src/core/settingsStore.js';
import { defaultSettings } from '../src/core/settings.js';
import { bindReplayFileInput, triggerBinaryDownload } from '../src/ui/replayFileIo.js';
import { createStartScreenController } from '../src/ui/startScreen.js';
import { createEndScreenController } from '../src/ui/endScreen.js';
import { createUiShell } from '../src/ui/uiShell.js';
import { navigateStartGrid } from '../src/ui/menuNav.js';
import { computeMissionReport } from '../src/ui/statusStrings.js';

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

function makeRichDoc() {
  const byId = new Map();
  const created = [];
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
      files: [],
      clicked: 0,
      removed: false,
      addEventListener(type, fn) {
        const list = listeners.get(type) || [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type) || [];
        listeners.set(
          type,
          list.filter((f) => f !== fn)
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
        this.clicked++;
        for (const fn of listeners.get('click') || []) fn({ target: this });
      },
      trigger(type) {
        for (const fn of listeners.get(type) || []) fn({ target: this });
      },
    };
    if (id) byId.set(id, el);
    return el;
  };
  const body = makeNode('body');
  const doc = {
    body,
    activeElement: null,
    created,
    createElement(tag) {
      const el = makeNode(tag);
      created.push(el);
      return el;
    },
    createElementNS(_ns, tag) {
      const el = makeNode(tag);
      created.push(el);
      return el;
    },
    createTextNode(t) {
      return { nodeType: 3, textContent: String(t) };
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    register(id, tag = 'button', classes = []) {
      const el = makeNode(tag, id);
      el.classList = makeClassList(classes);
      return el;
    },
  };
  return doc;
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('hasSavedLocalReplay & replayFileIo handle normal, empty, and error paths safely', async () => {
  const storage = makeMemoryStorage();
  assert.equal(hasSavedLocalReplay(storage), false);
  storage.setItem(LAST_REPLAY_STORAGE_KEY, 'AQID');
  assert.equal(hasSavedLocalReplay(storage), true);
  assert.equal(
    hasSavedLocalReplay({
      getItem() {
        throw new Error('denied');
      },
    }),
    false
  );

  const doc = makeRichDoc();
  assert.equal(triggerBinaryDownload(null, new Uint8Array([1])), false);
  const ok = triggerBinaryDownload(doc, new Uint8Array([1, 2, 3]), 'run.ibr2');
  assert.equal(ok, true);
  const anchor = doc.created.find((el) => el.tagName === 'A');
  assert.equal(anchor.download, 'run.ibr2');
  assert.equal(anchor.clicked, 1);
  assert.equal(anchor.removed, true);

  const input = doc.register('file-in', 'input');
  let received = null;
  let errCount = 0;
  const unbind = bindReplayFileInput(input, {
    onBytes: (b, name) => {
      received = { len: b.byteLength, name };
    },
    onError: () => {
      errCount++;
    },
  });
  input.files = [];
  input.trigger('change');
  assert.equal(received, null);

  input.files = [{ name: 'test.ibr2', arrayBuffer: async () => new Uint8Array([9, 8, 7]).buffer }];
  input.trigger('change');
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(received, { len: 3, name: 'test.ibr2' });

  input.files = [
    {
      name: 'bad.ibr2',
      arrayBuffer: async () => {
        throw new Error('io');
      },
    },
  ];
  input.trigger('change');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(errCount, 1);
  unbind();
  assert.equal(typeof bindReplayFileInput(null), 'function');
});

test('VLC replayBar: SVG icons, Prev/Next sector, Stop/Exit, Speaker mute/unmute, and error notices', async () => {
  const doc = makeRichDoc();
  const state = { userPaused: false, debugClockPaused: false, debugSpeedMul: 1 };
  let muted = false;
  let bgmEnabled = true;
  let exitCalls = 0;
  const calls = { ticks: [], sectors: [] };

  const audio = {
    init() {},
    silenceEngine() {},
    setPauseDuck() {},
    setSimSpeed() {},
    isMuted: () => muted,
    isBgmEnabled: () => bgmEnabled,
    toggleMute: () => {
      muted = !muted;
      return !muted;
    },
    toggleBgm: () => {
      bgmEnabled = !bgmEnabled;
      return bgmEnabled;
    },
    getBgmState: () => ({
      trackKey: 'level2',
      songTimeSec: 5.5,
      audioCtxState: 'running',
      audioCtxSongTimeSec: 5.5,
      driftMs: 0,
      speedMul: 1,
      fastForwardMuted: false,
      resyncCount: 0,
    }),
  };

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

  let failImport = false;
  let failExport = false;
  const controller = {
    getTimelineState: () => timelineState,
    seekToTick: async (t) => calls.ticks.push(t),
    seekToSector: async (lvl) => calls.sectors.push(lvl),
    exportIbr2: async () => {
      if (failExport) throw new Error('export err');
      return { bytes: new Uint8Array([1, 2]), filename: 'demo.ibr2' };
    },
    importIbr2: async () => {
      if (failImport) throw new Error('bad ibr2');
    },
  };

  const bar = createReplayBar({
    state,
    audio,
    controller,
    onExit: () => {
      exitCalls++;
    },
    doc,
  });

  const pauseBtn = doc.getElementById('replay-btn-pause');
  const prevBtn = doc.getElementById('replay-btn-prev-sector');
  const nextBtn = doc.getElementById('replay-btn-next-sector');
  const exitBtn = doc.getElementById('replay-btn-exit');
  const audioBtn = doc.getElementById('replay-btn-audio');
  const badge = doc.getElementById('replay-audio-badge');

  assert.equal(pauseBtn.children[0].tagName, 'SVG');
  assert.equal(pauseBtn.dataset.icon, 'pause');
  assert.equal(exitBtn.dataset.icon, 'stop');
  assert.equal(audioBtn.dataset.audioState, 'running');

  // Prev / Next sector navigation (from S2 -> S1, S2 -> S3, and from S1 prev -> tick 0)
  prevBtn.click();
  nextBtn.click();
  assert.deepEqual(calls.sectors, [1, 3]);
  timelineState.level = 1;
  prevBtn.click();
  assert.deepEqual(calls.ticks, [0]);

  // Speaker mute/unmute toggle when running
  audioBtn.click();
  assert.equal(muted, true);
  assert.equal(bgmEnabled, false);
  assert.equal(audioBtn.dataset.audioState, 'muted');
  audioBtn.click();
  assert.equal(muted, false);
  assert.equal(bgmEnabled, true);
  assert.equal(audioBtn.dataset.audioState, 'running');

  // Export/Import error feedback notice
  failExport = true;
  doc.getElementById('replay-btn-export').click();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(badge.textContent, 'Export failed');

  failImport = true;
  const fileIn = doc.getElementById('replay-file-import');
  fileIn.files = [{ name: 'corrupt.ibr2', arrayBuffer: async () => new Uint8Array([0, 0]).buffer }];
  fileIn.trigger('change');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(badge.textContent, 'Invalid .ibr2 file');

  // Stop & Exit button
  exitBtn.click();
  assert.equal(exitCalls, 1);
  bar.dispose();
});

test('Start/End screens, menuNav, uiShell, and appController wire product replay controls', async () => {
  const doc = makeRichDoc();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const storage = makeMemoryStorage();
    const commandBus = createCommandBus();

    // Register Start & End screen replay DOM elements
    for (const id of [
      'btn-play',
      'btn-start-level1',
      'btn-start-level2',
      'btn-start-level3',
      'btn-start-boss2',
      'btn-start-boss3',
      'btn-start-boss',
      'btn-import-replay',
      'btn-replay',
      'btn-mission-select',
      'btn-end-import-ibr2',
    ]) {
      doc.register(id, 'button');
    }
    doc.register('btn-watch-last-replay', 'button', ['is-hidden']);
    doc.register('btn-end-watch-replay', 'button', ['is-hidden']);
    doc.register('btn-end-save-ibr2', 'button', ['is-hidden']);
    doc.register('btn-retry-sector', 'button', ['is-hidden']);
    doc.register('btn-next-sector', 'button', ['is-hidden']);
    doc.register('input-import-replay', 'input', ['is-hidden']);
    doc.register('last-run-note', 'span');
    doc.register('end-screen', 'div');
    doc.register('end-report-card', 'div');
    doc.register('end-victory-body', 'div');
    doc.register('end-defeat-body', 'div');

    let hasReplayFlag = false;
    const startScreen = createStartScreenController({
      doc,
      storage,
      commandBus,
      hasSavedReplay: () => hasReplayFlag,
    });
    const endScreen = createEndScreenController({
      doc,
      storage,
      hasSavedReplay: () => hasReplayFlag,
    });
    const uiShell = createUiShell({ commandBus, startScreen, endScreen, doc });

    // Zero-footprint when no replay exists
    assert.equal(doc.getElementById('btn-watch-last-replay').classList.contains('is-hidden'), true);
    assert.equal(doc.getElementById('btn-import-replay').classList.contains('is-hidden'), false);
    const report = computeMissionReport({ victory: true, level: 1, score: 5000, runStats: { kills: 5 } });
    endScreen.show({ victory: true, showRetry: false, report });
    assert.equal(doc.getElementById('btn-end-watch-replay').classList.contains('is-hidden'), true);
    assert.equal(doc.getElementById('btn-end-save-ibr2').classList.contains('is-hidden'), true);

    // Saved replay unlocks start + end buttons and 2D keyboard navigation
    hasReplayFlag = true;
    uiShell.syncReplayButtons();
    assert.equal(doc.getElementById('btn-watch-last-replay').classList.contains('is-hidden'), false);
    assert.equal(doc.getElementById('btn-end-watch-replay').classList.contains('is-hidden'), false);
    assert.equal(doc.getElementById('btn-end-save-ibr2').classList.contains('is-hidden'), false);

    doc.getElementById('btn-start-boss2').focus();
    assert.equal(navigateStartGrid(doc, 'ArrowDown').id, 'btn-watch-last-replay');
    assert.equal(navigateStartGrid(doc, 'ArrowRight').id, 'btn-import-replay');

    // Notice helper updates #last-run-note
    uiShell.showReplayNotice('INVALID .IBR2 REPLAY FILE');
    assert.equal(doc.getElementById('last-run-note').textContent, 'INVALID .IBR2 REPLAY FILE');

    // Wire appController replayActions and verify all 4 commands + cleanupOnTitleReturn
    const events = [];
    const { state, keys } = createGameState();
    const app = createAppController({
      commandBus,
      state,
      keys,
      sim: { startMission() {} },
      world: {},
      audio: { silenceEngine() {}, setSimSpeed() {}, setPauseDuck() {}, setSilentSeek() {} },
      photo: {},
      uiShell,
      replayActions: {
        watchLastReplay: () => events.push('watch'),
        saveReplayIbr2: () => events.push('save'),
        importReplayBytes: (p) => events.push(`import:${p.bytes.byteLength}`),
        exitReplay: () => events.push('exit'),
        cleanupOnTitleReturn: () => events.push('cleanup'),
      },
    });

    doc.getElementById('btn-watch-last-replay').click();
    doc.getElementById('btn-end-watch-replay').click();
    doc.getElementById('btn-end-save-ibr2').click();
    doc.getElementById('btn-import-replay').click();
    assert.equal(doc.getElementById('input-import-replay').clicked, 1);

    const fileIn = doc.getElementById('input-import-replay');
    fileIn.files = [{ name: 'run.ibr2', arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5]).buffer }];
    fileIn.trigger('change');
    await new Promise((r) => setTimeout(r, 10));

    commandBus.dispatch(CMD.REPLAY_EXIT);
    app.returnToMissionSelect();
    assert.deepEqual(events, ['watch', 'watch', 'save', 'import:5', 'exit', 'cleanup']);
    assert.equal(uiShell.downloadReplayFile(new Uint8Array([1, 2]), 'x.ibr2'), true);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('replayRecorder: hasRecordedRun, hasLastReplay, replayCurrentOrLastRun, and exportLastReplayBytes', async () => {
  const { state, keys } = createGameState();
  const storage = makeMemoryStorage();
  let tickInputFn = null;
  let afterTickFn = null;
  const mockLoop = {
    setTickInputHandler: (fn) => {
      tickInputFn = fn;
    },
    setAfterPhysicsTick: (fn) => {
      afterTickFn = fn;
    },
  };
  const sim = {
    outbox: { clear() {} },
    startMission() {},
    stepPhysics() {},
  };
  const rec = createReplayRecorder({
    state,
    keys,
    sim,
    rawStartMission: () => {},
    getLoopRef: () => mockLoop,
  });

  assert.equal(rec.hasRecordedRun(), false);
  assert.equal(rec.hasLastReplay(storage), false);
  assert.equal(await rec.exportLastReplayBytes({ storage }), null);

  // Record 5 ticks in memory -> immediately replayable & exportable even before storage write
  rec.beginHumanRun({ seed: 42, startLevel: 1 });
  for (let i = 0; i < 5; i++) {
    tickInputFn();
    afterTickFn();
  }
  assert.equal(rec.hasRecordedRun(), true);
  assert.equal(rec.hasLastReplay(storage), true);

  const liveExport = await rec.exportLastReplayBytes({ storage });
  assert.ok(liveExport.bytes.byteLength > 0);
  assert.match(liveExport.filename, /^iron-bastion-42-5t\.ibr2$/);

  const replayRes = await rec.replayCurrentOrLastRun({ storage });
  assert.equal(replayRes.ok, true);
  assert.equal(replayRes.totalTargetTicks, 5);

  const replayExport = await rec.exportLastReplayBytes({ storage });
  assert.match(replayExport.filename, /^iron-bastion-42-5t\.ibr2$/);

  // Persist raw IBR2 to storage and export from fresh idle recorder via storage fallback
  const savedBin = encodeReplayBinary({
    seed: 99,
    startLevel: 1,
    totalTicks: 3,
    sx: new Int16Array(3),
    sy: new Int16Array(3),
    boost: new Uint8Array(3),
    brake: new Uint8Array(3),
    flags: new Uint16Array(3),
  });
  storage.setItem(LAST_REPLAY_STORAGE_KEY, Buffer.from(savedBin).toString('base64'));
  rec.stop();
  const freshRec = createReplayRecorder({
    state,
    keys,
    sim,
    rawStartMission: () => {},
    getLoopRef: () => mockLoop,
  });
  assert.equal(freshRec.hasRecordedRun(), false);
  assert.equal(freshRec.hasLastReplay(storage), true);
  const storedExport = await freshRec.exportLastReplayBytes({ storage });
  assert.equal(storedExport.filename, 'iron-bastion-99-3t.ibr2');
  assert.equal(decodeReplayBinary(storedExport.bytes).seed, 99);
});

test('YouTube replayBar settings popover: fine speed slider, +/- steppers, presets, live opacity & Escape unwind', () => {
  const doc = makeRichDoc();
  const docListeners = new Map();
  const cssProps = new Map();
  doc.documentElement = {
    style: {
      setProperty: (k, v) => cssProps.set(k, v),
    },
  };
  doc.addEventListener = (type, fn) => {
    const list = docListeners.get(type) || [];
    list.push(fn);
    docListeners.set(type, list);
  };
  doc.removeEventListener = (type, fn) => {
    docListeners.set(
      type,
      (docListeners.get(type) || []).filter((f) => f !== fn)
    );
  };

  assert.equal(clampReplaySpeed(NaN), 1);
  assert.equal(clampReplaySpeed(0.1), 0.25);
  assert.equal(clampReplaySpeed(9), 4);
  assert.equal(clampReplaySpeed(1.23), 1.25);
  assert.equal(formatReplaySpeedReadout(1), '1.00x');
  assert.equal(formatReplaySpeedSummary(1), 'Normal');
  assert.equal(formatReplaySpeedSummary(1.25), '1.25x');
  assert.equal(formatReplaySpeedBadge(2), '2x');
  assert.equal(clampReplayOpacity(NaN, 0.2), 0.2);
  assert.equal(clampReplayOpacity(-1), 0);
  assert.equal(clampReplayOpacity(2), 0.95);

  const settings = { ...defaultSettings, replayBgOpacity: 0.2 };
  const settingsStore = createSettingsStore(settings, { persist: () => {} });
  const state = { userPaused: false, debugClockPaused: false, debugSpeedMul: 1 };
  const speedCalls = [];
  const audio = {
    init() {},
    silenceEngine() {},
    setPauseDuck() {},
    setSimSpeed: (m) => speedCalls.push(m),
    isMuted: () => false,
    isBgmEnabled: () => true,
    getBgmState: () => ({
      trackKey: 'level1',
      songTimeSec: 2,
      audioCtxState: 'running',
      audioCtxSongTimeSec: 2,
      driftMs: 0,
      speedMul: state.debugSpeedMul,
      fastForwardMuted: state.debugSpeedMul > 2,
      resyncCount: 0,
    }),
  };

  const bar = createReplayBar({ state, audio, settingsStore, doc });
  const gearBtn = doc.getElementById('replay-btn-settings');
  const speedPillBtn = doc.getElementById('replay-btn-speed');
  const popover = doc.getElementById('replay-settings-popover');
  const speedRowBtn = doc.getElementById('replay-menu-speed');
  const opacityRowBtn = doc.getElementById('replay-menu-opacity');
  const speedBack = doc.getElementById('replay-speed-back');
  const opacityBack = doc.getElementById('replay-opacity-back');
  const speedSlider = doc.getElementById('replay-speed-slider');
  const speedDec = doc.getElementById('replay-speed-dec');
  const speedInc = doc.getElementById('replay-speed-inc');
  const speedReadout = doc.getElementById('replay-speed-readout');
  const opacitySlider = doc.getElementById('replay-opacity-slider');
  const opacityDec = doc.getElementById('replay-opacity-dec');
  const opacityInc = doc.getElementById('replay-opacity-inc');
  const opacityReadout = doc.getElementById('replay-opacity-readout');

  assert.equal(bar.isSettingsOpen(), false);
  assert.equal(popover.classList.contains('is-hidden'), true);
  assert.equal(bar.handleEscape(), false);

  // Gear opens root menu -> click Playback speed -> sub-panel -> fine slider & +/- steppers
  gearBtn.click();
  assert.equal(bar.isSettingsOpen(), true);
  assert.equal(bar.getSettingsView(), 'main');
  assert.equal(doc.getElementById('replay-menu-speed-val').textContent, 'Normal');
  assert.equal(doc.getElementById('replay-menu-opacity-val').textContent, '20%');

  speedRowBtn.click();
  assert.equal(bar.getSettingsView(), 'speed');
  speedSlider.value = '1.25';
  speedSlider.trigger('input');
  assert.equal(state.debugSpeedMul, 1.25);
  assert.equal(speedReadout.textContent, '1.25x');
  assert.equal(speedPillBtn.textContent, '1.25x');

  speedInc.click();
  assert.equal(state.debugSpeedMul, 1.3);
  speedDec.click();
  speedDec.click();
  assert.equal(state.debugSpeedMul, 1.2);
  assert.ok(speedCalls.includes(1.25));

  // Escape unwinds speed sub-panel -> main -> closed
  assert.equal(bar.handleEscape(), true);
  assert.equal(bar.isSettingsOpen(), true);
  assert.equal(bar.getSettingsView(), 'main');
  assert.equal(bar.handleEscape(), true);
  assert.equal(bar.isSettingsOpen(), false);
  assert.equal(bar.handleEscape(), false);

  // Speed pill opens speed sub-panel directly; back button returns to main; opacity sub-panel updates store
  speedPillBtn.click();
  assert.equal(bar.getSettingsView(), 'speed');
  speedBack.click();
  assert.equal(bar.getSettingsView(), 'main');

  opacityRowBtn.click();
  assert.equal(bar.getSettingsView(), 'opacity');
  opacitySlider.value = '0.45';
  opacitySlider.trigger('input');
  assert.equal(settings.replayBgOpacity, 0.45);
  assert.equal(opacityReadout.textContent, '45%');
  opacityInc.click();
  assert.equal(settings.replayBgOpacity, 0.5);
  opacityDec.click();
  assert.equal(settings.replayBgOpacity, 0.45);
  const clearPreset = doc.created.find((el) => el.dataset?.opacity === '0.1');
  clearPreset.click();
  assert.equal(settings.replayBgOpacity, 0.1);
  opacityBack.click();
  assert.equal(bar.getSettingsView(), 'main');

  // Outside click closes popover
  bar.element.contains = () => false;
  for (const fn of docListeners.get('pointerdown') || []) fn({ target: {} });
  assert.equal(bar.isSettingsOpen(), false);

  // Fallback without settingsStore updates CSS vars directly
  bar.dispose();
  const standalone = createReplayBar({ state, audio, doc });
  standalone.setOpacity(0.15);
  assert.equal(cssProps.get('--replay-bg-alpha'), '0.15');
  assert.equal(standalone.getOpacity(), 0.15);
  standalone.openSettings('speed');
  standalone.closeSettings();
  standalone.dispose();
});

test('replayBar & replaySettingsMenu gamepad navigation: scrub feedback, deck cursor, speed/opacity popover & restart', async () => {
  const doc = makeRichDoc();
  const settings = { ...defaultSettings, replayBgOpacity: 0.25 };
  const settingsStore = createSettingsStore(settings, { persist: () => {} });
  const state = { userPaused: false, debugClockPaused: false, debugSpeedMul: 1 };
  const sought = [];
  let restarts = 0;
  let exits = 0;
  const timelineState = {
    tick: 600,
    totalTicks: 3600,
    level: 2,
    startLevel: 1,
    maxLevel: 3,
    seeking: false,
    ended: false,
    canExportIbr2: true,
    checkpoints: [],
  };
  const audio = {
    init() {},
    silenceEngine() {},
    setPauseDuck() {},
    setSimSpeed() {},
    isMuted: () => false,
    isBgmEnabled: () => true,
    getBgmState: () => ({ trackKey: 'level2', songTimeSec: 10, audioCtxState: 'running', resyncCount: 0 }),
  };
  const controller = {
    getTimelineState: () => timelineState,
    seekToTick: async (tick) => {
      timelineState.tick = tick;
      sought.push(tick);
    },
    seekToSector: async (lvl) => {
      timelineState.level = lvl;
    },
    restart: async () => {
      restarts++;
      timelineState.ended = false;
      timelineState.tick = 0;
    },
  };

  const bar = createReplayBar({
    state,
    audio,
    settingsStore,
    controller,
    onExit: () => exits++,
    doc,
  });

  // Left/Right without deck focus scrubs timeline and updates visual time readout + badge notice
  assert.equal(bar.navigateGamepad(1, 0), true);
  assert.equal(doc.activeElement, doc.getElementById('replay-scrubber'));
  assert.equal(sought[0], 690);
  assert.equal(doc.getElementById('replay-time-label').textContent, '00:11');
  assert.match(doc.getElementById('replay-audio-badge').textContent, /SCRUB 00:11 \/ 01:00/);

  // Down enters deck button row, Right/Left cycles buttons, A activates while preserving focus
  assert.equal(bar.navigateGamepad(0, 1), true);
  assert.equal(doc.activeElement, doc.getElementById('replay-btn-pause'));
  assert.equal(bar.activateGamepad(), true);
  assert.equal(state.userPaused, true);
  assert.equal(doc.activeElement, doc.getElementById('replay-btn-pause'));

  assert.equal(bar.navigateGamepad(1, 0), true);
  assert.equal(doc.activeElement, doc.getElementById('replay-btn-prev-sector'));
  assert.equal(bar.navigateGamepad(0, -1), true);
  assert.equal(doc.activeElement, doc.getElementById('replay-scrubber'));

  // Y opens speed popover with slider focused -> Right/Left adjusts speed live
  assert.equal(bar.toggleSettingsGamepad('speed'), true);
  assert.equal(bar.isSettingsOpen(), true);
  assert.equal(bar.getSettingsView(), 'speed');
  assert.equal(doc.activeElement, doc.getElementById('replay-speed-slider'));
  assert.equal(bar.navigateGamepad(1, 0), true);
  assert.equal(state.debugSpeedMul, 1.05);
  assert.equal(bar.navigateGamepad(-1, 0), true);
  assert.equal(state.debugSpeedMul, 1);

  // Down moves to speed presets -> Right moves pill -> A applies preset and keeps focus
  assert.equal(bar.navigateGamepad(0, 1), true);
  assert.equal(bar.navigateGamepad(1, 0), true);
  assert.equal(bar.activateGamepad(), true);
  assert.equal(state.debugSpeedMul, 1.5);

  // Back unwinds speed -> main -> Down focuses opacity -> A enters opacity -> Right adjusts opacity
  assert.equal(bar.backGamepad(), true);
  assert.equal(bar.getSettingsView(), 'main');
  assert.equal(doc.activeElement, doc.getElementById('replay-menu-speed'));
  assert.equal(bar.navigateGamepad(0, 1), true);
  assert.equal(doc.activeElement, doc.getElementById('replay-menu-opacity'));
  assert.equal(bar.activateGamepad(), true);
  assert.equal(bar.getSettingsView(), 'opacity');
  assert.equal(doc.activeElement, doc.getElementById('replay-opacity-slider'));
  assert.equal(bar.navigateGamepad(1, 0), true);
  assert.equal(settings.replayBgOpacity, 0.3);

  // Double back closes popover & restores deck button focus
  assert.equal(bar.backGamepad(), true);
  assert.equal(bar.getSettingsView(), 'main');
  assert.equal(doc.activeElement, doc.getElementById('replay-menu-opacity'));
  assert.equal(bar.backGamepad(), true);
  assert.equal(bar.isSettingsOpen(), false);

  // Ended replay: togglePlayPause restarts from 00:00
  timelineState.ended = true;
  assert.equal(bar.togglePlayPause(), true);
  assert.equal(restarts, 1);

  // Exit callback & uiShell delegation (all replay gamepad delegates + gamepad-nav focus ring class)
  const bus = createCommandBus();
  const docPtrListeners = [];
  doc.addEventListener = (type, fn) => {
    if (type === 'pointerdown') docPtrListeners.push(fn);
  };
  const ui = createUiShell({ commandBus: bus, doc });
  ui.attachReplayBar(bar);
  assert.equal(ui.isReplayBarOpen(), true);
  assert.equal(ui.isReplaySettingsOpen(), false);
  assert.equal(ui.toggleReplayPlayPause(), true);
  assert.equal(ui.jumpReplaySector(1), true);
  assert.equal(ui.scrubReplayGamepad(1), true);
  assert.equal(
    doc.body.classList.contains('gamepad-nav'),
    true,
    'Gamepad navigation enables visible focus ring class'
  );
  for (const fn of docPtrListeners) fn();
  assert.equal(
    doc.body.classList.contains('gamepad-nav'),
    false,
    'Mouse/touch pointerdown clears gamepad-nav class'
  );
  assert.equal(ui.toggleReplaySettings('speed'), true);
  assert.equal(doc.body.classList.contains('gamepad-nav'), true);
  assert.equal(ui.isReplaySettingsOpen(), true);
  assert.equal(ui.navigateReplayGamepad(1, 0), true);
  assert.equal(ui.activateReplayGamepad(), true);
  assert.equal(ui.backReplayGamepad(), true);
  assert.equal(ui.backReplayGamepad(), true);
  assert.equal(ui.exitReplay(), true);
  assert.equal(exits, 1);
  bar.dispose();
  assert.equal(ui.isReplayBarOpen(), false);
});
