#!/usr/bin/env node
/**
 * Static CI guardrail against blind `sleep(...)` and manual delay polling across JS/MJS,
 * Python, PHP, Rust, Shell, Taskfile.yml, and GitHub workflows (Issue #245).
 *
 * Allowed explicit annotations (lexical comment ONLY on the same line, or on an immediately
 * preceding comment-only line):
 *   `sleep-allow: <bench-window|anti-bruteforce|blender-job-poll|daemon-tick|frame-yield>`
 *
 * Scope: walks the entire repository root (excluding vendor/dist/docs/benchmarks/cache/assets),
 * including `tests/check_blind_sleeps.test.mjs` (only this script itself is excluded).
 *
 * Temporary migration ratchet (`scripts/blind_sleeps_ratchet.json`, deleted in Lot 5):
 * quantitative per-file cap (`actual <= cap`) for not-yet-migrated Lots 1/2/4 files; unlisted
 * files (including `tests/`, `Taskfile.yml`, `.github/workflows/`, and any newly added file)
 * enforce strict `0`. Note: quantitative cap does not fingerprint individual historic lines
 * and is intentionally temporary until Lot 5 locks the entire repo to strict `0`.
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
  '.cache',
  'coverage',
  'assets',
  'assets-src',
  'replays',
]);
const SCAN_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.py', '.php', '.rs', '.sh', '.yml', '.yaml']);
const JS_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts']);
const SH_EXTS = new Set(['.sh', '.yml', '.yaml']);
const ALLOW_RE = /sleep-allow:\s*([a-z0-9-]+)/i;

function walkRepo(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkRepo(full));
    else if (SCAN_EXTS.has(path.extname(ent.name)) || ent.name === 'Taskfile.yml') out.push(full);
  }
  return out;
}

function consumeLineComment(src, start, codeOut, commentOut) {
  let i = start;
  while (i < src.length && src[i] !== '\n') {
    commentOut.push(src[i]);
    i++;
  }
  if (i < src.length) {
    codeOut.push('\n');
    commentOut.push('\n');
    i++;
  }
  return i;
}

function consumeBlockComment(src, start, codeOut, commentOut) {
  let i = start;
  while (i < src.length) {
    if (src[i] === '*' && src[i + 1] === '/') return i + 2;
    if (src[i] === '\n') codeOut.push('\n');
    commentOut.push(src[i]);
    i++;
  }
  return i;
}

function consumeStringLiteral(src, start, quote, codeOut, commentOut) {
  codeOut.push(quote);
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\' && i + 1 < src.length) {
      if (src[i + 1] === '\n') {
        codeOut.push('\n');
        commentOut.push('\n');
      }
      i += 2;
      continue;
    }
    if (ch === quote) {
      codeOut.push(quote);
      return i + 1;
    }
    if (ch === '\n') {
      codeOut.push('\n');
      commentOut.push('\n');
    }
    i++;
  }
  return i;
}

function quoteCharsForExt(ext) {
  if (JS_EXTS.has(ext)) return `'"\``;
  return ext === '.rs' ? '"' : `'"`;
}

/**
 * Strip string literals and extract lexical comments into parallel per-line arrays.
 * Preserves exact 1:1 line numbers so `codeLines` never contains comment/string text
 * and `commentLines` contains ONLY authentic lexical comments.
 * @param {string} ext
 * @param {string} src
 */
function lexSource(ext, src) {
  const slashComments = JS_EXTS.has(ext) || ext === '.php' || ext === '.rs';
  const hashComments = ext === '.py' || ext === '.php' || SH_EXTS.has(ext);
  const quotes = quoteCharsForExt(ext);
  const codeOut = [];
  const commentOut = [];
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1] || '';
    if (slashComments && ch === '/' && next === '/') {
      i = consumeLineComment(src, i + 2, codeOut, commentOut);
    } else if (slashComments && ch === '/' && next === '*') {
      i = consumeBlockComment(src, i + 2, codeOut, commentOut);
    } else if (hashComments && ch === '#') {
      i = consumeLineComment(src, i + 1, codeOut, commentOut);
    } else if (quotes.includes(ch)) {
      i = consumeStringLiteral(src, i, ch, codeOut, commentOut);
    } else {
      codeOut.push(ch);
      if (ch === '\n') commentOut.push('\n');
      i++;
    }
  }
  return { codeLines: codeOut.join('').split('\n'), commentLines: commentOut.join('').split('\n') };
}

function collectNamedTimerAliases(specList, sepRe, aliases) {
  for (const part of specList.split(',')) {
    const m = part.trim().match(sepRe);
    if (m) aliases.add(m[1] || 'setTimeout');
  }
}

