import { LIFE_STATE } from '../core/arena.js';
import { clamp } from '../core/math.js';
import { HIT_ZONE_ROLE } from '../physics/geometry.js';

/** Death resolution modes returned by `resolveEnemyDeathMode()`. */
export const ENEMY_DEATH_MODE = Object.freeze({
  AGONY: 'agony',
  INSTANT_SHATTER: 'instant_shatter',
});

/** Preset-scaled debris budgets (4A: 36-slot pool, 16 active cap on MOBILE/PERFORMANCE, Arwing chunks protected). */
export const ENEMY_DEBRIS_BUDGET = Object.freeze({
  mobile: Object.freeze({
    maxEnemyActive: 16,
    maxChunksPerKill: 3,
    maxChunksPerNova: 2,
    debrisLifeSec: 1.85,
    bossDebrisLifeSec: 3.4,
    sparkIntervalSec: 0.22,
  }),
  desktop: Object.freeze({
    maxEnemyActive: 30,
    maxChunksPerKill: 6,
    maxChunksPerNova: 3,
    debrisLifeSec: 2.35,
    bossDebrisLifeSec: 4.4,
    sparkIntervalSec: 0.14,
  }),
});

/** Resolves mobile vs desktop debris budget from quality preset name or coarse-pointer flag. */
export function resolveEnemyDebrisBudget(preset = 'HIGH', isMobile = false) {
  if (isMobile || preset === 'LEGACY' || preset === 'MOBILE' || preset === 'PERF' || preset === 'PERFORMANCE') {
    return ENEMY_DEBRIS_BUDGET.mobile;
  }
  return ENEMY_DEBRIS_BUDGET.desktop;
}

const DEF_PART = (id, bit, threshold, geoKey, anchor, opts = {}) =>
  Object.freeze({
    id,
    bit,
    mask: 1 << bit,
    threshold,
    geoKey,
    anchor: Object.freeze(anchor),
    side: opts.side ?? (anchor[0] < -0.1 ? -1 : anchor[0] > 0.1 ? 1 : 0),
    rotZ: opts.rotZ ?? 0,
    rotY: opts.rotY ?? 0,
    cascade: Object.freeze(opts.cascade || []),
    nodeKey: opts.nodeKey || null,
    rollBias: opts.rollBias ?? 0,
    fireRatePenalty: opts.fireRatePenalty ?? 0,
    jumpPenalty: opts.jumpPenalty ?? 0,
  });

const DEF_CHUNK = (geoKey, anchor, opts = {}) =>
  Object.freeze({
    geoKey,
    anchor: Object.freeze(anchor),
    bit: opts.bit ?? 0,
    dir: Object.freeze(opts.dir || [0, 0.35, 0.25]),
    speed: opts.speed ?? 13,
    spin: opts.spin ?? 7.5,
    rotZ: opts.rotZ ?? 0,
    rotY: opts.rotY ?? 0,
    priority: opts.priority ?? 2,
  });

const SPIDER_ANGLES = [0.65, -0.65, Math.PI - 0.65, Math.PI + 0.65];

function makeSpiderPartMap() {
  const parts = {};
  for (let i = 0; i < SPIDER_ANGLES.length; i++) {
    const a = SPIDER_ANGLES[i];
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const id = `leg_${i}`;
    parts[id] = DEF_PART(id, i + 1, 14, 'cayman_leg', [dx * 2.6, 0.2, dz * 2.6], {
      side: dx < 0 ? -1 : 1,
      rotY: Math.atan2(-dz, dx),
      jumpPenalty: 0.2,
    });
  }
  return Object.freeze(parts);
}

