import * as THREE from 'three';
import { buildLoftedHull } from './loft.js';

export function createOffshoreOilRig(mats) {
  const { reliefArmorMat, yellowModuleMat, foamCollarMat, hdrFlareMat, hdrStrobeMat } = mats;
  const rig = new THREE.Group();
  const legSpanX = 10.5;
  const legSpanZ = 7.5;
  const deckY = 12.2;

  const legGeo = new THREE.CylinderGeometry(0.95, 1.15, deckY + 1.0, 10);
  const caissonGeo = new THREE.CylinderGeometry(1.55, 1.85, 2.2, 10);
  const legOffsets = [
    [-legSpanX, -legSpanZ],
    [legSpanX, -legSpanZ],
    [-legSpanX, legSpanZ],
    [legSpanX, legSpanZ],
  ];
  legOffsets.forEach(([lx, lz]) => {
    const leg = new THREE.Mesh(legGeo, reliefArmorMat);
    leg.position.set(lx, deckY * 0.5 - 0.2, lz);
    rig.add(leg);

    const caisson = new THREE.Mesh(caissonGeo, yellowModuleMat);
    caisson.position.set(lx, 0.8, lz);
    rig.add(caisson);

    const collar = new THREE.Mesh(new THREE.RingGeometry(1.9, 3.0, 16), foamCollarMat);
    collar.rotation.x = -Math.PI / 2;
    collar.position.set(lx, 0.08, lz);
    rig.add(collar);
  });

  const braceGeo = new THREE.CylinderGeometry(0.18, 0.18, 17.2, 6);
  [-legSpanX, legSpanX].forEach((lx) => {
    for (let b = 0; b < 2; b++) {
      const brace = new THREE.Mesh(braceGeo, reliefArmorMat);
      brace.position.set(lx, deckY * 0.5, 0);
      brace.rotation.x = b === 0 ? 0.68 : -0.68;
      rig.add(brace);
    }
  });

  const deckGeo = buildLoftedHull([
    { z: -9.5, hw: 13.0, topY: deckY + 1.5, chineY: deckY + 0.8, botY: deckY, deckFrac: 0.88, keelFrac: 0.88 },
    { z: 9.5, hw: 13.0, topY: deckY + 1.5, chineY: deckY + 0.8, botY: deckY, deckFrac: 0.88, keelFrac: 0.88 },
  ]);
  rig.add(new THREE.Mesh(deckGeo, reliefArmorMat));

  const modA = new THREE.Mesh(
    buildLoftedHull([
      { z: -6.5, hw: 4.5, topY: deckY + 5.2, chineY: deckY + 3.4, botY: deckY + 1.5, deckFrac: 0.82 },
      { z: -1.5, hw: 4.5, topY: deckY + 5.2, chineY: deckY + 3.4, botY: deckY + 1.5, deckFrac: 0.82 },
    ]),
    yellowModuleMat
  );
  modA.position.x = -5.5;
  rig.add(modA);

  for (let t = 0; t < 2; t++) {
    const tank = new THREE.Mesh(new THREE.IcosahedronGeometry(2.1, 2), reliefArmorMat);
    tank.position.set(5.6, deckY + 3.4, -4.5 + t * 5.2);
    rig.add(tank);
  }

  const crane = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.36, 13.5, 6), yellowModuleMat);
  crane.position.set(8.2, deckY + 6.4, 2.0);
  crane.rotation.z = -0.62;
  rig.add(crane);

  const derrick = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 2.2, 16.0, 4), reliefArmorMat);
  derrick.position.set(-1.0, deckY + 9.2, 1.5);
  rig.add(derrick);

  const flareBoom = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 9.0, 6), reliefArmorMat);
  flareBoom.position.set(-6.5, deckY + 11.2, 3.0);
  flareBoom.rotation.z = 0.72;
  rig.add(flareBoom);

  const flareFlame = new THREE.Mesh(new THREE.ConeGeometry(1.15, 3.8, 8), hdrFlareMat);
  flareFlame.position.set(-9.6, deckY + 15.6, 3.0);
  rig.add(flareFlame);

  const strobe = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 0), hdrStrobeMat);
  strobe.position.set(-1.0, deckY + 17.5, 1.5);
  rig.add(strobe);

  const smokeGroup = new THREE.Group();
  smokeGroup.position.set(-9.6, deckY + 17.4, 3.0);
  const smokeMat = new THREE.MeshStandardMaterial({
    color: 0x222830,
    roughness: 0.95,
    metalness: 0.0,
    transparent: true,
    opacity: 0.65,
  });
  const puffs = [];
  for (let i = 0; i < 4; i++) {
    const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(1.1 + i * 0.35, 1), smokeMat);
    puff.position.set(i * 0.7, i * 2.2, 0);
    smokeGroup.add(puff);
    puffs.push(puff);
  }
  rig.add(smokeGroup);

  rig.userData = { type: 'oilrig', flareFlame, strobe, puffs, legSpanX, legSpanZ, deckY };
  return rig;
}

