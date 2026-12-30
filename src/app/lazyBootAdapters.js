// @ts-check
import { formatCloudReplayFilename } from '../ui/replayFileIo.js';
import { createArwingRig } from '../entities/ArwingRig.js';

/**
 * Deduplicates an async factory into a cached `{ ensure, get }` handle.
 *
 * @template T
 * @param {() => Promise<T>} load Async initializer.
 * @returns {{ ensure: () => Promise<T>, get: () => T | null }} Cached lazy handle.
 */
function makeLazy(load) {
  /** @type {T | null} */
  let real = null;
  /** @type {Promise<T> | null} */
  let pending = null;
  const ensure = () => {
    if (real) return Promise.resolve(real);
    if (!pending) {
      const req = Promise.resolve()
        .then(load)
        .then((r) => {
          real = r;
          return r;
        })
        .catch((err) => {
          if (pending === req) pending = null;
          throw err;
        });
      pending = req;
    }
    return pending;
  };
  return { ensure, get: () => real };
}

function dropQueuedById(list, id, getArgs, onDrop = null) {
  let removed = false;
  for (let i = list.length - 1; i >= 0; i--) {
    const args = getArgs(list[i]);
    if ((args?.runId || args?.recording?.meta?.runId) !== id) continue;
    const [dropped] = list.splice(i, 1);
    onDrop?.(dropped);
    removed = true;
  }
  return removed;
}

/**
 * Creates a lazy proxy for `replayCloud` that queues boot-ready signals, outbox syncs,
 * and pending flushes until the real client module finishes loading.
 *
 * @param {Record<string, any>} factoryOpts Options forwarded to `createReplayCloudClient`.
 * @param {{ loadModule?: () => Promise<any> }} [loader] Optional dynamic import override for tests.
 * @returns {Record<string, any>} Proxy matching the `createReplayCloudClient` API surface plus `ensureLoaded`.
 */
export function createLazyReplayCloud(factoryOpts, { loadModule = () => import('./replayCloud.js') } = {}) {
  let bootReadyPending = false;
  /** @type {{ keepalive: boolean } | false | null} */
  let flushPending = false;
  /** @type {any[]} */
  const queuedSyncs = [];
  /** @type {Array<{ args: any, resolve: (v: any) => void, reject: (e: any) => void }>} */
  const queuedSchedules = [];
  const { ensure, get } = makeLazy(() =>
    Promise.resolve()
      .then(() => loadModule())
      .then((mod) => {
        const real = mod.createReplayCloudClient(factoryOpts);
        if (bootReadyPending) {
          bootReadyPending = false;
          real.noteBootReady?.();
        }
        while (queuedSyncs.length) {
          const item = queuedSyncs.shift();
          real.enqueueSync?.(item);
        }
        while (queuedSchedules.length) {
          const entry = queuedSchedules.shift();
          if (!entry) continue;
          try {
            Promise.resolve(real.scheduleRunUpload?.(entry.args)).then(entry.resolve, entry.reject);
          } catch (err) {
            entry.reject(err);
          }
        }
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
    getSyncState: () => {
      const real = get();
      if (real?.getSyncState) return real.getSyncState();
      const pending = queuedSyncs.length + queuedSchedules.length;
      return { status: pending ? 'queued' : 'idle', pending };
    },
    listPendingOutbox: () => get()?.listPendingOutbox?.() ?? [],
    readPendingOutboxBytes: (id) => get()?.readPendingOutboxBytes?.(id) ?? null,
    removePendingOutbox: (id) => {
      const real = get();
      if (real) return real.removePendingOutbox?.(id) ?? false;
      if (!id) return false;
      const droppedSync = dropQueuedById(queuedSyncs, id, (it) => it);
      const droppedSched = dropQueuedById(
        queuedSchedules,
        id,
        (e) => e?.args,
        (e) => {
          try {
            e.resolve({ ok: false, cancelled: true });
          } catch {}
        }
      );
      return droppedSync || droppedSched;
    },
    enqueueSync: (args) =>
      get() ? (get().enqueueSync?.(args) ?? false) : (queuedSyncs.push(args), ensure().catch(() => {}), true),
    checkpointAsync: (args) => ensure().then((c) => c.checkpointAsync(args)),
    flushPendingSync: (opts) => {
      if (get()) return get().flushPendingSync?.(opts) ?? 0;
      flushPending = { keepalive: Boolean((flushPending && flushPending.keepalive) || opts?.keepalive) };
      ensure().catch(() => {});
      return queuedSyncs.length + queuedSchedules.length;
    },
    flushOutbox: (o) => ensure().then((c) => c.flushOutbox(o)),
    listMyReplays: (o) => ensure().then((c) => c.listMyReplays(o)),
    scheduleRunUpload: (a) => {
      if (get()) return get().scheduleRunUpload(a);
      return new Promise((resolve, reject) => {
        queuedSchedules.push({ args: a, resolve, reject });
        ensure().catch((err) => {
          const idx = queuedSchedules.findIndex((e) => e.resolve === resolve);
          if (idx >= 0) queuedSchedules.splice(idx, 1);
          reject(err);
        });
      });
    },
    uploadNow: (a) => ensure().then((c) => c.uploadNow(a)),
    downloadReplay: (id, o) => ensure().then((c) => c.downloadReplay(id, o)),
    deleteReplay: (id, o) => ensure().then((c) => c.deleteReplay(id, o)),
    dispose: () => get()?.dispose?.(),
  };
}

/**
 * Creates a lazy proxy for `replaySession` actions (`watchLastReplay`, `saveReplayIbr2`,
 * `importReplayBytes`, `playCloudReplay`, `downloadCloudReplay`, `exitReplay`) that awaits
 * both `replaySession.js` and `ensureReplayRecorder()` before first invocation.
 *
 * @param {Record<string, any>} factoryOpts Options forwarded to `createReplaySessionActions`.
 * @param {{ loadSession?: () => Promise<any>, ensureReplayRecorder?: (() => Promise<any>) | null }} [loader] Optional module/recorder loaders for tests.
 * @returns {Record<string, any>} Proxy for replay session menu/bar actions.
 */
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
    cancelPendingCloudSwitch: () => get()?.cancelPendingCloudSwitch?.(),
    downloadCloudReplay: fwd('downloadCloudReplay'),
    downloadCloudRow: (row, pendingBytes) =>
      ensure().then((a) =>
        a.downloadCloudReplay(row.id, { pendingBytes, filename: formatCloudReplayFilename(row) })
      ),
    exitReplay: (...a) => (get() ? get().exitReplay(...a) : ensure().then((s) => s.exitReplay(...a))),
    cleanupOnTitleReturn: (...a) => get()?.cleanupOnTitleReturn?.(...a),
  };
}

