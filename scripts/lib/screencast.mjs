/**
 * Reusable End-to-End Video / Screencast Recorder for Iron Bastion E2E runs:
 * - Desktop Chromium: multi-tab CDP `Page.startScreencast` -> exact-PTS `ffmpeg` H.264 MP4 (`yuv420p`, `+faststart`).
 * - Android ADB: hardware `adb shell screenrecord` -> clean SIGINT finalize -> `adb pull` -> device cleanup.
 * - Verification: `ffprobe` metadata extraction (`durationSec`, `width`, `height`, `codec`, `fps`, `sizeBytes`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

import { waitProcessExit } from './cdp.mjs';

function parseRationalFps(raw) {
  if (typeof raw !== 'string' || !raw.includes('/')) return Number(raw) || 0;
  const [num, den] = raw.split('/').map(Number);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return 0;
  return +(num / den).toFixed(2);
}

/** Verifies an MP4/video recording via `ffprobe` and returns structural metadata. */
export function probeVideoMetadata(videoPath) {
  if (!fs.existsSync(videoPath)) {
    return { ok: false, path: videoPath, error: 'file_missing' };
  }
  const stat = fs.statSync(videoPath);
  if (stat.size <= 0) {
    return { ok: false, path: videoPath, sizeBytes: 0, error: 'empty_file' };
  }
  const raw = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,width,height,r_frame_rate,avg_frame_rate,nb_frames',
      '-show_entries',
      'format=duration,size',
      '-of',
      'json',
      videoPath,
    ],
    { encoding: 'utf8', timeout: 15000 }
  );
  const parsed = JSON.parse(raw || '{}');
  const stream = parsed.streams?.[0] || {};
  const fmt = parsed.format || {};
  const durationSec = Number(fmt.duration) || 0;
  const width = Number(stream.width) || 0;
  const height = Number(stream.height) || 0;
  return {
    ok: durationSec > 0 && width > 0 && height > 0,
    path: videoPath,
    sizeBytes: stat.size,
    durationSec: +durationSec.toFixed(2),
    width,
    height,
    codec: stream.codec_name || 'unknown',
    fps: parseRationalFps(stream.avg_frame_rate || stream.r_frame_rate || '0'),
    nbFrames: Number(stream.nb_frames) || null,
  };
}

function buildConcatManifest(frames, tmpDir) {
  const lines = [];
  for (let i = 0; i < frames.length; i++) {
    const cur = frames[i];
    const next = frames[i + 1];
    const rawDur =
      Number.isFinite(cur.holdMs) && cur.holdMs > 0
        ? cur.holdMs / 1000
        : next
          ? (next.tsMs - cur.tsMs) / 1000
          : 1.0;
    const dur = Math.max(0.015, Math.min(5.0, rawDur));
    lines.push(`file '${cur.file.replace(/'/g, "'\\''")}'`);
    lines.push(`duration ${dur.toFixed(4)}`);
  }
  // Repeat last file per ffmpeg concat demuxer spec so final duration is honored
  const last = frames[frames.length - 1];
  lines.push(`file '${last.file.replace(/'/g, "'\\''")}'`);
  const manifestPath = path.join(tmpDir, 'frames.txt');
  fs.writeFileSync(manifestPath, lines.join('\n') + '\n');
  return manifestPath;
}

/**
 * Creates a multi-tab Desktop CDP screencast recorder that stitches frames from
 * one or more browser tabs (e.g. Admin Dashboard -> Watch WebGL2 tab -> back) into
 * a single real-time H.264 MP4 file.
 */
