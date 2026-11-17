import * as THREE from 'three';
import { buildLoftedHull, buildSweptAirfoil } from './loft.js';

function createArmPod(mats, domeMat, x, y) {
  const { darkDeckMat, yellowModuleMat, canyonMesaMat } = mats;
  const g = new THREE.Group();
  g.position.set(x, y, 0);

  const housing = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.7, 4.4, 8), canyonMesaMat);
  housing.rotation.x = Math.PI / 2;
  g.add(housing);

  const collar = new THREE.Mesh(new THREE.TorusGeometry(2.35, 0.24, 8, 16), darkDeckMat);
  collar.position.z = -1.6;
  g.add(collar);

  const rotor = new THREE.Group();
  rotor.position.z = -2.2;
  const core = new THREE.Mesh(
    new THREE.OctahedronGeometry(1.15, 0),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.45, 2.6, 3.4) })
  );
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.6, 0.14, 8, 16), yellowModuleMat);
  rotor.add(core, ring);
  g.add(rotor);

  const dome = new THREE.Mesh(new THREE.SphereGeometry(2.4, 18, 14), domeMat);
  dome.position.z = -2.0;
  g.add(dome);

  return { group: g, rotor, dome, alive: true, hp: 120, maxHp: 120 };
}

function createDiagonalFin(mats, angle) {
  const { darkDeckMat, canyonCliffMat } = mats;
  const finGroup = new THREE.Group();
  finGroup.rotation.z = angle;

  const blade = new THREE.Mesh(
    buildSweptAirfoil([2.8, 0, -1.2], 4.2, 0.48, [13.5, 0, 1.4], 1.6, 0.22),
    canyonCliffMat
  );
  finGroup.add(blade);

  const rib = new THREE.Mesh(new THREE.BoxGeometry(10.5, 0.55, 0.9), darkDeckMat);
  rib.position.set(7.8, 0, 0);
  finGroup.add(rib);
  return finGroup;
}

function createBarbetteTurret(mats, x, y) {
  const { darkDeckMat, yellowModuleMat } = mats;
  const bGroup = new THREE.Group();
  bGroup.position.set(x, y, -2.2);
  bGroup.add(new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.15, 1.1, 8), darkDeckMat));
  const barrelPivot = new THREE.Group();
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 2.5, 6), yellowModuleMat);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.3, -1.2);
  barrelPivot.add(barrel);
  bGroup.add(barrelPivot);
  return { group: bGroup, barrelPivot, alive: true, hp: 90, fireCooldown: 1.0 + Math.random() * 0.8, recoil: 0 };
}

/**
 * Level 2 Aerial Fortress Boss "CANYON GOLIATH" hovering above the Red Canyon river.
 * Cross-arm star-crusher silhouette with 4 radial thruster pods, 4 diagonal blades,
 * 4 rotating barbettes, and an armored central plasma core.
 */
export function createCanyonGoliathBoss(mats) {
  const { darkDeckMat, canyonCliffMat, canyonBridgeMat, yellowModuleMat } = mats;
  const root = new THREE.Group();
  root.position.set(0, 0, -60);
  root.visible = false;

  const carrierHull = new THREE.Group();
  carrierHull.position.y = 9.8;
  root.add(carrierHull);

  // Central armored diamond/octagonal hull
  const coreHullGeo = buildLoftedHull([
    { z: -6.5, hw: 2.2, topY: 2.0, chineY: 0.0, botY: -2.0, deckFrac: 0.72 },
    { z: -1.5, hw: 5.6, topY: 4.8, chineY: 0.0, botY: -4.8, deckFrac: 0.78 },
    { z: 5.5, hw: 4.6, topY: 4.2, chineY: 0.0, botY: -4.2, deckFrac: 0.74 },
    { z: 10.5, hw: 1.8, topY: 1.8, chineY: 0.0, botY: -1.8, deckFrac: 0.68 },
  ]);
  carrierHull.add(new THREE.Mesh(coreHullGeo, canyonBridgeMat));

  // Cross struts linking the 4 radial thruster nacelles
  const horizBeam = new THREE.Mesh(new THREE.BoxGeometry(22.5, 2.2, 3.4), darkDeckMat);
  const vertBeam = new THREE.Mesh(new THREE.BoxGeometry(2.2, 18.5, 3.4), darkDeckMat);
  carrierHull.add(horizBeam, vertBeam);

  // 4 diagonal swept crusher fins
  const finAngles = [Math.PI * 0.25, Math.PI * 0.75, -Math.PI * 0.25, -Math.PI * 0.75];
  finAngles.forEach((ang) => carrierHull.add(createDiagonalFin(mats, ang)));

  const domeMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0.45, 2.1, 3.2),
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });

  // 4 radial thruster/generator pods (Left, Right, Top, Bottom)
  const podCoords = [
    [-9.5, 0],
    [9.5, 0],
    [0, 7.2],
    [0, -5.8],
  ];
  const shieldGens = podCoords.map(([px, py]) => {
    const pod = createArmPod(mats, domeMat, px, py);
    carrierHull.add(pod.group);
    return pod;
  });

  const barbettes = [
    [-5.2, 4.4],
    [5.2, 4.4],
    [-5.2, -4.4],
    [5.2, -4.4],
  ].map(([bx, by]) => {
    const b = createBarbetteTurret(mats, bx, by);
    carrierHull.add(b.group);
    return b;
  });

  // Central Crusher Core & sliding armored jaws
  const bridgeCoreGroup = new THREE.Group();
  bridgeCoreGroup.position.set(0, 0, -6.2);
  carrierHull.add(bridgeCoreGroup);

  const shutterGeo = new THREE.BoxGeometry(2.2, 3.6, 1.3);
  const shutterL = new THREE.Mesh(shutterGeo, canyonCliffMat);
  shutterL.position.set(-1.15, 0, 0);
  const shutterR = new THREE.Mesh(shutterGeo, canyonCliffMat);
  shutterR.position.set(1.15, 0, 0);
  bridgeCoreGroup.add(shutterL, shutterR);

  const coreSphere = new THREE.Mesh(
    new THREE.OctahedronGeometry(2.0, 1),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 0.85, 2.2) })
  );
  coreSphere.visible = false;
  bridgeCoreGroup.add(coreSphere);

  const ringFrame = new THREE.Mesh(new THREE.TorusGeometry(3.1, 0.25, 8, 20), yellowModuleMat);
  ringFrame.position.z = -0.3;
  bridgeCoreGroup.add(ringFrame);

  return {
    isAerial: true,
    root,
    carrierHull,
    shieldGens,
    barbettes,
    bridgeCoreGroup,
    shutterL,
    shutterR,
    coreSphere,
    subPhase: 'A',
    coreHp: 280,
    coreMaxHp: 280,
    coreFireTimer: 0,
    sinkTimer: 0,
  };
}
