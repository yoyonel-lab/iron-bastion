import * as THREE from 'three';
import { FACTION_ENERGY, SURFACE_HEX, hdrColor } from '../graphics/palette.js';
import { applyAmbientOcclusion } from '../graphics/materials.js';
import { bakeAssemblyVertexAO, bakeGroupVertexAO } from '../graphics/aoBaker.js';
import {
  buildLoftedHull,
  buildSweptAirfoil,
  mergeColoredGeometry,
  mergeStaticParts,
  freezeStaticMatrices,
} from './loft.js';

/** Matches `SHIP_PART_SPECS[id].shaderIdx` for zero-draw-call GPU part masking & scorch shading. */
export const ARWING_PART_INDEX = Object.freeze({
  core: 0,
  gdiff_l: 1,
  gdiff_r: 2,
  wing_inner_l: 3,
  wing_inner_r: 4,
  wing_tip_l: 5,
  wing_tip_r: 6,
});

const STUB_PARENTS = Object.freeze({
  gdiff_l: 'core',
  gdiff_r: 'core',
  wing_inner_l: 'gdiff_l',
  wing_inner_r: 'gdiff_r',
  wing_tip_l: 'wing_inner_l',
  wing_tip_r: 'wing_inner_r',
});

function applyArwingDamageShader(mat, uPartHealth) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPartHealth = uPartHealth;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aPartId;\nuniform float uPartHealth[7];\nvarying float vPartHealth;'
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nint _pid = int(aPartId + 0.5);\nvPartHealth = uPartHealth[_pid];'
      )
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nif (vPartHealth < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vPartHealth;')
      .replace(
        '#include <opaque_fragment>',
        'if (vPartHealth < 0.0) discard;\nfloat _dmg = clamp(1.0 - vPartHealth, 0.0, 1.0);\nif (_dmg > 0.01) {\n  outgoingLight *= mix(1.0, 0.30, _dmg * 0.85);\n  float _ember = smoothstep(0.50, 0.95, _dmg);\n  outgoingLight += vec3(1.15, 0.34, 0.06) * _ember * 0.45;\n}\n#include <opaque_fragment>'
      );
  };
  // Constant key: GLSL is identical across all Arwing materials; Three.js already hashes maps/type/side.
  mat.customProgramCacheKey = () => 'arwing-part-dmg-v1';
  return mat;
}

function createArwingDepthMaterial(uPartHealth) {
  const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depthMat.onBeforeCompile = (shader) => {
    shader.uniforms.uPartHealth = uPartHealth;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPartId;\nuniform float uPartHealth[7];')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nif (uPartHealth[int(aPartId + 0.5)] < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }'
      );
  };
  depthMat.customProgramCacheKey = () => 'arwing-part-depth-v1';
  return depthMat;
}

