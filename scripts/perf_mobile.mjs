import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  createCdpClient,
  getFreePort,
  openWebSocket,
  sleep,
  startStaticServerReady,
  waitForGame,
  waitForPageTarget,
  waitFrames,
  waitServerReady,
  waitSimDelta,
} from './lib/cdp.mjs';

const CPU_RATE = Number(process.env.CPU_RATE || 4);
const SAMPLE_MS = Number(process.env.SAMPLE_MS || 2200);
const USE_SWIFTSHADER = process.env.SWIFTSHADER === '1';
const OUT_DIR = process.env.OUT_DIR || '/tmp/iron-bastion-e2e';

const DEVICE = {
  name: 'Redmi Note 13 Pro+ 5G (23090RA98G)',
  width: 904,
  height: 407,
  dpr: 3,
  ua: 'Mozilla/5.0 (Linux; Android 14; 23090RA98G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
};

function buildChromeArgs(cdpPort, url) {
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu-sandbox',
    '--enable-webgl',
    '--autoplay-policy=no-user-gesture-required',
    `--window-size=${DEVICE.width},${DEVICE.height}`,
    `--remote-debugging-port=${cdpPort}`,
  ];
  if (USE_SWIFTSHADER) {
    args.push('--use-gl=angle', '--use-angle=swiftshader');
  } else {
    args.push('--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan');
  }
  args.push(url);
  return args;
}

async function connectCdp(cdpPort, chromeProc) {
  const { matchedLine } = await waitServerReady({
    proc: chromeProc,
    stream: chromeProc.stderr,
    readyPattern: /DevTools listening on (ws:\/\/\S+)/,
    timeoutMs: 12000,
    label: 'perf_mobile Chrome',
  });
  const browserWsUrl = /DevTools listening on (ws:\/\/\S+)/.exec(matchedLine)?.[1];
  if (!browserWsUrl) throw new Error(`Chrome DevTools WS URL missing in: ${matchedLine}`);
  const target = await waitForPageTarget(browserWsUrl, cdpPort, 'perf_mobile', 'index.html', 12000);
  const ws = await openWebSocket(target.webSocketDebuggerUrl);
  const { call, evalJS: baseEval } = createCdpClient(ws, { throwOnException: true });
  const evalJS = (expression, opts = {}) => baseEval(expression, { awaitPromise: true, ...opts });
  for (const sym of Object.getOwnPropertySymbols(baseEval)) evalJS[sym] = baseEval[sym];
  return { ws, call, evalJS };
}

async function configureMobileTarget(call) {
  await call('Runtime.enable');
  await call('Page.enable');
  await call('Emulation.setUserAgentOverride', { userAgent: DEVICE.ua, platform: 'Android' });
  await call('Emulation.setDeviceMetricsOverride', {
    width: DEVICE.width,
    height: DEVICE.height,
    deviceScaleFactor: DEVICE.dpr,
    mobile: true,
  });
  await call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await call('Emulation.setCPUThrottlingRate', { rate: CPU_RATE });
}

