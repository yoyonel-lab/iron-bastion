/**
 * Official `--e2e-demo` video + WebP plate capture helper for Stage Warm-Up (Phase 3).
 *
 * Covers both Desktop Vulkan (`1920x1080`, `createCdpVideoRecorder`, zero blocking screenshots
 * mid-recording) and Android ADB (`openAndroidSession` + `startAndroidScreenrecord`, exact
 * device-state idempotency, plates extracted from pulled MP4).
 *
 * Drives all Phase 3 entry points:
 *   1. Title + Attract S1 -> `01-title-attract-ready.webp`
 *   2. Campaign S1 -> S2 Warp -> S2 -> S3 Warp -> S3 -> `04-campaign-warp-s1-s2.webp`, `05-campaign-warp-s2-s3.webp`
 *   3. Direct `retrySector()` S3 -> asserts `already_ready` (`holdMs === 0`)
 *   4. Cold `#level3` direct jump (throttled) -> `02-staging-hold-banner-s3.webp`, `03-s3-frame1-settled.webp`
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getFreePort,
  openSession,
  waitForGame,
  waitFrames,
  waitProcessExit,
  waitServerReady,
  waitUntil,
} from './cdp.mjs';
import { MUTE_HAPTICS_JS, openAndroidSession } from './adb_cdp.mjs';
import { createCdpVideoRecorder, probeVideoMetadata, startAndroidScreenrecord } from './screencast.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DESKTOP_VIEWPORT = Object.freeze({ width: 1920, height: 1080, mobile: false, touch: false });
const SETTINGS_STORAGE_KEY = 'iron_bastion_v6_settings';
const SERVE_CACHE_COLD = 'no-store, no-cache, must-revalidate';
const MAX_FROZEN_RATIO = 0.1;
const THROTTLE_COLD_S3 = Object.freeze({
  offline: false,
  latency: 60,
  downloadThroughput: 220000,
  uploadThroughput: 220000,
});
const THROTTLE_CLEAR = Object.freeze({
  offline: false,
  latency: 0,
  downloadThroughput: -1,
  uploadThroughput: -1,
});

function sleepMs(ms) {
  // sleep-allow: bench-window
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeEvalAsync(sess) {
  return async (expression) => {
    const res = await sess.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) {
      throw new Error(
        `Warm-up E2E evalJS error: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`
      );
    }
    return res?.result?.value;
  };
}

function buildPresetStorageScript(preset) {
  return `(() => {
    try {
      const k = ${JSON.stringify(SETTINGS_STORAGE_KEY)};
      const prev = JSON.parse(localStorage.getItem(k) || '{}') || {};
      prev.preset = ${JSON.stringify(preset)};
      localStorage.setItem(k, JSON.stringify(prev));
    } catch {}
  })()`;
}

async function startColdServer(port) {
  const proc = spawn('bash', [path.join(REPO_ROOT, 'scripts/serve.sh'), '127.0.0.1', String(port), REPO_ROOT], {
    cwd: REPO_ROOT,
    env: { ...process.env, SERVE_CACHE_CONTROL: SERVE_CACHE_COLD },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitServerReady({
      proc,
      readyPattern: /^READY\s+http:\/\//m,
      label: `serve.sh:${port}`,
      timeoutMs: 10000,
    });
    // Drain stdout/stderr continuously so Python SimpleHTTPRequestHandler never deadlocks on 64 KB pipe buffer.
    proc.stdout?.resume();
    proc.stderr?.resume();
    return proc;
  } catch (err) {
    try {
      proc.kill();
    } catch {}
    await waitProcessExit(proc, { timeoutMs: 1000, forceSignal: 'SIGKILL' });
    throw err;
  }
}

async function stopServer(proc) {
  if (!proc) return;
  try {
    proc.kill('SIGTERM');
  } catch {}
  await waitProcessExit(proc, { timeoutMs: 2000, forceSignal: 'SIGKILL' });
}

function convertImageToWebp(srcPath, outWebp) {
  fs.mkdirSync(path.dirname(outWebp), { recursive: true });
  execFileSync('cwebp', ['-quiet', '-q', '82', '-m', '5', srcPath, '-o', outWebp], { timeout: 25000 });
  return outWebp;
}

function extractVideoFrameWebp(videoPath, offsetSec, outWebp) {
  fs.mkdirSync(path.dirname(outWebp), { recursive: true });
  const ts = Math.max(0, Number(offsetSec) || 0).toFixed(3);
  const tmpPng = path.join(os.tmpdir(), `ib-warmup-vid-${process.pid}-${Date.now()}.png`);
  try {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', ts, '-i', videoPath, '-frames:v', '1', tmpPng], {
      timeout: 25000,
    });
    convertImageToWebp(tmpPng, outWebp);
  } finally {
    try {
      fs.rmSync(tmpPng, { force: true });
    } catch {}
  }
  return outWebp;
}

function createPlateCollector({ isAdb, recorder, outDir, getRecStartMs }) {
  const plates = {};
  const marks = [];

  async function capture(fileName) {
    const outWebp = path.join(outDir, fileName);
    if (isAdb) {
      const offsetSec = Math.max(0, (Date.now() - getRecStartMs()) / 1000);
      marks.push({ fileName, offsetSec: +offsetSec.toFixed(3), outWebp });
      console.log('[WARMUP-E2E] Marked mobile plate:', fileName, `@${offsetSec.toFixed(2)}s`);
      return;
    }
    const tmpJpg = path.join(os.tmpdir(), `ib-warmup-plate-${process.pid}-${Date.now()}.jpg`);
    try {
      await recorder.copyLatestFrame(tmpJpg);
      convertImageToWebp(tmpJpg, outWebp);
      plates[fileName] = outWebp;
      console.log('[WARMUP-E2E] Saved desktop plate:', fileName);
    } finally {
      try {
        fs.rmSync(tmpJpg, { force: true });
      } catch {}
    }
  }

  function finalizeFromVideo(videoPath, durationSec) {
    const clampedPlates = [];
    if (!isAdb) return { plates, clampedPlates };
    const maxTs = Math.max(0, (Number(durationSec) || 0) - 0.05);
    for (const m of marks) {
      if (m.offsetSec > maxTs) clampedPlates.push(`${m.fileName}@${m.offsetSec.toFixed(2)}s>${maxTs.toFixed(2)}s`);
      const ts = Math.min(m.offsetSec, maxTs);
      extractVideoFrameWebp(videoPath, ts, m.outWebp);
      plates[m.fileName] = m.outWebp;
      console.log('[WARMUP-E2E] Extracted mobile plate:', m.fileName, `@${ts.toFixed(2)}s`);
    }
    return { plates, clampedPlates };
  }

  return { capture, finalizeFromVideo, plates };
}

function parseFreezeDurations(stderrText) {
  const durations = [];
  const re = /freeze_duration:\s*([0-9]+(?:\.[0-9]+)?)/g;
  let match;
  while ((match = re.exec(stderrText)) !== null) {
    const val = Number(match[1]);
    if (Number.isFinite(val) && val > 0) durations.push(val);
  }
  return durations;
}

function countProbeFrames(videoPath) {
  const res = spawnSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=size', '-of', 'csv=p=0', videoPath],
    { encoding: 'utf8', timeout: 25000 }
  );
  if (res.status !== 0 || !res.stdout) return { frameCount: null, uniquePktRatio: null };
  const sizes = res.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!sizes.length) return { frameCount: 0, uniquePktRatio: 0 };
  const unique = new Set(sizes).size;
  return { frameCount: sizes.length, uniquePktRatio: +(unique / sizes.length).toFixed(4) };
}

/**
 * Audits an MP4 recording with `ffprobe` metadata + `ffmpeg freezedetect` + packet-size diversity.
 * @param {string} videoPath Absolute path to the MP4 file.
 * @param {number | null} [fallbackFrameCount] Optional frame count from recorder.
 */
