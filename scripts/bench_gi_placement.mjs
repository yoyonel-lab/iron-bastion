#!/usr/bin/env node
/**
 * Reproducible headless benchmark & offline optimizer for Precomputed GI Probe Placement
 * (`task gi:bench:placement`) across Sectors 01, 02, and 03 inside maneuver space Ω.
 *
 * Consumes the real engine SSOT placement primitives (`src/graphics/giProbeBaker.js`,
 * `src/graphics/giBinary.js`, `src/core/worldSpecs.js`, `src/core/math.js`) on canonical
 * corridor coordinates `z ∈ [CORRIDOR_MIN_Z, CORRIDOR_MAX_Z)` (`[-310, +45)`).
 *
 * Metrics grounded in real-time GI literature:
 * - SMAPE_Y & P95_Y (portal luminance error, Vardis et al. Eurographics 2021)
 * - SMAPE_C (YCoCg chrominance / color-bleeding error, Vardis et al. Eurographics 2021)
 * - LeakP (segment-occluded trilinear weight %, Majercik et al. JCGT 2019 / Silvennoinen 2017)
 * - BF_Bloq (max(% probes with backfaceHitRatio > 25%, % inside solid), Wang et al. I3D 2019)
 * - OutΩ (% probes outside navigable Ω bounds)
 * - Pop95 / PopMax (temporal luminance-error jump along real ST4D flight path incl. 355m wrap)
 */
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { decodeSt4dTelemetryBinary } from '../docs/.vitepress/theme/utils/st4dTelemetryCodec.js';
import {
  extractBindings,
  decodeTelemetryRun,
  getObstacleBoxes,
} from '../docs/.vitepress/theme/utils/st4dModel.js';
import { clamp, SUN_DIR } from '../src/core/math.js';
import { CORRIDOR_BOUNDS } from '../src/core/worldSpecs.js';
import { CORRIDOR_MIN_Z, CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../src/entities/scenery.js';
import {
  GI_GRID_NX,
  GI_GRID_NY,
  GI_GRID_NZ,
  GI_FACE_COUNT,
  GI_SLICE_LUT_SIZE,
  getGiProfileForLevel,
  wrapCorridorZ,
} from '../src/graphics/giBinary.js';
import {
  GI_PLACEMENT_SPEC,
  buildFibonacciSphereDirs,
  buildAdaptiveZSlices,
  buildCurvilinearSliceGrid,
  pinchSliceGrid,
  buildTrilinearSliceLocator,
  periodicDeltaZ,
  isOutsideOmega,
} from '../src/graphics/giProbeBaker.js';

const PORTAL_KINDS = Object.freeze(new Set(['oilrig', 'bridge', 'junglearch']));

const PLACEMENT_BENCH_SPEC = Object.freeze({
  probeRayCount: 32,
  ghostMarginZ: 50.0,
  rayMaxDist: 52.0,
  shadowRayMaxDist: 46.0,
  stratifiedSeed: 1337,
  nearPortalCount: 250,
  openCorridorCount: 200,
  nearPortalMarginZ: 12.0,
  minTestPointSdf: 0.5,
  maxSamplingTries: 30000,
  escapeMarginSdf: 0.7,
  escapeTargetSdf: 0.75,
  escapeStopSdf: 0.65,
  escapeMaxPush: 2.6,
  escapeMaxIters: 3,
  escapeBoundInsetX: 0.2,
  flightSpanCycles: 1.25,
  smapeEpsY: 0.04,
  smapeEpsC: 0.06,
  optPasses: 2,
  optMinImprovement: 0.05,
  vramBytesPerFace: 8,
  lutVramKib: (GI_SLICE_LUT_SIZE * 8) / 1024,
  weights: Object.freeze({
    smapeYP: 1.4,
    p95YP: 0.45,
    smapeCP: 0.6,
    smapeYG: 0.5,
    leakP: 1.8,
    bfBloq: 2.5,
    outOmega: 0.8,
    pop95: 1.5,
    popMax: 0.4,
  }),
  optTrials: Object.freeze([
    Object.freeze(['outerMult', Object.freeze([1.2, 1.32, 1.38, 1.48, 1.6])]),
    Object.freeze(['capHalfW', Object.freeze([20.5, 22.0, 23.5, 24.5, 25.5])]),
    Object.freeze(['axisFollow', Object.freeze([0.0, 0.5, 0.85, 1.0])]),
    Object.freeze(['y0', Object.freeze([2.2, 2.8, 3.6, 4.5])]),
    Object.freeze(['y1Frac', Object.freeze([0.42, 0.5, 0.58, 0.65])]),
    Object.freeze(['underDeckMargin', Object.freeze([1.4, 2.0, 2.6, 3.4])]),
    Object.freeze(['yTop', Object.freeze([18.5, 19.5, 20.5])]),
    Object.freeze(['zBase', Object.freeze([0.18, 0.32, 0.55, 0.85])]),
    Object.freeze(['zEdgeSig', Object.freeze([2.0, 3.2, 4.8])]),
    Object.freeze(['zEdgeAmp', Object.freeze([3.5, 6.5, 9.5])]),
  ]),
});

const BIOME_LIGHT = Object.freeze({
  1: Object.freeze({
    skyH: Object.freeze([0.62, 0.74, 0.88]),
    skyZ: Object.freeze([0.26, 0.56, 0.96]),
    sun: Object.freeze([1.5, 1.05, 0.55]),
    waterLit: Object.freeze([0.14, 0.5, 0.74]),
    waterSh: Object.freeze([0.05, 0.18, 0.28]),
    boxAlb: Object.freeze({
      oilrig: Object.freeze([0.5, 0.44, 0.32]),
      bastion: Object.freeze([0.36, 0.43, 0.52]),
      seastack: Object.freeze([0.34, 0.4, 0.46]),
      default: Object.freeze([0.42, 0.46, 0.52]),
    }),
  }),
  2: Object.freeze({
    skyH: Object.freeze([0.88, 0.62, 0.42]),
    skyZ: Object.freeze([0.3, 0.56, 0.9]),
    sun: Object.freeze([1.7, 0.95, 0.44]),
    waterLit: Object.freeze([0.64, 0.32, 0.15]),
    waterSh: Object.freeze([0.22, 0.11, 0.05]),
    boxAlb: Object.freeze({
      bridge: Object.freeze([0.36, 0.3, 0.24]),
      butte: Object.freeze([0.74, 0.26, 0.1]),
      boulder: Object.freeze([0.52, 0.24, 0.11]),
      default: Object.freeze([0.68, 0.25, 0.09]),
    }),
  }),
  3: Object.freeze({
    skyH: Object.freeze([0.52, 0.8, 0.92]),
    skyZ: Object.freeze([0.2, 0.6, 0.96]),
    sun: Object.freeze([1.54, 1.26, 0.72]),
    waterLit: Object.freeze([0.12, 0.54, 0.34]),
    waterSh: Object.freeze([0.04, 0.2, 0.13]),
    boxAlb: Object.freeze({
      junglearch: Object.freeze([0.28, 0.48, 0.2]),
      carbet: Object.freeze([0.56, 0.34, 0.14]),
      islet: Object.freeze([0.2, 0.56, 0.16]),
      snag: Object.freeze([0.48, 0.44, 0.36]),
      raft: Object.freeze([0.46, 0.3, 0.14]),
      default: Object.freeze([0.22, 0.52, 0.18]),
    }),
  }),
});

const PROBE_DIRS = buildFibonacciSphereDirs(PLACEMENT_BENCH_SPEC.probeRayCount);
const SUN_VEC = Object.freeze([SUN_DIR.x, SUN_DIR.y, SUN_DIR.z]);

function rgbToYCoCg(r, g, b) {
  const co = r - b;
  const tmp = b + co * 0.5;
  const cg = g - tmp;
  return [tmp + cg * 0.5, co, cg];
}

function appendPeriodicBox(boxes, b) {
  const minZ = b.zCenter - b.hz;
  const maxZ = b.zCenter + b.hz;
  boxes.push({ minX: b.minX, maxX: b.maxX, minY: b.minY, maxY: b.maxY, minZ, maxZ, alb: b.alb });
  if (minZ < CORRIDOR_MIN_Z + PLACEMENT_BENCH_SPEC.ghostMarginZ) {
    boxes.push({
      minX: b.minX,
      maxX: b.maxX,
      minY: b.minY,
      maxY: b.maxY,
      minZ: minZ + CORRIDOR_SPAN,
      maxZ: maxZ + CORRIDOR_SPAN,
      alb: b.alb,
    });
  }
  if (maxZ > CORRIDOR_MAX_Z - PLACEMENT_BENCH_SPEC.ghostMarginZ) {
    boxes.push({
      minX: b.minX,
      maxX: b.maxX,
      minY: b.minY,
      maxY: b.maxY,
      minZ: minZ - CORRIDOR_SPAN,
      maxZ: maxZ - CORRIDOR_SPAN,
      alb: b.alb,
    });
  }
}

function recordFrameObstacles(fr, bindings, pal, boxMap, portalMap) {
  const fl = fr.floorY || 0;
  for (const o of fr.obstacles || []) {
    if (Math.abs(o.z) > (o.halfZ || 6) + 8) continue;
    const oZ = wrapCorridorZ(o.z - fr.scrollZ);
    if (PORTAL_KINDS.has(o.kind)) {
      const pk = `${o.kind}:${Math.round(o.x)}:${Math.round((oZ - CORRIDOR_MIN_Z) / 8)}`;
      if (!portalMap.has(pk)) {
        portalMap.set(pk, {
          kind: o.kind,
          x: o.x,
          z: oZ,
          halfZ: o.halfZ || 4.0,
          deckY: o.deckY || GI_PLACEMENT_SPEC.defaultDeckY,
          spanX: o.spanX || 14.0,
        });
      }
    }
    const alb = pal.boxAlb[o.kind] || pal.boxAlb.default;
    for (const b of getObstacleBoxes(o, bindings)) {
      const bZ = wrapCorridorZ(b.cz - fr.scrollZ);
      const key = `${o.kind}:${b.part}:${Math.round(b.cx * 2)}:${Math.round((b.cy - fl) * 2)}:${Math.round((bZ - CORRIDOR_MIN_Z) / 4)}`;
      if (!boxMap.has(key)) {
        boxMap.set(key, {
          minX: b.cx - b.hx,
          maxX: b.cx + b.hx,
          minY: b.cy - fl - b.hy,
          maxY: b.cy - fl + b.hy,
          zCenter: bZ,
          hz: b.hz,
          alb,
        });
      }
    }
  }
}

function extractPeriodicScene(frames, level, bindings) {
  const pal = BIOME_LIGHT[level] || BIOME_LIGHT[1];
  const p1 = frames.filter((f) => f.phase === 1);
  const s0 = p1[0].scrollZ;
  const sEnd = s0 + CORRIDOR_SPAN;
  const boxMap = new Map();
  const portalMap = new Map();

  for (const fr of p1) {
    if (fr.scrollZ > sEnd + 15) break;
    recordFrameObstacles(fr, bindings, pal, boxMap, portalMap);
  }

  const boxes = [];
  for (const b of boxMap.values()) appendPeriodicBox(boxes, b);
  const portals = [...portalMap.values()].sort((a, b) => a.z - b.z);

  const flightPath = [];
  for (const fr of p1) {
    if (fr.scrollZ > s0 + CORRIDOR_SPAN * PLACEMENT_BENCH_SPEC.flightSpanCycles) break;
    flightPath.push({
      t: fr.t,
      x: fr.ship.x,
      y: clamp(fr.ship.y - (fr.floorY || 0), CORRIDOR_BOUNDS.minY, CORRIDOR_BOUNDS.maxY),
      z: wrapCorridorZ(-fr.scrollZ),
    });
  }
  return { boxes, portals, pal, flightPath };
}

function pointBoxSdf(x, y, z, b) {
  const dx = Math.max(b.minX - x, 0, x - b.maxX);
  const dy = Math.max(b.minY - y, 0, y - b.maxY);
  const dz = Math.max(b.minZ - z, 0, z - b.maxZ);
  if (dx === 0 && dy === 0 && dz === 0) {
    return -Math.min(x - b.minX, b.maxX - x, y - b.minY, b.maxY - y, z - b.minZ, b.maxZ - z);
  }
  return Math.hypot(dx, dy, dz);
}

function minSdf(x, y, z, boxes) {
  let d = Infinity;
  for (let i = 0; i < boxes.length; i++) {
    const bd = pointBoxSdf(x, y, z, boxes[i]);
    if (bd < d) d = bd;
  }
  return d;
}

function updateSlab(o, d, lo, hi, axis, state) {
  if (Math.abs(d) < 1e-8) return o >= lo && o <= hi;
  let t0 = (lo - o) / d;
  let t1 = (hi - o) / d;
  let s0 = -1;
  let s1 = 1;
  if (t0 > t1) {
    [t0, t1] = [t1, t0];
    [s0, s1] = [s1, s0];
  }
  if (t0 > state.tmin) {
    state.tmin = t0;
    state.enterAxis = axis;
    state.enterSign = s0;
  }
  if (t1 < state.tmax) {
    state.tmax = t1;
    state.exitAxis = axis;
    state.exitSign = s1;
  }
  return state.tmin <= state.tmax;
}

function makeAxisHit(t, axis, sign, backface) {
  return {
    t,
    nx: axis === 0 ? sign : 0,
    ny: axis === 1 ? sign : 0,
    nz: axis === 2 ? sign : 0,
    backface,
  };
}

function rayBoxHit(ox, oy, oz, dx, dy, dz, maxT, b) {
  const inside = ox > b.minX && ox < b.maxX && oy > b.minY && oy < b.maxY && oz > b.minZ && oz < b.maxZ;
  const st = { tmin: 0.01, tmax: maxT, enterAxis: -1, enterSign: 0, exitAxis: -1, exitSign: 0 };
  if (!updateSlab(ox, dx, b.minX, b.maxX, 0, st)) return null;
  if (!updateSlab(oy, dy, b.minY, b.maxY, 1, st)) return null;
  if (!updateSlab(oz, dz, b.minZ, b.maxZ, 2, st)) return null;

  if (inside) {
    return st.exitAxis >= 0 && st.tmax > 0.01 ? makeAxisHit(st.tmax, st.exitAxis, st.exitSign, true) : null;
  }
  return st.enterAxis >= 0 ? makeAxisHit(st.tmin, st.enterAxis, st.enterSign, false) : null;
}

function anyHit(ox, oy, oz, dx, dy, dz, maxT, boxes) {
  for (let i = 0; i < boxes.length; i++) {
    if (rayBoxHit(ox, oy, oz, dx, dy, dz, maxT, boxes[i])) return true;
  }
  return false;
}

function segmentOccluded(ax, ay, az, bx, by, bz, boxes) {
  const dz = periodicDeltaZ(bz, az);
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy, dz);
  if (len < 0.05) return false;
  return anyHit(ax, ay, az, dx / len, dy / len, dz / len, len - 0.02, boxes);
}

