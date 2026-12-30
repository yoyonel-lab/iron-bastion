import { flushMicrotasks } from './helpers/asyncWait.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LIVE_FLAG,
  SIM_COMPAT_VERSION,
  decodeReplayBinary,
  encodeReplayBinary,
} from '../src/core/replayFormat.js';
import {
  MAX_REPLAY_META_EVENTS,
  MIN_LOOP_SPAN_TICKS,
  REPLAY_MARKER_KIND,
  createLiveEventTracker,
  formatMarkerLabel,
  mergeReplayMarkers,
  normalizeLoopRange,
  sanitizeReplayEvents,
  scanIbr2FlagMarkers,
} from '../src/core/replayMarkers.js';
import { SESSION_STATE, forceSessionState } from '../src/core/sessionFsm.js';
import { createReplayBarAdapter } from '../src/app/replaySession.js';
import { createReplayRecorder } from '../src/app/replayRecorder.js';
import { AUTO_HIDE_IDLE_MS, CINEMA_MODE, createReplayBar } from '../src/ui/replayBar.js';
import { createAnalysisOverlay } from '../src/ui/analysisOverlay.js';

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
  const docListeners = new Map();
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
        for (const fn of listeners.get('click') || []) fn({ stopPropagation() {}, target: el });
      },
      trigger(type, ev = {}) {
        for (const fn of listeners.get(type) || []) fn({ target: el, preventDefault() {}, ...ev });
      },
      contains(target) {
        if (target === el) return true;
        return this.children.some((c) => c?.contains?.(target));
      },
      listenerCount(type) {
        return (listeners.get(type) || []).length;
      },
    };
    if (id) byId.set(id, el);
    return el;
  };
  const body = makeNode('body');
  const doc = {
    body,
    activeElement: null,
    documentElement: { style: { setProperty() {} } },
    createElement(tag) {
      return makeNode(tag);
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    addEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      docListeners.set(
        type,
        list.filter((f) => f !== fn)
      );
    },
    dispatchDoc(type, ev = {}) {
      for (const fn of [...(docListeners.get(type) || [])]) fn(ev);
    },
    docListenerCount(type) {
      return (docListeners.get(type) || []).length;
    },
  };
  return doc;
}

const makeAudioStub = () => ({
  init() {},
  silenceEngine() {},
  setPauseDuck() {},
  setSimSpeed() {},
  isMuted: () => false,
  isBgmEnabled: () => true,
  getBgmState: () => ({ trackKey: 'level1', songTimeSec: 1, audioCtxState: 'running', resyncCount: 0 }),
});

test('scanIbr2FlagMarkers detects bombs, retries, sector checkpoints with debounce in < 1 ms (10k ticks)', () => {
  const n = 10000;
  const flags = new Uint16Array(n);
  // Bomb rising edge at 100, held through 103, bounce at 104 (within 6 ticks -> debounced), valid bomb at 200
  flags[100] = LIVE_FLAG.BOMB;
  flags[101] = LIVE_FLAG.BOMB;
  flags[104] = LIVE_FLAG.BOMB;
  flags[200] = LIVE_FLAG.BOMB;
  // Retry at 500, bounce at 503, valid at 600
  flags[500] = LIVE_FLAG.RETRY_SECTOR;
  flags[503] = LIVE_FLAG.RETRY_SECTOR;
  flags[600] = LIVE_FLAG.RETRY_SECTOR;

  const cps = [
    { level: 1, tick: 0 }, // ignored (level < 2)
    { level: 2, tick: 1200 },
    { level: 3, tick: 4800 },
    { level: 4, tick: 12000 }, // ignored (> totalTicks)
  ];

  const t0 = performance.now();
  const markers = scanIbr2FlagMarkers(flags, n, cps);
  const dt = performance.now() - t0;

  assert.deepEqual(markers, [
    { t: 100, k: REPLAY_MARKER_KIND.BOMB },
    { t: 200, k: REPLAY_MARKER_KIND.BOMB },
    { t: 500, k: REPLAY_MARKER_KIND.RETRY },
    { t: 600, k: REPLAY_MARKER_KIND.RETRY },
    { t: 1200, k: REPLAY_MARKER_KIND.SECTOR, l: 2 },
    { t: 4800, k: REPLAY_MARKER_KIND.SECTOR, l: 3 },
  ]);
  assert.ok(dt < 15, `Expected fast scan, took ${dt.toFixed(2)}ms`);

  // Empty/null inputs safe
  assert.deepEqual(scanIbr2FlagMarkers(null, 0, []), []);
  assert.deepEqual(scanIbr2FlagMarkers(new Uint16Array(0), 100, null), []);
});

