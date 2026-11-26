import * as THREE from 'three';
import { applyAmbientOcclusion, applyHorizonDissolve } from '../graphics/materials.js';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
import { buildLoftedHull, buildSweptAirfoil, mergeStaticGeometry, freezeStaticMatrices } from './loft.js';
import { applyEnemyDamageShader, attachEnemyDamageRig } from './enemyDebris.js';

let amazonCache = null;

function createMatSet(textures) {
  const armorOrmh = textures.armorOrmhMap || textures.armorHeightMap || null;
  const venomOrmh = textures.venomOrmhMap || null;
  const wrapStd = (mat) => applyHorizonDissolve(applyAmbientOcclusion(mat, { giRole: 2.0 }));
  return {
    darkMetalMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({ color: 0x262c36, roughness: 0.42, metalness: 0.62 }),
      null,
      null,
      'az-dark'
    ),
    toucanBlackMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: 0x2a3140,
        emissive: 0x090b10,
        map: textures.armorMap,
        aoMap: armorOrmh,
        aoMapIntensity: 0.9,
        roughness: 0.36,
        metalness: 0.46,
      }),
      null,
      null,
      'az-toucan-black'
    ),
    toucanWhiteMat: wrapStd(
      new THREE.MeshStandardMaterial({
        color: 0xf4f8ff,
        emissive: 0x222630,
        roughness: 0.42,
        metalness: 0.16,
      })
    ),
    toucanBeakMat: wrapStd(
      new THREE.MeshStandardMaterial({
        color: 0xff7c18,
        emissive: 0x6a2000,
        roughness: 0.28,
        metalness: 0.24,
      })
    ),
    cobaltMat: applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.35, 1.8, 3.4) })),
    macawRedMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: 0xff4234,
        emissive: 0x3b0804,
        map: textures.armorMap,
        aoMap: armorOrmh,
        aoMapIntensity: 0.88,
        roughness: 0.36,
        metalness: 0.32,
      }),
      null,
      null,
      'az-macaw-red'
    ),
    macawBlueMat: wrapStd(
      new THREE.MeshStandardMaterial({
        color: 0x2c86ff,
        emissive: 0x0a2258,
        map: textures.armorMap,
        aoMap: armorOrmh,
        aoMapIntensity: 0.88,
        roughness: 0.34,
        metalness: 0.36,
      })
    ),
    araGreenMat: wrapStd(
      new THREE.MeshStandardMaterial({
        color: 0x4ee048,
        emissive: 0x10380c,
        roughness: 0.4,
        metalness: 0.28,
      })
    ),
    araGoldMat: wrapStd(
      new THREE.MeshStandardMaterial({
        color: 0xffbc28,
        emissive: 0x462200,
        roughness: 0.34,
        metalness: 0.36,
      })
    ),
    caymanOliveMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: 0x68ad42,
        emissive: 0x162b0b,
        map: textures.venomMap,
        aoMap: venomOrmh,
        aoMapIntensity: 0.9,
        roughness: 0.44,
        metalness: 0.32,
      }),
      null,
      null,
      'az-cayman-olive'
    ),
    caymanBellyMat: wrapStd(
      new THREE.MeshStandardMaterial({
        color: 0xbcc470,
        emissive: 0x242810,
        roughness: 0.48,
        metalness: 0.24,
      })
    ),
    toothMat: wrapStd(
      new THREE.MeshStandardMaterial({
        color: 0xfaf4e4,
        emissive: 0x383226,
        roughness: 0.3,
        metalness: 0.15,
      })
    ),
    amberGlowMat: applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(3.6, 1.65, 0.22) })),
    spiderGoldMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: 0xffde96,
        emissive: 0x423010,
        map: textures.armorMap,
        aoMap: armorOrmh,
        aoMapIntensity: 0.9,
        roughness: 0.34,
        metalness: 0.36,
      }),
      null,
      null,
      'az-spider-gold'
    ),
    spiderBlueMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: 0x2c74ff,
        emissive: 0x0a2468,
        map: textures.armorMap,
        aoMap: armorOrmh,
        aoMapIntensity: 0.9,
        roughness: 0.34,
        metalness: 0.4,
      }),
      null,
      null,
      'az-spider-blue'
    ),
    spiderCoreMat: applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.45, 2.9, 3.8) })),
  };
}

