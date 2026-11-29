import * as THREE from 'three';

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
    cy: -0.003,
    cz: -2.841,
    hx: 0.347,
    hy: 0.238,
    hz: 1.001,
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
    cz: 0.018,
    hx: 0.53,
    hy: 0.462,
    hz: 1.858,
    rx: 0,
    ry: 0,
    rz: 0,
  }),
  Object.freeze({
    id: 'gdiff_l',
    group: 'left_gdiff',
    critical: false,
    damageScale: 0.9,
    cx: -0.841,
    cy: 0.255,
    cz: -1.143,
    hx: 0.176,
    hy: 0.569,
    hz: 1.271,
    rx: 0,
    ry: 0,
    rz: 0.372,
  }),
  Object.freeze({
    id: 'gdiff_l',
    group: 'left_gdiff',
    critical: false,
    damageScale: 0.9,
    cx: -0.902,
    cy: 0.369,
    cz: 1.067,
    hx: 0.257,
    hy: 0.726,
    hz: 0.939,
    rx: 0,
    ry: 0,
    rz: 0.536,
  }),
  Object.freeze({
    id: 'gdiff_r',
    group: 'right_gdiff',
    critical: false,
    damageScale: 0.9,
    cx: 0.841,
    cy: 0.255,
    cz: -1.143,
    hx: 0.176,
    hy: 0.569,
    hz: 1.271,
    rx: 0,
    ry: 0,
    rz: -0.372,
  }),
  Object.freeze({
    id: 'gdiff_r',
    group: 'right_gdiff',
    critical: false,
    damageScale: 0.9,
    cx: 0.902,
    cy: 0.369,
    cz: 1.067,
    hx: 0.257,
    hy: 0.726,
    hz: 0.939,
    rx: 0,
    ry: 0,
    rz: -0.536,
  }),
  Object.freeze({
    id: 'wing_inner_l',
    group: 'left_wing',
    critical: false,
    damageScale: 0.75,
    cx: -1.161,
    cy: -0.034,
    cz: 0.751,
    hx: 0.394,
    hy: 0.118,
    hz: 0.901,
    rx: 0,
    ry: 0,
    rz: 0.11,
  }),
  Object.freeze({
    id: 'wing_inner_l',
    group: 'left_wing',
    critical: false,
    damageScale: 0.75,
    cx: -1.746,
    cy: -0.086,
    cz: 0.883,
    hx: 0.208,
    hy: 0.118,
    hz: 0.735,
    rx: 0,
    ry: 0,
    rz: 0.047,
  }),
  Object.freeze({
    id: 'wing_inner_l',
    group: 'left_wing',
    critical: false,
    damageScale: 0.75,
    cx: -2.267,
    cy: 0.004,
    cz: 0.845,
    hx: 0.32,
    hy: 0.054,
    hz: 0.582,
    rx: 0,
    ry: 0,
    rz: -0.106,
  }),
  Object.freeze({
    id: 'wing_inner_r',
    group: 'right_wing',
    critical: false,
    damageScale: 0.75,
    cx: 1.161,
    cy: -0.034,
    cz: 0.751,
    hx: 0.394,
    hy: 0.118,
    hz: 0.901,
    rx: 0,
    ry: 0,
    rz: -0.11,
  }),
  Object.freeze({
    id: 'wing_inner_r',
    group: 'right_wing',
    critical: false,
    damageScale: 0.75,
    cx: 1.746,
    cy: -0.086,
    cz: 0.883,
    hx: 0.208,
    hy: 0.118,
    hz: 0.735,
    rx: 0,
    ry: 0,
    rz: -0.047,
  }),
  Object.freeze({
    id: 'wing_inner_r',
    group: 'right_wing',
    critical: false,
    damageScale: 0.75,
    cx: 2.267,
    cy: 0.004,
    cz: 0.845,
    hx: 0.32,
    hy: 0.054,
    hz: 0.582,
    rx: 0,
    ry: 0,
    rz: 0.106,
  }),
  Object.freeze({
    id: 'wing_tip_l',
    group: 'left_wing_tip',
    critical: false,
    damageScale: 0.6,
    cx: -2.911,
    cy: 0.132,
    cz: 1.296,
    hx: 0.708,
    hy: 0.045,
    hz: 0.285,
    rx: 0,
    ry: 0.66,
    rz: -0.146,
  }),
  Object.freeze({
    id: 'wing_tip_r',
    group: 'right_wing_tip',
    critical: false,
    damageScale: 0.6,
    cx: 2.911,
    cy: 0.132,
    cz: 1.296,
    hx: 0.708,
    hy: 0.045,
    hz: 0.285,
    rx: 0,
    ry: -0.66,
    rz: 0.146,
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

/** Playable rail corridor lateral half-width (`x ∈ [-26, +26]`). Props centered outside are pure visual framing. */
export const CORRIDOR_BOUND_X = 26.0;
/** Max lateral reach of the Arwing wingtip (`CORRIDOR_BOUND_X + 3.6`). */
export const CORRIDOR_REACH_X = 29.6;
/** Min altitude above floor reachable by the Arwing lower hull (`minY 2.2 - 0.7`). */
export const CORRIDOR_MIN_REACH_Y = 1.5;
/** Max altitude above floor reachable by the Arwing upper canopy (`maxY 20.5 + 0.8`). */
export const CORRIDOR_MAX_REACH_Y = 21.3;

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
  oilrig: Object.freeze({ rx: 28, rz: 24 }),
  bridge: Object.freeze({ rx: 46, rz: 14 }),
  butte: Object.freeze({ rx: 18, rz: 18 }),
  boulder: Object.freeze({ rx: 14, rz: 14 }),
  junglearch: Object.freeze({ rx: 48, rz: 14 }),
  raft: Object.freeze({ rx: 12, rz: 14 }),
  snag: Object.freeze({ rx: 12, rz: 12 }),
  islet: Object.freeze({ rx: 16, rz: 16 }),
  carbet: Object.freeze({ rx: 18, rz: 16 }),
  waterfall: Object.freeze({ rx: 32, rz: 26 }),
});

