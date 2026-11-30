#!/usr/bin/env node
/**
 * Cross-platform A/B GPU Benchmark & Visual Probe for Fused Perceptual-Luma FXAA + Specular AA
 * (`task perf:aa` / `task perf:aa:adb`).
 * Serves via `./scripts/serve.sh` (ISO `task play`), compares `OFF`, `SPEC_AA`, `FXAA`,
 * `FXAA_SPEC`, and `MSAA4` across replay cuts (S1 Ocean/Oil Rig, S2 Canyon, S3 Amazon),
 * recording FPS, 1% Low, per-pass GPU timer queries (`scene`, `grade`), VSync-free
 * `gl.finish()` burst ms, draw calls, render-target count, and optional frozen-frame PNGs.
 *
 * Usage:
 *   node ./scripts/bench_aa_gpu.mjs [--ms 2000] [--presets MOBILE,BALANCED,HIGH] [--modes OFF,SPEC_AA,FXAA,FXAA_SPEC,MSAA4] [--capture-dir /tmp/aa-shots] [--out /tmp/aa-bench.json]
 *   node ./scripts/bench_aa_gpu.mjs --baseline --presets MOBILE,BALANCED,HIGH,ULTRA --capture-dir /tmp/aa-before --out /tmp/aa-before.json
 *   node ./scripts/bench_aa_gpu.mjs --adb [--serial <IP:PORT>] [--browser com.brave.browser]
 */
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, captureScreenshot } from './lib/cdp.mjs';
import { detectAdbSerial, readAndroidBattery, startServeSh, openAndroidSession } from './lib/adb_cdp.mjs';

const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };
const SCENES = [
  { id: '1_sector1_corridor', type: 'replay' },
  { id: '3_sector2_canyon', type: 'replay' },
];
const ALL_MODES = {
  BASELINE: { label: 'BASELINE', apply: false },
  OFF: { label: 'OFF', apply: true, fxaa: false, specularAA: false, msaa: 0 },
  SPEC_AA: { label: 'SPEC_AA', apply: true, fxaa: false, specularAA: true, msaa: 0 },
  FXAA: { label: 'FXAA', apply: true, fxaa: true, specularAA: false, msaa: 0 },
  FXAA_SPEC: { label: 'FXAA_SPEC', apply: true, fxaa: true, specularAA: true, msaa: 0 },
  MSAA2_SPEC: { label: 'MSAA2_SPEC', apply: true, fxaa: false, specularAA: true, msaa: 2 },
  MSAA4: { label: 'MSAA4', apply: true, fxaa: false, specularAA: false, msaa: 4 },
  MSAA4_SPEC: { label: 'MSAA4_SPEC', apply: true, fxaa: false, specularAA: true, msaa: 4 },
};

function splitUpperList(raw) {
  return raw
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
}

const VALUE_PARSERS = {
  '--serial': (opts, v) => {
    opts.serial = v;
  },
  '--browser': (opts, v) => {
    opts.browser = v;
  },
  '--out': (opts, v) => {
    opts.out = v;
  },
  '--capture-dir': (opts, v) => {
    opts.captureDir = v;
  },
  '--ms': (opts, v) => {
    opts.sampleMs = Number(v) || 2000;
  },
  '--presets': (opts, v) => {
    opts.presets = splitUpperList(v);
  },
  '--modes': (opts, v) => {
    opts.modes = splitUpperList(v).filter((m) => ALL_MODES[m]);
  },
};

function parseCliArgs(argv) {
  const opts = {
    adb: false,
    baseline: false,
    serial: '',
    browser: process.env.ANDROID_BROWSER || 'com.brave.browser',
    out: null,
    captureDir: null,
    sampleMs: 2000,
    presets: ['MOBILE', 'BALANCED', 'HIGH'],
    modes: ['OFF', 'SPEC_AA', 'FXAA', 'FXAA_SPEC', 'MSAA4'],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--adb') opts.adb = true;
    else if (a === '--baseline') opts.baseline = true;
    else if (VALUE_PARSERS[a] && argv[i + 1]) VALUE_PARSERS[a](opts, argv[++i]);
  }
  if (opts.baseline) opts.modes = ['BASELINE'];
  return opts;
}

async function applyPresetAndAaMode(evalJS, preset, modeSpec) {
  const presetName = String(preset).trim().toUpperCase();
  return evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const name = ${JSON.stringify(presetName)};
    const mode = ${JSON.stringify(modeSpec)};
    const btn = document.querySelector('.preset-btn[data-preset="' + name + '"]');
    if (!btn) throw new Error('Unknown preset: ' + name);
    btn.click();
    if (mode.apply) {
      const prevMsaa = Number(g.settings.msaa) || 0;
      g.settings.msaa = mode.msaa;
      g.settings.fxaa = mode.fxaa;
      g.settings.specularAA = mode.specularAA;
      g.applySettings(prevMsaa !== mode.msaa);
    }
    g.toggleProfiler(true);
    const sz = g.postfx.getInternalSize();
    const gp = g.getGpuProfile?.();
    return {
      gpuProfile: gp?.id || 'UNKNOWN',
      preset: g.settings.preset,
      msaa: Number(g.settings.msaa) || 0,
      effectiveMsaa: g.getEffectiveMsaa?.() ?? (Number(g.settings.msaa) || 0),
      fxaa: Boolean(g.settings.fxaa),
      specularAA: g.settings.specularAA !== false,
      res: sz.width + 'x' + sz.height,
      rtCount: g.postfx.getRenderTargets().length,
    };
  })()`);
}

async function setupReplayScene(call, sceneId) {
  await call('Runtime.evaluate', {
    expression: `(async () => {
    const g = window.__IRON_BASTION__;
    if (g.getFsmState() === 'PAUSED_PHOTO') g.togglePhotoMode();
    const cut = g.getBenchmarkReplayCuts().find((c) => c.id === ${JSON.stringify(sceneId)});
    if (!cut) throw new Error('Unknown scene cut: ' + ${JSON.stringify(sceneId)});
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
    for (let i = 0; i < 12; i++) await new Promise((r) => requestAnimationFrame(r));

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

    // VSync-free GPU burst (14 back-to-back renders + gl.finish())
    g.stopLoop();
    gl.finish();
    const bStart = performance.now();
    const burstN = 14;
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
      glErr: gl.getError(),
    };
  })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  return res?.result?.value;
}

