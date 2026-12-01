import { createReplayPlayer } from '../core/replay.js';
import { installDeterministicRng } from '../core/rng.js';
import { resolveBankInput, resolveSteerInput } from '../input/steer.js';

export const GT_FLAG = Object.freeze({
  FIRE: 1,
  LOCK: 2,
  ROLL_L: 4,
  ROLL_R: 8,
  BOMB: 16,
  AUTO_FIRE: 32,
  SKIP_TRANSITION: 64,
});

function resolveActiveBoss(state, boss, canyonBoss, boaBoss) {
  if (state.level === 3) return boaBoss || null;
  if (state.level === 2) return canyonBoss || null;
  return boss || null;
}

function resolveActiveScenery(state, sceneryList, canyonSceneryList, jungleSceneryList) {
  if (state.level === 3) return jungleSceneryList || [];
  if (state.level === 2) return canyonSceneryList || [];
  return sceneryList || [];
}

function computePoolPosSum(pool) {
  let sum = 0;
  for (let i = 0; i < pool.activeCount; i++) {
    const s = pool.slots[pool.activeIndices[i]];
    const p = s.currPos || s.group?.position;
    if (p) sum += p.x * 1.13 + p.y * 2.27 + p.z * 3.41;
  }
  return sum;
}

function computeBossTotalHp(b) {
  if (!b?.root?.visible) return 0;
  let hp = b.coreHp || 0;
  for (let i = 0; i < (b.shieldGens?.length || 0); i++) {
    if (b.shieldGens[i].alive) hp += b.shieldGens[i].hp;
  }
  for (let i = 0; i < (b.barbettes?.length || 0); i++) {
    if (b.barbettes[i].alive) hp += b.barbettes[i].hp;
  }
  return hp;
}

function countActiveEnemies(arenas) {
  let n = 0;
  for (let pi = 0; pi < arenas.enemyPoolList.length; pi++) n += arenas.enemyPoolList[pi].activeCount;
  return n;
}

function snapshotBossDetailed(b) {
  if (!b?.root) return null;
  const gens = (b.shieldGens || []).map((g) => ({ alive: Boolean(g.alive), hp: g.hp }));
  const barbettes = (b.barbettes || []).map((bar) => ({
    alive: Boolean(bar.alive),
    hp: bar.hp,
    cd: bar.fireCooldown,
  }));
  const spine = (b.spineSegments || []).map((seg) => {
    const g = seg.group;
    return [
      g.position.x,
      g.position.y,
      g.position.z,
      g.quaternion.x,
      g.quaternion.y,
      g.quaternion.z,
      g.quaternion.w,
    ];
  });
  return {
    visible: Boolean(b.root.visible),
    rootPos: [b.root.position.x, b.root.position.y, b.root.position.z],
    rootScale: b.root.scale.x,
    subPhase: b.subPhase || null,
    coreHp: b.coreHp ?? 0,
    hullPos: b.carrierHull ? [b.carrierHull.position.x, b.carrierHull.position.y, b.carrierHull.position.z] : null,
    hullRot: b.carrierHull ? [b.carrierHull.rotation.x, b.carrierHull.rotation.y, b.carrierHull.rotation.z] : null,
    beamState: b.beamState || null,
    beamTimer: b.beamTimer ?? 0,
    atkState: b.atkState || null,
    atkTimer: b.atkTimer ?? 0,
    gens,
    barbettes,
    boaHead: b.headGroup
      ? {
          pos: [b.headGroup.position.x, b.headGroup.position.y, b.headGroup.position.z],
          quat: [
            b.headGroup.quaternion.x,
            b.headGroup.quaternion.y,
            b.headGroup.quaternion.z,
            b.headGroup.quaternion.w,
          ],
          jaws: [b.lowerJaw?.rotation?.x ?? 0, b.upperJaw?.rotation?.x ?? 0],
        }
      : null,
    boaSpine: spine.length > 0 ? spine : null,
  };
}

