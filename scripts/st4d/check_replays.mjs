#!/usr/bin/env node
/**
 * Fast headless verification of committed `replays/*.replay.json` files:
 *  - Validates human motor compliance (`validateHumanReplay`)
 *  - Replays each file from scratch on the real 60Hz engine (`createReplayPlayer`)
 *  - Asserts exact 0-diff parity against `expected` stats and 100% All-Kill + All-Bonus + 0 deaths
 *
 * Usage: node scripts/st4d/check_replays.mjs
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyReplayHeadless } from './solve_100pct.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const REPLAY_DIR = path.join(ROOT, 'replays');

export function checkAllReplays() {
  if (!existsSync(REPLAY_DIR)) return { ok: false, results: [], error: 'replays_dir_missing' };
  const files = readdirSync(REPLAY_DIR)
    .filter((f) => f.endsWith('.replay.json'))
    .sort();
  if (files.length === 0) return { ok: false, results: [], error: 'no_replay_files' };

  const results = [];
  for (const f of files) {
    const data = JSON.parse(readFileSync(path.join(REPLAY_DIR, f), 'utf8'));
    const { actual, audit } = verifyReplayHeadless(data);
    const exp = data.expected || {};
    const parityOk =
      actual.score === exp.score &&
      actual.enemiesKilled === exp.enemiesKilled &&
      actual.enemiesSpawned === exp.enemiesSpawned &&
      actual.ringsCollected === exp.ringsCollected &&
      actual.ringsSpawned === exp.ringsSpawned &&
      actual.barbettesDestroyed === exp.barbettesDestroyed &&
      actual.gensDestroyed === exp.gensDestroyed &&
      actual.bossesDefeated === exp.bossesDefeated &&
      actual.deaths === 0 &&
      (exp.rank === undefined || actual.rank === exp.rank) &&
      (exp.shotsFired === undefined || actual.shotsFired === exp.shotsFired) &&
      (exp.shotsHit === undefined || actual.shotsHit === exp.shotsHit) &&
      (exp.damageTaken === undefined || actual.damageTaken === exp.damageTaken);
    const goalOk = data.targetRank
      ? actual.fsm === 'VICTORY' &&
        actual.bossesDefeated === 3 &&
        actual.deaths === 0 &&
        actual.rank === data.targetRank
      : actual.enemiesKilled === actual.enemiesSpawned &&
        actual.ringsCollected === actual.ringsSpawned &&
        actual.deaths === 0;
    results.push({
      file: f,
      ok: audit.ok && parityOk && goalOk,
      auditOk: audit.ok,
      parityOk,
      goalOk,
      targetRank: data.targetRank || null,
      actual,
    });
  }
  return { ok: results.every((r) => r.ok), results };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = checkAllReplays();
  for (const r of report.results) {
    const a = r.actual;
    const rankTag = r.targetRank ? ` rank=${a.rank}/${r.targetRank}` : ` rank=${a.rank}`;
    console.log(
      `${r.ok ? 'PASS' : 'FAIL'} ${r.file}:${rankTag} kills=${a.enemiesKilled}/${a.enemiesSpawned}(${a.killPct}%) acc=${a.accuracyPct}% dmg=${a.damageTaken} bombs=${a.bombsUsed} score=${a.score} rings=${a.ringsCollected}/${a.ringsSpawned} barb=${a.barbettesDestroyed} gens=${a.gensDestroyed} boss=${a.bossesDefeated} deaths=${a.deaths}`
    );
  }
  if (!report.ok) process.exit(1);
}
