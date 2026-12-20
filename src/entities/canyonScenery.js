import * as THREE from 'three';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData } from '../core/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import { createFootprintCollarGeometry, createRadialCollarGeometry } from '../graphics/waterCollar.js';
import {
  buildLoftedHull as loft,
  applyMetricBoxUvs,
  freezeStaticMatrices,
  freezeOne,
  addPart,
  addGroup,
  addMerged,
  mergeStaticGeometry,
  sym2,
  makeScenerySlot,
  pushInstancedSlot,
  attachLodApi,
  box,
  cyl,
  oct,
} from './loft.js';
import { createSceneryLodSystem } from './sceneryLod.js';

const RX_NEG = [-Math.PI / 2, 0, 0];
const TAU = Math.PI * 2;
const fracHash = (x) => {
  const s = Math.sin(x * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const wrapAngleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

function buildFractureProfile(seed, planeCount = 5, crackCount = 2) {
  const planes = [];
  for (let k = 0; k < planeCount; k++) {
    const base = (k / planeCount) * TAU + seed * 0.71;
    const jitter = (fracHash(seed * 13.7 + k * 7.3) - 0.5) * (TAU / planeCount) * 0.48;
    const dist = 0.72 + fracHash(seed * 29.1 + k * 11.9) * 0.28;
    planes.push({ ang: base + jitter, dist });
  }
  const cracks = [];
  for (let c = 0; c < crackCount; c++) {
    const ang = ((c + 0.32) / Math.max(1, crackCount)) * TAU + seed * 1.23;
    const depth = 0.16 + fracHash(seed * 41.3 + c * 5.7) * 0.1;
    const width = 0.14 + fracHash(seed * 19.9 + c * 9.1) * 0.06;
    cracks.push({ ang, depth, width });
  }
  return { planes, cracks };
}

function evalFracturedRadius(ang, profile, tierIdx, seed) {
  let r = 1.4;
  const planes = profile.planes;
  for (let k = 0; k < planes.length; k++) {
    const p = planes[k];
    const shift = (fracHash(seed * 5.1 + tierIdx * 17.3 + k * 3.7) - 0.5) * 0.16;
    const c = Math.cos(ang - p.ang);
    if (c > 0.22) r = Math.min(r, (p.dist + shift) / c);
  }
  r = Math.max(0.5, Math.min(1.2, r));
  for (let i = 0; i < profile.cracks.length; i++) {
    const cr = profile.cracks[i];
    const dAng = wrapAngleDiff(ang, cr.ang + tierIdx * 0.09);
    const g = Math.exp(-((dAng / cr.width) ** 2));
    r *= 1 - cr.depth * g;
  }
  return r;
}

function pushMonolithSideIndices(idx, rc, radSegs) {
  for (let ri = 0; ri < rc - 1; ri++) {
    const row0 = ri * radSegs;
    const row1 = (ri + 1) * radSegs;
    for (let j = 0; j < radSegs; j++) {
      const jn = (j + 1) % radSegs;
      const a = row0 + j;
      const b = row1 + j;
      const c = row0 + jn;
      const d = row1 + jn;
      idx.push(a, b, d, a, d, c);
    }
  }
}

function pushMonolithCaps(pos, uvs, idx, rings, rBot, radSegs, h, baseY, slopeX, slopeZ) {
  const rc = rings.length;
  const botCenterIdx = pos.length / 3;
  pos.push((rings[0].cx || 0) * rBot, baseY, (rings[0].cz || 0) * rBot);
  uvs.push(0.5, 0);
  const topRing = rings[rc - 1];
  const topCx = (topRing.cx || 0) * rBot;
  const topCz = (topRing.cz || 0) * rBot;
  const topCenterIdx = pos.length / 3;
  pos.push(topCx, h + topCx * slopeX + topCz * slopeZ, topCz);
  uvs.push(0.5, 1);
  const topRow = (rc - 1) * radSegs;
  for (let j = 0; j < radSegs; j++) {
    const jn = (j + 1) % radSegs;
    idx.push(botCenterIdx, j, jn);
    idx.push(topCenterIdx, topRow + jn, topRow + j);
  }
}

function buildFracturedMonolith({
  rBot,
  h,
  radSegs,
  rings,
  seed,
  planeCount = 5,
  crackCount = 2,
  dipX = 0.11,
  dipZ = -0.07,
  tiltX = 0.09,
  tiltZ = -0.05,
  baseY = -1.2,
}) {
  const profile = buildFractureProfile(seed, planeCount, crackCount);
  const pos = [];
  const uvs = [];
  const idx = [];
  const rc = rings.length;
  for (let ri = 0; ri < rc; ri++) {
    const rg = rings[ri];
    const yBase = baseY + rg.t * (h - baseY);
    const dipWeight = ri === 0 ? 0 : Math.min(1, rg.t * 2.2);
    const capWeight = rg.t > 0.85 ? (rg.t - 0.85) / 0.15 : 0;
    const jitAmp = ri > 0 && ri < rc - 1 ? 0.28 : 0;
    for (let j = 0; j < radSegs; j++) {
      const ang = (j / radSegs) * TAU;
      const fr = evalFracturedRadius(ang + (rg.twist || 0), profile, rg.tier, seed);
      const px = Math.cos(ang) * rBot * rg.sx * fr + (rg.cx || 0) * rBot;
      const pz = Math.sin(ang) * rBot * rg.sz * fr + (rg.cz || 0) * rBot;
      const dipOff = (px * dipX + pz * dipZ) * dipWeight;
      const capSlope = (px * tiltX + pz * tiltZ) * capWeight;
      const strataJit = jitAmp ? (fracHash(seed * 3.3 + ri * 13.1 + j * 2.9) - 0.5) * jitAmp : 0;
      pos.push(px, Math.max(baseY, yBase + dipOff + capSlope + strataJit), pz);
      uvs.push(j / radSegs, rg.t);
    }
  }
  pushMonolithSideIndices(idx, rc, radSegs);
  pushMonolithCaps(pos, uvs, idx, rings, rBot, radSegs, h, baseY, dipX + tiltX, dipZ + tiltZ);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

const vertexBucketKey = (pos, vi) =>
  `${Math.round(pos.getX(vi) * 200)},${Math.round(pos.getY(vi) * 200)},${Math.round(pos.getZ(vi) * 200)}`;

function collectFaceNormals(pos, triCount) {
  const faceN = new Float32Array(triCount * 3);
  const faceW = new Float32Array(triCount);
  const buckets = new Map();
  const keys = new Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    const b = t * 3;
    const x0 = pos.getX(b);
    const y0 = pos.getY(b);
    const z0 = pos.getZ(b);
    const e1x = pos.getX(b + 1) - x0;
    const e1y = pos.getY(b + 1) - y0;
    const e1z = pos.getZ(b + 1) - z0;
    const e2x = pos.getX(b + 2) - x0;
    const e2y = pos.getY(b + 2) - y0;
    const e2z = pos.getZ(b + 2) - z0;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz) || 1;
    faceN[b] = nx / len;
    faceN[b + 1] = ny / len;
    faceN[b + 2] = nz / len;
    faceW[t] = len;
    for (let c = 0; c < 3; c++) {
      const vi = b + c;
      const key = vertexBucketKey(pos, vi);
      keys[vi] = key;
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      list.push(t);
    }
  }
  return { faceN, faceW, buckets, keys };
}

function writeCreasedVertexNormal(outN, vi, fx, fy, fz, cosLimit, faceN, faceW, list) {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let k = 0; k < list.length; k++) {
    const u = list[k];
    const ub = u * 3;
    const ux = faceN[ub];
    const uy = faceN[ub + 1];
    const uz = faceN[ub + 2];
    if (fx * ux + fy * uy + fz * uz >= cosLimit) {
      const w = faceW[u];
      sx += ux * w;
      sy += uy * w;
      sz += uz * w;
    }
  }
  const nLen = Math.hypot(sx, sy, sz) || 1;
  outN[vi * 3] = sx / nLen;
  outN[vi * 3 + 1] = sy / nLen;
  outN[vi * 3 + 2] = sz / nLen;
}

