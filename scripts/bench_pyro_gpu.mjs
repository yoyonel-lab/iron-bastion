#!/usr/bin/env node
/**
 * Cross-platform 6-Stage GPU Benchmark for Lot Pyro-1 (`task perf:pyro` / `task perf:pyro:adb`).
 * Covers all 6 official campaign stages (S1 Corridor, Boss 1, S2 Canyon, Boss 2, S3 Amazon, Boss 3)
 * with live Nova/gameplay sampling + VSync-free `gl.finish()` burst under 5 concurrent large
 * explosions, plus optional automated A/B comparison against any Git ref (`--compare-ref main`).
 *
 * Usage:
 *   node ./scripts/bench_pyro_gpu.mjs [--presets HIGH] [--stages 1_sector1_corridor,...] [--compare-ref main] [--out bench.json]
 *   node ./scripts/bench_pyro_gpu.mjs --adb [--serial <IP:PORT>] [--browser com.brave.browser] [--presets MOBILE,HIGH]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { captureScreenshot, getFreePort, openSession, sleep, waitForGame } from './lib/cdp.mjs';
import { detectAdbSerial, openAndroidSession, readAndroidBattery } from './lib/adb_cdp.mjs';

const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };
const ALL_STAGES = Object.freeze([
  '1_sector1_corridor',
  '2_boss1_iron_bastion',
  '3_sector2_canyon',
  '4_boss2_goliath',
  '5_sector3_amazon',
  '6_boss3_mecha_boa',
]);

function parseCsvUpper(raw) {
  return raw
    .split(',')
    .map((v) => v.trim().toUpperCase())
    .filter(Boolean);
}

function parseCsvRaw(raw) {
  return raw
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

const FLAG_SETTERS = {
  '--serial': (o, v) => {
    o.serial = v;
  },
  '--browser': (o, v) => {
    o.browser = v;
  },
  '--presets': (o, v) => {
    o.presets = parseCsvUpper(v);
  },
  '--stages': (o, v) => {
    o.stages = parseCsvRaw(v);
  },
  '--ms': (o, v) => {
    o.sampleMs = Number(v) || 1800;
  },
  '--burst': (o, v) => {
    o.burstFrames = Number(v) || 30;
  },
  '--compare-ref': (o, v) => {
    o.compareRef = v;
  },
  '--out': (o, v) => {
    o.out = v;
  },
  '--capture-dir': (o, v) => {
    o.captureDir = v;
  },
};

function parseCliArgs(argv) {
  const opts = {
    adb: false,
    serial: '',
    browser: process.env.ANDROID_BROWSER || 'com.brave.browser',
    presets: ['HIGH'],
    stages: [...ALL_STAGES],
    sampleMs: 1800,
    burstFrames: 30,
    compareRef: '',
    out: '',
    captureDir: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--adb') {
      opts.adb = true;
      continue;
    }
    const setter = FLAG_SETTERS[a];
    if (setter && argv[i + 1]) setter(opts, argv[++i]);
  }
  return opts;
}

async function startServeAt(rootDir, port) {
  const proc = spawn('bash', [path.join(rootDir, 'scripts/serve.sh'), '127.0.0.1', String(port)], {
    cwd: rootDir,
    stdio: 'ignore',
  });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return proc;
    } catch {
      // retry until local static server is ready
    }
    await sleep(100);
  }
  proc.kill('SIGTERM');
  throw new Error(`serve.sh failed on port ${port} for ${rootDir}`);
}

async function applyPreset(evalJS, preset) {
  return evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const name = ${JSON.stringify(preset)};
    const btn = document.querySelector('.preset-btn[data-preset="' + name + '"]');
    if (!btn) throw new Error('Unknown preset: ' + name);
    btn.click();
    g.settings.drs = false;
    g.applySettings(false);
    g.toggleProfiler(true);
    return {
      preset: g.settings.preset,
      res: g.postfx.getInternalSize().width + 'x' + g.postfx.getInternalSize().height,
    };
  })()`);
}

function buildStageEvalExpr(stageId, sampleMs, burstFrames) {
  return `(async () => {
    const g = window.__IRON_BASTION__;
    const cuts = g.getBenchmarkReplayCuts();
    const cut = cuts.find((c) => c.id === ${JSON.stringify(stageId)});
    if (!cut) throw new Error('Replay cut not found: ' + ${JSON.stringify(stageId)});
    g.startLoop();
    await g.playReplayCut(cut.replayUrl, { startTick: cut.startTick, endTick: cut.endTick, loop: true });
    for (let i = 0; i < 14; i++) await new Promise((r) => requestAnimationFrame(r));

    const dts = [], gScene = [];
    let last = performance.now();
    const tStart = last;
    const tEnd = last + ${sampleMs};
    let novaCount = 0;
    while (performance.now() < tEnd) {
      await new Promise((r) => requestAnimationFrame(r));
      const now = performance.now();
      if (novaCount === 0 && now - tStart > 250) { g.triggerNovaBomb(); novaCount++; }
      if (novaCount === 1 && now - tStart > 1050) { g.triggerNovaBomb(); novaCount++; }
      dts.push(now - last);
      last = now;
      const gt = g.postfx?.gpuTimesMs;
      if (gt?.scene != null) gScene.push(gt.scene);
    }

    // Deterministic heavy pyro stress: 5 large overlapping explosions in front of camera
    g.stopLoop();
    const shipZ = g.kin?.shipPos?.z ?? 0;
    const baseY = (g.state?.plateauY || 0) + 4.2;
    g.arenas.fireballPool.releaseAll();
    for (let k = 0; k < 5; k++) {
      const fb = g.arenas.fireballPool.acquire();
      fb.group.position.set((k - 2) * 4.5, baseY + (k % 2) * 2.2, shipZ - 26 - k * 5);
      fb.group.scale.setScalar(1.85);
      fb.group.visible = true;
      fb.isRicochet = false;
      fb.noShock = false;
      fb.age = 0.34 + k * 0.08;
      fb.life = 1.25;
      fb.coreScale = 1.4;
      fb.coreOpacity = 0.25;
      fb.shockScale = 2.8;
      fb.shockAge = 0.6;
      fb.shockOpacity = 0.35;
      fb.puffOpacity = 0.85;
      fb.puffCount = Math.min(fb.puffs.length, 7);
      for (let p = 0; p < fb.puffCount; p++) {
        fb.puffs[p].visible = true;
        fb.puffs[p].position.set(((p % 3) - 1) * 1.15, (p % 2) * 0.85, ((p % 2) - 0.5) * 0.6);
        fb.puffs[p].scale = 1.15;
      }
    }

    const gl = g.renderer.getContext();
    const med = (a) => {
      if (!a.length) return null;
      const s = [...a].sort((x, y) => x - y);
      return s[Math.floor(s.length / 2)];
    };
    const measureStableBurst = (frames) => {
      for (let w = 0; w < 10; w++) g.renderCurrentFrame();
      gl.finish();
      const samples = [];
      for (let r = 0; r < 5; r++) {
        gl.finish();
        const b0 = performance.now();
        for (let i = 0; i < frames; i++) g.renderCurrentFrame();
        gl.finish();
        samples.push((performance.now() - b0) / frames);
      }
      samples.sort((x, y) => x - y);
      // 2nd fastest of 5 bursts filters transient OS/DVFS spikes while staying deterministic
      return samples[1];
    };

    const gpuBurstMs = measureStableBurst(${burstFrames});
    const dcWith = g.getDrawCalls();
    const trisWith = g.renderer.info.render.triangles;
    const progsWith = g.renderer.info.programs?.length ?? 0;

    const tSync0 = performance.now();
    for (let it = 0; it < 200; it++) {
      g.arenas.syncFireballInstances(g.camera, g.state?.plateauY || 0, g.settings?.preset);
    }
    const syncUs = ((performance.now() - tSync0) * 1000) / 200;

    // Baseline scene cost without active explosions/trails (same frame/camera/GPU clock -> exact marginal pyro cost)
    g.arenas.fireballPool.releaseAll();
    g.arenas.resetPyroContinuous?.();
    const noPyroMs = measureStableBurst(${burstFrames});
    const pyroDeltaMs = Math.max(0, gpuBurstMs - noPyroMs);

    const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 16.7);
    const sDt = [...dts].sort((x, y) => x - y);
    const p99 = sDt[Math.min(sDt.length - 1, Math.floor(sDt.length * 0.99))] || 16.7;
    return {
      avgFps: +(1000 / avg(dts)).toFixed(1),
      low1Fps: +(1000 / p99).toFixed(1),
      gpuBurstMs: +gpuBurstMs.toFixed(3),
      noPyroMs: +noPyroMs.toFixed(3),
      pyroDeltaMs: +pyroDeltaMs.toFixed(3),
      uncappedFps: +(1000 / Math.max(0.01, gpuBurstMs)).toFixed(1),
      gpuSceneMs: gScene.length ? +med(gScene).toFixed(3) : null,
      syncUs: +syncUs.toFixed(2),
      dc: dcWith,
      tris: trisWith,
      progs: progsWith,
      glErr: gl.getError(),
    };
  })()`;
}

async function runPresetStages(session, label, preset, opts, serial) {
  const applied = await applyPreset(session.evalJS, preset);
  const rows = [];
  for (const stage of opts.stages) {
    const res = await session.call('Runtime.evaluate', {
      expression: buildStageEvalExpr(stage, opts.sampleMs, opts.burstFrames),
      awaitPromise: true,
      returnByValue: true,
    });
    const metrics = res?.result?.value;
    if (!metrics) throw new Error(`Failed stage ${stage} (${preset}): ${JSON.stringify(res)}`);
    const batt = serial ? readAndroidBattery(serial) : {};
    rows.push({ label, preset, stage, res: applied.res, ...metrics, ...batt });
    if (opts.captureDir && label === 'AFTER') {
      fs.mkdirSync(opts.captureDir, { recursive: true });
      await captureScreenshot(session.call, opts.captureDir, `pyro_${preset.toLowerCase()}_${stage}.png`);
    }
  }
  return rows;
}

async function runDirSuite(rootDir, label, opts) {
  const port = await getFreePort();
  const srv = await startServeAt(rootDir, port);
  let session = null;
  let serial = null;
  const rows = [];

  try {
    if (opts.adb) {
      serial = detectAdbSerial(opts.serial);
      session = await openAndroidSession({ serial, browser: opts.browser, httpPort: port });
    } else {
      session = await openSession(
        `http://127.0.0.1:${port}/index.html?noattract=1`,
        `bench-pyro-${label}`,
        VIEWPORT,
        { gpu: 'vulkan', headless: true }
      );
    }

    await waitForGame(session.evalJS);
    await session.evalJS(`window.__IRON_BASTION__.startMission(1)`);

    for (const preset of opts.presets) {
      const presetRows = await runPresetStages(session, label, preset, opts, serial);
      rows.push(...presetRows);
    }
    return { rows, errors: session.errors };
  } finally {
    if (session) await session.close();
    srv.kill('SIGTERM');
  }
}

function classifyDelta(before, after, lowerIsBetter, neutralPct = 2.0) {
  if (!Number.isFinite(before) || !Number.isFinite(after) || before === 0) return 'Neutre (=)';
  const pct = ((after - before) / Math.abs(before)) * 100;
  if (Math.abs(pct) <= neutralPct) return 'Neutre (=)';
  const improved = lowerIsBetter ? pct < 0 : pct > 0;
  return improved ? 'Progression (+)' : 'Régression (-)';
}

function buildComparisonRows(beforeRows, afterRows) {
  const beforeMap = new Map(beforeRows.map((r) => [`${r.preset}|${r.stage}`, r]));
  return afterRows.map((a) => {
    const b = beforeMap.get(`${a.preset}|${a.stage}`);
    if (!b) return { preset: a.preset, stage: a.stage, gpuBurstMs: a.gpuBurstMs, verdict: 'N/A' };
    const deltaPct = (((a.gpuBurstMs - b.gpuBurstMs) / b.gpuBurstMs) * 100).toFixed(1);
    return {
      preset: a.preset,
      stage: a.stage,
      beforeMs: b.gpuBurstMs,
      afterMs: a.gpuBurstMs,
      deltaMsPct: `${Number(deltaPct) >= 0 ? '+' : ''}${deltaPct}%`,
      dir: '↓',
      verdictGpu: classifyDelta(b.gpuBurstMs, a.gpuBurstMs, true, 2.0),
      beforePyroMs: b.pyroDeltaMs,
      afterPyroMs: a.pyroDeltaMs,
      beforeLow1: b.low1Fps,
      afterLow1: a.low1Fps,
      verdictLow1: classifyDelta(b.low1Fps, a.low1Fps, false, 3.0),
      beforeTris: b.tris,
      afterTris: a.tris,
      progs: `${b.progs}→${a.progs}`,
    };
  });
}

function createTempWorktree(repoDir, gitRef) {
  const tmpDir = path.join(os.tmpdir(), `ib-pyro-ref-${process.pid}`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  execFileSync('git', ['-C', repoDir, 'worktree', 'add', '--detach', tmpDir, gitRef], { stdio: 'pipe' });
  return tmpDir;
}

function removeTempWorktree(repoDir, tmpDir) {
  try {
    execFileSync('git', ['-C', repoDir, 'worktree', 'remove', '--force', tmpDir], { stdio: 'ignore' });
  } catch {
    // ignore cleanup fallback
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const repoDir = process.cwd();
  const payload = { opts, before: null, after: null, comparison: null };

  if (opts.compareRef) {
    const tmpDir = createTempWorktree(repoDir, opts.compareRef);
    try {
      payload.before = await runDirSuite(tmpDir, 'BEFORE', opts);
    } finally {
      removeTempWorktree(repoDir, tmpDir);
    }
  }

  payload.after = await runDirSuite(repoDir, 'AFTER', opts);
  console.table(payload.after.rows);

  if (payload.before) {
    payload.comparison = buildComparisonRows(payload.before.rows, payload.after.rows);
    console.log(
      `\nA/B Comparison vs ${opts.compareRef} (gpuBurstMs ↓ lower is better, low1Fps ↑ higher is better):`
    );
    console.table(payload.comparison);
  }

  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, JSON.stringify(payload, null, 2));
  }

  const allErrors = [...(payload.before?.errors || []), ...(payload.after?.errors || [])];
  if (allErrors.length > 0) {
    console.error('Errors:', allErrors);
    process.exitCode = 1;
  }
}

await main();
