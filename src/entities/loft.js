// @ts-check
import * as THREE from 'three';

/**
 * @typedef {Object} LoftStation
 * @property {number} z Longitudinal Z coordinate (m).
 * @property {number} hw Half-width at chine (m).
 * @property {number} topY Dorsal ridge Y coordinate (m).
 * @property {number} chineY Lateral chine Y coordinate (m).
 * @property {number} botY Ventral keel Y coordinate (m).
 * @property {number} [deckFrac=0.34] Upper deck shoulder fraction.
 * @property {number} [keelFrac=0.42] Lower keel shoulder fraction.
 *
 * @typedef {Object} LoftHullOptions
 * @property {boolean} [creased=true] Use split per-triangle normals/UVs instead of smooth rings.
 * @property {number} [uScale=1] Circumferential UV scale.
 * @property {number} [vScale=1] Longitudinal UV scale.
 * @property {boolean} [closedEnds=true] Cap front and rear station rings (creased mode).
 *
 * @typedef {[number, number, number]} Vec3Tuple
 * @typedef {[THREE.BufferGeometry, (Vec3Tuple | THREE.Matrix4)?, Vec3Tuple?, number?]} StaticPartEntry
 * @typedef {[THREE.BufferGeometry, number, (Vec3Tuple | THREE.Matrix4)?, Vec3Tuple?]} ColoredPartEntry
 *
 * @typedef {Object} ScenerySlotBase
 * @property {THREE.Object3D} mesh
 * @property {THREE.Vector3} prevPos
 * @property {THREE.Vector3} currPos
 * @property {THREE.Vector3} [basePos]
 * @property {string} kind
 * @property {boolean} flybyDone
 * @property {boolean} inScreen
 */

const RING_VERTEX_COUNT = 8;
const DEFAULT_DECK_FRAC = 0.34;
const DEFAULT_KEEL_FRAC = 0.42;
const CHINE_BLEND_FRAC = 0.28;
const DEFAULT_TILE_METERS = 8;
const DEFAULT_UV_OFFSET = 0.04;

const numOrUndef = (t) => (t === '_' || t === undefined ? undefined : Number(t));
const normStation = (s) =>
  Array.isArray(s)
    ? { z: s[0], hw: s[1], topY: s[2], chineY: s[3], botY: s[4], deckFrac: s[5], keelFrac: s[6] }
    : s;
const parseStations = (raw) =>
  typeof raw === 'string'
    ? raw
        .split(';')
        .map((r) => r.trim())
        .filter(Boolean)
        .map((r) => normStation(r.split(/\s+/).map(numOrUndef)))
    : raw.map(normStation);

function buildStationRing(s) {
  const df = s.deckFrac ?? DEFAULT_DECK_FRAC;
  const kf = s.keelFrac ?? DEFAULT_KEEL_FRAC;
  const tm = s.topY + (s.chineY - s.topY) * CHINE_BLEND_FRAC;
  const bm = s.botY + (s.chineY - s.botY) * CHINE_BLEND_FRAC;
  const { z, hw, topY, chineY, botY } = s;
  return [
    [0, topY, z],
    [hw * df, tm, z],
    [hw, chineY, z],
    [hw * kf, bm, z],
    [0, botY, z],
    [-hw * kf, bm, z],
    [-hw, chineY, z],
    [-hw * df, tm, z],
  ];
}

/**
 * Creates an indexed `BufferGeometry` from flat position/UV arrays and triangle indices, then computes vertex normals.
 * @param {number[]} pos Flat XYZ coordinates.
 * @param {number[]} uvs Flat UV coordinates.
 * @param {number[]} indices Triangle index list.
 * @returns {THREE.BufferGeometry}
 */
