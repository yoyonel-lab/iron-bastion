#!/usr/bin/env node
/**
 * Deterministic 60 Hz pacing & replayability baseline auditor for Iron Bastion sectors (`sector_01..04.json`).
 * Replicates the exact `cameraRig.js` thrust/fuel integrator and `sector.js` Phase 1 trigger timeline
 * to quantify event density, dead-time gaps, `phaseTimer` vs `worldScrollZ` decoupling, and trajectory diversity.
 *
 * Usage: node scripts/audit_level_pacing.mjs [--json] [--levels-dir assets/studio/levels]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ANCHORED_BOSS_APPROACH_DIST } from '../src/core/bossApproach.js';
import { DEFAULT_LEVEL_CORRIDOR, DEFAULT_LEVEL_PACING } from '../src/core/levelSchema.js';
import {
  compileBranchDelta,
  compileCorridorSpline,
  createCorridorFrameOut,
  evaluateCorridorSpline,
} from '../src/core/corridorSpline.js';
import { CORRIDOR_SPAN } from '../src/core/worldSpecs.js';
import { RING_SPAWN_AHEAD_S } from '../src/gameplay/v2RailRuntime.js';

const MAX_PACING_ROUTES = 256;
const MAX_PACING_SEGMENTS = 32;
const MAX_PACING_BRANCHES_PER_SPLIT = 6;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_LEVELS_DIR = path.join(ROOT, 'assets', 'studio', 'levels');

/** Canonical 60 Hz simulation step and `cameraRig.js` thrust constants. */
export const PACING_SIM_CONSTS = Object.freeze({
  fixedDt: 1 / 60,
  baseCruiseSpeed: 72,
  maxBoostSpeed: 126,
  brakeTargetSpeed: 34,
  boostDrainPerSec: 26,
  cruiseBoostRegenPerSec: 18,
  brakeBoostRegenPerSec: 16,
  minBoostToEngage: 2,
  speedSmoothingRate: 7.5,
  deadGapThresholdSec: 4.0,
});

const round = (n, digits = 3) => (Number.isFinite(n) ? Number(n.toFixed(digits)) : null);

function resolvePacing(levelDef) {
  const p = levelDef.pacing || {};
  return {
    phase1DurationSec: p.phase1DurationSec ?? DEFAULT_LEVEL_PACING.phase1DurationSec,
    waveStartSec: p.waveStartSec ?? DEFAULT_LEVEL_PACING.waveStartSec,
    waveIntervalSec: p.waveIntervalSec ?? DEFAULT_LEVEL_PACING.waveIntervalSec,
    maxWaves: p.maxWaves ?? DEFAULT_LEVEL_PACING.maxWaves,
    ringStartSec: p.ringStartSec ?? DEFAULT_LEVEL_PACING.ringStartSec,
    ringIntervalSec: p.ringIntervalSec ?? DEFAULT_LEVEL_PACING.ringIntervalSec,
    maxRings: p.maxRings ?? DEFAULT_LEVEL_PACING.maxRings,
    approachLeadSec: p.approachLeadSec ?? DEFAULT_LEVEL_PACING.approachLeadSec,
  };
}

function shannonEntropy(counts) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  let h = 0;
  for (const c of Object.values(counts)) {
    if (c <= 0) continue;
    const p = c / total;
    h -= p * Math.log2(p);
  }
  return h;
}

function stepThrust(profile, state, dt, speedMul = 1.0) {
  const c = PACING_SIM_CONSTS;
  let targetSpeed = c.baseCruiseSpeed * speedMul;
  if (profile === 'boost' && state.boost > c.minBoostToEngage) {
    state.boost = Math.max(0, state.boost - c.boostDrainPerSec * dt);
    targetSpeed = c.maxBoostSpeed * speedMul;
  } else if (profile === 'brake') {
    state.boost = Math.min(100, state.boost + c.brakeBoostRegenPerSec * dt);
    targetSpeed = c.brakeTargetSpeed * speedMul;
  } else {
    state.boost = Math.min(100, state.boost + c.cruiseBoostRegenPerSec * dt);
  }
  const k = 1 - Math.exp(-c.speedSmoothingRate * dt);
  state.worldSpeed += (targetSpeed - state.worldSpeed) * k;
  state.worldScrollZ += state.worldSpeed * dt;
}