function makeSpiderDeathChunks() {
  const chunks = [
    DEF_CHUNK('cayman_chassis', [0, 0.2, 0.1], { dir: [0, 0.25, 0.4], speed: 10, spin: 5.5, priority: 0 }),
    DEF_CHUNK('cayman_dome', [0, 1.5, 0.1], { dir: [0, 1.0, 0.15], speed: 15, spin: 9.0, priority: 1 }),
  ];
  for (let i = 0; i < SPIDER_ANGLES.length; i++) {
    const a = SPIDER_ANGLES[i];
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    chunks.push(
      DEF_CHUNK('cayman_leg', [dx * 2.6, 0.2, dz * 2.6], {
        bit: i + 1,
        dir: [dx * 1.1, 0.45, dz * 0.8 + 0.2],
        speed: 14,
        spin: 8.5,
        rotY: Math.atan2(-dz, dx),
        priority: i < 2 ? 1 : 2,
      })
    );
  }
  return Object.freeze(chunks);
}

/**
 * Canonical SSOT structural decomposition & fragmentation specs for all 9 corridor enemy classes
 * (10 visual variants including `wasp_toucan` and `wasp_macaw`).
 */
export const ENEMY_DAMAGE_SPECS = Object.freeze({
  xfoil: Object.freeze({
    surface: false,
    agonySec: 0.42,
    heavy: false,
    partMap: Object.freeze({
      foil_diag_a: DEF_PART('foil_diag_a', 1, 7, 'xfoil_spar', [1.4, 0.9, 0.25], {
        side: 1,
        rotZ: 0.62,
        rollBias: -0.26,
      }),
      foil_diag_b: DEF_PART('foil_diag_b', 2, 7, 'xfoil_spar', [-1.4, 0.9, 0.25], {
        side: -1,
        rotZ: -0.62,
        rollBias: 0.26,
      }),
    }),
    deathChunks: Object.freeze([
      DEF_CHUNK('xfoil_core', [0, 0, 0], { dir: [0, 0.35, 0.3], speed: 11, spin: 6.5, priority: 0 }),
      DEF_CHUNK('xfoil_spar', [1.4, 0.9, 0.25], {
        bit: 1,
        dir: [0.9, 0.65, 0.2],
        speed: 15,
        spin: 9.5,
        rotZ: 0.62,
        priority: 1,
      }),
      DEF_CHUNK('xfoil_spar', [-1.4, 0.9, 0.25], {
        bit: 2,
        dir: [-0.9, 0.65, 0.2],
        speed: 15,
        spin: 9.5,
        rotZ: Math.PI - 0.62,
        priority: 1,
      }),
      DEF_CHUNK('xfoil_spar', [-1.4, -0.9, 0.25], {
        bit: 1,
        dir: [-0.9, -0.35, 0.25],
        speed: 14,
        spin: 9.0,
        rotZ: Math.PI + 0.62,
        priority: 2,
      }),
      DEF_CHUNK('xfoil_spar', [1.4, -0.9, 0.25], {
        bit: 2,
        dir: [0.9, -0.35, 0.25],
        speed: 14,
        spin: 9.0,
        rotZ: -0.62,
        priority: 2,
      }),
    ]),
  }),

  skimmer: Object.freeze({
    surface: true,
    agonySec: 0,
    heavy: false,
    partMap: Object.freeze({}),
    deathChunks: Object.freeze([
      DEF_CHUNK('skimmer_bridge', [0, 0.25, -0.4], { dir: [0, 0.95, 0.15], speed: 14, spin: 7.5, priority: 0 }),
      DEF_CHUNK('skimmer_pontoon', [-0.95, 0.08, 0], {
        dir: [-0.95, 0.55, 0.25],
        speed: 13,
        spin: 8.0,
        priority: 1,
      }),
      DEF_CHUNK('skimmer_pontoon', [0.95, 0.08, 0], {
        dir: [0.95, 0.55, 0.25],
        speed: 13,
        spin: 8.0,
        priority: 1,
      }),
    ]),
  }),

  frigate: Object.freeze({
    surface: false,
    agonySec: 0.58,
    heavy: true,
    partMap: Object.freeze({
      pod_l: DEF_PART('pod_l', 1, 18, 'frigate_pod', [-3.8, 0.1, 1.0], {
        side: -1,
        rollBias: 0.18,
        fireRatePenalty: 0.2,
      }),
      pod_r: DEF_PART('pod_r', 2, 18, 'frigate_pod', [3.8, 0.1, 1.0], {
        side: 1,
        rollBias: -0.18,
        fireRatePenalty: 0.2,
      }),
      ventral_fin: DEF_PART('ventral_fin', 3, 18, 'frigate_ventral', [0, -1.65, 0.45], {
        side: 0,
      }),
    }),
    deathChunks: Object.freeze([
      DEF_CHUNK('frigate_hull_f', [0, 0.1, -2.0], {
        dir: [-0.35, 0.45, -0.35],
        speed: 12,
        spin: 4.5,
        priority: 0,
      }),
      DEF_CHUNK('frigate_hull_r', [0, 0.1, 2.0], { dir: [0.35, 0.25, 0.65], speed: 11, spin: 4.0, priority: 0 }),
      DEF_CHUNK('frigate_dorsal', [0, 2.0, 0.4], { dir: [0.1, 1.05, 0.1], speed: 16, spin: 7.0, priority: 1 }),
      DEF_CHUNK('frigate_pod', [-3.8, 0.1, 1.0], {
        bit: 1,
        dir: [-1.05, 0.35, 0.3],
        speed: 15,
        spin: 7.5,
        priority: 1,
      }),
      DEF_CHUNK('frigate_pod', [3.8, 0.1, 1.0], {
        bit: 2,
        dir: [1.05, 0.35, 0.3],
        speed: 15,
        spin: 7.5,
        priority: 2,
      }),
      DEF_CHUNK('frigate_ventral', [0, -1.65, 0.45], {
        bit: 3,
        dir: [0, -0.75, 0.35],
        speed: 13,
        spin: 6.5,
        priority: 2,
      }),
    ]),
  }),

  crawler: Object.freeze({
    surface: true,
    agonySec: 0,
    heavy: false,
    partMap: Object.freeze({}),
    deathChunks: Object.freeze([
      DEF_CHUNK('crawler_turret', [0, 1.1, 0], { dir: [0.05, 1.25, 0.1], speed: 17, spin: 8.5, priority: 0 }),
      DEF_CHUNK('crawler_hull_l', [-0.95, 0.25, 0], { dir: [-0.95, 0.5, 0.2], speed: 12, spin: 6.0, priority: 1 }),
      DEF_CHUNK('crawler_hull_r', [0.95, 0.25, 0], { dir: [0.95, 0.5, 0.2], speed: 12, spin: 6.0, priority: 1 }),
    ]),
  }),

  gunship: Object.freeze({
    surface: false,
    agonySec: 0.52,
    heavy: true,
    partMap: Object.freeze({
      rotor_l: DEF_PART('rotor_l', 1, 14, 'gunship_rotor', [-3.8, 1.32, -0.2], {
        side: -1,
        nodeKey: 'rotorL',
        rollBias: 0.22,
      }),
      rotor_r: DEF_PART('rotor_r', 2, 14, 'gunship_rotor', [3.8, 1.32, -0.2], {
        side: 1,
        nodeKey: 'rotorR',
        rollBias: -0.22,
      }),
      wing_l: DEF_PART('wing_l', 3, 18, 'gunship_wing_l', [-2.35, 0.36, -0.45], {
        side: -1,
        cascade: ['rotor_l'],
        rollBias: 0.32,
      }),
      wing_r: DEF_PART('wing_r', 4, 18, 'gunship_wing_r', [2.35, 0.36, -0.45], {
        side: 1,
        cascade: ['rotor_r'],
        rollBias: -0.32,
      }),
    }),
    deathChunks: Object.freeze([
      DEF_CHUNK('gunship_hull', [0, 0.18, 0.1], { dir: [0, 0.3, 0.35], speed: 10, spin: 5.5, priority: 0 }),
      DEF_CHUNK('gunship_wing_l', [-2.35, 0.36, -0.45], {
        bit: 3,
        dir: [-1.0, 0.45, 0.2],
        speed: 14,
        spin: 8.0,
        priority: 1,
      }),
      DEF_CHUNK('gunship_wing_r', [2.35, 0.36, -0.45], {
        bit: 4,
        dir: [1.0, 0.45, 0.2],
        speed: 14,
        spin: 8.0,
        priority: 1,
      }),
      DEF_CHUNK('gunship_rotor', [-3.8, 1.32, -0.2], {
        bit: 1,
        dir: [-0.7, 1.0, 0.1],
        speed: 16,
        spin: 12.0,
        priority: 2,
      }),
      DEF_CHUNK('gunship_rotor', [3.8, 1.32, -0.2], {
        bit: 2,
        dir: [0.7, 1.0, 0.1],
        speed: 16,
        spin: 12.0,
        priority: 2,
      }),
      DEF_CHUNK('gunship_nacelle', [-3.8, 0.55, -0.2], {
        bit: 3,
        dir: [-0.9, 0.2, 0.35],
        speed: 13,
        spin: 7.5,
        priority: 2,
      }),
    ]),
  }),

  interceptor: Object.freeze({
    surface: false,
    agonySec: 0.38,
    heavy: false,
    partMap: Object.freeze({
      wing_l: DEF_PART('wing_l', 1, 6, 'interceptor_wing_l', [-1.35, -0.05, 0.0], {
        side: -1,
        rollBias: 0.32,
      }),
      wing_r: DEF_PART('wing_r', 2, 6, 'interceptor_wing_r', [1.35, -0.05, 0.0], {
        side: 1,
        rollBias: -0.32,
      }),
    }),
    deathChunks: Object.freeze([
      DEF_CHUNK('interceptor_core', [0, 0.06, -0.2], { dir: [0, 0.35, 0.25], speed: 12, spin: 7.0, priority: 0 }),
      DEF_CHUNK('interceptor_wing_l', [-1.35, -0.05, 0.0], {
        bit: 1,
        dir: [-1.0, 0.5, 0.2],
        speed: 15,
        spin: 9.5,
        priority: 1,
      }),
      DEF_CHUNK('interceptor_wing_r', [1.35, -0.05, 0.0], {
        bit: 2,
        dir: [1.0, 0.5, 0.2],
        speed: 15,
        spin: 9.5,
        priority: 1,
      }),
    ]),
  }),

  wasp_toucan: Object.freeze({
    surface: false,
    agonySec: 0.4,
    heavy: false,
    partMap: Object.freeze({
      wing_l: DEF_PART('wing_l', 1, 7, 'toucan_wing_l', [-1.8, 0.32, -0.4], {
        side: -1,
        nodeKey: 'wingR',
        rollBias: 0.34,
      }),
      wing_r: DEF_PART('wing_r', 2, 7, 'toucan_wing_r', [1.8, 0.32, -0.4], {
        side: 1,
        nodeKey: 'wingL',
        rollBias: -0.34,
      }),
    }),
    deathChunks: Object.freeze([
      DEF_CHUNK('toucan_body', [0, 0.08, 0], { dir: [0, 0.35, 0.25], speed: 11, spin: 6.5, priority: 0 }),
      DEF_CHUNK('toucan_wing_l', [-1.8, 0.32, -0.4], {
        bit: 1,
        dir: [-1.0, 0.65, 0.2],
        speed: 14,
        spin: 9.0,
        priority: 1,
      }),
      DEF_CHUNK('toucan_wing_r', [1.8, 0.32, -0.4], {
        bit: 2,
        dir: [1.0, 0.65, 0.2],
        speed: 14,
        spin: 9.0,
        priority: 1,
      }),
    ]),
  }),

  wasp_macaw: Object.freeze({
    surface: false,
    agonySec: 0.4,
    heavy: false,
    partMap: Object.freeze({
      wing_l: DEF_PART('wing_l', 1, 7, 'macaw_wing_l', [-2.1, 0.08, -0.45], {
        side: -1,
        nodeKey: 'wingR',
        rollBias: 0.34,
      }),
      wing_r: DEF_PART('wing_r', 2, 7, 'macaw_wing_r', [2.1, 0.08, -0.45], {
        side: 1,
        nodeKey: 'wingL',
        rollBias: -0.34,
      }),
    }),
    deathChunks: Object.freeze([
      DEF_CHUNK('macaw_body', [0, 0.06, 0], { dir: [0, 0.35, 0.25], speed: 11, spin: 6.5, priority: 0 }),
      DEF_CHUNK('macaw_wing_l', [-2.1, 0.08, -0.45], {
        bit: 1,
        dir: [-1.0, 0.65, 0.2],
        speed: 14,
        spin: 9.0,
        priority: 1,
      }),
      DEF_CHUNK('macaw_wing_r', [2.1, 0.08, -0.45], {
        bit: 2,
        dir: [1.0, 0.65, 0.2],
        speed: 14,
        spin: 9.0,
        priority: 1,
      }),
    ]),
  }),

  piranha: Object.freeze({
    surface: true,
    agonySec: 0,
    heavy: false,
    partMap: Object.freeze({
      fin_l: DEF_PART('fin_l', 1, 10, 'piranha_fin_l', [-1.72, 0.04, -0.45], {
        side: -1,
        rollBias: 0.22,
      }),
      fin_r: DEF_PART('fin_r', 2, 10, 'piranha_fin_r', [1.72, 0.04, -0.45], {
        side: 1,
        rollBias: -0.22,
      }),
    }),
    deathChunks: Object.freeze([
      DEF_CHUNK('piranha_torso', [0, 0.3, -0.5], { dir: [0, 0.55, 0.3], speed: 11, spin: 6.0, priority: 0 }),
      DEF_CHUNK('piranha_jaw', [0, 0.15, 2.0], { dir: [0, 0.95, -0.3], speed: 14, spin: 8.0, priority: 1 }),
      DEF_CHUNK('piranha_fin_l', [-1.72, 0.04, -0.45], {
        bit: 1,
        dir: [-1.0, 0.55, 0.2],
        speed: 13,
        spin: 8.5,
        priority: 1,
      }),
      DEF_CHUNK('piranha_fin_r', [1.72, 0.04, -0.45], {
        bit: 2,
        dir: [1.0, 0.55, 0.2],
        speed: 13,
        spin: 8.5,
        priority: 2,
      }),
    ]),
  }),

  cayman: Object.freeze({
    surface: false,
    agonySec: 0.5,
    heavy: true,
    partMap: makeSpiderPartMap(),
    deathChunks: makeSpiderDeathChunks(),
  }),
});

