import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

export function startStaticServer(port) {
  return spawn('bash', [path.join(REPO_ROOT, 'scripts/serve.sh'), '127.0.0.1', String(port)], {
    cwd: REPO_ROOT,
    stdio: 'ignore',
  });
}

async function fetchCdpTarget(cdpPort, urlMatch) {
  try {
    const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
    return pages.find((p) => p.type === 'page' && p.url.includes(urlMatch)) || null;
  } catch {
    return null;
  }
}

/**
 * Event-driven Chrome DevTools readiness: listens for `DevTools listening on ws://...`
 * on stderr and fails fast if the browser exits prematurely (zero blind boot sleep).
 */
function waitDevToolsPort(chrome, label, stderrChunks, watchdogMs = 60000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      const tail = stderrChunks.join('').trim().slice(-400);
      done(
        reject,
        new Error(`[${label}] Chrome DevTools watchdog (${watchdogMs}ms) exceeded${tail ? ` (${tail})` : ''}`)
      );
    }, watchdogMs);
    chrome.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (stderrChunks.length < 30) stderrChunks.push(text);
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(text);
      if (match) done(resolve, Number(match[1]));
    });
    chrome.once('exit', (code) => {
      const tail = stderrChunks.join('').trim().slice(-400);
      done(
        reject,
        new Error(`[${label}] Chrome exited before DevTools ready (code=${code})${tail ? ` (${tail})` : ''}`)
      );
    });
  });
}

async function waitForPageTarget(cdpPort, label, urlMatch, watchdogMs = 15000) {
  const deadline = Date.now() + watchdogMs;
  while (Date.now() < deadline) {
    const target = await fetchCdpTarget(cdpPort, urlMatch);
    if (target) return target;
    await sleep(50);
  }
  throw new Error(`[${label}] CDP page target matching '${urlMatch}' not found on port ${cdpPort}`);
}

function isRelevantConsoleError(params) {
  if (params.type !== 'error' && params.type !== 'warning') return false;
  const txt = JSON.stringify(params.args);
  return params.type === 'error' || txt.includes('WebGL') || txt.includes('THREE');
}

function isIgnoredAssetUrl(url) {
  return Boolean(url?.endsWith('/favicon.ico'));
}

function isExternalGoogleFontUrl(url) {
  return typeof url === 'string' && /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(url);
}

function isTransientExternalFontError(errorText, url) {
  if (!errorText) return false;
  if (errorText.includes('ERR_CERT_VERIFIER_CHANGED')) {
    // Local test servers run over plain HTTP; ERR_CERT_VERIFIER_CHANGED only occurs on external
    // HTTPS requests (e.g. Google Fonts / preconnect where requestWillBeSent may not supply a URL).
    return !url || isExternalGoogleFontUrl(url);
  }
  const isTransientNetDrop =
    errorText.includes('ERR_CONNECTION_CLOSED') ||
    errorText.includes('ERR_CONNECTION_RESET') ||
    errorText.includes('ERR_TIMED_OUT');
  return isTransientNetDrop && (!url || isExternalGoogleFontUrl(url));
}

function onNetworkRequestWillBeSent(params, _errors, requestUrls) {
  if (params?.requestId && params?.request?.url) requestUrls.set(params.requestId, params.request.url);
}

function onNetworkLoadingFinished(params, _errors, requestUrls) {
  if (params?.requestId) requestUrls.delete(params.requestId);
}

function onNetworkResponseReceived(params, errors) {
  const resp = params?.response;
  if (resp && resp.status >= 400 && !isIgnoredAssetUrl(resp.url)) errors.push(`HTTP ${resp.status}: ${resp.url}`);
}

function onNetworkLoadingFailed(params, errors, requestUrls) {
  const reqUrl = params?.requestId ? requestUrls.get(params.requestId) : '';
  if (params?.requestId) requestUrls.delete(params.requestId);
  if (!params?.canceled && !isTransientExternalFontError(params?.errorText, reqUrl)) {
    errors.push(`NET_FAIL: ${params?.errorText || 'unknown'} (${params?.type || ''})`);
  }
}

const NETWORK_CDP_HANDLERS = {
  'Network.requestWillBeSent': onNetworkRequestWillBeSent,
  'Network.loadingFinished': onNetworkLoadingFinished,
  'Network.responseReceived': onNetworkResponseReceived,
  'Network.loadingFailed': onNetworkLoadingFailed,
};

function recordNetworkCdpError(method, params, errors, requestUrls) {
  const fn = NETWORK_CDP_HANDLERS[method];
  if (!fn) return false;
  fn(params, errors, requestUrls);
  return true;
}

