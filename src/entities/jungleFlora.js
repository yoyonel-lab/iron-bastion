// @ts-check
import * as THREE from 'three';
import { bakeAssemblyVertexAO, bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData } from '../core/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import { createFootprintCollarGeometry, createRadialCollarGeometry } from '../graphics/waterCollar.js';
import {
  applyMetricBoxUvs,
  makeIndexedGeo,
  freezeStaticMatrices,
  addPart,
  addM,
  mergeStaticGeometry,
  perturbGeo,
  cyl,
  ico,
  oct,
  cone,
} from './loft.js';
import {
  buildArchingTube,
  buildLushCanopyBough,
  buildPalmCrownCluster,
  buildMangroveRootCage,
  buildHangingLianas,
} from './jungleOrganic.js';

/**
 * @typedef {import('./loft.js').Vec3Tuple} Vec3Tuple
 * @typedef {import('./loft.js').StaticPartEntry} StaticPartEntry
 * @typedef {NonNullable<Parameters<typeof bakeAssemblyVertexAO>[1]>} VertexAoOptions
 * @typedef {{
 *   jungleTrunkMat: THREE.Material,
 *   jungleGrassMat?: THREE.Material,
 *   jungleEarthMat?: THREE.Material,
 *   jungleCanopyDeepMat: THREE.Material,
 *   jungleCanopyMidMat: THREE.Material,
 *   jungleCanopySunMat: THREE.Material,
 *   tropicalFlowerMat?: THREE.Material,
 *   jungleSnagMat: THREE.Material,
 *   jungleWaterFoamMat: THREE.Material,
 *   isletEarthMat?: THREE.Material,
 *   isletTrunkMat?: THREE.Material,
 *   isletGrassMat?: THREE.Material,
 *   isletCanopyDeepMat?: THREE.Material,
 *   isletCanopyMidMat?: THREE.Material,
 *   isletCanopySunMat?: THREE.Material
 * }} JungleFloraMaterials
 */

/** Shared `-90 deg` X rotation tuple aligning radial water-foam collars onto the XZ plane. */
/** @type {Vec3Tuple} */
export const RX_NEG = [-Math.PI / 2, 0, 0];

/**
 * Adds a mesh for `geo`/`mat` into group `g` and tags its baked AO `entityId` (stripping any `_ao` suffix).
 * @param {THREE.Object3D} g
 * @param {THREE.BufferGeometry} geo
 * @param {THREE.Material} mat
 * @param {string} id
 * @returns {THREE.Mesh}
 */
export const addTagged = (g, geo, mat, id) => {
  const m = addPart(g, geo, mat);
  tagAoEntityUserData(m, id.replace('_ao', ''));
  return m;
};

/**
 * Bakes vertex AO, unwraps UV2 atlas coordinates, and tags `entityId` on all `geos`.
 * @param {THREE.BufferGeometry[]} geos
 * @param {VertexAoOptions} aoOpts
 * @param {number} _size Unused legacy atlas size hint.
 * @param {number} _gutterPx Unused legacy gutter hint.
 * @param {string} id Entity atlas ID (optional `_ao` suffix stripped).
 * @returns {THREE.BufferGeometry[]}
 */
export const finalizeAoGeos = (geos, aoOpts, _size, _gutterPx, id) => {
  const entityId = id.replace('_ao', '');
  bakeAssemblyVertexAO(geos, aoOpts);
  unwrapAoAtlasGeometries(geos, getAoEntityUnwrapOpts(entityId));
  for (const g of geos) tagAoEntityUserData(g, entityId);
  return geos;
};

/**
 * Applies sinusoidal lobe perturbation to a spherical/icosahedral canopy geometry.
 * @param {THREE.BufferGeometry} geo
 * @param {number} [amp=0.22]
 * @param {number} [freq=0.85]
 * @returns {THREE.BufferGeometry}
 */
export const perturbCanopy = (geo, amp = 0.22, freq = 0.85) =>
  perturbGeo(geo, (pos, i, x, y, z) => {
    const lobe = 1 + Math.sin(x * freq + y * 1.15) * Math.cos(z * freq - y * 0.9) * amp;
    pos.setXYZ(i, x * lobe, y * (0.92 + lobe * 0.08), z * lobe);
  });

const buildRuffledMound = (r, h, _seed, sx = 1.0, sz = 1.1) =>
  perturbCanopy(ico(r, 0), 0.24, 0.72).scale(sx, h / Math.max(1, r * 1.4), sz);

