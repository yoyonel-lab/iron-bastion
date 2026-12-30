#!/usr/bin/env node
/**
 * Automated, deterministic 0-LLM UI/UX audit runner wrapping the pinned
 * `impeccable@4.13.22` Rust engine binary (`engine-v0.1.57`).
 *
 * Pure Node ESM (`node:*` builtins only, zero npm deps, zero blind sleeps).
 * Security guarantees:
 * - Fail-closed SHA-256 verification before any binary execution (no symlinks).
 * - Telemetry forcibly disabled (`config.json` + env flags).
 * - Loopback-only ephemeral static HTTP server with `realpath` confinement.
 * - Repo-relative URI normalization in SARIF 2.1.0 / GitHub annotations.
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const IMPECCABLE_CLI_VERSION = '4.13.22';
export const ENGINE_VERSION = '0.1.57';
export const DEFAULT_DOWNLOAD_BASE = 'https://github.com/pbakaus/impeccable/releases/download';
export const DOCS_BASE_PREFIX = '/iron-bastion/docs';

export const ENGINE_ASSETS = Object.freeze({
  'linux-x64': Object.freeze({
    asset: 'impeccable-linux-x64',
    sha256: '1517e176bb5c6ffe4cbec115daf160d5bb993fc612d3fba942ab873de1eb5f3a',
    exe: 'impeccable',
  }),
  'linux-arm64': Object.freeze({
    asset: 'impeccable-linux-arm64',
    sha256: '49061c2d74369e7c86896f0e4a1ee78481c2640f11cfd8c963c9293980c09f99',
    exe: 'impeccable',
  }),
  'darwin-arm64': Object.freeze({
    asset: 'impeccable-darwin-arm64',
    sha256: '3ce4718bc8d239c6f270d37efec5d137fe106d83875b7e69591d48517ece15cf',
    exe: 'impeccable',
  }),
  'darwin-x64': Object.freeze({
    asset: 'impeccable-darwin-x64',
    sha256: 'c25e4df20461439e8febfb9b7c257e5792699b2217bb3c664a2cf44577e49d3d',
    exe: 'impeccable',
  }),
  'windows-x64': Object.freeze({
    asset: 'impeccable-windows-x64.exe',
    sha256: '0cbb395f0543e1d68fa7b5b56a8eb95e1bf6c15d6ad22b8ada87a8e377ca0304',
    exe: 'impeccable.exe',
  }),
});

export const P0_GATE_RULES = new Set([
  'script-error',
  'content-hidden-at-rest',
  'low-contrast',
  'skipped-heading',
  'broken-image',
  'text-occlusion',
  'text-overflow',
  'first-viewport-column-overflow',
  'gray-on-color',
  'unused-ignore',
]);

export const APP_LIVE_ROUTES = ['index.html', 'presentation.html', 'bgm.html'];
export const DOCS_LIVE_ROUTES = [
  'iron-bastion/docs/index.html',
  'iron-bastion/docs/reference/benchmarks-mobiles.html',
  'iron-bastion/docs/labo/graphe-coherence-architecture.html',
];
export const DEFAULT_UNUSED_IGNORE_TARGETS = [
  'index.html',
  'presentation.html',
  'bgm.html',
  'styles',
  'api/assets/dashboard.css',
  'docs/.vitepress/theme',
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonld': 'application/ld+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.bin': 'application/octet-stream',
  '.ibtx': 'application/octet-stream',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.mid': 'audio/midi',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

const VALID_MODES = new Set(['live', 'static']);
const VALID_FAIL_ON = new Set(['p0', 'all', 'none']);
const VALID_FORMATS = new Set(['text', 'json', 'sarif', 'github']);
const VIEWPORT_RE = /^([1-9]\d{1,4})x([1-9]\d{1,4})$/;
const URL_PREFIX_RE = /^(?:https?|file):\/\//i;
const DOCS_ROUTE_PREFIX = `${DOCS_BASE_PREFIX.replace(/^\/+/, '')}/`;

const FLAG_VALUE_KEYS = {
  '--mode': 'mode',
  '--viewport': 'viewport',
  '--concurrency': 'concurrency',
  '--fail-on': 'failOn',
  '--format': 'format',
  '--sarif-out': 'sarifOut',
  '--json-out': 'jsonOut',
  '--timeout-ms': 'timeoutMs',
  '--summary-file': 'summaryFile',
};

const FLAG_BOOL_KEYS = {
  '--no-unused-ignores': ['unusedIgnores', false],
  '--no-advisory': ['advisory', false],
  '--help': ['help', true],
  '-h': ['help', true],
};

function defaultConcurrency(env = process.env) {
  if (env.CI) return 2;
  return Math.min(3, Math.max(1, Math.floor(os.cpus().length / 2)));
}

function parsePositiveInt(raw, flagName) {
  const num = Number.parseInt(raw, 10);
  if (!Number.isInteger(num) || num <= 0 || String(num) !== raw.trim()) {
    throw new Error(`Invalid integer for ${flagName}: ${raw}`);
  }
  return num;
}

function parseViewport(raw) {
  const match = VIEWPORT_RE.exec(raw);
  if (!match) throw new Error(`Invalid --viewport: ${raw} (expected WxH)`);
  const w = Number.parseInt(match[1], 10);
  const h = Number.parseInt(match[2], 10);
  if (w < 100 || w > 7680 || h < 100 || h > 4320) {
    throw new Error(`Invalid --viewport: ${raw} (bounds 100..7680 x 100..4320)`);
  }
  return `${w}x${h}`;
}

function validateCliOptions(opts, env = process.env) {
  if (!VALID_MODES.has(opts.mode)) throw new Error(`Invalid --mode: ${opts.mode}`);
  if (!VALID_FAIL_ON.has(opts.failOn)) throw new Error(`Invalid --fail-on: ${opts.failOn}`);
  if (!VALID_FORMATS.has(opts.format)) throw new Error(`Invalid --format: ${opts.format}`);
  opts.viewport = parseViewport(opts.viewport);
  if (opts.concurrency !== null) opts.concurrency = parsePositiveInt(String(opts.concurrency), '--concurrency');
  if (opts.timeoutMs !== null) opts.timeoutMs = parsePositiveInt(String(opts.timeoutMs), '--timeout-ms');
  opts.concurrency = opts.concurrency ?? defaultConcurrency(env);
  opts.timeoutMs = opts.timeoutMs ?? 45000;
  return opts;
}

function consumeFlagToken(argv, idx, opts) {
  const arg = argv[idx];
  if (arg === '--target') {
    if (idx + 1 >= argv.length) throw new Error('Missing value for --target');
    opts.targets.push(argv[idx + 1]);
    return idx + 2;
  }
  if (Object.hasOwn(FLAG_VALUE_KEYS, arg)) {
    if (idx + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
    opts[FLAG_VALUE_KEYS[arg]] = argv[idx + 1];
    return idx + 2;
  }
  if (Object.hasOwn(FLAG_BOOL_KEYS, arg)) {
    const [key, val] = FLAG_BOOL_KEYS[arg];
    opts[key] = val;
    return idx + 1;
  }
  if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
  opts.targets.push(arg);
  return idx + 1;
}

/**
 * Parse CLI arguments for `scripts/ui_detect.mjs`.
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 */
export function parseCliArgs(argv, env = process.env) {
  const opts = {
    mode: 'live',
    viewport: '1280x800',
    concurrency: null,
    failOn: 'p0',
    format: 'text',
    sarifOut: null,
    jsonOut: null,
    summaryFile: null,
    unusedIgnores: true,
    advisory: true,
    timeoutMs: null,
    help: false,
    targets: [],
  };

  let idx = 0;
  while (idx < argv.length) {
    if (argv[idx] === '--') {
      opts.targets.push(...argv.slice(idx + 1));
      break;
    }
    idx = consumeFlagToken(argv, idx, opts);
  }
  return validateCliOptions(opts, env);
}

