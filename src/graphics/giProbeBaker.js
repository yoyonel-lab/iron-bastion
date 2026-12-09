import { clamp } from '../core/math.js';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { raycastBvh, anyHitBvh, nearestTriangleBvh } from '../core/triangleBvh.js';
import { CORRIDOR_MIN_Z, CORRIDOR_SPAN } from '../entities/scenery.js';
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

export { GI_GRID_NX, GI_GRID_NY, GI_GRID_NZ, GI_SLICE_LUT_SIZE, GI_BAKE_PARAMS, SECTOR_GI_PROFILES };

/** Canonical SSOT placement, pinch, clearance, and Ω-boundary parameters shared with bench scripts. */
export const GI_PLACEMENT_SPEC = Object.freeze({
  minClear: 0.35,
  targetClear: 0.55,
  blockedDist: 0.15,
  backfaceThreshold: 0.25,
  nearClearanceMax: 1.0,
  pinchHalfWMin: 14.0,
  pinchHalfWMax: 25.0,
  pinchMinClearBias: 0.08,
  pinchDhOffsets: Object.freeze([0, -1.5, -3.0, -4.5, 1.5]),
  pinchDcxOffsets: Object.freeze([0, -1.5, 1.5, -3.0, 3.0]),
  omegaMarginX: 0.5,
  omegaMarginYMin: 0.4,
  omegaMarginYMax: 0.3,
  y2MinGap: 1.5,
  portalHoldMarginZ: 2.5,
  defaultDeckY: 14.5,
  defaultSpanX: 15.0,
  defaultOuterMult: 1.38,
  defaultAxisFollow: 1.0,
  defaultY0: 2.8,
  defaultY1Frac: 0.5,
  defaultUnderDeckMargin: 2.4,
  zBaseW: 0.32,
  zEdgeSig: 3.2,
  zEdgeAmp: 6.5,
  zMidAmp: 2.8,
  zMaxW: 9.0,
});

const X_UNIT_COLS = [-1.0, -0.5, 0.0, 0.5, 1.0];

export function buildFibonacciSphereDirs(count) {
  const dirs = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - ((i + 0.5) / count) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = i * golden;
    dirs.push([Math.cos(phi) * r, y, Math.sin(phi) * r]);
  }
  return dirs;
}

const AUDIT_DIRS_24 = buildFibonacciSphereDirs(24);
const BAKE_DIRS_32 = buildFibonacciSphereDirs(32);
const BAKE_DIRS_64 = buildFibonacciSphereDirs(64);

export function periodicDeltaZ(a, b) {
  let d = a - b;
  if (d > CORRIDOR_SPAN * 0.5) d -= CORRIDOR_SPAN;
  else if (d < -CORRIDOR_SPAN * 0.5) d += CORRIDOR_SPAN;
  return d;
}

/**
 * Builds adaptive longitudinal Z slices (`z ∈ [-310, +45)`) by inverting the normalized CDF of
 * portal-edge Gaussian weights over 256 periodic bins.
 */
export function buildAdaptiveZSlices(portals, zCfg = {}) {
  const bins = GI_SLICE_LUT_SIZE;
  const w = new Float32Array(bins);
  w.fill(zCfg.baseW ?? GI_PLACEMENT_SPEC.zBaseW);
  const edgeSig = zCfg.edgeSig ?? GI_PLACEMENT_SPEC.zEdgeSig;
  const edgeAmp = zCfg.edgeAmp ?? GI_PLACEMENT_SPEC.zEdgeAmp;
  const midAmp = zCfg.midAmp ?? GI_PLACEMENT_SPEC.zMidAmp;
  const maxW = zCfg.maxW ?? GI_PLACEMENT_SPEC.zMaxW;

  const addG = (centerZ, sig, amp) => {
    const inv = 0.5 / (sig * sig);
    for (let i = 0; i < bins; i++) {
      const z = CORRIDOR_MIN_Z + ((i + 0.5) / bins) * CORRIDOR_SPAN;
      const dz = periodicDeltaZ(z, centerZ);
      if (Math.abs(dz) < sig * 3.5) w[i] += amp * Math.exp(-dz * dz * inv);
    }
  };
  for (const p of portals) {
    addG(wrapCorridorZ(p.z - p.halfZ), edgeSig, edgeAmp);
    addG(wrapCorridorZ(p.z + p.halfZ), edgeSig, edgeAmp);
    addG(p.z, Math.max(3.0, p.halfZ * 0.7), midAmp);
  }
  for (let i = 0; i < bins; i++) if (w[i] > maxW) w[i] = maxW;

  const cdf = new Float64Array(bins + 1);
  for (let i = 0; i < bins; i++) cdf[i + 1] = cdf[i] + w[i];
  const tot = cdf[bins] || 1;
  for (let i = 0; i <= bins; i++) cdf[i] /= tot;

  const edges = new Float32Array(GI_GRID_NZ + 1);
  edges[0] = CORRIDOR_MIN_Z;
  edges[GI_GRID_NZ] = CORRIDOR_MIN_Z + CORRIDOR_SPAN;
  let cur = 0;
  for (let k = 1; k < GI_GRID_NZ; k++) {
    const tgt = k / GI_GRID_NZ;
    while (cur < bins - 1 && cdf[cur + 1] < tgt) cur++;
    const seg = Math.max(1e-9, cdf[cur + 1] - cdf[cur]);
    edges[k] = CORRIDOR_MIN_Z + ((cur + clamp((tgt - cdf[cur]) / seg, 0, 1)) / bins) * CORRIDOR_SPAN;
  }

  const zSlices = new Float32Array(GI_GRID_NZ);
  for (let iz = 0; iz < GI_GRID_NZ; iz++) zSlices[iz] = 0.5 * (edges[iz] + edges[iz + 1]);
  return { zSlices, cdf };
}

