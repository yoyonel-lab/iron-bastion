// @ts-check
import * as THREE from 'three';
import { getPrecomputedAoUv2 } from './aoUv2Binary.js';
import { getPrecomputedAoBent } from './aoBentBinary.js';

/** Must stay strictly below minimum valid UV2 u-coordinate (`rx + (gutterPx / size) * rw`) so unbound (0,0) falls back to vertex AO. */
export const BAKED_AO_UV_GATE_MIN = 0.0005;

const vKey = (v) => `${Math.round(v.x * 500)},${Math.round(v.y * 500)},${Math.round(v.z * 500)}`;
const eKey = (u, v) => {
  const a = vKey(u);
  const b = vKey(v);
  return a < b ? `${a}|${b}` : `${b}|${a}`;
};

function normalizeGeoEntry(entry) {
  if (!entry) return { geo: null, matrix: null };
  return entry.geometry ? { geo: entry.geometry, matrix: entry.matrix || null } : { geo: entry, matrix: null };
}

function readTriNormal(norm, i, nMat) {
  const n = new THREE.Vector3().fromBufferAttribute(norm, i);
  return nMat ? n.applyMatrix3(nMat).normalize() : n;
}

function appendGeoTriangles(tris, gi, geo, matrix, scratch) {
  if (geo?.index) {
    throw new Error(
      '[aoAtlasUnwrapper] extractAtlasTriangles requires non-indexed geometry (call toNonIndexed() first)'
    );
  }
  const pos = geo?.attributes?.position;
  const norm = geo?.attributes?.normal;
  if (!pos || !norm) return;
  const [a, b, c, ab, ac, fn, nMat] = scratch;
  const nm = matrix ? nMat.getNormalMatrix(matrix) : null;
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    if (matrix) {
      a.applyMatrix4(matrix);
      b.applyMatrix4(matrix);
      c.applyMatrix4(matrix);
    }
    fn.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a));
    const area2 = fn.length();
    if (area2 < 1e-6) continue;
    fn.divideScalar(area2);
    tris.push({
      gi,
      vi: i,
      p: [a.clone(), b.clone(), c.clone()],
      n: [readTriNormal(norm, i, nm), readTriNormal(norm, i + 1, nm), readTriNormal(norm, i + 2, nm)],
      fn: fn.clone(),
      area: area2 * 0.5,
    });
  }
}

/**
 * Extracts world/local-transformed non-indexed triangles (`p[3]`, `n[3]`, face normal `fn`, `area`)
 * from an array of geometries or `{ geometry, matrix }` entries for UV2 chart unwrapping.
 * @param {Array<THREE.BufferGeometry | { geometry: THREE.BufferGeometry, matrix?: THREE.Matrix4 | null }>} geos - Non-indexed geometries.
 * @returns {Array<{ gi: number, vi: number, p: THREE.Vector3[], n: THREE.Vector3[], fn: THREE.Vector3, area: number }>} Extracted triangle records.
 */
export function extractAtlasTriangles(geos) {
  const tris = [];
  const scratch = [...Array.from({ length: 6 }, () => new THREE.Vector3()), new THREE.Matrix3()];
  for (let gi = 0; gi < geos.length; gi++) {
    const { geo, matrix } = normalizeGeoEntry(geos[gi]);
    appendGeoTriangles(tris, gi, geo, matrix, scratch);
  }
  return tris;
}

function buildEdgeAdjacency(tris) {
  const map = new Map();
  for (let ti = 0; ti < tris.length; ti++) {
    const p = tris[ti].p;
    for (let e = 0; e < 3; e++) {
      const k = eKey(p[e], p[(e + 1) % 3]);
      let list = map.get(k);
      if (!list) {
        list = [];
        map.set(k, list);
      }
      list.push(ti);
    }
  }
  return map;
}

const COPLANAR_DOT = 0.995;

