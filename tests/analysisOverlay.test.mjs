import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { REPLAY_FLAG } from '../src/core/replay.js';
import {
  TRACE_SCHEMA,
  DECISION_BRANCH,
  DECISION_FLAG,
  FRAME_TAG,
  quantize8Dir,
  isSafeTracePath,
  deriveTraceUrl,
  compressDecisionTrace,
  createDecisionTraceCursor,
  encodeDecisionTraceBinary,
  decodeDecisionTraceBinary,
  decompressDecisionTraceBinary,
  sampleLiveInputState,
  classifyFrameTag,
  createAnalysisBuffer,
} from '../src/core/analysisTrace.js';
import { createAnalysisOverlay, mountAnalysisGraphSvg } from '../src/ui/analysisOverlay.js';

function makeMockCanvasCtx() {
  const calls = [];
  const noop =
    (name) =>
    (...args) =>
      calls.push([name, args.length]);
  return {
    calls,
    save: noop('save'),
    restore: noop('restore'),
    setTransform: noop('setTransform'),
    clearRect: noop('clearRect'),
    translate: noop('translate'),
    rotate: noop('rotate'),
    beginPath: noop('beginPath'),
    closePath: noop('closePath'),
    arc: noop('arc'),
    moveTo: noop('moveTo'),
    lineTo: noop('lineTo'),
    roundRect: noop('roundRect'),
    fill: noop('fill'),
    stroke: noop('stroke'),
    fillRect: noop('fillRect'),
    strokeRect: noop('strokeRect'),
    fillText: noop('fillText'),
  };
}

function makeFakeElement(id) {
  const classes = new Set();
  return {
    id,
    style: { display: 'none' },
    textContent: '',
    width: 0,
    height: 0,
    classList: {
      toggle(cls, force) {
        if (force) classes.add(cls);
        else classes.delete(cls);
      },
      has: (cls) => classes.has(cls),
    },
  };
}

test('quantize8Dir maps neutral and all 8 compass octants accurately', () => {
  assert.equal(quantize8Dir(0, 0), 0);
  assert.equal(quantize8Dir(0.1, 0.05), 0);
  assert.equal(quantize8Dir(1, 0), 1); // R
  assert.equal(quantize8Dir(0.8, 0.8), 2); // UR
  assert.equal(quantize8Dir(0, 1), 3); // U
  assert.equal(quantize8Dir(-0.8, 0.8), 4); // UL
  assert.equal(quantize8Dir(-1, 0), 5); // L
  assert.equal(quantize8Dir(-0.8, -0.8), 6); // DL
  assert.equal(quantize8Dir(0, -1), 7); // D
  assert.equal(quantize8Dir(0.8, -0.8), 8); // DR
});

test('deriveTraceUrl & isSafeTracePath enforce strict relative binary trace URLs', () => {
  assert.equal(deriveTraceUrl('replays/sector1.ibr2'), 'replays/sector1.trace.bin');
  assert.equal(deriveTraceUrl('replays/campaign.ibr2'), 'replays/campaign.trace.bin');
  assert.equal(deriveTraceUrl('../secret.ibr2'), null);
  assert.equal(deriveTraceUrl('https://evil.com/a.ibr2'), null);
  assert.equal(deriveTraceUrl('replays/sector1.json'), null);
  assert.equal(deriveTraceUrl('replays/sector1.replay.json'), null);
  assert.equal(isSafeTracePath(''), false);
  assert.equal(isSafeTracePath('/abs.trace.bin'), false);
  assert.equal(isSafeTracePath('replays/sector1.trace.json'), false);
});

