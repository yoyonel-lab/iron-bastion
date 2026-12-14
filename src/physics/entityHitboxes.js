import * as THREE from 'three';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';

const sp = (id, group, critical, damageScale, cx, cy, cz, hx, hy, hz, rx = 0, ry = 0, rz = 0) =>
  Object.freeze({ id, group, critical, damageScale, cx, cy, cz, hx, hy, hz, rx, ry, rz });
const obs = (reboundScale, traumaScale, joltScale, partDamageSeverity, dynamicReaction, debugHex) =>
  Object.freeze({ reboundScale, traumaScale, joltScale, partDamageSeverity, dynamicReaction, debugHex });
const sb = (cx, cy, cz, hx, hy, hz, dmg, obsClass) => Object.freeze({ cx, cy, cz, hx, hy, hz, dmg, obsClass });
const ep = (broadRadius, parts) => Object.freeze({ broadRadius, parts: Object.freeze(parts) });
const bb = (lx, ly, lz, hx, hy, hz, rotZ = 0) => Object.freeze({ lx, ly, lz, hx, hy, hz, rotZ });
const ba = (nodeKey, id, lx, ly, lz, hx, hy, hz, rotZ = 0) =>
  Object.freeze({ nodeKey, id, lx, ly, lz, hx, hy, hz, rotZ });
const rep = (n, box) => Object.freeze(Array.from({ length: n }, () => box));

/**
 * 8-OBB compound airframe decomposition of the Arwing MK-IV (matching `createArwingRig()` scaled `0.68`).
 * Replaces the monolithic 63.6 u^3 brick with ~11 u^3 of tight oriented sub-volumes,
 * reporting exact struck parts (`id`, `group`) and supporting future progressive wing detachment via `active`.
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

/** Canonical physical material/behavior classes for corridor scenery obstacles. */
export const OBSTACLE_CLASS = Object.freeze({
  HEAVY_STRUCTURE: 'heavy_structure',
  ROCK_TERRAIN: 'rock_terrain',
  TIMBER_STRUCTURE: 'timber_structure',
  FLOATING_VESSEL: 'floating_vessel',
  FOLIAGE_CANOPY: 'foliage_canopy',
});
const OC = OBSTACLE_CLASS;

export const OBSTACLE_CLASS_SPEC = Object.freeze({
  [OC.HEAVY_STRUCTURE]: obs(1.0, 1.0, 1.0, 1.0, 'static', 0xfb923c),
  [OC.ROCK_TERRAIN]: obs(0.95, 0.95, 0.95, 0.9, 'static', 0xea580c),
  [OC.TIMBER_STRUCTURE]: obs(0.68, 0.72, 0.72, 0.55, 'sway', 0xfacc15),
  [OC.FLOATING_VESSEL]: obs(0.45, 0.5, 0.5, 0.25, 'buoyant_push', 0x38bdf8),
  [OC.FOLIAGE_CANOPY]: obs(0.22, 0.3, 0.32, 0.05, 'sway', 0x4ade80),
});

/** Resolves the frozen physical response profile for an obstacle class (defaults to HEAVY_STRUCTURE). */
export function getObstacleClassSpec(obsClass) {
  return OBSTACLE_CLASS_SPEC[obsClass] || OBSTACLE_CLASS_SPEC[OBSTACLE_CLASS.HEAVY_STRUCTURE];
}

/**
 * All corridor scenery kinds that carry solid player collision volumes.
 * Bank/framing scenery (`bastion`, `seastack`, `canyoncliff`, `junglebank`) is pure visual (0 hitbox).
 */
export const COLLIDABLE_SCENERY_KINDS = Object.freeze(
  new Set(['oilrig', 'bridge', 'butte', 'boulder', 'junglearch', 'raft', 'snag', 'islet', 'carbet', 'waterfall'])
);

function computeShipEnvelopeFromParts(parts) {
  let maxAbsX = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    maxAbsX = Math.max(maxAbsX, Math.abs(p.cx) + p.hx);
    minY = Math.min(minY, p.cy - p.hy);
    maxY = Math.max(maxY, p.cy + p.hy);
  }
  return { maxAbsX, minY, maxY };
}

