import { clamp } from '../core/math.js';
import { ARWING_SCALE } from '../core/worldSpecs.js';
import { SHIP_HITBOX_PARTS, getObstacleClassSpec } from '../physics/geometry.js';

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

/**
 * Canonical Arwing MK-IV structural assembly tree (1:1 SSOT with `SHIP_HITBOX_PARTS`).
 * `shaderIdx` maps each assembly to `uPartHealth[0..6]` in `ArwingRig.js`.
 * Debris spawn anchors are auto-derived from `SHIP_HITBOX_PARTS` centroids (zero geometry drift).
 */
export const SHIP_PART_SPECS = Object.freeze({
  core: Object.freeze({
    id: 'core',
    shaderIdx: 0,
    maxHp: 100,
    parent: null,
    side: 0,
    detachable: false,
    anchor: computePartAnchor(['nose', 'fuselage'], [0, 0.1, 0]),
    hitboxIds: Object.freeze(['nose', 'fuselage']),
  }),
  gdiff_l: Object.freeze({
    id: 'gdiff_l',
    shaderIdx: 1,
    maxHp: 54,
    parent: 'core',
    side: -1,
    detachable: true,
    anchor: computePartAnchor(['gdiff_l'], [-1.12, 0.05, 0]),
    hitboxIds: Object.freeze(['gdiff_l']),
  }),
  gdiff_r: Object.freeze({
    id: 'gdiff_r',
    shaderIdx: 2,
    maxHp: 54,
    parent: 'core',
    side: 1,
    detachable: true,
    anchor: computePartAnchor(['gdiff_r'], [1.12, 0.05, 0]),
    hitboxIds: Object.freeze(['gdiff_r']),
  }),
  wing_inner_l: Object.freeze({
    id: 'wing_inner_l',
    shaderIdx: 3,
    maxHp: 38,
    parent: 'gdiff_l',
    side: -1,
    detachable: true,
    anchor: computePartAnchor(['wing_inner_l'], [-2.4, 0.0, 0.35]),
    hitboxIds: Object.freeze(['wing_inner_l']),
  }),
  wing_inner_r: Object.freeze({
    id: 'wing_inner_r',
    shaderIdx: 4,
    maxHp: 38,
    parent: 'gdiff_r',
    side: 1,
    detachable: true,
    anchor: computePartAnchor(['wing_inner_r'], [2.4, 0.0, 0.35]),
    hitboxIds: Object.freeze(['wing_inner_r']),
  }),
  wing_tip_l: Object.freeze({
    id: 'wing_tip_l',
    shaderIdx: 5,
    maxHp: 22,
    parent: 'wing_inner_l',
    side: -1,
    detachable: true,
    anchor: computePartAnchor(['wing_tip_l'], [-4.4, 0.22, 1.45]),
    hitboxIds: Object.freeze(['wing_tip_l']),
  }),
  wing_tip_r: Object.freeze({
    id: 'wing_tip_r',
    shaderIdx: 6,
    maxHp: 22,
    parent: 'wing_inner_r',
    side: 1,
    detachable: true,
    anchor: computePartAnchor(['wing_tip_r'], [4.4, 0.22, 1.45]),
    hitboxIds: Object.freeze(['wing_tip_r']),
  }),
});

export const SHIP_PART_IDS = Object.freeze([
  'core',
  'gdiff_l',
  'gdiff_r',
  'wing_inner_l',
  'wing_inner_r',
  'wing_tip_l',
  'wing_tip_r',
]);

export const REPAIR_PRIORITY_ORDER = Object.freeze([
  'gdiff_l',
  'gdiff_r',
  'wing_inner_l',
  'wing_inner_r',
  'wing_tip_l',
  'wing_tip_r',
]);

const CASCADE_CHILDREN = Object.freeze({
  gdiff_l: Object.freeze(['wing_inner_l', 'wing_tip_l']),
  gdiff_r: Object.freeze(['wing_inner_r', 'wing_tip_r']),
  wing_inner_l: Object.freeze(['wing_tip_l']),
  wing_inner_r: Object.freeze(['wing_tip_r']),
});

