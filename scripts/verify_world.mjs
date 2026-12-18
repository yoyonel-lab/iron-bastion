#!/usr/bin/env node
/**
 * Exhaustive deterministic world-state verifier & ground-truth comparator.
 *
 * Captures every world entity (state flags, ship & camera kinematics, all 3 bosses,
 * all 9 enemy pools, G-rings, projectiles, fireballs, all 3 biome scenery lists,
 * waterfall rig, and boss backdrop) across:
 *   1. perf:matrix 6-stage runflow (405 ticks = 6.75s/stage, crossing the 6.5s ring boundary)
 *   2. Natural full-sector runs (Sectors 1, 2, 3: 0s -> 55s through BOSS_APPROACH/REVEAL/COMBAT)
 *   3. Death & retry lifecycle (DYING_DIVE -> DYING_DETONATE -> GAME_OVER -> RETRY_SECTOR)
 *   4. Photo mode freeze (CORRIDOR_PLAY -> PAUSED_PHOTO x60 ticks -> CORRIDOR_PLAY)
 *
 * CLI:
 *   node scripts/verify_world.mjs invariants [--json]
 *   node scripts/verify_world.mjs record <repoRoot> <outJson>
 *   node scripts/verify_world.mjs diff <baseRef>
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const BOSS_STATES = new Set(['BOSS_APPROACH', 'BOSS_REVEAL', 'BOSS_COMBAT', 'BOSS_DEFEATED']);
const HOLD_STATES = new Set(['BOSS_APPROACH', 'BOSS_REVEAL', 'BOSS_DEFEATED', 'STAGE_WARP']);
const PHASE1_NO_BOSS_STATES = new Set(['STAGE_INTRO', 'CORRIDOR_PLAY', 'STAGE_WARP']);
const DEAD_SHIP_STATES = new Set(['DYING_DETONATE', 'GAME_OVER']);

const r3 = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);

function snapshotBoss(b) {
  if (!b) return null;
  const anchor = b.headGroup || b.bridgeCoreGroup || b.root;
  const e = anchor.matrixWorld.elements;
  return {
    vis: Boolean(b.root.visible),
    sub: b.subPhase,
    atk: b.atkState,
    hp: r3(b.coreHp),
    scale: r3(b.root.scale.x),
    hullY: r3(b.carrierHull?.position?.y ?? 0),
    anchor: [r3(e[12]), r3(e[13]), r3(e[14])],
    beam: b.beamState || 'IDLE',
  };
}

function snapshotScenery(list) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    out.push([s.kind || 's', s.mesh?.visible ? 1 : 0, r3(s.currPos.x), r3(s.currPos.y), r3(s.currPos.z)]);
  }
  return out;
}

function snapshotEnemies(enemyPoolList) {
  const enemies = [];
  for (const pool of enemyPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      enemies.push([
        e.kind,
        e.mesh.visible ? 1 : 0,
        e.fleeing ? 1 : 0,
        r3(e.currPos.x),
        r3(e.currPos.y),
        r3(e.currPos.z),
        r3(e.hp),
      ]);
    }
  }
  return enemies;
}

function snapshotRings(ringPoolList, allRingSlots) {
  const rings = [];
  for (const pool of ringPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const r = pool.slots[pool.activeIndices[i]];
      rings.push([r.isUpgrade ? 1 : 0, r.mesh.visible ? 1 : 0, r3(r.currPos.x), r3(r.currPos.y), r3(r.currPos.z)]);
    }
  }
  let visibleRingMeshes = 0;
  for (const r of allRingSlots) if (r.mesh?.visible) visibleRingMeshes++;
  return { rings, visibleRingMeshes };
}

function snapshotProjectiles(pPool) {
  const projs = [];
  for (let i = 0; i < pPool.activeCount; i++) {
    const p = pPool.slots[pPool.activeIndices[i]];
    projs.push([p.fromPlayer ? 1 : 0, r3(p.currPos.x), r3(p.currPos.y), r3(p.currPos.z)]);
  }
  return projs;
}

function snapshotPools(arenas) {
  const { rings, visibleRingMeshes } = snapshotRings(arenas.ringPoolList, arenas.allRingSlots);
  return {
    enemies: snapshotEnemies(arenas.enemyPoolList),
    rings,
    visibleRingMeshes,
    projs: snapshotProjectiles(arenas.projectilePool),
    fbCount: arenas.fireballPool.activeCount,
  };
}

/** Captures an exhaustive deterministic snapshot of every world entity at the current tick. */
export function snapshotWorld(g, tick) {
  const { state, kin, arenas } = g;
  const pools = snapshotPools(arenas);
  const shipVis = g.arwing?.shipRoot ? Boolean(g.arwing.shipRoot.visible) : true;
  return {
    tick,
    fsm: state.fsm?.current || null,
    state: {
      level: state.level,
      phase: state.phase,
      started: Boolean(state.started),
      ended: Boolean(state.ended),
      dying: Boolean(state.dying),
      simPaused: Boolean(state.simPaused),
      weaponsHold: Boolean(state.weaponsHold),
      cinematicCam: state.cinematicCam,
      bossRevealT: r3(state.bossRevealT ?? 1),
      worldSpeed: r3(state.worldSpeed),
      worldScrollZ: r3(state.worldScrollZ),
      plateauY: r3(state.plateauY ?? 0),
      shield: r3(state.shield),
      score: state.score,
    },
    ship: {
      pos: [r3(kin.shipPos.x), r3(kin.shipPos.y), r3(kin.shipPos.z)],
      cam: [r3(kin.camPos.x), r3(kin.camPos.y), r3(kin.camPos.z)],
      focal: r3(kin.focal),
      vis: shipVis,
    },
    bosses: {
      b1: snapshotBoss(g.boss),
      b2: snapshotBoss(g.canyonBoss),
      b3: snapshotBoss(g.boaBoss),
    },
    enemies: pools.enemies,
    rings: pools.rings,
    visibleRingMeshes: pools.visibleRingMeshes,
    projCount: pools.projs.length,
    projs: pools.projs,
    fbCount: pools.fbCount,
    scenery: {
      s1: snapshotScenery(g.sceneryList),
      s2: snapshotScenery(g.canyonSceneryList),
      s3: snapshotScenery(g.jungleSceneryList),
      wfZ: g.jungleSceneryList.waterfallRig ? r3(g.jungleSceneryList.waterfallRig.currPos.z) : null,
      s3Backdrop: Boolean(g.jungleSceneryList.bossBackdrop?.visible),
    },
  };
}

