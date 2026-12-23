// @ts-check
import * as THREE from 'three';

/** Fallback broadphase collision sphere radius (units) when an enemy lacks a profile. */
const DEFAULT_ENEMY_BROADPHASE_RADIUS = 2.4;
/** Angular pitch scale (rad) applied to spider-robot legs per unit of hop lift. */
const SPIDER_LEG_PITCH_SCALE = 0.24;
/** Vertical drop scale (units) applied to spider-robot legs per unit of hop lift. */
const SPIDER_LEG_DROP_SCALE = 0.26;

/**
 * @typedef {'weakpoint' | 'body' | 'limb' | 'armor'} HitZoneRole
 * @typedef {Object} HitZoneSpec
 * @property {number} damageMul Damage multiplier for hits on this zone.
 * @property {number | null} debugHex F4 debug wireframe color hex, or `null` for default.
 *
 * @typedef {Object} EnemyHitboxPart
 * @property {string} id Part identifier.
 * @property {HitZoneRole} role Semantic hit-zone role.
 * @property {number} damageMul Damage multiplier.
 * @property {number} cx Local X center (units).
 * @property {number} cy Local Y center (units).
 * @property {number} cz Local Z center (units).
 * @property {number} hx Local X half-extent (units).
 * @property {number} hy Local Y half-extent (units).
 * @property {number} hz Local Z half-extent (units).
 * @property {number} rx Local Euler X rotation (rad).
 * @property {number} ry Local Euler Y rotation (rad).
 * @property {number} rz Local Euler Z rotation (rad).
 * @property {boolean} hasRot Whether local Euler rotation is non-zero.
 * @property {THREE.Quaternion} localQuat Precomputed local rotation quaternion.
 * @property {number} detachBit Bit index in `e.detachedMask` (0 = non-detachable).
 * @property {boolean} spiderLeg True for animated spider-robot leg parts.
 * @property {number} wingSide Wing flap sign (`-1` left, `+1` right, `0` none).
 * @property {number} pivotX Wing flap local pivot X (units).
 * @property {number} pivotY Wing flap local pivot Y (units).
 * @property {number} pivotZ Wing flap local pivot Z (units).
 *
 * @typedef {Object} EnemyHitboxProfile
 * @property {number} broadRadius Unscaled broadphase radius (units).
 * @property {readonly EnemyHitboxPart[]} parts Frozen part list.
 *
 * @typedef {Object} EnemyObb
 * @property {THREE.Vector3} center World-space OBB center.
 * @property {THREE.Vector3[]} axes Orthonormal local axes in world space `[X, Y, Z]`.
 * @property {number[]} half Scaled half-extents `[hx, hy, hz]` (units).
 * @property {THREE.Quaternion} quat World orientation quaternion.
 *
 * @typedef {Object} EnemyEntityLike
 * @property {string} [kind]
 * @property {number} [variant]
 * @property {number} [radius]
 * @property {number} [baseScale]
 * @property {number} [age]
 * @property {number} [patternOffset]
 * @property {boolean} [isDiving]
 * @property {THREE.Vector3} [currPos]
 * @property {THREE.Quaternion} [currQuat]
 * @property {number} [wingFlap]
 * @property {number} [renderWingFlap]
 * @property {number} [spiderLift]
 * @property {number} [renderSpiderLift]
 * @property {number} [detachedMask]
 */

const ep = (broadRadius, parts) => Object.freeze({ broadRadius, parts: Object.freeze(parts) });

/**
 * Semantic hit-zone roles shared by enemies and bosses (SSOT for damage multipliers & F4 debug colors).
 * @type {Readonly<{ WEAKPOINT: 'weakpoint', BODY: 'body', LIMB: 'limb', ARMOR: 'armor' }>}
 */
export const HIT_ZONE_ROLE = Object.freeze({
  WEAKPOINT: 'weakpoint',
  BODY: 'body',
  LIMB: 'limb',
  ARMOR: 'armor',
});
const R_W = HIT_ZONE_ROLE.WEAKPOINT;
const R_B = HIT_ZONE_ROLE.BODY;
const R_L = HIT_ZONE_ROLE.LIMB;
const R_A = HIT_ZONE_ROLE.ARMOR;

/**
 * Damage multiplier and F4 debug color metadata keyed by {@link HIT_ZONE_ROLE}.
 * @type {Readonly<Record<HitZoneRole, Readonly<HitZoneSpec>>>}
 */
