// @ts-check
/**
 * Data-driven multi-sector level loader (`levels.length >= 3`) + deterministic 60 Hz
 * cubic Bézier trajectory evaluator with pre-baked Float64 arc-length LUT (zero-alloc hot path).
 * @module gameplay/levelLoader
 */
import { clamp } from '../core/math.js';
import { BUILTIN_LEVELS } from '../core/levelsBuiltin.js';
import {
  BISHOP_FRAME_MODE,
  DANGEROUS_BRANCH_KEYS,
  MIN_BRANCH_TELEGRAPH_LEAD_S,
  getV2RailRuntime,
  getV2SplineCore,
  registerV2CurveLookup,
} from '../core/v2RailBridge.js';

/** @type {Promise<void> | null} */
let v2RuntimePromise = null;

/**
 * Lazily loads and registers both v2 rail modules (`corridorSpline.js` + `v2RailRuntime.js`)
 * on demand so S1-S3 static boot pays ~0 B for v2 rail code (single-flight).
 * Clears the cached promise on rejection so callers can retry cleanly.
 * @returns {Promise<void>}
 */
export function ensureV2RuntimeLoaded() {
  v2RuntimePromise ??= Promise.all([import('../core/corridorSpline.js'), import('./v2RailRuntime.js')])
    .then(() => undefined)
    .catch((err) => {
      v2RuntimePromise = null;
      throw err;
    });
  return v2RuntimePromise;
}

/** @type {Promise<typeof import('../core/levelSchema.js')> | null} */
let levelSchemaModPromise = null;

/**
 * Lazily loads `src/core/levelSchema.js` only when dynamically loading S4+ or Studio levels,
 * keeping full schema validation out of the S1-S3 static boot bundle.
 */
export function loadLevelSchema() {
  if (!levelSchemaModPromise) levelSchemaModPromise = import('../core/levelSchema.js');
  return levelSchemaModPromise;
}

const VALID_BIOMES_FAST = new Set(['ocean', 'canyon', 'jungle', 'amazon']);
const CUSTOM_BIOME_FAST_RE = /^custom:[a-z0-9_]{1,24}$/;
const VALID_BOSSES_FAST = new Set(['iron_bastion', 'canyon_goliath', 'mecha_boa']);

const pickObj = (val, key) => (val && typeof val === 'object' ? { [key]: val } : {});

function normalizeQuickLevel(d) {
  const isV2 = d.schemaVersion === 2;
  const v2Core = isV2 ? getV2SplineCore() : null;
  return {
    schemaVersion: isV2 ? 2 : (d.schemaVersion ?? 1),
    id: d.id,
    key: typeof d.key === 'string' && d.key ? d.key : `sector${d.id}`,
    name: d.name.trim(),
    hashes: Array.isArray(d.hashes) ? d.hashes : [`#level${d.id}`, `#s${d.id}`],
    campaignChain: Boolean(d.campaignChain),
    biome: d.biome,
    bossArchetype: d.bossArchetype,
    corridor: d.corridor && typeof d.corridor === 'object' ? d.corridor : {},
    bossArena: d.bossArena && typeof d.bossArena === 'object' ? d.bossArena : {},
    ...pickObj(d.pacing, 'pacing'),
    ...pickObj(d.waterfall, 'waterfall'),
    ...pickObj(d.entryComms, 'entryComms'),
    ...pickObj(d.initialEncounter, 'initialEncounter'),
    ...(isV2 ? { corridorSpline: d.corridorSpline, segments: d.segments } : {}),
    bezierCurves: Array.isArray(d.bezierCurves) ? d.bezierCurves : [],
    scenery:
      isV2 && v2Core ? { ...d.scenery, props: v2Core.normalizeV2PropCoords(d.scenery.props, true) } : d.scenery,
    waves: Array.isArray(d.waves) ? d.waves : [],
    rings: Array.isArray(d.rings) ? d.rings : [],
  };
}

const isFinVec3 = (v) =>
  Array.isArray(v) && v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);