/** Smoothstep portal centerline axis `(cx, deckY, spanX)` at canonical `z ∈ [-310, +45)`. */
export function evalPortalAxis(portals, z) {
  if (!portals.length) {
    return { cx: 0, deckY: GI_PLACEMENT_SPEC.defaultDeckY, spanX: GI_PLACEMENT_SPEC.defaultSpanX };
  }
  const n = portals.length;
  let idx = n - 1;
  for (let i = 0; i < n; i++) if (portals[i].z <= z) idx = i;
  const a = portals[idx];
  const b = portals[(idx + 1) % n];
  const aEnd = a.z + a.halfZ + GI_PLACEMENT_SPEC.portalHoldMarginZ;
  let bStart = b.z - b.halfZ - GI_PLACEMENT_SPEC.portalHoldMarginZ;
  let zWork = z;
  if (idx === n - 1) {
    bStart += CORRIDOR_SPAN;
    if (zWork < a.z) zWork += CORRIDOR_SPAN;
  }
  if (zWork <= aEnd) return { cx: a.x, deckY: a.deckY, spanX: a.spanX };
  if (zWork >= bStart) return { cx: b.x, deckY: b.deckY, spanX: b.spanX };
  const u = clamp((zWork - aEnd) / Math.max(1, bStart - aEnd), 0, 1);
  const sm = u * u * (3 - 2 * u);
  return {
    cx: a.x + (b.x - a.x) * sm,
    deckY: a.deckY + (b.deckY - a.deckY) * sm,
    spanX: a.spanX + (b.spanX - a.spanX) * sm,
  };
}

/** Measures geometric backface ray ratio at `(x, y, z)` against solid triangles in `bvh`. */
export function probeBackfaceRatio(bvh, x, y, z, dirs = AUDIT_DIRS_24) {
  let backHits = 0;
  for (let i = 0; i < dirs.length; i++) {
    const d = dirs[i];
    const hit = raycastBvh(bvh, x, y, z, d[0], d[1], d[2], 32.0, true);
    if (hit && hit.backface) backHits++;
  }
  return backHits / dirs.length;
}

function probeTriClearance(bvh, x, y, z, minClear = 0.35) {
  const near = nearestTriangleBvh(bvh, x, y, z, 6.0, true);
  const dist = near ? near.dist : 6.0;
  const bf = dist < 3.5 ? probeBackfaceRatio(bvh, x, y, z, AUDIT_DIRS_24) : 0;
  return { dist, bf, bad: dist < minClear || bf > 0.25, near };
}

/**
 * Computes one curvilinear slice `(cx, halfW, deckY, yLvls)` at canonical `z ∈ [-310, +45)`
 * from portal centerline descriptors and a placement profile (`SECTOR_GI_PROFILES` or trial config).
 */
export function buildCurvilinearSliceGrid(portals, z, profile, options = {}) {
  const ax = evalPortalAxis(portals, z);
  const rawHalfW = (profile.outerMult ?? GI_PLACEMENT_SPEC.defaultOuterMult) * ax.spanX;
  const halfW = profile.capHalfW ? Math.min(rawHalfW, profile.capHalfW) : rawHalfW;
  const clampInsideOmega = options.clampInsideOmega !== false;
  const maxCx = clampInsideOmega ? Math.max(0, CORRIDOR_BOUNDS.boundX - halfW) : CORRIDOR_BOUNDS.boundX;
  const cx = clamp(ax.cx * (profile.axisFollow ?? GI_PLACEMENT_SPEC.defaultAxisFollow), -maxCx, maxCx);
  const y0 = profile.y0 ?? GI_PLACEMENT_SPEC.defaultY0;
  const y1 = ax.deckY * (profile.y1Frac ?? GI_PLACEMENT_SPEC.defaultY1Frac);
  const y2 = Math.max(
    y1 + GI_PLACEMENT_SPEC.y2MinGap,
    ax.deckY - (profile.underDeckMargin ?? GI_PLACEMENT_SPEC.defaultUnderDeckMargin)
  );
  const ny = options.ny ?? GI_GRID_NY;
  const yLvls = ny === 4 ? [y0, y1, y2, profile.yTop ?? CORRIDOR_BOUNDS.maxY] : [y0, y1, y2];
  return { cx, halfW, deckY: ax.deckY, yLvls };
}