export const HIT_ZONE_SPEC = Object.freeze({
  [R_W]: Object.freeze({ damageMul: 1.5, debugHex: 0xfde047 }),
  [R_B]: Object.freeze({ damageMul: 1.0, debugHex: null }),
  [R_L]: Object.freeze({ damageMul: 0.65, debugHex: 0x94a3b8 }),
  [R_A]: Object.freeze({ damageMul: 0.0, debugHex: 0x64748b }),
});

const _partEuler = new THREE.Euler();

/**
 * Constructs a frozen enemy hit-zone part specification.
 * @param {string} id
 * @param {HitZoneRole} role
 * @param {number} cx
 * @param {number} cy
 * @param {number} cz
 * @param {number} hx
 * @param {number} hy
 * @param {number} hz
 * @param {number} [rx=0]
 * @param {number} [ry=0]
 * @param {number} [rz=0]
 * @param {number | number[]} [meta=0] Detach bit index, or `[detachBit, spiderLeg, wingSide, pivotX, pivotY, pivotZ]`.
 * @returns {Readonly<EnemyHitboxPart>}
 */
function dp(id, role, cx, cy, cz, hx, hy, hz, rx = 0, ry = 0, rz = 0, meta = 0) {
  const hasRot = Boolean(rx || ry || rz);
  const localQuat = hasRot
    ? new THREE.Quaternion().setFromEuler(_partEuler.set(rx, ry, rz, 'YXZ'))
    : new THREE.Quaternion();
  const spec = HIT_ZONE_SPEC[role] || HIT_ZONE_SPEC[R_B];
  const isArr = Array.isArray(meta);
  return Object.freeze({
    id,
    role,
    damageMul: spec.damageMul,
    cx,
    cy,
    cz,
    hx,
    hy,
    hz,
    rx,
    ry,
    rz,
    hasRot,
    localQuat,
    detachBit: isArr ? meta[0] || 0 : meta || 0,
    spiderLeg: Boolean(isArr && meta[1]),
    wingSide: isArr ? meta[2] || 0 : 0,
    pivotX: isArr ? meta[3] || 0 : 0,
    pivotY: isArr ? meta[4] || 0 : 0,
    pivotZ: isArr ? meta[5] || 0 : 0,
  });
}

/**
 * Deterministic wing-flap angle (rad) shared by 60Hz physics hitboxes and 120Hz bird animation.
 * @param {EnemyEntityLike | null | undefined} e Enemy instance.
 * @param {number} timeSec Elapsed game time (s).
 * @returns {number} Flap angle (rad).
 */
export function computeEnemyWingFlap(e, timeSec) {
  if (e?.isDiving) return -0.24 + Math.sin(timeSec * 4.5) * 0.05;
  return Math.sin(timeSec * 11.5 + (e?.age || 0) * 3.0 + (e?.patternOffset || 0)) * 0.48;
}

/**
 * Multi-zone OBB collision & hurtbox profiles for all 9 enemy craft classes (plus Toucan/Macaw variants).
 * Auto-derived from real 3D meshes by `task hitboxes:sync` (`src/entities/enemyHitboxes.js`).
 * @type {Readonly<Record<string, Readonly<EnemyHitboxProfile>>>}
 */