function buildToucanParts(c) {
  const bodyGeo = buildLoftedHull([
    { z: -0.9, hw: 0.22, topY: 0.48, chineY: 0.1, botY: -0.32 },
    { z: 0.2, hw: 0.72, topY: 0.62, chineY: 0.08, botY: -0.52, deckFrac: 0.62 },
    { z: 1.8, hw: 0.42, topY: 0.35, chineY: 0.0, botY: -0.3 },
    { z: 3.1, hw: 0.16, topY: 0.16, chineY: 0.0, botY: -0.14 },
  ]);
  const tailL = buildSweptAirfoil([-0.1, 0.05, 2.2], 0.5, 0.06, [-0.85, 0.16, 3.6], 0.22, 0.04);
  const tailR = buildSweptAirfoil([0.1, 0.05, 2.2], 0.5, 0.06, [0.85, 0.16, 3.6], 0.22, 0.04);
  const beakTip = buildLoftedHull([
    { z: -3.75, hw: 0.06, topY: -0.2, chineY: -0.28, botY: -0.38 },
    { z: -3.05, hw: 0.24, topY: 0.25, chineY: 0.02, botY: -0.2 },
  ]);
  c.toucanBlackBodyGeo = mergeStaticGeometry([[bodyGeo], [tailL], [tailR], [beakTip]], { withPartId: true });
  c.toucanWingLGeo = mergeStaticGeometry(
    [[buildSweptAirfoil([0, 0, 0], 1.35, 0.12, [-2.85, 0.34, 0.85], 0.36, 0.05)]],
    { withPartId: true }
  );
  c.toucanWingRGeo = mergeStaticGeometry(
    [[buildSweptAirfoil([0, 0, 0], 1.35, 0.12, [2.85, 0.34, 0.85], 0.36, 0.05)]],
    { withPartId: true }
  );

  c.toucanWhiteGeo = buildLoftedHull([
    { z: -1.15, hw: 0.48, topY: 0.42, chineY: 0.05, botY: -0.45 },
    { z: -0.25, hw: 0.62, topY: 0.36, chineY: -0.05, botY: -0.58 },
  ]);
  c.toucanBeakGeo = buildLoftedHull([
    { z: -3.12, hw: 0.22, topY: 0.24, chineY: 0.0, botY: -0.18 },
    { z: -2.05, hw: 0.36, topY: 0.52, chineY: 0.12, botY: -0.14 },
    { z: -0.95, hw: 0.42, topY: 0.56, chineY: 0.16, botY: -0.12 },
  ]);

  const eyeRingGeo = new THREE.TorusGeometry(0.16, 0.045, 6, 12);
  const thrusterGeo = new THREE.OctahedronGeometry(0.22, 0);
  c.toucanAccentGeo = mergeStaticGeometry([
    [eyeRingGeo, [-0.36, 0.3, -0.82], [0, -0.45, 0]],
    [eyeRingGeo, [0.36, 0.3, -0.82], [0, 0.45, 0]],
    [thrusterGeo, [0, 0.04, 3.05]],
  ]);
  const stripeGeo = new THREE.BoxGeometry(1.15, 0.08, 0.36);
  c.toucanWingStripeLGeo = mergeStaticGeometry([[stripeGeo, [-1.45, 0.18, 0.5], [0, 0.28, -0.14]]]);
  c.toucanWingStripeRGeo = mergeStaticGeometry([[stripeGeo, [1.45, 0.18, 0.5], [0, -0.28, 0.14]]]);

  bakeAssemblyVertexAO(
    [
      { geometry: c.toucanBlackBodyGeo },
      { geometry: c.toucanWhiteGeo },
      { geometry: c.toucanBeakGeo },
      { geometry: c.toucanWingLGeo, matrix: new THREE.Matrix4().makeTranslation(-0.55, 0.18, 0.1) },
      { geometry: c.toucanWingRGeo, matrix: new THREE.Matrix4().makeTranslation(0.55, 0.18, 0.1) },
    ],
    { radius: 2.2, strength: 1.55 }
  );
}

