import * as THREE from 'three';
import { bakeAssemblyVertexAO, bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData } from '../graphics/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import { createRadialCollarGeometry } from '../graphics/waterShaders.js';
import {
  buildLoftedHull as loft,
  applyMetricBoxUvs,
  makeIndexedGeo,
  freezeStaticMatrices,
  freezeOne,
  addPart,
  addGroup,
  addMerged,
  addM,
  mergeStaticGeometry,
  sym2,
  mkShaderMat,
  perturbGeo,
  makeScenerySlot,
  pushInstancedSlot,
  attachLodApi,
  box,
  cyl,
  ico,
  oct,
  cone,
} from './loft.js';
import { createSceneryLodSystem } from './sceneryLod.js';

const RX_NEG = [-Math.PI / 2, 0, 0];
const addTagged = (g, geo, mat, id) => {
  const m = addPart(g, geo, mat);
  tagAoEntityUserData(m, id.replace('_ao', ''));
  return m;
};
const finalizeAoGeos = (geos, aoOpts, _size, _gutterPx, id) => {
  const entityId = id.replace('_ao', '');
  bakeAssemblyVertexAO(geos, aoOpts);
  unwrapAoAtlasGeometries(geos, getAoEntityUnwrapOpts(entityId));
  for (const g of geos) tagAoEntityUserData(g, entityId);
  return geos;
};
const perturbCanopy = (geo, amp = 0.22, freq = 0.85) =>
  perturbGeo(geo, (pos, i, x, y, z) => {
    const lobe = 1 + Math.sin(x * freq + y * 1.15) * Math.cos(z * freq - y * 0.9) * amp;
    pos.setXYZ(i, x * lobe, y * (0.92 + lobe * 0.08), z * lobe);
  });

const bakeJungleAO = (g, radius, strength, hemiWeight, groundHeight, groundStrength, skipMaterials) =>
  bakeGroupVertexAO(g, {
    radius,
    strength,
    hemiWeight,
    groundY: 0,
    groundHeight,
    groundStrength,
    ...(skipMaterials ? { skipMaterials } : {}),
  });

function appendPalmCrown(parts, [ox, oy, oz], frondGeo, count = 7, scale = 1.0) {
  const [m, mS, mT] = [
    new THREE.Matrix4(),
    new THREE.Matrix4().makeScale(scale, scale, scale),
    new THREE.Matrix4().makeTranslation(ox, oy, oz),
  ];
  for (let i = 0; i < count; i++)
    parts.push([
      frondGeo,
      new THREE.Matrix4().multiplyMatrices(mT, m.makeRotationY((i / count) * Math.PI * 2 + 0.2)).multiply(mS),
    ]);
}

const buildFrond = () =>
  makeIndexedGeo(
    [
      0, 0, 0, 1.9, 0.64, 0, 1.9, 0.5, -0.58, 1.9, 0.5, 0.58, 3.8, 0.5, 0, 3.8, 0.39, -0.46, 3.8, 0.39, 0.46, 5.9,
      -1.15, 0,
    ],
    [0, 0.5, 0.34, 0.5, 0.34, 0, 0.34, 1, 0.68, 0.5, 0.68, 0, 0.68, 1, 1, 0.5],
    [0, 1, 2, 0, 3, 1, 0, 2, 3, 1, 4, 5, 1, 5, 2, 3, 6, 4, 3, 4, 1, 2, 5, 6, 2, 6, 3, 4, 7, 5, 6, 7, 4, 5, 7, 6]
  );

