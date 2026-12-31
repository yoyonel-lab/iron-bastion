// @ts-check
/**
 * Sector 04 Far Cry 6 real 3D insular vegetation system (Lot 4):
 * - Zero 2.5D X-card impostors: curved 3D coconut palms (LOD0 + LOD1 w/ IGN cross-fade),
 *   dense 3D coastal fern/broadleaf bushes, feathery dune grass clumps, and puffy 3D
 *   cirque rainforest canopy trees.
 * - Custom foliage shader: tropical wind sway, spherical/hemispherical normal blending,
 *   backlit golden subsurface scattering (SSS from normalTex.b), S4 height-stratified
 *   aerial haze, and pixel-exact complementary IGN dithered LOD cross-fade.
 * @module graphics/s4FoliageAssets
 */
import * as THREE from 'three';
import { S4_CANOPY_CLUSTER_CELL_M, buildCanopyClusters } from './s4FoliageCluster.js';
import {
  S4_BUSH_IMPOSTOR_SPEC,
  S4_CANOPY_CLUSTER_SPEC,
  S4_CANOPY_IMPOSTOR_SPEC,
  S4_PALM_IMPOSTOR_SPEC,
  buildFoliageImpostorGeo,
  buildFoliageImpostorMaterial,
} from './s4FoliageImpostor.js';
import {
  FOLIAGE_QT_CELLS,
  FOLIAGE_QT_MASK_WORDS,
  buildFoliageSpatialLayer,
  compactLayerToInstancedMesh,
  countMaskBits,
  createLayerBitmask,
  selectFoliageCells,
} from './s4FoliageQuadtree.js';
import {
  S4_TERRAIN_HALF_X,
  S4_TERRAIN_HALF_Z,
  S4_TERRAIN_SIZE_X,
  S4_TERRAIN_SIZE_Z,
} from './s4TerrainQuadtree.js';

