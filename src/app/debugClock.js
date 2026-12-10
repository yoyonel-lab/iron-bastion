import { clamp } from '../core/math.js';
import { installDeterministicRng, clearDeterministicRng } from '../core/rng.js';
import { captureCameraSnapshot, restoreCameraSnapshot } from '../gameplay/cameraDirector.js';

export const DEBUG_CLOCK_SPEEDS = Object.freeze([0.1, 0.25, 0.5, 1, 2]);
const RING_CAP = 180;
const PRESET_SEED = 0x5a0d0001;

export const DEBUG_SCENE_PRESETS = Object.freeze(
  (
    's1_corridor|S1 Corridor,s1_boss_entry|S1 Boss Entry,s2_corridor|S2 Canyon,s2_boss_entry|S2 Boss Entry,' +
    's2_boss_combat|S2 Boss Combat,s3_waterfall|S3 Waterfall,s3_boss_entry|S3 Boss Entry,s3_boss_combat|S3 Boss Combat'
  )
    .split(',')
    .map((s) => {
      const [id, label] = s.split('|');
      return { id, label, maxTicks: 360 };
    })
);

const SNAP_STATE_KEYS = (
  'level simTime phaseTimer worldScrollZ prevWorldScrollZ worldSpeed plateauY ' +
  'biomeMix jungleMix bossRevealT bossApproachTargetScrollZ bossRevealStartScrollZ timeScale'
).split(' ');
const SNAP_FSM_KEYS = ['current', 'prev', 'stateTime', 'activePhase'];

const getSceneryForLevel = (lvl, l) =>
  (lvl === 3 ? l.jungleSceneryList : lvl === 2 ? l.canyonSceneryList : l.sceneryList) || [];
const getBossForLevel = (lvl, b) => (lvl === 3 ? b.boaBoss : lvl === 2 ? b.canyonBoss : b.boss) || null;

function captureScenerySnapshot(list) {
  const n = list.length;
  const [pos, flags] = [new Float32Array(n * 6), new Uint8Array(n * 2)];
  for (let i = 0; i < n; i++) {
    const s = list[i];
    if (s?.currPos) pos.set([s.currPos.x, s.currPos.y, s.currPos.z], i * 6);
    if (s?.prevPos) pos.set([s.prevPos.x, s.prevPos.y, s.prevPos.z], i * 6 + 3);
    flags[i * 2] = s?.mesh?.visible ? 1 : 0;
    flags[i * 2 + 1] = s?.approachCleared ? 1 : 0;
  }
  const bd = list.bossBackdrop;
  const backdrop = bd
    ? { vis: Boolean(bd.visible), z: bd.position.z, currZ: bd.userData?.currZ, prevZ: bd.userData?.prevZ }
    : null;
  return { n, pos, flags, backdrop };
}

function restoreScenerySnapshot(list, snap) {
  const n = Math.min(list.length, snap.n);
  for (let i = 0; i < n; i++) {
    const s = list[i];
    if (!s) continue;
    const k = i * 6;
    s.currPos?.set(snap.pos[k], snap.pos[k + 1], snap.pos[k + 2]);
    s.prevPos?.set(snap.pos[k + 3], snap.pos[k + 4], snap.pos[k + 5]);
    s.mesh?.position?.set(snap.pos[k], snap.pos[k + 1], snap.pos[k + 2]);
    if (s.mesh) s.mesh.visible = snap.flags[i * 2] === 1;
    s.approachCleared = snap.flags[i * 2 + 1] === 1;
  }
  if (snap.backdrop && list.bossBackdrop) {
    const bd = list.bossBackdrop;
    bd.visible = snap.backdrop.vis;
    bd.position.z = snap.backdrop.z;
    if (bd.userData) Object.assign(bd.userData, { currZ: snap.backdrop.currZ, prevZ: snap.backdrop.prevZ });
  }
  list.syncInstances?.();
}