export function makeIndexedGeo(pos, uvs, indices) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function appendCreasedHull(st, rings, { uScale, vScale, closedEnds }, pos, uvs, indices) {
  const [rc, n, zMin] = [st.length, RING_VERTEX_COUNT, st[0].z];
  const zSpan = Math.max(0.001, st[rc - 1].z - zMin);
  let vOff = 0;
  const tri = (a, b, c, ua, va, ub, vb, uc, vc) => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uvs.push(ua, va, ub, vb, uc, vc);
    indices.push(vOff, vOff + 1, vOff + 2);
    vOff += 3;
  };
  for (let r = 0; r < rc - 1; r++) {
    const [r0, r1] = [rings[r], rings[r + 1]];
    const [v0, v1] = [((st[r].z - zMin) / zSpan) * vScale, ((st[r + 1].z - zMin) / zSpan) * vScale];
    for (let j = 0; j < n; j++) {
      const [jn, u0, u1] = [(j + 1) % n, (j / n) * uScale, ((j + 1) / n) * uScale];
      tri(r0[j], r1[j], r1[jn], u0, v0, u0, v1, u1, v1);
      tri(r0[j], r1[jn], r0[jn], u0, v0, u1, v1, u1, v0);
    }
  }
  if (!closedEnds) return;
  const cap = (ring, s, flip) => {
    const [cy, sp] = [(s.topY + s.botY) * 0.5, Math.max(0.001, Math.max(s.hw * 2, s.topY - s.botY))];
    const uOf = (p) => 0.5 + (p[0] / sp) * uScale;
    const vOf = (p) => 0.5 + ((p[1] - cy) / sp) * vScale;
    for (let j = 0; j < n; j++) {
      const [p0, p1] = flip ? [ring[(j + 1) % n], ring[j]] : [ring[j], ring[(j + 1) % n]];
      tri([0, cy, s.z], p0, p1, 0.5, 0.5, uOf(p0), vOf(p0), uOf(p1), vOf(p1));
    }
  };
  cap(rings[0], st[0], false);
  cap(rings[rc - 1], st[rc - 1], true);
}

function appendSmoothHull(st, rings, { uScale, vScale }, pos, uvs, indices) {
  const [rc, n, zMin] = [st.length, RING_VERTEX_COUNT, st[0].z];
  const zSpan = Math.max(0.001, st[rc - 1].z - zMin);
  for (let r = 0; r < rc; r++) {
    const v = ((st[r].z - zMin) / zSpan) * vScale;
    for (let j = 0; j <= n; j++) {
      pos.push(...rings[r][j % n]);
      uvs.push((j / n) * uScale, v);
    }
  }
  for (let r = 0; r < rc - 1; r++)
    for (let j = 0; j < n; j++) {
      const a = r * (n + 1) + j;
      indices.push(a, a + n + 1, a + n + 2, a, a + n + 2, a + 1);
    }
}

/**
 * Skins longitudinal aerospace stations (objects, tuples, or `;`-delimited spec string) into a `BufferGeometry`.
 * @param {string | Array<LoftStation | number[]>} rawStations
 * @param {LoftHullOptions} [options={}]
 * @returns {THREE.BufferGeometry}
 */
export function buildLoftedHull(rawStations, options = {}) {
  const { creased = true, uScale = 1, vScale = 1, closedEnds = true } = options;
  const stations = parseStations(rawStations);
  const [rings, pos, uvs, indices] = [stations.map(buildStationRing), [], [], []];
  if (creased) appendCreasedHull(stations, rings, { uScale, vScale, closedEnds }, pos, uvs, indices);
  else appendSmoothHull(stations, rings, { uScale, vScale }, pos, uvs, indices);
  return makeIndexedGeo(pos, uvs, indices);
}

/**
 * Re-projects per-triangle UVs onto world-metric box planes (`1.0 UV = tileMeters`).
 * @param {THREE.BufferGeometry} geo Target geometry (mutated in place).
 * @param {number} [tileMeters=8] Metric repeat period per UV unit (m).
 * @param {number} [offset=0.04] UV origin bias to avoid exact seam wrap.
 * @returns {THREE.BufferGeometry}
 */
