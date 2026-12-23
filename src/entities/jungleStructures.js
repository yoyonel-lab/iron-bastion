// @ts-check
import * as THREE from 'three';
import { createFootprintCollarGeometry, createRadialCollarGeometry } from '../graphics/waterCollar.js';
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
import {
  RX_NEG,
  addTagged,
  finalizeAoGeos,
  perturbCanopy,
  bakeJungleAO,
  appendPalmCrown,
  buildFrond,
} from './jungleFlora.js';
import {
  buildArchingTube,
  buildLushCanopyBough,
  buildPalmCrownCluster,
  buildMangroveRootCage,
  buildHangingLianas,
  buildFloatingLilyGeos,
} from './jungleOrganic.js';

/**
 * @typedef {import('./loft.js').Vec3Tuple} Vec3Tuple
 * @typedef {import('./loft.js').StaticPartEntry} StaticPartEntry
 * @typedef {import('./jungleFlora.js').JungleFloraMaterials & {
 *   carbetEarthMat?: THREE.Material,
 *   carbetGrassMat?: THREE.Material,
 *   carbetTrunkMat?: THREE.Material,
 *   woodPlankMat?: THREE.Material,
 *   thatchRoofMat?: THREE.Material,
 *   cabinDarkMat?: THREE.Material,
 *   cabinLanternMat?: THREE.Material,
 *   raftTrunkMat?: THREE.Material,
 *   raftPlankMat?: THREE.Material,
 *   raftThatchMat?: THREE.Material,
 *   raftDarkMat?: THREE.Material,
 *   jungleMossRockMat: THREE.Material,
 *   archCanopyDeepMat?: THREE.Material,
 *   archCanopyMidMat?: THREE.Material,
 *   archCanopySunMat?: THREE.Material,
 *   hdrFlareMat: THREE.Material
 * }} JungleStructureMaterials
 * @typedef {[number, number, number, Vec3Tuple?]} SymZRow
 */

const ARCH_PIER_X = 17.5;
const ARCH_DECK_Y = 14.5;

/**
 * Mirrors `[x, y, z, rot]` part entries across the local Z=0 plane.
 * @param {THREE.BufferGeometry} geo
 * @param {SymZRow[]} rows
 * @returns {StaticPartEntry[]}
 */
const symZ = (geo, rows) =>
  rows.flatMap(([x, y, z, rot]) => [
    [geo, [x, y, -z], rot],
    [geo, [x, y, z], rot],
  ]);

/**
 * Builds the pitched corrugated iron roof + porch overhang geometry (m).
 * @returns {THREE.BufferGeometry}
 */
function buildCarbetCorrugatedRoof() {
  const sheet = box(1.5, 0.12, 6.6);
  const porchSheet = box(1.42, 0.11, 5.2);
  const ridge = cyl(0.14, 0.14, 6.8, 5);
  /** @type {StaticPartEntry[]} */
  const parts = [];
  for (let i = 0; i < 3; i++) {
    const step = i * 1.1;
    const h = i * 0.025;
    parts.push([sheet, [-2.96 + step * 0.86, 4.35 + step * 0.54 + h, 0], [0, 0, 0.56]]);
    parts.push([sheet, [1.74 - step * 0.86, 4.35 + step * 0.54 + h, 0], [0, 0, -0.56]]);
  }
  parts.push(
    [porchSheet, [2.1, 4.02, 0], [0, 0, -0.34]],
    [porchSheet, [3.22, 3.62, 0], [0, 0, -0.34]],
    [ridge, [-0.58, 5.85, 0], [Math.PI / 2, 0, 0]]
  );
  const thatchG = applyMetricBoxUvs(mergeStaticGeometry(parts), 1.9);
  [sheet, porchSheet, ridge].forEach((g) => g.dispose());
  return thatchG;
}

/** @type {THREE.BufferGeometry[] | null} */
let cachedRiversideCarbetGeos = null;
/**
 * Builds and caches AO-baked geometries `[earthG, grassG, trunkG, plankG, thatchG, darkG]` for the riverside carbet (`s3_riverside_carbet_ao`).
 * @returns {THREE.BufferGeometry[]}
 */
