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
    damageScale: 1.0,
    cx: 0,
    cy: 0.05,
    cz: -2.48,
    hx: 0.31,
    hy: 0.24,
    hz: 1.25,
    rx: 0,
    ry: 0,
    rz: 0,
  }),
  Object.freeze({
    id: 'fuselage',
    group: 'core',
    critical: true,
    damageScale: 1.0,
    cx: 0,
    cy: 0.13,
    cz: 0.26,
    hx: 0.52,
    hy: 0.46,
    hz: 1.54,
    rx: 0,
    ry: 0,
    rz: 0,
  }),
  Object.freeze({
    id: 'gdiff_l',
    group: 'left_gdiff',
    critical: false,
    damageScale: 0.9,
    cx: -0.86,
    cy: 0.36,
    cz: -0.28,
    hx: 0.2,
    hy: 0.72,
    hz: 1.85,
    rx: 0,
    ry: 0,
    rz: 0.22,
  }),
  Object.freeze({
    id: 'gdiff_r',
    group: 'right_gdiff',
    critical: false,
    damageScale: 0.9,
    cx: 0.86,
    cy: 0.36,
    cz: -0.28,
    hx: 0.2,
    hy: 0.72,
    hz: 1.85,
    rx: 0,
    ry: 0,
    rz: -0.22,
  }),
  Object.freeze({
    id: 'wing_inner_l',
    group: 'left_wing',
    critical: false,
    damageScale: 0.75,
    cx: -1.78,
    cy: 0.01,
    cz: 0.42,
    hx: 0.86,
    hy: 0.1,
    hz: 0.62,
    rx: 0,
    ry: 0.28,
    rz: 0,
  }),
  Object.freeze({
    id: 'wing_inner_r',
    group: 'right_wing',
    critical: false,
    damageScale: 0.75,
    cx: 1.78,
    cy: 0.01,
    cz: 0.42,
    hx: 0.86,
    hy: 0.1,
    hz: 0.62,
    rx: 0,
    ry: -0.28,
    rz: 0,
  }),
  Object.freeze({
    id: 'wing_tip_l',
    group: 'left_wing_tip',
    critical: false,
    damageScale: 0.6,
    cx: -2.88,
    cy: 0.14,
    cz: 1.12,
    hx: 0.68,
    hy: 0.09,
    hz: 0.22,
    rx: 0,
    ry: 0.62,
    rz: -0.15,
  }),
  Object.freeze({
    id: 'wing_tip_r',
    group: 'right_wing_tip',
    critical: false,
    damageScale: 0.6,
    cx: 2.88,
    cy: 0.14,
    cz: 1.12,
    hx: 0.68,
    hy: 0.09,
    hz: 0.22,
    rx: 0,
    ry: -0.62,
    rz: 0.15,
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

/** All corridor scenery kinds that carry solid player collision volumes. */
export const COLLIDABLE_SCENERY_KINDS = Object.freeze(
  new Set([
    'oilrig',
    'bastion',
    'seastack',
    'bridge',
    'butte',
    'boulder',
    'canyoncliff',
    'junglearch',
    'raft',
    'snag',
    'islet',
    'carbet',
    'waterfall',
  ])
);

/** Approximate horizontal & Z broadphase reject padding per scenery kind. */
export const SCENERY_BROADPHASE = Object.freeze({
  oilrig: Object.freeze({ rx: 28, rz: 24 }),
  bastion: Object.freeze({ rx: 20, rz: 18 }),
  seastack: Object.freeze({ rx: 20, rz: 18 }),
  bridge: Object.freeze({ rx: 46, rz: 14 }),
  butte: Object.freeze({ rx: 18, rz: 18 }),
  boulder: Object.freeze({ rx: 14, rz: 14 }),
  canyoncliff: Object.freeze({ rx: 32, rz: 30 }),
  junglearch: Object.freeze({ rx: 48, rz: 14 }),
  raft: Object.freeze({ rx: 12, rz: 14 }),
  snag: Object.freeze({ rx: 12, rz: 12 }),
  islet: Object.freeze({ rx: 16, rz: 16 }),
  carbet: Object.freeze({ rx: 18, rz: 16 }),
  waterfall: Object.freeze({ rx: 56, rz: 26 }),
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

function emitBastionBoxes(px, py, pz, sc, obsCfg, emit) {
  const cfg = obsCfg.bastion;
  const cls = OBSTACLE_CLASS.HEAVY_STRUCTURE;
  emit(
    px,
    py + cfg.baseHalfY * sc,
    pz,
    cfg.baseHalfXZ * sc,
    cfg.baseHalfY * sc,
    cfg.baseHalfXZ * sc,
    cfg.damage,
    0,
    cls
  );
  emit(
    px,
    py + cfg.towerCenterY * sc,
    pz,
    cfg.towerHalfX * sc,
    cfg.towerHalfY * sc,
    cfg.towerHalfZ * sc,
    cfg.damage,
    0,
    cls
  );
}

function emitSeaStackBoxes(px, py, pz, ud, sc, obsCfg, emit) {
  const cfg = obsCfg.seastack;
  const cls = OBSTACLE_CLASS.ROCK_TERRAIN;
  const h = (ud.height || 14) * sc;
  const r = (ud.radius || 4.8) * sc;
  const baseHY = h * 0.225;
  emit(px, py + baseHY, pz, r * cfg.baseRadiusMul, baseHY, r * cfg.baseRadiusMul, cfg.damage, 0, cls);
  const topHY = h * 0.235;
  emit(px, py + h * 0.685, pz, r * cfg.topRadiusMul, topHY, r * cfg.topRadiusMul, cfg.damage, 0, cls);
}

function emitButteBoxes(px, py, pz, ud, sc, obsCfg, emit) {
  const cfg = obsCfg.butte;
  const cls = OBSTACLE_CLASS.ROCK_TERRAIN;
  const h = (ud.height || 13) * sc;
  const r = (ud.radius || 4.8) * sc;
  const ledgeHY = cfg.ledgeHalfY * sc;
  emit(px, py + ledgeHY, pz, r * cfg.ledgeRadiusMul, ledgeHY, r * cfg.ledgeRadiusMul, cfg.damage, 0, cls);
  const midY0 = ledgeHY * 2;
  const midY1 = h * 0.55;
  if (midY1 > midY0) {
    const midHY = (midY1 - midY0) * 0.5;
    emit(px, py + midY0 + midHY, pz, r * cfg.midRadiusMul, midHY, r * cfg.midRadiusMul, cfg.damage, 0, cls);
  }
  const topY0 = Math.max(midY0, midY1);
  const topY1 = h * 0.92;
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

function emitCanyonCliffBoxes(px, py, pz, ud, sc, obsCfg, emit) {
  const cfg = obsCfg.canyoncliff;
  const cls = OBSTACLE_CLASS.ROCK_TERRAIN;
  const h = (ud.height || 24) * sc;
  const baseHY = h * 0.24;
  emit(px, py + baseHY, pz, cfg.baseHalfXZ * sc, baseHY, cfg.baseHalfXZ * sc, cfg.damage, 0, cls);
  const upperHY = h * 0.2;
  emit(px, py + h * 0.68, pz, cfg.upperHalfXZ * sc, upperHY, cfg.upperHalfXZ * sc, cfg.damage, 0, cls);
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
  bastion: (px, py, pz, _ud, sc, _rotY, obsCfg, emit) => emitBastionBoxes(px, py, pz, sc, obsCfg, emit),
  seastack: (px, py, pz, ud, sc, _rotY, obsCfg, emit) => emitSeaStackBoxes(px, py, pz, ud, sc, obsCfg, emit),
  butte: (px, py, pz, ud, sc, _rotY, obsCfg, emit) => emitButteBoxes(px, py, pz, ud, sc, obsCfg, emit),
  boulder: (px, py, pz, _ud, sc, _rotY, obsCfg, emit) => emitBoulderBoxes(px, py, pz, sc, obsCfg, emit),
  canyoncliff: (px, py, pz, ud, sc, _rotY, obsCfg, emit) => emitCanyonCliffBoxes(px, py, pz, ud, sc, obsCfg, emit),
  raft: (px, py, pz, ud, sc, rotY, obsCfg, emit) => emitRaftBoxes(px, py, pz, ud, sc, rotY, obsCfg, emit),
  snag: (px, py, pz, ud, sc, rotY, obsCfg, emit) => emitSnagBoxes(px, py, pz, ud, sc, rotY, obsCfg, emit),
  islet: (px, py, pz, _ud, sc, _rotY, obsCfg, emit) => emitIsletBoxes(px, py, pz, sc, obsCfg, emit),
  carbet: (px, py, pz, _ud, sc, rotY, obsCfg, emit) => emitCarbetBoxes(px, py, pz, sc, rotY, obsCfg, emit),
  waterfall: (px, py, pz, _ud, _sc, _rotY, obsCfg, emit) => emitWaterfallCliffBoxes(px, py, pz, obsCfg, emit),
};

/**
 * Emits every solid world-space collision box of a corridor scenery obstacle:
 * `emit(cx, cy, cz, hx, hy, hz, dmg, rotY, obsClass)`.
 */
export function emitSceneryHitboxes(s, emit, pos, obsCfg) {
  const ud = s?.mesh?.userData;
  if (!ud || !pos) return;
  const fn = OBSTACLE_EMITTERS[s.kind];
  if (!fn) return;
  const sc = s.mesh.scale?.x || 1;
  const rotY = s.mesh.rotation?.y || 0;
  fn(pos.x, pos.y, pos.z, ud, sc, rotY, obsCfg, emit);
}