function stepWaterfallMarker(st, dt, events) {
  if (st.wfZ === null) return;
  st.wfZ += st.worldSpeed * dt;
  const t = st.phaseTimer;
  if (st.wfDropStartSec === null && st.wfZ >= -12) {
    st.wfDropStartSec = t;
    events.push({ type: 'waterfall', timeSec: round(t, 3), scrollZ: round(st.worldScrollZ, 2) });
  }
  if (st.wfDropStartSec !== null && st.wfDropEndSec === null && st.wfZ >= 30) {
    st.wfDropEndSec = t;
  }
}

function emitDueSpawns(st, pac, events) {
  const t = st.phaseTimer;
  if (t > pac.waveStartSec + st.waveCursor * pac.waveIntervalSec && st.waveCursor < pac.maxWaves) {
    events.push({
      type: 'wave',
      index: st.waveCursor++,
      timeSec: round(t, 3),
      scrollZ: round(st.worldScrollZ, 2),
    });
  }
  if (t > pac.ringStartSec + st.ringCursor * pac.ringIntervalSec && st.ringCursor < pac.maxRings) {
    events.push({
      type: 'ring',
      index: st.ringCursor++,
      timeSec: round(t, 3),
      scrollZ: round(st.worldScrollZ, 2),
    });
  }
}

function computeSplineCurvature(spline) {
  const { sampleCount, sLut, tan, totalLength } = spline;
  let sumTheta = 0;
  let peakKappa = 0;
  for (let i = 1; i < sampleCount; i++) {
    const ds = sLut[i] - sLut[i - 1];
    if (ds <= 1e-9) continue;
    const o0 = (i - 1) * 3;
    const o1 = i * 3;
    const dot = Math.max(
      -1,
      Math.min(1, tan[o0] * tan[o1] + tan[o0 + 1] * tan[o1 + 1] + tan[o0 + 2] * tan[o1 + 2])
    );
    const theta = Math.acos(dot);
    sumTheta += theta;
    const kappa = theta / ds;
    if (kappa > peakKappa) peakKappa = kappa;
  }
  return {
    meanRadPerM: totalLength > 0 ? sumTheta / totalLength : 0,
    peakRadPerM: peakKappa,
  };
}

function resolveDefaultBranchKey(seg) {
  const branches = seg.branches && typeof seg.branches === 'object' ? seg.branches : null;
  if (!branches) return '';
  const defId = seg.defaultBranchId;
  if (defId && Object.hasOwn(branches, defId)) return defId;
  const gate0 = seg.gates?.[0]?.branchId;
  if (gate0 && Object.hasOwn(branches, gate0)) return gate0;
  return Object.keys(branches)[0] || '';
}

function expandSplitCombos(combos, seg) {
  const keys = Object.keys(seg.branches || {});
  if (!keys.length) return combos;
  if (keys.length > MAX_PACING_BRANCHES_PER_SPLIT) {
    throw new Error(
      `v2 pacing audit cap exceeded on "${seg.id}": ${keys.length} branches > ${MAX_PACING_BRANCHES_PER_SPLIT}`
    );
  }
  const projected = combos.length * keys.length;
  if (projected > MAX_PACING_ROUTES) {
    throw new Error(`v2 pacing audit cap exceeded on "${seg.id}": ${projected} routes > ${MAX_PACING_ROUTES}`);
  }
  const next = [];
  for (const prev of combos) {
    for (const bId of keys) next.push([...prev, [seg.id, bId]]);
  }
  return next;
}

function enumerateV2Routes(levelDef) {
  const segs = Array.isArray(levelDef.segments) ? levelDef.segments : [];
  if (segs.length > MAX_PACING_SEGMENTS) {
    throw new Error(`v2 pacing audit cap exceeded: ${segs.length} segments > ${MAX_PACING_SEGMENTS}`);
  }
  let combos = [[]];
  for (const seg of segs) {
    if (seg.kind === 'branch_split') combos = expandSplitCombos(combos, seg);
  }
  return combos.map((pairs) => ({
    id: pairs.map(([, bId]) => bId).join('->') || 'trunk',
    branchIds: pairs.map(([, bId]) => bId),
    choices: new Map(pairs),
  }));
}

