#!/usr/bin/env node
/**
 * Iron Bastion — CLI Post-Mortem Efficacité Agent (`task postmortem` / `task postmortem:history`).
 * Zero external dependencies. Discovers local Antigravity `transcript.jsonl` logs for this repo,
 * runs the 5-axis empirical analyzer, and prints + saves Markdown/JSON reports.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { aggregateSessions, analyzeTranscript, formatPostmortemMarkdown } from './lib/postmortem_analyzer.mjs';
import { analyzeCodebase, analyzeGitRef, diffGraphs } from './lib/coherence_analyzer.mjs';

const DEFAULT_COHERENCE_PRE = '/tmp/iron-bastion-coherence-pre.json';

function readFlag(argv, flag, fallback = null) {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : fallback;
}

function hasFlag(argv, flag) {
  return argv.includes(flag);
}

function resolveBrainDir(argv) {
  return (
    readFlag(argv, '--brain-dir') ||
    process.env.AGY_BRAIN_DIR ||
    path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain')
  );
}

function parseJsonlFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // skip truncated trailing line if transcript is currently flushing
    }
  }
  return out;
}

function discoverRepoTranscripts(brainDir, repoHint) {
  if (!fs.existsSync(brainDir)) return [];
  const entries = fs.readdirSync(brainDir, { withFileTypes: true });
  const hits = [];
  for (let i = 0; i < entries.length; i++) {
    if (!entries[i].isDirectory()) continue;
    const id = entries[i].name;
    const tp = path.join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tp)) continue;
    const stat = fs.statSync(tp);
    if (stat.size === 0) continue;
    if (repoHint) {
      const head = fs.readFileSync(tp, 'utf8').slice(0, 65536);
      if (!head.includes(repoHint) && !head.includes('iron-bastion') && !head.includes('Iron Bastion')) {
        continue;
      }
    }
    hits.push({ id, path: tp, mtimeMs: stat.mtimeMs });
  }
  return hits.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function fmtSec(val) {
  return val !== null && val !== undefined ? `\`${val}s\`` : '—';
}

function formatHistoryMarkdown(agg, reports) {
  const active = reports.filter((r) => r.summary.cycleCount > 0);
  const lines = [
    `# Post-Mortem Multi-Sessions Iron Bastion (${agg.sessionCount} sessions · ${agg.totalCycles} cycles)`,
    '',
    `- **TTFF moyen global** : ${fmtSec(agg.avgTtffSec)} (↓)`,
    `- **Temps moyen vers 1er edit (TTFE)** : ${fmtSec(agg.avgTimeToFirstEditSec)} (↓)`,
    `- **MTTR moyen (récupération incident)** : ${fmtSec(agg.avgMttrSec)} (↓)`,
    '',
    '## Profil de compréhension par domaine (cumulé)',
    '',
    '| Domaine | Cycles | TTFF moy. (↓) | 1er Edit moy. (↓) | Actif moy. (↓) | Edits | Tools | Incidents |',
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    ...agg.domainBreakdown.map(
      (d) =>
        `| **${d.domain}** | ${d.cycles} | ${fmtSec(d.avgTtffSec)} | ${fmtSec(d.avgTimeToFirstEditSec)} | ${fmtSec(d.avgActiveSec)} | ${d.edits} | ${d.tools} | ${d.failures} |`
    ),
    '',
    '## Sessions analysées (plus récentes en premier)',
    '',
    '| Session | Cycles | TTFF (↓) | Max Silence (↓) | 1er Edit (↓) | MTTR (↓) | Redirects (↓) | Prompt Score (↑) |',
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    ...active.map(
      (r) =>
        `| \`${r.summary.sessionId.slice(0, 8)}\` | ${r.summary.cycleCount} | ${fmtSec(r.summary.avgTtffSec)} | ${fmtSec(r.summary.maxSilentGapSec)} | ${fmtSec(r.summary.avgTimeToFirstEditSec)} | ${fmtSec(r.summary.mttrSec)} | ${r.summary.redirectCount} | \`${r.summary.avgPromptLeverageScore}/100\` |`
    ),
    '',
  ];
  return lines.join('\n');
}

function resolveCoherenceDiff(argv) {
  const force = hasFlag(argv, '--with-coherence');
  const prePath = readFlag(argv, '--coherence-pre', DEFAULT_COHERENCE_PRE);
  const hasPreFile = fs.existsSync(prePath);
  if (!force && !hasPreFile) return null;
  try {
    const rootDir = path.resolve(readFlag(argv, '--root', process.cwd()));
    const before = hasPreFile ? JSON.parse(fs.readFileSync(prePath, 'utf8')) : analyzeGitRef(rootDir, 'HEAD');
    const after = analyzeCodebase({ rootDir });
    return diffGraphs(before, after);
  } catch {
    return null;
  }
}

function main() {
  const argv = process.argv.slice(2);
  const explicitFile = readFlag(argv, '--file');
  const explicitId = readFlag(argv, '--id');
  const outPath = readFlag(argv, '--out');
  const asJson = hasFlag(argv, '--json');
  const historyMode = hasFlag(argv, '--all') || hasFlag(argv, '--history');
  const limit = Math.max(1, Number.parseInt(readFlag(argv, '--limit', '15'), 10) || 15);
  const brainDir = resolveBrainDir(argv);
  const repoHint = path.basename(process.cwd());
  const coherenceDiff = resolveCoherenceDiff(argv);

  if (explicitFile) {
    const records = parseJsonlFile(explicitFile);
    const report = analyzeTranscript(records, {
      sessionId: path.basename(path.dirname(explicitFile)),
      coherenceDiff,
    });
    const output = asJson ? JSON.stringify(report, null, 2) : formatPostmortemMarkdown(report);
    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, output, 'utf8');
    }
    console.log(output);
    return;
  }

  const found = discoverRepoTranscripts(brainDir, repoHint);
  if (found.length === 0) {
    console.error(`No Antigravity transcript.jsonl found for workspace in ${brainDir}`);
    process.exit(1);
  }

  if (historyMode) {
    const reports = found
      .map((f) => analyzeTranscript(parseJsonlFile(f.path), { sessionId: f.id }))
      .filter((r) => r.summary.cycleCount > 0)
      .slice(0, limit);
    const agg = aggregateSessions(reports);
    const output = asJson ? JSON.stringify({ agg, reports }, null, 2) : formatHistoryMarkdown(agg, reports);
    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, output, 'utf8');
    }
    console.log(output);
    return;
  }

  const target = explicitId ? found.find((f) => f.id.startsWith(explicitId)) : found[0];
  if (!target) {
    console.error(`Session "${explicitId}" not found in ${brainDir}`);
    process.exit(1);
  }
  const report = analyzeTranscript(parseJsonlFile(target.path), { sessionId: target.id, coherenceDiff });
  const output = asJson ? JSON.stringify(report, null, 2) : formatPostmortemMarkdown(report);
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, output, 'utf8');
  }
  console.log(output);
}

main();