export function auditVideoQuality(videoPath, fallbackFrameCount = null) {
  const meta = probeVideoMetadata(videoPath);
  if (!meta.ok) {
    return {
      ok: false,
      path: videoPath,
      width: meta.width || 0,
      height: meta.height || 0,
      durationSec: meta.durationSec || 0,
      fps: meta.fps || 0,
      frameCount: meta.nbFrames || fallbackFrameCount || 0,
      frozenDurationSec: 0,
      frozenRatio: 1,
      freezeEvents: 0,
      maxFreezeSec: 0,
      error: meta.error || 'invalid_video',
    };
  }
  const freezeRes = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-i', videoPath, '-vf', 'freezedetect=n=0.002:d=0.4', '-f', 'null', '-'],
    { encoding: 'utf8', timeout: 60000 }
  );
  const freezeOk = freezeRes.status === 0 && !freezeRes.error;
  const durations = freezeOk ? parseFreezeDurations(freezeRes.stderr || '') : [];
  const frozenDurationSec = +durations.reduce((acc, d) => acc + d, 0).toFixed(3);
  const maxFreezeSec = durations.length ? +Math.max(...durations).toFixed(3) : 0;
  const frozenRatio = meta.durationSec > 0 ? +(frozenDurationSec / meta.durationSec).toFixed(4) : 1;
  const pktInfo = countProbeFrames(videoPath);
  const frameCount = meta.nbFrames || pktInfo.frameCount || fallbackFrameCount || 0;
  const effectiveFps =
    fallbackFrameCount && meta.durationSec > 0
      ? +(fallbackFrameCount / meta.durationSec).toFixed(2)
      : +(meta.fps * (pktInfo.uniquePktRatio || 0)).toFixed(2);
  const fpsOk = meta.fps >= 24 && effectiveFps >= 24 && pktInfo.uniquePktRatio >= 0.5;
  const freezeCapOk = maxFreezeSec <= 1.2 && frozenRatio < MAX_FROZEN_RATIO;
  return {
    ok: meta.ok && freezeOk && fpsOk && freezeCapOk,
    path: videoPath,
    width: meta.width,
    height: meta.height,
    durationSec: meta.durationSec,
    fps: meta.fps,
    effectiveFps,
    frameCount,
    uniquePktRatio: pktInfo.uniquePktRatio,
    frozenDurationSec,
    frozenRatio,
    freezeEvents: durations.length,
    maxFreezeSec,
    ...(freezeOk ? {} : { error: 'freezedetect_failed' }),
  };
}

