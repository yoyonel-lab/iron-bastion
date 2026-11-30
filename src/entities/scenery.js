import * as THREE from 'three';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { applyAmbientOcclusion, applyHorizonDissolve } from '../graphics/materials.js';
import { bakeAssemblyVertexAO, bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { createRadialCollarGeometry } from '../graphics/waterShaders.js';
import { buildLoftedHull, mergeStaticParts, freezeStaticMatrices } from './loft.js';
import { createSceneryLodSystem } from './sceneryLod.js';

const sharedSmokeMat = new THREE.MeshStandardMaterial({
  color: 0x222830,
  roughness: 0.95,
  metalness: 0.0,
  transparent: true,
  opacity: 0.65,
});

export function createOffshoreOilRig(mats) {
  const { reliefArmorMat, yellowModuleMat, foamCollarMat, hdrFlareMat, hdrStrobeMat } = mats;
  const rig = new THREE.Group();
  const lod0Root = new THREE.Group();
  const legSpanX = 10.5;
  const legSpanZ = 7.5;
  const deckY = 12.2;

  const legGeo = new THREE.CylinderGeometry(0.95, 1.15, deckY + 1.0, 10);
  const caissonGeo = new THREE.CylinderGeometry(1.55, 1.85, 2.2, 10);
  const collarGeo = createRadialCollarGeometry(1.6, 4.1, 18, 2);
  const armorParts = [];
  const yellowParts = [];
  const collarParts = [];
  const legOffsets = [
    [-legSpanX, -legSpanZ],
    [legSpanX, -legSpanZ],
    [-legSpanX, legSpanZ],
    [legSpanX, legSpanZ],
  ];
  legOffsets.forEach(([lx, lz]) => {
    armorParts.push([legGeo, [lx, deckY * 0.5 - 0.2, lz]]);
    yellowParts.push([caissonGeo, [lx, 0.8, lz]]);
    collarParts.push([collarGeo, [lx, 0.08, lz], [-Math.PI / 2, 0, 0]]);
  });

  const braceGeo = new THREE.CylinderGeometry(0.18, 0.18, 17.2, 6);
  [-legSpanX, legSpanX].forEach((lx) => {
    armorParts.push([braceGeo, [lx, deckY * 0.5, 0], [0.68, 0, 0]]);
    armorParts.push([braceGeo, [lx, deckY * 0.5, 0], [-0.68, 0, 0]]);
  });

  const deckGeo = buildLoftedHull([
    { z: -9.5, hw: 13.0, topY: deckY + 1.5, chineY: deckY + 0.8, botY: deckY, deckFrac: 0.88, keelFrac: 0.88 },
    { z: 9.5, hw: 13.0, topY: deckY + 1.5, chineY: deckY + 0.8, botY: deckY, deckFrac: 0.88, keelFrac: 0.88 },
  ]);
  armorParts.push([deckGeo]);

  const modAGeo = buildLoftedHull([
    { z: -6.5, hw: 4.5, topY: deckY + 5.2, chineY: deckY + 3.4, botY: deckY + 1.5, deckFrac: 0.82 },
    { z: -1.5, hw: 4.5, topY: deckY + 5.2, chineY: deckY + 3.4, botY: deckY + 1.5, deckFrac: 0.82 },
  ]);
  yellowParts.push([modAGeo, [-5.5, 0, 0]]);

  const tankGeo = new THREE.IcosahedronGeometry(2.1, 2);
  armorParts.push([tankGeo, [5.6, deckY + 3.4, -4.5]]);
  armorParts.push([tankGeo, [5.6, deckY + 3.4, 0.7]]);

  const craneGeo = new THREE.CylinderGeometry(0.24, 0.36, 13.5, 6);
  yellowParts.push([craneGeo, [8.2, deckY + 6.4, 2.0], [0, 0, -0.62]]);

  const derrickGeo = new THREE.CylinderGeometry(0.55, 2.2, 16.0, 4);
  armorParts.push([derrickGeo, [-1.0, deckY + 9.2, 1.5]]);

  const flareBoomGeo = new THREE.CylinderGeometry(0.18, 0.24, 9.0, 6);
  armorParts.push([flareBoomGeo, [-6.5, deckY + 11.2, 3.0], [0, 0, 0.72]]);

  lod0Root.add(mergeStaticParts(armorParts, reliefArmorMat));
  lod0Root.add(mergeStaticParts(yellowParts, yellowModuleMat));
  lod0Root.add(mergeStaticParts(collarParts, foamCollarMat));

  const flareFlame = new THREE.Mesh(new THREE.ConeGeometry(1.15, 3.8, 8), hdrFlareMat);
  flareFlame.position.set(-9.6, deckY + 15.6, 3.0);
  lod0Root.add(flareFlame);

  const strobe = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 0), hdrStrobeMat);
  strobe.position.set(-1.0, deckY + 17.5, 1.5);
  lod0Root.add(strobe);

  const smokeGroup = new THREE.Group();
  smokeGroup.position.set(-9.6, deckY + 17.4, 3.0);
  const puffs = [];
  for (let i = 0; i < 4; i++) {
    const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(1.1 + i * 0.35, 1), sharedSmokeMat);
    puff.position.set(i * 0.7, i * 2.2, 0);
    smokeGroup.add(puff);
    puffs.push(puff);
  }
  lod0Root.add(smokeGroup);

  freezeStaticMatrices(lod0Root, [flareFlame, strobe, smokeGroup]);
  lod0Root.matrixAutoUpdate = false;
  lod0Root.updateMatrix();
  rig.add(lod0Root);
  bakeGroupVertexAO(lod0Root, {
    radius: 5.5,
    strength: 1.5,
    hemiWeight: 0.42,
    groundY: 0,
    groundHeight: 3.0,
    groundStrength: 0.44,
    skipMaterials: [sharedSmokeMat],
  });

  rig.userData = { type: 'oilrig', lod0Root, flareFlame, strobe, puffs, legSpanX, legSpanZ, deckY };
  return rig;
}