function captureBossSnapshot(b) {
  if (!b?.root) return null;
  const segs = b.spineSegments || [];
  const [spinePos, spineQuat] = [new Float32Array(segs.length * 3), new Float32Array(segs.length * 4)];
  for (let i = 0; i < segs.length; i++) {
    const g = segs[i].group;
    spinePos.set([g.position.x, g.position.y, g.position.z], i * 3);
    spineQuat.set([g.quaternion.x, g.quaternion.y, g.quaternion.z, g.quaternion.w], i * 4);
  }
  const h = b.carrierHull;
  return Object.assign(
    { vis: Boolean(b.root.visible), rootPos: b.root.position.toArray(), rootScale: b.root.scale.x },
    { currRootZ: b.currRootZ, prevRootZ: b.prevRootZ, spinePos, spineQuat },
    { hullPos: h ? h.position.toArray() : null, hullRot: h ? [h.rotation.x, h.rotation.y, h.rotation.z] : null },
    {
      headPos: b.headGroup ? b.headGroup.position.toArray() : null,
      headQuat: b.headGroup ? b.headGroup.quaternion.toArray() : null,
    }
  );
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
  if (b.headGroup && snap.headPos)
    (b.headGroup.position.fromArray(snap.headPos), b.headGroup.quaternion.fromArray(snap.headQuat));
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

const PRESET_RUNNERS = {
  s1_corridor: (sim) => sim.startMission({ startLevel: 1, jumpToBoss: false }),
  s1_boss_entry: (sim) => sim.startBossReveal(1),
  s2_corridor: (sim, st) => (sim.enterLevel2(), (st.biomeMix = 1), (st.jungleMix = 0)),
  s2_boss_entry: (sim, st) => (sim.startBossReveal(2), (st.biomeMix = 1), (st.jungleMix = 0)),
  s2_boss_combat: (sim, st) => (sim.enterPhase2Boss(2), (st.biomeMix = 1), (st.jungleMix = 0)),
  s3_waterfall: (sim, st, j) => {
    sim.enterLevel3();
    st.biomeMix = 0;
    st.jungleMix = 1;
    const wf = j?.waterfallRig;
    if (wf) wf.currPos.z = wf.prevPos.z = wf.mesh.position.z = -340;
  },
  s3_boss_entry: (sim, st) => (sim.startBossReveal(3), (st.biomeMix = 0), (st.jungleMix = 1)),
  s3_boss_combat: (sim, st) => (sim.enterPhase2Boss(3), (st.biomeMix = 0), (st.jungleMix = 1)),
};

function runScenePreset(presetId, { state, sim, jungleSceneryList, flushOutbox }) {
  installDeterministicRng(state, PRESET_SEED);
  state.invulnTimer = 9999;
  PRESET_RUNNERS[presetId]?.(sim, state, jungleSceneryList);
  state.invulnTimer = 9999;
  state.phaseInvulnTimer = 0;
  flushOutbox?.();
}

export function createDebugClock(cfg) {
  const { state, kin, sim, sceneryList, canyonSceneryList, jungleSceneryList, boss, canyonBoss, boaBoss } = cfg;
  const { getLoopRef, staticShadows = null, onTimelineSeek = null, onAudioSpeedChange = null } = cfg;
  const { onAudioPauseChange = null, onAudioResync = null, flushOutbox = () => {} } = cfg;
  const [lists, bosses] = [
    { sceneryList, canyonSceneryList, jungleSceneryList },
    { boss, canyonBoss, boaBoss },
  ];

  const ring = new Array(RING_CAP);
  let [active, paused, speedMul, activePreset, presetTick, ringHead, ringLen] = [false, false, 1, null, 0, 0, 0];
  const clearRing = () => ((ringHead = ringLen = 0), ring.fill(null));

  function recordFrame() {
    if (!active) return;
    if (activePreset) return void (presetTick = Math.min(activePreset.maxTicks, presetTick + 1));
    const level = state.level || 1;
    const snap = Object.assign(
      {
        level,
        bossApproachActive: Boolean(state.bossApproachActive),
        fsm: SNAP_FSM_KEYS.map((k) => state.fsm[k]),
      },
      {
        shipPos: kin.shipPos.toArray(),
        shipPrevPos: kin.shipPrevPos.toArray(),
        camSnap: captureCameraSnapshot(kin),
      },
      {
        scenery: captureScenerySnapshot(getSceneryForLevel(level, lists)),
        bossSnap: captureBossSnapshot(getBossForLevel(level, bosses)),
      }
    );
    for (const k of SNAP_STATE_KEYS) snap[k] = state[k];
    ring[ringHead] = snap;
    ringHead = (ringHead + 1) % RING_CAP;
    if (ringLen < RING_CAP) ringLen++;
  }

  function applyFreeSnapshot(snap) {
    if (!snap) return;
    for (const k of SNAP_STATE_KEYS) state[k] = snap[k];
    state.bossApproachActive = snap.bossApproachActive;
    SNAP_FSM_KEYS.forEach((k, i) => (state.fsm[k] = snap.fsm[i]));
    kin.shipPos.fromArray(snap.shipPos);
    kin.shipPrevPos.fromArray(snap.shipPrevPos);
    restoreCameraSnapshot(kin, snap.camSnap);
    restoreScenerySnapshot(getSceneryForLevel(snap.level, lists), snap.scenery);
    restoreBossSnapshot(getBossForLevel(snap.level, bosses), snap.bossSnap);
    staticShadows?.invalidate?.();
    onAudioResync?.(state.simTime);
    onTimelineSeek?.();
    getLoopRef?.()?.renderCurrentFrame?.();
  }

  function setPaused(next) {
    paused = Boolean(next);
    state.debugClockPaused = paused;
    onAudioPauseChange?.(paused);
    if (!paused) getLoopRef?.()?.flushResumeClock?.();
    return paused;
  }

  function setSpeed(mul) {
    const v = Number(mul);
    speedMul = Number.isFinite(v) ? clamp(v, 0.05, 4) : 1;
    state.debugSpeedMul = speedMul;
    onAudioSpeedChange?.(speedMul);
    return speedMul;
  }

  function resetPresetAndStep(presetId, targetTick) {
    runScenePreset(presetId, { state, sim, jungleSceneryList, flushOutbox });
    staticShadows?.resetState?.();
    staticShadows?.invalidate?.();
    onTimelineSeek?.();
    presetTick = 0;
    const loop = getLoopRef?.();
    if (targetTick > 0) (loop?.stepDeterministicFrame?.(targetTick, true, true), (presetTick = targetTick));
    else loop?.renderCurrentFrame?.();
  }

  function loadPreset(presetId, { startPaused = true, initialTick = 0 } = {}) {
    const preset = DEBUG_SCENE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return false;
    active = true;
    activePreset = preset;
    clearRing();
    setPaused(startPaused);
    resetPresetAndStep(preset.id, clamp(initialTick | 0, 0, preset.maxTicks));
    return true;
  }

  function seekToTick(targetTick) {
    if (!activePreset) return false;
    const clamped = clamp(targetTick | 0, 0, activePreset.maxTicks);
    const loop = getLoopRef?.();
    if (clamped === presetTick) return (loop?.renderCurrentFrame?.(), true);
    if (clamped > presetTick)
      return (loop?.stepDeterministicFrame?.(clamped - presetTick, true, true), (presetTick = clamped), true);
    resetPresetAndStep(activePreset.id, clamped);
    return true;
  }

  function stepBackward(ticks = 1) {
    const n = Math.max(1, ticks | 0);
    setPaused(true);
    if (activePreset) return seekToTick(presetTick - n);
    if (!ringLen) return false;
    let snap = null;
    for (let i = 0, c = Math.min(n, ringLen); i < c; i++) {
      ringHead = (ringHead - 1 + RING_CAP) % RING_CAP;
      snap = ring[ringHead];
      ring[ringHead] = null;
      ringLen--;
    }
    applyFreeSnapshot(snap);
    return Boolean(snap);
  }

  return {
    setActive: (next) => {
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
    },
    setPaused,
    togglePause: () => setPaused(!paused),
    setSpeed,
    loadPreset,
    seekToTick,
    stepForward: (ticks = 1) => {
      const n = Math.max(1, ticks | 0);
      setPaused(true);
      return activePreset
        ? seekToTick(presetTick + n)
        : (getLoopRef?.()?.stepDeterministicFrame?.(n, true, true), true);
    },
    stepBackward,
    recordFrame,
    clearPreset: () => ((activePreset = null), (presetTick = 0)),
    getStatus: () =>
      Object.assign(
        {
          active,
          paused,
          speedMul,
          presetId: activePreset?.id || null,
          presetLabel: activePreset?.label || 'Live Play',
        },
        {
          tick: activePreset ? presetTick : ringLen,
          maxTicks: activePreset ? activePreset.maxTicks : RING_CAP,
          ringLen,
        },
        { fsm: state.fsm?.current || '', simTime: state.simTime || 0, bossRevealT: state.bossRevealT ?? 1 }
      ),
  };
}
