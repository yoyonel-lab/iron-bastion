import * as THREE from 'three';
import { BOSS_BEAM_SPEC } from '../core/worldSpecs.js';
import { BOSS_AUTO_HITBOXES } from '../physics/entityHitboxes.js';
import { FACTION_ENERGY, hdrColor } from '../graphics/palette.js';
import { applyHorizonDissolve } from '../graphics/materials.js';
import { bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { buildLoftedHull, buildSweptAirfoil, mergeStaticParts, freezeStaticMatrices } from './loft.js';

function createArmPod(domeMat, shared, x, y) {
  const g = new THREE.Group();
  g.position.set(x, y, 0);

  const rotor = new THREE.Group();
  rotor.position.z = -2.2;
  const core = new THREE.Mesh(shared.coreGeo, shared.coreMat);
  const ring = new THREE.Mesh(shared.ringGeo, shared.ringMat);
  const outerRing = new THREE.Mesh(shared.outerRingGeo, shared.outerRingMat);
  outerRing.rotation.x = Math.PI * 0.22;
  rotor.add(core, ring, outerRing);
  freezeStaticMatrices(rotor);
  g.add(rotor);

  const dome = new THREE.Mesh(shared.domeGeo, domeMat);
  dome.position.z = -2.0;
  g.add(dome);
  freezeStaticMatrices(g, [rotor, dome]);

  return { group: g, rotor, dome, alive: true, hp: 120, maxHp: 120 };
}

function createBarbetteTurret(mats, shared, x, y) {
  const { darkDeckMat, yellowModuleMat } = mats;
  const bGroup = new THREE.Group();
  bGroup.position.set(x, y, -2.2);
  const base = new THREE.Mesh(shared.turretBaseGeo, darkDeckMat);
  base.matrixAutoUpdate = false;
  base.updateMatrix();
  bGroup.add(base);

  const barrelPivot = new THREE.Group();
  const barrel = new THREE.Mesh(shared.barrelGeo, yellowModuleMat);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.3, -1.2);
  const muzzleBeacon = new THREE.Mesh(shared.muzzleGeo, shared.muzzleMat);
  muzzleBeacon.position.set(0, 0.35, -0.4);
  muzzleBeacon.visible = false;
  barrelPivot.add(barrel, muzzleBeacon);
  freezeStaticMatrices(barrelPivot, [muzzleBeacon]);
  bGroup.add(barrelPivot);
  return {
    group: bGroup,
    barrelPivot,
    muzzle: muzzleBeacon,
    alive: true,
    hp: 90,
    fireCooldown: 1.4,
    recoil: 0,
  };
}

/**
 * Level 2 Aerial Fortress Boss "CANYON GOLIATH" hovering above the Red Canyon river.
 * Cross-arm star-crusher silhouette with 4 radial thruster pods, 4 diagonal blades,
 * 4 rotating barbettes, and an armored central plasma core.
 */
