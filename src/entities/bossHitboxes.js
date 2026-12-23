// @ts-check
import * as THREE from 'three';
import { clipTrianglesByPlaneY, fitMultiObbFromTriangles, fitObbFromPoints } from '../core/obbFitter.js';
import { appendMeshTriangles, filterTris, fitTriBox, getNodeLocalPos, roundN } from './hitboxExtractUtils.js';

/**
 * @typedef {import('./hitboxExtractUtils.js').Vec3Tuple} Vec3Tuple
 * @typedef {import('./hitboxExtractUtils.js').TriTuple} TriTuple
 * @typedef {import('./hitboxExtractUtils.js').ObbSpec} ObbSpec
 * @typedef {Object} BossLocalBox
 * @property {number} lx
 * @property {number} ly
 * @property {number} lz
 * @property {number} hx
 * @property {number} hy
 * @property {number} hz
 * @property {number} rotZ
 *
 * @typedef {BossLocalBox & { nodeKey: string, id: string }} BossArmorBox
 * @typedef {Object} BossAutoHitboxes
 * @property {readonly (Readonly<BossLocalBox> | null)[]} shieldGens
 * @property {readonly (Readonly<BossLocalBox> | null)[]} barbettes
 * @property {Readonly<BossLocalBox> | null} core
 * @property {Readonly<BossLocalBox> | null} shutterL
 * @property {Readonly<BossLocalBox> | null} shutterR
 * @property {readonly Readonly<BossArmorBox>[]} armor
 * @property {Readonly<{
 *   skull: Readonly<BossLocalBox> | null,
 *   upperJaw: Readonly<BossLocalBox> | null,
 *   lowerJaw: Readonly<BossLocalBox> | null,
 *   spineProto: Readonly<BossLocalBox>
 * }> | null} boaParts
 *
 * @typedef {Object} BossRigLike
 * @property {THREE.Object3D} [root]
 * @property {THREE.Object3D} [carrierHull]
 * @property {THREE.Object3D} [hullRig]
 * @property {THREE.Object3D} [headGroup]
 * @property {THREE.Object3D} [upperJaw]
 * @property {THREE.Object3D} [lowerJaw]
 * @property {THREE.Object3D} [bridgeCoreGroup]
 * @property {THREE.Object3D} [coreSphere]
 * @property {THREE.Object3D} [shutterL]
 * @property {THREE.Object3D} [shutterR]
 * @property {Array<{ group: THREE.Object3D }>} [shieldGens]
 * @property {Array<{ group: THREE.Object3D }>} [barbettes]
 * @property {THREE.InstancedMesh[]} [spineInsts]
 * @property {THREE.Object3D} [beamGroup]
 * @property {THREE.Object3D} [beamTelegraphPivot]
 * @property {THREE.Object3D} [beamChargeOrb]
 * @property {THREE.Object3D[]} [eyeBeams]
 * @property {THREE.Object3D[]} [eyeTelegraphs]
 * @property {THREE.Object3D[]} [eyeChargeOrbs]
 * @property {boolean} [isSerpentine]
 * @property {boolean} [isAerial]
 * @property {Readonly<BossAutoHitboxes> | null} [autoHitboxes]
 */

const DECK_SPLIT_Y = 8.95;
const BOA_SPINE_MAX_Y = 1.85;

const [_vA, _mRel] = [new THREE.Vector3(), new THREE.Matrix4()];

const buildBossVfxExcludeSet = (boss) =>
  new Set(
    [
      boss.beamGroup,
      boss.beamTelegraphPivot,
      boss.beamChargeOrb,
      ...(boss.eyeBeams || []),
      ...(boss.eyeTelegraphs || []),
      ...(boss.eyeChargeOrbs || []),
    ].filter(Boolean)
  );