async function setPlayerInvuln(evalAsync) {
  await evalAsync(`(() => {
    const st = window.__IRON_BASTION__?.state;
    if (!st) return;
    st.invulnTimer = 1e9;
    st.shield = 100;
    st.ended = false;
  })()`);
}

async function openDemoSession({ isAdb, serial, browser, port, initialUrl }) {
  if (isAdb) {
    return openAndroidSession({
      serial,
      browser,
      httpPort: port,
      urlPath: '/index.html?warmupProbe=1&debug=1',
      wakeDisplay: true,
    });
  }
  return openSession(initialUrl, 'WARMUP_E2E_DESKTOP', DESKTOP_VIEWPORT, {
    gpu: 'vulkan',
    fullscreen: true,
    extraFlags: ['--autoplay-policy=no-user-gesture-required'],
  });
}

async function configurePageAndReload(sess, evalAsync, { url, preset, isAdb }) {
  await sess.call('Page.enable').catch(() => {});
  await sess.call('Network.enable');
  await sess
    .call('Network.setBlockedURLs', { urls: ['*fonts.googleapis.com*', '*fonts.gstatic.com*'] })
    .catch(() => {});
  await sess.call('Network.setCacheDisabled', { cacheDisabled: true });
  await evalAsync(buildPresetStorageScript(preset));
  if (isAdb) await evalAsync(MUTE_HAPTICS_JS).catch(() => {});
  await navigateClean(sess, evalAsync, url, 'e2e-initial');
  if (isAdb) await evalAsync(MUTE_HAPTICS_JS).catch(() => {});
  await waitUntil(sess.evalJS, 'Boolean(document.getElementById("start-screen")?.classList.contains("active"))', {
    timeoutMs: 15000,
    label: 'start-screen active',
  });
}

