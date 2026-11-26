import { clamp, lerp } from './math.js';
import {
  GI_ZLUT_SIZE,
  relocateProbeSdf3D,
  inpaintTrappedProbes,
  buildIdentityZLayout,
  buildAdaptiveZLayout,
  sampleZLutCpu,
  quantizeProbeOffset,
} from './giProbeAdaptive.js';

/**
 * Single Source of Truth (SSOT) for the 3D Ambient Cube GI probe volume:
 * - Grid: 4 (X) x 3 (Y) x 32 (Z) = 384 probes
 * - Packed into ONE WebGL2 RGBA16F Data3DTexture of (W=32, H=4, D=18) = 18.0 KiB VRAM
 * - S axis (W=32): Z periodic over 355m corridor (RepeatWrapping, 11.1m step) or clamped in Boss Arena
 * - T axis (H=4): X navigable lateral span [-22, +22]m (ClampToEdgeWrapping, 0 cliff clipping)
 * - R axis (D=6*3=18): 6 Ambient Cube faces (+X,-X,+Y,-Y,+Z,-Z) x 3 calibrated Y-levels:
 *   y0=2.6m (water bounce), y1=9.5m (under bridge/oilrig/arch), y2=19.5m (above decks / open sky).
 *   Strictly intra-face hardware trilinear filtering (0% cross-face bleed).
 */
export const GI_Y_LEVELS = Object.freeze([2.6, 9.5, 19.5]);

export const GI_GRID_SPEC = Object.freeze({
  nx: 4,
  ny: 3,
  nz: 32,
  faces: 6,
  minX: -22.0,
  maxX: 22.0,
  minY: GI_Y_LEVELS[0],
  midY: GI_Y_LEVELS[1],
  maxY: GI_Y_LEVELS[2],
  corridorMinZ: -310.0,
  corridorSpanZ: 355.0,
  arenaMinZ: -115.0,
  arenaSpanZ: 145.0,
  raysPerFace: 5,
  maxRayDist: 56.0,
});

/** High-quality offline baker configuration used by `task gi:bake` -> `assets/gi/probes.v1.bin`. */
export const GI_HIGH_CONFIG = Object.freeze({
  raysPerFace: 64,
  bounces: 2,
});

/** Canonical SSOT boss hull / backdrop proxy boxes for Phase 2 Boss Arena bakes. */
export function buildCanonicalBossExtraBoxes(level) {
  if (level === 1) {
    return [{ minX: -12, maxX: 12, minY: 0, maxY: 16, minZ: -84, maxZ: -32 }];
  }
  if (level === 2) {
    return [{ minX: -14, maxX: 14, minY: 0, maxY: 15, minZ: -86, maxZ: -34 }];
  }
  if (level === 3) {
    return [{ minX: -48, maxX: 48, minY: 0, maxY: 36, minZ: -124, maxZ: -96 }];
  }
  return [];
}

/** Maps relative altitude `yRel = worldY - waterY` into continuous Y-layer index `[0, 2]`. */
export function mapGiRelativeYToIndex(yRel) {
  if (yRel <= GI_Y_LEVELS[1]) {
    return clamp((yRel - GI_Y_LEVELS[0]) / (GI_Y_LEVELS[1] - GI_Y_LEVELS[0]), 0, 1);
  }
  return 1 + clamp((yRel - GI_Y_LEVELS[1]) / (GI_Y_LEVELS[2] - GI_Y_LEVELS[1]), 0, 1);
}

/** Normalized sun direction matching `src/core/math.js` (`SUN_DIR`) without Three.js dependency. */
const SUN_X = -0.58;
const SUN_Y = 0.19;
const SUN_Z = -0.79;
const SUN_LEN = Math.hypot(SUN_X, SUN_Y, SUN_Z);
export const GI_SUN_DIR = Object.freeze([SUN_X / SUN_LEN, SUN_Y / SUN_LEN, SUN_Z / SUN_LEN]);

/**
 * Linear-space biome lighting palettes calibrated against the Three.js `hemiLight + PMREM` baseline
 * so GI preserves global exposure while injecting rich spatial/directional bounce & shadow contrast.
 */
export const GI_BIOME_PALETTES = Object.freeze({
  ocean: Object.freeze({
    skyZenith: Object.freeze([0.28, 0.58, 0.98]),
    skyHorizon: Object.freeze([0.62, 0.74, 0.88]),
    sunColor: Object.freeze([1.52, 1.06, 0.56]),
    waterLit: Object.freeze([0.14, 0.52, 0.74]),
    waterShadow: Object.freeze([0.05, 0.18, 0.28]),
    bounceSide: Object.freeze([0.26, 0.46, 0.64]),
    pmremGroundHex: 0x1c425c,
  }),
  canyon: Object.freeze({
    skyZenith: Object.freeze([0.32, 0.58, 0.92]),
    skyHorizon: Object.freeze([0.9, 0.62, 0.4]),
    sunColor: Object.freeze([1.72, 0.96, 0.42]),
    waterLit: Object.freeze([0.66, 0.32, 0.14]),
    waterShadow: Object.freeze([0.25, 0.12, 0.06]),
    bounceSide: Object.freeze([0.84, 0.34, 0.13]),
    pmremGroundHex: 0x6b3a20,
  }),
  amazon: Object.freeze({
    skyZenith: Object.freeze([0.2, 0.62, 0.98]),
    skyHorizon: Object.freeze([0.52, 0.82, 0.92]),
    sunColor: Object.freeze([1.54, 1.28, 0.72]),
    waterLit: Object.freeze([0.12, 0.56, 0.36]),
    waterShadow: Object.freeze([0.05, 0.24, 0.15]),
    bankLit: Object.freeze([0.26, 0.64, 0.16]),
    bounceSide: Object.freeze([0.2, 0.64, 0.2]),
    pmremGroundHex: 0x1e4d26,
  }),
});

