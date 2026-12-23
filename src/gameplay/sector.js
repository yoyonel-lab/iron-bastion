// @ts-check
/**
 * Corridor scenery scrolling/wrapping, obstacle broadphase, waterfall plateau drop, and Phase 1 pacing.
 * @module gameplay/sector
 */
import { clamp, easeInOutCubic } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE, GAME_EVENT } from '../core/gameFsm.js';
import { ARENA_CLEAR_HALF_X } from '../core/bossApproach.js';
import { CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../entities/scenery.js';
import { SCENERY_BROADPHASE, isObstacleReachable } from '../physics/sceneryHitboxSpecs.js';
import { resetCameraKinematics } from './cameraDirector.js';
import { spawnLevel2Wave, spawnLevel3Wave } from './patterns.js';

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
 * @param {number} level Sector index (`1 | 2 | 3`).
 * @returns {number} Cull Z coordinate in world units.
 */
export const getBossBackdropCullZ = (level) => BOSS_BACKDROP_CULL_Z[level] ?? BOSS_BACKDROP_CULL_Z.DEFAULT;

const isBehindBossBackdrop = (s, level) =>
  s.kind === 'waterfall' || s.currPos.z < getBossBackdropCullZ(level) || s.currPos.z > 14;
/** @type {Record<number, [number, string, string, string]>} */
const WAVE_COMMS = {
  2: [280, 'PEPPY // VETERAN', 'Do a Barrel Roll (Q/E) to deflect incoming plasma fire!', '#ffbe4d'],
  5: [330, 'FALCO // WING', 'Heavy Crimson Frigate ahead! Hold RMB/K for Homing Lock-On!', '#57e6ff'],
};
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
 */

/**
 * Creates the sector controller managing corridor wrapping, obstacle collisions, and Phase 1 wave/ring pacing.
 * @param {Record<string, any>} cfg Sector dependencies (`state`, `kin`, `fsm`, scenery lists, `outbox`, `physicsEngine`, `spawnEnemy`, `spawnRing`, `damagePlayer`).
 * @returns {SectorController}
 */
export function createSectorController(cfg) {
  const { state, kin, fsm, sceneryList, canyonSceneryList, jungleSceneryList } = cfg;
  const { outbox, physicsEngine, spawnEnemy, spawnRing, damagePlayer } = cfg;
  const lists = [sceneryList, canyonSceneryList, jungleSceneryList];
  const initPos = lists.map((list) => list.map((s) => (s?.currPos ? s.currPos.clone() : null)));
  const getActiveScenery = () =>
    state.level === 3 && jungleSceneryList.length > 0
      ? jungleSceneryList
      : state.level === 2 && canyonSceneryList.length > 0
        ? canyonSceneryList
        : sceneryList;
  const getWaterfallFloorY = (z) => {
    if (state.level !== 3 || state.fsm.activePhase !== 1) return 0;
    const wf = jungleSceneryList.waterfallRig;
    return wf && z >= wf.currPos.z ? WATERFALL_DROP_HEIGHT : 0.0;
  };
  function resetAllCorridorScenery() {
    for (let li = 0; li < lists.length; li++) {
      const list = lists[li];
      if (initPos[li].length !== list.length)
        initPos[li] = list.map((s) => (s?.currPos ? s.currPos.clone() : null));
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const p0 = initPos[li][i];
        if (!s || !p0) continue;
        s.currPos.copy(p0);
        s.prevPos.copy(p0);
        s.mesh.position.copy(p0);
        s.physActive = s.flybyDone = s.approachCleared = s.wrappedThisTick = false;
        s.physTiltX = s.physTiltZ = 0;
      }
      list.syncInstances?.();
    }
  }
  function syncSceneryVisibility() {
    const active = getActiveScenery();
    for (const list of lists) {
      if (list === active) continue;
      for (let i = 0; i < list.length; i++) list[i].inScreen = list[i].mesh.visible = false;
      list.syncInstances?.();
    }
    if (jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = false;
    for (let i = 0; i < active.length; i++) {
      const s = active[i];
      s.approachCleared = s.flybyDone = false;
      s.inScreen = s.mesh.visible =
        s.kind === 'waterfall'
          ? s.currPos.z <= WATERFALL_VIS_MAX_Z
          : s.currPos.z > SCENERY_VIS_MIN_Z && s.currPos.z < SCENERY_VIS_MAX_Z;
    }
  }
  function applyBiomeTargets(level, instant = false) {
    state.level = level;
    state.targetBiomeMix = level === 2 ? 1 : 0;
    state.targetJungleMix = level === 3 ? 1 : 0;
    if (instant) {
      state.biomeMix = state.targetBiomeMix;
      state.jungleMix = state.targetJungleMix;
    }
  }
  function resetJungleCorridor(plateauHeight = WATERFALL_DROP_HEIGHT) {
    state.plateauY = plateauHeight;
    const post = plateauHeight <= 0;
    for (let i = 0; i < jungleSceneryList.length; i++) {
      const s = jungleSceneryList[i];
      if (s.kind === 'waterfall') {
        s.currPos.set(0, 0, post ? 80 : -1480);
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
      if (s.kind !== 'waterfall' && Math.abs(s.baseX ?? s.currPos.x) < ARENA_CLEAR_HALF_X && checkZ(s.currPos.z)) {
        s.approachCleared = true;
        s.inScreen = s.mesh.visible = false;
      }
    }
  }
  function cullBossArenaObstaclesOnly() {
    clearApproachLane((z) => z > -160);
    if (state.level !== 3) return;
    const active = getActiveScenery();
    for (let i = 0; i < active.length; i++) {
      const s = active[i];
      if (isBehindBossBackdrop(s, state.level)) s.mesh.visible = s.inScreen = false;
    }
  }
  function cullBossArenaScenery() {
    const active = getActiveScenery();
    for (let i = 0; i < active.length; i++) {
      const s = active[i];
      const inArena = s.currPos.z > -140 && Math.abs(s.currPos.x) < 42;
      if (inArena || isBehindBossBackdrop(s, state.level)) s.mesh.visible = s.inScreen = false;
      if (state.level === 3 && s.mesh.visible) s.currPos.y = s.prevPos.y = s.mesh.position.y = 0;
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
    wf.currPos.z += state.worldSpeed * dt;
    const vis = wf.currPos.z <= WATERFALL_VIS_MAX_Z;
    if (wf.inScreen !== vis) wf.inScreen = wf.mesh.visible = vis;
    if (!wf.diveCommsSent && wf.currPos.z > WATERFALL_COMMS_Z) {
      wf.diveCommsSent = true;
      const msg = 'Giant Guiana waterfall lip dead ahead! Ride the cascade down to the lower basin!';
      outbox.emit(SIM_EVENT.COMMS_PUSH, 460, 4.4, 0, 0, 'SLIPPY // TECH', msg, '#44f59a');
    }
    const nextY = WATERFALL_DROP_HEIGHT * (1 - easeInOutCubic(clamp((wf.currPos.z + 12) / 42, 0, 1)));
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
    if (state.level === 3) {
      const wf = jungleSceneryList.waterfallRig;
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
  function stepScenery(dt, scrollDeltaOverride = null) {
    const inPhase1 = state.fsm.activePhase === 1;
    if (!inPhase1 && !(state.fsm.current === GAME_STATE.BOSS_REVEAL && state.bossApproachActive)) return;
    const dz = scrollDeltaOverride !== null ? scrollDeltaOverride : state.worldSpeed * dt;
    const active = getActiveScenery();
    for (let i = 0; i < active.length; i++) stepItem(active[i], dt, dz, inPhase1);
  }
  function spawnPhase1Wave(w) {
    if (w % 3 === 0) {
      for (let i = -1; i <= 1; i++)
        spawnEnemy('xfoil', i * 12.5, 7.5 + Math.abs(i) * 4.5, -135 - Math.abs(i) * 8, i);
    } else if (w % 3 === 1) {
      spawnEnemy('skimmer', -15, 0.55, -140, 0);
      spawnEnemy('skimmer', 15, 0.55, -150, 2);
      spawnEnemy('xfoil', 0, 15.5, -138, 1);
    } else {
      spawnEnemy('frigate', w % 2 === 0 ? -11 : 11, 12.0, -150, w);
      spawnEnemy('xfoil', -18, 6.5, -138, 0);
      spawnEnemy('xfoil', 18, 15.5, -138, 3);
    }
    const c = WAVE_COMMS[w];
    if (c) outbox.emit(SIM_EVENT.COMMS_PUSH, c[0], 4.0, 0, 0, c[1], c[2], c[3]);
  }
  function stepPhase1Director(dt) {
    state.biomeMix = rampMix(state.biomeMix, state.targetBiomeMix, dt);
    state.jungleMix = rampMix(state.jungleMix || 0, state.targetJungleMix || 0, dt);
    const t = (state.phaseTimer += dt);
    if (state.fsm.current === GAME_STATE.BOSS_APPROACH) return;
    if (
      t > PHASE1_WAVE_START_SEC + state.waveCursor * PHASE1_WAVE_INTERVAL_SEC &&
      state.waveCursor < PHASE1_MAX_WAVES
    ) {
      const w = state.waveCursor++;
      if (state.level === 3) spawnLevel3Wave(w, spawnEnemy, outbox, getWaterfallFloorY(-142));
      else if (state.level === 2) spawnLevel2Wave(w, spawnEnemy, outbox);
      else spawnPhase1Wave(w);
    }
    if (
      t > PHASE1_RING_START_SEC + state.ringCursor * PHASE1_RING_INTERVAL_SEC &&
      state.ringCursor < PHASE1_MAX_RINGS
    ) {
      const r = state.ringCursor++;
      spawnRing(r % 2 === 0 ? -10.5 : 10.5, getWaterfallFloorY(-155) + 6.5 + (r % 3) * 4.2, -155, r % 2 === 0);
    }
    if (t >= state.phase1Duration - PHASE1_APPROACH_LEAD_SEC) fsm.dispatch(GAME_EVENT.PHASE1_COMPLETE);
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
  };
}
