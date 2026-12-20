#!/usr/bin/env node
/**
 * 100% Human-Constrained Input Solver for Iron Bastion (Sectors 1, 2, 3 & Full Campaign S1->S3).
 *
 * Searches legal human-motor trajectories (No-Bomb first; legal <= 3 Nova Bombs only if needed),
 * encodes winning timelines into binary `IBR2` (with 192 B sector checkpoints), re-verifies from
 * scratch through `createIbr2Player` + `validateHumanReplay`, and writes `replays/*.ibr2` + `replays/SUMMARY.md`.
 *
 * Usage: node scripts/st4d/solve_100pct.mjs [--only sector1|sector2|sector3|campaign]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { FIXED_DT } from '../../src/core/math.js';
import {
  REPLAY_FLAG,
  DEFAULT_HUMAN_PROFILE,
  createIbr2Player,
  createReplayPlayer,
  replayFramesToIbr2Columns,
  validateHumanReplay,
  formatReplaySummary,
} from '../../src/core/replay.js';
import {
  SIM_COMPAT_VERSION,
  decodeReplayBinary,
  encodeReplayBinary,
  scanReplayLifecycleFlags,
} from '../../src/core/replayFormat.js';
import { verifyTransitionMetaConsistency } from '../../src/core/transitionContract.js';
import { TRACE_SCHEMA, compressDecisionTrace, encodeDecisionTraceBinary } from '../../src/core/analysisTrace.js';
import { SoundEngine } from '../../src/audio/SoundEngine.js';
import { createAudioEngine } from '../../src/audio/AudioEngine.js';
import { createOutboxConsumer } from '../../src/app/outboxConsumer.js';
import { createReplayRecorder } from '../../src/app/replayRecorder.js';
import { createHeadlessGame } from './bootstrap.mjs';
import { createHumanPilot } from './human_pilot.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const REPLAY_DIR = path.join(ROOT, 'replays');

const TARGET_SPECS = Object.freeze({
  sector1: { mode: 'sector1', startLevel: 1, stopAfterLevel: 1, barbettes: 4, gens: 3, bosses: 1, maxSec: 130 },
  sector2: { mode: 'sector2', startLevel: 2, stopAfterLevel: 2, barbettes: 4, gens: 4, bosses: 1, maxSec: 135 },
  sector3: { mode: 'sector3', startLevel: 3, stopAfterLevel: 3, barbettes: 4, gens: 4, bosses: 1, maxSec: 150 },
  campaign: {
    mode: 'campaign',
    startLevel: 1,
    stopAfterLevel: 3,
    barbettes: 12,
    gens: 11,
    bosses: 3,
    maxSec: 420,
  },
});

const STRATEGY_GRID = [
  {
    name: 'nobomb_campaign',
    maxBombs: 0,
    kpX: 0.22,
    kpY: 0.25,
    aimComp: 0.32,
    leadMul: 0.95,
    useLock: true,
    perLevel: {
      1: {
        kpX: 0.26,
        kpY: 0.28,
        aimComp: 0.38,
        leadMul: 1.02,
        obsLookSec: 0.64,
        obsPadX: 3.8,
        obsPadY: 2.1,
        obsLookPad: 18,
        obsFrontZ: 20,
        ringBypassZ: 0,
        gridStepX: 2.25,
        gridStepY: 1.8,
      },
      2: { kpX: 0.22, kpY: 0.25, aimComp: 0.42, leadMul: 1.08, fireCone: 12.5, obsPadX: 3.2 },
      3: { obsPadX: 3.85, obsPadY: 2.2, ringBypassZ: -36, boaGain: 0.82, boaGainY: 0.82, invertRoll: true },
    },
  },
  {
    name: 'nobomb_s2_fractured',
    maxBombs: 0,
    kpX: 0.22,
    kpY: 0.25,
    aimComp: 0.32,
    leadMul: 0.95,
    useLock: true,
    perLevel: {
      1: {
        kpX: 0.26,
        kpY: 0.28,
        aimComp: 0.38,
        leadMul: 1.02,
        obsLookSec: 0.64,
        obsPadX: 3.8,
        obsPadY: 2.1,
        obsLookPad: 18,
        obsFrontZ: 20,
        ringBypassZ: 0,
        gridStepX: 2.25,
        gridStepY: 1.8,
      },
      2: { kpX: 0.22, kpY: 0.25, aimComp: 0.42, leadMul: 1.08, fireCone: 12.5, obsPadX: 3.5, obsPadY: 2.4 },
      3: {
        kpX: 0.25,
        kpY: 0.27,
        aimComp: 0.38,
        leadMul: 1.02,
        obsLookSec: 0.62,
        obsPadX: 3.85,
        obsPadY: 2.2,
        ringBypassZ: -36,
        boaGain: 0.83,
        boaGainY: 0.83,
        invertRoll: true,
        travelWeight: 0.7,
      },
    },
  },
  {
    name: 'nobomb_campaign_s2fractured',
    maxBombs: 0,
    kpX: 0.22,
    kpY: 0.25,
    aimComp: 0.32,
    leadMul: 0.95,
    useLock: true,
    perLevel: {
      1: {
        kpX: 0.26,
        kpY: 0.28,
        aimComp: 0.38,
        leadMul: 1.02,
        obsLookSec: 0.64,
        obsPadX: 3.8,
        obsPadY: 2.1,
        obsLookPad: 18,
        obsFrontZ: 20,
        ringBypassZ: 0,
        gridStepX: 2.25,
        gridStepY: 1.8,
      },
      2: { kpX: 0.23, kpY: 0.25, aimComp: 0.42, leadMul: 1.08, fireCone: 14.0, obsPadX: 3.55, obsPadY: 2.45 },
      3: {
        kpX: 0.25,
        kpY: 0.27,
        aimComp: 0.38,
        leadMul: 1.02,
        obsLookSec: 0.62,
        obsPadX: 3.85,
        obsPadY: 2.2,
        ringBypassZ: -36,
        boaGain: 0.78,
        boaGainY: 0.78,
        invertRoll: true,
        travelWeight: 0.7,
      },
    },
  },
  {
    name: 'nobomb_base',
    maxBombs: 0,
    kpX: 0.22,
    kpY: 0.25,
    aimComp: 0.32,
    leadMul: 0.95,
    useLock: true,
    boaKp: 0.09,
    boaPull: 0.055,
  },
  {
    name: 'nobomb_lead',
    maxBombs: 0,
    kpX: 0.28,
    kpY: 0.3,
    aimComp: 0.42,
    leadMul: 1.08,
    useLock: true,
    boaKp: 0.09,
    boaPull: 0.055,
  },
  {
    name: 'nobomb_campaign_s3',
    maxBombs: 0,
    kpX: 0.22,
    kpY: 0.25,
    aimComp: 0.32,
    leadMul: 0.95,
    useLock: true,
    perLevel: {
      1: {
        kpX: 0.26,
        kpY: 0.28,
        aimComp: 0.38,
        leadMul: 1.02,
        obsLookSec: 0.64,
        obsPadX: 3.8,
        obsPadY: 2.1,
        obsLookPad: 18,
        obsFrontZ: 20,
        ringBypassZ: 0,
        gridStepX: 2.25,
        gridStepY: 1.8,
      },
      2: { kpX: 0.24, kpY: 0.26, aimComp: 0.42, leadMul: 1.08, fireCone: 14.0, obsPadX: 3.2 },
      3: {
        kpX: 0.25,
        kpY: 0.27,
        aimComp: 0.38,
        leadMul: 1.02,
        obsLookSec: 0.62,
        obsPadX: 3.85,
        obsPadY: 2.2,
        ringBypassZ: -36,
        boaGain: 0.83,
        boaGainY: 0.83,
        invertRoll: true,
        travelWeight: 0.7,
      },
    },
  },
  {
    name: 'nobomb_campaign_s2base',
    maxBombs: 0,
    kpX: 0.22,
    kpY: 0.25,
    aimComp: 0.32,
    leadMul: 0.95,
    useLock: true,
    perLevel: {
      1: {
        kpX: 0.26,
        kpY: 0.28,
        aimComp: 0.38,
        leadMul: 1.02,
        obsLookSec: 0.64,
        obsPadX: 3.8,
        obsPadY: 2.1,
        obsLookPad: 18,
        obsFrontZ: 20,
        ringBypassZ: 0,
        gridStepX: 2.25,
        gridStepY: 1.8,
      },
      2: { kpX: 0.22, kpY: 0.25, aimComp: 0.32, leadMul: 0.95, obsPadX: 3.4, obsPadY: 2.2 },
      3: {
        kpX: 0.25,
        kpY: 0.27,
        aimComp: 0.38,
        leadMul: 1.02,
        obsLookSec: 0.62,
        obsPadX: 3.85,
        obsPadY: 2.2,
        ringBypassZ: -36,
        boaGain: 0.83,
        boaGainY: 0.83,
        invertRoll: true,
        travelWeight: 0.7,
      },
    },
  },
  {
    name: 'bomb1_fallback',
    maxBombs: 1,
    kpX: 0.22,
    kpY: 0.25,
    aimComp: 0.32,
    leadMul: 0.95,
    useLock: true,
    boaKp: 0.065,
    boaPull: 0.06,
    bombZ: -13,
    bombErr: 7.0,
  },
];

function applyRawFrame(g, frame, prevLock) {
  g.keys.clear();
  g.state.padX = frame.sx;
  g.state.padY = frame.sy;
  g.state.padBoost = frame.flags & REPLAY_FLAG.BOOST ? 1 : 0;
  g.state.padBrake = frame.flags & REPLAY_FLAG.BRAKE ? 1 : 0;
  const fireOn = Boolean(frame.flags & REPLAY_FLAG.FIRE);
  g.state.fireHeld = fireOn;
  if (!fireOn) g.state.fireHoldTime = 0;

  const lockNow = Boolean(frame.flags & REPLAY_FLAG.LOCK);
  if (lockNow && !prevLock) {
    g.state.rmbHeld = true;
    g.state.rmbHoldTime = 0;
  } else if (!lockNow && prevLock) {
    g.sim.releaseHomingLock();
  }
  if (frame.flags & REPLAY_FLAG.ROLL_L) g.sim.triggerBarrelRoll(1);
  else if (frame.flags & REPLAY_FLAG.ROLL_R) g.sim.triggerBarrelRoll(-1);
  if (frame.flags & REPLAY_FLAG.BOMB) g.sim.triggerNovaBomb();
  return lockNow;
}

function isTargetFinished(g, spec) {
  if (g.state.fsm.current === 'VICTORY') return true;
  if (spec.stopAfterLevel < 3 && g.state.runStats.bossesDefeated >= spec.bosses) {
    // Stop cleanly right at end of BOSS_DEFEATED before STAGE_WARP spawns next sector's initial ring
    return g.state.fsm.current === 'BOSS_DEFEATED' && g.state.fsm.stateTime >= 2.65;
  }
  return false;
}

function evaluateRunStats(stats, spec, score) {
  const enemyPct = stats.enemiesSpawned > 0 ? stats.enemiesKilled / stats.enemiesSpawned : 0;
  const ringPct = stats.ringsSpawned > 0 ? stats.ringsCollected / stats.ringsSpawned : 0;
  const perfect =
    stats.deaths === 0 &&
    stats.bossesDefeated >= spec.bosses &&
    stats.enemiesKilled === stats.enemiesSpawned &&
    stats.ringsCollected === stats.ringsSpawned &&
    stats.barbettesDestroyed >= spec.barbettes &&
    stats.gensDestroyed >= spec.gens;
  const fitness =
    (perfect ? 1e6 : 0) -
    stats.deaths * 1e5 -
    stats.bombsUsed * 1000 +
    enemyPct * 5000 +
    ringPct * 5000 +
    stats.barbettesDestroyed * 200 +
    stats.gensDestroyed * 250 +
    stats.bossesDefeated * 1500 +
    score * 0.001;
  return { perfect, fitness };
}

function runPilotAttempt(spec, seed, cfg) {
  const g = createHeadlessGame({ seed });
  g.sim.startMission({ startLevel: spec.startLevel });
  const pilot = createHumanPilot(cfg, DEFAULT_HUMAN_PROFILE);
  const frames = [];
  const decisions = [];
  const maxTicks = Math.round(spec.maxSec / FIXED_DT);
  let prevLock = false;

  for (let tick = 0; tick < maxTicks; tick++) {
    const raw = pilot.stepFrame(g, tick);
    // Quantize stick identically to replay.v1 (0.01) so re-simulation matches bit-for-bit
    const frame = {
      sx: Math.round(raw.sx * 100) / 100,
      sy: Math.round(raw.sy * 100) / 100,
      flags: raw.flags,
    };
    frames.push(frame);
    decisions.push(raw.decision);
    prevLock = applyRawFrame(g, frame, prevLock);
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    g.scene.updateMatrixWorld(true);
    if (g.state.runStats.deaths > 0) break;
    if (isTargetFinished(g, spec)) break;
  }
  const { perfect, fitness } = evaluateRunStats(g.state.runStats, spec, g.state.score);
  return {
    perfect,
    fitness,
    frames,
    decisions,
    stats: { ...g.state.runStats },
    score: g.state.score,
    fsm: g.state.fsm.current,
    shield: Math.round(g.state.shield),
  };
}

/** Replays a decoded `IBR2` (or legacy v1) payload from scratch in a clean headless engine. */
export function verifyReplayHeadless(replayData) {
  const g = createHeadlessGame({ seed: replayData.seed });
  g.sim.startMission({ startLevel: replayData.startLevel, jumpToBoss: Boolean(replayData.jumpToBoss) });
  const player = replayData.format === 'IBR2' ? createIbr2Player(replayData) : createReplayPlayer(replayData);

  for (let tick = 0; tick < replayData.totalTicks; tick++) {
    player.applyTick(g.keys, g.state, g.sim);
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    g.scene.updateMatrixWorld(true);
  }
  const audit = validateHumanReplay(replayData);
  const transitionAudit = g.sim.getTransitionAudit();
  const flagScan = scanReplayLifecycleFlags(replayData.flags || [], replayData.totalTicks);
  const metaCheck = verifyTransitionMetaConsistency(transitionAudit, replayData.meta?.transitionAudit);
  const actual = {
    score: g.state.score,
    shield: Math.round(g.state.shield),
    fsm: g.state.fsm.current,
    level: g.state.level,
    ...g.state.runStats,
  };
  return { actual, audit, transitionAudit, flagScan, metaCheck };
}

