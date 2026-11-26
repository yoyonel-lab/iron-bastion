#!/usr/bin/env node
/**
 * Real Android Device Replay Runner & Parity Verifier (ADB + Brave/Chrome WebGL2).
 *
 * Serves the workspace via `./scripts/serve.sh` (`Cache-Control: no-store`), forwards
 * HTTP via `adb reverse` and DevTools via `adb forward`, launches the replay on the
 * connected Android device (e.g. Redmi Note 13 Pro+ 5G), runs either:
 *   - default (fast): `?replay=...&capture=1` stepping `stepDeterministicFrame(180, true)`
 *   - `--live`: real-time 60Hz/120Hz playback visible on the phone screen
 * and asserts 0-diff parity on all 12 metrics + 0 runtime exceptions.
 *
 * Usage:
 *   node scripts/verify_replay_adb.mjs [--only sector1|sector2|sector3|campaign] [--live] [--browser com.brave.browser]
 */
import { execFileSync, spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFreePort, waitForGame, waitUntil, sleep } from './lib/cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const REPLAY_DIR = path.join(ROOT, 'replays');

const PARITY_KEYS = [
  'score',
  'enemiesSpawned',
  'enemiesKilled',
  'ringsSpawned',
  'ringsCollected',
  'barbettesDestroyed',
  'gensDestroyed',
  'bossesDefeated',
  'bombsUsed',
  'deaths',
  'shield',
  'fsm',
];

function readFlag(argv, flag, fallback) {
  const idx = argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= argv.length) return fallback;
  return argv[idx + 1];
}

function adb(serial, args) {
  const full = serial ? ['-s', serial, ...args] : args;
  return execFileSync('adb', full, { encoding: 'utf8' }).trim();
}

function detectAdbSerial() {
  if (process.env.ADB_SERIAL) return process.env.ADB_SERIAL;
  const out = adb(null, ['devices']);
  for (const line of out.split('\n').slice(1)) {
    const [serial, st] = line.trim().split(/\s+/);
    if (serial && st === 'device') return serial;
  }
  throw new Error('No connected ADB device found.');
}

function startNoCacheServer(port) {
  return spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { cwd: ROOT, stdio: 'ignore' });
}

async function waitServerReady(port) {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (r.ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error(`serve.sh did not become ready on port ${port}`);
}

function launchAndroidBrowser(serial, browserPkg, url) {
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
  } catch {}
  const args = ['shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', quotedUrl];
  if (comp.startsWith(`${browserPkg}/`)) args.push('-n', comp);
  else args.push(browserPkg);
  adb(serial, args);
}

async function closeMatchingTabs(cdpPort) {
  try {
    const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
    for (const p of pages) {
      if (p.url && (p.url.includes('127.0.0.1') || p.url.includes('index.html'))) {
        await fetch(`http://127.0.0.1:${cdpPort}/json/close/${p.id}`).catch(() => {});
      }
    }
  } catch {}
}

