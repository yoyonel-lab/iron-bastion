import * as THREE from 'three';
import { clamp, lerp, SUN_DIR } from '../core/math.js';

const TAU = Math.PI * 2;
const SUN_AZ = Math.atan2(SUN_DIR.x, -SUN_DIR.z);

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function periodicHarmonic(az, terms) {
  let sum = 0;
  for (let i = 0; i < terms.length; i++) {
    const [freq, phase, amp] = terms[i];
    sum += Math.sin(az * freq + phase) * amp;
  }
  return sum;
}

function sunLightFactor(az, slope) {
  const sunAlign = Math.cos(az - SUN_AZ) * 0.5 + 0.5;
  const slopeLit = clamp(0.5 - slope * 0.45 * Math.sin(az - SUN_AZ), 0, 1);
  return clamp(0.32 + sunAlign * 0.42 + slopeLit * 0.26, 0, 1);
}

const OCEAN_FAR_TERMS = [
  [2, 0.4, 0.09],
  [5, 1.7, 0.055],
  [9, -0.8, 0.028],
  [17, 2.2, 0.012],
];
const OCEAN_MID_TERMS = [
  [3, 2.1, 0.075],
  [7, -1.2, 0.045],
  [13, 0.9, 0.02],
];

const OCEAN_FAR_A = [0.36, 0.46, 0.6];
const OCEAN_FAR_B = [0.56, 0.63, 0.74];
const OCEAN_MID_A = [0.22, 0.31, 0.43];
const OCEAN_MID_B = [0.44, 0.5, 0.58];
const OCEAN_BEACON = [0.98, 0.66, 0.26];
const OCEAN_TOWER = [0.16, 0.23, 0.33];
const OCEAN_MIST = [0.58, 0.66, 0.77];

const CANYON_FAR_A = [0.64, 0.42, 0.31];
const CANYON_FAR_B = [0.86, 0.62, 0.44];
const CANYON_MID_A = [0.48, 0.25, 0.16];
const CANYON_MID_B = [0.78, 0.48, 0.29];
const CANYON_NEAR_A = [0.36, 0.18, 0.11];
const CANYON_NEAR_B = [0.62, 0.34, 0.2];
const CANYON_HAZE = [0.8, 0.6, 0.45];

const AMAZON_TEPUI_A = [0.22, 0.45, 0.56];
const AMAZON_TEPUI_B = [0.46, 0.7, 0.8];
const AMAZON_WF = [0.86, 0.95, 0.99];
const AMAZON_HILL_A = [0.11, 0.36, 0.23];
const AMAZON_HILL_B = [0.28, 0.58, 0.32];
const AMAZON_CANOPY_A = [0.07, 0.27, 0.13];
const AMAZON_CANOPY_B = [0.24, 0.52, 0.19];
const AMAZON_MIST = [0.46, 0.76, 0.95];

function prepOceanCol(az) {
  const farH = clamp(0.24 + periodicHarmonic(az, OCEAN_FAR_TERMS), 0.1, 0.54);
  const midH = clamp(0.14 + periodicHarmonic(az, OCEAN_MID_TERMS), 0.06, 0.34);
  const navPhase = ((az + Math.PI) / TAU) * 6;
  const navFrac = navPhase - Math.floor(navPhase);
  const hasTower = navFrac > 0.44 && navFrac < 0.56;
  const towerH = hasTower ? 0.22 + (Math.floor(navPhase) % 2) * 0.07 : 0;
  const lit = sunLightFactor(az, Math.cos(az * 5 + 1.7));
  return { farH, midH, navFrac, hasTower, towerH, lit };
}

const CANYON_FAR_TERMS = [
  [3, 0.2, 0.11],
  [6, 1.4, 0.065],
  [11, -0.6, 0.03],
];
const CANYON_MID_TERMS = [
  [4, 1.9, 0.09],
  [8, -0.9, 0.05],
  [15, 0.5, 0.022],
];

function quantizeMesa(h, step = 0.085) {
  const q = Math.floor(h / step) * step;
  const frac = (h - q) / step;
  return q + smoothstep(0.32, 0.68, frac) * step;
}

