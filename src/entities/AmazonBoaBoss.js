// @ts-check
import * as THREE from 'three';
import { BOSS_BEAM_SPEC } from '../core/worldSpecs.js';
import { BOSS_AUTO_HITBOXES } from '../physics/entityHitboxes.js';
import { FACTION_ENERGY, hdrColor } from '../graphics/palette.js';
import { applyHorizonDissolve } from '../graphics/surfaceFxShader.js';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData } from '../core/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import { stepBoaKinematics } from '../physics/boaKinematics.js';
import {
  buildLoftedHull as loft,
  symFoil,
  freezeStaticMatrices,
  freezeOne,
  addPart,
  addGroup,
  addMerged,
  addM,
  mergeStaticGeometry,
  sym2,
  mkAdditiveMat,
  buildBossBeam,
  box,
  cyl,
  oct,
  tor,
  sph,
  cone,
} from './loft.js';

/** Re-exported deterministic boa spline kinematics helper from `amazonBoaKinematics.js`. */
export { stepBoaKinematics };

/**
 * @typedef {{ geometry: THREE.BufferGeometry, matrix?: THREE.Matrix4 }} BoaAoGeoEntry
 * @typedef {{
 *   boaArmorMat: THREE.Material,
 *   boaSaddleMat: THREE.Material,
 *   boaBellyMat: THREE.Material
 * }} AmazonBoaMaterials
 */

const AMAZON_BOA_AO_ATLAS_ID = 's3_boss_amazon_boa_ao'; // s3_boss_amazon_boa
const BOA_INIT_Z = -60;
const BOA_SPINE_SEG_COUNT = 16;
const BOA_SHIELD_GEN_MAX_HP = 105;
const BOA_BARBETTE_MAX_HP = 95;
const BOA_CORE_MAX_HP = 320;

/** @type {BoaAoGeoEntry[] | null} */
let cachedAmazonBoaGeos = null;

/**
 * Returns process-cached vertex-AO-baked & UV2-unwrapped geometry entries (5 head + 3 spine segment parts)
 * for `s3_boss_amazon_boa`.
 * @returns {BoaAoGeoEntry[]}
 */
export function getAmazonBoaBakedAoGeometries() {
  if (cachedAmazonBoaGeos) return cachedAmazonBoaGeos;
  const skullRaw = loft('-2.4 2.1 1.85 .15 -1.5 .68; .4 3.1 2.35 .25 -1.8 .72');
  const upperJawRaw = loft('0 3.25 2.15 .2 -.25 .7; 3.6 2.75 1.65 .15 -.25 .64; 6.4 1.35 .92 .1 -.18 .56');
  const [hornL, hornR] = symFoil(1.4, 1.75, 0.6, 1.6, 0.26, 3.8, 3.15, -2.4, 0.45, 0.1);
  const crestBox = box(1.5, 0.36, 4.6);
  const lowerJawRaw = loft('0 2.7 .2 -.35 -1.15 _ .65; 3.4 2.2 .15 -.3 -.95 _ .62; 6 1.05 .1 -.2 -.55 _ .56');
  const coreCollarRaw = tor(2.2, 0.22, 8, 18);
  const segBodyRaw = loft(
    '-2.05 2.1 1.88 .05 -1.68 .65 .72; 0 2.45 2.2 .1 -1.88 .68 .76; 2.05 2.1 1.88 .05 -1.68 .65 .72'
  );
  const segSaddleRaw = loft('-1.35 1.35 2.48 1.92 1.5 .52; 0 1.88 2.65 2.02 1.6 .56; 1.35 1.35 2.48 1.92 1.5 .52');
  const segBellyRaw = loft('-1.5 1.55 -1.25 -1.55 -1.98 _ .74; 1.5 1.55 -1.25 -1.55 -1.98 _ .74');

  const skullGeo = mergeStaticGeometry([[skullRaw]]);
  const upperJawGeo = mergeStaticGeometry([[upperJawRaw]]);
  const upperSaddleGeo = mergeStaticGeometry([[hornL], [hornR], [crestBox, [0, 1.85, 2.4]]]);
  const lowerJawGeo = mergeStaticGeometry([[lowerJawRaw]]);
  const coreCollarGeo = mergeStaticGeometry([[coreCollarRaw]]);
  const segBodyGeo = mergeStaticGeometry([[segBodyRaw]]);
  const segSaddleGeo = mergeStaticGeometry([[segSaddleRaw]]);
  const segBellyGeo = mergeStaticGeometry([[segBellyRaw]]);
  [
    skullRaw,
    upperJawRaw,
    hornL,
    hornR,
    crestBox,
    lowerJawRaw,
    coreCollarRaw,
    segBodyRaw,
    segSaddleRaw,
    segBellyRaw,
  ].forEach((x) => x.dispose());

  const mUpper = new THREE.Matrix4().makeTranslation(0, 0.35, -0.2);
  const mLower = new THREE.Matrix4().makeTranslation(0, -0.55, 0);
  const mCollar = new THREE.Matrix4().makeTranslation(0, -0.1, 3.4);
  /** @type {BoaAoGeoEntry[]} */
  const entries = [
    { geometry: skullGeo },
    { geometry: upperJawGeo, matrix: mUpper },
    { geometry: upperSaddleGeo, matrix: mUpper },
    { geometry: lowerJawGeo, matrix: mLower },
    { geometry: coreCollarGeo, matrix: mCollar },
    { geometry: segBodyGeo },
    { geometry: segSaddleGeo },
    { geometry: segBellyGeo },
  ];
  bakeAssemblyVertexAO(entries.slice(0, 5), { radius: 3.6, strength: 1.5, minAo: 0.28, hemiWeight: 0.38 });
  bakeAssemblyVertexAO(entries.slice(5, 8), { radius: 3.2, strength: 1.5, hemiWeight: 0.44 });
  unwrapAoAtlasGeometries(entries, getAoEntityUnwrapOpts('s3_boss_amazon_boa'));
  for (const e of entries) tagAoEntityUserData(e.geometry, 's3_boss_amazon_boa');
  cachedAmazonBoaGeos = entries;
  return entries;
}

