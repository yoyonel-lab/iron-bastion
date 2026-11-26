import * as THREE from 'three';
import { SURFACE_HEX } from '../graphics/palette.js';
import { applyAmbientOcclusion, applyHorizonDissolve } from '../graphics/materials.js';
import { buildLoftedHull, buildSweptAirfoil, mergeColoredGeometry } from './loft.js';

const SHARED_ZERO_MASK = Object.freeze({ value: 0 });
const SHARED_ZERO_SCORCH = Object.freeze({ value: 0 });
const SHARED_ZERO_FLASH = Object.freeze({ value: 0 });

/**
 * Injects zero-draw-call GPU bitmask part hiding (`aPartId` vs `uPartMask`), crisp arcade impact
 * flash (`uHitFlash`), and critical-only localized ember fissures (`uScorch > 0.62`) into an enemy
 * material. Base (intact) and damaged clones share the exact same `customProgramCacheKey` (0 recompile).
 */
export function applyEnemyDamageShader(mat, uPartMask, uScorch, _keySuffix = '', uHitFlash = null) {
  const maskUniform = uPartMask || SHARED_ZERO_MASK;
  const scorchUniform = uScorch || SHARED_ZERO_SCORCH;
  const flashUniform = uHitFlash || SHARED_ZERO_FLASH;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPartMask = maskUniform;
    shader.uniforms.uScorch = scorchUniform;
    shader.uniforms.uHitFlash = flashUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aPartId;\nuniform float uPartMask;\nvarying float vPartHidden;\nvarying vec3 vLocalPos;'
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvLocalPos = position;\nfloat _pbit = floor(aPartId + 0.5);\nvPartHidden = _pbit > 0.5 ? floor(mod(uPartMask / exp2(_pbit), 2.0)) : 0.0;'
      )
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nif (vPartHidden > 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform float uScorch;\nuniform float uHitFlash;\nvarying float vPartHidden;\nvarying vec3 vLocalPos;'
      )
      .replace(
        '#include <opaque_fragment>',
        'if (vPartHidden > 0.5) discard;\nfloat _crit = smoothstep(0.62, 1.0, uScorch);\nif (_crit > 0.01) {\n  outgoingLight *= mix(1.0, 0.44, _crit * 0.72);\n  float _w = sin(vLocalPos.x * 3.1 + sin(vLocalPos.z * 2.4) * 1.6) + 0.65 * cos(vLocalPos.y * 4.2 - vLocalPos.z * 2.7);\n  float _crack = 1.0 - smoothstep(0.0, 0.16, abs(_w));\n  outgoingLight += vec3(1.8, 0.42, 0.07) * _crit * _crack * 0.9;\n}\nif (uHitFlash > 0.01) {\n  outgoingLight = mix(outgoingLight, vec3(1.85, 1.72, 1.48), uHitFlash * 0.58);\n}\n#include <opaque_fragment>'
      );
  };
  // Constant key: GLSL is identical across all enemy materials; Three.js already hashes maps/type/side.
  mat.customProgramCacheKey = () => 'enemy-part-dmg-v3';
  return applyHorizonDissolve(applyAmbientOcclusion(mat, { giRole: 2.0 }));
}

/**
 * Attaches a lazy-swap damage rig to an enemy root group.
 * Intact enemies keep their shared global materials (+0 draw calls, +0 material switches);
 * damaged/mutilated/flashing enemies swap in pre-allocated clones sharing the same compiled WebGLProgram.
 */
export function attachEnemyDamageRig(root, entries, nodeMap = null) {
  const uPartMask = { value: 0 };
  const uScorch = { value: 0 };
  const uHitFlash = { value: 0 };
  const bindings = [];
  for (let i = 0; i < entries.length; i++) {
    const [mesh, baseMat, keySuffix] = entries[i];
    const dmgMat = applyEnemyDamageShader(baseMat.clone(), uPartMask, uScorch, keySuffix, uHitFlash);
    bindings.push({ mesh, baseMat, dmgMat });
  }
  root.userData.damageRig = {
    uPartMask,
    uScorch,
    uHitFlash,
    bindings,
    nodeMap: nodeMap || null,
    usingDamagedMats: false,
  };
  return root;
}

function syncRigNodes(nodeMap, mask) {
  if (!nodeMap) return;
  for (const [bitStr, node] of Object.entries(nodeMap)) {
    if (node) node.visible = (mask & (1 << Number(bitStr))) === 0;
  }
}

