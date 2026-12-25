#!/usr/bin/env node
/**
 * Visual & Quantitative WebGL2 Probe for Ocean Cloud Shadows (`task probe:cloud-shadows` / `:adb`).
 * Captures deterministic S1/S2/S3 PNGs + real-time H.264 MP4 screencast on Desktop Vulkan or Android ADB
 * (`com.brave.browser` 120 Hz, haptics muted, exact pre/post rotation & localStorage idempotency).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  getFreePort,
  openSession,
  waitForGame,
  captureScreenshot,
  waitFrames,
  waitSimDelta,
  waitUntil,
  sleep,
} from './lib/cdp.mjs';
import { adbCmd, detectAdbSerial, openAndroidSession, startServeSh } from './lib/adb_cdp.mjs';
import { createCdpVideoRecorder, startAndroidScreenrecord } from './lib/screencast.mjs';

function parseArgs(argv) {
  const opts = {
    adb: false,
    serial: process.env.ANDROID_SERIAL || '',
    browser: process.env.ANDROID_BROWSER || 'com.brave.browser',
    preset: 'HIGH',
    tag: 'probe',
    outDir: process.env.OUT_DIR || '/tmp/iron-bastion-cloud-shadows',
    videoSec: 8,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--adb') opts.adb = true;
    else if (a === '--serial' && argv[i + 1]) opts.serial = argv[++i];
    else if (a === '--browser' && argv[i + 1]) opts.browser = argv[++i];
    else if (a === '--preset' && argv[i + 1]) opts.preset = argv[++i].toUpperCase();
    else if (a === '--tag' && argv[i + 1]) opts.tag = argv[++i];
    else if (a === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (a === '--video-sec' && argv[i + 1]) opts.videoSec = Math.max(3, Number(argv[++i]) || 8);
  }
  return opts;
}

function readSysSetting(serial, key) {
  try {
    const v = adbCmd(serial, ['shell', 'settings', 'get', 'system', key]).trim();
    return v === '' || v === 'null' ? null : v;
  } catch {
    return null;
  }
}

function snapshotRotation(serial) {
  let mode = null;
  let rot = null;
  try {
    const disp = adbCmd(serial, [
      'shell',
      'dumpsys window displays | grep -E "mUserRotation(Mode)?=" | head -n 4',
    ]);
    const m = disp.match(/mUserRotationMode=([A-Z0-9_]+)/);
    const r = disp.match(/mUserRotation=([A-Z0-9_]+)/);
    if (m) mode = m[1];
    const map = { ROTATION_0: '0', ROTATION_90: '1', ROTATION_180: '2', ROTATION_270: '3' };
    if (r) rot = map[r[1]] ?? r[1];
  } catch {}
  return {
    mode,
    rot,
    accel: readSysSetting(serial, 'accelerometer_rotation'),
    userRot: readSysSetting(serial, 'user_rotation'),
  };
}

function restoreRotationExact(serial, snap) {
  if (!snap) return;
  const wasLocked = snap.mode === 'USER_ROTATION_LOCKED' || (snap.mode == null && snap.accel === '0');
  const prev = snap.rot ?? snap.userRot ?? '0';
  try {
    adbCmd(serial, ['shell', 'wm', 'user-rotation', ...(wasLocked ? ['lock', String(prev)] : ['free'])]);
  } catch {}
}

const MUTE_HAPTICS_JS = `(() => {
  try { navigator.vibrate = () => false; } catch {}
  const g = window.__IRON_BASTION__;
  if (g?.settings) g.settings.haptics = false;
})()`;

async function measureOceanLumaStats(evalJS, call, outDir, prefix) {
  // Capture beauty frame and cloudDebug=2 mask on exact same frozen deterministic frame
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.setCloudDebug?.(0);
    g.renderCurrentFrame?.();
  })()`);
  await waitFrames(call, 2);
  const beautyPath = await captureScreenshot(call, outDir, `${prefix}_beauty.png`);

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.setCloudDebug?.(2);
    g.renderCurrentFrame?.();
  })()`);
  await waitFrames(call, 2);
  const maskPath = await captureScreenshot(call, outDir, `${prefix}_mask.png`);

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.setCloudDebug?.(0);
    g.renderCurrentFrame?.();
  })()`);

  // Quantitative sunlit vs cloud-shadowed ocean luminance stats via Python PIL/zlib or raw ffmpeg rgb24
  const stats = computeSunlitVsShadowLuma(beautyPath, maskPath);
  return { beautyPath, maskPath, ...stats };
}

function readRawRgb(pngPath, w = 320, h = 180) {
  return execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', pngPath, '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    { maxBuffer: w * h * 3 + 4096 }
  );
}

function classifyMaskPixel(mr, mg, mb) {
  if (mr > 180 && mg > 195 && mb > 195 && mb - mr < 25) return 1;
  if (mb - mr > 32 && mg > 85 && mb > 125 && mr < 120) return -1;
  return 0;
}

function computeSunlitVsShadowLuma(beautyPath, maskPath) {
  const w = 320;
  const h = 180;
  const b = readRawRgb(beautyPath, w, h);
  const m = readRawRgb(maskPath, w, h);
  let litSum = 0;
  let litN = 0;
  let shSum = 0;
  let shN = 0;
  for (let y = Math.floor(h * 0.35); y < Math.floor(h * 0.9); y++) {
    for (let x = Math.floor(w * 0.08); x < Math.floor(w * 0.92); x++) {
      const idx = (y * w + x) * 3;
      const cls = classifyMaskPixel(m[idx], m[idx + 1], m[idx + 2]);
      if (cls === 0) continue;
      const luma = 0.2126 * b[idx] + 0.7152 * b[idx + 1] + 0.0722 * b[idx + 2];
      if (cls > 0) {
        litSum += luma;
        litN++;
      } else {
        shSum += luma;
        shN++;
      }
    }
  }
  const litMean = litN > 0 ? +(litSum / litN).toFixed(1) : 0;
  const shMean = shN > 0 ? +(shSum / shN).toFixed(1) : 0;
  const dropPct = litMean > 0 ? +(((litMean - shMean) / litMean) * 100).toFixed(1) : 0;
  return { litMeanLuma: litMean, shadowMeanLuma: shMean, shadowDropPct: dropPct, litPx: litN, shadowPx: shN };
}

async function setupStage(evalJS, { preset, mode, steps, camOverride = null }) {
  return evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const btn = document.querySelector('.preset-btn[data-preset="${preset}"]');
    if (btn) btn.click();
    else {
      g.settings.preset = '${preset}';
      g.applySettings(true);
    }
    g.settings.haptics = false;
    g.togglePhotoMode?.(false);
    if ('${mode}' === 'S1_CORRIDOR') g.startMission({ startLevel: 1, jumpToBoss: false });
    else if ('${mode}' === 'S1_BOSS') g.enterPhase2Boss(1);
    else if ('${mode}' === 'S2_CANYON') g.enterLevel2();
    else if ('${mode}' === 'S3_AMAZON') g.enterLevel3();
    g.state.invulnTimer = 9999;
    for (let i = 0; i < ${steps}; i++) g.stepDeterministicFrame(1, false);
    g.stepDeterministicFrame(1, true);
    ${camOverride || ''}
    g.renderCurrentFrame?.();
    return {
      preset: g.settings.preset,
      resScale: g.settings.resScale,
      cloudStats: g.getCloudStats?.() ?? null,
    };
  })()`);
}

async function runDesktop(opts) {
  fs.mkdirSync(opts.outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  try {
    session = await openSession(
      `http://127.0.0.1:${port}/index.html?capture=1&noattract=1`,
      'CLOUD_SHADOW_PROBE',
      { width: 1280, height: 720, mobile: false, touch: false },
      { gpu: 'vulkan' }
    );
    await waitForGame(session.evalJS);
    await session.evalJS(MUTE_HAPTICS_JS);

    const results = { tag: opts.tag, preset: opts.preset, platform: 'desktop-vulkan', stages: {} };
    const cloudStats = await session.evalJS('window.__IRON_BASTION__.getCloudStats?.() ?? null');
    results.initialCloudStats = cloudStats;

    // 1. S1 Corridor Flight view + wide overview
    await setupStage(session.evalJS, { preset: opts.preset, mode: 'S1_CORRIDOR', steps: 95 });
    results.stages.s1_corridor = await measureOceanLumaStats(
      session.evalJS,
      session.call,
      opts.outDir,
      `${opts.tag}_s1_corridor`
    );

    // Elevated overview camera on S1 Corridor (exposes full drifting cloud shadow contrast on open sea)
    await setupStage(session.evalJS, {
      preset: opts.preset,
      mode: 'S1_CORRIDOR',
      steps: 95,
      camOverride: `g.togglePhotoMode(true); g.camera.position.set(0, 26, 28); g.orbitControls.target.set(0, 0, -58); g.orbitControls.update();`,
    });
    results.stages.s1_overview = await measureOceanLumaStats(
      session.evalJS,
      session.call,
      opts.outDir,
      `${opts.tag}_s1_overview`
    );

    // 2. S1 Boss (Iron Bastion solid shadow vs cloud shadow contrast)
    await setupStage(session.evalJS, { preset: opts.preset, mode: 'S1_BOSS', steps: 45 });
    results.stages.s1_boss = await measureOceanLumaStats(
      session.evalJS,
      session.call,
      opts.outDir,
      `${opts.tag}_s1_boss`
    );

    // 3. S2 Red Canyon
    await setupStage(session.evalJS, { preset: opts.preset, mode: 'S2_CANYON', steps: 95 });
    results.stages.s2_canyon = await measureOceanLumaStats(
      session.evalJS,
      session.call,
      opts.outDir,
      `${opts.tag}_s2_canyon`
    );

    // 4. S3 Amazon
    await setupStage(session.evalJS, { preset: opts.preset, mode: 'S3_AMAZON', steps: 95 });
    await waitFrames(session.call, 2);
    results.stages.s3_amazon = {
      beautyPath: await captureScreenshot(session.call, opts.outDir, `${opts.tag}_s3_amazon_beauty.png`),
    };

    // 4.5. Live UI Slider verification (F3 -> GRAPHICS -> ADVANCED -> #set-water-shadow-str)
    await session.evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F3', key: 'F3', bubbles: true }));`
    );
    await waitUntil(
      session.evalJS,
      "Boolean((document.getElementById('pause-screen')?.classList.contains('active') || document.getElementById('settings-drawer')?.classList.contains('open')) && document.getElementById('set-water-shadow-str'))",
      { label: 'F3 settings panel open', timeoutMs: 5000 }
    );
    const sliderCheck = await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      const inp = document.getElementById('set-water-shadow-str');
      const valEl = document.getElementById('val-water-shadow-str');
      if (!inp) return { ok: false, reason: 'missing #set-water-shadow-str' };
      const det = inp.closest('details');
      if (det) det.open = true;
      inp.closest('.p-row')?.scrollIntoView({ block: 'center', behavior: 'instant' });
      const initialVal = Number(inp.value);
      const initialTxt = valEl?.textContent?.trim();
      inp.value = '0.00';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const minVal = g.settings?.waterShadowStrength;
      const minTxt = valEl?.textContent?.trim();
      inp.value = '1.00';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const maxVal = g.settings?.waterShadowStrength;
      const maxTxt = valEl?.textContent?.trim();
      inp.value = String(initialVal);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        ok: initialVal === 0.6 && minVal === 0 && minTxt === '0%' && maxVal === 1 && maxTxt === '100%',
        initialVal,
        initialTxt,
        minVal,
        minTxt,
        maxVal,
        maxTxt,
        restoredVal: g.settings?.waterShadowStrength,
      };
    })()`);
    await waitFrames(session.call, 2);
    const uiSliderPath = await captureScreenshot(session.call, opts.outDir, `${opts.tag}_ui_slider.png`);
    await session.evalJS(
      `window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F3', key: 'F3', bubbles: true }));`
    );
    results.uiSlider = { ...sliderCheck, screenshotPath: uiSliderPath };

    // 5. Real-time Desktop MP4 screencast flying through S1 Corridor -> S1 Boss -> S2 Canyon
    const videoPath = path.join(opts.outDir, `${opts.tag}_desktop_cloud_shadows.mp4`);
    const rec = createCdpVideoRecorder({ outPath: videoPath, width: 1280, height: 720, quality: 84 });
    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.togglePhotoMode?.(false);
      g.setCloudDebug?.(0);
      g.startMission({ startLevel: 1, jumpToBoss: false });
      g.state.invulnTimer = 9999;
      g.startLoop?.();
    })()`);
    await rec.attach(session.ws, session.call);
    const clipTimeoutMs = Math.max(12000, opts.videoSec * 3000);
    await waitSimDelta(session.evalJS, opts.videoSec * 0.55, { timeoutMs: clipTimeoutMs });
    await session.evalJS(
      `(() => { const g = window.__IRON_BASTION__; g.enterLevel2(); g.state.invulnTimer = 9999; })()`
    );
    await waitSimDelta(session.evalJS, opts.videoSec * 0.45, { timeoutMs: clipTimeoutMs });
    results.video = await rec.finish();
    results.cloudStatsAfter = await session.evalJS('window.__IRON_BASTION__.getCloudStats?.() ?? null');
    results.errors = [...session.errors];

    fs.writeFileSync(path.join(opts.outDir, `${opts.tag}_report.json`), `${JSON.stringify(results, null, 2)}\n`);
    console.log(JSON.stringify(results, null, 2));
    if (results.errors.length > 0 || !results.video?.ok) process.exitCode = 1;
  } finally {
    if (session) await session.close();
    server.kill();
  }
}

async function runAndroid(opts) {
  fs.mkdirSync(opts.outDir, { recursive: true });
  const serial = detectAdbSerial(opts.serial);
  const rotSnap = snapshotRotation(serial);
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  let initialStorage = null;
  try {
    session = await openAndroidSession({
      serial,
      browser: opts.browser,
      httpPort: port,
      query: 'capture=1&noattract=1',
      wakeDisplay: true,
    });
    await session.call('Page.addScriptToEvaluateOnNewDocument', { source: MUTE_HAPTICS_JS });
    await waitForGame(session.evalJS);
    initialStorage = await session.evalJS('JSON.stringify(Object.entries(localStorage))');
    await session.evalJS(MUTE_HAPTICS_JS);

    const results = { tag: opts.tag, serial, browser: opts.browser, platform: 'android-adb', stages: {} };
    for (const preset of ['BALANCED', 'HIGH']) {
      const stageMeta = await setupStage(session.evalJS, { preset, mode: 'S1_CORRIDOR', steps: 95 });
      const stats = await measureOceanLumaStats(
        session.evalJS,
        session.call,
        opts.outDir,
        `${opts.tag}_mobile_${preset.toLowerCase()}_s1`
      );
      results.stages[`${preset.toLowerCase()}_s1_corridor`] = { ...stats, ...stageMeta };
    }

    const overviewMeta = await setupStage(session.evalJS, {
      preset: 'HIGH',
      mode: 'S1_CORRIDOR',
      steps: 95,
      camOverride: `g.togglePhotoMode(true); g.camera.position.set(0, 26, 28); g.orbitControls.target.set(0, 0, -58); g.orbitControls.update();`,
    });
    results.stages.high_s1_overview = {
      ...(await measureOceanLumaStats(
        session.evalJS,
        session.call,
        opts.outDir,
        `${opts.tag}_mobile_high_s1_overview`
      )),
      ...overviewMeta,
    };

    const s2Meta = await setupStage(session.evalJS, { preset: 'HIGH', mode: 'S2_CANYON', steps: 95 });
    results.stages.high_s2_canyon = {
      ...(await measureOceanLumaStats(session.evalJS, session.call, opts.outDir, `${opts.tag}_mobile_high_s2`)),
      ...s2Meta,
    };

    // Hardware Android screenrecord MP4 flying S1 Corridor (HIGH) -> S2 Canyon (HIGH)
    const videoPath = path.join(opts.outDir, `${opts.tag}_mobile_cloud_shadows.mp4`);
    const rec = startAndroidScreenrecord({ serial, outPath: videoPath, maxDurationSec: 25 });
    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      document.querySelector('.preset-btn[data-preset="HIGH"]')?.click();
      g.settings.haptics = false;
      g.togglePhotoMode?.(false);
      g.setCloudDebug?.(0);
      g.startMission({ startLevel: 1, jumpToBoss: false });
      g.state.invulnTimer = 9999;
      g.startLoop?.();
    })()`);
    await sleep(5000); // sleep-allow: bench-window (Android screenrecord S1 wall-clock clip)
    await session.evalJS(
      `(() => { const g = window.__IRON_BASTION__; g.enterLevel2(); g.state.invulnTimer = 9999; })()`
    );
    await sleep(3500); // sleep-allow: bench-window (Android screenrecord S2 wall-clock clip)
    results.video = await rec.stop();
    results.cloudStats = await session.evalJS('window.__IRON_BASTION__.getCloudStats?.() ?? null');
    results.errors = [...session.errors];

    fs.writeFileSync(
      path.join(opts.outDir, `${opts.tag}_mobile_report.json`),
      `${JSON.stringify(results, null, 2)}\n`
    );
    console.log(JSON.stringify(results, null, 2));
    if (results.errors.length > 0 || !results.video?.ok) process.exitCode = 1;
  } finally {
    if (session && initialStorage !== null) {
      await session
        .evalJS(
          `(() => { localStorage.clear(); for (const [k,v] of ${initialStorage}) localStorage.setItem(k,v); })()`
        )
        .catch(() => {});
    }
    if (session) await session.close();
    restoreRotationExact(serial, rotSnap);
    server.kill();
  }
}

const opts = parseArgs(process.argv.slice(2));
(opts.adb ? runAndroid(opts) : runDesktop(opts)).catch((err) => {
  console.error(err);
  process.exit(1);
});
