/**
 * Shared Android ADB + CDP + `./scripts/serve.sh` launcher for GPU A/B benchmarks
 * (`scripts/bench_gi_gpu.mjs`, `scripts/bench_sun_gpu.mjs`).
 */
import { execFileSync } from 'node:child_process';
import {
  createCdpClient,
  getFreePort,
  openWebSocket,
  startStaticServerReady,
  waitForPageTarget,
  withTimeout,
} from './cdp.mjs';
import { retryWithWakeup } from './obs_ws.mjs';

const DEFAULT_TEST_URL_PATTERNS = ['127.0.0.1:', 'index.html', 'bootprof=', 'replay='];

export function adbCmd(serial, args, timeoutOrOpts = 20000) {
  const isOpts = timeoutOrOpts !== null && typeof timeoutOrOpts === 'object';
  const timeout = isOpts ? (timeoutOrOpts.timeout ?? 20000) : timeoutOrOpts;
  const allowFail = isOpts ? Boolean(timeoutOrOpts.allowFail) : false;
  const full = serial ? ['-s', serial, ...args] : args;
  try {
    return execFileSync('adb', full, { encoding: 'utf8', timeout }).trim();
  } catch (err) {
    if (allowFail) return '';
    throw err;
  }
}

export const adb = adbCmd;

export async function fetchWithTimeout(url, timeoutMs = 4000) {
  return fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
}

export async function fetchJsonTimeout(url, timeoutMs = 4000) {
  const res = await fetchWithTimeout(url, timeoutMs);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.json();
}

export function discoverDevToolsSockets(serial, preferredSocket = 'chrome_devtools_remote') {
  const sockets = new Set();
  if (preferredSocket) sockets.add(preferredSocket);
  try {
    const raw = adbCmd(serial, ['shell', 'cat /proc/net/unix']);
    for (const m of raw.matchAll(/@(chrome_devtools_remote[^\s]*)/g)) {
      if (m[1]) sockets.add(m[1]);
    }
  } catch {
    // Fallback to preferredSocket only
  }
  return [...sockets];
}

export function isTestTabUrl(url, extraPatterns = []) {
  if (!url) return false;
  const patterns = extraPatterns.length
    ? [...DEFAULT_TEST_URL_PATTERNS, ...extraPatterns]
    : DEFAULT_TEST_URL_PATTERNS;
  return patterns.some((p) => p && url.includes(p));
}

export async function fetchBrowserWsUrl(cdpPort, timeoutMs = 2000) {
  const ver = await fetchJsonTimeout(`http://127.0.0.1:${cdpPort}/json/version`, timeoutMs);
  if (!ver?.webSocketDebuggerUrl) {
    throw new Error(`CDP /json/version missing webSocketDebuggerUrl on port ${cdpPort}`);
  }
  const u = new URL(ver.webSocketDebuggerUrl);
  u.hostname = '127.0.0.1';
  u.port = String(cdpPort);
  return u.toString();
}

async function closeTargetsViaBrowserWs(cdpPort, targetIds) {
  const closedIds = new Set();
  const wsUrl = await fetchBrowserWsUrl(cdpPort, 2000);
  const ws = await openWebSocket(wsUrl, 2500);
  const { call } = createCdpClient(ws);
  try {
    for (const targetId of targetIds) {
      try {
        const res = await withTimeout(call('Target.closeTarget', { targetId }), 2500);
        if (res?.success !== false) closedIds.add(targetId);
      } catch {
        // Leave targetId unclosed so HTTP fallback can handle it
      }
    }
  } finally {
    try {
      ws.close();
    } catch {}
  }
  return closedIds;
}

export async function closeStaleTabsOnPort(cdpPort, extraPatterns = []) {
  let closed = 0;
  try {
    const pages = await fetchJsonTimeout(`http://127.0.0.1:${cdpPort}/json`, 3000);
    const staleIds = pages.filter((p) => p.type === 'page' && isTestTabUrl(p.url, extraPatterns)).map((p) => p.id);
    if (staleIds.length === 0) return 0;
    let closedViaWs = new Set();
    try {
      closedViaWs = await closeTargetsViaBrowserWs(cdpPort, staleIds);
    } catch {
      // Browser WS unavailable; fall back to HTTP close for all stale IDs
    }
    closed = closedViaWs.size;
    for (const id of staleIds) {
      if (closedViaWs.has(id)) continue;
      const res = await fetchWithTimeout(`http://127.0.0.1:${cdpPort}/json/close/${id}`, 2500).catch(() => null);
      if (res?.ok) closed++;
    }
  } catch {
    // Socket may be closed or inactive
  }
  return closed;
}

