import * as THREE from 'three';
import { CORRIDOR_BOUNDS, computeRingProximity } from '../core/worldSpecs.js';
import { createRadialCollarGeometry } from '../graphics/waterCollar.js';
import {
  mergeColoredGeometry,
  mergeStaticGeometry,
  mergeStaticParts,
  freezeStaticMatrices,
  freezeOne,
  addPart,
  addGroup,
  mkShaderMat,
  makeScenerySlot,
  pushInstancedSlot,
  attachLodApi,
  mkUniforms,
  box,
  cyl,
  oct,
  tor,
} from './loft.js';
import { createSceneryLodSystem } from './sceneryLod.js';
import {
  bakeAndUnwrapRadarBastion,
  bakeGRingTorusAo,
  bakeModuleVertexAo,
  buildGRingPbrMaterial,
  tagSceneryAoMesh,
} from './sceneryAoBind.js';
import {
  OILRIG_LAYOUTS,
  RX_NEG,
  computePartsBounds,
  createOffshoreOilRig,
  createSeaStack,
  getOilRigBakedAoGeometries,
  getSeaStackBakedAoGeometries,
  pushStrut,
} from './sceneryProps.js';

export {
  OILRIG_LAYOUTS,
  createOffshoreOilRig,
  createSeaStack,
  getOilRigBakedAoGeometries,
  getSeaStackBakedAoGeometries,
};

const RADAR_BASTION_PAL = {
  hullDark: 0x26313d,
  steelMid: 0x768696,
  steelLight: 0xa2b0be,
  deckDark: 0x3b4754,
  helipadGreen: 0x3d6e47,
  markingWhite: 0xf0f4f8,
  safetyYellow: 0xe6ab1e,
  lifeboatOrange: 0xdc5522,
  windowDark: 0x16202b,
};

const RADOME_TRI_UVS = [0.06, 0.06, 0.94, 0.06, 0.5, 0.8221];

function clampRadomeVertex(v, radius, cutY, rimR) {
  if (v[1] >= cutY) return v;
  const rXZ = Math.hypot(v[0], v[2]);
  const s = rXZ > 1e-5 ? rimR / rXZ : 0;
  return [v[0] * s, cutY, v[2] * s];
}

function buildGeodesicRadomeGeo(radius, detail, cutY, offset) {
  const src = new THREE.IcosahedronGeometry(radius, detail);
  const sp = src.attributes.position;
  const rimR = Math.sqrt(Math.max(0, radius * radius - cutY * cutY));
  const [ox, oy, oz] = offset;
  const [pos, norm, uv, col] = [[], [], [], []];
  const minPeak = cutY + 0.04 * radius;
  for (let t = 0; t < sp.count; t += 3) {
    const raw = [
      [sp.getX(t), sp.getY(t), sp.getZ(t)],
      [sp.getX(t + 1), sp.getY(t + 1), sp.getZ(t + 1)],
      [sp.getX(t + 2), sp.getY(t + 2), sp.getZ(t + 2)],
    ];
    if (Math.max(raw[0][1], raw[1][1], raw[2][1]) <= minPeak) continue;
    const panelShade = 0.97 + (((t * 17) % 7) - 3) * 0.008;
    const faceIdx = t / 3;
    const uTile = faceIdx % 4;
    const vTile = Math.floor(faceIdx / 4) % 4;
    const clamped = [];
    for (let k = 0; k < 3; k++) {
      const p = clampRadomeVertex(raw[k], radius, cutY, rimR);
      clamped.push(p);
      const invLen = 1 / Math.max(1e-5, Math.hypot(p[0], p[1], p[2]));
      const rimFade = 0.93 + 0.07 * Math.min(1, Math.max(0, (p[1] - cutY) / (radius * 0.55)));
      const shade = Math.min(1, panelShade * rimFade);
      pos.push(p[0] + ox, p[1] + oy, p[2] + oz);
      norm.push(p[0] * invLen, p[1] * invLen, p[2] * invLen);
      uv.push(RADOME_TRI_UVS[k * 2] + uTile, RADOME_TRI_UVS[k * 2 + 1] + vTile);
      col.push(shade * 0.99, shade, Math.min(1, shade * 1.01));
    }
    for (let k = 0; k < 3; k++) {
      const [pA, pB] = [clamped[k], clamped[(k + 1) % 3]];
      if (
        Math.abs(pA[1] - cutY) < 1e-4 &&
        Math.abs(pB[1] - cutY) < 1e-4 &&
        Math.hypot(pA[0] - pB[0], pA[2] - pB[2]) > 1e-4
      ) {
        pos.push(ox, cutY + oy, oz, pB[0] + ox, pB[1] + oy, pB[2] + oz, pA[0] + ox, pA[1] + oy, pA[2] + oz);
        norm.push(0, -1, 0, 0, -1, 0, 0, -1, 0);
        uv.push(0.5, 0.5, 0.06, 0.06, 0.94, 0.06);
        col.push(0.92, 0.93, 0.94, 0.92, 0.93, 0.94, 0.92, 0.93, 0.94);
      }
    }
  }
  src.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeBoundingBox();
  return geo;
}