function detectTimersPromisesAliases(rawSrc) {
  const aliases = new Set();
  const nsAliases = new Set();
  const importRe = /import\s+([^;]+?)\s+from\s+['"](?:node:)?timers\/promises['"]/g;
  for (const m of rawSrc.matchAll(importRe)) {
    const named = m[1].match(/\{([^}]+)\}/);
    if (named) {
      collectNamedTimerAliases(named[1], /^setTimeout(?:\s+as\s+([A-Za-z_$][\w$]*))?$/, aliases);
      continue;
    }
    const ns = m[1].match(/(?:^|\*+\s+as\s+)([A-Za-z_$][\w$]*)/);
    if (ns) nsAliases.add(ns[1]);
  }
  const reqRe = /(?:const|let|var)\s+\{([^}]+)\}\s*=\s*require\s*\(\s*['"](?:node:)?timers\/promises['"]\s*\)/g;
  for (const m of rawSrc.matchAll(reqRe)) {
    collectNamedTimerAliases(m[1], /^setTimeout(?:\s*:\s*([A-Za-z_$][\w$]*))?$/, aliases);
  }
  return { aliases, nsAliases };
}

const PROMISE_DIRECT_TIMEOUT_RE = /\bsetTimeout\s*\(\s*([A-Za-z_$][\w$]*)\b/g;
const PROMISE_ARROW_TIMEOUT_RE = /\bsetTimeout\s*\(\s*\(\s*\)\s*=>\s*\{?\s*([A-Za-z_$][\w$]*)\s*\(\s*\)/g;
const CALL_IDENT_RE = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g;
const NS_SETTIMEOUT_RE = /\b([A-Za-z_$][\w$]*)\s*\.\s*setTimeout\s*\(/g;

function isPromiseSetTimeoutBlock(codeLines, idx) {
  const line = codeLines[idx];
  if (!/\bnew\s+Promise\s*\(/.test(line)) return false;
  const win = codeLines.slice(idx, Math.min(codeLines.length, idx + 8)).join(' ');
  if (!/\bsetTimeout\s*\(/.test(win) || /\bclearTimeout\s*\(/.test(win)) return false;
  const paramMatch = win.match(/\bnew\s+Promise\s*\(\s*(?:async\s*)?(?:\(\s*)?([A-Za-z_$][\w$]*)/);
  const resName = paramMatch ? paramMatch[1] : 'r';
  for (const m of win.matchAll(PROMISE_DIRECT_TIMEOUT_RE)) {
    if (m[1] === resName) return true;
  }
  for (const m of win.matchAll(PROMISE_ARROW_TIMEOUT_RE)) {
    if (m[1] === resName) return true;
  }
  return false;
}

function matchTimersPromiseCall(line, { aliases, nsAliases }) {
  if (aliases.size) {
    for (const m of line.matchAll(CALL_IDENT_RE)) {
      if (aliases.has(m[1])) return 'js:timers-promises';
    }
  }
  if (nsAliases.size) {
    for (const m of line.matchAll(NS_SETTIMEOUT_RE)) {
      if (nsAliases.has(m[1])) return 'js:timers-promises';
    }
  }
  return null;
}

function matchJsLine(codeLines, idx, timerBindings) {
  const line = codeLines[idx];
  if (/\b(?:const|let|var)\s+sleep\s*=|function\s+sleep\s*\(/.test(line)) return null;
  if (/(?<![.\w$])sleep\s*\(/.test(line)) return 'js:sleep()';
  const tp = matchTimersPromiseCall(line, timerBindings);
  if (tp) return tp;
  return isPromiseSetTimeoutBlock(codeLines, idx) ? 'js:promise-setTimeout' : null;
}

const NON_JS_RULES = [
  { match: (ext) => ext === '.py', re: /\b(?:time|asyncio)\.sleep\s*\(/, kind: 'py:sleep()' },
  {
    match: (ext) => ext === '.php',
    re: /(?<![:>\w$])(?:usleep|sleep|time_nanosleep|time_sleep_until)\s*\(/,
    kind: 'php:sleep()',
  },
  { match: (ext) => ext === '.rs', re: /\b(?:thread::sleep|tokio::time::sleep)\s*\(/, kind: 'rs:sleep()' },
  { match: (ext) => SH_EXTS.has(ext), re: /(?:^|[;&|]\s*|\s)sleep\s+[0-9.$]/, kind: 'sh:sleep' },
];

function matchLineKind(ext, codeLines, idx, timerBindings) {
  if (JS_EXTS.has(ext)) return matchJsLine(codeLines, idx, timerBindings);
  const rule = NON_JS_RULES.find((r) => r.match(ext));
  return rule && rule.re.test(codeLines[idx]) ? rule.kind : null;
}

function checkAllowAnnotation(codeLines, commentLines, idx) {
  const same = (commentLines[idx] || '').match(ALLOW_RE);
  if (same) return same[1].toLowerCase();
  if (idx > 0 && !(codeLines[idx - 1] || '').trim()) {
    const prev = (commentLines[idx - 1] || '').match(ALLOW_RE);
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
  const { codeLines, commentLines } = lexSource(ext, src);
  const rawLines = src.split('\n');
  const timerBindings = JS_EXTS.has(ext) ? detectTimersPromisesAliases(src) : null;
  const violations = [];
  const invalidAllows = [];
  let allowedCount = 0;

  for (let i = 0; i < codeLines.length; i++) {
    if (!codeLines[i].trim()) continue;
    const kind = matchLineKind(ext, codeLines, i, timerBindings);
    if (!kind) continue;
    const tag = checkAllowAnnotation(codeLines, commentLines, i);
    if (!tag) {
      violations.push({ rel, line: i + 1, kind, code: (rawLines[i] || '').trim().slice(0, 100) });
    } else if (ALLOWED_CATEGORIES.has(tag)) {
      allowedCount++;
    } else {
      invalidAllows.push({ rel, line: i + 1, kind, tag });
    }
  }
  return { violations, invalidAllows, allowedCount };
}

function loadRatchet() {
  if (!fs.existsSync(RATCHET_PATH)) return {};
  const data = JSON.parse(fs.readFileSync(RATCHET_PATH, 'utf8'));
  return data.caps || {};
}

export function runAudit(rootDir = ROOT, { ratchetCaps = null } = {}) {
  const caps = ratchetCaps ?? loadRatchet();
  const files = walkRepo(rootDir).sort();
  const byFile = {};
  const invalidAllows = [];
  let allowedTotal = 0;

  for (const abs of files) {
    const rel = path.relative(rootDir, abs).replace(/\\/g, '/');
    if (rel === SELF_REL) continue;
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
      note: 'Temporary Issue #245 quantitative per-file ratchet caps for Lots 1/2/4 (no line fingerprints; deleted in Lot 5). Unlisted files enforce strict 0.',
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
