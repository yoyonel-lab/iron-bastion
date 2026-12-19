import * as THREE from 'three';
import { createRadialCollarGeometry } from '../graphics/waterCollar.js';
import {
  buildLoftedHull as loft,
  applyMetricBoxUvs,
  freezeStaticMatrices,
  freezeOne,
  addPart,
  addGroup,
  addM,
  addMerged,
  mergeStaticGeometry,
  sym2,
  box,
  cyl,
  ico,
  oct,
} from './loft.js';
import { RX_NEG, addTagged, finalizeAoGeos, perturbCanopy, appendPalmCrown, buildFrond } from './jungleFlora.js';

let cachedRiversideCarbetGeos = null;
export function getRiversideCarbetBakedAoGeometries() {
  if (cachedRiversideCarbetGeos) return cachedRiversideCarbetGeos;
  const symZ = (geo, rows) =>
    rows.flatMap(([x, y, z]) => [
      [geo, [x, y, -z]],
      [geo, [x, y, z]],
    ]);
  const earthRaw = perturbCanopy(cyl(4.6, 6.2, 1.4, 8, 1), 0.15, 0.7);
  const grassRaw = perturbCanopy(cyl(4.2, 5.2, 0.7, 8, 1), 0.16, 0.8);
  const frond = buildFrond();
  const bush = [[grassRaw, [-1.4, 1.15, 0]]];
  appendPalmCrown(bush, [-3.4, 1.3, 2.4], frond, 5, 0.42);
  const [stilt, post, slope, win] = [
    cyl(0.16, 0.22, 3.4, 6),
    cyl(0.13, 0.16, 3.2, 6),
    box(3.8, 0.22, 6.6),
    box(0.18, 0.95, 1),
  ];
  const [bDeck, bDock, bWall, bRail, bSide, bCrate] = [
    box(5, 0.3, 5.8),
    box(4, 0.24, 3.8),
    box(3.6, 2.35, 4.4),
    box(0.14, 0.14, 5.2),
    box(3.8, 0.14, 0.14),
    box(0.85, 0.72, 0.85),
  ];
  const [bPorch, ridge, bDoor] = [box(2.6, 0.18, 5.2), cyl(0.14, 0.14, 6.8, 6), box(0.18, 1.85, 1.2)];
  const geos = [
    mergeStaticGeometry([[earthRaw, [-1.4, 0.55, 0]]]),
    mergeStaticGeometry(bush),
    mergeStaticGeometry([
      ...symZ(stilt, [
        [-2.4, 1.1, 2.2],
        [1.3, 1.1, 2.2],
        [4.6, 0.9, 1.6],
      ]),
      ...symZ(post, [
        [-2.4, 3.6, 2.2],
        [1.3, 3.6, 2.2],
        [3.1, 3, 1.6],
      ]),
    ]),
    mergeStaticGeometry([
      [bDeck, [-0.5, 2.05, 0]],
      [bDock, [3.3, 1.72, 0]],
      [bWall, [-0.7, 3.3, 0]],
      [bRail, [1.8, 2.95, 0]],
      ...symZ(bSide, [[3.2, 2.45, 1.75]]),
      [bCrate, [3.2, 2.05, -1.2]],
    ]),
    mergeStaticGeometry([
      [slope, [-2, 4.95, 0], [0, 0, 0.56]],
      [slope, [0.85, 4.95, 0], [0, 0, -0.56]],
      [bPorch, [2.7, 3.85, 0], [0, 0, -0.34]],
      [ridge, [-0.58, 5.85, 0], [Math.PI / 2, 0, 0]],
    ]),
    mergeStaticGeometry([
      [bDoor, [1.18, 3.05, 0.85]],
      [win, [1.18, 3.4, -1.05]],
      [win, [-0.6, 3.35, 2.25], [0, Math.PI / 2, 0]],
    ]),
  ];
  [
    earthRaw,
    grassRaw,
    frond,
    stilt,
    post,
    slope,
    win,
    bDeck,
    bDock,
    bWall,
    bRail,
    bSide,
    bCrate,
    bPorch,
    ridge,
    bDoor,
  ].forEach((x) => x.dispose());
  cachedRiversideCarbetGeos = finalizeAoGeos(
    geos,
    { radius: 4.0, strength: 1.5, hemiWeight: 0.42, groundY: 0, groundHeight: 2.2, groundStrength: 0.44 },
    256,
    3,
    's3_riverside_carbet_ao'
  );
  return cachedRiversideCarbetGeos;
}