/**
 * Resolve the pinned engine asset descriptor for a platform/arch pair.
 * @param {string} [platform]
 * @param {string} [arch]
 */
export function resolveEngineSpec(platform = process.platform, arch = process.arch) {
  const osKey = platform === 'win32' ? 'windows' : platform;
  const spec = ENGINE_ASSETS[`${osKey}-${arch}`];
  if (!spec) {
    throw new Error(`Unsupported platform/arch for impeccable engine v${ENGINE_VERSION}: ${platform}-${arch}`);
  }
  return { key: `${osKey}-${arch}`, ...spec };
}

/**
 * Compute lowercase hexadecimal SHA-256 digest of a Buffer or Uint8Array.
 * @param {Buffer|Uint8Array} data
 */
export function computeSha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function writeFileAtomic(targetPath, content, mode = 0o644) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.part.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, { mode });
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {}
    throw err;
  }
}

const MAX_ENGINE_BYTES = 128 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 30000;
const MAX_STDOUT_BYTES = 32 * 1024 * 1024;
const MAX_STDERR_BYTES = 256 * 1024;
const SARIF_LEVEL_RANK = { note: 0, warning: 1, error: 2 };

/**
 * Fail-closed SHA-256 verification of the engine binary before EVERY execution.
 * Rejects symlinks and non-regular files, always hashes bytes on disk, and writes
 * the `.verified` stamp purely as an audit trace (never trusted to bypass hashing).
 * @param {string} binPath
 * @param {string} expectedSha256
 * @param {string|null} stampPath
 * @param {{ platform?: string }} [options]
 */
