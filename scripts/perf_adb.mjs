import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, startStaticServer, waitForGame, sleep } from './lib/cdp.mjs';

const SAMPLE_MS = Number(process.env.SAMPLE_MS || 2200);
const OUT_DIR = process.env.OUT_DIR || '/tmp/iron-bastion-e2e';

function readFlag(name, fallback) {
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : fallback;
}

const BROWSER_PKG = readFlag('--browser', process.env.ANDROID_BROWSER || 'com.brave.browser');
const CDP_SOCKET = readFlag('--socket', process.env.ANDROID_CDP_SOCKET || 'chrome_devtools_remote');

function adb(serial, args) {
  const full = serial ? ['-s', serial, ...args] : args;
  return execFileSync('adb', full, { encoding: 'utf8' }).trim();
}

function detectAdbSerial() {
  if (process.env.ADB_SERIAL) return process.env.ADB_SERIAL;
  const out = adb(null, ['devices']);
  for (const line of out.split('\n').slice(1)) {
    const [serial, state] = line.trim().split(/\s+/);
    if (serial && state === 'device') return serial;
  }
  throw new Error('No connected ADB device found. Run `adb connect <ip:port>` or plug USB.');
}

async function closeStaleTabs(cdpPort) {
  try {
    const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
    for (const p of pages) {
      if (p.url && (p.url.includes('127.0.0.1') || p.url.includes('index.html'))) {
        await fetch(`http://127.0.0.1:${cdpPort}/json/close/${p.id}`).catch(() => {});
      }
    }
  } catch (_) {}
}

function launchAndroidBrowser(serial, browserPkg, url) {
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
      url,
      browserPkg,
    ])
      .split('\n')
      .pop()
      .trim();
  } catch (_) {}
  const args = ['shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', url];
  if (comp.startsWith(`${browserPkg}/`)) args.push('-n', comp);
  else args.push(browserPkg);
  adb(serial, args);
}

async function connectAndroidBrowser(serial, cdpPort, url) {
  adb(serial, ['forward', `tcp:${cdpPort}`, `localabstract:${CDP_SOCKET}`]);
  await closeStaleTabs(cdpPort);
  launchAndroidBrowser(serial, BROWSER_PKG, url);

  let target = null;
  for (let i = 0; i < 40; i++) {
    await sleep(300);
    try {
      const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      target = pages.find((p) => p.url && p.url.includes(url));
      if (target) break;
    } catch (_) {}
  }
  if (!target) {
    throw new Error(`Android CDP tab not found for '${BROWSER_PKG}' (is browser open & screen unlocked?)`);
  }

  const wsUrl = target.webSocketDebuggerUrl.replace(/127\.0\.0\.1:\d+/, `127.0.0.1:${cdpPort}`);
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r));

  let seq = 1;
  const listeners = new Map();
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(JSON.stringify(msg.params.exceptionDetails));
    }
    if (msg.id) {
      const cb = listeners.get(msg.id);
      if (cb) {
        listeners.delete(msg.id);
        cb(msg.result);
      }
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
  const isPort = await evalJS('window.innerHeight > window.innerWidth');
  if (isPort) {
    await call('Emulation.setDeviceMetricsOverride', {
      width: 904,
      height: 406,
      deviceScaleFactor: 3,
      mobile: true,
      screenOrientation: { type: 'landscapePrimary', angle: 90 },
    });
    await sleep(300);
  }
  return { ws, call, evalJS, errors, targetId: target.id };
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
      const p99 = dts[Math.min(n - 1, Math.floor(n * 0.99))];
      const gScene = samples.map((s) => s.gScene).filter((v) => v !== null);
      const gBloom = samples.map((s) => s.gBloom).filter((v) => v !== null);
      const gGrade = samples.map((s) => s.gGrade).filter((v) => v !== null);
      const size = g.postfx.getInternalSize();
      resolve({
        label: ${JSON.stringify(label)},
        frames: samples.length,
        fpsAvg: Number((1000 / avgDt).toFixed(1)),
        fps1Low: Number((1000 / p99).toFixed(1)),
        frameAvgMs: Number(avgDt.toFixed(2)),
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
        killsDelta: Math.max(0, (g.state.runStats?.enemiesKilled || 0) - kills0),
        internalRes: size.width + 'x' + size.height,
        resScale: g.settings.resScale,
      });
    }
    requestAnimationFrame(tick);
  })`);
}

async function applyPatch(evalJS, patch) {
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    Object.assign(g.settings, ${JSON.stringify(patch)});
    g.applySettings(true);
  })()`);
  await sleep(500);
}

async function captureTrace(ws, call, durationMs = 1500) {
  const chunks = [];
  const onMsg = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Tracing.dataCollected' && msg.params?.value) chunks.push(...msg.params.value);
  };
  ws.addEventListener('message', onMsg);
  await call('Tracing.start', {
    categories: 'devtools.timeline,v8.execute,webaudio,gpu',
    transferMode: 'ReportEvents',
  });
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
    .slice(0, 15)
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

