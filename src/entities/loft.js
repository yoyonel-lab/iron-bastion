import * as THREE from 'three';
import { lerp } from '../core/math.js';

function buildStationRing(s) {
  const df = s.deckFrac ?? 0.34;
  const kf = s.keelFrac ?? 0.42;
  return [
    [0, s.topY, s.z],
    [s.hw * df, lerp(s.topY, s.chineY, 0.28), s.z],
    [s.hw, s.chineY, s.z],
    [s.hw * kf, lerp(s.botY, s.chineY, 0.28), s.z],
    [0, s.botY, s.z],
    [-s.hw * kf, lerp(s.botY, s.chineY, 0.28), s.z],
    [-s.hw, s.chineY, s.z],
    [-s.hw * df, lerp(s.topY, s.chineY, 0.28), s.z],
  ];
}

function appendCreasedHull(stations, rings, { uScale, vScale, closedEnds }, pos, uvs, indices) {
  const ringCount = stations.length;
  const ptsPerRing = 8;
  const zMin = stations[0].z;
  const zSpan = Math.max(0.001, stations[ringCount - 1].z - zMin);
  let vOffset = 0;

  const pushTri = (a, b, c, ua, va, ub, vb, uc, vc) => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uvs.push(ua, va, ub, vb, uc, vc);
    indices.push(vOffset, vOffset + 1, vOffset + 2);
    vOffset += 3;
  };

  for (let r = 0; r < ringCount - 1; r++) {
    const r0 = rings[r];
    const r1 = rings[r + 1];
    const v0 = ((stations[r].z - zMin) / zSpan) * vScale;
    const v1 = ((stations[r + 1].z - zMin) / zSpan) * vScale;
    for (let j = 0; j < ptsPerRing; j++) {
      const jn = (j + 1) % ptsPerRing;
      const u0 = (j / ptsPerRing) * uScale;
      const u1 = ((j + 1) / ptsPerRing) * uScale;
      pushTri(r0[j], r1[j], r1[jn], u0, v0, u0, v1, u1, v1);
      pushTri(r0[j], r1[jn], r0[jn], u0, v0, u1, v1, u1, v0);
    }
  }

  if (!closedEnds) return;
  const front = rings[0];
  const fs = stations[0];
  const fcy = (fs.topY + fs.botY) * 0.5;
  const fc = [0, fcy, fs.z];
  const fSpan = Math.max(0.001, Math.max(fs.hw * 2, fs.topY - fs.botY));
  const back = rings[ringCount - 1];
  const bs = stations[ringCount - 1];
  const bcy = (bs.topY + bs.botY) * 0.5;
  const bc = [0, bcy, bs.z];
  const bSpan = Math.max(0.001, Math.max(bs.hw * 2, bs.topY - bs.botY));
  for (let j = 0; j < ptsPerRing; j++) {
    const jn = (j + 1) % ptsPerRing;
    const f0 = front[j];
    const f1 = front[jn];
    pushTri(
      fc,
      f0,
      f1,
      0.5,
      0.5,
      0.5 + (f0[0] / fSpan) * uScale,
      0.5 + ((f0[1] - fcy) / fSpan) * vScale,
      0.5 + (f1[0] / fSpan) * uScale,
      0.5 + ((f1[1] - fcy) / fSpan) * vScale
    );
    const b0 = back[jn];
    const b1 = back[j];
    pushTri(
      bc,
      b0,
      b1,
      0.5,
      0.5,
      0.5 + (b0[0] / bSpan) * uScale,
      0.5 + ((b0[1] - bcy) / bSpan) * vScale,
      0.5 + (b1[0] / bSpan) * uScale,
      0.5 + ((b1[1] - bcy) / bSpan) * vScale
    );
  }
}

function appendSmoothHull(stations, rings, { uScale, vScale }, pos, uvs, indices) {
  const ringCount = stations.length;
  const ptsPerRing = 8;
  const zMin = stations[0].z;
  const zSpan = Math.max(0.001, stations[ringCount - 1].z - zMin);

  for (let r = 0; r < ringCount; r++) {
    const v = ((stations[r].z - zMin) / zSpan) * vScale;
    for (let j = 0; j <= ptsPerRing; j++) {
      const pt = rings[r][j % ptsPerRing];
      pos.push(pt[0], pt[1], pt[2]);
      uvs.push((j / ptsPerRing) * uScale, v);
    }
  }
  const stride = ptsPerRing + 1;
  for (let r = 0; r < ringCount - 1; r++) {
    for (let j = 0; j < ptsPerRing; j++) {
      const a = r * stride + j;
      const b = (r + 1) * stride + j;
      const c = (r + 1) * stride + j + 1;
      const d = r * stride + j + 1;
      indices.push(a, b, c, a, c, d);
    }
  }
}