function findNearestBoxHit(x, y, z, dx, dy, dz, maxT, boxes) {
  let bestT = maxT;
  let bestHit = null;
  let bestBox = null;
  for (let k = 0; k < boxes.length; k++) {
    const h = rayBoxHit(x, y, z, dx, dy, dz, bestT, boxes[k]);
    if (h && h.t < bestT) {
      bestT = h.t;
      bestHit = h;
      bestBox = boxes[k];
    }
  }
  return { bestT, bestHit, bestBox };
}

function shadeBoxSurface(x, y, z, dx, dy, dz, hit, t, box, boxes, pal) {
  if (hit.backface) return { r: 0.02, g: 0.02, b: 0.02, backface: true };
  const hx = x + dx * t + hit.nx * 0.2;
  const hy = y + dy * t + hit.ny * 0.2;
  const hz = z + dz * t + hit.nz * 0.2;
  const ndl = Math.max(0, hit.nx * SUN_VEC[0] + hit.ny * SUN_VEC[1] + hit.nz * SUN_VEC[2]);
  const sh =
    ndl > 0.02
      ? anyHit(hx, hy, hz, SUN_VEC[0], SUN_VEC[1], SUN_VEC[2], PLACEMENT_BENCH_SPEC.shadowRayMaxDist, boxes)
      : true;
  const sunVis = sh ? 0 : ndl;
  const skyFill = hit.ny > 0.2 ? 0.42 : hit.ny < -0.2 ? 0.14 : 0.28;
  const alb = box.alb;
  return {
    r: alb[0] * (pal.sun[0] * sunVis * 1.15 + pal.skyH[0] * skyFill),
    g: alb[1] * (pal.sun[1] * sunVis * 1.15 + pal.skyH[1] * skyFill),
    b: alb[2] * (pal.sun[2] * sunVis * 1.15 + pal.skyH[2] * skyFill),
    backface: false,
  };
}

