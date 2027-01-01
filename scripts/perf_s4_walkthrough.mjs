#!/usr/bin/env node
/**
 * Programmatic Full Sector 04 (S4) Walkthrough Profiler & Telemetry Charting Pipeline.
 *
 * Runs a real continuous 1920x1080 Vulkan WebGL2 flight across S4 (s = 0 -> ~3579 m)
 * with F2 Hardware Profiler and F8 Quadtree Debug enabled, samples GPU/CPU/CDLOD/flora
 * telemetry every ~250 ms, captures 4 milestone PNGs + 2x2 JPEG contact sheet after the
 * measured pass (zero capture stalls), and emits JSON + dark-slate 1600x1120 SVG/PNG charts.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openSession, waitFrames, waitProcessExit, waitUntil } from './lib/cdp.mjs';
import {
  adbCmd,
  detectAdbSerial,
  openAndroidSession,
  readAndroidTelemetry,
  startServeSh,
} from './lib/adb_cdp.mjs';

const VIEWPORT = Object.freeze({ width: 1920, height: 1080, mobile: false, touch: false });
const DEFAULT_OUT_DIR = '.cache/studio/s4_walkthrough';
const DEFAULT_PORT = 18415;
const DEFAULT_SPEED = 1;
const LEGACY_FLORA_TRIS_K = 206.5;
const TARGET_END_S = 3545;
const SAMPLE_INTERVAL_MS = 250;
const MILESTONE_STOPS = Object.freeze([
  Object.freeze({ s: 400, file: 's4_kf1_horizon.png', label: '1 Horizon (s=400m)' }),
  Object.freeze({ s: 1700, file: 's4_kf2_approach.png', label: '2 Approche (s=1700m)' }),
  Object.freeze({ s: 2650, file: 's4_kf3_shore.png', label: '3 Rivage/Plage (s=2650m)' }),
  Object.freeze({ s: 3300, file: 's4_kf4_cirque.png', label: '5 Cirque (s=3300m)' }),
]);

const CHAPTER_DEFS = Object.freeze([
  Object.freeze({ id: 'Horizon', label: '1 Horizon', startS: 0, endS: 1000 }),
  Object.freeze({ id: 'Approche', label: '2 Approche', startS: 1000, endS: 2300 }),
  Object.freeze({ id: 'Rivage', label: '3 Rivage', startS: 2300, endS: 2760 }),
  Object.freeze({ id: 'Plage', label: '4 Plage', startS: 2760, endS: 3050 }),
  Object.freeze({ id: 'Cirque', label: '5 Cirque', startS: 3050, endS: 3580 }),
]);

export function parseArgs(argv) {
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

export function classifyChapter(s) {
  if (s < 1000) return 'Horizon';
  if (s < 2300) return 'Approche';
  if (s < 2760) return 'Rivage';
  if (s < 3050) return 'Plage';
  return 'Cirque';
}

function readGitMetadata() {
  try {
    const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    const branch = execFileSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).trim() || null;
    const dirtyFiles = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' })
      .split('\n')
      .filter((l) => l.trim().length > 0).length;
    return { commit, branch, dirtyFiles };
  } catch {
    return { commit: null, branch: null, dirtyFiles: null };
  }
}

const QUANTILE_MAP = Object.freeze({ p25: 0.25, p50: 0.5, p75: 0.75, p95: 0.95, p99: 0.99 });

function statNum(values, mode = 'avg', digits = 2) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!nums.length) return null;
  let val;
  if (mode === 'avg') val = nums.reduce((a, b) => a + b, 0) / nums.length;
  else if (mode === 'min') val = Math.min(...nums);
  else if (mode === 'max') val = Math.max(...nums);
  else {
    const sorted = [...nums].sort((a, b) => a - b);
    const q = QUANTILE_MAP[mode] ?? 0.5;
    val = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  }
  return Number(val.toFixed(digits));
}

function summarizeChaptersMultiRun(runResults) {
  const out = {};
  for (const c of CHAPTER_DEFS) {
    const sceneVals = runResults.map((r) => r.chapters[c.id]?.gpuSceneP50);
    const p25 = statNum(sceneVals, 'p25', 2);
    const p75 = statNum(sceneVals, 'p75', 2);
    out[c.id] = {
      gpuSceneP50Med: statNum(sceneVals, 'p50', 2),
      gpuSceneP50Iqr: Number.isFinite(p25) && Number.isFinite(p75) ? Number((p75 - p25).toFixed(2)) : null,
      gpuTotalP50Med: statNum(
        runResults.map((r) => r.chapters[c.id]?.gpuTotalP50),
        'p50',
        2
      ),
      floraActiveTrisSubmittedAvg: statNum(
        runResults.map((r) => r.chapters[c.id]?.floraActiveTrisAvg),
        'p50',
        0
      ),
    };
  }
  return out;
}

export function buildInterleavedSchedule(pairs) {
  if (!Number.isFinite(pairs) || pairs <= 0) return [];
  if (pairs === 0.5) return ['A', 'B'];
  const count = Math.max(1, Math.round(pairs));
  const out = [];
  for (let i = 0; i < count; i++) out.push('A', 'B', 'B', 'A');
  return out;
}

export function summarizeMultiRun(runSummaries, maxGradeDriftPct = 3.0) {
  if (!Array.isArray(runSummaries) || runSummaries.length === 0) return null;
  const keys = [
    ['fpsAvg', 1],
    ['fps1LowMin', 1],
    ['gpuSceneP50', 2],
    ['gpuSceneP95', 2],
    ['gpuGradeP50', 2],
    ['gpuTotalP50', 2],
    ['gpuTotalP95', 2],
    ['gpuTotalMax', 2],
    ['cpuWorkP50', 2],
    ['drawCallsAvg', 1],
    ['floraActiveTrisAvg', 0],
    ['vramMbMax', 1],
  ];
  const stats = {};
  for (const [k, d] of keys) {
    const vals = runSummaries.map((s) => s[k]).filter((v) => Number.isFinite(v));
    const med = statNum(vals, 'p50', d);
    const p25 = statNum(vals, 'p25', d);
    const p75 = statNum(vals, 'p75', d);
    stats[k] = {
      median: med,
      iqr: Number.isFinite(p25) && Number.isFinite(p75) ? Number((p75 - p25).toFixed(d)) : null,
      min: statNum(vals, 'min', d),
      max: statNum(vals, 'max', d),
    };
  }
  const ratios = runSummaries
    .map((s) =>
      Number.isFinite(s.gpuSceneP50) && Number.isFinite(s.gpuGradeP50) && s.gpuGradeP50 > 0
        ? s.gpuSceneP50 / s.gpuGradeP50
        : null
    )
    .filter((v) => Number.isFinite(v));
  const gradeVals = runSummaries.map((s) => s.gpuGradeP50).filter((v) => Number.isFinite(v));
  let rawGradeDriftPct = null;
  if (gradeVals.length >= 2) {
    const sortedGrade = [...gradeVals].sort((a, b) => a - b);
    const rawMin = sortedGrade[0];
    const rawMax = sortedGrade[sortedGrade.length - 1];
    const rawMed = sortedGrade[Math.min(sortedGrade.length - 1, Math.floor(sortedGrade.length * 0.5))];
    if (rawMed > 0) rawGradeDriftPct = ((rawMax - rawMin) / rawMed) * 100;
  }
  const gradeDriftPct = Number.isFinite(rawGradeDriftPct) ? Number(rawGradeDriftPct.toFixed(1)) : null;
  const driftExceeded = Number.isFinite(rawGradeDriftPct) && rawGradeDriftPct > maxGradeDriftPct;
  const missingGradeSamples =
    runSummaries.length > 1 && (gradeVals.length < runSummaries.length || rawGradeDriftPct === null);
  let protocolReason = null;
  if (driftExceeded) {
    protocolReason = `DVFS grade drift ${rawGradeDriftPct.toFixed(2)}% > ${maxGradeDriftPct}%`;
  } else if (missingGradeSamples) {
    protocolReason = `missing gpuGradeP50 samples (${gradeVals.length}/${runSummaries.length} finite) on multi-run protocol`;
  }
  return {
    runs: runSummaries.length,
    metrics: stats,
    gpuSceneOverGrade: {
      median: statNum(ratios, 'p50', 3),
      min: statNum(ratios, 'min', 3),
      max: statNum(ratios, 'max', 3),
    },
    gradeDriftPct,
    maxGradeDriftPct,
    dvfsDriftWarning: driftExceeded,
    protocolValid: !driftExceeded && !missingGradeSamples,
    protocolReason,
  };
}

export function summarizeInterleavedAB(
  armAResults,
  armBResults,
  schedule = [],
  urls = {},
  maxGradeDriftPct = 3.0
) {
  const sumA = armAResults.map((r) => r.summary);
  const sumB = armBResults.map((r) => r.summary);
  const multiA = summarizeMultiRun(sumA, maxGradeDriftPct);
  const multiB = summarizeMultiRun(sumB, maxGradeDriftPct);
  const combined = summarizeMultiRun([...sumA, ...sumB], maxGradeDriftPct);
  const sceneA = multiA?.metrics?.gpuSceneP50?.median;
  const sceneB = multiB?.metrics?.gpuSceneP50?.median;
  const totalA = multiA?.metrics?.gpuTotalP50?.median;
  const totalB = multiB?.metrics?.gpuTotalP50?.median;
  const deltaSceneMs =
    Number.isFinite(sceneA) && Number.isFinite(sceneB) ? Number((sceneB - sceneA).toFixed(2)) : null;
  const deltaScenePct =
    Number.isFinite(deltaSceneMs) && sceneA > 0 ? Number(((deltaSceneMs / sceneA) * 100).toFixed(1)) : null;
  const deltaTotalMs =
    Number.isFinite(totalA) && Number.isFinite(totalB) ? Number((totalB - totalA).toFixed(2)) : null;
  const gradeDriftPct = combined?.gradeDriftPct ?? null;
  const protocolValid = combined ? combined.protocolValid : true;
  const protocolReason = combined?.protocolReason ?? null;
  return {
    schedule,
    urlA: urls.urlA ?? null,
    urlB: urls.urlB ?? null,
    armA: multiA,
    armB: multiB,
    deltaSceneMs,
    deltaScenePct,
    deltaTotalMs,
    gradeDriftPct,
    maxGradeDriftPct,
    protocolValid,
    protocolReason,
  };
}

function summarizeGroup(rows, gpuRows = null) {
  const pick = (k) => rows.map((r) => r[k]);
  const hasPerFrameGpu = Array.isArray(gpuRows) && gpuRows.length > 0;
  const gPick = hasPerFrameGpu ? (k) => gpuRows.map((r) => r[k]) : pick;
  return {
    count: rows.length,
    perFrameGpuCount: hasPerFrameGpu ? gpuRows.length : 0,
    sMin: statNum(pick('s'), 'min', 0),
    sMax: statNum(pick('s'), 'max', 0),
    fpsAvg: statNum(pick('fps'), 'avg', 1),
    fpsP50: statNum(pick('fps'), 'p50', 1),
    fpsP95: statNum(pick('fps'), 'p95', 1),
    fps1LowAvg: statNum(pick('fps1Low'), 'avg', 1),
    fps1LowMin: statNum(pick('fps1Low'), 'min', 1),
    frameMsP50: statNum(pick('frameMs'), 'p50', 2),
    frameMsP95: statNum(pick('frameMs'), 'p95', 2),
    gpuOffscreenP50: statNum(gPick('gpuOffscreenMs'), 'p50', 2),
    gpuSceneP50: statNum(gPick('gpuSceneMs'), 'p50', 2),
    gpuSceneP95: statNum(gPick('gpuSceneMs'), 'p95', 2),
    gpuBloomP50: statNum(gPick('gpuBloomMs'), 'p50', 2),
    gpuGradeP50: statNum(gPick('gpuGradeMs'), 'p50', 2),
    gpuTotalP50: statNum(gPick('gpuTotalMs'), 'p50', 2),
    gpuTotalP95: statNum(gPick('gpuTotalMs'), 'p95', 2),
    gpuTotalMax: statNum(gPick('gpuTotalMs'), 'max', 2),
    cpuSimP50: statNum(pick('cpuSimMs'), 'p50', 2),
    cpuPrepP50: statNum(pick('cpuPrepMs'), 'p50', 2),
    cpuSubP50: statNum(pick('cpuSubMs'), 'p50', 2),
    cpuWorkP50: statNum(pick('cpuWorkMs'), 'p50', 2),
    cpuWorkP95: statNum(pick('cpuWorkMs'), 'p95', 2),
    drawCallsAvg: statNum(pick('drawCalls'), 'avg', 1),
    drawCallsMax: statNum(pick('drawCalls'), 'max', 0),
    totalTrisAvg: statNum(pick('totalTris'), 'avg', 0),
    totalTrisMax: statNum(pick('totalTris'), 'max', 0),
    qtNodesAvg: statNum(pick('qtNodes'), 'avg', 1),
    qtNodesMax: statNum(pick('qtNodes'), 'max', 0),
    qtTrisAvg: statNum(pick('qtTris'), 'avg', 0),
    floraActiveTrisAvg: statNum(pick('floraActiveTris'), 'avg', 0),
    floraActiveTrisMax: statNum(pick('floraActiveTris'), 'max', 0),
    floraDCAvg: statNum(pick('floraDC'), 'avg', 1),
    vramMbAvg: statNum(pick('vramMb'), 'avg', 1),
    vramMbMax: statNum(pick('vramMb'), 'max', 1),
  };
}

function hotspotScore(row) {
  if (!row) return -1;
  if (Number.isFinite(row.gpuTotalMs)) return row.gpuTotalMs;
  return Number.isFinite(row.frameMs) ? row.frameMs : -1;
}

export function findWorstHotspot(samples) {
  let worst = null;
  let bestScore = -1;
  for (const row of samples) {
    const score = hotspotScore(row);
    if (score > bestScore) {
      bestScore = score;
      worst = row;
    }
  }
  if (!worst) return null;
  return {
    tSec: worst.tSec,
    s: worst.s,
    chapter: worst.chapter,
    fps: worst.fps,
    frameMs: worst.frameMs,
    gpuTotalMs: worst.gpuTotalMs,
    gpuSceneMs: worst.gpuSceneMs,
    cpuWorkMs: worst.cpuWorkMs,
    totalTris: worst.totalTris,
    floraActiveTris: worst.floraActiveTris,
    drawCalls: worst.drawCalls,
    qtNodes: worst.qtNodes,
  };
}

export function computeBaselineComparison(currentSummary, baselineSummary) {
  if (!baselineSummary) return null;
  const specs = [
    ['fpsAvg', 'FPS Avg', '↑', 1],
    ['fps1LowMin', '1% Low Min FPS', '↑', 1],
    ['gpuSceneP50', 'GPU Scene p50 (ms)', '↓', 2],
    ['gpuSceneP95', 'GPU Scene p95 (ms)', '↓', 2],
    ['gpuTotalP50', 'GPU Total p50 (ms)', '↓', 2],
    ['gpuTotalP95', 'GPU Total p95 (ms)', '↓', 2],
    ['cpuWorkP50', 'CPU Work p50 (ms)', '↓', 2],
    ['drawCallsAvg', 'Draw Calls Avg', '↓', 1],
    ['totalTrisAvg', 'Total Tris Avg', '↓', 0],
    ['vramMbMax', 'VRAM Max (MB)', '↓', 1],
  ];
  return specs.map(([key, label, direction, digits]) => {
    const before = baselineSummary[key];
    const after = currentSummary[key];
    if (!Number.isFinite(before) || !Number.isFinite(after)) {
      return { key, label, direction, before, after, delta: null, deltaPct: null, verdict: 'Neutre (=)' };
    }
    const delta = Number((after - before).toFixed(digits));
    const deltaPct = before !== 0 ? Number((((after - before) / Math.abs(before)) * 100).toFixed(1)) : null;
    const rel = before !== 0 ? Math.abs(after - before) / Math.abs(before) : Math.abs(after - before);
    let verdict = 'Neutre (=)';
    if (rel >= 0.015) {
      const better = direction === '↑' ? after > before : after < before;
      verdict = better ? 'Progression (+)' : 'Régression (-)';
    }
    return { key, label, direction, before, after, delta, deltaPct, verdict };
  });
}

function escXml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmtNum(v, digits = 1, fallback = '—') {
  return Number.isFinite(v) ? v.toFixed(digits) : fallback;
}

function niceCeil(val, stepHint = 10) {
  if (!Number.isFinite(val) || val <= 0) return stepHint;
  const exp = 10 ** Math.floor(Math.log10(val));
  const f = val / exp;
  let nice = 10;
  if (f <= 1.2) nice = 1.2;
  else if (f <= 1.5) nice = 1.5;
  else if (f <= 2) nice = 2;
  else if (f <= 2.5) nice = 2.5;
  else if (f <= 3) nice = 3;
  else if (f <= 4) nice = 4;
  else if (f <= 5) nice = 5;
  else if (f <= 6) nice = 6;
  else if (f <= 8) nice = 8;
  return nice * exp;
}

function buildPolyline(samples, xFn, yFn, valueFn) {
  const segs = [];
  let cur = [];
  for (const s of samples) {
    const v = valueFn(s);
    if (!Number.isFinite(v) || !Number.isFinite(s.s)) {
      if (cur.length) {
        segs.push(cur.join(' '));
        cur = [];
      }
      continue;
    }
    cur.push(`${xFn(s.s).toFixed(1)},${yFn(v).toFixed(1)}`);
  }
  if (cur.length) segs.push(cur.join(' '));
  return segs;
}

function renderGridAndChapters(px, py, pw, ph, xMax, yMax, yTicks, xFn, yFn) {
  const out = [`<rect x="${px}" y="${py}" width="${pw}" height="${ph}" fill="#0c1424" rx="4"/>`];
  for (let i = 0; i <= yTicks; i++) {
    const v = (yMax * i) / yTicks;
    const gy = yFn(v);
    out.push(
      `<line x1="${px}" y1="${gy.toFixed(1)}" x2="${px + pw}" y2="${gy.toFixed(1)}" stroke="#1e2d48" stroke-width="1"/>`
    );
    const lbl = yMax >= 100 ? Math.round(v).toString() : v.toFixed(yMax >= 20 ? 0 : 1);
    out.push(
      `<text x="${px - 8}" y="${(gy + 4).toFixed(1)}" text-anchor="end" fill="#94a3b8" font-size="10.5">${lbl}</text>`
    );
  }
  CHAPTER_DEFS.forEach((ch, idx) => {
    const cx0 = xFn(ch.startS);
    const cx1 = xFn(Math.min(ch.endS, xMax));
    if (idx % 2 === 1) {
      out.push(
        `<rect x="${cx0.toFixed(1)}" y="${py}" width="${Math.max(0, cx1 - cx0).toFixed(1)}" height="${ph}" fill="#17243c" opacity="0.32"/>`
      );
    }
    if (idx > 0) {
      out.push(
        `<line x1="${cx0.toFixed(1)}" y1="${py}" x2="${cx0.toFixed(1)}" y2="${py + ph}" stroke="#334a6e" stroke-width="1" stroke-dasharray="4 4"/>`
      );
    }
    out.push(
      `<text x="${((cx0 + cx1) * 0.5).toFixed(1)}" y="${py + ph + 16}" text-anchor="middle" fill="#64748b" font-size="9.5">${escXml(ch.label)}</text>`
    );
  });
  return out;
}

function renderRefLines(px, pw, yMax, refs, yFn) {
  const out = [];
  for (const r of refs) {
    if (!Number.isFinite(r.value) || r.value > yMax) continue;
    const ry = yFn(r.value);
    out.push(
      `<line x1="${px}" y1="${ry.toFixed(1)}" x2="${px + pw}" y2="${ry.toFixed(1)}" stroke="${r.color}" stroke-width="1.4" stroke-dasharray="6 4"/>`
    );
    const ty = r.labelPos === 'below' ? ry + 13 : ry - 5;
    const tx = r.align === 'left' ? px + 6 : px + pw - 6;
    const anchor = r.align === 'left' ? 'start' : 'end';
    out.push(
      `<text x="${tx}" y="${ty.toFixed(1)}" text-anchor="${anchor}" fill="${r.color}" font-size="10" font-weight="600">${escXml(r.label)}</text>`
    );
  }
  return out;
}

function renderBaselineLines(series, baselineSamples, xFn, yFn) {
  if (!baselineSamples?.length) return [];
  const out = [];
  for (const sr of series.filter((s) => s.showBaseline)) {
    for (const pts of buildPolyline(baselineSamples, xFn, yFn, sr.valueFn)) {
      out.push(
        `<polyline fill="none" stroke="#94a3b8" stroke-opacity="0.55" stroke-width="1.5" stroke-dasharray="4 3" points="${pts}"/>`
      );
    }
  }
  return out;
}

function renderSeriesLines(series, samples, xFn, yFn) {
  const out = [];
  for (const sr of series) {
    const dash = sr.dash ? ` stroke-dasharray="${sr.dash}"` : '';
    for (const pts of buildPolyline(samples, xFn, yFn, sr.valueFn)) {
      out.push(
        `<polyline fill="none" stroke="${sr.color}" stroke-width="${sr.width ?? 2.2}" stroke-linejoin="round" stroke-linecap="round"${dash} points="${pts}"/>`
      );
    }
  }
  return out;
}

function renderPanelSeriesAndRefs(px, pw, yMax, refs, series, samples, baselineSamples, xFn, yFn) {
  return [
    ...renderRefLines(px, pw, yMax, refs, yFn),
    ...renderBaselineLines(series, baselineSamples, xFn, yFn),
    ...renderSeriesLines(series, samples, xFn, yFn),
  ];
}

function renderPeakAnnotation(peakMarker, px, py, pw, ph, xFn, yFn) {
  if (!peakMarker || !Number.isFinite(peakMarker.s) || !Number.isFinite(peakMarker.val)) return [];
  const mx = xFn(peakMarker.s);
  const my = yFn(peakMarker.val);
  const anchorRight = mx > px + pw * 0.62;
  const lxBox = anchorRight ? Math.max(px + 6, mx - 188) : Math.min(px + pw - 190, mx + 10);
  const lyBox = Math.max(py + 6, Math.min(py + ph - 30, my - 18));
  return [
    `<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="4.5" fill="#fb7185" stroke="#0b1220" stroke-width="1.5"/>`,
    `<rect x="${lxBox.toFixed(1)}" y="${lyBox.toFixed(1)}" width="182" height="22" rx="4" fill="#0b1220" fill-opacity="0.88" stroke="#fb7185" stroke-width="1"/>`,
    `<text x="${(lxBox + 91).toFixed(1)}" y="${(lyBox + 14.5).toFixed(1)}" text-anchor="middle" fill="#fda4af" font-size="10" font-weight="600">${escXml(peakMarker.label)}</text>`,
  ];
}

function renderPanel({
  x,
  y,
  w,
  h,
  title,
  unit,
  xMax,
  yMax,
  yTicks = 4,
  samples,
  baselineSamples,
  series,
  refs = [],
  peakMarker = null,
}) {
  const padL = 56;
  const padR = 20;
  const padT = 56;
  const padB = 34;
  const px = x + padL;
  const py = y + padT;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const xFn = (s) => px + Math.max(0, Math.min(1, s / xMax)) * pw;
  const yFn = (v) => py + ph - Math.max(0, Math.min(1, v / yMax)) * ph;

  const out = [
    `<g>`,
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="#111a2c" stroke="#22314d" stroke-width="1"/>`,
    `<text x="${x + 18}" y="${y + 24}" fill="#f1f5f9" font-size="14" font-weight="700">${escXml(title)}</text>`,
    `<text x="${x + w - 18}" y="${y + 24}" text-anchor="end" fill="#64748b" font-size="11">${escXml(unit)}</text>`,
  ];
  let lx = x + 18;
  for (const sr of series) {
    const dash = sr.dash ? ` stroke-dasharray="${sr.dash}"` : '';
    out.push(
      `<line x1="${lx}" y1="${y + 41}" x2="${lx + 16}" y2="${y + 41}" stroke="${sr.color}" stroke-width="${sr.width ?? 2.2}"${dash}/>`
    );
    out.push(`<text x="${lx + 21}" y="${y + 45}" fill="#cbd5e1" font-size="11">${escXml(sr.label)}</text>`);
    lx += Math.max(82, sr.label.length * 6.5 + 34);
  }
  out.push(...renderGridAndChapters(px, py, pw, ph, xMax, yMax, yTicks, xFn, yFn));
  out.push(...renderPanelSeriesAndRefs(px, pw, yMax, refs, series, samples, baselineSamples, xFn, yFn));
  out.push(...renderPeakAnnotation(peakMarker, px, py, pw, ph, xFn, yFn));
  out.push(`<text x="${px}" y="${py + ph + 28}" fill="#475569" font-size="9">0m</text>`);
  out.push(
    `<text x="${px + pw}" y="${py + ph + 28}" text-anchor="end" fill="#475569" font-size="9">${Math.round(xMax)}m</text>`
  );
  out.push(`</g>`);
  return out.join('\n');
}

export function buildWalkthroughSvg(report, baselineReport = null) {
  const W = 1600;
  const H = 1120;
  const samples = report.samples || [];
  const baseSamples = baselineReport?.samples || null;
  const sum = report.summary || {};
  const worst = report.worstHotspot;
  const xMax = Math.max(3580, Math.ceil(report.config?.maxS || 3580));

  const maxFpsSeen = Math.max(
    65,
    ...samples.map((s) => (Number.isFinite(s.fps) ? s.fps : 0)),
    ...(baseSamples || []).map((s) => (Number.isFinite(s.fps) ? s.fps : 0))
  );
  const fpsYMax = niceCeil(Math.min(180, maxFpsSeen * 1.12), 20);

  const maxMsSeen = Math.max(
    18,
    ...samples.map((s) => Math.max(s.gpuTotalMs || 0, s.gpuSceneMs || 0, s.cpuWorkMs || 0)),
    ...(baseSamples || []).map((s) => Math.max(s.gpuTotalMs || 0, s.gpuSceneMs || 0, s.cpuWorkMs || 0))
  );
  const msYMax = niceCeil(maxMsSeen * 1.18, 4);

  const maxTrisK = Math.max(LEGACY_FLORA_TRIS_K + 20, ...samples.map((s) => (s.totalTris || 0) / 1000));
  const trisYMax = niceCeil(maxTrisK * 1.12, 50);

  const maxDcNodes = Math.max(40, ...samples.map((s) => Math.max(s.drawCalls || 0, s.qtNodes || 0)));
  const dcYMax = niceCeil(maxDcNodes * 1.18, 20);

  const peakMs = worst && Number.isFinite(worst.gpuTotalMs) ? worst.gpuTotalMs : null;
  const peakMarker =
    peakMs !== null
      ? {
          s: worst.s,
          val: peakMs,
          label: `Peak ${peakMs.toFixed(1)}ms @ s=${Math.round(worst.s)}m`,
        }
      : null;

  const pW = 758;
  const pH = 420;
  const leftX = 32;
  const rightX = 810;
  const topY = 92;
  const botY = 532;

  const modeBadge = report.config?.quadtree ? 'F2 Profiler + F8 Quadtree ON' : 'F2 Profiler ON (F8 OFF)';
  const baseBadge = baselineReport ? ' · Baseline Overlay ON' : '';
  const gpuShort = String(report.env?.gpuRenderer || 'Vulkan')
    .replace(/^ANGLE\s*\([^,]+,\s*/i, '')
    .replace(/,\s*Intel open-source.*$/i, '')
    .replace(/\s*\(0x[0-9a-fA-F]+\)\s*$/i, '')
    .replace(/\)\s*$/, '')
    .trim()
    .slice(0, 64);

  const kpis = [
    { k: 'FPS p50 / p95', v: `${fmtNum(sum.fpsP50, 1)} / ${fmtNum(sum.fpsP95, 1)}`, c: '#38bdf8' },
    { k: '1% Low (avg/min)', v: `${fmtNum(sum.fps1LowAvg, 1)} / ${fmtNum(sum.fps1LowMin, 1)}`, c: '#f59e0b' },
    {
      k: 'GPU Scene p50/p95',
      v: `${fmtNum(sum.gpuSceneP50, 2)} / ${fmtNum(sum.gpuSceneP95, 2)} ms`,
      c: '#22d3ee',
    },
    {
      k: 'GPU Total p50/p95',
      v: `${fmtNum(sum.gpuTotalP50, 2)} / ${fmtNum(sum.gpuTotalP95, 2)} ms`,
      c: '#fb7185',
    },
    { k: 'Peak Tris', v: `${sum.totalTrisMax ? (sum.totalTrisMax / 1000).toFixed(1) + 'k' : '—'}`, c: '#e2e8f0' },
    { k: 'Peak Draw Calls', v: `${sum.drawCallsMax ?? '—'}`, c: '#38bdf8' },
    { k: 'VRAM Max', v: `${fmtNum(sum.vramMbMax, 1)} MB`, c: '#a78bfa' },
    {
      k: 'glError',
      v: `${report.env?.glError === 0 ? '0 (OK)' : (report.env?.glError ?? '—')}`,
      c: report.env?.glError === 0 ? '#34d399' : '#fb7185',
    },
  ];

  const kpiW = (W - 64 - 7 * 10) / 8;
  let kpiNodes = '';
  for (let i = 0; i < kpis.length; i++) {
    const item = kpis[i];
    const kx = 32 + i * (kpiW + 10);
    kpiNodes +=
      `<rect x="${kx.toFixed(1)}" y="978" width="${kpiW.toFixed(1)}" height="92" rx="10" fill="#111a2c" stroke="#22314d" stroke-width="1"/>\n` +
      `<text x="${(kx + 14).toFixed(1)}" y="1008" fill="#64748b" font-size="11" font-weight="600">${escXml(item.k)}</text>\n` +
      `<text x="${(kx + 12).toFixed(1)}" y="1044" fill="${escXml(item.c)}" font-size="15.5" font-weight="700">${escXml(item.v)}</text>\n`;
  }

  const panels = [
    renderPanel({
      x: leftX,
      y: topY,
      w: pW,
      h: pH,
      title: 'FPS & 1% Low Frame Pacing',
      unit: 'FPS (↑)',
      xMax,
      yMax: fpsYMax,
      samples,
      baselineSamples: baseSamples,
      series: [
        { label: 'FPS', color: '#38bdf8', width: 2.4, valueFn: (s) => s.fps, showBaseline: true },
        { label: '1% Low FPS', color: '#f59e0b', width: 2.0, valueFn: (s) => s.fps1Low, showBaseline: false },
      ],
      refs: [{ value: 60, color: '#22c55e', label: '60 FPS target', align: 'right', labelPos: 'above' }],
    }),
    renderPanel({
      x: rightX,
      y: topY,
      w: pW,
      h: pH,
      title: 'GPU & CPU Pass Times',
      unit: 'ms (↓)',
      xMax,
      yMax: msYMax,
      samples,
      baselineSamples: baseSamples,
      series: [
        { label: 'GPU Total', color: '#fb7185', width: 2.3, valueFn: (s) => s.gpuTotalMs, showBaseline: true },
        { label: 'GPU Scene', color: '#22d3ee', width: 2.1, valueFn: (s) => s.gpuSceneMs, showBaseline: false },
        { label: 'CPU Work', color: '#a78bfa', width: 1.9, valueFn: (s) => s.cpuWorkMs, showBaseline: false },
      ],
      refs: [
        { value: 16.67, color: '#ef4444', label: '16.67 ms (60 Hz budget)', align: 'left', labelPos: 'above' },
      ],
      peakMarker,
    }),
    renderPanel({
      x: leftX,
      y: botY,
      w: pW,
      h: pH,
      title: 'Primitives / Triangles',
      unit: 'k tris (↓)',
      xMax,
      yMax: trisYMax,
      samples,
      baselineSamples: baseSamples,
      series: [
        {
          label: 'Total WebGL',
          color: '#e2e8f0',
          width: 2.3,
          valueFn: (s) => (Number.isFinite(s.totalTris) ? s.totalTris / 1000 : null),
          showBaseline: true,
        },
        {
          label: 'Flora QT Active',
          color: '#34d399',
          width: 2.1,
          valueFn: (s) => (Number.isFinite(s.floraActiveTris) ? s.floraActiveTris / 1000 : null),
          showBaseline: false,
        },
        {
          label: 'Terrain CDLOD',
          color: '#f59e0b',
          width: 1.9,
          valueFn: (s) => (Number.isFinite(s.qtTris) ? s.qtTris / 1000 : null),
          showBaseline: false,
        },
      ],
      refs: [
        {
          value: LEGACY_FLORA_TRIS_K,
          color: '#94a3b8',
          label: 'Legacy unculled flora (206.5k)',
          align: 'left',
          labelPos: 'above',
        },
      ],
    }),
    renderPanel({
      x: rightX,
      y: botY,
      w: pW,
      h: pH,
      title: 'Draw Calls & CDLOD Active Nodes',
      unit: 'count (↓)',
      xMax,
      yMax: dcYMax,
      samples,
      baselineSamples: baseSamples,
      series: [
        {
          label: 'Total Draw Calls',
          color: '#38bdf8',
          width: 2.3,
          valueFn: (s) => s.drawCalls,
          showBaseline: true,
        },
        { label: 'Flora DC', color: '#34d399', width: 2.0, valueFn: (s) => s.floraDC, showBaseline: false },
        { label: 'CDLOD Nodes', color: '#fb923c', width: 2.0, valueFn: (s) => s.qtNodes, showBaseline: false },
      ],
      refs: [],
    }),
  ].join('\n');

  const subtitle = `${VIEWPORT.width}×${VIEWPORT.height} Vulkan · ${gpuShort} · ${samples.length} samples · ${fmtNum(report.env?.durationSec, 1)}s @ ${report.config?.speed ?? 1}× · ${modeBadge}${baseBadge}`;
  const footer = `Iron Bastion S4 Walkthrough Profiler · commit ${report.env?.gitCommit || 'local'} · generated ${report.generatedAt} · dashed grey curves = baseline when provided`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="DejaVu Sans, Inter, Liberation Sans, Arial, sans-serif">
  <rect width="${W}" height="${H}" fill="#0b1220"/>
  <rect x="0" y="0" width="${W}" height="6" fill="#0ea5e9"/>
  <text x="32" y="42" fill="#f8fafc" font-size="25" font-weight="800">Iron Bastion — Sector 04 Full Walkthrough Telemetry</text>
  <text x="32" y="68" fill="#94a3b8" font-size="13">${escXml(subtitle)}</text>
  <text x="${W - 32}" y="42" text-anchor="end" fill="#38bdf8" font-size="13" font-weight="700">s = 0 → ${Math.round(report.env?.endS || 3550)} m</text>
  <text x="${W - 32}" y="66" text-anchor="end" fill="#64748b" font-size="11.5">Worst GPU: ${worst && Number.isFinite(worst.gpuTotalMs) ? `${worst.gpuTotalMs.toFixed(2)} ms (${worst.chapter} @ ${Math.round(worst.s)}m)` : '—'}</text>
  ${panels}
  ${kpiNodes}
  <text x="32" y="1096" fill="#475569" font-size="11">${escXml(footer)}</text>