/**
 * Skins longitudinal aerospace stations into a crisp multi-chine BufferGeometry.
 * Station format: { z, hw, topY, chineY, botY, deckFrac?, keelFrac? }
 */
export function buildLoftedHull(stations, options = {}) {
  const { creased = true, uScale = 1, vScale = 1, closedEnds = true } = options;
  const rings = stations.map(buildStationRing);
  const pos = [];
  const uvs = [];
  const indices = [];

  if (creased) {
    appendCreasedHull(stations, rings, { uScale, vScale, closedEnds }, pos, uvs, indices);
  } else {
    appendSmoothHull(stations, rings, { uScale, vScale }, pos, uvs, indices);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function projectTriMetricUv(pos, uv, i0, i1, i2, invTile, offset) {
  const x0 = pos.getX(i0),
    y0 = pos.getY(i0),
    z0 = pos.getZ(i0);
  const e1x = pos.getX(i1) - x0,
    e1y = pos.getY(i1) - y0,
    e1z = pos.getZ(i1) - z0;
  const e2x = pos.getX(i2) - x0,
    e2y = pos.getY(i2) - y0,
    e2z = pos.getZ(i2) - z0;
  const ax = Math.abs(e1y * e2z - e1z * e2y);
  const ay = Math.abs(e1z * e2x - e1x * e2z);
  const az = Math.abs(e1x * e2y - e1y * e2x);

  const verts = [i0, i1, i2];
  for (let k = 0; k < 3; k++) {
    const vi = verts[k];
    const vx = pos.getX(vi);
    const vy = pos.getY(vi);
    const vz = pos.getZ(vi);
    if (ay >= ax && ay >= az) {
      uv.setXY(vi, vx * invTile + offset, vz * invTile + offset);
    } else if (az >= ax) {
      uv.setXY(vi, vx * invTile + offset, vy * invTile + offset);
    } else {
      uv.setXY(vi, vz * invTile + offset, vy * invTile + offset);
    }
  }
}

/**
 * Re-projects per-triangle UVs onto world-metric box planes (`1.0 UV = tileMeters`)
 * so wide/anisotropic architectural hulls keep isotropic 1:1 texel density and
 * non-degenerate tangent frames for ORMH AO & Steep Relief mapping.
 */
export function applyMetricBoxUvs(geo, tileMeters = 8.0, offset = 0.04) {
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const idx = geo.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  const invTile = 1 / Math.max(0.001, tileMeters);

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    projectTriMetricUv(pos, uv, i0, i1, i2, invTile, offset);
  }
  uv.needsUpdate = true;
  return geo;
}

/**
 * Builds a swept, tapered airfoil wing blade between two 3D airfoil chords.
 */
export function buildSweptAirfoil(rootPos, rootChord, rootThick, tipPos, tipChord, tipThick) {
  const profile = (origin, chord, thick) => {
    const [x, y, z] = origin;
    return [
      [x, y, z],
      [x, y + thick * 0.52, z + chord * 0.28],
      [x, y + thick * 0.18, z + chord * 0.72],
      [x, y, z + chord],
      [x, y - thick * 0.14, z + chord * 0.72],
      [x, y - thick * 0.42, z + chord * 0.28],
    ];
  };
  const r0 = profile(rootPos, rootChord, rootThick);
  const r1 = profile(tipPos, tipChord, tipThick);
  const mirrorSign = tipPos[0] >= rootPos[0] ? 1 : -1;

  const pos = [];
  const uvs = [];
  const indices = [];
  let vOff = 0;
  const addTri = (a, b, c, ua, va, ub, vb, uc, vc) => {
    const second = mirrorSign < 0 ? c : b;
    const third = mirrorSign < 0 ? b : c;
    const uSecond = mirrorSign < 0 ? uc : ub;
    const vSecond = mirrorSign < 0 ? vc : vb;
    const uThird = mirrorSign < 0 ? ub : uc;
    const vThird = mirrorSign < 0 ? vb : vc;
    pos.push(a[0], a[1], a[2], second[0], second[1], second[2], third[0], third[1], third[2]);
    uvs.push(ua, va, uSecond, vSecond, uThird, vThird);
    indices.push(vOff, vOff + 1, vOff + 2);
    vOff += 3;
  };

  const n = 6;
  const rc = [rootPos[0], rootPos[1], rootPos[2] + rootChord * 0.45];
  const tc = [tipPos[0], tipPos[1], tipPos[2] + tipChord * 0.45];
  for (let i = 0; i < n; i++) {
    const inx = (i + 1) % n;
    addTri(r0[i], r0[inx], r1[inx], 0, i / n, 0, (i + 1) / n, 1, (i + 1) / n);
    addTri(r0[i], r1[inx], r1[i], 0, i / n, 1, (i + 1) / n, 1, i / n);
    addTri(rc, r0[inx], r0[i], 0, 0.5, 0, (i + 1) / n, 0, i / n);
    addTri(tc, r1[i], r1[inx], 1, 0.5, 1, i / n, 1, (i + 1) / n);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function cloneAndTransformGeo(src, posOrMat, rot) {
  const g = src.index ? src.toNonIndexed() : src.clone();
  if (posOrMat && posOrMat.isMatrix4) {
    g.applyMatrix4(posOrMat);
    return g;
  }
  if (rot) {
    if (rot[0]) g.rotateX(rot[0]);
    if (rot[1]) g.rotateY(rot[1]);
    if (rot[2]) g.rotateZ(rot[2]);
  }
  if (posOrMat) g.translate(posOrMat[0] || 0, posOrMat[1] || 0, posOrMat[2] || 0);
  return g;
}

/**
 * Merges static [geometry, posOrMatrix4, rot, partId?] parts into one BufferGeometry.
 * When `withPartId` is true (or any entry carries a numeric `partId`), emits vertex attribute `aPartId`.
 */
export function mergeStaticGeometry(parts, options = {}) {
  const emitPartId = Boolean(options.withPartId || parts.some((p) => p[3] !== undefined));
  const geos = parts.map(([src, posOrMat, rot, partId = 0]) => ({
    g: cloneAndTransformGeo(src, posOrMat, rot),
    partId,
  }));
  let totalVerts = 0;
  let hasAo = false;
  for (const { g } of geos) {
    totalVerts += g.attributes.position.count;
    if (g.attributes.aAoOcc) hasAo = true;
  }
  const posArr = new Float32Array(totalVerts * 3);
  const normArr = new Float32Array(totalVerts * 3);
  const uvArr = new Float32Array(totalVerts * 2);
  const partIdArr = emitPartId ? new Float32Array(totalVerts) : null;
  const aoOccArr = hasAo ? new Uint8Array(totalVerts) : null;
  let off = 0;
  for (const { g, partId } of geos) {
    const cnt = g.attributes.position.count;
    posArr.set(g.attributes.position.array, off * 3);
    normArr.set(g.attributes.normal.array, off * 3);
    if (g.attributes.uv) uvArr.set(g.attributes.uv.array, off * 2);
    if (partIdArr) partIdArr.fill(partId, off, off + cnt);
    if (aoOccArr && g.attributes.aAoOcc) aoOccArr.set(g.attributes.aAoOcc.array, off);
    off += cnt;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  if (partIdArr) merged.setAttribute('aPartId', new THREE.BufferAttribute(partIdArr, 1));
  if (aoOccArr) merged.setAttribute('aAoOcc', new THREE.Uint8BufferAttribute(aoOccArr, 1, true));
  return merged;
}

/**
 * Merges static [geometry, hexColor, pos?, rot?] parts into a single vertex-colored BufferGeometry.
 */
export function mergeColoredGeometry(parts) {
  const color = new THREE.Color();
  const geos = parts.map(([src, hex, pos, rot]) => {
    const g = src.index ? src.toNonIndexed() : src.clone();
    if (rot) {
      if (rot[0]) g.rotateX(rot[0]);
      if (rot[1]) g.rotateY(rot[1]);
      if (rot[2]) g.rotateZ(rot[2]);
    }
    if (pos) g.translate(pos[0] || 0, pos[1] || 0, pos[2] || 0);
    return { g, hex };
  });
  let totalVerts = 0;
  for (const { g } of geos) totalVerts += g.attributes.position.count;
  const posArr = new Float32Array(totalVerts * 3);
  const normArr = new Float32Array(totalVerts * 3);
  const colArr = new Float32Array(totalVerts * 3);
  let off = 0;
  for (const { g, hex } of geos) {
    const cnt = g.attributes.position.count;
    posArr.set(g.attributes.position.array, off * 3);
    normArr.set(g.attributes.normal.array, off * 3);
    color.setHex(hex);
    for (let i = 0; i < cnt; i++) {
      const k = (off + i) * 3;
      colArr[k] = color.r;
      colArr[k + 1] = color.g;
      colArr[k + 2] = color.b;
    }
    off += cnt;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
  return merged;
}

/**
 * Merges static [geometry, posOrMatrix4, rot, partId?] parts sharing a material into one draw call.
 */
export function mergeStaticParts(parts, material, options) {
  return new THREE.Mesh(mergeStaticGeometry(parts, options), material);
}

/**
 * Freezes local matrices of all non-animated child meshes to skip per-frame Matrix4 compose().
 */
export function freezeStaticMatrices(root, animatedObjects = []) {
  const skip = new Set(animatedObjects);
  for (const child of root.children) {
    if (!skip.has(child)) {
      child.matrixAutoUpdate = false;
      child.updateMatrix();
    }
  }
  return root;
}
