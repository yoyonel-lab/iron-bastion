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
import {
  collectMeshTriangles,
  filterTris,
  fitTriBox,
  flattenTris,
  getNodeLocalPos,
  roundN,
} from './hitboxExtractUtils.js';

function isSolidEnemyMesh(obj) {
  if (!obj.isMesh || !obj.visible || !obj.geometry?.attributes?.position) return false;
  if (obj.userData?.isWake || obj.userData?.isVfx) return false;
  if (obj.material?.blending === THREE.AdditiveBlending) return false;
  if (obj.material?.transparent && obj.material?.depthWrite === false && obj.geometry?.type === 'PlaneGeometry') {
    return false;
  }
  return true;
}

function findAnimTag(node, anim) {
  if (!anim) return '';
  for (const [key, val] of Object.entries(anim)) {
    if (!val?.isObject3D) continue;
    for (let cur = node; cur; cur = cur.parent) if (cur === val) return key;
  }
  return '';
}

function collectEnemyMeshBuckets(root) {
  const anim = root.userData?.anim || null;
  const buckets = new Map();
  const tagCache = new Map();
  collectMeshTriangles(root, isSolidEnemyMesh, (tri, obj, i0) => {
    let tag = tagCache.get(obj);
    if (tag === undefined) {
      tag = findAnimTag(obj, anim);
      tagCache.set(obj, tag);
    }
    const pid = obj.geometry.attributes.aPartId;
    const key = `${tag ? `${tag}:` : ''}bit${pid ? Math.round(pid.getX(i0)) : -1}`;
    let list = buckets.get(key);
    if (!list) buckets.set(key, (list = []));
    list.push(tri);
  });
  return buckets;
}

const mergeBuckets = (b, keys) => keys.flatMap((k) => b.get(k) || []);
const makePart = (id, role, obb, extra = {}) =>
  Object.freeze({
    id,
    role,
    cx: roundN(obb.cx),
    cy: roundN(obb.cy),
    cz: roundN(obb.cz),
    hx: roundN(obb.hx),
    hy: roundN(obb.hy),
    hz: roundN(obb.hz),
    rx: roundN(obb.rx || 0),
    ry: roundN(obb.ry || 0),
    rz: roundN(obb.rz || 0),
    ...extra,
  });

function computeBroadRadius(parts, buckets) {
  let maxR = 0;
  for (const tris of buckets.values()) {
    for (let i = 0; i < tris.length; i++) {
      for (let j = 0; j < 3; j++) maxR = Math.max(maxR, Math.hypot(...tris[i][j]));
    }
  }
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    maxR = Math.max(maxR, Math.hypot(p.cx, p.cy, p.cz) + Math.hypot(p.hx, p.hy, p.hz));
  }
  return Math.ceil((maxR + 0.25) * 20) / 20;
}

const fitSimple = (b, specs) =>
  specs.map(([id, role, src, opts, extra]) =>
    makePart(id, role, fitTriBox(typeof src === 'string' ? b.get(src) : src, opts), extra)
  );

function fitXFoil(b) {
  return fitSimple(b, [
    ['eye', 'weakpoint', 'bit-1', { fitYaw: false, minHalf: 0.36, pad: 0.14 }],
    ['core', 'body', 'bit0', { fitYaw: false, minHalf: 0.28, pad: 0.04 }],
    ['foil_diag_a', 'limb', 'bit1', { fitYaw: false, fitRoll: true, minHalf: 0.14 }, { detachBit: 1 }],
    ['foil_diag_b', 'limb', 'bit2', { fitYaw: false, fitRoll: true, minHalf: 0.14 }, { detachBit: 2 }],
  ]);
}

function fitSkimmer(b) {
  const b0 = b.get('bit0') || [];
  return fitSimple(b, [
    ['canopy', 'weakpoint', 'bit-1', { fitYaw: false, minHalf: 0.36, pad: 0.12 }],
    ['bridge', 'body', filterTris(b0, (x) => Math.abs(x) <= 0.62), { fitYaw: false, minHalf: 0.18 }],
    ['pontoon_l', 'body', filterTris(b0, (x) => x < -0.52), { fitYaw: false, minHalf: 0.22 }],
    ['pontoon_r', 'body', filterTris(b0, (x) => x > 0.52), { fitYaw: false, minHalf: 0.22 }],
  ]);
}

