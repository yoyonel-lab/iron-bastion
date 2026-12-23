// @ts-check
import * as THREE from 'three';
import { addPart, addM, freezeStaticMatrices, ico } from './loft.js';

const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3(1, 1, 1);
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _sc = new THREE.Vector3();
const TAU = Math.PI * 2;

function createPrng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CARD_ROWS_T0 = [
  [0.0, 0.3, 0.7],
  [0.48, 0.06, 0.94],
  [1.0, 0.34, 0.66],
];
const CARD_ROWS_T2 = [
  [0.0, 0.06, 0.94],
  [0.5, 0.02, 0.98],
  [1.0, 0.08, 0.92],
];
const CARD_ROWS_SPRAY = [
  [0.0, 0.14, 0.86],
  [0.5, 0.02, 0.98],
  [1.0, 0.14, 0.86],
];

function getTileRows(tileIdx) {
  if (tileIdx === 0) return CARD_ROWS_T0;
  if (tileIdx === 2) return CARD_ROWS_T2;
  return CARD_ROWS_SPRAY;
}

/** Appends a corner-trimmed 6-vertex (4-tri) arched & gravity-drooped 3D botanical leaf/branchlet card. */
function pushSculptedLeafCard(
  acc,
  tileIdx,
  w,
  h,
  archOut,
  droopTip,
  px,
  py,
  pz,
  yaw,
  pitch,
  roll,
  scx,
  scy,
  scz,
  baseAo,
  topAo
) {
  const tx0 = (tileIdx % 2) * 0.5 + 0.004;
  const txSpan = 0.492;
  const qy = tileIdx >> 1;
  const tyBot = qy === 0 ? 0.504 : 0.004;
  const tySpan = 0.492;
  const rows = getTileRows(tileIdx);

  _euler.set(pitch, yaw, roll, 'YXZ');
  _quat.setFromEuler(_euler);
  _mat4.compose(_pos.set(px, py, pz), _quat, _scale);
  _sc.set(scx, scy, scz);

  const baseIdx = acc.pos.length / 3;
  for (let r = 0; r < 3; r++) {
    const row = rows[r];
    const fy = row[0];
    const ly = fy * h - fy * fy * droopTip;
    const lz = Math.sin(fy * Math.PI * 0.85) * archOut + fy * fy * archOut * 0.65;
    const ao = baseAo + (topAo - baseAo) * Math.pow(fy, 0.72);
    const cr = Math.min(1.0, ao * (0.86 + 0.18 * fy));
    const cg = Math.min(1.0, ao * (0.95 + 0.08 * fy));
    const cb = Math.min(1.0, ao * (0.76 + 0.06 * fy));
    for (let c = 1; c <= 2; c++) {
      const fx = row[c];
      _v.set((fx - 0.5) * w, ly, lz).applyMatrix4(_mat4);
      acc.pos.push(_v.x, _v.y, _v.z);
      _n.subVectors(_v, _sc);
      _n.y += 1.5;
      if (_n.lengthSq() < 1e-4) _n.set(0, 1, 0);
      _n.normalize();
      acc.norm.push(_n.x, _n.y, _n.z);
      acc.uv.push(tx0 + fx * txSpan, tyBot + fy * tySpan);
      acc.col.push(cr, cg, cb);
    }
  }
  acc.idx.push(baseIdx, baseIdx + 1, baseIdx + 2, baseIdx + 1, baseIdx + 3, baseIdx + 2);
  acc.idx.push(baseIdx + 2, baseIdx + 3, baseIdx + 4, baseIdx + 3, baseIdx + 5, baseIdx + 4);
}

