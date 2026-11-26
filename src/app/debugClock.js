import { clamp } from '../core/math.js';
import { installDeterministicRng, clearDeterministicRng } from '../core/rng.js';

export const DEBUG_CLOCK_SPEEDS = Object.freeze([0.1, 0.25, 0.5, 1, 2]);
const RING_CAP = 180;
const PRESET_SEED = 0x5a0d0001;

export const DEBUG_SCENE_PRESETS = Object.freeze([
  { id: 's1_corridor', label: 'S1 Corridor', maxTicks: 360 },
  { id: 's1_boss_entry', label: 'S1 Boss Entry', maxTicks: 360 },
  { id: 's2_corridor', label: 'S2 Canyon', maxTicks: 360 },
  { id: 's2_boss_entry', label: 'S2 Boss Entry', maxTicks: 360 },
  { id: 's2_boss_combat', label: 'S2 Boss Combat', maxTicks: 360 },
  { id: 's3_waterfall', label: 'S3 Waterfall', maxTicks: 360 },
  { id: 's3_boss_entry', label: 'S3 Boss Entry', maxTicks: 360 },
  { id: 's3_boss_combat', label: 'S3 Boss Combat', maxTicks: 360 },
]);

function getSceneryForLevel(level, lists) {
  if (level === 3) return lists.jungleSceneryList || [];
  if (level === 2) return lists.canyonSceneryList || [];
  return lists.sceneryList || [];
}

function getBossForLevel(level, bosses) {
  if (level === 3) return bosses.boaBoss || null;
  if (level === 2) return bosses.canyonBoss || null;
  return bosses.boss || null;
}

function captureScenerySnapshot(list) {
  const n = list.length;
  const pos = new Float32Array(n * 6);
  const flags = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) {
    const s = list[i];
    const p = s?.currPos;
    const pp = s?.prevPos;
    if (p) {
      pos[i * 6] = p.x;
      pos[i * 6 + 1] = p.y;
      pos[i * 6 + 2] = p.z;
    }
    if (pp) {
      pos[i * 6 + 3] = pp.x;
      pos[i * 6 + 4] = pp.y;
      pos[i * 6 + 5] = pp.z;
    }
    flags[i * 2] = s?.mesh?.visible ? 1 : 0;
    flags[i * 2 + 1] = s?.approachCleared ? 1 : 0;
  }
  const bd = list.bossBackdrop;
  const backdrop = bd
    ? { vis: Boolean(bd.visible), z: bd.position.z, currZ: bd.userData?.currZ, prevZ: bd.userData?.prevZ }
    : null;
  return {
    n,
    pos,
    flags,
    backdrop,
    scrollPhaseZ: list.scrollPhaseZ || 0,
    prevScrollPhaseZ: list.prevScrollPhaseZ || 0,
  };
}

function restoreScenerySnapshot(list, snap) {
  list.scrollPhaseZ = snap.scrollPhaseZ || 0;
  list.prevScrollPhaseZ = snap.prevScrollPhaseZ || 0;
  const n = Math.min(list.length, snap.n);
  for (let i = 0; i < n; i++) {
    const s = list[i];
    if (!s) continue;
    s.currPos?.set(snap.pos[i * 6], snap.pos[i * 6 + 1], snap.pos[i * 6 + 2]);
    s.prevPos?.set(snap.pos[i * 6 + 3], snap.pos[i * 6 + 4], snap.pos[i * 6 + 5]);
    s.mesh?.position?.set(snap.pos[i * 6], snap.pos[i * 6 + 1], snap.pos[i * 6 + 2]);
    if (s.mesh) s.mesh.visible = snap.flags[i * 2] === 1;
    s.approachCleared = snap.flags[i * 2 + 1] === 1;
  }
  if (snap.backdrop && list.bossBackdrop) {
    const bd = list.bossBackdrop;
    bd.visible = snap.backdrop.vis;
    bd.position.z = snap.backdrop.z;
    if (bd.userData) {
      bd.userData.currZ = snap.backdrop.currZ;
      bd.userData.prevZ = snap.backdrop.prevZ;
    }
  }
  list.syncInstances?.();
}