function shadeRay(x, y, z, dx, dy, dz, boxes, pal) {
  const { bestT, bestHit, bestBox } = findNearestBoxHit(
    x,
    y,
    z,
    dx,
    dy,
    dz,
    PLACEMENT_BENCH_SPEC.rayMaxDist,
    boxes
  );

  if (dy < -0.02) {
    const tg = -y / dy;
    if (tg > 0.05 && tg < bestT) {
      const sh = anyHit(
        x + dx * tg,
        0.25,
        z + dz * tg,
        SUN_VEC[0],
        SUN_VEC[1],
        SUN_VEC[2],
        PLACEMENT_BENCH_SPEC.shadowRayMaxDist,
        boxes
      );
      const wc = sh ? pal.waterSh : pal.waterLit;
      return { r: wc[0], g: wc[1], b: wc[2], backface: false };
    }
  }

  if (bestHit) return shadeBoxSurface(x, y, z, dx, dy, dz, bestHit, bestT, bestBox, boxes, pal);

  const t = Math.sqrt(clamp(dy, 0, 1));
  return {
    r: pal.skyH[0] + (pal.skyZ[0] - pal.skyH[0]) * t,
    g: pal.skyH[1] + (pal.skyZ[1] - pal.skyH[1]) * t,
    b: pal.skyH[2] + (pal.skyZ[2] - pal.skyH[2]) * t,
    backface: false,
  };
}

