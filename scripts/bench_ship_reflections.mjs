#!/usr/bin/env node
/**
 * Desktop Vulkan A/B Benchmark for Dynamic 360° Ship Reflections (`task perf:ship-reflections`).
 * Serves via `./scripts/serve.sh` (ISO with `task play`) and compares `shipReflectionMode = 0` (OFF)
 * vs each preset's active tier (`MOBILE` 32px Eco, `BALANCED` 64px 1/2, `HIGH` 64px Full, `ULTRA` 128px Full)
 * on live S1 Ocean & S3 Amazon flight cuts.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { getFreePort, openSession, waitForGame, sleep } from './lib/cdp.mjs';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
const msIdx = args.indexOf('--ms');
const sampleMs = msIdx >= 0 ? Number(args[msIdx + 1]) || 2400 : 2400;

const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };
const CASES = [
  { name: 'MOBILE', preset: 'MOBILE', onMode: 1 },
  { name: 'BALANCED', preset: 'BALANCED', onMode: 2 },
  { name: 'HIGH', preset: 'HIGH', onMode: 3 },
  { name: 'ULTRA', preset: 'ULTRA', onMode: 4 },
];

async function startServeSh(port) {
  const proc = spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { stdio: 'ignore' });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return proc;
    } catch {
      // retry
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
  const p99Dt = dts[Math.min(dts.length - 1, Math.floor(dts.length * 0.99))];
  const avg = (k) => {
    const vals = samples.map((s) => s[k]).filter((v) => Number.isFinite(v));
    return vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(3)) : 0;
  };
  const max = (k) => {
    const vals = samples.map((s) => s[k]).filter((v) => Number.isFinite(v));
    return vals.length ? Number(Math.max(...vals).toFixed(3)) : 0;
  };
  return {
    frames: samples.length,
    avgFps: Number((1000 / Math.max(0.1, avgDt)).toFixed(1)),
    low1Fps: Number((1000 / Math.max(0.1, p99Dt)).toFixed(1)),
    simMs: avg('sim'),
    prepMs: avg('prep'),
    subMs: avg('sub'),
    shipReflPassMs: avg('sPassMs'),
    shipReflMaxMs: max('sPassMs'),
    shipReflDc: Number(avg('sDc').toFixed(1)),
    vramKB: Math.round(avg('sVram')),
    drawCalls: Math.round(avg('dc')),
  };
}

async function sampleRun(call, durationMs) {
  const res = await call('Runtime.evaluate', {
    expression: `new Promise((resolve) => {
      const g = window.__IRON_BASTION__;
      const samples = [];
      let last = performance.now();
      const endAt = last + ${durationMs};
      function tick(now) {
        const dt = now - last;
        last = now;
        const ls = g.getLoopStats();
        const s = g.getShipReflectionStats?.() || null;
        samples.push({
          dt,
          sim: ls.lastSimCpuMs,
          prep: ls.lastPrepCpuMs,
          sub: ls.lastSubCpuMs,
          sPassMs: s ? s.lastPassMs : 0,
          sDc: s ? s.lastDrawCalls : 0,
          sVram: s ? s.vramKB : 0,
          dc: g.getDrawCalls(),
        });
        if (now < endAt) requestAnimationFrame(tick);
        else resolve(samples);
      }
      requestAnimationFrame((t) => { last = t; requestAnimationFrame(tick); });
    })`,
    returnByValue: true,
    awaitPromise: true,
  });
  return summarize(res?.result?.value || []);
}

async function main() {
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  const results = [];

  try {
    session = await openSession(`http://127.0.0.1:${port}/index.html?noattract=1`, 'SHIP_REFL_BENCH', VIEWPORT, {
      gpu: 'vulkan',
    });
    await waitForGame(session.evalJS);
    const { evalJS, call } = session;

    for (const c of CASES) {
      const row = { preset: c.preset, onMode: c.onMode };
      for (const [tag, mode] of [
        ['off', 0],
        ['on', c.onMode],
      ]) {
        await evalJS(`(() => {
          const g = window.__IRON_BASTION__;
          const btn = document.querySelector('.preset-btn[data-preset="${c.preset}"]');
          if (btn) btn.click();
          g.settings.shipReflectionMode = ${mode};
          g.applySettings(false);
          g.startMission({ startLevel: 1, jumpToBoss: false });
          g.state.invulnTimer = 9999;
        })()`);
        await sleep(500);
        row[tag] = await sampleRun(call, sampleMs);
      }
      results.push(row);
    }

    const payload = { gpu: 'vulkan-desktop', sampleMs, results };
    if (outFile) fs.writeFileSync(outFile, JSON.stringify(payload, null, 2));
    console.log(JSON.stringify(payload, null, 2));
  } finally {
    if (session) await session.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