/**
 * Per-slice `(cx, halfW)` pinch search minimizing blocked/backface probes (`bad`) and maximizing
 * minimum clearance (`minD`) over `GI_PLACEMENT_SPEC` offsets. Shared between BVH prod baker and benches.
 */
export function pinchSliceGrid(slice, scoreGrid, options = {}) {
  const minClearBias = options.minClearBias ?? GI_PLACEMENT_SPEC.pinchMinClearBias;
  let bestCx = slice.cx;
  let bestHw = slice.halfW;
  let bestSc = scoreGrid(bestCx, bestHw);
  if (bestSc.bad === 0) return slice;

  for (const dh of GI_PLACEMENT_SPEC.pinchDhOffsets) {
    const hw = clamp(slice.halfW + dh, GI_PLACEMENT_SPEC.pinchHalfWMin, GI_PLACEMENT_SPEC.pinchHalfWMax);
    const maxCx = Math.max(0, CORRIDOR_BOUNDS.boundX - hw);
    for (const dcx of GI_PLACEMENT_SPEC.pinchDcxOffsets) {
      const cx = clamp(slice.cx + dcx, -maxCx, maxCx);
      const sc = scoreGrid(cx, hw);
      if (sc.bad < bestSc.bad || (sc.bad === bestSc.bad && sc.minD > bestSc.minD + minClearBias)) {
        bestSc = sc;
        bestCx = cx;
        bestHw = hw;
      }
    }
  }
  return { cx: bestCx, halfW: bestHw, deckY: slice.deckY, yLvls: slice.yLvls };
}

function pinchSliceAgainstBvh(slice, z, bvh, minClear) {
  return pinchSliceGrid(slice, (cx, hw) => {
    let bad = 0;
    let minD = Infinity;
    for (let ix = 0; ix < GI_GRID_NX; ix++) {
      const px = cx + X_UNIT_COLS[ix] * hw;
      for (let iy = 0; iy < GI_GRID_NY; iy++) {
        const res = probeTriClearance(bvh, px, slice.yLvls[iy], z, minClear);
        if (res.bad) bad++;
        if (res.dist < minD) minD = res.dist;
      }
    }
    return { bad, minD };
  });
}