function countVisibleScenery(list) {
  let n = 0;
  for (let i = 0; i < list.length; i++) if (list[i][1] === 1) n++;
  return n;
}

function checkFiniteCoords(snap, label, violations) {
  const nums = [
    ...snap.ship.pos,
    ...snap.ship.cam,
    snap.ship.focal,
    snap.state.worldSpeed,
    snap.state.worldScrollZ,
  ];
  if (nums.some((v) => v === null || !Number.isFinite(v))) {
    violations.push({ label, tick: snap.tick, rule: 'finite_coords', detail: nums });
  }
}

function hasAnyBossVisible(bosses) {
  return bosses.b1.vis || bosses.b2.vis || bosses.b3.vis;
}

function checkBossVisibility(snap, label, violations) {
  const { fsm, state, bosses, scenery } = snap;
  if (PHASE1_NO_BOSS_STATES.has(fsm)) {
    if (hasAnyBossVisible(bosses) || scenery.s3Backdrop) {
      violations.push({ label, tick: snap.tick, rule: 'no_boss_in_phase1', fsm, level: state.level });
    }
    return;
  }
  if (fsm === 'BOSS_APPROACH' && state.level === 3) {
    if (hasAnyBossVisible(bosses)) {
      violations.push({ label, tick: snap.tick, rule: 'no_boss_in_phase1', fsm, level: state.level });
    }
    return;
  }
  if (fsm !== 'BOSS_APPROACH' && fsm !== 'BOSS_REVEAL' && fsm !== 'BOSS_COMBAT') return;
  const activeKey = `b${state.level}`;
  for (const k of ['b1', 'b2', 'b3']) {
    if (bosses[k].vis !== (k === activeKey)) {
      violations.push({
        label,
        tick: snap.tick,
        rule: 'active_boss_visibility',
        fsm,
        boss: k,
        vis: bosses[k].vis,
      });
    }
  }
  if (fsm === 'BOSS_APPROACH' && scenery.s3Backdrop) {
    violations.push({ label, tick: snap.tick, rule: 'no_boss_in_phase1', fsm, level: state.level });
  }
}

