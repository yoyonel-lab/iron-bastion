import * as THREE from 'three';
import { FACTION_ENERGY, SURFACE_HEX, hdrColor } from '../graphics/palette.js';
import { applyHorizonDissolve } from '../graphics/materials.js';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
import { buildLoftedHull, buildSweptAirfoil, mergeStaticGeometry, freezeStaticMatrices } from './loft.js';
import { applyEnemyDamageShader, attachEnemyDamageRig } from './enemyDebris.js';
export { createWaspMesh, createPiranhaMesh, createCaymanMesh } from './amazonEnemies.js';

let enemyAssetCache = null;

function getEnemyAssets(textures) {
  if (enemyAssetCache) return enemyAssetCache;
  const armorOrmh = textures.armorOrmhMap || textures.armorHeightMap || null;
  const venomOrmh = textures.venomOrmhMap || null;
  enemyAssetCache = {
    xfoilBodyMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: textures.venomMap,
        aoMap: venomOrmh,
        aoMapIntensity: 0.88,
        roughness: 0.34,
        metalness: 0.65,
      }),
      null,
      null,
      'xfoil-body'
    ),
    xfoilEnergyMat: applyEnemyDamageShader(
      new THREE.MeshBasicMaterial({
        color: hdrColor(FACTION_ENERGY.xfoilEnergy),
        side: THREE.DoubleSide,
      }),
      null,
      null,
      'xfoil-energy'
    ),
    xfoilEyeMat: applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.xfoilEye) })),
    xfoilCoreGeo: buildLoftedHull([
      { z: -2.2, hw: 0.04, topY: 0.04, chineY: 0.0, botY: -0.04 },
      { z: -0.8, hw: 0.42, topY: 0.32, chineY: 0.02, botY: -0.26 },
      { z: 0.9, hw: 0.36, topY: 0.28, chineY: 0.02, botY: -0.22 },
      { z: 2.0, hw: 0.16, topY: 0.14, chineY: 0.0, botY: -0.14 },
    ]),
    xfoilEyeGeo: new THREE.OctahedronGeometry(0.16, 0),
    xfoilSparGeo: buildSweptAirfoil([0.25, 0, -0.35], 0.95, 0.1, [2.75, 0, 0.55], 0.32, 0.05),
    xfoilSegGeos: [0, 1, 2].map((s) => new THREE.PlaneGeometry(0.62, 0.42 - s * 0.08)),

    frigateCrimsonMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.frigateCrimson,
        map: textures.armorMap,
        aoMap: armorOrmh,
        aoMapIntensity: 0.92,
        roughness: 0.42,
        metalness: 0.45,
      }),
      null,
      null,
      'frigate-hull'
    ),
    frigateDarkMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.frigateDark,
        roughness: 0.38,
        metalness: 0.7,
      }),
      null,
      null,
      'frigate-dark'
    ),
    frigateThrusterMat: applyEnemyDamageShader(
      new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.xfoilEnergy) }),
      null,
      null,
      'frigate-nozzle'
    ),
    frigateHullGeo: buildLoftedHull([
      { z: -4.8, hw: 1.6, topY: 0.35, chineY: 0.0, botY: -0.35, deckFrac: 0.58 },
      { z: -2.2, hw: 4.4, topY: 0.92, chineY: 0.05, botY: -0.78, deckFrac: 0.62 },
      { z: 1.4, hw: 3.9, topY: 0.88, chineY: 0.05, botY: -0.72, deckFrac: 0.56 },
      { z: 4.6, hw: 1.8, topY: 0.45, chineY: 0.0, botY: -0.45, deckFrac: 0.45 },
    ]),
    frigateDorsalGeo: buildLoftedHull([
      { z: -1.4, hw: 0.55, topY: 0.85, chineY: 0.82, botY: 0.78 },
      { z: 0.4, hw: 0.72, topY: 3.2, chineY: 1.6, botY: 0.78 },
      { z: 2.2, hw: 0.35, topY: 1.4, chineY: 1.0, botY: 0.78 },
    ]),
    frigateVentralGeo: buildLoftedHull([
      { z: -1.0, hw: 0.45, topY: -0.7, chineY: -0.8, botY: -0.9 },
      { z: 0.5, hw: 0.6, topY: -0.7, chineY: -1.6, botY: -2.6 },
      { z: 1.9, hw: 0.3, topY: -0.7, chineY: -1.1, botY: -1.4 },
    ]),
    frigatePodGeo: buildLoftedHull([
      { z: -0.6, hw: 0.48, topY: 0.42, chineY: 0, botY: -0.42 },
      { z: 2.6, hw: 0.44, topY: 0.38, chineY: 0, botY: -0.38 },
    ]),
    frigateNozzleGeo: new THREE.CircleGeometry(0.35, 12),

    skimmerMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.skimmerSlate,
        map: textures.venomMap,
        aoMap: venomOrmh,
        aoMapIntensity: 0.88,
        roughness: 0.35,
        metalness: 0.65,
      }),
      null,
      null,
      'skimmer-body'
    ),
    skimmerCanopyMat: applyHorizonDissolve(
      new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.skimmerCanopy) })
    ),
    skimmerPontGeo: buildLoftedHull([
      { z: -2.4, hw: 0.04, topY: 0.12, chineY: 0.0, botY: -0.15 },
      { z: -0.5, hw: 0.36, topY: 0.38, chineY: 0.06, botY: -0.18 },
      { z: 1.9, hw: 0.3, topY: 0.3, chineY: 0.04, botY: -0.16 },
    ]),
    skimmerBridgeGeo: buildSweptAirfoil([-0.9, 0.22, -0.6], 1.7, 0.22, [0.9, 0.22, -0.6], 1.7, 0.22),
    skimmerCanopyGeo: new THREE.OctahedronGeometry(0.28, 0),

    crawlerSandMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.crawlerSand,
        map: textures.armorMap,
        aoMap: armorOrmh,
        aoMapIntensity: 0.92,
        roughness: 0.56,
        metalness: 0.34,
      }),
      null,
      null,
      'crawler-sand'
    ),
    crawlerDarkMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.crawlerDark,
        roughness: 0.44,
        metalness: 0.65,
      }),
      null,
      null,
      'crawler-dark'
    ),
    crawlerVisorMat: applyHorizonDissolve(
      new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.crawlerVisor) })
    ),
    crawlerHullGeo: buildLoftedHull([
      { z: -2.3, hw: 0.9, topY: 0.45, chineY: 0.15, botY: -0.25, deckFrac: 0.72 },
      { z: -0.3, hw: 1.85, topY: 0.85, chineY: 0.3, botY: -0.35, deckFrac: 0.78 },
      { z: 2.1, hw: 1.55, topY: 0.72, chineY: 0.22, botY: -0.32, deckFrac: 0.7 },
    ]),
    crawlerTurretGeo: buildLoftedHull([
      { z: -1.0, hw: 0.65, topY: 1.35, chineY: 1.05, botY: 0.82 },
      { z: 1.1, hw: 0.82, topY: 1.28, chineY: 1.02, botY: 0.82 },
    ]),
    crawlerBarrelGeo: new THREE.CylinderGeometry(0.11, 0.13, 2.0, 6),
    crawlerVisorGeo: new THREE.BoxGeometry(0.85, 0.2, 0.22),

    gunshipMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.gunshipHull,
        map: textures.armorMap,
        aoMap: armorOrmh,
        aoMapIntensity: 0.92,
        roughness: 0.45,
        metalness: 0.48,
      }),
      null,
      null,
      'gunship-body'
    ),
    gunshipHullGeo: buildLoftedHull([
      { z: -3.6, hw: 0.45, topY: 0.4, chineY: 0.05, botY: -0.38 },
      { z: -1.1, hw: 1.45, topY: 1.1, chineY: 0.15, botY: -0.72, deckFrac: 0.62 },
      { z: 1.8, hw: 1.15, topY: 0.88, chineY: 0.1, botY: -0.58 },
      { z: 3.8, hw: 0.35, topY: 0.42, chineY: 0.05, botY: -0.3 },
    ]),
    gunshipWingRGeo: buildSweptAirfoil([0.8, 0.25, -0.8], 1.8, 0.18, [3.8, 0.45, -0.2], 1.1, 0.14),
    gunshipWingLGeo: buildSweptAirfoil([-0.8, 0.25, -0.8], 1.8, 0.18, [-3.8, 0.45, -0.2], 1.1, 0.14),
    gunshipNacelleGeo: new THREE.CylinderGeometry(0.68, 0.72, 1.5, 10),
    gunshipRotorGeo: new THREE.RingGeometry(0.55, 1.25, 12),
    gunshipBladeGeoA: new THREE.BoxGeometry(2.35, 0.16, 0.04),
    gunshipBladeGeoB: new THREE.BoxGeometry(0.16, 2.35, 0.04),

    interceptorMat: applyEnemyDamageShader(
      new THREE.MeshStandardMaterial({
        color: SURFACE_HEX.interceptorOrange,
        map: textures.venomMap,
        aoMap: venomOrmh,
        aoMapIntensity: 0.88,
        roughness: 0.32,
        metalness: 0.68,
      }),
      null,
      null,
      'interceptor-body'
    ),
    interceptorCoreGeo: buildLoftedHull([
      { z: -2.4, hw: 0.05, topY: 0.06, chineY: 0, botY: -0.06 },
      { z: -0.4, hw: 0.52, topY: 0.34, chineY: 0.04, botY: -0.22 },
      { z: 1.8, hw: 0.36, topY: 0.26, chineY: 0.02, botY: -0.18 },
    ]),
    interceptorWingRGeo: buildSweptAirfoil([0.32, 0.02, 0.9], 1.45, 0.09, [2.4, -0.18, -1.15], 0.38, 0.04),
    interceptorWingLGeo: buildSweptAirfoil([-0.32, 0.02, 0.9], 1.45, 0.09, [-2.4, -0.18, -1.15], 0.38, 0.04),
  };
  return enemyAssetCache;
}

