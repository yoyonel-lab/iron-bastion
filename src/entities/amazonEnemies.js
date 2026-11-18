import * as THREE from 'three';
import { buildLoftedHull, buildSweptAirfoil, mergeStaticGeometry, freezeStaticMatrices } from './loft.js';

let amazonCache = null;

function createMatSet(textures) {
  return {
    darkMetalMat: new THREE.MeshStandardMaterial({ color: 0x262c36, roughness: 0.42, metalness: 0.62 }),
    toucanBlackMat: new THREE.MeshStandardMaterial({
      color: 0x2a3140,
      emissive: 0x090b10,
      map: textures.armorMap,
      roughness: 0.36,
      metalness: 0.46,
    }),
    toucanWhiteMat: new THREE.MeshStandardMaterial({
      color: 0xf4f8ff,
      emissive: 0x222630,
      roughness: 0.42,
      metalness: 0.16,
    }),
    toucanBeakMat: new THREE.MeshStandardMaterial({
      color: 0xff7c18,
      emissive: 0x6a2000,
      roughness: 0.28,
      metalness: 0.24,
    }),
    cobaltMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.35, 1.8, 3.4) }),
    macawRedMat: new THREE.MeshStandardMaterial({
      color: 0xff4234,
      emissive: 0x3b0804,
      map: textures.armorMap,
      roughness: 0.36,
      metalness: 0.32,
    }),
    macawBlueMat: new THREE.MeshStandardMaterial({
      color: 0x2c86ff,
      emissive: 0x0a2258,
      map: textures.armorMap,
      roughness: 0.34,
      metalness: 0.36,
    }),
    araGreenMat: new THREE.MeshStandardMaterial({
      color: 0x4ee048,
      emissive: 0x10380c,
      roughness: 0.4,
      metalness: 0.28,
    }),
    araGoldMat: new THREE.MeshStandardMaterial({
      color: 0xffbc28,
      emissive: 0x462200,
      roughness: 0.34,
      metalness: 0.36,
    }),
    caymanOliveMat: new THREE.MeshStandardMaterial({
      color: 0x68ad42,
      emissive: 0x162b0b,
      map: textures.venomMap,
      roughness: 0.44,
      metalness: 0.32,
    }),
    caymanBellyMat: new THREE.MeshStandardMaterial({
      color: 0xbcc470,
      emissive: 0x242810,
      roughness: 0.48,
      metalness: 0.24,
    }),
    toothMat: new THREE.MeshStandardMaterial({
      color: 0xfaf4e4,
      emissive: 0x383226,
      roughness: 0.3,
      metalness: 0.15,
    }),
    amberGlowMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(3.6, 1.65, 0.22) }),
    wakeMat: new THREE.MeshBasicMaterial({
      color: 0xdff5ff,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    spiderGoldMat: new THREE.MeshStandardMaterial({
      color: 0xffde96,
      emissive: 0x423010,
      map: textures.armorMap,
      roughness: 0.34,
      metalness: 0.36,
    }),
    spiderBlueMat: new THREE.MeshStandardMaterial({
      color: 0x2c74ff,
      emissive: 0x0a2468,
      map: textures.armorMap,
      roughness: 0.34,
      metalness: 0.4,
    }),
    spiderCoreMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.45, 2.9, 3.8) }),
  };
}

