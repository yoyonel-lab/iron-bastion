import test from 'node:test';
import assert from 'node:assert/strict';
import { DEBUG_API_GATE_SPEC, isLocalOrLanHost, shouldExposeDebugApi } from '../src/core/debugGate.js';
import {
  createLazyReplayCloud,
  createLazyReplaySessionActions,
  createLazyReplaysModal,
  createLazyShipPreview,
  createLazySessionTelemetry,
} from '../src/app/lazyBootAdapters.js';

test('debugGate exposes debug API on loopback, LAN, .local, or explicit query flags only', () => {
  assert.ok(Object.isFrozen(DEBUG_API_GATE_SPEC));
  assert.equal(isLocalOrLanHost(''), false);
  assert.equal(isLocalOrLanHost('localhost'), true);
  assert.equal(isLocalOrLanHost('127.0.0.1'), true);
  assert.equal(isLocalOrLanHost('::1'), true);
  assert.equal(isLocalOrLanHost('dev.local'), true);
  assert.equal(isLocalOrLanHost('app.localhost'), true);
  assert.equal(isLocalOrLanHost([192, 168, 0, 42].join('.')), true);
  assert.equal(isLocalOrLanHost([10, 0, 0, 5].join('.')), true);
  assert.equal(isLocalOrLanHost([172, 16, 0, 1].join('.')), true);
  assert.equal(isLocalOrLanHost('2026-pydbsrt.fr'), false);

  assert.equal(shouldExposeDebugApi(null), false);
  assert.equal(shouldExposeDebugApi({ hostname: 'localhost', search: '' }), true);
  assert.equal(shouldExposeDebugApi({ hostname: '2026-pydbsrt.fr', search: '' }), false);
  assert.equal(shouldExposeDebugApi({ hostname: '2026-pydbsrt.fr', search: '?debug=0' }), false);
  assert.equal(shouldExposeDebugApi({ hostname: '2026-pydbsrt.fr', search: '?debug=1' }), true);
  assert.equal(shouldExposeDebugApi({ hostname: '2026-pydbsrt.fr', search: '?bootprof=1' }), true);
  assert.equal(shouldExposeDebugApi({ hostname: '2026-pydbsrt.fr', search: '?replay=abc123' }), true);
  assert.equal(shouldExposeDebugApi({ hostname: '2026-pydbsrt.fr', search: '?replay=   ' }), false);
});

