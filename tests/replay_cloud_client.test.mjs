import { flushMicrotasks, createDeferred } from './helpers/asyncWait.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  IBR2_MAX_CLOUD_UPLOAD_BYTES,
  LIVE_FLAG,
  PERIODIC_CHECKPOINT_INTERVAL_TICKS,
  SIM_COMPAT_VERSION,
  checkSimVersionCompat,
  compressReplayBinary,
  createPeriodicCheckpointTracker,
  encodeReplayBinary,
  parseCloudReplayParam,
} from '../src/core/replayFormat.js';
import {
  KEEPALIVE_MAX_RAW_BYTES,
  MIN_INTERRUPTED_UPLOAD_TICKS,
  PLAYER_TOKEN_STORAGE_KEY,
  REPLAY_OUTBOX_STORAGE_KEY,
  createReplayCloudClient,
  generateRunId,
  getOrCreatePlayerToken,
  shouldEnableReplayCloud,
} from '../src/app/replayCloud.js';
import { createReplayController } from '../src/app/replayController.js';
import { createReplayRecorder, LAST_REPLAY_STORAGE_KEY } from '../src/app/replayRecorder.js';
import { createReplaySessionActions } from '../src/app/replaySession.js';
import { createReplayBar } from '../src/ui/replayBar.js';
import {
  createReplayHistoryModal,
  formatReplayDate,
  formatReplayDurationMs,
  formatReplayScore,
} from '../src/ui/replayHistoryModal.js';
import { formatCloudReplayFilename } from '../src/ui/replayFileIo.js';
import { createStartScreenController } from '../src/ui/startScreen.js';
import { createEndScreenController } from '../src/ui/endScreen.js';
import { createUiShell } from '../src/ui/uiShell.js';
import { createCommandBus, CMD } from '../src/core/commandBus.js';
import { bindInputHandlers } from '../src/input/keyboardMouse.js';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { SESSION_STATE } from '../src/core/sessionFsm.js';

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeFakeRecording({ ticks = 120, seed = 42, score = 12345, simVersion = SIM_COMPAT_VERSION } = {}) {
  return {
    format: 'IBR2',
    seed,
    startLevel: 1,
    tickHz: 60,
    totalTicks: ticks,
    debrisBudgetMode: 'desktop',
    jumpToBoss: false,
    fixedVisualStep: false,
    sx: new Int16Array(ticks),
    sy: new Int16Array(ticks),
    boost: new Uint8Array(ticks),
    brake: new Uint8Array(ticks),
    flags: new Uint16Array(ticks).fill(LIVE_FLAG.FIRE),
    meta: {
      simVersion,
      buildVersion: '0.5.0',
      commitShort: 'deadbee',
      finalScore: score,
      endFsm: 'VICTORY',
      gpuProfile: 'DESKTOP_HIGH',
      recordedAt: '2026-12-03T11:30:00.000Z',
    },
  };
}

function makeMockElement(tag = 'div', id = '') {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id,
    type: '',
    title: '',
    value: '',
    disabled: false,
    textContent: '',
    style: {},
    dataset: {},
    children,
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => {
        const next = typeof force === 'boolean' ? force : !classes.has(c);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
      contains: (c) => classes.has(c),
    },
    get className() {
      return [...classes].join(' ');
    },
    set className(v) {
      classes.clear();
      String(v || '')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((x) => classes.add(x));
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    appendChild: (c) => {
      children.push(c);
      return c;
    },
    replaceChildren: (...nodes) => {
      children.length = 0;
      children.push(...nodes);
    },
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener: (ev, fn) => {
      const arr = listeners.get(ev);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx !== -1) arr.splice(idx, 1);
    },
    dispatchEvent: (ev) => {
      const arr = listeners.get(ev.type) || [];
      for (const fn of arr) fn(ev);
    },
    click: () => {
      const arr = listeners.get('click') || [];
      for (const fn of arr) fn({ target: el, preventDefault: () => {} });
    },
    focus: () => {
      if (el._doc) el._doc.activeElement = el;
    },
    blur: () => {},
    remove: () => {},
    contains: (node) => node === el || children.some((c) => c === node || c.contains?.(node)),
    querySelectorAll: (sel) => {
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (sel.includes('button') && c.tagName === 'BUTTON' && !c.disabled) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
  };
  return el;
}

function makeMockDoc() {
  const byId = new Map();
  const doc = {
    activeElement: null,
    body: makeMockElement('body'),
    documentElement: makeMockElement('html'),
    register: (id, tag = 'div', cls = []) => {
      const el = makeMockElement(tag, id);
      el._doc = doc;
      cls.forEach((c) => el.classList.add(c));
      byId.set(id, el);
      return el;
    },
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => {
      const el = makeMockElement(tag);
      el._doc = doc;
      return el;
    },
    createElementNS: (_ns, tag) => {
      const el = makeMockElement(tag);
      el._doc = doc;
      return el;
    },
    createTextNode: (t) => String(t),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return doc;
}

test('core replayFormat cloud param parsing & simVersion compatibility helpers', () => {
  assert.equal(parseCloudReplayParam('cloud:0123456789abcdef01234567'), '0123456789abcdef01234567');
  assert.equal(parseCloudReplayParam('  CLOUD:ABCDEF0123456789  '), 'abcdef0123456789');
  assert.equal(parseCloudReplayParam('cloud:short'), null);
  assert.equal(parseCloudReplayParam('cloud:../secret'), null);
  assert.equal(parseCloudReplayParam('replays/sector1.ibr2'), null);
  assert.equal(parseCloudReplayParam(null), null);

  const ok = checkSimVersionCompat(SIM_COMPAT_VERSION);
  assert.equal(ok.compatible, true);
  assert.equal(ok.badge, `SIM v${SIM_COMPAT_VERSION}`);
  assert.equal(ok.warning, '');

  const mismatch = checkSimVersionCompat(SIM_COMPAT_VERSION + 2);
  assert.equal(mismatch.compatible, false);
  assert.match(mismatch.badge, /⚠/);
  assert.match(mismatch.warning, /DESYNC POSSIBLE/);

  assert.equal(checkSimVersionCompat('invalid').replaySimVersion, 1);
});

test('replayCloud identity token, eligibility rules, upload, offline outbox retry & download', async () => {
  const storage = makeStorage();
  const tok1 = getOrCreatePlayerToken({ storage });
  assert.match(tok1, /^[a-f0-9]{64}$/);
  assert.equal(getOrCreatePlayerToken({ storage }), tok1);

  // Corrupt stored token triggers fresh generation
  storage.setItem(PLAYER_TOKEN_STORAGE_KEY, 'bad!');
  const tok2 = getOrCreatePlayerToken({ storage });
  assert.notEqual(tok2, 'bad!');
  assert.match(tok2, /^[a-f0-9]{64}$/);

  // Fallback without crypto.getRandomValues
  const fallbackRunId = generateRunId({});
  assert.match(fallbackRunId, /^run_[a-z0-9]+_[a-f0-9]{16}$/);

  const prodWin = { location: { protocol: 'https:', hostname: 'game.example.com' } };
  const localWin = { location: { protocol: 'http:', hostname: '127.0.0.1' } };
  const fileWin = { location: { protocol: 'file:', hostname: '' } };
  assert.equal(shouldEnableReplayCloud({ settings: { replayCloud: true }, win: prodWin, nav: {} }), true);
  assert.equal(shouldEnableReplayCloud({ settings: { replayCloud: false }, win: prodWin, nav: {} }), false);
  assert.equal(shouldEnableReplayCloud({ settings: { replayCloud: true }, win: localWin, nav: {} }), false);
  assert.equal(shouldEnableReplayCloud({ settings: { replayCloud: true }, win: fileWin, nav: {} }), false);
  assert.equal(
    shouldEnableReplayCloud({ settings: { replayCloud: true }, win: prodWin, nav: { webdriver: true } }),
    false
  );
  assert.equal(
    shouldEnableReplayCloud({
      settings: { replayCloud: true },
      win: localWin,
      nav: { webdriver: true },
      urlParams: new URLSearchParams('replayCloud=1'),
    }),
    true
  );
  assert.equal(
    shouldEnableReplayCloud({
      settings: { replayCloud: true },
      win: prodWin,
      nav: {},
      urlParams: new URLSearchParams('capture=1'),
    }),
    false
  );

  // Outbox enqueue on 503 / offline -> retry on online event -> 201 success
  const syncEvents = [];
  const winListeners = new Map();
  const win = {
    location: { protocol: 'https:', hostname: 'game.example.com' },
    addEventListener: (ev, fn) => winListeners.set(ev, fn),
    removeEventListener: (ev) => winListeners.delete(ev),
  };
  let online = true;
  const nav = {
    get onLine() {
      return online;
    },
  };
  let mode = 'fail503';
  const requests = [];
  let uploadedBytes = null;
  const fetchFn = async (url, init) => {
    requests.push({ url: String(url), method: init.method, headers: init.headers, credentials: init.credentials });
    if (init.method === 'POST') {
      if (mode === 'fail503') {
        return { ok: false, status: 503, json: async () => ({ ok: false, error: 'unavailable' }) };
      }
      if (mode === 'reject422') {
        return { ok: false, status: 422, json: async () => ({ ok: false, error: 'invalid_magic' }) };
      }
      const file = init.body.get('replay');
      uploadedBytes = new Uint8Array(await file.arrayBuffer());
      assert.equal(init.body.get('session_id'), 'sess_abc12345');
      assert.equal(init.body.get('write_key'), 'wk_' + 'a'.repeat(16));
      assert.equal(init.body.get('device_type'), 'mobile');
      return {
        ok: true,
        status: 201,
        json: async () => ({ ok: true, created: true, replay: { id: 'abcdef0123456789abcdef01' } }),
      };
    }
    if (String(url).includes('action=list')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          total: 1,
          replays: [
            {
              id: 'abcdef0123456789abcdef01',
              run_id: 'run_test_01',
              sector_id: 1,
              score: 12345,
              duration_ms: 2000,
              outcome: 'VICTORY',
              sim_version: 1,
              app_version: '0.5.0',
              created_at: '2026-12-03T11:30:00Z',
            },
          ],
        }),
      };
    }
    if (String(url).includes('action=download') || String(url).includes('action=ghost')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'X-IB-Replay-Sim-Version': '1', 'X-IB-Replay-Sha256': 'aa'.repeat(32) }),
        arrayBuffer: async () => uploadedBytes.buffer.slice(0),
      };
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const cloud = createReplayCloudClient({
    settings: { replayCloud: true },
    getUploadContext: () => ({
      telemetryActive: true,
      sessionId: 'sess_abc12345',
      writeKey: 'wk_' + 'a'.repeat(16),
      deviceType: 'mobile',
      gpuProfile: 'TBDR_MOBILE',
    }),
    bootDelayMs: 5,
    win,
    nav,
    storage,
    fetchFn,
    onSyncStatusChange: (s) => syncEvents.push(s.status),
  });

  // 1) Transient 503 queues into outbox
  const rec = makeFakeRecording();
  const res1 = await cloud.uploadNow({ recording: rec, runId: 'run_retry_01' });
  assert.equal(res1.ok, false);
  assert.equal(res1.queued, true);
  assert.equal(cloud.listPendingOutbox().length, 1);
  assert.ok(cloud.readPendingOutboxBytes('run_retry_01') instanceof Uint8Array);

  // 2) Offline flush skips cleanly
  online = false;
  const offFlush = await cloud.flushOutbox();
  assert.equal(offFlush.offline, true);
  const offList = await cloud.listMyReplays();
  assert.equal(offList.offline, true);
  assert.equal(offList.pending.length, 1);

  // 3) Back online -> retry succeeds & empties outbox
  online = true;
  mode = 'ok';
  const flushed = await cloud.flushOutbox();
  assert.equal(flushed.ok, true);
  assert.equal(flushed.flushed, 1);
  assert.equal(flushed.remaining, 0);
  assert.equal(storage.getItem(REPLAY_OUTBOX_STORAGE_KEY), null);

  // 4) Non-retryable 422 drops without queueing
  mode = 'reject422';
  const res422 = await cloud.uploadNow({ recording: rec, runId: 'run_bad_0001' });
  assert.equal(res422.ok, false);
  assert.equal(res422.status, 422);
  assert.equal(cloud.listPendingOutbox().length, 0);

  // 5) Oversize payload (>512 KiB) rejected client-side
  const huge = new Uint8Array(IBR2_MAX_CLOUD_UPLOAD_BYTES + 10);
  const resHuge = await cloud.uploadNow({ recording: rec, compressedBytes: huge, runId: 'run_huge_001' });
  assert.equal(resHuge.ok, false);
  assert.equal(resHuge.status, 413);

  // 6) Schedule deferred upload
  mode = 'ok';
  const sched = await cloud.scheduleRunUpload({ recording: rec, runId: 'run_sched_01' });
  assert.equal(sched.ok, true);

  // 7) List replays (player header) & download (player header vs admin same-origin cookie)
  const listed = await cloud.listMyReplays();
  assert.equal(listed.ok, true);
  assert.equal(listed.replays.length, 1);

  const dlPlayer = await cloud.downloadReplay('abcdef0123456789abcdef01', { scope: 'player' });
  assert.equal(dlPlayer.ok, true);
  assert.equal(dlPlayer.simVersion, 1);
  const lastPlayerReq = requests[requests.length - 1];
  assert.equal(lastPlayerReq.credentials, 'same-origin');
  assert.equal(lastPlayerReq.headers['X-IB-Player-Token'], cloud.getPlayerToken());
  assert.ok(
    requests.every((r) => r.credentials === 'same-origin'),
    'All same-origin replay API requests must use credentials: same-origin for host WAF challenge cookies'
  );

  const dlAdmin = await cloud.downloadReplay('abcdef0123456789abcdef01', { scope: 'admin' });
  assert.equal(dlAdmin.ok, true);
  const lastAdminReq = requests[requests.length - 1];
  assert.equal(lastAdminReq.credentials, 'same-origin');
  assert.equal(lastAdminReq.headers, undefined);

  const dlGhost = await cloud.downloadReplay('abcdef0123456789abcdef01', { scope: 'ghost' });
  assert.equal(dlGhost.ok, true);
  const lastGhostReq = requests[requests.length - 1];
  assert.match(lastGhostReq.url, /[?&]action=ghost&id=abcdef0123456789abcdef01$/);
  assert.equal(lastGhostReq.credentials, 'same-origin');
  assert.equal(lastGhostReq.headers, undefined);

  const dlBad = await cloud.downloadReplay('../evil');
  assert.equal(dlBad.ok, false);
  assert.equal(dlBad.status, 400);

  // Trigger boot ready + online listener + dispose
  cloud.noteBootReady();
  winListeners.get('online')?.();
  cloud.dispose();
  assert.ok(syncEvents.includes('queued'));
  assert.ok(syncEvents.includes('synced'));
});