function buildPontoonCollarGeo() {
  const single = createRadialCollarGeometry(1.35, 3.85, 4, 1);
  const p = single.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    p.setY(i, y + Math.tanh(y * 1.1) * 5.2);
  }
  const merged = mergeStaticParts(
    [
      [single, [-4.15, 0.08, 0], RX_NEG],
      [single, [4.15, 0.08, 0], RX_NEG],
    ],
    null
  ).geometry;
  single.dispose();
  merged.computeBoundingBox();
  return merged;
}

function buildSbxSubstructureParts(deckY, P) {
  const parts = [];
  const pontoon = box(2.68, 1.52, 15.8);
  // Deliberate 2 cm retraction at both ends (pontoon top 1.38, deck bottom deckY) prevents coplanar cap Z-fighting.
  const col = cyl(0.86, 1.02, deckY - 1.42, 3, 1, false);
  for (const sx of [-1, 1]) {
    const px = sx * 4.15;
    parts.push([pontoon, P.hullDark, [px, 0.62, 0]]);
    for (const pz of [-5.3, 0, 5.3]) parts.push([col, P.steelMid, [px, 1.4 + (deckY - 1.42) * 0.5, pz]]);
  }
  for (const bz of [-5.3, 5.3]) {
    pushStrut(parts, [-4.15, 2.35, bz], [4.15, 2.35, bz], 0.28, P.deckDark, 3, 1.05);
    pushStrut(parts, [-3.3, 2.35, bz], [-0.24, deckY, bz], 0.22, P.deckDark, 3, 0.35);
    pushStrut(parts, [3.3, 2.35, bz], [0.24, deckY, bz], 0.22, P.deckDark, 3, 0.35);
  }
  const deckParts = [
    [box(11.4, 2.2, 14.8), P.steelMid, [0, deckY + 1.1, 0]],
    [box(10.8, 14.4, 0.01), P.deckDark, [0, deckY + 2.21, 0], RX_NEG],
  ];
  return { parts: [...parts, ...deckParts], deckOnlyBox: computePartsBounds(deckParts) };
}