export function verifyBinarySha256(binPath, expectedSha256, stampPath, { platform = process.platform } = {}) {
  const linkStat = fs.lstatSync(binPath);
  if (linkStat.isSymbolicLink()) {
    throw new Error(`Refusing symlinked impeccable engine binary: ${binPath}`);
  }
  if (!linkStat.isFile()) {
    throw new Error(`Expected regular file for impeccable engine binary: ${binPath}`);
  }
  const actual = computeSha256Hex(fs.readFileSync(binPath));
  if (actual !== expectedSha256) {
    throw new Error(`SHA-256 mismatch for ${binPath}: expected ${expectedSha256}, got ${actual}`);
  }
  if (platform !== 'win32') fs.chmodSync(binPath, 0o755);
  if (stampPath) writeFileAtomic(stampPath, `${expectedSha256} ${linkStat.size}\n`, 0o644);
  return { verified: true, cached: false };
}

async function readCappedStream(body, maxBytes, url) {
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel(`exceeded ${maxBytes} bytes`).catch(() => {});
        throw new Error(`Downloaded binary exceeds max size (${total} > ${maxBytes} bytes): ${url}`);
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  } finally {
    reader.releaseLock?.();
  }
}

async function downloadEngineBuffer(fetchImpl, url, maxBytes = MAX_ENGINE_BYTES) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`Failed to download impeccable engine v${ENGINE_VERSION} (${res.status}): ${url}`);
  }
  const rawLen = res.headers?.get?.('content-length');
  const declared = rawLen ? Number.parseInt(rawLen, 10) : 0;
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`Downloaded binary exceeds max size (${declared} > ${maxBytes} bytes): ${url}`);
  }
  if (res.body && typeof res.body.getReader === 'function') {
    return readCappedStream(res.body, maxBytes, url);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw new Error(`Downloaded binary exceeds max size (${buf.byteLength} > ${maxBytes} bytes): ${url}`);
  }
  return buf;
}

/**
 * Ensure the pinned `impeccable` engine binary is present and SHA-256 verified.
 * @param {object} [options]
 */
export async function ensureEngineBinary({
  homeDir = process.env.IMPECCABLE_HOME || path.join(os.homedir(), '.impeccable'),
  platform = process.platform,
  arch = process.arch,
  fetchImpl = globalThis.fetch,
  env = process.env,
  downloadBase = DEFAULT_DOWNLOAD_BASE,
  expectedSha256 = null,
  maxBytes = MAX_ENGINE_BYTES,
} = {}) {
  const spec = resolveEngineSpec(platform, arch);
  const digest = expectedSha256 || spec.sha256;
  if (env.IMPECCABLE_BIN) {
    const customPath = path.resolve(env.IMPECCABLE_BIN);
    if (!fs.existsSync(customPath)) {
      throw new Error(`IMPECCABLE_BIN does not exist: ${customPath}`);
    }
    verifyBinarySha256(customPath, digest, null, { platform });
    return customPath;
  }

  const binPath = path.join(homeDir, 'bin', ENGINE_VERSION, spec.exe);
  const stampPath = `${binPath}.verified`;
  if (fs.existsSync(binPath)) {
    verifyBinarySha256(binPath, digest, stampPath, { platform });
    return binPath;
  }

  if (typeof fetchImpl !== 'function') {
    throw new Error('fetchImpl is required to download missing impeccable engine binary');
  }
  const url = `${downloadBase}/engine-v${ENGINE_VERSION}/${spec.asset}`;
  const buf = await downloadEngineBuffer(fetchImpl, url, maxBytes);
  const actual = computeSha256Hex(buf);
  if (actual !== digest) {
    throw new Error(`Downloaded binary SHA-256 mismatch for ${spec.asset}: expected ${digest}, got ${actual}`);
  }
  writeFileAtomic(binPath, buf, platform === 'win32' ? 0o644 : 0o755);
  writeFileAtomic(stampPath, `${digest} ${buf.byteLength}\n`, 0o644);
  return binPath;
}

/**
 * Ensure telemetry is disabled in `<homeDir>/config.json` without clobbering unrelated keys.
 * Rejects symlinks and reports malformed JSON with file context.
 * @param {string} homeDir
 */
