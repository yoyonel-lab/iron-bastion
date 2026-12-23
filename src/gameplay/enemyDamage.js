// @ts-check
/**
 * Enemy structural part detachment, agony spiral physics, and debris chunk selection.
 * @module gameplay/enemyDamage
 */
import { LIFE_STATE } from '../core/arena.js';
import { clamp } from '../core/math.js';
import { HIT_ZONE_ROLE } from '../physics/enemyHitboxes.js';

/** Default enemy HP fallback when `maxHp` is unset. */
const DEFAULT_ENEMY_MAX_HP = 24;
/** Overkill fraction (`-hp / maxHp`) that bypasses agony and triggers instant shatter. */
const OVERKILL_SHATTER_RATIO = 0.5;
/** Z threshold beyond which enemies always shatter immediately instead of entering agony. */
const INSTANT_SHATTER_Z = -18;
/** Downward gravity acceleration (world units/s^2) during enemy agony fall. */
const AGONY_GRAVITY = 16.5;
/** Interval in seconds between agony trail sparks/smoke puffs. */
const AGONY_SPARK_INTERVAL_SEC = 0.11;
/** Floor clearance and rear Z limit terminating enemy agony. */
const AGONY_FLOOR_CLEARANCE = 0.6;
const AGONY_DESPAWN_Z = 10;

/**
 * Enemy death animation modes.
 * @readonly
 * @enum {string}
 */
export const ENEMY_DEATH_MODE = Object.freeze({ AGONY: 'agony', INSTANT_SHATTER: 'instant_shatter' });

/**
 * Debris budget limits for a quality tier.
 * @typedef {Object} DebrisBudget
 * @property {number} maxEnemyActive
 * @property {number} maxChunksPerKill
 * @property {number} maxChunksPerNova
 * @property {number} debrisLifeSec
 * @property {number} bossDebrisLifeSec
 * @property {number} sparkIntervalSec
 */

/**
 * Detachable enemy sub-part definition.
 * @typedef {Object} EnemyPartSpec
 * @property {string} id
 * @property {number} bit
 * @property {number} mask
 * @property {number} threshold
 * @property {string} geoKey
 * @property {readonly [number, number, number]} anchor
 * @property {number} side
 * @property {number} rotZ
 * @property {number} rotY
 * @property {readonly string[]} cascade
 * @property {string | null} nodeKey
 * @property {number} rollBias
 * @property {number} fireRatePenalty
 * @property {number} jumpPenalty
 */

/**
 * Death chunk spawn descriptor for an enemy type.
 * @typedef {Object} EnemyDeathChunkSpec
 * @property {string} geoKey
 * @property {readonly [number, number, number]} anchor
 * @property {number} bit
 * @property {readonly [number, number, number]} dir
 * @property {number} speed
 * @property {number} spin
 * @property {number} rotZ
 * @property {number} rotY
 * @property {number} priority
 */

/**
 * Structural damage & death specification for an enemy archetype.
 * @typedef {Object} EnemyDamageSpec
 * @property {boolean} surface
 * @property {number} agonySec
 * @property {boolean} heavy
 * @property {Readonly<Record<string, Readonly<EnemyPartSpec>>>} partMap
 * @property {readonly Readonly<EnemyDeathChunkSpec>[]} deathChunks
 */

/**
 * Agony step output flags (mutated in place, non-reentrant).
 * @typedef {Object} EnemyAgonyStepResult
 * @property {boolean} detonate
 * @property {boolean} spark
 * @property {boolean} midShed
 */

const mkB = (a, b, c, d, e, f) =>
  Object.freeze({
    maxEnemyActive: a,
    maxChunksPerKill: b,
    maxChunksPerNova: c,
    debrisLifeSec: d,
    bossDebrisLifeSec: e,
    sparkIntervalSec: f,
  });

/**
 * Preset debris budgets for mobile vs desktop hardware tiers.
 * @type {Readonly<{ mobile: Readonly<DebrisBudget>, desktop: Readonly<DebrisBudget> }>}
 */
export const ENEMY_DEBRIS_BUDGET = Object.freeze({
  mobile: mkB(16, 3, 2, 1.85, 3.4, 0.22),
  desktop: mkB(30, 6, 3, 2.35, 4.4, 0.14),
});