export function createRadarBastion(mats) {
  const { reliefArmorMat, yellowModuleMat, foamCollarMat } = mats;
  const g = new THREE.Group();
  const lod0Root = new THREE.Group();
  const baseGeo = buildLoftedHull([
    { z: -5.5, hw: 5.5, topY: 8.5, chineY: 4.5, botY: -0.5, deckFrac: 0.75, keelFrac: 0.85 },
    { z: 5.5, hw: 5.5, topY: 8.5, chineY: 4.5, botY: -0.5, deckFrac: 0.75, keelFrac: 0.85 },
  ]);
  lod0Root.add(new THREE.Mesh(baseGeo, reliefArmorMat));

  const tower = new THREE.Mesh(
    buildLoftedHull([
      { z: -2.8, hw: 2.6, topY: 16.5, chineY: 12.5, botY: 8.2, deckFrac: 0.7 },
      { z: 2.8, hw: 2.6, topY: 16.5, chineY: 12.5, botY: 8.2, deckFrac: 0.7 },
    ]),
    yellowModuleMat
  );
  lod0Root.add(tower);

  const radarDish = new THREE.Group();
  radarDish.position.set(0, 18.2, 0);
  const dish = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 0.8, 1.2, 12), reliefArmorMat);
  dish.rotation.x = 0.8;
  dish.matrixAutoUpdate = false;
  dish.updateMatrix();
  radarDish.add(dish);
  lod0Root.add(radarDish);

  const collar = new THREE.Mesh(createRadialCollarGeometry(5.1, 10.6, 22, 2), foamCollarMat);
  collar.rotation.x = -Math.PI / 2;
  collar.position.y = 0.08;
  lod0Root.add(collar);

  freezeStaticMatrices(lod0Root, [radarDish]);
  lod0Root.matrixAutoUpdate = false;
  lod0Root.updateMatrix();
  g.add(lod0Root);
  bakeGroupVertexAO(lod0Root, {
    radius: 4.8,
    strength: 1.45,
    hemiWeight: 0.4,
    groundY: 0,
    groundHeight: 3.0,
    groundStrength: 0.44,
  });

  g.userData = { type: 'bastion', lod0Root, radarDish };
  return g;
}

