import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { SHIP_HITBOX_PARTS } from './entityHitboxes.js';

const obs = (reboundScale, traumaScale, joltScale, partDamageSeverity, dynamicReaction, debugHex) =>
  Object.freeze({ reboundScale, traumaScale, joltScale, partDamageSeverity, dynamicReaction, debugHex });
const sb = (cx, cy, cz, hx, hy, hz, dmg, obsClass) => Object.freeze({ cx, cy, cz, hx, hy, hz, dmg, obsClass });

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
  butte: Object.freeze({ rx: 10, rz: 10 }),
  boulder: Object.freeze({ rx: 7, rz: 7 }),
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
    sb(-10.5, 7.28, -7.5, 1.05, 4.88, 1.1, 18, OC.HEAVY_STRUCTURE),
    sb(-10.5, 1.2, 7.5, 1.72, 1.2, 1.81, 18, OC.HEAVY_STRUCTURE),
    sb(-10.5, 7.28, 7.5, 1.05, 4.88, 1.1, 18, OC.HEAVY_STRUCTURE),
    sb(10.5, 1.2, -7.5, 1.72, 1.2, 1.81, 18, OC.HEAVY_STRUCTURE),
    sb(10.5, 7.28, -7.5, 1.05, 4.88, 1.1, 18, OC.HEAVY_STRUCTURE),
    sb(10.5, 1.2, 7.5, 1.72, 1.2, 1.81, 18, OC.HEAVY_STRUCTURE),
    sb(10.5, 7.28, 7.5, 1.05, 4.88, 1.1, 18, OC.HEAVY_STRUCTURE),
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
    sb(0.28, 1.88, -0.47, 3.72, 2.78, 3.95, 18, OC.ROCK_TERRAIN),
    sb(-0.02, 7.82, -0.49, 3.79, 5.63, 3.54, 18, OC.ROCK_TERRAIN),
    sb(-0.36, 17.35, -0.29, 3.45, 6.03, 2.94, 18, OC.ROCK_TERRAIN),
  ]),
  butte_short: Object.freeze([
    sb(-0.02, 1.7, -0.02, 5.16, 2.6, 5.29, 18, OC.ROCK_TERRAIN),
    sb(-0.44, 6.35, 0.35, 4.69, 4.61, 4.4, 18, OC.ROCK_TERRAIN),
    sb(-0.14, 9.28, 0.38, 4.4, 4.27, 3.61, 18, OC.ROCK_TERRAIN),
  ]),
  boulder: Object.freeze([sb(0.09, 1.19, -0.25, 3.06, 2.09, 2.97, 14, OC.ROCK_TERRAIN)]),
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

export { hasReachableObstacleHitbox as isObstacleReachable };
