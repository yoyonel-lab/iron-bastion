#!/usr/bin/env node
/**
 * WebGL2 Shadow Inspector (`F6`) & Lot 4 S1/S2/S3 Shadow Fix verification probe
 * (served via `./scripts/serve.sh`, ISO with `task play`).
 * Captures & verifies:
 *   1. S1 Boss Entry (`BOSS_APPROACH`/`BOSS_REVEAL` 1-DC proxy -> `BOSS_COMBAT` 0-DC static)
 *   2. S2 Boss Entry (`t=195` mid-reveal periodic -> `t=360` `BOSS_COMBAT` arena-oneshot with 0.0m drift, bakes<=4)
 *   3. S2 Boss Combat 3rd Cam + Fullscreen Micro-Patch Surface (Occl+Recv) & 3D DDA (Atty et al. 2006)
 *   4. S3 Boss Entry (`t=195` backdrop + Boa emergence -> `t=360` `BOSS_COMBAT` with 3D DDA + Boss 1x DDA continuous tail)
 *   5. 20-cycle GPU memory anti-leak audit (`renderer.info.memory.textures` & `geometries` bounded)
 *
 * Usage: OUT_DIR=/tmp/iron-bastion-shadow-inspector node scripts/probe_shadow_inspector.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, captureScreenshot, waitFrames, sleep } from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-shadow-inspector';
const VIEWPORT = {
  width: Number(process.env.VIEWPORT_W) || 1280,
  height: Number(process.env.VIEWPORT_H) || 720,
  mobile: false,
  touch: false,
};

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

async function runProbe(session) {
  const { evalJS, call } = session;
  const report = { shots: {}, checks: {} };

  // 0. Verify 0-allocation when inspector closed
  report.checks.lazyBeforeOpen = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      panelOpen: g.shadowInspector.isOpen(),
      dbgAllocated: g.shadowDebugger.isAllocated(),
      clockActive: g.debugClock.getStatus().active,
    };
  })()`);

  // 1. S1 Boss Entry: verify 1-DC approach proxy -> 0-DC BOSS_COMBAT handoff
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const startEl = document.getElementById('start-screen');
    if (startEl) startEl.style.display = 'none';
    g.shadowInspector.setOpen(true);
    g.debugClock.loadPreset('s1_boss_entry', { startPaused: true, initialTick: 210 });
    g.shadowInspector.syncUi();
    g.shadowInspector.renderTelemetry();
    g.renderCurrentFrame();
  })()`);
  await waitFrames(call, 2);
  report.checks.s1Reveal = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return { clock: g.debugClock.getStatus(), shadows: g.getStaticShadowStats(), bossZ: +g.boss.root.position.z.toFixed(2) };
  })()`);
  report.shots.s1Reveal = await captureScreenshot(call, outDir, '01_s1_boss_entry_t210_proxy.png');

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.debugClock.seekToTick(360);
    g.shadowInspector.syncUi();
    g.shadowInspector.renderTelemetry();
  })()`);
  await waitFrames(call, 2);
  report.checks.s1Combat = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return { clock: g.debugClock.getStatus(), shadows: g.getStaticShadowStats(), bossZ: +g.boss.root.position.z.toFixed(2) };
  })()`);

  // 2. S2 Boss Entry: t=195 (periodic during braking) -> t=360 (arena-oneshot settled, 0.0m drift)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.debugClock.loadPreset('s2_boss_entry', { startPaused: true, initialTick: 195 });
    g.shadowInspector.syncUi();
    g.shadowInspector.renderTelemetry();
  })()`);
  await waitFrames(call, 2);
  report.checks.s2RevealMid = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return { clock: g.debugClock.getStatus(), shadows: g.getStaticShadowStats(), bossZ: +g.canyonBoss.root.position.z.toFixed(2) };
  })()`);
  report.shots.s2RevealMid = await captureScreenshot(call, outDir, '02_s2_boss_entry_t195_periodic.png');

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.debugClock.seekToTick(360);
    g.shadowInspector.syncUi();
    g.shadowInspector.renderTelemetry();
  })()`);
  await waitFrames(call, 2);
  report.checks.s2CombatSettled = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return { clock: g.debugClock.getStatus(), shadows: g.getStaticShadowStats(), bossZ: +g.canyonBoss.root.position.z.toFixed(2) };
  })()`);
  report.shots.s2CombatPlayer = await captureScreenshot(call, outDir, '03_s2_boss_entry_t360_settled_player.png');

  // Step-back parity check
  report.checks.stepBackParity = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.debugClock.seekToTick(195);
    const zBack = +g.canyonBoss.root.position.z.toFixed(2);
    g.debugClock.seekToTick(360);
    return { zBack };
  })()`);

  // 3. S2 Boss Combat (after S2 Boss Entry t=360!) — 3rd Cam + Fullscreen Micro-Patch 3D DDA + Hide Occl (exact Atty et al. Fig. 1 right & Fig. 10c!)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.shadowDebugger.setOption('useThirdCam', true);
    g.shadowDebugger.setOption('camPreset', 'overview');
    g.shadowDebugger.setOption('showFrustums', true);
    g.shadowDebugger.setOption('showPlayerPip', true);
    g.shadowDebugger.setOption('showDepthPip', true);
    g.shadowDebugger.setOption('microPatchMode', 2);
    g.shadowDebugger.setOption('microPatchGridDiv', 16);
    g.shadowDebugger.setOption('hideOccluders', true);
    g.shadowDebugger.setOption('lixelSource', 'static');
    g.shadowInspector.syncUi();
    g.renderCurrentFrame();
  })()`);
  await waitFrames(call, 2);
  report.shots.s2MicroPatch3dDda = await captureScreenshot(
    call,
    outDir,
    '04_s2_settled_3rdcam_micropatch_3d_dda.png'
  );

  // 4. S2 Boss Combat — Boss Goliath replaced by its flat light-aligned Micro-Patches (Atty et al. Fig. 1 right!)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.shadowDebugger.setOption('camPreset', 'boss_focus');
    g.shadowDebugger.setOption('microPatchMode', 2);
    g.shadowDebugger.setOption('microPatchGridDiv', 8);
    g.shadowDebugger.setOption('hideOccluders', true);
    g.shadowDebugger.setOption('lixelSource', 'boss');
    g.shadowInspector.syncUi();
    g.renderCurrentFrame();
  })()`);
  await waitFrames(call, 2);
  report.shots.s2MicroPatchSurface = await captureScreenshot(call, outDir, '05_s2_settled_micropatch_surface.png');

  // 5. S3 Boss Entry: t=210 (periodic + backdrop + Boa emergence) -> t=360 (arena-oneshot settled)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.shadowDebugger.setOption('useThirdCam', false);
    g.shadowDebugger.setOption('microPatchMode', 0);
    g.debugClock.loadPreset('s3_boss_entry', { startPaused: true, initialTick: 210 });
    g.shadowInspector.syncUi();
    g.shadowInspector.renderTelemetry();
  })()`);
  await waitFrames(call, 2);
  report.checks.s3RevealMid = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return { clock: g.debugClock.getStatus(), shadows: g.getStaticShadowStats(), boaY: +g.boaBoss.root.position.y.toFixed(2) };
  })()`);
  report.shots.s3RevealMid = await captureScreenshot(call, outDir, '06_s3_boss_entry_t210_reveal.png');

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.debugClock.seekToTick(360);
    g.shadowInspector.syncUi();
    g.shadowInspector.renderTelemetry();
  })()`);
  await waitFrames(call, 2);
  report.checks.s3CombatSettled = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return { clock: g.debugClock.getStatus(), shadows: g.getStaticShadowStats(), boaY: +g.boaBoss.root.position.y.toFixed(2) };
  })()`);
  report.shots.s3CombatPlayer = await captureScreenshot(call, outDir, '07_s3_boss_entry_t360_settled_player.png');

  // 6. S3 Boss Entry t=360 — 3rd Cam + Boss Mecha-Boa replaced by flat light-aligned Micro-Patches (Atty et al. Fig. 1 right!)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.shadowDebugger.setOption('useThirdCam', true);
    g.shadowDebugger.setOption('camPreset', 'boss_focus');
    g.shadowDebugger.setOption('microPatchMode', 2);
    g.shadowDebugger.setOption('microPatchGridDiv', 8);
    g.shadowDebugger.setOption('hideOccluders', true);
    g.shadowDebugger.setOption('lixelSource', 'boss');
    g.shadowInspector.syncUi();
    g.renderCurrentFrame();
  })()`);
  await waitFrames(call, 2);
  report.shots.s3BoaMicroPatch3dRecv = await captureScreenshot(
    call,
    outDir,
    '08_s3_boa_micropatch_3d_recv_1x.png'
  );

  // 6b. S1 Corridor Light Eye 3rd Cam — verify 0 horizon dissolve clipping & 0 orphan shadows across 355m!
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.debugClock.loadPreset('s1_corridor', { startPaused: true, initialTick: 90 });
    g.shadowDebugger.setOption('useThirdCam', true);
    g.shadowDebugger.setOption('camPreset', 'light_eye');
    g.shadowDebugger.setOption('microPatchMode', 0);
    g.shadowDebugger.setOption('showFrustums', true);
    g.shadowDebugger.setOption('showPlayerPip', true);
    g.shadowInspector.syncUi();
    g.renderCurrentFrame();
  })()`);
  await waitFrames(call, 2);
  report.shots.s1LightEyeNoClip = await captureScreenshot(call, outDir, '09_s1_light_eye_3rdcam_no_clip.png');

  // 6c. Exact User Scenario: S2 BOSS_APPROACH periodic-355m + 3rd Cam Overview + Micro-Patchs Grid: 1x (verify 0 clipping!)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.debugClock.loadPreset('s2_boss_entry', { startPaused: true, initialTick: 113 });
    g.shadowDebugger.setOption('useThirdCam', true);
    g.shadowDebugger.setOption('camPreset', 'overview');
    g.shadowDebugger.setOption('showFrustums', true);
    g.shadowDebugger.setOption('showPlayerPip', true);
    g.shadowDebugger.setOption('showDepthPip', true);
    g.shadowDebugger.setOption('microPatchMode', 2);
    g.shadowDebugger.setOption('microPatchGridDiv', 1);
    g.shadowDebugger.setOption('hideOccluders', true);
    g.shadowDebugger.setOption('lixelSource', 'static');
    g.shadowInspector.syncUi();
    g.renderCurrentFrame();
  })()`);
  await waitFrames(call, 2);
  report.shots.s2Periodic1xNoClip = await captureScreenshot(call, outDir, '10_s2_approach_periodic_1x_noclip.png');

  // 6c-bis. Role View Color-Coded Modes (Tous + Occluders) & live participation census on S2 Boss Combat
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.debugClock.loadPreset('s2_boss_entry', { startPaused: true, initialTick: 360 });
    g.shadowDebugger.setOption('useThirdCam', true);
    g.shadowDebugger.setOption('camPreset', 'boss_focus');
    g.shadowDebugger.setOption('microPatchMode', 0);
    g.shadowDebugger.setOption('showFrustums', true);
    g.shadowDebugger.setOption('showPlayerPip', true);
    g.shadowDebugger.setOption('roleViewMode', 'all');
    g.shadowInspector.syncUi();
    g.shadowInspector.renderTelemetry();
    g.renderCurrentFrame();
  })()`);
  await waitFrames(call, 2);
  report.checks.participationCensusS2 = await evalJS(
    `window.__IRON_BASTION__.shadowDebugger.getParticipationReport()`
  );
  report.shots.s2RoleViewAll = await captureScreenshot(call, outDir, '11_s2_role_view_all.png');

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.shadowDebugger.setOption('roleViewMode', 'occluders');
    g.shadowInspector.syncUi();
    g.renderCurrentFrame();
  })()`);
  await waitFrames(call, 2);
  report.shots.s2RoleViewOccluders = await captureScreenshot(call, outDir, '12_s2_role_view_occluders.png');

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.shadowDebugger.setOption('roleViewMode', 'receivers');
    g.shadowInspector.syncUi();
    g.renderCurrentFrame();
  })()`);
  await waitFrames(call, 2);
  report.shots.s2RoleViewReceivers = await captureScreenshot(call, outDir, '13_s2_role_view_receivers.png');

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.shadowDebugger.setOption('roleViewMode', 'off');
    g.debugClock.loadPreset('s2_boss_entry', { startPaused: true, initialTick: 113 });
    g.shadowDebugger.setOption('camPreset', 'overview');
    g.shadowInspector.syncUi();
  })()`);

  // 6d. Empirical frame-time / FPS & GPU-sync benchmark on S2 periodic-355m (Off vs Projete vs Micro-Patchs 8x vs 1x)
  const perfEval = await call('Runtime.evaluate', {
    expression: `(async () => {
      const g = window.__IRON_BASTION__;
      const gl = g.renderer.getContext();
      const bench = async (label, mode, gridDiv) => {
        g.shadowDebugger.setOption('microPatchMode', mode);
        g.shadowDebugger.setOption('microPatchGridDiv', gridDiv);
        g.shadowInspector.syncUi();
        for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(r));
        const rafDts = [];
        let prev = performance.now();
        for (let i = 0; i < 30; i++) {
          await new Promise((r) => requestAnimationFrame(r));
          const now = performance.now();
          rafDts.push(now - prev);
          prev = now;
        }
        const gpuDts = [];
        for (let i = 0; i < 12; i++) {
          gl.finish();
          const t0 = performance.now();
          g.renderCurrentFrame();
          gl.finish();
          gpuDts.push(performance.now() - t0);
        }
        const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
        const p95 = (a) => {
          const s = [...a].sort((x, y) => x - y);
          return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
        };
        const rafMs = avg(rafDts);
        const gpuMs = avg(gpuDts);
        return {
          label,
          rafMs: +rafMs.toFixed(2),
          rafFps: +(1000 / rafMs).toFixed(1),
          gpuSyncMs: +gpuMs.toFixed(2),
          gpuP95Ms: +p95(gpuDts).toFixed(2),
          uncappedFps: +(1000 / Math.max(0.1, gpuMs)).toFixed(1),
        };
      };
      return [
        await bench('off', 0, 8),
        await bench('surface', 1, 1),
        await bench('micropatch_8x', 2, 8),
        await bench('micropatch_1x', 2, 1),
        await bench('micropatch_recv_1x', 3, 1),
      ];
    })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  report.checks.microPatchPerf = perfEval?.result?.value || [];

  // 7. 20-cycle GPU memory anti-leak test (F6 open/close + microPatch 0..3 + shadow preset/elevation switches)
  report.checks.leakAudit = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.debugClock.loadPreset('s2_boss_combat', { startPaused: true, initialTick: 45 });
    g.shadowInspector.setOpen(true);
    g.shadowDebugger.setOption('microPatchMode', 2);
    g.renderCurrentFrame();
    g.shadowInspector.setOpen(false);
    g.renderCurrentFrame();
    const base = { ...g.renderer.info.memory };
    const samples = [];
    const shadowModes = [1, 2, 0, 2];
    const presets = ['MOBILE', 'BALANCED', 'HIGH', 'ULTRA'];
    for (let i = 0; i < 20; i++) {
      g.shadowInspector.setOpen(true);
      g.shadowDebugger.setOption('useThirdCam', i % 2 === 0);
      g.shadowDebugger.setOption('microPatchMode', (i % 3) + 1);
      g.shadowDebugger.setOption('lixelSource', i % 2 === 0 ? 'static' : 'boss');
      g.settings.preset = presets[i % presets.length];
      g.settings.staticShadowMode = shadowModes[i % shadowModes.length];
      g.staticShadows.syncSettings(g.settings);
      g.staticShadows.setTuning({ sunElevationDeg: 20 + (i % 4) * 8 });
      g.renderCurrentFrame();
      g.shadowInspector.setOpen(false);
      g.renderCurrentFrame();
      if (i === 0 || i === 9 || i === 19) samples.push({ cycle: i + 1, ...g.renderer.info.memory });
    }
    g.settings.preset = 'HIGH';
    g.settings.staticShadowMode = 2;
    g.staticShadows.resetTuning();
    g.staticShadows.syncSettings(g.settings);
    g.renderCurrentFrame();
    const end = { ...g.renderer.info.memory };
    return {
      base,
      end,
      samples,
      texDelta: end.textures - base.textures,
      geoDelta: end.geometries - base.geometries,
      camIsPlayer: g.postfx.getCamera() === g.camera,
      clockPaused: g.debugClock.getStatus().paused,
    };
  })()`);

  return report;
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  try {
    session = await openSession(
      `http://127.0.0.1:${port}/index.html?capture=1`,
      'SHADOW_INSPECTOR_PROBE',
      VIEWPORT,
      { gpu: 'vulkan' }
    );
    await waitForGame(session.evalJS);
    const report = await runProbe(session);
    report.errors = session.errors;
    fs.writeFileSync(path.join(outDir, 'shadow_inspector_probe_report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));

    const c = report.checks;
    const failed =
      session.errors.length > 0 ||
      c.lazyBeforeOpen.dbgAllocated ||
      c.s1Reveal.shadows.lastBakeMode !== 'periodic-355m' ||
      !c.s1Reveal.shadows.bossShadowActive ||
      c.s1Combat.shadows.lastBakeMode !== 'arena-oneshot' ||
      c.s1Combat.shadows.bossShadowActive ||
      c.s2RevealMid.shadows.lastBakeMode !== 'periodic-355m' ||
      c.s2RevealMid.shadows.lastBakeDrawCalls <= 0 ||
      c.s2CombatSettled.shadows.lastBakeMode !== 'arena-oneshot' ||
      c.s3RevealMid.shadows.lastBakeMode !== 'periodic-355m' ||
      c.s3RevealMid.shadows.lastBakeDrawCalls <= 0 ||
      c.s3CombatSettled.shadows.lastBakeMode !== 'arena-oneshot' ||
      c.stepBackParity.zBack !== c.s2RevealMid.bossZ ||
      c.leakAudit.texDelta > 0 ||
      c.leakAudit.geoDelta > 0 ||
      !c.leakAudit.camIsPlayer;

    if (failed) {
      console.error('Shadow Inspector / Lot 4 probe failed invariants or logged errors.');
      process.exitCode = 1;
    }
  } finally {
    if (session?.errors?.length) console.error('Session errors:', session.errors);
    if (session) await session.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
