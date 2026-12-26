import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OBS_PROFILE_NAME = 'IronBastion';
const OBS_SCENE_NAME = 'Game';
export const OBS_VIDEO_SOURCE_NAME = 'GameWindow';
export const OBS_AUDIO_SOURCE_NAME = 'GameAudio';

export function resolveBin(preferredPath, fallbackName) {
  if (preferredPath && fs.existsSync(preferredPath)) return preferredPath;
  const res = spawnSync('which', [fallbackName], { encoding: 'utf8' });
  if (res.status === 0) return res.stdout.trim();
  return null;
}

export function resolveFfmpegBin() {
  return resolveBin('/usr/bin/ffmpeg', 'ffmpeg');
}

export function resolveFfprobeBin() {
  return resolveBin('/usr/bin/ffprobe', 'ffprobe');
}

export function resolveObsBin() {
  return resolveBin('/usr/bin/obs', 'obs');
}

export function resolveVaapiDevice() {
  const byPathDir = '/dev/dri/by-path';
  if (fs.existsSync(byPathDir)) {
    const match = fs
      .readdirSync(byPathDir)
      .filter((f) => f.endsWith('-render'))
      .sort()[0];
    if (match) return path.join(byPathDir, match);
  }
  return fs.existsSync('/dev/dri/renderD128') ? '/dev/dri/renderD128' : null;
}

export function resolveObsEncoderId(encoder) {
  if (encoder === 'x264') return 'obs_x264';
  if (encoder === 'hevc_vaapi') return 'hevc_ffmpeg_vaapi_tex';
  return 'ffmpeg_vaapi_tex';
}

export function buildObsGlobalIni() {
  return [
    '[General]',
    'Pre19Defaults=false',
    'Pre21Defaults=false',
    'Pre23Defaults=false',
    'Pre24.1Defaults=false',
    'FirstRun=true',
    'LastVersion=503447555',
    'ConfirmOnExit=false',
    'EnableAutoUpdates=false',
    'MaxLogs=5',
    'ProcessPriority=Normal',
    '',
    '[Video]',
    'Renderer=OpenGL',
    '',
    '[BasicWindow]',
    'PreviewEnabled=false',
    'SysTrayEnabled=true',
    'SysTrayWhenStarted=true',
    'SaveProjectors=false',
    'RecordWhenStreaming=false',
    '',
    '[Basic]',
    `Profile=${OBS_PROFILE_NAME}`,
    `ProfileDir=${OBS_PROFILE_NAME}`,
    `SceneCollection=${OBS_PROFILE_NAME}`,
    `SceneCollectionFile=${OBS_PROFILE_NAME}`,
    '',
  ].join('\n');
}

export function buildObsProfileIni({ width, height, fps, outDir, encoder = 'vaapi', audioBitrateKbps = 192 }) {
  const recEncoder = resolveObsEncoderId(encoder);
  return [
    '[General]',
    `Name=${OBS_PROFILE_NAME}`,
    '',
    '[Output]',
    'Mode=Advanced',
    'FilenameFormatting=obs_%CCYY%MM%DD_%hh%mm%ss',
    '',
    '[AdvOut]',
    'ApplyServiceSettings=false',
    'TrackIndex=1',
    `Encoder=${recEncoder}`,
    'RecType=Standard',
    `RecFilePath=${outDir}`,
    'RecFormat2=mkv',
    'RecUseRescale=false',
    'RecTracks=1',
    `RecEncoder=${recEncoder}`,
    'AudioEncoder=ffmpeg_aac',
    'RecAudioEncoder=ffmpeg_aac',
    `Track1Bitrate=${audioBitrateKbps}`,
    '',
    '[Video]',
    `BaseCX=${width}`,
    `BaseCY=${height}`,
    `OutputCX=${width}`,
    `OutputCY=${height}`,
    'FPSType=0',
    `FPSCommon=${fps}`,
    'ScaleType=bicubic',
    'ColorFormat=NV12',
    'ColorSpace=709',
    'ColorRange=Partial',
    '',
    '[Audio]',
    'SampleRate=48000',
    'ChannelSetup=Stereo',
    '',
  ].join('\n');
}