function createBoaSpineCoilPod(domeMat, sh, yOffset) {
  const g = addGroup(null, [0, yOffset, 0]);
  const rotor = addGroup(g);
  addPart(rotor, sh.coreGeo, sh.coreMat);
  addPart(rotor, sh.ringGeo, sh.ringMat, undefined, [Math.PI / 2, 0, 0]);
  addPart(rotor, sh.outerRingGeo, sh.outerRingMat, undefined, [Math.PI * 0.28, 0, 0]);
  freezeStaticMatrices(rotor);
  const dome = addPart(g, sh.domeGeo, domeMat);
  freezeStaticMatrices(g, [rotor, dome]);
  return { group: g, rotor, dome, alive: true, hp: BOA_SHIELD_GEN_MAX_HP, maxHp: BOA_SHIELD_GEN_MAX_HP };
}

function createBoaBarbette(m, sh, side, yOffset) {
  const bGroup = addGroup(null, [side, yOffset, 0]);
  freezeOne(addPart(bGroup, sh.turretBaseGeo, m.boaBellyMat));
  const barrelPivot = addGroup(bGroup);
  addPart(barrelPivot, sh.barrelGeo, m.boaSaddleMat, [0, 0.25, 1], [Math.PI / 2, 0, 0]);
  const muzzle = Object.assign(addPart(barrelPivot, sh.muzzleGeo, sh.muzzleMat, [0, 0.28, 1.7]), {
    visible: false,
  });
  freezeStaticMatrices(barrelPivot, [muzzle]);
  return {
    group: bGroup,
    barrelPivot,
    muzzle,
    alive: true,
    hp: BOA_BARBETTE_MAX_HP,
    fireCooldown: 1.4,
    recoil: 0,
  };
}

function buildBoaHead(m, sh, boaGeos) {
  const headGroup = new THREE.Group();
  tagAoEntityUserData(addPart(headGroup, boaGeos[0].geometry, m.boaArmorMat), 's3_boss_amazon_boa');
  const upperJaw = addGroup(headGroup, [0, 0.35, -0.2]);
  tagAoEntityUserData(addPart(upperJaw, boaGeos[1].geometry, m.boaArmorMat), 's3_boss_amazon_boa');
  tagAoEntityUserData(addPart(upperJaw, boaGeos[2].geometry, m.boaSaddleMat), 's3_boss_amazon_boa');
  const [eyeGeo, pitGeo] = [oct(0.52, 0), box(0.18, 0.24, 0.42)];
  addM(
    upperJaw,
    sh.eyeMat,
    [eyeGeo, [-2.25, 1.05, 2.6], [0, 0, 0.25]],
    [eyeGeo, [2.25, 1.05, 2.6], [0, 0, -0.25]]
  );
  addMerged(
    upperJaw,
    [0, 1, 2, 3].flatMap((p) => sym2(pitGeo, [2.45 - p * 0.34, 0.12, 3.2 + p * 0.72])),
    sh.conduitMat
  );
  addMerged(upperJaw, sym2(cone(0.24, 1.65, 6), [0.88, -0.88, 5.25], [Math.PI + 0.14, 0, 0]), sh.fangMat);
  const eyes = [-1, 1].map((s) => {
    const socket = addGroup(upperJaw, [s * 2.25, 1.05, 2.9]);
    return { socket, orb: Object.assign(addPart(socket, sh.eyeChargeGeo, sh.eyeChargeMat), { visible: false }) };
  });
  freezeStaticMatrices(
    upperJaw,
    eyes.map((e) => e.socket)
  );

  const lowerJaw = addGroup(headGroup, [0, -0.55, 0]);
  tagAoEntityUserData(addPart(lowerJaw, boaGeos[3].geometry, m.boaBellyMat), 's3_boss_amazon_boa');
  addMerged(lowerJaw, sym2(cone(0.18, 1.05, 6), [0.72, 0.52, 5.1], [-0.14, 0, 0]), sh.fangMat);
  freezeStaticMatrices(lowerJaw);
  return {
    headGroup,
    upperJaw,
    lowerJaw,
    eyeSockets: eyes.map((e) => e.socket),
    eyeChargeOrbs: eyes.map((e) => e.orb),
  };
}

