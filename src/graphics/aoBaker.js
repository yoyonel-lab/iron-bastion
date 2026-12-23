// @ts-check
import * as THREE from 'three';
import { buildTriangleBvh, raycastBvh, TRI_FLAG_SOLID } from '../core/triangleBvh.js';
import { clamp } from '../core/math.js';

const [_vA, _vB, _vC, _e1, _e2, _triN] = Array.from({ length: 6 }, () => new THREE.Vector3());
const _nMat = new THREE.Matrix3();
/** Reusable scratch output for `evalVertexAoComponents` (consume immediately; do not retain reference). */
const _aoOut = { structAo: 1, hemiAo: 1, groundAo: 1, finalAo: 1 };
const bakeStats = { assembliesBaked: 0, meshesBaked: 0, vertsBaked: 0, totalMs: 0, bufferBytes: 0 };

/**
 * Returns a shallow snapshot of cumulative vertex AO baking counters (`assembliesBaked`, `meshesBaked`, `vertsBaked`, `totalMs`, `bufferBytes`).
 * @returns {{ assembliesBaked: number, meshesBaked: number, vertsBaked: number, totalMs: number, bufferBytes: number }} Bake statistics snapshot.
 */
export const getAoBakeStats = () => ({ ...bakeStats });

/**
 * Resets all cumulative vertex AO baking counters to zero.
 * @returns {void}
 */
export function resetAoBakeStats() {
  Object.assign(bakeStats, { assembliesBaked: 0, meshesBaked: 0, vertsBaked: 0, totalMs: 0, bufferBytes: 0 });
}
function appendSampledDiscs(geo, mat, stride, outDiscs, w) {
  const [pos, idx] = [geo.attributes.position, geo.index];
  const triCount = Math.floor((idx ? idx.count : pos.count) / 3);
  for (let t = 0; t < triCount; t += stride) {
    const b = t * 3;
    _vA.fromBufferAttribute(pos, idx ? idx.getX(b) : b);
    _vB.fromBufferAttribute(pos, idx ? idx.getX(b + 1) : b + 1);
    _vC.fromBufferAttribute(pos, idx ? idx.getX(b + 2) : b + 2);
    if (mat) {
      _vA.applyMatrix4(mat);
      _vB.applyMatrix4(mat);
      _vC.applyMatrix4(mat);
    }
    _triN.crossVectors(_e1.subVectors(_vB, _vA), _e2.subVectors(_vC, _vA));
    const area2 = _triN.length();
    if (area2 < 1e-6) continue;
    _triN.divideScalar(area2);
    if (w + 7 > outDiscs.length) break;
    outDiscs[w] = (_vA.x + _vB.x + _vC.x) / 3;
    outDiscs[w + 1] = (_vA.y + _vB.y + _vC.y) / 3;
    outDiscs[w + 2] = (_vA.z + _vB.z + _vC.z) / 3;
    outDiscs[w + 3] = _triN.x;
    outDiscs[w + 4] = _triN.y;
    outDiscs[w + 5] = _triN.z;
    outDiscs[w + 6] = area2 * 0.5 * stride;
    w += 7;
  }
  return w;
}
function evalDiscOcclusion(discs, len, px, py, pz, nx, ny, nz, r2, invR2) {
  let occ = 0;
  for (let o = 0; o < len; o += 7) {
    const dx = discs[o] - px;
    const dy = discs[o + 1] - py;
    const dz = discs[o + 2] - pz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < 1e-4 || d2 > r2) continue;
    const invD = 1 / Math.sqrt(d2);
    const rx = dx * invD;
    const ry = dy * invD;
    const rz = dz * invD;
    const cosR = rx * nx + ry * ny + rz * nz;
    if (cosR <= 0.08) continue;
    const area = discs[o + 6];
    const cosE = -(rx * discs[o + 3] + ry * discs[o + 4] + rz * discs[o + 5]);
    occ += (area / (3.14159265 * d2 + area)) * cosR * (cosE > 0 ? 0.32 + 0.68 * cosE : 0.32) * (1 - d2 * invR2);
  }
  return occ;
}
function evalVertexAoComponents(occSum, py, ny, opts, out = _aoOut) {
  const structAo = Math.exp(-occSum * opts.strength * 1.45);
  const hemiAo =
    1 - opts.hemiWeight + opts.hemiWeight * (0.42 + 0.58 * clamp((ny + opts.upBiasY) * 0.5 + 0.5, 0, 1));
  let groundAo = 1;
  if (opts.groundY !== null && opts.groundHeight > 0) {
    const gScale = Math.min(0.72, opts.groundStrength * 1.35);
    const h = 1 - clamp((py - opts.groundY) / opts.groundHeight, 0, 1);
    groundAo = 1 - h * h * gScale * clamp(0.72 - ny * 0.28, 0.32, 1);
  }
  out.structAo = structAo;
  out.hemiAo = hemiAo;
  out.groundAo = groundAo;
  out.finalAo = clamp(structAo * hemiAo * groundAo, opts.minAo, 1);
  return out;
}

