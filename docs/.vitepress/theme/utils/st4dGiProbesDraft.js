import * as THREE from 'three';
import { ST4D_VIEW, projectPoint, getObstacleBoxes } from './st4dModel.js';

const { timeUnitsPerSecond: TS, hw: HW, hh: HH } = ST4D_VIEW;
const CORRIDOR_SPAN = 355.0;
const NZ = 32;
const Z_BINS = 256;
const PORTAL_KINDS = new Set(['oilrig', 'bridge', 'junglearch']);
const X_UNIT_COLS = [-1.0, -0.5, 0.0, 0.5, 1.0];

// C8_ZERO_BLOCK profiles per sector (bot-optimized J_v2 + per-slice pinch + minimal residual relocation)
const SECTOR_PROFILES = Object.freeze({
  oilrig: Object.freeze({
    outerMult: 1.48,
    capHalfW: 24.0,
    spineFollow: 0.5,
    y0: 4.5,
    y1Frac: 0.58,
    underDeckMargin: 1.4,
    yTop: 20.5,
    zCfg: { baseW: 0.55, edgeSig: 4.8, edgeAmp: 9.5, midAmp: 2.8, maxW: 9.0 },
  }),
  bridge: Object.freeze({
    outerMult: 1.38,
    capHalfW: 24.5,
    spineFollow: 1.0,
    y0: 4.5,
    y1Frac: 0.58,
    underDeckMargin: 2.0,
    yTop: 18.5,
    zCfg: { baseW: 0.18, edgeSig: 3.2, edgeAmp: 6.5, midAmp: 2.8, maxW: 9.0 },
  }),
  junglearch: Object.freeze({
    outerMult: 1.32,
    capHalfW: 22.0,
    spineFollow: 1.0,
    y0: 4.5,
    y1Frac: 0.65,
    underDeckMargin: 1.4,
    yTop: 18.5,
    zCfg: { baseW: 0.55, edgeSig: 3.2, edgeAmp: 6.5, midAmp: 2.8, maxW: 9.0 },
  }),
});

function wrapS(s) {
  return ((s % CORRIDOR_SPAN) + CORRIDOR_SPAN) % CORRIDOR_SPAN;
}

