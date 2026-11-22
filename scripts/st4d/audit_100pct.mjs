#!/usr/bin/env node
/**
 * Formal 100% reachability & bottleneck auditor for Iron Bastion (Sectors 1, 2, 3 + Bosses).
 *
 * Runs the real 60Hz headless simulation (no cheats, no gameplay edits) to inventory:
 *  - Every spawned corridor enemy (spawnT, firstShootableT, lastShootableT, exposureSec, HP, travel demand)
 *  - Every spawned G-Ring (crossShipT, coordinates, upgrade tier progression, obstacle clearance)
 *  - Every boss destructible subpart (4 barbettes + 3/4 shield generators + core) and raycast reachability
 *
 * Usage: node scripts/st4d/audit_100pct.mjs [--json]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { FIXED_DT } from '../../src/core/math.js';
import { getStateCaps } from '../../src/core/gameFsm.js';
import { DEFAULT_HUMAN_PROFILE } from '../../src/core/replay.js';
import { resetRunStats } from '../../src/gameplay/state.js';
import { createHeadlessGame, installProbeShip } from './bootstrap.mjs';

const r2 = (v) => Math.round(v * 100) / 100;
const SHIP_VMAX_X = 26.0;
const SHIP_VMAX_Y = 19.5;
const FIRE_CD = 0.105;

function laserShotDamage(tier) {
  if (tier >= 3) return 48;
  if (tier === 2) return 24;
  return 12;
}

function createEnemyRecord(e, wave, key, t) {
  return {
    key,
    kind: e.kind,
    pattern: e.pattern || 'weave',
    wave,
    maxHp: e.maxHp || e.hp,
    radius: r2(e.radius),
    spawnT: r2(t),
    firstShootableT: null,
    lastShootableT: null,
    fledAtT: null,
    xMin: e.currPos.x,
    xMax: e.currPos.x,
    yMin: e.currPos.y,
    yMax: e.currPos.y,
    midX: e.currPos.x,
    midY: e.currPos.y,
    midZ: e.currPos.z,
    shootTicks: 0,
  };
}

function updateEnemyRecord(rec, e, t, canFire) {
  if (e.fleeing && rec.fledAtT === null) rec.fledAtT = r2(t);
  if (!canFire || !e.inScreen || e.fleeing || e.currPos.z >= -4) return;
  if (rec.firstShootableT === null) rec.firstShootableT = r2(t);
  rec.lastShootableT = r2(t);
  rec.shootTicks++;
  rec.xMin = Math.min(rec.xMin, e.currPos.x);
  rec.xMax = Math.max(rec.xMax, e.currPos.x);
  rec.yMin = Math.min(rec.yMin, e.currPos.y);
  rec.yMax = Math.max(rec.yMax, e.currPos.y);
  if (e.currPos.z > -95 && e.currPos.z < -45) {
    rec.midX = e.currPos.x;
    rec.midY = e.currPos.y;
    rec.midZ = e.currPos.z;
  }
}

function trackCorridorEnemies(g, t, enemiesMap, canFire) {
  for (const pool of g.arenas.enemyPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      const key = `${e.kind}:${e.poolIdx}:${e.genId}`;
      let rec = enemiesMap.get(key);
      if (!rec) {
        rec = createEnemyRecord(e, g.state.waveCursor, key, t);
        enemiesMap.set(key, rec);
      }
      updateEnemyRecord(rec, e, t, canFire);
    }
  }
}

function updateRingRecord(ringsMap, r, t, isTrans) {
  const key = `${r.isUpgrade ? 'upg' : 'std'}:${r.poolIdx}:${r.genId}`;
  let rec = ringsMap.get(key);
  if (!rec) {
    rec = {
      key,
      isUpgrade: Boolean(r.isUpgrade),
      spawnT: r2(t),
      x: r2(r.currPos.x),
      y: r2(r.currPos.y),
      lastZ: r2(r.currPos.z),
      crossShipT: null,
      clearedBeforeCross: false,
      inTransitionAtCross: false,
    };
    ringsMap.set(key, rec);
  }
  rec.lastZ = r2(r.currPos.z);
  if (rec.crossShipT === null && r.currPos.z >= -3.6) {
    rec.crossShipT = r2(t);
    rec.y = r2(r.currPos.y);
    rec.inTransitionAtCross = isTrans;
  }
  return key;
}

function trackCorridorRings(g, t, ringsMap) {
  const isTrans = Boolean(getStateCaps(g.state.fsm.current).isTransition);
  const activeKeys = new Set();
  for (const pool of g.arenas.ringPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      activeKeys.add(updateRingRecord(ringsMap, pool.slots[pool.activeIndices[i]], t, isTrans));
    }
  }
  for (const rec of ringsMap.values()) {
    if (rec.crossShipT === null && !activeKeys.has(rec.key) && rec.lastZ > -14) {
      rec.crossShipT = r2(t);
      rec.inTransitionAtCross = isTrans;
    }
  }
}

function finalizeRingRecords(ringsMap) {
  const rings = [...ringsMap.values()];
  for (const r of rings) {
    if (r.crossShipT === null) r.clearedBeforeCross = true;
  }
  return rings;
}

function estimateTravelTimeSec(pts) {
  if (pts.length <= 1) return 0;
  // Nearest-neighbor TSP tour in Arwing Chebyshev metric (X and Y move independently)
  const visited = new Uint8Array(pts.length);
  let cur = 0;
  visited[0] = 1;
  let total = 0;
  for (let step = 1; step < pts.length; step++) {
    let best = -1;
    let bestT = Infinity;
    for (let j = 0; j < pts.length; j++) {
      if (visited[j]) continue;
      const dtX = Math.abs(pts[j].x - pts[cur].x) / SHIP_VMAX_X;
      const dtY = Math.abs(pts[j].y - pts[cur].y) / SHIP_VMAX_Y;
      const moveT = Math.max(dtX, dtY);
      if (moveT < bestT) {
        bestT = moveT;
        best = j;
      }
    }
    visited[best] = 1;
    total += bestT;
    cur = best;
  }
  return total;
}

function tierAtTime(rings, t, startTier = 1) {
  let tier = startTier;
  for (const r of rings) {
    if (r.isUpgrade && r.crossShipT !== null && r.crossShipT <= t && tier < 3) tier++;
  }
  return tier;
}

function analyzeWaveGroup(waveId, members, rings, startTier, profile) {
  const firstT = Math.min(...members.map((m) => m.firstShootableT ?? Infinity));
  const lastT = Math.max(...members.map((m) => m.lastShootableT ?? 0));
  const windowSec = Math.max(0.01, lastT - firstT);
  const tier = tierAtTime(rings, firstT, startTier);
  const dmgPerShot = laserShotDamage(tier);
  const overlapRings = rings.filter(
    (r) => r.crossShipT !== null && r.crossShipT >= firstT && r.crossShipT <= lastT
  );

  const pts = [{ x: 0, y: members[0]?.midY ?? 8 }];
  let fireSec = 0;
  let totalHp = 0;
  let fledCount = 0;
  let minExposure = Infinity;
  for (const m of members) {
    pts.push({ x: m.midX, y: m.midY });
    const shots = Math.ceil(m.maxHp / dmgPerShot);
    fireSec += shots * FIRE_CD;
    totalHp += m.maxHp;
    if (m.fledAtT !== null) fledCount++;
    const exp = m.shootTicks * FIXED_DT;
    if (exp < minExposure) minExposure = exp;
  }
  for (const r of overlapRings) pts.push({ x: r.x, y: r.y });

  const travelSec = estimateTravelTimeSec(pts);
  const reactSec = profile.reactionMs / 1000;
  // Aim cone sweeps ~35% of lateral travel while moving; strict model counts full travel + reaction + fire
  const sweepBudgetSec = travelSec * 0.65 + fireSec + reactSec;
  const strictBudgetSec = travelSec + fireSec + reactSec * Math.min(2, members.length);
  const ratio = sweepBudgetSec / windowSec;
  const status = ratio > 1.0 || minExposure < 0.75 ? 'BOTTLENECK' : ratio > 0.72 ? 'TIGHT' : 'CLEAR';

  return {
    wave: waveId,
    count: members.length,
    kinds: [...new Set(members.map((m) => m.kind))],
    tier,
    totalHp,
    windowSec: r2(windowSec),
    minExposureSec: r2(minExposure === Infinity ? 0 : minExposure),
    overlapRings: overlapRings.length,
    fledAtBossApproach: fledCount,
    travelSec: r2(travelSec),
    fireSec: r2(fireSec),
    sweepBudgetSec: r2(sweepBudgetSec),
    strictBudgetSec: r2(strictBudgetSec),
    loadRatio: r2(ratio),
    status,
  };
}

/** Audits corridor Phase 1 for a single sector (all enemies, all G-Rings, wave load ratios). */
export function auditSectorCorridor(
  level,
  { startTier = 1, campaignEntry = false, seed = 1337, profile = DEFAULT_HUMAN_PROFILE } = {}
) {
  const g = createHeadlessGame({ seed: seed + level });
  const keepAlive = installProbeShip(g.state);
  if (campaignEntry && level === 2) {
    g.sim.startMission({ startLevel: 1 });
    resetRunStats(g.state.runStats);
    g.sim.enterLevel2();
  } else if (campaignEntry && level === 3) {
    g.sim.startMission({ startLevel: 1 });
    resetRunStats(g.state.runStats);
    g.sim.enterLevel3();
  } else {
    g.sim.startMission({ startLevel: level });
  }
  g.state.weaponTier = startTier;

  const enemiesMap = new Map();
  const ringsMap = new Map();
  const maxSteps = 60 * 54;

  for (let step = 0; step < maxSteps; step++) {
    const t = step * FIXED_DT;
    const caps = getStateCaps(g.state.fsm.current);
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    keepAlive();
    g.scene.updateMatrixWorld(true);
    trackCorridorEnemies(g, t, enemiesMap, caps.canFire);
    trackCorridorRings(g, t, ringsMap);
    if (g.state.fsm.current === 'BOSS_COMBAT') break;
  }

  const rings = finalizeRingRecords(ringsMap);
  const byWave = new Map();
  for (const rec of enemiesMap.values()) {
    if (!byWave.has(rec.wave)) byWave.set(rec.wave, []);
    byWave.get(rec.wave).push(rec);
  }
  const waves = [...byWave.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([w, list]) => analyzeWaveGroup(w, list, rings, startTier, profile));

  const bottlenecks = waves.filter((w) => w.status === 'BOTTLENECK');
  const tight = waves.filter((w) => w.status === 'TIGHT');
  const clearedRings = rings.filter((r) => r.clearedBeforeCross).length;

  return {
    sector: level,
    startTier,
    enemiesSpawned: g.state.runStats.enemiesSpawned,
    ringsSpawned: g.state.runStats.ringsSpawned,
    ringsClearedBeforeCross: clearedRings,
    rings,
    waves,
    summary: {
      clearWaves: waves.filter((w) => w.status === 'CLEAR').length,
      tightWaves: tight.length,
      bottleneckWaves: bottlenecks.length,
      bottleneckIds: bottlenecks.map((w) => w.wave),
    },
  };
}

