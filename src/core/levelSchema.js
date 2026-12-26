// @ts-check
/**
 * JSON-First Level Schema v1 (SSOT) for Iron Bastion sectors (S1–S3 & dynamic S4+).
 * Pure foundational module (`src/core/`): zero dependencies on higher layers.
 * @module core/levelSchema
 */
import { CORRIDOR_BOUNDS } from './worldSpecs.js';
import { ARENA_CLEAR_HALF_X } from './bossApproach.js';

export const LEVEL_SCHEMA_VERSION = 1;
export const TELEPORT_Z_MIN = -2500;
export const TELEPORT_Z_MAX = 200;
export const LEVEL_LIMITS = Object.freeze({
  maxProps: 512,
  maxWaves: 64,
  maxEnemiesPerWave: 32,
  maxTotalEnemies: 256,
  maxRings: 64,
  maxCurves: 64,
  maxPointsPerCurve: 64,
  maxTotalCurvePoints: 512,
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

/**
 * Validates a scenery prop placement entry.
 * @param {unknown} raw
 * @param {number} idx
 * @param {string[]} errors
 */
function validateProp(raw, idx, errors) {
  const pfx = `scenery.props[${idx}]`;
  if (!isObj(raw)) return void errors.push(pfx);
  const p = /** @type {Record<string, any>} */ (raw);
  if (typeof p.kind !== 'string' || (!PROP_SET.has(p.kind) && !CUSTOM_PROP_KIND_RE.test(p.kind))) {
    errors.push(`${pfx}.kind`);
  }
  if (!isFin(p.x) || !isFin(p.z)) errors.push(`${pfx}.xz`);
  if (p.y !== undefined && !isFin(p.y)) errors.push(`${pfx}.y`);
  if (p.scale !== undefined && (!isFin(p.scale) || p.scale <= 0 || p.scale > 20)) errors.push(`${pfx}.scale`);
  if (p.rotY !== undefined && !isFin(p.rotY)) errors.push(`${pfx}.rotY`);
}

/**
 * Validates a single enemy spawn entry inside a wave or initial encounter.
 * @param {unknown} raw
 * @param {string} pfx
 * @param {Set<string>} curveIds
 * @param {string[]} errors
 */
function validateEnemySpawn(raw, pfx, curveIds, errors) {
  if (!isObj(raw)) return void errors.push(pfx);
  const e = /** @type {Record<string, any>} */ (raw);
  if (typeof e.kind !== 'string' || !ENEMY_SET.has(e.kind)) errors.push(`${pfx}.kind`);
  if (!isFin(e.x) || !isFin(e.y) || !isFin(e.z)) errors.push(`${pfx}.xyz`);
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
  if (d.schemaVersion !== LEVEL_SCHEMA_VERSION) errors.push('schemaVersion');
  if (!Number.isInteger(d.id) || d.id < 1 || d.id > 99) errors.push('id');
  if (typeof d.key !== 'string' || !/^[a-z][a-z0-9_-]{1,23}$/.test(d.key)) errors.push('key');
  if (typeof d.name !== 'string' || !d.name.trim()) errors.push('name');
  if (typeof d.biome !== 'string' || (!BIOME_SET.has(d.biome) && !CUSTOM_BIOME_RE.test(d.biome)))
    errors.push('biome');
  if (typeof d.bossArchetype !== 'string' || !BOSS_SET.has(d.bossArchetype)) errors.push('bossArchetype');
}

function validateInitialEncounter(init, curveIds, errors) {
  if (init === undefined || init === null) return;
  if (!isObj(init)) return void errors.push('initialEncounter: must be an object');
  if (!Array.isArray(init.enemies)) return;
  for (let i = 0; i < init.enemies.length; i++) {
    validateEnemySpawn(init.enemies[i], `initialEncounter.enemies[${i}]`, curveIds, errors);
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

function normalizeBossArena(raw, biome, bossArchetype) {
  const ba = isObj(raw) ? raw : {};
  const defaultHp = bossArchetype === 'mecha_boa' ? 320 : bossArchetype === 'canyon_goliath' ? 280 : 220;
  return {
    backdropCullZ: numOr(ba.backdropCullZ, bossArchetype === 'mecha_boa' ? -140 : -180),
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

function validateCurvesAndScenery(d, errors) {
  const curves = Array.isArray(d.bezierCurves) ? d.bezierCurves : [];
  const curveIds = validateBezierCurves(curves, errors);
  if (!isObj(d.scenery) || !Array.isArray(d.scenery.props)) errors.push('scenery.props');
  else if (d.scenery.props.length > LEVEL_LIMITS.maxProps) errors.push('scenery.props:quota');
  else for (let i = 0; i < d.scenery.props.length; i++) validateProp(d.scenery.props[i], i, errors);
  return { curves, curveIds };
}

/**
 * Validates a raw JSON level definition against Iron Bastion Level Schema v1.
 * Returns `{ ok, value, errors }` with normalized defaults applied on success.
 * @param {unknown} raw
 * @returns {{ ok: boolean, value: Record<string, any> | null, errors: string[] }}
 */
export function validateLevelDefinition(raw) {
  /** @type {string[]} */
  const errors = [];
  if (!isObj(raw)) return { ok: false, value: null, errors: ['root'] };
  const d = /** @type {Record<string, any>} */ (raw);

  validateLevelHeader(d, errors);
  const { curves, curveIds } = validateCurvesAndScenery(d, errors);
  validateWaves(d.waves, curveIds, errors);
  validateRings(d.rings, errors);
  validateInitialEncounter(d.initialEncounter, curveIds, errors);

  if (d.bossArena !== undefined && !isObj(d.bossArena)) errors.push('bossArena');
  if (d.waterfall !== undefined && d.waterfall !== null && !isObj(d.waterfall)) errors.push('waterfall');
  if (errors.length > 0) return { ok: false, value: null, errors };

  return {
    ok: true,
    value: {
      schemaVersion: LEVEL_SCHEMA_VERSION,
      id: d.id,
      key: d.key,
      name: d.name,
      biome: d.biome,
      bossArchetype: d.bossArchetype,
      campaignChain: Boolean(d.campaignChain),
      hashes: Array.isArray(d.hashes) ? d.hashes.map(String) : [`#level${d.id}`, `#s${d.id}`],
      corridor: normalizeCorridor(d.corridor),
      pacing: normalizePacing(d.pacing, d.waves.length, d.rings.length),
      bossArena: normalizeBossArena(d.bossArena, d.biome, d.bossArchetype),
      waterfall: normalizeWaterfall(d.waterfall),
      entryComms: isObj(d.entryComms) ? d.entryComms : null,
      initialEncounter: isObj(d.initialEncounter) ? d.initialEncounter : null,
      bezierCurves: curves,
      waves: d.waves,
      rings: d.rings,
      scenery: { props: d.scenery.props },
    },
    errors: [],
  };
}

const isValidTeleportZ = (z) => isFin(z) && z >= TELEPORT_Z_MIN && z <= TELEPORT_Z_MAX;

function validateTeleportPatch(p) {
  if (!isValidTeleportZ(p.z)) return { ok: false, value: null, error: 'invalid_teleport_z' };
  const levelId = Number.isInteger(p.levelId) && p.levelId >= 1 ? p.levelId : null;
  return { ok: true, value: { action: 'teleport', z: p.z, levelId }, error: null };
}

/** @type {readonly (readonly [string, number])[]} */
const PATCH_QUOTAS = Object.freeze([
  ['props', LEVEL_LIMITS.maxProps],
  ['waves', LEVEL_LIMITS.maxWaves],
  ['rings', LEVEL_LIMITS.maxRings],
  ['bezierCurves', LEVEL_LIMITS.maxCurves],
]);

function copyPatchArrays(p, out) {
  for (const [k, maxLen] of PATCH_QUOTAS) {
    if (!Array.isArray(p[k])) continue;
    if (p[k].length > maxLen) return `quota_exceeded:${k}`;
    out[k] = p[k];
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
  if (p.teleportZ !== undefined && !isValidTeleportZ(p.teleportZ))
    return { ok: false, value: null, error: 'invalid_teleport_z' };
  const out = { action: 'patch', levelId: p.levelId };
  const quotaErr = copyPatchArrays(p, out);
  if (quotaErr) return { ok: false, value: null, error: quotaErr };
  if (isObj(p.bossArena)) out.bossArena = p.bossArena;
  if (p.teleportZ !== undefined) out.teleportZ = p.teleportZ;
  return { ok: true, value: out, error: null };
}
