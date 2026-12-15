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
import fs from 'node:fs';
import { getFreePort, openSession, waitForGame } from './lib/cdp.mjs';
import { detectAdbSerial, readAndroidBattery, startServeSh, openAndroidSession } from './lib/adb_cdp.mjs';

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
    browser: process.env.ANDROID_BROWSER || 'com.brave.browser',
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
    else if (a === '--presets' && argv[i + 1]) {
      opts.presets = argv[++i]
        .split(',')
        .map((p) => p.trim().toUpperCase())
        .filter(Boolean);
    }
  }
  return opts;
}

async function applyPresetAndSunMode(evalJS, preset, sunMode) {
  const presetName = String(preset).trim().toUpperCase();
  return evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const name = ${JSON.stringify(presetName)};
    const btn = document.querySelector('.preset-btn[data-preset="' + name + '"]');
    if (!btn) throw new Error('Unknown preset: ' + name);
    btn.click();
    if ('haptics' in g.settings) g.settings.haptics = false;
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
    await session.evalJS(`(() => {
      try { Object.defineProperty(navigator, 'vibrate', { configurable: true, writable: true, value: () => false }); } catch {}
      const g = window.__IRON_BASTION__;
      if (g?.settings && 'haptics' in g.settings) g.settings.haptics = false;
    })()`);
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
