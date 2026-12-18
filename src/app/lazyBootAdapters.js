import { formatCloudReplayFilename } from '../ui/replayFileIo.js';
import { createArwingRig } from '../entities/ArwingRig.js';

function makeLazy(load) {
  let real = null;
  let pending = null;
  const ensure = () =>
    real
      ? Promise.resolve(real)
      : (pending ??= Promise.resolve()
          .then(load)
          .then((r) => (real = r)));
  return { ensure, get: () => real };
}

export function createLazyReplayCloud(factoryOpts, { loadModule = () => import('./replayCloud.js') } = {}) {
  let bootReadyPending = false;
  let flushPending = false;
  const queuedSyncs = [];
  const { ensure, get } = makeLazy(() =>
    Promise.resolve()
      .then(() => loadModule())
      .then((mod) => {
        const real = mod.createReplayCloudClient(factoryOpts);
        if (bootReadyPending) {
          bootReadyPending = false;
          real.noteBootReady?.();
        }
        while (queuedSyncs.length) real.enqueueSync?.(queuedSyncs.shift());
        if (flushPending) {
          const fpOpts = flushPending;
          flushPending = null;
          real.flushPendingSync?.(fpOpts);
        }
        return real;
      })
  );
  const autoDef = () => get()?.isAutoUploadEnabled?.() ?? factoryOpts?.settings?.replayCloud !== false;

  return {
    ensureLoaded: ensure,
    noteBootReady: () => (get() ? get().noteBootReady?.() : (bootReadyPending = true)),
    getPlayerToken: () => get()?.getPlayerToken?.() ?? '',
    isAutoUploadEnabled: autoDef,
    isEnabled: autoDef,
    getSyncState: () =>
      get()?.getSyncState?.() ?? { status: queuedSyncs.length ? 'queued' : 'idle', pending: queuedSyncs.length },
    listPendingOutbox: () => get()?.listPendingOutbox?.() ?? [],
    readPendingOutboxBytes: (id) => get()?.readPendingOutboxBytes?.(id) ?? null,
    removePendingOutbox: (id) => get()?.removePendingOutbox?.(id) ?? false,
    enqueueSync: (args) =>
      get() ? (get().enqueueSync?.(args) ?? false) : (queuedSyncs.push(args), ensure().catch(() => {}), true),
    checkpointAsync: (args) => ensure().then((c) => c.checkpointAsync(args)),
    flushPendingSync: (opts) =>
      get()
        ? (get().flushPendingSync?.(opts) ?? false)
        : ((flushPending = { keepalive: Boolean(flushPending?.keepalive || opts?.keepalive) }),
          ensure().catch(() => {}),
          true),
    flushOutbox: (o) => ensure().then((c) => c.flushOutbox(o)),
    listMyReplays: (o) => ensure().then((c) => c.listMyReplays(o)),
    scheduleRunUpload: (a) => ensure().then((c) => c.scheduleRunUpload(a)),
    uploadNow: (a) => ensure().then((c) => c.uploadNow(a)),
    downloadReplay: (id, o) => ensure().then((c) => c.downloadReplay(id, o)),
    deleteReplay: (id, o) => ensure().then((c) => c.deleteReplay(id, o)),
    dispose: () => get()?.dispose?.(),
  };
}

export function createLazyReplaySessionActions(
  factoryOpts,
  { loadSession = () => import('./replaySession.js'), ensureReplayRecorder = null } = {}
) {
  const { ensure, get } = makeLazy(() =>
    Promise.all([Promise.resolve().then(() => loadSession()), ensureReplayRecorder?.()]).then(([mod]) =>
      mod.createReplaySessionActions(factoryOpts)
    )
  );
  const fwd =
    (k) =>
    (...a) =>
      ensure().then((s) => s[k](...a));

  return {
    ensureLoaded: ensure,
    startBarForKind: fwd('startBarForKind'),
    watchLastReplay: fwd('watchLastReplay'),
    saveReplayIbr2: fwd('saveReplayIbr2'),
    importReplayBytes: fwd('importReplayBytes'),
    playCloudReplay: fwd('playCloudReplay'),
    downloadCloudReplay: fwd('downloadCloudReplay'),
    downloadCloudRow: (row, pendingBytes) =>
      ensure().then((a) =>
        a.downloadCloudReplay(row.id, { pendingBytes, filename: formatCloudReplayFilename(row) })
      ),
    exitReplay: (...a) => (get() ? get().exitReplay(...a) : ensure().then((s) => s.exitReplay(...a))),
    cleanupOnTitleReturn: (...a) => get()?.cleanupOnTitleReturn?.(...a),
  };
}

export function createLazyReplaysModal(
  factoryOpts,
  { loadModule = () => import('../ui/replayHistoryModal.js') } = {}
) {
  const { ensure, get } = makeLazy(() =>
    Promise.resolve()
      .then(() => loadModule())
      .then((m) => m.createReplayHistoryModal(factoryOpts))
  );
  return {
    ensureLoaded: ensure,
    isOpen: () => get()?.isOpen?.() ?? false,
    close: (o) => get()?.close?.(o),
    open: (...a) => ensure().then((m) => m.open(...a)),
    toggle: (...a) => ensure().then((m) => m.toggle(...a)),
    refresh: (...a) => ensure().then((m) => m.refresh(...a)),
    handleEscape: () => get()?.handleEscape?.() ?? false,
    handleKeydown: (e) => get()?.handleKeydown?.(e) ?? false,
    navigateGamepad: (dx, dy) => get()?.navigateGamepad?.(dx, dy) ?? false,
    activateGamepad: () => get()?.activateGamepad?.() ?? false,
    backGamepad: () => get()?.backGamepad?.() ?? false,
  };
}