function checkBiomeIsolation(snap, label, violations) {
  const { level } = snap.state;
  const checks = [
    [1, 's1', snap.scenery.s1],
    [2, 's2', snap.scenery.s2],
    [3, 's3', snap.scenery.s3],
  ];
  for (const [lvl, key, list] of checks) {
    if (lvl === level) continue;
    const visCount = countVisibleScenery(list);
    if (visCount > 0) {
      violations.push({ label, tick: snap.tick, rule: 'inactive_biome_hidden', level, biome: key, visCount });
    }
  }
}

function checkStateCapabilities(snap, label, violations) {
  const { fsm, state } = snap;
  if (HOLD_STATES.has(fsm) && !state.weaponsHold) {
    violations.push({ label, tick: snap.tick, rule: 'weapons_hold_during_transition', fsm });
  }
  if (fsm === 'BOSS_COMBAT' && (state.weaponsHold || state.cinematicCam !== 'CHASE' || state.bossRevealT !== 1)) {
    violations.push({
      label,
      tick: snap.tick,
      rule: 'boss_combat_armed',
      weaponsHold: state.weaponsHold,
      cinematicCam: state.cinematicCam,
      bossRevealT: state.bossRevealT,
    });
  }
  if (fsm === 'BOSS_REVEAL' && state.cinematicCam !== 'ORBIT_BOSS') {
    violations.push({ label, tick: snap.tick, rule: 'boss_reveal_orbit_cam', cam: state.cinematicCam });
  }
}

/** Verifies structural world invariants for a single snapshot frame. */
export function checkFrameInvariants(snap, label) {
  const violations = [];
  checkFiniteCoords(snap, label, violations);

  if (
    (BOSS_STATES.has(snap.fsm) || snap.state.phase === 2) &&
    (snap.rings.length > 0 || snap.visibleRingMeshes > 0)
  ) {
    violations.push({
      label,
      tick: snap.tick,
      rule: 'zero_rings_in_boss',
      fsm: snap.fsm,
      ringActive: snap.rings.length,
      visibleRingMeshes: snap.visibleRingMeshes,
    });
  }

  checkBossVisibility(snap, label, violations);
  checkBiomeIsolation(snap, label, violations);
  checkStateCapabilities(snap, label, violations);

  if (DEAD_SHIP_STATES.has(snap.fsm) && snap.ship.vis) {
    violations.push({ label, tick: snap.tick, rule: 'ship_hidden_when_destroyed', fsm: snap.fsm });
  }
  if (snap.fsm === 'GAME_OVER' && (snap.state.worldSpeed !== 0 || snap.rings.length > 0)) {
    violations.push({
      label,
      tick: snap.tick,
      rule: 'gameover_world_halted',
      worldSpeed: snap.state.worldSpeed,
      rings: snap.rings.length,
    });
  }
  return violations;
}

function recordPerfMatrix(createHeadlessGame, seedMathRandom, FIXED_DT, stageTicks) {
  seedMathRandom(0x5eed0001);
  const g = createHeadlessGame({ aspect: 16 / 9, seed: 0x5eed0001 });
  const stages = [
    ['1_sector1_corridor', () => g.sim.startMission({ startLevel: 1, jumpToBoss: false })],
    ['2_boss1_iron_bastion', () => g.sim.enterPhase2Boss(1)],
    ['3_sector2_canyon', () => g.sim.enterLevel2()],
    ['4_boss2_goliath', () => g.sim.enterPhase2Boss(2)],
    ['5_sector3_amazon', () => g.sim.enterLevel3()],
    ['6_boss3_mecha_boa', () => g.sim.enterPhase2Boss(3)],
  ];
  const trace = {};
  for (const [id, setup] of stages) {
    setup();
    g.state.fireHeld = true;
    const frames = [];
    for (let t = 0; t < stageTicks; t++) {
      g.state.invulnTimer = 9999;
      g.state.shield = 100;
      g.sim.savePrevState();
      g.sim.stepPhysics(FIXED_DT);
      g.scene.updateMatrixWorld(true);
      if (t <= 5 || t % 30 === 0 || t === stageTicks - 1) {
        frames.push(snapshotWorld(g, t));
      }
    }
    trace[id] = frames;
  }
  return trace;
}