/** Representative linear surface albedos per scenery kind for 1-bounce CPU ray-tracing. */
const KIND_ALBEDO = Object.freeze({
  oilrig: Object.freeze([0.42, 0.48, 0.55]),
  oilrigYellow: Object.freeze([0.68, 0.42, 0.08]),
  bastion: Object.freeze([0.36, 0.43, 0.52]),
  seastack: Object.freeze([0.34, 0.4, 0.46]),
  canyoncliff: Object.freeze([0.74, 0.25, 0.09]),
  butte: Object.freeze([0.68, 0.23, 0.08]),
  bridge: Object.freeze([0.34, 0.28, 0.22]),
  boulder: Object.freeze([0.46, 0.22, 0.1]),
  junglebank: Object.freeze([0.18, 0.58, 0.16]),
  jungleTrunk: Object.freeze([0.28, 0.18, 0.1]),
  junglearch: Object.freeze([0.24, 0.48, 0.18]),
  carbet: Object.freeze([0.5, 0.32, 0.14]),
  islet: Object.freeze([0.22, 0.54, 0.16]),
  snag: Object.freeze([0.48, 0.44, 0.36]),
  boss: Object.freeze([0.34, 0.4, 0.48]),
});

/** IEEE-754 binary32 -> binary16 (Uint16) encoder for WebGL2 `HalfFloatType` Data3DTexture upload. */
const _f32View = new Float32Array(1);
const _u32View = new Uint32Array(_f32View.buffer);

export function float32ToHalf(value) {
  if (!Number.isFinite(value)) return value > 0 ? 0x7c00 : value < 0 ? 0xfc00 : 0x7e00;
  _f32View[0] = value;
  const bits = _u32View[0];
  const sign = (bits >>> 16) & 0x8000;
  const exp = ((bits >>> 23) & 0xff) - 112;
  const mant = bits & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    const sub = (mant | 0x800000) >>> (1 - exp);
    return sign | ((sub + 0x1000) >>> 13);
  }
  if (exp >= 31) return sign | 0x7bff;
  return sign | (exp << 10) | ((mant + 0x1000) >>> 13);
}

/** Wraps a Z coordinate cleanly into `[minZ, minZ + spanZ)`. */
export function wrapPeriodicZ(z, minZ = GI_GRID_SPEC.corridorMinZ, spanZ = GI_GRID_SPEC.corridorSpanZ) {
  const shifted = z - minZ;
  return (((shifted % spanZ) + spanZ) % spanZ) + minZ;
}

/** Resolves linear biome palette for sector level `1 | 2 | 3`. */
export function resolveBiomePalette(level = 1) {
  if (level === 2) return GI_BIOME_PALETTES.canyon;
  if (level === 3) return GI_BIOME_PALETTES.amazon;
  return GI_BIOME_PALETTES.ocean;
}

/**
 * Generates deterministic 5-ray stratified quincunx bundles (center + 4 diagonals)
 * per Ambient Cube face (`0:+X, 1:-X, 2:+Y, 3:-Y, 4:+Z, 5:-Z`) for low-frequency diffuse integration.
 */
function buildFaceRayBundles() {
  const bundles = [];
  const pts = [
    [0.0, 0.0],
    [-0.58, -0.58],
    [0.58, -0.58],
    [-0.58, 0.58],
    [0.58, 0.58],
  ];
  for (let face = 0; face < 6; face++) {
    const rays = [];
    for (let i = 0; i < pts.length; i++) {
      const u = pts[i][0];
      const v = pts[i][1];
      let dx = 0;
      let dy = 0;
      let dz = 0;
      if (face === 0) {
        dx = 1;
        dy = u;
        dz = v;
      } else if (face === 1) {
        dx = -1;
        dy = u;
        dz = v;
      } else if (face === 2) {
        dx = u;
        dy = 1;
        dz = v;
      } else if (face === 3) {
        dx = u;
        dy = -1;
        dz = v;
      } else if (face === 4) {
        dx = u;
        dy = v;
        dz = 1;
      } else {
        dx = u;
        dy = v;
        dz = -1;
      }
      const inv = 1 / Math.hypot(dx, dy, dz);
      rays.push([dx * inv, dy * inv, dz * inv, i === 0 ? 1.35 : inv]);
    }
    bundles.push(rays);
  }
  return bundles;
}

const FACE_RAY_BUNDLES = buildFaceRayBundles();

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const FACE_BASES = Object.freeze([
  { n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] },
  { n: [-1, 0, 0], u: [0, 1, 0], v: [0, 0, -1] },
  { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
]);
const _fibonacciBundleCache = new Map();

/**
 * Generates deterministic cosine-weighted Fibonacci hemisphere ray bundles per Ambient Cube face
 * for high-quality offline GI baking (smooth soft shadows & multi-bounce integration).
 */
export function buildFibonacciFaceRayBundles(raysPerFace = GI_HIGH_CONFIG.raysPerFace) {
  const count = Math.max(8, raysPerFace | 0);
  if (_fibonacciBundleCache.has(count)) return _fibonacciBundleCache.get(count);
  const bundles = [];
  for (let face = 0; face < 6; face++) {
    const { n, u, v } = FACE_BASES[face];
    const rays = [];
    for (let i = 0; i < count; i++) {
      const r = Math.sqrt((i + 0.5) / count);
      const phi = i * GOLDEN_ANGLE;
      const a = r * Math.cos(phi);
      const b = r * Math.sin(phi);
      const c = Math.sqrt(Math.max(0.01, 1 - r * r));
      const dx = c * n[0] + a * u[0] + b * v[0];
      const dy = c * n[1] + a * u[1] + b * v[1];
      const dz = c * n[2] + a * u[2] + b * v[2];
      const inv = 1 / Math.hypot(dx, dy, dz);
      // Cosine-weighted hemisphere sample: weight by c matches Valve HL2 N^2 directional lobe
      rays.push([dx * inv, dy * inv, dz * inv, c]);
    }
    bundles.push(rays);
  }
  _fibonacciBundleCache.set(count, bundles);
  return bundles;
}