function computeCreasedNormals(geo, creaseDeg = 32) {
  const pos = geo.attributes.position;
  const vCount = pos.count;
  const triCount = Math.floor(vCount / 3);
  const cosLimit = Math.cos((creaseDeg * Math.PI) / 180);
  const { faceN, faceW, buckets, keys } = collectFaceNormals(pos, triCount);
  const outN = new Float32Array(vCount * 3);
  for (let t = 0; t < triCount; t++) {
    const b = t * 3;
    const fx = faceN[b];
    const fy = faceN[b + 1];
    const fz = faceN[b + 2];
    for (let c = 0; c < 3; c++) {
      const vi = b + c;
      writeCreasedVertexNormal(outN, vi, fx, fy, fz, cosLimit, faceN, faceW, buckets.get(keys[vi]));
    }
  }
  geo.setAttribute('normal', new THREE.BufferAttribute(outN, 3));
  return geo;
}

function paintCanyonRockColors(geo, maxH, seed = 0) {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const ny = norm ? norm.getY(i) : 0;
    const hN = Math.max(0, Math.min(1, vy / Math.max(1, maxH)));
    const wet = Math.max(0, Math.min(1, 1 - vy / 2.5));
    const dipY = vy - vx * 0.11 + vz * 0.07;
    const strataA = Math.sin(dipY * 0.72 + Math.sin(vx * 0.14 + vz * 0.13 + seed) * 0.6);
    const strataB = Math.sin(dipY * 2.1 + seed * 1.7);
    const seam = strataB < -0.68 ? -0.18 : 0;
    const band = (strataA > 0.35 ? 0.08 : strataA < -0.35 ? -0.13 : 0) + seam;
    const ledge = Math.max(0, Math.min(1, (ny - 0.48) * 2.1));
    const overhang = Math.max(0, Math.min(1, (-ny - 0.02) * 2.8));
    // Neutral-earthy base lets warm-graded dark_rock_02 shine on sunlit slabs while overhangs stay deep
    let r = 0.92 + hN * 0.08 + band + ledge * 0.14 - overhang * 0.34;
    let g = 0.89 + hN * 0.09 + band * 0.9 - overhang * 0.34 + ledge * 0.13;
    let b = 0.86 + hN * 0.08 + band * 0.82 - overhang * 0.32 + ledge * 0.1;
    if (wet > 0) {
      r *= 1 - wet * 0.46;
      g *= 1 - wet * 0.48;
      b *= 1 - wet * 0.5;
    }
    const o = i * 3;
    col[o] = Math.min(1, Math.max(0.18, r));
    col[o + 1] = Math.min(1, Math.max(0.16, g));
    col[o + 2] = Math.min(1, Math.max(0.15, b));
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function finalizeCanyonRockGeo(rawGeo, maxH, uvTile, seed, creaseDeg = 34) {
  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
  if (geo !== rawGeo) rawGeo.dispose();
  computeCreasedNormals(geo, creaseDeg);
  applyMetricBoxUvs(geo, uvTile, 0.04);
  paintCanyonRockColors(geo, maxH, seed);
  return geo;
}

function buildClusterGeometry(parts, w, h, seed, baseY = -1.2) {
  const entries = [];
  const rawGeos = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const g = buildFracturedMonolith({
      rBot: w * p.rScale,
      h: h * p.hScale,
      radSegs: p.radSegs,
      rings: p.rings,
      seed: seed + i * 3.17,
      planeCount: p.planes,
      crackCount: p.cracks,
      dipX: p.dipX,
      dipZ: p.dipZ,
      tiltX: p.tiltX,
      tiltZ: p.tiltZ,
      baseY,
    });
    rawGeos.push(g);
    entries.push([g, [p.ox * w, 0, p.oz * w], [0, p.rotY || 0, 0]]);
  }
  const merged = mergeStaticGeometry(entries);
  for (let i = 0; i < rawGeos.length; i++) rawGeos[i].dispose();
  return merged;
}

