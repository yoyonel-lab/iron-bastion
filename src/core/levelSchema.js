// @ts-check
/**
 * JSON-First Level Schema v1 (SSOT) for Iron Bastion sectors (S1–S3 & dynamic S4+).
 * Pure foundational module (`src/core/`): zero dependencies on higher layers.
 * @module core/levelSchema
 */
import { CORRIDOR_BOUNDS } from './worldSpecs.js';
import { ARENA_CLEAR_HALF_X } from './bossApproach.js';
import {
  BISHOP_FRAME_MODE,
  DANGEROUS_BRANCH_KEYS,
  DEFAULT_CORRIDOR_LUT_STEPS,
  MIN_BRANCH_TELEGRAPH_LEAD_S,
  compileCorridorSpline,
  normalizeV2PropCoords,
} from './corridorSpline.js';

export const LEVEL_SCHEMA_VERSION = 1;
export const LEVEL_SCHEMA_VERSION_V2 = 2;
export const SUPPORTED_LEVEL_SCHEMA_VERSIONS = Object.freeze([1, 2]);
export const SEGMENT_KINDS = Object.freeze(['corridor', 'branch_split']);
export { BISHOP_FRAME_MODE, MIN_BRANCH_TELEGRAPH_LEAD_S };
export const TELEPORT_Z_MIN = -2500;
export const TELEPORT_Z_MAX = 200;
export const TELEPORT_S_MAX = 20000;
export const LEVEL_LIMITS = Object.freeze({
  maxProps: 512,
  maxWaves: 64,
  maxEnemiesPerWave: 32,
  maxTotalEnemies: 256,
  maxRings: 64,
  maxCurves: 64,
  maxPointsPerCurve: 64,
  maxTotalCurvePoints: 512,
  maxSegments: 32,
  maxGatesPerSplit: 2,
  maxBranchesPerSplit: 6,
  maxBranchIdLen: 64,
  maxBranchDeltaPoints: 32,
  maxStringLen: 256,
});

export const LEVEL_BIOMES = Object.freeze(['ocean', 'canyon', 'jungle', 'amazon']);
const CUSTOM_BIOME_RE = /^custom:[a-z0-9_]{1,24}$/;
export const LEVEL_BOSS_ARCHETYPES = Object.freeze(['iron_bastion', 'canyon_goliath', 'mecha_boa']);
export const LEVEL_ENEMY_KINDS = Object.freeze([
  'xfoil',
  'skimmer',
  'frigate',
  'interceptor',
  'crawler',
  'gunship',
  'wasp',
  'piranha',
  'cayman',
]);
export const LEVEL_ENEMY_PATTERNS = Object.freeze([
  'weave',
  'corkscrew',
  'strafe',
  'ambush',
  'hover_turret',
  'canopy_dive',
  'macaw_flock',
  'caiman_stalk',
  'spider_pounce',
  'bezier',
]);
export const LEVEL_PROP_KINDS = Object.freeze([
  'oilrig',
  'bastion',
  'seastack',
  'canyoncliff',
  'butte',
  'bridge',
  'boulder',
  'junglebank',
  'carbet',
  'raft',
  'islet',
  'snag',
  'lilies',
  'junglearch',
  'waterfall',
]);

const BIOME_SET = new Set(LEVEL_BIOMES);
const BOSS_SET = new Set(LEVEL_BOSS_ARCHETYPES);
const ENEMY_SET = new Set(LEVEL_ENEMY_KINDS);
const PATTERN_SET = new Set(LEVEL_ENEMY_PATTERNS);
const PROP_SET = new Set(LEVEL_PROP_KINDS);
export const CUSTOM_PROP_KIND_RE = /^custom:[a-z0-9_]{1,48}$/;

/** Returns true when `kind` is a registered extensible custom prop identifier (`custom:<id>`). */
export const isCustomPropKind = (kind) => typeof kind === 'string' && CUSTOM_PROP_KIND_RE.test(kind);

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isFin = (v) => typeof v === 'number' && Number.isFinite(v);
const isVec3 = (v) => Array.isArray(v) && v.length === 3 && isFin(v[0]) && isFin(v[1]) && isFin(v[2]);
const isRange2 = (v) => Array.isArray(v) && v.length === 2 && isFin(v[0]) && isFin(v[1]) && v[0] < v[1];
const isWindow2 = (v) => Array.isArray(v) && v.length === 2 && isFin(v[0]) && isFin(v[1]) && v[0] <= v[1];
const SEGMENT_KIND_SET = new Set(SEGMENT_KINDS);

/** Default corridor dimensions derived from `CORRIDOR_BOUNDS` SSOT. */
export const DEFAULT_LEVEL_CORRIDOR = Object.freeze({
  boundX: CORRIDOR_BOUNDS.boundX,
  minY: CORRIDOR_BOUNDS.minY,
  maxY: CORRIDOR_BOUNDS.maxY,
  minZ: CORRIDOR_BOUNDS.minZ,
  maxZ: CORRIDOR_BOUNDS.maxZ,
  spanZ: CORRIDOR_BOUNDS.spanZ,
  plateauY: 0,
});

/** Default Phase 1 pacing timings (seconds & wave/ring caps). */
export const DEFAULT_LEVEL_PACING = Object.freeze({
  phase1DurationSec: 50,
  waveStartSec: 2.2,
  waveIntervalSec: 4.0,
  maxWaves: 11,
  ringStartSec: 6.5,
  ringIntervalSec: 8.5,
  maxRings: 5,
  approachLeadSec: 3.0,
});

/**
 * Validates a single Bézier enemy trajectory curve definition.
 * @param {unknown} raw
 * @param {number} idx
 * @param {string[]} errors
 */
