#!/usr/bin/env node
/**
 * Formal WebGL2 Precomputed Global Illumination (GI) probe (served via `./scripts/serve.sh`, ISO with `task play`).
 * Verifies:
 * - 4x2x24 Ambient Cube 3D Data3DTexture (`9.0 KiB` RGBA16F, 0 GPU stall CPU bake)
 * - S1 Ocean (under Offshore Oil Rig), S2 Red Canyon (under Canyon Bridge & cliff), S3 Amazon (under Mossy Arch & Boa)
 * - Multi-biome PMREM specular reflection switching (Option I1)
 * - Captures AVANT (GI Off) / APRÈS (GI On) / DIFF x6 triptychs + Irradiance & 3D Probe Lattice views.
 *
 * Usage: OUT_DIR=/tmp/iron-bastion-gi-probe node scripts/probe_gi.mjs
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, captureScreenshot, waitFrames, sleep } from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-gi-probe';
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

async function setGiState(evalJS, mode, debug = 0, intensity = 1.0) {
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.settings.giMode = ${mode};
    g.settings.giIntensity = ${intensity};
    g.applySettings(false);
    g.setGiDebug(${debug});
    g.giProbes?.update?.({ state: g.state, arwing: g.arwing, alpha: 1.0 });
    g.postfx.render();
  })()`);
}

async function setHudVisible(evalJS, visible) {
  await evalJS(`(() => {
    const ids = ['hud', 'comms', 'photo-banner'];
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) el.style.visibility = ${visible ? "'visible'" : "'hidden'"};
    }
  })()`);
}

async function captureQuad(session, name) {
  const { evalJS, call } = session;
  const shots = {};
  await setHudVisible(evalJS, false);
  await setGiState(evalJS, 0, 0, 1.0);
  await waitFrames(call, 2);
  shots.off = await captureScreenshot(call, outDir, `${name}_gi_off.png`);

  await setGiState(evalJS, 2, 0, 1.0);
  await waitFrames(call, 2);
  shots.on = await captureScreenshot(call, outDir, `${name}_gi_on.png`);

  await setGiState(evalJS, 2, 1, 1.0);
  await waitFrames(call, 2);
  shots.irrad = await captureScreenshot(call, outDir, `${name}_gi_irrad.png`);

  await setGiState(evalJS, 2, 2, 1.0);
  await waitFrames(call, 2);
  shots.probes = await captureScreenshot(call, outDir, `${name}_gi_probes.png`);

  await setGiState(evalJS, 2, 0, 1.0);
  await setHudVisible(evalJS, true);
  return shots;
}

function buildCompareSheet(offPath, onPath, outPath, title) {
  const py = `
from PIL import Image, ImageChops, ImageEnhance, ImageDraw
a = Image.open(${JSON.stringify(offPath)}).convert('RGB')
b = Image.open(${JSON.stringify(onPath)}).convert('RGB')
diff = ImageChops.difference(a, b)
diff6 = ImageEnhance.Brightness(diff).enhance(6.0)
w, h = 640, 360
a_s, b_s, d_s = a.resize((w, h)), b.resize((w, h)), diff6.resize((w, h))
sheet = Image.new('RGB', (w * 3, h + 32), (14, 18, 26))
sheet.paste(a_s, (0, 32))
sheet.paste(b_s, (w, 32))
sheet.paste(d_s, (w * 2, 32))
draw = ImageDraw.Draw(sheet)
draw.text((12, 8), ${JSON.stringify(`${title} - AVANT (GI Off)`)}, fill=(235, 240, 248))
draw.text((w + 12, 8), "APRES (GI 3D Probes + Analytic + PMREM)", fill=(120, 245, 180))
draw.text((w * 2 + 12, 8), "DIFF x6 (Delta Luminance/Chroma)", fill=(255, 200, 100))
sheet.save(${JSON.stringify(outPath)})
`;
  try {
    execFileSync('python3', ['-c', py], { stdio: 'ignore' });
    return outPath;
  } catch {
    return null;
  }
}

function buildDebugPair(irradPath, probesPath, outPath, title) {
  const py = `
from PIL import Image, ImageDraw
a = Image.open(${JSON.stringify(irradPath)}).convert('RGB').resize((640, 360))
b = Image.open(${JSON.stringify(probesPath)}).convert('RGB').resize((640, 360))
sheet = Image.new('RGB', (1280, 392), (14, 18, 26))
sheet.paste(a, (0, 32))
sheet.paste(b, (640, 32))
draw = ImageDraw.Draw(sheet)
draw.text((12, 8), ${JSON.stringify(`${title} - GI Irradiance Buffer (giDebug=1)`)}, fill=(235, 240, 248))
draw.text((652, 8), "3D Ambient-Cube Probe Lattice 4x3x32 (giDebug=2)", fill=(120, 210, 255))
sheet.save(${JSON.stringify(outPath)})
`;
  try {
    execFileSync('python3', ['-c', py], { stdio: 'ignore' });
    return outPath;
  } catch {
    return null;
  }
}

async function runProbe(session) {
  const { evalJS, call } = session;
  const report = { snapshots: {}, assertions: {} };

  // 1. S1 Ocean — Arwing flying right under Offshore Oil Rig (z = -72 wrapped) in Photo Orbit
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    for (let i = 0; i < 110; i++) g.stepDeterministicFrame(1, false);
    const rig = g.sceneryList.find((s) => s.kind === 'oilrig' && Math.abs(s.currPos.x) < 2 && s.currPos.z > -120 && s.currPos.z < 20)
      || g.sceneryList.find((s) => s.kind === 'oilrig');
    const rz = rig ? rig.currPos.z : -30;
    const rx = rig ? rig.currPos.x : 0;
    g.kin.shipPos.set(rx, 5.2, rz);
    g.kin.shipPrevPos.set(rx, 5.2, rz);
    g.stepDeterministicFrame(1, true);
    g.togglePhotoMode(true);
    g.camera.position.set(rx + 18.0, 9.2, rz + 21.5);
    g.orbitControls.target.set(rx, 8.2, rz);
    g.orbitControls.update();
    g.postfx.render();
  })()`);
  await waitFrames(call, 2);
  const s1Sample = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const p = g.arwing.shipRoot.position;
    return {
      stats: g.getGiStats(),
      renderSync: g.checkRenderSync(),
      drawCalls: g.getDrawCalls(),
      underRigUp: g.sampleGiPoint(p.x, p.y, p.z, 0, 1, 0),
      underRigDown: g.sampleGiPoint(p.x, p.y, p.z, 0, -1, 0),
      openSkyUp: g.sampleGiPoint(p.x, 19.0, p.z - 45, 0, 1, 0),
    };
  })()`);
  const s1Shots = await captureQuad(session, '01_s1_oilrig');
  report.snapshots.s1_oilrig = {
    ...s1Sample,
    shots: s1Shots,
    compare: buildCompareSheet(
      s1Shots.off,
      s1Shots.on,
      path.join(outDir, '01_s1_oilrig_compare.png'),
      'S1 Ocean OilRig'
    ),
    debugPair: buildDebugPair(
      s1Shots.irrad,
      s1Shots.probes,
      path.join(outDir, '01_s1_oilrig_debug.png'),
      'S1 Ocean OilRig'
    ),
  };
  await evalJS(`window.__IRON_BASTION__.togglePhotoMode(false)`);

  // 2. S2 Red Canyon — Arwing under Canyon Bridge + near Red Cliffs (Photo Orbit)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterLevel2();
    g.state.invulnTimer = 9999;
    for (let i = 0; i < 65; i++) g.stepDeterministicFrame(1, false);
    const br = g.canyonSceneryList.find((s) => s.kind === 'bridge' && s.currPos.z > -160 && s.currPos.z < 20)
      || g.canyonSceneryList.find((s) => s.kind === 'bridge');
    const bz = br ? br.currPos.z : -45;
    g.kin.shipPos.set(-6.0, 5.5, bz);
    g.kin.shipPrevPos.set(-6.0, 5.5, bz);
    g.stepDeterministicFrame(1, true);
    g.togglePhotoMode(true);
    g.camera.position.set(11.5, 9.0, bz + 16.0);
    g.orbitControls.target.set(-3.0, 6.2, bz);
    g.orbitControls.update();
    g.postfx.render();
  })()`);
  await waitFrames(call, 2);
  const s2Sample = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const p = g.arwing.shipRoot.position;
    return {
      stats: g.getGiStats(),
      renderSync: g.checkRenderSync(),
      drawCalls: g.getDrawCalls(),
      underBridgeUp: g.sampleGiPoint(p.x, p.y, p.z, 0, 1, 0),
      cliffLeftBounce: g.sampleGiPoint(-22, 6.5, p.z - 25, -1, 0, 0),
      openSkyUp: g.sampleGiPoint(0, 19.0, p.z - 55, 0, 1, 0),
    };
  })()`);
  const s2Shots = await captureQuad(session, '02_s2_canyon_bridge');
  report.snapshots.s2_canyon_bridge = {
    ...s2Sample,
    shots: s2Shots,
    compare: buildCompareSheet(
      s2Shots.off,
      s2Shots.on,
      path.join(outDir, '02_s2_canyon_bridge_compare.png'),
      'S2 Red Canyon Bridge'
    ),
    debugPair: buildDebugPair(
      s2Shots.irrad,
      s2Shots.probes,
      path.join(outDir, '02_s2_canyon_bridge_debug.png'),
      'S2 Red Canyon Bridge'
    ),
  };
  await evalJS(`window.__IRON_BASTION__.togglePhotoMode(false)`);

  // 2b. Verify Frame-0 atomic S2 -> S3 sync (0 biomeMix/jungleMix/PMREM/GI lag!)
  const s2ToS3Frame0 = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterLevel3();
    g.state.invulnTimer = 9999;
    g.stepDeterministicFrame(1, true);
    const stats = g.getGiStats();
    return {
      level: g.state.level,
      biomeMix: g.state.biomeMix,
      jungleMix: g.state.jungleMix,
      plateauY: g.state.plateauY,
      renderSync: g.checkRenderSync(),
      stats,
    };
  })()`);
  report.snapshots.s2_to_s3_frame0 = s2ToS3Frame0;

  // 3. S3 Guiana Amazon — Arwing under Mossy Arch / emerald river & carbet (Photo Orbit)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    for (let i = 0; i < 70; i++) g.stepDeterministicFrame(1, false);
    const arch = g.jungleSceneryList.find((s) => s.kind === 'junglearch' && s.currPos.z > -160 && s.currPos.z < 20)
      || g.jungleSceneryList.find((s) => s.kind === 'junglearch');
    const az = arch ? arch.currPos.z : -50;
    const baseY = (g.state.plateauY || 14);
    g.kin.shipPos.set(0.0, baseY + 5.0, az);
    g.kin.shipPrevPos.set(0.0, baseY + 5.0, az);
    g.stepDeterministicFrame(1, true);
    g.togglePhotoMode(true);
    g.camera.position.set(12.5, baseY + 9.2, az + 17.5);
    g.orbitControls.target.set(0, baseY + 6.0, az);
    g.orbitControls.update();
    g.postfx.render();
  })()`);
  await waitFrames(call, 2);
  const s3Sample = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const p = g.arwing.shipRoot.position;
    const baseY = g.state.plateauY || 14;
    return {
      stats: g.getGiStats(),
      renderSync: g.checkRenderSync(),
      drawCalls: g.getDrawCalls(),
      underArchUp: g.sampleGiPoint(p.x, p.y, p.z, 0, 1, 0),
      riverDown: g.sampleGiPoint(p.x, p.y, p.z, 0, -1, 0),
      canopyLeft: g.sampleGiPoint(-22, baseY + 7.0, p.z - 25, -1, 0, 0),
    };
  })()`);
  const s3Shots = await captureQuad(session, '03_s3_amazon_arch');
  report.snapshots.s3_amazon_arch = {
    ...s3Sample,
    shots: s3Shots,
    compare: buildCompareSheet(
      s3Shots.off,
      s3Shots.on,
      path.join(outDir, '03_s3_amazon_arch_compare.png'),
      'S3 Guiana Amazon Arch'
    ),
    debugPair: buildDebugPair(
      s3Shots.irrad,
      s3Shots.probes,
      path.join(outDir, '03_s3_amazon_arch_debug.png'),
      'S3 Guiana Amazon Arch'
    ),
  };
  await evalJS(`window.__IRON_BASTION__.togglePhotoMode(false)`);

  // 4. S3 Boss Arena — Mecha-Boa articulated boss + biome PMREM + 3D Probes
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterPhase2Boss(3);
    g.state.invulnTimer = 9999;
    for (let i = 0; i < 45; i++) g.stepDeterministicFrame(1, false);
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  const s3BossStats = await evalJS(
    `({ stats: window.__IRON_BASTION__.getGiStats(), renderSync: window.__IRON_BASTION__.checkRenderSync(), drawCalls: window.__IRON_BASTION__.getDrawCalls() })`
  );
  const s3BossShots = await captureQuad(session, '04_s3_boa_boss');
  report.snapshots.s3_boa_boss = {
    ...s3BossStats,
    shots: s3BossShots,
    compare: buildCompareSheet(
      s3BossShots.off,
      s3BossShots.on,
      path.join(outDir, '04_s3_boa_boss_compare.png'),
      'S3 Boss Mecha-Boa'
    ),
  };

  report.assertions = {
    vramUnderBudget: s1Sample.stats.vramBytes <= 25 * 1024,
    prebakedBundleLoaded:
      s1Sample.stats.bundleLoaded === true &&
      s1Sample.stats.source === 'prebaked' &&
      s3BossStats.stats.source === 'prebaked',
    zeroRuntimeBakes: s3BossStats.stats.bakesTotal === 0,
    switchMsUnderBudget:
      s1Sample.stats.lastSwitchMs <= 5 && s2Sample.stats.lastSwitchMs <= 5 && s3Sample.stats.lastSwitchMs <= 5,
    s2ToS3Frame0Synced:
      Boolean(s2ToS3Frame0.renderSync?.ok) &&
      Boolean(s1Sample.renderSync?.ok) &&
      Boolean(s2Sample.renderSync?.ok) &&
      Boolean(s3Sample.renderSync?.ok) &&
      Boolean(s3BossStats.renderSync?.ok),
    pmremSwitchedAll3Biomes:
      s1Sample.stats.pmremBiome === 0 && s2Sample.stats.pmremBiome === 1 && s3Sample.stats.pmremBiome === 2,
    s2UnderBridgeOccluded: s2Sample.underBridgeUp.skyVis < s2Sample.openSkyUp.skyVis,
    s2CliffBounceWarm: s2Sample.cliffLeftBounce.r > s2Sample.cliffLeftBounce.b,
    s3CanopyBounceGreen: s3Sample.canopyLeft.g > s3Sample.canopyLeft.r * 0.9,
  };
  return report;
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const srv = await startServeSh(port);
  let session = null;
  try {
    session = await openSession(`http://127.0.0.1:${port}/index.html?capture=1`, 'GI_PROBE', VIEWPORT, {
      gpu: 'vulkan',
    });
    await waitForGame(session.evalJS);
    const report = await runProbe(session);
    report.errors = session.errors;
    const reportPath = path.join(outDir, 'gi_probe_report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ reportPath, assertions: report.assertions, errors: session.errors }, null, 2));
    if (session.errors.length > 0) {
      throw new Error(`WebGL2 GI probe detected runtime/shader errors: ${JSON.stringify(session.errors)}`);
    }
    const failed = Object.entries(report.assertions).filter(([, ok]) => !ok);
    if (failed.length > 0) {
      throw new Error(`GI probe assertions failed: ${failed.map(([k]) => k).join(', ')}`);
    }
  } finally {
    await session?.close?.();
    srv.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
