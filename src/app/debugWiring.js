// @ts-check
import { parseAaUrlOverride } from '../core/gpuProfile.js';
import { shouldExposeDebugApi } from '../core/debugGate.js';

/** @type {Record<string, number>} */
const CLOUD_DEBUG_MAP = { 1: 1, sky: 1, bands: 1, 2: 2, shadows: 2, ocean: 2, 3: 3, split: 3, ab: 3 };
/** @type {Record<string, number>} */
const AA_DEBUG_MAP = { 1: 1, edges: 1, fxaa: 1, 2: 2, split: 2, ab: 2, 3: 3, spec: 3, variance: 3 };
const clampInt = (raw, lo, hi, fb = 0) => Math.max(lo, Math.min(hi, Number.parseInt(raw, 10) || fb));

/**
 * Starts dynamic imports for debug/recorder/telemetry/cloud modules only when `shouldExposeDebugApi(loc)`
 * allows exposing the debug API, preventing unnecessary chunk fetches on public hosts.
 *
 * @param {Location | any} loc Window location (or mock) checked against `DEBUG_API_GATE_SPEC`.
 * @returns {{ debugApiMod: Promise<any> | null, replayRecorderMod: Promise<any> | null, telemetryMod: Promise<any> | null, replayCloudMod: Promise<any> | null }} Pending module promises or `null` stubs.
 */
export function preloadDebugModules(loc) {
  if (!shouldExposeDebugApi(loc)) {
    return { debugApiMod: null, replayRecorderMod: null, telemetryMod: null, replayCloudMod: null };
  }
  return {
    debugApiMod: import('./debugApi.js'),
    replayRecorderMod: import('./replayRecorder.js'),
    telemetryMod: import('./sessionTelemetry.js'),
    replayCloudMod: import('./replayCloud.js'),
  };
}

/**
 * Eagerly initializes any debug inspectors or overlays requested via URL flags
 * (`?capture=1`, `?shadowInspector=1`, `?giInspector=1`, `?vramAudit=1`, `?st4d=1`, `?analysis=1`).
 *
 * @param {URLSearchParams} urlParams Parsed page query parameters.
 * @param {any} dbg Lazy debug tools handle from `createLazyDebugTools`.
 * @param {any} precomputedGi Precomputed GI subsystem (awaited if GI tools are requested).
 * @param {any} uiShell Root UI shell used to sync ST4D open state.
 * @returns {Promise<void>}
 */
export async function preloadRequestedDebugTools(urlParams, dbg, precomputedGi, uiShell) {
  const cap = urlParams.get('capture') === '1';
  const has = (k) => urlParams.get(k) === '1';
  const tasks = [];
  if ((cap || has('giInspector')) && precomputedGi?.readyPromise) tasks.push(precomputedGi.readyPromise);
  if (cap || has('shadowInspector')) tasks.push(dbg.ensureShadowTools());
  if (cap || has('giInspector')) tasks.push(dbg.ensureGiTools());
  if (cap || has('vramAudit')) tasks.push(dbg.ensureVramAudit());
  if (has('st4d')) tasks.push(dbg.ensureSt4dDebug());
  if (has('analysis')) tasks.push(dbg.ensureAnalysisOverlay());
  if (tasks.length) await Promise.all(tasks);
  if (has('st4d')) uiShell?.setSt4dOpen?.(Boolean(dbg.refs.st4d?.setEnabled(true)));
  if (has('analysis')) dbg.refs.analysis?.setEnabled(true);
  if (has('shadowInspector')) dbg.refs.shadowInspector?.setOpen(true);
  if (has('giInspector')) dbg.refs.giInspectorPanel?.setOpen(true);
}