function buildBranchDeltaMap(segs, routeChoices) {
  const deltas = new Map();
  for (const seg of segs) {
    if (seg.kind !== 'branch_split') continue;
    const branches = seg.branches && typeof seg.branches === 'object' ? seg.branches : null;
    if (!branches) continue;
    const picked = routeChoices?.get?.(seg.id);
    const branchId = picked && Object.hasOwn(branches, picked) ? picked : resolveDefaultBranchKey(seg);
    if (!branchId || !Object.hasOwn(branches, branchId)) continue;
    deltas.set(seg.id, compileBranchDelta(branchId, branches[branchId], seg.startS, seg.reconvergeS));
  }
  return deltas;
}

function resolveV2SegmentPayload(seg, routeChoices = null) {
  if (seg.kind !== 'branch_split') return { waves: seg.waves || [], rings: seg.rings || [] };
  const branches = seg.branches && typeof seg.branches === 'object' ? seg.branches : null;
  const picked = routeChoices?.get?.(seg.id);
  const branchId = picked && branches && Object.hasOwn(branches, picked) ? picked : resolveDefaultBranchKey(seg);
  const br = branches && Object.hasOwn(branches, branchId) ? branches[branchId] : {};
  return {
    waves: br.waves || [],
    rings: br.rings || [],
  };
}

function isV2WaveReady(w, s, segTimer) {
  if (w.sWindow && (s < w.sWindow[0] || s > w.sWindow[1])) return false;
  return Number.isFinite(w.atS) ? s >= w.atS : segTimer >= (w.offsetSec ?? 0);
}

function isV2RingReady(r, s, segTimer) {
  return Number.isFinite(r.atS) ? s >= r.atS - RING_SPAWN_AHEAD_S : segTimer >= (r.offsetSec ?? 0);
}

function emitDueV2Events(segPayload, st, firedWaves, firedRings, events) {
  const s = st.worldScrollZ;
  const t = st.phaseTimer;
  for (let wi = 0; wi < segPayload.waves.length; wi++) {
    const wave = segPayload.waves[wi];
    if (firedWaves.has(wi) || !isV2WaveReady(wave, s, st.segTimer)) continue;
    firedWaves.add(wi);
    st.enemiesTriggered += Array.isArray(wave?.enemies) ? wave.enemies.length : 0;
    events.push({ type: 'wave', index: st.waveCursor++, timeSec: round(t, 3), scrollZ: round(s, 2) });
  }
  for (let ri = 0; ri < segPayload.rings.length; ri++) {
    if (firedRings.has(ri) || !isV2RingReady(segPayload.rings[ri], s, st.segTimer)) continue;
    firedRings.add(ri);
    events.push({ type: 'ring', index: st.ringCursor++, timeSec: round(t, 3), scrollZ: round(s, 2) });
  }
}

function resolveActiveV2Delta(seg, s, branchDeltas) {
  if (seg?.kind !== 'branch_split' || s < seg.startS || s >= seg.reconvergeS) return null;
  return branchDeltas.get(seg.id) || null;
}

function segmentEndS(seg) {
  return seg.kind === 'branch_split' ? seg.reconvergeS : seg.endS;
}

function simulateV2Profile(levelDef, profile, spline, routeChoices = null) {
  const dt = PACING_SIM_CONSTS.fixedDt;
  const segs = Array.isArray(levelDef.segments) ? levelDef.segments : [];
  const rawAnchor = levelDef.bossArena?.anchorS;
  const anchorS =
    Number.isFinite(rawAnchor) && rawAnchor > 0 ? Math.min(rawAnchor, spline.totalLength) : spline.totalLength;
  const triggerS = Math.max(0, anchorS - ANCHORED_BOSS_APPROACH_DIST);
  const branchDeltas = buildBranchDeltaMap(segs, routeChoices);
  const frame = createCorridorFrameOut();
  const st = {
    phaseTimer: 0,
    segTimer: 0,
    worldSpeed: PACING_SIM_CONSTS.baseCruiseSpeed,
    worldScrollZ: 0,
    boost: 100,
    waveCursor: 0,
    ringCursor: 0,
    enemiesTriggered: 0,
  };
  let segIdx = 0;
  let firedWaves = new Set();
  let firedRings = new Set();
  const events = [];

  while (st.worldScrollZ < triggerS && st.phaseTimer < 180) {
    while (segIdx < segs.length - 1 && st.worldScrollZ >= segmentEndS(segs[segIdx])) {
      segIdx++;
      st.segTimer = 0;
      firedWaves = new Set();
      firedRings = new Set();
    }
    const seg = segs[segIdx] || null;
    evaluateCorridorSpline(
      spline,
      st.worldScrollZ,
      frame,
      resolveActiveV2Delta(seg, st.worldScrollZ, branchDeltas)
    );
    const segPayload = seg ? resolveV2SegmentPayload(seg, routeChoices) : { waves: [], rings: [] };
    stepThrust(profile, st, dt, frame.speedMul);
    st.phaseTimer += dt;
    st.segTimer += dt;
    emitDueV2Events(segPayload, st, firedWaves, firedRings, events);
  }

  return {
    profile,
    activeSec: round(st.phaseTimer, 3),
    scrollZ_m: round(st.worldScrollZ, 2),
    avgSpeed_us: round(st.worldScrollZ / Math.max(st.phaseTimer, 1e-6), 2),
    corridorWraps: 1,
    wavesTriggered: st.waveCursor,
    ringsTriggered: st.ringCursor,
    enemiesTriggered: st.enemiesTriggered,
    waterfallTriggerSec: null,
    waterfallDropDurationSec: null,
    events,
  };
}