/** Resolves the canonical decomposition spec for an enemy slot (handling Toucan/Macaw variants). */
export function getEnemyDamageSpec(e) {
  if (!e) return null;
  if (e.kind === 'wasp')
    return e.variant % 2 === 1 ? ENEMY_DAMAGE_SPECS.wasp_macaw : ENEMY_DAMAGE_SPECS.wasp_toucan;
  return ENEMY_DAMAGE_SPECS[e.kind] || null;
}

/** Normalizes a hitbox part id (`leg_upper_2` / `leg_lower_2` -> `leg_2`) to its structural key. */
export function resolveEnemyPartKey(partId) {
  if (!partId) return null;
  if (partId.startsWith('leg_upper_') || partId.startsWith('leg_lower_')) {
    return `leg_${partId.slice(-1)}`;
  }
  return partId;
}

/** Resets all zero-GC per-slot structural damage and agony fields on spawn or pool release. */
export function resetEnemyDamageState(e, maxHp = 0) {
  e.maxHp = maxHp || e.maxHp || 24;
  e.detachedMask = 0;
  e.scorch = 0;
  e.dmgVisualDirty = true;
  e.dying = false;
  e.agonyTimer = 0;
  e.agonyDur = 0;
  e.agonySparkTimer = 0;
  e.agonyMidShedDone = false;
  e.agonySpinDir = 1;
  e.agonyVelX = 0;
  e.agonyVelY = 0;
  e.agonyVelZ = 0;
  e.agonyRoll = 0;
  e.agonyPitch = 0;
  e.rollBias = 0;
  e.fireRateMul = 1;
  e.jumpHeightMul = 1;
  if (!e.partDmg) e.partDmg = new Float32Array(8);
  else e.partDmg.fill(0);
}

