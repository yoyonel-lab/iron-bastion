#!/usr/bin/env node
/**
 * Static CI guardrail against blind `sleep(...)` and manual delay polling across JS/MJS,
 * Python, PHP, Rust, Shell, Taskfile.yml, and GitHub workflows (Issue #245).
 *
 * Allowed explicit annotations (same line or immediately preceding line):
 *   `sleep-allow: <bench-window|anti-bruteforce|blender-job-poll|daemon-tick|frame-yield>`
 *
 * During incremental migration (Lots 1..4), `scripts/blind_sleeps_ratchet.json` holds
 * per-file caps for not-yet-migrated files. Unlisted files (including all of `tests/`,
 * `Taskfile.yml`, `.github/workflows/`, and any newly added file) enforce strict `0`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF_REL = 'scripts/check_blind_sleeps.mjs';
const RATCHET_PATH = path.join(ROOT, 'scripts', 'blind_sleeps_ratchet.json');

export const ALLOWED_CATEGORIES = new Set([
  'bench-window',
  'anti-bruteforce',
  'blender-job-poll',
  'daemon-tick',
  'frame-yield',
]);

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'vendor',
  'docs',
  'benchmarks',
  'target',
  '__pycache__',
]);
const SCAN_DIRS = ['src', 'scripts', 'tests', 'api', 'tools', 'blender', '.github/workflows'];
const SCAN_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.py', '.php', '.rs', '.sh', '.yml', '.yaml']);
const EXTRA_FILES = ['Taskfile.yml'];

const ALLOW_RE = /sleep-allow:\s*([a-z0-9-]+)/i;
const JS_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts']);
const SH_EXTS = new Set(['.sh', '.yml', '.yaml']);

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full));
    else if (SCAN_EXTS.has(path.extname(ent.name))) out.push(full);
  }
  return out;
}

function isCommentLine(ext, trimmed) {
  if (!trimmed) return true;
  if (ext === '.py' || SH_EXTS.has(ext)) return trimmed.startsWith('#');
  if (ext === '.php') return trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*');
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
}

const NON_JS_RULES = [
  { match: (ext) => ext === '.py', re: /\b(?:time|asyncio)\.sleep\s*\(/, kind: 'py:sleep()' },
  {
    match: (ext) => ext === '.php',
    re: /\b(?:usleep|sleep|time_nanosleep|time_sleep_until)\s*\(/,
    kind: 'php:sleep()',
  },
  { match: (ext) => ext === '.rs', re: /\b(?:thread::sleep|tokio::time::sleep)\s*\(/, kind: 'rs:sleep()' },
  { match: (ext) => SH_EXTS.has(ext), re: /(?:^|[;&|]\s*|\s)sleep\s+[0-9.$]/, kind: 'sh:sleep' },
];

function matchJsBlindSleep(line, nextLine) {
  if (/\b(?:const|let|var)\s+sleep\s*=|function\s+sleep\s*\(/.test(line)) return null;
  if (/\bsleep\s*\(/.test(line)) return 'js:sleep()';
  if (/new\s+Promise\s*\([^;]*setTimeout\s*\(/.test(line)) return 'js:promise-setTimeout';
  if (/new\s+Promise\s*\(\s*\(?r(?:esolve)?\)?\s*=>\s*$/.test(line.trim()) && /setTimeout\s*\(/.test(nextLine)) {
    return 'js:promise-setTimeout';
  }
  return null;
}

function matchBlindSleep(ext, line, nextLine) {
  if (JS_EXTS.has(ext)) return matchJsBlindSleep(line, nextLine);
  const rule = NON_JS_RULES.find((r) => r.match(ext));
  return rule && rule.re.test(line) ? rule.kind : null;
}

function checkAllowAnnotation(lines, idx) {
  const same = lines[idx].match(ALLOW_RE);
  if (same) return same[1].toLowerCase();
  if (idx > 0) {
    const prev = lines[idx - 1].match(ALLOW_RE);
    if (prev) return prev[1].toLowerCase();
  }
  return null;
}

/**
 * Scan a single file's text for blind sleep violations and invalid `sleep-allow` tags.
 * @param {string} rel
 * @param {string} src
 */
