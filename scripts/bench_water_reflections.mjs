#!/usr/bin/env node
/**
 * Desktop Vulkan A/B Benchmark for Water Reflections (Intel Iris / Desktop GPU).
 * Serves via `./scripts/serve.sh` (ISO with `task play`), runs 100%-human replay cuts across
 * S1 Ocean, S2 Red Canyon, S3 Guiana Amazon, and S3 Boss Arena on `MOBILE`, `BALANCED`, `HIGH`, `ULTRA`,
 * and records FPS, 1% Low, CPU/GPU pass times, draw calls, triangles, and VRAM.
 *
 * Usage: node scripts/bench_water_reflections.mjs [--out /tmp/bench-water.json] [--ms 2200]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { getFreePort, openSession, waitForGame, sleep } from './lib/cdp.mjs';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
const msIdx = args.indexOf('--ms');
const sampleMs = msIdx >= 0 ? Number(args[msIdx + 1]) || 2200 : 2200;
const modeIdx = args.indexOf('--refl-mode');
const forceReflMode = modeIdx >= 0 ? Number(args[modeIdx + 1]) : null;

const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };
const PRESETS = ['MOBILE', 'BALANCED', 'HIGH', 'ULTRA'];
const CUTS = ['1_sector1_corridor', '3_sector2_canyon', '5_sector3_amazon', '6_boss3_mecha_boa'];

async function startServeSh(port) {
  const proc = spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { stdio: 'ignore' });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return proc;
    } catch {
      // wait
    }
    await sleep(100);
  }
  proc.kill();
  throw new Error(`serve.sh failed on port ${port}`);
}

function summarize(samples) {
  if (!samples.length) return null;
  const dts = samples.map((s) => s.dt).sort((a, b) => a - b);
  const avgDt = dts.reduce((a, b) => a + b, 0) / dts.length;
  const p50Dt = dts[Math.floor(dts.length * 0.5)];
  const p95Dt = dts[Math.min(dts.length - 1, Math.floor(dts.length * 0.95))];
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
    p95Ms: Number(p95Dt.toFixed(2)),
    simMs: avg('sim'),
    prepMs: avg('prep'),
    subMs: avg('sub'),
    gpuSceneMs: avg('gScene'),
    gpuBloomMs: avg('gBloom'),
    gpuGradeMs: avg('gGrade'),
    reflCpuMs: avg('reflMs'),
    drawCalls: Math.round(avg('dc') || 0),
    reflDrawCalls: Number((avg('reflDc') || 0).toFixed(1)),
    emissiveCount: Number((avg('emissive') || 0).toFixed(1)),
    tris: Math.round(avg('tris') || 0),
  };
}

async function evalAsync(call, expression) {
  const res = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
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
      const rStats = g.getWaterReflectionStats?.() || null;
      samples.push({
        dt,
        sim: ls.lastSimCpuMs,
        prep: ls.lastPrepCpuMs,
        sub: ls.lastSubCpuMs,
        gScene: gpu.scene,
        gBloom: gpu.bloom,
        gGrade: gpu.grade,
        reflMs: rStats ? rStats.lastPassMs : 0,
        reflDc: rStats ? rStats.lastDrawCalls : 0,
        emissive: rStats ? rStats.emissiveCount : 0,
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

async function main() {
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  try {
    session = await openSession(`http://127.0.0.1:${port}/index.html?noattract=1`, 'WATER_BENCH', VIEWPORT, {
      gpu: 'vulkan',
    });
    await waitForGame(session.evalJS);

    const gpuInfo = await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      const gl = g.renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      g.toggleProfiler(true);
      return {
        renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
        hasTimerQuery: Boolean(gl.getExtension('EXT_disjoint_timer_query_webgl2')),
      };
    })()`);

    const rows = [];
    for (const preset of PRESETS) {
      await session.evalJS(`(() => {
        const g = window.__IRON_BASTION__;
        const btn = document.querySelector('.preset-btn[data-preset="${preset}"]');
        if (btn) btn.click();
        else { g.settings.preset = '${preset}'; g.applySettings(true); }
        ${forceReflMode !== null ? `g.settings.waterReflectionMode = ${forceReflMode}; g.applySettings(false);` : ''}
      })()`);
      await sleep(250);

      for (const cutId of CUTS) {
        await evalAsync(
          session.call,
          `(async () => {
          const g = window.__IRON_BASTION__;
          const cut = g.getBenchmarkReplayCuts().find((c) => c.id === '${cutId}');
          await g.playReplayCut(cut.replayUrl, { startTick: cut.startTick, endTick: cut.endTick, loop: true });
        })()`
        );
        await sleep(350);
        const raw = await sampleCut(session.call, sampleMs);
        const stats = summarize(raw);
        const vram = await evalAsync(session.call, 'window.__IRON_BASTION__.ensureVramAudit()');
        rows.push({
          preset,
          cut: cutId,
          ...stats,
          vramMB: vram.totalMB,
          rtMB: vram.rtMB,
          wastedKB: vram.wastedKB,
        });
      }
    }

    const report = {
      timestamp: new Date().toISOString(),
      gpu: gpuInfo,
      sampleMs,
      forceReflMode,
      errors: session.errors,
      rows,
    };

    console.log('GPU:', gpuInfo);
    console.table(
      rows.map((r) => ({
        preset: r.preset,
        cut: r.cut.slice(0, 14),
        fps: r.avgFps,
        low1: r.low1Fps,
        p50: r.p50Ms,
        prep: r.prepMs,
        sub: r.subMs,
        gScene: r.gpuSceneMs,
        reflMs: r.reflCpuMs,
        dc: r.drawCalls,
        reflDc: r.reflDrawCalls,
        emissive: r.emissiveCount,
        vramMB: r.vramMB,
      }))
    );

    if (outFile) {
      fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
      console.log('Saved benchmark JSON:', outFile);
    }
    if (session.errors.length > 0) {
      console.error('Bench errors:', session.errors);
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
