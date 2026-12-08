import * as THREE from 'three';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';

/**
 * 8-OBB compound airframe decomposition of the Arwing MK-IV (matching `createArwingRig()` scaled `0.68`).
 * Replaces the monolithic 63.6 u^3 brick with ~11 u^3 of tight oriented sub-volumes,
 * reporting exact struck parts (`id`, `group`) and supporting future progressive wing detachment via `active`.
 */
export const SHIP_HITBOX_PARTS = Object.freeze([
  Object.freeze({
    id: 'nose',
    group: 'core',
    critical: true,
    damageScale: 1,
    cx: 0,
    cy: 0.006,
    cz: -2.841,
    hx: 0.364,
    hy: 0.265,
    hz: 1.273,
    rx: 0,
    ry: 0,
    rz: 0,
  }),
  Object.freeze({
    id: 'fuselage',
    group: 'core',
    critical: true,
    damageScale: 1,
    cx: 0,
    cy: 0.136,
    cz: 0.154,
    hx: 0.694,
    hy: 0.462,
    hz: 1.722,
    rx: 0,
    ry: 0,
    rz: 0,
  }),
  Object.freeze({
    id: 'gdiff_l',
    group: 'left_gdiff',
    critical: false,
    damageScale: 0.9,
    cx: -0.769,
    cy: 0.249,
    cz: -1.411,
    hx: 0.168,
    hy: 0.586,
    hz: 1.139,
    rx: 0,
    ry: 0,
    rz: 0.381,
  }),
  Object.freeze({
    id: 'gdiff_l',
    group: 'left_gdiff',
    critical: false,
    damageScale: 0.9,
    cx: -0.829,
    cy: 0.509,
    cz: 0.867,
    hx: 0.251,
    hy: 0.874,
    hz: 1.139,
    rx: 0,
    ry: 0,
    rz: 0.389,
  }),
  Object.freeze({
    id: 'gdiff_r',
    group: 'right_gdiff',
    critical: false,
    damageScale: 0.9,
    cx: 0.769,
    cy: 0.249,
    cz: -1.411,
    hx: 0.168,
    hy: 0.586,
    hz: 1.139,
    rx: 0,
    ry: 0,
    rz: -0.381,
  }),
  Object.freeze({
    id: 'gdiff_r',
    group: 'right_gdiff',
    critical: false,
    damageScale: 0.9,
    cx: 0.829,
    cy: 0.509,
    cz: 0.867,
    hx: 0.251,
    hy: 0.874,
    hz: 1.139,
    rx: 0,
    ry: 0,
    rz: -0.389,
  }),
  Object.freeze({
    id: 'wing_inner_l',
    group: 'left_wing',
    critical: false,
    damageScale: 0.75,
    cx: -0.945,
    cy: -0.034,
    cz: 0.786,
    hx: 0.262,
    hy: 0.111,
    hz: 0.888,
    rx: 0,
    ry: 0,
    rz: 0.18,
  }),
  Object.freeze({
    id: 'wing_inner_l',
    group: 'left_wing',
    critical: false,
    damageScale: 0.75,
    cx: -1.363,
    cy: -0.082,
    cz: 1.017,
    hx: 0.182,
    hy: 0.103,
    hz: 0.738,
    rx: 0,
    ry: 0,
    rz: 0.076,
  }),
  Object.freeze({
    id: 'wing_inner_l',
    group: 'left_wing',
    critical: false,
    damageScale: 0.75,
    cx: -1.768,
    cy: -0.011,
    cz: 1.24,
    hx: 0.232,
    hy: 0.054,
    hz: 0.61,
    rx: 0,
    ry: 0,
    rz: -0.163,
  }),
  Object.freeze({
    id: 'wing_inner_r',
    group: 'right_wing',
    critical: false,
    damageScale: 0.75,
    cx: 0.945,
    cy: -0.034,
    cz: 0.786,
    hx: 0.262,
    hy: 0.111,
    hz: 0.888,
    rx: 0,
    ry: 0,
    rz: -0.18,
  }),
  Object.freeze({
    id: 'wing_inner_r',
    group: 'right_wing',
    critical: false,
    damageScale: 0.75,
    cx: 1.363,
    cy: -0.082,
    cz: 1.017,
    hx: 0.182,
    hy: 0.103,
    hz: 0.738,
    rx: 0,
    ry: 0,
    rz: -0.076,
  }),
  Object.freeze({
    id: 'wing_inner_r',
    group: 'right_wing',
    critical: false,
    damageScale: 0.75,
    cx: 1.768,
    cy: -0.011,
    cz: 1.24,
    hx: 0.232,
    hy: 0.054,
    hz: 0.61,
    rx: 0,
    ry: 0,
    rz: 0.163,
  }),
  Object.freeze({
    id: 'wing_tip_l',
    group: 'left_wing_tip',
    critical: false,
    damageScale: 0.6,
    cx: -2.218,
    cy: 0.075,
    cz: 1.888,
    hx: 0.189,
    hy: 0.099,
    hz: 0.731,
    rx: 0,
    ry: -0.504,
    rz: -0.676,
  }),
  Object.freeze({
    id: 'wing_tip_r',
    group: 'right_wing_tip',
    critical: false,
    damageScale: 0.6,
    cx: 2.218,
    cy: 0.075,
    cz: 1.888,
    hx: 0.189,
    hy: 0.099,
    hz: 0.731,
    rx: 0,
    ry: 0.504,
    rz: 0.676,
  }),
]);

/** Canonical physical material/behavior classes for corridor scenery obstacles. */
export const OBSTACLE_CLASS = Object.freeze({
  HEAVY_STRUCTURE: 'heavy_structure',
  ROCK_TERRAIN: 'rock_terrain',
  TIMBER_STRUCTURE: 'timber_structure',
  FLOATING_VESSEL: 'floating_vessel',
  FOLIAGE_CANOPY: 'foliage_canopy',
});

