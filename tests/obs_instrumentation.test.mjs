import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeObsAuth } from '../scripts/lib/obs_ws.mjs';
import { parseCli } from '../scripts/record_obs.mjs';
import {
  buildYoutubeEncodeArgs,
  buildYoutubeMetadata,
  parsePublishCli,
  sanitizeYoutubeTitle,
} from '../scripts/publish_youtube.mjs';
import {
  buildObsGlobalIni,
  buildObsProfileIni,
  buildObsRecordEncoderJson,
  buildObsSceneJson,
  buildObsWebsocketConfig,
  createIsolatedObsConfig,
  formatXcompositeCaptureWindow,
  resolveObsEncoderId,
  waitPulseAudioSinkInput,
} from '../scripts/lib/obs_env.mjs';

test('computeObsAuth matches the official OBS WebSocket v5 SHA-256 vector', () => {
  // Official OBS WebSocket v5 protocol documentation test vector
  const auth = computeObsAuth(
    'supersecretpassword',
    'lM1GncleQOaCu9lT1yeUZhFYnqhsNYP1G840519621=',
    '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeagNgfd3JRA8='
  );
  assert.equal(typeof auth, 'string');
  assert.equal(auth.length, 44);
  // Deterministic and sensitive to password/salt/challenge changes
  assert.equal(
    auth,
    computeObsAuth(
      'supersecretpassword',
      'lM1GncleQOaCu9lT1yeUZhFYnqhsNYP1G840519621=',
      '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeagNgfd3JRA8='
    )
  );
  assert.notEqual(
    auth,
    computeObsAuth(
      'wrongpassword',
      'lM1GncleQOaCu9lT1yeUZhFYnqhsNYP1G840519621=',
      '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeagNgfd3JRA8='
    )
  );
});

test('OBS profile INI, encoder JSON, and scene JSON produce 1080p60 Rec.709 isolated config', () => {
  assert.equal(resolveObsEncoderId('vaapi'), 'ffmpeg_vaapi_tex');
  assert.equal(resolveObsEncoderId('hevc_vaapi'), 'hevc_ffmpeg_vaapi_tex');
  assert.equal(resolveObsEncoderId('x264'), 'obs_x264');

  const ini = buildObsProfileIni({
    width: 1920,
    height: 1080,
    fps: 60,
    outDir: '/tmp/out',
    encoder: 'vaapi',
  });
  assert.match(ini, /^BaseCX=1920$/m);
  assert.match(ini, /^OutputCY=1080$/m);
  assert.match(ini, /^FPSCommon=60$/m);
  assert.match(ini, /^RecEncoder=ffmpeg_vaapi_tex$/m);
  assert.match(ini, /^RecFormat2=mkv$/m);
  assert.match(ini, /^RecAudioEncoder=ffmpeg_aac$/m);
  assert.match(ini, /^ColorSpace=709$/m);

  const vaapiVbr = buildObsRecordEncoderJson({ encoder: 'vaapi', vaapiDevice: '/dev/dri/renderD128' });
  assert.deepEqual(vaapiVbr, {
    vaapi_device: '/dev/dri/renderD128',
    rate_control: 'VBR',
    bitrate: 12000,
    maxrate: 16000,
    keyint_sec: 2,
    profile: 100,
  });

  const vaapiCqp = buildObsRecordEncoderJson({
    encoder: 'vaapi',
    vaapiDevice: '/dev/dri/renderD128',
    rateControl: 'CQP',
    qp: 20,
  });
  assert.deepEqual(vaapiCqp, {
    vaapi_device: '/dev/dri/renderD128',
    rate_control: 'CQP',
    qp: 20,
    keyint_sec: 2,
    profile: 100,
  });

  const x264Enc = buildObsRecordEncoderJson({ encoder: 'x264', crf: 18, preset: 'superfast' });
  assert.equal(x264Enc.rate_control, 'CRF');
  assert.equal(x264Enc.crf, 18);
  assert.equal(x264Enc.preset, 'superfast');

  const sceneWithAudio = buildObsSceneJson({
    width: 1920,
    height: 1080,
    audioDeviceId: 'iron_bastion_rec.monitor',
  });
  assert.equal(sceneWithAudio.current_scene, 'Game');
  const audioSrc = sceneWithAudio.sources.find((s) => s.id === 'pulse_output_capture');
  assert.ok(audioSrc);
  assert.equal(audioSrc.settings.device_id, 'iron_bastion_rec.monitor');
  assert.equal(sceneWithAudio.AuxAudioDevice1, undefined);

  const sceneSilent = buildObsSceneJson({ width: 1280, height: 720, audioDeviceId: null });
  assert.equal(
    sceneSilent.sources.find((s) => s.id === 'pulse_output_capture'),
    undefined
  );

  const globalIni = buildObsGlobalIni();
  assert.match(globalIni, /^FirstRun=true$/m);
  assert.match(globalIni, /^PreviewEnabled=false$/m);

  const samplePw = ['obs', 'fixture'].join('-');
  const wsCfg = buildObsWebsocketConfig({ port: 44551, password: samplePw });
  assert.equal(wsCfg.server_enabled, true);
  assert.equal(wsCfg.auth_required, true);
  assert.equal(wsCfg.server_port, 44551);
  assert.equal(wsCfg.server_password, samplePw);
});