function captureBossSnapshot(b) {
  if (!b?.root) return null;
  const segs = b.spineSegments || [];
  const spinePos = new Float32Array(segs.length * 3);
  const spineQuat = new Float32Array(segs.length * 4);
  for (let i = 0; i < segs.length; i++) {
    const g = segs[i].group;
    spinePos[i * 3] = g.position.x;
    spinePos[i * 3 + 1] = g.position.y;
    spinePos[i * 3 + 2] = g.position.z;
    spineQuat[i * 4] = g.quaternion.x;
    spineQuat[i * 4 + 1] = g.quaternion.y;
    spineQuat[i * 4 + 2] = g.quaternion.z;
    spineQuat[i * 4 + 3] = g.quaternion.w;
  }
  return {
    vis: Boolean(b.root.visible),
    rootPos: b.root.position.toArray(),
    rootScale: b.root.scale.x,
    currRootZ: b.currRootZ,
    prevRootZ: b.prevRootZ,
    hullPos: b.carrierHull ? b.carrierHull.position.toArray() : null,
    hullRot: b.carrierHull ? [b.carrierHull.rotation.x, b.carrierHull.rotation.y, b.carrierHull.rotation.z] : null,
    headPos: b.headGroup ? b.headGroup.position.toArray() : null,
    headQuat: b.headGroup ? b.headGroup.quaternion.toArray() : null,
    spinePos,
    spineQuat,
  };
}

function restoreBossSnapshot(b, snap) {
  if (!b?.root || !snap) return;
  b.root.visible = snap.vis;
  b.root.position.fromArray(snap.rootPos);
  b.root.scale.setScalar(snap.rootScale);
  b.currRootZ = snap.currRootZ;
  b.prevRootZ = snap.prevRootZ;
  if (b.carrierHull && snap.hullPos) {
    b.carrierHull.position.fromArray(snap.hullPos);
    b.carrierHull.rotation.set(snap.hullRot[0], snap.hullRot[1], snap.hullRot[2]);
  }
  if (b.headGroup && snap.headPos) {
    b.headGroup.position.fromArray(snap.headPos);
    b.headGroup.quaternion.fromArray(snap.headQuat);
  }
  const segs = b.spineSegments || [];
  for (let i = 0; i < segs.length; i++) {
    const g = segs[i].group;
    g.position.set(snap.spinePos[i * 3], snap.spinePos[i * 3 + 1], snap.spinePos[i * 3 + 2]);
    g.quaternion.set(
      snap.spineQuat[i * 4],
      snap.spineQuat[i * 4 + 1],
      snap.spineQuat[i * 4 + 2],
      snap.spineQuat[i * 4 + 3]
    );
  }
  b.root.updateMatrixWorld(true);
}

function runScenePreset(presetId, { state, sim, jungleSceneryList, flushOutbox }) {
  installDeterministicRng(state, PRESET_SEED);
  state.invulnTimer = 9999;

  if (presetId === 's1_corridor') sim.startMission({ startLevel: 1, jumpToBoss: false });
  else if (presetId === 's1_boss_entry') sim.startBossReveal(1);
  else if (presetId === 's2_corridor') {
    sim.enterLevel2();
    state.biomeMix = 1;
    state.jungleMix = 0;
  } else if (presetId === 's2_boss_entry') {
    sim.startBossReveal(2);
    state.biomeMix = 1;
    state.jungleMix = 0;
  } else if (presetId === 's2_boss_combat') {
    sim.enterPhase2Boss(2);
    state.biomeMix = 1;
    state.jungleMix = 0;
  } else if (presetId === 's3_waterfall') {
    sim.enterLevel3();
    state.biomeMix = 0;
    state.jungleMix = 1;
    const wf = jungleSceneryList?.waterfallRig;
    if (wf) {
      wf.currPos.z = -340;
      wf.prevPos.z = -340;
      wf.mesh.position.z = -340;
    }
  } else if (presetId === 's3_boss_entry') {
    sim.startBossReveal(3);
    state.biomeMix = 0;
    state.jungleMix = 1;
  } else if (presetId === 's3_boss_combat') {
    sim.enterPhase2Boss(3);
    state.biomeMix = 0;
    state.jungleMix = 1;
  }
  state.invulnTimer = 9999;
  state.phaseInvulnTimer = 0;
  flushOutbox?.();
}