export function getRiversideCarbetBakedAoGeometries() {
  if (cachedRiversideCarbetGeos) return cachedRiversideCarbetGeos;
  const earthRaw = perturbCanopy(cyl(4.6, 6.2, 1.4, 8, 1), 0.15, 0.7);
  const earthG = applyMetricBoxUvs(mergeStaticGeometry([[earthRaw, [-1.4, 0.55, 0]]]), 3.2);
  earthRaw.dispose();

  const grassRaw = perturbCanopy(cyl(4.2, 5.2, 0.7, 8, 1), 0.16, 0.8);
  const fernSpray = buildPalmCrownCluster(1.35, 4, 4, 2);
  const grassG = mergeStaticGeometry([
    [grassRaw, [-1.4, 1.15, 0]],
    [fernSpray, [-4.35, 1.12, 2.55]],
  ]);
  [grassRaw, fernSpray].forEach((x) => x.dispose());

  const [stilt, post, porchPost, brace, bollard] = [
    cyl(0.16, 0.22, 3.4, 5),
    cyl(0.13, 0.16, 2.45, 5),
    cyl(0.12, 0.15, 1.72, 5),
    cyl(0.075, 0.075, 2.9, 4),
    cyl(0.15, 0.17, 0.75, 5),
  ];
  const roots = buildMangroveRootCage(
    [
      [
        [-2.5, 1.35, -2.5],
        [-3.4, 0.7, -3.1],
        [-4.2, -0.35, -3.6],
      ],
      [
        [0.7, 1.25, 2.5],
        [1.1, 0.6, 3.2],
        [1.4, -0.35, 3.7],
      ],
      [
        [-3.4, 1.3, 2.0],
        [-4.1, 0.6, 2.4],
        [-4.7, -0.35, 2.8],
      ],
    ],
    0.2,
    0.08,
    4
  );
  const trunkG = applyMetricBoxUvs(
    mergeStaticGeometry([
      ...symZ(stilt, [
        [-2.4, 1.1, 2.2],
        [1.3, 1.1, 2.2],
        [4.6, 0.9, 1.6],
      ]),
      ...symZ(post, [
        [-2.4, 3.18, 2.2],
        [1.3, 3.18, 2.2],
      ]),
      ...symZ(porchPost, [[3.1, 2.68, 1.6]]),
      ...symZ(brace, [
        [-0.55, 1.15, 2.15, [0, 0, 0.95]],
        [-0.55, 1.15, 2.15, [0, 0, -0.95]],
      ]),
      ...symZ(bollard, [[4.9, 2.15, 1.6]]),
      [roots],
    ]),
    2.4
  );
  [stilt, post, porchPost, brace, bollard, roots].forEach((x) => x.dispose());

  const [bDeck, bDock, bWall, bRail, bSide, bCrate, bCrateSm] = [
    box(5, 0.3, 5.8),
    box(4, 0.24, 3.8),
    box(3.6, 2.35, 4.4),
    box(0.14, 0.14, 5.2),
    box(3.8, 0.14, 0.14),
    box(0.85, 0.72, 0.85),
    box(0.58, 0.52, 0.58),
  ];
  const [rafter, ridgeBeam, shutter, gableShutter] = [
    box(3.3, 0.14, 0.14),
    box(0.18, 0.22, 6.4),
    box(0.1, 0.88, 0.95),
    box(0.95, 0.88, 0.1),
  ];
  const plankG = applyMetricBoxUvs(
    mergeStaticGeometry([
      [bDeck, [-0.5, 2.05, 0]],
      [bDock, [3.3, 1.72, 0]],
      [bWall, [-0.7, 3.3, 0]],
      [bRail, [1.8, 2.95, 0]],
      ...symZ(bSide, [[3.2, 2.45, 1.75]]),
      [bCrate, [3.2, 2.05, -1.2]],
      [bCrateSm, [3.25, 2.66, -1.16], [0, 0.35, 0]],
      ...symZ(rafter, [
        [-1.95, 4.82, 2.8, [0, 0, 0.56]],
        [0.8, 4.82, 2.8, [0, 0, -0.56]],
      ]),
      [ridgeBeam, [-0.58, 5.7, 0]],
      [shutter, [1.3, 3.74, -1.05], [0, 0, -0.58]],
      [gableShutter, [-0.6, 3.74, 2.44], [-0.58, 0, 0]],
    ]),
    2.1
  );
  [bDeck, bDock, bWall, bRail, bSide, bCrate, bCrateSm, rafter, ridgeBeam, shutter, gableShutter].forEach((x) =>
    x.dispose()
  );

  const thatchG = buildCarbetCorrugatedRoof();
  const [bDoor, win] = [box(0.18, 1.85, 1.2), box(0.18, 0.95, 1)];
  const darkG = mergeStaticGeometry([
    [bDoor, [1.18, 3.05, 0.85]],
    [win, [1.18, 3.4, -1.05]],
    [win, [-0.6, 3.35, 2.25], [0, Math.PI / 2, 0]],
  ]);
  [bDoor, win].forEach((x) => x.dispose());

  cachedRiversideCarbetGeos = finalizeAoGeos(
    [earthG, grassG, trunkG, plankG, thatchG, darkG],
    { radius: 4.0, strength: 1.5, hemiWeight: 0.42, groundY: 0, groundHeight: 2.2, groundStrength: 0.44 },
    256,
    3,
    's3_riverside_carbet_ao'
  );
  return cachedRiversideCarbetGeos;
}