test('replayController.loadCloudReplay, replaySession.playCloudReplay & replayBar simVersion mismatch warning', async () => {
  const state = {
    score: 0,
    shield: 100,
    level: 1,
    simTime: 0,
    fsm: { current: GAME_STATE.TITLE },
    session: { current: SESSION_STATE.REPLAY_PLAYING },
    debugSpeedMul: 1,
    userPaused: false,
    debugClockPaused: false,
  };
  const keys = new Set();
  const sim = {
    startMission: () => {},
    stepPhysics: () => {},
    outbox: { clear: () => {} },
  };
  const replay = createReplayController({ state, keys, sim });
  const mismatchRec = makeFakeRecording({ simVersion: SIM_COMPAT_VERSION + 3 });
  const gzBytes = await compressReplayBinary(mismatchRec);

  let startedDecoded = null;
  const fakeRecorder = {
    decodeReplayBytes: async (b) => {
      assert.ok(b instanceof Uint8Array);
      return mismatchRec;
    },
    startReplayFromBytes: async (decoded) => {
      startedDecoded = decoded;
      return { ok: true, mode: 'replay', seed: decoded.seed, totalTargetTicks: decoded.totalTicks };
    },
    getStatus: () => ({
      mode: 'replay',
      tick: 30,
      totalTicks: 120,
      startLevel: 1,
      seed: 42,
      seeking: false,
      ended: false,
      checkpoints: [],
      simCompat: checkSimVersionCompat(mismatchRec.meta.simVersion),
    }),
    stop: () => {},
    isReplaying: () => true,
  };
  const fakeCloud = {
    downloadReplay: async (id) => ({
      ok: true,
      id,
      bytes: gzBytes,
      simVersion: SIM_COMPAT_VERSION + 3,
    }),
  };

  let barController = null;
  let downloaded = null;
  const uiShell = {
    endScreen: { hide: () => {} },
    pauseMenu: { closeModal: () => {} },
    closeReplaysModal: () => {},
    showReplayNotice: () => {},
    downloadReplayFile: (bytes, filename) => {
      downloaded = { bytes, filename };
    },
    syncReplayButtons: () => {},
  };

  const actions = createReplaySessionActions({
    state,
    uiShell,
    audio: {
      init: () => {},
      ensureLevel2Scores: async () => {},
      setSilentSeek: () => {},
      setPauseDuck: () => {},
      setSimSpeed: () => {},
    },
    getReplay: () => replay,
    getReplayRecorder: () => fakeRecorder,
    getReplayCloud: () => fakeCloud,
    getAppController: () => ({ returnToMissionSelect: () => {} }),
    getLoopRef: () => ({ flushResumeClock: () => {} }),
    mountReplayBar: async (_restart, ctl) => {
      barController = ctl;
    },
    disposeReplayBar: () => {},
  });

  const playRes = await actions.playCloudReplay({ id: '0123456789abcdef01234567' });
  assert.equal(playRes.ok, true);
  assert.equal(playRes.simCompat.compatible, false);
  assert.equal(startedDecoded, mismatchRec);
  assert.ok(barController);

  // Verify replayBar renders amber simVersion mismatch warning banner
  const doc = makeMockDoc();
  const bar = createReplayBar({
    doc,
    state,
    controller: barController,
    audio: { getBgmState: () => ({ trackKey: 'level1', songTimeSec: 0.5, audioCtxState: 'running' }) },
  });
  const badge = bar.element.children.find((c) => c.id === 'replay-audio-badge');
  assert.match(badge.textContent, /SIM v\d+ ≠ v\d+ — DESYNC POSSIBLE/);
  assert.equal(badge.style.color, '#ffb020');
  bar.dispose();

  // Verify cloud download helper
  const dlRes = await actions.downloadCloudReplay('0123456789abcdef01234567', {
    filename: formatCloudReplayFilename({ id: '0123456789abcdef01234567', sector_id: 2, score: 9900 }),
  });
  assert.equal(dlRes.ok, true);
  assert.equal(downloaded.filename, 'iron-bastion-s2-9900-0123456789abcdef.ibr2');
});