const DEFAULT_FOLIAGE_BOUNDS = {
  halfX: S4_TERRAIN_HALF_X,
  halfZ: S4_TERRAIN_HALF_Z,
  sizeX: S4_TERRAIN_SIZE_X,
  sizeZ: S4_TERRAIN_SIZE_Z,
};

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

  /**
   * @param {number} x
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
   * @param {number} w
   */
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

  return { pushVert, pushTri, build };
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
    // Neutral warm-white vertex shade (modulates textured coconut bark albedo cleanly)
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
        b.pushVert(
          c.x + nx * radius,
          t,
          c.z + nz * radius,
          nx,
          0.08,
          nz,
          nx,
          0.2,
          nz,
          (is / sides) * 2.0,
          rawT * 6.0,
          cr,
          cg,
          cb,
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
    const ox = top.x + Math.cos(ang) * 0.016;
    const oz = top.z + Math.sin(ang) * 0.016;
    appendMiniCoconut(b, ox, top.y - 0.014, oz, 0.012);
  }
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
    // Outward/upward soft spherical crown normal so fronds catch sunlight without dark polygon creases
    const snx = dx * 0.55;
    const sny = 0.78 - 0.35 * t;
    const snz = dz * 0.55;
    const snLen = Math.hypot(snx, sny, snz) || 1;
    const [uL, vL] = tileUv(0, 0, 0.0, t);
    const [uC, vC] = tileUv(0, 0, 0.5, t);
    const [uR, vR] = tileUv(0, 0, 1.0, t);
    const left = b.pushVert(
      cx - rx * w,
      cy - vDrop,
      cz - rz * w,
      -rx * 0.32,
      0.94,
      -rz * 0.32,
      snx / snLen,
      sny / snLen,
      snz / snLen,
      uL,
      vL,
      vr * 0.96,
      vg,
      vb * 0.92,
      windW
    );
    const mid = b.pushVert(
      cx,
      cy + vDrop * 0.28,
      cz,
      dx * 0.14,
      0.99,
      dz * 0.14,
      snx / snLen,
      sny / snLen,
      snz / snLen,
      uC,
      vC,
      vr * 1.05,
      vg * 1.05,
      vb * 0.94,
      windW * 0.92
    );
    const right = b.pushVert(
      cx + rx * w,
      cy - vDrop,
      cz + rz * w,
      rx * 0.32,
      0.94,
      rz * 0.32,
      snx / snLen,
      sny / snLen,
      snz / snLen,
      uR,
      vR,
      vr * 0.96,
      vg,
      vb * 0.92,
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

/**
 * Appends the 15-frond 3-whorl crown for high-detail `LOD0` palms.
 * @param {ReturnType<typeof createGeoBuilder>} fronds
 * @param {{ x: number, y: number, z: number }} crown
 */
function appendHighDetailPalmFronds(fronds, crown) {
  // 15 full 3D arching fronds in 3 Far Cry 6 whorls:
  // 6 warm golden-amber dried drooping lower fronds + 5 rich deep green mid + 4 upright green shoots
  const whorls = [
    {
      count: 6,
      offset: 0.0,
      pitch: 0.12,
      droop: 0.6,
      len: 0.45,
      halfW: 0.175,
      shade: 0.96,
      rgb: [0.96, 0.46, 0.12],
    },
    {
      count: 5,
      offset: 0.54,
      pitch: 0.34,
      droop: 0.4,
      len: 0.42,
      halfW: 0.163,
      shade: 0.94,
      rgb: [0.38, 0.58, 0.24],
    },
    {
      count: 4,
      offset: 1.08,
      pitch: 0.66,
      droop: 0.22,
      len: 0.32,
      halfW: 0.132,
      shade: 1.0,
      rgb: [0.52, 0.72, 0.34],
    },
  ];
  for (const w of whorls) {
    for (let i = 0; i < w.count; i++) {
      const yaw = w.offset + (i / w.count) * Math.PI * 2;
      const jLen = w.len * (0.94 + 0.12 * Math.sin(i * 2.7 + w.offset));
      appendVFrond(
        fronds,
        crown,
        yaw,
        w.pitch,
        w.droop,
        jLen,
        w.halfW,
        3,
        w.shade,
        /** @type {[number, number, number]} */ (w.rgb)
      );
    }
  }
}

/**
 * Appends the 7-frond simplified crown for `LOD1` palms.
 * @param {ReturnType<typeof createGeoBuilder>} fronds
 * @param {{ x: number, y: number, z: number }} crown
 */
function appendLowDetailPalmFronds(fronds, crown) {
  // LOD1: 7 wider arching 2-segment V-folded fronds matching crown silhouette & warm amber skirt
  for (let i = 0; i < 7; i++) {
    const yaw = (i / 7) * Math.PI * 2 + 0.25;
    const isLower = i < 3;
    const pitch = isLower ? 0.16 : 0.44;
    const rgb = /** @type {[number, number, number]} */ (isLower ? [0.92, 0.46, 0.13] : [0.44, 0.64, 0.28]);
    appendVFrond(fronds, crown, yaw, pitch, isLower ? 0.54 : 0.38, 0.41, 0.192, 2, 0.96, rgb);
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
    const [u0, v0] = tileUv(tx, ty, 0, t);
    const [u1, v1] = tileUv(tx, ty, 1, t);
    const snx = fx * 0.55;
    const sny = 0.82;
    const snz = fz * 0.55;
    const l = Math.hypot(snx, sny, snz) || 1;
    const w = windTip * t;
    const vl = b.pushVert(
      cx - rx * halfW,
      cy,
      cz - rz * halfW,
      fx,
      0.3,
      fz,
      snx / l,
      sny / l,
      snz / l,
      u0,
      v0,
      shade,
      shade,
      shade,
      w
    );
    const vr = b.pushVert(
      cx + rx * halfW,
      cy,
      cz + rz * halfW,
      fx,
      0.3,
      fz,
      snx / l,
      sny / l,
      snz / l,
      u1,
      v1,
      shade,
      shade,
      shade,
      w
    );
    rows.push([vl, vr]);
  }
  b.pushTri(rows[0][0], rows[0][1], rows[1][1]);
  b.pushTri(rows[0][0], rows[1][1], rows[1][0]);
  b.pushTri(rows[1][0], rows[1][1], rows[2][1]);
  b.pushTri(rows[1][0], rows[2][1], rows[2][0]);
}

const COASTAL_BUSH_CARD_SPECS = [
  {
    tx: 1,
    ty: 0,
    oy: -0.04,
    tiltOut: 0.56,
    width: 1.44,
    height: 1.12,
    curve: 0.34,
    shadeBase: 0.42,
    shadeTip: 0.92,
    windTip: 0.42,
  },
  {
    tx: 0,
    ty: 1,
    oy: 0.02,
    tiltOut: 0.28,
    width: 1.46,
    height: 1.14,
    curve: 0.2,
    shadeBase: 0.48,
    shadeTip: 0.96,
    windTip: 0.32,
  },
];

/**
 * Builds dense 3D coastal bush/fern rosette (4 overlapping arched cards = 16 tris).
 */
export function buildCoastalBushGeo() {
  const b = createGeoBuilder();
  for (let i = 0; i < 4; i++) {
    const yaw = (i / 4) * Math.PI * 2 + 0.22;
    const s = COASTAL_BUSH_CARD_SPECS[i % 2];
    appendCurvedCard(
      b,
      s.tx,
      s.ty,
      0,
      s.oy,
      0,
      yaw,
      s.tiltOut,
      s.width,
      s.height,
      s.curve,
      s.shadeBase,
      s.shadeTip,
      s.windTip
    );
  }
  return b.build();
}

/**
 * Builds 3 intersecting curved feathery dune grass fan cards (12 tris, Quad (1,1)).
 */
function buildDuneGrassGeo() {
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
    const [snx, sny, snz] = rotNorm(softN.getX(i), softN.getY(i), softN.getZ(i));
    dst.pushVert(
      px + lx * cosY + lz * sinY,
      py + ly,
      pz - lx * sinY + lz * cosY,
      nx,
      ny,
      nz,
      snx,
      sny,
      snz,
      uv.getX(i),
      uv.getY(i),
      col.getX(i) * shade,
      col.getY(i) * shade,
      col.getZ(i) * shade,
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
 * Generates seamless tileable coconut palm bark albedo + tangent normal DataTextures (`128×256`, `64 KB` each):
 * weathered tropical umber-grey fibrous wood + characteristic horizontal/wavy leaf-scar growth rings.
 */
export function buildCoconutBarkTextures() {
  const W = 128;
  const H = 256;
  const height = new Float32Array(W * H);
  const albedo = new Uint8Array(W * H * 4);
  const normal = new Uint8Array(W * H * 4);
  const hash = (x, y, px, py, s) => {
    const xi = ((x % px) + px) % px;
    const yi = ((y % py) + py) % py;
    let h = Math.imul(xi, 374761393) + Math.imul(yi, 668265263) + Math.imul(s, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const vNoise = (u, v, px, py, s) => {
    const fx = u * px;
    const fy = v * py;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const a = hash(x0, y0, px, py, s) * (1 - sx) + hash(x0 + 1, y0, px, py, s) * sx;
    const b = hash(x0, y0 + 1, px, py, s) * (1 - sx) + hash(x0 + 1, y0 + 1, px, py, s) * sx;
    return a * (1 - sy) + b * sy;
  };

  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const ringWarp = (vNoise(u, v, 4, 8, 11) - 0.5) * 0.24 + Math.sin(u * Math.PI * 2) * 0.08;
      // 10 weathered horizontal coconut palm leaf-scar growth rings per tile
      const ringPhase = (v * 10.0 + ringWarp) % 1.0;
      const rp = ringPhase < 0 ? ringPhase + 1 : ringPhase;
      const groove = Math.exp(-Math.pow((rp - 0.14) / 0.075, 2.0));
      const lip = Math.exp(-Math.pow((rp - 0.26) / 0.11, 2.0));
      // Vertical fibrous bark cracks & fine grain
      const fiber = vNoise(u, v, 32, 16, 23) * 0.6 + vNoise(u, v, 64, 32, 37) * 0.4;
      const patch = vNoise(u, v, 8, 8, 53);
      const hVal = Math.max(0, Math.min(1, 0.52 + lip * 0.24 - groove * 0.38 + (fiber - 0.5) * 0.28));
      height[y * W + x] = hVal;

      // Weathered warm grey-umber coconut bark (sRGB encoded, deep dark grooves + silver-tan weathered ridges)
      const grooveDark = 1.0 - groove * 0.52;
      const ridgeBright = 0.86 + lip * 0.18 + (fiber - 0.5) * 0.26 + (patch - 0.5) * 0.18;
      const r = Math.max(0, Math.min(255, Math.round(108 * ridgeBright * grooveDark)));
      const g = Math.max(0, Math.min(255, Math.round(90 * ridgeBright * grooveDark)));
      const bl = Math.max(0, Math.min(255, Math.round(71 * ridgeBright * grooveDark)));
      const p = (y * W + x) * 4;
      albedo[p] = r;
      albedo[p + 1] = g;
      albedo[p + 2] = bl;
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
  const barkMap = new THREE.DataTexture(albedo, W, H, THREE.RGBAFormat);
  barkMap.colorSpace = THREE.SRGBColorSpace;
  barkMap.wrapS = barkMap.wrapT = THREE.RepeatWrapping;
  barkMap.minFilter = THREE.LinearMipmapLinearFilter;
  barkMap.magFilter = THREE.LinearFilter;
  barkMap.generateMipmaps = true;
  barkMap.needsUpdate = true;

  const barkNormalMap = new THREE.DataTexture(normal, W, H, THREE.RGBAFormat);
  barkNormalMap.colorSpace = THREE.NoColorSpace;
  barkNormalMap.wrapS = barkNormalMap.wrapT = THREE.RepeatWrapping;
  barkNormalMap.minFilter = THREE.LinearMipmapLinearFilter;
  barkNormalMap.magFilter = THREE.LinearFilter;
  barkNormalMap.generateMipmaps = true;
  barkNormalMap.needsUpdate = true;

  return { barkMap, barkNormalMap };
}

/**
 * Creates a Far Cry 6 bark material for opaque curved coconut palm trunks (IGN cross-fade capable).
 * @param {{ value: THREE.Color }} fogColorUniform
 * @param {{ value: number }} timeUniform
 * @param {THREE.DataTexture} barkMap
 * @param {THREE.DataTexture} barkNormalMap
 * @param {[number, number]} fadeInRange
 * @param {[number, number]} fadeOutRange
 */
function buildBarkMaterial(fogColorUniform, timeUniform, barkMap, barkNormalMap, fadeInRange, fadeOutRange) {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    map: barkMap,
    normalMap: barkNormalMap,
    normalScale: new THREE.Vector2(1.15, 1.15),
    vertexColors: true,
    fog: false,
  });
  const fadeInUniform = { value: new THREE.Vector2(fadeInRange[0], fadeInRange[1]) };
  const fadeOutUniform = { value: new THREE.Vector2(fadeOutRange[0], fadeOutRange[1]) };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uS4FogColor = fogColorUniform;
    shader.uniforms.uTime = timeUniform;
    shader.uniforms.uFadeInRange = fadeInUniform;
    shader.uniforms.uFadeOutRange = fadeOutUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aWindWeight;
        uniform float uTime;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        varying float vFolDist;
        varying float vFolLocalY;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 _instPos = vec3(0.0);
        float _cullPad = 32.0;
        #ifdef USE_INSTANCING
          _instPos = instanceMatrix[3].xyz;
          _cullPad = 1.6 * max(
            length(instanceMatrix[0].xyz),
            max(length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz))
          );
        #endif
        float _instDist = length(cameraPosition - (modelMatrix * vec4(_instPos, 1.0)).xyz);
        bool _instCulled =
          (uFadeOutRange.y > uFadeOutRange.x && _instDist > uFadeOutRange.y + _cullPad) ||
          (uFadeInRange.y > uFadeInRange.x && _instDist < uFadeInRange.x - _cullPad);
        float _sway = sin(uTime * 1.15 + _instPos.x * 0.09 + _instPos.z * 0.07) * 0.022 * aWindWeight;
        transformed.x += _sway;
        transformed.z += cos(uTime * 0.92 + _instPos.z * 0.08) * 0.014 * aWindWeight;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        if (_instCulled) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        #ifdef USE_INSTANCING
          vec4 _fwL = instanceMatrix * vec4(transformed, 1.0);
        #else
          vec4 _fwL = vec4(transformed, 1.0);
        #endif
        vFolLocalY = _fwL.y;
        vFolDist = length(cameraPosition - (modelMatrix * _fwL).xyz);`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uS4FogColor;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        varying float vFolDist;
        varying float vFolLocalY;`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        float _ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        if (uFadeInRange.y > uFadeInRange.x) {
          float _fi = smoothstep(uFadeInRange.x, uFadeInRange.y, vFolDist);
          if (_fi <= 0.001 || (_fi < 0.999 && _ign > _fi)) discard;
        }
        if (uFadeOutRange.y > uFadeOutRange.x) {
          float _fo = smoothstep(uFadeOutRange.x, uFadeOutRange.y, vFolDist);
          if (_fo >= 0.999 || (_fo > 0.001 && _ign <= _fo)) discard;
        }`
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
        float _fhDist = smoothstep(1350.0, 5600.0, vFolDist);
        float _fhAlt = exp(-max(vFolLocalY, 0.0) / 265.0);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uS4FogColor, clamp(_fhDist * (0.18 + 0.82 * _fhAlt), 0.0, 0.68));`
      );
  };
  mat.customProgramCacheKey = () => `s4-bark-v5-cull-${fadeInRange[0]}-${fadeOutRange[0]}`;
  return mat;
}