function isSolidBossMesh(obj, opts = {}) {
  const m = /** @type {THREE.Mesh} */ (obj);
  if (!m?.isMesh || (!opts.allowHidden && !m.visible) || !m.geometry?.attributes?.position) return false;
  const mat = /** @type {THREE.Material | undefined} */ (m.material);
  return Boolean(
    mat &&
    !(/** @type {{ isShaderMaterial?: boolean }} */ (mat).isShaderMaterial) &&
    (opts.allowAdditive || mat.blending !== THREE.AdditiveBlending)
  );
}

/**
 * @param {THREE.Object3D | undefined} rootNode
 * @param {Set<THREE.Object3D>} excludeSet
 * @param {{ allowHidden?: boolean, allowAdditive?: boolean, requireVisibleNode?: boolean }} opts
 * @param {(obj: THREE.Mesh, relMat: THREE.Matrix4) => void} onMesh
 */
function walkBossMeshes(rootNode, excludeSet, opts, onMesh) {
  if (!rootNode) return;
  rootNode.updateMatrixWorld(true);
  const invRoot = rootNode.matrixWorld.clone().invert();
  const walk = (obj) => {
    if (!obj || excludeSet.has(obj) || (opts.requireVisibleNode && !obj.visible)) return;
    if (isSolidBossMesh(obj, opts)) {
      onMesh(/** @type {THREE.Mesh} */ (obj), _mRel.copy(invRoot).multiply(obj.matrixWorld));
    }
    for (const ch of obj.children || []) walk(ch);
  };
  walk(rootNode);
}

function collectLocalTriangles(rootNode, excludeSet, opts = {}) {
  /** @type {TriTuple[]} */
  const tris = [];
  walkBossMeshes(rootNode, excludeSet, opts, (obj, rel) => appendMeshTriangles(obj, rel, (t) => tris.push(t)));
  return tris;
}

function collectLocalPoints(rootNode, excludeSet) {
  /** @type {Vec3Tuple[]} */
  const pts = [];
  walkBossMeshes(rootNode, excludeSet, { requireVisibleNode: true }, (obj, rel) => {
    const pos = obj.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      _vA.fromBufferAttribute(pos, i).applyMatrix4(rel);
      pts.push([_vA.x, _vA.y, _vA.z]);
    }
  });
  return pts;
}

const makeArmor = (nodeKey, id, o, hx = o.hx, hz = o.hz, rotZ = 0) =>
  Object.freeze({ nodeKey, id, lx: o.cx, ly: o.cy, lz: o.cz, hx, hy: o.hy, hz, rotZ });

/**
 * @param {THREE.Object3D | undefined} node
 * @param {Set<THREE.Object3D>} excludeSet
 * @param {Record<string, any>} [options={}]
 * @returns {Readonly<BossLocalBox> | null}
 */
function fitNodeBox(node, excludeSet, options = {}) {
  let tris = collectLocalTriangles(node, excludeSet, {
    allowHidden: Boolean(options.allowHidden),
    allowAdditive: Boolean(options.allowAdditive),
  });
  if (Number.isFinite(options.minY)) tris = clipTrianglesByPlaneY(tris, options.minY)[1];
  if (Number.isFinite(options.maxY)) tris = clipTrianglesByPlaneY(tris, options.maxY)[0];
  if (!tris.length) return null;
  const o = fitTriBox(tris, { fitYaw: false, fitRoll: false, ...options });
  if (!o) return null;
  const rSpin = options.spinSweepY ? Math.max(o.hx, o.hz) : null;
  const [scX, scY] = [options.insetX ?? 1, options.insetY ?? 1];
  return Object.freeze({
    lx: roundN(o.cx),
    ly: roundN(o.cy),
    lz: roundN(o.cz),
    hx: roundN((rSpin ?? o.hx) * scX),
    hy: roundN((options.spinSweepY ? Math.max(o.hy, /** @type {number} */ (rSpin)) : o.hy) * scY),
    hz: roundN((rSpin ?? o.hz) * scX),
    rotZ: roundN(o.rz || 0),
  });
}

