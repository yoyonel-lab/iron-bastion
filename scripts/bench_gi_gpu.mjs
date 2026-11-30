#!/usr/bin/env node
/**
 * Cross-platform A/B GPU Benchmark for Curvilinear Precomputed GI (`task perf:gi` / `task perf:gi:adb`).
 * Serves via `./scripts/serve.sh` (ISO `task play`), compares `GI Off (0)` vs `GI 1-Bounce (1)`
 * vs `GI 2-Bounce (2)` across S1, S2, S3 replay cuts on `MOBILE` & `HIGH` presets, recording
 * live FPS, 1% Low, CPU/GPU pass times, VSync-free GPU burst ms (`gl.finish()`), bake ms, VRAM & thermals.
 *
 * Usage:
 *   node ./scripts/bench_gi_gpu.mjs [--ms 1800] [--out /tmp/gi-bench.json]
 *   node ./scripts/bench_gi_gpu.mjs --adb [--serial <IP:PORT>] [--browser com.android.chrome] [--shot /tmp/redmi-gi.png]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { getFreePort, openSession, waitForGame, sleep } from './lib/cdp.mjs';
import { detectAdbSerial, readAndroidTelemetry, startServeSh, openAndroidSession } from './lib/adb_cdp.mjs';

const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };
const CUTS = ['1_sector1_corridor', '3_sector2_canyon', '5_sector3_amazon'];
const MODES = [
  { id: 0, label: 'GI_OFF' },
  { id: 1, label: 'GI_1B' },
  { id: 2, label: 'GI_2B' },
];

function parseCliArgs(argv) {
  const opts = {
    adb: false,
    serial: '',
    browser: process.env.ANDROID_BROWSER || 'com.brave.browser',
    out: null,
    shot: null,
    sampleMs: 2200,
    presets: ['MOBILE', 'HIGH'],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--adb') opts.adb = true;
    else if (a === '--serial' && argv[i + 1]) opts.serial = argv[++i];
    else if (a === '--browser' && argv[i + 1]) opts.browser = argv[++i];
    else if (a === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (a === '--shot' && argv[i + 1]) opts.shot = argv[++i];
    else if (a === '--ms' && argv[i + 1]) opts.sampleMs = Number(argv[++i]) || 2200;
    else if (a === '--presets' && argv[i + 1]) opts.presets = argv[++i].split(',').filter(Boolean);
  }
  return opts;
}

function summarize(samples) {
  if (!samples.length) return null;
  const dts = samples.map((s) => s.dt).sort((a, b) => a - b);
  const avgDt = dts.reduce((a, b) => a + b, 0) / dts.length;
  const p50Dt = dts[Math.floor(dts.length * 0.5)];
  const p99Dt = dts[Math.min(dts.length - 1, Math.floor(dts.length * 0.99))];
  const avg = (key) => {
    const vals = samples.map((s) => s[key]).filter((v) => Number.isFinite(v));
    return vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(3)) : null;
  };
  return {
    frames: samples.length,
    avgFps: Number((1000 / Math.max(0.1, avgDt)).toFixed(1)),
    low1Fps: Number((1000 / Math.max(0.1, p99Dt)).toFixed(1)),
    p50Ms: Number(p50Dt.toFixed(2)),
    simMs: avg('sim'),
    prepMs: avg('prep'),
    subMs: avg('sub'),
    gpuSceneMs: avg('gScene'),
    drawCalls: Math.round(avg('dc') || 0),
    tris: Math.round(avg('tris') || 0),
  };
}

async function evalAsync(call, expression) {
  const res = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res?.exceptionDetails) throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
  return res?.result?.value;
}

async function sampleCut(call, durationMs) {
  return evalAsync(
    call,
    `new Promise((resolve) => {
      const g = window.__IRON_BASTION__;
      const samples = [];
      let last = performance.now();
      const endAt = last + ${durationMs};
      function tick(now) {
        const dt = now - last;
        last = now;
        const ls = g.getLoopStats();
        const gpu = g.postfx.gpuTimesMs || {};
        samples.push({
          dt,
          sim: ls.lastSimCpuMs,
          prep: ls.lastPrepCpuMs,
          sub: ls.lastSubCpuMs,
          gScene: gpu.scene,
          dc: g.getDrawCalls(),
          tris: g.renderer.info.render.triangles,
        });
        if (now < endAt) requestAnimationFrame(tick);
        else resolve(samples);
      }
      requestAnimationFrame((t) => { last = t; requestAnimationFrame(tick); });
    })`
  );
}

/** Measures VSync-free GPU burst render time (`gl.finish()` over N frozen frames). */
async function measureVsyncFreeBurstMs(call, iterations = 12) {
  return evalAsync(
    call,
    `(() => {
      const g = window.__IRON_BASTION__;
      const gl = g.renderer.getContext();
      g.stopLoop();
      for (let i = 0; i < 3; i++) g.postfx.render();
      gl.finish();
      const t0 = performance.now();
      for (let i = 0; i < ${iterations}; i++) g.postfx.render();
      gl.finish();
      const dt = (performance.now() - t0) / ${iterations};
      g.startLoop();
      return +dt.toFixed(3);
    })()`
  );
}