export function scanSource(rel, src) {
  const ext = path.extname(rel) || (rel === 'Taskfile.yml' ? '.yml' : '');
  const lines = src.split('\n');
  const violations = [];
  const invalidAllows = [];
  let allowedCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (isCommentLine(ext, trimmed)) continue;
    const kind = matchBlindSleep(ext, line, lines[i + 1] || '');
    if (!kind) continue;
    const tag = checkAllowAnnotation(lines, i);
    if (tag) {
      if (ALLOWED_CATEGORIES.has(tag)) {
        allowedCount++;
      } else {
        invalidAllows.push({ rel, line: i + 1, kind, tag });
      }
      continue;
    }
    violations.push({ rel, line: i + 1, kind, code: trimmed.slice(0, 100) });
  }
  return { violations, invalidAllows, allowedCount };
}

function collectTargetFiles(rootDir) {
  const files = [];
  for (const d of SCAN_DIRS) files.push(...walkFiles(path.join(rootDir, d)));
  for (const f of EXTRA_FILES) {
    const abs = path.join(rootDir, f);
    if (fs.existsSync(abs)) files.push(abs);
  }
  return files.sort();
}

function loadRatchet() {
  if (!fs.existsSync(RATCHET_PATH)) return {};
  const data = JSON.parse(fs.readFileSync(RATCHET_PATH, 'utf8'));
  return data.caps || {};
}

export function runAudit(rootDir = ROOT, { ratchetCaps = null } = {}) {
  const caps = ratchetCaps ?? loadRatchet();
  const files = collectTargetFiles(rootDir);
  const byFile = {};
  const invalidAllows = [];
  let allowedTotal = 0;

  for (const abs of files) {
    const rel = path.relative(rootDir, abs).replace(/\\/g, '/');
    if (rel === SELF_REL || rel === 'tests/check_blind_sleeps.test.mjs') continue;
    const res = scanSource(rel, fs.readFileSync(abs, 'utf8'));
    allowedTotal += res.allowedCount;
    invalidAllows.push(...res.invalidAllows);
    if (res.violations.length) byFile[rel] = res.violations;
  }

  const failures = [];
  for (const bad of invalidAllows) {
    failures.push(`${bad.rel}:${bad.line}: unknown sleep-allow category "${bad.tag}"`);
  }
  for (const [rel, list] of Object.entries(byFile)) {
    const cap = caps[rel] ?? 0;
    if (list.length > cap) {
      failures.push(
        `${rel}: ${list.length} unannotated blind sleep(s) exceed cap ${cap} (first at L${list[0].line}: ${list[0].kind})`
      );
    }
  }
  const totalUnannotated = Object.values(byFile).reduce((a, v) => a + v.length, 0);
  const totalCap = Object.values(caps).reduce((a, v) => a + v, 0);
  return { filesScanned: files.length, byFile, failures, allowedTotal, totalUnannotated, totalCap };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const result = runAudit(ROOT);

  if (args.has('--write-ratchet')) {
    const caps = {};
    for (const [rel, list] of Object.entries(result.byFile).sort(([a], [b]) => a.localeCompare(b))) {
      caps[rel] = list.length;
    }
    const payload = {
      note: 'Temporary Issue #245 ratchet caps for Lots 1/2/4; unlisted files enforce 0. Deleted in Lot 5.',
      caps,
    };
    fs.writeFileSync(RATCHET_PATH, `${JSON.stringify(payload, null, 2)}\n`);
    console.log(
      `[blind-sleeps] Wrote ratchet (${Object.keys(caps).length} files, ${result.totalUnannotated} unannotated hits).`
    );
    return;
  }

  if (args.has('--json')) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (result.failures.length) {
    console.error('[blind-sleeps] FAIL:');
    for (const f of result.failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(
    `[blind-sleeps] OK (${result.filesScanned} files, ${result.totalUnannotated}/${result.totalCap} ratcheted, ${result.allowedTotal} sleep-allow).`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
