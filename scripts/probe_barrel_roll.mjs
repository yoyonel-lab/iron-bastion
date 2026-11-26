#!/usr/bin/env node
/**
 * Formal WebGL2 Wing-Banking & Double-Tap Barrel Roll probe (served via `./scripts/serve.sh`, ISO with `task play`).
 * Verifies AZERTY/QWERTY KeyQ/KeyE banking, OS key-repeat rejection, opposite-dir & slow-tap rejection,
 * 8-OBB horizontal wingspan narrowing, same-direction turn boost, valid double-tap Barrel Roll,
 * procedural motion-blur protective vortex visibility, and live projectile deflection + ricochet.
 *
 * Usage: OUT_DIR=/tmp/iron-bastion-roll-probe node scripts/probe_barrel_roll.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, captureScreenshot, waitFrames, sleep } from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-roll-probe';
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

const SNAP_SHIP = `(() => {
  const g = window.__IRON_BASTION__;
  const pe = g.physicsEngine;
  pe.syncShipObb();
  let minX = Infinity;
  let maxX = -Infinity;
  for (const part of pe.shipCompound.parts) {
    if (!part.active) continue;
    const o = part.obb;
    const ex = Math.abs(o.axes[0].x) * o.half[0] + Math.abs(o.axes[1].x) * o.half[1] + Math.abs(o.axes[2].x) * o.half[2];
    minX = Math.min(minX, o.center.x - ex);
    maxX = Math.max(maxX, o.center.x + ex);
  }
  const rv = g.arwing.rollVortex;
  const rcs = g.arwing.rcsThrusters;
  const cp = g.postfx?.getCinematicPass?.()?.uniforms;
  const uw = cp?.uRollWarp?.value;
  return {
    x: Number(g.kin.shipPos.x.toFixed(3)),
    y: Number(g.kin.shipPos.y.toFixed(3)),
    vx: Number(g.kin.shipVel.x.toFixed(3)),
    bank: Number(g.kin.bank.toFixed(4)),
    bankDeg: Number(((g.kin.bank * 180) / Math.PI).toFixed(1)),
    rollAngle: Number(g.kin.rollAngle.toFixed(4)),
    rollTimer: Number(g.state.rollTimer.toFixed(4)),
    rollDir: g.state.rollDir,
    bankTapDir: g.state.bankTapDir,
    bankTapTimer: Number(g.state.bankTapTimer.toFixed(4)),
    rollDeflectFlash: Number((g.state.rollDeflectFlash || 0).toFixed(4)),
    shield: g.state.shield,
    obbWidthX: Number((maxX - minX).toFixed(3)),
    vortexVisible: Boolean(rv?.group?.visible),
    vortexOpacity: Number((rv?.uniforms?.uOpacity?.value || 0).toFixed(3)),
    warpRadius: Number((uw?.z || 0).toFixed(3)),
    warpStrength: Number((uw?.w || 0).toFixed(3)),
    rcsVisible: Boolean(rcs?.mesh?.visible),
    rcsPowers: rcs ? Array.from(rcs.uniforms.uJetPower.value).map((v) => Number(v.toFixed(3))) : [],
    rcsWarp0: Number((cp?.uRcsJet0?.value?.w || 0).toFixed(3)),
    rcsWarp1: Number((cp?.uRcsJet1?.value?.w || 0).toFixed(3)),
    drawCalls: g.getDrawCalls(),
  };
})()`;

const keyEv = (type, code, repeat = false) =>
  `window.dispatchEvent(new KeyboardEvent('${type}', { code: '${code}', repeat: ${repeat} }))`;

async function resetFlight(evalJS, y = 7.5) {
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.stopLoop();
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.skipTransition();
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    g.kin.shipPos.set(0, ${y}, 0);
    g.kin.shipPrevPos.set(0, ${y}, 0);
    g.kin.shipVel.set(0, 0, 0);
    g.stepDeterministicFrame(12, true);
  })()`);
}

async function probeBanking(session, report) {
  const { evalJS, call } = session;
  await resetFlight(evalJS);
  report.neutral = await evalJS(SNAP_SHIP);

  // Hold KeyQ (AZERTY A) + simulated OS key repeats -> bank left, NEVER barrel roll
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    ${keyEv('keydown', 'KeyQ', false)};
    for (let i = 0; i < 4; i++) {
      g.stepDeterministicFrame(5, false);
      ${keyEv('keydown', 'KeyQ', true)};
    }
    g.stepDeterministicFrame(6, true);
  })()`);
  await waitFrames(call, 2);
  report.bankLeft = await evalJS(SNAP_SHIP);
  report.shots.bankLeft = await captureScreenshot(call, outDir, '01_bank_left.png');

  // Release KeyQ, settle, then hold KeyE -> bank right, NEVER barrel roll
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    ${keyEv('keyup', 'KeyQ')};
    g.stepDeterministicFrame(35, false);
    ${keyEv('keydown', 'KeyE', false)};
    g.stepDeterministicFrame(24, true);
  })()`);
  await waitFrames(call, 2);
  report.bankRight = await evalJS(SNAP_SHIP);
  report.shots.bankRight = await captureScreenshot(call, outDir, '02_bank_right.png');
  await evalJS(`${keyEv('keyup', 'KeyE')}; window.__IRON_BASTION__.stepDeterministicFrame(35, false);`);
}

async function probeTapRejections(evalJS, report) {
  // Opposite direction tap within 100ms -> NO barrel roll
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    ${keyEv('keydown', 'KeyQ', false)};
    g.stepDeterministicFrame(2, false);
    ${keyEv('keyup', 'KeyQ')};
    g.stepDeterministicFrame(4, false);
    ${keyEv('keydown', 'KeyE', false)};
    g.stepDeterministicFrame(2, false);
    ${keyEv('keyup', 'KeyE')};
  })()`);
  report.oppositeTap = await evalJS(SNAP_SHIP);

  // Slow double tap (367ms > 280ms window) -> NO barrel roll
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.stepDeterministicFrame(30, false);
    ${keyEv('keydown', 'KeyQ', false)};
    g.stepDeterministicFrame(2, false);
    ${keyEv('keyup', 'KeyQ')};
    g.stepDeterministicFrame(22, false);
    ${keyEv('keydown', 'KeyQ', false)};
    g.stepDeterministicFrame(2, false);
    ${keyEv('keyup', 'KeyQ')};
  })()`);
  report.slowDoubleTap = await evalJS(SNAP_SHIP);
}

async function probeTurnBoost(evalJS, report) {
  await resetFlight(evalJS);
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    ${keyEv('keydown', 'KeyA', false)};
    g.stepDeterministicFrame(18, false);
    ${keyEv('keyup', 'KeyA')};
  })()`);
  report.steerOnly = await evalJS(SNAP_SHIP);

  await resetFlight(evalJS);
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    ${keyEv('keydown', 'KeyA', false)};
    ${keyEv('keydown', 'KeyQ', false)};
    g.stepDeterministicFrame(18, false);
    ${keyEv('keyup', 'KeyQ')};
    ${keyEv('keyup', 'KeyA')};
  })()`);
  report.steerPlusBank = await evalJS(SNAP_SHIP);
}

async function probeDoubleTapRollAndDeflect(session, report) {
  const { evalJS, call } = session;
  await resetFlight(evalJS, 6.8);

  // Valid double-tap KeyQ within ~133ms -> Barrel Roll Left!
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    ${keyEv('keydown', 'KeyQ', false)};
    g.stepDeterministicFrame(2, false);
    ${keyEv('keyup', 'KeyQ')};
    g.stepDeterministicFrame(6, false);
    ${keyEv('keydown', 'KeyQ', false)};
    g.stepDeterministicFrame(1, false);
    ${keyEv('keyup', 'KeyQ')};
    g.stepDeterministicFrame(9, true);
  })()`);
  await waitFrames(call, 2);
  report.rollMid = await evalJS(SNAP_SHIP);
  report.shots.rollMidChase = await captureScreenshot(call, outDir, '03_barrel_roll_mid_chase.png');

  // 3/4 Photo Orbit close-up of the volumetric motion-blur vortex + screen-space refraction lens
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.togglePhotoMode();
    const p = g.arwing.shipRoot.position;
    g.camera.position.set(p.x + 6.4, p.y + 3.1, p.z + 7.2);
    g.orbitControls.target.set(p.x, p.y, p.z);
    g.orbitControls.update();
    g.stepDeterministicFrame(1, true);
  })()`);
  await waitFrames(call, 2);
  report.shots.rollPhoto3d = await captureScreenshot(call, outDir, '04_barrel_roll_photo_3d.png');
  await evalJS(`window.__IRON_BASTION__.togglePhotoMode()`);

  // Live projectile deflection during Barrel Roll Right (KeyE x2)
  await resetFlight(evalJS, 7.0);
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.state.invulnTimer = 0;
    g.state.phaseInvulnTimer = 0;
    g.state.shield = 100;
    ${keyEv('keydown', 'KeyE', false)};
    g.stepDeterministicFrame(2, false);
    ${keyEv('keyup', 'KeyE')};
    g.stepDeterministicFrame(5, false);
    ${keyEv('keydown', 'KeyE', false)};
    g.stepDeterministicFrame(1, false);
    ${keyEv('keyup', 'KeyE')};
    const bolt = g.arenas.projectilePool.acquire();
    const variant = g.arenas.boltVariants.enemy;
    bolt.mesh.geometry = variant.geo;
    bolt.mesh.material = variant.mat;
    bolt.currPos.set(g.kin.shipPos.x, g.kin.shipPos.y, g.kin.shipPos.z - 2.2);
    bolt.prevPos.copy(bolt.currPos);
    bolt.mesh.position.copy(bolt.currPos);
    bolt.mesh.visible = true;
    bolt.vel.set(0, 0, 140);
    bolt.fromPlayer = false;
    bolt.isRicochet = false;
    bolt.fromBoss = false;
    bolt.homing = false;
    bolt.damage = 11;
    bolt.life = 2.0;
    g.stepDeterministicFrame(2, true);
  })()`);
  await waitFrames(call, 2);
  report.deflect = await evalJS(`(() => {
    const base = ${SNAP_SHIP};
    const pool = window.__IRON_BASTION__.arenas.projectilePool;
    let ricochets = 0;
    for (let i = 0; i < pool.activeCount; i++) {
      if (pool.slots[pool.activeIndices[i]].isRicochet) ricochets++;
    }
    return { ...base, ricochets };
  })()`);
  report.shots.rollDeflect = await captureScreenshot(call, outDir, '05_barrel_roll_deflect.png');
}

async function probeRcs6Dof(session, report) {
  const { evalJS, call } = session;
  await resetFlight(evalJS, 7.5);
  await evalJS(
    `(() => { ${keyEv('keydown', 'KeyQ', false)}; window.__IRON_BASTION__.stepDeterministicFrame(2, true); })()`
  );
  report.rcsBankOnset = await evalJS(SNAP_SHIP);
  report.shots.rcsBankOnset = await captureScreenshot(call, outDir, '06_rcs_bank_onset.png');
  await evalJS(keyEv('keyup', 'KeyQ'));

  await resetFlight(evalJS, 7.5);
  await evalJS(`(() => {
    ${keyEv('keydown', 'KeyD', false)};
    ${keyEv('keydown', 'KeyW', false)};
    window.__IRON_BASTION__.stepDeterministicFrame(2, true);
  })()`);
  report.rcsStrafeClimb = await evalJS(SNAP_SHIP);
  await evalJS(`${keyEv('keyup', 'KeyD')}; ${keyEv('keyup', 'KeyW')};`);

  await resetFlight(evalJS, 7.5);
  await evalJS(
    `(() => { ${keyEv('keydown', 'KeyC', false)}; window.__IRON_BASTION__.stepDeterministicFrame(3, true); })()`
  );
  report.rcsBrake = await evalJS(SNAP_SHIP);
  report.shots.rcsBrake = await captureScreenshot(call, outDir, '07_rcs_brake.png');
  await evalJS(keyEv('keyup', 'KeyC'));

  await resetFlight(evalJS, 7.5);
  await evalJS(
    `(() => { ${keyEv('keydown', 'Space', false)}; window.__IRON_BASTION__.stepDeterministicFrame(3, true); })()`
  );
  report.rcsBoost = await evalJS(SNAP_SHIP);
  report.shots.rcsBoost = await captureScreenshot(call, outDir, '08_rcs_boost.png');
  await evalJS(keyEv('keyup', 'Space'));
}

function evaluateReport(r, errors) {
  return {
    noConsoleErrors: errors.length === 0,
    neutralBaseline: Math.abs(r.neutral.bank) < 0.05 && !r.neutral.vortexVisible,
    bankLeftNoRoll: r.bankLeft.rollTimer === 0 && r.bankLeft.bank > 1.25,
    bankLeftNarrowsObb: r.bankLeft.obbWidthX < r.neutral.obbWidthX * 0.65,
    bankRightNoRoll: r.bankRight.rollTimer === 0 && r.bankRight.bank < -1.25,
    oppositeTapNoRoll: r.oppositeTap.rollTimer === 0,
    slowDoubleTapNoRoll: r.slowDoubleTap.rollTimer === 0,
    sameDirTurnBoost: Math.abs(r.steerPlusBank.vx) > Math.abs(r.steerOnly.vx) * 1.2,
    doubleTapTriggersRoll:
      r.rollMid.rollTimer > 0 && r.rollMid.rollDir === 1 && Math.abs(r.rollMid.rollAngle) > 0.5,
    vortexVisibleDuringRoll: r.rollMid.vortexVisible && r.rollMid.vortexOpacity > 0.25,
    screenSpaceWarpActiveDuringRoll:
      r.neutral.warpStrength === 0 && r.rollMid.warpStrength > 0.5 && r.rollMid.warpRadius > 0.08,
    deflectsBoltWithFlashAndRicochet:
      r.deflect.shield === 100 && r.deflect.rollDeflectFlash > 0 && r.deflect.ricochets >= 1,
    rcsIdleOff: !r.neutral.rcsVisible && r.neutral.rcsWarp0 === 0 && r.neutral.rcsWarp1 === 0,
    rcsBankCoupleAndWarp:
      r.rcsBankOnset.rcsVisible &&
      r.rcsBankOnset.rcsPowers[0] > 0.5 &&
      r.rcsBankOnset.rcsPowers[3] > 0.5 &&
      r.rcsBankOnset.rcsWarp0 > 0.5 &&
      r.rcsBankOnset.rcsWarp1 > 0.5,
    rcsStrafeClimbActive:
      r.rcsStrafeClimb.rcsPowers[4] > 0.5 &&
      r.rcsStrafeClimb.rcsPowers[1] > 0.5 &&
      r.rcsStrafeClimb.rcsPowers[3] > 0.5,
    rcsBrakeAndBoostActive:
      r.rcsBrake.rcsPowers[6] > 0.5 &&
      r.rcsBrake.rcsPowers[7] > 0.5 &&
      r.rcsBoost.rcsPowers[8] > 0.5 &&
      r.rcsBoost.rcsPowers[9] > 0.5,
  };
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const srv = await startServeSh(port);
  try {
    const url = `http://127.0.0.1:${port}/index.html?noattract=1`;
    const session = await openSession(url, 'ROLL_PROBE', VIEWPORT);
    try {
      await waitForGame(session.evalJS);
      const report = { shots: {} };
      await probeBanking(session, report);
      await probeTapRejections(session.evalJS, report);
      await probeTurnBoost(session.evalJS, report);
      await probeDoubleTapRollAndDeflect(session, report);
      await probeRcs6Dof(session, report);
      report.checks = evaluateReport(report, session.errors);
      report.errors = session.errors;
      fs.writeFileSync(path.join(outDir, 'probe_report.json'), JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report, null, 2));
      if (!Object.values(report.checks).every(Boolean)) process.exitCode = 1;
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
