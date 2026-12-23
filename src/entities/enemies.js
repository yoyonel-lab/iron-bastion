// @ts-check
import * as THREE from 'three';
import { FACTION_ENERGY, SURFACE_HEX, hdrColor } from '../graphics/palette.js';
import { applyHorizonDissolve } from '../graphics/surfaceFxShader.js';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData, copyAoUserData } from '../core/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import {
  buildLoftedHull as loft,
  buildSweptAirfoil as foil,
  symFoil,
  mergeStaticGeometry,
  freezeStaticMatrices,
  addPart,
  sym2,
  box,
  cyl,
  oct,
} from './loft.js';
import { applyEnemyDamageShader, attachEnemyDamageRig } from './enemyDebris.js';
/** Re-exported Sector 3 Amazonia enemy builders from `amazonEnemies.js`. */
export { createWaspMesh, createPiranhaMesh, createCaymanMesh } from './amazonEnemies.js';

/**
 * @typedef {import('./loft.js').StaticPartEntry} StaticPartEntry
 * @typedef {import('./loft.js').Vec3Tuple} Vec3Tuple
 * @typedef {{
 *   armorMap?: THREE.Texture | null,
 *   armorOrmhMap?: THREE.Texture | null,
 *   armorHeightMap?: THREE.Texture | null,
 *   venomMap?: THREE.Texture | null,
 *   venomOrmhMap?: THREE.Texture | null
 * }} EnemyTextures
 */

/** @type {Record<string, any> | null} */
let enemyAssetCache = null;

/** @param {StaticPartEntry[]} parts */
const mergeP = (parts) => mergeStaticGeometry(parts, { withPartId: true });

function bindEnemyTextureMaps(a, t) {
  if (!t?.armorMap && !t?.venomMap) return;
  const [aOrmh, vOrmh] = [t.armorOrmhMap || t.armorHeightMap || null, t.venomOrmhMap || null];
  /** @type {Array<[string, THREE.Texture | null | undefined, THREE.Texture | null, number]>} */
  const bindings = [
    ['xfoilBodyMat', t.venomMap, vOrmh, 0.88],
    ['frigateCrimsonMat', t.armorMap, aOrmh, 0.92],
    ['skimmerMat', t.venomMap, vOrmh, 0.88],
    ['crawlerSandMat', t.armorMap, aOrmh, 0.92],
    ['gunshipMat', t.armorMap, aOrmh, 0.92],
    ['interceptorMat', t.venomMap, vOrmh, 0.88],
  ];
  for (const [k, map, aoMap, aoMapIntensity] of bindings) {
    if (!map || !a[k]) continue;
    Object.assign(a[k], { map, aoMap, aoMapIntensity, needsUpdate: true });
  }
  a._hasTexMaps = true;
}

