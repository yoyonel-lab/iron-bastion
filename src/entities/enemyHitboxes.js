// @ts-check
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

/**
 * @typedef {import('./hitboxExtractUtils.js').TriTuple} TriTuple
 * @typedef {import('./hitboxExtractUtils.js').ObbSpec} ObbSpec
 * @typedef {import('./enemies.js').EnemyTextures} EnemyTextures
 * @typedef {Object} EnemyHitboxPartSpec
 * @property {string} id
 * @property {'weakpoint' | 'body' | 'limb'} role
 * @property {number} cx
 * @property {number} cy
 * @property {number} cz
 * @property {number} hx
 * @property {number} hy
 * @property {number} hz
 * @property {number} rx
 * @property {number} ry
 * @property {number} rz
 * @property {number} [detachBit]
 * @property {number} [wingSide]
 * @property {number} [pivotX]
 * @property {number} [pivotY]
 * @property {number} [pivotZ]
 * @property {boolean} [spiderLeg]
 *
 * @typedef {Object} EnemyHitboxProfile
 * @property {number} broadRadius Bounding sphere radius (m).
 * @property {readonly EnemyHitboxPartSpec[]} parts
 */

const BROAD_RADIUS_PAD_M = 0.25;
const SPIDER_LEG_SPLIT_Y = 0.52;

/** @param {THREE.Object3D} obj */
function isSolidEnemyMesh(obj) {
  const m = /** @type {THREE.Mesh} */ (obj);
  if (!m.isMesh || !m.visible || !m.geometry?.attributes?.position) return false;
  const mat = /** @type {THREE.Material | undefined} */ (m.material);
  if (m.userData?.isWake || m.userData?.isVfx || mat?.blending === THREE.AdditiveBlending) return false;
  return !(mat?.transparent && mat?.depthWrite === false && m.geometry?.type === 'PlaneGeometry');
}

function findAnimTag(node, anim) {
  if (!anim) return '';
  for (const [key, val] of Object.entries(anim)) {
    if (!val?.isObject3D) continue;
    for (let cur = node; cur; cur = cur.parent) if (cur === val) return key;
  }
  return '';
}

/**
 * @param {THREE.Group} root
 * @returns {Map<string, TriTuple[]>}
 */
function collectEnemyMeshBuckets(root) {
  const anim = root.userData?.anim || null;
  /** @type {Map<string, TriTuple[]>} */
  const buckets = new Map();
  /** @type {Map<THREE.Object3D, string>} */
  const tagCache = new Map();
  collectMeshTriangles(root, isSolidEnemyMesh, (tri, obj, i0) => {
    let tag = tagCache.get(obj);
    if (tag === undefined) tagCache.set(obj, (tag = findAnimTag(obj, anim)));
    const pid = obj.geometry.attributes.aPartId;
    const key = `${tag ? `${tag}:` : ''}bit${pid ? Math.round(pid.getX(i0)) : -1}`;
    let list = buckets.get(key);
    if (!list) buckets.set(key, (list = []));
    list.push(tri);
  });
  return buckets;
}

/**
 * @param {Map<string, TriTuple[]>} b
 * @param {string[]} keys
 * @returns {TriTuple[]}
 */
const mergeB = (b, keys) => keys.flatMap((k) => b.get(k) || []);

/**
 * @param {string} id
 * @param {'weakpoint' | 'body' | 'limb'} role
 * @param {ObbSpec} o
 * @param {Partial<EnemyHitboxPartSpec>} [extra]
 * @returns {Readonly<EnemyHitboxPartSpec>}
 */
const mkPart = (id, role, o, extra) =>
  Object.freeze({
    id,
    role,
    cx: roundN(o.cx),
    cy: roundN(o.cy),
    cz: roundN(o.cz),
    hx: roundN(o.hx),
    hy: roundN(o.hy),
    hz: roundN(o.hz),
    rx: roundN(o.rx || 0),
    ry: roundN(o.ry || 0),
    rz: roundN(o.rz || 0),
    ...extra,
  });
const fb = (minHalf, extra) => ({ fitYaw: false, minHalf, ...extra });

/**
 * @param {Map<string, TriTuple[]>} b
 * @param {Array<[string, 'weakpoint' | 'body' | 'limb', string | TriTuple[], Record<string, any>, Partial<EnemyHitboxPartSpec>?]>} specs
 */
const fitSimple = (b, specs) =>
  specs.map(([id, role, src, opts, extra]) =>
    mkPart(
      id,
      role,
      /** @type {ObbSpec} */ (fitTriBox(typeof src === 'string' ? b.get(src) || [] : src, opts)),
      extra
    )
  );
