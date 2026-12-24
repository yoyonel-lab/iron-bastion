// @ts-check
/**
 * Airframe structural part damage, cascade detachment, field repair, and flight degradation model.
 * @module gameplay/shipDamage
 */
import { clamp } from '../core/math.js';
import { ARWING_SCALE } from '../core/worldSpecs.js';
import { SHIP_HITBOX_PARTS } from '../physics/entityHitboxes.js';
import { getObstacleClassSpec } from '../physics/sceneryHitboxSpecs.js';

/** Base corridor cruise speed in world units/s used for velocity impact scaling. */
const BASE_WORLD_SPEED = 72;
/** Shield percentage below which incoming structural damage receives a low-shield multiplier. */
const LOW_SHIELD_THRESHOLD_PCT = 40;
/** Default HP restored to intact parts during G-Ring field repair. */
const DEFAULT_REPAIR_HP_RESTORE = 40;
/** Fraction of maxHp restored when reattaching a detached structural assembly. */
const REATTACH_HP_RATIO = 0.75;

/**
 * Valid structural part identifiers on the Arwing airframe.
 * @typedef {'core' | 'gdiff_l' | 'gdiff_r' | 'wing_inner_l' | 'wing_inner_r' | 'wing_tip_l' | 'wing_tip_r'} ShipPartId
 */

/**
 * Impact classification keys supported by structural damage calculation.
 * @typedef {'terrain' | 'boss_physical' | 'enemy' | 'boss_beam' | 'boss_bolt' | 'projectile'} ImpactType
 */

/**
 * Static specification of a structural Arwing assembly.
 * @typedef {Object} ShipPartSpec
 * @property {ShipPartId} id
 * @property {number} shaderIdx
 * @property {number} maxHp
 * @property {ShipPartId | null} parent
 * @property {number} side Lateral side sign (`-1` port, `0` center, `+1` starboard).
 * @property {boolean} detachable
 * @property {readonly [number, number, number]} anchor Local-space detachment anchor in unscaled Arwing units.
 * @property {readonly string[]} hitboxIds
 */

/**
 * Runtime health and detachment record for one Arwing part.
 * @typedef {Object} ShipPartRecord
 * @property {ShipPartId} id
 * @property {number} hp
 * @property {number} maxHp
 * @property {boolean} detached
 * @property {number} lastHitTime
 */

/**
 * Derived flight handling and weapon capability profile computed from intact parts.
 * @typedef {Object} ShipHandlingProfile
 * @property {number} driftX Lateral drift in world units/s.
 * @property {number} bankBias Passive roll bias in radians.
 * @property {number} steerXMul
 * @property {number} steerYMul
 * @property {number} dampingMul
 * @property {number} turbulence
 * @property {number} aimJitter
 * @property {number} rollDuration Duration in seconds.
 * @property {number} rollCooldown Cooldown in seconds.
 * @property {number} rollImpulse Lateral velocity impulse in world units/s.
 * @property {number} boostDrainMul
 * @property {number} boostRegenMul
 * @property {number} cruiseSpeedMul
 * @property {number} boostSpeedMul
 * @property {number} lockChargeSec Lock-on charge time in seconds.
 * @property {boolean} leftCannonOnline
 * @property {boolean} rightCannonOnline
 * @property {number} detachedCount
 * @property {number} lostGdiffs
 * @property {number} integrityPct Overall structural integrity (0–100).
 */

/**
 * Mutable per-run structural damage state container (reuses scratch arrays to stay zero-GC).
 * @typedef {Object} ShipDamageState
 * @property {Record<ShipPartId, ShipPartRecord>} parts
 * @property {ShipHandlingProfile} perf
 * @property {ShipPartId[]} detachedThisHit Scratch array cleared/populated on each `applyShipPartDamage` call.
 * @property {ShipPartId[]} repairedThisCall Scratch array cleared/populated on each `repairShipParts` call.
 * @property {{ partId: ShipPartId | null, structDmg: number, detachedCount: number, impactType: string | null }} lastEvent
 * @property {number} commsCooldown Seconds remaining before next shear comms callout.
 */