function buildMacawParts(c) {
  const bodyGeo = buildLoftedHull([
    { z: -1.5, hw: 0.28, topY: 0.42, chineY: 0.12, botY: -0.2 },
    { z: -0.1, hw: 0.66, topY: 0.56, chineY: 0.08, botY: -0.42, deckFrac: 0.64 },
    { z: 1.7, hw: 0.36, topY: 0.32, chineY: 0.02, botY: -0.24 },
  ]);
  const tailL = buildSweptAirfoil([-0.14, 0.06, 1.5], 0.42, 0.06, [-0.55, 0.15, 3.85], 0.16, 0.04);
  const tailR = buildSweptAirfoil([0.14, 0.06, 1.5], 0.42, 0.06, [0.55, 0.15, 3.85], 0.16, 0.04);
  c.macawBodyRedGeo = mergeStaticGeometry([[bodyGeo], [tailL], [tailR]], { withPartId: true });

  c.macawShLGeo = mergeStaticGeometry(
    [[buildSweptAirfoil([0, 0, 0], 1.35, 0.11, [-1.5, 0.2, 0.45], 1.15, 0.09)]],
    {
      withPartId: true,
    }
  );
  c.macawShRGeo = mergeStaticGeometry([[buildSweptAirfoil([0, 0, 0], 1.35, 0.11, [1.5, 0.2, 0.45], 1.15, 0.09)]], {
    withPartId: true,
  });
  c.macawGrLGeo = buildSweptAirfoil([-1.4, 0.18, 0.4], 1.15, 0.09, [-2.4, 0.04, 0.75], 0.85, 0.07);
  c.macawGrRGeo = buildSweptAirfoil([1.4, 0.18, 0.4], 1.15, 0.09, [2.4, 0.04, 0.75], 0.85, 0.07);
  c.macawBlLGeo = buildSweptAirfoil([-2.3, 0.02, 0.7], 0.88, 0.07, [-3.7, -0.52, 1.55], 0.22, 0.04);
  c.macawBlRGeo = buildSweptAirfoil([2.3, 0.02, 0.7], 0.88, 0.07, [3.7, -0.52, 1.55], 0.22, 0.04);

  c.macawGoldGeo = buildLoftedHull([
    { z: -1.1, hw: 0.42, topY: 0.18, chineY: -0.05, botY: -0.44 },
    { z: 0.4, hw: 0.52, topY: 0.14, chineY: -0.08, botY: -0.48 },
  ]);
  c.macawBeakGeo = mergeStaticGeometry(
    [
      [
        buildLoftedHull([
          { z: -2.35, hw: 0.05, topY: -0.18, chineY: -0.26, botY: -0.36 },
          { z: -1.8, hw: 0.2, topY: 0.32, chineY: 0.1, botY: -0.1 },
          { z: -1.35, hw: 0.26, topY: 0.38, chineY: 0.12, botY: -0.14 },
        ]),
      ],
    ],
    { withPartId: true }
  );
  const araEyeGeo = new THREE.OctahedronGeometry(0.13, 0);
  c.macawEyeGeo = mergeStaticGeometry([
    [araEyeGeo, [-0.24, 0.26, -1.42]],
    [araEyeGeo, [0.24, 0.26, -1.42]],
  ]);

  const mWL = new THREE.Matrix4().makeTranslation(-0.45, 0.18, -0.2);
  const mWR = new THREE.Matrix4().makeTranslation(0.45, 0.18, -0.2);
  bakeAssemblyVertexAO(
    [
      { geometry: c.macawBodyRedGeo },
      { geometry: c.macawGoldGeo },
      { geometry: c.macawBeakGeo },
      { geometry: c.macawShLGeo, matrix: mWL },
      { geometry: c.macawGrLGeo, matrix: mWL },
      { geometry: c.macawBlLGeo, matrix: mWL },
      { geometry: c.macawShRGeo, matrix: mWR },
      { geometry: c.macawGrRGeo, matrix: mWR },
      { geometry: c.macawBlRGeo, matrix: mWR },
    ],
    { radius: 2.2, strength: 1.55 }
  );
}

