import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const EPS = 1e-7;
const SHADOW_EPS = 0.008;

// Matches computeShadowSunDirection(SUN_DIR, 18 deg) in src/graphics/staticShadows.js
const RAW_SX = -0.58;
const RAW_SZ = -0.79;
const RAW_H = Math.hypot(RAW_SX, RAW_SZ);
const EL = (18 * Math.PI) / 180;
export const SUN_SHADOW_DIR = Object.freeze({
  x: (RAW_SX / RAW_H) * Math.cos(EL),
  y: Math.sin(EL),
  z: (RAW_SZ / RAW_H) * Math.cos(EL),
});

const safeInv = (d) => (Math.abs(d) > 1e-12 ? 1 / d : 1e12);

function rayAabbNear(bounds, bo, ox, oy, oz, ix, iy, iz, maxT) {
  let t1 = (bounds[bo] - ox) * ix;
  let t2 = (bounds[bo + 3] - ox) * ix;
  let tmin = t1 < t2 ? t1 : t2;
  let tmax = t1 < t2 ? t2 : t1;
  t1 = (bounds[bo + 1] - oy) * iy;
  t2 = (bounds[bo + 4] - oy) * iy;
  const ny = t1 < t2 ? t1 : t2;
  const fy = t1 < t2 ? t2 : t1;
  if (ny > tmin) tmin = ny;
  if (fy < tmax) tmax = fy;
  t1 = (bounds[bo + 2] - oz) * iz;
  t2 = (bounds[bo + 5] - oz) * iz;
  const nz = t1 < t2 ? t1 : t2;
  const fz = t1 < t2 ? t2 : t1;
  if (nz > tmin) tmin = nz;
  if (fz < tmax) tmax = fz;
  return tmax >= 0 && tmin <= tmax && tmin < maxT ? (tmin > 0 ? tmin : 0) : Infinity;
}

function intersectTri(v0, v1, v2, o, ox, oy, oz, dx, dy, dz, maxT, outUVT) {
  const ax = v0[o],
    ay = v0[o + 1],
    az = v0[o + 2];
  const e1x = v1[o] - ax,
    e1y = v1[o + 1] - ay,
    e1z = v1[o + 2] - az;
  const e2x = v2[o] - ax,
    e2y = v2[o + 1] - ay,
    e2z = v2[o + 2] - az;
  const px = dy * e2z - dz * e2y,
    py = dz * e2x - dx * e2z,
    pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (det > -EPS && det < EPS) return false;
  const invDet = 1 / det;
  const tx = ox - ax,
    ty = oy - ay,
    tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-6 || u > 1 + 1e-6) return false;
  const qx = ty * e1z - tz * e1y,
    qy = tz * e1x - tx * e1z,
    qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -1e-6 || u + v > 1 + 1e-6) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  if (t <= 1e-4 || t >= maxT) return false;
  if (outUVT) [outUVT[0], outUVT[1], outUVT[2]] = [u, v, t];
  return true;
}

function anyHitLeaf(bvh, start, count, ox, oy, oz, dx, dy, dz, maxT) {
  const { order, v0, v1, v2, flags } = bvh;
  for (let i = start, end = start + count; i < end; i++) {
    const triIdx = order[i];
    if (flags && !(flags[triIdx] & 1)) continue;
    if (intersectTri(v0, v1, v2, triIdx * 3, ox, oy, oz, dx, dy, dz, maxT, null)) return true;
  }
  return false;
}