const ESCAPE_OFFSETS = [
  [0, 1, 0],
  [0, -1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
  [0.707, 0.707, 0],
  [-0.707, 0.707, 0],
  [0, 0.707, 0.707],
  [0, 0.707, -0.707],
  [0.707, -0.707, 0],
  [-0.707, -0.707, 0],
];

function relocateProbeAwayFromTriangles(gx, gy, gz, bvh, minClear = 0.35, targetClear = 0.55) {
  const init = probeTriClearance(bvh, gx, gy, gz, minClear);
  if (!init.bad) return { x: gx, y: gy, z: gz, relocated: false };

  let best = { x: gx, y: gy, z: gz, dist: init.dist, bf: init.bf, bad: init.bad, moveDist: 0 };
  const tryPos = (cx, cy, cz) => {
    const x = clamp(cx, -(CORRIDOR_BOUNDS.boundX - 0.2), CORRIDOR_BOUNDS.boundX - 0.2);
    const y = clamp(cy, CORRIDOR_BOUNDS.minY, CORRIDOR_BOUNDS.maxY);
    const z = wrapCorridorZ(cz);
    const moveDist = Math.hypot(x - gx, y - gy, periodicDeltaZ(z, gz));
    const st = probeTriClearance(bvh, x, y, z, minClear);
    const betterSafety = (!st.bad && best.bad) || (st.bf < best.bf - 0.05 && st.dist >= best.dist - 0.1);
    const bothSafeCloser = !st.bad && !best.bad && moveDist < best.moveDist - 0.05;
    const bothBadBetter =
      st.bad && best.bad && (st.bf < best.bf - 0.05 || (st.bf <= best.bf && st.dist > best.dist));
    if (betterSafety || bothSafeCloser || bothBadBetter) {
      best = { x, y, z, dist: st.dist, bf: st.bf, bad: st.bad, moveDist };
    }
  };

  if (init.near) {
    const n = init.near;
    const push = targetClear + 0.25;
    tryPos(n.cx + n.nx * push, n.cy + n.ny * push, n.cz + n.nz * push);
    tryPos(gx + n.nx * 1.4, gy + n.ny * 1.4, gz + n.nz * 1.4);
  }

  for (const r of [0.85, 1.65, 2.5, 3.6, 4.8]) {
    for (let i = 0; i < ESCAPE_OFFSETS.length; i++) {
      const o = ESCAPE_OFFSETS[i];
      tryPos(gx + o[0] * r, gy + o[1] * r, gz + o[2] * r);
    }
    if (!best.bad && best.dist >= targetClear) break;
  }

  return { x: best.x, y: best.y, z: best.z, relocated: best.moveDist > 1e-3 };
}

function locateYBracket(g0, g1, tz, y, ny) {
  const yLo = g0.yLvls[0] + (g1.yLvls[0] - g0.yLvls[0]) * tz;
  if (y <= yLo) return { iy0: 0, iy1: 0, ty: 0 };
  const yHi = g0.yLvls[ny - 1] + (g1.yLvls[ny - 1] - g0.yLvls[ny - 1]) * tz;
  if (y >= yHi) return { iy0: ny - 1, iy1: ny - 1, ty: 0 };
  for (let j = 0; j < ny - 1; j++) {
    const ya = g0.yLvls[j] + (g1.yLvls[j] - g0.yLvls[j]) * tz;
    const yb = g0.yLvls[j + 1] + (g1.yLvls[j + 1] - g0.yLvls[j + 1]) * tz;
    if (y <= yb) return { iy0: j, iy1: j + 1, ty: (y - ya) / Math.max(1e-4, yb - ya) };
  }
  return { iy0: ny - 1, iy1: ny - 1, ty: 0 };
}

function locatePeriodicZSlice(zSlices, z) {
  const nz = zSlices.length;
  let iz0 = nz - 1;
  for (let i = 0; i < nz; i++) if (zSlices[i] <= z) iz0 = i;
  const iz1 = (iz0 + 1) % nz;
  const z0 = zSlices[iz0];
  let z1 = zSlices[iz1];
  let zw = z;
  if (iz1 === 0) {
    z1 += CORRIDOR_SPAN;
    if (zw < z0) zw += CORRIDOR_SPAN;
  }
  return { iz0, iz1, tz: clamp((zw - z0) / Math.max(1e-4, z1 - z0), 0, 1) };
}

/** Builds a trilinear locator matching the GPU `uGiSliceLut` coordinate transform. */
export function buildTrilinearSliceLocator(zSlices, sliceGrids, nx = GI_GRID_NX, ny = GI_GRID_NY) {
  const idx = (iz, ix, iy) => (iz * nx + ix) * ny + iy;

  return (x, y, zRaw) => {
    const z = wrapCorridorZ(zRaw);
    const { iz0, iz1, tz } = locatePeriodicZSlice(zSlices, z);

    const g0 = sliceGrids[iz0];
    const g1 = sliceGrids[iz1];
    const cx = g0.cx + (g1.cx - g0.cx) * tz;
    const halfW = g0.halfW + (g1.halfW - g0.halfW) * tz;
    const fx = clamp((x - (cx - halfW)) / (2 * halfW), 0, 1) * (nx - 1);
    const ix0 = Math.min(nx - 1, Math.floor(fx));
    const ix1 = Math.min(nx - 1, ix0 + 1);
    const tx = fx - ix0;
    const { iy0, iy1, ty } = locateYBracket(g0, g1, tz, y, ny);

    return [
      [idx(iz0, ix0, iy0), (1 - tz) * (1 - tx) * (1 - ty)],
      [idx(iz1, ix0, iy0), tz * (1 - tx) * (1 - ty)],
      [idx(iz0, ix1, iy0), (1 - tz) * tx * (1 - ty)],
      [idx(iz1, ix1, iy0), tz * tx * (1 - ty)],
      [idx(iz0, ix0, iy1), (1 - tz) * (1 - tx) * ty],
      [idx(iz1, ix0, iy1), tz * (1 - tx) * ty],
      [idx(iz0, ix1, iy1), (1 - tz) * tx * ty],
      [idx(iz1, ix1, iy1), tz * tx * ty],
    ];
  };
}

/**
 * Packs the 1D `uGiSliceLut` (`256×1 RGBA16F`, `2.0 KiB`):
 * - `.r`: `uZ(z) ∈ [0, 1)` adaptive slice coordinate
 * - `.g`: `centerX(z)` pinched lateral center
 * - `.b`: `deckY(z)` local portal deck elevation
 * - `.a`: `halfW(z)` pinched lateral half-width
 */
export function packGiSliceLut(zSlices, sliceGrids) {
  const lut = new Float32Array(GI_SLICE_LUT_SIZE * 4);
  const nz = zSlices.length;

  for (let i = 0; i < GI_SLICE_LUT_SIZE; i++) {
    const z = CORRIDOR_MIN_Z + ((i + 0.5) / GI_SLICE_LUT_SIZE) * CORRIDOR_SPAN;
    const { iz0, iz1, tz } = locatePeriodicZSlice(zSlices, z);
    const uZ = ((iz0 + tz + 0.5) / nz) % 1.0;
    const g0 = sliceGrids[iz0];
    const g1 = sliceGrids[iz1];
    const o = i * 4;
    lut[o] = uZ;
    lut[o + 1] = g0.cx + (g1.cx - g0.cx) * tz;
    lut[o + 2] = g0.deckY + (g1.deckY - g0.deckY) * tz;
    lut[o + 3] = g0.halfW + (g1.halfW - g0.halfW) * tz;
  }
  return lut;
}

function populateSliceProbes(iz, z, g, bvh, resolveTriangles, minClear, probes) {
  let relocated = 0;
  for (let ix = 0; ix < GI_GRID_NX; ix++) {
    const gx = g.cx + X_UNIT_COLS[ix] * g.halfW;
    for (let iy = 0; iy < GI_GRID_NY; iy++) {
      const gy = g.yLvls[iy];
      const pos = resolveTriangles
        ? relocateProbeAwayFromTriangles(gx, gy, z, bvh, minClear)
        : { x: gx, y: gy, z, relocated: false };
      if (pos.relocated) relocated++;
      probes.push({ iz, ix, iy, x: pos.x, y: pos.y, z: pos.z, gx, gy, gz: z, relocated: pos.relocated });
    }
  }
  return relocated;
}

/**
 * Builds the curvilinear `5×4×32` GI probe lattice anchored to Ω (`bvhScene.portals`),
 * optionally applying triangle-BVH per-slice pinch and minimal residual relocation.
 */
export function buildCurvilinearProbeLattice(bvhScene, options = {}) {
  const portals = bvhScene.portals || [];
  const profile = options.profile || SECTOR_GI_PROFILES[portals[0]?.kind] || getGiProfileForLevel(bvhScene.level);
  const resolveTriangles = options.resolveTriangles !== false;
  const minClear = options.minClear ?? GI_PLACEMENT_SPEC.minClear;

  const { zSlices } = buildAdaptiveZSlices(portals, profile.zCfg);
  const sliceGrids = [];
  for (let iz = 0; iz < GI_GRID_NZ; iz++) {
    const z = zSlices[iz];
    const baseSlice = buildCurvilinearSliceGrid(portals, z, profile);
    sliceGrids.push(resolveTriangles ? pinchSliceAgainstBvh(baseSlice, z, bvhScene.bvh, minClear) : baseSlice);
  }

  const probes = [];
  let relocatedCount = 0;
  for (let iz = 0; iz < GI_GRID_NZ; iz++) {
    relocatedCount += populateSliceProbes(
      iz,
      zSlices[iz],
      sliceGrids[iz],
      bvhScene.bvh,
      resolveTriangles,
      minClear,
      probes
    );
  }

  return {
    nx: GI_GRID_NX,
    ny: GI_GRID_NY,
    nz: GI_GRID_NZ,
    profile,
    zSlices,
    sliceGrids,
    probes,
    relocatedCount,
    sliceLutData: packGiSliceLut(zSlices, sliceGrids),
    locate: buildTrilinearSliceLocator(zSlices, sliceGrids, GI_GRID_NX, GI_GRID_NY),
  };
}

/** Returns true when a probe falls outside the navigable Ω corridor envelope. */
export function isOutsideOmega(pr) {
  return (
    pr.x < -(CORRIDOR_BOUNDS.boundX + GI_PLACEMENT_SPEC.omegaMarginX) ||
    pr.x > CORRIDOR_BOUNDS.boundX + GI_PLACEMENT_SPEC.omegaMarginX ||
    pr.y < CORRIDOR_BOUNDS.minY - GI_PLACEMENT_SPEC.omegaMarginYMin ||
    pr.y > CORRIDOR_BOUNDS.maxY + GI_PLACEMENT_SPEC.omegaMarginYMax
  );
}

function makeOffendingEntry(pr, dist, bf, near, tris) {
  return {
    iz: pr.iz,
    ix: pr.ix,
    iy: pr.iy,
    x: +pr.x.toFixed(2),
    y: +pr.y.toFixed(2),
    z: +pr.z.toFixed(2),
    dist: +dist.toFixed(3),
    backfaceRatio: +bf.toFixed(3),
    hitKind: near ? tris.kindNames[tris.kindId[near.triIdx]] : 'none',
    hitMat: near ? tris.matNames[tris.matId[near.triIdx]] : 'none',
  };
}

/**
 * Audits every probe against the REAL Three.js triangle BVH to detect any penetration into
 * fine sub-parts (railings, vines, roof bushes, cranes, braces, eaves) missed by coarse hitboxes.
 */
export function auditLatticeAgainstTriangles(lattice, bvhScene, { rays = 48 } = {}) {
  const dirs = buildFibonacciSphereDirs(rays);
  const { bvh } = bvhScene;
  const { tris } = bvh;
  let blockedCount = 0;
  let backfaceBadCount = 0;
  let nearCount = 0;
  let outsideOmegaCount = 0;
  let minClearanceM = Infinity;
  const offendingProbes = [];

  for (let i = 0; i < lattice.probes.length; i++) {
    const pr = lattice.probes[i];
    if (isOutsideOmega(pr)) outsideOmegaCount++;
    const near = nearestTriangleBvh(bvh, pr.x, pr.y, pr.z, 8.0, true);
    const dist = near ? near.dist : 8.0;
    minClearanceM = Math.min(minClearanceM, dist);
    const bf = probeBackfaceRatio(bvh, pr.x, pr.y, pr.z, dirs);
    const isBlocked = dist <= GI_PLACEMENT_SPEC.blockedDist;
    const isBfBad = bf > GI_PLACEMENT_SPEC.backfaceThreshold;
    if (isBlocked) blockedCount++;
    if (isBfBad) backfaceBadCount++;
    if (isBlocked || isBfBad) offendingProbes.push(makeOffendingEntry(pr, dist, bf, near, tris));
    else if (dist < GI_PLACEMENT_SPEC.nearClearanceMax) nearCount++;
  }

  return {
    total: lattice.probes.length,
    relocatedCount: lattice.relocatedCount ?? 0,
    blockedCount,
    backfaceBadCount,
    nearCount,
    outsideOmegaCount,
    minClearanceM: +minClearanceM.toFixed(3),
    offendingProbes,
  };
}

function projectToAmbientCube(sum18, w6, dx, dy, dz, r, g, b) {
  const wx = dx * dx;
  const wy = dy * dy;
  const wz = dz * dz;
  const fx = dx >= 0 ? 0 : 1;
  const fy = dy >= 0 ? 2 : 3;
  const fz = dz >= 0 ? 4 : 5;
  sum18[fx * 3] += r * wx;
  sum18[fx * 3 + 1] += g * wx;
  sum18[fx * 3 + 2] += b * wx;
  w6[fx] += wx;
  sum18[fy * 3] += r * wy;
  sum18[fy * 3 + 1] += g * wy;
  sum18[fy * 3 + 2] += b * wy;
  w6[fy] += wy;
  sum18[fz * 3] += r * wz;
  sum18[fz * 3 + 1] += g * wz;
  sum18[fz * 3 + 2] += b * wz;
  w6[fz] += wz;
}

function sampleBounceVolume(prevCubes, locate, x, y, z, nx, ny, nz) {
  const neigh = locate(x, y, z);
  const wx = nx * nx;
  const wy = ny * ny;
  const wz = nz * nz;
  const fx = (nx >= 0 ? 0 : 1) * 3;
  const fy = (ny >= 0 ? 2 : 3) * 3;
  const fz = (nz >= 0 ? 4 : 5) * 3;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let k = 0; k < 8; k++) {
    const [pi, alpha] = neigh[k];
    if (alpha <= 1e-5) continue;
    const base = pi * 18;
    r += alpha * (prevCubes[base + fx] * wx + prevCubes[base + fy] * wy + prevCubes[base + fz] * wz);
    g += alpha * (prevCubes[base + fx + 1] * wx + prevCubes[base + fy + 1] * wy + prevCubes[base + fz + 1] * wz);
    b += alpha * (prevCubes[base + fx + 2] * wx + prevCubes[base + fy + 2] * wy + prevCubes[base + fz + 2] * wz);
  }
  return [r, g, b];
}