/**
 * Bakes vertex AO across a jungle assembly group `g` with `groundY: 0`.
 * @param {THREE.Object3D} g
 * @param {number} radius
 * @param {number} strength
 * @param {number} hemiWeight
 * @param {number} groundHeight
 * @param {number} groundStrength
 * @param {Set<THREE.Material> | THREE.Material[]} [skipMaterials]
 * @returns {ReturnType<typeof bakeGroupVertexAO>}
 */
export const bakeJungleAO = (g, radius, strength, hemiWeight, groundHeight, groundStrength, skipMaterials) =>
  bakeGroupVertexAO(g, {
    radius,
    strength,
    hemiWeight,
    groundY: 0,
    groundHeight,
    groundStrength,
    ...(skipMaterials ? { skipMaterials } : {}),
  });

/**
 * Appends `count` radially distributed palm frond instances around `[ox, oy, oz]` into `parts`.
 * @param {StaticPartEntry[]} parts
 * @param {Vec3Tuple} origin
 * @param {THREE.BufferGeometry} frondGeo
 * @param {number} [count=7]
 * @param {number} [scale=1.0]
 * @returns {void}
 */
export function appendPalmCrown(parts, [ox, oy, oz], frondGeo, count = 7, scale = 1.0) {
  const [m, mS, mT] = [
    new THREE.Matrix4(),
    new THREE.Matrix4().makeScale(scale, scale, scale),
    new THREE.Matrix4(),
  ];
  const rOff = 0.008 * scale;
  for (let i = 0; i < count; i++) {
    const yaw = (i / count) * Math.PI * 2 + 0.2;
    mT.makeTranslation(ox + Math.cos(yaw) * rOff, oy, oz - Math.sin(yaw) * rOff);
    parts.push([frondGeo, new THREE.Matrix4().multiplyMatrices(mT, m.makeRotationY(yaw)).multiply(mS)]);
  }
}

/**
 * Builds a low-poly arched palm frond blade (`BufferGeometry`) oriented along `+X`.
 * @returns {THREE.BufferGeometry}
 */
export const buildFrond = () =>
  makeIndexedGeo(
    [
      0, 0, 0, 1.9, 0.64, 0, 1.9, 0.5, -0.58, 1.9, 0.5, 0.58, 3.8, 0.5, 0, 3.8, 0.39, -0.46, 3.8, 0.39, 0.46, 5.9,
      -1.15, 0,
    ],
    [0, 0.5, 0.34, 0.5, 0.34, 0, 0.34, 1, 0.68, 0.5, 0.68, 0, 0.68, 1, 1, 0.5],
    [0, 1, 2, 0, 3, 1, 0, 2, 3, 1, 4, 5, 1, 5, 2, 3, 6, 4, 3, 4, 1, 2, 5, 6, 2, 6, 3, 4, 7, 5, 6, 7, 4, 5, 7, 6]
  );

function buildBankTrunkParts(s, hs, outerTerrain) {
  const kapok = buildArchingTube(
    [
      [s * 2.0, -0.9, -1.6],
      [s * 2.2, 8.2 * hs, -1.4],
      [s * 2.0, 16.8 * hs, -1.5],
    ],
    1.45,
    0.6,
    outerTerrain ? 5 : 5
  );
  const palmA = buildArchingTube(
    [
      [-s * 3.8, -0.5, 2.0],
      [-s * 4.5, 5.8 * hs, 2.4],
      [-s * 5.2, 11.4 * hs, 2.8],
    ],
    0.46,
    0.22,
    4
  );
  const palmB = buildArchingTube(
    [
      [-s * 2.2, -0.5, -4.6],
      [-s * 2.7, 5.2 * hs, -4.9],
      [-s * 3.3, 10.2 * hs, -5.2],
    ],
    0.42,
    0.2,
    4
  );
  /** @type {StaticPartEntry[]} */
  const parts = [[kapok], [palmA], [palmB]];
  const disposables = [kapok, palmA, palmB];
  if (!outerTerrain) {
    const boughA = buildArchingTube(
      [
        [s * 2.2, 11.6 * hs, -1.5],
        [s * 1.1, 13.4 * hs, -0.1],
        [s * 0.2, 14.4 * hs, 1.2],
      ],
      0.42,
      0.16,
      4
    );
    const boughB = buildArchingTube(
      [
        [s * 2.2, 12.4 * hs, -1.5],
        [s * 3.4, 14.0 * hs, -2.5],
        [s * 4.4, 15.0 * hs, -3.2],
      ],
      0.38,
      0.15,
      4
    );
    const roots = buildMangroveRootCage(
      [
        [
          [s * 1.2, 2.8, -1.6],
          [-s * 1.4, 1.8, -3.4],
          [-s * 4.4, -0.9, -5.2],
        ],
        [
          [s * 1.5, 2.5, -0.4],
          [-s * 1.9, 1.6, 0.9],
          [-s * 5.1, -0.9, 2.1],
        ],
        [
          [s * 0.9, 3.0, -2.2],
          [s * 2.8, 1.7, -4.4],
          [s * 4.9, -0.9, -6.2],
        ],
        [
          [s * 1.3, 2.4, 0.8],
          [-s * 1.1, 1.5, 3.2],
          [-s * 3.9, -0.9, 5.4],
        ],
      ],
      0.28,
      0.11,
      4
    );
    parts.push([boughA], [boughB], [roots]);
    disposables.push(boughA, boughB, roots);
  }
  const trunkG = applyMetricBoxUvs(mergeStaticGeometry(parts), 2.8);
  disposables.forEach((g) => g.dispose());
  return trunkG;
}

