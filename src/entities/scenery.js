import * as THREE from 'three';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { applyAmbientOcclusion, applyHorizonDissolve } from '../graphics/materials.js';
import { bakeAssemblyVertexAO } from '../graphics/aoBaker.js';
import { getAoEntityUnwrapOpts, tagAoEntityUserData, copyAoUserData } from '../graphics/aoAtlasLayout.js';
import { unwrapAoAtlasGeometries } from '../graphics/aoAtlasUnwrapper.js';
import { createRadialCollarGeometry } from '../graphics/waterShaders.js';
import {
  buildLoftedHull as loft,
  applyMetricBoxUvs,
  mergeColoredGeometry,
  mergeStaticGeometry,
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

const _partOffV = new THREE.Vector3();
const _partOffQ = new THREE.Quaternion();
const _partOffM = new THREE.Matrix4();
const _partOne = new THREE.Vector3(1, 1, 1);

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

  const hullGeo = applyMetricBoxUvs(mergeColoredGeometry(hullParts), 4.0, 0.04);
  const derrickGeo = applyMetricBoxUvs(mergeColoredGeometry(derrickParts), 4.0, 0.04);
  const aoBakeOpts = {
    radius: 5.2,
    strength: 1.85,
    minAo: 0.18,
    hemiWeight: 0.44,
    groundY: 0,
    groundHeight: 2.6,
    groundStrength: 0.4,
    maxOccluders: 512,
  };
  bakeAssemblyVertexAO([hullGeo, derrickGeo], aoBakeOpts);
  unwrapAoAtlasGeometries([hullGeo], getAoEntityUnwrapOpts('s1_oil_rig'));
  tagAoEntityUserData(hullGeo, 's1_oil_rig');
  hullGeo.computeBoundingBox();
  derrickGeo.computeBoundingBox();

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

const mkMat4 = (x, y, z, rotY = 0) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromAxisAngle(_strutUp, rotY),
    new THREE.Vector3(1, 1, 1)
  );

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
      if (entityId) tagAoEntityUserData(mesh, entityId);
      else copyAoUserData(mesh, geo);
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
    for (let k = 0; k < 3; k++) {
      const p = clampRadomeVertex(raw[k], radius, cutY, rimR);
      const invLen = 1 / Math.max(1e-5, Math.hypot(p[0], p[1], p[2]));
      const rimFade = 0.93 + 0.07 * Math.min(1, Math.max(0, (p[1] - cutY) / (radius * 0.55)));
      const shade = Math.min(1, panelShade * rimFade);
      pos.push(p[0] + ox, p[1] + oy, p[2] + oz);
      norm.push(p[0] * invLen, p[1] * invLen, p[2] * invLen);
      uv.push(RADOME_TRI_UVS[k * 2] + uTile, RADOME_TRI_UVS[k * 2 + 1] + vTile);
      col.push(shade * 0.99, shade, Math.min(1, shade * 1.01));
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
  const single = createRadialCollarGeometry(1.35, 3.85, 8, 1);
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
  const col = cyl(0.86, 1.02, deckY - 1.38, 6, 1, true);
  for (const sx of [-1, 1]) {
    const px = sx * 4.15;
    parts.push([pontoon, P.hullDark, [px, 0.62, 0]]);
    for (const pz of [-5.3, 0, 5.3]) parts.push([col, P.steelMid, [px, 1.38 + (deckY - 1.38) * 0.5, pz]]);
  }
  for (const bz of [-5.3, 5.3]) {
    pushStrut(parts, [-4.15, 2.35, bz], [4.15, 2.35, bz], 0.28, P.deckDark, 4);
    pushStrut(parts, [-3.3, 2.35, bz], [0, deckY, bz], 0.22, P.deckDark, 4);
    pushStrut(parts, [3.3, 2.35, bz], [0, deckY, bz], 0.22, P.deckDark, 4);
  }
  const deckParts = [
    [box(11.4, 2.2, 14.8), P.steelMid, [0, deckY + 1.1, 0]],
    [new THREE.PlaneGeometry(10.8, 14.4), P.deckDark, [0, deckY + 2.21, 0], RX_NEG],
  ];
  return { parts: [...parts, ...deckParts], deckOnlyBox: computePartsBounds(deckParts) };
}