function isValidQuickGate(g, branches) {
  const okRange =
    Array.isArray(g?.uRange) &&
    g.uRange.length === 2 &&
    Number.isFinite(g.uRange[0]) &&
    Number.isFinite(g.uRange[1]) &&
    g.uRange[0] < g.uRange[1];
  const id = g?.branchId;
  return (
    Boolean(g) &&
    typeof id === 'string' &&
    Boolean(id.trim()) &&
    id.length <= 64 &&
    !DANGEROUS_BRANCH_KEYS.has(id) &&
    Object.hasOwn(branches, id) &&
    okRange
  );
}

function quickValidateBranchSplit(seg, idx, errors) {
  if (!Number.isFinite(seg.startS) || !Number.isFinite(seg.reconvergeS) || seg.reconvergeS <= seg.startS) {
    errors.push(`segments[${idx}].reconvergeS`);
  }
  if (!Number.isFinite(seg.telegraphLeadS) || seg.telegraphLeadS < MIN_BRANCH_TELEGRAPH_LEAD_S) {
    errors.push(`segments[${idx}].telegraphLeadS`);
  }
  const hasBranches = Boolean(seg.branches) && typeof seg.branches === 'object' && !Array.isArray(seg.branches);
  if (!hasBranches || !Array.isArray(seg.gates) || seg.gates.length !== 2) {
    return void errors.push(`segments[${idx}].gates`);
  }
  if (Object.keys(seg.branches).length > 6) {
    return void errors.push(`segments[${idx}].branches:quota`);
  }
  for (let gi = 0; gi < seg.gates.length; gi++) {
    if (!isValidQuickGate(seg.gates[gi], seg.branches)) errors.push(`segments[${idx}].gates[${gi}]`);
  }
}

function quickValidateV2Fields(d, errors) {
  const cs = d.corridorSpline;
  if (!cs || !Array.isArray(cs.points) || cs.points.length < 2) {
    errors.push('invalid_corridor_spline');
  } else {
    for (let i = 0; i < cs.points.length; i++) {
      const pt = cs.points[i];
      if (!pt || !isFinVec3(pt.co) || !isFinVec3(pt.handleLeft) || !isFinVec3(pt.handleRight)) {
        errors.push(`corridorSpline.points[${i}]`);
        break;
      }
    }
  }
  if (cs?.frameMode !== undefined && cs.frameMode !== BISHOP_FRAME_MODE) errors.push('invalid_frame_mode');
  if (!Array.isArray(d.segments) || d.segments.length === 0) return void errors.push('invalid_segments');
  for (let i = 0; i < d.segments.length; i++) {
    const seg = d.segments[i];
    if (!seg || typeof seg !== 'object') errors.push(`segments[${i}]`);
    else if (seg.kind === 'branch_split') quickValidateBranchSplit(seg, i, errors);
  }
}

function quickValidateLevel(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, value: null, errors: ['level_not_object'] };
  const d = /** @type {Record<string, any>} */ (raw);
  const isV2 = d.schemaVersion === 2;
  const hasValidSchema = d.schemaVersion === undefined || d.schemaVersion === 1 || d.schemaVersion === 2;
  const checks = [
    [!hasValidSchema, 'invalid_schema_version'],
    [!Number.isInteger(d.id) || d.id < 1, 'invalid_id'],
    [typeof d.name !== 'string' || !d.name.trim(), 'invalid_name'],
    [
      typeof d.biome !== 'string' || (!VALID_BIOMES_FAST.has(d.biome) && !CUSTOM_BIOME_FAST_RE.test(d.biome)),
      'invalid_biome',
    ],
    [!VALID_BOSSES_FAST.has(d.bossArchetype), 'invalid_boss'],
    [!d.scenery || !Array.isArray(d.scenery.props), 'invalid_scenery'],
    [!isV2 && (!Array.isArray(d.waves) || d.waves.length === 0), 'invalid_waves'],
  ];
  const errors = checks.filter(([fail]) => fail).map(([, code]) => /** @type {string} */ (code));
  if (isV2) quickValidateV2Fields(d, errors);
  if (errors.length) return { ok: false, value: null, errors };
  return { ok: true, value: normalizeQuickLevel(d), errors: [] };
}