export const ENEMY_HITBOXES = Object.freeze({
  xfoil: ep(3.5, [
    dp('eye', R_W, 0, 0.06, -1.75, 0.36, 0.36, 0.36),
    dp('core', R_B, 0, 0.03, -0.1, 0.46, 0.33, 2.14),
    dp('foil_diag_a', R_L, 0, 0, 0.375, 2.75, 0.14, 0.675, 0, 0, 0.63, 1),
    dp('foil_diag_b', R_L, 0, 0, 0.375, 2.75, 0.14, 0.675, 0, 0, -0.61, 2),
  ]),
  skimmer: ep(3.45, [
    dp('canopy', R_W, 0, 0.42, -0.2, 0.4, 0.4, 0.4),
    dp('bridge', R_B, 0, 0.231, 0.25, 0.58, 0.18, 0.85),
    dp('pontoon_l', R_B, -0.945, 0.1, -0.25, 0.365, 0.28, 2.15),
    dp('pontoon_r', R_B, 0.945, 0.1, -0.25, 0.365, 0.28, 2.15),
  ]),
  frigate: ep(6.95, [
    dp('dorsal_fin', R_W, 0, 1.996, 0.4, 0.72, 1.204, 1.8),
    dp('hull', R_B, 0, 0.155, -0.1, 4.4, 0.935, 4.7),
    dp('ventral_fin', R_L, 0, -1.65, 0.45, 0.6, 0.95, 1.45, 0, 0, 0, 3),
    dp('pod_l', R_L, -3.8, 0.1, 1.01, 0.48, 0.42, 1.61, 0, 0, 0, 1),
    dp('pod_r', R_L, 3.8, 0.1, 1.01, 0.48, 0.42, 1.61, 0, 0, 0, 2),
  ]),
  crawler: ep(4.1, [
    dp('visor', R_W, 0, 1.08, -1.04, 0.565, 0.34, 0.34),
    dp('turret', R_B, -0.311, 1.023, -0.325, 1.131, 0.327, 2.425),
    dp('hull', R_B, 0, 0.267, -0.1, 1.85, 0.617, 2.2),
  ]),
  gunship: ep(6.1, [
    dp('cockpit', R_W, 0, 0.52, -2.55, 0.585, 0.42, 0.42),
    dp('hull', R_B, 0, 0.19, 0.1, 1.45, 0.91, 3.7),
    dp('wing_l', R_L, -2.961, 0.55, 0.026, 1.541, 0.75, 0.909, 0, -0.043, 0, 3),
    dp('wing_r', R_L, 2.961, 0.55, 0.026, 1.541, 0.75, 0.909, 0, 0.043, 0, 4),
    dp('rotor_l', R_L, -3.8, 1.32, -0.2, 1.25, 0.32, 1.25, 0, 0, 0, 1),
    dp('rotor_r', R_L, 3.8, 1.32, -0.2, 1.25, 0.32, 1.25, 0, 0, 0, 2),
  ]),
  interceptor: ep(3.35, [
    dp('eye', R_W, 0, 0.12, -1.55, 0.32, 0.32, 0.32),
    dp('core', R_B, 0, 0.06, -0.275, 0.553, 0.28, 2.125),
    dp('wing_l', R_L, -0.787, 0, 1.343, 0.257, 0.12, 1.007, 0, 0, 0, 1),
    dp('wing_l', R_L, -1.551, -0.096, 0.068, 0.297, 0.12, 1.482, 0, 0.54, 0, 1),
    dp('wing_r', R_L, 0.787, 0, 1.343, 0.257, 0.12, 1.007, 0, 0, 0, 2),
    dp('wing_r', R_L, 1.551, -0.096, 0.068, 0.297, 0.12, 1.482, 0, -0.54, 0, 2),
  ]),
  wasp_toucan: ep(4.3, [
    dp('beak_head', R_W, 0, 0.055, 2.285, 0.545, 0.505, 1.465),
    dp('body', R_B, 0, 0.02, -1.335, 0.85, 0.6, 2.485),
    dp('wing_l', R_L, -1.581, 0.314, -0.775, 1.046, 0.14, 0.675, 0, 0, -0.124, [1, 0, -1, -0.55, 0.18, -0.1]),
    dp('wing_l', R_L, -3.007, 0.481, -1.032, 0.398, 0.14, 0.316, 0, 0, -0.129, [1, 0, -1, -0.55, 0.18, -0.1]),
    dp('wing_r', R_L, 1.581, 0.314, -0.775, 1.046, 0.14, 0.675, 0, 0, 0.124, [2, 0, 1, 0.55, 0.18, -0.1]),
    dp('wing_r', R_L, 3.007, 0.481, -1.032, 0.398, 0.14, 0.316, 0, 0, 0.129, [2, 0, 1, 0.55, 0.18, -0.1]),
  ]),
  wasp_macaw: ep(4.8, [
    dp('head', R_W, 0, 0.06, 1.225, 0.66, 0.5, 1.125),
    dp('body', R_B, 0, 0.04, -1.255, 0.66, 0.52, 2.755),
    dp('wing_l', R_L, -1.501, 0.295, -0.65, 1.18, 0.14, 0.666, 0, -0.165, -0.042, [1, 0, -1, -0.45, 0.18, 0.2]),
    dp('wing_l', R_L, -3.377, -0.003, -1.014, 0.897, 0.14, 0.463, 0, -0.116, 0.341, [1, 0, -1, -0.45, 0.18, 0.2]),
    dp('wing_r', R_L, 1.501, 0.295, -0.65, 1.18, 0.14, 0.666, 0, 0.165, 0.042, [2, 0, 1, 0.45, 0.18, 0.2]),
    dp('wing_r', R_L, 3.377, -0.003, -1.014, 0.897, 0.14, 0.463, 0, 0.116, -0.341, [2, 0, 1, 0.45, 0.18, 0.2]),
  ]),
  piranha: ep(3.95, [
    dp('jaw_head', R_W, 0, 0.28, 2.205, 0.88, 0.7, 0.945),
    dp('torso', R_B, 0, 0.527, -2.052, 1.014, 0.7, 0.748),
    dp('torso', R_B, 0, 0.503, 0.086, 1.18, 0.963, 1.389),
    dp('fin_l', R_L, -1.725, 0.049, -0.7, 0.872, 0.15, 0.749, 0, -0.061, 0, 1),
    dp('fin_r', R_L, 1.725, 0.049, -0.7, 0.872, 0.15, 0.749, 0, 0.061, 0, 2),
  ]),
  cayman: ep(5.15, [
    dp('core', R_W, 0, 1.48, 0.15, 0.98, 0.68, 0.98),
    dp('chassis', R_B, 0, 0.186, 0.01, 1.55, 0.806, 1.81),
    dp('mandibles', R_B, 0, 0.125, 1.7, 0.85, 0.595, 1.05),
    dp('leg_upper_0', R_L, 1.914, 0.995, 1.455, 0.834, 0.475, 0.52, 0, -0.65, 0, [1, 1]),
    dp('leg_lower_0', R_L, 2.53, -0.235, 1.924, 0.553, 1.528, 0.42, 0, -0.65, 0.742, [1, 1]),
    dp('leg_upper_1', R_L, 1.914, 0.995, -1.455, 0.834, 0.475, 0.52, 0, 0.65, 0, [2, 1]),
    dp('leg_lower_1', R_L, 2.53, -0.235, -1.924, 0.553, 1.528, 0.42, 0, 0.65, 0.742, [2, 1]),
    dp('leg_upper_2', R_L, -1.914, 0.995, 1.455, 0.834, 0.475, 0.52, 0, 0.65, 0, [3, 1]),
    dp('leg_lower_2', R_L, -2.53, -0.235, 1.924, 0.553, 1.528, 0.42, 0, 0.65, -0.742, [3, 1]),
    dp('leg_upper_3', R_L, -1.914, 0.995, -1.455, 0.834, 0.475, 0.52, 0, -0.65, 0, [4, 1]),
    dp('leg_lower_3', R_L, -2.517, -0.271, -1.913, 0.57, 1.523, 0.42, 0, -0.65, -0.705, [4, 1]),
  ]),
});

