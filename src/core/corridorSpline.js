// @ts-check
/**
 * 3D Bishop (Parallel Transport) Corridor Rail Compiler & Zero-GC Evaluator (`schemaVersion: 2`).
 * Pure foundational module (`src/core/`): Float64 LUT, twist-free S-curves, C1 reconvergent branch deltas,
 * deterministic `u = 0` fork resolution, and canonical level content hashing for `IBR2` metadata.
 * @module core/corridorSpline
 */
import { clamp } from './math.js';
import { CORRIDOR_BOUNDS } from './worldSpecs.js';
import {
  BISHOP_FRAME_MODE,
  DANGEROUS_BRANCH_KEYS,
  MIN_BRANCH_TELEGRAPH_LEAD_S,
  V2_RAIL_DEMO_LEVEL_ID,
  createCorridorFrameOut,
  registerV2SplineCore,
} from './v2RailBridge.js';

export {
  BISHOP_FRAME_MODE,
  MIN_BRANCH_TELEGRAPH_LEAD_S,
  V2_RAIL_DEMO_LEVEL_ID,
  DANGEROUS_BRANCH_KEYS,
  createCorridorFrameOut,
};
/** Default LUT samples per cubic Bézier corridor segment. */
export const DEFAULT_CORRIDOR_LUT_STEPS = 64;

/**
 * Normalizes `schemaVersion: 2` rail-anchored props (`s`, `u`, `v`) to populate Cartesian
 * fallbacks (`x`, `y`, `z`) for scenery spawners while preserving v1 props untouched.
 * @param {any[]} props
 * @param {boolean} isV2
 * @returns {any[]}
 */
export function normalizeV2PropCoords(props, isV2) {
  if (!isV2) return props;
  return props.map((p) =>
    p && Number.isFinite(p.s) && Number.isFinite(p.u)
      ? {
          ...p,
          x: Number.isFinite(p.x) ? p.x : p.u,
          y: Number.isFinite(p.y) ? p.y : Number.isFinite(p.v) ? p.v : 0,
          z: Number.isFinite(p.z) ? p.z : -p.s,
        }
      : p
  );
}

const DEG2RAD = Math.PI / 180;
const EPS = 1e-12;
const BOUNDARY_U_EPS = 1e-9;

/**
 * @typedef {Object} CorridorFrame
 * @property {number} s Arc-length distance along corridor rail (`m`).
 * @property {number} px Centerline world X (`m`).
 * @property {number} py Centerline world Y (`m`).
 * @property {number} pz Centerline world Z (`m`).
 * @property {number} tx Unit forward tangent X.
 * @property {number} ty Unit forward tangent Y.
 * @property {number} tz Unit forward tangent Z.
 * @property {number} rx Unit rolled Bishop right X.
 * @property {number} ry Unit rolled Bishop right Y.
 * @property {number} rz Unit rolled Bishop right Z.
 * @property {number} ux Unit rolled Bishop up X.
 * @property {number} uy Unit rolled Bishop up Y.
 * @property {number} uz Unit rolled Bishop up Z.
 * @property {number} rollRad Rail bank angle (`rad`).
 * @property {number} halfWidth Playable corridor lateral half-width (`m`).
 * @property {number} minY Minimum playable altitude above `floorY` (`m`).
 * @property {number} maxY Maximum playable altitude above `floorY` (`m`).
 * @property {number} speedMul Local speed multiplier.
 * @property {number} floorY Continuous floor elevation (`=== py`) (`m`).
 * @property {number} _hintIdx Cached LUT interval index for O(1) sequential lookups.
 */

/**
 * @typedef {Object} CompiledBranchDelta
 * @property {string} branchId
 * @property {number} startS
 * @property {number} reconvergeS
 * @property {number} speedMul
 * @property {number} rewardBonus
 * @property {boolean} hasDelta
 * @property {Float64Array | null} fKeys Sorted normalized fractions in `[0, 1]` including pinned `0` and `1`.
 * @property {Float64Array | null} duVals Lateral offset samples (`m`).
 * @property {Float64Array | null} dvVals Vertical offset samples (`m`).
 * @property {Float64Array | null} dRollVals Roll offset samples (`rad`).
 * @property {Float64Array | null} dWidthVals Half-width offset samples (`m`).
 * @property {Float64Array | null} duM Hermite slopes for `du`.
 * @property {Float64Array | null} dvM Hermite slopes for `dv`.
 * @property {Float64Array | null} dRollM Hermite slopes for `dRoll`.
 * @property {Float64Array | null} dWidthM Hermite slopes for `dWidth`.
 */