const DEFAULT_LUT_STEPS_PER_SEG = 64;
const EPS_LEN = 1e-9;

/**
 * @typedef {Object} CompiledBezierCurve
 * @property {string} id
 * @property {number} durationSec
 * @property {boolean} relativeToFloor
 * @property {boolean} closed
 * @property {number} segCount
 * @property {number} stepsPerSeg
 * @property {Float64Array} ctrl Flat `[p0x,p0y,p0z, p1x,p1y,p1z, p2x,p2y,p2z, p3x,p3y,p3z]` per segment.
 * @property {Float64Array} lut Cumulative arc-length table of size `segCount * stepsPerSeg + 1`.
 * @property {number} totalLength
 */

/**
 * Evaluates a single cubic Bézier segment at local `t in [0, 1]` into `outPos` and optional `outTan`.
 * Zero heap allocation.
 * @param {Float64Array} ctrl
 * @param {number} segIdx
 * @param {number} t
 * @param {{ x: number, y: number, z: number }} outPos
 * @param {{ x: number, y: number, z: number } | null} [outTan=null]
 */
function evalCubicSegment(ctrl, segIdx, t, outPos, outTan = null) {
  const o = segIdx * 12;
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const b0 = mt2 * mt;
  const b1 = 3 * mt2 * t;
  const b2 = 3 * mt * t2;
  const b3 = t2 * t;
  const p0x = ctrl[o],
    p0y = ctrl[o + 1],
    p0z = ctrl[o + 2];
  const p1x = ctrl[o + 3],
    p1y = ctrl[o + 4],
    p1z = ctrl[o + 5];
  const p2x = ctrl[o + 6],
    p2y = ctrl[o + 7],
    p2z = ctrl[o + 8];
  const p3x = ctrl[o + 9],
    p3y = ctrl[o + 10],
    p3z = ctrl[o + 11];
  outPos.x = b0 * p0x + b1 * p1x + b2 * p2x + b3 * p3x;
  outPos.y = b0 * p0y + b1 * p1y + b2 * p2y + b3 * p3y;
  outPos.z = b0 * p0z + b1 * p1z + b2 * p2z + b3 * p3z;
  if (outTan) {
    const d0 = 3 * mt2;
    const d1 = 6 * mt * t;
    const d2 = 3 * t2;
    outTan.x = d0 * (p1x - p0x) + d1 * (p2x - p1x) + d2 * (p3x - p2x);
    outTan.y = d0 * (p1y - p0y) + d1 * (p2y - p1y) + d2 * (p3y - p2y);
    outTan.z = d0 * (p1z - p0z) + d1 * (p2z - p1z) + d2 * (p3z - p2z);
  }
}

/**
 * Compiles a JSON Bézier curve into a deterministic Float64 segment buffer + cumulative arc-length LUT.
 * @param {Record<string, any>} curveDef
 * @param {number} [lutStepsPerSeg=64]
 * @returns {CompiledBezierCurve}
 */
