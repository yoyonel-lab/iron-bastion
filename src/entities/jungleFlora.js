import * as THREE from 'three';
import { bakeAssemblyVertexAO, bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData } from '../core/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import { createRadialCollarGeometry } from '../graphics/waterCollar.js';
import {
  makeIndexedGeo,
  freezeStaticMatrices,
  addPart,
  addMerged,
  addM,
  mergeStaticGeometry,
  perturbGeo,
  cyl,
  ico,
  cone,
} from './loft.js';

export const RX_NEG = [-Math.PI / 2, 0, 0];

export const addTagged = (g, geo, mat, id) => {
  const m = addPart(g, geo, mat);
  tagAoEntityUserData(m, id.replace('_ao', ''));
  return m;
};

export const finalizeAoGeos = (geos, aoOpts, _size, _gutterPx, id) => {
  const entityId = id.replace('_ao', '');
  bakeAssemblyVertexAO(geos, aoOpts);
  unwrapAoAtlasGeometries(geos, getAoEntityUnwrapOpts(entityId));
  for (const g of geos) tagAoEntityUserData(g, entityId);
  return geos;
};

export const perturbCanopy = (geo, amp = 0.22, freq = 0.85) =>
  perturbGeo(geo, (pos, i, x, y, z) => {
    const lobe = 1 + Math.sin(x * freq + y * 1.15) * Math.cos(z * freq - y * 0.9) * amp;
    pos.setXYZ(i, x * lobe, y * (0.92 + lobe * 0.08), z * lobe);
  });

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

export function appendPalmCrown(parts, [ox, oy, oz], frondGeo, count = 7, scale = 1.0) {
  const [m, mS, mT] = [
    new THREE.Matrix4(),
    new THREE.Matrix4().makeScale(scale, scale, scale),
    new THREE.Matrix4().makeTranslation(ox, oy, oz),
  ];
  for (let i = 0; i < count; i++)
    parts.push([
      frondGeo,
      new THREE.Matrix4().multiplyMatrices(mT, m.makeRotationY((i / count) * Math.PI * 2 + 0.2)).multiply(mS),
    ]);
}

export const buildFrond = () =>
  makeIndexedGeo(
    [
      0, 0, 0, 1.9, 0.64, 0, 1.9, 0.5, -0.58, 1.9, 0.5, 0.58, 3.8, 0.5, 0, 3.8, 0.39, -0.46, 3.8, 0.39, 0.46, 5.9,
      -1.15, 0,
    ],
    [0, 0.5, 0.34, 0.5, 0.34, 0, 0.34, 1, 0.68, 0.5, 0.68, 0, 0.68, 1, 1, 0.5],
    [0, 1, 2, 0, 3, 1, 0, 2, 3, 1, 4, 5, 1, 5, 2, 3, 6, 4, 3, 4, 1, 2, 5, 6, 2, 6, 3, 4, 7, 5, 6, 7, 4, 5, 7, 6]
  );

function addBankCanopies(g, m, s, hs, umbrella, bush, outerTerrain, isProxy, frond) {
  const deep = [
    [bush, [0, 2, 0]],
    [bush, [-s * 3, 1.7, -4.5]],
    [bush, [s * 2.8, 2.1, 4.5]],
    [umbrella, [s * 2, 11.2 * hs, -1.5]],
  ];
  const mid = [
    [umbrella, [s * 2.2, 15.6 * hs, -1.6]],
    [bush, [-s * 3.2, 3.6, 1.2]],
  ];
  const sun = [[umbrella, [s * 2.2, 17.5 * hs, -1.6]]];
  if (isProxy) {
    const pc = ico(4.2, 0).scale(1.22, 0.28, 1.22);
    deep.push([pc, [-s * 5.2, 11.4 * hs, 2.8]]);
    mid.push([pc, [-s * 3.3, 10.2 * hs, -5.2]]);
    sun.push([pc, [-s * 5.2, 11.8 * hs, 2.8], [0, 0, 0], [0.76, 0.76, 0.76]]);
  } else {
    appendPalmCrown(deep, [-s * 5.2, 11.4 * hs, 2.8], frond, 7, 0.92);
    appendPalmCrown(mid, [-s * 3.3, 10.2 * hs, -5.2], frond, 7, 0.86);
    appendPalmCrown(sun, [-s * 5.2, 11.8 * hs, 2.8], frond, 5, 0.72);
    if (!outerTerrain) {
      appendPalmCrown(mid, [-s * 6, 2.2, -1.5], frond, 6, 0.58);
      appendPalmCrown(sun, [-s * 5.6, 2.5, 3.8], frond, 5, 0.52);
    }
  }
  addMerged(g, deep, m.jungleCanopyDeepMat);
  addMerged(g, mid, m.jungleCanopyMidMat);
  addMerged(g, sun, m.jungleCanopySunMat);
}