function recordCdpError(msg, onConsole, errors, requestUrls) {
  const { method, params } = msg;
  if (recordNetworkCdpError(method, params, errors, requestUrls)) return;
  if (method === 'Runtime.exceptionThrown') {
    errors.push('EXCEPTION: ' + JSON.stringify(params.exceptionDetails));
    return;
  }
  if (method === 'Runtime.consoleAPICalled') {
    if (onConsole) onConsole(params, errors);
    else if (isRelevantConsoleError(params))
      errors.push(`${params.type.toUpperCase()}: ${JSON.stringify(params.args)}`);
    return;
  }
  if (method === 'Log.entryAdded' && params?.entry?.level === 'error' && !isIgnoredAssetUrl(params.entry.url)) {
    if (isTransientExternalFontError(params.entry.text, params.entry.url)) return;
    errors.push(`LOG_ERROR: ${params.entry.text} (${params.entry.url || ''})`);
  }
}

function createCdpClient(ws, onConsole = null) {
  let id = 1;
  const errors = [];
  const requestUrls = new Map();
  ws.addEventListener('message', (ev) => {
    recordCdpError(JSON.parse(ev.data), onConsole, errors, requestUrls);
  });

  const call = (method, params = {}) =>
    new Promise((resolve) => {
      const reqId = id++;
      const handler = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id === reqId) {
          ws.removeEventListener('message', handler);
          resolve(msg.result);
        }
      };
      ws.addEventListener('message', handler);
      ws.send(JSON.stringify({ id: reqId, method, params }));
    });

  const evalJS = async (expression) => {
    const res = await call('Runtime.evaluate', { expression, returnByValue: true });
    return res?.result?.value;
  };

  return { call, evalJS, errors };
}

function cleanupChrome(chrome, userDataDir, ws, removeUserDataDir = true) {
  try {
    ws?.close();
  } catch {
    // ignore close error
  }
  const waitExit =
    !removeUserDataDir && chrome.exitCode === null && !chrome.killed
      ? new Promise((resolve) => {
          const timer = setTimeout(() => {
            try {
              chrome.kill('SIGKILL');
            } catch {
              // ignore kill error
            }
            resolve();
          }, 1500);
          chrome.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        })
      : Promise.resolve();
  try {
    chrome.kill();
  } catch {
    // ignore kill error
  }
  if (removeUserDataDir) {
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // ignore temp dir cleanup error
    }
  }
  return waitExit;
}

let cachedChromiumBin = null;
let cachedHardwareVulkan = null;