async function navigateClean(sess, evalAsync, url, label) {
  await evalAsync(`(() => {
    window.__WARMUP_OLD_PAGE__ = true;
    const g = window.__IRON_BASTION__;
    try { g?.renderer?.forceContextLoss?.(); } catch {}
    try { g?.renderer?.dispose?.(); } catch {}
  })()`).catch(() => {});
  await sess.call('Page.navigate', { url: 'about:blank' });
  await waitUntil(sess.evalJS, 'location.href === "about:blank"', {
    timeoutMs: 10000,
    label: `${label}-blank`,
  });
  await sess.call('Page.navigate', { url });
  await waitUntil(sess.evalJS, '!window.__WARMUP_OLD_PAGE__ && Boolean(window.__IRON_BASTION__?.renderer?.info)', {
    timeoutMs: 30000,
    label,
  });
  await waitForGame(sess.evalJS, 30000);
}

async function launchLevel(evalAsync, startLevel) {
  await evalAsync(`(() => {
    const g = window.__IRON_BASTION__;
    const btn = document.getElementById('btn-play');
    if (${startLevel} === 1 && btn) btn.click();
    else if (g?.startMission) g.startMission({ startLevel: ${startLevel} });
    else btn?.click();
  })()`);
}

async function triggerCampaignWarp(sess, evalAsync, fromLevel, plateCollector, plateName) {
  await evalAsync(`(() => {
    const g = window.__IRON_BASTION__;
    if (g?.state) {
      g.state.invulnTimer = 1e9;
      g.state.shield = 100;
      g.state.ended = false;
    }
    g?.enterPhase2Boss?.(${fromLevel});
    g?.fsm?.dispatch?.('BOSS_CORE_DESTROYED');
    g?.fsm?.dispatch?.('BOSS_SUNK_NEXT_STAGE');
  })()`);
  await waitUntil(sess.evalJS, 'Boolean(document.getElementById("sector-banner")?.classList.contains("active"))', {
    timeoutMs: 10000,
    label: `warp-banner-from-S${fromLevel}`,
  });
  // sleep-allow: bench-window
  await sleepMs(350);
  await plateCollector.capture(plateName);
  await waitUntil(sess.evalJS, 'window.__IRON_BASTION__?.getFsmState?.() === "CORRIDOR_PLAY"', {
    timeoutMs: 8000,
    label: `corridor-play-S${fromLevel + 1}`,
  });
  await setPlayerInvuln(evalAsync);
  // sleep-allow: bench-window
  await sleepMs(2500);
}

async function runCampaignSteps(sess, evalAsync, plateCollector) {
  // Step 4: Campaign S1 -> S2 Warp -> S2 Flight -> S3 Warp -> S3 Flight
  await launchLevel(evalAsync, 1);
  await waitUntil(sess.evalJS, 'window.__IRON_BASTION__?.getFsmState?.() !== "TITLE"', {
    timeoutMs: 15000,
    label: 'campaign S1 active',
  });
  await setPlayerInvuln(evalAsync);
  // sleep-allow: bench-window
  await sleepMs(2000);
  await triggerCampaignWarp(sess, evalAsync, 1, plateCollector, '04-campaign-warp-s1-s2.webp');
  await triggerCampaignWarp(sess, evalAsync, 2, plateCollector, '05-campaign-warp-s2-s3.webp');
}

async function runRetryS3Step(sess, evalAsync) {
  await evalAsync(`(() => {
    window.__WARMUP_TELEMETRY__?.reset?.({ keepReadiness: true });
    window.__IRON_BASTION__?.retrySector?.();
  })()`);
  await waitFrames(sess.call, 4);
  const retryStageHold = await evalAsync(
    'window.__WARMUP_TELEMETRY__?.getSnapshot?.()?.readiness?.stageHold ?? window.__IRON_BASTION__?.getWarmupTelemetry?.()?.readiness?.stageHold ?? null'
  );
  const retryOk =
    retryStageHold?.sector === 3 && retryStageHold?.reason === 'already_ready' && retryStageHold?.holdMs === 0;
  await setPlayerInvuln(evalAsync);
  // sleep-allow: bench-window
  await sleepMs(1500);
  return { retryStageHold, retryOk };
}

async function pollStagingBanner(evalAsync, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = await evalAsync(`(() => {
      const b = document.getElementById('sector-banner');
      const eyebrow = document.getElementById('sector-eyebrow')?.textContent || '';
      const countdown = document.getElementById('sector-countdown')?.textContent || '';
      const stageHold = window.__WARMUP_TELEMETRY__?.getSnapshot?.()?.readiness?.stageHold
        ?? window.__IRON_BASTION__?.getWarmupTelemetry?.()?.readiness?.stageHold
        ?? null;
      return {
        active: Boolean(b?.classList.contains('active')),
        eyebrow,
        countdown,
        stageHold,
      };
    })()`);
    if (info?.active && info.eyebrow.includes('WARP GATE') && info.countdown.includes('SYNCING')) {
      return info;
    }
    // sleep-allow: frame-yield
    await sleepMs(50);
  }
  return null;
}

