// @ts-check
import { clamp } from '../core/math.js';
import { BOA_REVEAL_OFFSET } from '../core/bossApproach.js';

const mkProfile = (dur, horizonZ, offsetY, offsetXSide, pitchIn, startScale) =>
  Object.freeze({ dur, horizonZ, offsetY, offsetXSide, pitchIn, startScale });

const P_XFOIL = mkProfile(0.58, -308, 14, 0, -0.22, 0.62);
const P_FRIGATE = mkProfile(0.72, -312, 6, 0, -0.08, 0.78);
const P_SKIMMER = mkProfile(0.55, -308, 0, 0, 0, 0.72);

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

export const RING_INGRESS_PROFILE = Object.freeze({ dur: 0.58, horizonZ: -310, startScale: 0.55 });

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

export function computeBossIngress(bossKey, revealT, out) {
  const p = bossKey ? BOSS_INGRESS_PROFILES[bossKey] : null;
  if (!p || revealT === undefined || revealT >= 1) return clearIngress(out);
  const easeRem = cubicRem(revealT);
  return writeOut(out, true, 0, p.offsetY * easeRem, p.offsetZ * easeRem, 0, 1);
}