/**
 * @typedef {Object} CompiledCorridorSpline
 * @property {string} frameMode
 * @property {number} segCount
 * @property {number} stepsPerSeg
 * @property {number} sampleCount
 * @property {number} totalLength
 * @property {number} minFloorY
 * @property {number} maxFloorY
 * @property {Float64Array} ctrl Flat cubic control points (`segCount * 12`).
 * @property {Float64Array} sLut Cumulative arc-length table (`sampleCount`).
 * @property {Float64Array} pos Packed centerline positions (`sampleCount * 3`).
 * @property {Float64Array} tan Packed unit forward tangents (`sampleCount * 3`).
 * @property {Float64Array} up Packed unrolled Bishop up vectors (`sampleCount * 3`).
 * @property {Float64Array} attrs Packed `[rollRad, halfWidth, minY, maxY, speedMul]` (`sampleCount * 5`).
 */

const smootherstep01 = (x) => {
  const t = clamp(x, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

/**
 * Computes Fritsch-Carlson monotone cubic Hermite slopes over `(xs, ys)` with optional zero boundary slopes.
 * Guarantees C1 continuity and zero overshoot across control knots.
 * @param {Float64Array} xs Strictly increasing knot coordinates.
 * @param {Float64Array} ys Knot values.
 * @param {boolean} [clampBoundaryZero=false] When true, pins `m[0] = m[n-1] = 0` for C1 branch reconvergence.
 * @returns {Float64Array}
 */
function computeMonotoneSlopes(xs, ys, clampBoundaryZero = false) {
  const n = xs.length;
  const m = new Float64Array(n);
  if (n < 2) return m;
  const d = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const dx = xs[i + 1] - xs[i];
    d[i] = dx > EPS ? (ys[i + 1] - ys[i]) / dx : 0;
  }
  if (!clampBoundaryZero) {
    m[0] = d[0];
    m[n - 1] = d[n - 2];
  }
  for (let i = 1; i < n - 1; i++) {
    m[i] = d[i - 1] * d[i] > 0 ? 0.5 * (d[i - 1] + d[i]) : 0;
  }
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(d[i]) <= EPS) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const sq = a * a + b * b;
    if (sq > 9) {
      const scale = 3 / Math.sqrt(sq);
      m[i] = scale * a * d[i];
      m[i + 1] = scale * b * d[i];
    }
  }
  return m;
}

function evalHermite(xs, ys, ms, x) {
  const n = xs.length;
  if (n === 0) return 0;
  if (n === 1 || x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  const h = xs[hi] - xs[lo];
  if (h <= EPS) return ys[lo];
  const t = (x - xs[lo]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    (2 * t3 - 3 * t2 + 1) * ys[lo] +
    (t3 - 2 * t2 + t) * h * ms[lo] +
    (-2 * t3 + 3 * t2) * ys[hi] +
    (t3 - t2) * h * ms[hi]
  );
}

function evalHermiteDeriv(xs, ys, ms, x) {
  const n = xs.length;
  if (n < 2 || !Number.isFinite(x) || x <= xs[0] || x >= xs[n - 1]) return 0;
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  const h = xs[hi] - xs[lo];
  if (h <= EPS) return 0;
  const t = (x - xs[lo]) / h;
  const t2 = t * t;
  return (
    ((6 * t2 - 6 * t) * ys[lo] +
      (3 * t2 - 4 * t + 1) * h * ms[lo] +
      (-6 * t2 + 6 * t) * ys[hi] +
      (3 * t2 - 2 * t) * h * ms[hi]) /
    h
  );
}

function evalCubicPosTan(ctrl, segIdx, t, outP, outT) {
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
  outP[0] = b0 * p0x + b1 * p1x + b2 * p2x + b3 * p3x;
  outP[1] = b0 * p0y + b1 * p1y + b2 * p2y + b3 * p3y;
  outP[2] = b0 * p0z + b1 * p1z + b2 * p2z + b3 * p3z;
  const d0 = 3 * mt2;
  const d1 = 6 * mt * t;
  const d2 = 3 * t2;
  outT[0] = d0 * (p1x - p0x) + d1 * (p2x - p1x) + d2 * (p3x - p2x);
  outT[1] = d0 * (p1y - p0y) + d1 * (p2y - p1y) + d2 * (p3y - p2y);
  outT[2] = d0 * (p1z - p0z) + d1 * (p2z - p1z) + d2 * (p3z - p2z);
}

function normalizeInto(v, fbX, fbY, fbZ) {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len > EPS) {
    v[0] /= len;
    v[1] /= len;
    v[2] /= len;
  } else {
    v[0] = fbX;
    v[1] = fbY;
    v[2] = fbZ;
  }
}

