import { clamp, lerp } from './math.js';

export const GI_ZLUT_SIZE = 256;

export const GI_ADAPTIVE_DEFAULTS = Object.freeze({
  minClearance: 1.8,
  maxRelocateDist: 3.6,
  trappedClearance: 0.45,
  minProbeY: 1.8,
  maxProbeY: 22.0,
  offsetScaleM: 4.0,
});

/** Exact signed distance & outward unit escape normal from point `(px, py, pz)` to AABB `bx[i*9..+5]`. */
function evalBoxSdf(px, py, pz, bx, i, out) {
  const o = i * 9;
  const minX = bx[o];
  const maxX = bx[o + 1];
  const minY = bx[o + 2];
  const maxY = bx[o + 3];
  const minZ = bx[o + 4];
  const maxZ = bx[o + 5];

  const cx = clamp(px, minX, maxX);
  const cy = clamp(py, minY, maxY);
  const cz = clamp(pz, minZ, maxZ);
  const dx = px - cx;
  const dy = py - cy;
  const dz = pz - cz;
  const outDist = Math.hypot(dx, dy, dz);

  if (outDist > 1e-6) {
    out.dist = outDist;
    out.nx = dx / outDist;
    out.ny = dy / outDist;
    out.nz = dz / outDist;
    return;
  }

  // Strictly inside AABB: find shortest escape face
  const dL = px - minX;
  const dR = maxX - px;
  const dB = py - minY;
  const dT = maxY - py;
  const dBk = pz - minZ;
  const dFr = maxZ - pz;

  let best = dL;
  let nx = -1;
  let ny = 0;
  let nz = 0;
  if (dR < best) {
    best = dR;
    nx = 1;
    ny = 0;
    nz = 0;
  }
  if (dT < best) {
    best = dT;
    nx = 0;
    ny = 1;
    nz = 0;
  }
  if (dB < best && minY > 2.2) {
    best = dB;
    nx = 0;
    ny = -1;
    nz = 0;
  }
  if (dBk < best) {
    best = dBk;
    nx = 0;
    ny = 0;
    nz = -1;
  }
  if (dFr < best) {
    best = dFr;
    nx = 0;
    ny = 0;
    nz = 1;
  }
  out.dist = -best;
  out.nx = nx;
  out.ny = ny;
  out.nz = nz;
}

const _sdfScratch = { dist: 0, nx: 0, ny: 0, nz: 0 };

function findMinClearance(x, y, z, bx, localIdx, localCount, bestOut) {
  let minDist = Infinity;
  let bnx = 0;
  let bny = 1;
  let bnz = 0;
  for (let k = 0; k < localCount; k++) {
    evalBoxSdf(x, y, z, bx, localIdx[k], _sdfScratch);
    if (_sdfScratch.dist < minDist) {
      minDist = _sdfScratch.dist;
      bnx = _sdfScratch.nx;
      bny = _sdfScratch.ny;
      bnz = _sdfScratch.nz;
    }
  }
  bestOut.dist = minDist;
  bestOut.nx = bnx;
  bestOut.ny = bny;
  bestOut.nz = bnz;
}

/**
 * 3D SDF Probe Relocation (DDGI-style):
 * - Pushes probes out of solid geometry (`d <= 0`) AND away from near-contact surfaces (`d < minClearance`)
 * - Bounded displacement (`<= maxRelocateDist`) preserves WebGL2 trilinear lattice topology
 * - Flags deeply trapped probes (`clearance < trappedClearance`) for neighbor inpainting (0 black bleed)
 */