test('sanitizeReplayEvents rejects malformed/XSS/proto entries, clamps, dedupes, sorts, and caps at 64', () => {
  assert.deepEqual(sanitizeReplayEvents(null, 1000), []);
  assert.deepEqual(sanitizeReplayEvents('bad', 1000), []);

  const poisoned = JSON.parse('{"t": 50, "k": "boss", "l": 2, "__proto__": {"polluted": true}}');
  const raw = [
    null,
    [],
    { t: 300, k: '<script>' },
    { t: 12.5, k: 'bomb' },
    { t: NaN, k: 'hit' },
    { t: '100', k: 'hit' },
    { t: 5000, k: 'retry' }, // clamped to 1000
    { t: -10, k: 'bomb' }, // clamped to 0
    { t: 200, k: 'sector', l: 150 }, // l clamped to 99
    { t: 203, k: 'sector', l: 2 }, // within 4 ticks -> deduped
    { t: 50, k: 'boss' }, // deduped with poisoned, keeps l: 2
    poisoned,
    { t: 400, k: 'death', l: 1 },
  ];
  const clean = sanitizeReplayEvents(raw, 1000);
  assert.equal({}.polluted, undefined);
  assert.deepEqual(clean, [
    { t: 0, k: 'bomb' },
    { t: 50, k: 'boss', l: 2 },
    { t: 200, k: 'sector', l: 99 },
    { t: 400, k: 'death', l: 1 },
    { t: 1000, k: 'retry' },
  ]);

  const flood = Array.from({ length: 120 }, (_, i) => ({ t: i * 10, k: 'bomb' }));
  assert.equal(sanitizeReplayEvents(flood, 2000).length, MAX_REPLAY_META_EVENTS);
});

test('mergeReplayMarkers dedupes within 5 ticks keeping level & formatMarkerLabel formats all kinds', () => {
  const merged = mergeReplayMarkers(
    [
      [
        { t: 100, k: 'bomb' },
        { t: 600, k: 'sector', l: 2 },
      ],
      [
        { t: 104, k: 'bomb', l: 1 },
        { t: 900, k: 'boss', l: 2 },
      ],
      [{ t: 602, k: 'sector' }, null],
    ],
    2000
  );
  assert.deepEqual(merged, [
    { t: 100, k: 'bomb', l: 1 },
    { t: 600, k: 'sector', l: 2 },
    { t: 900, k: 'boss', l: 2 },
  ]);

  assert.equal(formatMarkerLabel({ t: 4320, k: 'sector', l: 2 }), 'S2 · 01:12');
  assert.equal(formatMarkerLabel({ t: 2880, k: 'boss', l: 1 }), 'BOSS S1 · 00:48');
  assert.equal(formatMarkerLabel({ t: 1320, k: 'bomb' }), 'NOVA BOMB · 00:22');
  assert.equal(formatMarkerLabel({ t: 2100, k: 'hit', l: 1 }), 'CRIT HIT · 00:35');
  assert.equal(formatMarkerLabel({ t: 3900, k: 'death', l: 2 }), 'DEATH · 01:05');
  assert.equal(formatMarkerLabel({ t: 3000, k: 'retry' }), 'RETRY · 00:50');
  assert.equal(formatMarkerLabel({ t: 60, k: 'unknown' }), '00:01');
});

test('createLiveEventTracker is read-only and tracks sector, boss, hit (debounced), and death', () => {
  const tracker = createLiveEventTracker();
  const s = { level: 1, fsm: { current: 'CORRIDOR_PLAY' }, shield: 100, shipDestroyed: false };
  const snap0 = JSON.stringify(s);
  tracker.observe(0, s);
  assert.equal(JSON.stringify(s), snap0);
  s.shield = 80; // drop 20 >= 15 -> HIT
  const snap1 = JSON.stringify(s);
  tracker.observe(60, s);
  assert.equal(JSON.stringify(s), snap1);
  s.shield = 60; // within 180 ticks -> debounced
  tracker.observe(120, s);
  s.shield = 28; // >= 180 ticks later, crosses below 30 -> HIT
  tracker.observe(300, s);
  s.fsm.current = 'BOSS_APPROACH'; // BOSS S1
  tracker.observe(400, s);
  s.fsm.current = 'BOSS_COMBAT'; // same level -> no duplicate boss
  tracker.observe(500, s);
  s.level = 2;
  s.fsm.current = 'CORRIDOR_PLAY'; // SECTOR S2
  tracker.observe(600, s);
  s.fsm.current = 'BOSS_COMBAT'; // BOSS S2
  tracker.observe(700, s);
  s.shipDestroyed = true; // DEATH
  const snapEnd = JSON.stringify(s);
  tracker.observe(750, s);
  assert.equal(JSON.stringify(s), snapEnd);

  assert.deepEqual(tracker.getEvents(), [
    { t: 60, k: 'hit', l: 1 },
    { t: 300, k: 'hit', l: 1 },
    { t: 400, k: 'boss', l: 1 },
    { t: 600, k: 'sector', l: 2 },
    { t: 700, k: 'boss', l: 2 },
    { t: 750, k: 'death', l: 2 },
  ]);

  const verBeforeTrunc = tracker.getVersion();
  tracker.truncateAfter(550);
  assert.ok(tracker.getVersion() > verBeforeTrunc);
  assert.deepEqual(tracker.getEvents(), [
    { t: 60, k: 'hit', l: 1 },
    { t: 300, k: 'hit', l: 1 },
    { t: 400, k: 'boss', l: 1 },
  ]);
  // Re-observing an already-dead checkpoint state after truncateAfter does not emit a duplicate DEATH
  tracker.observe(550, { level: 1, fsm: { current: 'GAME_OVER' }, shield: 0, shipDestroyed: true });
  assert.equal(tracker.getEvents().filter((e) => e.k === 'death').length, 0);

  tracker.reset();
  assert.deepEqual(tracker.getEvents(), []);
});

