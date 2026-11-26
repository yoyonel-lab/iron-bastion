#!/usr/bin/env node
/**
 * Local CLI analyzer for Iron Bastion telemetry SQLite snapshots pulled from o2switch.
 * Uses built-in `node:sqlite` (zero external dependencies).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function pad(str, width, alignRight = false) {
  const s = String(str ?? '');
  const trimmed = s.length > width ? `${s.slice(0, Math.max(1, width - 1))}…` : s;
  return alignRight ? trimmed.padStart(width) : trimmed.padEnd(width);
}

/** Queries sessions from a telemetry SQLite database with optional filters. */
export function queryTelemetrySessions(dbPath, { days = 30, device = '', ref = '', ver = '', limit = 500 } = {}) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const clauses = [];
    const params = [];
    if (days > 0) {
      const cutoff = new Date(Date.now() - days * 86400 * 1000).toISOString().slice(0, 19) + 'Z';
      clauses.push('last_seen_at >= ?');
      params.push(cutoff);
    }
    if (device && ['mobile', 'tablet', 'desktop'].includes(device)) {
      clauses.push('device_type = ?');
      params.push(device);
    }
    if (ref) {
      clauses.push('ref = ?');
      params.push(ref);
    }
    if (ver) {
      clauses.push('app_version = ?');
      params.push(ver);
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    const sql = `SELECT * FROM sessions${where} ORDER BY last_seen_at DESC LIMIT ?`;
    params.push(Math.max(1, Math.min(2000, limit | 0)));
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

function accumulateHardwareGroup(groups, s, pSec) {
  const gpu = s.gpu_renderer || 'Unknown GPU';
  const model = s.device_model || `${s.platform || '?'} ${s.device_type || ''}`.trim();
  const preset = s.preset_current || '?';
  const key = `${gpu}||${model}||${preset}`;
  let g = groups.get(key);
  if (!g) {
    g = {
      gpu,
      model,
      preset,
      sessions: 0,
      fpsSum: 0,
      low1Sum: 0,
      fpsN: 0,
      spikes50: 0,
      bootSum: 0,
      bootN: 0,
      resMin: 200,
      audDrop: 0,
      playSec: 0,
    };
    groups.set(key, g);
  }
  g.sessions++;
  g.playSec += pSec;
  g.spikes50 += Number(s.spikes_50ms) || 0;
  g.audDrop += Number(s.audio_dropped_voices) || 0;
  g.resMin = Math.min(g.resMin, Number(s.res_scale_min) || 100);
  if ((Number(s.frames) || 0) >= 20 && (Number(s.fps_avg) || 0) > 0) {
    g.fpsSum += Number(s.fps_avg);
    g.low1Sum += Number(s.fps_low1) || 0;
    g.fpsN++;
  }
  if (s.boot_menu_ms !== null && Number(s.boot_menu_ms) > 0) {
    g.bootSum += Number(s.boot_menu_ms);
    g.bootN++;
  }
}

function accumulateVersionGroup(verGroups, s, pSec) {
  const version = s.app_version || '';
  const sha = s.git_sha || '';
  if (!version && !sha) return;
  const key = `${version}||${sha}`;
  let g = verGroups.get(key);
  if (!g) {
    g = {
      version: version || 'unknown',
      sha,
      releaseId: s.release_id || '',
      sessions: 0,
      fpsSum: 0,
      low1Sum: 0,
      fpsN: 0,
      errors: 0,
      playSec: 0,
    };
    verGroups.set(key, g);
  }
  g.sessions++;
  g.playSec += pSec;
  if (!g.releaseId && s.release_id) g.releaseId = s.release_id;
  if ((Number(s.js_errors) || 0) > 0 || (Number(s.webgl_context_lost) || 0) > 0) g.errors++;
  if ((Number(s.frames) || 0) >= 20 && (Number(s.fps_avg) || 0) > 0) {
    g.fpsSum += Number(s.fps_avg);
    g.low1Sum += Number(s.fps_low1) || 0;
    g.fpsN++;
  }
}

/** Aggregates KPIs, per-build, and per-GPU/device performance rows from session records. */
export function summarizeTelemetrySessions(sessions) {
  let mobile = 0;
  let desktop = 0;
  let played = 0;
  let playSec = 0;
  let errors = 0;
  const fpsVals = [];
  const low1Vals = [];
  const bootVals = [];
  const groups = new Map();
  const verGroups = new Map();

  for (const s of sessions) {
    if (s.device_type === 'desktop') desktop++;
    else mobile++;
    const pSec = Number(s.playing_sec) || 0;
    playSec += pSec;
    if ((Number(s.runs_started) || 0) > 0 || pSec > 0) played++;
    if ((Number(s.js_errors) || 0) > 0 || (Number(s.webgl_context_lost) || 0) > 0) errors++;

    if ((Number(s.frames) || 0) >= 20 && (Number(s.fps_avg) || 0) > 0) {
      fpsVals.push(Number(s.fps_avg));
      low1Vals.push(Number(s.fps_low1) || 0);
    }
    if (s.boot_menu_ms !== null && Number(s.boot_menu_ms) > 0) {
      bootVals.push(Number(s.boot_menu_ms));
    }
    accumulateHardwareGroup(groups, s, pSec);
    accumulateVersionGroup(verGroups, s, pSec);
  }

  const hardware = [...groups.values()]
    .map((g) => ({
      gpu: g.gpu,
      model: g.model,
      preset: g.preset,
      sessions: g.sessions,
      fpsAvg: g.fpsN ? Number((g.fpsSum / g.fpsN).toFixed(1)) : 0,
      fpsLow1: g.fpsN ? Number((g.low1Sum / g.fpsN).toFixed(1)) : 0,
      spikes50: g.spikes50,
      bootMs: g.bootN ? Math.round(g.bootSum / g.bootN) : null,
      resMin: g.resMin === 200 ? 100 : g.resMin,
      audDrop: g.audDrop,
      playMin: Number((g.playSec / 60).toFixed(1)),
    }))
    .sort((a, b) => b.sessions - a.sessions);

  const versions = [...verGroups.values()]
    .map((v) => ({
      version: v.version,
      sha: v.sha,
      releaseId: v.releaseId,
      sessions: v.sessions,
      fpsAvg: v.fpsN ? Number((v.fpsSum / v.fpsN).toFixed(1)) : 0,
      fpsLow1: v.fpsN ? Number((v.low1Sum / v.fpsN).toFixed(1)) : 0,
      errors: v.errors,
      playMin: Number((v.playSec / 60).toFixed(1)),
    }))
    .sort((a, b) => b.sessions - a.sessions);

  return {
    kpis: {
      sessions: sessions.length,
      played,
      mobile,
      desktop,
      medianFps: Number(median(fpsVals).toFixed(1)),
      medianLow1: Number(median(low1Vals).toFixed(1)),
      medianBootMs: bootVals.length ? Math.round(median(bootVals)) : null,
      playMinutes: Number((playSec / 60).toFixed(1)),
      errorSessions: errors,
    },
    versions,
    hardware,
  };
}

function formatTable(headers, rows, widths, rightCols = new Set()) {
  const headLine = headers.map((h, i) => pad(h, widths[i], rightCols.has(i))).join('  ');
  const sepLine = widths.map((w) => '-'.repeat(w)).join('  ');
  const body = rows.map((r) => r.map((c, i) => pad(c, widths[i], rightCols.has(i))).join('  '));
  return [headLine, sepLine, ...body].join('\n');
}

/** Formats a concise human-readable terminal report. */
export function formatTelemetryReport(sessions, summary, { recentLimit = 20 } = {}) {
  const { kpis, hardware, versions = [] } = summary;
  const lines = [
    '=== IRON BASTION TELEMETRY REPORT ===',
    `Sessions: ${kpis.sessions} (${kpis.played} played | ${kpis.mobile} mobile/tab | ${kpis.desktop} desktop) | Errors: ${kpis.errorSessions}`,
    `Perf med: ${kpis.medianFps || '--'} FPS (1% Low ${kpis.medianLow1 || '--'}) | Boot TTI med: ${kpis.medianBootMs ?? '--'} ms | Playtime: ${kpis.playMinutes} min`,
  ];

  if (versions.length) {
    lines.push(
      '',
      '--- BUILD / VERSION BREAKDOWN ---',
      formatTable(
        ['Version', 'SHA', 'Release', 'Sess', 'FPS', '1%Low', 'Err', 'Play'],
        versions.map((v) => [
          v.version === 'dev' ? 'dev' : `v${v.version}`,
          v.sha || '-',
          v.releaseId || '-',
          v.sessions,
          v.fpsAvg || '--',
          v.fpsLow1 || '--',
          v.errors,
          `${v.playMin}m`,
        ]),
        [10, 9, 18, 4, 5, 5, 4, 6],
        new Set([3, 4, 5, 6, 7])
      )
    );
  }

  lines.push('', '--- HARDWARE / GPU BREAKDOWN ---');

  if (!hardware.length) {
    lines.push('(no sessions matching filters)');
  } else {
    lines.push(
      formatTable(
        ['GPU', 'Device/OS', 'Preset', 'Sess', 'FPS', '1%Low', 'Spk50', 'Boot', 'MinRes', 'ADrp'],
        hardware.map((h) => [
          h.gpu,
          h.model,
          h.preset,
          h.sessions,
          h.fpsAvg || '--',
          h.fpsLow1 || '--',
          h.spikes50,
          h.bootMs !== null ? `${h.bootMs}ms` : '--',
          `${h.resMin}%`,
          h.audDrop,
        ]),
        [34, 20, 11, 4, 5, 5, 5, 7, 6, 4],
        new Set([3, 4, 5, 6, 7, 8, 9])
      )
    );
  }

  lines.push('', `--- RECENT SESSIONS (top ${Math.min(recentLimit, sessions.length)}) ---`);
  if (sessions.length) {
    lines.push(
      formatTable(
        ['UTC', 'Build', 'Ref', 'Device / GPU', 'Preset', 'FPS/1%', 'Boot', 'Play/Sec', 'Outcome', 'Err'],
        sessions
          .slice(0, recentLimit)
          .map((s) => [
            String(s.last_seen_at || '').slice(5, 16),
            s.app_version ? `v${s.app_version}${s.git_sha ? `@${s.git_sha}` : ''}` : '-',
            s.ref || '-',
            `${s.device_model || `${s.platform || '?'} ${s.cpu_arch || ''}`.trim()} (${s.browser || '?'} ${s.browser_version || ''}) | ${s.gpu_renderer || 'N/A'}`.replace(
              /\s+/g,
              ' '
            ),
            `${s.preset_current || '?'} ${s.res_scale_min ?? 100}%`,
            `${Number(s.fps_avg || 0).toFixed(0)}/${Number(s.fps_low1 || 0).toFixed(0)}`,
            s.boot_menu_ms !== null ? `${Math.round(Number(s.boot_menu_ms))}ms` : '--',
            `${Math.round(Number(s.playing_sec || 0))}s S${s.max_level || 0}`,
            s.last_outcome || '-',
            (Number(s.js_errors) || 0) + (Number(s.webgl_context_lost) || 0),
          ]),
        [11, 15, 10, 34, 14, 7, 7, 9, 12, 3],
        new Set([5, 6, 7, 9])
      )
    );
  }
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const opts = {
    file: '.telemetry/telemetry.sqlite',
    days: 30,
    device: '',
    ref: '',
    ver: '',
    limit: 20,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--file' && argv[i + 1]) opts.file = argv[++i];
    else if (a === '--days' && argv[i + 1]) opts.days = Number.parseInt(argv[++i], 10) || 0;
    else if (a === '--device' && argv[i + 1]) opts.device = argv[++i];
    else if (a === '--ref' && argv[i + 1]) opts.ref = argv[++i];
    else if (a === '--ver' && argv[i + 1]) opts.ver = argv[++i];
    else if (a === '--limit' && argv[i + 1]) opts.limit = Number.parseInt(argv[++i], 10) || 20;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  const absPath = path.resolve(opts.file);
  if (!fs.existsSync(absPath)) {
    console.error(`Telemetry SQLite not found: ${opts.file}\nRun: task telemetry:pull`);
    process.exit(1);
  }
  const sessions = queryTelemetrySessions(absPath, opts);
  const summary = summarizeTelemetrySessions(sessions);
  if (opts.json) {
    console.log(JSON.stringify({ ...summary, recent: sessions.slice(0, opts.limit) }, null, 2));
    return;
  }
  console.log(formatTelemetryReport(sessions, summary, { recentLimit: opts.limit }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