function buildToucanParts(c) {
  const bodyGeo = buildLoftedHull([
    { z: -0.9, hw: 0.22, topY: 0.48, chineY: 0.1, botY: -0.32 },
    { z: 0.2, hw: 0.72, topY: 0.62, chineY: 0.08, botY: -0.52, deckFrac: 0.62 },
    { z: 1.8, hw: 0.42, topY: 0.35, chineY: 0.0, botY: -0.3 },
    { z: 3.1, hw: 0.16, topY: 0.16, chineY: 0.0, botY: -0.14 },
  ]);
  const wingL = buildSweptAirfoil([-0.55, 0.18, 0.1], 1.35, 0.12, [-3.4, 0.52, 0.95], 0.36, 0.05);
  const wingR = buildSweptAirfoil([0.55, 0.18, 0.1], 1.35, 0.12, [3.4, 0.52, 0.95], 0.36, 0.05);
  const tailL = buildSweptAirfoil([-0.1, 0.05, 2.2], 0.5, 0.06, [-0.85, 0.16, 3.6], 0.22, 0.04);
  const tailR = buildSweptAirfoil([0.1, 0.05, 2.2], 0.5, 0.06, [0.85, 0.16, 3.6], 0.22, 0.04);
  const beakTip = buildLoftedHull([
    { z: -3.75, hw: 0.06, topY: -0.2, chineY: -0.28, botY: -0.38 },
    { z: -3.05, hw: 0.24, topY: 0.25, chineY: 0.02, botY: -0.2 },
  ]);
  c.toucanBlackGeo = mergeStaticGeometry([[bodyGeo], [wingL], [wingR], [tailL], [tailR], [beakTip]]);

  const bibGeo = buildLoftedHull([
    { z: -1.15, hw: 0.48, topY: 0.42, chineY: 0.05, botY: -0.45 },
    { z: -0.25, hw: 0.62, topY: 0.36, chineY: -0.05, botY: -0.58 },
  ]);
  c.toucanWhiteGeo = bibGeo;

  const beakGeo = buildLoftedHull([
    { z: -3.12, hw: 0.22, topY: 0.24, chineY: 0.0, botY: -0.18 },
    { z: -2.05, hw: 0.36, topY: 0.52, chineY: 0.12, botY: -0.14 },
    { z: -0.95, hw: 0.42, topY: 0.56, chineY: 0.16, botY: -0.12 },
  ]);
  c.toucanBeakGeo = beakGeo;

  const eyeRingGeo = new THREE.TorusGeometry(0.16, 0.045, 6, 12);
  const wingStripeGeo = new THREE.BoxGeometry(1.15, 0.08, 0.36);
  const thrusterGeo = new THREE.OctahedronGeometry(0.22, 0);
  c.toucanAccentGeo = mergeStaticGeometry([
    [eyeRingGeo, [-0.36, 0.3, -0.82], [0, -0.45, 0]],
    [eyeRingGeo, [0.36, 0.3, -0.82], [0, 0.45, 0]],
    [wingStripeGeo, [-2.0, 0.36, 0.6], [0, 0.28, -0.14]],
    [wingStripeGeo, [2.0, 0.36, 0.6], [0, -0.28, 0.14]],
    [thrusterGeo, [0, 0.04, 3.05]],
  ]);
}

