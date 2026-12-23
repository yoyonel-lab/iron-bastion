/**
 * Shared 100% non-root Docker launcher helpers for `php:8.3-apache`.
 *
 * Runs Apache/PHP entirely under the invoking host UID:GID with `--cap-drop=ALL`
 * and `--security-opt=no-new-privileges`, loading `mod_rewrite` + `mod_headers`
 * via `-C LoadModule` (zero `a2enmod`, zero port 80, zero `root`-owned files on bind-mounts).
 */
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
