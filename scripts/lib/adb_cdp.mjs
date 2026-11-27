import { execFileSync } from 'node:child_process';
import { getFreePort, sleep } from './cdp.mjs';

const DEFAULT_TEST_URL_PATTERNS = ['127.0.0.1:', 'index.html', 'bootprof=', 'replay='];

/** Executes an adb command synchronously and returns trimmed stdout. */
export function adb(serial, args) {
  const full = serial ? ['-s', serial, ...args] : args;
  return execFileSync('adb', full, { encoding: 'utf8' }).trim();
}

/** Detects the active ADB device serial (respecting explicit arg or ADB_SERIAL env). */
export function detectAdbSerial(explicit = null) {
  const wanted = explicit || process.env.ADB_SERIAL;
  if (wanted) return wanted;
  const out = adb(null, ['devices']);
  for (const line of out.split('\n').slice(1)) {
    const [serial, state] = line.trim().split(/\s+/);
    if (serial && state === 'device') return serial;
  }
  throw new Error('No connected ADB device found. Run `adb connect <ip:port>` or plug USB.');
}

/** Fetch wrapper with hard AbortSignal timeout so dead Android DevTools sockets never hang. */
export async function fetchWithTimeout(url, timeoutMs = 4000) {
  return fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
}

/** Fetches and parses JSON with a hard timeout. */
export async function fetchJsonTimeout(url, timeoutMs = 4000) {
  const res = await fetchWithTimeout(url, timeoutMs);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.json();
}

/** Discovers all active `@chrome_devtools_remote*` abstract unix sockets on the Android device. */
export function discoverDevToolsSockets(serial, preferredSocket = 'chrome_devtools_remote') {
  const sockets = new Set();
  if (preferredSocket) sockets.add(preferredSocket);
  try {
    const raw = adb(serial, ['shell', 'cat /proc/net/unix']);
    for (const m of raw.matchAll(/@(chrome_devtools_remote[^\s]*)/g)) {
      if (m[1]) sockets.add(m[1]);
    }
  } catch {
    // Fallback to preferredSocket only
  }
  return [...sockets];
}

/** Checks if a browser tab URL belongs to an automated local test/benchmark session. */
export function isTestTabUrl(url, extraPatterns = []) {
  if (!url) return false;
  const patterns = extraPatterns.length
    ? [...DEFAULT_TEST_URL_PATTERNS, ...extraPatterns]
    : DEFAULT_TEST_URL_PATTERNS;
  return patterns.some((p) => p && url.includes(p));
}

/** Closes every matching test tab on an already-forwarded local CDP port. */
export async function closeStaleTabsOnPort(cdpPort, extraPatterns = []) {
  let closed = 0;
  try {
    const pages = await fetchJsonTimeout(`http://127.0.0.1:${cdpPort}/json`, 3000);
    for (const p of pages) {
      if (p.type === 'page' && isTestTabUrl(p.url, extraPatterns)) {
        await fetchWithTimeout(`http://127.0.0.1:${cdpPort}/json/close/${p.id}`, 2500).catch(() => {});
        closed++;
      }
    }
    if (closed > 0) await sleep(200);
  } catch {
    // Socket may be closed or inactive
  }
  return closed;
}

/** Sweeps ALL active Chrome/Brave DevTools sockets on Android and closes every leftover test tab. */
export async function closeAllStaleAndroidTabs(
  serial,
  { extraPatterns = [], preferredSocket = 'chrome_devtools_remote' } = {}
) {
  const sockets = discoverDevToolsSockets(serial, preferredSocket);
  let totalClosed = 0;
  for (const sock of sockets) {
    const tmpPort = await getFreePort();
    try {
      adb(serial, ['forward', `tcp:${tmpPort}`, `localabstract:${sock}`]);
      totalClosed += await closeStaleTabsOnPort(tmpPort, extraPatterns);
    } catch {
      // Ignore unreachable sockets
    } finally {
      try {
        adb(serial, ['forward', '--remove', `tcp:${tmpPort}`]);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
  return totalClosed;
}

/** Resolves the VIEW activity for browserPkg and opens url on Android. */
export function launchAndroidBrowser(serial, browserPkg, url) {
  const quotedUrl = `'${url.replace(/'/g, "'\\''")}'`;
  let comp = '';
  try {
    comp = adb(serial, [
      'shell',
      'cmd',
      'package',
      'resolve-activity',
      '--brief',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      quotedUrl,
      browserPkg,
    ])
      .split('\n')
      .pop()
      .trim();
  } catch {
    // Fallback to package name
  }
  const args = ['shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', quotedUrl];
  if (comp.startsWith(`${browserPkg}/`)) args.push('-n', comp);
  else args.push(browserPkg);
  adb(serial, args);
}

/** Removes listed adb forward/reverse TCP ports cleanly without throwing. */
export function cleanupAdbTunnels(serial, { forwardPorts = [], reversePorts = [] } = {}) {
  for (const p of reversePorts) {
    if (!p) continue;
    try {
      adb(serial, ['reverse', '--remove', `tcp:${p}`]);
    } catch {
      // Ignore already removed
    }
  }
  for (const p of forwardPorts) {
    if (!p) continue;
    try {
      adb(serial, ['forward', '--remove', `tcp:${p}`]);
    } catch {
      // Ignore already removed
    }
  }
}

/** Restores Android user-rotation to free. */
export function restoreAndroidRotation(serial) {
  try {
    adb(serial, ['shell', 'wm', 'user-rotation', 'free']);
  } catch {
    try {
      adb(serial, ['shell', 'wm', 'set-user-rotation', 'free']);
    } catch {
      // Ignore
    }
  }
}
