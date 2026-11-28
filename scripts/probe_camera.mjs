#!/usr/bin/env node
/**
 * Formal WebGL2 Camera Continuity & Arbitration Probe (`task probe:camera`):
 * Verifies Frame 0 lookAt parity, C¹/C² boss reveal trajectories (S1/S2/S3),
 * anti-clipping Arwing clearance (including adversarial right-edge ship),
 * sector warp spring-velocity reset, 120Hz focal alpha interpolation with 0 steady
 * updateProjectionMatrix churn, and Photo Mode <-> F6 3rd-Cam OrbitControls arbitration.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getFreePort, openSession, waitForGame, captureScreenshot, waitFrames, sleep } from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-camera-probe';
const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };

async function startServeSh(port) {
  const proc = spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { stdio: 'ignore' });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return proc;
    } catch {
      // wait
    }
    await sleep(100);
  }
  proc.kill();
  throw new Error(`serve.sh failed on port ${port}`);
}

async function measureBossCinematic(evalJS, lvl) {
  return evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startBossReveal(${lvl});
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;

    let prevPos = null;
    let prevVel = [0, 0, 0];
    let prevQuat = null;
    let maxSpeed = 0;
    let maxAccel = 0;
    let maxStepJumpM = 0;
    let maxAngVelDegS = 0;
    let minShipDistM = Infinity;
    let minCamZ = Infinity;
    let maxFocal = 0;
    let minCamYAboveFloor = Infinity;
    let combatStartPose = null;
    let revealMidPose = null;
    let lastFsm = g.getFsmState();

    for (let t = 1; t <= 400; t++) {
      g.stepDeterministicFrame(1, t === 240 || t === 320);
      const fsm = g.getFsmState();
      const cp = g.kin.camPos;
      const sp = g.kin.shipPos;
      const cq = g.kin.camQuat;
      const floorY = g.state.plateauY || 0;
      const distShip = Math.hypot(cp.x - sp.x, cp.y - sp.y, cp.z - sp.z);
      if (distShip < minShipDistM) minShipDistM = distShip;
      if (cp.z < minCamZ) minCamZ = cp.z;
      if (g.kin.focal > maxFocal) maxFocal = g.kin.focal;
      if (cp.y - floorY < minCamYAboveFloor) minCamYAboveFloor = cp.y - floorY;

      if (prevPos) {
        const dx = cp.x - prevPos[0];
        const dy = cp.y - prevPos[1];
        const dz = cp.z - prevPos[2];
        const stepM = Math.hypot(dx, dy, dz);
        const speed = stepM * 60;
        const vx = dx * 60;
        const vy = dy * 60;
        const vz = dz * 60;
        const accel = Math.hypot(vx - prevVel[0], vy - prevVel[1], vz - prevVel[2]) * 60;
        if (stepM > maxStepJumpM) maxStepJumpM = stepM;
        if (speed > maxSpeed) maxSpeed = speed;
        if (accel > maxAccel) maxAccel = accel;
        prevVel = [vx, vy, vz];
      }
      if (prevQuat) {
        const dot = Math.min(1, Math.abs(prevQuat[0]*cq.x + prevQuat[1]*cq.y + prevQuat[2]*cq.z + prevQuat[3]*cq.w));
        const angDegS = 2 * Math.acos(dot) * (180 / Math.PI) * 60;
        if (angDegS > maxAngVelDegS) maxAngVelDegS = angDegS;
      }
      if (t === 240) {
        revealMidPose = {
          fsm,
          camPos: [+cp.x.toFixed(2), +cp.y.toFixed(2), +cp.z.toFixed(2)],
          lookPos: [+g.kin.lookPos.x.toFixed(2), +g.kin.lookPos.y.toFixed(2), +g.kin.lookPos.z.toFixed(2)],
          focal: +g.kin.focal.toFixed(2),
        };
      }
      if (lastFsm === 'BOSS_REVEAL' && fsm === 'BOSS_COMBAT') {
        const chaseX = sp.x * 0.56;
        const chaseY = floorY + 8.8 + (sp.y - floorY - 6.5) * 0.68;
        const chaseZ = 13.5;
        combatStartPose = {
          t,
          camPos: [+cp.x.toFixed(2), +cp.y.toFixed(2), +cp.z.toFixed(2)],
          camVelMag: +Math.hypot(g.kin.camVel.x, g.kin.camVel.y, g.kin.camVel.z).toFixed(2),
          distToChaseM: +Math.hypot(cp.x - chaseX, cp.y - chaseY, cp.z - chaseZ).toFixed(2),
        };
      }
      lastFsm = fsm;
      prevPos = [cp.x, cp.y, cp.z];
      prevQuat = [cq.x, cq.y, cq.z, cq.w];
    }

    return {
      maxSpeedMs: +maxSpeed.toFixed(2),
      maxAccelMs2: +maxAccel.toFixed(1),
      maxStepJumpM: +maxStepJumpM.toFixed(3),
      maxAngVelDegS: +maxAngVelDegS.toFixed(1),
      minShipDistM: +minShipDistM.toFixed(2),
      minCamZ: +minCamZ.toFixed(2),
      maxFocalMm: +maxFocal.toFixed(2),
      minCamYAboveFloor: +minCamYAboveFloor.toFixed(2),
      combatStartPose,
      revealMidPose,
    };
  })()`);
}

async function runProbe(session) {
  const { evalJS, call } = session;
  const report = {
    bootFrame0: null,
    bossCinematics: {},
    bossRightEdgeClip: null,
    sectorWarpReset: null,
    focal120Hz: null,
    photoAndF6Arbitration: null,
    screenshots: {},
    invariants: {},
  };

  report.bootFrame0 = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const q = g.kin.camQuat;
    const p = g.kin.camPos;
    const l = g.kin.lookPos;
    const expectedPitchDeg = Math.atan2(l.y - p.y, Math.abs(l.z - p.z)) * (180 / Math.PI);
    const actualPitchDeg = Math.asin(Math.max(-1, Math.min(1, 2 * (q.w * q.x - q.y * q.z)))) * (180 / Math.PI);
    return {
      expectedPitchDeg: +expectedPitchDeg.toFixed(2),
      actualPitchDeg: +actualPitchDeg.toFixed(2),
      initialPitchErrDeg: +Math.abs(expectedPitchDeg - actualPitchDeg).toFixed(3),
    };
  })()`);

  for (const lvl of [1, 2, 3]) {
    report.bossCinematics[`s${lvl}`] = await measureBossCinematic(evalJS, lvl);
    await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.startBossReveal(${lvl});
      g.state.invulnTimer = 9999;
      g.state.phaseInvulnTimer = 0;
      g.stepDeterministicFrame(240, true);
      const veil = document.getElementById('transition-veil');
      if (veil) veil.style.opacity = '0';
      g.renderCurrentFrame();
    })()`);
    await waitFrames(call, 2);
    report.screenshots[`s${lvl}_reveal_mid`] = await captureScreenshot(
      call,
      outDir,
      `0${lvl}_s${lvl}_boss_reveal_mid.png`
    );
  }

  report.bossRightEdgeClip = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startBossReveal(1);
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    let minDist = Infinity;
    let worst = null;
    for (let t = 1; t <= 340; t++) {
      g.kin.shipPos.x = 12;
      g.kin.shipPos.y = 10;
      g.kin.shipPrevPos.x = 12;
      g.kin.shipPrevPos.y = 10;
      g.stepDeterministicFrame(1, t === 240);
      const cp = g.kin.camPos;
      const sp = g.kin.shipPos;
      const d = Math.hypot(cp.x - sp.x, cp.y - sp.y, cp.z - sp.z);
      if (d < minDist) {
        minDist = d;
        worst = { t, fsm: g.getFsmState(), distM: +d.toFixed(2), cam: [+cp.x.toFixed(2), +cp.y.toFixed(2), +cp.z.toFixed(2)] };
      }
    }
    return { minDistM: +minDist.toFixed(2), worst };
  })()`);

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startBossReveal(1);
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    for (let t = 1; t <= 240; t++) {
      g.kin.shipPos.x = 12;
      g.kin.shipPos.y = 10;
      g.kin.shipPrevPos.x = 12;
      g.kin.shipPrevPos.y = 10;
      g.stepDeterministicFrame(1, t === 240);
    }
  })()`);
  await waitFrames(call, 2);
  report.screenshots.s1_right_edge = await captureScreenshot(call, outDir, '04_s1_reveal_right_edge_ship.png');

  report.sectorWarpReset = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startBossReveal(1);
    g.stepDeterministicFrame(210, false);
    g.enterLevel2();
    const afterEnter2 = {
      camPos: [+g.kin.camPos.x.toFixed(2), +g.kin.camPos.y.toFixed(2), +g.kin.camPos.z.toFixed(2)],
      camVelMag: +Math.hypot(g.kin.camVel.x, g.kin.camVel.y, g.kin.camVel.z).toFixed(3),
      focalVel: +g.kin.focalVel.toFixed(3),
    };
    g.startBossReveal(2);
    g.stepDeterministicFrame(210, false);
    g.enterLevel3();
    const afterEnter3 = {
      camPos: [+g.kin.camPos.x.toFixed(2), +g.kin.camPos.y.toFixed(2), +g.kin.camPos.z.toFixed(2)],
      camVelMag: +Math.hypot(g.kin.camVel.x, g.kin.camVel.y, g.kin.camVel.z).toFixed(3),
      focalVel: +g.kin.focalVel.toFixed(3),
    };
    return { afterEnter2, afterEnter3 };
  })()`);

  report.focal120Hz = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.state.invulnTimer = 9999;
    g.stepDeterministicFrame(40, true);
    let projCallsSteady = 0;
    const origUpdateProj = g.camera.updateProjectionMatrix.bind(g.camera);
    g.camera.updateProjectionMatrix = () => { projCallsSteady++; origUpdateProj(); };
    for (let i = 0; i < 30; i++) g.renderCurrentFrame();
    g.camera.updateProjectionMatrix = origUpdateProj;

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ' }));
    g.stepDeterministicFrame(3, false);
    const hasPrevFocal = 'prevFocal' in g.kin;
    const focalDelta = hasPrevFocal ? +(g.kin.focal - g.kin.prevFocal).toFixed(4) : null;
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ' }));
    return { projCallsOver30SteadyFrames: projCallsSteady, hasPrevFocal, focalDelta };
  })()`);

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.startMission({ startLevel: 1, jumpToBoss: false });
    g.stepDeterministicFrame(60, true);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F6', key: 'F6' }));
  })()`);
  for (let i = 0; i < 40; i++) {
    const ready = await evalJS('Boolean(window.__IRON_BASTION__.shadowDebugger)');
    if (ready) break;
    await sleep(50);
  }
  report.photoAndF6Arbitration = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.shadowDebugger.setOption('useThirdCam', true);
    const beforePhoto = g.shadowDebugger.getState();
    g.togglePhotoMode();
    const duringPhoto = {
      fsm: g.getFsmState(),
      playerOrbitEnabled: Boolean(g.orbitControls.enabled),
      f6State: g.shadowDebugger.getState(),
    };
    g.togglePhotoMode();
    const afterPhoto = {
      fsm: g.getFsmState(),
      playerOrbitEnabled: Boolean(g.orbitControls.enabled),
      f6State: g.shadowDebugger.getState(),
    };
    g.shadowInspector?.setOpen?.(false);
    return { beforePhoto, duringPhoto, afterPhoto };
  })()`);

  const bossOk = ['s1', 's2', 's3'].every((k) => {
    const b = report.bossCinematics[k];
    return (
      b.maxSpeedMs < 62 &&
      b.maxAccelMs2 < 350 &&
      b.minShipDistM >= 7.5 &&
      b.minCamZ <= -12.0 &&
      b.maxFocalMm >= 32.0 &&
      b.minCamYAboveFloor >= 2.2 &&
      b.combatStartPose &&
      b.combatStartPose.distToChaseM < 8.0
    );
  });

  report.invariants = {
    frame0ZeroPitchErr: report.bootFrame0.initialPitchErrDeg < 0.01,
    bossCinematicsSmoothAndClear: bossOk,
    rightEdgeAntiClip: report.bossRightEdgeClip.minDistM >= 7.5,
    sectorWarpZeroResidualVel:
      report.sectorWarpReset.afterEnter2.camVelMag === 0 &&
      report.sectorWarpReset.afterEnter2.focalVel === 0 &&
      report.sectorWarpReset.afterEnter3.camVelMag === 0 &&
      report.sectorWarpReset.afterEnter3.focalVel === 0,
    zeroSteadyProjChurnAndPrevFocal:
      report.focal120Hz.projCallsOver30SteadyFrames === 0 && report.focal120Hz.hasPrevFocal,
    photoF6ExclusiveOrbit:
      report.photoAndF6Arbitration.duringPhoto.playerOrbitEnabled === true &&
      report.photoAndF6Arbitration.duringPhoto.f6State.debugOrbitEnabled === false &&
      report.photoAndF6Arbitration.afterPhoto.playerOrbitEnabled === false &&
      report.photoAndF6Arbitration.afterPhoto.f6State.debugOrbitEnabled === true,
  };
  return report;
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  try {
    session = await openSession(
      `http://127.0.0.1:${port}/index.html?capture=1&noattract=1`,
      'CAM_PROBE',
      VIEWPORT,
      { gpu: 'vulkan' }
    );
    await waitForGame(session.evalJS);
    const report = await runProbe(session);
    report.errors = session.errors;
    fs.writeFileSync(path.join(outDir, 'camera_probe_report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));

    const allOk = Object.values(report.invariants).every(Boolean) && session.errors.length === 0;
    if (!allOk) {
      console.error('WebGL2 Camera probe FAILED:', report.invariants, session.errors);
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
