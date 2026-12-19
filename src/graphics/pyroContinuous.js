// @ts-check
import { clamp } from '../core/math.js';

export const PYRO_MAX_SPARKS = 192;
export const PYRO_MAX_TRAIL_PUFFS = 160;
export const PYRO_MAX_FLAMES = 64;

function rnd(sys) {
  const s = (sys.cosmeticSeed + 0x6d2b79f5) | 0;
  sys.cosmeticSeed = s;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const mkPool = (n, keys, defaults) =>
  Array.from({ length: n }, () => Object.assign(Object.fromEntries(keys.split(' ').map((k) => [k, 0])), defaults));

export function createPyroContinuousState({
  maxSparks = PYRO_MAX_SPARKS,
  maxTrailPuffs = PYRO_MAX_TRAIL_PUFFS,
  maxFlames = PYRO_MAX_FLAMES,
} = {}) {
  return {
    cosmeticSeed: 0x1a2b3c4d,
    simClock: 0,
    maxSparks,
    maxTrailPuffs,
    maxFlames,
    sparkCursor: 0,
    trailCursor: 0,
    activeSparkCount: 0,
    activeTrailCount: 0,
    flameCount: 0,
    sparks: mkPool(maxSparks, 'x y z vx vy vz age tempType', {
      active: false,
      life: 0.5,
      length: 0.6,
      width: 0.14,
    }),
    trails: mkPool(maxTrailPuffs, 'x y z vx vy vz age rot seed', {
      active: false,
      life: 1,
      size: 1,
      growRate: 1.5,
      rotSpeed: 0.4,
      heat: 0.25,
      alphaMul: 0.62,
      erosionScale: 0.9,
      scrollMul: 0.24,
    }),
    flames: mkPool(maxFlames, 'x y z phase tiltX tiltZ', {
      width: 1,
      height: 2.5,
      intensity: 1,
      heatTint: 1,
      alphaMul: 0.92,
    }),
  };
}

export function resetPyroContinuousState(sys) {
  if (!sys) return;
  sys.cosmeticSeed = 0x1a2b3c4d;
  sys.simClock =
    sys.sparkCursor =
    sys.trailCursor =
    sys.activeSparkCount =
    sys.activeTrailCount =
    sys.flameCount =
      0;
  for (let i = 0; i < sys.maxSparks; i++) sys.sparks[i].active = false;
  for (let i = 0; i < sys.maxTrailPuffs; i++) sys.trails[i].active = false;
}

export function emitSparkBurst(sys, pos, count, opts = {}, budget = null) {
  if (!sys || !pos || count <= 0) return;
  const cap = Math.min(sys.maxSparks, budget?.maxSparks ?? sys.maxSparks);
  const n = Math.max(1, Math.round(count * (budget?.sparkBurstMul ?? 1.0)));
  const {
    speed = 22,
    spread = 1,
    upward = 6.5,
    life = 0.55,
    length = 0.72,
    width = 0.12,
    jitter = 0.4,
    inheritVel,
  } = opts;
  const tempType = opts.hot === false ? 1.0 : 0.0;
  for (let i = 0; i < n; i++) {
    const idx = sys.sparkCursor % cap;
    sys.sparkCursor = (idx + 1) % cap;
    const s = sys.sparks[idx];
    const th = rnd(sys) * Math.PI * 2;
    const u = rnd(sys) * 2 - 1;
    const sp = Math.sqrt(Math.max(0, 1 - u * u));
    const mag = speed * (0.45 + rnd(sys) * 0.85);
    s.active = true;
    s.x = pos.x + (rnd(sys) - 0.5) * jitter;
    s.y = pos.y + (rnd(sys) - 0.5) * jitter;
    s.z = pos.z + (rnd(sys) - 0.5) * jitter;
    s.vx = Math.cos(th) * sp * mag * spread + (inheritVel?.x || 0) * 0.4;
    s.vy = u * mag * spread + upward * (0.5 + rnd(sys) * 0.8) + (inheritVel?.y || 0) * 0.4;
    s.vz = Math.sin(th) * sp * mag * spread + (inheritVel?.z || 0) * 0.4;
    s.age = 0;
    s.life = life * (0.65 + rnd(sys) * 0.7);
    s.length = length * (0.7 + rnd(sys) * 0.65);
    s.width = width * (0.8 + rnd(sys) * 0.45);
    s.tempType = tempType;
  }
}

export function emitSmokeTrailPuff(sys, pos, opts = {}, budget = null) {
  if (!sys || !pos) return;
  const cap = Math.min(sys.maxTrailPuffs, budget?.maxTrailPuffs ?? sys.maxTrailPuffs);
  const idx = sys.trailCursor % cap;
  sys.trailCursor = (idx + 1) % cap;
  const p = sys.trails[idx];
  const jitter = opts.jitter ?? 0.35;
  const spread = opts.spread ?? 1.8;
  p.active = true;
  p.x = pos.x + (rnd(sys) - 0.5) * jitter;
  p.y = pos.y + (rnd(sys) - 0.5) * jitter * 0.6;
  p.z = pos.z + (rnd(sys) - 0.5) * jitter;
  p.vx = (opts.vx ?? 0) + (rnd(sys) - 0.5) * spread;
  p.vy = (opts.vy ?? 3.8) + rnd(sys) * 1.8;
  p.vz = (opts.vz ?? 0) + (rnd(sys) - 0.5) * spread;
  p.age = 0;
  p.life = (opts.life ?? 1.15) * (0.8 + rnd(sys) * 0.4);
  p.size = (opts.size ?? 1.0) * (0.85 + rnd(sys) * 0.3);
  p.growRate = opts.growRate ?? 1.75;
  p.rot = rnd(sys) * Math.PI * 2;
  p.rotSpeed = (rnd(sys) - 0.5) * 1.4;
  p.heat = opts.heat ?? 0.16;
  p.alphaMul = opts.alphaMul ?? 0.68;
  p.erosionScale = opts.erosionScale ?? 0.94;
  p.scrollMul = opts.scrollMul ?? 0.24;
  p.seed = rnd(sys);
}

export function pushContinuousFlame(sys, pos, opts = {}, budget = null) {
  if (!sys || !pos || sys.flameCount >= Math.min(sys.maxFlames, budget?.maxFlames ?? sys.maxFlames)) return;
  const fl = sys.flames[sys.flameCount++];
  fl.x = pos.x;
  fl.y = pos.y;
  fl.z = pos.z;
  fl.width = opts.width ?? 1.3;
  fl.height = opts.height ?? 3.4;
  fl.phase = opts.phase ?? sys.simClock;
  fl.intensity = opts.intensity ?? 1.05;
  fl.tiltX = opts.tiltX ?? 0;
  fl.tiltZ = opts.tiltZ ?? 0;
  fl.heatTint = opts.heatTint ?? 1.0;
  fl.alphaMul = opts.alphaMul ?? 0.92;
}

export function stepPyroContinuousState(sys, dt, worldSpeed = 30, waterY = 0) {
  if (!sys || dt <= 0) return;
  const d = Math.min(0.05, dt);
  sys.simClock += d;
  const sD = Math.exp(-2.3 * d);
  const tD = Math.exp(-1.5 * d);
  const sz = worldSpeed * 0.16 * d;
  let aS = 0;
  for (let i = 0; i < sys.maxSparks; i++) {
    const s = sys.sparks[i];
    if (!s.active) continue;
    if ((s.age += d) >= s.life || s.y <= waterY - 0.15) {
      s.active = false;
      continue;
    }
    s.vx *= sD;
    s.vy = (s.vy - 26.0 * d) * sD;
    s.vz *= sD;
    s.x += s.vx * d;
    s.y += s.vy * d;
    s.z += s.vz * d + sz;
    aS++;
  }
  sys.activeSparkCount = aS;
  let aT = 0;
  for (let i = 0; i < sys.maxTrailPuffs; i++) {
    const p = sys.trails[i];
    if (!p.active) continue;
    if ((p.age += d) >= p.life) {
      p.active = false;
      continue;
    }
    p.vx *= tD;
    p.vy = p.vy * tD + 1.8 * d;
    p.vz *= tD;
    p.x += p.vx * d;
    p.y += p.vy * d;
    p.z += p.vz * d + worldSpeed * p.scrollMul * d;
    p.rot += p.rotSpeed * d;
    aT++;
  }
  sys.activeTrailCount = aT;
}

export function appendTrailPuffsToSort(sys, camPos, sortScratch, startIdx, maxPuffs, puffSizeMul = 1.0) {
  if (!sys || sys.activeTrailCount <= 0) return startIdx;
  let count = startIdx;
  for (let i = 0; i < sys.maxTrailPuffs && count < maxPuffs; i++) {
    const p = sys.trails[i];
    if (!p.active) continue;
    const u = clamp(p.age / Math.max(0.05, p.life), 0, 0.999);
    const dst = sortScratch[count++];
    dst.x = p.x;
    dst.y = p.y;
    dst.z = p.z;
    dst.size = p.size * (1.0 + u * p.growRate) * puffSizeMul;
    dst.age = u;
    dst.rot = p.rot;
    dst.heat = p.heat;
    dst.alphaMul = p.alphaMul;
    dst.erosionScale = p.erosionScale;
    dst.seed = p.seed;
    dst.modeFlag = 0.0;
    dst.distSq = (p.x - camPos.x) ** 2 + (p.y - camPos.y) ** 2 + (p.z - camPos.z) ** 2;
  }
  return count;
}
