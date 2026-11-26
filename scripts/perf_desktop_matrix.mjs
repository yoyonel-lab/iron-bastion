#!/usr/bin/env node
/**
 * Standardized Workstation Desktop Vulkan Matrix Profiler (schemaVersion "1.0.0").
 *
 * Runs the exact same 5 presets x 6 human replay cuts (`getBenchmarkStages()`) as `task perf:matrix`
 * on real local Chromium WebGL2 Vulkan hardware (no mock) and emits canonical `profile.v1.json`,
 * `matrix_flat.csv`, `summary.md`, `scenario.resolved.json`, and `traces/final.trace.json`
 * directly ingestible into `benchmarks/` + `docs/data/benchmarks-history.json`.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, sleep } from './lib/cdp.mjs';

const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };
const PRESET_ORDER = ['MOBILE', 'PERFORMANCE', 'BALANCED', 'HIGH', 'ULTRA'];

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

async function startServeSh(port) {
  const proc = spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { stdio: 'ignore' });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/index.html`)).ok) return proc;
    } catch {
      // retry
    }
    await sleep(100);
  }
  proc.kill();
  throw new Error(`serve.sh failed on port ${port}`);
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
    await sleep(durationMs);
    const done = new Promise((r) => {
      doneResolve = r;
    });
    await call('Tracing.end');
    await done;
  } finally {
    ws.removeEventListener('message', onMsg);
  }
  fs.mkdirSync(path.dirname(rawTracePath), { recursive: true });
  fs.writeFileSync(rawTracePath, JSON.stringify({ metadata: traceMeta, traceEvents: chunks }));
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
      samples.push({
        dt,
        sim: ls.lastSimCpuMs,
        prep: ls.lastPrepCpuMs,
        sub: ls.lastSubCpuMs,
        gScene: gpu.scene,
        gBloom: gpu.bloom,
        gGrade: gpu.grade,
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
    const numSeries = (k) => samples.map((s) => s[k]).filter((v) => typeof v === 'number');
    const rAvg = (k, d = 2) => {
      const a = numSeries(k);
      return a.length ? Number(avg(a).toFixed(d)) : null;
    };
    const rMax = (k, d = 2) => {
      const a = numSeries(k);
      return a.length ? Number(maxOf(a).toFixed(d)) : null;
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
        },
        gpu: {
          sceneAvgMs: rAvg('gScene'),
          bloomAvgMs: rAvg('gBloom'),
          gradeAvgMs: rAvg('gGrade'),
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

function buildFlatRows(runs) {
  const rows = [];
  for (const r of runs) {
    for (const s of r.stages) {
      rows.push({
        preset: r.preset,
        stageId: s.id,
        stageLabel: s.label,
        frames: s.frames,
        durationMs: s.durationMs,
        fpsAvg: s.fpsAvg,
        fps1Low: s.fps1Low,
        fps5Low: s.fps5Low,
        frameAvgMs: s.frameAvgMs,
        frameP95Ms: s.frameP95Ms,
        frameP99Ms: s.frameP99Ms,
        frameMaxMs: s.frameMaxMs,
        jankGt16_7ms: s.jankGt16_7ms,
        jankGt33_3ms: s.jankGt33_3ms,
        jankGt50ms: s.jankGt50ms,
        internalRes: s.graphics.internalRes,
        resScale: s.graphics.resScale,
        msaa: s.graphics.msaa,
        cpuSimAvgMs: s.cpu.simAvgMs,
        cpuPrepAvgMs: s.cpu.prepAvgMs,
        cpuSubAvgMs: s.cpu.subAvgMs,
        gpuSceneAvgMs: s.gpu.sceneAvgMs,
        gpuBloomAvgMs: s.gpu.bloomAvgMs,
        gpuGradeAvgMs: s.gpu.gradeAvgMs,
        callsAvg: s.graphics.callsAvg,
        trisAvg: s.graphics.trisAvg,
        geometries: s.graphics.geometries,
        textures: s.graphics.textures,
        programs: s.graphics.programs,
        audioState: s.audio?.state ?? null,
        audioSampleRate: s.audio?.sampleRate ?? null,
        audioBaseLatencyMs: s.audio?.baseLatencyMs ?? null,
        audioOutputLatencyMs: s.audio?.outputLatencyMs ?? null,
        audioLatencyMs: s.audio?.latencyMs ?? null,
        audioVoicesMax: s.audio?.voicesMaxSeen ?? null,
        audioPeakTotal: s.audio?.peakVoicesTotal ?? null,
        audioDropped: s.audio?.droppedVoicesTotal ?? null,
        blinkScriptMs: s.blinkDelta?.scriptMs ?? null,
        blinkTaskMs: s.blinkDelta?.taskMs ?? null,
        blinkLayoutCount: s.blinkDelta?.layoutCount ?? null,
        blinkRecalcStyleCount: s.blinkDelta?.recalcStyleCount ?? null,
        jsHeapUsedMB: s.blinkDelta?.jsHeapUsedMB ?? null,
        domNodes: s.blinkDelta?.domNodes ?? null,
      });
    }
  }
  return rows;
}

function toCsv(rows) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}

function buildSummaryMd(report) {
  const lines = [
    `# Desktop Vulkan Matrix Benchmark — ${report.runId}`,
    '',
    `- **Device**: ${report.device.marketName} (\`${report.device.model}\`, \`${report.device.soc}\`)`,
    `- **GPU**: \`${report.runs[0]?.envProbe?.glRenderer || 'unknown'}\``,
    `- **Git**: \`${report.git.commit || '-'}\` (\`${report.git.branch || '-'}\`)`,
    '',
    '| Preset | Stage | FPS (1%L) | Frame ms | Res | CPU S/P/Sub | GPU Sc/Bl/Gr | Calls / Tris | Heap |',
    '| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
  ];
  for (const r of report.flatRows) {
    lines.push(
      `| **${r.preset}** | \`${r.stageId}\` | ${r.fpsAvg} (${r.fps1Low}) | ${r.frameAvgMs} | ${r.internalRes} | ${r.cpuSimAvgMs}/${r.cpuPrepAvgMs}/${r.cpuSubAvgMs} | ${r.gpuSceneAvgMs ?? '-'}/${r.gpuBloomAvgMs ?? '-'}/${r.gpuGradeAvgMs ?? '-'} | ${r.callsAvg} / ${r.trisAvg} | ${r.jsHeapUsedMB ?? '-'} MB |`
    );
  }
  return lines.join('\n') + '\n';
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
}) {
  const url = `http://127.0.0.1:${port}/index.html?noattract=1`;
  const session = await openSession(url, `DESKTOP_MATRIX_${preset}`, VIEWPORT, {
    gpu: 'vulkan',
    extraFlags: ['--autoplay-policy=no-user-gesture-required'],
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
    await sleep(600);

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
    const stageReports = [];
    let finalTrace = null;

    for (const stage of stages) {
      if (stage.setupJs) await evalAsync(stage.setupJs);
      await sleep(warmupMs);
      const m0 = metricsArrayToMap(await session.call('Performance.getMetrics'));
      const res = await sampleStageInPage(evalAsync, stage, stageMs);
      const m1 = metricsArrayToMap(await session.call('Performance.getMetrics'));
      res.blinkDelta = computePerfMetricsDelta(m0, m1);
      res.trace = null;
      stageReports.push(res);
      console.log(
        `[DESKTOP] [${preset}] '${stage.id}': ${res.fpsAvg} FPS (1%L ${res.fps1Low}), Res ${res.graphics.internalRes}, CPU ${res.cpu.simAvgMs}/${res.cpu.prepAvgMs}/${res.cpu.subAvgMs}ms, GPU ${res.gpu.sceneAvgMs ?? '-'}/${res.gpu.bloomAvgMs ?? '-'}/${res.gpu.gradeAvgMs ?? '-'}ms, Calls ${res.graphics.callsAvg}`
      );
    }

    if (captureFinalTrace && traceMs > 0) {
      await evalAsync(`window.__IRON_BASTION__.toggleProfiler(false)`);
      await sleep(250);
      const relTrace = path.join('traces', 'final.trace.json');
      finalTrace = await captureChromeTrace(
        session.ws,
        session.call,
        traceMs,
        path.join(outDir, relTrace),
        relTrace,
        { device: deviceMeta, preset, stageId: stageReports[stageReports.length - 1]?.id || 'final' }
      );
      if (stageReports.length > 0) stageReports[stageReports.length - 1].trace = finalTrace;
    }

    if (session.errors.length > 0) {
      throw new Error(`Runtime errors during Desktop ${preset}:\n${session.errors.slice(0, 3).join('\n')}`);
    }
    return {
      run: { preset, envProbe, hardware: { before: {}, after: {} }, stages: stageReports },
      finalTrace,
      stages,
    };
  } finally {
    await session.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const stageMs = Number(opts['stage-ms'] || 5000);
  const warmupMs = Number(opts['warmup-ms'] || 800);
  const traceMs = Number(opts['trace-ms'] || 2500);
  const outDir = path.resolve(opts['out-dir'] || '/tmp/iron-bastion-desktop-v1-latest');
  const presets =
    !opts.presets || opts.presets === 'all'
      ? PRESET_ORDER
      : opts.presets
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const srv = await startServeSh(port);
  const deviceMeta = detectDesktopDevice();
  const gitMeta = readGitMetadata();

  try {
    const runs = [];
    let finalTrace = null;
    let resolvedStages = [];
    for (let i = 0; i < presets.length; i++) {
      const res = await runDesktopPreset({
        port,
        preset: presets[i],
        stageMs,
        warmupMs,
        traceMs,
        captureFinalTrace: i === presets.length - 1,
        outDir,
        deviceMeta,
      });
      runs.push(res.run);
      if (res.finalTrace) finalTrace = res.finalTrace;
      resolvedStages = res.stages;
    }

    const timestampUtc = new Date().toISOString();
    const scenarioId = 'iron-bastion-matrix-auto';
    const runId = `${timestampUtc.replace(/[:.]/g, '-')}_${deviceMeta.model}_${scenarioId}`;
    const resolvedScenario = {
      schemaVersion: '1.0.0',
      scenarioId,
      browser: 'google-chrome-vulkan',
      url: `http://127.0.0.1:${port}/index.html`,
      presets,
      stageDurationMs: stageMs,
      warmupMs,
      traceMs,
      traceMode: 'final',
      godMode: false,
      playSelector: '#btn-play',
      stages: resolvedStages,
    };
    const flatRows = buildFlatRows(runs);
    const report = {
      schemaVersion: '1.0.0',
      runId,
      timestampUtc,
      git: gitMeta,
      device: deviceMeta,
      browser: {
        package: 'google-chrome-vulkan',
        engineVersion: 'Chromium WebGL2 Vulkan',
        userAgent: null,
        protocolVersion: '1.3',
      },
      scenario: resolvedScenario,
      hardwareSummary: { before: { sfVsyncHz: 60 }, after: { sfVsyncHz: 60 }, deltas: {} },
      runs,
      flatRows,
      finalTrace,
      artifacts: {
        reportJson: 'profile.v1.json',
        matrixCsv: 'matrix_flat.csv',
        summaryMd: 'summary.md',
        scenarioResolvedJson: 'scenario.resolved.json',
        traceFiles: finalTrace ? [finalTrace.rawTraceRelPath] : [],
        screenshots: [],
      },
    };

    fs.writeFileSync(path.join(outDir, 'profile.v1.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(outDir, 'matrix_flat.csv'), toCsv(flatRows));
    fs.writeFileSync(path.join(outDir, 'summary.md'), buildSummaryMd(report));
    fs.writeFileSync(path.join(outDir, 'scenario.resolved.json'), JSON.stringify(resolvedScenario, null, 2));
    console.log(`\n=== DESKTOP VULKAN MATRIX COMPLETE: ${runId} ===`);
    console.log(`GPU: ${runs[0]?.envProbe?.glRenderer}`);
    console.log(`Output: ${outDir}`);
  } finally {
    srv.kill();
  }
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