test('createReplayHistoryModal renders server & queued runs, plays 1-click, honors Escape unwind & focus restore', async () => {
  assert.equal(formatReplayDate('2026-12-03T11:30:00Z').length, 11);
  assert.equal(formatReplayDate('invalid'), '--/-- --:--');
  assert.equal(formatReplayDurationMs(95000), '01:35');
  assert.equal(formatReplayScore(4250), '004250');

  const doc = makeMockDoc();
  const triggerBtn = doc.register('btn-my-replays', 'button');
  const overlay = doc.register('my-replays-modal', 'div');
  const listEl = doc.register('my-replays-list', 'div');
  const statusChip = doc.register('my-replays-status-chip', 'span');
  const emptyEl = doc.register('my-replays-empty', 'div', ['is-hidden']);
  const refreshBtn = doc.register('btn-my-replays-refresh', 'button');
  const importBtn = doc.register('btn-my-replays-import', 'button');
  const closeBtn = doc.register('btn-my-replays-close', 'button');
  overlay.appendChild(refreshBtn);
  overlay.appendChild(importBtn);
  overlay.appendChild(closeBtn);
  overlay.appendChild(listEl);

  const played = [];
  const downloaded = [];
  const deleted = [];
  let importOpened = 0;
  let flushCalls = 0;
  let serverPayload = {
    ok: true,
    offline: false,
    total: 2,
    pending: [
      {
        id: 'run_pending_01',
        run_id: 'run_pending_01',
        pending: true,
        sector_id: 3,
        score: 7777,
        duration_ms: 15000,
        outcome: 'GAME_OVER',
        sim_version: SIM_COMPAT_VERSION,
        app_version: '0.5.0',
        created_at: '2026-12-03T11:45:00Z',
      },
    ],
    replays: [
      {
        id: 'abcdef0123456789abcdef01',
        run_id: 'run_srv_01',
        sector_id: 1,
        score: 42500,
        duration_ms: 61000,
        outcome: 'VICTORY',
        sim_version: SIM_COMPAT_VERSION,
        app_version: '0.5.0',
        created_at: '2026-12-03T11:30:00Z',
      },
      {
        id: 'abcdef0123456789abcdef02',
        run_id: 'run_srv_02',
        sector_id: 2,
        score: 9100,
        duration_ms: 33000,
        outcome: 'GAME_OVER',
        sim_version: SIM_COMPAT_VERSION + 1,
        app_version: '0.4.0',
        created_at: '2026-12-02T09:15:00Z',
      },
    ],
  };

  const modal = createReplayHistoryModal({
    doc,
    listReplays: async () => serverPayload,
    flushOutbox: async () => {
      flushCalls++;
      return { ok: true, flushed: 0, remaining: 1 };
    },
    isCloudEnabled: () => true,
    onPlayReplay: (r) => played.push(r.id),
    onDownloadReplay: (r) => downloaded.push(r.id),
    onDeleteReplay: async (r) => {
      deleted.push(r.id);
      serverPayload = {
        ...serverPayload,
        replays: serverPayload.replays.filter((x) => x.id !== r.id),
      };
    },
    onOpenImport: () => importOpened++,
  });

  triggerBtn.focus();
  assert.equal(modal.open(), true);
  assert.equal(modal.isOpen(), true);
  assert.equal(overlay.classList.contains('active'), true);

  await flushMicrotasks();
  assert.equal(flushCalls, 1, 'Pending outbox must flush transparently when opening modal');
  assert.equal(listEl.children.length, 3);
  assert.match(statusChip.textContent, /CLOUD · 2 \/ 20 · 1 QUEUED/);

  // Click Play, Download & Delete on first server row (index 1)
  const rowButtons = listEl.children[1].querySelectorAll('button');
  assert.equal(rowButtons.length, 3, 'Each row must expose Play, Download, and Delete (no manual Sync)');
  rowButtons[0].click();
  rowButtons[1].click();
  assert.deepEqual(played, ['abcdef0123456789abcdef01']);
  assert.deepEqual(downloaded, ['abcdef0123456789abcdef01']);

  rowButtons[2].click();
  await flushMicrotasks();
  assert.deepEqual(deleted, ['abcdef0123456789abcdef01']);
  assert.equal(listEl.children.length, 2, 'Deleted row must disappear from player list');

  importBtn.click();
  assert.equal(importOpened, 1);

  // Tab, Home/End, ArrowUp/Down (row-to-row) & ArrowLeft/Right (intra-row PLAY <-> Download <-> Delete)
  const key = (code, extra = {}) => ({ code, preventDefault: () => {}, ...extra });
  assert.equal(modal.handleKeydown(key('Home')), true);
  assert.equal(doc.activeElement, refreshBtn, 'Home focuses first modal button');
  assert.equal(modal.handleKeydown(key('End')), true);
  const lastRowBtns = listEl.children[1].querySelectorAll('button');
  assert.equal(doc.activeElement, lastRowBtns[2], 'End focuses last modal button');
  assert.equal(modal.handleKeydown(key('ArrowLeft')), true);
  assert.equal(doc.activeElement, lastRowBtns[1], 'ArrowLeft moves Delete -> Download within same row');
  assert.equal(modal.handleKeydown(key('ArrowLeft')), true);
  assert.equal(doc.activeElement, lastRowBtns[0], 'ArrowLeft moves Download -> PLAY within same row');
  assert.equal(modal.handleKeydown(key('ArrowLeft')), true);
  assert.equal(doc.activeElement, lastRowBtns[2], 'ArrowLeft wraps PLAY -> Delete within same row');
  assert.equal(modal.handleKeydown(key('ArrowRight')), true);
  assert.equal(doc.activeElement, lastRowBtns[0], 'ArrowRight wraps Delete -> PLAY within same row');
  assert.equal(modal.handleKeydown(key('ArrowUp')), true);
  assert.equal(
    doc.activeElement,
    listEl.children[0].querySelectorAll('button')[0],
    'ArrowUp moves to previous row'
  );
  assert.equal(modal.handleKeydown(key('ArrowDown')), true);
  assert.equal(doc.activeElement, lastRowBtns[0], 'ArrowDown moves to next row');
  assert.equal(modal.handleKeydown(key('Tab', { shiftKey: true })), true);
  assert.equal(modal.handleKeydown(key('KeyX')), false);

  // Gamepad navigation: Down into rows, Right across row actions, A activates Play/Download/Delete, B closes
  closeBtn.focus();
  assert.equal(modal.navigateGamepad(0, 1), true);
  const firstRowBtns = listEl.children[0].querySelectorAll('button');
  assert.equal(doc.activeElement, firstRowBtns[0], 'Moving down from header lands on first row PLAY');
  assert.equal(modal.navigateGamepad(0, 1), true);
  const secondRowBtns = listEl.children[1].querySelectorAll('button');
  assert.equal(doc.activeElement, secondRowBtns[0]);
  assert.equal(modal.activateGamepad(), true);
  assert.equal(played.at(-1), 'abcdef0123456789abcdef02');
  assert.equal(modal.navigateGamepad(1, 0), true);
  assert.equal(doc.activeElement, secondRowBtns[1], 'Right moves from PLAY to Download');
  assert.equal(modal.activateGamepad(), true);
  assert.equal(downloaded.at(-1), 'abcdef0123456789abcdef02');
  assert.equal(modal.navigateGamepad(1, 0), true);
  assert.equal(doc.activeElement, secondRowBtns[2], 'Right moves from Download to Delete');
  assert.equal(modal.activateGamepad(), true);
  await flushMicrotasks();
  assert.equal(deleted.at(-1), 'abcdef0123456789abcdef02');
  assert.equal(doc.activeElement, listEl.children[0].querySelectorAll('button')[0], 'Focus recovers after delete');
  assert.equal(modal.backGamepad(), true);
  assert.equal(modal.isOpen(), false);
  assert.equal(doc.activeElement, triggerBtn);
  assert.equal(modal.navigateGamepad(0, 1), false);
  assert.equal(modal.activateGamepad(), false);

  // Reopen & verify Escape closes modal & restores focus to triggerBtn
  triggerBtn.focus();
  modal.open();
  await flushMicrotasks();
  assert.equal(modal.handleKeydown({ code: 'Escape', preventDefault: () => {} }), true);
  assert.equal(modal.isOpen(), false);
  assert.equal(doc.activeElement, triggerBtn);

  // Offline empty state
  serverPayload = { ok: false, offline: true, total: 0, pending: [], replays: [] };
  modal.open();
  await flushMicrotasks();
  assert.equal(statusChip.textContent, 'OFFLINE');
  assert.equal(emptyEl.classList.contains('is-hidden'), false);
  assert.match(emptyEl.textContent, /offline/i);
  modal.close({ restoreFocus: false });
});

test('Escape unwind hierarchy & modal input isolation use real createReplayHistoryModal across TITLE and VICTORY', () => {
  const doc = makeMockDoc();
  doc.register('btn-my-replays', 'button');
  doc.register('btn-end-my-replays', 'button');
  doc.register('my-replays-badge', 'span', ['is-hidden']);
  doc.register('end-replay-sync-status', 'span', ['is-hidden']);
  const overlay = doc.register('my-replays-modal', 'div');
  const listEl = doc.register('my-replays-list', 'div');
  doc.register('my-replays-status-chip', 'span');
  doc.register('my-replays-empty', 'div', ['is-hidden']);
  doc.register('btn-my-replays-sync', 'button', ['is-hidden']);
  doc.register('btn-my-replays-refresh', 'button');
  doc.register('btn-my-replays-import', 'button');
  const closeBtn = doc.register('btn-my-replays-close', 'button');
  overlay.appendChild(closeBtn);
  overlay.appendChild(listEl);

  const bus = createCommandBus();
  const events = [];
  bus.handle(CMD.REPLAY_OPEN_HISTORY, () => events.push('open_history'));
  bus.handle(CMD.MISSION_START, () => events.push('mission_start'));
  bus.handle(CMD.MISSION_RETRY, () => events.push('mission_retry'));
  bus.handle(CMD.MISSION_ABORT, () => events.push('abort'));
  bus.handle(CMD.SETTINGS_TOGGLE, () => events.push('settings'));

  const startScreen = createStartScreenController({ doc, storage: makeStorage() });
  const endScreen = createEndScreenController({ doc, storage: makeStorage() });
  const ui = createUiShell({ commandBus: bus, startScreen, endScreen, doc });

  ui.syncCloudBadge(4);
  assert.equal(doc.getElementById('my-replays-badge').textContent, '4');
  assert.equal(doc.getElementById('my-replays-badge').classList.contains('is-hidden'), false);

  ui.syncCloudStatus({ status: 'synced' });
  assert.equal(doc.getElementById('end-replay-sync-status').textContent, 'CLOUD SYNCED');
  assert.equal(doc.getElementById('end-replay-sync-status').classList.contains('is-ok'), true);

  ui.syncCloudStatus({ status: 'queued', offline: true });
  assert.equal(doc.getElementById('end-replay-sync-status').textContent, 'OFFLINE · QUEUED');
  assert.equal(doc.getElementById('end-replay-sync-status').classList.contains('is-warn'), true);

  ui.syncCloudStatus({ status: 'queued', offline: false });
  assert.equal(doc.getElementById('end-replay-sync-status').textContent, 'CLOUD RETRY QUEUED');
  assert.equal(doc.getElementById('end-replay-sync-status').classList.contains('is-warn'), true);

  let replayPopoverOpen = true;
  ui.attachReplayBar({
    handleEscape: () => {
      if (!replayPopoverOpen) return false;
      replayPopoverOpen = false;
      events.push('close_replay_popover');
      return true;
    },
  });
  const realModal = createReplayHistoryModal({
    doc,
    listReplays: async () => ({ ok: true, offline: false, replays: [], pending: [], total: 0 }),
  });
  ui.attachReplaysModal(realModal);
  realModal.open();
  assert.equal(realModal.isOpen(), true);
  assert.equal(ui.navigateReplaysGamepad(0, 1), true);
  assert.equal(ui.activateReplaysGamepad(), true);
  if (!realModal.isOpen()) realModal.open();
  assert.equal(ui.backReplaysGamepad(), true);
  realModal.open();

  const state = {
    fsm: { current: GAME_STATE.TITLE },
    endScreenGuardTimer: 0,
    session: { current: SESSION_STATE.TITLE_IDLE },
  };
  const winListeners = new Map();
  const prevWin = globalThis.window;
  globalThis.window = {
    addEventListener: (ev, fn) => winListeners.set(ev, fn),
    removeEventListener: () => {},
  };
  try {
    bindInputHandlers({
      state,
      kin: {},
      keys: new Set(),
      renderer: { domElement: makeMockElement('canvas') },
      sound: { playUiClick: () => {} },
      sim: {},
      photo: { togglePhotoMode: () => {} },
      ui,
      commandBus: bus,
    });
    const onKeyDown = winListeners.get('keydown');
    assert.ok(onKeyDown);

    // Real modal open on TITLE must swallow menu/launch shortcuts & gamepad nav behind modal
    onKeyDown({ code: 'Digit2', preventDefault: () => {} });
    onKeyDown({ code: 'Enter', preventDefault: () => {} });
    onKeyDown({ code: 'Space', preventDefault: () => {} });
    assert.equal(ui.navigateStartGamepad(1, 0), null);
    assert.equal(ui.activateStartGamepad(), false);

    // Same on VICTORY endScreen: Enter/Space must NOT trigger MISSION_RETRY behind modal
    state.fsm.current = GAME_STATE.VICTORY;
    onKeyDown({ code: 'Enter', preventDefault: () => {} });
    onKeyDown({ code: 'Space', preventDefault: () => {} });
    assert.deepEqual(events, [], 'No mission launch or retry may fire while My Replays modal is open');

    // 1st Escape: closes replayBar popover first (even while real replays modal is open)
    onKeyDown({ code: 'Escape', preventDefault: () => {} });
    assert.equal(replayPopoverOpen, false);
    assert.equal(realModal.isOpen(), true, '1st Escape must close replayBar popover before My Replays modal');

    // 2nd Escape: closes real My Replays modal (does NOT dismiss endScreen!)
    onKeyDown({ code: 'Escape', preventDefault: () => {} });
    assert.equal(realModal.isOpen(), false);
    assert.deepEqual(events, ['close_replay_popover']);

    // 3rd Escape: now dismisses Victory endScreen via MISSION_ABORT
    onKeyDown({ code: 'Escape', preventDefault: () => {} });
    assert.deepEqual(events, ['close_replay_popover', 'abort']);
  } finally {
    globalThis.window = prevWin;
  }
});

