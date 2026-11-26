#!/usr/bin/env node
/**
 * Single Source of Truth (SSOT) build & runtime version metadata generator for Iron Bastion.
 * Combines `package.json` SemVer with live Git metadata and optional deploy release timestamps.
 * Never includes local filesystem paths, LAN IPs, or personal Git author/email fields.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanIso, cleanStr } from '../../src/core/buildVersion.js';

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_O2SWITCH_URL = 'https://2026-pydbsrt.fr/iron-bastion/';
const ALLOWED_ENVS = new Set(['local', 'local-docker', 'ci', 'production', 'unknown']);

function runGit(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

function readPackageMeta(repoRoot) {
  try {
    const raw = fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8');
    const pkg = JSON.parse(raw);
    return {
      name: typeof pkg.name === 'string' && pkg.name ? pkg.name : 'iron-bastion',
      version: typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0',
    };
  } catch {
    return { name: 'iron-bastion', version: '0.0.0' };
  }
}

/** Collects sanitized build/release metadata for the current repository state. */
export function collectBuildVersion({
  repoRoot = DEFAULT_REPO_ROOT,
  env = 'local',
  releaseId = '',
  deployedAt = '',
} = {}) {
  const pkg = readPackageMeta(repoRoot);
  const safeEnv = ALLOWED_ENVS.has(env) ? env : 'local';
  const commitSha = runGit(['rev-parse', 'HEAD'], repoRoot);
  const commitShort = commitSha ? commitSha.slice(0, 7) : runGit(['rev-parse', '--short=7', 'HEAD'], repoRoot);
  const commitDateRaw = runGit(['log', '-1', '--format=%cI'], repoRoot);
  const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot);
  const gitDescribe = runGit(['describe', '--tags', '--always', '--dirty'], repoRoot);
  const dirty = runGit(['status', '--porcelain'], repoRoot).length > 0;
  const isProd = safeEnv === 'production';
  const resolvedReleaseId = cleanStr(releaseId || (isProd ? '' : 'local-dev'), 32);

  return {
    name: cleanStr(pkg.name, 48),
    version: cleanStr(pkg.version, 32),
    env: safeEnv,
    releaseId: resolvedReleaseId,
    deployedAt: isProd ? cleanIso(deployedAt || new Date().toISOString()) : null,
    commitSha: cleanStr(commitSha, 40),
    commitShort: cleanStr(commitShort, 12),
    commitDate: cleanIso(commitDateRaw),
    branch: cleanStr(branch, 64),
    gitDescribe: cleanStr(gitDescribe, 64),
    dirty,
  };
}

/** Formats a concise single-line summary for CLI commands. */
export function formatCliSummary(info) {
  const dirtyMark = info.dirty ? '*' : '';
  const refPart = info.branch ? `${info.branch}@${info.commitShort || 'unknown'}${dirtyMark}` : info.commitShort;
  const commitDate = info.commitDate || 'unknown-date';
  const relPart = info.deployedAt ? ` | release=${info.releaseId} deployed=${info.deployedAt}` : '';
  return `${info.name} v${info.version} [${info.env}] ${refPart} (commit ${commitDate})${relPart}`;
}

/** Fetches remote `version.json` and compares it against local build metadata. */
export async function compareProductionUrl(prodUrl, localInfo, { fetchImpl = globalThis.fetch } = {}) {
  const cleanUrl = `${prodUrl.replace(/\/+$/, '')}/version.json`;
  const res = await fetchImpl(cleanUrl, { headers: { 'Cache-Control': 'no-cache' } });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${cleanUrl}`);
  }
  const prod = await res.json();
  if (!prod || typeof prod !== 'object' || !prod.version || !prod.commitShort) {
    throw new Error(`Invalid version.json payload from ${cleanUrl}`);
  }
  const sameCommit = Boolean(
    prod.commitShort && localInfo.commitShort && prod.commitShort === localInfo.commitShort
  );
  const syncTag = sameCommit
    ? localInfo.dirty
      ? 'IN SYNC (local dirty)'
      : 'IN SYNC'
    : 'DRIFT (prod != local HEAD)';
  return {
    prod,
    local: localInfo,
    sameCommit,
    syncTag,
    lines: [`Prod  : ${formatCliSummary(prod)}`, `Local : ${formatCliSummary(localInfo)}`, `Status: ${syncTag}`],
  };
}

/** Parses CLI flags for `scripts/lib/build_version.mjs`. */
export function parseBuildVersionArgs(argv) {
  const opts = {
    env: 'local',
    releaseId: '',
    deployedAt: '',
    out: '',
    format: 'json',
    compareUrl: '',
    compareProd: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--env' && argv[i + 1]) opts.env = argv[++i];
    else if (a === '--release-id' && argv[i + 1]) opts.releaseId = argv[++i];
    else if (a === '--deployed-at' && argv[i + 1]) opts.deployedAt = argv[++i];
    else if (a === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (a === '--format' && argv[i + 1]) opts.format = argv[++i];
    else if (a === '--compare-url' && argv[i + 1]) opts.compareUrl = argv[++i];
    else if (a === '--compare-prod') opts.compareProd = true;
  }
  return opts;
}

/** Executes the build_version CLI with optional dependency injection for testing. */
export async function runBuildVersionCli(
  argv = process.argv.slice(2),
  {
    repoRoot = DEFAULT_REPO_ROOT,
    envMap = process.env,
    fetchImpl = globalThis.fetch,
    stdout = process.stdout,
  } = {}
) {
  const opts = parseBuildVersionArgs(argv);
  const info = collectBuildVersion({
    repoRoot,
    env: opts.env,
    releaseId: opts.releaseId,
    deployedAt: opts.deployedAt,
  });

  const targetCompareUrl =
    opts.compareUrl || (opts.compareProd ? envMap.O2SWITCH_URL || DEFAULT_O2SWITCH_URL : '');
  if (targetCompareUrl) {
    const cmp = await compareProductionUrl(targetCompareUrl, info, { fetchImpl });
    stdout.write(`${cmp.lines.join('\n')}\n`);
    return cmp;
  }

  const payload = JSON.stringify(info, null, 2) + '\n';
  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, payload, 'utf8');
    return info;
  }

  stdout.write(opts.format === 'line' ? `${formatCliSummary(info)}\n` : payload);
  return info;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runBuildVersionCli().catch((err) => {
    console.error(`build_version failed: ${err.message}`);
    process.exit(1);
  });
}
