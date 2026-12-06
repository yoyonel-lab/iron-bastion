import * as THREE from 'three';
import { FACTION_ENERGY, SURFACE_HEX, hdrColor } from '../graphics/palette.js';
import { resolveArwingLivery } from '../core/arwingLiveries.js';
import { applyAmbientOcclusion } from '../graphics/materials.js';
import { bakeAssemblyVertexAO, bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { SHIP_EXPLO_LIGHT_FRAG_PARS, bindShipExploLightUniforms } from '../graphics/pyroVfx.js';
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

/**
 * Injects PBR-aware dynamic pyrotechnic explosion reflections onto AO-wrapped Arwing hull materials.
 * Reuses `vStaticShadowPos` and `vStaticShadowNorm` already emitted by `applyAmbientOcclusion` (0 extra varyings).
 */
function applyShipHullExploReflection(mat, cacheKey) {
  const prevCompile = Object.prototype.hasOwnProperty.call(mat, 'onBeforeCompile') ? mat.onBeforeCompile : null;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(mat, shader, renderer);
    bindShipExploLightUniforms(shader.uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${SHIP_EXPLO_LIGHT_FRAG_PARS}`)
      .replace(
        'vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;',
        `reflectedLight.directSpecular += evalShipExploPbrLight(
          vStaticShadowPos,
          normalize(vStaticShadowNorm),
          normalize(cameraPosition - vStaticShadowPos),
          material.diffuseColor,
          material.metalness,
          material.roughness,
          ambientOcclusion
        );
        vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;`
      );
  };
  mat.customProgramCacheKey = () => cacheKey;
  return mat;
}

/** Injects clearcoat specular pyrotechnic reflections onto the Arwing canopy (`glassMat`). */
function applyCanopyExploReflection(mat) {
  mat.onBeforeCompile = (shader) => {
    bindShipExploLightUniforms(shader.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCanopyWPos;\nvarying vec3 vCanopyWN;')
      .replace(
        '#include <beginnormal_vertex>',
        '#include <beginnormal_vertex>\nvCanopyWN = normalize(mat3(modelMatrix) * objectNormal);'
      )
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvCanopyWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vCanopyWPos;\nvarying vec3 vCanopyWN;\n${SHIP_EXPLO_LIGHT_FRAG_PARS}`
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight += evalShipExploPbrLight(
          vCanopyWPos,
          normalize(vCanopyWN),
          normalize(cameraPosition - vCanopyWPos),
          vec3(0.06),
          0.18,
          0.06,
          1.0
        ) * 1.15;
        #include <opaque_fragment>`
      );
  };
  mat.customProgramCacheKey = () => 'arwing-canopy-explo-v1';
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
    applyShipHullExploReflection(
      applyAmbientOcclusion(applyArwingDamageShader(mat, uPartHealth, suffix)),
      'arwing-part-dmg-v2-explo-v1'
    );
  return {
    whiteMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: 0xeef3fa,
        map: textures.arwingWhiteMap || null,
        aoMap: whiteOrmh,
        roughnessMap: whiteOrmh,
        aoMapIntensity: 0.72,
        roughness: 0.24,
        metalness: 0.22,
        envMapIntensity: 1.05,
      }),
      'white'
    ),
    blueMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: 0x1640c4,
        map: textures.arwingBlueMap || null,
        aoMap: blueOrmh,
        roughnessMap: blueOrmh,
        aoMapIntensity: 0.85,
        emissive: 0x05144a,
        roughness: 0.26,
        metalness: 0.78,
        envMapIntensity: 1.0,
      }),
      'blue'
    ),
    slateMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: 0x738298,
        roughness: 0.3,
        metalness: 0.62,
        envMapIntensity: 0.8,
      }),
      'slate'
    ),
    yellowTipMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingYellow,
        emissive: 0x553c00,
        roughness: 0.24,
        metalness: 0.18,
      }),
      'yellow'
    ),
    redTrimMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingRed,
        emissive: SURFACE_HEX.arwingRedEmissive,
        roughness: 0.28,
        metalness: 0.2,
      }),
      'red'
    ),
    frameMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: 0x1a202c,
        roughness: 0.28,
        metalness: 0.84,
        envMapIntensity: 0.9,
      }),
      'frame'
    ),
    plainSlateMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingSlate,
        roughness: 0.36,
        metalness: 0.42,
      }),
      'plainSlate'
    ),
    plainBlueMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingCobalt,
        map: textures.arwingBlueMap || null,
        aoMap: blueOrmh,
        roughnessMap: blueOrmh,
        aoMapIntensity: 0.9,
        emissive: SURFACE_HEX.arwingCobaltEmissive,
        roughness: 0.42,
        metalness: 0.72,
        envMapIntensity: 0.56,
      }),
      'plainBlue'
    ),
    plainRedMat: wrapDmg(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.arwingRed,
        emissive: SURFACE_HEX.arwingRedEmissive,
        roughness: 0.3,
        metalness: 0.14,
      }),
      'plainRed'
    ),
    charredStubMat: applyAmbientOcclusion(
      new THREE.MeshStandardMaterial({
        color: 0x161b24,
        emissive: 0x3b1204,
        roughness: 0.85,
        metalness: 0.55,
      })
    ),
    stubEmberMat: new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.fbCore) }),
    glassMat: applyCanopyExploReflection(
      new THREE.MeshPhysicalMaterial({
        color: SURFACE_HEX.arwingGlass,
        roughness: 0.06,
        metalness: 0.14,
        clearcoat: 1.0,
        clearcoatRoughness: 0.04,
        envMapIntensity: 1.6,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      })
    ),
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

/** Appends discrete overlapping titanium vectoring exhaust petals around a thruster nozzle exit. */
function appendThrusterPetals(frameParts, slateParts, cx, cy, zStart, radius, petalLen, count, partId) {
  const petalGeo = buildLoftedHull([
    { z: 0.0, hw: ((Math.PI * radius) / count) * 0.82, topY: 0.032, chineY: 0.012, botY: -0.022, deckFrac: 0.72 },
    {
      z: petalLen * 0.55,
      hw: ((Math.PI * radius) / count) * 0.72,
      topY: 0.024,
      chineY: 0.008,
      botY: -0.018,
      deckFrac: 0.68,
    },
    {
      z: petalLen,
      hw: ((Math.PI * radius) / count) * 0.46,
      topY: 0.012,
      chineY: 0.0,
      botY: -0.012,
      deckFrac: 0.6,
    },
  ]);
  const collarRing = new THREE.CylinderGeometry(
    radius * 1.08,
    radius * 1.15,
    0.14,
    Math.max(14, count * 2),
    1,
    false
  );
  collarRing.rotateX(Math.PI / 2);
  slateParts.push([collarRing, [cx, cy, zStart - 0.05], null, partId]);
  for (let i = 0; i < count; i++) {
    const ang = (i / count) * Math.PI * 2;
    const px = cx + Math.cos(ang) * radius;
    const py = cy + Math.sin(ang) * radius;
    // Rotate petal tangent to ring and cant slightly inward toward exhaust axis
    const rotZ = ang - Math.PI / 2;
    frameParts.push([petalGeo, [px, py, zStart], [0.11, 0, rotZ], partId]);
  }
}