const CLIFF_TOWER_RINGS = [
  { t: 0.0, sx: 1.06, sz: 0.96, cx: 0, cz: 0, tier: 0, twist: 0 },
  { t: 0.25, sx: 0.96, sz: 0.88, cx: 0.04, cz: -0.02, tier: 0, twist: 0.03 },
  { t: 0.3, sx: 0.78, sz: 0.72, cx: 0.1, cz: -0.06, tier: 1, twist: 0.14 },
  { t: 0.36, sx: 0.92, sz: 0.84, cx: 0.12, cz: -0.05, tier: 1, twist: 0.12 },
  { t: 0.63, sx: 0.84, sz: 0.76, cx: 0.18, cz: -0.08, tier: 2, twist: -0.09 },
  { t: 0.68, sx: 0.66, sz: 0.6, cx: 0.24, cz: -0.1, tier: 2, twist: -0.07 },
  { t: 0.73, sx: 0.76, sz: 0.68, cx: 0.26, cz: -0.09, tier: 3, twist: 0.1 },
  { t: 0.94, sx: 0.68, sz: 0.6, cx: 0.28, cz: -0.1, tier: 3, twist: 0.1 },
  { t: 1.0, sx: 0.56, sz: 0.5, cx: 0.27, cz: -0.1, tier: 4, twist: 0.1 },
];

const CLIFF_OVERHANG_RINGS = [
  { t: 0.0, sx: 1.04, sz: 0.94, cx: 0, cz: 0, tier: 0, twist: 0.1 },
  { t: 0.22, sx: 0.92, sz: 0.86, cx: -0.05, cz: 0.02, tier: 0, twist: 0.12 },
  { t: 0.28, sx: 0.72, sz: 0.68, cx: 0.02, cz: 0.04, tier: 1, twist: -0.1 },
  { t: 0.52, sx: 0.76, sz: 0.72, cx: 0.06, cz: 0.05, tier: 1, twist: -0.08 },
  { t: 0.58, sx: 0.96, sz: 0.86, cx: -0.14, cz: 0.06, tier: 2, twist: 0.16 },
  { t: 0.8, sx: 0.9, sz: 0.8, cx: -0.18, cz: 0.07, tier: 2, twist: 0.16 },
  { t: 0.85, sx: 0.74, sz: 0.66, cx: -0.12, cz: 0.04, tier: 3, twist: -0.06 },
  { t: 0.95, sx: 0.7, sz: 0.62, cx: -0.1, cz: 0.03, tier: 3, twist: -0.06 },
  { t: 1.0, sx: 0.58, sz: 0.52, cx: -0.1, cz: 0.03, tier: 4, twist: -0.06 },
];

const CLIFF_FLANK_RINGS = [
  { t: 0.0, sx: 1.06, sz: 0.96, cx: 0, cz: 0, tier: 0, twist: 0.18 },
  { t: 0.34, sx: 0.94, sz: 0.86, cx: 0.04, cz: 0.03, tier: 0, twist: 0.2 },
  { t: 0.4, sx: 0.76, sz: 0.7, cx: 0.1, cz: 0.05, tier: 1, twist: -0.12 },
  { t: 0.46, sx: 0.86, sz: 0.78, cx: 0.12, cz: 0.06, tier: 1, twist: -0.1 },
  { t: 0.82, sx: 0.78, sz: 0.7, cx: 0.15, cz: 0.06, tier: 2, twist: 0.09 },
  { t: 0.94, sx: 0.68, sz: 0.6, cx: 0.14, cz: 0.06, tier: 2, twist: 0.09 },
  { t: 1.0, sx: 0.56, sz: 0.5, cx: 0.14, cz: 0.06, tier: 3, twist: 0.09 },
];

