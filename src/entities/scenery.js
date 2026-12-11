import * as THREE from 'three';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { applyAmbientOcclusion, applyHorizonDissolve } from '../graphics/materials.js';
import { bakeAssemblyVertexAO, bakeGroupVertexAO } from '../graphics/aoBaker.js';
import { createRadialCollarGeometry } from '../graphics/waterShaders.js';
import {
  buildLoftedHull as loft,
  applyMetricBoxUvs,
  mergeColoredGeometry,
  mergeStaticParts,
  freezeStaticMatrices,
  freezeOne,
  addPart,
  addGroup,
  mkShaderMat,
  perturbGeo,
  makeScenerySlot,
  pushInstancedSlot,
  attachLodApi,
  mkUniforms,
  box,
  cyl,
  ico,
  oct,
  tor,
  sph,
  cone,
} from './loft.js';
import { createSceneryLodSystem } from './sceneryLod.js';

const RX_NEG = [-Math.PI / 2, 0, 0];
const bakeSceneryAO = (g, radius, strength, hemiWeight, groundHeight, groundStrength, skipMaterials) =>
  bakeGroupVertexAO(g, {
    radius,
    strength,
    hemiWeight,
    groundY: 0,
    groundHeight,
    groundStrength,
    ...(skipMaterials ? { skipMaterials } : {}),
  });
function createSoftSmokeMaterial() {
  const mat = new THREE.MeshStandardMaterial({
    color: 0x262c34,
    roughness: 0.96,
    metalness: 0,
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSmkN,vSmkV;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvSmkN=normalize(normalMatrix*normal);vSmkV=mvPosition.xyz;'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSmkN,vSmkV;')
      .replace(
        '#include <dithering_fragment>',
        'float _sf=smoothstep(0.12,0.82,abs(dot(normalize(vSmkN),normalize(-vSmkV))));gl_FragColor.a*=_sf*_sf;\n#include <dithering_fragment>'
      );
  };
  mat.customProgramCacheKey = () => 'oilrig-soft-smoke-v1';
  return mat;
}

const sharedSmokeMat = createSoftSmokeMaterial();

const OILRIG_PAL = {
  concrete: 0xd6dfe8,
  caisson: 0x33404e,
  hullRed: 0xc83228,
  steelDark: 0x26313e,
  cabinWhite: 0xeaf0f6,
  windowDark: 0x16202b,
  safetyYellow: 0xe8ac18,
};
const _strutUp = new THREE.Vector3(0, 1, 0);
const _strutDir = new THREE.Vector3();
const _strutQuat = new THREE.Quaternion();
const _strutEuler = new THREE.Euler();

function pushStrut(parts, p0, p1, radius, hex, segs = 4) {
  _strutDir.set(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  const len = _strutDir.length();
  if (len < 0.001) return;
  _strutQuat.setFromUnitVectors(_strutUp, _strutDir.divideScalar(len));
  _strutEuler.setFromQuaternion(_strutQuat);
  parts.push([
    cyl(radius, radius, len, segs, 1, true),
    hex,
    [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5, (p0[2] + p1[2]) * 0.5],
    [_strutEuler.x, _strutEuler.y, _strutEuler.z],
  ]);
}

export const OILRIG_LAYOUTS = Object.freeze([
  {
    cabin: [-5.1, -0.5],
    derrick: [0.4, 1.8],
    tanks: [
      [5.3, -5.2],
      [5.3, 0.4],
    ],
    crane: [6.4, 6.6, 1],
    flare: [-6.8, 5.8, -1],
    helipad: [-5.6, -7.8],
  },
  {
    cabin: [5.1, -0.5],
    derrick: [-0.4, 1.8],
    tanks: [
      [-5.3, -5.2],
      [-5.3, 0.4],
    ],
    crane: [-6.4, 6.6, -1],
    flare: [6.8, 5.8, 1],
    helipad: [5.6, -7.8],
  },
  {
    cabin: [-5.2, 2.6],
    derrick: [0.0, -5.8],
    tanks: [
      [5.3, -5.6],
      [5.3, 0.2],
    ],
    crane: [-6.4, -6.8, -1],
    flare: [-6.8, 8.2, -1],
    helipad: [4.6, 7.4],
  },
  {
    cabin: [5.2, 2.6],
    derrick: [0.0, -5.8],
    tanks: [
      [-5.3, -5.6],
      [-5.3, 0.2],
    ],
    crane: [6.4, -6.8, 1],
    flare: [6.8, 8.2, 1],
    helipad: [-4.6, 7.4],
  },
]);

function computePartsBounds(partList) {
  const b = new THREE.Box3();
  const v = new THREE.Vector3();
  const mat = new THREE.Matrix4();
  const eul = new THREE.Euler();
  const quat = new THREE.Quaternion();
  const posV = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  for (const [geo, , pos, rot] of partList) {
    posV.set(pos ? pos[0] : 0, pos ? pos[1] : 0, pos ? pos[2] : 0);
    if (rot) quat.setFromEuler(eul.set(rot[0], rot[1], rot[2]));
    else quat.identity();
    mat.compose(posV, quat, one);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) b.expandByPoint(v.fromBufferAttribute(p, i).applyMatrix4(mat));
  }
  return b;
}