/**
 * Resolves the active debris budget from quality preset and pointer form factor.
 * @param {string} [preset='HIGH'] Quality preset identifier.
 * @param {boolean} [isMobile=false] Whether device uses a coarse pointer.
 * @returns {Readonly<DebrisBudget>}
 */
export const resolveEnemyDebrisBudget = (preset = 'HIGH', isMobile = false) =>
  isMobile || preset === 'MOBILE' || preset === 'PERF' || preset === 'PERFORMANCE'
    ? ENEMY_DEBRIS_BUDGET.mobile
    : ENEMY_DEBRIS_BUDGET.desktop;

const gSide = (g, s) => (g.endsWith('_') ? `${g}${s}` : g);
const P = (id, bit, threshold, geoKey, x, y, z, o = {}) =>
  Object.freeze({
    id,
    bit,
    mask: 1 << bit,
    threshold,
    geoKey,
    anchor: Object.freeze([x, y, z]),
    side: o.s ?? (x < -0.1 ? -1 : x > 0.1 ? 1 : 0),
    rotZ: o.rZ ?? 0,
    rotY: o.rY ?? 0,
    cascade: Object.freeze(o.cas || []),
    nodeKey: o.nk || null,
    rollBias: o.rb ?? 0,
    fireRatePenalty: o.fp ?? 0,
    jumpPenalty: o.jp ?? 0,
  });
const PLR = (base, bitL, th, g, x, y, z, rb, oL = {}, oR = {}) => [
  P(`${base}_l`, bitL, th, gSide(g, 'l'), -x, y, z, { s: -1, rb, ...oL }),
  P(`${base}_r`, bitL + 1, th, gSide(g, 'r'), x, y, z, { s: 1, rb: -rb, ...oR }),
];
const C = (geoKey, x, y, z, dx, dy, dz, speed, spin, priority, bit = 0, rotZ = 0, rotY = 0) =>
  Object.freeze({
    geoKey,
    anchor: Object.freeze([x, y, z]),
    bit,
    dir: Object.freeze([dx, dy, dz]),
    speed,
    spin,
    rotZ,
    rotY,
    priority,
  });
const CLR = (g, x, y, z, dx, dy, dz, spd, spin, pL, pR, bitL = 0) => [
  C(gSide(g, 'l'), -x, y, z, -dx, dy, dz, spd, spin, pL, bitL),
  C(gSide(g, 'r'), x, y, z, dx, dy, dz, spd, spin, pR, bitL ? bitL + 1 : 0),
];
const S = (surface, agonySec, heavy, parts, chunks) =>
  Object.freeze({
    surface,
    agonySec,
    heavy,
    partMap: Object.freeze(Object.fromEntries(parts.map((p) => [p.id, p]))),
    deathChunks: Object.freeze(chunks),
  });
const mkWasp = (p, by, wx, wy, wz) => {
  const parts = PLR('wing', 1, 7, `${p}_wing_`, wx, wy, wz, 0.34, { nk: 'wingR' }, { nk: 'wingL' });
  return S(false, 0.4, false, parts, [
    C(`${p}_body`, 0, by, 0, 0, 0.35, 0.25, 11, 6.5, 0),
    ...CLR(`${p}_wing_`, wx, wy, wz, 1, 0.65, 0.2, 14, 9, 1, 1, 1),
  ]);
};

const PI = Math.PI;
const SPIDER_ANGLES = [0.65, -0.65, PI - 0.65, PI + 0.65];
function makeSpiderSpec() {
  const parts = [];
  const chunks = [
    C('cayman_chassis', 0, 0.2, 0.1, 0, 0.25, 0.4, 10, 5.5, 0),
    C('cayman_dome', 0, 1.5, 0.1, 0, 1, 0.15, 15, 9, 1),
  ];
  for (let i = 0; i < SPIDER_ANGLES.length; i++) {
    const dx = Math.cos(SPIDER_ANGLES[i]);
    const dz = Math.sin(SPIDER_ANGLES[i]);
    const ax = dx * 2.6;
    const az = dz * 2.6;
    const rY = Math.atan2(-dz, dx);
    parts.push(P(`leg_${i}`, i + 1, 14, 'cayman_leg', ax, 0.2, az, { s: dx < 0 ? -1 : 1, rY, jp: 0.2 }));
    chunks.push(
      C('cayman_leg', ax, 0.2, az, dx * 1.1, 0.45, dz * 0.8 + 0.2, 14, 8.5, i < 2 ? 1 : 2, i + 1, 0, rY)
    );
  }
  return S(false, 0.5, true, parts, chunks);
}