function prepCanyonCol(az) {
  const flankBoost = 0.09 * Math.abs(Math.sin(az));
  const farH = clamp(quantizeMesa(0.32 + flankBoost + periodicHarmonic(az, CANYON_FAR_TERMS), 0.09), 0.16, 0.68);
  const midH = clamp(
    quantizeMesa(0.2 + flankBoost * 0.7 + periodicHarmonic(az, CANYON_MID_TERMS), 0.075),
    0.1,
    0.52
  );
  const nearH = clamp(0.11 + flankBoost * 0.5 + Math.sin(az * 7 - 0.4) * 0.035, 0.06, 0.3);
  const lit = sunLightFactor(az, Math.cos(az * 6 + 1.4));
  const strataPhase = Math.sin(az * 5) * 1.4;
  return { farH, midH, nearH, lit, strataPhase };
}

const AMAZON_TEPUI_TERMS = [
  [3, 0.7, 0.12],
  [5, -1.1, 0.06],
  [11, 2.3, 0.025],
];
const AMAZON_HILL_TERMS = [
  [4, -0.4, 0.075],
  [9, 1.5, 0.04],
  [19, 0.2, 0.018],
];

function prepAmazonCol(az) {
  const tepuiRaw = 0.3 + periodicHarmonic(az, AMAZON_TEPUI_TERMS);
  const tepuiH = clamp(quantizeMesa(tepuiRaw, 0.12), 0.14, 0.64);
  const hillH = clamp(0.2 + periodicHarmonic(az, AMAZON_HILL_TERMS), 0.1, 0.42);
  const canopyH = clamp(0.11 + Math.sin(az * 23) * 0.018 + Math.cos(az * 41) * 0.012, 0.06, 0.22);
  const lit = sunLightFactor(az, Math.cos(az * 5 - 1.1));
  const wfPhase = ((az + Math.PI) / TAU) * 4;
  const isWfCol = Math.abs(wfPhase - Math.floor(wfPhase) - 0.5) < 0.009;
  return { tepuiH, hillH, canopyH, lit, isWfCol };
}

function byte255(v) {
  const n = Math.round(v * 255);
  return n < 0 ? 0 : n > 255 ? 255 : n;
}

function writeOceanColumn(data, width, stripHeight, yBase, x, col, invH) {
  const { farH, midH, lit, hasTower, towerH, navFrac } = col;
  const beaconX = hasTower && Math.abs(navFrac - 0.5) < 0.012;
  const midT = lit * 0.72;
  const midR = OCEAN_MID_A[0] + (OCEAN_MID_B[0] - OCEAN_MID_A[0]) * midT;
  const midG = OCEAN_MID_A[1] + (OCEAN_MID_B[1] - OCEAN_MID_A[1]) * midT;
  const midB = OCEAN_MID_A[2] + (OCEAN_MID_B[2] - OCEAN_MID_A[2]) * midT;
  const farBase = lit * 0.65;

  for (let yl = 0; yl < stripHeight; yl++) {
    const lv = yl * invH;
    let r = 0;
    let g = 0;
    let b = 0;
    let alpha = 0;

    const farA = (1 - smoothstep(farH - 0.018, farH + 0.018, lv)) * 0.92;
    if (farA > 0.001) {
      const ft = farBase + (1 - lv) * 0.35;
      r = (OCEAN_FAR_A[0] + (OCEAN_FAR_B[0] - OCEAN_FAR_A[0]) * ft) * farA;
      g = (OCEAN_FAR_A[1] + (OCEAN_FAR_B[1] - OCEAN_FAR_A[1]) * ft) * farA;
      b = (OCEAN_FAR_A[2] + (OCEAN_FAR_B[2] - OCEAN_FAR_A[2]) * ft) * farA;
      alpha = farA;
    }

    const midA = (1 - smoothstep(midH - 0.014, midH + 0.014, lv)) * 0.96;
    if (midA > 0.001) {
      r += (midR - r) * midA;
      g += (midG - g) * midA;
      b += (midB - b) * midA;
      alpha += midA * (1 - alpha);
    }

    if (hasTower && lv < towerH) {
      const tc = beaconX && Math.abs(lv - (towerH - 0.02)) < 0.016 ? OCEAN_BEACON : OCEAN_TOWER;
      r += (tc[0] - r) * 0.94;
      g += (tc[1] - g) * 0.94;
      b += (tc[2] - b) * 0.94;
      alpha += 0.94 * (1 - alpha);
    }

    const mist = 1 - smoothstep(0.02, 0.2, lv);
    const mt = mist * 0.78;
    r += (OCEAN_MIST[0] - r) * mt;
    g += (OCEAN_MIST[1] - g) * mt;
    b += (OCEAN_MIST[2] - b) * mt;
    const outA = mist * 0.92 > alpha ? mist * 0.92 : alpha;

    const idx = ((yBase + yl) * width + x) * 4;
    data[idx] = byte255(r);
    data[idx + 1] = byte255(g);
    data[idx + 2] = byte255(b);
    data[idx + 3] = byte255(outA);
  }
}

