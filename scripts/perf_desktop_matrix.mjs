#!/usr/bin/env node
/**
 * Standardized Workstation Desktop Vulkan Matrix Profiler (schemaVersion "1.0.0").
 *
 * Runs the exact same 5 presets x 6 human replay cuts (`getBenchmarkStages()`) as `task perf:matrix`
 * on real local Chromium WebGL2 Vulkan hardware (no mock) and emits canonical `profile.v1.json`,
 * `matrix_flat.csv`, `summary.md`, `scenario.resolved.json`, and `traces/final.trace.json`
 * directly ingestible into `benchmarks/` + `docs/data/benchmarks-history.json`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getFreePort, openSession, waitForGame, waitFrames, waitUntil, sleep } from './lib/cdp.mjs';
import { startServeSh } from './lib/adb_cdp.mjs';
import {
  MATRIX_CHECKPOINT_SPEC,
  writeFileAtomic,
  createMatrixCheckpointStore,
  computeStageHeadroom,
  compareDesktopProfiles,
} from './lib/matrix_checkpoint.mjs';

const DESKTOP_MATRIX_SPEC = Object.freeze({
  viewport: Object.freeze({ width: 1920, height: 1080, mobile: false, touch: false }),
  presetOrder: Object.freeze(['MOBILE', 'PERFORMANCE', 'BALANCED', 'HIGH', 'ULTRA']),
  defaultStageMs: 5000,
  defaultWarmupMs: 800,
  defaultTraceMs: 2500,
  defaultOutDir: '/tmp/iron-bastion-desktop-v1-latest',
  scenarioId: 'iron-bastion-matrix-auto',
  signalExitCodes: Object.freeze({ SIGINT: 130, SIGTERM: 143 }),
});

const VIEWPORT = DESKTOP_MATRIX_SPEC.viewport;
const PRESET_ORDER = DESKTOP_MATRIX_SPEC.presetOrder;

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) opts[key] = true;
    else {
      opts[key] = next;
      i++;
    }
  }
  return opts;
}

function readGitMetadata() {
  try {
    const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    const branch = execFileSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).trim() || null;
    const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' })
      .split('\n')
      .filter((l) => l.trim().length > 0).length;
    return { isGitRepo: true, commit, branch, dirtyFiles: dirty };
  } catch {
    return { isGitRepo: false, commit: null, branch: null, dirtyFiles: null };
  }
}

function detectDesktopDevice() {
  const cpus = os.cpus();
  const cpuModel = (cpus[0]?.model || 'x86_64 CPU').replace(/\s+/g, ' ').trim();
  const shortCpu = cpuModel
    .replace(/\(R\)|\(TM\)|CPU|@.*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    serial: 'desktop-vulkan',
    transport: 'Local Desktop Vulkan',
    manufacturer: os.platform() === 'linux' ? 'Linux' : os.platform(),
    model: 'Workstation-Vulkan',
    marketName: `Workstation (${shortCpu})`,
    product: `${os.platform()}-${os.arch()}`,
    deviceName: `${os.platform()}-${os.arch()}`,
    androidRelease: `${os.platform()} ${os.release().split('-')[0]}`,
    sdkInt: null,
    soc: shortCpu,
    abi: os.arch(),
    physicalWidthPx: VIEWPORT.width,
    physicalHeightPx: VIEWPORT.height,
    densityDpi: 96,
  };
}

const GPU_EVENT_MAP = {
  'Scheduler::RunTask': 'gpuSchedulerRunTaskMs',
  'CommandBuffer::Flush': 'gpuCommandBufferMs',
  WebGL: 'gpuWebGLMs',
  RendererRasterWorker: 'gpuRasterMs',
};

function accumulateTraceEvent(ev, buckets, totals, catTotals) {
  if (ev.ph !== 'X' || !ev.dur) return;
  const ms = ev.dur / 1000;
  const key = `${ev.cat}:${ev.name}`;
  const prev = totals.get(key) || { ms: 0, count: 0 };
  prev.ms += ms;
  prev.count += 1;
  totals.set(key, prev);

  const cats = String(ev.cat || '').split(',');
  const primary = cats[0] || 'other';
  catTotals.set(primary, (catTotals.get(primary) || 0) + ms);
  if (cats.includes('gpu')) {
    buckets.gpuTotalMs += ms;
    const gpuField = GPU_EVENT_MAP[ev.name];
    if (gpuField) buckets[gpuField] += ms;
  }
  if (cats.includes('devtools.timeline')) {
    buckets.mainThreadTimelineMs += ms;
    if (ev.name === 'FireAnimationFrame') buckets.animationFrameMs += ms;
    if (ev.name === 'FunctionCall') buckets.functionCallMs += ms;
  }
  if (cats.includes('v8.execute')) buckets.v8ExecuteMs += ms;
  if (cats.includes('webaudio')) {
    buckets.webaudioTotalMs += ms;
    if (ev.name === 'AudioDestination::Render') buckets.webaudioRenderMs += ms;
  }
  if (cats.includes('blink')) buckets.blinkMs += ms;
}

function normalizeTraceBuckets(traceChunks) {
  const totals = new Map();
  const catTotals = new Map();
  const buckets = {
    gpuTotalMs: 0,
    gpuSchedulerRunTaskMs: 0,
    gpuCommandBufferMs: 0,
    gpuWebGLMs: 0,
    gpuRasterMs: 0,
    mainThreadTimelineMs: 0,
    animationFrameMs: 0,
    functionCallMs: 0,
    v8ExecuteMs: 0,
    webaudioTotalMs: 0,
    webaudioRenderMs: 0,
    blinkMs: 0,
  };

  for (const ev of traceChunks) accumulateTraceEvent(ev, buckets, totals, catTotals);

  for (const k of Object.keys(buckets)) buckets[k] = Number(buckets[k].toFixed(2));
  const topEvents = [...totals.entries()]
    .sort((a, b) => b[1].ms - a[1].ms)
    .slice(0, 15)
    .map(([name, v]) => ({
      name,
      totalMs: Number(v.ms.toFixed(2)),
      count: v.count,
      avgMs: Number((v.ms / v.count).toFixed(3)),
    }));
  const categoriesMs = Object.fromEntries(
    [...catTotals.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, Number(v.toFixed(2))])
  );
  return { bucketsMs: buckets, categoriesMs, topEvents };
}

async function captureChromeTrace(ws, call, durationMs, rawTracePath, rawTraceRelPath, traceMeta) {
  const chunks = [];
  let doneResolve = null;
  const onMsg = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Tracing.dataCollected' && msg.params?.value) chunks.push(...msg.params.value);
    else if (msg.method === 'Tracing.tracingComplete' && doneResolve) {
      doneResolve();
      doneResolve = null;
    }
  };
  ws.addEventListener('message', onMsg);
  try {
    await call('Tracing.start', {
      categories: 'devtools.timeline,v8.execute,webaudio,gpu',
      transferMode: 'ReportEvents',
    });
    // sleep-allow: bench-window
    await sleep(durationMs);
    const done = new Promise((r) => {
      doneResolve = r;
    });
    await call('Tracing.end');
    await done;
  } finally {
    ws.removeEventListener('message', onMsg);
  }
  writeFileAtomic(rawTracePath, JSON.stringify({ metadata: traceMeta, traceEvents: chunks }));
  const { bucketsMs, categoriesMs, topEvents } = normalizeTraceBuckets(chunks);
  return {
    durationMs,
    totalEvents: chunks.length,
    rawTraceRelPath,
    bucketsMs,
    categoriesMs,
    topEvents,
  };
}

function metricsArrayToMap(res) {
  const map = {};
  for (const m of res?.metrics || []) map[m.name] = m.value;
  return map;
}

function computePerfMetricsDelta(m0, m1) {
  const dSec = (k) =>
    m1[k] !== undefined && m0[k] !== undefined ? Number(((m1[k] - m0[k]) * 1000).toFixed(2)) : null;
  const dCnt = (k) => (m1[k] !== undefined && m0[k] !== undefined ? Math.round(m1[k] - m0[k]) : null);
  return {
    scriptMs: dSec('ScriptDuration'),
    taskMs: dSec('TaskDuration'),
    layoutMs: dSec('LayoutDuration'),
    recalcStyleMs: dSec('RecalcStyleDuration'),
    layoutCount: dCnt('LayoutCount'),
    recalcStyleCount: dCnt('RecalcStyleCount'),
    jsHeapUsedMB: m1.JSHeapUsedSize ? Number((m1.JSHeapUsedSize / (1024 * 1024)).toFixed(2)) : null,
    jsHeapTotalMB: m1.JSHeapTotalSize ? Number((m1.JSHeapTotalSize / (1024 * 1024)).toFixed(2)) : null,
    domNodes: m1.Nodes ? Math.round(m1.Nodes) : null,
  };
}

async function sampleStageInPage(evalJS, stage, durationMs) {
  return evalJS(`new Promise((resolve) => {
    const g = window.__IRON_BASTION__;
    const samples = [];
    let last = performance.now();
    const endAt = last + ${durationMs};

    function tick(now) {
      const dt = now - last;
      last = now;
      const ls = g.getLoopStats();
      const gpu = g.postfx.gpuTimesMs;
      const aud = g.sound.getStats ? g.sound.getStats() : null;
      const arena = g.arenas?.getStats ? g.arenas.getStats() : null;
      const info = g.renderer.info;
      const gTot = Number.isFinite(gpu.scene)
        ? (Number.isFinite(gpu.offscreen) ? gpu.offscreen : 0) +
          gpu.scene +
          (Number.isFinite(gpu.bloom) ? gpu.bloom : 0) +
          (Number.isFinite(gpu.grade) ? gpu.grade : 0)
        : null;
      const cpuTot = (ls.lastSimCpuMs || 0) + (ls.lastPrepCpuMs || 0) + (ls.lastSubCpuMs || 0);
      samples.push({
        dt,
        sim: ls.lastSimCpuMs,
        prep: ls.lastPrepCpuMs,
        sub: ls.lastSubCpuMs,
        work: ls.lastWorkCpuMs,
        cpuTot,
        gOff: gpu.offscreen,
        gScene: gpu.scene,
        gBloom: gpu.bloom,
        gGrade: gpu.grade,
        gTot,
        calls: info.render.calls,
        tris: info.render.triangles,
        proj: arena ? arena.projActive : null,
        enemy: arena ? arena.enemyActive : null,
        fb: arena ? arena.fbActive : null,
        audVoices: aud ? aud.activeVoices : null,
        audDuck: aud ? (aud.duckActive ? 1 : 0) : null,
      });
      if (now < endAt) requestAnimationFrame(tick);
      else finish();
    }

    const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    const maxOf = (a) => (a.length ? Math.max(...a) : null);
    const pct = (s, p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
    const numSeries = (k) => samples.map((s) => s[k]).filter((v) => Number.isFinite(v));
    const rAvg = (k, d = 2) => {
      const a = numSeries(k);
      return a.length ? Number(avg(a).toFixed(d)) : null;
    };
    const rMax = (k, d = 2) => {
      const a = numSeries(k);
      return a.length ? Number(maxOf(a).toFixed(d)) : null;
    };
    const rPct = (k, p, d = 2) => {
      const a = numSeries(k).sort((x, y) => x - y);
      return a.length ? Number(pct(a, p).toFixed(d)) : null;
    };

    function finish() {
      const dts = samples.map((s) => s.dt);
      const sorted = [...dts].sort((a, b) => a - b);
      const avgDt = avg(dts) || 16.67;
      const p95 = pct(sorted, 0.95) || avgDt;
      const p99 = pct(sorted, 0.99) || avgDt;
      const maxDt = sorted[sorted.length - 1] || avgDt;
      const size = g.postfx.getInternalSize();
      const audEnd = g.sound.getStats ? g.sound.getStats() : null;
      const ctx = g.sound.ctx || null;
      const infoEnd = g.renderer.info;
      resolve({
        id: ${JSON.stringify(stage.id)},
        label: ${JSON.stringify(stage.label)},
        frames: samples.length,
        durationMs: Number(dts.reduce((a, b) => a + b, 0).toFixed(1)),
        fpsAvg: Number((1000 / avgDt).toFixed(1)),
        fps1Low: Number((1000 / p99).toFixed(1)),
        fps5Low: Number((1000 / p95).toFixed(1)),
        frameAvgMs: Number(avgDt.toFixed(2)),
        frameP95Ms: Number(p95.toFixed(2)),
        frameP99Ms: Number(p99.toFixed(2)),
        frameMaxMs: Number(maxDt.toFixed(2)),
        jankGt16_7ms: dts.filter((v) => v > 16.7).length,
        jankGt33_3ms: dts.filter((v) => v > 33.3).length,
        jankGt50ms: dts.filter((v) => v > 50.0).length,
        cpu: {
          simAvgMs: rAvg('sim'),
          simMaxMs: rMax('sim'),
          prepAvgMs: rAvg('prep'),
          prepMaxMs: rMax('prep'),
          subAvgMs: rAvg('sub'),
          subMaxMs: rMax('sub'),
          totalAvgMs: rAvg('cpuTot'),
          totalP50Ms: rPct('cpuTot', 0.5),
          totalP95Ms: rPct('cpuTot', 0.95),
          rafWorkP50Ms: rPct('work', 0.5),
          rafWorkP95Ms: rPct('work', 0.95),
        },
        gpu: {
          offscreenAvgMs: rAvg('gOff'),
          offscreenP50Ms: rPct('gOff', 0.5),
          offscreenP95Ms: rPct('gOff', 0.95),
          sceneAvgMs: rAvg('gScene'),
          sceneP50Ms: rPct('gScene', 0.5),
          sceneP95Ms: rPct('gScene', 0.95),
          bloomAvgMs: rAvg('gBloom'),
          gradeAvgMs: rAvg('gGrade'),
          totalAvgMs: rAvg('gTot'),
          totalP50Ms: rPct('gTot', 0.5),
          totalP95Ms: rPct('gTot', 0.95),
        },
        graphics: {
          internalRes: size.width + 'x' + size.height,
          internalWidthPx: size.width,
          internalHeightPx: size.height,
          resScale: g.settings.resScale,
          dprCap: g.settings.dprCap,
          msaa: g.settings.msaa,
          pomMode: g.settings.pomMode,
          bloomDiv: g.settings.bloomDiv,
          preset: g.settings.preset,
          callsAvg: rAvg('calls', 0),
          callsMax: rMax('calls', 0),
          trisAvg: rAvg('tris', 0),
          trisMax: rMax('tris', 0),
          geometries: infoEnd.memory.geometries,
          textures: infoEnd.memory.textures,
          programs: infoEnd.programs ? infoEnd.programs.length : null,
        },
        arenas: {
          projAvg: rAvg('proj', 1),
          projMax: rMax('proj', 0),
          enemyAvg: rAvg('enemy', 1),
          enemyMax: rMax('enemy', 0),
          fbAvg: rAvg('fb', 1),
          fbMax: rMax('fb', 0),
        },
        audio: audEnd
          ? {
              state: audEnd.state,
              sampleRate: audEnd.sampleRate,
              baseLatencyMs: ctx ? Number(((ctx.baseLatency || 0) * 1000).toFixed(1)) : null,
              outputLatencyMs: ctx ? Number(((ctx.outputLatency || 0) * 1000).toFixed(1)) : null,
              latencyMs: audEnd.latencyMs,
              voicesAvg: rAvg('audVoices', 1),
              voicesMaxSeen: rMax('audVoices', 0),
              peakVoicesTotal: audEnd.peakVoices,
              maxVoicesCap: audEnd.maxVoices,
              droppedVoicesTotal: audEnd.droppedVoices,
              duckPct: rAvg('audDuck', 3) !== null ? Number((rAvg('audDuck', 3) * 100).toFixed(1)) : null,
            }
          : null,
        stateSnapshot: {
          level: g.state.level,
          phase: g.state.phase,
          shield: g.state.shield,
          invulnTimer: g.state.invulnTimer,
          ended: g.state.ended,
          score: g.state.score,
        },
      });
    }
    requestAnimationFrame(tick);
  })`);
}

async function runDesktopPreset({
  port,
  preset,
  stageMs,
  warmupMs,
  traceMs,
  captureFinalTrace,
  outDir,
  deviceMeta,
  store,
  resume,
  uncapped = false,
  shouldStop,
}) {
  const url = `http://127.0.0.1:${port}/index.html?noattract=1`;
  const extraFlags = ['--autoplay-policy=no-user-gesture-required'];
  if (uncapped) extraFlags.push('--disable-frame-rate-limit', '--disable-gpu-vsync');
  const session = await openSession(url, `DESKTOP_MATRIX_${preset}`, VIEWPORT, {
    gpu: 'vulkan',
    extraFlags,
  });
  const evalAsync = async (expression) => {
    const res = await session.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) {
      throw new Error(
        `Desktop evalJS error: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`
      );
    }
    return res?.result?.value;
  };
  try {
    await session.call('Performance.enable');
    await waitForGame(session.evalJS);
    await evalAsync(`(() => {
      const g = window.__IRON_BASTION__;
      const btn = document.querySelector('.preset-btn[data-preset="${preset}"]');
      if (btn) btn.click();
      else { g.settings.preset = '${preset}'; g.applySettings(true); }
      document.getElementById('btn-play')?.click();
      g.toggleProfiler(true);
      g.sound.init();
    })()`);
    await waitUntil(session.evalJS, 'window.__IRON_BASTION__?.getFsmState?.() !== "TITLE"', {
      label: `Desktop ${preset} mission active`,
    });
    await waitFrames(session.call, 3);

    const envProbe = await evalAsync(`(() => {
      const g = window.__IRON_BASTION__;
      const gl = g.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        preset: g.settings.preset,
        glRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        dpr: window.devicePixelRatio,
        inner: window.innerWidth + 'x' + window.innerHeight,
        timerExt: Boolean(gl.getExtension('EXT_disjoint_timer_query_webgl2')),
      };
    })()`);

    const stages = await evalAsync(`window.__IRON_BASTION__.getBenchmarkStages()`);
    let lastStageId = 'final';

    for (const stage of stages) {
      if (shouldStop()) break;
      lastStageId = stage.id;
      if (resume && store.hasCompletedStage(preset, stage.id)) {
        console.log(`[DESKTOP] [${preset}] '${stage.id}': RESUMED from checkpoint`);
        continue;
      }
      if (stage.setupJs) await evalAsync(stage.setupJs);
      // sleep-allow: bench-window
      await sleep(warmupMs);
      if (shouldStop()) break;
      const m0 = metricsArrayToMap(await session.call('Performance.getMetrics'));
      const res = await sampleStageInPage(evalAsync, stage, stageMs);
      const m1 = metricsArrayToMap(await session.call('Performance.getMetrics'));
      res.blinkDelta = computePerfMetricsDelta(m0, m1);
      res.headroom = computeStageHeadroom(res.cpu, res.gpu, { uncapped });
      res.trace = null;
      store.recordStage({ preset, envProbe, stageReport: res, stagesList: stages });
      console.log(
        `[DESKTOP] [${preset}] '${stage.id}': ${res.fpsAvg} FPS (1%L ${res.fps1Low}), Res ${res.graphics.internalRes}, CPU ${res.cpu.simAvgMs}/${res.cpu.prepAvgMs}/${res.cpu.subAvgMs}ms (tot p50 ${res.cpu.totalP50Ms ?? '-'}ms), GPU Off/Sc/Tot p50 ${res.gpu.offscreenP50Ms ?? '-'}/${res.gpu.sceneP50Ms ?? '-'}/${res.gpu.totalP50Ms ?? '-'}ms, Headroom60 ${res.headroom.headroom60Ms ?? '-'}ms, Est ${res.headroom.uncappedFpsEst ?? '-'} FPS, Calls ${res.graphics.callsAvg}`
      );
    }

    if (!shouldStop() && captureFinalTrace && traceMs > 0) {
      await evalAsync(`window.__IRON_BASTION__.toggleProfiler(false)`);
      await waitFrames(session.call, 3);
      const relTrace = path.join('traces', 'final.trace.json');
      const finalTrace = await captureChromeTrace(
        session.ws,
        session.call,
        traceMs,
        path.join(outDir, relTrace),
        relTrace,
        { device: deviceMeta, preset, stageId: lastStageId }
      );
      store.recordFinalTrace(preset, finalTrace);
    }

    if (session.errors.length > 0) {
      throw new Error(`Runtime errors during Desktop ${preset}:\n${session.errors.slice(0, 3).join('\n')}`);
    }
  } finally {
    await session.close();
  }
}

function findComparePair(argv) {
  const idx = argv.indexOf('--compare');
  if (idx < 0) return null;
  const basePath = argv[idx + 1];
  const candPath = argv[idx + 2];
  if (!basePath || !candPath || basePath.startsWith('--') || candPath.startsWith('--')) {
    throw new Error('Usage: perf_desktop_matrix.mjs --compare <baseJson> <candJson> [--regression-pct <n>]');
  }
  const regIdx = argv.indexOf('--regression-pct');
  const regressionPct = regIdx >= 0 ? Number(argv[regIdx + 1]) : 3;
  if (!Number.isFinite(regressionPct) || regressionPct < 0) {
    throw new Error(`Invalid --regression-pct value: ${argv[regIdx + 1]} (expected finite number >= 0)`);
  }
  const failOnRegression = argv.includes('--fail-on-regression');
  return { basePath, candPath, regressionPct, failOnRegression };
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const comparePair = findComparePair(rawArgs);
  if (comparePair) {
    const baseReport = JSON.parse(fs.readFileSync(path.resolve(comparePair.basePath), 'utf8'));
    const candReport = JSON.parse(fs.readFileSync(path.resolve(comparePair.candPath), 'utf8'));
    const { rows, summaryMd } = compareDesktopProfiles(baseReport, candReport, {
      regressionPct: comparePair.regressionPct,
    });
    process.stdout.write(summaryMd);
    if (rows.length === 0) {
      console.error('[DESKTOP] --compare found 0 overlapping (preset, stageId) rows.');
      process.exitCode = 1;
    } else if (comparePair.failOnRegression && rows.some((r) => r.verdict === 'Régression (-)')) {
      process.exitCode = 2;
    }
    return;
  }
  const opts = parseArgs(rawArgs);
  const stageMs = Number(opts['stage-ms'] ?? DESKTOP_MATRIX_SPEC.defaultStageMs);
  const warmupMs = Number(opts['warmup-ms'] ?? DESKTOP_MATRIX_SPEC.defaultWarmupMs);
  const traceMs = Number(opts['trace-ms'] ?? DESKTOP_MATRIX_SPEC.defaultTraceMs);
  const resume = Boolean(opts.resume);
  const uncapped = Boolean(opts.uncapped);
  const outDir = path.resolve(opts['out-dir'] || DESKTOP_MATRIX_SPEC.defaultOutDir);
  const presets =
    !opts.presets || opts.presets === 'all'
      ? [...PRESET_ORDER]
      : opts.presets
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const srv = await startServeSh(port);
  const deviceMeta = detectDesktopDevice();
  const gitMeta = readGitMetadata();
  const timestampUtc = new Date().toISOString();
  const runId = `${timestampUtc.replace(/[:.]/g, '-')}_${deviceMeta.model}_${DESKTOP_MATRIX_SPEC.scenarioId}`;

  const store = createMatrixCheckpointStore({
    outDir,
    runId,
    timestampUtc,
    presets,
    scenarioMeta: {
      scenarioId: DESKTOP_MATRIX_SPEC.scenarioId,
      browser: 'google-chrome-vulkan',
      url: `http://127.0.0.1:${port}/index.html`,
      stageDurationMs: stageMs,
      warmupMs,
      traceMs,
      traceMode: 'final',
      godMode: false,
      uncapped,
      playSelector: '#btn-play',
    },
    gitMeta,
    deviceMeta,
    resume,
  });

  if (resume && store.resumedStages > 0) {
    console.log(
      `[DESKTOP] Resuming run ${store.runId} (${store.resumedStages} stage(s) restored from checkpoints)`
    );
  }

  let interruptedSignal = null;
  const onSignal = (sig) => {
    if (interruptedSignal) return;
    interruptedSignal = sig;
    store.finalize(MATRIX_CHECKPOINT_SPEC.statusInterrupted, { signal: sig });
    console.warn(`\n[DESKTOP] Caught ${sig} — incremental checkpoint flushed to ${outDir}`);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    for (let i = 0; i < presets.length; i++) {
      if (interruptedSignal) break;
      await runDesktopPreset({
        port,
        preset: presets[i],
        stageMs,
        warmupMs,
        traceMs,
        captureFinalTrace: i === presets.length - 1,
        outDir,
        deviceMeta,
        store,
        resume,
        uncapped,
        shouldStop: () => Boolean(interruptedSignal),
      });
    }

    if (interruptedSignal) {
      const report = store.finalize(MATRIX_CHECKPOINT_SPEC.statusInterrupted, { signal: interruptedSignal });
      console.warn(
        `[DESKTOP] Matrix interrupted (${interruptedSignal}): ${report.progress.completedStages} stage(s) preserved in ${outDir}`
      );
      process.exitCode = DESKTOP_MATRIX_SPEC.signalExitCodes[interruptedSignal] || 130;
      return;
    }

    const report = store.finalize(MATRIX_CHECKPOINT_SPEC.statusComplete);
    console.log(`\n=== DESKTOP VULKAN MATRIX COMPLETE: ${report.runId} ===`);
    console.log(`GPU: ${report.runs[0]?.envProbe?.glRenderer}`);
    console.log(`Output: ${outDir}`);
  } catch (err) {
    store.finalize(MATRIX_CHECKPOINT_SPEC.statusFailed, { error: err?.message || String(err) });
    throw err;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    srv.kill();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err?.stack || String(err));
    process.exit(1);
  });
}
