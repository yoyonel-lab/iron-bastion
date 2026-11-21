import { pathToFileURL } from 'node:url';
import * as THREE from 'three';
import { createHeadlessGame } from './bootstrap.mjs';
import { FIXED_DT, clamp } from '../../src/core/math.js';
import { SIM_EVENT } from '../../src/core/outbox.js';

const HUMAN_PROFILE = Object.freeze({
  reactionSec: 0.22,
  aimJitter: 0.5,
  maxBossSec: 75,
});

const BOSS_TTK_LIMITS = Object.freeze({
  1: { 1: 45, 2: 30, 3: 18 },
  2: { 1: 45, 2: 30, 3: 18 },
  3: { 1: 68, 2: 55, 3: 40 },
});

function setKey(keys, code, on) {
  if (keys instanceof Set) {
    if (on) keys.add(code);
    else keys.delete(code);
  } else {
    keys[code] = on;
  }
}

function getBossTargetNode(b, onPhaseB) {
  if (b.subPhase === 'A') {
    const sg = b.shieldGens.find((x) => x.alive);
    return sg ? sg.dome || sg.group : null;
  }
  if (b.subPhase === 'B') {
    onPhaseB();
    return b.bridgeCoreGroup;
  }
  return null;
}

function applyHumanSteering(keys, shipPos, target, deadzone) {
  const dx = target.x - shipPos.x;
  const dy = target.y - shipPos.y;
  setKey(keys, 'ArrowLeft', dx < -deadzone);
  setKey(keys, 'ArrowRight', dx > deadzone);
  setKey(keys, 'ArrowUp', dy > deadzone);
  setKey(keys, 'ArrowDown', dy < -deadzone);
  return { dx, dy };
}

function drainCombatEvents(outbox, counters) {
  outbox.drain((ev) => {
    if (ev.type === SIM_EVENT.AUDIO_LASER) counters.shots++;
    else if (ev.type === SIM_EVENT.AUDIO_HIT) counters.vulnHits++;
    else if (ev.type === SIM_EVENT.AUDIO_ARMOR_RICOCHET || ev.type === SIM_EVENT.AUDIO_DEFLECT) {
      counters.armorRicochets++;
    }
  });
}

const BOSS_NAMES = Object.freeze({ 1: 'IronBastion', 2: 'CanyonGoliath', 3: 'MechaBoa' });

function selectBossRef(g, lvl) {
  if (lvl === 3) return g.boaBoss;
  if (lvl === 2) return g.canyonBoss;
  return g.boss;
}

function buildBossReport(lvl, weaponTier, b, phaseASec, killSec, counters) {
  const { shots, vulnHits, armorRicochets } = counters;
  const limitSec = BOSS_TTK_LIMITS[lvl][weaponTier];
  const totalImpacts = vulnHits + armorRicochets || 1;
  return {
    lvl,
    boss: BOSS_NAMES[lvl],
    tier: weaponTier,
    phaseASec: phaseASec === null ? null : +phaseASec.toFixed(1),
    phaseBSec: phaseASec === null || killSec === null ? null : +(killSec - phaseASec).toFixed(1),
    killSec: killSec === null ? null : +killSec.toFixed(1),
    limitSec,
    gensLeft: b.shieldGens.filter((x) => x.alive).length,
    coreHpLeft: Math.round(b.coreHp),
    shots,
    vulnHits,
    armorRicochets,
    ricochetPct: shots > 0 ? +((armorRicochets / totalImpacts) * 100).toFixed(1) : 0,
    beatable: killSec !== null && killSec <= limitSec,
  };
}

/**
 * Predictive human-player feasibility simulation against a single boss & weapon tier.
 * Enforces real 60Hz steering velocity (`steerSpeedX/Y`), 220ms visual-motor reaction latency,
 * aim jitter (±0.5u), and real `spawnPlayerLaser` / `raycastPlayerBoltBoss` physics.
 */