/** Recomputes lightweight gameplay degradation modifiers from `e.detachedMask`. */
export function recomputeEnemyDegradation(e) {
  const spec = getEnemyDamageSpec(e);
  if (!spec) return;
  let rollBias = 0;
  let firePenalty = 0;
  let jumpPenalty = 0;
  const mask = e.detachedMask || 0;
  for (const part of Object.values(spec.partMap)) {
    if ((mask & part.mask) === 0) continue;
    rollBias += part.rollBias;
    firePenalty += part.fireRatePenalty;
    jumpPenalty += part.jumpPenalty;
  }
  e.rollBias = clamp(rollBias, -0.65, 0.65);
  e.fireRateMul = clamp(1 + firePenalty, 1, 1.8);
  e.jumpHeightMul = clamp(1 - jumpPenalty, 0.25, 1);
}

const _detachedOut = [];

function detachPartWithCascade(e, spec, partKey, out) {
  const part = spec.partMap[partKey];
  if (!part || (e.detachedMask & part.mask) !== 0) return;
  e.detachedMask |= part.mask;
  e.dmgVisualDirty = true;
  out.push(part);
  for (let i = 0; i < part.cascade.length; i++) {
    detachPartWithCascade(e, spec, part.cascade[i], out);
  }
}

/**
 * Applies structural part damage to an enemy slot when struck before death.
 * Returns a reused zero-GC array of newly sheared `DEF_PART` specs (empty if none detached).
 */