function initStudioModes(b, refs) {
  import('./studioLiveBridge.js')
    .then(({ createStudioLiveBridge }) => {
      refs.setBridge(
        createStudioLiveBridge({
          api: /** @type {any} */ (window).__IRON_BASTION__,
          urlParams: b.urlParams,
          onPatch: (msg) => {
            refs.getWorkbench()?.handleBridgeMessage?.(msg);
            if (msg?.type === 'ui.patch' && msg.payload) {
              const ov = refs.getUiOverlay();
              if (ov) ov.applyRemotePatch?.(msg.payload);
              else if (refs.pendingUiPatches.length < 32) refs.pendingUiPatches.push(msg.payload);
            }
          },
        })
      );
    })
    .catch((err) => console.warn('[studio] Live bridge failed to load:', err?.message || err));
  if (b.urlParams?.get('workbench') === '1') {
    b.splash?.dismissImmediate?.();
    import('./studioWorkbench.js')
      .then(({ createStudioWorkbench }) => {
        refs.setWorkbench(
          createStudioWorkbench({
            api: /** @type {any} */ (window).__IRON_BASTION__,
            urlParams: b.urlParams,
          })
        );
      })
      .catch((err) => console.warn('[studio] Workbench failed to load:', err?.message || err));
  }
  const wantsUiStudio =
    b.urlParams?.get('uiStudio') === '1' ||
    (b.urlParams?.get('workbench') !== '1' &&
      b.urlParams?.get('fxStudio') !== '1' &&
      b.urlParams?.get('cinematicStudio') !== '1');
  if (b.urlParams?.get('cinematicStudio') === '1') b.splash?.dismissImmediate?.();
  if (wantsUiStudio) {
    if (b.urlParams?.get('uiStudio') === '1') b.splash?.dismissImmediate?.();
    import('../ui/studioUiOverlay.js')
      .then(({ mountStudioUiOverlayFromUrl }) =>
        mountStudioUiOverlayFromUrl({
          api: /** @type {any} */ (window).__IRON_BASTION__,
          urlParams: b.urlParams,
          getBridge: refs.getBridge,
        })
      )
      .then((ref) => {
        refs.setUiOverlay(ref);
        while (refs.pendingUiPatches.length > 0) ref?.applyRemotePatch?.(refs.pendingUiPatches.shift());
      })
      .catch((err) => console.warn('[studio] UI overlay failed to load:', err?.message || err));
  }
}

/**
 * Builds the two-phase `exposeDebugApi` mounter supporting preloading async chunks before
 * first frame and synchronously mounting `window.__IRON_BASTION__` afterwards.
 *
 * @param {Record<string, any>} b Shared boot context bundle.
 * @returns {(opts?: { preloadOnly?: boolean, preloaded?: any }) => Promise<any> | null} Debug API mounter.
 */
export function createDebugApiMounter(b) {
  const { refs, gfx, world, replayCloud } = b;
  const loadDeps = async () => {
    if (!b.debugApiMod) return null;
    const [{ createDebugApi }, replayRecorder, realTelemetry, realReplayCloud] = await Promise.all([
      b.debugApiMod,
      refs.ensureReplayRecorder(),
      refs.telemetry.ensureLoaded(),
      replayCloud.ensureLoaded(),
    ]);
    return { createDebugApi, replayRecorder, realTelemetry, realReplayCloud };
  };
  let studioBridgeRef = null;
  let studioWorkbenchRef = null;
  let studioUiOverlayRef = null;
  /** @type {any[]} */
  const pendingUiPatches = [];
  const mountSync = (deps) => {
    if (deps) {
      const { createDebugApi, replayRecorder, realTelemetry, realReplayCloud } = deps;
      const d = refs.dbg;
      const cfg = {
        ...gfx,
        ...world,
        state: b.state,
        kin: b.kin,
        settings: b.settings,
        settingsStore: b.settingsStore,
      };
      Object.assign(cfg, {
        setAaDebug: gfx.setAaDebugMode,
        getAaDebug: gfx.getAaDebugMode,
        getDebugClock: () => d.refs.debugClock,
        getShadowDebugger: () => d.refs.shadowDebugger,
        getShadowInspector: () => d.refs.shadowInspector,
        getGiInspector: () => d.refs.giInspector,
        getGiInspectorPanel: () => d.refs.giInspectorPanel,
        getSt4dDebug: () => d.refs.st4d,
        getStudioBridge: () => studioBridgeRef,
        getStudioWorkbench: () => studioWorkbenchRef,
        getStudioUiOverlay: () => studioUiOverlayRef,
        auditVram: () => d.auditVram(),
        ensureVramAudit: () => d.ensureVramAudit(),
        ensureDebugClock: () => d.ensureDebugClock(),
        ensureShadowTools: () => d.ensureShadowTools(),
        ensureGiTools: () => d.ensureGiTools(),
        getSound: () => b.audio.sound || b.audio,
        touch: refs.touch,
        gamepad: refs.gamepad,
        haptics: b.haptics,
        sim: b.sim,
        photo: refs.photo,
        appController: refs.appController,
        getLoopRef: () => refs.loop,
        replay: refs.replay,
        replayRecorder,
        replayCloud: realReplayCloud || replayCloud,
        telemetry: realTelemetry || refs.telemetry,
        sessionFsm: b.sessionFsm,
        getVersionInfo: b.getVersionInfo,
        flushOutbox: () => b.outboxConsumer.flush(b.sim.outbox),
      });
      /** @type {any} */ (window).__IRON_BASTION__ = createDebugApi(cfg);
      if (b.urlParams?.get('studio') === '1') {
        initStudioModes(b, {
          setBridge: (r) => (studioBridgeRef = r),
          getBridge: () => studioBridgeRef,
          setWorkbench: (r) => (studioWorkbenchRef = r),
          getWorkbench: () => studioWorkbenchRef,
          setUiOverlay: (r) => (studioUiOverlayRef = r),
          getUiOverlay: () => studioUiOverlayRef,
          pendingUiPatches,
        });
      }
    }
    b.splash.mark('apiReadyMs');
  };
  return ({ preloadOnly = false, preloaded = undefined } = {}) =>
    preloadOnly ? loadDeps() : preloaded !== undefined ? (mountSync(preloaded), null) : loadDeps().then(mountSync);
}

