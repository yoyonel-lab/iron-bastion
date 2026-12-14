#!/usr/bin/env node
/**
 * Authoritative 60 Hz headless transition-lifecycle auditor for local or cloud-exported `.ibr2` replays.
 * Verifies every state & transition across S1..S3, boss sub-phases (A->B->SINKING), minimum dwell times,
 * static binary lifecycle flags (skipTicks / debugJumpTicks), and metadata cross-check.
 *
 * Usage:
 *   node scripts/audit_transitions.mjs                       # audits replays/*.ibr2
 *   node scripts/audit_transitions.mjs path/to/a.ibr2 ...    # audits specific files/dirs (recursive)
 *   node scripts/audit_transitions.mjs --db .telemetry/telemetry.sqlite --replays-dir .telemetry
 *   node scripts/audit_transitions.mjs --json                # machine-readable JSON output
 */
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { readIbr2FileSync } from './lib/read_ibr2.mjs';
import { verifyReplayHeadless } from './st4d/solve_100pct.mjs';
import { decodeLevelMask } from '../src/core/transitionContract.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DEFAULT_DIR = path.join(ROOT, 'replays');

function walkIbr2Dir(dir, out) {
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkIbr2Dir(full, out);
    else if (name.endsWith('.ibr2')) out.push(full);
  }
}

export function collectTargets(args) {
  const inputs = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--db' || a === '--replays-dir' || a === '--limit') {
      i++;
      continue;
    }
    if (!a.startsWith('--')) inputs.push(a);
  }
  const roots = inputs.length > 0 ? inputs : [DEFAULT_DIR];
  const files = [];
  for (const inp of roots) {
    const abs = path.resolve(process.cwd(), inp);
    if (!existsSync(abs)) throw new Error(`Replay path not found: ${inp}`);
    if (statSync(abs).isDirectory()) walkIbr2Dir(abs, files);
    else files.push(abs);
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

function resolveSafeBlobPath(replaysRoot, relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.startsWith('/') || relPath.includes('..')) {
    return null;
  }
  const rootAbs = path.resolve(replaysRoot);
  const abs = path.resolve(rootAbs, relPath);
  if (!abs.startsWith(rootAbs + path.sep) || !existsSync(abs)) return null;
  const realRoot = realpathSync(rootAbs);
  const realFile = realpathSync(abs);
  return realFile.startsWith(realRoot + path.sep) ? realFile : null;
}

export function auditSqliteReplays(dbPath, replaysRoot, { limit = 500 } = {}) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let rows;
  try {
    rows = db
      .prepare(
        `SELECT id, run_id, created_at, app_version, git_sha, sector_id, outcome, score, total_ticks, file_relpath
         FROM replays ORDER BY created_at DESC LIMIT ?`
      )
      .all(limit);
  } finally {
    db.close();
  }
  const reports = [];
  for (const row of rows) {
    const abs = resolveSafeBlobPath(replaysRoot, row.file_relpath);
    const meta = {
      id: String(row.id || ''),
      runId: String(row.run_id || ''),
      createdAt: String(row.created_at || ''),
      appVersion: String(row.app_version || ''),
      gitSha: String(row.git_sha || ''),
      dbOutcome: String(row.outcome || ''),
      dbScore: Number(row.score || 0),
    };
    if (!abs || !existsSync(abs)) {
      reports.push({ ...meta, file: String(row.file_relpath || ''), missingBlob: true, ok: false, anomalies: [] });
      continue;
    }
    const r = auditReplayFile(abs);
    reports.push({ ...meta, ...r, missingBlob: false, scoreParity: r.score === meta.dbScore });
  }
  return reports;
}

function summarizeProdReports(reports, limit = 500) {
  let pass = 0;
  let withSkips = 0;
  let withDebugJumps = 0;
  let withAnomalies = 0;
  let scoreParityOk = 0;
  let missingBlobs = 0;
  for (const r of reports) {
    if (r.missingBlob) {
      missingBlobs++;
      continue;
    }
    if (r.ok) pass++;
    if (r.skipTicks > 0) withSkips++;
    if (r.debugJumpTicks > 0) withDebugJumps++;
    if (r.anomalies.length > 0) withAnomalies++;
    if (r.scoreParity) scoreParityOk++;
  }
  return {
    total: reports.length,
    limit,
    limitReached: reports.length >= limit,
    pass,
    fail: reports.length - pass,
    withSkips,
    withDebugJumps,
    withAnomalies,
    scoreParityOk,
    missingBlobs,
  };
}

function formatProdReport(reports, limit = 500) {
  const s = summarizeProdReports(reports, limit);
  const limNote = s.limitReached ? ` [LIMIT_REACHED=${s.limit}]` : '';
  console.log(
    `Prod 60Hz Transition Audit: total=${s.total} pass=${s.pass} fail=${s.fail} skips=${s.withSkips} debugJumps=${s.withDebugJumps} anomalies=${s.withAnomalies} scoreParity=${s.scoreParityOk}/${s.total - s.missingBlobs} missing=${s.missingBlobs}${limNote}`
  );
  for (const r of reports) {
    if (r.missingBlob) {
      console.log(`MISSING ${r.createdAt} ${r.id.slice(0, 10)} v${r.appVersion} ${r.file}`);
      continue;
    }
    const status = r.ok ? 'PASS' : 'FAIL';
    const parity = r.scoreParity ? '0-diff' : `db=${r.dbScore}->sim=${r.score}`;
    const anom = r.anomalies.length ? ` anom=[${r.anomalies.map((a) => a.code).join(',')}]` : '';
    console.log(
      `${status} ${r.createdAt.slice(5, 16)} ${r.id.slice(0, 10)} v${r.appVersion.padEnd(6)} [${r.runMode} S${r.startLevel}->S${r.endLevel} ${r.dbOutcome}->${r.endState}] masks=${r.masksHex} t=${r.totalTicks} skip=${r.skipTicks} dbg=${r.debugJumpTicks} score=${parity}${anom}`
    );
  }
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

function readArgValue(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : '';
}

function runCli(args) {
  const asJson = args.includes('--json');
  const strict = args.includes('--strict');
  const dbPath = readArgValue(args, '--db');
  if (dbPath) {
    const replaysRoot = readArgValue(args, '--replays-dir') || path.dirname(dbPath);
    const limit = Math.max(1, Number(readArgValue(args, '--limit') || 500) | 0);
    const reports = auditSqliteReplays(dbPath, replaysRoot, { limit });
    const summary = summarizeProdReports(reports, limit);
    if (asJson) console.log(JSON.stringify({ ok: summary.fail === 0, summary, reports }, null, 2));
    else formatProdReport(reports, limit);
    if (strict && summary.fail > 0) process.exit(1);
    return;
  }
  const files = collectTargets(args);
  if (files.length === 0) {
    console.error('No .ibr2 replay files found.');
    process.exit(1);
  }
  const reports = files.map(auditReplayFile);
  const allOk = reports.every((r) => r.ok);
  if (asJson) console.log(JSON.stringify({ ok: allOk, count: reports.length, reports }, null, 2));
  else formatHumanReport(reports);
  if (!allOk) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