function tryAcceptNeighbor(cur, nb, state, cfg) {
  const { tris, visited, flatQueue, curvedQueue, members, avgN, seedN } = state;
  if (visited[nb] || tris[nb].gi !== tris[cur].gi) return;
  const avgLen = avgN.length();
  if (avgLen > 1e-6 && tris[nb].fn.dot(avgN) <= 0.35 * avgLen) return;
  const dSeed = tris[nb].fn.dot(seedN);
  const dCur = tris[nb].fn.dot(tris[cur].fn);
  // Coplanar twins bypass maxPatchTris (preventing diagonal quad splits) while dSeed > patchDot caps angular drift (~54.5°).
  const isCoplanar = dCur > COPLANAR_DOT;
  const allowFlat = (state.isFlat && dSeed > cfg.flatDot) || (isCoplanar && dSeed > cfg.patchDot);
  const pending = flatQueue.length - state.fHead + (curvedQueue.length - state.cHead);
  const allowPatch =
    !allowFlat && dSeed > cfg.patchDot && dCur > 0.65 && members.length + pending < cfg.maxPatchTris;
  if (!allowFlat && !allowPatch) return;
  if (!allowFlat) state.isFlat = false;
  visited[nb] = 1;
  avgN.addScaledVector(tris[nb].fn, tris[nb].area);
  (allowFlat ? flatQueue : curvedQueue).push(nb);
}

function enqueueChartNeighbors(cur, state, cfg) {
  const p = state.tris[cur].p;
  for (let e = 0; e < 3; e++) {
    const adj = state.edgeMap.get(eKey(p[e], p[(e + 1) % 3]));
    if (!adj) continue;
    for (const nb of adj) tryAcceptNeighbor(cur, nb, state, cfg);
  }
}

function growChart(seed, tris, edgeMap, visited, flatDot, patchDot, maxPatchTris) {
  visited[seed] = 1;
  const state = {
    tris,
    edgeMap,
    visited,
    flatQueue: [seed],
    curvedQueue: [],
    fHead: 0,
    cHead: 0,
    members: [],
    seedN: tris[seed].fn,
    avgN: tris[seed].fn.clone(),
    isFlat: true,
  };
  const cfg = { flatDot, patchDot, maxPatchTris };
  while (state.fHead < state.flatQueue.length || state.cHead < state.curvedQueue.length) {
    const cur =
      state.fHead < state.flatQueue.length ? state.flatQueue[state.fHead++] : state.curvedQueue[state.cHead++];
    state.members.push(cur);
    enqueueChartNeighbors(cur, state, cfg);
  }
  state.avgN.normalize();
  return { members: state.members, avgN: state.avgN };
}

function buildOrthoBasis(avgN) {
  const up = Math.abs(avgN.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const T = new THREE.Vector3().crossVectors(up, avgN).normalize();
  const B = new THREE.Vector3().crossVectors(avgN, T).normalize();
  return [T, B];
}

const cross2D = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

function convexHull2D(pts) {
  const sorted = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length <= 2) return sorted;
  const lower = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function evalRotatedBounds(pts, c, s) {
  let [minU, minV, maxU, maxV] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [u, v] of pts) {
    const ru = u * c + v * s;
    const rv = -u * s + v * c;
    if (ru < minU) minU = ru;
    if (ru > maxU) maxU = ru;
    if (rv < minV) minV = rv;
    if (rv > maxV) maxV = rv;
  }
  return [minU, minV, maxU, maxV];
}

function findBestObbRotation(hull) {
  let [bestArea, bestC, bestS] = [Infinity, 1, 0];
  const m = hull.length;
  if (m < 2) return [1, 0];
  for (let i = 0; i < m; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % m];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    const [c, s] = [dx / len, dy / len];
    const [minU, minV, maxU, maxV] = evalRotatedBounds(hull, c, s);
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea - 1e-9) [bestArea, bestC, bestS] = [area, c, s];
  }
  return [bestC, bestS];
}