/** Structural severity profile per combat/terrain impact type. */
export const DAMAGE_TYPE_PROFILES = Object.freeze({
  terrain: Object.freeze({
    structMul: 1.8,
    usesObstacleSeverity: true,
    usesSpeedScale: true,
    lowShieldBoost: 1.0,
    coreSplash: 0.35,
  }),
  boss_physical: Object.freeze({
    structMul: 1.65,
    usesObstacleSeverity: false,
    usesSpeedScale: false,
    lowShieldBoost: 1.0,
    coreSplash: 0.4,
  }),
  enemy: Object.freeze({
    structMul: 1.25,
    usesObstacleSeverity: false,
    usesSpeedScale: false,
    lowShieldBoost: 1.0,
    coreSplash: 0.25,
  }),
  boss_beam: Object.freeze({
    structMul: 0.95,
    usesObstacleSeverity: false,
    usesSpeedScale: false,
    lowShieldBoost: 1.15,
    coreSplash: 0.2,
  }),
  boss_bolt: Object.freeze({
    structMul: 0.55,
    usesObstacleSeverity: false,
    usesSpeedScale: false,
    lowShieldBoost: 1.35,
    coreSplash: 0.0,
  }),
  projectile: Object.freeze({
    structMul: 0.35,
    usesObstacleSeverity: false,
    usesSpeedScale: false,
    lowShieldBoost: 1.4,
    coreSplash: 0.0,
  }),
});

const GDIFF_TIER_TABLE = Object.freeze([
  Object.freeze({
    rollDuration: 0.42,
    rollCooldown: 0.14,
    rollImpulse: 14.5,
    boostDrainMul: 1.0,
    boostRegenMul: 1.0,
    cruiseSpeedMul: 1.0,
    boostSpeedMul: 1.0,
    lockChargeSec: 0.22,
  }),
  Object.freeze({
    rollDuration: 0.52,
    rollCooldown: 0.23,
    rollImpulse: 10.5,
    boostDrainMul: 1.15,
    boostRegenMul: 0.75,
    cruiseSpeedMul: 0.92,
    boostSpeedMul: 0.88,
    lockChargeSec: 0.3,
  }),
  Object.freeze({
    rollDuration: 0.58,
    rollCooldown: 0.55,
    rollImpulse: 6.5,
    boostDrainMul: 1.35,
    boostRegenMul: 0.55,
    cruiseSpeedMul: 0.86,
    boostSpeedMul: 0.78,
    lockChargeSec: 0.38,
  }),
]);

const TOTAL_MAX_HP = SHIP_PART_IDS.reduce((acc, id) => acc + SHIP_PART_SPECS[id].maxHp, 0);

/** Maps any 8-OBB hitbox part id (`nose`, `fuselage`, `wing_tip_r`, ...) to its structural assembly id. */
export function resolveStructuralPartId(hitboxPartId) {
  if (!hitboxPartId || hitboxPartId === 'nose' || hitboxPartId === 'fuselage') return 'core';
  return SHIP_PART_SPECS[hitboxPartId] ? hitboxPartId : 'core';
}

/** Computes structural HP damage for a given impact type, obstacle class, speed, and shield level. */
export function computeStructuralDamage({
  amount = 0,
  impactType = 'projectile',
  obsClass = null,
  worldSpeed = 72,
  shieldPct = 100,
}) {
  if (amount <= 0) return 0;
  const profile = DAMAGE_TYPE_PROFILES[impactType] || DAMAGE_TYPE_PROFILES.projectile;
  const severity = profile.usesObstacleSeverity ? getObstacleClassSpec(obsClass).partDamageSeverity : 1.0;
  const speedMul = profile.usesSpeedScale ? clamp((worldSpeed || 72) / 72, 0.75, 1.3) : 1.0;
  const shieldMul = shieldPct < 40 ? profile.lowShieldBoost : 1.0;
  return amount * profile.structMul * severity * speedMul * shieldMul;
}