export function buildObsRecordEncoderJson({
  encoder = 'vaapi',
  vaapiDevice = '/dev/dri/renderD128',
  rateControl = 'VBR',
  bitrate = 12000,
  maxrate = 16000,
  qp = 24,
  crf = 18,
  preset = 'veryfast',
  keyintSec = 2,
}) {
  if (encoder === 'x264') {
    return {
      rate_control: 'CRF',
      crf,
      preset,
      keyint_sec: keyintSec,
      profile: 'high',
    };
  }
  const rc = String(rateControl || 'VBR').toUpperCase();
  if (rc === 'CQP') {
    return {
      vaapi_device: vaapiDevice,
      rate_control: 'CQP',
      qp,
      keyint_sec: keyintSec,
      profile: 100,
    };
  }
  return {
    vaapi_device: vaapiDevice,
    rate_control: rc,
    bitrate,
    maxrate: Math.max(bitrate, maxrate),
    keyint_sec: keyintSec,
    profile: 100,
  };
}

export function buildObsWebsocketConfig({ port, password }) {
  return {
    alerts_enabled: false,
    auth_required: true,
    first_load: false,
    server_enabled: true,
    server_password: password,
    server_port: port,
  };
}

export function buildObsSceneJson({ width, height, audioDeviceId = null }) {
  const videoUuid = '11111111-1111-4111-8111-111111111111';
  const sceneUuid = '22222222-2222-4222-8222-222222222222';
  const audioUuid = '33333333-3333-4333-8333-333333333333';
  const sceneItems = [
    {
      name: OBS_VIDEO_SOURCE_NAME,
      source_uuid: videoUuid,
      visible: true,
      locked: false,
      rot: 0.0,
      pos: { x: 0.0, y: 0.0 },
      scale: { x: 1.0, y: 1.0 },
      align: 5,
      bounds_type: 2,
      bounds_align: 0,
      bounds_crop: false,
      bounds: { x: width, y: height },
      crop_left: 0,
      crop_top: 0,
      crop_right: 0,
      crop_bottom: 0,
      id: 1,
    },
  ];
  const sources = [
    {
      name: OBS_SCENE_NAME,
      uuid: sceneUuid,
      id: 'scene',
      versioned_id: 'scene',
      settings: {
        id_counter: 3,
        custom_size: false,
        items: sceneItems,
      },
      mixers: 0,
      enabled: true,
      muted: false,
      volume: 1.0,
    },
    {
      name: OBS_VIDEO_SOURCE_NAME,
      uuid: videoUuid,
      id: 'xcomposite_input',
      versioned_id: 'xcomposite_input',
      settings: {
        capture_window: '',
        swap_redblue: false,
        show_cursor: false,
        include_border: false,
      },
      mixers: 0,
      enabled: true,
      muted: false,
      volume: 1.0,
    },
  ];

  if (audioDeviceId) {
    sceneItems.push({
      name: OBS_AUDIO_SOURCE_NAME,
      source_uuid: audioUuid,
      visible: true,
      locked: false,
      rot: 0.0,
      pos: { x: 0.0, y: 0.0 },
      scale: { x: 1.0, y: 1.0 },
      align: 5,
      id: 2,
    });
    sources.push({
      name: OBS_AUDIO_SOURCE_NAME,
      uuid: audioUuid,
      id: 'pulse_output_capture',
      versioned_id: 'pulse_output_capture',
      settings: { device_id: audioDeviceId },
      mixers: 255,
      sync: 0,
      flags: 0,
      volume: 1.0,
      balance: 0.5,
      enabled: true,
      muted: false,
    });
  }

  return {
    current_scene: OBS_SCENE_NAME,
    current_program_scene: OBS_SCENE_NAME,
    scene_order: [{ name: OBS_SCENE_NAME }],
    name: OBS_PROFILE_NAME,
    resolution: { x: width, y: height },
    sources,
    groups: [],
    transitions: [],
    current_transition: 'Cut',
    transition_duration: 0,
  };
}