function buildSbxDeckModules(y0, P) {
  const quad = (w, h) => box(w, h, 0.008);
  const helipadY = y0 + 0.78;
  const craneParts = [
    [cyl(0.32, 0.4, 0.68, 3, 1, false), P.deckDark, [-5.08, y0 + 0.36, 0]],
    [box(0.8, 0.9, 1.38), P.safetyYellow, [-5.08, y0 + 1.17, 0.16]],
    [quad(0.66, 0.38), P.windowDark, [-5.49, y0 + 1.24, -0.04], [0, -Math.PI / 2, 0]],
    [box(0.24, 3.65, 0.28), P.safetyYellow, [-6.05, y0 + 2.72, -0.15], [0, 0, 0.56]],
    [cyl(0.035, 0.035, 1.1, 3, 1, false), P.deckDark, [-6.99, y0 + 3.58, -0.15]],
    [oct(0.22, 0), P.lifeboatOrange, [-6.99, y0 + 2.8, -0.15]],
  ];

  const auxPos = [
    ['auxRadomeFL', -4.25, -5.85],
    ['auxRadomeAL', -4.25, 5.85],
    ['auxRadomeAR', 4.25, 5.85],
  ];
  const modules = {
    radomePedestal: {
      support: 'deck',
      parts: [[cyl(3.74, 3.96, 1.54, 6, 1, false), P.steelMid, [0, y0 + 0.79, 0]]],
    },
    helipad: {
      support: 'deck',
      parts: [
        [cyl(0.6, 0.76, 0.62, 3, 1, false), P.deckDark, [4.25, y0 + 0.34, -6.05]],
        [cyl(1.85, 1.76, 0.22, 5), P.helipadGreen, [4.65, helipadY, -6.55]],
        [quad(0.24, 1.6), P.markingWhite, [4.18, helipadY + 0.13, -6.55], RX_NEG],
        [quad(0.24, 1.6), P.markingWhite, [5.12, helipadY + 0.13, -6.55], RX_NEG],
        [quad(0.66, 0.24), P.markingWhite, [4.65, helipadY + 0.13, -6.55], RX_NEG],
      ],
    },
    bridge: {
      support: 'deck',
      parts: [
        [box(3.2, 1.55, 1.5), P.steelLight, [0, y0 + 0.785, -5.85]],
        [quad(2.8, 0.4), P.windowDark, [0, y0 + 1.12, -6.61], [0, Math.PI, 0]],
        [quad(1.15, 0.4), P.windowDark, [-1.61, y0 + 1.12, -5.85], [0, -Math.PI / 2, 0]],
        [quad(1.15, 0.4), P.windowDark, [1.61, y0 + 1.12, -5.85], [0, Math.PI / 2, 0]],
        [cyl(0.16, 0.24, 1.32, 3, 1, false), P.deckDark, [0, y0 + 2.24, -5.85]],
      ],
    },
    machinery: {
      support: 'deck',
      parts: [
        [box(3.4, 1.35, 1.5), P.steelMid, [0, y0 + 0.685, 5.85]],
        [cyl(0.2, 0.24, 1.12, 3, 1, false), P.deckDark, [-0.95, y0 + 1.94, 5.85]],
        [cyl(0.2, 0.24, 1.12, 3, 1, false), P.deckDark, [0.95, y0 + 1.94, 5.85]],
      ],
    },
    crane: { support: 'deck', parts: craneParts },
    lifeboatA: {
      support: 'deck',
      parts: [[oct(0.42, 0).scale(1.05, 0.8, 1.95), P.lifeboatOrange, [4.75, y0 + 0.35, -1.55]]],
    },
    lifeboatB: {
      support: 'deck',
      parts: [[oct(0.42, 0).scale(1.05, 0.8, 1.95), P.lifeboatOrange, [4.75, y0 + 0.35, 1.55]]],
    },
  };
  for (const [key, ax, az] of auxPos) {
    modules[`${key}Ped`] = {
      support: 'deck',
      parts: [[cyl(0.72, 0.8, 0.85, 3, 1, false), P.steelMid, [ax, y0 + 0.45, az]]],
    };
  }
  return { modules, auxPos };
}

/** Minimum horizontal clearance (m) between S1 Radar Bastions and Sea Stacks. */
export const S1_BASTION_SEASTACK_MIN_CLEARANCE = 22;

let sharedRadarBastionGeos = null;

