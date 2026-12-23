// @ts-check
import { clamp } from '../core/math.js';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { raycastBvh, anyHitBvh, nearestTriangleBvh } from '../core/triangleBvh.js';
import { CORRIDOR_MIN_Z, CORRIDOR_SPAN } from '../core/worldSpecs.js';
import {
  GI_GRID_NX,
  GI_GRID_NY,
  GI_GRID_NZ,
  GI_SLICE_LUT_SIZE,
  GI_BAKE_PARAMS,
  SECTOR_GI_PROFILES,
  getGiProfileForLevel,
  wrapCorridorZ,
} from './giBinary.js';
import { evalSkyRadiance, evalFloorRadiance } from './giSceneExtractor.js';

/** Re-exported GI grid dimensions, LUT size, bake parameters, and sector profiles from `giBinary.js`. */
export { GI_GRID_NX, GI_GRID_NY, GI_GRID_NZ, GI_SLICE_LUT_SIZE, GI_BAKE_PARAMS, SECTOR_GI_PROFILES };

/** @type {Record<string, any>} */
const _specBase = {
  minClear: 0.35,
  targetClear: 0.55,
  blockedDist: 0.15,
  backfaceThreshold: 0.25,
  nearClearanceMax: 1,
};
Object.assign(_specBase, {
  pinchHalfWMin: 14,
  pinchHalfWMax: 25,
  pinchMinClearBias: 0.08,
  omegaMarginX: 0.5,
  omegaMarginYMin: 0.4,
});
Object.assign(_specBase, {
  omegaMarginYMax: 0.3,
  y2MinGap: 1.5,
  portalHoldMarginZ: 2.5,
  defaultDeckY: 14.5,
  defaultSpanX: 15,
});
Object.assign(_specBase, {
  defaultOuterMult: 1.38,
  defaultAxisFollow: 1,
  defaultY0: 2.8,
  defaultY1Frac: 0.5,
  defaultUnderDeckMargin: 2.4,
});
Object.assign(_specBase, { zBaseW: 0.32, zEdgeSig: 3.2, zEdgeAmp: 6.5, zMidAmp: 2.8, zMaxW: 9 });
Object.assign(_specBase, {
  pinchDhOffsets: Object.freeze([0, -1.5, -3, -4.5, 1.5]),
  pinchDcxOffsets: Object.freeze([0, -1.5, 1.5, -3, 3]),
});
/**
 * Probe placement, clearance, backface-audit, pinching, and adaptive Z-slicing specification constants.
 * @type {{
 *   minClear: number, targetClear: number, blockedDist: number, backfaceThreshold: number,
 *   nearClearanceMax: number, pinchHalfWMin: number, pinchHalfWMax: number, pinchMinClearBias: number,
 *   omegaMarginX: number, omegaMarginYMin: number, omegaMarginYMax: number, y2MinGap: number,
 *   portalHoldMarginZ: number, defaultDeckY: number, defaultSpanX: number, defaultOuterMult: number,
 *   defaultAxisFollow: number, defaultY0: number, defaultY1Frac: number, defaultUnderDeckMargin: number,
 *   zBaseW: number, zEdgeSig: number, zEdgeAmp: number, zMidAmp: number, zMaxW: number,
 *   pinchDhOffsets: readonly number[], pinchDcxOffsets: readonly number[]
 * }}
 */
export const GI_PLACEMENT_SPEC = Object.freeze(
  /** @type {{
   *   minClear: number, targetClear: number, blockedDist: number, backfaceThreshold: number,
   *   nearClearanceMax: number, pinchHalfWMin: number, pinchHalfWMax: number, pinchMinClearBias: number,
   *   omegaMarginX: number, omegaMarginYMin: number, omegaMarginYMax: number, y2MinGap: number,
   *   portalHoldMarginZ: number, defaultDeckY: number, defaultSpanX: number, defaultOuterMult: number,
   *   defaultAxisFollow: number, defaultY0: number, defaultY1Frac: number, defaultUnderDeckMargin: number,
   *   zBaseW: number, zEdgeSig: number, zEdgeAmp: number, zMidAmp: number, zMaxW: number,
   *   pinchDhOffsets: readonly number[], pinchDcxOffsets: readonly number[]
   * }} */ (_specBase)
);
const S = GI_PLACEMENT_SPEC;
const X_UNIT_COLS = [-1, -0.5, 0, 0.5, 1];
const ESCAPE_OFFSETS = [
  0, 1, 0, 0, -1, 0, 1, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, -1, 0.707, 0.707, 0, -0.707, 0.707, 0, 0, 0.707, 0.707, 0,
  0.707, -0.707, 0.707, -0.707, 0, -0.707, -0.707, 0,
];

/**
 * Generates `count` quasi-uniform unit vectors over the unit sphere using the golden-angle Fibonacci spiral.
 * @param {number} count - Number of directions to generate.
 * @returns {Array<[number, number, number]>} Array of `[dx, dy, dz]` unit vectors.
 */
