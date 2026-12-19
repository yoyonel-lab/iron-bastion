import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  decodeBenchmarksHistoryBinary,
  encodeBenchmarksHistoryBinary,
} from '../docs/.vitepress/theme/utils/benchmarksHistoryCodec.js';
import { decodeCoherenceHistoryBinary } from '../docs/.vitepress/theme/utils/coherenceHistoryCodec.js';

const SKIP_DIRS = new Set(['.vitepress/cache', '.vitepress/dist', 'node_modules', '.git']);
const TEXT_EXTS = new Set(['.md', '.vue', '.js', '.mjs', '.json', '.html', '.css', '.yml', '.yaml']);

const PRIVATE_IP_RE =
  /\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d{2,5})?\b/g;

const PRIVACY_RULES = [
  { name: 'private-ip', re: PRIVATE_IP_RE },
  {
    name: 'local-home-path',
    re: /(?:\bfile:\/\/|\/home\/[a-z0-9._-]+|\/Users\/[a-z0-9._-]+|[A-Za-z]:\\Users\\)/gi,
  },
  { name: 'private-key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g },
  { name: 'token-prefix', re: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b|\bAIza[0-9A-Za-z_-]{35}\b/g },
  {
    name: 'credential-kv',
    re: /\b(?:password|passwd|secret|api[_-]?key|auth[_-]?token)\s*[:=]\s*["']?[^\s"']{4,}/gi,
  },
  { name: 'ssh-login', re: /\bssh\s+[a-z0-9._-]+@[a-z0-9.-]+/gi },
];

/** Scrubs private IPv4 / local home / credential literals in an arbitrary text snippet. */
export function redactSensitiveInText(text) {
  return String(text || '')
    .replace(PRIVATE_IP_RE, 'adb-device')
    .replace(/(?:\/home|\/Users)\/[a-z0-9._-]+/gi, '<home>');
}

/** Redacts private LAN IPs from exported benchmarks-history.json records in-place (returns copy). */
export function sanitizeBenchmarksHistory(report) {
  if (!report || !Array.isArray(report.runs)) return report;
  return {
    ...report,
    runs: report.runs.map((run) => {
      if (!run?.device) return run;
      const serial = String(run.device.serial || '');
      PRIVATE_IP_RE.lastIndex = 0;
      return PRIVATE_IP_RE.test(serial) ? { ...run, device: { ...run.device, serial: 'adb-device' } } : run;
    }),
  };
}

function collectFiles(dir, rootDir, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const rel = path.relative(rootDir, abs).replaceAll(path.sep, '/');
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(rel) || entry.name === 'node_modules' || entry.name === '.git') continue;
      collectFiles(abs, rootDir, out);
    } else if (TEXT_EXTS.has(path.extname(entry.name))) {
      out.push({ abs, rel });
    }
  }
}

function scanBinaryFilePrivacy(absPath, relLabel, decodeFn, violations) {
  if (!fs.existsSync(absPath)) return;
  const payload = decodeFn(gunzipSync(fs.readFileSync(absPath)));
  const text = JSON.stringify(payload);
  for (const rule of PRIVACY_RULES) {
    rule.re.lastIndex = 0;
    const m = rule.re.exec(text);
    if (m) violations.push({ file: relLabel, line: 1, rule: rule.name, match: m[0] });
  }
}

function scanBinaryHistoryPrivacy(repoRoot, violations) {
  scanBinaryFilePrivacy(
    path.join(repoRoot, 'docs/public/data/benchmarks-history.bin'),
    'docs/public/data/benchmarks-history.bin',
    decodeBenchmarksHistoryBinary,
    violations
  );
  scanBinaryFilePrivacy(
    path.join(repoRoot, 'docs/public/data/coherence-history.bin'),
    'docs/public/data/coherence-history.bin',
    decodeCoherenceHistoryBinary,
    violations
  );
}

/** Scans docs/ and root public pages for IPs, local paths, credentials, and keys. */
export function scanDocsPrivacy(repoRoot) {
  const targets = [];
  collectFiles(path.join(repoRoot, 'docs'), path.join(repoRoot, 'docs'), targets);
  const files = targets.map((t) => ({ abs: t.abs, rel: `docs/${t.rel}` }));
  for (const f of ['README.md', 'index.html', 'bgm.html', '.htaccess']) {
    const abs = path.join(repoRoot, f);
    if (fs.existsSync(abs)) files.push({ abs, rel: f });
  }

  const violations = [];
  for (const { abs, rel } of files) {
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const rule of PRIVACY_RULES) {
        rule.re.lastIndex = 0;
        const m = rule.re.exec(line);
        if (m) violations.push({ file: rel, line: i + 1, rule: rule.name, match: m[0] });
      }
    }
  }
  scanBinaryHistoryPrivacy(repoRoot, violations);
  return violations;
}

function runCli() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const fix = process.argv.includes('--fix');
  const histJsonPath = path.join(repoRoot, 'docs/data/benchmarks-history.json');
  const histBinPath = path.join(repoRoot, 'docs/public/data/benchmarks-history.bin');

  if (fix && fs.existsSync(histJsonPath)) {
    const parsed = sanitizeBenchmarksHistory(JSON.parse(fs.readFileSync(histJsonPath, 'utf8')));
    fs.mkdirSync(path.dirname(histBinPath), { recursive: true });
    fs.writeFileSync(histBinPath, gzipSync(encodeBenchmarksHistoryBinary(parsed), { level: 9 }));
    fs.unlinkSync(histJsonPath);
    console.log('Sanitized & packed docs/public/data/benchmarks-history.bin (removed raw JSON)');
  } else if (fix && fs.existsSync(histBinPath)) {
    const curBytes = fs.readFileSync(histBinPath);
    const parsed = decodeBenchmarksHistoryBinary(gunzipSync(curBytes));
    const sanitized = sanitizeBenchmarksHistory(parsed);
    const nextBytes = gzipSync(encodeBenchmarksHistoryBinary(sanitized), { level: 9 });
    if (!curBytes.equals(nextBytes)) {
      fs.writeFileSync(histBinPath, nextBytes);
      console.log('Sanitized docs/public/data/benchmarks-history.bin (redacted LAN serials)');
    }
  }

  const violations = scanDocsPrivacy(repoRoot);
  if (violations.length > 0) {
    console.error('Privacy/secret audit FAILED:');
    for (const v of violations.slice(0, 25)) {
      console.error(`  ${v.file}:${v.line} [${v.rule}] -> ${v.match}`);
    }
    process.exit(1);
  }
  console.log('Docs privacy & secret audit: 0 sensitive matches');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
