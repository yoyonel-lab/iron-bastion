import * as THREE from 'three';
import { FACTION_ENERGY, SURFACE_HEX, hdrColor } from '../graphics/palette.js';
import { buildLoftedHull, buildSweptAirfoil, mergeStaticParts, freezeStaticMatrices } from './loft.js';

function createArwingMaterials(textures = {}) {
  return {
    whiteMat: new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.arwingWhite,
      map: textures.arwingWhiteMap || null,
      roughness: 0.3,
      metalness: 0.14,
    }),
    blueMat: new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.arwingCobalt,
      map: textures.arwingBlueMap || null,
      emissive: SURFACE_HEX.arwingCobaltEmissive,
      roughness: 0.42,
      metalness: 0.72,
      envMapIntensity: 0.42,
    }),
    slateMat: new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.arwingSlate,
      roughness: 0.36,
      metalness: 0.42,
    }),
    yellowTipMat: new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.arwingYellow,
      emissive: SURFACE_HEX.arwingYellowEmissive,
      roughness: 0.25,
      metalness: 0.12,
    }),
    redTrimMat: new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.arwingRed,
      emissive: SURFACE_HEX.arwingRedEmissive,
      roughness: 0.3,
      metalness: 0.14,
    }),
    frameMat: new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.arwingDark,
      roughness: 0.36,
      metalness: 0.72,
    }),
    glassMat: new THREE.MeshPhysicalMaterial({
      color: SURFACE_HEX.arwingGlass,
      roughness: 0.06,
      metalness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 1.6,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    }),
    hdrCyanMat: new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.arwingEngine) }),
    hdrMachMat: new THREE.MeshBasicMaterial({
      color: hdrColor(FACTION_ENERGY.arwingMach),
      transparent: true,
      opacity: 0.86,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  };
}