function evalRgbCubeAndBackface(x, y, z, boxes, pal) {
  const sum = new Float64Array(18);
  const wArr = new Float64Array(6);
  let backHits = 0;

  for (let i = 0; i < PROBE_DIRS.length; i++) {
    const [dx, dy, dz] = PROBE_DIRS[i];
    const sh = shadeRay(x, y, z, dx, dy, dz, boxes, pal);
    if (sh.backface) backHits++;

    const faces = [
      [dx >= 0 ? 0 : 1, dx * dx],
      [dy >= 0 ? 2 : 3, dy * dy],
      [dz >= 0 ? 4 : 5, dz * dz],
    ];
    for (const [f, w] of faces) {
      sum[f * 3] += sh.r * w;
      sum[f * 3 + 1] += sh.g * w;
      sum[f * 3 + 2] += sh.b * w;
      wArr[f] += w;
    }
  }

  const cube = new Float32Array(18);
  for (let f = 0; f < 6; f++) {
    const inv = wArr[f] > 0 ? 1 / wArr[f] : 0;
    cube[f * 3] = sum[f * 3] * inv;
    cube[f * 3 + 1] = sum[f * 3 + 1] * inv;
    cube[f * 3 + 2] = sum[f * 3 + 2] * inv;
  }
  return { cube, backfaceRatio: backHits / PROBE_DIRS.length };
}

function buildUniformZSlices() {
  const zSlices = new Float32Array(GI_GRID_NZ);
  for (let iz = 0; iz < GI_GRID_NZ; iz++) {
    zSlices[iz] = CORRIDOR_MIN_Z + ((iz + 0.5) / GI_GRID_NZ) * CORRIDOR_SPAN;
  }
  return zSlices;
}