</svg>
`;
}

function buildContactSheet(pngPaths, outJpgPath) {
  let lastSize = 0;
  for (const q of [6, 8, 10, 13, 16]) {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        pngPaths[0],
        '-i',
        pngPaths[1],
        '-i',
        pngPaths[2],
        '-i',
        pngPaths[3],
        '-filter_complex',
        '[0:v]scale=760:428[v0];[1:v]scale=760:428[v1];[2:v]scale=760:428[v2];[3:v]scale=760:428[v3];[v0][v1]hstack=inputs=2[top];[v2][v3]hstack=inputs=2[bot];[top][bot]vstack=inputs=2[out]',
        '-map',
        '[out]',
        '-frames:v',
        '1',
        '-q:v',
        String(q),
        outJpgPath,
      ],
      { stdio: 'pipe' }
    );
    lastSize = fs.statSync(outJpgPath).size;
    if (lastSize <= 280 * 1024) break;
  }
  return lastSize;
}

async function capturePng(call, outPath) {
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
}

async function captureMilestoneKeyframes(
  session,
  evalAsync,
  outDir,
  quadtree,
  probeGpuBurst = false,
  maxS = 3570
) {
  const kfPaths = [];
  const gpuBurstByChapter = {};
  const scaleRatio = maxS > 3800 ? maxS / 3570 : 1;
  for (const stop of MILESTONE_STOPS) {
    const targetStopS = Math.round(stop.s * scaleRatio);
    await evalAsync(`(() => {
      const g = window.__IRON_BASTION__;
      const s4 = window.__IRON_BASTION_S4__;
      const tl = window.__IRON_BASTION_S4_TIMELINE__;
      g.toggleProfiler(true);
      s4.setQuadtreeDebug(${quadtree ? 'true' : 'false'});
      tl.setPaused(true);
      tl.seekToS(${targetStopS});
    })()`);
    await waitFrames(session.call, 8);
    if (probeGpuBurst) {
      gpuBurstByChapter[stop.label] = await evalAsync(`(() => {
        const g = window.__IRON_BASTION__;
        const s4 = window.__IRON_BASTION_S4__;
        const gl = g.renderer.getContext();
        const flora = s4?.islandGroup?.getObjectByName?.('S4_FarCry6_Foliage_Group') || null;
        const syncPx = new Uint8Array(4);
        const measure = (iters) => {
          for (let i = 0; i < 3; i++) g.postfx.render();
          gl.finish();
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, syncPx);
          const t0 = performance.now();
          for (let i = 0; i < iters; i++) g.postfx.render();
          gl.finish();
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, syncPx);
          return Number(((performance.now() - t0) / iters).toFixed(3));
        };
        g.stopLoop();
        const fullMs = measure(12);
        let noFloraMs = null;
        if (flora) {
          const prevVis = flora.visible;
          flora.visible = false;
          noFloraMs = measure(12);
          flora.visible = prevVis;
        }
        g.startLoop();
        return {
          fullMs,
          noFloraMs,
          floraDeltaMs: noFloraMs !== null ? Number((fullMs - noFloraMs).toFixed(3)) : null,
          floraSharePct:
            noFloraMs !== null && fullMs > 0 ? Number((((fullMs - noFloraMs) / fullMs) * 100).toFixed(1)) : null,
        };
      })()`);
    }
    const outPng = path.join(outDir, stop.file);
    await capturePng(session.call, outPng);
    kfPaths.push(outPng);
  }
  const contactSheetPath = path.join(outDir, 's4_walkthrough_keyframes.jpg');
  const contactSheetBytes = buildContactSheet(kfPaths, contactSheetPath);
  return { kfPaths, contactSheetPath, contactSheetBytes, gpuBurstByChapter };
}

function startAndroidScreenrecord(serial, outLocalMp4, maxSec = 70) {
  const remotePath = `/sdcard/Download/ib_s4_adb_${Date.now()}.mp4`;
  const proc = spawn(
    'adb',
    ['-s', serial, 'shell', 'screenrecord', '--bit-rate', '10000000', '--time-limit', String(maxSec), remotePath],
    { stdio: 'ignore' }
  );
  return {
    stopAndPull: async () => {
      try {
        proc.kill('SIGINT');
      } catch {}
      await waitProcessExit(proc, 4000);
      try {
        adbCmd(serial, ['shell', 'pkill -INT screenrecord'], { allowFail: true, timeout: 4000 });
      } catch {}
      // sleep-allow: allow Android screenrecord to flush MP4 moov atom before adb pull
      await new Promise((r) => setTimeout(r, 800));
      let saved = null;
      try {
        adbCmd(serial, ['pull', remotePath, outLocalMp4], { timeout: 30000 });
        if (fs.existsSync(outLocalMp4) && fs.statSync(outLocalMp4).size > 1024) saved = outLocalMp4;
      } catch {}
      adbCmd(serial, ['shell', 'rm', '-f', remotePath], { allowFail: true, timeout: 5000 });
      return saved;
    },
  };
}

async function openWalkthroughSession(opts, port, quadtree, s4Scale = 1) {
  const scaleQ = s4Scale > 1 ? `&s4Scale=${s4Scale}` : '';
  if (opts.adb) {
    const serial = detectAdbSerial(typeof opts.serial === 'string' ? opts.serial : null);
    const browser =
      typeof opts.browser === 'string' ? opts.browser : process.env.ANDROID_BROWSER || 'com.brave.browser';
    const androidBefore = readAndroidTelemetry(serial);
    const query = `demo=s4-island&noattract=1${quadtree ? '&quadtreeDebug=1' : ''}${scaleQ}`;
    const session = await openAndroidSession({ serial, browser, httpPort: port, query, wakeDisplay: true });
    return { session, serial, browser, androidBefore };
  }
  const url = `http://127.0.0.1:${port}/index.html?demo=s4-island&noattract=1${quadtree ? '&quadtreeDebug=1' : ''}${scaleQ}`;
  const extraFlags = ['--autoplay-policy=no-user-gesture-required', '--mute-audio'];
  if (opts['no-vsync']) extraFlags.push('--disable-frame-rate-limit', '--disable-gpu-vsync');
  const session = await openSession(url, 'S4_WALKTHROUGH', VIEWPORT, {
    gpu: 'vulkan',
    extraFlags,
  });
  return { session, serial: null, browser: 'desktop-chromium', androidBefore: null };
}

