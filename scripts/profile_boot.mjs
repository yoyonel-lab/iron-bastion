#!/usr/bin/env node
/**
 * Cold/Warm Boot Profiler for Iron Bastion (Desktop Vulkan & optional Android ADB).
 *
 * Measures exact end-to-end startup milestones:
 *   - HTML responseEnd, First Paint (FP), First Contentful Paint (FCP / Splash)
 *   - ES Module network waterfall (request count, total KB, last resource arrival)
 *   - Stage-by-stage `window.__BOOT_METRICS__` marks
 *   - Time to First WebGL2 Rendered Frame (`firstRenderMs`)
 *   - Time to Attract-Mode Campaign Replay Running (`attractRunningMs`)
 *   - Time to Interactive Playable Menu (`ttiPlayableMs`)
 *   - Top V8 CPU sampling hotspots during boot
 *
 * Usage:
 *   node scripts/profile_boot.mjs [--adb] [--warm] [--json /tmp/boot.json]
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFreePort, sleep } from './lib/cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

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

const BOOT_PROBE_SCRIPT = `
  window.__BOOT_PROBE__ = {
    splashVisibleMs: null,
    gameLoadedMs: null,
    firstRenderMs: null,
    attractRunningMs: null,
    ttiPlayableMs: null,
  };
  const _watchBoot = () => {
    const p = window.__BOOT_PROBE__;
    const now = performance.now();
    const splash = document.getElementById('splash-screen');
    if (p.splashVisibleMs === null && splash && !splash.classList.contains('hidden')) {
      p.splashVisibleMs = now;
    }
    const g = window.__IRON_BASTION__;
    if (g) {
      if (p.gameLoadedMs === null) p.gameLoadedMs = now;
      if (p.firstRenderMs === null && g.renderer?.info?.render?.calls > 0) p.firstRenderMs = now;
      if (p.attractRunningMs === null && g.state?.attractMode && g.getReplayStatus?.()?.tick > 0) {
        p.attractRunningMs = now;
      }
      const startEl = document.getElementById('start-screen');
      if (p.ttiPlayableMs === null && startEl?.classList.contains('active') && p.firstRenderMs !== null) {
        p.ttiPlayableMs = now;
      }
    }
    if (p.ttiPlayableMs !== null && (p.attractRunningMs !== null || performance.now() - p.ttiPlayableMs > 400)) return;
    requestAnimationFrame(_watchBoot);
  };
  requestAnimationFrame(_watchBoot);
`;

const COLLECT_METRICS_EXPR = `(() => {
  const nav = performance.getEntriesByType('navigation')[0];
  const paints = Object.fromEntries(
    performance.getEntriesByType('paint').map((p) => [p.name, Number(p.startTime.toFixed(1))])
  );
  const res = performance.getEntriesByType('resource').map((r) => ({
    name: r.name.replace(/^http:\\/\\/[^/]+\\//, ''),
    end: Number(r.responseEnd.toFixed(1)),
    bytes: r.decodedBodySize || r.transferSize || 0,
  }));
  const p = window.__BOOT_PROBE__ || {};
  const round = (v) => (typeof v === 'number' ? Number(v.toFixed(1)) : null);
  return {
    nav: {
      responseEnd: round(nav?.responseEnd),
      dcl: round(nav?.domContentLoadedEventEnd),
      load: round(nav?.loadEventEnd),
    },
    paints,
    probe: {
      splashVisibleMs: round(p.splashVisibleMs),
      gameLoadedMs: round(p.gameLoadedMs),
      firstRenderMs: round(p.firstRenderMs),
      attractRunningMs: round(p.attractRunningMs),
      ttiPlayableMs: round(p.ttiPlayableMs),
    },
    bootMarks: window.__BOOT_METRICS__ || null,
    network: {
      totalRequests: res.length,
      totalKB: Number((res.reduce((a, r) => a + r.bytes, 0) / 1024).toFixed(1)),
      lastResourceEndMs: round(Math.max(0, ...res.map((r) => r.end))),
    },
    engine: {
      drawCalls: window.__IRON_BASTION__?.renderer?.info?.render?.calls ?? null,
      programs: window.__IRON_BASTION__?.renderer?.info?.programs?.length ?? null,
      geometries: window.__IRON_BASTION__?.renderer?.info?.memory?.geometries ?? null,
      textures: window.__IRON_BASTION__?.renderer?.info?.memory?.textures ?? null,
      attractMode: Boolean(window.__IRON_BASTION__?.state?.attractMode),
      replayTick: window.__IRON_BASTION__?.getReplayStatus?.()?.tick ?? 0,
    },
  };
})()`;

function summarizeProfile(profile) {
  if (!profile?.nodes || !profile?.samples || !profile?.timeDeltas) return [];
  const nodeMap = new Map(profile.nodes.map((n) => [n.id, n]));
  const parentMap = new Map();
  for (const n of profile.nodes) {
    for (const c of n.children || []) parentMap.set(c, n.id);
  }
  const totalUs = new Map();
  const selfUs = new Map();
  for (let i = 0; i < profile.samples.length; i++) {
    const id = profile.samples[i];
    const dt = profile.timeDeltas[i] || 0;
    selfUs.set(id, (selfUs.get(id) || 0) + dt);
    let cur = id;
    const seen = new Set();
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      totalUs.set(cur, (totalUs.get(cur) || 0) + dt);
      cur = parentMap.get(cur);
    }
  }
  const agg = new Map();
  for (const [id, us] of totalUs.entries()) {
    const cf = nodeMap.get(id)?.callFrame;
    if (!cf?.url || cf.url.includes('vendor/three') || cf.functionName === '(idle)') continue;
    const key = `${cf.functionName || '(module)'} @ ${cf.url.replace(/^http:\/\/[^/]+\//, '')}:${cf.lineNumber + 1}`;
    const prev = agg.get(key) || { totalMs: 0, selfMs: 0 };
    prev.totalMs = Math.max(prev.totalMs, us / 1000);
    prev.selfMs += (selfUs.get(id) || 0) / 1000;
    agg.set(key, prev);
  }
  return [...agg.entries()]
    .map(([fn, v]) => ({ fn, totalMs: Number(v.totalMs.toFixed(1)), selfMs: Number(v.selfMs.toFixed(1)) }))
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, 12);
}

async function openCdpWs(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let seq = 1;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const cb = pending.get(msg.id);
      pending.delete(msg.id);
      cb(msg.result);
    }
  });
  const call = (method, params = {}) =>
    new Promise((resolve) => {
      const id = seq++;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evalJS = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r?.result?.value;
  };
  return { ws, call, evalJS };
}

async function waitBootComplete(evalJS) {
  for (let i = 0; i < 240; i++) {
    const ready = await evalJS(
      'window.__BOOT_PROBE__?.ttiPlayableMs !== null && (window.__BOOT_PROBE__?.attractRunningMs !== null || (performance.now() - window.__BOOT_PROBE__.ttiPlayableMs) > 600)'
    );
    if (ready) break;
    await sleep(50);
  }
}

async function runDesktopProfile(port, warm) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-boot-prof-'));
  const useSwift = process.env.SWIFTSHADER === '1';
  const gpuFlags = useSwift
    ? ['--use-gl=angle', '--use-angle=swiftshader']
    : ['--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan'];
  const chrome = spawn(
    'google-chrome',
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${userDataDir}`,
      ...gpuFlags,
      '--enable-webgl',
      '--window-size=1280,720',
      '--remote-debugging-port=0',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  const cdpPort = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Chrome DevTools watchdog')), 20000);
    chrome.stderr.on('data', (c) => {
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(c.toString('utf8'));
      if (m) {
        clearTimeout(t);
        resolve(Number(m[1]));
      }
    });
  });

  try {
    const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
    const { ws, call, evalJS } = await openCdpWs(pages.find((p) => p.type === 'page').webSocketDebuggerUrl);
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Network.enable');
    await call('Network.setCacheDisabled', { cacheDisabled: !warm });
    await call('Profiler.enable');
    await call('Profiler.setSamplingInterval', { interval: 250 });
    await call('Page.addScriptToEvaluateOnNewDocument', { source: BOOT_PROBE_SCRIPT });
    await call('Profiler.start');
    await call('Page.navigate', { url: `http://127.0.0.1:${port}/index.html` });
    await waitBootComplete(evalJS);
    const profRes = await call('Profiler.stop');
    const metrics = await evalJS(COLLECT_METRICS_EXPR);
    ws.close();
    return {
      target: `desktop-${useSwift ? 'swiftshader' : 'vulkan'}`,
      warm,
      metrics,
      hotspots: summarizeProfile(profRes.profile),
    };
  } finally {
    try {
      chrome.kill();
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

function detectAdbSerial() {
  if (process.env.ADB_SERIAL) return process.env.ADB_SERIAL;
  const out = execFileSync('adb', ['devices'], { encoding: 'utf8' });
  for (const line of out.split('\n').slice(1)) {
    const [s, st] = line.trim().split(/\s+/);
    if (s && st === 'device') return s;
  }
  throw new Error('No ADB device connected');
}

async function runAndroidProfile(port, warm) {
  const serial = detectAdbSerial();
  const cdpPort = await getFreePort();
  const pkg = process.env.ANDROID_BROWSER || 'com.brave.browser';
  const url = `http://127.0.0.1:${port}/index.html?bootprof=1`;
  try {
    execFileSync('adb', ['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`]);
    execFileSync('adb', ['-s', serial, 'forward', `tcp:${cdpPort}`, 'localabstract:chrome_devtools_remote']);
    execFileSync('adb', [
      '-s',
      serial,
      'shell',
      'am',
      'start',
      '-W',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      `'${url}'`,
      pkg,
    ]);

    let target = null;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      try {
        const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
        target = pages.find((p) => p.url?.includes('bootprof=1'));
        if (target) break;
      } catch {}
    }
    if (!target) throw new Error('Android Brave tab not found (unlock screen)');

    const wsUrl = target.webSocketDebuggerUrl.replace(/127\.0\.0\.1:\d+/, `127.0.0.1:${cdpPort}`);
    const { ws, call, evalJS } = await openCdpWs(wsUrl);
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Network.enable');
    await call('Network.setCacheDisabled', { cacheDisabled: !warm });
    await call('Profiler.enable');
    await call('Profiler.setSamplingInterval', { interval: 500 });
    await call('Page.addScriptToEvaluateOnNewDocument', { source: BOOT_PROBE_SCRIPT });
    await call('Profiler.start');
    await call('Page.reload', { ignoreCache: !warm });
    await waitBootComplete(evalJS);
    const profRes = await call('Profiler.stop');
    const metrics = await evalJS(COLLECT_METRICS_EXPR);
    ws.close();
    await fetch(`http://127.0.0.1:${cdpPort}/json/close/${target.id}`).catch(() => {});
    return { target: 'android-adb', warm, metrics, hotspots: summarizeProfile(profRes.profile) };
  } finally {
    try {
      execFileSync('adb', ['-s', serial, 'reverse', '--remove', `tcp:${port}`]);
    } catch {}
    try {
      execFileSync('adb', ['-s', serial, 'forward', '--remove', `tcp:${cdpPort}`]);
    } catch {}
  }
}

function printSummary(rep) {
  const { metrics: m, hotspots } = rep;
  console.log(`\n=== BOOT PROFILE [${rep.target}] (${rep.warm ? 'WARM' : 'COLD NO-CACHE'}) ===`);
  console.log(
    `FCP=${m.paints['first-contentful-paint'] ?? '?'}ms | Splash=${m.probe.splashVisibleMs ?? '?'}ms | NetEnd=${m.network.lastResourceEndMs}ms (${m.network.totalRequests} req, ${m.network.totalKB} KB)`
  );
  console.log(
    `GameLoaded=${m.probe.gameLoadedMs}ms | 1stWebGL=${m.probe.firstRenderMs}ms | TTI=${m.probe.ttiPlayableMs}ms | AttractRunning=${m.probe.attractRunningMs ?? 'n/a'}ms (tick=${m.engine.replayTick})`
  );
  console.log(
    `GPU: calls=${m.engine.drawCalls} programs=${m.engine.programs} geos=${m.engine.geometries} tex=${m.engine.textures}`
  );
  if (m.bootMarks) console.log('Boot Marks (ms):', JSON.stringify(m.bootMarks));
  console.log('Top CPU Hotspots:');
  for (const h of hotspots.slice(0, 8)) {
    console.log(`  ${String(h.totalMs).padStart(6)} ms (self ${String(h.selfMs).padStart(5)} ms)  ${h.fn}`);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const useAdb = argv.includes('--adb');
  const warm = argv.includes('--warm');
  const jsonIdx = argv.indexOf('--json');
  const jsonOut = jsonIdx >= 0 ? argv[jsonIdx + 1] : null;

  const port = await getFreePort();
  const srv = startNoCacheServer(port);
  try {
    await waitServerReady(port);
    const reports = [];
    reports.push(await runDesktopProfile(port, warm));
    if (useAdb) reports.push(await runAndroidProfile(port, warm));
    for (const r of reports) printSummary(r);
    if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(reports, null, 2));
  } finally {
    srv.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