const CLIFF_BASTION_RINGS = [
  { t: 0.0, sx: 1.1, sz: 0.98, cx: 0, cz: 0, tier: 0, twist: 0 },
  { t: 0.42, sx: 0.98, sz: 0.88, cx: 0.06, cz: -0.04, tier: 0, twist: 0.06 },
  { t: 0.48, sx: 0.78, sz: 0.72, cx: 0.12, cz: -0.06, tier: 1, twist: -0.14 },
  { t: 0.86, sx: 0.74, sz: 0.68, cx: 0.14, cz: -0.06, tier: 1, twist: -0.12 },
  { t: 0.95, sx: 0.66, sz: 0.6, cx: 0.14, cz: -0.05, tier: 2, twist: -0.12 },
  { t: 1.0, sx: 0.56, sz: 0.5, cx: 0.14, cz: -0.05, tier: 2, twist: -0.12 },
];

const CLIFF_TALUS_RINGS = [
  { t: 0.0, sx: 1.12, sz: 0.94, cx: 0, cz: 0, tier: 0, twist: 0.1 },
  { t: 0.45, sx: 1.02, sz: 0.86, cx: 0.05, cz: 0.03, tier: 0, twist: 0.14 },
  { t: 0.55, sx: 0.82, sz: 0.72, cx: 0.1, cz: 0.04, tier: 1, twist: -0.08 },
  { t: 0.9, sx: 0.76, sz: 0.66, cx: 0.12, cz: 0.04, tier: 1, twist: -0.08 },
  { t: 1.0, sx: 0.64, sz: 0.56, cx: 0.12, cz: 0.04, tier: 2, twist: -0.08 },
];

const BOULDER_MAIN_RINGS = [
  { t: 0.0, sx: 0.86, sz: 0.78, cx: 0, cz: 0, tier: 0, twist: 0 },
  { t: 0.28, sx: 1.08, sz: 0.94, cx: 0.06, cz: -0.04, tier: 0, twist: 0.08 },
  { t: 0.54, sx: 1.02, sz: 0.88, cx: 0.1, cz: -0.06, tier: 1, twist: -0.12 },
  { t: 0.64, sx: 0.82, sz: 0.72, cx: 0.14, cz: -0.08, tier: 2, twist: 0.12 },
  { t: 0.9, sx: 0.76, sz: 0.66, cx: 0.14, cz: -0.08, tier: 2, twist: 0.12 },
  { t: 1.0, sx: 0.6, sz: 0.52, cx: 0.14, cz: -0.08, tier: 3, twist: 0.12 },
];

const BOULDER_SPLINTER_RINGS = [
  { t: 0.0, sx: 0.9, sz: 0.78, cx: 0, cz: 0, tier: 0, twist: 0.2 },
  { t: 0.38, sx: 1.06, sz: 0.9, cx: -0.06, cz: 0.04, tier: 0, twist: 0.22 },
  { t: 0.78, sx: 0.84, sz: 0.72, cx: -0.1, cz: 0.06, tier: 1, twist: -0.1 },
  { t: 0.94, sx: 0.72, sz: 0.62, cx: -0.1, cz: 0.06, tier: 1, twist: -0.1 },
  { t: 1.0, sx: 0.56, sz: 0.48, cx: -0.1, cz: 0.06, tier: 2, twist: -0.1 },
];