function parseOptionalNumber(raw, fallback) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function parseWalkthroughConfig(opts) {
  const outDir = path.resolve(String(opts['out-dir'] || DEFAULT_OUT_DIR));
  const port = Number(opts.port || DEFAULT_PORT);
  const speed = Math.max(0.25, Number(opts.speed || DEFAULT_SPEED));
  const runs = Math.max(1, Math.min(15, Number.parseInt(String(opts.runs || '1'), 10) || 1));
  const quadtree = String(opts.quadtree ?? '1') !== '0';
  const isAdb = Boolean(opts.adb);
  const preset = typeof opts.preset === 'string' ? opts.preset.toUpperCase() : null;
  const recordVideo = Boolean(opts['record-video']) && isAdb;
  const maxGradeDriftPct = parseOptionalNumber(opts['max-grade-drift'], 3.0);
  const allowDrift = Boolean(opts['allow-drift']);
  const noVsync = Boolean(opts['no-vsync']);
  const lockRes = Boolean(opts['lock-res']);
  const warmupRuns = Math.max(
    0,
    Number.parseInt(String(opts['warmup-runs'] ?? (noVsync && runs > 1 ? '1' : '0')), 10) || 0
  );
  const interleaveQuery = typeof opts['interleave-query'] === 'string' ? opts['interleave-query'] : null;
  const interleaveUrlB = typeof opts['interleave-url-b'] === 'string' ? opts['interleave-url-b'] : null;
  const substageGpu = Boolean(opts['substage-gpu']);
  const s4Scale = Math.max(1, Math.min(5, parseOptionalNumber(opts['s4-scale'], 1)));
  const baselinePath = typeof opts.baseline === 'string' ? path.resolve(opts.baseline) : null;
  const baselineReport =
    baselinePath && fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf8')) : null;
  return {
    outDir,
    port,
    speed,
    runs,
    quadtree,
    isAdb,
    preset,
    recordVideo,
    maxGradeDriftPct,
    allowDrift,
    noVsync,
    lockRes,
    warmupRuns,
    interleaveQuery,
    interleaveUrlB,
    substageGpu,
    s4Scale,
    baselinePath,
    baselineReport,
  };
}