function computeV2RouteStats(levelDef, spline) {
  const routes = enumerateV2Routes(levelDef).map((route) => {
    const sim = simulateV2Profile(levelDef, 'cruise', spline, route.choices);
    const boostSim = simulateV2Profile(levelDef, 'boost', spline, route.choices);
    const invSec = 1 / Math.max(sim.activeSec, 1e-6);
    const invBoostSec = 1 / Math.max(boostSim.activeSec, 1e-6);
    return {
      id: route.id,
      branchIds: route.branchIds,
      activeSec: sim.activeSec,
      waves: sim.wavesTriggered,
      rings: sim.ringsTriggered,
      enemies: sim.enemiesTriggered,
      eventsPerSec: round(sim.events.length * invSec, 3),
      enemiesPerSec: round(sim.enemiesTriggered * invSec, 3),
      boostActiveSec: boostSim.activeSec,
      boostEnemiesPerSec: round(boostSim.enemiesTriggered * invBoostSec, 3),
    };
  });
  const vals = routes.map((r) => r.enemiesPerSec);
  const boostVals = routes.map((r) => r.boostEnemiesPerSec);
  return {
    routes,
    enemiesPerSecRange: {
      min: vals.length ? Math.min(...vals) : 0,
      max: vals.length ? Math.max(...vals) : 0,
    },
    boostEnemiesPerSecRange: {
      min: boostVals.length ? Math.min(...boostVals) : 0,
      max: boostVals.length ? Math.max(...boostVals) : 0,
    },
  };
}

/**
 * Simulates Phase 1 of a level JSON at exact 60 Hz under a given thrust profile (`cruise` | `boost` | `brake`).
 * @param {Record<string, any>} levelDef
 * @param {'cruise' | 'boost' | 'brake'} profile
 */
export function simulatePhase1Profile(levelDef, profile) {
  if (levelDef.schemaVersion === 2 && levelDef.corridorSpline) {
    return simulateV2Profile(levelDef, profile, compileCorridorSpline(levelDef.corridorSpline));
  }
  const pac = resolvePacing(levelDef);
  const dt = PACING_SIM_CONSTS.fixedDt;
  const endTime = pac.phase1DurationSec - pac.approachLeadSec;
  const spanZ = levelDef.corridor?.spanZ ?? DEFAULT_LEVEL_CORRIDOR.spanZ ?? CORRIDOR_SPAN;
  const wf = levelDef.waterfall || null;

  const st = {
    phaseTimer: 0,
    worldSpeed: PACING_SIM_CONSTS.baseCruiseSpeed,
    worldScrollZ: 0,
    boost: 100,
    waveCursor: 0,
    ringCursor: 0,
    wfZ: wf ? (wf.startZ ?? -1480) : null,
    wfDropStartSec: null,
    wfDropEndSec: null,
  };

  const events = [];
  while (st.phaseTimer < endTime) {
    stepThrust(profile, st, dt);
    st.phaseTimer += dt;
    stepWaterfallMarker(st, dt, events);
    emitDueSpawns(st, pac, events);
  }

  return {
    profile,
    activeSec: round(st.phaseTimer, 3),
    scrollZ_m: round(st.worldScrollZ, 2),
    avgSpeed_us: round(st.worldScrollZ / Math.max(st.phaseTimer, 1e-6), 2),
    corridorWraps: round(st.worldScrollZ / spanZ, 2),
    wavesTriggered: st.waveCursor,
    ringsTriggered: st.ringCursor,
    waterfallTriggerSec: st.wfDropStartSec !== null ? round(st.wfDropStartSec, 2) : null,
    waterfallDropDurationSec:
      st.wfDropStartSec !== null && st.wfDropEndSec !== null
        ? round(st.wfDropEndSec - st.wfDropStartSec, 3)
        : null,
    events,
  };
}

