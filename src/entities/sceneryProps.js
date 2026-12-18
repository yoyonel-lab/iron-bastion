import * as THREE from 'three';
import { createRadialCollarGeometry } from '../graphics/waterCollar.js';
import {
  buildLoftedHull as loft,
  applyMetricBoxUvs,
  mergeColoredGeometry,
  mergeStaticParts,
  freezeStaticMatrices,
  freezeOne,
  addPart,
  addGroup,
  perturbGeo,
  box,
  cyl,
  ico,
  oct,
  tor,
  sph,
  cone,
} from './loft.js';
import {
  bakeAndUnwrapOilRig,
  bakeSeaStackRockAo,
  tagSceneryAoMesh,
  unwrapSeaStackAtlas,
} from './sceneryAoBind.js';

export const RX_NEG = [-Math.PI / 2, 0, 0];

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

export function pushStrut(parts, p0, p1, radius, hex, segs = 4) {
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

export function computePartsBounds(partList) {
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
const _partOffV = new THREE.Vector3();
const _partOffQ = new THREE.Quaternion();
const _partOffM = new THREE.Matrix4();
const _partOne = new THREE.Vector3(1, 1, 1);

const mkMat4 = (x, y, z, rotY = 0) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromAxisAngle(_strutUp, rotY),
    new THREE.Vector3(1, 1, 1)
  );

function pushPlacedParts(dst, parts, pos, rotY = 0) {
  const modMat = mkMat4(pos[0], pos[1], pos[2], rotY);
  const localMat = new THREE.Matrix4();
  const rotMat = new THREE.Matrix4();
  for (const [geo, hex, p, r] of parts) {
    localMat.identity();
    if (r) {
      if (r[0]) localMat.premultiply(rotMat.makeRotationX(r[0]));
      if (r[1]) localMat.premultiply(rotMat.makeRotationY(r[1]));
      if (r[2]) localMat.premultiply(rotMat.makeRotationZ(r[2]));
    }
    if (p) localMat.premultiply(rotMat.makeTranslation(p[0] || 0, p[1] || 0, p[2] || 0));
    dst.push([geo, hex, modMat.clone().multiply(localMat)]);
  }
}

function getOilRigPartGeos() {
  if (sharedOilRigGeos) return sharedOilRigGeos;
  const lay = OILRIG_LAYOUTS[0];
  const [legSpanX, legSpanZ, deckY, red] = [10.5, 7.5, 12.2, OILRIG_PAL.hullRed];
  const y0 = deckY + 1.51;
  const [leg, caisson, collar, brace] = [
    cyl(0.95, 1.15, deckY + 1, 10, 1, true),
    cyl(1.55, 1.85, 2.2, 10),
    createRadialCollarGeometry(1.6, 4.1, 18, 2),
    cyl(0.18, 0.18, 17.2, 6, 1, true),
  ];
  const [hullParts, deckParts, collars] = [[], [], []];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const [lx, lz] = [sx * legSpanX, sz * legSpanZ];
      hullParts.push(
        [leg, OILRIG_PAL.concrete, [lx, deckY * 0.5 - 0.2, lz]],
        [caisson, OILRIG_PAL.caisson, [lx, 0.8, lz]]
      );
      collars.push([collar, [lx, 0.08, lz], RX_NEG]);
    }
    hullParts.push(
      [brace, OILRIG_PAL.steelDark, [sx * legSpanX, deckY * 0.5 + 0.2, 0], [0.68, 0, 0]],
      [brace, OILRIG_PAL.steelDark, [sx * legSpanX, deckY * 0.5 + 0.2, 0], [-0.68, 0, 0]]
    );
  }
  deckParts.push(
    [
      loft(
        `-9.5 13 ${deckY + 1.44} ${deckY + 0.8} ${deckY} .88 .88; 9.5 13 ${deckY + 1.44} ${deckY + 0.8} ${deckY} .88 .88`
      ),
      red,
    ],
    [box(22.2, 0.07, 16.2), OILRIG_PAL.steelDark, [0, deckY + 1.475, 0]]
  );
  hullParts.push(...deckParts);

  const cabinParts = [
    [box(4.2, 2.42, 5.8), OILRIG_PAL.cabinWhite, [0, 1.21, 0]],
    [box(0.05, 0.52, 4.8), OILRIG_PAL.windowDark, [2.125, 1.66, 0]],
    [box(0.05, 0.52, 4.8), OILRIG_PAL.windowDark, [-2.125, 1.66, 0]],
    [box(3.4, 2.1, 4.0), OILRIG_PAL.cabinWhite, [0, 3.47, 0]],
    [box(0.05, 0.56, 3.1), OILRIG_PAL.windowDark, [1.725, 3.68, 0]],
    [box(0.05, 0.56, 3.1), OILRIG_PAL.windowDark, [-1.725, 3.68, 0]],
    [box(3.7, 0.26, 4.3), red, [0, 4.65, 0]],
    [cyl(0.48, 0.58, 0.65, 8), OILRIG_PAL.cabinWhite, [0, 5.105, 0]],
    [cyl(0.08, 0.1, 2.2, 6), red, [0, 6.43, 0]],
  ];
  const tankParts = [
    [sph(2.05, 10, 7), OILRIG_PAL.cabinWhite, [0, 2.35, 0]],
    [cyl(1.45, 1.75, 0.62, 8, 1, true), OILRIG_PAL.steelDark, [0, 0.31, 0]],
    [tor(2.14, 0.065, 4, 12), red, [0, 2.35, 0], RX_NEG],
  ];
  const craneParts = [
    [cyl(0.85, 1.05, 1.85, 8, 1, true), OILRIG_PAL.safetyYellow, [0, 0.925, 0]],
    [box(1.9, 1.4, 1.9), OILRIG_PAL.safetyYellow, [0, 2.55, 0]],
    [box(0.05, 0.52, 1.4), OILRIG_PAL.windowDark, [0.975, 2.75, 0]],
  ];
  pushStrut(craneParts, [0.95, 2.72, 0], [6.4, 12.82, 0], 0.24, OILRIG_PAL.steelDark, 6);
  const flareParts = [
    [cyl(0.42, 0.58, 3.0, 6, 1, true), OILRIG_PAL.steelDark, [0, 1.5, 0]],
    [cyl(0.36, 0.24, 0.7, 6), red, [5.56, 12.64, 0], [0, 0, -0.52]],
  ];
  pushStrut(flareParts, [0, 2.92, 0], [5.56, 12.64, 0], 0.22, OILRIG_PAL.steelDark, 6);
  const helipadParts = [
    [cyl(0.65, 0.85, 3.6, 6, 1, true), OILRIG_PAL.steelDark, [0, 1.8, 0]],
    [cyl(3.8, 3.6, 0.36, 8), OILRIG_PAL.steelDark, [0, 3.78, 0]],
    [tor(2.4, 0.1, 4, 14), OILRIG_PAL.safetyYellow, [0, 4.0, 0], RX_NEG],
    [box(0.34, 0.04, 2.2), OILRIG_PAL.safetyYellow, [-0.7, 3.98, 0]],
    [box(0.34, 0.04, 2.2), OILRIG_PAL.safetyYellow, [0.7, 3.98, 0]],
    [box(1.04, 0.04, 0.34), OILRIG_PAL.safetyYellow, [0, 3.98, 0]],
  ];

  const [flX, flZ, flDir] = lay.flare;
  const [crX, crZ, crDir] = lay.crane;
  const [derX, derZ] = lay.derrick;
  const placedModules = [
    ['cabin', cabinParts, [lay.cabin[0], y0, lay.cabin[1]], 0],
    ['tankA', tankParts, [lay.tanks[0][0], y0, lay.tanks[0][1]], 0],
    ['tankB', tankParts, [lay.tanks[1][0], y0, lay.tanks[1][1]], 0],
    ['crane', craneParts, [crX, y0, crZ], crDir < 0 ? Math.PI : 0],
    ['flareBoom', flareParts, [flX, y0, flZ], flDir < 0 ? Math.PI : 0],
    ['helipad', helipadParts, [lay.helipad[0], y0, lay.helipad[1]], 0],
  ];
  const deckOnlyBox = computePartsBounds(deckParts);
  const baseModuleBounds = { deck: { support: null, box: deckOnlyBox } };
  for (const [key, parts, pos, rotY] of placedModules) {
    pushPlacedParts(hullParts, parts, pos, rotY);
    _partOffM.compose(_partOffV.set(...pos), _partOffQ.setFromAxisAngle(_strutUp, rotY), _partOne);
    baseModuleBounds[key] = { support: 'deck', box: computePartsBounds(parts).applyMatrix4(_partOffM) };
  }

  const derrickParts = [];
  pushDerrickLattice(derrickParts, derX, y0, derZ, red);
  baseModuleBounds.derrick = { support: 'deck', box: computePartsBounds(derrickParts) };

  const hullGeo = mergeColoredGeometry(hullParts, 4.0, 0.04);
  const derrickGeo = mergeColoredGeometry(derrickParts, 4.0, 0.04);
  const aoBakeOpts = bakeAndUnwrapOilRig(hullGeo, derrickGeo);

  const collarGeo = mergeStaticParts(collars, null).geometry;
  collarGeo.computeBoundingBox();

  const flamePos = [flX + flDir * 5.75, deckY + 15.85, flZ];
  const strobePos = [derX, deckY + 17.75, derZ];
  const smokePos = [flamePos[0], deckY + 17.4, flZ];

  sharedOilRigGeos = {
    hullGeo,
    derrickGeo,
    collars: collarGeo,
    deckOnlyBox,
    baseModuleBounds,
    flamePos,
    strobePos,
    smokePos,
    aoBakeOpts,
  };
  return sharedOilRigGeos;
}