async function connectAndroidTab(serial, cdpPort, browserPkg, url) {
  await closeMatchingTabs(cdpPort);
  launchAndroidBrowser(serial, browserPkg, url);
  let target = null;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    try {
      const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      target = pages.find((p) => p.url && p.url.includes('replay='));
      if (target) break;
    } catch {}
  }
  if (!target) throw new Error(`Android CDP tab not found for '${browserPkg}' (check screen unlocked)`);

  const wsUrl = target.webSocketDebuggerUrl.replace(/127\.0\.0\.1:\d+/, `127.0.0.1:${cdpPort}`);
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r));

  let seq = 1;
  const listeners = new Map();
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(msg.params.exceptionDetails));
    if (msg.id && listeners.has(msg.id)) {
      const cb = listeners.get(msg.id);
      listeners.delete(msg.id);
      cb(msg.result);
    }
  });

  const call = (method, params = {}) =>
    new Promise((resolve) => {
      const id = seq++;
      listeners.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evalJS = async (expression) => {
    const res = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return res?.result?.value;
  };
  await call('Runtime.enable');
  await call('Page.enable');
  await call('Page.bringToFront');
  return { ws, call, evalJS, errors, targetId: target.id };
}

function diffParity(expected, actual) {
  const diffs = [];
  for (const k of PARITY_KEYS) {
    if (expected[k] !== actual[k]) diffs.push(`${k}: exp=${expected[k]} got=${actual[k]}`);
  }
  return diffs;
}

async function runLiveReplay(evalJS, totalTicks) {
  const timeoutMs = Math.ceil((totalTicks / 60) * 1000 * 2.0) + 15000;
  const startWall = Date.now();
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    window.__REPLAY_FPS__ = [];
    let last = performance.now();
    function sample(now) {
      const st = g.getReplayStatus();
      window.__REPLAY_FPS__.push(now - last);
      last = now;
      if (st && !st.done) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  })()`);
  await waitUntil(evalJS, 'window.__IRON_BASTION__.getReplayStatus()?.done === true', {
    timeoutMs,
    pollMs: 250,
    label: 'live replay finish',
  });
  const wallSec = ((Date.now() - startWall) / 1000).toFixed(1);
  const fpsStats = await evalJS(`(() => {
    const dts = (window.__REPLAY_FPS__ || []).slice(5).filter((d) => d > 0 && d < 500).sort((a, b) => a - b);
    if (!dts.length) return { fps: 0, low1: 0, frames: 0 };
    const avg = dts.reduce((a, b) => a + b, 0) / dts.length;
    const p99 = dts[Math.min(dts.length - 1, Math.floor(dts.length * 0.99))];
    return { fps: Number((1000 / avg).toFixed(1)), low1: Number((1000 / p99).toFixed(1)), frames: dts.length };
  })()`);
  return { wallSec, fpsStats };
}

async function runCaptureReplay(evalJS, totalTicks) {
  const startWall = Date.now();
  let remaining = totalTicks;
  while (remaining > 0) {
    const step = Math.min(180, remaining);
    await evalJS(`window.__IRON_BASTION__.stepDeterministicFrame(${step}, true)`);
    remaining -= step;
  }
  return { wallSec: ((Date.now() - startWall) / 1000).toFixed(1), fpsStats: null };
}

async function runSingleAdbReplay(ctx, fileName) {
  const data = JSON.parse(readFileSync(path.join(REPLAY_DIR, fileName), 'utf8'));
  const capParam = ctx.live ? '' : '&capture=1';
  const url = `http://127.0.0.1:${ctx.httpPort}/index.html?replay=replays/${fileName}${capParam}`;
  const tab = await connectAndroidTab(ctx.serial, ctx.cdpPort, ctx.browserPkg, url);
  try {
    const pre = await waitForGame(tab.evalJS);
    if (!pre?.gameLoaded) throw new Error(`Game failed to load on Android for ${fileName}`);
    await waitUntil(tab.evalJS, 'window.__IRON_BASTION__.getReplayStatus()?.loaded === true', {
      label: `${fileName} loaded on Android`,
      timeoutMs: 20000,
    });
    const gpu = await tab.evalJS(`(() => {
      const gl = window.__IRON_BASTION__.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    })()`);
    const runMeta = ctx.live
      ? await runLiveReplay(tab.evalJS, data.totalTicks)
      : await runCaptureReplay(tab.evalJS, data.totalTicks);
    const status = await tab.evalJS('window.__IRON_BASTION__.getReplayStatus()');
    const drawCalls = await tab.evalJS('window.__IRON_BASTION__.getDrawCalls()');
    const diffs = diffParity(data.expected, status.actual);
    const ok = diffs.length === 0 && tab.errors.length === 0 && status.done;
    return { file: fileName, ok, gpu, drawCalls, diffs, errors: tab.errors, actual: status.actual, ...runMeta };
  } finally {
    try {
      tab.ws.close();
    } catch {}
    await fetch(`http://127.0.0.1:${ctx.cdpPort}/json/close/${tab.targetId}`).catch(() => {});
  }
}

function formatReplayLine(res, live) {
  const a = res.actual;
  const fpsTag = res.fpsStats ? ` fps=${res.fpsStats.fps}(1%L=${res.fpsStats.low1})` : '';
  return `${res.ok ? 'PASS' : 'FAIL'} [ADB ${live ? 'LIVE' : 'CAPTURE'}] ${res.file}: score=${a.score} kills=${a.enemiesKilled}/${a.enemiesSpawned} rings=${a.ringsCollected}/${a.ringsSpawned} barb=${a.barbettesDestroyed} gens=${a.gensDestroyed} boss=${a.bossesDefeated} shield=${a.shield}% deaths=${a.deaths} dc=${res.drawCalls}${fpsTag} wall=${res.wallSec}s errs=${res.errors.length} gpu="${res.gpu}"`;
}

function cleanupAdbTunnels(serial, httpPort, cdpPort, srv) {
  try {
    adb(serial, ['reverse', '--remove', `tcp:${httpPort}`]);
  } catch {}
  try {
    adb(serial, ['forward', '--remove', `tcp:${cdpPort}`]);
  } catch {}
  srv.kill();
}

function selectReplayFiles(only) {
  let files = readdirSync(REPLAY_DIR)
    .filter((f) => f.endsWith('.replay.json'))
    .sort();
  if (only) files = files.filter((f) => f === `${only}.replay.json`);
  if (files.length === 0) throw new Error(`No replay matched --only ${only}`);
  return files;
}

async function main() {
  const argv = process.argv.slice(2);
  const only = readFlag(argv, '--only', null);
  const live = argv.includes('--live');
  const browserPkg = readFlag(argv, '--browser', process.env.ANDROID_BROWSER || 'com.brave.browser');
  const socket = readFlag(argv, '--socket', process.env.ANDROID_CDP_SOCKET || 'chrome_devtools_remote');
  const files = selectReplayFiles(only);

  const serial = detectAdbSerial();
  const httpPort = await getFreePort();
  const cdpPort = await getFreePort();
  const srv = startNoCacheServer(httpPort);
  try {
    await waitServerReady(httpPort);
    adb(serial, ['reverse', `tcp:${httpPort}`, `tcp:${httpPort}`]);
    adb(serial, ['forward', `tcp:${cdpPort}`, `localabstract:${socket}`]);

    const ctx = { serial, httpPort, cdpPort, browserPkg, live };
    let allOk = true;
    for (const f of files) {
      const res = await runSingleAdbReplay(ctx, f);
      console.log(formatReplayLine(res, live));
      if (res.diffs.length > 0) console.error('  PARITY DIFFS:', res.diffs);
      if (res.errors.length > 0) console.error('  CONSOLE ERRORS:', res.errors);
      if (!res.ok) allOk = false;
    }
    if (!allOk) process.exitCode = 1;
  } finally {
    cleanupAdbTunnels(serial, httpPort, cdpPort, srv);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
