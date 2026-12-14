import * as THREE from 'three';
import { clamp } from '../core/math.js';

const [_vA, _vB, _vC, _e1, _e2, _triN] = Array.from({ length: 6 }, () => new THREE.Vector3());
const _nMat = new THREE.Matrix3();
const bakeStats = { assembliesBaked: 0, meshesBaked: 0, vertsBaked: 0, totalMs: 0, bufferBytes: 0 };

export const getAoBakeStats = () => ({ ...bakeStats });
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
    const cx = (_vA.x + _vB.x + _vC.x) / 3;
    const cy = (_vA.y + _vB.y + _vC.y) / 3;
    const cz = (_vA.z + _vB.z + _vC.z) / 3;
    outDiscs.set([cx, cy, cz, _triN.x, _triN.y, _triN.z, area2 * 0.5 * stride], w);
    w += 7;
  }
  return w;
}
function evalDiscOcclusion(discs, len, px, py, pz, nx, ny, nz, r2, invR2) {
  let occ = 0;
  for (let o = 0; o < len; o += 7) {
    const [dx, dy, dz] = [discs[o] - px, discs[o + 1] - py, discs[o + 2] - pz];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < 1e-4 || d2 > r2) continue;
    const invD = 1 / Math.sqrt(d2);
    const [rx, ry, rz] = [dx * invD, dy * invD, dz * invD];
    const cosR = rx * nx + ry * ny + rz * nz;
    if (cosR <= 0.08) continue;
    const area = discs[o + 6];
    const cosE = -(rx * discs[o + 3] + ry * discs[o + 4] + rz * discs[o + 5]);
    occ += (area / (3.14159265 * d2 + area)) * cosR * (cosE > 0 ? 0.32 + 0.68 * cosE : 0.32) * (1 - d2 * invR2);
  }
  return occ;
}
function bakeSingleGeometry(geo, mat, discs, discsLen, opts) {
  const [pos, norm] = [geo?.attributes?.position, geo?.attributes?.normal];
  if (!pos || !norm) return 0;
  const { radius, strength, minAo, hemiWeight, groundY, groundHeight, groundStrength, upBiasY } = opts;
  const [r2, invR2, n, pa, na] = [radius * radius, 1 / (radius * radius), pos.count, pos.array, norm.array];
  const [occBytes, me, ne] = [
    new Uint8Array(n),
    mat?.elements || null,
    mat ? _nMat.getNormalMatrix(mat).elements : null,
  ];
  const hasGround = groundY !== null && groundHeight > 0;
  const gScale = hasGround ? Math.min(0.72, groundStrength * 1.35) : 0;
  for (let i = 0; i < n; i++) {
    const k = i * 3;
    let [px, py, pz, nx, ny, nz] = [pa[k], pa[k + 1], pa[k + 2], na[k], na[k + 1], na[k + 2]];
    if (me) {
      const tx = me[0] * px + me[4] * py + me[8] * pz + me[12];
      const ty = me[1] * px + me[5] * py + me[9] * pz + me[13];
      const tz = me[2] * px + me[6] * py + me[10] * pz + me[14];
      [px, py, pz] = [tx, ty, tz];
      const tnx = ne[0] * nx + ne[3] * ny + ne[6] * nz;
      const tny = ne[1] * nx + ne[4] * ny + ne[7] * nz;
      const tnz = ne[2] * nx + ne[5] * ny + ne[8] * nz;
      const inv = 1 / (Math.hypot(tnx, tny, tnz) + 1e-8);
      [nx, ny, nz] = [tnx * inv, tny * inv, tnz * inv];
    }
    const structAo = Math.exp(
      -evalDiscOcclusion(discs, discsLen, px, py, pz, nx, ny, nz, r2, invR2) * strength * 1.45
    );
    const hemiAo = 1 - hemiWeight + hemiWeight * (0.42 + 0.58 * clamp((ny + upBiasY) * 0.5 + 0.5, 0, 1));
    let groundAo = 1;
    if (hasGround) {
      const h = 1 - clamp((py - groundY) / groundHeight, 0, 1);
      groundAo = 1 - h * h * gScale * clamp(0.72 - ny * 0.28, 0.32, 1);
    }
    occBytes[i] = clamp(Math.round((1 - clamp(structAo * hemiAo * groundAo, minAo, 1)) * 255), 0, 255);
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
export function bakeGroupVertexAO(root, options = {}) {
  if (!root) return { meshes: 0, verts: 0, ms: 0 };
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const [entries, seen, skip] = [[], new Set(), options.skipMaterials ? new Set(options.skipMaterials) : null];
  root.traverse((o) => {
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

/** Diagnostic read-only inspector: returns exact Bunnell disc occlusion rays for the nearest vertex to `worldPoint`. */
export function inspectGroupVertexAO(root, worldPoint, options = {}) {
  const opts = {
    radius: 4.8,
    strength: 1.5,
    minAo: 0.18,
    hemiWeight: 0.45,
    upBiasY: 0,
    groundY: 0,
    groundHeight: 2.8,
    groundStrength: 0.42,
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
  const [, py] = vtx.pos;
  const [, ny] = vtx.norm;
  const structAo = Math.exp(-occSum * opts.strength * 1.45);
  const hemiAo =
    1 - opts.hemiWeight + opts.hemiWeight * (0.42 + 0.58 * clamp((ny + opts.upBiasY) * 0.5 + 0.5, 0, 1));
  const hasGround = opts.groundY !== null && opts.groundHeight > 0;
  const gScale = hasGround ? Math.min(0.72, opts.groundStrength * 1.35) : 0;
  const h = hasGround ? 1 - clamp((py - opts.groundY) / opts.groundHeight, 0, 1) : 0;
  const groundAo = hasGround ? 1 - h * h * gScale * clamp(0.72 - ny * 0.28, 0.32, 1) : 1;
  const finalAo = clamp(structAo * hemiAo * groundAo, opts.minAo, 1);
  return {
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