/**
 * Creates a Guiana/Amazonia wooden stilt hut (carbet / payote) with corrugated iron roof, waterfront timber dock, and foam collars.
 * @param {JungleStructureMaterials} m
 * @param {number} [variant=0] Even/odd flips lantern Z offset.
 * @returns {THREE.Group}
 */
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
  const moundCollar = createFootprintCollarGeometry(earthG, {
    waterY: 0.08,
    innerInset: 0.25,
    outerBand: 1.8,
    radialSegs: 20,
    ringSegs: 2,
    fallbackR: 4.5,
  });
  addM(
    g,
    m.jungleWaterFoamMat,
    [moundCollar, [0, 0.08, 0], RX_NEG],
    [ring, [4.6, 0.08, -1.6], RX_NEG],
    [ring, [4.6, 0.08, 1.6], RX_NEG]
  );
  g.userData = { type: 'carbet', height: 6.0 };
  return freezeStaticMatrices(g);
}

/**
 * Builds the Kapok trunk, buttress roots, timber platform, ladder, and pitched roof geometries for the treehouse.
 * @param {JungleStructureMaterials} m
 * @returns {{ trunkGeo: THREE.BufferGeometry, plankGeo: THREE.BufferGeometry, roofGeo: THREE.BufferGeometry, trunkM: THREE.Material, plankM: THREE.Material }}
 */