function rotXZ(lx, lz, rotY) {
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  return [lx * c + lz * s, -lx * s + lz * c];
}

function emitOilRigBoxes(px, py, pz, ud, sc, obsCfg, emit) {
  const cfg = obsCfg.oilrig;
  const cls = OBSTACLE_CLASS.HEAVY_STRUCTURE;
  const deckH = cfg.deckHeight * sc;
  const legH = cfg.legHalfXZ * sc;
  emit(
    px,
    py + ud.deckY + deckH * 0.5,
    pz,
    cfg.deckHalfX * sc,
    deckH * 0.5,
    cfg.deckHalfZ * sc,
    cfg.deckDamage,
    0,
    cls
  );
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      emit(
        px + sx * ud.legSpanX,
        py + ud.deckY * 0.5,
        pz + sz * ud.legSpanZ,
        legH,
        ud.deckY * 0.5,
        legH,
        cfg.legDamage,
        0,
        cls
      );
    }
  }
}

function emitPortalBoxes(kind, px, py, pz, ud, obsCfg, emit) {
  const cfg = obsCfg[kind];
  const cls = kind === 'junglearch' ? OBSTACLE_CLASS.ROCK_TERRAIN : OBSTACLE_CLASS.HEAVY_STRUCTURE;
  emit(
    px,
    py + ud.deckY + cfg.deckHeight * 0.5,
    pz,
    cfg.deckHalfX,
    cfg.deckHeight * 0.5,
    ud.deckHalfZ,
    cfg.deckDamage,
    0,
    cls
  );
  for (const side of [-1, 1]) {
    emit(
      px + side * ud.pierSpanX,
      py + ud.deckY * 0.5,
      pz,
      cfg.pierHalfXZ,
      ud.deckY * 0.5,
      cfg.pierHalfXZ,
      cfg.pierDamage,
      0,
      cls
    );
    if (cfg.pylonHalfXZ) {
      emit(
        px + side * ud.pierSpanX,
        py + ud.deckY + cfg.pylonOffsetY,
        pz,
        cfg.pylonHalfXZ,
        cfg.pylonHalfY,
        cfg.pylonHalfXZ,
        cfg.deckDamage,
        0,
        cls
      );
    }
  }
}