function pushBox(boxes, minX, maxX, minY, maxY, minZ, maxZ, albedo) {
  boxes.push({ minX, maxX, minY, maxY, minZ, maxZ, r: albedo[0], g: albedo[1], b: albedo[2] });
}

function appendOilRigProxy(boxes, emissives, x, z, s) {
  const deckY = 12.2 * s;
  pushBox(boxes, x - 13 * s, x + 13 * s, deckY, deckY + 2.2 * s, z - 9.5 * s, z + 9.5 * s, KIND_ALBEDO.oilrig);
  pushBox(
    boxes,
    x - 10 * s,
    x - 1 * s,
    deckY + 2.2 * s,
    deckY + 6.8 * s,
    z - 6.5 * s,
    z - 1.5 * s,
    KIND_ALBEDO.oilrigYellow
  );
  const lx = 10.5 * s;
  const lz = 7.5 * s;
  const legH = 1.25 * s;
  pushBox(boxes, x - lx - legH, x - lx + legH, 0, deckY, z - lz - legH, z - lz + legH, KIND_ALBEDO.oilrig);
  pushBox(boxes, x + lx - legH, x + lx + legH, 0, deckY, z - lz - legH, z - lz + legH, KIND_ALBEDO.oilrig);
  pushBox(boxes, x - lx - legH, x - lx + legH, 0, deckY, z + lz - legH, z + lz + legH, KIND_ALBEDO.oilrig);
  pushBox(boxes, x + lx - legH, x + lx + legH, 0, deckY, z + lz - legH, z + lz + legH, KIND_ALBEDO.oilrig);
  // L2: OilRig orange flare stack + warm industrial underside deck work-glow
  emissives.push({
    x: x - 9.6 * s,
    y: 27.8 * s,
    z: z + 3.0 * s,
    r: 3.6,
    g: 1.45,
    b: 0.25,
    radius: 34.0,
    power: 0.95,
  });
  emissives.push({
    x: x - 4.5 * s,
    y: deckY - 1.0,
    z: z - 2.0 * s,
    r: 1.5,
    g: 0.78,
    b: 0.22,
    radius: 22.0,
    power: 0.36,
  });
}

function appendBridgeOrArchProxy(boxes, x, z, isArch) {
  const deckY = 14.5;
  const deckTop = isArch ? 17.6 : 16.2;
  const halfZ = isArch ? 4.4 : 4.0;
  const pierX = isArch ? 16.5 : 17.5;
  const pierW = isArch ? 2.8 : 2.2;
  const alb = isArch ? KIND_ALBEDO.junglearch : KIND_ALBEDO.bridge;
  pushBox(boxes, x - 34, x + 34, deckY, deckTop, z - halfZ, z + halfZ, alb);
  pushBox(boxes, x - pierX - pierW, x - pierX + pierW, 0, deckY, z - pierW, z + pierW, alb);
  pushBox(boxes, x + pierX - pierW, x + pierX + pierW, 0, deckY, z - pierW, z + pierW, alb);
}

function appendScenerySlotProxies(boxes, emissives, slot, waterY) {
  const kind = slot.kind;
  const x = slot.x ?? 0;
  const z = slot.z ?? 0;
  const yBase = (slot.y ?? waterY) - waterY;
  const s = slot.scale || 1;
  if (kind === 'oilrig') return appendOilRigProxy(boxes, emissives, x, z, s);
  if (kind === 'bridge') return appendBridgeOrArchProxy(boxes, x, z, false);
  if (kind === 'junglearch') return appendBridgeOrArchProxy(boxes, x, z, true);
  if (kind === 'canyoncliff') {
    const h = (slot.height || 28) * s;
    const hw = 10.5 * s;
    return pushBox(boxes, x - hw, x + hw, yBase, yBase + h, z - hw, z + hw, KIND_ALBEDO.canyoncliff);
  }
  if (kind === 'butte') {
    const h = (slot.height || 18) * s;
    const hw = (slot.radius || 4.5) * s;
    return pushBox(boxes, x - hw, x + hw, yBase, yBase + h, z - hw, z + hw, KIND_ALBEDO.butte);
  }
  if (kind === 'bastion' || kind === 'seastack') {
    const h = (slot.height || 18) * s;
    const hw = (kind === 'bastion' ? 6.8 : slot.radius || 4.8) * s;
    return pushBox(boxes, x - hw, x + hw, yBase, yBase + h, z - hw, z + hw, KIND_ALBEDO[kind]);
  }
  if (kind === 'junglebank') {
    const hw = 10.5 * s;
    pushBox(boxes, x - hw, x + hw, yBase, yBase + 7.5 * s, z - hw, z + hw, KIND_ALBEDO.jungleTrunk);
    return pushBox(
      boxes,
      x - hw * 1.15,
      x + hw * 1.15,
      yBase + 6.5 * s,
      yBase + 19.5 * s,
      z - hw,
      z + hw,
      KIND_ALBEDO.junglebank
    );
  }
  if (kind === 'carbet') {
    const hw = 3.2 * s;
    pushBox(boxes, x - hw, x + hw, yBase, yBase + 5.8 * s, z - hw, z + hw, KIND_ALBEDO.carbet);
    // L2: Warm riverside amber lantern on Amazonian stilt carbets
    emissives.push({
      x: x + (x < 0 ? 2.6 : -2.6),
      y: yBase + 3.6 * s,
      z,
      r: 2.4,
      g: 1.55,
      b: 0.55,
      radius: 22.0,
      power: 0.72,
    });
    return;
  }
  if (kind === 'islet') {
    const hw = 4.2 * s;
    return pushBox(boxes, x - hw, x + hw, yBase, yBase + 9.5 * s, z - hw, z + hw, KIND_ALBEDO.islet);
  }
}