function validateBezierCurve(raw, idx, errors) {
  const pfx = `bezierCurves[${idx}]`;
  if (!isObj(raw)) return void errors.push(pfx);
  const c = /** @type {Record<string, any>} */ (raw);
  if (typeof c.id !== 'string' || !c.id.trim()) errors.push(`${pfx}.id`);
  if (!isFin(c.durationSec) || c.durationSec <= 0.1 || c.durationSec > 60) errors.push(`${pfx}.durationSec`);
  if (!Array.isArray(c.points) || c.points.length < 2 || c.points.length > LEVEL_LIMITS.maxPointsPerCurve)
    return void errors.push(`${pfx}.points`);
  for (let i = 0; i < c.points.length; i++) {
    const pt = c.points[i];
    if (!isObj(pt) || !isVec3(pt.co) || !isVec3(pt.handleLeft) || !isVec3(pt.handleRight))
      errors.push(`${pfx}.points[${i}]`);
  }
}

function validatePropBranchFields(p, pfx, errors) {
  if (p.branchId !== undefined && !isValidBranchKey(p.branchId)) errors.push(`${pfx}.branchId`);
  if (p.exclusiveBranch !== undefined && typeof p.exclusiveBranch !== 'boolean') {
    errors.push(`${pfx}.exclusiveBranch`);
  }
  if (p.groundToWater !== undefined && typeof p.groundToWater !== 'boolean') {
    errors.push(`${pfx}.groundToWater`);
  }
}

function validatePropCoords(p, pfx, isV2, errors) {
  const hasRail = isV2 && isFin(p.s) && p.s >= 0 && isFin(p.u);
  if (p.s !== undefined && (!isFin(p.s) || p.s < 0)) errors.push(`${pfx}.s`);
  if (p.u !== undefined && !isFin(p.u)) errors.push(`${pfx}.u`);
  if (!hasRail && (!isFin(p.x) || !isFin(p.z))) errors.push(`${pfx}.xz`);
  if (p.y !== undefined && !isFin(p.y)) errors.push(`${pfx}.y`);
  if (p.v !== undefined && !isFin(p.v)) errors.push(`${pfx}.v`);
}

/**
 * Validates a scenery prop placement entry.
 * @param {unknown} raw
 * @param {number} idx
 * @param {string[]} errors
 * @param {boolean} [isV2=false]
 */
function validateProp(raw, idx, errors, isV2 = false) {
  const pfx = `scenery.props[${idx}]`;
  if (!isObj(raw)) return void errors.push(pfx);
  const p = /** @type {Record<string, any>} */ (raw);
  if (typeof p.kind !== 'string' || (!PROP_SET.has(p.kind) && !CUSTOM_PROP_KIND_RE.test(p.kind))) {
    errors.push(`${pfx}.kind`);
  }
  validatePropCoords(p, pfx, isV2, errors);
  if (p.scale !== undefined && (!isFin(p.scale) || p.scale <= 0 || p.scale > 20)) errors.push(`${pfx}.scale`);
  if (p.rotY !== undefined && !isFin(p.rotY)) errors.push(`${pfx}.rotY`);
  validatePropBranchFields(p, pfx, errors);
}

/**
 * Validates a single enemy spawn entry inside a wave or initial encounter.
 * @param {unknown} raw
 * @param {string} pfx
 * @param {Set<string>} curveIds
 * @param {string[]} errors
 * @param {boolean} [isV2=false]
 */
function validateEnemySpawn(raw, pfx, curveIds, errors, isV2 = false) {
  if (!isObj(raw)) return void errors.push(pfx);
  const e = /** @type {Record<string, any>} */ (raw);
  if (typeof e.kind !== 'string' || !ENEMY_SET.has(e.kind)) errors.push(`${pfx}.kind`);
  const hasRail = isV2 && isFin(e.u) && isFin(e.v);
  if (!hasRail && (!isFin(e.x) || !isFin(e.y) || !isFin(e.z))) errors.push(`${pfx}.xyz`);
  if (e.ds !== undefined && !isFin(e.ds)) errors.push(`${pfx}.ds`);
  if (e.pattern !== undefined && (typeof e.pattern !== 'string' || !PATTERN_SET.has(e.pattern)))
    errors.push(`${pfx}.pattern`);
  if (e.patternOffset !== undefined && !isFin(e.patternOffset)) errors.push(`${pfx}.patternOffset`);
  if (e.pattern === 'bezier' && (typeof e.bezierCurveId !== 'string' || !curveIds.has(e.bezierCurveId))) {
    errors.push(`${pfx}.bezierCurveId`);
  }
}

function validateWaves(waves, curveIds, errors) {
  if (!Array.isArray(waves) || waves.length === 0 || waves.length > LEVEL_LIMITS.maxWaves)
    return void errors.push('waves');
  let totalEnemies = 0;
  for (let wi = 0; wi < waves.length; wi++) {
    const w = waves[wi];
    if (!isObj(w) || !Array.isArray(w.enemies) || w.enemies.length > LEVEL_LIMITS.maxEnemiesPerWave) {
      errors.push(`waves[${wi}]`);
      continue;
    }
    totalEnemies += w.enemies.length;
    if (totalEnemies > LEVEL_LIMITS.maxTotalEnemies) {
      errors.push('waves.totalEnemies');
      return;
    }
    for (let ei = 0; ei < w.enemies.length; ei++) {
      validateEnemySpawn(w.enemies[ei], `waves[${wi}].enemies[${ei}]`, curveIds, errors);
    }
  }
}

