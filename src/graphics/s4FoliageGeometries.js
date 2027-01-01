// @ts-check
/**
 * Procedural 3D geometry & seamless coconut bark texture builders for Sector 04 vegetation.
 * Pure Three.js builders reused by both runtime (`s4FoliageAssets.js`) and headless impostor baking
 * (`scripts/bake_s4_canopy_impostor.mjs`).
 * @module graphics/s4FoliageGeometries
 */
import * as THREE from 'three';

const UV_PAD = 0.012;
const PALM_CURVE_X = 1.15; // Gentle graceful natural bow (90% upright Far Cry 6 silhouette)

/**
 * Computes `flipY = false` atlas UVs for a 2×2 botanical quadrant.
 * `localV = 0` maps to bottom of image tile (base/stem); `localV = 1` maps to top (tip).
 * @param {number} tx
 * @param {number} ty
 * @param {number} localU
 * @param {number} localV
 */
function tileUv(tx, ty, localU, localV) {
  const span = 1 - UV_PAD * 2;
  return [(tx + UV_PAD + localU * span) * 0.5, (ty + 1 - UV_PAD - localV * span) * 0.5];
}

/**
 * Simple growable indexed BufferGeometry builder keeping every attribute consistent.
 */
function createGeoBuilder() {
  /** @type {number[]} */ const pos = [];
  /** @type {number[]} */ const nrm = [];
  /** @type {number[]} */ const softN = [];
  /** @type {number[]} */ const uv = [];
  /** @type {number[]} */ const col = [];
  /** @type {number[]} */ const wind = [];
  /** @type {number[]} */ const idx = [];

  /** @param {number} x
   * @param {number} y
   * @param {number} z
   * @param {number} nx
   * @param {number} ny
   * @param {number} nz
   * @param {number} sx
   * @param {number} sy
   * @param {number} sz
   * @param {number} u
   * @param {number} v
   * @param {number} r
   * @param {number} g
   * @param {number} b
   * @param {number} w */
  const pushVert = (x, y, z, nx, ny, nz, sx, sy, sz, u, v, r, g, b, w) => {
    const id = pos.length / 3;
    pos.push(x, y, z);
    nrm.push(nx, ny, nz);
    softN.push(sx, sy, sz);
    uv.push(u, v);
    col.push(r, g, b);
    wind.push(w);
    return id;
  };

  /**
   * @param {number[]} p
   * @param {number[]} n
   * @param {number[]} sn
   * @param {number[]} tc
   * @param {number[]} c
   * @param {number} w
   */
  const push = (p, n, sn, tc, c, w) =>
    pushVert(p[0], p[1], p[2], n[0], n[1], n[2], sn[0], sn[1], sn[2], tc[0], tc[1], c[0], c[1], c[2], w);

  /** @param {number} a @param {number} b @param {number} c */
  const pushTri = (a, b, c) => idx.push(a, b, c);

  const build = () => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setAttribute('aSoftNormal', new THREE.Float32BufferAttribute(softN, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('aWindWeight', new THREE.Float32BufferAttribute(wind, 1));
    geo.setIndex(idx);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  };

  return { pushVert, push, pushTri, build };
}

/**
 * Evaluates normalized coconut trunk centerline (height = 1.0, sweeping curve toward +X).
 * @param {number} t
 */
function trunkCenter(t) {
  const ease = Math.pow(t, 1.42);
  return { x: PALM_CURVE_X * ease * 0.125, y: t, z: 0 };
}

/**
 * Low-poly 8-tri octahedron coconut tucked under the palm crown.
 * @param {ReturnType<typeof createGeoBuilder>} b
 * @param {number} cx @param {number} cy @param {number} cz @param {number} r
 */
function appendMiniCoconut(b, cx, cy, cz, r) {
  const c = [0.09, 0.065, 0.025];
  const vTop = b.pushVert(cx, cy + r, cz, 0, 1, 0, 0, 1, 0, 0, 0, c[0] * 1.3, c[1] * 1.3, c[2] * 1.2, 0.32);
  const vBot = b.pushVert(cx, cy - r, cz, 0, -1, 0, 0, -1, 0, 0, 0, c[0] * 0.7, c[1] * 0.7, c[2] * 0.7, 0.32);
  const ring = [
    b.pushVert(cx + r, cy, cz, 1, 0, 0, 1, 0, 0, 0, 0, c[0], c[1], c[2], 0.32),
    b.pushVert(cx, cy, cz + r, 0, 0, 1, 0, 0, 1, 0, 0, c[0], c[1], c[2], 0.32),
    b.pushVert(cx - r, cy, cz, -1, 0, 0, -1, 0, 0, 0, 0, c[0], c[1], c[2], 0.32),
    b.pushVert(cx, cy, cz - r, 0, 0, -1, 0, 0, -1, 0, 0, c[0], c[1], c[2], 0.32),
  ];
  for (let i = 0; i < 4; i++) {
    const n = (i + 1) % 4;
    b.pushTri(vTop, ring[n], ring[i]);
    b.pushTri(vBot, ring[i], ring[n]);
  }
}

/**
 * Appends a curved, ringed coconut palm trunk (with flared root base and vertex-baked bark rings).
 * @param {ReturnType<typeof createGeoBuilder>} b
 * @param {number} rings
 * @param {number} sides
 * @param {boolean} withCoconuts
 */
function appendPalmTrunk(b, rings, sides, withCoconuts) {
  const baseIdx = [];
  for (let ir = 0; ir <= rings; ir++) {
    const rawT = ir / rings;
    // Sink bottom root ring slightly below y=0 (-0.06) so trunks never float on sloped dunes
    const t = ir === 0 ? -0.06 : rawT;
    const c = trunkCenter(Math.max(0, t));
    const flare = rawT < 0.22 ? (1 - rawT / 0.22) * 0.018 : 0;
    const radius = 0.025 * (1 - 0.5 * Math.pow(Math.max(0, t), 0.72)) + flare;
    const rootAo = 0.42 + 0.58 * Math.min(1, rawT / 0.28);
    const cr = rootAo;
    const cg = rootAo * 0.98;
    const cb = rootAo * 0.94;
    const row = [];
    // Include seam column is === sides (u = 1.0) so bark texture wraps 100% seamlessly
    for (let is = 0; is <= sides; is++) {
      const ang = ((is % sides) / sides) * Math.PI * 2;
      const nx = Math.cos(ang);
      const nz = Math.sin(ang);
      row.push(
        b.push(
          [c.x + nx * radius, t, c.z + nz * radius],
          [nx, 0.08, nz],
          [nx, 0.2, nz],
          [(is / sides) * 2.0, rawT * 6.0],
          [cr, cg, cb],
          rawT * rawT * 0.35
        )
      );
    }
    baseIdx.push(row);
  }
  for (let ir = 0; ir < rings; ir++) {
    const r0 = baseIdx[ir];
    const r1 = baseIdx[ir + 1];
    for (let is = 0; is < sides; is++) {
      const n = is + 1;
      // Strict outward CCW winding: (r1[n] - r0[is]) × (r0[n] - r0[is]) points along +radial normal!
      b.pushTri(r0[is], r1[n], r0[n]);
      b.pushTri(r0[is], r1[is], r1[n]);
    }
  }
  if (!withCoconuts) return;
  const top = trunkCenter(0.955);
  for (let i = 0; i < 4; i++) {
    const ang = (i / 4) * Math.PI * 2 + 0.4;
    appendMiniCoconut(b, top.x + Math.cos(ang) * 0.016, top.y - 0.014, top.z + Math.sin(ang) * 0.016, 0.012);
  }
}

/**
 * Appends a single arching V-folded 3D pinnate palm frond mapped to atlas Quad (0,0).
 * @param {ReturnType<typeof createGeoBuilder>} b
 * @param {{x:number,y:number,z:number}} origin
 * @param {number} yaw
 * @param {number} pitchUp
 * @param {number} droop
 * @param {number} len
 * @param {number} halfW
 * @param {number} segs
 * @param {number} shade
 * @param {[number, number, number]} rgbTint
 */
function appendVFrond(b, origin, yaw, pitchUp, droop, len, halfW, segs, shade, rgbTint) {
  const dx = Math.cos(yaw);
  const dz = Math.sin(yaw);
  const rx = -dz;
  const rz = dx;
  const rows = [];
  for (let s = 0; s <= segs; s++) {
    const t = s / segs;
    const horiz = len * t;
    const elev = Math.sin(t * Math.PI * 0.72) * len * pitchUp - droop * t * t * len;
    const cx = origin.x + dx * horiz;
    const cy = origin.y + elev;
    const cz = origin.z + dz * horiz;
    const w = halfW * (0.45 + 0.55 * Math.sin(Math.pow(t, 0.7) * Math.PI * 0.92 + 0.08));
    const vDrop = w * 0.34;
    const ao = (0.76 + 0.24 * t) * shade;
    const vr = ao * rgbTint[0];
    const vg = ao * rgbTint[1];
    const vb = ao * rgbTint[2];
    const windW = 0.32 + 0.68 * t;
    const snx = dx * 0.55;
    const sny = 0.78 - 0.35 * t;
    const snz = dz * 0.55;
    const snLen = Math.hypot(snx, sny, snz) || 1;
    const sn = [snx / snLen, sny / snLen, snz / snLen];
    const left = b.push(
      [cx - rx * w, cy - vDrop, cz - rz * w],
      [-rx * 0.32, 0.94, -rz * 0.32],
      sn,
      tileUv(0, 0, 0.0, t),
      [vr * 0.96, vg, vb * 0.92],
      windW
    );
    const mid = b.push(
      [cx, cy + vDrop * 0.28, cz],
      [dx * 0.14, 0.99, dz * 0.14],
      sn,
      tileUv(0, 0, 0.5, t),
      [vr * 1.05, vg * 1.05, vb * 0.94],
      windW * 0.92
    );
    const right = b.push(
      [cx + rx * w, cy - vDrop, cz + rz * w],
      [rx * 0.32, 0.94, rz * 0.32],
      sn,
      tileUv(0, 0, 1.0, t),
      [vr * 0.96, vg, vb * 0.92],
      windW
    );
    rows.push([left, mid, right]);
  }
  for (let s = 0; s < segs; s++) {
    const a = rows[s];
    const c = rows[s + 1];
    b.pushTri(a[0], a[1], c[1]);
    b.pushTri(a[0], c[1], c[0]);
    b.pushTri(a[1], a[2], c[2]);
    b.pushTri(a[1], c[2], c[1]);
  }
}

const HIGH_DETAIL_WHORLS = [
  [6, 0.0, 0.12, 0.6, 0.45, 0.175, 0.96, [0.96, 0.46, 0.12]],
  [5, 0.54, 0.34, 0.4, 0.42, 0.163, 0.94, [0.38, 0.58, 0.24]],
  [4, 1.08, 0.66, 0.22, 0.32, 0.132, 1.0, [0.52, 0.72, 0.34]],
];

/**
 * Appends the 15-frond 3-whorl crown for high-detail `LOD0` palms.
 * @param {ReturnType<typeof createGeoBuilder>} fronds
 * @param {{ x: number, y: number, z: number }} crown
 */
function appendHighDetailPalmFronds(fronds, crown) {
  for (const [count, offset, pitch, droop, len, halfW, shade, rgb] of HIGH_DETAIL_WHORLS) {
    for (let i = 0; i < /** @type {number} */ (count); i++) {
      const yaw = /** @type {number} */ (offset) + (i / /** @type {number} */ (count)) * Math.PI * 2;
      const jLen =
        /** @type {number} */ (len) * (0.94 + 0.12 * Math.sin(i * 2.7 + /** @type {number} */ (offset)));
      appendVFrond(
        fronds,
        crown,
        yaw,
        /** @type {number} */ (pitch),
        /** @type {number} */ (droop),
        jLen,
        /** @type {number} */ (halfW),
        3,
        /** @type {number} */ (shade),
        /** @type {[number, number, number]} */ (rgb)
      );
    }
  }
}

/**
 * Appends a single opaque slender arching tapered-ribbon palm frond (zero alpha-test).
 * @param {ReturnType<typeof createGeoBuilder>} b
 * @param {{ x: number, y: number, z: number }} origin
 * @param {number} yaw
 * @param {number} pitchUp
 * @param {number} droop
 * @param {number} len
 * @param {number} halfW
 * @param {number} segs
 * @param {number} shade
 * @param {[number, number, number]} baseRgb
 * @param {[number, number, number]} tipRgb
 */
function appendTaperedRibbonFrond(b, origin, yaw, pitchUp, droop, len, halfW, segs, shade, baseRgb, tipRgb) {
  const dx = Math.cos(yaw);
  const dz = Math.sin(yaw);
  const rx = -dz;
  const rz = dx;
  const rows = [];
  for (let s = 0; s <= segs; s++) {
    const t = s / segs;
    const horiz = len * t;
    const elev = Math.sin(t * Math.PI * 0.72) * len * pitchUp - droop * t * t * len;
    const cx = origin.x + dx * horiz;
    const cy = origin.y + elev;
    const cz = origin.z + dz * horiz;
    const w = halfW * Math.sin(Math.pow(t, 0.85) * Math.PI);
    const ao = (0.72 + 0.28 * t) * shade;
    const vr = ao * (baseRgb[0] + (tipRgb[0] - baseRgb[0]) * t);
    const vg = ao * (baseRgb[1] + (tipRgb[1] - baseRgb[1]) * t);
    const vb = ao * (baseRgb[2] + (tipRgb[2] - baseRgb[2]) * t);
    const windW = 0.32 + 0.68 * t;
    const snx = dx * 0.55;
    const sny = 0.78 - 0.35 * t;
    const snz = dz * 0.55;
    const snLen = Math.hypot(snx, sny, snz) || 1;
    const sn = [snx / snLen, sny / snLen, snz / snLen];
    const left = b.push(
      [cx - rx * w, cy, cz - rz * w],
      [-rx * 0.22, 0.97, -rz * 0.22],
      sn,
      [0, t],
      [vr * 0.95, vg * 0.98, vb * 0.94],
      windW
    );
    const right = b.push(
      [cx + rx * w, cy, cz + rz * w],
      [rx * 0.22, 0.97, rz * 0.22],
      sn,
      [1, t],
      [vr * 1.04, vg * 1.03, vb * 0.96],
      windW
    );
    rows.push([left, right]);
  }
  for (let s = 0; s < segs; s++) {
    const a = rows[s];
    const c = rows[s + 1];
    b.pushTri(a[0], a[1], c[1]);
    b.pushTri(a[0], c[1], c[0]);
  }
}

/**
 * Appends 9 slender arching tapered-ribbon palm fronds for opaque `LOD1` palms (54 tris/palm, zero alpha-test).
 * @param {ReturnType<typeof createGeoBuilder>} fronds
 * @param {{ x: number, y: number, z: number }} crown
 */
function appendLowDetailPalmFronds(fronds, crown) {
  for (let i = 0; i < 9; i++) {
    const yaw = (i / 9) * Math.PI * 2 + 0.25;
    const isLower = i < 4;
    const pitch = isLower ? 0.14 : 0.46;
    const droop = isLower ? 0.56 : 0.35;
    const len = isLower ? 0.44 : 0.4;
    const halfW = isLower ? 0.068 : 0.062;
    const baseRgb = /** @type {[number, number, number]} */ (isLower ? [0.24, 0.44, 0.14] : [0.2, 0.48, 0.16]);
    const tipRgb = /** @type {[number, number, number]} */ (isLower ? [0.68, 0.62, 0.22] : [0.54, 0.72, 0.28]);
    appendTaperedRibbonFrond(
      fronds,
      crown,
      yaw,
      pitch,
      droop,
      len,
      halfW,
      3,
      isLower ? 0.92 : 1.02,
      baseRgb,
      tipRgb
    );
  }
}

/**
 * Builds paired curved palm trunk + 3D V-folded frond geometries for `LOD0` or `LOD1`.
 * @param {boolean} highDetail
 */
export function buildPalmGeometries(highDetail) {
  const trunk = createGeoBuilder();
  appendPalmTrunk(trunk, highDetail ? 6 : 4, highDetail ? 6 : 4, highDetail);

  const fronds = createGeoBuilder();
  const crown = trunkCenter(0.99);
  if (highDetail) appendHighDetailPalmFronds(fronds, crown);
  else appendLowDetailPalmFronds(fronds, crown);
  return { trunkGeo: trunk.build(), frondsGeo: fronds.build() };
}

/**
 * Appends a curved 2-segment botanical card rooted at `(ox, oy, oz)` facing outward at `yaw`.
 * @param {ReturnType<typeof createGeoBuilder>} b
 * @param {number} tx
 * @param {number} ty
 * @param {number} ox
 * @param {number} oy
 * @param {number} oz
 * @param {number} yaw
 * @param {number} tiltOut
 * @param {number} width
 * @param {number} height
 * @param {number} curve
 * @param {number} shadeBase
 * @param {number} shadeTip
 * @param {number} windTip
 */
function appendCurvedCard(
  b,
  tx,
  ty,
  ox,
  oy,
  oz,
  yaw,
  tiltOut,
  width,
  height,
  curve,
  shadeBase,
  shadeTip,
  windTip
) {
  const fx = Math.cos(yaw);
  const fz = Math.sin(yaw);
  const rx = -fz;
  const rz = fx;
  const halfW = width * 0.5;
  const rows = [];
  for (let s = 0; s <= 2; s++) {
    const t = s / 2;
    const out = Math.sin(tiltOut) * height * t + curve * t * t;
    const up = Math.cos(tiltOut) * height * t - curve * 0.32 * t * t;
    const cx = ox + fx * out;
    const cy = oy + up;
    const cz = oz + fz * out;
    const shade = shadeBase + (shadeTip - shadeBase) * t;
    const l = Math.hypot(fx * 0.55, 0.82, fz * 0.55) || 1;
    const sn = [(fx * 0.55) / l, 0.82 / l, (fz * 0.55) / l];
    const fn = [fx, 0.3, fz];
    const col = [shade, shade, shade];
    const w = windTip * t;
    rows.push([
      b.push([cx - rx * halfW, cy, cz - rz * halfW], fn, sn, tileUv(tx, ty, 0, t), col, w),
      b.push([cx + rx * halfW, cy, cz + rz * halfW], fn, sn, tileUv(tx, ty, 1, t), col, w),
    ]);
  }
  b.pushTri(rows[0][0], rows[0][1], rows[1][1]);
  b.pushTri(rows[0][0], rows[1][1], rows[1][0]);
  b.pushTri(rows[1][0], rows[1][1], rows[2][1]);
  b.pushTri(rows[1][0], rows[2][1], rows[2][0]);
}

const COASTAL_BUSH_CARD_SPECS = [
  [1, 0, -0.04, 0.56, 1.44, 1.12, 0.34, 0.42, 0.92, 0.42],
  [0, 1, 0.02, 0.28, 1.46, 1.14, 0.2, 0.48, 0.96, 0.32],
];

/**
 * Builds dense 3D coastal bush/fern rosette (4 overlapping arched cards = 16 tris).
 */
export function buildCoastalBushGeo() {
  const b = createGeoBuilder();
  for (let i = 0; i < 4; i++) {
    const yaw = (i / 4) * Math.PI * 2 + 0.22;
    const [tx, ty, oy, tilt, w, h, c, s0, s1, wt] = COASTAL_BUSH_CARD_SPECS[i % 2];
    appendCurvedCard(b, tx, ty, 0, oy, 0, yaw, tilt, w, h, c, s0, s1, wt);
  }
  return b.build();
}

/**
 * Builds 3 intersecting curved feathery dune grass fan cards (12 tris, Quad (1,1)).
 */
export function buildDuneGrassGeo() {
  const b = createGeoBuilder();
  for (let i = 0; i < 3; i++) {
    const yaw = (i / 3) * Math.PI + (i === 1 ? 0.18 : 0);
    appendCurvedCard(b, 1, 1, 0, -0.03, 0, yaw, 0.06, 1.32, 1.08, 0.1, 0.48, 0.94, 0.62);
  }
  return b.build();
}

/**
 * Builds puffy volumetric 3D rainforest canopy treetop (5 overlapping arched dome cards = 20 tris).
 */
export function buildCirqueCanopyGeo() {
  const b = createGeoBuilder();
  for (let i = 0; i < 5; i++) {
    const yaw = (i / 5) * Math.PI * 2;
    const isHigh = i % 2 === 1;
    appendCurvedCard(
      b,
      0,
      1,
      Math.cos(yaw) * 0.12,
      isHigh ? 0.12 : 0.0,
      Math.sin(yaw) * 0.12,
      yaw,
      isHigh ? 0.34 : 0.52,
      1.48,
      1.14,
      isHigh ? 0.18 : 0.26,
      isHigh ? 0.46 : 0.36,
      isHigh ? 0.94 : 0.88,
      isHigh ? 0.28 : 0.24
    );
  }
  return b.build();
}

/**
 * Transforms and appends one copy of a source foliage geometry into a GeoBuilder.
 * @param {ReturnType<typeof createGeoBuilder>} dst
 * @param {THREE.BufferGeometry} src
 * @param {{ px: number, py: number, pz: number, sx: number, sy: number, sz: number, ry: number, shade: number }} xform
 * @param {number} baseVert
 */
function appendTransformedCanopy(dst, src, xform, baseVert) {
  const pos = src.attributes.position;
  const nrm = src.attributes.normal;
  const softN = src.attributes.aSoftNormal;
  const uv = src.attributes.uv;
  const col = src.attributes.color;
  const wind = src.attributes.aWindWeight;
  const idx = src.index;
  const cosY = Math.cos(xform.ry);
  const sinY = Math.sin(xform.ry);
  const { px, py, pz, sx, sy, sz, shade } = xform;

  const rotNorm = (nx, ny, nz) => {
    const lx = nx / sx;
    const ly = ny / sy;
    const lz = nz / sz;
    const rx = lx * cosY + lz * sinY;
    const rz = -lx * sinY + lz * cosY;
    const inv = 1 / (Math.hypot(rx, ly, rz) || 1);
    return [rx * inv, ly * inv, rz * inv];
  };

  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i) * sx;
    const ly = pos.getY(i) * sy;
    const lz = pos.getZ(i) * sz;
    const [nx, ny, nz] = rotNorm(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
    const sn = rotNorm(softN.getX(i), softN.getY(i), softN.getZ(i));
    dst.push(
      [px + lx * cosY + lz * sinY, py + ly, pz - lx * sinY + lz * cosY],
      [nx, ny, nz],
      sn,
      [uv.getX(i), uv.getY(i)],
      [col.getX(i) * shade, col.getY(i) * shade, col.getZ(i) * shade],
      wind.getX(i)
    );
  }
  if (idx) {
    for (let i = 0; i < idx.count; i += 3) {
      dst.pushTri(baseVert + idx.getX(i), baseVert + idx.getX(i + 1), baseVert + idx.getX(i + 2));
    }
  }
  return baseVert + pos.count;
}

