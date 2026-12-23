// @ts-check
import * as THREE from 'three';
import { HIT_ZONE_ROLE, setObbAxesFromQuat } from './enemyHitboxes.js';

/**
 * @typedef {Object} ShipHitboxPartSpec
 * @property {string} id Sub-part identifier.
 * @property {string} group Structural assembly group name.
 * @property {boolean} critical True if part belongs to the critical core.
 * @property {number} damageScale Multiplier applied to incoming damage on this part.
 * @property {number} cx Local X center (units).
 * @property {number} cy Local Y center (units).
 * @property {number} cz Local Z center (units).
 * @property {number} hx Local X half-extent (units).
 * @property {number} hy Local Y half-extent (units).
 * @property {number} hz Local Z half-extent (units).
 * @property {number} rx Local Euler X rotation (rad).
 * @property {number} ry Local Euler Y rotation (rad).
 * @property {number} rz Local Euler Z rotation (rad).
 *
 * @typedef {Object} BossLocalBox
 * @property {number} lx Local X offset (units).
 * @property {number} ly Local Y offset (units).
 * @property {number} lz Local Z offset (units).
 * @property {number} hx Local X half-extent (units).
 * @property {number} hy Local Y half-extent (units).
 * @property {number} hz Local Z half-extent (units).
 * @property {number} rotZ Local Z roll angle (rad).
 *
 * @typedef {BossLocalBox & { nodeKey: string, id: string }} BossArmorBox
 *
 * @typedef {Object} BossBoaAutoParts
 * @property {Readonly<BossLocalBox>} skull
 * @property {Readonly<BossLocalBox>} upperJaw
 * @property {Readonly<BossLocalBox>} lowerJaw
 * @property {Readonly<BossLocalBox>} spineProto
 *
 * @typedef {Object} BossAutoHitboxes
 * @property {readonly Readonly<BossLocalBox>[]} shieldGens
 * @property {readonly Readonly<BossLocalBox>[]} barbettes
 * @property {Readonly<BossLocalBox>} core
 * @property {Readonly<BossLocalBox>} shutterL
 * @property {Readonly<BossLocalBox>} shutterR
 * @property {readonly Readonly<BossArmorBox>[]} armor
 * @property {Readonly<BossBoaAutoParts> | null} boaParts
 *
 * @typedef {Object} BossHitMeta
 * @property {string} id Hitbox identifier.
 * @property {string} kind Zone category (`shield_gen`, `barbette`, `core`, `armor`, `boa_head`, `boa_spine`).
 * @property {import('./enemyHitboxes.js').HitZoneRole} role Semantic hit-zone role.
 * @property {object | null} targetRef Target sub-component or boss reference for weakpoints.
 * @property {boolean} physical True if the volume exerts physical ship collision.
 * @property {number} damageMul Damage multiplier (`0` for armor, `1` for vulnerable zones).
 *
 * @typedef {Object} BossNodeEntry
 * @property {THREE.Object3D} group
 * @property {boolean} alive
 *
 * @typedef {Object} BossSpineSegment
 * @property {THREE.Object3D} group
 * @property {number} [girth]
 *
 * @typedef {Object} BossEntity
 * @property {THREE.Object3D} [root]
 * @property {THREE.Object3D} [carrierHull]
 * @property {THREE.Object3D} [hullRig]
 * @property {THREE.Object3D} [bridgeCoreGroup]
 * @property {THREE.Object3D} [shutterL]
 * @property {THREE.Object3D} [shutterR]
 * @property {THREE.Object3D} [headGroup]
 * @property {THREE.Object3D} [upperJaw]
 * @property {THREE.Object3D} [lowerJaw]
 * @property {BossNodeEntry[]} [shieldGens]
 * @property {BossNodeEntry[]} [barbettes]
 * @property {BossSpineSegment[]} [spineSegments]
 * @property {string} [subPhase]
 * @property {boolean} [isSerpentine]
 * @property {boolean} [_matricesSynced]
 * @property {boolean} [_matrixCacheTickActive]
 * @property {BossAutoHitboxes} [autoHitboxes]
 */

const sp = (id, group, critical, damageScale, cx, cy, cz, hx, hy, hz, rx = 0, ry = 0, rz = 0) =>
  Object.freeze({ id, group, critical, damageScale, cx, cy, cz, hx, hy, hz, rx, ry, rz });
const bb = (lx, ly, lz, hx, hy, hz, rotZ = 0) => Object.freeze({ lx, ly, lz, hx, hy, hz, rotZ });
const ba = (nodeKey, id, lx, ly, lz, hx, hy, hz, rotZ = 0) =>
  Object.freeze({ nodeKey, id, lx, ly, lz, hx, hy, hz, rotZ });