function getEnemyAssets(t) {
  if (enemyAssetCache) {
    if (!enemyAssetCache._hasTexMaps) bindEnemyTextureMaps(enemyAssetCache, t);
    return enemyAssetCache;
  }
  const aOrmh = t.armorOrmhMap || t.armorHeightMap || null;
  const vOrmh = t.venomOrmhMap || null;
  /** @type {Record<string, any>} */
  const a = {};
  a._hasTexMaps = Boolean(t?.armorMap || t?.venomMap);
  /** @type {Array<[string, number, number, number, THREE.Texture | null | undefined, THREE.Texture | null, number, string]>} */
  const matSpecs = [
    ['xfoilBodyMat', 0xffffff, 0.34, 0.65, t.venomMap, vOrmh, 0.88, 'xfoil-body'],
    ['frigateCrimsonMat', SURFACE_HEX.frigateCrimson, 0.42, 0.45, t.armorMap, aOrmh, 0.92, 'frigate-hull'],
    ['frigateDarkMat', SURFACE_HEX.frigateDark, 0.38, 0.7, null, null, 0, 'frigate-dark'],
    ['skimmerMat', SURFACE_HEX.skimmerSlate, 0.35, 0.65, t.venomMap, vOrmh, 0.88, 'skimmer-body'],
    ['crawlerSandMat', SURFACE_HEX.crawlerSand, 0.56, 0.34, t.armorMap, aOrmh, 0.92, 'crawler-sand'],
    ['crawlerDarkMat', SURFACE_HEX.crawlerDark, 0.44, 0.65, null, null, 0, 'crawler-dark'],
    ['gunshipMat', SURFACE_HEX.gunshipHull, 0.45, 0.48, t.armorMap, aOrmh, 0.92, 'gunship-body'],
    ['gunshipDarkMat', SURFACE_HEX.crawlerDark, 0.44, 0.65, null, null, 0, 'gunship-dark'],
    ['interceptorMat', SURFACE_HEX.interceptorOrange, 0.32, 0.68, t.venomMap, vOrmh, 0.88, 'interceptor-body'],
  ];
  for (const [k, color, roughness, metalness, map, aoMap, aoMapIntensity, dmgKey] of matSpecs) {
    a[k] = applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color,
        roughness,
        metalness,
        ...(map ? { map, aoMap, aoMapIntensity } : {}),
      }),
      null,
      null,
      dmgKey
    );
  }
  const [gunWL, gunWR] = symFoil(1.46, 0.25, -0.8, 1.8, 0.18, 3.8, 0.45, -0.2, 1.1, 0.14);
  const [intWL, intWR] = symFoil(0.53, 0.02, 0.9, 1.45, 0.09, 2.4, -0.18, -1.15, 0.38, 0.04);
  /** @param {keyof typeof FACTION_ENERGY} k */
  const basic = (k) => applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY[k]) }));
  return (enemyAssetCache = Object.assign(a, {
    xfoilEnergyMat: applyEnemyDamageShader(
      new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.xfoilEnergy), side: THREE.DoubleSide }),
      null,
      null,
      'xfoil-energy'
    ),
    xfoilEyeMat: basic('xfoilEye'),
    frigateThrusterMat: applyEnemyDamageShader(
      new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.xfoilEnergy) }),
      null,
      null,
      'frigate-nozzle'
    ),
    skimmerCanopyMat: basic('skimmerCanopy'),
    crawlerVisorMat: basic('crawlerVisor'),
    xfoilCoreGeo: loft('-2.2 .04 .04 0 -.04; -.8 .42 .32 .02 -.26; .9 .36 .28 .02 -.22; 2 .16 .14 0 -.14'),
    xfoilEyeGeo: oct(0.16, 0),
    xfoilSparGeo: foil([0.44, 0, -0.3], 0.95, 0.1, [2.75, 0, 0.55], 0.32, 0.05),
    xfoilSegGeos: [0, 1, 2].map((s) => new THREE.PlaneGeometry(0.62, 0.42 - s * 0.08)),
    frigateHullGeo: loft(
      '-4.8 1.6 .35 0 -.35 .58; -2.2 4.4 .92 .05 -.78 .62; 1.4 3.9 .88 .05 -.72 .56; 4.6 1.8 .45 0 -.45 .45'
    ),
    frigateDorsalGeo: loft('-1.4 .55 .85 .82 .78; .4 .72 3.2 1.6 .78; 2.2 .35 1.4 1 .78'),
    frigateVentralGeo: loft('-1 .45 -.7 -.8 -.9; .5 .6 -.7 -1.6 -2.6; 1.9 .3 -.7 -1.1 -1.4'),
    frigatePodGeo: loft('-.6 .48 .42 0 -.42; 2.6 .44 .38 0 -.38'),
    frigateNozzleGeo: new THREE.CircleGeometry(0.35, 12),
    skimmerPontGeo: loft('-2.4 .04 .12 0 -.15; -.5 .36 .38 .06 -.18; 1.9 .3 .3 .04 -.16'),
    skimmerBridgeGeo: foil([-0.58, 0.22, -0.6], 1.7, 0.22, [0.58, 0.22, -0.6], 1.7, 0.22),
    skimmerCanopyGeo: oct(0.28, 0),
    crawlerHullGeo: loft('-2.3 .9 .45 .15 -.25 .72; -.3 1.85 .85 .3 -.35 .78; 2.1 1.55 .72 .22 -.32 .7'),
    crawlerTurretGeo: loft('-1 .65 1.35 1.05 .82; 1.1 .82 1.28 1.02 .82'),
    crawlerBarrelGeo: cyl(0.11, 0.13, 1.72, 6),
    crawlerVisorGeo: box(0.85, 0.2, 0.22),
    gunshipHullGeo: loft(
      '-3.6 .45 .4 .05 -.38; -1.1 1.45 1.1 .15 -.72 .62; 1.8 1.15 .88 .1 -.58; 3.8 .35 .42 .05 -.3'
    ),
    gunshipWingLGeo: gunWL,
    gunshipWingRGeo: gunWR,
    gunshipNacelleGeo: cyl(0.68, 0.72, 1.5, 10),
    gunshipRotorGeo: new THREE.RingGeometry(0.55, 1.25, 12),
    gunshipBladeGeoA: box(2.35, 0.16, 0.04),
    gunshipBladeGeoB: box(0.16, 2.35, 0.04),
    interceptorCoreGeo: loft('-2.4 .05 .06 0 -.06; -.4 .52 .34 .04 -.22; 1.8 .36 .26 .02 -.18'),
    interceptorWingLGeo: intWL,
    interceptorWingRGeo: intWR,
  }));
}