export function buildFibonacciSphereDirs(count) {
  const golden = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: count }, (_, i) => {
    const y = 1 - ((i + 0.5) / count) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    return [Math.cos(i * golden) * r, y, Math.sin(i * golden) * r];
  });
}
const [AUDIT_DIRS_24, BAKE_DIRS_32, BAKE_DIRS_64] = [24, 32, 64].map(buildFibonacciSphereDirs);

/**
 * Computes signed shortest periodic distance `a - b` (`m`) across the `CORRIDOR_SPAN` loop.
 * @param {number} a - Target Z (`m`).
 * @param {number} b - Reference Z (`m`).
 * @returns {number} Signed shortest delta in `[-CORRIDOR_SPAN/2, CORRIDOR_SPAN/2]`.
 */
export function periodicDeltaZ(a, b) {
  let d = a - b;
  if (d > CORRIDOR_SPAN * 0.5) d -= CORRIDOR_SPAN;
  else if (d < -CORRIDOR_SPAN * 0.5) d += CORRIDOR_SPAN;
  return d;
}

/**
 * Builds `GI_GRID_NZ` (`32`) adaptive Z-slice centers concentrated near portal boundaries via Gaussian density CDF inversion.
 * @param {Array<{ z: number, halfZ: number }>} portals - Sorted sector portal descriptors.
 * @param {{ baseW?: number, edgeSig?: number, edgeAmp?: number, midAmp?: number, maxW?: number }} [zCfg={}] - Density weights.
 * @returns {{ zSlices: Float32Array, cdf: Float64Array }} Slice center Z positions (`m`) and normalized LUT CDF.
 */
export function buildAdaptiveZSlices(portals, zCfg = {}) {
  const bins = GI_SLICE_LUT_SIZE;
  const w = new Float32Array(bins).fill(zCfg.baseW ?? S.zBaseW);
  const [edgeSig, edgeAmp] = [zCfg.edgeSig ?? S.zEdgeSig, zCfg.edgeAmp ?? S.zEdgeAmp];
  const [midAmp, maxW] = [zCfg.midAmp ?? S.zMidAmp, zCfg.maxW ?? S.zMaxW];
  const addG = (cz, sig, amp) => {
    const inv = 0.5 / (sig * sig);
    for (let i = 0; i < bins; i++) {
      const dz = periodicDeltaZ(CORRIDOR_MIN_Z + ((i + 0.5) / bins) * CORRIDOR_SPAN, cz);
      if (Math.abs(dz) < sig * 3.5) w[i] += amp * Math.exp(-dz * dz * inv);
    }
  };
  for (const p of portals) {
    addG(wrapCorridorZ(p.z - p.halfZ), edgeSig, edgeAmp);
    addG(wrapCorridorZ(p.z + p.halfZ), edgeSig, edgeAmp);
    addG(p.z, Math.max(3, p.halfZ * 0.7), midAmp);
  }
  const cdf = new Float64Array(bins + 1);
  for (let i = 0; i < bins; i++) cdf[i + 1] = cdf[i] + Math.min(w[i], maxW);
  const tot = cdf[bins] || 1;
  for (let i = 0; i <= bins; i++) cdf[i] /= tot;
  const edges = new Float32Array(GI_GRID_NZ + 1);
  [edges[0], edges[GI_GRID_NZ]] = [CORRIDOR_MIN_Z, CORRIDOR_MIN_Z + CORRIDOR_SPAN];
  let cur = 0;
  for (let k = 1; k < GI_GRID_NZ; k++) {
    const tgt = k / GI_GRID_NZ;
    while (cur < bins - 1 && cdf[cur + 1] < tgt) cur++;
    const seg = Math.max(1e-9, cdf[cur + 1] - cdf[cur]);
    edges[k] = CORRIDOR_MIN_Z + ((cur + clamp((tgt - cdf[cur]) / seg, 0, 1)) / bins) * CORRIDOR_SPAN;
  }
  return { zSlices: Float32Array.from({ length: GI_GRID_NZ }, (_, iz) => 0.5 * (edges[iz] + edges[iz + 1])), cdf };
}
/**
 * Smoothstep-interpolates corridor centerline `cx`, `deckY`, and `spanX` (`m`) between adjacent portals at canonical `z`.
 * @param {Array<any>} portals - Sorted portals.
 * @param {number} z - Canonical corridor Z (`m`).
 * @returns {{ cx: number, deckY: number, spanX: number }} Interpolated corridor axis dimensions (`m`).
 */
