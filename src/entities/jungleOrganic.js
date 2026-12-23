// @ts-check
import * as THREE from 'three';
import { makeIndexedGeo, mergeStaticGeometry, ico, oct } from './loft.js';

/**
 * @typedef {import('./loft.js').Vec3Tuple} Vec3Tuple
 * @typedef {import('./loft.js').StaticPartEntry} StaticPartEntry
 * @typedef {{ x: number, y: number, z: number, len?: number, swayX?: number, swayZ?: number }} LianaSpec
 */

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _scale = new THREE.Vector3();

function composeMat(px, py, pz, rx = 0, ry = 0, rz = 0, sc = 1) {
  _euler.set(rx, ry, rz);
  _quat.setFromEuler(_euler);
  _scale.setScalar(sc);
  return _mat4.compose(_pos.set(px, py, pz), _quat, _scale).clone();
}

/**
 * Builds a watertight curved Catmull-Rom tube linearly tapered from radius `r0` to `r1` (m) with closed end-caps.
 * @param {Array<THREE.Vector3 | Vec3Tuple>} pts Control points (m).
 * @param {number} r0 Start radius (m).
 * @param {number} r1 End radius (m).
 * @param {number} [radialSegs=5]
 * @returns {THREE.BufferGeometry}
 */
export function buildArchingTube(pts, r0, r1, radialSegs = 5) {
  const vecs = pts.map((p) =>
    /** @type {{ isVector3?: boolean }} */ (p).isVector3
      ? /** @type {THREE.Vector3} */ (p)
      : new THREE.Vector3(
          /** @type {Vec3Tuple} */ (p)[0],
          /** @type {Vec3Tuple} */ (p)[1],
          /** @type {Vec3Tuple} */ (p)[2]
        )
  );
  const curve = new THREE.CatmullRomCurve3(vecs);
  const tubularSegs = Math.max(3, Math.min(6, pts.length));
  const base = new THREE.TubeGeometry(curve, tubularSegs, 1, radialSegs, false);
  const bPos = base.attributes.position;
  const stride = radialSegs + 1;
  for (let i = 0; i <= tubularSegs; i++) {
    const t = i / tubularSegs;
    const r = r0 + (r1 - r0) * t;
    curve.getPointAt(t, _pos);
    for (let j = 0; j < stride; j++) {
      const vi = i * stride + j;
      bPos.setXYZ(
        vi,
        _pos.x + (bPos.getX(vi) - _pos.x) * r,
        _pos.y + (bPos.getY(vi) - _pos.y) * r,
        _pos.z + (bPos.getZ(vi) - _pos.z) * r
      );
    }
  }
  const pos = [...bPos.array];
  const uv = [...base.attributes.uv.array];
  const idx = [...base.index.array];
  const addCap = (t, ringBase, flip) => {
    curve.getPointAt(t, _pos);
    const cIdx = pos.length / 3;
    pos.push(_pos.x, _pos.y, _pos.z);
    uv.push(t, 0.5);
    for (let j = 0; j < radialSegs; j++) {
      const [a, b] = [ringBase + j, ringBase + j + 1];
      idx.push(cIdx, flip ? b : a, flip ? a : b);
    }
  };
  addCap(0, 0, false);
  addCap(1, tubularSegs * stride, true);
  base.dispose();
  return makeIndexedGeo(pos, uv, idx);
}

/**
 * Builds a sculpted arched tropical leaf frond with curved droop.
 * @param {number} [len=4.6] Frond length (m).
 * @param {number} [width=1.05] Half-width (m).
 * @param {number} [arch=1.15] Arch height (m).
 * @param {number} [segs=2] Span subdivisions.
 * @param {number} [startX=0] Stem apex X inset (m); `> 0` prevents center pinch.
 * @returns {THREE.BufferGeometry}
 */
