import * as THREE from 'three';
import { BOSS_BEAM_SPEC } from '../core/worldSpecs.js';
import { BOSS_AUTO_HITBOXES } from '../physics/entityHitboxes.js';
import { FACTION_ENERGY, hdrColor } from '../graphics/palette.js';
import { applyHorizonDissolve } from '../graphics/surfaceFxShader.js';
import { bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData } from '../core/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import {
  buildLoftedHull as loft,
  buildSweptAirfoil as foil,
  freezeStaticMatrices,
  freezeOne,
  addPart,
  addGroup,
  mergeStaticGeometry,
  mkAdditiveMat,
  buildBossBeam,
  box,
  cyl,
  oct,
  tor,
  sph,
} from './loft.js';

const POD_COORDS = [
  [-9.5, 0],
  [9.5, 0],
  [0, 7.2],
  [0, -5.8],
];
const FIN_ANGLES = [0.25, 0.75, -0.25, -0.75];

let cachedCanyonGoliathGeos = null;
export function getCanyonGoliathBakedAoGeometries() {
  if (cachedCanyonGoliathGeos) return cachedCanyonGoliathGeos;

  const hullRaw = loft(
    '-6.5 2.2 2 0 -2 .72; -1.5 5.6 4.8 0 -4.8 .78; 5.5 4.6 4.2 0 -4.2 .74; 10.5 1.8 1.8 0 -1.8 .68'
  );
  const hullGeo = mergeStaticGeometry([[hullRaw]]);
  hullRaw.dispose();

  const bladeGeo = foil([2.8, 0, -1.2], 4.2, 0.48, [13.5, 0, 1.4], 1.6, 0.22);
  const ribGeo = box(9.8, 0.55, 0.9);
  const housingGeo = cyl(2.2, 2.7, 4.4, 8);
  const collarGeo = tor(2.35, 0.24, 8, 16);

  const beamH = box(10.1, 2.2, 3.4);
  const beamV = box(2.2, 18.5, 3.4);
  const darkParts = [
    [beamH, [-6.17, 0, 0]],
    [beamH, [6.17, 0, 0]],
    [beamV],
    ...POD_COORDS.map(([px, py]) => [collarGeo, [px, py, -1.96]]),
  ];

  const [cliffParts, mRot, mRib] = [[], new THREE.Matrix4(), new THREE.Matrix4()];
  for (const k of FIN_ANGLES) {
    const ang = Math.PI * k;
    cliffParts.push([bladeGeo, mRot.makeRotationZ(ang).clone()]);
    darkParts.push([
      ribGeo,
      mRib
        .makeRotationZ(ang)
        .setPosition(Math.cos(ang) * 8.15, Math.sin(ang) * 8.15, 0)
        .clone(),
    ]);
  }

  const darkGeo = mergeStaticGeometry(darkParts);
  const cliffGeo = mergeStaticGeometry(cliffParts);
  const mesaGeo = mergeStaticGeometry(
    POD_COORDS.map(([px, py]) => [housingGeo, [px, py, 0], [Math.PI / 2, 0, 0]])
  );
  const collarRingRaw = tor(3.1, 0.25, 8, 20);
  const yellowCollarGeo = mergeStaticGeometry([[collarRingRaw, [0, 0, -6.5]]]);

  [bladeGeo, ribGeo, housingGeo, collarGeo, beamH, beamV, collarRingRaw].forEach((g) => g.dispose());

  const geos = [hullGeo, darkGeo, cliffGeo, mesaGeo, yellowCollarGeo];
  unwrapAoAtlasGeometries(geos, getAoEntityUnwrapOpts('s2_boss_canyon_goliath'));
  for (const g of geos) tagAoEntityUserData(g, 's2_boss_canyon_goliath');

  cachedCanyonGoliathGeos = geos;
  return geos;
}