function createArwingMaterials(textures = {}, uPartHealth) {
  const whiteOrmh = textures.arwingWhiteOrmhMap || null;
  const blueOrmh = textures.arwingBlueOrmhMap || null;
  const wrapDmg = (mat, suffix) =>
    applyAmbientOcclusion(applyArwingDamageShader(mat, uPartHealth, suffix), { giRole: 1.0 });
  return {
    whiteMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingWhite,
        map: textures.arwingWhiteMap || null,
        aoMap: whiteOrmh,
        aoMapIntensity: 0.88,
        roughness: 0.3,
        metalness: 0.14,
      }),
      'white'
    ),
    blueMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingCobalt,
        map: textures.arwingBlueMap || null,
        aoMap: blueOrmh,
        aoMapIntensity: 0.9,
        emissive: SURFACE_HEX.arwingCobaltEmissive,
        roughness: 0.42,
        metalness: 0.72,
        envMapIntensity: 0.42,
      }),
      'blue'
    ),
    slateMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingSlate,
        roughness: 0.36,
        metalness: 0.42,
      }),
      'slate'
    ),
    yellowTipMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingYellow,
        emissive: SURFACE_HEX.arwingYellowEmissive,
        roughness: 0.25,
        metalness: 0.12,
      }),
      'yellow'
    ),
    redTrimMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingRed,
        emissive: SURFACE_HEX.arwingRedEmissive,
        roughness: 0.3,
        metalness: 0.14,
      }),
      'red'
    ),
    frameMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingDark,
        roughness: 0.36,
        metalness: 0.72,
      }),
      'frame'
    ),
    plainSlateMat: applyAmbientOcclusion(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingSlate,
        roughness: 0.36,
        metalness: 0.42,
      }),
      { giRole: 1.0 }
    ),
    plainBlueMat: applyAmbientOcclusion(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingCobalt,
        map: textures.arwingBlueMap || null,
        aoMap: blueOrmh,
        aoMapIntensity: 0.9,
        emissive: SURFACE_HEX.arwingCobaltEmissive,
        roughness: 0.42,
        metalness: 0.72,
        envMapIntensity: 0.42,
      }),
      { giRole: 1.0 }
    ),
    plainRedMat: applyAmbientOcclusion(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingRed,
        emissive: SURFACE_HEX.arwingRedEmissive,
        roughness: 0.3,
        metalness: 0.14,
      }),
      { giRole: 1.0 }
    ),
    charredStubMat: applyAmbientOcclusion(
      new THREE.MeshStandardMaterial({
        color: 0x161b24,
        emissive: 0x3b1204,
        roughness: 0.85,
        metalness: 0.55,
      }),
      { giRole: 1.0 }
    ),
    stubEmberMat: new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.fbCore) }),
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
    hdrCyanMat: applyArwingDamageShader(
      new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.arwingEngine) }),
      uPartHealth,
      'cyan'
    ),
    plainCyanMat: new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.arwingEngine) }),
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
    mats.plainRedMat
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
    const partId = side < 0 ? ARWING_PART_INDEX.gdiff_l : ARWING_PART_INDEX.gdiff_r;

    // Heavy gunmetal wing-root truss connecting fuselage to G-Diffuser inner wall (stays on core)
    frameParts.push([
      buildSweptAirfoil([side * 0.58, 0.02, -0.35], 1.85, 0.2, [sx, sy, -0.15], 2.05, 0.24),
      null,
      null,
      ARWING_PART_INDEX.core,
    ]);

    // Royal-Blue G-Diffuser Monolith Blade
    blueParts.push([gBladeMonoGeo, [sx, sy, 0], [0, 0, cantRoll], partId]);

    // Mid-flank dark gunmetal accelerator channel on outer face
    frameParts.push([gTrenchGeo, [sx + side * 0.18, sy, 0], [0, 0, cantRoll], partId]);

    // Forward Laser Cannon Barrel + Slate Muzzle Shroud
    frameParts.push([barrelGeo, [sx + side * 0.24, sy + 0.14, -1.75], null, partId]);
    slateParts.push([
      buildLoftedHull([
        { z: -3.1, hw: 0.048, topY: 0.048, chineY: 0.0, botY: -0.048 },
        { z: -2.55, hw: 0.07, topY: 0.07, chineY: 0.0, botY: -0.07 },
      ]),
      [sx + side * 0.24, sy + 0.14, 0],
      null,
      partId,
    ]);

    // Glowing cyan G-Diffuser linear energy strip inside mid-flank channel
    cyanParts.push([
      buildLoftedHull([
        { z: -2.2, hw: 0.024, topY: 0.26, chineY: 0.22, botY: 0.18 },
        { z: 1.15, hw: 0.026, topY: 0.62, chineY: 0.57, botY: 0.52 },
      ]),
      [sx + side * 0.2, sy, 0],
      [0, 0, cantRoll],
      partId,
    ]);

    // Rear G-Diffuser auxiliary thruster collar + cyan plasma core
    frameParts.push([
      buildLoftedHull([
        { z: 2.05, hw: 0.14, topY: 0.16, chineY: 0.02, botY: -0.12 },
        { z: 2.38, hw: 0.11, topY: 0.13, chineY: 0.02, botY: -0.09 },
      ]),
      [sx, sy, 0],
      null,
      partId,
    ]);
    cyanParts.push([new THREE.CircleGeometry(0.095, 12), [sx, sy + 0.02, 2.39], null, partId]);

    // Lateral strafe RCS port collar embedded flush on G-Diffuser outer flank (+0 draw call)
    const sideCollarGeo = new THREE.CylinderGeometry(0.056, 0.072, 0.05, 8);
    frameParts.push([sideCollarGeo, [sx + side * 0.22, sy + 0.05, 0.45], [0, 0, -side * (Math.PI / 2)], partId]);

    // Articulated trailing-edge rudder integrated cleanly into lower-rear G-Diffuser blade
    const rudderPivot = new THREE.Group();
    rudderPivot.position.set(sx + side * 0.12, sy + 0.55, 2.12);
    const rudderGeo = buildLoftedHull([
      { z: -0.16, hw: 0.035, topY: 0.38, chineY: 0.0, botY: -0.32 },
      { z: 0.16, hw: 0.012, topY: 0.26, chineY: 0.0, botY: -0.22 },
    ]);
    const rudderMesh = new THREE.Mesh(rudderGeo, mats.plainBlueMat);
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
    const innerId = side < 0 ? ARWING_PART_INDEX.wing_inner_l : ARWING_PART_INDEX.wing_inner_r;
    const tipId = side < 0 ? ARWING_PART_INDEX.wing_tip_l : ARWING_PART_INDEX.wing_tip_r;

    // 3A. Broad Swept Inner & Mid White Delta-Gull Wing (|x| = 1.22 -> 3.65)
    whiteParts.push([
      buildSweptAirfoil([side * 1.22, 0.04, -0.15], 2.55, 0.22, [side * 2.55, -0.06, 0.28], 1.82, 0.15),
      null,
      null,
      innerId,
    ]);
    whiteParts.push([
      buildSweptAirfoil([side * 2.55, -0.06, 0.28], 1.82, 0.15, [side * 3.75, 0.08, 0.95], 1.05, 0.085),
      null,
      null,
      innerId,
    ]);

    // 3B. 3 Leading-Edge Vortex Sawtooth Strakes welded flush onto the swept wing leading edge
    const strakeSamples = [
      [1.56, 0.014, -0.06, 1.78, -0.002, 0.01, 0.34, 0.055],
      [2.05, -0.022, 0.1, 2.26, -0.038, 0.17, 0.3, 0.048],
      [2.76, -0.036, 0.38, 2.98, -0.01, 0.5, 0.24, 0.038],
    ];
    for (let t = 0; t < strakeSamples.length; t++) {
      const [x0, y0, z0, x1, y1, z1, chord, thick] = strakeSamples[t];
      slateParts.push([
        buildSweptAirfoil(
          [side * x0, y0, z0 - 0.07],
          chord,
          thick,
          [side * x1, y1, z1 - 0.04],
          chord * 0.72,
          thick * 0.75
        ),
        null,
        null,
        innerId,
      ]);
    }

    // 3C. Gull-Conforming Upper-Deck Slate Flap Trim (follows inner + mid gull dihedral cleanly without Z-clipping)
    slateParts.push([
      buildSweptAirfoil([side * 1.5, 0.078, 0.62], 0.96, 0.032, [side * 2.52, -0.012, 0.88], 0.78, 0.026),
      null,
      null,
      innerId,
    ]);
    slateParts.push([
      buildSweptAirfoil([side * 2.52, -0.012, 0.88], 0.78, 0.026, [side * 3.25, 0.056, 1.18], 0.52, 0.02),
      null,
      null,
      innerId,
    ]);
    // Slim gunmetal aileron actuator hinge fairing tucked cleanly along trailing-edge hinge line
    frameParts.push([
      buildSweptAirfoil([side * 1.62, 0.045, 1.48], 0.22, 0.038, [side * 2.52, -0.028, 1.62], 0.18, 0.03),
      null,
      null,
      innerId,
    ]);
    frameParts.push([
      buildSweptAirfoil([side * 2.52, -0.028, 1.62], 0.18, 0.03, [side * 3.32, 0.042, 1.68], 0.14, 0.024),
      null,
      null,
      innerId,
    ]);

    // 3D. Bold, Razor-Sharp BRIGHT YELLOW Wingtip Spike (|x| = 3.75 -> 5.28)
    yellowParts.push([
      buildSweptAirfoil([side * 3.72, 0.08, 0.94], 1.06, 0.088, [side * 5.28, 0.38, 2.15], 0.14, 0.024),
      null,
      null,
      tipId,
    ]);

    // 3D-bis. Recessed Dorsal/Ventral Wing RCS Collars + Leading-Edge Retro-Brake Port (+0 draw call, merged into frameParts)
    const rcsCollarGeo = new THREE.CylinderGeometry(0.062, 0.078, 0.042, 8);
    frameParts.push([rcsCollarGeo, [side * 3.72, 0.125, 1.28], null, innerId]);
    frameParts.push([rcsCollarGeo, [side * 3.72, 0.035, 1.28], [Math.PI, 0, 0], innerId]);
    // Welded flush into swept inner-wing leading edge (LE at |x|=1.92 is y=-0.013, z=+0.076)
    const brakeCollarGeo = new THREE.CylinderGeometry(0.056, 0.078, 0.11, 8);
    frameParts.push([brakeCollarGeo, [side * 1.92, -0.013, 0.12], [-Math.PI / 2, -side * 0.46, 0], innerId]);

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
    const ailMesh = new THREE.Mesh(ailGeo, mats.plainSlateMat);
    ailMesh.matrixAutoUpdate = false;
    ailMesh.updateMatrix();
    aileronPivot.add(ailMesh);
    rollSpinPivot.add(aileronPivot);
    ailerons.push(aileronPivot);
  });

  return ailerons;
}