function buildBoaShared(boaGeos) {
  const [turretBaseGeo, barrelGeo] = [cyl(0.85, 1.05, 1, 8), cyl(0.2, 0.26, 2.4, 6)];
  bakeAssemblyVertexAO([turretBaseGeo, barrelGeo], { radius: 2, strength: 1.35, hemiWeight: 0.35 });
  const hB = (r, g, b) => applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b) }));
  return {
    segBodyGeo: boaGeos[5].geometry,
    segSaddleGeo: boaGeos[6].geometry,
    segBellyGeo: boaGeos[7].geometry,
    turretBaseGeo,
    barrelGeo,
    segConduitGeo: tor(1.95, 0.14, 6, 14),
    conduitMat: hB(3.2, 1.85, 0.35),
    eyeMat: hB(5.2, 0.45, 0.25),
    fangMat: hB(2.4, 4.2, 1.2),
    eyeChargeGeo: sph(0.95, 12, 10),
    eyeChargeMat: mkAdditiveMat([5.8, 1.1, 0.35], 0.92),
    coreGeo: oct(1.3, 1),
    coreMat: hB(1.4, 5.4, 2.2),
    ringGeo: tor(2.05, 0.22, 8, 20),
    ringMat: hB(0.5, 4.2, 1.6),
    outerRingGeo: tor(2.75, 0.13, 8, 22),
    outerRingMat: applyHorizonDissolve(mkAdditiveMat([3.6, 2.4, 0.4], 0.8)),
    domeGeo: sph(2.55, 16, 12),
    muzzleGeo: sph(0.55, 8, 8),
    muzzleMat: mkAdditiveMat(hdrColor(FACTION_ENERGY.bossMuzzle), 0.85),
    finTipGeo: cone(0.58, 1.7, 5),
    finTipMat: new THREE.MeshBasicMaterial({
      color: new THREE.Color(4.8, 1.2, 0.3),
      transparent: true,
      opacity: 0.9,
    }),
  };
}

/**
 * Builds the Level 3 Boss: Giant Articulated Mechanical Amazonian Boa Constrictor (`"MECHA-BOA"`),
 * with articulated skull/jaws, 16-segment `InstancedMesh` spine, 4 spine coil pods, 4 barbettes, and dual eye beams.
 * @param {AmazonBoaMaterials} mats
 */
