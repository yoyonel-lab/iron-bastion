#!/usr/bin/env node
/**
 * Authoritative 60 Hz headless transition-lifecycle auditor for local or cloud-exported `.ibr2` replays.
 * Verifies every state & transition across S1..S3, boss sub-phases (A->B->SINKING), minimum dwell times,
 * static binary lifecycle flags (skipTicks / debugJumpTicks), and metadata cross-check.
 *
 * Usage:
 *   node scripts/audit_transitions.mjs                       # audits replays/*.ibr2
 *   node scripts/audit_transitions.mjs path/to/a.ibr2 ...    # audits specific files/dirs
 *   node scripts/audit_transitions.mjs --json                # machine-readable JSON output
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIbr2FileSync } from './lib/read_ibr2.mjs';
import { verifyReplayHeadless } from './st4d/solve_100pct.mjs';
import { decodeLevelMask } from '../src/core/transitionContract.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DEFAULT_DIR = path.join(ROOT, 'replays');

function collectTargets(args) {
  const raw = args.filter((a) => !a.startsWith('--'));
  const inputs = raw.length > 0 ? raw : [DEFAULT_DIR];
  const files = [];
  for (const inp of inputs) {
    const abs = path.resolve(process.cwd(), inp);
    if (!existsSync(abs)) {
      throw new Error(`Replay path not found: ${inp}`);
    }
    const st = statSync(abs);
    if (st.isDirectory()) {
      for (const name of readdirSync(abs).sort()) {
        if (name.endsWith('.ibr2')) files.push(path.join(abs, name));
      }
    } else {
      files.push(abs);
    }
  }
  return files;
}

export function auditReplayFile(filePath) {
  const data = readIbr2FileSync(filePath);
  const { actual, transitionAudit, flagScan, metaCheck } = verifyReplayHeadless(data);
  const ok =
    Boolean(transitionAudit.ok) &&
    flagScan.skipTicks === 0 &&
    flagScan.debugJumpTicks === 0 &&
    Boolean(metaCheck.ok);
  return {
    file: path.relative(ROOT, filePath) || path.basename(filePath),
    ok,
    runMode: transitionAudit.runMode,
    startLevel: transitionAudit.startLevel,
    endLevel: transitionAudit.endLevel,
    endState: transitionAudit.endState,
    totalTicks: data.totalTicks,
    score: actual.score,
    bossesDefeated: actual.bossesDefeated,
    masksHex: transitionAudit.masksHex,
    transitionCount: transitionAudit.transitionCount,
    skipTicks: flagScan.skipTicks,
    debugJumpTicks: flagScan.debugJumpTicks,
    retryTicks: flagScan.retryTicks,
    metaCheck,
    missingByLevel: transitionAudit.missingByLevel,
    anomalies: transitionAudit.anomalies,
    levels: transitionAudit.levels.map((l) => ({
      level: l.level,
      visited: decodeLevelMask(l.mask),
      missing: l.missing,
    })),
  };
}

function formatHumanReport(reports) {
  for (const r of reports) {
    const status = r.ok ? 'PASS' : 'FAIL';
    console.log(
      `${status} ${r.file} [${r.runMode} S${r.startLevel}->S${r.endLevel} ${r.endState}] masks=${r.masksHex} trans=${r.transitionCount} skipTicks=${r.skipTicks} debugJumps=${r.debugJumpTicks} meta=${r.metaCheck.ok ? 'OK' : 'MISMATCH'}`
    );
    for (const lv of r.levels) {
      const missStr = lv.missing.length ? ` MISSING=[${lv.missing.join(',')}]` : '';
      console.log(`  S${lv.level}: ${lv.visited.join(' -> ')}${missStr}`);
    }
    if (r.anomalies.length > 0) {
      console.log(`  ANOMALIES: ${r.anomalies.map((a) => `${a.code}(${a.detail})`).join(', ')}`);
    }
    if (!r.metaCheck.ok) {
      console.log(`  META_MISMATCH: ${r.metaCheck.mismatches.join(', ')}`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const files = collectTargets(args);
  if (files.length === 0) {
    console.error('No .ibr2 replay files found.');
    process.exit(1);
  }
  const reports = files.map(auditReplayFile);
  const allOk = reports.every((r) => r.ok);
  if (asJson) {
    console.log(JSON.stringify({ ok: allOk, count: reports.length, reports }, null, 2));
  } else {
    formatHumanReport(reports);
  }
  if (!allOk) process.exit(1);
}