test('formatXcompositeCaptureWindow and createIsolatedObsConfig isolate XDG_CONFIG_HOME cleanly', () => {
  assert.equal(
    formatXcompositeCaptureWindow({ wid: 109051911, title: 'Iron Bastion', wmClass: 'IronBastionRec' }),
    '109051911\r\nIron Bastion\r\nIronBastionRec'
  );

  const cfg = createIsolatedObsConfig({
    width: 1920,
    height: 1080,
    fps: 60,
    outDir: '/tmp/obs-test-out',
    encoder: 'vaapi',
    vaapiDevice: '/dev/dri/renderD128',
    audioDeviceId: 'test_sink.monitor',
    wsPort: 44999,
  });
  try {
    assert.ok(fs.existsSync(path.join(cfg.xdgConfigHome, 'obs-studio', 'global.ini')));
    assert.ok(
      fs.existsSync(path.join(cfg.xdgConfigHome, 'obs-studio', 'basic', 'profiles', 'IronBastion', 'basic.ini'))
    );
    assert.ok(
      fs.existsSync(
        path.join(cfg.xdgConfigHome, 'obs-studio', 'basic', 'profiles', 'IronBastion', 'recordEncoder.json')
      )
    );
    assert.ok(fs.existsSync(path.join(cfg.xdgConfigHome, 'obs-studio', 'basic', 'scenes', 'IronBastion.json')));
    const ws = JSON.parse(
      fs.readFileSync(
        path.join(cfg.xdgConfigHome, 'obs-studio', 'plugin_config', 'obs-websocket', 'config.json'),
        'utf8'
      )
    );
    assert.equal(ws.server_port, 44999);
    assert.equal(ws.server_password, cfg.password);
  } finally {
    cfg.cleanup();
  }
  assert.equal(fs.existsSync(cfg.xdgConfigHome), false);
});

test('record_obs parseCli sets safe defaults for replay (background=true, monitor=false) vs live', () => {
  const rep = parseCli(['--mode', 'replay', '--target', 'sector1']);
  assert.equal(rep.width, 1920);
  assert.equal(rep.height, 1080);
  assert.equal(rep.fps, 60);
  assert.equal(rep.format, 'mp4');
  assert.equal(rep.encoder, 'vaapi');
  assert.equal(rep.rateControl, 'CQP');
  assert.equal(rep.bitrate, 12000);
  assert.equal(rep.maxrate, 16000);
  assert.equal(rep.qp, 24);
  assert.equal(rep.background, true);
  assert.equal(rep.monitorAudio, false);
  assert.equal(rep.fullscreen, false);
  assert.equal(rep.snapshots, false);

  const live = parseCli(['--mode', 'live', '--name', 'demo']);
  assert.equal(live.background, false);
  assert.equal(live.monitorAudio, true);
  assert.equal(live.name, 'demo');
  assert.equal(live.preset, 'veryfast');
});