/** Appends a flat horizontal water-surface clover/duckweed petal cluster (y = 0.055, zero vertical X-blocks). */
function pushFlatWaterClover(acc, px, pz, r, yaw) {
  const ca = Math.cos(yaw);
  const sa = Math.sin(yaw);
  const baseIdx = acc.pos.length / 3;
  const corners = [
    [-r, -r, 0.08, 0.58],
    [r, -r, 0.42, 0.58],
    [-r, r, 0.08, 0.92],
    [r, r, 0.42, 0.92],
  ];
  for (let i = 0; i < 4; i++) {
    const c = corners[i];
    acc.pos.push(px + c[0] * ca - c[1] * sa, 0.055, pz + c[0] * sa + c[1] * ca);
    acc.norm.push(0, 1, 0);
    acc.uv.push(c[2], c[3]);
    acc.col.push(0.7, 0.82, 0.5);
  }
  acc.idx.push(baseIdx, baseIdx + 2, baseIdx + 1, baseIdx + 1, baseIdx + 2, baseIdx + 3);
}

function finalizeCardGeometry(acc) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(acc.norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(acc.col, 3));
  geo.setIndex(acc.idx);
  geo.computeBoundingSphere();
  return geo;
}

const WALL_VARIANT_ROSETTES = [
  [
    [-0.4, -3.2, 0.0, 1.2],
    [1.0, -0.2, 0.2, 1.32],
    [-0.3, 3.0, 0.0, 1.15],
    [2.6, -1.5, 1.3, 1.35],
  ],
  [
    [0.3, -2.8, 0.1, 1.26],
    [-0.5, 0.9, 0.0, 1.18],
    [2.3, -0.6, 1.2, 1.38],
    [2.6, 2.7, 1.5, 1.28],
  ],
  [
    [-0.3, -2.2, 0.0, 1.16],
    [0.8, 1.3, 0.18, 1.28],
    [2.2, -2.8, 1.2, 1.32],
    [2.8, 0.8, 1.65, 1.35],
  ],
];

function appendShoreRosettes(acc, rng, rosettes) {
  for (let ri = 0; ri < rosettes.length; ri++) {
    const [rx, rz, ry, rsc] = rosettes[ri];
    const aoBase = ry > 0.5 ? 0.34 : 0.26;
    const yawOffset = rng() * TAU;
    for (let k = 0; k < 4; k++) {
      const yaw = yawOffset + (k / 4) * TAU + (rng() - 0.5) * 0.48;
      const isOuter = k < 2;
      const pitch = isOuter ? 0.66 + rng() * 0.36 : 0.3 + rng() * 0.28;
      const roll = (rng() - 0.5) * 0.45;
      const w = (1.52 + rng() * 0.55) * rsc;
      const h = (2.35 + rng() * 0.8) * rsc;
      pushSculptedLeafCard(
        acc,
        0,
        w,
        h,
        (isOuter ? 0.68 : 0.44) * rsc,
        (isOuter ? 0.82 : 0.48) * rsc,
        rx,
        ry + 0.02,
        rz,
        yaw,
        pitch,
        roll,
        rx,
        ry + 0.6,
        rz,
        aoBase,
        0.97
      );
    }
    pushSculptedLeafCard(
      acc,
      1,
      (2.7 + rng() * 0.65) * rsc,
      (3.2 + rng() * 0.75) * rsc,
      0.56 * rsc,
      0.54 * rsc,
      rx + (rng() - 0.5) * 0.4,
      ry + 0.08,
      rz + (rng() - 0.5) * 0.4,
      rng() * TAU,
      0.36 + rng() * 0.34,
      (rng() - 0.5) * 0.42,
      rx,
      ry + 1.2,
      rz,
      0.34,
      0.99
    );
  }
}

function appendShoreMidAndReeds(acc, rng, variant) {
  for (let i = 0; i < 4; i++) {
    const zOff = (i / 3 - 0.5) * 8.4 + (rng() - 0.5) * 1.2;
    const px = 2.0 + (i % 2) * 1.7 + rng() * 1.1;
    const py = 2.1 + (i % 3) * 0.95 + rng() * 0.85;
    pushSculptedLeafCard(
      acc,
      i % 2 === 0 ? 3 : 1,
      4.8 + rng() * 1.3,
      4.5 + rng() * 1.2,
      0.72,
      0.66,
      px,
      py,
      zOff,
      rng() * TAU,
      0.42 + rng() * 0.42,
      (rng() - 0.5) * 0.45,
      px + 0.8,
      py + 1.4,
      zOff,
      0.32,
      0.98
    );
  }

  const reedCount = variant === 1 ? 2 : 3;
  for (let i = 0; i < reedCount; i++) {
    const zOff = (i / Math.max(1, reedCount - 1) - 0.5) * 6.8 + (rng() - 0.5) * 1.6;
    const px = -1.45 - rng() * 0.65;
    const yaw = rng() * TAU;
    pushSculptedLeafCard(
      acc,
      2,
      2.1 + rng() * 0.85,
      1.05 + rng() * 0.72,
      0.24,
      0.26,
      px,
      -0.22,
      zOff,
      yaw,
      0.08 + rng() * 0.22,
      (rng() - 0.5) * 0.18,
      px + 0.4,
      0.5,
      zOff,
      0.42,
      0.96
    );
  }
}