function fitFrigate(b) {
  const b0 = b.get('bit0') || [];
  return fitSimple(b, [
    ['dorsal_fin', 'weakpoint', filterTris(b0, (_x, y) => y >= 0.95), { fitYaw: false, minHalf: 0.45 }],
    ['hull', 'body', filterTris(b0, (_x, y) => y < 1.05), { fitYaw: false, minHalf: 0.5 }],
    ['ventral_fin', 'limb', 'bit3', { fitYaw: false, minHalf: 0.35 }, { detachBit: 3 }],
    ['pod_l', 'limb', 'bit1', { fitYaw: false, minHalf: 0.35 }, { detachBit: 1 }],
    ['pod_r', 'limb', 'bit2', { fitYaw: false, minHalf: 0.35 }, { detachBit: 2 }],
  ]);
}

function fitCrawler(b) {
  const b0 = b.get('bit0') || [];
  return fitSimple(b, [
    ['visor', 'weakpoint', 'bit-1', { fitYaw: false, minHalf: 0.34, pad: 0.14 }],
    ['turret', 'body', filterTris(b0, (_x, y) => y >= 0.72), { fitYaw: false, minHalf: 0.26 }],
    ['hull', 'body', filterTris(b0, (_x, y) => y < 0.85), { fitYaw: false, minHalf: 0.35 }],
  ]);
}

function fitGunship(b) {
  return fitSimple(b, [
    ['cockpit', 'weakpoint', 'bit-1', { fitYaw: false, minHalf: 0.42, pad: 0.16 }],
    ['hull', 'body', 'bit0', { fitYaw: false, minHalf: 0.4 }],
    ['wing_l', 'limb', 'bit3', { fitYaw: true, fitRoll: false, minHalf: 0.2 }, { detachBit: 3 }],
    ['wing_r', 'limb', 'bit4', { fitYaw: true, fitRoll: false, minHalf: 0.2 }, { detachBit: 4 }],
    ['rotor_l', 'limb', 'rotorL:bit0', { fitYaw: false, minHalf: 0.32 }, { detachBit: 1 }],
    ['rotor_r', 'limb', 'rotorR:bit0', { fitYaw: false, minHalf: 0.32 }, { detachBit: 2 }],
  ]);
}

function fitInterceptor(b) {
  const wOpts = {
    fitYaw: true,
    fitRoll: false,
    splitAxis: 0,
    maxBoxes: 2,
    targetFillRatio: 0.85,
    minGain: 0.08,
    minHalf: 0.12,
  };
  return [
    ...fitSimple(b, [
      ['eye', 'weakpoint', 'bit-1', { fitYaw: false, minHalf: 0.32, pad: 0.14 }],
      ['core', 'body', 'bit0', { fitYaw: false, minHalf: 0.24 }],
    ]),
    ...fitMultiObbFromTriangles(b.get('bit1') || [], wOpts).map((o) =>
      makePart('wing_l', 'limb', o, { detachBit: 1 })
    ),
    ...fitMultiObbFromTriangles(b.get('bit2') || [], wOpts).map((o) =>
      makePart('wing_r', 'limb', o, { detachBit: 2 })
    ),
  ];
}