const rep = (n, box) => Object.freeze(Array.from({ length: n }, () => box));

const R_W = HIT_ZONE_ROLE.WEAKPOINT;
const R_A = HIT_ZONE_ROLE.ARMOR;

/**
 * Multi-OBB compound airframe decomposition of the Arwing MK-IV (14 sub-boxes across 8 logical parts,
 * matching `createArwingRig()` scaled `0.68`). Replaces the monolithic 63.6 u^3 brick with ~11 u^3
 * of tight oriented sub-volumes, reporting struck parts (`id`, `group`) and progressive detachment.
 * @type {readonly Readonly<ShipHitboxPartSpec>[]}
 */
export const SHIP_HITBOX_PARTS = Object.freeze([
  sp('nose', 'core', true, 1, 0, 0.006, -2.841, 0.364, 0.265, 1.273),
  sp('fuselage', 'core', true, 1, 0, 0.136, 0.154, 0.694, 0.462, 1.722),
  sp('gdiff_l', 'left_gdiff', false, 0.9, -0.769, 0.249, -1.411, 0.168, 0.586, 1.139, 0, 0, 0.381),
  sp('gdiff_l', 'left_gdiff', false, 0.9, -0.829, 0.509, 0.867, 0.251, 0.874, 1.139, 0, 0, 0.389),
  sp('gdiff_r', 'right_gdiff', false, 0.9, 0.769, 0.249, -1.411, 0.168, 0.586, 1.139, 0, 0, -0.381),
  sp('gdiff_r', 'right_gdiff', false, 0.9, 0.829, 0.509, 0.867, 0.251, 0.874, 1.139, 0, 0, -0.389),
  sp('wing_inner_l', 'left_wing', false, 0.75, -0.945, -0.034, 0.786, 0.262, 0.111, 0.888, 0, 0, 0.18),
  sp('wing_inner_l', 'left_wing', false, 0.75, -1.363, -0.082, 1.017, 0.182, 0.103, 0.738, 0, 0, 0.076),
  sp('wing_inner_l', 'left_wing', false, 0.75, -1.768, -0.011, 1.24, 0.232, 0.054, 0.61, 0, 0, -0.163),
  sp('wing_inner_r', 'right_wing', false, 0.75, 0.945, -0.034, 0.786, 0.262, 0.111, 0.888, 0, 0, -0.18),
  sp('wing_inner_r', 'right_wing', false, 0.75, 1.363, -0.082, 1.017, 0.182, 0.103, 0.738, 0, 0, -0.076),
  sp('wing_inner_r', 'right_wing', false, 0.75, 1.768, -0.011, 1.24, 0.232, 0.054, 0.61, 0, 0, 0.163),
  sp('wing_tip_l', 'left_wing_tip', false, 0.6, -2.218, 0.075, 1.888, 0.189, 0.099, 0.731, 0, -0.504, -0.676),
  sp('wing_tip_r', 'right_wing_tip', false, 0.6, 2.218, 0.075, 1.888, 0.189, 0.099, 0.731, 0, 0.504, 0.676),
]);

const _axisZ = new THREE.Vector3(0, 0, 1);
/** @type {import('./enemyHitboxes.js').EnemyObb} */
const _bossObb = {
  center: new THREE.Vector3(),
  axes: [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)],
  half: [1, 1, 1],
  quat: new THREE.Quaternion(),
};
const _bossMeta = {
  id: '',
  kind: 'armor',
  role: HIT_ZONE_ROLE.ARMOR,
  targetRef: null,
  physical: false,
  damageMul: 0,
};
const _bPos = new THREE.Vector3();
const _bQuat = new THREE.Quaternion();
const _bScale = new THREE.Vector3();
const _bOff = new THREE.Vector3();
const _bRotQ = new THREE.Quaternion();

function emitNodeObb(node, lx, ly, lz, hx, hy, hz, id, kind, role, targetRef, physical, emit, rotZ = 0) {
  if (!node) return false;
  node.matrixWorld.decompose(_bPos, _bQuat, _bScale);
  const sx = Math.abs(_bScale.x) || 1;
  const sy = Math.abs(_bScale.y) || 1;
  const sz = Math.abs(_bScale.z) || 1;
  _bOff.set(lx * sx, ly * sy, lz * sz).applyQuaternion(_bQuat);
  _bossObb.center.set(_bPos.x + _bOff.x, _bPos.y + _bOff.y, _bPos.z + _bOff.z);
  if (rotZ) {
    _bRotQ.setFromAxisAngle(_axisZ, rotZ);
    _bossObb.quat.multiplyQuaternions(_bQuat, _bRotQ);
  } else {
    _bossObb.quat.copy(_bQuat);
  }
  setObbAxesFromQuat(_bossObb, _bossObb.quat);
  _bossObb.half[0] = hx * sx;
  _bossObb.half[1] = hy * sy;
  _bossObb.half[2] = hz * sz;
  _bossMeta.id = id;
  _bossMeta.kind = kind;
  _bossMeta.role = role;
  _bossMeta.targetRef = targetRef;
  _bossMeta.physical = physical;
  _bossMeta.damageMul = role === HIT_ZONE_ROLE.ARMOR ? 0 : 1;
  emit(_bossObb, _bossMeta);
}