function validateRings(rings, errors) {
  if (!Array.isArray(rings) || rings.length > LEVEL_LIMITS.maxRings) return void errors.push('rings');
  for (let ri = 0; ri < rings.length; ri++) {
    const r = rings[ri];
    if (!isObj(r) || !isFin(r.x) || !isFin(r.y) || !isFin(r.z)) errors.push(`rings[${ri}]`);
  }
}

const numOr = (v, fb) => (isFin(v) ? v : fb);
const strOr = (v, fb) => (typeof v === 'string' ? v.slice(0, LEVEL_LIMITS.maxStringLen) : fb);

function validateLevelHeader(d, errors) {
  if (d.schemaVersion !== LEVEL_SCHEMA_VERSION && d.schemaVersion !== LEVEL_SCHEMA_VERSION_V2) {
    errors.push('schemaVersion');
  }
  if (!Number.isInteger(d.id) || d.id < 1 || d.id > 99) errors.push('id');
  if (typeof d.key !== 'string' || !/^[a-z][a-z0-9_-]{1,23}$/.test(d.key)) errors.push('key');
  if (typeof d.name !== 'string' || !d.name.trim()) errors.push('name');
  if (typeof d.biome !== 'string' || (!BIOME_SET.has(d.biome) && !CUSTOM_BIOME_RE.test(d.biome)))
    errors.push('biome');
  if (typeof d.bossArchetype !== 'string' || !BOSS_SET.has(d.bossArchetype)) errors.push('bossArchetype');
}

function validateCorridorPoint(pt, idx, errors) {
  const pfx = `corridorSpline.points[${idx}]`;
  if (!isObj(pt) || !isVec3(pt.co) || !isVec3(pt.handleLeft) || !isVec3(pt.handleRight)) {
    return void errors.push(pfx);
  }
  if (pt.rollDeg !== undefined && (!isFin(pt.rollDeg) || pt.rollDeg < -60 || pt.rollDeg > 60))
    errors.push(`${pfx}.rollDeg`);
  if (pt.halfWidth !== undefined && (!isFin(pt.halfWidth) || pt.halfWidth < 8 || pt.halfWidth > 80))
    errors.push(`${pfx}.halfWidth`);
  const minY = numOr(pt.minY, CORRIDOR_BOUNDS.minY);
  const maxY = numOr(pt.maxY, CORRIDOR_BOUNDS.maxY);
  if (pt.minY !== undefined && (!isFin(pt.minY) || pt.minY < 0.5 || pt.minY > 40)) errors.push(`${pfx}.minY`);
  if ((pt.maxY !== undefined && (!isFin(pt.maxY) || pt.maxY > 80)) || maxY <= minY + 2) {
    errors.push(`${pfx}.maxY`);
  }
  if (pt.speedMul !== undefined && (!isFin(pt.speedMul) || pt.speedMul < 0.4 || pt.speedMul > 2.0))
    errors.push(`${pfx}.speedMul`);
}

function validateCorridorSpline(raw, errors) {
  if (!isObj(raw)) return void errors.push('corridorSpline');
  const cs = /** @type {Record<string, any>} */ (raw);
  if (cs.frameMode !== undefined && cs.frameMode !== BISHOP_FRAME_MODE) errors.push('corridorSpline.frameMode');
  if (
    cs.lutStepsPerSeg !== undefined &&
    (!Number.isInteger(cs.lutStepsPerSeg) || cs.lutStepsPerSeg < 8 || cs.lutStepsPerSeg > 256)
  ) {
    errors.push('corridorSpline.lutStepsPerSeg');
  }
  if (!Array.isArray(cs.points) || cs.points.length < 2 || cs.points.length > LEVEL_LIMITS.maxPointsPerCurve) {
    return void errors.push('corridorSpline.points');
  }
  for (let i = 0; i < cs.points.length; i++) validateCorridorPoint(cs.points[i], i, errors);
}

function validateV2Wave(w, wp, curveIds, errors, enemyQuota) {
  if (!isObj(w) || !Array.isArray(w.enemies) || w.enemies.length > LEVEL_LIMITS.maxEnemiesPerWave) {
    return void errors.push(wp);
  }
  enemyQuota.total += w.enemies.length;
  if (enemyQuota.total > LEVEL_LIMITS.maxTotalEnemies) {
    if (!enemyQuota.exceeded) {
      enemyQuota.exceeded = true;
      errors.push('waves.totalEnemies');
    }
    return;
  }
  if (w.offsetSec !== undefined && (!isFin(w.offsetSec) || w.offsetSec < 0)) errors.push(`${wp}.offsetSec`);
  if (w.atS !== undefined && (!isFin(w.atS) || w.atS < 0)) errors.push(`${wp}.atS`);
  if (w.sWindow !== undefined && !isWindow2(w.sWindow)) errors.push(`${wp}.sWindow`);
  for (let ei = 0; ei < w.enemies.length; ei++) {
    validateEnemySpawn(w.enemies[ei], `${wp}.enemies[${ei}]`, curveIds, errors, true);
  }
}

function validateV2WaveList(waves, pfx, curveIds, errors, enemyQuota = { total: 0, exceeded: false }) {
  if (waves === undefined) return;
  if (!Array.isArray(waves) || waves.length > LEVEL_LIMITS.maxWaves) return void errors.push(pfx);
  for (let wi = 0; wi < waves.length; wi++)
    validateV2Wave(waves[wi], `${pfx}[${wi}]`, curveIds, errors, enemyQuota);
}

