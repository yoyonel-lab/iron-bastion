#!/usr/bin/env node
/**
 * Measures temporal shimmer (oscillation flip % and temporal MAD) across ROIs of an MP4 video.
 * Usage:
 *   node scripts/measure_video_shimmer.mjs --video <path> --start <sec> --dur <sec> --roi name:x:y:w:h
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function clampRoi(roi, width, height) {
  const x0 = Math.max(0, Math.min(width, Math.floor(roi.x)));
  const y0 = Math.max(0, Math.min(height, Math.floor(roi.y)));
  const x1 = Math.max(x0, Math.min(width, Math.floor(roi.x + roi.w)));
  const y1 = Math.max(y0, Math.min(height, Math.floor(roi.y + roi.h)));
  return { x0, y0, x1, y1, pixels: (x1 - x0) * (y1 - y0) };
}

function accumulateFramePair(fPrev, fCurr, fNext, width, bounds, acc) {
  for (let y = bounds.y0; y < bounds.y1; y++) {
    const row = y * width;
    for (let x = bounds.x0; x < bounds.x1; x++) {
      const idx = row + x;
      const d1 = fCurr[idx] - fPrev[idx];
      acc.madSum += Math.abs(d1);
      acc.madCount++;
      if (!fNext) continue;
      const d2 = fNext[idx] - fCurr[idx];
      acc.tripletCount++;
      if (d1 * d2 < 0) acc.flipCount++;
    }
  }
}

function measureSingleRoi(frames, width, height, roi) {
  const bounds = clampRoi(roi, width, height);
  if (bounds.pixels === 0 || frames.length < 2) {
    return { oscFlipPct: 0, temporalMad: 0 };
  }
  const acc = { madSum: 0, madCount: 0, flipCount: 0, tripletCount: 0 };
  for (let t = 1; t < frames.length; t++) {
    accumulateFramePair(
      frames[t - 1],
      frames[t],
      t + 1 < frames.length ? frames[t + 1] : null,
      width,
      bounds,
      acc
    );
  }
  return {
    oscFlipPct: acc.tripletCount > 0 ? (acc.flipCount / acc.tripletCount) * 100 : 0,
    temporalMad: acc.madCount > 0 ? acc.madSum / acc.madCount : 0,
  };
}

/**
 * Computes deterministic oscillation-flip percentage and temporal MAD across luma frames.
 * @param {Array<Uint8Array | Buffer>} frames Grayscale frames (`width * height` bytes each).
 * @param {number} width Frame width in pixels.
 * @param {number} height Frame height in pixels.
 * @param {Array<{ name: string, x: number, y: number, w: number, h: number }>} [rois]
 */
export function computeOscFlipFromFrames(frames, width, height, rois) {
  const list = rois && rois.length > 0 ? rois : [{ name: 'full', x: 0, y: 0, w: width, h: height }];
  let flipPctSum = 0;
  let madSum = 0;
  /** @type {Record<string, { oscFlipPct: number, temporalMad: number }>} */
  const byRoi = {};

  for (const roi of list) {
    const res = measureSingleRoi(frames, width, height, roi);
    byRoi[roi.name] = res;
    flipPctSum += res.oscFlipPct;
    madSum += res.temporalMad;
  }

  return {
    oscFlipPct: flipPctSum / list.length,
    temporalMad: madSum / list.length,
    rois: byRoi,
  };
}

function parseArgs(argv) {
  let video = '';
  let start = '0';
  let dur = '2';
  const rois = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--video' && argv[i + 1]) video = argv[++i];
    else if (a === '--start' && argv[i + 1]) start = argv[++i];
    else if (a === '--dur' && argv[i + 1]) dur = argv[++i];
    else if (a === '--roi' && argv[i + 1]) {
      const parts = argv[++i].split(':');
      if (parts.length !== 5) throw new Error(`Invalid --roi "${parts.join(':')}" (expected name:x:y:w:h)`);
      rois.push({
        name: parts[0],
        x: Number(parts[1]),
        y: Number(parts[2]),
        w: Number(parts[3]),
        h: Number(parts[4]),
      });
    }
  }
  if (!video) throw new Error('Missing required --video <path>');
  return { video, start, dur, rois };
}

function probeVideoSize(videoPath) {
  const out = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=p=0:s=x',
      videoPath,
    ],
    { encoding: 'utf8' }
  ).trim();
  const [wStr, hStr] = out.split('x');
  const width = Number(wStr);
  const height = Number(hStr);
  if (!(width >= 1 && height >= 1)) throw new Error(`Could not determine video size for ${videoPath}: "${out}"`);
  return { width, height };
}

function extractLumaFrames(videoPath, start, dur, width, height) {
  const raw = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-ss',
      String(start),
      '-t',
      String(dur),
      '-i',
      videoPath,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      '-',
    ],
    { maxBuffer: 512 * 1024 * 1024 }
  );
  const frameSize = width * height;
  const count = Math.floor(raw.length / frameSize);
  const frames = [];
  for (let i = 0; i < count; i++) {
    frames.push(new Uint8Array(raw.buffer, raw.byteOffset + i * frameSize, frameSize));
  }
  return frames;
}

function main() {
  const { video, start, dur, rois } = parseArgs(process.argv.slice(2));
  const { width, height } = probeVideoSize(video);
  const frames = extractLumaFrames(video, start, dur, width, height);
  const result = computeOscFlipFromFrames(frames, width, height, rois);
  console.log(JSON.stringify(result));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