function emitButteBoxes(px, py, pz, ud, sc, obsCfg, emit) {
  const cfg = obsCfg.butte;
  const cls = OBSTACLE_CLASS.ROCK_TERRAIN;
  const h = (ud.height || 13) * sc;
  const r = (ud.radius || 4.8) * sc;
  const ledgeHY = cfg.ledgeHalfY * sc;
  emit(px, py + ledgeHY, pz, r * cfg.ledgeRadiusMul, ledgeHY, r * cfg.ledgeRadiusMul, cfg.damage, 0, cls);
  const midY0 = ledgeHY * 2;
  const midY1 = Math.min(h * 0.55, CORRIDOR_MAX_REACH_Y);
  if (midY1 > midY0) {
    const midHY = (midY1 - midY0) * 0.5;
    emit(px, py + midY0 + midHY, pz, r * cfg.midRadiusMul, midHY, r * cfg.midRadiusMul, cfg.damage, 0, cls);
  }
  const topY0 = Math.max(midY0, midY1);
  const topY1 = Math.min(h * 0.92, CORRIDOR_MAX_REACH_Y);
  if (topY1 > topY0) {
    const topHY = (topY1 - topY0) * 0.5;
    emit(px, py + topY0 + topHY, pz, r * cfg.topRadiusMul, topHY, r * cfg.topRadiusMul, cfg.damage, 0, cls);
  }
}

function emitBoulderBoxes(px, py, pz, sc, obsCfg, emit) {
  const cfg = obsCfg.boulder;
  emit(
    px,
    py + cfg.centerY * sc,
    pz,
    cfg.halfX * sc,
    cfg.halfY * sc,
    cfg.halfZ * sc,
    cfg.damage,
    0,
    OBSTACLE_CLASS.ROCK_TERRAIN
  );
}

function emitRaftBoxes(px, py, pz, ud, sc, rotY, obsCfg, emit) {
  const cfg = ud.isPirogue ? obsCfg.pirogue : obsCfg.raft;
  emit(
    px,
    py + cfg.centerY * sc,
    pz,
    cfg.halfX * sc,
    cfg.halfY * sc,
    cfg.halfZ * sc,
    cfg.damage,
    rotY,
    OBSTACLE_CLASS.FLOATING_VESSEL
  );
}

function emitSnagBoxes(px, py, pz, ud, sc, rotY, obsCfg, emit) {
  const cfg = obsCfg.snag;
  const cls = OBSTACLE_CLASS.TIMBER_STRUCTURE;
  const h = (ud.height || 11) * sc;
  const mainHY = h * 0.47;
  emit(px, py + mainHY, pz, cfg.mainHalfXZ * sc, mainHY, cfg.mainHalfXZ * sc, cfg.damage, 0, cls);
  const [ox, oz] = rotXZ(cfg.sideOffsetX * sc, cfg.sideOffsetZ * sc, rotY);
  const sideHY = h * 0.36;
  emit(px + ox, py + sideHY, pz + oz, cfg.sideHalfXZ * sc, sideHY, cfg.sideHalfXZ * sc, cfg.damage, 0, cls);
}

function emitIsletBoxes(px, py, pz, sc, obsCfg, emit) {
  const cfg = obsCfg.islet;
  emit(
    px,
    py + cfg.moundHalfY * sc,
    pz,
    cfg.moundHalfXZ * sc,
    cfg.moundHalfY * sc,
    cfg.moundHalfXZ * sc,
    cfg.damage,
    0,
    OBSTACLE_CLASS.ROCK_TERRAIN
  );
  emit(
    px,
    py + cfg.trunkCenterY * sc,
    pz,
    cfg.trunkHalfXZ * sc,
    cfg.trunkHalfY * sc,
    cfg.trunkHalfXZ * sc,
    cfg.trunkDamage,
    0,
    OBSTACLE_CLASS.TIMBER_STRUCTURE
  );
  emit(
    px,
    py + cfg.crownCenterY * sc,
    pz,
    cfg.crownHalfXZ * sc,
    cfg.crownHalfY * sc,
    cfg.crownHalfXZ * sc,
    cfg.crownDamage,
    0,
    OBSTACLE_CLASS.FOLIAGE_CANOPY
  );
}

function emitCarbetBoxes(px, py, pz, sc, rotY, obsCfg, emit) {
  const cfg = obsCfg.carbet;
  const cls = OBSTACLE_CLASS.TIMBER_STRUCTURE;
  const [hxOff, hzOff] = rotXZ(cfg.hutOffsetX * sc, 0, rotY);
  emit(
    px + hxOff,
    py + cfg.hutCenterY * sc,
    pz + hzOff,
    cfg.hutHalfX * sc,
    cfg.hutHalfY * sc,
    cfg.hutHalfZ * sc,
    cfg.damage,
    rotY,
    cls
  );
  const [jxOff, jzOff] = rotXZ(cfg.jettyOffsetX * sc, 0, rotY);
  emit(
    px + jxOff,
    py + cfg.jettyCenterY * sc,
    pz + jzOff,
    cfg.jettyHalfX * sc,
    cfg.jettyHalfY * sc,
    cfg.jettyHalfZ * sc,
    cfg.jettyDamage,
    rotY,
    cls
  );
}

