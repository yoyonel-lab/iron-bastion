#!/usr/bin/env node
/**
 * Local live dev server for Iron Bastion Telemetry (Game + PHP 8.1 Apache + SQLite + Web Awesome Dashboard).
 * Bind-mounts the working tree live into an ephemeral `php:8.1-apache` Docker container so edits to
 * `api/` or `src/` take effect immediately on browser refresh (no deploy needed).
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collectBuildVersion } from './lib/build_version.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCKER_IMAGE = process.env.TELEMETRY_PHP_IMAGE || 'php:8.1-apache';
const DEV_TOKEN = 'local-dev-token-iron-bastion-0000001';

function parseArgs(argv) {
  const opts = {
    host: '127.0.0.1',
    port: 8088,
    docroot: REPO_ROOT,
    page: 'index.html?replayCloud=1&telemetry=1&ref=local_dev',
    open: false,
    fallbackStatic: false,
    pull: false,
    seed: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--host' && argv[i + 1]) opts.host = argv[++i];
    else if (a === '--port' && argv[i + 1]) opts.port = Number.parseInt(argv[++i], 10) || 8088;
    else if (a === '--docroot' && argv[i + 1]) opts.docroot = path.resolve(REPO_ROOT, argv[++i]);
    else if (a === '--page' && argv[i + 1]) opts.page = argv[++i];
    else if (a === '--open') opts.open = true;
    else if (a === '--fallback-static') opts.fallbackStatic = true;
    else if (a === '--pull') opts.pull = true;
    else if (a === '--seed') opts.seed = true;
  }
  return opts;
}

function openBrowserUrl(url) {
  if (spawnSync('which', ['xdg-open'], { stdio: 'ignore' }).status !== 0) return;
  const opener = spawn('xdg-open', [url], { stdio: 'ignore', detached: true });
  opener.unref();
}

export function buildApacheVhostConf({ listenAddr = null } = {}) {
  const listenLine = listenAddr ? `Listen ${listenAddr}\n` : '';
  const vhostBind = listenAddr || '*:80';
  return `${listenLine}ServerName localhost
<VirtualHost ${vhostBind}>
  DocumentRoot /var/www/html
  Alias /version.json /run/ib-version/version.json
  <Directory /run/ib-version>
    Require all granted
    Header set Cache-Control "no-store, no-cache, must-revalidate"
  </Directory>
  <Directory /var/www/html>
    AllowOverride All
    Require all granted
  </Directory>
</VirtualHost>
`;
}

function isPortBusy(host, port) {
  const probeHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  return new Promise((resolve) => {
    const sock = net.connect({ host: probeHost, port });
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => {
      sock.destroy();
      resolve(false);
    });
    sock.setTimeout(800, () => {
      sock.destroy();
      resolve(false);
    });
  });
}

function ensureLocalDevSchemaCompat(containerName, uid, gid) {
  execFileSync(
    'docker',
    [
      'exec',
      '-u',
      `${uid}:${gid}`,
      containerName,
      'php',
      '-r',
      `
      require '/var/www/html/api/src/db.php';
      $pdo = ib_open_raw_db('/data');
      $hasReplays = (bool) $pdo->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='replays'")->fetchColumn();
      $hasMig = (bool) $pdo->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'")->fetchColumn();
      $cols = $hasReplays ? $pdo->query("PRAGMA table_info(replays)")->fetchAll(PDO::FETCH_ASSOC) : [];
      $names = array_column($cols, 'name');
      $required = ['id', 'run_id', 'player_hash', 'sha256', 'file_relpath', 'sim_version', 'expires_at'];
      $missing = array_diff($required, $names);
      if (!$hasReplays || $missing !== []) {
        if ($hasMig) {
          $pdo->exec("DELETE FROM schema_migrations WHERE version >= 7");
        }
        $pdo->exec("PRAGMA user_version = 6");
        if ($hasReplays && $missing !== []) {
          $pdo->exec("DROP TABLE replays");
        }
        echo "Reset stale dev migration; applying 007_replays_store.sql...\n";
      }
      ib_ensure_migrated($pdo);
      `,
    ],
    { stdio: 'inherit' }
  );
}

function seedDemoSessions(containerName, uid, gid) {
  execFileSync(
    'docker',
    [
      'exec',
      '-u',
      `${uid}:${gid}`,
      containerName,
      'php',
      '-r',
      `
      require '/var/www/html/api/src/db.php';
      require '/var/www/html/api/src/validator.php';
      require '/var/www/html/api/src/repository.php';
      $pdo = ib_open_db('/data');
      if ((int)$pdo->query('SELECT COUNT(*) FROM sessions')->fetchColumn() > 0) exit(0);
      $samples = [
        [
          'sessionId' => 'local_demo_mobile_01', 'reason' => 'victory', 'ref' => 'demo_mob',
          'build' => ['appVersion'=>'0.5.0','gitSha'=>'demo001','releaseId'=>'local-dev'],
          'hardware' => ['deviceType'=>'mobile','platform'=>'Android','platformVersion'=>'16','deviceModel'=>'23090RA98G','cpuArch'=>'arm64','browser'=>'Chrome','browserVersion'=>'131','gpuVendor'=>'ARM','gpuRenderer'=>'Mali-G610 MC4','dpr'=>2.75,'fboW'=>580,'fboH'=>265,'glMaxSamples'=>4,'glAnisoMax'=>16,'netType'=>'4g','netRttMs'=>42,'batteryPct'=>78,'batteryCharging'=>false,'jsHeapMb'=>54.2],
          'config' => ['presetInit'=>'MOBILE','presetCurrent'=>'MOBILE','resScaleInit'=>65,'resScaleCurrent'=>65,'resScaleMin'=>60,'resScaleDrops'=>1],
          'boot' => ['gfxMs'=>489.0,'worldMs'=>198.4,'menuRevealedMs'=>3057.0,'wave2CompileEndMs'=>4180.0],
          'perf' => ['scope'=>'gameplay','frames'=>2400,'fpsAvg'=>58.9,'fpsMedian'=>59.8,'fpsLow1'=>47.2,'fpsLow01'=>34.1,'spikes50ms'=>1,'cpuSimAvgMs'=>1.15,'buckets'=>[0,0,15,2320,35,18,8,3,1,0,0,0]],
          'session' => ['pageSec'=>185,'playingSec'=>162,'runsStarted'=>2,'maxLevel'=>3,'maxPhase'=>2,'bestScore'=>68400,'lastOutcome'=>'VICTORY','inputs'=>['touch']],
          'audio' => ['state'=>'running','sampleRate'=>48000,'latencyMs'=>16,'peakVoices'=>14,'droppedVoices'=>0],
          'errors' => ['jsErrors'=>0,'webglContextLost'=>0,'lastError'=>''],
        ],
        [
          'sessionId' => 'local_demo_desk_02', 'reason' => 'game_over', 'ref' => 'demo_pc',
          'build' => ['appVersion'=>'0.5.0','gitSha'=>'demo001','releaseId'=>'local-dev'],
          'hardware' => ['deviceType'=>'desktop','platform'=>'Linux','cpuArch'=>'x86_64','browser'=>'Firefox','browserVersion'=>'133','gpuVendor'=>'Intel','gpuRenderer'=>'Intel(R) Iris(R) Xe Graphics','dpr'=>1,'fboW'=>1280,'fboH'=>720,'glMaxSamples'=>4,'glAnisoMax'=>16],
          'config' => ['presetInit'=>'HIGH','presetCurrent'=>'HIGH','resScaleInit'=>100,'resScaleCurrent'=>85,'resScaleMin'=>85,'resScaleDrops'=>3],
          'boot' => ['gfxMs'=>436.0,'worldMs'=>151.5,'menuRevealedMs'=>1771.0,'wave2CompileEndMs'=>2495.0],
          'perf' => ['scope'=>'gameplay','frames'=>1400,'fpsAvg'=>53.4,'fpsMedian'=>58.2,'fpsLow1'=>24.8,'fpsLow01'=>12.1,'spikes50ms'=>9,'cpuSimAvgMs'=>0.62,'buckets'=>[0,0,5,1290,40,30,16,10,6,3,0,0]],
          'session' => ['pageSec'=>90,'playingSec'=>74,'runsStarted'=>1,'maxLevel'=>1,'maxPhase'=>2,'bestScore'=>14200,'lastOutcome'=>'GAME_OVER','inputs'=>['keyboard']],
          'audio' => ['state'=>'running','sampleRate'=>48000,'latencyMs'=>32,'peakVoices'=>11,'droppedVoices'=>0],
          'errors' => ['jsErrors'=>0,'webglContextLost'=>0,'lastError'=>''],
        ],
      ];
      foreach ($samples as $s) ib_upsert_session($pdo, ib_validate_and_normalize_payload($s));
      echo "Seeded 2 demo sessions.\n";
      `,
    ],
    { stdio: 'inherit' }
  );
}

async function waitReady(url, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${url}/api/telemetry.php`, { redirect: 'manual' });
      if (r.status === 405) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Local telemetry server failed to start at ${url}`);
}

function ensureDockerOrFallback(opts) {
  if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0) return;
  if (opts.fallbackStatic) {
    console.warn('Docker indisponible -> fallback serveur statique (sans API PHP/SQLite).');
    const staticPage = opts.page.split('?')[0] || 'index.html';
    const relRoot = path.relative(REPO_ROOT, opts.docroot) || '.';
    const res = spawnSync(
      path.join(REPO_ROOT, 'scripts/play.sh'),
      [opts.host, String(opts.port), staticPage, relRoot],
      { stdio: 'inherit' }
    );
    process.exit(res.status ?? 0);
  }
  console.error('Docker daemon is required for local PHP/SQLite server');
  process.exit(1);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  ensureDockerOrFallback(opts);

  const dataDir = path.join(REPO_ROOT, '.telemetry');
  fs.mkdirSync(dataDir, { recursive: true });
  if (opts.pull) {
    const pullRes = spawnSync(path.join(REPO_ROOT, 'scripts/telemetry_o2switch.sh'), ['pull'], {
      stdio: 'inherit',
    });
    if (pullRes.status !== 0) console.warn('Remote pull skipped/failed; continuing with local DB.');
  }
  const dbFile = path.join(dataDir, 'telemetry.sqlite');
  const hostUid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const hostGid = typeof process.getgid === 'function' ? process.getgid() : 1000;

  const useHostNet = process.platform === 'linux';
  const listenAddr = useHostNet ? `${opts.host}:${opts.port}` : null;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-tel-dev-'));
  const vhostPath = path.join(tmpDir, '000-default.conf');
  const portsPath = path.join(tmpDir, 'ports.conf');
  const versionPath = path.join(tmpDir, 'version.json');
  fs.writeFileSync(vhostPath, buildApacheVhostConf({ listenAddr }));
  fs.writeFileSync(portsPath, useHostNet ? '# Managed by 000-default.conf\n' : 'Listen 80\n');
  fs.writeFileSync(
    versionPath,
    JSON.stringify(collectBuildVersion({ repoRoot: REPO_ROOT, env: 'local-docker' }), null, 2) + '\n'
  );

  const containerName = `ib-tel-dev-${opts.port}`;
  try {
    execFileSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
  } catch {}
  if (await isPortBusy(opts.host, opts.port)) {
    console.error(
      `Port ${opts.port} already in use on ${opts.host} — stop the existing server (Ctrl+C) or pass PORT=<other>.`
    );
    fs.rmSync(tmpDir, { recursive: true, force: true });
    process.exit(2);
  }

  const cleanup = () => {
    try {
      execFileSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
    } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });

  // On Linux, --network host avoids creating/destroying a Docker veth bridge interface,
  // which triggers IPv6 DAD RTM_NEWADDR ~1s after start and makes Chromium/Brave abort
  // in-flight ES module fetches with net::ERR_NETWORK_CHANGED.
  const netArgs = useHostNet ? ['--network', 'host'] : ['-p', `${opts.host}:${opts.port}:80`];
  const child = spawn(
    'docker',
    [
      'run',
      '--rm',
      '--name',
      containerName,
      ...netArgs,
      '-e',
      'IB_TELEMETRY_DATA_DIR=/data',
      '-e',
      `IB_DASHBOARD_TOKEN=${DEV_TOKEN}`,
      '-e',
      `APACHE_RUN_USER=#${hostUid}`,
      '-e',
      `APACHE_RUN_GROUP=#${hostGid}`,
      '-v',
      `${opts.docroot}:/var/www/html:ro`,
      '-v',
      `${versionPath}:/run/ib-version/version.json:ro`,
      '-v',
      `${dataDir}:/data`,
      '-v',
      `${portsPath}:/etc/apache2/ports.conf:ro`,
      '-v',
      `${vhostPath}:/etc/apache2/sites-available/000-default.conf:ro`,
      DOCKER_IMAGE,
      'bash',
      '-lc',
      'a2enmod rewrite headers >/dev/null && exec apache2-foreground',
    ],
    { stdio: 'ignore' }
  );

  const probeHost = opts.host === '0.0.0.0' ? '127.0.0.1' : opts.host;
  const baseUrl = `http://${probeHost}:${opts.port}`;
  const gameUrl = `${baseUrl}/${opts.page.replace(/^\/+/, '')}`;
  try {
    await waitReady(baseUrl);
    ensureLocalDevSchemaCompat(containerName, hostUid, hostGid);
    if (opts.seed || !fs.existsSync(dbFile)) seedDemoSessions(containerName, hostUid, hostGid);
    console.log('\n=== IRON BASTION LOCAL SERVER (ISO PROD: PHP 8.1 + SQLITE + REPLAYS) ===');
    console.log(`Game      : ${gameUrl}`);
    console.log(`Dashboard : ${baseUrl}/api/dashboard.php`);
    console.log(`Dev Token : ${DEV_TOKEN}`);
    console.log(`SQLite DB : .telemetry/telemetry.sqlite`);
    console.log('Live mount active (edit api/ or src/ and hit F5). Press Ctrl+C to stop.\n');
    if (opts.open) openBrowserUrl(gameUrl);
    await new Promise((resolve) => child.on('exit', resolve));
  } finally {
    cleanup();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
