/**
 * Rank-targeted human-constrained combat autopilot for Iron Bastion (Ranks S+, S, A, B, C).
 *
 * Strictly obeys the human motor contract (`createHumanMotor` + `DEFAULT_HUMAN_PROFILE`:
 * 200ms reaction latency, stick slew <= 6.0/s, reversal <= 3.5 Hz, lock >= 0.25s, roll gap >= 0.60s)
 * and acts exclusively through legal player input channels.
 *
 * Combines receding-horizon 2D obstacle/enemy/bolt planning, hazard-aware barrel rolls,
 * non-overkill homing lock cycling, and raycast-verified volley fire discipline so every
 * rank profile (S+ STAR LEGEND 100% kills, S STAR ACE, A ACE, B VETERAN, C PILOT) plays
 * authentic Star Fox combat across the full 3-sector campaign (`VICTORY`, 0 deaths).
 */
import * as THREE from 'three';
import { FIXED_DT, clamp } from '../../src/core/math.js';
import { getStateCaps } from '../../src/core/gameFsm.js';
import { REPLAY_FLAG, DEFAULT_HUMAN_PROFILE } from '../../src/core/replay.js';
import { DECISION_BRANCH, DECISION_FLAG } from '../../src/core/analysisTrace.js';
import { isObstacleReachable } from '../../src/core/hitboxes.js';
import { forEachObstacleHitbox } from '../../src/physics/geometry.js';
import { createHumanMotor } from './human_pilot.mjs';

const _vPos = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _vDir = new THREE.Vector3();
const _negZ = new THREE.Vector3(0, 0, -1);
const _rayBolt = { prevPos: new THREE.Vector3(), currPos: new THREE.Vector3() };
const _bossRayHit = {
  hit: false,
  t: 1,
  id: null,
  kind: null,
  role: null,
  targetRef: null,
  hitX: 0,
  hitY: 0,
  hitZ: 0,
};
const _enemyRayHit = { hit: false, t: 1, partId: null, role: null, damageMul: 1, hitX: 0, hitY: 0, hitZ: 0 };

const LASER_OFFSETS = Object.freeze({
  1: [[0, -0.1, -2.5]],
  2: [
    [-1.85, -0.28, -1.6],
    [1.85, -0.28, -1.6],
  ],
  3: [
    [0, -0.1, -2.6],
    [-2.05, -0.28, -1.6],
    [2.05, -0.28, -1.6],
  ],
});

const STRUCTURE_KINDS = new Set(['oilrig', 'bridge', 'junglearch']);
const URGENT_REASON_MASK =
  DECISION_FLAG.AVOID_OBS | DECISION_FLAG.DODGE_BOLT | DECISION_FLAG.DODGE_BEAM | DECISION_FLAG.DODGE_BOA;

function getActiveScenery(g) {
  if (g.state.level === 3) return g.jungleSceneryList;
  if (g.state.level === 2) return g.canyonSceneryList;
  return g.sceneryList;
}

function getActiveBoss(g) {
  if (g.state.level === 3) return g.boaBoss;
  if (g.state.level === 2) return g.canyonBoss;
  return g.boss;
}

function resolveTier2Offsets(leftOk, rightOk) {
  if (leftOk && rightOk) return LASER_OFFSETS[2];
  if (leftOk) return [LASER_OFFSETS[2][0]];
  if (rightOk) return [LASER_OFFSETS[2][1]];
  return LASER_OFFSETS[1];
}

function resolveBoltOffsets(state) {
  const perf = state.shipDamage?.perf;
  const leftOk = perf ? perf.leftCannonOnline : true;
  const rightOk = perf ? perf.rightCannonOnline : true;
  if (state.weaponTier < 2) return LASER_OFFSETS[1];
  if (state.weaponTier === 2) return resolveTier2Offsets(leftOk, rightOk);
  const out = [LASER_OFFSETS[3][0]];
  if (leftOk) out.push(LASER_OFFSETS[3][1]);
  if (rightOk) out.push(LASER_OFFSETS[3][2]);
  return out;
}

function addSceneryHazards(list, nearZ, farZ, padX, padY, hazards) {
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s.approachCleared || s.mesh?.visible === false) continue;
    const isStruct = STRUCTURE_KINDS.has(s.kind);
    if (!isStruct && (!s.inScreen || !isObstacleReachable(s))) continue;
    if (s.currPos.z < farZ - 34 || s.currPos.z > 28) continue;
    forEachObstacleHitbox(s, (cx, cy, cz, hx, hy, hz, _dmg, rotY = 0) => {
      const frontZ = cz + hz;
      const backZ = cz - hz;
      if (frontZ < farZ || backZ > 3.2) return;
      const effHx = rotY ? Math.abs(Math.cos(rotY)) * hx + Math.abs(Math.sin(rotY)) * hz : hx;
      const urgent = frontZ >= nearZ;
      hazards.push({
        cx,
        cy,
        frontZ,
        hx: effHx + padX,
        hy: hy + padY,
        rawHx: effHx,
        rawHy: hy,
        penalty: urgent ? 12000 : 180,
        hard: urgent,
        blockSeg: frontZ >= -38,
        scenery: true,
      });
    });
  }
}

function addEnemyHazards(g, nearZ, hazards) {
  const farEnemyZ = nearZ - 18;
  for (const pool of g.arenas.enemyPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      if (e.dying || e.fleeing || e.currPos.z < farEnemyZ || e.currPos.z > 4.5) continue;
      const vx = (e.currPos.x - e.prevPos.x) / FIXED_DT;
      const vy = (e.currPos.y - e.prevPos.y) / FIXED_DT;
      const vz = Math.max(20, (e.currPos.z - e.prevPos.z) / FIXED_DT);
      const tCross = clamp(-e.currPos.z / vz, 0, 0.34);
      const hx = e.radius + 4.2;
      const hy = e.radius + 2.8;
      const urgent = e.currPos.z >= nearZ;
      hazards.push({ cx: e.currPos.x, cy: e.currPos.y, hx, hy, penalty: urgent ? 8500 : 180, hard: urgent });
      if (urgent && tCross > 0.04) {
        hazards.push({
          cx: e.currPos.x + vx * tCross,
          cy: e.currPos.y + vy * tCross,
          hx,
          hy,
          penalty: 7200,
          hard: true,
        });
      }
    }
  }
}

function addBoltHazards(g, tick, seenAt, reactTicks, cfg, hazards) {
  const pool = g.arenas.projectilePool;
  for (let i = 0; i < pool.activeCount; i++) {
    const p = pool.slots[pool.activeIndices[i]];
    if (p.fromPlayer || p.isRicochet || p.currPos.z > -1.0 || p.currPos.z < cfg.boltMinZ) continue;
    const key = `p:${p.poolIdx}:${p.genId}`;
    if (!seenAt.has(key)) seenAt.set(key, tick);
    if (tick - seenAt.get(key) < reactTicks) continue;
    const tHit = -p.currPos.z / Math.max(10, p.vel.z);
    if (tHit <= 0 || tHit > cfg.boltMaxTHit) continue;
    hazards.push({
      cx: p.currPos.x + p.vel.x * tHit,
      cy: p.currPos.y + p.vel.y * tHit,
      hx: cfg.boltBoxPadX,
      hy: cfg.boltBoxPadY,
      penalty: tHit < 0.42 ? 2400 : 400,
      hard: false,
    });
  }
}

function collectCorridorHazards(g, tick, seenAt, reactTicks, cfg) {
  if (g.state.phase !== 1) return [];
  const spd = Math.max(40, g.state.worldSpeed);
  const nearZ = -Math.max(cfg.nearZMin, spd * cfg.nearZSec);
  const farZ = -Math.max(cfg.farZMin, spd * cfg.farZSec);
  const hazards = [];
  addSceneryHazards(getActiveScenery(g), nearZ, farZ, cfg.obsPadX, cfg.obsPadY, hazards);
  addEnemyHazards(g, cfg.enemyAvoidZ, hazards);
  if (cfg.avoidBoltsInGrid) addBoltHazards(g, tick, seenAt, reactTicks, cfg, hazards);
  return hazards;
}

function evalPointHazardCost(x, y, hazards) {
  let cost = 0;
  for (let i = 0; i < hazards.length; i++) {
    const h = hazards[i];
    const dx = Math.abs(x - h.cx);
    const dy = Math.abs(y - h.cy);
    if (dx < h.hx && dy < h.hy) {
      const pen = Math.min(1 - dx / h.hx, 1 - dy / h.hy);
      cost += h.penalty * (0.65 + 0.35 * pen);
    }
  }
  return cost;
}