function emitWaterfallCliffBoxes(px, py, pz, obsCfg, emit) {
  const cfg = obsCfg.waterfall;
  for (const side of [-1, 1]) {
    emit(
      px + side * cfg.wallCenterX,
      py + cfg.wallCenterY,
      pz + cfg.wallOffsetZ,
      cfg.wallHalfX,
      cfg.wallHalfY,
      cfg.wallHalfZ,
      cfg.damage,
      0,
      OBSTACLE_CLASS.ROCK_TERRAIN
    );
  }
}

const OBSTACLE_EMITTERS = {
  oilrig: (px, py, pz, ud, sc, _rotY, obsCfg, emit) => emitOilRigBoxes(px, py, pz, ud, sc, obsCfg, emit),
  bridge: (px, py, pz, ud, _sc, _rotY, obsCfg, emit) => emitPortalBoxes('bridge', px, py, pz, ud, obsCfg, emit),
  junglearch: (px, py, pz, ud, _sc, _rotY, obsCfg, emit) =>
    emitPortalBoxes('junglearch', px, py, pz, ud, obsCfg, emit),
  butte: (px, py, pz, ud, sc, _rotY, obsCfg, emit) => emitButteBoxes(px, py, pz, ud, sc, obsCfg, emit),
  boulder: (px, py, pz, _ud, sc, _rotY, obsCfg, emit) => emitBoulderBoxes(px, py, pz, sc, obsCfg, emit),
  raft: (px, py, pz, ud, sc, rotY, obsCfg, emit) => emitRaftBoxes(px, py, pz, ud, sc, rotY, obsCfg, emit),
  snag: (px, py, pz, ud, sc, rotY, obsCfg, emit) => emitSnagBoxes(px, py, pz, ud, sc, rotY, obsCfg, emit),
  islet: (px, py, pz, _ud, sc, _rotY, obsCfg, emit) => emitIsletBoxes(px, py, pz, sc, obsCfg, emit),
  carbet: (px, py, pz, _ud, sc, rotY, obsCfg, emit) => emitCarbetBoxes(px, py, pz, sc, rotY, obsCfg, emit),
  waterfall: (px, py, pz, _ud, _sc, _rotY, obsCfg, emit) => emitWaterfallCliffBoxes(px, py, pz, obsCfg, emit),
};

let _emitTarget = null;
let _emitBaseY = 0;

function emitIfReachable(cx, cy, cz, hx, hy, hz, dmg, rotY = 0, obsClass = null) {
  if (isObstacleBoxReachable(cx, cy, hx, hy, hz, rotY, _emitBaseY)) {
    _emitTarget(cx, cy, cz, hx, hy, hz, dmg, rotY, obsClass);
  }
}

/**
 * Emits every corridor-reachable solid world-space collision box of a scenery obstacle:
 * `emit(cx, cy, cz, hx, hy, hz, dmg, rotY, obsClass)`.
 * Bank props centered outside `CORRIDOR_BOUND_X` (`|x| > 26`) are pure visual framing (0 boxes).
 */