export function createCanyonGoliathBoss(mats) {
  const { darkDeckMat, canyonCliffMat, canyonMesaMat, canyonBridgeMat, yellowModuleMat } = mats;
  const root = new THREE.Group();
  root.position.set(0, 0, -60);
  root.visible = false;

  const carrierHull = new THREE.Group();
  carrierHull.position.y = 9.8;
  root.add(carrierHull);

  // Authoring frame faces -Z; rotate 180deg around Y so front jaws, core, domes, and barbettes face player (+Z)
  const hullRig = new THREE.Group();
  hullRig.rotation.y = Math.PI;
  hullRig.matrixAutoUpdate = false;
  hullRig.updateMatrix();
  carrierHull.add(hullRig);

  // Central armored diamond/octagonal hull
  const coreHullGeo = buildLoftedHull([
    { z: -6.5, hw: 2.2, topY: 2.0, chineY: 0.0, botY: -2.0, deckFrac: 0.72 },
    { z: -1.5, hw: 5.6, topY: 4.8, chineY: 0.0, botY: -4.8, deckFrac: 0.78 },
    { z: 5.5, hw: 4.6, topY: 4.2, chineY: 0.0, botY: -4.2, deckFrac: 0.74 },
    { z: 10.5, hw: 1.8, topY: 1.8, chineY: 0.0, botY: -1.8, deckFrac: 0.68 },
  ]);
  hullRig.add(new THREE.Mesh(coreHullGeo, canyonBridgeMat));

  const podCoords = [
    [-9.5, 0],
    [9.5, 0],
    [0, 7.2],
    [0, -5.8],
  ];
  const finAngles = [Math.PI * 0.25, Math.PI * 0.75, -Math.PI * 0.25, -Math.PI * 0.75];

  const bladeGeo = buildSweptAirfoil([2.8, 0, -1.2], 4.2, 0.48, [13.5, 0, 1.4], 1.6, 0.22);
  const ribGeo = new THREE.BoxGeometry(10.5, 0.55, 0.9);
  const housingGeo = new THREE.CylinderGeometry(2.2, 2.7, 4.4, 8);
  const collarGeo = new THREE.TorusGeometry(2.35, 0.24, 8, 16);
  const tipOrbGeo = new THREE.SphereGeometry(0.75, 10, 10);
  const tipOrbMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0.35, 3.8, 0.85),
    transparent: true,
    opacity: 0.9,
  });

  const darkParts = [
    [new THREE.BoxGeometry(22.5, 2.2, 3.4)],
    [new THREE.BoxGeometry(2.2, 18.5, 3.4)],
    ...podCoords.map(([px, py]) => [collarGeo, [px, py, -1.6]]),
  ];
  const cliffParts = [];
  const mesaParts = podCoords.map(([px, py]) => [housingGeo, [px, py, 0], [Math.PI / 2, 0, 0]]);
  const mRot = new THREE.Matrix4();
  const mRib = new THREE.Matrix4();

  const finTips = finAngles.map((ang) => {
    mRot.makeRotationZ(ang);
    cliffParts.push([bladeGeo, mRot.clone()]);
    mRib.makeRotationZ(ang).setPosition(Math.cos(ang) * 7.8, Math.sin(ang) * 7.8, 0);
    darkParts.push([ribGeo, mRib.clone()]);

    const tipOrb = new THREE.Mesh(tipOrbGeo, tipOrbMat);
    tipOrb.position.set(Math.cos(ang) * 13.2, Math.sin(ang) * 13.2, -0.4);
    tipOrb.visible = false;
    hullRig.add(tipOrb);
    return tipOrb;
  });

  hullRig.add(mergeStaticParts(darkParts, darkDeckMat));
  hullRig.add(mergeStaticParts(cliffParts, canyonCliffMat));
  hullRig.add(mergeStaticParts(mesaParts, canyonMesaMat));

  const domeMat = applyHorizonDissolve(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(3.8, 0.45, 3.2),
      transparent: true,
      opacity: 0.44,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );

  const podShared = {
    coreGeo: new THREE.OctahedronGeometry(1.5, 1),
    coreMat: applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(6.2, 2.2, 5.4) })),
    ringGeo: new THREE.TorusGeometry(2.35, 0.26, 8, 22),
    ringMat: applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(5.0, 0.6, 4.2) })),
    outerRingGeo: new THREE.TorusGeometry(3.15, 0.14, 8, 24),
    outerRingMat: applyHorizonDissolve(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(4.2, 0.4, 3.6),
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    ),
    domeGeo: new THREE.SphereGeometry(2.85, 18, 14),
    turretBaseGeo: new THREE.CylinderGeometry(0.9, 1.15, 1.1, 8),
    barrelGeo: new THREE.CylinderGeometry(0.22, 0.28, 2.6, 6),
    muzzleGeo: new THREE.SphereGeometry(0.62, 10, 10),
    muzzleMat: new THREE.MeshBasicMaterial({
      color: hdrColor(FACTION_ENERGY.bossMuzzle),
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  };

  const shieldGens = podCoords.map(([px, py]) => {
    const pod = createArmPod(domeMat, podShared, px, py);
    hullRig.add(pod.group);
    return pod;
  });

  const barbettes = [
    [-5.2, 4.4],
    [5.2, 4.4],
    [-5.2, -4.4],
    [5.2, -4.4],
  ].map(([bx, by]) => {
    const b = createBarbetteTurret(mats, podShared, bx, by);
    hullRig.add(b.group);
    return b;
  });

  // Central Crusher Core & sliding armored jaws
  const bridgeCoreGroup = new THREE.Group();
  bridgeCoreGroup.position.set(0, 0, -6.2);
  hullRig.add(bridgeCoreGroup);

  const shutterGeo = new THREE.BoxGeometry(2.2, 3.6, 1.3);
  const shutterL = new THREE.Mesh(shutterGeo, canyonCliffMat);
  shutterL.position.set(-1.15, 0, -1.75);
  const shutterR = new THREE.Mesh(shutterGeo, canyonCliffMat);
  shutterR.position.set(1.15, 0, -1.75);
  bridgeCoreGroup.add(shutterL, shutterR);

  const coreSphere = new THREE.Mesh(
    new THREE.OctahedronGeometry(2.15, 1),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(6.4, 1.6, 3.8) })
  );
  const coreAura = new THREE.Mesh(
    new THREE.SphereGeometry(3.1, 16, 14),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(4.2, 0.6, 2.4),
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  coreAura.matrixAutoUpdate = false;
  coreAura.updateMatrix();
  coreSphere.add(coreAura);
  coreSphere.visible = false;
  bridgeCoreGroup.add(coreSphere);

  const ringFrame = new THREE.Mesh(new THREE.TorusGeometry(3.1, 0.25, 8, 20), yellowModuleMat);
  ringFrame.position.z = -0.3;
  ringFrame.matrixAutoUpdate = false;
  ringFrame.updateMatrix();
  bridgeCoreGroup.add(ringFrame);

  // Central green plasma laser charge orb + telegraph sight + beam cylinder
  const beamChargeOrb = new THREE.Mesh(
    new THREE.SphereGeometry(1.4, 16, 14),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.45, 3.8, 0.9),
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  beamChargeOrb.position.z = -0.6;
  beamChargeOrb.visible = false;
  bridgeCoreGroup.add(beamChargeOrb);

  const beamTelegraph = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16, 0.16, 120, 8, 1, true),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.35, 3.2, 0.75),
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  beamTelegraph.rotation.x = Math.PI / 2;
  beamTelegraph.position.z = 60;
  beamTelegraph.matrixAutoUpdate = false;
  beamTelegraph.updateMatrix();
  const beamTelegraphPivot = new THREE.Group();
  beamTelegraphPivot.add(beamTelegraph);
  beamTelegraphPivot.visible = false;
  root.add(beamTelegraphPivot);

  const beamLen = BOSS_BEAM_SPEC.length;
  const gBeam = BOSS_BEAM_SPEC.goliath;
  const beamGroup = new THREE.Group();
  const beamCore = new THREE.Mesh(
    new THREE.CylinderGeometry(gBeam.coreRadius, gBeam.coreRadius, beamLen, 12, 1, false),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 4.0, 2.6) })
  );
  beamCore.rotation.x = Math.PI / 2;
  beamCore.position.z = beamLen * 0.5;
  const beamHalo = new THREE.Mesh(
    new THREE.CylinderGeometry(gBeam.haloRadius, gBeam.haloRadius, beamLen, 14, 1, true),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.35, 3.6, 0.85),
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  beamHalo.rotation.x = Math.PI / 2;
  beamHalo.position.z = beamLen * 0.5;
  beamGroup.add(beamCore, beamHalo);
  freezeStaticMatrices(beamGroup);
  beamGroup.visible = false;
  root.add(beamGroup);

  freezeStaticMatrices(hullRig, [
    ...finTips,
    ...shieldGens.map((s) => s.group),
    ...barbettes.map((b) => b.group),
    bridgeCoreGroup,
  ]);
  bakeGroupVertexAO(hullRig, { radius: 4.8, strength: 1.5, minAo: 0.28, hemiWeight: 0.36 });

  const boss = {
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
  return boss;
}