function buildFractureStubs(rollSpinPivot, mats) {
  const stubs = {};
  const stubGeo = new THREE.DodecahedronGeometry(0.18, 0);
  const emberGeo = new THREE.OctahedronGeometry(0.095, 0);
  const specs = [
    ['gdiff_l', [-1.02, 0.04, 0.35], [1.1, 0.95, 2.4]],
    ['gdiff_r', [1.02, 0.04, 0.35], [1.1, 0.95, 2.4]],
    ['wing_inner_l', [-1.34, 0.04, 0.55], [0.85, 0.65, 2.2]],
    ['wing_inner_r', [1.34, 0.04, 0.55], [0.85, 0.65, 2.2]],
    ['wing_tip_l', [-3.74, 0.09, 1.38], [0.65, 0.42, 1.45]],
    ['wing_tip_r', [3.74, 0.09, 1.38], [0.65, 0.42, 1.45]],
  ];
  for (let i = 0; i < specs.length; i++) {
    const [id, pos, scale] = specs[i];
    const grp = new THREE.Group();
    grp.position.set(pos[0], pos[1], pos[2]);
    const collar = new THREE.Mesh(stubGeo, mats.charredStubMat);
    collar.scale.set(scale[0], scale[1], scale[2]);
    collar.matrixAutoUpdate = false;
    collar.updateMatrix();
    const core = new THREE.Mesh(emberGeo, mats.stubEmberMat);
    core.scale.set(scale[0] * 0.72, scale[1] * 0.72, scale[2] * 0.65);
    core.matrixAutoUpdate = false;
    core.updateMatrix();
    grp.add(collar, core);
    grp.visible = false;
    grp.matrixAutoUpdate = false;
    grp.updateMatrix();
    rollSpinPivot.add(grp);
    stubs[id] = grp;
  }
  return stubs;
}

