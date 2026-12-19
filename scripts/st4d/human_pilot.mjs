/**
 * Predictive human-constrained autopilot for Iron Bastion (Sectors 1, 2, 3 + Bosses).
 *
 * Strictly obeys human motor limits (200ms reaction latency, stick slew-rate <= 6.0/s,
 * reversal rate <= 3.5 Hz, lock hold >= 0.25s, roll gap >= 0.60s) and interacts exclusively
 * through legal player input channels (zero god-mode, zero state mutation).
 */
import * as THREE from 'three';
import { FIXED_DT, clamp } from '../../src/core/math.js';
import { getStateCaps } from '../../src/core/gameFsm.js';
import { REPLAY_FLAG, DEFAULT_HUMAN_PROFILE } from '../../src/core/replay.js';
import { DECISION_BRANCH, DECISION_FLAG } from '../../src/core/analysisTrace.js';
import { ARWING_ANCHORS, ARWING_SCALE } from '../../src/core/worldSpecs.js';
import { isObstacleReachable } from '../../src/physics/sceneryHitboxSpecs.js';
import { SHIP_HITBOX, forEachObstacleHitbox } from '../../src/physics/geometry.js';

const _vPos = new THREE.Vector3();
const _vOff = new THREE.Vector3();
const _qShip = new THREE.Quaternion();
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

function stepAxisWithReversalCap(axis, curVal, desiredDelta, tick, maxRevInSec) {
  if (Math.abs(desiredDelta) < 1e-4) return curVal;
  const nextDir = desiredDelta > 0 ? 1 : -1;
  while (axis.revTicks.length > 0 && tick - axis.revTicks[0] >= 60) axis.revTicks.shift();
  if (axis.dir !== 0 && nextDir !== axis.dir) {
    if (axis.revTicks.length >= maxRevInSec) return curVal;
    axis.revTicks.push(tick);
  }
  axis.dir = nextDir;
  return clamp(curVal + desiredDelta, -1, 1);
}

/**
 * Enforces human motor physics on stick & discrete buttons so every emitted frame
 * satisfies `validateHumanReplay` by construction (with quantization margin).
 */
export function createHumanMotor(profile = DEFAULT_HUMAN_PROFILE) {
  const dt = profile.fixedDt || FIXED_DT;
  const maxStep = profile.maxStickRate * 0.84 * dt;
  const maxRev = Math.max(1, Math.floor(profile.maxReversalHz) - 1);
  const minLockTicks = Math.ceil(profile.minLockHoldSec / dt) + 2;
  const minRollGapTicks = Math.ceil(profile.minRollGapSec / dt) + 2;

  const axX = { dir: 0, revTicks: [] };
  const axY = { dir: 0, revTicks: [] };
  let sx = 0;
  let sy = 0;
  let lockOn = false;
  let lockStartTick = -999;
  let lastRollTick = -999;

  function stepStick(targetSx, targetSy, tick) {
    let dx = clamp(targetSx, -1, 1) - sx;
    let dy = clamp(targetSy, -1, 1) - sy;
    const len = Math.hypot(dx, dy);
    if (len > maxStep) {
      const k = maxStep / len;
      dx *= k;
      dy *= k;
    }
    sx = stepAxisWithReversalCap(axX, sx, dx, tick, maxRev);
    sy = stepAxisWithReversalCap(axY, sy, dy, tick, maxRev);
    return { sx, sy };
  }

  function resolveLock(wantLock, canStartLock, tick) {
    if (lockOn) {
      if (!wantLock && tick - lockStartTick >= minLockTicks) lockOn = false;
      return lockOn;
    }
    if (wantLock && canStartLock) {
      lockOn = true;
      lockStartTick = tick;
    }
    return lockOn;
  }

  function resolveRoll(rollDir, tick) {
    if (rollDir === 0 || tick - lastRollTick < minRollGapTicks) return 0;
    lastRollTick = tick;
    return rollDir > 0 ? 1 : -1;
  }

  return { stepStick, resolveLock, resolveRoll };
}

function getActiveScenery(g) {
  if (g.state.level === 3) return g.jungleSceneryList;
  if (g.state.level === 2) return g.canyonSceneryList;
  return g.sceneryList;
}

function collectCorridorHazards(g, cfg) {
  if (g.state.phase !== 1) return [];
  const list = getActiveScenery(g);
  const lookZ = -Math.max(34, g.state.worldSpeed * (cfg.obsLookSec ?? 0.48));
  const padX = cfg.obsPadX ?? SHIP_HITBOX.hx + 0.55;
  const padY = cfg.obsPadY ?? SHIP_HITBOX.hy + 1.05;
  const lookPad = cfg.obsLookPad ?? 18;
  const frontZ = cfg.obsFrontZ ?? 20;
  const boxes = [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s.inScreen || s.currPos.z < lookZ - lookPad || s.currPos.z > frontZ) continue;
    if (!isObstacleReachable(s)) continue;
    forEachObstacleHitbox(s, (cx, cy, cz, hx, hy, hz, _dmg, rotY = 0) => {
      const ex = rotY ? hx * Math.abs(Math.cos(rotY)) + hz * Math.abs(Math.sin(rotY)) : hx;
      const ez = rotY ? hx * Math.abs(Math.sin(rotY)) + hz * Math.abs(Math.cos(rotY)) : hz;
      if (cz + ez < lookZ || cz - ez > 5.2) return;
      boxes.push({ cx, cy, hx: ex + padX, hy: hy + padY });
    });
  }
  for (const pool of g.arenas.enemyPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      if (e.dying || e.fleeing || e.currPos.z < -16 || e.currPos.z > 4) continue;
      boxes.push({ cx: e.currPos.x, cy: e.currPos.y, hx: e.radius * 0.65 + 2.8, hy: e.radius * 0.55 + 1.8 });
    }
  }
  return boxes;
}