const _shipEnv = computeShipEnvelopeFromParts(SHIP_HITBOX_PARTS);

/** Playable rail corridor lateral half-width (`x ∈ [-26, +26]`). Props centered outside are pure visual framing. */
export const CORRIDOR_BOUND_X = CORRIDOR_BOUNDS.boundX;
/** Max lateral reach of the Arwing wingtip derived from `CORRIDOR_BOUNDS.boundX + max(|cx|+hx)`. */
export const CORRIDOR_REACH_X = Number((CORRIDOR_BOUND_X + _shipEnv.maxAbsX).toFixed(2));
/** Min altitude above floor reachable by the Arwing lower hull derived from `CORRIDOR_BOUNDS.minY + min(cy-hy)`. */
export const CORRIDOR_MIN_REACH_Y = Number((CORRIDOR_BOUNDS.minY + _shipEnv.minY).toFixed(2));
/** Max altitude above floor reachable by the Arwing upper canopy derived from `CORRIDOR_BOUNDS.maxY + max(cy+hy)`. */
export const CORRIDOR_MAX_REACH_Y = Number((CORRIDOR_BOUNDS.maxY + _shipEnv.maxY).toFixed(2));

/** Returns true iff a world obstacle box intersects the playable flight corridor Ω (X, floor, and ceiling). */
export function isObstacleBoxReachable(cx, cy, hx, hy, hz = 0, rotY = 0, baseY = 0) {
  const ex = rotY ? hx * Math.abs(Math.cos(rotY)) + hz * Math.abs(Math.sin(rotY)) : hx;
  const relY = cy - baseY;
  return (
    Math.abs(cx) - ex <= CORRIDOR_BOUND_X && relY + hy >= CORRIDOR_MIN_REACH_Y && relY - hy <= CORRIDOR_MAX_REACH_Y
  );
}

/** Approximate horizontal & Z broadphase reject padding per scenery kind. */
export const SCENERY_BROADPHASE = Object.freeze({
  oilrig: Object.freeze({ rx: 21, rz: 16 }),
  bridge: Object.freeze({ rx: 29, rz: 6 }),
  butte: Object.freeze({ rx: 13, rz: 13 }),
  boulder: Object.freeze({ rx: 8, rz: 8 }),
  junglearch: Object.freeze({ rx: 44, rz: 7 }),
  raft: Object.freeze({ rx: 6, rz: 9 }),
  snag: Object.freeze({ rx: 6, rz: 6 }),
  islet: Object.freeze({ rx: 11, rz: 11 }),
  carbet: Object.freeze({ rx: 14, rz: 12 }),
  waterfall: Object.freeze({ rx: 37, rz: 32 }),
});

function rotXZ(lx, lz, rotY) {
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  return [lx * c + lz * s, -lx * s + lz * c];
}