/**
 * Creates the Far Cry 6 botanical foliage material:
 * - Double-sided alpha cutout (`alphaTest: 0.42`)
 * - World-space tropical breeze wind sway
 * - Spherical/hemispherical normal blending + `normalTex.rg` perturbation
 * - Backlit golden-chartreuse SSS from `normalTex.b`
 * - Exact S4 height-stratified aerial haze + complementary IGN dithered LOD cross-fade
 * @param {THREE.Texture} albedoTex
 * @param {THREE.Texture} normalTex
 * @param {{ value: THREE.Color }} fogColorUniform
 * @param {{ value: THREE.Vector3 }} sunDirUniform
 * @param {{ value: number }} timeUniform
 * @param {[number, number]} fadeInRange
 * @param {[number, number]} fadeOutRange
 * @param {number} windAmp
 * @param {number} sssStrength
 * @param {THREE.Vector3} albedoTint
 * @param {string} cacheTag
 */
function buildFoliageMaterial(
  albedoTex,
  normalTex,
  fogColorUniform,
  sunDirUniform,
  timeUniform,
  fadeInRange,
  fadeOutRange,
  windAmp,
  sssStrength,
  albedoTint,
  cacheTag
) {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    map: albedoTex,
    vertexColors: true,
    side: THREE.DoubleSide,
    alphaTest: 0.42,
    fog: false,
  });
  const fadeInUniform = { value: new THREE.Vector2(fadeInRange[0], fadeInRange[1]) };
  const fadeOutUniform = { value: new THREE.Vector2(fadeOutRange[0], fadeOutRange[1]) };
  const windAmpUniform = { value: windAmp };
  const sssStrengthUniform = { value: sssStrength };
  const albedoTintUniform = { value: albedoTint };

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFoliageNormal = { value: normalTex };
    shader.uniforms.uS4FogColor = fogColorUniform;
    shader.uniforms.uSunDir = sunDirUniform;
    shader.uniforms.uTime = timeUniform;
    shader.uniforms.uFadeInRange = fadeInUniform;
    shader.uniforms.uFadeOutRange = fadeOutUniform;
    shader.uniforms.uWindAmp = windAmpUniform;
    shader.uniforms.uSssStrength = sssStrengthUniform;
    shader.uniforms.uAlbedoTint = albedoTintUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aSoftNormal;
        attribute float aWindWeight;
        uniform float uTime;
        uniform float uWindAmp;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        varying vec3 vSoftViewNormal;
        varying vec3 vFolViewPos;
        varying vec2 vFolUv;
        varying float vFolDist;
        varying float vFolLocalY;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 _instPos = vec3(0.0);
        float _cullPad = 32.0;
        #ifdef USE_INSTANCING
          _instPos = instanceMatrix[3].xyz;
          _cullPad = 1.6 * max(
            length(instanceMatrix[0].xyz),
            max(length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz))
          );
        #endif
        float _instDist = length(cameraPosition - (modelMatrix * vec4(_instPos, 1.0)).xyz);
        bool _instCulled =
          (uFadeOutRange.y > uFadeOutRange.x && _instDist > uFadeOutRange.y + _cullPad) ||
          (uFadeInRange.y > uFadeInRange.x && _instDist < uFadeInRange.x - _cullPad);
        float _wPh = _instPos.x * 0.08 + _instPos.z * 0.06;
        float _gust = sin(uTime * 1.15 + _wPh) + 0.42 * sin(uTime * 2.65 + _wPh * 1.7 + position.x * 3.2);
        transformed.x += _gust * uWindAmp * aWindWeight;
        transformed.y += sin(uTime * 1.95 + _wPh * 1.3 + position.z * 2.8) * uWindAmp * 0.35 * aWindWeight;
        transformed.z += cos(uTime * 0.96 + _wPh * 0.9) * uWindAmp * 0.62 * aWindWeight;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        if (_instCulled) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        #ifdef USE_INSTANCING
          vec4 _fwL = instanceMatrix * vec4(transformed, 1.0);
          vec3 _snObj = mat3(instanceMatrix) * aSoftNormal;
        #else
          vec4 _fwL = vec4(transformed, 1.0);
          vec3 _snObj = aSoftNormal;
        #endif
        vSoftViewNormal = normalize(normalMatrix * _snObj);
        vFolViewPos = vViewPosition;
        vFolUv = uv;
        vFolLocalY = _fwL.y;
        vFolDist = length(cameraPosition - (modelMatrix * _fwL).xyz);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uFoliageNormal;
        uniform vec3 uS4FogColor;
        uniform vec3 uSunDir;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        uniform float uSssStrength;
        uniform vec3 uAlbedoTint;
        varying vec3 vSoftViewNormal;
        varying vec3 vFolViewPos;
        varying vec2 vFolUv;
        varying float vFolDist;
        varying float vFolLocalY;
        float _s4SssMask;`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        diffuseColor.rgb *= uAlbedoTint;`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        float _ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        if (uFadeInRange.y > uFadeInRange.x) {
          float _fi = smoothstep(uFadeInRange.x, uFadeInRange.y, vFolDist);
          if (_fi <= 0.001 || (_fi < 0.999 && _ign > _fi)) discard;
        }
        if (uFadeOutRange.y > uFadeOutRange.x) {
          float _fo = smoothstep(uFadeOutRange.x, uFadeOutRange.y, vFolDist);
          if (_fo >= 0.999 || (_fo > 0.001 && _ign <= _fo)) discard;
        }`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec3 _fnSample = texture2D(uFoliageNormal, vFolUv).rgb;
        _s4SssMask = _fnSample.b;
        vec2 _fnPert = (_fnSample.rg * 2.0 - 1.0) * 0.34;
        vec3 _blendN = normalize(mix(normal, normalize(vSoftViewNormal), 0.65) + vec3(_fnPert.x, _fnPert.y, 0.0));
        normal = _blendN;`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          // Subtle matte olive-amber backlit SSS (Lambert has zero GGX/PMREM specular!)
          vec3 _fV = normalize(vFolViewPos);
          vec3 _fL = normalize((viewMatrix * vec4(normalize(uSunDir), 0.0)).xyz);
          float _backLit = pow(clamp(dot(_fV, -_fL), 0.0, 1.0), 4.5) * 0.42;
          reflectedLight.directDiffuse += vec3(0.45, 0.42, 0.05) * _s4SssMask * _backLit * diffuseColor.rgb * uSssStrength;
        }`
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
        float _fhDist = smoothstep(1350.0, 5600.0, vFolDist);
        float _fhAlt = exp(-max(vFolLocalY, 0.0) / 265.0);
        vec3 _fhDir = -normalize(vFolViewPos);
        vec3 _fhSunV = normalize((viewMatrix * vec4(normalize(uSunDir), 0.0)).xyz);
        float _fhMie = pow(max(dot(_fhDir, _fhSunV), 0.0), 4.0) * 0.35;
        vec3 _fhFogCol = mix(uS4FogColor, vec3(1.0, 0.799, 0.462), _fhMie);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, _fhFogCol, clamp(_fhDist * (0.18 + 0.82 * _fhAlt), 0.0, 0.66));`
      );
  };
  mat.customProgramCacheKey = () => `s4-foliage-v4-lambert-${cacheTag}`;
  return mat;
}

/**
 * Checks whether `(x, z)` sits inside the dramatic central beach/cirque flight opening.
 * @param {number} x @param {number} z @param {number} beachClearHalf @param {number} canyonClearHalf
 */