/** Recomputes zero-allocation handling, G-Diffuser, and weapon degradation profile from current part states. */
export function recomputeHandlingProfile(damageState) {
  const { parts, perf } = damageState;
  const lostTipL = parts.wing_tip_l.detached ? 1 : 0;
  const lostTipR = parts.wing_tip_r.detached ? 1 : 0;
  const lostInnerL = parts.wing_inner_l.detached ? 1 : 0;
  const lostInnerR = parts.wing_inner_r.detached ? 1 : 0;
  const lostGdiffL = parts.gdiff_l.detached ? 1 : 0;
  const lostGdiffR = parts.gdiff_r.detached ? 1 : 0;

  const leftLoss = lostTipL * 2.2 + lostInnerL * 2.8 + lostGdiffL * 1.8;
  const rightLoss = lostTipR * 2.2 + lostInnerR * 2.8 + lostGdiffR * 1.8;
  const lostTips = lostTipL + lostTipR;
  const lostInners = lostInnerL + lostInnerR;
  const lostGdiffs = lostGdiffL + lostGdiffR;
  const tier = GDIFF_TIER_TABLE[lostGdiffs] || GDIFF_TIER_TABLE[2];

  perf.driftX = Number((rightLoss - leftLoss).toFixed(4));
  perf.bankBias = Number((-(perf.driftX / 6.8) * 0.24).toFixed(4));
  perf.steerXMul = Math.max(0.58, Number((1 - lostTips * 0.04 - lostInners * 0.1 - lostGdiffs * 0.08).toFixed(4)));
  perf.steerYMul = Math.max(
    0.52,
    Number((1 - lostTips * 0.05 - lostInners * 0.14 - lostGdiffs * 0.06).toFixed(4))
  );
  perf.dampingMul = Math.max(0.62, Number((1 - lostInners * 0.15 - lostGdiffs * 0.06).toFixed(4)));
  perf.turbulence = Number((lostInners * 0.012 + lostGdiffs * 0.025).toFixed(4));
  perf.aimJitter = Number((lostInners * 0.018 + lostGdiffs * 0.022).toFixed(4));
  perf.rollDuration = tier.rollDuration;
  perf.rollCooldown = tier.rollCooldown;
  perf.rollImpulse = tier.rollImpulse;
  perf.boostDrainMul = tier.boostDrainMul;
  perf.boostRegenMul = tier.boostRegenMul;
  perf.cruiseSpeedMul = tier.cruiseSpeedMul;
  perf.boostSpeedMul = tier.boostSpeedMul;
  perf.lockChargeSec = tier.lockChargeSec;
  perf.leftCannonOnline = !parts.gdiff_l.detached;
  perf.rightCannonOnline = !parts.gdiff_r.detached;
  perf.detachedCount = lostTips + lostInners + lostGdiffs;
  perf.lostGdiffs = lostGdiffs;

  let hpSum = 0;
  for (let i = 0; i < SHIP_PART_IDS.length; i++) {
    const p = parts[SHIP_PART_IDS[i]];
    hpSum += p.detached ? 0 : Math.max(0, p.hp);
  }
  perf.integrityPct = Math.round((hpSum / TOTAL_MAX_HP) * 100);
  return perf;
}

/** Allocates mutable per-part health state and derived handling profile once per game state. */
export function createShipDamageState() {
  const parts = {};
  for (let i = 0; i < SHIP_PART_IDS.length; i++) {
    const id = SHIP_PART_IDS[i];
    const spec = SHIP_PART_SPECS[id];
    parts[id] = {
      id,
      hp: spec.maxHp,
      maxHp: spec.maxHp,
      detached: false,
      lastHitTime: -99,
    };
  }
  const damageState = {
    parts,
    perf: {
      driftX: 0,
      bankBias: 0,
      steerXMul: 1,
      steerYMul: 1,
      dampingMul: 1,
      turbulence: 0,
      aimJitter: 0,
      rollDuration: 0.42,
      rollCooldown: 0.14,
      rollImpulse: 14.5,
      boostDrainMul: 1,
      boostRegenMul: 1,
      cruiseSpeedMul: 1,
      boostSpeedMul: 1,
      lockChargeSec: 0.22,
      leftCannonOnline: true,
      rightCannonOnline: true,
      detachedCount: 0,
      lostGdiffs: 0,
      integrityPct: 100,
    },
    detachedThisHit: [],
    repairedThisCall: [],
    lastEvent: {
      partId: null,
      structDmg: 0,
      detachedCount: 0,
      impactType: null,
    },
    commsCooldown: 0,
  };
  return damageState;
}

/** Restores all 7 structural assemblies and resets the handling profile to pristine defaults. */
export function resetShipDamageState(damageState) {
  for (let i = 0; i < SHIP_PART_IDS.length; i++) {
    const id = SHIP_PART_IDS[i];
    const p = damageState.parts[id];
    p.hp = p.maxHp;
    p.detached = false;
    p.lastHitTime = -99;
  }
  damageState.detachedThisHit.length = 0;
  damageState.repairedThisCall.length = 0;
  damageState.lastEvent.partId = null;
  damageState.lastEvent.structDmg = 0;
  damageState.lastEvent.detachedCount = 0;
  damageState.lastEvent.impactType = null;
  damageState.commsCooldown = 0;
  recomputeHandlingProfile(damageState);
  return damageState;
}

