/**
 * Live 1080p60 hardware VA-API + isolated PipeWire audio recorder for Iron Bastion E2E scripts.
 * Reuses isolated OBS configuration (`obs_env.mjs`) and WebSocket v5 control (`obs_ws.mjs`)
 * so the user's personal ~/.config/obs-studio and desktop audio are never touched.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitProcessExit } from './cdp.mjs';
import {
  OBS_VIDEO_SOURCE_NAME,
  checkObsEnvironment,
  createIsolatedAudioSink,
  createIsolatedObsConfig,
  findWindowByClass,
  formatXcompositeCaptureWindow,
  getActiveWindowId,
  probeRecordedVideo,
  remuxToMp4,
  sendWindowToBackground,
  spawnIsolatedObs,
} from './obs_env.mjs';
import { connectObsWs, retryWithWakeup } from './obs_ws.mjs';
import { probeVideoMetadata } from './screencast.mjs';

const CHROME_LIVE_FLAGS = [
  '--autoplay-policy=no-user-gesture-required',
  '--window-position=0,0',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
];

function waitObsReady(obsWs, obsProc, timeoutMs = 15000) {
  return retryWithWakeup({
    proc: obsProc,
    timeoutMs,
    fallbackMs: 150,
    exitError: (code) => new Error(`OBS exited (code=${code}) before GetRecordStatus ready`),
    timeoutError: () => new Error(`OBS did not become ready within ${timeoutMs}ms`),
    attempt: () => obsWs.call('GetRecordStatus'),
    subscribeWakeup: (wake) => obsWs.onEvent?.(() => wake()) || null,
  });
}

async function shutdownObs(obsWs, obsProc) {
  obsWs?.close();
  if (!obsProc || obsProc.exitCode !== null) return;
  try {
    obsProc.kill('SIGTERM');
  } catch {}
  await waitProcessExit(obsProc, { timeoutMs: 4000, forceSignal: 'SIGKILL' });
}

function waitObsCaptureActive(obsWs, obsProc, timeoutMs = 3000) {
  return retryWithWakeup({
    proc: obsProc,
    timeoutMs,
    fallbackMs: 80,
    exitError: (code) => new Error(`OBS exited (code=${code}) before XComposite capture became active`),
    timeoutError: () => new Error(`OBS capture did not report activeFps > 0 within ${timeoutMs}ms`),
    attempt: async () => {
      const st = await obsWs.call('GetStats');
      if (Number(st?.activeFps) > 0) return st;
      throw new Error('OBS activeFps still 0');
    },
    subscribeWakeup: (wake) => obsWs.onEvent?.(() => wake()) || null,
  });
}

function buildObsStats(startStats, lastStats) {
  return {
    avgObsFps: Number((lastStats?.activeFps || 0).toFixed(2)),
    renderSkipped: Math.max(0, (lastStats?.renderSkippedFrames ?? 0) - (startStats?.renderSkippedFrames ?? 0)),
    outputSkipped: Math.max(0, (lastStats?.outputSkippedFrames ?? 0) - (startStats?.outputSkippedFrames ?? 0)),
  };
}

/**
 * Opens a visible Chromium `--app` session paired with an ephemeral OBS Studio instance
 * capturing the XComposite window + isolated PipeWire sink into `outPath` (MP4 +faststart).
 */
