import * as THREE from 'three';
import { clipTrianglesByPlaneY, fitMultiObbFromTriangles, fitObbFromPoints } from '../core/obbFitter.js';
import {
  createXFoilMesh,
  createFrigateMesh,
  createHydroSkimmerMesh,
  createCrawlerMesh,
  createGunshipMesh,
  createInterceptorMesh,
} from './enemies.js';
import { createWaspMesh, createPiranhaMesh, createCaymanMesh } from './amazonEnemies.js';

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _mRel = new THREE.Matrix4();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _quat = new THREE.Quaternion();
const _ax = new THREE.Vector3();
const _ay = new THREE.Vector3();
const _az = new THREE.Vector3();

function round3(v) {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function isExcludedVfxMesh(obj) {
  if (!obj.isMesh || !obj.visible || !obj.geometry?.attributes?.position) return true;
  if (obj.userData?.isWake || obj.userData?.isVfx) return true;
  if (obj.material?.blending === THREE.AdditiveBlending) return true;
  if (obj.material?.transparent && obj.material?.depthWrite === false && obj.geometry?.type === 'PlaneGeometry') {
    return true;
  }
  return false;
}

function findAnimTag(node, anim) {
  if (!anim) return '';
  for (const [key, val] of Object.entries(anim)) {
    if (!val || !val.isObject3D) continue;
    let cur = node;
    while (cur) {
      if (cur === val) return key;
      cur = cur.parent;
    }
  }
  return '';
}

function collectEnemyMeshBuckets(root) {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const anim = root.userData?.anim || null;
  const buckets = new Map();

  root.traverse((obj) => {
    if (isExcludedVfxMesh(obj)) return;
    const tag = findAnimTag(obj, anim);
    const pos = obj.geometry.attributes.position;
    const pid = obj.geometry.attributes.aPartId;
    const idx = obj.geometry.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    _mRel.copy(invRoot).multiply(obj.matrixWorld);

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      const bit = pid ? Math.round(pid.getX(i0)) : -1;
      const key = `${tag ? `${tag}:` : ''}bit${bit}`;
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      _vA.fromBufferAttribute(pos, i0).applyMatrix4(_mRel);
      _vB.fromBufferAttribute(pos, i1).applyMatrix4(_mRel);
      _vC.fromBufferAttribute(pos, i2).applyMatrix4(_mRel);
      list.push([
        [_vA.x, _vA.y, _vA.z],
        [_vB.x, _vB.y, _vB.z],
        [_vC.x, _vC.y, _vC.z],
      ]);
    }
  });
  return buckets;
}

function flattenTris(tris) {
  if (!tris || tris.length === 0) return [];
  const pts = new Array(tris.length * 3);
  for (let i = 0; i < tris.length; i++) {
    pts[i * 3] = tris[i][0];
    pts[i * 3 + 1] = tris[i][1];
    pts[i * 3 + 2] = tris[i][2];
  }
  return pts;
}

function mergeBuckets(buckets, keys) {
  const out = [];
  for (let i = 0; i < keys.length; i++) {
    const arr = buckets.get(keys[i]);
    if (arr) for (let j = 0; j < arr.length; j++) out.push(arr[j]);
  }
  return out;
}

function filterTris(tris, pred) {
  const out = [];
  for (let i = 0; i < tris.length; i++) {
    const tri = tris[i];
    const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3;
    const cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
    const cz = (tri[0][2] + tri[1][2] + tri[2][2]) / 3;
    if (pred(cx, cy, cz)) out.push(tri);
  }
  return out;
}

function makePart(id, role, obb, extra = {}) {
  return Object.freeze({
    id,
    role,
    cx: round3(obb.cx),
    cy: round3(obb.cy),
    cz: round3(obb.cz),
    hx: round3(obb.hx),
    hy: round3(obb.hy),
    hz: round3(obb.hz),
    rx: round3(obb.rx || 0),
    ry: round3(obb.ry || 0),
    rz: round3(obb.rz || 0),
    ...extra,
  });
}