export function evalPortalAxis(portals, z) {
  const n = portals.length;
  if (!n) return { cx: 0, deckY: S.defaultDeckY, spanX: S.defaultSpanX };
  let idx = n - 1;
  for (let i = 0; i < n; i++) if (portals[i].z <= z) idx = i;
  const [a, b] = [portals[idx], portals[(idx + 1) % n]];
  const aEnd = a.z + a.halfZ + S.portalHoldMarginZ;
  let [bStart, zw] = [b.z - b.halfZ - S.portalHoldMarginZ, z];
  if (idx === n - 1) {
    bStart += CORRIDOR_SPAN;
    if (zw < a.z) zw += CORRIDOR_SPAN;
  }
  if (zw <= aEnd) return { cx: a.x, deckY: a.deckY, spanX: a.spanX };
  if (zw >= bStart) return { cx: b.x, deckY: b.deckY, spanX: b.spanX };
  const u = clamp((zw - aEnd) / Math.max(1, bStart - aEnd), 0, 1);
  const sm = u * u * (3 - 2 * u);
  return {
    cx: a.x + (b.x - a.x) * sm,
    deckY: a.deckY + (b.deckY - a.deckY) * sm,
    spanX: a.spanX + (b.spanX - a.spanX) * sm,
  };
}
/**
 * Computes the fraction of rays from `(x, y, z)` that hit triangle backfaces (detects probes trapped inside meshes).
 * @param {any} bvh - Sector triangle BVH.
 * @param {number} x - World X (`m`).
 * @param {number} y - World Y (`m`).
 * @param {number} z - Canonical Z (`m`).
 * @param {Array<[number, number, number]>} [dirs=AUDIT_DIRS_24] - Unit probe directions.
 * @returns {number} Backface hit ratio in `[0, 1]`.
 */
export function probeBackfaceRatio(bvh, x, y, z, dirs = AUDIT_DIRS_24) {
  let backHits = 0;
  for (const d of dirs) if (raycastBvh(bvh, x, y, z, d[0], d[1], d[2], 32, true)?.backface) backHits++;
  return backHits / dirs.length;
}
function probeTriClearance(bvh, x, y, z, minClear = 0.35) {
  const near = nearestTriangleBvh(bvh, x, y, z, 6, true);
  const dist = near ? near.dist : 6;
  const bf = dist < 3.5 ? probeBackfaceRatio(bvh, x, y, z, AUDIT_DIRS_24) : 0;
  return { dist, bf, bad: dist < minClear || bf > 0.25, near };
}

/**
 * Constructs a single curvilinear Z-slice grid (`cx`, `halfW`, `deckY`, `yLvls`) anchored to nearby portals.
 * @param {Array<Record<string, any>>} portals - Sorted sector portals.
 * @param {number} z - Slice Z coordinate (`m`).
 * @param {Record<string, any>} p - Sector GI profile.
 * @param {{ clampInsideOmega?: boolean, ny?: number }} [options={}] - Grid bounds options.
 * @returns {{ cx: number, halfW: number, deckY: number, yLvls: number[] }} Slice grid parameters.
 */
export function buildCurvilinearSliceGrid(portals, z, p, options = {}) {
  const ax = evalPortalAxis(portals, z);
  const rawHw = (p.outerMult ?? S.defaultOuterMult) * ax.spanX;
  const halfW = p.capHalfW ? Math.min(rawHw, p.capHalfW) : rawHw;
  const maxCx =
    options.clampInsideOmega !== false ? Math.max(0, CORRIDOR_BOUNDS.boundX - halfW) : CORRIDOR_BOUNDS.boundX;
  const cx = clamp(ax.cx * (p.axisFollow ?? S.defaultAxisFollow), -maxCx, maxCx);
  const [y0, y1] = [p.y0 ?? S.defaultY0, ax.deckY * (p.y1Frac ?? S.defaultY1Frac)];
  const y2 = Math.max(y1 + S.y2MinGap, ax.deckY - (p.underDeckMargin ?? S.defaultUnderDeckMargin));
  const yLvls = (options.ny ?? GI_GRID_NY) === 4 ? [y0, y1, y2, p.yTop ?? CORRIDOR_BOUNDS.maxY] : [y0, y1, y2];
  return { cx, halfW, deckY: ax.deckY, yLvls };
}

/**
 * Searches `pinchDhOffsets` × `pinchDcxOffsets` to shrink/shift a slice grid away from solid obstacle intersections.
 * @param {{ cx: number, halfW: number, deckY: number, yLvls: number[] }} slice - Initial slice grid.
 * @param {(cx: number, hw: number) => { bad: number, minD: number }} scoreGrid - Clearance evaluator callback.
 * @param {{ minClearBias?: number }} [options={}] - Tie-break clearance margin (`m`).
 * @returns {{ cx: number, halfW: number, deckY: number, yLvls: number[] }} Pinched slice grid.
 */
