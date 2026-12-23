// @ts-check
import * as THREE from 'three';
import { applyMetricBoxUvs, addPart, freezeStaticMatrices } from './loft.js';
import { buildClusterGeometry, computeCreasedNormals } from './fracturedRock.js';
import { createFootprintCollarGeometry } from '../graphics/waterCollar.js';
import { bakeSeaStackRockAo, tagSceneryAoMesh, unwrapSeaStackAtlas } from './sceneryAoBind.js';

/**
 * @typedef {import('./loft.js').Vec3Tuple} Vec3Tuple
 * @typedef {import('./fracturedRock.js').ClusterPartSpec} ClusterPartSpec
 * @typedef {{
 *   tall: boolean,
 *   w: number,
 *   h: number,
 *   seed: number,
 *   fallbackR: number,
 *   parts: ClusterPartSpec[]
 * }} SeaStackVariantSpec
 * @typedef {{
 *   reliefRockMat: THREE.Material,
 *   reliefRockDarkMat?: THREE.Material,
 *   foamCollarMat: THREE.Material
 * }} SeaStackMaterials
 */

/** @type {Vec3Tuple} */
const RX_NEG = [-Math.PI / 2, 0, 0];
const SEA_STACK_BASE_Y = -1.2;
const SEA_STACK_CREASE_DEG = 32;
const SEA_STACK_UV_TILE_M = 5.2;

/**
 * Paints procedural coastal rock vertex colors (`color` attribute) with wet tidal darkening,
 * overhang shading, and salt-ledge highlights.
 * @param {THREE.BufferGeometry} geo Target geometry (mutated in place).
 * @param {number} maxH Reference height (m) for vertical gradient normalization.
 * @param {number} [seed=1.0] Deterministic wave phase seed.
 * @returns {THREE.BufferGeometry}
 */