function writeCanyonColumn(data, width, stripHeight, yBase, x, col, invH) {
  const { farH, midH, nearH, lit, strataPhase } = col;
  const farLit = lit * 0.65;
  const midLit = lit * 0.72;
  const nearLit = lit * 0.6;

  for (let yl = 0; yl < stripHeight; yl++) {
    const lv = yl * invH;
    const strata = Math.sin(lv * 44 + strataPhase) * 0.5 + 0.5;
    let r = 0;
    let g = 0;
    let b = 0;
    let alpha = 0;

    const farA = (1 - smoothstep(farH - 0.016, farH + 0.016, lv)) * 0.94;
    if (farA > 0.001) {
      const t = farLit + strata * 0.16;
      r = (CANYON_FAR_A[0] + (CANYON_FAR_B[0] - CANYON_FAR_A[0]) * t) * farA;
      g = (CANYON_FAR_A[1] + (CANYON_FAR_B[1] - CANYON_FAR_A[1]) * t) * farA;
      b = (CANYON_FAR_A[2] + (CANYON_FAR_B[2] - CANYON_FAR_A[2]) * t) * farA;
      alpha = farA;
    }

    const midA = (1 - smoothstep(midH - 0.014, midH + 0.014, lv)) * 0.98;
    if (midA > 0.001) {
      const t = midLit + strata * 0.2;
      r += (CANYON_MID_A[0] + (CANYON_MID_B[0] - CANYON_MID_A[0]) * t - r) * midA;
      g += (CANYON_MID_A[1] + (CANYON_MID_B[1] - CANYON_MID_A[1]) * t - g) * midA;
      b += (CANYON_MID_A[2] + (CANYON_MID_B[2] - CANYON_MID_A[2]) * t - b) * midA;
      alpha += midA * (1 - alpha);
    }

    const nearA = 1 - smoothstep(nearH - 0.012, nearH + 0.012, lv);
    if (nearA > 0.001) {
      const t = nearLit + strata * 0.18;
      r += (CANYON_NEAR_A[0] + (CANYON_NEAR_B[0] - CANYON_NEAR_A[0]) * t - r) * nearA;
      g += (CANYON_NEAR_A[1] + (CANYON_NEAR_B[1] - CANYON_NEAR_A[1]) * t - g) * nearA;
      b += (CANYON_NEAR_A[2] + (CANYON_NEAR_B[2] - CANYON_NEAR_A[2]) * t - b) * nearA;
      alpha += nearA * (1 - alpha);
    }

    const haze = 1 - smoothstep(0.02, 0.18, lv);
    const ht = haze * 0.72;
    r += (CANYON_HAZE[0] - r) * ht;
    g += (CANYON_HAZE[1] - g) * ht;
    b += (CANYON_HAZE[2] - b) * ht;
    const outA = haze * 0.92 > alpha ? haze * 0.92 : alpha;

    const idx = ((yBase + yl) * width + x) * 4;
    data[idx] = byte255(r);
    data[idx + 1] = byte255(g);
    data[idx + 2] = byte255(b);
    data[idx + 3] = byte255(outA);
  }
}

