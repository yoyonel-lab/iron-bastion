#!/usr/bin/env node
/**
 * Reproducible headless benchmark & offline optimizer for Precomputed GI Probe Placement
 * (`task gi:bench:placement`) across Sectors 01, 02, and 03 inside maneuver space Ω.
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

const CORRIDOR_SPAN = 355.0;
const NZ = 32;
const Z_BINS = 256;
const PORTAL_KINDS = new Set(['oilrig', 'bridge', 'junglearch']);

const SUN_RAW = [-0.58, 0.19, -0.79];
const SUN_LEN = Math.hypot(...SUN_RAW);
const SUN_DIR = SUN_RAW.map((v) => v / SUN_LEN);

const BIOME_LIGHT = Object.freeze({
  1: {
    skyH: [0.62, 0.74, 0.88],
    skyZ: [0.26, 0.56, 0.96],
    sun: [1.5, 1.05, 0.55],
    waterLit: [0.14, 0.5, 0.74],
    waterSh: [0.05, 0.18, 0.28],
    boxAlb: {
      oilrig: [0.5, 0.44, 0.32],
      bastion: [0.36, 0.43, 0.52],
      seastack: [0.34, 0.4, 0.46],
      default: [0.42, 0.46, 0.52],
    },
  },
  2: {
    skyH: [0.88, 0.62, 0.42],
    skyZ: [0.3, 0.56, 0.9],
    sun: [1.7, 0.95, 0.44],
    waterLit: [0.64, 0.32, 0.15],
    waterSh: [0.22, 0.11, 0.05],
    boxAlb: {
      bridge: [0.36, 0.3, 0.24],
      butte: [0.74, 0.26, 0.1],
      boulder: [0.52, 0.24, 0.11],
      default: [0.68, 0.25, 0.09],
    },
  },
  3: {
    skyH: [0.52, 0.8, 0.92],
    skyZ: [0.2, 0.6, 0.96],
    sun: [1.54, 1.26, 0.72],
    waterLit: [0.12, 0.54, 0.34],
    waterSh: [0.04, 0.2, 0.13],
    boxAlb: {
      junglearch: [0.28, 0.48, 0.2],
      carbet: [0.56, 0.34, 0.14],
      islet: [0.2, 0.56, 0.16],
      snag: [0.48, 0.44, 0.36],
      raft: [0.46, 0.3, 0.14],
      default: [0.22, 0.52, 0.18],
    },
  },
});

const PROBE_DIRS = (() => {
  const dirs = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const n = 32;
  for (let i = 0; i < n; i++) {
    const y = 1 - ((i + 0.5) / n) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = i * golden;
    dirs.push([Math.cos(phi) * r, y, Math.sin(phi) * r]);
  }
  return dirs;
})();

function wrapS(s) {
  return ((s % CORRIDOR_SPAN) + CORRIDOR_SPAN) % CORRIDOR_SPAN;
}

function periodicDelta(a, b) {
  let d = a - b;
  if (d > CORRIDOR_SPAN * 0.5) d -= CORRIDOR_SPAN;
  else if (d < -CORRIDOR_SPAN * 0.5) d += CORRIDOR_SPAN;
  return d;
}

function rgbToYCoCg(r, g, b) {
  const co = r - b;
  const tmp = b + co * 0.5;
  const cg = g - tmp;
  return [tmp + cg * 0.5, co, cg];
}

function appendPeriodicBox(boxes, b) {
  const minS = b.sCenter - b.hz;
  const maxS = b.sCenter + b.hz;
  boxes.push({ minX: b.minX, maxX: b.maxX, minY: b.minY, maxY: b.maxY, minS, maxS, alb: b.alb });
  if (minS < 50) {
    boxes.push({
      minX: b.minX,
      maxX: b.maxX,
      minY: b.minY,
      maxY: b.maxY,
      minS: minS + CORRIDOR_SPAN,
      maxS: maxS + CORRIDOR_SPAN,
      alb: b.alb,
    });
  }
  if (maxS > CORRIDOR_SPAN - 50) {
    boxes.push({
      minX: b.minX,
      maxX: b.maxX,
      minY: b.minY,
      maxY: b.maxY,
      minS: minS - CORRIDOR_SPAN,
      maxS: maxS - CORRIDOR_SPAN,
      alb: b.alb,
    });
  }
}

function recordFrameObstacles(fr, bindings, pal, boxMap, portalMap) {
  const fl = fr.floorY || 0;
  for (const o of fr.obstacles || []) {
    if (Math.abs(o.z) > (o.halfZ || 6) + 8) continue;
    const oS = wrapS(fr.scrollZ - o.z);
    if (PORTAL_KINDS.has(o.kind)) {
      const pk = `${o.kind}:${Math.round(o.x)}:${Math.round(oS / 8)}`;
      if (!portalMap.has(pk)) {
        portalMap.set(pk, {
          kind: o.kind,
          x: o.x,
          s: oS,
          halfZ: o.halfZ || 4.0,
          deckY: o.deckY || 14.5,
          spanX: o.spanX || 14.0,
        });
      }
    }
    const alb = pal.boxAlb[o.kind] || pal.boxAlb.default;
    for (const b of getObstacleBoxes(o, bindings)) {
      const bS = wrapS(fr.scrollZ - b.cz);
      const key = `${o.kind}:${b.part}:${Math.round(b.cx * 2)}:${Math.round((b.cy - fl) * 2)}:${Math.round(bS / 4)}`;
      if (!boxMap.has(key)) {
        boxMap.set(key, {
          minX: b.cx - b.hx,
          maxX: b.cx + b.hx,
          minY: b.cy - fl - b.hy,
          maxY: b.cy - fl + b.hy,
          sCenter: bS,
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
  const portals = [...portalMap.values()].sort((a, b) => a.s - b.s);

  const flightPath = [];
  for (const fr of p1) {
    if (fr.scrollZ > s0 + CORRIDOR_SPAN * 1.25) break;
    flightPath.push({
      t: fr.t,
      x: fr.ship.x,
      y: Math.max(2.2, Math.min(20.5, fr.ship.y - (fr.floorY || 0))),
      s: wrapS(fr.scrollZ),
    });
  }
  return { boxes, portals, pal, flightPath };
}

function pointBoxSdf(x, y, s, b) {
  const dx = Math.max(b.minX - x, 0, x - b.maxX);
  const dy = Math.max(b.minY - y, 0, y - b.maxY);
  const ds = Math.max(b.minS - s, 0, s - b.maxS);
  if (dx === 0 && dy === 0 && ds === 0) {
    return -Math.min(x - b.minX, b.maxX - x, y - b.minY, b.maxY - y, s - b.minS, b.maxS - s);
  }
  return Math.hypot(dx, dy, ds);
}

function minSdf(x, y, s, boxes) {
  let d = Infinity;
  for (let i = 0; i < boxes.length; i++) {
    const bd = pointBoxSdf(x, y, s, boxes[i]);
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
    ns: axis === 2 ? sign : 0,
    backface,
  };
}

function rayBoxHit(ox, oy, os, dx, dy, ds, maxT, b) {
  const inside = ox > b.minX && ox < b.maxX && oy > b.minY && oy < b.maxY && os > b.minS && os < b.maxS;
  const st = { tmin: 0.01, tmax: maxT, enterAxis: -1, enterSign: 0, exitAxis: -1, exitSign: 0 };
  if (!updateSlab(ox, dx, b.minX, b.maxX, 0, st)) return null;
  if (!updateSlab(oy, dy, b.minY, b.maxY, 1, st)) return null;
  if (!updateSlab(os, ds, b.minS, b.maxS, 2, st)) return null;

  if (inside) {
    return st.exitAxis >= 0 && st.tmax > 0.01 ? makeAxisHit(st.tmax, st.exitAxis, st.exitSign, true) : null;
  }
  return st.enterAxis >= 0 ? makeAxisHit(st.tmin, st.enterAxis, st.enterSign, false) : null;
}

function anyHit(ox, oy, os, dx, dy, ds, maxT, boxes) {
  for (let i = 0; i < boxes.length; i++) {
    if (rayBoxHit(ox, oy, os, dx, dy, ds, maxT, boxes[i])) return true;
  }
  return false;
}

function segmentOccluded(ax, ay, as, bx, by, bs, boxes) {
  const ds = periodicDelta(bs, as);
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy, ds);
  if (len < 0.05) return false;
  return anyHit(ax, ay, as, dx / len, dy / len, ds / len, len - 0.02, boxes);
}

function findNearestBoxHit(x, y, s, dx, dy, ds, maxT, boxes) {
  let bestT = maxT;
  let bestHit = null;
  let bestBox = null;
  for (let k = 0; k < boxes.length; k++) {
    const h = rayBoxHit(x, y, s, dx, dy, ds, bestT, boxes[k]);
    if (h && h.t < bestT) {
      bestT = h.t;
      bestHit = h;
      bestBox = boxes[k];
    }
  }
  return { bestT, bestHit, bestBox };
}

function shadeBoxSurface(x, y, s, dx, dy, ds, hit, t, box, boxes, pal) {
  if (hit.backface) return { r: 0.02, g: 0.02, b: 0.02, backface: true };
  const hx = x + dx * t + hit.nx * 0.2;
  const hy = y + dy * t + hit.ny * 0.2;
  const hs = s + ds * t + hit.ns * 0.2;
  const ndl = Math.max(0, hit.nx * SUN_DIR[0] + hit.ny * SUN_DIR[1] + hit.ns * -SUN_DIR[2]);
  const sh = ndl > 0.02 ? anyHit(hx, hy, hs, SUN_DIR[0], SUN_DIR[1], -SUN_DIR[2], 46.0, boxes) : true;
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

function shadeRay(x, y, s, dx, dy, ds, boxes, pal) {
  const { bestT, bestHit, bestBox } = findNearestBoxHit(x, y, s, dx, dy, ds, 52.0, boxes);

  if (dy < -0.02) {
    const tg = -y / dy;
    if (tg > 0.05 && tg < bestT) {
      const sh = anyHit(x + dx * tg, 0.25, s + ds * tg, SUN_DIR[0], SUN_DIR[1], -SUN_DIR[2], 46.0, boxes);
      const wc = sh ? pal.waterSh : pal.waterLit;
      return { r: wc[0], g: wc[1], b: wc[2], backface: false };
    }
  }

  if (bestHit) return shadeBoxSurface(x, y, s, dx, dy, ds, bestHit, bestT, bestBox, boxes, pal);

  const t = Math.sqrt(Math.max(0, Math.min(1, dy)));
  return {
    r: pal.skyH[0] + (pal.skyZ[0] - pal.skyH[0]) * t,
    g: pal.skyH[1] + (pal.skyZ[1] - pal.skyH[1]) * t,
    b: pal.skyH[2] + (pal.skyZ[2] - pal.skyH[2]) * t,
    backface: false,
  };
}

function evalRgbCubeAndBackface(x, y, s, boxes, pal) {
  const sum = new Float64Array(18);
  const wArr = new Float64Array(6);
  let backHits = 0;

  for (let i = 0; i < PROBE_DIRS.length; i++) {
    const [dx, dy, ds] = PROBE_DIRS[i];
    const sh = shadeRay(x, y, s, dx, dy, ds, boxes, pal);
    if (sh.backface) backHits++;

    const faces = [
      [dx >= 0 ? 0 : 1, dx * dx],
      [dy >= 0 ? 2 : 3, dy * dy],
      [ds >= 0 ? 4 : 5, ds * ds],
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

function buildAdaptiveSPhases(portals, zCfg = {}) {
  const w = new Float32Array(Z_BINS);
  w.fill(zCfg.baseW ?? 0.32);
  const edgeSig = zCfg.edgeSig ?? 3.2;
  const edgeAmp = zCfg.edgeAmp ?? 6.5;
  const midAmp = zCfg.midAmp ?? 2.8;
  const maxW = zCfg.maxW ?? 9.0;

  const addG = (c, sig, amp) => {
    const inv = 0.5 / (sig * sig);
    for (let i = 0; i < Z_BINS; i++) {
      const s = ((i + 0.5) / Z_BINS) * CORRIDOR_SPAN;
      const ds = periodicDelta(s, c);
      if (Math.abs(ds) < sig * 3.5) w[i] += amp * Math.exp(-ds * ds * inv);
    }
  };
  for (const p of portals) {
    addG(wrapS(p.s - p.halfZ), edgeSig, edgeAmp);
    addG(wrapS(p.s + p.halfZ), edgeSig, edgeAmp);
    addG(p.s, Math.max(3.0, p.halfZ * 0.7), midAmp);
  }
  for (let i = 0; i < Z_BINS; i++) if (w[i] > maxW) w[i] = maxW;

  const cdf = new Float64Array(Z_BINS + 1);
  for (let i = 0; i < Z_BINS; i++) cdf[i + 1] = cdf[i] + w[i];
  const tot = cdf[Z_BINS] || 1;
  for (let i = 0; i <= Z_BINS; i++) cdf[i] /= tot;

  const edges = new Float32Array(NZ + 1);
  edges[0] = 0;
  edges[NZ] = CORRIDOR_SPAN;
  let cur = 0;
  for (let k = 1; k < NZ; k++) {
    const tgt = k / NZ;
    while (cur < Z_BINS - 1 && cdf[cur + 1] < tgt) cur++;
    const seg = Math.max(1e-9, cdf[cur + 1] - cdf[cur]);
    edges[k] = ((cur + Math.min(1, Math.max(0, (tgt - cdf[cur]) / seg))) / Z_BINS) * CORRIDOR_SPAN;
  }
  const phases = [];
  for (let iz = 0; iz < NZ; iz++) phases.push(0.5 * (edges[iz] + edges[iz + 1]));
  return phases;
}

function evalPortalAxis(portals, s) {
  if (!portals.length) return { cx: 0, deckY: 14.5, spanX: 15.0 };
  const n = portals.length;
  let idx = n - 1;
  for (let i = 0; i < n; i++) if (portals[i].s <= s) idx = i;
  const a = portals[idx];
  const b = portals[(idx + 1) % n];
  const aEnd = a.s + a.halfZ + 2.5;
  let bStart = b.s - b.halfZ - 2.5;
  let sWork = s;
  if (idx === n - 1) {
    bStart += CORRIDOR_SPAN;
    if (sWork < a.s) sWork += CORRIDOR_SPAN;
  }
  if (sWork <= aEnd) return { cx: a.x, deckY: a.deckY, spanX: a.spanX };
  if (sWork >= bStart) return { cx: b.x, deckY: b.deckY, spanX: b.spanX };
  const u = Math.min(1, Math.max(0, (sWork - aEnd) / Math.max(1, bStart - aEnd)));
  const sm = u * u * (3 - 2 * u);
  return {
    cx: a.x + (b.x - a.x) * sm,
    deckY: a.deckY + (b.deckY - a.deckY) * sm,
    spanX: a.spanX + (b.spanX - a.spanX) * sm,
  };
}

function buildTrilinearLocator(sPhases, sliceGrids, nx, ny) {
  const nz = sPhases.length;
  const idx = (iz, ix, iy) => (iz * nx + ix) * ny + iy;

  return (x, y, s) => {
    let iz0 = nz - 1;
    for (let i = 0; i < nz; i++) if (sPhases[i] <= s) iz0 = i;
    const iz1 = (iz0 + 1) % nz;
    const s0 = sPhases[iz0];
    let s1 = sPhases[iz1];
    let sw = s;
    if (iz1 === 0) {
      s1 += CORRIDOR_SPAN;
      if (sw < s0) sw += CORRIDOR_SPAN;
    }
    const tz = Math.min(1, Math.max(0, (sw - s0) / Math.max(1e-4, s1 - s0)));

    const g0 = sliceGrids[iz0];
    const g1 = sliceGrids[iz1];
    const cx = g0.cx + (g1.cx - g0.cx) * tz;
    const halfW = g0.halfW + (g1.halfW - g0.halfW) * tz;
    const fx = Math.min(1, Math.max(0, (x - (cx - halfW)) / (2 * halfW))) * (nx - 1);
    const ix0 = Math.min(nx - 1, Math.floor(fx));
    const ix1 = Math.min(nx - 1, ix0 + 1);
    const tx = fx - ix0;

    let iy0 = 0;
    let iy1 = 0;
    let ty = 0;
    const yLo = g0.yLvls[0] + (g1.yLvls[0] - g0.yLvls[0]) * tz;
    const yHi = g0.yLvls[ny - 1] + (g1.yLvls[ny - 1] - g0.yLvls[ny - 1]) * tz;
    if (y >= yHi) {
      iy0 = ny - 1;
      iy1 = ny - 1;
    } else if (y > yLo) {
      for (let j = 0; j < ny - 1; j++) {
        const ya = g0.yLvls[j] + (g1.yLvls[j] - g0.yLvls[j]) * tz;
        const yb = g0.yLvls[j + 1] + (g1.yLvls[j + 1] - g0.yLvls[j + 1]) * tz;
        if (y <= yb) {
          iy0 = j;
          iy1 = j + 1;
          ty = (y - ya) / Math.max(1e-4, yb - ya);
          break;
        }
      }
    }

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

function makeSliceGridFromCfg(portals, s, cfg) {
  if (!cfg.curvilinear) return { cx: 0, halfW: cfg.halfW, yLvls: cfg.yLevels };
  const sp = evalPortalAxis(portals, s);
  const rawHalfW = (cfg.outerMult ?? 1.38) * sp.spanX;
  const halfW = cfg.capHalfW ? Math.min(rawHalfW, cfg.capHalfW) : rawHalfW;
  const maxCx = cfg.clampInsideOmega ? Math.max(0, 26 - halfW) : 26;
  const cx = Math.min(maxCx, Math.max(-maxCx, sp.cx * (cfg.axisFollow ?? 1.0)));
  const y0 = cfg.y0 ?? 2.8;
  const y1 = sp.deckY * (cfg.y1Frac ?? 0.5);
  const y2 = Math.max(y1 + 1.5, sp.deckY - (cfg.underDeckMargin ?? 2.4));
  const yLvls = cfg.ny === 4 ? [y0, y1, y2, cfg.yTop ?? 20.5] : [y0, y1, y2];
  return { cx, halfW, yLvls };
}

function makeCandidate(name, portals, cfg) {
  const sPhases = cfg.adaptiveZ
    ? buildAdaptiveSPhases(portals, cfg.zCfg)
    : Array.from({ length: NZ }, (_, i) => ((i + 0.5) / NZ) * CORRIDOR_SPAN);
  const sliceGrids = sPhases.map((s) => makeSliceGridFromCfg(portals, s, cfg));
  const probes = [];
  for (let iz = 0; iz < NZ; iz++) {
    const g = sliceGrids[iz];
    for (let ix = 0; ix < cfg.nx; ix++) {
      const x = g.cx + ((ix / (cfg.nx - 1)) * 2 - 1) * g.halfW;
      for (let iy = 0; iy < cfg.ny; iy++) {
        probes.push({ iz, ix, iy, x, y: g.yLvls[iy], s: sPhases[iz] });
      }
    }
  }
  return {
    name,
    nx: cfg.nx,
    ny: cfg.ny,
    nz: NZ,
    vramKib: +((cfg.nx * cfg.ny * NZ * 6 * 8) / 1024 + (cfg.adaptiveZ || cfg.curvilinear ? 2.0 : 0)).toFixed(1),
    probes,
    locate: buildTrilinearLocator(sPhases, sliceGrids, cfg.nx, cfg.ny),
  };
}

function evalBoxEscape(x, y, s, boxes) {
  let minD = Infinity;
  let best = null;
  for (let i = 0; i < boxes.length; i++) {
    const d = pointBoxSdf(x, y, s, boxes[i]);
    if (d < minD) {
      minD = d;
      best = boxes[i];
    }
  }
  if (!best || minD >= 0.7) return { x, y, s, moved: false, minD };
  let nx = 0;
  let ny = 0;
  let ns = 0;
  if (minD > 1e-5) {
    const cx = Math.min(best.maxX, Math.max(best.minX, x));
    const cy = Math.min(best.maxY, Math.max(best.minY, y));
    const cs = Math.min(best.maxS, Math.max(best.minS, s));
    const l = Math.hypot(x - cx, y - cy, s - cs) || 1;
    nx = (x - cx) / l;
    ny = (y - cy) / l;
    ns = (s - cs) / l;
  } else {
    const dL = x - best.minX;
    const dR = best.maxX - x;
    const dB = best.minY > 2.0 ? y - best.minY : 999;
    const dT = best.maxY - y;
    const dBk = s - best.minS;
    const dFr = best.maxS - s;
    const m = Math.min(dL, dR, dB, dT, dBk, dFr);
    if (m === dL) nx = -1;
    else if (m === dR) nx = 1;
    else if (m === dT) ny = 1;
    else if (m === dB) ny = -1;
    else if (m === dBk) ns = -1;
    else ns = 1;
  }
  const push = Math.min(2.6, 0.75 - minD);
  const rx = Math.min(25.8, Math.max(-25.8, x + nx * push));
  const ry = Math.min(20.5, Math.max(2.2, y + ny * push));
  const rs = wrapS(s + ns * push);
  return { x: rx, y: ry, s: rs, moved: true, minD: minSdf(rx, ry, rs, boxes) };
}

function pinchSliceGrid(g, s, nx, ny, boxes) {
  const countBad = (cx, hw) => {
    let bad = 0;
    let minClear = Infinity;
    for (let ix = 0; ix < nx; ix++) {
      const px = cx + ((ix / (nx - 1)) * 2 - 1) * hw;
      for (let iy = 0; iy < ny; iy++) {
        const d = minSdf(px, g.yLvls[iy], s, boxes);
        if (d < 0.35) bad++;
        if (d < minClear) minClear = d;
      }
    }
    return { bad, minClear };
  };

  let bestCx = g.cx;
  let bestHw = g.halfW;
  let bestSc = countBad(g.cx, g.halfW);
  if (bestSc.bad === 0) return g;

  for (const dh of [0, -1.5, -3.0, -4.5, 1.5]) {
    const hw = Math.min(25.0, Math.max(14.0, g.halfW + dh));
    const mCx = Math.max(0, 26 - hw);
    for (const dcx of [0, -1.5, 1.5, -3.0, 3.0]) {
      const cx = Math.min(mCx, Math.max(-mCx, g.cx + dcx));
      const sc = countBad(cx, hw);
      if (sc.bad < bestSc.bad || (sc.bad === bestSc.bad && sc.minClear > bestSc.minClear + 0.1)) {
        bestSc = sc;
        bestCx = cx;
        bestHw = hw;
      }
    }
  }
  return { cx: bestCx, halfW: bestHw, yLvls: g.yLvls };
}

function escapeProbeFromBoxes(gx, gy, gs, boxes) {
  let x = gx;
  let y = gy;
  let s = gs;
  let relocated = false;
  if (minSdf(x, y, s, boxes) >= 0.35) return { x, y, s, relocated };
  for (let it = 0; it < 3; it++) {
    const esc = evalBoxEscape(x, y, s, boxes);
    if (!esc.moved) break;
    x = esc.x;
    y = esc.y;
    s = esc.s;
    relocated = true;
    if (esc.minD >= 0.65) break;
  }
  return { x, y, s, relocated };
}

function makeZeroBlockCandidate(name, portals, boxes, baseCfg) {
  const sPhases = buildAdaptiveSPhases(portals, baseCfg.zCfg);
  const sliceGrids = sPhases.map((s) =>
    pinchSliceGrid(makeSliceGridFromCfg(portals, s, baseCfg), s, baseCfg.nx, baseCfg.ny, boxes)
  );
  const probes = [];
  let relocatedCount = 0;

  for (let iz = 0; iz < NZ; iz++) {
    const s = sPhases[iz];
    const g = sliceGrids[iz];
    for (let ix = 0; ix < baseCfg.nx; ix++) {
      const gx = g.cx + ((ix / (baseCfg.nx - 1)) * 2 - 1) * g.halfW;
      for (let iy = 0; iy < baseCfg.ny; iy++) {
        const res = escapeProbeFromBoxes(gx, g.yLvls[iy], s, boxes);
        if (res.relocated) relocatedCount++;
        probes.push({ iz, ix, iy, x: res.x, y: res.y, s: res.s });
      }
    }
  }

  return {
    name: `${name} (reloc=${relocatedCount})`,
    nx: baseCfg.nx,
    ny: baseCfg.ny,
    nz: NZ,
    vramKib: +((baseCfg.nx * baseCfg.ny * NZ * 6 * 8) / 1024 + 2.0).toFixed(1),
    probes,
    locate: buildTrilinearLocator(sPhases, sliceGrids, baseCfg.nx, baseCfg.ny),
    relocatedCount,
  };
}

function sampleStratifiedTestPoints(boxes, portals, pal) {
  const pts = [];
  let seed = 1337;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const isNearPortal = (s) => portals.some((p) => Math.abs(periodicDelta(s, p.s)) < p.halfZ + 12.0);
  let nP = 0;
  let nO = 0;
  let tries = 0;
  while ((nP < 250 || nO < 200) && tries < 30000) {
    tries++;
    const x = -26 + rand() * 52;
    const y = 2.2 + rand() * 18.3;
    const s = rand() * CORRIDOR_SPAN;
    if (minSdf(x, y, s, boxes) < 0.5) continue;
    const near = isNearPortal(s);
    if (near && nP >= 250) continue;
    if (!near && nO >= 200) continue;
    if (near) nP++;
    else nO++;
    pts.push({ x, y, s, near, gt: evalRgbCubeAndBackface(x, y, s, boxes, pal).cube });
  }
  return pts;
}

function cubeYCoCgSmape(pred18, gt18) {
  let sumY = 0;
  let sumC = 0;
  for (let f = 0; f < 6; f++) {
    const o = f * 3;
    const [py, pco, pcg] = rgbToYCoCg(pred18[o], pred18[o + 1], pred18[o + 2]);
    const [gy, gco, gcg] = rgbToYCoCg(gt18[o], gt18[o + 1], gt18[o + 2]);
    sumY += Math.abs(py - gy) / (Math.abs(py) + Math.abs(gy) + 0.04);
    sumC += Math.hypot(pco - gco, pcg - gcg) / (Math.hypot(pco, pcg) + Math.hypot(gco, gcg) + 0.06);
  }
  return { smapeY: (sumY / 6) * 100, smapeC: (sumC / 6) * 100 };
}

function cubeMeanLum(c18) {
  let s = 0;
  for (let f = 0; f < 6; f++) s += 0.2126 * c18[f * 3] + 0.7152 * c18[f * 3 + 1] + 0.0722 * c18[f * 3 + 2];
  return s / 6;
}

function evalTemporalPopping(cand, flightGT) {
  const pred = new Float32Array(18);
  const deltas = [];
  let prevErr = null;
  for (const fp of flightGT) {
    const neigh = cand.locate(fp.x, fp.y, fp.s);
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
    if (minSdf(pr.x, pr.y, pr.s, boxes) <= 0.15) blocked++;
    if (pr.x < -26.5 || pr.x > 26.5 || pr.y < 1.8 || pr.y > 20.8) outsideOmega++;
    const res = evalRgbCubeAndBackface(pr.x, pr.y, pr.s, boxes, pal);
    pr.cube = res.cube;
    if (res.backfaceRatio > 0.25) backfaceBad++;
  }
  return { blocked, backfaceBad, outsideOmega };
}

function evalTestPoint(pt, cand, boxes, pred) {
  const neigh = cand.locate(pt.x, pt.y, pt.s);
  pred.fill(0);
  let ptLeak = 0;
  for (let k = 0; k < 8; k++) {
    const [pi, alpha] = neigh[k];
    if (alpha <= 1e-5) continue;
    const pr = cand.probes[pi];
    for (let c = 0; c < 18; c++) pred[c] += pr.cube[c] * alpha;
    if (segmentOccluded(pt.x, pt.y, pt.s, pr.x, pr.y, pr.s, boxes)) ptLeak += alpha;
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

  const J =
    smapeYP * 1.4 +
    p95YP * 0.45 +
    smapeCP * 0.6 +
    smapeYG * 0.5 +
    leakPPct * 1.8 +
    bfBloqPct * 2.5 +
    outPct * 0.8 +
    pop95 * 1.5 +
    popMax * 0.4;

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

const Z_PARAM_KEYS = { zBase: 'baseW', zEdgeSig: 'edgeSig', zEdgeAmp: 'edgeAmp' };

function applyTrialParam(baseCfg, param, val) {
  const nextCfg = { ...baseCfg, zCfg: { ...baseCfg.zCfg } };
  const zKey = Z_PARAM_KEYS[param];
  if (zKey) nextCfg.zCfg[zKey] = val;
  else nextCfg[param] = val;
  return nextCfg;
}

function optimizeCurvilinear5x4(portals, boxes, pal, testPts, flightGT) {
  let bestCfg = {
    nx: 5,
    ny: 4,
    adaptiveZ: true,
    curvilinear: true,
    outerMult: 1.38,
    capHalfW: 24.0,
    clampInsideOmega: true,
    axisFollow: 1.0,
    y0: 2.8,
    y1Frac: 0.5,
    underDeckMargin: 2.4,
    yTop: 20.5,
    zCfg: { baseW: 0.32, edgeSig: 3.2, edgeAmp: 6.5, midAmp: 2.8, maxW: 9.0 },
  };
  let bestRes = evaluateCandidate(makeCandidate('C7_OPT', portals, bestCfg), boxes, pal, testPts, flightGT);

  const trials = [
    ['outerMult', [1.2, 1.32, 1.38, 1.48, 1.6]],
    ['capHalfW', [20.5, 22.0, 23.5, 24.5, 25.5]],
    ['axisFollow', [0.0, 0.5, 0.85, 1.0]],
    ['y0', [2.2, 2.8, 3.6, 4.5]],
    ['y1Frac', [0.42, 0.5, 0.58, 0.65]],
    ['underDeckMargin', [1.4, 2.0, 2.6, 3.4]],
    ['yTop', [18.5, 19.5, 20.5]],
    ['zBase', [0.18, 0.32, 0.55, 0.85]],
    ['zEdgeSig', [2.0, 3.2, 4.8]],
    ['zEdgeAmp', [3.5, 6.5, 9.5]],
  ];

  for (let pass = 0; pass < 2; pass++) {
    for (const [param, values] of trials) {
      for (const val of values) {
        const nextCfg = applyTrialParam(bestCfg, param, val);
        const res = evaluateCandidate(makeCandidate('C7_OPT', portals, nextCfg), boxes, pal, testPts, flightGT);
        if (res.J_v2 < bestRes.J_v2 - 0.05) {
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
      gt: evalRgbCubeAndBackface(fp.x, fp.y, fp.s, boxes, pal).cube,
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
        nx: 5,
        ny: 3,
        adaptiveZ: true,
        curvilinear: true,
        outerMult: 1.4,
      }),
      makeCandidate('C6: 5x4 curviligne + yTop=20.5 + inΩ', portals, {
        nx: 5,
        ny: 4,
        adaptiveZ: true,
        curvilinear: true,
        outerMult: 1.38,
        capHalfW: 24.0,
        clampInsideOmega: true,
      }),
    ];

    const rows = baseCandidates.map((c) => evaluateCandidate(c, boxes, pal, testPts, flightGT));
    const { bestCfg, bestRes } = optimizeCurvilinear5x4(portals, boxes, pal, testPts, flightGT);
    rows.push(bestRes);
    const c8 = makeZeroBlockCandidate('C8_ZERO_BLOCK', portals, boxes, bestCfg);
    rows.push(evaluateCandidate(c8, boxes, pal, testPts, flightGT));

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
