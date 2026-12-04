#!/usr/bin/env node
/**
 * End-to-End Iron Bastion Replay -> YouTube Publisher (`OBS VA-API CQP` -> `hqdn3d + libx264` -> `yutu`).
 *
 * Orchestrates the complete chain in a single command:
 *  1. Pre-flight check (`yutu` binary + live OAuth channel verification, fail-fast before recording)
 *  2. 1080p60 zero-rescale OBS VA-API CQP master capture (`--fullscreen 0 --snapshots 0`)
 *  3. YouTube-optimized compression (`hqdn3d=1.5:1.5:4:4` + `libx264 CRF 16` + B-frames + `+faststart`)
 *  4. Crisp `< 2 MB` JPEG thumbnail extraction from the encoded MP4 (zero recording lag)
 *  5. Upload to YouTube via `yutu video insert` with rich descriptive metadata (version, commit, stats)
 *
 * Usage:
 *   node scripts/publish_youtube.mjs --target campaign --privacy unlisted
 *   node scripts/publish_youtube.mjs --target campaign --skip-record 1 --privacy public
 *   node scripts/publish_youtube.mjs --target campaign --skip-record 1 --dry-run 1
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeRecordedVideo, resolveBin, resolveFfmpegBin } from './lib/obs_env.mjs';
import { readIbr2FileSync } from './lib/read_ibr2.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const REPLAY_DIR = path.join(ROOT, 'replays');
const DEFAULT_YUTU_DIR = path.join(os.homedir(), '.config', 'yutu');

const TARGET_LABELS = {
  sector1: 'Sector 1 — Ocean Bastion (100% Replay)',
  sector2: 'Sector 2 — Canyon Goliath (100% Replay)',
  sector3: 'Sector 3 — Amazon Mecha-Boa (100% Replay)',
  campaign: 'Full 100% Campaign (3 Sectors + 3 Bosses)',
};

function readFlag(argv, flag, fallback) {
  const idx = argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= argv.length) return fallback;
  return argv[idx + 1];
}

export function parsePublishCli(argv) {
  const target = readFlag(argv, '--target', 'campaign');
  const privacy = readFlag(argv, '--privacy', 'unlisted').toLowerCase();
  const crf = Number(readFlag(argv, '--crf', '16'));
  const preset = readFlag(argv, '--preset', 'medium').toLowerCase();
  const qp = Number(readFlag(argv, '--qp', '24'));
  const analysis = readFlag(argv, '--analysis', '0') === '1';
  const skipRecord = readFlag(argv, '--skip-record', '0') === '1';
  const skipEncode = readFlag(argv, '--skip-encode', '0') === '1';
  const dryRun = readFlag(argv, '--dry-run', '0') === '1';
  const title = readFlag(argv, '--title', '');
  const description = readFlag(argv, '--description', '');
  const tags = readFlag(argv, '--tags', 'iron-bastion,webgl2,threejs,rail-shooter,starfox,1080p60,gaming');
  const outDir = path.resolve(ROOT, readFlag(argv, '--out-dir', 'artifacts/replays'));
  const yutuDir = path.resolve(readFlag(argv, '--yutu-dir', DEFAULT_YUTU_DIR));

  if (!['public', 'unlisted', 'private'].includes(privacy)) {
    throw new Error(`--privacy must be public, unlisted, or private; got ${privacy}`);
  }
  return {
    target,
    privacy,
    crf,
    preset,
    qp,
    analysis,
    skipRecord,
    skipEncode,
    dryRun,
    title,
    description,
    tags,
    outDir,
    yutuDir,
  };
}

export function sanitizeYoutubeTitle(raw) {
  return String(raw || '')
    .replaceAll('<', '')
    .replaceAll('>', '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

export function sanitizeYoutubeDescription(raw) {
  return String(raw || '')
    .replaceAll('->', 'to')
    .replaceAll('<', '')
    .replaceAll('>', '')
    .trim()
    .slice(0, 5000);
}

function readGitShortHash() {
  const res = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  return res.status === 0 ? res.stdout.trim() : 'unknown';
}

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    return pkg.version || 'dev';
  } catch {
    return 'dev';
  }
}

export function buildYoutubeMetadata({
  target,
  replayData,
  probe,
  version,
  commitHash,
  customTitle,
  customDescription,
}) {
  const label = TARGET_LABELS[target] || `${target} (100% Replay)`;
  const dateIso = new Date().toISOString().slice(0, 10);
  const title = sanitizeYoutubeTitle(customTitle || `Iron Bastion — ${label} | 1080p60 WebGL2 (${dateIso})`);

  if (customDescription) return { title, description: sanitizeYoutubeDescription(customDescription) };

  const exp = replayData?.expected || {};
  const v = probe?.video;
  const a = probe?.audio;
  const durSec = Math.round(probe?.durationSec || (replayData?.totalTicks || 0) / 60);
  const mm = String(Math.floor(durSec / 60)).padStart(2, '0');
  const ss = String(durSec % 60).padStart(2, '0');

  const lines = [
    `Iron Bastion — ${label} recorded at native 1920x1080 @ 60 FPS.`,
    '',
    'Run Telemetry (100% Deterministic Replay Parity):',
    `- Score: ${exp.score ?? 'n/a'} | Shield: ${exp.shield ?? 'n/a'}% | Deaths: ${exp.deaths ?? 0} | Bombs used: ${exp.bombsUsed ?? 0}`,
    `- Enemies: ${exp.enemiesKilled ?? 0}/${exp.enemiesSpawned ?? 0} | Rings: ${exp.ringsCollected ?? 0}/${exp.ringsSpawned ?? 0}`,
    `- Bosses defeated: ${exp.bossesDefeated ?? 0} | Barbettes: ${exp.barbettesDestroyed ?? 0} | Generators: ${exp.gensDestroyed ?? 0}`,
    `- Duration: ${mm}:${ss} (${replayData?.totalTicks ?? 0} fixed 60 Hz ticks)`,
    '',
    'Technical Stack & Video Pipeline:',
    '- Engine: WebGL2 / Three.js rail-shooter with 60 Hz deterministic fixed-timestep physics & procedural WebAudio synthesizer',
    `- Capture & Mastering: ${v ? `${v.codec.toUpperCase()} ${v.width}x${v.height}@${v.avgFrameRate}fps` : '1080p60'} Rec.709 (OBS VA-API CQP, ffmpeg hqdn3d + libx264 High +faststart)`,
    `- Audio: ${a ? `${a.codec.toUpperCase()} ${a.sampleRate}Hz ${a.channels}ch (mean ${a.meanDb}dB, peak ${a.maxDb}dB)` : 'AAC 48kHz Stereo'}`,
    `- Build: v${version} (${commitHash})`,
  ];
  return { title, description: sanitizeYoutubeDescription(lines.join('\n')) };
}

export function resolveYutuBin() {
  return resolveBin(null, 'yutu');
}

export function buildYutuAuthEnv(yutuDir) {
  const credPath = path.join(yutuDir, 'client_secret.json');
  const tokenPath = path.join(yutuDir, 'youtube.token.json');
  if (!fs.existsSync(credPath)) throw new Error(`Missing yutu OAuth client secret: ${credPath}`);
  if (!fs.existsSync(tokenPath)) {
    throw new Error(
      `Missing yutu OAuth token: ${tokenPath} (run 'cd ${yutuDir} && yutu auth -c client_secret.json -t youtube.token.json')`
    );
  }
  return {
    ...process.env,
    YUTU_CREDENTIAL: fs.readFileSync(credPath).toString('base64'),
    YUTU_CACHE_TOKEN: fs.readFileSync(tokenPath).toString('base64'),
  };
}

function verifyYutuChannel(yutuBin, yutuEnv) {
  const res = spawnSync(yutuBin, ['channel', 'list', '--for', 'mine', '--parts', 'snippet', '--output', 'json'], {
    cwd: ROOT,
    env: yutuEnv,
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`yutu auth check failed (code=${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
  }
  const parsed = JSON.parse(res.stdout || '[]');
  const ch = Array.isArray(parsed) ? parsed[0] : parsed;
  return {
    id: ch?.id || 'unknown',
    title: ch?.snippet?.title || 'unknown',
    customUrl: ch?.snippet?.customUrl || '',
  };
}

function runRecordStage(opts) {
  const args = [
    './scripts/record_obs.mjs',
    '--mode',
    'replay',
    '--target',
    opts.target,
    '--width',
    '1920',
    '--height',
    '1080',
    '--fps',
    '60',
    '--format',
    'mp4',
    '--encoder',
    'vaapi',
    '--rate-control',
    'cqp',
    '--qp',
    String(opts.qp),
    '--audio',
    'isolated',
    '--monitor-audio',
    '0',
    '--analysis',
    opts.analysis ? '1' : '0',
    '--background',
    '1',
    '--fullscreen',
    '0',
    '--snapshots',
    '0',
    '--out-dir',
    opts.outDir,
  ];
  console.log(`[YOUTUBE:1/4] Recording 1080p60 master (${opts.target}, VA-API CQP ${opts.qp}, 1:1 no-rescale)...`);
  const res = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  if (res.status !== 0) throw new Error(`OBS replay recording failed with exit code ${res.status}`);
}

export function buildYoutubeEncodeArgs({ inputPath, outputPath, preset = 'medium', crf = 16 }) {
  return [
    '-y',
    '-loglevel',
    'warning',
    '-stats',
    '-i',
    inputPath,
    '-vf',
    'hqdn3d=1.5:1.5:4:4',
    '-c:v',
    'libx264',
    '-preset',
    preset,
    '-crf',
    String(crf),
    '-pix_fmt',
    'yuv420p',
    '-g',
    '120',
    '-bf',
    '3',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-colorspace',
    'bt709',
    '-c:a',
    'copy',
    '-movflags',
    '+faststart',
    outputPath,
  ];
}

function runYoutubeEncodeStage(ffmpegBin, rawMp4, ytMp4, opts) {
  console.log(`[YOUTUBE:2/4] Mastering for YouTube (hqdn3d + libx264 preset=${opts.preset} crf=${opts.crf})...`);
  const args = buildYoutubeEncodeArgs({
    inputPath: rawMp4,
    outputPath: ytMp4,
    preset: opts.preset,
    crf: opts.crf,
  });
  const res = spawnSync(ffmpegBin, args, { cwd: ROOT, stdio: 'inherit' });
  if (res.status !== 0) throw new Error(`ffmpeg YouTube encode failed with exit code ${res.status}`);
}

function extractThumbnail(ffmpegBin, videoPath, thumbPath, durationSec) {
  fs.mkdirSync(path.dirname(thumbPath), { recursive: true });
  const seekSec = Math.max(1, Math.round((durationSec || 60) * 0.78));
  console.log(`[YOUTUBE:3/4] Extracting thumbnail at t=${seekSec}s -> ${path.relative(ROOT, thumbPath)}...`);
  const res = spawnSync(
    ffmpegBin,
    [
      '-y',
      '-loglevel',
      'error',
      '-ss',
      String(seekSec),
      '-i',
      videoPath,
      '-frames:v',
      '1',
      '-q:v',
      '2',
      thumbPath,
    ],
    { cwd: ROOT, encoding: 'utf8' }
  );
  if (res.status !== 0 || !fs.existsSync(thumbPath)) {
    throw new Error(`Thumbnail extraction failed: ${(res.stderr || '').trim()}`);
  }
}

function uploadWithYutu({ yutuBin, yutuEnv, ytMp4, thumbPath, meta, opts }) {
  const relVideo = path.relative(ROOT, ytMp4);
  const relThumb = path.relative(ROOT, thumbPath);
  if (relVideo.startsWith('..') || relThumb.startsWith('..')) {
    throw new Error(`yutu sandbox requires paths inside repo root; got video=${relVideo}, thumb=${relThumb}`);
  }
  const args = [
    'video',
    'insert',
    '--file',
    relVideo,
    '--title',
    meta.title,
    '--description',
    meta.description,
    '--categoryId',
    '20',
    '--privacy',
    opts.privacy,
    '--forKids=false',
    '--tags',
    opts.tags,
    '--thumbnail',
    relThumb,
    '--output',
    'json',
    '--yes',
  ];
  console.log(`[YOUTUBE:4/4] Uploading via yutu (privacy=${opts.privacy}, file=${relVideo})...`);
  const res = spawnSync(yutuBin, args, { cwd: ROOT, env: yutuEnv, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`yutu video insert failed (code=${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
  }
  const parsed = JSON.parse(res.stdout || '{}');
  const videoId = parsed?.id || parsed?.data?.id || null;
  if (!videoId) throw new Error(`yutu upload returned unexpected payload: ${res.stdout?.slice(0, 300)}`);
  return videoId;
}

async function main() {
  const opts = parsePublishCli(process.argv.slice(2));
  const ffmpegBin = resolveFfmpegBin();
  const yutuBin = resolveYutuBin();
  if (!ffmpegBin) throw new Error('ffmpeg is required');
  if (!yutuBin) throw new Error('yutu CLI is required (install via brew install yutu)');

  const replayPath = path.join(REPLAY_DIR, `${opts.target}.ibr2`);
  if (!fs.existsSync(replayPath)) throw new Error(`Replay not found: ${replayPath}`);
  const replayData = readIbr2FileSync(replayPath);

  const yutuEnv = buildYutuAuthEnv(opts.yutuDir);
  const channel = verifyYutuChannel(yutuBin, yutuEnv);
  console.log(`[YOUTUBE:AUTH] Verified channel: ${channel.title} (${channel.customUrl || channel.id})`);

  const rawMp4 = path.join(opts.outDir, `${opts.target}.mp4`);
  const ytMp4 = path.join(opts.outDir, `${opts.target}_youtube_1080p60.mp4`);
  const thumbPath = path.join(opts.outDir, 'frames', `${opts.target}_thumb.jpg`);

  if (!opts.skipRecord) runRecordStage(opts);
  if (!fs.existsSync(rawMp4)) throw new Error(`Master MP4 not found: ${rawMp4}`);

  if (!opts.skipEncode || !fs.existsSync(ytMp4)) runYoutubeEncodeStage(ffmpegBin, rawMp4, ytMp4, opts);

  const probe = probeRecordedVideo(ytMp4);
  extractThumbnail(ffmpegBin, ytMp4, thumbPath, probe?.durationSec);

  const meta = buildYoutubeMetadata({
    target: opts.target,
    replayData,
    probe,
    version: readPackageVersion(),
    commitHash: readGitShortHash(),
    customTitle: opts.title,
    customDescription: opts.description,
  });

  const sizeMb = (fs.statSync(ytMp4).size / (1024 * 1024)).toFixed(1);
  if (opts.dryRun) {
    console.log(
      `PASS [YOUTUBE:DRY-RUN] Ready to upload ${path.relative(ROOT, ytMp4)} (${sizeMb} MB, ${probe?.durationSec}s, ${probe?.bitrateKbps} kbps) to ${channel.title}`
    );
    console.log(`  TITLE: ${meta.title}`);
    console.log(`  PRIVACY: ${opts.privacy} | THUMB: ${path.relative(ROOT, thumbPath)}`);
    return;
  }

  const videoId = uploadWithYutu({ yutuBin, yutuEnv, ytMp4, thumbPath, meta, opts });
  console.log(`PASS [YOUTUBE:UPLOADED] https://www.youtube.com/watch?v=${videoId}`);
  console.log(`  CHANNEL: ${channel.title} (${channel.customUrl || channel.id}) | PRIVACY: ${opts.privacy}`);
  console.log(
    `  FILE: ${path.relative(ROOT, ytMp4)} (${sizeMb} MB, ${probe?.bitrateKbps} kbps) | TITLE: ${meta.title}`
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