// 3 iconic multi-block cliff clusters (ArtStation modular fractured granite/sandstone)
const CLIFF_CLUSTERS = [
  // v0: Double-Tower Split Monolith (deep vertical cleft + stepped front bastion + talus bench)
  [
    {
      rScale: 0.74,
      hScale: 1.0,
      radSegs: 14,
      rings: CLIFF_TOWER_RINGS,
      planes: 5,
      cracks: 2,
      dipX: 0.12,
      dipZ: -0.07,
      tiltX: 0.11,
      tiltZ: -0.05,
      ox: -0.22,
      oz: -0.08,
      rotY: 0.2,
    },
    {
      rScale: 0.56,
      hScale: 0.62,
      radSegs: 12,
      rings: CLIFF_FLANK_RINGS,
      planes: 5,
      cracks: 1,
      dipX: -0.09,
      dipZ: 0.08,
      tiltX: -0.08,
      tiltZ: 0.06,
      ox: 0.46,
      oz: 0.14,
      rotY: 1.3,
    },
    {
      rScale: 0.52,
      hScale: 0.36,
      radSegs: 10,
      rings: CLIFF_BASTION_RINGS,
      planes: 5,
      cracks: 1,
      dipX: 0.08,
      dipZ: 0.1,
      tiltX: 0.06,
      tiltZ: -0.07,
      ox: 0.12,
      oz: -0.48,
      rotY: 2.4,
    },
    {
      rScale: 0.64,
      hScale: 0.16,
      radSegs: 10,
      rings: CLIFF_TALUS_RINGS,
      planes: 5,
      cracks: 1,
      dipX: 0.06,
      dipZ: -0.06,
      tiltX: -0.05,
      tiltZ: 0.05,
      ox: -0.34,
      oz: 0.42,
      rotY: 0.8,
    },
  ],
  // v1: Cantilevered Overhang Bastion (bold jutting upper crown + undercut shadow cave)
  [
    {
      rScale: 0.72,
      hScale: 1.0,
      radSegs: 14,
      rings: CLIFF_OVERHANG_RINGS,
      planes: 5,
      cracks: 2,
      dipX: -0.13,
      dipZ: 0.07,
      tiltX: -0.1,
      tiltZ: 0.06,
      ox: 0.16,
      oz: -0.12,
      rotY: 0.6,
    },
    {
      rScale: 0.54,
      hScale: 0.74,
      radSegs: 12,
      rings: CLIFF_FLANK_RINGS,
      planes: 5,
      cracks: 1,
      dipX: 0.1,
      dipZ: -0.09,
      tiltX: 0.08,
      tiltZ: -0.05,
      ox: -0.44,
      oz: 0.2,
      rotY: 2.1,
    },
    {
      rScale: 0.54,
      hScale: 0.38,
      radSegs: 10,
      rings: CLIFF_BASTION_RINGS,
      planes: 5,
      cracks: 1,
      dipX: -0.08,
      dipZ: -0.08,
      tiltX: 0.07,
      tiltZ: 0.05,
      ox: 0.44,
      oz: 0.36,
      rotY: 3.5,
    },
    {
      rScale: 0.66,
      hScale: 0.17,
      radSegs: 10,
      rings: CLIFF_TALUS_RINGS,
      planes: 5,
      cracks: 1,
      dipX: 0.05,
      dipZ: 0.06,
      tiltX: -0.04,
      tiltZ: -0.05,
      ox: -0.12,
      oz: -0.46,
      rotY: 1.7,
    },
  ],
  // v2: Cathedral Crag Pillar (towering sheer vertical fracture ribs + twin flanking shoulders)
  [
    {
      rScale: 0.76,
      hScale: 1.0,
      radSegs: 14,
      rings: CLIFF_TOWER_RINGS,
      planes: 6,
      cracks: 2,
      dipX: 0.11,
      dipZ: 0.08,
      tiltX: 0.12,
      tiltZ: 0.06,
      ox: 0.06,
      oz: 0.12,
      rotY: 1.1,
    },
    {
      rScale: 0.54,
      hScale: 0.56,
      radSegs: 12,
      rings: CLIFF_OVERHANG_RINGS,
      planes: 5,
      cracks: 1,
      dipX: -0.11,
      dipZ: -0.06,
      tiltX: -0.09,
      tiltZ: 0.05,
      ox: -0.48,
      oz: -0.22,
      rotY: 0.4,
    },
    {
      rScale: 0.52,
      hScale: 0.32,
      radSegs: 10,
      rings: CLIFF_BASTION_RINGS,
      planes: 5,
      cracks: 1,
      dipX: 0.09,
      dipZ: -0.08,
      tiltX: 0.06,
      tiltZ: -0.06,
      ox: 0.46,
      oz: -0.32,
      rotY: 2.8,
    },
    {
      rScale: 0.68,
      hScale: 0.15,
      radSegs: 10,
      rings: CLIFF_TALUS_RINGS,
      planes: 5,
      cracks: 1,
      dipX: -0.06,
      dipZ: 0.05,
      tiltX: 0.05,
      tiltZ: -0.04,
      ox: -0.2,
      oz: 0.48,
      rotY: 3.9,
    },
  ],
];

const BUTTE_CLUSTERS = [
  // tall: Split Needle Spire (hero mid-river silhouette with flanking shard & cleft)
  [
    {
      rScale: 0.78,
      hScale: 1.0,
      radSegs: 12,
      rings: CLIFF_OVERHANG_RINGS,
      planes: 5,
      cracks: 2,
      dipX: 0.13,
      dipZ: -0.08,
      tiltX: 0.12,
      tiltZ: 0.06,
      ox: -0.16,
      oz: -0.06,
      rotY: 0.4,
    },
    {
      rScale: 0.56,
      hScale: 0.58,
      radSegs: 10,
      rings: CLIFF_FLANK_RINGS,
      planes: 5,
      cracks: 1,
      dipX: -0.1,
      dipZ: 0.09,
      tiltX: -0.08,
      tiltZ: -0.05,
      ox: 0.42,
      oz: 0.22,
      rotY: 2.2,
    },
    {
      rScale: 0.68,
      hScale: 0.22,
      radSegs: 10,
      rings: CLIFF_TALUS_RINGS,
      planes: 5,
      cracks: 1,
      dipX: 0.06,
      dipZ: 0.05,
      tiltX: 0.05,
      tiltZ: -0.04,
      ox: 0.06,
      oz: -0.38,
      rotY: 1.1,
    },
  ],
  // short: Fractured Stepped Mesa Block (wide asymmetric plateau + shoulder)
  [
    {
      rScale: 0.78,
      hScale: 1.0,
      radSegs: 12,
      rings: CLIFF_FLANK_RINGS,
      planes: 5,
      cracks: 2,
      dipX: -0.11,
      dipZ: 0.08,
      tiltX: -0.09,
      tiltZ: 0.05,
      ox: 0.14,
      oz: 0.08,
      rotY: 0.9,
    },
    {
      rScale: 0.58,
      hScale: 0.64,
      radSegs: 10,
      rings: CLIFF_BASTION_RINGS,
      planes: 5,
      cracks: 1,
      dipX: 0.1,
      dipZ: -0.07,
      tiltX: 0.08,
      tiltZ: -0.05,
      ox: -0.4,
      oz: -0.22,
      rotY: 2.6,
    },
    {
      rScale: 0.64,
      hScale: 0.3,
      radSegs: 10,
      rings: CLIFF_TALUS_RINGS,
      planes: 5,
      cracks: 1,
      dipX: 0.06,
      dipZ: 0.06,
      tiltX: -0.05,
      tiltZ: 0.04,
      ox: 0.34,
      oz: -0.36,
      rotY: 4.1,
    },
  ],
];