function validateV2RingList(rings, pfx, errors) {
  if (rings === undefined) return;
  if (!Array.isArray(rings) || rings.length > LEVEL_LIMITS.maxRings) return void errors.push(pfx);
  for (let ri = 0; ri < rings.length; ri++) {
    const r = rings[ri];
    const hasRail = isObj(r) && isFin(r.atS) && isFin(r.u) && isFin(r.v);
    const hasCart = isObj(r) && isFin(r.x) && isFin(r.y) && isFin(r.z);
    if (!hasRail && !hasCart) errors.push(`${pfx}[${ri}]`);
  }
}

const isValidDeltaFrac = (v) => v === undefined || (isFin(v) && v >= 0.01 && v <= 0.99);

const isValidDeltaPoint = (d) =>
  isObj(d) &&
  isValidDeltaFrac(d.f) &&
  isValidDeltaFrac(d.sFrac) &&
  (d.du === undefined || isFin(d.du)) &&
  (d.dv === undefined || isFin(d.dv)) &&
  (d.dRollDeg === undefined || isFin(d.dRollDeg)) &&
  (d.dHalfWidth === undefined || isFin(d.dHalfWidth));

function validateSplineDeltaList(list, pfx, errors) {
  if (list === undefined) return;
  if (!Array.isArray(list) || list.length > LEVEL_LIMITS.maxBranchDeltaPoints) return void errors.push(pfx);
  const resolvedFs = [];
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (!isValidDeltaPoint(d)) {
      errors.push(`${pfx}[${i}]`);
      continue;
    }
    const f = isFin(d.f) ? d.f : isFin(d.sFrac) ? d.sFrac : (i + 1) / (list.length + 1);
    if (resolvedFs.some((prev) => Math.abs(prev - f) <= 1e-4)) {
      errors.push(`${pfx}[${i}].f:duplicate`);
    } else {
      resolvedFs.push(f);
    }
  }
}

function validateBranchDef(bRaw, pfx, curveIds, errors, enemyQuota) {
  if (!isObj(bRaw)) return void errors.push(pfx);
  if (bRaw.speedMul !== undefined && (!isFin(bRaw.speedMul) || bRaw.speedMul < 0.5 || bRaw.speedMul > 2.0))
    errors.push(`${pfx}.speedMul`);
  if (bRaw.rewardBonus !== undefined && (!isFin(bRaw.rewardBonus) || bRaw.rewardBonus < 0))
    errors.push(`${pfx}.rewardBonus`);
  validateSplineDeltaList(bRaw.splineDelta, `${pfx}.splineDelta`, errors);
  validateV2WaveList(bRaw.waves, `${pfx}.waves`, curveIds, errors, enemyQuota);
  validateV2RingList(bRaw.rings, `${pfx}.rings`, errors);
}

const BRANCH_ID_RE = /^[a-zA-Z0-9_-]+$/;

function isValidBranchKey(id) {
  return (
    typeof id === 'string' &&
    id.length <= LEVEL_LIMITS.maxBranchIdLen &&
    BRANCH_ID_RE.test(id) &&
    !DANGEROUS_BRANCH_KEYS.has(id)
  );
}

function validateBranchGate(g, gp, branchKeys, errors) {
  if (!isObj(g) || !isValidBranchKey(g.branchId)) {
    return void errors.push(gp);
  }
  if (!isRange2(g.uRange)) errors.push(`${gp}.uRange`);
  if (g.vRange !== undefined && !isRange2(g.vRange)) errors.push(`${gp}.vRange`);
  if (!Object.hasOwn(branchKeys, g.branchId) || !isObj(branchKeys[g.branchId])) errors.push(`${gp}.branchMissing`);
}

function validateBranchSplitSegment(seg, pfx, curveIds, errors, enemyQuota) {
  if (!isFin(seg.reconvergeS) || seg.reconvergeS <= seg.startS) errors.push(`${pfx}.reconvergeS`);
  if (!isFin(seg.telegraphLeadS) || seg.telegraphLeadS < MIN_BRANCH_TELEGRAPH_LEAD_S) {
    errors.push(`${pfx}.telegraphLeadS`);
  }
  if (!isObj(seg.branches)) errors.push(`${pfx}.branches`);
  if (!Array.isArray(seg.gates) || seg.gates.length < 2 || seg.gates.length > LEVEL_LIMITS.maxGatesPerSplit) {
    return void errors.push(`${pfx}.gates`);
  }
  const branchKeys = isObj(seg.branches) ? seg.branches : {};
  const bEntries = Object.entries(branchKeys);
  if (bEntries.length > LEVEL_LIMITS.maxBranchesPerSplit) {
    return void errors.push(`${pfx}.branches:quota`);
  }
  for (let gi = 0; gi < seg.gates.length; gi++)
    validateBranchGate(seg.gates[gi], `${pfx}.gates[${gi}]`, branchKeys, errors);
  const coversU0 = seg.gates.some((g) => isObj(g) && isRange2(g.uRange) && g.uRange[0] <= 0 && g.uRange[1] >= 0);
  if (!coversU0) errors.push(`${pfx}.gates:u0Coverage`);
  if (
    seg.defaultBranchId !== undefined &&
    (!isValidBranchKey(seg.defaultBranchId) ||
      !Object.hasOwn(branchKeys, seg.defaultBranchId) ||
      !isObj(branchKeys[seg.defaultBranchId]))
  ) {
    errors.push(`${pfx}.defaultBranchId`);
  }
  for (const [bId, bDef] of bEntries) {
    if (!isValidBranchKey(bId)) errors.push(`${pfx}.branches.${bId.slice(0, 32)}`);
    else validateBranchDef(bDef, `${pfx}.branches.${bId}`, curveIds, errors, enemyQuota);
  }
}