function snapshotEnemiesDetailed(arenas) {
  const list = [];
  for (let pi = 0; pi < arenas.enemyPoolList.length; pi++) {
    const pool = arenas.enemyPoolList[pi];
    for (let i = 0; i < pool.activeCount; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      list.push({
        kind: e.kind,
        poolIdx: e.poolIdx,
        genId: e.genId,
        pos: [e.currPos.x, e.currPos.y, e.currPos.z],
        quat: [e.currQuat.x, e.currQuat.y, e.currQuat.z, e.currQuat.w],
        hp: e.hp,
        dying: Boolean(e.dying),
        fireTimer: e.fireTimer,
      });
    }
  }
  return list;
}

function snapshotScenerySummary(list) {
  let posSum = 0;
  let visibleCount = 0;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s.mesh?.visible) visibleCount++;
    posSum += s.currPos.x * 0.7 + s.currPos.y * 1.3 + s.currPos.z * 2.1;
  }
  const wf = list.waterfallRig;
  const bd = list.bossBackdrop;
  return {
    count: list.length,
    visibleCount,
    posSum,
    waterfallZ: wf ? wf.currPos.z : null,
    backdropZ: bd ? bd.position.z : null,
    backdropVis: bd ? Boolean(bd.visible) : false,
  };
}

function estimateOptionBBinaryBytes(counts) {
  const coreAndKin = 880;
  const bossBytes = 144 + counts.bossGens * 20 + counts.bossBarbettes * 36 + counts.bossSpine * 28 + 120;
  const sceneryBytes = counts.scenery * 44 + 32;
  const entitiesBytes =
    counts.enemies * 168 + counts.proj * 72 + counts.rings * 44 + counts.fb * 256 + counts.debris * 116;
  const vfxAndAudioBytes = counts.mist * 60 + counts.splash * 52 + 80 + 96 + 48 + 250 + 400;
  return coreAndKin + bossBytes + sceneryBytes + entitiesBytes + vfxAndAudioBytes;
}

/**
 * Phase 0 Ground Truth 60Hz Recorder, Replayer, Exact State Oracle, and Option B Sizer.
 * Isolated experimental harness: zero overhead when inactive.
 */