const BOULDER_CLUSTER = [
  {
    rScale: 0.84,
    hScale: 1.0,
    radSegs: 12,
    rings: BOULDER_MAIN_RINGS,
    planes: 5,
    cracks: 2,
    dipX: 0.12,
    dipZ: -0.08,
    tiltX: 0.11,
    tiltZ: -0.07,
    ox: -0.14,
    oz: -0.06,
    rotY: 0.3,
  },
  {
    rScale: 0.58,
    hScale: 0.72,
    radSegs: 10,
    rings: BOULDER_SPLINTER_RINGS,
    planes: 5,
    cracks: 1,
    dipX: -0.14,
    dipZ: 0.1,
    tiltX: -0.12,
    tiltZ: 0.08,
    ox: 0.42,
    oz: 0.24,
    rotY: 2.0,
  },
];

let cachedCanyonCliffGeos = null;
export function getCanyonCliffBakedAoGeometries() {
  if (cachedCanyonCliffGeos) return cachedCanyonCliffGeos;
  const geos = [0, 1, 2].map((variant) => {
    const h = 24 + (variant % 3) * 6;
    const w = 11 + (variant % 2) * 3;
    const seed = 0.7 + variant * 1.9;
    const merged = buildClusterGeometry(CLIFF_CLUSTERS[variant], w, h, seed, -1.2);
    const geo = finalizeCanyonRockGeo(merged, h, 8.2, seed, 34);
    bakeAssemblyVertexAO([geo], {
      radius: 6.5,
      strength: 1.55,
      hemiWeight: 0.4,
      groundY: 0,
      groundHeight: 4.2,
      groundStrength: 0.48,
    });
    tagAoEntityUserData(geo, 's2_canyon_cliff');
    return geo;
  });
  unwrapAoAtlasGeometries(geos, getAoEntityUnwrapOpts('s2_canyon_cliff'));
  cachedCanyonCliffGeos = geos;
  return geos;
}

let cachedDesertButteGeos = null;
export function getDesertButteBakedAoGeometries() {
  if (cachedDesertButteGeos) return cachedDesertButteGeos;
  const geos = [true, false].map((tall, idx) => {
    const h = tall ? 23 : 13;
    const w = tall ? 4.2 : 5.4;
    const seed = tall ? 1.4 : 3.1;
    const merged = buildClusterGeometry(BUTTE_CLUSTERS[idx], w, h, seed, -0.9);
    const geo = finalizeCanyonRockGeo(merged, h, 6.8, seed, 34);
    bakeAssemblyVertexAO([geo], {
      radius: 5.5,
      strength: 1.5,
      hemiWeight: 0.4,
      groundY: 0,
      groundHeight: 3.6,
      groundStrength: 0.48,
    });
    tagAoEntityUserData(geo, 's2_desert_butte');
    return geo;
  });
  unwrapAoAtlasGeometries(geos, getAoEntityUnwrapOpts('s2_desert_butte'));
  cachedDesertButteGeos = geos;
  return geos;
}

let cachedRiverBoulderGeos = null;
export function getRiverBoulderBakedAoGeometries() {
  if (cachedRiverBoulderGeos) return cachedRiverBoulderGeos;
  const merged = buildClusterGeometry(BOULDER_CLUSTER, 3.2, 2.75, 2.3, -0.9);
  const geo = finalizeCanyonRockGeo(merged, 2.8, 4.6, 2.3, 32);
  const geos = [geo];
  bakeAssemblyVertexAO(geos, {
    radius: 3.8,
    strength: 1.45,
    hemiWeight: 0.38,
    groundY: 0,
    groundHeight: 2.4,
    groundStrength: 0.48,
  });
  unwrapAoAtlasGeometries(geos, getAoEntityUnwrapOpts('s2_river_boulder'));
  for (const g of geos) tagAoEntityUserData(g, 's2_river_boulder');
  cachedRiverBoulderGeos = geos;
  return geos;
}

