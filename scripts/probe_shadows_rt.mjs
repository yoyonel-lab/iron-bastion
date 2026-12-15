#!/usr/bin/env node
/**
 * Multi-threaded 16 SPP BVH Raytraced Shadow Ground-Truth Probe.
 * Extracts live opaque WebGL2 scene triangles via CDP, builds a flat zero-GC BVH
 * (src/core/triangleBvh.js), traces 16 SPP (4x4 AA) shadow ground truth across
 * worker_threads + SharedArrayBuffer, and computes dual-calibrated PBR/Water
 * Boundary MAE, Boundary Error (±3 px), and Thin-Shadow Lost metrics.
 *
 * Usage: task probe:shadows:rt
 *   CLI_ARGS="--spp=16 --workers=8 --gpu=vulkan --bench-1t"
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildTriangleBvh, TRI_FLAG_SOLID } from '../src/core/triangleBvh.js';
import {
  getFreePort,
  startStaticServer,
  openSession,
  waitForGame,
  waitFrames,
  captureScreenshot,
} from './lib/cdp.mjs';
import {
  packBvhToSharedBuffers,
  renderBvhShadowParallel,
  evaluateBoundaryMetrics,
  decodePngRgb,
  encodePngRgb,
  renderRt16PreviewRgb,
} from './lib/bvhShadowRt.mjs';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith('--'))
    .map((a) => {
      const [k, v] = a.slice(2).split('=');
      return [k, v === undefined ? true : v];
    })
);

const W = 640;
const H = 360;
const SPP = Math.max(1, Number.parseInt(args.spp || '16', 10) || 16);
const SPP_GRID = Math.max(1, Math.round(Math.sqrt(SPP)));
const WORKERS = Math.max(1, Number.parseInt(args.workers || String(Math.min(os.cpus().length, 10)), 10) || 4);
const GPU = String(args.gpu || 'vulkan');
const BENCH_1T = Boolean(args['bench-1t']);
const OUT_DIR = path.resolve(process.env.OUT_DIR || String(args.out || 'artifacts/shadows-rt'));

const S1_HERO_VIEWS = [
  { name: 's1_01_oilrig_v0', kind: 'oilrig', idx: 0, off: [24, 29, 28, 12], bbox: [60, 40, 520, 355] },
  { name: 's1_02_oilrig_v1', kind: 'oilrig', idx: 1, off: [24, 29, 28, 12], bbox: [90, 35, 540, 355] },
  { name: 's1_03_bastion', kind: 'bastion', idx: 1, off: [-24, 22, 24, 10], bbox: [120, 35, 590, 355] },
];

async function extractOpaqueSceneBvh(evalJS, periodic = true) {
  const payload = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const isOpaque = (m) => {
      if (!m || m.customProgramCacheKey?.() === 'ocean-ggx-v4-refl' || m.userData?.shadowCaster === false ||
          m.isMeshBasicMaterial || m.isShaderMaterial || m.isLineBasicMaterial) return false;
      return !m.transparent && (m.opacity === undefined || m.opacity >= 0.99);
    };
    const out = [];
    const pushMesh = (mesh, mat4, zShift) => {
      const geo = mesh.geometry;
      const pos = geo?.attributes?.position;
      if (!pos) return;
      const norm = geo.attributes.normal;
      const idx = geo.index;
      const e = mat4.elements;
      const tx = (x, y, z) => e[0]*x + e[4]*y + e[8]*z + e[12];
      const ty = (x, y, z) => e[1]*x + e[5]*y + e[9]*z + e[13];
      const tz = (x, y, z) => e[2]*x + e[6]*y + e[10]*z + e[14] + zShift;
      const tn = (x, y, z) => {
        const rx = e[0]*x + e[4]*y + e[8]*z, ry = e[1]*x + e[5]*y + e[9]*z, rz = e[2]*x + e[6]*y + e[10]*z;
        const l = Math.hypot(rx, ry, rz) || 1;
        return [rx/l, ry/l, rz/l];
      };
      const triCount = ((idx ? idx.count : pos.count) / 3) | 0;
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t*3) : t*3, i1 = idx ? idx.getX(t*3+1) : t*3+1, i2 = idx ? idx.getX(t*3+2) : t*3+2;
        const ax = tx(pos.getX(i0), pos.getY(i0), pos.getZ(i0)), ay = ty(pos.getX(i0), pos.getY(i0), pos.getZ(i0)), az = tz(pos.getX(i0), pos.getY(i0), pos.getZ(i0));
        const bx = tx(pos.getX(i1), pos.getY(i1), pos.getZ(i1)), by = ty(pos.getX(i1), pos.getY(i1), pos.getZ(i1)), bz = tz(pos.getX(i1), pos.getY(i1), pos.getZ(i1));
        const cx = tx(pos.getX(i2), pos.getY(i2), pos.getZ(i2)), cy = ty(pos.getX(i2), pos.getY(i2), pos.getZ(i2)), cz = tz(pos.getX(i2), pos.getY(i2), pos.getZ(i2));
        let n0, n1, n2;
        if (norm) {
          n0 = tn(norm.getX(i0), norm.getY(i0), norm.getZ(i0));
          n1 = tn(norm.getX(i1), norm.getY(i1), norm.getZ(i1));
          n2 = tn(norm.getX(i2), norm.getY(i2), norm.getZ(i2));
        } else {
          const fx = (by-ay)*(cz-az) - (bz-az)*(cy-ay), fy = (bz-az)*(cx-ax) - (bx-ax)*(cz-az), fz = (bx-ax)*(cy-ay) - (by-ay)*(cx-ax);
          const fl = Math.hypot(fx, fy, fz) || 1;
          n0 = n1 = n2 = [fx/fl, fy/fl, fz/fl];
        }
        out.push(ax, ay, az, bx, by, bz, cx, cy, cz, n0[0], n0[1], n0[2], n1[0], n1[1], n1[2], n2[0], n2[1], n2[2]);
      }
    };
    const tmpM = g.camera.matrixWorld.clone(), tmpI = g.camera.matrixWorld.clone();
    const sc = g.scene || g.boss?.root?.parent || g.arwing?.shipRoot?.parent;
    sc.updateMatrixWorld(true);
    const visit = (n) => {
      if (!n || !n.visible) return;
      if (n.isMesh && n.userData?.shadowCaster !== false) {
        const mat = Array.isArray(n.material) ? n.material[0] : n.material;
        if (isOpaque(mat)) {
          if (n.isInstancedMesh) {
            for (let k = 0; k < n.count; k++) {
              n.getMatrixAt(k, tmpI);
              tmpM.multiplyMatrices(n.matrixWorld, tmpI);
              pushMesh(n, tmpM, 0);
              if (${periodic ? 'true' : 'false'} && tmpM.elements[14] > -55) pushMesh(n, tmpM, -355);
            }
          } else {
            pushMesh(n, n.matrixWorld, 0);
            if (${periodic ? 'true' : 'false'} && n.matrixWorld.elements[14] > -55 && n.matrixWorld.elements[14] < 60) {
              pushMesh(n, n.matrixWorld, -355);
            }
          }
        }
      }
      for (const ch of n.children || []) visit(ch);
    };
    visit(sc);
    const f32 = new Float32Array(out), u8 = new Uint8Array(f32.buffer), parts = [];
    for (let i = 0; i < u8.length; i += 8192) parts.push(String.fromCharCode(...u8.subarray(i, i + 8192)));
    return { triCount: (out.length / 18) | 0, b64: btoa(parts.join('')) };
  })()`);

  const buf = Buffer.from(payload.b64, 'base64');
  const f32 = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const count = payload.triCount;
  const v0 = new Float32Array(count * 3);
  const v1 = new Float32Array(count * 3);
  const v2 = new Float32Array(count * 3);
  const norm = new Float32Array(count * 3);
  const vNorms = new Float32Array(count * 9);
  const flags = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const s = i * 18,
      o = i * 3,
      no = i * 9;
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [
      f32[s],
      f32[s + 1],
      f32[s + 2],
      f32[s + 3],
      f32[s + 4],
      f32[s + 5],
      f32[s + 6],
      f32[s + 7],
      f32[s + 8],
    ];
    [v0[o], v0[o + 1], v0[o + 2]] = [ax, ay, az];
    [v1[o], v1[o + 1], v1[o + 2]] = [bx, by, bz];
    [v2[o], v2[o + 1], v2[o + 2]] = [cx, cy, cz];
    const fx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const fy = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const fz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const fl = Math.hypot(fx, fy, fz) || 1;
    [norm[o], norm[o + 1], norm[o + 2]] = [fx / fl, fy / fl, fz / fl];
    for (let k = 0; k < 9; k++) vNorms[no + k] = f32[s + 9 + k];
    flags[i] = TRI_FLAG_SOLID;
  }
  const t0 = performance.now();
  const bvh = buildTriangleBvh({ v0, v1, v2, norm, flags, count });
  return {
    triCount: count,
    bvhBuildMs: Math.round(performance.now() - t0),
    packed: packBvhToSharedBuffers(bvh, vNorms),
  };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const port = await getFreePort();
  const srv = await startStaticServer(port);
  let session = null;
  try {
    session = await openSession(
      `http://127.0.0.1:${port}/index.html?capture=1`,
      'RT_PROBE',
      { width: W, height: H },
      { gpu: GPU }
    );
    await waitForGame(session.evalJS);

    await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.startMission({ startLevel: 1, jumpToBoss: false });
      g.state.invulnTimer = 9999; g.state.phaseInvulnTimer = 0;
      for (let i = 0; i < 15; i++) g.stepDeterministicFrame(1, false);
      g.stepDeterministicFrame(1, true);
      g.arwing.shipRoot.visible = false;
      for (const s of g.arenas?.allEnemySlots || []) if (s.mesh) s.mesh.visible = false;
      for (const s of g.arenas?.allRingSlots || []) if (s.mesh) s.mesh.visible = false;
      for (const el of document.querySelectorAll('div')) {
        if (el.id && el.id !== 'game-container' && !el.querySelector('canvas')) el.style.display = 'none';
      }
    })()`);

    const { triCount, bvhBuildMs, packed } = await extractOpaqueSceneBvh(session.evalJS, true);
    const report = {
      ok: true,
      spp: SPP_GRID * SPP_GRID,
      workers: WORKERS,
      resolution: `${W}x${H}`,
      triCount,
      bvhBuildMs,
      views: [],
    };

    for (const v of S1_HERO_VIEWS) {
      const camInfo = await session.evalJS(`(() => {
        const g = window.__IRON_BASTION__;
        const matches = g.sceneryList.filter((s) => s.kind === '${v.kind}' && !s.approachCleared);
        const s = matches[${v.idx}] || matches[0];
        const p = s.currPos || s.mesh.position;
        g.camera.position.set(p.x + ${v.off[0]}, p.y + ${v.off[1]}, p.z + ${v.off[2]});
        g.camera.lookAt(p.x, p.y + ${v.off[3]}, p.z);
        g.camera.updateMatrixWorld(true);
        g.settings.staticShadowMode = 2;
        g.settings.staticShadowStrength = 0.78;
        g.settings.waterShadowStrength = 1.0;
        g.settings.waterSwellHeight = 0.0;
        g.settings.cloudMode = 0;
        g.applySettings(false);
        const sc = g.scene || g.boss?.root?.parent || g.arwing?.shipRoot?.parent;
        if (sc?.fog) { sc.fog.near = 9999; sc.fog.far = 10000; }
        g.setAoDebug(false);
        g.setShadowDebug(true);
        g.staticShadows.update({ state: g.state, boss: g.boss, canyonBoss: g.canyonBoss, boaBoss: g.boaBoss, camera: g.camera, forceBake: true });
        g.renderer.setRenderTarget(null);
        g.renderer.render(sc, g.camera);
        const e = g.camera.matrixWorld.elements;
        return {
          pos: [e[12], e[13], e[14]],
          right: [e[0], e[1], e[2]],
          up: [e[4], e[5], e[6]],
          forward: [-e[8], -e[9], -e[10]],
          tanHalfFovY: Math.tan((g.camera.fov * Math.PI) / 360),
          aspect: g.camera.aspect,
        };
      })()`);

      await waitFrames(session.call, 2);
      const glPath = await captureScreenshot(session.call, OUT_DIR, `${v.name}_gl.png`);
      let singleThreadMs = null;
      if (BENCH_1T && v.name === 's1_01_oilrig_v0') {
        const r1 = await renderBvhShadowParallel(packed, camInfo, {
          width: W,
          height: H,
          sppGrid: SPP_GRID,
          workers: 1,
        });
        singleThreadMs = Math.round(r1.ms);
      }
      const rt = await renderBvhShadowParallel(packed, camInfo, {
        width: W,
        height: H,
        sppGrid: SPP_GRID,
        workers: WORKERS,
      });
      const { rgb } = decodePngRgb(fs.readFileSync(glPath));
      const { errRgb, metrics } = evaluateBoundaryMetrics(rgb, rt.lit, rt.valid, rt.mesh, W, H, v.bbox);

      fs.writeFileSync(
        path.join(OUT_DIR, `${v.name}_rt16.png`),
        encodePngRgb(renderRt16PreviewRgb(rt.lit, rt.valid, W, H), W, H)
      );
      fs.writeFileSync(path.join(OUT_DIR, `${v.name}_err.png`), encodePngRgb(errRgb, W, H));

      report.views.push({
        name: v.name,
        rtMs: Math.round(rt.ms),
        singleThreadMs,
        speedup: singleThreadMs ? Math.round((singleThreadMs / rt.ms) * 100) / 100 : null,
        ...metrics,
      });
    }

    fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (session) await session.close();
    if (typeof srv === 'function') srv();
    else srv?.close?.();
  }
}

await main();
process.exit(0);