export function pinchSliceGrid(slice, scoreGrid, options = {}) {
  const bias = options.minClearBias ?? S.pinchMinClearBias;
  let [bestCx, bestHw, bestSc] = [slice.cx, slice.halfW, scoreGrid(slice.cx, slice.halfW)];
  if (!bestSc.bad) return slice;
  for (const dh of S.pinchDhOffsets) {
    const hw = clamp(slice.halfW + dh, S.pinchHalfWMin, S.pinchHalfWMax);
    const maxCx = Math.max(0, CORRIDOR_BOUNDS.boundX - hw);
    for (const dcx of S.pinchDcxOffsets) {
      const cx = clamp(slice.cx + dcx, -maxCx, maxCx);
      const sc = scoreGrid(cx, hw);
      if (sc.bad < bestSc.bad || (sc.bad === bestSc.bad && sc.minD > bestSc.minD + bias))
        [bestSc, bestCx, bestHw] = [sc, cx, hw];
    }
  }
  return { cx: bestCx, halfW: bestHw, deckY: slice.deckY, yLvls: slice.yLvls };
}
function pinchSliceAgainstBvh(slice, z, bvh, minClear) {
  return pinchSliceGrid(slice, (cx, hw) => {
    let [bad, minD] = [0, Infinity];
    for (let ix = 0; ix < GI_GRID_NX; ix++) {
      for (let iy = 0; iy < GI_GRID_NY; iy++) {
        const res = probeTriClearance(bvh, cx + X_UNIT_COLS[ix] * hw, slice.yLvls[iy], z, minClear);
        if (res.bad) bad++;
        if (res.dist < minD) minD = res.dist;
      }
    }
    return { bad, minD };
  });
}
const isBetterReloc = (st, best, mv) =>
  (!st.bad && best.bad) ||
  (st.bf < best.bf - 0.05 && st.dist >= best.dist - 0.1) ||
  (!st.bad && !best.bad && mv < best.moveDist - 0.05) ||
  (st.bad && best.bad && (st.bf < best.bf - 0.05 || (st.bf <= best.bf && st.dist > best.dist)));
function relocateProbeAwayFromTriangles(gx, gy, gz, bvh, minClear = 0.35, targetClear = 0.55) {
  const init = probeTriClearance(bvh, gx, gy, gz, minClear);
  if (!init.bad) return { x: gx, y: gy, z: gz, relocated: false };
  /** @type {{ x: number, y: number, z: number, dist: number, bf: number, bad: boolean, moveDist: number }} */
  let best = { x: gx, y: gy, z: gz, dist: init.dist, bf: init.bf, bad: init.bad, moveDist: 0 };
  const tryPos = (cx, cy, cz) => {
    const x = clamp(cx, -(CORRIDOR_BOUNDS.boundX - 0.2), CORRIDOR_BOUNDS.boundX - 0.2);
    const [y, z] = [clamp(cy, CORRIDOR_BOUNDS.minY, CORRIDOR_BOUNDS.maxY), wrapCorridorZ(cz)];
    const mv = Math.hypot(x - gx, y - gy, periodicDeltaZ(z, gz));
    const st = probeTriClearance(bvh, x, y, z, minClear);
    if (isBetterReloc(st, best, mv)) best = { x, y, z, dist: st.dist, bf: st.bf, bad: st.bad, moveDist: mv };
  };
  if (init.near) {
    const [n, p] = [init.near, targetClear + 0.25];
    tryPos(n.cx + n.nx * p, n.cy + n.ny * p, n.cz + n.nz * p);
    tryPos(gx + n.nx * 1.4, gy + n.ny * 1.4, gz + n.nz * 1.4);
  }
  for (const r of [0.85, 1.65, 2.5, 3.6, 4.8]) {
    for (let i = 0; i < ESCAPE_OFFSETS.length; i += 3) {
      tryPos(gx + ESCAPE_OFFSETS[i] * r, gy + ESCAPE_OFFSETS[i + 1] * r, gz + ESCAPE_OFFSETS[i + 2] * r);
    }
    if (!best.bad && best.dist >= targetClear) break;
  }
  return { x: best.x, y: best.y, z: best.z, relocated: best.moveDist > 1e-3 };
}
function locateYBracket(g0, g1, tz, y, ny) {
  const yAt = (j) => g0.yLvls[j] + (g1.yLvls[j] - g0.yLvls[j]) * tz;
  if (y <= yAt(0)) return [0, 0, 0];
  if (y >= yAt(ny - 1)) return [ny - 1, ny - 1, 0];
  for (let j = 0; j < ny - 1; j++) {
    const [ya, yb] = [yAt(j), yAt(j + 1)];
    if (y <= yb) return [j, j + 1, (y - ya) / Math.max(1e-4, yb - ya)];
  }
  return [ny - 1, ny - 1, 0];
}
function locatePeriodicZSlice(zSlices, z) {
  const nz = zSlices.length;
  let iz0 = nz - 1;
  for (let i = 0; i < nz; i++) if (zSlices[i] <= z) iz0 = i;
  const iz1 = (iz0 + 1) % nz;
  let [z0, z1, zw] = [zSlices[iz0], zSlices[iz1], z];
  if (iz1 === 0) {
    z1 += CORRIDOR_SPAN;
    if (zw < z0) zw += CORRIDOR_SPAN;
  }
  return [iz0, iz1, clamp((zw - z0) / Math.max(1e-4, z1 - z0), 0, 1)];
}
/**
 * Builds a CPU trilinear interpolation locator returning the 8 surrounding `(probeIndex, weight)` pairs for `(x, y, z)`.
 * @param {Float32Array} zSlices - Adaptive Z-slice centers (`m`).
 * @param {Array<{ cx: number, halfW: number, deckY: number, yLvls: number[] }>} sliceGrids - Per-slice curvilinear grids.
 * @param {number} [nx=GI_GRID_NX] - X column count.
 * @param {number} [ny=GI_GRID_NY] - Y stratum count.
 * @returns {(x: number, y: number, zRaw: number) => number[][]} Trilinear probe-weight locator.
 */