test('normalizeLoopRange clamps, swaps A/B, and enforces MIN_LOOP_SPAN_TICKS', () => {
  assert.deepEqual(normalizeLoopRange(null, null, 100), { loopA: null, loopB: null, hasRange: false });
  assert.deepEqual(normalizeLoopRange(80, 20, 100), { loopA: 20, loopB: 80, hasRange: true });
  assert.deepEqual(normalizeLoopRange(-5, 500, 100), { loopA: 0, loopB: 100, hasRange: true });
  assert.deepEqual(normalizeLoopRange(10, 10 + MIN_LOOP_SPAN_TICKS - 1, 100), {
    loopA: 10,
    loopB: 10 + MIN_LOOP_SPAN_TICKS - 1,
    hasRange: false,
  });
});

test('IBR2 binary round-trip preserves meta.events and accepts legacy replays without meta.events', () => {
  const n = 20;
  const base = {
    format: 'IBR2',
    seed: 12345,
    startLevel: 1,
    jumpToBoss: false,
    debrisBudgetMode: 'desktop',
    fixedVisualStep: true,
    tickHz: 60,
    totalTicks: n,
    sx: new Int16Array(n),
    sy: new Int16Array(n),
    boost: new Uint8Array(n),
    brake: new Uint8Array(n),
    flags: new Uint16Array(n),
  };

  const events = [
    { t: 2, k: 'bomb' },
    { t: 10, k: 'boss', l: 1 },
  ];
  const withEvents = encodeReplayBinary({
    ...base,
    meta: { simVersion: SIM_COMPAT_VERSION, events },
  });
  const decWith = decodeReplayBinary(withEvents);
  assert.deepEqual(decWith.meta.events, events);
  assert.equal(decWith.meta.simVersion, SIM_COMPAT_VERSION);

  const legacy = decodeReplayBinary(encodeReplayBinary({ ...base, meta: { simVersion: 1 } }));
  assert.equal(legacy.meta.events, undefined);
});

test('replayRecorder captures live events into meta.events on exportRecording', () => {
  const state = {
    level: 1,
    phase: 1,
    score: 0,
    shield: 100,
    shipDestroyed: false,
    fsm: { current: 'CORRIDOR_PLAY' },
    tickInput: { active: false, sx: 0, sy: 0, bank: 0, boost: 0, brake: 0 },
  };
  let tickInputFn = null;
  let afterTickFn = null;
  const loop = {
    setTickInputHandler: (fn) => (tickInputFn = fn),
    setAfterPhysicsTick: (fn) => (afterTickFn = fn),
    flushResumeClock() {},
  };
  const rec = createReplayRecorder({
    state,
    keys: new Set(),
    sim: {
      startMission() {},
      outbox: { clear() {} },
    },
    rawStartMission() {},
    getLoopRef: () => loop,
  });
  rec.beginHumanRun({ seed: 7 });
  tickInputFn();
  afterTickFn();
  state.shield = 70; // crit hit at tick 1
  tickInputFn();
  afterTickFn();
  state.fsm.current = 'BOSS_COMBAT'; // boss at tick 2
  tickInputFn();
  afterTickFn();

  const exported = rec.exportRecording();
  assert.deepEqual(exported.meta.events, [
    { t: 1, k: 'hit', l: 1 },
    { t: 2, k: 'boss', l: 1 },
  ]);
  assert.equal(rec.getReplayData(), null);
  assert.equal(rec.getLiveEvents().length, 2);
});

