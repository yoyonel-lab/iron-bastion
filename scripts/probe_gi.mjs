#!/usr/bin/env node
/**
 * Formal WebGL2 Precomputed GI probe (`task probe:gi`, served via `./scripts/serve.sh` ISO `task play`).
 * Verifies:
 *  - 0-DC/frame `uGiSliceLut` + `5×4×192 RGBA16F` (`32.0 KiB`) curvilinear GI shader on S1, S2, S3
 *  - Pixel-level SSIM, CIE-Lab ΔE, FLIP-like multi-scale perceptual difference (`GI Off` vs `GI 1B` vs `GI 2B`)
 *  - Zero WebGL shader/runtime errors, zero wrap-seam discontinuity
 *  - Lazy `F7` GI Inspector (live BVH GT `ΔE`, 3D probe overlay, 5-cycle open/close anti-leak check)
 *  - Crisp inspectable PNGs saved to `OUT_DIR`
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { getFreePort, openSession, waitForGame, captureScreenshot, waitFrames, sleep } from './lib/cdp.mjs';
import { GI_AO_AUDIT_SPEC, analyzeGiAoQuad } from './lib/gi_ao_audit.mjs';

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
      // wait
    }
    await sleep(100);
  }
  proc.kill();
  throw new Error(`serve.sh failed on port ${port}`);
}

function srgbToLinear(c) {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function rgbToLab(r8, g8, b8) {
  const r = srgbToLinear(r8);
  const g = srgbToLinear(g8);
  const b = srgbToLinear(b8);
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function evalSsimBlock(lumaA, lumaB, w, bx, by, c1, c2) {
  let ma = 0;
  let mb = 0;
  for (let dy = 0; dy < 8; dy++) {
    const row = (by + dy) * w + bx;
    for (let dx = 0; dx < 8; dx++) {
      ma += lumaA[row + dx];
      mb += lumaB[row + dx];
    }
  }
  ma /= 64;
  mb /= 64;
  let va = 0;
  let vb = 0;
  let cov = 0;
  for (let dy = 0; dy < 8; dy++) {
    const row = (by + dy) * w + bx;
    for (let dx = 0; dx < 8; dx++) {
      const da = lumaA[row + dx] - ma;
      const db = lumaB[row + dx] - mb;
      va += da * da;
      vb += db * db;
      cov += da * db;
    }
  }
  va /= 63;
  vb /= 63;
  cov /= 63;
  return ((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma * ma + mb * mb + c1) * (va + vb + c2));
}

function computeWindowedSsim(lumaA, lumaB, w, h) {
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  let sum = 0;
  let blocks = 0;
  for (let by = 0; by <= h - 8; by += 8) {
    for (let bx = 0; bx <= w - 8; bx += 8) {
      sum += evalSsimBlock(lumaA, lumaB, w, bx, by, c1, c2);
      blocks++;
    }
  }
  return blocks > 0 ? sum / blocks : 1;
}

function computeSobelMag(luma, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const gx =
        -luma[(y - 1) * w + (x - 1)] +
        luma[(y - 1) * w + (x + 1)] -
        2 * luma[y * w + (x - 1)] +
        2 * luma[y * w + (x + 1)] -
        luma[(y + 1) * w + (x - 1)] +
        luma[(y + 1) * w + (x + 1)];
      const gy =
        -luma[(y - 1) * w + (x - 1)] -
        2 * luma[(y - 1) * w + x] -
        luma[(y - 1) * w + (x + 1)] +
        luma[(y + 1) * w + (x - 1)] +
        2 * luma[(y + 1) * w + x] +
        luma[(y + 1) * w + (x + 1)];
      out[y * w + x] = Math.hypot(gx, gy) / 1020;
    }
  }
  return out;
}

/** Computes windowed SSIM, CIE-Lab ΔE, and FLIP-style edge+chroma perceptual error between two RGBA buffers. */
function compareFramesPerceptual(bufA, bufB, w, h) {
  const n = w * h;
  const lumaA = new Float32Array(n);
  const lumaB = new Float32Array(n);
  let deltaESum = 0;
  let deltaEMax = 0;
  let lumaDiffSum = 0;
  let meanLumaA = 0;
  let meanLumaB = 0;
  const flipVals = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const ra = bufA[o];
    const ga = bufA[o + 1];
    const ba = bufA[o + 2];
    const rb = bufB[o];
    const gb = bufB[o + 1];
    const bb = bufB[o + 2];
    lumaA[i] = 0.2126 * ra + 0.7152 * ga + 0.0722 * ba;
    lumaB[i] = 0.2126 * rb + 0.7152 * gb + 0.0722 * bb;
    meanLumaA += lumaA[i];
    meanLumaB += lumaB[i];
    lumaDiffSum += Math.abs(lumaA[i] - lumaB[i]);
    const la = rgbToLab(ra, ga, ba);
    const lb = rgbToLab(rb, gb, bb);
    const dE = Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
    deltaESum += dE;
    if (dE > deltaEMax) deltaEMax = dE;
    flipVals[i] = Math.min(1, dE / 100);
  }

  const gradA = computeSobelMag(lumaA, w, h);
  const gradB = computeSobelMag(lumaB, w, h);
  let flipSum = 0;
  for (let i = 0; i < n; i++) {
    const fEdge = Math.min(1, Math.abs(gradA[i] - gradB[i]) * 2.5);
    const fComb = 1 - (1 - flipVals[i]) * (1 - 0.5 * fEdge);
    flipVals[i] = fComb;
    flipSum += fComb;
  }
  flipVals.sort();
  const ssim = computeWindowedSsim(lumaA, lumaB, w, h);
  return {
    ssim: +ssim.toFixed(4),
    meanDeltaE: +(deltaESum / n).toFixed(2),
    maxDeltaE: +deltaEMax.toFixed(2),
    flipMean: +(flipSum / n).toFixed(4),
    flipP95: +flipVals[Math.floor(n * 0.95)].toFixed(4),
    meanLumaA: +(meanLumaA / n).toFixed(1),
    meanLumaB: +(meanLumaB / n).toFixed(1),
    meanAbsLumaDiff: +(lumaDiffSum / n).toFixed(2),
  };
}