async function installPassProbe(evalJS) {
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const origRender = g.postfx.render;
    window.__DIRECT_RENDER__ = false;
    g.postfx.render = () => {
      if (window.__DIRECT_RENDER__) {
        g.renderer.render(g.arwing.shipRoot.parent, g.camera);
        return;
      }
      origRender();
    };
  })()`);
}

async function playBenchmarkCut(evalJS, stageId) {
  await evalJS(`(async () => {
    const g = window.__IRON_BASTION__;
    const cut = g.getBenchmarkReplayCuts().find((c) => c.id === ${JSON.stringify(stageId)});
    if (!cut) throw new Error('Unknown benchmark replay cut: ' + ${JSON.stringify(stageId)});
    await g.playReplayCut(cut.replayUrl, { startTick: cut.startTick, endTick: cut.endTick, loop: true });
  })()`);
}

async function sampleScenario(evalJS, label, durationMs) {
  return evalJS(`new Promise((resolve) => {
    const g = window.__IRON_BASTION__;
    const kills0 = g.state.runStats?.enemiesKilled || 0;
    const samples = [];
    let last = performance.now();
    const endAt = last + ${durationMs};

    function tick(now) {
      const dt = now - last;
      last = now;
      const ls = g.getLoopStats();
      const gpu = g.postfx.gpuTimesMs;
      const ar = g.arenas?.getStats ? g.arenas.getStats() : null;
      samples.push({
        dt,
        sim: ls.lastSimCpuMs,
        prep: ls.lastPrepCpuMs,
        sub: ls.lastSubCpuMs,
        gScene: gpu.scene,
        gBloom: gpu.bloom,
        gGrade: gpu.grade,
        calls: g.renderer.info.render.calls,
        tris: g.renderer.info.render.triangles,
        fb: ar ? ar.fbActive : 0,
        deb: ar ? ar.debrisActive || 0 : 0,
      });
      if (now < endAt) requestAnimationFrame(tick);
      else finish();
    }

    function avg(arr) {
      return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
    }

    function finish() {
      const dts = samples.map((s) => s.dt).sort((a, b) => a - b);
      const n = dts.length || 1;
      const avgDt = avg(dts) || 16.67;
      const p95 = dts[Math.min(n - 1, Math.floor(n * 0.95))];
      const p99 = dts[Math.min(n - 1, Math.floor(n * 0.99))];
      const gScene = samples.map((s) => s.gScene).filter((v) => v !== null);
      const gBloom = samples.map((s) => s.gBloom).filter((v) => v !== null);
      const gGrade = samples.map((s) => s.gGrade).filter((v) => v !== null);
      const size = g.postfx.getInternalSize();
      const aud = g.sound.getStats ? g.sound.getStats() : {};
      const killsDelta = Math.max(0, (g.state.runStats?.enemiesKilled || 0) - kills0);
      resolve({
        label: ${JSON.stringify(label)},
        frames: samples.length,
        fpsAvg: Number((1000 / avgDt).toFixed(1)),
        fps1Low: Number((1000 / p99).toFixed(1)),
        frameAvgMs: Number(avgDt.toFixed(2)),
        frameP95Ms: Number(p95.toFixed(2)),
        cpuSimMs: Number(avg(samples.map((s) => s.sim)).toFixed(2)),
        cpuPrepMs: Number(avg(samples.map((s) => s.prep)).toFixed(2)),
        cpuSubMs: Number(avg(samples.map((s) => s.sub)).toFixed(2)),
        gpuSceneMs: gScene.length ? Number(avg(gScene).toFixed(2)) : null,
        gpuBloomMs: gBloom.length ? Number(avg(gBloom).toFixed(2)) : null,
        gpuGradeMs: gGrade.length ? Number(avg(gGrade).toFixed(2)) : null,
        calls: Math.round(avg(samples.map((s) => s.calls))),
        tris: Math.round(avg(samples.map((s) => s.tris))),
        fbAvg: Number(avg(samples.map((s) => s.fb)).toFixed(1)),
        debAvg: Number(avg(samples.map((s) => s.deb)).toFixed(1)),
        killsDelta,
        programs: g.renderer.info.programs ? g.renderer.info.programs.length : 0,
        internalRes: size.width + 'x' + size.height,
        resScale: g.settings.resScale,
        audio: aud,
      });
    }
    requestAnimationFrame(tick);
  })`);
}

async function applyPresetConfig(call, evalJS, patch) {
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    Object.assign(g.settings, ${JSON.stringify(patch)});
    g.applySettings(true);
  })()`);
  await waitFrames(call, 8);
}

async function captureTrace(ws, call, durationMs = 1500) {
  const chunks = [];
  const onMsg = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Tracing.dataCollected' && msg.params?.value) {
      chunks.push(...msg.params.value);
    }
  };
  ws.addEventListener('message', onMsg);
  await call('Tracing.start', {
    categories: 'devtools.timeline,v8.execute,webaudio',
    transferMode: 'ReportEvents',
  });
  // sleep-allow: bench-window
  await sleep(durationMs);
  const donePromise = new Promise((resolve) => {
    const waitDone = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Tracing.tracingComplete') {
        ws.removeEventListener('message', waitDone);
        resolve();
      }
    };
    ws.addEventListener('message', waitDone);
  });
  await call('Tracing.end');
  await donePromise;
  ws.removeEventListener('message', onMsg);

  const totals = new Map();
  for (const ev of chunks) {
    if (ev.ph === 'X' && ev.dur) {
      const key = `${ev.cat}:${ev.name}`;
      totals.set(key, (totals.get(key) || 0) + ev.dur / 1000);
    }
  }
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14)
    .map(([name, ms]) => ({ name, totalMs: Number(ms.toFixed(2)) }));
}

function formatTable(rows) {
  const hdr =
    'Scenario               | FPS(1%) | Frame  | Sim/Prep/Sub (ms) | GPU Sc/Bl/Gr (ms) | Calls/Tris   | Fb/Deb/K  | Res';
  const sep = '-'.repeat(hdr.length);
  const lines = [hdr, sep];
  for (const r of rows) {
    const fps = `${r.fpsAvg}(${r.fps1Low})`.padEnd(7);
    const fr = `${r.frameAvgMs}ms`.padEnd(6);
    const cpu = `${r.cpuSimMs}/${r.cpuPrepMs}/${r.cpuSubMs}`.padEnd(17);
    const gpu = `${r.gpuSceneMs ?? '-'}/${r.gpuBloomMs ?? '-'}/${r.gpuGradeMs ?? '-'}`.padEnd(17);
    const draw = `${r.calls}/${Math.round(r.tris / 1000)}k`.padEnd(12);
    const fx = `${r.fbAvg ?? 0}/${r.debAvg ?? 0}/${r.killsDelta ?? 0}`.padEnd(9);
    lines.push(`${r.label.padEnd(22)} | ${fps} | ${fr} | ${cpu} | ${gpu} | ${draw} | ${fx} | ${r.internalRes}`);
  }
  return lines.join('\n');
}

