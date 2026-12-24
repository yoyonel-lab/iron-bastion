// @ts-check
import * as THREE from 'three';
import { mergeStaticGeometry } from './loft.js';

/**
 * @typedef {Object} MonolithRingSpec
 * @property {number} t Normalized height fraction `[0, 1]`.
 * @property {number} tier Discrete strata tier index.
 * @property {number} sx Local X radius scale.
 * @property {number} sz Local Z radius scale.
 * @property {number} [cx=0] Center X offset factor relative to `rBot`.
 * @property {number} [cz=0] Center Z offset factor relative to `rBot`.
 * @property {number} [twist=0] Angular twist offset (rad).
 *
 * @typedef {Object} FracturedMonolithOptions
 * @property {number} rBot Base radius (m).
 * @property {number} h Total monolith height (m).
 * @property {number} radSegs Radial segment count around perimeter.
 * @property {MonolithRingSpec[]} rings Bottom-to-top ring profiles.
 * @property {number} seed Deterministic pseudo-random seed.
 * @property {number} [planeCount=5] Number of planar fracture cleavage cuts.
 * @property {number} [crackCount=2] Number of vertical crack grooves.
 * @property {number} [dipX=0.11] Strata dip slope along X.
 * @property {number} [dipZ=-0.07] Strata dip slope along Z.
 * @property {number} [tiltX=0.09] Top cap bevel slope along X.
 * @property {number} [tiltZ=-0.05] Top cap bevel slope along Z.
 * @property {number} [baseY=-1.2] Base skirt Y coordinate (m).
 * @property {number} [tierShiftAmp=0.16] Per-tier cleavage plane shift amplitude.
 * @property {number} [jitAmpScale=0.28] Intermediate ring vertical jitter amplitude (m).
 *
 * @typedef {Object} ClusterPartSpec
 * @property {number} rScale Base radius multiplier relative to cluster `w`.
 * @property {number} hScale Height multiplier relative to cluster `h`.
 * @property {number} radSegs Radial segment count.
 * @property {MonolithRingSpec[]} rings Ring profile array.
 * @property {number} [planes] Fracture plane count override.
 * @property {number} [cracks] Crack groove count override.
 * @property {number} [dipX]
 * @property {number} [dipZ]
 * @property {number} [tiltX]
 * @property {number} [tiltZ]
 * @property {number} [baseY]
 * @property {number} [tierShiftAmp]
 * @property {number} [jitAmpScale]
 * @property {number} ox Normalized X offset relative to `w`.
 * @property {number} [oy=0] Normalized Y offset relative to `h`.
 * @property {number} oz Normalized Z offset relative to `w`.
 * @property {number} [rotX=0] Euler X rotation (rad).
 * @property {number} [rotY=0] Euler Y rotation (rad).
 * @property {number} [rotZ=0] Euler Z rotation (rad).
 */

const TAU = Math.PI * 2;
const HASH_MOD_SCALE = 43758.5453;
const DEFAULT_BASE_Y = -1.2;
const DEFAULT_CREASE_DEG = 32;
const VERTEX_WELD_QUANT = 200;
const FRACTURE_MAX_RADIUS = 1.4;
const FRACTURE_MIN_COS = 0.22;