/**
 * Synchronizes GPU bitmask, hit flash, critical scorch uniform, material swap, and articulated
 * limb visibility for an enemy slot (`O(1)` short-circuit when intact and not flashing).
 */
export function syncEnemyDamageVisuals(e) {
  const rig = e?.mesh?.userData?.damageRig;
  if (!rig) {
    if (e) e.dmgVisualDirty = false;
    return;
  }
  const mask = e.detachedMask || 0;
  const scorch = e.scorch || 0;
  const flash = e.hitFlash > 0 ? Math.min(1, e.hitFlash / 0.1) : 0;
  const needDmg = mask !== 0 || scorch > 0.62 || flash > 0.01;
  rig.uPartMask.value = mask;
  rig.uScorch.value = scorch;
  rig.uHitFlash.value = flash;
  e._hadHitFlash = flash > 0.01;

  if (needDmg !== rig.usingDamagedMats) {
    rig.usingDamagedMats = needDmg;
    for (let i = 0; i < rig.bindings.length; i++) {
      const b = rig.bindings[i];
      b.mesh.material = needDmg ? b.dmgMat : b.baseMat;
    }
  }
  syncRigNodes(rig.nodeMap, mask);
  e.dmgVisualDirty = false;
}

function buildSector1Debris(geos) {
  const xCore = buildLoftedHull([
    { z: -2.0, hw: 0.08, topY: 0.06, chineY: 0, botY: -0.06 },
    { z: -0.7, hw: 0.42, topY: 0.32, chineY: 0.02, botY: -0.26 },
    { z: 0.9, hw: 0.36, topY: 0.28, chineY: 0.02, botY: -0.22 },
    { z: 1.9, hw: 0.16, topY: 0.14, chineY: 0, botY: -0.14 },
  ]);
  const xEye = new THREE.OctahedronGeometry(0.18, 0);
  geos.xfoil_core = mergeColoredGeometry([
    [xCore, 0x3b4456],
    [xEye, 0xff5a2a, [0, 0.06, -1.65]],
  ]);
  const xSpar = buildSweptAirfoil([0.25, 0, -0.35], 0.95, 0.1, [2.75, 0, 0.55], 0.32, 0.05);
  const xPanel = new THREE.BoxGeometry(1.7, 0.06, 0.42);
  geos.xfoil_spar = mergeColoredGeometry([
    [xSpar, 0x3b4456, [-1.45, 0, -0.15]],
    [xPanel, 0xff6b2b, [0.05, 0, 0.25]],
  ]);
  xCore.dispose();
  xEye.dispose();
  xSpar.dispose();
  xPanel.dispose();

  const skBridge = buildSweptAirfoil([-0.9, 0.0, -0.4], 1.6, 0.22, [0.9, 0.0, -0.4], 1.6, 0.22);
  const skCanopy = new THREE.OctahedronGeometry(0.3, 0);
  geos.skimmer_bridge = mergeColoredGeometry([
    [skBridge, SURFACE_HEX.skimmerSlate],
    [skCanopy, 0x38d9ff, [0, 0.26, 0.1]],
  ]);
  const skPont = buildLoftedHull([
    { z: -2.2, hw: 0.06, topY: 0.12, chineY: 0, botY: -0.15 },
    { z: -0.4, hw: 0.36, topY: 0.38, chineY: 0.06, botY: -0.18 },
    { z: 1.9, hw: 0.3, topY: 0.3, chineY: 0.04, botY: -0.16 },
  ]);
  geos.skimmer_pontoon = mergeColoredGeometry([[skPont, SURFACE_HEX.skimmerSlate]]);
  skBridge.dispose();
  skCanopy.dispose();
  skPont.dispose();

  const fHullF = buildLoftedHull([
    { z: -2.6, hw: 1.5, topY: 0.35, chineY: 0, botY: -0.35 },
    { z: 0.0, hw: 4.1, topY: 0.9, chineY: 0.05, botY: -0.76 },
    { z: 2.0, hw: 3.6, topY: 0.82, chineY: 0.04, botY: -0.68 },
  ]);
  const fHullR = buildLoftedHull([
    { z: -2.0, hw: 3.7, topY: 0.84, chineY: 0.05, botY: -0.7 },
    { z: 2.4, hw: 1.7, topY: 0.45, chineY: 0, botY: -0.45 },
  ]);
  const fDorsal = buildLoftedHull([
    { z: -1.6, hw: 0.52, topY: 0.15, chineY: 0.0, botY: -0.15 },
    { z: 0.0, hw: 0.68, topY: 1.95, chineY: 0.55, botY: -0.35 },
    { z: 1.7, hw: 0.34, topY: 0.55, chineY: 0.15, botY: -0.25 },
  ]);
  const fVentral = buildLoftedHull([
    { z: -1.3, hw: 0.44, topY: 0.2, chineY: 0.0, botY: -0.2 },
    { z: 0.0, hw: 0.58, topY: 0.35, chineY: -0.55, botY: -1.55 },
    { z: 1.3, hw: 0.3, topY: 0.2, chineY: -0.2, botY: -0.5 },
  ]);
  const fPod = buildLoftedHull([
    { z: -1.6, hw: 0.48, topY: 0.42, chineY: 0, botY: -0.42 },
    { z: 1.6, hw: 0.44, topY: 0.38, chineY: 0, botY: -0.38 },
  ]);
  geos.frigate_hull_f = mergeColoredGeometry([[fHullF, SURFACE_HEX.frigateCrimson]]);
  geos.frigate_hull_r = mergeColoredGeometry([[fHullR, SURFACE_HEX.frigateCrimson]]);
  geos.frigate_dorsal = mergeColoredGeometry([[fDorsal, SURFACE_HEX.frigateDark]]);
  geos.frigate_ventral = mergeColoredGeometry([[fVentral, SURFACE_HEX.frigateDark]]);
  geos.frigate_pod = mergeColoredGeometry([[fPod, SURFACE_HEX.frigateDark]]);
  fHullF.dispose();
  fHullR.dispose();
  fDorsal.dispose();
  fVentral.dispose();
  fPod.dispose();
}