function buildCaymanParts(c) {
  const upperHull = buildLoftedHull([
    { z: -3.2, hw: 0.42, topY: 0.48, chineY: 0.24, botY: 0.1 },
    { z: -1.4, hw: 0.96, topY: 0.72, chineY: 0.32, botY: 0.1 },
    { z: 0.8, hw: 1.18, topY: 0.88, chineY: 0.28, botY: -0.18, deckFrac: 0.68 },
    { z: 2.8, hw: 0.52, topY: 0.48, chineY: 0.15, botY: -0.15 },
  ]);
  const finL = buildSweptAirfoil([-0.9, 0.1, -0.1], 1.5, 0.14, [-2.55, -0.05, 0.95], 0.55, 0.06);
  const finR = buildSweptAirfoil([0.9, 0.1, -0.1], 1.5, 0.14, [2.55, -0.05, 0.95], 0.55, 0.06);
  const browGeo = new THREE.BoxGeometry(0.32, 0.28, 0.55);
  const spineGeo = new THREE.ConeGeometry(0.18, 0.58, 5);
  // Note: rig.rotation.y = Math.PI flips X, so rig finR (+X) = e.mesh fin_l (bit 1) and rig finL (-X) = fin_r (bit 2)
  const oliveParts = [
    [upperHull, null, null, 0],
    [finL, null, null, 2],
    [finR, null, null, 1],
    [browGeo, [-0.52, 0.78, -1.2], null, 0],
    [browGeo, [0.52, 0.78, -1.2], null, 0],
  ];
  for (let s = 0; s < 6; s++) {
    oliveParts.push([spineGeo, [0, 0.96 - s * 0.06, -0.4 + s * 0.56], [-0.15, 0, 0], 0]);
  }
  c.caymanBodyGeo = mergeStaticGeometry(oliveParts, { withPartId: true });

  const lowerJaw = buildLoftedHull([
    { z: -3.9, hw: 0.36, topY: -0.04, chineY: -0.18, botY: -0.32 },
    { z: -2.1, hw: 0.88, topY: 0.0, chineY: -0.22, botY: -0.4 },
    { z: 0.15, hw: 1.02, topY: -0.08, chineY: -0.28, botY: -0.44 },
  ]);
  c.caymanJawGeo = lowerJaw;

  const toothGeo = new THREE.ConeGeometry(0.08, 0.34, 4);
  const upperTeeth = [];
  const lowerTeeth = [];
  for (let i = 0; i < 4; i++) {
    const tz = -2.95 + i * 0.46;
    const tx = 0.34 + i * 0.12;
    upperTeeth.push([toothGeo, [-tx, 0.04, tz], [Math.PI, 0, 0]]);
    upperTeeth.push([toothGeo, [tx, 0.04, tz], [Math.PI, 0, 0]]);
    lowerTeeth.push([toothGeo, [-tx * 0.9, 0.02, tz - 0.57]]);
    lowerTeeth.push([toothGeo, [tx * 0.9, 0.02, tz - 0.57]]);
  }
  c.caymanUpperTeethGeo = mergeStaticGeometry(upperTeeth);
  c.caymanLowerTeethGeo = mergeStaticGeometry(lowerTeeth);

  const eyeGeo = new THREE.OctahedronGeometry(0.16, 0);
  c.caymanEyeGeo = mergeStaticGeometry([
    [eyeGeo, [-0.54, 0.82, -1.42]],
    [eyeGeo, [0.54, 0.82, -1.42]],
  ]);

  const mJaw = new THREE.Matrix4().makeTranslation(0, -0.02, 0.75);
  bakeAssemblyVertexAO(
    [
      { geometry: c.caymanBodyGeo },
      { geometry: c.caymanUpperTeethGeo },
      { geometry: c.caymanJawGeo, matrix: mJaw },
      { geometry: c.caymanLowerTeethGeo, matrix: mJaw },
    ],
    { radius: 2.4, strength: 1.6 }
  );
}