function resolveInterleaveUrls(port, quadtree, interleaveUrlB, interleaveQuery) {
  const baseQuery = `demo=s4-island&noattract=1${quadtree ? '&quadtreeDebug=1' : ''}`;
  const urlA = `http://127.0.0.1:${port}/index.html?${baseQuery}`;
  if (interleaveUrlB) {
    const urlB = /^https?:\/\//i.test(interleaveUrlB)
      ? interleaveUrlB
      : `http://127.0.0.1:${port}/${interleaveUrlB.replace(/^\/+/, '')}`;
    return { urlA, urlB };
  }
  const extra = String(interleaveQuery || '').replace(/^[?&]+/, '');
  return { urlA, urlB: extra ? `${urlA}&${extra}` : urlA };
}

function summarizeRunResult(res) {
  const gpuRows = res.frameGpuSamples || [];
  const s = summarizeGroup(res.samples || [], gpuRows);
  const ch = {};
  for (const c of CHAPTER_DEFS) {
    ch[c.id] = summarizeGroup(
      (res.samples || []).filter((row) => row.chapter === c.id),
      gpuRows.filter((row) => row.chapter === c.id)
    );
  }
  return { ...res, summary: s, chapters: ch };
}

async function prepareWalkthroughPage(session, evalAsync, { speed, quadtree, preset, isAdb, lockRes }) {
  await waitUntil(
    session.evalJS,
    'Boolean(window.__IRON_BASTION__ && window.__IRON_BASTION_S4__ && window.__IRON_BASTION_S4_TIMELINE__)',
    { label: 'S4 island & timeline ready', timeoutMs: isAdb ? 60000 : 35000 }
  );
  await applyWalkthroughPreset(session, evalAsync, preset);
  return evalAsync(`(async () => {
    const g = window.__IRON_BASTION__;
    const s4 = window.__IRON_BASTION_S4__;
    const tl = window.__IRON_BASTION_S4_TIMELINE__;
    const gl = g.renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    try {
      if (g.settings) {
        g.settings.volMaster = 0;
        g.settings.volBgm = 0;
        g.settings.volSfx = 0;
        if (${lockRes ? 'true' : 'false'}) {
          g.settings.fpsFloor = 0;
          g.settings.resScale = 100;
          g.settings.resCeiling = 100;
          if (typeof g.postfx?.resizeRenderer === 'function') g.postfx.resizeRenderer();
          else g.postfx?.setDynamicScale?.(100);
        }
      }
      if (g.sound) {
        if (typeof g.sound.muted === 'boolean' && !g.sound.muted) g.sound.toggleMute?.();
        g.sound.ctx?.suspend?.().catch?.(() => {});
        if (g.sound.master?.gain) g.sound.master.gain.value = 0;
      }
    } catch {}
    s4.setQuadtreeDebug(${quadtree ? 'true' : 'false'});
    g.toggleProfiler(true);
    try { await g.ensureVramAudit?.(); } catch {}
    tl.setLoop(false);
    tl.setSpeed(${speed});
    tl.seekToS(0);
    tl.setPaused(false);
    const st = tl.getState();
    const sz = g.postfx?.getInternalSize?.() || null;
    return {
      resolution: window.innerWidth + 'x' + window.innerHeight,
      internalResolution: sz ? sz.width + 'x' + sz.height : null,
      activePreset: g.settings?.qualityPreset || null,
      gpuRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      timerExt: Boolean(gl.getExtension('EXT_disjoint_timer_query_webgl2')),
      maxS: st.maxS,
    };
  })()`);
}