function isInFlightCorridor(x, z, beachClearHalf, canyonClearHalf) {
  if (z > 475) return Math.abs(x) < beachClearHalf;
  if (z > 40) return Math.abs(x) < canyonClearHalf;
  return false;
}

/**
 * Computes shoreline crescent curve `zShore(x)` matching S4 bay geometry.
 * @param {number} x
 */
function approxBayShoreZ(x) {
  const dx = x / 480;
  return 692 - 0.34 * dx * dx * 340;
}

/**
 * Populates organic Far Cry 6 beach-berm coconut palm groves (`~220` hero 3D palms).
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {() => number} rng
 * @param {Array<{x:number,y:number,z:number,r:number}>} contactAoCollector
 */
/**
 * Checks whether `(x, z)` lies within `minDist2` squared distance of an existing palm.
 * @param {Array<{x:number,z:number}>} palms
 * @param {number} x
 * @param {number} z
 * @param {number} minDist2
 */
function isPalmTooClose(palms, x, z, minDist2) {
  for (let i = 0; i < palms.length; i++) {
    const dx = palms[i].x - x;
    const dz = palms[i].z - z;
    if (dx * dx + dz * dz < minDist2) return true;
  }
  return false;
}

/**
 * Generates randomized palm transform matching Far Cry 6 height, girth, yaw, and lean rules.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {boolean} isHeroEdge
 * @param {boolean} isYoung
 * @param {() => number} rng
 */
function createPalmPlacement(x, y, z, isHeroEdge, isYoung, rng) {
  let height;
  if (isYoung) height = 4.5 + rng() * 4.0;
  else if (isHeroEdge) height = 13.0 + rng() * 8.2;
  else height = 10.6 + rng() * 10.8;
  const girth = height * (isYoung ? 1.05 + rng() * 0.2 : 0.9 + rng() * 0.22);
  const toCenterYaw = x > 0 ? Math.PI * 0.86 : Math.PI * 0.14;
  const oceanYaw = Math.PI * 0.5 + (rng() - 0.5) * 1.15;
  const ry = rng() < 0.62 ? oceanYaw : toCenterYaw + (rng() - 0.5) * 0.75;
  // Far Cry 6 orientation: 85% stand nearly upright (0.5..4 deg), 15% shoreline gentle lean (5..8.5 deg)
  const lean = rng() < 0.85 ? 0.01 + rng() * 0.06 : 0.09 + rng() * 0.06;
  return { x, y: y - 0.35, z, sx: girth, sy: height, sz: girth, ry, lean, tint: rng() };
}

function scatterCoconutPalms(sampleHeight, rng, contactAoCollector) {
  /** @type {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,lean:number,tint:number}>} */
  const palms = [];

  const tryPlace = (x, z, isHeroEdge = false, isYoung = false) => {
    const cap = isYoung ? 284 : 224;
    if (palms.length >= cap || isInFlightCorridor(x, z, 18.0, 30.0)) return false;
    const h = sampleHeight(x, z);
    const minY = isYoung ? 4.2 : 2.9;
    if (!h || h.y < minY || h.y > 17.5 || h.ny < 0.7) return false;
    const minDist2 = isYoung ? 6.2 : isHeroEdge ? 14 : 11;
    if (isPalmTooClose(palms, x, z, minDist2)) return false;
    palms.push(createPalmPlacement(x, h.y, z, isHeroEdge, isYoung, rng));
    if (h.y < 12.0 && !isYoung) {
      contactAoCollector.push({ x, y: h.y, z, r: 3.8 + rng() * 2.4 });
    }
    return true;
  };

  // Hero flanking palm groves framing the sweeping central flight corridor
  for (let i = 0; i < 160 && palms.length < 62; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const x = side * (19 + rng() * 44);
    const z = approxBayShoreZ(x) - (24 + rng() * 145);
    tryPlace(x, z, true, false);
  }

  // Organic crescent bay-berm clusters (3-6 palms per grove across entire bay & headlands)
  for (let g = 0; g < 110 && palms.length < 224; g++) {
    const gx = (rng() * 2 - 1) * 425;
    const zShore = approxBayShoreZ(gx);
    const gz = zShore - (24 + rng() * 165);
    const members = 3 + Math.floor(rng() * 4);
    for (let m = 0; m < members; m++) {
      const ang = rng() * Math.PI * 2;
      const dist = rng() * 18;
      tryPlace(gx + Math.cos(ang) * dist, gz + Math.sin(ang) * dist, false, false);
    }
  }

  // ~60 shorter young beach palms/saplings (4.5..8.5 m) tucked under tall palms along back berm
  const tallCount = palms.length;
  for (let i = 0; i < 220 && palms.length < 284 && tallCount > 0; i++) {
    const p = palms[Math.floor(rng() * tallCount)];
    const ang = rng() * Math.PI * 2;
    const dist = 2.6 + rng() * 5.8;
    tryPlace(p.x + Math.cos(ang) * dist, p.z + Math.sin(ang) * dist, false, true);
  }
  return palms;
}

/**
 * Populates dense overlapping coastal fern/broadleaf bush clusters (`~1080`) breaking up
 * the sand-to-slope berm border and hugging rock outcrops & palm roots.
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {() => number} rng
 * @param {Array<{x:number,y:number,z:number}>} palms
 * @param {Array<{x:number,y:number,z:number,sx:number}>} rockAnchors
 * @param {Array<{x:number,y:number,z:number,r:number}>} contactAoCollector
 */
function scatterCoastalBushes(sampleHeight, rng, palms, rockAnchors, contactAoCollector) {
  /** @type {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} */
  const bushes = [];
  const tryPlace = (x, z, scaleMin, scaleMax, addAo = false, nearAnchor = false) => {
    if (bushes.length >= 820) return false;
    const h = sampleHeight(x, z);
    const minY = nearAnchor ? 5.0 : 5.2;
    if (!h || h.y < minY || h.y > 19.0 || h.ny < 0.62) return false;
    if (isInFlightCorridor(x, z, 20.0, 26.0)) return false;
    const s = (scaleMin + rng() * (scaleMax - scaleMin)) * 1.42;
    bushes.push({
      x,
      y: h.y - 0.22,
      z,
      sx: s * (0.95 + rng() * 0.38),
      sy: s * (0.78 + rng() * 0.44),
      sz: s * (0.95 + rng() * 0.38),
      ry: rng() * Math.PI * 2,
      tint: rng(),
    });
    if (addAo && h.y < 10.5) {
      contactAoCollector.push({ x, y: h.y, z, r: s * 1.45 });
    }
    return true;
  };

  // Hug palm trunk roots tightly (<= 5.0 m) for a lush tropical understory
  for (let i = 0; i < palms.length; i++) {
    const p = palms[i];
    const count = i % 3 === 0 ? 2 : 1;
    for (let j = 0; j < count; j++) {
      const ang = rng() * Math.PI * 2;
      const dist = 0.8 + rng() * 4.2;
      tryPlace(p.x + Math.cos(ang) * dist, p.z + Math.sin(ang) * dist, 1.9, 3.8, j === 0 && i % 2 === 0, true);
    }
  }

  // Hug upper coastal rock outcrops tightly (<= 5.0 m)
  for (let i = 0; i < rockAnchors.length; i++) {
    const r = rockAnchors[i];
    const ang = rng() * Math.PI * 2;
    const dist = Math.min(5.0, r.sx * (0.75 + rng() * 0.65) + 0.6);
    tryPlace(r.x + Math.cos(ang) * dist, r.z + Math.sin(ang) * dist, 1.5, 3.0, i % 3 === 0, true);
  }

  // Dense back-berm jungle wall (strictly y >= 5.2 m, NEVER scattered across open middle beach!)
  let attempts = 0;
  while (bushes.length < 820 && attempts < 9000) {
    attempts++;
    const x = (rng() * 2 - 1) * 440;
    const zShore = approxBayShoreZ(x);
    const z = zShore - (48 + rng() * 175);
    tryPlace(x, z, 2.3, 4.9, bushes.length % 5 === 0, false);
  }
  return bushes;
}

/**
 * Populates feathery coastal dune grass (`~880`) strictly hugging bushes, palms & rocks.
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {() => number} rng
 * @param {Array<{x:number,y:number,z:number}>} anchors
 */