export function applyMetricBoxUvs(geo, tileMeters = DEFAULT_TILE_METERS, offset = DEFAULT_UV_OFFSET) {
  const pos = geo.attributes.position;
  let uv = geo.attributes.uv;
  if (!uv) {
    uv = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2);
    geo.setAttribute('uv', uv);
  }
  const idx = geo.index;
  const [triCount, invTile] = [Math.floor((idx ? idx.count : pos.count) / 3), 1 / Math.max(0.001, tileMeters)];
  for (let t = 0; t < triCount; t++) {
    const b = t * 3;
    const [i0, i1, i2] = idx ? [idx.getX(b), idx.getX(b + 1), idx.getX(b + 2)] : [b, b + 1, b + 2];
    const [x0, y0, z0] = [pos.getX(i0), pos.getY(i0), pos.getZ(i0)];
    const [e1x, e1y, e1z] = [pos.getX(i1) - x0, pos.getY(i1) - y0, pos.getZ(i1) - z0];
    const [e2x, e2y, e2z] = [pos.getX(i2) - x0, pos.getY(i2) - y0, pos.getZ(i2) - z0];
    const ax = Math.abs(e1y * e2z - e1z * e2y);
    const ay = Math.abs(e1z * e2x - e1x * e2z);
    const az = Math.abs(e1x * e2y - e1y * e2x);
    for (const vi of [i0, i1, i2]) {
      const [vx, vy, vz] = [pos.getX(vi), pos.getY(vi), pos.getZ(vi)];
      if (ay >= ax && ay >= az) uv.setXY(vi, vx * invTile + offset, vz * invTile + offset);
      else if (az >= ax) uv.setXY(vi, vx * invTile + offset, vy * invTile + offset);
      else uv.setXY(vi, vz * invTile + offset, vy * invTile + offset);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

/**
 * Evaluates a 6-point asymmetric airfoil cross-section ring at leading-edge origin `[x, y, z]`.
 * @param {Vec3Tuple} origin Leading-edge origin `[x, y, z]` (m).
 * @param {number} c Chord length along +Z (m).
 * @param {number} t Max thickness along Y (m).
 * @returns {Vec3Tuple[]}
 */
const AIRFOIL_PROFILE = ([x, y, z], c, t) => [
  [x, y, z],
  [x, y + t * 0.52, z + c * 0.28],
  [x, y + t * 0.18, z + c * 0.72],
  [x, y, z + c],
  [x, y - t * 0.14, z + c * 0.72],
  [x, y - t * 0.42, z + c * 0.28],
];

/**
 * Builds a continuous watertight multi-station swept 6-point airfoil (end-caps at root and tip only, zero internal bulkheads; automatically preserves outward winding).
 * @param {Array<[Vec3Tuple, number, number]>} stations Ordered `[leadingEdgePos, chord, thickness]` stations (m).
 * @returns {THREE.BufferGeometry}
 */
export function buildSweptAirfoilStrip(stations) {
  const rings = stations.map(([p, c, t]) => AIRFOIL_PROFILE(p, c, t));
  const last = stations.length - 1;
  const [flip, pos, uvs, idx] = [stations[last][0][0] < stations[0][0][0], [], [], []];
  let vOff = 0;
  const tri = (a, b, c, ua, va, ub, vb, uc, vc) => {
    const [p1, p2] = flip ? [c, b] : [b, c];
    pos.push(...a, ...p1, ...p2);
    uvs.push(ua, va, flip ? uc : ub, flip ? vc : vb, flip ? ub : uc, flip ? vb : vc);
    idx.push(vOff, vOff + 1, vOff + 2);
    vOff += 3;
  };
  for (let k = 0; k < last; k++) {
    const [r0, r1, u0, u1] = [rings[k], rings[k + 1], k / last, (k + 1) / last];
    for (let i = 0; i < 6; i++) {
      const inx = (i + 1) % 6;
      tri(r0[i], r0[inx], r1[inx], u0, i / 6, u0, (i + 1) / 6, u1, (i + 1) / 6);
      tri(r0[i], r1[inx], r1[i], u0, i / 6, u1, (i + 1) / 6, u1, i / 6);
    }
  }
  const [rp, rch] = stations[0];
  const [tp, tch] = stations[last];
  const rc = [rp[0], rp[1], rp[2] + rch * 0.45];
  const tc = [tp[0], tp[1], tp[2] + tch * 0.45];
  for (let i = 0; i < 6; i++) {
    const inx = (i + 1) % 6;
    tri(rc, rings[0][inx], rings[0][i], 0, 0.5, 0, (i + 1) / 6, 0, i / 6);
    tri(tc, rings[last][i], rings[last][inx], 1, 0.5, 1, i / 6, 1, (i + 1) / 6);
  }
  return makeIndexedGeo(pos, uvs, idx);
}

/**
 * Builds a swept, tapered 6-point airfoil blade between two 3D airfoil chords (automatically preserves outward winding for left/right spans).
 * @param {Vec3Tuple} rootPos Root leading-edge position (m).
 * @param {number} rootChord Root chord length along +Z (m).
 * @param {number} rootThick Root max thickness along Y (m).
 * @param {Vec3Tuple} tipPos Tip leading-edge position (m).
 * @param {number} tipChord Tip chord length along +Z (m).
 * @param {number} tipThick Tip max thickness along Y (m).
 * @returns {THREE.BufferGeometry}
 */
export function buildSweptAirfoil(rootPos, rootChord, rootThick, tipPos, tipChord, tipThick) {
  return buildSweptAirfoilStrip([
    [rootPos, rootChord, rootThick],
    [tipPos, tipChord, tipThick],
  ]);
}

/**
 * Builds a mirrored `[-X, +X]` pair of swept airfoils.
 * @param {number} x0 Root |X| (m).
 * @param {number} y0 Root Y (m).
 * @param {number} z0 Root Z (m).
 * @param {number} rc Root chord (m).
 * @param {number} rt Root thickness (m).
 * @param {number} x1 Tip |X| (m).
 * @param {number} y1 Tip Y (m).
 * @param {number} z1 Tip Z (m).
 * @param {number} tc Tip chord (m).
 * @param {number} tt Tip thickness (m).
 * @returns {[THREE.BufferGeometry, THREE.BufferGeometry]}
 */
export const symFoil = (x0, y0, z0, rc, rt, x1, y1, z1, tc, tt) => [
  buildSweptAirfoil([-x0, y0, z0], rc, rt, [-x1, y1, z1], tc, tt),
  buildSweptAirfoil([x0, y0, z0], rc, rt, [x1, y1, z1], tc, tt),
];

function cloneAndTransformGeo(src, posOrMat, rot) {
  const g = src.index ? src.toNonIndexed() : src.clone();
  if (/** @type {{ isMatrix4?: boolean } | undefined} */ (posOrMat)?.isMatrix4) {
    return g.applyMatrix4(/** @type {THREE.Matrix4} */ (posOrMat));
  }
  if (rot) {
    if (rot[0]) g.rotateX(rot[0]);
    if (rot[1]) g.rotateY(rot[1]);
    if (rot[2]) g.rotateZ(rot[2]);
  }
  if (posOrMat) {
    const p = /** @type {Vec3Tuple} */ (posOrMat);
    g.translate(p[0] || 0, p[1] || 0, p[2] || 0);
  }
  return g;
}

function copyMergedGeoAttrs(g, partId, off, { posArr, normArr, uvArr, partIdArr, aoOccArr, colArr }) {
  const cnt = g.attributes.position.count;
  posArr.set(g.attributes.position.array, off * 3);
  normArr.set(g.attributes.normal.array, off * 3);
  if (g.attributes.uv) uvArr.set(g.attributes.uv.array, off * 2);
  if (partIdArr) partIdArr.fill(partId, off, off + cnt);
  if (aoOccArr && g.attributes.aAoOcc) aoOccArr.set(g.attributes.aAoOcc.array, off);
  if (colArr && g.attributes.color) colArr.set(g.attributes.color.array, off * 3);
  g.dispose();
  return off + cnt;
}

/**
 * Merges static `[geometry, posOrMatrix4?, rot?, partId?]` parts into one non-indexed `BufferGeometry`,
 * preserving optional `aPartId`, `aAoOcc`, and `color` attributes.
 * @param {StaticPartEntry[]} parts
 * @param {{ withPartId?: boolean }} [options={}]
 * @returns {THREE.BufferGeometry}
 */
export function mergeStaticGeometry(parts, options = {}) {
  const emitPartId = Boolean(options.withPartId || parts.some((p) => p[3] !== undefined));
  const geos = parts.map(([s, p, r, partId = 0]) => ({ g: cloneAndTransformGeo(s, p, r), partId }));
  const tv = geos.reduce((s, { g }) => s + g.attributes.position.count, 0);
  const bufs = {
    posArr: new Float32Array(tv * 3),
    normArr: new Float32Array(tv * 3),
    uvArr: new Float32Array(tv * 2),
    partIdArr: emitPartId ? new Float32Array(tv) : null,
    aoOccArr: geos.some(({ g }) => g.attributes.aAoOcc) ? new Uint8Array(tv) : null,
    colArr: geos.some(({ g }) => g.attributes.color) ? new Float32Array(tv * 3).fill(1) : null,
  };
  let off = 0;
  for (const { g, partId } of geos) off = copyMergedGeoAttrs(g, partId, off, bufs);
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(bufs.posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(bufs.normArr, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(bufs.uvArr, 2));
  if (bufs.partIdArr) merged.setAttribute('aPartId', new THREE.BufferAttribute(bufs.partIdArr, 1));
  if (bufs.aoOccArr) merged.setAttribute('aAoOcc', new THREE.Uint8BufferAttribute(bufs.aoOccArr, 1, true));
  if (bufs.colArr) merged.setAttribute('color', new THREE.BufferAttribute(bufs.colArr, 3));
  return merged;
}

function scaleWrapUvs(g, uTiles, vTiles) {
  const uv = g.attributes.uv;
  if (!uv) return;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * uTiles, uv.getY(i) * vTiles);
  uv.needsUpdate = true;
}

function applyMetricPartUvs(src, g, tileMeters, offset) {
  const p = /** @type {Record<string, any> | undefined} */ (/** @type {any} */ (src).parameters);
  if (src.type === 'CylinderGeometry' && p) {
    const avgR = ((p.radiusTop ?? 1) + (p.radiusBottom ?? 1)) * 0.5;
    scaleWrapUvs(
      g,
      Math.max(1, Math.round((2 * Math.PI * avgR) / tileMeters)),
      Math.max(0.25, (p.height ?? 1) / tileMeters)
    );
  } else if (src.type === 'SphereGeometry' && p) {
    const r = p.radius ?? 1;
    scaleWrapUvs(
      g,
      Math.max(1, Math.round((2 * Math.PI * r) / tileMeters)),
      Math.max(1, Math.round((Math.PI * r) / tileMeters))
    );
  } else if (src.type === 'TorusGeometry' && p) {
    scaleWrapUvs(
      g,
      Math.max(1, Math.round((2 * Math.PI * (p.radius ?? 1)) / tileMeters)),
      Math.max(1, Math.round((2 * Math.PI * (p.tube ?? 0.1)) / tileMeters))
    );
  } else {
    applyMetricBoxUvs(g, tileMeters, offset);
  }
}

/**
 * Merges static `[geometry, hexColor, pos?, rot?]` parts into a single vertex-colored `BufferGeometry`,
 * optionally projecting metric UVs when `tileMeters > 0`. Disposes cloned intermediate geometries (not caller `src`).
 * @param {ColoredPartEntry[]} parts
 * @param {number} [tileMeters=0] Metric UV tile size (m); `<= 0` omits UVs.
 * @param {number} [offset=0.04] Box UV origin offset.
 * @returns {THREE.BufferGeometry}
 */
export function mergeColoredGeometry(parts, tileMeters = 0, offset = DEFAULT_UV_OFFSET) {
  const color = new THREE.Color();
  const geos = parts.map(([src, hex, pos, rot]) => {
    const g = cloneAndTransformGeo(src, pos, rot);
    if (tileMeters > 0) applyMetricPartUvs(src, g, tileMeters, offset);
    return { g, hex };
  });
  const tv = geos.reduce((s, { g }) => s + g.attributes.position.count, 0);
  const posArr = new Float32Array(tv * 3);
  const normArr = new Float32Array(tv * 3);
  const colArr = new Float32Array(tv * 3);
  const uvArr = tileMeters > 0 ? new Float32Array(tv * 2) : null;
  let off = 0;
  for (const { g, hex } of geos) {
    const cnt = g.attributes.position.count;
    posArr.set(g.attributes.position.array, off * 3);
    normArr.set(g.attributes.normal.array, off * 3);
    if (uvArr && g.attributes.uv) uvArr.set(g.attributes.uv.array, off * 2);
    color.setHex(hex);
    for (let i = 0; i < cnt; i++) {
      const k = (off + i) * 3;
      [colArr[k], colArr[k + 1], colArr[k + 2]] = [color.r, color.g, color.b];
    }
    off += cnt;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
  if (uvArr) merged.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  return merged;
}

/**
 * Shorthand factory for `THREE.BoxGeometry`.
 * @param {ConstructorParameters<typeof THREE.BoxGeometry>} a
 * @returns {THREE.BoxGeometry}
 */
export const box = (...a) => new THREE.BoxGeometry(...a);

/**
 * Shorthand factory for `THREE.CylinderGeometry`.
 * @param {ConstructorParameters<typeof THREE.CylinderGeometry>} a
 * @returns {THREE.CylinderGeometry}
 */
export const cyl = (...a) => new THREE.CylinderGeometry(...a);

/**
 * Shorthand factory for `THREE.IcosahedronGeometry`.
 * @param {ConstructorParameters<typeof THREE.IcosahedronGeometry>} a
 * @returns {THREE.IcosahedronGeometry}
 */
export const ico = (...a) => new THREE.IcosahedronGeometry(...a);

/**
 * Shorthand factory for `THREE.OctahedronGeometry`.
 * @param {ConstructorParameters<typeof THREE.OctahedronGeometry>} a
 * @returns {THREE.OctahedronGeometry}
 */
export const oct = (...a) => new THREE.OctahedronGeometry(...a);

/**
 * Shorthand factory for `THREE.TorusGeometry`.
 * @param {ConstructorParameters<typeof THREE.TorusGeometry>} a
 * @returns {THREE.TorusGeometry}
 */
export const tor = (...a) => new THREE.TorusGeometry(...a);

/**
 * Shorthand factory for `THREE.SphereGeometry`.
 * @param {ConstructorParameters<typeof THREE.SphereGeometry>} a
 * @returns {THREE.SphereGeometry}
 */
export const sph = (...a) => new THREE.SphereGeometry(...a);

/**
 * Shorthand factory for `THREE.ConeGeometry`.
 * @param {ConstructorParameters<typeof THREE.ConeGeometry>} a
 * @returns {THREE.ConeGeometry}
 */
export const cone = (...a) => new THREE.ConeGeometry(...a);

/**
 * Merges static parts into a single `THREE.Mesh` bound to `material`.
 * @param {StaticPartEntry[]} parts
 * @param {THREE.Material | THREE.Material[] | null} material
 * @param {{ withPartId?: boolean }} [options]
 * @returns {THREE.Mesh}
 */
export const mergeStaticParts = (parts, material, options) =>
  new THREE.Mesh(mergeStaticGeometry(parts, options), /** @type {THREE.Material | THREE.Material[]} */ (material));

/**
 * Freezes an Object3D's local matrix updates and computes its matrix once.
 * @template {THREE.Object3D} T
 * @param {T} obj
 * @returns {T}
 */
export const freezeOne = (obj) => ((obj.matrixAutoUpdate = false), obj.updateMatrix(), obj);

/**
 * Freezes direct children of `root` except those listed in `animated`.
 * @template {THREE.Object3D} T
 * @param {T} root
 * @param {THREE.Object3D[]} [animated=[]]
 * @returns {T}
 */
export const freezeStaticMatrices = (root, animated = []) => {
  const skip = new Set(animated);
  for (const ch of root.children) if (!skip.has(ch)) freezeOne(ch);
  return root;
};

/**
 * Canonical transparent render-order slots: distant backdrops (-3..-1) < entity/water VFX (0..10)
 * < additive energy FX (11..13) < Ghost hologram overlay (19..21, non-interfering read-only).
 */
export const RENDER_ORDER = Object.freeze({
  GORGE_BACKDROP: -3,
  WATERFALL_CHUTES: -2,
  WATERFALL_MIST: -1,
  ADDITIVE_ENERGY_FX: 11,
  GHOST_DEPTH: 19,
  GHOST_HULL: 20,
  GHOST_PLUME: 21,
});

/**
 * Creates a `THREE.Mesh`, optionally attaches it to `parent`, and routes additive energy materials to `RENDER_ORDER.ADDITIVE_ENERGY_FX`.
 * @param {THREE.Object3D | null | undefined} parent
 * @param {THREE.BufferGeometry} geo
 * @param {THREE.Material | THREE.Material[]} mat
 * @param {Vec3Tuple} [pos] Local position (m).
 * @param {Vec3Tuple} [rot] Local Euler XYZ rotation (rad).
 * @param {Vec3Tuple} [scale] Local scale vector.
 * @returns {THREE.Mesh}
 */
export function addPart(parent, geo, mat, pos, rot, scale) {
  const m = new THREE.Mesh(geo, mat);
  const singleMat = /** @type {Partial<THREE.Material>} */ (mat);
  if (singleMat?.transparent && singleMat.blending === THREE.AdditiveBlending && singleMat.depthWrite === false) {
    m.renderOrder = RENDER_ORDER.ADDITIVE_ENERGY_FX;
  }
  if (pos) m.position.set(...pos);
  if (rot) m.rotation.set(...rot);
  if (scale) m.scale.set(...scale);
  if (parent) parent.add(m);
  return m;
}

/**
 * Creates a `THREE.Group` with optional local position/rotation and attaches it to `parent`.
 * @param {THREE.Object3D | null | undefined} parent
 * @param {Vec3Tuple} [pos]
 * @param {Vec3Tuple} [rot]
 * @returns {THREE.Group}
 */
export function addGroup(parent, pos, rot) {
  const g = new THREE.Group();
  if (pos) g.position.set(...pos);
  if (rot) g.rotation.set(...rot);
  if (parent) parent.add(g);
  return g;
}

/**
 * Merges static `parts` with `mat` and attaches the resulting mesh to `parent`.
 * @param {THREE.Object3D} parent
 * @param {StaticPartEntry[]} parts
 * @param {THREE.Material | THREE.Material[]} mat
 * @param {{ withPartId?: boolean }} [opts]
 * @returns {THREE.Mesh}
 */
export const addMerged = (parent, parts, mat, opts) => {
  const m = mergeStaticParts(parts, mat, opts);
  parent.add(m);
  return m;
};

/**
 * Variadic shorthand for `addMerged(parent, parts, mat)`.
 * @param {THREE.Object3D} parent
 * @param {THREE.Material | THREE.Material[]} mat
 * @param {...StaticPartEntry} parts
 * @returns {THREE.Mesh}
 */
export const addM = (parent, mat, ...parts) => addMerged(parent, parts, mat);

/**
 * Duplicates a static part entry across `[-x, +x]` symmetry.
 * @param {THREE.BufferGeometry} geo
 * @param {Vec3Tuple} pos
 * @param {Vec3Tuple} [rot]
 * @param {number} [pid] Optional `aPartId`.
 * @returns {StaticPartEntry[]}
 */
export const sym2 = (geo, [x, y, z], rot, pid) =>
  [-1, 1].map((s) => (pid === undefined ? [geo, [s * x, y, z], rot] : [geo, [s * x, y, z], rot, pid]));

/**
 * Wraps a uniform value as `{ value }`.
 * @template T
 * @param {T} value
 * @returns {{ value: T }}
 */
export const U = (value) => ({ value });

/**
 * Wraps each own enumerable property of `obj` into a Three.js uniform `{ value }` map.
 * @param {Record<string, any>} obj
 * @returns {Record<string, THREE.IUniform>}
 */
export const mkUniforms = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, { value: v }]));

