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

  // 6. Lot 3: S1 Arwing low-altitude skim (y=2.35) -> symmetric twin V-wake & spray mist plumes
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    for (let i = 0; i < 55; i++) g.stepDeterministicFrame(1, false);
    for (let i = 0; i < 28; i++) {
      g.kin.shipPos.set(0, 2.35, 0);
      g.kin.shipPrevPos.set(0, 2.35, 0);
      g.stepDeterministicFrame(1, true);
    }
  })()`);
  await waitFrames(call, 2);
  snapshots.lot3_s1_skim_low = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      shipY: Number(g.kin.shipPos.y.toFixed(2)),
      waterVfx: g.waterVfx?.getStats?.() ?? null,
      drawCalls: g.getDrawCalls(),
    };
  })()`);
  snapshots.lot3_s1_skim_low.shot = await captureScreenshot(call, outDir, 'lot3_s1_skim_low.png');

  // 7. Lot 3: S1 Arwing banked skim -> asymmetric wingtip proximity (left deeper than right)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    for (let i = 0; i < 20; i++) {
      g.kin.shipPos.set(-3.0, 3.3, 0);
      g.kin.shipPrevPos.set(-3.0, 3.3, 0);
      g.kin.bank = 0.52;
      g.kin.currAttitudeQuat.setFromEuler(g.arwing.attitudePivot.rotation.set(0, 0, 0.52));
      g.kin.prevAttitudeQuat.copy(g.kin.currAttitudeQuat);
      g.stepDeterministicFrame(1, true);
    }
  })()`);
  await waitFrames(call, 2);
  snapshots.lot3_s1_skim_bank = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      shipY: Number(g.kin.shipPos.y.toFixed(2)),
      waterVfx: g.waterVfx?.getStats?.() ?? null,
      drawCalls: g.getDrawCalls(),
    };
  })()`);
  snapshots.lot3_s1_skim_bank.shot = await captureScreenshot(call, outDir, 'lot3_s1_skim_bank.png');

  // 8. Lot 3: S1 High altitude (y=14.0) -> 0 intensity, wake hidden, mist drained to 0
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    for (let i = 0; i < 65; i++) {
      g.kin.shipPos.set(0, 14.0, 0);
      g.kin.shipPrevPos.set(0, 14.0, 0);
      g.stepDeterministicFrame(1, true);
    }
  })()`);
  await waitFrames(call, 2);
  snapshots.lot3_s1_high_alt = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      shipY: Number(g.kin.shipPos.y.toFixed(2)),
      waterVfx: g.waterVfx?.getStats?.() ?? null,
      drawCalls: g.getDrawCalls(),
    };
  })()`);

  // 9. Lot 3: S2 Red Canyon low skim (y=2.35) -> turquoise river V-wake + plumes
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterLevel2();
    g.state.invulnTimer = 9999;
    g.state.biomeMix = 1.0;
    g.state.jungleMix = 0.0;
    for (let i = 0; i < 40; i++) g.stepDeterministicFrame(1, false);
    for (let i = 0; i < 28; i++) {
      g.kin.shipPos.set(0, 2.35, 0);
      g.kin.shipPrevPos.set(0, 2.35, 0);
      g.stepDeterministicFrame(1, true);
    }
  })()`);
  await waitFrames(call, 2);
  snapshots.lot3_s2_canyon_skim = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      shipY: Number(g.kin.shipPos.y.toFixed(2)),
      waterVfx: g.waterVfx?.getStats?.() ?? null,
      drawCalls: g.getDrawCalls(),
    };
  })()`);
  snapshots.lot3_s2_canyon_skim.shot = await captureScreenshot(call, outDir, 'lot3_s2_canyon_skim.png');

  // 10. Lot 3: S3 Guiana Amazon river vs dry bank isolation check
  snapshots.lot3_s3_bank_isolation = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterLevel3();
    g.state.invulnTimer = 9999;
    g.state.biomeMix = 0.0;
    g.state.jungleMix = 1.0;
    const base = g.state.plateauY || 0;
    g.kin.shipPos.set(25.0, base + 2.3, 0);
    g.kin.shipPrevPos.set(25.0, base + 2.3, 0);
    g.stepDeterministicFrame(1, true);
    const onBank = g.waterVfx?.getStats?.() ?? null;
    const zW = -g.state.worldScrollZ;
    const riverX = Math.sin(zW * 0.014) * 7.5 + Math.cos(zW * 0.031) * 3.5;
    for (let i = 0; i < 16; i++) {
      g.kin.shipPos.set(riverX, base + 2.3, 0);
      g.kin.shipPrevPos.set(riverX, base + 2.3, 0);
      g.stepDeterministicFrame(1, true);
    }
    const onRiver = g.waterVfx?.getStats?.() ?? null;
    // Tilt a visible river raft strongly to prove zero linear Z-clipping on its collar
    const raft = g.jungleSceneryList.find((s) => s.kind === 'raft');
    if (raft) {
      raft.currPos.set(riverX + 5.5, base, -16);
      raft.prevPos.copy(raft.currPos);
      raft.physActive = true;
      raft.physTiltZ = 0.14;
      raft.physTiltX = 0.08;
      g.stepDeterministicFrame(1, true);
    }
    return { onBank, onRiver, raftFound: Boolean(raft) };
  })()`);
  await waitFrames(call, 2);
  snapshots.lot3_s3_bank_isolation.shot = await captureScreenshot(call, outDir, 'lot3_s3_raft_noclip.png');

  // 11. Lot 4: S1 Offshore surface craft destruction + debris water impact splash (clear sightline)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    for (let i = 0; i < 65; i++) g.stepDeterministicFrame(1, false);
    g.kin.shipPos.set(0, 8.2, 0);
    g.kin.shipPrevPos.set(0, 8.2, 0);
    g.waterVfx?.reset?.();
    g.stepDeterministicFrame(1, true);
    // Spawn & shatter a hydro-skimmer + secondary debris splash in open water ahead
    const sk = g.arenas.acquireEnemy('skimmer');
    sk.currPos.set(-6.0, 0.8, -36);
    sk.prevPos.copy(sk.currPos);
    sk.floorY = 0;
    sk.hp = 10;
    sk.maxHp = 24;
    sk.mesh.visible = true;
    g.shatterEnemy(sk, 'instant');
    g.waterVfx?.spawnSplash?.(5.8, 0, -28, 1.9, 2.0, 0);
    for (let i = 0; i < 11; i++) {
      g.kin.shipPos.set(0, 8.2, 0);
      g.kin.shipPrevPos.set(0, 8.2, 0);
      g.stepDeterministicFrame(1, true);
    }
  })()`);
  await waitFrames(call, 2);
  snapshots.lot4_s1_splash_impact = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      waterVfx: g.waterVfx?.getStats?.() ?? null,
      drawCalls: g.getDrawCalls(),
    };
  })()`);
  snapshots.lot4_s1_splash_impact.shot = await captureScreenshot(call, outDir, 'lot4_s1_splash_impact.png');

  // 12. Lot 4: S2 Red Canyon emerald rapids + crashing enemy splash (Star Fox Screenshot 5 parity)
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterLevel2();
    g.state.invulnTimer = 9999;
    g.state.biomeMix = 1.0;
    g.state.jungleMix = 0.0;
    for (let i = 0; i < 55; i++) g.stepDeterministicFrame(1, false);
    g.kin.shipPos.set(-4.0, 7.6, 0);
    g.kin.shipPrevPos.set(-4.0, 7.6, 0);
    g.waterVfx?.reset?.();
    g.stepDeterministicFrame(1, true);
    g.waterVfx?.spawnSplash?.(4.5, 0, -32, 2.1, 2.2, 1.0);
    g.waterVfx?.spawnSplash?.(-5.8, 0, -48, 1.4, 1.5, 1.0);
    for (let i = 0; i < 11; i++) {
      g.kin.shipPos.set(-4.0, 7.6, 0);
      g.kin.shipPrevPos.set(-4.0, 7.6, 0);
      g.stepDeterministicFrame(1, true);
    }
  })()`);
  await waitFrames(call, 2);
  snapshots.lot4_s2_canyon_splash = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      waterVfx: g.waterVfx?.getStats?.() ?? null,
      drawCalls: g.getDrawCalls(),
    };
  })()`);
  snapshots.lot4_s2_canyon_splash.shot = await captureScreenshot(call, outDir, 'lot4_s2_canyon_splash.png');

  // 13. Lot 4: S1 Iron Bastion Boss SINKING hull water geysers + drain to 0 dc check
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterPhase2Boss(1);
    g.state.invulnTimer = 9999;
    g.state.biomeMix = 0.0;
    g.state.jungleMix = 0.0;
    g.waterVfx?.reset?.();
    g.boss.subPhase = 'SINKING';
    g.boss.sinkTimer = 0.01;
    for (let i = 0; i < 48; i++) g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  snapshots.lot4_s1_boss_sinking = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return {
      bossSubPhase: g.boss.subPhase,
      waterVfx: g.waterVfx?.getStats?.() ?? null,
      drawCalls: g.getDrawCalls(),
    };
  })()`);
  snapshots.lot4_s1_boss_sinking.shot = await captureScreenshot(call, outDir, 'lot4_s1_boss_sinking.png');

  // 14. Lot 4: Calm high-altitude drain check -> 0 splash draw calls after 1.4s
  snapshots.lot4_splash_drain = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    g.waterVfx?.reset?.();
    g.kin.shipPos.set(0, 14.5, 0);
    g.kin.shipPrevPos.set(0, 14.5, 0);
    g.stepDeterministicFrame(1, true);
    g.waterVfx?.spawnSplash?.(0, 0, -40, 1.5, 1.5, 0);
    g.stepDeterministicFrame(1, true);
    const activeBefore = g.waterVfx?.getStats?.()?.splashActive ?? -1;
    for (let i = 0; i < 90; i++) {
      g.kin.shipPos.set(0, 14.5, 0);
      g.kin.shipPrevPos.set(0, 14.5, 0);
      g.stepDeterministicFrame(1, true);
    }
    return {
      activeBefore,
      after: g.waterVfx?.getStats?.() ?? null,
      splashColVisible: g.waterVfx?.splashColInst?.visible ?? null,
      splashRingVisible: g.waterVfx?.splashRingInst?.visible ?? null,
      drawCalls: g.getDrawCalls(),
    };
  })()`);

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