function emitBox(node, box, id, kind, role, targetRef, physical, emit) {
  if (node && box) {
    emitNodeObb(
      node,
      box.lx,
      box.ly,
      box.lz,
      box.hx,
      box.hy,
      box.hz,
      id,
      kind,
      role,
      targetRef,
      physical,
      emit,
      box.rotZ || 0
    );
  }
}

function emitAutoBossList(nodes, boxes, prefix, kind, role, emit) {
  for (let i = 0; i < nodes.length; i++) {
    const rec = nodes[i];
    if (rec?.alive && boxes[i]) emitBox(rec.group, boxes[i], `${prefix}_${i}`, kind, role, rec, false, emit);
  }
}

function emitAutoBossBoaParts(b, bp, emit) {
  emitBox(b.headGroup, bp.skull, 'boa_skull', 'boa_head', R_A, null, true, emit);
  emitBox(b.upperJaw, bp.upperJaw, 'boa_upper_jaw', 'boa_head', R_A, null, true, emit);
  emitBox(b.lowerJaw, bp.lowerJaw, 'boa_lower_jaw', 'boa_head', R_A, null, true, emit);
  const spb = bp.spineProto;
  const segs = b.spineSegments || [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const g = seg.girth || 1;
    emitNodeObb(
      seg.group,
      spb.lx * g,
      spb.ly * g,
      spb.lz,
      spb.hx * g,
      spb.hy * g,
      spb.hz,
      `boa_spine_${i}`,
      'boa_spine',
      R_A,
      null,
      true,
      emit
    );
  }
}

function emitAutoBossHitboxes(b, emit) {
  const ah = b.autoHitboxes;
  if (b.subPhase === 'A')
    emitAutoBossList(b.shieldGens || [], ah.shieldGens, 'shield_gen', 'shield_gen', R_W, emit);
  if (b.subPhase === 'B') emitBox(b.bridgeCoreGroup, ah.core, 'bridge_core', 'core', R_W, b, false, emit);
  emitAutoBossList(b.barbettes || [], ah.barbettes, 'barbette', 'barbette', R_W, emit);
  if (!b.isSerpentine || b.subPhase === 'B') {
    emitBox(b.shutterL, ah.shutterL, 'shutter_l', 'armor', R_A, null, false, emit);
    emitBox(b.shutterR, ah.shutterR, 'shutter_r', 'armor', R_A, null, false, emit);
  }
  for (let i = 0; i < ah.armor.length; i++) {
    const a = ah.armor[i];
    emitBox(b[a.nodeKey] || b.carrierHull, a, a.id, 'armor', R_A, null, false, emit);
  }
  if (ah.boaParts) emitAutoBossBoaParts(b, ah.boaParts, emit);
}

/**
 * Synchronizes a boss's world-matrix hierarchy at most once while its per-tick
 * matrix cache is clean. Returns true when an actual `updateMatrixWorld(true)`
 * traversal ran, false on cache hit or missing root.
 * @param {BossEntity | null | undefined} b Boss state.
 * @param {boolean} [force=false] Bypass clean cache and force traversal.
 * @returns {boolean} True if matrices were updated.
 */
export function syncBossMatrices(b, force = false) {
  if (!b?.root) return false;
  if (!force && b._matricesSynced) return false;
  b.root.updateMatrixWorld(true);
  b._matricesSynced = true;
  return true;
}

/**
 * Marks a boss's cached world matrices dirty after any transform mutation.
 * @param {BossEntity | null | undefined} b Boss state.
 * @returns {void}
 */
export function invalidateBossMatrices(b) {
  if (b) b._matricesSynced = false;
}

/**
 * Unified declarative SSOT boss hitbox emitter (zero allocations, non-reentrant) covering
 * Iron Bastion (S1), Canyon Goliath (S2), and Amazon Mecha-Boa (S3) via `b.autoHitboxes`.
 * Yields shared scratch objects `_bossObb` and `_bossMeta` that MUST NOT be retained across calls.
 * @param {BossEntity | null | undefined} b Boss state.
 * @param {(obb: import('./enemyHitboxes.js').EnemyObb, meta: BossHitMeta) => void} emit Visitor callback.
 * @returns {void}
 */