/** Geometry-derived local multi-OBB profiles for all 12 collidable scenery prototypes (auto-synced by `task hitboxes:sync`). */
export const SCENERY_HITBOX_PROFILES = Object.freeze({
  oilrig: Object.freeze([
    sb(0, 13.9, 0, 13, 1.7, 9.5, 16, OC.HEAVY_STRUCTURE),
    sb(-10.5, 1.2, -7.5, 1.72, 1.2, 1.81, 18, OC.HEAVY_STRUCTURE),
    sb(-10.5, 7.28, -7.5, 1.06, 4.88, 1.11, 18, OC.HEAVY_STRUCTURE),
    sb(-10.5, 1.2, 7.5, 1.72, 1.2, 1.81, 18, OC.HEAVY_STRUCTURE),
    sb(-10.5, 7.28, 7.5, 1.06, 4.88, 1.11, 18, OC.HEAVY_STRUCTURE),
    sb(10.5, 1.2, -7.5, 1.72, 1.2, 1.81, 18, OC.HEAVY_STRUCTURE),
    sb(10.5, 7.28, -7.5, 1.06, 4.88, 1.11, 18, OC.HEAVY_STRUCTURE),
    sb(10.5, 1.2, 7.5, 1.72, 1.2, 1.81, 18, OC.HEAVY_STRUCTURE),
    sb(10.5, 7.28, 7.5, 1.06, 4.88, 1.11, 18, OC.HEAVY_STRUCTURE),
  ]),
  bridge: Object.freeze([
    sb(0, 15.25, 0, 24, 0.75, 3.6, 16, OC.HEAVY_STRUCTURE),
    sb(-17.5, 7, 0, 2.4, 7.4, 2.4, 18, OC.HEAVY_STRUCTURE),
    sb(17.5, 7, 0, 2.4, 7.4, 2.4, 18, OC.HEAVY_STRUCTURE),
    sb(-17.5, 18.2, 0, 0.7, 2.2, 0.7, 16, OC.HEAVY_STRUCTURE),
    sb(17.5, 18.2, 0, 0.7, 2.2, 0.7, 16, OC.HEAVY_STRUCTURE),
  ]),
  junglearch: Object.freeze([
    sb(0, 15.99, 0.07, 38, 1.49, 4.05, 16, OC.ROCK_TERRAIN),
    sb(-17.5, 3.47, 0, 3, 4.07, 3, 18, OC.ROCK_TERRAIN),
    sb(17.5, 3.47, 0, 3, 4.07, 3, 18, OC.ROCK_TERRAIN),
    sb(-12.66, 10.97, 0, 7.37, 3.43, 2.53, 18, OC.ROCK_TERRAIN),
    sb(13.16, 10.97, 0, 6.87, 3.43, 2.53, 18, OC.ROCK_TERRAIN),
    sb(-14.01, 17.55, 0, 4.75, 1.24, 3.64, 16, OC.ROCK_TERRAIN),
    sb(13.8, 17.55, 0, 4.96, 1.24, 3.64, 16, OC.ROCK_TERRAIN),
    sb(0, 17.25, 0.07, 18.76, 2.25, 4.05, 4, OC.FOLIAGE_CANOPY),
  ]),
  butte_tall: Object.freeze([
    sb(0.34, 1.78, -0.05, 4.61, 2.64, 5.27, 18, OC.ROCK_TERRAIN),
    sb(0.31, 7.07, -0.1, 4.5, 5.29, 4.31, 18, OC.ROCK_TERRAIN),
    sb(0.22, 17.65, -0.04, 2.88, 5.29, 2.46, 18, OC.ROCK_TERRAIN),
  ]),
  butte_short: Object.freeze([
    sb(-0.5, 1.64, 0.41, 6.56, 2.3, 6.46, 18, OC.ROCK_TERRAIN),
    sb(-0.06, 5.47, 0.37, 5.19, 3.07, 4.81, 18, OC.ROCK_TERRAIN),
    sb(-0.02, 10.07, 0.26, 3.64, 3.07, 3.52, 18, OC.ROCK_TERRAIN),
  ]),
  boulder: Object.freeze([sb(0.36, 0.9, 0.29, 3.49, 1.1, 3.03, 14, OC.ROCK_TERRAIN)]),
  raft: Object.freeze([
    sb(0, 0.5, 0, 1.9, 0.55, 3.92, 8, OC.FLOATING_VESSEL),
    sb(0, 1.88, 0.05, 1.35, 0.83, 1.45, 8, OC.FLOATING_VESSEL),
  ]),
  pirogue: Object.freeze([
    sb(0, 0.19, 0, 0.88, 0.66, 4.2, 7, OC.FLOATING_VESSEL),
    sb(0.32, 2.16, 1.59, 0.77, 1.31, 2.61, 7, OC.FLOATING_VESSEL),
  ]),
  snag: Object.freeze([
    sb(-0.28, 5.27, -0.19, 0.68, 5.51, 0.64, 12, OC.TIMBER_STRUCTURE),
    sb(0.9, 7.86, 0.15, 0.5, 2.91, 0.32, 12, OC.TIMBER_STRUCTURE),
    sb(-1.59, 7.41, -0.45, 0.64, 0.8, 0.3, 12, OC.TIMBER_STRUCTURE),
    sb(2.09, 4.72, -0.57, 0.69, 4.84, 1.27, 12, OC.TIMBER_STRUCTURE),
  ]),
  islet: Object.freeze([
    sb(-0.09, 0.69, -0.25, 5.91, 0.89, 5.82, 16, OC.ROCK_TERRAIN),
    sb(0.14, 4.09, -0.34, 0.72, 4.11, 0.6, 12, OC.TIMBER_STRUCTURE),
    sb(0.83, 9.6, 0, 4.49, 1, 4.4, 4, OC.FOLIAGE_CANOPY),
  ]),
  carbet: Object.freeze([
    sb(-1.49, 0.5, -0.37, 6.79, 1.3, 6.4, 13, OC.TIMBER_STRUCTURE),
    sb(1.15, 2.8, 0, 4.15, 1, 2.9, 13, OC.TIMBER_STRUCTURE),
    sb(-0.22, 4.93, 0, 3.44, 1.13, 3.4, 10, OC.TIMBER_STRUCTURE),
  ]),
  waterfall: Object.freeze([
    sb(-21.57, 6.48, -11.23, 9.43, 7.88, 15.23, 18, OC.ROCK_TERRAIN),
    sb(22.26, 6.52, -10.47, 8.74, 7.83, 14.47, 18, OC.ROCK_TERRAIN),
  ]),
});