function buildBankInnerCanopies(s, hs, variant) {
  const fA = buildPalmCrownCluster(2.6, variant, 4, 2);
  const fB = buildPalmCrownCluster(2.4, variant + 3, 4, 2);
  const grassG = mergeStaticGeometry([
    [fA, [-s * 5.8, 0.9, 2.2]],
    [fB, [-s * 5.4, 0.9, -3.2]],
  ]);
  [fA, fB].forEach((g) => g.dispose());

  const boughDeep = buildLushCanopyBough(7.8, 3.2, 1 + variant, { detail: 0, fronds: 5, frondSegs: 2 });
  const bushGround = buildLushCanopyBough(6.2, 2.9, 3 + variant, { detail: 0, fronds: 4, frondSegs: 2 });
  const bushShore = buildLushCanopyBough(5.4, 2.4, 9 + variant, { detail: 0, fronds: 4, frondSegs: 2 });
  const lianas = buildHangingLianas([
    [
      [s * 0.5, 12.2 * hs, 0.4],
      [s * 0.2, 9.8 * hs, 0.6],
      [s * 0.4, 7.4 * hs, 0.5],
    ],
    [
      [s * 1.8, 11.4 * hs, -2.9],
      [s * 2.0, 9.2 * hs, -3.1],
      [s * 1.9, 7.0 * hs, -2.8],
    ],
  ]);
  const deepG = mergeStaticGeometry([
    [boughDeep, [s * 1.8, 11.4 * hs, -1.5]],
    [bushGround, [0, 2.0, 0]],
    [bushShore, [-s * 4.4, 2.0, -3.8]],
    [bushShore, [-s * 5.0, 2.4, 1.8]],
    [lianas],
  ]);
  [boughDeep, bushGround, bushShore, lianas].forEach((g) => g.dispose());

  const boughMid = buildLushCanopyBough(8.4, 3.1, 5 + variant, { detail: 0, fronds: 5, frondSegs: 2 });
  const palmMid = buildPalmCrownCluster(4.6, 7 + variant, 6, 2);
  const midG = mergeStaticGeometry([
    [boughMid, [s * 2.2, 15.2 * hs, -1.6]],
    [palmMid, [-s * 3.3, 10.2 * hs, -5.2]],
  ]);
  [boughMid, palmMid].forEach((g) => g.dispose());

  const boughSun = buildLushCanopyBough(7.6, 2.7, 11 + variant, { detail: 0, fronds: 5, frondSegs: 2 });
  const palmSun = buildPalmCrownCluster(4.8, 13 + variant, 6, 2);
  const sunG = mergeStaticGeometry([
    [boughSun, [s * 2.2, 17.6 * hs, -1.6]],
    [palmSun, [-s * 5.2, 11.5 * hs, 2.8]],
  ]);
  [boughSun, palmSun].forEach((g) => g.dispose());

  const fl = cone(0.16, 0.48, 4);
  const bloomOffsets = [
    [0, 0, 0, 0.18, 0, 0.14],
    [0.24 * s, -0.05, 0.2, -0.16, 0.5, -0.22],
  ];
  const flowerG = mergeStaticGeometry(
    [
      [-s * 4.6, 2.9, 1.6],
      [-s * 4.2, 2.7, -3.6],
    ].flatMap(([cx, cy, cz]) =>
      bloomOffsets.map(
        ([dx, dy, dz, rx, ry, rz]) =>
          /** @type {StaticPartEntry} */ ([fl, [cx + dx, cy + dy, cz + dz], [rx, ry, rz]])
      )
    )
  );
  fl.dispose();
  return { grassG, deepG, midG, sunG, flowerG };
}