function buildFuselageAndCanopy(buckets, mats) {
  const { whiteParts, slateParts, frameParts, redParts, yellowParts, cyanParts } = buckets;

  // 1A. Metallic Slate Nose-Cone Tip (z = -5.50 -> -4.25)
  slateParts.push([
    buildLoftedHull([
      { z: -5.5, hw: 0.015, topY: -0.04, chineY: -0.05, botY: -0.06, deckFrac: 0.4, keelFrac: 0.4 },
      { z: -4.85, hw: 0.13, topY: 0.03, chineY: -0.02, botY: -0.08, deckFrac: 0.42, keelFrac: 0.45 },
      { z: -4.25, hw: 0.25, topY: 0.11, chineY: 0.0, botY: -0.12, deckFrac: 0.44, keelFrac: 0.46 },
    ]),
  ]);

  // 1B. Sleek Chiseled Arrowhead White Fuselage (z = -4.25 -> +2.35)
  whiteParts.push([
    buildLoftedHull([
      { z: -4.25, hw: 0.25, topY: 0.11, chineY: 0.0, botY: -0.12, deckFrac: 0.44, keelFrac: 0.46 },
      { z: -2.95, hw: 0.46, topY: 0.24, chineY: 0.04, botY: -0.19, deckFrac: 0.42, keelFrac: 0.48 },
      { z: -1.75, hw: 0.65, topY: 0.36, chineY: 0.07, botY: -0.26, deckFrac: 0.44, keelFrac: 0.5 },
      { z: -0.35, hw: 0.76, topY: 0.46, chineY: 0.09, botY: -0.32, deckFrac: 0.46, keelFrac: 0.52 },
      { z: 0.95, hw: 0.68, topY: 0.44, chineY: 0.07, botY: -0.3, deckFrac: 0.46, keelFrac: 0.48 },
      { z: 2.35, hw: 0.46, topY: 0.32, chineY: 0.04, botY: -0.24, deckFrac: 0.5, keelFrac: 0.48 },
    ]),
  ]);

  // 1C. Raised Dorsal Centerline Ridge + Recessed Slate Sensor Trench (z = -4.20 -> -1.78)
  whiteParts.push([
    buildLoftedHull([
      { z: -4.2, hw: 0.065, topY: 0.16, chineY: 0.13, botY: 0.09, deckFrac: 0.55 },
      { z: -2.9, hw: 0.14, topY: 0.31, chineY: 0.26, botY: 0.2, deckFrac: 0.55 },
      { z: -1.78, hw: 0.18, topY: 0.42, chineY: 0.37, botY: 0.31, deckFrac: 0.55 },
    ]),
  ]);
  slateParts.push([
    buildLoftedHull([
      { z: -4.05, hw: 0.032, topY: 0.175, chineY: 0.16, botY: 0.14 },
      { z: -1.85, hw: 0.06, topY: 0.435, chineY: 0.41, botY: 0.38 },
    ]),
  ]);

  // 1D. Sculpted Dorsal Cockpit Spine behind Canopy (z = +0.32 -> +2.32)
  whiteParts.push([
    buildLoftedHull([
      { z: 0.32, hw: 0.38, topY: 0.82, chineY: 0.58, botY: 0.38, deckFrac: 0.38 },
      { z: 0.92, hw: 0.42, topY: 0.86, chineY: 0.58, botY: 0.38, deckFrac: 0.34 },
      { z: 1.72, hw: 0.34, topY: 0.66, chineY: 0.48, botY: 0.32, deckFrac: 0.38 },
      { z: 2.34, hw: 0.24, topY: 0.42, chineY: 0.34, botY: 0.26, deckFrac: 0.44 },
    ]),
  ]);

  // 1E. Bold Red Star Fox Shoulder Flashes + Gold Cheek Chevrons
  [-1, 1].forEach((side) => {
    const badgeGeo = buildLoftedHull([
      { z: 0.48, hw: 0.06, topY: 0.68, chineY: 0.63, botY: 0.58 },
      { z: 1.05, hw: 0.09, topY: 0.72, chineY: 0.65, botY: 0.56 },
      { z: 1.68, hw: 0.06, topY: 0.58, chineY: 0.53, botY: 0.48 },
    ]);
    redParts.push([badgeGeo, [side * 0.36, 0, 0], [0, 0, -side * 0.28]]);

    const chevGeo = buildLoftedHull([
      { z: -1.62, hw: 0.05, topY: 0.26, chineY: 0.23, botY: 0.2 },
      { z: -1.12, hw: 0.08, topY: 0.32, chineY: 0.28, botY: 0.24 },
    ]);
    yellowParts.push([chevGeo, [side * 0.46, 0, 0], [0, 0, -side * 0.22]]);
  });

  // 1F. Ventral Keel & Armored Afterburner Shroud Collar
  frameParts.push([
    buildLoftedHull([
      { z: -3.55, hw: 0.07, topY: -0.12, chineY: -0.22, botY: -0.3 },
      { z: -0.8, hw: 0.24, topY: -0.26, chineY: -0.39, botY: -0.48 },
      { z: 1.95, hw: 0.22, topY: -0.2, chineY: -0.31, botY: -0.38 },
    ]),
  ]);
  slateParts.push([
    buildLoftedHull([
      { z: 1.85, hw: 0.5, topY: 0.38, chineY: 0.05, botY: -0.26, deckFrac: 0.52, keelFrac: 0.5 },
      { z: 2.38, hw: 0.44, topY: 0.34, chineY: 0.04, botY: -0.24, deckFrac: 0.54, keelFrac: 0.52 },
    ]),
  ]);

  // 1G. Multi-Faceted Smoked-Sapphire Canopy + Gunmetal Struts + Cockpit Interior
  const canopyGeo = buildLoftedHull([
    { z: -1.85, hw: 0.22, topY: 0.41, chineY: 0.35, botY: 0.3, deckFrac: 0.46 },
    { z: -1.05, hw: 0.4, topY: 0.74, chineY: 0.52, botY: 0.34, deckFrac: 0.42 },
    { z: -0.15, hw: 0.42, topY: 0.84, chineY: 0.58, botY: 0.36, deckFrac: 0.4 },
    { z: 0.42, hw: 0.38, topY: 0.82, chineY: 0.58, botY: 0.38, deckFrac: 0.38 },
  ]);
  const canopyMesh = new THREE.Mesh(canopyGeo, mats.glassMat);

  frameParts.push([
    buildLoftedHull([
      { z: -1.88, hw: 0.032, topY: 0.43, chineY: 0.4, botY: 0.37 },
      { z: -1.05, hw: 0.035, topY: 0.76, chineY: 0.73, botY: 0.7 },
      { z: -0.15, hw: 0.035, topY: 0.86, chineY: 0.83, botY: 0.8 },
      { z: 0.44, hw: 0.032, topY: 0.84, chineY: 0.81, botY: 0.78 },
    ]),
  ]);
  [-1.05, -0.15, 0.38].forEach((cz) => {
    frameParts.push([
      buildLoftedHull([
        { z: cz - 0.035, hw: 0.43, topY: 0.84, chineY: 0.56, botY: 0.34, deckFrac: 0.42 },
        { z: cz + 0.035, hw: 0.43, topY: 0.84, chineY: 0.56, botY: 0.34, deckFrac: 0.42 },
      ]),
    ]);
  });

  whiteParts.push([
    buildLoftedHull([
      { z: -0.68, hw: 0.13, topY: 0.62, chineY: 0.52, botY: 0.42 },
      { z: -0.44, hw: 0.16, topY: 0.67, chineY: 0.55, botY: 0.4 },
      { z: -0.2, hw: 0.12, topY: 0.6, chineY: 0.5, botY: 0.4 },
    ]),
  ]);
  const pilotVisor = new THREE.Mesh(
    buildLoftedHull([
      { z: -0.7, hw: 0.11, topY: 0.6, chineY: 0.55, botY: 0.49 },
      { z: -0.55, hw: 0.14, topY: 0.61, chineY: 0.55, botY: 0.49 },
    ]),
    mats.redTrimMat
  );
  cyanParts.push([new THREE.PlaneGeometry(0.25, 0.12), [0, 0.54, -0.88], [-0.36, 0, 0]]);

  return { canopyMesh, pilotVisor };
}