test('createLazyReplayCloud defers module load, replays noteBootReady, and delegates 100% of client API', async () => {
  const calls = [];
  let loads = 0;
  const fakeClient = {
    noteBootReady: () => calls.push('noteBootReady'),
    getPlayerToken: () => 'tok-123',
    isAutoUploadEnabled: () => true,
    getSyncState: () => ({ status: 'synced', pending: 1 }),
    listPendingOutbox: () => [{ run_id: 'r1' }],
    readPendingOutboxBytes: (id) => `bytes:${id}`,
    removePendingOutbox: (id) => id === 'r1',
    enqueueSync: (args) => {
      calls.push(['enqueueSync', args]);
      return true;
    },
    checkpointAsync: async (args) => ({ checkpointed: args }),
    flushPendingSync: (opts) => {
      calls.push(['flushPendingSync', opts]);
      return 1;
    },
    flushOutbox: async (opts) => ({ ok: true, opts }),
    listMyReplays: async (opts) => ({ rows: [], opts }),
    scheduleRunUpload: async (args) => ({ scheduled: args }),
    uploadNow: async (args) => ({ uploaded: args }),
    downloadReplay: async (id, opts) => ({ id, opts }),
    deleteReplay: async (id, opts) => ({ deleted: id, opts }),
    dispose: () => calls.push('dispose'),
  };
  const lazy = createLazyReplayCloud(
    { settings: { replayCloud: true } },
    {
      loadModule: async () => {
        loads++;
        return { createReplayCloudClient: () => fakeClient };
      },
    }
  );

  // Pre-load defaults (zero module load triggered for read-only methods)
  assert.equal(lazy.getPlayerToken(), '');
  assert.equal(lazy.isAutoUploadEnabled(), true);
  assert.equal(lazy.isEnabled(), true);
  assert.deepEqual(lazy.getSyncState(), { status: 'idle', pending: 0 });
  assert.deepEqual(lazy.listPendingOutbox(), []);
  assert.equal(lazy.readPendingOutboxBytes('r1'), null);
  assert.equal(lazy.removePendingOutbox('r1'), false);
  lazy.noteBootReady();
  lazy.dispose();
  assert.equal(loads, 0);

  // Pre-load pagehide writes queue and trigger lazy load without dropping payload (OR-merging keepalive flag)
  assert.equal(lazy.enqueueSync({ id: 1 }), true);
  assert.deepEqual(lazy.getSyncState(), { status: 'queued', pending: 1 });
  assert.equal(lazy.flushPendingSync({ keepalive: true }), 1);
  assert.equal(lazy.flushPendingSync({ keepalive: false }), 1);

  // First async call loads once and flushes deferred noteBootReady + queued enqueueSync + flushPendingSync(keepalive:true)
  assert.deepEqual(await lazy.flushOutbox({ reason: 'test' }), { ok: true, opts: { reason: 'test' } });
  assert.equal(loads, 1);
  assert.deepEqual(calls, [
    'noteBootReady',
    ['enqueueSync', { id: 1 }],
    ['flushPendingSync', { keepalive: true }],
  ]);

  // Second ensureLoaded is idempotent; post-load sync & async methods delegate 100%
  await lazy.ensureLoaded();
  assert.equal(loads, 1);
  lazy.noteBootReady();
  assert.equal(lazy.getPlayerToken(), 'tok-123');
  assert.equal(lazy.isAutoUploadEnabled(), true);
  assert.equal(lazy.isEnabled(), true);
  assert.deepEqual(lazy.getSyncState(), { status: 'synced', pending: 1 });
  assert.deepEqual(lazy.listPendingOutbox(), [{ run_id: 'r1' }]);
  assert.equal(lazy.readPendingOutboxBytes('r1'), 'bytes:r1');
  assert.equal(lazy.removePendingOutbox('r1'), true);
  assert.equal(lazy.enqueueSync({ id: 2 }), true);
  assert.deepEqual(await lazy.checkpointAsync({ id: 3 }), { checkpointed: { id: 3 } });
  assert.equal(lazy.flushPendingSync(), 1);
  assert.deepEqual(await lazy.listMyReplays({ limit: 5 }), { rows: [], opts: { limit: 5 } });
  assert.deepEqual(await lazy.scheduleRunUpload('rec'), { scheduled: 'rec' });
  assert.deepEqual(await lazy.uploadNow('rec'), { uploaded: 'rec' });
  assert.deepEqual(await lazy.downloadReplay('abc', { a: 1 }), { id: 'abc', opts: { a: 1 } });
  assert.deepEqual(await lazy.deleteReplay('abc', { pendingRunId: 'p1' }), {
    deleted: 'abc',
    opts: { pendingRunId: 'p1' },
  });
  lazy.dispose();
  assert.ok(calls.includes('dispose'));
  for (const key of Object.keys(fakeClient)) {
    assert.equal(typeof lazy[key], 'function', `createLazyReplayCloud missing API key: ${key}`);
  }
});

