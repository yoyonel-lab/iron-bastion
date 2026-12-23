// @ts-check
/**
 * Render-only cubic ease-out spawn ingress offsets (zero-GC out-parameter writer) for enemies, rings, and bosses.
 * Never alters authoritative simulation positions or hitboxes.
 *
 * @module graphics/spawnIngress
 */

import { clamp } from '../core/math.js';
import { BOA_REVEAL_OFFSET } from '../core/bossApproach.js';

/**
 * @typedef {Object} IngressProfile
 * @property {number} dur - Blend duration in seconds (`s`).
 * @property {number} horizonZ - Starting horizon Z coordinate in meters (`m`).
 * @property {number} offsetY - Vertical ingress offset in meters (`m`).
 * @property {number} offsetXSide - Lateral ingress offset magnitude in meters (`m`).
 * @property {number} pitchIn - Initial pitch offset in radians (`rad`).
 * @property {number} startScale - Initial uniform scale factor at `age = 0`.
 */

/**
 * @typedef {Object} IngressOffsetOut
 * @property {boolean} active - Whether an ingress blend is active this frame.
 * @property {number} dx - World X offset in meters (`m`).
 * @property {number} dy - World Y offset in meters (`m`).
 * @property {number} dz - World Z offset in meters (`m`).
 * @property {number} pitch - Pitch offset in radians (`rad`).
 * @property {number} scaleMul - Scale multiplier `[startScale..1]`.
 */

const mkProfile = (dur, horizonZ, offsetY, offsetXSide, pitchIn, startScale) =>
  Object.freeze({ dur, horizonZ, offsetY, offsetXSide, pitchIn, startScale });

const P_XFOIL = mkProfile(0.58, -308, 14, 0, -0.22, 0.62);
const P_FRIGATE = mkProfile(0.72, -312, 6, 0, -0.08, 0.78);
const P_SKIMMER = mkProfile(0.55, -308, 0, 0, 0, 0.72);

/** Frozen enemy visual ingress profiles keyed by enemy kind. @type {Readonly<Record<string, IngressProfile>>} */
export const ENEMY_INGRESS_PROFILES = Object.freeze({
  xfoil: P_XFOIL,
  interceptor: P_XFOIL,
  wasp: mkProfile(0.6, -306, 20, 0, 0.32, 0.65),
  frigate: P_FRIGATE,
  gunship: P_FRIGATE,
  skimmer: P_SKIMMER,
  crawler: P_SKIMMER,
  piranha: mkProfile(0.62, -306, -2.4, 0, -0.26, 0.75),
  cayman: mkProfile(0.65, -308, 15, 14, 0.18, 0.7),
});

/** Visual ingress parameters for golden rings. */
export const RING_INGRESS_PROFILE = Object.freeze({ dur: 0.58, horizonZ: -310, startScale: 0.55 });

/** Visual reveal ingress offsets keyed by boss identifier. */
export const BOSS_INGRESS_PROFILES = Object.freeze({
  boa: Object.freeze({ offsetY: BOA_REVEAL_OFFSET.y, offsetZ: BOA_REVEAL_OFFSET.z }),
});

function writeOut(out, active, dx, dy, dz, pitch, scaleMul) {
  out.active = active;
  out.dx = dx;
  out.dy = dy;
  out.dz = dz;
  out.pitch = pitch;
  out.scaleMul = scaleMul;
  return out;
}

const clearIngress = (out) => writeOut(out, false, 0, 0, 0, 0, 1);

function cubicRem(u) {
  const rem = 1 - clamp(u, 0, 1);
  return rem * rem * rem;
}

/**
 * Computes visual-only ingress transform offsets for an enemy slot into `out` (zero allocations).
 *
 * @param {{ spawnIngress?: boolean, hitFlash?: number, dying?: boolean, fleeing?: boolean, kind?: string, baseX?: number } | null} e - Enemy slot state.
 * @param {number} renderAge - Interpolated enemy age in seconds (`s`).
 * @param {number} currZ - Current enemy world Z in meters (`m`).
 * @param {IngressOffsetOut} out - Pre-allocated output struct.
 * @returns {IngressOffsetOut} Populated `out` reference.
 */
export function computeEnemyIngress(e, renderAge, currZ, out) {
  if (!e || !e.spawnIngress || e.hitFlash > 0 || e.dying || e.fleeing) return clearIngress(out);
  const p = ENEMY_INGRESS_PROFILES[e.kind] || ENEMY_INGRESS_PROFILES.xfoil;
  if (renderAge >= p.dur) return clearIngress(out);
  const easeRem = cubicRem(renderAge / p.dur);
  const side = (e.baseX || 0) < 0 ? -1 : 1;
  return writeOut(
    out,
    true,
    p.offsetXSide ? side * p.offsetXSide * easeRem : 0,
    p.offsetY * easeRem,
    Math.min(0, p.horizonZ - currZ) * easeRem,
    p.pitchIn * easeRem,
    p.startScale + (1 - p.startScale) * (1 - easeRem)
  );
}

/**
 * Computes visual-only ingress transform offsets for a golden ring slot into `out` (zero allocations).
 *
 * @param {{ spawnIngress?: boolean } | null} r - Ring slot state.
 * @param {number} renderAge - Interpolated ring age in seconds (`s`).
 * @param {number} currZ - Current ring world Z in meters (`m`).
 * @param {IngressOffsetOut} out - Pre-allocated output struct.
 * @returns {IngressOffsetOut} Populated `out` reference.
 */
export function computeRingIngress(r, renderAge, currZ, out) {
  if (!r || !r.spawnIngress || renderAge >= RING_INGRESS_PROFILE.dur) return clearIngress(out);
  const easeRem = cubicRem(renderAge / RING_INGRESS_PROFILE.dur);
  const s0 = RING_INGRESS_PROFILE.startScale;
  return writeOut(
    out,
    true,
    0,
    0,
    Math.min(0, RING_INGRESS_PROFILE.horizonZ - currZ) * easeRem,
    0,
    s0 + (1 - s0) * (1 - easeRem)
  );
}

/**
 * Computes visual-only reveal ingress offsets for a boss entity into `out` (zero allocations).
 *
 * @param {string | null | undefined} bossKey - Boss identifier (e.g. `'boa'`).
 * @param {number | undefined} revealT - Normalized reveal progress `[0..1]`.
 * @param {IngressOffsetOut} out - Pre-allocated output struct.
 * @returns {IngressOffsetOut} Populated `out` reference.
 */
export function computeBossIngress(bossKey, revealT, out) {
  const p = bossKey ? BOSS_INGRESS_PROFILES[bossKey] : null;
  if (!p || revealT === undefined || revealT >= 1) return clearIngress(out);
  const easeRem = cubicRem(revealT);
  return writeOut(out, true, 0, p.offsetY * easeRem, p.offsetZ * easeRem, 0, 1);
}