function buildGDiffuserBlades(rollSpinPivot, buckets, mats) {
  const { blueParts, slateParts, frameParts, cyanParts } = buckets;
  const rudders = [];

  // True 3D Diamond-Faceted Star Fox Zero / 2026 Royal-Blue G-Diffuser Monolith (z = -3.65 -> +2.38)
  // Sweeps continuously from the sharp forward prow (-3.65) up to a high swept-back peak (z = +1.88, topY = 1.78)
  const gBladeMonoGeo = buildLoftedHull([
    { z: -3.65, hw: 0.015, topY: -0.02, chineY: -0.05, botY: -0.08, deckFrac: 0.25, keelFrac: 0.25 },
    { z: -2.45, hw: 0.16, topY: 0.34, chineY: 0.02, botY: -0.26, deckFrac: 0.22, keelFrac: 0.28 },
    { z: -0.95, hw: 0.25, topY: 0.82, chineY: 0.06, botY: -0.5, deckFrac: 0.2, keelFrac: 0.24 },
    { z: 0.55, hw: 0.24, topY: 1.34, chineY: 0.1, botY: -0.64, deckFrac: 0.18, keelFrac: 0.22 },
    { z: 1.88, hw: 0.16, topY: 1.78, chineY: 0.16, botY: -0.34, deckFrac: 0.16, keelFrac: 0.24 },
    { z: 2.38, hw: 0.05, topY: 0.34, chineY: 0.02, botY: -0.1, deckFrac: 0.25, keelFrac: 0.35 },
  ]);

  // Mid-flank G-Diffuser linear accelerator channel (sits above wing root, leaving top blade crest pure blue)
  const gTrenchGeo = buildLoftedHull([
    { z: -2.65, hw: 0.045, topY: 0.22, chineY: 0.14, botY: 0.06 },
    { z: -0.85, hw: 0.075, topY: 0.46, chineY: 0.34, botY: 0.22 },
    { z: 1.35, hw: 0.065, topY: 0.64, chineY: 0.52, botY: 0.38 },
  ]);

  // Forward Laser Cannon Barrel mounted in the mid-flank G-Diffuser groove
  const barrelGeo = new THREE.CylinderGeometry(0.042, 0.058, 2.45, 8);
  barrelGeo.rotateX(Math.PI / 2);

  [-1, 1].forEach((side) => {
    const sx = side * 1.12;
    const sy = 0.05;
    const cantRoll = -side * 0.22; // ~12.6 deg outward Star Fox cant

    // Heavy gunmetal wing-root truss connecting fuselage to G-Diffuser inner wall
    frameParts.push([buildSweptAirfoil([side * 0.58, 0.02, -0.35], 1.85, 0.2, [sx, sy, -0.15], 2.05, 0.24)]);

    // Royal-Blue G-Diffuser Monolith Blade
    blueParts.push([gBladeMonoGeo, [sx, sy, 0], [0, 0, cantRoll]]);

    // Mid-flank dark gunmetal accelerator channel on outer face
    frameParts.push([gTrenchGeo, [sx + side * 0.18, sy, 0], [0, 0, cantRoll]]);

    // Forward Laser Cannon Barrel + Slate Muzzle Shroud
    frameParts.push([barrelGeo, [sx + side * 0.24, sy + 0.14, -1.75]]);
    slateParts.push([
      buildLoftedHull([
        { z: -3.1, hw: 0.048, topY: 0.048, chineY: 0.0, botY: -0.048 },
        { z: -2.55, hw: 0.07, topY: 0.07, chineY: 0.0, botY: -0.07 },
      ]),
      [sx + side * 0.24, sy + 0.14, 0],
    ]);

    // Glowing cyan G-Diffuser linear energy strip inside mid-flank channel
    cyanParts.push([
      buildLoftedHull([
        { z: -2.2, hw: 0.024, topY: 0.26, chineY: 0.22, botY: 0.18 },
        { z: 1.15, hw: 0.026, topY: 0.62, chineY: 0.57, botY: 0.52 },
      ]),
      [sx + side * 0.2, sy, 0],
      [0, 0, cantRoll],
    ]);

    // Rear G-Diffuser auxiliary thruster collar + cyan plasma core
    frameParts.push([
      buildLoftedHull([
        { z: 2.05, hw: 0.14, topY: 0.16, chineY: 0.02, botY: -0.12 },
        { z: 2.38, hw: 0.11, topY: 0.13, chineY: 0.02, botY: -0.09 },
      ]),
      [sx, sy, 0],
    ]);
    cyanParts.push([new THREE.CircleGeometry(0.095, 12), [sx, sy + 0.02, 2.39]]);

    // Articulated trailing-edge rudder integrated cleanly into lower-rear G-Diffuser blade
    const rudderPivot = new THREE.Group();
    rudderPivot.position.set(sx + side * 0.12, sy + 0.55, 2.12);
    const rudderGeo = buildLoftedHull([
      { z: -0.16, hw: 0.035, topY: 0.38, chineY: 0.0, botY: -0.32 },
      { z: 0.16, hw: 0.012, topY: 0.26, chineY: 0.0, botY: -0.22 },
    ]);
    const rudderMesh = new THREE.Mesh(rudderGeo, mats.blueMat);
    rudderMesh.rotation.z = cantRoll;
    rudderMesh.matrixAutoUpdate = false;
    rudderMesh.updateMatrix();
    rudderPivot.add(rudderMesh);
    rollSpinPivot.add(rudderPivot);
    rudders.push(rudderPivot);
  });

  return rudders;
}