function buildMacawParts(c) {
  const bodyGeo = buildLoftedHull([
    { z: -1.5, hw: 0.28, topY: 0.42, chineY: 0.12, botY: -0.2 },
    { z: -0.1, hw: 0.66, topY: 0.56, chineY: 0.08, botY: -0.42, deckFrac: 0.64 },
    { z: 1.7, hw: 0.36, topY: 0.32, chineY: 0.02, botY: -0.24 },
  ]);
  const shL = buildSweptAirfoil([-0.45, 0.18, -0.2], 1.35, 0.11, [-1.95, 0.38, 0.25], 1.15, 0.09);
  const shR = buildSweptAirfoil([0.45, 0.18, -0.2], 1.35, 0.11, [1.95, 0.38, 0.25], 1.15, 0.09);
  const tailL = buildSweptAirfoil([-0.14, 0.06, 1.5], 0.42, 0.06, [-0.55, 0.15, 3.85], 0.16, 0.04);
  const tailR = buildSweptAirfoil([0.14, 0.06, 1.5], 0.42, 0.06, [0.55, 0.15, 3.85], 0.16, 0.04);
  c.macawRedGeo = mergeStaticGeometry([[bodyGeo], [shL], [shR], [tailL], [tailR]]);

  const grL = buildSweptAirfoil([-1.85, 0.36, 0.2], 1.15, 0.09, [-2.85, 0.22, 0.55], 0.85, 0.07);
  const grR = buildSweptAirfoil([1.85, 0.36, 0.2], 1.15, 0.09, [2.85, 0.22, 0.55], 0.85, 0.07);
  c.macawGreenGeo = mergeStaticGeometry([[grL], [grR]]);

  const blL = buildSweptAirfoil([-2.75, 0.2, 0.5], 0.88, 0.07, [-4.15, -0.35, 1.35], 0.22, 0.04);
  const blR = buildSweptAirfoil([2.75, 0.2, 0.5], 0.88, 0.07, [4.15, -0.35, 1.35], 0.22, 0.04);
  c.macawBlueGeo = mergeStaticGeometry([[blL], [blR]]);

  const breastGeo = buildLoftedHull([
    { z: -1.1, hw: 0.42, topY: 0.18, chineY: -0.05, botY: -0.44 },
    { z: 0.4, hw: 0.52, topY: 0.14, chineY: -0.08, botY: -0.48 },
  ]);
  c.macawGoldGeo = breastGeo;

  const hookBeakGeo = buildLoftedHull([
    { z: -2.35, hw: 0.05, topY: -0.18, chineY: -0.26, botY: -0.36 },
    { z: -1.8, hw: 0.2, topY: 0.32, chineY: 0.1, botY: -0.1 },
    { z: -1.35, hw: 0.26, topY: 0.38, chineY: 0.12, botY: -0.14 },
  ]);
  const araEyeGeo = new THREE.OctahedronGeometry(0.13, 0);
  c.macawBeakGeo = hookBeakGeo;
  c.macawEyeGeo = mergeStaticGeometry([
    [araEyeGeo, [-0.24, 0.26, -1.42]],
    [araEyeGeo, [0.24, 0.26, -1.42]],
  ]);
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
  const oliveParts = [[upperHull], [finL], [finR], [browGeo, [-0.52, 0.78, -1.2]], [browGeo, [0.52, 0.78, -1.2]]];
  for (let s = 0; s < 6; s++) {
    oliveParts.push([spineGeo, [0, 0.96 - s * 0.06, -0.4 + s * 0.56], [-0.15, 0, 0]]);
  }
  c.caymanBodyGeo = mergeStaticGeometry(oliveParts);

  const lowerJaw = buildLoftedHull([
    { z: -3.15, hw: 0.36, topY: -0.06, chineY: -0.2, botY: -0.34 },
    { z: -1.35, hw: 0.88, topY: -0.02, chineY: -0.24, botY: -0.42 },
    { z: 0.9, hw: 1.02, topY: -0.1, chineY: -0.3, botY: -0.46 },
  ]);
  c.caymanBellyGeo = lowerJaw;

  const toothGeo = new THREE.ConeGeometry(0.08, 0.34, 4);
  const teeth = [];
  for (let i = 0; i < 4; i++) {
    const tz = -2.95 + i * 0.46;
    const tx = 0.34 + i * 0.12;
    teeth.push([toothGeo, [-tx, 0.04, tz], [Math.PI, 0, 0]]);
    teeth.push([toothGeo, [tx, 0.04, tz], [Math.PI, 0, 0]]);
    teeth.push([toothGeo, [-tx * 0.9, -0.02, tz + 0.18]]);
    teeth.push([toothGeo, [tx * 0.9, -0.02, tz + 0.18]]);
  }
  c.caymanTeethGeo = mergeStaticGeometry(teeth);

  const eyeGeo = new THREE.OctahedronGeometry(0.16, 0);
  c.caymanEyeGeo = mergeStaticGeometry([
    [eyeGeo, [-0.54, 0.82, -1.42]],
    [eyeGeo, [0.54, 0.82, -1.42]],
  ]);

  const wakeGeo = new THREE.PlaneGeometry(0.7, 5.8);
  c.caymanWakeGeo = mergeStaticGeometry([
    [wakeGeo, [-1.6, -0.35, 3.1], [-Math.PI / 2, 0, -0.22]],
    [wakeGeo, [1.6, -0.35, 3.1], [-Math.PI / 2, 0, 0.22]],
  ]);
}