function buildSbxDeckModules(y0, P) {
  const quad = (w, h) => new THREE.PlaneGeometry(w, h);
  const helipadY = y0 + 0.78;
  const craneParts = [
    [cyl(0.32, 0.4, 0.72, 4, 1, true), P.deckDark, [-5.08, y0 + 0.36, 0]],
    [box(0.8, 0.9, 1.04), P.safetyYellow, [-5.08, y0 + 1.17, 0]],
    [box(0.66, 0.56, 0.48), P.deckDark, [-5.08, y0 + 1.02, 0.68]],
    [quad(0.66, 0.38), P.windowDark, [-5.49, y0 + 1.24, -0.04], [0, -Math.PI / 2, 0]],
    [box(0.24, 3.65, 0.28), P.safetyYellow, [-6.05, y0 + 2.72, -0.15], [0, 0, 0.56]],
    [cyl(0.035, 0.035, 1.25, 3, 1, true), P.deckDark, [-6.99, y0 + 3.55, -0.15]],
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
      parts: [[cyl(3.74, 3.96, 1.57, 10, 1, true), P.steelMid, [0, y0 + 0.785, 0]]],
    },
    helipad: {
      support: 'deck',
      parts: [
        [cyl(0.6, 0.76, 0.68, 4, 1, true), P.deckDark, [4.25, y0 + 0.34, -6.05]],
        [cyl(1.85, 1.76, 0.22, 6), P.helipadGreen, [4.65, helipadY, -6.55]],
        [quad(0.24, 1.6), P.markingWhite, [4.18, helipadY + 0.13, -6.55], RX_NEG],
        [quad(0.24, 1.6), P.markingWhite, [5.12, helipadY + 0.13, -6.55], RX_NEG],
        [quad(0.76, 0.24), P.markingWhite, [4.65, helipadY + 0.13, -6.55], RX_NEG],
      ],
    },
    bridge: {
      support: 'deck',
      parts: [
        [box(3.2, 1.55, 1.5), P.steelLight, [0, y0 + 0.775, -5.85]],
        [quad(2.8, 0.4), P.windowDark, [0, y0 + 1.12, -6.61], [0, Math.PI, 0]],
        [quad(1.15, 0.4), P.windowDark, [-1.61, y0 + 1.12, -5.85], [0, -Math.PI / 2, 0]],
        [quad(1.15, 0.4), P.windowDark, [1.61, y0 + 1.12, -5.85], [0, Math.PI / 2, 0]],
        [cyl(0.16, 0.24, 1.35, 4, 1, true), P.deckDark, [0, y0 + 2.225, -5.85]],
      ],
    },
    machinery: {
      support: 'deck',
      parts: [
        [box(3.4, 1.35, 1.5), P.steelMid, [0, y0 + 0.675, 5.85]],
        [cyl(0.2, 0.24, 1.15, 4, 1, true), P.deckDark, [-0.95, y0 + 1.925, 5.85]],
        [cyl(0.2, 0.24, 1.15, 4, 1, true), P.deckDark, [0.95, y0 + 1.925, 5.85]],
      ],
    },
    crane: { support: 'deck', parts: craneParts },
    lifeboatA: {
      support: 'deck',
      parts: [[box(0.88, 0.68, 1.65), P.lifeboatOrange, [4.75, y0 + 0.34, -1.55]]],
    },
    lifeboatB: {
      support: 'deck',
      parts: [[box(0.88, 0.68, 1.65), P.lifeboatOrange, [4.75, y0 + 0.34, 1.55]]],
    },
  };
  for (const [key, ax, az] of auxPos) {
    modules[`${key}Ped`] = {
      support: 'deck',
      parts: [[cyl(0.72, 0.8, 0.88, 4, 1, true), P.steelMid, [ax, y0 + 0.44, az]]],
    };
  }
  return { modules, auxPos };
}

/** Minimum horizontal clearance (m) between S1 Radar Bastions and Sea Stacks. */
export const S1_BASTION_SEASTACK_MIN_CLEARANCE = 22;

