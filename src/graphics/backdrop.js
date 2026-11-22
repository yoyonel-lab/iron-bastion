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

function blendRgb(out, a, b, t) {
  out[0] = lerp(a[0], b[0], t);
  out[1] = lerp(a[1], b[1], t);
  out[2] = lerp(a[2], b[2], t);
}

function compositeLayer(rgb, alpha, layerCol, layerA) {
  const a = clamp(layerA, 0, 1);
  if (a <= 0.001) return alpha;
  rgb[0] = lerp(rgb[0], layerCol[0], a);
  rgb[1] = lerp(rgb[1], layerCol[1], a);
  rgb[2] = lerp(rgb[2], layerCol[2], a);
  return clamp(alpha + a * (1 - alpha), 0, 1);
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

const _tmpRgb = [0, 0, 0];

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

function evalOceanPixel(col, lv, outRgb) {
  let alpha = 0;
  const farMask = 1 - smoothstep(col.farH - 0.018, col.farH + 0.018, lv);
  blendRgb(_tmpRgb, OCEAN_FAR_A, OCEAN_FAR_B, col.lit * 0.65 + (1 - lv) * 0.35);
  alpha = compositeLayer(outRgb, alpha, _tmpRgb, farMask * 0.92);

  const midMask = 1 - smoothstep(col.midH - 0.014, col.midH + 0.014, lv);
  blendRgb(_tmpRgb, OCEAN_MID_A, OCEAN_MID_B, col.lit * 0.72);
  alpha = compositeLayer(outRgb, alpha, _tmpRgb, midMask * 0.96);

  if (col.hasTower && lv < col.towerH) {
    const isBeacon = Math.abs(col.navFrac - 0.5) < 0.012 && Math.abs(lv - (col.towerH - 0.02)) < 0.016;
    alpha = compositeLayer(outRgb, alpha, isBeacon ? OCEAN_BEACON : OCEAN_TOWER, 0.94);
  }

  const mist = 1 - smoothstep(0.02, 0.2, lv);
  blendRgb(outRgb, outRgb, OCEAN_MIST, mist * 0.78);
  return clamp(Math.max(alpha, mist * 0.92), 0, 1);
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

function evalCanyonPixel(col, lv, outRgb) {
  const strata = Math.sin(lv * 44 + col.strataPhase) * 0.5 + 0.5;
  let alpha = 0;

  const farMask = 1 - smoothstep(col.farH - 0.016, col.farH + 0.016, lv);
  blendRgb(_tmpRgb, CANYON_FAR_A, CANYON_FAR_B, col.lit * 0.65 + strata * 0.16);
  alpha = compositeLayer(outRgb, alpha, _tmpRgb, farMask * 0.94);

  const midMask = 1 - smoothstep(col.midH - 0.014, col.midH + 0.014, lv);
  blendRgb(_tmpRgb, CANYON_MID_A, CANYON_MID_B, col.lit * 0.72 + strata * 0.2);
  alpha = compositeLayer(outRgb, alpha, _tmpRgb, midMask * 0.98);

  const nearMask = 1 - smoothstep(col.nearH - 0.012, col.nearH + 0.012, lv);
  blendRgb(_tmpRgb, CANYON_NEAR_A, CANYON_NEAR_B, col.lit * 0.6 + strata * 0.18);
  alpha = compositeLayer(outRgb, alpha, _tmpRgb, nearMask);

  const haze = 1 - smoothstep(0.02, 0.18, lv);
  blendRgb(outRgb, outRgb, CANYON_HAZE, haze * 0.72);
  return clamp(Math.max(alpha, haze * 0.92), 0, 1);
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

function evalAmazonPixel(col, lv, outRgb) {
  let alpha = 0;

  const tepuiMask = 1 - smoothstep(col.tepuiH - 0.015, col.tepuiH + 0.015, lv);
  blendRgb(_tmpRgb, AMAZON_TEPUI_A, AMAZON_TEPUI_B, col.lit * 0.65 + (1 - lv) * 0.25);
  if (col.isWfCol && lv < col.tepuiH - 0.02 && lv > col.hillH) {
    blendRgb(_tmpRgb, _tmpRgb, AMAZON_WF, 0.72);
  }
  alpha = compositeLayer(outRgb, alpha, _tmpRgb, tepuiMask * 0.92);

  const hillMask = 1 - smoothstep(col.hillH - 0.015, col.hillH + 0.015, lv);
  blendRgb(_tmpRgb, AMAZON_HILL_A, AMAZON_HILL_B, col.lit * 0.72);
  alpha = compositeLayer(outRgb, alpha, _tmpRgb, hillMask * 0.96);

  const canopyMask = 1 - smoothstep(col.canopyH - 0.012, col.canopyH + 0.012, lv);
  blendRgb(_tmpRgb, AMAZON_CANOPY_A, AMAZON_CANOPY_B, col.lit * 0.75);
  alpha = compositeLayer(outRgb, alpha, _tmpRgb, canopyMask);

  const mist = 1 - smoothstep(0.01, 0.16, lv);
  blendRgb(outRgb, outRgb, AMAZON_MIST, mist * 0.74);
  return clamp(Math.max(alpha, mist * 0.92), 0, 1);
}

const STRIP_PIPELINES = [
  [prepOceanCol, evalOceanPixel],
  [prepCanyonCol, evalCanyonPixel],
  [prepAmazonCol, evalAmazonPixel],
];

/**
 * Builds a seamless 360° 3-biome panoramic horizon atlas (RGBA8 DataTexture, 3 stacked strips):
 * Strip 0 = Sector 01 Offshore Archipelago, Strip 1 = Sector 02 Red Canyon, Strip 2 = Sector 03 Guiana Amazon.
 */
export function buildHorizonPanoramaTexture(width = 1024, stripHeight = 128) {
  const totalH = stripHeight * 3;
  const data = new Uint8Array(width * totalH * 4);
  const rgb = [0, 0, 0];
  const invH = 1 / Math.max(1, stripHeight - 1);

  for (let strip = 0; strip < 3; strip++) {
    const [prepCol, evalPx] = STRIP_PIPELINES[strip];
    const yBase = strip * stripHeight;
    for (let x = 0; x < width; x++) {
      const az = (x / width - 0.5) * TAU;
      const col = prepCol(az);
      for (let yl = 0; yl < stripHeight; yl++) {
        rgb[0] = 0;
        rgb[1] = 0;
        rgb[2] = 0;
        const a = evalPx(col, yl * invH, rgb);
        const idx = ((yBase + yl) * width + x) * 4;
        data[idx] = clamp(Math.round(rgb[0] * 255), 0, 255);
        data[idx + 1] = clamp(Math.round(rgb[1] * 255), 0, 255);
        data[idx + 2] = clamp(Math.round(rgb[2] * 255), 0, 255);
        data[idx + 3] = clamp(Math.round(a * 255), 0, 255);
      }
    }
  }

  const tex = new THREE.DataTexture(data, width, totalH, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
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
  geo.computeVertexNormals();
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
export function createBiomeVistaRings(scene) {
  const oceanRing = buildOceanVistaRing(368);
  const canyonRing = buildCanyonVistaRing(368);
  const amazonRing = buildAmazonVistaRing(368);
  canyonRing.visible = false;
  amazonRing.visible = false;
  scene.add(oceanRing, canyonRing, amazonRing);

  const rings = [oceanRing, canyonRing, amazonRing];

  function update(canyonMix = 0, jungleMix = 0, plateauY = 0) {
    const c = clamp(canyonMix, 0, 1);
    const j = clamp(jungleMix, 0, 1);
    const wOcean = (1 - c) * (1 - j);
    const wCanyon = c * (1 - j);
    const wAmazon = j;
    syncSingleRing(oceanRing, wOcean, 0);
    syncSingleRing(canyonRing, wCanyon, 0);
    syncSingleRing(amazonRing, wAmazon, plateauY);
  }

  return { rings, update };
}