export function buildTrilinearSliceLocator(zSlices, sliceGrids, nx = GI_GRID_NX, ny = GI_GRID_NY) {
  return (x, y, zRaw) => {
    const [iz0, iz1, tz] = locatePeriodicZSlice(zSlices, wrapCorridorZ(zRaw));
    const [g0, g1] = [sliceGrids[iz0], sliceGrids[iz1]];
    const [cx, hw] = [g0.cx + (g1.cx - g0.cx) * tz, g0.halfW + (g1.halfW - g0.halfW) * tz];
    const fx = clamp((x - (cx - hw)) / (2 * hw), 0, 1) * (nx - 1);
    const ix0 = Math.min(nx - 1, Math.floor(fx));
    const [ix1, tx] = [Math.min(nx - 1, ix0 + 1), fx - ix0];
    const [iy0, iy1, ty] = locateYBracket(g0, g1, tz, y, ny);
    const out = [];
    for (const [iy, wy] of [
      [iy0, 1 - ty],
      [iy1, ty],
    ]) {
      for (const [ix, wx] of [
        [ix0, 1 - tx],
        [ix1, tx],
      ]) {
        for (const [iz, wz] of [
          [iz0, 1 - tz],
          [iz1, tz],
        ])
          out.push([(iz * nx + ix) * ny + iy, wz * wx * wy]);
      }
    }
    return out;
  };
}
/**
 * Packs `GI_SLICE_LUT_SIZE` (`256`) uniform canonical Z samples `[uZ, cx, deckY, halfW]` into a `Float32Array` (`1024` floats).
 * @param {Float32Array} zSlices - Adaptive Z-slice centers (`m`).
 * @param {Array<{ cx: number, halfW: number, deckY: number }>} sliceGrids - Per-slice curvilinear grids.
 * @returns {Float32Array} Packed Float32 slice LUT (`GI_SLICE_LUT_SIZE * 4`).
 */
export function packGiSliceLut(zSlices, sliceGrids) {
  const lut = new Float32Array(GI_SLICE_LUT_SIZE * 4);
  for (let i = 0; i < GI_SLICE_LUT_SIZE; i++) {
    const z = CORRIDOR_MIN_Z + ((i + 0.5) / GI_SLICE_LUT_SIZE) * CORRIDOR_SPAN;
    const [iz0, iz1, tz] = locatePeriodicZSlice(zSlices, z);
    const [g0, g1, o] = [sliceGrids[iz0], sliceGrids[iz1], i * 4];
    lut[o] = ((iz0 + tz + 0.5) / zSlices.length) % 1;
    lut[o + 1] = g0.cx + (g1.cx - g0.cx) * tz;
    lut[o + 2] = g0.deckY + (g1.deckY - g0.deckY) * tz;
    lut[o + 3] = g0.halfW + (g1.halfW - g0.halfW) * tz;
  }
  return lut;
}
function pushSliceProbes(iz, z, g, bvh, resolveTriangles, minClear, probes) {
  let relocated = 0;
  for (let ix = 0; ix < GI_GRID_NX; ix++) {
    const gx = g.cx + X_UNIT_COLS[ix] * g.halfW;
    for (let iy = 0; iy < GI_GRID_NY; iy++) {
      const gy = g.yLvls[iy];
      const p = resolveTriangles
        ? relocateProbeAwayFromTriangles(gx, gy, z, bvh, minClear)
        : { x: gx, y: gy, z, relocated: false };
      if (p.relocated) relocated++;
      probes.push({ iz, ix, iy, x: p.x, y: p.y, z: p.z, gx, gy, gz: z, relocated: p.relocated });
    }
  }
  return relocated;
}
/**
 * Constructs the full `5 × 4 × 32` (`640`) curvilinear probe lattice for a sector BVH scene,
 * pinching slice widths and relocating probes trapped inside solid geometry when `resolveTriangles` is true.
 * @param {Record<string, any>} bvhScene - Output of `extractSectorTriangleScene`.
 * @param {{ profile?: Record<string, any>, resolveTriangles?: boolean, minClear?: number }} [options={}] - Lattice options.
 * @returns {Record<string, any>} Built probe lattice with `probes`, `sliceGrids`, `sliceLutData`, and `locate`.
 */