/**
 * Resolves the multi-zone hitbox profile for an enemy entity, mapping `wasp` variants to Toucan/Macaw.
 * @param {EnemyEntityLike | null | undefined} e Enemy entity.
 * @returns {Readonly<EnemyHitboxProfile> | null} Profile or `null` if unknown.
 */
export function getEnemyHitboxProfile(e) {
  if (!e) return null;
  if (e.kind === 'wasp') return e.variant % 2 === 1 ? ENEMY_HITBOXES.wasp_macaw : ENEMY_HITBOXES.wasp_toucan;
  return ENEMY_HITBOXES[e.kind] || null;
}

/**
 * Computes the scaled broadphase collision radius (units) for an enemy entity.
 * @param {EnemyEntityLike | null | undefined} e Enemy entity.
 * @returns {number} Scaled broadphase radius (units).
 */
export function getEnemyBroadphaseRadius(e) {
  const profile = getEnemyHitboxProfile(e);
  if (!profile) return e?.radius || DEFAULT_ENEMY_BROADPHASE_RADIUS;
  return profile.broadRadius * (e.baseScale || 1);
}

const _enemyObb = {
  center: new THREE.Vector3(),
  axes: [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)],
  half: [1, 1, 1],
  quat: new THREE.Quaternion(),
};
const _eLocalOff = new THREE.Vector3();
const _idQuat = new THREE.Quaternion();
const _animQuat = new THREE.Quaternion();
const _axisX = new THREE.Vector3(1, 0, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);