const fracHash = (x) => {
  const s = Math.sin(x * 127.1 + 311.7) * HASH_MOD_SCALE;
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

function evalFracturedRadius(ang, profile, tierIdx, seed, tierShiftAmp = 0.16) {
  let r = FRACTURE_MAX_RADIUS;
  const planes = profile.planes;
  for (let k = 0; k < planes.length; k++) {
    const p = planes[k];
    const shift = (fracHash(seed * 5.1 + tierIdx * 17.3 + k * 3.7) - 0.5) * tierShiftAmp;
    const c = Math.cos(ang - p.ang);
    if (c > FRACTURE_MIN_COS) r = Math.min(r, (p.dist + shift) / c);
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

/**
 * Builds a closed, indexed fractured rock monolith geometry with planar cleavage cuts and strata dip.
 * @param {FracturedMonolithOptions} opts
 * @returns {THREE.BufferGeometry}
 */
export function buildFracturedMonolith({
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
  baseY = DEFAULT_BASE_Y,
  tierShiftAmp = 0.16,
  jitAmpScale = 0.28,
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
    const jitAmp = ri > 0 && ri < rc - 1 ? jitAmpScale : 0;
    for (let j = 0; j < radSegs; j++) {
      const ang = (j / radSegs) * TAU;
      const fr = evalFracturedRadius(ang + (rg.twist || 0), profile, rg.tier, seed, tierShiftAmp);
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
  `${Math.round(pos.getX(vi) * VERTEX_WELD_QUANT)},${Math.round(pos.getY(vi) * VERTEX_WELD_QUANT)},${Math.round(pos.getZ(vi) * VERTEX_WELD_QUANT)}`;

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

function unpackIndexedGeometryInPlace(geo) {
  const unpacked = geo.toNonIndexed();
  geo.setIndex(null);
  for (const name of Object.keys(unpacked.attributes)) {
    geo.setAttribute(name, unpacked.attributes[name]);
  }
  if (unpacked.groups.length) {
    geo.clearGroups();
    for (const grp of unpacked.groups) geo.addGroup(grp.start, grp.count, grp.materialIndex);
  }
  const morphKeys = Object.keys(unpacked.morphAttributes);
  if (morphKeys.length) {
    geo.morphAttributes = {};
    for (const name of morphKeys) geo.morphAttributes[name] = unpacked.morphAttributes[name];
    geo.morphTargetsRelative = unpacked.morphTargetsRelative;
  }
  unpacked.dispose();
}

/**
 * Recomputes area-weighted creased vertex normals on a triangle soup `BufferGeometry`.
 * If the geometry has an index (`geo.index`), it is unpacked in-place into a non-indexed
 * geometry while preserving attributes, groups, and morph attributes. Pre-upload only (before first GPU upload)
 * with in-place unpacking of attributes, groups, and morphAttributes. Faces within `creaseDeg` degrees are smoothed;
 * sharper edges remain hard-faceted.
 * @param {THREE.BufferGeometry} geo Geometry (mutated in place, indexed geometries are unpacked in-place).
 * @param {number} [creaseDeg=32] Maximum dihedral angle (deg) smoothed across shared vertices.
 * @returns {THREE.BufferGeometry}
 */
export function computeCreasedNormals(geo, creaseDeg = DEFAULT_CREASE_DEG) {
  if (geo.index) unpackIndexedGeometryInPlace(geo);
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

/**
 * Builds and merges a multi-monolith rock cluster geometry and disposes intermediate parts.
 * @param {ClusterPartSpec[]} parts Sub-monolith specs.
 * @param {number} w Reference horizontal cluster width (m).
 * @param {number} h Reference cluster height (m).
 * @param {number} seed Base deterministic seed.
 * @param {number} [baseY=-1.2] Default skirt base Y coordinate (m).
 * @returns {THREE.BufferGeometry} Merged non-indexed geometry.
 */
export function buildClusterGeometry(parts, w, h, seed, baseY = DEFAULT_BASE_Y) {
  /** @type {import('./loft.js').StaticPartEntry[]} */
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
      baseY: p.baseY ?? baseY,
      tierShiftAmp: p.tierShiftAmp,
      jitAmpScale: p.jitAmpScale,
    });
    rawGeos.push(g);
    entries.push([g, [p.ox * w, (p.oy || 0) * h, p.oz * w], [p.rotX || 0, p.rotY || 0, p.rotZ || 0]]);
  }
  const merged = mergeStaticGeometry(entries);
  for (let i = 0; i < rawGeos.length; i++) rawGeos[i].dispose();
  return merged;
}