let cachedCanyonBridgeGeos = null;
export function getCanyonBridgeBakedAoGeometries() {
  if (cachedCanyonBridgeGeos) return cachedCanyonBridgeGeos;
  const [px, dy] = [17.5, 14.5];
  const deckRaw = applyMetricBoxUvs(
    loft(
      [-36, -24, -19.5, -17.5, -15.5, -8, 0, 8, 15.5, 17.5, 19.5, 24, 36].map((sx) => [
        sx,
        3.6,
        dy + 1.5,
        dy + 0.75,
        dy,
        0.96,
        0.74,
      ])
    ).rotateY(Math.PI / 2),
    9.6,
    0.04
  );
  const deckGeo = mergeStaticGeometry([[deckRaw]]);
  deckRaw.dispose();

  const pierBaseGeo = paintUniformColor(scaleCylUvs(cyl(2.05, 2.4, 4.0, 6), 3, 1.0), 0.28, 0.64, 0.58);
  const pierShaftGeo = paintUniformColor(scaleCylUvs(cyl(1.65, 1.98, 9.8, 6), 3, 2.45), 0.96, 0.89, 0.74);
  const pierCapGeo = paintUniformColor(applyMetricBoxUvs(box(4.8, 1.1, 4.4), 4.0, 0.04), 0.88, 0.48, 0.24);
  const pylonBaseGeo = paintUniformColor(applyMetricBoxUvs(box(1.4, 1.4, 1.4), 3.0, 0.04), 0.28, 0.64, 0.58);
  const pylonMastGeo = applyMetricBoxUvs(box(1.06, 3.0, 1.06), 3.0, 0.04);

  const piersGeo = mergeStaticGeometry([
    ...sym2(pierBaseGeo, [px, 1.6, 0]),
    ...sym2(pierShaftGeo, [px, 8.5, 0]),
    ...sym2(pierCapGeo, [px, 13.95, 0]),
    ...sym2(pylonBaseGeo, [px, dy + 2.2, 0]),
  ]);
  pierBaseGeo.dispose();
  pierShaftGeo.dispose();
  pierCapGeo.dispose();
  pylonBaseGeo.dispose();

  const pylonsGeo = mergeStaticGeometry(sym2(pylonMastGeo, [px, dy + 4.4, 0]));
  pylonMastGeo.dispose();

  const geos = [deckGeo, piersGeo, pylonsGeo];
  bakeAssemblyVertexAO(geos, {
    radius: 6.5,
    strength: 1.5,
    hemiWeight: 0.44,
    groundY: 0,
    groundHeight: 3.5,
    groundStrength: 0.46,
    maxOccluders: 96,
  });
  unwrapAoAtlasGeometries(geos, getAoEntityUnwrapOpts('s2_canyon_bridge'));
  for (const g of geos) tagAoEntityUserData(g, 's2_canyon_bridge');
  cachedCanyonBridgeGeos = geos;
  return geos;
}

/** Stepped Arizona sandstone canyon wall flanking the river corridor (single manifold mesa). */
export function createCanyonCliff(m, variant = 0) {
  const g = new THREE.Group();
  const geos = getCanyonCliffBakedAoGeometries();
  const geo = geos[((variant % 3) + 3) % 3];
  const h = 24 + (variant % 3) * 6;
  const w = 11 + (variant % 2) * 3;
  tagAoEntityUserData(addPart(g, geo, m.canyonRockMat), 's2_canyon_cliff');
  addPart(
    g,
    createFootprintCollarGeometry(geo, {
      waterY: 0.08,
      innerInset: 0.75,
      outerBand: Math.min(5.4, w * 0.44),
      radialSegs: 36,
      ringSegs: 2,
      fallbackR: w * 0.94,
    }),
    m.riverFoamMat,
    [0, 0.08, 0],
    RX_NEG
  );
  g.userData = { type: 'canyoncliff', height: h };
  freezeStaticMatrices(g);
  return g;
}

/** Tall desert rock spire / butte rising out of the river (single manifold sandstone spire). */
export function createDesertButte(m, tall = true) {
  const g = new THREE.Group();
  const geos = getDesertButteBakedAoGeometries();
  const geo = tall ? geos[0] : geos[1];
  const h = tall ? 23 : 13;
  const w = tall ? 4.2 : 5.4;
  tagAoEntityUserData(addPart(g, geo, m.canyonButteMat || m.canyonRockMat), 's2_desert_butte');
  addPart(
    g,
    createFootprintCollarGeometry(geo, {
      waterY: 0.08,
      innerInset: 0.5,
      outerBand: Math.min(3.6, w * 0.65),
      radialSegs: 32,
      ringSegs: 2,
      fallbackR: w * 1.02,
    }),
    m.riverFoamMat,
    [0, 0.08, 0],
    RX_NEG
  );
  g.userData = { type: 'butte', radius: w * 0.95, height: h };
  freezeStaticMatrices(g);
  return g;
}

function paintUniformColor(geo, r, g, b) {
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const o = i * 3;
    col[o] = r;
    col[o + 1] = g;
    col[o + 2] = b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function scaleCylUvs(geo, uTiles, vTiles) {
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * uTiles, uv.getY(i) * vTiles);
  return geo;
}

const mkBox3 = (cx, cy, cz, hx, hy, hz) =>
  new THREE.Box3(new THREE.Vector3(cx - hx, cy - hy, cz - hz), new THREE.Vector3(cx + hx, cy + hy, cz + hz));

