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
import { DEFAULT_LEVEL_CORRIDOR, DEFAULT_LEVEL_PACING } from '../src/core/levelSchema.js';
import { CORRIDOR_SPAN } from '../src/core/worldSpecs.js';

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

function stepThrust(profile, state, dt) {
  const c = PACING_SIM_CONSTS;
  let targetSpeed = c.baseCruiseSpeed;
  if (profile === 'boost' && state.boost > c.minBoostToEngage) {
    state.boost = Math.max(0, state.boost - c.boostDrainPerSec * dt);
    targetSpeed = c.maxBoostSpeed;
  } else if (profile === 'brake') {
    state.boost = Math.min(100, state.boost + c.brakeBoostRegenPerSec * dt);
    targetSpeed = c.brakeTargetSpeed;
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

/**
 * Simulates Phase 1 of a level JSON at exact 60 Hz under a given thrust profile (`cruise` | `boost` | `brake`).
 * @param {Record<string, any>} levelDef
 * @param {'cruise' | 'boost' | 'brake'} profile
 */
export function simulatePhase1Profile(levelDef, profile) {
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
  if (Number.isFinite(e.x)) [acc.minX, acc.maxX] = [Math.min(acc.minX, e.x), Math.max(acc.maxX, e.x)];
  if (Number.isFinite(e.y)) [acc.minY, acc.maxY] = [Math.min(acc.minY, e.y), Math.max(acc.maxY, e.y)];
}

function computeDiversityStats(levelDef) {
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
  for (const w of levelDef.waves || []) {
    for (const e of w.enemies || []) accumulateEnemyStats(acc, e);
  }
  const hasBranches = Array.isArray(levelDef.branches) && levelDef.branches.length > 0;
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
    branchCount: hasBranches ? levelDef.branches.length : 1,
    curvatureRadPerM: 0,
  };
}

/**
 * Analyzes a single level definition object and returns full pacing, decoupling, and diversity baseline metrics.
 * @param {Record<string, any>} levelDef
 */
export function analyzeLevelPacing(levelDef) {
  const cruise = simulatePhase1Profile(levelDef, 'cruise');
  const boost = simulatePhase1Profile(levelDef, 'boost');
  const brake = simulatePhase1Profile(levelDef, 'brake');
  const diversity = computeDiversityStats(levelDef);
  const gaps = computeGapStats(cruise.events, cruise.activeSec);
  const eventCount = cruise.events.length;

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
    enemiesPerSec: round(diversity.totalEnemies / Math.max(cruise.activeSec, 1e-6), 3),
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
    lines.push(
      `| S${s.id} (${s.biome}) | v${s.schemaVersion} | ${s.activeSec} | ${s.eventsPerSec} | ${s.enemiesPerSec} | ${s.gaps.maxSec} / ${s.gaps.tailIdleSec} | ${sd.brakeScrollZ_m} / ${sd.cruiseScrollZ_m} / ${sd.boostScrollZ_m} | ${sd.boostVsBrakeRatio}× | ${sd.cruiseWraps}× | ${d.distinctPatterns} (${d.patternEntropyBits}) | ${(d.bezierRatio * 100).toFixed(1)}% | ${d.branchCount} |`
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