test('End-of-run main-thread A/B microbenchmark: deferred snapshot+upload vs synchronous encode+b64', async () => {
  // Simulate a 5-minute 60Hz run (18,000 ticks = 144 KB raw SoA)
  const ticks = 18000;
  const rec = makeFakeRecording({ ticks });
  const rawSync = () => {
    const bin = encodeReplayBinary(rec);
    let s = '';
    for (let i = 0; i < bin.byteLength; i += 8192) {
      s += String.fromCharCode(...bin.subarray(i, Math.min(i + 8192, bin.byteLength)));
    }
    return btoa(s).length;
  };
  const deferredSyncCost = () => {
    // Only the synchronous part executed during onMissionEnd() before yielding to paint
    const copy = {
      ...rec,
      meta: { ...rec.meta },
      sx: rec.sx.slice(),
      sy: rec.sy.slice(),
      boost: rec.boost.slice(),
      brake: rec.brake.slice(),
      flags: rec.flags.slice(),
    };
    return copy.sx.length;
  };

  // Warmup
  rawSync();
  deferredSyncCost();

  const iters = 30;
  const t0 = performance.now();
  for (let i = 0; i < iters; i++) rawSync();
  const baselineMs = (performance.now() - t0) / iters;

  const t1 = performance.now();
  for (let i = 0; i < iters; i++) deferredSyncCost();
  const deferredMs = (performance.now() - t1) / iters;

  assert.ok(deferredMs < 2.0, `Expected <2ms main-thread sync cost at end of run, got ${deferredMs.toFixed(3)}ms`);
  assert.ok(
    deferredMs < baselineMs,
    `Expected deferred snapshot (${deferredMs.toFixed(3)}ms) faster than sync encode+b64 (${baselineMs.toFixed(3)}ms)`
  );
});