function recordNaturalSector(createHeadlessGame, seedMathRandom, FIXED_DT, lvl) {
  seedMathRandom(0x5eed1000 + lvl);
  const g = createHeadlessGame({ aspect: 16 / 9, seed: 0x5eed1000 + lvl });
  g.sim.startMission({ startLevel: lvl, jumpToBoss: false });
  g.state.autoFire = false;
  g.state.fireHeld = false;
  const frames = [];
  for (let t = 0; t < 3300; t++) {
    g.state.shield = 100;
    g.state.trauma = 0;
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    g.scene.updateMatrixWorld(true);
    const inBossWindow = t >= 2500 && t <= 2850 && t % 15 === 0;
    if (t <= 2 || t % 60 === 0 || inBossWindow || t === 3299) {
      frames.push(snapshotWorld(g, t));
    }
  }
  return frames;
}

function recordDeathAndRetry(createHeadlessGame, seedMathRandom, FIXED_DT) {
  seedMathRandom(0x5eed2001);
  const g = createHeadlessGame({ aspect: 16 / 9, seed: 0x5eed2001 });
  g.sim.startMission({ startLevel: 1, jumpToBoss: false });
  g.sim.skipTransition();
  g.state.phaseInvulnTimer = 0;
  g.state.invulnTimer = 0;
  g.state.shield = 5;
  const bolt = g.arenas.projectilePool.acquire();
  bolt.fromPlayer = false;
  bolt.damage = 25;
  bolt.life = 2;
  bolt.vel.set(0, 0, 1);
  bolt.prevPos.copy(g.kin.shipPos);
  bolt.currPos.copy(g.kin.shipPos);

  const frames = [];
  for (let t = 0; t < 240; t++) {
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
    if (g.state.shipDestroyed) g.arwing.shipRoot.visible = false;
    g.scene.updateMatrixWorld(true);
    if (t === 0 || t === 60 || t === 115 || t === 179 || t === 239) frames.push(snapshotWorld(g, t));
  }
  g.sim.retrySector();
  g.arwing.shipRoot.visible = true;
  g.sim.savePrevState();
  g.sim.stepPhysics(FIXED_DT);
  g.scene.updateMatrixWorld(true);
  frames.push(snapshotWorld(g, 240));
  return frames;
}

async function recordPhotoPause(createHeadlessGame, seedMathRandom, FIXED_DT, repoRoot) {
  seedMathRandom(0x5eed3001);
  const g = createHeadlessGame({ aspect: 16 / 9, seed: 0x5eed3001 });
  const { GAME_EVENT } = await import(pathToFileURL(path.join(repoRoot, 'src/core/gameFsm.js')).href);
  g.sim.startMission({ startLevel: 1, jumpToBoss: false });
  g.sim.skipTransition();
  for (let t = 0; t < 20; t++) {
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
  }
  g.sim.fsm.dispatch(GAME_EVENT.PAUSE_PHOTO);
  g.scene.updateMatrixWorld(true);
  const before = snapshotWorld(g, 20);
  for (let t = 0; t < 60; t++) {
    g.sim.savePrevState();
    g.sim.stepPhysics(FIXED_DT);
  }
  g.scene.updateMatrixWorld(true);
  const after = snapshotWorld(g, 80);
  g.sim.fsm.dispatch(GAME_EVENT.RESUME_PHOTO);
  return [before, after];
}