/** Steel & concrete canyon river bridge spanning across the flight corridor. */
export function createCanyonBridge(m) {
  const g = new THREE.Group();
  const [lod0Root, px, dy] = [addGroup(g), 17.5, 14.5];
  const [deckGeo, piersGeo, pylonsGeo] = getCanyonBridgeBakedAoGeometries();

  tagAoEntityUserData(addPart(lod0Root, deckGeo, m.canyonBridgeMat), 's2_canyon_bridge');
  tagAoEntityUserData(
    addPart(lod0Root, piersGeo, m.canyonBridgeStoneMat || m.oilRigMat || m.canyonBridgeMat),
    's2_canyon_bridge'
  );
  tagAoEntityUserData(
    addPart(lod0Root, pylonsGeo, m.canyonBridgeYellowMat || m.yellowModuleMat),
    's2_canyon_bridge'
  );

  addMerged(lod0Root, sym2(oct(0.44, 0), [px, dy + 6.34, 0]), m.hdrStrobeMat);
  addMerged(lod0Root, sym2(createRadialCollarGeometry(2.1, 5.2, 12, 1), [px, 0.08, 0], RX_NEG), m.riverFoamMat);
  freezeStaticMatrices(lod0Root);
  freezeOne(lod0Root);
  const moduleBounds = {
    pierBaseL: { support: null, box: mkBox3(-px, 1.6, 0, 2.08, 2.0, 2.4) },
    pierBaseR: { support: null, box: mkBox3(px, 1.6, 0, 2.08, 2.0, 2.4) },
    pierShaftL: { support: 'pierBaseL', box: mkBox3(-px, 8.5, 0, 1.72, 4.9, 1.98) },
    pierShaftR: { support: 'pierBaseR', box: mkBox3(px, 8.5, 0, 1.72, 4.9, 1.98) },
    pierCapL: { support: 'pierShaftL', box: mkBox3(-px, 13.95, 0, 2.4, 0.55, 2.2) },
    pierCapR: { support: 'pierShaftR', box: mkBox3(px, 13.95, 0, 2.4, 0.55, 2.2) },
    deck: { support: ['pierCapL', 'pierCapR'], box: mkBox3(0, dy + 0.75, 0, 36, 0.75, 3.6) },
    pylonBaseL: { support: 'deck', box: mkBox3(-px, dy + 2.2, 0, 0.7, 0.7, 0.7) },
    pylonBaseR: { support: 'deck', box: mkBox3(px, dy + 2.2, 0, 0.7, 0.7, 0.7) },
    pylonMastL: { support: 'pylonBaseL', box: mkBox3(-px, dy + 4.4, 0, 0.53, 1.5, 0.53) },
    pylonMastR: { support: 'pylonBaseR', box: mkBox3(px, dy + 4.4, 0, 0.53, 1.5, 0.53) },
    strobeL: { support: 'pylonMastL', box: mkBox3(-px, dy + 6.34, 0, 0.44, 0.44, 0.44) },
    strobeR: { support: 'pylonMastR', box: mkBox3(px, dy + 6.34, 0, 0.44, 0.44, 0.44) },
  };
  g.userData = { type: 'bridge', lod0Root, pierSpanX: px, deckY: dy, deckHalfZ: 3.6, moduleBounds };
  return g;
}

/** Low rocky river sandbar / boulder islet (indexed smooth-shaded manifold river rock). */
export function createRiverBoulder(m) {
  const g = new THREE.Group();
  const geos = getRiverBoulderBakedAoGeometries();
  const geo = geos[0];
  tagAoEntityUserData(addPart(g, geo, m.canyonBoulderMat || m.canyonRockMat), 's2_river_boulder');
  addPart(
    g,
    createFootprintCollarGeometry(geo, {
      waterY: 0.08,
      innerInset: 0.4,
      outerBand: 2.35,
      radialSegs: 28,
      ringSegs: 2,
      fallbackR: 2.6,
    }),
    m.riverFoamMat,
    [0, 0.08, 0],
    RX_NEG
  );
  g.userData = { type: 'boulder' };
  freezeStaticMatrices(g);
  return g;
}

/** Populates the Level 2 Arizona Red Canyon corridor with instanced cliffs, buttes, boulders, and hero bridges. */
export function spawnCanyonScenery(worldPropsGroup, mats) {
  const [list, lodSys] = [[], createSceneryLodSystem(worldPropsGroup)];
  const cliffB = [0, 1, 2].map((v) => lodSys.registerInstancedGroup(createCanyonCliff(mats, v), 6));
  const [bTall, bShort, bldB, brB] = [
    lodSys.registerInstancedGroup(createDesertButte(mats, true), 4),
    lodSys.registerInstancedGroup(createDesertButte(mats, false), 7),
    lodSys.registerInstancedGroup(createRiverBoulder(mats), 8),
    lodSys.registerHeroHorizonGroup(createCanyonBridge(mats), 2),
  ];
  const [tau, side] = [Math.PI * 2, (i) => (i % 2 === 0 ? -1 : 1)];
  for (let i = 0; i < 16; i++)
    pushInstancedSlot(
      list,
      cliffB[i % 3],
      side(i) * (42 + ((i * 5) % 12)),
      0,
      -20 - i * 21,
      'canyoncliff',
      1.45,
      (i * 0.7) % tau,
      { type: 'canyoncliff', height: 24 + (i % 3) * 6 }
    );
  for (let i = 0; i < 10; i++) {
    const t = i % 3 === 0;
    pushInstancedSlot(
      list,
      t ? bTall : bShort,
      side(i) * (22 + ((i * 6) % 11)),
      0,
      -34 - i * 33,
      'butte',
      1.38,
      (i * 1.1) % tau,
      { type: 'butte', radius: (t ? 4.2 : 5.4) * 0.95, height: t ? 23 : 13 }
    );
  }
  for (const bz of [-110, -255]) {
    const mesh = Object.assign(createCanyonBridge(mats), { visible: false });
    mesh.position.set(0, 0, bz);
    worldPropsGroup.add(mesh);
    const it = makeScenerySlot(mesh, 'bridge');
    list.push(it);
    brB.slots.push(it);
  }
  for (let i = 0; i < 8; i++)
    pushInstancedSlot(list, bldB, side(i) * (12 + ((i * 5) % 12)), 0, -46 - i * 40, 'boulder', 1.45, 0, {
      type: 'boulder',
    });
  return attachLodApi(list, lodSys);
}