test('replayCloud edge cases: network throws, corrupt outbox, quota eviction, disabled/empty guards & boot flush', async (t) => {
  // Corrupt outbox JSON & invalid base64 item
  const storage = makeStorage({
    [REPLAY_OUTBOX_STORAGE_KEY]: '{not-json',
  });
  let throwNet = true;
  let idleCb = null;
  const win = {
    location: { protocol: 'https:', hostname: 'game.example.com' },
    requestIdleCallback: (fn) => {
      idleCb = fn;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const cloud = createReplayCloudClient({
    settings: { replayCloud: true },
    bootDelayMs: 5,
    win,
    nav: { onLine: true },
    storage,
    fetchFn: async (url, init) => {
      if (throwNet) throw new Error('offline_boom');
      if (String(url).includes('action=list')) {
        return { ok: false, status: 500, json: async () => ({ ok: false, error: 'db_down' }) };
      }
      if (String(url).includes('action=download') || String(url).includes('action=ghost')) {
        return { ok: false, status: 403, json: async () => ({ ok: false, error: 'forbidden' }) };
      }
      if (init.method === 'POST') {
        return { ok: false, status: 429, json: async () => ({ ok: false, error: 'rate_limited' }) };
      }
      return { ok: false, status: 400, json: async () => null };
    },
  });

  // Empty & invalid recording guards
  assert.equal((await cloud.uploadNow({})).reason, 'empty');
  assert.equal((await cloud.uploadNow({ recording: { totalTicks: 0 } })).reason, 'empty');
  const badEnc = await cloud.uploadNow({ recording: { totalTicks: 5 } });
  assert.equal(badEnc.error, 'encode_failed');

  // Network throw enqueues into outbox
  const rec = makeFakeRecording({ ticks: 30 });
  const netFail = await cloud.uploadNow({ recording: rec, runId: 'run_net_fail_01' });
  assert.equal(netFail.queued, true);
  assert.equal(netFail.error, 'network_error');

  // List & download network throw paths
  assert.equal((await cloud.listMyReplays()).offline, true);
  assert.equal((await cloud.downloadReplay('0123456789abcdef01234567')).error, 'network_error');

  // HTTP 500 list, HTTP 403 download, HTTP 429 retryable flush preserves queue & increments attempts
  throwNet = false;
  const list500 = await cloud.listMyReplays();
  assert.equal(list500.ok, false);
  assert.equal(list500.offline, true);
  const dl403 = await cloud.downloadReplay('0123456789abcdef01234567');
  assert.equal(dl403.status, 403);

  // Add second pending item & verify retryable flush preserves remaining items
  await cloud.uploadNow({ recording: rec, runId: 'run_net_fail_02' });
  const flush429 = await cloud.flushOutbox();
  assert.equal(flush429.remaining, 2);

  // Boot ready timer fires flushOutbox cleanly
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    cloud.noteBootReady();
    t.mock.timers.tick(20);
    await flushMicrotasks();
  } finally {
    t.mock.timers.reset();
  }

  // Schedule via requestIdleCallback then dispose before callback fires
  const schedP = cloud.scheduleRunUpload({ recording: rec, runId: 'run_disposed_01' });
  assert.equal(typeof idleCb, 'function');
  cloud.dispose();
  idleCb();
  assert.equal((await schedP).reason, 'disposed');
  assert.equal(cloud.getSyncState().pending, 2);

  // Disabled client skips upload/schedule/flush cleanly
  const disabledCloud = createReplayCloudClient({
    settings: { replayCloud: false },
    win: { location: { protocol: 'file:', hostname: '' } },
    storage,
    fetchFn: null,
  });
  assert.equal((await disabledCloud.uploadNow({ recording: rec })).reason, 'disabled');
  assert.equal((await disabledCloud.scheduleRunUpload({ recording: rec })).reason, 'disabled');
  assert.equal((await disabledCloud.flushOutbox()).skipped, true);
  assert.equal((await disabledCloud.listMyReplays()).offline, true);
  assert.equal((await disabledCloud.downloadReplay('0123456789abcdef01234567')).error, 'unavailable');
  disabledCloud.dispose();
});

test('createReplayHistoryModal covers cloud-off, server error, empty ok, refresh button, backdrop click & close button', async () => {
  const doc = makeMockDoc();
  const overlay = doc.register('my-replays-modal', 'div');
  const backdrop = doc.register('my-rep-bg', 'div', ['my-rep-backdrop']);
  const listEl = doc.register('my-replays-list', 'div');
  const statusChip = doc.register('my-replays-status-chip', 'span');
  const emptyEl = doc.register('my-replays-empty', 'div', ['is-hidden']);
  const syncBtn = doc.register('btn-my-replays-sync', 'button', ['is-hidden']);
  const refreshBtn = doc.register('btn-my-replays-refresh', 'button');
  const importBtn = doc.register('btn-my-replays-import', 'button');
  const closeBtn = doc.register('btn-my-replays-close', 'button');
  overlay.appendChild(backdrop);
  overlay.appendChild(syncBtn);
  overlay.appendChild(refreshBtn);
  overlay.appendChild(importBtn);
  overlay.appendChild(closeBtn);
  overlay.appendChild(listEl);

  let cloudOn = false;
  let payload = { ok: true, offline: false, replays: [], pending: [], total: 0 };
  const modal = createReplayHistoryModal({
    doc,
    listReplays: async () => payload,
    isCloudEnabled: () => cloudOn,
  });

  // Cloud disabled state
  modal.open();
  await flushMicrotasks();
  assert.equal(statusChip.textContent, 'CLOUD OFF');
  assert.match(emptyEl.textContent, /disabled/i);

  // Enabled + empty ok
  cloudOn = true;
  refreshBtn.click();
  await flushMicrotasks();
  assert.equal(statusChip.textContent, 'CLOUD · 0 / 20');
  assert.match(emptyEl.textContent, /No cloud replays saved yet/i);

  // Server non-offline error (e.g. 401/403)
  payload = { ok: false, offline: false, replays: [], pending: [], total: 0 };
  await modal.refresh();
  assert.equal(statusChip.textContent, 'SERVER UNAVAILABLE');
  assert.match(emptyEl.textContent, /temporarily unavailable/i);

  // Backdrop click closes modal
  overlay.dispatchEvent({ type: 'click', target: backdrop });
  assert.equal(modal.isOpen(), false);

  // Close button closes modal
  modal.open();
  closeBtn.click();
  assert.equal(modal.isOpen(), false);
  assert.equal(modal.handleEscape(), false);
  assert.equal(modal.handleKeydown({ code: 'KeyA' }), false);

  // Unknown outcome, missing app_version, sound clicks, ArrowUp/Tab forward & default listReplays
  const soundClicks = [];
  const doc2 = makeMockDoc();
  const ov2 = doc2.register('my-replays-modal', 'div');
  const list2 = doc2.register('my-replays-list', 'div');
  doc2.register('my-replays-status-chip', 'span');
  doc2.register('my-replays-empty', 'div', ['is-hidden']);
  doc2.register('btn-my-replays-sync', 'button', ['is-hidden']);
  const ref2 = doc2.register('btn-my-replays-refresh', 'button');
  const imp2 = doc2.register('btn-my-replays-import', 'button');
  const cls2 = doc2.register('btn-my-replays-close', 'button');
  ov2.appendChild(ref2);
  ov2.appendChild(imp2);
  ov2.appendChild(cls2);
  ov2.appendChild(list2);

  const modal2 = createReplayHistoryModal({
    doc: doc2,
    sound: { playUiClick: (f) => soundClicks.push(f) },
    listReplays: async () => ({
      ok: true,
      offline: false,
      replays: [
        {
          id: 'ff0011223344556677',
          run_id: 'run_x',
          sector_id: 9,
          score: 0,
          duration_ms: 0,
          outcome: 'ABORTED',
          sim_version: 1,
        },
      ],
      pending: [],
    }),
  });
  modal2.open();
  await flushMicrotasks();
  assert.equal(modal2.handleKeydown({ code: 'ArrowUp', preventDefault: () => {} }), true);
  assert.equal(modal2.handleKeydown({ code: 'Tab', shiftKey: false, preventDefault: () => {} }), true);
  list2.children[0].querySelectorAll('button')[0].click();
  list2.children[0].querySelectorAll('button')[1].click();
  ref2.click();
  imp2.click();
  modal2.handleEscape();
  assert.ok(soundClicks.length >= 4);

  const defaultModal = createReplayHistoryModal({ doc: doc2 });
  await defaultModal.refresh();
  const minimalModal = createReplayHistoryModal({ doc: makeMockDoc() });
  assert.equal(minimalModal.open(), false);
  assert.equal(minimalModal.close(), false);

  // Outbox quota overflow (>6 items) trims oldest cleanly + corrupt base64 skipped + CompressionStream fallback
  let setCalls = 0;
  const tightStorage = {
    data: new Map([
      [REPLAY_OUTBOX_STORAGE_KEY, JSON.stringify([{ runId: 'run_corrupt_b64', bytesB64: '!!!bad!!!' }])],
    ]),
    getItem(k) {
      return this.data.get(k) ?? null;
    },
    setItem(k, v) {
      setCalls++;
      if (setCalls === 2) throw new Error('QuotaExceededError');
      this.data.set(k, String(v));
    },
    removeItem(k) {
      this.data.delete(k);
    },
  };
  const qCloud = createReplayCloudClient({
    settings: { replayCloud: true },
    win: { location: { protocol: 'https:', hostname: 'game.example.com' } },
    nav: { onLine: true },
    storage: tightStorage,
    fetchFn: async () => ({ ok: false, status: 503, json: async () => null }),
  });
  await qCloud.flushOutbox();
  const smallRec = makeFakeRecording({ ticks: 10 });
  const prevCS = globalThis.CompressionStream;
  globalThis.CompressionStream = undefined;
  try {
    for (let i = 0; i < 7; i++) {
      await qCloud.uploadNow({ recording: smallRec, runId: `run_quota_000${i}` });
    }
  } finally {
    globalThis.CompressionStream = prevCS;
  }
  assert.ok(qCloud.listPendingOutbox().length <= 6);
  assert.equal(qCloud.readPendingOutboxBytes('missing_run_id'), null);
  qCloud.dispose();
});

test('My Replays modal transparently auto-syncs local replay when cloud is online (zero manual Sync button) and supports delete', async () => {
  const doc = makeMockDoc();
  doc.register('my-replays-modal', 'div');
  const listEl = doc.register('my-replays-list', 'div');
  const statusEl = doc.register('my-replays-status-chip', 'span');
  const emptyEl = doc.register('my-replays-empty', 'div', ['is-hidden']);
  doc.register('btn-my-replays-refresh', 'button');
  doc.register('btn-my-replays-import', 'button');
  doc.register('btn-my-replays-close', 'button');

  let localRow = {
    id: 'local:last',
    run_id: '',
    local: true,
    seed: 123456,
    sector_id: 1,
    total_ticks: 180,
    duration_ms: 3000,
    score: 500,
    outcome: 'PLAYING',
    sim_version: SIM_COMPAT_VERSION,
    app_version: '0.5.0',
    created_at: '2026-12-03T11:30:00.000Z',
  };

  let serverReplays = [];
  let played = null;
  let downloaded = null;
  let autoSynced = null;
  let deleted = null;
  let badgeCount = -1;

  const modal = createReplayHistoryModal({
    doc,
    listReplays: async () => ({
      ok: true,
      offline: false,
      replays: serverReplays,
      pending: [],
      total: serverReplays.length,
    }),
    getLocalReplay: async () => localRow,
    isCloudEnabled: () => true,
    onPlayReplay: (r) => {
      played = r;
    },
    onDownloadReplay: (r) => {
      downloaded = r;
    },
    onAutoSyncLocal: async (r) => {
      autoSynced = r;
      serverReplays = [
        {
          id: 'abcdef0123456789abcdef01',
          run_id: 'run_uploaded_local_01',
          seed: 123456,
          sector_id: 1,
          total_ticks: 180,
          duration_ms: 3000,
          score: 500,
          outcome: 'PLAYING',
          sim_version: SIM_COMPAT_VERSION,
          app_version: '0.5.0',
          created_at: '2026-12-03T11:30:00.000Z',
        },
      ];
      return { ok: true };
    },
    onDeleteReplay: async (r) => {
      deleted = r;
      serverReplays = [];
      localRow = null;
    },
    onCountChange: (n) => {
      badgeCount = n;
    },
  });

  // Transparent auto-sync: opening/refreshing uploads local replay automatically with zero manual Sync button
  await modal.refresh();
  assert.equal(autoSynced?.local, true, 'Unsynced local replay must auto-sync transparently');
  assert.equal(listEl.children.length, 1, 'After auto-sync, server replay must deduplicate against local replay');
  assert.equal(listEl.children[0].dataset.replayId, 'abcdef0123456789abcdef01');
  assert.equal(emptyEl.classList.contains('is-hidden'), true);
  assert.equal(statusEl.textContent, 'CLOUD · 1 / 20');
  assert.equal(badgeCount, 1);

  const rowButtons = listEl.children[0].querySelectorAll('button');
  assert.equal(rowButtons.length, 3, 'Row should expose Play, Download, and Delete (zero manual Sync button)');
  rowButtons[0].click();
  assert.equal(played?.id, 'abcdef0123456789abcdef01');
  rowButtons[1].click();
  assert.equal(downloaded?.id, 'abcdef0123456789abcdef01');

  // Clicking Delete removes from player view
  rowButtons[2].click();
  await flushMicrotasks();
  assert.equal(deleted?.id, 'abcdef0123456789abcdef01');
  assert.equal(listEl.children.length, 0);
  assert.equal(statusEl.textContent, 'CLOUD · 0 / 20');

  // Offline / cloud-off / run_id dedup branches
  let cloudFlag = false;
  let offlineFlag = true;
  const localWithRunId = {
    id: 'run_same_id',
    run_id: 'run_same_id',
    local: true,
    seed: 123456,
    sector_id: 1,
    total_ticks: 180,
    duration_ms: 3000,
    score: 500,
    outcome: 'PLAYING',
    sim_version: SIM_COMPAT_VERSION,
    app_version: '0.5.0',
    created_at: '2026-12-03T11:30:00.000Z',
  };
  const modalOffline = createReplayHistoryModal({
    doc,
    listReplays: async () => ({
      ok: false,
      offline: offlineFlag,
      replays: [],
      pending: [],
      total: 0,
    }),
    getLocalReplay: async () => localWithRunId,
    isCloudEnabled: () => cloudFlag,
  });
  await modalOffline.refresh();
  assert.equal(listEl.children.length, 1);
  assert.equal(statusEl.textContent, 'CLOUD OFF · 1 LOCAL');

  cloudFlag = true;
  await modalOffline.refresh();
  assert.equal(listEl.children.length, 1);
  assert.equal(statusEl.textContent, 'OFFLINE · 1 LOCAL');

  offlineFlag = false;
  await modalOffline.refresh();
  assert.equal(listEl.children.length, 1);
  assert.equal(statusEl.textContent, 'SERVER UNAVAILABLE · 1 LOCAL');

  // run_id match against server list deduplicates local row
  const modalDedupById = createReplayHistoryModal({
    doc,
    listReplays: async () => ({
      ok: true,
      offline: false,
      replays: [{ ...localWithRunId, local: false, id: '11223344556677889900aabb' }],
      pending: [],
      total: 1,
    }),
    getLocalReplay: async () => localWithRunId,
  });
  await modalDedupById.refresh();
  assert.equal(listEl.children.length, 1);
  assert.equal(statusEl.textContent, 'CLOUD · 1 / 20');
});

test('replayRecorder.readLastReplaySummary & readLastReplayForUpload cover storage, gzip, raw, corrupt, and empty', async () => {
  const rec = createReplayRecorder({
    state: { fsm: { current: 'PLAYING' }, score: 900, level: 1, phase: 0 },
    keys: {},
    sim: { stepPhysics: () => {}, startMission: () => {}, savePrevState: () => {} },
    rawStartMission: () => {},
  });

  const emptyStorage = makeStorage();
  assert.equal(await rec.readLastReplaySummary({ storage: emptyStorage }), null);
  assert.equal(await rec.readLastReplayForUpload({ storage: emptyStorage }), null);

  // Corrupt storage returns null safely
  const corruptStorage = makeStorage({ [LAST_REPLAY_STORAGE_KEY]: 'not-valid-ibr2!' });
  assert.equal(await rec.readLastReplaySummary({ storage: corruptStorage }), null);
  assert.equal(await rec.readLastReplayForUpload({ storage: corruptStorage }), null);

  // Valid gzip storage
  const fakeRec = makeFakeRecording({ ticks: 90, seed: 7777, score: 4200 });
  const gz = await compressReplayBinary(fakeRec);
  const gzStorage = makeStorage({ [LAST_REPLAY_STORAGE_KEY]: Buffer.from(gz).toString('base64') });
  const gzSummary = await rec.readLastReplaySummary({ storage: gzStorage });
  assert.equal(gzSummary.local, true);
  assert.equal(gzSummary.seed, 7777);
  assert.equal(gzSummary.score, 4200);
  assert.equal(gzSummary.total_ticks, 90);
  const gzUpload = await rec.readLastReplayForUpload({ storage: gzStorage });
  assert.ok(gzUpload.compressedBytes instanceof Uint8Array);
  assert.equal(gzUpload.recording.seed, 7777);

  // Valid uncompressed raw storage (e.g. from syncOnly abort/pagehide)
  const raw = encodeReplayBinary(fakeRec);
  const rawStorage = makeStorage({ [LAST_REPLAY_STORAGE_KEY]: Buffer.from(raw).toString('base64') });
  const rawUpload = await rec.readLastReplayForUpload({ storage: rawStorage });
  assert.equal(rawUpload.compressedBytes, null);
  assert.equal(rawUpload.recording.totalTicks, 90);

  // In-memory recorded run path (before/without localStorage)
  const liveKeys = new Set();
  const liveState = { fsm: { current: 'PLAYING' }, score: 1500, level: 1, phase: 0 };
  let tickHook = null;
  const liveRec = createReplayRecorder({
    state: liveState,
    keys: liveKeys,
    sim: { stepPhysics: () => {}, startMission: () => {}, savePrevState: () => {} },
    rawStartMission: () => {},
    getLoopRef: () => ({ setTickInputHandler: (fn) => (tickHook = fn) }),
  });
  liveRec.attachLoop();
  liveRec.beginHumanRun({ startLevel: 1 });
  tickHook?.();
  tickHook?.();
  const memSummary = await liveRec.readLastReplaySummary({ storage: emptyStorage });
  assert.equal(memSummary.local, true);
  assert.equal(memSummary.total_ticks, 2);
  assert.equal(memSummary.score, 1500);
  const memUpload = await liveRec.readLastReplayForUpload({ storage: emptyStorage });
  assert.equal(memUpload.compressedBytes, null);
  assert.equal(memUpload.recording.totalTicks, 2);

  // clearLastReplay removes both localStorage slot and idle in-memory recording
  liveRec.stop();
  liveRec.clearLastReplay({ storage: gzStorage });
  assert.equal(gzStorage.getItem(LAST_REPLAY_STORAGE_KEY), null);
  assert.equal(await liveRec.readLastReplaySummary({ storage: gzStorage }), null);
});

test('replayCloud.deleteReplay soft-deletes server replay and removes local outbox entries safely', async () => {
  const storage = makeStorage();
  const seenCalls = [];
  const cloud = createReplayCloudClient({
    settings: { replayCloud: true },
    win: { location: { protocol: 'https:', hostname: 'game.example' } },
    nav: { onLine: true, webdriver: false },
    storage,
    fetchFn: async (url, opts) => {
      seenCalls.push({ url, method: opts.method, body: opts.body, headers: opts.headers });
      if (String(opts.body).includes('deadbeef00000000')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, soft_deleted: true, player_deleted_at: '2026-12-03T15:00:00Z' }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false, error: 'not_found' }) };
    },
  });

  const badId = await cloud.deleteReplay('../evil');
  assert.equal(badId.ok, false);
  assert.equal(badId.status, 400);

  const okDel = await cloud.deleteReplay('deadbeef0000000011223344');
  assert.equal(okDel.ok, true);
  assert.equal(okDel.softDeleted, true);
  assert.equal(okDel.playerDeletedAt, '2026-12-03T15:00:00Z');
  assert.match(seenCalls[0].body, /action=player_delete/);
  assert.ok(seenCalls[0].headers['X-IB-Player-Token']);

  const missDel = await cloud.deleteReplay('000000000000000011223344');
  assert.equal(missDel.ok, false);
  assert.equal(missDel.status, 404);

  // Pending outbox deletion (local-only + combined server id), network throw, file: unavailable, removePendingOutbox & bootTimer dispose
  storage.setItem(
    REPLAY_OUTBOX_STORAGE_KEY,
    JSON.stringify([
      { runId: 'run_local_pending_1', bytesB64: 'AAAA' },
      { runId: 'run_local_pending_2', bytesB64: 'BBBB' },
    ])
  );
  const localOut = await cloud.deleteReplay('', { pendingRunId: 'run_local_pending_1' });
  assert.equal(localOut.ok, true);
  assert.equal(localOut.localOnly, true);
  const bothOut = await cloud.deleteReplay('deadbeef0000000011223344', { pendingRunId: 'run_local_pending_2' });
  assert.equal(bothOut.ok, true);
  cloud.removePendingOutbox('');
  cloud.removePendingOutbox('run_local_pending_1');

  // Trim outbox by total base64 bytes (>900k) + dispose while bootTimer pending
  const bigStorage = makeStorage({
    [REPLAY_OUTBOX_STORAGE_KEY]: JSON.stringify([
      { runId: 'run_big_01', bytesB64: 'A'.repeat(500_000) },
      { runId: 'run_big_02', bytesB64: 'B'.repeat(500_000) },
    ]),
  });
  const timerCloud = createReplayCloudClient({
    settings: { replayCloud: true },
    win: { location: { protocol: 'https:', hostname: 'game.example' } },
    nav: { onLine: true, webdriver: false },
    storage: bigStorage,
    bootDelayMs: 60000,
    fetchFn: async () => ({ ok: false, status: 503, json: async () => null }),
  });
  timerCloud.noteBootReady();
  timerCloud.removePendingOutbox('run_nonexistent_trim');
  timerCloud.dispose();

  // Oversized upload (>512 KiB) -> 413 rejected
  const oversizeRes = await cloud.uploadNow({
    recording: makeFakeRecording({ ticks: 30 }),
    compressedBytes: new Uint8Array(600_000),
    runId: 'run_oversize_01',
  });
  assert.equal(oversizeRes.ok, false);
  assert.equal(oversizeRes.status, 413);

  const throwingCloud = createReplayCloudClient({
    settings: { replayCloud: true },
    win: { location: { protocol: 'https:', hostname: 'game.example' } },
    nav: { onLine: true, webdriver: false },
    storage: makeStorage(),
    fetchFn: async () => {
      throw new Error('offline_boom');
    },
  });
  const netErr = await throwingCloud.deleteReplay('deadbeef0000000011223344');
  assert.equal(netErr.ok, false);
  assert.equal(netErr.error, 'network_error');

  const fileCloud = createReplayCloudClient({
    settings: { replayCloud: true },
    win: { location: { protocol: 'file:', hostname: '' } },
    nav: { onLine: true, webdriver: false },
    storage: makeStorage(),
  });
  const unavail = await fileCloud.deleteReplay('deadbeef0000000011223344');
  assert.equal(unavail.ok, false);
  assert.equal(unavail.error, 'unavailable');

  // Empty arrayBuffer on downloadReplay -> 413 payload_size_out_of_bounds
  const emptyDlCloud = createReplayCloudClient({
    settings: { replayCloud: true },
    win: { location: { protocol: 'https:', hostname: 'game.example' } },
    nav: { onLine: true, webdriver: false },
    storage: makeStorage(),
    fetchFn: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      arrayBuffer: async () => new ArrayBuffer(0),
    }),
  });
  const emptyDl = await emptyDlCloud.downloadReplay('deadbeef0000000011223344');
  assert.equal(emptyDl.ok, false);
  assert.equal(emptyDl.status, 413);

  cloud.dispose();
  throwingCloud.dispose();
  fileCloud.dispose();
  emptyDlCloud.dispose();
});

