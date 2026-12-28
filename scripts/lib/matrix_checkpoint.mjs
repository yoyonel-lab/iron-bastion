/**
 * Incremental & atomic checkpoint persistence for `scripts/perf_desktop_matrix.mjs` (`M8`).
 * Persists every completed stage and preset atomically (`tmp + rename`) so interruptions
 * (`SIGINT`/`SIGTERM`/crash) preserve 100% of completed measurements and support `--resume`.
 */
import fs from 'node:fs';
import path from 'node:path';

export const MATRIX_CHECKPOINT_SPEC = Object.freeze({
  schemaVersion: '1.0.0',
  checkpointsDir: 'checkpoints',
  stateFile: 'state.json',
  reportFile: 'profile.v1.json',
  csvFile: 'matrix_flat.csv',
  summaryFile: 'summary.md',
  scenarioFile: 'scenario.resolved.json',
  statusInProgress: 'in_progress',
  statusInterrupted: 'interrupted',
  statusFailed: 'failed',
  statusComplete: 'complete',
  defaultVsyncHz: 60,
});

let tmpSeq = 0;

/** Writes a file atomically via sibling temp file + `fs.renameSync` (zero partial/corrupt files). */
export function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${++tmpSeq}`;
  fs.writeFileSync(tmpPath, content);
  fs.renameSync(tmpPath, filePath);
}

const toFinite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const maxFinitePair = (a, b) => {
  if (a !== null && b !== null) return +Math.max(a, b).toFixed(2);
  if (a !== null) return +a.toFixed(2);
  if (b !== null) return +b.toFixed(2);
  return null;
};

/** Computes VSync-independent bottleneck & 60/120 Hz headroom metrics for a stage sample. */
export function computeStageHeadroom(cpu, gpu, { uncapped = false } = {}) {
  const gpuTotalP50 = toFinite(gpu?.totalP50Ms) ?? toFinite(gpu?.totalAvgMs);
  const gpuTotalP95 = toFinite(gpu?.totalP95Ms) ?? gpuTotalP50;
  const cpuTotalP50 = toFinite(cpu?.totalP50Ms) ?? toFinite(cpu?.totalAvgMs);
  const cpuTotalP95 = toFinite(cpu?.totalP95Ms) ?? cpuTotalP50;
  const bottleneckP50Ms = maxFinitePair(cpuTotalP50, gpuTotalP50);
  const bottleneckP95Ms = maxFinitePair(cpuTotalP95, gpuTotalP95);
  const bottleneckUnit =
    gpuTotalP50 !== null && (cpuTotalP50 === null || gpuTotalP50 >= cpuTotalP50)
      ? 'GPU'
      : cpuTotalP50 !== null
        ? 'CPU'
        : null;
  const headroom60Ms = bottleneckP50Ms !== null ? +(16.67 - bottleneckP50Ms).toFixed(2) : null;
  const budget60Pct = bottleneckP50Ms !== null ? +((bottleneckP50Ms / 16.67) * 100).toFixed(1) : null;
  const budget120Pct = bottleneckP50Ms !== null ? +((bottleneckP50Ms / 8.33) * 100).toFixed(1) : null;
  const uncappedFpsEst =
    bottleneckP50Ms !== null && bottleneckP50Ms > 0 ? +(1000 / bottleneckP50Ms).toFixed(1) : null;
  return {
    bottleneckP50Ms,
    bottleneckP95Ms,
    bottleneckUnit,
    headroom60Ms,
    budget60Pct,
    budget120Pct,
    uncappedFpsEst,
    vsyncUncapped: Boolean(uncapped),
  };
}

const COMPARE_METRICS = Object.freeze([
  Object.freeze({ field: 'gpuTotalP50Ms', label: 'GPU Total p50', dir: '↓', unit: 'ms', noiseFloor: 0.15 }),
  Object.freeze({
    field: 'gpuOffscreenP50Ms',
    label: 'GPU Offscreen p50',
    dir: '↓',
    unit: 'ms',
    noiseFloor: 0.15,
  }),
  Object.freeze({ field: 'gpuSceneP50Ms', label: 'GPU Scene p50', dir: '↓', unit: 'ms', noiseFloor: 0.15 }),
  Object.freeze({ field: 'cpuTotalP50Ms', label: 'CPU Total p50', dir: '↓', unit: 'ms', noiseFloor: 0.15 }),
  Object.freeze({ field: 'bottleneckP50Ms', label: 'Bottleneck p50', dir: '↓', unit: 'ms', noiseFloor: 0.15 }),
  Object.freeze({ field: 'headroom60Ms', label: 'Headroom 60Hz', dir: '↑', unit: 'ms', noiseFloor: 0.15 }),
  Object.freeze({ field: 'uncappedFpsEst', label: 'Est. Uncapped FPS', dir: '↑', unit: 'FPS', noiseFloor: 0 }),
  Object.freeze({ field: 'fpsAvg', label: 'FPS Avg', dir: '↑', unit: 'FPS', noiseFloor: 0 }),
]);

function evalMetricDelta(baseRaw, candRaw, spec, regressionPct) {
  const base = toFinite(baseRaw);
  const cand = toFinite(candRaw);
  if (base === null || cand === null) {
    return { base, cand, delta: null, deltaPct: null, verdict: 'N/A' };
  }
  const delta = +(cand - base).toFixed(2);
  const deltaPct = Math.abs(base) > 1e-6 ? +((delta / Math.abs(base)) * 100).toFixed(1) : null;
  const belowNoise = Math.abs(delta) < spec.noiseFloor;
  const belowPct = deltaPct !== null && Math.abs(deltaPct) < regressionPct;
  if (belowNoise || belowPct) {
    return { base, cand, delta, deltaPct, verdict: 'Neutre (=)' };
  }
  const improved = spec.dir === '↓' ? delta < 0 : delta > 0;
  return { base, cand, delta, deltaPct, verdict: improved ? 'Progression (+)' : 'Régression (-)' };
}

const fmtCompareVal = (v, u) => (v === null ? '-' : `${v}${u === 'ms' ? ' ms' : ''}`);
const signed = (v) => `${v > 0 ? '+' : ''}${v}`;
const fmtCompareDelta = (r) =>
  r.delta === null ? '-' : `${signed(r.delta)}${r.deltaPct !== null ? ` (${signed(r.deltaPct)}%)` : ''}`;

function resolveCompareMetric(row, field) {
  const direct = toFinite(row?.[field]);
  if (direct !== null) return { val: direct, legacy: false };
  if (field === 'cpuTotalP50Ms') {
    const s = toFinite(row?.cpuSimAvgMs);
    const p = toFinite(row?.cpuPrepAvgMs);
    const u = toFinite(row?.cpuSubAvgMs);
    if (s !== null && p !== null && u !== null) return { val: +(s + p + u).toFixed(2), legacy: true };
  }
  if (field === 'gpuSceneP50Ms') {
    const sc = toFinite(row?.gpuSceneAvgMs);
    if (sc !== null) return { val: sc, legacy: true };
  }
  if (field === 'gpuTotalP50Ms') {
    const sc = toFinite(row?.gpuSceneAvgMs);
    if (sc !== null) {
      const bl = toFinite(row?.gpuBloomAvgMs) ?? 0;
      const gr = toFinite(row?.gpuGradeAvgMs) ?? 0;
      return { val: +(sc + bl + gr).toFixed(2), legacy: true };
    }
  }
  return { val: null, legacy: false };
}

const isReportUncapped = (rep) => Boolean(rep?.scenario?.uncapped || rep?.hardwareSummary?.after?.sfVsyncHz === 0);

function buildCompareRows(baseRows, candRows, { modeMismatch, regressionPct }) {
  const baseMap = new Map(baseRows.map((r) => [`${r.preset}::${r.stageId}`, r]));
  const rows = [];
  let legacyFallbackUsed = false;
  for (const c of candRows) {
    const b = baseMap.get(`${c.preset}::${c.stageId}`);
    if (!b) continue;
    for (const spec of COMPARE_METRICS) {
      const br = resolveCompareMetric(b, spec.field);
      const cr = resolveCompareMetric(c, spec.field);
      const isLegacy = br.legacy || cr.legacy;
      if (isLegacy) legacyFallbackUsed = true;
      const ev =
        modeMismatch && spec.field === 'fpsAvg'
          ? { base: br.val, cand: cr.val, delta: null, deltaPct: null, verdict: 'N/A (mode mismatch)' }
          : evalMetricDelta(br.val, cr.val, spec, regressionPct);
      rows.push({
        preset: c.preset,
        stageId: c.stageId,
        metric: spec.field,
        label: isLegacy ? `${spec.label} (legacy avg)` : spec.label,
        dir: spec.dir,
        unit: spec.unit,
        ...ev,
      });
    }
  }
  return { rows, legacyFallbackUsed };
}

function buildCompareWarnings({ modeMismatch, baseUncapped, candUncapped, legacyFallbackUsed }) {
  const warnings = [];
  if (modeMismatch) {
    warnings.push(
      `> [!WARNING] **MODE MISMATCH**: Base=${baseUncapped ? 'UNCAPPED' : 'VSync 60 Hz'} vs Cand=${candUncapped ? 'UNCAPPED' : 'VSync 60 Hz'} — \`fpsAvg\` verdict disabled; compare same-mode runs.`
    );
  }
  if (legacyFallbackUsed) {
    warnings.push(
      `> [!NOTE] **Legacy baseline detected**: missing \`p50\` metrics fell back to legacy \`avg\` (\`cpuSim+Prep+Sub\`, \`gpuScene/Bloom/Grade\`). Re-run baseline post-PR for exact \`p50\`/\`headroom\`.`
    );
  }
  return warnings;
}