export function emitSceneryHitboxes(s, emit, pos, obsCfg) {
  const ud = s?.mesh?.userData;
  if (!ud || !pos || Math.abs(pos.x) > CORRIDOR_BOUND_X) return;
  const fn = OBSTACLE_EMITTERS[s.kind];
  if (!fn) return;
  const sc = s.mesh.scale?.x || 1;
  const rotY = s.mesh.rotation?.y || 0;
  const prevTarget = _emitTarget;
  const prevBaseY = _emitBaseY;
  _emitTarget = emit;
  _emitBaseY = pos.y;
  fn(pos.x, pos.y, pos.z, ud, sc, rotY, obsCfg, emitIfReachable);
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
export function hasReachableObstacleHitbox(s, obsCfg) {
  if (!s || !COLLIDABLE_SCENERY_KINDS.has(s.kind)) return false;
  const pos = s.currPos || s.mesh?.position;
  if (!pos) return false;
  if (!s.physActive && s._reachCached !== undefined && s._reachCacheX === pos.x) {
    return s._reachCached;
  }
  _reachProbeFound = false;
  if (Math.abs(pos.x) <= CORRIDOR_BOUND_X) emitSceneryHitboxes(s, markReachProbe, pos, obsCfg);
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

function buildSpiderLegParts() {
  const legAngs = [0.65, -0.65, Math.PI - 0.65, Math.PI + 0.65];
  const parts = [];
  for (let i = 0; i < legAngs.length; i++) {
    const a = legAngs[i];
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const ry = Math.atan2(-dz, dx);
    const legMeta = { spiderLeg: true, detachBit: i + 1 };
    parts.push(
      defEnemyPart(
        `leg_upper_${i}`,
        HIT_ZONE_ROLE.LIMB,
        dx * 2.38,
        0.8,
        dz * 2.38,
        0.95,
        0.36,
        0.42,
        0,
        ry,
        0,
        legMeta
      ),
      defEnemyPart(
        `leg_lower_${i}`,
        HIT_ZONE_ROLE.LIMB,
        dx * 3.35,
        -0.35,
        dz * 3.35,
        0.34,
        1.35,
        0.34,
        -dz * 0.38,
        0,
        dx * 0.38,
        legMeta
      )
    );
  }
  return parts;
}

/**
 * Multi-zone OBB collision & hurtbox profiles for all 9 enemy craft classes (plus Toucan/Macaw variants).
 * All coordinates are in unscaled `e.mesh` local space (already accounting for `rig.rotation.y = Math.PI`
 * on Sector 3 Amazon units) and multiplied by `e.baseScale` at runtime.
 */
export const ENEMY_HITBOXES = Object.freeze({
  xfoil: Object.freeze({
    broadRadius: 3.3,
    parts: Object.freeze([
      defEnemyPart('eye', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.06, -1.65, 0.45, 0.35, 0.55),
      defEnemyPart('core', HIT_ZONE_ROLE.BODY, 0, 0.03, 0.1, 0.48, 0.34, 1.85),
      defEnemyPart('foil_diag_a', HIT_ZONE_ROLE.LIMB, 0, 0, 0.25, 2.65, 0.16, 0.72, 0, 0, 0.62, { detachBit: 1 }),
      defEnemyPart('foil_diag_b', HIT_ZONE_ROLE.LIMB, 0, 0, 0.25, 2.65, 0.16, 0.72, 0, 0, -0.62, { detachBit: 2 }),
    ]),
  }),
  skimmer: Object.freeze({
    broadRadius: 2.85,
    parts: Object.freeze([
      defEnemyPart('canopy', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.44, -0.25, 0.55, 0.36, 0.55),
      defEnemyPart('bridge', HIT_ZONE_ROLE.BODY, 0, 0.2, -0.55, 0.95, 0.22, 0.88),
      defEnemyPart('pontoon_l', HIT_ZONE_ROLE.BODY, -0.95, 0.08, -0.25, 0.38, 0.28, 2.15),
      defEnemyPart('pontoon_r', HIT_ZONE_ROLE.BODY, 0.95, 0.08, -0.25, 0.38, 0.28, 2.15),
    ]),
  }),
  frigate: Object.freeze({
    broadRadius: 6.4,
    parts: Object.freeze([
      defEnemyPart('dorsal_fin', HIT_ZONE_ROLE.WEAKPOINT, 0, 2.0, 0.4, 0.68, 1.2, 1.65),
      defEnemyPart('hull', HIT_ZONE_ROLE.BODY, 0, 0.08, -0.1, 4.2, 0.85, 4.65),
      defEnemyPart('ventral_fin', HIT_ZONE_ROLE.LIMB, 0, -1.65, 0.45, 0.56, 0.95, 1.35, 0, 0, 0, { detachBit: 3 }),
      defEnemyPart('pod_l', HIT_ZONE_ROLE.LIMB, -3.8, 0.1, 1.0, 0.55, 0.46, 1.65, 0, 0, 0, { detachBit: 1 }),
      defEnemyPart('pod_r', HIT_ZONE_ROLE.LIMB, 3.8, 0.1, 1.0, 0.55, 0.46, 1.65, 0, 0, 0, { detachBit: 2 }),
    ]),
  }),
  crawler: Object.freeze({
    broadRadius: 3.3,
    parts: Object.freeze([
      defEnemyPart('visor', HIT_ZONE_ROLE.WEAKPOINT, 0, 1.08, -1.05, 0.65, 0.34, 0.52),
      defEnemyPart('turret', HIT_ZONE_ROLE.BODY, 0, 1.08, 0.12, 0.82, 0.3, 1.02),
      defEnemyPart('hull', HIT_ZONE_ROLE.BODY, 0, 0.25, -0.1, 1.82, 0.6, 2.18),
    ]),
  }),
  gunship: Object.freeze({
    broadRadius: 5.5,
    parts: Object.freeze([
      defEnemyPart('cockpit', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.52, -2.55, 0.72, 0.45, 0.72),
      defEnemyPart('hull', HIT_ZONE_ROLE.BODY, 0, 0.18, 0.1, 1.4, 0.9, 3.65),
      defEnemyPart('wing_l', HIT_ZONE_ROLE.LIMB, -2.35, 0.36, -0.45, 1.55, 0.24, 0.88, 0, 0, 0, { detachBit: 3 }),
      defEnemyPart('wing_r', HIT_ZONE_ROLE.LIMB, 2.35, 0.36, -0.45, 1.55, 0.24, 0.88, 0, 0, 0, { detachBit: 4 }),
      defEnemyPart('rotor_l', HIT_ZONE_ROLE.LIMB, -3.8, 0.92, -0.2, 1.22, 0.55, 1.22, 0, 0, 0, { detachBit: 1 }),
      defEnemyPart('rotor_r', HIT_ZONE_ROLE.LIMB, 3.8, 0.92, -0.2, 1.22, 0.55, 1.22, 0, 0, 0, { detachBit: 2 }),
    ]),
  }),
  interceptor: Object.freeze({
    broadRadius: 3.3,
    parts: Object.freeze([
      defEnemyPart('eye', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.12, -1.55, 0.45, 0.3, 0.58),
      defEnemyPart('core', HIT_ZONE_ROLE.BODY, 0, 0.06, -0.2, 0.52, 0.28, 2.05),
      defEnemyPart('wing_l', HIT_ZONE_ROLE.LIMB, -1.35, -0.05, 0.0, 1.15, 0.16, 0.78, 0, -0.74, 0, {
        detachBit: 1,
      }),
      defEnemyPart('wing_r', HIT_ZONE_ROLE.LIMB, 1.35, -0.05, 0.0, 1.15, 0.16, 0.78, 0, 0.74, 0, { detachBit: 2 }),
    ]),
  }),
  wasp_toucan: Object.freeze({
    broadRadius: 4.3,
    parts: Object.freeze([
      defEnemyPart('beak_head', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.16, 2.25, 0.45, 0.42, 1.35),
      defEnemyPart('body', HIT_ZONE_ROLE.BODY, 0, 0.05, -0.75, 0.72, 0.58, 2.15),
      defEnemyPart('wing_l', HIT_ZONE_ROLE.LIMB, -1.97, 0.35, -0.52, 1.44, 0.2, 0.54, 0, -0.29, -0.11, {
        detachBit: 1,
        wingSide: -1,
        pivotX: -0.55,
        pivotY: 0.18,
        pivotZ: -0.1,
      }),
      defEnemyPart('wing_r', HIT_ZONE_ROLE.LIMB, 1.97, 0.35, -0.52, 1.44, 0.2, 0.54, 0, 0.29, 0.11, {
        detachBit: 2,
        wingSide: 1,
        pivotX: 0.55,
        pivotY: 0.18,
        pivotZ: -0.1,
      }),
    ]),
  }),
  wasp_macaw: Object.freeze({
    broadRadius: 4.6,
    parts: Object.freeze([
      defEnemyPart('head', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.12, 1.65, 0.45, 0.4, 0.72),
      defEnemyPart('body', HIT_ZONE_ROLE.BODY, 0, 0.05, -0.95, 0.68, 0.52, 2.35),
      defEnemyPart('wing_l', HIT_ZONE_ROLE.LIMB, -2.3, 0.05, -0.55, 1.88, 0.24, 0.58, 0, -0.4, 0.11, {
        detachBit: 1,
        wingSide: -1,
        pivotX: -0.45,
        pivotY: 0.18,
        pivotZ: 0.2,
      }),
      defEnemyPart('wing_r', HIT_ZONE_ROLE.LIMB, 2.3, 0.05, -0.55, 1.88, 0.24, 0.58, 0, 0.4, -0.11, {
        detachBit: 2,
        wingSide: 1,
        pivotX: 0.45,
        pivotY: 0.18,
        pivotZ: 0.2,
      }),
    ]),
  }),
  piranha: Object.freeze({
    broadRadius: 4.3,
    parts: Object.freeze([
      defEnemyPart('jaw_head', HIT_ZONE_ROLE.WEAKPOINT, 0, 0.25, 2.25, 0.88, 0.56, 1.48),
      defEnemyPart('torso', HIT_ZONE_ROLE.BODY, 0, 0.34, -0.75, 1.18, 0.64, 1.98),
      defEnemyPart('fin_l', HIT_ZONE_ROLE.LIMB, -1.72, 0.04, -0.45, 0.88, 0.2, 0.62, 0, -0.45, 0, {
        detachBit: 1,
      }),
      defEnemyPart('fin_r', HIT_ZONE_ROLE.LIMB, 1.72, 0.04, -0.45, 0.88, 0.2, 0.62, 0, 0.45, 0, { detachBit: 2 }),
    ]),
  }),
  cayman: Object.freeze({
    broadRadius: 4.8,
    parts: Object.freeze([
      defEnemyPart('core', HIT_ZONE_ROLE.WEAKPOINT, 0, 1.52, 0.15, 0.96, 0.66, 0.96),
      defEnemyPart('chassis', HIT_ZONE_ROLE.BODY, 0, 0.22, 0.12, 1.52, 0.78, 1.92),
      defEnemyPart('mandibles', HIT_ZONE_ROLE.BODY, 0, -0.18, 2.15, 0.88, 0.42, 0.68),
      ...buildSpiderLegParts(),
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

function emitBossShutters(b, zLocal, hx, hy, hz, emit) {
  if (!b.bridgeCoreGroup) return;
  const lx = b.shutterL?.position?.x ?? -1.2;
  const rx = b.shutterR?.position?.x ?? 1.2;
  emitNodeObb(
    b.bridgeCoreGroup,
    lx,
    0,
    zLocal,
    hx,
    hy,
    hz,
    'shutter_l',
    'armor',
    HIT_ZONE_ROLE.ARMOR,
    null,
    false,
    emit
  );
  emitNodeObb(
    b.bridgeCoreGroup,
    rx,
    0,
    zLocal,
    hx,
    hy,
    hz,
    'shutter_r',
    'armor',
    HIT_ZONE_ROLE.ARMOR,
    null,
    false,
    emit
  );
}

function emitBossShieldGens(b, offY, offZ, hx, hy, hz, emit) {
  if (b.subPhase !== 'A') return;
  for (let i = 0; i < b.shieldGens.length; i++) {
    const gen = b.shieldGens[i];
    if (!gen.alive) continue;
    emitNodeObb(
      gen.group,
      0,
      offY,
      offZ,
      hx,
      hy,
      hz,
      `shield_gen_${i}`,
      'shield_gen',
      HIT_ZONE_ROLE.WEAKPOINT,
      gen,
      false,
      emit
    );
  }
}

function emitBossCoreAndBarbettes(b, coreR, barOffY, barOffZ, bhx, bhy, bhz, emit) {
  if (b.subPhase === 'B' && b.bridgeCoreGroup) {
    emitNodeObb(
      b.bridgeCoreGroup,
      0,
      0,
      0,
      coreR,
      coreR,
      coreR,
      'bridge_core',
      'core',
      HIT_ZONE_ROLE.WEAKPOINT,
      b,
      false,
      emit
    );
  }
  for (let i = 0; i < b.barbettes.length; i++) {
    const bar = b.barbettes[i];
    if (!bar.alive) continue;
    emitNodeObb(
      bar.group,
      0,
      barOffY,
      barOffZ,
      bhx,
      bhy,
      bhz,
      `barbette_${i}`,
      'barbette',
      HIT_ZONE_ROLE.BODY,
      bar,
      false,
      emit
    );
  }
}

function emitIronBastionHitboxes(b, emit) {
  emitBossShieldGens(b, 1.85, 0, 2.45, 1.85, 2.45, emit);
  emitBossCoreAndBarbettes(b, 1.85, 0.9, 0, 1.75, 1.25, 1.75, emit);
  emitBossShutters(b, -2.2, 1.2, 2.3, 0.45, emit);
  emitNodeObb(
    b.carrierHull,
    0,
    4.1,
    2.0,
    9.6,
    4.7,
    22.0,
    'hull_main',
    'armor',
    HIT_ZONE_ROLE.ARMOR,
    null,
    false,
    emit
  );
  emitNodeObb(
    b.carrierHull,
    0,
    3.8,
    -22.5,
    4.8,
    3.6,
    4.5,
    'hull_bow',
    'armor',
    HIT_ZONE_ROLE.ARMOR,
    null,
    false,
    emit
  );
  emitNodeObb(
    b.carrierHull,
    3.2,
    13.2,
    17.0,
    2.9,
    4.6,
    6.2,
    'bridge_tower',
    'armor',
    HIT_ZONE_ROLE.ARMOR,
    null,
    false,
    emit
  );
}

const GOLIATH_BLADE_ANGLES = [Math.PI * 0.25, Math.PI * 0.75, -Math.PI * 0.25, -Math.PI * 0.75];

function emitCanyonGoliathHitboxes(b, emit) {
  const rig = b.hullRig || b.carrierHull;
  emitBossShieldGens(b, 0, -2.0, 2.75, 2.75, 2.8, emit);
  emitBossCoreAndBarbettes(b, 1.85, 0.15, -0.4, 1.5, 1.4, 2.0, emit);
  emitBossShutters(b, -1.75, 1.15, 1.8, 0.7, emit);
  emitNodeObb(rig, 0, 0, 1.8, 4.8, 4.2, 6.0, 'core_hull', 'armor', HIT_ZONE_ROLE.ARMOR, null, false, emit);
  emitNodeObb(rig, -5.8, 0, 0, 1.4, 1.15, 1.75, 'arm_l', 'armor', HIT_ZONE_ROLE.ARMOR, null, false, emit);
  emitNodeObb(rig, 5.8, 0, 0, 1.4, 1.15, 1.75, 'arm_r', 'armor', HIT_ZONE_ROLE.ARMOR, null, false, emit);
  emitNodeObb(rig, 0, 3.9, 0, 1.15, 1.1, 1.75, 'arm_top', 'armor', HIT_ZONE_ROLE.ARMOR, null, false, emit);
  emitNodeObb(rig, 0, -2.8, 0, 1.15, 0.8, 1.75, 'arm_bot', 'armor', HIT_ZONE_ROLE.ARMOR, null, false, emit);
  for (let i = 0; i < GOLIATH_BLADE_ANGLES.length; i++) {
    const ang = GOLIATH_BLADE_ANGLES[i];
    emitNodeObb(
      rig,
      Math.cos(ang) * 8.1,
      Math.sin(ang) * 8.1,
      0.1,
      5.3,
      0.95,
      1.45,
      `blade_${i}`,
      'armor',
      HIT_ZONE_ROLE.ARMOR,
      null,
      false,
      emit,
      ang
    );
  }
}

function emitAmazonBoaHitboxes(b, emit) {
  emitBossShieldGens(b, 0.35, 0, 3.05, 3.15, 3.05, emit);
  emitBossCoreAndBarbettes(b, 2.0, 0.15, 0.35, 1.35, 1.25, 1.55, emit);
  if (b.subPhase === 'B') emitBossShutters(b, 0, 0.9, 1.2, 0.6, emit);
  emitNodeObb(
    b.headGroup,
    0,
    0.15,
    -0.5,
    2.45,
    1.75,
    1.85,
    'boa_skull',
    'boa_head',
    HIT_ZONE_ROLE.ARMOR,
    null,
    true,
    emit
  );
  emitNodeObb(
    b.upperJaw,
    0,
    0.85,
    3.2,
    2.05,
    0.78,
    2.9,
    'boa_upper_jaw',
    'boa_head',
    HIT_ZONE_ROLE.ARMOR,
    null,
    true,
    emit
  );
  emitNodeObb(
    b.lowerJaw,
    0,
    -0.45,
    2.9,
    1.9,
    0.58,
    2.8,
    'boa_lower_jaw',
    'boa_head',
    HIT_ZONE_ROLE.ARMOR,
    null,
    true,
    emit
  );
  const segs = b.spineSegments || [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const g = seg.girth || 1;
    emitNodeObb(
      seg.group,
      0,
      0.1 * g,
      0,
      2.05 * g,
      1.78 * g,
      1.95,
      `boa_spine_${i}`,
      'boa_spine',
      HIT_ZONE_ROLE.ARMOR,
      null,
      true,
      emit
    );
  }
}

/**
 * Unified declarative SSOT boss hitbox emitter (zero allocations) covering
 * Iron Bastion (S1), Canyon Goliath (S2), and Amazon Mecha-Boa (S3):
 * emits vulnerable targets (`shield_gen`, `barbette`, `core`) AND solid armor /
 * shutters / oriented Boa head & 16 spine OBBs.
 */
export function forEachBossHitbox(b, emit) {
  if (!b?.root) return;
  b.root.updateMatrixWorld(true);
  if (b.isSerpentine) emitAmazonBoaHitboxes(b, emit);
  else if (b.isAerial) emitCanyonGoliathHitboxes(b, emit);
  else emitIronBastionHitboxes(b, emit);
}