test('regression: symmetric return types, schedule-before-flush ordering, pre-load removal, rejection recovery & storage errors', async () => {
  const { createReplayCloudClient, REPLAY_OUTBOX_STORAGE_KEY } = await import('../src/app/replayCloud.js');
  const store = new Map();
  let failRemove = false;
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      if (failRemove) throw new Error('quota_error');
      store.set(k, String(v));
    },
    removeItem: (k) => {
      if (failRemove) throw new Error('storage_readonly');
      store.delete(k);
    },
  };
  const realClient = createReplayCloudClient({ storage, fetchFn: null, win: null, apiBase: '' });
  assert.equal(realClient.removePendingOutbox(''), false);
  assert.equal(realClient.removePendingOutbox('missing'), false);
  assert.equal(typeof realClient.flushPendingSync(), 'number');
  assert.equal(realClient.flushPendingSync(), 0);
  // Real client persisted item removal: true when persisted, false when storage.removeItem throws
  store.set(REPLAY_OUTBOX_STORAGE_KEY, JSON.stringify([{ runId: 'run_persist_1', bytesB64: 'YWJj' }]));
  failRemove = true;
  assert.equal(realClient.removePendingOutbox('run_persist_1'), false);
  failRemove = false;
  assert.equal(realClient.removePendingOutbox('run_persist_1'), true);
  assert.equal(realClient.removePendingOutbox('run_persist_1'), false);
  realClient.dispose();

  // P1 race: scheduleRunUpload BEFORE flushPendingSync({ keepalive: true }) during deferred lazy load
  let resolveMod;
  const order = [];
  const deferredMod = new Promise((r) => {
    resolveMod = r;
  });
  const orderedLazy = createLazyReplayCloud(
    {},
    {
      loadModule: () => deferredMod,
    }
  );
  const schedPromise = orderedLazy.scheduleRunUpload({ runId: 'run_sched_1' });
  assert.equal(orderedLazy.flushPendingSync({ keepalive: true }), 1);
  resolveMod({
    createReplayCloudClient: () => ({
      scheduleRunUpload: (a) => {
        order.push(['schedule', a.runId]);
        return Promise.resolve({ ok: true, id: a.runId });
      },
      flushPendingSync: (o) => {
        order.push(['flush', Boolean(o?.keepalive)]);
        return 1;
      },
    }),
  });
  assert.deepEqual(await schedPromise, { ok: true, id: 'run_sched_1' });
  assert.deepEqual(order, [
    ['schedule', 'run_sched_1'],
    ['flush', true],
  ]);

  // Pre-load removePendingOutbox cancels queuedSyncs item so it is NOT passed to real.enqueueSync after load
  const drained = [];
  const fakeClient = {
    enqueueSync: (a) => drained.push(a.runId),
    removePendingOutbox: (id) => Boolean(id === 'r1'),
    flushPendingSync: (opts) => (opts?.keepalive ? 2 : 1),
  };
  let attempts = 0;
  const lazy = createLazyReplayCloud(
    {},
    {
      loadModule: async () => {
        attempts++;
        if (attempts === 1) throw new Error('transient_chunk_error');
        return { createReplayCloudClient: () => fakeClient };
      },
    }
  );

  // First load fails -> must NOT permanently poison ensureLoaded; queued items survive for retry
  await assert.rejects(() => lazy.ensureLoaded(), /transient_chunk_error/);
  assert.equal(lazy.removePendingOutbox('r_absent'), false);
  lazy.enqueueSync({ runId: 'r_drop', bytesB64: 'abc' });
  lazy.enqueueSync({ runId: 'r_keep', bytesB64: 'def' });
  assert.equal(lazy.removePendingOutbox('r_drop'), true);
  assert.equal(lazy.flushPendingSync({ keepalive: true }), 1);

  // Second load succeeds, drains only r_keep, and delegates post-load contracts
  await lazy.ensureLoaded();
  assert.equal(attempts, 2);
  assert.deepEqual(drained, ['r_keep']);
  assert.equal(lazy.removePendingOutbox('r1'), true);
  assert.equal(lazy.removePendingOutbox('missing'), false);
  assert.equal(lazy.flushPendingSync({ keepalive: true }), 2);
  assert.equal(lazy.flushPendingSync({ keepalive: false }), 1);
});

