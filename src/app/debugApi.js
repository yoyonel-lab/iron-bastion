const BENCHMARK_STAGES = Object.freeze([
  {
    id: '1_sector1_corridor',
    label: 'Sector 01: Offshore Corridor',
    setupJs:
      '(() => { const g = window.__IRON_BASTION__; if (!g) return; g.startMission({ startLevel: 1, jumpToBoss: false }); g.state.fireHeld = true; })()',
    guardJs: '',
  },
  {
    id: '2_boss1_iron_bastion',
    label: 'Sector 01 Boss: Iron Bastion',
    setupJs:
      '(() => { const g = window.__IRON_BASTION__; if (!g) return; g.enterPhase2Boss(1); g.state.fireHeld = true; })()',
    guardJs: '',
  },
  {
    id: '3_sector2_canyon',
    label: 'Sector 02: Red Canyon',
    setupJs:
      '(() => { const g = window.__IRON_BASTION__; if (!g) return; g.enterLevel2(); g.state.fireHeld = true; })()',
    guardJs: '',
  },
  {
    id: '4_boss2_goliath',
    label: 'Sector 02 Boss: Canyon Goliath',
    setupJs:
      '(() => { const g = window.__IRON_BASTION__; if (!g) return; g.enterPhase2Boss(2); g.state.fireHeld = true; })()',
    guardJs: '',
  },
  {
    id: '5_sector3_amazon',
    label: 'Sector 03: Guiana Amazon',
    setupJs:
      '(() => { const g = window.__IRON_BASTION__; if (!g) return; g.enterLevel3(); g.state.fireHeld = true; })()',
    guardJs: '',
  },
  {
    id: '6_boss3_mecha_boa',
    label: 'Sector 03 Boss: Mecha-Boa',
    setupJs:
      '(() => { const g = window.__IRON_BASTION__; if (!g) return; g.enterPhase2Boss(3); g.state.fireHeld = true; })()',
    guardJs: '',
  },
]);

/**
 * Frozen contract for window.__IRON_BASTION__ consumed by Playwright E2E checks
 * and the Android ADB benchmark matrix runner.
 */
export function createDebugApi({
  state,
  kin,
  arwing,
  boss,
  canyonBoss,
  boaBoss,
  arenas,
  sceneryList,
  canyonSceneryList,
  jungleSceneryList,
  camera,
  orbitControls,
  settings,
  postfx,
  renderer,
  oceanUniforms = null,
  waterVfx = null,
  contactAo = null,
  staticShadows = null,
  setAoDebug = null,
  getAoStats = null,
  setShadowDebug = null,
  getStaticShadowStats = null,
  debugClock = null,
  shadowDebugger = null,
  shadowInspector = null,
  auditVram = null,
  st4dDebug = null,
  sound,
  touch,
  gamepad,
  haptics,
  sim,
  photo,
  uiPanelRef,
  getLoopRef,
  replay = null,
  flushOutbox = () => {},
}) {
  return Object.freeze({
    state,
    kin,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    arenas,
    enemies: arenas.allEnemySlots,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    camera,
    orbitControls,
    settings,
    postfx,
    renderer,
    oceanUniforms,
    waterVfx,
    contactAo,
    staticShadows,
    setAoDebug: (on) => setAoDebug?.(on),
    getAoStats: () => getAoStats?.() ?? null,
    setShadowDebug: (on) => setShadowDebug?.(on),
    getStaticShadowStats: () => getStaticShadowStats?.() ?? null,
    debugClock,
    shadowDebugger,
    shadowInspector,
    auditVram: () => auditVram?.() ?? null,
    st4dDebug,
    applySettings: uiPanelRef.applySettingsToEngine,
    getLoopStats: () => getLoopRef().getStats(),
    sound,
    touch,
    gamepad,
    haptics,
    togglePhotoMode: photo.togglePhotoMode,
    toggleProfiler: uiPanelRef.toggleProfiler,
    toggleSettings: uiPanelRef.toggleSettings,
    toggleSt4dDebug: uiPanelRef.toggleSt4dDebug,
    toggleAnalysisOverlay: uiPanelRef.toggleAnalysis,
    getAnalysisSnapshot: () => uiPanelRef.getAnalysisSnapshot?.() ?? null,
    enterLevel2: (...args) => {
      sim.enterLevel2(...args);
      flushOutbox();
    },
    enterLevel3: (...args) => {
      sim.enterLevel3(...args);
      flushOutbox();
    },
    enterPhase2Boss: (...args) => {
      sim.enterPhase2Boss(...args);
      flushOutbox();
    },
    startBossReveal: (...args) => {
      sim.startBossReveal?.(...args);
      flushOutbox();
    },
    startMission: (...args) => {
      sim.startMission(...args);
      flushOutbox();
    },
    retrySector: (...args) => {
      sim.retrySector(...args);
      flushOutbox();
    },
    skipTransition: (...args) => {
      sim.skipTransition(...args);
      flushOutbox();
    },
    triggerNovaBomb: (...args) => {
      sim.triggerNovaBomb(...args);
      flushOutbox();
    },
    damageShipPart: (...args) => {
      const res = sim.damageShipPart(...args);
      flushOutbox();
      return [...res];
    },
    repairShipParts: (...args) => {
      const res = sim.repairShipParts(...args);
      flushOutbox();
      return [...res];
    },
    getShipDamageState: () => state.shipDamage,
    damageEnemyPart: (...args) => {
      const res = sim.damageEnemyPart?.(...args) || [];
      flushOutbox();
      return [...res];
    },
    shatterEnemy: (...args) => {
      const res = Boolean(sim.shatterEnemy?.(...args));
      flushOutbox();
      return res;
    },
    stepPhysics: (dt) => {
      sim.stepPhysics(dt);
      flushOutbox();
    },
    loadReplay: (data) => replay?.loadReplay?.(data) ?? null,
    loadReplayFromUrl: (url) => replay?.loadReplayFromUrl?.(url) ?? null,
    stopReplay: () => replay?.stopReplay?.(),
    getReplayStatus: () => replay?.getStatus?.() ?? null,
    stepDeterministicFrame: (ticks = 1, shouldRender = true, forceStep = false) =>
      getLoopRef().stepDeterministicFrame?.(ticks, shouldRender, forceStep),
    renderCurrentFrame: () => getLoopRef().renderCurrentFrame?.(),
    stopLoop: () => getLoopRef().stop?.(),
    startLoop: () => getLoopRef().start?.(),
    getBenchmarkStages: () => BENCHMARK_STAGES,
    fsm: sim.fsm || null,
    physicsEngine: sim.physicsEngine || null,
    getFsmState: () => state.fsm?.current || null,
    getFsmHistory: () => sim.fsm?.getHistory?.() || [],
    getDrawCalls: () => renderer.info.render.calls,
    getMemoryInfo: () => ({
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      arena: arenas.getStats(),
    }),
  });
}
