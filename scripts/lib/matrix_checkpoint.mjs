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
    return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}

/** Formats the Markdown summary table for a desktop Vulkan matrix report (partial or complete). */
export function buildSummaryMd(report) {
  const statusTag = report.progress?.status ? ` [${report.progress.status}]` : '';
  const lines = [
    `# Desktop Vulkan Matrix Benchmark — ${report.runId}${statusTag}`,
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
        before: { sfVsyncHz: MATRIX_CHECKPOINT_SPEC.defaultVsyncHz },
        after: { sfVsyncHz: MATRIX_CHECKPOINT_SPEC.defaultVsyncHz },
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