export function createCdpVideoRecorder({ outPath, width = 1600, height = 900, quality = 84 } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-cdp-cast-'));
  const frames = [];
  const writes = [];
  let active = null;
  let frameSeq = 0;
  let droppedFrames = 0;
  let disposed = false;

  const pushFrame = (b64Data, { holdMs = null, tsMs = null } = {}) => {
    if (!b64Data) return;
    const file = path.join(tmpDir, `f_${String(frameSeq++).padStart(6, '0')}.jpg`);
    const frameTsMs = Number.isFinite(tsMs) ? tsMs : Date.now();
    frames.push({ file, tsMs: frameTsMs, holdMs });
    writes.push(
      fs.promises.writeFile(file, Buffer.from(b64Data, 'base64')).catch(() => {
        droppedFrames++;
      })
    );
  };

  async function detach() {
    if (!active) return;
    const { ws, call, onMessage } = active;
    active = null;
    try {
      ws.removeEventListener('message', onMessage);
    } catch {}
    try {
      await call('Page.stopScreencast');
    } catch {}
  }

  async function captureStill(call, { holdMs = null } = {}) {
    try {
      const shot = await call('Page.captureScreenshot', { format: 'jpeg', quality });
      if (shot?.data) pushFrame(shot.data, { holdMs });
    } catch {}
  }

  async function attach(ws, call) {
    await detach();
    const onMessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.method !== 'Page.screencastFrame') return;
        const { data, sessionId, metadata } = msg.params || {};
        if (sessionId !== undefined) {
          call('Page.screencastFrameAck', { sessionId }).catch(() => {});
        }
        const tsMs = Number.isFinite(metadata?.timestamp) ? metadata.timestamp * 1000 : Date.now();
        if (data) pushFrame(data, { tsMs });
      } catch {}
    };
    ws.addEventListener('message', onMessage);
    active = { ws, call, onMessage };
    await captureStill(call);
    await call('Page.startScreencast', {
      format: 'jpeg',
      quality,
      maxWidth: width,
      maxHeight: height,
      everyNthFrame: 1,
    });
  }

  async function copyLatestFrame(destPath) {
    await Promise.allSettled(writes);
    let src = null;
    for (let i = frames.length - 1; i >= 0; i--) {
      if (fs.existsSync(frames[i].file)) {
        src = frames[i].file;
        break;
      }
    }
    if (!src) throw new Error('No screencast frame available yet for copyLatestFrame');
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    if (path.extname(destPath).toLowerCase() === '.png') {
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, destPath], { timeout: 20000 });
    } else {
      fs.copyFileSync(src, destPath);
    }
    return destPath;
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    await detach();
    await Promise.allSettled(writes);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }

  async function finish() {
    await detach();
    await Promise.allSettled(writes);
    try {
      const readyFrames = frames.filter((f) => fs.existsSync(f.file));
      droppedFrames += frames.length - readyFrames.length;
      if (readyFrames.length === 0) {
        return { ok: false, path: outPath, frameCount: 0, droppedFrames, error: 'no_frames_captured' };
      }
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      const manifestPath = buildConcatManifest(readyFrames, tmpDir);
      const vf = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#09090b`;
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          manifestPath,
          '-fps_mode',
          'cfr',
          '-r',
          '30',
          '-vf',
          vf,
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
        ],
        { stdio: 'pipe', timeout: 120000 }
      );
      return { ...probeVideoMetadata(outPath), frameCount: readyFrames.length, droppedFrames };
    } finally {
      disposed = true;
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  }

  return { attach, detach, captureStill, copyLatestFrame, dispose, finish };
}

/**
 * Starts hardware `adb shell screenrecord` on a connected Android device and returns
 * a `stop()` handle that finalizes the MP4 cleanly, pulls it locally, deletes the
 * on-device temporary file, and validates it with `ffprobe`.
 */
export function startAndroidScreenrecord({
  serial,
  outPath,
  bitRate = 8_000_000,
  maxDurationSec = 90,
  size = '',
  remotePath = '/sdcard/ib_e2e_rec.mp4',
}) {
  const adbArgs = (extra) => (serial ? ['-s', serial, ...extra] : extra);
  try {
    execFileSync('adb', adbArgs(['shell', `rm -f ${remotePath}`]), { stdio: 'ignore', timeout: 10000 });
  } catch {}

  const recCmd = [
    'screenrecord',
    '--bit-rate',
    String(bitRate),
    '--time-limit',
    String(maxDurationSec),
    ...(size ? ['--size', size] : []),
    remotePath,
  ].join(' ');

  const proc = spawn('adb', adbArgs(['shell', recCmd]), { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr?.on('data', (chunk) => {
    if (stderr.length < 1000) stderr += chunk.toString('utf8');
  });

  let stopped = false;

  async function stop() {
    if (stopped) return null;
    stopped = true;
    try {
      execFileSync('adb', adbArgs(['shell', 'pkill -2 screenrecord || true']), {
        stdio: 'ignore',
        timeout: 10000,
      });
    } catch {}

    await waitProcessExit(proc, { timeoutMs: 4500, forceSignal: 'SIGTERM', reapGraceMs: 500 });
    try {
      execFileSync('adb', adbArgs(['shell', 'sync']), { stdio: 'ignore', timeout: 5000 });
    } catch {}

    try {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      execFileSync('adb', adbArgs(['pull', remotePath, outPath]), { stdio: 'pipe', timeout: 30000 });
      return { ...probeVideoMetadata(outPath), pulled: true, stderr: stderr.trim() };
    } finally {
      try {
        execFileSync('adb', adbArgs(['shell', `rm -f ${remotePath}`]), { stdio: 'ignore', timeout: 10000 });
      } catch {}
    }
  }

  return { stop, remotePath };
}