test('replayController.loadCloudReplay & replaySession cloud play/download cover all error, fallback & scope branches', async () => {
  const state = { fsm: { current: 'TITLE' }, score: 0, level: 1, phase: 0 };
  const ctrl = createReplayController({
    state,
    keys: new Set(),
    launch: () => {},
    sim: { stepPhysics: () => {}, startMission: () => {}, savePrevState: () => {} },
  });

  // Guard branches on loadCloudReplay
  assert.equal((await ctrl.loadCloudReplay('abcdef0123456789')).error, 'missing_recorder');
  assert.equal(
    (
      await ctrl.loadCloudReplay('abcdef0123456789', {
        replayRecorder: { startReplayFromBytes: async () => ({}) },
      })
    ).error,
    'missing_cloud_client'
  );
  const dlFail = await ctrl.loadCloudReplay('abcdef0123456789', {
    replayRecorder: { startReplayFromBytes: async () => ({}) },
    replayCloud: { downloadReplay: async () => ({ ok: false, status: 403, error: 'forbidden' }) },
  });
  assert.equal(dlFail.ok, false);
  assert.equal(dlFail.error, 'forbidden');

  // Header simVersion fallback into decoded.meta when meta.simVersion is absent + bytesOverride path
  const decodedNoVer = { meta: {} };
  const headerFallback = await ctrl.loadCloudReplay('abcdef0123456789', {
    replayCloud: {
      downloadReplay: async () => ({ ok: true, bytes: new Uint8Array([1, 2, 3]), simVersion: 3 }),
    },
    replayRecorder: {
      decodeReplayBytes: async () => decodedNoVer,
      startReplayFromBytes: async (d) => ({ ok: true, startedMeta: d.meta }),
    },
  });
  assert.equal(headerFallback.ok, true);
  assert.equal(decodedNoVer.meta.simVersion, 3);
  assert.equal(headerFallback.simCompat.compatible, false);

  const overrideRes = await ctrl.loadCloudReplay('abcdef0123456789', {
    bytesOverride: new Uint8Array([9, 8, 7]),
    replayRecorder: {
      startReplayFromBytes: async () => ({ ok: true }),
    },
  });
  assert.equal(overrideRes.ok, true);

  // replaySession playCloudReplay & downloadCloudReplay branches
  const notices = [];
  const downloads = [];
  let replayObj = {
    loadCloudReplay: async () => ({ ok: false, error: 'denied' }),
    isActive: () => false,
    stopReplay: () => {},
    getStatus: () => ({}),
  };
  let recorderObj = { getStatus: () => ({ totalTicks: 0 }), isReplaying: () => false };
  let cloudObj = null;

  const actions = createReplaySessionActions({
    state,
    audio: {
      init: () => {},
      ensureLevel2Scores: async () => {},
      setSilentSeek: () => {},
      setPauseDuck: () => {},
      setSimSpeed: () => {},
    },
    uiShell: {
      showReplayNotice: (m) => notices.push(m),
      downloadReplayFile: (b, n) => downloads.push({ len: b.byteLength, name: n }),
      closeReplaysModal: () => {},
      endScreen: { hide: () => {} },
    },
    getReplay: () => replayObj,
    getReplayRecorder: () => recorderObj,
    getReplayCloud: () => cloudObj,
    getAppController: () => null,
    getLoopRef: () => null,
    mountReplayBar: async () => {},
    disposeReplayBar: () => {},
  });

  // Denied -> notice
  const deniedRes = await actions.playCloudReplay('abcdef0123456789');
  assert.equal(deniedRes.ok, false);
  assert.match(notices[0], /ACCESS DENIED/);

  // Throwing loadCloudReplay -> corrupted notice
  replayObj = {
    ...replayObj,
    loadCloudReplay: async () => {
      throw new Error('bad_crc');
    },
  };
  const errRes = await actions.playCloudReplay({
    id: 'abcdef0123456789',
    scope: 'admin',
    pendingBytes: new Uint8Array([1]),
  });
  assert.equal(errRes.ok, false);
  assert.match(notices[1], /CORRUPTED/);

  // Missing recorder -> unavailable
  const savedRec = recorderObj;
  recorderObj = null;
  assert.equal((await actions.playCloudReplay('abcdef0123456789')).error, 'unavailable');
  recorderObj = savedRec;

  // downloadCloudReplay: pendingBytes, missing cloud, failed download, successful download
  const dlPending = await actions.downloadCloudReplay('abcdef0123456789', {
    pendingBytes: new Uint8Array([1, 2, 3, 4]),
  });
  assert.equal(dlPending.ok, true);
  assert.equal(downloads[0].len, 4);

  assert.equal((await actions.downloadCloudReplay('abcdef0123456789')).ok, false);

  cloudObj = { downloadReplay: async () => ({ ok: false, error: 'not_found' }) };
  assert.equal((await actions.downloadCloudReplay('abcdef0123456789')).ok, false);

  cloudObj = { downloadReplay: async () => ({ ok: true, id: 'abcdef0123456789', bytes: new Uint8Array([5, 6]) }) };
  const dlOk = await actions.downloadCloudReplay('abcdef0123456789', { scope: 'admin' });
  assert.equal(dlOk.ok, true);
  assert.equal(dlOk.bytes, 2);
  assert.equal(downloads[1].name, 'iron-bastion-abcdef0123456789.ibr2');
});

