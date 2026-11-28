#!/usr/bin/env node
/**
 * Rank-Targeted Human Replay & Trace Solver for Iron Bastion (Full Campaign S1 -> S3).
 *
 * Generates legal human-constrained replays + SF6 decision traces that finish the full
 * 3-sector campaign (`VICTORY`, 3/3 bosses, 0 deaths) on every possible mission rank:
 *   - S+ (STAR LEGEND) -> replays/campaign_rank_s_plus.{replay,trace}.json (100% kills!)
 *   - S  (STAR ACE)    -> replays/campaign_rank_s.{replay,trace}.json
 *   - A  (ACE)         -> replays/campaign_rank_a.{replay,trace}.json
 *   - B  (VETERAN)     -> replays/campaign_rank_b.{replay,trace}.json
 *   - C  (PILOT)       -> replays/campaign_rank_c.{replay,trace}.json
 *
 * Usage: node scripts/st4d/solve_ranks.mjs [--only S+|S|A|B|C]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXED_DT } from '../../src/core/math.js';
import {
  REPLAY_SCHEMA,
  REPLAY_FLAG,
  DEFAULT_HUMAN_PROFILE,
  compressStickTimeline,
  formatReplaySummary,
} from '../../src/core/replay.js';
import { TRACE_SCHEMA, compressDecisionTrace } from '../../src/core/analysisTrace.js';
import { classifyMissionRank, computeKillPct } from '../../src/ui/statusStrings.js';
import { createHeadlessGame } from './bootstrap.mjs';
import { RANK_PILOT_PROFILES, createRankPilot } from './rank_pilot.mjs';
import { verifyReplayHeadless } from './solve_100pct.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const REPLAY_DIR = path.join(ROOT, 'replays');

const RANK_TARGETS = Object.freeze({
  'S+': {
    mode: 'campaign_rank_s_plus',
    targetRank: 'S+',
    requirePerfectLegacy: true,
    seed: 1468,
    maxSec: 320,
    variants: [RANK_PILOT_PROFILES['S+']],
  },
  S: {
    mode: 'campaign_rank_s',
    targetRank: 'S',
    seed: 1468,
    maxSec: 235,
    variants: [
      RANK_PILOT_PROFILES.S,
      { ...RANK_PILOT_PROFILES.S, name: 'rank_s_s2', seed: 1432 },
      { ...RANK_PILOT_PROFILES.S, name: 'rank_s_s3', seed: 1405 },
      { ...RANK_PILOT_PROFILES.S, name: 'rank_s_s4', seed: 1457 },
      { ...RANK_PILOT_PROFILES.S, name: 'rank_s_s5', seed: 1462 },
    ],
  },
  A: {
    mode: 'campaign_rank_a',
    targetRank: 'A',
    seed: 1468,
    maxSec: 235,
    variants: [
      RANK_PILOT_PROFILES.A,
      { ...RANK_PILOT_PROFILES.A, name: 'rank_a_s2', seed: 1432, accBand: [44, 52] },
      { ...RANK_PILOT_PROFILES.A, name: 'rank_a_s3', seed: 1405, accBand: [44, 52] },
    ],
  },
  B: {
    mode: 'campaign_rank_b',
    targetRank: 'B',
    seed: 1468,
    maxSec: 235,
    variants: [
      RANK_PILOT_PROFILES.B,
      { ...RANK_PILOT_PROFILES.B, name: 'rank_b_s2', seed: 1432 },
      { ...RANK_PILOT_PROFILES.B, name: 'rank_b_s3', seed: 1405 },
    ],
  },
  C: {
    mode: 'campaign_rank_c',
    targetRank: 'C',
    seed: 1468,
    maxSec: 235,
    variants: [RANK_PILOT_PROFILES.C, { ...RANK_PILOT_PROFILES.C, name: 'rank_c_s2', seed: 1432 }],
  },
});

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

function runRankAttempt(spec, seed, cfg) {
  const g = createHeadlessGame({ seed });
  g.sim.startMission({ startLevel: 1 });
  const pilot = createRankPilot(cfg, DEFAULT_HUMAN_PROFILE);
  const frames = [];
  const decisions = [];
  const maxTicks = Math.round(spec.maxSec / FIXED_DT);
  let prevLock = false;

  for (let tick = 0; tick < maxTicks; tick++) {
    const raw = pilot.stepFrame(g, tick);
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
    if (g.state.fsm.current === 'VICTORY') break;
  }

  const rs = g.state.runStats;
  const killPct = computeKillPct(rs);
  const shotsFired = rs.shotsFired || 0;
  const shotsHit = rs.shotsHit || 0;
  const accuracyPct = shotsFired > 0 ? Math.min(100, Math.round((shotsHit / shotsFired) * 100)) : killPct;
  const dmgInt = Math.round(rs.damageTaken || 0);
  const bombsUsed = rs.bombsUsed || 0;
  const sectorsCleared = Math.max(1, rs.bossesDefeated || 1);
  const rank = classifyMissionRank({
    killPct,
    accuracyPct,
    damageTaken: dmgInt,
    bombsLost: bombsUsed,
    sectorsCleared,
  }).letter;
  let brakeFrames = 0;
  for (let i = 0; i < frames.length; i++) if (frames[i].flags & REPLAY_FLAG.BRAKE) brakeFrames++;
  const brakePct = frames.length > 0 ? Math.round((brakeFrames / frames.length) * 1000) / 10 : 0;
  const legacyOk =
    !spec.requirePerfectLegacy ||
    (rs.ringsCollected === rs.ringsSpawned && rs.barbettesDestroyed >= 12 && rs.gensDestroyed >= 11);
  const ok =
    g.state.fsm.current === 'VICTORY' &&
    rs.deaths === 0 &&
    rs.bossesDefeated === 3 &&
    rank === spec.targetRank &&
    legacyOk;

  return {
    ok,
    rank,
    killPct,
    accuracyPct,
    brakePct,
    shotsFired,
    shotsHit,
    damageTaken: dmgInt,
    bombsUsed,
    frames,
    decisions,
    stats: { ...rs },
    score: g.state.score,
    fsm: g.state.fsm.current,
    shield: Math.round(g.state.shield),
  };
}

function buildVerifiedPayload(spec, best) {
  const trace = {
    schema: TRACE_SCHEMA,
    mode: spec.mode,
    targetRank: spec.targetRank,
    seed: best.seed,
    strategy: best.strategy,
    totalTicks: best.frames.length,
    entries: compressDecisionTrace(best.decisions),
  };

  for (const tolQ of [1, 0]) {
    const events = compressStickTimeline(best.frames, tolQ);
    const payload = {
      schema: REPLAY_SCHEMA,
      mode: spec.mode,
      targetRank: spec.targetRank,
      startLevel: 1,
      stopAfterLevel: 3,
      seed: best.seed,
      strategy: best.strategy,
      fixedDt: FIXED_DT,
      totalTicks: best.frames.length,
      humanProfile: DEFAULT_HUMAN_PROFILE,
      expected: null,
      events,
    };
    const verified = verifyReplayHeadless(payload);
    payload.expected = verified.actual;
    const legacyMatch =
      !spec.requirePerfectLegacy ||
      (verified.actual.ringsCollected === verified.actual.ringsSpawned &&
        verified.actual.barbettesDestroyed >= 12 &&
        verified.actual.gensDestroyed >= 11);
    const match =
      verified.audit.ok &&
      verified.actual.fsm === 'VICTORY' &&
      verified.actual.deaths === 0 &&
      verified.actual.bossesDefeated === 3 &&
      verified.actual.rank === spec.targetRank &&
      legacyMatch;
    if (match || tolQ === 0) {
      return { payload, trace, verified, ok: match };
    }
  }
  throw new Error(`Unreachable compression fallback for ${spec.mode}`);
}

function solveRankTarget(spec) {
  let best = null;
  for (let i = 0; i < spec.variants.length; i++) {
    const cfg = spec.variants[i];
    const seed = cfg.seed ?? spec.seed + i * 17;
    const res = runRankAttempt(spec, seed, cfg);
    console.log(
      `  [${spec.mode}] try=${cfg.name.padEnd(18)} fsm=${res.fsm.padEnd(11)} rank=${res.rank}/${spec.targetRank} kills=${res.stats.enemiesKilled}/${res.stats.enemiesSpawned}(${res.killPct}%) rings=${res.stats.ringsCollected}/${res.stats.ringsSpawned} barb=${res.stats.barbettesDestroyed}/12 gens=${res.stats.gensDestroyed}/11 acc=${res.accuracyPct}%(${res.shotsHit}/${res.shotsFired}) dmg=${res.damageTaken} brk=${res.brakePct}% bombs=${res.bombsUsed} score=${res.score} dur=${(res.frames.length * FIXED_DT).toFixed(1)}s ${res.ok ? 'MATCH!' : ''}`
    );
    best = { ...res, seed, strategy: cfg.name };
    if (res.ok) break;
  }
  return buildVerifiedPayload(spec, best);
}

function formatRankSummary(payload, verified) {
  const e = payload.expected || {};
  const rankMeta = classifyMissionRank({
    killPct: e.killPct,
    accuracyPct: e.accuracyPct,
    damageTaken: e.damageTaken,
    bombsLost: e.bombsUsed,
    sectorsCleared: Math.max(1, e.bossesDefeated || 1),
  });
  return [
    formatReplaySummary(payload, verified.audit),
    `- **Rang Final** : \`${rankMeta.letter}\` (**${rankMeta.title}**) — \`${rankMeta.ratingLine}\` (\`${e.shotsHit}/${e.shotsFired}\` salves)`,
  ].join('\n');
}

function runCli() {
  const onlyIdx = process.argv.indexOf('--only');
  const only = onlyIdx >= 0 ? String(process.argv[onlyIdx + 1] || '').toUpperCase() : null;
  const specs = only ? [RANK_TARGETS[only]].filter(Boolean) : Object.values(RANK_TARGETS);
  if (specs.length === 0) throw new Error(`Unknown rank target: ${only} (use S+, S, A, B, or C)`);

  mkdirSync(REPLAY_DIR, { recursive: true });
  const summaries = ['# Replays Campagne par Rang (S+ / S / A / B / C) — Iron Bastion\n'];
  let allOk = true;

  for (const spec of specs) {
    console.log(`\n=== Solving Rank ${spec.targetRank} (${spec.mode}) ===`);
    const { payload, trace, verified, ok } = solveRankTarget(spec);
    const outFile = path.join(REPLAY_DIR, `${spec.mode}.replay.json`);
    const traceFile = path.join(REPLAY_DIR, `${spec.mode}.trace.json`);
    writeFileSync(outFile, JSON.stringify(payload));
    writeFileSync(traceFile, JSON.stringify(trace));
    summaries.push(formatRankSummary(payload, verified));
    if (!ok) allOk = false;
    console.log(
      `-> Saved ${path.relative(ROOT, outFile)} (${payload.events.length} keyframes, ${trace.entries.length} trace spans, audit=${verified.audit.ok ? 'PASS' : 'FAIL'}, rank=${verified.actual.rank}, ok=${ok})`
    );
  }

  if (!only) {
    writeFileSync(path.join(REPLAY_DIR, 'RANKS_SUMMARY.md'), summaries.join('\n\n') + '\n');
  }
  if (!allOk) {
    console.error('\nNot all rank targets matched their exact rank — inspect logs above.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
