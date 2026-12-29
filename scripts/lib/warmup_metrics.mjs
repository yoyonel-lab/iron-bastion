// @ts-check
/**
 * Pure, deterministic stage warm-up metrics, TTVC/TTSS analyzer, contributor ranker,
 * and Markdown report formatter for Phase 1 (#260) warm-up profiling.
 * Zero DOM / Node / Three.js imports.
 */

/** Canonical frame-budget constants for 60 Hz / 120 Hz steady-state validation. */
export const DEFAULT_WARMUP_BUDGETS = Object.freeze({
  hz60: 16.67,
  hz120: 8.33,
  vsyncToleranceMs: 1.0,
  steadyWindowFrames: 60,
});

const roundNum = (val, digits = 2) => (Number.isFinite(val) ? Number(val.toFixed(digits)) : null);

/**
 * Computes linear-interpolated percentile `p` in `[0, 1]` over a pre-sorted numeric array.
 * Returns `null` when the input array is empty.
 * @param {readonly number[]} sortedArr
 * @param {number} p
 * @returns {number | null}
 */
export function computePercentile(sortedArr, p) {
  if (!Array.isArray(sortedArr) || sortedArr.length === 0) return null;
  if (sortedArr.length === 1) return Number.isFinite(sortedArr[0]) ? sortedArr[0] : null;
  const clamped = Math.max(0, Math.min(1, p));
  const idx = clamped * (sortedArr.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedArr[lo];
  const frac = idx - lo;
  return sortedArr[lo] * (1 - frac) + sortedArr[hi] * frac;
}

const avgOf = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

/**
 * Computes frame-time, hitch, CPU, and GPU summary stats over `[startMs, endMs]`.
 * @param {readonly Record<string, any>[]} frames
 * @param {number} startMs
 * @param {number} endMs
 * @param {number} budgetMs
 */
export function computeWindowStats(frames, startMs, endMs, budgetMs = DEFAULT_WARMUP_BUDGETS.hz60) {
  const slice = (Array.isArray(frames) ? frames : []).filter(
    (fr) => Number.isFinite(fr?.tMs) && fr.tMs >= startMs && fr.tMs <= endMs
  );
  const dts = slice.map((fr) => fr.dtMs).filter((v) => Number.isFinite(v) && v >= 0);
  const sortedDts = [...dts].sort((a, b) => a - b);
  const gpuScenes = slice.map((fr) => fr.gpuSceneMs).filter((v) => Number.isFinite(v));
  const sortedGpu = [...gpuScenes].sort((a, b) => a - b);
  const nums = (key) => slice.map((fr) => fr[key]).filter((v) => Number.isFinite(v));
  const twoBudget = budgetMs * 2;

  return {
    startMs: roundNum(startMs, 1),
    endMs: roundNum(endMs, 1),
    count: slice.length,
    avgFrameMs: roundNum(avgOf(dts)),
    p50FrameMs: roundNum(computePercentile(sortedDts, 0.5)),
    p95FrameMs: roundNum(computePercentile(sortedDts, 0.95)),
    p99FrameMs: roundNum(computePercentile(sortedDts, 0.99)),
    maxFrameMs: sortedDts.length ? roundNum(sortedDts[sortedDts.length - 1]) : null,
    hitchCount25ms: dts.filter((v) => v > 25).length,
    hitchCount50ms: dts.filter((v) => v > 50).length,
    hitchCount2xBudget: dts.filter((v) => v > twoBudget).length,
    avgSimMs: roundNum(avgOf(nums('simMs'))),
    avgPrepMs: roundNum(avgOf(nums('prepMs'))),
    avgSubMs: roundNum(avgOf(nums('subMs'))),
    avgGpuSceneMs: roundNum(avgOf(gpuScenes)),
    p95GpuSceneMs: roundNum(computePercentile(sortedGpu, 0.95)),
  };
}

function analyzePrograms(frames) {
  const valid = frames.filter((fr) => Number.isFinite(fr?.programs));
  if (valid.length === 0) {
    return { atF0: null, atEnd: null, deltaPostF0: 0, jumpFrames: [] };
  }
  const atF0 = valid[0].programs;
  const atEnd = valid[valid.length - 1].programs;
  const jumpFrames = [];
  let maxSeen = atF0;
  for (let i = 1; i < valid.length; i++) {
    const cur = valid[i];
    if (cur.programs > maxSeen) {
      jumpFrames.push({
        f: cur.f,
        tMs: roundNum(cur.tMs, 1),
        from: maxSeen,
        to: cur.programs,
        delta: cur.programs - maxSeen,
      });
      maxSeen = cur.programs;
    }
  }
  return {
    atF0,
    atEnd,
    deltaPostF0: Math.max(0, maxSeen - atF0),
    jumpFrames,
  };
}

function buildSuffixMaxPrograms(frames) {
  const n = frames.length;
  const out = new Array(n).fill(-Infinity);
  for (let i = n - 1; i >= 0; i--) {
    const p = Number.isFinite(frames[i]?.programs) ? frames[i].programs : -Infinity;
    out[i] = i + 1 < n ? Math.max(p, out[i + 1]) : p;
  }
  return out;
}

function scanSteadyWindow(frames, startIdx, windowFrames, limitMs, twoBudget) {
  for (let j = startIdx; j < startIdx + windowFrames; j++) {
    const dt = frames[j]?.dtMs;
    if (!Number.isFinite(dt)) return { ok: false, failIdx: j, reason: 'invalid_dt' };
    if (dt > twoBudget) return { ok: false, failIdx: j, reason: 'hitch_gt_2x_budget' };
    if (dt > limitMs) return { ok: false, failIdx: j, reason: 'frame_gt_budget' };
  }
  return { ok: true, failIdx: -1, reason: 'ok' };
}

function findSteadyFrame(frames, ttvcIdx, budgetMs, toleranceMs, windowFrames) {
  if (ttvcIdx < 0) return { reached: false, frame: null, tMs: null, reason: 'ttvc_not_reached', budgetMs };
  if (frames.length - ttvcIdx < windowFrames) {
    return {
      reached: false,
      frame: null,
      tMs: null,
      reason: `insufficient_frames_after_ttvc(${frames.length - ttvcIdx}<${windowFrames})`,
      budgetMs,
    };
  }
  const suffixMaxPrograms = buildSuffixMaxPrograms(frames);
  const limitMs = budgetMs + toleranceMs;
  const twoBudget = budgetMs * 2;
  let lastFailReason = 'no_stable_window';

  for (let i = ttvcIdx; i <= frames.length - windowFrames; i++) {
    const startPrograms = Number.isFinite(frames[i]?.programs) ? frames[i].programs : null;
    if (startPrograms !== null && suffixMaxPrograms[i] > startPrograms) {
      lastFailReason = 'program_compile_after_window';
      continue;
    }
    const scan = scanSteadyWindow(frames, i, windowFrames, limitMs, twoBudget);
    if (scan.ok) {
      return { reached: true, frame: frames[i].f, tMs: roundNum(frames[i].tMs, 1), reason: 'ok', budgetMs };
    }
    lastFailReason = scan.reason;
    i = scan.failIdx;
  }
  return { reached: false, frame: null, tMs: null, reason: lastFailReason, budgetMs };
}

function buildTtvc(frames, events) {
  const idx = frames.findIndex((fr) => fr?.visualComplete === true);
  const reached = idx >= 0;
  const breakdownMs = {};
  for (const ev of events) {
    if (!ev?.subsystem || !Number.isFinite(ev.endMs)) continue;
    const prev = breakdownMs[ev.subsystem];
    if (prev === undefined || ev.endMs > prev) breakdownMs[ev.subsystem] = roundNum(ev.endMs, 1);
  }
  const lastFrame = frames.length ? frames[frames.length - 1] : null;
  const blockersAtEnd = reached ? [] : Array.isArray(lastFrame?.blockers) ? [...lastFrame.blockers] : ['unknown'];
  return {
    idx,
    ttvc: {
      reached,
      frame: reached ? frames[idx].f : null,
      tMs: reached ? roundNum(frames[idx].tMs, 1) : null,
      blockersAtEnd,
      breakdownMs,
    },
  };
}

const ASYNC_IO_KEYS = new Set([
  'photogrammetry:loadWebp',
  'photogrammetry:packDone',
  'bakedAo:fetch',
  'waterSoftShadow:load',
  'bootPrefetch:giBin',
  'bootPrefetch:aoUv2',
  'bootPrefetch:aoBent',
  'bootPrefetch:procTexW1',
  'bootPrefetch:cloudPano',
  'lazyBiome:parallax',
  'lazyBiome:wildlife',
  'wave2:precompileAsync',
]);

function aggregateContributors(events, stageDurationMs) {
  const byKey = new Map();
  for (const ev of events) {
    const startMs = Number.isFinite(ev?.startMs) ? ev.startMs : 0;
    const endMs = Number.isFinite(ev?.endMs) ? ev.endMs : startMs;
    const durMs = Number.isFinite(ev?.durMs) ? ev.durMs : Math.max(0, endMs - startMs);
    if (Number.isFinite(stageDurationMs) && startMs > stageDurationMs) continue;
    const subsystem = String(ev?.subsystem || 'other');
    const name = String(ev?.name || 'event');
    const key = `${subsystem}:${name}`;
    const prev = byKey.get(key) || { key, subsystem, name, count: 0, totalMs: 0, maxMs: 0 };
    prev.count += 1;
    prev.totalMs += Math.max(0, durMs);
    if (durMs > prev.maxMs) prev.maxMs = durMs;
    byKey.set(key, prev);
  }
  const all = [...byKey.values()]
    .map((c) => ({
      key: c.key,
      subsystem: c.subsystem,
      name: c.name,
      asyncIo: ASYNC_IO_KEYS.has(c.key),
      count: c.count,
      totalMs: roundNum(c.totalMs, 2),
      maxMs: roundNum(c.maxMs, 2),
      avgMs: roundNum(c.count ? c.totalMs / c.count : 0, 2),
    }))
    .sort((a, b) => (b.totalMs ?? 0) - (a.totalMs ?? 0));
  const syncAll = all.filter((c) => !c.asyncIo);
  return { all, top5: all.slice(0, 5), syncTop5: syncAll.slice(0, 5) };
}

function computeStageHoldMetrics(frames, events, readinessHold, vsyncToleranceMs, steadyWindowFrames) {
  const holdEndEv = events.find((ev) => ev?.name === 'stageHoldEnd') || null;
  const holdEv = holdEndEv || events.find((ev) => ev?.name === 'stageHold') || null;
  const rawHoldMs = Number.isFinite(holdEv?.meta?.holdMs)
    ? holdEv.meta.holdMs
    : holdEndEv && Number.isFinite(holdEndEv.durMs)
      ? holdEndEv.durMs
      : Number.isFinite(readinessHold?.holdMs)
        ? readinessHold.holdMs
        : 0;
  const stagingHoldReason = holdEv?.meta?.reason ?? readinessHold?.reason ?? null;
  const holdEndMs = holdEndEv && Number.isFinite(holdEndEv.endMs) ? holdEndEv.endMs : null;
  const postHoldFrames =
    holdEndMs !== null ? frames.filter((fr) => Number.isFinite(fr?.tMs) && fr.tMs > holdEndMs) : frames;
  const ttvcIdx = postHoldFrames.findIndex((fr) => fr?.visualComplete === true);
  const startIdx = ttvcIdx >= 0 ? ttvcIdx : 0;
  const ttss60 = findSteadyFrame(
    postHoldFrames,
    startIdx,
    DEFAULT_WARMUP_BUDGETS.hz60,
    vsyncToleranceMs,
    steadyWindowFrames
  );
  const ttss120 = findSteadyFrame(
    postHoldFrames,
    startIdx,
    DEFAULT_WARMUP_BUDGETS.hz120,
    vsyncToleranceMs,
    steadyWindowFrames
  );
  const dts = postHoldFrames.map((fr) => fr?.dtMs).filter((v) => Number.isFinite(v) && v >= 0);
  const t0Offset = holdEndMs !== null ? holdEndMs : 0;
  return {
    stagingHoldMs: roundNum(rawHoldMs, 1),
    stagingHoldReason,
    postHoldTtss60Ms: ttss60.reached ? roundNum(Math.max(0, ttss60.tMs - t0Offset), 1) : null,
    postHoldTtss120Ms: ttss120.reached ? roundNum(Math.max(0, ttss120.tMs - t0Offset), 1) : null,
    postHoldMaxFrameMs: dts.length ? roundNum(Math.max(...dts), 2) : null,
    postHoldHitches50Ms: dts.filter((v) => v > 50).length,
    postHoldFrames: postHoldFrames.length,
  };
}

/**
 * Computes comprehensive warm-up metrics for a single captured stage.
 * @param {readonly Record<string, any>[]} frames
 * @param {readonly Record<string, any>[]} events
 * @param {{
 *   budgetMs?: number,
 *   refreshHz?: number,
 *   steadyStartMs?: number,
 *   steadyEndMs?: number,
 *   rampEndMs?: number,
 *   vsyncToleranceMs?: number,
 *   steadyWindowFrames?: number,
 *   readinessHold?: Record<string, any> | null,
 * }} [opts={}]
 */
export function computeWarmupMetrics(
  frames,
  events = [],
  {
    budgetMs = DEFAULT_WARMUP_BUDGETS.hz60,
    refreshHz = 60,
    steadyStartMs = 10000,
    steadyEndMs = 20000,
    rampEndMs = 5000,
    vsyncToleranceMs = DEFAULT_WARMUP_BUDGETS.vsyncToleranceMs,
    steadyWindowFrames = DEFAULT_WARMUP_BUDGETS.steadyWindowFrames,
    readinessHold = null,
  } = {}
) {
  const safeFrames = Array.isArray(frames) ? frames : [];
  const safeEvents = Array.isArray(events) ? events : [];
  const actualEndMs = safeFrames.length ? safeFrames[safeFrames.length - 1].tMs : 0;
  const effSteadyEndMs = actualEndMs < steadyEndMs ? actualEndMs : steadyEndMs;

  const { idx: ttvcIdx, ttvc } = buildTtvc(safeFrames, safeEvents);
  const ttssTol = findSteadyFrame(safeFrames, ttvcIdx, budgetMs, vsyncToleranceMs, steadyWindowFrames);
  const ttssStrict = findSteadyFrame(safeFrames, ttvcIdx, budgetMs, 0, steadyWindowFrames);
  const ttss = {
    reached: ttssTol.reached,
    frame: ttssTol.frame,
    tMs: ttssTol.tMs,
    reason: ttssTol.reason,
    budgetMs: roundNum(budgetMs, 2),
    strictReached: ttssStrict.reached,
    strictFrame: ttssStrict.frame,
    strictTMs: ttssStrict.tMs,
    ...(budgetMs < 12
      ? {
          ttss60: findSteadyFrame(
            safeFrames,
            ttvcIdx,
            DEFAULT_WARMUP_BUDGETS.hz60,
            vsyncToleranceMs,
            steadyWindowFrames
          ),
        }
      : {}),
  };

  const programs = analyzePrograms(safeFrames);
  const ramp0to5s = computeWindowStats(safeFrames, 0, rampEndMs, budgetMs);
  const effectiveSteadyStartMs = Math.max(
    steadyStartMs,
    ttvc.reached && Number.isFinite(ttvc.tMs) ? ttvc.tMs : steadyStartMs
  );
  const steady = computeWindowStats(safeFrames, effectiveSteadyStartMs, effSteadyEndMs, budgetMs);
  const contributors = aggregateContributors(safeEvents, actualEndMs || undefined);
  const stageHold = computeStageHoldMetrics(
    safeFrames,
    safeEvents,
    readinessHold,
    vsyncToleranceMs,
    steadyWindowFrames
  );

  return {
    refreshHz,
    budgetMs: roundNum(budgetMs, 2),
    totalFrames: safeFrames.length,
    durationMs: roundNum(actualEndMs, 1),
    ttvc,
    ttss,
    stageHold,
    programs,
    ramp0to5s,
    steady,
    contributors,
  };
}

const fmtVal = (v, suffix = '') => (v === null || v === undefined ? '-' : `${v}${suffix}`);

function formatInventorySection(inventory) {
  if (!inventory?.items?.length) return '';
  const lines = [
    '',
    '## SSOT Resource Inventory',
    '',
    '| Stage | ID | Origin | Disk (KB) | Disk Lite (KB) | VRAM (KB) | CPU Ops | Shader Impact | Classification |',
    '| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- | :--- |',
  ];
  for (const it of inventory.items) {
    lines.push(
      `| ${it.stage} | \`${it.id}\` | ${it.origin} | ${fmtVal(it.diskKB)} | ${fmtVal(it.diskLiteKB)} | ${fmtVal(it.estVramKB)} | ${it.cpuOps || '-'} | ${it.shaderImpact || '-'} | ${it.classification} |`
    );
  }
  return lines.join('\n');
}

function formatRunSummaryRow(r) {
  const m = r.metrics || {};
  const ttvcStr = m.ttvc?.reached ? fmtVal(m.ttvc.tMs) : `N/R (${(m.ttvc?.blockersAtEnd || []).join(',')})`;
  const ttssStr = m.ttss?.reached ? fmtVal(m.ttss.tMs) : `N/R (${m.ttss?.reason || '-'})`;
  const ttss60Str = m.ttss?.ttss60 ? (m.ttss.ttss60.reached ? fmtVal(m.ttss.ttss60.tMs) : 'N/R') : '-';
  const hitPct =
    r.warmCacheHitRate !== null && r.warmCacheHitRate !== undefined
      ? `${(r.warmCacheHitRate * 100).toFixed(1)}%`
      : '-';
  return `| ${r.preset} | ${r.cacheMode} | \`${r.scenarioId}\` | ${ttvcStr} | ${ttssStr} | ${ttss60Str} | ${fmtVal(m.programs?.deltaPostF0)} | ${fmtVal(m.ramp0to5s?.maxFrameMs)} | ${fmtVal(m.ramp0to5s?.p95FrameMs)} | ${fmtVal(m.ramp0to5s?.p99FrameMs)} | ${fmtVal(m.steady?.p95FrameMs)} | ${fmtVal(m.ramp0to5s?.hitchCount25ms)} | ${fmtVal(m.ramp0to5s?.hitchCount50ms)} | ${hitPct} |`;
}

function pushContributorTable(lines, title, rows) {
  if (!rows.length) return;
  lines.push('', `**${title}:**`);
  lines.push('', '| Rank | Subsystem:Event | Count | Total ms (↓) | Max ms (↓) | Avg ms (↓) |');
  lines.push('| ---: | :--- | ---: | ---: | ---: | ---: |');
  rows.forEach((c, idx) => {
    lines.push(`| ${idx + 1} | \`${c.key}\` | ${c.count} | ${c.totalMs} | ${c.maxMs} | ${c.avgMs} |`);
  });
}

/**
 * Formats a full warm-up JSON report into concise, scannable Markdown tables.
 * @param {Record<string, any>} report
 * @returns {string}
 */
export function formatWarmupMarkdownReport(report) {
  const lines = [
    `# Iron Bastion Warm-Up Report (${report?.mode || 'desktop'})`,
    '',
    `- **Generated**: ${report?.timestampUtc || new Date().toISOString()}`,
    `- **Git**: \`${report?.git?.commit || 'unknown'}\` (${report?.git?.branch || 'detached'}, dirty=${report?.git?.dirtyFiles ?? '?'})`,
    `- **GPU / Device**: ${report?.environment?.glRenderer || report?.device?.model || 'unknown'}`,
    `- **Viewport / Refresh**: ${report?.environment?.viewport || '-'} @ ${report?.environment?.refreshHz || 60} Hz (budget ${report?.environment?.budgetMs || 16.67} ms ↓)`,
    '',
    '## Stage Summary',
    '',
    '| Preset | Cache | Scenario | TTVC ms (↓) | TTSS ms (↓) | TTSS@60 ms (↓) | Δprog (↓) | Max ms (↓) | Ramp p95 (↓) | Ramp p99 (↓) | Steady p95 (↓) | >25ms (↓) | >50ms (↓) | Warm Hit % (↑) |',
    '| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  const runs = Array.isArray(report?.runs) ? report.runs : [];
  for (const r of runs) lines.push(formatRunSummaryRow(r));
  if (runs.some((r) => r.metrics?.stageHold)) {
    lines.push(
      '',
      '## Stage Hold & Post-Hold Metrics (Phase 3)',
      '',
      '| Preset | Cache | Scenario | Hold ms (↓) | Reason | Post-Hold TTSS@60 (↓) | Post-Hold TTSS@120 (↓) | Post-Hold Max ms (↓) | Post-Hold >50ms (↓) |',
      '| :--- | :--- | :--- | ---: | :--- | ---: | ---: | ---: | ---: |'
    );
    for (const r of runs) {
      const h = r.metrics?.stageHold;
      if (!h) continue;
      lines.push(
        `| ${r.preset} | ${r.cacheMode} | \`${r.scenarioId}\` | ${fmtVal(h.stagingHoldMs)} | ${h.stagingHoldReason || '-'} | ${fmtVal(h.postHoldTtss60Ms)} | ${fmtVal(h.postHoldTtss120Ms)} | ${fmtVal(h.postHoldMaxFrameMs)} | ${fmtVal(h.postHoldHitches50Ms)} |`
      );
    }
  }
  for (const r of runs) {
    const syncTop5 = r.metrics?.contributors?.syncTop5 || [];
    const top5 = r.metrics?.contributors?.top5 || [];
    if (!top5.length && !syncTop5.length) continue;
    lines.push('', `### Top-5 Contributors — ${r.preset} / ${r.cacheMode} / \`${r.scenarioId}\``);
    pushContributorTable(lines, 'Sync CPU/GPU Blocking Top-5', syncTop5);
    pushContributorTable(lines, 'All Spans (incl. Async I/O Wall-Clock) Top-5', top5);
  }

  const invMd = formatInventorySection(report?.inventory);
  if (invMd) lines.push(invMd);
  lines.push('');
  return lines.join('\n');
}