function buildPreMergedEnemyGeos(a) {
  const mWing = new THREE.Matrix4();
  const mSeg = new THREE.Matrix4();
  const mLoc = new THREE.Matrix4();
  const bodyParts = [[a.xfoilCoreGeo, null, null, 0]];
  const energyParts = [];
  const xfoilSpecs = [
    [0.62, 1],
    [-0.62, 2],
    [Math.PI - 0.62, 2],
    [Math.PI + 0.62, 1],
  ];
  for (let i = 0; i < xfoilSpecs.length; i++) {
    const [ang, partBit] = xfoilSpecs[i];
    mWing.makeRotationZ(ang);
    bodyParts.push([a.xfoilSparGeo, mWing.clone(), null, partBit]);
    for (let s = 0; s < 3; s++) {
      mLoc.makeRotationX(Math.PI / 2);
      mLoc.setPosition(0.85 + s * 0.68, 0, 0.48 + s * 0.22);
      mSeg.multiplyMatrices(mWing, mLoc);
      energyParts.push([a.xfoilSegGeos[s], mSeg.clone(), null, partBit]);
    }
  }
  a.xfoilMergedBodyGeo = mergeStaticGeometry(bodyParts, { withPartId: true });
  a.xfoilMergedEnergyGeo = mergeStaticGeometry(energyParts, { withPartId: true });
  a.frigateMergedHullGeo = mergeStaticGeometry([[a.frigateHullGeo, null, null, 0]], { withPartId: true });
  a.frigateMergedDarkGeo = mergeStaticGeometry(
    [
      [a.frigateDorsalGeo, null, null, 0],
      [a.frigateVentralGeo, null, null, 3],
      [a.frigatePodGeo, [-3.8, 0.1, 0], null, 1],
      [a.frigatePodGeo, [3.8, 0.1, 0], null, 2],
    ],
    { withPartId: true }
  );
  a.frigateMergedNozzleGeo = mergeStaticGeometry(
    [
      [a.frigateNozzleGeo, [-3.8, 0.1, 2.62], null, 1],
      [a.frigateNozzleGeo, [3.8, 0.1, 2.62], null, 2],
    ],
    { withPartId: true }
  );
  a.skimmerMergedBodyGeo = mergeStaticGeometry(
    [
      [a.skimmerPontGeo, [-0.95, 0, 0], null, 0],
      [a.skimmerPontGeo, [0.95, 0, 0], null, 0],
      [a.skimmerBridgeGeo, null, null, 0],
    ],
    { withPartId: true }
  );
  a.crawlerMergedHullGeo = mergeStaticGeometry([[a.crawlerHullGeo, null, null, 0]], { withPartId: true });
  a.crawlerMergedDarkGeo = mergeStaticGeometry(
    [
      [a.crawlerTurretGeo, null, null, 0],
      [a.crawlerBarrelGeo, [-0.32, 1.08, -1.75], [Math.PI / 2, 0, 0], 0],
      [a.crawlerBarrelGeo, [0.32, 1.08, -1.75], [Math.PI / 2, 0, 0], 0],
    ],
    { withPartId: true }
  );
  a.gunshipMergedBodyGeo = mergeStaticGeometry(
    [
      [a.gunshipHullGeo, null, null, 0],
      [a.gunshipWingLGeo, null, null, 3],
      [a.gunshipWingRGeo, null, null, 4],
    ],
    { withPartId: true }
  );
  a.gunshipMergedNacelleGeo = mergeStaticGeometry(
    [
      [a.gunshipNacelleGeo, [-3.8, 0.55, -0.2], null, 3],
      [a.gunshipNacelleGeo, [3.8, 0.55, -0.2], null, 4],
    ],
    { withPartId: true }
  );
  a.gunshipRotorSpinGeo = mergeStaticGeometry([[a.gunshipRotorGeo], [a.gunshipBladeGeoA], [a.gunshipBladeGeoB]], {
    withPartId: true,
  });
  a.interceptorMergedBodyGeo = mergeStaticGeometry(
    [
      [a.interceptorCoreGeo, null, null, 0],
      [a.interceptorWingLGeo, null, null, 1],
      [a.interceptorWingRGeo, null, null, 2],
    ],
    { withPartId: true }
  );
  const nozSmall = a.frigateNozzleGeo.clone().scale(0.55, 0.55, 0.55);
  a.interceptorMergedNozzleGeo = mergeStaticGeometry(
    [
      [nozSmall, [-0.36, 0.05, 1.85], null, 0],
      [nozSmall, [0.36, 0.05, 1.85], null, 0],
    ],
    { withPartId: true }
  );
  nozSmall.dispose();

  bakeAssemblyVertexAO([a.xfoilMergedBodyGeo], { radius: 2.2, strength: 1.6 });
  bakeAssemblyVertexAO([a.frigateMergedHullGeo, a.frigateMergedDarkGeo], { radius: 3.4, strength: 1.55 });
  bakeAssemblyVertexAO([a.skimmerMergedBodyGeo], { radius: 2.4, strength: 1.55 });
  bakeAssemblyVertexAO([a.crawlerMergedHullGeo, a.crawlerMergedDarkGeo], { radius: 2.6, strength: 1.6 });
  bakeAssemblyVertexAO([a.gunshipMergedBodyGeo, a.gunshipMergedNacelleGeo], { radius: 3.0, strength: 1.55 });
  bakeAssemblyVertexAO([a.interceptorMergedBodyGeo], { radius: 2.2, strength: 1.55 });
}