/** Compares two desktop matrix reports row-by-row on `(preset, stageId)` with explicit A/B verdicts. */
export function compareDesktopProfiles(baseReport, candReport, { regressionPct = 3 } = {}) {
  if (!Number.isFinite(regressionPct) || regressionPct < 0) {
    throw new Error(`Invalid regressionPct: ${regressionPct} (expected finite number >= 0)`);
  }
  const baseUncapped = isReportUncapped(baseReport);
  const candUncapped = isReportUncapped(candReport);
  const modeMismatch = baseUncapped !== candUncapped;
  const baseRows = Array.isArray(baseReport?.flatRows) ? baseReport.flatRows : [];
  const candRows = Array.isArray(candReport?.flatRows) ? candReport.flatRows : [];
  const { rows, legacyFallbackUsed } = buildCompareRows(baseRows, candRows, { modeMismatch, regressionPct });
  const warnings = buildCompareWarnings({ modeMismatch, baseUncapped, candUncapped, legacyFallbackUsed });
  const lines = [
    `# Desktop Vulkan A/B Comparison`,
    '',
    `- **Base**: \`${baseReport?.runId || '-'}\` | **Cand**: \`${candReport?.runId || '-'}\` | **Threshold**: \`±${regressionPct}%\``,
    ...(warnings.length ? ['', ...warnings] : []),
    '',
    '| Preset | Stage | Métrique | Dir | Base | Cand | Delta | Verdict |',
    '| :--- | :--- | :--- | :---: | ---: | ---: | ---: | :--- |',
    ...rows.map(
      (r) =>
        `| **${r.preset}** | \`${r.stageId}\` | ${r.label} | \`${r.dir}\` | ${fmtCompareVal(r.base, r.unit)} | ${fmtCompareVal(r.cand, r.unit)} | ${fmtCompareDelta(r)} | ${r.verdict} |`
    ),
  ];
  return { rows, modeMismatch, legacyFallbackUsed, summaryMd: lines.join('\n') + '\n' };
}