function resolveSceneryProfileKey(kind, ud) {
  if (kind === 'raft') return ud.isPirogue ? 'pirogue' : 'raft';
  if (kind === 'butte') return (ud.height || 13) > 18 ? 'butte_tall' : 'butte_short';
  return kind;
}

function resolveSceneryPartTag(kind, b, idx) {
  if (b.part) return b.part;
  if (kind === 'oilrig') return idx === 0 ? 'deck' : 'leg';
  if (kind === 'bridge' || kind === 'junglearch') return idx === 0 ? 'deck' : idx <= 2 ? 'pier' : 'pylon';
  return `${kind}_${idx}`;
}

function emitProfileSceneryBoxes(px, py, pz, boxes, sc, rotY, emit, kind) {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const lx = b.cx * sc;
    const lz = b.cz * sc;
    const [ox, oz] = rotY ? rotXZ(lx, lz, rotY) : [lx, lz];
    emit(
      px + ox,
      py + b.cy * sc,
      pz + oz,
      b.hx * sc,
      b.hy * sc,
      b.hz * sc,
      b.dmg,
      rotY,
      b.obsClass,
      resolveSceneryPartTag(kind, b, i)
    );
  }
}

let _emitTarget = null;
let _emitBaseY = 0;

const CORRIDOR_CLIP_X = CORRIDOR_BOUND_X + 8.0;

function emitIfReachable(cx, cy, cz, hx, hy, hz, dmg, rotY = 0, obsClass = null, partId = null) {
  if (!isObstacleBoxReachable(cx, cy, hx, hy, hz, rotY, _emitBaseY)) return;
  const maxTop = _emitBaseY + CORRIDOR_MAX_REACH_Y;
  const bot = cy - hy;
  const top = Math.min(cy + hy, maxTop);
  if (top - bot <= 0.05) return;
  let outCx = cx;
  let outHx = hx;
  let outHz = hz;
  let outRotY = rotY;
  const ex = rotY ? hx * Math.abs(Math.cos(rotY)) + hz * Math.abs(Math.sin(rotY)) : hx;
  if (Math.abs(cx) + ex > CORRIDOR_CLIP_X) {
    const x0 = Math.max(-CORRIDOR_CLIP_X, cx - ex);
    const x1 = Math.min(CORRIDOR_CLIP_X, cx + ex);
    if (x1 - x0 <= 0.05) return;
    outCx = (x0 + x1) * 0.5;
    outHx = (x1 - x0) * 0.5;
    if (rotY) {
      outHz = hx * Math.abs(Math.sin(rotY)) + hz * Math.abs(Math.cos(rotY));
      outRotY = 0;
    }
  }
  _emitTarget(outCx, (bot + top) * 0.5, cz, outHx, (top - bot) * 0.5, outHz, dmg, outRotY, obsClass, partId);
}