function segmentPointPenalty(px, py, hazards, solidOnly) {
  for (let i = 0; i < hazards.length; i++) {
    const h = hazards[i];
    if (!h.blockSeg) continue;
    if (solidOnly) {
      if (h.scenery && Math.abs(px - h.cx) < h.rawHx + 3.4 && Math.abs(py - h.cy) < h.rawHy + 0.9) return 24000;
    } else if (Math.abs(px - h.cx) < h.hx && Math.abs(py - h.cy) < h.hy) {
      return 4000;
    }
  }
  return 0;
}

function evalSegmentHardPenalty(x0, y0, x1, y1, hazards, solidOnly) {
  let pen = 0;
  for (let k = 1; k <= 8; k++) {
    const u = k * 0.125;
    pen += segmentPointPenalty(x0 + (x1 - x0) * u, y0 + (y1 - y0) * u, hazards, solidOnly);
  }
  return pen;
}

function isInsideHardHazard(x, y, hazards) {
  for (let i = 0; i < hazards.length; i++) {
    const h = hazards[i];
    if (h.hard && Math.abs(x - h.cx) < h.hx && Math.abs(y - h.cy) < h.hy) return true;
  }
  return false;
}

function scoreCorridorCandidate(cx, cy, gx, gy, shipPos, shipInHard, hazards, prevSafe, bestCost, isRing) {
  let cost = evalPointHazardCost(cx, cy, hazards);
  if (cost >= bestCost) return Infinity;
  cost += evalSegmentHardPenalty(shipPos.x, shipPos.y, cx, cy, hazards, shipInHard);
  const dShip = Math.hypot(cx - shipPos.x, cy - shipPos.y);
  const dGoal = Math.hypot(cx - gx, (cy - gy) * 1.1);
  const ringMissPen = isRing && Math.hypot(cx - gx, cy - gy) > 3.1 ? 38 : 0;
  const dPrev = !shipInHard && prevSafe ? Math.hypot(cx - prevSafe.x, cy - prevSafe.y) * 0.28 : 0;
  return cost + (shipInHard ? dShip + dGoal * 0.14 : dGoal + dShip * 0.32) + dPrev + ringMissPen;
}

function planSafeCorridorPoint(tx, ty, shipPos, floorY, hazards, prevSafe, isRing = false) {
  const minY = floorY + 2.5;
  const maxY = floorY + 19.6;
  const gx = clamp(tx, -23.5, 23.5);
  const gy = clamp(ty, minY, maxY);
  if (hazards.length === 0) return { x: gx, y: gy, avoided: false };

  const shipInHard = isInsideHardHazard(shipPos.x, shipPos.y, hazards);
  const shipCost = evalPointHazardCost(shipPos.x, shipPos.y, hazards);
  const directCost =
    evalPointHazardCost(gx, gy, hazards) +
    evalSegmentHardPenalty(shipPos.x, shipPos.y, gx, gy, hazards, shipInHard);
  if (shipCost < 1 && directCost < 1) return { x: gx, y: gy, avoided: false };

  let bestX = gx;
  let bestY = gy;
  let bestCost = directCost + Math.hypot(gx - shipPos.x, gy - shipPos.y) * 0.35;

  for (let cx = -23.2; cx <= 23.2; cx += 1.55) {
    for (let cy = minY; cy <= maxY; cy += 1.7) {
      const cost = scoreCorridorCandidate(
        cx,
        cy,
        gx,
        gy,
        shipPos,
        shipInHard,
        hazards,
        prevSafe,
        bestCost,
        isRing
      );
      if (cost < bestCost) {
        bestCost = cost;
        bestX = cx;
        bestY = cy;
      }
    }
  }
  return { x: bestX, y: bestY, avoided: Math.hypot(bestX - gx, bestY - gy) > 0.6 };
}

function evalBoltThreat(p, kin, floorY, tick, seenAt, reactTicks, cfg) {
  if (p.fromPlayer || p.isRicochet || p.currPos.z > -1.0 || p.currPos.z < cfg.boltMinZ) return null;
  const key = `p:${p.poolIdx}:${p.genId}`;
  if (!seenAt.has(key)) seenAt.set(key, tick);
  if (tick - seenAt.get(key) < reactTicks) return null;
  const tHit = -p.currPos.z / Math.max(10, p.vel.z);
  if (tHit <= 0 || tHit > cfg.boltMaxTHit) return null;
  const px = p.currPos.x + p.vel.x * tHit;
  const py = p.currPos.y + p.vel.y * tHit;
  const sx = kin.shipPos.x;
  const sy = kin.shipPos.y;
  const predSx = clamp(sx + kin.shipVel.x * Math.min(tHit, 0.35), -24, 24);
  const predSy = clamp(sy + kin.shipVel.y * Math.min(tHit, 0.35), floorY + 2.2, floorY + 20.5);
  const dist = Math.min(Math.hypot(px - sx, py - sy), Math.hypot(px - predSx, py - predSy));
  if (dist >= cfg.boltDodgeRadius) return null;
  return { threat: true, rollDir: predSx >= px ? -1 : 1, px, py, tHit, dist };
}

function detectIncomingBolt(g, tick, seenAt, reactTicks, cfg) {
  const pool = g.arenas.projectilePool;
  const floorY = g.state.plateauY || 0;
  let best = null;
  for (let i = 0; i < pool.activeCount; i++) {
    const hit = evalBoltThreat(pool.slots[pool.activeIndices[i]], g.kin, floorY, tick, seenAt, reactTicks, cfg);
    if (hit && (!best || hit.tHit < best.tHit)) best = hit;
  }
  return best || { threat: false, rollDir: 0, px: 0, py: 0, tHit: Infinity, dist: Infinity };
}

function isRingWanted(r, state, policy) {
  if (policy === 'none') return false;
  if (policy === 'all') return true;
  if (policy === 'upgrade_only') return r.isUpgrade && state.weaponTier < 3;
  if (policy === 'upgrade_and_heal') return (r.isUpgrade && state.weaponTier < 3) || state.shield < 82;
  return !r.isUpgrade && state.shield < 82;
}

function findDesiredRing(g, shipPos, cfg) {
  if (cfg.ringPolicy === 'none') return null;
  let best = null;
  let bestTime = Infinity;
  const spd = Math.max(30, g.state.worldSpeed);
  for (const pool of g.arenas.ringPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const r = pool.slots[pool.activeIndices[i]];
      if (r.currPos.z > 2.0 || r.currPos.z < -150 || !isRingWanted(r, g.state, cfg.ringPolicy)) continue;
      const tCross = Math.max(0.01, -r.currPos.z / spd);
      const tMove = Math.max(Math.abs(r.currPos.x - shipPos.x) / 20, Math.abs(r.currPos.y - shipPos.y) / 14);
      const margin = cfg.ringMarginSec ?? 0.5;
      if (tCross <= tMove + margin && tCross < bestTime) {
        bestTime = tCross;
        best = { x: r.currPos.x, y: r.currPos.y, z: r.currPos.z, tCross, tMove };
      }
    }
  }
  return best;
}

function predictEnemyArc(e, leadMul, leadMulY, velHist, tick) {
  const k = `${e.kind}:${e.poolIdx}:${e.genId}`;
  const vx = (e.currPos.x - e.prevPos.x) / FIXED_DT;
  const vy = (e.currPos.y - e.prevPos.y) / FIXED_DT;
  const vz = Math.max(15, (e.currPos.z - e.prevPos.z) / FIXED_DT);
  let rec = velHist.get(k);
  if (!rec) {
    rec = { tick, vx, vy, ax: 0, ay: 0 };
    velHist.set(k, rec);
  } else if (rec.tick !== tick) {
    const dtStep = Math.max(1, tick - rec.tick) * FIXED_DT;
    rec.ax = clamp((vx - rec.vx) / dtStep, -90, 90);
    rec.ay = clamp((vy - rec.vy) / dtStep, -60, 60);
    rec.vx = vx;
    rec.vy = vy;
    rec.tick = tick;
  }
  const distZ = Math.max(2, -e.currPos.z - 2.0);
  const tofX = clamp((distZ / (198 + vz)) * leadMul, 0, 0.48);
  const tofY = clamp((distZ / (198 + vz)) * leadMulY, 0, 0.42);
  const dx = vx * tofX;
  const dy = vy * tofY;
  const dz = vz * tofX;
  const floorY = e.floorY || 0;
  const rawY = e.currPos.y + dy;
  const aimY = rawY < floorY + 2.0 ? floorY + 1.8 : clamp(rawY, floorY + 2.4, floorY + 19.6);
  const arcDx = dx + 0.5 * rec.ax * tofX * tofX;
  const arcDy = dy + 0.5 * rec.ay * tofY * tofY;
  return {
    x: clamp(e.currPos.x + dx, -24.0, 24.0),
    y: aimY,
    z: e.currPos.z + dz,
    dx: arcDx,
    dy: arcDy,
    dz,
    tof: tofX,
    tExit: Math.max(0.05, (-e.currPos.z - 3) / vz),
    isSurface: rawY < floorY + 2.0,
  };
}