function buildIbr2Payload(spec, seed, strategyName, frames) {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const cols = replayFramesToIbr2Columns(frames);
  const initialDecoded = decodeReplayBinary(
    encodeReplayBinary({
      seed,
      startLevel: spec.startLevel,
      tickHz: 60,
      debrisBudgetMode: 'desktop',
      fixedVisualStep: true,
      meta: {
        simVersion: SIM_COMPAT_VERSION,
        runId: `st4d_ref_${spec.mode}`,
        mode: spec.mode,
        stopAfterLevel: spec.stopAfterLevel,
        strategy: strategyName,
        humanProfile: DEFAULT_HUMAN_PROFILE,
        buildVersion: pkg.version || '0.6.0',
        commitShort: 'st4d-ref',
        recordedAt: '2026-01-01T00:00:00.000Z',
        inputDevice: 'human_bot',
      },
      ...cols,
    })
  );

  // Re-simulate through createReplayRecorder to capture exact 192 B sector checkpoints (S2/S3)
  const g = createHeadlessGame({ seed });
  const sound = new SoundEngine({});
  sound.init = () => {};
  const audio = createAudioEngine({}, sound);
  const outbox = createOutboxConsumer({ audioEngine: audio, state: g.state });
  let onTickInput = () => {};
  let onAfterPhysicsTick = () => {};
  const fakeLoop = {
    setTickInputHandler: (fn) => {
      onTickInput = fn || (() => {});
    },
    setAfterPhysicsTick: (fn) => {
      onAfterPhysicsTick = fn || (() => {});
    },
  };
  const recorder = createReplayRecorder({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    scene: g.scene,
    rawStartMission: (opts) => g.sim.startMission(opts),
    getLoopRef: () => fakeLoop,
    getVersionInfo: () => ({ version: pkg.version || '0.6.0', commitShort: 'st4d-ref' }),
    flushOutbox: () => outbox.flush(g.sim.outbox),
    flushSilentBgm: () => outbox.flushSilentBgm(g.sim.outbox),
    setSilentSeek: (active) => audio.setSilentSeek(active),
    onAudioResync: (simTime) => audio.resyncBgm(simTime),
    getBgmLogicalSnapshot: () => audio.getBgmLogicalSnapshot(),
    restoreBgmLogicalSnapshot: (snap, simTime) => audio.restoreBgmLogicalSnapshot(snap, simTime),
    initialCapacity: Math.max(4096, frames.length + 64),
  });
  recorder.startRecording({
    driveFromReplayData: initialDecoded,
    runId: `st4d_ref_${spec.mode}`,
    debrisBudgetMode: 'desktop',
    fixedVisualStep: true,
    meta: initialDecoded.meta,
  });
  let steps = 0;
  while (recorder.getStatus().mode === 'record' && steps < frames.length + 120) {
    onTickInput();
    g.sim.savePrevState?.();
    g.sim.stepPhysics(FIXED_DT);
    outbox.flush(g.sim.outbox);
    onAfterPhysicsTick();
    steps++;
  }
  const captured = decodeReplayBinary(recorder.exportBinary());
  const verified = verifyReplayHeadless(captured);
  const raw = encodeReplayBinary({
    ...captured,
    meta: {
      ...captured.meta,
      expected: verified.actual,
    },
  });
  const payload = decodeReplayBinary(raw);
  return { payload, raw, gzipped: gzipSync(raw, { level: 9 }), verified };
}

