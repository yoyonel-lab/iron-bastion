#!/usr/bin/env node
/**
 * OBS Studio Instrumented Recorder for Iron Bastion (Replays 100% & Live Runs).
 *
 * Orchestrates:
 *  - Local no-cache HTTP server (`./scripts/serve.sh`, ISO `task play`)
 *  - Isolated PipeWire/PulseAudio null-sink (zero mic/desktop bleed; optional loopback monitor)
 *  - Visible Chromium `--app` WebGL2 Vulkan window (`--start-fullscreen` for borderless 1080p)
 *  - Ephemeral isolated OBS Studio (`XDG_CONFIG_HOME` temp dir; never touches ~/.config/obs-studio)
 *  - OBS WebSocket v5 control (Xcomposite binding, StartRecord/StopRecord, live stats, PNG snaps)
 *  - Lossless `.mkv -> .mp4 +faststart` remux + `ffprobe` & `volumedetect` verification
 *
 * Usage:
 *   node scripts/record_obs.mjs --mode check
 *   node scripts/record_obs.mjs --mode replay --target sector1 --width 1920 --height 1080 --fps 60
 *   node scripts/record_obs.mjs --mode live --name demo --monitor-audio 1
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getFreePort,
  openSession,
  sleep,
  startStaticServerReady,
  waitForGame,
  waitProcessExit,
  waitUntil,
} from './lib/cdp.mjs';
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
  resolveVaapiDevice,
  sendWindowToBackground,
  spawnIsolatedObs,
  waitPulseAudioSinkInput,
} from './lib/obs_env.mjs';
import { connectObsWs, retryWithWakeup } from './lib/obs_ws.mjs';
import { readIbr2FileSync } from './lib/read_ibr2.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const REPLAY_DIR = path.join(ROOT, 'replays');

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

export function parseCli(argv) {
  const mode = readFlag(argv, '--mode', 'replay').toLowerCase();
  const target = readFlag(argv, '--target', 'sector1');
  const name = readFlag(argv, '--name', '');
  const width = Number(readFlag(argv, '--width', '1920'));
  const height = Number(readFlag(argv, '--height', '1080'));
  const fps = Number(readFlag(argv, '--fps', '60'));
  const format = readFlag(argv, '--format', 'mp4').toLowerCase();
  const encoder = readFlag(argv, '--encoder', 'vaapi').toLowerCase();
  const rateControl = readFlag(argv, '--rate-control', 'cqp').toUpperCase();
  const bitrate = Number(readFlag(argv, '--bitrate', '12000'));
  const maxrate = Number(readFlag(argv, '--maxrate', '16000'));
  const qp = Number(readFlag(argv, '--qp', '24'));
  const crf = Number(readFlag(argv, '--crf', '18'));
  const preset = readFlag(argv, '--preset', 'veryfast').toLowerCase();
  const audio = readFlag(argv, '--audio', 'isolated').toLowerCase();
  const monitorDefault = mode === 'live' ? '1' : '0';
  const monitorAudio = readFlag(argv, '--monitor-audio', monitorDefault) === '1';
  const analysis = readFlag(argv, '--analysis', '0') === '1';
  const bgDefault = mode === 'replay' ? '1' : '0';
  const background = readFlag(argv, '--background', bgDefault) === '1';
  const fullscreenOpt = readFlag(argv, '--fullscreen', '0').toLowerCase();
  const fullscreen = fullscreenOpt === '1' || (fullscreenOpt === 'auto' && width >= 1920 && height >= 1080);
  const snapshots = readFlag(argv, '--snapshots', '0') === '1';
  const query = readFlag(argv, '--query', '');
  const outDir = path.resolve(ROOT, readFlag(argv, '--out-dir', 'artifacts/replays'));
  const maxSec = Number(readFlag(argv, '--max-sec', '0'));
  const gpu = process.env.SWIFTSHADER === '1' ? 'swiftshader' : 'vulkan';

  if (!['check', 'replay', 'live'].includes(mode)) {
    throw new Error(`--mode must be check, replay, or live; got ${mode}`);
  }
  if (!['mp4', 'mkv'].includes(format)) {
    throw new Error(`--format must be mp4 or mkv; got ${format}`);
  }
  if (!['vaapi', 'x264', 'hevc_vaapi'].includes(encoder)) {
    throw new Error(`--encoder must be vaapi, x264, or hevc_vaapi; got ${encoder}`);
  }
  if (!['isolated', 'desktop', 'off'].includes(audio)) {
    throw new Error(`--audio must be isolated, desktop, or off; got ${audio}`);
  }
  return {
    mode,
    target,
    name,
    width,
    height,
    fps,
    format,
    encoder,
    rateControl,
    bitrate,
    maxrate,
    qp,
    crf,
    preset,
    audio,
    monitorAudio,
    analysis,
    background,
    fullscreen,
    snapshots,
    query,
    outDir,
    maxSec,
    gpu,
  };
}

function resolveTargetFiles(target) {
  const files = fs
    .readdirSync(REPLAY_DIR)
    .filter((f) => f.endsWith('.ibr2'))
    .sort();
  if (target === 'all') return files;
  const wanted = `${target}.ibr2`;
  if (!files.includes(wanted)) {
    throw new Error(`Replay not found: ${wanted} (available: ${files.join(', ')})`);
  }
  return [wanted];
}

function diffParity(expected, actual) {
  const diffs = [];
  for (const k of PARITY_KEYS) {
    if (expected[k] !== actual[k]) diffs.push(`${k}: exp=${expected[k]} got=${actual[k]}`);
  }
  return diffs;
}

function setupAudioSink(opts, tag) {
  if (opts.audio === 'off') return { sinkName: null, audioDeviceId: null, chromeEnv: null, cleanup: () => {} };
  if (opts.audio === 'desktop')
    return { sinkName: null, audioDeviceId: 'default', chromeEnv: null, cleanup: () => {} };
  const sinkName = `iron_bastion_rec_${process.pid}_${tag}`;
  const sink = createIsolatedAudioSink({ sinkName, monitor: opts.monitorAudio });
  return {
    sinkName: sink.sinkName,
    audioDeviceId: sink.monitorSource,
    chromeEnv: {
      PULSE_SINK: sink.sinkName,
      PULSE_PROP: 'application.name=IronBastionRec',
    },
    cleanup: () => sink.cleanup(),
  };
}

async function shutdownObsProcess(obsWs, obsProc) {
  obsWs?.close();
  if (!obsProc || obsProc.exitCode !== null) return;
  try {
    obsProc.kill('SIGTERM');
  } catch {}
  await waitProcessExit(obsProc, { timeoutMs: 4000, forceSignal: 'SIGKILL' });
}

/**
 * Waits until OBS finishes initializing its scene collection (`GetRecordStatus` succeeds):
 * re-probes immediately on any OBS WebSocket event (`onEvent`), fails fast on `obsProc` exit,
 * with a bounded 150ms fallback timer if OBS emits no event during init.
 */