function buildS1EnemyGeos(a) {
  const mWing = new THREE.Matrix4();
  const mSeg = new THREE.Matrix4();
  const mLoc = new THREE.Matrix4();
  /** @type {StaticPartEntry[]} */
  const bodyParts = [[a.xfoilCoreGeo, undefined, undefined, 0]];
  /** @type {StaticPartEntry[]} */
  const energyParts = [];
  for (const [ang, bit] of [
    [0.62, 1],
    [-0.62, 2],
    [Math.PI - 0.62, 2],
    [Math.PI + 0.62, 1],
  ]) {
    mWing.makeRotationZ(ang);
    bodyParts.push([a.xfoilSparGeo, mWing.clone(), undefined, bit]);
    for (let s = 0; s < 3; s++) {
      mLoc.makeRotationX(Math.PI / 2).setPosition(0.85 + s * 0.68, 0, 0.48 + s * 0.22);
      energyParts.push([a.xfoilSegGeos[s], mSeg.multiplyMatrices(mWing, mLoc).clone(), undefined, bit]);
    }
  }
  a.xfoilMergedBodyGeo = mergeP(bodyParts);
  a.xfoilMergedEnergyGeo = mergeP(energyParts);
  a.frigateMergedHullGeo = mergeP([[a.frigateHullGeo, undefined, undefined, 0]]);
  a.frigateMergedDarkGeo = mergeP([
    [a.frigateDorsalGeo, undefined, undefined, 0],
    [a.frigateVentralGeo, undefined, undefined, 3],
    [a.frigatePodGeo, [-3.8, 0.1, 0], undefined, 1],
    [a.frigatePodGeo, [3.8, 0.1, 0], undefined, 2],
  ]);
  a.frigateMergedNozzleGeo = mergeP([
    [a.frigateNozzleGeo, [-3.8, 0.1, 2.62], undefined, 1],
    [a.frigateNozzleGeo, [3.8, 0.1, 2.62], undefined, 2],
  ]);
  a.skimmerMergedBodyGeo = mergeP([
    ...sym2(a.skimmerPontGeo, [0.95, 0, 0], undefined, 0),
    [a.skimmerBridgeGeo, undefined, undefined, 0],
  ]);
  bakeAssemblyVertexAO([a.xfoilMergedBodyGeo], { radius: 2.2, strength: 1.6 });
  bakeAssemblyVertexAO([a.frigateMergedHullGeo, a.frigateMergedDarkGeo], { radius: 3.4, strength: 1.55 });
  bakeAssemblyVertexAO([a.skimmerMergedBodyGeo], { radius: 2.4, strength: 1.55 });
  unwrapAoAtlasGeometries([a.xfoilMergedBodyGeo], getAoEntityUnwrapOpts('s1_enemy_xfoil'));
  tagAoEntityUserData(a.xfoilMergedBodyGeo, 's1_enemy_xfoil');
  unwrapAoAtlasGeometries([a.skimmerMergedBodyGeo], getAoEntityUnwrapOpts('s1_enemy_skimmer'));
  tagAoEntityUserData(a.skimmerMergedBodyGeo, 's1_enemy_skimmer');
  unwrapAoAtlasGeometries(
    [a.frigateMergedHullGeo, a.frigateMergedDarkGeo],
    getAoEntityUnwrapOpts('s1_enemy_frigate')
  );
  tagAoEntityUserData(a.frigateMergedHullGeo, 's1_enemy_frigate');
  tagAoEntityUserData(a.frigateMergedDarkGeo, 's1_enemy_frigate');
}

