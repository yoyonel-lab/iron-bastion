import { clamp } from '../core/math.js';

export const PYRO_MAX_SPARKS = 192;
export const PYRO_MAX_TRAIL_PUFFS = 160;
export const PYRO_MAX_FLAMES = 64;

function nextCosmeticRand(sys) {
  let s = (sys.cosmeticSeed + 0x6d2b79f5) | 0;
  sys.cosmeticSeed = s;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function makeSparkSlot() {
  return {
    active: false,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    age: 0,
    life: 0.5,
    length: 0.6,
    width: 0.14,
    tempType: 0,
  };
}

function makeTrailPuffSlot() {
  return {
    active: false,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    age: 0,
    life: 1.0,
    size: 1.0,
    growRate: 1.5,
    rot: 0,
    rotSpeed: 0.4,
    heat: 0.25,
    alphaMul: 0.62,
    erosionScale: 0.9,
    scrollMul: 0.24,
    seed: 0,
  };
}

function makeFlameSlot() {
  return {
    x: 0,
    y: 0,
    z: 0,
    width: 1.0,
    height: 2.5,
    phase: 0,
    intensity: 1.0,
    tiltX: 0,
    tiltZ: 0,
    heatTint: 1.0,
    alphaMul: 0.92,
  };
}

/**
 * Zero-GC continuous pyrotechnics state (Lot Pyro-2):
 * - Ring-buffered velocity-stretched sparks (hot embers + cold steel ricochets)
 * - Ring-buffered continuous PBR smoke trails (Oil Rigs, agony enemies, debris, damaged wings, destroyed boss gens)
 * - Per-frame procedural multi-tongue flames (torches, fires, broken seams)
 * Uses a strictly cosmetic PRNG so deterministic `.ibr2` replay `vfxRngState` stays 100% bit-for-bit untouched.
 */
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
    sparks: Array.from({ length: maxSparks }, makeSparkSlot),
    trails: Array.from({ length: maxTrailPuffs }, makeTrailPuffSlot),
    flames: Array.from({ length: maxFlames }, makeFlameSlot),
  };
}

/** Clears all active Lot Pyro-2 particles and resets cosmetic seed cleanly (mission restart / replay seek). */
export function resetPyroContinuousState(sys) {
  if (!sys) return;
  sys.cosmeticSeed = 0x1a2b3c4d;
  sys.simClock = 0;
  sys.sparkCursor = 0;
  sys.trailCursor = 0;
  sys.activeSparkCount = 0;
  sys.activeTrailCount = 0;
  sys.flameCount = 0;
  for (let i = 0; i < sys.maxSparks; i++) sys.sparks[i].active = false;
  for (let i = 0; i < sys.maxTrailPuffs; i++) sys.trails[i].active = false;
}

function writeSparkVelocity(s, sys, speed, spread, upward, inheritVel) {
  const theta = nextCosmeticRand(sys) * Math.PI * 2;
  const u = nextCosmeticRand(sys) * 2 - 1;
  const sinPhi = Math.sqrt(Math.max(0, 1 - u * u));
  const mag = speed * (0.45 + nextCosmeticRand(sys) * 0.85);
  s.vx = Math.cos(theta) * sinPhi * mag * spread + (inheritVel?.x || 0) * 0.4;
  s.vy = u * mag * spread + upward * (0.5 + nextCosmeticRand(sys) * 0.8) + (inheritVel?.y || 0) * 0.4;
  s.vz = Math.sin(theta) * sinPhi * mag * spread + (inheritVel?.z || 0) * 0.4;
}

/** Emits a zero-GC burst of velocity-stretched sparks (hot embers or cold steel ricochets). */
export function emitSparkBurst(sys, pos, count, opts = {}, budget = null) {
  if (!sys || !pos || count <= 0) return;
  const cap = Math.min(sys.maxSparks, budget?.maxSparks ?? sys.maxSparks);
  const scaledCount = Math.max(1, Math.round(count * (budget?.sparkBurstMul ?? 1.0)));
  const speed = opts.speed ?? 22;
  const spread = opts.spread ?? 1.0;
  const upward = opts.upward ?? 6.5;
  const baseLife = opts.life ?? 0.55;
  const baseLen = opts.length ?? 0.72;
  const baseWid = opts.width ?? 0.12;
  const tempType = opts.hot === false ? 1.0 : 0.0;

  for (let i = 0; i < scaledCount; i++) {
    const idx = sys.sparkCursor % cap;
    sys.sparkCursor = (idx + 1) % cap;
    const s = sys.sparks[idx];
    s.active = true;
    s.x = pos.x + (nextCosmeticRand(sys) - 0.5) * (opts.jitter ?? 0.4);
    s.y = pos.y + (nextCosmeticRand(sys) - 0.5) * (opts.jitter ?? 0.4);
    s.z = pos.z + (nextCosmeticRand(sys) - 0.5) * (opts.jitter ?? 0.4);
    writeSparkVelocity(s, sys, speed, spread, upward, opts.inheritVel);
    s.age = 0;
    s.life = baseLife * (0.65 + nextCosmeticRand(sys) * 0.7);
    s.length = baseLen * (0.7 + nextCosmeticRand(sys) * 0.65);
    s.width = baseWid * (0.8 + nextCosmeticRand(sys) * 0.45);
    s.tempType = tempType;
  }
}