async function runAdbSuite(ws, call, evalJS) {
  const results = [];
  results.push(await sampleScenario(evalJS, '1_device_initial', SAMPLE_MS));

  await applyPatch(evalJS, {
    preset: 'MOBILE',
    resScale: 85,
    dprCap: '1.0',
    pomMode: 0,
    bloomDiv: 4,
    bloomStr: 0.16,
    fpsFloor: 0,
  });
  results.push(await sampleScenario(evalJS, '2_old_mobile_b4', SAMPLE_MS));

  await applyPatch(evalJS, {
    preset: 'MOBILE',
    resScale: 80,
    dprCap: '1.0',
    pomMode: 0,
    bloomDiv: 8,
    bloomStr: 0.16,
    fpsFloor: 0,
  });
  results.push(await sampleScenario(evalJS, '3_new_mobile_b8', SAMPLE_MS));

  await evalJS(`window.__IRON_BASTION__.postfx.getBloomPass().enabled = false`);
  results.push(await sampleScenario(evalJS, '4_no_bloom', SAMPLE_MS));

  await evalJS(`window.__IRON_BASTION__.postfx.getCinematicPass().enabled = false`);
  results.push(await sampleScenario(evalJS, '5_no_bloom_no_grade', SAMPLE_MS));

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const orig = g.postfx.render;
    window.__ORIG_RENDER__ = orig;
    g.postfx.render = () => g.renderer.render(g.arwing.shipRoot.parent, g.camera);
  })()`);
  results.push(await sampleScenario(evalJS, '6_direct_no_composer', SAMPLE_MS));

  await applyPatch(evalJS, { resScale: 65 });
  results.push(await sampleScenario(evalJS, '7_direct_res65', SAMPLE_MS));

  await evalJS(`window.__IRON_BASTION__.postfx.render = window.__ORIG_RENDER__`);
  await applyPatch(evalJS, { resScale: 80, bloomDiv: 8, bloomStr: 0.16 });
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const p = g.postfx;
    p.getBloomPass().enabled = (parseInt(g.settings.bloomDiv, 10) || 2) < 8 && g.settings.bloomStr > 0.001;
    p.getCinematicPass().enabled = true;
  })()`);
  await playBenchmarkCut(evalJS, '3_sector2_canyon');
  await sleep(600);
  results.push(await sampleScenario(evalJS, '8_level2_mobile', SAMPLE_MS));

  await playBenchmarkCut(evalJS, '2_boss1_iron_bastion');
  await sleep(600);
  results.push(await sampleScenario(evalJS, '9_boss1_mobile', SAMPLE_MS));

  await evalJS(`window.__IRON_BASTION__.toggleProfiler(false)`);
  await sleep(300);
  const trace = await captureTrace(ws, call, 1500);
  return { results, trace };
}

async function main() {
  const serial = detectAdbSerial();
  try {
    adb(serial, ['shell', 'wm', 'set-user-rotation', 'lock', '1']);
  } catch (_) {}
  const port = await getFreePort();
  const cdpPort = await getFreePort();
  const server = startStaticServer(port);
  adb(serial, ['reverse', `tcp:${port}`, `tcp:${port}`]);
  const url = `http://127.0.0.1:${port}/index.html`;

  let targetId = null;
  try {
    const conn = await connectAndroidBrowser(serial, cdpPort, url);
    targetId = conn.targetId;
    const { ws, call, evalJS, errors } = conn;
    await waitForGame(evalJS);

    const btn = await evalJS(`(() => {
      const r = document.getElementById('btn-play').getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    await call('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ id: 0, x: btn.x, y: btn.y }],
    });
    await sleep(60);
    await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(600);

    const t0 = await evalJS(`window.__IRON_BASTION__.state.simTime`);
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.toggleProfiler(true);
      g.sound.init();
    })()`);
    await playBenchmarkCut(evalJS, '1_sector1_corridor');
    await sleep(800);

    const envProbe = await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      const gl = g.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        serial: ${JSON.stringify(serial)},
        visibility: document.visibilityState,
        fullscreen: Boolean(document.fullscreenElement),
        started: g.state.started,
        simDelta: Number((g.state.simTime - ${t0}).toFixed(2)),
        audioState: g.sound.ctx ? g.sound.ctx.state : 'uninit',
        coarsePointer: window.matchMedia('(pointer: coarse)').matches,
        windowDpr: window.devicePixelRatio,
        inner: window.innerWidth + 'x' + window.innerHeight,
        initialPreset: g.settings.preset,
        initialResScale: g.settings.resScale,
        initialBloomDiv: g.settings.bloomDiv,
        timerExt: Boolean(gl.getExtension('EXT_disjoint_timer_query_webgl2')),
        glRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      };
    })()`);
    if (envProbe.visibility !== 'visible' || envProbe.simDelta <= 0.05) {
      throw new Error('Game is not actively running in foreground: ' + JSON.stringify(envProbe));
    }

    const suite = await runAdbSuite(ws, call, evalJS);
    if (errors.length > 0) {
      throw new Error('Runtime JS exceptions during ADB run:\n' + errors.slice(0, 3).join('\n'));
    }
    const report = { envProbe, ...suite };
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const outPath = path.join(OUT_DIR, 'perf_adb_report.json');
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

    console.log(`\n=== REAL DEVICE ADB PROFILER: ${envProbe.glRenderer} ===`);
    console.log(`Env: ${JSON.stringify(envProbe)}\n`);
    console.log(formatTable(suite.results));
    console.log('\nTop Chrome Android Trace Events (1.5s gameplay):');
    for (const ev of suite.trace) console.log(`  ${String(ev.totalMs).padStart(7)} ms  ${ev.name}`);
    console.log(`\nFull JSON: ${outPath}`);
    ws.close();
  } finally {
    if (targetId) {
      await fetch(`http://127.0.0.1:${cdpPort}/json/close/${targetId}`).catch(() => {});
    }
    try {
      adb(serial, ['shell', 'wm', 'set-user-rotation', 'free']);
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
