#!/usr/bin/env node
/**
 * Cross-platform A/B GPU Benchmark for Regulated HDR Sun Optics (`task perf:sun` / `task perf:sun:adb`).
 * Serves via `./scripts/serve.sh` (ISO `task play`), compares `SUN_OFF (0)` vs `SUN_DISC (1)`
 * vs `SUN_FLARE (2)` on both worst-case direct sun view (clear sky + occlusion query active)
 * and live 100%-human replay cuts (S1 Corridor & S3 Amazon), recording FPS, 1% Low, CPU/GPU pass
 * times, VSync-free `gl.finish()` burst ms, draw calls, `flareVis`, and Android battery thermals.
 *
 * Usage:
 *   node ./scripts/bench_sun_gpu.mjs [--ms 2200] [--presets MOBILE,HIGH,ULTRA] [--out /tmp/sun-bench.json]
 *   node ./scripts/bench_sun_gpu.mjs --adb [--serial <IP:PORT>] [--browser com.brave.browser]
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { getFreePort, openSession, waitForGame, sleep } from './lib/cdp.mjs';

const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };
const SCENES = [
  { id: '0_sun_stress_clear', type: 'photo_sun' },
  { id: '1_sector1_corridor', type: 'replay' },
  { id: '5_sector3_amazon', type: 'replay' },
];
const MODES = [
  { id: 0, label: 'SUN_OFF' },
  { id: 1, label: 'SUN_DISC' },
  { id: 2, label: 'SUN_FLARE' },
];

function parseCliArgs(argv) {
  const opts = {
    adb: false,
    serial: '',
    browser: 'com.android.chrome',
    out: null,
    sampleMs: 2200,
    presets: ['MOBILE', 'HIGH', 'ULTRA'],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--adb') opts.adb = true;
    else if (a === '--serial' && argv[i + 1]) opts.serial = argv[++i];
    else if (a === '--browser' && argv[i + 1]) opts.browser = argv[++i];
    else if (a === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (a === '--ms' && argv[i + 1]) opts.sampleMs = Number(argv[++i]) || 2200;
    else if (a === '--presets' && argv[i + 1]) opts.presets = argv[++i].split(',').filter(Boolean);
  }
  return opts;
}

function adbCmd(serial, args) {
  const full = serial ? ['-s', serial, ...args] : args;
  return execFileSync('adb', full, { encoding: 'utf8', timeout: 20000 }).trim();
}

function detectAdbSerial(explicit) {
  if (explicit) return explicit;
  const ready = adbCmd(null, ['devices'])
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((parts) => parts.length >= 2 && parts[1] === 'device');
  if (ready.length === 0) throw new Error('No ADB device connected');
  return ready[0][0];
}

function readAndroidBattery(serial) {
  const out = adbCmd(serial, ['shell', 'dumpsys battery']);
  const tempMatch = /temperature:\s*(\d+)/.exec(out);
  const levelMatch = /level:\s*(\d+)/.exec(out);
  return {
    tempC: tempMatch ? Number(tempMatch[1]) / 10 : null,
    batteryPct: levelMatch ? Number(levelMatch[1]) : null,
  };
}

function resolveBrowserActivity(serial, pkg) {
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

async function startServeSh(port) {
  const proc = spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { stdio: 'ignore' });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return proc;
    } catch {}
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
    } catch {}
    await sleep(250);
  }
  return null;
}

async function openAndroidSession({ serial, browser, httpPort }) {
  const cdpPort = await getFreePort();
  adbCmd(serial, ['reverse', `tcp:${httpPort}`, `tcp:${httpPort}`]);
  try {
    adbCmd(serial, ['shell', 'wm user-rotation lock 1']);
  } catch {}
  const url = `http://127.0.0.1:${httpPort}/index.html?noattract=1&shaderDebug=1`;
  const activity = resolveBrowserActivity(serial, browser);
  adbCmd(serial, ['shell', `am start -a android.intent.action.VIEW -d "${url}" -n "${activity}"`]);
  await sleep(1800);
  adbCmd(serial, ['forward', `tcp:${cdpPort}`, 'localabstract:chrome_devtools_remote']);

  const cleanupPorts = async () => {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      for (const p of pages) {
        if (p.url?.includes(`127.0.0.1:${httpPort}`)) {
          await fetch(`http://127.0.0.1:${cdpPort}/json/close/${p.id}`).catch(() => {});
        }
      }
    } catch {}
    try {
      adbCmd(serial, ['forward', '--remove', `tcp:${cdpPort}`]);
    } catch {}
    try {
      adbCmd(serial, ['reverse', '--remove', `tcp:${httpPort}`]);
    } catch {}
    try {
      adbCmd(serial, ['shell', 'wm user-rotation free']);
    } catch {}
  };

  const target = await findAndroidTarget(cdpPort, httpPort);
  if (!target) {
    await cleanupPorts();
    throw new Error(`Android CDP target not found for ${browser} at ${url}`);
  }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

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

  await call('Runtime.enable');
  return {
    call,
    evalJS,
    errors,
    close: async () => {
      try {
        ws.close();
      } catch {}
      await cleanupPorts();
    },
  };
}

async function applyPresetAndSunMode(evalJS, preset, sunMode) {
  return evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const btn = document.querySelector('.preset-btn[data-preset="${preset}"]');
    if (btn) btn.click();
    g.settings.sunMode = ${sunMode};
    g.applySettings(false);
    g.toggleProfiler(true);
    return {
      preset: g.settings.preset,
      sunMode: g.settings.sunMode,
      res: g.postfx.getInternalSize().width + 'x' + g.postfx.getInternalSize().height,
    };
  })()`);
}

async function setupScene(call, evalJS, sceneSpec) {
  if (sceneSpec.type === 'photo_sun') {
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.stopReplay?.();
      if (g.getFsmState() === 'PAUSED_PHOTO') g.togglePhotoMode();
      g.startMission();
      for (let i = 0; i < 45; i++) g.stepPhysics(1 / 60);
      g.togglePhotoMode();
      const sx = -0.58096, sy = 0.19031, sz = -0.79131;
      g.camera.position.set(0, 22, 12);
      g.orbitControls.target.set((sx + 0.16) * 120, 22 + (sy - 0.05) * 120, 12 + sz * 120);
      g.orbitControls.update();
      return true;
    })()`);
    return;
  }
  await call('Runtime.evaluate', {
    expression: `(async () => {
    const g = window.__IRON_BASTION__;
    if (g.getFsmState() === 'PAUSED_PHOTO') g.togglePhotoMode();
    const cut = g.getBenchmarkReplayCuts().find((c) => c.id === ${JSON.stringify(sceneSpec.id)});
    await g.playReplayCut(cut.replayUrl, { startTick: cut.startTick, endTick: cut.endTick, loop: true });
    return true;
  })()`,
    awaitPromise: true,
    returnByValue: true,
  });
}

async function sampleWindow(call, sampleMs) {
  const res = await call('Runtime.evaluate', {
    expression: `(async () => {
    const g = window.__IRON_BASTION__;
    const gl = g.renderer.getContext();
    // Warmup 14 frames so async occlusion query & temporal lerp settle
    for (let i = 0; i < 14; i++) await new Promise((r) => requestAnimationFrame(r));

    const dts = [], prep = [], sub = [], gScene = [], gGrade = [];
    let last = performance.now();
    const tEnd = last + ${sampleMs};
    while (performance.now() < tEnd) {
      await new Promise((r) => requestAnimationFrame(r));
      const now = performance.now();
      dts.push(now - last);
      last = now;
      const ls = g.getLoopStats();
      if (ls) {
        prep.push(ls.lastPrepCpuMs || 0);
        sub.push(ls.lastSubCpuMs || 0);
      }
      const gt = g.postfx.gpuTimesMs;
      if (gt?.scene != null) gScene.push(gt.scene);
      if (gt?.grade != null) gGrade.push(gt.grade);
    }

    // VSync-free GPU burst (12 back-to-back renders + gl.finish())
    g.stopLoop();
    gl.finish();
    const bStart = performance.now();
    const burstN = 12;
    for (let i = 0; i < burstN; i++) g.renderCurrentFrame();
    gl.finish();
    const gpuBurstMs = (performance.now() - bStart) / burstN;
    g.startLoop();

    const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    const med = (a) => {
      if (!a.length) return null;
      const s = [...a].sort((x, y) => x - y);
      return s[Math.floor(s.length / 2)];
    };
    const sDt = [...dts].sort((x, y) => x - y);
    const p99 = sDt[Math.min(sDt.length - 1, Math.floor(sDt.length * 0.99))] || 16.7;
    const avgDt = avg(dts) || 16.7;
    const fl = g.postfx.getSunFlareState();
    return {
      frames: dts.length,
      avgFps: +(1000 / avgDt).toFixed(1),
      low1Fps: +(1000 / p99).toFixed(1),
      p50Ms: +med(dts).toFixed(2),
      prepMs: +med(prep).toFixed(3),
      subMs: +med(sub).toFixed(3),
      gpuSceneMs: gScene.length ? +med(gScene).toFixed(3) : null,
      gpuGradeMs: gGrade.length ? +med(gGrade).toFixed(3) : null,
      gpuBurstMs: +gpuBurstMs.toFixed(3),
      dc: g.getDrawCalls(),
      flareVis: +fl.vis.toFixed(3),
      glErr: gl.getError(),
    };
  })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  return res?.result?.value;
}

async function runBenchMatrix(session, opts, serial) {
  const rows = [];
  for (const preset of opts.presets) {
    for (const sc of SCENES) {
      await setupScene(session.call, session.evalJS, sc);
      for (const m of MODES) {
        const applied = await applyPresetAndSunMode(session.evalJS, preset, m.id);
        const metrics = await sampleWindow(session.call, opts.sampleMs);
        const batt = serial ? readAndroidBattery(serial) : {};
        rows.push({ preset, scene: sc.id, mode: m.label, res: applied.res, ...metrics, ...batt });
      }
    }
  }
  return rows;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const port = await getFreePort();
  const srv = await startServeSh(port);
  let session = null;
  let serial = null;

  try {
    if (opts.adb) {
      serial = detectAdbSerial(opts.serial);
      session = await openAndroidSession({ serial, browser: opts.browser, httpPort: port });
    } else {
      session = await openSession(
        `http://127.0.0.1:${port}/index.html?noattract=1&shaderDebug=1`,
        'bench-sun-gpu',
        VIEWPORT,
        { gpu: 'vulkan', headless: true }
      );
    }

    await waitForGame(session.evalJS);
    const rows = await runBenchMatrix(session, opts, serial);
    console.table(rows);
    if (opts.out) fs.writeFileSync(opts.out, JSON.stringify({ rows, errors: session.errors }, null, 2));
    if (session.errors.length > 0) {
      console.error('Errors:', session.errors);
      process.exitCode = 1;
    }
  } finally {
    if (session) await session.close();
    srv.kill('SIGTERM');
  }
}

await main();