/**
 * Creates a lazy proxy for the My Replays history modal (`replayHistoryModal.js`),
 * deferring DOM/modal initialization until the user opens or toggles the modal.
 *
 * @param {Record<string, any>} factoryOpts Options forwarded to `createReplayHistoryModal`.
 * @param {{ loadModule?: () => Promise<any> }} [loader] Optional dynamic import override for tests.
 * @returns {Record<string, any>} Proxy matching the `createReplayHistoryModal` API surface.
 */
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

/**
 * Creates a lazy proxy for the 3D Arwing livery preview stage in the Ship settings tab,
 * caching pending livery/preset camera state until `setActive(true)` triggers loading.
 *
 * @param {() => Record<string, any>} getInitOpts Lazy options thunk providing canvas/DOM elements and settings getter.
 * @param {{ loadModule?: () => Promise<any> }} [loader] Optional dynamic import override for tests.
 * @returns {Record<string, any>} Proxy matching the `createShipPreview` API surface.
 */
export function createLazyShipPreview(
  getInitOpts,
  { loadModule = () => import('../graphics/shipPreview.js') } = {}
) {
  let pendingActive = false;
  /** @type {any} */
  let pendingLivery = null;
  /** @type {any} */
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

/**
 * Creates a lazy proxy for the 3D interactive controls test stage inside the Controls Showcase modal,
 * caching input provider, frame listener, and ship livery until activated.
 *
 * @param {() => Record<string, any>} getInitOpts Lazy options thunk providing stage DOM elements and settings getter.
 * @param {{ loadModule?: () => Promise<any> }} [loader] Optional dynamic import override for tests.
 * @returns {Record<string, any>} Proxy matching the `createControlsTestStage` API surface.
 */
export function createLazyControlsTestStage(
  getInitOpts,
  { loadModule = () => import('../graphics/controlsTestStage.js') } = {}
) {
  let pendingActive = false;
  /** @type {any} */
  let pendingLivery = null;
  /** @type {any} */
  let pendingProvider = null;
  /** @type {any} */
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

/**
 * Creates a lazy proxy for `sessionTelemetry` that buffers early `noteBootReady`, `noteUiOpen`,
 * `noteRunStart`, and `noteInputMode` events until `sessionTelemetry.js` is loaded.
 *
 * @param {Record<string, any>} factoryOpts Options forwarded to `createSessionTelemetry`.
 * @param {{ loadModule?: () => Promise<any> }} [loader] Optional dynamic import override for tests.
 * @returns {Record<string, any>} Proxy matching the `createSessionTelemetry` API surface.
 */
export function createLazySessionTelemetry(
  factoryOpts,
  { loadModule = () => import('./sessionTelemetry.js') } = {}
) {
  let bootReady = false;
  /** @type {any[]} */
  const qUi = [];
  /** @type {any[]} */
  const qRun = [];
  /** @type {any[]} */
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