function computeCandidateVramKib(nx, ny, hasLut) {
  const volKib = (nx * ny * GI_GRID_NZ * GI_FACE_COUNT * PLACEMENT_BENCH_SPEC.vramBytesPerFace) / 1024;
  return +(volKib + (hasLut ? PLACEMENT_BENCH_SPEC.lutVramKib : 0)).toFixed(1);
}

function makeSliceGridForCandidate(portals, z, cfg) {
  if (!cfg.curvilinear) {
    return { cx: 0, halfW: cfg.halfW, deckY: GI_PLACEMENT_SPEC.defaultDeckY, yLvls: cfg.yLevels };
  }
  return buildCurvilinearSliceGrid(portals, z, cfg, {
    ny: cfg.ny,
    clampInsideOmega: Boolean(cfg.clampInsideOmega),
  });
}

function makeCandidate(name, portals, cfg) {
  const zSlices = cfg.adaptiveZ ? buildAdaptiveZSlices(portals, cfg.zCfg).zSlices : buildUniformZSlices();
  const sliceGrids = Array.from(zSlices, (z) => makeSliceGridForCandidate(portals, z, cfg));
  const probes = [];
  for (let iz = 0; iz < GI_GRID_NZ; iz++) {
    const g = sliceGrids[iz];
    for (let ix = 0; ix < cfg.nx; ix++) {
      const x = g.cx + ((ix / (cfg.nx - 1)) * 2 - 1) * g.halfW;
      for (let iy = 0; iy < cfg.ny; iy++) {
        probes.push({ iz, ix, iy, x, y: g.yLvls[iy], z: zSlices[iz] });
      }
    }
  }
  return {
    name,
    nx: cfg.nx,
    ny: cfg.ny,
    nz: GI_GRID_NZ,
    vramKib: computeCandidateVramKib(cfg.nx, cfg.ny, Boolean(cfg.adaptiveZ || cfg.curvilinear)),
    probes,
    locate: buildTrilinearSliceLocator(zSlices, sliceGrids, cfg.nx, cfg.ny),
  };
}

function evalBoxEscape(x, y, z, boxes) {
  let minD = Infinity;
  let best = null;
  for (let i = 0; i < boxes.length; i++) {
    const d = pointBoxSdf(x, y, z, boxes[i]);
    if (d < minD) {
      minD = d;
      best = boxes[i];
    }
  }
  if (!best || minD >= PLACEMENT_BENCH_SPEC.escapeMarginSdf) return { x, y, z, moved: false, minD };
  let nx = 0;
  let ny = 0;
  let nz = 0;
  if (minD > 1e-5) {
    const cx = clamp(x, best.minX, best.maxX);
    const cy = clamp(y, best.minY, best.maxY);
    const cz = clamp(z, best.minZ, best.maxZ);
    const l = Math.hypot(x - cx, y - cy, z - cz) || 1;
    nx = (x - cx) / l;
    ny = (y - cy) / l;
    nz = (z - cz) / l;
  } else {
    const dL = x - best.minX;
    const dR = best.maxX - x;
    const dB = best.minY > 2.0 ? y - best.minY : 999;
    const dT = best.maxY - y;
    const dBk = z - best.minZ;
    const dFr = best.maxZ - z;
    const m = Math.min(dL, dR, dB, dT, dBk, dFr);
    if (m === dL) nx = -1;
    else if (m === dR) nx = 1;
    else if (m === dT) ny = 1;
    else if (m === dB) ny = -1;
    else if (m === dBk) nz = -1;
    else nz = 1;
  }
  const push = Math.min(PLACEMENT_BENCH_SPEC.escapeMaxPush, PLACEMENT_BENCH_SPEC.escapeTargetSdf - minD);
  const limX = CORRIDOR_BOUNDS.boundX - PLACEMENT_BENCH_SPEC.escapeBoundInsetX;
  const rx = clamp(x + nx * push, -limX, limX);
  const ry = clamp(y + ny * push, CORRIDOR_BOUNDS.minY, CORRIDOR_BOUNDS.maxY);
  const rz = wrapCorridorZ(z + nz * push);
  return { x: rx, y: ry, z: rz, moved: true, minD: minSdf(rx, ry, rz, boxes) };
}

function pinchSliceAgainstBoxes(slice, z, nx, ny, boxes) {
  return pinchSliceGrid(slice, (cx, hw) => {
    let bad = 0;
    let minD = Infinity;
    for (let ix = 0; ix < nx; ix++) {
      const px = cx + ((ix / (nx - 1)) * 2 - 1) * hw;
      for (let iy = 0; iy < ny; iy++) {
        const d = minSdf(px, slice.yLvls[iy], z, boxes);
        if (d < GI_PLACEMENT_SPEC.minClear) bad++;
        if (d < minD) minD = d;
      }
    }
    return { bad, minD };
  });
}

function escapeProbeFromBoxes(gx, gy, gz, boxes) {
  let x = gx;
  let y = gy;
  let z = gz;
  let relocated = false;
  if (minSdf(x, y, z, boxes) >= GI_PLACEMENT_SPEC.minClear) return { x, y, z, relocated };
  for (let it = 0; it < PLACEMENT_BENCH_SPEC.escapeMaxIters; it++) {
    const esc = evalBoxEscape(x, y, z, boxes);
    if (!esc.moved) break;
    x = esc.x;
    y = esc.y;
    z = esc.z;
    relocated = true;
    if (esc.minD >= PLACEMENT_BENCH_SPEC.escapeStopSdf) break;
  }
  return { x, y, z, relocated };
}

