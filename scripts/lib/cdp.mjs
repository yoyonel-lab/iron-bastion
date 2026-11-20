import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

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
  return spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { stdio: 'ignore' });
}

async function fetchCdpTarget(cdpPort) {
  try {
    const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
    return pages.find((p) => p.url.includes('index.html')) || null;
  } catch {
    return null;
  }
}

async function findCdpTarget(cdpPort, label, getChromeStatus) {
  for (let i = 0; i < 200; i++) {
    if (getChromeStatus().exited) break;
    await new Promise((r) => setTimeout(r, 200));
    const target = await fetchCdpTarget(cdpPort);
    if (target) return target;
  }
  const { exited, stderr } = getChromeStatus();
  const detail = stderr ? ` (${stderr})` : '';
  throw new Error(`[${label}] Cible Chrome CDP introuvable (exited=${exited})${detail}`);
}

function isRelevantConsoleError(params) {
  if (params.type !== 'error' && params.type !== 'warning') return false;
  const txt = JSON.stringify(params.args);
  return params.type === 'error' || txt.includes('WebGL') || txt.includes('THREE');
}

function createCdpClient(ws) {
  let id = 1;
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push('EXCEPTION: ' + JSON.stringify(msg.params.exceptionDetails));
    } else if (msg.method === 'Runtime.consoleAPICalled' && isRelevantConsoleError(msg.params)) {
      errors.push(`${msg.params.type.toUpperCase()}: ${JSON.stringify(msg.params.args)}`);
    }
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

function cleanupChrome(chrome, userDataDir, ws) {
  try {
    ws?.close();
  } catch {
    // ignore close error
  }
  try {
    chrome.kill();
  } catch {
    // ignore kill error
  }
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {
    // ignore temp dir cleanup error
  }
}

/**
 * Opens a headless Chromium (SwiftShader WebGL) session over CDP.
 * `viewport` = { width, height, mobile, touch }.
 */
export async function openSession(url, label, viewport) {
  const cdpPort = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iron-bastion-cdp-'));
  let exited = false;
  const stderrChunks = [];
  const chrome = spawn(
    'google-chrome',
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${userDataDir}`,
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-webgl',
      `--window-size=${viewport.width},${viewport.height}`,
      `--remote-debugging-port=${cdpPort}`,
      url,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  chrome.stderr?.on('data', (chunk) => {
    if (stderrChunks.length < 20) stderrChunks.push(chunk.toString('utf8'));
  });
  chrome.on('exit', () => {
    exited = true;
  });

  const target = await findCdpTarget(cdpPort, label, () => ({
    exited,
    stderr: stderrChunks.join('').trim().slice(-400),
  })).catch((err) => {
    cleanupChrome(chrome, userDataDir, null);
    throw err;
  });
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  const client = createCdpClient(ws);

  await client.call('Runtime.enable');
  await client.call('Page.enable');
  await client.call('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: Boolean(viewport.mobile),
  });
  if (viewport.touch) {
    await client.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  }

  const close = () => cleanupChrome(chrome, userDataDir, ws);
  return { ...client, close };
}

export async function waitForGame(evalJS) {
  let pre = null;
  for (let i = 0; i < 75; i++) {
    pre = await evalJS(`(() => {
      const c = document.querySelector("canvas");
      return {
        ready: document.readyState,
        gameLoaded: typeof window.__IRON_BASTION__ !== "undefined",
        canvasW: c ? c.width : 0,
        canvasH: c ? c.height : 0,
        startVisible: document.getElementById("start-screen").classList.contains("active")
      };
    })()`);
    if (pre && pre.ready === 'complete' && pre.gameLoaded && pre.canvasW > 0) break;
    await new Promise((r) => setTimeout(r, 200));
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