async function executeInterleavedRuns(session, evalAsync, runPass, cfg) {
  for (let w = 0; w < (cfg.warmupRuns || 0); w++) {
    const wr = summarizeRunResult(await runPass());
    console.log(
      `[S4_WALKTHROUGH] WARMUP ${w + 1}/${cfg.warmupRuns} (discarded PL2 burn-in) gpuScene=${wr.summary.gpuSceneP50}ms gpuGrade=${wr.summary.gpuGradeP50}ms`
    );
  }
  const blocks = Math.max(1, Math.floor(cfg.runs / 2));
  const schedule = buildInterleavedSchedule(blocks);
  const urls = resolveInterleaveUrls(cfg.port, cfg.quadtree, cfg.interleaveUrlB, cfg.interleaveQuery);
  const armAResults = [];
  const armBResults = [];
  for (let i = 0; i < schedule.length; i++) {
    const arm = schedule[i];
    if (i > 0) {
      const targetUrl = arm === 'A' ? urls.urlA : urls.urlB;
      await session.call('Page.navigate', { url: targetUrl });
      await prepareWalkthroughPage(session, evalAsync, cfg);
      await waitFrames(session.call, 30);
    }
    const res = summarizeRunResult(await runPass());
    (arm === 'A' ? armAResults : armBResults).push(res);
    console.log(
      `[S4_WALKTHROUGH] ABBA ${i + 1}/${schedule.length} (${arm}) gpuScene=${res.summary.gpuSceneP50}ms gpuGrade=${res.summary.gpuGradeP50}ms perFrameGpu=${res.summary.perFrameGpuCount} disjoint=${res.disjointEvents}`
    );
  }
  const interleavedAB = summarizeInterleavedAB(armAResults, armBResults, schedule, urls, cfg.maxGradeDriftPct);
  return { runResults: armAResults, allResults: [...armAResults, ...armBResults], interleavedAB };
}

async function executeStandardRuns(runPass, runs, warmupRuns = 0) {
  for (let w = 0; w < warmupRuns; w++) {
    const wr = summarizeRunResult(await runPass());
    console.log(
      `[S4_WALKTHROUGH] WARMUP ${w + 1}/${warmupRuns} (discarded PL2 burn-in) gpuScene=${wr.summary.gpuSceneP50}ms gpuGrade=${wr.summary.gpuGradeP50}ms`
    );
  }
  const runResults = [];
  for (let r = 0; r < runs; r++) {
    const res = summarizeRunResult(await runPass());
    runResults.push(res);
    if (runs > 1) {
      console.log(
        `[S4_WALKTHROUGH] RUN ${r + 1}/${runs} gpuScene=${res.summary.gpuSceneP50}ms gpuGrade=${res.summary.gpuGradeP50}ms gpuTotal=${res.summary.gpuTotalP50}ms fps=${res.summary.fpsAvg} perFrameGpu=${res.summary.perFrameGpuCount} disjoint=${res.disjointEvents}`
      );
    }
  }
  return { runResults, allResults: runResults, interleavedAB: null };
}

