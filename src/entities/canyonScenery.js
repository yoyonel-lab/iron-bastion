import * as THREE from 'three';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData } from '../graphics/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import { createRadialCollarGeometry } from '../graphics/waterShaders.js';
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
  perturbGeo,
  makeScenerySlot,
  pushInstancedSlot,
  attachLodApi,
  box,
  cyl,
  sph,
  oct,
} from './loft.js';
import { createSceneryLodSystem } from './sceneryLod.js';

const RX_NEG = [-Math.PI / 2, 0, 0];
const smoothstep01 = (e0, e1, x) => {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-5, e1 - e0)));
  return t * t * (3 - 2 * t);
};

function sculptCanyonMesa(rTop, rBot, h, radSegs, hSegs, seed, terraceFreq = 3.6, driftMul = 1) {
  const halfH = h * 0.5;
  return perturbGeo(cyl(rTop, rBot, h, radSegs, hSegs), (pos, i, vx, vy, vz) => {
    const t = Math.max(0, Math.min(1, (vy + halfH) / h));
    const ang = Math.atan2(vz, vx);
    const facet =
      Math.sin(ang * 3 + seed) * 0.14 +
      Math.cos(ang * 5 - seed * 1.4 + t * 1.2) * 0.08 +
      Math.sin(ang * 7 + seed * 0.6) * 0.04;
    const strataPhase = t * terraceFreq + Math.sin(ang * 2 + seed) * 0.18;
    const stepFrac = strataPhase - Math.floor(strataPhase);
    const ledge = (smoothstep01(0.15, 0.45, stepFrac) - 0.5) * 0.16;
    const talus = (1 - smoothstep01(0.0, 0.18, t)) * 0.14;
    const shoulder = smoothstep01(0.82, 1.0, t);
    const capTaper = shoulder * shoulder * 0.22;
    const scale = 1 + talus - capTaper + (facet + ledge) * (1 - t * 0.28);
    const driftX = Math.sin(seed * 1.1 + t * 1.6) * rBot * 0.09 * t * driftMul;
    const driftZ = Math.cos(seed * 0.9 + t * 1.4) * rBot * 0.08 * t * driftMul;
    pos.setXYZ(i, vx * scale + driftX, vy, vz * scale + driftZ);
  });
}

function paintCanyonRockColors(geo, maxH, seed = 0) {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const [vx, vy, vz] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    const ny = norm ? norm.getY(i) : 0;
    const hN = Math.max(0, Math.min(1, vy / Math.max(1, maxH)));
    const wet = Math.max(0, Math.min(1, 1 - vy / 2.4));
    const strata = Math.sin(vy * 0.72 + Math.sin(vx * 0.18 + vz * 0.16 + seed) * 0.8);
    const band = strata > 0.25 ? 0.08 : strata < -0.35 ? -0.1 : 0;
    const ledge = Math.max(0, Math.min(1, (ny - 0.45) * 1.8));
    let r = 0.94 + hN * 0.06 + band + ledge * 0.08;
    let g = 0.74 + hN * 0.09 + band * 0.8 + ledge * 0.12;
    let b = 0.62 + hN * 0.08 + band * 0.6 + ledge * 0.12;
    if (wet > 0) {
      r *= 1 - wet * 0.34;
      g *= 1 - wet * 0.38;
      b *= 1 - wet * 0.4;
    }
    const o = i * 3;
    col[o] = Math.min(1, Math.max(0.25, r));
    col[o + 1] = Math.min(1, Math.max(0.2, g));
    col[o + 2] = Math.min(1, Math.max(0.18, b));
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function finalizeCanyonRockGeo(rawGeo, maxH, uvTile, seed) {
  rawGeo.computeVertexNormals();
  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
  if (geo !== rawGeo) rawGeo.dispose();
  applyMetricBoxUvs(geo, uvTile, 0.04);
  paintCanyonRockColors(geo, maxH, seed);
  return geo;
}

let cachedCanyonCliffGeos = null;
export function getCanyonCliffBakedAoGeometries() {
  if (cachedCanyonCliffGeos) return cachedCanyonCliffGeos;
  const geos = [0, 1, 2].map((variant) => {
    const h = 24 + (variant % 3) * 6;
    const w = 11 + (variant % 2) * 3;
    const seed = 0.7 + variant * 1.9;
    const raw = sculptCanyonMesa(w * 0.44, w * 1.04, h + 1.0, 16, 10, seed, 3.8);
    raw.translate(0, h * 0.48, 0);
    const geo = finalizeCanyonRockGeo(raw, h, 5.5, seed);
    bakeAssemblyVertexAO([geo], {
      radius: 6,
      strength: 1.45,
      hemiWeight: 0.44,
      groundY: 0,
      groundHeight: 4.2,
      groundStrength: 0.46,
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
  const geos = [true, false].map((tall) => {
    const h = tall ? 23 : 13;
    const w = tall ? 4.2 : 5.4;
    const seed = tall ? 1.4 : 3.1;
    const raw = sculptCanyonMesa(w * 0.3, w * 0.98, h + 0.8, 16, 9, seed, tall ? 4.2 : 2.8, 0);
    raw.translate(0, h * 0.48, 0);
    const geo = finalizeCanyonRockGeo(raw, h, 4.8, seed);
    bakeAssemblyVertexAO([geo], {
      radius: 5,
      strength: 1.4,
      hemiWeight: 0.42,
      groundY: 0,
      groundHeight: 3.6,
      groundStrength: 0.46,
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
  const raw = perturbGeo(sph(2.6, 16, 10), (pos, i, vx, vy, vz) => {
    const crag = 1 + Math.sin(vy * 1.3 + vx * 0.65 + vz * 0.58) * 0.13 + Math.cos(vx * 1.2 - vz * 1.05) * 0.07;
    const capFlat = smoothstep01(0.65, 2.55, vy);
    const ySmooth = vy - capFlat * (vy - 1.15) * 0.52;
    pos.setXYZ(i, vx * crag * 1.4, ySmooth * 0.65 + 0.8, vz * crag * 1.2);
  });
  const geo = finalizeCanyonRockGeo(raw, 2.5, 3.8, 2.3);
  const geos = [geo];
  bakeAssemblyVertexAO(geos, {
    radius: 3.5,
    strength: 1.35,
    hemiWeight: 0.4,
    groundY: 0,
    groundHeight: 2.2,
    groundStrength: 0.45,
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
  addPart(g, createRadialCollarGeometry(w * 0.94, w * 1.76, 18, 2), m.riverFoamMat, [0, 0.08, 0], RX_NEG);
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
  addPart(g, createRadialCollarGeometry(w * 1.08, w * 2.18, 18, 2), m.riverFoamMat, [0, 0.08, 0], RX_NEG);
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
  addPart(g, createRadialCollarGeometry(2.6, 5.8, 18, 2), m.riverFoamMat, [0, 0.08, 0], RX_NEG);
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