/**
 * Builds pre-centered, world-scaled (0.68x) vertex-colored BufferGeometries for the 6 detachable
 * Arwing assemblies so detached physical debris matches the exact lofted craft silhouette (1 draw call/chunk).
 */
export function createArwingDebrisGeometries(worldScale = 0.68) {
  const gBladeMonoGeo = buildLoftedHull([
    { z: -3.65, hw: 0.015, topY: -0.02, chineY: -0.05, botY: -0.08, deckFrac: 0.25, keelFrac: 0.25 },
    { z: -2.45, hw: 0.16, topY: 0.34, chineY: 0.02, botY: -0.26, deckFrac: 0.22, keelFrac: 0.28 },
    { z: -0.95, hw: 0.25, topY: 0.82, chineY: 0.06, botY: -0.5, deckFrac: 0.2, keelFrac: 0.24 },
    { z: 0.55, hw: 0.24, topY: 1.34, chineY: 0.1, botY: -0.64, deckFrac: 0.18, keelFrac: 0.22 },
    { z: 1.88, hw: 0.16, topY: 1.78, chineY: 0.16, botY: -0.34, deckFrac: 0.16, keelFrac: 0.24 },
    { z: 2.38, hw: 0.05, topY: 0.34, chineY: 0.02, botY: -0.1, deckFrac: 0.25, keelFrac: 0.35 },
  ]);
  const barrelGeo = new THREE.CylinderGeometry(0.042, 0.058, 2.45, 8);
  barrelGeo.rotateX(Math.PI / 2);

  const geos = {};
  for (const side of [-1, 1]) {
    const suf = side < 0 ? 'l' : 'r';
    const cantRoll = -side * 0.22;

    const gdiffGeo = mergeColoredGeometry([
      [gBladeMonoGeo, SURFACE_HEX.arwingCobalt, [0, 0, 0], [0, 0, cantRoll]],
      [barrelGeo, SURFACE_HEX.arwingDark, [side * 0.24, 0.14, -1.75]],
    ]);
    gdiffGeo.scale(worldScale, worldScale, worldScale);
    geos[`gdiff_${suf}`] = gdiffGeo;

    const innerGeo = mergeColoredGeometry([
      [
        buildSweptAirfoil([side * 1.22, 0.04, -0.15], 2.55, 0.22, [side * 2.55, -0.06, 0.28], 1.82, 0.15),
        SURFACE_HEX.arwingWhite,
        [-side * 2.4, 0, -0.35],
      ],
      [
        buildSweptAirfoil([side * 2.55, -0.06, 0.28], 1.82, 0.15, [side * 3.75, 0.08, 0.95], 1.05, 0.085),
        SURFACE_HEX.arwingWhite,
        [-side * 2.4, 0, -0.35],
      ],
      [
        buildSweptAirfoil([side * 1.5, 0.078, 0.62], 0.96, 0.032, [side * 2.52, -0.012, 0.88], 0.78, 0.026),
        SURFACE_HEX.arwingSlate,
        [-side * 2.4, 0, -0.35],
      ],
      [
        buildSweptAirfoil([side * 2.52, -0.012, 0.88], 0.78, 0.026, [side * 3.25, 0.056, 1.18], 0.52, 0.02),
        SURFACE_HEX.arwingSlate,
        [-side * 2.4, 0, -0.35],
      ],
    ]);
    innerGeo.scale(worldScale, worldScale, worldScale);
    geos[`wing_inner_${suf}`] = innerGeo;

    const tipGeo = mergeColoredGeometry([
      [
        buildSweptAirfoil([side * 3.72, 0.08, 0.94], 1.06, 0.088, [side * 5.28, 0.38, 2.15], 0.14, 0.024),
        SURFACE_HEX.arwingYellow,
        [-side * 4.4, -0.22, -1.45],
      ],
    ]);
    tipGeo.scale(worldScale, worldScale, worldScale);
    geos[`wing_tip_${suf}`] = tipGeo;
  }
  gBladeMonoGeo.dispose();
  barrelGeo.dispose();
  for (const geo of Object.values(geos))
    bakeAssemblyVertexAO([geo], { radius: 1.6, strength: 1.35, hemiWeight: 0.25 });
  return geos;
}