function buildSector2Debris(geos) {
  const cTurret = buildLoftedHull([
    { z: -1.0, hw: 0.65, topY: 0.32, chineY: 0.02, botY: -0.22 },
    { z: 1.1, hw: 0.82, topY: 0.26, chineY: 0.0, botY: -0.22 },
  ]);
  const cBarrel = new THREE.CylinderGeometry(0.11, 0.13, 1.9, 6);
  const cVisor = new THREE.BoxGeometry(0.84, 0.2, 0.22);
  geos.crawler_turret = mergeColoredGeometry([
    [cTurret, SURFACE_HEX.crawlerDark],
    [cBarrel, SURFACE_HEX.crawlerDark, [-0.32, 0.02, -1.65], [Math.PI / 2, 0, 0]],
    [cBarrel, SURFACE_HEX.crawlerDark, [0.32, 0.02, -1.65], [Math.PI / 2, 0, 0]],
    [cVisor, 0xffae2b, [0, 0.02, -1.04]],
  ]);
  const cHalf = buildLoftedHull([
    { z: -2.2, hw: 0.55, topY: 0.42, chineY: 0.12, botY: -0.25 },
    { z: -0.2, hw: 0.92, topY: 0.78, chineY: 0.26, botY: -0.34 },
    { z: 2.0, hw: 0.78, topY: 0.66, chineY: 0.18, botY: -0.3 },
  ]);
  geos.crawler_hull_l = mergeColoredGeometry([[cHalf, SURFACE_HEX.crawlerSand]]);
  geos.crawler_hull_r = mergeColoredGeometry([[cHalf, SURFACE_HEX.crawlerSand]]);
  cTurret.dispose();
  cBarrel.dispose();
  cVisor.dispose();
  cHalf.dispose();

  const gHull = buildLoftedHull([
    { z: -3.5, hw: 0.45, topY: 0.4, chineY: 0.05, botY: -0.38 },
    { z: -1.0, hw: 1.42, topY: 1.08, chineY: 0.15, botY: -0.7 },
    { z: 1.8, hw: 1.12, topY: 0.86, chineY: 0.1, botY: -0.56 },
    { z: 3.6, hw: 0.35, topY: 0.4, chineY: 0.05, botY: -0.28 },
  ]);
  const gWingL = buildSweptAirfoil([-0.8, 0.25, -0.8], 1.8, 0.18, [-3.8, 0.45, -0.2], 1.1, 0.14);
  const gWingR = buildSweptAirfoil([0.8, 0.25, -0.8], 1.8, 0.18, [3.8, 0.45, -0.2], 1.1, 0.14);
  const gNac = new THREE.CylinderGeometry(0.68, 0.72, 1.5, 10);
  const gRing = new THREE.RingGeometry(0.55, 1.25, 12);
  const gBladeA = new THREE.BoxGeometry(2.35, 0.16, 0.05);
  const gBladeB = new THREE.BoxGeometry(0.16, 2.35, 0.05);
  geos.gunship_hull = mergeColoredGeometry([
    [gHull, SURFACE_HEX.gunshipHull],
    [cVisor, 0xffae2b, [0, 0.52, -2.5]],
  ]);
  geos.gunship_wing_l = mergeColoredGeometry([[gWingL, SURFACE_HEX.gunshipHull, [2.35, -0.35, 0.45]]]);
  geos.gunship_wing_r = mergeColoredGeometry([[gWingR, SURFACE_HEX.gunshipHull, [-2.35, -0.35, 0.45]]]);
  geos.gunship_nacelle = mergeColoredGeometry([[gNac, SURFACE_HEX.crawlerDark]]);
  geos.gunship_rotor = mergeColoredGeometry([
    [gRing, 0xff6b2b, null, [-Math.PI / 2, 0, 0]],
    [gBladeA, 0xff8c3a, null, [-Math.PI / 2, 0, 0]],
    [gBladeB, 0xff8c3a, null, [-Math.PI / 2, 0, 0]],
  ]);
  gHull.dispose();
  gWingL.dispose();
  gWingR.dispose();
  gNac.dispose();
  gRing.dispose();
  gBladeA.dispose();
  gBladeB.dispose();

  const iCore = buildLoftedHull([
    { z: -2.3, hw: 0.06, topY: 0.06, chineY: 0, botY: -0.06 },
    { z: -0.4, hw: 0.52, topY: 0.34, chineY: 0.04, botY: -0.22 },
    { z: 1.8, hw: 0.36, topY: 0.26, chineY: 0.02, botY: -0.18 },
  ]);
  const iWingL = buildSweptAirfoil([-0.32, 0.02, 0.9], 1.45, 0.09, [-2.4, -0.18, -1.15], 0.38, 0.04);
  const iWingR = buildSweptAirfoil([0.32, 0.02, 0.9], 1.45, 0.09, [2.4, -0.18, -1.15], 0.38, 0.04);
  geos.interceptor_core = mergeColoredGeometry([[iCore, SURFACE_HEX.interceptorOrange]]);
  geos.interceptor_wing_l = mergeColoredGeometry([[iWingL, SURFACE_HEX.interceptorOrange, [1.35, 0.05, 0]]]);
  geos.interceptor_wing_r = mergeColoredGeometry([[iWingR, SURFACE_HEX.interceptorOrange, [-1.35, 0.05, 0]]]);
  iCore.dispose();
  iWingL.dispose();
  iWingR.dispose();
}

