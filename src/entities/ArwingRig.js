import * as THREE from 'three';
import { buildLoftedHull, buildSweptAirfoil } from './loft.js';

/**
 * 3-tier hierarchical Star Fox Arwing MK-IV rig:
 * shipRoot (world pos + decoupled reticles) -> attitudePivot -> rollSpinPivot (isolated barrel roll).
 */
export function createArwingRig(textures) {
  const shipRoot = new THREE.Group();
  const attitudePivot = new THREE.Group();
  const rollSpinPivot = new THREE.Group();
  shipRoot.add(attitudePivot);
  attitudePivot.add(rollSpinPivot);

  const whiteMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.arwingWhiteMap,
    roughness: 0.34,
    metalness: 0.22,
  });
  const blueMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.arwingBlueMap,
    roughness: 0.3,
    metalness: 0.32,
  });
  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x252d3c,
    roughness: 0.36,
    metalness: 0.72,
  });
  const redTrimMat = new THREE.MeshStandardMaterial({
    color: 0xc22b36,
    roughness: 0.36,
    metalness: 0.2,
  });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x164266,
    roughness: 0.08,
    metalness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.5,
    transparent: true,
    opacity: 0.52,
    depthWrite: false,
  });
  const hdrCyanMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.4, 3.2) });
  const hdrMachMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0.8, 2.8, 3.8),
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  // 1. Chiseled Needle Fuselage
  const fuseGeo = buildLoftedHull([
    { z: -5.0, hw: 0.02, topY: -0.02, chineY: -0.04, botY: -0.06, deckFrac: 0.4, keelFrac: 0.4 },
    { z: -3.4, hw: 0.28, topY: 0.16, chineY: 0.02, botY: -0.14, deckFrac: 0.38, keelFrac: 0.45 },
    { z: -1.8, hw: 0.58, topY: 0.34, chineY: 0.06, botY: -0.26, deckFrac: 0.4, keelFrac: 0.48 },
    { z: -0.4, hw: 0.72, topY: 0.46, chineY: 0.08, botY: -0.34, deckFrac: 0.42, keelFrac: 0.5 },
    { z: 1.0, hw: 0.68, topY: 0.42, chineY: 0.06, botY: -0.32, deckFrac: 0.42, keelFrac: 0.48 },
    { z: 2.3, hw: 0.44, topY: 0.28, chineY: 0.04, botY: -0.22, deckFrac: 0.46, keelFrac: 0.46 },
  ]);
  rollSpinPivot.add(new THREE.Mesh(fuseGeo, whiteMat));

  const keelGeo = buildLoftedHull([
    { z: -3.2, hw: 0.06, topY: -0.12, chineY: -0.22, botY: -0.3 },
    { z: -0.6, hw: 0.22, topY: -0.26, chineY: -0.38, botY: -0.46 },
    { z: 1.4, hw: 0.14, topY: -0.24, chineY: -0.34, botY: -0.4 },
  ]);
  rollSpinPivot.add(new THREE.Mesh(keelGeo, frameMat));

  // 2. Armored Framed Fighter Canopy + Pilot Helmet + HUD
  const canopyGroup = new THREE.Group();
  const canopyFrameGeo = buildLoftedHull([
    { z: -1.75, hw: 0.24, topY: 0.34, chineY: 0.28, botY: 0.24, deckFrac: 0.45 },
    { z: -0.95, hw: 0.43, topY: 0.72, chineY: 0.48, botY: 0.26, deckFrac: 0.42 },
    { z: 0.05, hw: 0.44, topY: 0.76, chineY: 0.5, botY: 0.28, deckFrac: 0.42 },
    { z: 0.95, hw: 0.3, topY: 0.54, chineY: 0.4, botY: 0.26, deckFrac: 0.45 },
  ]);
  canopyGroup.add(new THREE.Mesh(canopyFrameGeo, glassMat));

  const spineMullion = new THREE.Mesh(
    buildLoftedHull([
      { z: -1.78, hw: 0.035, topY: 0.38, chineY: 0.35, botY: 0.31 },
      { z: -0.95, hw: 0.04, topY: 0.76, chineY: 0.73, botY: 0.69 },
      { z: 0.05, hw: 0.04, topY: 0.8, chineY: 0.77, botY: 0.73 },
      { z: 0.98, hw: 0.035, topY: 0.57, chineY: 0.54, botY: 0.5 },
    ]),
    frameMat
  );
  canopyGroup.add(spineMullion);
  [-0.95, 0.05].forEach((cz) => {
    const rib = new THREE.Mesh(
      buildLoftedHull([
        { z: cz - 0.04, hw: 0.46, topY: 0.77, chineY: 0.51, botY: 0.27, deckFrac: 0.42 },
        { z: cz + 0.04, hw: 0.46, topY: 0.77, chineY: 0.51, botY: 0.27, deckFrac: 0.42 },
      ]),
      frameMat
    );
    canopyGroup.add(rib);
  });

  const pilotHelmet = new THREE.Mesh(
    buildLoftedHull([
      { z: -0.68, hw: 0.13, topY: 0.57, chineY: 0.47, botY: 0.38 },
      { z: -0.45, hw: 0.16, topY: 0.62, chineY: 0.5, botY: 0.36 },
      { z: -0.22, hw: 0.12, topY: 0.56, chineY: 0.46, botY: 0.36 },
    ]),
    whiteMat
  );
  const pilotVisor = new THREE.Mesh(
    buildLoftedHull([
      { z: -0.69, hw: 0.11, topY: 0.55, chineY: 0.5, botY: 0.44 },
      { z: -0.56, hw: 0.14, topY: 0.56, chineY: 0.5, botY: 0.44 },
    ]),
    redTrimMat
  );
  const cockpitHud = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.11), hdrCyanMat);
  cockpitHud.position.set(0, 0.49, -0.82);
  cockpitHud.rotation.x = -0.35;
  canopyGroup.add(pilotHelmet, pilotVisor, cockpitHud);
  rollSpinPivot.add(canopyGroup);

  // 3. Cobalt-Blue G-Diffuser Sponsons + Dorsal Stabilizer Fins + Articulated Rudders
  const rudders = [];
  [-1, 1].forEach((side) => {
    const sponsonGroup = new THREE.Group();
    sponsonGroup.position.set(side * 1.05, 0.04, 0);

    const sponsonGeo = buildLoftedHull([
      { z: -2.85, hw: 0.02, topY: 0.05, chineY: 0.0, botY: -0.05 },
      { z: -2.05, hw: 0.24, topY: 0.24, chineY: 0.02, botY: -0.2, deckFrac: 0.38 },
      { z: -1.15, hw: 0.38, topY: 0.34, chineY: 0.04, botY: -0.28, deckFrac: 0.42 },
      { z: 0.45, hw: 0.36, topY: 0.32, chineY: 0.04, botY: -0.26, deckFrac: 0.42 },
      { z: 1.95, hw: 0.22, topY: 0.24, chineY: 0.02, botY: -0.18, deckFrac: 0.45 },
    ]);
    sponsonGroup.add(new THREE.Mesh(sponsonGeo, blueMat));

    for (let l = 0; l < 3; l++) {
      const louver = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.045), hdrCyanMat);
      louver.position.set(side * 0.28, -0.03 + l * 0.08, -1.45 + l * 0.14);
      louver.rotation.y = side * (Math.PI * 0.38);
      sponsonGroup.add(louver);
    }

    const finGeo = buildSweptAirfoil([0, 0.26, -0.25], 2.05, 0.14, [side * 0.42, 1.56, 1.35], 0.92, 0.06);
    sponsonGroup.add(new THREE.Mesh(finGeo, blueMat));

    const rudderPivot = new THREE.Group();
    rudderPivot.position.set(side * 0.22, 0.92, 1.66);
    const rudderGeo = buildSweptAirfoil(
      [-side * 0.14, -0.45, -0.1],
      0.34,
      0.06,
      [side * 0.14, 0.52, 0.22],
      0.26,
      0.04
    );
    rudderPivot.add(new THREE.Mesh(rudderGeo, whiteMat));
    sponsonGroup.add(rudderPivot);
    rudders.push(rudderPivot);

    rollSpinPivot.add(sponsonGroup);
  });

  // 4. Cranked Inverted-Gull "W" Wings + Articulated Ailerons + Cannon Pods
  const ailerons = [];
  [-1, 1].forEach((side) => {
    const innerGeo = buildSweptAirfoil(
      [side * 1.08, 0.04, -0.85],
      2.15,
      0.22,
      [side * 2.05, -0.26, -0.35],
      1.85,
      0.16
    );
    rollSpinPivot.add(new THREE.Mesh(innerGeo, whiteMat));

    const outerGeo = buildSweptAirfoil(
      [side * 2.05, -0.26, -0.35],
      1.85,
      0.16,
      [side * 4.45, 0.24, 1.75],
      0.72,
      0.05
    );
    rollSpinPivot.add(new THREE.Mesh(outerGeo, whiteMat));

    const tipGeo = buildSweptAirfoil([side * 4.2, 0.19, 1.54], 0.8, 0.06, [side * 4.62, 0.31, 1.9], 0.52, 0.04);
    rollSpinPivot.add(new THREE.Mesh(tipGeo, blueMat));

    const cannonPod = new THREE.Mesh(
      buildLoftedHull([
        { z: -1.45, hw: 0.03, topY: -0.22, chineY: -0.27, botY: -0.32 },
        { z: -0.65, hw: 0.1, topY: -0.2, chineY: -0.29, botY: -0.38 },
        { z: 0.45, hw: 0.08, topY: -0.22, chineY: -0.29, botY: -0.36 },
      ]),
      frameMat
    );
    cannonPod.position.x = side * 2.05;
    rollSpinPivot.add(cannonPod);

    const aileronPivot = new THREE.Group();
    aileronPivot.position.set(side * 3.55, 0.0, 1.82);
    const ailGeo = buildSweptAirfoil(
      [-side * 1.15, -0.19, -0.58],
      0.38,
      0.06,
      [side * 1.15, 0.19, 0.44],
      0.26,
      0.04
    );
    aileronPivot.add(new THREE.Mesh(ailGeo, blueMat));
    rollSpinPivot.add(aileronPivot);
    ailerons.push(aileronPivot);
  });

  // 5. Vectoring Plasma Nozzle + Mach-Diamond Shock Cones
  const nozzlePts = [
    new THREE.Vector2(0.24, 0.0),
    new THREE.Vector2(0.38, 0.12),
    new THREE.Vector2(0.41, 0.34),
    new THREE.Vector2(0.31, 0.56),
    new THREE.Vector2(0.26, 0.56),
  ];
  const nozzleGeo = new THREE.LatheGeometry(nozzlePts, 16);
  nozzleGeo.rotateX(Math.PI / 2);
  const mainNozzle = new THREE.Mesh(nozzleGeo, frameMat);
  mainNozzle.position.set(0, 0.03, 2.08);
  rollSpinPivot.add(mainNozzle);

  const coreGlow = new THREE.Mesh(new THREE.CircleGeometry(0.25, 16), hdrCyanMat);
  coreGlow.position.set(0, 0.03, 2.6);
  rollSpinPivot.add(coreGlow);

  const plumeGroup = new THREE.Group();
  plumeGroup.position.set(0, 0.03, 2.62);
  const outerCone = new THREE.Mesh(new THREE.ConeGeometry(0.27, 2.4, 12, 1, true), hdrMachMat);
  outerCone.rotation.x = Math.PI / 2;
  outerCone.position.z = 1.2;
  const shockDiamond = new THREE.Mesh(new THREE.OctahedronGeometry(0.18, 0), hdrCyanMat);
  shockDiamond.scale.set(0.75, 0.75, 2.1);
  shockDiamond.position.z = 0.65;
  plumeGroup.add(outerCone, shockDiamond);
  rollSpinPivot.add(plumeGroup);

  const contrailMat = new THREE.MeshBasicMaterial({
    color: 0xbfe9ff,
    transparent: true,
    opacity: 0.24,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const contrailGeo = new THREE.PlaneGeometry(0.11, 5.4);
  contrailGeo.rotateX(-Math.PI / 2);
  contrailGeo.translate(0, 0, 2.7);
  const contrails = [-1, 1].map((side) => {
    const trail = new THREE.Mesh(contrailGeo, contrailMat);
    trail.position.set(side * 4.55, 0.29, 1.92);
    rollSpinPivot.add(trail);
    return trail;
  });

  const hexGeo = new THREE.CylinderGeometry(3.4, 3.4, 5.2, 6, 1, true);
  hexGeo.rotateX(Math.PI / 2);
  const hexMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0.35, 1.9, 2.8),
    wireframe: true,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const rollRibbon = new THREE.Mesh(hexGeo, hexMat);
  rollSpinPivot.add(rollRibbon);

  // Decoupled 3D Reticles (anchored to shipRoot, never spin on barrel roll)
  const retNearMat = new THREE.LineBasicMaterial({ color: 0x44f59a, transparent: true, opacity: 0.92 });
  const retFarMat = new THREE.LineBasicMaterial({ color: 0xffbe4d, transparent: true, opacity: 0.85 });
  const makeSquareLoop = (s, mat) => {
    const pts = [
      new THREE.Vector3(-s, -s, 0),
      new THREE.Vector3(s, -s, 0),
      new THREE.Vector3(s, s, 0),
      new THREE.Vector3(-s, s, 0),
    ];
    return new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), mat);
  };
  const reticleNear = makeSquareLoop(1.15, retNearMat);
  const reticleFar = makeSquareLoop(1.85, retFarMat);
  shipRoot.add(reticleNear, reticleFar);

  return {
    shipRoot,
    attitudePivot,
    rollSpinPivot,
    ailerons,
    rudders,
    plumeGroup,
    shockDiamond,
    contrails,
    contrailMat,
    rollRibbon,
    hexMat,
    reticleNear,
    reticleFar,
  };
}
