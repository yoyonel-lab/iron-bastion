import * as THREE from 'three';
import { clamp, easeInOutCubic } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE, GAME_EVENT } from '../core/gameFsm.js';
import { ARENA_CLEAR_HALF_X } from '../core/bossApproach.js';
import { CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../entities/scenery.js';
import { SCENERY_BROADPHASE } from '../physics/entityHitboxes.js';
import { isObstacleReachable } from '../core/hitboxes.js';
import { spawnLevel2Wave, spawnLevel3Wave } from './patterns.js';

const _mat4 = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const FLYBY_KINDS = new Set(['bastion', 'butte', 'islet', 'snag', 'carbet', 'raft']);

function rampMixValue(curr, target, dt) {
  if (curr === target) return curr;
  const dir = target > curr ? 1 : -1;
  return clamp(curr + dir * dt * 0.28, 0, 1);
}

/**
 * Sector scenery scrolling, biome lerp targets, waterfall drop kinematics,
 * and Phase 1 wave/ring spawning schedule.
 */
export function createSectorController({
  state,
  kin,
  fsm,
  sceneryList,
  canyonSceneryList,
  jungleSceneryList,
  outbox,
  physicsEngine,
  spawnEnemy,
  spawnRing,
  damagePlayer,
}) {
  const sceneryInitPos = [sceneryList, canyonSceneryList, jungleSceneryList].map((list) => {
    list.scrollPhaseZ = 0;
    list.prevScrollPhaseZ = 0;
    return list.map((s) => (s?.currPos ? s.currPos.clone() : null));
  });

  function resetAllCorridorScenery() {
    const lists = [sceneryList, canyonSceneryList, jungleSceneryList];
    for (let li = 0; li < lists.length; li++) {
      const list = lists[li];
      list.scrollPhaseZ = 0;
      list.prevScrollPhaseZ = 0;
      const inits = sceneryInitPos[li];
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const p0 = inits[i];
        if (!s || !p0) continue;
        s.currPos.copy(p0);
        s.prevPos.copy(p0);
        s.mesh.position.copy(p0);
        s.physActive = false;
        s.physTiltX = 0;
        s.physTiltZ = 0;
        s.flybyDone = false;
        s.approachCleared = false;
      }
      list.syncInstances?.();
    }
  }

  function getActiveScenery() {
    if (state.level === 3 && jungleSceneryList.length > 0) return jungleSceneryList;
    if (state.level === 2 && canyonSceneryList.length > 0) return canyonSceneryList;
    return sceneryList;
  }

  function getWaterfallFloorY(z) {
    if (state.level !== 3 || state.fsm.activePhase !== 1) return 0;
    const wf = jungleSceneryList.waterfallRig;
    return wf && z >= wf.currPos.z ? 14.0 : 0.0;
  }

  function syncSceneryVisibility() {
    const active = getActiveScenery();
    for (const list of [sceneryList, canyonSceneryList, jungleSceneryList]) {
      if (list === active) continue;
      for (let i = 0; i < list.length; i++) {
        list[i].inScreen = false;
        list[i].mesh.visible = false;
      }
      list.syncInstances?.();
    }
    if (jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = false;
    for (let i = 0; i < active.length; i++) {
      const s = active[i];
      s.approachCleared = false;
      s.inScreen = s.kind === 'waterfall' ? s.currPos.z <= 46 : s.currPos.z > -255 && s.currPos.z < 16;
      s.mesh.visible = s.inScreen;
      s.flybyDone = false;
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

  function resetJungleCorridor(plateauHeight = 14.0) {
    state.plateauY = plateauHeight;
    const postDrop = plateauHeight <= 0;
    for (let i = 0; i < jungleSceneryList.length; i++) {
      const s = jungleSceneryList[i];
      if (s.kind === 'waterfall') {
        s.currPos.set(0, 0, postDrop ? 80 : -1480);
        s.prevPos.copy(s.currPos);
        s.inScreen = !postDrop;
        s.mesh.visible = !postDrop;
        s.diveCommsSent = postDrop;
      } else {
        s.currPos.y = plateauHeight;
        s.prevPos.y = plateauHeight;
      }
      s.mesh.position.copy(s.currPos);
    }
  }

  function setFlightAltitude(floorY) {
    kin.shipPos.set(0, floorY + 6.5, 0);
    kin.shipPrevPos.copy(kin.shipPos);
    kin.shipVel.set(0, 0, 0);
    kin.camPos.set(0, floorY + 8.8, 13.5);
    kin.camPrevPos.copy(kin.camPos);
    kin.lookPos.set(0, floorY + 7.4, -52.0);
    _mat4.lookAt(kin.camPos, kin.lookPos, _up);
    kin.camQuat.setFromRotationMatrix(_mat4);
    kin.camPrevQuat.copy(kin.camQuat);
  }

  function beginBossApproachClear() {
    const activeScenery = getActiveScenery();
    for (let i = 0; i < activeScenery.length; i++) {
      const s = activeScenery[i];
      const laneX = s.baseX ?? s.currPos.x;
      if (s.kind !== 'waterfall' && Math.abs(laneX) < ARENA_CLEAR_HALF_X && s.currPos.z <= -255) {
        s.approachCleared = true;
        s.inScreen = false;
        s.mesh.visible = false;
      }
    }
  }

  function cullBossArenaObstaclesOnly() {
    const activeScenery = getActiveScenery();
    for (let i = 0; i < activeScenery.length; i++) {
      const s = activeScenery[i];
      const laneX = s.baseX ?? s.currPos.x;
      if (s.kind !== 'waterfall' && Math.abs(laneX) < ARENA_CLEAR_HALF_X && s.currPos.z > -160) {
        s.approachCleared = true;
        s.inScreen = false;
        s.mesh.visible = false;
      }
    }
  }

  function cullBossArenaScenery() {
    const activeScenery = getActiveScenery();
    for (let i = 0; i < activeScenery.length; i++) {
      const s = activeScenery[i];
      const inArena = s.currPos.z > -140 && Math.abs(s.currPos.x) < 42;
      const outOfBounds = s.currPos.z < -180 || s.currPos.z > 14;
      if (s.kind === 'waterfall' || inArena || outOfBounds) {
        s.mesh.visible = false;
        s.inScreen = false;
      }
      if (state.level === 3 && s.mesh.visible) {
        s.currPos.y = 0;
        s.prevPos.y = 0;
        s.mesh.position.y = 0;
      }
    }
  }

  function applyObstacleBoxesDamage(s) {
    physicsEngine.resolveObstacleCollision(s, (dmg, hit) => {
      const impactScale = hit?.spec?.traumaScale ?? 1.0;
      damagePlayer.setNextMeta?.(hit?.shipPartId || null, hit?.obsClass || null);
      damagePlayer(dmg, true, 'terrain', s.currPos, impactScale);
    });
  }

  function checkBridgeInteraction(s) {
    const ud = s.mesh.userData;
    const rz = kin.shipPos.z - s.currPos.z;
    const rx = kin.shipPos.x - s.currPos.x;
    const shipRelY = kin.shipPos.y - s.currPos.y;
    if (!s.flybyDone && Math.abs(rz) < 3.0 && shipRelY < ud.deckY + 2.0) {
      s.flybyDone = true;
      outbox.emit(SIM_EVENT.AUDIO_FLYBY, clamp(-rx / 14, -0.9, 0.9), 1);
    }
    if (Math.abs(rz) > ud.deckHalfZ + 8.0) return;
    applyObstacleBoxesDamage(s);
  }

  function checkOilRigInteraction(s) {
    const ud = s.mesh.userData;
    const rz = kin.shipPos.z - s.currPos.z;
    const rx = kin.shipPos.x - s.currPos.x;
    if (
      !s.flybyDone &&
      rz > -3.0 &&
      rz < 3.0 &&
      Math.abs(rx) < ud.legSpanX + 1.5 &&
      kin.shipPos.y < ud.deckY + 2.0
    ) {
      s.flybyDone = true;
      outbox.emit(SIM_EVENT.AUDIO_FLYBY, clamp((s.currPos.x - kin.shipPos.x) / 14, -0.9, 0.9), 1);
    }
    if (Math.abs(rz) > ud.legSpanZ + 12.0 || Math.abs(rx) > ud.legSpanX + 12.0) return;
    applyObstacleBoxesDamage(s);
  }

  function handleSceneryInteraction(s) {
    if (s.kind === 'oilrig') return checkOilRigInteraction(s);
    if (s.kind === 'bridge' || s.kind === 'junglearch') return checkBridgeInteraction(s);
    if (
      FLYBY_KINDS.has(s.kind) &&
      !s.flybyDone &&
      Math.abs(s.currPos.z) < 3.0 &&
      Math.abs(s.currPos.x - kin.shipPos.x) < 22
    ) {
      s.flybyDone = true;
      outbox.emit(SIM_EVENT.AUDIO_FLYBY, clamp((s.currPos.x - kin.shipPos.x) / 22, -0.9, 0.9), 0);
    }
    if (!isObstacleReachable(s)) return;
    const bp = SCENERY_BROADPHASE[s.kind];
    if (!bp) return;
    if (Math.abs(kin.shipPos.z - s.currPos.z) > bp.rz || Math.abs(kin.shipPos.x - s.currPos.x) > bp.rx) return;
    applyObstacleBoxesDamage(s);
  }

  function stepWaterfallDrop(wf, dt) {
    wf.currPos.z += state.worldSpeed * dt;
    const visibleNow = wf.currPos.z <= 46;
    if (wf.inScreen !== visibleNow) {
      wf.inScreen = visibleNow;
      wf.mesh.visible = visibleNow;
    }
    if (!wf.diveCommsSent && wf.currPos.z > -165) {
      wf.diveCommsSent = true;
      outbox.emit(
        SIM_EVENT.COMMS_PUSH,
        460,
        4.4,
        0,
        0,
        'SLIPPY // TECH',
        'Giant Guiana waterfall lip dead ahead! Ride the cascade down to the lower basin!',
        '#44f59a'
      );
    }
    const dropT = clamp((wf.currPos.z + 12) / 42, 0, 1);
    const nextPlateauY = 14.0 * (1 - easeInOutCubic(dropT));
    const deltaY = nextPlateauY - state.plateauY;
    state.plateauY = nextPlateauY;
    kin.shipPos.y += deltaY;
    kin.shipPrevPos.y += deltaY;
    if (visibleNow && wf.currPos.z > -10 && wf.currPos.z < 28) {
      applyObstacleBoxesDamage(wf);
    }
  }

  function stepSceneryReaction(s, dt) {
    if (!s.physActive) return;
    if (s.physVelX) {
      s.currPos.x = clamp(s.currPos.x + s.physVelX * dt, -24, 24);
      s.physVelX *= Math.exp(-3.6 * dt);
      if (Math.abs(s.physVelX) < 0.05) s.physVelX = 0;
    }
    const tiltDecay = Math.exp(-4.8 * dt);
    s.physTiltX = (s.physTiltX || 0) * tiltDecay;
    s.physTiltZ = (s.physTiltZ || 0) * tiltDecay;
    if (Math.abs(s.physTiltX) < 0.002) s.physTiltX = 0;
    if (Math.abs(s.physTiltZ) < 0.002) s.physTiltZ = 0;
    if (!s.physVelX && !s.physTiltX && !s.physTiltZ) s.physActive = false;
  }

  function wrapSceneryItem(s) {
    const laneX = s.baseX ?? s.currPos.x;
    if (state.bossApproachActive && Math.abs(laneX) < ARENA_CLEAR_HALF_X) {
      s.approachCleared = true;
      s.inScreen = false;
      s.mesh.visible = false;
      return;
    }
    s.currPos.z -= CORRIDOR_SPAN;
    if (s.baseX !== undefined) s.currPos.x = s.baseX;
    if (s.physActive) {
      s.physActive = false;
      s.physVelX = 0;
      s.physTiltX = 0;
      s.physTiltZ = 0;
    }
    if (state.level === 3) {
      const wf = jungleSceneryList.waterfallRig;
      if (wf && Math.abs(s.currPos.z - wf.currPos.z) < 28 && s.kind !== 'junglebank') {
        s.currPos.z -= 30;
      }
      s.currPos.y = getWaterfallFloorY(s.currPos.z);
    }
    s.prevPos.copy(s.currPos);
    s.flybyDone = false;
  }

  function stepSingleSceneryItem(s, dt, dz, inPhase1) {
    if (s.approachCleared) return;
    if (s.kind === 'waterfall') {
      if (inPhase1) stepWaterfallDrop(s, dt);
      return;
    }
    stepSceneryReaction(s, dt);
    s.currPos.z += dz;
    if (s.currPos.z > CORRIDOR_MAX_Z) {
      wrapSceneryItem(s);
      if (s.approachCleared) return;
    }
    const visibleNow = s.currPos.z > -255 && s.currPos.z < 16;
    if (s.inScreen !== visibleNow) {
      s.inScreen = visibleNow;
      s.mesh.visible = visibleNow;
    }
    if (inPhase1 && visibleNow) handleSceneryInteraction(s);
  }

  function stepScenery(dt, scrollDeltaOverride = null) {
    const inPhase1 = state.fsm.activePhase === 1;
    const inRevealBrake = state.fsm.current === GAME_STATE.BOSS_REVEAL && state.bossApproachActive;
    if (!inPhase1 && !inRevealBrake) return;
    const dz = scrollDeltaOverride !== null ? scrollDeltaOverride : state.worldSpeed * dt;
    const activeScenery = getActiveScenery();
    activeScenery.scrollPhaseZ = (activeScenery.scrollPhaseZ || 0) + dz;
    for (let i = 0; i < activeScenery.length; i++) {
      stepSingleSceneryItem(activeScenery[i], dt, dz, inPhase1);
    }
  }

  function spawnPhase1Wave(w) {
    if (w % 3 === 0) {
      for (let i = -1; i <= 1; i++) {
        spawnEnemy('xfoil', i * 12.5, 7.5 + Math.abs(i) * 4.5, -135 - Math.abs(i) * 8, i);
      }
    } else if (w % 3 === 1) {
      spawnEnemy('skimmer', -15, 0.55, -140, 0);
      spawnEnemy('skimmer', 15, 0.55, -150, 2);
      spawnEnemy('xfoil', 0, 15.5, -138, 1);
    } else {
      spawnEnemy('frigate', w % 2 === 0 ? -11 : 11, 12.0, -150, w);
      spawnEnemy('xfoil', -18, 6.5, -138, 0);
      spawnEnemy('xfoil', 18, 15.5, -138, 3);
    }
    if (w === 2) {
      outbox.emit(
        SIM_EVENT.COMMS_PUSH,
        280,
        4.0,
        0,
        0,
        'PEPPY // VETERAN',
        'Do a Barrel Roll (Q/E) to deflect incoming plasma fire!',
        '#ffbe4d'
      );
    } else if (w === 5) {
      outbox.emit(
        SIM_EVENT.COMMS_PUSH,
        330,
        4.0,
        0,
        0,
        'FALCO // WING',
        'Heavy Crimson Frigate ahead! Hold RMB/K for Homing Lock-On!',
        '#57e6ff'
      );
    }
  }

  function dispatchSectorWave(cursor) {
    if (state.level === 3) return spawnLevel3Wave(cursor, spawnEnemy, outbox, getWaterfallFloorY(-142));
    if (state.level === 2) return spawnLevel2Wave(cursor, spawnEnemy, outbox);
    return spawnPhase1Wave(cursor);
  }

  function stepPhase1Director(dt) {
    state.biomeMix = rampMixValue(state.biomeMix, state.targetBiomeMix, dt);
    state.jungleMix = rampMixValue(state.jungleMix || 0, state.targetJungleMix || 0, dt);
    state.phaseTimer += dt;
    const t = state.phaseTimer;
    const approaching = state.fsm.current === GAME_STATE.BOSS_APPROACH;
    if (!approaching && t > 2.2 + state.waveCursor * 4.0 && state.waveCursor < 11) {
      dispatchSectorWave(state.waveCursor++);
    }
    if (!approaching && t > 6.5 + state.ringCursor * 8.5 && state.ringCursor < 5) {
      const r = state.ringCursor++;
      const ringFloor = getWaterfallFloorY(-155);
      spawnRing(r % 2 === 0 ? -10.5 : 10.5, ringFloor + 6.5 + (r % 3) * 4.2, -155, r % 2 === 0);
    }
    if (!approaching && state.phaseTimer >= state.phase1Duration - 3.0) {
      fsm.dispatch(GAME_EVENT.PHASE1_COMPLETE);
    }
  }

  return {
    getActiveScenery,
    getWaterfallFloorY,
    syncSceneryVisibility,
    applyBiomeTargets,
    resetAllCorridorScenery,
    resetJungleCorridor,
    setFlightAltitude,
    beginBossApproachClear,
    cullBossArenaObstaclesOnly,
    cullBossArenaScenery,
    stepScenery,
    stepPhase1Director,
  };
}
