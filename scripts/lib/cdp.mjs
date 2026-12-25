import { spawn } from 'node:child_process';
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

const READY_LOG_TAIL_LIMIT = 4096;
const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const PROC_OUTPUT_TAILS = new WeakMap();

function stripAnsi(text) {
  return text.replace(ANSI_ESCAPE_RE, '');
}

function matchStateless(re, text) {
  if (re.sticky) throw new Error('waitServerReady does not support sticky (/y) readyPattern regexes');
  if (re.global) re.lastIndex = 0;
  try {
    return re.exec(text);
  } finally {
    if (re.global) re.lastIndex = 0;
  }
}

function appendTail(buf, chunk, limit = READY_LOG_TAIL_LIMIT) {
  const next = buf + chunk;
  return next.length > limit ? next.slice(-limit) : next;
}

export function startStaticServer(port, serveDir = REPO_ROOT) {
  const proc = spawn('bash', [path.join(REPO_ROOT, 'scripts/serve.sh'), '127.0.0.1', String(port), serveDir], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const tails = { stdout: '', stderr: '' };
  PROC_OUTPUT_TAILS.set(proc, tails);
  proc.stdout?.on('data', (c) => {
    tails.stdout = appendTail(tails.stdout, c.toString('utf8'));
  });
  proc.stderr?.on('data', (c) => {
    tails.stderr = appendTail(tails.stderr, c.toString('utf8'));
  });
  return proc;
}

function waitNetServerListening(server, timeoutMs, label) {
  if (server.listening) return Promise.resolve({ matchedLine: null, status: null });
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.off('listening', onListening);
      server.off('error', onError);
      fn(val);
    };
    const onListening = () => finish(resolve, { matchedLine: null, status: null });
    const onError = (err) => finish(reject, new Error(`[${label}] Server error before ready: ${err.message}`));
    const timer = setTimeout(
      () => finish(reject, new Error(`[${label}] Server listening timeout (${timeoutMs}ms)`)),
      timeoutMs
    );
    timer.unref?.();
    server.once('listening', onListening);
    server.once('error', onError);
  });
}

function buildReadyErrorDetail(getLogs, proc, localTail) {
  const tails = proc ? PROC_OUTPUT_TAILS.get(proc) : null;
  const raw = (getLogs ? getLogs() : '') || localTail || `${tails?.stdout || ''}${tails?.stderr || ''}`;
  const trimmed = raw.trim().slice(-600);
  return trimmed ? `\nServer output:\n${trimmed}` : '';
}

function waitStreamPattern({ proc, stream, includeStderr, readyPattern, timeoutMs, label, getLogs }) {
  const streams = [];
  const mainStream = stream || proc?.stdout || null;
  if (mainStream) streams.push(mainStream);
  if (includeStderr && proc?.stderr && proc.stderr !== mainStream) streams.push(proc.stderr);
  if (streams.length === 0) {
    return Promise.reject(new Error(`[${label}] waitServerReady requires a readable stream or piped proc stdio`));
  }

  const tails = proc ? PROC_OUTPUT_TAILS.get(proc) : null;
  const cachedParts = [];
  if (tails?.stdout) cachedParts.push(tails.stdout);
  if (includeStderr && tails?.stderr) cachedParts.push(tails.stderr);
  const cached = stripAnsi(cachedParts.join('\n'));
  const cachedMatch = cached && matchStateless(readyPattern, cached);
  if (cachedMatch) {
    // Keep draining piped stdout/stderr so long-lived children never block on full 64KB pipe buffers.
    for (const s of streams) s.resume?.();
    return Promise.resolve(cachedMatch[0]);
  }

  if (proc && (proc.exitCode !== null || proc.signalCode !== null)) {
    const detail = buildReadyErrorDetail(getLogs, proc, cached);
    return Promise.reject(
      new Error(
        `[${label}] Process exited before ready (code=${proc.exitCode}, signal=${proc.signalCode})${detail}`
      )
    );
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let buf = cached;
    const cleanup = () => {
      clearTimeout(timer);
      for (const s of streams) s.off('data', onData);
      proc?.off('exit', onExit);
      proc?.off('error', onError);
    };
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(val);
    };
    const onData = (chunk) => {
      buf = appendTail(buf, stripAnsi(chunk.toString('utf8')));
      const m = matchStateless(readyPattern, buf);
      if (m) {
        // Keep draining piped stdout/stderr after removing our listener so long-lived children never block on 64KB buffers.
        for (const s of streams) s.resume?.();
        finish(resolve, m[0]);
      }
    };
    const onExit = (code, signal) => {
      const detail = buildReadyErrorDetail(getLogs, proc, buf);
      finish(
        reject,
        new Error(`[${label}] Process exited before ready (code=${code}, signal=${signal})${detail}`)
      );
    };
    const onError = (err) => {
      finish(reject, new Error(`[${label}] Process spawn error: ${err.message}`));
    };
    const timer = setTimeout(() => {
      const detail = buildReadyErrorDetail(getLogs, proc, buf);
      finish(reject, new Error(`[${label}] Server readiness timeout (${timeoutMs}ms)${detail}`));
    }, timeoutMs);
    timer.unref?.();
    for (const s of streams) s.on('data', onData);
    proc?.once('exit', onExit);
    proc?.once('error', onError);
  });
}

