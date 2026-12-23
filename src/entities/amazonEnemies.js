// @ts-check
import * as THREE from 'three';
import { applyAmbientOcclusion } from '../graphics/aoLightingShader.js';
import { applyHorizonDissolve } from '../graphics/surfaceFxShader.js';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData, copyAoUserData } from '../core/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import {
  buildLoftedHull as loft,
  symFoil,
  mergeStaticGeometry,
  freezeStaticMatrices,
  freezeOne,
  addGroup,
  sym2,
  box,
  cyl,
  oct,
  tor,
  sph,
  cone,
} from './loft.js';
import { applyEnemyDamageShader, attachEnemyDamageRig } from './enemyDebris.js';

/**
 * @typedef {import('./loft.js').StaticPartEntry} StaticPartEntry
 * @typedef {import('./loft.js').Vec3Tuple} Vec3Tuple
 * @typedef {import('./enemies.js').EnemyTextures} EnemyTextures
 * @typedef {THREE.BufferGeometry | { geometry: THREE.BufferGeometry, matrix?: THREE.Matrix4 }} AoGeoEntry
 */

/** @type {Record<string, any> | null} */
let amazonCache = null;
/** @param {StaticPartEntry[]} parts */
const mergeP = (parts) => mergeStaticGeometry(parts, { withPartId: true });
const toNonIdx = (g) => {
  if (!g.index) return g;
  const o = g.toNonIndexed();
  g.dispose();
  return o;
};
const mkMesh = (geo, mat) => {
  const m = new THREE.Mesh(geo, mat);
  if (geo?.userData?.aoAtlasId) copyAoUserData(m, { userData: geo.userData });
  return m;
};
/**
 * @template {AoGeoEntry} T
 * @param {T[]} entries
 * @param {string} id
 * @returns {T[]}
 */
const unwrapTaggedEnemy = (entries, id) => {
  const entityId = id.replace('_ao', '');
  unwrapAoAtlasGeometries(entries, getAoEntityUnwrapOpts(entityId));
  for (const e of entries) {
    const geo = 'geometry' in e ? e.geometry : e;
    tagAoEntityUserData(geo, entityId);
  }
  return entries;
};

function createMatSet(t) {
  const [aOrmh, vOrmh] = [t.armorOrmhMap || t.armorHeightMap || null, t.venomOrmhMap || null];
  /** @type {Record<string, any>} */
  const out = {};
  /** @type {Array<[string, number, number, number, number | null, THREE.Texture | null | undefined, THREE.Texture | null, number, string?]>} */
  const specs = [
    ['darkMetalMat', 0x262c36, 0.42, 0.62, null, null, null, 0, 'az-dark'],
    ['macawDarkMat', 0x262c36, 0.42, 0.62, null, null, null, 0, 'az-dark'],
    ['toucanBlackMat', 0x2a3140, 0.36, 0.46, 0x090b10, t.armorMap, aOrmh, 0.9, 'az-toucan-black'],
    ['toucanWhiteMat', 0xf4f8ff, 0.42, 0.16, 0x222630, null, null, 0],
    ['toucanBeakMat', 0xff7c18, 0.28, 0.24, 0x6a2000, null, null, 0],
    ['macawRedMat', 0xff4234, 0.36, 0.32, 0x3b0804, t.armorMap, aOrmh, 0.88, 'az-macaw-red'],
    ['macawBlueMat', 0x2c86ff, 0.34, 0.36, 0x0a2258, t.armorMap, aOrmh, 0.88],
    ['araGreenMat', 0x4ee048, 0.4, 0.28, 0x10380c, null, null, 0],
    ['araGoldMat', 0xffbc28, 0.34, 0.36, 0x462200, null, null, 0],
    ['caymanOliveMat', 0x68ad42, 0.44, 0.32, 0x162b0b, t.venomMap, vOrmh, 0.9, 'az-cayman-olive'],
    ['caymanBellyMat', 0xbcc470, 0.48, 0.24, 0x242810, null, null, 0],
    ['toothMat', 0xfaf4e4, 0.3, 0.15, 0x383226, null, null, 0],
    ['spiderGoldMat', 0xffde96, 0.34, 0.36, 0x423010, t.armorMap, aOrmh, 0.9, 'az-spider-gold'],
    ['spiderBlueMat', 0x2c74ff, 0.34, 0.4, 0x0a2468, t.armorMap, aOrmh, 0.9, 'az-spider-blue'],
  ];
  for (const [k, color, roughness, metalness, em, map, aoMap, aoMapIntensity, dmgKey] of specs) {
    const m = new THREE.MeshStandardMaterial({
      color,
      roughness,
      metalness,
      ...(em != null ? { emissive: em } : {}),
      ...(map ? { map, aoMap, aoMapIntensity } : {}),
    });
    out[k] = dmgKey
      ? applyEnemyDamageShader(m, null, null, dmgKey)
      : applyHorizonDissolve(applyAmbientOcclusion(m));
  }
  const basic = (r, g, b) =>
    applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b) }));
  return Object.assign(out, {
    cobaltMat: basic(0.35, 1.8, 3.4),
    amberGlowMat: basic(3.6, 1.65, 0.22),
    spiderCoreMat: basic(0.45, 2.9, 3.8),
  });
}