function makeZeroBlockCandidate(name, portals, boxes, baseCfg) {
  const { zSlices } = buildAdaptiveZSlices(portals, baseCfg.zCfg);
  const sliceGrids = Array.from(zSlices, (z) => {
    const baseSlice = buildCurvilinearSliceGrid(portals, z, baseCfg, {
      ny: baseCfg.ny,
      clampInsideOmega: baseCfg.clampInsideOmega !== false,
    });
    return pinchSliceAgainstBoxes(baseSlice, z, baseCfg.nx, baseCfg.ny, boxes);
  });
  const probes = [];
  let relocatedCount = 0;

  for (let iz = 0; iz < GI_GRID_NZ; iz++) {
    const z = zSlices[iz];
    const g = sliceGrids[iz];
    for (let ix = 0; ix < baseCfg.nx; ix++) {
      const gx = g.cx + ((ix / (baseCfg.nx - 1)) * 2 - 1) * g.halfW;
      for (let iy = 0; iy < baseCfg.ny; iy++) {
        const res = escapeProbeFromBoxes(gx, g.yLvls[iy], z, boxes);
        if (res.relocated) relocatedCount++;
        probes.push({ iz, ix, iy, x: res.x, y: res.y, z: res.z });
      }
    }
  }

  return {
    name: `${name} (reloc=${relocatedCount})`,
    nx: baseCfg.nx,
    ny: baseCfg.ny,
    nz: GI_GRID_NZ,
    vramKib: computeCandidateVramKib(baseCfg.nx, baseCfg.ny, true),
    probes,
    locate: buildTrilinearSliceLocator(zSlices, sliceGrids, baseCfg.nx, baseCfg.ny),
    relocatedCount,
  };
}

function sampleStratifiedTestPoints(boxes, portals, pal) {
  const pts = [];
  let seed = PLACEMENT_BENCH_SPEC.stratifiedSeed;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const isNearPortal = (z) =>
    portals.some((p) => Math.abs(periodicDeltaZ(z, p.z)) < p.halfZ + PLACEMENT_BENCH_SPEC.nearPortalMarginZ);
  let nP = 0;
  let nO = 0;
  let tries = 0;
  const spanX = CORRIDOR_BOUNDS.boundX * 2;
  const spanY = CORRIDOR_BOUNDS.maxY - CORRIDOR_BOUNDS.minY;
  while (
    (nP < PLACEMENT_BENCH_SPEC.nearPortalCount || nO < PLACEMENT_BENCH_SPEC.openCorridorCount) &&
    tries < PLACEMENT_BENCH_SPEC.maxSamplingTries
  ) {
    tries++;
    const x = -CORRIDOR_BOUNDS.boundX + rand() * spanX;
    const y = CORRIDOR_BOUNDS.minY + rand() * spanY;
    const z = CORRIDOR_MIN_Z + rand() * CORRIDOR_SPAN;
    if (minSdf(x, y, z, boxes) < PLACEMENT_BENCH_SPEC.minTestPointSdf) continue;
    const near = isNearPortal(z);
    if (near && nP >= PLACEMENT_BENCH_SPEC.nearPortalCount) continue;
    if (!near && nO >= PLACEMENT_BENCH_SPEC.openCorridorCount) continue;
    if (near) nP++;
    else nO++;
    pts.push({ x, y, z, near, gt: evalRgbCubeAndBackface(x, y, z, boxes, pal).cube });
  }
  return pts;
}

function cubeYCoCgSmape(pred18, gt18) {
  let sumY = 0;
  let sumC = 0;
  for (let f = 0; f < GI_FACE_COUNT; f++) {
    const o = f * 3;
    const [py, pco, pcg] = rgbToYCoCg(pred18[o], pred18[o + 1], pred18[o + 2]);
    const [gy, gco, gcg] = rgbToYCoCg(gt18[o], gt18[o + 1], gt18[o + 2]);
    sumY += Math.abs(py - gy) / (Math.abs(py) + Math.abs(gy) + PLACEMENT_BENCH_SPEC.smapeEpsY);
    sumC +=
      Math.hypot(pco - gco, pcg - gcg) /
      (Math.hypot(pco, pcg) + Math.hypot(gco, gcg) + PLACEMENT_BENCH_SPEC.smapeEpsC);
  }
  return { smapeY: (sumY / GI_FACE_COUNT) * 100, smapeC: (sumC / GI_FACE_COUNT) * 100 };
}

function cubeMeanLum(c18) {
  let s = 0;
  for (let f = 0; f < GI_FACE_COUNT; f++) {
    s += 0.2126 * c18[f * 3] + 0.7152 * c18[f * 3 + 1] + 0.0722 * c18[f * 3 + 2];
  }
  return s / GI_FACE_COUNT;
}