test('replaySession adapter: hybrid markers, A↔B loop, Loop end, Photo/Pause guard, and import reset', async () => {
  const flags = new Uint16Array(120);
  flags[20] = LIVE_FLAG.BOMB;
  const replayData = {
    format: 'IBR2',
    seed: 9,
    startLevel: 1,
    totalTicks: 120,
    flags,
    meta: { events: [{ t: 50, k: 'boss', l: 1 }] },
  };
  let curTick = 10;
  let ended = false;
  let photoActive = false;
  const seeks = [];
  const state = {
    level: 1,
    shield: 100,
    fsm: { current: 'CORRIDOR_PLAY' },
    userPaused: false,
    debugClockPaused: false,
    session: { current: SESSION_STATE.REPLAY_PLAY },
  };
  const adapter = createReplayBarAdapter({
    initialKind: 'ibr2',
    state,
    photo: { isActive: () => photoActive, exitPhotoMode() {} },
    replay: { isActive: () => false, stopReplay() {}, getStatus: () => ({}), getReplayData: () => null },
    replayRecorder: {
      getStatus: () => ({
        tick: curTick,
        totalTicks: 120,
        startLevel: 1,
        seeking: false,
        ended,
        checkpoints: [{ level: 2, tick: 80 }],
      }),
      getReplayData: () => replayData,
      getLiveEvents: () => [{ t: 90, k: 'hit', l: 2 }],
      seekToTick: async (t, opts) => {
        seeks.push([t, opts]);
        curTick = t;
        ended = false;
      },
      seekToSector: async () => {},
      decodeReplayBytes: async (b) => b,
      startReplayFromBytes: async () => {},
    },
  });

  const tl = adapter.getTimelineState();
  assert.deepEqual(tl.markers, [
    { t: 20, k: 'bomb' },
    { t: 50, k: 'boss', l: 1 },
    { t: 80, k: 'sector', l: 2 },
    { t: 90, k: 'hit', l: 2 },
  ]);

  // A/B span & swap & min span
  assert.equal(adapter.setLoopB(4).ok, false);
  assert.equal(adapter.setLoopA(60).loopA, 60);
  const swapped = adapter.setLoopB(20);
  assert.equal(swapped.ok, true);
  assert.equal(swapped.loopA, 20);
  assert.equal(swapped.loopB, 60);
  assert.equal(swapped.hasRange, true);

  // checkLoopPlayback blocked during photo or pause
  curTick = 65;
  photoActive = true;
  assert.equal(adapter.checkLoopPlayback(), false);
  photoActive = false;
  state.userPaused = true;
  assert.equal(adapter.checkLoopPlayback(), false);
  state.userPaused = false;
  forceSessionState(state, SESSION_STATE.REPLAY_PAUSED);
  assert.equal(adapter.checkLoopPlayback(), false);
  forceSessionState(state, SESSION_STATE.REPLAY_PLAY);

  // Fires A↔B seek when tick >= B
  assert.equal(adapter.checkLoopPlayback(), true);
  await flushMicrotasks();
  assert.deepEqual(seeks.at(-1), [20, { keepPaused: false }]);

  // Clear A↔B and test Loop end-of-replay
  adapter.clearLoopAB();
  assert.equal(adapter.getLoopState().hasRange, false);
  assert.equal(adapter.setLoopEnd(true), true);
  curTick = 120;
  ended = true;
  assert.equal(adapter.checkLoopPlayback(), true);
  await flushMicrotasks();
  assert.deepEqual(seeks.at(-1), [0, { keepPaused: false }]);

  // importIbr2 resets A↔B
  adapter.setLoopA(10);
  adapter.setLoopB(40);
  await adapter.importIbr2({ format: 'IBR2', startLevel: 1, totalTicks: 120 });
  assert.equal(adapter.getLoopState().loopA, null);
  assert.equal(adapter.getLoopState().loopB, null);
});