function countInFlightHomingDmg(g, targetCheck) {
  const pool = g.arenas.projectilePool;
  let dmg = 0;
  for (let i = 0; i < pool.activeCount; i++) {
    const p = pool.slots[pool.activeIndices[i]];
    if (p.fromPlayer && p.homing && p.target && targetCheck(p.target)) dmg += p.damage || 48;
  }
  return dmg;
}

function doesRayHitEnemySlot(g, e, strictDrift) {
  if (e.dying || e.fleeing || !e.inScreen || e.currPos.z > -4.5) return false;
  if (!g.sim.physicsEngine.raycastPlayerBoltEnemy(_rayBolt, e, _enemyRayHit)) return false;
  if (!strictDrift) return true;
  const vx = (e.currPos.x - e.prevPos.x) / FIXED_DT;
  const vy = (e.currPos.y - e.prevPos.y) / FIXED_DT;
  const tof = clamp(-e.currPos.z / 215, 0, 0.45);
  return Math.hypot(vx * tof, vy * tof) < Math.max(1.35, e.radius * 0.72);
}

function checkRayHitsAnyEnemy(g, strictDrift) {
  for (const pool of g.arenas.enemyPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      if (doesRayHitEnemySlot(g, pool.slots[pool.activeIndices[i]], strictDrift)) return true;
    }
  }
  return false;
}

function probeCorridorLaserVolley(g, strictDrift) {
  _euler.set(g.kin.aimPitch, g.kin.aimYaw, 0, 'YXZ');
  _vDir.copy(_negZ).applyEuler(_euler).normalize();
  const offsets = resolveBoltOffsets(g.state);
  for (let i = 0; i < offsets.length; i++) {
    const off = offsets[i];
    _rayBolt.prevPos.set(g.kin.shipPos.x + off[0], g.kin.shipPos.y + off[1], g.kin.shipPos.z + off[2]);
    _rayBolt.currPos.copy(_rayBolt.prevPos).addScaledVector(_vDir, 150);
    if (checkRayHitsAnyEnemy(g, strictDrift)) return true;
  }
  return false;
}

function isKillQuotaReached(g, cfg) {
  if (cfg.maxKillRatio == null) return false;
  const rs = g.state.runStats;
  if (!rs || rs.enemiesSpawned < 4) return false;
  return rs.enemiesKilled / rs.enemiesSpawned >= cfg.maxKillRatio;
}

function scoreCorridorEnemySlot(g, e, shipPos, tick, seenAt, velHist, reactTicks, cfg) {
  const key = `${e.kind}:${e.poolIdx}:${e.genId}`;
  if (!seenAt.has(key)) seenAt.set(key, tick);
  if (tick - seenAt.get(key) < reactTicks) return null;
  const okMinZ = cfg.overkillMinZ ?? -1;
  if (cfg.skipOverkillTargets && e.currPos.z < okMinZ && countInFlightHomingDmg(g, (t) => t === e) >= e.hp)
    return null;
  const pred = predictEnemyArc(e, cfg.leadMul, cfg.leadMulY ?? cfg.leadMul, velHist, tick);
  const travel = Math.max(Math.abs(pred.x - shipPos.x) / 25, Math.abs(pred.y - shipPos.y) / 18.5);
  const finishBonus = e.hitFlash > 0 || (e.hp > 0 && e.hp <= 16) ? 0.55 : 0;
  return { e, pred, score: pred.tExit - travel * cfg.travelWeight - (e.hp > 48 ? 0.35 : 0) - finishBonus };
}

function findBestCorridorEnemy(g, tick, seenAt, velHist, reactTicks, cfg) {
  const shipPos = g.kin.shipPos;
  let best = null;
  let bestScore = Infinity;
  let inScreenCount = 0;
  const quotaHit = isKillQuotaReached(g, cfg);

  for (const pool of g.arenas.enemyPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      if (e.dying || e.fleeing || !e.inScreen || e.currPos.z > cfg.minTargetZ) continue;
      inScreenCount++;
      if (quotaHit) continue;
      const cand = scoreCorridorEnemySlot(g, e, shipPos, tick, seenAt, velHist, reactTicks, cfg);
      if (cand && cand.score < bestScore) {
        bestScore = cand.score;
        best = { e: cand.e, pred: cand.pred };
      }
    }
  }
  return { best, inScreenCount };
}

const BARB_Y_OFF = { 1: 1.05, 2: 0.25, 3: 0.15 };
const VANTAGE_DX_STATIC = [0, -5, 5, -10, 10, -16, 16];

function probeBossLaserVolley(g, b, leadDx = 0, leadDy = 0) {
  _euler.set(g.kin.aimPitch, g.kin.aimYaw, 0, 'YXZ');
  _vDir.copy(_negZ).applyEuler(_euler).normalize();
  const offsets = resolveBoltOffsets(g.state);
  let hitsBarbette = false;
  let hitsGen = false;
  let hitsCore = false;
  let hitsArmor = false;
  for (let i = 0; i < offsets.length; i++) {
    const off = offsets[i];
    _rayBolt.prevPos.set(
      g.kin.shipPos.x + off[0] - leadDx,
      g.kin.shipPos.y + off[1] - leadDy,
      g.kin.shipPos.z + off[2]
    );
    _rayBolt.currPos.copy(_rayBolt.prevPos).addScaledVector(_vDir, 155);
    if (!g.sim.physicsEngine.raycastPlayerBoltBoss(_rayBolt, b, _bossRayHit)) continue;
    if (_bossRayHit.kind === 'barbette') hitsBarbette = true;
    else if (_bossRayHit.kind === 'shield_gen') hitsGen = true;
    else if (_bossRayHit.kind === 'core') hitsCore = true;
    else hitsArmor = true;
  }
  return { hitsBarbette, hitsGen, hitsCore, hitsArmor };
}

function countAliveBarbettes(b) {
  let n = 0;
  for (let i = 0; i < b.barbettes.length; i++) if (b.barbettes[i].alive) n++;
  return n;
}

function hasObliqueShotFrom(g, b, sx, sy, tx, ty, tz, expectedKind, expectedRef) {
  _vDir.set(tx - sx, ty - sy, tz).normalize();
  _rayBolt.prevPos.set(sx, sy, -2.5);
  _rayBolt.currPos.set(sx, sy, -2.5).addScaledVector(_vDir, 150);
  if (!g.sim.physicsEngine.raycastPlayerBoltBoss(_rayBolt, b, _bossRayHit)) return false;
  return _bossRayHit.kind === expectedKind && (!expectedRef || _bossRayHit.targetRef === expectedRef);
}

function findClearBossVantage(g, b, tx, ty, tz, expectedKind, expectedRef) {
  const sy = clamp(ty, 2.5, 20.0);
  if (b.isSerpentine) return { x: clamp(tx, -23.0, 23.0), y: sy, clear: true };
  for (let i = 0; i < VANTAGE_DX_STATIC.length; i++) {
    const sx = clamp(tx + VANTAGE_DX_STATIC[i], -23.0, 23.0);
    if (hasObliqueShotFrom(g, b, sx, sy, tx, ty, tz, expectedKind, expectedRef)) {
      return { x: sx, y: sy, clear: true };
    }
  }
  return { x: clamp(tx, -23.0, 23.0), y: sy, clear: false };
}