/**
 * Builds the canonical 7-tree rainforest canopy cluster geometry (1 center + 6 ring trees)
 * composed from literal `buildCirqueCanopyGeo()` copies for HLOD impostor baking (`140` tris).
 */
export function buildCanopyClusterGeo() {
  const src = buildCirqueCanopyGeo();
  const b = createGeoBuilder();
  const xforms = [{ px: 0, py: 0.04, pz: 0, sx: 0.48, sy: 0.52, sz: 0.48, ry: 0.2, shade: 1.04 }];
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3 + (i % 2 ? 0.14 : -0.1);
    const r = 0.52 + (i % 2) * 0.08;
    xforms.push({
      px: Math.cos(a) * r,
      py: i % 2 ? 0.0 : -0.04,
      pz: Math.sin(a) * r,
      sx: 0.44 + (i % 3) * 0.03,
      sy: 0.42 + (i % 2) * 0.06,
      sz: 0.44 + ((i + 1) % 3) * 0.03,
      ry: a * 1.7,
      shade: 0.86 + (i % 3) * 0.07,
    });
  }
  let baseVert = 0;
  for (let i = 0; i < xforms.length; i++) {
    baseVert = appendTransformedCanopy(b, src, xforms[i], baseVert);
  }
  src.dispose();
  return b.build();
}