function isPointSafe(x, y, boxes) {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (Math.abs(x - b.cx) < b.hx && Math.abs(y - b.cy) < b.hy) return false;
  }
  return true;
}

function isSegmentSafe(x0, y0, x1, y1, boxes) {
  for (let k = 1; k <= 8; k++) {
    const u = k * 0.125;
    if (!isPointSafe(x0 + (x1 - x0) * u, y0 + (y1 - y0) * u, boxes)) return false;
  }
  return true;
}

function scoreSafeCandidate(cx, cy, clampedX, clampedY, shipPos, shipSafe, boxes, requireSegment) {
  if (!isPointSafe(cx, cy, boxes)) return Infinity;
  if (requireSegment && shipSafe && !isSegmentSafe(shipPos.x, shipPos.y, cx, cy, boxes)) return Infinity;
  const dShip = Math.hypot(cx - shipPos.x, cy - shipPos.y);
  const dGoal = Math.hypot(cx - clampedX, (cy - clampedY) * 1.15);
  return shipSafe ? dGoal + dShip * 0.35 : dShip + dGoal * 0.15;
}

function findBestSafePoint(
  clampedX,
  clampedY,
  shipPos,
  minY,
  maxY,
  boxes,
  requireSegment,
  stepX = 3.5,
  stepY = 2.4
) {
  let best = null;
  let bestCost = Infinity;
  const shipSafe = isPointSafe(shipPos.x, shipPos.y, boxes);
  const minX = stepX < 3 ? -22.5 : -22;
  const maxX = stepX < 3 ? 22.5 : 22;
  for (let cx = minX; cx <= maxX; cx += stepX) {
    for (let cy = minY; cy <= maxY; cy += stepY) {
      const cost = scoreSafeCandidate(cx, cy, clampedX, clampedY, shipPos, shipSafe, boxes, requireSegment);
      if (cost < bestCost) {
        bestCost = cost;
        best = { x: cx, y: cy };
      }
    }
  }
  return best;
}

function avoidCorridorHazards(tx, ty, shipPos, floorY, boxes, cfg) {
  const minY = floorY + 2.4;
  const maxY = floorY + 19.6;
  const clampedX = clamp(tx, -23.5, 23.5);
  const clampedY = clamp(ty, minY, maxY);
  if (boxes.length === 0) return { x: clampedX, y: clampedY };
  if (isPointSafe(shipPos.x, shipPos.y, boxes) && isSegmentSafe(shipPos.x, shipPos.y, clampedX, clampedY, boxes)) {
    return { x: clampedX, y: clampedY };
  }
  const sx = cfg?.gridStepX ?? 3.5;
  const sy = cfg?.gridStepY ?? 2.4;
  return (
    findBestSafePoint(clampedX, clampedY, shipPos, minY, maxY, boxes, true, sx, sy) ||
    findBestSafePoint(clampedX, clampedY, shipPos, minY, maxY, boxes, false, sx, sy) || {
      x: clampedX,
      y: clampedY,
    }
  );
}

function findUrgentRing(g, shipPos) {
  let best = null;
  let bestTime = Infinity;
  const spd = Math.max(30, g.state.worldSpeed);
  for (const pool of g.arenas.ringPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const r = pool.slots[pool.activeIndices[i]];
      if (r.currPos.z > 2.0 || r.currPos.z < -160) continue;
      const tCross = Math.max(0.01, -r.currPos.z / spd);
      const tMove = Math.max(Math.abs(r.currPos.x - shipPos.x) / 20, Math.abs(r.currPos.y - shipPos.y) / 14);
      if (tCross <= tMove + 1.45 && tCross < bestTime) {
        bestTime = tCross;
        best = { x: r.currPos.x, y: r.currPos.y, z: r.currPos.z, tCross, tMove };
      }
    }
  }
  return best;
}

function predictEnemyIntercept(e, leadMul = 1.0) {
  const vx = (e.currPos.x - e.prevPos.x) / FIXED_DT;
  const vy = (e.currPos.y - e.prevPos.y) / FIXED_DT;
  const vz = Math.max(15, (e.currPos.z - e.prevPos.z) / FIXED_DT);
  const distZ = Math.max(2, -e.currPos.z - 2.0);
  const tof = clamp((distZ / (198 + vz)) * leadMul, 0, 0.72);
  const floorY = e.floorY || 0;
  const rawY = e.currPos.y + vy * tof;
  // Surface enemies sit below ship floor (y < 2.2); bias target slightly low so ship aims downward
  const aimY = rawY < floorY + 2.0 ? floorY + 1.4 : clamp(rawY, floorY + 2.2, floorY + 20.0);
  return {
    x: clamp(e.currPos.x + vx * tof, -24.5, 24.5),
    y: aimY,
    z: e.currPos.z + vz * tof,
    tExit: Math.max(0.05, (-e.currPos.z - 3) / vz),
    isSurface: rawY < floorY + 2.0,
  };
}