function computePartAnchor(hitboxIds, fallback) {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let n = 0;
  for (let i = 0; i < SHIP_HITBOX_PARTS.length; i++) {
    const p = SHIP_HITBOX_PARTS[i];
    if (!hitboxIds.includes(p.id)) continue;
    sx += p.cx;
    sy += p.cy;
    sz += p.cz;
    n++;
  }
  if (!n) return Object.freeze(fallback);
  const inv = 1 / (n * ARWING_SCALE);
  return Object.freeze([
    Number((sx * inv).toFixed(2)),
    Number((sy * inv).toFixed(2)),
    Number((sz * inv).toFixed(2)),
  ]);
}

/** @type {readonly [ShipPartId, number, ShipPartId | null, number, boolean, [number, number, number], string[]][]} */
const PART_ROWS = [
  ['core', 100, null, 0, false, [0, 0.1, 0], ['nose', 'fuselage']],
  ['gdiff_l', 54, 'core', -1, true, [-1.12, 0.05, 0], ['gdiff_l']],
  ['gdiff_r', 54, 'core', 1, true, [1.12, 0.05, 0], ['gdiff_r']],
  ['wing_inner_l', 38, 'gdiff_l', -1, true, [-2.4, 0, 0.35], ['wing_inner_l']],
  ['wing_inner_r', 38, 'gdiff_r', 1, true, [2.4, 0, 0.35], ['wing_inner_r']],
  ['wing_tip_l', 22, 'wing_inner_l', -1, true, [-4.4, 0.22, 1.45], ['wing_tip_l']],
  ['wing_tip_r', 22, 'wing_inner_r', 1, true, [4.4, 0.22, 1.45], ['wing_tip_r']],
];

/**
 * Immutable lookup of structural part specifications keyed by `ShipPartId`.
 * @type {Readonly<Record<ShipPartId, Readonly<ShipPartSpec>>>}
 */
export const SHIP_PART_SPECS = Object.freeze(
  /** @type {Record<ShipPartId, Readonly<ShipPartSpec>>} */ (
    Object.fromEntries(
      PART_ROWS.map(([id, maxHp, parent, side, detachable, fb, hb], shaderIdx) => [
        id,
        Object.freeze({
          id,
          shaderIdx,
          maxHp,
          parent,
          side,
          detachable,
          anchor: computePartAnchor(hb, fb),
          hitboxIds: Object.freeze(hb),
        }),
      ])
    )
  )
);

/**
 * Ordered list of all Arwing structural part IDs (`core` first).
 * @type {readonly ShipPartId[]}
 */
export const SHIP_PART_IDS = Object.freeze(PART_ROWS.map((r) => r[0]));

/**
 * Ordered list of detachable part IDs prioritized root-to-tip during field repair.
 * @type {readonly ShipPartId[]}
 */
export const REPAIR_PRIORITY_ORDER = Object.freeze(SHIP_PART_IDS.slice(1));

/** @type {Readonly<Partial<Record<ShipPartId, readonly ShipPartId[]>>>} */
const CASCADE_CHILDREN = Object.freeze({
  gdiff_l: Object.freeze(/** @type {const} */ (['wing_inner_l', 'wing_tip_l'])),
  gdiff_r: Object.freeze(/** @type {const} */ (['wing_inner_r', 'wing_tip_r'])),
  wing_inner_l: Object.freeze(/** @type {const} */ (['wing_tip_l'])),
  wing_inner_r: Object.freeze(/** @type {const} */ (['wing_tip_r'])),
});

/**
 * Structural damage scaling profiles keyed by impact type.
 * @type {Readonly<Record<ImpactType, Readonly<{ structMul: number, usesObstacleSeverity: boolean, usesSpeedScale: boolean, lowShieldBoost: number, coreSplash: number }>>>}
 */
export const DAMAGE_TYPE_PROFILES = Object.freeze(
  /** @type {Record<ImpactType, Readonly<{ structMul: number, usesObstacleSeverity: boolean, usesSpeedScale: boolean, lowShieldBoost: number, coreSplash: number }>>} */ (
    Object.fromEntries(
      [
        ['terrain', 1.8, true, true, 1.0, 0.35],
        ['boss_physical', 1.65, false, false, 1.0, 0.4],
        ['enemy', 1.25, false, false, 1.0, 0.25],
        ['boss_beam', 0.95, false, false, 1.15, 0.2],
        ['boss_bolt', 0.55, false, false, 1.35, 0.0],
        ['projectile', 0.35, false, false, 1.4, 0.0],
      ].map(([k, structMul, usesObstacleSeverity, usesSpeedScale, lowShieldBoost, coreSplash]) => [
        k,
        Object.freeze({ structMul, usesObstacleSeverity, usesSpeedScale, lowShieldBoost, coreSplash }),
      ])
    )
  )
);