function buildBankOuterCanopies(s, hs, variant) {
  const hill = perturbCanopy(ico(6.2, 0), 0.18, 0.5).scale(1.5, 0.32, 1.5);
  const earthG = mergeStaticGeometry([[hill, [s * 2, -0.4, 0]]]);
  const grassG = mergeStaticGeometry([[hill, [s * 1.5, 0.15, -1.2]]]);
  hill.dispose();

  const boughDeep = buildLushCanopyBough(8.2, 3.4, 2 + variant, { detail: 0, fronds: 4, frondSegs: 1 });
  const boughMidLower = buildRuffledMound(7.4, 3.4, 15 + variant, 1.15, 1.12);
  const bushGround = buildLushCanopyBough(5.8, 3.0, 9 + variant, { detail: 0, fronds: 4, frondSegs: 1 });
  const deepG = mergeStaticGeometry([
    [boughDeep, [s * 2.0, 11.5 * hs, -1.5]],
    [boughMidLower, [0, 7.6 * hs, 1.4]],
    [bushGround, [-s * 1.5, 2.4, 0]],
  ]);
  [boughDeep, boughMidLower, bushGround].forEach((g) => g.dispose());

  const boughMid = buildLushCanopyBough(8.0, 3.0, 6 + variant, { detail: 0, fronds: 4, frondSegs: 1 });
  const palmMid = buildPalmCrownCluster(4.6, 4 + variant, 5, 1);
  const midG = mergeStaticGeometry([
    [boughMid, [s * 2.2, 15.4 * hs, -1.6]],
    [palmMid, [-s * 3.3, 10.2 * hs, -5.2]],
  ]);
  [boughMid, palmMid].forEach((g) => g.dispose());

  const boughSun = buildLushCanopyBough(7.2, 2.6, 8 + variant, { detail: 0, fronds: 4, frondSegs: 1 });
  const palmSun = buildPalmCrownCluster(4.6, 10 + variant, 5, 1);
  const sunG = mergeStaticGeometry([
    [boughSun, [s * 2.2, 17.5 * hs, -1.6]],
    [palmSun, [-s * 5.2, 11.4 * hs, 2.8]],
  ]);
  [boughSun, palmSun].forEach((g) => g.dispose());
  return { earthG, grassG, deepG, midG, sunG };
}

function addBankProxy(g, m, s, hs, outerTerrain) {
  const palm = cyl(0.24, 0.48, 12.5 * hs, 3, 1, false);
  const kapok = cyl(0.68, 1.45, 17.5 * hs, 4, 1, false);
  const umbrella = ico(6.8, 0).scale(1.55, 0.38, 1.45);
  const bush = ico(5.2, 0).scale(1.3, 0.56, 1.35);
  const pc = oct(4.2, 0).scale(1.22, 0.28, 1.22);
  if (outerTerrain) {
    addM(g, m.jungleTrunkMat, [kapok, [s * 2.2, 8.5 * hs, -1.5]]);
    addM(g, m.jungleCanopyDeepMat, [umbrella, [s * 2, 11.5 * hs, -1.5]], [bush, [0, 7.6 * hs, 1.4]]);
    addM(g, m.jungleCanopyMidMat, [umbrella, [s * 2.2, 15.4 * hs, -1.6]]);
    addM(g, m.jungleCanopySunMat, [umbrella, [s * 2.2, 17.5 * hs, -1.6]]);
    freezeStaticMatrices(g);
    return g;
  }
  addM(
    g,
    m.jungleTrunkMat,
    [kapok, [s * 2.2, 8.5 * hs, -1.5]],
    [palm, [-s * 4.2, 5.8 * hs, 2.2], [0.12, 0, -0.18 * s]],
    [palm, [-s * 2.5, 5.2 * hs, -4.8], [-0.1, 0, -0.14 * s]]
  );
  addM(
    g,
    m.jungleCanopyDeepMat,
    [bush, [0, 2, 0]],
    [bush, [-s * 3, 1.7, -4.5]],
    [bush, [s * 2.8, 2.1, 4.5]],
    [umbrella, [s * 2, 11.2 * hs, -1.5]],
    [pc, [-s * 5.2, 11.4 * hs, 2.8]]
  );
  addM(
    g,
    m.jungleCanopyMidMat,
    [umbrella, [s * 2.2, 15.6 * hs, -1.6]],
    [bush, [-s * 3.2, 3.6, 1.2]],
    [pc, [-s * 3.3, 10.2 * hs, -5.2]]
  );
  addM(
    g,
    m.jungleCanopySunMat,
    [umbrella, [s * 2.2, 17.5 * hs, -1.6]],
    [pc, [-s * 5.2, 11.8 * hs, 2.8], [0, 0, 0], /** @type {any} */ ([0.76, 0.76, 0.76])]
  );
  freezeStaticMatrices(g);
  return g;
}