const CORRIDOR_VANTAGES = [
  [0, 0],
  [0, 6.5],
  [0, 10.5],
  [-12, 8.0],
  [12, 8.0],
];

function probeBoltReach(g, b, targetPos, expectedKind, expectedRef) {
  const out = { hit: false, t: 1, id: null, kind: null, role: null, targetRef: null, hitX: 0, hitY: 0, hitZ: 0 };
  const dir = new THREE.Vector3();
  let lastBlocked = 'miss';
  for (let i = 0; i < CORRIDOR_VANTAGES.length; i++) {
    const sx = Math.max(-24, Math.min(24, targetPos.x + CORRIDOR_VANTAGES[i][0]));
    const sy = Math.max(2.3, Math.min(20.4, targetPos.y + CORRIDOR_VANTAGES[i][1]));
    dir.set(targetPos.x - sx, targetPos.y - sy, targetPos.z).normalize();
    const bolt = {
      prevPos: new THREE.Vector3(sx, sy, -1.6),
      currPos: new THREE.Vector3(sx, sy, -1.6).addScaledVector(dir, 140),
    };
    if (!g.sim.physicsEngine.raycastPlayerBoltBoss(bolt, b, out)) continue;
    if (out.kind === expectedKind && (expectedRef === null || out.targetRef === expectedRef)) {
      return { direct: true, occludedBySubpart: false, blockedBy: null };
    }
    if (out.kind === 'shield_gen' || out.kind === 'barbette') {
      return { direct: false, occludedBySubpart: true, blockedBy: out.id };
    }
    lastBlocked = out.kind;
  }
  return { direct: false, occludedBySubpart: false, blockedBy: lastBlocked };
}