/**
 * Builds organic 3D volumetric broadleaf rosettes (outer drooping, inner arching), sprays & irregular fine reeds.
 * @param {number} [seed=818]
 * @param {number} [variant=0]
 * @returns {THREE.BufferGeometry}
 */
export function buildBotanicalShoreWallGeo(seed = 818, variant = 0) {
  const rng = createPrng(seed + variant * 97);
  const acc = { pos: [], norm: [], uv: [], col: [], idx: [] };
  appendShoreRosettes(acc, rng, WALL_VARIANT_ROSETTES[variant % WALL_VARIANT_ROSETTES.length]);
  appendShoreMidAndReeds(acc, rng, variant);
  for (let i = 0; i < 6; i++) {
    pushFlatWaterClover(acc, -2.2 - rng() * 3.2, (rng() - 0.5) * 8.4, 0.25 + rng() * 0.22, rng() * TAU);
  }
  return finalizeCardGeometry(acc);
}

/**
 * Builds grounded 3D dome-shaped tree-canopy branchlets anchored over mid-story (zero floating flat slices).
 * @param {number} [seed=919]
 * @param {number} [variant=0]
 * @returns {THREE.BufferGeometry}
 */
export function buildBotanicalCanopyGeo(seed = 919, variant = 0) {
  const rng = createPrng(seed + variant * 113);
  const acc = { pos: [], norm: [], uv: [], col: [], idx: [] };
  const branchCount = 7;
  const baseYaw = rng() * TAU;
  for (let i = 0; i < branchCount; i++) {
    const theta = baseYaw + (i / branchCount) * TAU + (rng() - 0.5) * 0.42;
    const tier = i % 2;
    const rad = 2.1 + tier * 1.8 + rng() * 1.1;
    const px = Math.cos(theta) * rad * 0.85;
    const pz = Math.sin(theta) * rad * 1.1;
    const py = 4.4 + (tier === 0 ? 1.5 : -0.4) + rng() * 1.2;
    const sz = 5.2 + rng() * 1.7;
    const yaw = theta + (rng() - 0.5) * 0.55;
    const pitch = (tier === 0 ? 0.44 : 0.72) + rng() * 0.24;
    pushSculptedLeafCard(
      acc,
      i % 3 === 0 ? 1 : 3,
      sz,
      sz * 0.98,
      0.76,
      0.74,
      px,
      py,
      pz,
      yaw,
      pitch,
      (rng() - 0.5) * 0.42,
      0.5,
      5.8,
      0,
      0.3,
      0.98
    );
  }
  return finalizeCardGeometry(acc);
}