function buildJungleBankInnerGeos(variant) {
  const [s, hs] = [variant % 2 === 0 ? 1 : -1, 1 + (variant % 3) * 0.2];
  const trunkG = buildBankTrunkParts(s, hs, false);
  const { grassG, deepG, midG, sunG, flowerG } = buildBankInnerCanopies(s, hs, variant);
  return [grassG, trunkG, deepG, midG, sunG, flowerG];
}

function buildJungleBankCore(m, variant, outerTerrain, isProxy) {
  const g = new THREE.Group();
  const [s, hs] = [variant % 2 === 0 ? 1 : -1, 1 + (variant % 3) * 0.2];
  if (isProxy) return addBankProxy(g, m, s, hs, outerTerrain);
  const trunkG = buildBankTrunkParts(s, hs, outerTerrain);
  if (outerTerrain) {
    const { earthG, grassG, deepG, midG, sunG } = buildBankOuterCanopies(s, hs, variant);
    if (m.jungleEarthMat) addPart(g, earthG, m.jungleEarthMat);
    if (m.jungleGrassMat) addPart(g, grassG, m.jungleGrassMat);
    addPart(g, trunkG, m.jungleTrunkMat);
    addPart(g, deepG, m.jungleCanopyDeepMat);
    addPart(g, midG, m.jungleCanopyMidMat);
    addPart(g, sunG, m.jungleCanopySunMat);
  } else {
    const { grassG, deepG, midG, sunG, flowerG } = buildBankInnerCanopies(s, hs, variant);
    if (m.jungleGrassMat) addPart(g, grassG, m.jungleGrassMat);
    addPart(g, trunkG, m.jungleTrunkMat);
    addPart(g, deepG, m.jungleCanopyDeepMat);
    addPart(g, midG, m.jungleCanopyMidMat);
    addPart(g, sunG, m.jungleCanopySunMat);
    if (m.tropicalFlowerMat) addPart(g, flowerG, m.tropicalFlowerMat);
  }
  freezeStaticMatrices(g);
  g.userData = { type: 'junglebank', height: 19 * hs };
  bakeJungleAO(g, 6.5, 1.5, 0.48, 3.4, 0.45);
  return g;
}

/** @type {THREE.BufferGeometry[] | null} */
let cachedJungleBankGeos = null;

/**
 * Returns the 12 process-cached baked-AO geometries (variants 0 and 1, 6 layers each) for `s3_jungle_bank`.
 * @returns {THREE.BufferGeometry[]}
 */
export function getJungleBankBakedAoGeometries() {
  if (cachedJungleBankGeos) return cachedJungleBankGeos;
  const aoOpts = {
    radius: 6.5,
    strength: 1.5,
    hemiWeight: 0.48,
    groundY: 0,
    groundHeight: 3.4,
    groundStrength: 0.45,
  };
  const [v0, v1] = [buildJungleBankInnerGeos(0), buildJungleBankInnerGeos(1)];
  bakeAssemblyVertexAO(v0, aoOpts);
  bakeAssemblyVertexAO(v1, aoOpts);
  const all = [...v0, ...v1];
  unwrapAoAtlasGeometries(all, getAoEntityUnwrapOpts('s3_jungle_bank'));
  for (const g of all) tagAoEntityUserData(g, 's3_jungle_bank');
  cachedJungleBankGeos = all;
  return all;
}

/**
 * Builds an S3 jungle riverbank tree/canopy cluster (using cached UV2-unwrapped AO for inner variants 0/1).
 * @param {JungleFloraMaterials} mats
 * @param {number} [variant=0]
 * @param {boolean} [outerTerrain=false]
 * @returns {THREE.Group}
 */