/** Flattens nested `runs[].stages[]` into canonical `matrix_flat.csv` / `profile.v1.json` rows. */
export function buildFlatRows(runs) {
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
        cpuTotalAvgMs: s.cpu?.totalAvgMs ?? null,
        cpuTotalP50Ms: s.cpu?.totalP50Ms ?? null,
        cpuTotalP95Ms: s.cpu?.totalP95Ms ?? null,
        rafWorkP50Ms: s.cpu?.rafWorkP50Ms ?? null,
        rafWorkP95Ms: s.cpu?.rafWorkP95Ms ?? null,
        gpuOffscreenAvgMs: s.gpu?.offscreenAvgMs ?? null,
        gpuOffscreenP50Ms: s.gpu?.offscreenP50Ms ?? null,
        gpuOffscreenP95Ms: s.gpu?.offscreenP95Ms ?? null,
        gpuSceneP50Ms: s.gpu?.sceneP50Ms ?? null,
        gpuSceneP95Ms: s.gpu?.sceneP95Ms ?? null,
        gpuTotalAvgMs: s.gpu?.totalAvgMs ?? null,
        gpuTotalP50Ms: s.gpu?.totalP50Ms ?? null,
        gpuTotalP95Ms: s.gpu?.totalP95Ms ?? null,
        bottleneckP50Ms: s.headroom?.bottleneckP50Ms ?? null,
        bottleneckP95Ms: s.headroom?.bottleneckP95Ms ?? null,
        bottleneckUnit: s.headroom?.bottleneckUnit ?? null,
        headroom60Ms: s.headroom?.headroom60Ms ?? null,
        budget60Pct: s.headroom?.budget60Pct ?? null,
        budget120Pct: s.headroom?.budget120Pct ?? null,
        uncappedFpsEst: s.headroom?.uncappedFpsEst ?? null,
        vsyncUncapped: s.headroom?.vsyncUncapped ?? null,
      });
    }
  }
  return rows;
}

