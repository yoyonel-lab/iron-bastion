#!/usr/bin/env node
/**
 * Formal WebGL2 Probe for Zero-FBO Water Penetration & Debug Views (`serve.sh` ISO).
 * Verifies:
 *  - 82 deg banked Arwing wingtip submerged refraction (GreaterDepth + 1-bit Stencil) + Rooster-Tail
 *  - Sinking enemy/boss debris underwater Beer-Lambert + caustics + zero X-ray bleed behind dry opaques
 *  - Live `?waterPenDebug=1` false-color underwater depth & analytical ripple slope heatmap
 *  - F3 `#set-water-debug` mode switching and F2 profiler `#prof-w-refl` / `#prof-w-pen` readouts
 *  - Sector 3 Amazon murky river penetration
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  getFreePort,
  openSession,
  startStaticServerReady,
  waitForGame,
  waitFrames,
  waitUntil,
} from './lib/cdp.mjs';

const OUT_DIR = process.env.OUT_DIR || '/tmp/iron-bastion-water-penetration-probe';
fs.mkdirSync(OUT_DIR, { recursive: true });

async function capturePng(call, filePath) {
  const { data } = await call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
}

async function main() {
  const port = await getFreePort();
  const server = await startStaticServerReady(port);
  let session = null;
  try {
    session = await openSession(
      `http://127.0.0.1:${port}/index.html?noattract=1&shaderDebug=1`,
      'WATER_PEN_PROBE',
      { width: 1280, height: 720, mobile: false, touch: false },
      { gpu: 'vulkan' }
    );
    await waitForGame(session.evalJS);

    await session.evalJS(`(() => {
      document.querySelector('.preset-btn[data-preset="HIGH"]')?.click();
      document.getElementById('btn-play')?.click();
      return true;
    })()`);
    await waitUntil(
      session.evalJS,
      "window.__IRON_BASTION__?.getFsmState?.() !== 'TITLE' && (window.__IRON_BASTION__?.state?.simTime || 0) > 0",
      { label: 'mission started', timeoutMs: 10000 }
    );
    await waitFrames(session.call, 2);

    // 1. S1 Ocean 82 deg banked wingtip chase view
    const s1 = await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.state.invulnTimer = 999;
      g.state.worldSpeed = 76;
      g.togglePhotoMode();
      const V3 = g.camera.position.constructor;
      const bankRad = (82 * Math.PI) / 180;
      g.kin.shipPos.set(0, 2.15, -6);
      g.kin.shipPrevPos.copy(g.kin.shipPos);
      g.kin.currAttitudeQuat.identity();
      g.kin.prevAttitudeQuat.identity();
      g.kin.currRollQuat.setFromAxisAngle(new V3(0, 0, 1), bankRad);
      g.kin.prevRollQuat.copy(g.kin.currRollQuat);
      g.arwing.shipRoot.position.copy(g.kin.shipPos);
      g.arwing.attitudePivot.quaternion.identity();
      g.arwing.rollSpinPivot.quaternion.copy(g.kin.currRollQuat);
      for (let k = 0; k < 8; k++) {
        const unfrozen = { ...g.state, fsm: null };
        g.waterVfx.update({ dt: 0.025, state: unfrozen, arwing: g.arwing, arenas: g.arenas, renderScrollZ: g.state.worldScrollZ });
        g.waterPenetration.update({ dt: 0.025, state: unfrozen, arwing: g.arwing, arenas: g.arenas, renderScrollZ: g.state.worldScrollZ, waterVfx: g.waterVfx });
      }
      g.camera.position.set(4.5, 4.2, 3.8);
      g.orbitControls.target.set(-0.6, 1.0, -6.0);
      g.orbitControls.update();
      return g.getWaterPenetrationStats();
    })()`);
    await waitFrames(session.call, 2);
    await capturePng(session.call, path.join(OUT_DIR, '01_wing_slice_s1_chase.png'));

    // 2. S1 Ocean Photo Orbit close-up on submerged refracted wing
    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.camera.position.set(-4.2, 3.8, -0.8);
      g.orbitControls.target.set(-0.4, 0.8, -5.8);
      g.orbitControls.update();
      return true;
    })()`);
    await waitFrames(session.call, 2);
    await capturePng(session.call, path.join(OUT_DIR, '02_wing_slice_s1_closeup.png'));

    // 3. S1 Submerged debris + Stencil anti-X-ray proof
    const deb = await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      const pool = g.arenas.debrisPool;
      const geos = g.arenas.debrisGeos;
      const keys = ['xfoil_core', 'xfoil_spar', 'frigate_hull_f', 'bastion_gen_core'];
      const specs = [
        { x: -3.2, y: -0.15, z: -12.0, rx: 0.4, ry: 0.8, rz: 0.3, s: 1.4 },
        { x: 0.4, y: -0.65, z: -13.5, rx: 0.9, ry: 0.2, rz: -0.5, s: 1.3 },
        { x: 3.4, y: -1.35, z: -11.5, rx: 0.2, ry: 1.1, rz: 0.6, s: 1.15 },
        { x: -0.8, y: -1.9, z: -10.5, rx: 0.6, ry: -0.4, rz: 0.9, s: 1.25 },
      ];
      pool.releaseAll();
      for (let i = 0; i < specs.length; i++) {
        const sp = specs[i];
        const d = pool.acquire();
        if (geos[keys[i]]) d.mesh.geometry = geos[keys[i]];
        d.currPos.set(sp.x, sp.y, sp.z);
        d.prevPos.copy(d.currPos);
        d.mesh.position.copy(d.currPos);
        d.mesh.rotation.set(sp.rx, sp.ry, sp.rz);
        d.currQuat.copy(d.mesh.quaternion);
        d.prevQuat.copy(d.currQuat);
        d.scale = sp.s;
        d.baseScale = sp.s;
        d.mesh.scale.setScalar(sp.s);
        d.mesh.visible = true;
        d.splashed = true;
        d.age = 0.3 + i * 0.2;
        d.life = 4.0;
        g.waterPenetration.registerSplashRipple(sp.x, sp.z - g.state.worldScrollZ, 1.4);
        g.waterVfx.spawnSplash(sp.x, 0, sp.z, 1.3, 1.8, 0, g.state.worldScrollZ);
      }
      for (let k = 0; k < 10; k++) {
        const unfrozen = { ...g.state, fsm: null };
        g.waterVfx.update({ dt: 0.04, state: unfrozen, arwing: g.arwing, arenas: g.arenas, renderScrollZ: g.state.worldScrollZ });
        g.waterPenetration.update({ dt: 0.04, state: unfrozen, arwing: g.arwing, arenas: g.arenas, renderScrollZ: g.state.worldScrollZ, waterVfx: g.waterVfx });
      }
      g.camera.position.set(0.0, 5.2, -3.0);
      g.orbitControls.target.set(0.0, -0.5, -12.0);
      g.orbitControls.update();
      return g.getWaterPenetrationStats();
    })()`);
    await waitFrames(session.call, 2);
    await capturePng(session.call, path.join(OUT_DIR, '03_debris_plunge_s1_stencil.png'));

    // 4. Water Penetration & Ripples Debug View (?waterPenDebug=1 via F3 select + F2 profiler readout)
    const dbg = await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.toggleProfiler(true);
      const sel = document.getElementById('set-water-debug');
      if (sel) {
        sel.value = '2';
        sel.dispatchEvent(new Event('change'));
      } else {
        g.setWaterPenDebug(true);
      }
      g.camera.position.set(4.5, 6.2, 2.5);
      g.orbitControls.target.set(-0.4, 0.2, -9.5);
      g.orbitControls.update();
      return {
        pen: g.getWaterPenetrationStats(),
        valWaterDebug: document.getElementById('val-water-debug')?.textContent,
      };
    })()`);
    await waitUntil(
      session.evalJS,
      "(document.getElementById('prof-w-refl')?.textContent || '').includes('DC') && (document.getElementById('prof-w-pen')?.textContent || '').includes('sub:')",
      { label: 'F2 water profiler readout', timeoutMs: 5000 }
    );
    await waitFrames(session.call, 2);
    const profText = await session.evalJS(`({
      refl: document.getElementById('prof-w-refl')?.textContent,
      pen: document.getElementById('prof-w-pen')?.textContent,
    })`);
    await capturePng(session.call, path.join(OUT_DIR, '04_water_pen_debug_s1.png'));

    // Reset debug view and check S3 Amazon river wing slice
    const s3 = await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.setWaterPenDebug(false);
      g.toggleProfiler(false);
      g.togglePhotoMode();
      g.arenas.debrisPool.releaseAll();
      g.enterLevel3();
      return true;
    })()`);
    await waitUntil(session.evalJS, 'window.__IRON_BASTION__?.state?.level === 3', {
      label: 'S3 Amazon entered',
      timeoutMs: 8000,
    });
    await waitFrames(session.call, 3);
    const s3Stats = await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.togglePhotoMode();
      const V3 = g.camera.position.constructor;
      const bankRad = (82 * Math.PI) / 180;
      const wy = g.state.plateauY || 14;
      const zW = -6 - (g.state.worldScrollZ || 0);
      const rc = Math.sin(zW * 0.014) * 7.5 + Math.cos(zW * 0.031) * 3.5;
      g.kin.shipPos.set(rc, wy + 2.15, -6);
      g.kin.shipPrevPos.copy(g.kin.shipPos);
      g.kin.currAttitudeQuat.identity();
      g.kin.prevAttitudeQuat.identity();
      g.kin.currRollQuat.setFromAxisAngle(new V3(0, 0, 1), bankRad);
      g.kin.prevRollQuat.copy(g.kin.currRollQuat);
      g.arwing.shipRoot.position.copy(g.kin.shipPos);
      g.arwing.attitudePivot.quaternion.identity();
      g.arwing.rollSpinPivot.quaternion.copy(g.kin.currRollQuat);
      for (let k = 0; k < 8; k++) {
        const unfrozen = { ...g.state, fsm: null };
        g.waterVfx.update({ dt: 0.025, state: unfrozen, arwing: g.arwing, arenas: g.arenas, renderScrollZ: g.state.worldScrollZ });
        g.waterPenetration.update({ dt: 0.025, state: unfrozen, arwing: g.arwing, arenas: g.arenas, renderScrollZ: g.state.worldScrollZ, waterVfx: g.waterVfx });
      }
      g.camera.position.set(rc + 4.4, wy + 4.2, 3.6);
      g.orbitControls.target.set(rc - 0.5, wy + 0.9, -6.0);
      g.orbitControls.update();
      return g.getWaterPenetrationStats();
    })()`);
    await waitFrames(session.call, 2);
    await capturePng(session.call, path.join(OUT_DIR, '05_wing_slice_s3_amazon.png'));

    const report = { s1, deb, dbg, profText, s3: s3 && s3Stats, errors: session.errors };
    fs.writeFileSync(path.join(OUT_DIR, 'probe_report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));

    if (session.errors.length > 0) throw new Error(`Console errors: ${session.errors.join('; ')}`);
    if (!s1.arwingSubmergedVisible || s1.roosterActive < 1) throw new Error('Expected S1 wing slice active');
    if (deb.debrisSubmergedActive < 4 || deb.ripplesActive < 3)
      throw new Error('Expected submerged debris + ripples');
    if (!dbg.pen.debug || dbg.valWaterDebug !== 'Penetration')
      throw new Error('Expected ?waterPenDebug=1 active via F3');
    if (!profText.refl?.includes('DC') || !profText.pen?.includes('sub:')) {
      throw new Error(`Expected F2 water profiler readouts, got ${JSON.stringify(profText)}`);
    }
  } finally {
    try {
      await session?.close();
    } catch {
      // ignore
    }
    try {
      server.kill();
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