function buildSpiderParts(c) {
  const hullGeo = buildLoftedHull([
    { z: -2.0, hw: 0.72, topY: 0.72, chineY: 0.18, botY: -0.42 },
    { z: -0.2, hw: 1.55, topY: 1.28, chineY: 0.25, botY: -0.62, deckFrac: 0.66 },
    { z: 1.8, hw: 1.15, topY: 0.96, chineY: 0.2, botY: -0.45 },
  ]);
  const femurGeo = buildLoftedHull([
    { z: -0.42, hw: 0.38, topY: 0.42, chineY: 0, botY: -0.36 },
    { z: 0.42, hw: 0.34, topY: 0.38, chineY: 0, botY: -0.32 },
  ]);
  const shinGeo = new THREE.CylinderGeometry(0.24, 0.12, 2.75, 6);
  const legAngs = [0.65, -0.65, Math.PI - 0.65, Math.PI + 0.65];
  const goldParts = [[hullGeo]];
  const blueParts = [];
  const darkParts = [];
  const kneeCapGeo = buildLoftedHull([
    { z: -0.52, hw: 0.26, topY: 0.52, chineY: 0.1, botY: -0.24 },
    { z: 0.0, hw: 0.38, topY: 0.45, chineY: 0.06, botY: -0.32 },
    { z: 0.52, hw: 0.22, topY: 0.24, chineY: 0.0, botY: -0.24 },
  ]);
  const jointGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.65, 8);
  const fangGeo = new THREE.ConeGeometry(0.18, 0.95, 5);
  const barrelGeo = new THREE.CylinderGeometry(0.12, 0.15, 2.1, 6);

  const cowlGeo = new THREE.CylinderGeometry(1.15, 1.38, 0.62, 8);
  blueParts.push([cowlGeo, [0, 1.18, -0.15]]);

  const m = new THREE.Matrix4();
  const mRot = new THREE.Matrix4();
  const mPos = new THREE.Matrix4();
  for (let i = 0; i < legAngs.length; i++) {
    const a = legAngs[i];
    const dirX = Math.cos(a);
    const dirZ = Math.sin(a);
    const rotY = Math.atan2(-dirZ, dirX);

    mRot.makeRotationY(rotY);
    mPos.makeTranslation(dirX * 1.95, 0.72, dirZ * 1.95);
    m.multiplyMatrices(mPos, mRot);
    goldParts.push([femurGeo, m.clone()]);

    mPos.makeTranslation(dirX * 2.85, 0.95, dirZ * 2.85);
    m.multiplyMatrices(mPos, mRot);
    blueParts.push([kneeCapGeo, m.clone()]);

    mPos.makeTranslation(dirX * 2.45, 0.72, dirZ * 2.45);
    darkParts.push([jointGeo, mPos.clone()]);

    goldParts.push([shinGeo, [dirX * 3.35, -0.35, dirZ * 3.35], [-dirZ * 0.38, 0, dirX * 0.38]]);
  }
  darkParts.push([barrelGeo, [-0.72, -0.32, -1.7], [Math.PI / 2, 0, 0]]);
  darkParts.push([barrelGeo, [0.72, -0.32, -1.7], [Math.PI / 2, 0, 0]]);
  darkParts.push([fangGeo, [-0.42, -0.15, -2.15], [Math.PI * 0.56, 0, 0]]);
  darkParts.push([fangGeo, [0.42, -0.15, -2.15], [Math.PI * 0.56, 0, 0]]);

  c.spiderGoldGeo = mergeStaticGeometry(goldParts);
  c.spiderBlueGeo = mergeStaticGeometry(blueParts);
  c.spiderDarkGeo = mergeStaticGeometry(darkParts);

  const coreDome = new THREE.SphereGeometry(0.68, 12, 10);
  const coreRing = new THREE.TorusGeometry(0.88, 0.1, 6, 16);
  const eyeGeo = new THREE.OctahedronGeometry(0.14, 0);
  c.spiderGlowGeo = mergeStaticGeometry([
    [coreDome, [0, 1.48, -0.15]],
    [coreRing, [0, 1.42, -0.15], [Math.PI / 2, 0, 0]],
    [eyeGeo, [0, 0.45, -2.02]],
    [eyeGeo, [-0.34, 0.48, -1.96]],
    [eyeGeo, [0.34, 0.48, -1.96]],
  ]);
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