export function applyEnemyPartHit(e, partId, dmg, out = _detachedOut) {
  out.length = 0;
  const spec = getEnemyDamageSpec(e);
  if (!spec || dmg <= 0) return out;
  const maxHp = Math.max(1, e.maxHp || 24);
  e.scorch = clamp(1 - Math.max(0, e.hp) / maxHp, 0, 1);
  e.dmgVisualDirty = true;

  const partKey = resolveEnemyPartKey(partId);
  const part = partKey ? spec.partMap[partKey] : null;
  if (!part || (e.detachedMask & part.mask) !== 0) return out;

  if (!e.partDmg) e.partDmg = new Float32Array(8);
  e.partDmg[part.bit] += dmg;
  if (e.partDmg[part.bit] >= part.threshold) {
    detachPartWithCascade(e, spec, partKey, out);
    recomputeEnemyDegradation(e);
  }
  return out;
}

/**
 * Picks an attached detachable part to shear mid-agony on heavy craft (`frigate`, `gunship`, `cayman`).
 * Returns the sheared part spec (or null if none remain).
 */
export function shedOneAgonyPart(e, out = _detachedOut) {
  out.length = 0;
  const spec = getEnemyDamageSpec(e);
  if (!spec) return out;
  const mask = e.detachedMask || 0;
  for (const part of Object.values(spec.partMap)) {
    if ((mask & part.mask) === 0) {
      detachPartWithCascade(e, spec, part.id, out);
      recomputeEnemyDegradation(e);
      return out;
    }
  }
  return out;
}