function scatterDuneGrass(sampleHeight, rng, anchors) {
  /** @type {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} */
  const grass = [];
  if (!anchors.length) return grass;
  let attempts = 0;
  while (grass.length < 540 && attempts < 5500) {
    attempts++;
    const a = anchors[Math.floor(rng() * anchors.length)];
    const ang = rng() * Math.PI * 2;
    const dist = 0.6 + rng() * 4.4;
    const x = a.x + Math.cos(ang) * dist;
    const z = a.z + Math.sin(ang) * dist;
    const h = sampleHeight(x, z);
    if (!h || h.y < 5.0 || h.y > 12.5 || h.ny < 0.68) continue;
    const s = 1.25 + rng() * 1.45;
    grass.push({
      x,
      y: h.y - 0.1,
      z,
      sx: s * (0.9 + rng() * 0.35),
      sy: s * (0.82 + rng() * 0.52),
      sz: s * (0.9 + rng() * 0.35),
      ry: rng() * Math.PI * 2,
      tint: rng(),
    });
  }
  return grass;
}

/**
 * Populates puffy 3D rainforest canopy trees using a deterministic scale-invariant
 * physical-meter jittered grid (`26 m` spacing) across full island `bounds`
 * (covering cirque slopes AND lateral headlands `|x| > 780 m`).
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {() => number} rng
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} [bounds]
 */
function scatterCirqueCanopy(sampleHeight, rng, bounds = DEFAULT_FOLIAGE_BOUNDS) {
  /** @type {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} */
  const trees = [];
  const SP = 26;
  const xStart = -bounds.halfX + SP * 0.5;
  const xEnd = bounds.halfX - SP * 0.5;
  const zStart = -bounds.halfZ + SP * 0.5;
  const zEnd = bounds.halfZ - SP * 0.5;
  for (let z = zStart; z <= zEnd; z += SP) {
    for (let x = xStart; x <= xEnd; x += SP) {
      const jx = x + (rng() - 0.5) * SP * 0.72;
      const jz = z + (rng() - 0.5) * SP * 0.72;
      if (isInFlightCorridor(jx, jz, 24.0, 34.0)) continue;
      const h = sampleHeight(jx, jz);
      if (!h || h.y < 9.0 || h.y > 220.0 || h.ny < 0.56) continue;
      const s = (11.5 + rng() * 12.5) * 1.38;
      trees.push({
        x: jx,
        y: h.y - s * 0.22,
        z: jz,
        sx: s * (0.95 + rng() * 0.42),
        sy: s * (0.68 + rng() * 0.34),
        sz: s * (0.95 + rng() * 0.42),
        ry: rng() * Math.PI * 2,
        tint: rng(),
      });
    }
  }
  return trees;
}

const _dummyObj = new THREE.Object3D();
const _tmpColor = new THREE.Color();

/**
 * Configures a streamed InstancedMesh with preallocated DynamicDraw instanceMatrix & instanceColor.
 * @param {THREE.InstancedMesh} inst
 * @param {number} capacity
 */
function initStreamedInstancedMesh(inst, capacity) {
  inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const colAttr = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  colAttr.setUsage(THREE.DynamicDrawUsage);
  inst.instanceColor = colAttr;
  // Leave visible with count >= 1 on init so renderer.compile() precompiles all 11 foliage programs.
  inst.count = Math.min(1, capacity);
  inst.visible = true;
  inst.frustumCulled = false;
}

/**
 * Writes a palm transform + dual trunk/frond colors into flat typed arrays (init-time only).
 * @param {{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,lean:number,tint:number}} p
 * @param {Float32Array} matOut
 * @param {number} matOff
 * @param {Float32Array} trunkColOut
 * @param {number} colOff
 * @param {Float32Array | null} frondColOut
 * @param {number} colAltOff
 */
function writePalmInstance(p, matOut, matOff, trunkColOut, colOff, frondColOut, colAltOff) {
  _dummyObj.position.set(p.x, p.y, p.z);
  _dummyObj.rotation.set((p.tint - 0.5) * 0.04, p.ry, -p.lean);
  _dummyObj.scale.set(p.sx, p.sy, p.sz);
  _dummyObj.updateMatrix();
  matOut.set(_dummyObj.matrix.elements, matOff);
  const bShade = 0.72 + p.tint * 0.34;
  _tmpColor.setRGB(bShade, bShade * 0.96, bShade * 0.9);
  trunkColOut[colOff] = _tmpColor.r;
  trunkColOut[colOff + 1] = _tmpColor.g;
  trunkColOut[colOff + 2] = _tmpColor.b;
  if (frondColOut) {
    const fWarm = p.tint;
    _tmpColor.setRGB(0.84 + fWarm * 0.16, 0.82 + fWarm * 0.14, 0.72 + (1 - fWarm) * 0.14);
    frondColOut[colAltOff] = _tmpColor.r;
    frondColOut[colAltOff + 1] = _tmpColor.g;
    frondColOut[colAltOff + 2] = _tmpColor.b;
  }
}

/**
 * Returns a typed-array writer for bush (0), grass (1), or canopy (2) flora instances.
 * @param {number} mode
 */
function makeFloraWriter(mode) {
  /**
   * @param {{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}} it
   * @param {Float32Array} matOut
   * @param {number} matOff
   * @param {Float32Array} colOut
   * @param {number} colOff
   */
  return (it, matOut, matOff, colOut, colOff) => {
    _dummyObj.position.set(it.x, it.y, it.z);
    _dummyObj.rotation.set(0, it.ry, 0);
    _dummyObj.scale.set(it.sx, it.sy, it.sz);
    _dummyObj.updateMatrix();
    matOut.set(_dummyObj.matrix.elements, matOff);
    const t = it.tint;
    if (mode === 1) {
      _tmpColor.setRGB(0.72 + t * 0.24, 0.74 + t * 0.2, 0.52 + t * 0.18);
    } else if (mode === 2) {
      const deep = t < 0.52 ? 0.56 + t * 0.3 : 0.72 + (t - 0.52) * 0.36;
      _tmpColor.setRGB(deep * (0.72 + t * 0.18), deep * (0.9 + t * 0.1), deep * 0.62);
    } else {
      _tmpColor.setRGB(0.62 + t * 0.22, 0.74 + t * 0.18, 0.5 + (1 - t) * 0.14);
    }
    colOut[colOff] = _tmpColor.r;
    colOut[colOff + 1] = _tmpColor.g;
    colOut[colOff + 2] = _tmpColor.b;
  };
}

/**
 * Counts visible active draw calls across the 11 streamed foliage InstancedMeshes.
 * @param {number} l0 @param {number} l1 @param {number} l2 @param {number} b @param {number} bi @param {number} g @param {number} c @param {number} ci @param {number} ccl
 */
function countActiveFoliageDrawCalls(l0, l1, l2, b, bi, g, c, ci, ccl) {
  return (
    (l0 > 0 ? 2 : 0) +
    (l1 > 0 ? 2 : 0) +
    (l2 > 0 ? 1 : 0) +
    (b > 0 ? 1 : 0) +
    (bi > 0 ? 1 : 0) +
    (g > 0 ? 1 : 0) +
    (c > 0 ? 1 : 0) +
    (ci > 0 ? 1 : 0) +
    (ccl > 0 ? 1 : 0)
  );
}

/**
 * Validates required texture & uniform references for `buildS4FoliageSystem` (fail-loud).
 * @param {Record<string, any>} opts
 */
function assertFoliageSystemOpts(opts) {
  const required = [
    'canopyImpostorAlbedoTex',
    'canopyImpostorNormalTex',
    'canopyClusterAlbedoTex',
    'canopyClusterNormalTex',
    'palmImpostorAlbedoTex',
    'palmImpostorNormalTex',
    'bushImpostorAlbedoTex',
    'bushImpostorNormalTex',
    'camLocalPosUniform',
  ];
  for (const key of required) {
    if (!opts[key]) {
      throw new Error(
        `buildS4FoliageSystem requires all impostor textures and camLocalPosUniform (missing ${key})`
      );
    }
  }
}