/**
 * Emits every corridor-reachable solid world-space collision box of a scenery obstacle:
 * `emit(cx, cy, cz, hx, hy, hz, dmg, rotY, obsClass, partId)`.
 * Uses geometry-derived `SCENERY_HITBOX_PROFILES` (auto-synced from 3D prototypes).
 * Bank props centered outside `CORRIDOR_BOUND_X` (`|x| > 26`) are pure visual framing (0 boxes).
 */
export function emitSceneryHitboxes(s, emit, pos) {
  const ud = s?.mesh?.userData;
  if (!ud || !pos || Math.abs(pos.x) > CORRIDOR_BOUND_X) return;
  const profileKey = resolveSceneryProfileKey(s.kind, ud);
  const profileBoxes = SCENERY_HITBOX_PROFILES[profileKey];
  if (!profileBoxes?.length) return;
  const sc = s.mesh.scale?.x || 1;
  const rotY = s.mesh.rotation?.y || 0;
  const prevTarget = _emitTarget;
  const prevBaseY = _emitBaseY;
  _emitTarget = emit;
  _emitBaseY = pos.y;
  emitProfileSceneryBoxes(pos.x, pos.y, pos.z, profileBoxes, sc, rotY, emitIfReachable, s.kind);
  _emitTarget = prevTarget;
  _emitBaseY = prevBaseY;
}

let _reachProbeFound = false;
function markReachProbe() {
  _reachProbeFound = true;
}

/**
 * O(1) cached SSOT check: returns true iff scenery prop `s` is centered in the playable corridor
 * (`|x| <= 26`) and emits at least one collision box intersecting Ω.
 */
export function hasReachableObstacleHitbox(s) {
  if (!s || !COLLIDABLE_SCENERY_KINDS.has(s.kind)) return false;
  const pos = s.currPos || s.mesh?.position;
  if (!pos) return false;
  if (!s.physActive && s._reachCached !== undefined && s._reachCacheX === pos.x) {
    return s._reachCached;
  }
  _reachProbeFound = false;
  if (Math.abs(pos.x) <= CORRIDOR_BOUND_X) emitSceneryHitboxes(s, markReachProbe, pos);
  s._reachCacheX = pos.x;
  s._reachCached = _reachProbeFound;
  return _reachProbeFound;
}

/** Semantic hit-zone roles shared by enemies and bosses (SSOT for damage multipliers & F4 debug colors). */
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

export const HIT_ZONE_SPEC = Object.freeze({
  [R_W]: Object.freeze({ damageMul: 1.5, debugHex: 0xfde047 }),
  [R_B]: Object.freeze({ damageMul: 1.0, debugHex: null }),
  [R_L]: Object.freeze({ damageMul: 0.65, debugHex: 0x94a3b8 }),
  [R_A]: Object.freeze({ damageMul: 0.0, debugHex: 0x64748b }),
});

const _partEuler = new THREE.Euler();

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

/** Deterministic wing-flap angle (rad) shared by 60Hz physics hitboxes and 120Hz bird animation. */
export function computeEnemyWingFlap(e, timeSec) {
  if (e?.isDiving) return -0.24 + Math.sin(timeSec * 4.5) * 0.05;
  return Math.sin(timeSec * 11.5 + (e?.age || 0) * 3.0 + (e?.patternOffset || 0)) * 0.48;
}

/**
 * Multi-zone OBB collision & hurtbox profiles for all 9 enemy craft classes (plus Toucan/Macaw variants).
 * Auto-derived from real 3D meshes by `task hitboxes:sync` (`src/entities/enemyHitboxes.js`).
 */