function buildSpiderParts(c) {
  const hullGeo = buildLoftedHull([
    { z: -2.0, hw: 0.72, topY: 0.72, chineY: 0.18, botY: -0.42 },
    { z: -0.2, hw: 1.55, topY: 1.28, chineY: 0.25, botY: -0.62, deckFrac: 0.66 },
    { z: 1.8, hw: 1.15, topY: 0.96, chineY: 0.2, botY: -0.45 },
  ]);
  const cowlGeo = new THREE.CylinderGeometry(1.15, 1.38, 0.62, 8);
  const barrelGeo = new THREE.CylinderGeometry(0.12, 0.15, 2.1, 6);
  const fangGeo = new THREE.ConeGeometry(0.18, 0.95, 5);
  const femurGeo = buildLoftedHull([
    { z: -0.42, hw: 0.38, topY: 0.42, chineY: 0, botY: -0.36 },
    { z: 0.42, hw: 0.34, topY: 0.38, chineY: 0, botY: -0.32 },
  ]);
  const shinGeo = new THREE.CylinderGeometry(0.24, 0.12, 2.75, 6);
  const kneeCapGeo = buildLoftedHull([
    { z: -0.52, hw: 0.26, topY: 0.52, chineY: 0.1, botY: -0.24 },
    { z: 0.0, hw: 0.38, topY: 0.45, chineY: 0.06, botY: -0.32 },
    { z: 0.52, hw: 0.22, topY: 0.24, chineY: 0.0, botY: -0.24 },
  ]);
  const jointGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.65, 8);

  c.spiderBodyGoldGeo = mergeStaticGeometry([[hullGeo, null, null, 0]], { withPartId: true });
  c.spiderBodyBlueGeo = mergeStaticGeometry([[cowlGeo, [0, 1.18, -0.15], null, 0]], { withPartId: true });
  c.spiderBodyDarkGeo = mergeStaticGeometry(
    [
      [barrelGeo, [-0.72, -0.32, -1.7], [Math.PI / 2, 0, 0], 0],
      [barrelGeo, [0.72, -0.32, -1.7], [Math.PI / 2, 0, 0], 0],
      [fangGeo, [-0.42, -0.15, -2.15], [Math.PI * 0.56, 0, 0], 0],
      [fangGeo, [0.42, -0.15, -2.15], [Math.PI * 0.56, 0, 0], 0],
    ],
    { withPartId: true }
  );

  const goldLegs = [];
  const blueLegs = [];
  const darkLegs = [];
  const legAngs = [0.65, -0.65, Math.PI - 0.65, Math.PI + 0.65];
  const m = new THREE.Matrix4();
  const mRot = new THREE.Matrix4();
  const mPos = new THREE.Matrix4();
  for (let i = 0; i < legAngs.length; i++) {
    const a = legAngs[i];
    const dirX = Math.cos(a);
    const dirZ = Math.sin(a);
    // rig.rotation.y = Math.PI maps rig leg i to hitbox leg (3 - i) -> detachBit = 4 - i
    const legBit = 4 - i;
    mRot.makeRotationY(Math.atan2(-dirZ, dirX));
    mPos.makeTranslation(dirX * 1.95, 0.72, dirZ * 1.95);
    goldLegs.push([femurGeo, m.multiplyMatrices(mPos, mRot).clone(), null, legBit]);
    mPos.makeTranslation(dirX * 2.85, 0.95, dirZ * 2.85);
    blueLegs.push([kneeCapGeo, m.multiplyMatrices(mPos, mRot).clone(), null, legBit]);
    mPos.makeTranslation(dirX * 2.45, 0.72, dirZ * 2.45);
    darkLegs.push([jointGeo, mPos.clone(), null, legBit]);
    goldLegs.push([shinGeo, [dirX * 3.35, -0.35, dirZ * 3.35], [-dirZ * 0.38, 0, dirX * 0.38], legBit]);
  }
  c.spiderLegsGoldGeo = mergeStaticGeometry(goldLegs, { withPartId: true });
  c.spiderLegsBlueGeo = mergeStaticGeometry(blueLegs, { withPartId: true });
  c.spiderLegsDarkGeo = mergeStaticGeometry(darkLegs, { withPartId: true });

  const coreDome = new THREE.SphereGeometry(0.68, 12, 10);
  const coreRing = new THREE.TorusGeometry(0.88, 0.1, 6, 16);
  const eyeGeo = new THREE.OctahedronGeometry(0.14, 0);
  c.spiderCoreSpinGeo = mergeStaticGeometry([
    [coreDome, [0, 0.04, 0]],
    [coreRing, [0, -0.02, 0], [Math.PI / 2, 0, 0]],
  ]);
  c.spiderEyeGlowGeo = mergeStaticGeometry([
    [eyeGeo, [0, 0.45, -2.02]],
    [eyeGeo, [-0.34, 0.48, -1.96]],
    [eyeGeo, [0.34, 0.48, -1.96]],
  ]);

  bakeAssemblyVertexAO(
    [
      c.spiderBodyGoldGeo,
      c.spiderBodyBlueGeo,
      c.spiderBodyDarkGeo,
      c.spiderLegsGoldGeo,
      c.spiderLegsBlueGeo,
      c.spiderLegsDarkGeo,
    ],
    { radius: 2.8, strength: 1.6 }
  );
}