function solveTarget(spec, baseSeed = 1337) {
  let best = null;
  for (let si = 0; si < STRATEGY_GRID.length; si++) {
    const cfg = STRATEGY_GRID[si];
    const seed = baseSeed + spec.startLevel * 100;
    const res = runPilotAttempt(spec, seed, cfg);
    const candidate = { ...res, seed, strategy: cfg.name };
    if (!best || candidate.fitness > best.fitness) best = candidate;
    console.log(
      `  [${spec.mode}] try=${cfg.name.padEnd(13)} kills=${res.stats.enemiesKilled}/${res.stats.enemiesSpawned} rings=${res.stats.ringsCollected}/${res.stats.ringsSpawned} barb=${res.stats.barbettesDestroyed}/${spec.barbettes} gens=${res.stats.gensDestroyed}/${spec.gens} boss=${res.stats.bossesDefeated}/${spec.bosses} bombs=${res.stats.bombsUsed} deaths=${res.stats.deaths} score=${res.score} ${res.perfect ? 'PERFECT!' : ''}`
    );
    if (res.perfect) break;
  }

  const buildTrace = () => ({
    schema: TRACE_SCHEMA,
    mode: spec.mode,
    seed: best.seed,
    strategy: best.strategy,
    totalTicks: best.frames.length,
    entries: compressDecisionTrace(best.decisions),
  });

  const built = buildIbr2Payload(spec, best.seed, best.strategy, best.frames);
  const check = evaluateRunStats(built.verified.actual, spec, built.verified.actual.score);
  return {
    payload: built.payload,
    gzipped: built.gzipped,
    trace: buildTrace(),
    verified: built.verified,
    perfect: check.perfect,
  };
}

