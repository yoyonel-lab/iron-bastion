// @ts-check
import { restoreBossIngressVisuals } from '../graphics/GraphicEngine.js';
import { SESSION_EVENT, SESSION_STATE } from '../core/sessionFsm.js';
import { DEBUG_API_GATE_SPEC, isLocalOrLanHost, shouldExposeDebugApi } from '../core/debugGate.js';
import {
  getActiveBiomeOverride,
  getBiomeRegistryVersion,
  getBiomeSpec,
  listBiomeSpecs,
  loadDynamicBiomes,
  setActiveBiomeOverride,
} from '../core/biomeRegistry.js';
import {
  getAllLevels,
  getLevel,
  loadLevelsFromIndexUrl,
  patchLevel,
  registerLevel,
} from '../gameplay/levelLoader.js';
import {
  clearAllCinematicOverrides,
  clearCinematicOverride,
  getCinematicSequenceById,
  listCinematicSequenceIds,
  resolveCinematicSequence,
  setCinematicOverride,
} from '../core/cinematicPlayer.js';

/** Re-exported host/query gate helpers controlling `window.__IRON_BASTION__` exposure. */
export { DEBUG_API_GATE_SPEC, isLocalOrLanHost, shouldExposeDebugApi };

/**
 * @typedef {Object} BenchmarkReplayCut
 * @property {string} id Stable cut identifier.
 * @property {string} label Human-readable scene description.
 * @property {string} replayUrl Relative `.ibr2` replay asset path.
 * @property {number} startTick First simulation tick (60 Hz) of the benchmark window.
 * @property {number} endTick Last simulation tick (60 Hz) of the benchmark window.
 */

/**
 * Canonical 6-cut GPU/CPU benchmark suite covering S1, S2, S3 corridors and bosses.
 *
 * @type {readonly BenchmarkReplayCut[]}
 */
export const BENCHMARK_REPLAY_CUTS = /** @type {readonly BenchmarkReplayCut[]} */ (
  Object.freeze(
    [
      ['1_sector1_corridor', 'Sector 01: Offshore Corridor (Replay 6s-21s)', 'replays/sector1.ibr2', 360, 1260],
      [
        '2_boss1_iron_bastion',
        'Sector 01 Boss: Iron Bastion (Replay 52s-64s)',
        'replays/sector1.ibr2',
        3120,
        3840,
      ],
      ['3_sector2_canyon', 'Sector 02: Red Canyon (Replay 6s-21s)', 'replays/sector2.ibr2', 360, 1260],
      ['4_boss2_goliath', 'Sector 02 Boss: Canyon Goliath (Replay 52s-67s)', 'replays/sector2.ibr2', 3120, 4020],
      ['5_sector3_amazon', 'Sector 03: Guiana Amazon (Replay 6s-21s)', 'replays/sector3.ibr2', 360, 1260],
      ['6_boss3_mecha_boa', 'Sector 03 Boss: Mecha-Boa (Replay 52s-67s)', 'replays/sector3.ibr2', 3120, 4020],
    ].map(([id, label, replayUrl, startTick, endTick]) =>
      Object.freeze({ id, label, replayUrl, startTick, endTick })
    )
  )
);

const BENCHMARK_STAGES = Object.freeze(
  BENCHMARK_REPLAY_CUTS.map((cut) =>
    Object.freeze({
      id: cut.id,
      label: cut.label,
      replayCut: cut,
      setupJs: `(async () => { const g = window.__IRON_BASTION__; if (!g?.playReplayCut) return; await g.playReplayCut(${JSON.stringify(cut.replayUrl)}, { startTick: ${cut.startTick}, endTick: ${cut.endTick}, loop: true }); })()`,
      guardJs: '',
    })
  )
);

const NULL_PROPS =
  'oceanUniforms waterVfx waterPenetration waterReflections shipReflections volumetricClouds contactAo staticShadows precomputedGi'.split(
    ' '
  );
const SET_FWDS =
  'setAoDebug setAaDebug setWireframe setGiDebug setShadowDebug setWaterReflDebug setShipReflDebug setCloudDebug setWaterPenDebug setBakedAoUploadBudget setGlAuditTiming'.split(
    ' '
  );