const XFOIL_P = [
  P('foil_diag_a', 1, 7, 'xfoil_spar', 1.4, 0.9, 0.25, { s: 1, rZ: 0.62, rb: -0.26 }),
  P('foil_diag_b', 2, 7, 'xfoil_spar', -1.4, 0.9, 0.25, { s: -1, rZ: -0.62, rb: 0.26 }),
];
const XFOIL_C = [
  C('xfoil_core', 0, 0, 0, 0, 0.35, 0.3, 11, 6.5, 0),
  C('xfoil_spar', 1.4, 0.9, 0.25, 0.9, 0.65, 0.2, 15, 9.5, 1, 1, 0.62),
  C('xfoil_spar', -1.4, 0.9, 0.25, -0.9, 0.65, 0.2, 15, 9.5, 1, 2, PI - 0.62),
  C('xfoil_spar', -1.4, -0.9, 0.25, -0.9, -0.35, 0.25, 14, 9, 2, 1, PI + 0.62),
  C('xfoil_spar', 1.4, -0.9, 0.25, 0.9, -0.35, 0.25, 14, 9, 2, 2, -0.62),
];
const FRIG_P = [
  ...PLR('pod', 1, 18, 'frigate_pod', 3.8, 0.1, 1, 0.18, { fp: 0.2 }, { fp: 0.2 }),
  P('ventral_fin', 3, 18, 'frigate_ventral', 0, -1.65, 0.45, { s: 0 }),
];
const FRIG_C = [
  C('frigate_hull_f', 0, 0.1, -2, -0.35, 0.45, -0.35, 12, 4.5, 0),
  C('frigate_hull_r', 0, 0.1, 2, 0.35, 0.25, 0.65, 11, 4, 0),
  C('frigate_dorsal', 0, 2, 0.4, 0.1, 1.05, 0.1, 16, 7, 1),
  ...CLR('frigate_pod', 3.8, 0.1, 1, 1.05, 0.35, 0.3, 15, 7.5, 1, 2, 1),
  C('frigate_ventral', 0, -1.65, 0.45, 0, -0.75, 0.35, 13, 6.5, 2, 3),
];
const GUN_P = [
  ...PLR('rotor', 1, 14, 'gunship_rotor', 3.8, 1.32, -0.2, 0.22, { nk: 'rotorL' }, { nk: 'rotorR' }),
  ...PLR('wing', 3, 18, 'gunship_wing_', 2.35, 0.36, -0.45, 0.32, { cas: ['rotor_l'] }, { cas: ['rotor_r'] }),
];
const GUN_C = [
  C('gunship_hull', 0, 0.18, 0.1, 0, 0.3, 0.35, 10, 5.5, 0),
  ...CLR('gunship_wing_', 2.35, 0.36, -0.45, 1, 0.45, 0.2, 14, 8, 1, 1, 3),
  ...CLR('gunship_rotor', 3.8, 1.32, -0.2, 0.7, 1, 0.1, 16, 12, 2, 2, 1),
  C('gunship_nacelle', -3.8, 0.55, -0.2, -0.9, 0.2, 0.35, 13, 7.5, 2, 3),
];
const SKIM_C = [
  C('skimmer_bridge', 0, 0.25, -0.4, 0, 0.95, 0.15, 14, 7.5, 0),
  ...CLR('skimmer_pontoon', 0.95, 0.08, 0, 0.95, 0.55, 0.25, 13, 8, 1, 1),
];
const CRAWL_C = [
  C('crawler_turret', 0, 1.1, 0, 0.05, 1.25, 0.1, 17, 8.5, 0),
  ...CLR('crawler_hull_', 0.95, 0.25, 0, 0.95, 0.5, 0.2, 12, 6, 1, 1),
];
const INT_P = PLR('wing', 1, 6, 'interceptor_wing_', 1.35, -0.05, 0, 0.32);
const INT_C = [
  C('interceptor_core', 0, 0.06, -0.2, 0, 0.35, 0.25, 12, 7, 0),
  ...CLR('interceptor_wing_', 1.35, -0.05, 0, 1, 0.5, 0.2, 15, 9.5, 1, 1, 1),
];
const PIR_P = PLR('fin', 1, 10, 'piranha_fin_', 1.72, 0.04, -0.45, 0.22);
const PIR_C = [
  C('piranha_torso', 0, 0.3, -0.5, 0, 0.55, 0.3, 11, 6, 0),
  C('piranha_jaw', 0, 0.15, 2, 0, 0.95, -0.3, 14, 8, 1),
  ...CLR('piranha_fin_', 1.72, 0.04, -0.45, 1, 0.55, 0.2, 13, 8.5, 1, 2, 1),
];