export function forEachBossHitbox(b, emit) {
  if (!b?.root || !b.autoHitboxes) return;
  if (!b._matricesSynced) {
    b.root.updateMatrixWorld(true);
    if (b._matrixCacheTickActive) b._matricesSynced = true;
  }
  emitAutoBossHitboxes(b, emit);
}

/**
 * Geometry-derived node-local multi-OBB tables for all 3 bosses (auto-synced by `task hitboxes:sync`
 * directly from live Three.js boss rigs via `attachBossAutoHitboxes()`, zero boot OBB-fitting cost).
 * @type {Readonly<{ ironBastion: Readonly<BossAutoHitboxes>, canyonGoliath: Readonly<BossAutoHitboxes>, amazonBoa: Readonly<BossAutoHitboxes> }>}
 */
export const BOSS_AUTO_HITBOXES = Object.freeze({
  ironBastion: Object.freeze({
    shieldGens: rep(3, bb(0, 2.2, 0, 1.69, 1.664, 1.664)),
    barbettes: rep(4, bb(0, 0.7, -0.675, 1.664, 0.7, 2.425)),
    core: bb(0, 0, 0, 1.84, 1.84, 1.84),
    shutterL: bb(0, 0, 0, 1.2, 2.3, 0.4),
    shutterR: bb(0, 0, 0, 1.2, 2.3, 0.4),
    armor: Object.freeze([
      ba('carrierHull', 'hull_0', 0, 3.779, -25.774, 15.581, 4.571, 10.346),
      ba('carrierHull', 'hull_1', 0, 4.075, 4.345, 17.49, 4.875, 19.774),
      ba('carrierHull', 'hull_2', 0, 3.771, 31.62, 13.919, 4.418, 7.5),
      ba('carrierHull', 'superstructure_0', 3.2, 16.275, 14.25, 2.691, 7.325, 3.12),
      ba('carrierHull', 'superstructure_1', 3.2, 13.375, 20.75, 2.852, 4.425, 3.12),
    ]),
    boaParts: null,
  }),
  canyonGoliath: Object.freeze({
    shieldGens: rep(4, bb(0, 0, -2, 3.29, 2.85, 2.807)),
    barbettes: rep(4, bb(0, 0.015, -0.675, 1.15, 0.6, 1.825)),
    core: bb(0, 0, 0, 1.978, 1.978, 1.978),
    shutterL: bb(0, 0, 0, 1.1, 1.8, 0.65),
    shutterR: bb(0, 0, 0, 1.1, 1.8, 0.65),
    armor: Object.freeze([
      ba('hullRig', 'core_hull', 0, -0.029, 4.15, 4.6, 4.229, 6.35),
      ba('hullRig', 'arm_l', -8.4, 0, 1.65, 3.8, 1.556, 3.85),
      ba('hullRig', 'arm_r', 8.4, 0, 1.65, 3.8, 1.556, 3.85),
      ba('hullRig', 'arm_top', 0, 7.05, 1.65, 1.782, 2.85, 3.85),
      ba('hullRig', 'arm_bot', 0, -6.175, 1.65, 1.782, 3.075, 3.85),
      ba('hullRig', 'blade_0', 6.57, 6.207, 2, 0.5, 4.48, 3.5, -0.722),
      ba('hullRig', 'blade_1', -6.569, 6.206, 2, 0.5, 4.48, 3.5, 0.722),
      ba('hullRig', 'blade_2', -9.387, -9.387, 1.275, 0.5, 0.5, 1.725, -0.785),
      ba('hullRig', 'blade_3', 9.387, -9.387, 1.275, 0.5, 0.5, 1.725, 0.785),
    ]),
    boaParts: null,
  }),
  amazonBoa: Object.freeze({
    shieldGens: rep(4, bb(0, 0, 0, 2.88, 2.88, 2.88)),
    barbettes: rep(4, bb(0, 0.005, 0.575, 1.05, 0.6, 1.625)),
    core: bb(0, 0, 0, 2.42, 2.383, 2.291),
    shutterL: bb(0, 0, 0, 0.875, 1.175, 0.575),
    shutterR: bb(0, 0, 0, 0.875, 1.175, 0.575),
    armor: Object.freeze([]),
    boaParts: Object.freeze({
      skull: bb(0, 0.025, -1, 2.542, 1.825, 1.148),
      upperJaw: bb(0, 0.825, 3.2, 2.34, 0.786, 2.304),
      lowerJaw: bb(0, -0.055, 3, 1.944, 0.712, 2.16),
      spineProto: bb(0, -0.134, 0, 2.107, 1.502, 2.05),
    }),
  }),
});