const GET_NULL_FWDS =
  'getAoStats getGiStats getStaticShadowStats getWaterReflectionStats getShipReflectionStats getGlAuditStats auditVram getVersionInfo getBakedAoSectorStats'.split(
    ' '
  );
const GET_ZERO_FWDS = 'getAaDebug getShipReflDebug getCloudDebug'.split(' ');
const LAZY_GETTERS = [
  ['debugClock', 'getDebugClock'],
  ['shadowDebugger', 'getShadowDebugger'],
  ['shadowInspector', 'getShadowInspector'],
  ['giInspector', 'getGiInspector'],
  ['giInspectorPanel', 'getGiInspectorPanel'],
  ['st4dDebug', 'getSt4dDebug'],
  ['studioBridge', 'getStudioBridge'],
  ['studioWorkbench', 'getStudioWorkbench'],
  ['studioUiOverlay', 'getStudioUiOverlay'],
];
const CTL_FWDS = [
  ['togglePause', 'togglePause'],
  ['returnToMissionSelect', 'returnToMissionSelect'],
  ['toggleProfiler', 'toggleProfiler'],
  ['toggleSettings', 'toggleSettings'],
  ['toggleSt4dDebug', 'toggleSt4dDebug'],
  ['toggleAnalysisOverlay', 'toggleAnalysis'],
  ['toggleGiInspector', 'toggleGiInspector'],
  ['toggleShadowInspector', 'toggleShadowInspector'],
];

/**
 * Builds the frozen `window.__IRON_BASTION__` debug/automation facade exposed only on
 * authorized local/LAN hosts or explicit query-flag opt-ins.
 * Wraps simulation mutations with automatic `flushOutbox()` and exposes lazy inspector getters.
 *
 * @param {Record<string, any>} c Combined graphics, world, simulation, UI, and replay dependencies.
 * @returns {Readonly<Record<string, any>>} Frozen debug API object.
 */