function periodicDelta(a, b) {
  let d = a - b;
  if (d > CORRIDOR_SPAN * 0.5) d -= CORRIDOR_SPAN;
  else if (d < -CORRIDOR_SPAN * 0.5) d += CORRIDOR_SPAN;
  return d;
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

function evalBoxEscape(x, y, s, boxes) {
  let minD = Infinity;
  let best = null;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const d = pointBoxSdf(x, y, s, b);
    if (d < minD) {
      minD = d;
      best = b;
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
    const dB = y - best.minY;
    const dT = best.maxY - y;
    const dBk = s - best.minS;
    const dFr = best.maxS - s;
    const m = Math.min(dL, dR, dT, dBk, dFr, best.minY > 2.0 ? dB : 999);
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

function extractPeriodicObstacles(p1Frames, bindings) {
  const s0 = p1Frames[0].scrollZ ?? 0;
  const sEnd = s0 + CORRIDOR_SPAN;
  const boxMap = new Map();
  const portalMap = new Map();

  for (const fr of p1Frames) {
    if ((fr.scrollZ ?? 0) > sEnd + 15) break;
    const fl = fr.floorY || 0;
    for (const o of fr.obstacles || []) {
      if (Math.abs(o.z) > (o.halfZ || 6) + 8) continue;
      const oS = wrapS((fr.scrollZ ?? 0) - o.z);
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
      for (const b of getObstacleBoxes(o, bindings)) {
        const bS = wrapS((fr.scrollZ ?? 0) - b.cz);
        const key = `${o.kind}:${b.part}:${Math.round(b.cx * 2)}:${Math.round((b.cy - fl) * 2)}:${Math.round(bS / 4)}`;
        if (!boxMap.has(key)) {
          boxMap.set(key, {
            minX: b.cx - b.hx,
            maxX: b.cx + b.hx,
            minY: b.cy - fl - b.hy,
            maxY: b.cy - fl + b.hy,
            sCenter: bS,
            hz: b.hz,
          });
        }
      }
    }
  }

  const boxes = [];
  for (const b of boxMap.values()) {
    const minS = b.sCenter - b.hz;
    const maxS = b.sCenter + b.hz;
    boxes.push({ minX: b.minX, maxX: b.maxX, minY: b.minY, maxY: b.maxY, minS, maxS });
    if (minS < 50)
      boxes.push({
        minX: b.minX,
        maxX: b.maxX,
        minY: b.minY,
        maxY: b.maxY,
        minS: minS + CORRIDOR_SPAN,
        maxS: maxS + CORRIDOR_SPAN,
      });
    if (maxS > CORRIDOR_SPAN - 50)
      boxes.push({
        minX: b.minX,
        maxX: b.maxX,
        minY: b.minY,
        maxY: b.maxY,
        minS: minS - CORRIDOR_SPAN,
        maxS: maxS - CORRIDOR_SPAN,
      });
  }
  const portals = [...portalMap.values()].sort((a, b) => a.s - b.s);
  return { boxes, portals };
}

function buildAdaptiveSPhases(portals, zCfg) {
  const w = new Float32Array(Z_BINS);
  w.fill(zCfg.baseW);
  const addG = (c, sig, amp) => {
    const inv = 0.5 / (sig * sig);
    for (let i = 0; i < Z_BINS; i++) {
      const s = ((i + 0.5) / Z_BINS) * CORRIDOR_SPAN;
      const ds = periodicDelta(s, c);
      if (Math.abs(ds) < sig * 3.5) w[i] += amp * Math.exp(-ds * ds * inv);
    }
  };
  for (const p of portals) {
    addG(wrapS(p.s - p.halfZ), zCfg.edgeSig, zCfg.edgeAmp);
    addG(wrapS(p.s + p.halfZ), zCfg.edgeSig, zCfg.edgeAmp);
    addG(p.s, Math.max(3.0, p.halfZ * 0.7), zCfg.midAmp);
  }
  for (let i = 0; i < Z_BINS; i++) if (w[i] > zCfg.maxW) w[i] = zCfg.maxW;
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

function evalPortalSpine(portals, s) {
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

function buildCanonicalPeriodProbes(portals, boxes, prof) {
  const sPhases = buildAdaptiveSPhases(portals, prof.zCfg);
  const nx = X_UNIT_COLS.length;
  const ny = 4;
  const periodProbes = [];

  for (let iz = 0; iz < NZ; iz++) {
    const s = sPhases[iz];
    const sp = evalPortalSpine(portals, s);
    const baseHalfW = Math.min(prof.outerMult * sp.spanX, prof.capHalfW);
    const maxCx0 = Math.max(0, 26 - baseHalfW);
    const baseCx = Math.min(maxCx0, Math.max(-maxCx0, sp.cx * prof.spineFollow));
    const y1 = sp.deckY * prof.y1Frac;
    const y2 = Math.max(y1 + 1.5, sp.deckY - prof.underDeckMargin);
    const yLvls = [prof.y0, y1, y2, prof.yTop];

    const countBad = (cx, hw) => {
      let bad = 0;
      let minClear = Infinity;
      for (let ix = 0; ix < nx; ix++) {
        const px = cx + X_UNIT_COLS[ix] * hw;
        for (let iy = 0; iy < ny; iy++) {
          const d = minSdf(px, yLvls[iy], s, boxes);
          if (d < 0.35) bad++;
          if (d < minClear) minClear = d;
        }
      }
      return { bad, minClear };
    };

    let bestCx = baseCx;
    let bestHw = baseHalfW;
    let bestScore = countBad(baseCx, baseHalfW);
    if (bestScore.bad > 0) {
      for (const dh of [0, -1.5, -3.0, -4.5, 1.5]) {
        const hw = Math.min(25.0, Math.max(14.0, baseHalfW + dh));
        const mCx = Math.max(0, 26 - hw);
        for (const dcx of [0, -1.5, 1.5, -3.0, 3.0]) {
          const cx = Math.min(mCx, Math.max(-mCx, baseCx + dcx));
          const sc = countBad(cx, hw);
          if (sc.bad < bestScore.bad || (sc.bad === bestScore.bad && sc.minClear > bestScore.minClear + 0.1)) {
            bestScore = sc;
            bestCx = cx;
            bestHw = hw;
          }
        }
      }
    }

    for (let ix = 0; ix < nx; ix++) {
      const gx = bestCx + X_UNIT_COLS[ix] * bestHw;
      for (let iy = 0; iy < ny; iy++) {
        const gy = yLvls[iy];
        let x = gx;
        let y = gy;
        let ps = s;
        let relocated = false;
        if (minSdf(x, y, ps, boxes) < 0.35) {
          for (let it = 0; it < 3; it++) {
            const esc = evalBoxEscape(x, y, ps, boxes);
            if (!esc.moved) break;
            x = esc.x;
            y = esc.y;
            ps = esc.s;
            relocated = true;
            if (esc.minD >= 0.65) break;
          }
        }
        const finalD = minSdf(x, y, ps, boxes);
        periodProbes.push({
          iz,
          ix,
          iy,
          x,
          y,
          s: ps,
          gx,
          gy,
          gs: s,
          relocated,
          blocked: finalD <= 0.15,
          near: finalD > 0.15 && finalD < 1.0,
        });
      }
    }
  }
  return periodProbes;
}

function scrollToTimeAndFrame(p1Frames, targetS) {
  let lo = 0;
  let hi = p1Frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((p1Frames[mid].scrollZ ?? 0) < targetS) lo = mid + 1;
    else hi = mid;
  }
  const i1 = Math.min(p1Frames.length - 1, Math.max(1, lo));
  const f0 = p1Frames[i1 - 1];
  const f1 = p1Frames[i1];
  const s0 = f0.scrollZ ?? 0;
  const s1 = f1.scrollZ ?? s0;
  const u = s1 > s0 ? Math.min(1, Math.max(0, (targetS - s0) / (s1 - s0))) : 0;
  return {
    t: f0.t + (f1.t - f0.t) * u,
    floorY: (f0.floorY || 0) + ((f1.floorY || 0) - (f0.floorY || 0)) * u,
    fr: u < 0.5 ? f0 : f1,
  };
}

function addLineSegments(group, verts, colorHex, opacity, clipPlanes, applyAbDimming, abUniforms) {
  if (verts.length < 6) return;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  const mat = applyAbDimming(
    new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity,
      depthWrite: false,
      clippingPlanes: clipPlanes,
    }),
    abUniforms
  );
  group.add(new THREE.LineSegments(geo, mat));
}

/**
 * Builds the C8_ZERO_BLOCK 5×4×32 volumetric GI probe lattice inside Ω (S1, S2, S3):
 * - Exact 32 adaptive Z slices + per-slice (cx, halfW) pinch + minimal SDF relocation (0% blocked)
 * - Returns per-period probe type counts for direct verification in the ST4D sidebar
 */
export function buildGiProbesDraftLayer({
  frames,
  repere,
  bindings,
  clipPlanes,
  abUniforms = null,
  applyAbDimming,
}) {
  const group = new THREE.Group();
  group.name = 'giProbes';
  const counts = { total: 0, spine: 0, inner: 0, outer: 0, top: 0, relocated: 0, near: 0, blocked: 0 };

  const p1Frames = frames.filter((f) => f.phase === 1);
  if (p1Frames.length < 2) return { group, counts };

  const { boxes, portals } = extractPeriodicObstacles(p1Frames, bindings);
  const prof = SECTOR_PROFILES[portals[0]?.kind] || SECTOR_PROFILES.bridge;
  const periodProbes = buildCanonicalPeriodProbes(portals, boxes, prof);

  // Tally canonical 1-period (355m = 640 probes) type breakdown
  counts.total = periodProbes.length;
  for (const pr of periodProbes) {
    if (pr.blocked) counts.blocked++;
    else if (pr.relocated) counts.relocated++;
    else if (pr.ix === 2 && pr.iy === 1) counts.spine++;
    else if (pr.iy === 3) counts.top++;
    else if (pr.ix === 0 || pr.ix === 4) counts.outer++;
    else counts.inner++;
    if (!pr.blocked && pr.near) counts.near++;
  }

  const sMin = p1Frames[0].scrollZ ?? 0;
  const sMax = p1Frames[p1Frames.length - 1].scrollZ ?? sMin;
  const minCycle = Math.floor(sMin / CORRIDOR_SPAN);
  const maxCycle = Math.floor(sMax / CORRIDOR_SPAN);

  const rendered = [];
  const spineVerts = [];
  const innerVerts = [];
  const outerVerts = [];
  const topVerts = [];
  const relocVerts = [];
  const prevPts = new Map();

  for (let cyc = minCycle; cyc <= maxCycle; cyc++) {
    for (let i = 0; i < periodProbes.length; i++) {
      const pr = periodProbes[i];
      const absS = cyc * CORRIDOR_SPAN + pr.s;
      if (absS < sMin || absS > sMax) continue;
      const sample = scrollToTimeAndFrame(p1Frames, absS);
      const p = projectPoint(pr.x, sample.floorY + pr.y, 0, sample.fr, repere, bindings);
      if (!p) continue;
      const wx = p.nx * HW;
      const wy = p.ny * HH;
      const wz = sample.t * TS;

      const isSpine = pr.ix === 2 && pr.iy === 1;
      const isTop = pr.iy === 3;
      const isOuter = pr.ix === 0 || pr.ix === 4;

      let color = isTop ? 0xc084fc : isOuter ? 0x22d3ee : 0x4ade80;
      let r = 0.28;
      if (isSpine) {
        color = 0xfde047;
        r = 0.42;
      }
      if (pr.relocated) {
        color = 0xf97316;
        r = 0.44;
        const absGs = cyc * CORRIDOR_SPAN + pr.gs;
        if (absGs >= sMin && absGs <= sMax) {
          const gSample = scrollToTimeAndFrame(p1Frames, absGs);
          const gp = projectPoint(pr.gx, gSample.floorY + pr.gy, 0, gSample.fr, repere, bindings);
          if (gp) relocVerts.push(gp.nx * HW, gp.ny * HH, gSample.t * TS, wx, wy, wz);
        }
      }
      if (pr.blocked) {
        color = 0xef4444;
        r = 0.54;
      }
      rendered.push({ wx, wy, wz, r, color });

      const key = `${pr.ix}:${pr.iy}`;
      const prev = prevPts.get(key);
      if (prev) {
        const dst = isSpine ? spineVerts : isTop ? topVerts : isOuter ? outerVerts : innerVerts;
        dst.push(prev[0], prev[1], prev[2], wx, wy, wz);
      }
      prevPts.set(key, [wx, wy, wz]);
    }
  }

  if (rendered.length) {
    const geo = new THREE.SphereGeometry(1, 10, 8);
    const mat = applyAbDimming(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.3,
        metalness: 0.1,
        emissive: 0x111827,
        emissiveIntensity: 0.4,
        clippingPlanes: clipPlanes,
      }),
      abUniforms
    );
    const inst = new THREE.InstancedMesh(geo, mat, rendered.length);
    const m4 = new THREE.Matrix4();
    const c = new THREE.Color();
    for (let i = 0; i < rendered.length; i++) {
      const pr = rendered[i];
      m4.makeScale(pr.r, pr.r, pr.r);
      m4.setPosition(pr.wx, pr.wy, pr.wz);
      inst.setMatrixAt(i, m4);
      inst.setColorAt(i, c.setHex(pr.color));
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    group.add(inst);
  }

  addLineSegments(group, spineVerts, 0xfde047, 0.85, clipPlanes, applyAbDimming, abUniforms);
  addLineSegments(group, innerVerts, 0x4ade80, 0.22, clipPlanes, applyAbDimming, abUniforms);
  addLineSegments(group, outerVerts, 0x22d3ee, 0.18, clipPlanes, applyAbDimming, abUniforms);
  addLineSegments(group, topVerts, 0xc084fc, 0.16, clipPlanes, applyAbDimming, abUniforms);
  addLineSegments(group, relocVerts, 0xf97316, 0.95, clipPlanes, applyAbDimming, abUniforms);

  return { group, counts };
}