function buildS2EnemyGeos(a) {
  a.crawlerMergedHullGeo = mergeP([[a.crawlerHullGeo, undefined, undefined, 0]]);
  a.crawlerMergedDarkGeo = mergeP([
    [a.crawlerTurretGeo, undefined, undefined, 0],
    ...sym2(a.crawlerBarrelGeo, [0.32, 1.08, -1.89], [Math.PI / 2, 0, 0], 0),
  ]);
  a.gunshipMergedBodyGeo = mergeP([
    [a.gunshipHullGeo, undefined, undefined, 0],
    [a.gunshipWingLGeo, undefined, undefined, 3],
    [a.gunshipWingRGeo, undefined, undefined, 4],
  ]);
  a.gunshipMergedNacelleGeo = mergeP([
    [a.gunshipNacelleGeo, [-3.8, 0.55, -0.2], undefined, 3],
    [a.gunshipNacelleGeo, [3.8, 0.55, -0.2], undefined, 4],
  ]);
  a.gunshipRotorSpinGeo = mergeP([
    [a.gunshipRotorGeo],
    [a.gunshipBladeGeoA, [0, 0, 0.03]],
    [a.gunshipBladeGeoB, [0, 0, -0.03]],
  ]);
  a.interceptorMergedBodyGeo = mergeP([
    [a.interceptorCoreGeo, undefined, undefined, 0],
    [a.interceptorWingLGeo, undefined, undefined, 1],
    [a.interceptorWingRGeo, undefined, undefined, 2],
  ]);
  const nozSmall = a.frigateNozzleGeo.clone().scale(0.55, 0.55, 0.55);
  a.interceptorMergedNozzleGeo = mergeP(sym2(nozSmall, [0.36, 0.05, 1.85], undefined, 0));
  nozSmall.dispose();
  bakeAssemblyVertexAO([a.crawlerMergedHullGeo, a.crawlerMergedDarkGeo], { radius: 2.6, strength: 1.6 });
  bakeAssemblyVertexAO([a.gunshipMergedBodyGeo, a.gunshipMergedNacelleGeo], { radius: 3, strength: 1.55 });
  bakeAssemblyVertexAO([a.interceptorMergedBodyGeo], { radius: 2.2, strength: 1.55 });
  unwrapAoAtlasGeometries(
    [a.crawlerMergedHullGeo, a.crawlerMergedDarkGeo],
    getAoEntityUnwrapOpts('s2_enemy_crawler')
  );
  tagAoEntityUserData(a.crawlerMergedHullGeo, 's2_enemy_crawler');
  tagAoEntityUserData(a.crawlerMergedDarkGeo, 's2_enemy_crawler');
  unwrapAoAtlasGeometries(
    [a.gunshipMergedBodyGeo, a.gunshipMergedNacelleGeo],
    getAoEntityUnwrapOpts('s2_enemy_gunship')
  );
  tagAoEntityUserData(a.gunshipMergedBodyGeo, 's2_enemy_gunship');
  tagAoEntityUserData(a.gunshipMergedNacelleGeo, 's2_enemy_gunship');
  unwrapAoAtlasGeometries([a.interceptorMergedBodyGeo], getAoEntityUnwrapOpts('s2_enemy_interceptor'));
  tagAoEntityUserData(a.interceptorMergedBodyGeo, 's2_enemy_interceptor');
}