function evalCorridorCandidate(e, shipPos, tick, seenAt, reactTicks, cfg, nearBossApproach) {
  if (e.dying || e.fleeing || !e.inScreen || e.currPos.z > -3.5) return null;
  const key = `${e.kind}:${e.poolIdx}:${e.genId}`;
  if (!seenAt.has(key)) seenAt.set(key, tick);
  if (tick - seenAt.get(key) < reactTicks) return null;

  const pred = predictEnemyIntercept(e, cfg.leadMul);
  const alignErr = Math.hypot(pred.x - shipPos.x, pred.y - shipPos.y);
  const escape = (e.currPos.z > cfg.bombZ && alignErr > cfg.bombErr) || (nearBossApproach && e.currPos.z > -150);
  const travel = Math.max(Math.abs(pred.x - shipPos.x) / 25, Math.abs(pred.y - shipPos.y) / 18.5);
  const score = pred.tExit - travel * cfg.travelWeight - (e.hp > 48 ? cfg.heavyBias : 0);
  return { e, pred, escape, score };
}

function findBestCorridorEnemy(g, tick, seenAt, reactTicks, cfg) {
  const shipPos = g.kin.shipPos;
  let best = null;
  let bestScore = Infinity;
  let dangerEscape = false;
  const nearBossApproach = g.state.phaseTimer >= g.state.phase1Duration - 3.6;

  for (const pool of g.arenas.enemyPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const cand = evalCorridorCandidate(
        pool.slots[pool.activeIndices[i]],
        shipPos,
        tick,
        seenAt,
        reactTicks,
        cfg,
        nearBossApproach
      );
      if (!cand) continue;
      if (cand.escape) dangerEscape = true;
      if (cand.score < bestScore) {
        bestScore = cand.score;
        best = cand;
      }
    }
  }
  return { best, dangerEscape };
}

function evalBoltThreat(p, sx, sy, vx, vy, tick, seenAt, reactTicks, minZ, maxTHit, inBoa, inCorridor) {
  if (p.fromPlayer || p.isRicochet || p.currPos.z > -1.5 || p.currPos.z < minZ) return null;
  const key = `p:${p.poolIdx}:${p.genId}`;
  if (!seenAt.has(key)) seenAt.set(key, tick);
  if (tick - seenAt.get(key) < reactTicks) return null;
  const tHit = -p.currPos.z / Math.max(10, p.vel.z);
  if (tHit <= 0 || tHit > maxTHit) return null;
  const px = p.currPos.x + p.vel.x * tHit;
  const py = p.currPos.y + p.vel.y * tHit;
  const dNow = Math.hypot(px - sx, py - sy);
  const dPred =
    inBoa || inCorridor
      ? Math.hypot(px - (sx + vx * Math.min(tHit, 0.3)), py - (sy + vy * Math.min(tHit, 0.3)))
      : dNow;
  const rad = inCorridor ? 5.2 : inBoa ? 5.6 : 4.0;
  if (Math.min(dNow, dPred) >= rad) return null;
  return { threat: true, rollDir: sx >= px ? -1 : 1, px, py };
}

function detectIncomingBolt(g, tick, seenAt, reactTicks) {
  const pool = g.arenas.projectilePool;
  const sx = g.kin.shipPos.x;
  const sy = g.kin.shipPos.y;
  const vx = g.kin.shipVel.x;
  const vy = g.kin.shipVel.y;
  const inCorridor = g.state.phase === 1;
  const inBoa = g.state.phase === 2 && g.state.level === 3;
  const minZ = inBoa ? -68 : -42;
  const maxTHit = inBoa ? 0.24 : 0.58;
  for (let i = 0; i < pool.activeCount; i++) {
    const hit = evalBoltThreat(
      pool.slots[pool.activeIndices[i]],
      sx,
      sy,
      vx,
      vy,
      tick,
      seenAt,
      reactTicks,
      minZ,
      maxTHit,
      inBoa,
      inCorridor
    );
    if (hit) return hit;
  }
  return { threat: false, rollDir: 0, px: 0, py: 0 };
}

function getActiveBoss(g) {
  if (g.state.level === 3) return g.boaBoss;
  if (g.state.level === 2) return g.canyonBoss;
  return g.boss;
}

function countAliveBarbettes(b) {
  let n = 0;
  for (let i = 0; i < b.barbettes.length; i++) if (b.barbettes[i].alive) n++;
  return n;
}