function waitObsReady(obsWs, obsProc = null, timeoutMs = 15000) {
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

function runPeriodicUntilDone({ intervalMs = 500, signal = null, onTick }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let running = false;
    let timer = null;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      if (timer) clearInterval(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(val);
    };
    const onAbort = () => finish(resolve);
    if (signal?.aborted) {
      finish(resolve);
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setInterval(() => {
      if (settled || running) return;
      running = true;
      Promise.resolve(onTick())
        .then((done) => {
          running = false;
          if (done) finish(resolve);
        })
        .catch((err) => finish(reject, err));
    }, intervalMs);
  });
}

async function startObsHarness(opts, envCheck, audioDeviceId, winMeta) {
  const wsPort = await getFreePort();
  const encoder = opts.encoder === 'vaapi' && !envCheck.vaapiDevice ? 'x264' : opts.encoder;
  const vaapiDevice = envCheck.vaapiDevice || resolveVaapiDevice() || '/dev/dri/renderD128';
  const obsCfg = createIsolatedObsConfig({
    width: opts.width,
    height: opts.height,
    fps: opts.fps,
    outDir: opts.outDir,
    encoder,
    vaapiDevice,
    rateControl: opts.rateControl,
    bitrate: opts.bitrate,
    maxrate: opts.maxrate,
    qp: opts.qp,
    crf: opts.crf,
    preset: opts.preset,
    audioDeviceId,
    wsPort,
  });
  const obsChild = spawnIsolatedObs({ obsBin: envCheck.obsBin, xdgConfigHome: obsCfg.xdgConfigHome });
  const obsWs = await connectObsWs({
    port: wsPort,
    password: obsCfg.password,
    timeoutMs: 20000,
    proc: obsChild.proc,
  });
  await waitObsReady(obsWs, obsChild.proc, 15000);
  const captureWindow = formatXcompositeCaptureWindow(winMeta);
  await obsWs.call('SetInputSettings', {
    inputName: OBS_VIDEO_SOURCE_NAME,
    inputSettings: {
      capture_window: captureWindow,
      swap_redblue: false,
      show_cursor: opts.mode === 'live',
      include_border: false,
    },
    overlay: true,
  });
  await sleep(300); // sleep-allow: frame-yield (OBS XComposite window texture bind settle)
  return { obsCfg, obsChild, obsWs, encoder };
}