function checkSinglePropEfficiency(s, sector, hitboxes, violations) {
  const reachable = hitboxes.isObstacleReachable(s);
  const boundX = hitboxes.CORRIDOR_BOUND_X ?? 26.0;
  const maxOuterX = boundX + 8.5;
  const maxY = (hitboxes.CORRIDOR_MAX_REACH_Y ?? 21.3) + 0.3;
  let emitted = 0;
  let badBox = 0;
  hitboxes.forEachObstacleHitbox(s, (cx, cy, _cz, hx, hy, hz, _dmg, rotY = 0) => {
    emitted++;
    const ex = rotY ? hx * Math.abs(Math.cos(rotY)) + hz * Math.abs(Math.sin(rotY)) : hx;
    const relTop = cy - s.currPos.y + hy;
    const okBox =
      hitboxes.isObstacleBoxReachable(cx, cy, hx, hy, hz, rotY, s.currPos.y) &&
      Math.abs(cx) + ex <= maxOuterX &&
      relTop <= maxY;
    if (!okBox) badBox++;
  });
  const badCenter = reachable && Math.abs(s.currPos.x) > boundX;
  if (badBox > 0 || badCenter || (reachable && emitted === 0) || (!reachable && emitted > 0)) {
    violations.push({
      label: `corridor_efficiency/${sector}`,
      tick: 0,
      rule: 'zero_unreachable_obstacle_waste',
      kind: s.kind,
      x: r3(s.currPos.x),
      reachable,
      emitted,
      badBox,
      badCenter,
    });
  }
}

async function auditCorridorObstacleEfficiency(createHeadlessGame, repoRoot, violations) {
  const hitboxes = await import(pathToFileURL(path.join(repoRoot, 'src/physics/geometry.js')).href);
  if (typeof hitboxes.isObstacleReachable !== 'function') return;
  const g = createHeadlessGame({ aspect: 16 / 9, seed: 0x5eed4001 });
  const lists = [
    ['S1', g.sceneryList],
    ['S2', g.canyonSceneryList],
    ['S3', g.jungleSceneryList],
  ];
  for (const [sector, list] of lists) {
    for (let i = 0; i < list.length; i++) {
      checkSinglePropEfficiency(list[i], sector, hitboxes, violations);
    }
  }
}

/** Runs all deterministic world-recording suites and validates all invariants. */
export async function runWorldAudit({ repoRoot = REPO_ROOT, matrixTicks = 405, checkPhoto = true } = {}) {
  const { createHeadlessGame, seedMathRandom } = await import(
    pathToFileURL(path.join(repoRoot, 'scripts/st4d/bootstrap.mjs')).href
  );
  const { FIXED_DT } = await import(pathToFileURL(path.join(repoRoot, 'src/core/math.js')).href);

  const scenarios = {
    perf_matrix: recordPerfMatrix(createHeadlessGame, seedMathRandom, FIXED_DT, matrixTicks),
    natural_sector1: recordNaturalSector(createHeadlessGame, seedMathRandom, FIXED_DT, 1),
    natural_sector2: recordNaturalSector(createHeadlessGame, seedMathRandom, FIXED_DT, 2),
    natural_sector3: recordNaturalSector(createHeadlessGame, seedMathRandom, FIXED_DT, 3),
    lifecycle_death_retry: recordDeathAndRetry(createHeadlessGame, seedMathRandom, FIXED_DT),
  };

  if (checkPhoto) {
    scenarios.lifecycle_photo_pause = await recordPhotoPause(
      createHeadlessGame,
      seedMathRandom,
      FIXED_DT,
      repoRoot
    );
  }

  const violations = [];
  let frameCount = 0;
  for (const [stage, frames] of Object.entries(scenarios.perf_matrix)) {
    for (const f of frames) {
      frameCount++;
      violations.push(...checkFrameInvariants(f, `matrix/${stage}`));
    }
  }
  for (const key of ['natural_sector1', 'natural_sector2', 'natural_sector3', 'lifecycle_death_retry']) {
    for (const f of scenarios[key]) {
      frameCount++;
      violations.push(...checkFrameInvariants(f, key));
    }
  }
  if (scenarios.lifecycle_photo_pause) {
    const [b, a] = scenarios.lifecycle_photo_pause;
    frameCount += 2;
    if (
      b.state.worldScrollZ !== a.state.worldScrollZ ||
      JSON.stringify(b.ship.pos) !== JSON.stringify(a.ship.pos)
    ) {
      violations.push({ label: 'lifecycle_photo_pause', tick: a.tick, rule: 'photo_mode_freezes_world' });
    }
  }
  await auditCorridorObstacleEfficiency(createHeadlessGame, repoRoot, violations);

  return { repoRoot, matrixTicks, frameCount, violations, scenarios };
}

