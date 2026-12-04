#!/usr/bin/env node
/**
 * Suite 1 End-to-End Live Human Replay & IBR2 Gzip Verification Harness.
 *
 * Modes:
 *  - `--mode human`        : Real async DOM kb/mouse + pause live run on Desktop WebGL2 -> IBR2+gzip -> Fresh Reload -> 0 divergence + PNGs
 *  - `--mode campaign`     : Full 6-phase campaign (15,288 ticks) -> IBR2+gzip -> Fresh Reload -> 0 divergence + size/CPU benchmark
 *  - `--mode cross-device` : Live touch/mobile run on Android Redmi (`com.brave.browser` 120Hz) -> IBR2+gzip -> Desktop x86_64 replay -> 0 divergence
 *  - `--mode all`          : Runs human + campaign (+ cross-device when `--adb` or device present)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFreePort, openSession, sleep, waitForGame } from './lib/cdp.mjs';
import { detectAdbSerial, openAndroidSession } from './lib/adb_cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };

const TRACE_FIELDS = [
  'tick',
  'simTime',
  'level',
  'phase',
  'fsm',
  'shipX',
  'shipY',
  'shipZ',
  'velX',
  'velY',
  'bank',
  'rollAngle',
  'shield',
  'boost',
  'score',
  'bombs',
  'camX',
  'camY',
  'camZ',
  'camQx',
  'camQy',
  'camQz',
  'camQw',
  'focal',
  'enemies',
  'proj',
  'worldScrollZ',
  'bgmTrack',
  'bgmTime',
];

function readFlag(argv, flag, fallback) {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : fallback;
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
  throw new Error(`serve.sh not ready on port ${port}`);
}

const TRACE_INSTALL_JS = `(() => {
  const g = window.__IRON_BASTION__;
  window.__LIVE_TRACES__ = [];
  const countEnemies = () => {
    let n = 0;
    for (let i = 0; i < g.arenas.enemyPoolList.length; i++) n += g.arenas.enemyPoolList[i].activeCount;
    return n;
  };
  g.replayRecorder.setAfterTickCallback((t) => {
    const bgm = g.sound?.getBgmState?.() || { trackKey: '', songTimeSec: 0 };
    window.__LIVE_TRACES__.push([
      t,
      g.state.simTime,
      g.state.level,
      g.state.phase,
      g.state.fsm?.current || '',
      g.kin.shipPos.x,
      g.kin.shipPos.y,
      g.kin.shipPos.z,
      g.kin.shipVel.x,
      g.kin.shipVel.y,
      g.kin.bank,
      g.kin.rollAngle,
      g.state.shield,
      g.state.boost,
      g.state.score,
      g.state.bombs,
      g.kin.camPos.x,
      g.kin.camPos.y,
      g.kin.camPos.z,
      g.kin.camQuat.x,
      g.kin.camQuat.y,
      g.kin.camQuat.z,
      g.kin.camQuat.w,
      g.kin.focal,
      countEnemies(),
      g.arenas.projectilePool.activeCount,
      g.state.worldScrollZ,
      bgm.trackKey || '',
      bgm.songTimeSec || 0,
    ]);
  });
})()`;

function compareSingleTick(tickIdx, a, b, stats) {
  let ok = true;
  for (let f = 0; f < TRACE_FIELDS.length; f++) {
    if (a[f] === b[f]) continue;
    ok = false;
    const name = TRACE_FIELDS[f];
    if (!stats.firstDivergence) {
      stats.firstDivergence = { tick: tickIdx, field: name, live: a[f], replay: b[f] };
    }
    if (typeof a[f] === 'number' && typeof b[f] === 'number') {
      const d = Math.abs(a[f] - b[f]);
      if (d > (stats.maxAbsDelta[name] || 0)) stats.maxAbsDelta[name] = d;
    }
  }
  return ok;
}

function compareTraces(live, replayed) {
  const n = Math.min(live.length, replayed.length);
  let identicalTicks = 0;
  const stats = { firstDivergence: null, maxAbsDelta: {} };
  for (let i = 0; i < n; i++) {
    if (compareSingleTick(i, live[i], replayed[i], stats)) identicalTicks++;
  }
  return {
    liveTicks: live.length,
    replayTicks: replayed.length,
    comparedTicks: n,
    identicalTicks,
    exact: live.length === replayed.length && identicalTicks === n && !stats.firstDivergence,
    firstDivergence: stats.firstDivergence,
    maxAbsDelta: stats.maxAbsDelta,
  };
}

async function evalAsync(call, expression) {
  const res = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res?.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails));
  }
  return res?.result?.value;
}

const APPLY_ISO_HIGH_QUALITY_JS = `(() => {
  const g = window.__IRON_BASTION__;
  const s = g.settings;
  s.preset = 'HIGH';
  s.resScale = 100;
  s.dprCap = '1.35';
  s.msaa = 0;
  s.fxaa = true;
  s.specularAA = true;
  s.pomMode = 1;
  s.aoMode = 2;
  s.aoIntensity = 1.0;
  s.giMode = 2;
  s.giQuality = 1;
  s.giIntensity = 1.0;
  s.staticShadowMode = 2;
  s.staticShadowStrength = 0.72;
  s.waterReflectionMode = 2;
  s.sunMode = 2;
  s.bloomStr = 0.26;
  s.bloomDiv = 4;
  s.exposure = 1.0;
  s.grain = 0.048;
  s.ca = 0.0012;
  s.ibl = 0.62;
  s.fpsFloor = 0;
  s.showFps = false;
  g.applySettings(true);
  return {
    preset: s.preset,
    resScale: s.resScale,
    dprCap: s.dprCap,
    giMode: s.giMode,
    staticShadowMode: s.staticShadowMode,
    waterReflectionMode: s.waterReflectionMode,
    cssW: window.innerWidth,
    cssH: window.innerHeight,
    dpr: window.devicePixelRatio,
    canvasW: g.renderer.domElement.width,
    canvasH: g.renderer.domElement.height,
  };
})()`;

async function capturePng(call, outPath) {
  const res = await call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(outPath, Buffer.from(res.data, 'base64'));
}

async function exportGzipBase64(call) {
  return evalAsync(
    call,
    `(async () => {
    const g = window.__IRON_BASTION__;
    const tEnc = performance.now();
    const raw = g.replayRecorder.exportBinary();
    const rawMs = performance.now() - tEnc;
    const tGz = performance.now();
    const gz = await g.replayRecorder.exportCompressed();
    const gzMs = performance.now() - tGz;
    let bin = '';
    for (let i = 0; i < gz.byteLength; i++) bin += String.fromCharCode(gz[i]);
    return {
      rawBytes: raw.byteLength,
      gzBytes: gz.byteLength,
      rawMs: +rawMs.toFixed(3),
      gzMs: +gzMs.toFixed(3),
      b64: btoa(bin),
      status: g.replayRecorder.getStatus(),
    };
  })()`
  );
}

async function replayGzipInFreshSession(
  url,
  gzB64,
  { speedMul = 2, capturePath = null, timeoutMs = 120000, isoHighQuality = false, viewport = VIEWPORT } = {}
) {
  const session = await openSession(url, 'replay-fresh', viewport, { gpu: 'vulkan' });
  try {
    const { call, evalJS } = session;
    await waitForGame(evalJS);
    if (isoHighQuality) await evalAsync(call, APPLY_ISO_HIGH_QUALITY_JS);
    await evalAsync(call, TRACE_INSTALL_JS);
    const startInfo = await evalAsync(
      call,
      `(async () => {
      const g = window.__IRON_BASTION__;
      const bin = atob(${JSON.stringify(gzB64)});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const tDec = performance.now();
      const res = await g.replayRecorder.startReplayFromBytes(bytes, { fixedVisualStep: true });
      const decMs = +(performance.now() - tDec).toFixed(3);
      g.state.debugSpeedMul = ${speedMul};
      return { res, decMs };
    })()`
    );

    const t0 = Date.now();
    while (true) {
      const st = await evalAsync(call, 'window.__IRON_BASTION__.replayRecorder.getStatus()');
      if (st.mode === 'replay_done') break;
      if (Date.now() - t0 > timeoutMs) {
        throw new Error(`Replay timed out at tick ${st.tick}/${st.totalTargetTicks} (mode=${st.mode})`);
      }
      await sleep(40);
    }
    if (capturePath) {
      await evalAsync(
        call,
        'window.__IRON_BASTION__.renderCurrentFrame(); new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))'
      );
      await capturePng(call, capturePath);
    }
    const traces = await evalAsync(call, 'window.__LIVE_TRACES__');
    const status = await evalAsync(call, 'window.__IRON_BASTION__.replayRecorder.getStatus()');
    return { traces, status, decMs: startInfo.decMs };
  } finally {
    await session.close();
  }
}

async function driveHumanLiveDomScript(call) {
  await evalAsync(
    call,
    `(async () => {
    const g = window.__IRON_BASTION__;
    const canvas = g.renderer.domElement;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const kd = (code) => window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
    const ku = (code) => window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));

    g.startMission({ startLevel: 1, fixedVisualStep: true });
    await wait(200);
    kd('Space');
    await wait(50);
    ku('Space');
    // Real mouse aim + LMB fire + WASD + bank double-tap + boost + pause/resume + RMB lock + RMB bomb
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 820, clientY: 280, bubbles: true }));
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    kd('KeyD');
    await wait(450);
    ku('KeyD');
    kd('KeyQ');
    await wait(35);
    ku('KeyQ');
    await wait(45);
    kd('KeyQ');
    await wait(35);
    ku('KeyQ');
    kd('Space');
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true }));
    await wait(450);
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2, bubbles: true }));
    ku('Space');

    // Pause + wait 250ms while frozen + resume
    g.togglePause(true);
    await wait(250);
    g.togglePause(false);

    // RMB short-tap Nova Bomb + brake + left steer
    kd('KeyA');
    kd('KeyC');
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true }));
    await wait(40);
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2, bubbles: true }));
    await wait(500);
    ku('KeyA');
    ku('KeyC');
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));

    g.state.debugClockPaused = true;
  })()`
  );
}

async function runHumanLiveProof(url, outDir) {
  let liveTraces;
  let exported;
  const livePng = path.join(outDir, 'live_human_end.png');
  const session = await openSession(url, 'human-live', VIEWPORT, { gpu: 'vulkan' });
  try {
    const { call, evalJS } = session;
    await waitForGame(evalJS);
    await evalAsync(call, APPLY_ISO_HIGH_QUALITY_JS);
    await evalAsync(call, TRACE_INSTALL_JS);
    await driveHumanLiveDomScript(call);
    await evalAsync(
      call,
      'window.__IRON_BASTION__.renderCurrentFrame(); new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))'
    );
    await capturePng(call, livePng);
    liveTraces = await evalAsync(call, 'window.__LIVE_TRACES__');
    exported = await exportGzipBase64(call);
  } finally {
    await session.close();
  }

  const replayPng = path.join(outDir, 'replay_human_end.png');
  const replayed = await replayGzipInFreshSession(url, exported.b64, {
    speedMul: 1,
    capturePath: replayPng,
    isoHighQuality: true,
  });
  const diff = compareTraces(liveTraces, replayed.traces);
  return {
    mode: 'human_desktop_live',
    seed: exported.status.seed,
    debrisBudgetMode: exported.status.debrisBudgetMode,
    rawBytes: exported.rawBytes,
    gzBytes: exported.gzBytes,
    ratio: +(exported.rawBytes / Math.max(1, exported.gzBytes)).toFixed(2),
    rawMs: exported.rawMs,
    gzMs: exported.gzMs,
    decMs: replayed.decMs,
    perf: exported.status.perf,
    diff,
    livePng,
    replayPng,
  };
}

async function runCampaignProof(url) {
  let liveTraces;
  let exported;
  const session = await openSession(url, 'campaign-ibr2', VIEWPORT, { gpu: 'vulkan' });
  try {
    const { call, evalJS } = session;
    await waitForGame(evalJS);
    await evalAsync(call, APPLY_ISO_HIGH_QUALITY_JS);
    await evalAsync(call, TRACE_INSTALL_JS);
    await evalAsync(
      call,
      `(async () => {
      const g = window.__IRON_BASTION__;
      const res = await fetch('replays/campaign.ibr2', { cache: 'no-store' });
      const data = await g.replayRecorder.decodeReplayBytes(await res.arrayBuffer());
      g.replayRecorder.startRecording({
        driveFromReplayData: data,
        debrisBudgetMode: 'desktop',
        fixedVisualStep: true,
      });
      g.state.debugSpeedMul = 4;
    })()`
    );
    const t0 = Date.now();
    while (true) {
      const st = await evalAsync(call, 'window.__IRON_BASTION__.replayRecorder.getStatus()');
      if (st.mode === 'record_done') break;
      if (Date.now() - t0 > 180000) {
        throw new Error(`Campaign recording timed out at tick ${st.tick}/${st.totalTargetTicks}`);
      }
      await sleep(80);
    }
    liveTraces = await evalAsync(call, 'window.__LIVE_TRACES__');
    exported = await exportGzipBase64(call);
  } finally {
    await session.close();
  }

  const replayed = await replayGzipInFreshSession(url, exported.b64, {
    speedMul: 4,
    timeoutMs: 180000,
    isoHighQuality: true,
  });
  const diff = compareTraces(liveTraces, replayed.traces);
  const ticksPer5Min = 18000;
  const scale5Min = ticksPer5Min / Math.max(1, liveTraces.length);
  return {
    mode: 'campaign_6phases_ibr2_gzip',
    totalTicks: liveTraces.length,
    rawBytes: exported.rawBytes,
    gzBytes: exported.gzBytes,
    est5MinRawKb: +((exported.rawBytes * scale5Min) / 1024).toFixed(2),
    est5MinGzKb: +((exported.gzBytes * scale5Min) / 1024).toFixed(2),
    ratio: +(exported.rawBytes / Math.max(1, exported.gzBytes)).toFixed(2),
    rawMs: exported.rawMs,
    gzMs: exported.gzMs,
    decMs: replayed.decMs,
    perf: exported.status.perf,
    diff,
  };
}

async function runCrossDeviceProof(port, outDir) {
  let serial = null;
  try {
    serial = detectAdbSerial();
  } catch {
    return { mode: 'cross_device_adb', skipped: true, reason: 'No ADB device connected' };
  }
  const browserPkg = process.env.ANDROID_BROWSER || 'com.brave.browser';
  const androidSession = await openAndroidSession({
    serial,
    browser: browserPkg,
    httpPort: port,
    query: 'noattract=1&touch=1',
  });
  let exported;
  let androidTraces;
  let androidGfx;
  const androidPng = path.join(outDir, 'cross_redmi_iso_high_live.png');
  try {
    const { call, evalJS } = androidSession;
    await waitForGame(evalJS);
    // ISO image quality between Desktop and Mobile (exact HIGH preset + desktop debris budget on both)
    androidGfx = await evalAsync(call, APPLY_ISO_HIGH_QUALITY_JS);
    await evalAsync(call, TRACE_INSTALL_JS);
    await evalAsync(
      call,
      `(async () => {
      const g = window.__IRON_BASTION__;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const pe = (type, extra = {}) =>
        new PointerEvent(type, { pointerId: 1, pointerType: 'touch', bubbles: true, cancelable: true, ...extra });

      g.startMission({ startLevel: 1, debrisBudgetMode: 'desktop', fixedVisualStep: true });
      await wait(250);
      const boostBtn = document.getElementById('touch-btn-boost');
      const fireBtn = document.getElementById('touch-btn-fire');
      const bankL = document.getElementById('touch-btn-bank-l');
      const bombBtn = document.getElementById('touch-btn-bomb');

      boostBtn.dispatchEvent(pe('pointerdown', { pointerId: 1 }));
      await wait(120);
      boostBtn.dispatchEvent(pe('pointerup', { pointerId: 1 }));

      fireBtn.dispatchEvent(pe('pointerdown', { pointerId: 2 }));
      g.state.touchX = 0.65;
      g.state.touchY = -0.35;
      await wait(450);
      bankL.dispatchEvent(pe('pointerdown', { pointerId: 3 }));
      await wait(35);
      bankL.dispatchEvent(pe('pointerup', { pointerId: 3 }));
      await wait(50);
      bankL.dispatchEvent(pe('pointerdown', { pointerId: 4 }));
      await wait(35);
      bankL.dispatchEvent(pe('pointerup', { pointerId: 4 }));
      await wait(400);
      fireBtn.dispatchEvent(pe('pointerup', { pointerId: 2 }));
      bombBtn.dispatchEvent(pe('pointerdown', { pointerId: 5 }));
      await wait(40);
      bombBtn.dispatchEvent(pe('pointerup', { pointerId: 5 }));
      g.state.touchX = -0.5;
      g.state.touchY = 0.4;
      await wait(450);
      g.state.touchX = 0;
      g.state.touchY = 0;
      g.state.debugClockPaused = true;
    })()`
    );
    await evalAsync(
      call,
      'window.__IRON_BASTION__.renderCurrentFrame(); new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))'
    );
    await capturePng(call, androidPng);
    androidTraces = await evalAsync(call, 'window.__LIVE_TRACES__');
    exported = await exportGzipBase64(call);
  } finally {
    await androidSession.close();
  }

  const desktopUrl = `http://127.0.0.1:${port}/index.html?noattract=1`;
  const crossPng = path.join(outDir, 'cross_desktop_iso_high_replay.png');
  const matchedViewport = {
    width: androidGfx?.cssW || VIEWPORT.width,
    height: androidGfx?.cssH || VIEWPORT.height,
    mobile: false,
    touch: false,
  };
  const replayed = await replayGzipInFreshSession(desktopUrl, exported.b64, {
    speedMul: 1,
    capturePath: crossPng,
    isoHighQuality: true,
    viewport: matchedViewport,
  });
  const diff = compareTraces(androidTraces, replayed.traces);
  return {
    mode: 'cross_device_adb',
    serial,
    browserPkg,
    isoPreset: 'HIGH',
    androidGfx,
    desktopViewport: matchedViewport,
    seed: exported.status.seed,
    debrisBudgetMode: exported.status.debrisBudgetMode,
    rawBytes: exported.rawBytes,
    gzBytes: exported.gzBytes,
    ratio: +(exported.rawBytes / Math.max(1, exported.gzBytes)).toFixed(2),
    perfAndroid: exported.status.perf,
    decMsDesktop: replayed.decMs,
    diff,
    androidPng,
    crossPng,
  };
}

async function main() {
  const mode = readFlag(process.argv, '--mode', 'all');
  const outDir = path.resolve(readFlag(process.argv, '--out-dir', '/tmp/iron-bastion-live-replay'));
  fs.mkdirSync(outDir, { recursive: true });

  const port = await getFreePort();
  const server = startNoCacheServer(port);
  await waitServerReady(port);
  const url = `http://127.0.0.1:${port}/index.html?noattract=1`;
  const results = {};

  try {
    if (mode === 'human' || mode === 'all') {
      console.log('Running Suite 1 Proof #1: Live Human DOM Session -> IBR2+gzip -> Fresh Reload Replay...');
      results.human = await runHumanLiveProof(url, outDir);
      console.log(
        `  [human] ticks=${results.human.diff.identicalTicks}/${results.human.diff.liveTicks} exact=${results.human.diff.exact} raw=${results.human.rawBytes}B gz=${results.human.gzBytes}B (${results.human.ratio}x) avgCapture=${results.human.perf.avgCaptureUs}us`
      );
    }
    if (mode === 'campaign' || mode === 'all') {
      console.log(
        'Running Suite 1 Proof #2: 6-Phase Campaign (15,288 ticks) -> IBR2+gzip -> Fresh Reload Replay...'
      );
      results.campaign = await runCampaignProof(url);
      console.log(
        `  [campaign] ticks=${results.campaign.diff.identicalTicks}/${results.campaign.diff.liveTicks} exact=${results.campaign.diff.exact} raw=${results.campaign.rawBytes}B gz=${results.campaign.gzBytes}B (${results.campaign.ratio}x, est 5min=${results.campaign.est5MinGzKb}KB) avgCapture=${results.campaign.perf.avgCaptureUs}us`
      );
    }
    if (mode === 'cross-device' || mode === 'all') {
      console.log(
        'Running Suite 1 Proof #3: Cross-Device Redmi ARM64 Brave 120Hz -> IBR2+gzip -> Desktop Vulkan...'
      );
      results.crossDevice = await runCrossDeviceProof(port, outDir);
      if (results.crossDevice.skipped) {
        console.log(`  [cross-device] SKIPPED (${results.crossDevice.reason})`);
      } else {
        console.log(
          `  [cross-device] ticks=${results.crossDevice.diff.identicalTicks}/${results.crossDevice.diff.liveTicks} exact=${results.crossDevice.diff.exact} raw=${results.crossDevice.rawBytes}B gz=${results.crossDevice.gzBytes}B avgCapture=${results.crossDevice.perfAndroid.avgCaptureUs}us`
        );
      }
    }
  } finally {
    server.kill('SIGTERM');
  }

  const reportPath = path.join(outDir, 'live_replay_report.json');
  fs.writeFileSync(reportPath, JSON.stringify(results, null, 2));
  console.log(`Report saved: ${reportPath}`);

  const failures = Object.entries(results).filter(([, r]) => r && !r.skipped && !r.diff?.exact);
  if (failures.length > 0) {
    console.error('PARITY FAILURE:', JSON.stringify(failures, null, 2));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