const WF_V = /* glsl */ `varying vec2 vUv; varying vec3 vNorm; varying float vHorizonDist; void main(){ vUv = uv; vNorm = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vHorizonDist = length(mv.xyz); gl_Position = projectionMatrix * mv; }`;
const WF_F = /* glsl */ `
  uniform float uTime; varying vec2 vUv; varying vec3 vNorm; varying float vHorizonDist;
  float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
  void main() {
    float hFade = 1.0 - smoothstep(240.0, 306.0, vHorizonDist); if (hFade <= 0.002) discard;
    float fall = 1.0 - vUv.y, av = fall * (0.62 + 0.58 * fall), t = uTime;
    float w = vn(vec2(vUv.x * 7.5, av * 3.2 - t * 0.9)) * 0.16;
    float n1 = vn(vec2((vUv.x + w) * 14.0, av * 5.5 - t * 1.95)), n2 = vn(vec2((vUv.x - w * 0.6) * 29.0, av * 11.5 - t * 3.1));
    float rg = smoothstep(0.28, 0.86, n1 * 0.52 + n2 * 0.33 + vn(vec2(vUv.x * 52.0 + n1 * 1.4, av * 19.0 - t * 4.4)) * 0.15);
    float ej = (n1 - 0.5) * 0.08, eF = smoothstep(0.0, 0.11, vUv.x + ej) * (1.0 - smoothstep(0.89, 1.0, vUv.x + ej));
    float aer = clamp(rg * (0.55 + 0.35 * fall) + smoothstep(0.76, 1.0, vUv.y) * (0.48 + 0.36 * n2) + (1.0 - smoothstep(0.0, 0.32, vUv.y)) * (0.58 + 0.42 * n1), 0.0, 1.0);
    float sun = 0.64 + 0.36 * max(dot(normalize(vNorm), normalize(vec3(0.45, 0.72, 0.52))), 0.0);
    vec3 wb = mix(mix(vec3(0.14, 0.44, 0.54), vec3(0.32, 0.72, 0.74), smoothstep(0.2, 0.9, vUv.y) * 0.7 + n1 * 0.3), vec3(0.68, 0.68, 0.56), (1.0 - eF) * 0.25 + n2 * 0.14);
    gl_FragColor = vec4(mix(wb * sun, vec3(0.95, 0.99, 1.0) * (0.86 + 0.14 * sun), aer), clamp((0.56 + aer * 0.40 + n1 * 0.12) * eF, 0.0, 0.95) * hFade);
  }
`;
const createWaterfallMaterial = () =>
  mkShaderMat(WF_V, WF_F, { uTime: { value: 0 } }, 's3-waterfall-chute-v1', {
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

function buildChute(width = 36, height = 14.2, forwardDrop = 22, segX = 12, segY = 10) {
  const [pos, uvs, idx] = [[], [], []];
  for (let iy = 0; iy <= segY; iy++) {
    const [v, t] = [iy / segY, 1 - iy / segY];
    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX;
      pos.push(
        (u - 0.5) * width,
        height * (1 - t * t) - 0.3,
        -forwardDrop * t + Math.sin(u * Math.PI * 5) * 0.45 * t
      );
      uvs.push(u, v);
    }
  }
  for (let iy = 0; iy < segY; iy++)
    for (let ix = 0; ix < segX; ix++) {
      const a = iy * (segX + 1) + ix;
      idx.push(a, a + segX + 1, a + 1, a + 1, a + segX + 1, a + segX + 2);
    }
  return makeIndexedGeo(pos, uvs, idx);
}

function addBankCanopies(g, m, s, hs, umbrella, bush, outerTerrain, isProxy, frond) {
  const deep = [
    [bush, [0, 2, 0]],
    [bush, [-s * 3, 1.7, -4.5]],
    [bush, [s * 2.8, 2.1, 4.5]],
    [umbrella, [s * 2, 11.2 * hs, -1.5]],
  ];
  const mid = [
    [umbrella, [s * 2.2, 15.6 * hs, -1.6]],
    [bush, [-s * 3.2, 3.6, 1.2]],
  ];
  const sun = [[umbrella, [s * 2.2, 17.5 * hs, -1.6]]];
  if (isProxy) {
    const pc = ico(4.2, 0).scale(1.22, 0.28, 1.22);
    deep.push([pc, [-s * 5.2, 11.4 * hs, 2.8]]);
    mid.push([pc, [-s * 3.3, 10.2 * hs, -5.2]]);
    sun.push([pc, [-s * 5.2, 11.8 * hs, 2.8], [0, 0, 0], [0.76, 0.76, 0.76]]);
  } else {
    appendPalmCrown(deep, [-s * 5.2, 11.4 * hs, 2.8], frond, 7, 0.92);
    appendPalmCrown(mid, [-s * 3.3, 10.2 * hs, -5.2], frond, 7, 0.86);
    appendPalmCrown(sun, [-s * 5.2, 11.8 * hs, 2.8], frond, 5, 0.72);
    if (!outerTerrain) {
      appendPalmCrown(mid, [-s * 6, 2.2, -1.5], frond, 6, 0.58);
      appendPalmCrown(sun, [-s * 5.6, 2.5, 3.8], frond, 5, 0.52);
    }
  }
  addMerged(g, deep, m.jungleCanopyDeepMat);
  addMerged(g, mid, m.jungleCanopyMidMat);
  addMerged(g, sun, m.jungleCanopySunMat);
}

function addBankTerrainAndTrunks(g, m, s, hs, outerTerrain, isProxy, frond) {
  const palm = cyl(0.24, 0.48, 12.5 * hs, isProxy ? 4 : 6, 1, isProxy);
  const kapok = cyl(0.68, 1.45, 17.5 * hs, isProxy ? 5 : 7, 1, isProxy);
  if (outerTerrain && m.jungleEarthMat && m.jungleGrassMat) {
    const hill = (isProxy ? ico(9.5, 0) : perturbCanopy(ico(9.5, 0), 0.18, 0.5)).scale(2.4, 0.32, 2.1);
    addM(g, m.jungleEarthMat, [hill, [s * 2, -0.4, 0]]);
    addM(g, m.jungleGrassMat, [hill, [s * 1.5, 0.15, -1.2]]);
  } else if (!isProxy && m.jungleGrassMat) {
    const grass = [];
    appendPalmCrown(grass, [-s * 5.2, 0.8, 2.2], frond, 6, 0.48);
    appendPalmCrown(grass, [-s * 4.8, 0.8, -3.2], frond, 6, 0.44);
    addMerged(g, grass, m.jungleGrassMat);
  }
  const trunks = [
    [kapok, [s * 2.2, 8.5 * hs, -1.5]],
    [palm, [-s * 4.2, 5.8 * hs, 2.2], [0.12, 0, -0.18 * s]],
    [palm, [-s * 2.5, 5.2 * hs, -4.8], [-0.1, 0, -0.14 * s]],
  ];
  if (!isProxy) {
    const root = cyl(0.22, 0.4, 5.2, 5);
    trunks.push(
      [root, [-s * 4.5, 1.8, -2.5], [0.2, 0, 0.38 * s]],
      [root, [-s * 4.9, 1.6, 2.8], [-0.18, 0, 0.34 * s]]
    );
  }
  addMerged(g, trunks, m.jungleTrunkMat);
}

function buildJungleBankCore(m, variant, outerTerrain, isProxy) {
  const g = new THREE.Group();
  const [s, hs, frond] = [variant % 2 === 0 ? 1 : -1, 1 + (variant % 3) * 0.2, isProxy ? null : buildFrond()];
  const umbrella = (isProxy ? ico(6.8, 0) : perturbCanopy(ico(6.8, 1), 0.22, 0.72)).scale(1.55, 0.38, 1.45);
  const bush = (isProxy ? ico(5.2, 0) : perturbCanopy(ico(5.2, outerTerrain ? 0 : 1), 0.25, 0.85)).scale(
    1.3,
    0.56,
    1.35
  );
  addBankTerrainAndTrunks(g, m, s, hs, outerTerrain, isProxy, frond);
  addBankCanopies(g, m, s, hs, umbrella, bush, outerTerrain, isProxy, frond);
  if (!isProxy && m.tropicalFlowerMat) {
    const fl = cone(0.45, 1.35, 5);
    addM(
      g,
      m.tropicalFlowerMat,
      [fl, [-s * 5.8, 2.6, -1.2], [0.2, 0, 0.15]],
      [fl, [-s * 5.4, 2.5, 3.9], [-0.15, 0, -0.2]]
    );
  }
  freezeStaticMatrices(g);
  if (!isProxy) {
    g.userData = { type: 'junglebank', height: 19 * hs };
    bakeJungleAO(g, 6.5, 1.5, 0.48, 3.4, 0.45);
  }
  return g;
}

function buildJungleBankInnerGeos(variant) {
  const [s, hs, frond] = [variant % 2 === 0 ? 1 : -1, 1 + (variant % 3) * 0.2, buildFrond()];
  const umbrella = perturbCanopy(ico(6.8, 1), 0.22, 0.72).scale(1.55, 0.38, 1.45);
  const bush = perturbCanopy(ico(5.2, 1), 0.25, 0.85).scale(1.3, 0.56, 1.35);
  const palm = cyl(0.24, 0.48, 12.5 * hs, 6, 1, false);
  const kapok = cyl(0.68, 1.45, 17.5 * hs, 7, 1, false);
  const root = cyl(0.22, 0.4, 5.2, 5);
  const fl = cone(0.45, 1.35, 5);
  const grass = [];
  appendPalmCrown(grass, [-s * 5.2, 0.8, 2.2], frond, 6, 0.48);
  appendPalmCrown(grass, [-s * 4.8, 0.8, -3.2], frond, 6, 0.44);
  const trunks = [
    [kapok, [s * 2.2, 8.5 * hs, -1.5]],
    [palm, [-s * 4.2, 5.8 * hs, 2.2], [0.12, 0, -0.18 * s]],
    [palm, [-s * 2.5, 5.2 * hs, -4.8], [-0.1, 0, -0.14 * s]],
    [root, [-s * 4.5, 1.8, -2.5], [0.2, 0, 0.38 * s]],
    [root, [-s * 4.9, 1.6, 2.8], [-0.18, 0, 0.34 * s]],
  ];
  const deep = [
    [bush, [0, 2, 0]],
    [bush, [-s * 3, 1.7, -4.5]],
    [bush, [s * 2.8, 2.1, 4.5]],
    [umbrella, [s * 2, 11.2 * hs, -1.5]],
  ];
  const mid = [
    [umbrella, [s * 2.2, 15.6 * hs, -1.6]],
    [bush, [-s * 3.2, 3.6, 1.2]],
  ];
  const sun = [[umbrella, [s * 2.2, 17.5 * hs, -1.6]]];
  appendPalmCrown(deep, [-s * 5.2, 11.4 * hs, 2.8], frond, 7, 0.92);
  appendPalmCrown(mid, [-s * 3.3, 10.2 * hs, -5.2], frond, 7, 0.86);
  appendPalmCrown(sun, [-s * 5.2, 11.8 * hs, 2.8], frond, 5, 0.72);
  appendPalmCrown(mid, [-s * 6, 2.2, -1.5], frond, 6, 0.58);
  appendPalmCrown(sun, [-s * 5.6, 2.5, 3.8], frond, 5, 0.52);
  const geos = [
    mergeStaticGeometry(grass),
    mergeStaticGeometry(trunks),
    mergeStaticGeometry(deep),
    mergeStaticGeometry(mid),
    mergeStaticGeometry(sun),
    mergeStaticGeometry([
      [fl, [-s * 5.8, 2.6, -1.2], [0.2, 0, 0.15]],
      [fl, [-s * 5.4, 2.5, 3.9], [-0.15, 0, -0.2]],
    ]),
  ];
  [frond, umbrella, bush, palm, kapok, root, fl].forEach((x) => x.dispose());
  return geos;
}

let cachedJungleBankGeos = null;
export function getJungleBankBakedAoGeometries() {
  if (cachedJungleBankGeos) return cachedJungleBankGeos;
  const aoOpts = {
    radius: 6.5,
    strength: 1.5,
    hemiWeight: 0.48,
    groundY: 0,
    groundHeight: 3.4,
    groundStrength: 0.45,
  };
  const [v0, v1] = [buildJungleBankInnerGeos(0), buildJungleBankInnerGeos(1)];
  bakeAssemblyVertexAO(v0, aoOpts);
  bakeAssemblyVertexAO(v1, aoOpts);
  const all = [...v0, ...v1];
  unwrapAoAtlasGeometries(all, getAoEntityUnwrapOpts('s3_jungle_bank'));
  for (const g of all) tagAoEntityUserData(g, 's3_jungle_bank');
  cachedJungleBankGeos = all;
  return all;
}

export function createJungleBank(mats, variant = 0, outerTerrain = false) {
  if (outerTerrain || (variant !== 0 && variant !== 1))
    return buildJungleBankCore(mats, variant, outerTerrain, false);
  const g = new THREE.Group();
  const [grassG, trunkG, deepG, midG, sunG, flowerG] = getJungleBankBakedAoGeometries().slice(
    variant * 6,
    variant * 6 + 6
  );
  const id = 's3_jungle_bank';
  if (mats.jungleGrassMat) addTagged(g, grassG, mats.jungleGrassMat, id);
  addTagged(g, trunkG, mats.jungleTrunkMat, id);
  addTagged(g, deepG, mats.jungleCanopyDeepMat, id);
  addTagged(g, midG, mats.jungleCanopyMidMat, id);
  addTagged(g, sunG, mats.jungleCanopySunMat, id);
  if (mats.tropicalFlowerMat) addTagged(g, flowerG, mats.tropicalFlowerMat, id);
  freezeStaticMatrices(g);
  g.userData = { type: 'junglebank', height: 19 * (1 + (variant % 3) * 0.2) };
  return g;
}
export const createJungleBankReflectionProxy = (mats, variant = 0, outerTerrain = false) =>
  buildJungleBankCore(mats, variant, outerTerrain, true);

let cachedFloodedSnagsGeos = null;
export function getFloodedSnagsBakedAoGeometries() {
  if (cachedFloodedSnagsGeos) return cachedFloodedSnagsGeos;
  const [h, br] = [11, cyl(0.08, 0.16, 4.2, 5)];
  const [t1, t2] = [cyl(0.18, 0.56, h, 6), cyl(0.12, 0.36, h * 0.74, 6)];
  const snagGeo = mergeStaticGeometry([
    [t1, [0, h * 0.48, 0], [0.05, 0, -0.06]],
    [t2, [2.1, h * 0.36, -1.4], [-0.08, 0, 0.09]],
    [br, [0.9, h * 0.72, 0.2], [0.2, 0, -0.68]],
    [br, [-0.8, h * 0.6, -0.3], [-0.15, 0, 0.72]],
  ]);
  [t1, t2, br].forEach((x) => x.dispose());
  cachedFloodedSnagsGeos = finalizeAoGeos(
    [snagGeo],
    { radius: 3.5, strength: 1.35, hemiWeight: 0.4, groundY: 0, groundHeight: 2.8, groundStrength: 0.45 },
    128,
    2,
    's3_flooded_snags_ao'
  );
  return cachedFloodedSnagsGeos;
}

/** Petit-Saut style pale flooded dead tree snags standing out of calm river water. */
export function createFloodedSnags(m, variant = 0) {
  const [g, h, col] = [new THREE.Group(), 11 + (variant % 3) * 3.5, createRadialCollarGeometry(0.55, 1.95, 14, 2)];
  if (variant === 0) {
    addTagged(g, getFloodedSnagsBakedAoGeometries()[0], m.jungleSnagMat, 's3_flooded_snags_ao');
    addM(g, m.jungleWaterFoamMat, [col, [0, 0.08, 0], RX_NEG], [col, [2.1, 0.08, -1.4], RX_NEG]);
    g.userData = { type: 'snag', height: h };
    return freezeStaticMatrices(g);
  }
  const br = cyl(0.08, 0.16, 4.2, 5);
  addM(
    g,
    m.jungleSnagMat,
    [cyl(0.18, 0.56, h, 6), [0, h * 0.48, 0], [0.05, 0, -0.06]],
    [cyl(0.12, 0.36, h * 0.74, 6), [2.1, h * 0.36, -1.4], [-0.08, 0, 0.09]],
    [br, [0.9, h * 0.72, 0.2], [0.2, 0, -0.68]],
    [br, [-0.8, h * 0.6, -0.3], [-0.15, 0, 0.72]]
  );
  addM(g, m.jungleWaterFoamMat, [col, [0, 0.08, 0], RX_NEG], [col, [2.1, 0.08, -1.4], RX_NEG]);
  g.userData = { type: 'snag', height: h };
  freezeStaticMatrices(g);
  bakeJungleAO(g, 3.5, 1.35, 0.4, 2.8, 0.45);
  return g;
}

let cachedJungleIsletGeos = null;
export function getJungleIsletBakedAoGeometries() {
  if (cachedJungleIsletGeos) return cachedJungleIsletGeos;
  const bush = perturbCanopy(ico(2.6, 1), 0.24, 0.95).scale(1.25, 0.62, 1.25);
  const earthRaw = perturbCanopy(cyl(4.4, 6, 1.35, 9, 2), 0.16, 0.8);
  const trunkRaw = cyl(0.22, 0.46, 9.6, 6, 1, false);
  const turfRaw = perturbCanopy(cyl(4, 4.9, 0.85, 9, 1), 0.18, 0.9);
  const frond = buildFrond();
  const [turf, deep, mid, sun] = [
    [[turfRaw, [0, 1.15, 0]]],
    [
      [bush, [-1.5, 1.9, 0.8]],
      [bush, [1.6, 1.8, -0.9]],
    ],
    [[bush, [0, 2.5, 0]]],
    [],
  ];
  appendPalmCrown(turf, [0.1, 1.1, 0.2], frond, 6, 0.45);
  appendPalmCrown(deep, [0.8, 9.5, -0.2], frond, 7, 0.78);
  appendPalmCrown(mid, [0.8, 9.9, -0.2], frond, 6, 0.72);
  appendPalmCrown(sun, [0.8, 10.2, -0.2], frond, 5, 0.62);
  const geos = [
    mergeStaticGeometry([[earthRaw, [0, 0.48, 0]]]),
    mergeStaticGeometry([[trunkRaw, [0.3, 4.8, -0.2], [0.06, 0, -0.1]]]),
    mergeStaticGeometry(turf),
    mergeStaticGeometry(deep),
    mergeStaticGeometry(mid),
    mergeStaticGeometry(sun),
  ];
  [bush, earthRaw, trunkRaw, turfRaw, frond].forEach((x) => x.dispose());
  cachedJungleIsletGeos = finalizeAoGeos(
    geos,
    { radius: 4.8, strength: 1.45, hemiWeight: 0.45, groundY: 0, groundHeight: 2.4, groundStrength: 0.44 },
    256,
    3,
    's3_jungle_islet'
  );
  return cachedJungleIsletGeos;
}

function buildJungleIsletCore(m, variant, isProxy) {
  const g = new THREE.Group();
  const earthM = m.isletEarthMat || m.jungleEarthMat;
  const trunkM = m.isletTrunkMat || m.jungleTrunkMat;
  const grassM = m.isletGrassMat || m.jungleGrassMat || m.jungleCanopyMidMat;
  const deepM = m.isletCanopyDeepMat || m.jungleCanopyDeepMat;
  const midM = m.isletCanopyMidMat || m.jungleCanopyMidMat;
  const sunM = m.isletCanopySunMat || m.jungleCanopySunMat;
  if (!isProxy && variant % 2 === 0) {
    const [earthG, trunkG, grassG, deepG, midG, sunG] = getJungleIsletBakedAoGeometries();
    const id = 's3_jungle_islet';
    if (earthM) addTagged(g, earthG, earthM, id);
    addTagged(g, trunkG, trunkM, id);
    addTagged(g, grassG, grassM, id);
    addTagged(g, deepG, deepM, id);
    addTagged(g, midG, midM, id);
    addTagged(g, sunG, sunM, id);
    addPart(g, createRadialCollarGeometry(4.8, 8.8, 18, 2), m.jungleWaterFoamMat, [0, 0.08, 0], RX_NEG);
    g.userData = { type: 'islet', height: 11.2 };
    return freezeStaticMatrices(g);
  }
  const bush = (isProxy ? ico(2.6, 0) : perturbCanopy(ico(2.6, 1), 0.24, 0.95)).scale(1.25, 0.62, 1.25);
  if (earthM)
    addM(g, earthM, [
      isProxy ? cyl(4.4, 6, 1.35, 6, 1) : perturbCanopy(cyl(4.4, 6, 1.35, 9, 2), 0.16, 0.8),
      [0, 0.48, 0],
    ]);
  addM(g, trunkM, [
    cyl(0.22, 0.46, 9.6 + (variant % 2) * 2.5, isProxy ? 4 : 6, 1, isProxy),
    [0.3, 4.8, -0.2],
    [0.06, 0, -0.1],
  ]);
  if (isProxy) {
    addM(
      g,
      deepM,
      [bush, [-1.5, 1.9, 0.8]],
      [bush, [1.6, 1.8, -0.9]],
      [ico(3.4, 0).scale(1.18, 0.28, 1.18), [0.8, 9.6, -0.2]]
    );
    addM(g, grassM, [bush, [0, 2.5, 0]]);
    return freezeStaticMatrices(g);
  }
  const frond = buildFrond();
  const [turf, deep, mid, sun] = [
    [[perturbCanopy(cyl(4, 4.9, 0.85, 9, 1), 0.18, 0.9), [0, 1.15, 0]]],
    [
      [bush, [-1.5, 1.9, 0.8]],
      [bush, [1.6, 1.8, -0.9]],
    ],
    [[bush, [0, 2.5, 0]]],
    [],
  ];
  appendPalmCrown(turf, [0.1, 1.1, 0.2], frond, 6, 0.45);
  appendPalmCrown(deep, [0.8, 9.5, -0.2], frond, 7, 0.78);
  appendPalmCrown(mid, [0.8, 9.9, -0.2], frond, 6, 0.72);
  appendPalmCrown(sun, [0.8, 10.2, -0.2], frond, 5, 0.62);
  addMerged(g, turf, grassM);
  addMerged(g, deep, deepM);
  addMerged(g, mid, midM);
  addMerged(g, sun, sunM);
  addPart(g, createRadialCollarGeometry(4.8, 8.8, 18, 2), m.jungleWaterFoamMat, [0, 0.08, 0], RX_NEG);
  g.userData = { type: 'islet', height: 11.2 };
  freezeStaticMatrices(g);
  bakeJungleAO(g, 4.8, 1.45, 0.45, 2.4, 0.44);
  return g;
}

export const createJungleIslet = (mats, variant = 0) => buildJungleIsletCore(mats, variant, false);
export const createJungleIsletReflectionProxy = (mats, variant = 0) => buildJungleIsletCore(mats, variant, true);

let cachedRiversideCarbetGeos = null;
export function getRiversideCarbetBakedAoGeometries() {
  if (cachedRiversideCarbetGeos) return cachedRiversideCarbetGeos;
  const symZ = (geo, rows) =>
    rows.flatMap(([x, y, z]) => [
      [geo, [x, y, -z]],
      [geo, [x, y, z]],
    ]);
  const earthRaw = perturbCanopy(cyl(4.6, 6.2, 1.4, 8, 1), 0.15, 0.7);
  const grassRaw = perturbCanopy(cyl(4.2, 5.2, 0.7, 8, 1), 0.16, 0.8);
  const frond = buildFrond();
  const bush = [[grassRaw, [-1.4, 1.15, 0]]];
  appendPalmCrown(bush, [-3.4, 1.3, 2.4], frond, 5, 0.42);
  const [stilt, post, slope, win] = [
    cyl(0.16, 0.22, 3.4, 6),
    cyl(0.13, 0.16, 3.2, 6),
    box(3.8, 0.22, 6.6),
    box(0.18, 0.95, 1),
  ];
  const [bDeck, bDock, bWall, bRail, bSide, bCrate] = [
    box(5, 0.3, 5.8),
    box(4, 0.24, 3.8),
    box(3.6, 2.35, 4.4),
    box(0.14, 0.14, 5.2),
    box(3.8, 0.14, 0.14),
    box(0.85, 0.72, 0.85),
  ];
  const [bPorch, ridge, bDoor] = [box(2.6, 0.18, 5.2), cyl(0.14, 0.14, 6.8, 6), box(0.18, 1.85, 1.2)];
  const geos = [
    mergeStaticGeometry([[earthRaw, [-1.4, 0.55, 0]]]),
    mergeStaticGeometry(bush),
    mergeStaticGeometry([
      ...symZ(stilt, [
        [-2.4, 1.1, 2.2],
        [1.3, 1.1, 2.2],
        [4.6, 0.9, 1.6],
      ]),
      ...symZ(post, [
        [-2.4, 3.6, 2.2],
        [1.3, 3.6, 2.2],
        [3.1, 3, 1.6],
      ]),
    ]),
    mergeStaticGeometry([
      [bDeck, [-0.5, 2.05, 0]],
      [bDock, [3.3, 1.72, 0]],
      [bWall, [-0.7, 3.3, 0]],
      [bRail, [1.8, 2.95, 0]],
      ...symZ(bSide, [[3.2, 2.45, 1.75]]),
      [bCrate, [3.2, 2.05, -1.2]],
    ]),
    mergeStaticGeometry([
      [slope, [-2, 4.95, 0], [0, 0, 0.56]],
      [slope, [0.85, 4.95, 0], [0, 0, -0.56]],
      [bPorch, [2.7, 3.85, 0], [0, 0, -0.34]],
      [ridge, [-0.58, 5.85, 0], [Math.PI / 2, 0, 0]],
    ]),
    mergeStaticGeometry([
      [bDoor, [1.18, 3.05, 0.85]],
      [win, [1.18, 3.4, -1.05]],
      [win, [-0.6, 3.35, 2.25], [0, Math.PI / 2, 0]],
    ]),
  ];
  [
    earthRaw,
    grassRaw,
    frond,
    stilt,
    post,
    slope,
    win,
    bDeck,
    bDock,
    bWall,
    bRail,
    bSide,
    bCrate,
    bPorch,
    ridge,
    bDoor,
  ].forEach((x) => x.dispose());
  cachedRiversideCarbetGeos = finalizeAoGeos(
    geos,
    { radius: 4.0, strength: 1.5, hemiWeight: 0.42, groundY: 0, groundHeight: 2.2, groundStrength: 0.44 },
    256,
    3,
    's3_riverside_carbet_ao'
  );
  return cachedRiversideCarbetGeos;
}

/** Guiana/Amazonia wooden stilt hut (carbet / payote) with thatched roof and waterfront timber dock. */
export function createRiversideCarbet(m, variant = 0) {
  const g = new THREE.Group();
  const [earthG, grassG, trunkG, plankG, thatchG, darkG] = getRiversideCarbetBakedAoGeometries();
  const id = 's3_riverside_carbet_ao';
  const earthM = m.carbetEarthMat || m.jungleEarthMat;
  const grassM = m.carbetGrassMat || m.jungleGrassMat || m.jungleCanopyMidMat;
  const trunkM = m.carbetTrunkMat || m.jungleTrunkMat;
  const plankM = m.woodPlankMat || m.jungleTrunkMat;
  const thatchM = m.thatchRoofMat || m.jungleCanopySunMat;
  if (earthM) addTagged(g, earthG, earthM, id);
  addTagged(g, grassG, grassM, id);
  addTagged(g, trunkG, trunkM, id);
  addTagged(g, plankG, plankM, id);
  addTagged(g, thatchG, thatchM, id);
  if (m.cabinDarkMat) addTagged(g, darkG, m.cabinDarkMat, id);
  if (m.cabinLanternMat)
    addM(g, m.cabinLanternMat, [box(0.32, 0.42, 0.32), [2, 3.55, variant % 2 === 0 ? -0.2 : 0.3]]);
  const ring = createRadialCollarGeometry(0.24, 0.95, 12, 2);
  addM(g, m.jungleWaterFoamMat, [ring, [4.6, 0.08, -1.6], RX_NEG], [ring, [4.6, 0.08, 1.6], RX_NEG]);
  g.userData = { type: 'carbet', height: 6.0 };
  return freezeStaticMatrices(g);
}

let cachedRiverRaftGeos = null;
export function getRiverRaftBakedAoGeometries() {
  if (cachedRiverRaftGeos) return cachedRiverRaftGeos;
  const [log, bat, pole, rCan, rBox] = [
    cyl(0.24, 0.27, 7.4, 6),
    box(3.8, 0.16, 0.32),
    cyl(0.07, 0.08, 2.3, 5),
    box(2.7, 0.12, 2.7),
    box(1, 0.72, 1),
  ];
  const raftGeos = [
    mergeStaticGeometry(
      [-3, -2, -1, 0, 1, 2, 3].map((i) => [log, [i * 0.52, 0.22, (i % 2) * 0.22], [Math.PI / 2, 0, 0]])
    ),
    mergeStaticGeometry([
      [bat, [0, 0.46, -2.2]],
      [bat, [0, 0.46, 0]],
      [bat, [0, 0.46, 2.2]],
      ...sym2(pole, [1.2, 1.5, -1.2]),
      ...sym2(pole, [1.2, 1.35, 1.1]),
    ]),
    mergeStaticGeometry([
      [rCan, [0, 2.55, -0.05], [0.08, 0, 0]],
      [rBox, [-0.55, 0.88, 1]],
    ]),
  ];
  const pHull = loft(
    '-4.2 .16 .72 .35 .05 .4 .4; -1.8 .88 .62 .25 -.05 .72 .55; 1.8 .88 .62 .25 -.05 .72 .55; 4.2 .14 .78 .38 .05 .35 .35'
  );
  const [pSeat, pCargo, pOar] = [box(1.15, 0.18, 4.4), box(0.9, 0.55, 1.2), cyl(0.06, 0.07, 4.2, 5)];
  const pirogueGeos = [
    mergeStaticGeometry([[pHull, [0, 0.12, 0]]]),
    mergeStaticGeometry([[pSeat, [0, 0.68, 0]]]),
    mergeStaticGeometry([[pCargo, [0, 0.92, 0.4]]]),
    mergeStaticGeometry([[pOar, [0.4, 1.5, -0.8], [0.22, 0, -0.32]]]),
  ];
  [log, bat, pole, rCan, rBox, pHull, pSeat, pCargo, pOar].forEach((x) => x.dispose());
  const aoOpts = {
    radius: 3.0,
    strength: 1.45,
    hemiWeight: 0.38,
    groundY: 0,
    groundHeight: 1.2,
    groundStrength: 0.4,
  };
  bakeAssemblyVertexAO(raftGeos, aoOpts);
  bakeAssemblyVertexAO(pirogueGeos, aoOpts);
  const all = [...raftGeos, ...pirogueGeos];
  unwrapAoAtlasGeometries(all, getAoEntityUnwrapOpts('s3_river_raft'));
  for (const g of all) tagAoEntityUserData(g, 's3_river_raft');
  cachedRiverRaftGeos = all;
  return all;
}

/** Makeshift Amazonian river watercraft (lashed wooden log raft or dugout pirogue). */
export function createRiverRaft(m, variant = 0) {
  const g = new THREE.Group();
  const isPirogue = variant % 2 === 1;
  const trunk = m.raftTrunkMat || m.jungleTrunkMat;
  const plank = m.raftPlankMat || m.woodPlankMat || m.jungleTrunkMat;
  const roof = m.raftThatchMat || m.thatchRoofMat || plank;
  const dark = m.raftDarkMat || m.cabinDarkMat;
  const geos = getRiverRaftBakedAoGeometries();
  const id = 's3_river_raft_ao';
  if (isPirogue) {
    addTagged(g, geos[3], plank, id);
    if (dark) addTagged(g, geos[4], dark, id);
    addTagged(g, geos[5], roof, id);
    addTagged(g, geos[6], trunk, id);
  } else {
    addTagged(g, geos[0], trunk, id);
    addTagged(g, geos[1], plank, id);
    addTagged(g, geos[2], roof, id);
  }
  addPart(g, createRadialCollarGeometry(1.3, 3.1, 16, 2), m.jungleWaterFoamMat, [0, 0.06, 0], RX_NEG, [1, 2.2, 1]);
  g.userData = { type: 'raft', isPirogue, height: isPirogue ? 2.8 : 2.7 };
  return freezeStaticMatrices(g);
}

let cachedJungleArchGeos = null;
export function getJungleArchBakedAoGeometries() {
  if (cachedJungleArchGeos) return cachedJungleArchGeos;
  const [px, dy] = [17.5, 14.5];
  const bush = perturbCanopy(ico(2.9, 1), 0.24, 0.85).scale(1.3, 0.65, 1.2);
  const [frond, vine, span, pier] = [
    buildFrond(),
    cyl(0.24, 0.12, 7.2, 5),
    loft(`-3.6 38 ${dy + 2.1} ${dy + 1} ${dy} .9 .92; 3.6 38 ${dy + 2.1} ${dy + 1} ${dy} .9 .92`),
    cyl(2.1, 3, dy + 1.2, 8),
  ];
  const deep = [
    ...sym2(bush, [12, dy + 2.4, 0]),
    [vine, [-px + 1.9, dy - 3.2, 0.4]],
    [vine, [px - 1.9, dy - 3, -0.4]],
    [vine, [-5.5, dy - 2.6, 0.5]],
    [vine, [6.5, dy - 2.8, -0.5]],
  ];
  appendPalmCrown(deep, [-15, dy + 2.6, 0], frond, 6, 0.65);
  appendPalmCrown(deep, [15, dy + 2.6, 0], frond, 6, 0.65);
  const archRock = mergeStaticGeometry([[span], ...sym2(pier, [px, dy * 0.5, 0])]);
  applyMetricBoxUvs(archRock, 6.5, 0.04);
  const geos = [
    archRock,
    mergeStaticGeometry(deep),
    mergeStaticGeometry([
      [bush, [-4.5, dy + 2.6, -0.5]],
      [bush, [5, dy + 2.6, 0.5]],
    ]),
    mergeStaticGeometry([[bush, [0, dy + 3.1, 0]]]),
  ];
  [bush, frond, vine, span, pier].forEach((x) => x.dispose());
  cachedJungleArchGeos = finalizeAoGeos(
    geos,
    { radius: 6.5, strength: 1.5, hemiWeight: 0.44, groundY: 0, groundHeight: 3.5, groundStrength: 0.46 },
    256,
    3,
    's3_jungle_arch'
  );
  return cachedJungleArchGeos;
}

/** Overgrown Guiana stone temple / mossy tepui arch crowned with palms and hanging lianas. */
export function createJungleArch(m) {
  const g = new THREE.Group();
  const lod0Root = addGroup(g);
  const [px, dy] = [17.5, 14.5];
  const [rockG, deepG, midG, sunG] = getJungleArchBakedAoGeometries();
  const id = 's3_jungle_arch';
  addTagged(lod0Root, rockG, m.jungleMossRockMat, id);
  addTagged(lod0Root, deepG, m.archCanopyDeepMat || m.jungleCanopyDeepMat, id);
  addTagged(lod0Root, midG, m.archCanopyMidMat || m.jungleCanopyMidMat, id);
  addTagged(lod0Root, sunG, m.archCanopySunMat || m.jungleCanopySunMat, id);
  addMerged(lod0Root, sym2(oct(0.48, 0), [px, dy + 3.2, 2.2]), m.hdrFlareMat);
  addMerged(
    lod0Root,
    sym2(createRadialCollarGeometry(2.65, 5.9, 16, 2), [px, 0.08, 0], RX_NEG),
    m.jungleWaterFoamMat
  );
  freezeStaticMatrices(lod0Root);
  freezeOne(lod0Root);
  g.userData = { type: 'junglearch', lod0Root, pierSpanX: px, deckY: dy, deckHalfZ: 3.6 };
  return g;
}

function buildInstancedMist(mistSpecs, mistMat, radius) {
  const inst = new THREE.InstancedMesh(ico(radius, 1), mistMat, mistSpecs.length);
  const [mat4, pos, quat, sc] = [
    new THREE.Matrix4(),
    new THREE.Vector3(),
    new THREE.Quaternion(),
    new THREE.Vector3(),
  ];
  mistSpecs.forEach((sp, i) =>
    inst.setMatrixAt(
      i,
      mat4.compose(
        pos.set(sp.x, sp.y, sp.z),
        quat,
        sc.set((sp.scale || 1) * 1.35, (sp.scale || 1) * 0.72, (sp.scale || 1) * 1.15)
      )
    )
  );
  inst.instanceMatrix.needsUpdate = true;
  inst.frustumCulled = false;
  return inst;
}

let cachedWaterfallPlateauGeos = null;
export function getWaterfallPlateauBakedAoGeometries() {
  if (cachedWaterfallPlateauGeos) return cachedWaterfallPlateauGeos;
  const h = 14;
  const buttress = perturbCanopy(cyl(4.5, 7.8, h + 1.4, 7, 2), 0.18, 0.5);
  const crown = perturbCanopy(ico(6.4, 1), 0.24, 0.72).scale(1.45, 0.52, 1.35);
  const [cliffWall, cliffBack] = [box(180, h + 1, 22), box(44, h + 0.2, 4)];
  const wfRock = mergeStaticGeometry([
    ...sym2(cliffWall, [108, h * 0.5 - 0.5, -8.5]),
    [cliffBack, [0, h * 0.5 - 0.5, 2]],
    ...sym2(buttress, [21, h * 0.5 - 0.4, -14]),
    ...sym2(buttress, [31, h * 0.5 - 0.6, -18.5]),
  ]);
  applyMetricBoxUvs(wfRock, 9.0, 0.04);
  const geos = [
    wfRock,
    mergeStaticGeometry([
      ...sym2(crown, [24, h + 2.8, -3.5]),
      ...sym2(crown, [40, h + 3.8, -6]),
      ...sym2(crown, [28, 6.2, -19.5]),
    ]),
    mergeStaticGeometry(sym2(crown, [30, h + 4.8, -2.5])),
    mergeStaticGeometry(sym2(crown, [27, h + 5.9, -3.2])),
  ];
  [buttress, crown, cliffWall, cliffBack].forEach((x) => x.dispose());
  cachedWaterfallPlateauGeos = finalizeAoGeos(
    geos,
    { radius: 7.5, strength: 1.4, hemiWeight: 0.44, groundY: 0, groundHeight: 3.8, groundStrength: 0.44 },
    256,
    3,
    's3_waterfall_plateau'
  );
  return cachedWaterfallPlateauGeos;
}

/** Giant Kaieteur-style Guiana plateau escarpment + animated multi-sheet waterfall and Upper Plateau surface. */
export function createWaterfallPlateau(m, oceanMat = null, sharedWfMat = null) {
  const [g, h] = [new THREE.Group(), 14];
  const upperRiverMesh = freezeOne(
    addPart(
      g,
      new THREE.PlaneGeometry(520, 1750, 1, 1),
      oceanMat || new THREE.MeshBasicMaterial({ color: 0x266c8e, side: THREE.DoubleSide }),
      [0, h, 875],
      RX_NEG
    )
  );
  upperRiverMesh.frustumCulled = false;
  const [rockG, deepG, midG, sunG] = getWaterfallPlateauBakedAoGeometries();
  const id = 's3_waterfall_plateau';
  addTagged(g, rockG, m.waterfallRockMat || m.jungleMossRockMat, id);
  addTagged(g, deepG, m.waterfallCanopyDeepMat || m.jungleCanopyDeepMat, id);
  addTagged(g, midG, m.waterfallCanopyMidMat || m.jungleCanopyMidMat, id);
  addTagged(g, sunG, m.waterfallCanopySunMat || m.jungleCanopySunMat, id);
  const waterfallMat = sharedWfMat || createWaterfallMaterial();
  addM(g, waterfallMat, [buildChute(36, h + 0.2, 22)], ...sym2(buildChute(14, h + 0.2, 19, 8, 8), [10, 0, -0.5]));
  addM(
    g,
    m.jungleWaterFoamMat,
    [createRadialCollarGeometry(5, 29, 26, 2).scale(1.25, 0.65, 1), [0, 0.16, -22], RX_NEG],
    [new THREE.PlaneGeometry(38, 5.5), [0, h + 0.14, 1.2], RX_NEG]
  );
  const mistSpecs = Array.from({ length: 8 }, (_, i) => ({
    x: -17 + (i / 7) * 34,
    y: 2 + (i % 3) * 0.9,
    z: -21.5 - (i % 2) * 1.8,
    scale: 0.95 + (i % 3) * 0.14,
  }));
  const mistInst = buildInstancedMist(mistSpecs, m.jungleMistMat, 4.4);
  g.add(mistInst);
  g.userData = { type: 'waterfall', plateauHeight: h, waterfallMat, mistInst, mistSpecs, upperRiverMesh };
  freezeStaticMatrices(g, [mistInst]);
  return g;
}

/** Distant monumental Guiana waterfall backdrop framing the Level 3 Mecha-Boa Boss arena. */
export function createBossWaterfallBackdrop(m, sharedWfMat = null) {
  const g = addGroup(null, [0, 0, -148]);
  g.visible = false;
  const h = 34;
  const buttress = perturbCanopy(cyl(7.5, 12.5, h + 1.5, 7, 2), 0.22, 0.35);
  const ledge = perturbCanopy(box(28, 11, 14, 3, 2, 2), 0.18, 0.4);
  const crown = perturbCanopy(ico(7.2, 1), 0.24, 0.65).scale(1.5, 0.48, 1.35);
  addM(
    g,
    m.jungleMossRockMat,
    ...sym2(box(120, h, 14), [82, h * 0.5 - 1, 0]),
    [box(58, h, 8), [0, h * 0.5 - 1, -2]],
    ...sym2(buttress, [25, h * 0.5 - 1, 6.2]),
    ...sym2(buttress, [46, h * 0.46, 8.5]),
    [ledge, [-35, 16, 8.2]],
    [ledge, [35, 14, 8.2]]
  );
  addM(
    g,
    m.jungleCanopyDeepMat,
    ...sym2(crown, [34, h + 2.5, 2]),
    ...sym2(crown, [56, h + 3.5, 1]),
    [crown, [-34, 21.5, 9.5]],
    [crown, [34, 19.5, 9.5]]
  );
  addMerged(g, sym2(crown, [38, h + 4.8, 2.5]), m.jungleCanopySunMat);
  const waterfallMat = sharedWfMat || createWaterfallMaterial();
  addM(
    g,
    waterfallMat,
    [buildChute(44, h + 0.4, -9.5), [0, 0, 2]],
    ...sym2(buildChute(15, h * 0.86, -7.2, 8, 8), [16, 0, 3.8])
  );
  addPart(
    g,
    createRadialCollarGeometry(7, 30, 22, 2),
    m.jungleWaterFoamMat,
    [0, 0.16, 11.5],
    RX_NEG,
    [1.2, 0.5, 1]
  );
  const mistSpecs = Array.from({ length: 6 }, (_, i) => ({
    x: -17 + (i / 5) * 34,
    y: 2.2 + (i % 2) * 1.1,
    z: 11.4 + (i % 2) * 1.4,
    scale: 1 + (i % 3) * 0.16,
  }));
  const mistInst = buildInstancedMist(mistSpecs, m.jungleMistMat, 5);
  g.add(mistInst);
  g.userData = { type: 'bossbackdrop', waterfallMat, mistInst, mistSpecs };
  freezeStaticMatrices(g, [mistInst]);
  bakeJungleAO(g, 8.5, 1.35, 0.42, 4.0, 0.42);
  return g;
}

/** Populates the Level 3 Guiana/Amazonia corridor using instanced LOD0/LOD1 batches. */
export function spawnJungleScenery(worldPropsGroup, mats, oceanMat = null, gpuManager = null) {
  const [list, lodSys] = [[], createSceneryLodSystem(worldPropsGroup)];
  const withRefl = (tpl, cap, refl) =>
    Object.assign(lodSys.registerInstancedGroup(tpl, cap), { reflectionTemplateGroup: refl });
  const b = {
    inner: [0, 1].map((v) =>
      withRefl(createJungleBank(mats, v, false), 12, createJungleBankReflectionProxy(mats, v, false))
    ),
    outer: [1, 2].map((v) =>
      withRefl(createJungleBank(mats, v, true), 6, createJungleBankReflectionProxy(mats, v, true))
    ),
    carbet: lodSys.registerInstancedGroup(createRiversideCarbet(mats, 0), 6),
    raft: [0, 1].map((v) => lodSys.registerInstancedGroup(createRiverRaft(mats, v), 3)),
    islet: withRefl(createJungleIslet(mats, 0), 5, createJungleIsletReflectionProxy(mats, 0)),
    snag: lodSys.registerInstancedGroup(createFloodedSnags(mats, 0), 5),
    arch: lodSys.registerHeroHorizonGroup(createJungleArch(mats), 2),
  };
  const pushInst = (batch, x, z, kind, sc, rotY, ud) =>
    pushInstancedSlot(list, batch, x, 14, z, kind, sc, rotY, ud);
  const pushHero = (mesh, y, z, kind, batch = null) => {
    mesh.position.set(0, y, z);
    mesh.visible = false;
    worldPropsGroup.add(mesh);
    const item = makeScenerySlot(mesh, kind);
    list.push(item);
    if (batch) batch.slots.push(item);
  };
  const [tau, side] = [Math.PI * 2, (i) => (i % 2 === 0 ? -1 : 1)];
  for (let i = 0; i < 24; i++)
    pushInst(b.inner[i % 2], side(i) * (30 + ((i * 5) % 9)), -18 - i * 14, 'junglebank', 1.3, (i * 0.85) % tau, {
      type: 'junglebank',
    });
  for (let i = 0; i < 12; i++)
    pushInst(b.outer[i % 2], side(i) * (56 + ((i * 7) % 14)), -25 - i * 28, 'junglebank', 1.68, (i * 1.3) % tau, {
      type: 'junglebank',
    });
  for (let i = 0; i < 6; i++) {
    const s = side(i);
    pushInst(b.carbet, s * (21 + (i % 2) * 1.8), -40 - i * 54, 'carbet', 1.2, s < 0 ? 0.22 : Math.PI - 0.22, {
      type: 'carbet',
      height: 6,
    });
  }
  for (let i = 0; i < 6; i++) {
    const [s, isPirogue] = [side(i), i % 2 === 1];
    pushInst(
      b.raft[i % 2],
      s * (7.2 + ((i * 3) % 5)),
      -28 - i * 54,
      'raft',
      1.32,
      s * 0.22 + ((i % 3) - 1) * 0.2,
      { type: 'raft', isPirogue, height: isPirogue ? 2.8 : 2.7 }
    );
  }
  for (let i = 0; i < 5; i++)
    pushInst(b.islet, side(i) * (16 + ((i * 4) % 7)), -58 - i * 62, 'islet', 1.18, (i * 1.2) % tau, {
      type: 'islet',
      height: 11.2,
    });
  for (let i = 0; i < 5; i++)
    pushInst(b.snag, side(i) * (13 + ((i * 3) % 6)), -74 - i * 58, 'snag', 1.16, (i * 0.95) % tau, {
      type: 'snag',
      height: 11 + (i % 3) * 3.5,
    });
  for (const az of [-115, -265]) pushHero(createJungleArch(mats), 14, az, 'junglearch', b.arch);
  const wfMat = gpuManager?.getOrCreateMaterial
    ? gpuManager.getOrCreateMaterial('s3-waterfall-chute-v1', createWaterfallMaterial, {
        owner: 'sceneryS3',
        scope: 'sector-3',
      })
    : createWaterfallMaterial();
  pushHero(createWaterfallPlateau(mats, oceanMat, wfMat), 0, -1480, 'waterfall');
  list.waterfallRig = list[list.length - 1];
  list.bossBackdrop = createBossWaterfallBackdrop(mats, wfMat);
  worldPropsGroup.add(list.bossBackdrop);
  return attachLodApi(list, lodSys);
}