function buildToucanParts(c) {
  const [tailL, tailR] = symFoil(0.1, 0.05, 2.2, 0.5, 0.06, 0.85, 0.16, 3.6, 0.22, 0.04);
  c.toucanBlackBodyGeo = mergeP([
    [loft('-.9 .22 .48 .1 -.32; .2 .72 .62 .08 -.52 .62; 1.8 .42 .35 0 -.3; 3.1 .16 .16 0 -.14')],
    [tailL],
    [tailR],
    [loft('-3.75 .06 -.2 -.28 -.38; -3.05 .24 .25 .02 -.2')],
  ]);
  const [wL, wR] = symFoil(0, 0, 0, 1.35, 0.12, 2.85, 0.34, 0.85, 0.36, 0.05);
  [c.toucanWingLGeo, c.toucanWingRGeo] = [mergeP([[wL]]), mergeP([[wR]])];
  c.toucanWhiteGeo = toNonIdx(loft('-1.15 .48 .42 .05 -.45; -.25 .62 .36 -.05 -.58'));
  c.toucanBeakGeo = toNonIdx(loft('-3.12 .22 .24 0 -.18; -2.05 .36 .52 .12 -.14; -.95 .42 .56 .16 -.12'));
  const [eyeRing, stripe] = [tor(0.16, 0.045, 6, 12), box(1.15, 0.08, 0.36)];
  c.toucanAccentGeo = mergeStaticGeometry([
    [eyeRing, [-0.36, 0.3, -0.82], [0, -0.45, 0]],
    [eyeRing, [0.36, 0.3, -0.82], [0, 0.45, 0]],
    [oct(0.22, 0), [0, 0.04, 3.05]],
  ]);
  c.toucanWingStripeLGeo = mergeStaticGeometry([[stripe, [-1.45, 0.18, 0.5], [0, 0.28, -0.14]]]);
  c.toucanWingStripeRGeo = mergeStaticGeometry([[stripe, [1.45, 0.18, 0.5], [0, -0.28, 0.14]]]);
  c.toucanAoEntries = [
    { geometry: c.toucanBlackBodyGeo },
    { geometry: c.toucanWhiteGeo },
    { geometry: c.toucanBeakGeo },
    { geometry: c.toucanWingLGeo, matrix: new THREE.Matrix4().makeTranslation(-0.55, 0.18, 0.1) },
    { geometry: c.toucanWingRGeo, matrix: new THREE.Matrix4().makeTranslation(0.55, 0.18, 0.1) },
  ];
  bakeAssemblyVertexAO(c.toucanAoEntries, { radius: 2.2, strength: 1.55 });
  unwrapTaggedEnemy(c.toucanAoEntries, 's3_enemy_toucan');
}