test('createLazyReplaySessionActions loads session + recorder once and delegates 100% of API', async () => {
  const calls = [];
  let recorderLoads = 0;
  const fakeActions = {
    startBarForKind: (k) => calls.push(['bar', k]),
    watchLastReplay: (opts) => calls.push(['watch', opts]),
    saveReplayIbr2: () => calls.push('save'),
    importReplayBytes: (bytes) => calls.push(['import', bytes]),
    playCloudReplay: (id) => calls.push(['playCloud', id]),
    downloadCloudReplay: (id, opts) => {
      calls.push(['download', id, opts]);
      return opts.filename;
    },
    exitReplay: (opts) => calls.push(['exit', opts]),
    cleanupOnTitleReturn: () => calls.push('cleanup'),
  };
  const lazy = createLazyReplaySessionActions(
    {},
    {
      loadSession: async () => ({ createReplaySessionActions: () => fakeActions }),
      ensureReplayRecorder: async () => {
        recorderLoads++;
      },
    }
  );

  lazy.cleanupOnTitleReturn();
  await lazy.exitReplay({ keep: true });
  await lazy.startBarForKind('cloud');
  await lazy.watchLastReplay({ from: 'menu' });
  await lazy.playCloudReplay('r42');
  const fname = await lazy.downloadCloudRow(
    { id: 'r42', score: 12000, sectorReached: 2, outcome: 'VICTORY' },
    new Uint8Array([1, 2])
  );
  assert.ok(fname.endsWith('.ibr2'));
  await lazy.downloadCloudReplay('r99', { filename: 'custom.ibr2' });
  await lazy.saveReplayIbr2();
  await lazy.importReplayBytes(new Uint8Array([9]));
  lazy.exitReplay({ sync: true });
  lazy.cleanupOnTitleReturn();
  assert.equal(recorderLoads, 1);
  assert.equal(calls.length, 10);
  for (const key of Object.keys(fakeActions)) {
    assert.equal(typeof lazy[key], 'function', `createLazyReplaySessionActions missing API key: ${key}`);
  }
});