export async function openObsLiveSession({
  url,
  label,
  outPath,
  width = 1920,
  height = 1080,
  fps = 60,
  gpu = 'vulkan',
  encoder: requestedEncoder = 'x264',
  background = true,
}) {
  const env = checkObsEnvironment();
  if (!env.ok) {
    throw new Error(`OBS live recorder unavailable; missing: ${env.missing.join(', ')}`);
  }
  const outDir = path.dirname(outPath);
  fs.mkdirSync(outDir, { recursive: true });

  const safeLabel = String(label || 'live').replace(/[^a-zA-Z0-9_-]/g, '_');
  const windowClass = `IronBastionLive-${process.pid}-${safeLabel}`;
  const audio = env.pactlBin
    ? createIsolatedAudioSink({ sinkName: `ib_live_${process.pid}_${safeLabel}`, monitor: false })
    : null;
  const prevWin = background ? getActiveWindowId() : null;
  const encoder = requestedEncoder === 'vaapi' && env.vaapiDevice ? 'vaapi' : 'x264';

  let session = null;
  let obsCfg = null;
  let obsChild = null;
  let obsWs = null;
  let recordingActive = false;
  let rawOutputPath = null;
  let startStats = null;
  let cleaned = false;

  const onSignal = (sig) => {
    cleanup()
      .catch(() => {})
      .finally(() => process.exit(sig === 'SIGINT' ? 130 : 143));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  async function cleanup() {
    if (cleaned) return;
    cleaned = true;
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (recordingActive && obsWs) {
      try {
        await obsWs.call('StopRecord');
      } catch {}
      recordingActive = false;
    }
    try {
      await shutdownObs(obsWs, obsChild?.proc);
    } catch {}
    obsWs = null;
    if (rawOutputPath && path.resolve(rawOutputPath) !== path.resolve(outPath)) {
      try {
        fs.rmSync(rawOutputPath, { force: true });
      } catch {}
      rawOutputPath = null;
    }
    try {
      obsCfg?.cleanup();
    } catch {}
    obsCfg = null;
    try {
      audio?.cleanup?.();
    } catch {}
    try {
      await session?.close?.();
    } catch {}
    session = null;
  }

  try {
    session = await openSession(
      url,
      label,
      { width, height, mobile: false, touch: false },
      {
        gpu,
        headless: false,
        fullscreen: false,
        appMode: true,
        windowClass,
        extraFlags: CHROME_LIVE_FLAGS,
        env: { ...process.env, ...(audio?.sinkName ? { PULSE_SINK: audio.sinkName } : {}) },
        emulateMetrics: false,
      }
    );

    const winMeta = await findWindowByClass(windowClass, 15000, { proc: session.chrome });
    if (background) sendWindowToBackground(winMeta.wid, prevWin);

    const wsPort = await getFreePort();
    obsCfg = createIsolatedObsConfig({
      width,
      height,
      fps,
      outDir,
      encoder,
      vaapiDevice: env.vaapiDevice || '/dev/dri/renderD128',
      rateControl: 'CQP',
      qp: 26,
      crf: 19,
      preset: 'ultrafast',
      audioDeviceId: audio?.monitorSource || null,
      wsPort,
    });
    obsChild = spawnIsolatedObs({ obsBin: env.obsBin, xdgConfigHome: obsCfg.xdgConfigHome });
    obsWs = await connectObsWs({
      port: wsPort,
      password: obsCfg.password,
      timeoutMs: 20000,
      proc: obsChild.proc,
    });
    await waitObsReady(obsWs, obsChild.proc, 15000);
    await obsWs.call('SetInputSettings', {
      inputName: OBS_VIDEO_SOURCE_NAME,
      inputSettings: {
        capture_window: formatXcompositeCaptureWindow(winMeta),
        swap_redblue: false,
        show_cursor: false,
        include_border: false,
      },
      overlay: true,
    });
    await waitObsCaptureActive(obsWs, obsChild.proc, 3000);
    if (background) sendWindowToBackground(winMeta.wid, prevWin);
  } catch (err) {
    await cleanup();
    throw err;
  }

  async function startRecording() {
    startStats = await obsWs.call('GetStats');
    const started = obsWs.waitForEvent(
      'RecordStateChanged',
      (d) => d.outputState === 'OBS_WEBSOCKET_OUTPUT_STARTED',
      15000
    );
    started.catch(() => {});
    await obsWs.call('StartRecord');
    await started;
    recordingActive = true;
  }

  async function captureCleanPng(pngPath) {
    fs.mkdirSync(path.dirname(pngPath), { recursive: true });
    const outFile = pngPath.replace(/\.png$/i, '.jpg');
    await obsWs.call('SaveSourceScreenshot', {
      sourceName: OBS_VIDEO_SOURCE_NAME,
      imageFormat: 'jpg',
      imageCompressionQuality: 92,
      imageFilePath: outFile,
      imageWidth: width,
      imageHeight: height,
    });
    return outFile;
  }

  async function finishRecording() {
    const stopped = obsWs.waitForEvent(
      'RecordStateChanged',
      (d) => d.outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED',
      20000
    );
    stopped.catch(() => {});
    const resp = await obsWs.call('StopRecord');
    const ev = await stopped;
    recordingActive = false;
    const lastStats = await obsWs.call('GetStats').catch(() => null);
    const rawPath = ev?.outputPath || resp?.outputPath || null;
    rawOutputPath = rawPath;

    await shutdownObs(obsWs, obsChild?.proc);
    obsWs = null;
    if (!rawPath || !fs.existsSync(rawPath)) {
      throw new Error(`OBS did not produce output file at ${rawPath}`);
    }
    try {
      remuxToMp4(rawPath, outPath);
    } finally {
      if (path.resolve(rawPath) !== path.resolve(outPath)) {
        try {
          fs.rmSync(rawPath, { force: true });
        } catch {}
      }
      rawOutputPath = null;
    }

    const stats = buildObsStats(startStats, lastStats);
    const meta = probeVideoMetadata(outPath);
    const av = probeRecordedVideo(outPath);
    return { ...meta, ...stats, encoder, audio: av?.audio || null };
  }

  return {
    session,
    audioSinkName: audio?.sinkName || null,
    encoder,
    startRecording,
    captureCleanPng,
    finishRecording,
    cleanup,
  };
}