export function buildCurvilinearProbeLattice(bvhScene, options = {}) {
  const portals = bvhScene.portals || [];
  const profile = options.profile || SECTOR_GI_PROFILES[portals[0]?.kind] || getGiProfileForLevel(bvhScene.level);
  const [resolveTriangles, minClear] = [options.resolveTriangles !== false, options.minClear ?? S.minClear];
  const { zSlices } = buildAdaptiveZSlices(portals, profile.zCfg);
  const [sliceGrids, probes] = [[], []];
  let relocatedCount = 0;
  for (let iz = 0; iz < GI_GRID_NZ; iz++) {
    const z = zSlices[iz];
    const base = buildCurvilinearSliceGrid(portals, z, profile);
    const g = resolveTriangles ? pinchSliceAgainstBvh(base, z, bvhScene.bvh, minClear) : base;
    sliceGrids.push(g);
    relocatedCount += pushSliceProbes(iz, z, g, bvhScene.bvh, resolveTriangles, minClear, probes);
  }
  const out = {
    nx: GI_GRID_NX,
    ny: GI_GRID_NY,
    nz: GI_GRID_NZ,
    profile,
    zSlices,
    sliceGrids,
    probes,
    relocatedCount,
  };
  return Object.assign(out, {
    sliceLutData: packGiSliceLut(zSlices, sliceGrids),
    locate: buildTrilinearSliceLocator(zSlices, sliceGrids, GI_GRID_NX, GI_GRID_NY),
  });
}
/**
 * Checks whether a probe position `(x, y)` lies outside the playable corridor envelope `Omega`.
 * @param {{ x: number, y: number }} pr - Probe position (`m`).
 * @returns {boolean} True if outside `Omega` bounds.
 */
export const isOutsideOmega = (pr) =>
  pr.x < -(CORRIDOR_BOUNDS.boundX + S.omegaMarginX) ||
  pr.x > CORRIDOR_BOUNDS.boundX + S.omegaMarginX ||
  pr.y < CORRIDOR_BOUNDS.minY - S.omegaMarginYMin ||
  pr.y > CORRIDOR_BOUNDS.maxY + S.omegaMarginYMax;
const makeOffender = (pr, dist, bf, near, tris) => {
  const o = { iz: pr.iz, ix: pr.ix, iy: pr.iy, x: +pr.x.toFixed(2), y: +pr.y.toFixed(2), z: +pr.z.toFixed(2) };
  const [hitKind, hitMat] = near
    ? [tris.kindNames[tris.kindId[near.triIdx]], tris.matNames[tris.matId[near.triIdx]]]
    : ['none', 'none'];
  return Object.assign(o, { dist: +dist.toFixed(3), backfaceRatio: +bf.toFixed(3), hitKind, hitMat });
};

/**
 * Audits every probe in `lattice` against `bvhScene.bvh` for blocked clearance, excessive backface ratio,
 * near-surface proximity, and out-of-`Omega` coordinates.
 * @param {Record<string, any>} lattice - Built probe lattice.
 * @param {Record<string, any>} bvhScene - Sector BVH scene.
 * @param {{ rays?: number }} [opts={}] - Audit sphere ray count.
 * @returns {Record<string, any>} Audit summary and `offendingProbes` list.
 */