function getAmazonCache(textures) {
  if (amazonCache) return amazonCache;
  amazonCache = createMatSet(textures);
  buildToucanParts(amazonCache);
  buildMacawParts(amazonCache);
  buildCaymanParts(amazonCache);
  buildSpiderParts(amazonCache);
  return amazonCache;
}

function wrapRig(scale) {
  const g = new THREE.Group();
  const rig = new THREE.Group();
  rig.rotation.y = Math.PI;
  rig.matrixAutoUpdate = false;
  rig.updateMatrix();
  g.add(rig);
  g.scale.setScalar(scale);
  return { g, rig };
}

/**
 * Level 3 aerial squadron mechs alternating between articulated Mecha-Toucan
 * (flapping jet-black wings + luminous orange cannon beak) and Mecha-Ara (Macaw).
 */
export function createWaspMesh(textures, variant = 0) {
  const c = getAmazonCache(textures);
  if (variant % 2 === 0) {
    const { g, rig } = wrapRig(1.26);
    const wingL = new THREE.Group();
    wingL.position.set(-0.55, 0.18, 0.1);
    wingL.add(
      new THREE.Mesh(c.toucanWingLGeo, c.toucanBlackMat),
      new THREE.Mesh(c.toucanWingStripeLGeo, c.cobaltMat)
    );
    const wingR = new THREE.Group();
    wingR.position.set(0.55, 0.18, 0.1);
    wingR.add(
      new THREE.Mesh(c.toucanWingRGeo, c.toucanBlackMat),
      new THREE.Mesh(c.toucanWingStripeRGeo, c.cobaltMat)
    );
    const bodyMesh = new THREE.Mesh(c.toucanBlackBodyGeo, c.toucanBlackMat);
    rig.add(
      bodyMesh,
      new THREE.Mesh(c.toucanWhiteGeo, c.toucanWhiteMat),
      new THREE.Mesh(c.toucanBeakGeo, c.toucanBeakMat),
      new THREE.Mesh(c.toucanAccentGeo, c.cobaltMat),
      wingL,
      wingR
    );
    freezeStaticMatrices(rig, [wingL, wingR]);
    freezeStaticMatrices(wingL);
    freezeStaticMatrices(wingR);
    g.userData.anim = { type: 'bird', wingL, wingR };
    // rig.rotation.y = Math.PI flips sides: wingR sits on e.mesh -X (wing_l bit 1), wingL on +X (wing_r bit 2)
    attachEnemyDamageRig(g, [[bodyMesh, c.toucanBlackMat, 'az-toucan-black']], { 1: wingR, 2: wingL });
    return g;
  }

  const { g, rig } = wrapRig(1.24);
  const wingL = new THREE.Group();
  wingL.position.set(-0.45, 0.18, -0.2);
  wingL.add(
    new THREE.Mesh(c.macawShLGeo, c.macawRedMat),
    new THREE.Mesh(c.macawGrLGeo, c.araGreenMat),
    new THREE.Mesh(c.macawBlLGeo, c.macawBlueMat)
  );
  const wingR = new THREE.Group();
  wingR.position.set(0.45, 0.18, -0.2);
  wingR.add(
    new THREE.Mesh(c.macawShRGeo, c.macawRedMat),
    new THREE.Mesh(c.macawGrRGeo, c.araGreenMat),
    new THREE.Mesh(c.macawBlRGeo, c.macawBlueMat)
  );
  const macawBody = new THREE.Mesh(c.macawBodyRedGeo, c.macawRedMat);
  rig.add(
    macawBody,
    new THREE.Mesh(c.macawGoldGeo, c.araGoldMat),
    new THREE.Mesh(c.macawBeakGeo, c.darkMetalMat),
    new THREE.Mesh(c.macawEyeGeo, c.amberGlowMat),
    wingL,
    wingR
  );
  freezeStaticMatrices(rig, [wingL, wingR]);
  freezeStaticMatrices(wingL);
  freezeStaticMatrices(wingR);
  g.userData.anim = { type: 'bird', wingL, wingR };
  attachEnemyDamageRig(g, [[macawBody, c.macawRedMat, 'az-macaw-red']], { 1: wingR, 2: wingL });
  return g;
}