export function simulateBossFeasibility(lvl, weaponTier = 2, profile = HUMAN_PROFILE) {
  const g = createHeadlessGame({ seed: 0x300 + lvl });
  g.sim.startMission({ startLevel: lvl });
  g.sim.enterPhase2Boss(lvl);
  g.state.weaponTier = weaponTier;
  const b = selectBossRef(g, lvl);

  const reactSteps = Math.max(1, Math.round(profile.reactionSec / FIXED_DT));
  const hist = [];
  const vTgt = new THREE.Vector3();
  let phaseASec = null;
  let killSec = null;
  const counters = { shots: 0, vulnHits: 0, armorRicochets: 0 };

  for (let tick = 0; tick < profile.maxBossSec * 60; tick++) {
    const t = tick * FIXED_DT;
    g.state.invulnTimer = 9999;
    b.root.updateMatrixWorld(true);
    const node = getBossTargetNode(b, () => {
      if (phaseASec === null) phaseASec = t;
    });
    if (node) {
      node.getWorldPosition(vTgt);
      hist.push([vTgt.x, vTgt.y, vTgt.z]);
    }
    const delayed = hist[Math.max(0, hist.length - reactSteps)] || [0, 8, -58];
    const desired = {
      x: clamp(delayed[0] + Math.sin(t * 7.3 + lvl) * profile.aimJitter, -23, 23),
      y: clamp(delayed[1] + Math.cos(t * 5.9 + lvl) * profile.aimJitter, 2.3, 20.4),
    };
    applyHumanSteering(g.keys, g.kin.shipPos, desired, 0.35);
    g.state.fireHeld = true;

    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    drainCombatEvents(g.sim.outbox, counters);
    if (b.subPhase === 'SINKING') {
      killSec = t;
      break;
    }
  }

  return buildBossReport(lvl, weaponTier, b, phaseASec, killSec, counters);
}

function scanCorridorEnemies(pools, seen) {
  let best = null;
  let bestZ = -999;
  for (const pool of pools) {
    for (let i = 0; i < pool.activeCount; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      const key = `${e.kind}:${e.poolIdx}:${e.genId}`;
      if (!seen.has(key)) seen.set(key, { kind: e.kind, visibleTicks: 0 });
      if (!e.inScreen) continue;
      seen.get(key).visibleTicks++;
      if (e.currPos.z > bestZ && e.currPos.z < -8) {
        bestZ = e.currPos.z;
        best = e;
      }
    }
  }
  return best;
}

function computeAvgExposureSec(seen) {
  let visSum = 0;
  let visCount = 0;
  for (const rec of seen.values()) {
    if (rec.visibleTicks > 0) {
      visSum += rec.visibleTicks * FIXED_DT;
      visCount++;
    }
  }
  return visCount > 0 ? +(visSum / visCount).toFixed(2) : 0;
}

/**
 * Predictive human-player corridor feasibility simulation across Sectors 1, 2, 3.
 * Measures real exposure window, enemy kills, and score under 220ms reaction latency.
 */
export function simulateCorridorFeasibility(lvl, weaponTier = 2, profile = HUMAN_PROFILE) {
  const g = createHeadlessGame({ seed: 0x400 + lvl });
  g.sim.startMission({ startLevel: lvl });
  g.sim.skipTransition();
  g.state.weaponTier = weaponTier;

  const reactSteps = Math.max(1, Math.round(profile.reactionSec / FIXED_DT));
  const seen = new Map();
  const hist = [];
  let kills = 0;

  for (let tick = 0; tick < 48 * 60; tick++) {
    const t = tick * FIXED_DT;
    g.state.invulnTimer = 9999;
    const best = scanCorridorEnemies(g.arenas.enemyPoolList, seen);
    if (best) hist.push([best.currPos.x, best.currPos.y]);
    const delayed = hist[Math.max(0, hist.length - reactSteps)];
    if (best && delayed) {
      const desired = {
        x: clamp(delayed[0] + Math.sin(t * 6.7) * profile.aimJitter, -22, 22),
        y: clamp(delayed[1] + Math.cos(t * 5.3) * profile.aimJitter, 2.5, 20),
      };
      const { dx, dy } = applyHumanSteering(g.keys, g.kin.shipPos, desired, 0.45);
      g.state.fireHeld = Math.abs(dx) < 4.5 && Math.abs(dy) < 4.5;
    } else {
      g.state.fireHeld = false;
    }
    const prevScore = g.state.score;
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    if (g.state.score > prevScore) kills++;
  }

  return {
    sector: lvl,
    tier: weaponTier,
    spawned: seen.size,
    kills,
    avgExposureSec: computeAvgExposureSec(seen),
    score: g.state.score,
    ok: kills >= 5,
  };
}

export function runAllFeasibilityChecks() {
  const bosses = [];
  for (const tier of [1, 2, 3]) {
    for (const lvl of [1, 2, 3]) bosses.push(simulateBossFeasibility(lvl, tier));
  }
  const corridors = [1, 2, 3].map((lvl) => simulateCorridorFeasibility(lvl, 2));
  const ok = bosses.every((b) => b.beatable) && corridors.every((c) => c.ok);
  return { ok, humanProfile: HUMAN_PROFILE, bosses, corridors };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = runAllFeasibilityChecks();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}