async function verifyHttpOnce(url, expectStatus, timeoutMs, label) {
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(Math.min(timeoutMs, 5000)) });
  const ok =
    typeof expectStatus === 'function'
      ? expectStatus(res.status)
      : typeof expectStatus === 'number'
        ? res.status === expectStatus
        : res.status >= 200 && res.status < 400;
  if (!ok) {
    throw new Error(`[${label}] HTTP readiness check failed at ${url}: status=${res.status}`);
  }
  return res.status;
}

/**
 * Deterministic, event-driven server readiness helper (zero blind sleep polling).
 * Supports Node `http`/`net` servers (`server.once('listening')`), spawned child processes /
 * readable streams (`readyPattern` + instant fail-fast on `proc.once('exit')`), and optional
 * 1-shot HTTP status verification after the readiness signal.
 */
export async function waitServerReady({
  proc = null,
  server = null,
  stream = null,
  includeStderr = false,
  readyPattern = null,
  url = null,
  expectStatus = null,
  timeoutMs = 15000,
  label = 'server',
  getLogs = null,
} = {}) {
  if (!server && !readyPattern && !url) {
    throw new Error(`[${label}] waitServerReady requires at least one of server, readyPattern, or url`);
  }
  let matchedLine = null;
  if (server) {
    await waitNetServerListening(server, timeoutMs, label);
  } else if (readyPattern) {
    matchedLine = await waitStreamPattern({
      proc,
      stream,
      includeStderr,
      readyPattern,
      timeoutMs,
      label,
      getLogs,
    });
  }
  const status = url ? await verifyHttpOnce(url, expectStatus, timeoutMs, label) : null;
  return { matchedLine, status };
}

/**
 * Spawns `./scripts/serve.sh` on `port` and waits deterministically for its `READY` stdout signal
 * (instant fail-fast if `serve.sh` exits early). Kills and reaps the process on failure.
 */
export async function startStaticServerReady(port, serveDir = REPO_ROOT, opts = {}) {
  const proc = startStaticServer(port, serveDir);
  try {
    await waitServerReady({
      proc,
      readyPattern: /^READY\s+http:\/\//m,
      label: opts.label || `serve.sh:${port}`,
      timeoutMs: opts.timeoutMs ?? 10000,
      url: opts.verifyUrl || null,
      expectStatus: opts.expectStatus ?? null,
    });
    return proc;
  } catch (err) {
    try {
      proc.kill();
    } catch {}
    await waitProcessExit(proc, { timeoutMs: 1000, forceSignal: 'SIGKILL' });
    throw err;
  }
}

/**
 * Event-driven process exit waiter (`proc.once('exit')`) with optional SIGKILL escalation and reap grace.
 */
export function waitProcessExit(proc, { timeoutMs = 4000, forceSignal = 'SIGKILL', reapGraceMs = 1000 } = {}) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
    return Promise.resolve(proc?.exitCode ?? null);
  }
  return new Promise((resolve) => {
    let settled = false;
    let reapTimer = null;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(reapTimer);
      proc.off('exit', onExit);
      resolve(code);
    };
    const onExit = (code) => finish(code);
    const timer = setTimeout(() => {
      if (!forceSignal) {
        finish(proc.exitCode);
        return;
      }
      try {
        proc.kill(forceSignal);
      } catch {}
      reapTimer = setTimeout(() => finish(proc.exitCode), reapGraceMs);
      reapTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();
    proc.once('exit', onExit);
  });
}

/**
 * Event-driven Chrome DevTools readiness: listens for `DevTools listening on ws://...`
 * on stderr (buffered across chunk boundaries) and fails fast if the browser exits prematurely.
 */