const fitMulti = (tris, axis, maxBoxes, ratio, minHalf, extra) =>
  fitMultiObbFromTriangles(tris || [], {
    fitYaw: false,
    splitAxis: axis,
    maxBoxes,
    targetFillRatio: ratio,
    minGain: 0.08,
    minHalf,
    ...extra,
  });

function computeBroadRadius(parts, buckets) {
  let maxR = 0;
  for (const tris of buckets.values())
    for (const t of tris) for (let j = 0; j < 3; j++) maxR = Math.max(maxR, Math.hypot(...t[j]));
  for (const p of parts) maxR = Math.max(maxR, Math.hypot(p.cx, p.cy, p.cz) + Math.hypot(p.hx, p.hy, p.hz));
  return Math.ceil((maxR + BROAD_RADIUS_PAD_M) * 20) / 20;
}

const fitXFoil = (b) =>
  fitSimple(b, [
    ['eye', 'weakpoint', 'bit-1', fb(0.36, { pad: 0.14 })],
    ['core', 'body', 'bit0', fb(0.28, { pad: 0.04 })],
    ['foil_diag_a', 'limb', 'bit1', fb(0.14, { fitRoll: true }), { detachBit: 1 }],
    ['foil_diag_b', 'limb', 'bit2', fb(0.14, { fitRoll: true }), { detachBit: 2 }],
  ]);

const fitSkimmer = (b) => {
  const b0 = b.get('bit0') || [];
  return fitSimple(b, [
    ['canopy', 'weakpoint', 'bit-1', fb(0.36, { pad: 0.12 })],
    ['bridge', 'body', filterTris(b0, (x) => Math.abs(x) <= 0.62), fb(0.18)],
    ['pontoon_l', 'body', filterTris(b0, (x) => x < -0.52), fb(0.22)],
    ['pontoon_r', 'body', filterTris(b0, (x) => x > 0.52), fb(0.22)],
  ]);
};

const fitFrigate = (b) => {
  const b0 = b.get('bit0') || [];
  return fitSimple(b, [
    ['dorsal_fin', 'weakpoint', filterTris(b0, (_x, y) => y >= 0.95), fb(0.45)],
    ['hull', 'body', filterTris(b0, (_x, y) => y < 1.05), fb(0.5)],
    ['ventral_fin', 'limb', 'bit3', fb(0.35), { detachBit: 3 }],
    ['pod_l', 'limb', 'bit1', fb(0.35), { detachBit: 1 }],
    ['pod_r', 'limb', 'bit2', fb(0.35), { detachBit: 2 }],
  ]);
};

const fitCrawler = (b) => {
  const b0 = b.get('bit0') || [];
  return fitSimple(b, [
    ['visor', 'weakpoint', 'bit-1', fb(0.34, { pad: 0.14 })],
    ['turret', 'body', filterTris(b0, (_x, y) => y >= 0.72), fb(0.26)],
    ['hull', 'body', filterTris(b0, (_x, y) => y < 0.85), fb(0.35)],
  ]);
};

const fitGunship = (b) =>
  fitSimple(b, [
    ['cockpit', 'weakpoint', 'bit-1', fb(0.42, { pad: 0.16 })],
    ['hull', 'body', 'bit0', fb(0.4)],
    ['wing_l', 'limb', 'bit3', { fitYaw: true, fitRoll: false, minHalf: 0.2 }, { detachBit: 3 }],
    ['wing_r', 'limb', 'bit4', { fitYaw: true, fitRoll: false, minHalf: 0.2 }, { detachBit: 4 }],
    ['rotor_l', 'limb', 'rotorL:bit0', fb(0.32), { detachBit: 1 }],
    ['rotor_r', 'limb', 'rotorR:bit0', fb(0.32), { detachBit: 2 }],
  ]);

const fitInterceptor = (b) => [
  ...fitSimple(b, [
    ['eye', 'weakpoint', 'bit-1', fb(0.32, { pad: 0.14 })],
    ['core', 'body', 'bit0', fb(0.24)],
  ]),
  ...fitMulti(b.get('bit1'), 0, 2, 0.85, 0.12, { fitYaw: true, fitRoll: false }).map((o) =>
    mkPart('wing_l', 'limb', o, { detachBit: 1 })
  ),
  ...fitMulti(b.get('bit2'), 0, 2, 0.85, 0.12, { fitYaw: true, fitRoll: false }).map((o) =>
    mkPart('wing_r', 'limb', o, { detachBit: 2 })
  ),
];