async function enterAndroidFullscreenGame(call) {
  const rect = await evalAsync(
    call,
    `(() => {
      const btn = document.getElementById('btn-play');
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { x: Math.round(r.left + r.width * 0.5), y: Math.round(r.top + r.height * 0.5) };
    })()`
  );
  if (rect && rect.x > 0 && rect.y > 0) {
    await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rect.x, y: rect.y }] });
    await sleep(40);
    await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(600);
  }
  await evalAsync(
    call,
    `(async () => {
      try {
        if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
          await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
        }
      } catch {}
    })()`
  );
  await sleep(450);
}

async function readGpuInfo(call) {
  return evalAsync(
    call,
    `(() => {
      const g = window.__IRON_BASTION__;
      const gl = g.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
        renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        timerQuery: Boolean(gl.getExtension('EXT_disjoint_timer_query_webgl2')),
        canvasW: g.renderer.domElement.width,
        canvasH: g.renderer.domElement.height,
      };
    })()`
  );
}

async function runPresetCutMode(call, preset, cutId, mode, opts) {
  const meta = await evalAsync(
    call,
    `(async () => {
      const g = window.__IRON_BASTION__;
      g.settings.giMode = ${mode.id};
      g.settings.giIntensity = 1.0;
      g.applySettings(false);
      const cut = g.getBenchmarkReplayCuts().find((c) => c.id === '${cutId}');
      await g.playReplayCut(cut.replayUrl, { startTick: cut.startTick, endTick: cut.endTick, loop: true });
      return g.getGiStats();
    })()`
  );
  await sleep(350);
  const samples = await sampleCut(call, opts.sampleMs);
  const burstMs = await measureVsyncFreeBurstMs(call, opts.adb ? 12 : 16);
  const s = summarize(samples);
  const resNow = await evalAsync(
    call,
    `(() => { const el = window.__IRON_BASTION__.renderer.domElement; return { w: el.width, h: el.height }; })()`
  );
  return {
    preset,
    cut: cutId,
    mode: mode.label,
    res: `${resNow.w}x${resNow.h}`,
    ...s,
    burstMs,
    loadMs: meta?.loadMs ?? 0,
    bakesTotal: meta?.bakesTotal ?? 0,
    bakeMs: meta?.lastBakeMs ?? 0,
    vramKib: meta?.vramKib ?? 0,
  };
}

async function runBenchMatrix(call, opts) {
  const rows = [];
  for (const preset of opts.presets) {
    await evalAsync(
      call,
      `(() => {
        const g = window.__IRON_BASTION__;
        const btn = document.querySelector('.preset-btn[data-preset="${preset}"]');
        if (btn) btn.click();
        else { g.settings.preset = '${preset}'; g.applySettings(true); }
      })()`
    );
    for (const cutId of CUTS) {
      for (const mode of MODES) {
        rows.push(await runPresetCutMode(call, preset, cutId, mode, opts));
      }
    }
  }
  return rows;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const serial = opts.adb ? detectAdbSerial(opts.serial) : '';
  const hwBefore = opts.adb ? readAndroidTelemetry(serial) : { platform: 'linux-desktop' };
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;

  try {
    session = opts.adb
      ? await openAndroidSession({ serial, browser: opts.browser, httpPort: port })
      : await openSession(`http://127.0.0.1:${port}/index.html?noattract=1`, 'GI_BENCH', VIEWPORT, {
          gpu: 'vulkan',
        });
    await waitForGame(session.evalJS);
    await evalAsync(session.call, 'window.__IRON_BASTION__.precomputedGi?.readyPromise');
    if (opts.adb) await enterAndroidFullscreenGame(session.call);

    const gpuInfo = await readGpuInfo(session.call);
    await evalAsync(session.call, 'window.__IRON_BASTION__.toggleProfiler?.(true)');
    const rows = await runBenchMatrix(session.call, opts);

    if (opts.adb && opts.shot) {
      await evalAsync(session.call, 'window.__IRON_BASTION__.toggleProfiler?.(false)');
      await sleep(250);
      const png = execFileSync('adb', ['-s', serial, 'exec-out', 'screencap', '-p'], {
        timeout: 15000,
        maxBuffer: 25 * 1024 * 1024,
      });
      fs.writeFileSync(opts.shot, png);
    }

    const hwAfter = opts.adb ? readAndroidTelemetry(serial) : hwBefore;
    console.log('GPU Info:', JSON.stringify(gpuInfo));
    console.table(rows);
    const payload = {
      platform: opts.adb ? 'android-adb' : 'linux-desktop',
      gpuInfo,
      hwBefore,
      hwAfter,
      sampleMs: opts.sampleMs,
      errors: session.errors || [],
      rows,
    };
    if (opts.out) fs.writeFileSync(opts.out, JSON.stringify(payload, null, 2));
    if (payload.errors.length > 0) {
      console.error('Runtime errors:', payload.errors);
      process.exitCode = 1;
    }
  } finally {
    if (session) await session.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