export function auditLatticeAgainstTriangles(lattice, bvhScene, { rays = 48 } = {}) {
  const dirs = buildFibonacciSphereDirs(rays);
  const { bvh } = bvhScene;
  let [blockedCount, backfaceBadCount, nearCount, outsideOmegaCount, minClearanceM] = [0, 0, 0, 0, Infinity];
  const offendingProbes = [];
  for (const pr of lattice.probes) {
    if (isOutsideOmega(pr)) outsideOmegaCount++;
    const near = nearestTriangleBvh(bvh, pr.x, pr.y, pr.z, 8, true);
    const dist = near ? near.dist : 8;
    minClearanceM = Math.min(minClearanceM, dist);
    const bf = probeBackfaceRatio(bvh, pr.x, pr.y, pr.z, dirs);
    const [blk, bfb] = [dist <= S.blockedDist, bf > S.backfaceThreshold];
    if (blk) blockedCount++;
    if (bfb) backfaceBadCount++;
    if (blk || bfb) offendingProbes.push(makeOffender(pr, dist, bf, near, bvh.tris));
    else if (dist < S.nearClearanceMax) nearCount++;
  }
  const res = {
    total: lattice.probes.length,
    relocatedCount: lattice.relocatedCount ?? 0,
    blockedCount,
    backfaceBadCount,
  };
  return Object.assign(res, {
    nearCount,
    outsideOmegaCount,
    minClearanceM: +minClearanceM.toFixed(3),
    offendingProbes,
  });
}
function accumulateAmbientCube(dst18, w6, dx, dy, dz, r, g, b) {
  for (const [f, w] of [
    [dx >= 0 ? 0 : 1, dx * dx],
    [dy >= 0 ? 2 : 3, dy * dy],
    [dz >= 0 ? 4 : 5, dz * dz],
  ]) {
    dst18[f * 3] += r * w;
    dst18[f * 3 + 1] += g * w;
    dst18[f * 3 + 2] += b * w;
    if (w6) w6[f] += w;
  }
}
function sampleBounceVolume(prevCubes, locate, x, y, z, nx, ny, nz) {
  const [wx, wy, wz] = [nx * nx, ny * ny, nz * nz];
  const [fx, fy, fz] = [(nx >= 0 ? 0 : 1) * 3, (ny >= 0 ? 2 : 3) * 3, (nz >= 0 ? 4 : 5) * 3];
  const rgb = [0, 0, 0];
  for (const [pi, alpha] of locate(x, y, z)) {
    if (alpha <= 1e-5) continue;
    const base = pi * 18;
    for (let c = 0; c < 3; c++) {
      rgb[c] +=
        alpha * (prevCubes[base + fx + c] * wx + prevCubes[base + fy + c] * wy + prevCubes[base + fz + c] * wz);
    }
  }
  return rgb;
}
function shadeBvhSurfaceHit(bvhScene, x, y, z, dx, dy, dz, hit, prevCubes, locate) {
  if (hit.backface) return [0.02, 0.02, 0.02];
  const { bvh, biome } = bvhScene;
  const { tris } = bvh;
  const [ti, to] = [hit.triIdx, hit.triIdx * 3];
  const [hx, hy, hz] = [
    x + dx * hit.t + hit.nx * 0.12,
    y + dy * hit.t + hit.ny * 0.12,
    z + dz * hit.t + hit.nz * 0.12,
  ];
  const sd = biome.sunDir;
  const ndl = Math.max(0, hit.nx * sd[0] + hit.ny * sd[1] + hit.nz * sd[2]);
  const vis = ndl > 0.02 && !anyHitBvh(bvh, hx, hy, hz, sd[0], sd[1], sd[2], 64, true);
  const sunVis = vis ? ndl * biome.sunIntensity * (1 / Math.PI) : 0;
  const hemiT = 0.5 + 0.5 * hit.ny;
  const b2 =
    prevCubes && locate ? sampleBounceVolume(prevCubes, locate, hx, hy, hz, hit.nx, hit.ny, hit.nz) : null;
  const [dm, bs] = [1 - 0.5 * tris.metalness[ti], GI_BAKE_PARAMS.surfaceBounceScale];
  return [0, 1, 2].map((c) => {
    let fill = biome.hemiGround[c] + (biome.hemiSky[c] - biome.hemiGround[c]) * hemiT;
    if (b2) fill = fill * GI_BAKE_PARAMS.bounceHemiMix + b2[c] * GI_BAKE_PARAMS.bounceGiMix;
    return tris.emissive[to + c] + tris.albedo[to + c] * dm * (biome.sunColor[c] * sunVis + fill * bs);
  });
}
function addEmissiveNee(cube18, x, y, z, bvhScene) {
  const { bvh, emissiveEmitters } = bvhScene;
  const maxDistSq = GI_BAKE_PARAMS.emissiveMaxDist ** 2;
  const { emissiveNeeMaxSolidAngle: maxSa, emissiveNeeGain: gain } = GI_BAKE_PARAMS;
  let maxContrib = 0;
  for (const em of emissiveEmitters) {
    const [ex, ey, ez] = [em.x - x, em.y - y, em.z - z];
    const distSq = ex * ex + ey * ey + ez * ez;
    if (distSq > maxDistSq || distSq < 0.04) continue;
    const dist = Math.sqrt(distSq);
    const [dx, dy, dz] = [ex / dist, ey / dist, ez / dist];
    if (anyHitBvh(bvh, x, y, z, dx, dy, dz, Math.max(0.1, dist - em.radius - 0.15), true)) continue;
    const sa = Math.min(maxSa, em.area / (4 * Math.PI * (distSq + em.radius * em.radius))) * gain;
    const [cr, cg, cb] = [em.r * sa, em.g * sa, em.b * sa];
    maxContrib = Math.max(maxContrib, cr, cg, cb);
    accumulateAmbientCube(cube18, null, dx, dy, dz, cr, cg, cb);
  }
  return maxContrib;
}
const resolveTraceDirs = (o) =>
  o.dirs ||
  (o.rays === 32
    ? BAKE_DIRS_32
    : o.rays === 24
      ? AUDIT_DIRS_24
      : o.rays && o.rays !== 64
        ? buildFibonacciSphereDirs(o.rays)
        : BAKE_DIRS_64);