function buildTreehouseTimberParts(m) {
  const trunk = buildArchingTube(
    [
      [0.0, -1.0, 0.0],
      [-0.2, 5.5, 0.15],
      [0.15, 10.8, -0.1],
      [0.35, 15.2, -0.25],
    ],
    1.62,
    0.66,
    7
  );
  const roots = buildMangroveRootCage(
    [
      [
        [-0.3, 2.9, 0.1],
        [-1.8, 1.8, 1.2],
        [-3.2, -0.8, 2.1],
      ],
      [
        [0.3, 2.7, -0.1],
        [1.9, 1.7, -1.3],
        [3.4, -0.8, -2.2],
      ],
      [
        [-0.2, 2.8, -0.3],
        [-1.5, 1.7, -1.8],
        [-2.7, -0.8, -2.9],
      ],
      [
        [0.2, 2.5, 0.3],
        [1.6, 1.5, 1.7],
        [2.9, -0.8, 2.8],
      ],
      [
        [0.0, 2.3, 0.5],
        [0.1, 1.3, 2.4],
        [0.2, -0.8, 3.6],
      ],
    ],
    0.34,
    0.12,
    4
  );
  const boughL = buildArchingTube(
    [
      [0.2, 11.4, -0.15],
      [-1.8, 12.9, 0.8],
      [-3.8, 13.8, 1.5],
    ],
    0.42,
    0.16,
    4
  );
  const boughR = buildArchingTube(
    [
      [0.25, 12.0, -0.15],
      [2.1, 13.4, -1.1],
      [4.0, 14.2, -1.9],
    ],
    0.38,
    0.15,
    4
  );
  const struts = /** @type {Vec3Tuple[]} */ ([
    [-2.0, 7.55, -1.7],
    [2.1, 7.55, -1.7],
    [-2.0, 7.55, 1.7],
    [2.1, 7.55, 1.7],
  ]).map((dst) =>
    buildArchingTube([[0.15 + Math.sign(dst[0]) * 0.28, 5.0, -0.1 + Math.sign(dst[2]) * 0.28], dst], 0.14, 0.12, 4)
  );
  const trunkGeo = applyMetricBoxUvs(
    mergeStaticGeometry([
      [trunk],
      [roots],
      [boughL],
      [boughR],
      ...struts.map((s) => /** @type {StaticPartEntry} */ ([s])),
    ]),
    2.8
  );
  [trunk, roots, boughL, boughR, ...struts].forEach((x) => x.dispose());

  const [deck, walls, railBar, railPost, ladSide, ladRung] = [
    box(5.2, 0.28, 4.8),
    box(3.2, 2.3, 3.2),
    box(5.2, 0.12, 0.12),
    cyl(0.08, 0.08, 1.0, 5),
    cyl(0.055, 0.055, 6.4, 4),
    cyl(0.04, 0.04, 0.72, 4),
  ];
  /** @type {StaticPartEntry[]} */
  const plankParts = [
    [deck, [0.1, 7.6, 0]],
    [walls, [-0.3, 8.85, 0]],
    [railBar, [0.1, 8.55, 2.32]],
    [railBar, [0.1, 8.55, -2.32]],
    [railBar, [2.64, 8.55, 0], [0, Math.PI / 2, 0]],
    [railPost, [2.62, 8.1, 2.3]],
    [railPost, [2.62, 8.1, -2.3]],
    [railPost, [-2.42, 8.1, 2.3]],
    [railPost, [-2.42, 8.1, -2.3]],
    [ladSide, [2.65, 4.4, -0.35]],
    [ladSide, [2.65, 4.4, 0.35]],
  ];
  for (let r = 0; r < 8; r++) plankParts.push([ladRung, [2.65, 1.8 + r * 0.75, 0], [Math.PI / 2, 0, 0]]);
  const plankGeo = applyMetricBoxUvs(mergeStaticGeometry(plankParts), 2.1);
  [deck, walls, railBar, railPost, ladSide, ladRung].forEach((x) => x.dispose());

  const sheet = box(2.1, 0.12, 4.2);
  const roofGeo = applyMetricBoxUvs(
    mergeStaticGeometry([
      [sheet, [-1.15, 10.55, 0], [0, 0, 0.44]],
      [sheet, [0.65, 10.55, 0], [0, 0, -0.44]],
    ]),
    1.85
  );
  sheet.dispose();
  return { trunkGeo, plankGeo, roofGeo, trunkM: m.jungleTrunkMat, plankM: m.woodPlankMat || m.jungleTrunkMat };
}

/**
 * Creates a perched corrugated-iron and weathered wood treehouse in a giant buttressed Kapok tree (pure visual decor, 0 hitbox).
 * @param {JungleStructureMaterials} m
 * @returns {THREE.Group}
 */
export function createJungleTreehouse(m) {
  const g = new THREE.Group();
  const { trunkGeo, plankGeo, roofGeo, trunkM, plankM } = buildTreehouseTimberParts(m);
  addPart(g, trunkGeo, trunkM);
  addPart(g, plankGeo, plankM);
  addPart(g, roofGeo, m.thatchRoofMat || m.jungleCanopySunMat);
  if (m.cabinDarkMat) {
    addM(
      g,
      m.cabinDarkMat,
      [box(0.14, 1.55, 0.95), [1.28, 8.65, 0.15]],
      [box(0.85, 0.78, 0.14), [-0.3, 9.0, 1.6]]
    );
  }
  if (m.cabinLanternMat) addPart(g, box(0.28, 0.38, 0.28), m.cabinLanternMat, [1.85, 9.2, -0.75]);

  const boughDeep = buildLushCanopyBough(6.8, 3.0, 3, { detail: 1, fronds: 6, frondSegs: 2 });
  const bushBase = buildLushCanopyBough(4.8, 2.4, 19, { detail: 0, fronds: 5, frondSegs: 2 });
  const lianas = buildHangingLianas([
    { x: -3.2, y: 12.0, z: 1.3, len: 3.4, swayX: -0.3, swayZ: 0.25 },
    { x: 3.4, y: 14.0, z: -1.6, len: 4.6, swayX: 0.35, swayZ: -0.2 },
    { x: 0.5, y: 12.6, z: 2.1, len: 4.2, swayX: 0.2, swayZ: 0.3 },
  ]);
  addM(g, m.jungleCanopyDeepMat, [boughDeep, [-2.4, 13.5, 1.1]], [bushBase, [-2.6, 2.2, 2.2]], [lianas]);
  const boughMid = buildLushCanopyBough(7.2, 2.9, 7, { detail: 1, fronds: 6, frondSegs: 2 });
  const palmCrown = buildPalmCrownCluster(3.1, 5, 6);
  addM(g, m.jungleCanopyMidMat, [boughMid, [1.8, 14.4, -1.0]], [palmCrown, [-3.4, 14.1, 1.2]]);
  const boughSun = buildLushCanopyBough(6.4, 2.5, 12, { detail: 1, fronds: 6, frondSegs: 2 });
  addPart(g, boughSun, m.jungleCanopySunMat, [0.2, 15.8, -0.2]);
  [boughDeep, bushBase, lianas, boughMid, palmCrown, boughSun].forEach((x) => x.dispose());

  g.userData = { type: 'junglebank', height: 17.5 };
  freezeStaticMatrices(g);
  bakeJungleAO(g, 6.0, 1.45, 0.46, 3.2, 0.42);
  return g;
}