function leadBoaTarget(tgt, prevBossPos) {
  if (!tgt) return null;
  const prev = prevBossPos.get(tgt.id);
  if (!prev) {
    prevBossPos.set(tgt.id, { x: tgt.x, y: tgt.y, vx: 0, vy: 0 });
    return tgt;
  }
  const instVx = clamp((tgt.x - prev.x) / FIXED_DT, -32, 32);
  const instVy = clamp((tgt.y - prev.y) / FIXED_DT, -24, 24);
  const vx = prev.vx * 0.6 + instVx * 0.4;
  const vy = prev.vy * 0.6 + instVy * 0.4;
  prevBossPos.set(tgt.id, { x: tgt.x, y: tgt.y, vx, vy });
  const tof = clamp(Math.abs(tgt.z || 58) / 198, 0.05, 0.38);
  return {
    ...tgt,
    x: clamp(tgt.x + vx * tof, -23.0, 23.0),
    y: clamp(tgt.y + vy * tof, 2.5, 20.0),
    rawX: tgt.x,
    rawY: tgt.y,
  };
}

const BARB_Y_OFF = { 1: 1.05, 2: 0.25, 3: -0.2 };
const VANTAGE_DX_STATIC = [0, -5, 5, -10, 10, -16, 16];

function hasObliqueShotFrom(g, b, sx, sy, tx, ty, tz, expectedKind, expectedRef) {
  _vDir.set(tx - sx, ty - sy, tz).normalize();
  _rayBolt.prevPos.set(sx, sy, -2.5);
  _rayBolt.currPos.set(sx, sy, -2.5).addScaledVector(_vDir, 150);
  if (!g.sim.physicsEngine.raycastPlayerBoltBoss(_rayBolt, b, _bossRayHit)) return false;
  return _bossRayHit.kind === expectedKind && (!expectedRef || _bossRayHit.targetRef === expectedRef);
}

function findClearBossVantage(g, b, tx, ty, tz, expectedKind, expectedRef) {
  const sy = clamp(ty, 2.5, 20.0);
  if (b.isSerpentine) {
    return { x: clamp(tx, -23.0, 23.0), y: sy, clear: true };
  }
  for (let i = 0; i < VANTAGE_DX_STATIC.length; i++) {
    const sx = clamp(tx + VANTAGE_DX_STATIC[i], -19.5, 19.5);
    if (hasObliqueShotFrom(g, b, sx, sy, tx, ty, tz, expectedKind, expectedRef)) {
      return { x: sx, y: sy, clear: true };
    }
  }
  return { x: clamp(tx, -19.5, 19.5), y: sy, clear: false };
}

