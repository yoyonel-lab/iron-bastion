import { restoreBossIngressVisuals } from '../graphics/GraphicEngine.js';
import { SESSION_EVENT, SESSION_STATE } from '../core/sessionFsm.js';
import { DEBUG_API_GATE_SPEC, isLocalOrLanHost, shouldExposeDebugApi } from '../core/debugGate.js';

export { DEBUG_API_GATE_SPEC, isLocalOrLanHost, shouldExposeDebugApi };

/**
 * SSOT high-action 12-15s human replay cuts used by all profiling/benchmark suites
 * (`task perf:matrix`, `task perf:adb`, `task perf:mobile`).
 * Every cut plays authentic player inputs (steering, barrel rolls, G-Rings, kills,
 * limb-shearing explosions, debris, water wakes, real Boss Tier 1-3 combat) with 0 deaths.
 */
export const BENCHMARK_REPLAY_CUTS = Object.freeze([
  Object.freeze({
    id: '1_sector1_corridor',
    label: 'Sector 01: Offshore Corridor (Replay 6s-21s)',
    replayUrl: 'replays/sector1.ibr2',
    startTick: 360,
    endTick: 1260,
  }),
  Object.freeze({
    id: '2_boss1_iron_bastion',
    label: 'Sector 01 Boss: Iron Bastion (Replay 52s-64s)',
    replayUrl: 'replays/sector1.ibr2',
    startTick: 3120,
    endTick: 3840,
  }),
  Object.freeze({
    id: '3_sector2_canyon',
    label: 'Sector 02: Red Canyon (Replay 6s-21s)',
    replayUrl: 'replays/sector2.ibr2',
    startTick: 360,
    endTick: 1260,
  }),
  Object.freeze({
    id: '4_boss2_goliath',
    label: 'Sector 02 Boss: Canyon Goliath (Replay 52s-67s)',
    replayUrl: 'replays/sector2.ibr2',
    startTick: 3120,
    endTick: 4020,
  }),
  Object.freeze({
    id: '5_sector3_amazon',
    label: 'Sector 03: Guiana Amazon (Replay 6s-21s)',
    replayUrl: 'replays/sector3.ibr2',
    startTick: 360,
    endTick: 1260,
  }),
  Object.freeze({
    id: '6_boss3_mecha_boa',
    label: 'Sector 03 Boss: Mecha-Boa (Replay 52s-67s)',
    replayUrl: 'replays/sector3.ibr2',
    startTick: 3120,
    endTick: 4020,
  }),
]);

function buildReplayCutSetupJs(cut) {
  return `(async () => { const g = window.__IRON_BASTION__; if (!g?.playReplayCut) return; await g.playReplayCut(${JSON.stringify(cut.replayUrl)}, { startTick: ${cut.startTick}, endTick: ${cut.endTick}, loop: true }); })()`;
}