function computeBroadRadius(parts, buckets) {
  let maxR = 0;
  for (const tris of buckets.values()) {
    for (let i = 0; i < tris.length; i++) {
      for (let j = 0; j < 3; j++) {
        const p = tris[i][j];
        const r = Math.hypot(p[0], p[1], p[2]);
        if (r > maxR) maxR = r;
      }
    }
  }
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    _euler.set(p.rx, p.ry, p.rz, 'YXZ');
    _quat.setFromEuler(_euler);
    _ax.set(1, 0, 0).applyQuaternion(_quat);
    _ay.set(0, 1, 0).applyQuaternion(_quat);
    _az.set(0, 0, 1).applyQuaternion(_quat);
    const diag = Math.hypot(p.hx, p.hy, p.hz);
    const r = Math.hypot(p.cx, p.cy, p.cz) + diag;
    if (r > maxR) maxR = r;
  }
  return Math.ceil((maxR + 0.25) * 20) / 20;
}

function getNodeLocalPos(root, node) {
  if (!node) return [0, 0, 0];
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  _vA.set(0, 0, 0).applyMatrix4(node.matrixWorld).applyMatrix4(invRoot);
  return [round3(_vA.x), round3(_vA.y), round3(_vA.z)];
}

function fitXFoil(buckets) {
  const eyeObb = fitObbFromPoints(flattenTris(buckets.get('bit-1')), { fitYaw: false, minHalf: 0.36, pad: 0.14 });
  const coreObb = fitObbFromPoints(flattenTris(buckets.get('bit0')), { fitYaw: false, minHalf: 0.28, pad: 0.04 });
  const foilA = fitObbFromPoints(flattenTris(buckets.get('bit1')), {
    fitYaw: false,
    fitRoll: true,
    minHalf: 0.14,
  });
  const foilB = fitObbFromPoints(flattenTris(buckets.get('bit2')), {
    fitYaw: false,
    fitRoll: true,
    minHalf: 0.14,
  });
  return [
    makePart('eye', 'weakpoint', eyeObb),
    makePart('core', 'body', coreObb),
    makePart('foil_diag_a', 'limb', foilA, { detachBit: 1 }),
    makePart('foil_diag_b', 'limb', foilB, { detachBit: 2 }),
  ];
}

function fitSkimmer(buckets) {
  const bit0 = buckets.get('bit0') || [];
  const canopy = fitObbFromPoints(flattenTris(buckets.get('bit-1')), { fitYaw: false, minHalf: 0.36, pad: 0.12 });
  const bridge = fitObbFromPoints(flattenTris(filterTris(bit0, (x) => Math.abs(x) <= 0.62)), {
    fitYaw: false,
    minHalf: 0.18,
  });
  const ponL = fitObbFromPoints(flattenTris(filterTris(bit0, (x) => x < -0.52)), { fitYaw: false, minHalf: 0.22 });
  const ponR = fitObbFromPoints(flattenTris(filterTris(bit0, (x) => x > 0.52)), { fitYaw: false, minHalf: 0.22 });
  return [
    makePart('canopy', 'weakpoint', canopy),
    makePart('bridge', 'body', bridge),
    makePart('pontoon_l', 'body', ponL),
    makePart('pontoon_r', 'body', ponR),
  ];
}

function fitFrigate(buckets) {
  const bit0 = buckets.get('bit0') || [];
  const dorsal = fitObbFromPoints(flattenTris(filterTris(bit0, (_x, y) => y >= 0.95)), {
    fitYaw: false,
    minHalf: 0.45,
  });
  const hull = fitObbFromPoints(flattenTris(filterTris(bit0, (_x, y) => y < 1.05)), {
    fitYaw: false,
    minHalf: 0.5,
  });
  const ventral = fitObbFromPoints(flattenTris(buckets.get('bit3')), { fitYaw: false, minHalf: 0.35 });
  const podL = fitObbFromPoints(flattenTris(buckets.get('bit1')), { fitYaw: false, minHalf: 0.35 });
  const podR = fitObbFromPoints(flattenTris(buckets.get('bit2')), { fitYaw: false, minHalf: 0.35 });
  return [
    makePart('dorsal_fin', 'weakpoint', dorsal),
    makePart('hull', 'body', hull),
    makePart('ventral_fin', 'limb', ventral, { detachBit: 3 }),
    makePart('pod_l', 'limb', podL, { detachBit: 1 }),
    makePart('pod_r', 'limb', podR, { detachBit: 2 }),
  ];
}