function bakeSingleGeometry(geo, mat, discs, discsLen, opts) {
  const pos = geo?.attributes?.position;
  const norm = geo?.attributes?.normal;
  if (!pos || !norm) return 0;
  const r2 = opts.radius * opts.radius;
  const invR2 = 1 / r2;
  const n = pos.count;
  const pa = pos.array;
  const na = norm.array;
  const occBytes = new Uint8Array(n);
  const me = mat?.elements || null;
  const ne = mat ? _nMat.getNormalMatrix(mat).elements : null;
  for (let i = 0; i < n; i++) {
    const k = i * 3;
    let px = pa[k];
    let py = pa[k + 1];
    let pz = pa[k + 2];
    let nx = na[k];
    let ny = na[k + 1];
    let nz = na[k + 2];
    if (me) {
      const tx = me[0] * px + me[4] * py + me[8] * pz + me[12];
      const ty = me[1] * px + me[5] * py + me[9] * pz + me[13];
      const tz = me[2] * px + me[6] * py + me[10] * pz + me[14];
      px = tx;
      py = ty;
      pz = tz;
      const tnx = ne[0] * nx + ne[3] * ny + ne[6] * nz;
      const tny = ne[1] * nx + ne[4] * ny + ne[7] * nz;
      const tnz = ne[2] * nx + ne[5] * ny + ne[8] * nz;
      const inv = 1 / (Math.hypot(tnx, tny, tnz) + 1e-8);
      nx = tnx * inv;
      ny = tny * inv;
      nz = tnz * inv;
    }
    const occSum = evalDiscOcclusion(discs, discsLen, px, py, pz, nx, ny, nz, r2, invR2);
    const finalAo = evalVertexAoComponents(occSum, py, ny, opts, _aoOut).finalAo;
    occBytes[i] = clamp(Math.round((1 - finalAo) * 255), 0, 255);
  }
  geo.setAttribute('aAoOcc', new THREE.Uint8BufferAttribute(occBytes, 1, true));
  return n;
}
function buildDiscBuffer(normalized, maxOccluders) {
  let totalTris = 0;
  for (const { geo } of normalized)
    totalTris += Math.floor((geo.index ? geo.index.count : geo.attributes.position.count) / 3);
  if (!totalTris) return [new Float32Array(0), 0];
  const stride = Math.max(1, Math.ceil(totalTris / maxOccluders));
  const discs = new Float32Array(Math.min(totalTris, maxOccluders + normalized.length) * 7);
  let len = 0;
  for (const { geo, mat } of normalized) len = appendSampledDiscs(geo, mat, stride, discs, len);
  return [discs, len];
}
/**
 * Vertex-level Bunnell disc-occlusion baker (runtime boot fallback & non-atlased parts).
 * Calibration `maxOccluders`:
 * - `48` (default): fast boot budget for standard corridor props/enemies (`< 1 ms` per assembly).
 * - `96`: medium architectural junctions (`createCanyonBridge` piers/deck contact in `canyonScenery.js`).
 * - `512`: hero assemblies (`createOilRig` / `createRadarBastion` SBX-1 in `scenery.js`) & ray inspector.
 * @param {Array<any>} entries - Geometries or mesh/matrix descriptors to bake together.
 * @param {Record<string, any>} [options={}] - Occlusion baking parameters.
 * @returns {{ meshes: number, verts: number, ms: number }} Baked mesh/vertex counts and duration (`ms`).
 */
