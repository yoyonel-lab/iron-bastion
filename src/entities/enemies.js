import * as THREE from 'three';
import { buildLoftedHull, buildSweptAirfoil } from './loft.js';

let enemyAssetCache = null;

function getEnemyAssets(textures) {
  if (enemyAssetCache) return enemyAssetCache;
  enemyAssetCache = {
    xfoilBodyMat: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.venomMap,
      roughness: 0.34,
      metalness: 0.65,
    }),
    xfoilEnergyMat: new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.45, 2.3, 3.0),
      side: THREE.DoubleSide,
    }),
    xfoilEyeMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(2.8, 0.45, 2.2) }),
    xfoilCoreGeo: buildLoftedHull([
      { z: -2.2, hw: 0.04, topY: 0.04, chineY: 0.0, botY: -0.04 },
      { z: -0.8, hw: 0.42, topY: 0.32, chineY: 0.02, botY: -0.26 },
      { z: 0.9, hw: 0.36, topY: 0.28, chineY: 0.02, botY: -0.22 },
      { z: 2.0, hw: 0.16, topY: 0.14, chineY: 0.0, botY: -0.14 },
    ]),
    xfoilEyeGeo: new THREE.OctahedronGeometry(0.16, 0),
    xfoilSparGeo: buildSweptAirfoil([0.25, 0, -0.35], 0.95, 0.1, [2.75, 0, 0.55], 0.32, 0.05),
    xfoilSegGeos: [0, 1, 2].map((s) => new THREE.PlaneGeometry(0.62, 0.42 - s * 0.08)),

    frigateCrimsonMat: new THREE.MeshStandardMaterial({
      color: 0x9b2434,
      map: textures.armorMap,
      roughness: 0.42,
      metalness: 0.45,
    }),
    frigateDarkMat: new THREE.MeshStandardMaterial({ color: 0x262c38, roughness: 0.38, metalness: 0.7 }),
    frigateThrusterMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 2.2, 3.2) }),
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

    skimmerMat: new THREE.MeshStandardMaterial({
      color: 0x354354,
      map: textures.venomMap,
      roughness: 0.35,
      metalness: 0.65,
    }),
    skimmerWakeMat: new THREE.MeshBasicMaterial({
      color: 0xdff5ff,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    skimmerCanopyMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(2.5, 0.7, 0.3) }),
    skimmerPontGeo: buildLoftedHull([
      { z: -2.4, hw: 0.04, topY: 0.12, chineY: 0.0, botY: -0.15 },
      { z: -0.5, hw: 0.36, topY: 0.38, chineY: 0.06, botY: -0.18 },
      { z: 1.9, hw: 0.3, topY: 0.3, chineY: 0.04, botY: -0.16 },
    ]),
    skimmerWakeGeo: new THREE.PlaneGeometry(0.65, 5.5),
    skimmerBridgeGeo: buildSweptAirfoil([-0.9, 0.22, -0.6], 1.7, 0.22, [0.9, 0.22, -0.6], 1.7, 0.22),
    skimmerCanopyGeo: new THREE.OctahedronGeometry(0.28, 0),
  };
  return enemyAssetCache;
}

export function createXFoilMesh(textures) {
  const a = getEnemyAssets(textures);
  const g = new THREE.Group();
  g.add(new THREE.Mesh(a.xfoilCoreGeo, a.xfoilBodyMat));

  const eye = new THREE.Mesh(a.xfoilEyeGeo, a.xfoilEyeMat);
  eye.position.set(0, 0.06, -1.75);
  g.add(eye);

  const angles = [0.62, -0.62, Math.PI - 0.62, Math.PI + 0.62];
  angles.forEach((ang) => {
    const wing = new THREE.Group();
    wing.rotation.z = ang;
    wing.add(new THREE.Mesh(a.xfoilSparGeo, a.xfoilBodyMat));

    for (let s = 0; s < 3; s++) {
      const seg = new THREE.Mesh(a.xfoilSegGeos[s], a.xfoilEnergyMat);
      seg.rotation.x = Math.PI / 2;
      seg.position.set(0.85 + s * 0.68, 0, 0.48 + s * 0.22);
      wing.add(seg);
    }
    g.add(wing);
  });
  return g;
}

export function createFrigateMesh(textures) {
  const a = getEnemyAssets(textures);
  const g = new THREE.Group();
  g.add(new THREE.Mesh(a.frigateHullGeo, a.frigateCrimsonMat));
  g.add(new THREE.Mesh(a.frigateDorsalGeo, a.frigateDarkMat));
  g.add(new THREE.Mesh(a.frigateVentralGeo, a.frigateDarkMat));

  [-1, 1].forEach((s) => {
    const pod = new THREE.Mesh(a.frigatePodGeo, a.frigateDarkMat);
    pod.position.set(s * 3.8, 0.1, 0);
    const nozzle = new THREE.Mesh(a.frigateNozzleGeo, a.frigateThrusterMat);
    nozzle.position.set(s * 3.8, 0.1, 2.62);
    g.add(pod, nozzle);
  });
  return g;
}

export function createHydroSkimmerMesh(textures) {
  const a = getEnemyAssets(textures);
  const g = new THREE.Group();
  [-1, 1].forEach((s) => {
    const pont = new THREE.Mesh(a.skimmerPontGeo, a.skimmerMat);
    pont.position.x = s * 0.95;
    g.add(pont);

    const wake = new THREE.Mesh(a.skimmerWakeGeo, a.skimmerWakeMat);
    wake.rotation.x = -Math.PI / 2;
    wake.rotation.z = s * 0.22;
    wake.position.set(s * 1.45, -0.36, 3.2);
    g.add(wake);
  });
  g.add(new THREE.Mesh(a.skimmerBridgeGeo, a.skimmerMat));
  const canopy = new THREE.Mesh(a.skimmerCanopyGeo, a.skimmerCanopyMat);
  canopy.position.set(0, 0.42, -0.2);
  g.add(canopy);
  return g;
}