function buildFuselageAndCanopy(buckets, mats) {
  const { whiteParts, slateParts, frameParts, redParts, yellowParts, cyanParts } = buckets;

  // 1A. High-Definition Metallic Slate Needle Nose-Cone Tip (z = -6.05 -> -4.30)
  slateParts.push([
    buildLoftedHull([
      { z: -6.05, hw: 0.01, topY: -0.05, chineY: -0.06, botY: -0.07, deckFrac: 0.34, keelFrac: 0.34 },
      { z: -5.45, hw: 0.085, topY: 0.0, chineY: -0.04, botY: -0.08, deckFrac: 0.36, keelFrac: 0.38 },
      { z: -4.85, hw: 0.17, topY: 0.06, chineY: -0.02, botY: -0.1, deckFrac: 0.38, keelFrac: 0.42 },
      { z: -4.3, hw: 0.25, topY: 0.13, chineY: 0.0, botY: -0.13, deckFrac: 0.4, keelFrac: 0.44 },
    ]),
  ]);

  // 1B. Sculpted 10-Station Stealth-Interceptor White Fuselage (z = -4.30 -> +2.32)
  whiteParts.push([
    buildLoftedHull([
      { z: -4.3, hw: 0.25, topY: 0.13, chineY: 0.0, botY: -0.13, deckFrac: 0.4, keelFrac: 0.44 },
      { z: -3.55, hw: 0.36, topY: 0.2, chineY: 0.02, botY: -0.17, deckFrac: 0.4, keelFrac: 0.46 },
      { z: -2.7, hw: 0.48, topY: 0.29, chineY: 0.05, botY: -0.22, deckFrac: 0.42, keelFrac: 0.48 },
      { z: -1.85, hw: 0.6, topY: 0.38, chineY: 0.07, botY: -0.27, deckFrac: 0.42, keelFrac: 0.5 },
      { z: -1.05, hw: 0.69, topY: 0.45, chineY: 0.09, botY: -0.31, deckFrac: 0.44, keelFrac: 0.52 },
      { z: -0.25, hw: 0.72, topY: 0.48, chineY: 0.1, botY: -0.33, deckFrac: 0.46, keelFrac: 0.52 },
      { z: 0.55, hw: 0.68, topY: 0.46, chineY: 0.08, botY: -0.31, deckFrac: 0.46, keelFrac: 0.5 },
      { z: 1.25, hw: 0.62, topY: 0.42, chineY: 0.06, botY: -0.29, deckFrac: 0.48, keelFrac: 0.48 },
      { z: 1.85, hw: 0.53, topY: 0.37, chineY: 0.05, botY: -0.26, deckFrac: 0.5, keelFrac: 0.48 },
      { z: 2.32, hw: 0.42, topY: 0.31, chineY: 0.04, botY: -0.22, deckFrac: 0.52, keelFrac: 0.5 },
    ]),
  ]);

  // 1C. Raised Dorsal Centerline Ridge + Recessed Slate Sensor Trench
  whiteParts.push([
    buildLoftedHull([
      { z: -4.3, hw: 0.055, topY: 0.17, chineY: 0.14, botY: 0.1, deckFrac: 0.52 },
      { z: -3.05, hw: 0.125, topY: 0.31, chineY: 0.26, botY: 0.2, deckFrac: 0.52 },
      { z: -1.82, hw: 0.175, topY: 0.43, chineY: 0.38, botY: 0.32, deckFrac: 0.52 },
    ]),
  ]);
  slateParts.push([
    buildLoftedHull([
      { z: -4.15, hw: 0.03, topY: 0.185, chineY: 0.17, botY: 0.15 },
      { z: -1.9, hw: 0.056, topY: 0.445, chineY: 0.42, botY: 0.39 },
    ]),
  ]);

  // 1D. Sculpted Multi-Tier Dorsal Armor Spine + Recessed Dark Rear Spine Vent (matches Pics center cowl!)
  whiteParts.push([
    buildLoftedHull([
      { z: 0.25, hw: 0.38, topY: 0.84, chineY: 0.59, botY: 0.38, deckFrac: 0.38 },
      { z: 0.72, hw: 0.43, topY: 0.88, chineY: 0.61, botY: 0.39, deckFrac: 0.36 },
      { z: 1.28, hw: 0.41, topY: 0.82, chineY: 0.58, botY: 0.36, deckFrac: 0.38 },
      { z: 1.88, hw: 0.34, topY: 0.66, chineY: 0.48, botY: 0.32, deckFrac: 0.42 },
      { z: 2.38, hw: 0.24, topY: 0.44, chineY: 0.35, botY: 0.27, deckFrac: 0.48 },
    ]),
  ]);
  // Recessed dark gunmetal spine radiator slot right above center exhaust
  frameParts.push([
    buildLoftedHull([
      { z: 1.25, hw: 0.11, topY: 0.82, chineY: 0.76, botY: 0.68, deckFrac: 0.75 },
      { z: 1.98, hw: 0.12, topY: 0.66, chineY: 0.58, botY: 0.48, deckFrac: 0.75 },
      { z: 2.42, hw: 0.095, topY: 0.46, chineY: 0.4, botY: 0.32, deckFrac: 0.72 },
    ]),
  ]);

  // 1E. Sculpted Overlapping Rear Shoulder Cowls + Subtle Intake Strakes (replaces blocky red tabs)
  [-1, 1].forEach((side) => {
    // Angled ceramic white shoulder fairing hugging rear engine bay
    whiteParts.push([
      buildLoftedHull([
        { z: 0.25, hw: 0.16, topY: 0.54, chineY: 0.44, botY: 0.26, deckFrac: 0.55 },
        { z: 1.15, hw: 0.22, topY: 0.58, chineY: 0.45, botY: 0.22, deckFrac: 0.5 },
        { z: 2.05, hw: 0.18, topY: 0.44, chineY: 0.32, botY: 0.14, deckFrac: 0.48 },
        { z: 2.46, hw: 0.1, topY: 0.26, chineY: 0.18, botY: 0.08, deckFrac: 0.45 },
      ]),
      [side * 0.44, 0, 0],
      [0, 0, -side * 0.34],
    ]);
    // Dark recessed cooling intake louvre tucked under each shoulder cowl
    frameParts.push([
      buildLoftedHull([
        { z: 0.65, hw: 0.09, topY: 0.36, chineY: 0.28, botY: 0.18 },
        { z: 1.95, hw: 0.11, topY: 0.3, chineY: 0.22, botY: 0.12 },
      ]),
      [side * 0.58, 0.04, 0],
      [0, 0, -side * 0.28],
    ]);
    // Sleek crimson squadron flash strip flush along dorsal cheek
    redParts.push([
      buildLoftedHull([
        { z: 0.52, hw: 0.04, topY: 0.67, chineY: 0.63, botY: 0.6 },
        { z: 1.15, hw: 0.055, topY: 0.69, chineY: 0.64, botY: 0.59 },
        { z: 1.72, hw: 0.035, topY: 0.57, chineY: 0.53, botY: 0.5 },
      ]),
      [side * 0.34, 0, 0],
      [0, 0, -side * 0.28],
    ]);
    // Forward cheek chevron accent
    yellowParts.push([
      buildLoftedHull([
        { z: -1.65, hw: 0.045, topY: 0.26, chineY: 0.23, botY: 0.2 },
        { z: -1.1, hw: 0.075, topY: 0.32, chineY: 0.28, botY: 0.24 },
      ]),
      [side * 0.46, 0, 0],
      [0, 0, -side * 0.22],
    ]);
  });

  // 1F. Ventral Keel + Armored Exhaust Fairing Collar
  frameParts.push([
    buildLoftedHull([
      { z: -3.55, hw: 0.07, topY: -0.12, chineY: -0.22, botY: -0.3 },
      { z: -0.8, hw: 0.24, topY: -0.26, chineY: -0.39, botY: -0.48 },
      { z: 1.95, hw: 0.22, topY: -0.2, chineY: -0.31, botY: -0.38 },
    ]),
  ]);
  slateParts.push([
    buildLoftedHull([
      { z: 1.72, hw: 0.48, topY: 0.38, chineY: 0.05, botY: -0.26, deckFrac: 0.52, keelFrac: 0.5 },
      { z: 2.36, hw: 0.41, topY: 0.32, chineY: 0.04, botY: -0.23, deckFrac: 0.54, keelFrac: 0.52 },
    ]),
  ]);

  // 1G. Multi-Faceted Smoked-Sapphire Canopy + Gunmetal Struts + Cockpit Interior
  const canopyGeo = buildLoftedHull([
    { z: -1.9, hw: 0.2, topY: 0.4, chineY: 0.34, botY: 0.29, deckFrac: 0.46 },
    { z: -1.35, hw: 0.34, topY: 0.62, chineY: 0.46, botY: 0.33, deckFrac: 0.44 },
    { z: -0.75, hw: 0.42, topY: 0.79, chineY: 0.55, botY: 0.35, deckFrac: 0.42 },
    { z: -0.1, hw: 0.43, topY: 0.85, chineY: 0.59, botY: 0.36, deckFrac: 0.4 },
    { z: 0.42, hw: 0.38, topY: 0.83, chineY: 0.58, botY: 0.38, deckFrac: 0.38 },
  ]);
  const canopyMesh = new THREE.Mesh(canopyGeo, mats.glassMat);

  frameParts.push([
    buildLoftedHull([
      { z: -1.92, hw: 0.028, topY: 0.42, chineY: 0.39, botY: 0.36 },
      { z: -1.05, hw: 0.032, topY: 0.77, chineY: 0.74, botY: 0.71 },
      { z: -0.12, hw: 0.032, topY: 0.87, chineY: 0.84, botY: 0.81 },
      { z: 0.44, hw: 0.028, topY: 0.85, chineY: 0.82, botY: 0.79 },
    ]),
  ]);
  [-1.05, -0.15, 0.38].forEach((cz) => {
    frameParts.push([
      buildLoftedHull([
        { z: cz - 0.032, hw: 0.43, topY: 0.84, chineY: 0.56, botY: 0.34, deckFrac: 0.42 },
        { z: cz + 0.032, hw: 0.43, topY: 0.84, chineY: 0.56, botY: 0.34, deckFrac: 0.42 },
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

  // High-Definition 8-Station Swept Deep-Cobalt Vertical G-Diffuser Stabilizer Fin (tall iconic V-blades)
  const gBladeMonoGeo = buildLoftedHull([
    { z: -3.75, hw: 0.014, topY: -0.02, chineY: -0.05, botY: -0.08, deckFrac: 0.24, keelFrac: 0.24 },
    { z: -2.75, hw: 0.125, topY: 0.32, chineY: 0.01, botY: -0.24, deckFrac: 0.22, keelFrac: 0.28 },
    { z: -1.65, hw: 0.21, topY: 0.72, chineY: 0.05, botY: -0.42, deckFrac: 0.2, keelFrac: 0.26 },
    { z: -0.5, hw: 0.25, topY: 1.16, chineY: 0.08, botY: -0.54, deckFrac: 0.18, keelFrac: 0.24 },
    { z: 0.5, hw: 0.24, topY: 1.56, chineY: 0.1, botY: -0.56, deckFrac: 0.18, keelFrac: 0.24 },
    { z: 1.32, hw: 0.2, topY: 1.9, chineY: 0.12, botY: -0.46, deckFrac: 0.16, keelFrac: 0.26 },
    { z: 1.95, hw: 0.13, topY: 2.02, chineY: 0.14, botY: -0.28, deckFrac: 0.15, keelFrac: 0.28 },
    { z: 2.34, hw: 0.048, topY: 0.5, chineY: 0.06, botY: -0.12, deckFrac: 0.24, keelFrac: 0.34 },
  ]);

  // Stepped inner gunmetal mechanical spine flange hugging the lower blade root
  const gInnerFlangeGeo = buildLoftedHull([
    { z: -1.9, hw: 0.055, topY: 0.42, chineY: 0.22, botY: 0.04 },
    { z: 0.6, hw: 0.082, topY: 0.86, chineY: 0.48, botY: 0.06 },
    { z: 1.75, hw: 0.068, topY: 0.82, chineY: 0.42, botY: 0.02 },
  ]);

  const gTrenchGeo = buildLoftedHull([
    { z: -2.65, hw: 0.042, topY: 0.26, chineY: 0.16, botY: 0.06 },
    { z: -0.85, hw: 0.072, topY: 0.56, chineY: 0.42, botY: 0.26 },
    { z: 1.35, hw: 0.062, topY: 0.78, chineY: 0.64, botY: 0.46 },
  ]);

  const barrelGeo = new THREE.CylinderGeometry(0.042, 0.058, 2.45, 10);
  barrelGeo.rotateX(Math.PI / 2);

  // High-definition 18-segment outboard turbine barrel + intake collar
  const latTurbinePts = [
    new THREE.Vector2(0.16, 0.0),
    new THREE.Vector2(0.32, 0.22),
    new THREE.Vector2(0.35, 0.72),
    new THREE.Vector2(0.33, 1.32),
    new THREE.Vector2(0.28, 1.62),
    new THREE.Vector2(0.24, 1.72),
    new THREE.Vector2(0.18, 1.72),
    new THREE.Vector2(0.18, 1.25),
  ];
  const latTurbineGeo = new THREE.LatheGeometry(latTurbinePts, 18);
  latTurbineGeo.rotateX(Math.PI / 2);

  [-1, 1].forEach((side) => {
    const sx = side * 1.02;
    const sy = 0.06;
    const nx = side * 0.88;
    const ny = -0.02;
    const cantRoll = -side * 0.24; // Crisp aggressive outward Star Fox cant (~14 deg)
    const partId = side < 0 ? ARWING_PART_INDEX.gdiff_l : ARWING_PART_INDEX.gdiff_r;

    // Sculpted wing-root bridge truss connecting fuselage to G-Diffuser & outboard turbine
    frameParts.push([
      buildSweptAirfoil([side * 0.48, 0.02, -0.45], 2.15, 0.22, [sx, sy, -0.15], 2.25, 0.26),
      null,
      null,
      ARWING_PART_INDEX.core,
    ]);

    // Royal-Blue G-Diffuser Monolith Blade + Inner Structural Flange
    blueParts.push([gBladeMonoGeo, [sx, sy, 0], [0, 0, cantRoll], partId]);
    frameParts.push([gInnerFlangeGeo, [sx - side * 0.13, sy + 0.04, 0], [0, 0, cantRoll], partId]);
    frameParts.push([gTrenchGeo, [sx + side * 0.17, sy, 0], [0, 0, cantRoll], partId]);

    // Forward Laser Cannon Barrel + Slate Muzzle Shroud
    frameParts.push([barrelGeo, [sx + side * 0.21, sy + 0.14, -1.85], null, partId]);
    slateParts.push([
      buildLoftedHull([
        { z: -3.2, hw: 0.046, topY: 0.046, chineY: 0.0, botY: -0.046 },
        { z: -2.65, hw: 0.068, topY: 0.068, chineY: 0.0, botY: -0.068 },
      ]),
      [sx + side * 0.21, sy + 0.14, 0],
      null,
      partId,
    ]);

    // Glowing cyan G-Diffuser linear energy strip inside mid-flank channel
    cyanParts.push([
      buildLoftedHull([
        { z: -2.2, hw: 0.024, topY: 0.3, chineY: 0.25, botY: 0.2 },
        { z: 1.15, hw: 0.026, topY: 0.74, chineY: 0.68, botY: 0.62 },
      ]),
      [sx + side * 0.19, sy, 0],
      [0, 0, cantRoll],
      partId,
    ]);

    // High-Definition Outboard Turbine Nacelle + 10 Discrete Titanium Exhaust Petals
    frameParts.push([latTurbineGeo, [nx, ny, 0.72], null, partId]);
    appendThrusterPetals(frameParts, slateParts, nx, ny, 2.36, 0.23, 0.28, 10, partId);

    // Sculpted Integrated Cobalt-Blue Ventral Exhaust Shroud hugging lower turbine & sweeping into razor dagger tip
    blueParts.push([
      buildLoftedHull([
        { z: 0.75, hw: 0.26, topY: -0.1, chineY: -0.24, botY: -0.36, deckFrac: 0.65, keelFrac: 0.38 },
        { z: 1.55, hw: 0.29, topY: -0.08, chineY: -0.25, botY: -0.39, deckFrac: 0.62, keelFrac: 0.34 },
        { z: 2.25, hw: 0.25, topY: -0.14, chineY: -0.29, botY: -0.43, deckFrac: 0.5, keelFrac: 0.26 },
        { z: 2.95, hw: 0.14, topY: -0.24, chineY: -0.36, botY: -0.48, deckFrac: 0.34, keelFrac: 0.18 },
        { z: 3.62, hw: 0.018, topY: -0.36, chineY: -0.42, botY: -0.48, deckFrac: 0.2, keelFrac: 0.16 },
      ]),
      [nx + side * 0.05, ny, 0],
      [0, 0, cantRoll * 0.55],
      partId,
    ]);
    // Outer metallic upper shroud rib tying nacelle to wing root
    slateParts.push([
      buildLoftedHull([
        { z: 0.85, hw: 0.18, topY: 0.34, chineY: 0.24, botY: 0.14, deckFrac: 0.55 },
        { z: 1.85, hw: 0.2, topY: 0.32, chineY: 0.22, botY: 0.12, deckFrac: 0.52 },
        { z: 2.42, hw: 0.14, topY: 0.22, chineY: 0.15, botY: 0.08, deckFrac: 0.46 },
      ]),
      [nx, ny, 0],
      null,
      partId,
    ]);

    // Lateral strafe RCS air-jet port collar protruding cleanly on sculpted nacelle flank (+0 draw call)
    const sideCollarGeo = new THREE.CylinderGeometry(0.068, 0.088, 0.09, 10);
    frameParts.push([sideCollarGeo, [sx + side * 0.28, sy + 0.09, 0.45], [0, 0, -side * (Math.PI / 2)], partId]);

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

    // 3A. High-Definition 3-Stage Swept Gull-Wing Airfoil (|x| = 1.04 -> 2.92, aggressive Star Fox arrow sweep)
    whiteParts.push([
      buildSweptAirfoil([side * 1.04, 0.06, -0.15], 2.58, 0.23, [side * 1.72, -0.04, 0.42], 2.04, 0.18),
      null,
      null,
      innerId,
    ]);
    whiteParts.push([
      buildSweptAirfoil([side * 1.72, -0.04, 0.42], 2.04, 0.18, [side * 2.38, -0.08, 1.08], 1.44, 0.125),
      null,
      null,
      innerId,
    ]);
    whiteParts.push([
      buildSweptAirfoil([side * 2.38, -0.08, 1.08], 1.44, 0.125, [side * 2.92, 0.04, 1.78], 0.94, 0.08),
      null,
      null,
      innerId,
    ]);

    // 3A-bis. Sculpted Dark Gunmetal Under-Wing Intake Scoop & Flap Bay Fairing (signature silhouette detail!)
    frameParts.push([
      buildSweptAirfoil([side * 1.32, -0.14, 0.65], 1.42, 0.15, [side * 2.18, -0.18, 1.38], 1.04, 0.11),
      null,
      null,
      innerId,
    ]);
    slateParts.push([
      buildSweptAirfoil([side * 1.46, -0.19, 1.02], 0.86, 0.07, [side * 2.08, -0.22, 1.6], 0.62, 0.052),
      null,
      null,
      innerId,
    ]);
    // Sleek ventral wingtip stability strake under mid-wing bend
    frameParts.push([
      buildLoftedHull([
        { z: 1.05, hw: 0.03, topY: -0.08, chineY: -0.18, botY: -0.26, deckFrac: 0.45 },
        { z: 2.05, hw: 0.02, topY: -0.09, chineY: -0.2, botY: -0.3, deckFrac: 0.35 },
        { z: 2.58, hw: 0.01, topY: -0.12, chineY: -0.19, botY: -0.24, deckFrac: 0.3 },
      ]),
      [side * 2.18, 0.0, 0],
      [0, 0, side * 0.24],
      innerId,
    ]);

    // 3B. 3 Leading-Edge Vortex Sawtooth Strakes welded flush onto the swept wing leading edge
    const strakeSamples = [
      [1.36, 0.01, 0.12, 1.54, -0.014, 0.28, 0.32, 0.052],
      [1.76, -0.044, 0.48, 1.94, -0.056, 0.66, 0.28, 0.045],
      [2.26, -0.068, 0.98, 2.44, -0.052, 1.18, 0.22, 0.036],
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
      buildSweptAirfoil([side * 1.3, 0.07, 0.74], 0.9, 0.03, [side * 2.02, -0.025, 1.24], 0.72, 0.024),
      null,
      null,
      innerId,
    ]);
    slateParts.push([
      buildSweptAirfoil([side * 2.02, -0.025, 1.24], 0.72, 0.024, [side * 2.58, 0.03, 1.72], 0.48, 0.018),
      null,
      null,
      innerId,
    ]);
    // Slim gunmetal aileron actuator hinge fairing tucked cleanly along trailing-edge hinge line
    frameParts.push([
      buildSweptAirfoil([side * 1.38, 0.032, 1.56], 0.2, 0.036, [side * 2.02, -0.04, 1.9], 0.16, 0.028),
      null,
      null,
      innerId,
    ]);
    frameParts.push([
      buildSweptAirfoil([side * 2.02, -0.04, 1.9], 0.16, 0.028, [side * 2.64, 0.024, 2.26], 0.13, 0.022),
      null,
      null,
      innerId,
    ]);

    // 3D. Bold, Razor-Sharp BRIGHT YELLOW Wingtip Spike (|x| = 2.88 -> 3.85, swept well behind central nozzle!)
    yellowParts.push([
      buildSweptAirfoil([side * 2.88, 0.05, 1.76], 0.96, 0.082, [side * 3.85, 0.36, 3.52], 0.16, 0.024),
      null,
      null,
      tipId,
    ]);

    // 3D-bis. Recessed Dorsal/Ventral Wing RCS Collars + Leading-Edge Retro-Brake Port (+0 draw call, merged into frameParts)
    const rcsCollarGeo = new THREE.CylinderGeometry(0.062, 0.08, 0.052, 10);
    frameParts.push([rcsCollarGeo, [side * 2.86, 0.072, 2.08], null, innerId]);
    frameParts.push([rcsCollarGeo, [side * 2.86, -0.015, 2.08], [Math.PI, 0, 0], innerId]);
    // Welded flush into swept inner-wing leading edge
    const brakeCollarGeo = new THREE.CylinderGeometry(0.058, 0.08, 0.11, 10);
    frameParts.push([brakeCollarGeo, [side * 1.62, -0.025, 0.32], [-Math.PI / 2, -side * 0.62, 0], innerId]);

    // 3E. Articulated Trailing-Edge Aileron
    const aileronPivot = new THREE.Group();
    aileronPivot.position.set(side * 2.0, -0.025, 1.92);
    const ailGeo = buildSweptAirfoil(
      [-side * 0.68, 0.04, -0.44],
      0.34,
      0.056,
      [side * 0.68, 0.06, 0.44],
      0.24,
      0.04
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
    ['gdiff_l', [-0.94, 0.04, 0.35], [1.05, 0.95, 2.4]],
    ['gdiff_r', [0.94, 0.04, 0.35], [1.05, 0.95, 2.4]],
    ['wing_inner_l', [-1.22, 0.04, 0.65], [0.8, 0.62, 2.1]],
    ['wing_inner_r', [1.22, 0.04, 0.65], [0.8, 0.62, 2.1]],
    ['wing_tip_l', [-2.88, 0.06, 2.08], [0.6, 0.4, 1.35]],
    ['wing_tip_r', [2.88, 0.06, 2.08], [0.6, 0.4, 1.35]],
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
        buildSweptAirfoil([side * 1.04, 0.06, -0.15], 2.58, 0.23, [side * 2.02, -0.06, 0.72], 1.72, 0.15),
        SURFACE_HEX.arwingWhite,
        [-side * 1.95, 0, -0.85],
      ],
      [
        buildSweptAirfoil([side * 2.02, -0.06, 0.72], 1.72, 0.15, [side * 2.92, 0.04, 1.78], 0.94, 0.08),
        SURFACE_HEX.arwingWhite,
        [-side * 1.95, 0, -0.85],
      ],
      [
        buildSweptAirfoil([side * 1.3, 0.07, 0.74], 0.9, 0.03, [side * 2.02, -0.025, 1.24], 0.72, 0.024),
        SURFACE_HEX.arwingSlate,
        [-side * 1.95, 0, -0.85],
      ],
      [
        buildSweptAirfoil([side * 2.02, -0.025, 1.24], 0.72, 0.024, [side * 2.58, 0.03, 1.72], 0.48, 0.018),
        SURFACE_HEX.arwingSlate,
        [-side * 1.95, 0, -0.85],
      ],
    ]);
    innerGeo.scale(worldScale, worldScale, worldScale);
    geos[`wing_inner_${suf}`] = innerGeo;

    const tipGeo = mergeColoredGeometry([
      [
        buildSweptAirfoil([side * 2.88, 0.05, 1.76], 0.96, 0.082, [side * 3.85, 0.36, 3.52], 0.16, 0.024),
        SURFACE_HEX.arwingYellow,
        [-side * 3.35, -0.2, -2.55],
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
    float alpha = clamp(density * (0.44 + uDeflectFlash * 0.56) * uOpacity, 0.0, 1.0);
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
    float alpha = clamp(mask * (0.38 + uDeflectFlash * 0.52) * uOpacity, 0.0, 1.0);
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

const ENERGY_SHELL_VERT = /* glsl */ `
  attribute float aPartId;
  uniform float uPartHealth[7];
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;
  varying float vPartHealth;

  void main() {
    int pid = int(aPartId + 0.5);
    vPartHealth = uPartHealth[pid];
    vLocalPos = position;
    vec3 displaced = position + normal * 0.062;
    vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
    vViewPos = -mvPos.xyz;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = vPartHealth < 0.0 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mvPos;
  }
`;

const ENERGY_SHELL_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uProgress;
  uniform float uIntensity;
  uniform vec3 uColorInner;
  uniform vec3 uColorOuter;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;
  varying float vPartHealth;

  void main() {
    if (vPartHealth < 0.0) discard;
    vec3 n = normalize(vNormalView);
    vec3 v = normalize(vViewPos);
    float ndv = 1.0 - abs(dot(n, v));
    float fresnel = ndv * ndv;

    float zNorm = clamp((vLocalPos.z + 4.4) * 0.125, 0.0, 1.0);
    float dz = clamp(1.0 - abs(zNorm - uProgress) * 3.2, 0.0, 1.0);
    float sweep = dz * dz;

    float arcA = abs(sin(vLocalPos.x * 9.5 + vLocalPos.z * 6.5 - uTime * 26.0));
    float arcB = abs(sin(vLocalPos.y * 12.0 - vLocalPos.z * 11.0 + uTime * 31.0));
    float b0 = 1.0 - min(arcA, arcB);
    float b2 = b0 * b0;
    float bolt = b2 * b2;

    float energy = fresnel * 0.92 + sweep * 0.85 + bolt * 1.15;
    vec3 col = mix(uColorOuter, uColorInner, clamp(fresnel * 0.65 + bolt * 0.85 + sweep * 0.5, 0.0, 1.0));
    float alpha = clamp(energy * uIntensity, 0.0, 1.0);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col * (1.2 + uIntensity * 1.15) * alpha, alpha);
  }
`;

function appendShellIndices(g, idx, iOff, vOff) {
  if (g.index) {
    const ia = g.index.array;
    for (let k = 0; k < ia.length; k++) idx[iOff + k] = ia[k] + vOff;
    return iOff + ia.length;
  }
  const vc = g.attributes.position.count;
  for (let k = 0; k < vc; k++) idx[iOff + k] = vOff + k;
  return iOff + vc;
}

function mergeConformalShellGeometries(geos) {
  const valid = geos.filter((g) => g?.attributes?.position && g.attributes.normal);
  let totalVerts = 0;
  let totalIdx = 0;
  for (let i = 0; i < valid.length; i++) {
    const g = valid[i];
    totalVerts += g.attributes.position.count;
    totalIdx += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const pid = new Float32Array(totalVerts);
  const idx = new Uint32Array(totalIdx);
  let vOff = 0;
  let iOff = 0;
  for (let i = 0; i < valid.length; i++) {
    const g = valid[i];
    pos.set(g.attributes.position.array, vOff * 3);
    norm.set(g.attributes.normal.array, vOff * 3);
    if (g.attributes.aPartId) pid.set(g.attributes.aPartId.array, vOff);
    iOff = appendShellIndices(g, idx, iOff, vOff);
    vOff += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.setAttribute('aPartId', new THREE.BufferAttribute(pid, 1));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

function buildArwingEnergyShell(rollSpinPivot, sourceMeshes, partHealthUniform) {
  const uniforms = {
    uPartHealth: partHealthUniform,
    uTime: { value: 0 },
    uProgress: { value: 0 },
    uIntensity: { value: 0 },
    uColorInner: { value: new THREE.Color(2.4, 1.85, 0.55) },
    uColorOuter: { value: new THREE.Color(1.45, 0.92, 0.16) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: ENERGY_SHELL_VERT,
    fragmentShader: ENERGY_SHELL_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
  });
  mat.customProgramCacheKey = () => 'arwing-energy-shell-v1';

  const geo = mergeConformalShellGeometries(sourceMeshes.map((m) => m.geometry));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.visible = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 4;
  mesh.userData = { isEnergyShell: true };
  rollSpinPivot.add(mesh);
  return { mesh, mat, uniforms };
}

/**
 * SSOT 6-DOF RCS propulsion ports in `rollSpinPivot` local space:
 * 0-3 wing roll/vertical jets, 4-5 lateral strafe jets, 6-7 forward retro-brake jets, 8-9 G-Diffuser boost jets.
 */
export const RCS_JET_SPECS = Object.freeze([
  Object.freeze({
    id: 'L_UP',
    origin: [-2.86, 0.095, 2.08],
    dir: [0, 1, 0],
    wingPart: 'wing_inner_l',
    lenMul: 1.25,
    radMul: 1.22,
  }),
  Object.freeze({
    id: 'L_DN',
    origin: [-2.86, -0.025, 2.08],
    dir: [0, -1, 0],
    wingPart: 'wing_inner_l',
    lenMul: 1.25,
    radMul: 1.22,
  }),
  Object.freeze({
    id: 'R_UP',
    origin: [2.86, 0.095, 2.08],
    dir: [0, 1, 0],
    wingPart: 'wing_inner_r',
    lenMul: 1.25,
    radMul: 1.22,
  }),
  Object.freeze({
    id: 'R_DN',
    origin: [2.86, -0.025, 2.08],
    dir: [0, -1, 0],
    wingPart: 'wing_inner_r',
    lenMul: 1.25,
    radMul: 1.22,
  }),
  Object.freeze({
    id: 'SIDE_L',
    origin: [-1.3, 0.15, 0.45],
    dir: [-1, 0, 0],
    wingPart: 'gdiff_l',
    lenMul: 1.45,
    radMul: 1.28,
  }),
  Object.freeze({
    id: 'SIDE_R',
    origin: [1.3, 0.15, 0.45],
    dir: [1, 0, 0],
    wingPart: 'gdiff_r',
    lenMul: 1.45,
    radMul: 1.28,
  }),
  Object.freeze({
    id: 'BRAKE_L',
    origin: [-1.62, -0.025, 0.28],
    dir: [-0.58, 0.08, -0.81],
    wingPart: 'wing_inner_l',
    lenMul: 1.85,
    radMul: 1.32,
  }),
  Object.freeze({
    id: 'BRAKE_R',
    origin: [1.62, -0.025, 0.28],
    dir: [0.58, 0.08, -0.81],
    wingPart: 'wing_inner_r',
    lenMul: 1.85,
    radMul: 1.32,
  }),
  Object.freeze({
    id: 'BOOST_L',
    origin: [-1.22, 0.06, 2.38],
    dir: [-0.22, 0.0, 0.975],
    wingPart: 'gdiff_l',
    lenMul: 2.05,
    radMul: 1.35,
  }),
  Object.freeze({
    id: 'BOOST_R',
    origin: [1.22, 0.06, 2.38],
    dir: [0.22, 0.0, 0.975],
    wingPart: 'gdiff_r',
    lenMul: 2.05,
    radMul: 1.35,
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

    float density = mix(stream * 0.62, mach * 1.05, vLayer) * nozzleFade * tipFade * angleMask;
    float alpha = clamp(density * (0.58 + vPower * 0.62) * vPower, 0.0, 1.0);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col * alpha * (1.05 + vLayer * 0.42), alpha);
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

const TRI_PLUME_VERT = /* glsl */ `
  attribute float aPlumePart;
  attribute float aPlumeLayer;
  attribute vec3 aPlumeOrigin;
  uniform float uTime;
  uniform float uThrust;
  uniform float uBoostMix;
  uniform float uBrakeMix;
  uniform float uHoverMix;
  uniform float uPartHealth[7];
  varying vec2 vUv;
  varying float vLayer;
  varying float vFacing;
  varying float vAlive;

  void main() {
    vUv = uv;
    vLayer = aPlumeLayer;
    int pid = int(aPlumePart + 0.5);
    float hp = uPartHealth[pid];
    vAlive = hp >= 0.0 ? 1.0 : 0.0;
    vec3 localOff = position - aPlumeOrigin;
    vec3 pos = aPlumeOrigin;
    if (vAlive > 0.5) {
      float hoverPulse = 1.0 + uHoverMix * 0.085 * sin(uTime * 7.5 + aPlumePart * 1.7);
      float flutter = 1.0 + (0.055 + uBoostMix * 0.055) * sin(uTime * (64.0 + uBoostMix * 38.0) + aPlumePart * 2.3 + uv.y * 7.0);
      float baseLen = 0.88 + uThrust * 0.42;
      baseLen = mix(baseLen, baseLen * 1.48, uBoostMix);
      baseLen = mix(baseLen, 0.48, uBrakeMix);
      baseLen = mix(baseLen, 0.76 * hoverPulse, uHoverMix * (1.0 - uBoostMix) * (1.0 - uBrakeMix));
      float zStretch = baseLen * flutter;
      float rStretch = (0.92 + uThrust * 0.14 + uBoostMix * 0.18 - uBrakeMix * 0.14) * hoverPulse;
      float yDrop = -localOff.z * 0.085;
      pos += vec3(localOff.x * rStretch, localOff.y * rStretch + yDrop, localOff.z * zStretch);
    }
    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    vec3 n = normalize(normalMatrix * normal);
    vec3 v = normalize(-mvPos.xyz);
    vFacing = pow(clamp(abs(dot(n, v)), 0.0, 1.0), 0.65);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const TRI_PLUME_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uThrust;
  uniform float uBoostMix;
  uniform float uBrakeMix;
  uniform float uHoverMix;
  varying vec2 vUv;
  varying float vLayer;
  varying float vFacing;
  varying float vAlive;

  void main() {
    if (vAlive < 0.5) discard;
    float y = vUv.y;
    float nozzleIn = smoothstep(0.0, 0.07, y);
    float tailOut = pow(clamp(1.0 - smoothstep(0.14, 1.0, y), 0.0, 1.0), 1.25);
    float machFreq = mix(28.0, 42.0, uBoostMix);
    float machSpd = mix(68.0, 112.0, uBoostMix);
    float mach = (0.76 - uBoostMix * 0.08) + (0.24 + uBoostMix * 0.18) * cos(y * machFreq - uTime * machSpd);
    float streaks = 0.74 + 0.26 * sin(vUv.x * 25.1327 - uTime * (36.0 + uBoostMix * 28.0) + sin(y * 10.0));

    // Regime-reactive plasma palettes:
    // Cruise: white-pink throat -> royal violet-blue -> electric cyan
    // Boost: blazing ice-white throat -> hyper neon magenta-violet -> brilliant electric cyan
    // Brake: throttled low-energy deep indigo-amber / muted violet burn
    // Hover (Boss): stabilized aquamarine / emerald-cyan ion-hover glow
    float hoverEff = uHoverMix * (1.0 - uBoostMix) * (1.0 - uBrakeMix);
    vec3 hotCol = vec3(3.4, 2.85, 3.2);
    hotCol = mix(hotCol, vec3(3.7, 3.9, 4.4), uBoostMix);
    hotCol = mix(hotCol, vec3(2.35, 1.45, 0.95), uBrakeMix * 0.72);
    hotCol = mix(hotCol, vec3(2.4, 3.6, 3.2), hoverEff * 0.68);

    vec3 midPink = vec3(2.2, 0.75, 2.55);
    midPink = mix(midPink, vec3(2.6, 0.65, 3.65), uBoostMix);
    midPink = mix(midPink, vec3(1.45, 0.68, 0.92), uBrakeMix * 0.75);
    midPink = mix(midPink, vec3(0.45, 2.25, 2.45), hoverEff * 0.78);

    vec3 midBlue = vec3(0.32, 0.65, 3.45);
    midBlue = mix(midBlue, vec3(0.28, 1.15, 4.15), uBoostMix);
    midBlue = mix(midBlue, vec3(0.26, 0.34, 1.45), uBrakeMix * 0.78);
    midBlue = mix(midBlue, vec3(0.16, 1.95, 2.15), hoverEff * 0.82);

    vec3 tipCyan = vec3(0.14, 1.65, 3.35);
    tipCyan = mix(tipCyan, vec3(0.38, 2.45, 4.25), uBoostMix);
    tipCyan = mix(tipCyan, vec3(0.24, 0.42, 1.25), uBrakeMix * 0.80);
    tipCyan = mix(tipCyan, vec3(0.18, 2.35, 1.75), hoverEff * 0.85);

    float intensityScale = 1.0 + uBoostMix * 0.32 - uBrakeMix * 0.34 + hoverEff * 0.06 * sin(uTime * 7.5);

    vec3 col;
    float alpha;
    if (vLayer > 1.5) {
      float coreDecay = pow(clamp(1.0 - smoothstep(0.0, 0.85, y), 0.0, 1.0), 1.4);
      col = mix(midPink * 1.15, hotCol, 1.0 - smoothstep(0.0, 0.48, y));
      alpha = clamp(nozzleIn * coreDecay * mix(0.65, 1.0, vFacing) * 0.96 * intensityScale, 0.0, 1.0);
    } else if (vLayer > 0.5) {
      col = mix(midPink, midBlue, smoothstep(0.05, 0.34, y));
      col = mix(col, tipCyan, smoothstep(0.32, 0.80, y));
      alpha = clamp(nozzleIn * tailOut * mach * mix(0.55, 1.0, vFacing) * (0.76 + uThrust * 0.24) * intensityScale, 0.0, 0.98);
    } else {
      col = mix(midPink * 0.75, midBlue * 0.82, smoothstep(0.06, 0.42, y));
      col = mix(col, tipCyan * 0.75, smoothstep(0.42, 0.92, y));
      alpha = clamp(nozzleIn * tailOut * streaks * vFacing * (0.48 + uThrust * 0.22) * intensityScale, 0.0, 0.82);
    }

    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

function appendTriPlumePart(acc, srcGeo, origin, partId, layerVal) {
  const g = srcGeo.index ? srcGeo.toNonIndexed() : srcGeo.clone();
  g.translate(origin[0], origin[1], origin[2]);
  const pos = g.attributes.position.array;
  const norm = g.attributes.normal.array;
  const uv = g.attributes.uv.array;
  const vCount = pos.length / 3;
  for (let i = 0; i < vCount; i++) {
    acc.pos.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    acc.norm.push(norm[i * 3], norm[i * 3 + 1], norm[i * 3 + 2]);
    acc.uv.push(uv[i * 2], uv[i * 2 + 1]);
    acc.part.push(partId);
    acc.layer.push(layerVal);
    acc.origin.push(origin[0], origin[1], origin[2]);
  }
  g.dispose();
}

function buildTriPlumeAssembly(rollSpinPivot, uPartHealth) {
  const acc = { pos: [], norm: [], uv: [], part: [], layer: [], origin: [] };
  const specs = [
    { origin: [0, 0.03, 2.34], partId: ARWING_PART_INDEX.core, rad: 0.3, len: 3.35 },
    { origin: [-0.88, -0.02, 2.3], partId: ARWING_PART_INDEX.gdiff_l, rad: 0.23, len: 2.95 },
    { origin: [0.88, -0.02, 2.3], partId: ARWING_PART_INDEX.gdiff_r, rad: 0.23, len: 2.95 },
  ];
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    // Layer 0: Outer wide electric lavender-blue plasma aura sheath
    const outer = new THREE.CylinderGeometry(s.rad * 0.03, s.rad * 1.32, s.len, 16, 1, true);
    outer.rotateX(Math.PI / 2);
    outer.translate(0, 0, s.len * 0.5);
    // Layer 1: Mid vivid electric-blue/cyan Mach jet spear
    const mid = new THREE.CylinderGeometry(s.rad * 0.02, s.rad * 0.86, s.len * 0.84, 16, 1, true);
    mid.rotateX(Math.PI / 2);
    mid.translate(0, 0, s.len * 0.42);
    // Layer 2: Tight incandescent white-pink inner throat flame heart + solid molten plasma core bulb (no hollow ring!)
    const heart = new THREE.CylinderGeometry(s.rad * 0.02, s.rad * 0.64, s.len * 0.44, 14, 1, true);
    heart.rotateX(Math.PI / 2);
    heart.translate(0, 0, s.len * 0.22);
    const bulb = new THREE.IcosahedronGeometry(s.rad * 0.56, 1);
    bulb.scale(1.0, 1.0, 1.65);
    bulb.translate(0, 0, s.rad * 0.55);
    appendTriPlumePart(acc, outer, s.origin, s.partId, 0);
    appendTriPlumePart(acc, mid, s.origin, s.partId, 1);
    appendTriPlumePart(acc, heart, s.origin, s.partId, 2);
    appendTriPlumePart(acc, bulb, s.origin, s.partId, 2);
    outer.dispose();
    mid.dispose();
    heart.dispose();
    bulb.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(acc.norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uv, 2));
  geo.setAttribute('aPlumePart', new THREE.Float32BufferAttribute(acc.part, 1));
  geo.setAttribute('aPlumeLayer', new THREE.Float32BufferAttribute(acc.layer, 1));
  geo.setAttribute('aPlumeOrigin', new THREE.Float32BufferAttribute(acc.origin, 3));
  geo.computeBoundingSphere();

  const uniforms = {
    uTime: { value: 0 },
    uThrust: { value: 0.5 },
    uBoostMix: { value: 0 },
    uBrakeMix: { value: 0 },
    uHoverMix: { value: 0 },
    uPartHealth,
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: TRI_PLUME_VERT,
    fragmentShader: TRI_PLUME_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => 'arwing-tri-plume-v2';

  const plumeGroup = new THREE.Group();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  const shockDiamond = new THREE.Object3D();
  plumeGroup.add(mesh, shockDiamond);
  rollSpinPivot.add(plumeGroup);
  return { plumeGroup, shockDiamond, uniforms };
}

function buildReticleAnchors(shipRoot) {
  // Lightweight 3D world-space aim anchors at 30m & 65m projected to razor-sharp SVG vector HUD reticle
  const reticleNear = new THREE.Object3D();
  const reticleFar = new THREE.Object3D();
  shipRoot.add(reticleNear, reticleFar);
  return { reticleNear, reticleFar };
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

  // High-Definition 20-Segment Central Vectoring Plasma Nozzle + 12 Titanium Exhaust Petals (no flat white cap!)
  const nozzlePts = [
    new THREE.Vector2(0.24, 0.0),
    new THREE.Vector2(0.41, 0.14),
    new THREE.Vector2(0.43, 0.44),
    new THREE.Vector2(0.34, 0.62),
    new THREE.Vector2(0.28, 0.62),
    new THREE.Vector2(0.26, 0.18),
  ];
  const nozzleGeo = new THREE.LatheGeometry(nozzlePts, 20);
  nozzleGeo.rotateX(Math.PI / 2);
  buckets.frameParts.push([nozzleGeo, [0, 0.03, 1.96], null, ARWING_PART_INDEX.core]);
  appendThrusterPetals(
    buckets.frameParts,
    buckets.slateParts,
    0,
    0.03,
    2.44,
    0.31,
    0.32,
    12,
    ARWING_PART_INDEX.core
  );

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

  const {
    plumeGroup,
    shockDiamond,
    uniforms: triPlumeUniforms,
  } = buildTriPlumeAssembly(rollSpinPivot, partHealthUniform);

  const contrailMat = new THREE.MeshBasicMaterial({
    color: SURFACE_HEX.arwingVapor,
    transparent: true,
    opacity: 0.14,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const contrailGeo = new THREE.PlaneGeometry(0.05, 4.6);
  contrailGeo.rotateX(-Math.PI / 2);
  contrailGeo.translate(0, 0, 2.3);
  const contrails = [-1, 1].map((side) => {
    const trail = new THREE.Mesh(contrailGeo, contrailMat);
    trail.position.set(side * 3.82, 0.35, 3.52);
    rollSpinPivot.add(trail);
    return trail;
  });

  const rcsThrusters = buildWingRcsThrusters(rollSpinPivot);
  const rollVortex = buildBarrelRollVortex(attitudePivot);
  const energyShell = buildArwingEnergyShell(
    rollSpinPivot,
    [rollSpinPivot.children[0], rollSpinPivot.children[1], rollSpinPivot.children[3]],
    partHealthUniform
  );
  const rollRibbon = rollVortex.group;
  const hexMat = rollVortex.shroudMat;

  freezeStaticMatrices(rollSpinPivot, [
    ...rudders,
    ...ailerons,
    plumeGroup,
    ...contrails,
    rcsThrusters.mesh,
    energyShell.mesh,
  ]);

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

  // Decoupled 3D aim anchors projected to razor-sharp SVG vector reticle
  const { reticleNear, reticleFar } = buildReticleAnchors(shipRoot);

  /** Mutates Arwing material colors & PBR finish in-place (zero allocation, +0 draw call). */
  function applyLivery(liveryOrSettings) {
    const liv =
      liveryOrSettings && liveryOrSettings.finish ? liveryOrSettings : resolveArwingLivery(liveryOrSettings);
    const f = liv.finish;
    mats.whiteMat.color.set(liv.primary);
    mats.whiteMat.roughness = f.whiteRoughness;
    mats.whiteMat.metalness = f.whiteMetalness;
    mats.whiteMat.envMapIntensity = f.envMul * 1.15;

    mats.blueMat.color.set(liv.secondary);
    mats.blueMat.emissive.set(liv.secondary).multiplyScalar(0.18);
    mats.blueMat.roughness = f.blueRoughness;
    mats.blueMat.metalness = f.blueMetalness;
    mats.blueMat.envMapIntensity = f.envMul * 1.08;

    mats.plainBlueMat.color.set(liv.secondary);
    mats.plainBlueMat.emissive.set(liv.secondary).multiplyScalar(0.18);
    mats.plainBlueMat.roughness = Math.min(0.85, f.blueRoughness + 0.12);
    mats.plainBlueMat.metalness = f.blueMetalness * 0.92;
    mats.plainBlueMat.envMapIntensity = f.envMul * 0.62;

    mats.yellowTipMat.color.set(liv.accent);
    mats.yellowTipMat.emissive.set(liv.accent).multiplyScalar(0.26);
    mats.yellowTipMat.roughness = f.accentRoughness;
    mats.yellowTipMat.metalness = f.accentMetalness;

    mats.redTrimMat.color.set(liv.trim);
    mats.redTrimMat.emissive.set(liv.trim).multiplyScalar(0.2);
    mats.redTrimMat.roughness = f.accentRoughness + 0.03;
    mats.redTrimMat.metalness = f.accentMetalness;

    mats.glassMat.color.set(liv.canopy);
    mats.glassMat.emissive.set(liv.canopy).multiplyScalar(0.35);
    return liv;
  }

  const reflPbrMats = [
    mats.whiteMat,
    mats.blueMat,
    mats.slateMat,
    mats.yellowTipMat,
    mats.redTrimMat,
    mats.frameMat,
    mats.plainSlateMat,
    mats.plainBlueMat,
    mats.plainRedMat,
    mats.charredStubMat,
    mats.glassMat,
  ];
  let currentEnvMap = null;
  let currentEnvMaxLod = -1;
  let reflDebugActive = false;
  let savedPbrStates = null;

  function capturePbrStates() {
    return reflPbrMats.map((m) => ({
      color: m.color.getHex(),
      emissive: m.emissive ? m.emissive.getHex() : 0,
      roughness: m.roughness,
      metalness: m.metalness,
      envMapIntensity: m.envMapIntensity,
      aoMapIntensity: m.aoMapIntensity,
      map: m.map,
      roughnessMap: m.roughnessMap,
      transparent: m.transparent,
      opacity: m.opacity,
    }));
  }

  function applyChromeOverride() {
    for (let i = 0; i < reflPbrMats.length; i++) {
      const m = reflPbrMats[i];
      const mapChanged = Boolean(m.map) || Boolean(m.roughnessMap);
      m.color.setHex(0xffffff);
      if (m.emissive) m.emissive.setHex(0x000000);
      m.roughness = 0.0;
      m.metalness = 1.0;
      m.envMapIntensity = 1.45;
      m.aoMapIntensity = 0.0;
      m.map = null;
      m.roughnessMap = null;
      m.transparent = false;
      m.opacity = 1.0;
      if (mapChanged) m.needsUpdate = true;
    }
  }

  function restorePbrStates() {
    if (!savedPbrStates) return;
    for (let i = 0; i < reflPbrMats.length; i++) {
      const m = reflPbrMats[i];
      const s = savedPbrStates[i];
      const mapChanged = m.map !== s.map || m.roughnessMap !== s.roughnessMap;
      m.color.setHex(s.color);
      if (m.emissive) m.emissive.setHex(s.emissive);
      m.roughness = s.roughness;
      m.metalness = s.metalness;
      m.envMapIntensity = s.envMapIntensity;
      m.aoMapIntensity = s.aoMapIntensity;
      m.map = s.map;
      m.roughnessMap = s.roughnessMap;
      m.transparent = s.transparent;
      m.opacity = s.opacity;
      if (mapChanged) m.needsUpdate = true;
    }
    savedPbrStates = null;
  }

  /** Toggles pure mirror-chrome reflection isolation debug mode across all Arwing PBR materials. */
  function setReflectionDebug(enabled) {
    const want = Boolean(enabled);
    if (want === reflDebugActive) return;
    reflDebugActive = want;
    if (want) {
      savedPbrStates = capturePbrStates();
      applyChromeOverride();
    } else {
      restorePbrStates();
    }
  }

  /** Binds or clears a per-craft dynamic environment cubemap without redundant shader recompiles. */
  function setEnvMap(envTex, maxLod = 0) {
    const nextTex = envTex || null;
    const nextLod = nextTex ? maxLod : -1;
    if (nextTex === currentEnvMap && nextLod === currentEnvMaxLod) return;
    const structuralChange = Boolean(nextTex) !== Boolean(currentEnvMap) || nextLod !== currentEnvMaxLod;
    currentEnvMap = nextTex;
    currentEnvMaxLod = nextLod;
    for (let i = 0; i < reflPbrMats.length; i++) {
      const m = reflPbrMats[i];
      m.envMap = nextTex;
      if (structuralChange) m.needsUpdate = true;
    }
  }

  function applyLiverySafe(liveryOrSettings) {
    if (reflDebugActive) restorePbrStates();
    const liv = applyLivery(liveryOrSettings);
    if (reflDebugActive) {
      savedPbrStates = capturePbrStates();
      applyChromeOverride();
    }
    return liv;
  }

  return {
    shipRoot,
    attitudePivot,
    rollSpinPivot,
    ailerons,
    rudders,
    plumeGroup,
    shockDiamond,
    triPlumeUniforms,
    contrails,
    contrailMat,
    rollRibbon,
    rollVortex,
    energyShell,
    rcsThrusters,
    hexMat,
    reticleNear,
    reticleFar,
    partHealthArr,
    fractureStubs,
    syncDamageVisuals,
    applyLivery: applyLiverySafe,
    setEnvMap,
    setReflectionDebug,
  };
}