export function ensureTelemetryDisabled(homeDir) {
  const configPath = path.join(homeDir, 'config.json');
  let existing = {};
  if (fs.existsSync(configPath)) {
    const stat = fs.lstatSync(configPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Refusing non-regular impeccable config file: ${configPath}`);
    }
    const raw = fs.readFileSync(configPath, 'utf8').trim();
    if (raw) {
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        throw new Error(`Invalid JSON in impeccable config ${configPath}: ${err.message}`, { cause: err });
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed;
    }
  }
  if (existing.telemetry === false && existing.telemetryAnswered === 1) return configPath;
  const next = { ...existing, telemetry: false, telemetryAnswered: 1 };
  writeFileAtomic(configPath, `${JSON.stringify(next, null, 2)}\n`, 0o600);
  return configPath;
}

/**
 * Build child process env forcing telemetry off and isolating `IMPECCABLE_HOME`.
 * @param {string} homeDir
 * @param {NodeJS.ProcessEnv} [baseEnv]
 */
export function buildEngineEnv(homeDir, baseEnv = process.env) {
  return {
    ...baseEnv,
    IMPECCABLE_HOME: homeDir,
    IMPECCABLE_TELEMETRY: '0',
    DO_NOT_TRACK: '1',
  };
}

function sendHttpStatus(res, status, message, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(message);
}

function resolveCandidateFile(baseDir, rawRel) {
  const normalized = rawRel.replace(/^[/\\]+/, '');
  const rawSegments = normalized.split(/[/\\]/).filter(Boolean);
  if (rawSegments.includes('..')) return { status: 403 };

  const joined = path.resolve(baseDir, normalized);
  if (joined !== baseDir && !joined.startsWith(baseDir + path.sep)) return { status: 403 };

  try {
    let candidate = joined;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      candidate = path.join(candidate, 'index.html');
    } else if (!fs.existsSync(candidate) && !path.extname(candidate)) {
      const htmlCandidate = `${candidate}.html`;
      if (fs.existsSync(htmlCandidate)) candidate = htmlCandidate;
    }
    if (!fs.existsSync(candidate)) return { status: 404 };

    const realFile = fs.realpathSync(candidate);
    if (!realFile.startsWith(baseDir + path.sep)) return { status: 403 };
    if (!fs.statSync(realFile).isFile()) return { status: 404 };
    return { status: 200, filePath: realFile };
  } catch {
    return { status: 404 };
  }
}

function mapStaticRequest(pathname, rootReal, docsReal) {
  if (pathname.includes('\0')) return { status: 400 };
  if (pathname === DOCS_BASE_PREFIX || pathname.startsWith(`${DOCS_BASE_PREFIX}/`)) {
    if (!docsReal) return { status: 404 };
    const rel = pathname.slice(DOCS_BASE_PREFIX.length);
    return resolveCandidateFile(docsReal, rel || 'index.html');
  }
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  return resolveCandidateFile(rootReal, rel);
}

function handleStaticRequest(req, res, rootReal, docsReal) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendHttpStatus(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
    return;
  }
  let pathname;
  try {
    const rawPath = String(req.url || '/').split(/[?#]/)[0];
    pathname = decodeURIComponent(rawPath);
  } catch {
    sendHttpStatus(res, 400, 'Bad Request');
    return;
  }
  const mapped = mapStaticRequest(pathname, rootReal, docsReal);
  if (mapped.status !== 200) {
    sendHttpStatus(
      res,
      mapped.status,
      mapped.status === 403 ? 'Forbidden' : mapped.status === 400 ? 'Bad Request' : 'Not Found'
    );
    return;
  }
  const ext = path.extname(mapped.filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(mapped.filePath);
  stream.on('error', () => res.destroy());
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
}

/**
 * Create a loopback-only ephemeral HTTP server with `realpath` confinement.
 * @param {string} rootDir
 * @param {string} [docsDistDir]
 */
export async function createStaticServer(rootDir, docsDistDir = path.join(rootDir, 'docs', '.vitepress', 'dist')) {
  const rootReal = fs.realpathSync(rootDir);
  const docsReal = docsDistDir && fs.existsSync(docsDistDir) ? fs.realpathSync(docsDistDir) : null;
  const server = http.createServer((req, res) => handleStaticRequest(req, res, rootReal, docsReal));

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    server,
    port,
    baseUrl,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Return default live routes for the repository (app + docs if built).
 * @param {string} rootDir
 */
export function resolveDefaultTargets(rootDir) {
  const targets = APP_LIVE_ROUTES.filter((rel) => fs.existsSync(path.join(rootDir, rel)));
  if (fs.existsSync(path.join(rootDir, 'docs', '.vitepress', 'dist', 'index.html'))) {
    targets.push(...DOCS_LIVE_ROUTES);
  }
  return targets;
}

/**
 * Return existing default static targets checked for `--report-unused-ignores`.
 * @param {string} rootDir
 */
export function resolveUnusedIgnoreTargets(rootDir) {
  return DEFAULT_UNUSED_IGNORE_TARGETS.filter((rel) => fs.existsSync(path.join(rootDir, rel)));
}

function safeRealpath(targetPath) {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function toPosixRelative(absPath, rootDir) {
  const rel = path.relative(safeRealpath(rootDir), safeRealpath(absPath));
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

function mapDocsRouteToSource(relAfterDocs, rootDir) {
  const cleanRel = relAfterDocs.replace(/\/+$/, '') || 'index.html';
  const htmlRel = cleanRel.endsWith('.html') ? cleanRel : `${cleanRel}.html`;
  const mdRel = `docs/${htmlRel.slice(0, -5)}.md`;
  if (rootDir && fs.existsSync(path.join(rootDir, mdRel))) return mdRel;
  return `docs/.vitepress/dist/${htmlRel}`;
}

function sanitizeExternalPath(localPath) {
  const base = path.basename(localPath || 'unknown').replace(/[^A-Za-z0-9._-]/g, '_') || 'unknown';
  return `external/${base}`;
}

/**
 * Normalize a finding URI to a repo-relative path without leaking machine-local paths.
 * Paths outside `rootDir` are anonymized as `external/<basename>`.
 * @param {string} rawFile
 * @param {{ baseUrl?: string, rootDir?: string }} [ctx]
 */
export function normalizeTargetUri(rawFile, { baseUrl = '', rootDir = '' } = {}) {
  const input = String(rawFile || 'unknown');
  if (baseUrl && input.startsWith(`${baseUrl}/`)) {
    const rel = input.slice(baseUrl.length + 1).split(/[?#]/)[0];
    if (rel.startsWith(DOCS_ROUTE_PREFIX)) {
      return mapDocsRouteToSource(rel.slice(DOCS_ROUTE_PREFIX.length), rootDir);
    }
    return rel || 'index.html';
  }
  if (URL.canParse(input) && new URL(input).protocol === 'file:') {
    try {
      const localPath = fileURLToPath(input);
      const repoRel = rootDir ? toPosixRelative(localPath, rootDir) : null;
      return repoRel || sanitizeExternalPath(localPath);
    } catch {
      return 'external/unknown';
    }
  }
  if (path.isAbsolute(input)) {
    const repoRel = rootDir ? toPosixRelative(input, rootDir) : null;
    return repoRel || sanitizeExternalPath(input);
  }
  return input.split(path.sep).join('/');
}

/**
 * Classify a finding into `blocking`, `warning`, or `advisory`.
 * @param {object} finding
 */
export function classifyFinding(finding) {
  if (finding?.severity === 'error' || P0_GATE_RULES.has(finding?.antipattern)) return 'blocking';
  if (finding?.advisory === true || finding?.severity === 'advisory') return 'advisory';
  return 'warning';
}

/**
 * Evaluate the CI gate exit code for findings under the selected policy.
 * @param {object[]} findings
 * @param {'p0'|'all'|'none'} [failOn]
 */
export function evaluateGate(findings, failOn = 'p0') {
  if (failOn === 'none') return { blocking: [], exitCode: 0 };
  if (failOn === 'all') {
    const blocking = findings.filter((f) => classifyFinding(f) !== 'advisory');
    return { blocking, exitCode: blocking.length > 0 ? 2 : 0 };
  }
  const blocking = findings.filter((f) => classifyFinding(f) === 'blocking');
  return { blocking, exitCode: blocking.length > 0 ? 2 : 0 };
}

function sarifLevel(finding) {
  const tier = classifyFinding(finding);
  if (tier === 'blocking') return 'error';
  if (tier === 'advisory') return 'note';
  return 'warning';
}

function formatFindingDetail(finding) {
  const snippet = String(finding?.snippet || '').trim();
  const selector = String(finding?.selector || '').trim();
  if (snippet) return selector ? `${snippet} [${selector}]` : snippet;
  return String(finding?.description || finding?.name || finding?.antipattern || 'UI issue').trim();
}

/**
 * Build a SARIF 2.1.0 report from normalized findings.
 * @param {object[]} findings
 * @param {object} [meta]
 */
export function buildSarifReport(findings, meta = {}) {
  const rulesMap = new Map();
  for (const f of findings) {
    const id = String(f.antipattern || 'unknown');
    const level = sarifLevel(f);
    const existing = rulesMap.get(id);
    if (existing) {
      if (SARIF_LEVEL_RANK[level] > SARIF_LEVEL_RANK[existing.defaultConfiguration.level]) {
        existing.defaultConfiguration.level = level;
      }
      continue;
    }
    rulesMap.set(id, {
      id,
      name: String(f.name || id),
      shortDescription: { text: String(f.name || id) },
      fullDescription: { text: String(f.description || f.name || id) },
      defaultConfiguration: { level },
    });
  }

  const results = findings.map((f) => {
    const startLine = Number.isInteger(f.line) && f.line >= 1 ? f.line : 1;
    const messageText = formatFindingDetail(f);
    return {
      ruleId: String(f.antipattern || 'unknown'),
      level: sarifLevel(f),
      message: { text: messageText },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: String(f.file || 'unknown') },
            region: { startLine },
          },
        },
      ],
    };
  });

  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'impeccable-ui-detect',
            version: meta.engineVersion || ENGINE_VERSION,
            informationUri: 'https://github.com/pbakaus/impeccable',
            rules: [...rulesMap.values()],
          },
        },
        results,
      },
    ],
  };
}

function escapeGithubData(value) {
  return String(value ?? '')
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

function escapeGithubProp(value) {
  return escapeGithubData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

/**
 * Format findings as GitHub Actions workflow command annotations.
 * @param {object[]} findings
 */
export function formatGithubAnnotations(findings) {
  const lines = [];
  for (const f of findings) {
    const tier = classifyFinding(f);
    if (tier === 'advisory') continue;
    const cmd = tier === 'blocking' ? 'error' : 'warning';
    const lineNum = Number.isInteger(f.line) && f.line >= 1 ? f.line : 1;
    const props = [
      `file=${escapeGithubProp(f.file || 'unknown')}`,
      `line=${lineNum}`,
      `title=${escapeGithubProp(f.antipattern || 'ui-detect')}`,
    ].join(',');
    const msg = escapeGithubData(formatFindingDetail(f));
    lines.push(`::${cmd} ${props}::${msg}`);
  }
  return lines.join('\n');
}

/**
 * Format a compact Markdown summary (suitable for `$GITHUB_STEP_SUMMARY`).
 * @param {object} report
 */
export function formatMarkdownSummary(report) {
  const { counts, failOn, exitCode, engineVersion, findings } = report;
  const status = exitCode === 0 ? 'PASS' : 'FAIL';
  const rows = [
    `## UI Detect (\`impeccable\` engine \`v${engineVersion}\`) — ${status}`,
    '',
    `- **Policy**: \`--fail-on ${failOn}\` (exit \`${exitCode}\`)`,
    `- **Findings**: \`${counts.total}\` total (\`${counts.blocking}\` blocking, \`${counts.warning}\` warning, \`${counts.advisory}\` advisory)`,
    '',
  ];
  if (findings.length === 0) {
    rows.push('No UI anti-patterns detected.');
    return `${rows.join('\n')}\n`;
  }
  rows.push('| Severity | Rule | Location | Detail |');
  rows.push('| :--- | :--- | :--- | :--- |');
  for (const f of findings.slice(0, 50)) {
    const detail = formatFindingDetail(f).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
    rows.push(`| ${classifyFinding(f)} | \`${f.antipattern}\` | \`${f.file}:${f.line || 1}\` | ${detail} |`);
  }
  return `${rows.join('\n')}\n`;
}

/**
 * Format human-readable CLI summary output.
 * @param {object} report
 */
export function formatTextSummary(report) {
  const { counts, failOn, exitCode, findings } = report;
  const header = `[ui:detect] total=${counts.total} blocking=${counts.blocking} warning=${counts.warning} advisory=${counts.advisory} failOn=${failOn} exit=${exitCode}`;
  if (findings.length === 0) return header;
  const lines = [header];
  for (const f of findings) {
    lines.push(
      `  [${classifyFinding(f)}] ${f.antipattern} @ ${f.file}:${f.line || 1} — ${formatFindingDetail(f)}`
    );
  }
  return lines.join('\n');
}

function summarizeCounts(findings) {
  const counts = { total: findings.length, blocking: 0, warning: 0, advisory: 0 };
  for (const f of findings) counts[classifyFinding(f)] += 1;
  return counts;
}

function parseDetectorJson(stdout, targetLabel) {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`Invalid JSON from impeccable for ${targetLabel}: ${err.message}`, { cause: err });
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`Expected JSON array from impeccable for ${targetLabel}`);
  }
  return parsed;
}