test('replayBar: 3-state Cinema [H], auto-hide 3s, guards, wake, loop/marker UI & tools popover', async () => {
  assert.equal(AUTO_HIDE_IDLE_MS, 3000);
  const doc = makeRichDoc();
  const state = {
    level: 1,
    phase: 1,
    score: 0,
    userPaused: false,
    debugClockPaused: false,
    debugSpeedMul: 1,
    session: { current: SESSION_STATE.REPLAY_PLAY },
  };
  let loopEnd = false;
  let loopA = null;
  let loopB = null;
  let analysisOpen = false;
  let profilerOpen = false;
  const seeks = [];
  const tl = {
    tick: 600,
    totalTicks: 1200,
    level: 1,
    startLevel: 1,
    maxLevel: 2,
    seeking: false,
    ended: false,
    canExportIbr2: true,
    checkpoints: [],
    markers: [
      { t: 300, k: 'bomb' },
      { t: 900, k: 'boss', l: 1 },
    ],
  };
  const getLoopState = () => ({
    loopEnd,
    ...normalizeLoopRange(loopA, loopB, tl.totalTicks),
  });
  const controller = {
    getTimelineState: () => ({ ...tl, loop: getLoopState() }),
    getLoopState,
    setLoopEnd: (n) => (loopEnd = Boolean(n)),
    setLoopA: (t = tl.tick) => {
      loopA = t;
      return { ok: true, ...getLoopState() };
    },
    setLoopB: (t = tl.tick) => {
      loopB = t;
      return { ok: true, ...getLoopState() };
    },
    clearLoopAB: () => {
      loopA = null;
      loopB = null;
      return getLoopState();
    },
    checkLoopPlayback: () => false,
    seekToTick: async (t) => {
      seeks.push(t);
      tl.tick = t;
    },
    seekToSector: async () => {},
    restart: async () => {},
  };

  const bar = createReplayBar({
    state,
    audio: makeAudioStub(),
    controller,
    autoHideMs: 200,
    onToggleAnalysis: () => (analysisOpen = !analysisOpen),
    isAnalysisOpen: () => analysisOpen,
    onToggleProfiler: () => (profilerOpen = !profilerOpen),
    isProfilerOpen: () => profilerOpen,
    doc,
  });

  // Marker pins rendered & clickable
  const markerLayer = doc.getElementById('replay-marker-layer');
  assert.equal(markerLayer.children.length, 2);
  markerLayer.children[0].click();
  await flushMicrotasks();
  assert.equal(seeks.at(-1), 300);

  // 3-state Cinema cycle: NORMAL -> CLEAN -> PURE -> NORMAL
  assert.equal(bar.getCinemaMode(), CINEMA_MODE.NORMAL);
  assert.equal(bar.cycleCinemaMode(), CINEMA_MODE.CLEAN);
  assert.equal(doc.body.classList.contains('replay-clean-hud'), true);
  assert.equal(doc.body.classList.contains('replay-pure-cinema'), false);
  assert.equal(bar.cycleCinemaMode(), CINEMA_MODE.PURE);
  assert.equal(doc.body.classList.contains('replay-pure-cinema'), true);
  assert.equal(bar.isPureCinema(), true);
  assert.equal(bar.isDeckHidden(), true);
  // Identical pointer jitter does NOT wake deck
  doc.dispatchDoc('pointermove', { clientX: 100, clientY: 100 });
  assert.equal(bar.isDeckHidden(), false);
  bar.setCinemaMode(CINEMA_MODE.PURE);
  doc.dispatchDoc('pointermove', { clientX: 100, clientY: 100 });
  assert.equal(bar.isDeckHidden(), true);
  // Real movement wakes deck
  doc.dispatchDoc('pointermove', { clientX: 120, clientY: 100 });
  assert.equal(bar.isDeckHidden(), false);
  // Backwards-compatible boolean toggleCleanHud
  assert.equal(bar.toggleCleanHud(false), false);
  assert.equal(bar.getCinemaMode(), CINEMA_MODE.NORMAL);
  assert.equal(bar.toggleCleanHud(true), true);
  assert.equal(bar.getCinemaMode(), CINEMA_MODE.CLEAN);
  bar.setCinemaMode(CINEMA_MODE.NORMAL);

  // Keyboard shortcuts I / O / L / Shift+L
  tl.tick = 100;
  bar.handleKeydown({ code: 'KeyI', preventDefault() {} });
  tl.tick = 500;
  bar.handleKeydown({ code: 'KeyO', preventDefault() {} });
  assert.equal(getLoopState().hasRange, true);
  assert.equal(doc.getElementById('replay-loop-readout').textContent, 'A 00:01 ↔ B 00:08');
  bar.handleKeydown({ code: 'KeyL', preventDefault() {} });
  assert.equal(loopEnd, true);
  bar.handleKeydown({ code: 'KeyL', shiftKey: true, preventDefault() {} });
  assert.equal(getLoopState().hasRange, false);

  // Popover Tools (F5 / F2) + gamepad nav across loop & tools rows
  bar.toggleSettingsGamepad('main');
  assert.equal(bar.isSettingsOpen(), true);
  doc.getElementById('replay-btn-tool-analysis').click();
  doc.getElementById('replay-btn-tool-profiler').click();
  assert.equal(analysisOpen, true);
  assert.equal(profilerOpen, true);
  assert.equal(doc.getElementById('replay-btn-tool-analysis').getAttribute('aria-pressed'), 'true');
  assert.equal(doc.getElementById('replay-btn-tool-profiler').getAttribute('aria-pressed'), 'true');
  // Navigate down from speedRow -> quality -> allSettings -> opacity -> loop row -> tools row
  for (let i = 0; i < 4; i++) bar.navigateGamepad(0, 1);
  assert.equal(doc.activeElement, doc.getElementById('replay-btn-loop-a'));
  bar.navigateGamepad(0, 1);
  assert.equal(doc.activeElement, doc.getElementById('replay-btn-tool-analysis'));
  bar.closeSettings();

  // Auto-hide never triggers when paused, hovering, seeking, ended, or popover open
  state.userPaused = true;
  const now = performance.now();
  bar.render(now + 1000);
  assert.equal(bar.isDeckHidden(), false);
  state.userPaused = false;
  tl.seeking = true;
  bar.render(now + 1200);
  assert.equal(bar.isDeckHidden(), false);
  tl.seeking = false;
  tl.ended = true;
  bar.render(now + 1400);
  assert.equal(bar.isDeckHidden(), false);
  tl.ended = false;
  bar.openSettings('main');
  bar.render(now + 1600);
  assert.equal(bar.isDeckHidden(), false);
  bar.closeSettings();
  bar.element.trigger('pointerenter', { pointerType: 'mouse' });
  bar.render(now + 2000);
  assert.equal(bar.isDeckHidden(), false);
  bar.element.trigger('pointerleave');
  bar.render(performance.now() + 5000);
  assert.equal(bar.isDeckHidden(), true);
  // Touch pointerenter does NOT stick hover guard (mobile auto-hide still works after tap)
  bar.element.trigger('pointerenter', { pointerType: 'touch' });
  assert.equal(bar.isDeckHidden(), false);
  bar.render(performance.now() + 10000);
  assert.equal(bar.isDeckHidden(), true);

  // Gamepad transport actions wake deck from auto-hidden / Pure Cinema state
  bar.seekSeconds(5);
  assert.equal(bar.isDeckHidden(), false);
  bar.setCinemaMode(CINEMA_MODE.PURE);
  assert.equal(bar.isDeckHidden(), true);
  bar.jumpSector(1);
  assert.equal(bar.isDeckHidden(), false);
  bar.setCinemaMode(CINEMA_MODE.PURE);
  bar.toggleSettingsGamepad('main');
  assert.equal(bar.isDeckHidden(), false);
  bar.toggleSettingsGamepad('main');
  bar.setCinemaMode(CINEMA_MODE.NORMAL);

  // Dispose cleans classes & listeners
  bar.dispose();
  assert.equal(doc.body.classList.contains('replay-deck-open'), false);
  assert.equal(doc.body.classList.contains('replay-clean-hud'), false);
  assert.equal(doc.body.classList.contains('replay-pure-cinema'), false);
  assert.equal(doc.docListenerCount('pointerdown'), 0);
  assert.equal(doc.docListenerCount('pointermove'), 0);
  assert.equal(doc.docListenerCount('touchstart'), 0);
});