export function createSeaStack(mats, tall = true) {
  const { reliefRockMat, foamCollarMat } = mats;
  const g = new THREE.Group();
  const h = tall ? 22 : 14;
  const w = tall ? 4.8 : 6.2;
  const stackGeo = new THREE.CylinderGeometry(w * 0.28, w * 1.15, h + 1.0, 7, 4);
  const posAttr = stackGeo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vy = posAttr.getY(i);
    const vz = posAttr.getZ(i);
    const crag = 1.0 + Math.sin(vy * 0.55 + vx * 0.8) * 0.16;
    posAttr.setXYZ(i, vx * crag, vy, vz * crag);
  }
  stackGeo.computeVertexNormals();
  const mesh = new THREE.Mesh(stackGeo, reliefRockMat);
  mesh.position.y = h * 0.48;
  g.add(mesh);

  const collar = new THREE.Mesh(createRadialCollarGeometry(w * 0.92, w * 2.45, 20, 2), foamCollarMat);
  collar.rotation.x = -Math.PI / 2;
  collar.position.y = 0.08;
  g.add(collar);

  g.userData = { type: 'seastack', radius: w * 0.85, height: h };
  freezeStaticMatrices(g);
  bakeGroupVertexAO(g, {
    radius: 4.5,
    strength: 1.35,
    hemiWeight: 0.42,
    groundY: 0,
    groundHeight: 3.6,
    groundStrength: 0.48,
  });
  return g;
}

let gRingShared = null;

export function createGRing(isUpgrade = false) {
  if (!gRingShared) {
    const torusGeo = new THREE.TorusGeometry(3.3, 0.32, 10, 24);
    bakeAssemblyVertexAO([torusGeo], { radius: 1.6, strength: 1.15, hemiWeight: 0.32 });
    gRingShared = {
      torusGeo,
      innerGeo: new THREE.TorusGeometry(2.85, 0.08, 8, 24),
      stdMat: applyHorizonDissolve(
        applyAmbientOcclusion(
          new THREE.MeshStandardMaterial({ color: 0xc79238, roughness: 0.28, metalness: 0.85 })
        )
      ),
      upgMat: applyHorizonDissolve(
        applyAmbientOcclusion(
          new THREE.MeshStandardMaterial({ color: 0x3ec8ff, roughness: 0.28, metalness: 0.85 })
        )
      ),
      stdCoreMat: applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 1.9, 0.4) })),
      upgCoreMat: applyHorizonDissolve(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.4, 3.4) })),
    };
  }
  const g = new THREE.Group();
  const torus = new THREE.Mesh(gRingShared.torusGeo, isUpgrade ? gRingShared.upgMat : gRingShared.stdMat);
  const inner = new THREE.Mesh(gRingShared.innerGeo, isUpgrade ? gRingShared.upgCoreMat : gRingShared.stdCoreMat);
  g.add(torus, inner);
  g.userData = { isUpgrade };
  return freezeStaticMatrices(g);
}

export const CORRIDOR_MIN_Z = CORRIDOR_BOUNDS.minZ;
export const CORRIDOR_MAX_Z = CORRIDOR_BOUNDS.maxZ;
export const CORRIDOR_SPAN = CORRIDOR_BOUNDS.spanZ;