export function compileBezierCurve(curveDef, lutStepsPerSeg = DEFAULT_LUT_STEPS_PER_SEG) {
  const pts = curveDef.points;
  const closed = Boolean(curveDef.closed);
  const segCount = closed ? pts.length : pts.length - 1;
  const steps = Math.max(8, Math.floor(lutStepsPerSeg));
  const ctrl = new Float64Array(segCount * 12);

  for (let s = 0; s < segCount; s++) {
    const a = pts[s];
    const b = pts[(s + 1) % pts.length];
    const o = s * 12;
    ctrl[o] = a.co[0];
    ctrl[o + 1] = a.co[1];
    ctrl[o + 2] = a.co[2];
    ctrl[o + 3] = a.handleRight[0];
    ctrl[o + 4] = a.handleRight[1];
    ctrl[o + 5] = a.handleRight[2];
    ctrl[o + 6] = b.handleLeft[0];
    ctrl[o + 7] = b.handleLeft[1];
    ctrl[o + 8] = b.handleLeft[2];
    ctrl[o + 9] = b.co[0];
    ctrl[o + 10] = b.co[1];
    ctrl[o + 11] = b.co[2];
  }

  const totalSamples = segCount * steps;
  const lut = new Float64Array(totalSamples + 1);
  const prev = { x: ctrl[0], y: ctrl[1], z: ctrl[2] };
  const curr = { x: 0, y: 0, z: 0 };
  let acc = 0;

  for (let s = 0; s < segCount; s++) {
    for (let k = 1; k <= steps; k++) {
      evalCubicSegment(ctrl, s, k / steps, curr, null);
      acc += Math.hypot(curr.x - prev.x, curr.y - prev.y, curr.z - prev.z);
      lut[s * steps + k] = acc;
      prev.x = curr.x;
      prev.y = curr.y;
      prev.z = curr.z;
    }
  }

  return {
    id: String(curveDef.id),
    durationSec: Number(curveDef.durationSec) || 4.0,
    relativeToFloor: Boolean(curveDef.relativeToFloor),
    closed,
    segCount,
    stepsPerSeg: steps,
    ctrl,
    lut,
    totalLength: acc,
  };
}

/**
 * Evaluates a compiled Bézier curve at normalized arc-length fraction `u in [0, 1]`
 * with constant cruise speed and zero allocations.
 * @param {CompiledBezierCurve} curve
 * @param {number} u
 * @param {{ x: number, y: number, z: number }} outPos
 * @param {{ x: number, y: number, z: number } | null} [outTan=null]
 * @returns {{ x: number, y: number, z: number }}
 */
export function evaluateBezierCurve(curve, u, outPos, outTan = null) {
  const clampedU = clamp(u, 0, 1);
  const { lut, totalLength, segCount, stepsPerSeg, ctrl } = curve;
  if (totalLength <= EPS_LEN) {
    evalCubicSegment(ctrl, 0, 0, outPos, outTan);
    return outPos;
  }
  const targetS = clampedU * totalLength;
  let lo = 0;
  let hi = lut.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (lut[mid] <= targetS) lo = mid;
    else hi = mid;
  }
  const s0 = lut[lo];
  const s1 = lut[hi];
  const frac = s1 - s0 > EPS_LEN ? (targetS - s0) / (s1 - s0) : 0;
  const globalStep = lo + frac;
  const segIdx = Math.min(segCount - 1, Math.floor(globalStep / stepsPerSeg));
  const localT = clamp((globalStep - segIdx * stepsPerSeg) / stepsPerSeg, 0, 1);
  evalCubicSegment(ctrl, segIdx, localT, outPos, outTan);
  return outPos;
}

function compileSegmentBranches(seg, v2Core) {
  /** @type {Map<string, import('../core/corridorSpline.js').CompiledBranchDelta>} */
  const branchMap = new Map();
  const referenced = new Set(Array.isArray(seg.gates) ? seg.gates.map((g) => g?.branchId) : []);
  if (typeof seg.defaultBranchId === 'string') referenced.add(seg.defaultBranchId);
  for (const [bId, bDef] of Object.entries(seg.branches)) {
    if (referenced.size > 0 && !referenced.has(bId)) continue;
    branchMap.set(bId, v2Core.compileBranchDelta(bId, bDef, seg.startS, seg.reconvergeS));
  }
  return branchMap;
}

function normalizeCompiledBossArena(rawBa, lastEndS, totalLen) {
  const ba = rawBa && typeof rawBa === 'object' ? { ...rawBa } : {};
  const rawAnchor = Number.isFinite(ba.anchorS) && ba.anchorS > 0 ? ba.anchorS : lastEndS;
  ba.anchorS = Math.min(rawAnchor, totalLen);
  if (Number.isFinite(ba.backdropCullS) && ba.backdropCullS > 0 && !Number.isFinite(ba.backdropCullZ)) {
    ba.backdropCullZ = -ba.backdropCullS;
  }
  return ba;
}