export function createJungleBank(mats, variant = 0, outerTerrain = false) {
  if (outerTerrain || (variant !== 0 && variant !== 1))
    return buildJungleBankCore(mats, variant, outerTerrain, false);
  const g = new THREE.Group();
  const [grassG, trunkG, deepG, midG, sunG, flowerG] = getJungleBankBakedAoGeometries().slice(
    variant * 6,
    variant * 6 + 6
  );
  const id = 's3_jungle_bank';
  if (mats.jungleGrassMat) addTagged(g, grassG, mats.jungleGrassMat, id);
  addTagged(g, trunkG, mats.jungleTrunkMat, id);
  addTagged(g, deepG, mats.jungleCanopyDeepMat, id);
  addTagged(g, midG, mats.jungleCanopyMidMat, id);
  addTagged(g, sunG, mats.jungleCanopySunMat, id);
  if (mats.tropicalFlowerMat) addTagged(g, flowerG, mats.tropicalFlowerMat, id);
  freezeStaticMatrices(g);
  g.userData = { type: 'junglebank', height: 19 * (1 + (variant % 3) * 0.2) };
  return g;
}

/**
 * Builds a low-poly planar-reflection proxy for a jungle riverbank cluster.
 * @param {JungleFloraMaterials} mats
 * @param {number} [variant=0]
 * @param {boolean} [outerTerrain=false]
 * @returns {THREE.Group}
 */
export const createJungleBankReflectionProxy = (mats, variant = 0, outerTerrain = false) =>
  buildJungleBankCore(mats, variant, outerTerrain, true);

function buildSnagGeometry(h) {
  const t1 = buildArchingTube(
    [
      [-0.3, -0.2, -0.22],
      [-0.12, h * 0.34, -0.08],
      [0.12, h * 0.68, 0.08],
      [0.32, h * 0.98, 0.22],
    ],
    0.54,
    0.16,
    6
  );
  const t2 = buildArchingTube(
    [
      [2.1, -0.1, -1.35],
      [2.18, h * 0.26, -1.2],
      [1.98, h * 0.52, -0.95],
      [2.05, h * 0.74, -0.75],
    ],
    0.36,
    0.12,
    5
  );
  const brA = buildArchingTube(
    [
      [0.45, h * 0.54, 0.04],
      [0.92, h * 0.72, 0.16],
      [1.35, h * 0.92, 0.26],
    ],
    0.14,
    0.05,
    4
  );
  const brB = buildArchingTube(
    [
      [-0.98, h * 0.64, -0.35],
      [-1.48, h * 0.68, -0.42],
      [-2.05, h * 0.73, -0.48],
    ],
    0.14,
    0.05,
    4
  );
  const roots = buildMangroveRootCage(
    [
      [
        [-0.58, 1.85, -0.4],
        [-0.72, 0.95, -0.54],
        [-0.84, -0.2, -0.68],
      ],
      [
        [0.06, 1.75, 0.06],
        [0.2, 0.88, 0.2],
        [0.32, -0.2, 0.32],
      ],
      [
        [2.24, 1.65, -0.82],
        [2.28, 0.8, -0.35],
        [2.32, -0.1, 0.15],
      ],
    ],
    0.16,
    0.07,
    4
  );
  const snagGeo = applyMetricBoxUvs(mergeStaticGeometry([[t1], [t2], [brA], [brB], [roots]]), 2.4);
  [t1, t2, brA, brB, roots].forEach((x) => x.dispose());
  return snagGeo;
}

/** @type {THREE.BufferGeometry[] | null} */
let cachedFloodedSnagsGeos = null;

/**
 * Returns the process-cached baked-AO geometry (`[snagGeo]`) for `s3_flooded_snags`.
 * @returns {THREE.BufferGeometry[]}
 */
export function getFloodedSnagsBakedAoGeometries() {
  if (cachedFloodedSnagsGeos) return cachedFloodedSnagsGeos;
  cachedFloodedSnagsGeos = finalizeAoGeos(
    [buildSnagGeometry(11)],
    { radius: 3.5, strength: 1.35, hemiWeight: 0.4, groundY: 0, groundHeight: 2.8, groundStrength: 0.45 },
    128,
    2,
    's3_flooded_snags_ao'
  );
  return cachedFloodedSnagsGeos;
}

/**
 * Builds Petit-Saut style pale flooded dead tree snags standing out of calm river water.
 * @param {JungleFloraMaterials} m
 * @param {number} [variant=0]
 * @returns {THREE.Group}
 */