function commandExists(bin) {
  if (bin.startsWith('/')) return fs.existsSync(bin);
  try {
    execFileSync('which', [bin], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function resolveChromiumBinary() {
  if (cachedChromiumBin) return cachedChromiumBin;
  const candidates = [
    process.env.CHROME_BIN,
    'google-chrome',
    'chromium',
    'chromium-browser',
    '/opt/brave.com/brave/brave',
    'brave-browser-stable',
    'brave-browser',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (commandExists(bin)) {
      cachedChromiumBin = bin;
      return bin;
    }
  }
  return 'google-chrome';
}

function hasHardwareVulkanGpu() {
  if (cachedHardwareVulkan !== null) return cachedHardwareVulkan;
  try {
    const out = execFileSync('vulkaninfo', ['--summary'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    cachedHardwareVulkan = /deviceType\s*=\s*PHYSICAL_DEVICE_TYPE_(?:DISCRETE|INTEGRATED)_GPU/.test(out);
  } catch {
    cachedHardwareVulkan = false;
  }
  return cachedHardwareVulkan;
}

export function resolveEffectiveGpuMode(requestedGpu = 'swiftshader') {
  const mode = String(process.env.CDP_GPU || requestedGpu || 'swiftshader').toLowerCase();
  if (mode === 'swiftshader' || mode === 'gl') return mode;
  if (mode === 'vulkan' || mode === 'auto') {
    if (hasHardwareVulkanGpu()) return 'vulkan';
    if (fs.existsSync('/dev/dri/renderD128')) return 'gl';
    return mode === 'auto' ? 'swiftshader' : 'vulkan';
  }
  return 'swiftshader';
}

function resolveGpuFlags(gpu) {
  const eff = resolveEffectiveGpuMode(gpu);
  if (eff === 'vulkan') {
    return ['--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan'];
  }
  if (eff === 'gl') {
    return ['--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=gl'];
  }
  return ['--use-gl=angle', '--use-angle=swiftshader'];
}

function buildChromeArgs(
  url,
  viewport,
  userDataDir,
  { gpu, headless, fullscreen, appMode, windowClass, extraFlags }
) {
  const gpuFlags = resolveGpuFlags(gpu);
  const sandboxFlags = headless ? ['--headless=new', '--no-sandbox', '--disable-gpu-sandbox'] : [];
  const args = [
    ...sandboxFlags,
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${userDataDir}`,
    ...gpuFlags,
    '--enable-webgl',
    `--window-size=${viewport.width},${viewport.height}`,
    '--remote-debugging-port=0',
    ...(fullscreen ? ['--start-fullscreen'] : []),
    ...(windowClass ? [`--class=${windowClass}`] : []),
    ...extraFlags,
    appMode ? `--app=${url}` : url,
  ];
  return args;
}

/**
 * Opens a Chromium (SwiftShader or Vulkan WebGL) session over CDP.
 * Supports both headless CI mode (default) and visible `--app` window mode for OBS capture.
 * `viewport` = { width, height, mobile, touch }.
 */
export async function openSession(
  url,
  label,
  viewport,
  {
    urlMatch = 'index.html',
    onConsole = null,
    gpu = 'swiftshader',
    headless = true,
    fullscreen = false,
    appMode = false,
    windowClass = null,
    extraFlags = [],
    env = null,
    emulateMetrics = true,
    userDataDir: sharedUserDataDir = null,
  } = {}
) {
  const ownsUserDataDir = !sharedUserDataDir;
  const userDataDir = sharedUserDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'iron-bastion-cdp-'));
  const stderrChunks = [];
  const chromeArgs = buildChromeArgs(url, viewport, userDataDir, {
    gpu,
    headless,
    fullscreen,
    appMode,
    windowClass,
    extraFlags,
  });
  const chrome = spawn(resolveChromiumBinary(), chromeArgs, {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: env ? { ...process.env, ...env } : process.env,
  });

  let target;
  let cdpPort;
  try {
    cdpPort = await waitDevToolsPort(chrome, label, stderrChunks);
    target = await waitForPageTarget(cdpPort, label, urlMatch);
  } catch (err) {
    cleanupChrome(chrome, userDataDir, null, ownsUserDataDir);
    throw err;
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  const client = createCdpClient(ws, onConsole);

  await client.call('Runtime.enable');
  await client.call('Page.enable');
  await client.call('Network.enable');
  await client.call('Log.enable');
  if (emulateMetrics) {
    await client.call('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: Boolean(viewport.mobile),
    });
  }
  if (viewport.touch) {
    await client.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  }

  const close = () => cleanupChrome(chrome, userDataDir, ws, ownsUserDataDir);
  return { ...client, ws, close, chrome, cdpPort };
}

export async function waitForGame(evalJS) {
  let pre = null;
  for (let i = 0; i < 150; i++) {
    pre = await evalJS(`(() => {
      const c = document.querySelector("canvas");
      return {
        ready: document.readyState,
        gameLoaded: typeof window.__IRON_BASTION__ !== "undefined",
        canvasW: c ? c.width : 0,
        canvasH: c ? c.height : 0,
        startVisible: document.getElementById("start-screen").classList.contains("active"),
        attractMode: Boolean(window.__IRON_BASTION__?.state?.attractMode)
      };
    })()`);
    if (pre && pre.ready === 'complete' && pre.gameLoaded && pre.canvasW > 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return pre;
}

export async function captureScreenshot(call, outDir, name) {
  fs.mkdirSync(outDir, { recursive: true });
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  const shotPath = path.join(outDir, name);
  fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
  return shotPath;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Awaits `count` real browser requestAnimationFrame callbacks (deterministic under SwiftShader). */
export async function waitFrames(call, count = 2) {
  await call('Runtime.evaluate', {
    expression: `new Promise((r) => { let c = ${count}; const f = () => (--c <= 0 ? r(true) : requestAnimationFrame(f)); requestAnimationFrame(f); })`,
    awaitPromise: true,
    returnByValue: true,
  });
}

/** Polls a JS expression in the page until truthy or throws on timeout. */
export async function waitUntil(evalJS, expression, { timeoutMs = 30000, pollMs = 50, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evalJS(expression)) return true;
    await sleep(pollMs);
  }
  throw new Error(`Timeout (${timeoutMs}ms) waiting for ${label}`);
}

/** Waits until simulation clock (`state.simTime`) advances by at least `deltaSec` seconds. */
export async function waitSimDelta(evalJS, deltaSec, opts = {}) {
  const t0 = Number((await evalJS('window.__IRON_BASTION__.state.simTime')) || 0);
  const target = t0 + deltaSec;
  return waitUntil(evalJS, `window.__IRON_BASTION__.state.simTime >= ${target}`, {
    label: `simTime +${deltaSec}s`,
    ...opts,
  });
}

/** Multi-touch emulation helper over Input.dispatchTouchEvent (keeps the active touch list). */
export function createTouchDevice(call) {
  const active = new Map();
  const send = (type) =>
    call('Input.dispatchTouchEvent', {
      type,
      touchPoints: [...active].map(([id, p]) => ({ x: p.x, y: p.y, id })),
    });
  return {
    down(id, x, y) {
      active.set(id, { x, y });
      return send('touchStart');
    },
    move(id, x, y) {
      active.set(id, { x, y });
      return send('touchMove');
    },
    up(id) {
      active.delete(id);
      return send(active.size > 0 ? 'touchMove' : 'touchEnd');
    },
    releaseAll() {
      active.clear();
      return send('touchEnd');
    },
  };
}