function detachWithCascade(damageState, partId, simTime) {
  const part = damageState.parts[partId];
  const spec = SHIP_PART_SPECS[partId];
  if (!part || !spec?.detachable || part.detached) return;
  part.hp = 0;
  part.detached = true;
  part.lastHitTime = simTime;
  damageState.detachedThisHit.push(partId);

  const children = CASCADE_CHILDREN[partId];
  if (!children) return;
  for (let i = 0; i < children.length; i++) {
    const child = damageState.parts[children[i]];
    if (child && !child.detached) {
      child.hp = 0;
      child.detached = true;
      child.lastHitTime = simTime;
      damageState.detachedThisHit.push(children[i]);
    }
  }
}

function resolveAttachedTarget(damageState, partId) {
  let curr = resolveStructuralPartId(partId);
  while (curr !== 'core' && damageState.parts[curr]?.detached) {
    curr = SHIP_PART_SPECS[curr].parent || 'core';
  }
  return curr;
}

function applyDirectPartHit(damageState, partId, dmg, simTime) {
  const part = damageState.parts[partId];
  if (!part || part.detached || dmg <= 0) return;
  part.lastHitTime = simTime;
  if (partId === 'core') {
    part.hp = Math.max(1, part.hp - dmg);
    return;
  }
  part.hp = Math.max(0, part.hp - dmg);
  if (part.hp <= 0) detachWithCascade(damageState, partId, simTime);
}

function applyCoreShockSplash(damageState, splashDmg, hitSide, simTime) {
  if (splashDmg <= 0) return;
  if (hitSide < 0 && !damageState.parts.gdiff_l.detached) {
    applyDirectPartHit(damageState, 'gdiff_l', splashDmg, simTime);
    return;
  }
  if (hitSide > 0 && !damageState.parts.gdiff_r.detached) {
    applyDirectPartHit(damageState, 'gdiff_r', splashDmg, simTime);
    return;
  }
  applyDirectPartHit(damageState, 'gdiff_l', splashDmg, simTime);
  applyDirectPartHit(damageState, 'gdiff_r', splashDmg, simTime);
}

/**
 * Applies typed structural damage to the struck Arwing part (handling cascade detachment and core shock splash).
 * Returns the reused `damageState.detachedThisHit` array of newly detached part ids.
 */
export function applyShipPartDamage(damageState, ctx) {
  const {
    partId = 'core',
    amount = 0,
    impactType = 'projectile',
    obsClass = null,
    worldSpeed = 72,
    shieldPct = 100,
    simTime = 0,
    hitSide = 0,
  } = ctx || {};
  damageState.detachedThisHit.length = 0;
  const structDmg = computeStructuralDamage({ amount, impactType, obsClass, worldSpeed, shieldPct });
  const targetId = resolveAttachedTarget(damageState, partId);
  const profile = DAMAGE_TYPE_PROFILES[impactType] || DAMAGE_TYPE_PROFILES.projectile;

  if (structDmg > 0) {
    applyDirectPartHit(damageState, targetId, structDmg, simTime);
    if (targetId === 'core' && profile.coreSplash > 0) {
      applyCoreShockSplash(damageState, structDmg * profile.coreSplash, hitSide, simTime);
    }
  }

  recomputeHandlingProfile(damageState);
  damageState.lastEvent.partId = targetId;
  damageState.lastEvent.structDmg = Number(structDmg.toFixed(2));
  damageState.lastEvent.detachedCount = damageState.detachedThisHit.length;
  damageState.lastEvent.impactType = impactType;
  return damageState.detachedThisHit;
}

/**
 * Repairs damaged attached parts and re-attaches up to `reattachCount` detached assemblies
 * in strict inside-out structural order (`gdiff` -> `wing_inner` -> `wing_tip`).
 * Returns the reused `damageState.repairedThisCall` array of re-attached part ids.
 */
export function repairShipParts(damageState, reattachCount = 1, hpRestore = 40) {
  damageState.repairedThisCall.length = 0;
  for (let i = 0; i < SHIP_PART_IDS.length; i++) {
    const p = damageState.parts[SHIP_PART_IDS[i]];
    if (!p.detached) p.hp = Math.min(p.maxHp, p.hp + hpRestore);
  }

  let left = Math.max(0, reattachCount);
  for (let i = 0; i < REPAIR_PRIORITY_ORDER.length && left > 0; i++) {
    const id = REPAIR_PRIORITY_ORDER[i];
    const part = damageState.parts[id];
    const parentId = SHIP_PART_SPECS[id].parent;
    if (!part.detached) continue;
    if (parentId && damageState.parts[parentId]?.detached) continue;
    part.detached = false;
    part.hp = Math.round(part.maxHp * 0.75);
    damageState.repairedThisCall.push(id);
    left--;
  }

  recomputeHandlingProfile(damageState);
  return damageState.repairedThisCall;
}