async function runColdLevel3Jump(sess, evalAsync, { plateCollector, isAdb, preset }) {
  // Step 1: Title + Attract S1 on fresh page before S3 is ever loaded
  // sleep-allow: bench-window
  await sleepMs(2000);
  await plateCollector.capture('01-title-attract-ready.webp');

  // Step 2: Cold throttled direct jump into S3 (surfaces Screen 05 calibration banner > 300 ms)
  let bannerInfo;
  try {
    await sess.call('Network.setCacheDisabled', { cacheDisabled: true });
    await sess.call('Network.clearBrowserCache').catch(() => {});
    await sess.call('Network.emulateNetworkConditions', THROTTLE_COLD_S3);
    await launchLevel(evalAsync, 3);
    bannerInfo = await pollStagingBanner(evalAsync, 12000);
    if (bannerInfo) {
      // Allow Screen 05 CSS opacity fade-in (120 ms) + compositor screencast frame to settle.
      // sleep-allow: frame-yield
      await sleepMs(220);
      await plateCollector.capture('02-staging-hold-banner-s3.webp');
    }
  } catch (err) {
    await sess.call('Network.emulateNetworkConditions', THROTTLE_CLEAR).catch(() => {});
    throw err;
  }
  await sess.call('Network.emulateNetworkConditions', THROTTLE_CLEAR).catch(() => {});

  await waitUntil(
    sess.evalJS,
    '(() => { const sh = window.__WARMUP_TELEMETRY__?.getSnapshot?.()?.readiness?.stageHold; return sh && sh.active === false; })()',
    { timeoutMs: 15000, label: 'stageHold released' }
  );
  // Wait for STAGE_INTRO veil fade (0.55 s) to settle before frame-1 plate.
  // sleep-allow: bench-window
  await sleepMs(700);
  await plateCollector.capture('03-s3-frame1-settled.webp');
  await setPlayerInvuln(evalAsync);
  // sleep-allow: bench-window
  await sleepMs(2000);

  const stageHold = await evalAsync(
    'window.__WARMUP_TELEMETRY__?.getSnapshot?.()?.readiness?.stageHold ?? window.__IRON_BASTION__?.getWarmupTelemetry?.()?.readiness?.stageHold ?? null'
  );
  const maxAllowedHoldMs = isAdb || preset === 'MOBILE' ? 3600 : 2400;
  const coldOk = Boolean(
    bannerInfo &&
    stageHold?.reason === 'ready' &&
    Number.isFinite(stageHold?.holdMs) &&
    stageHold.holdMs >= 300 &&
    stageHold.holdMs < maxAllowedHoldMs
  );
  return { bannerInfo, stageHold, coldOk };
}

function buildFinalReport({ isAdb, preset, videoAudit, plates, assertions, errors }) {
  const allAssertionsOk = Object.values(assertions).every((a) => a.ok);
  const ok = Boolean(videoAudit.ok && allAssertionsOk && errors.length === 0);
  return {
    schemaVersion: '1.0.0',
    ok,
    mode: isAdb ? 'android-adb' : 'desktop-vulkan',
    preset,
    timestampUtc: new Date().toISOString(),
    video: videoAudit,
    plates,
    assertions,
    errors,
  };
}

async function startDemoRecorder({ isAdb, serial, sess, videoPath }) {
  if (isAdb) {
    const recStartMs = Date.now();
    const androidRec = startAndroidScreenrecord({ serial, outPath: videoPath, maxDurationSec: 65 });
    return { recorder: null, androidRec, recStartMs };
  }
  const recorder = createCdpVideoRecorder({ outPath: videoPath, width: 1920, height: 1080, quality: 84 });
  await recorder.attach(sess.ws, sess.call);
  return { recorder, androidRec: null, recStartMs: Date.now() };
}