/** Populates the offshore corridor with oil rigs, radar bastions, and instanced sea-stacks. */
export function spawnCorridorScenery(worldPropsGroup, mats) {
  const sceneryList = [];
  const lodSys = createSceneryLodSystem(worldPropsGroup);

  const rigHorizonTpl = createOffshoreOilRig(mats);
  const { lod0Root: rigLodRoot, flareFlame, strobe, puffs } = rigHorizonTpl.userData;
  rigLodRoot.remove(flareFlame, strobe, puffs[0].parent);
  const rigLodBatch = lodSys.registerHeroHorizonGroup(rigHorizonTpl, 4);
  const bastionLodBatch = lodSys.registerHeroHorizonGroup(createRadarBastion(mats), 4);
  const stackTallBatch = lodSys.registerInstancedGroup(createSeaStack(mats, true), 6);
  const stackShortBatch = lodSys.registerInstancedGroup(createSeaStack(mats, false), 10);

  const rigPlacements = [
    { x: 0, z: -72 },
    { x: -16, z: -158 },
    { x: 15, z: -236 },
    { x: 0, z: -302 },
  ];
  rigPlacements.forEach((rp) => {
    const rig = createOffshoreOilRig(mats);
    rig.scale.setScalar(1.32);
    rig.userData.legSpanX *= 1.32;
    rig.userData.legSpanZ *= 1.32;
    rig.userData.deckY *= 1.32;
    rig.position.set(rp.x, 0, rp.z);
    worldPropsGroup.add(rig);
    const item = {
      mesh: rig,
      prevPos: rig.position.clone(),
      currPos: rig.position.clone(),
      kind: 'oilrig',
      flybyDone: false,
    };
    sceneryList.push(item);
    rigLodBatch.slots.push(item);
  });

  [
    { x: -34, z: -48 },
    { x: 35, z: -124 },
    { x: -37, z: -200 },
    { x: 33, z: -274 },
  ].forEach((bp) => {
    const b = createRadarBastion(mats);
    b.scale.setScalar(1.35);
    b.position.set(bp.x, 0, bp.z);
    worldPropsGroup.add(b);
    const item = {
      mesh: b,
      prevPos: b.position.clone(),
      currPos: b.position.clone(),
      kind: 'bastion',
      flybyDone: false,
    };
    sceneryList.push(item);
    bastionLodBatch.slots.push(item);
  });

  for (let i = 0; i < 14; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const tall = i % 3 === 0;
    const h = tall ? 22 : 14;
    const w = tall ? 4.8 : 6.2;
    const proxy = new THREE.Object3D();
    proxy.scale.setScalar(1.38);
    proxy.position.set(side * (32 + ((i * 7) % 24)), 0, -25 - i * 21);
    proxy.rotation.y = (i * 0.9) % (Math.PI * 2);
    proxy.userData = { type: 'seastack', radius: w * 0.85, height: h };
    const item = {
      mesh: proxy,
      prevPos: proxy.position.clone(),
      currPos: proxy.position.clone(),
      kind: 'seastack',
      flybyDone: false,
    };
    sceneryList.push(item);
    (tall ? stackTallBatch : stackShortBatch).slots.push(item);
  }

  sceneryList.instancedMeshes = lodSys.instancedMeshes;
  sceneryList.shadowBatches = lodSys.batches;
  sceneryList.syncInstances = lodSys.sync;
  sceneryList.getLodStats = lodSys.getLodStats;
  return sceneryList;
}

/**
 * Single-draw-call peripheral slipstream air streaks to convey high flight speed
 * without camera jitter.
 */
export function createSpeedLines(scene, count = 68) {
  const positions = new Float32Array(count * 6);
  const seeds = [];
  for (let i = 0; i < count; i++) {
    const angle = (i * 2.39996) % (Math.PI * 2);
    const radX = 11.5 + ((i * 13) % 19);
    const radY = 5.5 + ((i * 7) % 9);
    const x = Math.cos(angle) * radX;
    const y = Math.max(1.4, 8.2 + Math.sin(angle) * radY);
    const z = -((i * 19.3) % 135);
    seeds.push({ x, y, z, len: 2.2 + (i % 5) * 0.65 });
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({
    color: 0xd8f1ff,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false;
  lines.visible = false;
  scene.add(lines);

  return {
    lines,
    mat,
    positions,
    seeds,
    lastScrollZ: 0,
  };
}