function getRadarBastionPartGeos() {
  if (sharedRadarBastionGeos) return sharedRadarBastionGeos;
  const P = RADAR_BASTION_PAL;
  const [deckY, y0] = [9.2, 11.41];
  const { parts: hullParts, deckOnlyBox } = buildSbxSubstructureParts(deckY, P);
  const { modules, auxPos } = buildSbxDeckModules(y0, P);
  const moduleBounds = { deck: { support: null, box: deckOnlyBox } };
  for (const [key, { support, parts }] of Object.entries(modules)) {
    hullParts.push(...parts);
    moduleBounds[key] = { support, box: computePartsBounds(parts) };
  }

  const hullGeo = mergeColoredGeometry(hullParts, 4.0, 0.04);
  const mainRadome = buildGeodesicRadomeGeo(4.35, 2, -2.2, [0, y0 + 3.77, 0]);
  moduleBounds.mainRadome = { support: 'radomePedestal', box: mainRadome.boundingBox.clone() };
  const domeGeos = [[mainRadome]];
  for (const [key, ax, az] of auxPos) {
    const aux = buildGeodesicRadomeGeo(0.78, 0, -0.18, [ax, y0 + 1.06, az]);
    moduleBounds[key] = { support: `${key}Ped`, box: aux.boundingBox.clone() };
    domeGeos.push([aux]);
  }
  const radomeGeo = mergeStaticGeometry(domeGeos);
  for (const [g] of domeGeos) g.dispose();
  const aoBakeOpts = bakeAndUnwrapRadarBastion(hullGeo, radomeGeo);

  const dishPos = [0, y0 + 2.92, -5.85];
  const dishParts = [
    [cyl(0.18, 0.22, 0.24, 3, 1, false), P.deckDark, [0, 0.12, 0]],
    [box(2.45, 0.22, 0.26), P.markingWhite, [0, 0.36, 0]],
  ];
  const radarDishGeo = bakeModuleVertexAo(mergeColoredGeometry(dishParts, 1.0, 0.04));
  moduleBounds.radarDish = {
    support: 'bridge',
    box: computePartsBounds(dishParts).translate(new THREE.Vector3(...dishPos)),
  };

  sharedRadarBastionGeos = {
    hullGeo,
    radomeGeo,
    radarDishGeo,
    collarsGeo: buildPontoonCollarGeo(),
    dishPos,
    moduleBounds,
    aoBakeOpts,
  };
  return sharedRadarBastionGeos;
}

export function createRadarBastion(m) {
  const geos = getRadarBastionPartGeos();
  const g = new THREE.Group();
  const lod0Root = addGroup(g);
  const hullMat = m.radarBastionMat || m.oilRigMat || m.reliefArmorMat;
  const radomeMat = m.radomeMat || hullMat;
  tagSceneryAoMesh(addPart(lod0Root, geos.hullGeo, hullMat), 's1_radar_bastion');
  tagSceneryAoMesh(addPart(lod0Root, geos.radomeGeo, radomeMat), 's1_radar_bastion');
  const radarDish = addGroup(lod0Root, geos.dishPos);
  freezeOne(addPart(radarDish, geos.radarDishGeo, m.oilRigMat || hullMat));
  addPart(lod0Root, geos.collarsGeo, m.foamCollarMat);
  freezeStaticMatrices(lod0Root, [radarDish]);
  freezeOne(lod0Root);
  g.userData = {
    type: 'bastion',
    lod0Root,
    radarDish,
    moduleBounds: geos.moduleBounds,
    aoBakeOpts: geos.aoBakeOpts,
  };
  return g;
}

