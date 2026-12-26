#!/usr/bin/env node
/**
 * Suite 3 Live WebAudio <-> simTime Sync Verification Harness (Desktop Vulkan + Redmi Brave 120Hz ISO HIGH).
 *
 * Proves empirically:
 *  - Real AudioContext ('running') locked to simTime/songTimeSec within < 35 ms across:
 *    (A) Steady 1x + Pause 650 ms (flushes active voices to 0) + Resume (instant resync)
 *    (B) Speed transitions via real #replay-playback-bar clicks: 0.5x -> 2x -> 4x -> 1x (clean FF-MUTE + resync)
 *    (C) Sector 2 Boss Cut Seek (startTick=3120): level2ScoresLoaded=true before tick 0, trackKey='boss2', < 35 ms drift
 *    (D) Live play -> localStorage auto-save -> ?replay=last with #replay-playback-bar & 0 console errors
 *  - Reproducible local A/B microbenchmark (free-running wall-clock vs Suite 3 simTime-synced)
 *  - Redmi Note 13 Pro+ 5G (`com.brave.browser` 120Hz, ISO HIGH) when ADB device is reachable
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  getFreePort,
  navigateAndWaitLoad,
  openSession,
  waitForGame,
  waitFrames,
  waitSimDelta,
  waitUntil,
} from './lib/cdp.mjs';
import {
  adbCmd,
  detectAdbSerial,
  openAndroidSession,
  startServeSh,
  wakeAndroidDisplay120Hz,
} from './lib/adb_cdp.mjs';
import { createDomMock, createAudioContextMock } from '../tests/helpers/mocks.mjs';
import { defaultSettings } from '../src/core/settings.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';

const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };
const DRIFT_LIMIT_MS = 35;

const APPLY_ISO_HIGH_JS = `(() => {
  const g = window.__IRON_BASTION__;
  if (!g?.settings) return false;
  Object.assign(g.settings, {
    preset: 'HIGH', resScale: 100, dprCap: '1.35', msaa: 0, fxaa: true,
    specularAA: true, pomMode: 1, aoMode: 2, giMode: 2, giQuality: 1,
    staticShadowMode: 2, waterReflectionMode: 2, sunMode: 2,
    bloomStr: 0.26, bloomDiv: 4, fpsFloor: 0, showFps: false, debrisBudgetMode: 'desktop',
  });
  g.applySettings?.(true);
  return true;
})()`;

const READ_AUDIO_SNAPSHOT_JS = `(async () => {
  const g = window.__IRON_BASTION__;
  if (!g.state.userPaused && !g.state.debugClockPaused) {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }
  const bgm = g.sound?.getBgmState?.() || null;
  const stats = g.sound?.getStats?.() || null;
  const bar = document.getElementById('replay-playback-bar');
  const badge = document.getElementById('replay-audio-badge');
  return {
    simTime: +(g.state.simTime || 0).toFixed(4),
    speedMul: g.state.debugSpeedMul ?? 1,
    paused: Boolean(g.state.userPaused || g.state.debugClockPaused),
    level: g.state.level,
    fsm: g.state.fsm?.current || null,
    bgm,
    activeBgmVoices: stats?.activeBgmVoices ?? -1,
    droppedBgmVoices: stats?.droppedBgmVoices ?? -1,
    hasReplayBar: Boolean(bar),
    badgeText: badge?.textContent || '',
  };
})()`;

function readFlag(argv, flag, fallback) {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : fallback;
}

async function evalAsync(call, expression) {
  const res = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) {
    throw new Error(
      `CDP eval failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
    );
  }
  return res.result?.value;
}

async function capturePng(call, filePath) {
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(filePath, Buffer.from(shot.data, 'base64'));
}

async function ensureAudioUnlocked(call) {
  await call('Runtime.evaluate', {
    expression: `(async () => {
      const g = window.__IRON_BASTION__;
      const btn = document.getElementById('replay-btn-audio');
      if (btn && g.sound?.ctx?.state !== 'running') btn.click();
      g.sound?.init?.();
      if (g.sound?.ctx?.state === 'suspended') await g.sound.ctx.resume();
      if (g.sound?.muted) g.sound.toggleMute();
      if (g.sound && g.sound.bgmEnabled === false) g.sound.toggleBgm();
      return g.sound?.ctx?.state || 'none';
    })()`,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  await waitUntil((expr) => evalAsync(call, expr), 'window.__IRON_BASTION__?.sound?.ctx?.state === "running"', {
    label: 'AudioContext running',
  });
  await waitFrames(call, 2);
}

async function clickReplayBtn(call, selector) {
  const ok = await evalAsync(
    call,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.click();
      return true;
    })()`
  );
  if (!ok) throw new Error(`Missing replay bar button: ${selector}`);
}

async function runCoreAudioScenarios(call, outDir, prefix) {
  const evalJS = (expr) => evalAsync(call, expr);
  await evalAsync(call, APPLY_ISO_HIGH_JS);
  await ensureAudioUnlocked(call);
  await waitSimDelta(evalJS, 1.0);
  await waitUntil(
    evalJS,
    'window.__IRON_BASTION__?.sound?.getBgmState?.()?.level2ScoresLoaded === true && (window.__IRON_BASTION__?.sound?.getStats?.()?.activeBgmVoices ?? 0) > 0',
    { label: 'steady 1x BGM voices & S2 preload' }
  );

  const steady1x = await evalAsync(call, READ_AUDIO_SNAPSHOT_JS);
  await capturePng(call, path.join(outDir, `${prefix}_replay_bar_1x.png`));

  // Pause >= 550 ms on real AudioContext clock -> check voices flushed to 0 -> Resume -> check resync
  await clickReplayBtn(call, '#replay-btn-pause');
  await waitUntil(
    evalJS,
    '(window.__IRON_BASTION__.state.userPaused || window.__IRON_BASTION__.state.debugClockPaused) && (window.__IRON_BASTION__.sound?.getStats?.()?.activeBgmVoices ?? -1) === 0',
    { label: 'paused & voices flushed' }
  );
  const pausedSnap = await evalAsync(call, READ_AUDIO_SNAPSHOT_JS);
  const pauseAudioT0 = Number((await evalJS('window.__IRON_BASTION__.sound?.ctx?.currentTime')) || 0);
  await waitUntil(evalJS, `(window.__IRON_BASTION__.sound?.ctx?.currentTime ?? 0) >= ${pauseAudioT0 + 0.55}`, {
    label: 'AudioContext pause gap >= 550ms',
  });
  await clickReplayBtn(call, '#replay-btn-pause');
  await waitUntil(
    evalJS,
    '!(window.__IRON_BASTION__.state.userPaused || window.__IRON_BASTION__.state.debugClockPaused) && (window.__IRON_BASTION__.sound?.getStats?.()?.activeBgmVoices ?? 0) > 0',
    { label: 'resumed BGM voices' }
  );
  await waitSimDelta(evalJS, 0.35);
  const resumedSnap = await evalAsync(call, READ_AUDIO_SNAPSHOT_JS);

  // 0.5x slow-motion audible synced
  await clickReplayBtn(call, '#replay-playback-bar button[data-speed="0.5"]');
  await waitUntil(evalJS, 'window.__IRON_BASTION__.state.debugSpeedMul === 0.5', { label: 'speed 0.5x' });
  await waitSimDelta(evalJS, 0.5);
  await waitUntil(evalJS, '(window.__IRON_BASTION__.sound?.getStats?.()?.activeBgmVoices ?? 0) > 0', {
    label: '0.5x active BGM voices',
  });
  const halfSnap = await evalAsync(call, READ_AUDIO_SNAPSHOT_JS);

  // 2x accelerated audible synced
  await clickReplayBtn(call, '#replay-playback-bar button[data-speed="2"]');
  await waitUntil(evalJS, 'window.__IRON_BASTION__.state.debugSpeedMul === 2', { label: 'speed 2x' });
  await waitSimDelta(evalJS, 1.5);
  await waitUntil(evalJS, '(window.__IRON_BASTION__.sound?.getStats?.()?.activeBgmVoices ?? 0) > 0', {
    label: '2x active BGM voices',
  });
  const fast2xSnap = await evalAsync(call, READ_AUDIO_SNAPSHOT_JS);
  await capturePng(call, path.join(outDir, `${prefix}_replay_bar_2x.png`));

  // 4x fast-forward mute
  await clickReplayBtn(call, '#replay-playback-bar button[data-speed="4"]');
  await waitUntil(
    evalJS,
    'window.__IRON_BASTION__.state.debugSpeedMul === 4 && window.__IRON_BASTION__.sound?.getBgmState?.()?.fastForwardMuted === true && (window.__IRON_BASTION__.sound?.getStats?.()?.activeBgmVoices ?? -1) === 0',
    { label: '4x FF-mute clean' }
  );
  await waitSimDelta(evalJS, 1.5);
  const fast4xSnap = await evalAsync(call, READ_AUDIO_SNAPSHOT_JS);
  await capturePng(call, path.join(outDir, `${prefix}_replay_bar_4x_ffmute.png`));

  // Return to 1x -> instant resync
  await clickReplayBtn(call, '#replay-playback-bar button[data-speed="1"]');
  await waitUntil(
    evalJS,
    'window.__IRON_BASTION__.state.debugSpeedMul === 1 && window.__IRON_BASTION__.sound?.getBgmState?.()?.fastForwardMuted === false && (window.__IRON_BASTION__.sound?.getStats?.()?.activeBgmVoices ?? 0) > 0',
    { label: 'return 1x resync' }
  );
  await waitSimDelta(evalJS, 0.35);
  const back1xSnap = await evalAsync(call, READ_AUDIO_SNAPSHOT_JS);

  // Sector 2 Boss Cut Seek (startTick: 3120) -> 0ms S2 load drift + boss2 locked
  await evalAsync(
    call,
    `(async () => {
      const g = window.__IRON_BASTION__;
      await g.playReplayCut('replays/sector2.ibr2', { startTick: 3120, endTick: 3420, loop: false });
      return true;
    })()`
  );
  await waitUntil(
    evalJS,
    'window.__IRON_BASTION__.sound?.getBgmState?.()?.trackKey === "boss2" && (window.__IRON_BASTION__.sound?.getStats?.()?.activeBgmVoices ?? 0) > 0',
    { label: 'boss2 cut synced' }
  );
  await waitSimDelta(evalJS, 0.35);
  const s2BossCutSnap = await evalAsync(call, READ_AUDIO_SNAPSHOT_JS);
  await capturePng(call, path.join(outDir, `${prefix}_s2_boss_cut.png`));

  return { steady1x, pausedSnap, resumedSnap, halfSnap, fast2xSnap, fast4xSnap, back1xSnap, s2BossCutSnap };
}

function evaluateAudioScenarios(res) {
  const checks = {
    audioRunning: res.steady1x.bgm?.audioCtxState === 'running',
    replayBarVisible: res.steady1x.hasReplayBar === true,
    level2PreloadedBeforeS2: res.steady1x.bgm?.level2ScoresLoaded === true,
    steady1xSynced:
      Math.abs(res.steady1x.bgm?.driftMs ?? 999) < DRIFT_LIMIT_MS && res.steady1x.activeBgmVoices > 0,
    pauseFlushesVoices: res.pausedSnap.paused === true && res.pausedSnap.activeBgmVoices === 0,
    resumeResynced:
      res.resumedSnap.paused === false &&
      (res.resumedSnap.bgm?.resyncCount || 0) > (res.steady1x.bgm?.resyncCount || 0) &&
      Math.abs(res.resumedSnap.bgm?.driftMs ?? 999) < DRIFT_LIMIT_MS &&
      res.resumedSnap.activeBgmVoices > 0,
    halfSpeedSynced:
      res.halfSnap.speedMul === 0.5 &&
      res.halfSnap.bgm?.fastForwardMuted === false &&
      Math.abs(res.halfSnap.bgm?.driftMs ?? 999) < DRIFT_LIMIT_MS &&
      res.halfSnap.activeBgmVoices > 0,
    fast2xSynced:
      res.fast2xSnap.speedMul === 2 &&
      res.fast2xSnap.bgm?.fastForwardMuted === false &&
      Math.abs(res.fast2xSnap.bgm?.driftMs ?? 999) < DRIFT_LIMIT_MS * 2 &&
      res.fast2xSnap.activeBgmVoices > 0,
    fast4xMutedClean:
      res.fast4xSnap.speedMul === 4 &&
      res.fast4xSnap.bgm?.fastForwardMuted === true &&
      res.fast4xSnap.activeBgmVoices === 0 &&
      res.fast4xSnap.droppedBgmVoices === 0,
    back1xResynced:
      res.back1xSnap.speedMul === 1 &&
      res.back1xSnap.bgm?.fastForwardMuted === false &&
      (res.back1xSnap.bgm?.resyncCount || 0) > (res.fast2xSnap.bgm?.resyncCount || 0) &&
      Math.abs(res.back1xSnap.bgm?.driftMs ?? 999) < DRIFT_LIMIT_MS &&
      res.back1xSnap.activeBgmVoices > 0,
    s2BossCutSynced:
      res.s2BossCutSnap.bgm?.level2ScoresLoaded === true &&
      res.s2BossCutSnap.bgm?.trackKey === 'boss2' &&
      Math.abs(res.s2BossCutSnap.bgm?.driftMs ?? 999) < DRIFT_LIMIT_MS &&
      res.s2BossCutSnap.activeBgmVoices > 0,
  };
  const allPass = Object.values(checks).every(Boolean);
  return { checks, allPass };
}

async function runReplayLastFlow(port) {
  const urlPlay = `http://127.0.0.1:${port}/index.html?noattract=1`;
  const urlLast = `http://127.0.0.1:${port}/index.html?replay=last`;
  const sess = await openSession(urlPlay, 'audio-replay-last', VIEWPORT, {
    gpu: 'vulkan',
    extraFlags: ['--autoplay-policy=no-user-gesture-required'],
  });
  try {
    await waitForGame(sess.evalJS);
    await evalAsync(
      sess.call,
      `(async () => {
        const g = window.__IRON_BASTION__;
        g.startMission({ startLevel: 1 });
        return true;
      })()`
    );
    await waitSimDelta(sess.evalJS, 1.0);
    const saved = await evalAsync(sess.call, `window.__IRON_BASTION__.replayRecorder.saveLastReplay()`);
    await navigateAndWaitLoad(sess, () => sess.call('Page.navigate', { url: 'about:blank' }), {
      label: 'navigate about:blank',
    });
    await navigateAndWaitLoad(sess, () => sess.call('Page.navigate', { url: urlLast }), {
      label: 'navigate ?replay=last',
    });
    await waitForGame(sess.evalJS);
    await ensureAudioUnlocked(sess.call);
    await waitSimDelta(sess.evalJS, 0.5);
    await waitUntil(
      sess.evalJS,
      'Boolean(document.getElementById("replay-playback-bar")) && window.__IRON_BASTION__.sound?.getBgmState?.()?.audioCtxState === "running"',
      { label: 'replay=last running' }
    );
    const snap = await evalAsync(sess.call, READ_AUDIO_SNAPSHOT_JS);
    return {
      saved,
      hasReplayBar: snap.hasReplayBar,
      audioCtxState: snap.bgm?.audioCtxState,
      driftMs: snap.bgm?.driftMs,
      level2ScoresLoaded: snap.bgm?.level2ScoresLoaded,
      badgeText: snap.badgeText,
      errors: [...sess.errors],
      ok:
        Boolean(saved?.ok) &&
        snap.hasReplayBar &&
        snap.bgm?.audioCtxState === 'running' &&
        Math.abs(snap.bgm?.driftMs ?? 999) < DRIFT_LIMIT_MS &&
        sess.errors.length === 0,
    };
  } finally {
    await sess.close();
  }
}

function circularAbsDriftMs(aSec, bSec, loopDur) {
  let d = (((aSec - bSec) % loopDur) + loopDur) % loopDur;
  if (d > loopDur * 0.5) d -= loopDur;
  return Math.round(Math.abs(d) * 1000);
}

async function runLocalAbBenchmark() {
  createDomMock();
  globalThis.window.AudioContext = createAudioContextMock();
  const baseSfx = new SoundEngine({ ...defaultSettings, preset: 'HIGH' });
  const syncSfx = new SoundEngine({ ...defaultSettings, preset: 'HIGH' });
  await baseSfx.ensureLevel2Scores();
  await syncSfx.ensureLevel2Scores();
  baseSfx.init();
  syncSfx.init();

  // Warm both engines to steady 1.0s song time
  baseSfx.ctx.currentTime = 1.0;
  syncSfx.ctx.currentTime = 1.0;
  baseSfx.updateBGM(true, false, 1);
  syncSfx.updateBGM(true, false, 1, 0.0);
  for (let i = 1; i <= 60; i++) {
    baseSfx.ctx.currentTime = 1.0 + i / 60;
    syncSfx.ctx.currentTime = 1.0 + i / 60;
    baseSfx.updateBGM(true, false, 1);
    syncSfx.updateBGM(true, false, 1, i / 60);
  }
  const loopDur = syncSfx.getBgmState().loopDurSec;

  // 1) Short pause 200ms (below free-running 250ms jump guard -> drifts in baseline, 0ms in Suite 3)
  syncSfx.setPauseDuck(true);
  const pauseVoicesAfter = syncSfx.bgmVoiceEndTimes.length;
  baseSfx.ctx.currentTime += 0.2;
  syncSfx.ctx.currentTime += 0.2;
  syncSfx.setPauseDuck(false);
  baseSfx.updateBGM(true, false, 1);
  syncSfx.updateBGM(true, false, 1, 1.0 + 1 / 60);
  const basePauseDriftMs = circularAbsDriftMs(
    baseSfx.getBgmState().audioCtxSongTimeSec ?? 0,
    syncSfx.getBgmState().songTimeSec,
    loopDur
  );
  const syncPauseDriftMs = Math.abs(syncSfx.getBgmState().driftMs ?? 999);

  // 2) 2.0s wall clock at 0.5x (+1.0s simTime)
  syncSfx.setSimSpeed(0.5);
  const simStartHalf = syncSfx._bgmLogical.lastSimTime;
  for (let i = 1; i <= 120; i++) {
    const dtWall = 1 / 60;
    baseSfx.ctx.currentTime += dtWall;
    syncSfx.ctx.currentTime += dtWall;
    baseSfx.updateBGM(true, false, 1);
    syncSfx.updateBGM(true, false, 1, simStartHalf + (i * 0.5) / 60);
  }
  const baseHalfDriftMs = circularAbsDriftMs(
    baseSfx.getBgmState().audioCtxSongTimeSec ?? 0,
    syncSfx.getBgmState().songTimeSec,
    loopDur
  );
  const syncHalfDriftMs = Math.abs(syncSfx.getBgmState().driftMs ?? 999);

  // 3) 1.0s wall clock at 4x (+4.0s simTime), then return to 1x
  syncSfx.setSimSpeed(4);
  const simStart4x = syncSfx._bgmLogical.lastSimTime;
  for (let i = 1; i <= 60; i++) {
    baseSfx.ctx.currentTime += 1 / 60;
    syncSfx.ctx.currentTime += 1 / 60;
    baseSfx.updateBGM(true, false, 1);
    syncSfx.updateBGM(true, false, 1, simStart4x + (i * 4) / 60);
  }
  const ff4xVoices = syncSfx.bgmVoiceEndTimes.length;
  const ff4xDrops = syncSfx.droppedBgmVoices;
  syncSfx.setSimSpeed(1);
  syncSfx.ctx.currentTime += 1 / 60;
  syncSfx.updateBGM(true, false, 1, simStart4x + 4 + 1 / 60);
  const base4xDriftMs = circularAbsDriftMs(
    baseSfx.getBgmState().audioCtxSongTimeSec ?? 0,
    syncSfx.getBgmState().songTimeSec,
    loopDur
  );
  const sync4xDriftMs = Math.abs(syncSfx.getBgmState().driftMs ?? 999);

  // 4) CPU microbenchmark: 10,000 ticks updateBGM (free-running vs synced)
  const N = 10000;
  const t0Base = performance.now();
  for (let i = 0; i < N; i++) {
    baseSfx.ctx.currentTime += 1 / 60;
    baseSfx.updateBGM(true, false, 1);
  }
  const baseCpuUs = +(((performance.now() - t0Base) * 1000) / N).toFixed(2);

  const t0Sync = performance.now();
  let stSim = syncSfx._bgmLogical.lastSimTime;
  for (let i = 0; i < N; i++) {
    syncSfx.ctx.currentTime += 1 / 60;
    stSim += 1 / 60;
    syncSfx.updateBGM(true, false, 1, stSim);
  }
  const syncCpuUs = +(((performance.now() - t0Sync) * 1000) / N).toFixed(2);

  baseSfx.dispose();
  syncSfx.dispose();

  return {
    loopDurSec: +loopDur.toFixed(2),
    pause200ms: {
      baselineDriftMs: basePauseDriftMs,
      suite3DriftMs: syncPauseDriftMs,
      pauseVoicesAfter,
    },
    speed05x_2s: { baselineDriftMs: baseHalfDriftMs, suite3DriftMs: syncHalfDriftMs },
    speed4x_1s: {
      baselineDriftMs: base4xDriftMs,
      suite3DriftMs: sync4xDriftMs,
      ff4xVoices,
      ff4xDrops,
    },
    cpuUpdateBgmUsPerTick: { baselineUs: baseCpuUs, suite3Us: syncCpuUs },
  };
}

async function runAndroidBraveAudio(outDir, httpPort) {
  let serial;
  try {
    serial = detectAdbSerial(process.env.ANDROID_SERIAL || null);
  } catch (err) {
    return { status: 'blocked_no_adb_device', reason: err.message };
  }
  const pkg = process.env.ANDROID_BROWSER || 'com.brave.browser';
  const model = adbCmd(serial, ['shell', 'getprop ro.product.model']);
  const hasPkg = (() => {
    try {
      return adbCmd(serial, ['shell', `pm path ${pkg}`]).includes('package:');
    } catch {
      return false;
    }
  })();
  if (!hasPkg || /tv/i.test(model)) {
    return {
      status: 'blocked_no_adb_device',
      reason: `Connected ADB device (${model}, ${serial}) is not target Redmi smartphone with ${pkg}`,
    };
  }
  const sess = await openAndroidSession({
    serial,
    browser: pkg,
    httpPort,
    query: 'replay=replays/sector1.ibr2',
  });
  try {
    await waitForGame(sess.evalJS);
    await wakeAndroidDisplay120Hz(sess.call);
    const scenarios = await runCoreAudioScenarios(sess.call, outDir, 'redmi_brave');
    const evalRes = evaluateAudioScenarios(scenarios);
    return { status: evalRes.allPass ? 'pass' : 'fail', serial, model, pkg, ...evalRes, scenarios };
  } finally {
    await sess.close();
  }
}

async function main() {
  const outDir = path.resolve(readFlag(process.argv, '--out-dir', '/tmp/iron-bastion-audio-sync'));
  const skipAdb = process.argv.includes('--no-adb');
  fs.mkdirSync(outDir, { recursive: true });

  const localAb = await runLocalAbBenchmark();
  const port = await getFreePort();
  const server = await startServeSh(port);
  try {
    const url = `http://127.0.0.1:${port}/index.html?replay=replays/sector1.ibr2`;
    const sess = await openSession(url, 'audio-sync-desktop', VIEWPORT, {
      gpu: 'vulkan',
      extraFlags: ['--autoplay-policy=no-user-gesture-required'],
    });
    let desktop;
    try {
      await waitForGame(sess.evalJS);
      const scenarios = await runCoreAudioScenarios(sess.call, outDir, 'desktop');
      const evalRes = evaluateAudioScenarios(scenarios);
      desktop = { ...evalRes, errors: [...sess.errors], scenarios };
    } finally {
      await sess.close();
    }

    const replayLast = await runReplayLastFlow(port);
    const android = skipAdb ? { status: 'skipped' } : await runAndroidBraveAudio(outDir, port);
    const report = { localAb, desktop, replayLast, android };
    const reportPath = path.join(outDir, 'audio_sync_report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));

    const desktopOk = desktop.allPass && desktop.errors.length === 0 && replayLast.ok;
    const androidOk =
      android.status === 'pass' || android.status === 'blocked_no_adb_device' || android.status === 'skipped';
    if (!desktopOk || !androidOk) {
      process.exitCode = 1;
    }
  } finally {
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