test('replayCloud write-ahead outbox persists before POST, survives mid-idle/mid-POST close & defers active interrupted runs', async () => {
  const storage = makeStorage();
  const win = {
    location: { protocol: 'https:', hostname: 'game.example.com' },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  // A) Write-ahead before POST: outbox already contains runId while fetch is in-flight, and concurrent flushOutbox skips it
  let seenInOutboxDuringPost = false;
  let releasePost = null;
  let postCount = 0;
  const postStarted = createDeferred();
  const inflightCloud = createReplayCloudClient({
    settings: { replayCloud: true },
    win,
    nav: { onLine: true },
    storage,
    fetchFn: async (_url, init) => {
      postCount++;
      const stored = JSON.parse(storage.getItem(REPLAY_OUTBOX_STORAGE_KEY) || '[]');
      seenInOutboxDuringPost = stored.some((it) => it.runId === init.body.get('run_id'));
      await new Promise((resolve) => {
        releasePost = resolve;
        postStarted.resolve();
      });
      return {
        ok: true,
        status: 201,
        json: async () => ({ ok: true, created: true, replay: { id: '111111111111111111111111' } }),
      };
    },
  });

  const rec = makeFakeRecording({ ticks: 120 });
  const uploadP = inflightCloud.uploadNow({ recording: rec, runId: 'run_wal_post_01' });
  await postStarted.promise;
  assert.equal(seenInOutboxDuringPost, true, 'Outbox must contain write-ahead entry BEFORE HTTP POST settles');

  // Concurrent flushOutbox while POST is in-flight must NOT double-POST the same runId
  const concurrentFlush = await inflightCloud.flushOutbox();
  assert.equal(concurrentFlush.flushed, 0);
  assert.equal(concurrentFlush.deferred, 1);
  assert.equal(postCount, 1);

  releasePost();
  const uploadRes = await uploadP;
  assert.equal(uploadRes.ok, true);
  assert.equal(inflightCloud.listPendingOutbox().length, 0, 'Successful POST must clear write-ahead outbox entry');
  inflightCloud.dispose();

  // B) Mid-idle tab kill: flushPendingSync() synchronously checkpoints deferred scheduleRunUpload() before unload
  let idleCb = null;
  const idleWin = {
    ...win,
    requestIdleCallback: (fn) => {
      idleCb = fn;
    },
  };
  const crashCloud = createReplayCloudClient({
    settings: { replayCloud: true },
    win: idleWin,
    nav: { onLine: true },
    storage,
    fetchFn: async () => {
      throw new Error('should_not_post_before_idle');
    },
  });
  crashCloud.scheduleRunUpload({ recording: rec, runId: 'run_wal_idle_01' });
  assert.equal(typeof idleCb, 'function');
  assert.equal(
    crashCloud.listPendingOutbox().length,
    0,
    'scheduleRunUpload must stay non-blocking before idle/pagehide'
  );
  const savedOnUnload = crashCloud.flushPendingSync();
  assert.equal(savedOnUnload, 1);
  assert.equal(crashCloud.listPendingOutbox().length, 1);
  assert.equal(crashCloud.listPendingOutbox()[0].run_id, 'run_wal_idle_01');
  crashCloud.dispose();

  // Next boot flushes the checkpointed raw IBR2 entry cleanly
  const postedRunIds = [];
  const rebootCloud = createReplayCloudClient({
    settings: { replayCloud: true },
    win,
    nav: { onLine: true },
    storage,
    fetchFn: async (_url, init) => {
      postedRunIds.push(init.body.get('run_id'));
      return {
        ok: true,
        status: 201,
        json: async () => ({ ok: true, created: true, replay: { id: '222222222222222222222222' } }),
      };
    },
  });
  const bootFlush = await rebootCloud.flushOutbox();
  assert.equal(bootFlush.flushed, 1);
  assert.equal(bootFlush.remaining, 0);
  assert.deepEqual(postedRunIds, ['run_wal_idle_01']);
  rebootCloud.dispose();

  // C) Interrupted live run (>= MIN_INTERRUPTED_UPLOAD_TICKS): threshold, activeRunId deferral, and next-boot flush
  let activeRunId = 'run_interrupted_01';
  const uploadedOutcomes = [];
  const liveCloud = createReplayCloudClient({
    settings: { replayCloud: true },
    getActiveRunId: () => activeRunId,
    win,
    nav: { onLine: true },
    storage,
    fetchFn: async (_url, init) => {
      uploadedOutcomes.push(init.body.get('run_id'));
      return {
        ok: true,
        status: 201,
        json: async () => ({ ok: true, created: true, replay: { id: '333333333333333333333333' } }),
      };
    },
  });

  // Guard checks on enqueueSync
  assert.equal(liveCloud.enqueueSync({}).reason, 'empty');
  assert.equal(liveCloud.enqueueSync({ recording: { totalTicks: 5 } }).error, 'encode_failed');
  assert.equal(
    liveCloud.enqueueSync({ compressedBytes: new Uint8Array(IBR2_MAX_CLOUD_UPLOAD_BYTES + 1) }).reason,
    'raw_exceeds_limit'
  );

  // Too short (< 600 ticks = 10s) must be skipped
  const shortRec = makeFakeRecording({ ticks: MIN_INTERRUPTED_UPLOAD_TICKS - 1 });
  const shortRes = liveCloud.enqueueSync({
    recording: shortRec,
    runId: activeRunId,
    minTicks: MIN_INTERRUPTED_UPLOAD_TICKS,
  });
  assert.equal(shortRes.ok, false);
  assert.equal(shortRes.reason, 'too_short');
  assert.equal(liveCloud.listPendingOutbox().length, 0);

  // >= 600 ticks enqueues synchronously with INTERRUPTED outcome
  const longRec = makeFakeRecording({ ticks: MIN_INTERRUPTED_UPLOAD_TICKS });
  longRec.meta.endFsm = 'INTERRUPTED';
  const enqRes = liveCloud.enqueueSync({
    recording: longRec,
    runId: activeRunId,
    minTicks: MIN_INTERRUPTED_UPLOAD_TICKS,
  });
  assert.equal(enqRes.ok, true);
  assert.equal(enqRes.queued, true);
  assert.equal(liveCloud.listPendingOutbox().length, 1);
  assert.equal(liveCloud.listPendingOutbox()[0].outcome, 'INTERRUPTED');

  // While run is still live in the same tab, flushOutbox defers it (does not prematurely upload partial run)
  const deferredFlush = await liveCloud.flushOutbox();
  assert.equal(deferredFlush.flushed, 0);
  assert.equal(deferredFlush.deferred, 1);
  assert.equal(deferredFlush.remaining, 1);
  assert.deepEqual(uploadedOutcomes, []);

  // Once tab reloads / run is no longer active (activeRunId = ''), flushOutbox uploads the INTERRUPTED run
  activeRunId = '';
  const finalFlush = await liveCloud.flushOutbox();
  assert.equal(finalFlush.flushed, 1);
  assert.equal(finalFlush.remaining, 0);
  assert.deepEqual(uploadedOutcomes, ['run_interrupted_01']);
  liveCloud.dispose();

  // D) hidden -> visible -> normal VICTORY finish: pendingScheduled guards the 120ms idle window against stale INTERRUPTED flush
  let resumeIdleCb = null;
  let resumeActiveRunId = 'run_resume_finish_01';
  const resumePosts = [];
  const resumeCloud = createReplayCloudClient({
    settings: { replayCloud: true },
    getActiveRunId: () => resumeActiveRunId,
    win: {
      ...win,
      requestIdleCallback: (fn) => {
        resumeIdleCb = fn;
      },
    },
    nav: { onLine: true },
    storage,
    fetchFn: async (_url, init) => {
      const bytes = new Uint8Array(await init.body.get('replay').arrayBuffer());
      resumePosts.push({ runId: init.body.get('run_id'), byteLen: bytes.byteLength });
      return {
        ok: true,
        status: 201,
        json: async () => ({ ok: true, created: true, replay: { id: '444444444444444444444444' } }),
      };
    },
  });

  // 1. Mid-run tab hidden -> enqueues INTERRUPTED snapshot in outbox
  const partialRec = makeFakeRecording({ ticks: MIN_INTERRUPTED_UPLOAD_TICKS });
  partialRec.meta.endFsm = 'INTERRUPTED';
  resumeCloud.enqueueSync({
    recording: partialRec,
    runId: resumeActiveRunId,
    minTicks: MIN_INTERRUPTED_UPLOAD_TICKS,
  });
  assert.equal(resumeCloud.listPendingOutbox().length, 1);

  // 2. Player returns to tab and completes mission with VICTORY -> activeRunId clears, scheduleRunUpload queues idle callback
  resumeActiveRunId = '';
  const victoryRec = makeFakeRecording({ ticks: MIN_INTERRUPTED_UPLOAD_TICKS + 300, score: 42000 });
  victoryRec.meta.endFsm = 'VICTORY';
  const finishP = resumeCloud.scheduleRunUpload({ recording: victoryRec, runId: 'run_resume_finish_01' });
  assert.equal(typeof resumeIdleCb, 'function');

  // 3. Even if an online/boot flush fires BEFORE idle callback (120ms race window) AND flushPendingSync runs again,
  //    pendingScheduled defers stale INTERRUPTED and enqueueEntry deduplicates to exactly 1 outbox slot
  const raceFlush = await resumeCloud.flushOutbox();
  assert.equal(raceFlush.flushed, 0);
  assert.equal(raceFlush.deferred, 1);
  assert.equal(resumePosts.length, 0, 'Must NOT POST stale INTERRUPTED while final VICTORY upload is scheduled');
  assert.equal(resumeCloud.flushPendingSync(), 1);
  assert.equal(resumeCloud.listPendingOutbox().length, 1, 'Outbox must deduplicate by runId with zero duplicates');
  assert.equal(resumeCloud.listPendingOutbox()[0].outcome, 'VICTORY');

  // 4. Idle fires -> uploads final VICTORY once and clears outbox cleanly
  resumeIdleCb();
  const finishRes = await finishP;
  assert.equal(finishRes.ok, true);
  assert.equal(resumePosts.length, 1);
  assert.equal(resumePosts[0].runId, 'run_resume_finish_01');
  assert.equal(resumeCloud.listPendingOutbox().length, 0);
  resumeCloud.dispose();
});

test('replayCloud hybrid pagehide keepalive (<=56KiB, >56KiB fallback, offline, quota failure & flushPendingSync)', async () => {
  assert.equal(MIN_INTERRUPTED_UPLOAD_TICKS, 300, 'Interrupted threshold must be 5s (300 ticks @ 60Hz)');
  assert.equal(KEEPALIVE_MAX_RAW_BYTES, 56 * 1024, 'Keepalive raw cap must be 56 KiB (<64 KiB multipart limit)');

  const storage = makeStorage();
  const win = {
    location: { protocol: 'https:', hostname: '2026-pydbsrt.fr' },
    addEventListener() {},
    removeEventListener() {},
  };
  const kaCalls = [];
  let online = true;
  let kaShouldThrow = false;
  let kaShouldOk = true;
  let idleCb = null;

  const client = createReplayCloudClient({
    settings: { replayCloud: true },
    win: {
      ...win,
      requestIdleCallback: (fn) => {
        idleCb = fn;
      },
    },
    nav: {
      get onLine() {
        return online;
      },
    },
    storage,
    fetchFn: (_url, init) => {
      if (kaShouldThrow) throw new Error('keepalive_boom');
      kaCalls.push({
        keepalive: Boolean(init.keepalive),
        credentials: init.credentials,
        runId: init.body.get('run_id'),
      });
      return Promise.resolve({
        ok: kaShouldOk,
        status: kaShouldOk ? 201 : 503,
        json: async () => ({ ok: kaShouldOk }),
      });
    },
  });

  // 1. <=56 KiB + online + keepalive:true -> writes WAL AND fires fetch(keepalive:true); 201 clears WAL
  const recSmall = makeFakeRecording({ ticks: MIN_INTERRUPTED_UPLOAD_TICKS });
  recSmall.meta.endFsm = 'INTERRUPTED';
  const r1 = client.enqueueSync({
    recording: recSmall,
    runId: 'run_ka_small_01',
    minTicks: MIN_INTERRUPTED_UPLOAD_TICKS,
    keepalive: true,
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.queued, true);
  assert.equal(r1.keepaliveSent, true);
  assert.equal(kaCalls.length, 1);
  assert.equal(kaCalls[0].keepalive, true);
  assert.equal(kaCalls[0].credentials, 'same-origin');
  assert.equal(kaCalls[0].runId, 'run_ka_small_01');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(client.listPendingOutbox().length, 0, '201 keepalive response must clear WAL entry');

  // 2. keepalive returns 503 -> entry stays in WAL AND attempts is incremented (1 -> 2)
  kaShouldOk = false;
  const r2 = client.enqueueSync({
    recording: recSmall,
    runId: 'run_ka_retry_02',
    minTicks: MIN_INTERRUPTED_UPLOAD_TICKS,
    keepalive: true,
  });
  assert.equal(r2.keepaliveSent, true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(client.listPendingOutbox().length, 1, 'Failed keepalive must preserve WAL entry');
  const rawAfterFail = JSON.parse(storage.getItem(REPLAY_OUTBOX_STORAGE_KEY));
  assert.equal(rawAfterFail[0].attempts, 2, 'Failed keepalive must increment WAL attempts count');
  client.removePendingOutbox('run_ka_retry_02');
  kaShouldOk = true;

  // 3. >56 KiB -> skips keepalive cleanly and falls back to WAL only
  const bigBytes = new Uint8Array(KEEPALIVE_MAX_RAW_BYTES + 64);
  bigBytes.fill(0x41);
  const rBig = client.enqueueSync({ compressedBytes: bigBytes, runId: 'run_ka_big_03', keepalive: true });
  assert.equal(rBig.ok, true);
  assert.equal(rBig.queued, true);
  assert.equal(rBig.keepaliveSent, false, 'Payloads >56 KiB must skip keepalive and fall back to WAL');
  client.removePendingOutbox('run_ka_big_03');

  // 4. Offline -> skips keepalive and keeps WAL
  online = false;
  const rOff = client.enqueueSync({
    recording: recSmall,
    runId: 'run_ka_off_04',
    minTicks: MIN_INTERRUPTED_UPLOAD_TICKS,
    keepalive: true,
  });
  assert.equal(rOff.queued, true);
  assert.equal(rOff.keepaliveSent, false);
  client.removePendingOutbox('run_ka_off_04');
  online = true;

  // 5. fetch throws synchronously -> caught cleanly, WAL still intact
  kaShouldThrow = true;
  const rThrow = client.enqueueSync({
    recording: recSmall,
    runId: 'run_ka_throw_05',
    minTicks: MIN_INTERRUPTED_UPLOAD_TICKS,
    keepalive: true,
  });
  assert.equal(rThrow.ok, true);
  assert.equal(rThrow.queued, true);
  assert.equal(rThrow.keepaliveSent, false);
  client.removePendingOutbox('run_ka_throw_05');
  kaShouldThrow = false;

  // 6. flushPendingSync({ keepalive: true }) forwards keepalive for scheduled end-of-run interrupted before idle
  const endRec = makeFakeRecording({ ticks: 400, score: 9900 });
  endRec.meta.endFsm = 'VICTORY';
  client.scheduleRunUpload({ recording: endRec, runId: 'run_ka_sched_06' });
  assert.equal(typeof idleCb, 'function');
  const kaBefore = kaCalls.length;
  assert.equal(client.flushPendingSync({ keepalive: true }), 1);
  assert.equal(kaCalls.length, kaBefore + 1);
  assert.equal(kaCalls.at(-1).keepalive, true);
  assert.equal(kaCalls.at(-1).runId, 'run_ka_sched_06');
  client.dispose();

  // 7. localStorage QuotaExceededError (Scenario F2) -> keepalive still fires from RAM bytes
  const brokenStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => {},
  };
  let quotaKaCount = 0;
  const quotaClient = createReplayCloudClient({
    settings: { replayCloud: true },
    win,
    nav: { onLine: true },
    storage: brokenStorage,
    fetchFn: async (_url, init) => {
      if (init.keepalive) quotaKaCount++;
      return { ok: true, status: 201, json: async () => ({ ok: true }) };
    },
  });
  const rQuota = quotaClient.enqueueSync({
    recording: recSmall,
    runId: 'run_ka_quota_07',
    minTicks: MIN_INTERRUPTED_UPLOAD_TICKS,
    keepalive: true,
  });
  assert.equal(rQuota.queued, false);
  assert.equal(rQuota.keepaliveSent, true);
  assert.equal(rQuota.ok, true);
  assert.equal(quotaKaCount, 1);
  quotaClient.dispose();

  // 8. Periodic 20s checkpoint tracker (triggers at 1200, 2400; resets on new run & explicit reset)
  assert.equal(PERIODIC_CHECKPOINT_INTERVAL_TICKS, 1200);
  const cp = createPeriodicCheckpointTracker(PERIODIC_CHECKPOINT_INTERVAL_TICKS);
  assert.equal(cp.shouldCheckpoint(0), false);
  assert.equal(cp.shouldCheckpoint(1199), false);
  assert.equal(cp.shouldCheckpoint(1200), true);
  assert.equal(cp.shouldCheckpoint(1201), false);
  assert.equal(cp.shouldCheckpoint(2400), true);
  // New run resets tick count below lastCpTicks
  assert.equal(cp.shouldCheckpoint(10), false);
  assert.equal(cp.shouldCheckpoint(1200), true);
  cp.reset();
  assert.equal(cp.shouldCheckpoint(1200), true);

  // 9. checkpointAsync compresses periodic WAL via gzip (covers >18min runs under 512 KiB limit)
  const longRec = makeFakeRecording({ ticks: 3600 });
  longRec.meta.endFsm = 'INTERRUPTED';
  const cpAsyncRes = await client.checkpointAsync({
    recording: longRec,
    runId: 'run_cp_gzip_09',
    minTicks: MIN_INTERRUPTED_UPLOAD_TICKS,
  });
  assert.equal(cpAsyncRes.ok, true);
  assert.equal(cpAsyncRes.queued, true);
  assert.equal(cpAsyncRes.keepaliveSent, false);
  const cpBytes = client.readPendingOutboxBytes('run_cp_gzip_09');
  assert.ok(
    cpBytes && cpBytes[0] === 0x1f && cpBytes[1] === 0x8b,
    'checkpointAsync must store gzipped IBR2 in WAL'
  );
  assert.ok(cpBytes.byteLength < 3600 * 8, 'gzipped WAL checkpoint must be much smaller than raw');
  assert.equal(
    (await client.checkpointAsync({ recording: makeFakeRecording({ ticks: 10 }), minTicks: 300 })).reason,
    'too_short'
  );
  client.removePendingOutbox('run_cp_gzip_09');
});