export const ENEMY_HITBOXES = Object.freeze({
  xfoil: ep(3.45, [
    dp('eye', R_W, 0, 0.06, -1.75, 0.36, 0.36, 0.36),
    dp('core', R_B, 0, 0.03, -0.1, 0.46, 0.33, 2.14),
    dp('foil_diag_a', R_L, 0, 0, 0.35, 2.75, 0.14, 0.7, 0, 0, 0.63, 1),
    dp('foil_diag_b', R_L, 0, 0, 0.35, 2.75, 0.14, 0.7, 0, 0, -0.61, 2),
  ]),
  skimmer: ep(3.45, [
    dp('canopy', R_W, 0, 0.42, -0.2, 0.4, 0.4, 0.4),
    dp('bridge', R_B, 0, 0.231, 0.25, 0.9, 0.18, 0.85),
    dp('pontoon_l', R_B, -0.95, 0.1, -0.25, 0.36, 0.28, 2.15),
    dp('pontoon_r', R_B, 0.95, 0.1, -0.25, 0.36, 0.28, 2.15),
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
    dp('wing_l', R_L, -2.634, 0.55, 0.029, 1.865, 0.75, 0.909, 0, -0.033, 0, 3),
    dp('wing_r', R_L, 2.634, 0.55, 0.029, 1.865, 0.75, 0.909, 0, 0.033, 0, 4),
    dp('rotor_l', R_L, -3.8, 1.32, -0.2, 1.25, 0.32, 1.25, 0, 0, 0, 1),
    dp('rotor_r', R_L, 3.8, 1.32, -0.2, 1.25, 0.32, 1.25, 0, 0, 0, 2),
  ]),
  interceptor: ep(3.3, [
    dp('eye', R_W, 0, 0.12, -1.55, 0.32, 0.32, 0.32),
    dp('core', R_B, 0, 0.06, -0.275, 0.553, 0.28, 2.125),
    dp('wing_l', R_L, -0.606, 0, 1.343, 0.286, 0.12, 1.007, 0, 0, 0, 1),
    dp('wing_l', R_L, -1.467, -0.096, 0.052, 0.321, 0.12, 1.517, 0, 0.588, 0, 1),
    dp('wing_r', R_L, 0.606, 0, 1.343, 0.286, 0.12, 1.007, 0, 0, 0, 2),
    dp('wing_r', R_L, 1.467, -0.096, 0.052, 0.321, 0.12, 1.517, 0, -0.588, 0, 2),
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
    dp('torso', R_B, 0, 0.417, -2.052, 1.014, 0.59, 0.748),
    dp('torso', R_B, 0, 0.393, 0.086, 1.18, 0.853, 1.389),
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

export function getEnemyHitboxProfile(e) {
  if (!e) return null;
  if (e.kind === 'wasp') return e.variant % 2 === 1 ? ENEMY_HITBOXES.wasp_macaw : ENEMY_HITBOXES.wasp_toucan;
  return ENEMY_HITBOXES[e.kind] || null;
}

export function getEnemyBroadphaseRadius(e) {
  const profile = getEnemyHitboxProfile(e);
  if (!profile) return e?.radius || 2.4;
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
    const ang = -spiderLift * 0.24;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const ry = ly * c - lz * s;
    const rz = ly * s + lz * c;
    ly = ry - spiderLift * 0.26;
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

function setObbAxesFromQuat(obb, q) {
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
 * Iterates every oriented hit-zone OBB of an enemy craft (zero allocations),
 * tracking articulated sub-part animations (bird wing flap, spider leg hop).
 * `emit(obb, part)` may return `true` to short-circuit iteration.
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
 */
export function syncBossMatrices(b, force = false) {
  if (!b?.root) return false;
  if (!force && b._matricesSynced) return false;
  b.root.updateMatrixWorld(true);
  b._matricesSynced = true;
  return true;
}

/** Marks a boss's cached world matrices dirty after any transform mutation. */
export function invalidateBossMatrices(b) {
  if (b) b._matricesSynced = false;
}

/**
 * Unified declarative SSOT boss hitbox emitter (zero allocations) covering
 * Iron Bastion (S1), Canyon Goliath (S2), and Amazon Mecha-Boa (S3):
 * uses dynamically geometry-derived `b.autoHitboxes` when attached, with static fallback.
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