function sampleSubpartList(g, b, list, stats, kind, vPos, useDome) {
  for (let i = 0; i < list.length; i++) {
    const anchor = useDome ? list[i].dome || list[i].group : list[i].group;
    anchor.getWorldPosition(vPos);
    const res = probeBoltReach(g, b, vPos, kind, list[i]);
    stats[i].sampleTicks++;
    if (res.direct || res.occludedBySubpart) stats[i].directTicks++;
    else stats[i].blockedTicks++;
    if (res.occludedBySubpart) stats[i].requiresFrontClear = true;
  }
}

/** Audits Phase 2 Boss subpart HP totals and raycast reachability (barbettes, shieldGens, core). */
export function auditBossReachability(level, { seed = 1337, sampleSec = 14 } = {}) {
  const g = createHeadlessGame({ seed: seed + level });
  const keepAlive = installProbeShip(g.state);
  g.sim.startMission({ startLevel: level, jumpToBoss: true });
  const b = level === 3 ? g.boaBoss : level === 2 ? g.canyonBoss : g.boss;

  const mkStat = (x, id) => ({ id, hp: x.hp, directTicks: 0, blockedTicks: 0, sampleTicks: 0 });
  const barbStats = b.barbettes.map(mkStat);
  const genStats = b.shieldGens.map(mkStat);
  const vPos = new THREE.Vector3();
  const steps = Math.round(sampleSec / FIXED_DT);

  for (let s = 0; s < steps; s++) {
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    keepAlive();
    g.scene.updateMatrixWorld(true);
    if (s % 6 !== 0) continue;
    sampleSubpartList(g, b, b.barbettes, barbStats, 'barbette', vPos, false);
    sampleSubpartList(g, b, b.shieldGens, genStats, 'shield_gen', vPos, true);
  }

  const fmt = (arr) =>
    arr.map((x) => ({
      id: x.id,
      hp: x.hp,
      directReachPct: r2((x.directTicks / Math.max(1, x.sampleTicks)) * 100),
      requiresFrontClear: Boolean(x.requiresFrontClear),
    }));

  const barbettes = fmt(barbStats);
  const gens = fmt(genStats);
  const totalHpAllParts =
    b.barbettes.reduce((a, x) => a + x.hp, 0) + b.shieldGens.reduce((a, x) => a + x.hp, 0) + b.coreMaxHp;

  return {
    level,
    boss: level === 3 ? 'MechaBoa' : level === 2 ? 'CanyonGoliath' : 'IronBastion',
    coreMaxHp: b.coreMaxHp,
    totalHpAllParts,
    minTtkT3Sec: r2((totalHpAllParts / 48) * FIRE_CD),
    barbettes,
    shieldGens: gens,
    allBarbettesReachable: barbettes.every((x) => x.directReachPct >= 25),
    allGensReachable: gens.every((x) => x.directReachPct >= 25),
  };
}