const ROLL_VORTEX_DISC_VERT = /* glsl */ `
  varying vec2 vLocalPos;
  void main() {
    vLocalPos = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const ROLL_VORTEX_DISC_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uProgress;
  uniform float uOpacity;
  uniform float uRollDir;
  uniform float uDeflectFlash;
  uniform vec3 uColorInner;
  uniform vec3 uColorOuter;
  varying vec2 vLocalPos;

  void main() {
    float r = length(vLocalPos);
    float rn = clamp((r - 0.95) / 4.35, 0.0, 1.0);
    if (rn <= 0.001 || rn >= 0.999) discard;

    float ang = atan(vLocalPos.y, vLocalPos.x);
    float spin = uTime * 19.0 * uRollDir + uProgress * 12.56637 * uRollDir;
    float a2 = ang - spin;
    float a3 = ang - spin * 1.45 + rn * 2.6 * uRollDir;

    // Twin wing-sweep motion-blur arcs + fine aerodynamic slipstream harmonics
    float wingBlur = 0.52 + 0.48 * cos(a2 * 2.0);
    float streakFine = 0.55 + 0.45 * sin(a3 * 3.0 + sin(rn * 12.0));
    float arcMask = mix(wingBlur, wingBlur * streakFine, 0.55);

    // Delicate translucent concentric motion-blur arcs (sub-bloom unless deflecting)
    float ring1 = exp(-pow((rn - 0.30) / 0.065, 2.0)) * 0.42;
    float ring2 = exp(-pow((rn - 0.62) / 0.075, 2.0)) * 0.68;
    float ring3 = exp(-pow((rn - 0.86) / 0.055, 2.0)) * 0.92;
    float outerHair = exp(-pow((rn - 0.93) / 0.028, 2.0)) * 0.65;

    float edgeFade = smoothstep(0.0, 0.14, rn) * (1.0 - smoothstep(0.88, 1.0, rn));
    float density = ((ring1 + ring2 + ring3) * (0.28 + 0.72 * arcMask) + outerHair * (0.35 + 0.65 * wingBlur)) * edgeFade;

    vec3 col = mix(uColorInner, uColorOuter, smoothstep(0.18, 0.86, rn));
    col += vec3(0.75, 0.95, 1.0) * (uDeflectFlash * 1.65);
    float alpha = clamp(density * (0.26 + uDeflectFlash * 0.58) * uOpacity, 0.0, 1.0);
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

const ROLL_VORTEX_SHROUD_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = -mvPos.xyz;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const ROLL_VORTEX_SHROUD_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uProgress;
  uniform float uOpacity;
  uniform float uRollDir;
  uniform float uDeflectFlash;
  uniform float uPhaseMode;
  uniform vec3 uColorInner;
  uniform vec3 uColorOuter;
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;

  void main() {
    vec3 n = normalize(vNormalView);
    vec3 v = normalize(vViewPos);
    float fresnel = pow(1.0 - abs(dot(n, v)), 1.55);
    float axialFade = smoothstep(0.0, 0.22, vUv.y) * (1.0 - smoothstep(0.76, 1.0, vUv.y));

    // Mode 0: wispy aerodynamic slipstream + subtle grazing Fresnel rim
    float spiral = vUv.x * 6.2831853 * 2.0 - vUv.y * 5.2 * uRollDir - uTime * 18.0 * uRollDir - uProgress * 9.0 * uRollDir;
    float bands = smoothstep(0.32, 0.94, 0.5 + 0.5 * sin(spiral));
    float fineStreaks = 0.45 + 0.55 * sin(vUv.x * 6.2831853 * 6.0 + vUv.y * 8.0 * uRollDir - uTime * 24.0 * uRollDir);
    float rollMask = (0.06 + 0.42 * bands * fineStreaks + 0.52 * fresnel) * axialFade;

    // Mode 1: calm protective energy pulse during phaseInvulnTimer
    float grid = 0.5 + 0.5 * sin(vUv.x * 6.2831853 * 6.0 + uTime * 2.2) * sin(vUv.y * 18.85);
    float phaseMask = (0.14 + 0.28 * grid + 0.55 * fresnel) * axialFade;

    float mask = mix(rollMask, phaseMask, uPhaseMode);
    vec3 col = mix(uColorOuter, uColorInner, clamp(fresnel + uDeflectFlash * 0.6, 0.0, 1.0));
    col += vec3(0.65, 0.92, 1.0) * (uDeflectFlash * 1.45);
    float alpha = clamp(mask * (0.24 + uDeflectFlash * 0.52) * uOpacity, 0.0, 1.0);
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

function buildBarrelRollVortex(attitudePivot) {
  const uniforms = {
    uTime: { value: 0 },
    uProgress: { value: 0 },
    uOpacity: { value: 0 },
    uRollDir: { value: 1 },
    uDeflectFlash: { value: 0 },
    uPhaseMode: { value: 0 },
    uColorInner: { value: new THREE.Color(0.55, 0.88, 1.0) },
    uColorOuter: { value: new THREE.Color(0.24, 0.74, 0.98) },
  };

  const discMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: ROLL_VORTEX_DISC_VERT,
    fragmentShader: ROLL_VORTEX_DISC_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  discMat.customProgramCacheKey = () => 'arwing-roll-vortex-disc-v1';

  const shroudMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: ROLL_VORTEX_SHROUD_VERT,
    fragmentShader: ROLL_VORTEX_SHROUD_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  shroudMat.customProgramCacheKey = () => 'arwing-roll-vortex-shroud-v1';

  const discGeo = new THREE.RingGeometry(0.95, 5.3, 36, 1);
  const disc = new THREE.Mesh(discGeo, discMat);
  disc.position.set(0, 0.05, 0.72);

  const shroudGeo = new THREE.CylinderGeometry(3.45, 4.35, 6.2, 28, 1, true);
  shroudGeo.rotateX(Math.PI / 2);
  const shroud = new THREE.Mesh(shroudGeo, shroudMat);
  shroud.position.set(0, 0.04, 0.6);

  const group = new THREE.Group();
  group.visible = false;
  group.add(disc, shroud);
  attitudePivot.add(group);

  return { group, disc, shroud, discMat, shroudMat, uniforms };
}

/**
 * SSOT 6-DOF RCS propulsion ports in `rollSpinPivot` local space:
 * 0-3 wing roll/vertical jets, 4-5 lateral strafe jets, 6-7 forward retro-brake jets, 8-9 G-Diffuser boost jets.
 */
export const RCS_JET_SPECS = Object.freeze([
  Object.freeze({
    id: 'L_UP',
    origin: [-3.72, 0.145, 1.28],
    dir: [0, 1, 0],
    wingPart: 'wing_inner_l',
    lenMul: 1.0,
    radMul: 1.0,
  }),
  Object.freeze({
    id: 'L_DN',
    origin: [-3.72, 0.015, 1.28],
    dir: [0, -1, 0],
    wingPart: 'wing_inner_l',
    lenMul: 1.0,
    radMul: 1.0,
  }),
  Object.freeze({
    id: 'R_UP',
    origin: [3.72, 0.145, 1.28],
    dir: [0, 1, 0],
    wingPart: 'wing_inner_r',
    lenMul: 1.0,
    radMul: 1.0,
  }),
  Object.freeze({
    id: 'R_DN',
    origin: [3.72, 0.015, 1.28],
    dir: [0, -1, 0],
    wingPart: 'wing_inner_r',
    lenMul: 1.0,
    radMul: 1.0,
  }),
  Object.freeze({
    id: 'SIDE_L',
    origin: [-1.36, 0.09, 0.45],
    dir: [-1, 0, 0],
    wingPart: 'gdiff_l',
    lenMul: 0.92,
    radMul: 0.92,
  }),
  Object.freeze({
    id: 'SIDE_R',
    origin: [1.36, 0.09, 0.45],
    dir: [1, 0, 0],
    wingPart: 'gdiff_r',
    lenMul: 0.92,
    radMul: 0.92,
  }),
  Object.freeze({
    id: 'BRAKE_L',
    origin: [-1.92, -0.013, 0.06],
    dir: [-0.46, 0.08, -0.884],
    wingPart: 'wing_inner_l',
    lenMul: 1.65,
    radMul: 1.22,
  }),
  Object.freeze({
    id: 'BRAKE_R',
    origin: [1.92, -0.013, 0.06],
    dir: [0.46, 0.08, -0.884],
    wingPart: 'wing_inner_r',
    lenMul: 1.65,
    radMul: 1.22,
  }),
  Object.freeze({
    id: 'BOOST_L',
    origin: [-1.12, 0.07, 2.4],
    dir: [-0.14, 0.0, 0.99],
    wingPart: 'gdiff_l',
    lenMul: 2.05,
    radMul: 1.38,
  }),
  Object.freeze({
    id: 'BOOST_R',
    origin: [1.12, 0.07, 2.4],
    dir: [0.14, 0.0, 0.99],
    wingPart: 'gdiff_r',
    lenMul: 2.05,
    radMul: 1.38,
  }),
]);

const RCS_JET_VERT = /* glsl */ `
  attribute float aJetIdx;
  attribute vec3 aJetOrigin;
  attribute vec3 aJetAxis;
  attribute float aJetLayer;
  uniform float uJetPower[10];
  uniform float uTime;
  varying vec2 vUv;
  varying float vPower;
  varying float vLayer;
  varying vec3 vNormalView;
  varying vec3 vViewPos;

  float pickJetPower(float idx) {
    if (idx < 0.5) return uJetPower[0];
    if (idx < 1.5) return uJetPower[1];
    if (idx < 2.5) return uJetPower[2];
    if (idx < 3.5) return uJetPower[3];
    if (idx < 4.5) return uJetPower[4];
    if (idx < 5.5) return uJetPower[5];
    if (idx < 6.5) return uJetPower[6];
    if (idx < 7.5) return uJetPower[7];
    if (idx < 8.5) return uJetPower[8];
    return uJetPower[9];
  }

  void main() {
    vUv = uv;
    vLayer = aJetLayer;
    float pwr = pickJetPower(aJetIdx);
    vPower = pwr;
    vec3 localOff = position - aJetOrigin;
    vec3 pos = aJetOrigin;
    if (pwr > 0.005) {
      float flutter = 1.0 + 0.09 * sin(uTime * 86.0 + aJetIdx * 2.3 + uv.y * 5.0);
      float lenScale = (0.58 + pwr * 1.95) * flutter;
      float radScale = (0.72 + pwr * 0.48) * (1.0 + 0.04 * (flutter - 1.0));
      float axial = dot(localOff, aJetAxis);
      vec3 radial = localOff - aJetAxis * axial;
      pos += aJetAxis * (axial * lenScale) + radial * radScale;
    }
    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    vViewPos = -mvPos.xyz;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const RCS_JET_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  varying float vPower;
  varying float vLayer;
  varying vec3 vNormalView;
  varying vec3 vViewPos;

  void main() {
    if (vPower <= 0.005) discard;
    vec3 n = normalize(vNormalView);
    vec3 v = normalize(vViewPos);
    float facing = pow(clamp(abs(dot(n, v)), 0.0, 1.0), 0.72);
    float angleMask = mix(facing, mix(0.48, 1.0, facing), vLayer);
    float y = vUv.y;

    float nozzleFade = smoothstep(0.0, 0.09, y);
    float tipFade = 1.0 - smoothstep(0.32, 1.0, y);
    float stream = 0.62 + 0.38 * sin(vUv.x * 18.849556 + sin(y * 10.0) * 0.9 - uTime * 34.0);
    float mach = 0.68 + 0.32 * cos(y * 25.1327 - uTime * 62.0);

    // Cold ionized plasma/air jet (cyan-white, never orange/fire so damage embers remain unambiguous)
    vec3 coreCol = vec3(0.92, 0.98, 1.0);
    vec3 plumeCol = mix(vec3(0.58, 0.90, 1.0), vec3(0.18, 0.68, 0.98), smoothstep(0.08, 0.78, y));
    vec3 col = mix(plumeCol, coreCol, clamp(vLayer * 0.85 + (1.0 - smoothstep(0.0, 0.28, y)) * 0.65, 0.0, 1.0));

    float density = mix(stream * 0.56, mach * 0.95, vLayer) * nozzleFade * tipFade * angleMask;
    float alpha = clamp(density * (0.42 + vPower * 0.58) * vPower, 0.0, 1.0);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col * alpha * (0.95 + vLayer * 0.38), alpha);
  }