/** Module-cached SBX-1 geometries shared across all 4 bastion instances (never dispose per instance). */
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

  const hullGeo = applyMetricBoxUvs(mergeColoredGeometry(hullParts), 4.0, 0.04);
  const mainRadome = buildGeodesicRadomeGeo(4.35, 2, -2.2, [0, y0 + 3.77, 0]);
  moduleBounds.mainRadome = { support: 'radomePedestal', box: mainRadome.boundingBox.clone() };
  const domeGeos = [[mainRadome]];
  for (const [key, ax, az] of auxPos) {
    const aux = buildGeodesicRadomeGeo(0.78, 1, -0.18, [ax, y0 + 1.06, az]);
    moduleBounds[key] = { support: `${key}Ped`, box: aux.boundingBox.clone() };
    domeGeos.push([aux]);
  }
  const radomeGeo = mergeStaticGeometry(domeGeos);
  for (const [g] of domeGeos) g.dispose();
  const aoBakeOpts = {
    radius: 5.6,
    strength: 2.1,
    minAo: 0.18,
    hemiWeight: 0.46,
    groundY: 0,
    groundHeight: 2.8,
    groundStrength: 0.44,
    maxOccluders: 512,
  };
  bakeAssemblyVertexAO([hullGeo, radomeGeo], aoBakeOpts);
  unwrapAoAtlasGeometries([hullGeo, radomeGeo], getAoEntityUnwrapOpts('s1_radar_bastion'));
  hullGeo.computeBoundingBox();
  radomeGeo.computeBoundingBox();

  const dishPos = [0, y0 + 2.92, -5.85];
  const dishParts = [
    [cyl(0.18, 0.22, 0.28, 4, 1, true), P.deckDark, [0, 0.14, 0]],
    [box(2.45, 0.22, 0.26), P.markingWhite, [0, 0.36, 0]],
  ];
  const radarDishGeo = buildSharedModuleGeo(dishParts, 1.0);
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
  tagAoEntityUserData(addPart(lod0Root, geos.hullGeo, hullMat), 's1_radar_bastion');
  tagAoEntityUserData(addPart(lod0Root, geos.radomeGeo, radomeMat), 's1_radar_bastion');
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

const SEA_STACK_AO_OPTS = {
  radius: 4.5,
  strength: 1.45,
  hemiWeight: 0.44,
  groundY: 0,
  groundHeight: 3.6,
  groundStrength: 0.48,
};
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
  bakeAssemblyVertexAO([stackGeo], SEA_STACK_AO_OPTS);
  tagAoEntityUserData(stackGeo, 's1_sea_stacks');
  return stackGeo;
}

export function getSeaStackBakedAoGeometries() {
  if (sharedSeaStackGeos) return sharedSeaStackGeos;
  const tall = buildSeaStackRockGeo(true);
  const short = buildSeaStackRockGeo(false);
  unwrapAoAtlasGeometries([tall, short], getAoEntityUnwrapOpts('s1_sea_stacks'));
  sharedSeaStackGeos = [tall, short];
  return sharedSeaStackGeos;
}

export function createSeaStack(m, tall = true) {
  const [g, w, h] = [new THREE.Group(), tall ? 4.8 : 6.2, tall ? 22 : 14];
  const geos = getSeaStackBakedAoGeometries();
  tagAoEntityUserData(addPart(g, tall ? geos[0] : geos[1], m.reliefRockMat), 's1_sea_stacks');
  addPart(g, createRadialCollarGeometry(w * 0.96, w * 2.55, 20, 2), m.foamCollarMat, [0, 0.08, 0], RX_NEG);
  g.userData = { type: 'seastack', radius: w * 0.85, height: h };
  freezeStaticMatrices(g);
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
  for (let i = 0; i < 14; i++) {
    const tall = i % 3 === 0;
    let sx = (i % 2 === 0 ? -1 : 1) * (32 + ((i * 7) % 24));
    const sz = -25 - i * 21;
    if (bastionSpots.some(([bx, bz]) => Math.hypot(sx - bx, sz - bz) < S1_BASTION_SEASTACK_MIN_CLEARANCE))
      sx = -sx;
    pushInstancedSlot(
      list,
      tall ? stTall : stShort,
      sx,
      0,
      sz,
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
