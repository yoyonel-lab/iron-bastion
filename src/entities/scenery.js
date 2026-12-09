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

const GRING_CORE_VERT = /* glsl */ `
  varying vec2 vUv;
  varying float vHorizonDist;
  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const GRING_CORE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uProximity;
  uniform vec3 uColorBase;
  uniform vec3 uColorHot;
  varying vec2 vUv;
  varying float vHorizonDist;
  float horizonIgn(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }
  void main() {
    if (vHorizonDist > 240.0) {
      float hFade = 1.0 - smoothstep(240.0, 306.0, vHorizonDist);
      if (hFade <= horizonIgn(gl_FragCoord.xy)) discard;
    }
    float p = clamp(uProximity, 0.0, 1.0);
    float ang = vUv.x * 6.2831853;
    float speed = mix(1.6, 7.2, p);
    float waveA = 0.5 + 0.5 * sin(ang * 3.0 - uTime * speed);
    float waveB = 0.5 + 0.5 * sin(ang * 7.0 + uTime * (1.2 + p * 4.5));
    float baseGlow = mix(0.46, 1.12, p);
    float animAmp = mix(0.08, 0.46, p);
    float pulse = baseGlow + animAmp * (0.45 * sin(uTime * mix(1.8, 7.5, p)) + 0.55 * pow(waveA, 2.0) + 0.25 * waveB);
    vec3 col = mix(uColorBase, uColorHot, clamp((0.2 + 0.8 * p) * (waveA * 0.65 + waveB * 0.35), 0.0, 1.0)) * pulse;
    gl_FragColor = vec4(col, 1.0);
  }
`;