/**
 * Formats OBS Linux xcomposite_input `capture_window` string (`wid\r\ntitle\r\nwmClass`).
 */
export function formatXcompositeCaptureWindow({ wid, title, wmClass }) {
  return `${wid}\r\n${title}\r\n${wmClass}`;
}

/**
 * Creates a self-contained ephemeral XDG_CONFIG_HOME for OBS Studio so the
 * user's personal ~/.config/obs-studio is never read or modified.
 */
export function createIsolatedObsConfig({
  width,
  height,
  fps,
  outDir,
  encoder,
  vaapiDevice,
  rateControl = 'VBR',
  bitrate = 12000,
  maxrate = 16000,
  qp = 24,
  crf = 18,
  preset = 'veryfast',
  audioDeviceId = null,
  wsPort,
}) {
  const xdgConfigHome = fs.mkdtempSync(path.join(os.tmpdir(), 'iron-bastion-obs-cfg-'));
  const obsRoot = path.join(xdgConfigHome, 'obs-studio');
  const profileDir = path.join(obsRoot, 'basic', 'profiles', OBS_PROFILE_NAME);
  const scenesDir = path.join(obsRoot, 'basic', 'scenes');
  const wsDir = path.join(obsRoot, 'plugin_config', 'obs-websocket');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(scenesDir, { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });

  const password = crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(path.join(obsRoot, 'global.ini'), buildObsGlobalIni(), 'utf8');
  fs.writeFileSync(
    path.join(profileDir, 'basic.ini'),
    buildObsProfileIni({ width, height, fps, outDir, encoder }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(profileDir, 'recordEncoder.json'),
    JSON.stringify(
      buildObsRecordEncoderJson({ encoder, vaapiDevice, rateControl, bitrate, maxrate, qp, crf, preset })
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(scenesDir, `${OBS_PROFILE_NAME}.json`),
    JSON.stringify(buildObsSceneJson({ width, height, audioDeviceId })),
    'utf8'
  );
  fs.writeFileSync(
    path.join(wsDir, 'config.json'),
    JSON.stringify(buildObsWebsocketConfig({ port: wsPort, password })),
    'utf8'
  );

  return {
    xdgConfigHome,
    wsPort,
    password,
    cleanup: () => fs.rmSync(xdgConfigHome, { recursive: true, force: true }),
  };
}

export function spawnIsolatedObs({ obsBin, xdgConfigHome }) {
  const stderr = [];
  const stdout = [];
  const proc = spawn(
    obsBin,
    [
      '--multi',
      '--minimize-to-tray',
      '--disable-shutdown-check',
      '--disable-missing-files-check',
      '--disable-updater',
      '--profile',
      OBS_PROFILE_NAME,
      '--collection',
      OBS_PROFILE_NAME,
      '--scene',
      OBS_SCENE_NAME,
    ],
    {
      env: { ...process.env, XDG_CONFIG_HOME: xdgConfigHome },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  proc.stdout?.on('data', (c) => {
    if (stdout.length < 120) stdout.push(c.toString('utf8'));
  });
  proc.stderr?.on('data', (c) => {
    if (stderr.length < 120) stderr.push(c.toString('utf8'));
  });
  return { proc, stdout, stderr };
}

export function ensureSinkInputsFullVolume(sinkName) {
  const pactl = resolveBin(null, 'pactl');
  if (!pactl || !sinkName) return 0;
  const sinksOut = spawnSync(pactl, ['list', 'short', 'sinks'], { encoding: 'utf8' }).stdout || '';
  const sinkLine = sinksOut.split(/\r?\n/).find((l) => l.split('\t')[1] === sinkName);
  const sinkId = sinkLine ? sinkLine.split('\t')[0].trim() : null;
  if (!sinkId) return 0;
  const inputsOut = spawnSync(pactl, ['list', 'short', 'sink-inputs'], { encoding: 'utf8' }).stdout || '';
  let updated = 0;
  for (const line of inputsOut.split(/\r?\n/)) {
    const cols = line.split('\t');
    if (cols[1]?.trim() === sinkId) {
      const inputId = cols[0].trim();
      spawnSync(pactl, ['set-sink-input-mute', inputId, '0'], { stdio: 'ignore' });
      spawnSync(pactl, ['set-sink-input-volume', inputId, '100%'], { stdio: 'ignore' });
      updated++;
    }
  }
  return updated;
}

const PACTL_SINK_INPUT_EVENT_RE = /Event '(?:new|change)' on sink-input/i;

/**
 * Event-driven PulseAudio/PipeWire sink-input volume normalization using `pactl subscribe`
 * (zero blind sleep; returns immediately if sink inputs already exist on `sinkName`,
 * otherwise reacts to sink-input `new`/`change` events with a bounded non-fatal watchdog).
 */
export async function waitPulseAudioSinkInput(sinkName, { timeoutMs = 1500, signal = null } = {}) {
  const pactl = resolveBin(null, 'pactl');
  if (!pactl || !sinkName) return { updated: 0, timedOut: false, eventDriven: false };
  const immediate = ensureSinkInputsFullVolume(sinkName);
  if (immediate > 0) return { updated: immediate, timedOut: false, eventDriven: false };
  if (signal?.aborted) return { updated: 0, timedOut: false, eventDriven: false };

  return new Promise((resolve) => {
    const sub = spawn(pactl, ['subscribe'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    });
    let settled = false;
    let buf = '';
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      sub.stdout?.off('data', onData);
      sub.off('exit', onExit);
      sub.off('error', onError);
      try {
        sub.kill('SIGTERM');
      } catch {}
      resolve(res);
    };
    const onAbort = () => finish({ updated: 0, timedOut: false, eventDriven: true });
    const onExit = () =>
      finish({ updated: ensureSinkInputsFullVolume(sinkName), timedOut: false, eventDriven: true });
    const onError = () => finish({ updated: 0, timedOut: false, eventDriven: false });
    const onData = (chunk) => {
      if (settled) return;
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      if (!lines.some((line) => PACTL_SINK_INPUT_EVENT_RE.test(line))) return;
      const updated = ensureSinkInputsFullVolume(sinkName);
      if (updated > 0) finish({ updated, timedOut: false, eventDriven: true });
    };
    const timer = setTimeout(
      () => {
        const updated = ensureSinkInputsFullVolume(sinkName);
        finish({ updated, timedOut: updated === 0, eventDriven: true });
      },
      Math.max(1, timeoutMs)
    );
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    sub.stdout?.on('data', onData);
    sub.once('exit', onExit);
    sub.once('error', onError);
    const postSpawn = ensureSinkInputsFullVolume(sinkName);
    if (postSpawn > 0) finish({ updated: postSpawn, timedOut: false, eventDriven: false });
  });
}

export function createIsolatedAudioSink({ sinkName, monitor = false }) {
  const pactl = resolveBin(null, 'pactl');
  if (!pactl) throw new Error('pactl is required for isolated PipeWire/PulseAudio capture');
  const nullModId = execFileSync(
    pactl,
    [
      'load-module',
      'module-null-sink',
      `sink_name=${sinkName}`,
      `sink_properties=device.description=IronBastionRec`,
    ],
    { encoding: 'utf8' }
  ).trim();
  let loopbackModId = null;
  if (monitor) {
    loopbackModId = execFileSync(
      pactl,
      ['load-module', 'module-loopback', `source=${sinkName}.monitor`, 'latency_msec=20'],
      { encoding: 'utf8' }
    ).trim();
  }
  return {
    sinkName,
    monitorSource: `${sinkName}.monitor`,
    cleanup() {
      if (loopbackModId) {
        spawnSync(pactl, ['unload-module', loopbackModId], { stdio: 'ignore' });
      }
      if (nullModId) {
        spawnSync(pactl, ['unload-module', nullModId], { stdio: 'ignore' });
      }
    },
  };
}

function readXpropWindowMeta(wid) {
  const res = spawnSync('xprop', ['-id', String(wid), '_NET_WM_NAME', 'WM_NAME', 'WM_CLASS'], {
    encoding: 'utf8',
  });
  if (res.status !== 0) return null;
  const out = res.stdout || '';
  const nameMatch =
    /_NET_WM_NAME\(UTF8_STRING\)\s*=\s*"([^"]+)"/.exec(out) || /WM_NAME\(STRING\)\s*=\s*"([^"]+)"/.exec(out);
  const classMatches = [...out.matchAll(/WM_CLASS\(STRING\)\s*=\s*"([^"]*)",\s*"([^"]*)"/g)];
  const wmClass = classMatches[0]?.[2] || classMatches[0]?.[1] || '';
  const title = nameMatch?.[1] || '';
  return { wid: Number(wid), title, wmClass };
}

export function readWindowGeometry(wid) {
  const res = spawnSync('xwininfo', ['-id', String(wid)], { encoding: 'utf8' });
  if (res.status !== 0) return null;
  const w = /Width:\s*(\d+)/.exec(res.stdout);
  const h = /Height:\s*(\d+)/.exec(res.stdout);
  return w && h ? { width: Number(w[1]), height: Number(h[1]) } : null;
}

export function getActiveWindowId() {
  const res = spawnSync('xdotool', ['getactivewindow'], { encoding: 'utf8' });
  return res.status === 0 ? res.stdout.trim() || null : null;
}

export function sendWindowToBackground(wid, restoreWid = null) {
  if (!wid) return;
  spawnSync('xdotool', ['windowlower', String(wid)], { stdio: 'ignore' });
  if (restoreWid && String(restoreWid) !== String(wid)) {
    spawnSync('xdotool', ['windowactivate', String(restoreWid)], { stdio: 'ignore' });
  }
}

function probeWindowByClass(className) {
  const res = spawnSync('xdotool', ['search', '--onlyvisible', '--class', className], { encoding: 'utf8' });
  if (res.status !== 0) return { found: null, hasCandidate: false };
  const ids = res.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const wid of ids.reverse()) {
    const meta = readXpropWindowMeta(wid);
    const geom = readWindowGeometry(wid);
    if (meta && meta.title && geom && geom.width >= 320 && geom.height >= 240) {
      return { found: { ...meta, ...geom }, hasCandidate: true };
    }
  }
  return { found: null, hasCandidate: ids.length > 0 };
}

/**
 * Event-driven X11 window lookup using `xprop -root -spy _NET_CLIENT_LIST`
 * (zero blind sleep polling; reacts immediately when the WM maps a window, with a bounded
 * re-probe only if a matching window ID exists while `_NET_WM_NAME`/geometry finishes settling).
 */
export async function findWindowByClass(className, timeoutMs = 15000, { proc = null } = {}) {
  const immediate = probeWindowByClass(className);
  if (immediate.found) return immediate.found;
  if (proc && (proc.exitCode !== null || proc.signalCode !== null)) {
    throw new Error(`Process exited (code=${proc.exitCode}) before X11 window '${className}' appeared`);
  }

  return new Promise((resolve, reject) => {
    const spy = spawn('xprop', ['-root', '-spy', '_NET_CLIENT_LIST'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let settled = false;
    let settleTimer = null;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(settleTimer);
      spy.stdout?.off('data', check);
      spy.off('close', onSpyExit);
      spy.off('error', onSpyError);
      proc?.off('exit', onProcExit);
      try {
        spy.kill('SIGTERM');
      } catch {}
      fn(val);
    };
    const check = () => {
      if (settled) return;
      const { found, hasCandidate } = probeWindowByClass(className);
      if (found) {
        finish(resolve, found);
        return;
      }
      if (hasCandidate && !settleTimer) {
        settleTimer = setTimeout(() => {
          settleTimer = null;
          check();
        }, 100);
        settleTimer.unref?.();
      }
    };
    const onProcExit = (code) =>
      finish(reject, new Error(`Process exited (code=${code}) before X11 window '${className}' appeared`));
    const onSpyExit = (code) =>
      finish(reject, new Error(`xprop spy exited prematurely (code=${code}) while waiting for '${className}'`));
    const onSpyError = (err) => finish(reject, new Error(`xprop spy failed for '${className}': ${err.message}`));
    const timer = setTimeout(
      () => finish(reject, new Error(`X11 window matching class '${className}' not found within ${timeoutMs}ms`)),
      timeoutMs
    );
    timer.unref?.();
    spy.stdout?.on('data', check);
    spy.once('close', onSpyExit);
    spy.once('error', onSpyError);
    proc?.once('exit', onProcExit);
    check();
  });
}

export function remuxToMp4(mkvPath, mp4Path) {
  const ffmpeg = resolveFfmpegBin();
  if (!ffmpeg) throw new Error('ffmpeg not found for MP4 remux');
  const res = spawnSync(
    ffmpeg,
    ['-y', '-loglevel', 'error', '-i', mkvPath, '-c', 'copy', '-movflags', '+faststart', mp4Path],
    { encoding: 'utf8' }
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg remux failed (code=${res.status}): ${res.stderr?.trim() || ''}`);
  }
}

export function probeRecordedVideo(videoPath) {
  const ffprobe = resolveFfprobeBin();
  const ffmpeg = resolveFfmpegBin();
  if (!ffprobe) return null;
  const raw = execFileSync(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', videoPath], {
    encoding: 'utf8',
  });
  const parsed = JSON.parse(raw);
  const vStream = (parsed.streams || []).find((s) => s.codec_type === 'video') || null;
  const aStream = (parsed.streams || []).find((s) => s.codec_type === 'audio') || null;

  let audioStats = null;
  if (aStream && ffmpeg) {
    const vol = spawnSync(ffmpeg, ['-i', videoPath, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], {
      encoding: 'utf8',
    });
    const meanMatch = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(vol.stderr || '');
    const maxMatch = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(vol.stderr || '');
    audioStats = {
      codec: aStream.codec_name,
      sampleRate: Number(aStream.sample_rate || 0),
      channels: Number(aStream.channels || 0),
      meanDb: meanMatch ? Number(meanMatch[1]) : null,
      maxDb: maxMatch ? Number(maxMatch[1]) : null,
    };
  }

  const parseRate = (r) => {
    if (!r || !r.includes('/')) return 0;
    const [n, d] = r.split('/').map(Number);
    return d > 0 ? Number((n / d).toFixed(2)) : 0;
  };

  return {
    durationSec: Number(Number(parsed.format?.duration || 0).toFixed(2)),
    bitrateKbps: Math.round(Number(parsed.format?.bit_rate || 0) / 1000),
    video: vStream
      ? {
          codec: vStream.codec_name,
          width: vStream.width,
          height: vStream.height,
          rFrameRate: parseRate(vStream.r_frame_rate),
          avgFrameRate: parseRate(vStream.avg_frame_rate),
        }
      : null,
    audio: audioStats,
  };
}

export function checkObsEnvironment() {
  const obsBin = resolveObsBin();
  const ffmpegBin = resolveFfmpegBin();
  const ffprobeBin = resolveFfprobeBin();
  const xdotoolBin = resolveBin('/usr/bin/xdotool', 'xdotool');
  const xpropBin = resolveBin('/usr/bin/xprop', 'xprop');
  const pactlBin = resolveBin(null, 'pactl');
  const vaapiDevice = resolveVaapiDevice();
  const display = process.env.DISPLAY || null;
  const obsVersion = obsBin ? spawnSync(obsBin, ['--version'], { encoding: 'utf8' }).stdout.trim() : null;
  const missing = [];
  if (!obsBin) missing.push('obs');
  if (!ffmpegBin) missing.push('ffmpeg');
  if (!ffprobeBin) missing.push('ffprobe');
  if (!xdotoolBin) missing.push('xdotool');
  if (!xpropBin) missing.push('xprop');
  if (!display) missing.push('DISPLAY (X11)');
  return {
    ok: missing.length === 0,
    missing,
    obsBin,
    obsVersion,
    ffmpegBin,
    ffprobeBin,
    xdotoolBin,
    xpropBin,
    pactlBin,
    vaapiDevice,
    display,
  };
}