export function buildOrganicFrond(len = 4.6, width = 1.05, arch = 1.15, segs = 2, startX = 0) {
  const pos = [startX, 0, 0];
  const uvs = [0, 0.5];
  const steps = segs + 1;
  for (let s = 1; s <= segs; s++) {
    const t = s / steps;
    const x = len * t;
    const w = width * Math.sin(Math.pow(t, 0.66) * Math.PI) * (s % 2 === 1 ? 1.08 : 0.88);
    const yMid = arch * (Math.sin(t * 2.15) - 1.12 * t * t);
    const yEdge = yMid - w * 0.25;
    pos.push(x, yMid, 0, x, yEdge, -w, x, yEdge, w);
    uvs.push(t, 0.5, t, 0, t, 1);
  }
  pos.push(len, arch * (Math.sin(2.15) - 1.12), 0);
  uvs.push(1, 0.5);
  const idx = [0, 1, 2, 0, 3, 1, 0, 2, 3];
  for (let r = 0; r < segs - 1; r++) {
    const b0 = 1 + r * 3;
    const b1 = b0 + 3;
    idx.push(
      b0,
      b1,
      b1 + 1,
      b0,
      b1 + 1,
      b0 + 1,
      b0,
      b0 + 2,
      b1 + 2,
      b0,
      b1 + 2,
      b1,
      b0 + 1,
      b1 + 1,
      b1 + 2,
      b0 + 1,
      b1 + 2,
      b0 + 2
    );
  }
  const last = 1 + (segs - 1) * 3;
  const tip = last + 3;
  idx.push(last, tip, last + 1, last, last + 2, tip, last + 1, tip, last + 2);
  return makeIndexedGeo(pos, uvs, idx);
}

function ruffleLobe(geo, amp, freq, phase) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const [x, y, z] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    const m = 1 + amp * Math.sin(x * freq + phase) * Math.cos(z * freq - y * 0.9 + phase * 0.7);
    pos.setXYZ(i, x * m, y * (0.9 + m * 0.1), z * m);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds an irregular ruffled multi-lobe canopy core with radiating serrated fronds.
 * @param {number} [radius=4.0] Horizontal canopy radius (m).
 * @param {number} [height=2.0] Vertical canopy thickness (m).
 * @param {number} [seed=1] Deterministic phase seed.
 * @param {{ detail?: number, fronds?: number, frondSegs?: number } | null} [opts=null]
 * @returns {THREE.BufferGeometry}
 */
export function buildLushCanopyBough(radius = 4.0, height = 2.0, seed = 1, opts = null) {
  const detail = opts?.detail ?? 0;
  const fronds = opts?.fronds ?? 5;
  const frondSegs = opts?.frondSegs ?? 2;
  const sy = height / Math.max(0.2, radius * 0.88);
  const core = ruffleLobe(ico(radius * 0.44, detail), 0.24, 0.95, seed * 1.7).scale(1.08, sy, 1.02);
  const lobeA = ruffleLobe(ico(radius * 0.34, 0), 0.22, 1.1, seed * 2.3).scale(1.1, sy * 0.92, 0.95);
  const lobeB = ruffleLobe(ico(radius * 0.31, 0), 0.22, 1.2, seed * 3.1).scale(0.95, sy * 0.95, 1.1);
  const frond = buildOrganicFrond(radius * 0.72, radius * 0.18, height * 0.38, frondSegs);
  const a1 = seed * 2.1;
  const a2 = a1 + 2.35;
  /** @type {StaticPartEntry[]} */
  const parts = [
    [core, [0, 0, 0]],
    [lobeA, [Math.cos(a1) * radius * 0.36, height * 0.12, Math.sin(a1) * radius * 0.34]],
    [lobeB, [Math.cos(a2) * radius * 0.32, -height * 0.08, Math.sin(a2) * radius * 0.32]],
  ];
  for (let i = 0; i < fronds; i++) {
    const yaw = (i / fronds) * Math.PI * 2 + Math.sin(seed * 3.1 + i * 1.7) * 0.22;
    const pitch = i % 2 === 0 ? 0.16 : -0.06;
    const roll = ((i % 3) - 1) * 0.12;
    parts.push([
      frond,
      composeMat(Math.cos(yaw) * radius * 0.22, height * 0.06, -Math.sin(yaw) * radius * 0.22, roll, yaw, pitch),
    ]);
  }
  const merged = mergeStaticGeometry(parts);
  [core, lobeA, lobeB, frond].forEach((g) => g.dispose());
  return merged;
}