/** Converts canonical flat rows to RFC-4180 CSV text. */
export function toCsv(rows) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[,"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}

/** Formats the Markdown summary table for a desktop Vulkan matrix report (partial or complete). */
export function buildSummaryMd(report) {
  const statusTag = report.progress?.status ? ` [${report.progress.status}]` : '';
  const isUncapped = Boolean(report.scenario?.uncapped || report.hardwareSummary?.after?.sfVsyncHz === 0);
  const modeLabel = isUncapped ? 'UNCAPPED' : 'VSync 60 Hz';
  const uncappedClamped =
    isUncapped &&
    report.flatRows.length > 0 &&
    report.flatRows.every((r) => toFinite(r.fpsAvg) !== null && r.fpsAvg < 65) &&
    report.flatRows.some((r) => toFinite(r.bottleneckP50Ms) !== null && r.bottleneckP50Ms < 13);
  const lines = [
    `# Desktop Vulkan Matrix Benchmark — ${report.runId}${statusTag}`,
    '',
    `- **Device**: ${report.device.marketName} (\`${report.device.model}\`, \`${report.device.soc}\`)`,
    `- **GPU**: \`${report.runs[0]?.envProbe?.glRenderer || 'unknown'}\``,
    `- **Mode**: \`${modeLabel}\`${uncappedClamped ? ' *(WARNING: realized FPS < 65 despite headroom — VSync may still be active)*' : ''}`,
    `- **Git**: \`${report.git.commit || '-'}\` (\`${report.git.branch || '-'}\`)`,
    '',
    '| Preset | Stage | FPS (1%L) | Frame ms | Res | CPU Tot p50 | GPU Off/Sc/Tot p50 (ms) | Bound | Headroom 60Hz | Est. Uncapped FPS | Calls / Tris | Heap |',
    '| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
  ];
  for (const r of report.flatRows) {
    const legacyCpu =
      r.cpuSimAvgMs != null && r.cpuPrepAvgMs != null && r.cpuSubAvgMs != null
        ? +(r.cpuSimAvgMs + r.cpuPrepAvgMs + r.cpuSubAvgMs).toFixed(2)
        : null;
    const cpuDisp = r.cpuTotalP50Ms ?? legacyCpu ?? '-';
    const gpuScDisp = r.gpuSceneP50Ms ?? r.gpuSceneAvgMs ?? '-';
    lines.push(
      `| **${r.preset}** | \`${r.stageId}\` | ${r.fpsAvg} (${r.fps1Low}) | ${r.frameAvgMs} | ${r.internalRes} | ${cpuDisp} | ${r.gpuOffscreenP50Ms ?? '-'}/${gpuScDisp}/${r.gpuTotalP50Ms ?? '-'} | ${r.bottleneckUnit ?? '-'} | ${r.headroom60Ms ?? '-'} | ${r.uncappedFpsEst ?? '-'} | ${r.callsAvg} / ${r.trisAvg} | ${r.jsHeapUsedMB ?? '-'} MB |`
    );
  }
  return lines.join('\n') + '\n';
}

function safeReadJson(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function presetCheckpointFile(checkpointsDir, preset) {
  return path.join(checkpointsDir, `${String(preset).replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
}

function hydrateResumedRuns(checkpointsDir, presets, state) {
  const runByPreset = new Map();
  let resumedStages = 0;
  for (const preset of presets) {
    const saved = safeReadJson(presetCheckpointFile(checkpointsDir, preset));
    if (saved && saved.preset === preset && Array.isArray(saved.stages)) {
      runByPreset.set(preset, saved);
      resumedStages += saved.stages.length;
    }
  }
  return {
    runByPreset,
    resumedStages,
    resolvedStages: Array.isArray(state?.resolvedStages) ? state.resolvedStages : [],
    finalTrace: state?.finalTrace || null,
  };
}

/**
 * Creates a resilient incremental store for Desktop Vulkan matrix runs.
 * Flushes `checkpoints/<preset>.json`, `checkpoints/state.json`, and canonical top-level artifacts
 * atomically after every single stage, preset, trace, or termination signal.
 */
export function createMatrixCheckpointStore({
  outDir,
  runId,
  timestampUtc,
  presets,
  scenarioMeta,
  gitMeta,
  deviceMeta,
  resume = false,
}) {
  const checkpointsDir = path.join(outDir, MATRIX_CHECKPOINT_SPEC.checkpointsDir);
  const statePath = path.join(checkpointsDir, MATRIX_CHECKPOINT_SPEC.stateFile);
  fs.mkdirSync(checkpointsDir, { recursive: true });

  const existingState = resume ? safeReadJson(statePath) : null;
  const effectiveRunId = existingState?.runId || runId;
  const effectiveTimestampUtc = existingState?.timestampUtc || timestampUtc;
  const hydrated = existingState
    ? hydrateResumedRuns(checkpointsDir, presets, existingState)
    : { runByPreset: new Map(), resumedStages: 0, resolvedStages: [], finalTrace: null };

  const runByPreset = hydrated.runByPreset;
  let resolvedStages = hydrated.resolvedStages;
  let finalTrace = hydrated.finalTrace;
  let status = MATRIX_CHECKPOINT_SPEC.statusInProgress;
  let lastError = null;
  let lastSignal = null;

  function orderedRuns() {
    const out = [];
    for (const p of presets) {
      const entry = runByPreset.get(p);
      if (entry && entry.stages.length > 0) out.push(entry);
    }
    return out;
  }

  function countCompletedStages() {
    let total = 0;
    for (const r of runByPreset.values()) total += r.stages.length;
    return total;
  }

  function buildReport() {
    const runs = orderedRuns();
    const flatRows = buildFlatRows(runs);
    const expectedStages = resolvedStages.length > 0 ? presets.length * resolvedStages.length : null;
    const resolvedScenario = {
      schemaVersion: MATRIX_CHECKPOINT_SPEC.schemaVersion,
      ...scenarioMeta,
      presets,
      stages: resolvedStages,
    };
    const report = {
      schemaVersion: MATRIX_CHECKPOINT_SPEC.schemaVersion,
      runId: effectiveRunId,
      timestampUtc: effectiveTimestampUtc,
      git: gitMeta,
      device: deviceMeta,
      browser: {
        package: 'google-chrome-vulkan',
        engineVersion: 'Chromium WebGL2 Vulkan',
        userAgent: null,
        protocolVersion: '1.3',
      },
      scenario: resolvedScenario,
      hardwareSummary: {
        before: { sfVsyncHz: scenarioMeta?.uncapped ? 0 : MATRIX_CHECKPOINT_SPEC.defaultVsyncHz },
        after: { sfVsyncHz: scenarioMeta?.uncapped ? 0 : MATRIX_CHECKPOINT_SPEC.defaultVsyncHz },
        deltas: {},
      },
      progress: {
        status,
        completedPresets: runs.filter((r) => resolvedStages.length > 0 && r.stages.length >= resolvedStages.length)
          .length,
        totalPresets: presets.length,
        completedStages: countCompletedStages(),
        expectedStages,
        updatedAtUtc: new Date().toISOString(),
        signal: lastSignal,
        error: lastError,
      },
      runs,
      flatRows,
      finalTrace,
      artifacts: {
        reportJson: MATRIX_CHECKPOINT_SPEC.reportFile,
        matrixCsv: MATRIX_CHECKPOINT_SPEC.csvFile,
        summaryMd: MATRIX_CHECKPOINT_SPEC.summaryFile,
        scenarioResolvedJson: MATRIX_CHECKPOINT_SPEC.scenarioFile,
        traceFiles: finalTrace ? [finalTrace.rawTraceRelPath] : [],
        screenshots: [],
      },
    };
    return { report, resolvedScenario };
  }

  function flushAll() {
    const { report, resolvedScenario } = buildReport();
    const statePayload = {
      schemaVersion: MATRIX_CHECKPOINT_SPEC.schemaVersion,
      runId: effectiveRunId,
      timestampUtc: effectiveTimestampUtc,
      presets,
      status,
      completedStages: report.progress.completedStages,
      expectedStages: report.progress.expectedStages,
      signal: lastSignal,
      error: lastError,
      resolvedStages,
      finalTrace,
      updatedAtUtc: report.progress.updatedAtUtc,
    };
    writeFileAtomic(statePath, JSON.stringify(statePayload, null, 2));
    writeFileAtomic(path.join(outDir, MATRIX_CHECKPOINT_SPEC.reportFile), JSON.stringify(report, null, 2));
    writeFileAtomic(path.join(outDir, MATRIX_CHECKPOINT_SPEC.csvFile), toCsv(report.flatRows));
    writeFileAtomic(path.join(outDir, MATRIX_CHECKPOINT_SPEC.summaryFile), buildSummaryMd(report));
    writeFileAtomic(
      path.join(outDir, MATRIX_CHECKPOINT_SPEC.scenarioFile),
      JSON.stringify(resolvedScenario, null, 2)
    );
    return report;
  }

  function ensurePresetEntry(preset, envProbe) {
    let entry = runByPreset.get(preset);
    if (!entry) {
      entry = { preset, envProbe: envProbe || null, hardware: { before: {}, after: {} }, stages: [] };
      runByPreset.set(preset, entry);
    } else if (envProbe) {
      entry.envProbe = envProbe;
    }
    return entry;
  }

  function recordStage({ preset, envProbe, stageReport, stagesList }) {
    if (Array.isArray(stagesList) && stagesList.length > 0) resolvedStages = stagesList;
    const entry = ensurePresetEntry(preset, envProbe);
    const idx = entry.stages.findIndex((s) => s.id === stageReport.id);
    if (idx >= 0) entry.stages[idx] = stageReport;
    else entry.stages.push(stageReport);
    writeFileAtomic(presetCheckpointFile(checkpointsDir, preset), JSON.stringify(entry, null, 2));
    return flushAll();
  }

  function recordFinalTrace(preset, traceObj) {
    finalTrace = traceObj;
    const entry = runByPreset.get(preset);
    if (entry && entry.stages.length > 0) {
      entry.stages[entry.stages.length - 1].trace = traceObj;
      writeFileAtomic(presetCheckpointFile(checkpointsDir, preset), JSON.stringify(entry, null, 2));
    }
    return flushAll();
  }

  function hasCompletedStage(preset, stageId) {
    const entry = runByPreset.get(preset);
    return Boolean(entry?.stages?.some((s) => s.id === stageId));
  }

  function isPresetComplete(preset, stagesList) {
    if (!Array.isArray(stagesList) || stagesList.length === 0) return false;
    return stagesList.every((s) => hasCompletedStage(preset, s.id));
  }

  function finalize(nextStatus, { signal = null, error = null } = {}) {
    status = nextStatus;
    if (signal !== null) lastSignal = signal;
    if (error !== null) lastError = String(error);
    return flushAll();
  }

  return {
    runId: effectiveRunId,
    timestampUtc: effectiveTimestampUtc,
    resumedStages: hydrated.resumedStages,
    hasCompletedStage,
    isPresetComplete,
    recordStage,
    recordFinalTrace,
    finalize,
    buildReport,
  };
}