function shadeBvhSurfaceHit(bvhScene, x, y, z, dx, dy, dz, hit, prevCubes, locate) {
  const { bvh, biome } = bvhScene;
  const { tris } = bvh;
  const ti = hit.triIdx;
  const to = ti * 3;
  if (hit.backface) return [0.02, 0.02, 0.02];

  const hx = x + dx * hit.t + hit.nx * 0.12;
  const hy = y + dy * hit.t + hit.ny * 0.12;
  const hz = z + dz * hit.t + hit.nz * 0.12;
  const sd = biome.sunDir;
  const ndl = Math.max(0, hit.nx * sd[0] + hit.ny * sd[1] + hit.nz * sd[2]);
  const shadowed = ndl > 0.02 ? anyHitBvh(bvh, hx, hy, hz, sd[0], sd[1], sd[2], 64.0, true) : true;
  const sunVis = shadowed ? 0 : ndl * biome.sunIntensity * (1 / Math.PI);

  const hemiT = 0.5 + 0.5 * hit.ny;
  let fillR = biome.hemiGround[0] + (biome.hemiSky[0] - biome.hemiGround[0]) * hemiT;
  let fillG = biome.hemiGround[1] + (biome.hemiSky[1] - biome.hemiGround[1]) * hemiT;
  let fillB = biome.hemiGround[2] + (biome.hemiSky[2] - biome.hemiGround[2]) * hemiT;
  if (prevCubes && locate) {
    const b2 = sampleBounceVolume(prevCubes, locate, hx, hy, hz, hit.nx, hit.ny, hit.nz);
    fillR = fillR * GI_BAKE_PARAMS.bounceHemiMix + b2[0] * GI_BAKE_PARAMS.bounceGiMix;
    fillG = fillG * GI_BAKE_PARAMS.bounceHemiMix + b2[1] * GI_BAKE_PARAMS.bounceGiMix;
    fillB = fillB * GI_BAKE_PARAMS.bounceHemiMix + b2[2] * GI_BAKE_PARAMS.bounceGiMix;
  }

  const diffMul = 1.0 - 0.5 * tris.metalness[ti];
  const ar = tris.albedo[to] * diffMul;
  const ag = tris.albedo[to + 1] * diffMul;
  const ab = tris.albedo[to + 2] * diffMul;
  const bScale = GI_BAKE_PARAMS.surfaceBounceScale;
  return [
    tris.emissive[to] + ar * (biome.sunColor[0] * sunVis + fillR * bScale),
    tris.emissive[to + 1] + ag * (biome.sunColor[1] * sunVis + fillG * bScale),
    tris.emissive[to + 2] + ab * (biome.sunColor[2] * sunVis + fillB * bScale),
  ];
}