function buildMacawParts(c) {
  const [tailL, tailR] = symFoil(0.14, 0.06, 1.5, 0.42, 0.06, 0.55, 0.15, 3.85, 0.16, 0.04);
  c.macawBodyRedGeo = mergeP([
    [loft('-1.5 .28 .42 .12 -.2; -.1 .66 .56 .08 -.42 .64; 1.7 .36 .32 .02 -.24')],
    [tailL],
    [tailR],
  ]);
  const [shL, shR] = symFoil(0, 0, 0, 1.35, 0.11, 1.5, 0.2, 0.45, 1.15, 0.09);
  [c.macawShLGeo, c.macawShRGeo] = [mergeP([[shL]]), mergeP([[shR]])];
  [c.macawGrLGeo, c.macawGrRGeo] = symFoil(1.4, 0.18, 0.4, 1.15, 0.09, 2.4, 0.04, 0.75, 0.85, 0.07).map(toNonIdx);
  [c.macawBlLGeo, c.macawBlRGeo] = symFoil(2.3, 0.02, 0.7, 0.88, 0.07, 3.7, -0.52, 1.55, 0.22, 0.04).map(toNonIdx);
  c.macawGoldGeo = toNonIdx(loft('-1.1 .42 .18 -.05 -.44; .4 .52 .14 -.08 -.48'));
  c.macawBeakGeo = mergeP([[loft('-2.35 .05 -.18 -.26 -.36; -1.8 .2 .32 .1 -.1; -1.35 .26 .38 .12 -.14')]]);
  c.macawEyeGeo = mergeStaticGeometry(sym2(oct(0.13, 0), [0.24, 0.26, -1.42]));
  const [mWL, mWR] = [
    new THREE.Matrix4().makeTranslation(-0.45, 0.18, -0.2),
    new THREE.Matrix4().makeTranslation(0.45, 0.18, -0.2),
  ];
  c.macawAoEntries = [
    { geometry: c.macawBodyRedGeo },
    { geometry: c.macawGoldGeo },
    { geometry: c.macawBeakGeo },
    ...[c.macawShLGeo, c.macawGrLGeo, c.macawBlLGeo].map((g) => ({ geometry: g, matrix: mWL })),
    ...[c.macawShRGeo, c.macawGrRGeo, c.macawBlRGeo].map((g) => ({ geometry: g, matrix: mWR })),
  ];
  bakeAssemblyVertexAO(c.macawAoEntries, { radius: 2.2, strength: 1.55 });
  unwrapTaggedEnemy(c.macawAoEntries, 's3_enemy_macaw');
}

function buildCaymanParts(c) {
  const [finL, finR] = symFoil(0.9, 0.1, -0.1, 1.5, 0.14, 2.55, -0.05, 0.95, 0.55, 0.06);
  const [spine, tooth] = [cone(0.18, 0.58, 5), cone(0.08, 0.34, 4)];
  /** @type {StaticPartEntry[]} */
  const olive = [
    [
      loft('-3.2 .42 .48 .24 .1; -1.4 .96 .72 .32 .1; .8 1.18 .88 .28 -.18 .68; 2.8 .52 .48 .15 -.15'),
      undefined,
      undefined,
      0,
    ],
    [finL, undefined, undefined, 2],
    [finR, undefined, undefined, 1],
    ...sym2(box(0.32, 0.28, 0.55), [0.52, 0.78, -1.2], undefined, 0),
  ];
  for (let s = 0; s < 6; s++) olive.push([spine, [0, 1.18 - s * 0.06, -0.4 + s * 0.56], [-0.15, 0, 0], 0]);
  c.caymanBodyGeo = mergeP(olive);
  c.caymanJawGeo = toNonIdx(loft('-3.9 .36 -.04 -.18 -.32; -2.1 .88 0 -.22 -.4; .15 1.02 -.08 -.28 -.44'));
  /** @type {StaticPartEntry[]} */
  const upT = [];
  /** @type {StaticPartEntry[]} */
  const loT = [];
  for (let i = 0; i < 4; i++) {
    const [tz, tx] = [-2.95 + i * 0.46, 0.34 + i * 0.12];
    upT.push(...sym2(tooth, [tx, 0.04, tz], [Math.PI, 0, 0]));
    loT.push(...sym2(tooth, [tx * 0.9, 0.02, tz - 0.57]));
  }
  c.caymanUpperTeethGeo = mergeStaticGeometry(upT);
  c.caymanLowerTeethGeo = mergeStaticGeometry(loT);
  c.caymanEyeGeo = mergeStaticGeometry(sym2(oct(0.16, 0), [0.54, 0.82, -1.42]));
  const mJaw = new THREE.Matrix4().makeTranslation(0, -0.02, 0.75);
  c.caimanAoEntries = [
    { geometry: c.caymanBodyGeo },
    { geometry: c.caymanUpperTeethGeo },
    { geometry: c.caymanJawGeo, matrix: mJaw },
    { geometry: c.caymanLowerTeethGeo, matrix: mJaw },
  ];
  bakeAssemblyVertexAO(c.caimanAoEntries, { radius: 2.4, strength: 1.6 });
  unwrapTaggedEnemy(c.caimanAoEntries, 's3_enemy_caiman');
}

