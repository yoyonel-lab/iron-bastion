#!/usr/bin/env node
/**
 * Local-only HTTP fuzzing of Iron Bastion (.htaccess + Apache/PHP 8.3 api/) using ffuf + SecLists.
 * NEVER targets production or external hosts — exclusively hits an ephemeral 127.0.0.1 Docker sandbox.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { startLocalApiSandbox } from './lib/docker_api_sandbox.mjs';

const FFUF_VERSION = process.env.FFUF_VERSION || '2.3.0';
const CACHE_ROOT = path.join(
  process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
  'iron-bastion-security'
);
const BIN_DIR = path.join(CACHE_ROOT, 'bin');
const SECLISTS_DIR = path.join(CACHE_ROOT, 'seclists');

const SECLISTS_FILES = {
  quickhits:
    'https://raw.githubusercontent.com/danielmiessler/SecLists/master/Discovery/Web-Content/quickhits.txt',
  lfi: 'https://raw.githubusercontent.com/danielmiessler/SecLists/master/Fuzzing/LFI/LFI-Jhaddix.txt',
};

const IRON_BASTION_SENSITIVE_PATHS = [
  '.git/HEAD',
  '.git/config',
  '.env',
  '.env.example',
  '.htaccess',
  '.gitleaks.toml',
  '.pre-commit-config.yaml',
  'api/.htaccess',
  'api/migrate.php',
  'api/src/db.php',
  'api/src/auth.php',
  'api/src/repository.php',
  'api/src/validator.php',
  'api/views/dashboard.php',
  'api/views/login.php',
  'api/migrations/001_initial_schema.sql',
  'api/dashboard.token',
  'api/telemetry.sqlite',
  'api/telemetry.sqlite-wal',
  'telemetry.sqlite',
  'dashboard.token',
];

const EXPECTED_PUBLIC_200 = new Set([
  'index.html',
  'bgm.html',
  'bgm',
  'presentation.html',
  'presentation',
  'README.md',
  'package.json',
  'package-lock.json',
  'Taskfile.yml',
  'GEMINI.md',
  'eslint.config.mjs',
  'version.json',
  'dist/',
  'api/assets/dashboard.js',
  'api/assets/dashboard.css',
]);

async function ensureFfufBinary() {
  fs.mkdirSync(BIN_DIR, { recursive: true });
  const binPath = path.join(BIN_DIR, `ffuf-v${FFUF_VERSION}`);
  if (fs.existsSync(binPath)) return binPath;

  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const url = `https://github.com/ffuf/ffuf/releases/download/v${FFUF_VERSION}/ffuf_${FFUF_VERSION}_linux_${arch}.tar.gz`;
  console.log(`ffuf: téléchargement v${FFUF_VERSION} (${arch})...`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to download ffuf: HTTP ${res.status}`);
  const tgzPath = `${binPath}.tar.gz`;
  fs.writeFileSync(tgzPath, Buffer.from(await res.arrayBuffer()));
  execFileSync('tar', ['-xzf', tgzPath, '-C', BIN_DIR, 'ffuf']);
  fs.renameSync(path.join(BIN_DIR, 'ffuf'), binPath);
  fs.chmodSync(binPath, 0o755);
  fs.rmSync(tgzPath, { force: true });
  return binPath;
}

async function ensureSecList(name, url) {
  fs.mkdirSync(SECLISTS_DIR, { recursive: true });
  const filePath = path.join(SECLISTS_DIR, `${name}.txt`);
  if (fs.existsSync(filePath) && fs.statSync(filePath).size > 100) return filePath;
  console.log(`SecLists: téléchargement ${name}.txt...`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to download SecLists ${name}: HTTP ${res.status}`);
  fs.writeFileSync(filePath, await res.text());
  return filePath;
}

function runFfuf(ffufBin, args, outJsonPath) {
  execFileSync(ffufBin, [...args, '-o', outJsonPath, '-of', 'json', '-s'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const parsed = JSON.parse(fs.readFileSync(outJsonPath, 'utf8'));
  return parsed.results || [];
}

async function main() {
  const ffufBin = await ensureFfufBinary();
  const quickhitsPath = await ensureSecList('quickhits', SECLISTS_FILES.quickhits);
  const lfiPath = await ensureSecList('lfi', SECLISTS_FILES.lfi);

  const docRoot = process.env.DAST_DOCROOT || undefined;
  const sandbox = await startLocalApiSandbox({ docRoot, label: 'ffuf' });

  try {
    const t0 = Date.now();
    // Pass 1: Sensitive paths (SecLists quickhits + Iron Bastion specific targets)
    const mergedPaths = new Set(IRON_BASTION_SENSITIVE_PATHS);
    for (const raw of fs.readFileSync(quickhitsPath, 'utf8').split(/\r?\n/)) {
      const cleaned = raw.trim().replace(/^\/+/, '');
      if (cleaned && !cleaned.startsWith('#')) mergedPaths.add(cleaned);
    }
    const pass1Wordlist = path.join(sandbox.tmpDir, 'pass1_paths.txt');
    const pass1Out = path.join(sandbox.tmpDir, 'pass1_out.json');
    fs.writeFileSync(pass1Wordlist, [...mergedPaths].join('\n') + '\n');

    const p1Results = runFfuf(
      ffufBin,
      ['-u', `${sandbox.baseUrl}/FUZZ`, '-w', pass1Wordlist, '-mc', '200,500', '-t', '40', '-timeout', '5'],
      pass1Out
    );

    const sensitiveSet = new Set(IRON_BASTION_SENSITIVE_PATHS);
    const sensitiveLeaks = p1Results.filter((r) => sensitiveSet.has(r.input?.FUZZ));
    const unexpected200 = p1Results.filter(
      (r) => r.status === 200 && !EXPECTED_PUBLIC_200.has(r.input?.FUZZ) && !sensitiveSet.has(r.input?.FUZZ)
    );
    const pass1Errors500 = p1Results.filter((r) => r.status >= 500);

    console.log(
      `Pass 1 (SecLists quickhits + ${IRON_BASTION_SENSITIVE_PATHS.length} cibles IB = ${mergedPaths.size} paths): ` +
        `200=${p1Results.filter((r) => r.status === 200).length}, 500=${pass1Errors500.length}, ` +
        `sensitiveLeaks=${sensitiveLeaks.length}, unexpected200=${unexpected200.length}`
    );
    for (const r of [...sensitiveLeaks, ...unexpected200, ...pass1Errors500]) {
      console.log(`  ! [${r.status}] /${r.input?.FUZZ} (${r.length}B)`);
    }

    // Pass 2: LFI / Path Traversal payloads (SecLists LFI-Jhaddix top 150) on authenticated dashboard params
    const lfiLines = fs
      .readFileSync(lfiPath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .slice(0, 150);
    const pass2Wordlist = path.join(sandbox.tmpDir, 'pass2_lfi.txt');
    const pass2Out = path.join(sandbox.tmpDir, 'pass2_out.json');
    fs.writeFileSync(pass2Wordlist, lfiLines.join('\n') + '\n');

    const p2Results = runFfuf(
      ffufBin,
      [
        '-u',
        `${sandbox.baseUrl}/api/dashboard.php?ref=FUZZ&device=FUZZ&q=FUZZ`,
        '-w',
        pass2Wordlist,
        '-H',
        `Cookie: ${sandbox.cookie}`,
        '-mc',
        '500,502,503',
        '-mr',
        'root:x:0:0|Fatal error|Warning:|Notice:|SQLSTATE',
        '-mmode',
        'or',
        '-t',
        '25',
        '-timeout',
        '5',
      ],
      pass2Out
    );
    console.log(
      `Pass 2 (SecLists LFI-Jhaddix ${lfiLines.length} payloads on dashboard.php): anomalies=${p2Results.length}`
    );
    for (const r of p2Results) {
      console.log(`  ! [${r.status}] payload=${r.input?.FUZZ}`);
    }

    // Pass 3: Boundary & hostile parameter fuzzing on dashboard pagination/sort/format
    const boundaryPayloads = [
      '-1',
      '0',
      '999999999999',
      'NaN',
      'null',
      'true',
      '[]',
      '%00',
      "' OR '1'='1",
      '" OR 1=1--',
      ['<', 'script>alert(1)</', 'script>'].join(''),
      '../../../../etc/passwd',
      'A'.repeat(2048),
      'json',
      'csv',
      'xml',
    ];
    const pass3Wordlist = path.join(sandbox.tmpDir, 'pass3_params.txt');
    const pass3Out = path.join(sandbox.tmpDir, 'pass3_out.json');
    fs.writeFileSync(pass3Wordlist, boundaryPayloads.join('\n') + '\n');

    const p3Results = runFfuf(
      ffufBin,
      [
        '-u',
        `${sandbox.baseUrl}/api/dashboard.php?days=FUZZ&page=FUZZ&per_page=FUZZ&sort=FUZZ&format=FUZZ`,
        '-w',
        pass3Wordlist,
        '-H',
        `Cookie: ${sandbox.cookie}`,
        '-mc',
        '500,502,503',
        '-mr',
        `Fatal error|Warning:|Notice:|SQLSTATE|${['<', 'script>alert\\(1\\)</', 'script>'].join('')}`,
        '-mmode',
        'or',
        '-t',
        '16',
        '-timeout',
        '5',
      ],
      pass3Out
    );
    console.log(
      `Pass 3 (Boundary/XSS/SQLi params ${boundaryPayloads.length} payloads on dashboard.php): anomalies=${p3Results.length}`
    );
    for (const r of p3Results) {
      console.log(`  ! [${r.status}] payload=${r.input?.FUZZ}`);
    }

    const elapsedSec = ((Date.now() - t0) / 1000).toFixed(2);
    const totalFailures = sensitiveLeaks.length + pass1Errors500.length + p2Results.length + p3Results.length;
    console.log(
      `ffuf + SecLists terminé en ${elapsedSec}s (failures=${totalFailures}, unexpected200_non_dist=${unexpected200.length}).`
    );

    if (totalFailures > 0) {
      process.exitCode = 1;
    }
  } finally {
    sandbox.close();
  }
}

main().catch((err) => {
  console.error('ffuf DAST failed:', err);
  process.exit(1);
});
