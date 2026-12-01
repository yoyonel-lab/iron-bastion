#!/usr/bin/env node
/**
 * 1-command local session replay launcher & headless diagnostic auditor.
 * Loads a recorded `.replay.json.gz` (from local `.telemetry/`, a local file, or o2switch `--remote`),
 * prints markers/checkpoints/SHA parity, and launches Iron Bastion locally with `?replay=...&analysis=1`.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { REPLAY_SCHEMA } from '../src/core/replay.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DB_PATH = path.join(REPO_ROOT, '.telemetry/telemetry.sqlite');
const ACTIVE_REPLAY_REL = '.telemetry/active_user_replay.replay.json';

const VALUE_FLAG_HANDLERS = {
  '--id': (opts, v) => {
    opts.id = Number.parseInt(v, 10) || 0;
  },
  '--session': (opts, v) => {
    opts.session = v;
  },
  '--run': (opts, v) => {
    opts.run = Number.parseInt(v, 10);
  },
  '--file': (opts, v) => {
    opts.file = v;
  },
  '--db': (opts, v) => {
    opts.db = path.resolve(v);
  },
  '--url': (opts, v) => {
    opts.url = v;
  },
  '--token': (opts, v) => {
    opts.token = v;
  },
  '--port': (opts, v) => {
    opts.port = Number.parseInt(v, 10) || 8080;
  },
};

export function parseReplayCliArgs(argv) {
  const opts = {
    id: 0,
    session: '',
    run: -1,
    file: '',
    db: DEFAULT_DB_PATH,
    remote: false,
    url: process.env.O2SWITCH_URL || 'https://2026-pydbsrt.fr/iron-bastion/',
    token: process.env.IB_DASHBOARD_TOKEN || '',
    port: 8080,
    audit: false,
    open: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const handler = VALUE_FLAG_HANDLERS[a];
    if (handler && argv[i + 1]) handler(opts, argv[++i]);
    else if (a === '--remote') opts.remote = true;
    else if (a === '--audit') opts.audit = true;
    else if (a === '--no-open') opts.open = false;
  }
  return opts;
}

export function decodeReplayBuffer(buf) {
  const raw = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const jsonBuf = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw;
  const parsed = JSON.parse(jsonBuf.toString('utf8'));
  if (!parsed || parsed.schema !== REPLAY_SCHEMA || !Array.isArray(parsed.events)) {
    throw new Error('Invalid replay payload (expected iron-bastion.replay.v1)');
  }
  return parsed;
}

export function formatReplayDiagnostic(replay, { localSha = '' } = {}) {
  const meta = replay.meta || {};
  const durSec = ((replay.totalTicks || 0) / 60).toFixed(1);
  const markers = Array.isArray(replay.markers) ? replay.markers : [];
  const checkpoints = Array.isArray(replay.checkpoints) ? replay.checkpoints : [];
  const lines = [
    '=== IRON BASTION SESSION REPLAY DIAGNOSTIC ===',
    `Session : ${meta.sessionId || '(unknown)'} | Run #${meta.runIndex ?? 0} | Outcome: ${meta.outcome || 'PARTIAL'}`,
    `Build   : v${meta.appVersion || '?'} @ ${meta.gitSha || '?'} | Seed: 0x${(replay.seed >>> 0).toString(16)} | Level: S${replay.startLevel || 1}`,
    `Length  : ${durSec}s (${replay.totalTicks} ticks, ${replay.events.length} keyframes, ${checkpoints.length} checkpoints)`,
  ];
  if (localSha && meta.gitSha && !localSha.startsWith(meta.gitSha)) {
    lines.push(
      `WARNING : Local HEAD (${localSha}) != replay gitSha (${meta.gitSha}) -> checkout ${meta.gitSha} for bit-exact parity.`
    );
  }
  if (markers.length > 0) {
    lines.push('', `Markers (${markers.length}):`);
    for (const [t, kind, detail] of markers) {
      const sec = ((Number(t) || 0) / 60).toFixed(1).padStart(6);
      lines.push(`  [${sec}s | t=${t}] ${kind}${detail ? `: ${detail}` : ''}`);
    }
  } else {
    lines.push('Markers : none');
  }
  return lines.join('\n');
}

export function resolveLocalReplayFromDb(dbPath, { id = 0, session = '', run = -1 } = {}) {
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Local SQLite DB not found: ${dbPath}`);
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    let row = null;
    if (id > 0) {
      row = db.prepare('SELECT * FROM session_replays WHERE id = ? LIMIT 1').get(id);
    } else if (session) {
      row =
        run >= 0
          ? db
              .prepare('SELECT * FROM session_replays WHERE session_id = ? AND run_index = ? LIMIT 1')
              .get(session, run)
          : db
              .prepare(
                'SELECT * FROM session_replays WHERE session_id = ? ORDER BY has_error DESC, updated_at DESC LIMIT 1'
              )
              .get(session);
    } else {
      row = db.prepare('SELECT * FROM session_replays ORDER BY updated_at DESC LIMIT 1').get();
    }
    if (!row) throw new Error('No matching replay found in local SQLite DB');
    const filePath = path.join(path.dirname(dbPath), 'replays', String(row.rel_path));
    if (!fs.existsSync(filePath)) throw new Error(`Replay file missing on disk: ${filePath}`);
    return { row, filePath };
  } finally {
    db.close();
  }
}

async function fetchRemoteReplayBuffer(opts) {
  if (!opts.id) throw new Error('Pass --id <replay_id> when using --remote');
  if (!opts.token) {
    throw new Error('IB_DASHBOARD_TOKEN (or --token) is required for --remote replay download');
  }
  const base = opts.url.endsWith('/') ? opts.url : `${opts.url}/`;
  const res = await fetch(`${base}api/dashboard.php?action=download_replay&id=${opts.id}`, {
    headers: { Authorization: `Bearer ${opts.token}` },
  });
  if (!res.ok) throw new Error(`Remote replay download failed: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function readLocalHeadShort() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

async function isPortListening(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/index.html`, { method: 'HEAD' });
    return r.ok;
  } catch {
    return false;
  }
}

function openBrowserUrl(url) {
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(opener, [url], { stdio: 'ignore', detached: true });
  child.unref();
}

async function main() {
  const opts = parseReplayCliArgs(process.argv.slice(2));
  let rawBuf;
  if (opts.file) {
    rawBuf = fs.readFileSync(path.resolve(opts.file));
  } else if (opts.remote) {
    rawBuf = await fetchRemoteReplayBuffer(opts);
  } else {
    const { filePath } = resolveLocalReplayFromDb(opts.db, opts);
    rawBuf = fs.readFileSync(filePath);
  }

  const replay = decodeReplayBuffer(rawBuf);
  console.log(formatReplayDiagnostic(replay, { localSha: readLocalHeadShort() }));
  if (opts.audit) return;

  const outAbs = path.join(REPO_ROOT, ACTIVE_REPLAY_REL);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, JSON.stringify(replay), 'utf8');

  const url = `http://127.0.0.1:${opts.port}/index.html?replay=${ACTIVE_REPLAY_REL}&analysis=1`;
  let server = null;
  if (!(await isPortListening(opts.port))) {
    server = spawn(path.join(REPO_ROOT, 'scripts/serve.sh'), ['127.0.0.1', String(opts.port)], {
      cwd: REPO_ROOT,
      stdio: 'ignore',
    });
    for (let i = 0; i < 20; i++) {
      if (await isPortListening(opts.port)) break;
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  console.log(`\nReplay URL : ${url}`);
  if (opts.open) openBrowserUrl(url);

  if (server) {
    console.log('Local server started for replay playback. Press Ctrl+C to stop.');
    process.on('SIGINT', () => {
      server.kill('SIGTERM');
      process.exit(0);
    });
    await new Promise((resolve) => server.on('exit', resolve));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