export function relocateProbeSdf3D(
  px,
  py,
  pz,
  bx,
  localIdx,
  localCount,
  gridSpec,
  outPos,
  cfg = GI_ADAPTIVE_DEFAULTS
) {
  let x = px;
  let y = py;
  let z = pz;
  const best = { dist: Infinity, nx: 0, ny: 1, nz: 0 };

  for (let pass = 0; pass < 4; pass++) {
    findMinClearance(x, y, z, bx, localIdx, localCount, best);
    if (best.dist >= cfg.minClearance) break;
    const push = cfg.minClearance - best.dist + 0.08;
    const nextX = clamp(x + best.nx * push, gridSpec.minX, gridSpec.maxX);
    const nextY = clamp(y + best.ny * push, cfg.minProbeY, cfg.maxProbeY);
    const nextZ = z + best.nz * push;
    const ox = nextX - px;
    const oy = nextY - py;
    const oz = nextZ - pz;
    const totalDisp = Math.hypot(ox, oy, oz);
    if (totalDisp > cfg.maxRelocateDist) {
      const s = cfg.maxRelocateDist / totalDisp;
      x = clamp(px + ox * s, gridSpec.minX, gridSpec.maxX);
      y = clamp(py + oy * s, cfg.minProbeY, cfg.maxProbeY);
      z = pz + oz * s;
    } else {
      x = nextX;
      y = nextY;
      z = nextZ;
    }
  }

  findMinClearance(x, y, z, bx, localIdx, localCount, best);
  outPos[0] = x;
  outPos[1] = y;
  outPos[2] = z;
  const disp = Math.hypot(x - px, y - py, z - pz);
  return {
    relocated: disp > 0.05,
    trapped: best.dist < cfg.trappedClearance,
    clearance: best.dist,
    disp,
  };
}

function accumulateValidNeighbors(f32, valid, ix, iy, iz, nx, ny, nz, faces, periodic, dst) {
  const dirs = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  let count = 0;
  dst.fill(0);
  for (let d = 0; d < dirs.length; d++) {
    const jx = ix + dirs[d][0];
    const jy = iy + dirs[d][1];
    let jz = iz + dirs[d][2];
    if (jx < 0 || jx >= nx || jy < 0 || jy >= ny) continue;
    if (periodic) {
      jz = ((jz % nz) + nz) % nz;
    } else if (jz < 0 || jz >= nz) {
      continue;
    }
    const nIdx = (iy !== jy ? jy : iy) * nx * nz + jx * nz + jz;
    if (!valid[nIdx]) continue;
    count++;
    for (let f = 0; f < faces; f++) {
      const off = (((f * ny + jy) * nx + jx) * nz + jz) * 4;
      const fo = f * 4;
      dst[fo] += f32[off];
      dst[fo + 1] += f32[off + 1];
      dst[fo + 2] += f32[off + 2];
      dst[fo + 3] += f32[off + 3];
    }
  }
  return count;
}

function writeInpaintedProbe(f32, u16, acc, cnt, ix, iy, iz, nx, ny, nz, faces, float32ToHalfFn) {
  const inv = 1 / cnt;
  for (let f = 0; f < faces; f++) {
    const off = (((f * ny + iy) * nx + ix) * nz + iz) * 4;
    const fo = f * 4;
    const r = acc[fo] * inv;
    const g = acc[fo + 1] * inv;
    const b = acc[fo + 2] * inv;
    const a = acc[fo + 3] * inv;
    f32[off] = r;
    f32[off + 1] = g;
    f32[off + 2] = b;
    f32[off + 3] = a;
    if (u16) {
      u16[off] = float32ToHalfFn(r);
      u16[off + 1] = float32ToHalfFn(g);
      u16[off + 2] = float32ToHalfFn(b);
      u16[off + 3] = float32ToHalfFn(a);
    }
  }
}

function runInpaintPass(f32, u16, valid, nextValid, acc, nx, ny, nz, faces, periodic, float32ToHalfFn) {
  let filled = 0;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      for (let iz = 0; iz < nz; iz++) {
        const pIdx = iy * nx * nz + ix * nz + iz;
        if (valid[pIdx]) continue;
        const cnt = accumulateValidNeighbors(f32, valid, ix, iy, iz, nx, ny, nz, faces, periodic, acc);
        if (cnt === 0) continue;
        writeInpaintedProbe(f32, u16, acc, cnt, ix, iy, iz, nx, ny, nz, faces, float32ToHalfFn);
        nextValid[pIdx] = 1;
        filled++;
      }
    }
  }
  return filled;
}