/**
 * Creates an instanced floating Victoria amazonica water lily patch with lotus blossoms (pure visual decor, 0 hitbox).
 * @param {JungleStructureMaterials} m
 * @param {number} [variant=0]
 * @returns {THREE.Group}
 */
export function createFloatingLilyPatch(m, variant = 0) {
  const g = new THREE.Group();
  const { padGeo, blossomGeo } = buildFloatingLilyGeos(variant);
  addPart(g, padGeo, m.jungleGrassMat || m.jungleCanopyMidMat);
  if (m.tropicalFlowerMat) addPart(g, blossomGeo, m.tropicalFlowerMat);
  g.userData = { type: 'lilies' };
  freezeStaticMatrices(g);
  bakeJungleAO(g, 2.2, 1.1, 0.55, 0.6, 0.3);
  return g;
}

/** @type {THREE.BufferGeometry[] | null} */
let cachedRiverRaftGeos = null;
/**
 * Builds and caches AO-baked geometries `[raftTrunk, raftPlank, raftRoof, pirogueHull, pirogueDark, pirogueCargo, pirogueOar]` (`s3_river_raft`).
 * @returns {THREE.BufferGeometry[]}
 */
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

/**
 * Creates a makeshift Amazonian river watercraft (even `variant`: lashed wooden log raft; odd `variant`: dugout pirogue) with water foam collar.
 * @param {JungleStructureMaterials} m
 * @param {number} [variant=0]
 * @returns {THREE.Group}
 */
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

/** @type {THREE.BufferGeometry[] | null} */
let cachedJungleArchGeos = null;
/**
 * Builds and caches AO-baked geometries `[rockG, deepG, midG, sunG]` for the overgrown jungle stone arch (`s3_jungle_arch`).
 * @returns {THREE.BufferGeometry[]}
 */
export function getJungleArchBakedAoGeometries() {
  if (cachedJungleArchGeos) return cachedJungleArchGeos;
  const [px, dy] = [ARCH_PIER_X, ARCH_DECK_Y];
  const bush = perturbCanopy(ico(2.9, 1), 0.24, 0.85).scale(1.3, 0.65, 1.2);
  const [frond, vine, span, pier] = [
    buildFrond(),
    cyl(0.24, 0.12, 7.2, 5),
    loft(`-3.6 38 ${dy + 2.1} ${dy + 1} ${dy} .9 .92; 3.6 38 ${dy + 2.1} ${dy + 1} ${dy} .9 .92`),
    cyl(2.1, 3, dy + 1.2, 8),
  ];
  /** @type {StaticPartEntry[]} */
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

/**
 * Creates an overgrown Guiana stone temple / mossy tepui arch crowned with palms and hanging lianas (`lod0Root` in `userData`).
 * @param {JungleStructureMaterials} m
 * @returns {THREE.Group}
 */
export function createJungleArch(m) {
  const g = new THREE.Group();
  const lod0Root = addGroup(g);
  const [px, dy] = [ARCH_PIER_X, ARCH_DECK_Y];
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