/** Guiana/Amazonia wooden stilt hut (carbet / payote) with thatched roof and waterfront timber dock. */
export function createRiversideCarbet(m, variant = 0) {
  const g = new THREE.Group();
  const [earthG, grassG, trunkG, plankG, thatchG, darkG] = getRiversideCarbetBakedAoGeometries();
  const id = 's3_riverside_carbet_ao';
  const earthM = m.carbetEarthMat || m.jungleEarthMat;
  const grassM = m.carbetGrassMat || m.jungleGrassMat || m.jungleCanopyMidMat;
  const trunkM = m.carbetTrunkMat || m.jungleTrunkMat;
  const plankM = m.woodPlankMat || m.jungleTrunkMat;
  const thatchM = m.thatchRoofMat || m.jungleCanopySunMat;
  if (earthM) addTagged(g, earthG, earthM, id);
  addTagged(g, grassG, grassM, id);
  addTagged(g, trunkG, trunkM, id);
  addTagged(g, plankG, plankM, id);
  addTagged(g, thatchG, thatchM, id);
  if (m.cabinDarkMat) addTagged(g, darkG, m.cabinDarkMat, id);
  if (m.cabinLanternMat)
    addM(g, m.cabinLanternMat, [box(0.32, 0.42, 0.32), [2, 3.55, variant % 2 === 0 ? -0.2 : 0.3]]);
  const ring = createRadialCollarGeometry(0.24, 0.95, 12, 2);
  addM(g, m.jungleWaterFoamMat, [ring, [4.6, 0.08, -1.6], RX_NEG], [ring, [4.6, 0.08, 1.6], RX_NEG]);
  g.userData = { type: 'carbet', height: 6.0 };
  return freezeStaticMatrices(g);
}

let cachedRiverRaftGeos = null;
export function getRiverRaftBakedAoGeometries() {
  if (cachedRiverRaftGeos) return cachedRiverRaftGeos;
  const [log, bat, pole, rCan, rBox] = [
    cyl(0.24, 0.27, 7.4, 6),
    box(3.8, 0.16, 0.32),
    cyl(0.07, 0.08, 2.3, 5),
    box(2.7, 0.12, 2.7),
    box(1, 0.72, 1),
  ];
  const raftGeos = [
    mergeStaticGeometry(
      [-3, -2, -1, 0, 1, 2, 3].map((i) => [log, [i * 0.52, 0.22, (i % 2) * 0.22], [Math.PI / 2, 0, 0]])
    ),
    mergeStaticGeometry([
      [bat, [0, 0.46, -2.2]],
      [bat, [0, 0.46, 0]],
      [bat, [0, 0.46, 2.2]],
      ...sym2(pole, [1.2, 1.5, -1.2]),
      ...sym2(pole, [1.2, 1.35, 1.1]),
    ]),
    mergeStaticGeometry([
      [rCan, [0, 2.55, -0.05], [0.08, 0, 0]],
      [rBox, [-0.55, 0.88, 1]],
    ]),
  ];
  const pHull = loft(
    '-4.2 .16 .72 .35 .05 .4 .4; -1.8 .88 .62 .25 -.05 .72 .55; 1.8 .88 .62 .25 -.05 .72 .55; 4.2 .14 .78 .38 .05 .35 .35'
  );
  const [pSeat, pCargo, pOar] = [box(1.15, 0.18, 4.4), box(0.9, 0.55, 1.2), cyl(0.06, 0.07, 4.2, 5)];
  const pirogueGeos = [
    mergeStaticGeometry([[pHull, [0, 0.12, 0]]]),
    mergeStaticGeometry([[pSeat, [0, 0.68, 0]]]),
    mergeStaticGeometry([[pCargo, [0, 0.92, 0.4]]]),
    mergeStaticGeometry([[pOar, [0.4, 1.5, -0.8], [0.22, 0, -0.32]]]),
  ];
  [log, bat, pole, rCan, rBox, pHull, pSeat, pCargo, pOar].forEach((x) => x.dispose());
  const all = [...raftGeos, ...pirogueGeos];
  const aoOpts = {
    radius: 3.0,
    strength: 1.45,
    hemiWeight: 0.38,
    groundY: 0,
    groundHeight: 1.2,
    groundStrength: 0.4,
  };
  cachedRiverRaftGeos = finalizeAoGeos(all, aoOpts, 128, 2, 's3_river_raft');
  return cachedRiverRaftGeos;
}