function anyHitShadow(bvh, stack, ox, oy, oz, dx, dy, dz, maxT) {
  if (!bvh.nodeCount) return false;
  const [ix, iy, iz] = [safeInv(dx), safeInv(dy), safeInv(dz)];
  const { bounds, leftOrStart, rightOrCount, isLeaf } = bvh;
  if (rayAabbNear(bounds, 0, ox, oy, oz, ix, iy, iz, maxT) === Infinity) return false;
  let sp = 0;
  stack[sp++] = 0;
  while (sp > 0) {
    const node = stack[--sp];
    if (isLeaf[node]) {
      if (anyHitLeaf(bvh, leftOrStart[node], rightOrCount[node], ox, oy, oz, dx, dy, dz, maxT)) return true;
      continue;
    }
    const [l, r] = [leftOrStart[node], rightOrCount[node]];
    if (rayAabbNear(bounds, l * 6, ox, oy, oz, ix, iy, iz, maxT) < maxT) stack[sp++] = l;
    if (rayAabbNear(bounds, r * 6, ox, oy, oz, ix, iy, iz, maxT) < maxT) stack[sp++] = r;
  }
  return false;
}

function pushOrderedChildren(stack, sp, bounds, l, r, ox, oy, oz, ix, iy, iz, bestT) {
  const dl = rayAabbNear(bounds, l * 6, ox, oy, oz, ix, iy, iz, bestT);
  const dr = rayAabbNear(bounds, r * 6, ox, oy, oz, ix, iy, iz, bestT);
  if (dl < dr) {
    if (dr < bestT) stack[sp++] = r;
    if (dl < bestT) stack[sp++] = l;
  } else {
    if (dl < bestT) stack[sp++] = l;
    if (dr < bestT) stack[sp++] = r;
  }
  return sp;
}

function writeHitNormals(bvh, bestTri, bestU, bestV, bestT, dx, dy, dz, hitOut) {
  const { norm, vNorms } = bvh;
  const no = bestTri * 9;
  const w = 1 - bestU - bestV;
  let nx = w * vNorms[no] + bestU * vNorms[no + 3] + bestV * vNorms[no + 6];
  let ny = w * vNorms[no + 1] + bestU * vNorms[no + 4] + bestV * vNorms[no + 7];
  let nz = w * vNorms[no + 2] + bestU * vNorms[no + 5] + bestV * vNorms[no + 8];
  const nl = Math.hypot(nx, ny, nz) || 1;
  [nx, ny, nz] = [nx / nl, ny / nl, nz / nl];
  const fo = bestTri * 3;
  let [fnx, fny, fnz] = [norm[fo], norm[fo + 1], norm[fo + 2]];
  if (dx * fnx + dy * fny + dz * fnz > 0) [fnx, fny, fnz] = [-fnx, -fny, -fnz];
  [hitOut[0], hitOut[1], hitOut[2], hitOut[3], hitOut[4], hitOut[5], hitOut[6]] = [
    bestT,
    nx,
    ny,
    nz,
    fnx,
    fny,
    fnz,
  ];
}

function raycastPrimary(bvh, stack, ox, oy, oz, dx, dy, dz, maxT, hitOut, tmpUvt) {
  if (!bvh.nodeCount) return false;
  const [ix, iy, iz] = [safeInv(dx), safeInv(dy), safeInv(dz)];
  const { bounds, order, leftOrStart, rightOrCount, isLeaf, v0, v1, v2 } = bvh;
  if (rayAabbNear(bounds, 0, ox, oy, oz, ix, iy, iz, maxT) === Infinity) return false;
  let [bestT, bestTri, bestU, bestV, sp] = [maxT, -1, 0, 0, 0];
  stack[sp++] = 0;
  while (sp > 0) {
    const node = stack[--sp];
    if (!isLeaf[node]) {
      sp = pushOrderedChildren(
        stack,
        sp,
        bounds,
        leftOrStart[node],
        rightOrCount[node],
        ox,
        oy,
        oz,
        ix,
        iy,
        iz,
        bestT
      );
      continue;
    }
    for (let i = leftOrStart[node], end = i + rightOrCount[node]; i < end; i++) {
      const ti = order[i];
      if (intersectTri(v0, v1, v2, ti * 3, ox, oy, oz, dx, dy, dz, bestT, tmpUvt)) {
        [bestU, bestV, bestT, bestTri] = [tmpUvt[0], tmpUvt[1], tmpUvt[2], ti];
      }
    }
  }
  if (bestTri < 0) return false;
  writeHitNormals(bvh, bestTri, bestU, bestV, bestT, dx, dy, dz, hitOut);
  return true;
}