function duplicatePeriodicGhosts(boxes, emissives, minZ, spanZ) {
  const baseBoxCount = boxes.length;
  for (let i = 0; i < baseBoxCount; i++) {
    const b = boxes[i];
    if (b.maxZ > minZ + spanZ - 64) boxes.push({ ...b, minZ: b.minZ - spanZ, maxZ: b.maxZ - spanZ });
    if (b.minZ < minZ + 64) boxes.push({ ...b, minZ: b.minZ + spanZ, maxZ: b.maxZ + spanZ });
  }
  const baseEmCount = emissives.length;
  for (let i = 0; i < baseEmCount; i++) {
    const e = emissives[i];
    if (e.z > minZ + spanZ - 42) emissives.push({ ...e, z: e.z - spanZ });
    if (e.z < minZ + 42) emissives.push({ ...e, z: e.z + spanZ });
  }
}

/**
 * Builds hollow structural proxy boxes + static major emissive descriptors (L2)
 * from normalized scenery descriptors, duplicating ghost copies across periodic Z boundaries.
 */
export function buildGiProxyScene(slots, { periodic = true, waterY = 0, extraBoxes = [] } = {}) {
  const boxes = [];
  const emissives = [];
  const minZ = GI_GRID_SPEC.corridorMinZ;
  const spanZ = GI_GRID_SPEC.corridorSpanZ;

  for (let i = 0; i < slots.length; i++) {
    const sl = slots[i];
    if (!sl || sl.approachCleared || sl.kind === 'waterfall') continue;
    const baseZ = periodic ? wrapPeriodicZ(sl.z ?? 0, minZ, spanZ) : (sl.z ?? 0);
    appendScenerySlotProxies(boxes, emissives, { ...sl, z: baseZ }, waterY);
  }
  for (let i = 0; i < extraBoxes.length; i++) {
    const eb = extraBoxes[i];
    pushBox(
      boxes,
      eb.minX,
      eb.maxX,
      eb.minY - waterY,
      eb.maxY - waterY,
      eb.minZ,
      eb.maxZ,
      eb.albedo || KIND_ALBEDO.boss
    );
  }
  if (periodic) duplicatePeriodicGhosts(boxes, emissives, minZ, spanZ);
  return { boxes, emissives };
}

/** Zero-allocation scratch hit record for flat-array ray-AABB traversal. */
const _hit = { t: 0, tmax: 0, axis: -1, sign: 0 };

function updateSlabAxis(o, invD, bMin, bMax, axisIdx) {
  if (invD === 0) return o >= bMin && o <= bMax;
  let t0 = (bMin - o) * invD;
  let t1 = (bMax - o) * invD;
  let s = -1;
  if (t0 > t1) {
    const tmp = t0;
    t0 = t1;
    t1 = tmp;
    s = 1;
  }
  if (t0 > _hit.t) {
    _hit.t = t0;
    _hit.axis = axisIdx;
    _hit.sign = s;
  }
  if (t1 < _hit.tmax) _hit.tmax = t1;
  return _hit.t <= _hit.tmax;
}

/** Zero-allocation slab ray-AABB intersection; returns `true` and populates `_hit` on hit. */
function testRayBoxFlat(ox, oy, oz, invDx, invDy, invDz, bx, i, maxT) {
  const base = i * 9;
  _hit.t = 0.08;
  _hit.tmax = maxT;
  _hit.axis = -1;
  _hit.sign = 0;
  if (!updateSlabAxis(ox, invDx, bx[base], bx[base + 1], 0)) return false;
  if (!updateSlabAxis(oy, invDy, bx[base + 2], bx[base + 3], 1)) return false;
  if (!updateSlabAxis(oz, invDz, bx[base + 4], bx[base + 5], 2)) return false;
  return _hit.axis >= 0;
}

const INV_SUN_X = 1 / GI_SUN_DIR[0];
const INV_SUN_Y = 1 / GI_SUN_DIR[1];
const INV_SUN_Z = 1 / GI_SUN_DIR[2];

function packFlatBoxes(boxes) {
  const n = boxes.length;
  const arr = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const b = boxes[i];
    const o = i * 9;
    arr[o] = b.minX;
    arr[o + 1] = b.maxX;
    arr[o + 2] = b.minY;
    arr[o + 3] = b.maxY;
    arr[o + 4] = b.minZ;
    arr[o + 5] = b.maxZ;
    arr[o + 6] = b.r;
    arr[o + 7] = b.g;
    arr[o + 8] = b.b;
  }
  return arr;
}

function isShadowedFlat(px, py, pz, bx, localIdx, localCount) {
  for (let k = 0; k < localCount; k++) {
    const i = localIdx[k];
    if (bx[i * 9 + 3] < py - 0.5) continue;
    if (testRayBoxFlat(px, py, pz, INV_SUN_X, INV_SUN_Y, INV_SUN_Z, bx, i, 52.0)) return true;
  }
  return false;
}

function evalSkyRadiance(dy, pal, out) {
  const t = Math.sqrt(clamp(dy, 0, 1));
  out[0] = lerp(pal.skyHorizon[0], pal.skyZenith[0], t);
  out[1] = lerp(pal.skyHorizon[1], pal.skyZenith[1], t);
  out[2] = lerp(pal.skyHorizon[2], pal.skyZenith[2], t);
}

function evalGroundBounce(hx, hz, level, pal, shadowed, out) {
  const base = shadowed ? pal.waterShadow : pal.waterLit;
  if (level === 3 && pal.bankLit) {
    const riverCenter = Math.sin(hz * 0.014) * 7.5 + Math.cos(hz * 0.031) * 3.5;
    if (Math.abs(hx - riverCenter) > 15.5) {
      const mul = shadowed ? 0.42 : 1.0;
      out[0] = pal.bankLit[0] * mul;
      out[1] = pal.bankLit[1] * mul;
      out[2] = pal.bankLit[2] * mul;
      return;
    }
  }
  out[0] = base[0];
  out[1] = base[1];
  out[2] = base[2];
}