function sendChildSignal(child, signal) {
  if (process.platform === 'win32' && signal === 'SIGKILL' && Number.isInteger(child?.pid) && child.pid > 0) {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        stdio: 'ignore',
      });
      killer.unref?.();
      return;
    } catch {}
  }
  if (process.platform !== 'win32' && Number.isInteger(child?.pid) && child.pid > 0) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (err) {
      if (err?.code === 'ESRCH') return;
    }
  }
  try {
    child?.kill(signal);
  } catch {}
}

function appendCapped(current, chunk, maxBytes) {
  if (current.length >= maxBytes) return { text: current, exceeded: true };
  const next = current + String(chunk);
  if (next.length > maxBytes) return { text: next.slice(0, maxBytes), exceeded: true };
  return { text: next, exceeded: false };
}

const terminatingChildren = new WeakSet();

function makeAbortError(abortState) {
  const signal = abortState?.signal || 'signal';
  const err = new Error(`impeccable aborted by ${signal}`);
  err.exitCode = Number.isInteger(abortState?.exitCode) ? abortState.exitCode : signal === 'SIGINT' ? 130 : 143;
  return err;
}

/**
 * Terminate a child process (and its POSIX process group) with short unref'd SIGKILL escalation.
 * Idempotent per child via `WeakSet`.
 * @param {import('node:child_process').ChildProcess} child
 * @param {number} [graceMs]
 */