/**
 * Tileable hash & value noise helpers for procedural bark synthesis.
 * @param {number} x @param {number} y @param {number} px @param {number} py @param {number} s
 */
function barkHash(x, y, px, py, s) {
  const xi = ((x % px) + px) % px;
  const yi = ((y % py) + py) % py;
  let h = Math.imul(xi, 374761393) + Math.imul(yi, 668265263) + Math.imul(s, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/**
 * Seamless periodic value noise on `[0,1)²`.
 * @param {number} u @param {number} v @param {number} px @param {number} py @param {number} s
 */
function barkNoise(u, v, px, py, s) {
  const fx = u * px;
  const fy = v * py;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const a = barkHash(x0, y0, px, py, s) * (1 - sx) + barkHash(x0 + 1, y0, px, py, s) * sx;
  const b = barkHash(x0, y0 + 1, px, py, s) * (1 - sx) + barkHash(x0 + 1, y0 + 1, px, py, s) * sx;
  return a * (1 - sy) + b * sy;
}

/**
 * Generates seamless tileable coconut palm bark albedo + tangent normal DataTextures (`128×256`, `64 KB` each):
 * weathered tropical umber-grey fibrous wood + characteristic horizontal/wavy leaf-scar growth rings.
 */
export function buildCoconutBarkTextures() {
  const W = 128;
  const H = 256;
  const height = new Float32Array(W * H);
  const albedo = new Uint8Array(W * H * 4);
  const normal = new Uint8Array(W * H * 4);

  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const ringWarp = (barkNoise(u, v, 4, 8, 11) - 0.5) * 0.24 + Math.sin(u * Math.PI * 2) * 0.08;
      const ringPhase = (v * 10.0 + ringWarp) % 1.0;
      const rp = ringPhase < 0 ? ringPhase + 1 : ringPhase;
      const groove = Math.exp(-Math.pow((rp - 0.14) / 0.075, 2.0));
      const lip = Math.exp(-Math.pow((rp - 0.26) / 0.11, 2.0));
      const fiber = barkNoise(u, v, 32, 16, 23) * 0.6 + barkNoise(u, v, 64, 32, 37) * 0.4;
      const patch = barkNoise(u, v, 8, 8, 53);
      height[y * W + x] = Math.max(0, Math.min(1, 0.52 + lip * 0.24 - groove * 0.38 + (fiber - 0.5) * 0.28));

      const grooveDark = 1.0 - groove * 0.52;
      const ridgeBright = 0.86 + lip * 0.18 + (fiber - 0.5) * 0.26 + (patch - 0.5) * 0.18;
      const p = (y * W + x) * 4;
      albedo[p] = Math.max(0, Math.min(255, Math.round(108 * ridgeBright * grooveDark)));
      albedo[p + 1] = Math.max(0, Math.min(255, Math.round(90 * ridgeBright * grooveDark)));
      albedo[p + 2] = Math.max(0, Math.min(255, Math.round(71 * ridgeBright * grooveDark)));
      albedo[p + 3] = 255;
    }
  }
  for (let y = 0; y < H; y++) {
    const ym = (y - 1 + H) % H;
    const yp = (y + 1) % H;
    for (let x = 0; x < W; x++) {
      const xm = (x - 1 + W) % W;
      const xp = (x + 1) % W;
      const dx = (height[y * W + xp] - height[y * W + xm]) * 3.8;
      const dy = (height[yp * W + x] - height[ym * W + x]) * 5.2;
      const inv = 1 / Math.hypot(dx, dy, 1);
      const p = (y * W + x) * 4;
      normal[p] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      normal[p + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      normal[p + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      normal[p + 3] = 255;
    }
  }

  const configure = (data, colorSpace) => {
    const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
    tex.colorSpace = colorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    return tex;
  };
  return {
    barkMap: configure(albedo, THREE.SRGBColorSpace),
    barkNormalMap: configure(normal, THREE.NoColorSpace),
  };
}