/**
 * Enemy structural damage and shatter specs keyed by archetype/variant key.
 * @type {Readonly<Record<string, Readonly<EnemyDamageSpec>>>}
 */
export const ENEMY_DAMAGE_SPECS = Object.freeze({
  xfoil: S(false, 0.42, false, XFOIL_P, XFOIL_C),
  skimmer: S(true, 0, false, [], SKIM_C),
  frigate: S(false, 0.58, true, FRIG_P, FRIG_C),
  crawler: S(true, 0, false, [], CRAWL_C),
  gunship: S(false, 0.52, true, GUN_P, GUN_C),
  interceptor: S(false, 0.38, false, INT_P, INT_C),
  wasp_toucan: mkWasp('toucan', 0.08, 1.8, 0.32, -0.4),
  wasp_macaw: mkWasp('macaw', 0.06, 2.1, 0.08, -0.45),
  piranha: S(true, 0, false, PIR_P, PIR_C),
  cayman: makeSpiderSpec(),
});

/**
 * Resolves the damage specification for an enemy slot (`wasp` selects toucan/macaw by `variant`).
 * @param {Record<string, any> | null | undefined} e Enemy pool slot.
 * @returns {Readonly<EnemyDamageSpec> | null}
 */
export const getEnemyDamageSpec = (e) =>
  !e
    ? null
    : e.kind === 'wasp'
      ? ENEMY_DAMAGE_SPECS[e.variant % 2 === 1 ? 'wasp_macaw' : 'wasp_toucan']
      : ENEMY_DAMAGE_SPECS[e.kind] || null;

/**
 * Normalizes hitbox sub-part IDs (e.g. `leg_upper_2` -> `leg_2`) to structural part keys.
 * @param {string | null | undefined} id Hitbox sub-part ID.
 * @returns {string | null}
 */
export const resolveEnemyPartKey = (id) =>
  !id ? null : id.startsWith('leg_upper_') || id.startsWith('leg_lower_') ? `leg_${id.slice(-1)}` : id;

/**
 * Resets all structural damage, degradation multipliers, and agony timers on an enemy slot.
 * @param {Record<string, any>} e Enemy pool slot.
 * @param {number} [maxHp=0] Maximum HP override (falls back to `e.maxHp` or 24).
 * @returns {void}
 */
export function resetEnemyDamageState(e, maxHp = 0) {
  e.maxHp = maxHp || e.maxHp || DEFAULT_ENEMY_MAX_HP;
  e.detachedMask = e.scorch = e.agonyTimer = e.agonyDur = e.agonySparkTimer = 0;
  e.agonyVelX = e.agonyVelY = e.agonyVelZ = e.agonyRoll = e.agonyPitch = e.rollBias = 0;
  e.dmgVisualDirty = true;
  e.dying = e.agonyMidShedDone = false;
  e.agonySpinDir = e.fireRateMul = e.jumpHeightMul = 1;
  if (!e.partDmg) e.partDmg = new Float32Array(8);
  else e.partDmg.fill(0);
}

/**
 * Recomputes roll bias, fire-rate penalty, and jump-height penalty from `e.detachedMask`.
 * @param {Record<string, any>} e Enemy pool slot.
 * @returns {void}
 */
export function recomputeEnemyDegradation(e) {
  const spec = getEnemyDamageSpec(e);
  if (!spec) return;
  let rollBias = 0;
  let firePen = 0;
  let jumpPen = 0;
  const mask = e.detachedMask || 0;
  for (const p of Object.values(spec.partMap)) {
    if ((mask & p.mask) === 0) continue;
    rollBias += p.rollBias;
    firePen += p.fireRatePenalty;
    jumpPen += p.jumpPenalty;
  }
  e.rollBias = clamp(rollBias, -0.65, 0.65);
  e.fireRateMul = clamp(1 + firePen, 1, 1.8);
  e.jumpHeightMul = clamp(1 - jumpPen, 0.25, 1);
}