export function assertProtocolValidity(cfg, multiRun, interleavedAB) {
  if (cfg.allowDrift) return;
  if (interleavedAB && !interleavedAB.protocolValid) {
    const reason =
      interleavedAB.protocolReason ||
      `DVFS grade drift ${interleavedAB.gradeDriftPct}% > ${cfg.maxGradeDriftPct}%`;
    throw new Error(
      `[S4_WALKTHROUGH] PROTOCOL INVALID: ABBA ${reason} (rerun or pass --allow-drift for diagnostics)`
    );
  }
  if (cfg.runs > 1 && multiRun && !multiRun.protocolValid) {
    const reason =
      multiRun.protocolReason || `DVFS grade drift ${multiRun.gradeDriftPct}% > ${cfg.maxGradeDriftPct}%`;
    throw new Error(`[S4_WALKTHROUGH] PROTOCOL INVALID: ${reason} (rerun or pass --allow-drift for diagnostics)`);
  }
}

async function runSubstageGpuBreakdown(evalAsync, speed, passes = 1, maxS = 3570) {
  const keys = ['terrain', 'vegetation', 'ocean', 'shoreCollar', 'boulders', 'skyOther', 'sumAll'];
  const scaleRatio = maxS > 3800 ? maxS / 3570 : 1;
  const summarizeSub = (rows) => {
    const out = { frames: rows.length };
    for (const k of keys) {
      const vals = rows.map((r) => r[k]).filter((v) => typeof v === 'number' && Number.isFinite(v));
      out[k] = { p50: statNum(vals, 'p50', 3), p95: statNum(vals, 'p95', 3), avg: statNum(vals, 'avg', 3) };
    }
    return out;
  };
  const caps = await evalAsync(`(() => {
    const g = window.__IRON_BASTION__;
    const gl = g.renderer.getContext();
    const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const vram = g.auditVram?.() || null;
    return {
      timeElapsedBits: timerExt ? gl.getQuery(timerExt.TIME_ELAPSED_EXT, timerExt.QUERY_COUNTER_BITS_EXT) : 0,
      timestampBits: timerExt ? gl.getQuery(timerExt.TIMESTAMP_EXT, timerExt.QUERY_COUNTER_BITS_EXT) : 0,
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxVertexTexUnits: gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS),
      maxFragTexUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
      maxArrayTexLayers: gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS),
      extFloatLinear: Boolean(gl.getExtension('OES_texture_float_linear')),
      extHalfFloatLinear: Boolean(gl.getExtension('OES_texture_half_float_linear')),
      extColorBufFloat: Boolean(gl.getExtension('EXT_color_buffer_float')),
      extColorBufHalfFloat: Boolean(gl.getExtension('EXT_color_buffer_half_float')),
      extFloatBlend: Boolean(gl.getExtension('EXT_float_blend')),
      msaa: g.postfx?.getEffectiveMsaa?.() ?? null,
      bloomMode: g.postfx?.getBloomMode?.() ?? null,
      vramAudit: vram ? {
        totalMB: Number(vram.totalMB.toFixed(2)),
        texturesMB: Number(((vram.texturesBytes || 0) / 1048576).toFixed(2)),
        renderTargetsMB: Number(((vram.renderTargetsBytes || 0) / 1048576).toFixed(2)),
        geometriesMB: Number(((vram.geometriesBytes || 0) / 1048576).toFixed(2)),
        warnings: (vram.warnings || []).length,
      } : null,
    };
  })()`);
  const allRows = [];
  let bucketMeshNames = null;
  let glError = 0;
  let disjoint = 0;
  const passTimeoutMs = Math.max(45000, Math.ceil((65000 * scaleRatio) / speed + 15000));
  for (let p = 0; p < passes; p++) {
    const res = await evalAsync(`new Promise((resolve) => {
      const g = window.__IRON_BASTION__;
      const s4 = window.__IRON_BASTION_S4__;
      const tl = window.__IRON_BASTION_S4_TIMELINE__;
      const gl = g.renderer.getContext();
      const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      let rootScene = g.scene || null;
      if (!rootScene && s4?.islandGroup) {
        let p = s4.islandGroup;
        while (p?.parent) p = p.parent;
        rootScene = p;
      }
      if (!timerExt || !rootScene) return resolve({ rows: [], glError: 0, disjoint: 0, bucketMeshNames: {}, error: !timerExt ? 'no_timerExt' : 'no_scene' });
      g.toggleProfiler(false);
      const classify = (obj) => {
        const n = obj.name || '';
        if (n === 'S4_CDLOD_Terrain') return 'terrain';
        if (n === 'S4_Shoreline_WaterCollar') return 'shoreCollar';
        if (n.startsWith('S4_Palms') || n.startsWith('S4_Coastal') || n.startsWith('S4_Cirque')) return 'vegetation';
        for (let cur = obj.parent; cur; cur = cur.parent) {
          if (cur.name === 'S4_FarCry6_Foliage_Group') return 'vegetation';
        }
        if (obj.geometry?.userData?.lockedByStage === 's4-island' || obj.renderOrder === 10 || /ocean|water/i.test(n)) {
          return 'ocean';
        }
        if (/boulder|rock/i.test(n) || obj.renderOrder === 6) return 'boulders';
        return 'skyOther';
      };
      const maxSVal = Number(tl.getState().maxS || 3570);
      const chScale = maxSVal > 3800 ? maxSVal / 3570 : 1;
      const chapterOf = (s) => {
        const sn = s / chScale;
        return sn < 1000 ? 'Horizon' : sn < 2300 ? 'Approche' : sn < 2760 ? 'Rivage' : sn < 3050 ? 'Plage' : 'Cirque';
      };
      const savedHooks = [];
      const frameMap = new Map();
      const pendingQ = [];
      const completed = [];
      const names = { terrain: new Set(), vegetation: new Set(), ocean: new Set(), shoreCollar: new Set(), boulders: new Set(), skyOther: new Set() };
      let activeQ = null;
      let frameId = 0;
      let prevId = 0;
      let measureThisFrame = false;
      let warm = 8;
      let started = false;
      let draining = false;
      let drainTicks = 0;
      let firstErr = 0;
      let disjCount = 0;
      const startNow = performance.now();
      const targetS = maxSVal > 3800 ? Math.max(100, maxSVal - 25) : Math.min(${TARGET_END_S}, Math.max(100, maxSVal - 8));
      const finalizeFrame = (rec) => {
        rec.sumAll = rec.terrain + rec.vegetation + rec.ocean + rec.shoreCollar + rec.boulders + rec.skyOther;
        completed.push(rec);
        frameMap.delete(rec.id);
      };
      const pollQ = () => {
        const d = gl.getParameter(timerExt.GPU_DISJOINT_EXT);
        while (pendingQ.length && gl.getQueryParameter(pendingQ[0].q, gl.QUERY_RESULT_AVAILABLE)) {
          const item = pendingQ.shift();
          if (d) disjCount++;
          else {
            const ms = gl.getQueryParameter(item.q, gl.QUERY_RESULT) / 1e6;
            const rec = frameMap.get(item.id);
            if (rec) {
              rec[item.bucket] += ms;
              rec.pending--;
              if (rec.closed && rec.pending === 0) finalizeFrame(rec);
            }
          }
          gl.deleteQuery(item.q);
        }
      };
      const attach = () => {
        rootScene.traverse((obj) => {
          if (!(obj.isMesh || obj.isLineSegments || obj.isPoints)) return;
          const bucket = classify(obj);
          const ob = obj.onBeforeRender;
          const oa = obj.onAfterRender;
          savedHooks.push({ obj, ob, oa });
          obj.onBeforeRender = function (r, sc, ca, ge, ma, gr) {
            if (ob) ob.call(this, r, sc, ca, ge, ma, gr);
            if (!measureThisFrame || activeQ || pendingQ.length >= 48) return;
            const hdr = g.postfx?.getHdrRenderTarget?.();
            if (hdr && r.getRenderTarget?.() !== hdr) return;
            const q = gl.createQuery();
            if (!q) return;
            gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
            activeQ = { q, bucket, id: frameId };
            const rec = frameMap.get(frameId);
            if (rec) rec.pending++;
            names[bucket].add(obj.name || ('unnamed:ro=' + obj.renderOrder));
          };
          obj.onAfterRender = function (r, sc, ca, ge, ma, gr) {
            if (activeQ) {
              gl.endQuery(timerExt.TIME_ELAPSED_EXT);
              pendingQ.push(activeQ);
              activeQ = null;
            }
            if (oa) oa.call(this, r, sc, ca, ge, ma, gr);
          };
        });
      };
      const restore = () => {
        measureThisFrame = false;
        if (activeQ) {
          try { gl.endQuery(timerExt.TIME_ELAPSED_EXT); } catch {}
          gl.deleteQuery(activeQ.q);
          activeQ = null;
        }
        for (const h of savedHooks) { h.obj.onBeforeRender = h.ob; h.obj.onAfterRender = h.oa; }
        for (const it of pendingQ) gl.deleteQuery(it.q);
        pendingQ.length = 0;
        g.toggleProfiler(true);
      };
      function tick() {
        try {
          if (warm > 0) { warm--; return void requestAnimationFrame(tick); }
          if (!started) {
            started = true;
            attach();
            tl.setLoop(false);
            tl.setSpeed(${speed});
            tl.seekToS(0);
            tl.setPaused(false);
          }
          if (prevId > 0) {
            const prev = frameMap.get(prevId);
            if (prev) {
              prev.closed = true;
              if (prev.pending === 0) finalizeFrame(prev);
            }
          }
          pollQ();
          const st = tl.getState();
          const s = Number.isFinite(st?.s) ? st.s : 0;
          const err = gl.getError();
          if (err !== 0 && firstErr === 0) firstErr = err;
          const timedOut = performance.now() - startNow >= ${passTimeoutMs};
          if (!draining && (s >= targetS || timedOut)) { draining = true; measureThisFrame = false; tl.setPaused(true); }
          if (draining) {
            drainTicks++;
            if (pendingQ.length === 0 || drainTicks > 24) {
              restore();
              resolve({
                rows: completed.filter((r) => r.sumAll > 0),
                glError: firstErr,
                disjoint: disjCount,
                timedOut,
                endS: Number(s.toFixed(1)),
                bucketMeshNames: Object.fromEntries(Object.entries(names).map(([k, v]) => [k, Array.from(v)])),
              });
              return;
            }
            return void requestAnimationFrame(tick);
          }
          frameId++;
          measureThisFrame = (frameId % 4 === 0) && pendingQ.length < 24;
          if (measureThisFrame) {
            prevId = frameId;
            frameMap.set(frameId, {
              id: frameId, s: Number(s.toFixed(1)), chapter: chapterOf(s),
              terrain: 0, vegetation: 0, ocean: 0, shoreCollar: 0, boulders: 0, skyOther: 0, sumAll: 0,
              pending: 0, closed: false,
            });
          } else {
            prevId = 0;
          }
          requestAnimationFrame(tick);
        } catch (err) {
          restore();
          resolve({ rows: [], glError: firstErr, disjoint: disjCount, error: String(err?.stack || err), bucketMeshNames: {} });
        }
      }
      requestAnimationFrame(tick);
    })`);
    allRows.push(...(res.rows || []));
    bucketMeshNames = res.bucketMeshNames;
    if (res.glError && !glError) glError = res.glError;
    disjoint += res.disjoint || 0;
    console.log(
      `[S4_SUBSTAGE_GPU] pass ${p + 1}/${passes} rows=${res.rows?.length || 0} endS=${res.endS} timedOut=${res.timedOut}`
    );
  }
  const chapters = {};
  for (const c of CHAPTER_DEFS) chapters[c.id] = summarizeSub(allRows.filter((r) => r.chapter === c.id));
  const overall = summarizeSub(allRows);
  console.log(
    `[S4_SUBSTAGE_GPU] frames=${overall.frames} glError=${glError} disjoint=${disjoint} sum=${overall.sumAll.p50}ms | terrain=${overall.terrain.p50}ms veg=${overall.vegetation.p50}ms ocean=${overall.ocean.p50}ms collar=${overall.shoreCollar.p50}ms rocks=${overall.boulders.p50}ms skyOther=${overall.skyOther.p50}ms`
  );
  for (const c of CHAPTER_DEFS) {
    const ch = chapters[c.id];
    console.log(
      `[S4_SUBSTAGE_GPU] ${c.id.padEnd(8)} (n=${ch.frames}) sum=${ch.sumAll.p50}ms | terrain=${ch.terrain.p50}ms veg=${ch.vegetation.p50}ms ocean=${ch.ocean.p50}ms collar=${ch.shoreCollar.p50}ms rocks=${ch.boulders.p50}ms skyOther=${ch.skyOther.p50}ms`
    );
  }
  return { passes, glError, disjoint, caps, bucketMeshNames, overall, chapters };
}