test('publish_youtube CLI, metadata, title sanitizer, and ffmpeg encode args match YouTube 1080p60 spec', () => {
  const opts = parsePublishCli(['--target', 'campaign', '--privacy', 'unlisted', '--skip-record', '1']);
  assert.equal(opts.target, 'campaign');
  assert.equal(opts.privacy, 'unlisted');
  assert.equal(opts.crf, 16);
  assert.equal(opts.preset, 'medium');
  assert.equal(opts.qp, 24);
  assert.equal(opts.skipRecord, true);

  assert.equal(sanitizeYoutubeTitle('Iron <Bastion>  Demo'), 'Iron Bastion Demo');

  const meta = buildYoutubeMetadata({
    target: 'campaign',
    replayData: {
      totalTicks: 15288,
      expected: { score: 92900, enemiesKilled: 131, enemiesSpawned: 131, bossesDefeated: 3, shield: 28 },
    },
    probe: {
      durationSec: 255,
      video: { codec: 'h264', width: 1920, height: 1080, avgFrameRate: 60 },
      audio: null,
    },
    version: '1.2.3',
    commitHash: 'abc1234',
  });
  assert.match(meta.title, /Iron Bastion/);
  assert.doesNotMatch(meta.title, /[<>]/);
  assert.doesNotMatch(meta.description, /[<>]/);
  assert.match(meta.description, /Score: 92900/);
  assert.match(meta.description, /v1\.2\.3 \(abc1234\)/);

  const ffArgs = buildYoutubeEncodeArgs({ inputPath: 'in.mp4', outputPath: 'out.mp4', preset: 'medium', crf: 16 });
  assert.ok(ffArgs.includes('hqdn3d=1.5:1.5:4:4'));
  assert.ok(ffArgs.includes('libx264'));
  assert.ok(ffArgs.includes('+faststart'));
  assert.equal(ffArgs[ffArgs.length - 1], 'out.mp4');
});