/**
 * Builds an additive, non-depth-writing `MeshBasicMaterial` for energy/FX meshes.
 * @param {THREE.ColorRepresentation | Vec3Tuple} color
 * @param {number} opacity
 * @param {THREE.MeshBasicMaterialParameters} [extra]
 * @returns {THREE.MeshBasicMaterial}
 */
export const mkAdditiveMat = (color, opacity, extra) =>
  new THREE.MeshBasicMaterial({
    color: Array.isArray(color) ? new THREE.Color(...color) : color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    ...extra,
  });

/**
 * Builds a `THREE.ShaderMaterial` with an explicit `customProgramCacheKey` for WebGLProgram reuse.
 * @param {string} vertexShader
 * @param {string} fragmentShader
 * @param {Record<string, THREE.IUniform>} uniforms
 * @param {string} cacheKey
 * @param {THREE.ShaderMaterialParameters} [extra]
 * @returns {THREE.ShaderMaterial}
 */
export const mkShaderMat = (vertexShader, fragmentShader, uniforms, cacheKey, extra) =>
  Object.assign(new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, ...extra }), {
    customProgramCacheKey: () => cacheKey,
  });

/**
 * Disposes every `BufferGeometry` passed as rest arguments.
 * @param {...THREE.BufferGeometry} geos
 * @returns {void}
 */
