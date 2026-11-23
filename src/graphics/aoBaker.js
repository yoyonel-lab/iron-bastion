import * as THREE from 'three';
import { clamp } from '../core/math.js';

const MAX_OCCLUDERS = 48;

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _triN = new THREE.Vector3();
const _nMat = new THREE.Matrix3();

const bakeStats = {
  assembliesBaked: 0,
  meshesBaked: 0,
  vertsBaked: 0,
  totalMs: 0,
  bufferBytes: 0,
};

/** Returns cumulative boot-time vertex AO baking metrics for QA probes and profiling. */
export function getAoBakeStats() {
  return { ...bakeStats };
}

/** Resets cumulative vertex AO baking counters (for deterministic unit testing). */
export function resetAoBakeStats() {
  bakeStats.assembliesBaked = 0;
  bakeStats.meshesBaked = 0;
  bakeStats.vertsBaked = 0;
  bakeStats.totalMs = 0;
  bakeStats.bufferBytes = 0;
}

function getTransformMatrix(entry) {
  if (entry.matrix) return entry.matrix;
  if (entry.mesh) {
    entry.mesh.updateMatrixWorld?.(true);
    return entry.mesh.matrixWorld;
  }
  return null;
}

function countAssemblyTriangles(normalized) {
  let total = 0;
  for (let i = 0; i < normalized.length; i++) {
    const geo = normalized[i].geo;
    const count = geo.index ? geo.index.count : geo.attributes.position.count;
    total += Math.floor(count / 3);
  }
  return total;
}

function appendSampledDiscs(geo, mat, strideStep, areaScale, outDiscs, offset) {
  const pos = geo.attributes.position;
  const idx = geo.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  let write = offset;

  for (let t = 0; t < triCount; t += strideStep) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    _vA.fromBufferAttribute(pos, i0);
    _vB.fromBufferAttribute(pos, i1);
    _vC.fromBufferAttribute(pos, i2);
    if (mat) {
      _vA.applyMatrix4(mat);
      _vB.applyMatrix4(mat);
      _vC.applyMatrix4(mat);
    }
    _e1.subVectors(_vB, _vA);
    _e2.subVectors(_vC, _vA);
    _triN.crossVectors(_e1, _e2);
    const area2 = _triN.length();
    if (area2 < 1e-6) continue;
    _triN.divideScalar(area2);
    if (write + 7 > outDiscs.length) break;
    outDiscs[write++] = (_vA.x + _vB.x + _vC.x) / 3;
    outDiscs[write++] = (_vA.y + _vB.y + _vC.y) / 3;
    outDiscs[write++] = (_vA.z + _vB.z + _vC.z) / 3;
    outDiscs[write++] = _triN.x;
    outDiscs[write++] = _triN.y;
    outDiscs[write++] = _triN.z;
    outDiscs[write++] = area2 * 0.5 * areaScale;
  }
  return write;
}

function buildOccluderBuffer(normalized, maxOccluders) {
  const totalTris = countAssemblyTriangles(normalized);
  if (totalTris === 0) return { buf: new Float32Array(0), len: 0 };
  const strideStep = Math.max(1, Math.ceil(totalTris / maxOccluders));
  const maxSamples = Math.min(totalTris, maxOccluders + normalized.length);
  const buf = new Float32Array(maxSamples * 7);
  let len = 0;
  for (let i = 0; i < normalized.length; i++) {
    len = appendSampledDiscs(normalized[i].geo, normalized[i].mat, strideStep, strideStep, buf, len);
  }
  return { buf, len };
}

function evalDiscOcclusion(discs, discsLen, px, py, pz, nx, ny, nz, radius2, invRadius2) {
  let occ = 0;
  for (let o = 0; o < discsLen; o += 7) {
    const dx = discs[o] - px;
    const dy = discs[o + 1] - py;
    const dz = discs[o + 2] - pz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < 1e-4 || d2 > radius2) continue;

    const invD = 1 / Math.sqrt(d2);
    const rx = dx * invD;
    const ry = dy * invD;
    const rz = dz * invD;
    const cosReceiver = rx * nx + ry * ny + rz * nz;
    if (cosReceiver <= 0.08) continue;

    // Bunnell solid-angle disc form factor with smooth quadratic radial falloff
    const area = discs[o + 6];
    const cosEmitter = -(rx * discs[o + 3] + ry * discs[o + 4] + rz * discs[o + 5]);
    const emitWeight = cosEmitter > 0 ? 0.32 + 0.68 * cosEmitter : 0.32;
    const solidAngle = area / (3.14159265 * d2 + area);
    const distFade = 1.0 - d2 * invRadius2;
    occ += solidAngle * cosReceiver * emitWeight * distFade;
  }
  return occ;
}