function normalizeChartUvs(localUvs, minU, minV, maxU, maxV) {
  let [w, h] = [maxU - minU, maxV - minV];
  const swap = h > w;
  for (const uv3 of localUvs) {
    for (const pt of uv3) {
      const [nu, nv] = [pt[0] - minU, pt[1] - minV];
      [pt[0], pt[1]] = swap ? [nv, nu] : [nu, nv];
    }
  }
  if (swap) [w, h] = [h, w];
  return [w, h];
}

function rotateLocalUvsInPlace(localUvs, c, s) {
  let [minU, minV, maxU, maxV] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const uv3 of localUvs) {
    for (const pt of uv3) {
      const [ru, rv] = [pt[0] * c + pt[1] * s, -pt[0] * s + pt[1] * c];
      pt[0] = ru;
      pt[1] = rv;
      minU = Math.min(minU, ru);
      maxU = Math.max(maxU, ru);
      minV = Math.min(minV, rv);
      maxV = Math.max(maxV, rv);
    }
  }
  return [minU, minV, maxU, maxV];
}

function projectChart2D(members, avgN, tris, id) {
  const [T, B] = buildOrthoBasis(avgN);
  const origin = tris[members[0]].p[0];
  const tmp = new THREE.Vector3();
  const rawPts = [];
  const localUvs = [];
  for (const m of members) {
    const uv3 = [];
    for (let k = 0; k < 3; k++) {
      tmp.subVectors(tris[m].p[k], origin);
      const pt = [tmp.dot(T), tmp.dot(B)];
      rawPts.push(pt);
      uv3.push(pt);
    }
    localUvs.push(uv3);
  }
  const [c, s] = findBestObbRotation(convexHull2D(rawPts));
  const [minU, minV, maxU, maxV] = rotateLocalUvsInPlace(localUvs, c, s);
  const [w, h] = normalizeChartUvs(localUvs, minU, minV, maxU, maxV);
  return { id, members, localUvs, w, h };
}

function isBetterBssf(shortSide, longSide, x, y, rot, best) {
  if (shortSide !== best.short) return shortSide < best.short;
  if (longSide !== best.long) return longSide < best.long;
  if (y !== best.y) return y < best.y;
  if (x !== best.x) return x < best.x;
  return (rot ? 1 : 0) < (best.rot ? 1 : 0);
}

function considerMaxRectFit(best, fr, w, h, rot) {
  if (w > fr.w || h > fr.h) return;
  const dw = fr.w - w;
  const dh = fr.h - h;
  const short = dw < dh ? dw : dh;
  const long = dw > dh ? dw : dh;
  if (isBetterBssf(short, long, fr.x, fr.y, rot, best)) {
    best.short = short;
    best.long = long;
    best.x = fr.x;
    best.y = fr.y;
    best.rot = rot;
    best.found = true;
  }
}

function findBestMaxRect(freeRects, needW, needH) {
  const best = { short: Infinity, long: Infinity, x: Infinity, y: Infinity, rot: false, found: false };
  const canRot = needW !== needH;
  for (let i = 0; i < freeRects.length; i++) {
    const fr = freeRects[i];
    considerMaxRectFit(best, fr, needW, needH, false);
    if (canRot) considerMaxRectFit(best, fr, needH, needW, true);
  }
  return best.found ? best : null;
}

function pushSplitRectPieces(fr, ux, uy, ur, ub, added) {
  const frr = fr.x + fr.w;
  const frb = fr.y + fr.h;
  if (ux > fr.x) added.push({ x: fr.x, y: fr.y, w: ux - fr.x, h: fr.h });
  if (ur < frr) added.push({ x: ur, y: fr.y, w: frr - ur, h: fr.h });
  if (uy > fr.y) added.push({ x: fr.x, y: fr.y, w: fr.w, h: uy - fr.y });
  if (ub < frb) added.push({ x: fr.x, y: ub, w: fr.w, h: frb - ub });
}

function splitFreeRects(freeRects, used) {
  const ux = used.x;
  const uy = used.y;
  const ur = ux + used.w;
  const ub = uy + used.h;
  const kept = [];
  const added = [];
  for (let i = 0; i < freeRects.length; i++) {
    const fr = freeRects[i];
    if (ux >= fr.x + fr.w || ur <= fr.x || uy >= fr.y + fr.h || ub <= fr.y) {
      kept.push(fr);
    } else {
      pushSplitRectPieces(fr, ux, uy, ur, ub, added);
    }
  }
  return { kept, added };
}

