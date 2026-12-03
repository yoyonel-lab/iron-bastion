import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { getFreePort } from './cdp.mjs';
import { collectBuildVersion } from './build_version.mjs';
import { buildApacheVhostConf } from '../serve_telemetry_local.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DOCKER_IMAGE = process.env.TELEMETRY_PHP_IMAGE || 'php:8.3-apache';

function execDocker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function waitForHttpReady(baseUrl, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/telemetry.php`, { redirect: 'manual' });
      if (res.status === 405) return;
    } catch {
      // Container still booting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Apache/PHP sandbox did not become ready at ${baseUrl}`);
}

async function seedSampleSessions(baseUrl) {
  const sessions = [
    {
      v: 1,
      sessionId: 'dast_seed_sess_001',
      writeKey: crypto.randomBytes(16).toString('hex'),
      reason: 'victory',
      ref: 'dast_qa',
      build: { appVersion: '0.5.0', gitSha: 'deadbeef', releaseId: '20261202T120000Z' },
      hardware: { deviceType: 'desktop', platform: 'Linux', browser: 'Chrome', gpuRenderer: 'Mesa Vulkan' },
      config: { presetInit: 'HIGH', presetCurrent: 'HIGH' },
      perf: { scope: 'gameplay', frames: 600, fpsAvg: 60.0, fpsLow1: 55.0 },
      session: { playingSec: 42.5, runsStarted: 1, bestScore: 12500, lastOutcome: 'VICTORY' },
    },
    {
      v: 1,
      sessionId: 'dast_seed_sess_002',
      writeKey: crypto.randomBytes(16).toString('hex'),
      reason: 'game_over',
      ref: 'mobile_qa',
      build: { appVersion: '0.5.0', gitSha: 'deadbeef', releaseId: '20261202T120000Z' },
      hardware: { deviceType: 'mobile', platform: 'Android', browser: 'Brave', gpuRenderer: 'Mali-G610' },
      config: { presetInit: 'MOBILE', presetCurrent: 'MOBILE' },
      perf: { scope: 'gameplay', frames: 300, fpsAvg: 58.2, fpsLow1: 48.1 },
      session: { playingSec: 18.0, runsStarted: 1, bestScore: 4200, lastOutcome: 'GAME_OVER' },
    },
  ];
  for (const payload of sessions) {
    const res = await fetch(`${baseUrl}/api/telemetry.php`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify(payload),
    });
    if (res.status !== 200 && res.status !== 204) {
      throw new Error(`Failed to seed telemetry session ${payload.sessionId}: HTTP ${res.status}`);
    }
  }
}

async function loginDashboard(baseUrl, token) {
  const form = new URLSearchParams({ action: 'login', token });
  const res = await fetch(`${baseUrl}/api/dashboard.php`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: baseUrl,
      referer: `${baseUrl}/api/dashboard.php`,
    },
    body: form.toString(),
    redirect: 'manual',
  });
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(/ib_dash_auth=([^;]+)/);
  if (!match) {
    throw new Error(`Dashboard login failed (HTTP ${res.status}): no ib_dash_auth cookie`);
  }
  return `ib_dash_auth=${match[1]}`;
}

/**
 * Starts an ephemeral, loopback-only Docker `php:8.3-apache` container matching o2switch
 * (.htaccess + mod_rewrite + mod_headers + PDO SQLite), seeded with sample sessions and
 * returning an authenticated dashboard cookie. Always call `sandbox.close()` in `finally`.
 */
export async function startLocalApiSandbox({ docRoot = REPO_ROOT, label = 'dast', env = {} } = {}) {
  const chk = spawnSync('docker', ['info'], { stdio: 'ignore' });
  if (chk.status !== 0) {
    throw new Error('Docker daemon is required for local API security sandbox');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `ib-${label}-`));
  const dataDir = path.join(tmpDir, 'data');
  const vhostPath = path.join(tmpDir, '000-default.conf');
  const versionPath = path.join(tmpDir, 'version.json');
  fs.mkdirSync(dataDir, { mode: 0o700 });
  fs.writeFileSync(vhostPath, buildApacheVhostConf());
  fs.writeFileSync(
    versionPath,
    JSON.stringify(collectBuildVersion({ repoRoot: REPO_ROOT, env: 'local-dast' }), null, 2) + '\n'
  );

  const hostUid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const hostGid = typeof process.getgid === 'function' ? process.getgid() : 1000;
  const token = crypto.randomBytes(24).toString('hex');
  const port = await getFreePort();
  const containerName = `ib-${label}-${process.pid}-${Date.now()}`;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const extraEnvArgs = [];
    for (const [k, v] of Object.entries(env || {})) {
      extraEnvArgs.push('-e', `${k}=${String(v)}`);
    }

    execDocker([
      'run',
      '-d',
      '--rm',
      '--name',
      containerName,
      '-p',
      `127.0.0.1:${port}:80`,
      '-e',
      'IB_TELEMETRY_DATA_DIR=/data',
      '-e',
      `IB_DASHBOARD_TOKEN=${token}`,
      '-e',
      `APACHE_RUN_USER=#${hostUid}`,
      '-e',
      `APACHE_RUN_GROUP=#${hostGid}`,
      ...extraEnvArgs,
      '-v',
      `${docRoot}:/var/www/html:ro`,
      '-v',
      `${versionPath}:/run/ib-version/version.json:ro`,
      '-v',
      `${dataDir}:/data`,
      '-v',
      `${vhostPath}:/etc/apache2/sites-available/000-default.conf:ro`,
      DOCKER_IMAGE,
      'bash',
      '-lc',
      'a2enmod rewrite headers >/dev/null && exec apache2-foreground',
    ]);

    await waitForHttpReady(baseUrl);
    await seedSampleSessions(baseUrl);
    const cookie = await loginDashboard(baseUrl, token);

    return {
      baseUrl,
      port,
      token,
      cookie,
      containerName,
      tmpDir,
      dataDir,
      close() {
        try {
          execDocker(['exec', containerName, 'rm', '-rf', '/data/replays']);
        } catch {
          // Best-effort cleanup of 0700 subdirs created by Apache worker UID
        }
        try {
          execDocker(['rm', '-f', containerName]);
        } catch {
          // Already removed
        }
        fs.rmSync(tmpDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    try {
      execDocker(['rm', '-f', containerName]);
    } catch {
      // Ignore cleanup errors
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}
