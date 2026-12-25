/**
 * Shared 100% non-root Docker launcher helpers for `php:8.3-apache`.
 *
 * Runs Apache/PHP entirely under the invoking host UID:GID with `--cap-drop=ALL`
 * and `--security-opt=no-new-privileges`, loading `mod_rewrite` + `mod_headers`
 * via `-C LoadModule` (zero `a2enmod`, zero port 80, zero `root`-owned files on bind-mounts).
 */
import { execFileSync, spawn } from 'node:child_process';
import { waitProcessExit, waitServerReady } from './cdp.mjs';

export const APACHE_NONROOT_PORT = 8080;
export const DEFAULT_PHP_APACHE_IMAGE = process.env.TELEMETRY_PHP_IMAGE || 'php:8.3-apache';

const APACHE_NONROOT_START_CMD =
  'export PATH="/usr/sbin:/sbin:$PATH" && exec apache2-foreground ' +
  '-C "LoadModule rewrite_module /usr/lib/apache2/modules/mod_rewrite.so" ' +
  '-C "LoadModule headers_module /usr/lib/apache2/modules/mod_headers.so"';

export function getHostUserSpec() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const gid = typeof process.getgid === 'function' ? process.getgid() : 1000;
  return { uid, gid, spec: `${uid}:${gid}` };
}

export function buildApachePortsConf({ listenPort = APACHE_NONROOT_PORT, managedByVhost = false } = {}) {
  return managedByVhost ? '# Managed by 000-default.conf\n' : `Listen ${listenPort}\n`;
}

export function buildApacheVhostConf({
  listenAddr = null,
  listenPort = APACHE_NONROOT_PORT,
  disableCache = false,
} = {}) {
  const listenLine = listenAddr ? `Listen ${listenAddr}\n` : '';
  const vhostBind = listenAddr || `*:${listenPort}`;
  const noCacheBlock = disableCache
    ? `  <Location "/">
    Header set Cache-Control "no-store, no-cache, must-revalidate"
  </Location>
`
    : '';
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
${noCacheBlock}</VirtualHost>
`;
}

export function buildNonRootApacheRunArgs({
  containerName,
  detached = false,
  netArgs,
  docRoot,
  versionPath,
  dataDir,
  portsPath,
  vhostPath,
  token,
  extraEnv = {},
  image = DEFAULT_PHP_APACHE_IMAGE,
}) {
  const { uid, gid, spec } = getHostUserSpec();
  const args = [
    'run',
    ...(detached ? ['-d'] : []),
    '--rm',
    '--name',
    containerName,
    '--user',
    spec,
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    ...netArgs,
    '-e',
    'HOME=/tmp',
    '-e',
    'IB_TELEMETRY_DATA_DIR=/data',
    '-e',
    `IB_DASHBOARD_TOKEN=${token}`,
    '-e',
    `APACHE_RUN_USER=#${uid}`,
    '-e',
    `APACHE_RUN_GROUP=#${gid}`,
  ];
  for (const [k, v] of Object.entries(extraEnv || {})) {
    args.push('-e', `${k}=${String(v)}`);
  }
  args.push(
    '-v',
    `${docRoot}:/var/www/html:ro`,
    '-v',
    `${versionPath}:/run/ib-version/version.json:ro`,
    '-v',
    `${dataDir}:/data`,
    '-v',
    `${portsPath}:/etc/apache2/ports.conf:ro`,
    '-v',
    `${vhostPath}:/etc/apache2/sites-available/000-default.conf:ro`,
    image,
    'bash',
    '-lc',
    APACHE_NONROOT_START_CMD
  );
  return args;
}

export function buildNonRootExecArgs(containerName, cmdArgs) {
  return ['exec', '-u', getHostUserSpec().spec, containerName, ...cmdArgs];
}

/**
 * Deterministic event-driven readiness for a `php:8.3-apache` Docker container:
 * listens for Apache's `resuming normal operations` log line (from foreground `proc`
 * or via `docker logs -f <containerName>`), fails fast on early exit, and verifies HTTP 405
 * on `/api/telemetry.php` in a single request (zero blind polling sleep).
 */
export async function waitApacheDockerReady({ proc = null, containerName, baseUrl, timeoutMs = 20000 }) {
  const url = `${baseUrl}/api/telemetry.php`;
  const readyPattern = /resuming normal operations/i;
  if (proc) {
    return waitServerReady({
      proc,
      includeStderr: true,
      readyPattern,
      url,
      expectStatus: 405,
      timeoutMs,
      label: containerName || baseUrl,
    });
  }
  const logProc = spawn('docker', ['logs', '-f', containerName], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    return await waitServerReady({
      proc: logProc,
      includeStderr: true,
      readyPattern,
      url,
      expectStatus: 405,
      timeoutMs,
      label: containerName,
    });
  } finally {
    try {
      logProc.kill('SIGTERM');
    } catch {}
    await waitProcessExit(logProc, { timeoutMs: 1000, forceSignal: 'SIGKILL' });
  }
}

function hasTentativeIpv6() {
  try {
    return (
      execFileSync('ip', ['-6', 'addr', 'show', 'tentative'], { encoding: 'utf8', timeout: 2000 }).trim().length >
      0
    );
  } catch {
    return false;
  }
}

/**
 * Event-driven Linux IPv6 DAD (`tentative` address) settlement waiter.
 * Returns immediately (`0ms`) when no tentative IPv6 addresses exist; otherwise listens to
 * `ip -6 monitor addr` until DAD clears so Chromium avoids transient `ERR_NETWORK_CHANGED`.
 */
export function waitIpv6DadSettled({ timeoutMs = 4000 } = {}) {
  const t0 = Date.now();
  if (process.platform !== 'linux' || !hasTentativeIpv6()) {
    return Promise.resolve({ settled: true, waitedMs: 0 });
  }
  return new Promise((resolve) => {
    let done = false;
    const proc = spawn('ip', ['-6', 'monitor', 'addr'], { stdio: ['ignore', 'pipe', 'ignore'] });
    proc.unref?.();
    const finish = (settled) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      proc.stdout?.off('data', onEvent);
      try {
        proc.kill('SIGTERM');
      } catch {}
      resolve({ settled, waitedMs: Date.now() - t0 });
    };
    const onEvent = () => {
      if (!hasTentativeIpv6()) finish(true);
    };
    const timer = setTimeout(() => finish(!hasTentativeIpv6()), Math.max(1, timeoutMs));
    timer.unref?.();
    proc.stdout?.on('data', onEvent);
    proc.once('error', () => finish(!hasTentativeIpv6()));
    proc.once('exit', () => finish(!hasTentativeIpv6()));
    onEvent();
  });
}