test('createLazyReplaysModal, createLazyShipPreview, and createLazySessionTelemetry preserve 100% API parity', async () => {
  const modalCalls = [];
  const fakeModal = {
    isOpen: () => true,
    close: (opts) => modalCalls.push(['close', opts]),
    open: (opts) => modalCalls.push(['open', opts]),
    toggle: () => modalCalls.push('toggle'),
    refresh: () => modalCalls.push('refresh'),
    handleEscape: () => true,
    handleKeydown: (e) => Boolean(e),
    navigateGamepad: (dx, dy) => (modalCalls.push(['nav', dx, dy]), true),
    activateGamepad: () => (modalCalls.push('act'), true),
    backGamepad: () => (modalCalls.push('back'), true),
  };
  const modal = createLazyReplaysModal(
    {},
    { loadModule: async () => ({ createReplayHistoryModal: () => fakeModal }) }
  );
  assert.equal(modal.isOpen(), false);
  assert.equal(modal.handleEscape(), false);
  assert.equal(modal.handleKeydown({ key: 'Escape' }), false);
  assert.equal(modal.navigateGamepad(0, 1), false);
  assert.equal(modal.activateGamepad(), false);
  assert.equal(modal.backGamepad(), false);
  modal.close({ silent: true });
  await modal.open({ tab: 'mine' });
  assert.equal(modal.isOpen(), true);
  assert.equal(modal.handleEscape(), true);
  assert.equal(modal.handleKeydown({ key: 'Escape' }), true);
  assert.equal(modal.navigateGamepad(1, 0), true);
  assert.equal(modal.activateGamepad(), true);
  assert.equal(modal.backGamepad(), true);
  await modal.toggle();
  await modal.refresh();
  modal.close({ reason: 'esc' });
  assert.equal(modalCalls.length, 7);
  for (const key of Object.keys(fakeModal)) {
    assert.equal(typeof modal[key], 'function', `createLazyReplaysModal missing API key: ${key}`);
  }

  const previewCalls = [];
  const fakePreview = {
    isActive: () => true,
    syncLivery: (c) => previewCalls.push(['livery', c]),
    setPresetView: (v) => previewCalls.push(['cam', v]),
    orbitGamepad: (rx, ry, z, dt) => (previewCalls.push(['orbit', rx, ry, z, dt]), true),
    getCameraState: () => ({ yaw: 1, pitch: 0.2, dist: 8, autoSpin: false }),
    setActive: (on) => previewCalls.push(['active', on]),
    dispose: () => previewCalls.push('dispose'),
  };
  const preview = createLazyShipPreview(() => ({ container: 'mock' }), {
    loadModule: async () => ({ createShipPreview: () => fakePreview }),
  });
  assert.equal(preview.isActive(), false);
  assert.equal(preview.orbitGamepad(0.5, 0, 0, 0.016), false);
  assert.equal(preview.getCameraState(), null);
  preview.syncLivery({ arwingLivery: 'RED' });
  preview.setPresetView('rear');
  preview.setActive(false);
  assert.equal(previewCalls.length, 0);
  preview.setActive(true);
  await preview.ensureLoaded();
  assert.equal(preview.isActive(), true);
  assert.deepEqual(previewCalls, [
    ['livery', { arwingLivery: 'RED' }],
    ['cam', 'rear'],
    ['active', true],
  ]);
  assert.equal(preview.orbitGamepad(0.5, -0.2, 0.3, 0.016), true);
  assert.deepEqual(preview.getCameraState(), { yaw: 1, pitch: 0.2, dist: 8, autoSpin: false });
  preview.setActive(false);
  preview.setPresetView('front');
  preview.syncLivery({ arwingLivery: 'BLUE' });
  preview.dispose();
  assert.equal(previewCalls.length, 8);
  for (const key of Object.keys(fakePreview)) {
    assert.equal(typeof preview[key], 'function', `createLazyShipPreview missing API key: ${key}`);
  }

  const telCalls = [];
  const fakeTel = {
    sessionId: 'sess-9',
    isEnabled: () => true,
    recordFrame: (dt, st) => telCalls.push(['frame', dt, st]),
    noteBootReady: () => telCalls.push('bootReady'),
    noteRunStart: (o) => telCalls.push(['runStart', o]),
    noteInputMode: (m) => telCalls.push(['inputMode', m]),
    noteUiOpen: (n) => telCalls.push(['uiOpen', n]),
    getUploadContext: () => ({ sid: 's1' }),
    buildPayload: (r) => ({ reason: r }),
    flush: (r) => {
      telCalls.push(['flush', r]);
      return true;
    },
    dispose: () => telCalls.push('dispose'),
    getBeaconsSent: () => 2,
  };
  const telemetry = createLazySessionTelemetry(
    {},
    { loadModule: async () => ({ createSessionTelemetry: () => fakeTel }) }
  );
  assert.equal(telemetry.getReal(), null);
  assert.equal(telemetry.sessionId, '');
  assert.equal(telemetry.isEnabled(), false);
  assert.equal(telemetry.getUploadContext(), null);
  assert.equal(telemetry.buildPayload('pre'), null);
  assert.equal(telemetry.getBeaconsSent(), 0);
  telemetry.recordFrame(16.6, {});
  telemetry.noteBootReady();
  telemetry.noteUiOpen('settings');
  telemetry.noteRunStart({ level: 1 });
  telemetry.noteInputMode('keyboard');
  telemetry.dispose();
  assert.equal(await telemetry.flush('test'), true);
  assert.ok(telemetry.getReal());
  assert.equal(telemetry.sessionId, 'sess-9');
  assert.equal(telemetry.isEnabled(), true);
  assert.deepEqual(telemetry.getUploadContext(), { sid: 's1' });
  assert.deepEqual(telemetry.buildPayload('ok'), { reason: 'ok' });
  assert.equal(telemetry.getBeaconsSent(), 2);
  telemetry.noteBootReady();
  telemetry.noteUiOpen('replays');
  telemetry.noteRunStart({ level: 2 });
  telemetry.noteInputMode('gamepad');
  telemetry.recordFrame(16.6, {});
  assert.equal(telemetry.flush('sync'), true);
  telemetry.dispose();
  assert.equal(telCalls.length, 12);
  for (const key of Object.keys(fakeTel)) {
    assert.ok(key in telemetry, `createLazySessionTelemetry missing API key: ${key}`);
  }
});
