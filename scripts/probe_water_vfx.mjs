#!/usr/bin/env node
/**
 * Formal WebGL2 water rendering & VFX probe (served via `./scripts/serve.sh`, ISO with `task play`).
 * Captures deterministic screenshots + logs exact coordinates, shader uniforms, draw calls, and errors.
 *
 * Usage: OUT_DIR=/tmp/iron-bastion-water-lot1 node scripts/probe_water_vfx.mjs [--lot 1]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, captureScreenshot, waitFrames, sleep } from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-water-probe';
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

async function captureLot1(session) {
  const { evalJS, call } = session;
  const snapshots = {};

  // 1. S1 Offshore Ocean — Open-water low cruise with sky, sea stacks, and oil rigs
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    g.kin.shipPos.set(0, 3.6, 0);
    g.kin.shipPrevPos.set(0, 3.6, 0);
    for (let i = 0; i < 85; i++) g.stepDeterministicFrame(1, false);
    g.kin.shipPos.set(0, 3.6, 0);
    g.kin.shipPrevPos.set(0, 3.6, 0);
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  snapshots.s1_ocean = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const u = g.oceanUniforms;
    return {
      level: g.state.level,
      shipY: Number(g.kin.shipPos.y.toFixed(2)),
      camPos: g.camera.position.toArray().map((n) => Number(n.toFixed(2))),
      biomeMix: u?.uBiomeMix?.value,
      jungleMix: u?.uJungleMix?.value,
      waterQuality: u?.uWaterQuality?.value,
      foamTexSize: u?.uFoamTex?.value?.image ? [u.uFoamTex.value.image.width, u.uFoamTex.value.image.height] : null,
      drawCalls: g.getDrawCalls(),
      tris: g.renderer.info.render.triangles,
    };
  })()`);
  snapshots.s1_ocean.shot = await captureScreenshot(call, outDir, 'lot1_s1_ocean.png');

  // 2. S1 Ocean Glitter Road (angled toward sun azimuth via Photo Orbit camera)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.togglePhotoMode(true);
    g.camera.position.set(-14, 6.2, 16);
    g.orbitControls.target.set(22, 0.8, -42);
    g.orbitControls.update();
    g.postfx.render();
  })()`);
  await waitFrames(call, 2);
  snapshots.s1_glitter = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      camPos: g.camera.position.toArray().map((n) => Number(n.toFixed(2))),
      drawCalls: g.getDrawCalls(),
    };
  })()`);
  snapshots.s1_glitter.shot = await captureScreenshot(call, outDir, 'lot1_s1_glitter.png');
  await evalJS(`window.__IRON_BASTION__.togglePhotoMode(false)`);

  // 3. S2 Red Canyon — Vibrant Turquoise-Emerald River & Rapids (100% settled biomeMix = 1.0)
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
  snapshots.s2_canyon = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const u = g.oceanUniforms;
    return {
      level: g.state.level,
      shipY: Number(g.kin.shipPos.y.toFixed(2)),
      biomeMix: Number((u?.uBiomeMix?.value ?? -1).toFixed(3)),
      jungleMix: Number((u?.uJungleMix?.value ?? -1).toFixed(3)),
      drawCalls: g.getDrawCalls(),
      tris: g.renderer.info.render.triangles,
    };
  })()`);
  snapshots.s2_canyon.shot = await captureScreenshot(call, outDir, 'lot1_s2_canyon.png');

  // 4. S3 Guiana Amazon — Mirror River + Current Foam + Forest Banks (100% settled jungleMix = 1.0)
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
  snapshots.s3_amazon = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const u = g.oceanUniforms;
    return {
      level: g.state.level,
      shipY: Number(g.kin.shipPos.y.toFixed(2)),
      plateauY: g.state.plateauY,
      biomeMix: Number((u?.uBiomeMix?.value ?? -1).toFixed(3)),
      jungleMix: Number((u?.uJungleMix?.value ?? -1).toFixed(3)),
      drawCalls: g.getDrawCalls(),
      tris: g.renderer.info.render.triangles,
    };
  })()`);
  snapshots.s3_amazon.shot = await captureScreenshot(call, outDir, 'lot1_s3_amazon.png');

  // 5. Lot 2: S1 Iron Bastion Boss waterline foam collar
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterPhase2Boss(1);
    g.state.invulnTimer = 9999;
    g.state.biomeMix = 0.0;
    g.state.jungleMix = 0.0;
    for (let i = 0; i < 30; i++) g.stepDeterministicFrame(1, false);
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  snapshots.s1_boss_collar = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      level: g.state.level,
      phase: g.state.phase,
      bossVisible: g.boss.root.visible,
      drawCalls: g.getDrawCalls(),
      tris: g.renderer.info.render.triangles,
    };
  })()`);
  snapshots.s1_boss_collar.shot = await captureScreenshot(call, outDir, 'lot2_s1_boss_collar.png');

  return snapshots;
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const srv = await startServeSh(port);
  try {
    const url = `http://127.0.0.1:${port}/index.html?capture=1`;
    const session = await openSession(url, 'WATER_PROBE', VIEWPORT, { gpu: 'vulkan' });
    try {
      const pre = await waitForGame(session.evalJS);
      const snapshots = await captureLot1(session);
      const report = { pre, snapshots, errors: session.errors };
      const reportPath = path.join(outDir, 'probe_report.json');
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report, null, 2));
      if (session.errors.length > 0) process.exitCode = 1;
    } finally {
      session.close();
    }
  } finally {
    srv.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