/**
 * Compiles v2 corridor spline, branch deltas, and content hash onto a validated v2 level definition.
 * @param {Record<string, any>} def
 * @param {Record<string, any>} v2Core
 * @returns {Record<string, any>}
 */
function compileV2Extensions(def, v2Core) {
  const compiledCorridorSpline = v2Core.compileCorridorSpline(def.corridorSpline);
  const totalLen = compiledCorridorSpline.totalLength;
  /** @type {Map<string, Map<string, import('../core/corridorSpline.js').CompiledBranchDelta>>} */
  const compiledBranches = new Map();
  let lastEndS = totalLen;
  const segs = Array.isArray(def.segments) ? def.segments : [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const endS = seg.kind === 'branch_split' ? seg.reconvergeS : seg.endS;
    if (Number.isFinite(endS) && endS > 0) lastEndS = endS;
    if (seg.kind === 'branch_split' && seg.branches) {
      compiledBranches.set(seg.id, compileSegmentBranches(seg, v2Core));
    }
  }
  return {
    bossArena: normalizeCompiledBossArena(def.bossArena, lastEndS, totalLen),
    compiledCorridorSpline,
    compiledBranches,
    levelHash: v2Core.computeLevelContentHash(def),
  };
}

/**
 * Attaches compiled Bézier lookup map (and v2 Bishop corridor LUT when `schemaVersion === 2`)
 * onto a validated level definition.
 * @param {Record<string, any>} def
 * @returns {Record<string, any>}
 */
function compileLevelRecord(def) {
  /** @type {Map<string, CompiledBezierCurve>} */
  const compiledCurves = new Map();
  const list = Array.isArray(def.bezierCurves) ? def.bezierCurves : [];
  for (let i = 0; i < list.length; i++) {
    const c = compileBezierCurve(list[i]);
    compiledCurves.set(c.id, c);
  }
  if (def.schemaVersion !== 2) return { ...def, compiledCurves };
  const v2Core = getV2SplineCore();
  if (!v2Core) return { ...def, compiledCurves };
  return { ...def, ...compileV2Extensions(def, v2Core), compiledCurves };
}

/** @type {Map<number, Record<string, any>>} */
const levelRegistry = new Map();

/**
 * Resets the runtime level registry back to the pre-bundled JSON-First SSOT levels.
 * @returns {number} Count of loaded built-in levels.
 */
export function resetBuiltinLevels() {
  levelRegistry.clear();
  for (let i = 0; i < BUILTIN_LEVELS.length; i++) {
    const rec = compileLevelRecord(BUILTIN_LEVELS[i]);
    levelRegistry.set(rec.id, rec);
  }
  return levelRegistry.size;
}

resetBuiltinLevels();

/**
 * Validates, compiles, and registers a sector level JSON dynamically (`S1..SN`, including `S4+`).
 * Uses `validator` (e.g. lazy `validateLevelDefinition`) when provided, falling back to structural guard.
 * @param {unknown} rawJson
 * @param {((raw: unknown) => { ok: boolean, value: any, errors: string[] }) | null} [validator=null]
 * @returns {{ ok: boolean, level: Record<string, any> | null, errors: string[] }}
 */
export function registerLevel(rawJson, validator = null) {
  const res = typeof validator === 'function' ? validator(rawJson) : quickValidateLevel(rawJson);
  if (!res.ok || !res.value) return { ok: false, level: null, errors: res.errors };
  if (res.value.schemaVersion === 2 && (!getV2SplineCore() || !getV2RailRuntime())) {
    return { ok: false, level: null, errors: ['v2_runtime_not_loaded'] };
  }
  const compiled = compileLevelRecord(res.value);
  levelRegistry.set(compiled.id, compiled);
  return { ok: true, level: compiled, errors: [] };
}

/**
 * Applies a partial live patch (`props`, `waves`, `rings`, `bezierCurves`, `bossArena`, `corridorSpline`, `segments`) onto a registered level.
 * @param {number} levelId
 * @param {Record<string, any>} patch
 * @param {((raw: unknown) => { ok: boolean, value: any, errors: string[] }) | null} [validator=null]
 * @returns {{ ok: boolean, level: Record<string, any> | null, errors: string[] }}
 */