const GRING_FIELD_VERT = /* glsl */ `
  varying vec2 vLocal;
  varying float vHorizonDist;
  void main() {
    vLocal = position.xy;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const GRING_FIELD_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uProximity;
  uniform vec3 uColorInner;
  uniform vec3 uColorRim;
  varying vec2 vLocal;
  varying float vHorizonDist;
  float horizonIgn(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }
  void main() {
    if (vHorizonDist > 240.0) {
      float hFade = 1.0 - smoothstep(240.0, 306.0, vHorizonDist);
      if (hFade <= horizonIgn(gl_FragCoord.xy)) discard;
    }
    float r = length(vLocal) / 2.86;
    if (r > 1.0) discard;
    float p = clamp(uProximity, 0.0, 1.0);
    float ang = atan(vLocal.y, vLocal.x);
    float rimGlow = exp(-pow((r - 0.92) / 0.12, 2.0)) * mix(0.42, 1.05, p);
    float waveSpeed = mix(0.14, 0.72, p);
    float midWave = exp(-pow((r - fract(0.55 - uTime * waveSpeed)) / 0.10, 2.0)) * (0.08 + 0.48 * p) * smoothstep(0.08, 0.35, r);
    float spokes = pow(0.5 + 0.5 * sin(ang * 6.0 - uTime * mix(0.9, 4.4, p) + r * 5.2), 3.0);
    float fineArcs = 0.5 + 0.5 * sin(ang * 12.0 + uTime * mix(1.4, 6.2, p) - r * 9.0);
    float centerMask = smoothstep(0.05, 0.92, r);
    float field = (rimGlow + midWave + spokes * fineArcs * (0.12 + 0.44 * p) * centerMask) * (1.0 - smoothstep(0.95, 1.0, r));
    vec3 col = mix(uColorInner, uColorRim, smoothstep(0.35, 0.94, r)) * mix(0.65, 1.35, p);
    float alpha = clamp(field * mix(0.18, 0.85, p), 0.0, 0.95);
    if (alpha < 0.006) discard;
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

const gRingTimeUniform = { value: 0 };
let gRingShared = null;

/** Advances shared G-Ring magnetic field & HDR core pulse shaders (zero allocation). */
export function updateGRingAnimations(liveTime) {
  gRingTimeUniform.value = liveTime || 0;
}

/**
 * Evaluates normalized [0..1] player approach & activation-alignment proximity for a G-Ring.
 * Calm at distance (`0.0`), ramps sharply as the ship closes in (`72 m -> 8 m`) on-axis.
 */
export function computeRingProximity(ringPos, shipPos) {
  if (!ringPos || !shipPos) return 0;
  const dz = shipPos.z - ringPos.z;
  if (dz < -6 || dz > 76) return 0;
  const dx = ringPos.x - shipPos.x;
  const dy = ringPos.y - shipPos.y;
  const dist3d = Math.hypot(dx, dy, dz);
  const distFactor = Math.max(0, Math.min(1, (72 - dist3d) / 62));
  const dXY = Math.hypot(dx, dy);
  const alignFactor = 0.35 + 0.65 * Math.max(0, Math.min(1, (16 - dXY) / 11.5));
  return Math.max(0, Math.min(1, distFactor * alignFactor));
}

function makeGRingCoreMat(baseRgb, hotRgb, proximityUniform) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: gRingTimeUniform,
      uProximity: proximityUniform,
      uColorBase: { value: new THREE.Color(...baseRgb) },
      uColorHot: { value: new THREE.Color(...hotRgb) },
    },
    vertexShader: GRING_CORE_VERT,
    fragmentShader: GRING_CORE_FRAG,
  });
  mat.customProgramCacheKey = () => 'g-ring-core-v2';
  return mat;
}

function makeGRingFieldMat(innerRgb, rimRgb, proximityUniform) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: gRingTimeUniform,
      uProximity: proximityUniform,
      uColorInner: { value: new THREE.Color(...innerRgb) },
      uColorRim: { value: new THREE.Color(...rimRgb) },
    },
    vertexShader: GRING_FIELD_VERT,
    fragmentShader: GRING_FIELD_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => 'g-ring-field-v2';
  return mat;
}

function buildGRingShared() {
  const torusGeo = new THREE.TorusGeometry(3.3, 0.34, 14, 32);
  bakeAssemblyVertexAO([torusGeo], { radius: 1.6, strength: 0.95, hemiWeight: 0.38 });
  const innerGeo = new THREE.TorusGeometry(2.86, 0.1, 10, 32);
  const fieldGeo = new THREE.CircleGeometry(2.86, 32);

  return {
    torusGeo,
    innerGeo,
    fieldGeo,
    stdMat: applyHorizonDissolve(
      applyAmbientOcclusion(
        new THREE.MeshStandardMaterial({
          color: 0xffd24c,
          emissive: 0x995800,
          emissiveIntensity: 0.34,
          roughness: 0.16,
          metalness: 0.94,
          envMapIntensity: 1.85,
        })
      )
    ),
    upgMat: applyHorizonDissolve(
      applyAmbientOcclusion(
        new THREE.MeshStandardMaterial({
          color: 0x4ee0ff,
          emissive: 0x0b6b9e,
          emissiveIntensity: 0.42,
          roughness: 0.16,
          metalness: 0.92,
          envMapIntensity: 1.75,
        })
      )
    ),
  };
}

export function createGRing(isUpgrade = false) {
  if (!gRingShared) gRingShared = buildGRingShared();
  const proximityUniform = { value: 0 };
  const coreMat = isUpgrade
    ? makeGRingCoreMat([0.42, 2.2, 3.45], [1.4, 3.45, 4.35], proximityUniform)
    : makeGRingCoreMat([2.4, 1.6, 0.24], [3.9, 2.95, 1.0], proximityUniform);
  const fieldMat = isUpgrade
    ? makeGRingFieldMat([0.22, 1.15, 1.9], [0.65, 2.55, 3.6], proximityUniform)
    : makeGRingFieldMat([1.1, 0.72, 0.14], [2.4, 1.8, 0.45], proximityUniform);

  const g = new THREE.Group();
  const torus = new THREE.Mesh(gRingShared.torusGeo, isUpgrade ? gRingShared.upgMat : gRingShared.stdMat);
  const inner = new THREE.Mesh(gRingShared.innerGeo, coreMat);
  const field = new THREE.Mesh(gRingShared.fieldGeo, fieldMat);
  g.add(torus, inner, field);
  g.userData = {
    isUpgrade,
    torus,
    inner,
    field,
    proximityUniform,
    setProximity: (v) => {
      proximityUniform.value = Math.max(0, Math.min(1, v || 0));
    },
  };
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

const SPEED_LINES_VERTEX_SHADER = /* glsl */ `
  attribute vec2 aStreakMeta;
  uniform float uScrollPhase;
  uniform float uStreakLenScale;
  uniform float uYOff;
  void main() {
    float zHead = mod(mod(position.z + uScrollPhase * 1.45, 135.0) + 135.0, 135.0) - 125.0;
    float zPos = zHead - aStreakMeta.y * aStreakMeta.x * uStreakLenScale;
    vec3 worldPos = vec3(position.x, position.y + uYOff, zPos);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const SPEED_LINES_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  void main() {
    gl_FragColor = vec4(uColor, uOpacity);
  }
`;

/**
 * Single-draw-call peripheral slipstream air streaks animated 100% in the vertex shader (R7):
 * static VBO seed attributes + 4 uniforms, zero per-frame CPU writes or bufferSubData uploads.
 */
export function createSpeedLines(scene, count = 68) {
  const positions = new Float32Array(count * 6);
  const streakMeta = new Float32Array(count * 4);
  const seeds = [];
  for (let i = 0; i < count; i++) {
    const angle = (i * 2.39996) % (Math.PI * 2);
    const radX = 11.5 + ((i * 13) % 19);
    const radY = 5.5 + ((i * 7) % 9);
    const x = Math.cos(angle) * radX;
    const y = Math.max(1.4, 8.2 + Math.sin(angle) * radY);
    const z = -((i * 19.3) % 135);
    const len = 2.2 + (i % 5) * 0.65;
    seeds.push({ x, y, z, len });

    const pBase = i * 6;
    positions[pBase] = x;
    positions[pBase + 1] = y;
    positions[pBase + 2] = z;
    positions[pBase + 3] = x;
    positions[pBase + 4] = y;
    positions[pBase + 5] = z;

    const mBase = i * 4;
    streakMeta[mBase] = len;
    streakMeta[mBase + 1] = 0.0;
    streakMeta[mBase + 2] = len;
    streakMeta[mBase + 3] = 1.0;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aStreakMeta', new THREE.BufferAttribute(streakMeta, 2));
  const uniforms = {
    uScrollPhase: { value: 0 },
    uStreakLenScale: { value: 1 },
    uYOff: { value: 0 },
    uColor: { value: new THREE.Color(0xd8f1ff) },
    uOpacity: { value: 0.22 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: SPEED_LINES_VERTEX_SHADER,
    fragmentShader: SPEED_LINES_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
  });
  mat.opacity = 0.22;
  mat.customProgramCacheKey = () => 'speed-lines-gpu-v1';
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false;
  lines.visible = false;
  scene.add(lines);

  return {
    lines,
    mat,
    uniforms,
    positions,
    seeds,
    lastScrollZ: 0,
  };
}