function leadBoaTarget(tgt, prevBossPos, leadScale = 0.95) {
  if (!tgt) return null;
  const prev = prevBossPos.get(tgt.id);
  if (!prev) {
    prevBossPos.set(tgt.id, { x: tgt.x, y: tgt.y, vx: 0, vy: 0, ax: 0, ay: 0 });
    return tgt;
  }
  const instVx = clamp((tgt.x - prev.x) / FIXED_DT, -42, 42);
  const instVy = clamp((tgt.y - prev.y) / FIXED_DT, -32, 32);
  const vx = prev.vx * 0.35 + instVx * 0.65;
  const vy = prev.vy * 0.35 + instVy * 0.65;
  const instAx = clamp((vx - prev.vx) / FIXED_DT, -140, 140);
  const instAy = clamp((vy - prev.vy) / FIXED_DT, -100, 100);
  const ax = prev.ax * 0.45 + instAx * 0.55;
  const ay = prev.ay * 0.45 + instAy * 0.55;
  prevBossPos.set(tgt.id, { x: tgt.x, y: tgt.y, vx, vy, ax, ay });
  const tof = clamp(Math.abs(tgt.z || 58) / 198, 0.05, 0.36) * leadScale;
  return {
    ...tgt,
    x: clamp(tgt.x + vx * tof + 0.5 * ax * tof * tof, -23.0, 23.0),
    y: clamp(tgt.y + vy * tof + 0.5 * ay * tof * tof, 2.5, 20.0),
    rawX: tgt.x,
    rawY: tgt.y,
  };
}

function escapeSide(hazardX, shipX) {
  if (hazardX > 8) return -1;
  if (hazardX < -8) return 1;
  return shipX >= hazardX ? 1 : -1;
}

function dodgeBossBeam(b, shipPos, x) {
  if (!b.beamGroup) return x;
  const chargeWindow = b.isSerpentine ? 0.68 : 0.82;
  const active = b.beamState === 'FIRE' || (b.beamState === 'CHARGE' && b.beamTimer < chargeWindow);
  if (!active || (Math.abs(x - b.beamTarget.x) >= 12.5 && Math.abs(shipPos.x - b.beamTarget.x) >= 12.5)) return x;
  const side = escapeSide(b.beamTarget.x, shipPos.x);
  return clamp(b.beamTarget.x + side * 15.5, -23, 23);
}

function dodgeBoaHead(b, shipPos, x, y) {
  if (!b.headGroup) return null;
  b.headGroup.getWorldPosition(_vPos);
  if (_vPos.z <= -36) return null;
  const nearShip = Math.hypot(_vPos.x - shipPos.x, _vPos.y - shipPos.y) < 14.5;
  const nearGoal = Math.hypot(_vPos.x - x, _vPos.y - y) < 11.5;
  if (!nearShip && !nearGoal) return null;
  const side = escapeSide(_vPos.x, shipPos.x);
  return { x: clamp(_vPos.x + side * 15.0, -23, 23), y: 19.8 };
}

function dodgeBoaConstrict(b, shipPos, x, y) {
  const headEscape = dodgeBoaHead(b, shipPos, x, y);
  if (headEscape) return headEscape;
  for (let i = 0; i < b.spineSegments.length; i++) {
    b.spineSegments[i].group.getWorldPosition(_vPos);
    if (_vPos.z <= -22) continue;
    if (Math.hypot(_vPos.x - shipPos.x, _vPos.y - shipPos.y) < 9.5 || Math.hypot(_vPos.x - x, _vPos.y - y) < 8.5) {
      const side = escapeSide(_vPos.x, shipPos.x);
      return { x: clamp(_vPos.x + side * 11.5, -23, 23), y: 19.5 };
    }
  }
  return { x, y };
}

function dodgeBoaBody(b, shipPos, x, y) {
  if (!b.isSerpentine) return { x, y };
  if (b.atkState === 'CONSTRICT') return dodgeBoaConstrict(b, shipPos, x, y);
  if (b.atkState !== 'WINDUP' && b.atkState !== 'LUNGE') return { x, y };
  const goalInZone = Math.abs(x - b.strikeAimX) < 10.5 && Math.abs(y - b.strikeAimY) < 6.5;
  const shipInZone = Math.abs(shipPos.x - b.strikeAimX) < 11.5 && Math.abs(shipPos.y - b.strikeAimY) < 7.5;
  if (!goalInZone && !shipInZone) return { x, y };
  const side = escapeSide(b.strikeAimX, shipPos.x);
  return {
    x: clamp(b.strikeAimX + side * 14.0, -23, 23),
    y: clamp(b.strikeAimY > 11 ? 4.5 : 18.0, 3.0, 19.5),
  };
}

function evalBarbetteCandidate(g, b, bar, i, yOff) {
  bar.group.getWorldPosition(_vPos);
  const ty = _vPos.y + yOff;
  if (b.isSerpentine) {
    const aimX = clamp(_vPos.x, -23.0, 23.0);
    const aimY = clamp(ty, 2.5, 20.0);
    const clear = hasObliqueShotFrom(
      g,
      b,
      g.kin.shipPos.x,
      g.kin.shipPos.y,
      _vPos.x,
      ty,
      _vPos.z,
      'barbette',
      bar
    );
    const clearStraight = clear || hasObliqueShotFrom(g, b, aimX, aimY, _vPos.x, ty, _vPos.z, 'barbette', bar);
    const dist = Math.hypot(aimX - g.kin.shipPos.x, aimY - g.kin.shipPos.y);
    const key = (clear ? 0 : clearStraight ? 10000 : 50000) + bar.hp * 100 + dist * 2 + i;
    return {
      key,
      cand: { id: `b${i}`, x: aimX, y: aimY, z: _vPos.z, hp: bar.hp, kind: 'barbette', clear: clearStraight },
    };
  }
  const v = findClearBossVantage(g, b, _vPos.x, ty, _vPos.z, 'barbette', bar);
  return {
    key: (v.clear ? 0 : 50000) + bar.hp * 100 + i,
    cand: {
      id: `b${i}`,
      x: v.x,
      y: v.y,
      z: _vPos.z,
      hp: bar.hp,
      vantageOff: Math.abs(v.x - _vPos.x) > 2.0,
      kind: 'barbette',
      clear: v.clear,
    },
  };
}

function pickLowestHpBarbette(g, b, lvl) {
  let bestBar = null;
  let bestKey = Infinity;
  const yOff = BARB_Y_OFF[lvl] ?? 0.25;
  for (let i = 0; i < b.barbettes.length; i++) {
    const bar = b.barbettes[i];
    if (!bar.alive) continue;
    const { key, cand } = evalBarbetteCandidate(g, b, bar, i, yOff);
    if (key < bestKey) {
      bestKey = key;
      bestBar = cand;
    }
  }
  return bestBar;
}

function pickFirstAliveGen(g, b, lvl) {
  const yOff = lvl === 1 ? 1.05 : 0;
  let bestGen = null;
  let bestKey = Infinity;
  for (let i = 0; i < b.shieldGens.length; i++) {
    const gen = b.shieldGens[i];
    if (!gen.alive) continue;
    (gen.dome || gen.group).getWorldPosition(_vPos);
    const ty = _vPos.y + yOff;
    const v = findClearBossVantage(g, b, _vPos.x, ty, _vPos.z, 'shield_gen', gen);
    const key = (v.clear ? 0 : 50000) + gen.hp * 100 + i;
    if (key < bestKey) {
      bestKey = key;
      bestGen = {
        id: `g${i}`,
        gen,
        x: v.x,
        y: v.y,
        z: _vPos.z,
        hp: gen.hp,
        vantageOff: Math.abs(v.x - _vPos.x) > 2.0,
        kind: 'gen',
        clear: v.clear,
      };
    }
  }
  return bestGen;
}

function pickBossTargetForRank(g, b, cfg) {
  const lvl = g.state.level;
  const doBarbs = cfg.huntBarbettes === true || (cfg.huntBarbettes === 'static' && !b.isSerpentine);
  if (cfg.huntBarbettes === 'front' && b.isSerpentine && b.barbettes[0]?.alive) {
    b.barbettes[0].group.getWorldPosition(_vPos);
    return {
      id: 'b0',
      x: clamp(_vPos.x, -23.0, 23.0),
      y: clamp(_vPos.y + 0.15, 2.5, 20.0),
      z: _vPos.z,
      hp: b.barbettes[0].hp,
      kind: 'barbette',
    };
  }
  if (doBarbs || (cfg.huntBarbettes === 'front' && !b.isSerpentine)) {
    if (lvl === 1 && b.shieldGens[2]?.alive) {
      (b.shieldGens[2].dome || b.shieldGens[2].group).getWorldPosition(_vPos);
      return {
        id: 'g2',
        gen: b.shieldGens[2],
        x: _vPos.x,
        y: _vPos.y + 1.05,
        z: _vPos.z,
        hp: b.shieldGens[2].hp,
        kind: 'gen',
      };
    }
    const bestBar = pickLowestHpBarbette(g, b, lvl);
    if (bestBar) return bestBar;
  }
  if (b.subPhase === 'A') return pickFirstAliveGen(g, b, lvl);
  if (b.subPhase === 'B') {
    b.bridgeCoreGroup.getWorldPosition(_vPos);
    return {
      id: 'core',
      x: clamp(_vPos.x, -22, 22),
      y: clamp(_vPos.y, 3.0, 19.5),
      z: _vPos.z,
      hp: b.coreHp,
      kind: 'core',
    };
  }
  return null;
}