/**
 * Iterative offline neighbor inpainting for trapped probes (`validMask[idx] === 0`):
 * eliminates dark/black bleeding into the hardware trilinear `Data3DTexture` with 0 runtime cost.
 */
export function inpaintTrappedProbes(f32, u16, validMask, nx, ny, nz, faces, periodic, float32ToHalfFn) {
  const total = nx * ny * nz;
  const valid = new Uint8Array(validMask);
  const nextValid = new Uint8Array(validMask);
  const acc = new Float32Array(faces * 4);
  let inpainted = 0;

  for (let iter = 0; iter < 6; iter++) {
    nextValid.set(valid);
    const passFilled = runInpaintPass(
      f32,
      u16,
      valid,
      nextValid,
      acc,
      nx,
      ny,
      nz,
      faces,
      periodic,
      float32ToHalfFn
    );
    valid.set(nextValid);
    inpainted += passFilled;
    if (passFilled === 0 || inpainted >= total) break;
  }
  return inpainted;
}

/** Evaluates inverse piecewise-linear warp `z -> uWarped` from monotonically increasing `zCenters[0..nz-1]`. */
function evalWarpFromCenters(z, zCenters, zMin, zSpan, periodic) {
  const nz = zCenters.length;
  if (!periodic) {
    if (z <= zCenters[0]) return 0.5 / nz;
    if (z >= zCenters[nz - 1]) return (nz - 0.5) / nz;
    for (let i = 0; i < nz - 1; i++) {
      if (z <= zCenters[i + 1]) {
        const t = (z - zCenters[i]) / Math.max(1e-5, zCenters[i + 1] - zCenters[i]);
        return (i + 0.5 + t) / nz;
      }
    }
    return (nz - 0.5) / nz;
  }

  // Periodic monotonic map: continuous across seam [zCenters[nz-1], zCenters[0] + zSpan]
  if (z < zCenters[0]) {
    const prevZ = zCenters[nz - 1] - zSpan;
    const t = (z - prevZ) / Math.max(1e-5, zCenters[0] - prevZ);
    return (-0.5 + t) / nz;
  }
  for (let i = 0; i < nz - 1; i++) {
    if (z <= zCenters[i + 1]) {
      const t = (z - zCenters[i]) / Math.max(1e-5, zCenters[i + 1] - zCenters[i]);
      return (i + 0.5 + t) / nz;
    }
  }
  const nextZ = zCenters[0] + zSpan;
  const t = (z - zCenters[nz - 1]) / Math.max(1e-5, nextZ - zCenters[nz - 1]);
  return (nz - 0.5 + t) / nz;
}

/** Builds the 256-entry inverse Z-LUT (`Float32Array` + `Uint16Array` R16F) from `zCenters`. */
export function buildZLutFromCenters(zCenters, zMin, zSpan, periodic, float32ToHalfFn) {
  const zLutFloat = new Float32Array(GI_ZLUT_SIZE);
  const zLutHalf = new Uint16Array(GI_ZLUT_SIZE);
  // Shift periodic warp up by +1 if u(0) < 0 so values stay strictly positive in R16F
  const raw0 = evalWarpFromCenters(zMin, zCenters, zMin, zSpan, periodic);
  const baseShift = periodic && raw0 < 0 ? 1.0 : 0.0;
  for (let k = 0; k < GI_ZLUT_SIZE; k++) {
    const uLin = k / (GI_ZLUT_SIZE - 1);
    const z = zMin + uLin * zSpan;
    const w = evalWarpFromCenters(z, zCenters, zMin, zSpan, periodic) + baseShift;
    zLutFloat[k] = w;
    zLutHalf[k] = float32ToHalfFn(w);
  }
  return { zLutFloat, zLutHalf };
}