/** Makeshift Amazonian river watercraft (lashed wooden log raft or dugout pirogue). */
export function createRiverRaft(m, variant = 0) {
  const g = new THREE.Group();
  const isPirogue = variant % 2 === 1;
  const trunk = m.raftTrunkMat || m.jungleTrunkMat;
  const plank = m.raftPlankMat || m.woodPlankMat || m.jungleTrunkMat;
  const roof = m.raftThatchMat || m.thatchRoofMat || plank;
  const dark = m.raftDarkMat || m.cabinDarkMat;
  const geos = getRiverRaftBakedAoGeometries();
  const id = 's3_river_raft_ao';
  if (isPirogue) {
    addTagged(g, geos[3], plank, id);
    if (dark) addTagged(g, geos[4], dark, id);
    addTagged(g, geos[5], roof, id);
    addTagged(g, geos[6], trunk, id);
  } else {
    addTagged(g, geos[0], trunk, id);
    addTagged(g, geos[1], plank, id);
    addTagged(g, geos[2], roof, id);
  }
  addPart(g, createRadialCollarGeometry(1.3, 3.1, 16, 2), m.jungleWaterFoamMat, [0, 0.06, 0], RX_NEG, [1, 2.2, 1]);
  g.userData = { type: 'raft', isPirogue, height: isPirogue ? 2.8 : 2.7 };
  return freezeStaticMatrices(g);
}

let cachedJungleArchGeos = null;
export function getJungleArchBakedAoGeometries() {
  if (cachedJungleArchGeos) return cachedJungleArchGeos;
  const [px, dy] = [17.5, 14.5];
  const bush = perturbCanopy(ico(2.9, 1), 0.24, 0.85).scale(1.3, 0.65, 1.2);
  const [frond, vine, span, pier] = [
    buildFrond(),
    cyl(0.24, 0.12, 7.2, 5),
    loft(`-3.6 38 ${dy + 2.1} ${dy + 1} ${dy} .9 .92; 3.6 38 ${dy + 2.1} ${dy + 1} ${dy} .9 .92`),
    cyl(2.1, 3, dy + 1.2, 8),
  ];
  const deep = [
    ...sym2(bush, [12, dy + 2.4, 0]),
    [vine, [-px + 1.9, dy - 3.2, 0.4]],
    [vine, [px - 1.9, dy - 3, -0.4]],
    [vine, [-5.5, dy - 2.6, 0.5]],
    [vine, [6.5, dy - 2.8, -0.5]],
  ];
  appendPalmCrown(deep, [-15, dy + 2.6, 0], frond, 6, 0.65);
  appendPalmCrown(deep, [15, dy + 2.6, 0], frond, 6, 0.65);
  const archRock = mergeStaticGeometry([[span], ...sym2(pier, [px, dy * 0.5, 0])]);
  applyMetricBoxUvs(archRock, 6.5, 0.04);
  const geos = [
    archRock,
    mergeStaticGeometry(deep),
    mergeStaticGeometry([
      [bush, [-4.5, dy + 2.6, -0.5]],
      [bush, [5, dy + 2.6, 0.5]],
    ]),
    mergeStaticGeometry([[bush, [0, dy + 3.1, 0]]]),
  ];
  [bush, frond, vine, span, pier].forEach((x) => x.dispose());
  cachedJungleArchGeos = finalizeAoGeos(
    geos,
    { radius: 6.5, strength: 1.5, hemiWeight: 0.44, groundY: 0, groundHeight: 3.5, groundStrength: 0.46 },
    256,
    3,
    's3_jungle_arch'
  );
  return cachedJungleArchGeos;
}

/** Overgrown Guiana stone temple / mossy tepui arch crowned with palms and hanging lianas. */
export function createJungleArch(m) {
  const g = new THREE.Group();
  const lod0Root = addGroup(g);
  const [px, dy] = [17.5, 14.5];
  const [rockG, deepG, midG, sunG] = getJungleArchBakedAoGeometries();
  const id = 's3_jungle_arch';
  addTagged(lod0Root, rockG, m.jungleMossRockMat, id);
  addTagged(lod0Root, deepG, m.archCanopyDeepMat || m.jungleCanopyDeepMat, id);
  addTagged(lod0Root, midG, m.archCanopyMidMat || m.jungleCanopyMidMat, id);
  addTagged(lod0Root, sunG, m.archCanopySunMat || m.jungleCanopySunMat, id);
  addMerged(lod0Root, sym2(oct(0.48, 0), [px, dy + 3.2, 2.2]), m.hdrFlareMat);
  addMerged(
    lod0Root,
    sym2(createRadialCollarGeometry(2.65, 5.9, 16, 2), [px, 0.08, 0], RX_NEG),
    m.jungleWaterFoamMat
  );
  freezeStaticMatrices(lod0Root);
  freezeOne(lod0Root);
  g.userData = { type: 'junglearch', lod0Root, pierSpanX: px, deckY: dy, deckHalfZ: 3.6 };
  return g;
}