async function captureFrozenVisuals(session, captureDir, modeKeys) {
  fs.mkdirSync(captureDir, { recursive: true });
  await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission();
    return true;
  })()`);
  const frozenShots = [
    { name: 's1_ocean_rig', cutId: '1_sector1_corridor', offsetTicks: 90 },
    { name: 's2_canyon_bridge', cutId: '3_sector2_canyon', offsetTicks: 90 },
  ];
  const saved = [];

  for (const shot of frozenShots) {
    await session.call('Runtime.evaluate', {
      expression: `(async () => {
      const g = window.__IRON_BASTION__;
      if (g.getFsmState() === 'PAUSED_PHOTO') g.togglePhotoMode();
      g.toggleProfiler(false);
      const cut = g.getBenchmarkReplayCuts().find((c) => c.id === ${JSON.stringify(shot.cutId)});
      await g.playReplayCut(cut.replayUrl, { startTick: cut.startTick + ${shot.offsetTicks}, endTick: cut.endTick, loop: true });
      for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
      g.stopLoop();
      return true;
    })()`,
      awaitPromise: true,
      returnByValue: true,
    });

    for (const mk of modeKeys) {
      const modeSpec = ALL_MODES[mk];
      await session.evalJS(`(() => {
        const g = window.__IRON_BASTION__;
        const mode = ${JSON.stringify(modeSpec)};
        const btn = document.querySelector('.preset-btn[data-preset="HIGH"]');
        if (btn) btn.click();
        if (mode.apply) {
          const prevMsaa = Number(g.settings.msaa) || 0;
          g.settings.msaa = mode.msaa;
          g.settings.fxaa = mode.fxaa;
          g.settings.specularAA = mode.specularAA;
          g.applySettings(prevMsaa !== mode.msaa);
        }
        g.toggleProfiler(false);
        g.renderCurrentFrame();
        g.renderCurrentFrame();
        return true;
      })()`);
      const fileName = `${shot.name}_${modeSpec.label.toLowerCase()}.png`;
      const outPath = await captureScreenshot(session.call, captureDir, fileName);
      saved.push(outPath);
    }

    // Optional FXAA edge-mask debug capture when uFxaaMode uniform exists
    if (shot.name === 's1_ocean_rig') {
      const hasDebug = await session.evalJS(`(() => {
        const g = window.__IRON_BASTION__;
        const cp = g.postfx.getCinematicPass();
        if (!cp?.uniforms?.uFxaaMode) return false;
        const prevMsaa = Number(g.settings.msaa) || 0;
        g.settings.msaa = 0;
        g.settings.fxaa = true;
        g.applySettings(prevMsaa !== 0);
        const cpLive = g.postfx.getCinematicPass();
        cpLive.uniforms.uFxaaMode.value = 2.0;
        g.renderCurrentFrame();
        g.renderCurrentFrame();
        return true;
      })()`);
      if (hasDebug) {
        const dbgPath = await captureScreenshot(session.call, captureDir, `${shot.name}_fxaa_edges_debug.png`);
        saved.push(dbgPath);
        await session.evalJS(`(() => {
          const cp = window.__IRON_BASTION__.postfx.getCinematicPass();
          if (cp?.uniforms?.uFxaaMode) cp.uniforms.uFxaaMode.value = 1.0;
        })()`);
      }
    }
  }

  await session.evalJS('window.__IRON_BASTION__.startLoop()');
  return saved;
}

async function runBenchMatrix(session, opts, serial) {
  const rows = [];
  for (const preset of opts.presets) {
    for (const sc of SCENES) {
      await setupReplayScene(session.call, sc.id);
      for (const mk of opts.modes) {
        const modeSpec = ALL_MODES[mk];
        const applied = await applyPresetAndAaMode(session.evalJS, preset, modeSpec);
        const metrics = await sampleWindow(session.call, opts.sampleMs);
        const batt = serial ? readAndroidBattery(serial) : {};
        rows.push({
          gpuProfile: applied.gpuProfile,
          preset,
          scene: sc.id,
          mode: modeSpec.label,
          effMsaa: applied.effectiveMsaa,
          res: applied.res,
          rtCount: applied.rtCount,
          ...metrics,
          ...batt,
        });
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
        'bench-aa-gpu',
        VIEWPORT,
        { gpu: 'vulkan', headless: true }
      );
    }

    await waitForGame(session.evalJS);
    const rows = await runBenchMatrix(session, opts, serial);
    console.table(rows);
    let captures = [];
    if (opts.captureDir) {
      captures = await captureFrozenVisuals(session, opts.captureDir, opts.modes);
      console.log('Saved captures:', captures);
    }
    if (opts.out) {
      fs.mkdirSync(path.dirname(opts.out), { recursive: true });
      fs.writeFileSync(opts.out, JSON.stringify({ rows, captures, errors: session.errors }, null, 2));
    }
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