function transportBishopUp(prevT, prevU, nextT, outU) {
  const vx = prevT[1] * nextT[2] - prevT[2] * nextT[1];
  const vy = prevT[2] * nextT[0] - prevT[0] * nextT[2];
  const vz = prevT[0] * nextT[1] - prevT[1] * nextT[0];
  const sinA = Math.hypot(vx, vy, vz);
  const cosA = clamp(prevT[0] * nextT[0] + prevT[1] * nextT[1] + prevT[2] * nextT[2], -1, 1);
  let ux = prevU[0];
  let uy = prevU[1];
  let uz = prevU[2];
  if (sinA > EPS) {
    const ax = vx / sinA;
    const ay = vy / sinA;
    const az = vz / sinA;
    const cx = ay * uz - az * uy;
    const cy = az * ux - ax * uz;
    const cz = ax * uy - ay * ux;
    const dotAU = ax * ux + ay * uy + az * uz;
    const omc = 1 - cosA;
    ux = ux * cosA + cx * sinA + ax * dotAU * omc;
    uy = uy * cosA + cy * sinA + ay * dotAU * omc;
    uz = uz * cosA + cz * sinA + az * dotAU * omc;
  }
  const dotUT = ux * nextT[0] + uy * nextT[1] + uz * nextT[2];
  outU[0] = ux - nextT[0] * dotUT;
  outU[1] = uy - nextT[1] * dotUT;
  outU[2] = uz - nextT[2] * dotUT;
  normalizeInto(outU, 0, 1, 0);
}

function initFirstUp(t0, outU) {
  const refX = 0;
  const refY = Math.abs(t0[1]) > 0.999 ? 0 : 1;
  const refZ = Math.abs(t0[1]) > 0.999 ? 1 : 0;
  const rx = t0[1] * refZ - t0[2] * refY;
  const ry = t0[2] * refX - t0[0] * refZ;
  const rz = t0[0] * refY - t0[1] * refX;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  const nrx = rx / rLen;
  const nry = ry / rLen;
  const nrz = rz / rLen;
  outU[0] = nry * t0[2] - nrz * t0[1];
  outU[1] = nrz * t0[0] - nrx * t0[2];
  outU[2] = nrx * t0[1] - nry * t0[0];
  normalizeInto(outU, 0, 1, 0);
}

function buildAttributeSplines(pts) {
  const n = pts.length;
  const xs = new Float64Array(n);
  const rolls = new Float64Array(n);
  const widths = new Float64Array(n);
  const minYs = new Float64Array(n);
  const maxYs = new Float64Array(n);
  const speeds = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    xs[i] = i;
    rolls[i] = (Number.isFinite(p.rollDeg) ? p.rollDeg : 0) * DEG2RAD;
    widths[i] = Number.isFinite(p.halfWidth) ? p.halfWidth : CORRIDOR_BOUNDS.boundX;
    minYs[i] = Number.isFinite(p.minY) ? p.minY : CORRIDOR_BOUNDS.minY;
    maxYs[i] = Number.isFinite(p.maxY) ? p.maxY : CORRIDOR_BOUNDS.maxY;
    speeds[i] = Number.isFinite(p.speedMul) ? p.speedMul : 1.0;
  }
  return {
    xs,
    rolls,
    rollM: computeMonotoneSlopes(xs, rolls),
    widths,
    widthM: computeMonotoneSlopes(xs, widths),
    minYs,
    minYM: computeMonotoneSlopes(xs, minYs),
    maxYs,
    maxYM: computeMonotoneSlopes(xs, maxYs),
    speeds,
    speedM: computeMonotoneSlopes(xs, speeds),
  };
}

function writeSampleAttrs(attrs, idx, sp, uKnot) {
  const o = idx * 5;
  attrs[o] = evalHermite(sp.xs, sp.rolls, sp.rollM, uKnot);
  attrs[o + 1] = evalHermite(sp.xs, sp.widths, sp.widthM, uKnot);
  attrs[o + 2] = evalHermite(sp.xs, sp.minYs, sp.minYM, uKnot);
  attrs[o + 3] = evalHermite(sp.xs, sp.maxYs, sp.maxYM, uKnot);
  attrs[o + 4] = evalHermite(sp.xs, sp.speeds, sp.speedM, uKnot);
}