const BENCHMARK_STAGES = Object.freeze(
  BENCHMARK_REPLAY_CUTS.map((cut) =>
    Object.freeze({
      id: cut.id,
      label: cut.label,
      replayCut: cut,
      setupJs: buildReplayCutSetupJs(cut),
      guardJs: '',
    })
  )
);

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
  waterPenetration = null,
  waterReflections = null,
  shipReflections = null,
  volumetricClouds = null,
  contactAo = null,
  staticShadows = null,
  precomputedGi = null,
  setAoDebug = null,
  setAaDebug = null,
  getAaDebug = null,
  getAoStats = null,
  setGiDebug = null,
  getGiStats = null,
  setShadowDebug = null,
  getStaticShadowStats = null,
  setWaterReflDebug = null,
  getWaterReflectionStats = null,
  setShipReflDebug = null,
  getShipReflDebug = null,
  getShipReflectionStats = null,
  setCloudDebug = null,
  getCloudDebug = null,
  setWaterPenDebug = null,
  debugClock = null,
  shadowDebugger = null,
  shadowInspector = null,
  giInspector = null,
  giInspectorPanel = null,
  auditVram = null,
  st4dDebug = null,
  getDebugClock = null,
  getShadowDebugger = null,
  getShadowInspector = null,
  getGiInspector = null,
  getGiInspectorPanel = null,
  getSt4dDebug = null,
  ensureVramAudit = null,
  ensureShadowTools = null,
  ensureGiTools = null,
  sound,
  getSound = null,
  touch,
  gamepad,
  haptics,
  sim,
  photo,
  uiPanelRef = null,
  appController = null,
  settingsStore = null,
  getLoopRef,
  replay = null,
  replayRecorder = null,
  replayCloud = null,
  telemetry = null,
  sessionFsm = null,
  getVersionInfo = () => null,
  flushOutbox = () => {},
}) {
  const ctl = appController || uiPanelRef || {};
  const ensureLiveSession = () => {
    if (sessionFsm && sessionFsm.getState() !== SESSION_STATE.LIVE_PLAY) {
      sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
    }
  };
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
    waterPenetration,
    waterReflections,
    shipReflections,
    volumetricClouds,
    getCloudStats: () => volumetricClouds?.getStats?.() ?? null,
    contactAo,
    staticShadows,
    precomputedGi,
    setAoDebug: (on) => setAoDebug?.(on),
    setAaDebug: (mode) => setAaDebug?.(mode),
    getAaDebug: () => getAaDebug?.() ?? 0,
    getAoStats: () => getAoStats?.() ?? null,
    setGiDebug: (mode) => setGiDebug?.(mode),
    getGiStats: () => getGiStats?.() ?? null,
    setShadowDebug: (on) => setShadowDebug?.(on),
    getStaticShadowStats: () => getStaticShadowStats?.() ?? null,
    setWaterReflDebug: (on) => setWaterReflDebug?.(on),
    getWaterReflectionStats: () => getWaterReflectionStats?.() ?? null,
    setShipReflDebug: (mode) => setShipReflDebug?.(mode),
    getShipReflDebug: () => getShipReflDebug?.() ?? 0,
    getShipReflectionStats: () => getShipReflectionStats?.() ?? null,
    setCloudDebug: (mode) => setCloudDebug?.(mode),
    getCloudDebug: () => getCloudDebug?.() ?? 0,
    setWaterPenDebug: (on) => setWaterPenDebug?.(on),
    getWaterPenetrationStats: () => waterPenetration?.getStats?.() ?? null,
    get debugClock() {
      return getDebugClock ? getDebugClock() : debugClock;
    },
    get shadowDebugger() {
      return getShadowDebugger ? getShadowDebugger() : shadowDebugger;
    },
    get shadowInspector() {
      return getShadowInspector ? getShadowInspector() : shadowInspector;
    },
    get giInspector() {
      return getGiInspector ? getGiInspector() : giInspector;
    },
    get giInspectorPanel() {
      return getGiInspectorPanel ? getGiInspectorPanel() : giInspectorPanel;
    },
    auditVram: () => auditVram?.() ?? null,
    ensureVramAudit: () => (ensureVramAudit ? ensureVramAudit() : Promise.resolve(auditVram?.() ?? null)),
    ensureShadowTools: () => (ensureShadowTools ? ensureShadowTools() : Promise.resolve(true)),
    ensureGiTools: () => (ensureGiTools ? ensureGiTools() : Promise.resolve(true)),
    get st4dDebug() {
      return getSt4dDebug ? getSt4dDebug() : st4dDebug;
    },
    applySettings: (rebuild) =>
      settingsStore
        ? settingsStore.commit({ rebuildTarget: Boolean(rebuild) })
        : ctl.applySettingsToEngine?.(rebuild),
    getLoopStats: () => getLoopRef().getStats(),
    get sound() {
      return getSound ? getSound() : sound;
    },
    touch,
    gamepad,
    haptics,
    togglePhotoMode: photo.togglePhotoMode,
    togglePause: (...args) => ctl.togglePause?.(...args),
    getPauseMenu: () => (ctl.getPauseMenu ? ctl.getPauseMenu() : (ctl.pauseMenu ?? null)),
    returnToMissionSelect: () => ctl.returnToMissionSelect?.(),
    toggleProfiler: (...args) => ctl.toggleProfiler?.(...args),
    toggleSettings: (...args) => ctl.toggleSettings?.(...args),
    toggleSt4dDebug: (...args) => ctl.toggleSt4dDebug?.(...args),
    toggleAnalysisOverlay: (...args) => ctl.toggleAnalysis?.(...args),
    toggleGiInspector: (...args) => ctl.toggleGiInspector?.(...args),
    getAnalysisSnapshot: () => ctl.getAnalysisSnapshot?.() ?? null,
    enterLevel2: (...args) => {
      ensureLiveSession();
      sim.enterLevel2(...args);
      flushOutbox();
    },
    enterLevel3: (...args) => {
      ensureLiveSession();
      sim.enterLevel3(...args);
      flushOutbox();
    },
    enterPhase2Boss: (...args) => {
      ensureLiveSession();
      sim.enterPhase2Boss(...args);
      flushOutbox();
    },
    startBossReveal: (...args) => {
      ensureLiveSession();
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
      restoreBossIngressVisuals(boss, canyonBoss, boaBoss);
      sim.stepPhysics(dt);
      flushOutbox();
    },
    loadReplay: (data, opts) => replay?.loadReplay?.(data, opts) ?? null,
    loadReplayFromUrl: (url, opts) => replay?.loadReplayFromUrl?.(url, opts) ?? null,
    playReplayCut: (url, opts) => replay?.playReplayCut?.(url, opts) ?? null,
    seekReplayToTick: (tick, opts) => {
      const recMode = replayRecorder?.getStatus?.().mode;
      if (recMode === 'replay' || recMode === 'replay_done') return replayRecorder.seekToTick(tick, opts);
      return replay?.seekToTick?.(tick, opts) ?? null;
    },
    seekReplayToSector: (lvl, opts) => {
      const recMode = replayRecorder?.getStatus?.().mode;
      if (recMode === 'replay' || recMode === 'replay_done') return replayRecorder.seekToSector(lvl, opts);
      return replay?.seekToSector?.(lvl, opts) ?? null;
    },
    getReplayCheckpoints: () => {
      const recMode = replayRecorder?.getStatus?.().mode;
      if (recMode === 'replay' || recMode === 'replay_done') return replayRecorder.getSectorCheckpoints();
      return replay?.getSectorCheckpoints?.() ?? [];
    },
    stopReplay: () => replay?.stopReplay?.(),
    getReplayStatus: () => replay?.getStatus?.() ?? null,
    replayRecorder,
    replayCloud,
    telemetry,
    getVersionInfo: () => getVersionInfo?.() ?? null,
    getBenchmarkReplayCuts: () => BENCHMARK_REPLAY_CUTS,
    stepDeterministicFrame: (ticks = 1, shouldRender = true, forceStep = false) =>
      getLoopRef().stepDeterministicFrame?.(ticks, shouldRender, forceStep),
    renderCurrentFrame: () => getLoopRef().renderCurrentFrame?.(),
    stopLoop: () => getLoopRef().stop?.(),
    startLoop: () => getLoopRef().start?.(),
    getBenchmarkStages: () => BENCHMARK_STAGES,
    fsm: sim.fsm || null,
    sessionFsm,
    physicsEngine: sim.physicsEngine || null,
    getFsmState: () => state.fsm?.current || null,
    getFsmHistory: () => sim.fsm?.getHistory?.() || [],
    getSessionState: () => state.session?.current || null,
    getSessionHistory: () => sessionFsm?.getHistory?.() || [],
    getGpuProfile: () => postfx?.getGpuProfile?.() ?? null,
    getEffectiveMsaa: () => postfx?.getEffectiveMsaa?.() ?? 0,
    resetToGpuOptimal: () => settingsStore?.applyGpuProfileDefaults?.(postfx?.getGpuProfile?.()) ?? false,
    getDrawCalls: () => renderer.info.render.calls,
    getMemoryInfo: () => ({
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      arena: arenas.getStats(),
    }),
  });
}