function addBankTerrainAndTrunks(g, m, s, hs, outerTerrain, isProxy, frond) {
  const palm = cyl(0.24, 0.48, 12.5 * hs, isProxy ? 4 : 6, 1, isProxy);
  const kapok = cyl(0.68, 1.45, 17.5 * hs, isProxy ? 5 : 7, 1, isProxy);
  if (outerTerrain && m.jungleEarthMat && m.jungleGrassMat) {
    const hill = (isProxy ? ico(9.5, 0) : perturbCanopy(ico(9.5, 0), 0.18, 0.5)).scale(2.4, 0.32, 2.1);
    addM(g, m.jungleEarthMat, [hill, [s * 2, -0.4, 0]]);
    addM(g, m.jungleGrassMat, [hill, [s * 1.5, 0.15, -1.2]]);
  } else if (!isProxy && m.jungleGrassMat) {
    const grass = [];
    appendPalmCrown(grass, [-s * 5.2, 0.8, 2.2], frond, 6, 0.48);
    appendPalmCrown(grass, [-s * 4.8, 0.8, -3.2], frond, 6, 0.44);
    addMerged(g, grass, m.jungleGrassMat);
  }
  const trunks = [
    [kapok, [s * 2.2, 8.5 * hs, -1.5]],
    [palm, [-s * 4.2, 5.8 * hs, 2.2], [0.12, 0, -0.18 * s]],
    [palm, [-s * 2.5, 5.2 * hs, -4.8], [-0.1, 0, -0.14 * s]],
  ];
  if (!isProxy) {
    const root = cyl(0.22, 0.4, 5.2, 5);
    trunks.push(
      [root, [-s * 4.5, 1.8, -2.5], [0.2, 0, 0.38 * s]],
      [root, [-s * 4.9, 1.6, 2.8], [-0.18, 0, 0.34 * s]]
    );
  }
  addMerged(g, trunks, m.jungleTrunkMat);
}

function buildJungleBankCore(m, variant, outerTerrain, isProxy) {
  const g = new THREE.Group();
  const [s, hs, frond] = [variant % 2 === 0 ? 1 : -1, 1 + (variant % 3) * 0.2, isProxy ? null : buildFrond()];
  const umbrella = (isProxy ? ico(6.8, 0) : perturbCanopy(ico(6.8, 1), 0.22, 0.72)).scale(1.55, 0.38, 1.45);
  const bush = (isProxy ? ico(5.2, 0) : perturbCanopy(ico(5.2, outerTerrain ? 0 : 1), 0.25, 0.85)).scale(
    1.3,
    0.56,
    1.35
  );
  addBankTerrainAndTrunks(g, m, s, hs, outerTerrain, isProxy, frond);
  addBankCanopies(g, m, s, hs, umbrella, bush, outerTerrain, isProxy, frond);
  if (!isProxy && m.tropicalFlowerMat) {
    const fl = cone(0.45, 1.35, 5);
    addM(
      g,
      m.tropicalFlowerMat,
      [fl, [-s * 5.8, 2.6, -1.2], [0.2, 0, 0.15]],
      [fl, [-s * 5.4, 2.5, 3.9], [-0.15, 0, -0.2]]
    );
  }
  freezeStaticMatrices(g);
  if (!isProxy) {
    g.userData = { type: 'junglebank', height: 19 * hs };
    bakeJungleAO(g, 6.5, 1.5, 0.48, 3.4, 0.45);
  }
  return g;
}