export function bakeAssemblyVertexAO(entries, options = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const opts = { radius: 2.6, strength: 1.95, minAo: 0.18, hemiWeight: 0.48, upBiasY: 0, groundY: null };
  Object.assign(opts, { groundHeight: 3.2, groundStrength: 0.48, maxOccluders: 48 }, options);
  const normalized = [];
  for (const raw of entries) {
    const geo = raw?.geometry || (raw?.isBufferGeometry ? raw : null);
    if (!geo?.attributes?.position) continue;
    if (!geo.attributes.normal) geo.computeVertexNormals();
    if (!raw.matrix && raw.mesh) raw.mesh.updateMatrixWorld?.(true);
    normalized.push({ geo, mat: raw.matrix || raw.mesh?.matrixWorld || null });
  }
  if (!normalized.length) return { meshes: 0, verts: 0, ms: 0 };
  const [discs, discsLen] = buildDiscBuffer(normalized, opts.maxOccluders);
  let verts = 0;
  for (const { geo, mat } of normalized) verts += bakeSingleGeometry(geo, mat, discs, discsLen, opts);
  const ms = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
  bakeStats.assembliesBaked++;
  bakeStats.meshesBaked += normalized.length;
  bakeStats.vertsBaked += verts;
  bakeStats.totalMs += ms;
  bakeStats.bufferBytes += verts;
  return { meshes: normalized.length, verts, ms };
}
/**
 * Traverses a Three.js `Object3D` hierarchy, deduplicates shared geometries, and bakes per-vertex `aAoOcc`
 * in `root`-local space via `bakeAssemblyVertexAO`.
 * @param {THREE.Object3D | null | undefined} root - Hierarchy root.
 * @param {Record<string, any> & { skipMaterials?: Iterable<THREE.Material>, includeTransparent?: boolean }} [options={}] - Traversal & bake options.
 * @returns {{ meshes: number, verts: number, ms: number }} Baked mesh/vertex counts and duration (`ms`).
 */
export function bakeGroupVertexAO(root, options = {}) {
  if (!root) return { meshes: 0, verts: 0, ms: 0 };
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const [entries, seen, skip] = [[], new Set(), options.skipMaterials ? new Set(options.skipMaterials) : null];
  root.traverse((/** @type {any} */ o) => {
    const m = o.material;
    const bad =
      !o.isMesh ||
      !o.geometry ||
      m?.isShaderMaterial ||
      m?.isMeshBasicMaterial ||
      (m?.transparent && !options.includeTransparent);
    if (bad || skip?.has(m) || seen.has(o.geometry)) return;
    seen.add(o.geometry);
    entries.push({ geometry: o.geometry, matrix: new THREE.Matrix4().multiplyMatrices(invRoot, o.matrixWorld) });
  });
  return bakeAssemblyVertexAO(entries, options);
}

function collectOpaqueEntries(root, skipMaterials) {
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const [entries, seen, skip] = [[], new Set(), skipMaterials ? new Set(skipMaterials) : null];
  root.traverse((o) => {
    const m = o.material;
    const bad =
      !o.isMesh ||
      !o.geometry?.attributes?.position ||
      m?.isShaderMaterial ||
      m?.isMeshBasicMaterial ||
      m?.transparent;
    if (bad || skip?.has(m) || seen.has(o.geometry)) return;
    seen.add(o.geometry);
    entries.push({ geo: o.geometry, mat: new THREE.Matrix4().multiplyMatrices(invRoot, o.matrixWorld) });
  });
  return entries;
}

function scanGeoNearestVertex(geo, mat, localHit, localHitNorm, bestState) {
  const [pos, norm, occ] = [geo.attributes.position, geo.attributes.normal, geo.attributes.aAoOcc];
  const nMat = new THREE.Matrix3().getNormalMatrix(mat);
  const [v, n] = [new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mat);
    const d2 = v.distanceToSquared(localHit);
    if (d2 > bestState.score + 1e-4) continue;
    if (norm) n.fromBufferAttribute(norm, i).applyMatrix3(nMat).normalize();
    else n.set(0, 1, 0);
    const score = d2 + (localHitNorm ? (1 - n.dot(localHitNorm)) * 0.02 : 0);
    if (score >= bestState.score) continue;
    bestState.score = score;
    bestState.vtx = {
      pos: [v.x, v.y, v.z],
      norm: [n.x, n.y, n.z],
      bakedAo: occ ? 1 - (occ.normalized ? occ.getX(i) : occ.getX(i) / 255) : null,
    };
  }
}

function findNearestLocalVertex(entries, localHit, localHitNorm = null) {
  const state = { score: Infinity, vtx: null };
  for (const { geo, mat } of entries) scanGeoNearestVertex(geo, mat, localHit, localHitNorm, state);
  return state.vtx;
}