function traceSingleSubRay(bvh, stack, hit, tmpUvt, ox, oy, oz, dx, dy, dz, plateauY) {
  const { x: sxDir, y: syDir, z: szDir } = SUN_SHADOW_DIR;
  const tWater = dy < -1e-5 && oy > plateauY ? (plateauY - oy) / dy : Infinity;
  const maxT = tWater < 450 ? tWater : 450;
  if (raycastPrimary(bvh, stack, ox, oy, oz, dx, dy, dz, maxT, hit, tmpUvt)) {
    const ndl = hit[1] * sxDir + hit[2] * syDir + hit[3] * szDir;
    if (ndl <= 0.05) return 1; // valid mesh, shadowed
    const t = hit[0];
    const occl = anyHitShadow(
      bvh,
      stack,
      ox + dx * t + hit[4] * SHADOW_EPS,
      oy + dy * t + hit[5] * SHADOW_EPS,
      oz + dz * t + hit[6] * SHADOW_EPS,
      sxDir,
      syDir,
      szDir,
      380
    );
    return occl ? 1 : 3; // bit0=valid+mesh, bit1=lit
  }
  if (tWater >= 450) return 0;
  const occl = anyHitShadow(
    bvh,
    stack,
    ox + dx * tWater,
    plateauY + SHADOW_EPS,
    oz + dz * tWater,
    sxDir,
    syDir,
    szDir,
    380
  );
  return occl ? 4 : 6; // bit2=valid water, bit1=lit
}

function samplePixelSpp(bvh, stack, hit, tmpUvt, camInfo, plateauY, W, H, x, y, sppGrid, invGrid, tanHalfFovX) {
  const { pos, right, up, forward, tanHalfFovY } = camInfo;
  const [ox, oy, oz] = pos;
  let [validC, litC, meshC] = [0, 0, 0];
  for (let sy = 0; sy < sppGrid; sy++) {
    const uy = (1 - ((y + (sy + 0.5) * invGrid) / H) * 2) * tanHalfFovY;
    for (let sx = 0; sx < sppGrid; sx++) {
      const ux = (((x + (sx + 0.5) * invGrid) / W) * 2 - 1) * tanHalfFovX;
      let dx = forward[0] + right[0] * ux + up[0] * uy;
      let dy = forward[1] + right[1] * ux + up[1] * uy;
      let dz = forward[2] + right[2] * ux + up[2] * uy;
      const dl = Math.hypot(dx, dy, dz) || 1;
      const code = traceSingleSubRay(bvh, stack, hit, tmpUvt, ox, oy, oz, dx / dl, dy / dl, dz / dl, plateauY);
      if (code === 0) continue;
      validC++;
      if (code & 1) meshC++;
      if (code & 2) litC++;
    }
  }
  return [validC, litC, meshC];
}

export function raytraceRows(bvh, camInfo, plateauY, W, H, yStart, yEnd, sppGrid, litOut, validOut, meshOut) {
  const stack = new Int32Array(96);
  const hit = new Float64Array(7);
  const tmpUvt = new Float64Array(3);
  const tanHalfFovX = camInfo.tanHalfFovY * camInfo.aspect;
  const invGrid = 1 / sppGrid;
  const totalSpp = sppGrid * sppGrid;

  for (let y = yStart; y < yEnd; y++) {
    const rowOff = y * W;
    for (let x = 0; x < W; x++) {
      const [validC, litC, meshC] = samplePixelSpp(
        bvh,
        stack,
        hit,
        tmpUvt,
        camInfo,
        plateauY,
        W,
        H,
        x,
        y,
        sppGrid,
        invGrid,
        tanHalfFovX
      );
      const idx = rowOff + x;
      validOut[idx] = Math.round((validC / totalSpp) * 255);
      litOut[idx] = validC > 0 ? Math.round((litC / validC) * 255) : 0;
      meshOut[idx] = validC > 0 ? Math.round((meshC / validC) * 255) : 0;
    }
  }
}