function buildSpiderParts(c) {
  const [femur, knee, shin, joint] = [
    loft('-.42 .38 .42 0 -.36; .42 .34 .38 0 -.32'),
    loft('-.52 .26 .52 .1 -.24; 0 .38 .45 .06 -.32; .52 .22 .24 0 -.24'),
    cyl(0.24, 0.12, 2.75, 6),
    cyl(0.32, 0.32, 0.65, 8),
  ];
  c.spiderBodyGoldGeo = mergeP([
    [loft('-2 .72 .72 .18 -.42; -.2 1.55 1.28 .25 -.62 .66; 1.8 1.15 .96 .2 -.45'), undefined, undefined, 0],
  ]);
  c.spiderBodyBlueGeo = mergeP([[cyl(1.15, 1.38, 0.62, 8), [0, 1.18, -0.15], undefined, 0]]);
  c.spiderBodyDarkGeo = mergeP([
    ...sym2(cyl(0.12, 0.15, 2.1, 6), [0.72, -0.32, -1.7], [Math.PI / 2, 0, 0], 0),
    ...sym2(cone(0.18, 0.95, 5), [0.42, -0.15, -2.15], [Math.PI * 0.56, 0, 0], 0),
  ]);
  /** @type {StaticPartEntry[]} */
  const gL = [];
  /** @type {StaticPartEntry[]} */
  const bL = [];
  /** @type {StaticPartEntry[]} */
  const dL = [];
  const [m, mR, mP] = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()];
  [0.65, -0.65, Math.PI - 0.65, Math.PI + 0.65].forEach((a, i) => {
    const [dx, dz, bit] = [Math.cos(a), Math.sin(a), 4 - i];
    mR.makeRotationY(Math.atan2(-dz, dx));
    gL.push(
      [femur, m.multiplyMatrices(mP.makeTranslation(dx * 1.95, 0.72, dz * 1.95), mR).clone(), undefined, bit],
      [shin, [dx * 3.35, -0.35, dz * 3.35], [-dz * 0.38, 0, dx * 0.38], bit]
    );
    bL.push([
      knee,
      m.multiplyMatrices(mP.makeTranslation(dx * 2.85, 0.95, dz * 2.85), mR).clone(),
      undefined,
      bit,
    ]);
    dL.push([joint, mP.makeTranslation(dx * 2.45, 0.72, dz * 2.45).clone(), undefined, bit]);
  });
  [c.spiderLegsGoldGeo, c.spiderLegsBlueGeo, c.spiderLegsDarkGeo] = [mergeP(gL), mergeP(bL), mergeP(dL)];
  c.spiderCoreSpinGeo = mergeStaticGeometry([
    [sph(0.68, 12, 10), [0, 0.04, 0]],
    [tor(0.88, 0.1, 6, 16), [0, -0.02, 0], [Math.PI / 2, 0, 0]],
  ]);
  const eye = oct(0.14, 0);
  c.spiderEyeGlowGeo = mergeStaticGeometry([[eye, [0, 0.45, -2.02]], ...sym2(eye, [0.34, 0.48, -1.96])]);
  c.spiderAoEntries = [
    c.spiderBodyGoldGeo,
    c.spiderBodyBlueGeo,
    c.spiderBodyDarkGeo,
    c.spiderLegsGoldGeo,
    c.spiderLegsBlueGeo,
    c.spiderLegsDarkGeo,
  ];
  bakeAssemblyVertexAO(c.spiderAoEntries, { radius: 2.8, strength: 1.6 });
  unwrapTaggedEnemy(c.spiderAoEntries, 's3_enemy_spider');
}

function bindAmazonTextureMaps(c, t) {
  if (!t?.armorMap && !t?.venomMap) return;
  const [aOrmh, vOrmh] = [t.armorOrmhMap || t.armorHeightMap || null, t.venomOrmhMap || null];
  /** @type {Array<[string, THREE.Texture | null | undefined, THREE.Texture | null, number]>} */
  const bindings = [
    ['toucanBlackMat', t.armorMap, aOrmh, 0.9],
    ['macawRedMat', t.armorMap, aOrmh, 0.88],
    ['macawBlueMat', t.armorMap, aOrmh, 0.88],
    ['caymanOliveMat', t.venomMap, vOrmh, 0.9],
    ['spiderGoldMat', t.armorMap, aOrmh, 0.9],
    ['spiderBlueMat', t.armorMap, aOrmh, 0.9],
  ];
  for (const [k, map, aoMap, aoMapIntensity] of bindings) {
    if (!map || !c[k]) continue;
    Object.assign(c[k], { map, aoMap, aoMapIntensity, needsUpdate: true });
  }
  c._hasTexMaps = true;
}