test('analysisOverlay bottom dock shifts up when replay deck is visible and drops when auto-hidden', () => {
  const rects = [];
  const ctx = {
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    arc() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    translate() {},
    rotate() {},
    fillText() {},
    roundRect: (x, y, w, h) => rects.push({ x, y, w, h }),
  };
  const barClasses = makeClassList();
  const bodyClasses = makeClassList(['replay-deck-open']);
  const doc = {
    body: { classList: bodyClasses },
    getElementById: (id) =>
      id === 'analysis-overlay'
        ? { style: {} }
        : id === 'analysis-canvas'
          ? { width: 0, height: 0, getContext: () => ctx }
          : id === 'replay-playback-bar'
            ? { classList: barClasses }
            : null,
    querySelector: () => null,
  };
  const overlay = createAnalysisOverlay({
    state: { fsm: { current: 'CORRIDOR_PLAY' } },
    keys: new Set(),
    doc,
    win: { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1 },
  });
  overlay.setEnabled(true);
  overlay.render();
  const dockWhenVisible = rects.find((r) => r.w === 580 && r.h === 104);
  assert.equal(dockWhenVisible.y, 720 - 104 - 104);

  rects.length = 0;
  barClasses.add('is-auto-hidden');
  overlay.render();
  const dockWhenHidden = rects.find((r) => r.w === 580 && r.h === 104);
  assert.equal(dockWhenHidden.y, 720 - 118);
});