export function patchLevel(levelId, patch, validator = null) {
  const cur = levelRegistry.get(levelId);
  if (!cur) return { ok: false, level: null, errors: [`unknown_level:${levelId}`] };
  const merged = {
    ...cur,
    compiledCurves: undefined,
    compiledCorridorSpline: undefined,
    compiledBranches: undefined,
    ...(Array.isArray(patch.bezierCurves) ? { bezierCurves: patch.bezierCurves } : {}),
    ...(Array.isArray(patch.waves) ? { waves: patch.waves } : {}),
    ...(Array.isArray(patch.rings) ? { rings: patch.rings } : {}),
    ...(patch.corridorSpline && typeof patch.corridorSpline === 'object'
      ? { corridorSpline: patch.corridorSpline }
      : {}),
    ...(Array.isArray(patch.segments) ? { segments: patch.segments } : {}),
    ...(patch.bossArena && typeof patch.bossArena === 'object'
      ? {
          bossArena: {
            ...cur.bossArena,
            ...patch.bossArena,
            ...(Number.isFinite(patch.bossArena.backdropCullS) &&
            patch.bossArena.backdropCullS > 0 &&
            patch.bossArena.backdropCullZ === undefined
              ? { backdropCullZ: -patch.bossArena.backdropCullS }
              : {}),
          },
        }
      : {}),
    ...(Array.isArray(patch.props) ? { scenery: { ...cur.scenery, props: patch.props } } : {}),
  };
  return registerLevel(merged, validator);
}

/**
 * Returns the compiled level definition for `levelId` (or `null` if unregistered).
 * @param {number} levelId
 * @returns {Record<string, any> | null}
 */
export const getLevel = (levelId) => levelRegistry.get(levelId) ?? null;

/**
 * Returns all registered levels sorted by ascending numeric `id`.
 * @returns {Record<string, any>[]}
 */
export const getAllLevels = () => Array.from(levelRegistry.values()).sort((a, b) => a.id - b.id);

/**
 * Returns the total number of registered levels (`>= 3`).
 * @returns {number}
 */
export const getLevelCount = () => levelRegistry.size;

/**
 * Returns the next registered sector ID strictly greater than `currentId`, or `0` if none.
 * Custom non-builtin sectors (`id >= 4`) only chain automatically if `campaignChain === true`.
 * @param {number} currentId
 * @returns {number}
 */
export function getNextLevelId(currentId) {
  let next = 0;
  for (const [id, lvl] of levelRegistry.entries()) {
    if (id <= currentId) continue;
    if (id >= 4 && lvl.campaignChain !== true) continue;
    if (next === 0 || id < next) next = id;
  }
  return next;
}

/**
 * Resolves a URL hash (`#level4`, `#boss3`, `#canyon`, `#s4`) to `{ levelId, jumpToBoss }`.
 * @param {string} hash
 * @returns {{ levelId: number, jumpToBoss: boolean }}
 */