/**
 * Hybrid game clock & timeline controller for in-game Shadow Inspector (`F6`):
 * - Zero overhead when inactive (`recording === false`, `paused === false`).
 * - Deterministic checkpoint + 60Hz fast-forward scrubber on scene presets (`S1/S2/S3 Boss Entry`, etc.).
 * - 180-frame (3s) ring buffer for instant `Step -1f` rewind in free play.
 */
export function createDebugClock({
  state,
  kin,
  sim,
  sceneryList,
  canyonSceneryList,
  jungleSceneryList,
  boss,
  canyonBoss,
  boaBoss,
  getLoopRef,
  staticShadows = null,
  flushOutbox = () => {},
}) {
  const lists = { sceneryList, canyonSceneryList, jungleSceneryList };
  const bosses = { boss, canyonBoss, boaBoss };

  let active = false;
  let paused = false;
  let speedMul = 1;
  let activePreset = null;
  let presetTick = 0;

  const ring = new Array(RING_CAP);
  let ringHead = 0;
  let ringLen = 0;

  function clearRing() {
    ringHead = 0;
    ringLen = 0;
    ring.fill(null);
  }

  function recordFrame() {
    if (!active) return;
    if (activePreset) {
      presetTick = Math.min(activePreset.maxTicks, presetTick + 1);
      return;
    }
    const level = state.level || 1;
    const snap = {
      level,
      simTime: state.simTime,
      phaseTimer: state.phaseTimer,
      worldScrollZ: state.worldScrollZ,
      prevWorldScrollZ: state.prevWorldScrollZ,
      worldSpeed: state.worldSpeed,
      plateauY: state.plateauY,
      biomeMix: state.biomeMix,
      jungleMix: state.jungleMix,
      bossRevealT: state.bossRevealT,
      bossApproachActive: Boolean(state.bossApproachActive),
      bossApproachTargetScrollZ: state.bossApproachTargetScrollZ,
      bossRevealStartScrollZ: state.bossRevealStartScrollZ,
      timeScale: state.timeScale,
      fsmCurrent: state.fsm.current,
      fsmPrev: state.fsm.prev,
      fsmStateTime: state.fsm.stateTime,
      fsmActivePhase: state.fsm.activePhase,
      shipPos: kin.shipPos.toArray(),
      shipPrevPos: kin.shipPrevPos.toArray(),
      camPos: kin.camPos.toArray(),
      camPrevPos: kin.camPrevPos.toArray(),
      camQuat: kin.camQuat.toArray(),
      camPrevQuat: kin.camPrevQuat.toArray(),
      scenery: captureScenerySnapshot(getSceneryForLevel(level, lists)),
      bossSnap: captureBossSnapshot(getBossForLevel(level, bosses)),
    };
    ring[ringHead] = snap;
    ringHead = (ringHead + 1) % RING_CAP;
    if (ringLen < RING_CAP) ringLen++;
  }

  function applyFreeSnapshot(snap) {
    if (!snap) return;
    state.level = snap.level;
    state.simTime = snap.simTime;
    state.phaseTimer = snap.phaseTimer;
    state.worldScrollZ = snap.worldScrollZ;
    state.prevWorldScrollZ = snap.prevWorldScrollZ;
    state.worldSpeed = snap.worldSpeed;
    state.plateauY = snap.plateauY;
    state.biomeMix = snap.biomeMix;
    state.jungleMix = snap.jungleMix;
    state.bossRevealT = snap.bossRevealT;
    state.bossApproachActive = snap.bossApproachActive;
    state.bossApproachTargetScrollZ = snap.bossApproachTargetScrollZ;
    state.bossRevealStartScrollZ = snap.bossRevealStartScrollZ;
    state.timeScale = snap.timeScale;
    state.fsm.current = snap.fsmCurrent;
    state.fsm.prev = snap.fsmPrev;
    state.fsm.stateTime = snap.fsmStateTime;
    state.fsm.activePhase = snap.fsmActivePhase;
    kin.shipPos.fromArray(snap.shipPos);
    kin.shipPrevPos.fromArray(snap.shipPrevPos);
    kin.camPos.fromArray(snap.camPos);
    kin.camPrevPos.fromArray(snap.camPrevPos);
    kin.camQuat.fromArray(snap.camQuat);
    kin.camPrevQuat.fromArray(snap.camPrevQuat);
    restoreScenerySnapshot(getSceneryForLevel(snap.level, lists), snap.scenery);
    restoreBossSnapshot(getBossForLevel(snap.level, bosses), snap.bossSnap);
    staticShadows?.invalidate?.();
    getLoopRef?.()?.renderCurrentFrame?.();
  }

  function setPaused(next) {
    paused = Boolean(next);
    state.debugClockPaused = paused;
    if (!paused) getLoopRef?.()?.flushResumeClock?.();
    return paused;
  }

  function setSpeed(mul) {
    const v = Number(mul);
    speedMul = Number.isFinite(v) ? clamp(v, 0.05, 4) : 1;
    state.debugSpeedMul = speedMul;
    return speedMul;
  }

  function setActive(next) {
    active = Boolean(next);
    if (!active) {
      setPaused(false);
      setSpeed(1);
      if (activePreset) clearDeterministicRng(state);
      activePreset = null;
      presetTick = 0;
      clearRing();
    }
    return active;
  }

  function loadPreset(presetId, { startPaused = true, initialTick = 0 } = {}) {
    const preset = DEBUG_SCENE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return false;
    active = true;
    activePreset = preset;
    presetTick = 0;
    clearRing();
    setPaused(startPaused);
    runScenePreset(preset.id, { state, sim, jungleSceneryList, flushOutbox });
    staticShadows?.resetState?.();
    staticShadows?.invalidate?.();
    const target = clamp(initialTick | 0, 0, preset.maxTicks);
    if (target > 0) {
      getLoopRef?.()?.stepDeterministicFrame?.(target, true, true);
      presetTick = target;
    } else {
      getLoopRef?.()?.renderCurrentFrame?.();
    }
    return true;
  }

  function seekToTick(targetTick) {
    if (!activePreset) return false;
    const clamped = clamp(targetTick | 0, 0, activePreset.maxTicks);
    if (clamped === presetTick) {
      getLoopRef?.()?.renderCurrentFrame?.();
      return true;
    }
    const loop = getLoopRef?.();
    if (clamped > presetTick) {
      const delta = clamped - presetTick;
      loop?.stepDeterministicFrame?.(delta, true, true);
      presetTick = clamped;
      return true;
    }
    runScenePreset(activePreset.id, { state, sim, jungleSceneryList, flushOutbox });
    staticShadows?.resetState?.();
    staticShadows?.invalidate?.();
    presetTick = 0;
    if (clamped > 0) {
      loop?.stepDeterministicFrame?.(clamped, true, true);
      presetTick = clamped;
    } else {
      loop?.renderCurrentFrame?.();
    }
    return true;
  }

  function stepForward(ticks = 1) {
    const n = Math.max(1, ticks | 0);
    setPaused(true);
    if (activePreset) return seekToTick(presetTick + n);
    getLoopRef?.()?.stepDeterministicFrame?.(n, true, true);
    return true;
  }

  function stepBackward(ticks = 1) {
    const n = Math.max(1, ticks | 0);
    setPaused(true);
    if (activePreset) return seekToTick(presetTick - n);
    if (ringLen === 0) return false;
    const popCount = Math.min(n, ringLen);
    let snap = null;
    for (let i = 0; i < popCount; i++) {
      ringHead = (ringHead - 1 + RING_CAP) % RING_CAP;
      snap = ring[ringHead];
      ring[ringHead] = null;
      ringLen--;
    }
    applyFreeSnapshot(snap);
    return Boolean(snap);
  }

  return {
    setActive,
    setPaused,
    togglePause: () => setPaused(!paused),
    setSpeed,
    loadPreset,
    seekToTick,
    stepForward,
    stepBackward,
    recordFrame,
    clearPreset: () => {
      activePreset = null;
      presetTick = 0;
    },
    getStatus: () => ({
      active,
      paused,
      speedMul,
      presetId: activePreset?.id || null,
      presetLabel: activePreset?.label || 'Live Play',
      tick: activePreset ? presetTick : ringLen,
      maxTicks: activePreset ? activePreset.maxTicks : RING_CAP,
      ringLen,
      fsm: state.fsm?.current || '',
      simTime: state.simTime || 0,
      bossRevealT: state.bossRevealT ?? 1,
    }),
  };
}
