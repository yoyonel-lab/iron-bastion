import * as THREE from 'three';
import { bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { createRadialCollarGeometry } from '../graphics/waterShaders.js';
import { buildLoftedHull, applyMetricBoxUvs, mergeStaticParts, freezeStaticMatrices } from './loft.js';
import { createSceneryLodSystem } from './sceneryLod.js';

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

  const collar = new THREE.Mesh(createRadialCollarGeometry(w * 0.94, w * 1.76, 18, 2), riverFoamMat);
  collar.rotation.x = -Math.PI / 2;
  collar.position.y = 0.08;
  g.add(collar);

  g.userData = { type: 'canyoncliff', height: h };
  freezeStaticMatrices(g);
  bakeGroupVertexAO(g, {
    radius: 6.0,
    strength: 1.45,
    hemiWeight: 0.44,
    groundY: 0,
    groundHeight: 4.2,
    groundStrength: 0.46,
  });
  return g;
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

  const collar = new THREE.Mesh(createRadialCollarGeometry(w * 1.08, w * 2.18, 18, 2), riverFoamMat);
  collar.rotation.x = -Math.PI / 2;
  collar.position.y = 0.08;
  g.add(collar);

  g.userData = { type: 'butte', radius: w * 0.95, height: h };
  freezeStaticMatrices(g);
  bakeGroupVertexAO(g, {
    radius: 5.0,
    strength: 1.4,
    hemiWeight: 0.42,
    groundY: 0,
    groundHeight: 3.6,
    groundStrength: 0.46,
  });
  return g;
}

/**
 * Steel & concrete canyon river bridge spanning across the flight corridor.
 */
export function createCanyonBridge(mats) {
  const { canyonBridgeMat, yellowModuleMat, canyonMesaMat, riverFoamMat, hdrStrobeMat } = mats;
  const g = new THREE.Group();
  const lod0Root = new THREE.Group();
  const pierSpanX = 17.5;
  const deckY = 14.5;

  const spanStations = [-36, -24, -19.5, -17.5, -15.5, -8, 0, 8, 15.5, 17.5, 19.5, 24, 36];
  const deckGeo = buildLoftedHull(
    spanStations.map((sx) => ({
      z: sx,
      hw: 3.6,
      topY: deckY + 1.5,
      chineY: deckY + 0.75,
      botY: deckY,
      deckFrac: 0.94,
      keelFrac: 0.94,
    }))
  );
  deckGeo.rotateY(Math.PI / 2);
  applyMetricBoxUvs(deckGeo, 9.6, 0.04);
  lod0Root.add(new THREE.Mesh(deckGeo, canyonBridgeMat));

  const pierGeo = new THREE.CylinderGeometry(1.7, 2.4, deckY + 0.8, 8);
  const pylonGeo = new THREE.BoxGeometry(1.4, 5.0, 1.4);
  const beaconGeo = new THREE.OctahedronGeometry(0.46, 0);
  const collarGeo = createRadialCollarGeometry(2.1, 5.2, 16, 2);
  lod0Root.add(
    mergeStaticParts(
      [
        [pierGeo, [-pierSpanX, deckY * 0.5, 0]],
        [pierGeo, [pierSpanX, deckY * 0.5, 0]],
      ],
      canyonMesaMat
    )
  );
  lod0Root.add(
    mergeStaticParts(
      [
        [pylonGeo, [-pierSpanX, deckY + 3.4, 0]],
        [pylonGeo, [pierSpanX, deckY + 3.4, 0]],
      ],
      yellowModuleMat
    )
  );
  lod0Root.add(
    mergeStaticParts(
      [
        [beaconGeo, [-pierSpanX, deckY + 6.2, 0]],
        [beaconGeo, [pierSpanX, deckY + 6.2, 0]],
      ],
      hdrStrobeMat
    )
  );
  lod0Root.add(
    mergeStaticParts(
      [
        [collarGeo, [-pierSpanX, 0.08, 0], [-Math.PI / 2, 0, 0]],
        [collarGeo, [pierSpanX, 0.08, 0], [-Math.PI / 2, 0, 0]],
      ],
      riverFoamMat
    )
  );

  freezeStaticMatrices(lod0Root);
  lod0Root.matrixAutoUpdate = false;
  lod0Root.updateMatrix();
  g.add(lod0Root);
  bakeGroupVertexAO(lod0Root, {
    radius: 6.5,
    strength: 1.5,
    hemiWeight: 0.44,
    groundY: 0,
    groundHeight: 3.5,
    groundStrength: 0.46,
    maxOccluders: 96,
  });

  g.userData = { type: 'bridge', lod0Root, pierSpanX, deckY, deckHalfZ: 3.6 };
  return g;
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

  const collar = new THREE.Mesh(createRadialCollarGeometry(2.6, 5.8, 18, 2), riverFoamMat);
  collar.rotation.x = -Math.PI / 2;
  collar.position.y = 0.08;
  g.add(collar);

  g.userData = { type: 'boulder' };
  freezeStaticMatrices(g);
  bakeGroupVertexAO(g, {
    radius: 3.5,
    strength: 1.35,
    hemiWeight: 0.4,
    groundY: 0,
    groundHeight: 2.2,
    groundStrength: 0.45,
  });
  return g;
}