const GDIFF_TIER_TABLE = Object.freeze(
  [
    [0.42, 0.14, 14.5, 1.0, 1.0, 1.0, 1.0, 0.22],
    [0.52, 0.23, 10.5, 1.15, 0.75, 0.92, 0.88, 0.3],
    [0.58, 0.55, 6.5, 1.35, 0.55, 0.86, 0.78, 0.38],
  ].map(
    ([
      rollDuration,
      rollCooldown,
      rollImpulse,
      boostDrainMul,
      boostRegenMul,
      cruiseSpeedMul,
      boostSpeedMul,
      lockChargeSec,
    ]) =>
      Object.freeze({
        rollDuration,
        rollCooldown,
        rollImpulse,
        boostDrainMul,
        boostRegenMul,
        cruiseSpeedMul,
        boostSpeedMul,
        lockChargeSec,
      })
  )
);

const TOTAL_MAX_HP = SHIP_PART_IDS.reduce((acc, id) => acc + SHIP_PART_SPECS[id].maxHp, 0);
const r4 = (v) => Number(v.toFixed(4));

/**
 * Maps a hitbox part identifier (`nose`, `fuselage`, or structural ID) to its canonical `ShipPartId`.
 * @param {string | null | undefined} id Hitbox or structural part ID.
 * @returns {ShipPartId} Canonical structural part ID (defaults to `'core'`).
 */
export const resolveStructuralPartId = (id) =>
  !id || id === 'nose' || id === 'fuselage'
    ? 'core'
    : SHIP_PART_SPECS[/** @type {ShipPartId} */ (id)]
      ? /** @type {ShipPartId} */ (id)
      : 'core';

/**
 * Computes structural part damage from raw shield damage and impact context.
 * @param {Object} [opts]
 * @param {number} [opts.amount=0] Raw incoming shield damage.
 * @param {string} [opts.impactType='projectile'] Impact classification key.
 * @param {string | null} [opts.obsClass=null] Obstacle class when `impactType === 'terrain'`.
 * @param {number} [opts.worldSpeed=72] Current forward speed in world units/s.
 * @param {number} [opts.shieldPct=100] Current shield percentage (0–100).
 * @returns {number} Computed structural damage in part HP units.
 */
export function computeStructuralDamage({
  amount = 0,
  impactType = 'projectile',
  obsClass = null,
  worldSpeed = BASE_WORLD_SPEED,
  shieldPct = 100,
} = {}) {
  if (amount <= 0) return 0;
  const p = DAMAGE_TYPE_PROFILES[/** @type {ImpactType} */ (impactType)] || DAMAGE_TYPE_PROFILES.projectile;
  const sev = p.usesObstacleSeverity ? getObstacleClassSpec(obsClass).partDamageSeverity : 1.0;
  const spd = p.usesSpeedScale ? clamp((worldSpeed || BASE_WORLD_SPEED) / BASE_WORLD_SPEED, 0.75, 1.3) : 1.0;
  return amount * p.structMul * sev * spd * (shieldPct < LOW_SHIELD_THRESHOLD_PCT ? p.lowShieldBoost : 1.0);
}

/**
 * Recomputes handling multipliers, drift/turbulence, G-Diffuser roll tier, and integrity percentage in place.
 * @param {ShipDamageState} damageState
 * @returns {ShipHandlingProfile} Updated `damageState.perf` reference.
 */