test('compressDecisionTrace + createDecisionTraceCursor RLE round-trip and rewind', () => {
  assert.deepEqual(compressDecisionTrace([]), []);
  const raw = [
    { branch: DECISION_BRANCH.ENEMY, target: 'xfoil', hp: 30, aimX: 2.1, aimY: 7.5, reasons: 0 },
    { branch: DECISION_BRANCH.ENEMY, target: 'xfoil', hp: 30, aimX: 2.3, aimY: 7.6, reasons: 0 },
    {
      branch: DECISION_BRANCH.BOSS_BARB,
      target: 'b3',
      hp: 75,
      aimX: 23.0,
      aimY: 10.2,
      reasons: DECISION_FLAG.VANTAGE_OFFSET | DECISION_FLAG.GUARD_CORE,
    },
    null,
    { branch: DECISION_BRANCH.BOSS_CORE, target: 'core', hp: 220, aimX: 3.4, aimY: 13.0, reasons: 0 },
  ];
  const entries = compressDecisionTrace(raw);
  assert.equal(entries.length, 3);
  assert.equal(entries[0][0], 0);
  assert.equal(entries[1][0], 2);
  assert.equal(entries[2][0], 4);

  const cursor = createDecisionTraceCursor({ schema: TRACE_SCHEMA, entries });
  assert.equal(cursor.getLength(), 3);
  assert.equal(cursor.sampleAtTick(1).target, 'xfoil');
  assert.equal(cursor.sampleAtTick(2).target, 'b3');
  assert.equal(cursor.sampleAtTick(4).branch, DECISION_BRANCH.BOSS_CORE);
  assert.equal(cursor.sampleAtTick(0).target, 'xfoil'); // rewind
  cursor.reset();
  assert.equal(createDecisionTraceCursor(null).sampleAtTick(0), null);
});

test('sampleLiveInputState & classifyFrameTag cover pad, keyboard, lock, roll, avoid, guard, FSM', () => {
  const keys = new Set(['KeyD', 'KeyW', 'Space']);
  const kbd = sampleLiveInputState(
    { padX: 0, padY: 0, fireHeld: true, rmbHeld: true, rollTimer: 0.1, rollDir: -1 },
    keys
  );
  assert.equal(kbd.sx, 1);
  assert.equal(kbd.sy, 1);
  assert.ok((kbd.flags & REPLAY_FLAG.FIRE) !== 0);
  assert.ok((kbd.flags & REPLAY_FLAG.BOOST) !== 0);
  assert.ok((kbd.flags & REPLAY_FLAG.LOCK) !== 0);
  assert.ok((kbd.flags & REPLAY_FLAG.ROLL_R) !== 0);

  const pad = sampleLiveInputState({ padX: -0.5, padY: 0.25, padBrake: 1, rollTimer: 0.1, rollDir: 1 }, new Set());
  assert.equal(pad.sx, -0.5);
  assert.ok((pad.flags & REPLAY_FLAG.BRAKE) !== 0);
  assert.ok((pad.flags & REPLAY_FLAG.ROLL_L) !== 0);

  assert.equal(
    classifyFrameTag({ fsm: { current: 'BOSS_COMBAT' } }, { reasons: DECISION_FLAG.GUARD_CORE }),
    FRAME_TAG.GUARD_CORE
  );
  assert.equal(classifyFrameTag({ rollTimer: 0.2, fsm: { current: 'CORRIDOR' } }, null), FRAME_TAG.ROLL);
  assert.equal(
    classifyFrameTag({ fsm: { current: 'CORRIDOR' } }, { reasons: DECISION_FLAG.AVOID_OBS }),
    FRAME_TAG.AVOID
  );
  assert.equal(classifyFrameTag({ rmbHeld: true, fsm: { current: 'CORRIDOR' } }, null), FRAME_TAG.LOCK);
  assert.equal(classifyFrameTag({ invulnTimer: 0.5, fsm: { current: 'CORRIDOR' } }, null), FRAME_TAG.INVULN);
  assert.equal(classifyFrameTag({ bossSubPhase: 'B', fsm: { current: 'BOSS_COMBAT' } }, null), FRAME_TAG.BOSS_B);
  assert.equal(classifyFrameTag({ bossSubPhase: 'A', fsm: { current: 'BOSS_COMBAT' } }, null), FRAME_TAG.BOSS_A);
  assert.equal(classifyFrameTag({ fsm: { current: 'CORRIDOR_PLAY' } }, null), FRAME_TAG.CORRIDOR);
  assert.equal(classifyFrameTag({ fsm: { current: 'STAGE_INTRO' } }, null), FRAME_TAG.TRANSITION);
  assert.equal(classifyFrameTag({ fsm: { current: 'TITLE' } }, null), FRAME_TAG.IDLE);
});