function writeAmazonColumn(data, width, stripHeight, yBase, x, col, invH) {
  const { tepuiH, hillH, canopyH, lit, isWfCol } = col;
  const tepLit = lit * 0.65;
  const hillT = lit * 0.72;
  const hillR = AMAZON_HILL_A[0] + (AMAZON_HILL_B[0] - AMAZON_HILL_A[0]) * hillT;
  const hillG = AMAZON_HILL_A[1] + (AMAZON_HILL_B[1] - AMAZON_HILL_A[1]) * hillT;
  const hillB = AMAZON_HILL_A[2] + (AMAZON_HILL_B[2] - AMAZON_HILL_A[2]) * hillT;
  const canT = lit * 0.75;
  const canR = AMAZON_CANOPY_A[0] + (AMAZON_CANOPY_B[0] - AMAZON_CANOPY_A[0]) * canT;
  const canG = AMAZON_CANOPY_A[1] + (AMAZON_CANOPY_B[1] - AMAZON_CANOPY_A[1]) * canT;
  const canB = AMAZON_CANOPY_A[2] + (AMAZON_CANOPY_B[2] - AMAZON_CANOPY_A[2]) * canT;

  for (let yl = 0; yl < stripHeight; yl++) {
    const lv = yl * invH;
    let r = 0;
    let g = 0;
    let b = 0;
    let alpha = 0;

    const tepA = (1 - smoothstep(tepuiH - 0.015, tepuiH + 0.015, lv)) * 0.92;
    if (tepA > 0.001) {
      const t = tepLit + (1 - lv) * 0.25;
      let tr = AMAZON_TEPUI_A[0] + (AMAZON_TEPUI_B[0] - AMAZON_TEPUI_A[0]) * t;
      let tg = AMAZON_TEPUI_A[1] + (AMAZON_TEPUI_B[1] - AMAZON_TEPUI_A[1]) * t;
      let tb = AMAZON_TEPUI_A[2] + (AMAZON_TEPUI_B[2] - AMAZON_TEPUI_A[2]) * t;
      if (isWfCol && lv < tepuiH - 0.02 && lv > hillH) {
        tr += (AMAZON_WF[0] - tr) * 0.72;
        tg += (AMAZON_WF[1] - tg) * 0.72;
        tb += (AMAZON_WF[2] - tb) * 0.72;
      }
      r = tr * tepA;
      g = tg * tepA;
      b = tb * tepA;
      alpha = tepA;
    }

    const hillA = (1 - smoothstep(hillH - 0.015, hillH + 0.015, lv)) * 0.96;
    if (hillA > 0.001) {
      r += (hillR - r) * hillA;
      g += (hillG - g) * hillA;
      b += (hillB - b) * hillA;
      alpha += hillA * (1 - alpha);
    }

    const canA = 1 - smoothstep(canopyH - 0.012, canopyH + 0.012, lv);
    if (canA > 0.001) {
      r += (canR - r) * canA;
      g += (canG - g) * canA;
      b += (canB - b) * canA;
      alpha += canA * (1 - alpha);
    }

    const mist = 1 - smoothstep(0.01, 0.16, lv);
    const mt = mist * 0.74;
    r += (AMAZON_MIST[0] - r) * mt;
    g += (AMAZON_MIST[1] - g) * mt;
    b += (AMAZON_MIST[2] - b) * mt;
    const outA = mist * 0.92 > alpha ? mist * 0.92 : alpha;

    const idx = ((yBase + yl) * width + x) * 4;
    data[idx] = byte255(r);
    data[idx + 1] = byte255(g);
    data[idx + 2] = byte255(b);
    data[idx + 3] = byte255(outA);
  }
}

const STRIP_WRITERS = [
  [prepOceanCol, writeOceanColumn],
  [prepCanyonCol, writeCanyonColumn],
  [prepAmazonCol, writeAmazonColumn],
];

function fillHorizonStrip(data, width, stripHeight, strip) {
  const [prepCol, writeCol] = STRIP_WRITERS[strip];
  const yBase = strip * stripHeight;
  const invH = 1 / Math.max(1, stripHeight - 1);
  for (let x = 0; x < width; x++) {
    const az = (x / width - 0.5) * TAU;
    writeCol(data, width, stripHeight, yBase, x, prepCol(az), invH);
  }
}

/**
 * Builds a seamless 360° 3-biome panoramic horizon atlas (RGBA8 DataTexture, 3 stacked strips):
 * Strip 0 = Sector 01 Offshore Archipelago, Strip 1 = Sector 02 Red Canyon, Strip 2 = Sector 03 Guiana Amazon.
 * When `deferBiomeStrips` is true, only Strip 0 (S1) is rasterized synchronously at boot; call
 * `tex.userData.hydrateStrips()` in Wave 2 or before biome mixing to populate Strips 1 & 2.
 */