function buildSector3BirdsDebris(geos) {
  // All S3 Amazon craft have `rig.rotation.y = Math.PI`, so debris chunks are pre-rotated Y=PI to match e.mesh space.
  const tBody = buildLoftedHull([
    { z: -0.9, hw: 0.22, topY: 0.48, chineY: 0.1, botY: -0.32 },
    { z: 0.2, hw: 0.72, topY: 0.62, chineY: 0.08, botY: -0.52 },
    { z: 1.8, hw: 0.42, topY: 0.35, chineY: 0.0, botY: -0.3 },
    { z: 3.0, hw: 0.16, topY: 0.16, chineY: 0.0, botY: -0.14 },
  ]);
  const tBeak = buildLoftedHull([
    { z: -3.1, hw: 0.22, topY: 0.24, chineY: 0.0, botY: -0.18 },
    { z: -2.0, hw: 0.36, topY: 0.52, chineY: 0.12, botY: -0.14 },
    { z: -0.95, hw: 0.42, topY: 0.56, chineY: 0.16, botY: -0.12 },
  ]);
  const tWhite = buildLoftedHull([
    { z: -1.1, hw: 0.48, topY: 0.42, chineY: 0.05, botY: -0.45 },
    { z: -0.25, hw: 0.62, topY: 0.36, chineY: -0.05, botY: -0.58 },
  ]);
  geos.toucan_body = mergeColoredGeometry([
    [tBody, 0x2a3140, null, [0, Math.PI, 0]],
    [tBeak, 0xff7c18, null, [0, Math.PI, 0]],
    [tWhite, 0xf4f8ff, null, [0, Math.PI, 0]],
  ]);
  const tWingL = buildSweptAirfoil([0, 0, 0], 1.35, 0.12, [-2.85, 0.34, 0.85], 0.36, 0.05);
  const tWingR = buildSweptAirfoil([0, 0, 0], 1.35, 0.12, [2.85, 0.34, 0.85], 0.36, 0.05);
  const stripe = new THREE.BoxGeometry(1.15, 0.08, 0.36);
  // In e.mesh space (rotY = PI), rig's wingR (+X) is wing_l (-X), and rig's wingL (-X) is wing_r (+X)
  geos.toucan_wing_l = mergeColoredGeometry([
    [tWingR, 0x2a3140, [1.4, -0.16, 0.4], [0, Math.PI, 0]],
    [stripe, 0x38b6ff, [0, 0.02, -0.05], [0, 0.28, -0.14]],
  ]);
  geos.toucan_wing_r = mergeColoredGeometry([
    [tWingL, 0x2a3140, [-1.4, -0.16, 0.4], [0, Math.PI, 0]],
    [stripe, 0x38b6ff, [0, 0.02, -0.05], [0, -0.28, 0.14]],
  ]);
  tBody.dispose();
  tBeak.dispose();
  tWhite.dispose();
  tWingL.dispose();
  tWingR.dispose();
  stripe.dispose();

  const mBody = buildLoftedHull([
    { z: -1.5, hw: 0.28, topY: 0.42, chineY: 0.12, botY: -0.2 },
    { z: -0.1, hw: 0.66, topY: 0.56, chineY: 0.08, botY: -0.42 },
    { z: 1.7, hw: 0.36, topY: 0.32, chineY: 0.02, botY: -0.24 },
  ]);
  const mGold = buildLoftedHull([
    { z: -1.1, hw: 0.42, topY: 0.18, chineY: -0.05, botY: -0.44 },
    { z: 0.4, hw: 0.52, topY: 0.14, chineY: -0.08, botY: -0.48 },
  ]);
  geos.macaw_body = mergeColoredGeometry([
    [mBody, 0xff4234, null, [0, Math.PI, 0]],
    [mGold, 0xffbc28, null, [0, Math.PI, 0]],
  ]);
  const mShL = buildSweptAirfoil([0, 0, 0], 1.35, 0.11, [-1.5, 0.2, 0.45], 1.15, 0.09);
  const mGrL = buildSweptAirfoil([-1.4, 0.18, 0.4], 1.15, 0.09, [-2.4, 0.04, 0.75], 0.85, 0.07);
  const mBlL = buildSweptAirfoil([-2.3, 0.02, 0.7], 0.88, 0.07, [-3.7, -0.52, 1.55], 0.22, 0.04);
  const mShR = buildSweptAirfoil([0, 0, 0], 1.35, 0.11, [1.5, 0.2, 0.45], 1.15, 0.09);
  const mGrR = buildSweptAirfoil([1.4, 0.18, 0.4], 1.15, 0.09, [2.4, 0.04, 0.75], 0.85, 0.07);
  const mBlR = buildSweptAirfoil([2.3, 0.02, 0.7], 0.88, 0.07, [3.7, -0.52, 1.55], 0.22, 0.04);
  geos.macaw_wing_l = mergeColoredGeometry([
    [mShR, 0xff4234, [1.75, 0.05, 0.6], [0, Math.PI, 0]],
    [mGrR, 0x4ee048, [1.75, 0.05, 0.6], [0, Math.PI, 0]],
    [mBlR, 0x2c86ff, [1.75, 0.05, 0.6], [0, Math.PI, 0]],
  ]);
  geos.macaw_wing_r = mergeColoredGeometry([
    [mShL, 0xff4234, [-1.75, 0.05, 0.6], [0, Math.PI, 0]],
    [mGrL, 0x4ee048, [-1.75, 0.05, 0.6], [0, Math.PI, 0]],
    [mBlL, 0x2c86ff, [-1.75, 0.05, 0.6], [0, Math.PI, 0]],
  ]);
  mBody.dispose();
  mGold.dispose();
  mShL.dispose();
  mGrL.dispose();
  mBlL.dispose();
  mShR.dispose();
  mGrR.dispose();
  mBlR.dispose();
}