async function setGiAndRender(evalJS, mode, debug = 0, intensity = 1.0) {
  return evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.settings.giMode = ${mode};
    g.settings.giIntensity = ${intensity};
    g.applySettings(false);
    g.setGiDebug(${debug});
    g.precomputedGi?.update?.({ state: g.state, alpha: 1.0 });
    g.postfx.updateSunFlare?.({ dt: 0, biomeMix: g.state.biomeMix, jungleMix: g.state.jungleMix });
    g.renderer.info.reset();
    g.postfx.render();
    return g.getDrawCalls();
  })()`);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function parsePngChunks(buf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idatParts = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  return { width, height, bpp: colorType === 6 ? 4 : 3, raw: zlib.inflateSync(Buffer.concat(idatParts)) };
}

function unfilterByte(filter, x, a, b, c) {
  if (filter === 1) return (x + a) & 255;
  if (filter === 2) return (x + b) & 255;
  if (filter === 3) return (x + ((a + b) >> 1)) & 255;
  if (filter === 4) return (x + paethPredictor(a, b, c)) & 255;
  return x;
}

function unfilterPngScanlines(raw, width, height, bpp) {
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? recon[rowOut + i - bpp] : 0;
      const b = y > 0 ? recon[rowOut - stride + i] : 0;
      const c = y > 0 && i >= bpp ? recon[rowOut - stride + i - bpp] : 0;
      recon[rowOut + i] = unfilterByte(filter, raw[rowIn + i], a, b, c);
    }
  }
  return recon;
}

function sampleBoxRgb(recon, width, bpp, sx, sy, step) {
  let r = 0;
  let g = 0;
  let b = 0;
  const area = step * step;
  for (let dy = 0; dy < step; dy++) {
    for (let dx = 0; dx < step; dx++) {
      const o = ((sy + dy) * width + (sx + dx)) * bpp;
      r += recon[o];
      g += recon[o + 1];
      b += recon[o + 2];
    }
  }
  return [Math.round(r / area), Math.round(g / area), Math.round(b / area)];
}

/** Minimal pure-Node PNG decoder (8-bit RGB/RGBA) + 4x box downsample for SSIM/FLIP/ΔE. */
function decodePngDownsampled(filePath, step = 4) {
  const { width, height, bpp, raw } = parsePngChunks(fs.readFileSync(filePath));
  const recon = unfilterPngScanlines(raw, width, height, bpp);
  const dw = Math.floor(width / step);
  const dh = Math.floor(height / step);
  const rgba = new Uint8Array(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const [r, g, b] = sampleBoxRgb(recon, width, bpp, x * step, y * step, step);
      const d = (y * dw + x) * 4;
      rgba[d] = r;
      rgba[d + 1] = g;
      rgba[d + 2] = b;
      rgba[d + 3] = 255;
    }
  }
  return { width: dw, height: dh, rgba };
}

async function captureSectorSuite(session, name, setupJs) {
  const { evalJS, call } = session;
  await evalJS(setupJs);
  await waitFrames(call, 2);

  const dcOff = await setGiAndRender(evalJS, 0, 0);
  await waitFrames(call, 2);
  const shotOff = await captureScreenshot(call, outDir, `${name}_gi_off.png`);

  await setGiAndRender(evalJS, 1, 0);
  await waitFrames(call, 2);
  const stats1B = await evalJS('window.__IRON_BASTION__.getGiStats()');
  const shot1B = await captureScreenshot(call, outDir, `${name}_gi_1b.png`);

  const dcOn = await setGiAndRender(evalJS, 2, 0);
  await waitFrames(call, 2);
  const stats2B = await evalJS('window.__IRON_BASTION__.getGiStats()');
  const shotOn = await captureScreenshot(call, outDir, `${name}_gi_on.png`);

  await setGiAndRender(evalJS, 2, 1);
  await waitFrames(call, 2);
  const shotIrrad = await captureScreenshot(call, outDir, `${name}_gi_irrad.png`);

  await setGiAndRender(evalJS, 2, 3);
  await waitFrames(call, 2);
  const shotGrid = await captureScreenshot(call, outDir, `${name}_gi_grid.png`);

  await setGiAndRender(evalJS, 2, 0);
  const liveDeltaE = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    return g.giInspector.sampleDeltaENow(64);
  })()`);

  const imgOff = decodePngDownsampled(shotOff, 4);
  const img1B = decodePngDownsampled(shot1B, 4);
  const img2B = decodePngDownsampled(shotOn, 4);

  return {
    dcOff,
    dcOn,
    stats1B,
    stats2B,
    liveDeltaE,
    perceptualOffVs2B: compareFramesPerceptual(imgOff.rgba, img2B.rgba, imgOff.width, imgOff.height),
    perceptual1BVs2B: compareFramesPerceptual(img1B.rgba, img2B.rgba, img1B.width, img1B.height),
    shots: { off: shotOff, on1b: shot1B, on: shotOn, irrad: shotIrrad, grid: shotGrid },
  };
}