function validateSingleSegment(seg, pfx, prevEndS, seenIds, curveIds, errors, enemyQuota) {
  if (!isObj(seg)) {
    errors.push(pfx);
    return prevEndS;
  }
  if (typeof seg.id !== 'string' || !seg.id.trim() || seg.id.length > 64 || seenIds.has(seg.id)) {
    errors.push(`${pfx}.id`);
  } else seenIds.add(seg.id);
  if (typeof seg.kind !== 'string' || !SEGMENT_KIND_SET.has(seg.kind)) errors.push(`${pfx}.kind`);
  if (!isFin(seg.startS) || seg.startS < 0 || seg.startS < prevEndS) errors.push(`${pfx}.startS`);
  if (seg.kind === 'branch_split') {
    validateBranchSplitSegment(seg, pfx, curveIds, errors, enemyQuota);
    return isFin(seg.reconvergeS) && seg.reconvergeS > prevEndS ? seg.reconvergeS : prevEndS;
  }
  if (!isFin(seg.endS) || seg.endS <= seg.startS) errors.push(`${pfx}.endS`);
  validateV2WaveList(seg.waves, `${pfx}.waves`, curveIds, errors, enemyQuota);
  validateV2RingList(seg.rings, `${pfx}.rings`, errors);
  return isFin(seg.endS) && seg.endS > prevEndS ? seg.endS : prevEndS;
}

function validateSegments(segments, curveIds, errors, enemyQuota) {
  if (!Array.isArray(segments) || segments.length === 0 || segments.length > LEVEL_LIMITS.maxSegments) {
    return void errors.push('segments');
  }
  const seenIds = new Set();
  let prevEndS = 0;
  for (let i = 0; i < segments.length; i++) {
    prevEndS = validateSingleSegment(
      segments[i],
      `segments[${i}]`,
      prevEndS,
      seenIds,
      curveIds,
      errors,
      enemyQuota
    );
  }
}

function normalizeCorridorSpline(raw) {
  return {
    lutStepsPerSeg: Number.isInteger(raw.lutStepsPerSeg) ? raw.lutStepsPerSeg : DEFAULT_CORRIDOR_LUT_STEPS,
    frameMode: raw.frameMode || BISHOP_FRAME_MODE,
    points: raw.points.map((pt) => ({
      co: [pt.co[0], pt.co[1], pt.co[2]],
      handleLeft: [pt.handleLeft[0], pt.handleLeft[1], pt.handleLeft[2]],
      handleRight: [pt.handleRight[0], pt.handleRight[1], pt.handleRight[2]],
      rollDeg: numOr(pt.rollDeg, 0),
      halfWidth: numOr(pt.halfWidth, CORRIDOR_BOUNDS.boundX),
      minY: numOr(pt.minY, CORRIDOR_BOUNDS.minY),
      maxY: numOr(pt.maxY, CORRIDOR_BOUNDS.maxY),
      speedMul: numOr(pt.speedMul, 1.0),
    })),
  };
}

function normalizeBranchSplitSegment(seg) {
  const gates = seg.gates.map((g) => ({
    branchId: g.branchId,
    uRange: [g.uRange[0], g.uRange[1]],
    ...(g.vRange ? { vRange: [g.vRange[0], g.vRange[1]] } : {}),
    label: strOr(g.label, g.branchId.toUpperCase()),
  }));
  const defaultBranchId = seg.defaultBranchId || gates[0].branchId;
  const referenced = new Set(gates.map((g) => g.branchId));
  referenced.add(defaultBranchId);
  /** @type {Record<string, any>} */
  const branches = Object.create(null);
  for (const [bId, bDef] of Object.entries(seg.branches)) {
    if (!referenced.has(bId) || DANGEROUS_BRANCH_KEYS.has(bId)) continue;
    branches[bId] = {
      splineDelta: Array.isArray(bDef.splineDelta) ? bDef.splineDelta : [],
      waves: Array.isArray(bDef.waves) ? bDef.waves : [],
      rings: Array.isArray(bDef.rings) ? bDef.rings : [],
      speedMul: numOr(bDef.speedMul, 1.0),
      rewardBonus: numOr(bDef.rewardBonus, 0),
    };
  }
  return {
    id: seg.id,
    kind: 'branch_split',
    startS: seg.startS,
    endS: seg.reconvergeS,
    reconvergeS: seg.reconvergeS,
    telegraphLeadS: seg.telegraphLeadS,
    defaultBranchId,
    gates,
    branches,
  };
}

function normalizeSegments(segments) {
  return segments.map((seg) =>
    seg.kind === 'branch_split'
      ? normalizeBranchSplitSegment(seg)
      : {
          id: seg.id,
          kind: 'corridor',
          startS: seg.startS,
          endS: seg.endS,
          pacing: isObj(seg.pacing)
            ? {
                waveLeadSec: numOr(seg.pacing.waveLeadSec, 1.5),
                maxDurationSec: numOr(seg.pacing.maxDurationSec, 30),
              }
            : { waveLeadSec: 1.5, maxDurationSec: 30 },
          waves: Array.isArray(seg.waves) ? seg.waves : [],
          rings: Array.isArray(seg.rings) ? seg.rings : [],
        }
  );
}

function validateInitialEncounter(init, curveIds, errors, isV2 = false) {
  if (init === undefined || init === null) return;
  if (!isObj(init)) return void errors.push('initialEncounter: must be an object');
  if (!Array.isArray(init.enemies)) return;
  for (let i = 0; i < init.enemies.length; i++) {
    validateEnemySpawn(init.enemies[i], `initialEncounter.enemies[${i}]`, curveIds, errors, isV2);
  }
}