async function startObsRecording(obsWs) {
  const startedPromise = obsWs.waitForEvent(
    'RecordStateChanged',
    (d) => d.outputState === 'OBS_WEBSOCKET_OUTPUT_STARTED',
    15000
  );
  await obsWs.call('StartRecord');
  await startedPromise;
}

async function stopObsRecording(obsWs) {
  const stoppedPromise = obsWs.waitForEvent(
    'RecordStateChanged',
    (d) => d.outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED',
    20000
  );
  const resp = await obsWs.call('StopRecord');
  const ev = await stoppedPromise;
  return ev?.outputPath || resp?.outputPath || null;
}

async function captureFormalSnapshot(obsWs, evalJS, snapDir, targetName, tag, opts) {
  fs.mkdirSync(snapDir, { recursive: true });
  const snapPath = path.join(snapDir, `${targetName}_${tag}.png`);
  await obsWs.call('SaveSourceScreenshot', {
    sourceName: OBS_VIDEO_SOURCE_NAME,
    imageFormat: 'png',
    imageFilePath: snapPath,
    imageWidth: opts.width,
    imageHeight: opts.height,
  });
  const state = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    if (!g) return null;
    const round3 = (v) => v ? [Number(v.x.toFixed(2)), Number(v.y.toFixed(2)), Number(v.z.toFixed(2))] : null;
    const activeBoss = [g.boss, g.canyonBoss, g.boaBoss].find((b) => b?.root?.visible);
    const rs = g.getReplayStatus?.() || {};
    return {
      tick: rs.tick ?? 0,
      fsm: g.state?.fsm?.current || null,
      level: g.state?.level ?? 0,
      score: g.state?.score ?? 0,
      drawCalls: g.getDrawCalls?.() ?? 0,
      viewport: [window.innerWidth, window.innerHeight],
      arwing: round3(g.arwing?.shipRoot?.position),
      camera: round3(g.camera?.position),
      boss: activeBoss ? round3(activeBoss.root.position) : null,
    };
  })()`);
  return { tag, path: snapPath, state };
}

function finalizeRecordingFile(rawPath, finalPath, format) {
  if (!rawPath || !fs.existsSync(rawPath)) {
    throw new Error(`OBS did not produce an output file at ${rawPath}`);
  }
  if (format === 'mp4') {
    remuxToMp4(rawPath, finalPath);
    if (path.resolve(rawPath) !== path.resolve(finalPath)) fs.unlinkSync(rawPath);
    return finalPath;
  }
  if (path.resolve(rawPath) !== path.resolve(finalPath)) {
    fs.renameSync(rawPath, finalPath);
  }
  return finalPath;
}

function formatMb(bytes) {
  return (Number(bytes || 0) / (1024 * 1024)).toFixed(1);
}

function logObsProgress(prefix, rec, stats, extra = '') {
  const fps = Number(stats?.activeFps || 0).toFixed(1);
  const rSkip = stats?.renderSkippedFrames ?? 0;
  const oSkip = stats?.outputSkippedFrames ?? 0;
  const cpu = Number(stats?.cpuUsage || 0).toFixed(1);
  const tc = (rec?.outputTimecode || '00:00:00.000').slice(0, 10);
  const mb = formatMb(rec?.outputBytes);
  const line = `[OBS:${prefix}] ${extra}fps=${fps} rSkip=${rSkip} oSkip=${oSkip} cpu=${cpu}% time=${tc} size=${mb}MB`;
  if (process.stdout.isTTY) process.stdout.write(`\r${line}   `);
  else console.log(line);
}

async function prepareGamePage(session, sinkName = null) {
  const pre = await waitForGame(session.evalJS);
  if (!pre?.gameLoaded) throw new Error('Game failed to load in Chromium');
  try {
    await waitUntil(session.evalJS, 'Boolean(window.__BOOT_METRICS__?.wave2CompileEndMs)', {
      label: 'wave2 shader precompile',
      timeoutMs: 8000,
    });
  } catch {}
  await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const s = g?.sound?.sound || g?.sound;
    s?.init?.();
    s?.ctx?.resume?.();
    return Boolean(s?.ctx);
  })()`);
  if (sinkName) {
    await waitPulseAudioSinkInput(sinkName);
  }
}

