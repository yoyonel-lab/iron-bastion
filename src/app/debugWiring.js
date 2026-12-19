import { parseAaUrlOverride } from '../core/gpuProfile.js';
import { shouldExposeDebugApi } from '../core/debugGate.js';
import { stepEnemyMotion } from '../gameplay/patterns.js';

const CLOUD_DEBUG_MAP = { 1: 1, sky: 1, bands: 1, 2: 2, shadows: 2, ocean: 2, 3: 3, split: 3, ab: 3 };
const AA_DEBUG_MAP = { 1: 1, edges: 1, fxaa: 1, 2: 2, split: 2, ab: 2, 3: 3, spec: 3, variance: 3 };
const clampInt = (raw, lo, hi, fb = 0) => Math.max(lo, Math.min(hi, Number.parseInt(raw, 10) || fb));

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

export function createLazyDebugTools(b) {
  const { gfx, world, state, kin, keys, sim, settings, settingsStore, audio, outboxConsumer, refs } = b;
  const { scene, renderer, camera, postfx, staticShadows, precomputedGi, contactAo, waterReflections } = gfx;
  const dr = { st4d: null, analysis: null, debugClock: null, shadowDebugger: null, shadowInspector: null };
  Object.assign(dr, { giInspector: null, giInspectorPanel: null, reveal: null, auditGpuResources: null });
  const pending = {};
  const once = (k, ready, load) => () => (ready() ? Promise.resolve(ready()) : (pending[k] ??= load()));

  const ensureSt4dDebug = once(
    'st4d',
    () => dr.st4d,
    () =>
      import('../graphics/st4dDebugOverlay.js').then(({ createSt4dDebugOverlay }) => {
        const o = { scene, state, kin, ...world, physicsEngine: sim.physicsEngine, stepEnemyMotion };
        return (dr.st4d = createSt4dDebugOverlay(o));
      })
  );
  const ensureAnalysisOverlay = once(
    'analysis',
    () => dr.analysis,
    () =>
      import('../ui/analysisOverlay.js').then(({ createAnalysisOverlay }) => {
        const o = { state, keys, getReplayStatus: () => refs.replay.getStatus?.() ?? null };
        return (dr.analysis = createAnalysisOverlay(o));
      })
  );
  const ensureShadowTools = once(
    'shadow',
    () => dr.shadowInspector && dr,
    () =>
      Promise.all([
        import('./debugClock.js'),
        import('../graphics/shadowDebugger.js'),
        import('../ui/shadowInspectorPanel.js'),
      ]).then(([{ createDebugClock }, { createShadowDebugger }, { createShadowInspectorPanel }]) => {
        dr.debugClock = createDebugClock({
          state,
          kin,
          sim,
          ...world,
          staticShadows,
          getLoopRef: () => refs.loop,
          onTimelineSeek: () => dr.giInspector?.invalidate?.(),
          onAudioSpeedChange: (mul) => audio?.setSimSpeed?.(mul),
          onAudioPauseChange: (p) => (p ? audio?.flushBgmVoices?.() : audio?.resyncBgm?.(state.simTime)),
          onAudioResync: (t) => audio?.resyncBgm?.(t),
          flushOutbox: () => outboxConsumer.flush(sim.outbox),
        });
        const sdOpt = { scene, renderer, playerCamera: camera, postfx, staticShadows, contactAo };
        dr.shadowDebugger = createShadowDebugger(
          Object.assign(sdOpt, { oceanMat: gfx.oceanMat, waterVfx: gfx.waterVfx, ...world, state })
        );
        dr.shadowInspector = createShadowInspectorPanel({
          debugClock: dr.debugClock,
          shadowDebugger: dr.shadowDebugger,
          staticShadows,
          renderer,
        });
        gfx.gpuManager?.registerRenderTargetProvider(
          'shadowDebugger',
          () => dr.shadowDebugger.getRenderTargets(),
          { owner: 'shadowDebugger', scope: 'debug-f6' }
        );
        return dr;
      })
  );
  const ensureGiTools = once(
    'gi',
    () => dr.giInspectorPanel && dr,
    () =>
      Promise.all([import('../graphics/giInspector.js'), import('../ui/giInspectorPanel.js')]).then(
        ([{ createGiInspector }, { createGiInspectorPanel }]) => {
          dr.giInspector = createGiInspector({
            scene,
            precomputedGi,
            arwing: world.arwing,
            state,
            gpuManager: gfx.gpuManager,
          });
          dr.giInspectorPanel = createGiInspectorPanel({
            giInspector: dr.giInspector,
            precomputedGi,
            settings,
            settingsStore,
          });
          return dr;
        }
      )
  );
  const auditVram = () =>
    dr.auditGpuResources?.({
      scene,
      renderer,
      gpuManager: gfx.gpuManager,
      postfx,
      staticShadows,
      shadowDebugger: dr.shadowDebugger,
      waterReflections,
    }) ?? null;
  const ensureVramAudit = once(
    'vram',
    () => dr.auditGpuResources && auditVram(),
    () =>
      import('../graphics/vramAudit.js').then(
        ({ auditGpuResources }) => ((dr.auditGpuResources = auditGpuResources), auditVram())
      )
  );
  const startRevealMode = async (lvl, onExit = null) => {
    const { createRevealInspector } = await import('../ui/revealInspector.js');
    const o = {
      state,
      sim,
      boss: world.boss,
      canyonBoss: world.canyonBoss,
      boaBoss: world.boaBoss,
      initialLevel: lvl,
    };
    dr.reveal = createRevealInspector(Object.assign(o, { onExit: () => ((dr.reveal = null), onExit?.()) }));
    outboxConsumer.flush(sim.outbox);
  };
  const api = { refs: dr, auditVram, ensureSt4dDebug, ensureAnalysisOverlay };
  return Object.assign(api, { ensureShadowTools, ensureGiTools, ensureVramAudit, startRevealMode });
}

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
        auditVram: () => d.auditVram(),
        ensureVramAudit: () => d.ensureVramAudit(),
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
      window.__IRON_BASTION__ = createDebugApi(cfg);
    }
    b.splash.mark('apiReadyMs');
  };
  return ({ preloadOnly = false, preloaded = undefined } = {}) =>
    preloadOnly ? loadDeps() : preloaded !== undefined ? (mountSync(preloaded), null) : loadDeps().then(mountSync);
}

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