function fitCrawler(buckets) {
  const bit0 = buckets.get('bit0') || [];
  const visor = fitObbFromPoints(flattenTris(buckets.get('bit-1')), { fitYaw: false, minHalf: 0.34, pad: 0.14 });
  const turret = fitObbFromPoints(flattenTris(filterTris(bit0, (_x, y) => y >= 0.72)), {
    fitYaw: false,
    minHalf: 0.26,
  });
  const hull = fitObbFromPoints(flattenTris(filterTris(bit0, (_x, y) => y < 0.85)), {
    fitYaw: false,
    minHalf: 0.35,
  });
  return [
    makePart('visor', 'weakpoint', visor),
    makePart('turret', 'body', turret),
    makePart('hull', 'body', hull),
  ];
}

function fitGunship(buckets) {
  const cockpit = fitObbFromPoints(flattenTris(buckets.get('bit-1')), { fitYaw: false, minHalf: 0.42, pad: 0.16 });
  const hull = fitObbFromPoints(flattenTris(buckets.get('bit0')), { fitYaw: false, minHalf: 0.4 });
  const wingL = fitObbFromPoints(flattenTris(buckets.get('bit3')), { fitYaw: true, fitRoll: false, minHalf: 0.2 });
  const wingR = fitObbFromPoints(flattenTris(buckets.get('bit4')), { fitYaw: true, fitRoll: false, minHalf: 0.2 });
  const rotL = fitObbFromPoints(flattenTris(buckets.get('rotorL:bit0')), { fitYaw: false, minHalf: 0.32 });
  const rotR = fitObbFromPoints(flattenTris(buckets.get('rotorR:bit0')), { fitYaw: false, minHalf: 0.32 });
  return [
    makePart('cockpit', 'weakpoint', cockpit),
    makePart('hull', 'body', hull),
    makePart('wing_l', 'limb', wingL, { detachBit: 3 }),
    makePart('wing_r', 'limb', wingR, { detachBit: 4 }),
    makePart('rotor_l', 'limb', rotL, { detachBit: 1 }),
    makePart('rotor_r', 'limb', rotR, { detachBit: 2 }),
  ];
}

function fitInterceptor(buckets) {
  const eye = fitObbFromPoints(flattenTris(buckets.get('bit-1')), { fitYaw: false, minHalf: 0.32, pad: 0.14 });
  const core = fitObbFromPoints(flattenTris(buckets.get('bit0')), { fitYaw: false, minHalf: 0.24 });
  const wingL = fitMultiObbFromTriangles(buckets.get('bit1') || [], {
    fitYaw: true,
    fitRoll: false,
    splitAxis: 0,
    maxBoxes: 2,
    targetFillRatio: 0.85,
    minGain: 0.08,
    minHalf: 0.12,
  });
  const wingR = fitMultiObbFromTriangles(buckets.get('bit2') || [], {
    fitYaw: true,
    fitRoll: false,
    splitAxis: 0,
    maxBoxes: 2,
    targetFillRatio: 0.85,
    minGain: 0.08,
    minHalf: 0.12,
  });
  const out = [makePart('eye', 'weakpoint', eye), makePart('core', 'body', core)];
  for (let i = 0; i < wingL.length; i++) out.push(makePart('wing_l', 'limb', wingL[i], { detachBit: 1 }));
  for (let i = 0; i < wingR.length; i++) out.push(makePart('wing_r', 'limb', wingR[i], { detachBit: 2 }));
  return out;
}

