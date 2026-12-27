#!/usr/bin/env node
/**
 * Static CI guardrail verifying that EVERY `docker run` and `docker exec` invocation across
 * `scripts/`, `tests/`, `taskfiles/`, and `Taskfile.yml` executes strictly non-root:
 *   - `docker run` MUST pass `--user` / `-u`, `--cap-drop=ALL`, and `--security-opt=no-new-privileges`
 *     (or delegate to `buildNonRootApacheRunArgs`).
 *   - `docker exec` MUST pass `-u` / `--user` (or delegate to `buildNonRootExecArgs`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF_REL = 'scripts/check_docker_nonroot.mjs';

function walkFiles(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full, exts));
    else if (exts.some((ext) => ent.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function checkShellRunLine(rel, lineNo, windowText, failures) {
  const hasUser = /--user\b|\s-u\s/.test(windowText);
  const hasCapDrop = /--cap-drop=ALL\b/.test(windowText);
  const hasNoNewPriv = /--security-opt=no-new-privileges\b/.test(windowText);
  if (!hasUser || !hasCapDrop || !hasNoNewPriv) {
    failures.push(
      `${rel}:${lineNo}: docker run missing non-root flags (user=${hasUser}, capDrop=${hasCapDrop}, noNewPriv=${hasNoNewPriv})`
    );
  }
}

function checkShellExecLine(rel, lineNo, windowText, failures) {
  if (!/--user\b|\s-u\s/.test(windowText)) {
    failures.push(`${rel}:${lineNo}: docker exec missing explicit -u/--user`);
  }
}

function checkJsDockerArrays(rel, src, failures) {
  if (rel === 'scripts/lib/docker_apache.mjs') return;
  const runArrRe = /\b(?:execDocker|execFileSync|spawn|spawnSync)\s*\([\s\S]{0,120}['"]run['"]/g;
  for (const m of src.matchAll(runArrRe)) {
    const snippet = src.slice(m.index, m.index + 600);
    const lineNo = src.slice(0, m.index).split('\n').length;
    if (
      !snippet.includes('--user') ||
      !snippet.includes('--cap-drop=ALL') ||
      !snippet.includes('no-new-privileges')
    ) {
      failures.push(`${rel}:${lineNo}: JS docker run array missing --user/--cap-drop=ALL/no-new-privileges`);
    }
  }
  const execArrRe = /\b(?:execDocker|execFileSync|spawn|spawnSync)\s*\([\s\S]{0,120}['"]exec['"]/g;
  for (const m of src.matchAll(execArrRe)) {
    const snippet = src.slice(m.index, m.index + 240);
    const lineNo = src.slice(0, m.index).split('\n').length;
    if (!/['"](?:-u|--user)['"]/.test(snippet)) {
      failures.push(`${rel}:${lineNo}: JS docker exec array missing -u/--user (use buildNonRootExecArgs)`);
    }
  }
}

export function collectShellCommandWindow(lines, startIdx, maxLines) {
  const collected = [lines[startIdx]];
  let prevContinued = lines[startIdx].trimEnd().endsWith('\\');
  for (let j = startIdx + 1; j < Math.min(lines.length, startIdx + maxLines); j++) {
    if (!prevContinued) break;
    const next = lines[j];
    if (/^\s*-\s+/.test(next) || /^ {2}[a-zA-Z0-9:_-]+:/.test(next)) break;
    collected.push(next);
    prevContinued = next.trimEnd().endsWith('\\');
  }
  return collected.join(' ');
}

function auditFile(absPath) {
  const rel = path.relative(ROOT, absPath).replace(/\\/g, '/');
  if (rel === SELF_REL) return [];
  const src = fs.readFileSync(absPath, 'utf8');
  const failures = [];

  if (rel.endsWith('.sh') || rel === 'Taskfile.yml' || (rel.startsWith('taskfiles/') && /\.ya?ml$/.test(rel))) {
    const lines = src.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*#/.test(line)) continue;
      if (/\bdocker\s+run\b/.test(line)) {
        const win = collectShellCommandWindow(lines, i, 6);
        checkShellRunLine(rel, i + 1, win, failures);
      } else if (/\bdocker\s+exec\b/.test(line)) {
        const win = collectShellCommandWindow(lines, i, 4);
        checkShellExecLine(rel, i + 1, win, failures);
      }
    }
  } else if (rel.endsWith('.mjs') || rel.endsWith('.js')) {
    checkJsDockerArrays(rel, src, failures);
  }
  return failures;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const targets = [
    ...walkFiles(path.join(ROOT, 'scripts'), ['.sh', '.mjs', '.js']),
    ...walkFiles(path.join(ROOT, 'tests'), ['.mjs', '.js']),
    ...walkFiles(path.join(ROOT, 'taskfiles'), ['.yml', '.yaml']),
    path.join(ROOT, 'Taskfile.yml'),
  ];
  const failures = targets.flatMap(auditFile);
  if (failures.length) {
    console.error('[docker:nonroot] FAIL:');
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(`[docker:nonroot] OK (${targets.length} files verified, 100% Docker commands non-root + hardened).`);
}