function shadeBoxHit(
  ox,
  oy,
  oz,
  dx,
  dy,
  dz,
  bestT,
  bestIdx,
  bestAxis,
  bestSign,
  bx,
  localIdx,
  localCount,
  pal,
  bounceCtx,
  out
) {
  const hx = ox + dx * bestT;
  const hy = oy + dy * bestT;
  const hz = oz + dz * bestT;
  const nx = bestAxis === 0 ? bestSign : 0;
  const ny = bestAxis === 1 ? bestSign : 0;
  const nz = bestAxis === 2 ? bestSign : 0;
  const sx = hx + nx * 0.25;
  const sy = hy + ny * 0.25;
  const sz = hz + nz * 0.25;
  const ndl = Math.max(0, nx * GI_SUN_DIR[0] + ny * GI_SUN_DIR[1] + nz * GI_SUN_DIR[2]);
  const sh = ndl > 0.02 ? isShadowedFlat(sx, sy, sz, bx, localIdx, localCount) : true;
  const sunVis = sh ? 0.0 : ndl;
  const co = bestIdx * 9 + 6;
  let fillR;
  let fillG;
  let fillB;
  if (bounceCtx?.prevFloat) {
    sampleGiAmbientCubeCpu(bounceCtx.prevFloat, sx, sy, sz, bounceCtx.sampleOpts, bounceCtx.cubeScratch);
    const indirect = evaluateAmbientCube(bounceCtx.cubeScratch, nx, ny, nz);
    fillR = indirect[0] * 0.82;
    fillG = indirect[1] * 0.82;
    fillB = indirect[2] * 0.82;
  } else {
    const skyFill = ny > 0.2 ? 0.44 : ny < -0.2 ? 0.14 : 0.3;
    fillR = pal.skyHorizon[0] * skyFill;
    fillG = pal.skyHorizon[1] * skyFill;
    fillB = pal.skyHorizon[2] * skyFill;
  }
  out[0] = bx[co] * (pal.sunColor[0] * sunVis * 1.25 + fillR);
  out[1] = bx[co + 1] * (pal.sunColor[1] * sunVis * 1.25 + fillG);
  out[2] = bx[co + 2] * (pal.sunColor[2] * sunVis * 1.25 + fillB);
  out[3] = clamp((bestT - 3.5) / 32.0, 0.04, 0.42);
}

function safeInvDir(d) {
  return d > -1e-7 && d < 1e-7 ? 0 : 1 / d;
}

function traceSingleRay(ox, oy, oz, dx, dy, dz, bx, localIdx, localCount, level, pal, bounceCtx, out) {
  const invDx = safeInvDir(dx);
  const invDy = safeInvDir(dy);
  const invDz = safeInvDir(dz);
  let bestT = GI_GRID_SPEC.maxRayDist;
  let bestIdx = -1;
  let bestAxis = 1;
  let bestSign = 1;

  for (let k = 0; k < localCount; k++) {
    const idx = localIdx[k];
    if (testRayBoxFlat(ox, oy, oz, invDx, invDy, invDz, bx, idx, bestT) && _hit.t < bestT) {
      bestT = _hit.t;
      bestIdx = idx;
      bestAxis = _hit.axis;
      bestSign = _hit.sign;
    }
  }

  if (dy < -0.02) {
    const tGround = -oy / dy;
    if (tGround > 0.05 && tGround < bestT) {
      const gx = ox + dx * tGround;
      const gz = oz + dz * tGround;
      const sh = isShadowedFlat(gx, 0.25, gz, bx, localIdx, localCount);
      evalGroundBounce(gx, gz, level, pal, sh, out);
      out[3] = sh ? 0.16 : 0.46;
      return;
    }
  }

  if (bestIdx >= 0) {
    shadeBoxHit(
      ox,
      oy,
      oz,
      dx,
      dy,
      dz,
      bestT,
      bestIdx,
      bestAxis,
      bestSign,
      bx,
      localIdx,
      localCount,
      pal,
      bounceCtx,
      out
    );
    return;
  }

  evalSkyRadiance(dy, pal, out);
  out[3] = 1.0;
}

const FACE_AXIS_VECS = Object.freeze([
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
]);

function addEmissiveContribution(ox, oy, oz, face, emissives, acc) {
  const fv = FACE_AXIS_VECS[face];
  for (let i = 0; i < emissives.length; i++) {
    const e = emissives[i];
    const vx = e.x - ox;
    const vy = e.y - oy;
    const vz = e.z - oz;
    const d2 = vx * vx + vy * vy + vz * vz;
    if (d2 >= e.radius * e.radius || d2 < 0.01) continue;
    const d = Math.sqrt(d2);
    const dirDot = (vx * fv[0] + vy * fv[1] + vz * fv[2]) / d;
    if (dirDot <= 0.02) continue;
    const att = 1 - d / e.radius;
    const w = att * att * dirDot * e.power;
    acc[0] += e.r * w;
    acc[1] += e.g * w;
    acc[2] += e.b * w;
  }
}