export function createDebugApi(c) {
  const {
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
    extraSceneryLists = null,
    hydrateSector = null,
    rebuildSectorScenery = null,
  } = c;
  const { camera, orbitControls, settings, postfx, renderer, touch, gamepad, haptics, sim, photo, getLoopRef } = c;
  const { replay = null, replayRecorder = null, replayCloud = null, telemetry = null, sessionFsm = null } = c;
  const { settingsStore = null, flushOutbox = () => {} } = c;
  const ctl = c.appController || c.uiPanelRef || {};
  const ensureLive = () => {
    if (sessionFsm && sessionFsm.getState() !== SESSION_STATE.LIVE_PLAY)
      sessionFsm.dispatch(SESSION_EVENT.LAUNCH_MISSION);
  };
  const liveCall =
    (fn) =>
    (...a) => (ensureLive(), fn?.(...a), flushOutbox());
  const simCall =
    (fn) =>
    (...a) => (fn(...a), flushOutbox());
  const isRecRep = () => {
    const m = replayRecorder?.getStatus?.().mode;
    return m === 'replay' || m === 'replay_done';
  };

  /** @type {Record<string, any>} */
  const api = Object.assign(
    { state, kin, arwing, boss, canyonBoss, boaBoss, arenas, enemies: arenas.allEnemySlots },
    {
      scene: c.scene ?? null,
      sceneryList,
      canyonSceneryList,
      jungleSceneryList,
      extraSceneryLists,
      camera,
      orbitControls,
      settings,
      postfx,
      renderer,
    },
    { touch, gamepad, haptics, replayRecorder, replayCloud, telemetry, sessionFsm },
    { fsm: sim.fsm || null, physicsEngine: sim.physicsEngine || null, togglePhotoMode: photo.togglePhotoMode },
    {
      getCloudStats: () => c.volumetricClouds?.getStats?.() ?? null,
      getWaterPenetrationStats: () => c.waterPenetration?.getStats?.() ?? null,
      getWireframe: () => Boolean(c.getWireframe?.()),
    },
    {
      ensureVramAudit: () => (c.ensureVramAudit ? c.ensureVramAudit() : Promise.resolve(c.auditVram?.() ?? null)),
    },
    { ensureDebugClock: () => (c.ensureDebugClock ? c.ensureDebugClock() : Promise.resolve(null)) },
    { ensureShadowTools: () => (c.ensureShadowTools ? c.ensureShadowTools() : Promise.resolve(true)) },
    {
      cinematics: Object.freeze({
        resolveCinematicSequence,
        getCinematicSequenceById,
        listCinematicSequenceIds,
        setCinematicOverride,
        clearCinematicOverride,
        clearAllCinematicOverrides,
      }),
    },
    { ensureGiTools: () => (c.ensureGiTools ? c.ensureGiTools() : Promise.resolve(true)) },
    {
      whenBakedAoReady: (opts) =>
        c.whenBakedAoReady ? c.whenBakedAoReady(opts) : Promise.reject(new Error('whenBakedAoReady_unavailable')),
    },
    {
      applySettings: (r) =>
        settingsStore ? settingsStore.commit({ rebuildTarget: Boolean(r) }) : ctl.applySettingsToEngine?.(r),
    },
    {
      getLoopStats: () => getLoopRef().getStats(),
      getPauseMenu: () => (ctl.getPauseMenu ? ctl.getPauseMenu() : (ctl.pauseMenu ?? null)),
    },
    { getAnalysisSnapshot: () => ctl.getAnalysisSnapshot?.() ?? null, getShipDamageState: () => state.shipDamage },
    {
      enterSector: liveCall((lvl) => sim.enterSector?.(lvl)),
      enterLevel2: liveCall((...a) => sim.enterLevel2(...a)),
      enterLevel3: liveCall((...a) => sim.enterLevel3(...a)),
      teleportToZ: (z) => {
        sim.teleportToZ?.(z);
        getLoopRef()?.requestPausedRender?.();
      },
      syncLiveV2Scene: (lvl, hadV2) => {
        sim.syncLiveV2Scene?.(lvl, hadV2);
        getLoopRef()?.requestPausedRender?.();
      },
      hydrateSector: (lvl, opts) => hydrateSector?.(lvl, opts) ?? false,
      rebuildSectorScenery: (lvl) => {
        const ok = rebuildSectorScenery?.(lvl) ?? false;
        if (ok) {
          sim.resetAllCorridorScenery?.();
          sim.syncSceneryVisibility?.();
          getLoopRef()?.requestPausedRender?.();
        }
        return ok;
      },
      getLevel,
      getAllLevels,
      registerLevel,
      patchLevel,
      loadLevelsFromIndexUrl,
      refreshActiveBiome: (opts) => c.refreshActiveBiome?.(opts) ?? null,
      applyLiveBiomeSpec: (spec, opts) => c.applyLiveBiomeSpec?.(spec, opts) ?? null,
      markStaticSubtreeDirty: (root) => c.markStaticSubtreeDirty?.(root),
      setActiveBiomeOverride: (key) => {
        setActiveBiomeOverride(key);
        c.updateBiome?.(
          state.biomeMix || 0,
          state.jungleMix || 0,
          state.plateauY || 0,
          state.fsm?.activePhase || 1,
          key
        );
        getLoopRef()?.requestPausedRender?.();
      },
      loadDynamicBiomes: () => loadDynamicBiomes(),
      getBiomeState: () => {
        const key = getActiveBiomeOverride() || state.activeBiome || 'ocean';
        const spec = getBiomeSpec(key);
        const envState =
          c.getBiomeRuntimeState?.(state.worldScrollZ || 0, state.level || 1, state.jungleMix || 0) || {};
        return {
          activeKey: key,
          overrideKey: getActiveBiomeOverride(),
          registryVersion: getBiomeRegistryVersion(),
          registeredKeys: listBiomeSpecs().map((b) => b.key),
          lighting: spec.lighting,
          landWaterMode: spec.water.landWater.mode,
          ...envState,
        };
      },
    },
    {
      enterPhase2Boss: liveCall((...a) => sim.enterPhase2Boss(...a)),
      startBossReveal: liveCall((...a) => sim.startBossReveal?.(...a)),
    },
    {
      startMission: simCall((...a) => sim.startMission(...a)),
      retrySector: simCall((...a) => sim.retrySector(...a)),
    },
    {
      skipTransition: simCall((...a) => sim.skipTransition(...a)),
      triggerNovaBomb: simCall((...a) => sim.triggerNovaBomb(...a)),
    },
    {
      damageShipPart: (...a) => {
        const r = sim.damageShipPart(...a);
        flushOutbox();
        return [...r];
      },
    },
    {
      repairShipParts: (...a) => {
        const r = sim.repairShipParts(...a);
        flushOutbox();
        return [...r];
      },
    },
    {
      damageEnemyPart: (...a) => {
        const r = sim.damageEnemyPart?.(...a) || [];
        flushOutbox();
        return [...r];
      },
    },
    {
      shatterEnemy: (...a) => {
        const r = Boolean(sim.shatterEnemy?.(...a));
        flushOutbox();
        return r;
      },
    },
    {
      stepPhysics: (dt) => (
        restoreBossIngressVisuals(boss, canyonBoss, boaBoss),
        sim.stepPhysics(dt),
        flushOutbox()
      ),
    },
    {
      loadReplay: (d, o) => replay?.loadReplay?.(d, o) ?? null,
      loadReplayFromUrl: (u, o) => replay?.loadReplayFromUrl?.(u, o) ?? null,
    },
    { playReplayCut: (u, o) => replay?.playReplayCut?.(u, o) ?? null, stopReplay: () => replay?.stopReplay?.() },
    { getReplayStatus: () => replay?.getStatus?.() ?? null, getBenchmarkReplayCuts: () => BENCHMARK_REPLAY_CUTS },
    {
      getTransitionAudit: () => sim.getTransitionAudit?.() ?? null,
      getTransitionLedger: () => sim.getTransitionLedger?.() ?? null,
    },
    {
      seekReplayToTick: (t, o) =>
        isRecRep() ? replayRecorder.seekToTick(t, o) : (replay?.seekToTick?.(t, o) ?? null),
    },
    {
      seekReplayToSector: (l, o) =>
        isRecRep() ? replayRecorder.seekToSector(l, o) : (replay?.seekToSector?.(l, o) ?? null),
    },
    {
      getReplayCheckpoints: () =>
        isRecRep() ? replayRecorder.getSectorCheckpoints() : (replay?.getSectorCheckpoints?.() ?? []),
    },
    { stepDeterministicFrame: (t = 1, r = true, f = false) => getLoopRef().stepDeterministicFrame?.(t, r, f) },
    {
      renderCurrentFrame: () => getLoopRef().renderCurrentFrame?.(),
      requestPausedRender: () => getLoopRef().requestPausedRender?.(),
      stopLoop: () => getLoopRef().stop?.(),
      startLoop: () => getLoopRef().start?.(),
    },
    {
      getBenchmarkStages: () => BENCHMARK_STAGES,
      getFsmState: () => state.fsm?.current || null,
      getFsmHistory: () => sim.fsm?.getHistory?.() || [],
    },
    {
      getSessionState: () => state.session?.current || null,
      getSessionHistory: () => sessionFsm?.getHistory?.() || [],
    },
    {
      getGpuProfile: () => postfx?.getGpuProfile?.() ?? null,
      getEffectiveMsaa: () => postfx?.getEffectiveMsaa?.() ?? 0,
    },
    { resetToGpuOptimal: () => settingsStore?.applyGpuProfileDefaults?.(postfx?.getGpuProfile?.()) ?? false },
    { getDrawCalls: () => renderer.info.render.calls },
    {
      getMemoryInfo: () => ({
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
        arena: arenas.getStats(),
      }),
    }
  );

  for (const k of NULL_PROPS) api[k] = c[k] ?? null;
  for (const k of SET_FWDS) api[k] = (v) => c[k]?.(v);
  for (const k of GET_NULL_FWDS) api[k] = () => c[k]?.() ?? null;
  for (const k of GET_ZERO_FWDS) api[k] = () => c[k]?.() ?? 0;
  for (const [k, target] of CTL_FWDS) api[k] = (...a) => ctl[target]?.(...a);
  for (const [prop, getter] of LAZY_GETTERS)
    Object.defineProperty(api, prop, {
      enumerable: true,
      get: () => (c[getter] ? c[getter]() : (c[prop] ?? null)),
    });
  Object.defineProperty(api, 'sound', { enumerable: true, get: () => (c.getSound ? c.getSound() : c.sound) });

  return Object.freeze(api);
}
