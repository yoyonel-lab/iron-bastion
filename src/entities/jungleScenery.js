import * as THREE from 'three';
import { bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { createRadialCollarGeometry } from '../graphics/waterShaders.js';
import { buildLoftedHull, buildSweptAirfoil, mergeStaticParts, freezeStaticMatrices } from './loft.js';
import { createSceneryLodSystem } from './sceneryLod.js';

function perturbCanopyGeometry(geo, amp = 0.22, freq = 0.85) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const lobe = 1.0 + Math.sin(x * freq + y * 1.15) * Math.cos(z * freq - y * 0.9) * amp;
    pos.setXYZ(i, x * lobe, y * (0.92 + lobe * 0.08), z * lobe);
  }
  geo.computeVertexNormals();
  return geo;
}

function appendPalmCrownParts(parts, origin, frondGeo, count = 7, scale = 1.0) {
  const [ox, oy, oz] = origin;
  const m = new THREE.Matrix4();
  const mS = new THREE.Matrix4().makeScale(scale, scale, scale);
  const mT = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    const yaw = (i / count) * Math.PI * 2 + 0.2;
    m.makeRotationY(yaw);
    mT.makeTranslation(ox, oy, oz);
    parts.push([frondGeo, new THREE.Matrix4().multiplyMatrices(mT, m).multiply(mS)]);
  }
}

function buildTropicalFrondGeo() {
  const bladeA = buildSweptAirfoil([0, 0, 0], 0.9, 0.06, [3.2, 0.65, 0], 1.15, 0.05);
  const bladeB = buildSweptAirfoil([3.1, 0.62, 0], 1.15, 0.05, [5.9, -1.15, 0], 0.22, 0.03);
  const gA = bladeA;
  const gB = bladeB;
  const posA = gA.attributes.position.array;
  const posB = gB.attributes.position.array;
  const pos = new Float32Array(posA.length + posB.length);
  pos.set(posA, 0);
  pos.set(posB, posA.length);
  const uvA = gA.attributes.uv.array;
  const uvB = gB.attributes.uv.array;
  const uv = new Float32Array(uvA.length + uvB.length);
  uv.set(uvA, 0);
  uv.set(uvB, uvA.length);
  const nA = gA.attributes.position.count;
  const idx = [...gA.index.array, ...Array.from(gB.index.array, (v) => v + nA)];
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  merged.setIndex(idx);
  merged.computeVertexNormals();
  return merged;
}

