import * as THREE from 'three';
import { buildLoftedHull, mergeStaticParts, freezeStaticMatrices } from './loft.js';

function perturbRockGeometry(geo, amp = 0.16, freqY = 0.52) {
  const posAttr = geo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vy = posAttr.getY(i);
    const vz = posAttr.getZ(i);
    const crag = 1.0 + Math.sin(vy * freqY + vx * 0.72 + vz * 0.61) * amp;
    posAttr.setXYZ(i, vx * crag, vy, vz * crag);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Stepped Arizona sandstone canyon wall flanking the river corridor.
 */
export function createCanyonCliff(mats, variant = 0) {
  const { canyonCliffMat, canyonMesaMat, riverFoamMat } = mats;
  const g = new THREE.Group();
  const h = 24 + (variant % 3) * 6;
  const w = 11 + (variant % 2) * 3;

  const baseGeo = perturbRockGeometry(new THREE.CylinderGeometry(w * 0.72, w * 1.18, h * 0.48, 8, 3), 0.14, 0.45);
  const midGeo = perturbRockGeometry(new THREE.CylinderGeometry(w * 0.56, w * 0.78, h * 0.36, 7, 3), 0.12, 0.58);
  const mid = new THREE.Mesh(midGeo, canyonCliffMat);
  mid.position.set((variant % 2 === 0 ? 1 : -1) * 1.4, h * 0.62, 0);
  g.add(mid);

  const capGeo = perturbRockGeometry(new THREE.CylinderGeometry(w * 0.42, w * 0.52, h * 0.22, 6, 2), 0.08, 0.7);
  const capX = variant % 2 === 0 ? 1.8 : -1.8;
  g.add(
    mergeStaticParts(
      [
        [baseGeo, [0, h * 0.24, 0]],
        [capGeo, [capX, h * 0.88, 0]],
      ],
      canyonMesaMat
    )
  );

  const collar = new THREE.Mesh(new THREE.RingGeometry(w * 1.05, w * 1.38, 16), riverFoamMat);
  collar.rotation.x = -Math.PI / 2;
  collar.position.y = 0.08;
  g.add(collar);

  g.userData = { type: 'canyoncliff', height: h };
  return freezeStaticMatrices(g);
}

/**
 * Tall desert rock spire / butte rising out of the river (Star Fox canyon style).
 */
export function createDesertButte(mats, tall = true) {
  const { canyonCliffMat, canyonMesaMat, riverFoamMat } = mats;
  const g = new THREE.Group();
  const h = tall ? 23 : 13;
  const w = tall ? 4.2 : 5.4;

  const spireGeo = perturbRockGeometry(new THREE.CylinderGeometry(w * 0.32, w * 1.15, h, 7, 4), 0.18, 0.55);
  const spire = new THREE.Mesh(spireGeo, canyonCliffMat);
  spire.position.y = h * 0.48;
  g.add(spire);

  const ledgeGeo = perturbRockGeometry(new THREE.CylinderGeometry(w * 0.9, w * 1.42, 3.2, 7, 2), 0.15, 0.9);
  const ledge = new THREE.Mesh(ledgeGeo, canyonMesaMat);
  ledge.position.y = 1.4;
  g.add(ledge);

  const collar = new THREE.Mesh(new THREE.RingGeometry(w * 1.25, w * 1.72, 16), riverFoamMat);
  collar.rotation.x = -Math.PI / 2;
  collar.position.y = 0.08;
  g.add(collar);

  g.userData = { type: 'butte', radius: w * 0.95, height: h };
  return freezeStaticMatrices(g);
}

/**
 * Steel & concrete canyon river bridge spanning across the flight corridor.
 */
export function createCanyonBridge(mats) {
  const { canyonBridgeMat, yellowModuleMat, canyonMesaMat, riverFoamMat, hdrStrobeMat } = mats;
  const g = new THREE.Group();
  const pierSpanX = 17.5;
  const deckY = 14.5;

  const deckGeo = buildLoftedHull([
    { z: -3.6, hw: 36.0, topY: deckY + 1.5, chineY: deckY + 0.75, botY: deckY, deckFrac: 0.94, keelFrac: 0.94 },
    { z: 3.6, hw: 36.0, topY: deckY + 1.5, chineY: deckY + 0.75, botY: deckY, deckFrac: 0.94, keelFrac: 0.94 },
  ]);
  g.add(new THREE.Mesh(deckGeo, canyonBridgeMat));

  const pierGeo = new THREE.CylinderGeometry(1.7, 2.4, deckY + 0.8, 8);
  const pylonGeo = new THREE.BoxGeometry(1.4, 5.0, 1.4);
  const beaconGeo = new THREE.OctahedronGeometry(0.46, 0);
  const collarGeo = new THREE.RingGeometry(2.5, 3.9, 14);
  g.add(
    mergeStaticParts(
      [
        [pierGeo, [-pierSpanX, deckY * 0.5, 0]],
        [pierGeo, [pierSpanX, deckY * 0.5, 0]],
      ],
      canyonMesaMat
    )
  );
  g.add(
    mergeStaticParts(
      [
        [pylonGeo, [-pierSpanX, deckY + 3.4, 0]],
        [pylonGeo, [pierSpanX, deckY + 3.4, 0]],
      ],
      yellowModuleMat
    )
  );
  g.add(
    mergeStaticParts(
      [
        [beaconGeo, [-pierSpanX, deckY + 6.2, 0]],
        [beaconGeo, [pierSpanX, deckY + 6.2, 0]],
      ],
      hdrStrobeMat
    )
  );
  g.add(
    mergeStaticParts(
      [
        [collarGeo, [-pierSpanX, 0.08, 0], [-Math.PI / 2, 0, 0]],
        [collarGeo, [pierSpanX, 0.08, 0], [-Math.PI / 2, 0, 0]],
      ],
      riverFoamMat
    )
  );

  g.userData = { type: 'bridge', pierSpanX, deckY, deckHalfZ: 3.6 };
  return freezeStaticMatrices(g);
}

/**
 * Low rocky river sandbar / boulder islet.
 */
export function createRiverBoulder(mats) {
  const { canyonMesaMat, riverFoamMat } = mats;
  const g = new THREE.Group();
  const geo = perturbRockGeometry(new THREE.IcosahedronGeometry(2.6, 1), 0.22, 1.1);
  const rock = new THREE.Mesh(geo, canyonMesaMat);
  rock.scale.set(1.4, 0.65, 1.2);
  rock.position.y = 0.8;
  g.add(rock);

  const collar = new THREE.Mesh(new THREE.RingGeometry(3.1, 4.3, 14), riverFoamMat);
  collar.rotation.x = -Math.PI / 2;
  collar.position.y = 0.08;
  g.add(collar);

  g.userData = { type: 'boulder' };
  return freezeStaticMatrices(g);
}

/**
 * Populates the Level 2 Arizona Red Canyon corridor (hidden initially during Level 1).
 */
export function spawnCanyonScenery(worldPropsGroup, mats) {
  const list = [];
  const pushItem = (mesh, x, z, kind) => {
    mesh.position.set(x, 0, z);
    mesh.visible = false;
    worldPropsGroup.add(mesh);
    list.push({
      mesh,
      prevPos: mesh.position.clone(),
      currPos: mesh.position.clone(),
      kind,
      flybyDone: false,
      inScreen: false,
    });
  };

  for (let i = 0; i < 16; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const cliff = createCanyonCliff(mats, i);
    cliff.scale.setScalar(1.45);
    cliff.rotation.y = (i * 0.7) % (Math.PI * 2);
    pushItem(cliff, side * (42 + ((i * 5) % 12)), -20 - i * 21, 'canyoncliff');
  }

  for (let i = 0; i < 10; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const butte = createDesertButte(mats, i % 3 === 0);
    butte.scale.setScalar(1.38);
    butte.rotation.y = (i * 1.1) % (Math.PI * 2);
    pushItem(butte, side * (22 + ((i * 6) % 11)), -34 - i * 33, 'butte');
  }

  [-110, -255].forEach((bz) => {
    pushItem(createCanyonBridge(mats), 0, bz, 'bridge');
  });

  for (let i = 0; i < 8; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const boulder = createRiverBoulder(mats);
    boulder.scale.setScalar(1.45);
    pushItem(boulder, side * (12 + ((i * 5) % 12)), -46 - i * 40, 'boulder');
  }

  return list;
}