function normalizeCorridor(raw) {
  const c = isObj(raw) ? raw : {};
  return {
    boundX: numOr(c.boundX, DEFAULT_LEVEL_CORRIDOR.boundX),
    minY: numOr(c.minY, DEFAULT_LEVEL_CORRIDOR.minY),
    maxY: numOr(c.maxY, DEFAULT_LEVEL_CORRIDOR.maxY),
    minZ: numOr(c.minZ, DEFAULT_LEVEL_CORRIDOR.minZ),
    maxZ: numOr(c.maxZ, DEFAULT_LEVEL_CORRIDOR.maxZ),
    spanZ: numOr(c.spanZ, DEFAULT_LEVEL_CORRIDOR.spanZ),
    plateauY: numOr(c.plateauY, 0),
  };
}

function normalizePacing(raw, waveCount, ringCount) {
  const p = isObj(raw) ? raw : {};
  return {
    phase1DurationSec: numOr(p.phase1DurationSec, DEFAULT_LEVEL_PACING.phase1DurationSec),
    waveStartSec: numOr(p.waveStartSec, DEFAULT_LEVEL_PACING.waveStartSec),
    waveIntervalSec: numOr(p.waveIntervalSec, DEFAULT_LEVEL_PACING.waveIntervalSec),
    maxWaves: Number.isInteger(p.maxWaves) ? p.maxWaves : waveCount,
    ringStartSec: numOr(p.ringStartSec, DEFAULT_LEVEL_PACING.ringStartSec),
    ringIntervalSec: numOr(p.ringIntervalSec, DEFAULT_LEVEL_PACING.ringIntervalSec),
    maxRings: Number.isInteger(p.maxRings) ? p.maxRings : ringCount,
    approachLeadSec: numOr(p.approachLeadSec, DEFAULT_LEVEL_PACING.approachLeadSec),
  };
}

function normalizeBossArena(raw, biome, bossArchetype, isV2 = false) {
  const ba = isObj(raw) ? raw : {};
  const defaultHp = bossArchetype === 'mecha_boa' ? 320 : bossArchetype === 'canyon_goliath' ? 280 : 220;
  const cullS = isV2 && isFin(ba.backdropCullS) && ba.backdropCullS > 0 ? ba.backdropCullS : null;
  const defaultCullZ = cullS !== null ? -cullS : bossArchetype === 'mecha_boa' ? -140 : -180;
  return {
    backdropCullZ: numOr(ba.backdropCullZ, defaultCullZ),
    ...(isV2
      ? {
          anchorS: isFin(ba.anchorS) && ba.anchorS > 0 ? ba.anchorS : null,
          backdropCullS: cullS ?? Math.abs(numOr(ba.backdropCullZ, defaultCullZ)),
        }
      : {}),
    clearHalfX: numOr(ba.clearHalfX, ARENA_CLEAR_HALF_X),
    anchoredApproach: ba.anchoredApproach !== false,
    anchoredBoss: ba.anchoredBoss !== undefined ? Boolean(ba.anchoredBoss) : bossArchetype !== 'mecha_boa',
    hasBackdrop: ba.hasBackdrop !== undefined ? Boolean(ba.hasBackdrop) : biome === 'jungle',
    coreHp: numOr(ba.coreHp, defaultHp),
    introSpeaker: strOr(ba.introSpeaker, 'SECTOR COMMANDER'),
    introMsg: strOr(ba.introMsg, 'Hostile dreadnought engaging!'),
    defeatSpeaker: strOr(ba.defeatSpeaker, 'SECTOR COMMANDER'),
    defeatMsg: strOr(ba.defeatMsg, 'Core critical — retreating!'),
  };
}

function normalizeWaterfall(raw) {
  if (!isObj(raw)) return null;
  return {
    startZ: numOr(raw.startZ, -1480),
    dropHeight: numOr(raw.dropHeight, 14.0),
    visMaxZ: numOr(raw.visMaxZ, 46),
    commsZ: numOr(raw.commsZ, -165),
    commsSpeaker: strOr(raw.commsSpeaker, 'SLIPPY // TECH'),
    commsMsg: strOr(raw.commsMsg, 'Waterfall drop ahead!'),
    commsColor: strOr(raw.commsColor, '#44f59a'),
    commsFreq: numOr(raw.commsFreq, 460),
  };
}

function validateBezierCurves(curves, errors) {
  const curveIds = new Set();
  if (curves.length > LEVEL_LIMITS.maxCurves) {
    errors.push('bezierCurves:quota');
    return curveIds;
  }
  let totalPts = 0;
  for (let i = 0; i < curves.length; i++) {
    validateBezierCurve(curves[i], i, errors);
    totalPts += Array.isArray(curves[i]?.points) ? curves[i].points.length : 0;
    if (isObj(curves[i]) && typeof curves[i].id === 'string') curveIds.add(curves[i].id);
  }
  if (totalPts > LEVEL_LIMITS.maxTotalCurvePoints) errors.push('bezierCurves.totalPoints:quota');
  return curveIds;
}

function validateCurvesAndScenery(d, errors, isV2 = false) {
  const curves = Array.isArray(d.bezierCurves) ? d.bezierCurves : [];
  const curveIds = validateBezierCurves(curves, errors);
  if (!isObj(d.scenery) || !Array.isArray(d.scenery.props)) errors.push('scenery.props');
  else if (d.scenery.props.length > LEVEL_LIMITS.maxProps) errors.push('scenery.props:quota');
  else for (let i = 0; i < d.scenery.props.length; i++) validateProp(d.scenery.props[i], i, errors, isV2);
  return { curves, curveIds };
}

