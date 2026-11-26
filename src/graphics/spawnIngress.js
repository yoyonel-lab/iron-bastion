import { clamp } from '../core/math.js';
import { BOA_REVEAL_OFFSET } from '../core/bossApproach.js';

/**
 * Single Source of Truth (SSOT) visual emergence profiles for corridor enemies and G-Rings.
 *
 * Keeps 60Hz gameplay simulation bit-for-bit invariant while projecting newly spawned
 * entities from beyond the IGN horizon dissolve cutoff (z <= -306m, dist > 319m > fog.far)
 * into their exact physical pose before reactive player fire can intercept them.
 */
export const ENEMY_INGRESS_PROFILES = Object.freeze({
  xfoil: Object.freeze({
    dur: 0.58,
    horizonZ: -308,
    offsetY: 14,
    offsetXSide: 0,
    pitchIn: -0.22,
    startScale: 0.62,
  }),
  interceptor: Object.freeze({
    dur: 0.58,
    horizonZ: -308,
    offsetY: 14,
    offsetXSide: 0,
    pitchIn: -0.22,
    startScale: 0.62,
  }),
  wasp: Object.freeze({ dur: 0.6, horizonZ: -306, offsetY: 20, offsetXSide: 0, pitchIn: 0.32, startScale: 0.65 }),
  frigate: Object.freeze({
    dur: 0.72,
    horizonZ: -312,
    offsetY: 6,
    offsetXSide: 0,
    pitchIn: -0.08,
    startScale: 0.78,
  }),
  gunship: Object.freeze({
    dur: 0.72,
    horizonZ: -312,
    offsetY: 6,
    offsetXSide: 0,
    pitchIn: -0.08,
    startScale: 0.78,
  }),
  skimmer: Object.freeze({ dur: 0.55, horizonZ: -308, offsetY: 0, offsetXSide: 0, pitchIn: 0, startScale: 0.72 }),
  crawler: Object.freeze({ dur: 0.55, horizonZ: -308, offsetY: 0, offsetXSide: 0, pitchIn: 0, startScale: 0.72 }),
  piranha: Object.freeze({
    dur: 0.62,
    horizonZ: -306,
    offsetY: -2.4,
    offsetXSide: 0,
    pitchIn: -0.26,
    startScale: 0.75,
  }),
  cayman: Object.freeze({
    dur: 0.65,
    horizonZ: -308,
    offsetY: 15,
    offsetXSide: 14,
    pitchIn: 0.18,
    startScale: 0.7,
  }),
});

export const RING_INGRESS_PROFILE = Object.freeze({
  dur: 0.58,
  horizonZ: -310,
  startScale: 0.55,
});

/**
 * Boss reveal emergence curves consumed during `GAME_STATE.BOSS_REVEAL` (`bossRevealT: 0 -> 1`).
 * - `boa`: bursts through the Guiana waterfall (`z = -148m`) from beneath the lagoon (`y = -24m`)
 * S1 Iron Bastion and S2 Canyon Goliath wait anchored in world space while the Arwing flies in
 * continuously (`src/core/bossApproach.js`), so they intentionally have no artificial slide ingress.
 */
export const BOSS_INGRESS_PROFILES = Object.freeze({
  boa: Object.freeze({ offsetY: BOA_REVEAL_OFFSET.y, offsetZ: BOA_REVEAL_OFFSET.z }),
});

function clearIngress(out) {
  out.active = false;
  out.dx = 0;
  out.dy = 0;
  out.dz = 0;
  out.pitch = 0;
  out.scaleMul = 1;
  return out;
}

/**
 * Evaluates zero-allocation visual ingress offsets for a corridor enemy slot.
 * Immediately snaps to exact physical pose when hit, dying, fleeing, or past `profile.dur`.
 */
export function computeEnemyIngress(e, renderAge, currZ, out) {
  if (!e || !e.spawnIngress || e.hitFlash > 0 || e.dying || e.fleeing) {
    return clearIngress(out);
  }
  const p = ENEMY_INGRESS_PROFILES[e.kind] || ENEMY_INGRESS_PROFILES.xfoil;
  if (renderAge >= p.dur) return clearIngress(out);

  const u = clamp(renderAge / p.dur, 0, 1);
  const rem = 1 - u;
  const easeRem = rem * rem * rem;
  const dzFull = Math.min(0, p.horizonZ - currZ);
  const side = (e.baseX || 0) < 0 ? -1 : 1;

  out.active = true;
  out.dx = p.offsetXSide ? side * p.offsetXSide * easeRem : 0;
  out.dy = p.offsetY * easeRem;
  out.dz = dzFull * easeRem;
  out.pitch = p.pitchIn * easeRem;
  out.scaleMul = p.startScale + (1 - p.startScale) * (1 - easeRem);
  return out;
}

/**
 * Evaluates zero-allocation visual ingress offsets for a G-Ring bonus slot.
 */
export function computeRingIngress(r, renderAge, currZ, out) {
  if (!r || !r.spawnIngress || renderAge >= RING_INGRESS_PROFILE.dur) {
    return clearIngress(out);
  }
  const u = clamp(renderAge / RING_INGRESS_PROFILE.dur, 0, 1);
  const rem = 1 - u;
  const easeRem = rem * rem * rem;
  const dzFull = Math.min(0, RING_INGRESS_PROFILE.horizonZ - currZ);

  out.active = true;
  out.dx = 0;
  out.dy = 0;
  out.dz = dzFull * easeRem;
  out.pitch = 0;
  out.scaleMul = RING_INGRESS_PROFILE.startScale + (1 - RING_INGRESS_PROFILE.startScale) * (1 - easeRem);
  return out;
}

/**
 * Evaluates zero-allocation positional offsets for a Phase 2 boss during `BOSS_REVEAL`.
 */
export function computeBossIngress(bossKey, revealT, out) {
  const p = bossKey ? BOSS_INGRESS_PROFILES[bossKey] : null;
  if (!p || revealT === undefined || revealT >= 1) {
    return clearIngress(out);
  }
  const u = clamp(revealT, 0, 1);
  const rem = 1 - u;
  const easeRem = rem * rem * rem;

  out.active = true;
  out.dx = 0;
  out.dy = p.offsetY * easeRem;
  out.dz = p.offsetZ * easeRem;
  out.pitch = 0;
  out.scaleMul = 1;
  return out;
}