/** Builds an identity uniform Z layout (`zCenters` + `zLutFloat` + `zLutHalf`). */
export function buildIdentityZLayout(nz, zMin, zSpan, periodic, float32ToHalfFn) {
  const zCenters = new Float32Array(nz);
  for (let iz = 0; iz < nz; iz++) {
    zCenters[iz] = zMin + ((iz + 0.5) / nz) * zSpan;
  }
  const { zLutFloat, zLutHalf } = buildZLutFromCenters(zCenters, zMin, zSpan, periodic, float32ToHalfFn);
  const spacing = zSpan / nz;
  return { zCenters, zLutFloat, zLutHalf, spacingMinM: spacing, spacingMaxM: spacing };
}

/** Exact CPU 1D linear sampler matching WebGL2 `texture(uGiZLut, vec2((0.5 + uLin*255)/256, 0.5)).r`. */
export function sampleZLutCpu(zLutFloat, uLinear) {
  const f = clamp(uLinear, 0, 1) * (GI_ZLUT_SIZE - 1);
  const i0 = Math.min(GI_ZLUT_SIZE - 1, Math.floor(f));
  const i1 = Math.min(GI_ZLUT_SIZE - 1, i0 + 1);
  return lerp(zLutFloat[i0], zLutFloat[i1], f - i0);
}

function addGaussianPeak(weights, zPeak, sigma, amp, zMin, zSpan, periodic) {
  const n = weights.length;
  const inv2s2 = 0.5 / (sigma * sigma);
  for (let i = 0; i < n; i++) {
    const z = zMin + ((i + 0.5) / n) * zSpan;
    let dz = z - zPeak;
    if (periodic) {
      if (dz > zSpan * 0.5) dz -= zSpan;
      else if (dz < -zSpan * 0.5) dz += zSpan;
    }
    if (Math.abs(dz) > sigma * 3.5) continue;
    weights[i] += amp * Math.exp(-dz * dz * inv2s2);
  }
}

function addStructuralImportance(weights, bx, boxCount, zMin, zSpan, periodic) {
  for (let i = 0; i < boxCount; i++) {
    const o = i * 9;
    const bMinX = bx[o];
    const bMaxX = bx[o + 1];
    const bMinY = bx[o + 2];
    const bMaxY = bx[o + 3];
    const bMinZ = bx[o + 4];
    const bMaxZ = bx[o + 5];
    if (bMaxZ < zMin || bMinZ > zMin + zSpan) continue;
    if (bMaxX < -24 || bMinX > 24) continue;
    const isOverhead = bMinY >= 5.0 && bMaxX - bMinX >= 10.0;
    const edgeAmp = isOverhead ? 5.0 : bMaxY >= 12.0 ? 1.4 : 0.7;
    const edgeSigma = isOverhead ? 2.4 : 3.2;
    // Concentrate slices at exact bridge/oilrig/arch entry & exit portals + interior center
    addGaussianPeak(weights, bMinZ, edgeSigma, edgeAmp, zMin, zSpan, periodic);
    addGaussianPeak(weights, bMaxZ, edgeSigma, edgeAmp, zMin, zSpan, periodic);
    if (isOverhead) {
      addGaussianPeak(
        weights,
        0.5 * (bMinZ + bMaxZ),
        Math.max(2.5, (bMaxZ - bMinZ) * 0.35),
        2.4,
        zMin,
        zSpan,
        periodic
      );
    }
  }
}

function addGradientImportance(weights, sampleSliceFn, zMin, zSpan, periodic) {
  const n = weights.length;
  const sig = new Float32Array(n * 4);
  const tmp = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const z = zMin + ((i + 0.5) / n) * zSpan;
    sampleSliceFn(z, tmp);
    sig[i * 4] = tmp[0];
    sig[i * 4 + 1] = tmp[1];
    sig[i * 4 + 2] = tmp[2];
    sig[i * 4 + 3] = tmp[3];
  }
  const grad = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const ip = periodic ? (i + 1) % n : Math.min(n - 1, i + 1);
    const im = periodic ? (i - 1 + n) % n : Math.max(0, i - 1);
    const dr = sig[ip * 4] - sig[im * 4];
    const dg = sig[ip * 4 + 1] - sig[im * 4 + 1];
    const db = sig[ip * 4 + 2] - sig[im * 4 + 2];
    const dv = Math.abs(sig[ip * 4 + 3] - sig[im * 4 + 3]);
    grad[i] = Math.hypot(dr, dg, db) * 4.0 + dv * 7.0;
  }
  for (let i = 0; i < n; i++) {
    const ip = periodic ? (i + 1) % n : Math.min(n - 1, i + 1);
    const im = periodic ? (i - 1 + n) % n : Math.max(0, i - 1);
    weights[i] += 0.25 * grad[im] + 0.5 * grad[i] + 0.25 * grad[ip];
  }
}