export function createFloodedSnags(m, variant = 0) {
  const [g, h, col] = [new THREE.Group(), 11 + (variant % 3) * 3.5, createRadialCollarGeometry(0.55, 1.95, 14, 2)];
  if (variant === 0) {
    addTagged(g, getFloodedSnagsBakedAoGeometries()[0], m.jungleSnagMat, 's3_flooded_snags_ao');
    addM(g, m.jungleWaterFoamMat, [col, [0, 0.08, 0], RX_NEG], [col, [2.1, 0.08, -1.4], RX_NEG]);
    g.userData = { type: 'snag', height: h };
    return freezeStaticMatrices(g);
  }
  addPart(g, buildSnagGeometry(h), m.jungleSnagMat);
  addM(g, m.jungleWaterFoamMat, [col, [0, 0.08, 0], RX_NEG], [col, [2.1, 0.08, -1.4], RX_NEG]);
  g.userData = { type: 'snag', height: h };
  freezeStaticMatrices(g);
  bakeJungleAO(g, 3.5, 1.35, 0.4, 2.8, 0.45);
  return g;
}

function buildIsletOrganicGeos(height = 9.6) {
  const earthRaw = perturbCanopy(cyl(4.4, 6, 1.35, 9, 2), 0.16, 0.8);
  const earthG = applyMetricBoxUvs(mergeStaticGeometry([[earthRaw, [0, 0.48, 0]]]), 3.4);
  earthRaw.dispose();

  const palmTrunk = buildArchingTube(
    [
      [0.1, 0.0, -0.32],
      [0.26, height * 0.48, -0.3],
      [0.52, height, -0.24],
    ],
    0.42,
    0.2,
    6
  );
  const propRoots = buildMangroveRootCage(
    [
      [
        [-0.22, 2.35, -0.12],
        [-0.38, 1.35, 0.02],
        [-0.51, 0.15, 0.17],
      ],
      [
        [0.54, 2.25, -0.1],
        [0.68, 1.25, 0.04],
        [0.79, 0.15, 0.19],
      ],
      [
        [-0.22, 2.45, -0.56],
        [-0.38, 1.4, -0.72],
        [-0.51, 0.15, -0.88],
      ],
      [
        [0.54, 2.15, -0.54],
        [0.68, 1.2, -0.7],
        [0.78, 0.15, -0.86],
      ],
    ],
    0.16,
    0.07,
    4
  );
  const trunkG = applyMetricBoxUvs(mergeStaticGeometry([[palmTrunk], [propRoots]]), 2.6);
  [palmTrunk, propRoots].forEach((x) => x.dispose());

  const turfRaw = perturbCanopy(cyl(4, 4.9, 0.85, 9, 1), 0.18, 0.9);
  const rosette = buildPalmCrownCluster(1.6, 1, 5);
  const grassG = mergeStaticGeometry([
    [turfRaw, [0, 1.15, 0]],
    [rosette, [0.1, 0.98, 0.2]],
  ]);
  [turfRaw, rosette].forEach((x) => x.dispose());

  const shrubA = buildLushCanopyBough(2.2, 1.2, 2);
  const shrubB = buildLushCanopyBough(2.0, 1.1, 5);
  const crownDeep = buildPalmCrownCluster(4.5, 3, 7).scale(1.1879, 0.8421, 0.9816);
  const deepG = mergeStaticGeometry([
    [shrubA, [-1.5, 1.9, 0.8]],
    [shrubB, [1.6, 1.8, -0.9]],
    [crownDeep, [0.662, height - 0.171, 0.176]],
  ]);
  [shrubA, shrubB, crownDeep].forEach((x) => x.dispose());

  const shrubMid = buildLushCanopyBough(1.9, 1.1, 7);
  const crownMid = buildPalmCrownCluster(4.0, 6, 6).scale(1.12, 0.72, 0.92);
  const midG = mergeStaticGeometry([
    [shrubMid, [0, 2.4, 0]],
    [crownMid, [0.68, height - 0.05, 0.15]],
  ]);
  [shrubMid, crownMid].forEach((x) => x.dispose());

  const sunG = buildPalmCrownCluster(3.3, 9, 5).scale(1.06, 0.65, 0.9);
  sunG.translate(0.7, height + 0.1, 0.12);

  return [earthG, trunkG, grassG, deepG, midG, sunG];
}

/** @type {THREE.BufferGeometry[] | null} */
let cachedJungleIsletGeos = null;

/**
 * Returns the 6 process-cached baked-AO geometries (`[earthG, trunkG, grassG, deepG, midG, sunG]`) for `s3_jungle_islet`.
 * @returns {THREE.BufferGeometry[]}
 */