/**
 * Populates the Level 2 Arizona Red Canyon corridor with instanced textured cliffs,
 * buttes, boulders, and hero bridges (hidden initially during Level 1).
 */
export function spawnCanyonScenery(worldPropsGroup, mats) {
  const list = [];
  const lodSys = createSceneryLodSystem(worldPropsGroup);

  const cliffBatches = [0, 1, 2].map((v) => lodSys.registerInstancedGroup(createCanyonCliff(mats, v), 6));
  const butteTallBatch = lodSys.registerInstancedGroup(createDesertButte(mats, true), 4);
  const butteShortBatch = lodSys.registerInstancedGroup(createDesertButte(mats, false), 7);
  const boulderBatch = lodSys.registerInstancedGroup(createRiverBoulder(mats), 8);
  const bridgeLodBatch = lodSys.registerHeroHorizonGroup(createCanyonBridge(mats), 2);

  const pushInstanced = (batch, x, z, kind, scale, rotY, userData) => {
    const proxy = new THREE.Object3D();
    proxy.position.set(x, 0, z);
    proxy.scale.setScalar(scale);
    proxy.rotation.y = rotY;
    proxy.visible = false;
    proxy.userData = userData;
    const item = {
      mesh: proxy,
      prevPos: proxy.position.clone(),
      currPos: proxy.position.clone(),
      kind,
      flybyDone: false,
      inScreen: false,
    };
    list.push(item);
    batch.slots.push(item);
  };

  for (let i = 0; i < 16; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const v = i % 3;
    pushInstanced(
      cliffBatches[v],
      side * (42 + ((i * 5) % 12)),
      -20 - i * 21,
      'canyoncliff',
      1.45,
      (i * 0.7) % (Math.PI * 2),
      { type: 'canyoncliff', height: 24 + v * 6 }
    );
  }

  for (let i = 0; i < 10; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const tall = i % 3 === 0;
    const w = tall ? 4.2 : 5.4;
    pushInstanced(
      tall ? butteTallBatch : butteShortBatch,
      side * (22 + ((i * 6) % 11)),
      -34 - i * 33,
      'butte',
      1.38,
      (i * 1.1) % (Math.PI * 2),
      { type: 'butte', radius: w * 0.95, height: tall ? 23 : 13 }
    );
  }

  [-110, -255].forEach((bz) => {
    const mesh = createCanyonBridge(mats);
    mesh.position.set(0, 0, bz);
    mesh.visible = false;
    worldPropsGroup.add(mesh);
    const item = {
      mesh,
      prevPos: mesh.position.clone(),
      currPos: mesh.position.clone(),
      kind: 'bridge',
      flybyDone: false,
      inScreen: false,
    };
    list.push(item);
    bridgeLodBatch.slots.push(item);
  });

  for (let i = 0; i < 8; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    pushInstanced(boulderBatch, side * (12 + ((i * 5) % 12)), -46 - i * 40, 'boulder', 1.45, 0, {
      type: 'boulder',
    });
  }

  list.instancedMeshes = lodSys.instancedMeshes;
  list.shadowBatches = lodSys.batches;
  list.syncInstances = lodSys.sync;
  list.getLodStats = lodSys.getLodStats;
  return list;
}
