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

test('createLazyReplayCloud defers module load, replays noteBootReady, and delegates all methods', async () => {
  const calls = [];
  let loads = 0;
  const fakeClient = {
    noteBootReady: () => calls.push('noteBootReady'),
    getSyncState: () => ({ status: 'synced', pending: 1 }),
    isEnabled: () => true,
    readPendingOutboxBytes: (id) => `bytes:${id}`,
    removePendingOutbox: (id) => id === 'r1',
    enqueueSync: (args) => {
      calls.push(['enqueueSync', args]);
      return true;
    },
    flushPendingSync: () => {
      calls.push('flushPendingSync');
      return true;
    },
    flushOutbox: async (opts) => ({ ok: true, opts }),
    listMyReplays: async (opts) => ({ rows: [], opts }),
    scheduleRunUpload: async (args) => ({ scheduled: args }),
    uploadNow: async (args) => ({ uploaded: args }),
    downloadReplay: async (id, opts) => ({ id, opts }),
    deleteReplay: async (id) => ({ deleted: id }),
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

  // Pre-load defaults (zero module load triggered)
  assert.deepEqual(lazy.getSyncState(), { status: 'idle', pending: 0 });
  assert.equal(lazy.isEnabled(), true);
  assert.equal(lazy.readPendingOutboxBytes('r1'), null);
  assert.equal(lazy.removePendingOutbox('r1'), false);
  assert.equal(lazy.enqueueSync({ id: 1 }), false);
  assert.equal(lazy.flushPendingSync(), false);
  lazy.noteBootReady();
  assert.equal(loads, 0);

  // First async call loads once and flushes deferred noteBootReady
  assert.deepEqual(await lazy.flushOutbox({ reason: 'test' }), { ok: true, opts: { reason: 'test' } });
  assert.equal(loads, 1);
  assert.deepEqual(calls, ['noteBootReady']);

  // Second ensureLoaded is idempotent; post-load sync methods delegate directly
  await lazy.ensureLoaded();
  assert.equal(loads, 1);
  lazy.noteBootReady();
  assert.equal(calls.length, 2);
  assert.deepEqual(lazy.getSyncState(), { status: 'synced', pending: 1 });
  assert.equal(lazy.isEnabled(), true);
  assert.equal(lazy.readPendingOutboxBytes('r1'), 'bytes:r1');
  assert.equal(lazy.removePendingOutbox('r1'), true);
  assert.equal(lazy.enqueueSync({ id: 2 }), true);
  assert.equal(lazy.flushPendingSync(), true);
  assert.deepEqual(await lazy.listMyReplays({ limit: 5 }), { rows: [], opts: { limit: 5 } });
  assert.deepEqual(await lazy.scheduleRunUpload('rec'), { scheduled: 'rec' });
  assert.deepEqual(await lazy.uploadNow('rec'), { uploaded: 'rec' });
  assert.deepEqual(await lazy.downloadReplay('abc', { a: 1 }), { id: 'abc', opts: { a: 1 } });
  assert.deepEqual(await lazy.deleteReplay('abc'), { deleted: 'abc' });
});

test('createLazyReplaySessionActions loads session + recorder once and formats cloud filenames', async () => {
  const calls = [];
  let recorderLoads = 0;
  const fakeActions = {
    watchLastReplay: (opts) => calls.push(['watch', opts]),
    playCloudReplay: (id) => calls.push(['playCloud', id]),
    downloadCloudReplay: (id, opts) => {
      calls.push(['download', id, opts]);
      return opts.filename;
    },
    saveLastReplay: () => calls.push('save'),
    importReplayFile: (file) => calls.push(['import', file]),
    exitReplay: (opts) => calls.push(['exit', opts]),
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

  await lazy.exitReplay({ keep: true });
  await lazy.watchLastReplay({ from: 'menu' });
  await lazy.playCloudReplay('r42');
  const fname = await lazy.downloadCloudRow(
    { id: 'r42', score: 12000, sectorReached: 2, outcome: 'VICTORY' },
    new Uint8Array([1, 2])
  );
  assert.ok(fname.endsWith('.ibr2'));
  await lazy.downloadCloudReplay('r99', { filename: 'custom.ibr2' });
  await lazy.saveLastReplay();
  await lazy.importReplayFile('file.ibr2');
  lazy.exitReplay({ sync: true });
  assert.equal(recorderLoads, 1);
  assert.equal(calls.length, 8);
});

test('createLazyReplaysModal, createLazyShipPreview, and createLazySessionTelemetry queue pre-load state', async () => {
  const modalCalls = [];
  const modal = createLazyReplaysModal(
    {},
    {
      loadModule: async () => ({
        createReplayHistoryModal: () => ({
          isOpen: () => true,
          close: (opts) => modalCalls.push(['close', opts]),
          open: (opts) => modalCalls.push(['open', opts]),
          toggle: () => modalCalls.push('toggle'),
          refresh: () => modalCalls.push('refresh'),
        }),
      }),
    }
  );
  assert.equal(modal.isOpen(), false);
  modal.close({ silent: true });
  await modal.open({ tab: 'mine' });
  assert.equal(modal.isOpen(), true);
  await modal.toggle();
  await modal.refresh();
  modal.close({ reason: 'esc' });
  assert.equal(modalCalls.length, 4);

  const previewCalls = [];
  const preview = createLazyShipPreview(() => ({ container: 'mock' }), {
    loadModule: async () => ({
      createShipPreview: () => ({
        syncLivery: (c) => previewCalls.push(['livery', c]),
        setPresetView: (v) => previewCalls.push(['cam', v]),
        setActive: (on) => previewCalls.push(['active', on]),
        dispose: () => previewCalls.push('dispose'),
      }),
    }),
  });
  preview.syncLivery({ arwingLivery: 'RED' });
  preview.setPresetView('rear');
  preview.setActive(false);
  assert.equal(previewCalls.length, 0);
  preview.setActive(true);
  await preview.ensureLoaded();
  assert.deepEqual(previewCalls, [
    ['livery', { arwingLivery: 'RED' }],
    ['cam', 'rear'],
    ['active', true],
  ]);
  preview.setActive(false);
  preview.setPresetView('front');
  preview.syncLivery({ arwingLivery: 'BLUE' });
  preview.dispose();
  assert.equal(previewCalls.length, 7);

  const telCalls = [];
  const telemetry = createLazySessionTelemetry(
    {},
    {
      loadModule: async () => ({
        createSessionTelemetry: () => ({
          recordFrame: (dt, st) => telCalls.push(['frame', dt, st]),
          noteBootReady: () => telCalls.push('bootReady'),
          noteRunStart: (o) => telCalls.push(['runStart', o]),
          noteUiOpen: (n) => telCalls.push(['uiOpen', n]),
          getUploadContext: () => ({ sid: 's1' }),
          flush: (r) => {
            telCalls.push(['flush', r]);
            return true;
          },
        }),
      }),
    }
  );
  assert.equal(telemetry.getReal(), null);
  assert.equal(telemetry.getUploadContext(), null);
  telemetry.recordFrame(16.6, {});
  telemetry.noteBootReady();
  telemetry.noteUiOpen('settings');
  telemetry.noteRunStart({ level: 1 });
  assert.equal(await telemetry.flush('test'), true);
  assert.ok(telemetry.getReal());
  assert.deepEqual(telemetry.getUploadContext(), { sid: 's1' });
  telemetry.noteBootReady();
  telemetry.noteUiOpen('replays');
  telemetry.noteRunStart({ level: 2 });
  telemetry.recordFrame(16.6, {});
  assert.equal(telemetry.flush('sync'), true);
  assert.equal(telCalls.length, 9);
});