function pushDerrickLattice(parts, cx, baseY, cz, redHex) {
  const [h, r0, r1] = [15.8, 1.75, 0.62];
  const signs = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  const cornerAt = (t, i) => {
    const r = r0 + (r1 - r0) * t;
    return [cx + signs[i][0] * r, baseY + h * t, cz + signs[i][1] * r];
  };
  for (let i = 0; i < 4; i++) pushStrut(parts, cornerAt(0, i), cornerAt(1, i), 0.16, redHex, 4);
  const levels = [0.02, 0.35, 0.68, 1.0];
  for (let lv = 1; lv < levels.length; lv++) {
    const [tPrev, tCur] = [levels[lv - 1], levels[lv]];
    for (let i = 0; i < 4; i++) {
      const ni = (i + 1) % 4;
      pushStrut(parts, cornerAt(tCur, i), cornerAt(tCur, ni), 0.11, redHex, 4);
      const diagA = lv % 2 === 0 ? cornerAt(tPrev, i) : cornerAt(tPrev, ni);
      const diagB = lv % 2 === 0 ? cornerAt(tCur, ni) : cornerAt(tCur, i);
      pushStrut(parts, diagA, diagB, 0.08, OILRIG_PAL.steelDark, 4);
    }
  }
  parts.push([box(1.55, 0.45, 1.55), redHex, [cx, baseY + h + 0.15, cz]]);
}

let sharedOilRigGeos = null;

function buildSharedModuleGeo(partList, tileMeters = 4.0) {
  const geo = applyMetricBoxUvs(mergeColoredGeometry(partList), tileMeters, 0.04);
  bakeAssemblyVertexAO([geo], {
    radius: 4.5,
    strength: 1.35,
    hemiWeight: 0.42,
    groundY: 0,
    groundHeight: 2.2,
    groundStrength: 0.35,
  });
  geo.computeBoundingBox();
  return geo;
}