export function createAmazonBoaBoss(mats) {
  const root = Object.assign(addGroup(null, [0, 0, BOA_INIT_Z]), { visible: false });
  const boaGeos = getAmazonBoaBakedAoGeometries();
  const [carrierHull, sh] = [addGroup(root), buildBoaShared(boaGeos)];
  const head = buildBoaHead(mats, sh, boaGeos);
  carrierHull.add(head.headGroup);

  const bridgeCoreGroup = addGroup(head.headGroup, [0, -0.1, 3.2]);
  const shutterGeo = box(1.75, 2.35, 1.15);
  const [shutterL, shutterR] = [
    addPart(bridgeCoreGroup, shutterGeo, mats.boaArmorMat, [-1.15, 0, 0]),
    addPart(bridgeCoreGroup, shutterGeo, mats.boaArmorMat, [1.15, 0, 0]),
  ];
  const coreSphere = Object.assign(
    addPart(bridgeCoreGroup, oct(1.55, 1), new THREE.MeshBasicMaterial({ color: new THREE.Color(6.2, 1.4, 2.8) })),
    { visible: false }
  );
  freezeOne(addPart(coreSphere, sph(2.35, 14, 12), mkAdditiveMat([4, 0.55, 2.2], 0.48)));
  const collarMesh = freezeOne(addPart(bridgeCoreGroup, boaGeos[4].geometry, mats.boaSaddleMat, [0, 0, 0.2]));
  tagAoEntityUserData(collarMesh, 's3_boss_amazon_boa');

  const [domeMat, SEG_COUNT] = [applyHorizonDissolve(mkAdditiveMat([0.5, 3.8, 1.4], 0.42)), BOA_SPINE_SEG_COUNT];
  const spineSegments = Array.from({ length: SEG_COUNT }, (_, i) => ({
    group: addGroup(carrierHull),
    girth:
      i < 2
        ? 0.72 + i * 0.14
        : Math.max(0.24, 1.05 * Math.sin((1 - (i / (SEG_COUNT - 1)) * 0.88) * Math.PI * 0.62)),
  }));
  /** @type {Array<[THREE.BufferGeometry, THREE.Material, string | null]>} */
  const spineInstSpecs = [
    [sh.segBodyGeo, mats.boaArmorMat, AMAZON_BOA_AO_ATLAS_ID],
    [sh.segSaddleGeo, mats.boaSaddleMat, AMAZON_BOA_AO_ATLAS_ID],
    [sh.segBellyGeo, mats.boaBellyMat, AMAZON_BOA_AO_ATLAS_ID],
    [sh.segConduitGeo, sh.conduitMat, null],
  ];
  const spineInsts = spineInstSpecs.map(([geo, mat, atlasId]) => {
    const inst = Object.assign(new THREE.InstancedMesh(geo, mat, SEG_COUNT), { frustumCulled: false });
    if (atlasId) inst.userData.aoAtlasId = atlasId;
    carrierHull.add(inst);
    return inst;
  });
  const shieldGens = [2, 5, 8, 11].map((si) => {
    const s = spineSegments[si];
    const p = createBoaSpineCoilPod(domeMat, sh, Math.max(3.75, 2.55 * s.girth + 1.45));
    s.group.add(p.group);
    return p;
  });
  const barbSegs = [1, 4, 7, 10];
  const barbettes = barbSegs.map((si, idx) => {
    const s = spineSegments[si];
    const b = createBoaBarbette(mats, sh, (idx % 2 === 0 ? -1 : 1) * 2.45 * s.girth, 0.45 * s.girth);
    s.group.add(b.group);
    return b;
  });
  const finTips = barbSegs.map((si) =>
    Object.assign(
      addPart(spineSegments[si].group, sh.finTipGeo, sh.finTipMat, [0, 3.1 * spineSegments[si].girth, 0]),
      { visible: false }
    )
  );

  const bb = BOSS_BEAM_SPEC.boa;
  /** @type {Parameters<typeof buildBossBeam>[1]} */
  const bSpec = {
    telR: 0.12,
    telCol: [4.6, 0.65, 0.28],
    telOp: 0.52,
    len: BOSS_BEAM_SPEC.length,
    coreR: bb.coreRadius,
    coreSegs: 10,
    coreCol: [5.5, 2.2, 0.9],
    haloR: bb.haloRadius,
    haloSegs: 12,
    haloCol: [4.4, 0.55, 0.25],
    haloOp: 0.5,
    haloExtra: { side: THREE.DoubleSide },
  };
  const [left, right] = [buildBossBeam(root, bSpec), buildBossBeam(root, bSpec)];

  const boa = {
    root,
    carrierHull,
    ...head,
    beamChargeOrb: head.eyeChargeOrbs[0],
    spineSegments,
    spineInsts,
    shieldGens,
    barbettes,
    finTips,
    bridgeCoreGroup,
    shutterL,
    shutterR,
    coreSphere,
    beamTelegraphPivot: left.pivot,
    beamGroup: left.beamGroup,
    eyeTelegraphs: [left.pivot, right.pivot],
    eyeBeams: [left.beamGroup, right.beamGroup],
    subPhase: 'A',
    coreHp: BOA_CORE_MAX_HP,
    coreMaxHp: BOA_CORE_MAX_HP,
    sinkTimer: 0,
    coreFireTimer: 1.2,
    beamState: 'IDLE',
    beamTimer: 3.4,
    beamHitCooldown: 0,
    beamOrigin: new THREE.Vector3(),
    beamOrigins: [new THREE.Vector3(), new THREE.Vector3()],
    beamTarget: new THREE.Vector3(),
    atkState: 'STALK',
    atkTimer: 3.4,
    atkDur: 3.4,
    atkCycle: 0,
    strikeAimX: 0,
    strikeAimY: 7,
    bodyHitCooldown: 0,
    isAerial: true,
    isSerpentine: true,
    /** @type {import('../physics/entityHitboxes.js').BossAutoHitboxes | null} */
    autoHitboxes: null,
  };
  stepBoaKinematics(boa, 0, null, 0);
  boa.autoHitboxes = BOSS_AUTO_HITBOXES.amazonBoa;
  return boa;
}