export function createXFoilMesh(textures) {
  const a = getEnemyAssets(textures);
  if (!a.xfoilMergedBodyGeo) buildPreMergedEnemyGeos(a);
  const g = new THREE.Group();
  const body = new THREE.Mesh(a.xfoilMergedBodyGeo, a.xfoilBodyMat);
  const energy = new THREE.Mesh(a.xfoilMergedEnergyGeo, a.xfoilEnergyMat);
  const eye = new THREE.Mesh(a.xfoilEyeGeo, a.xfoilEyeMat);
  eye.position.set(0, 0.06, -1.75);
  g.add(body, energy, eye);
  attachEnemyDamageRig(g, [
    [body, a.xfoilBodyMat, 'xfoil-body'],
    [energy, a.xfoilEnergyMat, 'xfoil-energy'],
  ]);
  return freezeStaticMatrices(g);
}

export function createFrigateMesh(textures) {
  const a = getEnemyAssets(textures);
  if (!a.xfoilMergedBodyGeo) buildPreMergedEnemyGeos(a);
  const g = new THREE.Group();
  const hull = new THREE.Mesh(a.frigateMergedHullGeo, a.frigateCrimsonMat);
  const dark = new THREE.Mesh(a.frigateMergedDarkGeo, a.frigateDarkMat);
  const noz = new THREE.Mesh(a.frigateMergedNozzleGeo, a.frigateThrusterMat);
  g.add(hull, dark, noz);
  attachEnemyDamageRig(g, [
    [hull, a.frigateCrimsonMat, 'frigate-hull'],
    [dark, a.frigateDarkMat, 'frigate-dark'],
    [noz, a.frigateThrusterMat, 'frigate-nozzle'],
  ]);
  return freezeStaticMatrices(g);
}

