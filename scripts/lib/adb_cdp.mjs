/**
 * Shared Android ADB + CDP + `./scripts/serve.sh` launcher for GPU A/B benchmarks
 * (`scripts/bench_gi_gpu.mjs`, `scripts/bench_sun_gpu.mjs`).
 */
import { execFileSync, spawn } from 'node:child_process';
import { getFreePort, sleep } from './cdp.mjs';

const DEFAULT_TEST_URL_PATTERNS = ['127.0.0.1:', 'index.html', 'bootprof=', 'replay='];

export function adbCmd(serial, args) {
  const full = serial ? ['-s', serial, ...args] : args;
  return execFileSync('adb', full, { encoding: 'utf8', timeout: 20000 }).trim();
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
  const proc = spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { stdio: 'ignore' });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return proc;
    } catch {
      // retry until server responds
    }
    await sleep(100);
  }
  proc.kill();
  throw new Error(`serve.sh failed on port ${port}`);
}

async function findAndroidTarget(cdpPort, httpPort) {
  for (let i = 0; i < 40; i++) {
    try {
      const pages = await (
        await fetch(`http://127.0.0.1:${cdpPort}/json`, { signal: AbortSignal.timeout(3000) })
      ).json();
      const hit = pages.find((p) => p.type === 'page' && p.url.includes(`127.0.0.1:${httpPort}`));
      if (hit) return hit;
    } catch {
      // retry until browser tab registers
    }
    await sleep(250);
  }
  return null;
}

function readSysSetting(serial, key) {
  try {
    const v = adbCmd(serial, ['shell', 'settings', 'get', 'system', key]);
    return v && v !== 'null' ? v : null;
  } catch {
    return null;
  }
}

function writeSysSetting(serial, key, val) {
  if (val == null) return false;
  try {
    const full = serial
      ? ['-s', serial, 'shell', 'settings', 'put', 'system', key, String(val)]
      : ['shell', 'settings', 'put', 'system', key, String(val)];
    execFileSync('adb', full, { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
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
    adbCmd(serial, ['shell', 'wm', 'user-rotation', ...(wasLocked ? ['lock', String(prevRot)] : ['free'])]);
  } catch {
    try {
      adbCmd(serial, ['shell', 'wm', 'set-user-rotation', ...(wasLocked ? ['lock', String(prevRot)] : ['free'])]);
    } catch {}
  }
  writeSysSetting(serial, 'accelerometer_rotation', snap.accelerometer_rotation);
  writeSysSetting(serial, 'user_rotation', snap.user_rotation);
  if (snap.mutatedSystemHaptics) {
    writeSysSetting(serial, 'haptic_feedback_enabled', snap.haptic_feedback_enabled);
    writeSysSetting(serial, 'vibrate_on', snap.vibrate_on);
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
  for (const args of [
    ['forward', '--remove', `tcp:${cdpPort}`],
    ['reverse', '--remove', `tcp:${httpPort}`],
  ]) {
    try {
      adbCmd(serial, args);
    } catch {
      // ignore teardown errors
    }
  }
  if (deviceSnap) restoreAndroidDeviceState(serial, deviceSnap);
}

function attachCdpSocket(ws) {
  let seq = 1;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(JSON.stringify(msg.params?.exceptionDetails || msg.params));
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = seq++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evalJS = async (expression) => {
    const res = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails));
    }
    return res?.result?.value;
  };
  return { call, evalJS, errors };
}

export async function wakeAndroidDisplay120Hz(call) {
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
  adbCmd(serial, ['shell', `am start -a android.intent.action.VIEW -d "${url}" -n "${activity}"`]);
  await sleep(1800);
  adbCmd(serial, ['forward', `tcp:${cdpPort}`, 'localabstract:chrome_devtools_remote']);

  const target = await findAndroidTarget(cdpPort, httpPort);
  if (!target) {
    await cleanupAndroidPorts(serial, cdpPort, httpPort, deviceSnap);
    throw new Error(`Android CDP target not found for ${browser} at ${url}`);
  }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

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
    call,
    evalJS,
    errors,
    cdpPort,
    targetId: target.id,
    close: async () => {
      if (savedLocalStorage !== null) {
        await Promise.race([
          evalJS(
            `(() => { try { localStorage.clear(); for (const [k, v] of ${savedLocalStorage}) localStorage.setItem(k, v); } catch {} })()`
          ),
          sleep(3000),
        ]).catch(() => {});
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