/**
 * Hybrid death mode resolver (Arbitrage 2A):
 * - Instant shatter on weakpoint crit, overkill (>= 50% excess HP or homing), Nova Bomb, ramming,
 *   close proximity (`z >= -18`), or surface craft (`skimmer`, `crawler`, `piranha`).
 * - Short flaming spin agony (`LIFE_STATE.DYING`, `0.38..0.58s`) on standard distant aerial kills.
 */
export function resolveEnemyDeathMode(e, ctx = {}) {
  const spec = getEnemyDamageSpec(e);
  if (!spec || spec.surface || spec.agonySec <= 0) return ENEMY_DEATH_MODE.INSTANT_SHATTER;
  const { cause = 'laser', hitRole = HIT_ZONE_ROLE.BODY, homing = false, overkillDmg = 0 } = ctx;
  if (cause === 'nova' || cause === 'ram' || cause === 'instant') return ENEMY_DEATH_MODE.INSTANT_SHATTER;
  if (hitRole === HIT_ZONE_ROLE.WEAKPOINT || homing) return ENEMY_DEATH_MODE.INSTANT_SHATTER;
  const maxHp = Math.max(1, e.maxHp || 24);
  if (overkillDmg >= maxHp * 0.5) return ENEMY_DEATH_MODE.INSTANT_SHATTER;
  if ((e.currPos?.z ?? 0) >= -18) return ENEMY_DEATH_MODE.INSTANT_SHATTER;
  return ENEMY_DEATH_MODE.AGONY;
}

