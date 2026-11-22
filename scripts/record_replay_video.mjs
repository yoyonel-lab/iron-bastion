#!/usr/bin/env node
/**
 * Deterministic Ingame Replay Video Recorder (WebGL2 + HUD -> MP4 H.264 / WebM VP9).
 *
 * Serves the workspace via `./scripts/serve.sh` (`Cache-Control: no-store`, ISO `task play`),
 * opens headless Chromium WebGL2 (Vulkan GPU by default, `SWIFTSHADER=1` fallback),
 * loads a committed `replays/<target>.replay.json` with `?replay=...&capture=1`,
 * steps exact fixed-dt 60Hz frames via `stepDeterministicFrame(ticksPerFrame, true)`,
 * captures every rendered frame (including live HUD) via CDP `Page.captureScreenshot`,
 * pipes into `ffmpeg` (`image2pipe`), exports keyframe PNGs for visual inspection,
 * and asserts 0-diff parity against the replay's expected final state.
 *
 * Usage:
 *   node scripts/record_replay_video.mjs --target sector1 --fps 60 --format mp4 --out-dir artifacts/replays
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFreePort, openSession, waitForGame, waitUntil, sleep } from './lib/cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const REPLAY_DIR = path.join(ROOT, 'replays');
const SIM_HZ = 60;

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

function readFlag(argv, flag, fallback) {
  const idx = argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= argv.length) return fallback;
  return argv[idx + 1];
}

function parseCli(argv) {
  const target = readFlag(argv, '--target', 'sector1');
  const fps = Number(readFlag(argv, '--fps', '60'));
  const format = readFlag(argv, '--format', 'mp4').toLowerCase();
  const outDir = path.resolve(ROOT, readFlag(argv, '--out-dir', 'artifacts/replays'));
  const width = Number(readFlag(argv, '--width', '1280'));
  const height = Number(readFlag(argv, '--height', '720'));
  const maxFrames = Number(readFlag(argv, '--max-frames', '0'));
  const gpu = process.env.SWIFTSHADER === '1' ? 'swiftshader' : 'vulkan';
  if (!Number.isInteger(fps) || fps <= 0 || SIM_HZ % fps !== 0) {
    throw new Error(`--fps must evenly divide 60 (e.g. 60, 30, 20, 15); got ${fps}`);
  }
  if (format !== 'mp4' && format !== 'webm') {
    throw new Error(`--format must be mp4 or webm; got ${format}`);
  }
  return { target, fps, ticksPerFrame: SIM_HZ / fps, format, outDir, width, height, maxFrames, gpu };
}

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

function buildFfmpegArgs(fps, format, outPath) {
  const input = [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'image2pipe',
    '-vcodec',
    'mjpeg',
    '-framerate',
    String(fps),
    '-i',
    'pipe:0',
  ];
  if (format === 'webm') {
    return [...input, '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-pix_fmt', 'yuv420p', outPath];
  }
  return [
    ...input,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    outPath,
  ];
}

function spawnFfmpeg(fps, format, outPath) {
  const proc = spawn('ffmpeg', buildFfmpegArgs(fps, format, outPath), { stdio: ['pipe', 'ignore', 'pipe'] });
  const stderr = [];
  proc.stderr.on('data', (c) => stderr.push(c.toString('utf8')));
  const done = new Promise((resolve, reject) => {
    proc.once('error', reject);
    proc.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.join('').trim()}`));
    });
  });
  return { proc, done };
}

async function writeFrame(stdin, buf) {
  if (!stdin.write(buf)) await once(stdin, 'drain');
}

function diffParity(expected, actual) {
  const diffs = [];
  for (const k of PARITY_KEYS) {
    if (expected[k] !== actual[k]) diffs.push(`${k}: exp=${expected[k]} got=${actual[k]}`);
  }
  return diffs;
}

function buildSnapshotPlan(totalFrames) {
  return new Map([
    [Math.min(10, Math.max(1, totalFrames - 1)), '01_start'],
    [Math.floor(totalFrames * 0.35), '02_corridor'],
    [Math.floor(totalFrames * 0.78), '03_boss'],
    [totalFrames, '04_finish'],
  ]);
}

async function capturePngSnapshot(call, snapDir, targetName, tag) {
  mkdirSync(snapDir, { recursive: true });
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  const out = path.join(snapDir, `${targetName}_${tag}.png`);
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  return out;
}

function resolveTargetFiles(target) {
  const files = readdirSync(REPLAY_DIR)
    .filter((f) => f.endsWith('.replay.json'))
    .sort();
  if (target === 'all') return files;
  const wanted = `${target}.replay.json`;
  if (!files.includes(wanted)) {
    throw new Error(`Replay not found: ${wanted} (available: ${files.join(', ')})`);
  }
  return [wanted];
}

async function recordReplay(port, fileName, opts) {
  const t0 = Date.now();
  const data = JSON.parse(readFileSync(path.join(REPLAY_DIR, fileName), 'utf8'));
  const targetName = fileName.replace(/\.replay\.json$/, '');
  mkdirSync(opts.outDir, { recursive: true });
  const outPath = path.join(opts.outDir, `${targetName}.${opts.format}`);
  const snapDir = path.join(opts.outDir, 'frames');

  const url = `http://127.0.0.1:${port}/index.html?replay=replays/${fileName}&capture=1`;
  const viewport = { width: opts.width, height: opts.height, mobile: false, touch: false };
  const session = await openSession(url, `REC-${targetName}`, viewport, { gpu: opts.gpu });
  const { proc: ff, done: ffDone } = spawnFfmpeg(opts.fps, opts.format, outPath);

  const plannedFrames = Math.ceil(data.totalTicks / opts.ticksPerFrame);
  const totalFrames = opts.maxFrames > 0 ? Math.min(plannedFrames, opts.maxFrames) : plannedFrames;
  const snapPlan = buildSnapshotPlan(totalFrames);
  const snapshots = [];

  try {
    const pre = await waitForGame(session.evalJS);
    if (!pre?.gameLoaded) throw new Error(`Game failed to load for ${fileName}`);
    await waitUntil(session.evalJS, 'window.__IRON_BASTION__.getReplayStatus()?.loaded === true', {
      label: `${fileName} loaded`,
      timeoutMs: 15000,
    });

    let remaining =
      opts.maxFrames > 0 ? Math.min(data.totalTicks, opts.maxFrames * opts.ticksPerFrame) : data.totalTicks;
    let frameIdx = 0;
    let lastJpeg = null;

    while (remaining > 0) {
      const step = Math.min(opts.ticksPerFrame, remaining);
      await session.evalJS(`window.__IRON_BASTION__.stepDeterministicFrame(${step}, true)`);
      remaining -= step;
      frameIdx++;

      const shot = await session.call('Page.captureScreenshot', { format: 'jpeg', quality: 92 });
      lastJpeg = Buffer.from(shot.data, 'base64');
      await writeFrame(ff.stdin, lastJpeg);

      const snapTag = snapPlan.get(frameIdx);
      if (snapTag) snapshots.push(await capturePngSnapshot(session.call, snapDir, targetName, snapTag));
    }

    // Hold final victory frame for 1.5s so final score/HUD stays readable
    const holdFrames = Math.round(opts.fps * 1.5);
    if (lastJpeg) {
      for (let i = 0; i < holdFrames; i++) await writeFrame(ff.stdin, lastJpeg);
    }
    ff.stdin.end();
    await ffDone;

    const status = await session.evalJS('window.__IRON_BASTION__.getReplayStatus()');
    const diffs = opts.maxFrames > 0 ? [] : diffParity(data.expected, status.actual);
    const sizeMb = (statSync(outPath).size / (1024 * 1024)).toFixed(2);
    const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
    const ok = diffs.length === 0 && session.errors.length === 0 && (opts.maxFrames > 0 || status.done);

    return {
      ok,
      targetName,
      outPath,
      sizeMb,
      frames: frameIdx + holdFrames,
      fps: opts.fps,
      elapsedSec,
      diffs,
      errors: session.errors,
      snapshots,
      actual: status.actual,
    };
  } catch (err) {
    ff.kill('SIGKILL');
    throw err;
  } finally {
    session.close();
  }
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  const files = resolveTargetFiles(opts.target);
  const port = await getFreePort();
  const srv = startNoCacheServer(port);
  try {
    await waitServerReady(port);
    let allOk = true;
    for (const f of files) {
      const res = await recordReplay(port, f, opts);
      const a = res.actual;
      console.log(
        `${res.ok ? 'PASS' : 'FAIL'} [VIDEO] ${res.targetName} -> ${path.relative(ROOT, res.outPath)} (${res.sizeMb} MB, ${res.frames}f @ ${res.fps}fps, ${res.elapsedSec}s, gpu=${opts.gpu}) score=${a.score} kills=${a.enemiesKilled}/${a.enemiesSpawned} rings=${a.ringsCollected}/${a.ringsSpawned} barb=${a.barbettesDestroyed} gens=${a.gensDestroyed} boss=${a.bossesDefeated} shield=${a.shield}% deaths=${a.deaths} errs=${res.errors.length}`
      );
      if (res.snapshots.length > 0) {
        console.log('  SNAPSHOTS:', res.snapshots.map((p) => path.relative(ROOT, p)).join(', '));
      }
      if (res.diffs.length > 0) console.error('  PARITY DIFFS:', res.diffs);
      if (res.errors.length > 0) console.error('  CONSOLE ERRORS:', res.errors);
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