const toSab = (typedArr) => {
  const sab = new SharedArrayBuffer(typedArr.byteLength);
  new Uint8Array(sab).set(new Uint8Array(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength));
  return sab;
};

export function packBvhToSharedBuffers(bvh, vNorms = null) {
  return {
    nodeCount: bvh.nodeCount,
    sab: {
      bounds: toSab(bvh.bounds),
      order: toSab(bvh.order),
      leftOrStart: toSab(bvh.leftOrStart),
      rightOrCount: toSab(bvh.rightOrCount),
      isLeaf: toSab(bvh.isLeaf),
      v0: toSab(bvh.tris.v0),
      v1: toSab(bvh.tris.v1),
      v2: toSab(bvh.tris.v2),
      norm: toSab(bvh.tris.norm),
      vNorms: vNorms ? toSab(vNorms) : null,
      flags: bvh.tris.flags ? toSab(bvh.tris.flags) : null,
    },
  };
}

const GOLDEN_ANGLE = 2.399963229728653;

function buildSunDiscBasis(sunDir) {
  const sx = sunDir.x,
    sy = sunDir.y,
    sz = sunDir.z;
  let ux = -sz,
    uy = 0,
    uz = sx;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul;
  uz /= ul;
  const vx = sy * uz - sz * uy;
  const vy = sz * ux - sx * uz;
  const vz = sx * uy - sy * ux;
  return { sx, sy, sz, ux, uy, uz, vx, vy, vz };
}

export function bakeWaterSoftShadowRows(bvh, spec, yStart, yEnd, outR8) {
  const {
    width: W,
    height: H,
    minX,
    maxX,
    minZ,
    spanZ,
    waterY = 0,
    rays = 32,
    sunAngularRadiusDeg = 1.5,
    maxT = 260,
    sunDir = SUN_SHADOW_DIR,
  } = spec;
  const stack = new Int32Array(96);
  const basis = buildSunDiscBasis(sunDir);
  const tanRad = Math.tan((sunAngularRadiusDeg * Math.PI) / 180);
  const spanX = maxX - minX;
  const invW = 1 / W;
  const invH = 1 / H;
  const invRays = 1 / rays;
  const oy = waterY + 0.04;
  // Precompute Vogel disc offsets (r, theta)
  const vogelR = new Float32Array(rays);
  const vogelA = new Float32Array(rays);
  for (let i = 0; i < rays; i++) {
    vogelR[i] = Math.sqrt((i + 0.5) * invRays) * tanRad;
    vogelA[i] = i * GOLDEN_ANGLE;
  }

  for (let y = yStart; y < yEnd; y++) {
    const oz = minZ + (y + 0.5) * invH * spanZ;
    const rowOff = y * W;
    for (let x = 0; x < W; x++) {
      const ox = minX + (x + 0.5) * invW * spanX;
      // Deterministic Interleaved Gradient Noise rotation per texel (zero banding)
      const ign = (52.9829189 * ((x * 0.06711056 + y * 0.00583715) % 1)) % 1;
      const baseAngle = ign * 6.283185307179586;
      let lit = 0;
      for (let i = 0; i < rays; i++) {
        const ang = vogelA[i] + baseAngle;
        const r = vogelR[i];
        const du = Math.cos(ang) * r;
        const dv = Math.sin(ang) * r;
        let dx = basis.sx + basis.ux * du + basis.vx * dv;
        let dy = basis.sy + basis.uy * du + basis.vy * dv;
        let dz = basis.sz + basis.uz * du + basis.vz * dv;
        const invL = 1 / Math.hypot(dx, dy, dz);
        dx *= invL;
        dy *= invL;
        dz *= invL;
        if (!anyHitShadow(bvh, stack, ox, oy, oz, dx, dy, dz, maxT)) lit++;
      }
      outR8[rowOff + x] = Math.round(lit * invRays * 255);
    }
  }
}