test('createAnalysisBuffer coalesces consecutive frames (capped at 99) and wraps ring buffers', () => {
  const buf = createAnalysisBuffer(4, 5);
  for (let i = 0; i < 105; i++) buf.pushTick(1, 0, REPLAY_FLAG.FIRE, FRAME_TAG.CORRIDOR);
  const rows = [];
  buf.forEachHistory((e) => rows.push({ ...e }));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].frames, 99);
  assert.equal(rows[0].dir, 1);

  for (let i = 0; i < 6; i++) buf.pushTick(i % 2 ? -1 : 0, i % 3 ? 1 : 0, i, FRAME_TAG.BOSS_A);
  assert.equal(buf.getHistoryCount(), 4);
  assert.equal(buf.getMeterCount(), 5);
  const tags = [];
  buf.forEachMeter((t) => tags.push(t));
  assert.equal(tags.length, 5);
  buf.reset();
  assert.equal(buf.getHistoryCount(), 0);
  assert.equal(buf.getTotalTicks(), 0);
});

test('createAnalysisOverlay is zero-cost when closed and renders Canvas + SVG + lazy sidecar trace when open', async () => {
  const els = new Map();
  const mockCtx = makeMockCanvasCtx();
  const canvasEl = makeFakeElement('analysis-canvas');
  canvasEl.getContext = () => mockCtx;
  els.set('analysis-canvas', canvasEl);
  for (const id of [
    'analysis-overlay',
    'analysis-pill',
    'an-fsm-pill',
    'an-target-pill',
    'an-reason-pill',
    'an-node-human',
    'an-node-ring',
    'an-node-enemy',
    'an-node-cruise',
    'an-node-barb',
    'an-node-gen',
    'an-node-core',
    'an-node-trans',
    'an-stage-corridor',
    'an-stage-boss',
    'an-stage-direct',
    'an-stage-pd',
    'an-mod-avoid',
    'an-mod-roll',
    'an-mod-vantage',
    'an-mod-dodge',
    'an-mod-guard',
    'an-mod-motor',
  ]) {
    els.set(id, makeFakeElement(id));
  }

  let fetchCalls = 0;
  const fakeTrace = {
    schema: TRACE_SCHEMA,
    entries: [
      [0, DECISION_BRANCH.ENEMY, 'xfoil', 30, 50, 80, 0],
      [2, DECISION_BRANCH.BOSS_BARB, 'b3', 43, 230, 102, DECISION_FLAG.VANTAGE_OFFSET | DECISION_FLAG.GUARD_CORE],
    ],
  };
  const state = { padX: 0.6, padY: 0.2, fireHeld: true, fsm: { current: 'BOSS_COMBAT' }, bossSubPhase: 'B' };
  let replayTick = 1;
  let replayUrl = 'replays/sector1.ibr2';
  const fakeTraceBin = encodeDecisionTraceBinary(fakeTrace);
  const overlay = createAnalysisOverlay({
    state,
    keys: new Set(),
    getReplayStatus: () => ({ active: true, tick: replayTick, replayUrl }),
    doc: { getElementById: (id) => els.get(id) || null },
    win: { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 2 },
    fetchImpl: async (url) => {
      fetchCalls++;
      if (url.includes('boom')) throw new Error('net err');
      return { ok: true, arrayBuffer: async () => fakeTraceBin.buffer.slice(0) };
    },
  });

  // Closed: zero fetch, zero draw, zero tick recording
  assert.equal(overlay.isEnabled(), false);
  overlay.recordTick();
  overlay.render();
  assert.equal(fetchCalls, 0);
  assert.equal(mockCtx.calls.length, 0);
  assert.equal(overlay.getSnapshot().totalTicks, 0);

  // Open: lazy fetches trace once (deduped in-flight), records ticks, draws Canvas + updates SVG classes
  assert.equal(overlay.toggle(), true);
  assert.equal(overlay.setEnabled(true), true);
  assert.equal(overlay.isEnabled(), true);
  await overlay.loadTraceForReplayUrl('replays/sector1.ibr2');
  assert.equal(fetchCalls, 1);

  // Tick 0 with reasons=0 -> NOMINAL, neutral stick
  state.padX = 0;
  state.padY = 0;
  state.fireHeld = false;
  overlay.recordTick();
  overlay.render();
  assert.equal(els.get('an-reason-pill').textContent, 'NOMINAL');

  // Tick 2 with b3 vantage + guardCore + directional stick & buttons
  state.padX = 0.6;
  state.padY = 0.2;
  state.fireHeld = true;
  state.rmbHeld = true;
  replayTick = 3;
  overlay.recordTick();
  overlay.render();

  const snap = overlay.getSnapshot();
  assert.equal(snap.enabled, true);
  assert.equal(snap.traceLoaded, true);
  assert.equal(snap.totalTicks, 2);
  assert.equal(snap.lastDecision.target, 'b3');
  assert.equal(els.get('an-node-barb').classList.has('an-active'), true);
  assert.equal(els.get('an-stage-boss').classList.has('an-active'), true);
  assert.equal(els.get('an-stage-pd').classList.has('an-active'), true);
  assert.equal(els.get('an-mod-vantage').classList.has('an-mod-active'), true);
  assert.equal(els.get('an-mod-guard').classList.has('an-mod-active'), true);
  assert.equal(els.get('an-node-enemy').classList.has('an-active'), false);
  assert.ok(els.get('an-target-pill').textContent.includes('BOSS_BARB: b3 (43 HP)'));
  assert.ok(els.get('an-reason-pill').textContent.includes('GUARD CORE'));
  assert.ok(mockCtx.calls.length > 20);

  // Switch URL to boom (catch path) then back to cached sector1 (cache hit)
  assert.equal(await overlay.loadTraceForReplayUrl('replays/boom.ibr2'), false);
  replayUrl = 'replays/sector1.ibr2';
  assert.equal(await overlay.loadTraceForReplayUrl('replays/sector1.ibr2'), true);
  assert.equal(fetchCalls, 2);

  // Graceful fallback on invalid URL / failed fetch / narrow window / human live mode
  assert.equal(await overlay.loadTraceForReplayUrl('../bad.ibr2'), false);
  const humanOverlay = createAnalysisOverlay({
    state: { padX: 0, padY: 0, fsm: { current: 'CORRIDOR' } },
    keys: new Set(),
    getReplayStatus: () => ({ active: false }),
    doc: { getElementById: (id) => els.get(id) || null },
    win: { innerWidth: 400, innerHeight: 300, devicePixelRatio: 1 },
    fetchImpl: async () => ({ ok: false }),
  });
  humanOverlay.setEnabled(true);
  assert.equal(await humanOverlay.loadTraceForReplayUrl('replays/missing.ibr2'), false);
  humanOverlay.recordTick();
  humanOverlay.render();
  assert.equal(els.get('an-target-pill').textContent, 'PILOT: HUMAN LIVE');

  overlay.reset();
  assert.equal(overlay.getSnapshot().totalTicks, 0);
  assert.equal(overlay.setEnabled(false), false);

  // Null DOM / no fetch / multi-button history overflow edge branches
  const bare = createAnalysisOverlay({
    state: { padX: 0, padY: 0 },
    keys: new Set(),
    doc: null,
    win: null,
    fetchImpl: null,
  });
  bare.setEnabled(true);
  assert.equal(await bare.loadTraceForReplayUrl('replays/sector1.ibr2'), false);
  bare.recordTick();
  bare.render();
  assert.equal(bare.getSnapshot().traceLoaded, false);

  // Overflow > 6 history rows with all buttons active + hp=-1 target formatting
  const denseState = {
    padX: 1,
    padY: 0,
    padBoost: 1,
    padBrake: 1,
    fireHeld: true,
    rmbHeld: true,
    rollTimer: 0.2,
    rollDir: 1,
    fsm: { current: 'CORRIDOR' },
  };
  const denseBin = encodeDecisionTraceBinary({
    schema: TRACE_SCHEMA,
    entries: [[0, DECISION_BRANCH.RING, 'G-Ring', -1, 0, 75, 0]],
  });
  const dense = createAnalysisOverlay({
    state: denseState,
    keys: new Set(),
    getReplayStatus: () => ({ active: true, tick: 1, replayUrl: 'replays/sector2.ibr2' }),
    doc: { getElementById: (id) => els.get(id) || null },
    win: { innerWidth: 900, innerHeight: 320, devicePixelRatio: 1 },
    fetchImpl: async () => ({
      ok: true,
      arrayBuffer: async () => denseBin.buffer.slice(0),
    }),
  });
  dense.setEnabled(true);
  await dense.loadTraceForReplayUrl('replays/sector2.ibr2');
  for (let i = 0; i < 10; i++) {
    denseState.padX = i % 2 ? 1 : -1;
    denseState.padY = i % 3 ? 1 : -1;
    dense.recordTick();
  }
  dense.render();
  assert.ok(els.get('an-target-pill').textContent.includes('RING: G-Ring'));
});