function isContainedInAny(a, list, count, skipIndex = -1) {
  const ar = a.x + a.w;
  const ab = a.y + a.h;
  for (let j = 0; j < count; j++) {
    if (j === skipIndex) continue;
    const b = list[j];
    if (a.x < b.x || a.y < b.y || ar > b.x + b.w || ab > b.y + b.h) continue;
    if (skipIndex < 0 || a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h || j < skipIndex) {
      return true;
    }
  }
  return false;
}

/** Bit-exact O(R_new * R) pruning: `kept` rects are already mutually non-contained and never inside `added`. */
function mergePrunedFreeRects(kept, added) {
  const keptLen = kept.length;
  const addedLen = added.length;
  for (let i = 0; i < addedLen; i++) {
    const a = added[i];
    if (!isContainedInAny(a, kept, keptLen) && !isContainedInAny(a, added, addedLen, i)) {
      kept.push(a);
    }
  }
  return kept;
}

function tryPackMaxRects(sorted, size, gutterPx, ppm) {
  let freeRects = [{ x: gutterPx, y: gutterPx, w: size - gutterPx, h: size - gutterPx }];
  const placed = new Map();
  for (let i = 0; i < sorted.length; i++) {
    const ch = sorted[i];
    const pw = Math.max(2, Math.ceil(ch.w * ppm));
    const ph = Math.max(2, Math.ceil(ch.h * ppm));
    const needW = pw + gutterPx;
    const needH = ph + gutterPx;
    const hit = findBestMaxRect(freeRects, needW, needH);
    if (!hit) return null;
    const used = { x: hit.x, y: hit.y, w: hit.rot ? needH : needW, h: hit.rot ? needW : needH };
    placed.set(ch.id, { ox: hit.x, oy: hit.y, pw: hit.rot ? ph : pw, ph: hit.rot ? pw : ph, rotated: hit.rot });
    const { kept, added } = splitFreeRects(freeRects, used);
    freeRects = mergePrunedFreeRects(kept, added);
  }
  return placed;
}

function packChartsMaxRects(charts, size, gutterPx, hintPpm = null) {
  const sorted = [...charts].sort(
    (a, b) => b.w * b.h - a.w * a.h || Math.max(b.w, b.h) - Math.max(a.w, a.h) || a.id - b.id
  );
  if (Number.isFinite(hintPpm) && hintPpm > 0) {
    const fast = tryPackMaxRects(sorted, size, gutterPx, hintPpm);
    if (fast) return { placed: fast, ppm: hintPpm };
  }
  let [lo, hi, best, bestPpm] = [0.5, size, null, 0.5];
  for (let it = 0; it < 22; it++) {
    const mid = (lo + hi) * 0.5;
    const res = tryPackMaxRects(sorted, size, gutterPx, mid);
    if (res) {
      best = res;
      bestPpm = mid;
      lo = mid;
    } else hi = mid;
  }
  return { placed: best, ppm: bestPpm };
}

/**
 * Fast deterministic FNV-1a hash of geometry positions, normals, and target atlas size (CI freshness lock).
 * @param {Array<THREE.BufferGeometry | { geometry: THREE.BufferGeometry, matrix?: THREE.Matrix4 | null }>} geos - Input geometries.
 * @param {number} [size=256] - Target atlas dimension in texels (`px`).
 * @returns {string} Zero-padded 32-bit hex hash (`'0x...'`).
 */