function bakeProbeFaces(
  ox,
  oy,
  oz,
  ix,
  iy,
  iz,
  bx,
  localIdx,
  localCount,
  emissives,
  level,
  pal,
  rayBundles,
  bounceCtx,
  f32,
  u16,
  rayOut,
  emAcc
) {
  const { nx, ny, nz, faces } = GI_GRID_SPEC;
  for (let face = 0; face < faces; face++) {
    const rays = rayBundles[face];
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let sv = 0;
    let sw = 0;
    for (let ri = 0; ri < rays.length; ri++) {
      const ray = rays[ri];
      traceSingleRay(ox, oy, oz, ray[0], ray[1], ray[2], bx, localIdx, localCount, level, pal, bounceCtx, rayOut);
      const w = ray[3];
      sr += rayOut[0] * w;
      sg += rayOut[1] * w;
      sb += rayOut[2] * w;
      sv += rayOut[3] * w;
      sw += w;
    }
    const invW = 1 / sw;
    emAcc[0] = sr * invW;
    emAcc[1] = sg * invW;
    emAcc[2] = sb * invW;
    addEmissiveContribution(ox, oy, oz, face, emissives, emAcc);

    const off = (((face * ny + iy) * nx + ix) * nz + iz) * 4;
    const r = clamp(emAcc[0], 0.0, 4.0);
    const g = clamp(emAcc[1], 0.0, 4.0);
    const b = clamp(emAcc[2], 0.0, 4.0);
    const skyVis = clamp(sv * invW, 0.05, 1.0);
    f32[off] = r;
    f32[off + 1] = g;
    f32[off + 2] = b;
    f32[off + 3] = skyVis;
    if (u16) {
      u16[off] = float32ToHalf(r);
      u16[off + 1] = float32ToHalf(g);
      u16[off + 2] = float32ToHalf(b);
      u16[off + 3] = float32ToHalf(skyVis);
    }
  }
}

function collectLocalBoxIndices(bx, boxCount, pz, halfRange, localIdx) {
  let localCount = 0;
  for (let i = 0; i < boxCount; i++) {
    const o = i * 9;
    if (bx[o + 5] >= pz - halfRange && bx[o + 4] <= pz + halfRange) localIdx[localCount++] = i;
  }
  return localCount;
}

function recordRelocatedProbe(
  ix,
  iy,
  iz,
  pxRaw,
  pyRaw,
  pz,
  bx,
  localIdx,
  localCount,
  nudgePos,
  probePositions,
  probeOffsets,
  validMask,
  accStats
) {
  const { nx, nz } = GI_GRID_SPEC;
  const info = relocateProbeSdf3D(pxRaw, pyRaw, pz, bx, localIdx, localCount, GI_GRID_SPEC, nudgePos);
  const pIdx = iy * nx * nz + ix * nz + iz;
  const p3 = pIdx * 3;
  probePositions[p3] = nudgePos[0];
  probePositions[p3 + 1] = nudgePos[1];
  probePositions[p3 + 2] = nudgePos[2];
  probeOffsets[p3] = quantizeProbeOffset(nudgePos[0] - pxRaw);
  probeOffsets[p3 + 1] = quantizeProbeOffset(nudgePos[1] - pyRaw);
  probeOffsets[p3 + 2] = quantizeProbeOffset(nudgePos[2] - pz);
  validMask[pIdx] = info.trapped ? 0 : 1;
  if (info.relocated) accStats.relocatedCount++;
  if (info.trapped) accStats.trappedCount++;
  if (!info.trapped && info.clearance < accStats.minClearanceM) accStats.minClearanceM = info.clearance;
}

function precomputeProbePositions(zCenters, bx, boxCount, localIdx, probePositions, probeOffsets, validMask) {
  const { nx, ny, nz, minX, maxX } = GI_GRID_SPEC;
  const nudgePos = [0, 0, 0];
  const accStats = { relocatedCount: 0, trappedCount: 0, minClearanceM: Infinity };

  for (let iz = 0; iz < nz; iz++) {
    const pz = zCenters[iz];
    const localCount = collectLocalBoxIndices(bx, boxCount, pz, 58, localIdx);
    for (let ix = 0; ix < nx; ix++) {
      const pxRaw = minX + (ix / (nx - 1)) * (maxX - minX);
      for (let iy = 0; iy < ny; iy++) {
        recordRelocatedProbe(
          ix,
          iy,
          iz,
          pxRaw,
          GI_Y_LEVELS[iy],
          pz,
          bx,
          localIdx,
          localCount,
          nudgePos,
          probePositions,
          probeOffsets,
          validMask,
          accStats
        );
      }
    }
  }
  return {
    relocatedCount: accStats.relocatedCount,
    trappedCount: accStats.trappedCount,
    minClearanceM: Number.isFinite(accStats.minClearanceM) ? Math.round(accStats.minClearanceM * 100) / 100 : 99,
  };
}

function runBakePass({
  zCenters,
  probePositions,
  bx,
  boxCount,
  localIdx,
  emissives,
  level,
  pal,
  rayBundles,
  bounceCtx,
  outFloat,
  outHalf,
}) {
  const { nx, ny, nz } = GI_GRID_SPEC;
  const rayOut = [0, 0, 0, 0];
  const emAcc = [0, 0, 0];

  for (let iz = 0; iz < nz; iz++) {
    const pz = zCenters[iz];
    let localCount = 0;
    for (let i = 0; i < boxCount; i++) {
      const o = i * 9;
      if (bx[o + 5] >= pz - 58 && bx[o + 4] <= pz + 58) localIdx[localCount++] = i;
    }
    for (let ix = 0; ix < nx; ix++) {
      for (let iy = 0; iy < ny; iy++) {
        const p3 = (iy * nx * nz + ix * nz + iz) * 3;
        bakeProbeFaces(
          probePositions[p3],
          probePositions[p3 + 1],
          probePositions[p3 + 2],
          ix,
          iy,
          iz,
          bx,
          localIdx,
          localCount,
          emissives,
          level,
          pal,
          rayBundles,
          bounceCtx,
          outFloat,
          outHalf,
          rayOut,
          emAcc
        );
      }
    }
  }
}