export function recomputeHandlingProfile(damageState) {
  const { parts, perf } = damageState;
  const lTip = +parts.wing_tip_l.detached;
  const rTip = +parts.wing_tip_r.detached;
  const lIn = +parts.wing_inner_l.detached;
  const rIn = +parts.wing_inner_r.detached;
  const lGd = +parts.gdiff_l.detached;
  const rGd = +parts.gdiff_r.detached;
  const lostTips = lTip + rTip;
  const lostIn = lIn + rIn;
  const lostGd = lGd + rGd;
  perf.driftX = r4(rTip * 2.2 + rIn * 2.8 + rGd * 1.8 - (lTip * 2.2 + lIn * 2.8 + lGd * 1.8));
  perf.bankBias = r4(-(perf.driftX / 6.8) * 0.24);
  perf.steerXMul = Math.max(0.58, r4(1 - lostTips * 0.04 - lostIn * 0.1 - lostGd * 0.08));
  perf.steerYMul = Math.max(0.52, r4(1 - lostTips * 0.05 - lostIn * 0.14 - lostGd * 0.06));
  perf.dampingMul = Math.max(0.62, r4(1 - lostIn * 0.15 - lostGd * 0.06));
  perf.turbulence = r4(lostIn * 0.012 + lostGd * 0.025);
  perf.aimJitter = r4(lostIn * 0.018 + lostGd * 0.022);
  Object.assign(perf, GDIFF_TIER_TABLE[lostGd] || GDIFF_TIER_TABLE[2]);
  perf.leftCannonOnline = !parts.gdiff_l.detached;
  perf.rightCannonOnline = !parts.gdiff_r.detached;
  perf.detachedCount = lostTips + lostIn + lostGd;
  perf.lostGdiffs = lostGd;
  let hpSum = 0;
  for (let i = 0; i < SHIP_PART_IDS.length; i++) {
    const p = parts[SHIP_PART_IDS[i]];
    hpSum += p.detached ? 0 : Math.max(0, p.hp);
  }
  perf.integrityPct = Math.round((hpSum / TOTAL_MAX_HP) * 100);
  return perf;
}

/**
 * Allocates and initializes a new Arwing structural damage state.
 * @returns {ShipDamageState}
 */
export function createShipDamageState() {
  /** @type {Record<ShipPartId, ShipPartRecord>} */
  const parts = /** @type {any} */ ({});
  for (let i = 0; i < SHIP_PART_IDS.length; i++) {
    const id = SHIP_PART_IDS[i];
    const maxHp = SHIP_PART_SPECS[id].maxHp;
    parts[id] = { id, hp: maxHp, maxHp, detached: false, lastHitTime: -99 };
  }
  /** @type {ShipDamageState} */
  const ds = {
    parts,
    perf: /** @type {ShipHandlingProfile} */ ({}),
    detachedThisHit: [],
    repairedThisCall: [],
    lastEvent: { partId: null, structDmg: 0, detachedCount: 0, impactType: null },
    commsCooldown: 0,
  };
  recomputeHandlingProfile(ds);
  return ds;
}

/**
 * Restores full structural HP and reattaches all parts on an existing `ShipDamageState` in place.
 * @param {ShipDamageState} ds
 * @returns {ShipDamageState}
 */
export function resetShipDamageState(ds) {
  for (let i = 0; i < SHIP_PART_IDS.length; i++) {
    const p = ds.parts[SHIP_PART_IDS[i]];
    p.hp = p.maxHp;
    p.detached = false;
    p.lastHitTime = -99;
  }
  ds.detachedThisHit.length = ds.repairedThisCall.length = ds.commsCooldown = 0;
  ds.lastEvent.partId = ds.lastEvent.impactType = null;
  ds.lastEvent.structDmg = ds.lastEvent.detachedCount = 0;
  recomputeHandlingProfile(ds);
  return ds;
}

function detachPart(ds, partId, simTime) {
  const part = ds.parts[partId];
  if (!part || part.detached) return false;
  part.hp = 0;
  part.detached = true;
  part.lastHitTime = simTime;
  ds.detachedThisHit.push(partId);
  return true;
}

function applyDirectPartHit(ds, partId, dmg, simTime) {
  const part = ds.parts[partId];
  if (!part || part.detached || dmg <= 0) return;
  part.lastHitTime = simTime;
  if (partId === 'core') return void (part.hp = Math.max(1, part.hp - dmg));
  part.hp = Math.max(0, part.hp - dmg);
  if (part.hp > 0 || !SHIP_PART_SPECS[partId]?.detachable || !detachPart(ds, partId, simTime)) return;
  const children = CASCADE_CHILDREN[partId];
  if (children) for (let i = 0; i < children.length; i++) detachPart(ds, children[i], simTime);
}