export const disposeAll = (...geos) => geos.forEach((g) => g.dispose());

/**
 * Mutates every vertex of `geo` via `fn(posAttr, index, x, y, z)` and recomputes vertex normals.
 * @param {THREE.BufferGeometry} geo
 * @param {(pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number, x: number, y: number, z: number) => void} fn
 * @returns {THREE.BufferGeometry}
 */
export function perturbGeo(geo, fn) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) fn(pos, i, pos.getX(i), pos.getY(i), pos.getZ(i));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Creates a tracked scenery slot wrapper around a mesh or instanced proxy Object3D.
 * @param {THREE.Object3D} mesh
 * @param {string} kind
 * @returns {ScenerySlotBase}
 */
export const makeScenerySlot = (mesh, kind) => ({
  mesh,
  prevPos: mesh.position.clone(),
  currPos: mesh.position.clone(),
  basePos: mesh.position.clone(),
  kind,
  flybyDone: false,
  inScreen: false,
});

/**
 * Allocates an instanced proxy `Object3D` slot, appends it to `list` and `batch.slots`, and returns the slot.
 * @param {ScenerySlotBase[]} list
 * @param {{ slots: ScenerySlotBase[] }} batch
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {string} kind
 * @param {number} sc Uniform scale.
 * @param {number} rotY Yaw angle (rad).
 * @param {Record<string, any>} userData
 * @param {boolean} [visible=false]
 * @returns {ScenerySlotBase}
 */