const H_IGN = `float horizonIgn(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }`;
const GC_V = /* glsl */ `varying vec2 vUv; varying float vHorizonDist; void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vHorizonDist = length(mv.xyz); gl_Position = projectionMatrix * mv; }`;
const GC_F = /* glsl */ `
  uniform float uTime, uProximity; uniform vec3 uColorBase, uColorHot; varying vec2 vUv; varying float vHorizonDist; ${H_IGN}
  void main() {
    if (vHorizonDist > 240.0 && (1.0 - smoothstep(240.0, 306.0, vHorizonDist)) <= horizonIgn(gl_FragCoord.xy)) discard;
    float p = clamp(uProximity, 0.0, 1.0), ang = vUv.x * 6.2831853;
    float wA = 0.5 + 0.5 * sin(ang * 3.0 - uTime * mix(1.6, 7.2, p)), wB = 0.5 + 0.5 * sin(ang * 7.0 + uTime * (1.2 + p * 4.5));
    float pulse = mix(0.46, 1.12, p) + mix(0.08, 0.46, p) * (0.45 * sin(uTime * mix(1.8, 7.5, p)) + 0.55 * pow(wA, 2.0) + 0.25 * wB);
    gl_FragColor = vec4(mix(uColorBase, uColorHot, clamp((0.2 + 0.8 * p) * (wA * 0.65 + wB * 0.35), 0.0, 1.0)) * pulse, 1.0);
  }
`;
const GF_V = /* glsl */ `varying vec2 vLocal; varying float vHorizonDist; void main(){ vLocal = position.xy; vec4 mv = modelViewMatrix * vec4(position, 1.0); vHorizonDist = length(mv.xyz); gl_Position = projectionMatrix * mv; }`;
const GF_F = /* glsl */ `
  uniform float uTime, uProximity; uniform vec3 uColorInner, uColorRim; varying vec2 vLocal; varying float vHorizonDist; ${H_IGN}
  void main() {
    if (vHorizonDist > 240.0 && (1.0 - smoothstep(240.0, 306.0, vHorizonDist)) <= horizonIgn(gl_FragCoord.xy)) discard;
    float r = length(vLocal) / 2.86; if (r > 1.0) discard;
    float p = clamp(uProximity, 0.0, 1.0), ang = atan(vLocal.y, vLocal.x);
    float rim = exp(-pow((r - 0.92) / 0.12, 2.0)) * mix(0.42, 1.05, p);
    float mid = exp(-pow((r - fract(0.55 - uTime * mix(0.14, 0.72, p))) / 0.10, 2.0)) * (0.08 + 0.48 * p) * smoothstep(0.08, 0.35, r);
    float spk = pow(0.5 + 0.5 * sin(ang * 6.0 - uTime * mix(0.9, 4.4, p) + r * 5.2), 3.0) * (0.5 + 0.5 * sin(ang * 12.0 + uTime * mix(1.4, 6.2, p) - r * 9.0));
    float alpha = clamp((rim + mid + spk * (0.12 + 0.44 * p) * smoothstep(0.05, 0.92, r)) * (1.0 - smoothstep(0.95, 1.0, r)) * mix(0.18, 0.85, p), 0.0, 0.95);
    if (alpha < 0.006) discard; gl_FragColor = vec4(mix(uColorInner, uColorRim, smoothstep(0.35, 0.94, r)) * mix(0.65, 1.35, p) * alpha, alpha);
  }
`;

const gRingTimeUniform = { value: 0 };
let gRingShared = null;
export const updateGRingAnimations = (t) => {
  gRingTimeUniform.value = t || 0;
};

/** Re-exported from `src/core/worldSpecs.js` for backward compatibility. */
export { computeRingProximity };

function getGRingShared() {
  if (gRingShared) return gRingShared;
  const torusGeo = tor(3.3, 0.34, 18, 44);
  const uv = torusGeo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 8, uv.getY(i));
  bakeGRingTorusAo(torusGeo);
  return (gRingShared = {
    torusGeo,
    innerGeo: tor(2.86, 0.1, 10, 32),
    fieldGeo: new THREE.CircleGeometry(2.86, 32),
    stdMat: buildGRingPbrMaterial(0xffd24c, 0x995800, 0.34, 0.94, 1.85),
    upgMat: buildGRingPbrMaterial(0x4ee0ff, 0x0b6b9e, 0.42, 0.92, 1.75),
  });
}