function pickMedianRun(runResults) {
  const ordered = runResults
    .map((r, i) => ({ i, val: Number.isFinite(r.summary.gpuSceneP50) ? r.summary.gpuSceneP50 : 0 }))
    .sort((a, b) => a.val - b.val);
  return runResults[ordered[Math.floor(ordered.length / 2)].i];
}

async function applyWalkthroughPreset(session, evalAsync, preset) {
  if (!preset) return;
  await evalAsync(`(() => {
    const btn = document.querySelector('.preset-btn[data-preset=' + JSON.stringify(${JSON.stringify(preset)}) + ']');
    if (btn) btn.click();
  })()`);
  await waitFrames(session.call, 15);
}

function logWalkthroughSummary(
  collected,
  env,
  summary,
  runs,
  multiRun,
  interleavedAB,
  disjointEventsTotal,
  contactSheetBytes
) {
  const samples = collected.samples || [];
  console.log(
    `[S4_WALKTHROUGH] DONE samples=${samples.length} perFrameGpu=${summary.perFrameGpuCount} dur=${collected.durationSec}s endS=${collected.endS}m res=${env.resolution} glError=${collected.glError} contactSheet=${Math.round(contactSheetBytes / 1024)}KB`
  );
  console.log(
    `[S4_WALKTHROUGH] KPI FPS=${summary.fpsAvg} (p50 ${summary.fpsP50}, 1%L min ${summary.fps1LowMin}) GPU=${summary.gpuSceneP50}/${summary.gpuTotalP50}ms (p95 ${summary.gpuTotalP95}ms, grade=${summary.gpuGradeP50}ms, disjoint=${disjointEventsTotal}) DC=${summary.drawCallsAvg}/${summary.drawCallsMax} TrisSubmitted=${summary.totalTrisAvg}/${summary.totalTrisMax} VRAM=${summary.vramMbMax}MB`
  );
  if (runs > 1 && multiRun) {
    console.log(
      `[S4_WALKTHROUGH] MULTI-RUN (N=${runs}) sceneMed=${multiRun.metrics.gpuSceneP50.median}ms (IQR ${multiRun.metrics.gpuSceneP50.iqr}ms) gradeMed=${multiRun.metrics.gpuGradeP50.median}ms (drift ${multiRun.gradeDriftPct}%/${multiRun.maxGradeDriftPct}%${multiRun.dvfsDriftWarning ? ' WARNING' : ''}) scene/grade=${multiRun.gpuSceneOverGrade.median}x`
    );
  }
  if (interleavedAB) {
    console.log(
      `[S4_WALKTHROUGH] ABBA deltaScene=${interleavedAB.deltaSceneMs}ms (${interleavedAB.deltaScenePct}%) deltaTotal=${interleavedAB.deltaTotalMs}ms drift=${interleavedAB.gradeDriftPct}%/${interleavedAB.maxGradeDriftPct}% valid=${interleavedAB.protocolValid}`
    );
  }
}