export function terminateChild(child, graceMs = 1500) {
  if (!child || terminatingChildren.has(child)) return;
  terminatingChildren.add(child);
  sendChildSignal(child, 'SIGTERM');
  if (graceMs > 0) {
    const killTimer = setTimeout(() => sendChildSignal(child, 'SIGKILL'), graceMs);
    killTimer.unref?.();
    child.once?.('close', () => clearTimeout(killTimer));
  }
}

function terminateAllChildren(activeChildren) {
  for (const child of [...activeChildren]) terminateChild(child);
}

/**
 * Spawn `impeccable detect` for one invocation with timeout & orphan tracking.
 * @param {object} params
 */
export function runEngineTarget({
  binPath,
  args,
  cwd,
  env,
  timeoutMs = 45000,
  activeChildren = new Set(),
  spawnImpl = spawn,
  abortState = null,
}) {
  if (abortState?.aborted) {
    return Promise.reject(makeAbortError(abortState));
  }
  return new Promise((resolve, reject) => {
    const child = spawnImpl(binPath, args, {
      cwd,
      env,
      shell: false,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChildren.add(child);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      terminateChild(child);
    }, timeoutMs);
    timer.unref?.();

    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeChildren.delete(child);
      fn(val);
    };

    child.stdout?.on('data', (chunk) => {
      const capped = appendCapped(stdout, chunk, MAX_STDOUT_BYTES);
      stdout = capped.text;
      if (capped.exceeded) {
        terminateChild(child);
        finish(reject, new Error(`impeccable stdout exceeded ${MAX_STDOUT_BYTES} bytes`));
      }
    });
    child.stderr?.on('data', (chunk) => {
      stderr = appendCapped(stderr, chunk, MAX_STDERR_BYTES).text;
    });
    child.on('error', (err) => finish(reject, err));
    child.on('close', (code) => {
      if (abortState?.aborted) {
        finish(reject, makeAbortError(abortState));
        return;
      }
      if (timedOut) {
        finish(reject, new Error(`impeccable timed out after ${timeoutMs}ms (${args.join(' ')})`));
        return;
      }
      if (code !== 0 && code !== 2) {
        finish(reject, new Error(`impeccable failed (exit ${code}): ${stderr.trim() || stdout.trim()}`));
        return;
      }
      finish(resolve, { code, stdout, stderr });
    });
  });
}