`;

const _rcsUp = new THREE.Vector3(0, 1, 0);
const _rcsFlipAxis = new THREE.Vector3(1, 0, 0);
const _rcsDirVec = new THREE.Vector3();
const _rcsQuat = new THREE.Quaternion();
const _rcsMat = new THREE.Matrix4();

function appendRcsCone(target, coneGeo, spec, jetIdx, layerVal) {
  const g = coneGeo.clone();
  g.scale(spec.radMul || 1, spec.lenMul || 1, spec.radMul || 1);
  _rcsDirVec.set(spec.dir[0], spec.dir[1], spec.dir[2]).normalize();
  if (_rcsDirVec.y < -0.999) _rcsQuat.setFromAxisAngle(_rcsFlipAxis, Math.PI);
  else _rcsQuat.setFromUnitVectors(_rcsUp, _rcsDirVec);
  _rcsMat.makeRotationFromQuaternion(_rcsQuat);
  g.applyMatrix4(_rcsMat);
  g.translate(spec.origin[0], spec.origin[1], spec.origin[2]);
  const nonIdx = g.index ? g.toNonIndexed() : g;
  const pos = nonIdx.attributes.position.array;
  const uv = nonIdx.attributes.uv.array;
  const norm = nonIdx.attributes.normal.array;
  const vCount = pos.length / 3;
  for (let i = 0; i < vCount; i++) {
    target.pos.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    target.norm.push(norm[i * 3], norm[i * 3 + 1], norm[i * 3 + 2]);
    target.uv.push(uv[i * 2], uv[i * 2 + 1]);
    target.jetIdx.push(jetIdx);
    target.jetOrigin.push(spec.origin[0], spec.origin[1], spec.origin[2]);
    target.jetAxis.push(_rcsDirVec.x, _rcsDirVec.y, _rcsDirVec.z);
    target.jetLayer.push(layerVal);
  }
  g.dispose();
  if (nonIdx !== g) nonIdx.dispose();
}

function buildWingRcsThrusters(rollSpinPivot) {
  // CylinderGeometry(topR, bottomR, h): bottom (y=0 after translate) = tight nozzle throat, top (y=1) = flared blast
  const outerCone = new THREE.CylinderGeometry(0.26, 0.042, 1.0, 10, 1, true);
  outerCone.translate(0, 0.5, 0);
  const innerCore = new THREE.CylinderGeometry(0.088, 0.028, 0.54, 8, 1, true);
  innerCore.translate(0, 0.27, 0);

  const acc = { pos: [], norm: [], uv: [], jetIdx: [], jetOrigin: [], jetAxis: [], jetLayer: [] };
  for (let i = 0; i < RCS_JET_SPECS.length; i++) {
    const spec = RCS_JET_SPECS[i];
    appendRcsCone(acc, outerCone, spec, i, 0);
    appendRcsCone(acc, innerCore, spec, i, 1);
  }
  outerCone.dispose();
  innerCore.dispose();

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(acc.norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uv, 2));
  geo.setAttribute('aJetIdx', new THREE.Float32BufferAttribute(acc.jetIdx, 1));
  geo.setAttribute('aJetOrigin', new THREE.Float32BufferAttribute(acc.jetOrigin, 3));
  geo.setAttribute('aJetAxis', new THREE.Float32BufferAttribute(acc.jetAxis, 3));
  geo.setAttribute('aJetLayer', new THREE.Float32BufferAttribute(acc.jetLayer, 1));
  geo.computeBoundingSphere();

  const powerArr = new Float32Array(RCS_JET_SPECS.length);
  const uniforms = {
    uJetPower: { value: powerArr },
    uTime: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: RCS_JET_VERT,
    fragmentShader: RCS_JET_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => 'arwing-wing-rcs-jets-v2';

  const mesh = new THREE.Mesh(geo, mat);
  mesh.visible = false;
  mesh.frustumCulled = false;
  rollSpinPivot.add(mesh);
  return { mesh, mat, uniforms, powerArr, specs: RCS_JET_SPECS };
}

/**
 * 3-tier hierarchical Star Fox Arwing MK-IV rig (Star Fox Zero / 2026 HD Edition):
 * shipRoot (world pos + decoupled reticles) -> attitudePivot -> rollSpinPivot (isolated barrel roll).
 * Static hull/wing/sponson/frame parts are pre-merged by material with GPU `aPartId` masking (+0 draw calls).
 */
export function createArwingRig(textures = {}) {
  const shipRoot = new THREE.Group();
  const attitudePivot = new THREE.Group();
  const rollSpinPivot = new THREE.Group();
  shipRoot.add(attitudePivot);
  attitudePivot.add(rollSpinPivot);

  const partHealthArr = new Float32Array([1, 1, 1, 1, 1, 1, 1]);
  const partHealthUniform = { value: partHealthArr };
  const partDepthMat = createArwingDepthMaterial(partHealthUniform);

  const mats = createArwingMaterials(textures, partHealthUniform);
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
  buckets.frameParts.push([nozzleGeo, [0, 0.03, 2.08], null, ARWING_PART_INDEX.core]);
  buckets.cyanParts.push([new THREE.CircleGeometry(0.27, 16), [0, 0.03, 2.62], null, ARWING_PART_INDEX.core]);

  // Preserve exact first-9 child order [white..cyan, pilotVisor, canopyMesh] for ThreeArwingInspector CAD explode
  const mergedSpecs = [
    [buckets.whiteParts, mats.whiteMat],
    [buckets.blueParts, mats.blueMat],
    [buckets.slateParts, mats.slateMat],
    [buckets.yellowParts, mats.yellowTipMat],
    [buckets.redParts, mats.redTrimMat],
    [buckets.frameParts, mats.frameMat],
    [buckets.cyanParts, mats.hdrCyanMat],
  ];
  // Temporarily remove articulated children so merged buckets occupy indices 0..6
  for (let i = 0; i < rudders.length; i++) rollSpinPivot.remove(rudders[i]);
  for (let i = 0; i < ailerons.length; i++) rollSpinPivot.remove(ailerons[i]);
  for (let i = 0; i < mergedSpecs.length; i++) {
    const mesh = mergeStaticParts(mergedSpecs[i][0], mergedSpecs[i][1], { withPartId: true });
    mesh.customDepthMaterial = partDepthMat;
    rollSpinPivot.add(mesh);
  }
  rollSpinPivot.add(pilotVisor, canopyMesh);
  for (let i = 0; i < rudders.length; i++) rollSpinPivot.add(rudders[i]);
  for (let i = 0; i < ailerons.length; i++) rollSpinPivot.add(ailerons[i]);
  bakeGroupVertexAO(rollSpinPivot, { radius: 2.2, strength: 1.6, minAo: 0.3, hemiWeight: 0.35 });

  const fractureStubs = buildFractureStubs(rollSpinPivot, mats);

  const plumeGroup = new THREE.Group();
  plumeGroup.position.set(0, 0.03, 2.64);
  const outerCone = new THREE.Mesh(new THREE.ConeGeometry(0.29, 2.55, 12, 1, true), mats.hdrMachMat);
  outerCone.rotation.x = Math.PI / 2;
  outerCone.position.z = 1.25;
  outerCone.matrixAutoUpdate = false;
  outerCone.updateMatrix();
  const shockDiamond = new THREE.Mesh(new THREE.OctahedronGeometry(0.19, 0), mats.plainCyanMat);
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

  const rcsThrusters = buildWingRcsThrusters(rollSpinPivot);
  const rollVortex = buildBarrelRollVortex(attitudePivot);
  const rollRibbon = rollVortex.group;
  const hexMat = rollVortex.shroudMat;

  freezeStaticMatrices(rollSpinPivot, [...rudders, ...ailerons, plumeGroup, ...contrails, rcsThrusters.mesh]);

  function syncDamageVisuals(shipDamage) {
    const parts = shipDamage?.parts;
    if (!parts) {
      partHealthArr.fill(1);
      for (let i = 0; i < 2; i++) {
        ailerons[i].visible = true;
        rudders[i].visible = true;
        contrails[i].visible = true;
      }
      for (const id of Object.keys(fractureStubs)) fractureStubs[id].visible = false;
      return;
    }
    for (const [id, idx] of Object.entries(ARWING_PART_INDEX)) {
      const rec = parts[id];
      partHealthArr[idx] = !rec ? 1 : rec.detached ? -1 : Math.max(0, Math.min(1, rec.hp / rec.maxHp));
    }
    ailerons[0].visible = !parts.wing_inner_l?.detached;
    ailerons[1].visible = !parts.wing_inner_r?.detached;
    rudders[0].visible = !parts.gdiff_l?.detached;
    rudders[1].visible = !parts.gdiff_r?.detached;
    contrails[0].visible = !parts.wing_tip_l?.detached;
    contrails[1].visible = !parts.wing_tip_r?.detached;
    for (const [id, stub] of Object.entries(fractureStubs)) {
      const parentId = STUB_PARENTS[id];
      stub.visible = Boolean(parts[id]?.detached && (!parentId || !parts[parentId]?.detached));
    }
  }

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
    rollVortex,
    rcsThrusters,
    hexMat,
    reticleNear,
    reticleFar,
    partHealthArr,
    fractureStubs,
    syncDamageVisuals,
  };
}