async function runWalkthrough(opts) {
  const cfg = parseWalkthroughConfig(opts);
  const { outDir, port, speed, runs, quadtree, isAdb, preset, recordVideo, baselinePath, baselineReport } = cfg;
  const interleaveActive = Boolean(cfg.interleaveQuery || cfg.interleaveUrlB);
  fs.mkdirSync(outDir, { recursive: true });

  const server = await startServeSh(port);
  let session = null;
  let androidRecorder = null;
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    try {
      await androidRecorder?.stopAndPull?.();
      androidRecorder = null;
    } catch {}
    try {
      await session?.close?.();
    } catch {}
    try {
      server?.kill?.('SIGTERM');
      await waitProcessExit(server);
    } catch {}
  };
  const onSignal = (sig) => {
    cleanup().finally(() => process.exit(sig === 'SIGINT' ? 130 : 143));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const evalAsync = async (expression) => {
    const res = await session.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) {
      throw new Error(`evalJS error: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`);
    }
    return res?.result?.value;
  };

  try {
    const opened = await openWalkthroughSession(opts, port, quadtree, cfg.s4Scale);
    session = opened.session;
    const { serial, browser, androidBefore } = opened;
    const videoPath = path.join(outDir, 's4_walkthrough_adb.mp4');
    if (recordVideo && serial)
      androidRecorder = startAndroidScreenrecord(serial, videoPath, Math.ceil(65 / speed + 15));

    const env = await prepareWalkthroughPage(session, evalAsync, cfg);

    // Warm up shaders, GPU timer queries, and CDLOD streaming before rewinding to s=0 for clean measurement
    await waitFrames(session.call, 60);
    await evalAsync(`(() => {
      const tl = window.__IRON_BASTION_S4_TIMELINE__;
      tl.setLoop(false);
      tl.setSpeed(${speed});
      tl.seekToS(0);
      tl.setPaused(false);
    })()`);
    await waitFrames(session.call, 4);

    const timeoutMs = Math.max(90000, Math.ceil(90000 / speed + 10000));
    const runPass = async () => {
      await evalAsync(`(() => {
        const tl = window.__IRON_BASTION_S4_TIMELINE__;
        tl.setLoop(false);
        tl.setSpeed(${speed});
        tl.seekToS(0);
        tl.setPaused(false);
      })()`);
      await waitFrames(session.call, 4);
      return evalAsync(`new Promise((resolve) => {
      const g = window.__IRON_BASTION__;
      const s4 = window.__IRON_BASTION_S4__;
      const tl = window.__IRON_BASTION_S4_TIMELINE__;
      const gl = g.renderer.getContext();
      const samples = [];
      const frameGpuSamples = [];
      window.__S4_WALKTHROUGH_SAMPLES__ = samples;
      const frameTimes = [];
      const startNow = performance.now();
      const disjointStart = Number(g.postfx?.getGpuDisjointCount?.() || 0);
      let lastFrame = startNow;
      let lastSample = startNow - ${SAMPLE_INTERVAL_MS};
      let lastVramAt = -Infinity;
      let cachedVramMb = null;
      let firstNonZeroGlError = 0;
      let lastGpuSig = '';
      const maxSVal = Number(tl.getState().maxS || 3570);
      const targetS = maxSVal > 3800 ? Math.max(100, maxSVal - 25) : Math.min(${TARGET_END_S}, Math.max(100, maxSVal - 8));

      const chScale = maxSVal > 3800 ? maxSVal / 3570 : 1;
      const chapterOf = (s) => {
        const sn = s / chScale;
        if (sn < 1000) return 'Horizon';
        if (sn < 2300) return 'Approche';
        if (sn < 2760) return 'Rivage';
        if (sn < 3050) return 'Plage';
        return 'Cirque';
      };

      function samplePerFrameGpu(s) {
        const gpu = g.postfx?.gpuTimesMs;
        if (!gpu) return;
        const off = gpu.offscreen;
        const scn = gpu.scene;
        const blm = gpu.bloom;
        const grd = gpu.grade;
        if (
          !Number.isFinite(off) &&
          !Number.isFinite(scn) &&
          !Number.isFinite(blm) &&
          !Number.isFinite(grd)
        ) {
          return;
        }
        const sig = off + '|' + scn + '|' + blm + '|' + grd;
        if (sig === lastGpuSig) return;
        lastGpuSig = sig;
        const gpuTotal = Number.isFinite(scn)
          ? (Number.isFinite(off) ? off : 0) +
            scn +
            (Number.isFinite(blm) ? blm : 0) +
            (Number.isFinite(grd) ? grd : 0)
          : null;
        frameGpuSamples.push({
          s: Number(s.toFixed(1)),
          chapter: chapterOf(s),
          gpuOffscreenMs: r2(off),
          gpuSceneMs: r2(scn),
          gpuBloomMs: r2(blm),
          gpuGradeMs: r2(grd),
          gpuTotalMs: r2(gpuTotal),
        });
      }

      function readVram(now) {
        if (now - lastVramAt < 1500 && cachedVramMb !== null) return cachedVramMb;
        lastVramAt = now;
        try {
          const v = g.auditVram?.();
          if (v && Number.isFinite(v.totalMB)) {
            cachedVramMb = Number(v.totalMB.toFixed(1));
            return cachedVramMb;
          }
        } catch {}
        const el = document.getElementById('prof-vram');
        const m = el?.textContent?.match(/([0-9.]+)\\s*MB/i);
        if (m) cachedVramMb = Number(m[1]);
        return cachedVramMb;
      }

      function r2(v) { return Number.isFinite(v) ? Number(v.toFixed(2)) : null; }

      function record(now, dt, s) {
        const ls = g.getLoopStats?.() || {};
        const gpu = g.postfx?.gpuTimesMs || {};
        const info = g.renderer?.info || { render: {}, memory: {} };
        const qt = s4.getQuadtreeStats?.() || {};
        const fl = s4.getFoliageQuadtreeStats?.() || {};
        const err = gl.getError();
        if (err !== 0 && firstNonZeroGlError === 0) firstNonZeroGlError = err;

        const avgDt = frameTimes.length
          ? frameTimes.reduce((acc, item) => acc + item.dt, 0) / frameTimes.length
          : dt;
        const sortedDts = frameTimes.map((item) => item.dt).sort((a, b) => a - b);
        const p99Dt = sortedDts.length
          ? sortedDts[Math.min(sortedDts.length - 1, Math.floor(sortedDts.length * 0.99))]
          : dt;
        const gpuTotal = Number.isFinite(gpu.scene)
          ? (Number.isFinite(gpu.offscreen) ? gpu.offscreen : 0) +
            gpu.scene +
            (Number.isFinite(gpu.bloom) ? gpu.bloom : 0) +
            (Number.isFinite(gpu.grade) ? gpu.grade : 0)
          : null;

        samples.push({
          tSec: Number(((now - startNow) / 1000).toFixed(2)),
          s: Number(s.toFixed(1)),
          chapter: chapterOf(s),
          fps: avgDt > 0 ? Number((1000 / avgDt).toFixed(1)) : null,
          fps1Low: p99Dt > 0 ? Number((1000 / p99Dt).toFixed(1)) : null,
          frameMs: r2(dt),
          gpuOffscreenMs: r2(gpu.offscreen),
          gpuSceneMs: r2(gpu.scene),
          gpuBloomMs: r2(gpu.bloom),
          gpuGradeMs: r2(gpu.grade),
          gpuTotalMs: r2(gpuTotal),
          cpuSimMs: r2(ls.lastSimCpuMs),
          cpuPrepMs: r2(ls.lastPrepCpuMs),
          cpuSubMs: r2(ls.lastSubCpuMs),
          cpuWorkMs: r2(ls.lastWorkCpuMs),
          drawCalls: info.render?.calls ?? null,
          totalTris: info.render?.triangles ?? null,
          vramMb: readVram(now),
          geoCount: info.memory?.geometries ?? null,
          texCount: info.memory?.textures ?? null,
          programsCount: info.programs ? info.programs.length : null,
          qtNodes: qt.activeCount ?? null,
          qtTris: qt.tris ?? null,
          qtCulledSubtrees: qt.culledSubtrees ?? null,
          qtByLod: Array.isArray(qt.byLod) ? qt.byLod : null,
          floraCellsVis: fl.visibleCells ?? null,
          floraPalmL0: fl.activePalmL0 ?? null,
          floraPalmL1: fl.activePalmL1 ?? null,
          floraBushes: fl.activeBushes ?? null,
          floraGrass: fl.activeGrass ?? null,
          floraCanopy: fl.activeCanopy ?? null,
          floraActiveTris: fl.activeTris ?? null,
          floraTotalTris: fl.totalFoliageTris ?? null,
          floraDC: fl.activeDrawCalls ?? null,
          glError: err,
        });
      }

      function tick(now) {
        const dt = now - lastFrame;
        lastFrame = now;
        frameTimes.push({ t: now, dt });
        while (frameTimes.length && now - frameTimes[0].t > 1000) frameTimes.shift();

        const st = tl.getState();
        const s = Number.isFinite(st?.s) ? st.s : 0;
        samplePerFrameGpu(s);
        const done = s >= targetS || (now - startNow) >= ${timeoutMs};
        if (now - lastSample >= ${SAMPLE_INTERVAL_MS} || done) {
          lastSample = now;
          record(now, dt, s);
        }
        if (done) {
          const disjointEnd = Number(g.postfx?.getGpuDisjointCount?.() || 0);
          resolve({
            samples,
            frameGpuSamples,
            durationSec: Number(((now - startNow) / 1000).toFixed(2)),
            endS: Number(s.toFixed(1)),
            glError: firstNonZeroGlError,
            disjointEvents: Math.max(0, disjointEnd - disjointStart),
            timedOut: s < targetS,
          });
          return;
        }
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    })`);
    };

    const { runResults, allResults, interleavedAB } = interleaveActive
      ? await executeInterleavedRuns(session, evalAsync, runPass, cfg)
      : await executeStandardRuns(runPass, runs, cfg.warmupRuns);
    const collected = pickMedianRun(runResults);
    const multiRun = summarizeMultiRun(
      runResults.map((r) => r.summary),
      cfg.maxGradeDriftPct
    );
    const disjointEventsTotal = allResults.reduce((acc, r) => acc + (r.disjointEvents || 0), 0);
    const chaptersMultiRun = summarizeChaptersMultiRun(runResults);

    // Stop Android screenrecord right after measured pass (before keyframe pauses)
    let savedVideoPath = null;
    if (androidRecorder) {
      savedVideoPath = await androidRecorder.stopAndPull();
      androidRecorder = null;
    }

    const substageGpu = cfg.substageGpu
      ? await runSubstageGpuBreakdown(evalAsync, speed, 2, env.maxS || 3570)
      : null;

    // Capture 4 milestone screenshots AFTER measurement finishes so telemetry stays stall-free
    const clipmapInfo = await evalAsync(`(() => {
      const s4 = window.__IRON_BASTION_S4__;
      return {
        spec: s4?.getClipmapSpec?.() || null,
        stats: s4?.getClipmapStats?.() || null,
        spacing: s4?.getTerrainSpacing?.() || null,
      };
    })()`);
    const { kfPaths, contactSheetPath, contactSheetBytes, gpuBurstByChapter } = await captureMilestoneKeyframes(
      session,
      evalAsync,
      outDir,
      quadtree,
      isAdb || Boolean(opts['gpu-burst']),
      env.maxS || 3570
    );
    const androidAfter = serial ? readAndroidTelemetry(serial) : null;

    const samples = collected.samples || [];
    const gpuSamples = collected.frameGpuSamples || [];
    const summary = summarizeGroup(samples, gpuSamples);
    const chapters = {};
    for (const ch of CHAPTER_DEFS) {
      chapters[ch.id] = summarizeGroup(
        samples.filter((r) => r.chapter === ch.id),
        gpuSamples.filter((r) => r.chapter === ch.id)
      );
    }
    const worstHotspot = findWorstHotspot(samples);
    const baselineComparison = computeBaselineComparison(summary, baselineReport?.summary || null);
    const git = readGitMetadata();

    const report = {
      schemaVersion: '1.0.0',
      generatedAt: new Date().toISOString(),
      config: {
        outDir,
        port,
        speed,
        runs,
        quadtree,
        adb: isAdb,
        browser,
        preset,
        maxS: env.maxS,
        maxGradeDriftPct: cfg.maxGradeDriftPct,
        allowDrift: cfg.allowDrift,
        interleaveQuery: cfg.interleaveQuery,
        interleaveUrlB: cfg.interleaveUrlB,
        s4Scale: cfg.s4Scale,
        substageGpu: cfg.substageGpu,
        baselinePath,
      },
      env: {
        resolution: env.resolution,
        internalResolution: env.internalResolution,
        activePreset: env.activePreset,
        gpuRenderer: env.gpuRenderer,
        timerExt: env.timerExt,
        durationSec: collected.durationSec,
        endS: collected.endS,
        timedOut: collected.timedOut,
        glError: collected.glError,
        disjointEventsTotal,
        gitCommit: git.commit,
        gitBranch: git.branch,
        dirtyFiles: git.dirtyFiles,
        contactSheetBytes,
        androidBefore,
        androidAfter,
      },
      summary,
      multiRun,
      interleavedAB,
      chaptersMultiRun,
      substageGpu,
      clipmapInfo,
      gpuBurstByChapter,
      chapters,
      worstHotspot,
      baselineComparison,
      artifacts: {
        metricsJson: path.join(outDir, 's4_walkthrough_metrics.json'),
        curvesSvg: path.join(outDir, 's4_walkthrough_curves.svg'),
        curvesPng: path.join(outDir, 's4_walkthrough_curves.png'),
        keyframesJpg: contactSheetPath,
        keyframePngs: kfPaths,
        videoMp4: savedVideoPath,
      },
      samples,
    };

    const jsonPath = report.artifacts.metricsJson;
    const svgPath = report.artifacts.curvesSvg;
    const pngPath = report.artifacts.curvesPng;
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
    fs.writeFileSync(svgPath, buildWalkthroughSvg(report, baselineReport));
    execFileSync('rsvg-convert', ['-o', pngPath, svgPath], { stdio: 'pipe' });

    logWalkthroughSummary(
      collected,
      env,
      summary,
      runs,
      multiRun,
      interleavedAB,
      disjointEventsTotal,
      contactSheetBytes
    );
    assertProtocolValidity(cfg, multiRun, interleavedAB);
    return report;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runWalkthrough(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error(`[S4_WALKTHROUGH] FAIL: ${err?.stack || err}`);
    process.exitCode = 1;
  });
}