export async function closeAllStaleAndroidTabs(
  serial,
  { extraPatterns = [], preferredSocket = 'chrome_devtools_remote' } = {}
) {
  const sockets = discoverDevToolsSockets(serial, preferredSocket);
  let totalClosed = 0;
  for (const sock of sockets) {
    const tmpPort = await getFreePort();
    try {
      adbCmd(serial, ['forward', `tcp:${tmpPort}`, `localabstract:${sock}`]);
      totalClosed += await closeStaleTabsOnPort(tmpPort, extraPatterns);
    } catch {
      // Ignore unreachable sockets
    } finally {
      try {
        adbCmd(serial, ['forward', '--remove', `tcp:${tmpPort}`]);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
  return totalClosed;
}

export function launchAndroidBrowser(serial, browserPkg, url) {
  const quotedUrl = `'${url.replace(/'/g, "'\\''")}'`;
  let comp = '';
  try {
    comp = resolveBrowserActivity(serial, browserPkg);
  } catch {
    // Fallback to package name
  }
  const args = ['shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', quotedUrl];
  if (comp.startsWith(`${browserPkg}/`)) args.push('-n', comp);
  else args.push(browserPkg);
  adbCmd(serial, args);
}

export function cleanupAdbTunnels(serial, { forwardPorts = [], reversePorts = [] } = {}) {
  for (const p of reversePorts) {
    if (!p) continue;
    try {
      adbCmd(serial, ['reverse', '--remove', `tcp:${p}`]);
    } catch {
      // Ignore already removed
    }
  }
  for (const p of forwardPorts) {
    if (!p) continue;
    try {
      adbCmd(serial, ['forward', '--remove', `tcp:${p}`]);
    } catch {
      // Ignore already removed
    }
  }
}

export function restoreAndroidRotation(serial) {
  try {
    adbCmd(serial, ['shell', 'wm', 'user-rotation', 'free']);
  } catch {
    try {
      adbCmd(serial, ['shell', 'wm', 'set-user-rotation', 'free']);
    } catch {
      // Ignore
    }
  }
}

export function detectAdbSerial(explicit) {
  if (explicit) return explicit;
  const ready = adbCmd(null, ['devices'])
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p[0] && p[1] === 'device')
    .map((p) => p[0]);
  if (ready.length !== 1) throw new Error(`Expected 1 ADB device, found ${ready.length}`);
  return ready[0];
}

export function readAndroidBattery(serial) {
  const out = adbCmd(serial, ['shell', 'dumpsys battery']);
  const tempMatch = /temperature:\s*(\d+)/.exec(out);
  const levelMatch = /level:\s*(\d+)/.exec(out);
  return {
    tempC: tempMatch ? Number(tempMatch[1]) / 10 : null,
    batteryPct: levelMatch ? Number(levelMatch[1]) : null,
  };
}

export function readAndroidTelemetry(serial) {
  const model = adbCmd(serial, ['shell', 'getprop ro.product.model']);
  const soc = adbCmd(serial, ['shell', 'getprop ro.hardware']);
  const androidVer = adbCmd(serial, ['shell', 'getprop ro.build.version.release']);
  const thermalRaw = adbCmd(serial, ['shell', 'dumpsys thermalservice']);
  const statusMatch = /Thermal Status:\s*(\d+)/.exec(thermalRaw);
  const batt = readAndroidBattery(serial);
  return {
    platform: 'android-adb',
    model,
    soc,
    androidVer,
    thermalStatus: statusMatch ? Number(statusMatch[1]) : null,
    batteryTempC: batt.tempC,
    batteryPct: batt.batteryPct,
  };
}

export function resolveBrowserActivity(serial, pkg) {
  const out = adbCmd(serial, [
    'shell',
    `cmd package resolve-activity --brief -a android.intent.action.VIEW -d https://example.com ${pkg}`,
  ]);
  const lines = out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.includes('/'));
  return lines[lines.length - 1] || `${pkg}/com.google.android.apps.chrome.Main`;
}

export async function startServeSh(port) {
  return startStaticServerReady(port);
}

/**
 * Event-driven Android CDP page target discovery via `/json/version` + `Target.setDiscoverTargets`
 * (reuses `waitForPageTarget`, zero blind sleep polling).
 */
export async function findAndroidTarget(cdpPort, urlMatch, { timeoutMs = 12000, excludeIds = null } = {}) {
  const matchStr = typeof urlMatch === 'number' ? `127.0.0.1:${urlMatch}` : String(urlMatch);
  const t0 = Date.now();
  try {
    const browserWsUrl = await retryWithWakeup({
      attempt: () => fetchBrowserWsUrl(cdpPort, 2000),
      timeoutMs,
      fallbackMs: 150,
      timeoutError: () => new Error(`Android DevTools /json/version timeout on port ${cdpPort}`),
    });
    const remaining = Math.max(500, timeoutMs - (Date.now() - t0));
    return await waitForPageTarget(browserWsUrl, cdpPort, 'android-adb', matchStr, remaining, { excludeIds });
  } catch {
    return null;
  }
}

function readSysSetting(serial, key) {
  try {
    const v = adbCmd(serial, ['shell', 'settings', 'get', 'system', key]);
    return v && v !== 'null' ? v : null;
  } catch {
    return null;
  }
}

function writeSysSetting(serial, key, val, timeout = 8000) {
  if (val == null) return false;
  try {
    const full = serial
      ? ['-s', serial, 'shell', 'settings', 'put', 'system', key, String(val)]
      : ['shell', 'settings', 'put', 'system', key, String(val)];
    execFileSync('adb', full, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'] });
    return true;
  } catch {
    return false;
  }
}

function parseRotEnum(val) {
  const m = { ROTATION_0: '0', ROTATION_90: '1', ROTATION_180: '2', ROTATION_270: '3' };
  return m[val] ?? (/^[0-3]$/.test(String(val)) ? String(val) : '0');
}

export function snapshotAndroidDeviceState(serial) {
  let [wmRotationMode, wmUserRotation] = [null, null];
  try {
    const disp = adbCmd(serial, [
      'shell',
      'dumpsys window displays | grep -E "mUserRotation(Mode)?=" | head -n 4',
    ]);
    wmRotationMode = /mUserRotationMode=([A-Z0-9_]+)/.exec(disp)?.[1] ?? null;
    const rot = /mUserRotation=([A-Z0-9_]+)/.exec(disp)?.[1];
    if (rot) wmUserRotation = parseRotEnum(rot);
  } catch {}
  return {
    accelerometer_rotation: readSysSetting(serial, 'accelerometer_rotation'),
    user_rotation: readSysSetting(serial, 'user_rotation'),
    haptic_feedback_enabled: readSysSetting(serial, 'haptic_feedback_enabled'),
    vibrate_on: readSysSetting(serial, 'vibrate_on'),
    wmRotationMode,
    wmUserRotation,
    mutatedSystemHaptics: false,
  };
}

export function restoreAndroidDeviceState(serial, snap) {
  if (!snap) return;
  const wasLocked =
    snap.wmRotationMode === 'USER_ROTATION_LOCKED' ||
    (snap.wmRotationMode == null && snap.accelerometer_rotation === '0');
  const prevRot = snap.wmUserRotation ?? snap.user_rotation ?? '0';
  try {
    adbCmd(serial, ['shell', 'wm', 'user-rotation', ...(wasLocked ? ['lock', String(prevRot)] : ['free'])], 5000);
  } catch {
    try {
      adbCmd(
        serial,
        ['shell', 'wm', 'set-user-rotation', ...(wasLocked ? ['lock', String(prevRot)] : ['free'])],
        5000
      );
    } catch {}
  }
  writeSysSetting(serial, 'accelerometer_rotation', snap.accelerometer_rotation, 5000);
  writeSysSetting(serial, 'user_rotation', snap.user_rotation, 5000);
  if (snap.mutatedSystemHaptics) {
    writeSysSetting(serial, 'haptic_feedback_enabled', snap.haptic_feedback_enabled, 5000);
    writeSysSetting(serial, 'vibrate_on', snap.vibrate_on, 5000);
  }
}

export const MUTE_HAPTICS_JS = `(() => {
  try {
    if (typeof navigator !== 'undefined')
      Object.defineProperty(navigator, 'vibrate', { configurable: true, writable: true, value: () => false });
  } catch { try { navigator.vibrate = () => false; } catch {} }
  try {
    const g = window.__IRON_BASTION__;
    if (g?.settings && 'haptics' in g.settings) g.settings.haptics = false;
  } catch {}
})()`;

async function cleanupAndroidPorts(serial, cdpPort, httpPort, deviceSnap = null) {
  try {
    const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
    for (const p of pages) {
      if (p.url?.includes(`127.0.0.1:${httpPort}`)) {
        await fetch(`http://127.0.0.1:${cdpPort}/json/close/${p.id}`).catch(() => {});
      }
    }
  } catch {
    // ignore cleanup fetch failures
  }
  if (deviceSnap) {
    try {
      restoreAndroidDeviceState(serial, deviceSnap);
    } catch {
      // ignore teardown restore errors so port cleanup still runs
    }
  }
  for (const args of [
    ['forward', '--remove', `tcp:${cdpPort}`],
    ['reverse', '--remove', `tcp:${httpPort}`],
  ]) {
    try {
      adbCmd(serial, args, 5000);
    } catch {
      // ignore teardown errors
    }
  }
}

function attachCdpSocket(ws) {
  const { call, evalJS: baseEval, errors } = createCdpClient(ws, { throwOnException: true });
  const evalJS = (expression, opts = {}) => baseEval(expression, { awaitPromise: true, ...opts });
  for (const sym of Object.getOwnPropertySymbols(baseEval)) evalJS[sym] = baseEval[sym];
  return { call, evalJS, errors };
}

export async function wakeAndroidDisplay120Hz(call) {
  if (typeof call !== 'function') return;
  try {
    await call('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 16, y: 16, id: 1 }],
    });
    await call('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await call('Runtime.evaluate', {
      expression: `(async () => {
        if (!document.fullscreenElement && document.documentElement?.requestFullscreen) {
          await document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
        }
        return Boolean(document.fullscreenElement);
      })()`,
      userGesture: true,
      awaitPromise: true,
      returnByValue: true,
    });
  } catch {
    // ignore if browser blocks fullscreen or input dispatch
  }
}

