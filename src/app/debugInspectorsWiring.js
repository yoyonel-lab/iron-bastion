import { stepEnemyMotion } from '../gameplay/patterns.js';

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
          onVisualChange: () => refs.loop?.requestPausedRender?.(),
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
            onVisualChange: () => refs.loop?.requestPausedRender?.(),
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