function waitDevToolsPort(chrome, label, stderrChunks, watchdogMs = 60000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buf = '';
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.stderr?.off('data', onData);
      chrome.off('exit', onExit);
      chrome.stderr?.resume?.();
      fn(val);
    };
    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      if (stderrChunks.length < 30) stderrChunks.push(text);
      buf = appendTail(buf, text);
      const match = /DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\/[^\s]+)/.exec(buf);
      if (match) done(resolve, { browserWsUrl: match[1], cdpPort: Number(match[2]) });
    };
    const onExit = (code) => {
      const tail = stderrChunks.join('').trim().slice(-400);
      done(
        reject,
        new Error(`[${label}] Chrome exited before DevTools ready (code=${code})${tail ? ` (${tail})` : ''}`)
      );
    };
    const timer = setTimeout(() => {
      const tail = stderrChunks.join('').trim().slice(-400);
      done(
        reject,
        new Error(`[${label}] Chrome DevTools watchdog (${watchdogMs}ms) exceeded${tail ? ` (${tail})` : ''}`)
      );
    }, watchdogMs);
    timer.unref?.();
    chrome.stderr?.on('data', onData);
    chrome.once('exit', onExit);
  });
}

/**
 * Event-driven CDP page target discovery via browser-level `Target.setDiscoverTargets`
 * (zero `/json` polling sleep; reacts immediately to `Target.targetCreated` / `targetInfoChanged`).
 */
export function waitForPageTarget(browserWsUrl, cdpPort, label, urlMatch, watchdogMs = 15000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(browserWsUrl);
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {}
      fn(val);
    };
    const timer = setTimeout(
      () =>
        finish(
          reject,
          new Error(`[${label}] CDP page target matching '${urlMatch}' not found on port ${cdpPort}`)
        ),
      watchdogMs
    );
    timer.unref?.();
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ id: 1, method: 'Target.setDiscoverTargets', params: { discover: true } }));
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.method !== 'Target.targetCreated' && msg.method !== 'Target.targetInfoChanged') return;
      const info = msg.params?.targetInfo;
      if (info?.type === 'page' && typeof info.url === 'string' && info.url.includes(urlMatch)) {
        finish(resolve, {
          id: info.targetId,
          url: info.url,
          webSocketDebuggerUrl: `ws://127.0.0.1:${cdpPort}/devtools/page/${info.targetId}`,
        });
      }
    });
    ws.addEventListener('error', () => {
      finish(reject, new Error(`[${label}] Browser CDP WebSocket error on port ${cdpPort}`));
    });
    ws.addEventListener('close', () => {
      finish(reject, new Error(`[${label}] Browser CDP WebSocket closed before target '${urlMatch}' ready`));
    });
  });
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

function buildChromeArgs(
  url,
  viewport,
  userDataDir,
  { gpu, headless, fullscreen, appMode, windowClass, extraFlags }
) {
  const gpuFlags =
    gpu === 'vulkan'
      ? ['--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan']
      : ['--use-gl=angle', '--use-angle=swiftshader'];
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

const VALID_GPU_MODES = new Set(['vulkan', 'swiftshader']);

function probeLinuxRenderNode() {
  try {
    return fs.readdirSync('/dev/dri').some((name) => /^renderD\d+$/.test(name));
  } catch {
    return false;
  }
}

function probeHardwareVulkanIcd() {
  try {
    return fs
      .readdirSync('/usr/share/vulkan/icd.d')
      .some((name) => name.endsWith('.json') && !/^lvp_icd(?:\.[^.]+)?\.json$/i.test(name));
  } catch {
    return false;
  }
}

/**
 * Resolves the default Chromium GPU backend for CDP sessions.
 * Priority: explicit `E2E_GPU` env -> `CI=true|1` forces `swiftshader` -> Linux hardware Vulkan -> `swiftshader`.
 */
export function resolveDefaultGpu(
  env = process.env,
  { hasRenderNode, hasHardwareVulkanIcd, platform = process.platform } = {}
) {
  const override = env?.E2E_GPU?.trim();
  if (override) {
    if (!VALID_GPU_MODES.has(override)) {
      throw new Error(`Invalid E2E_GPU="${override}": expected "vulkan" or "swiftshader"`);
    }
    return override;
  }
  if (env?.CI === 'true' || env?.CI === '1') return 'swiftshader';
  if (platform !== 'linux') return 'swiftshader';
  const renderOk = hasRenderNode !== undefined ? Boolean(hasRenderNode) : probeLinuxRenderNode();
  if (!renderOk) return 'swiftshader';
  const icdOk = hasHardwareVulkanIcd !== undefined ? Boolean(hasHardwareVulkanIcd) : probeHardwareVulkanIcd();
  return icdOk ? 'vulkan' : 'swiftshader';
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
    gpu = resolveDefaultGpu(),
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
  console.log(`[cdp] ${label}: gpu=${gpu}`);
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
  const chrome = spawn('google-chrome', chromeArgs, {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: env ? { ...process.env, ...env } : process.env,
  });

  let target;
  let cdpPort;
  try {
    const devTools = await waitDevToolsPort(chrome, label, stderrChunks);
    cdpPort = devTools.cdpPort;
    target = await waitForPageTarget(devTools.browserWsUrl, cdpPort, label, urlMatch);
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