function fitBird(root, b, headId, headZCut) {
  const bodyAll = mergeB(b, ['bit0', 'bit-1']);
  const anim = root.userData?.anim || {};
  const pushWings = (id, node, keys, detachBit, wingSide) => {
    const [pivotX, pivotY, pivotZ] = getNodeLocalPos(root, node);
    return fitMulti(mergeB(b, keys), 0, 2, 0.86, 0.14, { fitYaw: true, fitRoll: true }).map((o) =>
      mkPart(id, 'limb', o, { detachBit, wingSide, pivotX, pivotY, pivotZ })
    );
  };
  return [
    mkPart(
      headId,
      'weakpoint',
      /** @type {ObbSpec} */ (
        fitTriBox(
          filterTris(bodyAll, (_x, _y, z) => z >= headZCut),
          fb(0.34)
        )
      )
    ),
    ...fitMulti(
      filterTris(bodyAll, (_x, _y, z) => z < headZCut + 0.25),
      2,
      2,
      0.85,
      0.24
    ).map((o) => mkPart('body', 'body', o)),
    ...pushWings('wing_l', anim.wingR, ['wingR:bit0', 'wingR:bit-1'], 1, -1),
    ...pushWings('wing_r', anim.wingL, ['wingL:bit0', 'wingL:bit-1'], 2, 1),
  ];
}

function fitPiranha(b) {
  const headAll = mergeB(b, ['bit-1', 'jawPivot:bit-1']);
  const torsoAll = mergeB(b, ['bit0', 'jawPivot:bit-1']);
  return [
    mkPart(
      'jaw_head',
      'weakpoint',
      /** @type {ObbSpec} */ (
        fitTriBox(
          filterTris(headAll, (_x, _y, z) => z >= 0.9),
          fb(0.4)
        )
      )
    ),
    ...fitMulti(
      filterTris(torsoAll, (_x, _y, z) => z < 1.25),
      2,
      2,
      0.86,
      0.3
    ).map((o) => mkPart('torso', 'body', o)),
    ...fitSimple(b, [
      ['fin_l', 'limb', 'bit1', { fitYaw: true, minHalf: 0.15 }, { detachBit: 1 }],
      ['fin_r', 'limb', 'bit2', { fitYaw: true, minHalf: 0.15 }, { detachBit: 2 }],
    ]),
  ];
}

function fitCayman(b) {
  const bodyAll = mergeB(b, ['bit0', 'bit-1']);
  const out = [
    mkPart('core', 'weakpoint', /** @type {ObbSpec} */ (fitTriBox(b.get('coreSpinner:bit-1') || [], fb(0.6)))),
    mkPart(
      'chassis',
      'body',
      /** @type {ObbSpec} */ (
        fitObbFromPoints(
          flattenTris(bodyAll).filter(([, y, z]) => y <= 1 && z <= 1.85),
          fb(0.4)
        )
      )
    ),
    mkPart(
      'mandibles',
      'body',
      /** @type {ObbSpec} */ (
        fitTriBox(
          filterTris(bodyAll, (_x, _y, z) => z > 1.65),
          fb(0.35)
        )
      )
    ),
  ];
  for (let i = 0; i < 4; i++) {
    const bit = i + 1;
    const [lower, upper] = clipTrianglesByPlaneY(b.get(`legsPivot:bit${bit}`) || [], SPIDER_LEG_SPLIT_Y);
    out.push(
      mkPart(
        `leg_upper_${i}`,
        'limb',
        /** @type {ObbSpec} */ (fitTriBox(upper, { fitYaw: true, fitRoll: true, minHalf: 0.2 })),
        {
          detachBit: bit,
          spiderLeg: true,
        }
      ),
      mkPart(
        `leg_lower_${i}`,
        'limb',
        /** @type {ObbSpec} */ (fitTriBox(lower, { fitYaw: true, fitRoll: true, minHalf: 0.22 })),
        {
          detachBit: bit,
          spiderLeg: true,
        }
      )
    );
  }
  return out;
}

/**
 * Computes geometry-derived multi-OBB hitbox profiles for ALL 10 enemy classes from live Three.js rigs.
 * @param {EnemyTextures | null} [textures=null]
 * @returns {Readonly<Record<string, Readonly<EnemyHitboxProfile>>>}
 */
export function computeAllEnemyHitboxProfiles(textures = null) {
  const dummy = new THREE.DataTexture(new Uint8Array(64).fill(200), 4, 4);
  const tex = textures || { venomMap: dummy, armorMap: dummy };
  /** @type {Array<[string, () => THREE.Group, (r: THREE.Group, b: Map<string, TriTuple[]>) => Readonly<EnemyHitboxPartSpec>[]]>} */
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
  /** @type {Record<string, Readonly<EnemyHitboxProfile>>} */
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