/**
 * Builds a radiating arched tropical palm frond crown cluster (stem inset prevents apex pinch with zero bbox drift).
 * @param {number} [radius=3.8] Crown radius (m).
 * @param {number} [seed=0] Deterministic seed.
 * @param {number} [count=8] Frond count.
 * @param {number} [frondSegs=2] Frond span subdivisions.
 * @param {number} [radialOffset=0] Optional radial offset from origin (m).
 * @returns {THREE.BufferGeometry}
 */
export function buildPalmCrownCluster(radius = 3.8, seed = 0, count = 8, frondSegs = 2, radialOffset = 0) {
  const startX = radialOffset ? 0 : Math.min(0.32, radius * 0.14);
  const frond = buildOrganicFrond(radius, radius * 0.19, radius * 0.26, frondSegs, startX);
  /** @type {StaticPartEntry[]} */
  const parts = [];
  for (let i = 0; i < count; i++) {
    const yaw = (i / count) * Math.PI * 2 + Math.sin(seed * 4.3 + i * 2.1) * 0.18;
    const basePitch = i === count - 1 && count % 2 === 1 ? 0.04 : i % 2 === 0 ? 0.24 : -0.08;
    const pitch = basePitch + Math.cos(seed * 2.7 + i) * 0.08;
    const sc = 0.88 + ((i + seed) % 3) * 0.08;
    const ox = radialOffset ? Math.cos(yaw) * radialOffset : 0;
    const oz = radialOffset ? -Math.sin(yaw) * radialOffset : 0;
    parts.push([frond, composeMat(ox, 0, oz, 0, yaw, pitch, sc)]);
  }
  const merged = mergeStaticGeometry(parts);
  frond.dispose();
  return merged;
}

/**
 * Merges arched paletuvier mangrove stilt-root curves into one `BufferGeometry`.
 * @param {Array<Array<THREE.Vector3 | Vec3Tuple>>} rootCurves
 * @param {number} [r0=0.28] Base radius (m).
 * @param {number} [r1=0.11] Tip radius (m).
 * @param {number} [radialSegs=4]
 * @returns {THREE.BufferGeometry}
 */
export function buildMangroveRootCage(rootCurves, r0 = 0.28, r1 = 0.11, radialSegs = 4) {
  const tubes = rootCurves.map((pts) => buildArchingTube(pts, r0, r1, radialSegs));
  const merged = mergeStaticGeometry(tubes.map((t) => /** @type {StaticPartEntry} */ ([t])));
  tubes.forEach((t) => t.dispose());
  return merged;
}

/**
 * Merges slender hanging vine curves draping beneath canopy boughs.
 * @param {Array<Array<THREE.Vector3 | Vec3Tuple> | LianaSpec>} specs
 * @returns {THREE.BufferGeometry}
 */
export function buildHangingLianas(specs) {
  const curves = specs.map((s) =>
    Array.isArray(s)
      ? s
      : /** @type {Vec3Tuple[]} */ ([
          [s.x, s.y, s.z],
          [s.x + (s.swayX ?? 0.3) * 0.4, s.y - (s.len ?? 4.2) * 0.34, s.z - (s.swayZ ?? 0.2) * 0.3],
          [s.x - (s.swayX ?? 0.3) * 0.25, s.y - (s.len ?? 4.2) * 0.68, s.z + (s.swayZ ?? 0.2) * 0.45],
          [s.x + (s.swayX ?? 0.3) * 0.35, s.y - (s.len ?? 4.2), s.z + (s.swayZ ?? 0.2) * 0.15],
        ])
  );
  const tubes = curves.map((pts) => buildArchingTube(pts, 0.055, 0.025, 3));
  const merged = mergeStaticGeometry(tubes.map((t) => /** @type {StaticPartEntry} */ ([t])));
  tubes.forEach((t) => t.dispose());
  return merged;
}