function getOilRigPartGeos() {
  if (sharedOilRigGeos) return sharedOilRigGeos;
  const [legSpanX, legSpanZ, deckY, red] = [10.5, 7.5, 12.2, OILRIG_PAL.hullRed];
  const [leg, caisson, collar, brace] = [
    cyl(0.95, 1.15, deckY + 1, 10, 1, true),
    cyl(1.55, 1.85, 2.2, 10),
    createRadialCollarGeometry(1.6, 4.1, 18, 2),
    cyl(0.18, 0.18, 17.2, 6, 1, true),
  ];
  const [baseParts, deckParts, collars] = [[], [], []];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const [lx, lz] = [sx * legSpanX, sz * legSpanZ];
      baseParts.push(
        [leg, OILRIG_PAL.concrete, [lx, deckY * 0.5 - 0.2, lz]],
        [caisson, OILRIG_PAL.caisson, [lx, 0.8, lz]]
      );
      collars.push([collar, [lx, 0.08, lz], RX_NEG]);
    }
    baseParts.push(
      [brace, OILRIG_PAL.steelDark, [sx * legSpanX, deckY * 0.5, 0], [0.68, 0, 0]],
      [brace, OILRIG_PAL.steelDark, [sx * legSpanX, deckY * 0.5, 0], [-0.68, 0, 0]]
    );
  }
  deckParts.push(
    [
      loft(
        `-9.5 13 ${deckY + 1.48} ${deckY + 0.8} ${deckY} .88 .88; 9.5 13 ${deckY + 1.48} ${deckY + 0.8} ${deckY} .88 .88`
      ),
      red,
    ],
    [box(22.6, 0.08, 16.6), OILRIG_PAL.steelDark, [0, deckY + 1.46, 0]]
  );
  const derrickParts = [];
  pushDerrickLattice(derrickParts, 0, 0, 0, red);
  const craneParts = [
    [cyl(0.85, 1.05, 2.0, 8, 1, true), OILRIG_PAL.safetyYellow, [0, 0.92, 0]],
    [box(1.9, 1.4, 1.9), OILRIG_PAL.safetyYellow, [0, 2.57, 0]],
    [box(2.0, 0.52, 1.4), OILRIG_PAL.windowDark, [0, 2.77, 0]],
  ];
  pushStrut(craneParts, [0.6, 2.72, 0], [6.4, 12.82, 0], 0.24, OILRIG_PAL.steelDark, 6);
  const flareParts = [
    [cyl(0.42, 0.58, 3.2, 6, 1, true), OILRIG_PAL.steelDark, [0, 1.52, 0]],
    [cyl(0.36, 0.24, 0.7, 6), red, [5.56, 12.64, 0], [0, 0, -0.52]],
  ];
  pushStrut(flareParts, [0, 2.92, 0], [5.56, 12.64, 0], 0.22, OILRIG_PAL.steelDark, 6);

  const deckGeo = buildSharedModuleGeo([...baseParts, ...deckParts]);
  const deckOnlyBox = computePartsBounds(deckParts);
  const collarGeo = mergeStaticParts(collars, null).geometry;
  collarGeo.computeBoundingBox();

  sharedOilRigGeos = {
    baseHull: deckGeo,
    deckOnlyBox,
    derrick: buildSharedModuleGeo(derrickParts),
    cabin: buildSharedModuleGeo([
      [box(4.2, 2.42, 5.8), OILRIG_PAL.cabinWhite, [0, 1.23, 0]],
      [box(4.32, 0.52, 5.1), OILRIG_PAL.windowDark, [0, 1.66, 0]],
      [box(3.4, 2.1, 4.0), OILRIG_PAL.cabinWhite, [0, 3.5, 0]],
      [box(3.52, 0.58, 3.4), OILRIG_PAL.windowDark, [0, 3.7, 0]],
      [box(3.65, 0.28, 4.25), red, [0, 4.7, 0]],
      [cyl(0.48, 0.58, 0.65, 8), OILRIG_PAL.cabinWhite, [0, 5.17, 0]],
      [cyl(0.08, 0.1, 2.2, 6), red, [0, 6.4, 0]],
    ]),
    tank: buildSharedModuleGeo([
      [sph(2.1, 10, 7), OILRIG_PAL.cabinWhite, [0, 2.02, 0]],
      [cyl(1.45, 1.75, 0.7, 8, 1, true), OILRIG_PAL.steelDark, [0, 0.07, 0]],
      [tor(2.12, 0.08, 4, 12), red, [0, 2.02, 0], RX_NEG],
    ]),
    crane: buildSharedModuleGeo(craneParts),
    flareBoom: buildSharedModuleGeo(flareParts),
    helipad: buildSharedModuleGeo([
      [cyl(0.65, 0.85, 3.85, 6, 1, true), OILRIG_PAL.steelDark, [0, 1.82, 0]],
      [cyl(3.8, 3.6, 0.36, 8), OILRIG_PAL.steelDark, [0, 3.77, 0]],
      [tor(2.4, 0.14, 4, 14), OILRIG_PAL.safetyYellow, [0, 4.0, 0], RX_NEG],
      [box(0.34, 0.06, 2.2), OILRIG_PAL.safetyYellow, [-0.7, 4.0, 0]],
      [box(0.34, 0.06, 2.2), OILRIG_PAL.safetyYellow, [0.7, 4.0, 0]],
      [box(1.04, 0.06, 0.34), OILRIG_PAL.safetyYellow, [0, 4.0, 0]],
    ]),
    collars: collarGeo,
  };
  return sharedOilRigGeos;
}

const mkMat4 = (x, y, z, rotY = 0) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromAxisAngle(_strutUp, rotY),
    new THREE.Vector3(1, 1, 1)
  );