export async function bakeWaterSoftShadowParallel(packed, spec, { workers = 8 } = {}) {
  const t0 = performance.now();
  const { width, height } = spec;
  const outSab = new SharedArrayBuffer(width * height);
  const nWorkers = Math.max(1, Math.min(height, workers));
  const rowsPer = Math.ceil(height / nWorkers);
  const jobs = [];
  const activeWorkers = new Set();
  const abortSiblings = () => {
    for (const w of activeWorkers) w.terminate();
    activeWorkers.clear();
  };
  for (let w = 0; w < nWorkers; w++) {
    const yStart = w * rowsPer;
    const yEnd = Math.min(height, yStart + rowsPer);
    if (yStart >= yEnd) continue;
    jobs.push(
      new Promise((resolve, reject) => {
        const wk = new Worker(__filename, {
          workerData: {
            mode: 'water-soft-shadow',
            sab: packed.sab,
            nodeCount: packed.nodeCount,
            spec,
            yStart,
            yEnd,
            outSab,
          },
        });
        activeWorkers.add(wk);
        let settled = false;
        wk.once('message', () => {
          settled = true;
          activeWorkers.delete(wk);
          wk.terminate();
          resolve();
        });
        wk.once('error', (err) => {
          settled = true;
          activeWorkers.delete(wk);
          abortSiblings();
          reject(err);
        });
        wk.once('exit', (code) => {
          activeWorkers.delete(wk);
          if (!settled && code !== 0) {
            abortSiblings();
            reject(new Error(`BVH RT worker exited with code ${code}`));
          }
        });
      })
    );
  }
  await Promise.all(jobs);
  return { ms: performance.now() - t0, r8: new Uint8Array(outSab) };
}

export async function renderBvhShadowParallel(
  packed,
  camInfo,
  { plateauY = 0, width = 640, height = 360, sppGrid = 4, workers = 8 } = {}
) {
  const t0 = performance.now();
  const litSab = new SharedArrayBuffer(width * height);
  const validSab = new SharedArrayBuffer(width * height);
  const meshSab = new SharedArrayBuffer(width * height);
  const nWorkers = Math.max(1, Math.min(height, workers));
  const rowsPer = Math.ceil(height / nWorkers);
  const jobs = [];
  for (let w = 0; w < nWorkers; w++) {
    const yStart = w * rowsPer;
    const yEnd = Math.min(height, yStart + rowsPer);
    if (yStart >= yEnd) continue;
    jobs.push(
      new Promise((resolve, reject) => {
        const wk = new Worker(__filename, {
          workerData: {
            sab: packed.sab,
            nodeCount: packed.nodeCount,
            camInfo,
            plateauY,
            W: width,
            H: height,
            yStart,
            yEnd,
            sppGrid,
            litSab,
            validSab,
            meshSab,
          },
        });
        let settled = false;
        wk.once('message', () => {
          settled = true;
          wk.terminate();
          resolve();
        });
        wk.once('error', (err) => {
          settled = true;
          reject(err);
        });
        wk.once('exit', (code) => {
          if (!settled && code !== 0) reject(new Error(`BVH RT worker exited with code ${code}`));
        });
      })
    );
  }
  await Promise.all(jobs);
  return {
    ms: performance.now() - t0,
    lit: new Uint8Array(litSab),
    valid: new Uint8Array(validSab),
    mesh: new Uint8Array(meshSab),
  };
}

function isEdgePixel(lit, valid, idx, W) {
  if (valid[idx] < 128) return false;
  const lv = lit[idx];
  if (lv > 8 && lv < 247) return true;
  const sh = lv < 128;
  return (
    (valid[idx - 1] >= 128 && lit[idx - 1] < 128 !== sh) ||
    (valid[idx + 1] >= 128 && lit[idx + 1] < 128 !== sh) ||
    (valid[idx - W] >= 128 && lit[idx - W] < 128 !== sh) ||
    (valid[idx + W] >= 128 && lit[idx + W] < 128 !== sh)
  );
}