export function resolveLevelFromHash(hash) {
  const h = String(hash || '')
    .trim()
    .toLowerCase();
  const jumpToBoss = h === '#boss' || h === '#boa' || /^#boss\d+$/.test(h);
  if (!h) return { levelId: 1, jumpToBoss: false };
  const numMatch = h.match(/^#(?:level|boss|s)(\d+)$/);
  if (numMatch) {
    const id = Number(numMatch[1]);
    if (levelRegistry.has(id)) return { levelId: id, jumpToBoss };
  }
  for (const lvl of levelRegistry.values()) {
    if (Array.isArray(lvl.hashes) && lvl.hashes.includes(h)) {
      return { levelId: lvl.id, jumpToBoss };
    }
  }
  return { levelId: 1, jumpToBoss };
}

/**
 * Returns the biome identifier (`'ocean' | 'canyon' | 'jungle'`) for `levelId`.
 * @param {number} levelId
 * @returns {string}
 */
export const getBiomeForLevel = (levelId) =>
  levelRegistry.get(levelId)?.biome ?? (levelId === 3 ? 'jungle' : levelId === 2 ? 'canyon' : 'ocean');

/**
 * Returns the boss archetype (`'iron_bastion' | 'canyon_goliath' | 'mecha_boa'`) for `levelId`.
 * @param {number} levelId
 * @returns {string}
 */
export const getBossArchetype = (levelId) =>
  levelRegistry.get(levelId)?.bossArchetype ??
  (levelId === 3 ? 'mecha_boa' : levelId === 2 ? 'canyon_goliath' : 'iron_bastion');

/**
 * Returns the Phase 2 boss arena back-cull Z coordinate for `levelId`.
 * @param {number} levelId
 * @returns {number}
 */
export const getBossBackdropCullZForLevel = (levelId) =>
  levelRegistry.get(levelId)?.bossArena?.backdropCullZ ?? (levelId === 3 ? -140 : -180);

/**
 * Returns `true` when `levelId` is registered with `schemaVersion === 2`.
 * @param {number} levelId
 * @returns {boolean}
 */
export const isLevelV2 = (levelId) => levelRegistry.get(levelId)?.schemaVersion === 2;

/**
 * Returns the compiled Bishop 3D corridor spline for a `schemaVersion: 2` level (or `null` for `v1`).
 * @param {number} levelId
 * @returns {import('../core/corridorSpline.js').CompiledCorridorSpline | null}
 */
export const getCompiledCorridorSpline = (levelId) => levelRegistry.get(levelId)?.compiledCorridorSpline ?? null;

/**
 * Looks up a compiled Bézier trajectory curve for `(levelId, curveId)`.
 * @param {number} levelId
 * @param {string} curveId
 * @returns {CompiledBezierCurve | null}
 */
export const getCompiledBezierCurve = (levelId, curveId) =>
  levelRegistry.get(levelId)?.compiledCurves?.get(curveId) ?? null;

registerV2CurveLookup(getCompiledBezierCurve);

/**
 * Fetches and registers a level JSON dynamically from `url` (e.g. `assets/studio/levels/sector_04.json`).
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ ok: boolean, level: Record<string, any> | null, errors: string[] }>}
 */
export async function loadLevelFromUrl(url, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') return { ok: false, level: null, errors: ['fetch_unavailable'] };
  const res = await fetchImpl(url, { cache: 'no-store' });
  if (!res.ok) return { ok: false, level: null, errors: [`http_${res.status}`] };
  const raw = await res.json();
  if (raw?.schemaVersion === 2) await ensureV2RuntimeLoaded();
  const { validateLevelDefinition } = await loadLevelSchema();
  return registerLevel(raw, validateLevelDefinition);
}

/**
 * Fetches `index.json` and registers any non-builtin dynamic sectors (`S4+`) listed inside it.
 * @param {string} [indexUrl='assets/studio/levels/index.json']
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ loaded: number[], errors: string[] }>}
 */
export async function loadLevelsFromIndexUrl(
  indexUrl = 'assets/studio/levels/index.json',
  fetchImpl = globalThis.fetch
) {
  const loaded = [];
  const errors = [];
  if (typeof fetchImpl !== 'function') return { loaded, errors: ['fetch_unavailable'] };
  const res = await fetchImpl(indexUrl, { cache: 'no-store' });
  if (!res.ok) return { loaded, errors: [`http_${res.status}`] };
  const idx = await res.json();
  const baseDir = indexUrl.slice(0, indexUrl.lastIndexOf('/') + 1);
  for (const ent of Array.isArray(idx?.levels) ? idx.levels : []) {
    if (ent.builtin && levelRegistry.has(ent.id)) continue;
    const lr = await loadLevelFromUrl(`${baseDir}${ent.file}`, fetchImpl);
    if (lr.ok && lr.level) loaded.push(lr.level.id);
    else errors.push(`${ent.file}: ${lr.errors.join(', ')}`);
  }
  return { loaded, errors };
}