/**
 * Applies URL query overrides for graphics debug views and quality modes
 * (`aoDebug`, `shadowDebug`, `waterReflDebug`, `waterPenDebug`, `giMode`, `giDebug`,
 * `cloudMode`, `cloudDebug`, `shipRefl`, `shipReflDebug`, `aa`, `aaDebug`, `fxaaDebug`, `specAaDebug`).
 *
 * @param {URLSearchParams} urlParams Parsed page query parameters.
 * @param {Record<string, any>} settings Active mutable settings object.
 * @param {Record<string, any>} gfx Initialized graphics engine API.
 */
export function applyUrlGraphicOverrides(urlParams, settings, gfx) {
  const g = (k) => urlParams.get(k);
  if (g('aoDebug') === '1') gfx.setAoDebug(true);
  if (g('shadowDebug') === '1') gfx.setShadowDebug(true);
  if (g('waterReflDebug') === '1') gfx.setWaterReflDebug(true);
  if (g('waterPenDebug') === '1') gfx.setWaterPenDebug(true);
  if (g('giMode') !== null) {
    settings.giMode = clampInt(g('giMode'), 0, 2);
    gfx.syncPrecomputedGi(settings);
  }
  if (g('giDebug') !== null) gfx.setGiDebug(Number.parseInt(g('giDebug'), 10) || 1);
  if (g('cloudMode') !== null) {
    settings.cloudMode = clampInt(g('cloudMode'), 0, 3);
    gfx.volumetricClouds?.syncSettings?.(settings);
  }
  const cDbg = CLOUD_DEBUG_MAP[(g('cloudDebug') || '').toLowerCase()];
  if (cDbg) gfx.setCloudDebug(cDbg);
  if (g('shipRefl') !== null) {
    settings.shipReflectionMode = clampInt(g('shipRefl'), 0, 4);
    gfx.syncShipReflections(settings);
  }
  if (g('shipReflDebug') !== null) gfx.setShipReflDebug(clampInt(g('shipReflDebug'), 0, 3, 1));
  const aaOverride = parseAaUrlOverride(g('aa'));
  if (aaOverride) {
    const prevMsaa = Number(settings.msaa) || 0;
    Object.assign(settings, aaOverride);
    gfx.applySettings(settings, { rebuildTarget: prevMsaa !== aaOverride.msaa });
  }
  const aaDbg =
    AA_DEBUG_MAP[(g('aaDebug') || '').toLowerCase()] ||
    (g('fxaaDebug') === '1' ? 1 : g('specAaDebug') === '1' ? 3 : 0);
  if (aaDbg) gfx.setAaDebugMode(aaDbg);
}