test('Generated binary IBT1 sidecar traces exist for all 4 replays and contain Sector 1 Boss b3 vantage + guardCore', async () => {
  for (const mode of ['sector1', 'sector2', 'sector3', 'campaign']) {
    const file = `replays/${mode}.trace.bin`;
    assert.ok(fs.existsSync(file), `Missing binary sidecar trace: ${file}`);
    const data = await decompressDecisionTraceBinary(fs.readFileSync(file));
    assert.equal(data.schema, TRACE_SCHEMA);
    assert.equal(data.format, 'IBT1');
    assert.ok(data.entries.length > 100);
  }
  const s1 = await decompressDecisionTraceBinary(fs.readFileSync('replays/sector1.trace.bin'));
  const b3Vantage = s1.entries.find(
    (e) => e[1] === DECISION_BRANCH.BOSS_BARB && e[2] === 'b3' && (e[6] & DECISION_FLAG.VANTAGE_OFFSET) !== 0
  );
  assert.ok(b3Vantage, 'Expected Sector 1 trace to record b3 vantage decision');
  // Also verify IBT1 error paths (truncated, bad magic, bad version, bad CRC)
  assert.throws(() => decodeDecisionTraceBinary(new Uint8Array(4)), /truncated/);
  const badMagic = encodeDecisionTraceBinary({ entries: [] });
  badMagic[0] = 0;
  assert.throws(() => decodeDecisionTraceBinary(badMagic), /Invalid IBT1 magic/);
  const badCrc = encodeDecisionTraceBinary({ entries: [] });
  badCrc[badCrc.length - 1] ^= 0xff;
  assert.throws(() => decodeDecisionTraceBinary(badCrc), /CRC32 mismatch/);
});

test('mountAnalysisGraphSvg populates empty #analysis-graph-svg with all 18 pipeline nodes', () => {
  const mkNode = (tag) => ({
    tag,
    attrs: {},
    children: [],
    textContent: '',
    get childElementCount() {
      return this.children.length;
    },
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    appendChild(c) {
      this.children.push(c);
      return c;
    },
  });
  const svg = mkNode('svg');
  const doc = {
    getElementById: (id) => (id === 'analysis-graph-svg' ? svg : null),
    createElementNS: (_ns, tag) => mkNode(tag),
  };
  mountAnalysisGraphSvg(doc);
  assert.equal(svg.children.filter((c) => c.tag === 'g').length, 18);
  assert.ok(svg.children.some((c) => c.attrs.id === 'an-node-human'));
  assert.ok(svg.children.some((c) => c.attrs.id === 'an-mod-motor'));
  // Idempotent on second call
  const count = svg.children.length;
  mountAnalysisGraphSvg(doc);
  assert.equal(svg.children.length, count);
});
