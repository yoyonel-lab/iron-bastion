import { formatCloudReplayFilename } from '../ui/replayFileIo.js';

/**
 * Lazy dynamic-import adapters for non-boot UI, cloud replay, and 3D preview controllers.
 * Keeps `main-*.js` strictly focused on critical startup & S1 flight while preserving 100%
 * API parity with callers (`uiShell`, `appController`, `debugApi`, `settingsPanel`).
 */

export function createLazyReplayCloud(factoryOpts, { loadModule = () => import('./replayCloud.js') } = {}) {
  let real = null;
  let pending = null;
  let bootReadyPending = false;

  const ensure = () => {
    if (real) return Promise.resolve(real);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => loadModule())
        .then((mod) => {
          real = mod.createReplayCloudClient(factoryOpts);
          if (bootReadyPending) {
            bootReadyPending = false;
            real.noteBootReady?.();
          }
          return real;
        });
    }
    return pending;
  };

  return {
    ensureLoaded: ensure,
    noteBootReady: () => {
      if (real) real.noteBootReady?.();
      else bootReadyPending = true;
    },
    getSyncState: () => real?.getSyncState?.() ?? { status: 'idle', pending: 0 },
    isEnabled: () => real?.isEnabled?.() ?? factoryOpts?.settings?.replayCloud !== false,
    readPendingOutboxBytes: (runId) => real?.readPendingOutboxBytes?.(runId) ?? null,
    removePendingOutbox: (runId) => real?.removePendingOutbox?.(runId) ?? false,
    enqueueSync: (args) => real?.enqueueSync?.(args) ?? false,
    flushPendingSync: () => real?.flushPendingSync?.() ?? false,
    flushOutbox: (opts) => ensure().then((c) => c.flushOutbox(opts)),
    listMyReplays: (opts) => ensure().then((c) => c.listMyReplays(opts)),
    scheduleRunUpload: (args) => ensure().then((c) => c.scheduleRunUpload(args)),
    uploadNow: (args) => ensure().then((c) => c.uploadNow(args)),
    downloadReplay: (id, opts) => ensure().then((c) => c.downloadReplay(id, opts)),
    deleteReplay: (id) => ensure().then((c) => c.deleteReplay(id)),
  };
}

export function createLazyReplaySessionActions(
  factoryOpts,
  { loadSession = () => import('./replaySession.js'), ensureReplayRecorder = null } = {}
) {
  let real = null;
  let pending = null;

  const ensure = () => {
    if (real) return Promise.resolve(real);
    if (!pending) {
      pending = Promise.all([Promise.resolve().then(() => loadSession()), ensureReplayRecorder?.()]).then(
        ([mod]) => {
          real = mod.createReplaySessionActions(factoryOpts);
          return real;
        }
      );
    }
    return pending;
  };

  return {
    ensureLoaded: ensure,
    watchLastReplay: (...args) => ensure().then((a) => a.watchLastReplay(...args)),
    playCloudReplay: (...args) => ensure().then((a) => a.playCloudReplay(...args)),
    downloadCloudReplay: (id, opts) => ensure().then((a) => a.downloadCloudReplay(id, opts)),
    downloadCloudRow: (row, pendingBytes) =>
      ensure().then((a) =>
        a.downloadCloudReplay(row.id, { pendingBytes, filename: formatCloudReplayFilename(row) })
      ),
    saveLastReplay: (...args) => ensure().then((a) => a.saveLastReplay(...args)),
    importReplayFile: (...args) => ensure().then((a) => a.importReplayFile(...args)),
    exitReplay: (...args) => (real ? real.exitReplay(...args) : ensure().then((a) => a.exitReplay(...args))),
  };
}

export function createLazyReplaysModal(
  factoryOpts,
  { loadModule = () => import('../ui/replayHistoryModal.js') } = {}
) {
  let real = null;
  let pending = null;

  const ensure = () => {
    if (real) return Promise.resolve(real);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => loadModule())
        .then((mod) => {
          real = mod.createReplayHistoryModal(factoryOpts);
          return real;
        });
    }
    return pending;
  };

  return {
    ensureLoaded: ensure,
    isOpen: () => real?.isOpen?.() ?? false,
    close: (opts) => real?.close?.(opts),
    open: (...args) => ensure().then((m) => m.open(...args)),
    toggle: (...args) => ensure().then((m) => m.toggle(...args)),
    refresh: (...args) => ensure().then((m) => m.refresh(...args)),
  };
}

export function createLazyShipPreview(
  getInitOpts,
  { loadModule = () => import('../graphics/shipPreview.js') } = {}
) {
  let real = null;
  let pending = null;
  let pendingActive = false;
  let pendingLivery = null;
  let pendingPresetCam = null;

  const ensure = () => {
    if (real) return Promise.resolve(real);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => loadModule())
        .then((mod) => {
          real = mod.createShipPreview(getInitOpts());
          if (pendingLivery) real.syncLivery?.(pendingLivery);
          if (pendingPresetCam) real.setPresetView?.(pendingPresetCam);
          real.setActive?.(pendingActive);
          return real;
        });
    }
    return pending;
  };

  return {
    ensureLoaded: ensure,
    setActive: (on) => {
      pendingActive = Boolean(on);
      if (real) {
        real.setActive?.(pendingActive);
        return;
      }
      if (pendingActive) ensure().catch(() => {});
    },
    setPresetView: (cam) => {
      pendingPresetCam = cam;
      real?.setPresetView?.(cam);
    },
    syncLivery: (cfg) => {
      pendingLivery = cfg;
      real?.syncLivery?.(cfg);
    },
    dispose: () => real?.dispose?.(),
  };
}

export function createLazySessionTelemetry(
  factoryOpts,
  { loadModule = () => import('./sessionTelemetry.js') } = {}
) {
  let real = null;
  let pending = null;
  let bootReady = false;
  const queuedUiOpens = [];
  const queuedRunStarts = [];

  const ensure = () => {
    if (real) return Promise.resolve(real);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => loadModule())
        .then((mod) => {
          real = mod.createSessionTelemetry(factoryOpts);
          if (bootReady) real.noteBootReady?.();
          while (queuedUiOpens.length) real.noteUiOpen?.(queuedUiOpens.shift());
          while (queuedRunStarts.length) real.noteRunStart?.(queuedRunStarts.shift());
          return real;
        });
    }
    return pending;
  };

  return {
    ensureLoaded: ensure,
    getReal: () => real,
    recordFrame: (rawDtMs, stats) => real?.recordFrame?.(rawDtMs, stats),
    noteBootReady: () => {
      if (real) real.noteBootReady?.();
      else bootReady = true;
    },
    noteRunStart: (opts) => {
      if (real) real.noteRunStart?.(opts);
      else queuedRunStarts.push(opts);
    },
    noteUiOpen: (name) => {
      if (real) real.noteUiOpen?.(name);
      else queuedUiOpens.push(name);
    },
    getUploadContext: () => real?.getUploadContext?.() ?? null,
    flush: (...args) => (real ? real.flush?.(...args) : ensure().then((t) => t.flush?.(...args))),
  };
}