/**
 * Compiles a `schemaVersion: 2` `corridorSpline` definition into a deterministic Float64
 * Bishop (Parallel Transport) LUT for zero-GC evaluation.
 * @param {Record<string, any>} corridorDef Validated `corridorSpline` block.
 * @returns {CompiledCorridorSpline}
 */
export function compileCorridorSpline(corridorDef) {
  const pts = corridorDef.points;
  const segCount = pts.length - 1;
  const stepsPerSeg = clamp(Math.floor(corridorDef.lutStepsPerSeg || DEFAULT_CORRIDOR_LUT_STEPS), 8, 256);
  const sampleCount = segCount * stepsPerSeg + 1;
  const ctrl = new Float64Array(segCount * 12);
  for (let s = 0; s < segCount; s++) {
    const a = pts[s];
    const b = pts[s + 1];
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

  const sLut = new Float64Array(sampleCount);
  const pos = new Float64Array(sampleCount * 3);
  const tan = new Float64Array(sampleCount * 3);
  const up = new Float64Array(sampleCount * 3);
  const attrs = new Float64Array(sampleCount * 5);
  const sp = buildAttributeSplines(pts);

  const pCur = new Float64Array(3);
  const tCur = new Float64Array(3);
  const tPrev = new Float64Array(3);
  const uPrev = new Float64Array(3);
  const uCur = new Float64Array(3);

  evalCubicPosTan(ctrl, 0, 0, pCur, tCur);
  normalizeInto(tCur, 0, 0, -1);
  initFirstUp(tCur, uCur);
  pos.set(pCur, 0);
  tan.set(tCur, 0);
  up.set(uCur, 0);
  writeSampleAttrs(attrs, 0, sp, 0);

  let acc = 0;
  let minFloorY = pCur[1];
  let maxFloorY = pCur[1];
  let prevX = pCur[0];
  let prevY = pCur[1];
  let prevZ = pCur[2];
  tPrev.set(tCur);
  uPrev.set(uCur);

  for (let seg = 0; seg < segCount; seg++) {
    for (let k = 1; k <= stepsPerSeg; k++) {
      const idx = seg * stepsPerSeg + k;
      const t = k / stepsPerSeg;
      evalCubicPosTan(ctrl, seg, t, pCur, tCur);
      normalizeInto(tCur, tPrev[0], tPrev[1], tPrev[2]);
      transportBishopUp(tPrev, uPrev, tCur, uCur);
      acc += Math.hypot(pCur[0] - prevX, pCur[1] - prevY, pCur[2] - prevZ);
      sLut[idx] = acc;
      pos.set(pCur, idx * 3);
      tan.set(tCur, idx * 3);
      up.set(uCur, idx * 3);
      writeSampleAttrs(attrs, idx, sp, seg + t);
      if (pCur[1] < minFloorY) minFloorY = pCur[1];
      if (pCur[1] > maxFloorY) maxFloorY = pCur[1];
      prevX = pCur[0];
      prevY = pCur[1];
      prevZ = pCur[2];
      tPrev.set(tCur);
      uPrev.set(uCur);
    }
  }

  return {
    frameMode: corridorDef.frameMode || BISHOP_FRAME_MODE,
    segCount,
    stepsPerSeg,
    sampleCount,
    totalLength: acc,
    minFloorY,
    maxFloorY,
    ctrl,
    sLut,
    pos,
    tan,
    up,
    attrs,
  };
}

/**
 * Compiles a branch `splineDelta` profile with pinned zero boundary values and zero boundary slopes
 * at `f = 0` (`startS`) and `f = 1` (`reconvergeS`) for exact C1 reconvergence.
 * @param {string} branchId
 * @param {Record<string, any>} branchDef
 * @param {number} startS
 * @param {number} reconvergeS
 * @returns {CompiledBranchDelta}
 */
export function compileBranchDelta(branchId, branchDef, startS, reconvergeS) {
  const raw = Array.isArray(branchDef?.splineDelta) ? branchDef.splineDelta : [];
  const speedMul = Number.isFinite(branchDef?.speedMul) ? branchDef.speedMul : 1.0;
  const rewardBonus = Number.isFinite(branchDef?.rewardBonus) ? branchDef.rewardBonus : 0;
  if (raw.length === 0) {
    return {
      branchId,
      startS,
      reconvergeS,
      speedMul,
      rewardBonus,
      hasDelta: false,
      fKeys: null,
      duVals: null,
      dvVals: null,
      dRollVals: null,
      dWidthVals: null,
      duM: null,
      dvM: null,
      dRollM: null,
      dWidthM: null,
    };
  }
  const sorted = raw
    .map((pt, i) => {
      const fRaw = Number.isFinite(pt.f)
        ? pt.f
        : Number.isFinite(pt.sFrac)
          ? pt.sFrac
          : (i + 1) / (raw.length + 1);
      return {
        f: clamp(fRaw, 0.01, 0.99),
        du: Number.isFinite(pt.du) ? pt.du : 0,
        dv: Number.isFinite(pt.dv) ? pt.dv : 0,
        dRoll: (Number.isFinite(pt.dRollDeg) ? pt.dRollDeg : 0) * DEG2RAD,
        dWidth: Number.isFinite(pt.dHalfWidth) ? pt.dHalfWidth : 0,
      };
    })
    .sort((a, b) => a.f - b.f);

  const interior = [];
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    if (interior.length > 0 && Math.abs(item.f - interior[interior.length - 1].f) <= 1e-5) {
      interior[interior.length - 1] = item;
    } else {
      interior.push(item);
    }
  }

  const n = interior.length + 2;
  const fKeys = new Float64Array(n);
  const duVals = new Float64Array(n);
  const dvVals = new Float64Array(n);
  const dRollVals = new Float64Array(n);
  const dWidthVals = new Float64Array(n);
  fKeys[0] = 0;
  fKeys[n - 1] = 1;
  for (let i = 0; i < interior.length; i++) {
    fKeys[i + 1] = interior[i].f;
    duVals[i + 1] = interior[i].du;
    dvVals[i + 1] = interior[i].dv;
    dRollVals[i + 1] = interior[i].dRoll;
    dWidthVals[i + 1] = interior[i].dWidth;
  }
  return {
    branchId,
    startS,
    reconvergeS,
    speedMul,
    rewardBonus,
    hasDelta: true,
    fKeys,
    duVals,
    dvVals,
    dRollVals,
    dWidthVals,
    duM: computeMonotoneSlopes(fKeys, duVals, true),
    dvM: computeMonotoneSlopes(fKeys, dvVals, true),
    dRollM: computeMonotoneSlopes(fKeys, dRollVals, true),
    dWidthM: computeMonotoneSlopes(fKeys, dWidthVals, true),
  };
}