function fitIronBastionArmor(boss, exclSub) {
  const hullTris = collectLocalTriangles(boss.carrierHull, exclSub);
  const hasCore = Boolean(boss.bridgeCoreGroup);
  const [cx, cy, cz] =
    hasCore && boss.carrierHull ? getNodeLocalPos(boss.carrierHull, boss.bridgeCoreGroup, 1e9) : [0, 0, 0];
  const notInCore = (x, y, z) => !hasCore || Math.abs(x - cx) > 3.2 || Math.abs(y - cy) > 2.6 || z > cz + 2.4;
  const [belowDeck, aboveDeck] = clipTrianglesByPlaneY(hullTris, DECK_SPLIT_Y);
  const lower = fitMultiObbFromTriangles(filterTris(belowDeck, notInCore), {
    fitYaw: false,
    fitRoll: false,
    splitAxis: 2,
    maxBoxes: 3,
    targetFillRatio: 0.9,
    minGain: 0.04,
  });
  const upper = fitMultiObbFromTriangles(
    filterTris(aboveDeck, (x, y, z) => z >= 9.5 && notInCore(x, y, z)),
    { fitYaw: false, fitRoll: false, splitAxis: 2, maxBoxes: 2, targetFillRatio: 0.95, minGain: 0.02 }
  );
  return [
    ...lower.map((o, i) => makeArmor('carrierHull', `hull_${i}`, o)),
    ...upper.map((o, i) =>
      makeArmor('carrierHull', `superstructure_${i}`, o, roundN(o.hx * 0.92), roundN(o.hz * 0.96))
    ),
  ];
}

function fitGoliathArmor(boss, exclSub) {
  const pts = collectLocalPoints(boss.hullRig, exclSub);
  const isDiag = (x, y) => Math.abs(Math.abs(x) - Math.abs(y)) < 2.2 && Math.hypot(x, y) > 4.2;
  /** @type {Array<[string, (p: Vec3Tuple) => boolean, boolean]>} */
  const specs = [
    ['core_hull', ([x, y, z]) => Math.abs(x) <= 5 && Math.abs(y) <= 4.3 && z >= -2.4, false],
    ['arm_l', ([x, y]) => x < -4.2 && Math.abs(y) <= 1.6, false],
    ['arm_r', ([x, y]) => x > 4.2 && Math.abs(y) <= 1.6, false],
    ['arm_top', ([x, y]) => Math.abs(x) <= 1.8 && y > 2.8, false],
    ['arm_bot', ([x, y]) => Math.abs(x) <= 1.8 && y < -2.1, false],
    ['blade_0', ([x, y]) => x > 2.5 && y > 2.5 && isDiag(x, y), true],
    ['blade_1', ([x, y]) => x < -2.5 && y > 2.5 && isDiag(x, y), true],
    ['blade_2', ([x, y]) => x < -2.5 && y < -2.5 && isDiag(x, y), true],
    ['blade_3', ([x, y]) => x > 2.5 && y < -2.5 && isDiag(x, y), true],
  ];
  /** @type {Readonly<BossArmorBox>[]} */
  const armor = [];
  for (const [id, pred, fitRoll] of specs) {
    const sub = pts.filter(pred);
    if (sub.length < 4) continue;
    const o = fitObbFromPoints(sub, { fitYaw: false, fitRoll, minHalf: 0.5 });
    if (o) armor.push(makeArmor('hullRig', id, o, o.hx, o.hz, roundN(o.rz || 0)));
  }
  return armor;
}