function addEmissiveNee(cube18, x, y, z, bvhScene) {
  const { bvh, emissiveEmitters } = bvhScene;
  const maxDistSq = GI_BAKE_PARAMS.emissiveMaxDist * GI_BAKE_PARAMS.emissiveMaxDist;
  const maxSolidAngle = GI_BAKE_PARAMS.emissiveNeeMaxSolidAngle;
  const neeGain = GI_BAKE_PARAMS.emissiveNeeGain;
  let maxContrib = 0;
  for (let i = 0; i < emissiveEmitters.length; i++) {
    const em = emissiveEmitters[i];
    const ex = em.x - x;
    const ey = em.y - y;
    const ez = em.z - z;
    const distSq = ex * ex + ey * ey + ez * ez;
    if (distSq > maxDistSq || distSq < 0.04) continue;
    const dist = Math.sqrt(distSq);
    const dx = ex / dist;
    const dy = ey / dist;
    const dz = ez / dist;
    if (anyHitBvh(bvh, x, y, z, dx, dy, dz, Math.max(0.1, dist - em.radius - 0.15), true)) continue;

    // Solid angle subtended by emissive area (clamped for stability near beacons; boosted via GI_BAKE_PARAMS.emissiveNeeGain)
    const solidAngle = Math.min(maxSolidAngle, em.area / (4 * Math.PI * (distSq + em.radius * em.radius)));
    const cr = em.r * solidAngle * neeGain;
    const cg = em.g * solidAngle * neeGain;
    const cb = em.b * solidAngle * neeGain;
    const mag = Math.max(cr, cg, cb);
    if (mag > maxContrib) maxContrib = mag;

    const wx = dx * dx;
    const wy = dy * dy;
    const wz = dz * dz;
    const fx = (dx >= 0 ? 0 : 1) * 3;
    const fy = (dy >= 0 ? 2 : 3) * 3;
    const fz = (dz >= 0 ? 4 : 5) * 3;
    cube18[fx] += cr * wx;
    cube18[fx + 1] += cg * wx;
    cube18[fx + 2] += cb * wx;
    cube18[fy] += cr * wy;
    cube18[fy + 1] += cg * wy;
    cube18[fy + 2] += cb * wy;
    cube18[fz] += cr * wz;
    cube18[fz + 1] += cg * wz;
    cube18[fz + 2] += cb * wz;
  }
  return maxContrib;
}