function computeGapStats(events, activeSec) {
  const times = events.map((e) => e.timeSec).sort((a, b) => a - b);
  if (times.length === 0) {
    return {
      leadInSec: activeSec,
      tailIdleSec: activeSec,
      minSec: activeSec,
      meanSec: activeSec,
      maxSec: activeSec,
      deadTimeSecGt4s: activeSec,
    };
  }
  const gaps = [times[0]];
  for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
  const tailIdleSec = Math.max(0, activeSec - times[times.length - 1]);
  gaps.push(tailIdleSec);

  const sorted = [...gaps].sort((a, b) => a - b);
  const sum = gaps.reduce((a, b) => a + b, 0);
  const dead = gaps.reduce((a, g) => a + Math.max(0, g - PACING_SIM_CONSTS.deadGapThresholdSec), 0);
  return {
    leadInSec: round(times[0], 3),
    tailIdleSec: round(tailIdleSec, 3),
    minSec: round(sorted[0], 3),
    meanSec: round(sum / gaps.length, 3),
    maxSec: round(sorted[sorted.length - 1], 3),
    deadTimeSecGt4s: round(dead, 3),
  };
}

function accumulateEnemyStats(acc, e) {
  acc.totalEnemies++;
  const pat = e.pattern || 'weave';
  acc.patternCounts[pat] = (acc.patternCounts[pat] || 0) + 1;
  acc.kindCounts[e.kind] = (acc.kindCounts[e.kind] || 0) + 1;
  if (pat === 'bezier') acc.bezierEnemies++;
  const lat = Number.isFinite(e.u) ? e.u : e.x;
  const alt = Number.isFinite(e.v) ? e.v : e.y;
  if (Number.isFinite(lat)) [acc.minX, acc.maxX] = [Math.min(acc.minX, lat), Math.max(acc.maxX, lat)];
  if (Number.isFinite(alt)) [acc.minY, acc.maxY] = [Math.min(acc.minY, alt), Math.max(acc.maxY, alt)];
}

function collectV2WaveEnemiesAndBranches(levelDef) {
  const waves = [];
  let routeCount = 1;
  let forkCount = 0;
  for (const seg of levelDef.segments || []) {
    if (seg.kind === 'branch_split') {
      forkCount++;
      const branches = Object.values(seg.branches || {});
      if (branches.length > 0) routeCount *= branches.length;
      for (const br of branches) {
        if (Array.isArray(br?.waves)) waves.push(...br.waves);
      }
    } else if (Array.isArray(seg.waves)) {
      waves.push(...seg.waves);
    }
  }
  return { waves, routeCount, forkCount };
}

function computeDiversityStats(levelDef, spline = null) {
  const acc = {
    patternCounts: {},
    kindCounts: {},
    totalEnemies: 0,
    bezierEnemies: 0,
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
  };
  let branchCount = 1;
  let forkCount = 0;
  let waves = levelDef.waves || [];
  if (levelDef.schemaVersion === 2) {
    const v2 = collectV2WaveEnemiesAndBranches(levelDef);
    waves = v2.waves;
    branchCount = v2.routeCount;
    forkCount = v2.forkCount;
  } else if (Array.isArray(levelDef.branches) && levelDef.branches.length > 0) {
    branchCount = levelDef.branches.length;
  }
  for (const w of waves) {
    for (const e of w.enemies || []) accumulateEnemyStats(acc, e);
  }
  const curv = spline ? computeSplineCurvature(spline) : { meanRadPerM: 0, peakRadPerM: 0 };
  return {
    totalEnemies: acc.totalEnemies,
    bezierCurves: (levelDef.bezierCurves || []).length,
    bezierEnemies: acc.bezierEnemies,
    bezierRatio: acc.totalEnemies > 0 ? round(acc.bezierEnemies / acc.totalEnemies, 3) : 0,
    distinctPatterns: Object.keys(acc.patternCounts).length,
    patternEntropyBits: round(shannonEntropy(acc.patternCounts), 3),
    distinctEnemyKinds: Object.keys(acc.kindCounts).length,
    enemyKindEntropyBits: round(shannonEntropy(acc.kindCounts), 3),
    xSpreadM: Number.isFinite(acc.minX) ? round(acc.maxX - acc.minX, 2) : 0,
    ySpreadM: Number.isFinite(acc.minY) ? round(acc.maxY - acc.minY, 2) : 0,
    branchCount,
    ...(forkCount > 0 ? { forkCount } : {}),
    curvatureRadPerM: round(curv.meanRadPerM, 5),
    ...(spline ? { peakCurvatureRadPerM: round(curv.peakRadPerM, 5) } : {}),
  };
}