function appendBossFrontShore(acc, rng, side, z) {
  for (let r = 0; r < 2; r++) {
    const bx = side * (17.8 + r * 3.6 + rng() * 2.0);
    const bz = z + (r - 0.5) * 3.6 + (rng() - 0.5) * 1.4;
    const by = r === 0 ? -0.15 : 0.45 + rng() * 0.55;
    const yaw0 = rng() * TAU;
    for (let k = 0; k < 5; k++) {
      const yaw = yaw0 + (k / 5) * TAU + (rng() - 0.5) * 0.42;
      const isOuter = k < 3;
      const sc = 1.55 + rng() * 0.52;
      pushSculptedLeafCard(
        acc,
        0,
        (1.85 + rng() * 0.55) * sc,
        (2.65 + rng() * 0.85) * sc,
        (isOuter ? 0.78 : 0.5) * sc,
        (isOuter ? 0.88 : 0.54) * sc,
        bx + (rng() - 0.5) * 1.6,
        by,
        bz + (rng() - 0.5) * 1.6,
        yaw,
        isOuter ? 0.64 + rng() * 0.36 : 0.3 + rng() * 0.3,
        (rng() - 0.5) * 0.42,
        bx + side * 0.6,
        by + 0.9,
        bz,
        0.26,
        0.98
      );
    }
  }
  for (let i = 0; i < 2; i++) {
    const px = side * (16.2 + rng() * 1.4);
    const pz = z + (i - 0.5) * 3.4 + (rng() - 0.5) * 1.2;
    pushSculptedLeafCard(
      acc,
      2,
      2.7 + rng() * 0.9,
      1.5 + rng() * 0.75,
      0.28,
      0.3,
      px,
      -0.22,
      pz,
      rng() * TAU,
      0.08 + rng() * 0.22,
      (rng() - 0.5) * 0.18,
      px + side * 0.4,
      0.6,
      pz,
      0.4,
      0.96
    );
  }
}

function appendBossBankTiers(acc, rng, side, z, skipFront) {
  const gX = skipFront ? [29.5, 34.5, 39.5, 32.5] : [20.2, 24.8, 30.2, 36.2];
  for (let i = 0; i < 4; i++) {
    const px = side * (gX[i] + rng() * 2.8);
    const py = -0.25 + (i % 2) * 0.7 + rng() * 0.55;
    const pz = z + (rng() - 0.5) * 5.6;
    const sz = 5.6 + rng() * 2.4;
    pushSculptedLeafCard(
      acc,
      i % 2 === 0 ? 1 : 3,
      sz,
      sz * 0.88,
      0.86,
      0.84,
      px,
      py,
      pz,
      rng() * TAU,
      0.56 + rng() * 0.42,
      (rng() - 0.5) * 0.44,
      px + side * 0.8,
      py + 1.2,
      pz,
      0.24,
      0.95
    );
  }
  const bankX = skipFront ? [30.5, 35.5, 40.0, 33.5, 38.5] : [21.0, 25.8, 31.2, 36.8, 28.5];
  const bankY = skipFront ? [2.2, 4.6, 7.2, 8.8, 11.2] : [2.0, 3.8, 5.8, 5.4, 9.0];
  for (let i = 0; i < 5; i++) {
    const px = side * (bankX[i] + rng() * 2.8);
    const py = bankY[i] + rng() * 1.6;
    const pz = z + (rng() - 0.5) * 5.8;
    const sz = (i >= 3 ? 6.8 : 5.8) + rng() * 2.2;
    pushSculptedLeafCard(
      acc,
      i % 2 === 0 ? 3 : 1,
      sz,
      sz * 0.96,
      0.84,
      0.8,
      px,
      py,
      pz,
      rng() * TAU,
      0.4 + rng() * 0.44,
      (rng() - 0.5) * 0.45,
      px + side * 1.2,
      py + 1.6,
      pz,
      0.28,
      0.99
    );
  }
}

function appendBossShoreStation(acc, rng, side, z, skipFront = false) {
  if (!skipFront) appendBossFrontShore(acc, rng, side, z);
  appendBossBankTiers(acc, rng, side, z, skipFront);
  for (let i = 0; i < 3; i++) {
    pushFlatWaterClover(
      acc,
      side * (12.2 + rng() * 4.8),
      z + (rng() - 0.5) * 6.4,
      0.32 + rng() * 0.26,
      rng() * TAU
    );
  }
}

/**
 * Builds dense 3-tier 3D botanical riverbank & waterfall-ledge foliage framing the S3 Mecha-Boa Boss basin.
 * @param {number} [seed=1337]
 * @returns {THREE.BufferGeometry}
 */