function evalTemporalPopping(cand, flightGT) {
  const pred = new Float32Array(18);
  const deltas = [];
  let prevErr = null;
  for (const fp of flightGT) {
    const neigh = cand.locate(fp.x, fp.y, fp.z);
    pred.fill(0);
    for (let k = 0; k < 8; k++) {
      const [pi, alpha] = neigh[k];
      if (alpha <= 1e-5) continue;
      const cube = cand.probes[pi].cube;
      for (let c = 0; c < 18; c++) pred[c] += cube[c] * alpha;
    }
    const lumErr = cubeMeanLum(pred) - cubeMeanLum(fp.gt);
    if (prevErr !== null) deltas.push(Math.abs(lumErr - prevErr));
    prevErr = lumErr;
  }
  deltas.sort((a, b) => a - b);
  return {
    pop95: (deltas[Math.floor(deltas.length * 0.95)] || 0) * 100,
    popMax: (deltas[deltas.length - 1] || 0) * 100,
  };
}

function bakeProbeCubesAndStats(probes, boxes, pal) {
  let blocked = 0;
  let backfaceBad = 0;
  let outsideOmega = 0;
  for (const pr of probes) {
    if (minSdf(pr.x, pr.y, pr.z, boxes) <= GI_PLACEMENT_SPEC.blockedDist) blocked++;
    if (isOutsideOmega(pr)) outsideOmega++;
    const res = evalRgbCubeAndBackface(pr.x, pr.y, pr.z, boxes, pal);
    pr.cube = res.cube;
    if (res.backfaceRatio > GI_PLACEMENT_SPEC.backfaceThreshold) backfaceBad++;
  }
  return { blocked, backfaceBad, outsideOmega };
}

function evalTestPoint(pt, cand, boxes, pred) {
  const neigh = cand.locate(pt.x, pt.y, pt.z);
  pred.fill(0);
  let ptLeak = 0;
  for (let k = 0; k < 8; k++) {
    const [pi, alpha] = neigh[k];
    if (alpha <= 1e-5) continue;
    const pr = cand.probes[pi];
    for (let c = 0; c < 18; c++) pred[c] += pr.cube[c] * alpha;
    if (segmentOccluded(pt.x, pt.y, pt.z, pr.x, pr.y, pr.z, boxes)) ptLeak += alpha;
  }
  const { smapeY, smapeC } = cubeYCoCgSmape(pred, pt.gt);
  return { smapeY, smapeC, ptLeak };
}

function evaluateCandidate(cand, boxes, pal, testPts, flightGT) {
  const { blocked, backfaceBad, outsideOmega } = bakeProbeCubesAndStats(cand.probes, boxes, pal);

  let syP = 0;
  let scP = 0;
  let leakP = 0;
  let cntP = 0;
  let syG = 0;
  const errYP = [];
  const pred = new Float32Array(18);

  for (const pt of testPts) {
    const { smapeY, smapeC, ptLeak } = evalTestPoint(pt, cand, boxes, pred);
    syG += smapeY;
    if (pt.near) {
      syP += smapeY;
      scP += smapeC;
      leakP += ptLeak;
      errYP.push(smapeY);
      cntP++;
    }
  }

  const { pop95, popMax } = evalTemporalPopping(cand, flightGT);
  errYP.sort((a, b) => a - b);
  const smapeYP = syP / cntP;
  const p95YP = errYP[Math.floor(errYP.length * 0.95)];
  const smapeCP = scP / cntP;
  const smapeYG = syG / testPts.length;
  const leakPPct = (leakP / cntP) * 100;
  const bfBloqPct = (Math.max(blocked, backfaceBad) / cand.probes.length) * 100;
  const outPct = (outsideOmega / cand.probes.length) * 100;
  const w = PLACEMENT_BENCH_SPEC.weights;

  const J =
    smapeYP * w.smapeYP +
    p95YP * w.p95YP +
    smapeCP * w.smapeCP +
    smapeYG * w.smapeYG +
    leakPPct * w.leakP +
    bfBloqPct * w.bfBloq +
    outPct * w.outOmega +
    pop95 * w.pop95 +
    popMax * w.popMax;

  return {
    name: cand.name,
    vram: cand.vramKib,
    SMAPE_Y: +smapeYP.toFixed(1),
    P95_Y: +p95YP.toFixed(1),
    SMAPE_C: +smapeCP.toFixed(1),
    LeakP: +leakPPct.toFixed(1),
    BF_Bloq: +bfBloqPct.toFixed(1),
    OutΩ: +outPct.toFixed(1),
    Pop95: +pop95.toFixed(2),
    PopMax: +popMax.toFixed(2),
    J_v2: +J.toFixed(1),
  };
}

const Z_PARAM_KEYS = Object.freeze({ zBase: 'baseW', zEdgeSig: 'edgeSig', zEdgeAmp: 'edgeAmp' });

function applyTrialParam(baseCfg, param, val) {
  const nextCfg = { ...baseCfg, zCfg: { ...baseCfg.zCfg } };
  const zKey = Z_PARAM_KEYS[param];
  if (zKey) nextCfg.zCfg[zKey] = val;
  else nextCfg[param] = val;
  return nextCfg;
}