function collectDiscOcclusionRays(discs, len, vtx, radius) {
  const [px, py, pz] = vtx.pos;
  const [nx, ny, nz] = vtx.norm;
  const [r2, invR2] = [radius * radius, 1 / (radius * radius)];
  const rays = [];
  let occSum = 0;
  for (let o = 0; o < len; o += 7) {
    const [dx, dy, dz] = [discs[o] - px, discs[o + 1] - py, discs[o + 2] - pz];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < 1e-4 || d2 > r2) continue;
    const dist = Math.sqrt(d2);
    const invD = 1 / dist;
    const [rx, ry, rz] = [dx * invD, dy * invD, dz * invD];
    const cosR = rx * nx + ry * ny + rz * nz;
    if (cosR <= 0.08) continue;
    const area = discs[o + 6];
    const cosE = -(rx * discs[o + 3] + ry * discs[o + 4] + rz * discs[o + 5]);
    const contrib =
      (area / (3.14159265 * d2 + area)) * cosR * (cosE > 0 ? 0.32 + 0.68 * cosE : 0.32) * (1 - d2 * invR2);
    occSum += contrib;
    if (contrib > 0.002) rays.push({ target: [discs[o], discs[o + 1], discs[o + 2]], occ: contrib, cosR, dist });
  }
  rays.sort((a, b) => b.occ - a.occ);
  return { rays, occSum };
}

/**
 * Diagnostic read-only inspector: returns exact Bunnell disc occlusion rays for the nearest vertex to `worldPoint`.
 * @param {THREE.Object3D} root - Target assembly root.
 * @param {THREE.Vector3} worldPoint - World-space inspection point (`m`).
 * @param {Record<string, any>} [options={}] - Inspection & Bunnell model overrides.
 * @returns {Record<string, any> | null} Ray occlusion diagnostic payload or `null` if no opaque vertices exist.
 */
export function inspectGroupVertexAO(root, worldPoint, options = {}) {
  /** @type {Record<string, any>} */
  const opts = {
    radius: 4.8,
    strength: 1.5,
    minAo: 0.18,
    hemiWeight: 0.45,
    upBiasY: 0,
    groundY: 0,
    groundHeight: 2.8,
    groundStrength: 0.42,
    // High-fidelity disc budget (512) matching hero SBX-1/OilRig bakes for interactive ray inspection.
    maxOccluders: 512,
    maxRays: 64,
    ...options,
  };
  const entries = collectOpaqueEntries(root, opts.skipMaterials);
  if (!entries.length) return null;
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const localHit = worldPoint.clone().applyMatrix4(invRoot);
  const localHitNorm = opts.worldNormal
    ? opts.worldNormal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(invRoot)).normalize()
    : null;
  const vtx = findNearestLocalVertex(entries, localHit, localHitNorm);
  if (!vtx) return null;
  const [discs, len] = buildDiscBuffer(entries, opts.maxOccluders);
  const { rays, occSum } = collectDiscOcclusionRays(discs, len, vtx, opts.radius);
  const { structAo, hemiAo, groundAo, finalAo } = evalVertexAoComponents(occSum, vtx.pos[1], vtx.norm[1], opts);
  return {
    mode: 'vertex',
    origin: vtx.pos,
    normal: vtx.norm,
    radius: opts.radius,
    bakedAo: vtx.bakedAo,
    structAo,
    hemiAo,
    groundAo,
    finalAo,
    totalDiscs: rays.length,
    rays: rays.slice(0, opts.maxRays),
  };
}