export async function openAndroidSession({
  serial,
  browser,
  httpPort,
  query = 'noattract=1&shaderDebug=1',
  urlPath = null,
  wakeDisplay = true,
}) {
  const cdpPort = await getFreePort();
  const deviceSnap = snapshotAndroidDeviceState(serial);
  const m1 = writeSysSetting(serial, 'haptic_feedback_enabled', '0');
  const m2 = writeSysSetting(serial, 'vibrate_on', '0');
  deviceSnap.mutatedSystemHaptics = m1 || m2;
  adbCmd(serial, ['reverse', `tcp:${httpPort}`, `tcp:${httpPort}`]);
  try {
    adbCmd(serial, ['shell', 'wm user-rotation lock 1']);
  } catch {
    // ignore if rotation lock unavailable
  }
  const url = urlPath
    ? `http://127.0.0.1:${httpPort}${urlPath}`
    : `http://127.0.0.1:${httpPort}/index.html?${query}`;
  const activity = resolveBrowserActivity(serial, browser);
  adbCmd(serial, ['shell', `am start -W -a android.intent.action.VIEW -d "${url}" -n "${activity}"`]);
  adbCmd(serial, ['forward', `tcp:${cdpPort}`, 'localabstract:chrome_devtools_remote']);

  const target = await findAndroidTarget(cdpPort, httpPort);
  if (!target) {
    await cleanupAndroidPorts(serial, cdpPort, httpPort, deviceSnap);
    throw new Error(`Android CDP target not found for ${browser} at ${url}`);
  }

  const ws = await openWebSocket(target.webSocketDebuggerUrl, 10000);

  const { call, evalJS, errors } = attachCdpSocket(ws);
  await call('Runtime.enable');
  await call('Page.enable');
  await call('Page.addScriptToEvaluateOnNewDocument', { source: MUTE_HAPTICS_JS });
  const savedLocalStorage = await evalJS(
    '(() => { try { return JSON.stringify(Object.entries(localStorage)); } catch { return null; } })()'
  ).catch(() => null);
  await evalJS(MUTE_HAPTICS_JS).catch(() => {});
  if (wakeDisplay) await wakeAndroidDisplay120Hz(call);
  return {
    ws,
    call,
    evalJS,
    errors,
    cdpPort,
    targetId: target.id,
    close: async () => {
      if (savedLocalStorage !== null) {
        await withTimeout(
          evalJS(
            `(() => { try { localStorage.clear(); for (const [k, v] of ${savedLocalStorage}) localStorage.setItem(k, v); } catch {} })()`
          ),
          3000,
          () => null
        ).catch(() => {});
      }
      try {
        ws.close();
      } catch {
        // ignore close error
      }
      await cleanupAndroidPorts(serial, cdpPort, httpPort, deviceSnap);
    },
  };
}