function computeBoaReticleStick(kin, tx, ty, tz, dodging, cfg, shipGoalX = tx) {
  if (dodging) {
    return {
      rawSx: clamp((tx - kin.shipPos.x) * 0.25 - kin.shipVel.x * 0.025, -1, 1),
      rawSy: clamp((ty - kin.shipPos.y) * 0.25 - kin.shipVel.y * 0.025, -1, 1),
      aimErr: 99,
    };
  }
  _euler.set(kin.aimPitch, kin.aimYaw, 0, 'YXZ');
  _vDir.copy(_negZ).applyEuler(_euler).normalize();
  const tRay = Math.abs(tz || 58) / Math.max(0.25, -_vDir.z);
  const retX = kin.shipPos.x + _vDir.x * tRay;
  const retY = kin.shipPos.y + _vDir.y * tRay;
  const kp = cfg.boaKp ?? 0.075;
  const pull = cfg.boaPull ?? 0.07;
  return {
    rawSx: clamp((tx - retX) * kp + (shipGoalX - kin.shipPos.x) * pull - kin.shipVel.x * 0.015, -1, 1),
    rawSy: clamp((ty - retY) * kp + (ty - kin.shipPos.y) * pull - kin.shipVel.y * 0.015, -1, 1),
    aimErr: Math.hypot(tx - retX, ty - retY),
  };
}

function computeDesiredStick(kin, tx, ty, tz, aimComp, cfg) {
  const dx = tx - kin.shipPos.x;
  const dy = ty - kin.shipPos.y;
  const useReticle = aimComp > 0 && cfg.reticleTrack && Math.hypot(dx, dy) <= (cfg.retSwitchDist ?? 99);
  if (useReticle) {
    _euler.set(kin.aimPitch, kin.aimYaw, 0, 'YXZ');
    _vDir.copy(_negZ).applyEuler(_euler).normalize();
    const tRay = clamp(Math.abs(tz || 55) - 2, 8, 95) / Math.max(0.25, -_vDir.z);
    const retX = kin.shipPos.x + _vDir.x * tRay;
    const retY = kin.shipPos.y + _vDir.y * tRay;
    const kp = cfg.retKp ?? 0.09;
    const pull = cfg.retPull ?? 0.08;
    const kd = cfg.retKd ?? 0.016;
    return {
      rawSx: clamp((tx - retX) * kp + dx * pull - kin.shipVel.x * kd, -1, 1),
      rawSy: clamp((ty - retY) * kp + dy * pull - kin.shipVel.y * kd, -1, 1),
      aimErr: Math.hypot(tx - retX, ty - retY),
    };
  }
  const distZ = clamp(Math.abs(tz || 55), 12, cfg.maxAimCompZ ?? 65);
  const effDx = dx + Math.sin(kin.aimYaw) * distZ * aimComp;
  const effDy = dy - Math.sin(kin.aimPitch) * distZ * aimComp;
  return {
    rawSx: clamp(effDx * cfg.kpX - kin.shipVel.x * cfg.kdX, -1, 1),
    rawSy: clamp(effDy * cfg.kpY - kin.shipVel.y * cfg.kdY, -1, 1),
    aimErr: Math.hypot(effDx, effDy),
  };
}

function resolveAccuracyMode(g, cfg) {
  if (!cfg.accBand) return cfg.firePolicy;
  const rs = g.state.runStats;
  const fired = rs?.shotsFired || 0;
  const hit = rs?.shotsHit || 0;
  const curAcc = fired >= 10 ? (hit / fired) * 100 : 100;
  if (curAcc > cfg.accBand[1]) return 'paced_burst';
  if (curAcc < cfg.accBand[0]) return 'sniper';
  return cfg.firePolicy;
}

function chooseSafeRollDir(bolt, shipPos, hazards, cfg) {
  if (!bolt.threat || bolt.tHit > cfg.rollMaxTHit || bolt.dist > cfg.rollMaxDist) return 0;
  const pref = bolt.rollDir;
  if (!hazards || hazards.length === 0) return pref;
  const cPref = evalPointHazardCost(clamp(shipPos.x - pref * 4.6, -23.5, 23.5), shipPos.y, hazards);
  const cAlt = evalPointHazardCost(clamp(shipPos.x + pref * 4.6, -23.5, 23.5), shipPos.y, hazards);
  return cAlt + 100 < cPref ? -pref : pref;
}

function shouldTriggerPlannedBomb(g, inScreenCount, cfg, bombsUsed, lastBombTick, tick) {
  if (bombsUsed >= cfg.targetBombs || g.state.bombs <= 0) return false;
  if (!getStateCaps(g.state.fsm.current).canBomb) return false;
  if (tick - lastBombTick < 300) return false;
  return g.state.phase === 1 && inScreenCount >= 3 && g.state.phaseTimer >= 12;
}

function hasValidCorridorLockTarget(g) {
  let closest = null;
  let bestD = 34;
  for (const pool of g.arenas.enemyPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      if (e.dying || !e.inScreen || e.currPos.z > -4.5) continue;
      const d = Math.hypot(e.currPos.x - g.kin.shipPos.x, e.currPos.y - g.kin.shipPos.y);
      if (d < bestD) {
        bestD = d;
        closest = e;
      }
    }
  }
  if (!closest) return false;
  return countInFlightHomingDmg(g, (t) => t === closest) < closest.hp;
}

function doesRayHitArcEnemy(g, e, off, leadScale, velHist, tick) {
  if (e.dying || e.fleeing || !e.inScreen || e.currPos.z > -4.5 || e.currPos.z < -135) return false;
  const pred = predictEnemyArc(e, leadScale, leadScale, velHist, tick);
  if (pred.z > -2.5) return false;
  _rayBolt.prevPos.set(
    g.kin.shipPos.x + off[0] - pred.dx,
    g.kin.shipPos.y + off[1] - pred.dy,
    g.kin.shipPos.z + off[2] - pred.dz
  );
  _rayBolt.currPos.copy(_rayBolt.prevPos).addScaledVector(_vDir, 150);
  return g.sim.physicsEngine.raycastPlayerBoltEnemy(_rayBolt, e, _enemyRayHit);
}

function probeCorridorInterceptVolley(g, leadScale, velHist, tick) {
  _euler.set(g.kin.aimPitch, g.kin.aimYaw, 0, 'YXZ');
  _vDir.copy(_negZ).applyEuler(_euler).normalize();
  const offsets = resolveBoltOffsets(g.state);
  for (let i = 0; i < offsets.length; i++) {
    const off = offsets[i];
    for (const pool of g.arenas.enemyPoolList) {
      for (let j = 0; j < pool.activeCount; j++) {
        if (doesRayHitArcEnemy(g, pool.slots[pool.activeIndices[j]], off, leadScale, velHist, tick)) return true;
      }
    }
  }
  return false;
}

function decideCorridorFire(g, best, mode, aimErr, tick, velHist, cfg) {
  if (mode === 'spray') return Boolean(best && aimErr < cfg.corridorFireCone);
  if (mode === 'paced_burst') {
    return Boolean(best && tick % cfg.burstPeriodTicks === 0 && g.state.fireCooldown <= FIXED_DT);
  }
  if (g.state.fireCooldown > FIXED_DT) return false;
  if (mode === 'sniper') {
    const lScale = cfg.interceptLeadScale ?? 0.95;
    const leadShot = Boolean(
      best &&
      cfg.leadFireCone &&
      aimErr < cfg.leadFireCone &&
      best.pred.tExit < cfg.urgentExitSec &&
      best.pred.z > -90
    );
    const closeShot = Boolean(
      best && cfg.closeFireZ && best.pred.z > cfg.closeFireZ && aimErr < cfg.corridorFireCone
    );
    return (
      probeCorridorInterceptVolley(g, lScale, velHist, tick) ||
      probeCorridorLaserVolley(g, cfg.strictLaserDrift) ||
      leadShot ||
      closeShot
    );
  }
  return Boolean(best && (probeCorridorLaserVolley(g, false) || aimErr < cfg.corridorFireCone));
}