function createWaterfallMaterial() {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying float vHorizonDist;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vHorizonDist = length(mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      varying float vHorizonDist;
      void main() {
        float horizonFade = 1.0 - smoothstep(240.0, 306.0, vHorizonDist);
        if (horizonFade <= 0.002) discard;
        float flow = vUv.y + uTime * 1.35;
        float streakA = sin(vUv.x * 58.0 + sin(flow * 4.5) * 1.4) * 0.5 + 0.5;
        float streakB = sin(vUv.x * 116.0 - flow * 8.0) * 0.5 + 0.5;
        float foam = smoothstep(0.28, 0.92, streakA * 0.62 + streakB * 0.38);
        float lipFoam = smoothstep(0.78, 1.0, vUv.y) * 0.55;
        float plungeMist = (1.0 - smoothstep(0.0, 0.26, vUv.y)) * 0.62;
        float edgeFade = smoothstep(0.0, 0.08, vUv.x) * (1.0 - smoothstep(0.92, 1.0, vUv.x));

        vec3 siltGold = vec3(0.76, 0.72, 0.58);
        vec3 deepAqua = vec3(0.32, 0.64, 0.74);
        vec3 brightFoam = vec3(0.96, 0.99, 1.0);
        vec3 baseCol = mix(deepAqua, siltGold, 0.38);
        vec3 col = mix(baseCol, brightFoam, clamp(foam * 0.76 + lipFoam + plungeMist, 0.0, 1.0));
        float alpha = clamp((0.68 + foam * 0.28 + lipFoam + plungeMist) * edgeFade, 0.0, 0.96) * horizonFade;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  mat.customProgramCacheKey = () => 's3-waterfall-chute-v1';
  return mat;
}

function buildWaterfallChuteGeo(width = 36, height = 14.2, forwardDrop = 22.0, segX = 12, segY = 10) {
  const pos = [];
  const uvs = [];
  const indices = [];
  for (let iy = 0; iy <= segY; iy++) {
    const v = iy / segY;
    const t = 1.0 - v;
    const y = height * (1.0 - t * t) - 0.3;
    const z = -forwardDrop * t;
    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX;
      const x = (u - 0.5) * width;
      const ripple = Math.sin(u * Math.PI * 5.0) * 0.45 * t;
      pos.push(x, y, z + ripple);
      uvs.push(u, v);
    }
  }
  const stride = segX + 1;
  for (let iy = 0; iy < segY; iy++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Dense tropical Amazonian rainforest riverbank with reeds, Kapok umbrella canopies,
 * arched fan palms, broad bushes, heliconia flowers, and optional rolling outer terrain hill.
 */
export function createJungleBank(mats, variant = 0, outerTerrain = false) {
  const {
    jungleCanopyDeepMat,
    jungleCanopyMidMat,
    jungleCanopySunMat,
    jungleTrunkMat,
    tropicalFlowerMat,
    jungleEarthMat,
    jungleGrassMat,
  } = mats;
  const g = new THREE.Group();
  const sideBias = variant % 2 === 0 ? 1 : -1;
  const hScale = 1.0 + (variant % 3) * 0.2;

  const frondGeo = buildTropicalFrondGeo();
  const palmTrunkGeo = new THREE.CylinderGeometry(0.24, 0.48, 12.5 * hScale, 6);
  const kapokTrunkGeo = new THREE.CylinderGeometry(0.68, 1.45, 17.5 * hScale, 7);
  const rootGeo = new THREE.CylinderGeometry(0.22, 0.4, 5.2, 5);
  const umbrellaGeo = perturbCanopyGeometry(new THREE.IcosahedronGeometry(6.8, 1), 0.22, 0.72);
  umbrellaGeo.scale(1.55, 0.38, 1.45);
  const bushGeo = perturbCanopyGeometry(new THREE.IcosahedronGeometry(5.2, 1), 0.25, 0.85);
  bushGeo.scale(1.3, 0.56, 1.35);
  const flowerGeo = new THREE.ConeGeometry(0.45, 1.35, 5);

  if (outerTerrain && jungleEarthMat && jungleGrassMat) {
    const hillGeo = perturbCanopyGeometry(new THREE.IcosahedronGeometry(9.5, 1), 0.18, 0.5);
    hillGeo.scale(2.4, 0.32, 2.1);
    g.add(mergeStaticParts([[hillGeo, [sideBias * 2.0, -0.4, 0]]], jungleEarthMat));
    g.add(mergeStaticParts([[hillGeo, [sideBias * 1.5, 0.15, -1.2]]], jungleGrassMat));
  } else if (jungleGrassMat) {
    const grassParts = [];
    appendPalmCrownParts(grassParts, [-sideBias * 5.2, 0.8, 2.2], frondGeo, 6, 0.48);
    appendPalmCrownParts(grassParts, [-sideBias * 4.8, 0.8, -3.2], frondGeo, 6, 0.44);
    g.add(mergeStaticParts(grassParts, jungleGrassMat));
  }

  g.add(
    mergeStaticParts(
      [
        [kapokTrunkGeo, [sideBias * 2.2, 8.5 * hScale, -1.5]],
        [palmTrunkGeo, [-sideBias * 4.2, 5.8 * hScale, 2.2], [0.12, 0, -0.18 * sideBias]],
        [palmTrunkGeo, [-sideBias * 2.5, 5.2 * hScale, -4.8], [-0.1, 0, -0.14 * sideBias]],
        [rootGeo, [-sideBias * 4.5, 1.8, -2.5], [0.2, 0, 0.38 * sideBias]],
        [rootGeo, [-sideBias * 4.9, 1.6, 2.8], [-0.18, 0, 0.34 * sideBias]],
      ],
      jungleTrunkMat
    )
  );

  const deepParts = [
    [bushGeo, [0, 2.0, 0]],
    [bushGeo, [-sideBias * 3.0, 1.7, -4.5]],
    [bushGeo, [sideBias * 2.8, 2.1, 4.5]],
    [umbrellaGeo, [sideBias * 2.0, 11.2 * hScale, -1.5]],
  ];
  appendPalmCrownParts(deepParts, [-sideBias * 5.2, 11.4 * hScale, 2.8], frondGeo, 7, 0.92);
  g.add(mergeStaticParts(deepParts, jungleCanopyDeepMat));

  const midParts = [
    [umbrellaGeo, [sideBias * 2.2, 15.6 * hScale, -1.6]],
    [bushGeo, [-sideBias * 3.2, 3.6, 1.2]],
  ];
  appendPalmCrownParts(midParts, [-sideBias * 3.3, 10.2 * hScale, -5.2], frondGeo, 7, 0.86);
  appendPalmCrownParts(midParts, [-sideBias * 6.0, 2.2, -1.5], frondGeo, 6, 0.58);
  g.add(mergeStaticParts(midParts, jungleCanopyMidMat));

  const sunParts = [[umbrellaGeo, [sideBias * 2.2, 17.5 * hScale, -1.6]]];
  appendPalmCrownParts(sunParts, [-sideBias * 5.2, 11.8 * hScale, 2.8], frondGeo, 5, 0.72);
  appendPalmCrownParts(sunParts, [-sideBias * 5.6, 2.5, 3.8], frondGeo, 5, 0.52);
  g.add(mergeStaticParts(sunParts, jungleCanopySunMat));

  if (tropicalFlowerMat) {
    g.add(
      mergeStaticParts(
        [
          [flowerGeo, [-sideBias * 5.8, 2.6, -1.2], [0.2, 0, 0.15]],
          [flowerGeo, [-sideBias * 5.4, 2.5, 3.9], [-0.15, 0, -0.2]],
        ],
        tropicalFlowerMat
      )
    );
  }

  g.userData = { type: 'junglebank', height: 19 * hScale };
  freezeStaticMatrices(g);
  bakeGroupVertexAO(g, {
    radius: 6.5,
    strength: 1.5,
    hemiWeight: 0.48,
    groundY: 0,
    groundHeight: 3.4,
    groundStrength: 0.45,
  });
  return g;
}

/**
 * Petit-Saut style pale flooded dead tree snags standing out of calm river water.
 */
export function createFloodedSnags(mats, variant = 0) {
  const { jungleSnagMat, jungleWaterFoamMat } = mats;
  const g = new THREE.Group();
  const h = 11 + (variant % 3) * 3.5;

  const mainTrunk = new THREE.CylinderGeometry(0.18, 0.56, h, 6);
  const sideTrunk = new THREE.CylinderGeometry(0.12, 0.36, h * 0.74, 6);
  const branchGeo = new THREE.CylinderGeometry(0.08, 0.16, 4.2, 5);
  const collarGeo = createRadialCollarGeometry(0.55, 1.95, 14, 2);

  g.add(
    mergeStaticParts(
      [
        [mainTrunk, [0, h * 0.48, 0], [0.05, 0, -0.06]],
        [sideTrunk, [2.1, h * 0.36, -1.4], [-0.08, 0, 0.09]],
        [branchGeo, [0.9, h * 0.72, 0.2], [0.2, 0, -0.68]],
        [branchGeo, [-0.8, h * 0.6, -0.3], [-0.15, 0, 0.72]],
      ],
      jungleSnagMat
    )
  );
  g.add(
    mergeStaticParts(
      [
        [collarGeo, [0, 0.08, 0], [-Math.PI / 2, 0, 0]],
        [collarGeo, [2.1, 0.08, -1.4], [-Math.PI / 2, 0, 0]],
      ],
      jungleWaterFoamMat
    )
  );

  g.userData = { type: 'snag', height: h };
  freezeStaticMatrices(g);
  bakeGroupVertexAO(g, {
    radius: 3.5,
    strength: 1.35,
    hemiWeight: 0.4,
    groundY: 0,
    groundHeight: 2.8,
    groundStrength: 0.45,
  });
  return g;
}

/**
 * Emerald tropical palm & rainforest islet on the Amazonian river.
 */
export function createJungleIslet(mats, variant = 0) {
  const {
    jungleCanopyDeepMat,
    jungleCanopyMidMat,
    jungleCanopySunMat,
    jungleTrunkMat,
    jungleWaterFoamMat,
    jungleEarthMat,
    jungleGrassMat,
  } = mats;
  const g = new THREE.Group();

  const frondGeo = buildTropicalFrondGeo();
  const earthGeo = perturbCanopyGeometry(new THREE.CylinderGeometry(4.4, 6.0, 1.35, 9, 2), 0.16, 0.8);
  const grassGeo = perturbCanopyGeometry(new THREE.CylinderGeometry(4.0, 4.9, 0.85, 9, 1), 0.18, 0.9);
  const bushGeo = perturbCanopyGeometry(new THREE.IcosahedronGeometry(2.6, 1), 0.24, 0.95);
  bushGeo.scale(1.25, 0.62, 1.25);
  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.46, 9.6 + (variant % 2) * 2.5, 6);

  if (jungleEarthMat) g.add(mergeStaticParts([[earthGeo, [0, 0.48, 0]]], jungleEarthMat));
  g.add(mergeStaticParts([[trunkGeo, [0.3, 4.8, -0.2], [0.06, 0, -0.1]]], jungleTrunkMat));

  const grassMat = jungleGrassMat || jungleCanopyMidMat;
  const turfParts = [[grassGeo, [0, 1.15, 0]]];
  appendPalmCrownParts(turfParts, [0.1, 1.1, 0.2], frondGeo, 6, 0.45);
  g.add(mergeStaticParts(turfParts, grassMat));

  const deepParts = [
    [bushGeo, [-1.5, 1.9, 0.8]],
    [bushGeo, [1.6, 1.8, -0.9]],
  ];
  appendPalmCrownParts(deepParts, [0.8, 9.5, -0.2], frondGeo, 7, 0.78);
  g.add(mergeStaticParts(deepParts, jungleCanopyDeepMat));

  const midParts = [[bushGeo, [0, 2.5, 0]]];
  appendPalmCrownParts(midParts, [0.8, 9.9, -0.2], frondGeo, 6, 0.72);
  g.add(mergeStaticParts(midParts, jungleCanopyMidMat));

  const sunParts = [];
  appendPalmCrownParts(sunParts, [0.8, 10.2, -0.2], frondGeo, 5, 0.62);
  g.add(mergeStaticParts(sunParts, jungleCanopySunMat));

  const collar = new THREE.Mesh(createRadialCollarGeometry(4.8, 8.8, 18, 2), jungleWaterFoamMat);
  collar.rotation.x = -Math.PI / 2;
  collar.position.y = 0.08;
  g.add(collar);

  g.userData = { type: 'islet', height: 11.2 };
  freezeStaticMatrices(g);
  bakeGroupVertexAO(g, {
    radius: 4.8,
    strength: 1.45,
    hemiWeight: 0.45,
    groundY: 0,
    groundHeight: 2.4,
    groundStrength: 0.44,
  });
  return g;
}

function addCarbetRoofAndLantern(g, mats, variant) {
  const { thatchRoofMat, jungleCanopySunMat, woodPlankMat, cabinDarkMat, cabinLanternMat, jungleTrunkMat } = mats;
  const roofMat = thatchRoofMat || jungleCanopySunMat;
  const plankMat = woodPlankMat || jungleTrunkMat;

  const slopeGeo = new THREE.BoxGeometry(3.8, 0.22, 6.6);
  const porchAwningGeo = new THREE.BoxGeometry(2.6, 0.18, 5.2);
  const ridgeGeo = new THREE.CylinderGeometry(0.14, 0.14, 6.8, 6);
  g.add(
    mergeStaticParts(
      [
        [slopeGeo, [-2.0, 4.95, 0], [0, 0, 0.56]],
        [slopeGeo, [0.85, 4.95, 0], [0, 0, -0.56]],
        [porchAwningGeo, [2.7, 3.85, 0], [0, 0, -0.34]],
        [ridgeGeo, [-0.58, 5.85, 0], [Math.PI / 2, 0, 0]],
      ],
      roofMat
    )
  );

  const doorGeo = new THREE.BoxGeometry(0.18, 1.85, 1.2);
  const winGeo = new THREE.BoxGeometry(0.18, 0.95, 1.0);
  if (cabinDarkMat) {
    g.add(
      mergeStaticParts(
        [
          [doorGeo, [1.18, 3.05, 0.85]],
          [winGeo, [1.18, 3.4, -1.05]],
          [winGeo, [-0.6, 3.35, 2.25], [0, Math.PI / 2, 0]],
        ],
        cabinDarkMat
      )
    );
  }
  if (cabinLanternMat) {
    const lanternGeo = new THREE.BoxGeometry(0.32, 0.42, 0.32);
    g.add(mergeStaticParts([[lanternGeo, [2.0, 3.55, variant % 2 === 0 ? -0.2 : 0.3]]], cabinLanternMat));
  }
  const crateGeo = new THREE.BoxGeometry(0.85, 0.72, 0.85);
  g.add(mergeStaticParts([[crateGeo, [3.2, 2.05, -1.2]]], plankMat));
}

/**
 * Guiana/Amazonia wooden stilt hut (carbet / payote) with thatched roof and waterfront timber dock.
 */
export function createRiversideCarbet(mats, variant = 0) {
  const { jungleTrunkMat, woodPlankMat, jungleEarthMat, jungleGrassMat, jungleCanopyMidMat, jungleWaterFoamMat } =
    mats;
  const g = new THREE.Group();
  const plankMat = woodPlankMat || jungleTrunkMat;

  if (jungleEarthMat) {
    const moundGeo = perturbCanopyGeometry(new THREE.CylinderGeometry(4.6, 6.2, 1.4, 8, 1), 0.15, 0.7);
    g.add(mergeStaticParts([[moundGeo, [-1.4, 0.55, 0]]], jungleEarthMat));
  }
  const grassGeo = perturbCanopyGeometry(new THREE.CylinderGeometry(4.2, 5.2, 0.7, 8, 1), 0.16, 0.8);
  const bushParts = [[grassGeo, [-1.4, 1.15, 0]]];
  appendPalmCrownParts(bushParts, [-3.4, 1.3, 2.4], buildTropicalFrondGeo(), 5, 0.42);
  g.add(mergeStaticParts(bushParts, jungleGrassMat || jungleCanopyMidMat));

  const postGeo = new THREE.CylinderGeometry(0.16, 0.22, 3.4, 6);
  const cornerPostGeo = new THREE.CylinderGeometry(0.13, 0.16, 3.2, 6);
  g.add(
    mergeStaticParts(
      [
        [postGeo, [-2.4, 1.1, -2.2]],
        [postGeo, [-2.4, 1.1, 2.2]],
        [postGeo, [1.3, 1.1, -2.2]],
        [postGeo, [1.3, 1.1, 2.2]],
        [postGeo, [4.6, 0.9, -1.6]],
        [postGeo, [4.6, 0.9, 1.6]],
        [cornerPostGeo, [-2.4, 3.6, -2.2]],
        [cornerPostGeo, [-2.4, 3.6, 2.2]],
        [cornerPostGeo, [1.3, 3.6, -2.2]],
        [cornerPostGeo, [1.3, 3.6, 2.2]],
        [cornerPostGeo, [3.1, 3.0, -1.6]],
        [cornerPostGeo, [3.1, 3.0, 1.6]],
      ],
      jungleTrunkMat
    )
  );

  const deckGeo = new THREE.BoxGeometry(5.0, 0.3, 5.8);
  const jettyGeo = new THREE.BoxGeometry(4.0, 0.24, 3.8);
  const cabinWallGeo = new THREE.BoxGeometry(3.6, 2.35, 4.4);
  const railGeo = new THREE.BoxGeometry(0.14, 0.14, 5.2);
  const jettyRailGeo = new THREE.BoxGeometry(3.8, 0.14, 0.14);
  g.add(
    mergeStaticParts(
      [
        [deckGeo, [-0.5, 2.05, 0]],
        [jettyGeo, [3.3, 1.72, 0]],
        [cabinWallGeo, [-0.7, 3.3, 0]],
        [railGeo, [1.8, 2.95, 0]],
        [jettyRailGeo, [3.2, 2.45, -1.75]],
        [jettyRailGeo, [3.2, 2.45, 1.75]],
      ],
      plankMat
    )
  );

  addCarbetRoofAndLantern(g, mats, variant);

  const ringGeo = createRadialCollarGeometry(0.24, 0.95, 12, 2);
  g.add(
    mergeStaticParts(
      [
        [ringGeo, [4.6, 0.08, -1.6], [-Math.PI / 2, 0, 0]],
        [ringGeo, [4.6, 0.08, 1.6], [-Math.PI / 2, 0, 0]],
      ],
      jungleWaterFoamMat
    )
  );

  g.userData = { type: 'carbet', height: 6.0 };
  freezeStaticMatrices(g);
  bakeGroupVertexAO(g, {
    radius: 4.0,
    strength: 1.5,
    hemiWeight: 0.42,
    groundY: 0,
    groundHeight: 2.2,
    groundStrength: 0.44,
  });
  return g;
}

/**
 * Makeshift Amazonian river watercraft (lashed wooden log raft or dugout pirogue).
 */
export function createRiverRaft(mats, variant = 0) {
  const { woodPlankMat, jungleTrunkMat, thatchRoofMat, cabinDarkMat, jungleWaterFoamMat } = mats;
  const g = new THREE.Group();
  const plankMat = woodPlankMat || jungleTrunkMat;
  const roofMat = thatchRoofMat || plankMat;
  const isPirogue = variant % 2 === 1;

  if (isPirogue) {
    const hullGeo = buildLoftedHull([
      { z: -4.2, hw: 0.16, topY: 0.72, chineY: 0.35, botY: 0.05, deckFrac: 0.4, keelFrac: 0.4 },
      { z: -1.8, hw: 0.88, topY: 0.62, chineY: 0.25, botY: -0.05, deckFrac: 0.72, keelFrac: 0.55 },
      { z: 1.8, hw: 0.88, topY: 0.62, chineY: 0.25, botY: -0.05, deckFrac: 0.72, keelFrac: 0.55 },
      { z: 4.2, hw: 0.14, topY: 0.78, chineY: 0.38, botY: 0.05, deckFrac: 0.35, keelFrac: 0.35 },
    ]);
    g.add(mergeStaticParts([[hullGeo, [0, 0.12, 0]]], plankMat));
    if (cabinDarkMat) {
      const wellGeo = new THREE.BoxGeometry(1.15, 0.18, 4.4);
      g.add(mergeStaticParts([[wellGeo, [0, 0.68, 0]]], cabinDarkMat));
    }
    const cargoGeo = new THREE.BoxGeometry(0.9, 0.55, 1.2);
    const poleGeo = new THREE.CylinderGeometry(0.06, 0.07, 4.2, 5);
    g.add(mergeStaticParts([[cargoGeo, [0, 0.92, 0.4]]], roofMat));
    g.add(mergeStaticParts([[poleGeo, [0.4, 1.5, -0.8], [0.22, 0, -0.32]]], jungleTrunkMat));
  } else {
    const logGeo = new THREE.CylinderGeometry(0.24, 0.27, 7.4, 6);
    const battenGeo = new THREE.BoxGeometry(3.8, 0.16, 0.32);
    const logParts = [];
    for (let i = -3; i <= 3; i++) {
      logParts.push([logGeo, [i * 0.52, 0.22, (i % 2) * 0.22], [Math.PI / 2, 0, 0]]);
    }
    g.add(mergeStaticParts(logParts, jungleTrunkMat));

    const poleGeo = new THREE.CylinderGeometry(0.07, 0.08, 2.3, 5);
    g.add(
      mergeStaticParts(
        [
          [battenGeo, [0, 0.46, -2.2]],
          [battenGeo, [0, 0.46, 0]],
          [battenGeo, [0, 0.46, 2.2]],
          [poleGeo, [-1.2, 1.5, -1.2]],
          [poleGeo, [1.2, 1.5, -1.2]],
          [poleGeo, [-1.2, 1.35, 1.1]],
          [poleGeo, [1.2, 1.35, 1.1]],
        ],
        plankMat
      )
    );
    const canopyGeo = new THREE.BoxGeometry(2.7, 0.12, 2.7);
    const crateGeo = new THREE.BoxGeometry(1.0, 0.72, 1.0);
    g.add(
      mergeStaticParts(
        [
          [canopyGeo, [0, 2.55, -0.05], [0.08, 0, 0]],
          [crateGeo, [-0.55, 0.88, 1.0]],
        ],
        roofMat
      )
    );
  }

  const wakeGeo = createRadialCollarGeometry(1.3, 3.1, 16, 2);
  const wake = new THREE.Mesh(wakeGeo, jungleWaterFoamMat);
  wake.rotation.x = -Math.PI / 2;
  wake.scale.set(1.0, 2.2, 1);
  wake.position.y = 0.06;
  g.add(wake);

  g.userData = { type: 'raft', isPirogue, height: isPirogue ? 2.8 : 2.7 };
  freezeStaticMatrices(g);
  bakeGroupVertexAO(g, {
    radius: 3.0,
    strength: 1.45,
    hemiWeight: 0.38,
    groundY: 0,
    groundHeight: 1.2,
    groundStrength: 0.4,
  });
  return g;
}

/**
 * Overgrown Guiana stone temple / mossy tepui arch crowned with palms and hanging lianas.
 */
export function createJungleArch(mats) {
  const {
    jungleMossRockMat,
    jungleCanopyDeepMat,
    jungleCanopyMidMat,
    jungleCanopySunMat,
    jungleWaterFoamMat,
    hdrFlareMat,
  } = mats;
  const g = new THREE.Group();
  const lod0Root = new THREE.Group();
  const pierSpanX = 17.5;
  const deckY = 14.5;

  const deckGeo = buildLoftedHull([
    { z: -3.6, hw: 38.0, topY: deckY + 2.1, chineY: deckY + 1.0, botY: deckY, deckFrac: 0.9, keelFrac: 0.92 },
    { z: 3.6, hw: 38.0, topY: deckY + 2.1, chineY: deckY + 1.0, botY: deckY, deckFrac: 0.9, keelFrac: 0.92 },
  ]);
  const pierGeo = new THREE.CylinderGeometry(2.1, 3.0, deckY + 1.2, 8);
  const bushGeo = perturbCanopyGeometry(new THREE.IcosahedronGeometry(2.9, 2), 0.24, 0.85);
  bushGeo.scale(1.3, 0.65, 1.2);
  const frondGeo = buildTropicalFrondGeo();
  const vineGeo = new THREE.CylinderGeometry(0.24, 0.12, 7.2, 5);
  const beaconGeo = new THREE.OctahedronGeometry(0.48, 0);
  const collarGeo = createRadialCollarGeometry(2.65, 5.9, 16, 2);

  lod0Root.add(
    mergeStaticParts(
      [[deckGeo], [pierGeo, [-pierSpanX, deckY * 0.5, 0]], [pierGeo, [pierSpanX, deckY * 0.5, 0]]],
      jungleMossRockMat
    )
  );
  const deepParts = [
    [bushGeo, [-12, deckY + 2.4, 0]],
    [bushGeo, [12, deckY + 2.4, 0]],
    [vineGeo, [-pierSpanX + 1.9, deckY - 3.2, 0.4]],
    [vineGeo, [pierSpanX - 1.9, deckY - 3.0, -0.4]],
    [vineGeo, [-5.5, deckY - 2.6, 0.5]],
    [vineGeo, [6.5, deckY - 2.8, -0.5]],
  ];
  appendPalmCrownParts(deepParts, [-15, deckY + 2.6, 0], frondGeo, 6, 0.65);
  appendPalmCrownParts(deepParts, [15, deckY + 2.6, 0], frondGeo, 6, 0.65);
  lod0Root.add(mergeStaticParts(deepParts, jungleCanopyDeepMat));

  lod0Root.add(
    mergeStaticParts(
      [
        [bushGeo, [-4.5, deckY + 2.6, -0.5]],
        [bushGeo, [5.0, deckY + 2.6, 0.5]],
      ],
      jungleCanopyMidMat
    )
  );
  lod0Root.add(mergeStaticParts([[bushGeo, [0, deckY + 3.1, 0]]], jungleCanopySunMat));
  lod0Root.add(
    mergeStaticParts(
      [
        [beaconGeo, [-pierSpanX, deckY + 3.2, 2.2]],
        [beaconGeo, [pierSpanX, deckY + 3.2, 2.2]],
      ],
      hdrFlareMat
    )
  );
  lod0Root.add(
    mergeStaticParts(
      [
        [collarGeo, [-pierSpanX, 0.08, 0], [-Math.PI / 2, 0, 0]],
        [collarGeo, [pierSpanX, 0.08, 0], [-Math.PI / 2, 0, 0]],
      ],
      jungleWaterFoamMat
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
  });

  g.userData = { type: 'junglearch', lod0Root, pierSpanX, deckY, deckHalfZ: 3.6 };
  return g;
}

/**
 * Giant Kaieteur-style Guiana plateau escarpment + animated multi-sheet waterfall
 * and Upper Plateau surface (70% rainforest land / 30% winding river) dropping 14m.
 */
export function createWaterfallPlateau(mats, oceanMat = null, sharedWaterfallMat = null) {
  const {
    jungleMossRockMat,
    jungleCanopyDeepMat,
    jungleCanopyMidMat,
    jungleCanopySunMat,
    jungleWaterFoamMat,
    jungleMistMat,
  } = mats;
  const g = new THREE.Group();
  const plateauHeight = 14.0;

  const upperMat =
    oceanMat ||
    new THREE.MeshBasicMaterial({
      color: 0x266c8e,
      side: THREE.DoubleSide,
    });
  const upperRiverMesh = new THREE.Mesh(new THREE.PlaneGeometry(520, 1750, 1, 1), upperMat);
  upperRiverMesh.rotation.x = -Math.PI / 2;
  upperRiverMesh.position.set(0, plateauHeight, 875);
  upperRiverMesh.frustumCulled = false;
  upperRiverMesh.matrixAutoUpdate = false;
  upperRiverMesh.updateMatrix();
  g.add(upperRiverMesh);

  const cliffGeo = new THREE.BoxGeometry(180, plateauHeight + 1.0, 22);
  const backWallGeo = new THREE.BoxGeometry(44, plateauHeight + 0.2, 4.0);
  const crownGeo = perturbCanopyGeometry(new THREE.IcosahedronGeometry(6.4, 2), 0.24, 0.72);
  crownGeo.scale(1.45, 0.52, 1.35);
  g.add(
    mergeStaticParts(
      [
        [cliffGeo, [-108, plateauHeight * 0.5 - 0.5, -8.5]],
        [cliffGeo, [108, plateauHeight * 0.5 - 0.5, -8.5]],
        [backWallGeo, [0, plateauHeight * 0.5 - 0.5, 2.0]],
      ],
      jungleMossRockMat
    )
  );
  g.add(
    mergeStaticParts(
      [
        [crownGeo, [-24, plateauHeight + 2.8, -3.5]],
        [crownGeo, [24, plateauHeight + 2.8, -3.5]],
        [crownGeo, [-40, plateauHeight + 3.8, -6.0]],
        [crownGeo, [40, plateauHeight + 3.8, -6.0]],
        [crownGeo, [-28, 6.2, -19.5]],
        [crownGeo, [28, 6.2, -19.5]],
      ],
      jungleCanopyDeepMat
    )
  );
  g.add(
    mergeStaticParts(
      [
        [crownGeo, [-30, plateauHeight + 4.8, -2.5]],
        [crownGeo, [30, plateauHeight + 4.8, -2.5]],
      ],
      jungleCanopyMidMat
    )
  );
  g.add(
    mergeStaticParts(
      [
        [crownGeo, [-27, plateauHeight + 5.9, -3.2]],
        [crownGeo, [27, plateauHeight + 5.9, -3.2]],
      ],
      jungleCanopySunMat
    )
  );

  const waterfallMat = sharedWaterfallMat || createWaterfallMaterial();
  const chuteMain = new THREE.Mesh(buildWaterfallChuteGeo(36, plateauHeight + 0.2, 22.0), waterfallMat);
  const chuteLeft = new THREE.Mesh(buildWaterfallChuteGeo(14, plateauHeight + 0.2, 19.0), waterfallMat);
  chuteLeft.position.set(-10, 0, -0.5);
  const chuteRight = new THREE.Mesh(buildWaterfallChuteGeo(14, plateauHeight + 0.2, 19.0), waterfallMat);
  chuteRight.position.set(10, 0, -0.5);
  g.add(chuteMain, chuteLeft, chuteRight);

  const plungeFoam = new THREE.Mesh(createRadialCollarGeometry(5, 29, 26, 2), jungleWaterFoamMat);
  plungeFoam.rotation.x = -Math.PI / 2;
  plungeFoam.scale.set(1.25, 0.65, 1);
  plungeFoam.position.set(0, 0.16, -22.0);
  g.add(plungeFoam);

  const crestFoam = new THREE.Mesh(new THREE.PlaneGeometry(38, 5.5), jungleWaterFoamMat);
  crestFoam.rotation.x = -Math.PI / 2;
  crestFoam.position.set(0, plateauHeight + 0.14, 1.2);
  g.add(crestFoam);

  const mistGeo = new THREE.IcosahedronGeometry(4.2, 1);
  const mistPuffs = [];
  for (let i = 0; i < 8; i++) {
    const puff = new THREE.Mesh(mistGeo, jungleMistMat);
    const xPos = -17 + (i / 7) * 34;
    puff.position.set(xPos, 2.0 + (i % 3) * 0.9, -21.5 - (i % 2) * 1.8);
    g.add(puff);
    mistPuffs.push(puff);
  }

  g.userData = { type: 'waterfall', plateauHeight, waterfallMat, mistPuffs, upperRiverMesh };
  freezeStaticMatrices(g, mistPuffs);
  bakeGroupVertexAO(g, {
    radius: 7.5,
    strength: 1.4,
    hemiWeight: 0.44,
    groundY: 0,
    groundHeight: 3.8,
    groundStrength: 0.44,
    skipMaterials: oceanMat ? [oceanMat] : [],
  });
  return g;
}

/**
 * Distant monumental Guiana waterfall backdrop framing the Level 3 Mecha-Boa Boss arena.
 */
export function createBossWaterfallBackdrop(mats, sharedWaterfallMat = null) {
  const { jungleMossRockMat, jungleCanopyDeepMat, jungleCanopySunMat, jungleWaterFoamMat, jungleMistMat } = mats;
  const g = new THREE.Group();
  g.position.set(0, 0, -148);
  g.visible = false;

  const h = 34;
  const cliffGeo = new THREE.BoxGeometry(120, h, 14);
  const centerWall = new THREE.BoxGeometry(58, h, 8);
  const crownGeo = perturbCanopyGeometry(new THREE.IcosahedronGeometry(7.2, 2), 0.24, 0.65);
  crownGeo.scale(1.5, 0.48, 1.35);

  g.add(
    mergeStaticParts(
      [
        [cliffGeo, [-82, h * 0.5 - 1, 0]],
        [cliffGeo, [82, h * 0.5 - 1, 0]],
        [centerWall, [0, h * 0.5 - 1, -2]],
      ],
      jungleMossRockMat
    )
  );
  g.add(
    mergeStaticParts(
      [
        [crownGeo, [-34, h + 2.5, 2]],
        [crownGeo, [34, h + 2.5, 2]],
        [crownGeo, [-56, h + 3.5, 1]],
        [crownGeo, [56, h + 3.5, 1]],
      ],
      jungleCanopyDeepMat
    )
  );
  g.add(
    mergeStaticParts(
      [
        [crownGeo, [-38, h + 4.8, 2.5]],
        [crownGeo, [38, h + 4.8, 2.5]],
      ],
      jungleCanopySunMat
    )
  );

  const waterfallMat = sharedWaterfallMat || createWaterfallMaterial();
  const chute = new THREE.Mesh(buildWaterfallChuteGeo(42, h + 0.4, -9.5), waterfallMat);
  chute.position.set(0, 0, 2.0);
  g.add(chute);

  const foam = new THREE.Mesh(createRadialCollarGeometry(7, 30, 22, 2), jungleWaterFoamMat);
  foam.rotation.x = -Math.PI / 2;
  foam.scale.set(1.2, 0.5, 1);
  foam.position.set(0, 0.16, 11.5);
  g.add(foam);

  const mistGeo = new THREE.IcosahedronGeometry(4.5, 1);
  const mistPuffs = [];
  for (let i = 0; i < 6; i++) {
    const puff = new THREE.Mesh(mistGeo, jungleMistMat);
    puff.position.set(-16 + (i / 5) * 32, 2.2 + (i % 2) * 1.1, 11.2);
    g.add(puff);
    mistPuffs.push(puff);
  }

  g.userData = { type: 'bossbackdrop', waterfallMat, mistPuffs };
  freezeStaticMatrices(g, mistPuffs);
  bakeGroupVertexAO(g, {
    radius: 8.5,
    strength: 1.35,
    hemiWeight: 0.42,
    groundY: 0,
    groundHeight: 4.0,
    groundStrength: 0.42,
  });
  return g;
}

function spawnSideRow(count, placeFn) {
  for (let i = 0; i < count; i++) {
    placeFn(i, i % 2 === 0 ? -1 : 1);
  }
}

/**
 * Lightweight silhouette-matched planar water reflection proxy for `createJungleBank`
 * (~240 tris vs 2,712 tris): replaces 42 swept-airfoil palm fronds and detail-1 icosahedra
 * with detail-0 canopy volumes at identical coordinates and colors (invisible delta at 320x180).
 */
export function createJungleBankReflectionProxy(mats, variant = 0, outerTerrain = false) {
  const {
    jungleCanopyDeepMat,
    jungleCanopyMidMat,
    jungleCanopySunMat,
    jungleTrunkMat,
    jungleEarthMat,
    jungleGrassMat,
  } = mats;
  const g = new THREE.Group();
  const sideBias = variant % 2 === 0 ? 1 : -1;
  const hScale = 1.0 + (variant % 3) * 0.2;

  const palmTrunkGeo = new THREE.CylinderGeometry(0.24, 0.48, 12.5 * hScale, 4, 1, true);
  const kapokTrunkGeo = new THREE.CylinderGeometry(0.68, 1.45, 17.5 * hScale, 5, 1, true);
  const umbrellaGeo = new THREE.IcosahedronGeometry(6.8, 0);
  umbrellaGeo.scale(1.55, 0.38, 1.45);
  const bushGeo = new THREE.IcosahedronGeometry(5.2, 0);
  bushGeo.scale(1.3, 0.56, 1.35);
  const palmCrownGeo = new THREE.IcosahedronGeometry(4.2, 0);
  palmCrownGeo.scale(1.22, 0.28, 1.22);

  if (outerTerrain && jungleEarthMat && jungleGrassMat) {
    const hillGeo = new THREE.IcosahedronGeometry(9.5, 0);
    hillGeo.scale(2.4, 0.32, 2.1);
    g.add(mergeStaticParts([[hillGeo, [sideBias * 2.0, -0.4, 0]]], jungleEarthMat));
    g.add(mergeStaticParts([[hillGeo, [sideBias * 1.5, 0.15, -1.2]]], jungleGrassMat));
  }

  g.add(
    mergeStaticParts(
      [
        [kapokTrunkGeo, [sideBias * 2.2, 8.5 * hScale, -1.5]],
        [palmTrunkGeo, [-sideBias * 4.2, 5.8 * hScale, 2.2], [0.12, 0, -0.18 * sideBias]],
        [palmTrunkGeo, [-sideBias * 2.5, 5.2 * hScale, -4.8], [-0.1, 0, -0.14 * sideBias]],
      ],
      jungleTrunkMat
    )
  );
  g.add(
    mergeStaticParts(
      [
        [bushGeo, [0, 2.0, 0]],
        [bushGeo, [-sideBias * 3.0, 1.7, -4.5]],
        [bushGeo, [sideBias * 2.8, 2.1, 4.5]],
        [umbrellaGeo, [sideBias * 2.0, 11.2 * hScale, -1.5]],
        [palmCrownGeo, [-sideBias * 5.2, 11.4 * hScale, 2.8]],
      ],
      jungleCanopyDeepMat
    )
  );
  g.add(
    mergeStaticParts(
      [
        [umbrellaGeo, [sideBias * 2.2, 15.6 * hScale, -1.6]],
        [bushGeo, [-sideBias * 3.2, 3.6, 1.2]],
        [palmCrownGeo, [-sideBias * 3.3, 10.2 * hScale, -5.2]],
      ],
      jungleCanopyMidMat
    )
  );
  g.add(
    mergeStaticParts(
      [
        [umbrellaGeo, [sideBias * 2.2, 17.5 * hScale, -1.6]],
        [palmCrownGeo, [-sideBias * 5.2, 11.8 * hScale, 2.8], [0, 0, 0], [0.76, 0.76, 0.76]],
      ],
      jungleCanopySunMat
    )
  );
  freezeStaticMatrices(g);
  return g;
}

/**
 * Lightweight silhouette-matched planar water reflection proxy for `createJungleIslet`
 * (~130 tris vs 1,578 tris).
 */
export function createJungleIsletReflectionProxy(mats, variant = 0) {
  const { jungleCanopyDeepMat, jungleCanopyMidMat, jungleTrunkMat, jungleEarthMat, jungleGrassMat } = mats;
  const g = new THREE.Group();
  const earthGeo = new THREE.CylinderGeometry(4.4, 6.0, 1.35, 6, 1);
  const bushGeo = new THREE.IcosahedronGeometry(2.6, 0);
  bushGeo.scale(1.25, 0.62, 1.25);
  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.46, 9.6 + (variant % 2) * 2.5, 4, 1, true);
  const crownGeo = new THREE.IcosahedronGeometry(3.4, 0);
  crownGeo.scale(1.18, 0.28, 1.18);

  if (jungleEarthMat) g.add(mergeStaticParts([[earthGeo, [0, 0.48, 0]]], jungleEarthMat));
  g.add(mergeStaticParts([[trunkGeo, [0.3, 4.8, -0.2], [0.06, 0, -0.1]]], jungleTrunkMat));
  g.add(
    mergeStaticParts(
      [
        [bushGeo, [-1.5, 1.9, 0.8]],
        [bushGeo, [1.6, 1.8, -0.9]],
        [crownGeo, [0.8, 9.6, -0.2]],
      ],
      jungleCanopyDeepMat
    )
  );
  g.add(mergeStaticParts([[bushGeo, [0, 2.5, 0]]], jungleGrassMat || jungleCanopyMidMat));
  freezeStaticMatrices(g);
  return g;
}

function registerJungleLodBatches(lodSys, mats) {
  const innerBatches = [0, 1].map((v) => {
    const batch = lodSys.registerInstancedGroup(createJungleBank(mats, v, false), 12);
    batch.reflectionTemplateGroup = createJungleBankReflectionProxy(mats, v, false);
    return batch;
  });
  const outerBatches = [1, 2].map((v) => {
    const batch = lodSys.registerInstancedGroup(createJungleBank(mats, v, true), 6);
    batch.reflectionTemplateGroup = createJungleBankReflectionProxy(mats, v, true);
    return batch;
  });
  const isletBatch = lodSys.registerInstancedGroup(createJungleIslet(mats, 0), 5);
  isletBatch.reflectionTemplateGroup = createJungleIsletReflectionProxy(mats, 0);
  return {
    innerBatches,
    outerBatches,
    carbetBatch: lodSys.registerInstancedGroup(createRiversideCarbet(mats, 0), 6),
    raftBatches: [0, 1].map((v) => lodSys.registerInstancedGroup(createRiverRaft(mats, v), 3)),
    isletBatch,
    snagBatch: lodSys.registerInstancedGroup(createFloodedSnags(mats, 0), 5),
    archBatch: lodSys.registerHeroHorizonGroup(createJungleArch(mats), 2),
  };
}

/**
 * Populates the Level 3 Guiana/Amazonia corridor (~70% dense rainforest land, ~30% river)
 * using instanced LOD0/LOD1 batches across banks, carbets, rafts, islets, snags, and mossy arches.
 */
export function spawnJungleScenery(worldPropsGroup, mats, oceanMat = null, gpuManager = null) {
  const list = [];
  const lodSys = createSceneryLodSystem(worldPropsGroup);
  const batches = registerJungleLodBatches(lodSys, mats);

  const pushInstanced = (batch, x, y, z, kind, scale, rotY, userData) => {
    const proxy = new THREE.Object3D();
    proxy.position.set(x, y, z);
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

  const pushHero = (mesh, x, y, z, kind, batch = null) => {
    mesh.position.set(x, y, z);
    mesh.visible = false;
    worldPropsGroup.add(mesh);
    const item = {
      mesh,
      prevPos: mesh.position.clone(),
      currPos: mesh.position.clone(),
      kind,
      flybyDone: false,
      inScreen: false,
    };
    list.push(item);
    if (batch) batch.slots.push(item);
  };

  spawnSideRow(24, (i, side) =>
    pushInstanced(
      batches.innerBatches[i % 2],
      side * (30 + ((i * 5) % 9)),
      14.0,
      -18 - i * 14,
      'junglebank',
      1.3,
      (i * 0.85) % (Math.PI * 2),
      { type: 'junglebank' }
    )
  );
  spawnSideRow(12, (i, side) =>
    pushInstanced(
      batches.outerBatches[i % 2],
      side * (56 + ((i * 7) % 14)),
      14.0,
      -25 - i * 28,
      'junglebank',
      1.68,
      (i * 1.3) % (Math.PI * 2),
      { type: 'junglebank' }
    )
  );
  spawnSideRow(6, (i, side) =>
    pushInstanced(
      batches.carbetBatch,
      side * (21.0 + (i % 2) * 1.8),
      14.0,
      -40 - i * 54,
      'carbet',
      1.2,
      side < 0 ? 0.22 : Math.PI - 0.22,
      { type: 'carbet', height: 6.0 }
    )
  );
  spawnSideRow(6, (i, side) =>
    pushInstanced(
      batches.raftBatches[i % 2],
      side * (7.2 + ((i * 3) % 5)),
      14.0,
      -28 - i * 54,
      'raft',
      1.32,
      side * 0.22 + ((i % 3) - 1) * 0.2,
      { type: 'raft', isPirogue: i % 2 === 1, height: i % 2 === 1 ? 2.8 : 2.7 }
    )
  );
  spawnSideRow(5, (i, side) =>
    pushInstanced(
      batches.isletBatch,
      side * (16 + ((i * 4) % 7)),
      14.0,
      -58 - i * 62,
      'islet',
      1.18,
      (i * 1.2) % (Math.PI * 2),
      { type: 'islet', height: 11.2 }
    )
  );
  spawnSideRow(5, (i, side) =>
    pushInstanced(
      batches.snagBatch,
      side * (13 + ((i * 3) % 6)),
      14.0,
      -74 - i * 58,
      'snag',
      1.16,
      (i * 0.95) % (Math.PI * 2),
      { type: 'snag', height: 11 + (i % 3) * 3.5 }
    )
  );

  [-115, -265].forEach((az) => {
    pushHero(createJungleArch(mats), 0, 14.0, az, 'junglearch', batches.archBatch);
  });

  const sharedWaterfallMat = gpuManager?.getOrCreateMaterial
    ? gpuManager.getOrCreateMaterial('s3-waterfall-chute-v1', createWaterfallMaterial, {
        owner: 'sceneryS3',
        scope: 'sector-3',
      })
    : createWaterfallMaterial();
  const waterfallRig = createWaterfallPlateau(mats, oceanMat, sharedWaterfallMat);
  pushHero(waterfallRig, 0, 0, -1480, 'waterfall');
  list.waterfallRig = list[list.length - 1];

  const bossBackdrop = createBossWaterfallBackdrop(mats, sharedWaterfallMat);
  worldPropsGroup.add(bossBackdrop);
  list.bossBackdrop = bossBackdrop;
  list.instancedMeshes = lodSys.instancedMeshes;
  list.shadowBatches = lodSys.batches;
  list.syncInstances = lodSys.sync;
  list.getLodStats = lodSys.getLodStats;

  return list;
}
