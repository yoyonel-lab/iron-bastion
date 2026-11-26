#!/usr/bin/env node
/**
 * Formal WebGL2 probe for Physically Based Planar Water Reflections (`task probe:water-reflections`).
 * Serves via `./scripts/serve.sh` (ISO with `task play`), captures deterministic PNGs across:
 * - S1 Ocean Off (mode 0) vs Planar Full (mode 2) + Raw Debug + 360-deg Photo Orbit
 * - S2 Red Canyon turbid river under Red Canyon Bridge + Cliffs
 * - S3 Guiana Amazon turbid dark river on plateau (y=14) + Lower Basin (y=0) Mecha-Boa
 * - MOBILE preset check: 0 planar RT VRAM, 0 planar DC, 0 waste
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, captureScreenshot, waitFrames, sleep } from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-water-refl-probe';
const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };

async function startServeSh(port) {
  const proc = spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { stdio: 'ignore' });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return proc;
    } catch {
      // retry
    }
    await sleep(100);
  }
  proc.kill();
  throw new Error(`serve.sh failed on port ${port}`);
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  const snapshots = {};
  try {
    session = await openSession(
      `http://127.0.0.1:${port}/index.html?capture=1&noattract=1`,
      'WATER_REFL_PROBE',
      VIEWPORT,
      { gpu: 'vulkan' }
    );
    await waitForGame(session.evalJS);
    const { evalJS, call } = session;

    // 1. S1 Ocean OFF (mode 0) vs Planar Full (mode 2)
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.settings.preset = 'HIGH';
      g.settings.waterReflectionMode = 0;
      g.applySettings(false);
      g.startMission({ startLevel: 1, jumpToBoss: false });
      g.state.invulnTimer = 9999;
      for (let i = 0; i < 82; i++) g.stepDeterministicFrame(1, false);
      g.kin.shipPos.set(0, 3.6, 0);
      g.kin.shipPrevPos.set(0, 3.6, 0);
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 2);
    snapshots.s1_off = await evalJS('window.__IRON_BASTION__.getWaterReflectionStats()');
    snapshots.s1_off.shot = await captureScreenshot(call, outDir, '01_s1_ocean_off.png');

    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      const btn = document.querySelector('.preset-btn[data-preset="MOBILE"]');
      if (btn) btn.click();
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 2);
    snapshots.mobile_off = await evalJS(`(() => ({
      ...window.__IRON_BASTION__.getWaterReflectionStats(),
      vram: window.__IRON_BASTION__.auditVram(),
    }))()`);

    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      const btn = document.querySelector('.preset-btn[data-preset="HIGH"]');
      if (btn) btn.click();
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 2);
    snapshots.s1_planar = await evalJS(`(() => ({
      ...window.__IRON_BASTION__.getWaterReflectionStats(),
      drawCalls: window.__IRON_BASTION__.getDrawCalls(),
    }))()`);
    snapshots.s1_planar.shot = await captureScreenshot(call, outDir, '02_s1_ocean_planar.png');

    // 2. Raw Planar Debug Buffer overlay on S1
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.setWaterReflDebug(true);
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 2);
    snapshots.s1_debug = await evalJS('window.__IRON_BASTION__.getWaterReflectionStats()');
    snapshots.s1_debug.shot = await captureScreenshot(call, outDir, '03_s1_debug_raw.png');
    await evalJS('window.__IRON_BASTION__.setWaterReflDebug(false)');

    // 3. S1 360-deg Photo Orbit side view (Arwing + Oil Rig reflection)
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.togglePhotoMode(true);
      g.camera.position.set(-13.5, 4.2, 6.5);
      g.orbitControls.target.set(2.0, 2.2, -16.0);
      g.orbitControls.update();
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 2);
    snapshots.s1_photo_orbit = await evalJS('window.__IRON_BASTION__.getWaterReflectionStats()');
    snapshots.s1_photo_orbit.shot = await captureScreenshot(call, outDir, '04_s1_photo_orbit.png');
    await evalJS('window.__IRON_BASTION__.togglePhotoMode(false)');

    // 4. S2 Red Canyon turbid river under Bridge + Cliffs
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.enterLevel2();
      g.state.invulnTimer = 9999;
      g.state.biomeMix = 1.0;
      g.state.jungleMix = 0.0;
      for (let i = 0; i < 65; i++) g.stepDeterministicFrame(1, false);
      g.kin.shipPos.set(0, 3.8, 0);
      g.kin.shipPrevPos.set(0, 3.8, 0);
      g.stepDeterministicFrame(1, true);
    })()`);
    await waitFrames(call, 2);
    snapshots.s2_canyon = await evalJS('window.__IRON_BASTION__.getWaterReflectionStats()');
    snapshots.s2_canyon.shot = await captureScreenshot(call, outDir, '05_s2_canyon_planar.png');

    // 5. S3 Guiana Amazon upper plateau (y=14)
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.enterLevel3();
      g.state.invulnTimer = 9999;
      g.state.biomeMix = 0.0;
      g.state.jungleMix = 1.0;
      for (let i = 0; i < 65; i++) g.stepDeterministicFrame(1, false);
      g.stepDeterministicFrame(1, true);
    })()`);
    await waitFrames(call, 2);
    snapshots.s3_plateau = await evalJS(`(() => ({
      plateauY: window.__IRON_BASTION__.state.plateauY,
      ...window.__IRON_BASTION__.getWaterReflectionStats(),
    }))()`);
    snapshots.s3_plateau.shot = await captureScreenshot(call, outDir, '06_s3_amazon_plateau.png');

    // 6. S3 Lower Basin (y=0) Boss Arena + Mecha-Boa
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.enterPhase2Boss(3);
      g.state.invulnTimer = 9999;
      g.state.biomeMix = 0.0;
      g.state.jungleMix = 1.0;
      for (let i = 0; i < 55; i++) g.stepDeterministicFrame(1, false);
      g.stepDeterministicFrame(1, true);
    })()`);
    await waitFrames(call, 2);
    snapshots.s3_boss = await evalJS(`(() => ({
      plateauY: window.__IRON_BASTION__.state.plateauY,
      boaVisible: window.__IRON_BASTION__.boaBoss.root.visible,
      ...window.__IRON_BASTION__.getWaterReflectionStats(),
    }))()`);
    snapshots.s3_boss.shot = await captureScreenshot(call, outDir, '07_s3_boss_boa.png');

    // 7. S1 Contact-Hardening A/B: Arwing low (y=1.9m) vs high (y=7.4m) clear open-water view
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.startMission({ startLevel: 1, jumpToBoss: false });
      g.state.invulnTimer = 9999;
      for (let i = 0; i < 45; i++) g.stepDeterministicFrame(1, false);
      g.kin.shipPos.set(0, 1.9, 0);
      g.kin.shipPrevPos.set(0, 1.9, 0);
      g.stepDeterministicFrame(1, true);
      g.togglePhotoMode(true);
      g.camera.position.set(11.5, 4.4, 11.0);
      g.orbitControls.target.set(0.0, 0.2, -1.0);
      g.orbitControls.update();
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 2);
    snapshots.s1_arwing_low = await evalJS('window.__IRON_BASTION__.getWaterReflectionStats()');
    snapshots.s1_arwing_low.shot = await captureScreenshot(call, outDir, '08_s1_arwing_low_contact.png');

    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.togglePhotoMode(false);
      g.kin.shipPos.set(0, 6.6, 0);
      g.kin.shipPrevPos.set(0, 6.6, 0);
      g.stepDeterministicFrame(1, true);
      g.togglePhotoMode(true);
      g.camera.position.set(18.0, 7.6, 17.5);
      g.orbitControls.target.set(0.0, 2.6, -1.5);
      g.orbitControls.update();
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 2);
    snapshots.s1_arwing_high = await evalJS('window.__IRON_BASTION__.getWaterReflectionStats()');
    snapshots.s1_arwing_high.shot = await captureScreenshot(call, outDir, '09_s1_arwing_high_attenuated.png');
    await evalJS('window.__IRON_BASTION__.togglePhotoMode(false)');

    // 8. S2 Red Canyon Bridge Pier & Cliff waterline closeup
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.enterLevel2();
      g.state.invulnTimer = 9999;
      g.state.biomeMix = 1.0;
      g.state.jungleMix = 0.0;
      for (let i = 0; i < 65; i++) g.stepDeterministicFrame(1, false);
      g.stepDeterministicFrame(1, true);
      g.togglePhotoMode(true);
      g.camera.position.set(-2.5, 3.8, -8.0);
      g.orbitControls.target.set(16.0, 1.6, -34.0);
      g.orbitControls.update();
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 2);
    snapshots.s2_pier_closeup = await evalJS('window.__IRON_BASTION__.getWaterReflectionStats()');
    snapshots.s2_pier_closeup.shot = await captureScreenshot(call, outDir, '10_s2_canyon_pier_closeup.png');
    await evalJS('window.__IRON_BASTION__.togglePhotoMode(false)');

    // 9. S3 Amazon wet-shore bank & arch pier closeup (y=14 plateau)
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.enterLevel3();
      g.state.invulnTimer = 9999;
      g.state.biomeMix = 0.0;
      g.state.jungleMix = 1.0;
      for (let i = 0; i < 65; i++) g.stepDeterministicFrame(1, false);
      g.stepDeterministicFrame(1, true);
      g.togglePhotoMode(true);
      g.camera.position.set(-5.0, 16.8, 3.5);
      g.orbitControls.target.set(14.5, 14.5, -24.0);
      g.orbitControls.update();
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 2);
    snapshots.s3_shore_closeup = await evalJS('window.__IRON_BASTION__.getWaterReflectionStats()');
    snapshots.s3_shore_closeup.shot = await captureScreenshot(call, outDir, '11_s3_shore_arch_closeup.png');
    await evalJS('window.__IRON_BASTION__.togglePhotoMode(false)');

    const reportPath = path.join(outDir, 'probe_report.json');
    fs.writeFileSync(reportPath, JSON.stringify({ snapshots, errors: session.errors }, null, 2));
    console.log('Water Reflections Probe Summary:');
    for (const [k, v] of Object.entries(snapshots)) {
      console.log(
        `  ${k}: mode=${v.mode} planar=${v.planarActive} dc=${v.lastDrawCalls} tris=${v.lastTriangles} vramKB=${v.vramKB}${v.shot ? ` -> ${v.shot}` : ''}`
      );
    }

    const ok =
      session.errors.length === 0 &&
      snapshots.s1_off.planarActive === false &&
      snapshots.mobile_off.planarActive === false &&
      snapshots.mobile_off.vramKB === 0 &&
      snapshots.mobile_off.vram.wastedKB === 0 &&
      snapshots.s1_planar.planarActive === true &&
      snapshots.s1_planar.lastDrawCalls >= 3 &&
      snapshots.s1_photo_orbit.planarActive === true &&
      snapshots.s2_canyon.planarActive === true &&
      snapshots.s3_plateau.planarActive === true &&
      snapshots.s3_plateau.plateauY === 14 &&
      snapshots.s3_boss.planarActive === true;

    if (!ok) {
      console.error('Water Reflections Probe FAILED:', { errors: session.errors, snapshots });
      process.exitCode = 1;
    } else {
      console.log('Water Reflections Probe PASSED (0 errors). Report:', reportPath);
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