function applyCoreShockSplash(ds, splashDmg, hitSide, simTime) {
  if (splashDmg <= 0) return;
  if (hitSide < 0 && !ds.parts.gdiff_l.detached) return applyDirectPartHit(ds, 'gdiff_l', splashDmg, simTime);
  if (hitSide > 0 && !ds.parts.gdiff_r.detached) return applyDirectPartHit(ds, 'gdiff_r', splashDmg, simTime);
  const split = splashDmg * 0.5;
  applyDirectPartHit(ds, 'gdiff_l', split, simTime);
  applyDirectPartHit(ds, 'gdiff_r', split, simTime);
}

/**
 * Applies structural damage to a hit part (falling back up the parent chain if already detached)
 * and cascades child detachments. Returns the shared `ds.detachedThisHit` array (non-reentrant).
 * @param {ShipDamageState} ds
 * @param {Object} [ctx]
 * @param {string} [ctx.partId='core']
 * @param {number} [ctx.amount=0]
 * @param {string} [ctx.impactType='projectile']
 * @param {string | null} [ctx.obsClass=null]
 * @param {number} [ctx.worldSpeed=72]
 * @param {number} [ctx.shieldPct=100]
 * @param {number} [ctx.simTime=0]
 * @param {number} [ctx.hitSide=0]
 * @returns {ShipPartId[]} Shared `ds.detachedThisHit` list of newly detached part IDs.
 */
export function applyShipPartDamage(ds, ctx) {
  const {
    partId = 'core',
    amount = 0,
    impactType = 'projectile',
    obsClass = null,
    worldSpeed = BASE_WORLD_SPEED,
    shieldPct = 100,
    simTime = 0,
    hitSide = 0,
  } = ctx || {};
  ds.detachedThisHit.length = 0;
  const structDmg = computeStructuralDamage({ amount, impactType, obsClass, worldSpeed, shieldPct });
  let targetId = resolveStructuralPartId(partId);
  while (targetId !== 'core' && ds.parts[targetId]?.detached)
    targetId = SHIP_PART_SPECS[targetId].parent || 'core';
  const profile = DAMAGE_TYPE_PROFILES[/** @type {ImpactType} */ (impactType)] || DAMAGE_TYPE_PROFILES.projectile;
  if (structDmg > 0) {
    applyDirectPartHit(ds, targetId, structDmg, simTime);
    if (targetId === 'core' && profile.coreSplash > 0)
      applyCoreShockSplash(ds, structDmg * profile.coreSplash, hitSide, simTime);
  }
  recomputeHandlingProfile(ds);
  ds.lastEvent.partId = targetId;
  ds.lastEvent.structDmg = Number(structDmg.toFixed(2));
  ds.lastEvent.detachedCount = ds.detachedThisHit.length;
  ds.lastEvent.impactType = impactType;
  return ds.detachedThisHit;
}

/**
 * Repairs intact parts by `hpRestore` and reattaches up to `reattachCount` detached assemblies
 * in root-to-tip order. Returns the shared `ds.repairedThisCall` array (non-reentrant).
 * @param {ShipDamageState} ds
 * @param {number} [reattachCount=1] Maximum detached parts to reattach.
 * @param {number} [hpRestore=40] HP restored on all intact parts.
 * @returns {ShipPartId[]} Shared `ds.repairedThisCall` list of reattached part IDs.
 */
export function repairShipParts(ds, reattachCount = 1, hpRestore = DEFAULT_REPAIR_HP_RESTORE) {
  ds.repairedThisCall.length = 0;
  for (let i = 0; i < SHIP_PART_IDS.length; i++) {
    const p = ds.parts[SHIP_PART_IDS[i]];
    if (!p.detached) p.hp = Math.min(p.maxHp, p.hp + hpRestore);
  }
  let left = Math.max(0, reattachCount);
  for (let i = 0; i < REPAIR_PRIORITY_ORDER.length && left > 0; i++) {
    const id = REPAIR_PRIORITY_ORDER[i];
    const part = ds.parts[id];
    const parentId = SHIP_PART_SPECS[id].parent;
    if (!part.detached || (parentId && ds.parts[parentId]?.detached)) continue;
    part.detached = false;
    part.hp = Math.round(part.maxHp * REATTACH_HP_RATIO);
    ds.repairedThisCall.push(id);
    left--;
  }
  recomputeHandlingProfile(ds);
  return ds.repairedThisCall;
}