function findLutInterval(sLut, s, hintIdx) {
  const last = sLut.length - 1;
  if (s <= sLut[0]) return 0;
  if (s >= sLut[last]) return last - 1;
  if (hintIdx >= 0 && hintIdx < last) {
    if (sLut[hintIdx] <= s && s <= sLut[hintIdx + 1]) return hintIdx;
    const next = hintIdx + 1;
    if (next < last && sLut[next] <= s && s <= sLut[next + 1]) return next;
  }
  let lo = 0;
  let hi = last;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (sLut[mid] <= s) lo = mid;
    else hi = mid;
  }
  return lo;
}

function applyRollToBasis(rbx, rby, rbz, ubx, uby, ubz, rollRad, out) {
  if (rollRad === 0) {
    out.rx = rbx;
    out.ry = rby;
    out.rz = rbz;
    out.ux = ubx;
    out.uy = uby;
    out.uz = ubz;
    return;
  }
  const c = Math.cos(rollRad);
  const sn = Math.sin(rollRad);
  out.rx = rbx * c + ubx * sn;
  out.ry = rby * c + uby * sn;
  out.rz = rbz * c + ubz * sn;
  out.ux = ubx * c - rbx * sn;
  out.uy = uby * c - rby * sn;
  out.uz = ubz * c - rbz * sn;
}

const _brPrevT = new Float64Array(3);
const _brNextT = new Float64Array(3);
const _brPrevU = new Float64Array(3);
const _brNextU = new Float64Array(3);