function fitBoaSpinePrototype(boss) {
  const pos = boss.spineInsts?.[0]?.geometry?.attributes?.position;
  /** @type {Vec3Tuple[]} */
  const pts = [];
  if (pos)
    for (let k = 0; k < pos.count; k++)
      if (pos.getY(k) <= BOA_SPINE_MAX_Y) pts.push([pos.getX(k), pos.getY(k), pos.getZ(k)]);
  if (!pts.length) return Object.freeze({ lx: 0, ly: 0.1, lz: 0, hx: 2.05, hy: 1.78, hz: 1.95, rotZ: 0 });
  const o = /** @type {ObbSpec} */ (fitObbFromPoints(pts, { fitYaw: false, fitRoll: false }));
  return Object.freeze({
    lx: o.cx,
    ly: o.cy,
    lz: o.cz,
    hx: roundN(o.hx * 0.86),
    hy: roundN(o.hy * 0.86),
    hz: o.hz,
    rotZ: 0,
  });
}

/**
 * Derives node-local OBBs for a boss rig from live Three.js geometry and attaches `boss.autoHitboxes`.
 * @param {BossRigLike | null | undefined} boss
 * @returns {Readonly<BossAutoHitboxes> | null}
 */
export function attachBossAutoHitboxes(boss) {
  if (!boss?.root) return null;
  boss.root.updateMatrixWorld(true);
  const exclVfx = buildBossVfxExcludeSet(boss);
  const exclSub = new Set(
    [
      ...exclVfx,
      boss.bridgeCoreGroup,
      boss.shutterL,
      boss.shutterR,
      ...(boss.shieldGens || []).map((g) => g.group),
      ...(boss.barbettes || []).map((b) => b.group),
    ].filter(Boolean)
  );
  const coreNode = boss.isSerpentine
    ? boss.bridgeCoreGroup || boss.coreSphere
    : boss.coreSphere || boss.bridgeCoreGroup;
  const coreInset = boss.isSerpentine ? 1 : 0.92;
  const headExcl = new Set([...exclVfx, boss.upperJaw, boss.lowerJaw, boss.bridgeCoreGroup].filter(Boolean));
  /** @type {Readonly<BossAutoHitboxes>} */
  const autoHitboxes = Object.freeze({
    shieldGens: Object.freeze(
      (boss.shieldGens || []).map((g) =>
        fitNodeBox(g.group, exclVfx, { minHalf: 0.8, allowAdditive: true, spinSweepY: Boolean(boss.isSerpentine) })
      )
    ),
    barbettes: Object.freeze((boss.barbettes || []).map((b) => fitNodeBox(b.group, exclVfx, { minHalf: 0.6 }))),
    core: fitNodeBox(coreNode, new Set([...exclVfx, boss.shutterL, boss.shutterR].filter(Boolean)), {
      minHalf: 1.2,
      allowHidden: true,
      allowAdditive: Boolean(boss.isSerpentine),
      insetX: coreInset,
      insetY: coreInset,
    }),
    shutterL: fitNodeBox(boss.shutterL, exclVfx, { minHalf: 0.35 }),
    shutterR: fitNodeBox(boss.shutterR, exclVfx, { minHalf: 0.35 }),
    armor: Object.freeze(
      boss.isSerpentine ? [] : boss.isAerial ? fitGoliathArmor(boss, exclSub) : fitIronBastionArmor(boss, exclSub)
    ),
    boaParts: boss.isSerpentine
      ? Object.freeze({
          skull: fitNodeBox(boss.headGroup, headExcl, { minHalf: 1, maxY: 1.85, insetX: 0.82 }),
          upperJaw: fitNodeBox(boss.upperJaw, exclVfx, {
            minHalf: 0.5,
            minY: -0.1,
            maxY: 1.75,
            insetX: 0.72,
            insetY: 0.85,
          }),
          lowerJaw: fitNodeBox(boss.lowerJaw, exclVfx, { minHalf: 0.4, insetX: 0.72, insetY: 0.65 }),
          spineProto: fitBoaSpinePrototype(boss),
        })
      : null,
  });
  boss.autoHitboxes = autoHitboxes;
  return autoHitboxes;
}
