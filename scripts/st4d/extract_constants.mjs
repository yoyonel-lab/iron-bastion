#!/usr/bin/env node
/**
 * Dynamic constants manifest extractor for Iron Bastion ST4D v2.
 *
 * Produces `docs/data/st4d.constants.json` using two strict provenances:
 *   - "probe": executing real engine modules and observing runtime behavior;
 *   - "scan": structural regex scan on source files (file + line + expr).
 *
 * Usage: node scripts/st4d/extract_constants.mjs [--out docs/data/st4d.constants.json]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { FIXED_DT } from '../../src/core/math.js';
import { PRESETS } from '../../src/core/settings.js';
import { SIM_EVENT } from '../../src/core/outbox.js';
import { GAME_STATE, GAME_EVENT, FSM_DURATIONS, TRANSITIONS } from '../../src/core/gameFsm.js';
import { SEQ_DURATIONS } from '../../src/gameplay/transitionDirector.js';
import { CORRIDOR_MIN_Z, CORRIDOR_MAX_Z } from '../../src/entities/scenery.js';
import { createGameState } from '../../src/gameplay/state.js';
import { createCameraRig, BANK_TILT_ANGLE, BANK_TURN_BOOST } from '../../src/gameplay/cameraRig.js';
import { ROLL_DOUBLE_TAP_WINDOW_SEC } from '../../src/input/actions.js';
import { getEnemyMaxHp, stepEnemyMotion, fireEnemyAttack } from '../../src/gameplay/patterns.js';
import {
  SHIP_PART_SPECS,
  SHIP_PART_IDS,
  REPAIR_PRIORITY_ORDER,
  DAMAGE_TYPE_PROFILES,
  createShipDamageState,
  applyShipPartDamage,
} from '../../src/gameplay/shipDamage.js';
import { createHeadlessGame, installProbeShip } from './bootstrap.mjs';
import { probeBgmScores, probeDebrisPool, probeModelCatalog } from './probe_catalog.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const DEFAULT_OUT = path.join(ROOT, 'docs/data/st4d.constants.json');

const r4 = (v) => Number(v.toFixed(4));

function buildScanResult(file, line, expr, match, fields) {
  const out = { provenance: 'scan', src: { file, line, expr } };
  if (fields === 'array') {
    out.values = match[1].split(',').map((s) => Number(s.trim()));
  } else if (fields) {
    fields.forEach((f, idx) => {
      out[f] = match[idx + 1] !== undefined ? Number(match[idx + 1]) : null;
    });
  } else {
    out.value = Number(match[1]);
  }
  return out;
}

function scanLit(file, re, fields) {
  const lines = readFileSync(path.join(ROOT, file), 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (m) return buildScanResult(file, i + 1, m[0].trim().slice(0, 140), m, fields);
  }
  return { src: { file }, error: 'pattern_not_found', pattern: String(re) };
}

function scanLitM(file, re, fields) {
  const src = readFileSync(path.join(ROOT, file), 'utf8');
  const m = src.match(re);
  if (!m) return { src: { file }, error: 'pattern_not_found', pattern: String(re) };
  const line = src.slice(0, m.index).split('\n').length;
  return buildScanResult(file, line, m[0].replace(/\s+/g, ' ').trim().slice(0, 140), m, fields);
}

function probeSeqDurations() {
  const seq = {};
  for (const [key, val] of Object.entries(SEQ_DURATIONS)) {
    seq[key] = {
      value: r4(val),
      unit: 's',
      provenance: 'probe',
      src: { file: 'src/gameplay/transitionDirector.js', symbol: `SEQ_DURATIONS.${key}` },
    };
  }
  return seq;
}

function probeShipDecomposition() {
  const parts = {};
  for (const id of SHIP_PART_IDS) {
    const s = SHIP_PART_SPECS[id];
    parts[id] = {
      shaderIdx: s.shaderIdx,
      maxHp: s.maxHp,
      parent: s.parent || 'none',
      side: s.side,
      detachable: s.detachable,
      hitboxIds: [...s.hitboxIds],
    };
  }
  const snap = (ds) => ({
    driftX: r4(ds.perf.driftX),
    bankBias: r4(ds.perf.bankBias),
    steerXMul: r4(ds.perf.steerXMul),
    steerYMul: r4(ds.perf.steerYMul),
    dampingMul: r4(ds.perf.dampingMul),
    rollDuration: r4(ds.perf.rollDuration),
    rollCooldown: r4(ds.perf.rollCooldown),
    rollImpulse: r4(ds.perf.rollImpulse),
    boostRegenMul: r4(ds.perf.boostRegenMul),
    boostDrainMul: r4(ds.perf.boostDrainMul),
    cruiseSpeedMul: r4(ds.perf.cruiseSpeedMul),
    boostSpeedMul: r4(ds.perf.boostSpeedMul),
    lockChargeSec: r4(ds.perf.lockChargeSec),
    leftCannonOnline: ds.perf.leftCannonOnline,
    rightCannonOnline: ds.perf.rightCannonOnline,
    detachedCount: ds.perf.detachedCount,
    integrityPct: ds.perf.integrityPct,
  });
  const dsTip = createShipDamageState();
  applyShipPartDamage(dsTip, { partId: 'wing_tip_r', amount: 30, impactType: 'terrain' });
  const dsInner = createShipDamageState();
  applyShipPartDamage(dsInner, { partId: 'wing_inner_r', amount: 50, impactType: 'boss_physical' });
  const dsOneG = createShipDamageState();
  applyShipPartDamage(dsOneG, { partId: 'gdiff_r', amount: 60, impactType: 'boss_physical' });
  const dsBothG = createShipDamageState();
  applyShipPartDamage(dsBothG, { partId: 'gdiff_l', amount: 60, impactType: 'boss_physical' });
  applyShipPartDamage(dsBothG, { partId: 'gdiff_r', amount: 60, impactType: 'boss_physical' });

  return {
    partCount: SHIP_PART_IDS.length,
    repairOrder: [...REPAIR_PRIORITY_ORDER],
    parts,
    impactProfiles: DAMAGE_TYPE_PROFILES,
    handlingBounds: {
      intact: snap(createShipDamageState()),
      oneWingTipLost: snap(dsTip),
      oneWingInnerLost: snap(dsInner),
      oneGdiffLost: snap(dsOneG),
      bothGdiffsLost: snap(dsBothG),
    },
    provenance: 'probe',
    src: { file: 'src/gameplay/shipDamage.js', symbol: 'SHIP_PART_SPECS' },
  };
}

function probeFsmManifest() {
  const states = Object.values(GAME_STATE);
  const events = Object.values(GAME_EVENT);
  const durations = {};
  for (const [k, v] of Object.entries(FSM_DURATIONS)) durations[k] = r4(v);
  let transitionEdges = 0;
  for (const row of Object.values(TRANSITIONS)) transitionEdges += Object.keys(row).length;
  return {
    stateCount: states.length,
    eventCount: events.length,
    transitionEdges,
    states,
    events,
    durations,
    provenance: 'probe',
    src: { file: 'src/core/gameFsm.js', symbol: 'GAME_STATE' },
  };
}

function buildRigProbe() {
  const { state, kin, keys } = createGameState();
  const rig = createCameraRig({
    state,
    kin,
    keys,
    arwing: { hexMat: { opacity: 0 }, rollRibbon: null },
    arenas: { projectilePool: { activeCount: 0, slots: [] }, enemyPoolList: [], ringPoolList: [] },
    outbox: { emit() {} },
    getActiveScenery: () => [],
  });
  return { rig, state, kin, keys };
}

function sweepAxisBounds(rig, state, kin, axisKey, velKey, posKey) {
  let minVal = Infinity;
  let maxVal = -Infinity;
  let vMax = 0;
  for (const dir of [1, -1]) {
    state[axisKey] = dir;
    for (let i = 0; i < 900; i++) {
      rig.stepShipRig(FIXED_DT);
      minVal = Math.min(minVal, kin.shipPos[posKey]);
      maxVal = Math.max(maxVal, kin.shipPos[posKey]);
      vMax = Math.max(vMax, Math.abs(kin.shipVel[velKey]));
    }
  }
  state[axisKey] = 0;
  return { min: r4(minVal), max: r4(maxVal), span: r4(maxVal - minVal), vMax: r4(vMax) };
}

function probeEnvelope() {
  const { rig, state, kin } = buildRigProbe();
  const x = sweepAxisBounds(rig, state, kin, 'touchX', 'x', 'x');
  const y = sweepAxisBounds(rig, state, kin, 'touchY', 'y', 'y');
  return {
    boundsX: {
      min: x.min,
      max: x.max,
      span: x.span,
      unit: 'u',
      provenance: 'probe',
      src: { file: 'src/gameplay/cameraRig.js:stepShipRig', expr: 'clamp(shipPos.x + shipVel.x*dt, lo, hi)' },
    },
    boundsY: {
      min: y.min,
      max: y.max,
      span: y.span,
      unit: 'u',
      provenance: 'probe',
      src: {
        file: 'src/gameplay/cameraRig.js:stepShipRig',
        expr: 'clamp(shipPos.y + shipVel.y*dt, floor+lo, floor+hi)',
      },
      note: 'relative to floor (plateauY = 0 standard, 14.0 Amazon upper plateau)',
    },
    steerSpeedX: {
      value: x.vMax,
      unit: 'u/s',
      provenance: 'probe',
      src: { file: 'src/gameplay/cameraRig.js:stepShipRig' },
    },
    steerSpeedY: {
      value: y.vMax,
      unit: 'u/s',
      provenance: 'probe',
      src: { file: 'src/gameplay/cameraRig.js:stepShipRig' },
    },
  };
}

function settleThrustSpeed(rig, state, keys, keyName, steps) {
  if (keyName) keys.add(keyName);
  let extreme = keyName === 'KeyC' ? Infinity : 0;
  for (let i = 0; i < steps; i++) {
    rig.stepThrustAndSpeed(FIXED_DT);
    extreme = keyName === 'KeyC' ? Math.min(extreme, state.worldSpeed) : Math.max(extreme, state.worldSpeed);
  }
  if (keyName) keys.delete(keyName);
  return extreme;
}

function probeFocalConvergence(rig, kin) {
  const cases = [
    ['cruise', 0, 20],
    ['boost', 2, 16],
    ['brake', -1.2, 25],
  ];
  const out = {};
  for (const [label, offset, target] of cases) {
    for (let i = 0; i < 900; i++) rig.stepCorridorCamera(FIXED_DT, offset, target);
    out[label] = r4(kin.focal);
  }
  return out;
}

function probeSpeedsAndRoll() {
  const { rig, state, kin, keys } = buildRigProbe();
  for (let i = 0; i < 600; i++) rig.stepThrustAndSpeed(FIXED_DT);
  const nominal = state.worldSpeed;
  const boostMax = settleThrustSpeed(rig, state, keys, 'Space', 600);
  const brakeMin = settleThrustSpeed(rig, state, keys, 'KeyC', 600);
  const focal = probeFocalConvergence(rig, kin);

  state.rollBufferTimer = 0.01;
  rig.stepShipRig(FIXED_DT);
  return {
    speeds: {
      nominal: {
        value: r4(nominal),
        unit: 'u/s',
        provenance: 'probe',
        src: { file: 'src/gameplay/cameraRig.js:stepThrustAndSpeed' },
      },
      boostMax: {
        value: r4(boostMax),
        unit: 'u/s',
        provenance: 'probe',
        src: { file: 'src/gameplay/cameraRig.js:stepThrustAndSpeed' },
      },
      brakeMin: {
        value: r4(brakeMin),
        unit: 'u/s',
        provenance: 'probe',
        src: { file: 'src/gameplay/cameraRig.js:stepThrustAndSpeed' },
      },
    },
    focal: {
      ...focal,
      unit: 'mm',
      provenance: 'probe',
      src: { file: 'src/gameplay/cameraRig.js:stepCorridorCamera' },
    },
    roll: {
      duration: {
        value: r4(state.rollTimer),
        unit: 's',
        provenance: 'probe',
        src: { file: 'src/gameplay/cameraRig.js:stepShipRig' },
      },
      cooldown: {
        value: r4(state.rollCooldown),
        unit: 's',
        provenance: 'probe',
        src: { file: 'src/gameplay/cameraRig.js:stepShipRig' },
      },
      lateralImpulse: {
        value: r4(Math.abs(kin.shipVel.x)),
        unit: 'u/s',
        provenance: 'probe',
        src: { file: 'src/gameplay/cameraRig.js:stepShipRig' },
      },
      doubleTapWindow: {
        value: r4(ROLL_DOUBLE_TAP_WINDOW_SEC),
        unit: 's',
        provenance: 'probe',
        src: { file: 'src/input/actions.js', symbol: 'ROLL_DOUBLE_TAP_WINDOW_SEC' },
      },
      bankTiltAngle: {
        value: r4(BANK_TILT_ANGLE),
        unit: 'rad',
        provenance: 'probe',
        src: { file: 'src/gameplay/cameraRig.js', symbol: 'BANK_TILT_ANGLE' },
      },
      bankTurnBoost: {
        value: r4(BANK_TURN_BOOST),
        unit: 'mul',
        provenance: 'probe',
        src: { file: 'src/gameplay/cameraRig.js', symbol: 'BANK_TURN_BOOST' },
      },
    },
  };
}

function zeroCrossingFreqHz(arr, duration) {
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  let crossings = 0;
  for (let i = 1; i < arr.length; i++) {
    if ((arr[i - 1] - mean) * (arr[i] - mean) < 0) crossings++;
  }
  return r4(crossings / 2 / duration);
}

function probeSinglePatternMotion(kind, pattern) {
  const duration = 60;
  const steps = Math.round(duration / FIXED_DT);
  const e = {
    kind,
    pattern,
    currPos: new THREE.Vector3(0, 10, -100),
    baseX: 0,
    baseY: 10,
    patternOffset: 0.37,
    floorY: 0,
    age: 0,
    animPitch: 0,
    isDiving: false,
    spiderLift: 0,
    caimanJaw: 0,
  };
  const xs = [];
  const ys = [];
  let z0 = 0;
  let z1 = 0;
  for (let i = 0; i < steps; i++) {
    e.age += FIXED_DT;
    stepEnemyMotion(e, FIXED_DT);
    if (i === 10) z0 = e.currPos.z;
    if (i === steps - 1) z1 = e.currPos.z;
    if (i > 60) {
      xs.push(e.currPos.x - e.baseX);
      ys.push(e.currPos.y - e.baseY);
    }
  }
  return {
    zSpeed: r4((z1 - z0) / (duration - 10 * FIXED_DT)),
    ampX: r4(Math.max(...xs.map(Math.abs))),
    freqX: zeroCrossingFreqHz(xs, duration),
    ampY: r4(Math.max(...ys.map(Math.abs))),
    freqY: zeroCrossingFreqHz(ys, duration),
    xRelMin: r4(Math.min(...xs)),
    xRelMax: r4(Math.max(...xs)),
    yRelMin: r4(Math.min(...ys)),
    yRelMax: r4(Math.max(...ys)),
  };
}

function probeEnemyFire(kind) {
  const e = { kind, fireTimer: 0, currPos: new THREE.Vector3(10, 8, -100), fireCdInit: 1.0 };
  const bolts = [];
  fireEnemyAttack(e, new THREE.Vector3(0, 6.5, 0), (_from, dir, speed, silent) => {
    bolts.push({ speed, silent: Boolean(silent), dir: new THREE.Vector3(dir.x, dir.y, dir.z).normalize() });
  });
  const aim = new THREE.Vector3(-10, -1.5, 100).normalize();
  const spread =
    bolts.length > 1
      ? bolts.map((b) => r4((Math.acos(THREE.MathUtils.clamp(aim.dot(b.dir), -1, 1)) * 180) / Math.PI))
      : [0];
  return {
    boltCount: bolts.length,
    boltSpeeds: [...new Set(bolts.map((b) => b.speed))],
    spreadAnglesDeg: [...new Set(spread)],
    cooldown: r4(e.fireTimer),
    silentMask: bolts.map((b) => Number(b.silent)),
    provenance: 'probe',
  };
}

function probePatterns(kinds) {
  const defaultPattern = {
    xfoil: 'weave',
    skimmer: 'weave',
    frigate: 'weave',
    crawler: 'hover_turret',
    gunship: 'strafe',
    interceptor: 'corkscrew',
    wasp: 'canopy_dive',
    piranha: 'caiman_stalk',
    cayman: 'spider_pounce',
  };
  const all = [
    'weave',
    'corkscrew',
    'strafe',
    'ambush',
    'hover_turret',
    'canopy_dive',
    'macaw_flock',
    'caiman_stalk',
    'spider_pounce',
  ];
  const res = {};
  for (const kind of kinds) {
    for (const pattern of all) {
      res[`${kind}/${pattern}`] = probeSinglePatternMotion(kind, pattern);
    }
    res[`${kind}/fire`] = probeEnemyFire(kind);
    res[`${kind}/meta`] = { defaultPattern: defaultPattern[kind] ?? 'weave', maxHp: getEnemyMaxHp(kind) };
  }
  return res;
}

function collectProjectiles(projectilePool, stats) {
  for (let k = 0; k < projectilePool.activeCount; k++) {
    const p = projectilePool.slots[projectilePool.activeIndices[k]];
    const entry = JSON.stringify({ speed: r4(p.vel.length()), damage: p.damage, life: r4(p.life) });
    (p.fromPlayer ? stats.player : stats.enemy).add(entry);
  }
}

function probeHomingBolt(g, keepAlive) {
  const { projectilePool, enemyPoolList } = g.arenas;
  const target = enemyPoolList[0].slots[enemyPoolList[0].activeIndices[0]] ?? g.arenas.acquireEnemy('xfoil');
  target.currPos.set(0, 12, -60);
  g.sim.spawnHomingBolt(target);
  let homing = null;
  for (let i = 0; i < 90; i++) {
    g.sim.stepPhysics(FIXED_DT);
    keepAlive();
    for (let k = 0; k < projectilePool.activeCount; k++) {
      const p = projectilePool.slots[projectilePool.activeIndices[k]];
      if (p.homing && p.mesh.visible) {
        homing = { speedInitial: 135, speedSteerMax: r4(p.vel.length()), damage: p.damage, life: r4(p.life) };
      }
    }
  }
  return homing ?? { error: 'homing_bolt_not_captured' };
}

function probeWeapons() {
  const g = createHeadlessGame({ seed: 0x51ee });
  const keepAlive = installProbeShip(g.state);
  g.sim.startMission();
  g.state.autoFire = true;
  for (let i = 0; i < 150; i++) {
    g.sim.stepPhysics(FIXED_DT);
    keepAlive();
  }
  const stats = { player: new Set(), enemy: new Set() };
  let fireCooldownPeak = 0;
  for (let i = 0; i < 120; i++) {
    g.sim.stepPhysics(FIXED_DT);
    keepAlive();
    fireCooldownPeak = Math.max(fireCooldownPeak, g.state.fireCooldown);
    collectProjectiles(g.arenas.projectilePool, stats);
  }
  const homing = probeHomingBolt(g, keepAlive);
  const parse = (set) => [...set].map((s) => JSON.parse(s));
  const maxLife = (arr) => arr.reduce((m, e) => Math.max(m, e.life), 0);
  const player = parse(stats.player);
  const enemy = parse(stats.enemy);
  return {
    playerLaser: {
      speed: player[0]?.speed ?? null,
      damage: player[0]?.damage ?? null,
      life: player.length ? r4(maxLife(player)) : null,
      provenance: 'probe',
      src: { file: 'src/gameplay/combatSystem.js:spawnPlayerLaser' },
    },
    enemyBolt: {
      speeds: [...new Set(enemy.map((e) => e.speed))],
      damage: enemy[0]?.damage ?? null,
      life: enemy.length ? r4(maxLife(enemy)) : null,
      provenance: 'probe',
      src: { file: 'src/gameplay/combatSystem.js:spawnEnemyBolt' },
    },
    fireCooldown: {
      value: r4(fireCooldownPeak),
      unit: 's',
      provenance: 'probe',
      src: { file: 'src/gameplay/combatSystem.js:stepWeaponsAndLock' },
    },
    homing,
  };
}

function summarizeCycleDurations(events) {
  const cycle = {};
  for (let i = 1; i < events.length; i++) {
    const key = `${events[i - 1].to}->${events[i].to}`;
    if (!cycle[key]) cycle[key] = [];
    cycle[key].push(r4(events[i].t - events[i - 1].t));
  }
  return cycle;
}

function sampleBossTick(b, simTime, acc) {
  if (b.beamGroup && b.beamState !== acc.lastBeam) {
    acc.beamEvents.push({ from: acc.lastBeam, to: b.beamState, t: r4(simTime), subPhase: b.subPhase });
    acc.lastBeam = b.beamState;
  }
  if (b.isSerpentine && b.atkState !== acc.lastAtk) {
    acc.atkEvents.push({ from: acc.lastAtk, to: b.atkState, t: r4(simTime), subPhase: b.subPhase });
    acc.lastAtk = b.atkState;
  }
  for (const bar of b.barbettes || []) {
    if (bar.muzzle?.visible) acc.teleMaxCd = Math.max(acc.teleMaxCd, bar.fireCooldown);
    if (bar.fireCooldown > 0.01 && bar.fireCooldown < 3) acc.barbCdSamples.push(bar.fireCooldown);
  }
}

function probeBossLevel(level) {
  const g = createHeadlessGame({ seed: 0x6010 + level });
  const keepAlive = installProbeShip(g.state);
  g.sim.startMission({ startLevel: level });
  const b = level === 3 ? g.boaBoss : level === 2 ? g.canyonBoss : g.boss;
  const acc = {
    beamEvents: [],
    atkEvents: [],
    lastBeam: 'IDLE',
    lastAtk: b.atkState || 'STALK',
    teleMaxCd: 0,
    barbCdSamples: [],
  };

  for (let i = 0; i < 60 * 95; i++) {
    g.sim.stepPhysics(FIXED_DT);
    keepAlive();
    g.scene.updateMatrixWorld(true);
    if (g.state.phase === 2) sampleBossTick(b, g.state.simTime, acc);
  }

  const out = {
    level,
    hasCentralBeam: Boolean(b.beamGroup),
    beamCount: b.eyeBeams ? b.eyeBeams.length : b.beamGroup ? 1 : 0,
    isSerpentine: Boolean(b.isSerpentine),
    beamStateMachine: {
      transitions: acc.beamEvents.slice(0, 12),
      cycleDurations: summarizeCycleDurations(acc.beamEvents),
      provenance: 'probe',
      src: { file: 'src/gameplay/bossSystem.js', symbols: 'stepBossCentralBeam' },
    },
    barbette: {
      fireCooldownMin: acc.barbCdSamples.length ? r4(Math.min(...acc.barbCdSamples)) : null,
      fireCooldownMax: acc.barbCdSamples.length ? r4(Math.max(...acc.barbCdSamples)) : null,
      telegraphMaxCdVisible: r4(acc.teleMaxCd),
      provenance: 'probe',
      src: { file: 'src/gameplay/bossSystem.js:stepSingleBarbette' },
    },
  };
  if (b.isSerpentine) {
    out.boaAtkStateMachine = {
      transitions: acc.atkEvents.slice(0, 12),
      cycleDurations: summarizeCycleDurations(acc.atkEvents),
      provenance: 'probe',
      src: { file: 'src/gameplay/bossSystem.js', symbols: 'stepBoaCombatAI' },
    };
  }
  return out;
}

function probePools(g) {
  const { arenas } = g;
  const enemies = {};
  let enemyTotalCapacity = 0;
  for (const [kind, pool] of Object.entries(arenas.enemyPools)) {
    const s = pool.slots[0];
    enemyTotalCapacity += pool.capacity;
    enemies[kind] = {
      capacity: pool.capacity,
      radius: r4(s.radius),
      score: s.scoreVal,
      maxHp: getEnemyMaxHp(kind),
    };
  }
  return {
    projectile: { capacity: arenas.projectilePool.capacity },
    enemyTotalCapacity,
    enemies,
    rings: { standard: arenas.ringPools.standard.capacity, upgrade: arenas.ringPools.upgrade.capacity },
    fireball: { capacity: arenas.fireballPool.capacity },
    debris: probeDebrisPool(arenas),
  };
}

function probeCameraFovs() {
  const cam = new THREE.PerspectiveCamera(61.9, 16 / 9, 0.3, 620);
  const measure = (fl) => {
    cam.setFocalLength(fl);
    return r4(cam.fov);
  };
  return {
    bootFovDeg: scanLit(
      'src/graphics/GraphicEngine.js',
      /new THREE\.PerspectiveCamera\(([\d.]+), window\.innerWidth \/ window\.innerHeight, ([\d.]+), (\d+)\)/,
      ['bootFovDeg', 'near', 'far']
    ),
    designFocalLength: scanLit('src/graphics/GraphicEngine.js', /camera\.setFocalLength\((\d+)\)/),
    fovAtCruise: {
      value: measure(20),
      unit: 'deg',
      provenance: 'probe',
      src: { file: 'THREE.PerspectiveCamera.setFocalLength(20)' },
    },
    fovAtBoost: { value: measure(16), unit: 'deg', provenance: 'probe' },
    fovAtBrake: { value: measure(25), unit: 'deg', provenance: 'probe' },
    cameraRig: {
      followFractionX: scanLit(
        'src/gameplay/cameraRig.js',
        /camTargetX = isOrbitBoss \? [\d.]+ : kin\.shipPos\.x \* ([\d.]+)/
      ),
      followFractionY: scanLit(
        'src/gameplay/cameraRig.js',
        /baseFloor \+ [\d.]+ \+ \(localY - ([\d.]+)\) \* ([\d.]+)/,
        ['neutralAltitude', 'fraction']
      ),
      lookFractionX: scanLit(
        'src/gameplay/cameraRig.js',
        /lookTargetX = isOrbitBoss \? [\d.]+ : kin\.shipPos\.x \* ([\d.]+)/
      ),
      lookFractionY: scanLitM(
        'src/gameplay/cameraRig.js',
        /lookTargetY = isOrbitBoss \? baseFloor \+ ([\d.]+) : baseFloor \+ ([\d.]+) \+ \(localY - ([\d.]+)\) \* ([\d.]+)/,
        ['orbitAlt', 'chaseAlt', 'neutralAltitude', 'fraction']
      ),
      camZ: scanLitM(
        'src/gameplay/cameraRig.js',
        /camTargetZ = isOrbitBoss \? (-?[\d.]+) : (-?[\d.]+) \+ boostOffsetZ/,
        ['orbit', 'chase']
      ),
      lookZ: scanLitM(
        'src/gameplay/cameraRig.js',
        /bossLookZ = .* : (-?[\d.]+);\n\s+const lookTargetZ = isOrbitBoss \? bossLookZ : (-?[\d.]+);/,
        ['orbit', 'chase']
      ),
      omegaCam: scanLit(
        'src/gameplay/cameraRig.js',
        /stepCriticallyDampedSpring\(kin\.camPos\.x, kin\.camVel\.x, camTargetX, ([\d.]+), dt\)/
      ),
      omegaLook: scanLitM(
        'src/gameplay/cameraRig.js',
        /\[kin\.lookPos\.x, kin\.lookVel\.x\] = stepCriticallyDampedSpring\(\n\s*kin\.lookPos\.x,\n\s*kin\.lookVel\.x,\n\s*lookTargetX,\n\s*([\d.]+),/,
        ['omega']
      ),
      cushionX: scanLit(
        'src/gameplay/cameraRig.js',
        /applyBorderCushion\(steer\.x \* ([\d.]+) \* steerXMul \+ driftX, kin\.shipPos\.x, (-?[\d.]+), ([\d.]+), ([\d.]+)\)/,
        ['vMax', 'lo', 'hi', 'cushion']
      ),
      cushionY: scanLit(
        'src/gameplay/cameraRig.js',
        /applyBorderCushion\(steer\.y \* ([\d.]+) \* steerYMul, localY, (-?[\d.]+), ([\d.]+), ([\d.]+)\)/,
        ['vMax', 'lo', 'hi', 'cushion']
      ),
      steerLerpOmega: scanLit(
        'src/gameplay/cameraRig.js',
        /velAlpha = 1 - Math\.exp\(-([\d.]+) \* dampingMul \* dt\)/
      ),
      aimClampYaw: scanLitM(
        'src/gameplay/cameraRig.js',
        /kin\.aimYaw = lerp\(\s*kin\.aimYaw,\s*clamp\(-steer\.x \* ([\d.]+) - kin\.shipVel\.x \* ([\d.]+) \+ jitterYaw, (-?[\d.]+), ([\d.]+)\)/,
        ['steerGain', 'velGain', 'lo', 'hi']
      ),
      traumaMaxRad: scanLit('src/gameplay/cameraRig.js', /maxRad = ([\d.]+);/),
    },
  };
}

function scanStageAndHitboxes() {
  return {
    stage: {
      corridorMinZ: {
        value: CORRIDOR_MIN_Z,
        unit: 'u',
        provenance: 'probe',
        src: { file: 'src/entities/scenery.js', symbol: 'CORRIDOR_MIN_Z' },
      },
      corridorMaxZ: {
        value: CORRIDOR_MAX_Z,
        unit: 'u',
        provenance: 'probe',
        src: { file: 'src/entities/scenery.js', symbol: 'CORRIDOR_MAX_Z' },
      },
      corridorSpan: {
        value: CORRIDOR_MAX_Z - CORRIDOR_MIN_Z,
        unit: 'u',
        provenance: 'derived',
        formula: 'CORRIDOR_MAX_Z - CORRIDOR_MIN_Z',
      },
      waveSchedule: {
        firstWaveAt: scanLit('src/gameplay/sector.js', /t > ([\d.]+) \+ state\.waveCursor \* ([\d.]+)/, [
          't0',
          'period',
        ]),
        maxWaves: scanLit('src/gameplay/sector.js', /state\.waveCursor < (\d+)/),
        ringAt: scanLit('src/gameplay/sector.js', /t > ([\d.]+) \+ state\.ringCursor \* ([\d.]+)/, [
          't0',
          'period',
        ]),
        maxRings: scanLit('src/gameplay/sector.js', /state\.ringCursor < (\d+)/),
        bossApproachLead: scanLit(
          'src/gameplay/sector.js',
          /state\.phaseTimer >= state\.phase1Duration - ([\d.]+)/
        ),
        junglePlateau: scanLit('src/gameplay/sector.js', /resetJungleCorridor\(plateauHeight = ([\d.]+)\)/),
      },
      enemyScreenWindow: scanLit(
        'src/gameplay/combatSystem.js',
        /const inScr = e\.currPos\.z >= (-?[\d.]+) && e\.currPos\.z <= (-?[\d.]+)/,
        ['zMin', 'zMax']
      ),
      enemyScreenXAbs: scanLit('src/gameplay/combatSystem.js', /Math\.abs\(e\.currPos\.x\) <= ([\d.]+)/),
    },
    hitboxes: {
      boltVsPlayer: scanLit('src/physics/geometry.js', /enemyBoltRadius: ([\d.]+),/),
      shipVsEnemy: scanLit('src/physics/geometry.js', /shipCoreRadius: ([\d.]+),/),
      shipRamDamage: scanLitM(
        'src/gameplay/combatSystem.js',
        /damagePlayer\((\d+)\);\n\s+detonateEnemy\(pool, e, 'ram'\);/
      ),
      ringCollect: scanLit('src/physics/geometry.js', /ringCollectRadius: ([\d.]+),/),
      invulnAfterHit: scanLit('src/gameplay/combatSystem.js', /state\.invulnTimer = ([\d.]+);/),
      boltVsEnemyMargin: scanLit('src/physics/geometry.js', /playerBoltEnemyMargin: ([\d.]+),/),
      bossShieldGenRadius: scanLit('src/physics/geometry.js', /bossShieldGenRadius: ([\d.]+),/),
      bossCoreRadius: scanLit('src/physics/geometry.js', /bossCoreRadius: ([\d.]+),/),
      novaEnemyDamage: scanLit('src/gameplay/combatSystem.js', /e\.hp -= (\d+);/),
      novaBossDamage: scanLit('src/gameplay/combatSystem.js', /damageBossArea\((\d+)\);/),
      novaDetonationZ: scanLit(
        'src/gameplay/combatSystem.js',
        /_vC\.copy\(kin\.shipPos\)\.add\(_vA\.set\(0, 0, (-?[\d.]+)\)\)/
      ),
      fireballLife: scanLit(
        'src/gameplay/combatSystem.js',
        /f\.life = big \? ([\d.]+) : silent \? [\d.]+ : ([\d.]+)/,
        ['big', 'small']
      ),
    },
    bossScans: {
      coreSpread: scanLit('src/gameplay/bossSystem.js', /const SPREAD_ANGLES = \[([-.\d, ]+)\]/, 'array'),
      beamHitRadiusSquared: scanLitM(
        'src/physics/geometry.js',
        /beamHitRadiusSqStandard: ([\d.]+),\n\s+beamHitRadiusSqSerpentine: ([\d.]+),/,
        ['standard', 'serpentine']
      ),
      beamHitCooldown: scanLit('src/gameplay/bossSystem.js', /b\.beamHitCooldown = (0\.[\d]+);/),
      beamDamage: scanLitM('src/gameplay/bossSystem.js', /damagePlayer\((\d+)\);\n\s+b\.beamHitCooldown/),
      beamChargeDuration: scanLitM(
        'src/gameplay/bossSystem.js',
        /b\.beamTimer = b\.isSerpentine \? boaDur : ([\d.]+);\n\s+b\.beamTarget\.copy/,
        ['standard']
      ),
      beamChargeSerpentine: scanLitM(
        'src/gameplay/bossSystem.js',
        /const boaDur = b\.subPhase === 'B' \? ([\d.]+) : ([\d.]+);/,
        ['phaseB', 'phaseA']
      ),
      beamFireDuration: scanLitM(
        'src/gameplay/bossSystem.js',
        /b\.beamTimer = b\.isSerpentine \? ([\d.]+) : ([\d.]+);\n\s+setBeamVis\(b, Boolean\(b\.isSerpentine\), false, true\);/,
        ['serpentine', 'standard']
      ),
      beamIdleStandard: scanLit(
        'src/gameplay/bossSystem.js',
        /else b\.beamTimer = b\.subPhase === 'B' \? ([\d.]+) : ([\d.]+);/,
        ['phaseB', 'phaseA']
      ),
      beamIdleSerpentine: scanLit(
        'src/gameplay/bossSystem.js',
        /if \(b\.isSerpentine\) b\.beamTimer = b\.subPhase === 'B' \? ([\d.]+) : ([\d.]+);/,
        ['phaseB', 'phaseA']
      ),
      barbetteBaseCd: scanLit(
        'src/gameplay/bossSystem.js',
        /const baseCd = state\.level >= 2 \? ([\d.]+) : ([\d.]+);/,
        ['lvl2', 'lvl1']
      ),
      barbetteJitter: scanLit(
        'src/gameplay/bossSystem.js',
        /bar\.fireCooldown = baseCd \+ (?:Math\.random\(\)|nextGameplayRandom\(state\)) \* ([\d.]+);/
      ),
      barbetteTelegraph: scanLit(
        'src/gameplay/bossSystem.js',
        /bar\.fireCooldown > 0 && bar\.fireCooldown <= ([\d.]+);/
      ),
      barbetteBoltSpeed: scanLit(
        'src/gameplay/bossSystem.js',
        /spawnEnemyBolt\(_vA, _vB, state\.level >= 2 \? (\d+) : (\d+)\)/,
        ['lvl2', 'lvl1']
      ),
      coreFireCooldown: scanLit(
        'src/gameplay/bossSystem.js',
        /b\.coreFireTimer = b\.isAerial \? ([\d.]+) : ([\d.]+);/,
        ['aerial', 'ground']
      ),
      coreBoltSpeed: scanLit(
        'src/gameplay/bossSystem.js',
        /spawnEnemyBolt\(_vA, _vC, b\.isAerial \? (\d+) : (\d+)/,
        ['aerial', 'ground']
      ),
      genHpByLevel: scanLit(
        'src/gameplay/bossSystem.js',
        /const genHp = lvl === 3 \? (\d+) : lvl === 2 \? (\d+) : (\d+);/,
        ['lvl3', 'lvl2', 'lvl1']
      ),
      coreMaxHp: scanLit(
        'src/gameplay/missionDirector.js',
        /b\.coreMaxHp = lvl === 3 \? (\d+) : lvl === 2 \? (\d+) : (\d+);/,
        ['lvl3', 'lvl2', 'lvl1']
      ),
      boaStalk: scanLit(
        'src/gameplay/bossSystem.js',
        /STALK: \{ next: 'WINDUP', dur: ([\d.]+), enrageDur: ([\d.]+) \}/,
        ['dur', 'enrageDur']
      ),
      boaWindup: scanLit(
        'src/gameplay/bossSystem.js',
        /WINDUP: \{ next: 'LUNGE', dur: ([\d.]+), enrageDur: ([\d.]+) \}/,
        ['dur', 'enrageDur']
      ),
      boaLunge: scanLit(
        'src/gameplay/bossSystem.js',
        /LUNGE: \{ next: 'CONSTRICT', dur: ([\d.]+), enrageDur: ([\d.]+) \}/,
        ['dur', 'enrageDur']
      ),
      boaConstrict: scanLit(
        'src/gameplay/bossSystem.js',
        /CONSTRICT: \{ next: 'STALK', dur: ([\d.]+), enrageDur: ([\d.]+) \}/,
        ['dur', 'enrageDur']
      ),
    },
  };
}

function scanObstacles() {
  return {
    shipAirframeObb: scanLitM(
      'src/physics/geometry.js',
      /cx: ([\d.-]+),\n\s+cy: ([\d.-]+),\n\s+cz: ([\d.-]+),\n\s+hx: ([\d.]+),\n\s+hy: ([\d.]+),\n\s+hz: ([\d.]+)/,
      ['cx', 'cy', 'cz', 'hx', 'hy', 'hz']
    ),
    oilrigScale: scanLit('src/entities/scenery.js', /rig\.scale\.setScalar\(([\d.]+)\)/),
    beamRayLength: scanLit('src/physics/PhysicsEngine.js', /const BEAM_RAY_LENGTH = (\d+);/),
    oilrigHitbox: scanLitM(
      'src/physics/geometry.js',
      /oilrig: Object\.freeze\(\{\n\s+deckHalfX: ([\d.]+),\n\s+deckHalfZ: ([\d.]+),\n\s+deckHeight: ([\d.]+),\n\s+deckDamage: (\d+),\n\s+legHalfXZ: ([\d.]+),\n\s+legDamage: (\d+)/,
      ['deckHalfX', 'deckHalfZ', 'deckHeight', 'deckDamage', 'legHalfXZ', 'legDamage']
    ),
    bridgeHitbox: scanLitM(
      'src/physics/geometry.js',
      /bridge: Object\.freeze\(\{\n\s+deckHalfX: ([\d.]+),\n\s+deckHeight: ([\d.]+),\n\s+deckDamage: (\d+),\n\s+pierHalfXZ: ([\d.]+),\n\s+pierDamage: (\d+)/,
      ['deckHalfX', 'deckHeight', 'deckDamage', 'pierHalfXZ', 'pierDamage']
    ),
    junglearchHitbox: scanLitM(
      'src/physics/geometry.js',
      /junglearch: Object\.freeze\(\{\n\s+deckHalfX: ([\d.]+),\n\s+deckHeight: ([\d.]+),\n\s+deckDamage: (\d+),\n\s+pierHalfXZ: ([\d.]+),\n\s+pierDamage: (\d+)/,
      ['deckHalfX', 'deckHeight', 'deckDamage', 'pierHalfXZ', 'pierDamage']
    ),
  };
}

function scanWeaponsFallback() {
  return {
    speed: scanLit('src/gameplay/combatSystem.js', /p\.vel\.copy\(_vDir\)\.multiplyScalar\(([\d.]+)\)/),
    cooldown: scanLit('src/gameplay/combatSystem.js', /state\.fireCooldown = ([\d.]+);/),
    enemyBoltDefaultSpeed: scanLit(
      'src/gameplay/combatSystem.js',
      /function spawnEnemyBolt\(fromPos, dirVec, speed = ([\d.]+), silent = false\)/
    ),
    enemyBoltDamageLife: scanLitM(
      'src/gameplay/combatSystem.js',
      /p\.damage = ([\d.]+);\n\s+p\.life = ([\d.]+);\n\s+p\.inScreen = true;\n\s+p\.lifeState = LIFE_STATE\.ACTIVE_IN_SCREEN;\n\s+if \(!silent\)/,
      ['damage', 'life']
    ),
    homing: {
      steerSpeed: scanLit('src/gameplay/combatSystem.js', /\.normalize\(\)\.multiplyScalar\((\d+)\);/),
      damage: scanLitM(
        'src/gameplay/combatSystem.js',
        /p\.damage = (\d+);\n\s+p\.life = ([\d.]+);\n\s+p\.inScreen = true;\n\s+p\.lifeState = LIFE_STATE\.ACTIVE_IN_SCREEN;\n\s+outbox\.emit\(SIM_EVENT\.AUDIO_HOMING\)/,
        ['damage', 'life']
      ),
    },
  };
}

/** Builds the complete ST4D constants manifest from live probes and structural scans. */
export function extractConstants({ write = true, outPath = DEFAULT_OUT } = {}) {
  const { state, kin } = createGameState();
  const gPool = createHeadlessGame({ seed: 0x77 });
  const pools = probePools(gPool);
  const kinds = Object.keys(pools.enemies);
  const envelope = probeEnvelope();
  const ship = probeSpeedsAndRoll();
  const weapons = probeWeapons();
  weapons.playerLaserScan = scanWeaponsFallback();

  const stageHit = scanStageAndHitboxes();
  const pkgName = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).name;
  const constants = {
    schema: 'st4d.constants.v2',
    sourceRoot: pkgName || 'iron-bastion',
    provenanceContract:
      'Every entry carries an exclusive provenance: "probe" (measured by executing real src/ modules) or "scan" (structural AST/regex read with file + line) or "derived" (formula over probe/scan values).',
    pipeline: {
      fixedDt: {
        value: r4(FIXED_DT),
        unit: 's',
        provenance: 'probe',
        src: { file: 'src/core/math.js', symbol: 'FIXED_DT' },
      },
      simHz: { value: r4(1 / FIXED_DT), unit: 'Hz', provenance: 'derived', formula: '1 / FIXED_DT' },
      stepMs: { value: r4(FIXED_DT * 1000), unit: 'ms', provenance: 'derived', formula: 'FIXED_DT * 1000' },
      phase1Duration: {
        value: state.phase1Duration,
        unit: 's',
        provenance: 'probe',
        src: { file: 'src/gameplay/state.js', symbol: 'state.phase1Duration' },
      },
      initWorldSpeed: {
        value: state.worldSpeed,
        unit: 'u/s',
        provenance: 'probe',
        src: { file: 'src/gameplay/state.js', symbol: 'state.worldSpeed' },
      },
      spawnAltitude: {
        value: r4(kin.shipPos.y),
        unit: 'u',
        provenance: 'probe',
        src: { file: 'src/gameplay/state.js', symbol: 'kin.shipPos.y' },
      },
      seqDurations: probeSeqDurations(),
      fsm: probeFsmManifest(),
    },
    envelope,
    ship,
    shipDecomposition: probeShipDecomposition(),
    patterns: probePatterns(kinds),
    weapons,
    boss: {
      level1: probeBossLevel(1),
      level2: probeBossLevel(2),
      level3: probeBossLevel(3),
    },
    pools,
    bgmScores: probeBgmScores(),
    modelCatalog: probeModelCatalog(gPool),
    camera: probeCameraFovs(),
    stage: stageHit.stage,
    hitboxes: stageHit.hitboxes,
    obstacles: scanObstacles(),
    bossScans: stageHit.bossScans,
    presets: PRESETS,
    simEvents: SIM_EVENT,
    derived: {
      maneuverWidthU: r4(envelope.boundsX.span),
      maneuverHeightU: r4(envelope.boundsY.span),
      maneuverCenterY: r4((envelope.boundsY.min + envelope.boundsY.max) / 2),
      stageLengthU_nominal: r4(state.phase1Duration * ship.speeds.nominal.value),
      dangerWeightUnit: weapons.playerLaserScan.enemyBoltDamageLife.damage,
      dangerWeightFormula: 'w(entity) = ceil(damage / standardEnemyBoltDamage)',
      gridSliceDt: { value: r4(FIXED_DT * 8), provenance: 'derived', formula: '8 * FIXED_DT' },
    },
  };

  if (write) {
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(constants, null, 2) + '\n');
  }
  return constants;
}

function runCli() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outPath = outIdx >= 0 && args[outIdx + 1] ? path.resolve(args[outIdx + 1]) : DEFAULT_OUT;
  const manifest = extractConstants({ write: true, outPath });
  const raw = JSON.stringify(manifest);
  const errCount = raw.match(/"error"/g)?.length ?? 0;
  const probeCount = raw.match(/"probe"/g)?.length ?? 0;
  const scanCount = raw.match(/"scan"/g)?.length ?? 0;
  console.log(
    `ST4D constants written -> ${path.relative(ROOT, outPath)} (probe=${probeCount}, scan=${scanCount}, errors=${errCount})`
  );
  if (errCount > 0) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