function getAmazonCache(textures) {
  if (amazonCache) {
    if (!amazonCache._hasTexMaps) bindAmazonTextureMaps(amazonCache, textures);
    return amazonCache;
  }
  amazonCache = createMatSet(textures);
  amazonCache._hasTexMaps = Boolean(textures?.armorMap || textures?.venomMap);
  buildToucanParts(amazonCache);
  buildMacawParts(amazonCache);
  buildCaymanParts(amazonCache);
  buildSpiderParts(amazonCache);
  return amazonCache;
}

/**
 * Returns baked-AO geometry entries for Sector 3 Amazonia enemies (`toucan`, `macaw`, `caiman`, `spider`).
 * @param {EnemyTextures} [t={}]
 * @returns {{ toucan: AoGeoEntry[], macaw: AoGeoEntry[], caiman: AoGeoEntry[], spider: AoGeoEntry[] }}
 */
export function getS3EnemyBakedAoGeometries(t = {}) {
  const c = getAmazonCache(t);
  return {
    toucan: c.toucanAoEntries,
    macaw: c.macawAoEntries,
    caiman: c.caimanAoEntries,
    spider: c.spiderAoEntries,
  };
}

/**
 * Returns PBR materials for Sector 3 Amazonia enemies matching `getS3EnemyBakedAoGeometries` order.
 * @param {EnemyTextures} [t={}]
 * @returns {{ toucan: THREE.Material[], macaw: THREE.Material[], caiman: THREE.Material[], spider: THREE.Material[] }}
 */
export function getS3EnemyBakedAoMaterials(t = {}) {
  const c = getAmazonCache(t);
  return {
    toucan: [c.toucanBlackMat, c.toucanWhiteMat, c.toucanBeakMat],
    macaw: [c.macawRedMat, c.macawBlueMat, c.araGreenMat, c.araGoldMat, c.macawDarkMat],
    caiman: [c.caymanOliveMat, c.caymanBellyMat, c.toothMat],
    spider: [c.spiderGoldMat, c.spiderBlueMat, c.darkMetalMat],
  };
}

const wrapRig = (scale) => {
  const g = new THREE.Group();
  const rig = freezeOne(addGroup(g, undefined, [0, Math.PI, 0]));
  g.scale.setScalar(scale);
  return { g, rig };
};

/**
 * @param {number} scale
 * @param {Vec3Tuple} wp
 * @param {Array<[THREE.BufferGeometry, THREE.Material]>} wL
 * @param {Array<[THREE.BufferGeometry, THREE.Material]>} wR
 * @param {[THREE.BufferGeometry, THREE.Material]} body
 * @param {Array<[THREE.BufferGeometry, THREE.Material]>} extras
 * @param {string} dmgKey
 * @returns {THREE.Group}
 */
function buildBirdMesh(scale, wp, wL, wR, body, extras, dmgKey) {
  const { g, rig } = wrapRig(scale);
  const [wingL, wingR] = [addGroup(rig, [-wp[0], wp[1], wp[2]]), addGroup(rig, wp)];
  wingL.add(...wL.map(([geo, mat]) => mkMesh(geo, mat)));
  wingR.add(...wR.map(([geo, mat]) => mkMesh(geo, mat)));
  const bodyMesh = mkMesh(body[0], body[1]);
  rig.add(bodyMesh, ...extras.map(([geo, mat]) => mkMesh(geo, mat)));
  freezeStaticMatrices(rig, [wingL, wingR]);
  freezeStaticMatrices(wingL);
  freezeStaticMatrices(wingR);
  g.userData.anim = { type: 'bird', wingL, wingR };
  attachEnemyDamageRig(g, [[bodyMesh, body[1], dmgKey]], { 1: wingR, 2: wingL });
  return g;
}

/**
 * Builds an S3 aerial bird enemy mesh (`variant % 2 === 0`: Toucan, `variant % 2 === 1`: Macaw) with animated wing pivots.
 * @param {EnemyTextures} textures
 * @param {number} [variant=0]
 * @returns {THREE.Group}
 */