export function getJungleIsletBakedAoGeometries() {
  if (cachedJungleIsletGeos) return cachedJungleIsletGeos;
  cachedJungleIsletGeos = finalizeAoGeos(
    buildIsletOrganicGeos(9.6),
    { radius: 4.8, strength: 1.45, hemiWeight: 0.45, groundY: 0, groundHeight: 2.4, groundStrength: 0.44 },
    256,
    3,
    's3_jungle_islet'
  );
  return cachedJungleIsletGeos;
}

function buildJungleIsletCore(m, variant, isProxy) {
  const g = new THREE.Group();
  const earthM = m.isletEarthMat || m.jungleEarthMat;
  const trunkM = m.isletTrunkMat || m.jungleTrunkMat;
  const grassM = m.isletGrassMat || m.jungleGrassMat || m.jungleCanopyMidMat;
  const deepM = m.isletCanopyDeepMat || m.jungleCanopyDeepMat;
  const midM = m.isletCanopyMidMat || m.jungleCanopyMidMat;
  const sunM = m.isletCanopySunMat || m.jungleCanopySunMat;
  if (!isProxy && variant % 2 === 0) {
    const [earthG, trunkG, grassG, deepG, midG, sunG] = getJungleIsletBakedAoGeometries();
    const id = 's3_jungle_islet';
    if (earthM) addTagged(g, earthG, earthM, id);
    addTagged(g, trunkG, trunkM, id);
    addTagged(g, grassG, grassM, id);
    addTagged(g, deepG, deepM, id);
    addTagged(g, midG, midM, id);
    addTagged(g, sunG, sunM, id);
    addPart(
      g,
      createFootprintCollarGeometry(earthG, {
        waterY: 0.08,
        innerInset: 0.2,
        outerBand: 2.2,
        radialSegs: 24,
        ringSegs: 2,
        fallbackR: 5.2,
      }),
      m.jungleWaterFoamMat,
      [0, 0.08, 0],
      RX_NEG
    );
    g.userData = { type: 'islet', height: 11.2 };
    return freezeStaticMatrices(g);
  }
  if (isProxy) {
    const bush = ico(2.6, 0).scale(1.25, 0.62, 1.25);
    if (earthM) addM(g, earthM, [cyl(4.4, 6, 1.35, 6, 1), [0, 0.48, 0]]);
    addM(g, trunkM, [cyl(0.22, 0.46, 9.6 + (variant % 2) * 2.5, 4, 1, false), [0.3, 4.8, -0.2], [0.06, 0, -0.1]]);
    addM(
      g,
      deepM,
      [bush, [-1.5, 1.9, 0.8]],
      [bush, [1.6, 1.8, -0.9]],
      [ico(3.4, 0).scale(1.18, 0.28, 1.18), [0.8, 9.6, -0.2]]
    );
    addM(g, grassM, [bush, [0, 2.5, 0]]);
    return freezeStaticMatrices(g);
  }
  const [earthG, trunkG, grassG, deepG, midG, sunG] = buildIsletOrganicGeos(9.6 + (variant % 2) * 2.5);
  if (earthM) addPart(g, earthG, earthM);
  addPart(g, trunkG, trunkM);
  addPart(g, grassG, grassM);
  addPart(g, deepG, deepM);
  addPart(g, midG, midM);
  addPart(g, sunG, sunM);
  addPart(
    g,
    createFootprintCollarGeometry(earthG, {
      waterY: 0.08,
      innerInset: 0.2,
      outerBand: 2.2,
      radialSegs: 24,
      ringSegs: 2,
      fallbackR: 5.2,
    }),
    m.jungleWaterFoamMat,
    [0, 0.08, 0],
    RX_NEG
  );
  g.userData = { type: 'islet', height: 11.2 };
  freezeStaticMatrices(g);
  bakeJungleAO(g, 4.8, 1.45, 0.45, 2.4, 0.44);
  return g;
}

/**
 * Builds an S3 river mangrove/palm islet with shoreline foam collar (`variant % 2 === 0` uses cached baked AO).
 * @param {JungleFloraMaterials} mats
 * @param {number} [variant=0]
 * @returns {THREE.Group}
 */
export const createJungleIslet = (mats, variant = 0) => buildJungleIsletCore(mats, variant, false);

/**
 * Builds a low-poly planar-reflection proxy for a river islet.
 * @param {JungleFloraMaterials} mats
 * @param {number} [variant=0]
 * @returns {THREE.Group}
 */
export const createJungleIsletReflectionProxy = (mats, variant = 0) => buildJungleIsletCore(mats, variant, true);