/** @type {Readonly<EnemyPartSpec>[]} */
const _detachedOut = [];
function detachCascade(e, spec, partKey, out) {
  const part = spec.partMap[partKey];
  if (!part || (e.detachedMask & part.mask) !== 0) return;
  e.detachedMask |= part.mask;
  e.dmgVisualDirty = true;
  out.push(part);
  for (let i = 0; i < part.cascade.length; i++) detachCascade(e, spec, part.cascade[i], out);
}

/**
 * Applies damage to a hit enemy sub-part and triggers threshold + cascade detachment.
 * Reuses `out` (zero-GC, non-reentrant).
 * @param {Record<string, any>} e Enemy pool slot.
 * @param {string | null | undefined} partId Hitbox part identifier.
 * @param {number} dmg Damage applied to the part.
 * @param {Readonly<EnemyPartSpec>[]} [out] Scratch output array.
 * @returns {Readonly<EnemyPartSpec>[]} Newly detached parts.
 */
export function applyEnemyPartHit(e, partId, dmg, out = _detachedOut) {
  out.length = 0;
  const spec = getEnemyDamageSpec(e);
  if (!spec || dmg <= 0) return out;
  e.scorch = clamp(1 - Math.max(0, e.hp) / Math.max(1, e.maxHp || DEFAULT_ENEMY_MAX_HP), 0, 1);
  e.dmgVisualDirty = true;
  const key = resolveEnemyPartKey(partId);
  const part = key ? spec.partMap[key] : null;
  if (!part || (e.detachedMask & part.mask) !== 0) return out;
  if (!e.partDmg) e.partDmg = new Float32Array(8);
  if ((e.partDmg[part.bit] += dmg) >= part.threshold) {
    detachCascade(e, spec, key, out);
    recomputeEnemyDegradation(e);
  }
  return out;
}

/**
 * Detaches the first still-attached sub-part during mid-agony breakup.
 * Reuses `out` (zero-GC, non-reentrant).
 * @param {Record<string, any>} e Enemy pool slot.
 * @param {Readonly<EnemyPartSpec>[]} [out] Scratch output array.
 * @returns {Readonly<EnemyPartSpec>[]} Detached part(s) (empty if none left).
 */
export function shedOneAgonyPart(e, out = _detachedOut) {
  out.length = 0;
  const spec = getEnemyDamageSpec(e);
  if (!spec) return out;
  const mask = e.detachedMask || 0;
  for (const part of Object.values(spec.partMap)) {
    if ((mask & part.mask) !== 0) continue;
    detachCascade(e, spec, part.id, out);
    recomputeEnemyDegradation(e);
    return out;
  }
  return out;
}

/**
 * Decides whether a lethal hit sends an enemy into spiral agony or instant shatter.
 * @param {Record<string, any>} e Enemy pool slot.
 * @param {Object} [ctx]
 * @param {string} [ctx.cause='laser'] Kill cause (`'laser'`, `'nova'`, `'ram'`, `'instant'`).
 * @param {string} [ctx.hitRole=HIT_ZONE_ROLE.BODY]
 * @param {boolean} [ctx.homing=false]
 * @param {number} [ctx.overkillDmg=0] Excess damage past 0 HP.
 * @returns {string} Value from `ENEMY_DEATH_MODE`.
 */
export function resolveEnemyDeathMode(e, ctx = {}) {
  const spec = getEnemyDamageSpec(e);
  if (!spec || spec.surface || spec.agonySec <= 0) return ENEMY_DEATH_MODE.INSTANT_SHATTER;
  const { cause = 'laser', hitRole = HIT_ZONE_ROLE.BODY, homing = false, overkillDmg = 0 } = ctx;
  const instant =
    cause === 'nova' ||
    cause === 'ram' ||
    cause === 'instant' ||
    hitRole === HIT_ZONE_ROLE.WEAKPOINT ||
    homing ||
    overkillDmg >= Math.max(1, e.maxHp || DEFAULT_ENEMY_MAX_HP) * OVERKILL_SHATTER_RATIO ||
    (e.currPos?.z ?? 0) >= INSTANT_SHATTER_Z;
  return instant ? ENEMY_DEATH_MODE.INSTANT_SHATTER : ENEMY_DEATH_MODE.AGONY;
}