export function createHydroSkimmerMesh(textures) {
  const a = getEnemyAssets(textures);
  if (!a.xfoilMergedBodyGeo) buildPreMergedEnemyGeos(a);
  const g = new THREE.Group();
  const body = new THREE.Mesh(a.skimmerMergedBodyGeo, a.skimmerMat);
  const canopy = new THREE.Mesh(a.skimmerCanopyGeo, a.skimmerCanopyMat);
  canopy.position.set(0, 0.42, -0.2);
  g.add(body, canopy);
  attachEnemyDamageRig(g, [[body, a.skimmerMat, 'skimmer-body']]);
  return freezeStaticMatrices(g);
}

export function createCrawlerMesh(textures) {
  const a = getEnemyAssets(textures);
  if (!a.xfoilMergedBodyGeo) buildPreMergedEnemyGeos(a);
  const g = new THREE.Group();
  const hull = new THREE.Mesh(a.crawlerMergedHullGeo, a.crawlerSandMat);
  const dark = new THREE.Mesh(a.crawlerMergedDarkGeo, a.crawlerDarkMat);
  const visor = new THREE.Mesh(a.crawlerVisorGeo, a.crawlerVisorMat);
  visor.position.set(0, 1.08, -1.04);
  g.add(hull, dark, visor);
  attachEnemyDamageRig(g, [
    [hull, a.crawlerSandMat, 'crawler-sand'],
    [dark, a.crawlerDarkMat, 'crawler-dark'],
  ]);
  return freezeStaticMatrices(g);
}