export function hashAoAtlasGeometry(geos, size = 256) {
  let h = 0x811c9dc5 ^ (size | 0);
  const mix = (v) => {
    h ^= v | 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  for (const entry of geos) {
    const { geo, matrix } = normalizeGeoEntry(entry);
    const pos = geo?.attributes?.position;
    if (!pos) continue;
    mix(pos.count);
    const pa = pos.array;
    for (let i = 0; i < pa.length; i++) mix(Math.round(pa[i] * 1000));
    const norm = geo.attributes.normal;
    if (norm) {
      mix(norm.count);
      const na = norm.array;
      for (let i = 0; i < na.length; i++) mix(Math.round(na[i] * 1000));
    }
    if (matrix?.elements) {
      const me = matrix.elements;
      for (let i = 0; i < 16; i++) mix(Math.round(me[i] * 1000));
    }
  }
  return `0x${h.toString(16).padStart(8, '0')}`;
}

function writeChartUvs(ch, box, tris, uvArrs, ppm, invPack, rect) {
  const [rx, ry, rw, rh] = rect;
  if (box.rotated) {
    for (const uv3 of ch.localUvs) {
      for (const pt of uv3) [pt[0], pt[1]] = [pt[1], pt[0]];
    }
  }
  for (let mi = 0; mi < ch.members.length; mi++) {
    const tri = tris[ch.members[mi]];
    const luv = ch.localUvs[mi];
    const arr = uvArrs[tri.gi];
    for (let k = 0; k < 3; k++) {
      arr[(tri.vi + k) * 2] = rx + (box.ox + luv[k][0] * ppm) * invPack * rw;
      arr[(tri.vi + k) * 2 + 1] = ry + (box.oy + luv[k][1] * ppm) * invPack * rh;
    }
  }
}

function tryApplyPrecomputedAoBent(geos, normGeos, entityId, size, expectedHash = null) {
  const cached = getPrecomputedAoBent(entityId);
  if (!cached || cached.vertCounts.length !== normGeos.length) return false;
  for (let gi = 0; gi < normGeos.length; gi++) {
    if ((normGeos[gi]?.attributes?.position?.count || 0) !== cached.vertCounts[gi]) return false;
  }
  const gh = expectedHash || hashAoAtlasGeometry(geos, size);
  if (gh !== cached.geomHash) return false;
  for (let gi = 0; gi < normGeos.length; gi++) {
    if (normGeos[gi]?.attributes?.position) {
      normGeos[gi].setAttribute(
        'aBentOct',
        new THREE.Int16BufferAttribute(new Int16Array(cached.bentArrays[gi]), 2, true)
      );
    }
  }
  return true;
}

/**
 * Applies precomputed `IBUV` UV2 arrays in O(V) copy time.
 * Validates both `vertCounts` (O(1)) and `geomHash` (FNV-1a, < 0.5 ms) so stale binaries never apply silently.
 */
function tryApplyPrecomputedAoUv2(geos, normGeos, entityId, size, packSize) {
  const cached = getPrecomputedAoUv2(entityId);
  if (!cached || cached.vertCounts.length !== normGeos.length) return null;
  for (let gi = 0; gi < normGeos.length; gi++) {
    if ((normGeos[gi]?.attributes?.position?.count || 0) !== cached.vertCounts[gi]) return null;
  }
  if (hashAoAtlasGeometry(geos, size) !== cached.geomHash) return null;
  for (let gi = 0; gi < normGeos.length; gi++) {
    if (normGeos[gi]?.attributes?.position) {
      normGeos[gi].setAttribute(
        'aAoUv',
        new THREE.Float32BufferAttribute(new Float32Array(cached.uvArrays[gi]), 2)
      );
    }
  }
  tryApplyPrecomputedAoBent(geos, normGeos, entityId, size, cached.geomHash);
  return {
    tris: null,
    charts: null,
    placed: null,
    size: packSize,
    ppm: +cached.ppm.toFixed(2),
    exactPpm: cached.ppm,
    cmPerPx: +(100 / cached.ppm).toFixed(1),
    geomHash: cached.geomHash,
    fromCache: true,
  };
}

/**
 * Deterministically unwraps non-indexed geometries into a shared non-overlapping UV2 atlas (`aAoUv`).
 * Groups coplanar faces AND smooth curved patches (geodesic domes/cylinders) to maximize texel density.
 * Uses precomputed `IBUV` binary UV2 cache when loaded (`fromCache: true`, `tris/charts/placed` are `null`;
 * pass `{ skipUv2Cache: true }` when chart geometry is needed, e.g. offline baker or debug inspectors).
 * @param {Array<THREE.BufferGeometry | { geometry: THREE.BufferGeometry, matrix?: THREE.Matrix4 | null }>} geos - Non-indexed input geometries.
 * @param {{
 *   size?: number, gutterPx?: number, flatDot?: number, patchDot?: number, maxPatchTris?: number,
 *   subRect?: [number, number, number, number] | null, entityId?: string | null,
 *   hintPpm?: number | null, skipUv2Cache?: boolean,
 * }} [opts={}] - Unwrap, gutter, and precomputed cache options.
 * @returns {{
 *   tris: any[] | null, charts: any[] | null, placed: Map<number, any> | null,
 *   size: number, ppm: number, exactPpm: number, cmPerPx: number, geomHash: string, fromCache: boolean,
 * }} Unwrap packing metrics and optional chart topology.
 */
export function unwrapAoAtlasGeometries(
  geos,
  {
    size = 256,
    gutterPx = 3,
    flatDot = 0.985,
    patchDot = 0.58,
    maxPatchTris = 96,
    subRect = null,
    entityId = null,
    hintPpm = null,
    skipUv2Cache = false,
  } = {}
) {
  const rect = subRect || [0, 0, 1, 1];
  const [rx, , rw, rh] = rect;
  const packSize = Math.max(1, Math.round(size * Math.min(rw, rh)));
  const minU = rx + (gutterPx / packSize) * rw;
  if (minU <= BAKED_AO_UV_GATE_MIN * 2) {
    throw new Error(
      `[aoAtlasUnwrapper] UV2 self-gating invariant violated: minU=${minU.toFixed(6)} <= ${(BAKED_AO_UV_GATE_MIN * 2).toFixed(4)} (size=${size}, gutterPx=${gutterPx})`
    );
  }
  const normGeos = geos.map((e) => normalizeGeoEntry(e).geo);
  if (!skipUv2Cache && entityId) {
    const fast = tryApplyPrecomputedAoUv2(geos, normGeos, entityId, size, packSize);
    if (fast) return fast;
  }
  const tris = extractAtlasTriangles(geos);
  const edgeMap = buildEdgeAdjacency(tris);
  const visited = new Uint8Array(tris.length);
  const charts = [];
  for (let ti = 0; ti < tris.length; ti++) {
    if (visited[ti]) continue;
    const { members, avgN } = growChart(ti, tris, edgeMap, visited, flatDot, patchDot, maxPatchTris);
    charts.push(projectChart2D(members, avgN, tris, charts.length + 1));
  }
  const { placed, ppm } = packChartsMaxRects(charts, packSize, gutterPx, hintPpm);
  if (!placed)
    throw new Error(`[aoAtlasUnwrapper] Unable to pack ${charts.length} charts into ${packSize}x${packSize}`);
  const uvArrs = normGeos.map((g) => new Float32Array((g?.attributes?.position?.count || 0) * 2));
  const invPack = 1 / packSize;
  for (const ch of charts) writeChartUvs(ch, placed.get(ch.id), tris, uvArrs, ppm, invPack, rect);
  for (let gi = 0; gi < normGeos.length; gi++) {
    if (normGeos[gi]?.attributes?.position) {
      normGeos[gi].setAttribute('aAoUv', new THREE.Float32BufferAttribute(uvArrs[gi], 2));
    }
  }
  const geomHash = hashAoAtlasGeometry(geos, size);
  if (!skipUv2Cache && entityId) tryApplyPrecomputedAoBent(geos, normGeos, entityId, size, geomHash);
  return {
    tris,
    charts,
    placed,
    size: packSize,
    ppm: +ppm.toFixed(2),
    exactPpm: ppm,
    cmPerPx: +(100 / ppm).toFixed(1),
    geomHash,
    fromCache: false,
  };
}