export function createGroundTruthRecorder({
  state,
  kin,
  keys,
  sim,
  rawStartMission,
  boss,
  canyonBoss,
  boaBoss,
  arenas,
  sceneryList,
  canyonSceneryList,
  jungleSceneryList,
  sound,
  waterVfx,
  getLoopRef,
  flushOutbox = () => {},
}) {
  let mode = 'idle'; // 'idle' | 'record' | 'replay'
  let tick = 0;
  let totalTargetTicks = 0;
  let seed = 1437;
  let startLevel = 1;
  let debrisBudgetMode = 'desktop';
  let fixedVisualStep = true;
  let oracleStride = 30;
  let pauseAtTicks = new Set();
  let fullDumpTicks = new Set();
  let pendingPauseTick = null;
  let driver = null;
  let prevLock = false;

  const pendingPulses = { rollL: false, rollR: false, bomb: false, skip: false };
  const inputFrames = [];
  const tickSeries = [];
  const detailedOracles = [];
  const fullDumps = [];
  let lastFsm = null;
  const perf = { ticksMeasured: 0, totalCaptureMs: 0, maxCaptureMs: 0 };

  function resetBuffers() {
    tick = 0;
    pendingPauseTick = null;
    prevLock = false;
    pendingPulses.rollL = false;
    pendingPulses.rollR = false;
    pendingPulses.bomb = false;
    pendingPulses.skip = false;
    inputFrames.length = 0;
    tickSeries.length = 0;
    detailedOracles.length = 0;
    fullDumps.length = 0;
    lastFsm = null;
    perf.ticksMeasured = 0;
    perf.totalCaptureMs = 0;
    perf.maxCaptureMs = 0;
  }

  function buildCompactTickVector(t) {
    const activeBoss = resolveActiveBoss(state, boss, canyonBoss, boaBoss);
    const bgm = sound?.getBgmState?.() || { trackKey: null, songTimeSec: 0 };
    return [
      t,
      state.simTime,
      state.level,
      state.phase,
      state.fsm?.current || '',
      kin.shipPos.x,
      kin.shipPos.y,
      kin.shipPos.z,
      kin.shipVel.x,
      kin.shipVel.y,
      kin.bank,
      kin.rollAngle,
      state.shield,
      state.boost,
      state.score,
      kin.camPos.x,
      kin.camPos.y,
      kin.camPos.z,
      kin.camQuat.x,
      kin.camQuat.y,
      kin.camQuat.z,
      kin.camQuat.w,
      kin.focal,
      computeBossTotalHp(activeBoss),
      countActiveEnemies(arenas),
      arenas.projectilePool.activeCount,
      state.worldScrollZ,
      bgm.trackKey || '',
      bgm.songTimeSec || 0,
    ];
  }

  function captureDetailedOracle(t) {
    const activeBoss = resolveActiveBoss(state, boss, canyonBoss, boaBoss);
    const activeScenery = resolveActiveScenery(state, sceneryList, canyonSceneryList, jungleSceneryList);
    const shipParts = {};
    if (state.shipDamage?.parts) {
      for (const [id, p] of Object.entries(state.shipDamage.parts)) {
        shipParts[id] = { hp: p.hp, detached: Boolean(p.detached) };
      }
    }
    const wStats = waterVfx?.getStats?.() || null;
    return {
      tick: t,
      simTime: state.simTime,
      level: state.level,
      phase: state.phase,
      fsm: state.fsm?.current || null,
      fsmStateTime: state.fsm?.stateTime ?? 0,
      phaseTimer: state.phaseTimer,
      worldScrollZ: state.worldScrollZ,
      worldSpeed: state.worldSpeed,
      plateauY: state.plateauY,
      biomeMix: state.biomeMix,
      jungleMix: state.jungleMix,
      player: {
        pos: [kin.shipPos.x, kin.shipPos.y, kin.shipPos.z],
        vel: [kin.shipVel.x, kin.shipVel.y, kin.shipVel.z],
        pitch: kin.pitch,
        yaw: kin.yaw,
        bank: kin.bank,
        rollAngle: kin.rollAngle,
        attQuat: [kin.currAttitudeQuat.x, kin.currAttitudeQuat.y, kin.currAttitudeQuat.z, kin.currAttitudeQuat.w],
        rollQuat: [kin.currRollQuat.x, kin.currRollQuat.y, kin.currRollQuat.z, kin.currRollQuat.w],
        shield: state.shield,
        boost: state.boost,
        bombs: state.bombs,
        weaponTier: state.weaponTier,
        score: state.score,
        parts: shipParts,
        runStats: { ...(state.runStats || {}) },
      },
      camera: {
        pos: [kin.camPos.x, kin.camPos.y, kin.camPos.z],
        quat: [kin.camQuat.x, kin.camQuat.y, kin.camQuat.z, kin.camQuat.w],
        lookPos: [kin.lookPos.x, kin.lookPos.y, kin.lookPos.z],
        focal: kin.focal,
        shake: [kin.camShake.x, kin.camShake.y, kin.camShake.z],
      },
      boss: snapshotBossDetailed(activeBoss),
      enemies: snapshotEnemiesDetailed(arenas),
      pools: {
        proj: arenas.projectilePool.activeCount,
        projSum: computePoolPosSum(arenas.projectilePool),
        rings: arenas.ringPools.standard.activeCount + arenas.ringPools.upgrade.activeCount,
        fb: arenas.fireballPool.activeCount,
        fbSum: computePoolPosSum(arenas.fireballPool),
        debris: arenas.debrisPool.activeCount,
        debrisSum: computePoolPosSum(arenas.debrisPool),
        mist: wStats?.mistActive ?? 0,
        splash: wStats?.splashActive ?? 0,
      },
      scenery: snapshotScenerySummary(activeScenery),
      bgm: sound?.getBgmState?.() || null,
    };
  }

  function captureOptionBFullDump(t) {
    const activeScenery = resolveActiveScenery(state, sceneryList, canyonSceneryList, jungleSceneryList);
    const activeBoss = resolveActiveBoss(state, boss, canyonBoss, boaBoss);
    const oracle = captureDetailedOracle(t);
    const sceneryFull = activeScenery.map((s) => [
      s.currPos.x,
      s.currPos.y,
      s.currPos.z,
      s.prevPos.x,
      s.prevPos.y,
      s.prevPos.z,
      s.mesh?.visible ? 1 : 0,
      s.approachCleared ? 1 : 0,
      s.physActive ? 1 : 0,
      s.physVelX || 0,
      s.physTiltX || 0,
      s.physTiltZ || 0,
    ]);
    const projFull = [];
    for (let i = 0; i < arenas.projectilePool.activeCount; i++) {
      const p = arenas.projectilePool.slots[arenas.projectilePool.activeIndices[i]];
      projFull.push([
        p.poolIdx,
        p.currPos.x,
        p.currPos.y,
        p.currPos.z,
        p.vel.x,
        p.vel.y,
        p.vel.z,
        p.damage,
        p.life,
        p.fromPlayer ? 1 : 0,
      ]);
    }
    const fbFull = [];
    for (let i = 0; i < arenas.fireballPool.activeCount; i++) {
      const f = arenas.fireballPool.slots[arenas.fireballPool.activeIndices[i]];
      fbFull.push([
        f.group.position.x,
        f.group.position.y,
        f.group.position.z,
        f.scale,
        f.age,
        f.life,
        f.puffCount,
      ]);
    }
    const debrisFull = [];
    for (let i = 0; i < arenas.debrisPool.activeCount; i++) {
      const d = arenas.debrisPool.slots[arenas.debrisPool.activeIndices[i]];
      debrisFull.push([d.partId, d.currPos.x, d.currPos.y, d.currPos.z, d.vel.x, d.vel.y, d.vel.z, d.age, d.life]);
    }
    const payload = { oracle, sceneryFull, projFull, fbFull, debrisFull };
    const jsonBytes = JSON.stringify(payload).length;
    const counts = {
      scenery: activeScenery.length,
      enemies: oracle.enemies.length,
      proj: projFull.length,
      rings: oracle.pools.rings,
      fb: fbFull.length,
      debris: debrisFull.length,
      mist: oracle.pools.mist,
      splash: oracle.pools.splash,
      bossGens: activeBoss?.shieldGens?.length || 0,
      bossBarbettes: activeBoss?.barbettes?.length || 0,
      bossSpine: activeBoss?.spineSegments?.length || 0,
    };
    return {
      tick: t,
      level: state.level,
      phase: state.phase,
      fsm: state.fsm?.current || null,
      jsonBytes,
      binaryBytes: estimateOptionBBinaryBytes(counts),
      counts,
    };
  }

  function buildInputFlags(rollDir, bombPulse) {
    let flags = 0;
    if (state.fireHeld) flags |= GT_FLAG.FIRE;
    if (state.rmbHeld) flags |= GT_FLAG.LOCK;
    if (state.autoFire) flags |= GT_FLAG.AUTO_FIRE;
    if (rollDir > 0 || pendingPulses.rollL) flags |= GT_FLAG.ROLL_L;
    if (rollDir < 0 || pendingPulses.rollR) flags |= GT_FLAG.ROLL_R;
    if (bombPulse || pendingPulses.bomb) flags |= GT_FLAG.BOMB;
    if (pendingPulses.skip) flags |= GT_FLAG.SKIP_TRANSITION;
    pendingPulses.rollL = false;
    pendingPulses.rollR = false;
    pendingPulses.bomb = false;
    pendingPulses.skip = false;
    return flags;
  }

  function stepDriverTick() {
    if (!driver) return { rollDir: 0, bombPulse: false };
    const beforeRoll = state.rollTimer;
    const beforeBombs = state.bombs;
    const keep = driver.applyTick(keys, state, sim);
    const rollDir = state.rollTimer > 0 && beforeRoll <= 0 ? (state.rollDir >= 0 ? 1 : -1) : 0;
    const bombPulse = state.bombs < beforeBombs;
    if (!keep && totalTargetTicks === 0) totalTargetTicks = tick + 1;
    return { rollDir, bombPulse };
  }

  function recordCanonicalInputFrame() {
    const t0 = performance.now();
    const { rollDir, bombPulse } = stepDriverTick();
    const steer = resolveSteerInput(keys, state);
    const bank = resolveBankInput(keys, state);
    const boost = keys.has('Space') ? 1 : state.padBoost || 0;
    const brake = keys.has('KeyC') ? 1 : state.padBrake || 0;
    const flags = buildInputFlags(rollDir, bombPulse);
    inputFrames.push([steer.x, steer.y, bank, boost, brake, flags]);
    const dtMs = performance.now() - t0;
    perf.ticksMeasured++;
    perf.totalCaptureMs += dtMs;
    if (dtMs > perf.maxCaptureMs) perf.maxCaptureMs = dtMs;
  }

  function applyRecordedInputFrame() {
    if (tick >= inputFrames.length) {
      stop();
      return;
    }
    const [sx, sy, bank, boost, brake, flags] = inputFrames[tick];
    if (keys?.size > 0) keys.clear();
    state.touchX = 0;
    state.touchY = 0;
    state.touchBank = 0;
    state.mouseAim = false;
    state.padX = sx;
    state.padY = sy;
    state.padBank = bank;
    state.padBoost = boost;
    state.padBrake = brake;
    state.autoFire = Boolean(flags & GT_FLAG.AUTO_FIRE);
    const fireOn = Boolean(flags & GT_FLAG.FIRE);
    state.fireHeld = fireOn;
    if (!fireOn) state.fireHoldTime = 0;

    const lockNow = Boolean(flags & GT_FLAG.LOCK);
    if (lockNow && !prevLock) {
      state.rmbHeld = true;
      state.rmbHoldTime = 0;
    } else if (!lockNow && prevLock) {
      sim.releaseHomingLock();
    }
    prevLock = lockNow;
    if (flags & GT_FLAG.ROLL_L) sim.triggerBarrelRoll(1);
    else if (flags & GT_FLAG.ROLL_R) sim.triggerBarrelRoll(-1);
    if (flags & GT_FLAG.BOMB) sim.triggerNovaBomb();
    if (flags & GT_FLAG.SKIP_TRANSITION) sim.skipTransition?.();
  }

  function onBeforeStep() {
    if (mode === 'record') recordCanonicalInputFrame();
    else if (mode === 'replay') applyRecordedInputFrame();
  }

  function onAfterStep() {
    if (mode === 'idle') return;
    const t = tick;
    tickSeries.push(buildCompactTickVector(t));
    const fsmNow = state.fsm?.current || null;
    const isTransition = fsmNow !== lastFsm;
    lastFsm = fsmNow;
    if (isTransition || pauseAtTicks.has(t) || (oracleStride > 0 && t % oracleStride === 0)) {
      detailedOracles.push(captureDetailedOracle(t));
    }
    if (fullDumpTicks.has(t)) fullDumps.push(captureOptionBFullDump(t));

    tick++;
    if (pauseAtTicks.has(t)) {
      pendingPauseTick = t;
      state.debugClockPaused = true;
    }
    if (totalTargetTicks > 0 && tick >= totalTargetTicks) {
      state.debugClockPaused = true;
      if (mode === 'record') mode = 'record_done';
      else if (mode === 'replay') mode = 'replay_done';
    }
  }

  function bindLoopHooks() {
    const loop = getLoopRef?.();
    loop?.setBeforePhysicsStep?.(onBeforeStep);
    loop?.setAfterPhysicsTick?.(onAfterStep);
  }

  function unbindLoopHooks() {
    const loop = getLoopRef?.();
    loop?.setBeforePhysicsStep?.(null);
    loop?.setAfterPhysicsTick?.(null);
  }

  function startRecording(opts = {}) {
    resetBuffers();
    mode = 'record';
    seed = opts.seed ?? opts.driveFromReplayData?.seed ?? 1437;
    startLevel = opts.startLevel ?? opts.driveFromReplayData?.startLevel ?? 1;
    debrisBudgetMode = opts.debrisBudgetMode ?? 'desktop';
    fixedVisualStep = opts.fixedVisualStep ?? true;
    oracleStride = opts.oracleStride ?? 60;
    pauseAtTicks = new Set(opts.pauseAtTicks || []);
    fullDumpTicks = new Set(opts.fullDumpTicks || []);
    driver = opts.driveFromReplayData ? createReplayPlayer(opts.driveFromReplayData) : null;
    totalTargetTicks = opts.totalTicks ?? opts.driveFromReplayData?.totalTicks ?? 0;

    state.attractMode = false;
    state.debrisBudgetMode = debrisBudgetMode;
    state.fixedVisualStep = fixedVisualStep;
    state.debugClockPaused = false;
    installDeterministicRng(state, seed);
    rawStartMission({ startLevel });
    state.autoFire = false;
    flushOutbox();
    bindLoopHooks();
    return { ok: true, mode, seed, startLevel, totalTargetTicks, debrisBudgetMode, fixedVisualStep };
  }

  function startReplay(tape, opts = {}) {
    resetBuffers();
    mode = 'replay';
    seed = tape.seed ?? 1437;
    startLevel = tape.startLevel ?? 1;
    debrisBudgetMode = opts.debrisBudgetMode ?? tape.debrisBudgetMode ?? 'desktop';
    fixedVisualStep = opts.fixedVisualStep ?? tape.fixedVisualStep ?? true;
    oracleStride = opts.oracleStride ?? 60;
    pauseAtTicks = new Set(opts.pauseAtTicks || []);
    fullDumpTicks = new Set(opts.fullDumpTicks || []);
    driver = null;
    for (let i = 0; i < tape.frames.length; i++) inputFrames.push(tape.frames[i]);
    totalTargetTicks = opts.totalTicks ?? tape.frames.length;

    state.attractMode = false;
    state.debrisBudgetMode = debrisBudgetMode;
    state.fixedVisualStep = fixedVisualStep;
    state.debugClockPaused = false;
    installDeterministicRng(state, seed);
    rawStartMission({ startLevel });
    state.autoFire = false;
    flushOutbox();
    bindLoopHooks();
    return { ok: true, mode, seed, startLevel, totalTargetTicks, debrisBudgetMode, fixedVisualStep };
  }

  function resumeFromPause() {
    pendingPauseTick = null;
    state.debugClockPaused = false;
    getLoopRef?.()?.flushResumeClock?.();
  }

  function stop() {
    mode = 'idle';
    driver = null;
    pendingPauseTick = null;
    state.debugClockPaused = false;
    state.fixedVisualStep = false;
    state.debrisBudgetMode = null;
    unbindLoopHooks();
  }

  function exportTape() {
    return {
      schema: 'iron-bastion.ground-truth.v0',
      seed,
      startLevel,
      debrisBudgetMode,
      fixedVisualStep,
      totalTicks: inputFrames.length,
      frames: inputFrames,
    };
  }

  function getStatus() {
    const mem = globalThis.performance?.memory;
    return {
      mode,
      tick,
      totalTargetTicks,
      pendingPauseTick,
      fsm: state.fsm?.current || null,
      level: state.level,
      phase: state.phase,
      score: state.score,
      perf: {
        ...perf,
        avgCaptureUs: perf.ticksMeasured > 0 ? +((perf.totalCaptureMs * 1000) / perf.ticksMeasured).toFixed(2) : 0,
        heapUsedMb: mem ? +(mem.usedJSHeapSize / (1024 * 1024)).toFixed(2) : null,
      },
      recordedFrames: inputFrames.length,
      tickSeriesCount: tickSeries.length,
      detailedOracleCount: detailedOracles.length,
      fullDumpCount: fullDumps.length,
    };
  }

  return {
    startRecording,
    startReplay,
    resumeFromPause,
    stop,
    exportTape,
    getTickSeries: () => tickSeries,
    getDetailedOracles: () => detailedOracles,
    getFullDumps: () => fullDumps,
    captureDetailedOracle: () => captureDetailedOracle(tick),
    captureOptionBFullDump: () => captureOptionBFullDump(tick),
    getStatus,
    queuePulse: (name) => {
      if (name in pendingPulses) pendingPulses[name] = true;
    },
  };
}