/**
 * Analyzes a single level definition object and returns full pacing, decoupling, and diversity baseline metrics.
 * @param {Record<string, any>} levelDef
 */
export function analyzeLevelPacing(levelDef) {
  const isV2 = levelDef.schemaVersion === 2 && levelDef.corridorSpline;
  const spline = isV2 ? compileCorridorSpline(levelDef.corridorSpline) : null;
  const cruise = spline
    ? simulateV2Profile(levelDef, 'cruise', spline)
    : simulatePhase1Profile(levelDef, 'cruise');
  const boost = spline ? simulateV2Profile(levelDef, 'boost', spline) : simulatePhase1Profile(levelDef, 'boost');
  const brake = spline ? simulateV2Profile(levelDef, 'brake', spline) : simulatePhase1Profile(levelDef, 'brake');
  const diversity = computeDiversityStats(levelDef, spline);
  const gaps = computeGapStats(cruise.events, cruise.activeSec);
  const eventCount = cruise.events.length;
  const v2Routes = spline ? computeV2RouteStats(levelDef, spline) : null;
  const enemiesPerSec = spline
    ? round(cruise.enemiesTriggered / Math.max(cruise.activeSec, 1e-6), 3)
    : round(diversity.totalEnemies / Math.max(cruise.activeSec, 1e-6), 3);

  return {
    id: levelDef.id,
    key: levelDef.key || `sector${levelDef.id}`,
    name: levelDef.name,
    schemaVersion: levelDef.schemaVersion ?? 1,
    biome: levelDef.biome,
    props: levelDef.scenery?.props?.length ?? 0,
    activeSec: cruise.activeSec,
    waves: cruise.wavesTriggered,
    rings: cruise.ringsTriggered,
    eventCount,
    eventsPerSec: round(eventCount / Math.max(cruise.activeSec, 1e-6), 3),
    enemiesPerSec,
    ...(v2Routes
      ? {
          routes: v2Routes.routes,
          enemiesPerSecRange: v2Routes.enemiesPerSecRange,
          boostEnemiesPerSecRange: v2Routes.boostEnemiesPerSecRange,
        }
      : {}),
    gaps,
    scrollDecoupling: {
      cruiseScrollZ_m: cruise.scrollZ_m,
      boostScrollZ_m: boost.scrollZ_m,
      brakeScrollZ_m: brake.scrollZ_m,
      boostVsBrakeRatio: round(boost.scrollZ_m / Math.max(brake.scrollZ_m, 1e-6), 3),
      cruiseWraps: cruise.corridorWraps,
      boostWraps: boost.corridorWraps,
      brakeWraps: brake.corridorWraps,
      waterfallTriggerSec: {
        cruise: cruise.waterfallTriggerSec,
        boost: boost.waterfallTriggerSec,
        brake: brake.waterfallTriggerSec,
        spreadSec:
          cruise.waterfallTriggerSec !== null &&
          boost.waterfallTriggerSec !== null &&
          brake.waterfallTriggerSec !== null
            ? round(brake.waterfallTriggerSec - boost.waterfallTriggerSec, 2)
            : null,
      },
    },
    diversity,
  };
}