function buildVictoriaPad(radius, segs = 10, notchAngle = 0) {
  const pos = [0, 0.04, 0, 0, 0.015, 0];
  const uvs = [0.5, 0.5, 0.5, 0.5];
  const span = Math.PI * 2 - 0.38;
  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const ang = notchAngle + 0.19 + u * span;
    const [ca, sa] = [Math.cos(ang), -Math.sin(ang)];
    pos.push(
      ca * radius * 0.9,
      0.045,
      sa * radius * 0.9,
      ca * radius,
      0.09,
      sa * radius,
      ca * radius * 0.9,
      0.015,
      sa * radius * 0.9
    );
    uvs.push(0.5 + ca * 0.44, 0.5 + sa * 0.44, 0.5 + ca * 0.5, 0.5 + sa * 0.5, 0.5 + ca * 0.44, 0.5 + sa * 0.44);
  }
  const idx = [];
  for (let i = 0; i < segs; i++) {
    const a = 2 + i * 3;
    const b = a + 3;
    idx.push(0, a, b, a, a + 1, b + 1, a, b + 1, b, b + 1, a + 1, a + 2, b + 1, a + 2, b + 2, 1, b + 2, a + 2);
  }
  const s0 = 2;
  const s1 = 2 + segs * 3;
  idx.push(0, 1, s0 + 2, 0, s0 + 2, s0 + 1, 0, s0 + 1, s0);
  idx.push(0, s1, s1 + 1, 0, s1 + 1, s1 + 2, 0, s1 + 2, 1);
  return makeIndexedGeo(pos, uvs, idx);
}

function buildLotusBlossom() {
  const petal = makeIndexedGeo(
    [0, 0, 0, 0.12, 0.045, -0.055, 0.12, 0.045, 0.055, 0.25, 0.09, 0, 0.12, 0.025, 0],
    [0, 0.5, 0.5, 0, 0.5, 1, 1, 0.5, 0.5, 0.5],
    [0, 3, 1, 0, 2, 3, 0, 1, 4, 4, 1, 3, 0, 4, 2, 4, 3, 2]
  );
  const stamen = oct(0.055, 0);
  /** @type {StaticPartEntry[]} */
  const parts = [[stamen, [0, 0.03, 0]]];
  for (let i = 0; i < 5; i++) {
    const yaw = (i / 5) * Math.PI * 2;
    parts.push([petal, [Math.cos(yaw) * 0.06, 0, -Math.sin(yaw) * 0.06], [0, yaw, 0.18]]);
  }
  const merged = mergeStaticGeometry(parts);
  petal.dispose();
  stamen.dispose();
  return merged;
}

/**
 * Builds sculpted Victoria amazonica rimmed lily pads + water hyacinth rosette (`padGeo`) and lotus blossoms (`blossomGeo`).
 * @param {number} [seed=0]
 * @returns {{ padGeo: THREE.BufferGeometry, blossomGeo: THREE.BufferGeometry }}
 */
export function buildFloatingLilyGeos(seed = 0) {
  const padSpecs = [
    [0.0, 0.0, 0.7, 0.4],
    [-1.16, 0.72, 0.62, 2.1],
    [1.06, 0.84, 0.56, 4.2],
    [-0.95, -0.86, 0.52, 1.3],
    [0.88, -0.96, 0.48, 3.6],
    [1.68, -0.15, 0.42, 5.1],
    [-1.78, -0.16, 0.38, 2.8],
  ];
  /** @type {StaticPartEntry[]} */
  const padParts = padSpecs.map(([x, z, r, na]) => [buildVictoriaPad(r, 10, na + seed * 0.7), [x, 0, z]]);
  const rosette = buildPalmCrownCluster(0.38, seed + 2, 6, 2, 0.06);
  padParts.push([rosette, [0.0, 0.05, 1.18]]);
  const padGeo = mergeStaticGeometry(padParts);
  padParts.forEach(([g]) => g.dispose());

  const flower = buildLotusBlossom();
  const blossomGeo = mergeStaticGeometry([
    [flower, [0.12, 0.08, -0.08]],
    [flower, [-1.12, 0.08, 0.68], [0, 0.8, 0]],
  ]);
  flower.dispose();
  return { padGeo, blossomGeo };
}