function buildSector3GroundAndBossDebris(geos) {
  const pTorso = buildLoftedHull([
    { z: -3.0, hw: 0.42, topY: 0.48, chineY: 0.24, botY: 0.1 },
    { z: -1.3, hw: 0.96, topY: 0.72, chineY: 0.32, botY: 0.1 },
    { z: 0.8, hw: 1.18, topY: 0.88, chineY: 0.28, botY: -0.18 },
    { z: 2.7, hw: 0.52, topY: 0.48, chineY: 0.15, botY: -0.15 },
  ]);
  const pJaw = buildLoftedHull([
    { z: -3.6, hw: 0.36, topY: -0.04, chineY: -0.18, botY: -0.32 },
    { z: -1.9, hw: 0.88, topY: 0.0, chineY: -0.22, botY: -0.4 },
    { z: 0.15, hw: 1.02, topY: -0.08, chineY: -0.28, botY: -0.44 },
  ]);
  const pFinL = buildSweptAirfoil([-0.9, 0.1, -0.1], 1.5, 0.14, [-2.55, -0.05, 0.95], 0.55, 0.06);
  const pFinR = buildSweptAirfoil([0.9, 0.1, -0.1], 1.5, 0.14, [2.55, -0.05, 0.95], 0.55, 0.06);
  geos.piranha_torso = mergeColoredGeometry([[pTorso, 0x68ad42, null, [0, Math.PI, 0]]]);
  geos.piranha_jaw = mergeColoredGeometry([[pJaw, 0xbcc470, [0, 0.15, -1.7], [0, Math.PI, 0]]]);
  geos.piranha_fin_l = mergeColoredGeometry([[pFinR, 0x68ad42, [1.7, 0, 0.4], [0, Math.PI, 0]]]);
  geos.piranha_fin_r = mergeColoredGeometry([[pFinL, 0x68ad42, [-1.7, 0, 0.4], [0, Math.PI, 0]]]);
  pTorso.dispose();
  pJaw.dispose();
  pFinL.dispose();
  pFinR.dispose();

  const sHull = buildLoftedHull([
    { z: -2.0, hw: 0.72, topY: 0.72, chineY: 0.18, botY: -0.42 },
    { z: -0.2, hw: 1.55, topY: 1.28, chineY: 0.25, botY: -0.62 },
    { z: 1.8, hw: 1.15, topY: 0.96, chineY: 0.2, botY: -0.45 },
  ]);
  const sCowl = new THREE.CylinderGeometry(1.15, 1.38, 0.62, 8);
  const sDome = new THREE.SphereGeometry(0.68, 10, 8);
  const sRing = new THREE.TorusGeometry(0.88, 0.1, 6, 12);
  geos.cayman_chassis = mergeColoredGeometry([
    [sHull, 0xffde96, null, [0, Math.PI, 0]],
    [sCowl, 0x2c74ff, [0, 1.18, 0.15]],
  ]);
  geos.cayman_dome = mergeColoredGeometry([
    [sDome, 0x45e8ff],
    [sRing, 0x2c74ff, [0, -0.05, 0], [Math.PI / 2, 0, 0]],
  ]);
  const femur = buildLoftedHull([
    { z: -0.42, hw: 0.38, topY: 0.42, chineY: 0, botY: -0.36 },
    { z: 0.42, hw: 0.34, topY: 0.38, chineY: 0, botY: -0.32 },
  ]);
  const knee = buildLoftedHull([
    { z: -0.5, hw: 0.26, topY: 0.5, chineY: 0.1, botY: -0.22 },
    { z: 0.0, hw: 0.36, topY: 0.42, chineY: 0.06, botY: -0.3 },
    { z: 0.5, hw: 0.22, topY: 0.22, chineY: 0, botY: -0.22 },
  ]);
  const shin = new THREE.CylinderGeometry(0.24, 0.12, 2.7, 6);
  geos.cayman_leg = mergeColoredGeometry([
    [femur, 0xffde96, [-0.55, 0.55, 0]],
    [knee, 0x2c74ff, [0.35, 0.78, 0]],
    [shin, 0xffde96, [0.85, -0.5, 0], [0, 0, 0.38]],
  ]);
  sHull.dispose();
  sCowl.dispose();
  sDome.dispose();
  sRing.dispose();
  femur.dispose();
  knee.dispose();
  shin.dispose();

  // Per-boss exact-silhouette subpart debris (matching IronBastionBoss, CanyonGoliathBoss, AmazonBoaBoss meshes)
  const ibRing = new THREE.TorusGeometry(1.55, 0.14, 8, 16);
  const ibCore = new THREE.OctahedronGeometry(1.15, 0);
  const ibTurret = new THREE.CylinderGeometry(1.3, 1.75, 1.4, 10);
  const ibBarrel = new THREE.CylinderGeometry(0.16, 0.22, 3.2, 8);
  geos.bastion_gen_ring = mergeColoredGeometry([
    [ibRing, 0xf2b73b],
    [ibRing, 0x5c6b7e, null, [Math.PI / 2, 0, 0]],
  ]);
  geos.bastion_gen_core = mergeColoredGeometry([[ibCore, 0x45e8ff]]);
  geos.bastion_barbette = mergeColoredGeometry([
    [ibTurret, 0x5c6b7e, [0, -0.2, 0]],
    [ibBarrel, 0x262c36, [-0.42, 0.2, -1.5], [Math.PI / 2, 0, 0]],
    [ibBarrel, 0x262c36, [0.42, 0.2, -1.5], [Math.PI / 2, 0, 0]],
  ]);
  ibRing.dispose();
  ibCore.dispose();
  ibTurret.dispose();
  ibBarrel.dispose();

  const cgRing = new THREE.TorusGeometry(2.35, 0.26, 8, 18);
  const cgOuter = new THREE.TorusGeometry(3.15, 0.14, 8, 18);
  const cgCore = new THREE.OctahedronGeometry(1.5, 1);
  const cgTurret = new THREE.CylinderGeometry(0.9, 1.15, 1.1, 8);
  const cgBarrel = new THREE.CylinderGeometry(0.22, 0.28, 2.6, 6);
  geos.goliath_gen_ring = mergeColoredGeometry([
    [cgRing, 0xe038c4],
    [cgOuter, 0xb8299e, null, [0.45, 0.3, 0]],
  ]);
  geos.goliath_gen_core = mergeColoredGeometry([[cgCore, 0xff6ee2]]);
  geos.goliath_barbette = mergeColoredGeometry([
    [cgTurret, 0xa84c28],
    [cgBarrel, 0x2b303a, [-0.36, 0.15, -1.2], [Math.PI / 2, 0, 0]],
    [cgBarrel, 0x2b303a, [0.36, 0.15, -1.2], [Math.PI / 2, 0, 0]],
  ]);
  cgRing.dispose();
  cgOuter.dispose();
  cgCore.dispose();
  cgTurret.dispose();
  cgBarrel.dispose();

  const boaRing = new THREE.TorusGeometry(2.05, 0.22, 8, 16);
  const boaOuter = new THREE.TorusGeometry(2.75, 0.13, 8, 18);
  const boaCore = new THREE.OctahedronGeometry(1.3, 1);
  const boaTurret = new THREE.CylinderGeometry(0.85, 1.05, 1.0, 8);
  const boaBarrel = new THREE.CylinderGeometry(0.2, 0.26, 2.4, 6);
  geos.boa_gen_ring = mergeColoredGeometry([
    [boaRing, 0x22d964],
    [boaOuter, 0xe8a825, null, [0.4, 0.35, 0]],
  ]);
  geos.boa_gen_core = mergeColoredGeometry([[boaCore, 0x4ef786]]);
  geos.boa_barbette = mergeColoredGeometry([
    [boaTurret, 0x3f6a34],
    [boaBarrel, 0xc49830, [-0.34, 0.14, -1.1], [Math.PI / 2, 0, 0]],
    [boaBarrel, 0xc49830, [0.34, 0.14, -1.1], [Math.PI / 2, 0, 0]],
  ]);
  boaRing.dispose();
  boaOuter.dispose();
  boaCore.dispose();
  boaTurret.dispose();
  boaBarrel.dispose();
}

/**
 * Builds all pre-centered vertex-colored BufferGeometries for the 9 enemy classes (10 variants)
 * and 3 boss subpart fragments, sharing the single `debrisMat` (0 draw calls at rest).
 */
export function createEnemyDebrisGeometries() {
  const geos = {};
  buildSector1Debris(geos);
  buildSector2Debris(geos);
  buildSector3BirdsDebris(geos);
  buildSector3GroundAndBossDebris(geos);
  return geos;
}