function applyBranchTangent(dduDs, ddvDs, rbx, rby, rbz, ubx, uby, ubz, out) {
  _brPrevT[0] = out.tx;
  _brPrevT[1] = out.ty;
  _brPrevT[2] = out.tz;
  _brNextT[0] = out.tx + dduDs * rbx + ddvDs * ubx;
  _brNextT[1] = out.ty + dduDs * rby + ddvDs * uby;
  _brNextT[2] = out.tz + dduDs * rbz + ddvDs * ubz;
  normalizeInto(_brNextT, out.tx, out.ty, out.tz);
  _brPrevU[0] = ubx;
  _brPrevU[1] = uby;
  _brPrevU[2] = ubz;
  transportBishopUp(_brPrevT, _brPrevU, _brNextT, _brNextU);
  out.tx = _brNextT[0];
  out.ty = _brNextT[1];
  out.tz = _brNextT[2];
  let nrx = _brNextT[1] * _brNextU[2] - _brNextT[2] * _brNextU[1];
  let nry = _brNextT[2] * _brNextU[0] - _brNextT[0] * _brNextU[2];
  let nrz = _brNextT[0] * _brNextU[1] - _brNextT[1] * _brNextU[0];
  const rLen = Math.hypot(nrx, nry, nrz) || 1;
  nrx /= rLen;
  nry /= rLen;
  nrz /= rLen;
  const nux = nry * _brNextT[2] - nrz * _brNextT[1];
  const nuy = nrz * _brNextT[0] - nrx * _brNextT[2];
  const nuz = nrx * _brNextT[1] - nry * _brNextT[0];
  applyRollToBasis(nrx, nry, nrz, nux, nuy, nuz, out.rollRad, out);
}

function applyBranchOverride(branch, s, rbx, rby, rbz, ubx, uby, ubz, out) {
  const span = branch.reconvergeS - branch.startS;
  if (!Number.isFinite(span) || span <= EPS || !Number.isFinite(s) || s < branch.startS || s > branch.reconvergeS)
    return;
  const f = clamp((s - branch.startS) / span, 0, 1);
  if (branch.speedMul !== 1.0) {
    const env = smootherstep01(f / 0.15) * (1 - smootherstep01((f - 0.85) / 0.15));
    out.speedMul *= 1 + (branch.speedMul - 1) * env;
  }
  if (!branch.hasDelta || !branch.fKeys) return;
  const du = evalHermite(branch.fKeys, branch.duVals, branch.duM, f);
  const dv = evalHermite(branch.fKeys, branch.dvVals, branch.dvM, f);
  const dduDs = evalHermiteDeriv(branch.fKeys, branch.duVals, branch.duM, f) / span;
  const ddvDs = evalHermiteDeriv(branch.fKeys, branch.dvVals, branch.dvM, f) / span;
  const dRoll = evalHermite(branch.fKeys, branch.dRollVals, branch.dRollM, f);
  const dWidth = evalHermite(branch.fKeys, branch.dWidthVals, branch.dWidthM, f);
  out.px += rbx * du + ubx * dv;
  out.py += rby * du + uby * dv;
  out.pz += rbz * du + ubz * dv;
  if (dRoll !== 0) out.rollRad += dRoll;
  if (Math.abs(dduDs) > EPS || Math.abs(ddvDs) > EPS) {
    applyBranchTangent(dduDs, ddvDs, rbx, rby, rbz, ubx, uby, ubz, out);
  } else if (dRoll !== 0) {
    applyRollToBasis(rbx, rby, rbz, ubx, uby, ubz, out.rollRad, out);
  }
  out.halfWidth = Math.max(8, out.halfWidth + dWidth);
  out.floorY = out.py;
}

/**
 * Evaluates a compiled Bishop corridor spline at arc-length `s` into pre-allocated `out` (`0-GC`).
 * Uses O(1) hint check with O(log N) binary-search fallback on the Float64 arc-length LUT.
 * @param {CompiledCorridorSpline} compiled
 * @param {number} s Arc-length distance (`m`).
 * @param {CorridorFrame} out Reusable output frame.
 * @param {CompiledBranchDelta | null} [activeBranch=null] Optional active branch delta.
 * @returns {CorridorFrame}
 */