/** @returns {[number[], number]} */
function evalSingleRay(x, y, z, dx, dy, dz, bvhScene, options) {
  const { bvh, biome } = bvhScene;
  const hit = raycastBvh(bvh, x, y, z, dx, dy, dz, 75, GI_BAKE_PARAMS.primarySolidOnly);
  if (dy < -0.02 && -y / dy > 0.05 && -y / dy < (hit ? hit.t : 75)) {
    const tg = -y / dy;
    const [gx, gz, sd] = [x + dx * tg, z + dz * tg, biome.sunDir];
    return [evalFloorRadiance(gx, gz, biome, anyHitBvh(bvh, gx, 0.2, gz, sd[0], sd[1], sd[2], 64, true)), 0];
  }
  if (hit)
    return [
      shadeBvhSurfaceHit(bvhScene, x, y, z, dx, dy, dz, hit, options.prevCubes || null, options.locate || null),
      hit.backface ? 1 : 0,
    ];
  return [evalSkyRadiance(dx, dy, dz, biome), 0];
}
/**
 * Integrates a 6-face Ambient Cube at `(x, y, z)` via BVH raycasting against sky, floor, solid geometry,
 * optional multi-bounce `prevCubes`, and HDR emissive next-event estimation (NEE).
 * @param {number} x - Probe X (`m`).
 * @param {number} y - Probe Y (`m`).
 * @param {number} z - Probe canonical Z (`m`).
 * @param {Record<string, any>} bvhScene - Sector BVH scene.
 * @param {{
 *   rays?: number,
 *   dirs?: Array<[number, number, number]>,
 *   prevCubes?: Float32Array | null,
 *   locate?: ((x: number, y: number, z: number) => Array<[number, number]>) | null,
 *   includeEmissive?: boolean,
 * }} [options={}] - Raytracing & bounce options.
 * @returns {{ cube: Float32Array, backfaceRatio: number, emissiveContrib: number }} 18-float ambient cube and diagnostics.
 */
export function traceAmbientCubeBvh(x, y, z, bvhScene, options = {}) {
  const dirs = resolveTraceDirs(options);
  const [sum, wArr] = [new Float64Array(18), new Float64Array(6)];
  let backHits = 0;
  for (const [dx, dy, dz] of dirs) {
    const [rgb, bf] = evalSingleRay(x, y, z, dx, dy, dz, bvhScene, options);
    backHits += bf;
    accumulateAmbientCube(sum, wArr, dx, dy, dz, rgb[0], rgb[1], rgb[2]);
  }
  const cube = new Float32Array(18);
  for (let f = 0; f < 6; f++) {
    const inv = wArr[f] > 0 ? 1 / wArr[f] : 0;
    for (let c = 0; c < 3; c++) cube[f * 3 + c] = sum[f * 3 + c] * inv;
  }
  const emissiveContrib = options.includeEmissive !== false ? addEmissiveNee(cube, x, y, z, bvhScene) : 0;
  return { cube, backfaceRatio: backHits / dirs.length, emissiveContrib };
}
/**
 * Bakes multi-bounce `RGBA16F`-ready ambient cubes across the entire curvilinear `lattice` using `bounces` iterative passes.
 * @param {Record<string, any>} lattice - Built probe lattice (`probes`, `sliceLutData`, `locate`).
 * @param {Record<string, any>} bvhScene - Sector BVH scene.
 * @param {{ rays?: number, bounces?: number }} [opts={}] - Rays per probe and bounce count.
 * @returns {{ cubes: Float32Array, cubeRgba: Float32Array, sliceLutData: Float32Array, stats: Record<string, any> }} Baked GI volume data and stats.
 */
export function bakeGiProbeVolume(lattice, bvhScene, { rays = 64, bounces = 2 } = {}) {
  const t0 = performance.now();
  const dirs = rays === 64 ? BAKE_DIRS_64 : buildFibonacciSphereDirs(rays);
  const [count, totalPasses] = [lattice.probes.length, Math.max(1, bounces)];
  let [cubes, maxEm, maxBf, bfBad] = [null, 0, 0, 0];
  for (let pass = 0; pass < totalPasses; pass++) {
    const next = new Float32Array(count * 18);
    maxEm = maxBf = bfBad = 0;
    for (let i = 0; i < count; i++) {
      const pr = lattice.probes[i];
      const res = traceAmbientCubeBvh(pr.x, pr.y, pr.z, bvhScene, {
        dirs,
        prevCubes: cubes,
        locate: lattice.locate,
      });
      next.set(res.cube, i * 18);
      maxEm = Math.max(maxEm, res.emissiveContrib);
      maxBf = Math.max(maxBf, res.backfaceRatio);
      if (res.backfaceRatio > 0.25) bfBad++;
    }
    cubes = next;
  }
  const cubeRgba = new Float32Array(count * 24);
  for (let i = 0; i < count; i++) {
    for (let f = 0; f < 6; f++) {
      cubeRgba.set(cubes.subarray(i * 18 + f * 3, i * 18 + f * 3 + 3), i * 24 + f * 4);
      cubeRgba[i * 24 + f * 4 + 3] = 1;
    }
  }
  const stats = {
    probeCount: count,
    raysPerProbe: rays,
    bounces: totalPasses,
    relocatedCount: lattice.relocatedCount ?? 0,
  };
  Object.assign(stats, {
    backfaceBadCount: bfBad,
    maxBackfaceRatio: +maxBf.toFixed(3),
    maxEmissiveContrib: +maxEm.toFixed(3),
  });
  Object.assign(stats, {
    vramKib: +((count * 6 * 8 + GI_SLICE_LUT_SIZE * 8) / 1024).toFixed(1),
    bakeMs: +(performance.now() - t0).toFixed(1),
  });
  return { cubes, cubeRgba, sliceLutData: lattice.sliceLutData, stats };
}