function createArmPod(domeMat, sh, x, y) {
  const g = addGroup(null, [x, y, 0]);
  const rotor = addGroup(g, [0, 0, -2.2]);
  addPart(rotor, sh.coreGeo, sh.coreMat);
  addPart(rotor, sh.ringGeo, sh.ringMat);
  addPart(rotor, sh.outerRingGeo, sh.outerRingMat, null, [Math.PI * 0.22, 0, 0]);
  freezeStaticMatrices(rotor);
  const dome = addPart(g, sh.domeGeo, domeMat, [0, 0, -2]);
  freezeStaticMatrices(g, [rotor, dome]);
  return { group: g, rotor, dome, alive: true, hp: 120, maxHp: 120 };
}

function createBarbetteTurret(m, sh, x, y) {
  const bGroup = addGroup(null, [x, y, -2.2]);
  freezeOne(addPart(bGroup, sh.turretBaseGeo, m.goliathDeckMat || m.darkDeckMat));
  const barrelPivot = addGroup(bGroup);
  addPart(barrelPivot, sh.barrelGeo, m.goliathYellowMat || m.yellowModuleMat, [0, 0.3, -1.2], [Math.PI / 2, 0, 0]);
  const muzzle = Object.assign(addPart(barrelPivot, sh.muzzleGeo, sh.muzzleMat, [0, 0.35, -0.4]), {
    visible: false,
  });
  freezeStaticMatrices(barrelPivot, [muzzle]);
  return { group: bGroup, barrelPivot, muzzle, alive: true, hp: 90, fireCooldown: 1.4, recoil: 0 };
}