function runMultiBouncePasses(passArgs, totalTexels, resolvedBounces, periodic, zLutFloat, f32, u16) {
  let prevFloat = new Float32Array(totalTexels * 4);
  let nextFloat = f32;
  const cubeScratch = new Float32Array(24);
  const sampleOpts = { scrollZ: 0, waterY: 0, periodic, zLutFloat };
  for (let pass = 0; pass < resolvedBounces; pass++) {
    const isFinal = pass === resolvedBounces - 1;
    const targetFloat = isFinal ? f32 : pass === 0 ? prevFloat : nextFloat;
    const bounceCtx = pass === 0 ? null : { prevFloat, sampleOpts, cubeScratch };
    runBakePass({
      ...passArgs,
      bounceCtx,
      outFloat: targetFloat,
      outHalf: isFinal ? u16 : null,
    });
    if (!isFinal && pass > 0) {
      const tmp = prevFloat;
      prevFloat = targetFloat;
      nextFloat = tmp;
    }
  }
}

function accumulateSliceRay(acc, px, py, pz, dx, dy, dz, bx, localIdx, localCount, level, pal, rayOut) {
  traceSingleRay(px, py, pz, dx, dy, dz, bx, localIdx, localCount, level, pal, null, rayOut);
  acc[0] += rayOut[0];
  acc[1] += rayOut[1];
  acc[2] += rayOut[2];
  acc[3] += rayOut[3];
}

function makeSliceGradientSampler(bx, boxCount, localIdx, level, pal) {
  const rayOut = [0, 0, 0, 0];
  const samplePts = [
    [-14, GI_Y_LEVELS[0], -1],
    [-14, GI_Y_LEVELS[1], -1],
    [0, GI_Y_LEVELS[0], 0],
    [0, GI_Y_LEVELS[1], 0],
    [14, GI_Y_LEVELS[0], 1],
    [14, GI_Y_LEVELS[1], 1],
  ];
  return (pz, out4) => {
    const localCount = collectLocalBoxIndices(bx, boxCount, pz, 32, localIdx);
    out4[0] = 0;
    out4[1] = 0;
    out4[2] = 0;
    out4[3] = 0;
    let cnt = 0;
    for (let i = 0; i < samplePts.length; i++) {
      const [px, py, sideDir] = samplePts[i];
      accumulateSliceRay(out4, px, py, pz, 0, 1, 0, bx, localIdx, localCount, level, pal, rayOut);
      cnt++;
      if (sideDir !== 0) {
        accumulateSliceRay(out4, px, py, pz, sideDir, 0.15, 0, bx, localIdx, localCount, level, pal, rayOut);
        cnt++;
      }
    }
    const inv = 1 / cnt;
    out4[0] *= inv;
    out4[1] *= inv;
    out4[2] *= inv;
    out4[3] *= inv;
  };
}

/**
 * Bakes the entire 4x3x32 Ambient Cube 3D GI volume on CPU:
 * - `quality: 'high'` (offline `task gi:bake`): adaptive Z-warping (portal edges + gradient CDF),
 *   3D SDF probe relocation (`minClearance=1.8m`), trapped-probe neighbor inpainting,
 *   64 stratified Fibonacci rays/face + 2-bounce iterative radiosity
 * - `quality: 'fast'` (emergency runtime fallback / unit tests): 5 quincunx rays/face, 1 bounce (`<= 5ms`)
 */
export function bakeGiProbeVolume({
  level = 1,
  periodic = true,
  waterY = 0,
  slots = [],
  extraBoxes = [],
  floatData = null,
  halfData = null,
  quality = 'fast',
  raysPerFace = null,
  bounces = null,
  adaptiveZ = null,
} = {}) {
  const { nx, ny, nz, faces, corridorMinZ, corridorSpanZ, arenaMinZ, arenaSpanZ } = GI_GRID_SPEC;
  const totalTexels = nz * nx * faces * ny;
  const probeCount = nx * ny * nz;
  const f32 = floatData || new Float32Array(totalTexels * 4);
  const u16 = halfData || new Uint16Array(totalTexels * 4);

  const isHigh = quality === 'high';
  const useAdaptiveZ = adaptiveZ ?? isHigh;
  const resolvedRays = raysPerFace || (isHigh ? GI_HIGH_CONFIG.raysPerFace : GI_GRID_SPEC.raysPerFace);
  const resolvedBounces = Math.max(1, bounces || (isHigh ? GI_HIGH_CONFIG.bounces : 1));
  const rayBundles =
    resolvedRays > GI_GRID_SPEC.raysPerFace ? buildFibonacciFaceRayBundles(resolvedRays) : FACE_RAY_BUNDLES;

  const pal = resolveBiomePalette(level);
  const { boxes, emissives } = buildGiProxyScene(slots, { periodic, waterY, extraBoxes });
  const bx = packFlatBoxes(boxes);
  const boxCount = boxes.length;
  const localIdx = new Int32Array(boxCount);
  const zMin = periodic ? corridorMinZ : arenaMinZ;
  const zSpan = periodic ? corridorSpanZ : arenaSpanZ;

  const zLayout = useAdaptiveZ
    ? buildAdaptiveZLayout({
        nz,
        zMin,
        zSpan,
        periodic,
        bx,
        boxCount,
        sampleSliceFn: makeSliceGradientSampler(bx, boxCount, localIdx, level, pal),
        float32ToHalfFn: float32ToHalf,
      })
    : buildIdentityZLayout(nz, zMin, zSpan, periodic, float32ToHalf);

  const probePositions = new Float32Array(probeCount * 3);
  const probeOffsets = new Int8Array(probeCount * 3);
  const validMask = new Uint8Array(probeCount);
  const placement = precomputeProbePositions(
    zLayout.zCenters,
    bx,
    boxCount,
    localIdx,
    probePositions,
    probeOffsets,
    validMask
  );

  const passArgs = {
    zCenters: zLayout.zCenters,
    probePositions,
    bx,
    boxCount,
    localIdx,
    emissives,
    level,
    pal,
    rayBundles,
  };

  if (resolvedBounces <= 1) {
    runBakePass({ ...passArgs, bounceCtx: null, outFloat: f32, outHalf: u16 });
  } else {
    runMultiBouncePasses(passArgs, totalTexels, resolvedBounces, periodic, zLayout.zLutFloat, f32, u16);
  }

  const inpaintedCount =
    placement.trappedCount > 0
      ? inpaintTrappedProbes(f32, u16, validMask, nx, ny, nz, faces, periodic, float32ToHalf)
      : 0;

  return {
    floatData: f32,
    halfData: u16,
    zCenters: zLayout.zCenters,
    zLutFloat: zLayout.zLutFloat,
    zLutHalf: zLayout.zLutHalf,
    probeOffsets,
    probeCount,
    boxCount,
    emissiveCount: emissives.length,
    vramBytes: u16.byteLength,
    zLutBytes: GI_ZLUT_SIZE * 2,
    zMin,
    zSpan,
    periodic,
    level,
    waterY,
    raysPerFace: resolvedRays,
    bounces: resolvedBounces,
    adaptiveZ: useAdaptiveZ,
    relocatedCount: placement.relocatedCount,
    trappedCount: placement.trappedCount,
    inpaintedCount,
    minClearanceM: placement.minClearanceM,
    zSpacingMinM: zLayout.spacingMinM,
    zSpacingMaxM: zLayout.spacingMaxM,
  };
}