function buildOilRigPlacements(lay, deckY) {
  const y0 = deckY + 1.51;
  const [flX, flZ, flDir] = lay.flare;
  const [crX, crZ, crDir] = lay.crane;
  const [derX, derZ] = lay.derrick;
  const flamePos = [flX + flDir * 5.75, deckY + 15.85, flZ];
  return {
    parts: [
      { key: 'baseHull', geoKey: 'baseHull', mat4: mkMat4(0, 0, 0), support: null },
      { key: 'derrick', geoKey: 'derrick', mat4: mkMat4(derX, y0, derZ), support: 'deck' },
      { key: 'cabin', geoKey: 'cabin', mat4: mkMat4(lay.cabin[0], y0, lay.cabin[1]), support: 'deck' },
      { key: 'tankA', geoKey: 'tank', mat4: mkMat4(lay.tanks[0][0], y0, lay.tanks[0][1]), support: 'deck' },
      { key: 'tankB', geoKey: 'tank', mat4: mkMat4(lay.tanks[1][0], y0, lay.tanks[1][1]), support: 'deck' },
      { key: 'crane', geoKey: 'crane', mat4: mkMat4(crX, y0, crZ, crDir < 0 ? Math.PI : 0), support: 'deck' },
      {
        key: 'flareBoom',
        geoKey: 'flareBoom',
        mat4: mkMat4(flX, y0, flZ, flDir < 0 ? Math.PI : 0),
        support: 'deck',
      },
      { key: 'helipad', geoKey: 'helipad', mat4: mkMat4(lay.helipad[0], y0, lay.helipad[1]), support: 'deck' },
      { key: 'collars', geoKey: 'collars', mat4: mkMat4(0, 0, 0), support: null, isCollar: true },
    ],
    flamePos,
    strobePos: [derX, deckY + 17.75, derZ],
    smokePos: [flamePos[0], deckY + 17.4, flZ],
  };
}

export function createOffshoreOilRig(m, variant = 0, { instancedStatic = false } = {}) {
  const lay =
    OILRIG_LAYOUTS[(((variant | 0) % OILRIG_LAYOUTS.length) + OILRIG_LAYOUTS.length) % OILRIG_LAYOUTS.length];
  const geos = getOilRigPartGeos();
  const rig = new THREE.Group();
  const lod0Root = addGroup(rig);
  const [legSpanX, legSpanZ, deckY] = [10.5, 7.5, 12.2];
  const { parts, flamePos, strobePos, smokePos } = buildOilRigPlacements(lay, deckY);
  const rigMat = m.oilRigMat || m.reliefArmorMat;
  const partMats = [];
  const moduleBounds = { deck: { support: null, box: geos.deckOnlyBox.clone() } };

  for (const p of parts) {
    partMats.push(p.mat4);
    const geo = geos[p.geoKey];
    if (p.support) moduleBounds[p.key] = { support: p.support, box: geo.boundingBox.clone().applyMatrix4(p.mat4) };
    if (!instancedStatic) {
      const mesh = new THREE.Mesh(geo, p.isCollar ? m.foamCollarMat : rigMat);
      p.mat4.decompose(mesh.position, mesh.quaternion, mesh.scale);
      lod0Root.add(mesh);
    }
  }

  const flareFlame = addPart(lod0Root, cone(0.95, 3.4, 8), m.hdrFlareMat, flamePos);
  const strobe = addPart(lod0Root, oct(0.42, 0), m.hdrStrobeMat, strobePos);
  const smokeGroup = addGroup(lod0Root, smokePos);
  const puffs = [0, 1, 2, 3].map((i) =>
    addPart(smokeGroup, ico(1.05 + i * 0.34, 1), sharedSmokeMat, [i * 0.65, i * 2.1, 0])
  );
  freezeStaticMatrices(lod0Root, [flareFlame, strobe, smokeGroup]);
  freezeOne(lod0Root);
  moduleBounds.flareFlame = {
    support: 'flareBoom',
    box: computePartsBounds([[flareFlame.geometry, 0, flamePos]]),
  };
  moduleBounds.strobe = { support: 'derrick', box: computePartsBounds([[strobe.geometry, 0, strobePos]]) };
  rig.userData = {
    type: 'oilrig',
    variant,
    lod0Root,
    flareFlame,
    strobe,
    puffs,
    legSpanX,
    legSpanZ,
    deckY,
    partMats,
    moduleBounds,
  };
  return rig;
}