export function getOilRigBakedAoGeometries() {
  const { hullGeo, derrickGeo } = getOilRigPartGeos();
  return { hullGeo, derrickGeo };
}

export function createOffshoreOilRig(m, variant = 0, { instancedStatic = false } = {}) {
  const flip = (variant | 0) & 1;
  const rotY = flip ? Math.PI : 0;
  const rotMat = mkMat4(0, 0, 0, rotY);
  const rotPt = ([x, y, z]) => (flip ? [-x, y, -z] : [x, y, z]);
  const geos = getOilRigPartGeos();
  const rig = new THREE.Group();
  const lod0Root = addGroup(rig);
  const [legSpanX, legSpanZ, deckY] = [10.5, 7.5, 12.2];
  const rigMat = m.oilRigMat || m.reliefArmorMat;
  const partMats = [rotMat, rotMat, rotMat];
  const moduleBounds = {};
  for (const [k, v] of Object.entries(geos.baseModuleBounds)) {
    moduleBounds[k] = { support: v.support, box: flip ? v.box.clone().applyMatrix4(rotMat) : v.box.clone() };
  }

  if (!instancedStatic) {
    const staticSpecs = [
      [geos.hullGeo, rigMat, 's1_oil_rig'],
      [geos.derrickGeo, rigMat, null],
      [geos.collars, m.foamCollarMat, null],
    ];
    for (const [geo, mat, entityId] of staticSpecs) {
      const mesh = new THREE.Mesh(geo, mat);
      tagSceneryAoMesh(mesh, entityId, geo);
      rotMat.decompose(mesh.position, mesh.quaternion, mesh.scale);
      lod0Root.add(mesh);
    }
  }

  const [flamePos, strobePos, smokePos] = [rotPt(geos.flamePos), rotPt(geos.strobePos), rotPt(geos.smokePos)];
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
    aoBakeOpts: geos.aoBakeOpts,
  };
  return rig;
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