function validateSplineSpanBounds(d, errors) {
  const totalLen = compileCorridorSpline(d.corridorSpline).totalLength;
  const maxS = totalLen + 1e-6;
  const segs = Array.isArray(d.segments) ? d.segments : [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const endKey = seg?.kind === 'branch_split' ? 'reconvergeS' : 'endS';
    if (isFin(seg?.[endKey]) && seg[endKey] > maxS) errors.push(`segments[${i}].${endKey}:exceedsSpline`);
  }
  if (isFin(d.bossArena?.anchorS) && d.bossArena.anchorS > maxS) {
    errors.push('bossArena.anchorS:exceedsSpline');
  }
}

function validateSchemaBody(d, isV2, curveIds, errors) {
  if (isV2) {
    const errBefore = errors.length;
    const enemyQuota = { total: 0, exceeded: false };
    validateCorridorSpline(d.corridorSpline, errors);
    const splineClean = errors.length === errBefore;
    validateSegments(d.segments, curveIds, errors, enemyQuota);
    validateV2WaveList(d.waves, 'waves', curveIds, errors, enemyQuota);
    validateV2RingList(d.rings, 'rings', errors);
    if (d.bossArena?.anchorS !== undefined && (!isFin(d.bossArena.anchorS) || d.bossArena.anchorS <= 0)) {
      errors.push('bossArena.anchorS');
    }
    if (splineClean) validateSplineSpanBounds(d, errors);
  } else {
    validateWaves(d.waves, curveIds, errors);
    validateRings(d.rings, errors);
  }
  validateInitialEncounter(d.initialEncounter, curveIds, errors, isV2);
  if (d.bossArena !== undefined && !isObj(d.bossArena)) errors.push('bossArena');
  if (d.waterfall !== undefined && d.waterfall !== null && !isObj(d.waterfall)) errors.push('waterfall');
}

/**
 * Validates a raw JSON level definition against Iron Bastion Level Schema v1 or v2.
 * Returns `{ ok, value, errors }` with normalized defaults applied on success.
 * @param {unknown} raw
 * @returns {{ ok: boolean, value: Record<string, any> | null, errors: string[] }}
 */
export function validateLevelDefinition(raw) {
  /** @type {string[]} */
  const errors = [];
  if (!isObj(raw)) return { ok: false, value: null, errors: ['root'] };
  const d = /** @type {Record<string, any>} */ (raw);
  const isV2 = d.schemaVersion === LEVEL_SCHEMA_VERSION_V2;

  validateLevelHeader(d, errors);
  const { curves, curveIds } = validateCurvesAndScenery(d, errors, isV2);
  validateSchemaBody(d, isV2, curveIds, errors);
  if (errors.length > 0) return { ok: false, value: null, errors };

  const wavesArr = Array.isArray(d.waves) ? d.waves : [];
  const ringsArr = Array.isArray(d.rings) ? d.rings : [];
  const base = {
    schemaVersion: isV2 ? LEVEL_SCHEMA_VERSION_V2 : LEVEL_SCHEMA_VERSION,
    id: d.id,
    key: d.key,
    name: d.name,
    biome: d.biome,
    bossArchetype: d.bossArchetype,
    campaignChain: Boolean(d.campaignChain),
    hashes: Array.isArray(d.hashes) ? d.hashes.map(String) : [`#level${d.id}`, `#s${d.id}`],
    corridor: normalizeCorridor(d.corridor),
    pacing: normalizePacing(d.pacing, wavesArr.length, ringsArr.length),
    bossArena: normalizeBossArena(d.bossArena, d.biome, d.bossArchetype, isV2),
    waterfall: normalizeWaterfall(d.waterfall),
    entryComms: isObj(d.entryComms) ? d.entryComms : null,
    initialEncounter: isObj(d.initialEncounter) ? d.initialEncounter : null,
    bezierCurves: curves,
    waves: wavesArr,
    rings: ringsArr,
    scenery: { props: normalizeV2PropCoords(d.scenery.props, isV2) },
  };
  if (isV2) {
    base.corridorSpline = normalizeCorridorSpline(d.corridorSpline);
    base.segments = normalizeSegments(d.segments);
  }
  return { ok: true, value: base, errors: [] };
}

const isValidTeleportZ = (z) => isFin(z) && z >= TELEPORT_Z_MIN && z <= TELEPORT_Z_MAX;
const isValidTeleportS = (s) => isFin(s) && s >= 0 && s <= TELEPORT_S_MAX;

function validateTeleportPatch(p) {
  let levelId = null;
  if (p.levelId !== undefined) {
    if (!Number.isInteger(p.levelId) || p.levelId < 1 || p.levelId > 99) {
      return { ok: false, value: null, error: 'invalid_level_id' };
    }
    levelId = p.levelId;
  }
  if (p.s !== undefined) {
    if (!isValidTeleportS(p.s)) return { ok: false, value: null, error: 'invalid_teleport_s' };
    return { ok: true, value: { action: 'teleport', s: p.s, z: -p.s, levelId }, error: null };
  }
  if (!isValidTeleportZ(p.z)) return { ok: false, value: null, error: 'invalid_teleport_z' };
  return { ok: true, value: { action: 'teleport', z: p.z, levelId }, error: null };
}

/** @type {readonly (readonly [string, number])[]} */
const PATCH_QUOTAS = Object.freeze([
  ['props', LEVEL_LIMITS.maxProps],
  ['waves', LEVEL_LIMITS.maxWaves],
  ['rings', LEVEL_LIMITS.maxRings],
  ['bezierCurves', LEVEL_LIMITS.maxCurves],
  ['segments', LEVEL_LIMITS.maxSegments],
]);