function buildEntriesBvh(entries) {
  let count = 0;
  for (const { geo } of entries) {
    const idx = geo.index;
    count += Math.floor((idx ? idx.count : geo.attributes.position.count) / 3);
  }
  const [v0, v1, v2, norm] = Array.from({ length: 4 }, () => new Float32Array(count * 3));
  const flags = new Uint8Array(count).fill(TRI_FLAG_SOLID);
  const [a, b, c, ab, ac, fn] = Array.from({ length: 6 }, () => new THREE.Vector3());
  let t = 0;
  for (const { geo, mat } of entries) {
    const [pos, idx] = [geo.attributes.position, geo.index];
    const nTris = Math.floor((idx ? idx.count : pos.count) / 3);
    for (let i = 0; i < nTris; i++) {
      const [i0, i1, i2] = idx
        ? [idx.getX(i * 3), idx.getX(i * 3 + 1), idx.getX(i * 3 + 2)]
        : [i * 3, i * 3 + 1, i * 3 + 2];
      a.fromBufferAttribute(pos, i0).applyMatrix4(mat);
      b.fromBufferAttribute(pos, i1).applyMatrix4(mat);
      c.fromBufferAttribute(pos, i2).applyMatrix4(mat);
      fn.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a));
      const area2 = fn.length();
      if (area2 < 1e-6) continue;
      fn.divideScalar(area2);
      const o = t * 3;
      [v0[o], v0[o + 1], v0[o + 2]] = [a.x, a.y, a.z];
      [v1[o], v1[o + 1], v1[o + 2]] = [b.x, b.y, b.z];
      [v2[o], v2[o + 1], v2[o + 2]] = [c.x, c.y, c.z];
      [norm[o], norm[o + 1], norm[o + 2]] = [fn.x, fn.y, fn.z];
      t++;
    }
  }
  return buildTriangleBvh({
    count: t,
    v0: v0.subarray(0, t * 3),
    v1: v1.subarray(0, t * 3),
    v2: v2.subarray(0, t * 3),
    norm: norm.subarray(0, t * 3),
    flags: flags.subarray(0, t),
  });
}

function traceInspectRay(bvh, orig, dir, opts) {
  const { maxDist, contactDist, groundPlane } = opts;
  const hit = raycastBvh(bvh, orig[0], orig[1], orig[2], dir[0], dir[1], dir[2], maxDist, true);
  if (hit) {
    const fall = 1 - hit.t / maxDist;
    const tight = hit.t < contactDist ? 1 - hit.t / contactDist : 0;
    return {
      hit: true,
      dist: hit.t,
      occBroad: fall * Math.sqrt(fall),
      occContact: tight * tight,
      target: [orig[0] + dir[0] * hit.t, orig[1] + dir[1] * hit.t, orig[2] + dir[2] * hit.t],
    };
  }
  let occBroad = 0;
  let len = Math.min(maxDist * 0.42, 2.4);
  if (groundPlane && dir[1] < -0.02 && orig[1] > groundPlane.y) {
    const tG = (groundPlane.y - orig[1]) / dir[1];
    if (tG < maxDist) {
      const fall = 1 - tG / maxDist;
      occBroad = groundPlane.strength * fall * fall;
      len = Math.min(tG, len);
    }
  }
  return {
    hit: false,
    dist: len,
    occBroad,
    occContact: 0,
    target: [orig[0] + dir[0] * len, orig[1] + dir[1] * len, orig[2] + dir[2] * len],
  };
}

/** SSOT raytraced AO attenuation curve shared by `bake_ao_atlases.mjs` and `inspectGroupBakedAoRays`. */
export const BAKED_AO_MODEL_PARAMS = Object.freeze({
  contactDist: 1.8,
  broadWeight: 2.1,
  contactWeight: 2.8,
  rayBias: 0.04,
  hemiFloor: 0.78,
  minAo: 0.12,
});

const _inspectBvhCache = new WeakMap();

/**
 * SSOT golden-angle cosine-weighted hemisphere ray directions shared by offline baker and live BVH inspector.
 * @param {number} nRays - Number of hemisphere sample directions.
 * @returns {Float32Array} Packed local tangent-space unit vectors (`nRays * 3`).
 */
export function buildCosineHemisphereDirs(nRays) {
  const dirs = new Float32Array(nRays * 3);
  const phi = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < nRays; i++) {
    const u = (i + 0.5) / nRays;
    const r = Math.sqrt(u);
    const theta = i * phi;
    dirs[i * 3] = r * Math.cos(theta);
    dirs[i * 3 + 1] = r * Math.sin(theta);
    dirs[i * 3 + 2] = Math.sqrt(Math.max(0, 1 - u));
  }
  return dirs;
}

/**
 * SSOT structural + hemispherical AO evaluation curve shared by offline baker and live BVH inspector.
 * @param {number} occBroadSum - Sum of broad-range occlusion weights across `nRays`.
 * @param {number} occContactSum - Sum of close-contact occlusion weights across `nRays`.
 * @param {number} ny - Surface normal Y component in `[-1, 1]`.
 * @param {number} nRays - Total ray count.
 * @param {typeof BAKED_AO_MODEL_PARAMS} [params=BAKED_AO_MODEL_PARAMS] - AO curve parameters.
 * @returns {{ structAo: number, hemiAo: number, finalAo: number }} Component and clamped `[minAo, 1]` AO values.
 */