/**
 * Builds the complete Far Cry 6 real 3D vegetation system for Sector 04.
 *
 * @param {THREE.Group} parent
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {{
 *   albedoTex: THREE.Texture,
 *   normalTex: THREE.Texture,
 *   canopyImpostorAlbedoTex: THREE.Texture,
 *   canopyImpostorNormalTex: THREE.Texture,
 *   canopyClusterAlbedoTex: THREE.Texture,
 *   canopyClusterNormalTex: THREE.Texture,
 *   palmImpostorAlbedoTex: THREE.Texture,
 *   palmImpostorNormalTex: THREE.Texture,
 *   bushImpostorAlbedoTex: THREE.Texture,
 *   bushImpostorNormalTex: THREE.Texture,
 *   camLocalPosUniform: { value: THREE.Vector3 },
 *   fogColorUniform: { value: THREE.Color },
 *   sunDirUniform: { value: THREE.Vector3 },
 *   contactAoCollector: Array<{x:number,y:number,z:number,r:number}>,
 *   rockAnchors?: Array<{x:number,y:number,z:number,sx:number}>,
 *   bounds?: { halfX: number, halfZ: number, sizeX: number, sizeZ: number },
 *   rng: () => number,
 * }} opts
 */
export function buildS4FoliageSystem(parent, sampleHeight, opts) {
  assertFoliageSystemOpts(opts);
  const {
    albedoTex,
    normalTex,
    canopyImpostorAlbedoTex,
    canopyImpostorNormalTex,
    canopyClusterAlbedoTex,
    canopyClusterNormalTex,
    palmImpostorAlbedoTex,
    palmImpostorNormalTex,
    bushImpostorAlbedoTex,
    bushImpostorNormalTex,
    camLocalPosUniform,
    fogColorUniform,
    sunDirUniform,
    contactAoCollector,
    rockAnchors = [],
    bounds = DEFAULT_FOLIAGE_BOUNDS,
    rng,
  } = opts;
  const timeUniform = { value: 0 };

  const palms = scatterCoconutPalms(sampleHeight, rng, contactAoCollector);
  const bushes = scatterCoastalBushes(sampleHeight, rng, palms, rockAnchors, contactAoCollector);
  const grassAnchors = [];
  for (let i = 0; i < palms.length; i++) grassAnchors.push(palms[i]);
  for (let i = 0; i < bushes.length; i += 2) grassAnchors.push(bushes[i]);
  for (let i = 0; i < rockAnchors.length; i++) grassAnchors.push(rockAnchors[i]);
  const grass = scatterDuneGrass(sampleHeight, rng, grassAnchors);
  const canopy = scatterCirqueCanopy(sampleHeight, rng, bounds);
  const canopyClusters = buildCanopyClusters(canopy, S4_CANOPY_CLUSTER_CELL_M);

  const lod0 = buildPalmGeometries(true);
  const lod1 = buildPalmGeometries(false);
  const bushGeo = buildCoastalBushGeo();
  const grassGeo = buildDuneGrassGeo();
  const canopyGeo = buildCirqueCanopyGeo();
  const palmImpGeo = buildFoliageImpostorGeo(S4_PALM_IMPOSTOR_SPEC.cutout);
  const bushImpGeo = buildFoliageImpostorGeo(S4_BUSH_IMPOSTOR_SPEC.cutout);
  const canopyImpGeo = buildFoliageImpostorGeo(S4_CANOPY_IMPOSTOR_SPEC.cutout);
  const canopyClusterGeo = buildFoliageImpostorGeo(S4_CANOPY_CLUSTER_SPEC.cutout);
  const { barkMap, barkNormalMap } = buildCoconutBarkTextures();

  // Complementary IGN dither cross-fade across all LOD swaps (zero vertex scale grow-pop!).
  const palmFade0 = /** @type {[number, number]} */ ([
    S4_PALM_IMPOSTOR_SPEC.lod0FadeOut[0],
    S4_PALM_IMPOSTOR_SPEC.lod0FadeOut[1],
  ]);
  const palmFade1 = /** @type {[number, number]} */ ([
    S4_PALM_IMPOSTOR_SPEC.lod1FadeOut[0],
    S4_PALM_IMPOSTOR_SPEC.lod1FadeOut[1],
  ]);
  const bushFade0 = /** @type {[number, number]} */ ([
    S4_BUSH_IMPOSTOR_SPEC.lod0FadeOut[0],
    S4_BUSH_IMPOSTOR_SPEC.lod0FadeOut[1],
  ]);
  const trunkMat0 = buildBarkMaterial(fogColorUniform, timeUniform, barkMap, barkNormalMap, [-1, -1], palmFade0);
  const trunkMat1 = buildBarkMaterial(fogColorUniform, timeUniform, barkMap, barkNormalMap, palmFade0, palmFade1);
  const frondMat0 = buildFoliageMaterial(
    albedoTex,
    normalTex,
    fogColorUniform,
    sunDirUniform,
    timeUniform,
    [-1, -1],
    palmFade0,
    0.028,
    0.28,
    new THREE.Vector3(0.76, 0.78, 0.64),
    'palm0'
  );
  const frondMat1 = buildFoliageMaterial(
    albedoTex,
    normalTex,
    fogColorUniform,
    sunDirUniform,
    timeUniform,
    palmFade0,
    palmFade1,
    0.02,
    0.22,
    new THREE.Vector3(0.76, 0.78, 0.64),
    'palm1'
  );
  const palmImpMat = buildFoliageImpostorMaterial({
    albedoTex: palmImpostorAlbedoTex,
    normalTex: palmImpostorNormalTex,
    camLocalPosUniform,
    fogColorUniform,
    sunDirUniform,
    fadeInRange: S4_PALM_IMPOSTOR_SPEC.lod2FadeIn,
    fadeOutRange: [-1, -1],
    spec: S4_PALM_IMPOSTOR_SPEC,
    cacheTag: 'palm-v1',
  });
  const bushMat = buildFoliageMaterial(
    albedoTex,
    normalTex,
    fogColorUniform,
    sunDirUniform,
    timeUniform,
    [-1, -1],
    bushFade0,
    0.065,
    0.18,
    new THREE.Vector3(0.32, 0.48, 0.22),
    'bush'
  );
  const bushImpMat = buildFoliageImpostorMaterial({
    albedoTex: bushImpostorAlbedoTex,
    normalTex: bushImpostorNormalTex,
    camLocalPosUniform,
    fogColorUniform,
    sunDirUniform,
    fadeInRange: S4_BUSH_IMPOSTOR_SPEC.lod1FadeIn,
    fadeOutRange: S4_BUSH_IMPOSTOR_SPEC.lod1FadeOut,
    spec: S4_BUSH_IMPOSTOR_SPEC,
    cacheTag: 'bush-v1',
  });
  const grassMat = buildFoliageMaterial(
    albedoTex,
    normalTex,
    fogColorUniform,
    sunDirUniform,
    timeUniform,
    [-1, -1],
    [190, 280],
    0.125,
    0.18,
    new THREE.Vector3(0.42, 0.5, 0.24),
    'grass'
  );
  const canopyMat = buildFoliageMaterial(
    albedoTex,
    normalTex,
    fogColorUniform,
    sunDirUniform,
    timeUniform,
    [-1, -1],
    [S4_CANOPY_IMPOSTOR_SPEC.fadeRange[0], S4_CANOPY_IMPOSTOR_SPEC.fadeRange[1]],
    0.032,
    0.08,
    new THREE.Vector3(0.2, 0.34, 0.14),
    'canopy'
  );
  const canopyImpMat = buildFoliageImpostorMaterial({
    albedoTex: canopyImpostorAlbedoTex,
    normalTex: canopyImpostorNormalTex,
    camLocalPosUniform,
    fogColorUniform,
    sunDirUniform,
    fadeInRange: S4_CANOPY_IMPOSTOR_SPEC.fadeRange,
    fadeOutRange: S4_CANOPY_IMPOSTOR_SPEC.lod1FadeOut,
    spec: S4_CANOPY_IMPOSTOR_SPEC,
    cacheTag: 'canopy-v1',
  });
  const canopyClusterMat = buildFoliageImpostorMaterial({
    albedoTex: canopyClusterAlbedoTex,
    normalTex: canopyClusterNormalTex,
    camLocalPosUniform,
    fogColorUniform,
    sunDirUniform,
    fadeInRange: S4_CANOPY_CLUSTER_SPEC.fadeInRange,
    fadeOutRange: [-1, -1],
    spec: S4_CANOPY_CLUSTER_SPEC,
    cacheTag: 'canopy-cluster-v1',
  });

  const palmCap = Math.max(1, palms.length);
  const bushCap = Math.max(1, bushes.length);
  const grassCap = Math.max(1, grass.length);
  const canopyCap = Math.max(1, canopy.length);
  const canopyClusterCap = Math.max(1, canopyClusters.length);
  const trunkInst0 = new THREE.InstancedMesh(lod0.trunkGeo, trunkMat0, palmCap);
  const frondsInst0 = new THREE.InstancedMesh(lod0.frondsGeo, frondMat0, palmCap);
  const trunkInst1 = new THREE.InstancedMesh(lod1.trunkGeo, trunkMat1, palmCap);
  const frondsInst1 = new THREE.InstancedMesh(lod1.frondsGeo, frondMat1, palmCap);
  const palmImpInst = new THREE.InstancedMesh(palmImpGeo, palmImpMat, palmCap);
  const bushInst = new THREE.InstancedMesh(bushGeo, bushMat, bushCap);
  const bushImpInst = new THREE.InstancedMesh(bushImpGeo, bushImpMat, bushCap);
  const grassInst = new THREE.InstancedMesh(grassGeo, grassMat, grassCap);
  const canopyInst = new THREE.InstancedMesh(canopyGeo, canopyMat, canopyCap);
  const canopyImpInst = new THREE.InstancedMesh(canopyImpGeo, canopyImpMat, canopyCap);
  const canopyClusterInst = new THREE.InstancedMesh(canopyClusterGeo, canopyClusterMat, canopyClusterCap);

  trunkInst0.name = 'S4_Palms_Trunk_LOD0';
  frondsInst0.name = 'S4_Palms_Fronds_LOD0';
  trunkInst1.name = 'S4_Palms_Trunk_LOD1';
  frondsInst1.name = 'S4_Palms_Fronds_LOD1';
  palmImpInst.name = 'S4_Palms_Impostor_LOD2';
  bushInst.name = 'S4_Coastal_Bushes_3D';
  bushImpInst.name = 'S4_Coastal_Bushes_Impostor_LOD1';
  grassInst.name = 'S4_Coastal_Grass_3D';
  canopyInst.name = 'S4_Cirque_Canopy_3D';
  canopyImpInst.name = 'S4_Cirque_Canopy_Impostor_LOD1';
  canopyClusterInst.name = 'S4_Cirque_Canopy_Cluster_LOD2';

  const meshes = [
    trunkInst0,
    frondsInst0,
    trunkInst1,
    frondsInst1,
    palmImpInst,
    bushInst,
    bushImpInst,
    grassInst,
    canopyInst,
    canopyImpInst,
    canopyClusterInst,
  ];
  const caps = [
    palmCap,
    palmCap,
    palmCap,
    palmCap,
    palmCap,
    bushCap,
    bushCap,
    grassCap,
    canopyCap,
    canopyCap,
    canopyClusterCap,
  ];
  for (let i = 0; i < meshes.length; i++) initStreamedInstancedMesh(meshes[i], caps[i]);

  const palmLayer = buildFoliageSpatialLayer(palms, writePalmInstance, 26, 12, true, bounds);
  const bushLayer = buildFoliageSpatialLayer(bushes, makeFloraWriter(0), 8, 6, false, bounds);
  const grassLayer = buildFoliageSpatialLayer(grass, makeFloraWriter(1), 4, 2.5, false, bounds);
  const canopyLayer = buildFoliageSpatialLayer(canopy, makeFloraWriter(2), 24, 22, false, bounds);
  const canopyClusterLayer = buildFoliageSpatialLayer(canopyClusters, makeFloraWriter(2), 48, 55, false, bounds);
  const totalNonEmptyMask = new Uint32Array(FOLIAGE_QT_MASK_WORDS);
  const visMask = new Uint32Array(FOLIAGE_QT_MASK_WORDS);
  for (let w = 0; w < FOLIAGE_QT_MASK_WORDS; w++) {
    totalNonEmptyMask[w] =
      palmLayer.nonEmptyMask[w] |
      bushLayer.nonEmptyMask[w] |
      grassLayer.nonEmptyMask[w] |
      canopyLayer.nonEmptyMask[w] |
      canopyClusterLayer.nonEmptyMask[w];
  }
  const totalNonEmptyCells = countMaskBits(totalNonEmptyMask);

  const palmPair0 = [trunkInst0, frondsInst0];
  const palmPair1 = [trunkInst1, frondsInst1];
  const palmImpTargets = [palmImpInst];
  const palmImpColors = [palmLayer.srcColorsAlt];
  const bushTargets = [bushInst];
  const bushImpTargets = [bushImpInst];
  const grassTargets = [grassInst];
  const canopyTargets = [canopyInst];
  const canopyImpTargets = [canopyImpInst];
  const canopyClusterTargets = [canopyClusterInst];
  const palmMask0 = createLayerBitmask();
  const palmMask1 = createLayerBitmask();
  const palmImpMask = createLayerBitmask();
  const bushMask = createLayerBitmask();
  const bushImpMask = createLayerBitmask();
  const grassMask = createLayerBitmask();
  const canopyMask = createLayerBitmask();
  const canopyImpMask = createLayerBitmask();
  const canopyClusterMask = createLayerBitmask();
  const visIndices = new Int32Array(FOLIAGE_QT_CELLS);
  const visDMin = new Float32Array(FOLIAGE_QT_CELLS);
  const visDMax = new Float32Array(FOLIAGE_QT_CELLS);
  const selStats = { visibleCells: 0, culledSubtrees: 0, culledCells: 0 };

  const group = new THREE.Group();
  group.name = 'S4_FarCry6_Foliage_Group';
  // Opaque palm trunks render right after terrain/boulders (6) before alpha-tested foliage (9).
  trunkInst0.renderOrder = 6;
  trunkInst1.renderOrder = 6;
  frondsInst0.renderOrder = 9;
  frondsInst1.renderOrder = 9;
  palmImpInst.renderOrder = 9;
  bushInst.renderOrder = 9;
  bushImpInst.renderOrder = 9;
  grassInst.renderOrder = 9;
  canopyInst.renderOrder = 9;
  canopyImpInst.renderOrder = 9;
  canopyClusterInst.renderOrder = 9;
  for (const m of meshes) {
    group.add(m);
  }
  parent.add(group);

  const triOf = (geo) => (geo.index ? geo.index.count / 3 : 0);
  const palmLod0Tris = Math.round(triOf(lod0.trunkGeo) + triOf(lod0.frondsGeo));
  const palmLod1Tris = Math.round(triOf(lod1.trunkGeo) + triOf(lod1.frondsGeo));
  const bushTris = Math.round(triOf(bushGeo));
  const grassTris = Math.round(triOf(grassGeo));
  const canopyTris = Math.round(triOf(canopyGeo));
  const palmImpTris = Math.round(triOf(palmImpGeo));
  const bushImpTris = Math.round(triOf(bushImpGeo));
  const canopyImpTris = Math.round(triOf(canopyImpGeo));
  const canopyClusterTris = Math.round(triOf(canopyClusterGeo));
  const totalFoliageTris =
    palms.length * palmLod0Tris + bushes.length * bushTris + grass.length * grassTris + canopy.length * canopyTris;

  const stats = {
    palmCount: palms.length,
    bushCount: bushes.length,
    grassCount: grass.length,
    canopyCount: canopy.length,
    canopyClusterCount: canopyClusters.length,
    drawCalls: meshes.length,
    palmLod0Tris,
    palmLod1Tris,
    totalFoliageTris,
  };

  const activeStats = {
    visibleCells: 0,
    totalNonEmptyCells,
    culledSubtrees: 0,
    activePalmL0: 0,
    activePalmL1: 0,
    activePalmL2: 0,
    totalPalms: palms.length,
    activeBushes: 0,
    activeBushesL1: 0,
    totalBushes: bushes.length,
    activeGrass: 0,
    totalGrass: grass.length,
    activeCanopy: 0,
    activeCanopyL0: 0,
    activeCanopyL1: 0,
    activeCanopyCluster: 0,
    totalCanopy: canopy.length,
    totalCanopyClusters: canopyClusters.length,
    activeTris: 0,
    totalFoliageTris,
    savedPct: 100,
    activeDrawCalls: 0,
    uploadedThisFrame: false,
  };

  /**
   * Updates foliage wind uniform and streams visible quadtree cells into GPU InstancedMeshes.
   * @param {number} shaderTime
   * @param {THREE.Vector3 | null} camLocalPos
   * @param {{ intersectsBox: (box: THREE.Box3) => boolean } | null} localFrustum
   * @param {boolean} hidden
   */
  function update(shaderTime, camLocalPos, localFrustum, hidden) {
    timeUniform.value = shaderTime;
    group.visible = !hidden;
    if (hidden || !camLocalPos) {
      activeStats.visibleCells = 0;
      activeStats.culledSubtrees = 0;
      activeStats.activePalmL0 = 0;
      activeStats.activePalmL1 = 0;
      activeStats.activePalmL2 = 0;
      activeStats.activeBushes = 0;
      activeStats.activeBushesL1 = 0;
      activeStats.activeGrass = 0;
      activeStats.activeCanopy = 0;
      activeStats.activeCanopyL0 = 0;
      activeStats.activeCanopyL1 = 0;
      activeStats.activeCanopyCluster = 0;
      activeStats.activeTris = 0;
      activeStats.savedPct = 100;
      activeStats.activeDrawCalls = 0;
      activeStats.uploadedThisFrame = false;
      return;
    }

    const cx = camLocalPos.x;
    const cy = camLocalPos.y;
    const cz = camLocalPos.z;
    visMask.fill(0);
    let culledSubtrees = 0;
    let uploaded = false;

    const pSel = selectFoliageCells(palmLayer, cx, cy, cz, localFrustum, visIndices, visDMin, visDMax, selStats);
    culledSubtrees += pSel.culledSubtrees;
    const rP0 = compactLayerToInstancedMesh(
      palmLayer,
      visIndices,
      visDMin,
      visDMax,
      pSel.visibleCells,
      0,
      S4_PALM_IMPOSTOR_SPEC.lod0StreamMax,
      palmPair0,
      palmMask0
    );
    const rP1 = compactLayerToInstancedMesh(
      palmLayer,
      visIndices,
      visDMin,
      visDMax,
      pSel.visibleCells,
      S4_PALM_IMPOSTOR_SPEC.lod1StreamRange[0],
      S4_PALM_IMPOSTOR_SPEC.lod1StreamRange[1],
      palmPair1,
      palmMask1
    );
    const rP2 = compactLayerToInstancedMesh(
      palmLayer,
      visIndices,
      visDMin,
      visDMax,
      pSel.visibleCells,
      S4_PALM_IMPOSTOR_SPEC.lod2StreamRange[0],
      S4_PALM_IMPOSTOR_SPEC.lod2StreamRange[1],
      palmImpTargets,
      palmImpMask,
      palmImpColors
    );
    uploaded = uploaded || rP0.uploaded || rP1.uploaded || rP2.uploaded;

    const bSel = selectFoliageCells(bushLayer, cx, cy, cz, localFrustum, visIndices, visDMin, visDMax, selStats);
    culledSubtrees += bSel.culledSubtrees;
    const rB = compactLayerToInstancedMesh(
      bushLayer,
      visIndices,
      visDMin,
      visDMax,
      bSel.visibleCells,
      0,
      S4_BUSH_IMPOSTOR_SPEC.lod0StreamMax,
      bushTargets,
      bushMask
    );
    const rBI = compactLayerToInstancedMesh(
      bushLayer,
      visIndices,
      visDMin,
      visDMax,
      bSel.visibleCells,
      S4_BUSH_IMPOSTOR_SPEC.lod1StreamRange[0],
      S4_BUSH_IMPOSTOR_SPEC.lod1StreamRange[1],
      bushImpTargets,
      bushImpMask
    );
    uploaded = uploaded || rB.uploaded || rBI.uploaded;

    const gSel = selectFoliageCells(grassLayer, cx, cy, cz, localFrustum, visIndices, visDMin, visDMax, selStats);
    culledSubtrees += gSel.culledSubtrees;
    const rG = compactLayerToInstancedMesh(
      grassLayer,
      visIndices,
      visDMin,
      visDMax,
      gSel.visibleCells,
      0,
      290,
      grassTargets,
      grassMask
    );
    uploaded = uploaded || rG.uploaded;

    const cSel = selectFoliageCells(canopyLayer, cx, cy, cz, localFrustum, visIndices, visDMin, visDMax, selStats);
    culledSubtrees += cSel.culledSubtrees;
    const rC = compactLayerToInstancedMesh(
      canopyLayer,
      visIndices,
      visDMin,
      visDMax,
      cSel.visibleCells,
      0,
      S4_CANOPY_IMPOSTOR_SPEC.lod0MaxStreamDist,
      canopyTargets,
      canopyMask
    );
    const rCI = compactLayerToInstancedMesh(
      canopyLayer,
      visIndices,
      visDMin,
      visDMax,
      cSel.visibleCells,
      S4_CANOPY_IMPOSTOR_SPEC.lod1StreamRange[0],
      S4_CANOPY_IMPOSTOR_SPEC.lod1StreamRange[1],
      canopyImpTargets,
      canopyImpMask
    );
    const clSel = selectFoliageCells(
      canopyClusterLayer,
      cx,
      cy,
      cz,
      localFrustum,
      visIndices,
      visDMin,
      visDMax,
      selStats
    );
    culledSubtrees += clSel.culledSubtrees;
    const rCL = compactLayerToInstancedMesh(
      canopyClusterLayer,
      visIndices,
      visDMin,
      visDMax,
      clSel.visibleCells,
      S4_CANOPY_CLUSTER_SPEC.streamRange[0],
      S4_CANOPY_CLUSTER_SPEC.streamRange[1],
      canopyClusterTargets,
      canopyClusterMask
    );
    uploaded = uploaded || rC.uploaded || rCI.uploaded || rCL.uploaded;

    for (let w = 0; w < FOLIAGE_QT_MASK_WORDS; w++) {
      visMask[w] =
        rP0.words[w] |
        rP1.words[w] |
        rP2.words[w] |
        rB.words[w] |
        rBI.words[w] |
        rG.words[w] |
        rC.words[w] |
        rCI.words[w] |
        rCL.words[w];
    }

    const activeTris =
      rP0.activeCount * palmLod0Tris +
      rP1.activeCount * palmLod1Tris +
      rP2.activeCount * palmImpTris +
      rB.activeCount * bushTris +
      rBI.activeCount * bushImpTris +
      rG.activeCount * grassTris +
      rC.activeCount * canopyTris +
      rCI.activeCount * canopyImpTris +
      rCL.activeCount * canopyClusterTris;
    activeStats.visibleCells = countMaskBits(visMask);
    activeStats.culledSubtrees = culledSubtrees;
    activeStats.activePalmL0 = rP0.activeCount;
    activeStats.activePalmL1 = rP1.activeCount;
    activeStats.activePalmL2 = rP2.activeCount;
    activeStats.activeBushes = rB.activeCount + rBI.activeCount;
    activeStats.activeBushesL1 = rBI.activeCount;
    activeStats.activeGrass = rG.activeCount;
    activeStats.activeCanopyL0 = rC.activeCount;
    activeStats.activeCanopyL1 = rCI.activeCount;
    activeStats.activeCanopyCluster = rCL.activeCount;
    activeStats.activeCanopy = rC.activeCount + rCI.activeCount + rCL.activeCount;
    activeStats.activeTris = activeTris;
    activeStats.savedPct =
      totalFoliageTris > 0 ? Math.round(((totalFoliageTris - activeTris) / totalFoliageTris) * 100) : 0;
    activeStats.activeDrawCalls = countActiveFoliageDrawCalls(
      rP0.activeCount,
      rP1.activeCount,
      rP2.activeCount,
      rB.activeCount,
      rBI.activeCount,
      rG.activeCount,
      rC.activeCount,
      rCI.activeCount,
      rCL.activeCount
    );
    activeStats.uploadedThisFrame = uploaded;
  }

  function getQuadtreeStats() {
    return activeStats;
  }

  function dispose() {
    parent.remove(group);
    lod0.trunkGeo.dispose();
    lod0.frondsGeo.dispose();
    lod1.trunkGeo.dispose();
    lod1.frondsGeo.dispose();
    bushGeo.dispose();
    grassGeo.dispose();
    canopyGeo.dispose();
    palmImpGeo.dispose();
    bushImpGeo.dispose();
    canopyImpGeo.dispose();
    canopyClusterGeo.dispose();
    trunkMat0.dispose();
    trunkMat1.dispose();
    barkMap.dispose();
    barkNormalMap.dispose();
    frondMat0.dispose();
    frondMat1.dispose();
    palmImpMat.dispose();
    bushMat.dispose();
    bushImpMat.dispose();
    grassMat.dispose();
    canopyMat.dispose();
    canopyImpMat.dispose();
    canopyClusterMat.dispose();
  }

  return { group, stats, update, getQuadtreeStats, dispose };
}