/** Initializes non-blocking flaming spin-of-death state (`LIFE_STATE.DYING`) on an aerial enemy. */
export function beginEnemyAgony(e, hitSide = 0) {
  const spec = getEnemyDamageSpec(e);
  const dur = spec?.agonySec || 0.42;
  e.dying = true;
  e.hp = 0;
  e.lifeState = LIFE_STATE.DYING;
  e.inScreen = false;
  e.fireTimer = 99;
  e.scorch = 1;
  e.dmgVisualDirty = true;
  e.agonyDur = dur;
  e.agonyTimer = dur;
  e.agonySparkTimer = 0.04;
  e.agonyMidShedDone = false;
  e.agonySpinDir = hitSide !== 0 ? Math.sign(hitSide) : e.poolIdx % 2 === 0 ? 1 : -1;
  e.agonyVelX = e.agonySpinDir * (spec?.heavy ? 6.5 : 11.0);
  e.agonyVelY = spec?.heavy ? -4.2 : -6.5;
  e.agonyVelZ = spec?.heavy ? 24 : 36;
  e.agonyRoll = 0;
  e.agonyPitch = 0;
}

/**
 * Advances a `LIFE_STATE.DYING` enemy through its flaming spin-of-death.
 * Returns `{ detonate, spark, midShed }` via a reused zero-GC result object.
 */
const _agonyStep = { detonate: false, spark: false, midShed: false };

export function stepEnemyAgony(e, dt, floorY = 0, out = _agonyStep) {
  out.detonate = false;
  out.spark = false;
  out.midShed = false;
  e.agonyTimer -= dt;
  e.agonyVelY -= 16.5 * dt;
  e.currPos.x += e.agonyVelX * dt;
  e.currPos.y += e.agonyVelY * dt;
  e.currPos.z += e.agonyVelZ * dt;

  const spec = getEnemyDamageSpec(e);
  const spinRate = spec?.heavy ? 4.8 : 9.2;
  e.agonyRoll += e.agonySpinDir * spinRate * dt;
  e.agonyPitch = clamp(e.agonyPitch - 1.8 * dt, -0.85, 0.35);

  e.agonySparkTimer -= dt;
  if (e.agonySparkTimer <= 0) {
    e.agonySparkTimer = 0.11;
    out.spark = true;
  }
  if (spec?.heavy && !e.agonyMidShedDone && e.agonyTimer <= e.agonyDur * 0.5) {
    e.agonyMidShedDone = true;
    out.midShed = true;
  }
  if (e.agonyTimer <= 0 || e.currPos.y <= floorY + 0.6 || e.currPos.z > 10) {
    out.detonate = true;
  }
  return out;
}

const _chunksOut = [];

/**
 * Collects remaining attached death fragments for an enemy, sorted by visual priority and capped
 * to `maxCount` (mobile-first silhouette preservation) with zero heap allocations.
 */
export function collectEnemyDeathChunks(e, maxCount = 6, out = _chunksOut) {
  out.length = 0;
  const spec = getEnemyDamageSpec(e);
  if (!spec || maxCount <= 0) return out;
  const mask = e.detachedMask || 0;
  const src = spec.deathChunks;
  for (let prio = 0; prio <= 2 && out.length < maxCount; prio++) {
    for (let i = 0; i < src.length && out.length < maxCount; i++) {
      const ch = src[i];
      if (ch.priority !== prio) continue;
      if (ch.bit && (mask & (1 << ch.bit)) !== 0) continue;
      out.push(ch);
    }
  }
  return out;
}