/**
 * Evaluates the exact 6-face RGB Ambient Cube at any 3D point `(x, y, z)` against the real
 * Three.js triangle BVH + SSOT sky/sun/water + BVH-shadowed HDR emissive NEE.
 * Primary rays intersect solid occluders only (`GI_BAKE_PARAMS.primarySolidOnly`) so compact HDR
 * beacons contribute solely through deterministic NEE without discrete-ray double counting.
 */
function resolveTraceDirs(options) {
  if (options.dirs) return options.dirs;
  if (options.rays === 32) return BAKE_DIRS_32;
  if (options.rays === 24) return AUDIT_DIRS_24;
  if (options.rays && options.rays !== 64) return buildFibonacciSphereDirs(options.rays);
  return BAKE_DIRS_64;
}

export function traceAmbientCubeBvh(x, y, z, bvhScene, options = {}) {
  const dirs = resolveTraceDirs(options);
  const prevCubes = options.prevCubes || null;
  const locate = options.locate || null;
  const { bvh, biome } = bvhScene;
  const sum = new Float64Array(18);
  const wArr = new Float64Array(6);
  let backHits = 0;

  for (let i = 0; i < dirs.length; i++) {
    const [dx, dy, dz] = dirs[i];
    const hit = raycastBvh(bvh, x, y, z, dx, dy, dz, 75.0, GI_BAKE_PARAMS.primarySolidOnly);
    const maxT = hit ? hit.t : 75.0;
    let rgb;

    if (dy < -0.02 && -y / dy > 0.05 && -y / dy < maxT) {
      const tg = -y / dy;
      const gx = x + dx * tg;
      const gz = z + dz * tg;
      const sd = biome.sunDir;
      const sh = anyHitBvh(bvh, gx, 0.2, gz, sd[0], sd[1], sd[2], 64.0, true);
      rgb = evalFloorRadiance(gx, gz, biome, sh);
    } else if (hit) {
      if (hit.backface) backHits++;
      rgb = shadeBvhSurfaceHit(bvhScene, x, y, z, dx, dy, dz, hit, prevCubes, locate);
    } else {
      rgb = evalSkyRadiance(dx, dy, dz, biome);
    }
    projectToAmbientCube(sum, wArr, dx, dy, dz, rgb[0], rgb[1], rgb[2]);
  }

  const cube = new Float32Array(18);
  for (let f = 0; f < 6; f++) {
    const inv = wArr[f] > 0 ? 1 / wArr[f] : 0;
    cube[f * 3] = sum[f * 3] * inv;
    cube[f * 3 + 1] = sum[f * 3 + 1] * inv;
    cube[f * 3 + 2] = sum[f * 3 + 2] * inv;
  }
  const emissiveContrib = options.includeEmissive !== false ? addEmissiveNee(cube, x, y, z, bvhScene) : 0;
  return { cube, backfaceRatio: backHits / dirs.length, emissiveContrib };
}