function copyPatchArrays(p, out) {
  for (const [k, maxLen] of PATCH_QUOTAS) {
    if (!Array.isArray(p[k])) continue;
    if (p[k].length > maxLen) return `quota_exceeded:${k}`;
    out[k] = p[k];
  }
  return null;
}

function collectPatchCurveIds(curves) {
  const ids = new Set();
  if (!Array.isArray(curves)) return ids;
  for (const c of curves) if (isObj(c) && typeof c.id === 'string') ids.add(c.id);
  return ids;
}

function validatePatchProps(p, out) {
  if (!Array.isArray(out.props)) return null;
  const isV2Patch = Boolean(
    p.corridorSpline ||
    p.segments ||
    p.schemaVersion === LEVEL_SCHEMA_VERSION_V2 ||
    out.props.some((pr) => isObj(pr) && isFin(pr.s) && isFin(pr.u))
  );
  const errs = [];
  for (let i = 0; i < out.props.length; i++) validateProp(out.props[i], i, errs, isV2Patch);
  return errs.length ? `invalid_props:${errs[0]}` : null;
}

const BOSS_NUM_KEYS = ['anchorS', 'backdropCullS', 'backdropCullZ', 'clearHalfX', 'coreHp'];
const BOSS_BOOL_KEYS = ['anchoredApproach', 'anchoredBoss', 'hasBackdrop'];
const BOSS_STR_KEYS = ['introSpeaker', 'introMsg', 'defeatSpeaker', 'defeatMsg'];

function sanitizePatchBossArena(ba) {
  /** @type {Record<string, any>} */
  const cleanBa = {};
  for (const k of BOSS_NUM_KEYS) if (isFin(ba[k])) cleanBa[k] = ba[k];
  for (const k of BOSS_BOOL_KEYS) if (ba[k] !== undefined) cleanBa[k] = Boolean(ba[k]);
  for (const k of BOSS_STR_KEYS)
    if (typeof ba[k] === 'string') cleanBa[k] = ba[k].slice(0, LEVEL_LIMITS.maxStringLen);
  return cleanBa;
}

function validatePatchBossArena(p, out) {
  if (!isObj(p.bossArena)) return null;
  const ba = p.bossArena;
  const checks = [
    ['anchorS', ba.anchorS === undefined || (isFin(ba.anchorS) && ba.anchorS > 0)],
    ['backdropCullS', ba.backdropCullS === undefined || (isFin(ba.backdropCullS) && ba.backdropCullS > 0)],
    ['backdropCullZ', ba.backdropCullZ === undefined || isFin(ba.backdropCullZ)],
    ['clearHalfX', ba.clearHalfX === undefined || (isFin(ba.clearHalfX) && ba.clearHalfX > 0)],
  ];
  for (const [field, ok] of checks) if (!ok) return `invalid_boss_arena:${field}`;
  out.bossArena = sanitizePatchBossArena(ba);
  return null;
}

function attachV2PatchFields(p, out) {
  if (p.corridorSpline !== undefined) {
    const errs = [];
    validateCorridorSpline(p.corridorSpline, errs);
    if (errs.length) return `invalid_corridor_spline:${errs[0]}`;
    out.corridorSpline = normalizeCorridorSpline(p.corridorSpline);
  }
  if (Array.isArray(p.segments)) {
    const errs = [];
    validateSegments(p.segments, collectPatchCurveIds(p.bezierCurves), errs, { total: 0, exceeded: false });
    if (errs.length) return `invalid_segments:${errs[0]}`;
    out.segments = normalizeSegments(p.segments);
  }
  const propErr = validatePatchProps(p, out) || validatePatchBossArena(p, out);
  if (propErr) return propErr;
  if (out.corridorSpline) {
    const errs = [];
    validateSplineSpanBounds(
      { corridorSpline: out.corridorSpline, segments: out.segments || [], bossArena: out.bossArena },
      errs
    );
    if (errs.length) return `invalid_v2_bounds:${errs[0]}`;
  }
  return null;
}

/**
 * Validates a partial live `level.patch` payload received over the Studio bridge.
 * @param {unknown} raw
 * @returns {{ ok: boolean, value: Record<string, any> | null, error: string | null }}
 */
export function validateLevelPatchPayload(raw) {
  if (!isObj(raw)) return { ok: false, value: null, error: 'patch_not_object' };
  const p = /** @type {Record<string, any>} */ (raw);
  if (p.action === 'teleport') return validateTeleportPatch(p);
  if (p.action === 'replace' && isObj(p.level)) {
    const res = validateLevelDefinition(p.level);
    return res.ok
      ? { ok: true, value: { action: 'replace', level: res.value }, error: null }
      : { ok: false, value: null, error: `invalid_level:${res.errors[0]}` };
  }
  if (!Number.isInteger(p.levelId) || p.levelId < 1 || p.levelId > 99)
    return { ok: false, value: null, error: 'invalid_level_id' };
  if (p.teleportS !== undefined && !isValidTeleportS(p.teleportS))
    return { ok: false, value: null, error: 'invalid_teleport_s' };
  if (p.teleportZ !== undefined && !isValidTeleportZ(p.teleportZ))
    return { ok: false, value: null, error: 'invalid_teleport_z' };
  const out = { action: 'patch', levelId: p.levelId };
  const patchErr = copyPatchArrays(p, out) || attachV2PatchFields(p, out);
  if (patchErr) return { ok: false, value: null, error: patchErr };
  if (p.teleportS !== undefined) out.teleportS = p.teleportS;
  if (p.teleportZ !== undefined) out.teleportZ = p.teleportZ;
  return { ok: true, value: out, error: null };
}