/** Level 2 Aerial Fortress Boss "CANYON GOLIATH" hovering above the Red Canyon river. */
export function createCanyonGoliathBoss(m) {
  const armorMat = m.goliathArmorMat || m.canyonBridgeMat;
  const deckMat = m.goliathDeckMat || m.darkDeckMat;
  const yellowMat = m.goliathYellowMat || m.yellowModuleMat;

  const root = Object.assign(addGroup(null, [0, 0, -60]), { visible: false });
  const carrierHull = addGroup(root, [0, 9.8, 0]);
  const hullRig = freezeOne(addGroup(carrierHull, null, [0, Math.PI, 0]));

  const [hullGeo, darkGeo, cliffGeo, mesaGeo, yellowCollarGeo] = getCanyonGoliathBakedAoGeometries();

  tagAoEntityUserData(addPart(hullRig, hullGeo, armorMat), 's2_boss_canyon_goliath');
  tagAoEntityUserData(addPart(hullRig, darkGeo, deckMat), 's2_boss_canyon_goliath');
  tagAoEntityUserData(addPart(hullRig, cliffGeo, m.canyonCliffMat), 's2_boss_canyon_goliath');
  tagAoEntityUserData(addPart(hullRig, mesaGeo, m.canyonMesaMat), 's2_boss_canyon_goliath');

  const podCoords = POD_COORDS;
  const tipOrbGeo = sph(0.75, 10, 10);
  const tipOrbMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0.35, 3.8, 0.85),
    transparent: true,
    opacity: 0.9,
  });
  const finTips = [0.25, 0.75, -0.25, -0.75].map((k) => {
    const ang = Math.PI * k;
    return Object.assign(
      addPart(hullRig, tipOrbGeo, tipOrbMat, [Math.cos(ang) * 13.2, Math.sin(ang) * 13.2, -0.4]),
      { visible: false }
    );
  });

  const domeMat = applyHorizonDissolve(mkAdditiveMat([3.8, 0.45, 3.2], 0.44));
  const hB = (r, g, b) => applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b) }));
  const sh = {
    coreGeo: oct(1.5, 1),
    coreMat: hB(6.2, 2.2, 5.4),
    ringGeo: tor(2.35, 0.26, 8, 22),
    ringMat: hB(5, 0.6, 4.2),
    outerRingGeo: tor(3.15, 0.14, 8, 24),
    outerRingMat: applyHorizonDissolve(mkAdditiveMat([4.2, 0.4, 3.6], 0.78)),
    domeGeo: sph(2.85, 18, 14),
    turretBaseGeo: cyl(0.9, 1.15, 1.1, 8),
    barrelGeo: cyl(0.22, 0.28, 2.6, 6),
    muzzleGeo: sph(0.62, 10, 10),
    muzzleMat: mkAdditiveMat(hdrColor(FACTION_ENERGY.bossMuzzle), 0.85),
  };
  const shieldGens = podCoords.map(([px, py]) => {
    const p = createArmPod(domeMat, sh, px, py);
    hullRig.add(p.group);
    return p;
  });
  const barbettes = [
    [-5.2, 4.4],
    [5.2, 4.4],
    [-5.2, -4.4],
    [5.2, -4.4],
  ].map(([bx, by]) => {
    const b = createBarbetteTurret(m, sh, bx, by);
    hullRig.add(b.group);
    return b;
  });

  const bridgeCoreGroup = addGroup(hullRig, [0, 0, -6.2]);
  const shutterGeo = box(2.2, 3.6, 1.3);
  const [shutterL, shutterR] = [
    addPart(bridgeCoreGroup, shutterGeo, m.canyonCliffMat, [-1.15, 0, -1.75]),
    addPart(bridgeCoreGroup, shutterGeo, m.canyonCliffMat, [1.15, 0, -1.75]),
  ];
  const coreSphere = Object.assign(
    addPart(bridgeCoreGroup, oct(2.15, 1), new THREE.MeshBasicMaterial({ color: new THREE.Color(6.4, 1.6, 3.8) })),
    { visible: false }
  );
  freezeOne(addPart(coreSphere, sph(3.1, 16, 14), mkAdditiveMat([4.2, 0.6, 2.4], 0.45)));

  // yellowCollarGeo vertices are baked in hullRig space (z = -6.5) for BVH AO; offset +6.2 inside bridgeCoreGroup (z = -6.2) preserves local z = -0.3 & 0 ULP hitbox parity.
  const collarMesh = freezeOne(addPart(bridgeCoreGroup, yellowCollarGeo, yellowMat, [0, 0, 6.2]));
  tagAoEntityUserData(collarMesh, 's2_boss_canyon_goliath');

  const beamChargeOrb = Object.assign(
    addPart(bridgeCoreGroup, sph(1.4, 16, 14), mkAdditiveMat([0.45, 3.8, 0.9], 0.88), [0, 0, -0.6]),
    { visible: false }
  );

  const gb = BOSS_BEAM_SPEC.goliath;
  const { pivot: beamTelegraphPivot, beamGroup } = buildBossBeam(root, {
    telR: 0.16,
    telCol: [0.35, 3.2, 0.75],
    telOp: 0.45,
    len: BOSS_BEAM_SPEC.length,
    coreR: gb.coreRadius,
    coreSegs: 12,
    coreCol: [2.4, 4, 2.6],
    haloR: gb.haloRadius,
    haloSegs: 14,
    haloCol: [0.35, 3.6, 0.85],
    haloOp: 0.55,
  });
  freezeStaticMatrices(hullRig, [
    ...finTips,
    ...shieldGens.map((s) => s.group),
    ...barbettes.map((b) => b.group),
    bridgeCoreGroup,
  ]);
  bakeGroupVertexAO(hullRig, { radius: 4.8, strength: 1.5, minAo: 0.28, hemiWeight: 0.36 });

  return {
    isAerial: true,
    root,
    carrierHull,
    hullRig,
    shieldGens,
    barbettes,
    bridgeCoreGroup,
    shutterL,
    shutterR,
    coreSphere,
    finTips,
    beamChargeOrb,
    beamTelegraphPivot,
    beamGroup,
    beamState: 'IDLE',
    beamTimer: 3.2,
    beamHitCooldown: 0,
    beamOrigin: new THREE.Vector3(),
    beamTarget: new THREE.Vector3(),
    subPhase: 'A',
    coreHp: 280,
    coreMaxHp: 280,
    coreFireTimer: 0,
    sinkTimer: 0,
    autoHitboxes: BOSS_AUTO_HITBOXES.canyonGoliath,
  };
}
