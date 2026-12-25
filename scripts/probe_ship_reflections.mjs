#!/usr/bin/env node
/**
 * Formal WebGL2 visual probe + H.264 screencast for Dynamic 360° Ship Reflections
 * (`task probe:ship-reflections`). Serves via `./scripts/serve.sh` (ISO with `task play`),
 * captures front-3/4 hero close-ups (canopy + upper metallic wings, zero thruster glare) across
 * S1 Ocean, S2 Red Canyon (OFF vs Cube64), S3 Amazon Jungle, S1 Chase Satin, MOBILE Eco 32px,
 * Settings UI (`#set-ship-refl`), and Hangar Studio IBL, plus asserts live WebGL2 cubemap pixels.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  getFreePort,
  openSession,
  waitForGame,
  captureScreenshot,
  waitFrames,
  waitUntil,
  startStaticServerReady,
} from './lib/cdp.mjs';
import { createCdpVideoRecorder } from './lib/screencast.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-ship-refl-probe';
const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startStaticServerReady(port);
  let session = null;
  const videoPath = path.join(outDir, 'ship_reflections_e2e_desktop.mp4');
  const recorder = createCdpVideoRecorder({ outPath: videoPath, width: 1280, height: 720, quality: 84 });
  const report = { shots: {}, checks: {}, video: null, errors: [] };

  try {
    session = await openSession(
      `http://127.0.0.1:${port}/index.html?capture=1&noattract=1`,
      'SHIP_REFL_PROBE',
      VIEWPORT,
      { gpu: 'vulkan' }
    );
    await waitForGame(session.evalJS);
    const { ws, evalJS, call } = session;

    await recorder.attach(ws, call);

    await evalJS(`(() => {
      window.__shipReflErrors = [];
      window.addEventListener('error', (e) => window.__shipReflErrors.push(String(e.message || e)));
    })()`);

    // 1. S2 Red Canyon Front-3/4 Hero Close-up — METALLIC: OFF (stuck on S1 blue IBL) vs ON (Cube 64px)
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.settings.preset = 'HIGH';
      g.settings.autoFire = false;
      g.settings.shipLivery = 'VALKYRIE';
      g.settings.shipFinish = 'METALLIC';
      g.settings.shipReflectionMode = 0;
      g.applySettings(false);
      g.arwing.applyLivery(g.settings);
      g.startMission({ startLevel: 1, jumpToBoss: false });
      g.enterLevel2();
      g.state.invulnTimer = 9999;
      g.state.biomeMix = 1.0;
      g.state.jungleMix = 0.0;
      g.kin.shipPos.set(6.0, 5.4, 0);
      g.kin.shipPrevPos.set(6.0, 5.4, 0);
      for (let i = 0; i < 60; i++) {
        g.kin.shipPos.set(6.0, 5.4, 0);
        g.stepDeterministicFrame(1, false);
      }
      g.kin.shipPos.set(6.0, 5.4, 0);
      g.kin.shipPrevPos.set(6.0, 5.4, 0);
      g.stepDeterministicFrame(1, true);
      g.togglePhotoMode(true);
      g.camera.position.set(1.2, 7.6, -5.6);
      g.orbitControls.target.set(6.0, 5.3, 0.2);
      g.orbitControls.update();
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 3);
    report.shots.s2_off = await captureScreenshot(call, outDir, '01_s2_canyon_off_static_ibl.png');
    report.checks.s2_off = await evalJS('window.__IRON_BASTION__.getShipReflectionStats()');

    // Enable Cube 64px Full (mode 3) on exact same S2 Canyon pose
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.settings.shipReflectionMode = 3;
      g.applySettings(false);
      g.shipReflections.update({
        state: g.state,
        arwing: g.arwing,
        arenas: g.arenas,
        boss: g.boss,
        canyonBoss: g.canyonBoss,
        boaBoss: g.boaBoss,
        sunLight: g.sunLight,
        hemiLight: g.hemiLight,
        forceFull: true,
      });
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 3);
    report.shots.s2_cube64 = await captureScreenshot(call, outDir, '02_s2_canyon_cube64_live.png');
    report.checks.s2_cube64 = await evalJS('window.__IRON_BASTION__.getShipReflectionStats()');

    // 2. S1 Ocean Front-3/4 Hero Close-up (arches + ocean water + sky + enemies reflected on hull & canopy)
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.togglePhotoMode(false);
      g.startMission({ startLevel: 1, jumpToBoss: false });
      g.state.invulnTimer = 9999;
      g.state.biomeMix = 0.0;
      g.state.jungleMix = 0.0;
      for (let i = 0; i < 60; i++) {
        g.kin.shipPos.set(6.5, 4.4, 0);
        g.stepDeterministicFrame(1, false);
      }
      g.kin.shipPos.set(6.5, 4.4, 0);
      g.kin.shipPrevPos.set(6.5, 4.4, 0);
      g.stepDeterministicFrame(1, true);
      g.togglePhotoMode(true);
      g.camera.position.set(11.3, 6.7, -5.6);
      g.orbitControls.target.set(6.5, 4.3, 0.2);
      g.orbitControls.update();
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 3);
    report.shots.s1_cube64 = await captureScreenshot(call, outDir, '03_s1_ocean_cube64_live.png');
    report.checks.s1_cube64 = await evalJS('window.__IRON_BASTION__.getShipReflectionStats()');

    // 2b. Dedicated Ship Reflections Debug View (Mode 2: Mirror Chrome Isolate + Live 6-Face Cubemap Cross)
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.setShipReflDebug(2);
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 3);
    report.shots.s1_debug_chrome_cross = await captureScreenshot(
      call,
      outDir,
      '03b_s1_debug_chrome_cubecross.png'
    );
    report.checks.s1_debug = await evalJS('window.__IRON_BASTION__.getShipReflDebug()');

    // 2b-bis. Mode 3: 3D Enclosing Cubemap Cage around Chrome Arwing in 3D World Space
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.setShipReflDebug(3);
      g.camera.position.set(-4.5, 11.0, 12.2);
      g.orbitControls.target.set(6.5, 4.7, 0.0);
      g.orbitControls.update();
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 3);
    report.shots.s1_debug_3d_cubecage = await captureScreenshot(call, outDir, '03e_s1_debug_3d_cubecage.png');

    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.setShipReflDebug(0);
      g.camera.position.set(11.3, 6.7, -5.6);
      g.orbitControls.target.set(6.5, 4.3, 0.2);
      g.orbitControls.update();
      g.renderCurrentFrame();
    })()`);

    // 2c. Part 2: Live Pyro Explosion Reflections on Arwing Hull & Canopy (Kerosene Orange + Nova Cyan)
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.arenas.fireballPool.releaseAll();
      const fb = g.arenas.fireballPool.acquire();
      fb.group.position.set(11.8, 6.2, 4.4);
      fb.group.scale.setScalar(2.6);
      fb.group.visible = true;
      fb.isRicochet = false;
      fb.noShock = false;
      fb.palette = 0;
      fb.age = 0.06;
      fb.life = 1.25;
      fb.coreScale = 1.3;
      fb.coreOpacity = 0.92;
      fb.shockScale = 2.2;
      fb.shockAge = 0.14;
      fb.shockOpacity = 0.45;
      fb.puffOpacity = 0.88;
      fb.puffCount = Math.min(fb.puffs.length, 6);
      for (let p = 0; p < fb.puffCount; p++) {
        fb.puffs[p].visible = true;
        fb.puffs[p].position.set(((p % 3) - 1) * 0.9, (p % 2) * 0.7, ((p % 2) - 0.5) * 0.5);
        fb.puffs[p].scale = 1.05;
      }
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 3);
    report.shots.s1_pyro_orange = await captureScreenshot(call, outDir, '03c_s1_pyro_kerosene_hull_refl.png');

    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      const fb = g.arenas.fireballPool.slots[g.arenas.fireballPool.activeIndices[0]];
      if (fb) fb.palette = 1;
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 3);
    report.shots.s1_pyro_cyan = await captureScreenshot(call, outDir, '03d_s1_pyro_nova_cyan_hull_refl.png');
    await evalJS(
      'window.__IRON_BASTION__.arenas.fireballPool.releaseAll(); window.__IRON_BASTION__.renderCurrentFrame();'
    );

    // 3. S3 Amazon Jungle Front-3/4 Hero Close-up (emerald canopy + river + turquoise sky)
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.togglePhotoMode(false);
      g.enterLevel3();
      g.state.invulnTimer = 9999;
      g.state.biomeMix = 0.0;
      g.state.jungleMix = 1.0;
      for (let i = 0; i < 60; i++) {
        g.kin.shipPos.set(-5.5, 18.2, 0);
        g.stepDeterministicFrame(1, false);
      }
      g.kin.shipPos.set(-5.5, 18.2, 0);
      g.kin.shipPrevPos.set(-5.5, 18.2, 0);
      g.stepDeterministicFrame(1, true);
      g.togglePhotoMode(true);
      g.camera.position.set(-10.3, 20.5, -5.6);
      g.orbitControls.target.set(-5.5, 18.1, 0.2);
      g.orbitControls.update();
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 3);
    report.shots.s3_amazon = await captureScreenshot(call, outDir, '04_s3_amazon_cube64_live.png');
    report.checks.s3_amazon = await evalJS('window.__IRON_BASTION__.getShipReflectionStats()');

    // 4. Default Corneria SATIN live chase-cam flight on S1 (calibrated roughnessMap + live face slicing)
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.togglePhotoMode(false);
      g.settings.shipLivery = 'CORNERIA';
      g.settings.shipFinish = 'SATIN';
      g.arwing.applyLivery(g.settings);
      g.startMission({ startLevel: 1, jumpToBoss: false });
      g.state.invulnTimer = 9999;
      for (let i = 0; i < 110; i++) g.stepDeterministicFrame(1, false);
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 14);
    report.shots.s1_chase_satin = await captureScreenshot(call, outDir, '05_s1_chase_satin_cube64.png');
    report.checks.s1_chase_satin = await evalJS('window.__IRON_BASTION__.getShipReflectionStats()');

    // 5. MOBILE preset Eco 32px CubeMap check + VRAM audit
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      const btn = document.querySelector('.preset-btn[data-preset="MOBILE"]');
      if (btn) btn.click();
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 8);
    report.shots.mobile_eco32 = await captureScreenshot(call, outDir, '06_mobile_eco32.png');
    const mobileAuditRes = await call('Runtime.evaluate', {
      expression: `(async () => {
        const g = window.__IRON_BASTION__;
        const vram = await g.ensureVramAudit();
        return {
          shipRefl: g.getShipReflectionStats(),
          vramTotalMB: vram?.totalMB ?? null,
          vramWarnings: (vram?.warnings || []).filter((w) => w.severity === 'error'),
          shipReflOwnerKB: vram?.byOwner?.shipReflections?.rtKB ?? 0,
        };
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    report.checks.mobile_eco32 = mobileAuditRes?.result?.value;

    // 6. Settings UI check: expand Advanced Graphics and scroll `#set-ship-refl` into view
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      const btn = document.querySelector('.preset-btn[data-preset="HIGH"]');
      if (btn) btn.click();
      const setBtn = document.getElementById('btn-settings');
      if (setBtn) setBtn.click();
      const gfxTab = document.querySelector('[data-tab="graphics"]');
      if (gfxTab) gfxTab.click();
      const sel = document.getElementById('set-ship-refl');
      const det = sel?.closest('details');
      if (det) det.open = true;
      if (sel) sel.scrollIntoView({ block: 'center' });
    })()`);
    await waitFrames(call, 4);
    report.shots.settings_ui = await captureScreenshot(call, outDir, '07_settings_ui_ship_refl.png');
    report.checks.ui_select = await evalJS(`(() => {
      const sel = document.getElementById('set-ship-refl');
      const val = document.getElementById('val-ship-refl');
      return { exists: Boolean(sel), value: sel?.value, label: val?.textContent, options: sel?.options?.length };
    })()`);

    // 7. Ship Hangar Studio IBL check (switch to VALKYRIE METALLIC to showcase studio softboxes)
    await evalJS(`(() => {
      const shipTab = document.querySelector('[data-tab="ship"]');
      if (shipTab) shipTab.click();
      const valkBtn = document.querySelector('[data-livery="VALKYRIE"]');
      if (valkBtn) valkBtn.click();
    })()`);
    await waitUntil(
      evalJS,
      `(() => {
        const tab = document.getElementById('pause-tab-ship');
        const cv = document.getElementById('ship-preview-canvas');
        const valk = document.querySelector('[data-livery="VALKYRIE"]');
        return Boolean(
          tab && !tab.classList.contains('is-hidden') &&
          cv && cv.width >= 240 && cv.height >= 120 && (cv.width !== 300 || cv.height !== 150) &&
          valk?.classList.contains('on')
        );
      })()`,
      { timeoutMs: 8000, label: 'ship hangar Studio IBL preview ready' }
    );
    await waitFrames(call, 8);
    report.shots.hangar_ibl = await captureScreenshot(call, outDir, '08_hangar_studio_ibl.png');

    report.errors = await evalJS('window.__shipReflErrors || []');
    report.video = await recorder.finish();

    // Formal assertions
    if (report.checks.s2_off?.active !== false) throw new Error('Expected s2_off active=false');
    if (report.checks.s2_cube64?.active !== true || report.checks.s2_cube64?.size !== 64) {
      throw new Error(`Expected s2_cube64 active=true size=64, got ${JSON.stringify(report.checks.s2_cube64)}`);
    }
    if (
      report.checks.mobile_eco32?.shipRefl?.active !== true ||
      report.checks.mobile_eco32?.shipRefl?.size !== 32
    ) {
      throw new Error(
        `Expected mobile_eco32 active=true size=32, got ${JSON.stringify(report.checks.mobile_eco32)}`
      );
    }
    if (report.checks.mobile_eco32?.shipReflOwnerKB <= 0) {
      throw new Error(
        `Expected tracked shipReflections RT VRAM > 0 KB, got ${report.checks.mobile_eco32?.shipReflOwnerKB}`
      );
    }
    if ((report.checks.mobile_eco32?.vramWarnings?.length || 0) > 0) {
      throw new Error(`VRAM errors on MOBILE: ${JSON.stringify(report.checks.mobile_eco32.vramWarnings)}`);
    }
    if (!report.checks.ui_select?.exists || report.checks.ui_select?.options !== 5) {
      throw new Error(`Settings select #set-ship-refl invalid: ${JSON.stringify(report.checks.ui_select)}`);
    }
    if (!report.video?.ok) throw new Error(`Screencast verification failed: ${JSON.stringify(report.video)}`);
    if (report.errors.length > 0) throw new Error(`Page errors: ${report.errors.join('; ')}`);

    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (session) await session.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