export function createGunshipMesh(textures) {
  const a = getEnemyAssets(textures);
  if (!a.xfoilMergedBodyGeo) buildPreMergedEnemyGeos(a);
  const g = new THREE.Group();
  const body = new THREE.Mesh(a.gunshipMergedBodyGeo, a.gunshipMat);
  const nac = new THREE.Mesh(a.gunshipMergedNacelleGeo, a.crawlerDarkMat);
  g.add(body, nac);

  const rotorL = new THREE.Mesh(a.gunshipRotorSpinGeo, a.xfoilEnergyMat);
  rotorL.position.set(-3.8, 1.32, -0.2);
  rotorL.rotation.x = -Math.PI / 2;
  const rotorR = new THREE.Mesh(a.gunshipRotorSpinGeo, a.xfoilEnergyMat);
  rotorR.position.set(3.8, 1.32, -0.2);
  rotorR.rotation.x = -Math.PI / 2;
  g.add(rotorL, rotorR);

  const visor = new THREE.Mesh(a.crawlerVisorGeo, a.crawlerVisorMat);
  visor.position.set(0, 0.52, -2.55);
  g.add(visor);
  g.userData.anim = { type: 'gunship', rotorL, rotorR };
  attachEnemyDamageRig(
    g,
    [
      [body, a.gunshipMat, 'gunship-body'],
      [nac, a.crawlerDarkMat, 'crawler-dark'],
    ],
    { 1: rotorL, 2: rotorR }
  );
  return freezeStaticMatrices(g, [rotorL, rotorR]);
}

export function createInterceptorMesh(textures) {
  const a = getEnemyAssets(textures);
  if (!a.xfoilMergedBodyGeo) buildPreMergedEnemyGeos(a);
  const g = new THREE.Group();
  const body = new THREE.Mesh(a.interceptorMergedBodyGeo, a.interceptorMat);
  const noz = new THREE.Mesh(a.interceptorMergedNozzleGeo, a.xfoilEnergyMat);
  const eye = new THREE.Mesh(a.xfoilEyeGeo, a.crawlerVisorMat);
  eye.position.set(0, 0.12, -1.55);
  g.add(body, noz, eye);
  attachEnemyDamageRig(g, [[body, a.interceptorMat, 'interceptor-body']]);
  return freezeStaticMatrices(g);
}