function pickLowestHpBarbette(g, b, lvl) {
  let bestBar = null;
  let bestKey = Infinity;
  const yOff = BARB_Y_OFF[lvl] ?? 0.25;
  for (let i = 0; i < b.barbettes.length; i++) {
    const bar = b.barbettes[i];
    if (!bar.alive) continue;
    bar.group.getWorldPosition(_vPos);
    const ty = _vPos.y + yOff;
    if (b.isSerpentine) {
      const key = bar.hp * 100 + (b.barbettes.length - 1 - i);
      if (key < bestKey) {
        bestKey = key;
        bestBar = {
          id: `b${i}`,
          x: clamp(_vPos.x, -23.0, 23.0),
          y: clamp(ty, 2.5, 20.0),
          z: _vPos.z,
          hp: bar.hp,
          kind: 'barbette',
        };
      }
      continue;
    }
    const v = findClearBossVantage(g, b, _vPos.x, ty, _vPos.z, 'barbette', bar);
    const key = (v.clear ? 0 : 50000) + bar.hp * 100 + i;
    if (key < bestKey) {
      bestKey = key;
      bestBar = {
        id: `b${i}`,
        x: v.x,
        y: v.y,
        z: _vPos.z,
        rawX: _vPos.x,
        hp: bar.hp,
        vantageOff: Math.abs(v.x - _vPos.x) > 2.0,
        kind: 'barbette',
        clear: v.clear,
      };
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

function pickBossTarget(g, b) {
  if (g.state.level === 1 && b.shieldGens[2]?.alive) {
    (b.shieldGens[2].dome || b.shieldGens[2].group).getWorldPosition(_vPos);
    return { id: 'g2', x: _vPos.x, y: _vPos.y + 1.05, z: _vPos.z, hp: b.shieldGens[2].hp, kind: 'gen' };
  }
  const bestBar = pickLowestHpBarbette(g, b, g.state.level);
  if (bestBar) return bestBar;
  if (b.subPhase === 'A') return pickFirstAliveGen(g, b, g.state.level);
  if (b.subPhase === 'B') {
    b.bridgeCoreGroup.getWorldPosition(_vPos);
    return { id: 'core', x: _vPos.x, y: _vPos.y, z: _vPos.z, hp: b.coreHp, kind: 'core' };
  }
  return null;
}

const PROBE_OFFSETS = [
  new THREE.Vector3(
    ARWING_ANCHORS.muzzleCenter[0] * ARWING_SCALE,
    ARWING_ANCHORS.muzzleCenter[1] * ARWING_SCALE,
    ARWING_ANCHORS.muzzleCenter[2] * ARWING_SCALE
  ),
  new THREE.Vector3(
    -ARWING_ANCHORS.muzzleWing[0] * ARWING_SCALE,
    ARWING_ANCHORS.muzzleWing[1] * ARWING_SCALE,
    ARWING_ANCHORS.muzzleWing[2] * ARWING_SCALE
  ),
  new THREE.Vector3(
    ARWING_ANCHORS.muzzleWing[0] * ARWING_SCALE,
    ARWING_ANCHORS.muzzleWing[1] * ARWING_SCALE,
    ARWING_ANCHORS.muzzleWing[2] * ARWING_SCALE
  ),
];

function probeBossVolley(g, b) {
  _euler.set(g.kin.aimPitch, g.kin.aimYaw, 0, 'YXZ');
  _vDir.copy(_negZ).applyEuler(_euler).normalize();
  _qShip.copy(g.kin.currAttitudeQuat).multiply(g.kin.currRollQuat);
  const count = g.state.weaponTier >= 3 ? 3 : g.state.weaponTier === 2 ? 2 : 1;
  let hitsBarbette = false;
  let hitsGen = false;
  let hitsCore = false;
  let hitsBoss = false;
  for (let i = 0; i < count; i++) {
    const off = count === 2 ? PROBE_OFFSETS[i + 1] : PROBE_OFFSETS[i];
    _vOff.copy(off).applyQuaternion(_qShip);
    _rayBolt.prevPos.copy(g.kin.shipPos).add(_vOff);
    _rayBolt.currPos.copy(_rayBolt.prevPos).addScaledVector(_vDir, 150);
    if (!g.sim.physicsEngine.raycastPlayerBoltBoss(_rayBolt, b, _bossRayHit)) continue;
    hitsBoss = true;
    if (_bossRayHit.kind === 'barbette') hitsBarbette = true;
    else if (_bossRayHit.kind === 'shield_gen') hitsGen = true;
    else if (_bossRayHit.kind === 'core') hitsCore = true;
  }
  return { hitsBarbette, hitsGen, hitsCore, hitsBoss };
}

function dodgeBossBeam(b, shipPos, x) {
  if (!b.beamGroup) return x;
  const active = b.beamState === 'FIRE' || (b.beamState === 'CHARGE' && b.beamTimer < 0.85);
  if (!active || (Math.abs(x - b.beamTarget.x) >= 10.5 && Math.abs(shipPos.x - b.beamTarget.x) >= 10.5)) return x;
  const side = escapeSide(b.beamTarget.x, shipPos.x);
  return clamp(b.beamTarget.x + side * 13.5, -23, 23);
}

function escapeSide(hazardX, shipX) {
  if (hazardX > 9) return -1;
  if (hazardX < -9) return 1;
  return shipX >= hazardX ? 1 : -1;
}

function dodgeBoaHead(b, shipPos, x, y) {
  if (!b.headGroup) return null;
  b.headGroup.getWorldPosition(_vPos);
  if (_vPos.z <= -34) return null;
  const nearShip = Math.hypot(_vPos.x - shipPos.x, _vPos.y - shipPos.y) < 13.5;
  const nearGoal = Math.hypot(_vPos.x - x, _vPos.y - y) < 11.0;
  if (!nearShip && !nearGoal) return null;
  const side = escapeSide(_vPos.x, shipPos.x);
  return { x: clamp(_vPos.x + side * 14.0, -23, 23), y: 19.8 };
}

function dodgeBoaConstrict(b, shipPos, x, y) {
  const headEscape = dodgeBoaHead(b, shipPos, x, y);
  if (headEscape) return headEscape;
  for (let i = 0; i < b.spineSegments.length; i++) {
    b.spineSegments[i].group.getWorldPosition(_vPos);
    if (_vPos.z <= -22) continue;
    if (Math.hypot(_vPos.x - shipPos.x, _vPos.y - shipPos.y) < 9.2 || Math.hypot(_vPos.x - x, _vPos.y - y) < 8.4) {
      const side = escapeSide(_vPos.x, shipPos.x);
      return { x: clamp(_vPos.x + side * 10.5, -23, 23), y: 19.5 };
    }
  }
  return { x, y };
}

function dodgeBoaBody(b, shipPos, x, y, tick = 0) {
  if (!b.isSerpentine) return { x, y };
  if (b.atkState === 'CONSTRICT') return dodgeBoaConstrict(b, shipPos, x, y, tick);
  if (b.atkState !== 'WINDUP' && b.atkState !== 'LUNGE') return { x, y };
  const goalInZone = Math.abs(x - b.strikeAimX) < 10.5 && Math.abs(y - b.strikeAimY) < 6.5;
  const shipInZone = Math.abs(shipPos.x - b.strikeAimX) < 11.5 && Math.abs(shipPos.y - b.strikeAimY) < 7.5;
  if (!goalInZone && !shipInZone) return { x, y };
  const side = escapeSide(b.strikeAimX, shipPos.x);
  return {
    x: clamp(b.strikeAimX + side * 13.5, -23, 23),
    y: clamp(b.strikeAimY > 11 ? 4.5 : 17.5, 3.0, 19.5),
  };
}

function computeStaticBossStrafe(tgt, shipPos, bolt, tick, x, y) {
  let sx = x;
  let sy = y;
  if ((tgt?.vantageOff || tgt?.clear === false) && tgt.rawX !== undefined) {
    // Active flank-strafe on the clear vantage side so aimYaw banks obliquely onto occluded target (never parks at wall!)
    const flankCenter = tgt.vantageOff
      ? clamp(tgt.x, -18.5, 18.5)
      : clamp(tgt.rawX + (tgt.rawX >= 0 ? 1 : -1) * 6.4, -18.5, 18.5);
    sx = clamp(flankCenter + Math.sin(tick * 0.125) * 3.4, -21.5, 21.5);
    if (tgt.clear === false) sy = clamp(sy + 0.5, 2.5, 20.0);
  } else {
    sx += Math.sin(tick * 0.045) * 0.8;
  }
  if (bolt.threat) sx = clamp(sx + (shipPos.x >= bolt.px ? 3.2 : -3.2), -21.5, 21.5);
  return { x: sx, y: sy };
}

function applyBossDodging(b, tgt, shipPos, bolt, tick) {
  let x = dodgeBossBeam(b, shipPos, tgt ? tgt.x : 0);
  let y = tgt ? tgt.y : 10;
  if (!b.isSerpentine) {
    ({ x, y } = computeStaticBossStrafe(tgt, shipPos, bolt, tick, x, y));
  }
  const pos = dodgeBoaBody(b, shipPos, x, y, tick);
  return { x: clamp(pos.x, -23.5, 23.5), y: clamp(pos.y, 2.5, 20.0) };
}

function computeDesiredStick(kin, targetX, targetY, targetZ, aimComp, cfg) {
  const dx = targetX - kin.shipPos.x;
  const dy = targetY - kin.shipPos.y;
  const distZ = Math.max(12, Math.abs(targetZ || 55));
  const effDx = dx + Math.sin(kin.aimYaw) * distZ * aimComp;
  const effDy = dy - Math.sin(kin.aimPitch) * distZ * aimComp;
  const rawSx = clamp(effDx * cfg.kpX - kin.shipVel.x * cfg.kdX, -1, 1);
  const rawSy = clamp(effDy * cfg.kpY - kin.shipVel.y * cfg.kdY, -1, 1);
  return { rawSx, rawSy, aimErr: Math.hypot(effDx, effDy) };
}

function selectCorridorGoal(g, ring, best, floorY, cfg) {
  if (ring) {
    return {
      x: ring.x,
      y: ring.y,
      z: ring.z,
      aimComp: 0,
      wantFire: Boolean(best),
      wantBrake: ring.tMove > ring.tCross * 0.55 || Boolean(best),
      wantLock: Boolean(cfg.useLock && best && g.state.phaseTimer > 0.6),
    };
  }
  if (best) {
    return {
      x: best.pred.x,
      y: best.pred.y,
      z: best.pred.z,
      aimComp: cfg.aimComp,
      wantFire: true,
      wantBrake: false,
      wantLock: Boolean(cfg.useLock && g.state.phaseTimer > 0.5),
    };
  }
  return { x: 0, y: floorY + 7.5, z: -65, aimComp: 0, wantFire: false, wantBrake: false, wantLock: false };
}

function decideCorridorAction(g, tick, seenAt, reactTicks, cfg, bombBudgetLeft) {
  const shipPos = g.kin.shipPos;
  const floorY = g.state.plateauY || 0;
  const boxes = collectCorridorHazards(g, cfg);
  const ring = findUrgentRing(g, shipPos);
  const { best, dangerEscape } = findBestCorridorEnemy(g, tick, seenAt, reactTicks, cfg);
  const bolt = detectIncomingBolt(g, tick, seenAt, reactTicks);

  const goal = selectCorridorGoal(g, ring, best, floorY, cfg);
  const wantBomb = Boolean(
    dangerEscape && bombBudgetLeft > 0 && g.state.bombs > 0 && getStateCaps(g.state.fsm.current).canBomb
  );
  const goalClampedX = clamp(goal.x, -23.5, 23.5);
  const goalClampedY = clamp(goal.y, floorY + 2.4, floorY + 19.6);
  const bypassZ = cfg.ringBypassZ ?? -28;
  const safe =
    ring && bypassZ < 0 && ring.z >= bypassZ
      ? { x: goalClampedX, y: goalClampedY }
      : avoidCorridorHazards(goal.x, goal.y, shipPos, floorY, boxes, cfg);
  const { rawSx, rawSy, aimErr } = computeDesiredStick(g.kin, safe.x, safe.y, goal.z, goal.aimComp, cfg);
  const canFireNow = goal.wantFire && (aimErr < cfg.fireCone || Boolean(best && best.pred.z > -55));
  let reasons = 0;
  if (Math.hypot(safe.x - clamp(goal.x, -23.5, 23.5), safe.y - clamp(goal.y, floorY + 2.4, floorY + 19.6)) > 0.6) {
    reasons |= DECISION_FLAG.AVOID_OBS;
  }
  if (bolt.threat) reasons |= DECISION_FLAG.DODGE_BOLT;
  const branch = ring ? DECISION_BRANCH.RING : best ? DECISION_BRANCH.ENEMY : DECISION_BRANCH.CRUISE;
  const target = ring ? 'G-Ring' : best ? best.e.kind : 'center';
  const hp = best ? best.e.hp : -1;
  return {
    rawSx,
    rawSy,
    wantFire: canFireNow,
    wantBrake: goal.wantBrake,
    wantLock: goal.wantLock,
    wantBomb,
    rollDir: bolt.threat ? bolt.rollDir : 0,
    decision: { branch, target, hp, aimX: safe.x, aimY: safe.y, reasons },
  };
}

function shouldFireBoss(b, tgt, shipPos, volley, aimErr, barbettesLeft) {
  if (!tgt) return false;
  if (barbettesLeft > 0 && b.subPhase === 'B' && volley.hitsCore) return false;
  if (b.isSerpentine && barbettesLeft > 0 && b.subPhase === 'A' && volley.hitsGen && !volley.hitsBarbette) {
    return false;
  }
  const nearSweep =
    b.isSerpentine && tgt.rawX !== undefined && Math.hypot(tgt.rawX - shipPos.x, tgt.rawY - shipPos.y) < 9.5;
  return Boolean(volley.hitsBarbette || volley.hitsGen || volley.hitsCore || volley.hitsBoss || nearSweep);
}

function computeBoaReticleStick(kin, tx, ty, tz, dodging, cfg) {
  if (dodging) {
    return {
      rawSx: clamp((tx - kin.shipPos.x) * 0.25 - kin.shipVel.x * 0.025, -1, 1),
      rawSy: clamp((ty - kin.shipPos.y) * 0.25 - kin.shipVel.y * 0.025, -1, 1),
      aimErr: 99,
    };
  }
  const distZ = Math.max(18, Math.abs(tz || 55));
  const gain = cfg?.boaGain ?? 0.82;
  const gainY = cfg?.boaGainY ?? gain;
  const rawSx = clamp((((tx - kin.shipPos.x) / distZ - kin.shipVel.x * 0.004) / 0.34) * gain, -1, 1);
  const rawSy = clamp((((ty - kin.shipPos.y) / distZ - kin.shipVel.y * 0.004) / 0.3) * gainY, -1, 1);
  _euler.set(kin.aimPitch, kin.aimYaw, 0, 'YXZ');
  _vDir.copy(_negZ).applyEuler(_euler).normalize();
  const tRay = distZ / Math.max(0.25, -_vDir.z);
  const retX = kin.shipPos.x + _vDir.x * tRay;
  const retY = kin.shipPos.y + _vDir.y * tRay;
  return { rawSx, rawSy, aimErr: Math.hypot(tx - retX, ty - retY) };
}

const BOSS_KIND_BRANCH = {
  barbette: DECISION_BRANCH.BOSS_BARB,
  gen: DECISION_BRANCH.BOSS_GEN,
  core: DECISION_BRANCH.BOSS_CORE,
};

function buildBossDecision(b, tgt, safe, bolt, dodging, guardCore) {
  let reasons = 0;
  if (bolt.threat) reasons |= DECISION_FLAG.DODGE_BOLT;
  const beamActive = b.beamState === 'FIRE' || (b.beamState === 'CHARGE' && b.beamTimer < 0.78);
  if (b.beamGroup && beamActive) reasons |= DECISION_FLAG.DODGE_BEAM;
  if (dodging) reasons |= DECISION_FLAG.DODGE_BOA;
  if (guardCore) reasons |= DECISION_FLAG.GUARD_CORE;
  if (tgt?.vantageOff || tgt?.clear === false) reasons |= DECISION_FLAG.VANTAGE_OFFSET;
  return {
    branch: BOSS_KIND_BRANCH[tgt?.kind] ?? DECISION_BRANCH.TRANSITION,
    target: tgt?.id || 'boss',
    hp: tgt?.hp ?? -1,
    aimX: safe.x,
    aimY: safe.y,
    reasons,
  };
}

function isReticleNearBoaCore(g, b, radius = 5.5) {
  if (!b.bridgeCoreGroup) return false;
  b.bridgeCoreGroup.getWorldPosition(_vPos);
  const dz = Math.max(8, g.kin.shipPos.z - _vPos.z);
  _euler.set(g.kin.aimPitch, g.kin.aimYaw, 0, 'YXZ');
  _vDir.copy(_negZ).applyEuler(_euler).normalize();
  const tRay = dz / Math.max(0.25, -_vDir.z);
  const rx = g.kin.shipPos.x + _vDir.x * tRay;
  const ry = g.kin.shipPos.y + _vDir.y * tRay;
  return Math.hypot(rx - _vPos.x, ry - _vPos.y) < radius;
}

function hasBossCoreRisk(g, b, volley, barbettesLeft, cfg) {
  if (barbettesLeft <= 0 || b.subPhase !== 'B') return false;
  if (volley.hitsCore) return true;
  if (b.isSerpentine) {
    return b.coreHp <= (cfg?.boaCoreGuardHp ?? 64) && isReticleNearBoaCore(g, b, cfg?.boaCoreGuardRad ?? 6.0);
  }
  return b.coreHp < 180 && !volley.hitsBarbette;
}

function decideBossAction(g, tick, seenAt, reactTicks, cfg, prevBossPos) {
  const b = getActiveBoss(g);
  b.root.updateMatrixWorld(true);
  const rawTgt = pickBossTarget(g, b);
  const tgt = b.isSerpentine ? leadBoaTarget(rawTgt, prevBossPos) : rawTgt;
  const bolt = detectIncomingBolt(g, tick, seenAt, reactTicks);
  const safe = applyBossDodging(b, tgt, g.kin.shipPos, bolt, tick);
  const zRef = tgt ? tgt.z : -58;
  const dodging = Boolean(
    b.isSerpentine && tgt && (Math.abs(safe.x - tgt.x) > 4.0 || Math.abs(safe.y - tgt.y) > 4.0)
  );
  const { rawSx, rawSy, aimErr } = b.isSerpentine
    ? computeBoaReticleStick(g.kin, safe.x, safe.y, zRef, dodging, cfg)
    : computeDesiredStick(g.kin, safe.x, safe.y, zRef, 0.2, cfg);

  const volley = probeBossVolley(g, b);
  const barbettesLeft = countAliveBarbettes(b);
  const coreRisk = hasBossCoreRisk(g, b, volley, barbettesLeft, cfg);
  const wantFire = b.isSerpentine
    ? Boolean(tgt && !coreRisk)
    : shouldFireBoss(b, tgt, g.kin.shipPos, volley, aimErr, barbettesLeft);
  const wantLock = Boolean(cfg.useLock && barbettesLeft === 0 && tgt && aimErr > 4.5);
  const guardCore = barbettesLeft > 0 && b.subPhase === 'B' && (volley.hitsCore || coreRisk);
  const beamActive = Boolean(
    b.beamGroup && (b.beamState === 'FIRE' || (b.beamState === 'CHARGE' && b.beamTimer < 0.78))
  );
  const safeRollDir = !bolt.threat ? 0 : beamActive ? -escapeSide(b.beamTarget.x, g.kin.shipPos.x) : bolt.rollDir;
  return {
    rawSx,
    rawSy,
    wantFire,
    wantBrake: false,
    wantLock,
    wantBomb: false,
    rollDir: safeRollDir,
    decision: buildBossDecision(b, tgt, safe, bolt, dodging, guardCore),
  };
}

export const DEFAULT_PILOT_CFG = Object.freeze({
  kpX: 0.24,
  kdX: 0.025,
  kpY: 0.27,
  kdY: 0.027,
  aimComp: 0.32,
  leadMul: 0.95,
  travelWeight: 0.85,
  heavyBias: 0.35,
  fireCone: 12.5,
  useLock: true,
  maxBombs: 0,
  bombZ: -16,
  bombErr: 7.0,
});

function finalizeFrameDecision(act, caps, sx, sy) {
  const decision = act.decision || {
    branch: DECISION_BRANCH.TRANSITION,
    target: '',
    hp: -1,
    aimX: 0,
    aimY: 0,
    reasons: 0,
  };
  if (!caps.canFire && caps.phase !== 2) decision.branch = DECISION_BRANCH.TRANSITION;
  if (Math.hypot(act.rawSx - sx, act.rawSy - sy) > 0.12) decision.reasons |= DECISION_FLAG.MOTOR_CLAMP;
  return decision;
}

/**
 * Stateful human-constrained pilot producing legal `{ sx, sy, flags }` frames at 60Hz.
 */
export function createHumanPilot(cfgOverride = {}, profile = DEFAULT_HUMAN_PROFILE) {
  const cfg = { ...DEFAULT_PILOT_CFG, ...cfgOverride };
  const motor = createHumanMotor(profile);
  const reactTicks = Math.max(1, Math.round(profile.reactionMs / 1000 / (profile.fixedDt || FIXED_DT)));
  const seenAt = new Map();
  const prevBossPos = new Map();
  let bombsRemaining = cfg.maxBombs;

  function stepFrame(g, tick) {
    const caps = getStateCaps(g.state.fsm.current);
    const activeCfg = cfg.perLevel?.[g.state.level] ? { ...cfg, ...cfg.perLevel[g.state.level] } : cfg;
    const act =
      caps.phase === 2 && caps.bossVulnerable
        ? decideBossAction(g, tick, seenAt, reactTicks, activeCfg, prevBossPos)
        : decideCorridorAction(g, tick, seenAt, reactTicks, activeCfg, bombsRemaining);

    const { sx, sy } = motor.stepStick(act.rawSx, act.rawSy, tick);
    const lockHeld = motor.resolveLock(act.wantLock && caps.canLock && !g.state.lockedTarget, caps.canLock, tick);
    const rollDir = caps.canRoll ? motor.resolveRoll(act.rollDir, tick) : 0;
    const effRollDir = activeCfg.invertRoll ? -rollDir : rollDir;

    let flags = 0;
    if (act.wantFire && caps.canFire) flags |= REPLAY_FLAG.FIRE;
    if (act.wantBrake && caps.phase === 1) flags |= REPLAY_FLAG.BRAKE;
    if (lockHeld) flags |= REPLAY_FLAG.LOCK;
    if (effRollDir > 0) flags |= REPLAY_FLAG.ROLL_L;
    else if (effRollDir < 0) flags |= REPLAY_FLAG.ROLL_R;
    if (act.wantBomb && bombsRemaining > 0) {
      flags |= REPLAY_FLAG.BOMB;
      bombsRemaining--;
    }
    return { sx, sy, flags, decision: finalizeFrameDecision(act, caps, sx, sy) };
  }

  return { stepFrame };
}