function dilateLine(src, dst, start, step, len, band) {
  let run = 0;
  for (let i = 0, idx = start; i < len; i++, idx += step) {
    if (src[idx]) run = band + 1;
    if (run > 0) {
      dst[idx] = 1;
      run--;
    }
  }
  run = 0;
  for (let i = len - 1, idx = start + (len - 1) * step; i >= 0; i--, idx -= step) {
    if (src[idx]) run = band + 1;
    if (run > 0) {
      dst[idx] = 1;
      run--;
    }
  }
}

function hasLitNeighbor2(lit, valid, x, y, W) {
  for (let dy = -2; dy <= 2; dy++) {
    const r2 = (y + dy) * W;
    for (let dx = -2; dx <= 2; dx++) {
      const nb = r2 + x + dx;
      if (valid[nb] >= 128 && lit[nb] > 165) return true;
    }
  }
  return false;
}

export function buildBoundaryMasks(lit, valid, W, H, band = 3) {
  const edge = new Uint8Array(W * H);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const idx = y * W + x;
      if (isEdgePixel(lit, valid, idx, W)) edge[idx] = 1;
    }
  }
  const tmp = new Uint8Array(W * H);
  const roi = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) dilateLine(edge, tmp, y * W, 1, W, band);
  for (let x = 0; x < W; x++) dilateLine(tmp, roi, x, W, H, band);

  const thin = new Uint8Array(W * H);
  for (let y = 2; y < H - 2; y++) {
    for (let x = 2; x < W - 2; x++) {
      const idx = y * W + x;
      if (valid[idx] >= 128 && lit[idx] <= 165 && hasLitNeighbor2(lit, valid, x, y, W)) thin[idx] = 1;
    }
  }
  return { edge, roi, thin };
}

function sampleCalibPixel(rgb, lit, valid, mesh, idx, buckets) {
  if (valid[idx] < 250) return;
  const lv = lit[idx];
  if (lv !== 0 && lv !== 255) return;
  const p = idx * 3;
  const lum = (0.299 * rgb[p] + 0.587 * rgb[p + 1] + 0.114 * rgb[p + 2]) / 255;
  const bIdx = mesh[idx] >= 250 ? (lv === 0 ? 0 : 1) : mesh[idx] <= 5 ? (lv === 0 ? 2 : 3) : -1;
  if (bIdx >= 0) buckets[bIdx].push(lum);
}

function calibrateDualLum(rgb, lit, valid, mesh, W, H) {
  const buckets = [[], [], [], []];
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) sampleCalibPixel(rgb, lit, valid, mesh, y * W + x, buckets);
  }
  const defaults = [0.537, 0.792, 0.22, 1.0];
  return buckets.map((a, i) => (a.length ? a.sort((x, y) => x - y)[(a.length / 2) | 0] : defaults[i]));
}

function writeBoundaryHeatPixel(errRgb, p, diff, rtSh) {
  const adiff = Math.abs(diff);
  if (adiff <= 0.18) {
    [errRgb[p], errRgb[p + 1], errRgb[p + 2]] = rtSh ? [24, 108, 56] : [42, 128, 92];
    return;
  }
  const k = Math.min(1, (adiff - 0.18) / 0.62);
  if (diff > 0) {
    [errRgb[p], errRgb[p + 1], errRgb[p + 2]] = [
      Math.round(145 + 110 * k),
      Math.round(42 - 14 * k),
      Math.round(65 + 20 * k),
    ];
  } else {
    [errRgb[p], errRgb[p + 1], errRgb[p + 2]] = [
      Math.round(18 + 16 * k),
      Math.round(142 + 73 * k),
      Math.round(185 + 55 * k),
    ];
  }
}