async function runWithConcurrency(items, limit, worker, abortState = null) {
  const results = new Array(items.length);
  let nextIdx = 0;
  let failed = false;
  const count = Math.min(limit, items.length);
  const runners = Array.from({ length: count }, async () => {
    while (nextIdx < items.length && !failed && !abortState?.aborted) {
      const current = nextIdx;
      nextIdx += 1;
      try {
        results[current] = await worker(items[current]);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  });
  await Promise.all(runners);
  return results;
}

function classifyTargets(rawTargets, rootDir, mode) {
  const liveRoutes = [];
  const externalUrls = [];
  const staticPaths = [];

  for (const raw of rawTargets) {
    if (URL_PREFIX_RE.test(raw)) {
      externalUrls.push(raw);
      continue;
    }
    const abs = path.resolve(rootDir, raw);
    if (!fs.existsSync(abs)) {
      throw new Error(`Target not found: ${raw}`);
    }
    const repoRel = toPosixRelative(abs, rootDir);
    if (mode === 'static' || !raw.endsWith('.html')) {
      staticPaths.push(raw);
      continue;
    }
    if (repoRel) {
      liveRoutes.push(repoRel);
      staticPaths.push(repoRel);
    } else {
      externalUrls.push(pathToFileURL(abs).href);
      staticPaths.push(abs);
    }
  }
  return { liveRoutes, externalUrls, staticPaths };
}

function registerSignalCleanup(activeChildren, abortState, onForceExit = null) {
  const onSignal = (signal) => {
    const code = signal === 'SIGINT' ? 130 : 143;
    if (abortState.aborted) {
      for (const child of [...activeChildren]) sendChildSignal(child, 'SIGKILL');
      onForceExit?.(code);
      return;
    }
    abortState.aborted = true;
    abortState.signal = signal;
    abortState.exitCode = code;
    terminateAllChildren(activeChildren);
  };
  const onSigint = () => onSignal('SIGINT');
  const onSigterm = () => onSignal('SIGTERM');
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  return () => {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
  };
}

function writeConfiguredOutputs(opts, report) {
  if (opts.sarifOut) {
    const sarif = buildSarifReport(report.findings, { engineVersion: report.engineVersion });
    writeFileAtomic(path.resolve(opts.sarifOut), `${JSON.stringify(sarif, null, 2)}\n`, 0o644);
  }
  if (opts.jsonOut) {
    writeFileAtomic(path.resolve(opts.jsonOut), `${JSON.stringify(report, null, 2)}\n`, 0o644);
  }
  if (opts.summaryFile) {
    fs.mkdirSync(path.dirname(path.resolve(opts.summaryFile)), { recursive: true });
    fs.appendFileSync(opts.summaryFile, formatMarkdownSummary(report), 'utf8');
  }
}

function renderFormattedOutput(format, report) {
  if (format === 'json') return JSON.stringify(report, null, 2);
  if (format === 'sarif') return JSON.stringify(buildSarifReport(report.findings, report), null, 2);
  if (format === 'github') return formatGithubAnnotations(report.findings);
  return formatTextSummary(report);
}

function buildPlan(opts, rootDir) {
  const rawTargets = opts.targets.length > 0 ? opts.targets : null;
  if (!rawTargets && opts.mode === 'static') {
    return {
      liveRoutes: [],
      externalUrls: [],
      staticPaths: resolveUnusedIgnoreTargets(rootDir),
      keepAllStatic: true,
    };
  }
  if (!rawTargets) {
    return {
      liveRoutes: resolveDefaultTargets(rootDir),
      externalUrls: [],
      staticPaths: opts.unusedIgnores ? resolveUnusedIgnoreTargets(rootDir) : [],
      keepAllStatic: false,
    };
  }
  const split = classifyTargets(rawTargets, rootDir, opts.mode);
  return {
    ...split,
    staticPaths: opts.mode === 'static' || opts.unusedIgnores ? split.staticPaths : [],
    keepAllStatic: opts.mode === 'static',
  };
}

/**
 * Execute the full UI detect pipeline (live URLs + optional static unused-ignores pass).
 * @param {object} [params]
 */
export async function runUiDetect({
  argv = [],
  options = null,
  rootDir = process.cwd(),
  homeDir = process.env.IMPECCABLE_HOME || path.join(os.homedir(), '.impeccable'),
  env = process.env,
  fetchImpl = globalThis.fetch,
  runnerImpl = runEngineTarget,
  ensureBinaryImpl = ensureEngineBinary,
  serverFactory = createStaticServer,
  onForceExit = null,
} = {}) {
  const opts = options || parseCliArgs(argv, env);
  const binPath = await ensureBinaryImpl({ homeDir, env, fetchImpl });
  ensureTelemetryDisabled(homeDir);
  const childEnv = buildEngineEnv(homeDir, env);
  const plan = buildPlan(opts, rootDir);
  const activeChildren = new Set();
  const abortState = { aborted: false, signal: null, exitCode: null };
  const detachSignals = registerSignalCleanup(activeChildren, abortState, onForceExit);
  let server = null;

  try {
    let baseUrl = '';
    if (plan.liveRoutes.length > 0) {
      server = await serverFactory(rootDir);
      baseUrl = server.baseUrl;
    }

    const liveUrls = [...plan.liveRoutes.map((rel) => `${baseUrl}/${rel}`), ...plan.externalUrls];
    const baseFlags = ['detect', '--json', ...(opts.advisory ? [] : ['--no-advisory'])];
    const rawFindings = [];

    const liveChunks = await runWithConcurrency(
      liveUrls,
      opts.concurrency,
      async (url) => {
        const args = [...baseFlags, '--viewport', opts.viewport, url];
        const res = await runnerImpl({
          binPath,
          args,
          cwd: rootDir,
          env: childEnv,
          timeoutMs: opts.timeoutMs,
          activeChildren,
          abortState,
        });
        return parseDetectorJson(res.stdout, url);
      },
      abortState
    );
    for (const chunk of liveChunks) if (chunk) rawFindings.push(...chunk);

    if (abortState.aborted) throw makeAbortError(abortState);

    if (plan.staticPaths.length > 0) {
      const staticArgs = [...baseFlags, '--report-unused-ignores', ...plan.staticPaths];
      const res = await runnerImpl({
        binPath,
        args: staticArgs,
        cwd: rootDir,
        env: childEnv,
        timeoutMs: opts.timeoutMs,
        activeChildren,
        abortState,
      });
      if (abortState.aborted) throw makeAbortError(abortState);
      const staticFindings = parseDetectorJson(res.stdout, 'static-unused-ignores');
      const kept = plan.keepAllStatic
        ? staticFindings
        : staticFindings.filter((f) => f.antipattern === 'unused-ignore');
      rawFindings.push(...kept);
    }

    const findings = rawFindings.map((f) => ({
      ...f,
      file: normalizeTargetUri(f.file, { baseUrl, rootDir }),
    }));
    const gate = evaluateGate(findings, opts.failOn);
    const report = {
      cliVersion: IMPECCABLE_CLI_VERSION,
      engineVersion: ENGINE_VERSION,
      mode: opts.mode,
      viewport: opts.viewport,
      failOn: opts.failOn,
      exitCode: gate.exitCode,
      counts: summarizeCounts(findings),
      findings,
    };
    writeConfiguredOutputs(opts, report);
    return report;
  } finally {
    terminateAllChildren(activeChildren);
    detachSignals();
    if (server) await server.close();
  }
}

function printHelp() {
  console.log(`Usage: node scripts/ui_detect.mjs [options] [targets...]

Options:
  --mode <live|static>     Scan mode (default: live)
  --viewport <WxH>         Viewport for live URL scans (default: 1280x800)
  --concurrency <N>        Max parallel live scans
  --fail-on <p0|all|none>  Gate policy (default: p0)
  --format <text|json|sarif|github>
  --sarif-out <path>       Write SARIF 2.1.0 report
  --json-out <path>        Write JSON report
  --summary-file <path>    Write Markdown summary
  --target <path|url>      Add explicit target (repeatable)
  --no-unused-ignores      Skip static --report-unused-ignores check
  --no-advisory            Suppress advisory findings
  --timeout-ms <N>         Per-invocation timeout (default: 45000)
  --help                   Show this help`);
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return 0;
  }
  const report = await runUiDetect({
    options: opts,
    rootDir: process.cwd(),
    onForceExit: (code) => process.exit(code),
  });
  const output = renderFormattedOutput(opts.format, report);
  if (output) console.log(output);
  return report.exitCode;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(`[ui:detect] ERROR: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = Number.isInteger(err?.exitCode) ? err.exitCode : 1;
    }
  );
}