export function paintCoastalRockColors(geo, maxH, seed = 1.0) {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const col = new Float32Array(pos.count * 3);
  const invMaxH = 1 / Math.max(1, maxH);
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const ny = norm ? norm.getY(i) : 0;
    const hN = Math.max(0, Math.min(1, vy * invMaxH));
    const splashY = vy + Math.sin(vx * 0.72 + vz * 0.64 + seed) * 0.38;
    const wet = splashY < 3.5 ? Math.max(0, Math.min(1, 1 - splashY / 3.5)) : 0;
    const seam = Math.sin((vy - vx * 0.14 + vz * 0.08) * 1.9 + seed) < -0.68 ? -0.14 : 0;
    const overhang = Math.max(0, Math.min(1, (-ny - 0.02) * 2.6)) * 0.3;
    const saltLedge = Math.max(0, Math.min(1, (ny - 0.44) * 2.0)) * Math.min(1, Math.max(0, vy) / 4.5) * 0.15;
    const macro = 0.9 + 0.1 * Math.sin(vx * 0.34 + vy * 0.25 - vz * 0.31);
    let r = (0.86 + hN * 0.1) * macro + seam - overhang + saltLedge;
    let g = (0.89 + hN * 0.1) * macro + seam - overhang + saltLedge;
    let b = (0.93 + hN * 0.08) * macro + seam - overhang + saltLedge;
    if (wet > 0) {
      r *= 1 - wet * 0.52;
      g *= 1 - wet * 0.44;
      b *= 1 - wet * 0.46;
    }
    const o = i * 3;
    col[o] = Math.min(1, Math.max(0.12, r));
    col[o + 1] = Math.min(1, Math.max(0.12, g));
    col[o + 2] = Math.min(1, Math.max(0.12, b));
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

const HEADLAND_RINGS = [
  { t: 0.0, sx: 1.12, sz: 0.98, cx: 0, cz: 0, tier: 0, twist: 0 },
  { t: 0.16, sx: 0.96, sz: 0.88, cx: 0.04, cz: -0.02, tier: 0, twist: 0.04 },
  { t: 0.28, sx: 0.86, sz: 0.8, cx: 0.08, cz: -0.04, tier: 1, twist: 0.11 },
  { t: 0.42, sx: 0.9, sz: 0.82, cx: 0.12, cz: -0.05, tier: 1, twist: 0.08 },
  { t: 0.56, sx: 0.78, sz: 0.72, cx: 0.16, cz: -0.07, tier: 2, twist: -0.08 },
  { t: 0.7, sx: 0.68, sz: 0.62, cx: 0.2, cz: -0.08, tier: 2, twist: -0.06 },
  { t: 0.82, sx: 0.62, sz: 0.54, cx: 0.24, cz: -0.09, tier: 3, twist: 0.09 },
  { t: 0.92, sx: 0.5, sz: 0.44, cx: 0.26, cz: -0.1, tier: 3, twist: 0.11 },
  { t: 1.0, sx: 0.34, sz: 0.3, cx: 0.28, cz: -0.1, tier: 4, twist: 0.12 },
];

const NEEDLE_RINGS = [
  { t: 0.0, sx: 1.08, sz: 0.95, cx: 0, cz: 0, tier: 0, twist: 0 },
  { t: 0.22, sx: 0.88, sz: 0.82, cx: 0.05, cz: 0.03, tier: 0, twist: 0.08 },
  { t: 0.45, sx: 0.72, sz: 0.66, cx: 0.1, cz: 0.05, tier: 1, twist: -0.06 },
  { t: 0.68, sx: 0.56, sz: 0.5, cx: 0.14, cz: 0.06, tier: 2, twist: 0.1 },
  { t: 0.86, sx: 0.38, sz: 0.34, cx: 0.16, cz: 0.07, tier: 3, twist: 0.12 },
  { t: 1.0, sx: 0.16, sz: 0.15, cx: 0.18, cz: 0.08, tier: 3, twist: 0.14 },
];

const BOULDER_RINGS = [
  { t: 0.0, sx: 1.1, sz: 0.96, cx: 0, cz: 0, tier: 0, twist: 0 },
  { t: 0.26, sx: 0.98, sz: 0.88, cx: -0.04, cz: 0.03, tier: 0, twist: -0.05 },
  { t: 0.55, sx: 0.82, sz: 0.74, cx: -0.07, cz: 0.05, tier: 1, twist: 0.07 },
  { t: 0.82, sx: 0.62, sz: 0.56, cx: -0.09, cz: 0.06, tier: 2, twist: 0.09 },
  { t: 1.0, sx: 0.4, sz: 0.36, cx: -0.1, cz: 0.06, tier: 2, twist: 0.1 },
];

const SKERRY_RINGS = [
  { t: 0.0, sx: 1.15, sz: 0.95, cx: 0, cz: 0, tier: 0, twist: 0 },
  { t: 0.36, sx: 0.96, sz: 0.84, cx: 0.02, cz: -0.02, tier: 0, twist: 0.06 },
  { t: 0.72, sx: 0.74, sz: 0.66, cx: 0.04, cz: -0.03, tier: 1, twist: -0.05 },
  { t: 1.0, sx: 0.44, sz: 0.4, cx: 0.05, cz: -0.03, tier: 1, twist: -0.04 },
];

const REEF_MASSIF_RINGS = [
  { t: 0.0, sx: 1.12, sz: 0.98, cx: 0, cz: 0, tier: 0, twist: 0 },
  { t: 0.18, sx: 0.96, sz: 0.86, cx: -0.04, cz: 0.02, tier: 0, twist: -0.05 },
  { t: 0.34, sx: 0.88, sz: 0.78, cx: -0.08, cz: 0.03, tier: 1, twist: 0.09 },
  { t: 0.52, sx: 0.78, sz: 0.7, cx: -0.12, cz: 0.05, tier: 1, twist: 0.11 },
  { t: 0.68, sx: 0.68, sz: 0.6, cx: -0.15, cz: 0.06, tier: 2, twist: -0.08 },
  { t: 0.84, sx: 0.56, sz: 0.5, cx: -0.17, cz: 0.07, tier: 2, twist: -0.06 },
  { t: 0.94, sx: 0.44, sz: 0.4, cx: -0.18, cz: 0.07, tier: 3, twist: 0.08 },
  { t: 1.0, sx: 0.3, sz: 0.28, cx: -0.19, cz: 0.08, tier: 3, twist: 0.09 },
];

const MONOLITH_MAIN_RINGS = [
  { t: 0.0, sx: 1.14, sz: 1.04, cx: 0.0, cz: 0, tier: 0, twist: 0 },
  { t: 0.22, sx: 1.02, sz: 0.94, cx: 0.02, cz: -0.01, tier: 0, twist: 0.03 },
  { t: 0.28, sx: 0.84, sz: 0.78, cx: 0.05, cz: -0.03, tier: 1, twist: 0.12 },
  { t: 0.34, sx: 0.95, sz: 0.86, cx: 0.06, cz: -0.03, tier: 1, twist: 0.1 },
  { t: 0.58, sx: 0.86, sz: 0.78, cx: 0.1, cz: -0.04, tier: 2, twist: -0.08 },
  { t: 0.64, sx: 0.7, sz: 0.64, cx: 0.13, cz: -0.05, tier: 2, twist: -0.06 },
  { t: 0.7, sx: 0.78, sz: 0.72, cx: 0.14, cz: -0.05, tier: 3, twist: 0.08 },
  { t: 0.92, sx: 0.64, sz: 0.58, cx: 0.15, cz: -0.05, tier: 3, twist: 0.08 },
  { t: 1.0, sx: 0.44, sz: 0.4, cx: 0.15, cz: -0.05, tier: 4, twist: 0.08 },
];

const MONOLITH_SHOULDER_RINGS = [
  { t: 0.0, sx: 1.16, sz: 1.04, cx: 0.0, cz: 0, tier: 0, twist: 0.08 },
  { t: 0.32, sx: 1.0, sz: 0.92, cx: 0.02, cz: 0.01, tier: 0, twist: 0.1 },
  { t: 0.39, sx: 0.82, sz: 0.76, cx: 0.05, cz: 0.02, tier: 1, twist: -0.1 },
  { t: 0.46, sx: 0.9, sz: 0.82, cx: 0.06, cz: 0.02, tier: 1, twist: -0.08 },
  { t: 0.82, sx: 0.74, sz: 0.68, cx: 0.08, cz: 0.03, tier: 2, twist: 0.06 },
  { t: 1.0, sx: 0.48, sz: 0.44, cx: 0.08, cz: 0.03, tier: 3, twist: 0.06 },
];

const UNDERCUT_CLIFF_RINGS = [
  { t: 0.0, sx: 1.06, sz: 0.96, cx: 0.0, cz: 0, tier: 0, twist: 0 },
  { t: 0.12, sx: 0.86, sz: 0.82, cx: 0.02, cz: 0.01, tier: 0, twist: 0.04 },
  { t: 0.18, sx: 0.78, sz: 0.76, cx: 0.04, cz: 0.02, tier: 1, twist: -0.06 },
  { t: 0.25, sx: 0.8, sz: 0.78, cx: 0.03, cz: 0.02, tier: 1, twist: -0.05 },
  { t: 0.36, sx: 1.08, sz: 0.96, cx: -0.06, cz: 0.02, tier: 2, twist: 0.11 },
  { t: 0.44, sx: 1.22, sz: 1.04, cx: -0.1, cz: 0.03, tier: 2, twist: 0.12 },
  { t: 0.58, sx: 1.04, sz: 0.9, cx: -0.08, cz: 0.02, tier: 3, twist: -0.08 },
  { t: 0.74, sx: 0.86, sz: 0.74, cx: -0.04, cz: 0.01, tier: 3, twist: -0.06 },
  { t: 0.88, sx: 0.68, sz: 0.58, cx: -0.02, cz: 0.0, tier: 4, twist: 0.07 },
  { t: 1.0, sx: 0.44, sz: 0.38, cx: 0.0, cz: -0.01, tier: 4, twist: 0.09 },
];

/** @type {SeaStackVariantSpec[]} */
const VARIANT_SPECS = [
  {
    tall: true,
    w: 4.6,
    h: 22.8,
    seed: 2.4,
    fallbackR: 4.8,
    parts: [
      {
        rScale: 1.0,
        hScale: 1.0,
        ox: 0,
        oz: 0,
        radSegs: 11,
        rings: HEADLAND_RINGS,
        planes: 5,
        cracks: 2,
        dipX: 0.14,
        dipZ: -0.08,
        tiltX: 0.11,
        tiltZ: -0.06,
      },
      {
        rScale: 0.48,
        hScale: 0.65,
        ox: 0.78,
        oz: 0.24,
        rotY: 0.9,
        radSegs: 8,
        rings: NEEDLE_RINGS,
        planes: 4,
        cracks: 1,
        dipX: -0.1,
        dipZ: 0.08,
        tiltX: -0.08,
        tiltZ: 0.05,
      },
      {
        rScale: 0.72,
        hScale: 0.33,
        ox: -0.62,
        oz: 0.48,
        rotY: -1.1,
        radSegs: 8,
        rings: BOULDER_RINGS,
        planes: 5,
        cracks: 1,
        dipX: 0.08,
        dipZ: 0.06,
        tiltX: 0.07,
        tiltZ: 0.04,
      },
      {
        rScale: 0.6,
        hScale: 0.16,
        ox: 0.32,
        oz: -0.68,
        rotY: 2.1,
        radSegs: 7,
        rings: SKERRY_RINGS,
        planes: 4,
        cracks: 1,
        dipX: 0.05,
        dipZ: -0.04,
        tiltX: 0.04,
        tiltZ: -0.03,
      },
    ],
  },
  {
    tall: false,
    w: 5.6,
    h: 14.5,
    seed: 5.2,
    fallbackR: 6.2,
    parts: [
      {
        rScale: 0.82,
        hScale: 1.0,
        ox: -0.2,
        oz: 0,
        radSegs: 12,
        rings: REEF_MASSIF_RINGS,
        planes: 5,
        cracks: 2,
        dipX: 0.13,
        dipZ: -0.07,
        tiltX: 0.1,
        tiltZ: -0.05,
      },
      {
        rScale: 0.6,
        hScale: 0.47,
        ox: 0.58,
        oz: 0.23,
        rotY: 1.4,
        radSegs: 10,
        rings: BOULDER_RINGS,
        planes: 5,
        cracks: 1,
        dipX: -0.09,
        dipZ: 0.06,
        tiltX: -0.07,
        tiltZ: 0.05,
      },
      {
        rScale: 0.5,
        hScale: 0.24,
        ox: 0.32,
        oz: -0.54,
        rotY: -1.8,
        radSegs: 9,
        rings: SKERRY_RINGS,
        planes: 4,
        cracks: 1,
        dipX: 0.06,
        dipZ: -0.05,
        tiltX: 0.05,
        tiltZ: -0.04,
      },
    ],
  },
  {
    tall: true,
    w: 4.8,
    h: 22.8,
    seed: 1.7,
    fallbackR: 4.8,
    parts: [
      {
        rScale: 0.74,
        hScale: 1.0,
        ox: 0.0,
        oz: 0.0,
        rotY: 0.2,
        radSegs: 11,
        rings: MONOLITH_MAIN_RINGS,
        planes: 6,
        cracks: 2,
        dipX: 0.06,
        dipZ: -0.04,
        tiltX: 0.32,
        tiltZ: -0.15,
        tierShiftAmp: 0.1,
      },
      {
        rScale: 0.58,
        hScale: 0.68,
        ox: -0.58,
        oz: 0.28,
        rotY: 0.75,
        radSegs: 9,
        rings: MONOLITH_SHOULDER_RINGS,
        planes: 6,
        cracks: 1,
        dipX: 0.05,
        dipZ: 0.04,
        tiltX: -0.26,
        tiltZ: 0.14,
        tierShiftAmp: 0.1,
      },
      {
        rScale: 0.52,
        hScale: 0.44,
        ox: 0.54,
        oz: -0.32,
        rotY: -0.85,
        radSegs: 8,
        rings: MONOLITH_SHOULDER_RINGS,
        planes: 5,
        cracks: 1,
        dipX: -0.05,
        dipZ: 0.04,
        tiltX: 0.22,
        tiltZ: 0.12,
        tierShiftAmp: 0.1,
      },
      {
        rScale: 0.72,
        hScale: 0.18,
        ox: 0.18,
        oz: 0.58,
        rotY: 1.25,
        radSegs: 8,
        rings: SKERRY_RINGS,
        planes: 6,
        cracks: 2,
        dipX: 0.04,
        dipZ: -0.03,
        tiltX: 0.09,
        tiltZ: -0.05,
        tierShiftAmp: 0.11,
      },
    ],
  },
  {
    tall: false,
    w: 5.6,
    h: 15.0,
    seed: 4.8,
    fallbackR: 6.2,
    parts: [
      {
        rScale: 0.74,
        hScale: 1.0,
        ox: -0.14,
        oz: 0,
        radSegs: 13,
        rings: UNDERCUT_CLIFF_RINGS,
        planes: 5,
        cracks: 2,
        dipX: 0.14,
        dipZ: -0.08,
        tiltX: 0.11,
        tiltZ: -0.06,
      },
      {
        rScale: 0.56,
        hScale: 0.32,
        ox: 0.64,
        oz: 0.24,
        rotY: 1.3,
        radSegs: 10,
        rings: BOULDER_RINGS,
        planes: 5,
        cracks: 1,
        dipX: -0.08,
        dipZ: 0.05,
        tiltX: -0.06,
        tiltZ: 0.04,
      },
    ],
  },
];

/** @type {{ rockGeos: THREE.BufferGeometry[], collarGeos: THREE.BufferGeometry[] } | null} */
let sharedSeaStackCache = null;

function getSeaStackCache() {
  if (sharedSeaStackCache) return sharedSeaStackCache;
  const rockGeos = VARIANT_SPECS.map((spec) => {
    const rawGeo = buildClusterGeometry(spec.parts, spec.w, spec.h, spec.seed, SEA_STACK_BASE_Y);
    const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
    if (geo !== rawGeo) rawGeo.dispose();
    computeCreasedNormals(geo, SEA_STACK_CREASE_DEG);
    applyMetricBoxUvs(geo, SEA_STACK_UV_TILE_M, 0.04);
    paintCoastalRockColors(geo, spec.h, spec.seed);
    return bakeSeaStackRockAo(geo);
  });
  unwrapSeaStackAtlas(rockGeos);
  const collarGeos = rockGeos.map((geo, idx) =>
    createFootprintCollarGeometry(geo, {
      waterY: 0.08,
      innerInset: 0.45,
      outerBand: 4.6,
      radialSegs: 36,
      ringSegs: 2,
      fallbackR: VARIANT_SPECS[idx].fallbackR,
    })
  );
  sharedSeaStackCache = { rockGeos, collarGeos };
  return sharedSeaStackCache;
}

/**
 * Returns the 4 process-cached baked-AO coastal sea-stack rock geometries (`s1_sea_stacks`).
 * @returns {THREE.BufferGeometry[]}
 */
export function getSeaStackBakedAoGeometries() {
  return getSeaStackCache().rockGeos;
}

/**
 * Builds an S1 coastal sea-stack monolith + shoreline foam collar group.
 * @param {SeaStackMaterials} m
 * @param {boolean} [tall=true]
 * @param {number} [variant=0] Even => headland/reef; odd => monolith/undercut.
 * @param {boolean} [dark=false] Use `reliefRockDarkMat` when available.
 * @returns {THREE.Group}
 */
export function createSeaStack(m, tall = true, variant = 0, dark = false) {
  const idx = variant & 1 ? (tall ? 2 : 3) : tall ? 0 : 1;
  const { rockGeos, collarGeos } = getSeaStackCache();
  const mat = dark ? m.reliefRockDarkMat || m.reliefRockMat : m.reliefRockMat;
  const g = new THREE.Group();
  tagSceneryAoMesh(addPart(g, rockGeos[idx], mat), 's1_sea_stacks');
  addPart(g, collarGeos[idx], m.foamCollarMat, [0, 0.08, 0], RX_NEG);
  g.userData = {
    type: 'seastack',
    radius: (tall ? 4.8 : 6.2) * 0.85,
    height: tall ? 22 : 14,
    variant,
  };
  freezeStaticMatrices(g);
  return g;
}