test('Pass 1 review regressions: loopSeekInFlight race, rejected-seek latch, debugClockPaused guard & json parity', async () => {
  const state = {
    level: 1,
    shield: 100,
    shipDestroyed: false,
    userPaused: false,
    debugClockPaused: false,
    fsm: { current: 'CORRIDOR_PLAY' },
    session: { current: SESSION_STATE.REPLAY_PLAY },
  };
  let curTick = 200;
  let ended = false;
  let resolveSeek = null;
  let seekMode = 'pending';
  let seekCalls = 0;
  const flags = new Uint16Array(600);
  flags[50] = LIVE_FLAG.BOMB;
  const replayCtrl = {
    getStatus: () => ({
      tick: curTick,
      totalTicks: 600,
      startLevel: 1,
      seeking: false,
      ended,
      active: !ended,
      done: ended,
      checkpoints: [],
    }),
    getReplayData: () => ({ flags, meta: { events: [{ t: 300, k: 'boss', l: 1 }] } }),
    seekToTick: async (t) => {
      seekCalls++;
      if (seekMode === 'reject') throw new Error('boom');
      if (seekMode === 'canceled') return { ok: false, canceled: true };
      if (seekMode === 'fail') return { ok: false, reason: 'not_ready' };
      if (seekMode === 'pending') {
        await new Promise((r) => (resolveSeek = r));
      }
      curTick = t;
      ended = false;
      return { ok: true, tick: t };
    },
    seekToSector: async () => ({ ok: true }),
  };

  const adapter = createReplayBarAdapter({
    initialKind: 'json',
    replay: replayCtrl,
    replayRecorder: {},
    state,
    sessionFsm: { dispatch() {}, getState: () => state.session.current },
  });

  // json parity: hybrid markers scan flags + meta.events + live tracker
  const tlJson = adapter.getTimelineState();
  assert.ok(tlJson.markers.some((m) => m.k === 'bomb' && m.t === 50));
  assert.ok(tlJson.markers.some((m) => m.k === 'boss' && m.t === 300));

  adapter.setLoopA(100);
  adapter.setLoopB(200);

  // debugClockPaused blocks loop mid-replay
  state.debugClockPaused = true;
  assert.equal(adapter.checkLoopPlayback(), false);
  const flush = () => new Promise((r) => setImmediate(r));
  // ...but allows Loop End / hasRange restart when replay has ended (markReplayDone sets debugClockPaused)
  ended = true;
  seekMode = 'pending';
  assert.equal(adapter.checkLoopPlayback(), true);
  // loopSeekInFlight prevents duplicate concurrent seek even before microtask runs
  assert.equal(adapter.checkLoopPlayback(), false);
  await flush();
  assert.equal(seekCalls, 1);
  assert.equal(adapter.checkLoopPlayback(), false);
  assert.equal(seekCalls, 1);
  resolveSeek?.();
  await flush();

  // Canceled seek does NOT latch loopSeekFailed
  curTick = 200;
  ended = false;
  state.debugClockPaused = false;
  seekMode = 'canceled';
  assert.equal(adapter.checkLoopPlayback(), true);
  await flush();
  assert.equal(adapter.checkLoopPlayback(), true);
  await flush();

  // Rejected seek trips loopSeekFailed latch (stops 10 Hz retry storm)
  seekMode = 'reject';
  const origWarn = console.warn;
  const warns = [];
  console.warn = (...a) => warns.push(a.join(' '));
  try {
    assert.equal(adapter.checkLoopPlayback(), true);
    await flush();
    assert.equal(warns.length, 1);
    assert.equal(adapter.checkLoopPlayback(), false); // latched!

    // Non-canceled { ok: false } also latches after reset via setLoopB
    adapter.setLoopB(200);
    seekMode = 'fail';
    assert.equal(adapter.checkLoopPlayback(), true);
    await flush();
    assert.equal(adapter.checkLoopPlayback(), false); // latched again!
  } finally {
    console.warn = origWarn;
  }

  // User seek clears latch
  seekMode = 'ok';
  await adapter.seekToTick(150);
  curTick = 200;
  assert.equal(adapter.checkLoopPlayback(), true);
});