/**
 * Returns baked-AO source geometries for Sector 2 enemies (`crawler`, `gunship`, `interceptor`).
 * @param {EnemyTextures} [t={}]
 * @returns {{ crawler: THREE.BufferGeometry[], gunship: THREE.BufferGeometry[], interceptor: THREE.BufferGeometry[] }}
 */
export function getS2EnemyBakedAoGeometries(t = {}) {
  const a = s2(t);
  return {
    crawler: [a.crawlerMergedHullGeo, a.crawlerMergedDarkGeo],
    gunship: [a.gunshipMergedBodyGeo, a.gunshipMergedNacelleGeo],
    interceptor: [a.interceptorMergedBodyGeo],
  };
}

/**
 * Returns PBR materials for Sector 2 enemies matching `getS2EnemyBakedAoGeometries` order.
 * @param {EnemyTextures} [t={}]
 * @returns {{ crawler: THREE.Material[], gunship: THREE.Material[], interceptor: THREE.Material[] }}
 */
export function getS2EnemyBakedAoMaterials(t = {}) {
  const a = s2(t);
  return {
    crawler: [a.crawlerSandMat, a.crawlerDarkMat],
    gunship: [a.gunshipMat, a.gunshipDarkMat],
    interceptor: [a.interceptorMat],
  };
}

/**
 * @param {Array<[THREE.BufferGeometry, THREE.Material, (string | null)?, Vec3Tuple?]>} specs
 * @returns {THREE.Group}
 */
function mkGroup(specs) {
  const g = new THREE.Group();
  /** @type {Array<[THREE.Mesh, THREE.Material, string]>} */
  const dmg = [];
  for (const [geo, mat, key, pos] of specs) {
    const m = addPart(g, geo, mat, pos);
    if (geo?.userData?.aoAtlasId) copyAoUserData(m, { userData: geo.userData });
    if (key) dmg.push([m, mat, key]);
  }
  attachEnemyDamageRig(g, dmg);
  return freezeStaticMatrices(g);
}
const s1 = (t = {}) => {
  const a = getEnemyAssets(t);
  if (!a.xfoilMergedBodyGeo) buildS1EnemyGeos(a);
  return a;
};

/**
 * Returns baked-AO source geometries for Sector 1 enemies (`xfoil`, `skimmer`, `frigate`).
 * @param {EnemyTextures} [t={}]
 * @returns {{ xfoil: THREE.BufferGeometry[], skimmer: THREE.BufferGeometry[], frigate: THREE.BufferGeometry[] }}
 */
export function getS1EnemyBakedAoGeometries(t = {}) {
  const a = s1(t);
  return {
    xfoil: [a.xfoilMergedBodyGeo],
    skimmer: [a.skimmerMergedBodyGeo],
    frigate: [a.frigateMergedHullGeo, a.frigateMergedDarkGeo],
  };
}

/**
 * Returns PBR materials for Sector 1 enemies matching `getS1EnemyBakedAoGeometries` order.
 * @param {EnemyTextures} [t={}]
 * @returns {{ xfoil: THREE.Material[], skimmer: THREE.Material[], frigate: THREE.Material[] }}
 */
export function getS1EnemyBakedAoMaterials(t = {}) {
  const a = s1(t);
  return {
    xfoil: [a.xfoilBodyMat],
    skimmer: [a.skimmerMat],
    frigate: [a.frigateCrimsonMat, a.frigateDarkMat],
  };
}
const s2 = (t = {}) => {
  const a = getEnemyAssets(t);
  if (!a.crawlerMergedHullGeo) buildS2EnemyGeos(a);
  return a;
};

/**
 * Builds an S1 X-Foil fighter mesh with damage rig and diagonal shearable foil pairs.
 * @param {EnemyTextures} [t]
 * @returns {THREE.Group}
 */
export const createXFoilMesh = (t) => {
  const a = s1(t);
  return mkGroup([
    [a.xfoilMergedBodyGeo, a.xfoilBodyMat, 'xfoil-body'],
    [a.xfoilMergedEnergyGeo, a.xfoilEnergyMat, 'xfoil-energy'],
    [a.xfoilEyeGeo, a.xfoilEyeMat, null, [0, 0.06, -1.75]],
  ]);
};