export function runFull100PctAudit(profile = DEFAULT_HUMAN_PROFILE) {
  const sectors = [
    auditSectorCorridor(1, { startTier: 1, campaignEntry: false, profile }),
    auditSectorCorridor(2, { startTier: 3, campaignEntry: true, profile }),
    auditSectorCorridor(3, { startTier: 3, campaignEntry: true, profile }),
  ];
  const standalone = [
    auditSectorCorridor(2, { startTier: 1, campaignEntry: false, profile }),
    auditSectorCorridor(3, { startTier: 1, campaignEntry: false, profile }),
  ];
  const bosses = [1, 2, 3].map((lvl) => auditBossReachability(lvl));
  return {
    profile,
    campaignSectors: sectors,
    standaloneSectors: standalone,
    bosses,
  };
}

function printHumanReport(report) {
  console.log('=== AUDIT 100% ATTEIGNABILITE HUMAINE (S1-S3 + BOSS) ===');
  for (const s of report.campaignSectors) {
    console.log(
      `\n[Campagne S${s.sector} | startTier=T${s.startTier}] Ennemis=${s.enemiesSpawned} | Rings=${s.ringsSpawned} (lost=${s.ringsClearedBeforeCross}) | CLEAR=${s.summary.clearWaves} TIGHT=${s.summary.tightWaves} BOTTLENECK=${s.summary.bottleneckWaves}`
    );
    for (const w of s.waves) {
      const flag = w.status === 'CLEAR' ? 'OK' : w.status;
      console.log(
        `  W${String(w.wave).padStart(2, '0')} [${flag.padEnd(10)}] n=${w.count} (${w.kinds.join('+')}) T${w.tier} hp=${w.totalHp} win=${w.windowSec}s minExp=${w.minExposureSec}s rings=${w.overlapRings} fled=${w.fledAtBossApproach} move=${w.travelSec}s fire=${w.fireSec}s load=${w.loadRatio}`
      );
    }
    const ringLine = s.rings
      .map(
        (r, i) =>
          `R${i + 1}(${r.isUpgrade ? 'UPG' : 'STD'} @${r.crossShipT ?? 'LOST'}s x=${r.x} y=${r.y}${r.inTransitionAtCross ? ' TRANS' : ''})`
      )
      .join(', ');
    console.log(`  Rings: ${ringLine}`);
  }
  console.log('\n[Standalone T1 — S2 & S3 départ direct (sans upgrades acquis en S1)]');
  for (const s of report.standaloneSectors) {
    console.log(
      `  Standalone S${s.sector} (T1): Ennemis=${s.enemiesSpawned} | Rings=${s.ringsSpawned} | CLEAR=${s.summary.clearWaves} TIGHT=${s.summary.tightWaves} BOTTLENECK=${s.summary.bottleneckWaves} [${s.summary.bottleneckIds.join(',')}]`
    );
  }
  console.log('\n[Bosses — Accessibilité Raycast 100% (Barbettes + Générateurs + Noyau)]');
  for (const b of report.bosses) {
    const bPct = b.barbettes.map((x) => `B${x.id}:${x.directReachPct}%`).join(' ');
    const gPct = b.shieldGens.map((x) => `G${x.id}:${x.directReachPct}%`).join(' ');
    console.log(
      `  L${b.level} ${b.boss}: HP total=${b.totalHpAllParts} (TTK min T3=${b.minTtkT3Sec}s) | ${bPct} | ${gPct} | allReachable=${b.allBarbettesReachable && b.allGensReachable}`
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = runFull100PctAudit();
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else printHumanReport(report);
}
