#!/usr/bin/env node
/**
 * Campaign BVH Raytraced Ground Truth vs Live WebGL2 ISO-BVH Shadow Engine Probe
 * (`task probe:shadows:rt-campaign`).
 *
 * Compares BVH 3D Raytraced Ground Truth (`renderBvhShadowParallel`, exact opaque triangles + water)
 * against live WebGL2 ISO-BVH Shadow Mask across `replays/campaign.ibr2` (S1 -> S2 -> S3, 262 s).
 * Defaults: 640x360 @ 4 SPP (2 Hz, STEP_TICKS=30) with auto 16 SPP reshoot on divergent frames
 * (override STEP_TICKS=15 for 4 Hz, START_TICK/END_TICK for targeted windows).
 *
 * Outputs:
 *   - `shadow_rt_campaign_curve.svg`: continuous GT vs WebGL2 Shadowed % + Mismatch % + transitions
 *   - `shadow_rt_campaign_report.json`: full 4 Hz telemetry
 *   - `diff_*.png`: 3-panel side-by-side proof plates (WebGL2 | BVH GT | Diff Heatmap) for top divergent frames
 *
 * Usage: OUT_DIR=/tmp/iron-bastion-rt-campaign node scripts/probe_shadow_rt_campaign.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildTriangleBvh, TRI_FLAG_SOLID } from '../src/core/triangleBvh.js';
import { getFreePort, openSession, waitForGame, sleep } from './lib/cdp.mjs';
import { packBvhToSharedBuffers, renderBvhShadowParallel, encodePngRgb } from './lib/bvhShadowRt.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-rt-campaign';
const REPLAY_URL = process.env.REPLAY || 'replays/campaign.ibr2';
const STEP_TICKS = Math.max(1, Number.parseInt(process.env.STEP_TICKS || '30', 10) || 30);
const START_TICK = Math.max(0, Number.parseInt(process.env.START_TICK || '0', 10) || 0);
const END_TICK = Math.max(START_TICK, Number.parseInt(process.env.END_TICK || '16200', 10) || 16200);
const VIDEO_ARG = process.argv.find((a) => a.startsWith('--video='));
const VIDEO_OUT = VIDEO_ARG ? VIDEO_ARG.slice('--video='.length) : process.env.VIDEO_OUT || '';
const VIDEO_FPS = Math.max(1, Number.parseInt(process.env.VIDEO_FPS || '4', 10) || 4);
const W = Math.max(80, Number.parseInt(process.env.WIDTH || '640', 10) || 640);
const H = Math.max(45, Number.parseInt(process.env.HEIGHT || '360', 10) || 360);
const SPP = Math.max(1, Number.parseInt(process.env.SPP || '4', 10) || 4);
const SPP_GRID = Math.max(1, Math.round(Math.sqrt(SPP)));
const RESHOOT_SPP = Math.max(SPP, Number.parseInt(process.env.RESHOOT_SPP || '16', 10) || 16);
const RESHOOT_GRID = Math.max(1, Math.round(Math.sqrt(RESHOOT_SPP)));
const RESHOOT_THRESH = Number.parseFloat(process.env.RESHOOT_THRESH || '10') || 10;
const RESHOOT_MAX = Math.max(0, Number.parseInt(process.env.RESHOOT_MAX || '35', 10) || 35);
const WORKERS = Math.max(
  1,
  Number.parseInt(process.env.WORKERS || String(Math.min(os.cpus().length, 8)), 10) || 4
);
const PANEL_SCALE = W >= 640 ? 1 : 2;
const VIEWPORT = { width: Math.max(640, W), height: Math.max(360, H), mobile: false, touch: false };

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

const PAGE_HELPER_JS = `(() => {
  if (window.__RT_CAMP__) return true;
  const W = ${W};
  const H = ${H};
  const cvs = document.createElement('canvas');
  cvs.width = W;
  cvs.height = H;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });

  function calibrateLitLuma() {
    const g = window.__IRON_BASTION__;
    const prevStr = g.settings.staticShadowStrength;
    g.settings.staticShadowStrength = 0;
    g.setShadowDebug(true);
    g.staticShadows?.update?.({ state: g.state, boss: g.boss, canyonBoss: g.canyonBoss, boaBoss: g.boaBoss, camera: g.camera, forceBake: true });
    g.postfx.render();
    ctx.drawImage(g.renderer.domElement, 0, 0, W, H);
    const d = ctx.getImageData(0, 0, W, H).data;
    const lumas = [];
    for (let y = Math.floor(H * 0.45); y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = (y * W + x) * 4;
        const r = d[p], gr = d[p + 1], b = d[p + 2];
        if (Math.max(Math.abs(r - gr), Math.abs(gr - b), Math.abs(r - b)) <= 8) lumas.push((r + gr + b) / (3 * 255));
      }
    }
    lumas.sort((a, b) => a - b);
    const litRef = lumas.length ? lumas[Math.floor(lumas.length * 0.12)] : 0.62;
    g.settings.staticShadowStrength = prevStr;
    g.staticShadows?.update?.({ state: g.state, boss: g.boss, canyonBoss: g.canyonBoss, boaBoss: g.boaBoss, camera: g.camera, forceBake: true });
    return +litRef.toFixed(4);
  }

  function extractSceneTris() {
    const g = window.__IRON_BASTION__;
    const isOpaque = (m) => {
      if (!m || m.customProgramCacheKey?.() === 'ocean-ggx-v4-refl' || m.userData?.shadowCaster === false ||
          m.isMeshBasicMaterial || m.isShaderMaterial || m.isLineBasicMaterial) return false;
      return !m.transparent && (m.opacity === undefined || m.opacity >= 0.99);
    };
    const out = [];
    const pushMesh = (mesh, mat4) => {
      const geo = mesh.geometry;
      const pos = geo?.attributes?.position;
      if (!pos) return;
      const idx = geo.index;
      const e = mat4.elements;
      if (!geo.boundingBox) geo.computeBoundingBox();
      const bb = geo.boundingBox;
      if (bb) {
        const mn = bb.min, mx = bb.max;
        const zA = e[2] * mn.x, zB = e[2] * mx.x;
        const zC = e[6] * mn.y, zD = e[6] * mx.y;
        const zE = e[10] * mn.z, zF = e[10] * mx.z;
        const minZ = Math.min(zA, zB) + Math.min(zC, zD) + Math.min(zE, zF) + e[14];
        const maxZ = Math.max(zA, zB) + Math.max(zC, zD) + Math.max(zE, zF) + e[14];
        if (maxZ < -290 || minZ > 70) return;
      } else if (e[14] < -290 || e[14] > 70) {
        return;
      }
      const tx = (x, y, z) => e[0]*x + e[4]*y + e[8]*z + e[12];
      const ty = (x, y, z) => e[1]*x + e[5]*y + e[9]*z + e[13];
      const tz = (x, y, z) => e[2]*x + e[6]*y + e[10]*z + e[14];
      const triCount = ((idx ? idx.count : pos.count) / 3) | 0;
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t*3) : t*3, i1 = idx ? idx.getX(t*3+1) : t*3+1, i2 = idx ? idx.getX(t*3+2) : t*3+2;
        out.push(
          tx(pos.getX(i0), pos.getY(i0), pos.getZ(i0)), ty(pos.getX(i0), pos.getY(i0), pos.getZ(i0)), tz(pos.getX(i0), pos.getY(i0), pos.getZ(i0)),
          tx(pos.getX(i1), pos.getY(i1), pos.getZ(i1)), ty(pos.getX(i1), pos.getY(i1), pos.getZ(i1)), tz(pos.getX(i1), pos.getY(i1), pos.getZ(i1)),
          tx(pos.getX(i2), pos.getY(i2), pos.getZ(i2)), ty(pos.getX(i2), pos.getY(i2), pos.getZ(i2)), tz(pos.getX(i2), pos.getY(i2), pos.getZ(i2))
        );
      }
    };
    const tmpM = g.camera.matrixWorld.clone();
    const tmpI = g.camera.matrixWorld.clone();
    const sc = g.scene || g.boss?.root?.parent || g.arwing?.shipRoot?.parent;
    sc.updateMatrixWorld(true);
    const visit = (n) => {
      if (!n || !n.visible || n === g.arwing?.shipRoot) return;
      if (n.isMesh && n.userData?.shadowCaster !== false) {
        const hasOpaque = Array.isArray(n.material) ? n.material.some(isOpaque) : isOpaque(n.material);
        if (hasOpaque) {
          if (n.isInstancedMesh) {
            for (let k = 0; k < n.count; k++) {
              n.getMatrixAt(k, tmpI);
              tmpM.multiplyMatrices(n.matrixWorld, tmpI);
              pushMesh(n, tmpM);
            }
          } else {
            pushMesh(n, n.matrixWorld);
          }
        }
      }
      for (const ch of n.children || []) visit(ch);
    };
    visit(sc);
    const f32 = new Float32Array(out);
    const u8 = new Uint8Array(f32.buffer);
    const parts = [];
    for (let i = 0; i < u8.length; i += 8192) parts.push(String.fromCharCode(...u8.subarray(i, i + 8192)));
    return { b64: btoa(parts.join('')) };
  }

  function readFrameAndCam() {
    const g = window.__IRON_BASTION__;
    const cam = g.postfx?.getCamera?.() || g.camera;
    const sc = g.scene || g.boss?.root?.parent || g.arwing?.shipRoot?.parent;
    const dbg = g.staticShadows?.getDebugState?.() || {};
    const U = dbg.uniforms || {};
    cam.updateMatrixWorld(true);
    const e = cam.matrixWorld.elements;
    const camInfo = {
      pos: [e[12], e[13], e[14]],
      right: [e[0], e[1], e[2]],
      up: [e[4], e[5], e[6]],
      forward: [-e[8], -e[9], -e[10]],
      tanHalfFovY: Math.tan(((cam.fov || 60) * Math.PI) / 360),
      aspect: cam.aspect || W / H,
    };

    // Pure ISO-BVH render pass: no distFade, no fog, no postFX, no sky/VFX/Arwing, strength=1.0
    const prevFog = sc.fog;
    const prevBg = sc.background;
    const prevX = U.uStaticShadowParams?.value?.x ?? 0.72;
    const prevW = U.uStaticShadowParams?.value?.w ?? 0;
    const prevOptZ = U.uStaticShadowDebugOpt?.value?.z ?? 0;
    const prevTM = g.renderer.toneMapping;
    const hidden = [];
    const hideIfNonReceiver = (n) => {
      if (!n || !n.visible) return;
      if (n === g.arwing?.shipRoot) {
        hidden.push(n);
        n.visible = false;
        return;
      }
      if (n.isMesh || n.isPoints || n.isLine || n.isSprite) {
        const m = Array.isArray(n.material) ? n.material[0] : n.material;
        const isOcean = m?.customProgramCacheKey?.() === 'ocean-ggx-v4-refl';
        const isOpaquePbr = m && !m.transparent && (m.opacity === undefined || m.opacity >= 0.99) && !m.isMeshBasicMaterial && !m.isShaderMaterial && !m.isLineBasicMaterial;
        if (!isOcean && !isOpaquePbr) {
          hidden.push(n);
          n.visible = false;
          return;
        }
      }
      for (const ch of n.children || []) hideIfNonReceiver(ch);
    };
    try {
      hideIfNonReceiver(sc);
      sc.fog = null;
      sc.background = null;
      if (U.uStaticShadowParams?.value) {
        U.uStaticShadowParams.value.x = 1.0;
        U.uStaticShadowParams.value.w = 1.0;
      }
      if (U.uStaticShadowDebugOpt?.value) U.uStaticShadowDebugOpt.value.z = 1.0;
      g.renderer.toneMapping = 0; // NoToneMapping
      g.renderer.setRenderTarget(null);
      g.renderer.setClearColor(0x0b1120, 1);
      g.renderer.clear(true, true, false);
      g.renderer.render(sc, cam);
      ctx.drawImage(g.renderer.domElement, 0, 0, W, H);
    } finally {
      for (const n of hidden) n.visible = true;
      sc.fog = prevFog;
      sc.background = prevBg;
      g.renderer.toneMapping = prevTM;
      if (U.uStaticShadowParams?.value) {
        U.uStaticShadowParams.value.x = prevX;
        U.uStaticShadowParams.value.w = prevW;
      }
      if (U.uStaticShadowDebugOpt?.value) U.uStaticShadowDebugOpt.value.z = prevOptZ;
    }

    const d = ctx.getImageData(0, 0, W, H).data;
    const gray = new Uint8Array(W * H);
    for (let i = 0, p = 0; i < W * H; i++, p += 4) {
      const r = d[p], gr = d[p + 1], b = d[p + 2];
      gray[i] = Math.round((r + gr + b) / 3);
    }
    const gParts = [];
    for (let i = 0; i < gray.length; i += 8192) gParts.push(String.fromCharCode(...gray.subarray(i, i + 8192)));
    const st = g.state;
    const rep = g.getReplayStatus?.() || {};
    const sh = g.getStaticShadowStats?.() || {};
    const wfZ = g.jungleSceneryList?.waterfallRig?.currPos?.z ?? null;
    return {
      tick: rep.tick ?? Math.round((st.simTime || 0) * 60),
      t: +(st.simTime || 0).toFixed(2),
      lvl: st.level || 1,
      fsm: st.fsm?.current || '',
      py: +(st.plateauY || 0).toFixed(2),
      wfZ: wfZ !== null ? +wfZ.toFixed(1) : null,
      scrollZ: st.worldScrollZ || 0,
      bakes: sh.bakesTotal ?? 0,
      bakeMode: sh.lastBakeMode || 'none',
      ended: Boolean(rep.ended || st.fsm?.current === 'VICTORY'),
      camInfo,
      grayB64: btoa(gParts.join('')),
    };
  }

  window.__RT_CAMP__ = { calibrateLitLuma, extractSceneTris, readFrameAndCam };
  return true;
})()`;

function buildBvhFromFlatTris(tris) {
  const n = (tris.length / 9) | 0;
  const v0 = new Float32Array(n * 3);
  const v1 = new Float32Array(n * 3);
  const v2 = new Float32Array(n * 3);
  const norm = new Float32Array(n * 3);
  const vNorms = new Float32Array(n * 9);
  const flags = new Uint8Array(n);
  flags.fill(TRI_FLAG_SOLID);
  for (let i = 0; i < n; i++) {
    const o = i * 9;
    const p = i * 3;
    const [ax, ay, az] = [tris[o], tris[o + 1], tris[o + 2]];
    const [bx, by, bz] = [tris[o + 3], tris[o + 4], tris[o + 5]];
    const [cx, cy, cz] = [tris[o + 6], tris[o + 7], tris[o + 8]];
    v0[p] = ax;
    v0[p + 1] = ay;
    v0[p + 2] = az;
    v1[p] = bx;
    v1[p + 1] = by;
    v1[p + 2] = bz;
    v2[p] = cx;
    v2[p + 1] = cy;
    v2[p + 2] = cz;
    const [e1x, e1y, e1z] = [bx - ax, by - ay, bz - az];
    const [e2x, e2y, e2z] = [cx - ax, cy - ay, cz - az];
    const [fx, fy, fz] = [e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x];
    const fl = Math.hypot(fx, fy, fz) || 1;
    const [nx, ny, nz] = [fx / fl, fy / fl, fz / fl];
    norm[p] = nx;
    norm[p + 1] = ny;
    norm[p + 2] = nz;
    vNorms[o] = vNorms[o + 3] = vNorms[o + 6] = nx;
    vNorms[o + 1] = vNorms[o + 4] = vNorms[o + 7] = ny;
    vNorms[o + 2] = vNorms[o + 5] = vNorms[o + 8] = nz;
  }
  const raw = buildTriangleBvh({ v0, v1, v2, norm, flags, count: n });
  return packBvhToSharedBuffers(raw, vNorms);
}

function compareFrame(gray, litOut, validOut, threshByte) {
  let [valid, gtSh, glSh, shInter, shUnion, mismatch, falseSh, falseLit, absErrSum] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < W * H; i++) {
    if (!validOut[i]) continue;
    valid++;
    absErrSum += Math.abs(gray[i] - litOut[i]);
    const g = litOut[i] < 128 ? 1 : 0;
    const l = gray[i] < threshByte ? 1 : 0;
    gtSh += g;
    glSh += l;
    shInter += g & l;
    shUnion += g | l;
    mismatch += g ^ l;
    falseSh += l & (g ^ 1);
    falseLit += g & (l ^ 1);
  }
  const denom = Math.max(1, valid);
  const gtShadowedPct = +((100 * gtSh) / denom).toFixed(2);
  const glShadowedPct = +((100 * glSh) / denom).toFixed(2);
  const mismatchPct = +((100 * mismatch) / denom).toFixed(2);
  return {
    validPx: valid,
    gtShadowedPct,
    glShadowedPct,
    deltaShadowedPct: +(glShadowedPct - gtShadowedPct).toFixed(2),
    mismatchPct,
    matchPct: +(100 - mismatchPct).toFixed(2),
    shadowMaePct: +((100 * absErrSum) / (denom * 255)).toFixed(2),
    shadowIouPct: shUnion > 0 ? +((100 * shInter) / shUnion).toFixed(2) : 100,
    falseShadowPct: +((100 * falseSh) / denom).toFixed(2),
    falseLitPct: +((100 * falseLit) / denom).toFixed(2),
  };
}

function renderDiffPlateRgb(gray, litOut, validOut, threshByte, scale = 2) {
  const pw = W * scale;
  const ph = H * scale;
  const totalW = pw * 3;
  const rgb = new Uint8Array(totalW * ph * 3);
  const putBlock = (panel, x, y, r, g, b) => {
    const bx = panel * pw + x * scale;
    const by = y * scale;
    for (let dy = 0; dy < scale; dy++) {
      for (let dx = 0; dx < scale; dx++) {
        const o = ((by + dy) * totalW + (bx + dx)) * 3;
        rgb[o] = r;
        rgb[o + 1] = g;
        rgb[o + 2] = b;
      }
    }
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const gVal = gray[i];
      putBlock(0, x, y, gVal, gVal, gVal);
      if (!validOut[i]) {
        putBlock(1, x, y, 20, 32, 54);
        putBlock(2, x, y, 15, 23, 42);
        continue;
      }
      const isGtSh = litOut[i] < 128;
      const isGlSh = gVal < threshByte;
      const gtCol = Math.round(68 + (litOut[i] / 255) * 162);
      putBlock(1, x, y, gtCol, gtCol, gtCol);
      if (isGtSh === isGlSh) putBlock(2, x, y, 34, 197, 94);
      else if (isGlSh) putBlock(2, x, y, 244, 63, 94);
      else putBlock(2, x, y, 56, 189, 248);
    }
  }
  return { rgb, width: totalW, height: ph };
}

function writeDiffPlatePng(outPath, gray, litOut, validOut, threshByte) {
  const { rgb, width, height } = renderDiffPlateRgb(gray, litOut, validOut, threshByte, PANEL_SCALE);
  fs.writeFileSync(outPath, encodePngRgb(rgb, width, height));
}

function startFfmpegPipe(videoPath, width, height, fps) {
  const proc = spawn(
    'ffmpeg',
    [
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      `${width}x${height}`,
      '-r',
      String(fps),
      '-i',
      'pipe:0',
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      videoPath,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] }
  );
  proc.stderr.on('data', (chunk) => {
    proc._errBuf = (proc._errBuf || '') + chunk.toString();
  });
  return proc;
}

function buildComparisonSvg(samples) {
  const SW = 1600;
  const SH = 760;
  const ML = 70;
  const MR = 30;
  const PW = SW - ML - MR;
  const maxT = Math.max(1, samples[samples.length - 1]?.t || 1);
  const xFn = (t) => ML + (t / maxT) * PW;
  const p1 = { y: 95, h: 290 };
  const p2 = { y: 445, h: 245 };
  const y1 = (v) => p1.y + p1.h - (Math.min(100, Math.max(0, v)) / 100) * p1.h;
  const y2 = (v) => p2.y + p2.h - (Math.min(60, Math.max(0, v)) / 60) * p2.h;
  const poly = (fn) => samples.map((s) => `${xFn(s.t).toFixed(1)},${fn(s).toFixed(1)}`).join(' ');

  const xTicks = [];
  for (let t = 0; t <= maxT; t += 20) {
    const x = xFn(t).toFixed(1);
    xTicks.push(
      `<line x1="${x}" y1="${p1.y}" x2="${x}" y2="${p2.y + p2.h}" stroke="#1e293b"/>` +
        `<text x="${x}" y="${p2.y + p2.h + 20}" fill="#94a3b8" font-size="11" text-anchor="middle">${t}s</text>`
    );
  }
  const hz = (60 / STEP_TICKS).toFixed(STEP_TICKS % 60 === 0 ? 0 : 1);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SW} ${SH}" width="${SW}" height="${SH}" style="background:#0b1120;font-family:Inter,system-ui,sans-serif">
  <rect width="${SW}" height="${SH}" fill="#0b1120"/>
  <text x="${ML}" y="34" fill="#f8fafc" font-size="20" font-weight="700">Iron Bastion — BVH Raytraced Ground Truth (${W}×${H} · ${SPP}→${RESHOOT_SPP} SPP) vs WebGL2 ISO-BVH · ${hz} Hz (${samples.length} frames)</text>
  <text x="${ML}" y="56" fill="#94a3b8" font-size="12">Panneau 1 : <tspan fill="#34d399">━ BVH Ground Truth Shadowed %</tspan>   <tspan fill="#38bdf8">━ WebGL2 Shadowed %</tspan> · Panneau 2 : <tspan fill="#fb7185">━ Pixel Mismatch % (GT ≠ WebGL2)</tspan>   <tspan fill="#f43f5e">┄ Seuil 20%</tspan></text>
  ${xTicks.join('\n  ')}
  <rect x="${ML}" y="${p1.y}" width="${PW}" height="${p1.h}" fill="none" stroke="#334155"/>
  <polyline points="${poly((s) => y1(s.gtShadowedPct))}" fill="none" stroke="#34d399" stroke-width="2"/>
  <polyline points="${poly((s) => y1(s.glShadowedPct))}" fill="none" stroke="#38bdf8" stroke-width="1.6" stroke-opacity="0.9"/>
  <text x="${ML - 8}" y="${p1.y + 12}" fill="#cbd5e1" font-size="11" text-anchor="end">100%</text>
  <text x="${ML - 8}" y="${y1(50).toFixed(1)}" fill="#94a3b8" font-size="11" text-anchor="end">50%</text>
  <text x="${ML - 8}" y="${p1.y + p1.h}" fill="#cbd5e1" font-size="11" text-anchor="end">0%</text>

  <rect x="${ML}" y="${p2.y}" width="${PW}" height="${p2.h}" fill="none" stroke="#334155"/>
  <line x1="${ML}" y1="${y2(20).toFixed(1)}" x2="${SW - MR}" y2="${y2(20).toFixed(1)}" stroke="#f43f5e" stroke-dasharray="5,4"/>
  <polyline points="${poly((s) => y2(s.mismatchPct))}" fill="none" stroke="#fb7185" stroke-width="1.8"/>
  <text x="${ML - 8}" y="${p2.y + 12}" fill="#cbd5e1" font-size="11" text-anchor="end">60%</text>
  <text x="${ML - 8}" y="${y2(20).toFixed(1)}" fill="#fb7185" font-size="11" text-anchor="end">20%</text>
  <text x="${ML - 8}" y="${p2.y + p2.h}" fill="#cbd5e1" font-size="11" text-anchor="end">0%</text>
</svg>`;
}

async function evaluateStep(session, ctx) {
  const frame = await session.evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.setShadowDebug(true);
    g.stepDeterministicFrame(${STEP_TICKS}, true);
    return window.__RT_CAMP__.readFrameAndCam();
  })()`);
  const gray = Buffer.from(frame.grayB64, 'base64');
  const ext = await session.evalJS(`window.__RT_CAMP__.extractSceneTris()`);
  const buf = Buffer.from(ext.b64, 'base64');
  const tris = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const packed = buildBvhFromFlatTris(tris);
  const traceOpts = { plateauY: frame.py, width: W, height: H, workers: WORKERS };
  let rt = await renderBvhShadowParallel(packed, frame.camInfo, { ...traceOpts, sppGrid: SPP_GRID });
  let usedSpp = SPP_GRID * SPP_GRID;
  let cmp = compareFrame(gray, rt.lit, rt.valid, ctx.threshByte);
  const isVeil = frame.fsm === 'STAGE_WARP' || frame.fsm === 'STAGE_INTRO';
  const isDivergent =
    !isVeil && (cmp.mismatchPct >= RESHOOT_THRESH || Math.abs(cmp.deltaShadowedPct) >= RESHOOT_THRESH);
  if (isDivergent && RESHOOT_GRID > SPP_GRID && ctx.reshootCount < RESHOOT_MAX) {
    rt = await renderBvhShadowParallel(packed, frame.camInfo, { ...traceOpts, sppGrid: RESHOOT_GRID });
    usedSpp = RESHOOT_GRID * RESHOOT_GRID;
    cmp = compareFrame(gray, rt.lit, rt.valid, ctx.threshByte);
    ctx.reshootCount++;
  }
  if (ctx.ff?.stdin?.writable) {
    const { rgb } = renderDiffPlateRgb(gray, rt.lit, rt.valid, ctx.threshByte, PANEL_SCALE);
    if (ctx.headerRgb) ctx.ff.stdin.write(ctx.headerRgb);
    ctx.ff.stdin.write(rgb);
  }
  const row = {
    tick: frame.tick,
    t: frame.t,
    lvl: frame.lvl,
    fsm: frame.fsm,
    py: frame.py,
    wfZ: frame.wfZ,
    bakeMode: frame.bakeMode,
    spp: usedSpp,
    ...cmp,
  };
  ctx.samples.push(row);
  maybeSaveDivergentPlate(isDivergent, frame, gray, rt, row, usedSpp, ctx);
  return frame;
}

function maybeSaveDivergentPlate(isDivergent, frame, gray, rt, row, usedSpp, ctx) {
  if (!isDivergent || ctx.savedPlates.length >= 24) return;
  const lastT = ctx.savedPlates.length ? ctx.savedPlates[ctx.savedPlates.length - 1].t : -99;
  if (frame.t - lastT < 2.0) return;
  const file = `diff_s${frame.lvl}_t${String(Math.round(frame.t)).padStart(3, '0')}s_${frame.fsm.toLowerCase()}_${usedSpp}spp.png`;
  writeDiffPlatePng(path.join(outDir, file), gray, rt.lit, rt.valid, ctx.threshByte);
  ctx.savedPlates.push({ file, ...row });
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  try {
    session = await openSession(`http://127.0.0.1:${port}/index.html?capture=1`, 'RT_CAMPAIGN', VIEWPORT, {
      gpu: 'vulkan',
    });
    await waitForGame(session.evalJS);
    await session.evalJS(PAGE_HELPER_JS);
    const litRefLuma = 1.0;
    const threshByte = 128;
    await session.evalJS(`(async () => {
      const g = window.__IRON_BASTION__;
      document.querySelectorAll('#hud, .hud-root, #comms-box, #boss-hud, #controls-hint, #fps-counter').forEach((el) => { el.style.display = 'none'; });
      await g.loadReplayFromUrl(${JSON.stringify(REPLAY_URL)}, { startTick: ${START_TICK} });
      g.stepDeterministicFrame(15, true);
      await g.staticShadows?.whenWaterSoftShadowReady?.();
    })()`);

    const maxSteps = Math.max(1, Math.ceil((END_TICK - START_TICK) / STEP_TICKS));
    const outW = W * PANEL_SCALE * 3;
    const outH = H * PANEL_SCALE;
    const headerRgbPath = process.env.VIDEO_HEADER_RGB || '';
    const headerRgb = headerRgbPath && fs.existsSync(headerRgbPath) ? fs.readFileSync(headerRgbPath) : null;
    const headerH = headerRgb ? Math.round(headerRgb.length / (outW * 3)) : 0;
    const ff = VIDEO_OUT ? startFfmpegPipe(VIDEO_OUT, outW, outH + headerH, VIDEO_FPS) : null;
    const ffDone = ff ? new Promise((resolve) => ff.once('close', resolve)) : null;
    const ctx = { samples: [], savedPlates: [], reshootCount: 0, threshByte, ff, headerRgb };
    const tStart = Date.now();

    for (let step = 0; step < maxSteps; step++) {
      const frame = await evaluateStep(session, ctx);
      if ((step + 1) % 50 === 0 || frame.ended) {
        const elapsed = ((Date.now() - tStart) / 1000).toFixed(0);
        console.error(
          `[rt-campaign] ${step + 1}/${maxSteps} t=${frame.t}s S${frame.lvl} ${frame.fsm} reshoots16=${ctx.reshootCount} elapsed=${elapsed}s`
        );
      }
      if (frame.ended) break;
    }
    if (ff) {
      ff.stdin.end();
      await ffDone;
    }

    const { samples, savedPlates, reshootCount } = ctx;
    const avgMatch = +(samples.reduce((a, x) => a + x.matchPct, 0) / Math.max(1, samples.length)).toFixed(2);
    const avgMismatch = +(100 - avgMatch).toFixed(2);
    const worst = [...samples]
      .filter((s) => s.fsm !== 'STAGE_WARP' && s.fsm !== 'BOSS_DEFEATED' && s.fsm !== 'STAGE_INTRO')
      .sort((a, b) => b.mismatchPct - a.mismatchPct)
      .slice(0, 15);

    const svgPath = path.join(outDir, 'shadow_rt_campaign_curve.svg');
    const jsonPath = path.join(outDir, 'shadow_rt_campaign_report.json');
    fs.writeFileSync(svgPath, buildComparisonSvg(samples));
    fs.writeFileSync(
      jsonPath,
      JSON.stringify(
        {
          replay: REPLAY_URL,
          width: W,
          height: H,
          spp: SPP,
          reshootSpp: RESHOOT_SPP,
          reshootCount,
          stepTicks: STEP_TICKS,
          litRefLuma,
          avgMatch,
          avgMismatch,
          savedPlates,
          worst,
          samples,
        },
        null,
        2
      )
    );
    console.log(
      JSON.stringify(
        {
          outDir,
          svgPath,
          count: samples.length,
          width: W,
          height: H,
          spp: SPP,
          reshootCount,
          avgMatch,
          avgMismatch,
          savedPlates: savedPlates.length,
          worst: worst.slice(0, 8),
          errors: session.errors.length,
        },
        null,
        2
      )
    );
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