/**
 * Transitions an enemy slot into the spiral agony falling state.
 * @param {Record<string, any>} e Enemy pool slot.
 * @param {number} [hitSide=0] Lateral hit sign determining spin direction.
 * @returns {void}
 */
export function beginEnemyAgony(e, hitSide = 0) {
  const spec = getEnemyDamageSpec(e);
  const h = Boolean(spec?.heavy);
  e.dying = e.dmgVisualDirty = true;
  e.hp = e.agonyRoll = e.agonyPitch = 0;
  e.lifeState = LIFE_STATE.DYING;
  e.inScreen = e.agonyMidShedDone = false;
  e.fireTimer = 99;
  e.scorch = 1;
  e.agonyDur = e.agonyTimer = spec?.agonySec || 0.42;
  e.agonySparkTimer = 0.04;
  e.agonySpinDir = hitSide !== 0 ? Math.sign(hitSide) : e.poolIdx % 2 === 0 ? 1 : -1;
  e.agonyVelX = e.agonySpinDir * (h ? 6.5 : 11);
  e.agonyVelY = h ? -4.2 : -6.5;
  e.agonyVelZ = h ? 24 : 36;
}

/** @type {EnemyAgonyStepResult} */
const _agonyStep = { detonate: false, spark: false, midShed: false };

/**
 * Advances agony kinematics by `dt` seconds. Reuses `out` (zero-GC, non-reentrant).
 * @param {Record<string, any>} e Enemy pool slot.
 * @param {number} dt Timestep in seconds.
 * @param {number} [floorY=0] Local corridor floor altitude in world units.
 * @param {EnemyAgonyStepResult} [out] Scratch step flags output.
 * @returns {EnemyAgonyStepResult}
 */
export function stepEnemyAgony(e, dt, floorY = 0, out = _agonyStep) {
  out.detonate = out.spark = out.midShed = false;
  e.agonyTimer -= dt;
  e.agonyVelY -= AGONY_GRAVITY * dt;
  e.currPos.x += e.agonyVelX * dt;
  e.currPos.y += e.agonyVelY * dt;
  e.currPos.z += e.agonyVelZ * dt;
  const spec = getEnemyDamageSpec(e);
  e.agonyRoll += e.agonySpinDir * (spec?.heavy ? 4.8 : 9.2) * dt;
  e.agonyPitch = clamp(e.agonyPitch - 1.8 * dt, -0.85, 0.35);
  if ((e.agonySparkTimer -= dt) <= 0) {
    e.agonySparkTimer = AGONY_SPARK_INTERVAL_SEC;
    out.spark = true;
  }
  if (spec?.heavy && !e.agonyMidShedDone && e.agonyTimer <= e.agonyDur * 0.5)
    e.agonyMidShedDone = out.midShed = true;
  if (e.agonyTimer <= 0 || e.currPos.y <= floorY + AGONY_FLOOR_CLEARANCE || e.currPos.z > AGONY_DESPAWN_Z)
    out.detonate = true;
  return out;
}

/** @type {Readonly<EnemyDeathChunkSpec>[]} */
const _chunksOut = [];

/**
 * Collects up to `maxCount` remaining intact chunks ordered by priority (0 -> 2).
 * Reuses `out` (zero-GC, non-reentrant).
 * @param {Record<string, any>} e Enemy pool slot.
 * @param {number} [maxCount=6] Maximum debris chunks allowed by budget.
 * @param {Readonly<EnemyDeathChunkSpec>[]} [out] Scratch output array.
 * @returns {Readonly<EnemyDeathChunkSpec>[]}
 */
export function collectEnemyDeathChunks(e, maxCount = 6, out = _chunksOut) {
  out.length = 0;
  const spec = getEnemyDamageSpec(e);
  if (!spec || maxCount <= 0) return out;
  const mask = e.detachedMask || 0;
  for (let prio = 0; prio <= 2 && out.length < maxCount; prio++) {
    for (let i = 0; i < spec.deathChunks.length && out.length < maxCount; i++) {
      const ch = spec.deathChunks[i];
      if (ch.priority === prio && !(ch.bit && (mask & (1 << ch.bit)) !== 0)) out.push(ch);
    }
  }
  return out;
}