function bakeSingleGeometry(geo, mat, discs, discsLen, opts) {
  const pos = geo?.attributes?.position;
  const norm = geo?.attributes?.normal;
  if (!pos || !norm) return 0;

  const { radius, strength, minAo, hemiWeight, groundY, groundHeight, groundStrength, upBiasY } = opts;
  const radius2 = radius * radius;
  const invRadius2 = 1 / radius2;
  const vertCount = pos.count;
  const occBytes = new Uint8Array(vertCount);
  const pa = pos.array;
  const na = norm.array;
  const me = mat ? mat.elements : null;
  let ne = null;
  if (mat) {
    _nMat.getNormalMatrix(mat);
    ne = _nMat.elements;
  }

  for (let i = 0; i < vertCount; i++) {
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
      const invLen = 1 / (Math.hypot(tnx, tny, tnz) + 1e-8);
      nx = tnx * invLen;
      ny = tny * invLen;
      nz = tnz * invLen;
    }

    const discOcc = evalDiscOcclusion(discs, discsLen, px, py, pz, nx, ny, nz, radius2, invRadius2);
    const structAo = Math.exp(-discOcc * strength * 1.45);

    const skyFactor = clamp((ny + upBiasY) * 0.5 + 0.5, 0, 1);
    const hemiAo = 1.0 - hemiWeight + hemiWeight * (0.42 + 0.58 * skyFactor);

    let groundAo = 1.0;
    if (groundY !== null && groundHeight > 0) {
      const hAbove = clamp((py - groundY) / groundHeight, 0, 1);
      const downFacing = clamp(0.72 - ny * 0.28, 0.32, 1.0);
      groundAo = 1.0 - (1.0 - hAbove) * (1.0 - hAbove) * Math.min(0.72, groundStrength * 1.35) * downFacing;
    }

    const ao = clamp(structAo * hemiAo * groundAo, minAo, 1.0);
    // Stored as inverted occlusion [0=fully lit, 255=fully occluded] so unbound WebGL2 default (0) = 1.0 lit
    occBytes[i] = clamp(Math.round((1.0 - ao) * 255), 0, 255);
  }

  geo.setAttribute('aAoOcc', new THREE.Uint8BufferAttribute(occBytes, 1, true));
  return vertCount;
}

/**
 * Bakes deterministic structural per-vertex Ambient Occlusion (`aAoOcc`, Uint8 normalized)
 * across an assembly of co-occluding BufferGeometries or Meshes once at boot.
 * Uses L1-cache-resident strided Bunnell solid-angle triangle discs (energy-conserving area scale),
 * combined with sky hemisphere visibility and optional ground/waterline contact darkening.
 */
export function bakeAssemblyVertexAO(entries, options = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const opts = {
    radius: options.radius ?? 2.6,
    strength: options.strength ?? 1.95,
    minAo: options.minAo ?? 0.18,
    hemiWeight: options.hemiWeight ?? 0.48,
    upBiasY: options.upBiasY ?? 0.0,
    groundY: options.groundY ?? null,
    groundHeight: options.groundHeight ?? 3.2,
    groundStrength: options.groundStrength ?? 0.48,
    maxOccluders: options.maxOccluders ?? MAX_OCCLUDERS,
  };

  const normalized = [];
  for (let i = 0; i < entries.length; i++) {
    const raw = entries[i];
    if (!raw) continue;
    const geo = raw.geometry || (raw.isBufferGeometry ? raw : null);
    if (!geo?.attributes?.position) continue;
    if (!geo.attributes.normal) geo.computeVertexNormals();
    normalized.push({ geo, mat: getTransformMatrix(raw) });
  }
  if (normalized.length === 0) return { meshes: 0, verts: 0, ms: 0 };

  const { buf: discs, len: discsLen } = buildOccluderBuffer(normalized, opts.maxOccluders);
  let totalVerts = 0;
  for (let i = 0; i < normalized.length; i++) {
    totalVerts += bakeSingleGeometry(normalized[i].geo, normalized[i].mat, discs, discsLen, opts);
  }

  const elapsed = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
  bakeStats.assembliesBaked++;
  bakeStats.meshesBaked += normalized.length;
  bakeStats.vertsBaked += totalVerts;
  bakeStats.totalMs += elapsed;
  bakeStats.bufferBytes += totalVerts;
  return { meshes: normalized.length, verts: totalVerts, ms: elapsed };
}

/**
 * Convenience wrapper that traverses a Three.js Group/Object3D hierarchy, collects all
 * opaque MeshStandard/Physical geometries with their transforms relative to `root`, and
 * bakes mutual per-vertex structural AO in one pass.
 */
export function bakeGroupVertexAO(root, options = {}) {
  if (!root) return { meshes: 0, verts: 0, ms: 0 };
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const entries = [];
  const seen = new Set();
  const skipSet = options.skipMaterials ? new Set(options.skipMaterials) : null;

  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    if (obj.material?.isShaderMaterial || obj.material?.isMeshBasicMaterial) return;
    if (obj.material?.transparent && !options.includeTransparent) return;
    if (skipSet && skipSet.has(obj.material)) return;
    if (seen.has(obj.geometry)) return;
    seen.add(obj.geometry);
    const relMat = new THREE.Matrix4().multiplyMatrices(invRoot, obj.matrixWorld);
    entries.push({ geometry: obj.geometry, matrix: relMat });
  });

  return bakeAssemblyVertexAO(entries, options);
}