export function evaluateCorridorSpline(compiled, s, out, activeBranch = null) {
  const clampedS = clamp(Number.isFinite(s) ? s : 0, 0, compiled.totalLength);
  const { sLut, pos, tan, up, attrs } = compiled;
  const lo = findLutInterval(sLut, clampedS, out._hintIdx);
  const hi = lo + 1;
  const s0 = sLut[lo];
  const s1 = sLut[hi];
  const frac = s1 - s0 > EPS ? (clampedS - s0) / (s1 - s0) : 0;
  const o0 = lo * 3;
  const o1 = hi * 3;
  out.s = clampedS;
  out._hintIdx = lo;
  out.px = pos[o0] + (pos[o1] - pos[o0]) * frac;
  out.py = pos[o0 + 1] + (pos[o1 + 1] - pos[o0 + 1]) * frac;
  out.pz = pos[o0 + 2] + (pos[o1 + 2] - pos[o0 + 2]) * frac;

  let tx = tan[o0] + (tan[o1] - tan[o0]) * frac;
  let ty = tan[o0 + 1] + (tan[o1 + 1] - tan[o0 + 1]) * frac;
  let tz = tan[o0 + 2] + (tan[o1 + 2] - tan[o0 + 2]) * frac;
  const tLen = Math.hypot(tx, ty, tz) || 1;
  tx /= tLen;
  ty /= tLen;
  tz /= tLen;
  out.tx = tx;
  out.ty = ty;
  out.tz = tz;

  let ubx = up[o0] + (up[o1] - up[o0]) * frac;
  let uby = up[o0 + 1] + (up[o1 + 1] - up[o0 + 1]) * frac;
  let ubz = up[o0 + 2] + (up[o1 + 2] - up[o0 + 2]) * frac;
  const dotUT = ubx * tx + uby * ty + ubz * tz;
  ubx -= tx * dotUT;
  uby -= ty * dotUT;
  ubz -= tz * dotUT;
  const uLen = Math.hypot(ubx, uby, ubz) || 1;
  ubx /= uLen;
  uby /= uLen;
  ubz /= uLen;

  let rbx = ty * ubz - tz * uby;
  let rby = tz * ubx - tx * ubz;
  let rbz = tx * uby - ty * ubx;
  const rLen = Math.hypot(rbx, rby, rbz) || 1;
  rbx /= rLen;
  rby /= rLen;
  rbz /= rLen;

  const a0 = lo * 5;
  const a1 = hi * 5;
  out.rollRad = attrs[a0] + (attrs[a1] - attrs[a0]) * frac;
  out.halfWidth = attrs[a0 + 1] + (attrs[a1 + 1] - attrs[a0 + 1]) * frac;
  out.minY = attrs[a0 + 2] + (attrs[a1 + 2] - attrs[a0 + 2]) * frac;
  out.maxY = attrs[a0 + 3] + (attrs[a1 + 3] - attrs[a0 + 3]) * frac;
  out.speedMul = attrs[a0 + 4] + (attrs[a1 + 4] - attrs[a0 + 4]) * frac;
  out.floorY = out.py;

  applyRollToBasis(rbx, rby, rbz, ubx, uby, ubz, out.rollRad, out);
  if (activeBranch) applyBranchOverride(activeBranch, clampedS, rbx, rby, rbz, ubx, uby, ubz, out);
  return out;
}

/**
 * Projects a local rail coordinate `(entityS, entityU, entityV)` into the player's horizontal-level
 * heading camera frame (`x = lateral`, `y = worldY`, `z = -aheadDistance`) with zero allocations and
 * zero double-roll (camera roll is applied once by `cameraDirector` on `camera.quaternion`).
 * At `entityS === playerFrame.s` (`groundToWater = false`), reduces cleanly to `(entityU, playerFrame.floorY + entityV, 0)`.
 * @param {CompiledCorridorSpline} compiled
 * @param {CorridorFrame} playerFrame Evaluated frame at player `s`.
 * @param {number} entityS Entity arc-length coordinate (`m`).
 * @param {number} entityU Entity local lateral coordinate (`m`).
 * @param {number} entityV Entity local vertical offset above centerline or water (`m`).
 * @param {CompiledBranchDelta | null} activeBranch Branch delta owning the entity (or active player branch).
 * @param {{ x: number, y: number, z: number }} outVec Destination vector.
 * @param {CorridorFrame} scratchFrame Reusable scratch frame.
 * @param {boolean} [groundToWater=false] When `true`, anchors vertical base to `Y = 0` water plane instead of `f1.floorY`.
 * @param {{ yaw: number } | null} [outPose=null] Optional scratch output receiving curve-relative Three.js `rotation.y` (`rad`).
 * @returns {{ x: number, y: number, z: number }}
 */
