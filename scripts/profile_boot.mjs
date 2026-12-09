#!/usr/bin/env node
/**
 * Cold/Warm Boot & First-Frames Profiler for Iron Bastion (Desktop Vulkan & Android ADB).
 *
 * Measures end-to-end startup and early-frame performance across IO, CPU, GPU, RAM & VRAM:
 *   - HTML responseEnd, First Paint (FP), First Contentful Paint (FCP / Splash)
 *   - ES Module network waterfall (request count, total KB, modulepreload coverage, static debug & BGM weight)
 *   - Stage-by-stage `window.__BOOT_METRICS__` marks (`gfx`, `world`, `attract`, `firstFrameReadyMs`, `wave2CompileEndMs`)
 *   - First ~75 frames timeline (`f=0`, Wave 2 shader compile spikes `dt >= 22ms`, program jumps)
 *   - `#btn-play` click stall + first 20 live gameplay frames + dedicated V8 CPU profile
 *   - RAM (`usedJSHeapSize`) & GPU VRAM (`auditVram()`) snapshots
 *
 * Usage:
 *   node scripts/profile_boot.mjs [--adb] [--adb-only] [--warm] [--browser com.android.chrome] [--json /tmp/boot.json]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFreePort, sleep } from './lib/cdp.mjs';
import {
  adb,
  cleanupAdbTunnels,
  closeAllStaleAndroidTabs,
  closeStaleTabsOnPort,
  detectAdbSerial,
  fetchJsonTimeout,
  fetchWithTimeout,
  launchAndroidBrowser,
} from './lib/adb_cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function startNoCacheServer(port, serveDir = ROOT) {
  return spawn('./scripts/serve.sh', ['127.0.0.1', String(port), serveDir], { cwd: ROOT, stdio: 'ignore' });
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
  try { navigator.vibrate = () => false; } catch {}
  window.__BOOT_PROBE__ = {
    splashVisibleMs: null,
    gameLoadedMs: null,
    firstRenderMs: null,
    attractRunningMs: null,
    ttiPlayableMs: null,
    frames: [],
    lastRaf: null,
    playClickedAtFrame: null,
    playClickedAtMs: null,
    vramAtTti: null,
    vramAfterWave2: null,
    wave2Captured: false,
  };
  const _origRaf = window.requestAnimationFrame.bind(window);
  const _sampleBootFrame = () => {
    const p = window.__BOOT_PROBE__;
    const now = performance.now();
    const splash = document.getElementById('splash-screen');
    if (p.splashVisibleMs === null && splash && !splash.classList.contains('hidden')) {
      p.splashVisibleMs = now;
    }
    const g = window.__IRON_BASTION__;
    if (g) {
      if (g.settings) g.settings.haptics = false;
      if (p.gameLoadedMs === null) p.gameLoadedMs = now;
      if (p.firstRenderMs === null && g.renderer?.info?.render?.calls > 0) p.firstRenderMs = now;
      if (p.attractRunningMs === null && g.state?.attractMode && g.getReplayStatus?.()?.tick > 0) {
        p.attractRunningMs = now;
      }
      const startEl = document.getElementById('start-screen');
      if (p.ttiPlayableMs === null && startEl?.classList.contains('active') && p.firstRenderMs !== null) {
        p.ttiPlayableMs = now;
        try { p.vramAtTti = g.auditVram?.() || null; } catch {}
      }
      if (p.frames.length < 130) {
        const dt = p.lastRaf !== null ? now - p.lastRaf : 0;
        const sh = g.getStaticShadowStats?.() || {};
        const memMB = performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null;
        p.frames.push({
          f: p.frames.length,
          t: +now.toFixed(1),
          dt: +dt.toFixed(1),
          dc: g.renderer?.info?.render?.calls ?? 0,
          progs: g.renderer?.info?.programs?.length ?? 0,
          geos: g.renderer?.info?.memory?.geometries ?? 0,
          tex: g.renderer?.info?.memory?.textures ?? 0,
          bakeMs: +(sh.lastBakeMs ?? 0).toFixed(1),
          heapMB: memMB,
          fsm: g.state?.fsm?.current || null,
        });
        if (!p.wave2Captured && window.__BOOT_METRICS__?.wave2CompileEndMs) {
          p.wave2Captured = true;
          try { p.vramAfterWave2 = g.auditVram?.() || null; } catch {}
        }
      }
    }
    p.lastRaf = now;
    if (p.frames.length < 130) _origRaf(_sampleBootFrame);
  };
  _origRaf(_sampleBootFrame);
`;

const COLLECT_METRICS_EXPR = `(async () => {
  const nav = performance.getEntriesByType('navigation')[0];
  const paints = Object.fromEntries(
    performance.getEntriesByType('paint').map((p) => [p.name, Number(p.startTime.toFixed(1))])
  );
  const preloads = new Set(
    [...document.querySelectorAll('link[rel="modulepreload"]')].map((l) => l.getAttribute('href').replace(/^\\.\\//, ''))
  );
  const debugRe = /(shadowDebugger|shadowLixelViz|shadowRoleViz|shadowInspectorPanel|st4dDebugOverlay|analysisOverlay|revealInspector|debugClock|vramAudit)/;
  const res = performance.getEntriesByType('resource').map((r) => {
    const name = r.name.replace(/^https?:\\/\\/[^/]+\\//, '').split('?')[0];
    return {
      name,
      start: +r.startTime.toFixed(1),
      end: +r.responseEnd.toFixed(1),
      bytes: r.decodedBodySize || r.transferSize || 0,
      transferBytes: r.transferSize || 0,
      preloaded: preloads.has(name),
      isDebug: debugRe.test(name),
    };
  });
  const p = window.__BOOT_PROBE__ || {};
  const g = window.__IRON_BASTION__;
  const gl = g?.renderer?.getContext?.();
  const dbg = gl?.getExtension?.('WEBGL_debug_renderer_info');
  const gpuRenderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl?.getParameter?.(gl.RENDERER);
  const round = (v) => (typeof v === 'number' ? Number(v.toFixed(1)) : null);
  const pickVram = (v) => (v ? { totalMB: v.totalMB, rtMB: v.rtMB, texMB: v.texMB, geoMB: v.geoMB, wastedKB: v.wastedKB } : null);
  let vramAfterPlay = null;
  try { vramAfterPlay = (await g?.ensureVramAudit?.()) || g?.auditVram?.() || null; } catch {}
  return {
    gpu: {
      renderer: gpuRenderer || 'unknown',
      kParallel: Boolean(gl?.getExtension?.('KHR_parallel_shader_compile')),
      preset: g?.settings?.preset || null,
      dpr: window.devicePixelRatio,
      canvas: g?.renderer?.domElement ? [g.renderer.domElement.width, g.renderer.domElement.height] : null,
    },
    nav: {
      ttfb: round(nav?.responseStart),
      responseEnd: round(nav?.responseEnd),
      dcl: round(nav?.domContentLoadedEventEnd),
      load: round(nav?.loadEventEnd),
      transferBytes: nav?.transferSize || 0,
    },
    paints,
    probe: {
      splashVisibleMs: round(p.splashVisibleMs),
      gameLoadedMs: round(p.gameLoadedMs),
      firstRenderMs: round(p.firstRenderMs),
      attractRunningMs: round(p.attractRunningMs),
      ttiPlayableMs: round(p.ttiPlayableMs),
      playClickedAtFrame: p.playClickedAtFrame,
      playClickedAtMs: round(p.playClickedAtMs),
    },
    bootMarks: window.__BOOT_METRICS__ || null,
    network: {
      totalRequests: res.length,
      jsRequests: res.filter((r) => r.name.endsWith('.js')).length,
      preloadedCount: preloads.size,
      totalKB: Number((res.reduce((a, r) => a + r.bytes, 0) / 1024).toFixed(1)),
      transferKB: Number(((res.reduce((a, r) => a + r.transferBytes, 0) + (nav?.transferSize || 0)) / 1024).toFixed(1)),
      threeKB: Number((res.filter((r) => r.name.includes('vendor/three') || r.name.includes('vendor-three')).reduce((a, r) => a + r.bytes, 0) / 1024).toFixed(1)),
      bgmDataKB: Number((res.filter((r) => r.name.includes('BgmData') || r.name.endsWith('.mid')).reduce((a, r) => a + r.bytes, 0) / 1024).toFixed(1)),
      debugRequests: res.filter((r) => r.isDebug).length,
      debugKB: Number((res.filter((r) => r.isDebug).reduce((a, r) => a + r.bytes, 0) / 1024).toFixed(1)),
      lastResourceEndMs: round(Math.max(0, ...res.map((r) => r.end))),
      lastPreTtiResourceEndMs: round(
        Math.max(
          0,
          ...res
            .filter((r) => typeof p.ttiPlayableMs !== 'number' || r.start <= p.ttiPlayableMs)
            .map((r) => r.end)
        )
      ),
      resources: res,
    },
    engine: {
      drawCalls: g?.renderer?.info?.render?.calls ?? null,
      programs: g?.renderer?.info?.programs?.length ?? null,
      geometries: g?.renderer?.info?.memory?.geometries ?? null,
      textures: g?.renderer?.info?.memory?.textures ?? null,
      attractMode: Boolean(g?.state?.attractMode),
      replayTick: g?.getReplayStatus?.()?.tick ?? 0,
    },
    vram: {
      tti: pickVram(p.vramAtTti),
      afterWave2: pickVram(p.vramAfterWave2),
      afterPlay: pickVram(vramAfterPlay),
    },
    frames: p.frames || [],
  };
})()`;

function buildProfileTotals(profile) {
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
  return { totalUs, selfUs };
}

function summarizeProfile(profile, includeThree = false, topN = 12) {
  if (!profile?.nodes || !profile?.samples || !profile?.timeDeltas) return [];
  const nodeMap = new Map(profile.nodes.map((n) => [n.id, n]));
  const { totalUs, selfUs } = buildProfileTotals(profile);
  const skipNames = new Set(['(idle)', '(program)', '(root)']);
  const agg = new Map();
  for (const [id, us] of totalUs.entries()) {
    const cf = nodeMap.get(id)?.callFrame;
    const fnName = cf?.functionName || '(module)';
    const url = cf?.url || '(native)';
    if (!cf || skipNames.has(fnName) || (!includeThree && url.includes('vendor/three'))) continue;
    const key = `${fnName} @ ${url.replace(/^http:\/\/[^/]+\//, '')}:${cf.lineNumber + 1}`;
    const prev = agg.get(key) || { totalMs: 0, selfMs: 0 };
    prev.totalMs = Math.max(prev.totalMs, us / 1000);
    prev.selfMs += (selfUs.get(id) || 0) / 1000;
    agg.set(key, prev);
  }
  return [...agg.entries()]
    .map(([fn, v]) => ({ fn, totalMs: Number(v.totalMs.toFixed(1)), selfMs: Number(v.selfMs.toFixed(1)) }))
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, topN);
}

function summarizeFrames(frames, playClickedAtFrame) {
  const playF = typeof playClickedAtFrame === 'number' ? playClickedAtFrame : frames.length;
  const f0 = frames[0] || null;
  const prePlay = frames.filter((x) => x.f > 0 && x.f < playF);
  const prePlayNoCdp = prePlay.filter((x) => x.f < playF - 1);
  const preSpikes = prePlay.filter((x) => x.dt >= 22);
  const preSpikesNoCdp = prePlayNoCdp.filter((x) => x.dt >= 22);
  const playWindow = frames.filter((x) => x.f >= playF && x.f < playF + 4);
  const steady = frames.filter((x) => x.f >= playF + 4);
  const maxOf = (arr) => (arr.length ? Number(Math.max(...arr.map((x) => x.dt)).toFixed(1)) : 0);
  const avgOf = (arr) => (arr.length ? Number((arr.reduce((a, x) => a + x.dt, 0) / arr.length).toFixed(1)) : 0);
  return {
    f0DtMs: f0?.dt ?? null,
    f0Progs: f0?.progs ?? null,
    f0BakeMs: f0?.bakeMs ?? null,
    prePlayCount: prePlay.length,
    prePlaySpikes22: preSpikes.length,
    prePlaySpikes50: prePlay.filter((x) => x.dt >= 50).length,
    prePlaySpikes50NoCdp: preSpikesNoCdp.filter((x) => x.dt >= 50).length,
    prePlayMaxDtMs: maxOf(prePlay),
    prePlayMaxDtNoCdpMs: maxOf(prePlayNoCdp),
    playClickMaxDtMs: maxOf(playWindow),
    playClickProgsDelta:
      playWindow.length && playF > 0 ? playWindow[playWindow.length - 1].progs - frames[playF - 1].progs : 0,
    steadyCount: steady.length,
    steadyAvgDtMs: avgOf(steady),
    steadyMaxDtMs: maxOf(steady),
    topPreSpikes: [...preSpikes].sort((a, b) => b.dt - a.dt).slice(0, 6),
  };
}

async function openCdpWs(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => {
    ws.addEventListener('open', r);
    ws.addEventListener('error', j);
  });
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

async function waitBootAndWave2(evalJS) {
  for (let i = 0; i < 320; i++) {
    const st = await evalJS(`(() => ({
      tti: window.__BOOT_PROBE__?.ttiPlayableMs !== null,
      w2: Boolean(window.__BOOT_METRICS__?.wave2CompileEndMs),
      frames: window.__BOOT_PROBE__?.frames?.length || 0,
    }))()`);
    if (st?.tti && ((st.w2 && st.frames >= 48) || st.frames >= 95)) break;
    await sleep(50);
  }
}

async function capturePlayClick(call, evalJS) {
  await call('Profiler.start');
  await evalJS(`(() => {
    const p = window.__BOOT_PROBE__;
    p.playClickedAtFrame = p.frames.length;
    p.playClickedAtMs = performance.now();
    document.getElementById('btn-play')?.click();
  })()`);
  for (let i = 0; i < 120; i++) {
    const done = await evalJS(
      '(window.__BOOT_PROBE__?.frames?.length || 0) >= Math.min(128, (window.__BOOT_PROBE__?.playClickedAtFrame || 0) + 24)'
    );
    if (done) break;
    await sleep(40);
  }
  const playProf = await call('Profiler.stop');
  return summarizeProfile(playProf.profile, true, 12);
}

async function runProfileFlow({ call, evalJS, target, warm, url, isReload, sampleIntervalUs }) {
  await call('Page.enable');
  await call('Runtime.enable');
  await call('Network.enable');
  await call('Network.setCacheDisabled', { cacheDisabled: !warm });
  await call('Profiler.enable');
  await call('Profiler.setSamplingInterval', { interval: sampleIntervalUs });
  await call('Page.addScriptToEvaluateOnNewDocument', { source: BOOT_PROBE_SCRIPT });
  await call('Profiler.start');
  if (isReload) await call('Page.reload', { ignoreCache: !warm });
  else await call('Page.navigate', { url });
  await waitBootAndWave2(evalJS);
  const profRes = await call('Profiler.stop');
  const playHotspots = await capturePlayClick(call, evalJS);
  const metrics = await evalJS(COLLECT_METRICS_EXPR);
  return {
    target,
    warm,
    metrics,
    frameSummary: summarizeFrames(metrics.frames, metrics.probe.playClickedAtFrame),
    hotspots: summarizeProfile(profRes.profile, false, 20),
    hotspotsWithThree: summarizeProfile(profRes.profile, true, 16),
    playHotspots,
  };
}

function appendQueryParam(rawUrl, key, val) {
  const u = new URL(rawUrl);
  u.searchParams.set(key, val);
  return u.toString();
}

async function runDesktopProfile(targetUrl, warm) {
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
    if (warm) {
      await call('Page.enable');
      await call('Page.navigate', { url: targetUrl });
      for (let i = 0; i < 160; i++) {
        if (await evalJS('Boolean(window.__BOOT_METRICS__?.firstFrameReadyMs)')) break;
        await sleep(50);
      }
      await call('Page.navigate', { url: 'about:blank' });
      await sleep(150);
    }
    const rep = await runProfileFlow({
      call,
      evalJS,
      target: `desktop-${useSwift ? 'swiftshader' : 'vulkan'}`,
      warm,
      url: targetUrl,
      isReload: false,
      sampleIntervalUs: 250,
    });
    ws.close();
    return rep;
  } finally {
    try {
      chrome.kill();
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

async function runAndroidProfile(targetUrl, localPort, warm, browserPkg) {
  const serial = detectAdbSerial();
  const cdpPort = await getFreePort();
  const socket = process.env.ANDROID_CDP_SOCKET || 'chrome_devtools_remote';
  const pkg = browserPkg || process.env.ANDROID_BROWSER || 'com.brave.browser';
  const url = appendQueryParam(targetUrl, 'bootprof', '1');
  let targetId = null;
  let ws = null;
  try {
    await closeAllStaleAndroidTabs(serial, { preferredSocket: socket });
    if (localPort) adb(serial, ['reverse', `tcp:${localPort}`, `tcp:${localPort}`]);
    adb(serial, ['forward', `tcp:${cdpPort}`, `localabstract:${socket}`]);
    launchAndroidBrowser(serial, pkg, url);

    let target = null;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      try {
        const pages = await fetchJsonTimeout(`http://127.0.0.1:${cdpPort}/json`, 3000);
        target = pages.find((p) => p.type === 'page' && p.url?.includes('bootprof=1'));
        if (target) break;
      } catch {
        // retry
      }
    }
    if (!target) throw new Error(`Android tab not found for ${pkg} (unlock screen or check DevTools)`);
    targetId = target.id;

    const wsUrl = target.webSocketDebuggerUrl.replace(/127\.0\.0\.1:\d+/, `127.0.0.1:${cdpPort}`);
    const conn = await openCdpWs(wsUrl);
    ws = conn.ws;
    return await runProfileFlow({
      call: conn.call,
      evalJS: conn.evalJS,
      target: `android-adb (${pkg})`,
      warm,
      url,
      isReload: true,
      sampleIntervalUs: 500,
    });
  } finally {
    try {
      ws?.close();
    } catch {
      // ignore
    }
    if (targetId) {
      await fetchWithTimeout(`http://127.0.0.1:${cdpPort}/json/close/${targetId}`, 2500).catch(() => {});
    }
    await closeStaleTabsOnPort(cdpPort, ['bootprof=1']);
    await closeAllStaleAndroidTabs(serial, { extraPatterns: ['bootprof=1'], preferredSocket: socket });
    cleanupAdbTunnels(serial, { forwardPorts: [cdpPort], reversePorts: localPort ? [localPort] : [] });
  }
}

function printSummary(rep) {
  const { metrics: m, frameSummary: fsSum, hotspots, playHotspots } = rep;
  const bm = m.bootMarks || {};
  console.log(`\n=== BOOT PROFILE [${rep.target}] (${rep.warm ? 'WARM' : 'COLD NO-CACHE'}) ===`);
  console.log(
    `GPU: ${m.gpu.renderer} | KHR_parallel=${m.gpu.kParallel} | preset=${m.gpu.preset} | canvas=${m.gpu.canvas?.join('x')} (dpr=${m.gpu.dpr})`
  );
  console.log(
    `TTFB=${m.nav.ttfb ?? '?'}ms | FCP=${m.paints['first-contentful-paint'] ?? '?'}ms | Splash=${m.probe.splashVisibleMs ?? '?'}ms | NetEnd(preTTI)=${m.network.lastPreTtiResourceEndMs ?? '?'}ms / total=${m.network.lastResourceEndMs}ms (${m.network.totalRequests} req / ${m.network.preloadedCount} pre, wire=${m.network.transferKB ?? '?'} KB / raw=${m.network.totalKB} KB | three=${m.network.threeKB} bgm=${m.network.bgmDataKB} dbg=${m.network.debugKB}KB/${m.network.debugRequests}f)`
  );
  console.log(
    `Phases: gfx=${((bm.gfxEndMs ?? 0) - (bm.gfxStartMs ?? 0)).toFixed(1)}ms | world=${((bm.worldEndMs ?? 0) - (bm.worldStartMs ?? 0)).toFixed(1)}ms | TTI=${m.probe.ttiPlayableMs}ms | Wave2End=${bm.wave2CompileEndMs ?? '?'}ms`
  );
  console.log(
    `Frames: f0=${fsSum.f0DtMs}ms (${fsSum.f0Progs}p, bake=${fsSum.f0BakeMs}ms) | PrePlay spikes>=22ms: ${fsSum.prePlaySpikes22} (>=50ms no-CDP: ${fsSum.prePlaySpikes50NoCdp}, max no-CDP=${fsSum.prePlayMaxDtNoCdpMs}ms) | PlayClick max=${fsSum.playClickMaxDtMs}ms (+${fsSum.playClickProgsDelta}p) | Steady avg=${fsSum.steadyAvgDtMs}ms max=${fsSum.steadyMaxDtMs}ms`
  );
  console.log(
    `GPU/VRAM: calls=${m.engine.drawCalls} progs=${m.engine.programs} geos=${m.engine.geometries} tex=${m.engine.textures} | VRAM(afterPlay)=${m.vram.afterPlay ? `${m.vram.afterPlay.totalMB}MB (RT ${m.vram.afterPlay.rtMB} + Tex ${m.vram.afterPlay.texMB} + Geo ${m.vram.afterPlay.geoMB})` : 'n/a'}`
  );
  if (fsSum.topPreSpikes.length) {
    console.log(
      'Top Pre-Play Spikes:',
      fsSum.topPreSpikes.map((s) => `f${s.f}:${s.dt}ms(${s.progs}p)`).join(', ')
    );
  }
  console.log('Top Boot CPU Hotspots:');
  for (const h of hotspots.slice(0, 8)) {
    console.log(`  ${String(h.totalMs).padStart(6)} ms (self ${String(h.selfMs).padStart(5)} ms)  ${h.fn}`);
  }
  console.log('Top #btn-play Click CPU Hotspots:');
  for (const h of playHotspots.slice(0, 6)) {
    console.log(`  ${String(h.totalMs).padStart(6)} ms (self ${String(h.selfMs).padStart(5)} ms)  ${h.fn}`);
  }
}

function evaluateBootBudgets(rep, { isDist }) {
  const { metrics: m, frameSummary: fsSum } = rep;
  const bm = m.bootMarks || {};
  const gfxMs = (bm.gfxEndMs ?? 0) - (bm.gfxStartMs ?? 0);
  const worldMs = (bm.worldEndMs ?? 0) - (bm.worldStartMs ?? 0);
  const isSwift = rep.target.includes('swiftshader');
  const checks = [
    ['debugRequests === 0', m.network.debugRequests === 0, `${m.network.debugRequests} debug reqs`],
    ['playClickProgsDelta === 0', fsSum.playClickProgsDelta === 0, `+${fsSum.playClickProgsDelta}p on #btn-play`],
    ['f0Progs <= 45', (fsSum.f0Progs ?? 999) <= 45, `f0Progs=${fsSum.f0Progs}`],
  ];
  if (!isSwift && rep.target.startsWith('desktop-')) {
    const ttiCap = isDist ? 1200 : 2250;
    const gfxCap = rep.warm ? 290 : 370;
    const worldCap = rep.warm ? 175 : 210;
    checks.push(
      [`gfxMs <= ${gfxCap}`, gfxMs <= gfxCap, `gfx=${gfxMs.toFixed(1)}ms`],
      [`worldMs <= ${worldCap}`, worldMs <= worldCap, `world=${worldMs.toFixed(1)}ms`],
      [`TTI <= ${ttiCap}`, (m.probe.ttiPlayableMs ?? 9999) <= ttiCap, `TTI=${m.probe.ttiPlayableMs}ms`]
    );
    if (rep.warm) {
      checks.push([
        'prePlaySpikes50NoCdp === 0',
        fsSum.prePlaySpikes50NoCdp === 0,
        `spikes>=50ms(no-CDP)=${fsSum.prePlaySpikes50NoCdp}`,
      ]);
    }
  }
  return checks.filter(([, ok]) => !ok).map(([name, , detail]) => `${name} (${detail})`);
}

function parseCliArgs(argv) {
  const getVal = (flag) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] : null;
  };
  return {
    useAdb: argv.includes('--adb') || argv.includes('--adb-only'),
    adbOnly: argv.includes('--adb-only'),
    warm: argv.includes('--warm'),
    dist: argv.includes('--dist'),
    checkBudgets: argv.includes('--check-budgets'),
    url: getVal('--url'),
    browser: getVal('--browser'),
    jsonOut: getVal('--json'),
  };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  let port = null;
  let srv = null;
  let targetUrl = opts.url;
  if (!targetUrl) {
    const serveDir = opts.dist ? path.join(ROOT, 'dist') : ROOT;
    if (opts.dist && !fs.existsSync(path.join(serveDir, 'index.html'))) {
      throw new Error('dist/index.html missing. Run `task build:prod` first.');
    }
    port = await getFreePort();
    srv = startNoCacheServer(port, serveDir);
    targetUrl = `http://127.0.0.1:${port}/index.html`;
  }
  try {
    if (srv) await waitServerReady(port);
    const reports = [];
    if (!opts.adbOnly) reports.push(await runDesktopProfile(targetUrl, opts.warm));
    if (opts.useAdb) reports.push(await runAndroidProfile(targetUrl, port, opts.warm, opts.browser));
    for (const r of reports) printSummary(r);
    if (opts.jsonOut) fs.writeFileSync(opts.jsonOut, JSON.stringify(reports, null, 2));
    if (opts.checkBudgets) {
      const failures = reports.flatMap((r) => evaluateBootBudgets(r, { isDist: opts.dist || Boolean(opts.url) }));
      if (failures.length) {
        console.error('\n[boot:budget] FAIL:', failures.join(' | '));
        process.exitCode = 1;
      } else {
        console.log('\n[boot:budget] PASS (all live boot budgets met).');
      }
    }
  } finally {
    srv?.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