function readSectorJson(filePath) {
  let rawText;
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`Failed to read level file ${filePath}: ${err.message}`, { cause: err });
  }
  try {
    return JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid JSON in level file ${filePath}: ${err.message}`, { cause: err });
  }
}

/**
 * Loads and audits all `sector_*.json` files in `levelsDir`.
 * @param {string} [levelsDir]
 */
export function auditAllSectors(levelsDir = DEFAULT_LEVELS_DIR) {
  let entries;
  try {
    entries = fs.readdirSync(levelsDir);
  } catch (err) {
    throw new Error(`Failed to read levels directory ${levelsDir}: ${err.message}`, { cause: err });
  }
  const files = entries.filter((f) => /^sector_\d+\.json$/.test(f)).sort();
  const sectors = files.map((file) => {
    const raw = readSectorJson(path.join(levelsDir, file));
    return { file, ...analyzeLevelPacing(raw) };
  });
  return {
    simHz: 60,
    corridorSpanM: CORRIDOR_SPAN,
    sectorCount: sectors.length,
    sectors,
  };
}

function formatMarkdownTable(report) {
  const lines = [
    `# Level Design Pacing Baseline (${report.simHz} Hz deterministic, CORRIDOR_SPAN=${report.corridorSpanM} m)`,
    '',
    '| Sector | Schema | Active (s) | Events/s | Enemies/s | Max Gap / Tail (s) | ScrollZ Brake / Cruise / Boost (m) | Ratio B/Br | Wraps (Cruise) | Patterns (H bits) | Bézier % | Branches |',
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
  ];
  for (const s of report.sectors) {
    const sd = s.scrollDecoupling;
    const d = s.diversity;
    const eCell = s.enemiesPerSecRange
      ? `${s.enemiesPerSec} (${s.enemiesPerSecRange.min}–${s.enemiesPerSecRange.max})`
      : `${s.enemiesPerSec}`;
    lines.push(
      `| S${s.id} (${s.biome}) | v${s.schemaVersion} | ${s.activeSec} | ${s.eventsPerSec} | ${eCell} | ${s.gaps.maxSec} / ${s.gaps.tailIdleSec} | ${sd.brakeScrollZ_m} / ${sd.cruiseScrollZ_m} / ${sd.boostScrollZ_m} | ${sd.boostVsBrakeRatio}× | ${sd.cruiseWraps}× | ${d.distinctPatterns} (${d.patternEntropyBits}) | ${(d.bezierRatio * 100).toFixed(1)}% | ${d.branchCount} |`
    );
  }
  const s3 = report.sectors.find((s) => s.scrollDecoupling.waterfallTriggerSec.cruise !== null);
  if (s3) {
    const wf = s3.scrollDecoupling.waterfallTriggerSec;
    lines.push(
      '',
      `S${s3.id} Waterfall Trigger Drift (worldScrollZ vs phaseTimer): boost=${wf.boost}s | cruise=${wf.cruise}s | brake=${wf.brake}s (Δ=${wf.spreadSec}s)`
    );
  }
  for (const s of report.sectors) {
    if (s.schemaVersion === 2) {
      const d = s.diversity;
      lines.push(
        `S${s.id} v2 Rail Geometry: curvature mean=${d.curvatureRadPerM} rad/m | peak=${d.peakCurvatureRadPerM} rad/m | forks=${d.forkCount || 0} | routes=${d.branchCount}`
      );
      if (Array.isArray(s.routes) && s.routes.length) {
        const rStr = s.routes
          .map(
            (r) =>
              `${r.id}: ${r.enemies} enemies / ${r.activeSec}s = ${r.enemiesPerSec}/s (boost ${r.boostEnemiesPerSec}/s)`
          )
          .join(' | ');
        lines.push(`S${s.id} v2 Routes: ${rStr}`);
      }
    }
  }
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const asJson = argv.includes('--json');
  const dirIdx = argv.indexOf('--levels-dir');
  if (dirIdx < 0) return { asJson, levelsDir: DEFAULT_LEVELS_DIR };
  const val = argv[dirIdx + 1];
  if (!val || val.startsWith('-')) {
    throw new Error('Option --levels-dir requires a non-flag directory path argument.');
  }
  return { asJson, levelsDir: path.resolve(val) };
}

function main(argv = process.argv.slice(2)) {
  try {
    const { asJson, levelsDir } = parseCliArgs(argv);
    const report = auditAllSectors(levelsDir);
    console.log(asJson ? JSON.stringify(report, null, 2) : formatMarkdownTable(report));
  } catch (err) {
    console.error(`[audit:pacing] ${err.message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