function fitBird(root, buckets, headId, headZCut) {
  const bodyAll = mergeBuckets(buckets, ['bit0', 'bit-1']);
  const headTris = filterTris(bodyAll, (_x, _y, z) => z >= headZCut);
  const torsoTris = filterTris(bodyAll, (_x, _y, z) => z < headZCut + 0.25);
  const headObb = fitObbFromPoints(flattenTris(headTris), { fitYaw: false, minHalf: 0.34 });
  const torsoObbs = fitMultiObbFromTriangles(torsoTris, {
    fitYaw: false,
    splitAxis: 2,
    maxBoxes: 2,
    targetFillRatio: 0.85,
    minGain: 0.08,
    minHalf: 0.24,
  });

  // Amazon bird rigs have rig.rotation.y = Math.PI: anim.wingR sits on -X (wing_l bit 1), anim.wingL on +X (wing_r bit 2)
  const anim = root.userData?.anim || {};
  const pivL = getNodeLocalPos(root, anim.wingR);
  const pivR = getNodeLocalPos(root, anim.wingL);
  const wingLTris = mergeBuckets(buckets, ['wingR:bit0', 'wingR:bit-1']);
  const wingRTris = mergeBuckets(buckets, ['wingL:bit0', 'wingL:bit-1']);
  const wingLObbs = fitMultiObbFromTriangles(wingLTris, {
    fitYaw: true,
    fitRoll: true,
    splitAxis: 0,
    maxBoxes: 2,
    targetFillRatio: 0.86,
    minGain: 0.08,
    minHalf: 0.14,
  });
  const wingRObbs = fitMultiObbFromTriangles(wingRTris, {
    fitYaw: true,
    fitRoll: true,
    splitAxis: 0,
    maxBoxes: 2,
    targetFillRatio: 0.86,
    minGain: 0.08,
    minHalf: 0.14,
  });

  const out = [makePart(headId, 'weakpoint', headObb)];
  for (let i = 0; i < torsoObbs.length; i++) out.push(makePart('body', 'body', torsoObbs[i]));
  for (let i = 0; i < wingLObbs.length; i++) {
    out.push(
      makePart('wing_l', 'limb', wingLObbs[i], {
        detachBit: 1,
        wingSide: -1,
        pivotX: pivL[0],
        pivotY: pivL[1],
        pivotZ: pivL[2],
      })
    );
  }
  for (let i = 0; i < wingRObbs.length; i++) {
    out.push(
      makePart('wing_r', 'limb', wingRObbs[i], {
        detachBit: 2,
        wingSide: 1,
        pivotX: pivR[0],
        pivotY: pivR[1],
        pivotZ: pivR[2],
      })
    );
  }
  return out;
}

function fitPiranha(buckets) {
  const headAll = mergeBuckets(buckets, ['bit-1', 'jawPivot:bit-1']);
  const jawHead = fitObbFromPoints(flattenTris(filterTris(headAll, (_x, _y, z) => z >= 0.9)), {
    fitYaw: false,
    minHalf: 0.4,
  });
  const torsoAll = mergeBuckets(buckets, ['bit0', 'jawPivot:bit-1']);
  const torso = fitMultiObbFromTriangles(
    filterTris(torsoAll, (_x, _y, z) => z < 1.25),
    {
      fitYaw: false,
      splitAxis: 2,
      maxBoxes: 2,
      targetFillRatio: 0.86,
      minGain: 0.08,
      minHalf: 0.3,
    }
  );
  const finL = fitObbFromPoints(flattenTris(buckets.get('bit1')), { fitYaw: true, minHalf: 0.15 });
  const finR = fitObbFromPoints(flattenTris(buckets.get('bit2')), { fitYaw: true, minHalf: 0.15 });
  const out = [makePart('jaw_head', 'weakpoint', jawHead)];
  for (let i = 0; i < torso.length; i++) out.push(makePart('torso', 'body', torso[i]));
  out.push(makePart('fin_l', 'limb', finL, { detachBit: 1 }), makePart('fin_r', 'limb', finR, { detachBit: 2 }));
  return out;
}

