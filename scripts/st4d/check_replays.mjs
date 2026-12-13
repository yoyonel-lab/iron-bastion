#!/usr/bin/env node
/**
 * Fast headless verification of committed `replays/*.ibr2` files:
 *  - Validates binary CRC32 + human motor compliance (`validateHumanReplay`)
 *  - Replays each file from scratch on the real 60Hz engine (`createIbr2Player`)
 *  - Asserts exact 0-diff parity against `expected` stats and 100% All-Kill + All-Bonus + 0 deaths
 *
 * Usage: node scripts/st4d/check_replays.mjs
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIbr2FileSync } from '../lib/read_ibr2.mjs';
import { verifyReplayHeadless } from './solve_100pct.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const REPLAY_DIR = path.join(ROOT, 'replays');

export function checkAllReplays() {
  if (!existsSync(REPLAY_DIR)) return { ok: false, results: [], error: 'replays_dir_missing' };
  const files = readdirSync(REPLAY_DIR)
    .filter((f) => f.endsWith('.ibr2'))
    .sort();
  if (files.length === 0) return { ok: false, results: [], error: 'no_replay_files' };

  const results = [];
  for (const f of files) {
    const data = readIbr2FileSync(path.join(REPLAY_DIR, f));
    const { actual, audit, transitionAudit, flagScan, metaCheck } = verifyReplayHeadless(data);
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
      actual.deaths === 0;
    const pct100 =
      actual.enemiesKilled === actual.enemiesSpawned &&
      actual.ringsCollected === actual.ringsSpawned &&
      actual.deaths === 0;
    const transitionsOk =
      Boolean(transitionAudit?.ok) &&
      flagScan.skipTicks === 0 &&
      flagScan.debugJumpTicks === 0 &&
      Boolean(metaCheck?.ok);
    results.push({
      file: f,
      ok: audit.ok && parityOk && pct100 && transitionsOk,
      auditOk: audit.ok,
      parityOk,
      pct100,
      transitionsOk,
      transitionAudit,
      flagScan,
      actual,
    });
  }
  return { ok: results.every((r) => r.ok), results };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = checkAllReplays();
  for (const r of report.results) {
    const a = r.actual;
    const ta = r.transitionAudit;
    console.log(
      `${r.ok ? 'PASS' : 'FAIL'} ${r.file}: score=${a.score} kills=${a.enemiesKilled}/${a.enemiesSpawned} rings=${a.ringsCollected}/${a.ringsSpawned} barb=${a.barbettesDestroyed} gens=${a.gensDestroyed} boss=${a.bossesDefeated} bombs=${a.bombsUsed} deaths=${a.deaths} transitions=${r.transitionsOk ? 'OK' : 'FAIL'}(${ta?.masksHex || 'n/a'},n=${ta?.transitionCount ?? 0})`
    );
  }
  if (!report.ok) process.exit(1);
}