export function projectRailLocalToCameraFrame(
  compiled,
  playerFrame,
  entityS,
  entityU,
  entityV,
  activeBranch,
  outVec,
  scratchFrame,
  groundToWater = false,
  outPose = null
) {
  const f1 = evaluateCorridorSpline(compiled, entityS, scratchFrame, activeBranch);
  const h0Len = Math.hypot(playerFrame.tx, playerFrame.tz);
  let h0Tx = 0;
  let h0Tz = -1;
  if (h0Len > 1e-8) {
    h0Tx = playerFrame.tx / h0Len;
    h0Tz = playerFrame.tz / h0Len;
  } else {
    const r0Len = Math.hypot(playerFrame.rx, playerFrame.rz);
    if (r0Len > 1e-8) {
      h0Tx = playerFrame.rz / r0Len;
      h0Tz = -playerFrame.rx / r0Len;
    }
  }
  const h0Rx = -h0Tz;
  const h0Rz = h0Tx;
  const h1Len = Math.hypot(f1.tx, f1.tz);
  const h1Tx = h1Len > 1e-8 ? f1.tx / h1Len : h0Tx;
  const h1Tz = h1Len > 1e-8 ? f1.tz / h1Len : h0Tz;
  const wx = f1.px - h1Tz * entityU;
  const wy = (groundToWater ? 0 : f1.floorY) + entityV;
  const wz = f1.pz + h1Tx * entityU;
  const dx = wx - playerFrame.px;
  const dz = wz - playerFrame.pz;
  outVec.x = dx * h0Rx + dz * h0Rz;
  outVec.y = wy;
  outVec.z = -(dx * h0Tx + dz * h0Tz);
  if (outPose) outPose.yaw = Math.atan2(-(h1Tx * h0Rx + h1Tz * h0Rz), h1Tx * h0Tx + h1Tz * h0Tz);
  return outVec;
}

/**
 * Resolves the active branch ID deterministically when crossing a `branch_split` segment gate.
 * Enforces an explicit deterministic default branch at the `u = 0` boundary (`|u| <= 1e-9`).
 * @param {{ gates: Array<{ branchId: string, uRange: [number, number], vRange?: [number, number] }>, defaultBranchId?: string }} segment
 * @param {number} u Player local lateral coordinate (`m`).
 * @param {number} v Player local altitude above floor (`m`).
 * @returns {string}
 */
export function resolveBranchGate(segment, u, v) {
  const gates = segment.gates;
  const fallback = segment.defaultBranchId || gates[0].branchId;
  if (!Number.isFinite(u) || Math.abs(u) <= BOUNDARY_U_EPS) return fallback;
  let uOnlyMatch = '';
  for (let i = 0; i < gates.length; i++) {
    const g = gates[i];
    if (u < g.uRange[0] || u > g.uRange[1]) continue;
    if (!uOnlyMatch) uOnlyMatch = g.branchId;
    if (!g.vRange || (Number.isFinite(v) && v >= g.vRange[0] && v <= g.vRange[1])) return g.branchId;
  }
  return uOnlyMatch || fallback;
}

const _textEncoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;

function pushUtf8CodePoint(bytes, c) {
  if (c < 0x80) bytes.push(c);
  else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
  else if (c >= 0x10000)
    bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
}

function encodeUtf8Bytes(str) {
  if (_textEncoder) return _textEncoder.encode(str);
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        c = 0x10000 + (((c & 0x3ff) << 10) | (next & 0x3ff));
        i++;
      } else {
        c = 0xfffd;
      }
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      c = 0xfffd;
    }
    pushUtf8CodePoint(bytes, c);
  }
  return bytes;
}

/**
 * Computes a deterministic 32-bit FNV-1a hexadecimal content hash (`8` chars) for a level definition
 * (ignoring runtime compiled caches), stored in `IBR2` replay metadata for `schemaVersion: 2`.
 * @param {Record<string, any>} levelDef
 * @returns {string}
 */
export function computeLevelContentHash(levelDef) {
  const payload = JSON.stringify({
    schemaVersion: levelDef.schemaVersion ?? 1,
    id: levelDef.id,
    key: levelDef.key,
    biome: levelDef.biome,
    bossArchetype: levelDef.bossArchetype,
    corridor: levelDef.corridor ?? null,
    pacing: levelDef.pacing ?? null,
    waterfall: levelDef.waterfall ?? null,
    initialEncounter: levelDef.initialEncounter ?? null,
    corridorSpline: levelDef.corridorSpline ?? null,
    segments: levelDef.segments ?? null,
    bossArena: levelDef.bossArena ?? null,
    waves: Array.isArray(levelDef.waves) ? levelDef.waves : null,
    rings: Array.isArray(levelDef.rings) ? levelDef.rings : null,
    sceneryProps: Array.isArray(levelDef.scenery?.props) ? levelDef.scenery.props : null,
    bezierCurves: Array.isArray(levelDef.bezierCurves) ? levelDef.bezierCurves : null,
  });
  const bytes = encodeUtf8Bytes(payload);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h = Math.imul(h ^ bytes[i], 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

registerV2SplineCore({
  compileCorridorSpline,
  compileBranchDelta,
  evaluateCorridorSpline,
  projectRailLocalToCameraFrame,
  resolveBranchGate,
  computeLevelContentHash,
  normalizeV2PropCoords,
});