async function setGiAoAndRender(evalJS, { giMode, giDebug = 0, aoMode = 2, aoDebug = false }) {
  return evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.settings.giMode = ${giMode};
    g.settings.giQuality = 2;
    g.settings.giIntensity = 1.0;
    g.settings.aoMode = ${aoMode};
    g.settings.aoIntensity = 1.0;
    g.applySettings(false);
    g.setGiDebug(${giDebug});
    g.setAoDebug(${aoDebug ? 'true' : 'false'});
    g.precomputedGi?.update?.({ state: g.state, alpha: 1.0 });
    g.contactAo?.update?.({
      arwing: g.arwing,
      arenas: g.arenas,
      state: g.state,
      shadowsEnabled: Boolean(g.renderer?.shadowMap?.enabled),
    });
    g.postfx.updateSunFlare?.({ dt: 0, biomeMix: g.state.biomeMix, jungleMix: g.state.jungleMix });
    g.renderer.info.reset();
    g.postfx.render();
    return g.getDrawCalls();
  })()`);
}

async function captureGiAoSector(session, { key, name, setupPortalViewJs }) {
  const { evalJS, call } = session;
  const portalFound = await evalJS(setupPortalViewJs);
  await waitFrames(call, 2);

  await setGiAoAndRender(evalJS, { giMode: 0, aoMode: 0 });
  await waitFrames(call, 2);
  const shotOff = await captureScreenshot(call, outDir, `${name}_giao_00_off.png`);

  await setGiAoAndRender(evalJS, { giMode: 0, aoMode: 2 });
  await waitFrames(call, 2);
  const shotAoOnly = await captureScreenshot(call, outDir, `${name}_giao_01_ao_only.png`);

  await setGiAoAndRender(evalJS, { giMode: 2, aoMode: 0 });
  await waitFrames(call, 2);
  const shotGiOnly = await captureScreenshot(call, outDir, `${name}_giao_10_gi_only.png`);

  await setGiAoAndRender(evalJS, { giMode: 2, aoMode: 2 });
  await waitFrames(call, 2);
  const shotGiAo = await captureScreenshot(call, outDir, `${name}_giao_11_gi_ao.png`);

  await setGiAoAndRender(evalJS, { giMode: 2, aoMode: 2, aoDebug: true });
  await waitFrames(call, 2);
  const shotAoDbg = await captureScreenshot(call, outDir, `${name}_giao_ao_debug.png`);

  await setGiAoAndRender(evalJS, { giMode: 2, giDebug: 2, aoMode: 2, aoDebug: false });
  await waitFrames(call, 2);
  const shotGiXAo = await captureScreenshot(call, outDir, `${name}_giao_debug_gixao.png`);

  await setGiAoAndRender(evalJS, { giMode: 2, giDebug: 0, aoMode: 2, aoDebug: false });
  await evalJS('window.__IRON_BASTION__.togglePhotoMode(false)');

  const imgOff = decodePngDownsampled(shotOff, 4);
  const imgAo = decodePngDownsampled(shotAoOnly, 4);
  const imgGi = decodePngDownsampled(shotGiOnly, 4);
  const imgGiAo = decodePngDownsampled(shotGiAo, 4);
  const imgAoDbg = decodePngDownsampled(shotAoDbg, 4);
  const metrics = analyzeGiAoQuad({
    off: imgOff.rgba,
    aoOnly: imgAo.rgba,
    giOnly: imgGi.rgba,
    giAo: imgGiAo.rgba,
    aoDebug: imgAoDbg.rgba,
    width: imgOff.width,
    height: imgOff.height,
  });

  return {
    sector: key,
    portalFound,
    ...metrics,
    shots: {
      off: shotOff,
      aoOnly: shotAoOnly,
      giOnly: shotGiOnly,
      giAo: shotGiAo,
      aoDebug: shotAoDbg,
      giXAoDebug: shotGiXAo,
    },
  };
}

function buildUnderDeckSetupJs({ enterJs, listExpr, portalKind, camDx, camDy, camDz, targetDy }) {
  return `(() => {
    const g = window.__IRON_BASTION__;
    g.giInspectorPanel?.setOpen?.(false);
    g.setGiDebug(0);
    g.setAoDebug(false);
    ${enterJs}
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    for (let i = 0; i < 60; i++) g.stepDeterministicFrame(1, false);
    g.state.phaseInvulnTimer = 0;
    g.stepDeterministicFrame(1, true);
    const list = ${listExpr};
    const portals = list.filter((s) => s && s.kind === '${portalKind}' && s.currPos);
    const p = portals.reduce((best, cur) => {
      const z = cur.currPos.z;
      if (z > -15 || z < -220) return best;
      if (!best || z > best.currPos.z) return cur;
      return best;
    }, null) || portals[0];
    const floorY = g.state.plateauY || 0;
    g.togglePhotoMode(true);
    if (p) {
      g.camera.position.set(p.currPos.x + ${camDx}, floorY + ${camDy}, p.currPos.z + ${camDz});
      g.orbitControls.target.set(p.currPos.x, floorY + ${targetDy}, p.currPos.z);
      g.orbitControls.update();
    }
    g.postfx.render();
    return p ? { kind: p.kind, x: +p.currPos.x.toFixed(2), z: +p.currPos.z.toFixed(2), floorY } : null;
  })()`;
}

async function captureGiAoCouplingSuite(session) {
  const s1 = await captureGiAoSector(session, {
    key: 's1',
    name: '07_s1_underdeck',
    setupPortalViewJs: buildUnderDeckSetupJs({
      enterJs: 'g.startMission({ startLevel: 1, jumpToBoss: false });',
      listExpr: 'g.sceneryList',
      portalKind: 'oilrig',
      camDx: 7.5,
      camDy: 6.5,
      camDz: 25.0,
      targetDy: 13.0,
    }),
  });
  const s2 = await captureGiAoSector(session, {
    key: 's2',
    name: '08_s2_underdeck',
    setupPortalViewJs: buildUnderDeckSetupJs({
      enterJs: 'g.enterLevel2(); g.state.biomeMix = 1.0; g.state.jungleMix = 0.0;',
      listExpr: 'g.canyonSceneryList',
      portalKind: 'bridge',
      camDx: 6.5,
      camDy: 6.0,
      camDz: 22.0,
      targetDy: 12.0,
    }),
  });
  const s3 = await captureGiAoSector(session, {
    key: 's3',
    name: '09_s3_underdeck',
    setupPortalViewJs: buildUnderDeckSetupJs({
      enterJs: 'g.enterLevel3(); g.state.biomeMix = 0.0; g.state.jungleMix = 1.0;',
      listExpr: 'g.jungleSceneryList',
      portalKind: 'junglearch',
      camDx: 6.0,
      camDy: 5.5,
      camDz: 22.0,
      targetDy: 11.5,
    }),
  });
  return { s1, s2, s3 };
}

async function runProbe(session) {
  const { evalJS, call } = session;
  const report = { sectors: {}, inspector: {}, invariants: {} };

  report.sectors.s1 = await captureSectorSuite(
    session,
    '01_s1_bastion',
    `(() => {
      const g = window.__IRON_BASTION__;
      g.startMission({ startLevel: 1, jumpToBoss: false });
      g.state.invulnTimer = 9999;
      g.state.phaseInvulnTimer = 0;
      for (let i = 0; i < 42; i++) g.stepDeterministicFrame(1, false);
      g.state.phaseInvulnTimer = 0;
      g.kin.shipPos.set(6.0, 5.2, 0);
      g.kin.shipPrevPos.set(6.0, 5.2, 0);
      g.stepDeterministicFrame(1, true);
    })()`
  );

  report.sectors.s2 = await captureSectorSuite(
    session,
    '02_s2_canyon',
    `(() => {
      const g = window.__IRON_BASTION__;
      g.enterLevel2();
      g.state.invulnTimer = 9999;
      g.state.phaseInvulnTimer = 0;
      g.state.biomeMix = 1.0;
      g.state.jungleMix = 0.0;
      for (let i = 0; i < 72; i++) g.stepDeterministicFrame(1, false);
      g.state.phaseInvulnTimer = 0;
      g.kin.shipPos.set(3.5, 5.5, 0);
      g.kin.shipPrevPos.set(3.5, 5.5, 0);
      g.stepDeterministicFrame(1, true);
    })()`
  );

  report.sectors.s3 = await captureSectorSuite(
    session,
    '03_s3_amazon',
    `(() => {
      const g = window.__IRON_BASTION__;
      g.enterLevel3();
      g.state.invulnTimer = 9999;
      g.state.phaseInvulnTimer = 0;
      g.state.biomeMix = 0.0;
      g.state.jungleMix = 1.0;
      for (let i = 0; i < 72; i++) g.stepDeterministicFrame(1, false);
      g.state.phaseInvulnTimer = 0;
      g.kin.shipPos.set(1.5, 18.5, 0);
      g.kin.shipPrevPos.set(1.5, 18.5, 0);
      g.stepDeterministicFrame(1, true);
    })()`
  );

  // Verify S2 phase-lock after huge cumulative worldScrollZ (repro: S1 -> S2 at ScrollZ ~4832m) + BVH+Probes overlay
  const s2PhaseCheck = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.enterLevel2();
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    g.state.biomeMix = 1.0;
    g.state.jungleMix = 0.0;
    g.state.worldScrollZ = 4832.04;
    g.state.prevWorldScrollZ = 4832.04;
    for (let i = 0; i < 95; i++) g.stepDeterministicFrame(1, false);
    g.state.phaseInvulnTimer = 0;
    g.stepDeterministicFrame(1, true);
    g.giInspectorPanel.setOpen(true);
    g.giInspector.setOverlayMode(1);
    g.giInspector.setBvhMode(2);
    g.setGiDebug(1);
    g.giInspector.sampleDeltaENow(64);
    g.giInspector.update();
    g.giInspectorPanel.syncUi();
    // Measure exact distance between live S2 bridge slot Z and nearest baked portal Z + deltaZ
    const bridge = g.canyonSceneryList.find((s) => s.kind === 'bridge');
    const dbgBvh = g.giInspector.getDebugBvhForActive();
    const deltaZ = g.getGiStats().scrollZ;
    const bridgeLiveZ = bridge.currPos.z;
    let minPortalErr = Infinity;
    for (const p of dbgBvh.bvhScene.portals) {
      const pz = ((((p.z + deltaZ) + 310) % 355) + 355) % 355 - 310;
      minPortalErr = Math.min(minPortalErr, Math.abs(pz - bridgeLiveZ));
    }
    g.postfx.render();
    return {
      worldScrollZ: +g.state.worldScrollZ.toFixed(2),
      giDeltaZ: deltaZ,
      bridgeLiveZ: +bridgeLiveZ.toFixed(3),
      minPortalErrM: +minPortalErr.toFixed(4),
      bvhLeafCount: g.giInspector.getBvhLeafCount(),
    };
  })()`);
  await waitFrames(call, 2);
  const shotS2Bvh = await captureScreenshot(call, outDir, '04_s2_bvh_probes_aligned.png');

  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.setGiDebug(0);
    g.enterLevel3();
    g.state.invulnTimer = 9999;
    g.state.phaseInvulnTimer = 0;
    g.state.biomeMix = 0.0;
    g.state.jungleMix = 1.0;
    for (let i = 0; i < 72; i++) g.stepDeterministicFrame(1, false);
    g.stepDeterministicFrame(1, true);
    g.giInspector.setOverlayMode(1);
    g.giInspector.setBvhMode(2);
    g.giInspector.sampleDeltaENow(64);
    g.giInspector.update();
    g.giInspectorPanel.syncUi();
    g.postfx.render();
  })()`);
  await waitFrames(call, 2);
  const shotF7 = await captureScreenshot(call, outDir, '05_f7_gi_inspector.png');

  // Verify Boss Cinematic (BOSS_APPROACH -> BOSS_REVEAL -> BOSS_COMBAT) across S1/S2/S3:
  // 0 anchor freeze/jump, corridor->arena switch, 0 phantom portals/emitters, late-F7 lattice parity
  const bossCinematic = {};
  for (const lvl of [1, 2, 3]) {
    const res = await evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.giInspectorPanel.setOpen(false);
      g.setGiDebug(0);
      g.settings.giMode = 2;
      g.settings.giQuality = 2;
      g.settings.giIntensity = 1.0;
      g.applySettings(false);
      g.startBossReveal(${lvl});
      g.state.invulnTimer = 9999;
      g.state.phaseInvulnTimer = 0;

      const reg = g.precomputedGi.getRegisteredSector(${lvl});
      const safeRef = reg.sceneryList.find((s) => s && s.kind !== 'waterfall' && Math.abs(s.baseX ?? s.currPos.x) >= 42);
      const safeRefInitZ = reg.canonicalPosMap?.get?.(safeRef)?.z ?? (safeRef ? safeRef.currPos.z : 0);
      const wrap355 = (d) => ((((d + 177.5) % 355) + 355) % 355) - 177.5;
      let maxDriftM = 0;
      let maxStepJumpM = 0;
      let prevScroll = null;
      let sawArenaRegime = false;
      let bossGiMinY = Infinity;
      let bossGiMaxY = -Infinity;

      for (let t = 1; t <= 330; t++) {
        g.stepDeterministicFrame(1, t === 230 || t === 330);
        g.precomputedGi.update({ state: g.state, alpha: 1.0 });
        const st = g.getGiStats();
        if (st.regime === 'arena') sawArenaRegime = true;
        const trueDelta = safeRef ? safeRef.currPos.z - safeRefInitZ : 0;
        const drift = Math.abs(wrap355(st.scrollZ - trueDelta));
        if (drift > maxDriftM) maxDriftM = drift;
        if (prevScroll !== null) {
          const step = Math.abs(wrap355(st.scrollZ - prevScroll));
          if (step > maxStepJumpM) maxStepJumpM = step;
        }
        prevScroll = st.scrollZ;
        if (g.getFsmState() === 'BOSS_REVEAL') {
          const b = ${lvl} === 3 ? g.boaBoss : ${lvl} === 2 ? g.canyonBoss : g.boss;
          const rgb = g.precomputedGi.evalCpuAt([0, 8, Math.max(-300, b.root.position.z)], [0, 1, 0]);
          const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
          if (lum < bossGiMinY) bossGiMinY = lum;
          if (lum > bossGiMaxY) bossGiMaxY = lum;
        }
      }

      // Late-open F7 in BOSS_COMBAT to verify 0 phantom emitters, 0 lattice mismatch, and 2B GT
      g.giInspectorPanel.setOpen(true);
      g.giInspector.setOverlayMode(1);
      g.giInspector.setBvhMode(2);
      g.giInspector.update();
      g.giInspectorPanel.syncUi();
      const livePack = g.giInspector.getLiveBvhPack();
      const canonPack = g.giInspector.getDebugBvhForActive();
      const activeSec = g.precomputedGi.getActiveSectorData();
      const deltaE = g.giInspector.sampleDeltaENow(64);
      g.postfx.render();
      return {
        regime: g.getGiStats().regime,
        sawArenaRegime,
        maxDriftM: +maxDriftM.toFixed(4),
        maxStepJumpM: +maxStepJumpM.toFixed(2),
        bossGiSwingPct: bossGiMaxY > 0 ? +(((bossGiMaxY - bossGiMinY) / bossGiMaxY) * 100).toFixed(1) : 0,
        liveEmitters: livePack?.bvhScene?.emissiveEmitters?.length ?? -1,
        livePortals: livePack?.bvhScene?.portals?.length ?? -1,
        liveBoxes: livePack?.boxes?.length ?? 0,
        relocMatch: canonPack?.lattice?.relocatedCount === activeSec?.stats?.relocatedCount,
        gtBounces: deltaE?.gtBounces ?? 0,
      };
    })()`);
    await waitFrames(call, 2);
    res.shot = await captureScreenshot(call, outDir, `06_s${lvl}_boss_arena_f7_fixed.png`);
    bossCinematic[`s${lvl}`] = res;
  }

  const antiLeak = await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const openAudit = g.auditVram();
    g.giInspectorPanel.setOpen(false);
    g.renderCurrentFrame();
    const afterFirst = g.auditVram();
    for (let i = 0; i < 5; i++) {
      g.giInspectorPanel.setOpen(true);
      g.giInspector.setOverlayMode((i % 2) + 1);
      g.giInspector.setBvhMode((i % 2) + 1);
      g.renderCurrentFrame();
      g.giInspectorPanel.setOpen(false);
      g.renderCurrentFrame();
    }
    const afterCycles = g.auditVram();
    return {
      openWarnings: openAudit.warnings,
      openWastedKB: openAudit.wastedKB,
      texLeak: afterCycles.counts.rendererTextures - afterFirst.counts.rendererTextures,
      geoLeak: afterCycles.counts.rendererGeometries - afterFirst.counts.rendererGeometries,
      progs: afterCycles.shaders?.total ?? 0,
      dupProgs: afterCycles.shaders?.duplicateCount ?? 0,
      unkeyed: afterCycles.shaders?.unkeyedCount ?? 0,
    };
  })()`);

  report.giAoCoupling = await captureGiAoCouplingSuite(session);
  report.inspector = { shotS2Bvh, shotF7, s2PhaseCheck, bossCinematic, antiLeak };
  report.invariants = {
    zeroRuntimeBake:
      report.sectors.s1.stats2B.prebaked === true &&
      report.sectors.s1.stats2B.bakesTotal === 0 &&
      report.sectors.s2.stats2B.bakesTotal === 0 &&
      report.sectors.s3.stats2B.bakesTotal === 0 &&
      report.sectors.s1.stats2B.loadMs < 50,
    zeroExtraDrawCalls:
      report.sectors.s1.dcOn === report.sectors.s1.dcOff &&
      report.sectors.s2.dcOn === report.sectors.s2.dcOff &&
      report.sectors.s3.dcOn === report.sectors.s3.dcOff,
    vram32KibEach:
      report.sectors.s1.stats2B.vramKib === 32 &&
      report.sectors.s2.stats2B.vramKib === 32 &&
      report.sectors.s3.stats2B.vramKib === 32,
    zeroBackfaceBad:
      report.sectors.s1.stats2B.backfaceBadCount === 0 &&
      report.sectors.s2.stats2B.backfaceBadCount === 0 &&
      report.sectors.s3.stats2B.backfaceBadCount === 0,
    zeroS2PhaseDrift: s2PhaseCheck.minPortalErrM < 0.01 && s2PhaseCheck.bvhLeafCount > 100,
    bossCinematicLocked: ['s1', 's2', 's3'].every((k) => {
      const b = bossCinematic[k];
      return (
        b.sawArenaRegime &&
        b.regime === 'arena' &&
        b.maxDriftM < 0.05 &&
        b.maxStepJumpM < 5.0 &&
        b.liveEmitters === 0 &&
        b.livePortals === 0 &&
        b.relocMatch &&
        b.gtBounces === 2
      );
    }),
    visiblePerceptualChange:
      report.sectors.s1.perceptualOffVs2B.meanDeltaE > 0.3 &&
      report.sectors.s2.perceptualOffVs2B.meanDeltaE > 0.3 &&
      report.sectors.s3.perceptualOffVs2B.meanDeltaE > 0.3,
    giAoCouplingMeasured: ['s1', 's2', 's3'].every(
      (k) =>
        report.giAoCoupling[k].portalFound !== null &&
        report.giAoCoupling[k].cavity.pixelCount >= GI_AO_AUDIT_SPEC.minMaskPixels
    ),
    giAoNoExcessiveCrush: ['s1', 's2', 's3'].every((k) => !report.giAoCoupling[k].excessDoubleOcclusion),
    f7ZeroLeak:
      antiLeak.openWarnings.length === 0 &&
      antiLeak.openWastedKB === 0 &&
      antiLeak.texLeak === 0 &&
      antiLeak.geoLeak === 0 &&
      antiLeak.dupProgs === 0 &&
      antiLeak.unkeyed === 0,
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
      `http://127.0.0.1:${port}/index.html?capture=1&noattract=1&shaderDebug=1`,
      'GI_PROBE',
      VIEWPORT,
      { gpu: 'vulkan' }
    );
    await waitForGame(session.evalJS);
    await session.evalJS('window.__IRON_BASTION__.precomputedGi?.readyPromise');
    const report = await runProbe(session);
    report.errors = session.errors;
    fs.writeFileSync(path.join(outDir, 'gi_probe_report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));

    const allOk = Object.values(report.invariants).every(Boolean) && session.errors.length === 0;
    if (!allOk) {
      console.error('WebGL2 GI probe FAILED:', report.invariants, session.errors);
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