function writeDimPixel(errRgb, p, rtVis, base, span) {
  const v = Math.round(base + span * rtVis);
  [errRgb[p], errRgb[p + 1], errRgb[p + 2]] = [v, v + 6, v + 14];
}

function recordThinPixel(acc, glVis, rtVis, glSh) {
  acc.tTot++;
  if (!glSh) acc.tLost++;
  acc.tCovRt += 1 - rtVis;
  if (glVis > rtVis) acc.tCovLost += glVis - rtVis;
}

function evalSinglePixel(ctx, x, y) {
  const { rgb, lit, valid, mesh, roi, thin, cal, bbox, errRgb, acc, W } = ctx;
  const idx = y * W + x;
  const p = idx * 3;
  if (valid[idx] < 128) {
    [errRgb[p], errRgb[p + 1], errRgb[p + 2]] = [14, 21, 36];
    return;
  }
  const lum = (0.299 * rgb[p] + 0.587 * rgb[p + 1] + 0.114 * rgb[p + 2]) / 255;
  const mf = mesh[idx] / 255;
  const lo = cal[0] * mf + cal[2] * (1 - mf);
  const hi = cal[1] * mf + cal[3] * (1 - mf);
  const glVis = Math.max(0, Math.min(1, (lum - lo) / Math.max(0.15, hi - lo)));
  const rtVis = lit[idx] / 255;
  const [glSh, rtSh] = [glVis < 0.5, rtVis < 0.5];

  acc.ffVal++;
  if (glSh === rtSh) acc.ffOk++;
  if (glSh && rtSh) acc.ffInter++;
  if (glSh || rtSh) acc.ffUnion++;

  if (y < bbox[1] || y >= bbox[3] || x < bbox[0] || x >= bbox[2]) {
    writeDimPixel(errRgb, p, rtVis, 22, 24);
    return;
  }
  if (thin[idx]) recordThinPixel(acc, glVis, rtVis, glSh);
  if (!roi[idx]) {
    writeDimPixel(errRgb, p, rtVis, 28, 32);
    return;
  }
  acc.bTot++;
  const diff = glVis - rtVis;
  acc.bMae += Math.abs(diff);
  if (rtSh && !glSh) acc.bFn++;
  else if (!rtSh && glSh) acc.bFp++;
  writeBoundaryHeatPixel(errRgb, p, diff, rtSh);
}

export function evaluateBoundaryMetrics(rgb, lit, valid, mesh, W, H, bbox = null) {
  const { roi, thin } = buildBoundaryMasks(lit, valid, W, H, 3);
  const cal = calibrateDualLum(rgb, lit, valid, mesh, W, H);
  const errRgb = new Uint8Array(W * H * 3);
  const acc = {
    ffVal: 0,
    ffOk: 0,
    ffInter: 0,
    ffUnion: 0,
    bTot: 0,
    bFn: 0,
    bFp: 0,
    bMae: 0,
    tTot: 0,
    tLost: 0,
    tCovRt: 0,
    tCovLost: 0,
  };
  const ctx = { rgb, lit, valid, mesh, roi, thin, cal, bbox: bbox || [0, 0, W, H], errRgb, acc, W };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) evalSinglePixel(ctx, x, y);
  }
  return {
    errRgb,
    metrics: {
      boundaryPx: acc.bTot,
      thinPx: acc.tTot,
      calibration: cal.map((n) => Math.round(n * 1000) / 1000),
      boundaryMaePct: Math.round((1000 * acc.bMae) / Math.max(1, acc.bTot)) / 10,
      boundaryErrPct: Math.round((1000 * (acc.bFn + acc.bFp)) / Math.max(1, acc.bTot)) / 10,
      boundaryFnPct: Math.round((1000 * acc.bFn) / Math.max(1, acc.bTot)) / 10,
      boundaryFpPct: Math.round((1000 * acc.bFp) / Math.max(1, acc.bTot)) / 10,
      thinLostPct: Math.round((1000 * acc.tLost) / Math.max(1, acc.tTot)) / 10,
      thinContLostPct: Math.round((1000 * acc.tCovLost) / Math.max(1e-6, acc.tCovRt)) / 10,
      fullFrameMatchPct: Math.round((10000 * acc.ffOk) / Math.max(1, acc.ffVal)) / 100,
      fullFrameIoUPct: Math.round((10000 * acc.ffInter) / Math.max(1, acc.ffUnion)) / 100,
    },
  };
}