function fitBird(root, b, headId, headZCut) {
  const bodyAll = mergeBuckets(b, ['bit0', 'bit-1']);
  const headObb = fitTriBox(
    filterTris(bodyAll, (_x, _y, z) => z >= headZCut),
    { fitYaw: false, minHalf: 0.34 }
  );
  const torso = fitMultiObbFromTriangles(
    filterTris(bodyAll, (_x, _y, z) => z < headZCut + 0.25),
    {
      fitYaw: false,
      splitAxis: 2,
      maxBoxes: 2,
      targetFillRatio: 0.85,
      minGain: 0.08,
      minHalf: 0.24,
    }
  );
  const anim = root.userData?.anim || {};
  const wOpts = {
    fitYaw: true,
    fitRoll: true,
    splitAxis: 0,
    maxBoxes: 2,
    targetFillRatio: 0.86,
    minGain: 0.08,
    minHalf: 0.14,
  };
  const pushWings = (id, node, keys, detachBit, wingSide) => {
    const [pivotX, pivotY, pivotZ] = getNodeLocalPos(root, node);
    return fitMultiObbFromTriangles(mergeBuckets(b, keys), wOpts).map((o) =>
      makePart(id, 'limb', o, { detachBit, wingSide, pivotX, pivotY, pivotZ })
    );
  };
  return [
    makePart(headId, 'weakpoint', headObb),
    ...torso.map((o) => makePart('body', 'body', o)),
    ...pushWings('wing_l', anim.wingR, ['wingR:bit0', 'wingR:bit-1'], 1, -1),
    ...pushWings('wing_r', anim.wingL, ['wingL:bit0', 'wingL:bit-1'], 2, 1),
  ];
}

function fitPiranha(b) {
  const headAll = mergeBuckets(b, ['bit-1', 'jawPivot:bit-1']);
  const torsoAll = mergeBuckets(b, ['bit0', 'jawPivot:bit-1']);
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
  return [
    makePart(
      'jaw_head',
      'weakpoint',
      fitTriBox(
        filterTris(headAll, (_x, _y, z) => z >= 0.9),
        { fitYaw: false, minHalf: 0.4 }
      )
    ),
    ...torso.map((o) => makePart('torso', 'body', o)),
    ...fitSimple(b, [
      ['fin_l', 'limb', 'bit1', { fitYaw: true, minHalf: 0.15 }, { detachBit: 1 }],
      ['fin_r', 'limb', 'bit2', { fitYaw: true, minHalf: 0.15 }, { detachBit: 2 }],
    ]),
  ];
}

function fitCayman(b) {
  const bodyAll = mergeBuckets(b, ['bit0', 'bit-1']);
  const out = [
    makePart('core', 'weakpoint', fitTriBox(b.get('coreSpinner:bit-1'), { fitYaw: false, minHalf: 0.6 })),
    makePart(
      'chassis',
      'body',
      fitObbFromPoints(
        flattenTris(bodyAll).filter(([, y, z]) => y <= 1.0 && z <= 1.85),
        { fitYaw: false, minHalf: 0.4 }
      )
    ),
    makePart(
      'mandibles',
      'body',
      fitTriBox(
        filterTris(bodyAll, (_x, _y, z) => z > 1.65),
        { fitYaw: false, minHalf: 0.35 }
      )
    ),
  ];
  for (let i = 0; i < 4; i++) {
    const bit = i + 1;
    const [lower, upper] = clipTrianglesByPlaneY(b.get(`legsPivot:bit${bit}`) || [], 0.52);
    out.push(
      makePart(`leg_upper_${i}`, 'limb', fitTriBox(upper, { fitYaw: true, fitRoll: true, minHalf: 0.2 }), {
        detachBit: bit,
        spiderLeg: true,
      }),
      makePart(`leg_lower_${i}`, 'limb', fitTriBox(lower, { fitYaw: true, fitRoll: true, minHalf: 0.22 }), {
        detachBit: bit,
        spiderLeg: true,
      })
    );
  }
  return out;
}

/** Computes geometry-derived multi-OBB hitbox profiles for ALL 10 enemy classes from live Three.js rigs. */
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
  for (const [key, makeMesh, fitFn] of builders) {
    const root = makeMesh();
    const buckets = collectEnemyMeshBuckets(root);
    const parts = fitFn(root, buckets);
    profiles[key] = Object.freeze({
      broadRadius: computeBroadRadius(parts, buckets),
      parts: Object.freeze(parts),
    });
  }
  return Object.freeze(profiles);
}