function runCli() {
  const onlyIdx = process.argv.indexOf('--only');
  const only = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : null;
  const targets = only ? [TARGET_SPECS[only]].filter(Boolean) : Object.values(TARGET_SPECS);
  if (targets.length === 0) throw new Error(`Unknown target: ${only}`);

  mkdirSync(REPLAY_DIR, { recursive: true });
  const summaries = ['# Replays 100 % Humains — Iron Bastion\n'];
  let allPerfect = true;

  for (const spec of targets) {
    console.log(`\n=== Solving ${spec.mode} ===`);
    const { payload, gzipped, trace, verified, perfect } = solveTarget(spec);
    const outFile = path.join(REPLAY_DIR, `${spec.mode}.ibr2`);
    const traceFile = path.join(REPLAY_DIR, `${spec.mode}.trace.bin`);
    const traceGz = gzipSync(encodeDecisionTraceBinary(trace), { level: 9 });
    writeFileSync(outFile, gzipped);
    writeFileSync(traceFile, traceGz);
    summaries.push(formatReplaySummary(payload, verified.audit));
    if (!perfect || !verified.audit.ok) allPerfect = false;
    console.log(
      `-> Saved ${path.relative(ROOT, outFile)} (${gzipped.byteLength} B IBR2, ${traceGz.byteLength} B IBT1 / ${trace.entries.length} spans, audit=${verified.audit.ok ? 'PASS' : 'FAIL'}, perfect=${perfect})`
    );
  }

  writeFileSync(path.join(REPLAY_DIR, 'SUMMARY.md'), summaries.join('\n\n') + '\n');
  if (!allPerfect) {
    console.error('\nNot all targets reached strict 100% yet — inspect stats above.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