// Minimal pure-Node PNG encoder/decoder (8-bit RGB/RGBA, zero external dependencies)
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
export function encodePngRgb(rgb, width, height) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function unfilterByte(ft, x, a, b, c) {
  if (ft === 0) return x;
  if (ft === 1) return x + a;
  if (ft === 2) return x + b;
  if (ft === 3) return x + ((a + b) >> 1);
  const p = a + b - c;
  const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
}

function unfilterPngRow(raw, recon, y, stride, bpp) {
  const ft = raw[y * (stride + 1)];
  const rOff = y * (stride + 1) + 1;
  const dOff = y * stride;
  for (let i = 0; i < stride; i++) {
    const a = i >= bpp ? recon[dOff + i - bpp] : 0;
    const b = y > 0 ? recon[dOff - stride + i] : 0;
    const c = y > 0 && i >= bpp ? recon[dOff - stride + i - bpp] : 0;
    recon[dOff + i] = unfilterByte(ft, raw[rOff + i], a, b, c) & 0xff;
  }
}

export function decodePngRgb(buf) {
  let [pos, width, height, colorType] = [8, 0, 0, 2];
  const idats = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      [width, height, colorType] = [data.readUInt32BE(0), data.readUInt32BE(4), data[9]];
    } else if (type === 'IDAT') idats.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) unfilterPngRow(raw, recon, y, stride, bpp);
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, o = 0; i < recon.length; i += bpp, o += 3) {
    [rgb[o], rgb[o + 1], rgb[o + 2]] = [recon[i], recon[i + 1], recon[i + 2]];
  }
  return { width, height, rgb };
}

export function renderRt16PreviewRgb(lit, valid, W, H) {
  const rgb = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const vf = valid[i] / 255;
    const surf = 132 + 123 * (lit[i] / 255);
    const p = i * 3;
    rgb[p] = Math.round(40 * (1 - vf) + surf * vf);
    rgb[p + 1] = Math.round(62 * (1 - vf) + surf * vf);
    rgb[p + 2] = Math.round(92 * (1 - vf) + surf * vf);
  }
  return rgb;
}

if (!isMainThread) {
  const { mode, sab, nodeCount, yStart, yEnd } = workerData;
  const bvh = {
    nodeCount,
    bounds: new Float32Array(sab.bounds),
    order: new Int32Array(sab.order),
    leftOrStart: new Int32Array(sab.leftOrStart),
    rightOrCount: new Int32Array(sab.rightOrCount),
    isLeaf: new Uint8Array(sab.isLeaf),
    v0: new Float32Array(sab.v0),
    v1: new Float32Array(sab.v1),
    v2: new Float32Array(sab.v2),
    norm: new Float32Array(sab.norm),
    vNorms: sab.vNorms ? new Float32Array(sab.vNorms) : null,
    flags: sab.flags ? new Uint8Array(sab.flags) : null,
  };
  if (mode === 'water-soft-shadow') {
    bakeWaterSoftShadowRows(bvh, workerData.spec, yStart, yEnd, new Uint8Array(workerData.outSab));
  } else {
    const { camInfo, plateauY, W, H, sppGrid, litSab, validSab, meshSab } = workerData;
    raytraceRows(
      bvh,
      camInfo,
      plateauY,
      W,
      H,
      yStart,
      yEnd,
      sppGrid,
      new Uint8Array(litSab),
      new Uint8Array(validSab),
      new Uint8Array(meshSab)
    );
  }
  parentPort.postMessage({ ok: true });
}