async function maybeCaptureScheduledSnapshots({
  obsWs,
  evalJS,
  snapDir,
  targetName,
  opts,
  snapThresholds,
  frac,
  snapshots,
}) {
  if (!opts.snapshots) return;
  for (const s of snapThresholds) {
    if (!s.done && frac >= s.frac) {
      s.done = true;
      snapshots.push(await captureFormalSnapshot(obsWs, evalJS, snapDir, targetName, s.tag, opts));
    }
  }
}

async function monitorReplayRecording({
  obsWs,
  session,
  data,
  opts,
  snapDir,
  targetName,
  isAborted,
  abortSignal,
}) {
  const snapThresholds = [
    { frac: 0.03, tag: '01_start', done: false },
    { frac: 0.35, tag: '02_corridor', done: false },
    { frac: 0.78, tag: '03_boss', done: false },
  ];
  const snapshots = [];
  const startedAt = Date.now();
  let lastStats = null;
  let lastRec = null;

  await runPeriodicUntilDone({
    intervalMs: 500,
    signal: abortSignal,
    onTick: async () => {
      if (isAborted()) return true;
      const [status, rec, stats] = await Promise.all([
        session.evalJS('window.__IRON_BASTION__.getReplayStatus()'),
        obsWs.call('GetRecordStatus'),
        obsWs.call('GetStats'),
      ]);
      lastStats = stats;
      lastRec = rec;
      const tick = status?.tick ?? 0;
      const total = data.totalTicks || 1;
      const frac = Math.min(1, tick / total);
      const pct = (frac * 100).toFixed(1).padStart(5);
      logObsProgress('replay', rec, stats, `tick=${String(tick).padStart(5)}/${total} (${pct}%) `);

      await maybeCaptureScheduledSnapshots({
        obsWs,
        evalJS: session.evalJS,
        snapDir,
        targetName,
        opts,
        snapThresholds,
        frac,
        snapshots,
      });
      const elapsedSec = (Date.now() - startedAt) / 1000;
      return Boolean(status?.done || (opts.maxSec > 0 && elapsedSec >= opts.maxSec));
    },
  });

  if (!isAborted()) {
    await sleep(1500); // sleep-allow: bench-window (OBS post-replay outro hold; simTime stops after done)
    if (!isAborted() && opts.snapshots) {
      snapshots.push(await captureFormalSnapshot(obsWs, session.evalJS, snapDir, targetName, '04_finish', opts));
    }
  }
  if (process.stdout.isTTY) process.stdout.write('\n');
  return { snapshots, lastStats, lastRec, aborted: isAborted() };
}