export function getGRingMaterials() {
  const sh = getGRingShared();
  return { stdMat: sh.stdMat, upgMat: sh.upgMat };
}

export function createGRing(isUpgrade = false) {
  const sh = getGRingShared();
  const prox = { value: 0 };
  const [cB, cH, fI, fR] = (
    isUpgrade
      ? [
          [0.42, 2.2, 3.45],
          [1.4, 3.45, 4.35],
          [0.22, 1.15, 1.9],
          [0.65, 2.55, 3.6],
        ]
      : [
          [2.4, 1.6, 0.24],
          [3.9, 2.95, 1],
          [1.1, 0.72, 0.14],
          [2.4, 1.8, 0.45],
        ]
  ).map((c) => new THREE.Color(...c));
  const shared = { uTime: gRingTimeUniform, uProximity: prox };
  const coreMat = mkShaderMat(
    GC_V,
    GC_F,
    { ...shared, ...mkUniforms({ uColorBase: cB, uColorHot: cH }) },
    'g-ring-core-v2'
  );
  const fieldMat = mkShaderMat(
    GF_V,
    GF_F,
    { ...shared, ...mkUniforms({ uColorInner: fI, uColorRim: fR }) },
    'g-ring-field-v2',
    {
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    }
  );
  const g = new THREE.Group();
  const [torus, inner, field] = [
    addPart(g, sh.torusGeo, isUpgrade ? sh.upgMat : sh.stdMat),
    addPart(g, sh.innerGeo, coreMat),
    addPart(g, sh.fieldGeo, fieldMat),
  ];
  g.userData = {
    isUpgrade,
    torus,
    inner,
    field,
    proximityUniform: prox,
    setProximity: (v) => {
      prox.value = Math.max(0, Math.min(1, v || 0));
    },
  };
  return freezeStaticMatrices(g);
}

export const CORRIDOR_MIN_Z = CORRIDOR_BOUNDS.minZ;
export const CORRIDOR_MAX_Z = CORRIDOR_BOUNDS.maxZ;
export const CORRIDOR_SPAN = CORRIDOR_BOUNDS.spanZ;

function resolveSeaStackBatch(batches, tall, i) {
  if (tall) return i % 2 === 1 ? batches.tallMonolith : batches.tallHeadland;
  return i % 2 === 0 ? batches.shortReef : batches.shortUndercut;
}

function spawnCorridorSeaStacks(list, lodSys, mats, bastionSpots) {
  const batches = {
    tallHeadland: lodSys.registerInstancedGroup(createSeaStack(mats, true, 0, false), 4),
    tallMonolith: lodSys.registerInstancedGroup(createSeaStack(mats, true, 1, true), 3),
    shortReef: lodSys.registerInstancedGroup(createSeaStack(mats, false, 0, true), 6),
    shortUndercut: lodSys.registerInstancedGroup(createSeaStack(mats, false, 1, false), 5),
  };
  for (let i = 0; i < 14; i++) {
    const tall = i % 3 === 0;
    let sx = (i % 2 === 0 ? -1 : 1) * (32 + ((i * 7) % 24));
    const sz = -25 - i * 21;
    if (bastionSpots.some(([bx, bz]) => Math.hypot(sx - bx, sz - bz) < S1_BASTION_SEASTACK_MIN_CLEARANCE))
      sx = -sx;
    const batch = resolveSeaStackBatch(batches, tall, i);
    const rotY = (i * 0.9) % (Math.PI * 2);
    const w = tall ? 4.8 : 6.2;
    const h = tall ? 22 : 14;
    pushInstancedSlot(
      list,
      batch,
      sx,
      0,
      sz,
      'seastack',
      1.38,
      rotY,
      { type: 'seastack', radius: w * 0.85, height: h },
      true
    );
  }
}