function orientAndFreeze(g) {
  for (let i = 0; i < g.children.length; i++) {
    g.children[i].rotation.y = Math.PI;
  }
  return freezeStaticMatrices(g);
}

/**
 * Level 3 aerial squadron mechs alternating between Mecha-Toucan (Toco cannon beak)
 * and Mecha-Ara (tri-color swept-wing Macaw interceptor).
 */
export function createWaspMesh(textures, variant = 0) {
  const c = getAmazonCache(textures);
  const g = new THREE.Group();
  if (variant % 2 === 0) {
    g.add(new THREE.Mesh(c.toucanBlackGeo, c.toucanBlackMat));
    g.add(new THREE.Mesh(c.toucanWhiteGeo, c.toucanWhiteMat));
    g.add(new THREE.Mesh(c.toucanBeakGeo, c.toucanBeakMat));
    g.add(new THREE.Mesh(c.toucanAccentGeo, c.cobaltMat));
    g.scale.setScalar(1.26);
  } else {
    g.add(new THREE.Mesh(c.macawRedGeo, c.macawRedMat));
    g.add(new THREE.Mesh(c.macawGreenGeo, c.araGreenMat));
    g.add(new THREE.Mesh(c.macawBlueGeo, c.macawBlueMat));
    g.add(new THREE.Mesh(c.macawGoldGeo, c.araGoldMat));
    g.add(new THREE.Mesh(c.macawBeakGeo, c.darkMetalMat));
    g.add(new THREE.Mesh(c.macawEyeGeo, c.amberGlowMat));
    g.scale.setScalar(1.24);
  }
  return orientAndFreeze(g);
}

/**
 * Level 3 water-skimming Mecha-Caiman / Iguana hunter with serrated dorsal spine,
 * raised golden eye ridges, gaping fanged jaws, and hydrofoil wakes.
 */
export function createPiranhaMesh(textures) {
  const c = getAmazonCache(textures);
  const g = new THREE.Group();
  g.add(new THREE.Mesh(c.caymanBodyGeo, c.caymanOliveMat));
  g.add(new THREE.Mesh(c.caymanBellyGeo, c.caymanBellyMat));
  g.add(new THREE.Mesh(c.caymanTeethGeo, c.toothMat));
  g.add(new THREE.Mesh(c.caymanEyeGeo, c.amberGlowMat));
  g.add(new THREE.Mesh(c.caymanWakeGeo, c.wakeMat));
  g.scale.setScalar(1.24);
  return orientAndFreeze(g);
}

/**
 * Level 3 heavy hovering strafe gunship: 4-legged gold/cobalt Mecha-Mygale (Tarantula)
 * with glowing cyan dorsal plasma core and twin underslung cannons.
 */
export function createCaymanMesh(textures) {
  const c = getAmazonCache(textures);
  const g = new THREE.Group();
  g.add(new THREE.Mesh(c.spiderGoldGeo, c.spiderGoldMat));
  g.add(new THREE.Mesh(c.spiderBlueGeo, c.spiderBlueMat));
  g.add(new THREE.Mesh(c.spiderDarkGeo, c.darkMetalMat));
  g.add(new THREE.Mesh(c.spiderGlowGeo, c.spiderCoreMat));
  g.scale.setScalar(1.22);
  return orientAndFreeze(g);
}
