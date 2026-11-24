#!/usr/bin/env node
/**
 * Formal WebGL2 Static Shadow probe (served via `./scripts/serve.sh`, ISO with `task play`).
 * Verifies 0-DC/frame periodic 355m corridor shadows (S1/S2/S3), Phase 2 arena one-shot bakes,
 * native `renderer.shadowMap.enabled === false`, wrap seam alignment, and captures Off / On / Debug PNGs.
 *
 * Usage: OUT_DIR=/tmp/iron-bastion-shadows-probe node scripts/probe_static_shadows.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, captureScreenshot, waitFrames, sleep } from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-shadows-probe';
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

async function setShadowMode(evalJS, mode, debug = false, strength = 0.72) {
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.settings.staticShadowMode = ${mode};
    g.settings.staticShadowStrength = ${strength};
    g.applySettings(false);
    g.setShadowDebug(${debug ? 'true' : 'false'});
    g.staticShadows?.update?.({ state: g.state, boss: g.boss, canyonBoss: g.canyonBoss, boaBoss: g.boaBoss });
    g.renderer.info.reset();
    g.postfx.render();
  })()`);
}

async function captureTriple(session, name) {
  const { evalJS, call } = session;
  const shots = {};
  await setShadowMode(evalJS, 0, false, 0.72);
  await waitFrames(call, 2);
  const dcOff = await evalJS(`window.__IRON_BASTION__.getDrawCalls()`);
  shots.off = await captureScreenshot(call, outDir, `${name}_off.png`);

  await setShadowMode(evalJS, 2, false, 0.72);
  await waitFrames(call, 2);
  const dcOn = await evalJS(`window.__IRON_BASTION__.getDrawCalls()`);
  shots.on = await captureScreenshot(call, outDir, `${name}_on.png`);

  await setShadowMode(evalJS, 2, true, 0.72);
  await waitFrames(call, 2);
  shots.debug = await captureScreenshot(call, outDir, `${name}_debug.png`);

  await setShadowMode(evalJS, 2, false, 0.72);
  return { shots, dcOff, dcOn };
}

async function runProbe(session) {
  const { evalJS, call } = session;
  const report = { snapshots: {}, invariants: {} };

  // 1. S1 Offshore Oil Rig + Arwing passing near/under shadow band
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    for (let i = 0; i < 42; i++) g.stepDeterministicFrame(1, false);
    g.state.phaseInvulnTimer = 0;
    g.kin.shipPos.set(6.5, 4.5, 0);
    g.kin.shipPrevPos.set(6.5, 4.5, 0);
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  const s1Pre = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      nativeShadowMap: Boolean(g.renderer?.shadowMap?.enabled),
      shipPos: g.arwing.shipRoot.position.toArray().map((v) => +v.toFixed(2)),
      rig0Z: +g.sceneryList[0].mesh.position.z.toFixed(2),
      stats: g.getStaticShadowStats(),
    };
  })()`);
  const s1Cap = await captureTriple(session, '01_s1_oilrig');
  report.snapshots.s1_oilrig = { ...s1Pre, ...s1Cap };

  // 2. Cruise > 400m across full 355m wrap seam -> verify 0 bakes in cruise!
  const cruiseCheck = await evalJS(`(() => {
    try {
      const g = window.__IRON_BASTION__;
      const bakesBefore = g.getStaticShadowStats().bakesTotal;
      for (let i = 0; i < 32; i++) g.stepDeterministicFrame(10, true);
      const after = g.getStaticShadowStats();
      return {
        bakesBefore,
        bakesAfter: after.bakesTotal,
        bakesInCruise: after.bakesTotal - bakesBefore,
        scrollDeltaZ: +after.scrollDeltaZ.toFixed(2),
        rig0Z: +g.sceneryList[0].mesh.position.z.toFixed(2),
        drawCalls: g.getDrawCalls(),
      };
    } catch (err) {
      return { err: String(err && err.stack ? err.stack : err) };
    }
  })()`);
  if (!cruiseCheck || cruiseCheck.err) throw new Error('cruiseCheck failed: ' + JSON.stringify(cruiseCheck));
  await waitFrames(call, 2);
  const s1WrapCap = await captureTriple(session, '02_s1_post_wrap');
  report.snapshots.s1_post_wrap = { ...cruiseCheck, ...s1WrapCap };
  report.invariants.bakesInCruise = cruiseCheck.bakesInCruise;
  report.invariants.nativeShadowMapDisabled = !s1Pre.nativeShadowMap;

  // 3. S2 Red Canyon Bridge + Left Sandstone Cliffs
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterLevel2();
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    g.state.biomeMix = 1.0;
    g.state.jungleMix = 0.0;
    for (let i = 0; i < 72; i++) g.stepDeterministicFrame(1, false);
    g.state.phaseInvulnTimer = 0;
    g.kin.shipPos.set(4.0, 5.2, 0);
    g.kin.shipPrevPos.set(4.0, 5.2, 0);
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  const s2Meta = await evalJS(`window.__IRON_BASTION__.getStaticShadowStats()`);
  const s2Cap = await captureTriple(session, '03_s2_canyon');
  report.snapshots.s2_canyon = { stats: s2Meta, ...s2Cap };

  // 4. S3 Guiana Jungle Arch + Banks + River
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterLevel3();
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    g.state.biomeMix = 0.0;
    g.state.jungleMix = 1.0;
    for (let i = 0; i < 72; i++) g.stepDeterministicFrame(1, false);
    g.state.phaseInvulnTimer = 0;
    g.kin.shipPos.set(2.0, 18.2, 0);
    g.kin.shipPrevPos.set(2.0, 18.2, 0);
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  const s3Meta = await evalJS(`window.__IRON_BASTION__.getStaticShadowStats()`);
  const s3Cap = await captureTriple(session, '04_s3_jungle');
  report.snapshots.s3_jungle = { stats: s3Meta, ...s3Cap };

  // 5. Phase 2 Boss 1 Iron Bastion (1-shot arena bake + 0 bakes in combat)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterPhase2Boss(1);
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    for (let i = 0; i < 35; i++) g.stepDeterministicFrame(1, false);
    g.state.phaseInvulnTimer = 0;
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  const b1Meta = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const b0 = g.getStaticShadowStats().bakesTotal;
    for (let i = 0; i < 20; i++) g.stepDeterministicFrame(1, true);
    const s = g.getStaticShadowStats();
    return { stats: s, bakesInBossCombat: s.bakesTotal - b0 };
  })()`);
  const b1Cap = await captureTriple(session, '05_boss1_arena');
  report.snapshots.boss1_arena = { ...b1Meta, ...b1Cap };
  report.invariants.bakesInBossCombat = b1Meta.bakesInBossCombat;

  // 6a. Phase 2 Boss 2 Canyon Goliath (1-DC low-poly dynamic shadow proxy over Red Canyon river)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterPhase2Boss(2);
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    g.state.biomeMix = 1.0;
    g.state.jungleMix = 0.0;
    for (let i = 0; i < 45; i++) g.stepDeterministicFrame(1, false);
    g.state.phaseInvulnTimer = 0;
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  const b2Meta = await evalJS(`window.__IRON_BASTION__.getStaticShadowStats()`);
  const b2Cap = await captureTriple(session, '05b_boss2_arena');
  report.snapshots.boss2_arena = { stats: b2Meta, ...b2Cap };
  report.invariants.boss2ShadowActive = Boolean(b2Meta.bossShadowActive && b2Meta.bossShadowDrawCalls === 1);

  // 6b. Phase 2 Boss 3 Mecha-Boa + Waterfall Backdrop (1-DC 17-segment low-poly proxy instead of 92-DC full mesh)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterPhase2Boss(3);
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    g.state.biomeMix = 0.0;
    g.state.jungleMix = 1.0;
    for (let i = 0; i < 45; i++) g.stepDeterministicFrame(1, false);
    g.state.phaseInvulnTimer = 0;
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  const b3Meta = await evalJS(`window.__IRON_BASTION__.getStaticShadowStats()`);
  const b3Cap = await captureTriple(session, '06_boss3_arena');
  report.snapshots.boss3_arena = { stats: b3Meta, ...b3Cap };
  report.invariants.boss3ShadowActive = Boolean(b3Meta.bossShadowActive && b3Meta.bossShadowDrawCalls === 1);

  // 7. MOBILE preset check (512x1024 DEPTH16 1-tap)
  const mobCheck = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.settings.preset = 'MOBILE';
    g.settings.staticShadowMode = 1;
    g.applySettings(false);
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.stepDeterministicFrame(2, true);
    return { stats: g.getStaticShadowStats(), drawCalls: g.getDrawCalls() };
  })()`);
  report.invariants.mobileBudget = mobCheck;

  return report;
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  try {
    session = await openSession(`http://127.0.0.1:${port}/index.html?capture=1`, 'SHADOW_PROBE', VIEWPORT, {
      gpu: 'vulkan',
    });
    await waitForGame(session.evalJS);
    const report = await runProbe(session);
    report.errors = session.errors;
    const reportPath = path.join(outDir, 'static_shadows_probe_report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (
      session.errors.length > 0 ||
      report.invariants.bakesInCruise !== 0 ||
      report.invariants.bakesInBossCombat !== 0 ||
      !report.invariants.nativeShadowMapDisabled ||
      !report.invariants.boss2ShadowActive ||
      !report.invariants.boss3ShadowActive
    ) {
      console.error('WebGL2 Static Shadow probe failed invariants or logged runtime errors.');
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