/** Populates the offshore corridor with oil rigs, radar bastions, and instanced sea-stacks. */
export function spawnCorridorScenery(worldPropsGroup, mats) {
  const [list, lodSys] = [[], createSceneryLodSystem(worldPropsGroup)];
  const rigTpl = createOffshoreOilRig(mats, 0);
  const { lod0Root, flareFlame, strobe, puffs } = rigTpl.userData;
  lod0Root.remove(flareFlame, strobe, puffs[0].parent);
  const rigB = lodSys.registerInstancedGroup(rigTpl, 4);
  const bastB = lodSys.registerHeroHorizonGroup(createRadarBastion(mats), 4);
  const addItem = (mesh, kind, batch, partMats = null) => {
    const it = makeScenerySlot(mesh, kind);
    if (partMats) it.partMats = partMats;
    list.push(it);
    batch.slots.push(it);
  };

  for (const [idx, [x, z]] of [
    [0, -72],
    [-16, -158],
    [15, -236],
    [0, -302],
  ].entries()) {
    const rig = createOffshoreOilRig(mats, idx, { instancedStatic: true });
    rig.scale.setScalar(1.32);
    rig.userData.legSpanX *= 1.32;
    rig.userData.legSpanZ *= 1.32;
    rig.userData.deckY *= 1.32;
    rig.position.set(x, 0, z);
    worldPropsGroup.add(rig);
    addItem(rig, 'oilrig', rigB, rig.userData.partMats);
  }
  const bastionSpots = [
    [-34, -48],
    [35, -124],
    [-37, -200],
    [33, -274],
  ];
  for (const [x, z] of bastionSpots) {
    const b = createRadarBastion(mats);
    b.scale.setScalar(1.35);
    b.position.set(x, 0, z);
    worldPropsGroup.add(b);
    addItem(b, 'bastion', bastB);
  }
  spawnCorridorSeaStacks(list, lodSys, mats, bastionSpots);
  return attachLodApi(list, lodSys);
}

const SL_V = /* glsl */ `attribute vec2 aStreakMeta; uniform float uScrollPhase, uStreakLenScale, uYOff; void main(){ float zH = mod(mod(position.z + uScrollPhase * 1.45, 135.0) + 135.0, 135.0) - 125.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position.x, position.y + uYOff, zH - aStreakMeta.y * aStreakMeta.x * uStreakLenScale, 1.0); }`;
const SL_F = /* glsl */ `uniform vec3 uColor; uniform float uOpacity; void main(){ gl_FragColor = vec4(uColor, uOpacity); }`;

/** Single-draw-call peripheral slipstream air streaks animated 100% in the vertex shader. */
export function createSpeedLines(scene, count = 68) {
  const [positions, streakMeta] = [new Float32Array(count * 6), new Float32Array(count * 4)];
  for (let i = 0; i < count; i++) {
    const ang = (i * 2.39996) % (Math.PI * 2);
    const [x, y, z, len] = [
      Math.cos(ang) * (11.5 + ((i * 13) % 19)),
      Math.max(1.4, 8.2 + Math.sin(ang) * (5.5 + ((i * 7) % 9))),
      -((i * 19.3) % 135),
      2.2 + (i % 5) * 0.65,
    ];
    positions.set([x, y, z, x, y, z], i * 6);
    streakMeta.set([len, 0, len, 1], i * 4);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aStreakMeta', new THREE.BufferAttribute(streakMeta, 2));
  const uniforms = mkUniforms({
    uScrollPhase: 0,
    uStreakLenScale: 1,
    uYOff: 0,
    uColor: new THREE.Color(0xd8f1ff),
    uOpacity: 0.22,
  });
  const mat = mkShaderMat(SL_V, SL_F, uniforms, 'speed-lines-gpu-v1', { transparent: true, depthWrite: false });
  mat.opacity = 0.22;
  const lines = Object.assign(new THREE.LineSegments(geo, mat), { frustumCulled: false, visible: false });
  scene.add(lines);
  return { lines, mat, uniforms };
}