function buildJungleBankInnerGeos(variant) {
  const [s, hs, frond] = [variant % 2 === 0 ? 1 : -1, 1 + (variant % 3) * 0.2, buildFrond()];
  const umbrella = perturbCanopy(ico(6.8, 1), 0.22, 0.72).scale(1.55, 0.38, 1.45);
  const bush = perturbCanopy(ico(5.2, 1), 0.25, 0.85).scale(1.3, 0.56, 1.35);
  const palm = cyl(0.24, 0.48, 12.5 * hs, 6, 1, false);
  const kapok = cyl(0.68, 1.45, 17.5 * hs, 7, 1, false);
  const root = cyl(0.22, 0.4, 5.2, 5);
  const fl = cone(0.45, 1.35, 5);
  const grass = [];
  appendPalmCrown(grass, [-s * 5.2, 0.8, 2.2], frond, 6, 0.48);
  appendPalmCrown(grass, [-s * 4.8, 0.8, -3.2], frond, 6, 0.44);
  const trunks = [
    [kapok, [s * 2.2, 8.5 * hs, -1.5]],
    [palm, [-s * 4.2, 5.8 * hs, 2.2], [0.12, 0, -0.18 * s]],
    [palm, [-s * 2.5, 5.2 * hs, -4.8], [-0.1, 0, -0.14 * s]],
    [root, [-s * 4.5, 1.8, -2.5], [0.2, 0, 0.38 * s]],
    [root, [-s * 4.9, 1.6, 2.8], [-0.18, 0, 0.34 * s]],
  ];
  const deep = [
    [bush, [0, 2, 0]],
    [bush, [-s * 3, 1.7, -4.5]],
    [bush, [s * 2.8, 2.1, 4.5]],
    [umbrella, [s * 2, 11.2 * hs, -1.5]],
  ];
  const mid = [
    [umbrella, [s * 2.2, 15.6 * hs, -1.6]],
    [bush, [-s * 3.2, 3.6, 1.2]],
  ];
  const sun = [[umbrella, [s * 2.2, 17.5 * hs, -1.6]]];
  appendPalmCrown(deep, [-s * 5.2, 11.4 * hs, 2.8], frond, 7, 0.92);
  appendPalmCrown(mid, [-s * 3.3, 10.2 * hs, -5.2], frond, 7, 0.86);
  appendPalmCrown(sun, [-s * 5.2, 11.8 * hs, 2.8], frond, 5, 0.72);
  appendPalmCrown(mid, [-s * 6, 2.2, -1.5], frond, 6, 0.58);
  appendPalmCrown(sun, [-s * 5.6, 2.5, 3.8], frond, 5, 0.52);
  const geos = [
    mergeStaticGeometry(grass),
    mergeStaticGeometry(trunks),
    mergeStaticGeometry(deep),
    mergeStaticGeometry(mid),
    mergeStaticGeometry(sun),
    mergeStaticGeometry([
      [fl, [-s * 5.8, 2.6, -1.2], [0.2, 0, 0.15]],
      [fl, [-s * 5.4, 2.5, 3.9], [-0.15, 0, -0.2]],
    ]),
  ];
  [frond, umbrella, bush, palm, kapok, root, fl].forEach((x) => x.dispose());
  return geos;
}

let cachedJungleBankGeos = null;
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

export const createJungleBankReflectionProxy = (mats, variant = 0, outerTerrain = false) =>
  buildJungleBankCore(mats, variant, outerTerrain, true);

let cachedFloodedSnagsGeos = null;
export function getFloodedSnagsBakedAoGeometries() {
  if (cachedFloodedSnagsGeos) return cachedFloodedSnagsGeos;
  const [h, br] = [11, cyl(0.08, 0.16, 4.2, 5)];
  const [t1, t2] = [cyl(0.18, 0.56, h, 6), cyl(0.12, 0.36, h * 0.74, 6)];
  const snagGeo = mergeStaticGeometry([
    [t1, [0, h * 0.48, 0], [0.05, 0, -0.06]],
    [t2, [2.1, h * 0.36, -1.4], [-0.08, 0, 0.09]],
    [br, [0.9, h * 0.72, 0.2], [0.2, 0, -0.68]],
    [br, [-0.8, h * 0.6, -0.3], [-0.15, 0, 0.72]],
  ]);
  [t1, t2, br].forEach((x) => x.dispose());
  cachedFloodedSnagsGeos = finalizeAoGeos(
    [snagGeo],
    { radius: 3.5, strength: 1.35, hemiWeight: 0.4, groundY: 0, groundHeight: 2.8, groundStrength: 0.45 },
    128,
    2,
    's3_flooded_snags_ao'
  );
  return cachedFloodedSnagsGeos;
}

/** Petit-Saut style pale flooded dead tree snags standing out of calm river water. */
export function createFloodedSnags(m, variant = 0) {
  const [g, h, col] = [new THREE.Group(), 11 + (variant % 3) * 3.5, createRadialCollarGeometry(0.55, 1.95, 14, 2)];
  if (variant === 0) {
    addTagged(g, getFloodedSnagsBakedAoGeometries()[0], m.jungleSnagMat, 's3_flooded_snags_ao');
    addM(g, m.jungleWaterFoamMat, [col, [0, 0.08, 0], RX_NEG], [col, [2.1, 0.08, -1.4], RX_NEG]);
    g.userData = { type: 'snag', height: h };
    return freezeStaticMatrices(g);
  }
  const br = cyl(0.08, 0.16, 4.2, 5);
  addM(
    g,
    m.jungleSnagMat,
    [cyl(0.18, 0.56, h, 6), [0, h * 0.48, 0], [0.05, 0, -0.06]],
    [cyl(0.12, 0.36, h * 0.74, 6), [2.1, h * 0.36, -1.4], [-0.08, 0, 0.09]],
    [br, [0.9, h * 0.72, 0.2], [0.2, 0, -0.68]],
    [br, [-0.8, h * 0.6, -0.3], [-0.15, 0, 0.72]]
  );
  addM(g, m.jungleWaterFoamMat, [col, [0, 0.08, 0], RX_NEG], [col, [2.1, 0.08, -1.4], RX_NEG]);
  g.userData = { type: 'snag', height: h };
  freezeStaticMatrices(g);
  bakeJungleAO(g, 3.5, 1.35, 0.4, 2.8, 0.45);
  return g;
}