function optimizeCurvilinear5x4(portals, boxes, pal, testPts, flightGT) {
  let bestCfg = {
    nx: GI_GRID_NX,
    ny: GI_GRID_NY,
    adaptiveZ: true,
    curvilinear: true,
    outerMult: GI_PLACEMENT_SPEC.defaultOuterMult,
    capHalfW: 24.0,
    clampInsideOmega: true,
    axisFollow: GI_PLACEMENT_SPEC.defaultAxisFollow,
    y0: GI_PLACEMENT_SPEC.defaultY0,
    y1Frac: GI_PLACEMENT_SPEC.defaultY1Frac,
    underDeckMargin: GI_PLACEMENT_SPEC.defaultUnderDeckMargin,
    yTop: CORRIDOR_BOUNDS.maxY,
    zCfg: {
      baseW: GI_PLACEMENT_SPEC.zBaseW,
      edgeSig: GI_PLACEMENT_SPEC.zEdgeSig,
      edgeAmp: GI_PLACEMENT_SPEC.zEdgeAmp,
      midAmp: GI_PLACEMENT_SPEC.zMidAmp,
      maxW: GI_PLACEMENT_SPEC.zMaxW,
    },
  };
  let bestRes = evaluateCandidate(makeCandidate('C7_OPT', portals, bestCfg), boxes, pal, testPts, flightGT);

  for (let pass = 0; pass < PLACEMENT_BENCH_SPEC.optPasses; pass++) {
    for (const [param, values] of PLACEMENT_BENCH_SPEC.optTrials) {
      for (const val of values) {
        const nextCfg = applyTrialParam(bestCfg, param, val);
        const res = evaluateCandidate(makeCandidate('C7_OPT', portals, nextCfg), boxes, pal, testPts, flightGT);
        if (res.J_v2 < bestRes.J_v2 - PLACEMENT_BENCH_SPEC.optMinImprovement) {
          bestRes = res;
          bestCfg = nextCfg;
        }
      }
    }
  }
  return { bestCfg, bestRes };
}

function main() {
  const jsonOut = process.argv.includes('--json');
  const cData = JSON.parse(fs.readFileSync(path.resolve('docs/data/st4d.constants.json'), 'utf8'));
  const tData = decodeSt4dTelemetryBinary(
    gunzipSync(fs.readFileSync(path.resolve('docs/public/data/st4d.telemetry.bin')))
  );
  const bindings = extractBindings(cData);
  const report = [];

  for (const run of tData.runs) {
    const frames = decodeTelemetryRun(run, tData.kindList, tData.obsKindList);
    const { boxes, portals, pal, flightPath } = extractPeriodicScene(frames, run.level, bindings);
    const testPts = sampleStratifiedTestPoints(boxes, portals, pal);
    const flightGT = flightPath.map((fp) => ({
      ...fp,
      gt: evalRgbCubeAndBackface(fp.x, fp.y, fp.z, boxes, pal).cube,
    }));

    const baseCandidates = [
      makeCandidate('C0: 4x3 droite [-22] unif (ancien)', portals, {
        nx: 4,
        ny: 3,
        halfW: 22,
        yLevels: [2.6, 9.5, 19.5],
        adaptiveZ: false,
        curvilinear: false,
      }),
      makeCandidate('C4: 5x3 curviligne sous-tablier', portals, {
        nx: GI_GRID_NX,
        ny: 3,
        adaptiveZ: true,
        curvilinear: true,
        outerMult: 1.4,
      }),
      makeCandidate('C6: 5x4 curviligne + yTop=20.5 + inΩ', portals, {
        nx: GI_GRID_NX,
        ny: GI_GRID_NY,
        adaptiveZ: true,
        curvilinear: true,
        outerMult: GI_PLACEMENT_SPEC.defaultOuterMult,
        capHalfW: 24.0,
        clampInsideOmega: true,
      }),
    ];

    const rows = baseCandidates.map((c) => evaluateCandidate(c, boxes, pal, testPts, flightGT));
    const { bestCfg, bestRes } = optimizeCurvilinear5x4(portals, boxes, pal, testPts, flightGT);
    rows.push(bestRes);
    const c8 = makeZeroBlockCandidate('C8_ZERO_BLOCK', portals, boxes, bestCfg);
    rows.push(evaluateCandidate(c8, boxes, pal, testPts, flightGT));
    const prodProfile = getGiProfileForLevel(run.level);
    const prodCand = makeZeroBlockCandidate('SSOT_PROD_PROFILE', portals, boxes, {
      ...prodProfile,
      nx: GI_GRID_NX,
      ny: GI_GRID_NY,
      adaptiveZ: true,
      curvilinear: true,
      clampInsideOmega: true,
    });
    rows.push(evaluateCandidate(prodCand, boxes, pal, testPts, flightGT));

    report.push({
      level: run.level,
      label: run.label,
      boxes: boxes.length,
      portals: portals.length,
      rows,
      bestCfg,
    });
    if (!jsonOut) {
      console.log(`\n=== ${run.label} (boxes=${boxes.length}, portals=${portals.length}) ===`);
      console.table(rows);
    }
  }
  if (jsonOut) console.log(JSON.stringify(report, null, 2));
}

main();