/**
 * Physical response profile per obstacle class:
 * - reboundScale: multiplier on MTV rebound velocity (1.0 = rigid wall, 0.22 = soft foliage brush)
 * - traumaScale / joltScale: camera shake, cell jolt, and impact spark scaling
 * - partDamageSeverity: structural severity weight for localized airframe/wing damage (0..1)
 * - dynamicReaction: 'static' | 'sway' | 'buoyant_push' (world-prop physical recoil behavior)
 * - debugHex: color used in F4 ST4D debug overlay
 */
export const OBSTACLE_CLASS_SPEC = Object.freeze({
  [OBSTACLE_CLASS.HEAVY_STRUCTURE]: Object.freeze({
    reboundScale: 1.0,
    traumaScale: 1.0,
    joltScale: 1.0,
    partDamageSeverity: 1.0,
    dynamicReaction: 'static',
    debugHex: 0xfb923c,
  }),
  [OBSTACLE_CLASS.ROCK_TERRAIN]: Object.freeze({
    reboundScale: 0.95,
    traumaScale: 0.95,
    joltScale: 0.95,
    partDamageSeverity: 0.9,
    dynamicReaction: 'static',
    debugHex: 0xea580c,
  }),
  [OBSTACLE_CLASS.TIMBER_STRUCTURE]: Object.freeze({
    reboundScale: 0.68,
    traumaScale: 0.72,
    joltScale: 0.72,
    partDamageSeverity: 0.55,
    dynamicReaction: 'sway',
    debugHex: 0xfacc15,
  }),
  [OBSTACLE_CLASS.FLOATING_VESSEL]: Object.freeze({
    reboundScale: 0.45,
    traumaScale: 0.5,
    joltScale: 0.5,
    partDamageSeverity: 0.25,
    dynamicReaction: 'buoyant_push',
    debugHex: 0x38bdf8,
  }),
  [OBSTACLE_CLASS.FOLIAGE_CANOPY]: Object.freeze({
    reboundScale: 0.22,
    traumaScale: 0.3,
    joltScale: 0.32,
    partDamageSeverity: 0.05,
    dynamicReaction: 'sway',
    debugHex: 0x4ade80,
  }),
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
  butte: Object.freeze({ rx: 14, rz: 14 }),
  boulder: Object.freeze({ rx: 9, rz: 8 }),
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
    Object.freeze({ cx: 0, cy: 13.9, cz: 0, hx: 13, hy: 1.7, hz: 9.5, dmg: 16, obsClass: 'heavy_structure' }),
    Object.freeze({
      cx: -10.5,
      cy: 1.2,
      cz: -7.5,
      hx: 1.72,
      hy: 1.2,
      hz: 1.81,
      dmg: 18,
      obsClass: 'heavy_structure',
    }),
    Object.freeze({
      cx: -10.5,
      cy: 7.28,
      cz: -7.5,
      hx: 1.05,
      hy: 4.88,
      hz: 1.1,
      dmg: 18,
      obsClass: 'heavy_structure',
    }),
    Object.freeze({
      cx: -10.5,
      cy: 1.2,
      cz: 7.5,
      hx: 1.72,
      hy: 1.2,
      hz: 1.81,
      dmg: 18,
      obsClass: 'heavy_structure',
    }),
    Object.freeze({
      cx: -10.5,
      cy: 7.28,
      cz: 7.5,
      hx: 1.05,
      hy: 4.88,
      hz: 1.1,
      dmg: 18,
      obsClass: 'heavy_structure',
    }),
    Object.freeze({
      cx: 10.5,
      cy: 1.2,
      cz: -7.5,
      hx: 1.72,
      hy: 1.2,
      hz: 1.81,
      dmg: 18,
      obsClass: 'heavy_structure',
    }),
    Object.freeze({
      cx: 10.5,
      cy: 7.28,
      cz: -7.5,
      hx: 1.05,
      hy: 4.88,
      hz: 1.1,
      dmg: 18,
      obsClass: 'heavy_structure',
    }),
    Object.freeze({
      cx: 10.5,
      cy: 1.2,
      cz: 7.5,
      hx: 1.72,
      hy: 1.2,
      hz: 1.81,
      dmg: 18,
      obsClass: 'heavy_structure',
    }),
    Object.freeze({
      cx: 10.5,
      cy: 7.28,
      cz: 7.5,
      hx: 1.05,
      hy: 4.88,
      hz: 1.1,
      dmg: 18,
      obsClass: 'heavy_structure',
    }),
  ]),
  bridge: Object.freeze([
    Object.freeze({ cx: 0, cy: 15.25, cz: 0, hx: 24, hy: 0.75, hz: 3.6, dmg: 16, obsClass: 'heavy_structure' }),
    Object.freeze({ cx: -17.5, cy: 7, cz: 0, hx: 2.4, hy: 7.4, hz: 2.4, dmg: 18, obsClass: 'heavy_structure' }),
    Object.freeze({ cx: 17.5, cy: 7, cz: 0, hx: 2.4, hy: 7.4, hz: 2.4, dmg: 18, obsClass: 'heavy_structure' }),
    Object.freeze({ cx: -17.5, cy: 17.9, cz: 0, hx: 0.7, hy: 2.5, hz: 0.7, dmg: 16, obsClass: 'heavy_structure' }),
    Object.freeze({ cx: 17.5, cy: 17.9, cz: 0, hx: 0.7, hy: 2.5, hz: 0.7, dmg: 16, obsClass: 'heavy_structure' }),
  ]),
  junglearch: Object.freeze([
    Object.freeze({ cx: 0, cy: 15.99, cz: 0.07, hx: 38, hy: 1.49, hz: 4.05, dmg: 16, obsClass: 'rock_terrain' }),
    Object.freeze({ cx: -17.5, cy: 3.47, cz: 0, hx: 3, hy: 4.07, hz: 3, dmg: 18, obsClass: 'rock_terrain' }),
    Object.freeze({ cx: 17.5, cy: 3.47, cz: 0, hx: 3, hy: 4.07, hz: 3, dmg: 18, obsClass: 'rock_terrain' }),
    Object.freeze({
      cx: -12.66,
      cy: 10.97,
      cz: 0,
      hx: 7.37,
      hy: 3.43,
      hz: 2.53,
      dmg: 18,
      obsClass: 'rock_terrain',
    }),
    Object.freeze({
      cx: 13.16,
      cy: 10.97,
      cz: 0,
      hx: 6.87,
      hy: 3.43,
      hz: 2.53,
      dmg: 18,
      obsClass: 'rock_terrain',
    }),
    Object.freeze({
      cx: -14.01,
      cy: 17.55,
      cz: 0,
      hx: 4.75,
      hy: 1.24,
      hz: 3.64,
      dmg: 16,
      obsClass: 'rock_terrain',
    }),
    Object.freeze({ cx: 13.8, cy: 17.55, cz: 0, hx: 4.96, hy: 1.24, hz: 3.64, dmg: 16, obsClass: 'rock_terrain' }),
    Object.freeze({
      cx: 0,
      cy: 17.25,
      cz: 0.07,
      hx: 18.76,
      hy: 2.25,
      hz: 4.05,
      dmg: 4,
      obsClass: 'foliage_canopy',
    }),
  ]),
  butte_tall: Object.freeze([
    Object.freeze({
      cx: 0.47,
      cy: 2.42,
      cz: 0.77,
      hx: 6.16,
      hy: 2.88,
      hz: 5.92,
      dmg: 18,
      obsClass: 'rock_terrain',
    }),
    Object.freeze({ cx: -0.16, cy: 5.29, cz: 0, hx: 5.24, hy: 5.75, hz: 5.04, dmg: 18, obsClass: 'rock_terrain' }),
    Object.freeze({
      cx: 0.41,
      cy: 16.79,
      cz: 0.53,
      hx: 3.13,
      hy: 5.75,
      hz: 3.08,
      dmg: 18,
      obsClass: 'rock_terrain',
    }),
  ]),
  butte_short: Object.freeze([
    Object.freeze({
      cx: 0.42,
      cy: 1.37,
      cz: 0.26,
      hx: 7.32,
      hy: 1.63,
      hz: 7.29,
      dmg: 18,
      obsClass: 'rock_terrain',
    }),
    Object.freeze({
      cx: 0.29,
      cy: 6.24,
      cz: 0.65,
      hx: 5.46,
      hy: 3.25,
      hz: 5.33,
      dmg: 18,
      obsClass: 'rock_terrain',
    }),
    Object.freeze({ cx: 0.21, cy: 9.49, cz: 0.34, hx: 4.2, hy: 3.25, hz: 4.1, dmg: 18, obsClass: 'rock_terrain' }),
  ]),
  boulder: Object.freeze([
    Object.freeze({ cx: 0.6, cy: 1.2, cz: 0.5, hx: 3.8, hy: 1.29, hz: 3.31, dmg: 14, obsClass: 'rock_terrain' }),
  ]),
  raft: Object.freeze([
    Object.freeze({ cx: 0, cy: 0.5, cz: 0, hx: 1.9, hy: 0.55, hz: 3.92, dmg: 8, obsClass: 'floating_vessel' }),
    Object.freeze({
      cx: 0,
      cy: 1.88,
      cz: 0.05,
      hx: 1.35,
      hy: 0.83,
      hz: 1.45,
      dmg: 8,
      obsClass: 'floating_vessel',
    }),
  ]),
  pirogue: Object.freeze([
    Object.freeze({ cx: 0, cy: 0.19, cz: 0, hx: 0.88, hy: 0.66, hz: 4.2, dmg: 7, obsClass: 'floating_vessel' }),
    Object.freeze({
      cx: 0.32,
      cy: 2.16,
      cz: 1.59,
      hx: 0.77,
      hy: 1.31,
      hz: 2.61,
      dmg: 7,
      obsClass: 'floating_vessel',
    }),
  ]),
  snag: Object.freeze([
    Object.freeze({
      cx: -0.28,
      cy: 5.27,
      cz: -0.19,
      hx: 0.68,
      hy: 5.51,
      hz: 0.64,
      dmg: 12,
      obsClass: 'timber_structure',
    }),
    Object.freeze({
      cx: 0.9,
      cy: 7.86,
      cz: 0.15,
      hx: 0.5,
      hy: 2.91,
      hz: 0.32,
      dmg: 12,
      obsClass: 'timber_structure',
    }),
    Object.freeze({
      cx: -1.59,
      cy: 7.41,
      cz: -0.45,
      hx: 0.64,
      hy: 0.8,
      hz: 0.3,
      dmg: 12,
      obsClass: 'timber_structure',
    }),
    Object.freeze({
      cx: 2.09,
      cy: 4.72,
      cz: -0.57,
      hx: 0.69,
      hy: 4.84,
      hz: 1.27,
      dmg: 12,
      obsClass: 'timber_structure',
    }),
  ]),
  islet: Object.freeze([
    Object.freeze({
      cx: -0.09,
      cy: 0.69,
      cz: -0.25,
      hx: 5.91,
      hy: 0.89,
      hz: 5.82,
      dmg: 16,
      obsClass: 'rock_terrain',
    }),
    Object.freeze({
      cx: 0.14,
      cy: 4.09,
      cz: -0.34,
      hx: 0.72,
      hy: 4.11,
      hz: 0.6,
      dmg: 12,
      obsClass: 'timber_structure',
    }),
    Object.freeze({ cx: 0.83, cy: 9.6, cz: 0, hx: 4.49, hy: 1, hz: 4.4, dmg: 4, obsClass: 'foliage_canopy' }),
  ]),
  carbet: Object.freeze([
    Object.freeze({
      cx: -1.49,
      cy: 0.5,
      cz: -0.37,
      hx: 6.79,
      hy: 1.3,
      hz: 6.4,
      dmg: 13,
      obsClass: 'timber_structure',
    }),
    Object.freeze({ cx: 1.15, cy: 2.8, cz: 0, hx: 4.15, hy: 1, hz: 2.9, dmg: 13, obsClass: 'timber_structure' }),
    Object.freeze({
      cx: -0.22,
      cy: 4.93,
      cz: 0,
      hx: 3.44,
      hy: 1.13,
      hz: 3.4,
      dmg: 10,
      obsClass: 'timber_structure',
    }),
  ]),
  waterfall: Object.freeze([
    Object.freeze({
      cx: -21.57,
      cy: 6.48,
      cz: -11.23,
      hx: 9.43,
      hy: 7.88,
      hz: 15.23,
      dmg: 18,
      obsClass: 'rock_terrain',
    }),
    Object.freeze({
      cx: 22.26,
      cy: 6.52,
      cz: -10.47,
      hx: 8.74,
      hy: 7.83,
      hz: 14.47,
      dmg: 18,
      obsClass: 'rock_terrain',
    }),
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

export const HIT_ZONE_SPEC = Object.freeze({
  [HIT_ZONE_ROLE.WEAKPOINT]: Object.freeze({ damageMul: 1.5, debugHex: 0xfde047 }),
  [HIT_ZONE_ROLE.BODY]: Object.freeze({ damageMul: 1.0, debugHex: null }),
  [HIT_ZONE_ROLE.LIMB]: Object.freeze({ damageMul: 0.65, debugHex: 0x94a3b8 }),
  [HIT_ZONE_ROLE.ARMOR]: Object.freeze({ damageMul: 0.0, debugHex: 0x64748b }),
});

const _partEuler = new THREE.Euler();

function defEnemyPart(id, role, cx, cy, cz, hx, hy, hz, rx = 0, ry = 0, rz = 0, animMeta = null) {
  const hasRot = Boolean(rx || ry || rz);
  const localQuat = hasRot
    ? new THREE.Quaternion().setFromEuler(_partEuler.set(rx, ry, rz, 'YXZ'))
    : new THREE.Quaternion();
  const spec = HIT_ZONE_SPEC[role] || HIT_ZONE_SPEC[HIT_ZONE_ROLE.BODY];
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
    detachBit: animMeta?.detachBit || 0,
    spiderLeg: Boolean(animMeta?.spiderLeg),
    wingSide: animMeta?.wingSide || 0,
    pivotX: animMeta?.pivotX || 0,
    pivotY: animMeta?.pivotY || 0,
    pivotZ: animMeta?.pivotZ || 0,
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
  xfoil: Object.freeze({
    broadRadius: 3.45,
    parts: Object.freeze([
      defEnemyPart('eye', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.06, -1.75, 0.36, 0.36, 0.36),
      defEnemyPart('core', HIT_ZONE_ROLE.BODY, 0, 0.03, -0.1, 0.46, 0.33, 2.14),
      defEnemyPart('foil_diag_a', HIT_ZONE_ROLE.LIMB, 0, 0, 0.35, 2.75, 0.14, 0.7, 0, 0, 0.63, { detachBit: 1 }),
      defEnemyPart('foil_diag_b', HIT_ZONE_ROLE.LIMB, 0, 0, 0.35, 2.75, 0.14, 0.7, 0, 0, -0.61, { detachBit: 2 }),
    ]),
  }),
  skimmer: Object.freeze({
    broadRadius: 3.45,
    parts: Object.freeze([
      defEnemyPart('canopy', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.42, -0.2, 0.4, 0.4, 0.4),
      defEnemyPart('bridge', HIT_ZONE_ROLE.BODY, 0, 0.231, 0.25, 0.9, 0.18, 0.85),
      defEnemyPart('pontoon_l', HIT_ZONE_ROLE.BODY, -0.95, 0.1, -0.25, 0.36, 0.28, 2.15),
      defEnemyPart('pontoon_r', HIT_ZONE_ROLE.BODY, 0.95, 0.1, -0.25, 0.36, 0.28, 2.15),
    ]),
  }),
  frigate: Object.freeze({
    broadRadius: 6.95,
    parts: Object.freeze([
      defEnemyPart('dorsal_fin', HIT_ZONE_ROLE.WEAKPOINT, 0, 1.996, 0.4, 0.72, 1.204, 1.8),
      defEnemyPart('hull', HIT_ZONE_ROLE.BODY, 0, 0.155, -0.1, 4.4, 0.935, 4.7),
      defEnemyPart('ventral_fin', HIT_ZONE_ROLE.LIMB, 0, -1.65, 0.45, 0.6, 0.95, 1.45, 0, 0, 0, { detachBit: 3 }),
      defEnemyPart('pod_l', HIT_ZONE_ROLE.LIMB, -3.8, 0.1, 1.01, 0.48, 0.42, 1.61, 0, 0, 0, { detachBit: 1 }),
      defEnemyPart('pod_r', HIT_ZONE_ROLE.LIMB, 3.8, 0.1, 1.01, 0.48, 0.42, 1.61, 0, 0, 0, { detachBit: 2 }),
    ]),
  }),
  crawler: Object.freeze({
    broadRadius: 4.1,
    parts: Object.freeze([
      defEnemyPart('visor', HIT_ZONE_ROLE.WEAKPOINT, 0, 1.08, -1.04, 0.565, 0.34, 0.34),
      defEnemyPart('turret', HIT_ZONE_ROLE.BODY, -0.311, 1.023, -0.325, 1.131, 0.327, 2.425),
      defEnemyPart('hull', HIT_ZONE_ROLE.BODY, 0, 0.267, -0.1, 1.85, 0.617, 2.2),
    ]),
  }),
  gunship: Object.freeze({
    broadRadius: 6.1,
    parts: Object.freeze([
      defEnemyPart('cockpit', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.52, -2.55, 0.585, 0.42, 0.42),
      defEnemyPart('hull', HIT_ZONE_ROLE.BODY, 0, 0.19, 0.1, 1.45, 0.91, 3.7),
      defEnemyPart('wing_l', HIT_ZONE_ROLE.LIMB, -2.634, 0.55, 0.029, 1.865, 0.75, 0.909, 0, -0.033, 0, {
        detachBit: 3,
      }),
      defEnemyPart('wing_r', HIT_ZONE_ROLE.LIMB, 2.634, 0.55, 0.029, 1.865, 0.75, 0.909, 0, 0.033, 0, {
        detachBit: 4,
      }),
      defEnemyPart('rotor_l', HIT_ZONE_ROLE.LIMB, -3.8, 1.32, -0.2, 1.25, 0.32, 1.25, 0, 0, 0, { detachBit: 1 }),
      defEnemyPart('rotor_r', HIT_ZONE_ROLE.LIMB, 3.8, 1.32, -0.2, 1.25, 0.32, 1.25, 0, 0, 0, { detachBit: 2 }),
    ]),
  }),
  interceptor: Object.freeze({
    broadRadius: 3.3,
    parts: Object.freeze([
      defEnemyPart('eye', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.12, -1.55, 0.32, 0.32, 0.32),
      defEnemyPart('core', HIT_ZONE_ROLE.BODY, 0, 0.06, -0.275, 0.553, 0.28, 2.125),
      defEnemyPart('wing_l', HIT_ZONE_ROLE.LIMB, -0.606, 0, 1.343, 0.286, 0.12, 1.007, 0, 0, 0, { detachBit: 1 }),
      defEnemyPart('wing_l', HIT_ZONE_ROLE.LIMB, -1.467, -0.096, 0.052, 0.321, 0.12, 1.517, 0, 0.588, 0, {
        detachBit: 1,
      }),
      defEnemyPart('wing_r', HIT_ZONE_ROLE.LIMB, 0.606, 0, 1.343, 0.286, 0.12, 1.007, 0, 0, 0, { detachBit: 2 }),
      defEnemyPart('wing_r', HIT_ZONE_ROLE.LIMB, 1.467, -0.096, 0.052, 0.321, 0.12, 1.517, 0, -0.588, 0, {
        detachBit: 2,
      }),
    ]),
  }),
  wasp_toucan: Object.freeze({
    broadRadius: 4.3,
    parts: Object.freeze([
      defEnemyPart('beak_head', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.055, 2.285, 0.545, 0.505, 1.465),
      defEnemyPart('body', HIT_ZONE_ROLE.BODY, 0, 0.02, -1.335, 0.85, 0.6, 2.485),
      defEnemyPart('wing_l', HIT_ZONE_ROLE.LIMB, -1.581, 0.314, -0.775, 1.046, 0.14, 0.675, 0, 0, -0.124, {
        detachBit: 1,
        wingSide: -1,
        pivotX: -0.55,
        pivotY: 0.18,
        pivotZ: -0.1,
      }),
      defEnemyPart('wing_l', HIT_ZONE_ROLE.LIMB, -3.007, 0.481, -1.032, 0.398, 0.14, 0.316, 0, 0, -0.129, {
        detachBit: 1,
        wingSide: -1,
        pivotX: -0.55,
        pivotY: 0.18,
        pivotZ: -0.1,
      }),
      defEnemyPart('wing_r', HIT_ZONE_ROLE.LIMB, 1.581, 0.314, -0.775, 1.046, 0.14, 0.675, 0, 0, 0.124, {
        detachBit: 2,
        wingSide: 1,
        pivotX: 0.55,
        pivotY: 0.18,
        pivotZ: -0.1,
      }),
      defEnemyPart('wing_r', HIT_ZONE_ROLE.LIMB, 3.007, 0.481, -1.032, 0.398, 0.14, 0.316, 0, 0, 0.129, {
        detachBit: 2,
        wingSide: 1,
        pivotX: 0.55,
        pivotY: 0.18,
        pivotZ: -0.1,
      }),
    ]),
  }),
  wasp_macaw: Object.freeze({
    broadRadius: 4.8,
    parts: Object.freeze([
      defEnemyPart('head', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.06, 1.225, 0.66, 0.5, 1.125),
      defEnemyPart('body', HIT_ZONE_ROLE.BODY, 0, 0.04, -1.255, 0.66, 0.52, 2.755),
      defEnemyPart('wing_l', HIT_ZONE_ROLE.LIMB, -1.501, 0.295, -0.65, 1.18, 0.14, 0.666, 0, -0.165, -0.042, {
        detachBit: 1,
        wingSide: -1,
        pivotX: -0.45,
        pivotY: 0.18,
        pivotZ: 0.2,
      }),
      defEnemyPart('wing_l', HIT_ZONE_ROLE.LIMB, -3.377, -0.003, -1.014, 0.897, 0.14, 0.463, 0, -0.116, 0.341, {
        detachBit: 1,
        wingSide: -1,
        pivotX: -0.45,
        pivotY: 0.18,
        pivotZ: 0.2,
      }),
      defEnemyPart('wing_r', HIT_ZONE_ROLE.LIMB, 1.501, 0.295, -0.65, 1.18, 0.14, 0.666, 0, 0.165, 0.042, {
        detachBit: 2,
        wingSide: 1,
        pivotX: 0.45,
        pivotY: 0.18,
        pivotZ: 0.2,
      }),
      defEnemyPart('wing_r', HIT_ZONE_ROLE.LIMB, 3.377, -0.003, -1.014, 0.897, 0.14, 0.463, 0, 0.116, -0.341, {
        detachBit: 2,
        wingSide: 1,
        pivotX: 0.45,
        pivotY: 0.18,
        pivotZ: 0.2,
      }),
    ]),
  }),
  piranha: Object.freeze({
    broadRadius: 3.95,
    parts: Object.freeze([
      defEnemyPart('jaw_head', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.28, 2.205, 0.88, 0.7, 0.945),
      defEnemyPart('torso', HIT_ZONE_ROLE.BODY, 0, 0.417, -2.052, 1.014, 0.59, 0.748),
      defEnemyPart('torso', HIT_ZONE_ROLE.BODY, 0, 0.393, 0.086, 1.18, 0.853, 1.389),
      defEnemyPart('fin_l', HIT_ZONE_ROLE.LIMB, -1.725, 0.049, -0.7, 0.872, 0.15, 0.749, 0, -0.061, 0, {
        detachBit: 1,
      }),
      defEnemyPart('fin_r', HIT_ZONE_ROLE.LIMB, 1.725, 0.049, -0.7, 0.872, 0.15, 0.749, 0, 0.061, 0, {
        detachBit: 2,
      }),
    ]),
  }),
  cayman: Object.freeze({
    broadRadius: 5.15,
    parts: Object.freeze([
      defEnemyPart('core', HIT_ZONE_ROLE.WEAKPOINT, 0, 1.48, 0.15, 0.98, 0.68, 0.98),
      defEnemyPart('chassis', HIT_ZONE_ROLE.BODY, 0, 0.186, 0.01, 1.55, 0.806, 1.81),
      defEnemyPart('mandibles', HIT_ZONE_ROLE.BODY, 0, 0.125, 1.7, 0.85, 0.595, 1.05),
      defEnemyPart('leg_upper_0', HIT_ZONE_ROLE.LIMB, 1.914, 0.995, 1.455, 0.834, 0.475, 0.52, 0, -0.65, 0, {
        detachBit: 1,
        spiderLeg: true,
      }),
      defEnemyPart('leg_lower_0', HIT_ZONE_ROLE.LIMB, 2.53, -0.235, 1.924, 0.553, 1.528, 0.42, 0, -0.65, 0.742, {
        detachBit: 1,
        spiderLeg: true,
      }),
      defEnemyPart('leg_upper_1', HIT_ZONE_ROLE.LIMB, 1.914, 0.995, -1.455, 0.834, 0.475, 0.52, 0, 0.65, 0, {
        detachBit: 2,
        spiderLeg: true,
      }),
      defEnemyPart('leg_lower_1', HIT_ZONE_ROLE.LIMB, 2.53, -0.235, -1.924, 0.553, 1.528, 0.42, 0, 0.65, 0.742, {
        detachBit: 2,
        spiderLeg: true,
      }),
      defEnemyPart('leg_upper_2', HIT_ZONE_ROLE.LIMB, -1.914, 0.995, 1.455, 0.834, 0.475, 0.52, 0, 0.65, 0, {
        detachBit: 3,
        spiderLeg: true,
      }),
      defEnemyPart('leg_lower_2', HIT_ZONE_ROLE.LIMB, -2.53, -0.235, 1.924, 0.553, 1.528, 0.42, 0, 0.65, -0.742, {
        detachBit: 3,
        spiderLeg: true,
      }),
      defEnemyPart('leg_upper_3', HIT_ZONE_ROLE.LIMB, -1.914, 0.995, -1.455, 0.834, 0.475, 0.52, 0, -0.65, 0, {
        detachBit: 4,
        spiderLeg: true,
      }),
      defEnemyPart(
        'leg_lower_3',
        HIT_ZONE_ROLE.LIMB,
        -2.517,
        -0.271,
        -1.913,
        0.57,
        1.523,
        0.42,
        0,
        -0.65,
        -0.705,
        { detachBit: 4, spiderLeg: true }
      ),
    ]),
  }),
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

function emitAutoBossList(nodes, boxes, prefix, kind, role, emit) {
  for (let i = 0; i < nodes.length; i++) {
    const rec = nodes[i];
    const box = boxes[i];
    if (!rec?.alive || !box) continue;
    emitNodeObb(
      rec.group,
      box.lx,
      box.ly,
      box.lz,
      box.hx,
      box.hy,
      box.hz,
      `${prefix}_${i}`,
      kind,
      role,
      rec,
      false,
      emit,
      box.rotZ
    );
  }
}

function emitAutoBossBoaParts(b, bp, emit) {
  if (bp.skull) {
    const s = bp.skull;
    emitNodeObb(
      b.headGroup,
      s.lx,
      s.ly,
      s.lz,
      s.hx,
      s.hy,
      s.hz,
      'boa_skull',
      'boa_head',
      HIT_ZONE_ROLE.ARMOR,
      null,
      true,
      emit
    );
  }
  if (bp.upperJaw) {
    const u = bp.upperJaw;
    emitNodeObb(
      b.upperJaw,
      u.lx,
      u.ly,
      u.lz,
      u.hx,
      u.hy,
      u.hz,
      'boa_upper_jaw',
      'boa_head',
      HIT_ZONE_ROLE.ARMOR,
      null,
      true,
      emit
    );
  }
  if (bp.lowerJaw) {
    const l = bp.lowerJaw;
    emitNodeObb(
      b.lowerJaw,
      l.lx,
      l.ly,
      l.lz,
      l.hx,
      l.hy,
      l.hz,
      'boa_lower_jaw',
      'boa_head',
      HIT_ZONE_ROLE.ARMOR,
      null,
      true,
      emit
    );
  }
  const sp = bp.spineProto;
  const segs = b.spineSegments || [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const g = seg.girth || 1;
    emitNodeObb(
      seg.group,
      sp.lx * g,
      sp.ly * g,
      sp.lz,
      sp.hx * g,
      sp.hy * g,
      sp.hz,
      `boa_spine_${i}`,
      'boa_spine',
      HIT_ZONE_ROLE.ARMOR,
      null,
      true,
      emit
    );
  }
}

function emitAutoBossHitboxes(b, emit) {
  const ah = b.autoHitboxes;
  if (b.subPhase === 'A') {
    emitAutoBossList(b.shieldGens || [], ah.shieldGens, 'shield_gen', 'shield_gen', HIT_ZONE_ROLE.WEAKPOINT, emit);
  }
  if (b.subPhase === 'B' && ah.core && b.bridgeCoreGroup) {
    const c = ah.core;
    emitNodeObb(
      b.bridgeCoreGroup,
      c.lx,
      c.ly,
      c.lz,
      c.hx,
      c.hy,
      c.hz,
      'bridge_core',
      'core',
      HIT_ZONE_ROLE.WEAKPOINT,
      b,
      false,
      emit
    );
  }
  emitAutoBossList(b.barbettes || [], ah.barbettes, 'barbette', 'barbette', HIT_ZONE_ROLE.WEAKPOINT, emit);
  if (!b.isSerpentine || b.subPhase === 'B') {
    if (ah.shutterL && b.shutterL) {
      const s = ah.shutterL;
      emitNodeObb(
        b.shutterL,
        s.lx,
        s.ly,
        s.lz,
        s.hx,
        s.hy,
        s.hz,
        'shutter_l',
        'armor',
        HIT_ZONE_ROLE.ARMOR,
        null,
        false,
        emit
      );
    }
    if (ah.shutterR && b.shutterR) {
      const s = ah.shutterR;
      emitNodeObb(
        b.shutterR,
        s.lx,
        s.ly,
        s.lz,
        s.hx,
        s.hy,
        s.hz,
        'shutter_r',
        'armor',
        HIT_ZONE_ROLE.ARMOR,
        null,
        false,
        emit
      );
    }
  }
  for (let i = 0; i < ah.armor.length; i++) {
    const a = ah.armor[i];
    const node = b[a.nodeKey] || b.carrierHull;
    emitNodeObb(
      node,
      a.lx,
      a.ly,
      a.lz,
      a.hx,
      a.hy,
      a.hz,
      a.id,
      'armor',
      HIT_ZONE_ROLE.ARMOR,
      null,
      false,
      emit,
      a.rotZ
    );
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
    shieldGens: Object.freeze([
      Object.freeze({ lx: 0, ly: 2.2, lz: 0, hx: 1.69, hy: 1.664, hz: 1.664, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 2.2, lz: 0, hx: 1.69, hy: 1.664, hz: 1.664, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 2.2, lz: 0, hx: 1.69, hy: 1.664, hz: 1.664, rotZ: 0 }),
    ]),
    barbettes: Object.freeze([
      Object.freeze({ lx: 0, ly: 0.7, lz: -0.675, hx: 1.664, hy: 0.7, hz: 2.425, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0.7, lz: -0.675, hx: 1.664, hy: 0.7, hz: 2.425, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0.7, lz: -0.675, hx: 1.664, hy: 0.7, hz: 2.425, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0.7, lz: -0.675, hx: 1.664, hy: 0.7, hz: 2.425, rotZ: 0 }),
    ]),
    core: Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 1.84, hy: 1.84, hz: 1.84, rotZ: 0 }),
    shutterL: Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 1.2, hy: 2.3, hz: 0.4, rotZ: 0 }),
    shutterR: Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 1.2, hy: 2.3, hz: 0.4, rotZ: 0 }),
    armor: Object.freeze([
      Object.freeze({
        nodeKey: 'carrierHull',
        id: 'hull_0',
        lx: 0,
        ly: 3.779,
        lz: -25.774,
        hx: 15.581,
        hy: 4.571,
        hz: 10.346,
        rotZ: 0,
      }),
      Object.freeze({
        nodeKey: 'carrierHull',
        id: 'hull_1',
        lx: 0,
        ly: 4.075,
        lz: 4.345,
        hx: 17.49,
        hy: 4.875,
        hz: 19.774,
        rotZ: 0,
      }),
      Object.freeze({
        nodeKey: 'carrierHull',
        id: 'hull_2',
        lx: 0,
        ly: 3.771,
        lz: 31.62,
        hx: 13.919,
        hy: 4.418,
        hz: 7.5,
        rotZ: 0,
      }),
      Object.freeze({
        nodeKey: 'carrierHull',
        id: 'superstructure_0',
        lx: 3.2,
        ly: 16.275,
        lz: 14.25,
        hx: 2.691,
        hy: 7.325,
        hz: 3.12,
        rotZ: 0,
      }),
      Object.freeze({
        nodeKey: 'carrierHull',
        id: 'superstructure_1',
        lx: 3.2,
        ly: 13.375,
        lz: 20.75,
        hx: 2.852,
        hy: 4.425,
        hz: 3.12,
        rotZ: 0,
      }),
    ]),
    boaParts: null,
  }),
  canyonGoliath: Object.freeze({
    shieldGens: Object.freeze([
      Object.freeze({ lx: 0, ly: 0, lz: -2, hx: 3.29, hy: 2.85, hz: 2.807, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0, lz: -2, hx: 3.29, hy: 2.85, hz: 2.807, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0, lz: -2, hx: 3.29, hy: 2.85, hz: 2.807, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0, lz: -2, hx: 3.29, hy: 2.85, hz: 2.807, rotZ: 0 }),
    ]),
    barbettes: Object.freeze([
      Object.freeze({ lx: 0, ly: 0.015, lz: -0.675, hx: 1.15, hy: 0.6, hz: 1.825, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0.015, lz: -0.675, hx: 1.15, hy: 0.6, hz: 1.825, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0.015, lz: -0.675, hx: 1.15, hy: 0.6, hz: 1.825, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0.015, lz: -0.675, hx: 1.15, hy: 0.6, hz: 1.825, rotZ: 0 }),
    ]),
    core: Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 1.978, hy: 1.978, hz: 1.978, rotZ: 0 }),
    shutterL: Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 1.1, hy: 1.8, hz: 0.65, rotZ: 0 }),
    shutterR: Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 1.1, hy: 1.8, hz: 0.65, rotZ: 0 }),
    armor: Object.freeze([
      Object.freeze({
        nodeKey: 'hullRig',
        id: 'core_hull',
        lx: 0,
        ly: -0.029,
        lz: 4.15,
        hx: 4.6,
        hy: 4.229,
        hz: 6.35,
        rotZ: 0,
      }),
      Object.freeze({
        nodeKey: 'hullRig',
        id: 'arm_l',
        lx: -8.4,
        ly: 0,
        lz: 1.65,
        hx: 3.8,
        hy: 1.556,
        hz: 3.85,
        rotZ: 0,
      }),
      Object.freeze({
        nodeKey: 'hullRig',
        id: 'arm_r',
        lx: 8.4,
        ly: 0,
        lz: 1.65,
        hx: 3.8,
        hy: 1.556,
        hz: 3.85,
        rotZ: 0,
      }),
      Object.freeze({
        nodeKey: 'hullRig',
        id: 'arm_top',
        lx: 0,
        ly: 7.05,
        lz: 1.65,
        hx: 1.782,
        hy: 2.85,
        hz: 3.85,
        rotZ: 0,
      }),
      Object.freeze({
        nodeKey: 'hullRig',
        id: 'arm_bot',
        lx: 0,
        ly: -6.175,
        lz: 1.65,
        hx: 1.782,
        hy: 3.075,
        hz: 3.85,
        rotZ: 0,
      }),
      Object.freeze({
        nodeKey: 'hullRig',
        id: 'blade_0',
        lx: 6.57,
        ly: 6.207,
        lz: 2,
        hx: 0.5,
        hy: 4.48,
        hz: 3.5,
        rotZ: -0.722,
      }),
      Object.freeze({
        nodeKey: 'hullRig',
        id: 'blade_1',
        lx: -6.569,
        ly: 6.206,
        lz: 2,
        hx: 0.5,
        hy: 4.48,
        hz: 3.5,
        rotZ: 0.722,
      }),
      Object.freeze({
        nodeKey: 'hullRig',
        id: 'blade_2',
        lx: -9.387,
        ly: -9.387,
        lz: 1.275,
        hx: 0.5,
        hy: 0.5,
        hz: 1.725,
        rotZ: -0.785,
      }),
      Object.freeze({
        nodeKey: 'hullRig',
        id: 'blade_3',
        lx: 9.387,
        ly: -9.387,
        lz: 1.275,
        hx: 0.5,
        hy: 0.5,
        hz: 1.725,
        rotZ: 0.785,
      }),
    ]),
    boaParts: null,
  }),
  amazonBoa: Object.freeze({
    shieldGens: Object.freeze([
      Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 2.88, hy: 2.88, hz: 2.88, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 2.88, hy: 2.88, hz: 2.88, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 2.88, hy: 2.88, hz: 2.88, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 2.88, hy: 2.88, hz: 2.88, rotZ: 0 }),
    ]),
    barbettes: Object.freeze([
      Object.freeze({ lx: 0, ly: 0.005, lz: 0.575, hx: 1.05, hy: 0.6, hz: 1.625, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0.005, lz: 0.575, hx: 1.05, hy: 0.6, hz: 1.625, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0.005, lz: 0.575, hx: 1.05, hy: 0.6, hz: 1.625, rotZ: 0 }),
      Object.freeze({ lx: 0, ly: 0.005, lz: 0.575, hx: 1.05, hy: 0.6, hz: 1.625, rotZ: 0 }),
    ]),
    core: Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 2.42, hy: 2.383, hz: 2.291, rotZ: 0 }),
    shutterL: Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 0.875, hy: 1.175, hz: 0.575, rotZ: 0 }),
    shutterR: Object.freeze({ lx: 0, ly: 0, lz: 0, hx: 0.875, hy: 1.175, hz: 0.575, rotZ: 0 }),
    armor: Object.freeze([]),
    boaParts: Object.freeze({
      skull: Object.freeze({ lx: 0, ly: 0.025, lz: -1, hx: 2.542, hy: 1.825, hz: 1.148, rotZ: 0 }),
      upperJaw: Object.freeze({ lx: 0, ly: 0.825, lz: 3.2, hx: 2.34, hy: 0.786, hz: 2.304, rotZ: 0 }),
      lowerJaw: Object.freeze({ lx: 0, ly: -0.055, lz: 3, hx: 1.944, hy: 0.712, hz: 2.16, rotZ: 0 }),
      spineProto: Object.freeze({ lx: 0, ly: -0.134, lz: 0, hx: 2.107, hy: 1.502, hz: 2.05, rotZ: 0 }),
    }),
  }),
});