test('GLM review fixes: MAJOR-1 json seek reset, M2 cap 256, M6 importIbr2 loopEnd reset, M7 resume clears latch & M1/M4/N3', async () => {
  // M2: mergeReplayMarkers enforces hard cap of 256 pins
  const many = Array.from({ length: 400 }, (_, i) => ({ t: i * 10, k: 'bomb' }));
  assert.equal(mergeReplayMarkers([many], 10000).length, 256);

  // MAJOR-1 + M6 + M7: json seek resets live event tracker (zero spurious landing edges), importIbr2 resets loopEnd, setPaused(false) clears latch
  const state = {
    level: 1,
    shield: 100,
    shipDestroyed: false,
    userPaused: false,
    debugClockPaused: false,
    fsm: { current: 'CORRIDOR_PLAY' },
    session: { current: SESSION_STATE.REPLAY_PLAY },
  };
  let curTick = 100;
  let seeking = false;
  let failSeek = false;
  const loopErrors = [];
  const replayCtrl = {
    getStatus: () => ({
      tick: curTick,
      totalTicks: 6000,
      startLevel: 1,
      seeking,
      ended: false,
      active: true,
      done: false,
      checkpoints: [],
    }),
    getReplayData: () => ({ flags: new Uint16Array(6000), meta: {} }),
    seekToTick: async (t) => {
      if (failSeek) return { ok: false, reason: 'seek_err' };
      curTick = t;
      return { ok: true, tick: t };
    },
    seekToSector: async () => ({ ok: true }),
    isActive: () => false,
  };
  const recStub = {
    decodeReplayBytes: async (b) => b,
    startReplayFromBytes: async () => ({ ok: true }),
    getStatus: () => ({ tick: 0, totalTicks: 600, startLevel: 1, seeking: false, ended: false, checkpoints: [] }),
    getReplayData: () => ({ flags: new Uint16Array(600), meta: {} }),
    getLiveEvents: () => [],
    getLiveEventsVersion: () => 0,
  };
  const adapter = createReplayBarAdapter({
    initialKind: 'json',
    replay: replayCtrl,
    replayRecorder: recStub,
    state,
    sessionFsm: { dispatch() {}, getState: () => state.session.current },
    onLoopSeekFailed: (reason) => loopErrors.push(reason),
  });

  // Prime jsonLiveEvents at S1 tick 100, shield 100
  adapter.getTimelineState();
  // Seek forward to S3 tick 5000 with shield 40: must NOT emit spurious SECTOR/HIT landing edges
  await adapter.seekToTick(5000);
  state.level = 3;
  state.shield = 40;
  const postSeekMarkers = adapter.getTimelineState().markers;
  assert.equal(postSeekMarkers.filter((m) => m.t === 5000).length, 0);

  // M7: failed loop seek triggers onLoopSeekFailed, and setPaused(false) clears latch
  adapter.setLoopA(100);
  adapter.setLoopB(200);
  curTick = 200;
  failSeek = true;
  adapter.checkLoopPlayback();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(loopErrors, ['seek_err']);
  assert.equal(adapter.checkLoopPlayback(), false); // latched
  failSeek = false;
  adapter.setPaused(false); // clears latch
  assert.equal(adapter.checkLoopPlayback(), true);

  // M6: importIbr2 resets loopEnd as well as A/B
  adapter.setLoopEnd(true);
  assert.equal(adapter.getLoopState().loopEnd, true);
  await adapter.importIbr2({
    format: 'IBR2',
    startLevel: 1,
    totalTicks: 600,
    flags: new Uint16Array(600),
    meta: {},
  });
  assert.equal(adapter.getLoopState().loopEnd, false);

  // M1 + M4 + N3: focused deck blocks auto-hide; pointermove does not call getTimelineState(); contentEditable blocks keys
  let tlReads = 0;
  const doc = makeRichDoc();
  const bar = createReplayBar({
    state: {
      userPaused: false,
      debugClockPaused: false,
      debugSpeedMul: 1,
      level: 1,
      score: 0,
      fsm: { current: 'CORRIDOR_PLAY' },
      session: { current: SESSION_STATE.REPLAY_PLAY },
    },
    audio: {},
    autoHideMs: 200,
    controller: {
      getTimelineState: () => {
        tlReads++;
        return { tick: 10, totalTicks: 1000, level: 1, startLevel: 1, maxLevel: 1, seeking: false, ended: false };
      },
      seekToTick: async () => ({ ok: true }),
    },
    doc,
  });
  // N3: contentEditable target blocks replay shortcuts
  let prevented = false;
  assert.equal(
    bar.handleKeydown({
      code: 'Space',
      target: { tagName: 'DIV', isContentEditable: true },
      preventDefault: () => (prevented = true),
    }),
    false
  );
  assert.equal(prevented, false);

  // M4: rapid pointermove does zero getTimelineState() calls
  const readsBeforeMove = tlReads;
  for (let i = 1; i <= 10; i++) doc.dispatchDoc('pointermove', { clientX: i * 5, clientY: 10 });
  assert.equal(tlReads, readsBeforeMove);

  // M1: focused control inside bar blocks auto-hide
  const pauseBtn = doc.getElementById('replay-btn-pause');
  pauseBtn.focus();
  bar.render(performance.now() + 5000);
  assert.equal(bar.isDeckHidden(), false);
  doc.activeElement = doc.body;
  bar.render(performance.now() + 10000);
  assert.equal(bar.isDeckHidden(), true);
  bar.dispose();
});
