// @ts-check
/**
 * Corridor scenery scrolling/wrapping, obstacle broadphase, waterfall plateau drop, and Phase 1 pacing.
 * @module gameplay/sector
 */
import { clamp, easeInOutCubic } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE, GAME_EVENT } from '../core/gameFsm.js';
import { ARENA_CLEAR_HALF_X } from '../core/bossApproach.js';
import { CORRIDOR_BOUNDS, EXTENDED_SCENERY_MAX_Z, EXTENDED_SCENERY_MIN_Z } from '../core/worldSpecs.js';
import { CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../entities/scenery.js';
import { SCENERY_BROADPHASE, isObstacleReachable } from '../physics/sceneryHitboxSpecs.js';
import { resetCameraKinematics } from './cameraDirector.js';
import { spawnLevelWave } from './patterns.js';
import { hasBiomeSpec, loadDynamicBiomes, normalizeBiomeKey } from '../core/biomeRegistry.js';
import { getV2RailRuntime, getV2SplineCore } from '../core/v2RailBridge.js';
import { getBiomeForLevel, getBossBackdropCullZForLevel, getLevel } from './levelLoader.js';

/** Biome mix blend rate (1/s) toward target sector mix. */
const BIOME_MIX_RATE = 0.28;
/** Scenery and waterfall visibility Z bounds in world units. */
const SCENERY_VIS_MIN_Z = -255;
const SCENERY_VIS_MAX_Z = 16;
const WATERFALL_VIS_MAX_Z = 46;
const WATERFALL_DROP_HEIGHT = 14.0;
const WATERFALL_COMMS_Z = -165;
/** Phase 1 wave and G-Ring cadence parameters in seconds and counts. */
const PHASE1_WAVE_START_SEC = 2.2;
const PHASE1_WAVE_INTERVAL_SEC = 4.0;
const PHASE1_MAX_WAVES = 11;
const PHASE1_RING_START_SEC = 6.5;
const PHASE1_RING_INTERVAL_SEC = 8.5;
const PHASE1_MAX_RINGS = 5;
const PHASE1_APPROACH_LEAD_SEC = 3.0;

const FLYBY_KINDS = new Set(['bastion', 'butte', 'islet', 'snag', 'carbet', 'raft']);
const WATER_GROUNDED_V2_KINDS = new Set(['canyoncliff', 'butte', 'boulder', 'bastion', 'islet', 'oilrig']);
const _v2ProjPose = { yaw: 0 };

function resolvePropBranchInfo(branchId, rail, railS) {
  if (!branchId || !rail?.compiledBranches) return null;
  let first = null;
  for (const [segId, map] of rail.compiledBranches.entries()) {
    const bd = map.get(branchId);
    if (!bd) continue;
    if (railS >= bd.startS && railS <= bd.reconvergeS) return { bd, segId };
    if (!first) first = { bd, segId };
  }
  return first;
}

/**
 * SSOT back-cull planes for Phase 2 Boss arenas.
 * Level 3 (`-140`) is calibrated 1m in front of `bossBackdrop` opaque tepui rock wall
 * (`z = -148`, front face `z = -141`, volume `z ∈ [-146, -141]`, see #201/#205).
 * Recalibrate immediately if `bossBackdrop` moves:
 *   `task audit:visibility -- --bvh --sector 3 --regime boss --fail-on-dead`
 * @type {Readonly<Record<number, number> & { DEFAULT: number }>}
 */
export const BOSS_BACKDROP_CULL_Z = Object.freeze({ 3: -140, DEFAULT: -180 });

/**
 * Returns the Z back-cull threshold behind which scenery is hidden during a Phase 2 boss fight.
 * Reads from the JSON-First `levelLoader` SSOT (supports dynamic `S4+` sectors).
 * @param {number} level Sector index (`1..N`).
 * @returns {number} Cull Z coordinate in world units.
 */
export const getBossBackdropCullZ = (level) => getBossBackdropCullZForLevel(level);

const isBehindBossBackdrop = (s, level) =>
  s.kind === 'waterfall' || s.currPos.z < getBossBackdropCullZ(level) || s.currPos.z > 14;
const rampMix = (c, t, dt) => (c === t ? c : clamp(c + (t > c ? 1 : -1) * dt * BIOME_MIX_RATE, 0, 1));

/**
 * Sector scenery & Phase 1 director public API.
 * @typedef {Object} SectorController
 * @property {() => any[]} getActiveScenery
 * @property {(z: number) => number} getWaterfallFloorY
 * @property {() => void} syncSceneryVisibility
 * @property {(level: number, instant?: boolean) => void} applyBiomeTargets
 * @property {() => void} resetAllCorridorScenery
 * @property {(plateauHeight?: number) => void} resetJungleCorridor
 * @property {(floorY: number) => void} setFlightAltitude
 * @property {() => void} beginBossApproachClear
 * @property {() => void} cullBossArenaObstaclesOnly
 * @property {() => void} cullBossArenaScenery
 * @property {(dt: number, scrollDeltaOverride?: number | null) => void} stepScenery
 * @property {(dt: number) => void} stepPhase1Director
 * @property {(lvlId?: number, hadV2?: boolean) => void} syncLiveV2Scene
 * @property {(targetZ: number) => void} teleportToZ
 */

/**
 * Creates the sector controller managing corridor wrapping, obstacle collisions, and Phase 1 wave/ring pacing.
 * @param {Record<string, any>} cfg Sector dependencies (`state`, `kin`, `fsm`, scenery lists, `outbox`, `physicsEngine`, `spawnEnemy`, `spawnRing`, `damagePlayer`).
 * @returns {SectorController}
 */
export function createSectorController(cfg) {
  const { state, kin, fsm, sceneryList, canyonSceneryList, jungleSceneryList, extraSceneryLists = null } = cfg;
  const { outbox, physicsEngine, spawnEnemy, spawnRing, damagePlayer } = cfg;
  const baseLists = [sceneryList, canyonSceneryList, jungleSceneryList];
  /** @type {Map<any, any[]>} */
  const initPosMap = new Map();
  const getAllLists = () => (extraSceneryLists ? [...baseLists, ...Object.values(extraSceneryLists)] : baseLists);
  const ensureInitPos = (list) => {
    const prev = initPosMap.get(list);
    if (!prev || prev.length !== list.length) {
      const snap = list.map((s) => (s?.currPos ? s.currPos.clone() : null));
      initPosMap.set(list, snap);
      return snap;
    }
    return prev;
  };
  for (const list of baseLists) ensureInitPos(list);
  const getActiveScenery = () => {
    const extra = extraSceneryLists?.[state.level];
    if (extra && extra.length > 0) return extra;
    return state.level === 3 && jungleSceneryList.length > 0
      ? jungleSceneryList
      : state.level === 2 && canyonSceneryList.length > 0
        ? canyonSceneryList
        : sceneryList;
  };
  const getWaterfallFloorY = (z) => {
    if (state.fsm.activePhase !== 1) return 0;
    const lvl = getLevel(state.level);
    if (!lvl?.waterfall) return 0;
    const active = getActiveScenery();
    const wf = active?.waterfallRig;
    return wf && z >= wf.currPos.z ? (lvl.waterfall.dropHeight ?? WATERFALL_DROP_HEIGHT) : 0.0;
  };
  function resetAllCorridorScenery() {
    for (const list of getAllLists()) {
      const snap = ensureInitPos(list);
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const p0 = snap[i];
        if (!s || !p0) continue;
        s.currPos.copy(p0);
        s.prevPos.copy(p0);
        s.mesh.position.copy(p0);
        if (s._v2RailInit && s.railBaseRotY !== undefined) s.mesh.rotation.y = s.railBaseRotY;
        s.physActive = s.flybyDone = s.approachCleared = s.wrappedThisTick = s.v2Culled = false;
        s.physTiltX = s.physTiltZ = s.prevRailYaw = s.currRailYaw = 0;
        s.branchDelta = null;
        s.branchSegId = null;
        s._v2RailInit = false;
      }
      list.syncInstances?.();
    }
  }
  function syncSceneryVisibility() {
    const active = getActiveScenery();
    for (const list of getAllLists()) {
      if (list === active) continue;
      for (let i = 0; i < list.length; i++) list[i].inScreen = list[i].mesh.visible = false;
      if (list.gorgeBackdrop) list.gorgeBackdrop.visible = false;
      list.syncInstances?.();
    }
    if (jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = false;
    if (active?.bossBackdrop) active.bossBackdrop.visible = false;
    if (active?.gorgeBackdrop) active.gorgeBackdrop.visible = true;
    for (let i = 0; i < active.length; i++) {
      const s = active[i];
      s.approachCleared = s.flybyDone = s.v2Culled = false;
      s.inScreen = s.mesh.visible =
        s.kind === 'waterfall'
          ? s.currPos.z <= WATERFALL_VIS_MAX_Z
          : s.currPos.z > SCENERY_VIS_MIN_Z && s.currPos.z < SCENERY_VIS_MAX_Z;
    }
  }
  function applyBiomeTargets(level, instant = false) {
    const biome = getBiomeForLevel(level);
    const normBiome = normalizeBiomeKey(biome);
    state.level = level;
    state.activeBiome = normBiome;
    state.targetBiomeMix = normBiome === 'canyon' ? 1 : 0;
    state.targetJungleMix = normBiome === 'amazon' ? 1 : 0;
    if (!hasBiomeSpec(normBiome)) {
      loadDynamicBiomes().catch(() => {});
    }
    if (instant) {
      state.biomeMix = state.targetBiomeMix;
      state.jungleMix = state.targetJungleMix;
    }
  }
  function resetJungleCorridor(plateauHeight = WATERFALL_DROP_HEIGHT) {
    state.plateauY = state.prevPlateauY = plateauHeight;
    const post = plateauHeight <= 0;
    const active = getActiveScenery();
    const list = active?.waterfallRig ? active : jungleSceneryList;
    const wfStartZ = getLevel(state.level)?.waterfall?.startZ ?? -1480;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.kind === 'waterfall') {
        s.currPos.set(0, 0, post ? 80 : wfStartZ);
        s.prevPos.copy(s.currPos);
        s.inScreen = s.mesh.visible = !post;
        s.diveCommsSent = post;
      } else s.currPos.y = s.prevPos.y = plateauHeight;
      s.mesh.position.copy(s.currPos);
    }
  }
  function setFlightAltitude(floorY) {
    kin.shipPos.set(0, floorY + 6.5, 0);
    kin.shipPrevPos.copy(kin.shipPos);
    kin.shipVel.set(0, 0, 0);
    resetCameraKinematics(kin, floorY);
  }
  function clearApproachLane(checkZ) {
    const active = getActiveScenery();
    for (let i = 0; i < active.length; i++) {
      const s = active[i];
      const x = s._v2RailInit ? s.currPos.x : (s.baseX ?? s.currPos.x);
      if (s.kind !== 'waterfall' && Math.abs(x) < ARENA_CLEAR_HALF_X && checkZ(s.currPos.z)) {
        s.approachCleared = true;
        s.inScreen = s.mesh.visible = false;
      }
    }
  }
  function cullBossArenaObstaclesOnly() {
    clearApproachLane((z) => z > -160);
    const active = getActiveScenery();
    if (!getLevel(state.level)?.bossArena?.hasBackdrop) {
      for (let i = 0; i < active.length; i++) {
        const s = active[i];
        if (!s._v2RailInit || s.approachCleared || s.v2Culled) continue;
        const z = s.currPos.z;
        s.inScreen = s.mesh.visible = z > EXTENDED_SCENERY_MIN_Z && z < EXTENDED_SCENERY_MAX_Z;
      }
      return;
    }
    for (let i = 0; i < active.length; i++) {
      const s = active[i];
      if (isBehindBossBackdrop(s, state.level)) s.mesh.visible = s.inScreen = false;
    }
  }
  function cullBossArenaScenery() {
    const active = getActiveScenery();
    const clearX = getLevel(state.level)?.bossArena?.clearHalfX ?? ARENA_CLEAR_HALF_X;
    const hasWf = Boolean(getLevel(state.level)?.waterfall);
    for (let i = 0; i < active.length; i++) {
      const s = active[i];
      const inArena = s.currPos.z > -140 && Math.abs(s.currPos.x) < clearX;
      if (inArena || isBehindBossBackdrop(s, state.level)) s.mesh.visible = s.inScreen = false;
      if (hasWf && s.mesh.visible) s.currPos.y = s.prevPos.y = s.mesh.position.y = 0;
    }
  }
  function applyObstacleDamage(s) {
    physicsEngine.resolveObstacleCollision(s, (dmg, hit) => {
      damagePlayer.setNextMeta?.(hit?.shipPartId || null, hit?.obsClass || null);
      damagePlayer(dmg, true, 'terrain', s.currPos, hit?.spec?.traumaScale ?? 1.0);
    });
  }
  function checkPortal(s, rz, rx) {
    const ud = s.mesh.userData;
    if (s.kind === 'oilrig') {
      if (!s.flybyDone && rz > -3 && rz < 3 && Math.abs(rx) < ud.legSpanX + 1.5 && kin.shipPos.y < ud.deckY + 2) {
        s.flybyDone = true;
        outbox.emit(SIM_EVENT.AUDIO_FLYBY, clamp(-rx / 14, -0.9, 0.9), 1);
      }
      if (Math.abs(rz) <= ud.legSpanZ + 12 && Math.abs(rx) <= ud.legSpanX + 12) applyObstacleDamage(s);
      return;
    }
    if (!s.flybyDone && Math.abs(rz) < 3 && kin.shipPos.y - s.currPos.y < ud.deckY + 2) {
      s.flybyDone = true;
      outbox.emit(SIM_EVENT.AUDIO_FLYBY, clamp(-rx / 14, -0.9, 0.9), 1);
    }
    if (Math.abs(rz) <= ud.deckHalfZ + 8) applyObstacleDamage(s);
  }
  function handleSceneryInteraction(s) {
    const rz = kin.shipPos.z - s.currPos.z;
    const rx = kin.shipPos.x - s.currPos.x;
    if (s.kind === 'oilrig' || s.kind === 'bridge' || s.kind === 'junglearch') return checkPortal(s, rz, rx);
    if (FLYBY_KINDS.has(s.kind) && !s.flybyDone && Math.abs(s.currPos.z) < 3 && Math.abs(rx) < 22) {
      s.flybyDone = true;
      outbox.emit(SIM_EVENT.AUDIO_FLYBY, clamp(-rx / 22, -0.9, 0.9), 0);
    }
    const bp = isObstacleReachable(s) ? SCENERY_BROADPHASE[s.kind] : null;
    if (bp && Math.abs(rz) <= bp.rz && Math.abs(rx) <= bp.rx) applyObstacleDamage(s);
  }
  function stepWaterfallDrop(wf, dt) {
    const wfCfg = getLevel(state.level)?.waterfall;
    const dropH = wfCfg?.dropHeight ?? WATERFALL_DROP_HEIGHT;
    const visMaxZ = wfCfg?.visMaxZ ?? WATERFALL_VIS_MAX_Z;
    const commsZ = wfCfg?.commsZ ?? WATERFALL_COMMS_Z;
    wf.currPos.z += state.worldSpeed * dt;
    const vis = wf.currPos.z <= visMaxZ;
    if (wf.inScreen !== vis) wf.inScreen = wf.mesh.visible = vis;
    if (!wf.diveCommsSent && wf.currPos.z > commsZ) {
      wf.diveCommsSent = true;
      const msg =
        wfCfg?.commsMsg || 'Giant Guiana waterfall lip dead ahead! Ride the cascade down to the lower basin!';
      outbox.emit(
        SIM_EVENT.COMMS_PUSH,
        wfCfg?.commsFreq ?? 460,
        4.4,
        0,
        0,
        wfCfg?.commsSpeaker || 'SLIPPY // TECH',
        msg,
        wfCfg?.commsColor || '#44f59a'
      );
    }
    const nextY = dropH * (1 - easeInOutCubic(clamp((wf.currPos.z + 12) / 42, 0, 1)));
    const dY = nextY - state.plateauY;
    state.plateauY = nextY;
    kin.shipPos.y += dY;
    kin.shipPrevPos.y += dY;
    if (vis && wf.currPos.z > -10 && wf.currPos.z < 28) applyObstacleDamage(wf);
  }
  function stepReaction(s, dt) {
    if (!s.physActive) return;
    if (s.physVelX) {
      s.currPos.x = clamp(s.currPos.x + s.physVelX * dt, -24, 24);
      s.physVelX *= Math.exp(-3.6 * dt);
      if (Math.abs(s.physVelX) < 0.05) s.physVelX = 0;
    }
    const d = Math.exp(-4.8 * dt);
    s.physTiltX = Math.abs((s.physTiltX || 0) * d) < 0.002 ? 0 : (s.physTiltX || 0) * d;
    s.physTiltZ = Math.abs((s.physTiltZ || 0) * d) < 0.002 ? 0 : (s.physTiltZ || 0) * d;
    if (!s.physVelX && !s.physTiltX && !s.physTiltZ) s.physActive = false;
  }
  function wrapItem(s) {
    if (state.bossApproachActive && Math.abs(s.baseX ?? s.currPos.x) < ARENA_CLEAR_HALF_X) {
      s.approachCleared = true;
      s.inScreen = s.mesh.visible = false;
      return;
    }
    s.currPos.z -= CORRIDOR_SPAN;
    if (s.baseX !== undefined) s.currPos.x = s.baseX;
    if (s.physActive) {
      s.physActive = false;
      s.physVelX = s.physTiltX = s.physTiltZ = 0;
    }
    if (getLevel(state.level)?.waterfall) {
      const wf = getActiveScenery()?.waterfallRig;
      if (wf && Math.abs(s.currPos.z - wf.currPos.z) < 28 && s.kind !== 'junglebank' && s.kind !== 'carbet')
        s.currPos.z -= 30;
      s.currPos.y = getWaterfallFloorY(s.currPos.z);
    }
    s.prevPos.copy(s.currPos);
    s.wrappedThisTick = true;
    s.flybyDone = false;
  }
  function stepItem(s, dt, dz, inPhase1) {
    if (s.approachCleared) return;
    if (s.kind === 'waterfall') return void (inPhase1 && stepWaterfallDrop(s, dt));
    stepReaction(s, dt);
    s.currPos.z += dz;
    if (s.currPos.z > CORRIDOR_MAX_Z) {
      wrapItem(s);
      if (s.approachCleared) return;
    }
    const vis = s.currPos.z > SCENERY_VIS_MIN_Z && s.currPos.z < SCENERY_VIS_MAX_Z;
    if (s.inScreen !== vis) s.inScreen = s.mesh.visible = vis;
    if (inPhase1 && vis) handleSceneryInteraction(s);
  }
  function initV2SceneryProp(s, rail) {
    const defProp = s.mesh?.userData?.levelProp || null;
    s.railU = Number.isFinite(defProp?.u) ? defProp.u : (s.baseX ?? s.currPos.x);
    s.railV = Number.isFinite(defProp?.v) ? defProp.v : s.currPos.y;
    s.railS = Number.isFinite(defProp?.s) ? defProp.s : Math.max(0, -s.currPos.z);
    s.railWrap = !Number.isFinite(defProp?.s);
    s.branchId = typeof defProp?.branchId === 'string' ? defProp.branchId : null;
    const bInfo = resolvePropBranchInfo(s.branchId, rail, s.railS);
    s.branchDelta = bInfo ? bInfo.bd : null;
    s.branchSegId = bInfo ? bInfo.segId : null;
    s.exclusiveBranch = Boolean(defProp?.exclusiveBranch);
    s.groundToWater =
      defProp?.groundToWater !== undefined ? Boolean(defProp.groundToWater) : WATER_GROUNDED_V2_KINDS.has(s.kind);
    s.railBaseRotY = s.mesh?.rotation?.y || 0;
    s.prevRailYaw = s.currRailYaw = 0;
    s.v2Culled = false;
    s._v2RailInit = true;
  }
  function cullV2SceneryProp(s) {
    s.v2Culled = true;
    s.inScreen = s.mesh.visible = false;
  }
  function wrapV2SceneryProp(s, curS) {
    if (state.bossApproachActive && Math.abs(s.railU) < ARENA_CLEAR_HALF_X) {
      s.approachCleared = s.v2Culled = true;
      s.inScreen = s.mesh.visible = false;
      return false;
    }
    const steps = Math.floor((curS - CORRIDOR_MAX_Z - s.railS) / CORRIDOR_SPAN) + 1;
    s.railS += steps * CORRIDOR_SPAN;
    s.wrappedThisTick = true;
    s.flybyDone = false;
    return true;
  }
  function projectActiveV2Prop(s, rail, wasCulled) {
    const v2Core = getV2SplineCore();
    if (!v2Core) return;
    v2Core.projectRailLocalToCameraFrame(
      rail.spline,
      rail.frame,
      s.railS,
      s.railU,
      s.railV,
      s.branchDelta,
      s.currPos,
      rail.scratchFrame,
      s.groundToWater,
      _v2ProjPose
    );
    s.currRailYaw = _v2ProjPose.yaw;
    s.mesh.rotation.y = s.railBaseRotY + _v2ProjPose.yaw;
    if (s.wrappedThisTick || wasCulled) {
      s.prevPos.copy(s.currPos);
      s.prevRailYaw = s.currRailYaw;
    }
  }
  function stepV2SceneryItem(s, dt, rail, inPhase1) {
    if (s.approachCleared) return;
    const wasFresh = !s._v2RailInit;
    if (wasFresh) initV2SceneryProp(s, rail);
    const sameFork = !s.branchSegId || !rail.activeBranchSegId || rail.activeBranchSegId === s.branchSegId;
    const otherBranch = Boolean(
      s.branchId && sameFork && rail.activeBranchId && s.branchId !== rail.activeBranchId
    );
    if (otherBranch && s.exclusiveBranch) return cullV2SceneryProp(s);
    stepReaction(s, dt);
    const curS = rail.frame.s;
    if (s.railWrap && s.railS < curS - CORRIDOR_MAX_Z && !wrapV2SceneryProp(s, curS)) return;
    const ds = s.railS - curS;
    if (ds >= -EXTENDED_SCENERY_MIN_Z || ds <= -EXTENDED_SCENERY_MAX_Z) return cullV2SceneryProp(s);
    const snapInterp = s.v2Culled || wasFresh;
    s.v2Culled = false;
    projectActiveV2Prop(s, rail, snapInterp);
    const vis = ds < -SCENERY_VIS_MIN_Z && ds > -SCENERY_VIS_MAX_Z;
    if (s.inScreen !== vis) s.inScreen = s.mesh.visible = vis;
    if (inPhase1 && vis && !otherBranch) handleSceneryInteraction(s);
  }
  function stepScenery(dt, scrollDeltaOverride = null) {
    const inPhase1 = state.fsm.activePhase === 1;
    if (!inPhase1 && !(state.fsm.current === GAME_STATE.BOSS_REVEAL && state.bossApproachActive)) return;
    const active = getActiveScenery();
    if (state.v2Rail) {
      getV2RailRuntime()?.syncV2RailFrameForScroll(state, kin);
      for (let i = 0; i < active.length; i++) stepV2SceneryItem(active[i], dt, state.v2Rail, inPhase1);
      return;
    }
    const dz = scrollDeltaOverride !== null ? scrollDeltaOverride : state.worldSpeed * dt;
    for (let i = 0; i < active.length; i++) stepItem(active[i], dt, dz, inPhase1);
  }
  function spawnPhase1Ring(lvl, r) {
    const rd = lvl?.rings?.[r];
    if (rd) {
      const yOff = rd.relativeToFloor !== false ? getWaterfallFloorY(rd.z) : 0;
      spawnRing(rd.x, yOff + rd.y, rd.z, Boolean(rd.isUpgrade));
    } else {
      spawnRing(r % 2 === 0 ? -10.5 : 10.5, getWaterfallFloorY(-155) + 6.5 + (r % 3) * 4.2, -155, r % 2 === 0);
    }
  }
  function stepPhase1Director(dt) {
    state.biomeMix = rampMix(state.biomeMix, state.targetBiomeMix, dt);
    state.jungleMix = rampMix(state.jungleMix || 0, state.targetJungleMix || 0, dt);
    const t = (state.phaseTimer += dt);
    if (state.fsm.current === GAME_STATE.BOSS_APPROACH) return;
    if (state.v2Rail) {
      getV2RailRuntime()?.stepV2RailDirector(state, kin, dt, { spawnEnemy, spawnRing, outbox, fsm });
      return;
    }
    const lvl = getLevel(state.level);
    const pac = lvl?.pacing;
    const waveStart = pac?.waveStartSec ?? PHASE1_WAVE_START_SEC;
    const waveInterval = pac?.waveIntervalSec ?? PHASE1_WAVE_INTERVAL_SEC;
    const maxWaves = pac?.maxWaves ?? PHASE1_MAX_WAVES;
    const ringStart = pac?.ringStartSec ?? PHASE1_RING_START_SEC;
    const ringInterval = pac?.ringIntervalSec ?? PHASE1_RING_INTERVAL_SEC;
    const maxRings = pac?.maxRings ?? PHASE1_MAX_RINGS;
    const approachLead = pac?.approachLeadSec ?? PHASE1_APPROACH_LEAD_SEC;
    if (t > waveStart + state.waveCursor * waveInterval && state.waveCursor < maxWaves) {
      const w = state.waveCursor++;
      spawnLevelWave(state.level, w, spawnEnemy, outbox, getWaterfallFloorY(-142));
    }
    if (t > ringStart + state.ringCursor * ringInterval && state.ringCursor < maxRings) {
      spawnPhase1Ring(lvl, state.ringCursor++);
    }
    if (t >= state.phase1Duration - approachLead) fsm.dispatch(GAME_EVENT.PHASE1_COMPLETE);
  }
  function syncLiveV2Scene(lvlId = state.level, hadV2 = false) {
    if (state.level !== lvlId) return;
    if (state.v2Rail) {
      applyBiomeTargets(lvlId, true);
      resetCameraKinematics(kin, state.v2Rail.frame.floorY);
      const active = getActiveScenery();
      const snap = ensureInitPos(active);
      for (let i = 0; i < active.length; i++) {
        const item = active[i];
        if (item._v2RailInit && item.railBaseRotY !== undefined) item.mesh.rotation.y = item.railBaseRotY;
        if (snap[i]) item.currPos.copy(snap[i]);
        item._v2RailInit = false;
        stepV2SceneryItem(item, 0, state.v2Rail, false);
      }
      active.syncInstances?.();
      return;
    }
    if (hadV2) {
      const basinY = getLevel(lvlId)?.corridor?.plateauY ?? (lvlId === 3 ? CORRIDOR_BOUNDS.plateauY : 0);
      state.plateauY = state.prevPlateauY = basinY;
      applyBiomeTargets(lvlId, true);
      setFlightAltitude(basinY);
      resetAllCorridorScenery();
      syncSceneryVisibility();
    }
  }
  function teleportToZ(targetZ) {
    if (!Number.isFinite(targetZ)) return;
    const clampedZ = clamp(targetZ, -2500, 200);
    const scrollShift = Math.max(0, -clampedZ);
    state.worldScrollZ = state.prevWorldScrollZ = scrollShift;
    const active = getActiveScenery();
    const snap = ensureInitPos(active);
    const span = CORRIDOR_SPAN;
    const minZ = CORRIDOR_MAX_Z - span;
    for (let i = 0; i < active.length; i++) {
      const s = active[i];
      const p0 = snap[i];
      if (!s || !p0) continue;
      if (s.kind === 'waterfall') {
        s.currPos.set(p0.x, p0.y, p0.z + scrollShift);
      } else {
        const z = minZ + ((((p0.z + scrollShift - minZ) % span) + span) % span);
        s.currPos.set(p0.x, p0.y, z);
      }
      s.prevPos.copy(s.currPos);
      s.mesh.position.copy(s.currPos);
      s.approachCleared = false;
      s.inScreen = s.mesh.visible =
        s.kind === 'waterfall'
          ? s.currPos.z <= WATERFALL_VIS_MAX_Z
          : s.currPos.z > SCENERY_VIS_MIN_Z && s.currPos.z < SCENERY_VIS_MAX_Z;
    }
    active.syncInstances?.();
  }
  return {
    getActiveScenery,
    getWaterfallFloorY,
    syncSceneryVisibility,
    applyBiomeTargets,
    resetAllCorridorScenery,
    resetJungleCorridor,
    setFlightAltitude,
    beginBossApproachClear: () => clearApproachLane((z) => z <= SCENERY_VIS_MIN_Z),
    cullBossArenaObstaclesOnly,
    cullBossArenaScenery,
    stepScenery,
    stepPhase1Director,
    teleportToZ,
    syncLiveV2Scene,
  };
}