let cachedJungleIsletGeos = null;
export function getJungleIsletBakedAoGeometries() {
  if (cachedJungleIsletGeos) return cachedJungleIsletGeos;
  const bush = perturbCanopy(ico(2.6, 1), 0.24, 0.95).scale(1.25, 0.62, 1.25);
  const earthRaw = perturbCanopy(cyl(4.4, 6, 1.35, 9, 2), 0.16, 0.8);
  const trunkRaw = cyl(0.22, 0.46, 9.6, 6, 1, false);
  const turfRaw = perturbCanopy(cyl(4, 4.9, 0.85, 9, 1), 0.18, 0.9);
  const frond = buildFrond();
  const [turf, deep, mid, sun] = [
    [[turfRaw, [0, 1.15, 0]]],
    [
      [bush, [-1.5, 1.9, 0.8]],
      [bush, [1.6, 1.8, -0.9]],
    ],
    [[bush, [0, 2.5, 0]]],
    [],
  ];
  appendPalmCrown(turf, [0.1, 1.1, 0.2], frond, 6, 0.45);
  appendPalmCrown(deep, [0.8, 9.5, -0.2], frond, 7, 0.78);
  appendPalmCrown(mid, [0.8, 9.9, -0.2], frond, 6, 0.72);
  appendPalmCrown(sun, [0.8, 10.2, -0.2], frond, 5, 0.62);
  const geos = [
    mergeStaticGeometry([[earthRaw, [0, 0.48, 0]]]),
    mergeStaticGeometry([[trunkRaw, [0.3, 4.8, -0.2], [0.06, 0, -0.1]]]),
    mergeStaticGeometry(turf),
    mergeStaticGeometry(deep),
    mergeStaticGeometry(mid),
    mergeStaticGeometry(sun),
  ];
  [bush, earthRaw, trunkRaw, turfRaw, frond].forEach((x) => x.dispose());
  cachedJungleIsletGeos = finalizeAoGeos(
    geos,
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
    addPart(g, createRadialCollarGeometry(4.8, 8.8, 18, 2), m.jungleWaterFoamMat, [0, 0.08, 0], RX_NEG);
    g.userData = { type: 'islet', height: 11.2 };
    return freezeStaticMatrices(g);
  }
  const bush = (isProxy ? ico(2.6, 0) : perturbCanopy(ico(2.6, 1), 0.24, 0.95)).scale(1.25, 0.62, 1.25);
  if (earthM)
    addM(g, earthM, [
      isProxy ? cyl(4.4, 6, 1.35, 6, 1) : perturbCanopy(cyl(4.4, 6, 1.35, 9, 2), 0.16, 0.8),
      [0, 0.48, 0],
    ]);
  addM(g, trunkM, [
    cyl(0.22, 0.46, 9.6 + (variant % 2) * 2.5, isProxy ? 4 : 6, 1, isProxy),
    [0.3, 4.8, -0.2],
    [0.06, 0, -0.1],
  ]);
  if (isProxy) {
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
  const frond = buildFrond();
  const [turf, deep, mid, sun] = [
    [[perturbCanopy(cyl(4, 4.9, 0.85, 9, 1), 0.18, 0.9), [0, 1.15, 0]]],
    [
      [bush, [-1.5, 1.9, 0.8]],
      [bush, [1.6, 1.8, -0.9]],
    ],
    [[bush, [0, 2.5, 0]]],
    [],
  ];
  appendPalmCrown(turf, [0.1, 1.1, 0.2], frond, 6, 0.45);
  appendPalmCrown(deep, [0.8, 9.5, -0.2], frond, 7, 0.78);
  appendPalmCrown(mid, [0.8, 9.9, -0.2], frond, 6, 0.72);
  appendPalmCrown(sun, [0.8, 10.2, -0.2], frond, 5, 0.62);
  addMerged(g, turf, grassM);
  addMerged(g, deep, deepM);
  addMerged(g, mid, midM);
  addMerged(g, sun, sunM);
  addPart(g, createRadialCollarGeometry(4.8, 8.8, 18, 2), m.jungleWaterFoamMat, [0, 0.08, 0], RX_NEG);
  g.userData = { type: 'islet', height: 11.2 };
  freezeStaticMatrices(g);
  bakeJungleAO(g, 4.8, 1.45, 0.45, 2.4, 0.44);
  return g;
}

export const createJungleIslet = (mats, variant = 0) => buildJungleIsletCore(mats, variant, false);
export const createJungleIsletReflectionProxy = (mats, variant = 0) => buildJungleIsletCore(mats, variant, true);