function fitCayman(buckets) {
  const coreObb = fitObbFromPoints(flattenTris(buckets.get('coreSpinner:bit-1')), {
    fitYaw: false,
    minHalf: 0.6,
  });
  const bodyAll = mergeBuckets(buckets, ['bit0', 'bit-1']);
  const chassisPts = flattenTris(bodyAll).filter(([, y, z]) => y <= 1.0 && z <= 1.85);
  const chassisObb = fitObbFromPoints(chassisPts, {
    fitYaw: false,
    minHalf: 0.4,
  });
  const mandObb = fitObbFromPoints(flattenTris(filterTris(bodyAll, (_x, _y, z) => z > 1.65)), {
    fitYaw: false,
    minHalf: 0.35,
  });
  const out = [
    makePart('core', 'weakpoint', coreObb),
    makePart('chassis', 'body', chassisObb),
    makePart('mandibles', 'body', mandObb),
  ];

  // 4 spider legs (detachBit = 1..4): exact Y-plane clip at knee into upper femur + slanted outer shin
  for (let i = 0; i < 4; i++) {
    const bit = i + 1;
    const legTris = buckets.get(`legsPivot:bit${bit}`) || [];
    const [lowerTris, upperTris] = clipTrianglesByPlaneY(legTris, 0.52);
    const upperObb = fitObbFromPoints(flattenTris(upperTris), { fitYaw: true, fitRoll: true, minHalf: 0.2 });
    const lowerObb = fitObbFromPoints(flattenTris(lowerTris), { fitYaw: true, fitRoll: true, minHalf: 0.22 });
    out.push(makePart(`leg_upper_${i}`, 'limb', upperObb, { detachBit: bit, spiderLeg: true }));
    out.push(makePart(`leg_lower_${i}`, 'limb', lowerObb, { detachBit: bit, spiderLeg: true }));
  }
  return out;
}

/**
 * Computes geometry-derived multi-OBB hitbox profiles for ALL 10 enemy classes directly from
 * their live Three.js mesh factories (zero hardcoded local dimensions or wing pivots).
 */
export function computeAllEnemyHitboxProfiles(textures = null) {
  const dummy = new THREE.DataTexture(new Uint8Array(64).fill(200), 4, 4);
  const tex = textures || { venomMap: dummy, armorMap: dummy };

  const builders = [
    ['xfoil', () => createXFoilMesh(tex), (_r, b) => fitXFoil(b)],
    ['skimmer', () => createHydroSkimmerMesh(tex), (_r, b) => fitSkimmer(b)],
    ['frigate', () => createFrigateMesh(tex), (_r, b) => fitFrigate(b)],
    ['crawler', () => createCrawlerMesh(tex), (_r, b) => fitCrawler(b)],
    ['gunship', () => createGunshipMesh(tex), (_r, b) => fitGunship(b)],
    ['interceptor', () => createInterceptorMesh(tex), (_r, b) => fitInterceptor(b)],
    ['wasp_toucan', () => createWaspMesh(tex, 0), (r, b) => fitBird(r, b, 'beak_head', 0.85)],
    ['wasp_macaw', () => createWaspMesh(tex, 1), (r, b) => fitBird(r, b, 'head', 0.8)],
    ['piranha', () => createPiranhaMesh(tex), (_r, b) => fitPiranha(b)],
    ['cayman', () => createCaymanMesh(tex), (_r, b) => fitCayman(b)],
  ];

  const profiles = {};
  for (let i = 0; i < builders.length; i++) {
    const [key, makeMesh, fitFn] = builders[i];
    const root = makeMesh();
    const buckets = collectEnemyMeshBuckets(root);
    const parts = fitFn(root, buckets);
    const broadRadius = computeBroadRadius(parts, buckets);
    profiles[key] = Object.freeze({ broadRadius, parts: Object.freeze(parts) });
  }
  return Object.freeze(profiles);
}