export function buildBossBasinFoliageGeo(seed = 1337) {
  const rng = createPrng(seed);
  const acc = { pos: [], norm: [], uv: [], col: [], idx: [] };
  for (let i = 0; i < 18; i++) {
    const z = 9 + i * 7.6;
    // Leave generous cove clearing around moored stilt hut/dock at right z ~ 88
    const skipRight = Math.abs(z - 88) < 10.5;
    appendBossShoreStation(acc, rng, -1, z + (rng() - 0.5) * 1.6, false);
    appendBossShoreStation(acc, rng, 1, z + 3.4 + (rng() - 0.5) * 1.6, skipRight);
  }
  const cliffClusters = [
    [-24, 1, 10],
    [24, 1, 10],
    [-46, 2, 11],
    [46, 2, 11],
    // Anchored solidly on continuous escarpment plateau rim & outward buttresses (zero floating cards)
    [-34.0, 34.0, 1.5],
    [35.0, 31.6, 1.5],
    [-25, 28.4, -9.2],
    [-13, 25.8, -11.2],
    [0, 25.0, -11.6],
    [13, 25.6, -11.2],
    [25, 28.0, -9.2],
    [-42, 39.2, -3.5],
    [43, 37.4, -3.5],
    [-57, 40.6, -3.5],
    [59, 38.6, -3.5],
    [-72, 39.2, -4.5],
    [74, 37.4, -4.5],
    [-88, 37.6, -5.5],
    [90, 35.8, -5.5],
    // Anchored flush inside central wet rock spur crown
    [-0.6, 20.6, -1.8],
  ];
  for (let ci = 0; ci < cliffClusters.length; ci++) {
    const [cx, cy, cz] = cliffClusters[ci];
    for (let k = 0; k < 3; k++) {
      const sz = 6.2 + rng() * 2.6;
      pushSculptedLeafCard(
        acc,
        k % 2 === 0 ? 3 : 1,
        sz,
        sz * 0.94,
        0.82,
        0.78,
        cx + (rng() - 0.5) * 6.5,
        cy + (rng() - 0.5) * 2.4,
        cz + rng() * 2.6,
        rng() * TAU,
        0.48 + rng() * 0.44,
        (rng() - 0.5) * 0.42,
        cx,
        cy + 1.8,
        cz,
        0.3,
        0.99
      );
    }
  }
  return finalizeCardGeometry(acc);
}

function wrapFoliageCardGroup(geo, mats, height) {
  const g = new THREE.Group();
  const mesh = addPart(g, geo, mats.jungleFoliageCardMat);
  mesh.userData.shadowCaster = false;
  freezeStaticMatrices(g);
  g.userData = { type: 'junglebank', height, shadowCaster: false };
  return g;
}

/**
 * Creates a botanical shore wall `Group` (`shadowCaster = false`) for instanced S3 riverbank foliage.
 * @param {{ jungleFoliageCardMat: THREE.Material }} mats
 * @param {number} [variant=0]
 * @returns {THREE.Group}
 */
export const createJungleFoliageWall = (mats, variant = 0) =>
  wrapFoliageCardGroup(buildBotanicalShoreWallGeo(818, variant), mats, 7.2);

/**
 * Creates a botanical canopy branchlet `Group` (`shadowCaster = false`) for instanced S3 mid-story canopies.
 * @param {{ jungleFoliageCardMat: THREE.Material }} mats
 * @param {number} [variant=0]
 * @returns {THREE.Group}
 */
export const createJungleFoliageCanopy = (mats, variant = 0) =>
  wrapFoliageCardGroup(buildBotanicalCanopyGeo(919, variant), mats, 11.4);

/**
 * Creates a low-poly planar-reflection proxy `Group` replacing alpha-tested foliage cards in water reflections.
 * @param {{ jungleCanopyDeepMat: THREE.Material }} mats
 * @returns {THREE.Group}
 */
export function createJungleFoliageReflectionProxy(mats) {
  const g = new THREE.Group();
  const bush = ico(4.2, 0).scale(0.85, 0.58, 1.35);
  addM(g, mats.jungleCanopyDeepMat, [bush, [1.2, 2.8, -3.2]], [bush, [1.2, 3.2, 3.2]]);
  freezeStaticMatrices(g);
  return g;
}