async function cleanupReplayObs(obs, recordingActive, abortSignal) {
  if (!obs) return;
  if (recordingActive && obs.obsWs) {
    try {
      const rawPath = await stopObsRecording(obs.obsWs);
      if (abortSignal && rawPath && fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
    } catch {}
  }
  await shutdownObsProcess(obs.obsWs, obs.obsChild.proc);
  obs.obsCfg.cleanup();
}

function buildReplayResult({
  targetName,
  outPath,
  t0,
  encoder,
  winMeta,
  startStats,
  lastStats,
  probe,
  data,
  status,
  opts,
  errors,
  snapshots,
}) {
  const diffs = opts.maxSec > 0 ? [] : diffParity(data.expected, status.actual);
  const renderSkipped = Math.max(
    0,
    (lastStats?.renderSkippedFrames ?? 0) - (startStats?.renderSkippedFrames ?? 0)
  );
  const outputSkipped = Math.max(
    0,
    (lastStats?.outputSkippedFrames ?? 0) - (startStats?.outputSkippedFrames ?? 0)
  );
  const sizeMb = (fs.statSync(outPath).size / (1024 * 1024)).toFixed(2);
  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
  const ok = diffs.length === 0 && errors.length === 0 && (opts.maxSec > 0 || status.done);
  return {
    ok,
    targetName,
    outPath,
    sizeMb,
    elapsedSec,
    encoder,
    winMeta,
    renderSkipped,
    outputSkipped,
    avgObsFps: Number((lastStats?.activeFps || 0).toFixed(2)),
    probe,
    diffs,
    errors,
    snapshots,
    actual: status.actual,
  };
}

async function recordReplayTarget(port, fileName, opts, envCheck) {
  const t0 = Date.now();
  const data = readIbr2FileSync(path.join(REPLAY_DIR, fileName));
  const targetName = fileName.replace(/\.ibr2$/, '');
  fs.mkdirSync(opts.outDir, { recursive: true });
  const finalOutPath = path.join(opts.outDir, `${targetName}.${opts.format}`);
  const snapDir = path.join(opts.outDir, 'frames');
  const windowClass = `IronBastionRec-${process.pid}-${targetName}`;

  const audio = setupAudioSink(opts, targetName);
  const prevWin = opts.background ? getActiveWindowId() : null;
  let session = null;
  let obs = null;
  let recordingActive = false;
  let abortSignal = null;
  const abortCtrl = new AbortController();
  const onSig = (sig) => {
    abortSignal = sig;
    abortCtrl.abort();
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);

  try {
    const url = `http://127.0.0.1:${port}/index.html?noattract=1`;
    session = await openSession(
      url,
      `OBS-${targetName}`,
      { width: opts.width, height: opts.height, mobile: false, touch: false },
      {
        gpu: opts.gpu,
        headless: false,
        fullscreen: opts.fullscreen,
        appMode: true,
        windowClass,
        extraFlags: [
          '--autoplay-policy=no-user-gesture-required',
          '--window-position=0,0',
          '--disable-backgrounding-occluded-windows',
          '--disable-renderer-backgrounding',
          '--disable-background-timer-throttling',
        ],
        env: audio.chromeEnv,
        emulateMetrics: false,
      }
    );
    const winMeta = await findWindowByClass(windowClass, 15000, { proc: session.chrome });
    if (opts.background) sendWindowToBackground(winMeta.wid, prevWin);
    await prepareGamePage(session, audio.sinkName);
    obs = await startObsHarness(opts, envCheck, audio.audioDeviceId, winMeta);
    if (opts.background) sendWindowToBackground(winMeta.wid, prevWin);

    const startStats = await obs.obsWs.call('GetStats');
    await startObsRecording(obs.obsWs);
    recordingActive = true;

    await session.call('Runtime.evaluate', {
      expression: `(async () => {
        const g = window.__IRON_BASTION__;
        await g.loadReplayFromUrl(${JSON.stringify(`replays/${fileName}`)});
        ${opts.analysis ? 'g.toggleAnalysisOverlay?.();' : ''}
        return true;
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (audio.sinkName) {
      await waitPulseAudioSinkInput(audio.sinkName, { signal: abortCtrl.signal });
    }

    const { snapshots, lastStats, aborted } = await monitorReplayRecording({
      obsWs: obs.obsWs,
      session,
      data,
      opts,
      snapDir,
      targetName,
      isAborted: () => abortSignal !== null,
      abortSignal: abortCtrl.signal,
    });

    const rawPath = await stopObsRecording(obs.obsWs);
    recordingActive = false;
    await shutdownObsProcess(obs.obsWs, obs.obsChild.proc);
    obs.obsWs = null;

    if (aborted) {
      if (rawPath && fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
      throw new Error(`Recording aborted by ${abortSignal} (cleaned up OBS, Chrome, audio sink, and partial MKV)`);
    }

    const status = await session.evalJS('window.__IRON_BASTION__.getReplayStatus()');
    const outPath = finalizeRecordingFile(rawPath, finalOutPath, opts.format);
    const probe = probeRecordedVideo(outPath);
    return buildReplayResult({
      targetName,
      outPath,
      t0,
      encoder: obs.encoder,
      winMeta,
      startStats,
      lastStats,
      probe,
      data,
      status,
      opts,
      errors: session.errors,
      snapshots,
    });
  } finally {
    process.off('SIGINT', onSig);
    process.off('SIGTERM', onSig);
    await cleanupReplayObs(obs, recordingActive, abortSignal);
    session?.close();
    audio.cleanup();
  }
}

function buildLiveUrl(port, query) {
  const clean = query ? query.replace(/^\?/, '') : '';
  return clean ? `http://127.0.0.1:${port}/index.html?${clean}` : `http://127.0.0.1:${port}/index.html`;
}

async function runLiveRecording(port, opts, envCheck) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const baseName = opts.name || `live_${stamp}`;
  fs.mkdirSync(opts.outDir, { recursive: true });
  const finalOutPath = path.join(opts.outDir, `${baseName}.${opts.format}`);
  const windowClass = `IronBastionLive-${process.pid}`;
  const audio = setupAudioSink(opts, 'live');
  let session = null;
  let obs = null;
  const liveAbort = new AbortController();

  const onSig = () => {
    liveAbort.abort();
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);

  try {
    const url = buildLiveUrl(port, opts.query);
    session = await openSession(
      url,
      'OBS-live',
      { width: opts.width, height: opts.height, mobile: false, touch: false },
      {
        gpu: opts.gpu,
        headless: false,
        fullscreen: opts.fullscreen,
        appMode: true,
        windowClass,
        extraFlags: ['--autoplay-policy=no-user-gesture-required', '--window-position=0,0'],
        env: audio.chromeEnv,
        emulateMetrics: false,
      }
    );
    await prepareGamePage(session, audio.sinkName);
    const winMeta = await findWindowByClass(windowClass, 15000, { proc: session.chrome });
    obs = await startObsHarness(opts, envCheck, audio.audioDeviceId, winMeta);
    await startObsRecording(obs.obsWs);

    console.log(
      `[OBS:live] Recording ${opts.width}x${opts.height}@${opts.fps} (${obs.encoder}, audio=${opts.audio}, monitor=${opts.monitorAudio ? 'on' : 'off'}). Close game window or press Ctrl+C to stop.`
    );
    const startedAt = Date.now();
    if (session.chrome.exitCode !== null || session.chrome.signalCode !== null) {
      liveAbort.abort();
    } else {
      session.chrome.once('exit', () => {
        liveAbort.abort();
      });
    }

    await runPeriodicUntilDone({
      intervalMs: 500,
      signal: liveAbort.signal,
      onTick: async () => {
        const [rec, stats] = await Promise.all([obs.obsWs.call('GetRecordStatus'), obs.obsWs.call('GetStats')]);
        logObsProgress('live', rec, stats);
        return opts.maxSec > 0 && (Date.now() - startedAt) / 1000 >= opts.maxSec;
      },
    });
    if (process.stdout.isTTY) process.stdout.write('\n');

    const rawPath = await stopObsRecording(obs.obsWs);
    await shutdownObsProcess(obs.obsWs, obs.obsChild.proc);
    obs.obsWs = null;

    const outPath = finalizeRecordingFile(rawPath, finalOutPath, opts.format);
    const probe = probeRecordedVideo(outPath);
    const sizeMb = (fs.statSync(outPath).size / (1024 * 1024)).toFixed(2);
    printProbeSummary('LIVE', baseName, outPath, sizeMb, obs.encoder, probe);
  } finally {
    process.off('SIGINT', onSig);
    process.off('SIGTERM', onSig);
    if (obs) {
      await shutdownObsProcess(obs.obsWs, obs.obsChild.proc);
      obs.obsCfg.cleanup();
    }
    session?.close();
    audio.cleanup();
  }
}

function printProbeSummary(label, name, outPath, sizeMb, encoder, probe) {
  const v = probe?.video;
  const a = probe?.audio;
  const vStr = v ? `${v.codec} ${v.width}x${v.height}@${v.avgFrameRate}fps` : 'no-video';
  const aStr = a
    ? `${a.codec} ${a.sampleRate}Hz ${a.channels}ch (mean=${a.meanDb ?? 'n/a'}dB max=${a.maxDb ?? 'n/a'}dB)`
    : 'no-audio';
  console.log(
    `PASS [OBS:${label}] ${name} -> ${path.relative(ROOT, outPath)} (${sizeMb} MB, ${probe?.durationSec ?? 0}s, ${probe?.bitrateKbps ?? 0} kbps, enc=${encoder}) | ${vStr} | ${aStr}`
  );
}

function printReplayResult(res) {
  const a = res.actual;
  const v = res.probe?.video;
  const au = res.probe?.audio;
  const vStr = v ? `${v.codec} ${v.width}x${v.height}@${v.avgFrameRate}fps` : 'no-video';
  const aStr = au
    ? `${au.codec} ${au.sampleRate}Hz ${au.channels}ch mean=${au.meanDb}dB max=${au.maxDb}dB`
    : 'no-audio';
  console.log(
    `${res.ok ? 'PASS' : 'FAIL'} [OBS:replay] ${res.targetName} -> ${path.relative(ROOT, res.outPath)} (${res.sizeMb} MB, ${res.elapsedSec}s, enc=${res.encoder}, obsFps=${res.avgObsFps}, rSkip=${res.renderSkipped}, oSkip=${res.outputSkipped}) | ${vStr} | ${aStr}`
  );
  console.log(
    `  PARITY: score=${a.score} kills=${a.enemiesKilled}/${a.enemiesSpawned} rings=${a.ringsCollected}/${a.ringsSpawned} barb=${a.barbettesDestroyed} gens=${a.gensDestroyed} boss=${a.bossesDefeated} shield=${a.shield}% deaths=${a.deaths} errs=${res.errors.length}`
  );
  for (const s of res.snapshots) {
    const st = s.state || {};
    console.log(
      `  SNAP [${s.tag}]: ${path.relative(ROOT, s.path)} | tick=${st.tick} fsm=${st.fsm} lvl=${st.level} dc=${st.drawCalls} vp=${st.viewport?.join('x')} arwing=${JSON.stringify(st.arwing)} cam=${JSON.stringify(st.camera)} boss=${JSON.stringify(st.boss)}`
    );
  }
  if (res.outputSkipped > 0 || res.renderSkipped > 0) {
    console.warn(
      `  WARN: OBS skipped frames (rSkip=${res.renderSkipped}, oSkip=${res.outputSkipped}). Ensure AC power and RATE_CONTROL=cqp --fullscreen 0 --snapshots 0.`
    );
  }
  if (res.diffs.length > 0) console.error('  PARITY DIFFS:', res.diffs);
  if (res.errors.length > 0) console.error('  CONSOLE ERRORS:', res.errors);
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  const envCheck = checkObsEnvironment();
  if (opts.mode === 'check') {
    console.log(JSON.stringify(envCheck, null, 2));
    if (!envCheck.ok) process.exitCode = 1;
    return;
  }
  if (!envCheck.ok) {
    throw new Error(`OBS recording environment incomplete; missing: ${envCheck.missing.join(', ')}`);
  }

  const port = await getFreePort();
  const srv = await startStaticServerReady(port);
  try {
    if (opts.mode === 'live') {
      await runLiveRecording(port, opts, envCheck);
      return;
    }
    const files = resolveTargetFiles(opts.target);
    let allOk = true;
    for (const f of files) {
      const res = await recordReplayTarget(port, f, opts, envCheck);
      printReplayResult(res);
      if (!res.ok) allOk = false;
    }
    if (!allOk) process.exitCode = 1;
  } finally {
    srv.kill();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