/** Emits one zero-GC continuous PBR smoke/ember puff into the ring buffer. */
export function emitSmokeTrailPuff(sys, pos, opts = {}, budget = null) {
  if (!sys || !pos) return;
  const cap = Math.min(sys.maxTrailPuffs, budget?.maxTrailPuffs ?? sys.maxTrailPuffs);
  const idx = sys.trailCursor % cap;
  sys.trailCursor = (idx + 1) % cap;
  const p = sys.trails[idx];
  const jitter = opts.jitter ?? 0.35;
  p.active = true;
  p.x = pos.x + (nextCosmeticRand(sys) - 0.5) * jitter;
  p.y = pos.y + (nextCosmeticRand(sys) - 0.5) * jitter * 0.6;
  p.z = pos.z + (nextCosmeticRand(sys) - 0.5) * jitter;
  p.vx = (opts.vx ?? 0) + (nextCosmeticRand(sys) - 0.5) * (opts.spread ?? 1.8);
  p.vy = (opts.vy ?? 3.8) + nextCosmeticRand(sys) * 1.8;
  p.vz = (opts.vz ?? 0) + (nextCosmeticRand(sys) - 0.5) * (opts.spread ?? 1.8);
  p.age = 0;
  p.life = (opts.life ?? 1.15) * (0.8 + nextCosmeticRand(sys) * 0.4);
  p.size = (opts.size ?? 1.0) * (0.85 + nextCosmeticRand(sys) * 0.3);
  p.growRate = opts.growRate ?? 1.75;
  p.rot = nextCosmeticRand(sys) * Math.PI * 2;
  p.rotSpeed = (nextCosmeticRand(sys) - 0.5) * 1.4;
  p.heat = opts.heat ?? 0.16;
  p.alphaMul = opts.alphaMul ?? 0.68;
  p.erosionScale = opts.erosionScale ?? 0.94;
  p.scrollMul = opts.scrollMul ?? 0.24;
  p.seed = nextCosmeticRand(sys);
}

/** Pushes a per-frame procedural multi-tongue flame instance (Oil Rig torch, boss gen fire, damaged wing seam). */
export function pushContinuousFlame(sys, pos, opts = {}, budget = null) {
  if (!sys || !pos) return;
  const cap = Math.min(sys.maxFlames, budget?.maxFlames ?? sys.maxFlames);
  if (sys.flameCount >= cap) return;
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

/** Advances spark ballistics and continuous smoke puff kinematics (0 GC). */
export function stepPyroContinuousState(sys, dt, worldSpeed = 30, waterY = 0) {
  if (!sys || dt <= 0) return;
  const stepDt = Math.min(0.05, dt);
  sys.simClock += stepDt;
  const sparkDrag = Math.exp(-2.3 * stepDt);
  const trailDrag = Math.exp(-1.5 * stepDt);
  const scrollSparkZ = worldSpeed * 0.16 * stepDt;

  let activeSparks = 0;
  for (let i = 0; i < sys.maxSparks; i++) {
    const s = sys.sparks[i];
    if (!s.active) continue;
    s.age += stepDt;
    if (s.age >= s.life || s.y <= waterY - 0.15) {
      s.active = false;
      continue;
    }
    s.vy -= 26.0 * stepDt;
    s.vx *= sparkDrag;
    s.vy *= sparkDrag;
    s.vz *= sparkDrag;
    s.x += s.vx * stepDt;
    s.y += s.vy * stepDt;
    s.z += s.vz * stepDt + scrollSparkZ;
    activeSparks++;
  }
  sys.activeSparkCount = activeSparks;

  let activeTrails = 0;
  for (let i = 0; i < sys.maxTrailPuffs; i++) {
    const p = sys.trails[i];
    if (!p.active) continue;
    p.age += stepDt;
    if (p.age >= p.life) {
      p.active = false;
      continue;
    }
    p.vx *= trailDrag;
    p.vy = p.vy * trailDrag + 1.8 * stepDt;
    p.vz *= trailDrag;
    p.x += p.vx * stepDt;
    p.y += p.vy * stepDt;
    p.z += p.vz * stepDt + worldSpeed * p.scrollMul * stepDt;
    p.rot += p.rotSpeed * stepDt;
    activeTrails++;
  }
  sys.activeTrailCount = activeTrails;
}

/** Appends active continuous smoke trail puffs into the shared `sortScratch` for unified back-to-front sorting. */
export function appendTrailPuffsToSort(sys, camPos, sortScratch, startIdx, maxPuffs, puffSizeMul = 1.0) {
  if (!sys || sys.activeTrailCount <= 0) return startIdx;
  let count = startIdx;
  for (let i = 0; i < sys.maxTrailPuffs && count < maxPuffs; i++) {
    const p = sys.trails[i];
    if (!p.active) continue;
    const u = clamp(p.age / Math.max(0.05, p.life), 0, 0.999);
    const dst = sortScratch[count++];
    const dx = p.x - camPos.x;
    const dy = p.y - camPos.y;
    const dz = p.z - camPos.z;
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
    dst.distSq = dx * dx + dy * dy + dz * dz;
  }
  return count;
}