async function runSuite(ws, call, evalJS) {
  const results = [];
  results.push(await sampleScenario(evalJS, '1_mobile_auto', SAMPLE_MS));

  await applyPresetConfig(call, evalJS, {
    preset: 'HIGH',
    resScale: 100,
    dprCap: '1.35',
    pomMode: 1,
    bloomDiv: 4,
    bloomStr: 0.26,
    fpsFloor: 0,
  });
  results.push(await sampleScenario(evalJS, '2_high_preset', SAMPLE_MS));

  await applyPresetConfig(call, evalJS, {
    preset: 'MOBILE',
    resScale: 80,
    dprCap: '1.0',
    pomMode: 0,
    bloomDiv: 8,
    bloomStr: 0.16,
    fpsFloor: 0,
  });
  results.push(await sampleScenario(evalJS, '3_mobile_clean', SAMPLE_MS));

  await evalJS(`window.__IRON_BASTION__.postfx.getBloomPass().enabled = false`);
  results.push(await sampleScenario(evalJS, '4_bloom_disabled', SAMPLE_MS));

  await evalJS(`window.__IRON_BASTION__.postfx.getCinematicPass().enabled = false`);
  results.push(await sampleScenario(evalJS, '5_bloom+grade_off', SAMPLE_MS));

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const p = g.postfx;
    p.getBloomPass().enabled = (parseInt(g.settings.bloomDiv, 10) || 2) < 8 && g.settings.bloomStr > 0.001;
    p.getCinematicPass().enabled = true;
    window.__DIRECT_RENDER__ = true;
  })()`);
  results.push(await sampleScenario(evalJS, '6_direct_no_postfx', SAMPLE_MS));

  await evalJS(`window.__DIRECT_RENDER__ = false`);
  await playBenchmarkCut(evalJS, '3_sector2_canyon');
  await waitFrames(call, 12);
  results.push(await sampleScenario(evalJS, '7_mobile_level2', SAMPLE_MS));

  await playBenchmarkCut(evalJS, '2_boss1_iron_bastion');
  await waitFrames(call, 12);
  results.push(await sampleScenario(evalJS, '8_mobile_boss1', SAMPLE_MS));

  await playBenchmarkCut(evalJS, '4_boss2_goliath');
  await waitFrames(call, 12);
  results.push(await sampleScenario(evalJS, '9_mobile_boss2', SAMPLE_MS));

  // Trace with F2 profiler CLOSED (normal gameplay) + audio ON vs OFF
  await evalJS(`window.__IRON_BASTION__.toggleProfiler(false)`);
  await waitFrames(call, 4);
  const traceGameplay = await captureTrace(ws, call, 1500);

  await evalJS(
    `(() => { const s = window.__IRON_BASTION__.sound; s.muted = true; s.bgmEnabled = false; s.applyVolumes(); })()`
  );
  await waitFrames(call, 4);
  const traceNoAudio = await captureTrace(ws, call, 1500);

  return { results, traceGameplay, traceNoAudio };
}

async function main() {
  const port = await getFreePort();
  const server = await startStaticServerReady(port);
  const url = `http://127.0.0.1:${port}/index.html?touch=1`;
  const cdpPort = await getFreePort();
  const chrome = spawn('google-chrome', buildChromeArgs(cdpPort, url), {
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  try {
    const { ws, call, evalJS } = await connectCdp(cdpPort, chrome);
    await configureMobileTarget(call);
    await waitForGame(evalJS);
    await installPassProbe(evalJS);

    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.toggleProfiler(true);
      g.sound.init();
    })()`);
    await playBenchmarkCut(evalJS, '1_sector1_corridor');
    await waitSimDelta(evalJS, 0.2);
    await waitFrames(call, 4);

    const envProbe = await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      const gl = g.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        coarsePointer: window.matchMedia('(pointer: coarse)').matches,
        windowDpr: window.devicePixelRatio,
        inner: window.innerWidth + 'x' + window.innerHeight,
        initialPreset: g.settings.preset,
        glRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        programs: g.renderer.info.programs ? g.renderer.info.programs.length : 0,
      };
    })()`);

    const suite = await runSuite(ws, call, evalJS);
    const report = { device: DEVICE, cpuThrottleRate: CPU_RATE, swiftshader: USE_SWIFTSHADER, envProbe, ...suite };
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const outPath = path.join(OUT_DIR, 'perf_mobile_report.json');
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

    console.log(`\n=== Mobile Target Perf Simulator: ${DEVICE.name} | CPU ${CPU_RATE}x ===`);
    console.log(`Env: ${JSON.stringify(envProbe)}\n`);
    console.log(formatTable(suite.results));
    console.log('\nTop Trace Events — Gameplay (F2 closed, Audio ON, 1.5s):');
    for (const ev of suite.traceGameplay) console.log(`  ${String(ev.totalMs).padStart(7)} ms  ${ev.name}`);
    console.log('\nTop Trace Events — Gameplay (F2 closed, Audio OFF, 1.5s):');
    for (const ev of suite.traceNoAudio) console.log(`  ${String(ev.totalMs).padStart(7)} ms  ${ev.name}`);
    console.log(`\nFull JSON: ${outPath}`);
    ws.close();
  } finally {
    try {
      chrome.kill();
    } catch (_) {}
    try {
      server.kill();
    } catch (_) {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