export function createRadarBastion(mats) {
  const { reliefArmorMat, yellowModuleMat, foamCollarMat } = mats;
  const g = new THREE.Group();
  const baseGeo = buildLoftedHull([
    { z: -5.5, hw: 5.5, topY: 8.5, chineY: 4.5, botY: -0.5, deckFrac: 0.75, keelFrac: 0.85 },
    { z: 5.5, hw: 5.5, topY: 8.5, chineY: 4.5, botY: -0.5, deckFrac: 0.75, keelFrac: 0.85 },
  ]);
  g.add(new THREE.Mesh(baseGeo, reliefArmorMat));

  const tower = new THREE.Mesh(
    buildLoftedHull([
      { z: -2.8, hw: 2.6, topY: 16.5, chineY: 12.5, botY: 8.2, deckFrac: 0.7 },
      { z: 2.8, hw: 2.6, topY: 16.5, chineY: 12.5, botY: 8.2, deckFrac: 0.7 },
    ]),
    yellowModuleMat
  );
  g.add(tower);

  const radarDish = new THREE.Group();
  radarDish.position.set(0, 18.2, 0);
  const dish = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 0.8, 1.2, 12), reliefArmorMat);
  dish.rotation.x = 0.8;
  radarDish.add(dish);
  g.add(radarDish);

  const collar = new THREE.Mesh(new THREE.RingGeometry(5.8, 8.2, 20), foamCollarMat);
  collar.rotation.x = -Math.PI / 2;
  collar.position.y = 0.08;
  g.add(collar);

  g.userData = { type: 'bastion', radarDish };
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

  const collar = new THREE.Mesh(new THREE.RingGeometry(w * 1.12, w * 1.55, 16), foamCollarMat);
  collar.rotation.x = -Math.PI / 2;
  collar.position.y = 0.08;
  g.add(collar);

  g.userData = { type: 'seastack', radius: w * 0.85, height: h };
  return g;
}

let gRingShared = null;

export function createGRing(isUpgrade = false) {
  if (!gRingShared) {
    gRingShared = {
      torusGeo: new THREE.TorusGeometry(3.3, 0.32, 10, 24),
      innerGeo: new THREE.TorusGeometry(2.85, 0.08, 8, 24),
      stdMat: new THREE.MeshStandardMaterial({ color: 0xc79238, roughness: 0.28, metalness: 0.85 }),
      upgMat: new THREE.MeshStandardMaterial({ color: 0x3ec8ff, roughness: 0.28, metalness: 0.85 }),
      stdCoreMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 1.9, 0.4) }),
      upgCoreMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.4, 3.4) }),
    };
  }
  const g = new THREE.Group();
  const torus = new THREE.Mesh(gRingShared.torusGeo, isUpgrade ? gRingShared.upgMat : gRingShared.stdMat);
  const inner = new THREE.Mesh(gRingShared.innerGeo, isUpgrade ? gRingShared.upgCoreMat : gRingShared.stdCoreMat);
  g.add(torus, inner);
  g.userData = { isUpgrade };
  return g;
}

export const CORRIDOR_MIN_Z = -310;
export const CORRIDOR_MAX_Z = 45;
export const CORRIDOR_SPAN = CORRIDOR_MAX_Z - CORRIDOR_MIN_Z;

/** Populates the offshore corridor with oil rigs, radar bastions, and sea-stacks. */
export function spawnCorridorScenery(worldPropsGroup, mats) {
  const sceneryList = [];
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
    sceneryList.push({
      mesh: rig,
      prevPos: rig.position.clone(),
      currPos: rig.position.clone(),
      kind: 'oilrig',
      flybyDone: false,
    });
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
    sceneryList.push({
      mesh: b,
      prevPos: b.position.clone(),
      currPos: b.position.clone(),
      kind: 'bastion',
      flybyDone: false,
    });
  });

  for (let i = 0; i < 14; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const st = createSeaStack(mats, i % 3 === 0);
    st.scale.setScalar(1.38);
    st.position.set(side * (32 + ((i * 7) % 24)), 0, -25 - i * 21);
    st.rotation.y = (i * 0.9) % (Math.PI * 2);
    worldPropsGroup.add(st);
    sceneryList.push({
      mesh: st,
      prevPos: st.position.clone(),
      currPos: st.position.clone(),
      kind: 'seastack',
      flybyDone: false,
    });
  }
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
  scene.add(lines);

  return {
    lines,
    mat,
    positions,
    seeds,
    lastScrollZ: 0,
  };
}