export function createLazyShipPreview(
  getInitOpts,
  { loadModule = () => import('../graphics/shipPreview.js') } = {}
) {
  let pendingActive = false;
  let pendingLivery = null;
  let pendingPresetCam = null;
  const { ensure, get } = makeLazy(() =>
    Promise.resolve()
      .then(() => loadModule())
      .then((mod) => {
        const real = mod.createShipPreview({ createArwingRig, ...getInitOpts() });
        if (pendingLivery) real.syncLivery?.(pendingLivery);
        if (pendingPresetCam) real.setPresetView?.(pendingPresetCam);
        real.setActive?.(pendingActive);
        return real;
      })
  );

  return {
    ensureLoaded: ensure,
    isActive: () => get()?.isActive?.() ?? pendingActive,
    setActive: (on) => {
      pendingActive = Boolean(on);
      if (get()) return void get().setActive?.(pendingActive);
      if (pendingActive) ensure().catch(() => {});
    },
    setPresetView: (cam) => {
      pendingPresetCam = cam;
      get()?.setPresetView?.(cam);
    },
    orbitGamepad: (rx, ry, zoom, dt) => Boolean(get()?.orbitGamepad?.(rx, ry, zoom, dt)),
    getCameraState: () => get()?.getCameraState?.() ?? null,
    syncLivery: (cfg) => {
      pendingLivery = cfg;
      get()?.syncLivery?.(cfg);
    },
    dispose: () => get()?.dispose?.(),
  };
}

export function createLazyControlsTestStage(
  getInitOpts,
  { loadModule = () => import('../graphics/controlsTestStage.js') } = {}
) {
  let pendingActive = false;
  let pendingLivery = null;
  let pendingProvider = null;
  let pendingOnFrame = null;
  const { ensure, get } = makeLazy(() =>
    Promise.resolve()
      .then(() => loadModule())
      .then((mod) => {
        const real = mod.createControlsTestStage({ createArwingRig, ...getInitOpts() });
        if (pendingProvider) real.setInputProvider?.(pendingProvider);
        if (pendingOnFrame) real.setOnFrame?.(pendingOnFrame);
        if (pendingLivery) real.syncLivery?.(pendingLivery);
        real.setActive?.(pendingActive);
        return real;
      })
  );

  return {
    ensureLoaded: ensure,
    isActive: () => get()?.isActive?.() ?? pendingActive,
    setActive: (on) => {
      pendingActive = Boolean(on);
      if (get()) return void get().setActive?.(pendingActive);
      if (pendingActive) ensure().catch(() => {});
    },
    setInputProvider: (fn) => {
      pendingProvider = fn;
      get()?.setInputProvider?.(fn);
    },
    setOnFrame: (fn) => {
      pendingOnFrame = fn;
      get()?.setOnFrame?.(fn);
    },
    toggleCamera: () => get()?.toggleCamera?.() ?? 'chase',
    triggerDemo: (action) => Boolean(get()?.triggerDemo?.(action)),
    getSimSnapshot: () => get()?.getSimSnapshot?.() ?? null,
    syncLivery: (cfg) => {
      pendingLivery = cfg;
      get()?.syncLivery?.(cfg);
    },
    dispose: () => get()?.dispose?.(),
  };
}

export function createLazySessionTelemetry(
  factoryOpts,
  { loadModule = () => import('./sessionTelemetry.js') } = {}
) {
  let bootReady = false;
  const qUi = [];
  const qRun = [];
  const qInp = [];
  const { ensure, get } = makeLazy(() =>
    Promise.resolve()
      .then(() => loadModule())
      .then((mod) => {
        const real = mod.createSessionTelemetry(factoryOpts);
        if (bootReady) real.noteBootReady?.();
        while (qUi.length) real.noteUiOpen?.(qUi.shift());
        while (qRun.length) real.noteRunStart?.(qRun.shift());
        while (qInp.length) real.noteInputMode?.(qInp.shift());
        return real;
      })
  );

  return {
    ensureLoaded: ensure,
    getReal: get,
    get sessionId() {
      return get()?.sessionId ?? '';
    },
    isEnabled: () => get()?.isEnabled?.() ?? false,
    recordFrame: (dt, st) => get()?.recordFrame?.(dt, st),
    noteBootReady: () => (get() ? get().noteBootReady?.() : (bootReady = true)),
    noteRunStart: (o) => (get() ? get().noteRunStart?.(o) : qRun.push(o)),
    noteInputMode: (m) => (get() ? get().noteInputMode?.(m) : qInp.push(m)),
    noteUiOpen: (n) => (get() ? get().noteUiOpen?.(n) : qUi.push(n)),
    getUploadContext: () => get()?.getUploadContext?.() ?? null,
    buildPayload: (...a) => get()?.buildPayload?.(...a) ?? null,
    flush: (...a) => (get() ? get().flush?.(...a) : ensure().then((t) => t.flush?.(...a))),
    dispose: () => get()?.dispose?.(),
    getBeaconsSent: () => get()?.getBeaconsSent?.() ?? 0,
  };
}