function approxEq(a, b, eps = 0.002) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= eps;
  return false;
}

function diffSingleFrame(bf, cf, label, eps) {
  const diffs = [];
  const tick = bf.tick;

  for (const k of Object.keys(bf.state)) {
    if (!approxEq(bf.state[k], cf.state[k], eps)) {
      diffs.push({ label, tick, cat: `state.${k}`, base: bf.state[k], cand: cf.state[k] });
    }
  }
  for (const k of ['pos', 'cam']) {
    if ([0, 1, 2].some((a) => !approxEq(bf.ship[k][a], cf.ship[k][a], eps))) {
      diffs.push({ label, tick, cat: `ship.${k}`, base: bf.ship[k], cand: cf.ship[k] });
    }
  }
  if (!approxEq(bf.ship.focal, cf.ship.focal, eps)) {
    diffs.push({ label, tick, cat: 'ship.focal', base: bf.ship.focal, cand: cf.ship.focal });
  }
  diffBosses(bf, cf, label, eps, diffs);
  diffDynamicPools(bf, cf, label, eps, diffs);
  diffSceneryLists(bf, cf, label, eps, diffs);
  return diffs;
}

function diffBosses(bf, cf, label, eps, diffs) {
  const keys = ['vis', 'sub', 'atk', 'hp', 'scale', 'hullY', 'beam'];
  for (const bk of ['b1', 'b2', 'b3']) {
    const bb = bf.bosses[bk];
    const cb = cf.bosses[bk];
    const changed =
      keys.some((k) => !approxEq(bb[k], cb[k], eps)) ||
      [0, 1, 2].some((a) => !approxEq(bb.anchor[a], cb.anchor[a], eps));
    if (changed) diffs.push({ label, tick: bf.tick, cat: `boss.${bk}`, base: bb, cand: cb });
  }
}

function diffDynamicPools(bf, cf, label, eps, diffs) {
  if (bf.rings.length !== cf.rings.length || JSON.stringify(bf.rings) !== JSON.stringify(cf.rings)) {
    diffs.push({ label, tick: bf.tick, cat: 'rings', base: bf.rings, cand: cf.rings });
  }
  if (bf.enemies.length !== cf.enemies.length) {
    diffs.push({ label, tick: bf.tick, cat: 'enemies.count', base: bf.enemies.length, cand: cf.enemies.length });
  } else {
    for (let j = 0; j < bf.enemies.length; j++) {
      const be = bf.enemies[j];
      const ce = cf.enemies[j];
      const same =
        be[0] === ce[0] &&
        be[1] === ce[1] &&
        be[2] === ce[2] &&
        approxEq(be[3], ce[3], eps) &&
        approxEq(be[4], ce[4], eps) &&
        approxEq(be[5], ce[5], eps);
      if (!same) {
        diffs.push({ label, tick: bf.tick, cat: `enemies[${j}]`, base: be, cand: ce });
        break;
      }
    }
  }
  if (bf.projCount !== cf.projCount) {
    diffs.push({ label, tick: bf.tick, cat: 'proj.count', base: bf.projCount, cand: cf.projCount });
  }
}

function diffSceneryLists(bf, cf, label, eps, diffs) {
  for (const sk of ['s1', 's2', 's3']) {
    const bs = bf.scenery[sk];
    const cs = cf.scenery[sk];
    if (bs.length !== cs.length) {
      diffs.push({ label, tick: bf.tick, cat: `scenery.${sk}.len`, base: bs.length, cand: cs.length });
      continue;
    }
    for (let j = 0; j < bs.length; j++) {
      const same =
        bs[j][1] === cs[j][1] &&
        approxEq(bs[j][2], cs[j][2], eps) &&
        approxEq(bs[j][3], cs[j][3], eps) &&
        approxEq(bs[j][4], cs[j][4], eps);
      if (!same) {
        diffs.push({ label, tick: bf.tick, cat: `scenery.${sk}[${j}]`, base: bs[j], cand: cs[j] });
        break;
      }
    }
  }
  if (!approxEq(bf.scenery.wfZ, cf.scenery.wfZ, eps) || bf.scenery.s3Backdrop !== cf.scenery.s3Backdrop) {
    diffs.push({
      label,
      tick: bf.tick,
      cat: 'scenery.wf',
      base: [bf.scenery.wfZ, bf.scenery.s3Backdrop],
      cand: [cf.scenery.wfZ, cf.scenery.s3Backdrop],
    });
  }
}

