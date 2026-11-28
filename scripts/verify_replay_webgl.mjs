#!/usr/bin/env node
/**
 * Live WebGL2 Parity Verifier (Headless Node <-> Real Browser WebGL2 Engine).
 *
 * Serves the workspace via `./scripts/serve.sh` (`Cache-Control: no-store`, ISO `task play`),
 * opens Chromium WebGL2, loads each committed `replays/*.replay.json` through the real
 * ingame replay controller (`?replay=...&capture=1`), steps the real 60Hz loop + WebGL2 renderer
 * + HUD, and asserts ZERO divergence on score, kills, rings, barbettes, shield gens, bosses,
 * shield, deaths, and zero console errors.
 *
 * Usage: node scripts/verify_replay_webgl.mjs [--only sector1|sector2|sector3|campaign]
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFreePort, openSession, waitForGame, waitUntil, sleep } from './lib/cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const REPLAY_DIR = path.join(ROOT, 'replays');
const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };

function startNoCacheServer(port) {
  return spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { cwd: ROOT, stdio: 'ignore' });
}

async function waitServerReady(port) {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (r.ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error(`serve.sh did not become ready on port ${port}`);
}

const PARITY_KEYS = [
  'score',
  'enemiesSpawned',
  'enemiesKilled',
  'ringsSpawned',
  'ringsCollected',
  'barbettesDestroyed',
  'gensDestroyed',
  'bossesDefeated',
  'bombsUsed',
  'deaths',
  'shield',
  'fsm',
];

function diffParity(expected, actual) {
  const diffs = [];
  for (const k of PARITY_KEYS) {
    if (expected[k] !== actual[k]) diffs.push(`${k}: exp=${expected[k]} got=${actual[k]}`);
  }
  return diffs;
}

async function verifySingleReplay(port, fileName, snapDir = null) {
  const data = JSON.parse(readFileSync(path.join(REPLAY_DIR, fileName), 'utf8'));
  const url = `http://127.0.0.1:${port}/index.html?replay=replays/${fileName}&capture=1`;
  const session = await openSession(url, `REPLAY-${data.mode}`, VIEWPORT);
  try {
    const pre = await waitForGame(session.evalJS);
    if (!pre?.gameLoaded) throw new Error(`Game failed to load for ${fileName}`);
    await waitUntil(session.evalJS, 'window.__IRON_BASTION__.getReplayStatus()?.loaded === true', {
      label: `${fileName} loaded`,
      timeoutMs: 15000,
    });

    const totalTicks = data.totalTicks;
    const chunk = 180;
    let remaining = totalTicks;
    while (remaining > 0) {
      const n = Math.min(chunk, remaining);
      // Step deterministic physics ticks and render periodic WebGL2 + HUD frames
      await session.evalJS(`window.__IRON_BASTION__.stepDeterministicFrame(${n}, true)`);
      remaining -= n;
    }

    const status = await session.evalJS('window.__IRON_BASTION__.getReplayStatus()');
    const drawCalls = await session.evalJS('window.__IRON_BASTION__.getDrawCalls()');
    const domRank = await session.evalJS(`(() => {
      const endEl = document.getElementById('end-screen');
      return {
        active: Boolean(endEl?.classList?.contains('active')),
        victory: Boolean(endEl?.classList?.contains('victory')),
        letter: document.getElementById('end-rank-badge')?.textContent?.trim() || null,
        title: document.getElementById('end-rank-title')?.textContent?.trim() || null,
        criteria: document.getElementById('end-rank-criteria')?.textContent?.trim() || null,
      };
    })()`);
    let snapPath = null;
    if (snapDir) {
      mkdirSync(snapDir, { recursive: true });
      const shot = await session.call('Page.captureScreenshot', { format: 'png' });
      snapPath = path.join(snapDir, `${data.mode}.png`);
      writeFileSync(snapPath, Buffer.from(shot.data, 'base64'));
    }
    const diffs = diffParity(data.expected, status.actual);
    if (data.targetRank && domRank.letter !== data.targetRank) {
      diffs.push(`domRank: exp=${data.targetRank} got=${domRank.letter} (active=${domRank.active})`);
    }
    const ok = diffs.length === 0 && session.errors.length === 0 && status.done;
    return {
      file: fileName,
      mode: data.mode,
      targetRank: data.targetRank || null,
      domRank,
      snapPath,
      ok,
      diffs,
      errors: session.errors,
      drawCalls,
      actual: status.actual,
    };
  } finally {
    session.close();
  }
}

function selectReplayFiles(only) {
  let files = readdirSync(REPLAY_DIR)
    .filter((f) => f.endsWith('.replay.json'))
    .sort();
  if (only) {
    const wanted = new Set(only.split(',').map((s) => `${s.trim()}.replay.json`));
    files = files.filter((f) => wanted.has(f));
  }
  if (files.length === 0) throw new Error('No replay files selected');
  return files;
}

function logReplayResult(f, res) {
  const a = res.actual;
  const rankInfo = res.targetRank ? ` rank=${res.domRank.letter}/${res.targetRank} (${res.domRank.criteria})` : '';
  console.log(
    `${res.ok ? 'PASS' : 'FAIL'} [WebGL2] ${f}:${rankInfo} score=${a.score} kills=${a.enemiesKilled}/${a.enemiesSpawned} rings=${a.ringsCollected}/${a.ringsSpawned} barb=${a.barbettesDestroyed} gens=${a.gensDestroyed} boss=${a.bossesDefeated} shield=${a.shield}% deaths=${a.deaths} dc=${res.drawCalls} errs=${res.errors.length}`
  );
  if (res.diffs.length > 0) console.error('  PARITY DIFFS:', res.diffs);
  if (res.errors.length > 0) console.error('  CONSOLE ERRORS:', res.errors);
}

async function main() {
  const onlyIdx = process.argv.indexOf('--only');
  const only = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : null;
  const snapIdx = process.argv.indexOf('--snap-dir');
  const snapDir = snapIdx >= 0 ? process.argv[snapIdx + 1] : null;
  const files = selectReplayFiles(only);

  const port = await getFreePort();
  const srv = startNoCacheServer(port);
  try {
    await waitServerReady(port);
    let allOk = true;
    for (const f of files) {
      const res = await verifySingleReplay(port, f, snapDir);
      logReplayResult(f, res);
      if (!res.ok) allOk = false;
    }
    if (!allOk) process.exitCode = 1;
  } finally {
    srv.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