export function createRadarBastion(m) {
  const g = new THREE.Group();
  const lod0Root = addGroup(g);
  addPart(lod0Root, loft('-5.5 5.5 8.5 4.5 -.5 .75 .85; 5.5 5.5 8.5 4.5 -.5 .75 .85'), m.reliefArmorMat);
  addPart(lod0Root, loft('-2.8 2.6 16.5 12.5 8.2 .7; 2.8 2.6 16.5 12.5 8.2 .7'), m.yellowModuleMat);
  const radarDish = addGroup(lod0Root, [0, 18.2, 0]);
  freezeOne(addPart(radarDish, cyl(3.2, 0.8, 1.2, 12), m.reliefArmorMat, null, [0.8, 0, 0]));
  addPart(lod0Root, createRadialCollarGeometry(5.1, 10.6, 22, 2), m.foamCollarMat, [0, 0.08, 0], RX_NEG);
  freezeStaticMatrices(lod0Root, [radarDish]);
  freezeOne(lod0Root);
  bakeSceneryAO(lod0Root, 4.8, 1.45, 0.4, 3, 0.44);
  g.userData = { type: 'bastion', lod0Root, radarDish };
  return g;
}

function sculptSeaStackRock(rTop, rBot, h, radSegs, hSegs, seed) {
  const halfH = h * 0.5;
  const angDist = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
  return perturbGeo(cyl(rTop, rBot, h, radSegs, hSegs), (pos, i, vx, vy, vz) => {
    const t = Math.max(0, Math.min(1, (vy + halfH) / h));
    const ang = Math.atan2(vz, vx);
    const colFacet =
      Math.sin(ang * 3 + seed) * 0.19 +
      Math.cos(ang * 5 - seed * 1.7 + t * 1.8) * 0.12 +
      Math.sin(ang * 7 + t * 3.4) * 0.06;
    const step = Math.floor(t * 5.2 + Math.sin(ang * 2 + seed) * 0.4) / 5.2;
    const terrace = (step - t) * 0.28 + Math.sin(vy * 0.9 + Math.cos(ang * 2 + seed) * 1.4) * 0.07;
    const dBut = angDist(ang, seed * 0.7 + 0.4);
    const buttress = Math.exp(-(dBut * dBut) / 0.52 - ((t - 0.34) * (t - 0.34)) / 0.09) * 0.62;
    const dSh = angDist(ang, seed * 0.7 - 2.1);
    const shelf = Math.exp(-(dSh * dSh) / 0.72 - (t * t) / 0.065) * 0.48;
    const bell = 1 + (1 - t) * (1 - t) * 0.24;
    const taperWave = bell + (colFacet + terrace) * (0.5 + 0.5 * (1 - t * 0.35)) + buttress + shelf;
    const leanX = Math.sin(seed + t * 1.8) * rBot * 0.18 * t;
    const leanZ = Math.cos(seed * 1.3 + t * 1.5) * rBot * 0.15 * t;
    const crestDy =
      t > 0.84
        ? (Math.sin(ang * 2 + seed * 1.9) * 1.45 + Math.cos(ang * 3 - seed) * 0.75) * ((t - 0.84) / 0.16)
        : 0;
    pos.setXYZ(i, vx * taperWave + leanX, vy + crestDy, vz * taperWave + leanZ);
  });
}