function summarizeDiffs(baseFrames, candFrames, label, eps) {
  const diffs = [];
  const len = Math.min(baseFrames.length, candFrames.length);
  for (let i = 0; i < len; i++) {
    diffs.push(...diffSingleFrame(baseFrames[i], candFrames[i], label, eps));
  }
  const byCat = {};
  for (const d of diffs) byCat[d.cat] = (byCat[d.cat] || 0) + 1;
  return { totalDiffs: diffs.length, byCat, first3: diffs.slice(0, 3) };
}

/** Compares two world audit reports across perf:matrix and natural sector scenarios. */
export function diffWorldReports(base, cand, { eps = 0.002 } = {}) {
  const summary = {};
  for (const stage of Object.keys(base.scenarios.perf_matrix)) {
    summary[`matrix/${stage}`] = summarizeDiffs(
      base.scenarios.perf_matrix[stage],
      cand.scenarios.perf_matrix[stage],
      `matrix/${stage}`,
      eps
    );
  }
  for (const key of ['natural_sector1', 'natural_sector2', 'natural_sector3']) {
    if (!base.scenarios[key] || !cand.scenarios[key]) continue;
    summary[key] = summarizeDiffs(base.scenarios[key], cand.scenarios[key], key, eps);
  }
  return summary;
}

function runGitWorktreeDiff(baseRef) {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'iron-bastion-world-diff-'));
  const wtDir = path.join(tmpDir, 'base');
  const baseJson = path.join(tmpDir, 'base.json');
  const candJson = path.join(tmpDir, 'cand.json');
  const selfScript = fileURLToPath(import.meta.url);
  try {
    execFileSync('git', ['worktree', 'add', '--detach', wtDir, baseRef], { cwd: REPO_ROOT, stdio: 'pipe' });
    symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(wtDir, 'node_modules'));
    execFileSync(process.execPath, [selfScript, 'record', wtDir, baseJson], { cwd: REPO_ROOT, stdio: 'pipe' });
    execFileSync(process.execPath, [selfScript, 'record', REPO_ROOT, candJson], { cwd: REPO_ROOT, stdio: 'pipe' });
    const base = JSON.parse(readFileSync(baseJson, 'utf8'));
    const cand = JSON.parse(readFileSync(candJson, 'utf8'));
    const diff = diffWorldReports(base, cand);
    console.log(JSON.stringify({ baseRef, diff }, null, 2));
  } finally {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', wtDir], { cwd: REPO_ROOT, stdio: 'pipe' });
    } catch (_) {}
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runCli() {
  const [, , mode, arg1, arg2] = process.argv;
  if (mode === 'invariants') {
    const res = await runWorldAudit({ repoRoot: REPO_ROOT });
    const payload = {
      ok: res.violations.length === 0,
      frameCount: res.frameCount,
      matrixTicks: res.matrixTicks,
      violationsCount: res.violations.length,
      violations: res.violations.slice(0, 10),
    };
    console.log(JSON.stringify(payload, null, 2));
    if (!payload.ok) process.exit(1);
    return;
  }
  if (mode === 'record') {
    const res = await runWorldAudit({ repoRoot: path.resolve(arg1), checkPhoto: false });
    writeFileSync(arg2, JSON.stringify({ frameCount: res.frameCount, scenarios: res.scenarios }));
    return;
  }
  if (mode === 'diff') {
    runGitWorktreeDiff(arg1 || 'HEAD~1');
    return;
  }
  console.error('Usage: verify_world.mjs invariants | record <repoRoot> <outJson> | diff <baseRef>');
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli();
}