/**
 * Level 3 water-skimming Mecha-Caiman hunter with articulated snapping jaw,
 * serrated dorsal spine, raised golden eye ridges, and hydrofoil wakes.
 */
export function createPiranhaMesh(textures) {
  const c = getAmazonCache(textures);
  const { g, rig } = wrapRig(1.24);
  const jawPivot = new THREE.Group();
  jawPivot.position.set(0, -0.02, 0.75);
  jawPivot.add(
    new THREE.Mesh(c.caymanJawGeo, c.caymanBellyMat),
    new THREE.Mesh(c.caymanLowerTeethGeo, c.toothMat)
  );

  const bodyMesh = new THREE.Mesh(c.caymanBodyGeo, c.caymanOliveMat);
  rig.add(
    bodyMesh,
    new THREE.Mesh(c.caymanUpperTeethGeo, c.toothMat),
    new THREE.Mesh(c.caymanEyeGeo, c.amberGlowMat),
    jawPivot
  );
  freezeStaticMatrices(rig, [jawPivot]);
  freezeStaticMatrices(jawPivot);
  g.userData.anim = { type: 'caiman', jawPivot };
  attachEnemyDamageRig(g, [[bodyMesh, c.caymanOliveMat, 'az-cayman-olive']]);
  return g;
}

/**
 * Level 3 hovering Mecha-Mygale (Tarantula Gunship) with articulated spider leg frame,
 * spinning dorsal cyan plasma core dome, and twin underslung barrels.
 */
export function createCaymanMesh(textures) {
  const c = getAmazonCache(textures);
  const { g, rig } = wrapRig(1.22);
  const coreSpinner = new THREE.Group();
  coreSpinner.position.set(0, 1.44, -0.15);
  coreSpinner.add(new THREE.Mesh(c.spiderCoreSpinGeo, c.spiderCoreMat));

  const legsGold = new THREE.Mesh(c.spiderLegsGoldGeo, c.spiderGoldMat);
  const legsBlue = new THREE.Mesh(c.spiderLegsBlueGeo, c.spiderBlueMat);
  const legsDark = new THREE.Mesh(c.spiderLegsDarkGeo, c.darkMetalMat);
  const legsPivot = new THREE.Group();
  legsPivot.add(legsGold, legsBlue, legsDark);

  const bodyGold = new THREE.Mesh(c.spiderBodyGoldGeo, c.spiderGoldMat);
  const bodyBlue = new THREE.Mesh(c.spiderBodyBlueGeo, c.spiderBlueMat);
  const bodyDark = new THREE.Mesh(c.spiderBodyDarkGeo, c.darkMetalMat);
  rig.add(
    bodyGold,
    bodyBlue,
    bodyDark,
    new THREE.Mesh(c.spiderEyeGlowGeo, c.spiderCoreMat),
    coreSpinner,
    legsPivot
  );
  freezeStaticMatrices(rig, [coreSpinner, legsPivot]);
  freezeStaticMatrices(legsPivot);
  g.userData.anim = { type: 'spider', coreSpinner, legsPivot };
  attachEnemyDamageRig(g, [
    [bodyGold, c.spiderGoldMat, 'az-spider-gold'],
    [bodyBlue, c.spiderBlueMat, 'az-spider-blue'],
    [bodyDark, c.darkMetalMat, 'az-dark'],
    [legsGold, c.spiderGoldMat, 'az-spider-gold'],
    [legsBlue, c.spiderBlueMat, 'az-spider-blue'],
    [legsDark, c.darkMetalMat, 'az-dark'],
  ]);
  return g;
}