export function buildHorizonPanoramaTexture(width = 1024, stripHeight = 128, { deferBiomeStrips = false } = {}) {
  const totalH = stripHeight * 3;
  const data = new Uint8Array(width * totalH * 4);
  fillHorizonStrip(data, width, stripHeight, 0);
  const stripHydrated = [true, !deferBiomeStrips, !deferBiomeStrips];
  if (!deferBiomeStrips) {
    fillHorizonStrip(data, width, stripHeight, 1);
    fillHorizonStrip(data, width, stripHeight, 2);
  }

  const tex = new THREE.DataTexture(data, width, totalH, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  tex.userData.hydrateStrip = (strip) => {
    if ((strip !== 1 && strip !== 2) || stripHydrated[strip]) return false;
    stripHydrated[strip] = true;
    fillHorizonStrip(data, width, stripHeight, strip);
    tex.needsUpdate = true;
    return true;
  };
  tex.userData.hydrateStrips = () => {
    const a = tex.userData.hydrateStrip(1);
    const b = tex.userData.hydrateStrip(2);
    return a || b;
  };
  return tex;
}

function appendVertexColoredBox(buffers, { x, y, z, w, h, d, rotY, topHex, botHex }) {
  const geo = new THREE.BoxGeometry(w, h, d);
  geo.rotateY(rotY);
  geo.translate(x, y, z);
  const nonIdx = geo.index ? geo.toNonIndexed() : geo;
  const pos = nonIdx.attributes.position;
  const cTop = new THREE.Color(topHex);
  const cBot = new THREE.Color(botHex);
  const minY = y - h * 0.5;
  const invH = 1 / Math.max(0.01, h);

  for (let i = 0; i < pos.count; i++) {
    const py = pos.getY(i);
    const t = clamp((py - minY) * invH, 0, 1);
    buffers.pos.push(pos.getX(i), py, pos.getZ(i));
    buffers.col.push(lerp(cBot.r, cTop.r, t), lerp(cBot.g, cTop.g, t), lerp(cBot.b, cTop.b, t));
  }
  geo.dispose();
  if (nonIdx !== geo) nonIdx.dispose();
}

function appendVertexColoredCone(buffers, { x, y, z, rTop, rBot, h, segs, rotY, topHex, botHex, cragAmp = 0.14 }) {
  const geo = new THREE.CylinderGeometry(rTop, rBot, h, segs, 2, false);
  const rawPos = geo.attributes.position;
  for (let i = 0; i < rawPos.count; i++) {
    const px = rawPos.getX(i);
    const py = rawPos.getY(i);
    const pz = rawPos.getZ(i);
    const n = 1 + Math.sin(px * 0.17 + py * 0.23 + pz * 0.13 + rotY) * cragAmp;
    rawPos.setXYZ(i, px * n, py, pz * n);
  }
  geo.rotateY(rotY);
  geo.translate(x, y, z);
  const nonIdx = geo.index ? geo.toNonIndexed() : geo;
  const pos = nonIdx.attributes.position;
  const cTop = new THREE.Color(topHex);
  const cBot = new THREE.Color(botHex);
  const minY = y - h * 0.5;
  const invH = 1 / Math.max(0.01, h);

  for (let i = 0; i < pos.count; i++) {
    const py = pos.getY(i);
    const t = smoothstep(0.08, 0.96, clamp((py - minY) * invH, 0, 1));
    buffers.pos.push(pos.getX(i), py, pos.getZ(i));
    buffers.col.push(lerp(cBot.r, cTop.r, t), lerp(cBot.g, cTop.g, t), lerp(cBot.b, cTop.b, t));
  }
  geo.dispose();
  if (nonIdx !== geo) nonIdx.dispose();
}

function finalizeRingMesh(buffers, name) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(buffers.pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(buffers.col, 3));
  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    fog: false,
    transparent: false,
    opacity: 1,
    depthWrite: true,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.renderOrder = 40;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

function buildOceanVistaRing(radius = 374) {
  const buffers = { pos: [], col: [] };
  const count = 22;
  for (let i = 0; i < count; i++) {
    const az = (i / count) * TAU + 0.14;
    const isForwardGap = Math.abs(Math.sin(az)) < 0.22 && Math.cos(az) < 0;
    const r = radius + (i % 3) * 16;
    const x = Math.sin(az) * r;
    const z = Math.cos(az) * r;
    const h = (isForwardGap ? 20 : 28 + (i % 4) * 9) * (i % 5 === 0 ? 1.15 : 1);
    const rBot = 46 + (i % 3) * 16;
    appendVertexColoredCone(buffers, {
      x,
      y: h * 0.5 - 8,
      z,
      rTop: rBot * (i % 2 === 0 ? 0.08 : 0.16),
      rBot,
      h,
      segs: 7,
      rotY: az + i * 0.5,
      topHex: i % 2 === 0 ? 0x768ba6 : 0x677c96,
      botHex: 0x98a6be,
      cragAmp: 0.18,
    });
    if (i % 6 === 2) {
      appendVertexColoredBox(buffers, {
        x: x * 0.97,
        y: 12,
        z: z * 0.97,
        w: 18,
        h: 26,
        d: 12,
        rotY: -az,
        topHex: 0x556982,
        botHex: 0x90a0b8,
      });
    }
  }
  return finalizeRingMesh(buffers, 'vista-ring-ocean');
}

function buildCanyonVistaRing(radius = 374) {
  const buffers = { pos: [], col: [] };
  const count = 24;
  for (let i = 0; i < count; i++) {
    const az = (i / count) * TAU + 0.08;
    const flank = 0.68 + 0.55 * Math.abs(Math.sin(az));
    const r = radius + (i % 3) * 14;
    const x = Math.sin(az) * r;
    const z = Math.cos(az) * r;
    const h = (38 + (i % 4) * 12) * flank;
    const w = 58 + (i % 3) * 16;
    appendVertexColoredCone(buffers, {
      x,
      y: h * 0.5 - 8,
      z,
      rTop: w * 0.52,
      rBot: w * 0.88,
      h,
      segs: 7,
      rotY: az + i * 0.3,
      topHex: i % 2 === 0 ? 0xc07a52 : 0xb26b46,
      botHex: 0xc49470,
      cragAmp: 0.12,
    });
  }
  return finalizeRingMesh(buffers, 'vista-ring-canyon');
}

function buildAmazonVistaRing(radius = 374) {
  const buffers = { pos: [], col: [] };
  const count = 24;
  for (let i = 0; i < count; i++) {
    const az = (i / count) * TAU + 0.1;
    const r = radius + (i % 3) * 14;
    const x = Math.sin(az) * r;
    const z = Math.cos(az) * r;
    const isTepui = i % 4 === 1;
    const h = isTepui ? 58 + (i % 3) * 10 : 28 + (i % 3) * 8;
    const w = isTepui ? 48 : 62 + (i % 2) * 14;
    appendVertexColoredCone(buffers, {
      x,
      y: h * 0.5 - 8,
      z,
      rTop: isTepui ? w * 0.68 : w * 0.22,
      rBot: w * 0.92,
      h,
      segs: 7,
      rotY: az + i * 0.4,
      topHex: isTepui ? 0x528ea3 : 0x34824d,
      botHex: 0x7ac3ef,
      cragAmp: isTepui ? 0.08 : 0.16,
    });
  }
  return finalizeRingMesh(buffers, 'vista-ring-amazon');
}

function syncSingleRing(ring, weight, yOffset) {
  const visible = weight > 0.01;
  ring.visible = visible;
  if (!visible) return;
  const needBlend = weight < 0.99;
  if (ring.material.transparent !== needBlend) {
    ring.material.transparent = needBlend;
    ring.material.depthWrite = !needBlend;
    ring.material.needsUpdate = true;
  }
  ring.material.opacity = weight;
  if (ring.position.y !== yOffset) {
    ring.position.y = yOffset;
    ring.updateMatrix();
  }
}

/**
 * Creates 3 static low-poly 360° horizon vista rings (r = 368m, 1 draw call per active biome)
 * providing real 3D parallax outside CORRIDOR_MIN_Z without intersecting corridor scenery.
 */
export function createBiomeVistaRings(scene, { deferBiomeRings = false } = {}) {
  const oceanRing = buildOceanVistaRing(368);
  scene.add(oceanRing);
  const rings = [oceanRing, null, null];

  const hydrateRing = (idx) => {
    if ((idx !== 1 && idx !== 2) || rings[idx]) return false;
    const built = idx === 1 ? buildCanyonVistaRing(368) : buildAmazonVistaRing(368);
    built.visible = false;
    scene.add(built);
    rings[idx] = built;
    return true;
  };
  const hydrateRings = () => {
    const a = hydrateRing(1);
    const b = hydrateRing(2);
    return a || b;
  };
  if (!deferBiomeRings) hydrateRings();

  function update(canyonMix = 0, jungleMix = 0, plateauY = 0) {
    const c = clamp(canyonMix, 0, 1);
    const j = clamp(jungleMix, 0, 1);
    if (c > 0 && !rings[1]) hydrateRing(1);
    if (j > 0 && !rings[2]) hydrateRing(2);
    const wOcean = (1 - c) * (1 - j);
    const wCanyon = c * (1 - j);
    const wAmazon = j;
    syncSingleRing(oceanRing, wOcean, 0);
    if (rings[1]) syncSingleRing(rings[1], wCanyon, 0);
    if (rings[2]) syncSingleRing(rings[2], wAmazon, plateauY);
  }

  return { rings, update, hydrateRing, hydrateRings };
}