export function pushInstancedSlot(list, batch, x, y, z, kind, sc, rotY, userData, visible = false) {
  const proxy = Object.assign(new THREE.Object3D(), { visible, userData });
  proxy.position.set(x, y, z);
  proxy.scale.setScalar(sc);
  proxy.rotation.y = rotY;
  const item = makeScenerySlot(proxy, kind);
  list.push(item);
  batch.slots.push(item);
  return item;
}

/**
 * Attaches LOD/instancing control hooks onto a biome scenery slot array.
 * @template {ScenerySlotBase[]} T
 * @param {T} list
 * @param {{ instancedMeshes: THREE.InstancedMesh[], batches: any[], sync: (ctx?: any) => void, getLodStats: () => any }} lodSys
 * @returns {T & { instancedMeshes: THREE.InstancedMesh[], shadowBatches: any[], syncInstances: (ctx?: any) => void, getLodStats: () => any }}
 */
export const attachLodApi = (list, lodSys) =>
  Object.assign(list, {
    instancedMeshes: lodSys.instancedMeshes,
    shadowBatches: lodSys.batches,
    syncInstances: lodSys.sync,
    getLodStats: lodSys.getLodStats,
  });

/**
 * Builds the shared boss telegraph + beam core/halo hierarchy under `root` (+Z forward).
 * @param {THREE.Object3D} root
 * @param {{
 *   len: number,
 *   telR: number,
 *   telCol: THREE.ColorRepresentation | Vec3Tuple,
 *   telOp: number,
 *   coreR: number,
 *   coreSegs: number,
 *   coreCol: Vec3Tuple,
 *   haloR: number,
 *   haloSegs: number,
 *   haloCol: THREE.ColorRepresentation | Vec3Tuple,
 *   haloOp: number,
 *   haloExtra?: THREE.MeshBasicMaterialParameters
 * }} s
 * @returns {{ pivot: THREE.Group, beamGroup: THREE.Group }}
 */
export function buildBossBeam(root, s) {
  const [rx, pivot, beamGroup, half] = [
    /** @type {Vec3Tuple} */ ([Math.PI / 2, 0, 0]),
    addGroup(root),
    addGroup(root),
    s.len * 0.5,
  ];
  pivot.visible = beamGroup.visible = false;
  freezeOne(
    addPart(pivot, cyl(s.telR, s.telR, 120, 8, 1, true), mkAdditiveMat(s.telCol, s.telOp), [0, 0, 60], rx)
  );
  addPart(
    beamGroup,
    cyl(s.coreR, s.coreR, s.len, s.coreSegs, 1, false),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(...s.coreCol) }),
    [0, 0, half],
    rx
  );
  addPart(
    beamGroup,
    cyl(s.haloR, s.haloR, s.len, s.haloSegs, 1, true),
    mkAdditiveMat(s.haloCol, s.haloOp, s.haloExtra),
    [0, 0, half],
    rx
  );
  freezeStaticMatrices(beamGroup);
  return { pivot, beamGroup };
}