export function evalBakedAoFromSums(occBroadSum, occContactSum, ny, nRays, params = BAKED_AO_MODEL_PARAMS) {
  const structAo = Math.exp(
    -((occBroadSum / nRays) * params.broadWeight + (occContactSum / nRays) * params.contactWeight)
  );
  const hemiAo = params.hemiFloor + (1 - params.hemiFloor) * (ny * 0.5 + 0.5);
  return { structAo, hemiAo, finalAo: Math.min(1, Math.max(params.minAo, structAo * hemiAo)) };
}

/**
 * Diagnostic read-only inspector: traces 64 cosine-weighted hemisphere BVH rays at exact `worldPoint` (matches `bake_ao_atlases.mjs`).
 * @param {THREE.Object3D} root - Target assembly root.
 * @param {THREE.Vector3} worldPoint - World-space inspection point (`m`).
 * @param {Record<string, any>} [options={}] - Ray count, distance, and ground plane overrides.
 * @returns {Record<string, any> | null} BVH raytrace diagnostic payload or `null`.
 */
export function inspectGroupBakedAoRays(root, worldPoint, options = {}) {
  /** @type {typeof BAKED_AO_MODEL_PARAMS & Record<string, any>} */
  const opts = {
    nRays: 64,
    maxDist: 7.0,
    ...BAKED_AO_MODEL_PARAMS,
    groundPlane: { y: 0, strength: 0.36 },
    sampledMapAo: null,
    ...options,
  };
  const entries = collectOpaqueEntries(root, opts.skipMaterials);
  if (!entries.length) return null;
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const localHit = worldPoint.clone().applyMatrix4(invRoot);
  const localNorm = opts.worldNormal
    ? opts.worldNormal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(invRoot)).normalize()
    : new THREE.Vector3(0, 1, 0);
  const [nx, ny, nz] = [localNorm.x, localNorm.y, localNorm.z];
  const [upX, upY] = Math.abs(ny) < 0.9 ? [0, 1] : [1, 0];
  let [tx, ty, tz] = [upY * nz, -upX * nz, upX * ny - upY * nx];
  const tLen = Math.hypot(tx, ty, tz) || 1;
  [tx, ty, tz] = [tx / tLen, ty / tLen, tz / tLen];
  const [bx, by, bz] = [ny * tz - nz * ty, nz * tx - nx * tz, nx * ty - ny * tx];

  let bvh = !opts.skipMaterials ? _inspectBvhCache.get(root) : null;
  if (!bvh) {
    bvh = buildEntriesBvh(entries);
    if (!opts.skipMaterials) _inspectBvhCache.set(root, bvh);
  }
  const orig = [localHit.x + nx * opts.rayBias, localHit.y + ny * opts.rayBias, localHit.z + nz * opts.rayBias];
  const hemiDirs = buildCosineHemisphereDirs(opts.nRays);
  const rays = [];
  let [occBroadSum, occContactSum, hitCount] = [0, 0, 0];
  for (let i = 0; i < opts.nRays; i++) {
    const [lx, ly, lz] = [hemiDirs[i * 3], hemiDirs[i * 3 + 1], hemiDirs[i * 3 + 2]];
    const dir = [tx * lx + bx * ly + nx * lz, ty * lx + by * ly + ny * lz, tz * lx + bz * ly + nz * lz];
    const res = traceInspectRay(bvh, orig, dir, opts);
    occBroadSum += res.occBroad;
    occContactSum += res.occContact;
    if (res.hit) hitCount++;
    rays.push({ target: res.target, occ: res.occBroad + res.occContact, hit: res.hit, dist: res.dist });
  }
  const { structAo, hemiAo, finalAo } = evalBakedAoFromSums(occBroadSum, occContactSum, ny, opts.nRays, opts);
  rays.sort((a, b) => Number(b.hit) - Number(a.hit) || b.occ - a.occ);
  return {
    mode: 'bvh-pixel',
    origin: orig,
    normal: [nx, ny, nz],
    radius: opts.maxDist,
    bakedAo: opts.sampledMapAo,
    structAo,
    hemiAo,
    groundAo: 1,
    finalAo,
    hitCount,
    nRays: opts.nRays,
    totalDiscs: hitCount,
    rays,
  };
}