function decideCorridorLock(g, best, mode, cfg) {
  if (cfg.corridorUseLock === false) return false;
  if (!best || g.state.phaseTimer < 0.4) return false;
  if (mode === 'paced_burst') return false;
  if (cfg.corridorUseLock === 'heavy_only' && best.e.hp < 40 && !best.pred.isSurface) return false;
  if (cfg.homingStartZ != null && best.e.currPos.z < cfg.homingStartZ && best.e.hp < 40 && !best.pred.isSurface) {
    return false;
  }
  if (cfg.selectiveHoming) {
    const nearEnd = g.state.phaseTimer >= g.state.phase1Duration - 4.5;
    const dist = Math.hypot(best.pred.x - g.kin.shipPos.x, best.pred.y - g.kin.shipPos.y);
    if (!nearEnd && best.e.hp < 40 && !best.pred.isSurface && dist < 6.5 && best.pred.tExit >= 1.35) return false;
  }
  return hasValidCorridorLockTarget(g);
}

function resolveCorridorGoal(g, floorY, ring, best, cfg) {
  if (ring) return { x: ring.x, y: ring.y, z: ring.z, aimComp: 0 };
  if (best) return { x: best.pred.x, y: best.pred.y, z: best.pred.z, aimComp: cfg.aimComp };
  return { x: cfg.cruiseX, y: floorY + cfg.cruiseAlt, z: -65, aimComp: 0 };
}

function shouldCorridorBrake(g, ring, best, shipPos, safe, bolt, cfg) {
  if (cfg.alwaysBrakeCorridor) return true;
  if (cfg.brakeOnEnemy && best && best.pred.z > -90) return true;
  if (cfg.brakeWave0 && best && g.state.phaseTimer >= 1.8 && g.state.phaseTimer <= 3.6) return true;
  if (
    cfg.brakeOnEscape &&
    best &&
    best.pred.tExit < 0.48 &&
    best.e.currPos.z > -48 &&
    Math.hypot(best.pred.x - shipPos.x, best.pred.y - shipPos.y) > 6.5
  ) {
    return true;
  }
  if (ring && (ring.tMove > ring.tCross * 0.55 || (best && ring.z > -65))) return true;
  return Boolean(cfg.brakeOnHazard && (safe.avoided || bolt.threat));
}

function decideCorridorStep(g, tick, seenAt, velHist, reactTicks, cfg, tracker) {
  const shipPos = g.kin.shipPos;
  const floorY = g.state.plateauY || 0;
  const hazards = collectCorridorHazards(g, tick, seenAt, reactTicks, cfg);
  const ring = findDesiredRing(g, shipPos, cfg);
  const { best, inScreenCount } = findBestCorridorEnemy(g, tick, seenAt, velHist, reactTicks, cfg);
  const bolt = detectIncomingBolt(g, tick, seenAt, reactTicks, cfg);
  const mode = resolveAccuracyMode(g, cfg);
  const goal = resolveCorridorGoal(g, floorY, ring, best, cfg);

  const safe = planSafeCorridorPoint(goal.x, goal.y, shipPos, floorY, hazards, tracker.prevSafe, Boolean(ring));
  tracker.prevSafe = { x: safe.x, y: safe.y };
  const aimCompEff = safe.avoided || ring ? 0 : goal.aimComp;
  const { rawSx, rawSy, aimErr } = computeDesiredStick(g.kin, safe.x, safe.y, goal.z, aimCompEff, cfg);
  const wantFire = decideCorridorFire(g, best, mode, aimErr, tick, velHist, cfg);
  const wantLock = decideCorridorLock(g, best, mode, cfg);
  const wantBomb = shouldTriggerPlannedBomb(g, inScreenCount, cfg, tracker.bombsUsed, tracker.lastBombTick, tick);
  const rollDir = chooseSafeRollDir(bolt, shipPos, hazards, cfg);

  let reasons = 0;
  if (safe.avoided) reasons |= DECISION_FLAG.AVOID_OBS;
  if (bolt.threat) reasons |= DECISION_FLAG.DODGE_BOLT;

  const wantBrake = shouldCorridorBrake(g, ring, best, shipPos, safe, bolt, cfg);
  const wantBoost = Boolean(
    cfg.boostInCruise && !wantBrake && !ring && !best && !safe.avoided && !bolt.threat && hazards.length === 0
  );

  return {
    rawSx,
    rawSy,
    wantFire,
    wantBoost,
    wantBrake,
    wantLock,
    wantBomb,
    rollDir,
    decision: {
      branch: ring ? DECISION_BRANCH.RING : best ? DECISION_BRANCH.ENEMY : DECISION_BRANCH.CRUISE,
      target: ring ? 'G-Ring' : best ? best.e.kind : 'center',
      hp: best ? best.e.hp : -1,
      aimX: safe.x,
      aimY: safe.y,
      reasons,
    },
  };
}

const BOSS_KIND_BRANCH = {
  barbette: DECISION_BRANCH.BOSS_BARB,
  gen: DECISION_BRANCH.BOSS_GEN,
  core: DECISION_BRANCH.BOSS_CORE,
};

function canLaunchBossHoming(g, b, tgt, barbettesLeft, aimErr, cfg) {
  if (cfg.bossUseLock === false) return false;
  if (cfg.bossUseLock === 'boa_phase_b' && (!b.isSerpentine || barbettesLeft > 0)) return false;
  if (!tgt) return false;
  if (cfg.huntBarbettes && barbettesLeft > 0) return false;
  if (cfg.bossLockAimMin != null && aimErr <= cfg.bossLockAimMin) return false;
  if (tgt.kind === 'gen') return countInFlightHomingDmg(g, (t) => t.isBossGen && t.gen === tgt.gen) < tgt.hp;
  return countInFlightHomingDmg(g, (t) => t.isBossCore) < b.coreHp;
}

function decideBoaBarbFire(g, b, volley, leadVolley, aimErr, cfg) {
  if (volley.hitsBarbette || leadVolley.hitsBarbette) return true;
  if ((b.subPhase === 'B' && volley.hitsCore) || volley.hitsGen || leadVolley.hitsGen) return false;
  return Boolean(cfg.boaBarbCone && aimErr < cfg.boaBarbCone);
}

function decideBoaFire(g, b, volley, leadVolley, aimErr, barbettesLeft, cfg) {
  if (g.state.fireCooldown > FIXED_DT) return false;
  if (barbettesLeft > 0) return decideBoaBarbFire(g, b, volley, leadVolley, aimErr, cfg);
  if (volley.hitsGen || volley.hitsCore || leadVolley.hitsGen || leadVolley.hitsCore) return true;
  if (volley.hitsArmor && leadVolley.hitsArmor) return false;
  return aimErr < (cfg.boaFireCone ?? 5.5);
}

function decideBossFire(
  g,
  b,
  tgt,
  volley,
  leadVolley,
  mode,
  aimErr,
  dodgingBoa,
  barbettesLeft,
  coreRisk,
  tick,
  cfg
) {
  if (!tgt || coreRisk) return false;
  if (b.isSerpentine) return decideBoaFire(g, b, volley, leadVolley, aimErr, barbettesLeft, cfg);
  if (barbettesLeft > 0 && b.subPhase === 'B' && (volley.hitsCore || leadVolley.hitsCore)) return false;
  if (mode === 'spray') return true;
  if (mode === 'paced_burst') return tick % cfg.burstPeriodTicks === 0 && g.state.fireCooldown <= FIXED_DT;
  if (g.state.fireCooldown > FIXED_DT) return false;
  if (volley.hitsBarbette || volley.hitsGen || volley.hitsCore) return true;
  return !dodgingBoa && mode !== 'sniper' && aimErr < cfg.bossFireCone;
}

function adjustBossAimX(b, tgt, shipPos, bolt, tick, cfg, tx) {
  if (b.isSerpentine) return tx;
  let out = clamp(tx + (tgt?.vantageOff ? Math.sin(tick * 0.085) * 4.5 : Math.sin(tick * 0.045) * 1.4), -23, 23);
  if (bolt.threat && cfg.sidestepBolts) out = clamp(out + (shipPos.x >= bolt.px ? 6.5 : -6.5), -23, 23);
  return out;
}