export function createWaspMesh(textures, variant = 0) {
  const c = getAmazonCache(textures);
  if (variant % 2 === 0) {
    return buildBirdMesh(
      1.26,
      [0.55, 0.18, 0.1],
      [
        [c.toucanWingLGeo, c.toucanBlackMat],
        [c.toucanWingStripeLGeo, c.cobaltMat],
      ],
      [
        [c.toucanWingRGeo, c.toucanBlackMat],
        [c.toucanWingStripeRGeo, c.cobaltMat],
      ],
      [c.toucanBlackBodyGeo, c.toucanBlackMat],
      [
        [c.toucanWhiteGeo, c.toucanWhiteMat],
        [c.toucanBeakGeo, c.toucanBeakMat],
        [c.toucanAccentGeo, c.cobaltMat],
      ],
      'az-toucan-black'
    );
  }
  return buildBirdMesh(
    1.24,
    [0.45, 0.18, -0.2],
    [
      [c.macawShLGeo, c.macawRedMat],
      [c.macawGrLGeo, c.araGreenMat],
      [c.macawBlLGeo, c.macawBlueMat],
    ],
    [
      [c.macawShRGeo, c.macawRedMat],
      [c.macawGrRGeo, c.araGreenMat],
      [c.macawBlRGeo, c.macawBlueMat],
    ],
    [c.macawBodyRedGeo, c.macawRedMat],
    [
      [c.macawGoldGeo, c.araGoldMat],
      [c.macawBeakGeo, c.macawDarkMat],
      [c.macawEyeGeo, c.amberGlowMat],
    ],
    'az-macaw-red'
  );
}

/**
 * Builds an S3 Mechanical Caiman aquatic enemy mesh (legacy export name `createPiranhaMesh`) with animated `jawPivot`.
 * @param {EnemyTextures} textures
 * @returns {THREE.Group}
 */
export function createPiranhaMesh(textures) {
  const c = getAmazonCache(textures);
  const { g, rig } = wrapRig(1.24);
  const jawPivot = addGroup(rig, [0, -0.02, 0.75]);
  jawPivot.add(mkMesh(c.caymanJawGeo, c.caymanBellyMat), mkMesh(c.caymanLowerTeethGeo, c.toothMat));
  const bodyMesh = mkMesh(c.caymanBodyGeo, c.caymanOliveMat);
  rig.add(bodyMesh, mkMesh(c.caymanUpperTeethGeo, c.toothMat), mkMesh(c.caymanEyeGeo, c.amberGlowMat));
  freezeStaticMatrices(rig, [jawPivot]);
  freezeStaticMatrices(jawPivot);
  g.userData.anim = { type: 'caiman', jawPivot };
  attachEnemyDamageRig(g, [[bodyMesh, c.caymanOliveMat, 'az-cayman-olive']]);
  return g;
}

/**
 * Builds an S3 Mechanical Amazonian Spider enemy mesh (legacy export name `createCaymanMesh`) with `coreSpinner` and 4 shearable legs.
 * @param {EnemyTextures} textures
 * @returns {THREE.Group}
 */
export function createCaymanMesh(textures) {
  const c = getAmazonCache(textures);
  const { g, rig } = wrapRig(1.22);
  const coreSpinner = addGroup(rig, [0, 1.44, -0.15]);
  coreSpinner.add(mkMesh(c.spiderCoreSpinGeo, c.spiderCoreMat));
  const legsPivot = addGroup(rig);
  /** @type {Array<[THREE.Object3D, THREE.BufferGeometry, THREE.Material, string]>} */
  const specs = [
    [rig, c.spiderBodyGoldGeo, c.spiderGoldMat, 'az-spider-gold'],
    [rig, c.spiderBodyBlueGeo, c.spiderBlueMat, 'az-spider-blue'],
    [rig, c.spiderBodyDarkGeo, c.darkMetalMat, 'az-dark'],
    [legsPivot, c.spiderLegsGoldGeo, c.spiderGoldMat, 'az-spider-gold'],
    [legsPivot, c.spiderLegsBlueGeo, c.spiderBlueMat, 'az-spider-blue'],
    [legsPivot, c.spiderLegsDarkGeo, c.darkMetalMat, 'az-dark'],
  ];
  /** @type {Array<[THREE.Mesh, THREE.Material, string]>} */
  const entries = specs.map(([p, geo, mat, key]) => {
    const m = mkMesh(geo, mat);
    p.add(m);
    return [m, mat, key];
  });
  rig.add(mkMesh(c.spiderEyeGlowGeo, c.spiderCoreMat));
  freezeStaticMatrices(rig, [coreSpinner, legsPivot]);
  freezeStaticMatrices(legsPivot);
  g.userData.anim = { type: 'spider', coreSpinner, legsPivot };
  attachEnemyDamageRig(g, entries);
  return g;
}