function buildCrankedMainWings(rollSpinPivot, buckets, mats) {
  const { whiteParts, slateParts, yellowParts, frameParts } = buckets;
  const ailerons = [];

  [-1, 1].forEach((side) => {
    // 3A. Broad Swept Inner & Mid White Delta-Gull Wing (|x| = 1.22 -> 3.65)
    whiteParts.push([
      buildSweptAirfoil([side * 1.22, 0.04, -0.15], 2.55, 0.22, [side * 2.55, -0.06, 0.28], 1.82, 0.15),
    ]);
    whiteParts.push([
      buildSweptAirfoil([side * 2.55, -0.06, 0.28], 1.82, 0.15, [side * 3.75, 0.08, 0.95], 1.05, 0.085),
    ]);

    // 3B. 3 Leading-Edge Vortex Sawtooth Strakes (Star Fox Zero / 2026 wing detail)
    for (let t = 0; t < 3; t++) {
      const tx = side * (1.55 + t * 0.62);
      const ty = 0.01 - t * 0.02;
      const tz = -0.92 + t * 0.28;
      slateParts.push([
        buildSweptAirfoil([tx, ty, tz], 0.28, 0.045, [tx + side * 0.2, ty + 0.01, tz - 0.18], 0.08, 0.018),
      ]);
    }

    // 3C. Recessed Upper-Deck Slate Mechanical Flap Bays
    slateParts.push([
      buildSweptAirfoil([side * 1.62, 0.08, 0.12], 1.22, 0.065, [side * 3.05, 0.01, 0.62], 0.82, 0.05),
    ]);
    frameParts.push([
      buildSweptAirfoil([side * 1.92, 0.09, 0.36], 0.68, 0.045, [side * 2.65, 0.04, 0.58], 0.5, 0.035),
    ]);

    // 3D. Bold, Razor-Sharp BRIGHT YELLOW Wingtip Spike (|x| = 3.75 -> 5.28)
    yellowParts.push([
      buildSweptAirfoil([side * 3.72, 0.08, 0.94], 1.06, 0.088, [side * 5.28, 0.38, 2.15], 0.14, 0.024),
    ]);

    // 3E. Articulated Trailing-Edge Aileron
    const aileronPivot = new THREE.Group();
    aileronPivot.position.set(side * 2.55, -0.02, 1.28);
    const ailGeo = buildSweptAirfoil(
      [-side * 1.05, 0.04, -0.34],
      0.36,
      0.06,
      [side * 1.05, 0.08, 0.34],
      0.26,
      0.042
    );
    const ailMesh = new THREE.Mesh(ailGeo, mats.slateMat);
    ailMesh.matrixAutoUpdate = false;
    ailMesh.updateMatrix();
    aileronPivot.add(ailMesh);
    rollSpinPivot.add(aileronPivot);
    ailerons.push(aileronPivot);
  });

  return ailerons;
}