/**
 * Builds an S1 Frigate heavy warship mesh with detachable ventral fin and side pods.
 * @param {EnemyTextures} [t]
 * @returns {THREE.Group}
 */
export const createFrigateMesh = (t) => {
  const a = s1(t);
  return mkGroup([
    [a.frigateMergedHullGeo, a.frigateCrimsonMat, 'frigate-hull'],
    [a.frigateMergedDarkGeo, a.frigateDarkMat, 'frigate-dark'],
    [a.frigateMergedNozzleGeo, a.frigateThrusterMat, 'frigate-nozzle'],
  ]);
};

/**
 * Builds an S1 Hydro-Skimmer twin-pontoon surface craft mesh.
 * @param {EnemyTextures} [t]
 * @returns {THREE.Group}
 */
export const createHydroSkimmerMesh = (t) => {
  const a = s1(t);
  return mkGroup([
    [a.skimmerMergedBodyGeo, a.skimmerMat, 'skimmer-body'],
    [a.skimmerCanopyGeo, a.skimmerCanopyMat, null, [0, 0.42, -0.2]],
  ]);
};

/**
 * Builds an S2 Canyon Crawler armored ground vehicle mesh.
 * @param {EnemyTextures} [t]
 * @returns {THREE.Group}
 */
export const createCrawlerMesh = (t) => {
  const a = s2(t);
  return mkGroup([
    [a.crawlerMergedHullGeo, a.crawlerSandMat, 'crawler-sand'],
    [a.crawlerMergedDarkGeo, a.crawlerDarkMat, 'crawler-dark'],
    [a.crawlerVisorGeo, a.crawlerVisorMat, null, [0, 1.08, -1.04]],
  ]);
};

/**
 * Builds an S2 Canyon Interceptor swept-wing fighter mesh.
 * @param {EnemyTextures} [t]
 * @returns {THREE.Group}
 */
export const createInterceptorMesh = (t) => {
  const a = s2(t);
  return mkGroup([
    [a.interceptorMergedBodyGeo, a.interceptorMat, 'interceptor-body'],
    [a.interceptorMergedNozzleGeo, a.xfoilEnergyMat],
    [a.xfoilEyeGeo, a.crawlerVisorMat, null, [0, 0.12, -1.55]],
  ]);
};

/**
 * Builds an S2 Canyon Gunship mesh with spinning `rotorL`/`rotorR` pivots and wing->rotor cascade damage rig.
 * @param {EnemyTextures} [t]
 * @returns {THREE.Group}
 */
export function createGunshipMesh(t) {
  const [a, g] = [s2(t), new THREE.Group()];
  const [body, nac] = [
    addPart(g, a.gunshipMergedBodyGeo, a.gunshipMat),
    addPart(g, a.gunshipMergedNacelleGeo, a.gunshipDarkMat),
  ];
  if (a.gunshipMergedBodyGeo?.userData?.aoAtlasId) copyAoUserData(body, a.gunshipMergedBodyGeo);
  if (a.gunshipMergedNacelleGeo?.userData?.aoAtlasId) copyAoUserData(nac, a.gunshipMergedNacelleGeo);
  const rotorL = addPart(g, a.gunshipRotorSpinGeo, a.xfoilEnergyMat, [-3.8, 1.32, -0.2], [-Math.PI / 2, 0, 0]);
  const rotorR = addPart(g, a.gunshipRotorSpinGeo, a.xfoilEnergyMat, [3.8, 1.32, -0.2], [-Math.PI / 2, 0, 0]);
  addPart(g, a.crawlerVisorGeo, a.crawlerVisorMat, [0, 0.52, -2.55]);
  g.userData.anim = { type: 'gunship', rotorL, rotorR };
  attachEnemyDamageRig(
    g,
    [
      [body, a.gunshipMat, 'gunship-body'],
      [nac, a.gunshipDarkMat, 'gunship-dark'],
    ],
    { 1: rotorL, 2: rotorR }
  );
  return freezeStaticMatrices(g, [rotorL, rotorR]);
}
