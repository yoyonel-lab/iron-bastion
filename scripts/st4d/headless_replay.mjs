#!/usr/bin/env node
/**
 * Deterministic headless ST4D telemetry replay for Iron Bastion (Sectors 1, 2, 3).
 *
 * Runs the real 60Hz simulation loop without renderer or audio, using a neutral
 * immortal probe ship (player weapons/roll/nova disabled) and seeded mulberry32 PRNG.
 *
 * Usage: node scripts/st4d/headless_replay.mjs [--stride 3] [--out docs/public/data/st4d.telemetry.bin]
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import * as THREE from 'three';
import { FIXED_DT } from '../../src/core/math.js';
import { isObstacleReachable } from '../../src/physics/sceneryHitboxSpecs.js';
import { SIM_EVENT } from '../../src/core/outbox.js';
import { encodeSt4dTelemetryBinary } from '../../docs/.vitepress/theme/utils/st4dTelemetryCodec.js';
import { createHeadlessGame, installProbeShip, seedMathRandom } from './bootstrap.mjs';

const _bossPos = new THREE.Vector3();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const DEFAULT_CONSTANTS = path.join(ROOT, 'docs/data/st4d.constants.json');
const DEFAULT_OUT = path.join(ROOT, 'docs/public/data/st4d.telemetry.bin');

const r2 = (v) => Math.round(v * 100) / 100;
const EVENT_NAMES = Object.fromEntries(Object.entries(SIM_EVENT).map(([k, v]) => [v, k]));
const KEPT_EVENTS = new Set([
  SIM_EVENT.AUDIO_ENEMY_FIRE,
  SIM_EVENT.AUDIO_BOSS_BEAM_CHARGE,
  SIM_EVENT.AUDIO_BOSS_BEAM_FIRE,
  SIM_EVENT.AUDIO_DAMAGE,
  SIM_EVENT.AUDIO_DEFLECT,
  SIM_EVENT.AUDIO_RING_CHIME,
  SIM_EVENT.COMMS_PUSH,
  SIM_EVENT.MISSION_UI_START,
  SIM_EVENT.SECTOR_BANNER,
]);

function encodeActiveEnemies(arenas, kindIndex) {
  const out = [];
  for (const pool of arenas.enemyPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      out.push(
        e.genId * 1000 + e.poolIdx,
        kindIndex[e.kind] ?? -1,
        r2(e.currPos.x),
        r2(e.currPos.y),
        r2(e.currPos.z),
        r2(e.radius),
        r2(e.fireTimer),
        (e.inScreen ? 1 : 0) | (e.fleeing ? 2 : 0)
      );
    }
  }
  return out;
}

function encodeProjectiles(projectilePool) {
  const out = [];
  for (let i = 0; i < projectilePool.activeCount; i++) {
    const p = projectilePool.slots[projectilePool.activeIndices[i]];
    if (p.isRicochet) continue;
    out.push(
      p.genId * 1000 + p.poolIdx,
      p.fromPlayer ? 1 : 0,
      r2(p.currPos.x),
      r2(p.currPos.y),
      r2(p.currPos.z),
      r2(p.vel.x),
      r2(p.vel.y),
      r2(p.vel.z),
      p.damage,
      r2(p.life)
    );
  }
  return out;
}

function encodeRings(ringPoolList) {
  const out = [];
  for (const pool of ringPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const r0 = pool.slots[pool.activeIndices[i]];
      out.push(r2(r0.currPos.x), r2(r0.currPos.y), r2(r0.currPos.z), r0.isUpgrade ? 1 : 0);
    }
  }
  return out;
}

function encodeBeams(bossObj) {
  if (!bossObj?.beamGroup) return [0, 0];
  const code = bossObj.beamState === 'CHARGE' ? 1 : bossObj.beamState === 'FIRE' ? 2 : 0;
  if (code === 0) return [0, 0];
  const origins = bossObj.beamOrigins || [bossObj.beamOrigin];
  const t = bossObj.beamTarget;
  const out = [origins.length, code];
  for (const orig of origins) {
    out.push(r2(orig.x), r2(orig.y), r2(orig.z), r2(t.x), r2(t.y), r2(t.z));
  }
  return out;
}

function resolveActiveBoss(g) {
  if (g.state.phase !== 2) return null;
  if (g.state.level === 3) return g.boaBoss;
  if (g.state.level === 2) return g.canyonBoss;
  return g.boss;
}

const OBS_KINDS = [
  'oilrig',
  'bridge',
  'junglearch',
  'butte',
  'boulder',
  'raft',
  'snag',
  'islet',
  'carbet',
  'waterfall',
];
const OBS_INDEX = Object.fromEntries(OBS_KINDS.map((k, i) => [k, i]));

function encodeBossPose(bossObj) {
  if (!bossObj) return [0];
  const anchor = bossObj.headGroup || bossObj.bridgeCoreGroup || bossObj.root;
  anchor.getWorldPosition(_bossPos);
  return [1, r2(_bossPos.x), r2(_bossPos.y), r2(_bossPos.z)];
}

function activeSceneryForLevel(g) {
  if (g.state.level === 3) return g.jungleSceneryList;
  if (g.state.level === 2) return g.canyonSceneryList;
  return g.sceneryList;
}

function encodeObstacleParams(s, ud) {
  if (s.kind === 'oilrig') return [r2(ud.legSpanX), r2(ud.deckY), r2(ud.legSpanZ)];
  if (s.kind === 'bridge' || s.kind === 'junglearch') return [r2(ud.pierSpanX), r2(ud.deckY), r2(ud.deckHalfZ)];
  const sc = r2(s.mesh.scale?.x || 1);
  if (s.kind === 'seastack' || s.kind === 'butte') return [sc, r2(ud.height || 0), r2(ud.radius || 0)];
  if (s.kind === 'raft') return [sc, ud.isPirogue ? 1 : 0, r2(s.mesh.rotation?.y || 0)];
  return [sc, r2(ud.height || 0), r2(s.mesh.rotation?.y || 0)];
}

function encodeObstacles(g) {
  if (g.state.phase !== 1) return [0];
  const list = activeSceneryForLevel(g);
  const out = [];
  for (const s of list) {
    const kIdx = OBS_INDEX[s.kind];
    if (kIdx === undefined) continue;
    if (!isObstacleReachable(s)) continue;
    if (s.currPos.z < -160 || s.currPos.z > 20) continue;
    const [p1, p2, p3] = encodeObstacleParams(s, s.mesh.userData || {});
    out.push(kIdx, r2(s.currPos.x), r2(s.currPos.y), r2(s.currPos.z), p1, p2, p3);
  }
  return [out.length / 7, ...out];
}

function encodeFrame(g, relT, kindIndex) {
  const { state, kin, arenas } = g;
  const b = resolveActiveBoss(g);
  const subCode = b ? (b.subPhase === 'B' ? 2 : b.subPhase === 'SINKING' ? 3 : 1) : 0;
  const enemies = encodeActiveEnemies(arenas, kindIndex);
  const bolts = encodeProjectiles(arenas.projectilePool);
  const rings = encodeRings(arenas.ringPoolList);
  const beams = encodeBeams(b);
  const bossPose = encodeBossPose(b);
  const obstacles = encodeObstacles(g);

  return [
    r2(relT),
    state.phase,
    r2(state.worldSpeed),
    r2(state.worldScrollZ),
    r2(state.plateauY || 0),
    r2(kin.shipPos.x),
    r2(kin.shipPos.y),
    r2(kin.shipPos.z),
    r2(kin.camPos.x),
    r2(kin.camPos.y),
    r2(kin.camPos.z),
    r2(kin.camQuat.x),
    r2(kin.camQuat.y),
    r2(kin.camQuat.z),
    r2(kin.camQuat.w),
    r2(kin.focal),
    subCode,
    enemies.length / 8,
    ...enemies,
    bolts.length / 10,
    ...bolts,
    rings.length / 4,
    ...rings,
    ...beams,
    ...bossPose,
    ...obstacles,
  ];
}

function drainKeptEvents(outbox, relT, events) {
  outbox.drain((slot) => {
    if (!KEPT_EVENTS.has(slot.type)) return;
    events.push([r2(relT), EVENT_NAMES[slot.type] ?? slot.type, slot.s1 || '', slot.s2 || '']);
  });
}

function sampleLevel(level, label, duration, stride, kindIndex, seed) {
  seedMathRandom(seed + level);
  const g = createHeadlessGame({ aspect: 16 / 9, seed: seed + level });
  const keepAlive = installProbeShip(g.state);
  g.sim.startMission({ startLevel: level });
  const t0 = g.state.simTime;
  const frames = [];
  const events = [];
  let steps = 0;

  while (g.state.simTime - t0 < duration && !g.state.ended) {
    g.sim.stepPhysics(FIXED_DT);
    keepAlive();
    g.scene.updateMatrixWorld(true);
    steps++;
    const relT = g.state.simTime - t0;
    drainKeptEvents(g.sim.outbox, relT, events);
    if (steps % stride === 0) frames.push(encodeFrame(g, relT, kindIndex));
  }

  return {
    run: { level, label, frames, events, simulatedUntil: r2(g.state.simTime - t0) },
    steps,
  };
}

/** Runs deterministic headless telemetry capture across Sectors 1, 2, and 3. */
export function runHeadlessReplay({
  stride = 3,
  seed = 0xc0ffee,
  constantsPath = DEFAULT_CONSTANTS,
  outPath = DEFAULT_OUT,
  write = true,
} = {}) {
  const manifest = JSON.parse(readFileSync(constantsPath, 'utf8'));
  const kindList = Object.keys(manifest.pools.enemies);
  const kindIndex = Object.fromEntries(kindList.map((k, i) => [k, i]));
  const baseT = manifest.pipeline.phase1Duration.value + manifest.pipeline.seqDurations.bossApproach.value;

  const specs = [
    [1, 'SECTOR 01 // IRON BASTION', baseT + 25],
    [2, 'SECTOR 02 // RED CANYON (Goliath)', baseT + 40],
    [3, 'SECTOR 03 // GUIANA AMAZON (Mecha-Boa)', baseT + 45],
  ];

  const tStart = performance.now();
  let totalSteps = 0;
  const runs = specs.map(([lvl, label, dur]) => {
    const res = sampleLevel(lvl, label, dur, stride, kindIndex, seed);
    totalSteps += res.steps;
    return res.run;
  });
  const elapsedMs = performance.now() - tStart;

  const telemetry = {
    schema: 'st4d.telemetry.v2',
    method:
      'Deterministic headless replay of real src/ engine (scripts/st4d/bootstrap.mjs), neutral probe ship, player fire/roll/nova disabled',
    fixedDt: FIXED_DT,
    stride,
    sampleHz: Math.round(1 / FIXED_DT / stride),
    seeds: { mulberry32: seed },
    kindList,
    obsKindList: OBS_KINDS,
    runs,
  };

  if (write) {
    mkdirSync(path.dirname(outPath), { recursive: true });
    if (outPath.endsWith('.json')) {
      writeFileSync(outPath, JSON.stringify(telemetry));
    } else {
      writeFileSync(outPath, gzipSync(encodeSt4dTelemetryBinary(telemetry), { level: 9 }));
    }
  }

  return {
    telemetry,
    stats: {
      totalSteps,
      elapsedMs: r2(elapsedMs),
      usPerStep: r2((elapsedMs * 1000) / Math.max(1, totalSteps)),
      sizeBytes: write ? statSync(outPath).size : 0,
    },
  };
}

function runCli() {
  const args = process.argv.slice(2);
  const strideIdx = args.indexOf('--stride');
  const stride = strideIdx >= 0 ? Number(args[strideIdx + 1]) : 3;
  const outIdx = args.indexOf('--out');
  const outPath = outIdx >= 0 && args[outIdx + 1] ? path.resolve(args[outIdx + 1]) : DEFAULT_OUT;
  const { telemetry, stats } = runHeadlessReplay({ stride, outPath, write: true });
  const summary = telemetry.runs.map((r) => `L${r.level}:${r.frames.length}@${r.simulatedUntil}s`).join(', ');
  const mb = (stats.sizeBytes / (1024 * 1024)).toFixed(2);
  console.log(
    `ST4D telemetry written -> ${path.relative(ROOT, outPath)} (${summary}; ${mb} MiB; ${stats.usPerStep} us/step over ${stats.totalSteps} steps)`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