function runBakePass(lattice, bvhScene, dirs, prevCubes) {
  const count = lattice.probes.length;
  const cubes = new Float32Array(count * 18);
  let maxEmissiveContrib = 0;
  let maxBackfaceRatio = 0;
  let backfaceBadCount = 0;

  for (let i = 0; i < count; i++) {
    const pr = lattice.probes[i];
    const res = traceAmbientCubeBvh(pr.x, pr.y, pr.z, bvhScene, {
      dirs,
      prevCubes,
      locate: lattice.locate,
    });
    cubes.set(res.cube, i * 18);
    maxEmissiveContrib = Math.max(maxEmissiveContrib, res.emissiveContrib);
    maxBackfaceRatio = Math.max(maxBackfaceRatio, res.backfaceRatio);
    if (res.backfaceRatio > 0.25) backfaceBadCount++;
  }
  return { cubes, maxEmissiveContrib, maxBackfaceRatio, backfaceBadCount };
}

function packCubesRgba(cubes, count) {
  const cubeRgba = new Float32Array(count * 6 * 4);
  for (let i = 0; i < count; i++) {
    const src = i * 18;
    const dst = i * 24;
    for (let f = 0; f < 6; f++) {
      cubeRgba[dst + f * 4] = cubes[src + f * 3];
      cubeRgba[dst + f * 4 + 1] = cubes[src + f * 3 + 1];
      cubeRgba[dst + f * 4 + 2] = cubes[src + f * 3 + 2];
      cubeRgba[dst + f * 4 + 3] = 1.0;
    }
  }
  return cubeRgba;
}

/**
 * Bakes the full `5×4×32` Option A GI Ambient Cube volume on real Three.js triangle geometry
 * (supports 1 or 2 bounces) and packs GPU-ready `cubeData` (RGBA) + `uGiSliceLut` (`256×1 RGBA`).
 */
export function bakeGiProbeVolume(lattice, bvhScene, { rays = 64, bounces = 2 } = {}) {
  const t0 = performance.now();
  const dirs = rays === 64 ? BAKE_DIRS_64 : buildFibonacciSphereDirs(rays);
  const count = lattice.probes.length;
  let passResult = null;
  const totalPasses = Math.max(1, bounces);
  for (let pass = 0; pass < totalPasses; pass++) {
    passResult = runBakePass(lattice, bvhScene, dirs, passResult ? passResult.cubes : null);
  }

  return {
    cubes: passResult.cubes,
    cubeRgba: packCubesRgba(passResult.cubes, count),
    sliceLutData: lattice.sliceLutData,
    stats: {
      probeCount: count,
      raysPerProbe: rays,
      bounces: totalPasses,
      relocatedCount: lattice.relocatedCount ?? 0,
      backfaceBadCount: passResult.backfaceBadCount,
      maxBackfaceRatio: +passResult.maxBackfaceRatio.toFixed(3),
      maxEmissiveContrib: +passResult.maxEmissiveContrib.toFixed(3),
      vramKib: +((count * 6 * 8 + GI_SLICE_LUT_SIZE * 8) / 1024).toFixed(1),
      bakeMs: +(performance.now() - t0).toFixed(1),
    },
  };
}