let sharedSeaStackGeos = null;

function buildSeaStackRockGeo(tall) {
  const [h, w, seed] = [tall ? 22 : 14, tall ? 4.8 : 6.2, tall ? 1.1 : 2.9];
  const rawGeo = sculptSeaStackRock(w * 0.24, w * 1.06, h + 1.2, 16, 10, seed);
  rawGeo.translate(0, h * 0.48, 0);
  rawGeo.computeVertexNormals();
  const stackGeo = rawGeo.toNonIndexed();
  rawGeo.dispose();
  applyMetricBoxUvs(stackGeo, 4.5, 0.04);
  paintCoastalRockColors(stackGeo, h);
  return bakeSeaStackRockAo(stackGeo);
}

export function getSeaStackBakedAoGeometries() {
  if (sharedSeaStackGeos) return sharedSeaStackGeos;
  const tall = buildSeaStackRockGeo(true);
  const short = buildSeaStackRockGeo(false);
  unwrapSeaStackAtlas(tall, short);
  sharedSeaStackGeos = [tall, short];
  return sharedSeaStackGeos;
}

export function createSeaStack(m, tall = true) {
  const [g, w, h] = [new THREE.Group(), tall ? 4.8 : 6.2, tall ? 22 : 14];
  const geos = getSeaStackBakedAoGeometries();
  tagSceneryAoMesh(addPart(g, tall ? geos[0] : geos[1], m.reliefRockMat), 's1_sea_stacks');
  addPart(g, createRadialCollarGeometry(w * 0.96, w * 2.55, 20, 2), m.foamCollarMat, [0, 0.08, 0], RX_NEG);
  g.userData = { type: 'seastack', radius: w * 0.85, height: h };
  freezeStaticMatrices(g);
  return g;
}