async function cleanupDemoResources({ sess, srv, recorder, androidRec, stopped }) {
  if (sess) await sess.call('Network.emulateNetworkConditions', THROTTLE_CLEAR).catch(() => {});
  if (recorder && !stopped) await recorder.dispose().catch(() => {});
  if (androidRec && !stopped) await androidRec.stop().catch(() => {});
  if (sess) await sess.close().catch(() => {});
  if (srv) await stopServer(srv).catch(() => {});
}

/**
 * Runs the full Phase 3 warm-up E2E video + WebP plate capture demo.
 * @param {{ isAdb?: boolean, serial?: string | null, browser?: string, outDir: string, preset?: string }} opts
 * @returns {Promise<Record<string, any>>}
 */
export async function runWarmupE2eDemo({
  isAdb = false,
  serial = null,
  browser = 'com.brave.browser',
  outDir,
  preset = isAdb ? 'MOBILE' : 'HIGH',
}) {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}/index.html?warmupProbe=1&debug=1`;
  const videoPath = path.join(outDir, isAdb ? 'warmup_e2e_mobile_adb.mp4' : 'warmup_e2e_desktop.mp4');
  const errors = [];
  const state = { srv: null, sess: null, recorder: null, androidRec: null, stopped: false };
  const assertions = {
    retryS3: { ok: false, detail: null },
    coldLevel3: { ok: false, detail: null },
  };
  let cleaningSignal = false;
  const onSignal = (sig) => {
    if (cleaningSignal) return;
    cleaningSignal = true;
    cleanupDemoResources(state).finally(() => process.exit(sig === 'SIGINT' ? 130 : 143));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    state.srv = await startColdServer(port);
    state.sess = await openDemoSession({ isAdb, serial, browser, port, initialUrl: baseUrl });
    const evalAsync = makeEvalAsync(state.sess);
    await configurePageAndReload(state.sess, evalAsync, { url: baseUrl, preset, isAdb });

    const rec = await startDemoRecorder({ isAdb, serial, sess: state.sess, videoPath });
    state.recorder = rec.recorder;
    state.androidRec = rec.androidRec;
    const plateCollector = createPlateCollector({
      isAdb,
      recorder: rec.recorder,
      outDir,
      getRecStartMs: () => rec.recStartMs,
    });

    const { bannerInfo, stageHold, coldOk } = await runColdLevel3Jump(state.sess, evalAsync, {
      plateCollector,
      isAdb,
      preset,
    });
    assertions.coldLevel3 = { ok: coldOk, detail: { bannerSeen: Boolean(bannerInfo), bannerInfo, stageHold } };
    if (!coldOk) {
      errors.push(
        `coldLevel3 assertion failed: banner=${Boolean(bannerInfo)} stageHold=${JSON.stringify(stageHold)}`
      );
    }

    const { retryStageHold, retryOk } = await runRetryS3Step(state.sess, evalAsync);
    assertions.retryS3 = { ok: retryOk, detail: retryStageHold };
    if (!retryOk) errors.push(`retryS3 assertion failed: ${JSON.stringify(retryStageHold)}`);

    await runCampaignSteps(state.sess, evalAsync, plateCollector);

    const videoMeta = isAdb ? await state.androidRec.stop() : await state.recorder.finish();
    state.stopped = true;
    const videoAudit = auditVideoQuality(videoPath, videoMeta?.frameCount ?? null);
    if (!videoAudit.ok) {
      errors.push(
        `video quality audit failed: fps=${videoAudit.fps} effFps=${videoAudit.effectiveFps} frozenRatio=${videoAudit.frozenRatio} maxFreeze=${videoAudit.maxFreezeSec} err=${videoAudit.error || 'none'}`
      );
    }
    const { plates, clampedPlates } = plateCollector.finalizeFromVideo(videoPath, videoAudit.durationSec);
    if (clampedPlates.length > 0) {
      errors.push(`clamped mobile plates (${clampedPlates.join(', ')})`);
    }

    const report = buildFinalReport({ isAdb, preset, videoAudit, plates, assertions, errors });
    const reportPath = path.join(outDir, 'e2e_report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log('[WARMUP-E2E] Report written:', reportPath, 'ok=', report.ok);
    return report;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await cleanupDemoResources(state);
  }
}