function applyPartAnimation(p, wingFlap, spiderLift, baseQuat) {
  let lx = p.cx;
  let ly = p.cy;
  let lz = p.cz;
  let hasAnimQuat = false;
  if (p.wingSide && wingFlap) {
    const ang = p.wingSide * wingFlap;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const dx = lx - p.pivotX;
    const dy = ly - p.pivotY;
    lx = p.pivotX + dx * c - dy * s;
    ly = p.pivotY + dx * s + dy * c;
    _animQuat.setFromAxisAngle(_axisZ, ang);
    hasAnimQuat = true;
  } else if (p.spiderLeg && spiderLift) {
    const ang = -spiderLift * SPIDER_LEG_PITCH_SCALE;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const ry = ly * c - lz * s;
    const rz = ly * s + lz * c;
    ly = ry - spiderLift * SPIDER_LEG_DROP_SCALE;
    lz = rz;
    _animQuat.setFromAxisAngle(_axisX, ang);
    hasAnimQuat = true;
  }
  _eLocalOff.set(lx, ly, lz);
  if (hasAnimQuat) {
    _enemyObb.quat.multiplyQuaternions(baseQuat, _animQuat);
    if (p.hasRot) _enemyObb.quat.multiply(p.localQuat);
  } else if (p.hasRot) {
    _enemyObb.quat.multiplyQuaternions(baseQuat, p.localQuat);
  } else {
    _enemyObb.quat.copy(baseQuat);
  }
}

/**
 * Updates an OBB's three orthonormal `axes` vectors directly from a unit quaternion (zero allocations).
 * @param {{ axes: THREE.Vector3[] }} obb Target OBB whose `axes` are mutated.
 * @param {THREE.Quaternion} q Unit rotation quaternion.
 * @returns {void}
 */
export function setObbAxesFromQuat(obb, q) {
  const x = q.x;
  const y = q.y;
  const z = q.z;
  const w = q.w;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  obb.axes[0].set(1 - (yy + zz), xy + wz, xz - wy);
  obb.axes[1].set(xy - wz, 1 - (xx + zz), yz + wx);
  obb.axes[2].set(xz + wy, yz - wx, 1 - (xx + yy));
}

/**
 * Iterates every oriented hit-zone OBB of an enemy craft (zero allocations, non-reentrant),
 * tracking articulated sub-part animations (bird wing flap, spider leg hop).
 * Yields a shared scratch `_enemyObb` that MUST NOT be retained across iterations.
 * `emit(obb, part)` may return `true` to short-circuit iteration.
 * @param {EnemyEntityLike} e Enemy entity.
 * @param {(obb: EnemyObb, part: EnemyHitboxPart) => boolean | void} emit Visitor callback.
 * @param {THREE.Vector3 | null} [posOverride=null] Optional world position override.
 * @param {THREE.Quaternion | null} [quatOverride=null] Optional orientation override.
 * @param {boolean} [useRenderAnim=false] Use interpolated render animation values instead of sim values.
 * @returns {boolean} `true` if `emit` short-circuited iteration.
 */
export function forEachEnemyHitbox(e, emit, posOverride = null, quatOverride = null, useRenderAnim = false) {
  const profile = getEnemyHitboxProfile(e);
  if (!profile) return false;
  const pos = posOverride || e.currPos;
  if (!pos) return false;
  const q = quatOverride || e.currQuat || _idQuat;
  const sc = e.baseScale || 1;
  const wingFlap = useRenderAnim ? (e.renderWingFlap ?? e.wingFlap ?? 0) : e.wingFlap || 0;
  const spiderLift = useRenderAnim ? (e.renderSpiderLift ?? e.spiderLift ?? 0) : e.spiderLift || 0;
  const parts = profile.parts;
  const detachedMask = e.detachedMask || 0;

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.detachBit && (detachedMask & (1 << p.detachBit)) !== 0) continue;
    applyPartAnimation(p, wingFlap, spiderLift, q);
    _eLocalOff.multiplyScalar(sc).applyQuaternion(q);
    _enemyObb.center.set(pos.x + _eLocalOff.x, pos.y + _eLocalOff.y, pos.z + _eLocalOff.z);
    setObbAxesFromQuat(_enemyObb, _enemyObb.quat);
    _enemyObb.half[0] = p.hx * sc;
    _enemyObb.half[1] = p.hy * sc;
    _enemyObb.half[2] = p.hz * sc;
    if (emit(_enemyObb, p)) return true;
  }
  return false;
}