function invertCdfToCenters(weights, nz, zMin, zSpan) {
  const n = weights.length;
  const cdf = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cdf[i + 1] = cdf[i] + weights[i];
  const total = cdf[n] || 1;
  for (let i = 0; i <= n; i++) cdf[i] /= total;

  const edges = new Float32Array(nz + 1);
  edges[0] = zMin;
  edges[nz] = zMin + zSpan;
  let cursor = 0;
  for (let k = 1; k < nz; k++) {
    const target = k / nz;
    while (cursor < n - 1 && cdf[cursor + 1] < target) cursor++;
    const seg = Math.max(1e-9, cdf[cursor + 1] - cdf[cursor]);
    const frac = clamp((target - cdf[cursor]) / seg, 0, 1);
    edges[k] = zMin + ((cursor + frac) / n) * zSpan;
  }

  const zCenters = new Float32Array(nz);
  let spacingMinM = Infinity;
  let spacingMaxM = 0;
  for (let iz = 0; iz < nz; iz++) {
    zCenters[iz] = 0.5 * (edges[iz] + edges[iz + 1]);
    const w = edges[iz + 1] - edges[iz];
    if (w < spacingMinM) spacingMinM = w;
    if (w > spacingMaxM) spacingMaxM = w;
  }
  return { zCenters, spacingMinM, spacingMaxM };
}

/**
 * Builds an adaptive non-uniform Z slice layout (`zCenters[0..nz-1]` + 256-entry inverse `zLut`)
 * driven by exact structural portal edges (bridges/oilrigs/arches) AND irradiance/skyVis gradients.
 */
export function buildAdaptiveZLayout({ nz, zMin, zSpan, periodic, bx, boxCount, sampleSliceFn, float32ToHalfFn }) {
  const weights = new Float32Array(GI_ZLUT_SIZE);
  weights.fill(0.75); // Floor weight guarantees bounded open-sky spacing (~18-26m)
  addStructuralImportance(weights, bx, boxCount, zMin, zSpan, periodic);
  if (typeof sampleSliceFn === 'function') {
    addGradientImportance(weights, sampleSliceFn, zMin, zSpan, periodic);
  }
  for (let i = 0; i < weights.length; i++) {
    weights[i] = clamp(weights[i], 0.75, 7.5);
  }
  const { zCenters, spacingMinM, spacingMaxM } = invertCdfToCenters(weights, nz, zMin, zSpan);
  const { zLutFloat, zLutHalf } = buildZLutFromCenters(zCenters, zMin, zSpan, periodic, float32ToHalfFn);
  return {
    zCenters,
    zLutFloat,
    zLutHalf,
    spacingMinM: Math.round(spacingMinM * 100) / 100,
    spacingMaxM: Math.round(spacingMaxM * 100) / 100,
  };
}

/** Quantizes per-probe 3D relocation offsets `(dx, dy, dz)` into compact `Int8Array` (`[-4m, +4m]`, 3.1cm step). */
export function quantizeProbeOffset(deltaM, scaleM = GI_ADAPTIVE_DEFAULTS.offsetScaleM) {
  return Math.round(clamp(deltaM / scaleM, -1, 1) * 127);
}

/** Decodes quantized `Int8` probe relocation offset back to meters. */
export function dequantizeProbeOffset(q, scaleM = GI_ADAPTIVE_DEFAULTS.offsetScaleM) {
  return (q / 127) * scaleM;
}