function computeBossSafePos(b, tgt, shipPos, bolt, tick, cfg) {
  const tx = adjustBossAimX(b, tgt, shipPos, bolt, tick, cfg, dodgeBossBeam(b, shipPos, tgt ? tgt.x : 0));
  const ty = tgt ? tgt.y : 10;
  const pos = dodgeBoaBody(b, shipPos, tx, ty, tick);
  const safe = { x: clamp(pos.x, -23.5, 23.5), y: clamp(pos.y, 2.5, 20.0) };
  const beamDodge = Boolean(
    b.isSerpentine && b.beamGroup && (b.beamState === 'FIRE' || (b.beamState === 'CHARGE' && b.beamTimer < 0.68))
  );
  const dodgingBoa = Boolean(
    beamDodge || (b.isSerpentine && tgt && (Math.abs(safe.x - tgt.x) > 4.0 || Math.abs(safe.y - tgt.y) > 4.0))
  );
  return { safe, dodgingBoa };
}

function resolveBossRoll(b, shipPos, bolt, beamActive, cfg) {
  const maxTHit = b.isSerpentine && cfg.boaRollMaxTHit ? cfg.boaRollMaxTHit : cfg.rollMaxTHit;
  if (!bolt.threat || bolt.tHit > maxTHit) return 0;
  return beamActive ? -escapeSide(b.beamTarget.x, shipPos.x) : bolt.rollDir;
}

function countTargetBarbettes(b, cfg) {
  if (cfg.huntBarbettes === 'front' && b.isSerpentine) return b.barbettes[0]?.alive ? 1 : 0;
  const doBarbs =
    cfg.huntBarbettes === true ||
    ((cfg.huntBarbettes === 'static' || cfg.huntBarbettes === 'front') && !b.isSerpentine);
  return doBarbs ? countAliveBarbettes(b) : 0;
}

function buildBossReasons(bolt, beamActive, dodgingBoa, guardCore, tgt) {
  let reasons = 0;
  if (bolt.threat) reasons |= DECISION_FLAG.DODGE_BOLT;
  if (beamActive) reasons |= DECISION_FLAG.DODGE_BEAM;
  if (dodgingBoa) reasons |= DECISION_FLAG.DODGE_BOA;
  if (guardCore) reasons |= DECISION_FLAG.GUARD_CORE;
  if (tgt?.vantageOff) reasons |= DECISION_FLAG.VANTAGE_OFFSET;
  return reasons;
}

function decideBossStep(g, tick, seenAt, reactTicks, cfg, prevBossPos) {
  const b = getActiveBoss(g);
  b.root.updateMatrixWorld(true);
  const rawTgt = pickBossTargetForRank(g, b, cfg);
  const tgt = b.isSerpentine ? leadBoaTarget(rawTgt, prevBossPos, cfg.boaLeadScale ?? 0.35) : rawTgt;
  const bolt = detectIncomingBolt(g, tick, seenAt, reactTicks, cfg);
  const mode = resolveAccuracyMode(g, cfg);
  const { safe, dodgingBoa } = computeBossSafePos(b, tgt, g.kin.shipPos, bolt, tick, cfg);
  const zRef = tgt ? tgt.z : -58;
  const { rawSx, rawSy, aimErr } = b.isSerpentine
    ? computeBoaReticleStick(g.kin, safe.x, safe.y, zRef, dodgingBoa, cfg)
    : computeDesiredStick(g.kin, safe.x, safe.y, zRef, 0.2, cfg);

  const volley = probeBossLaserVolley(g, b);
  const leadDx = b.isSerpentine && tgt?.rawX !== undefined ? tgt.x - tgt.rawX : 0;
  const leadDy = b.isSerpentine && tgt?.rawY !== undefined ? tgt.y - tgt.rawY : 0;
  const leadVolley = leadDx || leadDy ? probeBossLaserVolley(g, b, leadDx, leadDy) : volley;
  const barbettesLeft = countTargetBarbettes(b, cfg);
  const coreRisk =
    barbettesLeft > 0 && b.subPhase === 'B' && (volley.hitsCore || (b.coreHp < 110 && !volley.hitsBarbette));
  const wantFire = decideBossFire(
    g,
    b,
    tgt,
    volley,
    leadVolley,
    mode,
    aimErr,
    dodgingBoa,
    barbettesLeft,
    coreRisk,
    tick,
    cfg
  );
  const wantLock = canLaunchBossHoming(g, b, tgt, barbettesLeft, aimErr, cfg);
  const beamActive = Boolean(
    b.beamGroup && (b.beamState === 'FIRE' || (b.beamState === 'CHARGE' && b.beamTimer < 1.0))
  );
  const rollDir = resolveBossRoll(b, g.kin.shipPos, bolt, beamActive, cfg);
  const guardCore = barbettesLeft > 0 && b.subPhase === 'B' && (volley.hitsCore || coreRisk);

  return {
    rawSx,
    rawSy,
    wantFire,
    wantBrake: false,
    wantLock,
    wantBomb: false,
    rollDir,
    decision: {
      branch: BOSS_KIND_BRANCH[tgt?.kind] ?? DECISION_BRANCH.TRANSITION,
      target: tgt?.id || 'boss',
      hp: tgt?.hp ?? -1,
      aimX: safe.x,
      aimY: safe.y,
      reasons: buildBossReasons(bolt, beamActive, dodgingBoa, guardCore, tgt),
    },
  };
}

const BASE_RANK_CFG = Object.freeze({
  kpX: 0.26,
  kdX: 0.025,
  kpY: 0.29,
  kdY: 0.027,
  aimComp: 0.36,
  leadMul: 0.98,
  travelWeight: 0.85,
  jitterDeadband: 0.12,
  nearZMin: 54,
  nearZSec: 0.78,
  farZMin: 86,
  farZSec: 1.15,
  obsPadX: 4.1,
  obsPadY: 1.9,
  enemyAvoidZ: -38,
  minTargetZ: -4.0,
  cruiseX: 0,
  cruiseAlt: 8.0,
  brakeOnHazard: true,
  brakeOnEnemy: false,
  alwaysBrakeCorridor: false,
  avoidBoltsInGrid: true,
  boltBoxPadX: 4.6,
  boltBoxPadY: 3.2,
  boltMinZ: -74,
  boltMaxTHit: 0.62,
  boltDodgeRadius: 5.5,
  rollMaxTHit: 0.37,
  rollMaxDist: 4.0,
  sidestepBolts: true,
  ringPolicy: 'all',
  huntBarbettes: true,
  boaKp: 0.075,
  boaPull: 0.06,
  boaFireCone: 0,
  maxHomingRatio: null,
  minLaserBeforeHoming: 4,
  selectiveHoming: false,
  skipOverkillTargets: true,
  strictLaserDrift: true,
  leadFireCone: 0,
  urgentExitSec: 1.15,
  closeFireZ: 0,
  firePolicy: 'sniper',
  corridorFireCone: 5.5,
  bossFireCone: 4.5,
  burstPeriodTicks: 14,
  accBand: null,
  maxKillRatio: null,
  targetBombs: 0,
});