function paintCoastalRockColors(geo, maxH) {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const [vx, vy, vz] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    const ny = norm ? norm.getY(i) : 0;
    const hN = Math.max(0, Math.min(1, vy / Math.max(1, maxH)));
    const wet = Math.max(0, Math.min(1, 1 - vy / 2.8));
    const ledge = Math.max(0, Math.min(1, (ny - 0.35) * 1.8));
    const macro = 0.88 + 0.12 * Math.sin(vx * 0.45 + vy * 0.32 - vz * 0.41);
    let r = (0.78 + hN * 0.14 + ledge * 0.16) * macro;
    let g = (0.81 + hN * 0.13 + ledge * 0.14) * macro;
    let b = (0.85 + hN * 0.08 + ledge * 0.06) * macro;
    if (wet > 0) {
      r *= 1 - wet * 0.44;
      g *= 1 - wet * 0.36;
      b *= 1 - wet * 0.4;
    }
    const o = i * 3;
    col[o] = Math.min(1, r);
    col[o + 1] = Math.min(1, g);
    col[o + 2] = Math.min(1, b);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

export function createSeaStack(m, tall = true) {
  const [g, h, w, seed] = [new THREE.Group(), tall ? 22 : 14, tall ? 4.8 : 6.2, tall ? 1.1 : 2.9];
  const rawGeo = sculptSeaStackRock(w * 0.24, w * 1.06, h + 1.2, 16, 10, seed);
  rawGeo.translate(0, h * 0.48, 0);
  rawGeo.computeVertexNormals();
  const stackGeo = rawGeo.toNonIndexed();
  rawGeo.dispose();
  applyMetricBoxUvs(stackGeo, 4.5, 0.04);
  paintCoastalRockColors(stackGeo, h);
  addPart(g, stackGeo, m.reliefRockMat);
  addPart(g, createRadialCollarGeometry(w * 0.96, w * 2.55, 20, 2), m.foamCollarMat, [0, 0.08, 0], RX_NEG);
  g.userData = { type: 'seastack', radius: w * 0.85, height: h };
  freezeStaticMatrices(g);
  bakeSceneryAO(g, 4.5, 1.45, 0.44, 3.6, 0.48);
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

/** Evaluates normalized [0..1] player approach & activation-alignment proximity for a G-Ring. */
export function computeRingProximity(ringPos, shipPos) {
  if (!ringPos || !shipPos) return 0;
  const dz = shipPos.z - ringPos.z;
  if (dz < -6 || dz > 76) return 0;
  const [dx, dy] = [ringPos.x - shipPos.x, ringPos.y - shipPos.y];
  const dF = Math.max(0, Math.min(1, (72 - Math.hypot(dx, dy, dz)) / 62));
  const aF = 0.35 + 0.65 * Math.max(0, Math.min(1, (16 - Math.hypot(dx, dy)) / 11.5));
  return Math.max(0, Math.min(1, dF * aF));
}

function getGRingShared() {
  if (gRingShared) return gRingShared;
  const torusGeo = tor(3.3, 0.34, 18, 44);
  const uv = torusGeo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 8, uv.getY(i));
  bakeAssemblyVertexAO([torusGeo], { radius: 1.6, strength: 0.95, hemiWeight: 0.38 });
  const rMat = (color, emissive, emissiveIntensity, metalness, envMapIntensity) =>
    applyHorizonDissolve(
      applyAmbientOcclusion(
        new THREE.MeshStandardMaterial({
          color,
          emissive,
          emissiveIntensity,
          roughness: 0.16,
          metalness,
          envMapIntensity,
        })
      )
    );
  return (gRingShared = {
    torusGeo,
    innerGeo: tor(2.86, 0.1, 10, 32),
    fieldGeo: new THREE.CircleGeometry(2.86, 32),
    stdMat: rMat(0xffd24c, 0x995800, 0.34, 0.94, 1.85),
    upgMat: rMat(0x4ee0ff, 0x0b6b9e, 0.42, 0.92, 1.75),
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

/** Populates the offshore corridor with oil rigs, radar bastions, and instanced sea-stacks. */
export function spawnCorridorScenery(worldPropsGroup, mats) {
  const [list, lodSys] = [[], createSceneryLodSystem(worldPropsGroup)];
  const rigTpl = createOffshoreOilRig(mats, 0);
  const { lod0Root, flareFlame, strobe, puffs } = rigTpl.userData;
  lod0Root.remove(flareFlame, strobe, puffs[0].parent);
  const rigB = lodSys.registerInstancedGroup(rigTpl, 4);
  const bastB = lodSys.registerHeroHorizonGroup(createRadarBastion(mats), 4);
  const stTall = lodSys.registerInstancedGroup(createSeaStack(mats, true), 6);
  const stShort = lodSys.registerInstancedGroup(createSeaStack(mats, false), 10);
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
  for (const [x, z] of [
    [-34, -48],
    [35, -124],
    [-37, -200],
    [33, -274],
  ]) {
    const b = createRadarBastion(mats);
    b.scale.setScalar(1.35);
    b.position.set(x, 0, z);
    worldPropsGroup.add(b);
    addItem(b, 'bastion', bastB);
  }
  for (let i = 0; i < 14; i++) {
    const tall = i % 3 === 0;
    pushInstancedSlot(
      list,
      tall ? stTall : stShort,
      (i % 2 === 0 ? -1 : 1) * (32 + ((i * 7) % 24)),
      0,
      -25 - i * 21,
      'seastack',
      1.38,
      (i * 0.9) % (Math.PI * 2),
      { type: 'seastack', radius: (tall ? 4.8 : 6.2) * 0.85, height: tall ? 22 : 14 },
      true
    );
  }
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