/**
 * 3-tier hierarchical Star Fox Arwing MK-IV rig (Star Fox Zero / 2026 HD Edition):
 * shipRoot (world pos + decoupled reticles) -> attitudePivot -> rollSpinPivot (isolated barrel roll).
 * Static hull/wing/sponson/frame parts are pre-merged by material to minimize draw calls.
 */
export function createArwingRig(textures = {}) {
  const shipRoot = new THREE.Group();
  const attitudePivot = new THREE.Group();
  const rollSpinPivot = new THREE.Group();
  shipRoot.add(attitudePivot);
  attitudePivot.add(rollSpinPivot);

  const mats = createArwingMaterials(textures);
  const buckets = {
    whiteParts: [],
    blueParts: [],
    slateParts: [],
    yellowParts: [],
    redParts: [],
    frameParts: [],
    cyanParts: [],
  };

  const { canopyMesh, pilotVisor } = buildFuselageAndCanopy(buckets, mats);
  const rudders = buildGDiffuserBlades(rollSpinPivot, buckets, mats);
  const ailerons = buildCrankedMainWings(rollSpinPivot, buckets, mats);

  // Central Octagonal Vectoring Plasma Nozzle + Mach-Diamond Shock Cones
  const nozzlePts = [
    new THREE.Vector2(0.24, 0.0),
    new THREE.Vector2(0.42, 0.12),
    new THREE.Vector2(0.46, 0.36),
    new THREE.Vector2(0.34, 0.58),
    new THREE.Vector2(0.28, 0.58),
  ];
  const nozzleGeo = new THREE.LatheGeometry(nozzlePts, 8);
  nozzleGeo.rotateX(Math.PI / 2);
  buckets.frameParts.push([nozzleGeo, [0, 0.03, 2.08]]);
  buckets.cyanParts.push([new THREE.CircleGeometry(0.27, 16), [0, 0.03, 2.62]]);

  rollSpinPivot.add(mergeStaticParts(buckets.whiteParts, mats.whiteMat));
  rollSpinPivot.add(mergeStaticParts(buckets.blueParts, mats.blueMat));
  rollSpinPivot.add(mergeStaticParts(buckets.slateParts, mats.slateMat));
  rollSpinPivot.add(mergeStaticParts(buckets.yellowParts, mats.yellowTipMat));
  rollSpinPivot.add(mergeStaticParts(buckets.redParts, mats.redTrimMat));
  rollSpinPivot.add(mergeStaticParts(buckets.frameParts, mats.frameMat));
  rollSpinPivot.add(mergeStaticParts(buckets.cyanParts, mats.hdrCyanMat));
  rollSpinPivot.add(pilotVisor, canopyMesh);

  const plumeGroup = new THREE.Group();
  plumeGroup.position.set(0, 0.03, 2.64);
  const outerCone = new THREE.Mesh(new THREE.ConeGeometry(0.29, 2.55, 12, 1, true), mats.hdrMachMat);
  outerCone.rotation.x = Math.PI / 2;
  outerCone.position.z = 1.25;
  outerCone.matrixAutoUpdate = false;
  outerCone.updateMatrix();
  const shockDiamond = new THREE.Mesh(new THREE.OctahedronGeometry(0.19, 0), mats.hdrCyanMat);
  shockDiamond.scale.set(0.78, 0.78, 2.2);
  shockDiamond.position.z = 0.68;
  plumeGroup.add(outerCone, shockDiamond);
  rollSpinPivot.add(plumeGroup);

  const contrailMat = new THREE.MeshBasicMaterial({
    color: SURFACE_HEX.arwingVapor,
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
    trail.position.set(side * 5.22, 0.37, 2.12);
    rollSpinPivot.add(trail);
    return trail;
  });

  const hexGeo = new THREE.CylinderGeometry(3.5, 3.5, 5.4, 6, 1, true);
  hexGeo.rotateX(Math.PI / 2);
  const hexMat = new THREE.MeshBasicMaterial({
    color: hdrColor(FACTION_ENERGY.arwingHexShield),
    wireframe: true,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const rollRibbon = new THREE.Mesh(hexGeo, hexMat);
  rollRibbon.visible = false;
  rollSpinPivot.add(rollRibbon);

  freezeStaticMatrices(rollSpinPivot, [...rudders, ...ailerons, plumeGroup, ...contrails, rollRibbon]);

  // Decoupled 3D Reticles (anchored to shipRoot, never spin on barrel roll)
  const retNearMat = new THREE.LineBasicMaterial({
    color: SURFACE_HEX.reticleNear,
    transparent: true,
    opacity: 0.92,
  });
  const retFarMat = new THREE.LineBasicMaterial({
    color: SURFACE_HEX.reticleFar,
    transparent: true,
    opacity: 0.85,
  });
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