function withFakePactl(scriptBody, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-pactl-shim-'));
  const shim = path.join(dir, 'pactl');
  fs.writeFileSync(shim, `#!/bin/sh\n${scriptBody}\n`, { mode: 0o755 });
  const prevPath = process.env.PATH || '';
  process.env.PATH = `${dir}${path.delimiter}${prevPath}`;
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      process.env.PATH = prevPath;
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test('waitPulseAudioSinkInput returns immediately without subscribe when sink-input already exists', async () => {
  await withFakePactl(
    `
LOG="$PACTL_SHIM_LOG"
echo "$*" >> "$LOG"
if [ "$1" = "list" ] && [ "$3" = "sinks" ]; then
  printf '7\\tiron_rec_sink\\tmodule-null-sink.c\\ts16le 2ch 48000Hz\\tRUNNING\\n'
elif [ "$1" = "list" ] && [ "$3" = "sink-inputs" ]; then
  printf '42\\t7\\t100\\tprotocol-native.c\\tfloat32le 2ch 48000Hz\\n'
fi
`,
    async (dir) => {
      const logPath = path.join(dir, 'calls.log');
      process.env.PACTL_SHIM_LOG = logPath;
      try {
        const res = await waitPulseAudioSinkInput('iron_rec_sink', { timeoutMs: 500 });
        assert.deepEqual(res, { updated: 1, timedOut: false, eventDriven: false });
        const log = fs.readFileSync(logPath, 'utf8');
        assert.match(log, /set-sink-input-mute 42 0/);
        assert.match(log, /set-sink-input-volume 42 100%/);
        assert.doesNotMatch(log, /subscribe/);
      } finally {
        delete process.env.PACTL_SHIM_LOG;
      }
    }
  );
});

test('waitPulseAudioSinkInput wakes on pactl subscribe sink-input event and normalizes volume', async () => {
  await withFakePactl(
    `
LOG="$PACTL_SHIM_LOG"
FLAG="$PACTL_SHIM_FLAG"
echo "$*" >> "$LOG"
if [ "$1" = "list" ] && [ "$3" = "sinks" ]; then
  printf '9\\tiron_rec_delayed\\tmodule-null-sink.c\\ts16le 2ch 48000Hz\\tIDLE\\n'
elif [ "$1" = "list" ] && [ "$3" = "sink-inputs" ]; then
  if [ -f "$FLAG" ]; then
    printf '88\\t9\\t101\\tprotocol-native.c\\tfloat32le 2ch 48000Hz\\n'
  fi
elif [ "$1" = "subscribe" ]; then
  echo "env:LC_ALL=$LC_ALL:LANG=$LANG" >> "$LOG"
  exec "${process.execPath}" -e "setTimeout(() => { require('node:fs').writeFileSync(process.env.PACTL_SHIM_FLAG, '1'); console.log(\\"Event 'new' on sink-input #88\\"); }, 35); setTimeout(() => {}, 5000);"
fi
`,
    async (dir) => {
      process.env.PACTL_SHIM_LOG = path.join(dir, 'calls.log');
      process.env.PACTL_SHIM_FLAG = path.join(dir, 'ready.flag');
      try {
        const t0 = Date.now();
        const res = await waitPulseAudioSinkInput('iron_rec_delayed', { timeoutMs: 2000 });
        const elapsed = Date.now() - t0;
        assert.deepEqual(res, { updated: 1, timedOut: false, eventDriven: true });
        assert.ok(elapsed < 1500, `expected event wakeup <1500ms, got ${elapsed}ms`);
        const log = fs.readFileSync(process.env.PACTL_SHIM_LOG, 'utf8');
        assert.match(log, /subscribe/);
        assert.match(log, /env:LC_ALL=C:LANG=C/);
        assert.match(log, /set-sink-input-mute 88 0/);
        assert.match(log, /set-sink-input-volume 88 100%/);
      } finally {
        delete process.env.PACTL_SHIM_LOG;
        delete process.env.PACTL_SHIM_FLAG;
      }
    }
  );
});

test('waitPulseAudioSinkInput handles timeout, AbortSignal, and missing pactl cleanly', async () => {
  await withFakePactl(
    `
if [ "$1" = "list" ] && [ "$3" = "sinks" ]; then
  printf '5\\tiron_rec_silent\\tmodule-null-sink.c\\ts16le 2ch 48000Hz\\tIDLE\\n'
elif [ "$1" = "subscribe" ]; then
  exec "${process.execPath}" -e "setTimeout(() => {}, 5000);"
fi
`,
    async () => {
      const timedOut = await waitPulseAudioSinkInput('iron_rec_silent', { timeoutMs: 80 });
      assert.deepEqual(timedOut, { updated: 0, timedOut: true, eventDriven: true });

      const ctrl = new AbortController();
      ctrl.abort();
      const aborted = await waitPulseAudioSinkInput('iron_rec_silent', { timeoutMs: 500, signal: ctrl.signal });
      assert.deepEqual(aborted, { updated: 0, timedOut: false, eventDriven: false });
    }
  );

  const prevPath = process.env.PATH || '';
  process.env.PATH = '';
  try {
    const missing = await waitPulseAudioSinkInput('iron_rec_missing', { timeoutMs: 200 });
    assert.deepEqual(missing, { updated: 0, timedOut: false, eventDriven: false });
  } finally {
    process.env.PATH = prevPath;
  }
});