/**
 * Exact CPU trilinear sampler matching the WebGL2 hardware `sampler3D` layout:
 * writes 6 RGBA faces (24 floats) into `outCube` with zero heap allocations.
 * Used for `MOBILE`/`PERFORMANCE` zero-fetch Arwing uniform updates and formal GI telemetry.
 */
export function sampleGiAmbientCubeCpu(
  floatData,
  worldX,
  worldY,
  worldZ,
  { scrollZ = 0, waterY = 0, periodic = true, zLutFloat = null } = {},
  outCube = new Float32Array(24)
) {
  const { nx, ny, nz, faces, minX, maxX, corridorMinZ, corridorSpanZ, arenaMinZ, arenaSpanZ } = GI_GRID_SPEC;
  const yRel = worldY - waterY;
  const fx = clamp((worldX - minX) / (maxX - minX), 0, 1) * (nx - 1);
  const fy = mapGiRelativeYToIndex(yRel);

  const ix0 = Math.min(nx - 1, Math.floor(fx));
  const ix1 = Math.min(nx - 1, ix0 + 1);
  const tx = fx - ix0;

  const iy0 = Math.min(ny - 1, Math.floor(fy));
  const iy1 = Math.min(ny - 1, iy0 + 1);
  const ty = fy - iy0;

  let iz0;
  let iz1;
  let tz;
  if (periodic) {
    const zTile = wrapPeriodicZ(worldZ - scrollZ, corridorMinZ, corridorSpanZ);
    const uLin = (zTile - corridorMinZ) / corridorSpanZ;
    const uWarped = zLutFloat ? sampleZLutCpu(zLutFloat, uLin) : uLin;
    const fz = uWarped * nz - 0.5;
    iz0 = ((Math.floor(fz) % nz) + nz) % nz;
    iz1 = (iz0 + 1) % nz;
    tz = fz - Math.floor(fz);
  } else {
    const uLin = clamp((worldZ - arenaMinZ) / arenaSpanZ, 0, 1);
    const uWarped = zLutFloat ? sampleZLutCpu(zLutFloat, uLin) : uLin;
    const fz = clamp(uWarped * nz - 0.5, 0, nz - 1);
    iz0 = Math.min(nz - 1, Math.floor(fz));
    iz1 = Math.min(nz - 1, iz0 + 1);
    tz = fz - iz0;
  }

  for (let face = 0; face < faces; face++) {
    const s0 = face * ny + iy0;
    const s1 = face * ny + iy1;
    const base000 = ((s0 * nx + ix0) * nz + iz0) * 4;
    const base001 = ((s0 * nx + ix0) * nz + iz1) * 4;
    const base010 = ((s0 * nx + ix1) * nz + iz0) * 4;
    const base011 = ((s0 * nx + ix1) * nz + iz1) * 4;
    const base100 = ((s1 * nx + ix0) * nz + iz0) * 4;
    const base101 = ((s1 * nx + ix0) * nz + iz1) * 4;
    const base110 = ((s1 * nx + ix1) * nz + iz0) * 4;
    const base111 = ((s1 * nx + ix1) * nz + iz1) * 4;

    for (let c = 0; c < 4; c++) {
      const c00 = lerp(floatData[base000 + c], floatData[base001 + c], tz);
      const c01 = lerp(floatData[base010 + c], floatData[base011 + c], tz);
      const c10 = lerp(floatData[base100 + c], floatData[base101 + c], tz);
      const c11 = lerp(floatData[base110 + c], floatData[base111 + c], tz);
      const c0 = lerp(c00, c01, tx);
      const c1 = lerp(c10, c11, tx);
      outCube[face * 4 + c] = lerp(c0, c1, ty);
    }
  }
  return outCube;
}

/** Evaluates a 6-face Ambient Cube along a unit normal `(nx, ny, nz)` -> `[r, g, b, skyVis]`. */
export function evaluateAmbientCube(cube24, nx, ny, nz) {
  const fX = nx >= 0 ? 0 : 4;
  const fY = ny >= 0 ? 8 : 12;
  const fZ = nz >= 0 ? 16 : 20;
  const wx = nx * nx;
  const wy = ny * ny;
  const wz = nz * nz;
  return [
    cube24[fX] * wx + cube24[fY] * wy + cube24[fZ] * wz,
    cube24[fX + 1] * wx + cube24[fY + 1] * wy + cube24[fZ + 1] * wz,
    cube24[fX + 2] * wx + cube24[fY + 2] * wy + cube24[fZ + 2] * wz,
    cube24[fX + 3] * wx + cube24[fY + 3] * wy + cube24[fZ + 3] * wz,
  ];
}