/** Pre-tuned human-constrained legacy-aligned combat pilot profiles targeting every rank (S+, S, A, B, C). */
export const RANK_PILOT_PROFILES = Object.freeze({
  'S+': Object.freeze({
    ...BASE_RANK_CFG,
    name: 'rank_s_plus_legend',
    targetRank: 'S+',
    ringPolicy: 'all',
    ringMarginSec: 1.22,
    huntBarbettes: true,
    bossUseLock: 'boa_phase_b',
    bossLockAimMin: 0,
    kpX: 0.25,
    kpY: 0.28,
    nearZMin: 60,
    nearZSec: 0.9,
    farZMin: 94,
    farZSec: 1.28,
    obsPadX: 4.5,
    obsPadY: 2.0,
    enemyAvoidZ: -28,
    leadMul: 0.98,
    leadMulY: 0.98,
    interceptLeadScale: 0.95,
    travelWeight: 0.85,
    jitterDeadband: 0.08,
    aimComp: 0.34,
    leadFireCone: 3.2,
    urgentExitSec: 1.15,
    closeFireZ: -28,
    corridorFireCone: 5.4,
    alwaysBrakeCorridor: false,
    brakeOnEnemy: false,
    brakeWave0: false,
    brakeOnHazard: false,
    strictLaserDrift: false,
    selectiveHoming: true,
    boaKp: 0.075,
    boaPull: 0.058,
    boaLeadScale: 0.95,
    boaBarbCone: 4.2,
    boaFireCone: 4.5,
    boaRollMaxTHit: 0.36,
    boltDodgeRadius: 5.4,
    perLevel: {
      2: {
        aimComp: 0.4,
        leadMul: 1.05,
        leadMulY: 1.05,
        selectiveHoming: false,
        brakeWave0: true,
        brakeOnEscape: false,
        ringMarginSec: 0.64,
        overkillMinZ: -45,
      },
      3: {
        boltDodgeRadius: 4.0,
        aimComp: 0.38,
        leadMul: 1.02,
        leadMulY: 1.02,
        selectiveHoming: false,
        brakeOnEscape: false,
        avoidBoltsInGrid: false,
        ringMarginSec: 1.05,
        overkillMinZ: -45,
      },
    },
    firePolicy: 'sniper',
    targetBombs: 0,
  }),
  S: Object.freeze({
    ...BASE_RANK_CFG,
    name: 'rank_s_star_ace',
    targetRank: 'S',
    ringPolicy: 'upgrade_and_heal',
    ringMarginSec: 0.75,
    huntBarbettes: false,
    corridorUseLock: true,
    selectiveHoming: true,
    bossUseLock: 'boa_phase_b',
    bossLockAimMin: 0,
    kpX: 0.25,
    kpY: 0.28,
    nearZMin: 60,
    nearZSec: 0.9,
    farZMin: 94,
    farZSec: 1.28,
    obsPadX: 4.5,
    obsPadY: 2.0,
    enemyAvoidZ: -28,
    jitterDeadband: 0.08,
    aimComp: 0.34,
    alwaysBrakeCorridor: false,
    brakeOnEnemy: false,
    brakeOnHazard: false,
    boostInCruise: false,
    strictLaserDrift: false,
    leadFireCone: 3.5,
    closeFireZ: -32,
    corridorFireCone: 5.5,
    boaKp: 0.085,
    boaPull: 0.068,
    boaLeadScale: 0.95,
    boaFireCone: 4.8,
    boaRollMaxTHit: 0.36,
    perLevel: {
      3: { boltDodgeRadius: 4.0 },
    },
    firePolicy: 'sniper',
    maxKillRatio: 0.93,
    targetBombs: 0,
  }),
  A: Object.freeze({
    ...BASE_RANK_CFG,
    name: 'rank_a_ace',
    targetRank: 'A',
    ringPolicy: 'upgrade_and_heal',
    ringMarginSec: 0.75,
    huntBarbettes: false,
    corridorUseLock: true,
    selectiveHoming: true,
    bossUseLock: false,
    obsPadX: 4.5,
    obsPadY: 2.0,
    enemyAvoidZ: -28,
    alwaysBrakeCorridor: false,
    brakeOnEnemy: false,
    brakeOnHazard: false,
    boostInCruise: true,
    strictLaserDrift: false,
    firePolicy: 'tactical',
    corridorFireCone: 7.2,
    bossFireCone: 5.5,
    boaKp: 0.085,
    boaPull: 0.068,
    boaLeadScale: 0.95,
    boaFireCone: 6.2,
    boaRollMaxTHit: 0.36,
    perLevel: {
      3: { boltDodgeRadius: 4.0 },
    },
    burstPeriodTicks: 14,
    accBand: [44, 51],
    maxKillRatio: 0.78,
    targetBombs: 1,
  }),
  B: Object.freeze({
    ...BASE_RANK_CFG,
    name: 'rank_b_veteran',
    targetRank: 'B',
    ringPolicy: 'all',
    ringMarginSec: 0.75,
    huntBarbettes: false,
    corridorUseLock: 'heavy_only',
    bossUseLock: false,
    obsPadX: 4.5,
    obsPadY: 2.0,
    enemyAvoidZ: -26,
    alwaysBrakeCorridor: false,
    brakeOnEnemy: false,
    brakeOnHazard: false,
    boostInCruise: true,
    strictLaserDrift: false,
    firePolicy: 'tactical',
    corridorFireCone: 10.5,
    bossFireCone: 7.5,
    boaKp: 0.085,
    boaPull: 0.068,
    boaLeadScale: 0.95,
    boaFireCone: 7.5,
    boaRollMaxTHit: 0.36,
    perLevel: {
      3: { boltDodgeRadius: 4.0 },
    },
    burstPeriodTicks: 9,
    accBand: [29, 36],
    maxKillRatio: 0.65,
    targetBombs: 2,
  }),
  C: Object.freeze({
    ...BASE_RANK_CFG,
    name: 'rank_c_pilot',
    targetRank: 'C',
    ringPolicy: 'all',
    ringMarginSec: 0.75,
    huntBarbettes: false,
    corridorUseLock: false,
    bossUseLock: false,
    obsPadX: 4.5,
    obsPadY: 2.0,
    enemyAvoidZ: -26,
    alwaysBrakeCorridor: false,
    brakeOnEnemy: false,
    brakeOnHazard: false,
    boostInCruise: true,
    strictLaserDrift: false,
    firePolicy: 'spray',
    corridorFireCone: 18.0,
    bossFireCone: 14.0,
    boaKp: 0.085,
    boaPull: 0.068,
    boaLeadScale: 0.95,
    boaFireCone: 14.0,
    boaRollMaxTHit: 0.36,
    perLevel: {
      3: { boltDodgeRadius: 4.0 },
    },
    accBand: [14, 22],
    targetBombs: 3,
  }),
});

function packActionFlags(act, caps, lockHeld, rollDir, cfg, tracker, tick) {
  let flags = 0;
  if (act.wantFire && caps.canFire) flags |= REPLAY_FLAG.FIRE;
  if (act.wantBoost && caps.phase === 1) flags |= REPLAY_FLAG.BOOST;
  if (act.wantBrake && caps.phase === 1) flags |= REPLAY_FLAG.BRAKE;
  if (lockHeld) flags |= REPLAY_FLAG.LOCK;
  if (rollDir > 0) flags |= REPLAY_FLAG.ROLL_L;
  else if (rollDir < 0) flags |= REPLAY_FLAG.ROLL_R;
  if (act.wantBomb && tracker.bombsUsed < cfg.targetBombs) {
    flags |= REPLAY_FLAG.BOMB;
    tracker.bombsUsed++;
    tracker.lastBombTick = tick;
  }
  return flags;
}

/**
 * Stateful human-constrained rank pilot producing legal `{ sx, sy, flags, decision }` frames.
 */
export function createRankPilot(cfgOverride = {}, profile = DEFAULT_HUMAN_PROFILE) {
  const cfg = { ...BASE_RANK_CFG, ...cfgOverride };
  const motor = createHumanMotor(profile);
  const reactTicks = Math.max(1, Math.round(profile.reactionMs / 1000 / (profile.fixedDt || FIXED_DT)));
  const seenAt = new Map();
  const velHist = new Map();
  const prevBossPos = new Map();
  const tracker = { bombsUsed: 0, lastBombTick: -999, prevSafe: null, lastSx: 0, lastSy: 0 };

  function dampStickJitter(raw, prev, bypass) {
    if (bypass || cfg.jitterDeadband <= 0) return raw;
    return Math.abs(raw - prev) < cfg.jitterDeadband ? prev : raw;
  }

  function stepFrame(g, tick) {
    const caps = getStateCaps(g.state.fsm.current);
    const activeCfg = cfg.perLevel?.[g.state.level] ? { ...cfg, ...cfg.perLevel[g.state.level] } : cfg;
    const act =
      caps.phase === 2 && caps.bossVulnerable
        ? decideBossStep(g, tick, seenAt, reactTicks, activeCfg, prevBossPos)
        : decideCorridorStep(g, tick, seenAt, velHist, reactTicks, activeCfg, tracker);

    const bypass = (act.decision.reasons & URGENT_REASON_MASK) !== 0 || caps.phase === 2;
    const { sx, sy } = motor.stepStick(
      dampStickJitter(act.rawSx, tracker.lastSx, bypass),
      dampStickJitter(act.rawSy, tracker.lastSy, bypass),
      tick
    );
    tracker.lastSx = sx;
    tracker.lastSy = sy;
    const lockHeld = motor.resolveLock(act.wantLock && caps.canLock && !g.state.lockedTarget, caps.canLock, tick);
    const rollDir = caps.canRoll ? motor.resolveRoll(act.rollDir, tick) : 0;
    const flags = packActionFlags(act, caps, lockHeld, rollDir, cfg, tracker, tick);

    const decision = act.decision;
    if (!caps.canFire && caps.phase !== 2) decision.branch = DECISION_BRANCH.TRANSITION;
    if (Math.hypot(act.rawSx - sx, act.rawSy - sy) > 0.12) decision.reasons |= DECISION_FLAG.MOTOR_CLAMP;
    return { sx, sy, flags, decision };
  }

  return { stepFrame };
}
