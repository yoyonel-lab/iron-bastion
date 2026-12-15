#!/usr/bin/env node
/**
 * Formal WebGL2 Ambient Occlusion probe (served via `./scripts/serve.sh`, ISO with `task play`).
 * Verifies L1 ORMH maps, L2 baked vertex AO (`aAoOcc`), L3 instanced contact AO coordinates/opacities,
 * boot bake timing, and captures comparative PNGs (AO Off vs AO Full vs AO Debug Grayscale).
 *
 * Usage: OUT_DIR=/tmp/iron-bastion-ao-probe node scripts/probe_ao.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, captureScreenshot, waitFrames, sleep } from './lib/cdp.mjs';
import { detectAdbSerial, openAndroidSession, startServeSh as startLanServeSh } from './lib/adb_cdp.mjs';
import { createCdpVideoRecorder, startAndroidScreenrecord } from './lib/screencast.mjs';
import { GPU_AO_MIP_READPIXELS_EXPR } from './lib/gpu_ao_mip_probe.mjs';

const args = process.argv.slice(2);
const isAdb = args.includes('--adb');
const withVideo = isAdb || args.includes('--video');
const browserPkg = process.env.ANDROID_BROWSER || 'com.brave.browser';
const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-ao-probe';
const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };

async function startServeSh(port) {
  const proc = spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { stdio: 'ignore' });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return proc;
    } catch {
      // retry until server listens
    }
    await sleep(100);
  }
  proc.kill();
  throw new Error(`serve.sh failed to start on port ${port}`);
}

async function setAoMode(evalJS, mode, debug = false, intensity = 1.0) {
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.settings.aoMode = ${mode};
    g.settings.aoIntensity = ${intensity};
    g.applySettings(false);
    g.setAoDebug(${debug ? 'true' : 'false'});
    g.contactAo?.update?.({
      arwing: g.arwing,
      arenas: g.arenas,
      state: g.state,
      shadowsEnabled: Boolean(g.renderer?.shadowMap?.enabled),
    });
    g.postfx.render();
  })()`);
}

async function captureTriple(session, name) {
  const { evalJS, call } = session;
  const shots = {};
  await setAoMode(evalJS, 0, false, 1.0);
  await waitFrames(call, 2);
  shots.off = await captureScreenshot(call, outDir, `${name}_ao_off.png`);

  await setAoMode(evalJS, 2, false, 1.0);
  await waitFrames(call, 2);
  shots.full = await captureScreenshot(call, outDir, `${name}_ao_full.png`);

  await setAoMode(evalJS, 2, true, 1.0);
  await waitFrames(call, 2);
  shots.debug = await captureScreenshot(call, outDir, `${name}_ao_debug.png`);

  await setAoMode(evalJS, 2, false, 1.0);
  return shots;
}

async function runProbe(session) {
  const { evalJS, call } = session;
  const evalAsync = async (expression) =>
    (await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value;
  const report = { snapshots: {} };

  // 1. Arwing MK-IV close-up in full daylight (Photo Orbit showing G-Diffuser blade seams + wing roots + fuselage)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    for (let i = 0; i < 75; i++) g.stepDeterministicFrame(1, false);
    g.kin.shipPos.set(0, 3.0, 0);
    g.kin.shipPrevPos.set(0, 3.0, 0);
    g.stepDeterministicFrame(1, true);
    g.togglePhotoMode(true);
    g.camera.position.set(4.6, 5.2, 5.4);
    g.orbitControls.target.set(0, 3.0, 0.2);
    g.orbitControls.update();
    g.postfx.render();
  })()`);
  await waitFrames(call, 2);
  report.aoStatsBoot = await evalJS(`window.__IRON_BASTION__.getAoStats()`);
  report.snapshots.arwing_closeup = {
    shots: await captureTriple(session, '01_arwing_closeup'),
    drawCalls: await evalJS(`window.__IRON_BASTION__.getDrawCalls()`),
  };
  await evalJS(`window.__IRON_BASTION__.togglePhotoMode(false)`);

  // 2. S1 Corridor low flight (Arwing contact AO on water + Oil Rig + Sea Stacks + enemies)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    for (let i = 0; i < 95; i++) g.stepDeterministicFrame(1, false);
    g.kin.shipPos.set(0, 3.0, 0);
    g.kin.shipPrevPos.set(0, 3.0, 0);
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  report.snapshots.s1_corridor = {
    aoStats: await evalJS(`window.__IRON_BASTION__.getAoStats()`),
    drawCalls: await evalJS(`window.__IRON_BASTION__.getDrawCalls()`),
    shots: await captureTriple(session, '02_s1_corridor'),
  };

  // 3. S1 Boss Iron Bastion (carrier hull, bridge tower, pedestals, barbettes)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterPhase2Boss(1);
    g.state.invulnTimer = 9999;
    for (let i = 0; i < 35; i++) g.stepDeterministicFrame(1, false);
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  report.snapshots.boss1_bastion = {
    aoStats: await evalJS(`window.__IRON_BASTION__.getAoStats()`),
    drawCalls: await evalJS(`window.__IRON_BASTION__.getDrawCalls()`),
    shots: await captureTriple(session, '03_boss1_bastion'),
  };

  // 4. S2 Red Canyon + Canyon Bridge + Boss Goliath hover shadow
  await evalAsync(`(async () => {
    const g = window.__IRON_BASTION__;
    g.enterPhase2Boss(2);
    await g.whenBakedAoReady?.();
    g.state.invulnTimer = 9999;
    g.state.biomeMix = 1.0;
    g.state.jungleMix = 0.0;
    for (let i = 0; i < 40; i++) g.stepDeterministicFrame(1, false);
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  report.snapshots.boss2_goliath = {
    aoStats: await evalJS(`window.__IRON_BASTION__.getAoStats()`),
    drawCalls: await evalJS(`window.__IRON_BASTION__.getDrawCalls()`),
    shots: await captureTriple(session, '04_boss2_goliath'),
  };

  // 5. S3 Amazon Jungle Corridor + Boss Mecha-Boa articulated river shadow
  await evalAsync(`(async () => {
    const g = window.__IRON_BASTION__;
    g.enterLevel3();
    await g.whenBakedAoReady?.();
    g.state.invulnTimer = 9999;
    g.state.biomeMix = 0.0;
    g.state.jungleMix = 1.0;
    for (let i = 0; i < 70; i++) g.stepDeterministicFrame(1, false);
    g.kin.shipPos.set(0, 3.2, 0);
    g.kin.shipPrevPos.set(0, 3.2, 0);
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  report.snapshots.s3_jungle = {
    aoStats: await evalJS(`window.__IRON_BASTION__.getAoStats()`),
    drawCalls: await evalJS(`window.__IRON_BASTION__.getDrawCalls()`),
    shots: await captureTriple(session, '05_s3_jungle'),
  };

  await evalAsync(`(async () => {
    const g = window.__IRON_BASTION__;
    g.enterPhase2Boss(3);
    await g.whenBakedAoReady?.();
    g.state.invulnTimer = 9999;
    g.state.biomeMix = 0.0;
    g.state.jungleMix = 1.0;
    for (let i = 0; i < 45; i++) g.stepDeterministicFrame(1, false);
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  report.snapshots.boss3_boa = {
    aoStats: await evalJS(`window.__IRON_BASTION__.getAoStats()`),
    drawCalls: await evalJS(`window.__IRON_BASTION__.getDrawCalls()`),
    shots: await captureTriple(session, '06_boss3_boa'),
  };

  return report;
}

async function recordDesktopVideo(session) {
  const videoPath = path.join(outDir, 'ao_phase2_desktop.mp4');
  const rec = createCdpVideoRecorder({ outPath: videoPath, width: 1280, height: 720, quality: 84 });
  await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.togglePhotoMode?.(false);
    g.setAoDebug?.(false);
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    g.startLoop?.();
  })()`);
  await rec.attach(session.ws, session.call);
  await sleep(3000);
  await session.evalJS(
    `(() => { const g = window.__IRON_BASTION__; g.enterLevel2(); g.state.invulnTimer = 9999; })()`
  );
  await sleep(3000);
  await session.evalJS(
    `(() => { const g = window.__IRON_BASTION__; g.enterLevel3(); g.state.invulnTimer = 9999; })()`
  );
  await sleep(3000);
  return rec.finish();
}

async function runAndroidProbe() {
  const serial = detectAdbSerial(process.env.ANDROID_SERIAL || '');
  const port = await getFreePort();
  const server = await startLanServeSh(port);
  let session = null;
  try {
    session = await openAndroidSession({
      serial,
      browser: browserPkg,
      httpPort: port,
      query: 'capture=1&noattract=1',
      wakeDisplay: true,
    });
    await waitForGame(session.evalJS);
    const evalAsync = async (expression) =>
      (await session.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result
        ?.value;
    const report = { platform: 'android-adb', serial, browser: browserPkg, shots: {} };
    report.gpuMipBleed = await evalAsync(GPU_AO_MIP_READPIXELS_EXPR);
    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.settings.haptics = false;
      document.querySelector('.preset-btn[data-preset="MOBILE"]')?.click();
    })()`);
    for (const [lvl, name] of [
      [1, 'adb_s1_dist'],
      [2, 'adb_s2_dist'],
      [3, 'adb_s3_dist'],
    ]) {
      await evalAsync(`(async () => {
        const g = window.__IRON_BASTION__;
        if (${lvl} === 1) g.startMission({ startLevel: 1, jumpToBoss: false });
        else if (${lvl} === 2) g.enterLevel2();
        else g.enterLevel3();
        await g.whenBakedAoReady?.();
        g.state.invulnTimer = 9999;
        for (let i = 0; i < 65; i++) g.stepDeterministicFrame(1, false);
        g.stepDeterministicFrame(1, true);
      })()`);
      await waitFrames(session.call, 2);
      report.shots[name] = await captureScreenshot(session.call, outDir, `${name}.png`);
    }
    const videoPath = path.join(outDir, 'ao_phase2_mali_g610.mp4');
    const rec = startAndroidScreenrecord({ serial, outPath: videoPath, maxDurationSec: 20 });
    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.settings.haptics = false;
      g.startMission({ startLevel: 1, jumpToBoss: false });
      g.state.invulnTimer = 9999;
      g.startLoop?.();
    })()`);
    await sleep(3500);
    await session.evalJS(
      `(() => { const g = window.__IRON_BASTION__; g.enterLevel2(); g.state.invulnTimer = 9999; })()`
    );
    await sleep(3500);
    await session.evalJS(
      `(() => { const g = window.__IRON_BASTION__; g.enterLevel3(); g.state.invulnTimer = 9999; })()`
    );
    await sleep(3500);
    report.video = await rec.stop();
    report.aoStats = await session.evalJS('window.__IRON_BASTION__.getAoStats()');
    report.errors = [...session.errors];
    fs.writeFileSync(path.join(outDir, 'ao_probe_adb_report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (report.errors.length > 0 || !report.gpuMipBleed?.ok || !report.video?.ok) process.exitCode = 1;
  } finally {
    if (session) await session.close();
    server.kill();
  }
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  if (isAdb) {
    await runAndroidProbe();
    return;
  }
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  try {
    session = await openSession(`http://127.0.0.1:${port}/index.html?capture=1`, 'AO_PROBE', VIEWPORT, {
      gpu: 'vulkan',
    });
    await waitForGame(session.evalJS);
    const report = await runProbe(session);
    if (withVideo) report.video = await recordDesktopVideo(session);
    report.errors = session.errors;
    const reportPath = path.join(outDir, 'ao_probe_report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (session.errors.length > 0 || (withVideo && !report.video?.ok)) {
      console.error('WebGL2 AO probe detected runtime errors:', session.errors);
      process.exitCode = 1;
    }
  } finally {
    if (session) await session.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
